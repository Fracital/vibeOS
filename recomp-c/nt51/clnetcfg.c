/*
 * NT 5.1 Cluster Network Configuration Library (clnetcfg) & Support RPC (clussprt)
 * Standalone freestanding C -> WASM32 module (0 imports, no heap, static buffers).
 *
 * Ported from NT 5.1 XPSP1 sources:
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/clnetcfg/clnetcfg.c
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/clnetcfg/clnettst.c
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/inc/clnetcfg.h
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/inc/clusrtl.h
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/clusapi.h
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/clussprt/clusprtp.h
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/clussprt/clussprt.c
 */

#include <stdint.h>

typedef uint8_t  u8;
typedef uint32_t u32;

/* -------------------------------------------------------------------------- */
/* Win32 / Cluster / RPC constants from NT 5.1 headers                        */
/* -------------------------------------------------------------------------- */

#define ERROR_SUCCESS                  0u
#define ERROR_NOT_ENOUGH_MEMORY        8u
#define ERROR_INVALID_PARAMETER        87u
#define ERROR_INSUFFICIENT_BUFFER      122u
#define ERROR_NOT_FOUND                1168u

/* base/cluster/clnetcfg/clnetcfg.c:38 */
#define CLNET_DEFAULT_NETWORK_PRIORITY 0xFFFFFFFFu

/* base/cluster/inc/clusrtl.h:983 */
#define CLRTL_NET_ADAPTER_HIDDEN       0x00000001u

/* public/sdk/inc/clusapi.h:2289-2294 (CLUSTER_NETWORK_ROLE) */
#define ClusterNetworkRoleNone              0u
#define ClusterNetworkRoleInternalUse       0x00000001u
#define ClusterNetworkRoleClientAccess      0x00000002u
#define ClusterNetworkRoleInternalAndClient 0x00000003u

/* public/sdk/inc/clusapi.h:2391-2397 (CLUSTER_NETINTERFACE_STATE) */
#define ClusterNetInterfaceStateUnknown 0xFFFFFFFFu
#define ClusterNetInterfaceUnavailable  0u
#define ClusterNetInterfaceFailed       1u
#define ClusterNetInterfaceUnreachable  2u
#define ClusterNetInterfaceUp           3u

/* Output list tags matching processing order in clnetcfg.c:1525-1530 */
#define CLNET_LIST_INPUT               0u
#define CLNET_LIST_DELETED_INTERFACE   1u
#define CLNET_LIST_UPDATED_INTERFACE   2u
#define CLNET_LIST_CREATED_INTERFACE   3u
#define CLNET_LIST_CREATED_NETWORK     4u
#define CLNET_LIST_UNCHANGED           5u

/* Conflict bitmask returned by clnet_detect_conflicts() */
#define CLNET_CONFLICT_DUP_ADAPTER_SUBNET 0x00000001u
#define CLNET_CONFLICT_DUP_IP             0x00000002u
#define CLNET_CONFLICT_DUP_NET_NAME       0x00000004u
#define CLNET_CONFLICT_INVALID_MASK       0x00000008u
#define CLNET_CONFLICT_ZERO_ADDR          0x00000010u
#define CLNET_CONFLICT_HIDDEN_USED        0x00000020u

/* base/cluster/clussprt/clusprtp.h:30 ('SULC') */
#define CLUSTER_SPRT_SIGNATURE         0x53554C43u

/* base/cluster/clussprt/clussprt.c:103-106 */
#define RPC_C_AUTHN_LEVEL_CONNECT      2u
#define RPC_C_AUTHN_WINNT              10u
#define RPC_C_AUTHZ_NAME               1u

/* Static capacities */
#define WASM_EXPORT(name) __attribute__((export_name(name)))

#define CLNET_BUF_SIZE                 4096u
#define CLNET_MAX_ADAPTERS             16u
#define CLNET_MAX_CONFIGS              16u
#define CLNET_MAX_NAME_LEN             64u
#define CLUSSPRT_MAX_HANDLES           8u
#define CLUSSPRT_MAX_BINDING_LEN       160u

/* -------------------------------------------------------------------------- */
/* Structures (no heap, fixed-size arrays)                                    */
/* -------------------------------------------------------------------------- */

typedef struct _CLNET_ADAPTER_REC {
    u32 active;
    u32 flags;
    u32 ip_addr;
    u32 net_mask;
    u32 net_addr;
    u32 guid_hash;
    u32 ignore;
    u32 name_len;
    u32 conn_len;
    u8  name[CLNET_MAX_NAME_LEN];
    u8  conn_name[CLNET_MAX_NAME_LEN];
} CLNET_ADAPTER_REC;

typedef struct _CLNET_CONFIG_REC {
    u32 active;
    u32 list_tag;
    u32 net_id;
    u32 net_addr;
    u32 net_mask;
    u32 role;
    u32 priority;
    u32 is_iface_valid;
    u32 update_net_name;
    u32 iface_adapter_guid;
    u32 iface_ip;
    u32 iface_state;
    u32 net_name_len;
    u32 iface_name_len;
    u8  net_name[CLNET_MAX_NAME_LEN];
    u8  iface_name[CLNET_MAX_NAME_LEN];
} CLNET_CONFIG_REC;

typedef struct _CLUSSPRT_REC {
    u32 signature;
    u32 active;
    u32 is_remote;
    u32 auth_level;
    u32 authn_svc;
    u32 binding_len;
    u32 propagated_events;
    u32 last_event_size;
    u8  binding[CLUSSPRT_MAX_BINDING_LEN];
} CLUSSPRT_REC;

/* -------------------------------------------------------------------------- */
/* Static state                                                               */
/* -------------------------------------------------------------------------- */

