/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster Browser Utility
 * (clusbrow).
 *
 * Source references:
 *   base/cluster/utils/clusbrow/clusbrow.c   (wmain, Usage, NetServerEnum loop)
 *   base/cluster/utils/clusbrow/clusbrow.rc  ("Cluster Browsing Utility")
 *   base/cluster/utils/clusbrow/sources      (TARGETNAME=clusbrow, UMENTRY=wmain)
 *   public/sdk/inc/lmserver.h                (SV_TYPE_CLUSTER_NT, SV_TYPE_CLUSTER_VS_NT, SERVER_INFO_101)
 *   public/sdk/inc/windns.h                  (DNS_MAX_NAME_BUFFER_LENGTH)
 *   public/sdk/inc/lmerr.h                   (NERR_Success)
 *   public/sdk/inc/lmcons.h                  (MAX_PREFERRED_LENGTH)
 *   public/sdk/inc/winerror.h                (ERROR_* status codes)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from base/cluster/utils/clusbrow/clusbrow.c */
#define CB_SRV101_ENTRY_COUNT       1024u
#define CB_NAME_PAD_WIDTH           20u

/* Constants from public/sdk/inc/lmserver.h */
#define CB_SV_TYPE_WORKSTATION      0x00000001u
#define CB_SV_TYPE_SERVER           0x00000002u
#define CB_SV_TYPE_NT               0x00001000u
#define CB_SV_TYPE_SERVER_NT        0x00008000u
#define CB_SV_TYPE_CLUSTER_NT       0x01000000u
#define CB_SV_TYPE_TERMINALSERVER   0x02000000u
#define CB_SV_TYPE_CLUSTER_VS_NT    0x04000000u
#define CB_SV_TYPE_ALL              0xFFFFFFFFu

/* Constants from public/sdk/inc/windns.h */
#define CB_DNS_MAX_NAME_BUFFER_LEN  256u

/* Constants from public/sdk/inc/lmerr.h and public/sdk/inc/lmcons.h */
#define CB_NERR_SUCCESS             0u
#define CB_MAX_PREFERRED_LENGTH     0xFFFFFFFFu

/* Constants from public/sdk/inc/winerror.h */
#define CB_ERROR_ACCESS_DENIED      5u
#define CB_ERROR_NOT_ENOUGH_MEMORY  8u
#define CB_ERROR_BAD_NETPATH        53u
#define CB_ERROR_INVALID_PARAMETER  87u
#define CB_ERROR_INVALID_LEVEL      124u
#define CB_ERROR_MORE_DATA          234u
#define CB_ERROR_NO_BROWSER_SERVERS 6118u

/* Classification return codes for clusbrow.c sv101_type formatting */
#define CB_TYPE_CLASS_UNKNOWN       0u
#define CB_TYPE_CLASS_CORE          1u
#define CB_TYPE_CLASS_VS            2u
#define CB_TYPE_CLASS_CORE_VS       3u

/* Static buffer capacities (no heap allocation in freestanding WASM) */
#define CB_IN_BUF_CAP               1024u
#define CB_OUT_BUF_CAP              8192u
#define CB_MAX_ENTRIES              64u
#define CB_MAX_NAME_LEN             64u
#define CB_ENTRY_WIRE_SIZE_32       24u /* 32-bit sizeof(SERVER_INFO_101) */

typedef struct cb_server_info_101 {
    uint32_t platform_id;
    uint32_t version_major;
    uint32_t version_minor;
    uint32_t sv101_type;
    uint32_t name_len;
    uint32_t domain_len;
    uint8_t  used;
    uint8_t  name[CB_MAX_NAME_LEN];
    uint8_t  domain[CB_DNS_MAX_NAME_BUFFER_LEN];
} cb_server_info_101_t;

/* Static module state */
static uint8_t              g_in_buf[CB_IN_BUF_CAP];
static uint8_t              g_out_buf[CB_OUT_BUF_CAP];
static uint32_t             g_out_len;

static uint8_t              g_domain[CB_DNS_MAX_NAME_BUFFER_LEN];
static uint32_t             g_domain_len;
static uint8_t              g_has_domain;

static uint32_t             g_server_type;
static uint32_t             g_injected_err;
static uint32_t             g_last_ret;
static uint32_t             g_total_entries;
static uint32_t             g_entries_read;