static u8 g_clnet_buf[CLNET_BUF_SIZE];
static CLNET_ADAPTER_REC g_adapters[CLNET_MAX_ADAPTERS];
static CLNET_CONFIG_REC  g_configs[CLNET_MAX_CONFIGS];
static CLUSSPRT_REC      g_sprt_handles[CLUSSPRT_MAX_HANDLES];

static u32 g_adapter_count;
static u32 g_config_count;
static u32 g_last_error;

static u32 g_matched_count;
static u32 g_new_count;
static u32 g_deleted_count;
static u32 g_updated_count;
static u32 g_created_iface_count;
static u32 g_unchanged_count;
static u32 g_hidden_adapter_count;
static u32 g_consumed_adapter_count;
static u32 g_total_propagated_events;
static u32 g_next_net_id = 100u;

static const u8 g_clusapi_uuid[] = "b97db8b2-4c63-11cf-bff6-08002be23f2f";
static const u8 g_lrpc_proto[]   = "ncalrpc";
static const u8 g_lrpc_ep[]      = "clusapi";
static const u8 g_np_proto[]     = "ncacn_np";
static const u8 g_np_ep[]        = "\\pipe\\clusapi";
static const u8 g_iface_sep[]    = " - ";

/* -------------------------------------------------------------------------- */
/* Freestanding byte/ASCII helpers (no memcpy/memset builtins)                */
/* -------------------------------------------------------------------------- */