static cb_server_info_101_t g_entries[CB_MAX_ENTRIES];
static uint32_t             g_entry_count;

/* Freestanding byte helpers (avoid compiler-emitted memcpy/memset) */
static void cb_zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static void cb_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
}

static uint8_t cb_ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t cb_str_len_c(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

/* Equivalent to _wcsnicmp for ASCII strings */
static uint8_t cb_nicmp_eq(const uint8_t *buf, uint32_t buf_len, const char *lit, uint32_t n) {
    uint32_t i;
    if (buf_len < n) {
        return 0u;
    }
    for (i = 0u; i < n; i++) {
        if (cb_ascii_lower(buf[i]) != cb_ascii_lower((uint8_t)lit[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint8_t cb_domain_eq(const uint8_t *a, uint32_t a_len, const uint8_t *b, uint32_t b_len) {
    uint32_t i;
    if (a_len != b_len) {
        return 0u;
    }
    for (i = 0u; i < a_len; i++) {
        if (cb_ascii_lower(a[i]) != cb_ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

/* Output buffer formatting helpers */
static void cb_out_clear(void) {
    g_out_len = 0u;
    if (CB_OUT_BUF_CAP > 0u) {
        g_out_buf[0] = 0u;
    }
}

static void cb_out_char(uint8_t c) {
    if (g_out_len + 1u < CB_OUT_BUF_CAP) {
        g_out_buf[g_out_len] = c;
        g_out_len++;
        g_out_buf[g_out_len] = 0u;
    }
}

static void cb_out_bytes(const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        cb_out_char(src[i]);
    }
}

static void cb_out_cstr(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        cb_out_char((uint8_t)s[i]);
        i++;
    }
}

static void cb_out_u32(uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (val == 0u) {
        cb_out_char((uint8_t)'0');
        return;
    }
    while (val > 0u && n < 12u) {
        tmp[n] = (uint8_t)('0' + (val % 10u));
        val = val / 10u;
        n++;
    }
    while (n > 0u) {
        n--;
        cb_out_char(tmp[n]);
    }
}

static void cb_out_spaces(uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        cb_out_char((uint8_t)' ');
    }
}

/* Buffer accessors */
WASM_EXPORT uint32_t cb_get_in_buf(void) {
    return (uint32_t)(uintptr_t)&g_in_buf[0];
}

WASM_EXPORT uint32_t cb_get_in_cap(void) {
    return CB_IN_BUF_CAP;
}

WASM_EXPORT uint32_t cb_get_out_buf(void) {
    return (uint32_t)(uintptr_t)&g_out_buf[0];
}

WASM_EXPORT uint32_t cb_get_out_len(void) {
    return g_out_len;
}

WASM_EXPORT uint32_t cb_get_out_cap(void) {
    return CB_OUT_BUF_CAP;
}

/* Reset state to clusbrow.c initial defaults */
WASM_EXPORT void cb_reset(void) {
    uint32_t i;
    cb_zero_bytes(g_in_buf, CB_IN_BUF_CAP);
    cb_zero_bytes(g_out_buf, CB_OUT_BUF_CAP);
    cb_zero_bytes(g_domain, CB_DNS_MAX_NAME_BUFFER_LEN);
    g_out_len = 0u;
    g_domain_len = 0u;
    g_has_domain = 0u;
    /* clusbrow.c: serverType = SV_TYPE_CLUSTER_NT | SV_TYPE_CLUSTER_VS_NT */
    g_server_type = CB_SV_TYPE_CLUSTER_NT | CB_SV_TYPE_CLUSTER_VS_NT;
    g_injected_err = CB_NERR_SUCCESS;
    g_last_ret = CB_NERR_SUCCESS;
    g_total_entries = 0u;
    g_entries_read = 0u;
    g_entry_count = 0u;
    for (i = 0u; i < CB_MAX_ENTRIES; i++) {
        g_entries[i].used = 0u;
        g_entries[i].platform_id = 0u;
        g_entries[i].version_major = 0u;
        g_entries[i].version_minor = 0u;
        g_entries[i].sv101_type = 0u;
        g_entries[i].name_len = 0u;
        g_entries[i].domain_len = 0u;
        cb_zero_bytes(g_entries[i].name, CB_MAX_NAME_LEN);
        cb_zero_bytes(g_entries[i].domain, CB_DNS_MAX_NAME_BUFFER_LEN);
    }
}

/* Usage() from base/cluster/utils/clusbrow/clusbrow.c */
WASM_EXPORT uint32_t cb_get_usage(void) {
    cb_out_clear();
    cb_out_cstr("clusbrow [domain:<Domain name>] [servertype:CORE|VS]\n");
    return g_out_len;
}

/* Parse a single argument slice matching wmain() in clusbrow.c */
static uint32_t cb_parse_arg_slice(const uint8_t *arg, uint32_t arg_len) {
    if (cb_nicmp_eq(arg, arg_len, "domain:", 7u)) {
        uint32_t copy_len = arg_len - 7u;
        if (copy_len >= CB_DNS_MAX_NAME_BUFFER_LEN) {
            copy_len = CB_DNS_MAX_NAME_BUFFER_LEN - 1u;
        }
        cb_zero_bytes(g_domain, CB_DNS_MAX_NAME_BUFFER_LEN);
        cb_copy_bytes(g_domain, arg + 7u, copy_len);
        g_domain_len = copy_len;
        g_has_domain = 1u;
        return 0u;
    }
    if (cb_nicmp_eq(arg, arg_len, "servertype:", 11u)) {
        const uint8_t *val = arg + 11u;
        uint32_t val_len = arg_len - 11u;
        /* Matches clusbrow.c lines 65-73 verbatim */
        g_server_type = 0u;
        if (cb_nicmp_eq(val, val_len, "core", 4u)) {
            g_server_type = CB_SV_TYPE_CLUSTER_NT;
        }
        if (cb_nicmp_eq(val, val_len, "vs", 2u)) {
            g_server_type |= CB_SV_TYPE_CLUSTER_VS_NT;
        }
        return 0u;
    }
    (void)cb_get_usage();
    return 1u;
}

/* Parse one argument placed in g_in_buf[0..arg_len) */
WASM_EXPORT uint32_t cb_parse_arg(uint32_t arg_len) {
    if (arg_len > CB_IN_BUF_CAP) {
        arg_len = CB_IN_BUF_CAP;
    }
    return cb_parse_arg_slice(g_in_buf, arg_len);
}

/* Parse whitespace-separated command line in g_in_buf[0..total_len) */
WASM_EXPORT uint32_t cb_parse_cmdline(uint32_t total_len, uint32_t skip_progname) {
    uint32_t pos = 0u;
    uint32_t arg_idx = 0u;
    if (total_len > CB_IN_BUF_CAP) {
        total_len = CB_IN_BUF_CAP;
    }
    while (pos < total_len) {
        uint32_t start;
        uint32_t len;
        while (pos < total_len && (g_in_buf[pos] == (uint8_t)' ' || g_in_buf[pos] == (uint8_t)'\t')) {
            pos++;
        }
        if (pos >= total_len) {
            break;
        }
        start = pos;
        while (pos < total_len && g_in_buf[pos] != (uint8_t)' ' && g_in_buf[pos] != (uint8_t)'\t') {
            pos++;
        }
        len = pos - start;
        if (skip_progname != 0u && arg_idx == 0u) {
            arg_idx++;
            continue;
        }
        arg_idx++;
        if (cb_parse_arg_slice(g_in_buf + start, len) != 0u) {
            return 1u;
        }
    }
    return 0u;
}

/* State getters/setters */
WASM_EXPORT uint32_t cb_get_server_type(void) {
    return g_server_type;
}

WASM_EXPORT void cb_set_server_type(uint32_t server_type) {
    g_server_type = server_type;
}

WASM_EXPORT uint32_t cb_has_domain(void) {
    return (uint32_t)g_has_domain;
}

WASM_EXPORT uint32_t cb_get_domain_len(void) {
    return g_domain_len;
}

WASM_EXPORT uint32_t cb_get_domain_buf(void) {
    return (uint32_t)(uintptr_t)&g_domain[0];
}

/* Classify sv101_type matching clusbrow.c lines 98-108 */
WASM_EXPORT uint32_t cb_classify_server_type(uint32_t sv101_type) {
    uint32_t has_core = (sv101_type & CB_SV_TYPE_CLUSTER_NT) != 0u ? 1u : 0u;
    uint32_t has_vs = (sv101_type & CB_SV_TYPE_CLUSTER_VS_NT) != 0u ? 1u : 0u;
    if (has_core != 0u && has_vs != 0u) {
        return CB_TYPE_CLASS_CORE_VS;
    }
    if (has_core != 0u) {
        return CB_TYPE_CLASS_CORE;
    }
    if (has_vs != 0u) {
        return CB_TYPE_CLASS_VS;
    }
    return CB_TYPE_CLASS_UNKNOWN;
}

static const char *cb_class_label(uint32_t cls) {
    if (cls == CB_TYPE_CLASS_CORE_VS) {
        return "CORE, VS";
    }
    if (cls == CB_TYPE_CLASS_CORE) {
        return "CORE";
    }
    if (cls == CB_TYPE_CLASS_VS) {
        return "VS";
    }
    return "????";
}

WASM_EXPORT uint32_t cb_format_type_label(uint32_t sv101_type) {
    const char *label = cb_class_label(cb_classify_server_type(sv101_type));
    cb_out_clear();
    cb_out_cstr(label);
    return g_out_len;
}

/* Directory table management for standalone NetServerEnum level 101 */
WASM_EXPORT void cb_clear_entries(void) {
    uint32_t i;
    g_entry_count = 0u;
    for (i = 0u; i < CB_MAX_ENTRIES; i++) {
        g_entries[i].used = 0u;
    }
}

WASM_EXPORT uint32_t cb_get_entry_count(void) {
    return g_entry_count;
}

/*
 * Add a SERVER_INFO_101 record using g_in_buf:
 *   name   = g_in_buf[0 .. name_len)
 *   domain = g_in_buf[domain_offset .. domain_offset + domain_len)
 */
WASM_EXPORT uint32_t cb_add_entry(
    uint32_t name_len,
    uint32_t domain_offset,
    uint32_t domain_len,
    uint32_t platform_id,
    uint32_t version_major,
    uint32_t version_minor,
    uint32_t sv101_type
) {
    uint32_t idx;
    cb_server_info_101_t *e;
    if (g_entry_count >= CB_MAX_ENTRIES) {
        return 0xFFFFFFFFu;
    }
    if (name_len >= CB_MAX_NAME_LEN) {
        name_len = CB_MAX_NAME_LEN - 1u;
    }
    if (domain_offset >= CB_IN_BUF_CAP) {
        domain_len = 0u;
    } else if (domain_offset + domain_len > CB_IN_BUF_CAP) {
        domain_len = CB_IN_BUF_CAP - domain_offset;
    }
    if (domain_len >= CB_DNS_MAX_NAME_BUFFER_LEN) {
        domain_len = CB_DNS_MAX_NAME_BUFFER_LEN - 1u;
    }
    idx = g_entry_count;
    e = &g_entries[idx];
    e->used = 1u;
    e->platform_id = platform_id;
    e->version_major = version_major;
    e->version_minor = version_minor;
    e->sv101_type = sv101_type;
    e->name_len = name_len;
    e->domain_len = domain_len;
    cb_zero_bytes(e->name, CB_MAX_NAME_LEN);
    cb_zero_bytes(e->domain, CB_DNS_MAX_NAME_BUFFER_LEN);
    if (name_len > 0u) {
        cb_copy_bytes(e->name, g_in_buf, name_len);
    }
    if (domain_len > 0u) {
        cb_copy_bytes(e->domain, g_in_buf + domain_offset, domain_len);
    }
    g_entry_count++;
    return idx;
}

WASM_EXPORT void cb_set_net_error(uint32_t dw_ret) {
    g_injected_err = dw_ret;
}

WASM_EXPORT uint32_t cb_get_last_ret(void) {
    return g_last_ret;
}

WASM_EXPORT uint32_t cb_get_total_entries(void) {
    return g_total_entries;
}

WASM_EXPORT uint32_t cb_get_entries_read(void) {
    return g_entries_read;
}

static uint8_t cb_entry_matches(const cb_server_info_101_t *e) {
    if (e->used == 0u) {
        return 0u;
    }
    if ((e->sv101_type & g_server_type) == 0u) {
        return 0u;
    }
    if (g_has_domain != 0u) {
        if (cb_domain_eq(e->domain, e->domain_len, g_domain, g_domain_len) == 0u) {
            return 0u;
        }
    }
    return 1u;
}

static void cb_format_net_error(uint32_t dw_ret) {
    cb_out_clear();
    cb_out_cstr("Error, making the actual call to NetServerEnum dwRet=");
    cb_out_u32(dw_ret);
    cb_out_char((uint8_t)'\n');
}

/*
 * Run the clusbrow.c NetServerEnum(NULL, 101, ..., pref_max_len,
 * &entriesRead, &totalEntries, serverType, pszDomainName, 0) flow and
 * format output identically to clusbrow.c lines 90-118.
 * Returns 0 on NERR_Success, 1 on error (matching wmain exit status).
 */
WASM_EXPORT uint32_t cb_run_enum(uint32_t level, uint32_t pref_max_len) {
    uint32_t i;
    uint32_t total = 0u;
    uint32_t read_count = 0u;
    uint32_t used_bytes = 0u;
    uint8_t  truncated = 0u;

    g_total_entries = 0u;
    g_entries_read = 0u;

    if (g_injected_err != CB_NERR_SUCCESS) {
        g_last_ret = g_injected_err;
        cb_format_net_error(g_last_ret);
        return 1u;
    }

    if (level != 101u) {
        g_last_ret = CB_ERROR_INVALID_LEVEL;
        cb_format_net_error(g_last_ret);
        return 1u;
    }

    /* Count all matching entries for totalEntries */
    for (i = 0u; i < g_entry_count; i++) {
        if (cb_entry_matches(&g_entries[i]) != 0u) {
            total++;
        }
    }

    /* Check if pref_max_len truncates the serialized SERVER_INFO_101 buffer */
    for (i = 0u; i < g_entry_count; i++) {
        uint32_t entry_bytes;
        if (cb_entry_matches(&g_entries[i]) == 0u) {
            continue;
        }
        entry_bytes = CB_ENTRY_WIRE_SIZE_32 + g_entries[i].name_len + 1u;
        if (pref_max_len != CB_MAX_PREFERRED_LENGTH && used_bytes + entry_bytes > pref_max_len) {
            truncated = 1u;
            break;
        }
        used_bytes += entry_bytes;
        read_count++;
    }

    g_total_entries = total;
    g_entries_read = read_count;

    if (truncated != 0u) {
        g_last_ret = CB_ERROR_MORE_DATA;
        cb_format_net_error(g_last_ret);
        return 1u;
    }

    g_last_ret = CB_NERR_SUCCESS;
    cb_out_clear();
    cb_out_cstr("Number of Entries found = ");
    cb_out_u32(total);
    cb_out_char((uint8_t)'\n');

    for (i = 0u; i < g_entry_count; i++) {
        const cb_server_info_101_t *e = &g_entries[i];
        uint32_t num_blanks = 0u;
        const char *label;
        if (cb_entry_matches(e) == 0u) {
            continue;
        }
        cb_out_bytes(e->name, e->name_len);
        /* clusbrow.c: numBlanks = 20 - wcslen(srvInfo->sv101_name) (clamped at 0) */
        if (e->name_len < CB_NAME_PAD_WIDTH) {
            num_blanks = CB_NAME_PAD_WIDTH - e->name_len;
        }
        cb_out_spaces(num_blanks);
        label = cb_class_label(cb_classify_server_type(e->sv101_type));
        cb_out_cstr(label);
        cb_out_char((uint8_t)'\n');
    }

    return 0u;
}

/* Constant accessors citing NT 5.1 headers */
WASM_EXPORT uint32_t cb_const_sv_type_cluster_nt(void) {
    return CB_SV_TYPE_CLUSTER_NT;
}

WASM_EXPORT uint32_t cb_const_sv_type_cluster_vs_nt(void) {
    return CB_SV_TYPE_CLUSTER_VS_NT;
}

WASM_EXPORT uint32_t cb_const_dns_max_name_buffer_len(void) {
    return CB_DNS_MAX_NAME_BUFFER_LEN;
}

WASM_EXPORT uint32_t cb_const_srv101_entry_count(void) {
    return CB_SRV101_ENTRY_COUNT;
}

WASM_EXPORT uint32_t cb_const_max_preferred_length(void) {
    return CB_MAX_PREFERRED_LENGTH;
}

WASM_EXPORT uint32_t cb_const_usage_str_len(void) {
    return cb_str_len_c("clusbrow [domain:<Domain name>] [servertype:CORE|VS]\n");
}