static void zero_bytes(u8 *dst, u32 len) {
    u32 i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(u8 *dst, const u8 *src, u32 len) {
    u32 i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static u32 cstr_len(const u8 *s) {
    u32 n = 0u;
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

static u8 ascii_lower(u8 c) {
    if (c >= (u8)'A' && c <= (u8)'Z') {
        return (u8)(c + ((u8)'a' - (u8)'A'));
    }
    return c;
}

static u32 bytes_eq_ci(const u8 *a, u32 alen, const u8 *b, u32 blen) {
    u32 i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static u32 bytes_eq_cs(const u8 *a, u32 alen, const u8 *b, u32 blen) {
    u32 i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static u32 append_bytes(u8 *dst, u32 pos, u32 cap, const u8 *src, u32 len) {
    u32 i;
    for (i = 0u; i < len; i++) {
        if (pos >= cap) {
            return pos;
        }
        dst[pos++] = src[i];
    }
    return pos;
}

static u32 append_u32_dec(u8 *dst, u32 pos, u32 cap, u32 value) {
    u8 tmp[12];
    u32 n = 0u;
    if (value == 0u) {
        if (pos < cap) {
            dst[pos++] = (u8)'0';
        }
        return pos;
    }
    while (value > 0u && n < 12u) {
        u32 q = value / 10u;
        u32 r = value - (q * 10u);
        tmp[n++] = (u8)((u8)'0' + (u8)r);
        value = q;
    }
    while (n > 0u && pos < cap) {
        n--;
        dst[pos++] = tmp[n];
    }
    return pos;
}

static u32 buf_range_valid(u32 off, u32 len) {
    if (off > CLNET_BUF_SIZE) {
        return 0u;
    }
    if (len > CLNET_BUF_SIZE - off) {
        return 0u;
    }
    return 1u;
}

/* -------------------------------------------------------------------------- */
/* Shared static buffer exports                                               */
/* -------------------------------------------------------------------------- */

WASM_EXPORT("clnet_buf_ptr")
u32 clnet_buf_ptr(void) {
    return (u32)(uintptr_t)&g_clnet_buf[0];
}

WASM_EXPORT("clnet_buf_size")
u32 clnet_buf_size(void) {
    return CLNET_BUF_SIZE;
}

WASM_EXPORT("clnet_buf_clear")
void clnet_buf_clear(void) {
    zero_bytes(g_clnet_buf, CLNET_BUF_SIZE);
}

WASM_EXPORT("clnet_buf_write_byte")
void clnet_buf_write_byte(u32 off, u8 val) {
    if (off < CLNET_BUF_SIZE) {
        g_clnet_buf[off] = val;
    }
}

WASM_EXPORT("clnet_buf_read_byte")
u8 clnet_buf_read_byte(u32 off) {
    if (off < CLNET_BUF_SIZE) {
        return g_clnet_buf[off];
    }
    return 0u;
}

WASM_EXPORT("clnet_get_last_error")
u32 clnet_get_last_error(void) {
    return g_last_error;
}

/* -------------------------------------------------------------------------- */
/* Cluster network role & interface state validation (clusapi.h)              */
/* -------------------------------------------------------------------------- */

WASM_EXPORT("clnet_is_valid_network_role")
u32 clnet_is_valid_network_role(u32 role) {
    if (role == ClusterNetworkRoleNone ||
        role == ClusterNetworkRoleInternalUse ||
        role == ClusterNetworkRoleClientAccess ||
        role == ClusterNetworkRoleInternalAndClient) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT("clnet_validate_network_role")
u32 clnet_validate_network_role(u32 role) {
    if (clnet_is_valid_network_role(role)) {
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }
    g_last_error = ERROR_INVALID_PARAMETER;
    return ERROR_INVALID_PARAMETER;
}

WASM_EXPORT("clnet_role_allows_internal")
u32 clnet_role_allows_internal(u32 role) {
    return ((role & ClusterNetworkRoleInternalUse) != 0u) ? 1u : 0u;
}

WASM_EXPORT("clnet_role_allows_client")
u32 clnet_role_allows_client(u32 role) {
    return ((role & ClusterNetworkRoleClientAccess) != 0u) ? 1u : 0u;
}

WASM_EXPORT("clnet_is_valid_interface_state")
u32 clnet_is_valid_interface_state(u32 state) {
    if (state == ClusterNetInterfaceStateUnknown ||
        state == ClusterNetInterfaceUnavailable ||
        state == ClusterNetInterfaceFailed ||
        state == ClusterNetInterfaceUnreachable ||
        state == ClusterNetInterfaceUp) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT("clnet_compute_default_role")
u32 clnet_compute_default_role(u32 adapter_flags, u32 ip_addr) {
    if ((adapter_flags & CLRTL_NET_ADAPTER_HIDDEN) != 0u) {
        return ClusterNetworkRoleNone;
    }
    if (ip_addr == 0u) {
        return ClusterNetworkRoleNone;
    }
    /* Private RFC1918 subnets default to internal cluster use only;
       other routable addresses default to internal + client access. */
    {
        u32 o1 = (ip_addr >> 24) & 0xFFu;
        u32 o2 = (ip_addr >> 16) & 0xFFu;
        if (o1 == 10u ||
            (o1 == 172u && o2 >= 16u && o2 <= 31u) ||
            (o1 == 192u && o2 == 168u)) {
            return ClusterNetworkRoleInternalUse;
        }
    }
    return ClusterNetworkRoleInternalAndClient;
}

/* -------------------------------------------------------------------------- */
/* IPv4 / subnet mask / network-address computation                           */
/* -------------------------------------------------------------------------- */

WASM_EXPORT("clnet_is_valid_subnet_mask")
u32 clnet_is_valid_subnet_mask(u32 mask) {
    u32 inv;
    if (mask == 0u) {
        return 0u;
    }
    /* Contiguous leading 1s followed by trailing 0s iff (~mask) + 1 is power of 2 */
    inv = ~mask;
    return ((inv & (inv + 1u)) == 0u) ? 1u : 0u;
}

WASM_EXPORT("clnet_compute_network_address")
u32 clnet_compute_network_address(u32 ip_addr, u32 net_mask) {
    return (ip_addr & net_mask);
}

WASM_EXPORT("clnet_prefix_length_from_mask")
u32 clnet_prefix_length_from_mask(u32 mask) {
    u32 len = 0u;
    u32 bit = 0x80000000u;
    if (!clnet_is_valid_subnet_mask(mask)) {
        return 0xFFFFFFFFu;
    }
    while (bit != 0u && (mask & bit) != 0u) {
        len++;
        bit >>= 1;
    }
    return len;
}

WASM_EXPORT("clnet_mask_from_prefix_length")
u32 clnet_mask_from_prefix_length(u32 prefix) {
    if (prefix == 0u) {
        return 0u;
    }
    if (prefix >= 32u) {
        return 0xFFFFFFFFu;
    }
    return (0xFFFFFFFFu << (32u - prefix));
}

WASM_EXPORT("clnet_is_same_network")
u32 clnet_is_same_network(u32 ip_a, u32 mask_a, u32 ip_b, u32 mask_b) {
    if (!clnet_is_valid_subnet_mask(mask_a) || !clnet_is_valid_subnet_mask(mask_b)) {
        return 0u;
    }
    if (mask_a != mask_b) {
        return 0u;
    }
    return ((ip_a & mask_a) == (ip_b & mask_b)) ? 1u : 0u;
}

WASM_EXPORT("clnet_format_ipv4")
u32 clnet_format_ipv4(u32 ip_addr, u32 out_off, u32 out_cap) {
    u8 tmp[16];
    u32 pos = 0u;
    u32 shift = 24u;
    u32 i;
    if (!buf_range_valid(out_off, out_cap)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    for (i = 0u; i < 4u; i++) {
        u32 octet = (ip_addr >> shift) & 0xFFu;
        pos = append_u32_dec(tmp, pos, 16u, octet);
        if (i < 3u && pos < 16u) {
            tmp[pos++] = (u8)'.';
        }
        shift -= 8u;
    }
    if (pos >= out_cap) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    copy_bytes(&g_clnet_buf[out_off], tmp, pos);
    g_clnet_buf[out_off + pos] = 0u;
    g_last_error = ERROR_SUCCESS;
    return pos;
}

WASM_EXPORT("clnet_parse_ipv4")
u32 clnet_parse_ipv4(u32 str_off, u32 str_len) {
    u32 i = 0u;
    u32 octets[4];
    u32 idx = 0u;
    u32 val = 0u;
    u32 digits = 0u;

    if (!buf_range_valid(str_off, str_len) || str_len == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    octets[0] = 0u;
    octets[1] = 0u;
    octets[2] = 0u;
    octets[3] = 0u;

    for (i = 0u; i < str_len; i++) {
        u8 c = g_clnet_buf[str_off + i];
        if (c >= (u8)'0' && c <= (u8)'9') {
            val = (val * 10u) + (u32)(c - (u8)'0');
            digits++;
            if (digits > 3u || val > 255u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return 0u;
            }
        } else if (c == (u8)'.') {
            if (digits == 0u || idx >= 3u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return 0u;
            }
            octets[idx++] = val;
            val = 0u;
            digits = 0u;
        } else {
            g_last_error = ERROR_INVALID_PARAMETER;
            return 0u;
        }
    }

    if (idx != 3u || digits == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    octets[3] = val;
    g_last_error = ERROR_SUCCESS;
    return (octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3];
}

/* -------------------------------------------------------------------------- */
/* Configuration engine state & helpers (clnetcfg.c)                          */
/* -------------------------------------------------------------------------- */

WASM_EXPORT("clnet_reset")
void clnet_reset(void) {
    u32 i;
    for (i = 0u; i < CLNET_MAX_ADAPTERS; i++) {
        zero_bytes((u8 *)&g_adapters[i], (u32)sizeof(CLNET_ADAPTER_REC));
    }
    for (i = 0u; i < CLNET_MAX_CONFIGS; i++) {
        zero_bytes((u8 *)&g_configs[i], (u32)sizeof(CLNET_CONFIG_REC));
    }
    g_adapter_count = 0u;
    g_config_count = 0u;
    g_matched_count = 0u;
    g_new_count = 0u;
    g_deleted_count = 0u;
    g_updated_count = 0u;
    g_created_iface_count = 0u;
    g_unchanged_count = 0u;
    g_hidden_adapter_count = 0u;
    g_consumed_adapter_count = 0u;
    g_next_net_id = 100u;
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT("clnet_add_adapter")
u32 clnet_add_adapter(
    u32 flags,
    u32 ip_addr,
    u32 net_mask,
    u32 guid_hash,
    u32 name_off,
    u32 name_len,
    u32 conn_off,
    u32 conn_len
) {
    CLNET_ADAPTER_REC *rec;
    u32 idx;
    if (g_adapter_count >= CLNET_MAX_ADAPTERS) {
        g_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return 0xFFFFFFFFu;
    }
    if (!buf_range_valid(name_off, name_len) || !buf_range_valid(conn_off, conn_len)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFu;
    }
    if (name_len >= CLNET_MAX_NAME_LEN) {
        name_len = CLNET_MAX_NAME_LEN - 1u;
    }
    if (conn_len >= CLNET_MAX_NAME_LEN) {
        conn_len = CLNET_MAX_NAME_LEN - 1u;
    }
    idx = g_adapter_count++;
    rec = &g_adapters[idx];
    zero_bytes((u8 *)rec, (u32)sizeof(CLNET_ADAPTER_REC));
    rec->active = 1u;
    rec->flags = flags;
    rec->ip_addr = ip_addr;
    rec->net_mask = net_mask;
    rec->net_addr = ip_addr & net_mask;
    rec->guid_hash = guid_hash;
    rec->ignore = 0u;
    rec->name_len = name_len;
    rec->conn_len = conn_len;
    copy_bytes(rec->name, &g_clnet_buf[name_off], name_len);
    copy_bytes(rec->conn_name, &g_clnet_buf[conn_off], conn_len);
    g_last_error = ERROR_SUCCESS;
    return idx;
}

WASM_EXPORT("clnet_add_config")
u32 clnet_add_config(
    u32 net_id,
    u32 net_addr,
    u32 net_mask,
    u32 role,
    u32 priority,
    u32 is_iface_valid,
    u32 iface_adapter_guid,
    u32 iface_ip,
    u32 net_name_off,
    u32 net_name_len
) {
    CLNET_CONFIG_REC *rec;
    u32 idx;
    if (g_config_count >= CLNET_MAX_CONFIGS) {
        g_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return 0xFFFFFFFFu;
    }
    if (!buf_range_valid(net_name_off, net_name_len)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFu;
    }
    if (net_name_len >= CLNET_MAX_NAME_LEN) {
        net_name_len = CLNET_MAX_NAME_LEN - 1u;
    }
    idx = g_config_count++;
    rec = &g_configs[idx];
    zero_bytes((u8 *)rec, (u32)sizeof(CLNET_CONFIG_REC));
    rec->active = 1u;
    rec->list_tag = CLNET_LIST_INPUT;
    rec->net_id = net_id;
    rec->net_addr = net_addr;
    rec->net_mask = net_mask;
    rec->role = role;
    rec->priority = priority;
    rec->is_iface_valid = is_iface_valid ? 1u : 0u;
    rec->iface_adapter_guid = iface_adapter_guid;
    rec->iface_ip = iface_ip;
    rec->iface_state = is_iface_valid ? ClusterNetInterfaceUnavailable : ClusterNetInterfaceStateUnknown;
    rec->net_name_len = net_name_len;
    copy_bytes(rec->net_name, &g_clnet_buf[net_name_off], net_name_len);
    g_last_error = ERROR_SUCCESS;
    return idx;
}

/* Port of ClNetpIsNetworkNameUnique (clnetcfg.c:135-199) */
static u32 is_name_unique_internal(const u8 *name, u32 len) {
    u32 i;
    for (i = 0u; i < g_config_count; i++) {
        if (g_configs[i].active &&
            bytes_eq_ci(name, len, g_configs[i].net_name, g_configs[i].net_name_len)) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT("clnet_is_network_name_unique")
u32 clnet_is_network_name_unique(u32 name_off, u32 name_len) {
    if (!buf_range_valid(name_off, name_len)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    g_last_error = ERROR_SUCCESS;
    return is_name_unique_internal(&g_clnet_buf[name_off], name_len);
}

/* Port of ClNetpMakeNetworkName + ClNetpMakeUniqueNetworkName (clnetcfg.c:202-360) */
static u32 make_unique_name_internal(const u8 *base, u32 base_len, u8 *out, u32 cap) {
    u32 stem_len = base_len;
    u32 len;
    u32 instance = 1u;

    if (stem_len >= cap) {
        stem_len = cap - 1u;
    }

    copy_bytes(out, base, stem_len);
    out[stem_len] = 0u;
    len = stem_len;

    if (is_name_unique_internal(out, len)) {
        return len;
    }

    /* Strip existing "(NNN)" instance suffix (1..3 digits) if present. */
    if (stem_len > 3u && base[stem_len - 1u] == (u8)')') {
        u32 p = stem_len - 2u;
        u32 digits = 0u;
        while (p > 0u) {
            if (base[p] == (u8)'(') {
                if (digits > 0u && digits <= 3u) {
                    u32 k;
                    u32 ok = 1u;
                    for (k = p + 1u; k < stem_len - 1u; k++) {
                        if (base[k] < (u8)'0' || base[k] > (u8)'9') {
                            ok = 0u;
                            break;
                        }
                    }
                    if (ok) {
                        stem_len = p;
                    }
                }
                break;
            }
            p--;
            digits++;
        }
    }

    while (instance < 1000u) {
        u32 pos = 0u;
        pos = append_bytes(out, pos, cap - 1u, base, stem_len);
        if (pos < cap - 1u) {
            out[pos++] = (u8)'(';
        }
        pos = append_u32_dec(out, pos, cap - 1u, instance);
        if (pos < cap - 1u) {
            out[pos++] = (u8)')';
        }
        out[pos] = 0u;
        if (is_name_unique_internal(out, pos)) {
            return pos;
        }
        instance++;
    }
    return len;
}

WASM_EXPORT("clnet_make_unique_network_name")
u32 clnet_make_unique_network_name(u32 base_off, u32 base_len, u32 out_off, u32 out_cap) {
    u32 n;
    if (!buf_range_valid(base_off, base_len) || !buf_range_valid(out_off, out_cap) || out_cap == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    n = make_unique_name_internal(&g_clnet_buf[base_off], base_len, &g_clnet_buf[out_off], out_cap);
    g_last_error = ERROR_SUCCESS;
    return n;
}

/* Port of ClNetMakeInterfaceName (clnetcfg.c:1453-1500): "<prefix><net> - <node>" */
WASM_EXPORT("clnet_make_interface_name")
u32 clnet_make_interface_name(
    u32 prefix_off,
    u32 prefix_len,
    u32 net_off,
    u32 net_len,
    u32 node_off,
    u32 node_len,
    u32 out_off,
    u32 out_cap
) {
    u32 pos = 0u;
    u32 need;
    if (!buf_range_valid(prefix_off, prefix_len) ||
        !buf_range_valid(net_off, net_len) ||
        !buf_range_valid(node_off, node_len) ||
        !buf_range_valid(out_off, out_cap) ||
        out_cap == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    need = prefix_len + net_len + 3u + node_len + 1u;
    if (need > out_cap) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    pos = append_bytes(&g_clnet_buf[out_off], pos, out_cap - 1u, &g_clnet_buf[prefix_off], prefix_len);
    pos = append_bytes(&g_clnet_buf[out_off], pos, out_cap - 1u, &g_clnet_buf[net_off], net_len);
    pos = append_bytes(&g_clnet_buf[out_off], pos, out_cap - 1u, g_iface_sep, 3u);
    pos = append_bytes(&g_clnet_buf[out_off], pos, out_cap - 1u, &g_clnet_buf[node_off], node_len);
    g_clnet_buf[out_off + pos] = 0u;
    g_last_error = ERROR_SUCCESS;
    return pos;
}

/* Port of ClNetpConsumeAdaptersOnNetwork (clnetcfg.c:69-116) */
static void consume_adapters_on_network(u32 net_addr, u32 net_mask) {
    u32 i;
    for (i = 0u; i < g_adapter_count; i++) {
        CLNET_ADAPTER_REC *a = &g_adapters[i];
        if (a->active && !a->ignore &&
            a->net_addr == net_addr &&
            a->net_mask == net_mask) {
            a->ignore = 1u;
            g_consumed_adapter_count++;
        }
    }
}

static u32 find_adapter_by_guid(u32 guid_hash) {
    u32 i;
    for (i = 0u; i < g_adapter_count; i++) {
        CLNET_ADAPTER_REC *a = &g_adapters[i];
        if (a->active && !a->ignore && a->guid_hash == guid_hash) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

static u32 find_adapter_by_network(u32 net_addr, u32 net_mask) {
    u32 i;
    for (i = 0u; i < g_adapter_count; i++) {
        CLNET_ADAPTER_REC *a = &g_adapters[i];
        if (a->active && !a->ignore &&
            a->net_addr == net_addr &&
            a->net_mask == net_mask) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

/* Port of ClNetConfigureNetworks (clnetcfg.c:1503-2190) */
WASM_EXPORT("clnet_configure_networks")
u32 clnet_configure_networks(u32 default_role, u32 net_name_has_precedence) {
    u32 i;
    u32 orig_config_count = g_config_count;

    if (!clnet_is_valid_network_role(default_role)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    g_matched_count = 0u;
    g_new_count = 0u;
    g_deleted_count = 0u;
    g_updated_count = 0u;
    g_created_iface_count = 0u;
    g_unchanged_count = 0u;
    g_hidden_adapter_count = 0u;
    g_consumed_adapter_count = 0u;

    /* Ignore hidden adapters and adapters with primary address 0.0.0.0 */
    for (i = 0u; i < g_adapter_count; i++) {
        CLNET_ADAPTER_REC *a = &g_adapters[i];
        if (!a->active) {
            continue;
        }
        a->ignore = 0u;
        a->net_addr = a->ip_addr & a->net_mask;
        if ((a->flags & CLRTL_NET_ADAPTER_HIDDEN) != 0u || a->ip_addr == 0u ||
            !clnet_is_valid_subnet_mask(a->net_mask)) {
            a->ignore = 1u;
            g_hidden_adapter_count++;
        }
    }

    /* Phase 1: Examine existing cluster network definitions */
    for (i = 0u; i < orig_config_count; i++) {
        CLNET_CONFIG_REC *c = &g_configs[i];
        u32 adapter_idx = 0xFFFFFFFFu;
        u32 new_adapter = 0u;

        if (!c->active) {
            continue;
        }

        if (c->is_iface_valid) {
            /* Try previously bound adapter first */
            u32 old_idx = find_adapter_by_guid(c->iface_adapter_guid);
            if (old_idx != 0xFFFFFFFFu &&
                g_adapters[old_idx].net_addr == c->net_addr &&
                g_adapters[old_idx].net_mask == c->net_mask) {
                adapter_idx = old_idx;
                new_adapter = 0u;
            } else {
                /* Search for a new adapter on the same network */
                adapter_idx = find_adapter_by_network(c->net_addr, c->net_mask);
                if (adapter_idx != 0xFFFFFFFFu) {
                    new_adapter = 1u;
                }
            }

            if (adapter_idx != 0xFFFFFFFFu) {
                CLNET_ADAPTER_REC *a = &g_adapters[adapter_idx];
                u32 changed = 0u;
                u32 effective_precedence = new_adapter ? 1u : (net_name_has_precedence ? 1u : 0u);

                if (new_adapter) {
                    c->iface_adapter_guid = a->guid_hash;
                    changed = 1u;
                }
                if (c->iface_ip != a->ip_addr) {
                    c->iface_ip = a->ip_addr;
                    changed = 1u;
                }
                if (!bytes_eq_cs(c->net_name, c->net_name_len, a->conn_name, a->conn_len)) {
                    if (!effective_precedence && a->conn_len > 0u) {
                        u8 tmp_name[CLNET_MAX_NAME_LEN];
                        u32 tmp_len = make_unique_name_internal(
                            a->conn_name, a->conn_len, tmp_name, CLNET_MAX_NAME_LEN
                        );
                        copy_bytes(c->net_name, tmp_name, tmp_len);
                        c->net_name[tmp_len] = 0u;
                        c->net_name_len = tmp_len;
                        c->update_net_name = 1u;
                        changed = 1u;
                    }
                }
                if (changed) {
                    c->list_tag = CLNET_LIST_UPDATED_INTERFACE;
                    g_updated_count++;
                } else {
                    c->list_tag = CLNET_LIST_UNCHANGED;
                    g_unchanged_count++;
                }
            } else {
                c->list_tag = CLNET_LIST_DELETED_INTERFACE;
                g_deleted_count++;
            }
        } else {
            /* Node was not previously attached to this network */
            adapter_idx = find_adapter_by_network(c->net_addr, c->net_mask);
            if (adapter_idx != 0xFFFFFFFFu) {
                CLNET_ADAPTER_REC *a = &g_adapters[adapter_idx];
                c->is_iface_valid = 1u;
                c->iface_adapter_guid = a->guid_hash;
                c->iface_ip = a->ip_addr;
                c->iface_state = ClusterNetInterfaceUnavailable;
                c->list_tag = CLNET_LIST_CREATED_INTERFACE;
                g_created_iface_count++;
            } else {
                c->list_tag = CLNET_LIST_UNCHANGED;
                g_unchanged_count++;
            }
        }

        if (adapter_idx != 0xFFFFFFFFu) {
            u32 net_addr = g_adapters[adapter_idx].net_addr;
            u32 net_mask = g_adapters[adapter_idx].net_mask;
            consume_adapters_on_network(net_addr, net_mask);
            g_matched_count++;
        }
    }

    /* Phase 2: Create new networks for remaining unconsumed adapters */
    for (i = 0u; i < g_adapter_count; i++) {
        CLNET_ADAPTER_REC *a = &g_adapters[i];
        if (!a->active || a->ignore) {
            continue;
        }
        if (g_config_count >= CLNET_MAX_CONFIGS) {
            g_last_error = ERROR_NOT_ENOUGH_MEMORY;
            return ERROR_NOT_ENOUGH_MEMORY;
        }
        {
            CLNET_CONFIG_REC *nc = &g_configs[g_config_count++];
            u8 tmp_name[CLNET_MAX_NAME_LEN];
            u32 tmp_len;
            zero_bytes((u8 *)nc, (u32)sizeof(CLNET_CONFIG_REC));
            nc->active = 1u;
            nc->list_tag = CLNET_LIST_CREATED_NETWORK;
            nc->net_id = g_next_net_id++;
            nc->net_addr = a->net_addr;
            nc->net_mask = a->net_mask;
            nc->role = default_role;
            nc->priority = CLNET_DEFAULT_NETWORK_PRIORITY;
            nc->is_iface_valid = 1u;
            nc->iface_adapter_guid = a->guid_hash;
            nc->iface_ip = a->ip_addr;
            nc->iface_state = ClusterNetInterfaceUnavailable;
            if (a->conn_len > 0u) {
                tmp_len = make_unique_name_internal(
                    a->conn_name, a->conn_len, tmp_name, CLNET_MAX_NAME_LEN
                );
            } else {
                tmp_len = make_unique_name_internal(
                    a->name, a->name_len, tmp_name, CLNET_MAX_NAME_LEN
                );
            }
            copy_bytes(nc->net_name, tmp_name, tmp_len);
            nc->net_name[tmp_len] = 0u;
            nc->net_name_len = tmp_len;
        }
        consume_adapters_on_network(a->net_addr, a->net_mask);
        g_new_count++;
    }

    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* Interface & network conflict detector */
WASM_EXPORT("clnet_detect_conflicts")
u32 clnet_detect_conflicts(void) {
    u32 mask = 0u;
    u32 i;
    u32 j;

    for (i = 0u; i < g_adapter_count; i++) {
        CLNET_ADAPTER_REC *a = &g_adapters[i];
        if (!a->active) {
            continue;
        }
        if ((a->flags & CLRTL_NET_ADAPTER_HIDDEN) != 0u) {
            /* Check if any config entry still references this hidden adapter */
            for (j = 0u; j < g_config_count; j++) {
                if (g_configs[j].active && g_configs[j].is_iface_valid &&
                    g_configs[j].iface_adapter_guid == a->guid_hash) {
                    mask |= CLNET_CONFLICT_HIDDEN_USED;
                }
            }
        }
        if (a->ip_addr == 0u) {
            mask |= CLNET_CONFLICT_ZERO_ADDR;
        }
        if (!clnet_is_valid_subnet_mask(a->net_mask)) {
            mask |= CLNET_CONFLICT_INVALID_MASK;
        }
        for (j = i + 1u; j < g_adapter_count; j++) {
            CLNET_ADAPTER_REC *b = &g_adapters[j];
            if (!b->active) {
                continue;
            }
            if (a->ip_addr != 0u && a->ip_addr == b->ip_addr) {
                mask |= CLNET_CONFLICT_DUP_IP;
            }
            if (clnet_is_same_network(a->ip_addr, a->net_mask, b->ip_addr, b->net_mask)) {
                mask |= CLNET_CONFLICT_DUP_ADAPTER_SUBNET;
            }
        }
    }

    for (i = 0u; i < g_config_count; i++) {
        if (!g_configs[i].active) {
            continue;
        }
        for (j = i + 1u; j < g_config_count; j++) {
            if (!g_configs[j].active) {
                continue;
            }
            if (bytes_eq_ci(g_configs[i].net_name, g_configs[i].net_name_len,
                            g_configs[j].net_name, g_configs[j].net_name_len)) {
                mask |= CLNET_CONFLICT_DUP_NET_NAME;
            }
        }
    }

    return mask;
}

/* Result accessors */
WASM_EXPORT("clnet_get_config_count")
u32 clnet_get_config_count(void) { return g_config_count; }
WASM_EXPORT("clnet_get_adapter_count")
u32 clnet_get_adapter_count(void) { return g_adapter_count; }
WASM_EXPORT("clnet_get_matched_count")
u32 clnet_get_matched_count(void) { return g_matched_count; }
WASM_EXPORT("clnet_get_new_count")
u32 clnet_get_new_count(void) { return g_new_count; }
WASM_EXPORT("clnet_get_deleted_count")
u32 clnet_get_deleted_count(void) { return g_deleted_count; }
WASM_EXPORT("clnet_get_updated_count")
u32 clnet_get_updated_count(void) { return g_updated_count; }
WASM_EXPORT("clnet_get_created_iface_count")
u32 clnet_get_created_iface_count(void) { return g_created_iface_count; }
WASM_EXPORT("clnet_get_unchanged_count")
u32 clnet_get_unchanged_count(void) { return g_unchanged_count; }
WASM_EXPORT("clnet_get_hidden_adapter_count")
u32 clnet_get_hidden_adapter_count(void) { return g_hidden_adapter_count; }
WASM_EXPORT("clnet_get_consumed_adapter_count")
u32 clnet_get_consumed_adapter_count(void) { return g_consumed_adapter_count; }

WASM_EXPORT("clnet_get_config_list_tag")
u32 clnet_get_config_list_tag(u32 idx) {
    return (idx < g_config_count) ? g_configs[idx].list_tag : 0xFFFFFFFFu;
}
WASM_EXPORT("clnet_get_config_role")
u32 clnet_get_config_role(u32 idx) {
    return (idx < g_config_count) ? g_configs[idx].role : 0xFFFFFFFFu;
}
WASM_EXPORT("clnet_get_config_priority")
u32 clnet_get_config_priority(u32 idx) {
    return (idx < g_config_count) ? g_configs[idx].priority : 0u;
}
WASM_EXPORT("clnet_get_config_net_addr")
u32 clnet_get_config_net_addr(u32 idx) {
    return (idx < g_config_count) ? g_configs[idx].net_addr : 0u;
}
WASM_EXPORT("clnet_get_config_iface_ip")
u32 clnet_get_config_iface_ip(u32 idx) {
    return (idx < g_config_count) ? g_configs[idx].iface_ip : 0u;
}
WASM_EXPORT("clnet_get_config_net_name")
u32 clnet_get_config_net_name(u32 idx, u32 out_off, u32 out_cap) {
    if (idx >= g_config_count || !buf_range_valid(out_off, out_cap) || out_cap == 0u) {
        return 0u;
    }
    {
        u32 len = g_configs[idx].net_name_len;
        if (len >= out_cap) {
            len = out_cap - 1u;
        }
        copy_bytes(&g_clnet_buf[out_off], g_configs[idx].net_name, len);
        g_clnet_buf[out_off + len] = 0u;
        return len;
    }
}
WASM_EXPORT("clnet_get_adapter_ignored")
u32 clnet_get_adapter_ignored(u32 idx) {
    return (idx < g_adapter_count) ? g_adapters[idx].ignore : 0xFFFFFFFFu;
}

/* -------------------------------------------------------------------------- */
/* Cluster Support RPC helpers (base/cluster/clussprt/clussprt.c, clusprtp.h) */
/* -------------------------------------------------------------------------- */

static u32 format_rpc_binding(
    const u8 *cluster_name,
    u32 name_len,
    u8 *out,
    u32 cap
) {
    u32 pos = 0u;
    if (cap == 0u) {
        return 0u;
    }
    pos = append_bytes(out, pos, cap - 1u, g_clusapi_uuid, cstr_len(g_clusapi_uuid));
    if (pos < cap - 1u) {
        out[pos++] = (u8)'@';
    }
    if (name_len == 0u) {
        /* Local cluster service: ncalrpc:[clusapi] */
        pos = append_bytes(out, pos, cap - 1u, g_lrpc_proto, cstr_len(g_lrpc_proto));
        if (pos < cap - 1u) {
            out[pos++] = (u8)':';
        }
        if (pos < cap - 1u) {
            out[pos++] = (u8)'[';
        }
        pos = append_bytes(out, pos, cap - 1u, g_lrpc_ep, cstr_len(g_lrpc_ep));
        if (pos < cap - 1u) {
            out[pos++] = (u8)']';
        }
    } else {
        /* Remote cluster service: ncacn_np:<name>[\pipe\clusapi] */
        pos = append_bytes(out, pos, cap - 1u, g_np_proto, cstr_len(g_np_proto));
        if (pos < cap - 1u) {
            out[pos++] = (u8)':';
        }
        pos = append_bytes(out, pos, cap - 1u, cluster_name, name_len);
        if (pos < cap - 1u) {
            out[pos++] = (u8)'[';
        }
        pos = append_bytes(out, pos, cap - 1u, g_np_ep, cstr_len(g_np_ep));
        if (pos < cap - 1u) {
            out[pos++] = (u8)']';
        }
    }
    out[pos] = 0u;
    return pos;
}

WASM_EXPORT("clussprt_format_binding")
u32 clussprt_format_binding(u32 name_off, u32 name_len, u32 out_off, u32 out_cap) {
    u32 n;
    if (!buf_range_valid(name_off, name_len) || !buf_range_valid(out_off, out_cap) || out_cap == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    n = format_rpc_binding(&g_clnet_buf[name_off], name_len, &g_clnet_buf[out_off], out_cap);
    g_last_error = ERROR_SUCCESS;
    return n;
}

/* Returns 1-based handle on success, 0 on failure (matching NULL handle). */
WASM_EXPORT("clussprt_bind")
u32 clussprt_bind(u32 name_off, u32 name_len) {
    u32 i;
    if (!buf_range_valid(name_off, name_len)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    for (i = 0u; i < CLUSSPRT_MAX_HANDLES; i++) {
        if (!g_sprt_handles[i].active) {
            CLUSSPRT_REC *h = &g_sprt_handles[i];
            zero_bytes((u8 *)h, (u32)sizeof(CLUSSPRT_REC));
            h->signature = CLUSTER_SPRT_SIGNATURE;
            h->active = 1u;
            h->is_remote = (name_len > 0u) ? 1u : 0u;
            h->auth_level = RPC_C_AUTHN_LEVEL_CONNECT;
            h->authn_svc = RPC_C_AUTHN_WINNT;
            h->binding_len = format_rpc_binding(
                &g_clnet_buf[name_off], name_len, h->binding, CLUSSPRT_MAX_BINDING_LEN
            );
            g_last_error = ERROR_SUCCESS;
            return i + 1u;
        }
    }
    g_last_error = ERROR_NOT_ENOUGH_MEMORY;
    return 0u;
}

WASM_EXPORT("clussprt_unbind")
u32 clussprt_unbind(u32 handle) {
    u32 idx;
    if (handle == 0u || handle > CLUSSPRT_MAX_HANDLES) {
        return ERROR_INVALID_PARAMETER;
    }
    idx = handle - 1u;
    if (!g_sprt_handles[idx].active || g_sprt_handles[idx].signature != CLUSTER_SPRT_SIGNATURE) {
        return ERROR_INVALID_PARAMETER;
    }
    zero_bytes((u8 *)&g_sprt_handles[idx], (u32)sizeof(CLUSSPRT_REC));
    return ERROR_SUCCESS;
}

WASM_EXPORT("clussprt_propagate_events")
u32 clussprt_propagate_events(u32 handle, u32 event_info_size, u32 data_off) {
    u32 idx;
    if (handle == 0u || handle > CLUSSPRT_MAX_HANDLES) {
        return ERROR_INVALID_PARAMETER;
    }
    idx = handle - 1u;
    if (!g_sprt_handles[idx].active || g_sprt_handles[idx].signature != CLUSTER_SPRT_SIGNATURE) {
        return ERROR_INVALID_PARAMETER;
    }
    if (event_info_size == 0u || !buf_range_valid(data_off, event_info_size)) {
        return ERROR_INVALID_PARAMETER;
    }
    g_sprt_handles[idx].propagated_events++;
    g_sprt_handles[idx].last_event_size = event_info_size;
    g_total_propagated_events++;
    return ERROR_SUCCESS;
}

WASM_EXPORT("clussprt_get_handle_binding")
u32 clussprt_get_handle_binding(u32 handle, u32 out_off, u32 out_cap) {
    u32 idx;
    if (handle == 0u || handle > CLUSSPRT_MAX_HANDLES ||
        !buf_range_valid(out_off, out_cap) || out_cap == 0u) {
        return 0u;
    }
    idx = handle - 1u;
    if (!g_sprt_handles[idx].active || g_sprt_handles[idx].signature != CLUSTER_SPRT_SIGNATURE) {
        return 0u;
    }
    {
        u32 len = g_sprt_handles[idx].binding_len;
        if (len >= out_cap) {
            len = out_cap - 1u;
        }
        copy_bytes(&g_clnet_buf[out_off], g_sprt_handles[idx].binding, len);
        g_clnet_buf[out_off + len] = 0u;
        return len;
    }
}

WASM_EXPORT("clussprt_get_handle_signature")
u32 clussprt_get_handle_signature(u32 handle) {
    if (handle == 0u || handle > CLUSSPRT_MAX_HANDLES || !g_sprt_handles[handle - 1u].active) {
        return 0u;
    }
    return g_sprt_handles[handle - 1u].signature;
}

WASM_EXPORT("clussprt_get_auth_level")
u32 clussprt_get_auth_level(void) { return RPC_C_AUTHN_LEVEL_CONNECT; }
WASM_EXPORT("clussprt_get_authn_svc")
u32 clussprt_get_authn_svc(void)  { return RPC_C_AUTHN_WINNT; }
WASM_EXPORT("clussprt_get_event_count")
u32 clussprt_get_event_count(void) { return g_total_propagated_events; }
