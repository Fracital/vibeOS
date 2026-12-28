/*
 * NT 5.1 Cluster IP Address Resource DLL standalone C->WASM module.
 *
 * Ported from /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/resdll/ipaddr/:
 *   - ipaddr.c  (IPA_RESOURCE, IPA_PRIVATE_PROPS, INVALID_NTE_CONTEXT,
 *                NETWORK_ID_LENGTH, NETINTERFACE_ID_LENGTH, MAX_NODE_ID_LENGTH,
 *                IpaCreateNte, IpaDeleteNte, IpaCreateNbtInterface,
 *                IpaDeleteNbtInterface, IpaValidateAndOfflineInterfaces,
 *                IpaDoOfflineProcessing, IpaInternalOffline, IpaOffline,
 *                IpaTerminate, IpaOnline, IpaOnlineThread,
 *                IpaInternalLooksAlive, IpaLooksAlive, IpaIsAlive,
 *                IpaValidatePrivateResProperties)
 *   - nteapi.h  (TCPIP_NTE_INFO, TCPIP_NTE_DYNAMIC)
 *   - nteapi.c  (TcpipAddNTE, TcpipDeleteNTE, TcpipSetNTEAddress,
 *                TcpipGetNTEInfo, NbtAddInterface, NbtDeleteInterface,
 *                NbtBindInterface, NbtSetWinsAddrInterface,
 *                NbtGetWinsAddresses, NbtGetInterfaceInfo)
 *   - util.h    (UnicodeInetAddr declaration)
 *   - util.c    (IP_ADDRESS_STRING_LENGTH, dotted-quad parsing)
 *
 * Validation helpers mirrored from NT 5.1:
 *   - base/cluster/clusrtl/tcpcfg.c
 *     (ClRtlIsValidTcpipAddress, ClRtlIsValidTcpipSubnetMask,
 *      ClRtlIsValidTcpipAddressAndSubnetMask)
 *   - public/sdk/inc/clusapi.h   (CLUSTER_RESOURCE_STATE)
 *   - public/sdk/inc/winerror.h  (Win32 cluster/IP error codes)
 *
 * Freestanding: no libc, no heap, no memcpy/memset, no 64-bit math.
 */

#include <stdint.h>

typedef uint8_t  u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef int32_t  s32;

/* -------------------------------------------------------------------------- */
/* Constants from base/cluster/resdll/ipaddr/ipaddr.c                         */
/* -------------------------------------------------------------------------- */

#define INVALID_NTE_CONTEXT         0xFFFFFFFFu
#define MAX_NODE_ID_LENGTH          5u
#define NETINTERFACE_ID_LENGTH      36u /* size of a GUID */
#define NETWORK_ID_LENGTH           36u

/* From base/cluster/resdll/ipaddr/util.c */
#define IP_ADDRESS_STRING_LENGTH    16u

/* From base/cluster/resdll/ipaddr/nteapi.h */
#define TCPIP_NTE_DYNAMIC           0x00000010u

/* From public/sdk/inc/clusapi.h (CLUSTER_RESOURCE_STATE) */
#define CLUSTER_RESOURCE_STATE_UNKNOWN      0xFFFFFFFFu /* -1 */
#define CLUSTER_RESOURCE_INHERITED          0u
#define CLUSTER_RESOURCE_INITIALIZING       1u
#define CLUSTER_RESOURCE_ONLINE             2u
#define CLUSTER_RESOURCE_OFFLINE            3u
#define CLUSTER_RESOURCE_FAILED             4u
#define CLUSTER_RESOURCE_PENDING            128u
#define CLUSTER_RESOURCE_ONLINE_PENDING     129u
#define CLUSTER_RESOURCE_OFFLINE_PENDING    130u

/* From public/sdk/inc/winerror.h */
#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_DATA              13u
#define ERROR_DEV_NOT_EXIST             55u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_OPERATION_ABORTED         995u
#define ERROR_IO_PENDING                997u
#define ERROR_RESOURCE_NOT_AVAILABLE    5006u
#define ERROR_RESOURCE_NOT_FOUND        5007u
#define ERROR_CLUSTER_IPADDR_IN_USE     5057u
#define ERROR_NO_SYSTEM_RESOURCES       1450u

/* ARP event kinds tracked by this standalone module */
#define IPA_ARP_ANNOUNCE                1u
#define IPA_ARP_CONFLICT                2u
#define IPA_ARP_WITHDRAW                3u

/* Static table capacities */
#define IPA_MAX_NTES                    16u
#define IPA_MAX_NBTS                    16u
#define IPA_MAX_RESOURCES               16u
#define IPA_MAX_ARP_LOG                 32u
#define IPA_IO_BUF_SIZE                 256u
#define IPA_GUID_BUF_LEN                40u

/* -------------------------------------------------------------------------- */
/* Structures mirroring NT 5.1 nteapi.h and ipaddr.c                          */
/* -------------------------------------------------------------------------- */

/* TCPIP_NTE_INFO (nteapi.h) */
typedef struct {
    u32 in_use;
    u32 context;
    u32 instance;
    u32 adapter_hash;
    u32 address;     /* network byte order */
    u32 subnet_mask; /* network byte order */
    u32 flags;
} IPA_NTE_ENTRY;

/* NetBT interface state tracked for nteapi.c */
typedef struct {
    u32 in_use;
    u32 instance;
    u32 bound_address;  /* network byte order */
    u32 subnet_mask;    /* network byte order */
    u32 primary_wins;   /* network byte order */
    u32 secondary_wins; /* network byte order */
} IPA_NBT_ENTRY;

/* IPA_RESOURCE (ipaddr.c) */
typedef struct {
    u32 in_use;
    u32 state;
    u32 failure_status;
    u32 checkpoint;
    u32 node_id;
    u32 adapter_hash;
    u32 address;            /* network byte order */
    u32 subnet_mask;        /* network byte order */
    u32 enable_netbios;
    u32 primary_wins;       /* network byte order */
    u32 secondary_wins;     /* network byte order */
    u32 nte_context;
    u32 nte_instance;
    u32 nbt_index;          /* 0xFFFFFFFF if none */
    u32 nbt_instance;
    u32 online_retries;
    u32 dns_notified;
    u32 arp_announce_count;
    u32 arp_last_seq;
    u8  network_id[IPA_GUID_BUF_LEN];
    u32 network_id_len;
    u8  adapter_id[IPA_GUID_BUF_LEN];
    u32 adapter_id_len;
    u8  address_str[IP_ADDRESS_STRING_LENGTH];
    u8  subnet_mask_str[IP_ADDRESS_STRING_LENGTH];
} IPA_RESOURCE_ENTRY;

typedef struct {
    u32 seq;
    u32 resid;
    u32 kind;
    u32 address;
    u32 subnet_mask;
    u32 adapter_hash;
} IPA_ARP_EVENT;

/* -------------------------------------------------------------------------- */
/* Static state (zero heap allocation)                                        */
/* -------------------------------------------------------------------------- */

static IPA_NTE_ENTRY      g_ntes[IPA_MAX_NTES];
static IPA_NBT_ENTRY      g_nbts[IPA_MAX_NBTS];
static IPA_RESOURCE_ENTRY g_resources[IPA_MAX_RESOURCES];
static IPA_ARP_EVENT      g_arp_log[IPA_MAX_ARP_LOG];
static u8                 g_io_buf[IPA_IO_BUF_SIZE];

static u32 g_open_resource_count;
static u32 g_online_resource_count;
static u32 g_next_nte_context;
static u32 g_next_nte_instance;
static u32 g_next_nbt_instance;
static u32 g_arp_seq;

/* -------------------------------------------------------------------------- */
/* Freestanding byte helpers (no libc, no memcpy/memset)                      */
/* -------------------------------------------------------------------------- */

static void ipa_zero_bytes(u8 *dst, u32 len) {
    u32 i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void ipa_copy_bytes(u8 *dst, const u8 *src, u32 len) {
    u32 i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static u32 ipa_swap32(u32 v) {
    return ((v & 0x000000FFu) << 24) |
           ((v & 0x0000FF00u) << 8)  |
           ((v & 0x00FF0000u) >> 8)  |
           ((v & 0xFF000000u) >> 24);
}

static u32 ipa_hash_bytes(const u8 *buf, u32 len) {
    u32 h = 2166136261u;
    u32 i;
    for (i = 0u; i < len; i++) {
        h ^= (u32)buf[i];
        h *= 16777619u;
    }
    if (h == 0u) {
        h = 1u;
    }
    return h;
}

static u32 ipa_is_hex_char(u8 c) {
    if (c >= '0' && c <= '9') return 1u;
    if (c >= 'a' && c <= 'f') return 1u;
    if (c >= 'A' && c <= 'F') return 1u;
    return 0u;
}

/* Validates standard 36-char GUID format: 8-4-4-4-12 (NETWORK_ID_LENGTH) */
static u32 ipa_is_valid_guid(const u8 *buf, u32 len) {
    u32 i;
    if (len != NETWORK_ID_LENGTH) {
        return 0u;
    }
    for (i = 0u; i < NETWORK_ID_LENGTH; i++) {
        if (i == 8u || i == 13u || i == 18u || i == 23u) {
            if (buf[i] != '-') {
                return 0u;
            }
        } else if (!ipa_is_hex_char(buf[i])) {
            return 0u;
        }
    }
    return 1u;
}

static void ipa_record_arp(u32 resid, u32 kind, u32 addr_net, u32 mask_net, u32 adapter_hash) {
    u32 slot;
    g_arp_seq++;
    slot = (g_arp_seq - 1u) & (IPA_MAX_ARP_LOG - 1u);
    g_arp_log[slot].seq = g_arp_seq;
    g_arp_log[slot].resid = resid;
    g_arp_log[slot].kind = kind;
    g_arp_log[slot].address = addr_net;
    g_arp_log[slot].subnet_mask = mask_net;
    g_arp_log[slot].adapter_hash = adapter_hash;
}

static IPA_RESOURCE_ENTRY *ipa_get_res(u32 resid) {
    u32 idx;
    if (resid == 0u || resid > IPA_MAX_RESOURCES) {
        return (IPA_RESOURCE_ENTRY *)0;
    }
    idx = resid - 1u;
    if (!g_resources[idx].in_use) {
        return (IPA_RESOURCE_ENTRY *)0;
    }
    return &g_resources[idx];
}

static s32 ipa_find_nte_slot(u32 context) {
    u32 i;
    if (context == INVALID_NTE_CONTEXT) {
        return -1;
    }
    for (i = 0u; i < IPA_MAX_NTES; i++) {
        if (g_ntes[i].in_use && g_ntes[i].context == context) {
            return (s32)i;
        }
    }
    return -1;
}

static u32 ipa_is_duplicate_ip_internal(u32 addr_net, u32 exclude_resid) {
    u32 i;
    if (addr_net == 0u) {
        return 0u;
    }
    for (i = 0u; i < IPA_MAX_RESOURCES; i++) {
        u32 r = i + 1u;
        if (r == exclude_resid) {
            continue;
        }
        if (g_resources[i].in_use &&
            g_resources[i].address == addr_net &&
            (g_resources[i].state == CLUSTER_RESOURCE_ONLINE ||
             g_resources[i].state == CLUSTER_RESOURCE_ONLINE_PENDING ||
             g_resources[i].state == CLUSTER_RESOURCE_OFFLINE_PENDING)) {
            return 1u;
        }
    }
    return 0u;
}

/* Parse ASCII IPv4 dotted-quad into host-order uint32; returns 1 on success. */
static u32 ipa_parse_ipv4_buf(const u8 *buf, u32 len, u32 *out_host) {
    u32 i = 0u;
    u32 octet_idx;
    u32 result = 0u;

    if (len == 0u || len >= IP_ADDRESS_STRING_LENGTH) {
        return 0u;
    }
    for (octet_idx = 0u; octet_idx < 4u; octet_idx++) {
        u32 val = 0u;
        u32 digits = 0u;
        while (i < len && buf[i] >= '0' && buf[i] <= '9') {
            val = val * 10u + (u32)(buf[i] - '0');
            if (val > 255u) {
                return 0u;
            }
            digits++;
            i++;
        }
        if (digits == 0u) {
            return 0u;
        }
        result = (result << 8) | val;
        if (octet_idx < 3u) {
            if (i >= len || buf[i] != '.') {
                return 0u;
            }
            i++;
        }
    }
    if (i != len) {
        return 0u;
    }
    *out_host = result;
    return 1u;
}

static u32 ipa_format_ipv4_buf(u32 addr_host, u8 *out_buf) {
    u32 octets[4];
    u32 pos = 0u;
    u32 o;

    octets[0] = (addr_host >> 24) & 0xFFu;
    octets[1] = (addr_host >> 16) & 0xFFu;
    octets[2] = (addr_host >> 8)  & 0xFFu;
    octets[3] = addr_host & 0xFFu;

    for (o = 0u; o < 4u; o++) {
        u32 v = octets[o];
        if (v >= 100u) {
            out_buf[pos++] = (u8)('0' + (v / 100u));
            v = v % 100u;
            out_buf[pos++] = (u8)('0' + (v / 10u));
            out_buf[pos++] = (u8)('0' + (v % 10u));
        } else if (v >= 10u) {
            out_buf[pos++] = (u8)('0' + (v / 10u));
            out_buf[pos++] = (u8)('0' + (v % 10u));
        } else {
            out_buf[pos++] = (u8)('0' + v);
        }
        if (o < 3u) {
            out_buf[pos++] = '.';
        }
    }
    out_buf[pos] = 0u;
    return pos;
}

/* -------------------------------------------------------------------------- */
/* Internal NTE / NBT helpers (ipaddr.c & nteapi.c)                           */
/* -------------------------------------------------------------------------- */

static u32 ipa_internal_add_nte(u32 adapter_hash, u32 addr_net, u32 mask_net,
                                u32 *out_ctx, u32 *out_inst) {
    u32 i;
    if (adapter_hash == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < IPA_MAX_NTES; i++) {
        if (!g_ntes[i].in_use) {
            g_next_nte_context++;
            g_next_nte_instance++;
            g_ntes[i].in_use = 1u;
            g_ntes[i].context = g_next_nte_context;
            g_ntes[i].instance = g_next_nte_instance;
            g_ntes[i].adapter_hash = adapter_hash;
            g_ntes[i].address = addr_net;
            g_ntes[i].subnet_mask = mask_net;
            g_ntes[i].flags = TCPIP_NTE_DYNAMIC;
            *out_ctx = g_ntes[i].context;
            *out_inst = g_ntes[i].instance;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NO_SYSTEM_RESOURCES;
}

static u32 ipa_internal_delete_nte(u32 context) {
    s32 slot = ipa_find_nte_slot(context);
    if (slot < 0) {
        return ERROR_DEV_NOT_EXIST;
    }
    ipa_zero_bytes((u8 *)&g_ntes[slot], (u32)sizeof(IPA_NTE_ENTRY));
    return ERROR_SUCCESS;
}

static u32 ipa_internal_set_nte_addr(u32 context, u32 addr_net, u32 mask_net) {
    s32 slot = ipa_find_nte_slot(context);
    if (slot < 0) {
        return ERROR_DEV_NOT_EXIST;
    }
    g_ntes[slot].address = addr_net;
    g_ntes[slot].subnet_mask = mask_net;
    return ERROR_SUCCESS;
}

static u32 ipa_internal_add_nbt(u32 *out_idx, u32 *out_inst) {
    u32 i;
    for (i = 0u; i < IPA_MAX_NBTS; i++) {
        if (!g_nbts[i].in_use) {
            g_next_nbt_instance++;
            g_nbts[i].in_use = 1u;
            g_nbts[i].instance = g_next_nbt_instance;
            g_nbts[i].bound_address = 0u;
            g_nbts[i].subnet_mask = 0u;
            g_nbts[i].primary_wins = 0u;
            g_nbts[i].secondary_wins = 0u;
            *out_idx = i;
            *out_inst = g_nbts[i].instance;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NO_SYSTEM_RESOURCES;
}

static u32 ipa_internal_delete_nbt(u32 nbt_idx) {
    if (nbt_idx >= IPA_MAX_NBTS || !g_nbts[nbt_idx].in_use) {
        return ERROR_DEV_NOT_EXIST;
    }
    ipa_zero_bytes((u8 *)&g_nbts[nbt_idx], (u32)sizeof(IPA_NBT_ENTRY));
    return ERROR_SUCCESS;
}

/* IpaValidateAndOfflineInterfaces (ipaddr.c:1395) */
static void ipa_validate_and_offline_interfaces(IPA_RESOURCE_ENTRY *res) {
    /* Take care of NBT first, mirroring ipaddr.c ordering. */
    if (res->nbt_index != INVALID_NTE_CONTEXT) {
        u32 idx = res->nbt_index;
        if (idx < IPA_MAX_NBTS && g_nbts[idx].in_use &&
            g_nbts[idx].instance == res->nbt_instance) {
            g_nbts[idx].primary_wins = 0u;
            g_nbts[idx].secondary_wins = 0u;
            if (g_nbts[idx].bound_address != 0u) {
                g_nbts[idx].bound_address = 0u;
                g_nbts[idx].subnet_mask = 0u;
            }
        } else {
            res->nbt_index = INVALID_NTE_CONTEXT;
            res->nbt_instance = 0u;
        }
    }

    /*
     * Delete the NTE during offline processing rather than reusing it,
     * matching the Windows 2000/XP TCP/IP disconnect workaround in
     * ipaddr.c (IpaValidateAndOfflineInterfaces).
     */
    if (res->nte_context != INVALID_NTE_CONTEXT) {
        s32 slot = ipa_find_nte_slot(res->nte_context);
        if (slot >= 0 && g_ntes[slot].instance == res->nte_instance) {
            ipa_internal_delete_nte(res->nte_context);
        }
        res->nte_context = INVALID_NTE_CONTEXT;
        res->nte_instance = 0u;
    }
}

/* IpaDoOfflineProcessing (ipaddr.c:2434) */
static void ipa_do_offline_processing(IPA_RESOURCE_ENTRY *res, u32 resid) {
    u32 old_addr = res->address;
    u32 old_mask = res->subnet_mask;
    u32 old_adapter = res->adapter_hash;
    u32 was_online = (res->state == CLUSTER_RESOURCE_ONLINE ||
                      res->state == CLUSTER_RESOURCE_ONLINE_PENDING ||
                      res->state == CLUSTER_RESOURCE_OFFLINE_PENDING);

    res->state = CLUSTER_RESOURCE_OFFLINE_PENDING;
    ipa_validate_and_offline_interfaces(res);

    if (res->dns_notified && old_addr != 0u) {
        res->dns_notified = 0u;
        ipa_record_arp(resid, IPA_ARP_WITHDRAW, old_addr, old_mask, old_adapter);
    }

    res->state = CLUSTER_RESOURCE_OFFLINE;
    res->checkpoint++;

    if (was_online && g_online_resource_count > 0u) {
        g_online_resource_count--;
    }
}

/* IpaInternalLooksAlive (ipaddr.c:3797) */
static u32 ipa_internal_looks_alive(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    s32 slot;

    if (!res) {
        return 0u;
    }
    if (res->state != CLUSTER_RESOURCE_ONLINE) {
        return 0u;
    }
    if (res->failure_status != ERROR_SUCCESS) {
        return 0u;
    }

    slot = ipa_find_nte_slot(res->nte_context);
    if (slot < 0) {
        return 0u;
    }
    if (g_ntes[slot].instance != res->nte_instance) {
        return 0u;
    }

    if (res->enable_netbios) {
        u32 idx = res->nbt_index;
        if (idx >= IPA_MAX_NBTS || !g_nbts[idx].in_use) {
            return 0u;
        }
        if (g_nbts[idx].instance != res->nbt_instance) {
            return 0u;
        }
    }
    return 1u;
}

/* -------------------------------------------------------------------------- */
/* Exported API                                                               */
/* -------------------------------------------------------------------------- */

__attribute__((export_name("ipa_reset")))
void ipa_reset(void) {
    u32 i;
    for (i = 0u; i < IPA_MAX_NTES; i++) {
        ipa_zero_bytes((u8 *)&g_ntes[i], (u32)sizeof(IPA_NTE_ENTRY));
    }
    for (i = 0u; i < IPA_MAX_NBTS; i++) {
        ipa_zero_bytes((u8 *)&g_nbts[i], (u32)sizeof(IPA_NBT_ENTRY));
    }
    for (i = 0u; i < IPA_MAX_RESOURCES; i++) {
        ipa_zero_bytes((u8 *)&g_resources[i], (u32)sizeof(IPA_RESOURCE_ENTRY));
        g_resources[i].nte_context = INVALID_NTE_CONTEXT;
        g_resources[i].nbt_index = INVALID_NTE_CONTEXT;
    }
    for (i = 0u; i < IPA_MAX_ARP_LOG; i++) {
        ipa_zero_bytes((u8 *)&g_arp_log[i], (u32)sizeof(IPA_ARP_EVENT));
    }
    ipa_zero_bytes(g_io_buf, IPA_IO_BUF_SIZE);

    g_open_resource_count = 0u;
    g_online_resource_count = 0u;
    g_next_nte_context = 100u;
    g_next_nte_instance = 0x1000u;
    g_next_nbt_instance = 0x2000u;
    g_arp_seq = 0u;
}

__attribute__((export_name("ipa_get_io_buf")))
u8 *ipa_get_io_buf(void) {
    return g_io_buf;
}

__attribute__((export_name("ipa_get_io_buf_size")))
u32 ipa_get_io_buf_size(void) {
    return IPA_IO_BUF_SIZE;
}

/* Construct network-order IPv4 address from octets (like inet_addr). */
__attribute__((export_name("ipa_inet_addr_from_octets")))
u32 ipa_inet_addr_from_octets(u32 a, u32 b, u32 c, u32 d) {
    return ((a & 0xFFu)) |
           ((b & 0xFFu) << 8) |
           ((c & 0xFFu) << 16) |
           ((d & 0xFFu) << 24);
}

/* Parse dotted-quad in g_io_buf into host-order IPv4 (returns 0 on failure). */
__attribute__((export_name("ipa_parse_ipv4_host")))
u32 ipa_parse_ipv4_host(u32 buf_len) {
    u32 host = 0u;
    if (buf_len > IPA_IO_BUF_SIZE) {
        return 0u;
    }
    if (!ipa_parse_ipv4_buf(g_io_buf, buf_len, &host)) {
        return 0u;
    }
    return host;
}

/* Parse dotted-quad in g_io_buf into network-order IPv4 (util.c style). */
__attribute__((export_name("ipa_parse_ipv4_net")))
u32 ipa_parse_ipv4_net(u32 buf_len) {
    u32 host = ipa_parse_ipv4_host(buf_len);
    return ipa_swap32(host);
}

/* Format host-order IPv4 into g_io_buf; returns string length. */
__attribute__((export_name("ipa_format_ipv4_host")))
u32 ipa_format_ipv4_host(u32 addr_host) {
    return ipa_format_ipv4_buf(addr_host, g_io_buf);
}

/*
 * ClRtlIsValidTcpipAddress (base/cluster/clusrtl/tcpcfg.c:404)
 * Expects network-byte-order IPv4 address.
 */
__attribute__((export_name("ipa_is_valid_tcpip_address")))
u32 ipa_is_valid_tcpip_address(u32 addr_net) {
    u32 host = ipa_swap32(addr_net);
    u32 in_class_a = ((host & 0x80000000u) == 0u);
    u32 in_class_b = ((host & 0xC0000000u) == 0x80000000u);
    u32 in_class_c = ((host & 0xE0000000u) == 0xC0000000u);
    if (host == 0u || (!in_class_a && !in_class_b && !in_class_c)) {
        return 0u;
    }
    return 1u;
}

/*
 * ClRtlIsValidTcpipSubnetMask (base/cluster/clusrtl/tcpcfg.c:429)
 * Expects network-byte-order subnet mask.
 */
__attribute__((export_name("ipa_is_valid_subnet_mask")))
u32 ipa_is_valid_subnet_mask(u32 mask_net) {
    if (mask_net == 0xFFFFFFFFu || mask_net == 0u) {
        return 0u;
    }
    return 1u;
}

/* Additional check: verify subnet mask bits are contiguous leading 1s. */
__attribute__((export_name("ipa_is_contiguous_subnet_mask")))
u32 ipa_is_contiguous_subnet_mask(u32 mask_net) {
    u32 host = ipa_swap32(mask_net);
    u32 inv;
    if (!ipa_is_valid_subnet_mask(mask_net)) {
        return 0u;
    }
    inv = ~host;
    return (((inv + 1u) & inv) == 0u) ? 1u : 0u;
}

/*
 * ClRtlIsValidTcpipAddressAndSubnetMask (base/cluster/clusrtl/tcpcfg.c:443)
 */
__attribute__((export_name("ipa_is_valid_addr_and_mask")))
u32 ipa_is_valid_addr_and_mask(u32 addr_net, u32 mask_net) {
    u32 net_only = addr_net & mask_net;
    u32 host_only = addr_net & ~mask_net;
    if (net_only == 0u || net_only == mask_net ||
        host_only == 0u || host_only == ~mask_net) {
        return 0u;
    }
    return 1u;
}

__attribute__((export_name("ipa_same_subnet")))
u32 ipa_same_subnet(u32 a_net, u32 b_net, u32 mask_net) {
    return ((a_net & mask_net) == (b_net & mask_net)) ? 1u : 0u;
}

__attribute__((export_name("ipa_is_broadcast_addr")))
u32 ipa_is_broadcast_addr(u32 addr_net, u32 mask_net) {
    if (addr_net == 0xFFFFFFFFu) {
        return 1u;
    }
    if (!ipa_is_valid_subnet_mask(mask_net)) {
        return 0u;
    }
    return ((addr_net & ~mask_net) == ~mask_net) ? 1u : 0u;
}

__attribute__((export_name("ipa_is_network_addr")))
u32 ipa_is_network_addr(u32 addr_net, u32 mask_net) {
    if (!ipa_is_valid_subnet_mask(mask_net)) {
        return 0u;
    }
    return ((addr_net & ~mask_net) == 0u) ? 1u : 0u;
}

/* IpaOpen (ipaddr.c:2181) */
__attribute__((export_name("ipa_open")))
u32 ipa_open(u32 node_id) {
    u32 i;
    for (i = 0u; i < IPA_MAX_RESOURCES; i++) {
        if (!g_resources[i].in_use) {
            ipa_zero_bytes((u8 *)&g_resources[i], (u32)sizeof(IPA_RESOURCE_ENTRY));
            g_resources[i].in_use = 1u;
            g_resources[i].state = CLUSTER_RESOURCE_OFFLINE;
            g_resources[i].failure_status = ERROR_SUCCESS;
            g_resources[i].node_id = node_id;
            g_resources[i].enable_netbios = 1u; /* default from IpaResourcePrivateProperties */
            g_resources[i].nte_context = INVALID_NTE_CONTEXT;
            g_resources[i].nbt_index = INVALID_NTE_CONTEXT;
            g_open_resource_count++;
            return i + 1u;
        }
    }
    return 0u;
}

/* IpaClose (ipaddr.c:3958) */
__attribute__((export_name("ipa_close")))
u32 ipa_close(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (res->state == CLUSTER_RESOURCE_ONLINE ||
        res->state == CLUSTER_RESOURCE_ONLINE_PENDING) {
        ipa_do_offline_processing(res, resid);
    }
    if (res->nte_context != INVALID_NTE_CONTEXT) {
        ipa_internal_delete_nte(res->nte_context);
        res->nte_context = INVALID_NTE_CONTEXT;
    }
    if (res->nbt_index != INVALID_NTE_CONTEXT) {
        ipa_internal_delete_nbt(res->nbt_index);
        res->nbt_index = INVALID_NTE_CONTEXT;
    }
    ipa_zero_bytes((u8 *)res, (u32)sizeof(IPA_RESOURCE_ENTRY));
    res->nte_context = INVALID_NTE_CONTEXT;
    res->nbt_index = INVALID_NTE_CONTEXT;
    if (g_open_resource_count > 0u) {
        g_open_resource_count--;
    }
    return ERROR_SUCCESS;
}

/* Set Network GUID property from g_io_buf (36 bytes, NETWORK_ID_LENGTH). */
__attribute__((export_name("ipa_set_network_id")))
u32 ipa_set_network_id(u32 resid, u32 len) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (!ipa_is_valid_guid(g_io_buf, len)) {
        return ERROR_INVALID_PARAMETER;
    }
    ipa_zero_bytes(res->network_id, IPA_GUID_BUF_LEN);
    ipa_copy_bytes(res->network_id, g_io_buf, len);
    res->network_id_len = len;
    return ERROR_SUCCESS;
}

/* Set AdapterId string from g_io_buf; hashes it for NTE binding. */
__attribute__((export_name("ipa_set_adapter_id")))
u32 ipa_set_adapter_id(u32 resid, u32 len) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    u32 new_hash;
    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (len == 0u || len >= IPA_GUID_BUF_LEN) {
        return ERROR_INVALID_PARAMETER;
    }
    ipa_zero_bytes(res->adapter_id, IPA_GUID_BUF_LEN);
    ipa_copy_bytes(res->adapter_id, g_io_buf, len);
    res->adapter_id_len = len;
    new_hash = ipa_hash_bytes(g_io_buf, len);
    if (res->adapter_hash != 0u && res->adapter_hash != new_hash &&
        res->nte_context != INVALID_NTE_CONTEXT) {
        /* Mirrors ipaddr.c:3117: adapter ID change deletes old NTE. */
        ipa_internal_delete_nte(res->nte_context);
        res->nte_context = INVALID_NTE_CONTEXT;
        res->nte_instance = 0u;
    }
    res->adapter_hash = new_hash;
    return ERROR_SUCCESS;
}

__attribute__((export_name("ipa_set_address_str")))
u32 ipa_set_address_str(u32 resid, u32 len) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    u32 host = 0u;
    u32 net;
    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (len > IPA_IO_BUF_SIZE || !ipa_parse_ipv4_buf(g_io_buf, len, &host)) {
        return ERROR_INVALID_DATA;
    }
    net = ipa_swap32(host);
    if (!ipa_is_valid_tcpip_address(net)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (res->subnet_mask != 0u && !ipa_is_valid_addr_and_mask(net, res->subnet_mask)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (ipa_is_duplicate_ip_internal(net, resid)) {
        return ERROR_CLUSTER_IPADDR_IN_USE;
    }
    res->address = net;
    ipa_format_ipv4_buf(host, res->address_str);
    return ERROR_SUCCESS;
}

__attribute__((export_name("ipa_set_subnet_mask_str")))
u32 ipa_set_subnet_mask_str(u32 resid, u32 len) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    u32 host = 0u;
    u32 net;
    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (len > IPA_IO_BUF_SIZE || !ipa_parse_ipv4_buf(g_io_buf, len, &host)) {
        return ERROR_INVALID_DATA;
    }
    net = ipa_swap32(host);
    if (!ipa_is_contiguous_subnet_mask(net)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (res->address != 0u && !ipa_is_valid_addr_and_mask(res->address, net)) {
        return ERROR_INVALID_PARAMETER;
    }
    res->subnet_mask = net;
    ipa_format_ipv4_buf(host, res->subnet_mask_str);
    return ERROR_SUCCESS;
}

__attribute__((export_name("ipa_set_enable_netbios")))
u32 ipa_set_enable_netbios(u32 resid, u32 enable) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res->enable_netbios = enable ? 1u : 0u;
    return ERROR_SUCCESS;
}

__attribute__((export_name("ipa_set_wins_addrs")))
u32 ipa_set_wins_addrs(u32 resid, u32 primary_net, u32 secondary_net) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res->primary_wins = primary_net;
    res->secondary_wins = secondary_net;
    if (res->nbt_index < IPA_MAX_NBTS && g_nbts[res->nbt_index].in_use) {
        g_nbts[res->nbt_index].primary_wins = primary_net;
        g_nbts[res->nbt_index].secondary_wins = secondary_net;
    }
    return ERROR_SUCCESS;
}

/* IpaValidatePrivateResProperties (ipaddr.c:4472) */
__attribute__((export_name("ipa_validate_properties")))
u32 ipa_validate_properties(u32 resid, u32 addr_net, u32 mask_net,
                            u32 enable_netbios, u32 check_dup) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    (void)enable_netbios;
    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (!ipa_is_valid_tcpip_address(addr_net)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!ipa_is_valid_subnet_mask(mask_net)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!ipa_is_valid_addr_and_mask(addr_net, mask_net)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (check_dup && ipa_is_duplicate_ip_internal(addr_net, resid)) {
        return ERROR_CLUSTER_IPADDR_IN_USE;
    }
    return ERROR_SUCCESS;
}

__attribute__((export_name("ipa_set_properties")))
u32 ipa_set_properties(u32 resid, u32 addr_net, u32 mask_net, u32 enable_netbios) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    u32 status;
    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    status = ipa_validate_properties(resid, addr_net, mask_net, enable_netbios, 1u);
    if (status != ERROR_SUCCESS) {
        return status;
    }
    res->address = addr_net;
    res->subnet_mask = mask_net;
    res->enable_netbios = enable_netbios ? 1u : 0u;
    ipa_format_ipv4_buf(ipa_swap32(addr_net), res->address_str);
    ipa_format_ipv4_buf(ipa_swap32(mask_net), res->subnet_mask_str);
    return ERROR_SUCCESS;
}

/* Direct Tcpip* NTE API exports (nteapi.h / nteapi.c) */
__attribute__((export_name("ipa_tcpip_add_nte")))
u32 ipa_tcpip_add_nte(u32 adapter_hash, u32 addr_net, u32 mask_net) {
    u32 ctx = INVALID_NTE_CONTEXT;
    u32 inst = 0u;
    if (ipa_internal_add_nte(adapter_hash, addr_net, mask_net, &ctx, &inst) != ERROR_SUCCESS) {
        return INVALID_NTE_CONTEXT;
    }
    return ctx;
}

__attribute__((export_name("ipa_tcpip_set_nte_address")))
u32 ipa_tcpip_set_nte_address(u32 context, u32 addr_net, u32 mask_net) {
    return ipa_internal_set_nte_addr(context, addr_net, mask_net);
}

__attribute__((export_name("ipa_tcpip_delete_nte")))
u32 ipa_tcpip_delete_nte(u32 context) {
    return ipa_internal_delete_nte(context);
}

__attribute__((export_name("ipa_tcpip_get_nte_address")))
u32 ipa_tcpip_get_nte_address(u32 context) {
    s32 slot = ipa_find_nte_slot(context);
    return (slot >= 0) ? g_ntes[slot].address : 0u;
}

__attribute__((export_name("ipa_tcpip_get_nte_mask")))
u32 ipa_tcpip_get_nte_mask(u32 context) {
    s32 slot = ipa_find_nte_slot(context);
    return (slot >= 0) ? g_ntes[slot].subnet_mask : 0u;
}

__attribute__((export_name("ipa_tcpip_get_nte_instance")))
u32 ipa_tcpip_get_nte_instance(u32 context) {
    s32 slot = ipa_find_nte_slot(context);
    return (slot >= 0) ? g_ntes[slot].instance : 0u;
}

__attribute__((export_name("ipa_tcpip_get_nte_flags")))
u32 ipa_tcpip_get_nte_flags(u32 context) {
    s32 slot = ipa_find_nte_slot(context);
    return (slot >= 0) ? g_ntes[slot].flags : 0u;
}

/* Direct Nbt* interface API exports (nteapi.h / nteapi.c) */
__attribute__((export_name("ipa_nbt_add_interface")))
u32 ipa_nbt_add_interface(void) {
    u32 idx = INVALID_NTE_CONTEXT;
    u32 inst = 0u;
    if (ipa_internal_add_nbt(&idx, &inst) != ERROR_SUCCESS) {
        return INVALID_NTE_CONTEXT;
    }
    return idx;
}

__attribute__((export_name("ipa_nbt_bind_interface")))
u32 ipa_nbt_bind_interface(u32 nbt_idx, u32 addr_net, u32 mask_net) {
    if (nbt_idx >= IPA_MAX_NBTS || !g_nbts[nbt_idx].in_use) {
        return ERROR_DEV_NOT_EXIST;
    }
    g_nbts[nbt_idx].bound_address = addr_net;
    g_nbts[nbt_idx].subnet_mask = mask_net;
    return ERROR_SUCCESS;
}

__attribute__((export_name("ipa_nbt_set_wins")))
u32 ipa_nbt_set_wins(u32 nbt_idx, u32 primary_net, u32 secondary_net) {
    if (nbt_idx >= IPA_MAX_NBTS || !g_nbts[nbt_idx].in_use) {
        return ERROR_DEV_NOT_EXIST;
    }
    g_nbts[nbt_idx].primary_wins = primary_net;
    g_nbts[nbt_idx].secondary_wins = secondary_net;
    return ERROR_SUCCESS;
}

__attribute__((export_name("ipa_nbt_delete_interface")))
u32 ipa_nbt_delete_interface(u32 nbt_idx) {
    return ipa_internal_delete_nbt(nbt_idx);
}

/* IpaOnline + IpaOnlineThread (ipaddr.c:2669, 3491) */
__attribute__((export_name("ipa_online")))
u32 ipa_online(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    u32 status;
    u32 adapter_hash;

    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (res->state == CLUSTER_RESOURCE_ONLINE) {
        return ERROR_SUCCESS;
    }
    if (res->address == 0u || res->subnet_mask == 0u) {
        res->state = CLUSTER_RESOURCE_FAILED;
        res->failure_status = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    status = ipa_validate_properties(resid, res->address, res->subnet_mask,
                                     res->enable_netbios, 0u);
    if (status != ERROR_SUCCESS) {
        res->state = CLUSTER_RESOURCE_FAILED;
        res->failure_status = status;
        return status;
    }

    res->state = CLUSTER_RESOURCE_ONLINE_PENDING;
    res->failure_status = ERROR_SUCCESS;
    res->online_retries = 0u;
    res->checkpoint++;

    adapter_hash = (res->adapter_hash != 0u) ? res->adapter_hash : (res->node_id + 1u);

    /* Create NTE if needed (IpaCreateNte) */
    if (res->nte_context == INVALID_NTE_CONTEXT) {
        status = ipa_internal_add_nte(adapter_hash, 0u, 0u,
                                      &res->nte_context, &res->nte_instance);
        if (status != ERROR_SUCCESS) {
            res->state = CLUSTER_RESOURCE_FAILED;
            res->failure_status = status;
            return status;
        }
    }

    /* Create or delete NBT interface based on EnableNetbios */
    if (res->enable_netbios) {
        if (res->nbt_index == INVALID_NTE_CONTEXT) {
            status = ipa_internal_add_nbt(&res->nbt_index, &res->nbt_instance);
            if (status != ERROR_SUCCESS) {
                ipa_internal_delete_nte(res->nte_context);
                res->nte_context = INVALID_NTE_CONTEXT;
                res->nte_instance = 0u;
                res->state = CLUSTER_RESOURCE_FAILED;
                res->failure_status = status;
                return status;
            }
        }
    } else if (res->nbt_index != INVALID_NTE_CONTEXT) {
        ipa_internal_delete_nbt(res->nbt_index);
        res->nbt_index = INVALID_NTE_CONTEXT;
        res->nbt_instance = 0u;
    }

    res->checkpoint++;

    /* Duplicate IP check matching IpaOnlineThread retry/fail path */
    if (ipa_is_duplicate_ip_internal(res->address, resid)) {
        res->online_retries = 1u;
        ipa_record_arp(resid, IPA_ARP_CONFLICT, res->address, res->subnet_mask, adapter_hash);
        if (res->nbt_index != INVALID_NTE_CONTEXT) {
            ipa_internal_delete_nbt(res->nbt_index);
            res->nbt_index = INVALID_NTE_CONTEXT;
            res->nbt_instance = 0u;
        }
        ipa_internal_delete_nte(res->nte_context);
        res->nte_context = INVALID_NTE_CONTEXT;
        res->nte_instance = 0u;
        res->state = CLUSTER_RESOURCE_FAILED;
        res->failure_status = ERROR_CLUSTER_IPADDR_IN_USE;
        return ERROR_CLUSTER_IPADDR_IN_USE;
    }

    /* TcpipSetNTEAddress */
    status = ipa_internal_set_nte_addr(res->nte_context, res->address, res->subnet_mask);
    if (status != ERROR_SUCCESS) {
        ipa_internal_delete_nte(res->nte_context);
        res->nte_context = INVALID_NTE_CONTEXT;
        res->nte_instance = 0u;
        res->state = CLUSTER_RESOURCE_FAILED;
        res->failure_status = status;
        return status;
    }

    res->checkpoint++;

    /* NbtBindInterface + NbtSetWinsAddrInterface */
    if (res->enable_netbios && res->nbt_index < IPA_MAX_NBTS) {
        g_nbts[res->nbt_index].bound_address = res->address;
        g_nbts[res->nbt_index].subnet_mask = res->subnet_mask;
        g_nbts[res->nbt_index].primary_wins = res->primary_wins;
        g_nbts[res->nbt_index].secondary_wins = res->secondary_wins;
    }

    /* DNS resolver notify + gratuitous ARP announcement tracking */
    res->dns_notified = 1u;
    res->arp_announce_count++;
    ipa_record_arp(resid, IPA_ARP_ANNOUNCE, res->address, res->subnet_mask, adapter_hash);
    res->arp_last_seq = g_arp_seq;

    res->state = CLUSTER_RESOURCE_ONLINE;
    res->checkpoint++;
    g_online_resource_count++;
    return ERROR_SUCCESS;
}

/* IpaOffline (ipaddr.c:2583) */
__attribute__((export_name("ipa_offline")))
u32 ipa_offline(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (res->state == CLUSTER_RESOURCE_OFFLINE) {
        return ERROR_SUCCESS;
    }
    ipa_do_offline_processing(res, resid);
    return ERROR_SUCCESS;
}

/* IpaTerminate (ipaddr.c:2629) */
__attribute__((export_name("ipa_terminate")))
u32 ipa_terminate(u32 resid) {
    return ipa_offline(resid);
}

/* IpaLooksAlive (ipaddr.c:3899) */
__attribute__((export_name("ipa_looks_alive")))
u32 ipa_looks_alive(u32 resid) {
    return ipa_internal_looks_alive(resid);
}

/* IpaIsAlive (ipaddr.c:3928) */
__attribute__((export_name("ipa_is_alive")))
u32 ipa_is_alive(u32 resid) {
    return ipa_internal_looks_alive(resid);
}

/* Explicit gratuitous ARP announcement tracking */
__attribute__((export_name("ipa_announce_arp")))
u32 ipa_announce_arp(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (res->state != CLUSTER_RESOURCE_ONLINE) {
        return ERROR_RESOURCE_NOT_AVAILABLE;
    }
    res->arp_announce_count++;
    ipa_record_arp(resid, IPA_ARP_ANNOUNCE, res->address, res->subnet_mask,
                   (res->adapter_hash != 0u) ? res->adapter_hash : (res->node_id + 1u));
    res->arp_last_seq = g_arp_seq;
    return ERROR_SUCCESS;
}

/* State and diagnostic accessors */
__attribute__((export_name("ipa_get_state")))
u32 ipa_get_state(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    return res ? res->state : CLUSTER_RESOURCE_STATE_UNKNOWN;
}

__attribute__((export_name("ipa_get_failure_status")))
u32 ipa_get_failure_status(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    return res ? res->failure_status : ERROR_RESOURCE_NOT_FOUND;
}

__attribute__((export_name("ipa_set_failure_status")))
u32 ipa_set_failure_status(u32 resid, u32 status) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    if (!res) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res->failure_status = status;
    return ERROR_SUCCESS;
}

__attribute__((export_name("ipa_get_nte_context")))
u32 ipa_get_nte_context(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    return res ? res->nte_context : INVALID_NTE_CONTEXT;
}

__attribute__((export_name("ipa_get_nte_instance")))
u32 ipa_get_nte_instance(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    return res ? res->nte_instance : 0u;
}

__attribute__((export_name("ipa_get_nbt_instance")))
u32 ipa_get_nbt_instance(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    return res ? res->nbt_instance : 0u;
}

__attribute__((export_name("ipa_get_arp_count")))
u32 ipa_get_arp_count(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    return res ? res->arp_announce_count : 0u;
}

__attribute__((export_name("ipa_get_total_arp_events")))
u32 ipa_get_total_arp_events(void) {
    return g_arp_seq;
}

__attribute__((export_name("ipa_get_open_count")))
u32 ipa_get_open_count(void) {
    return g_open_resource_count;
}

__attribute__((export_name("ipa_get_online_count")))
u32 ipa_get_online_count(void) {
    return g_online_resource_count;
}

__attribute__((export_name("ipa_get_checkpoint")))
u32 ipa_get_checkpoint(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    return res ? res->checkpoint : 0u;
}

__attribute__((export_name("ipa_get_dns_notified")))
u32 ipa_get_dns_notified(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    return res ? res->dns_notified : 0u;
}

__attribute__((export_name("ipa_get_online_retries")))
u32 ipa_get_online_retries(u32 resid) {
    IPA_RESOURCE_ENTRY *res = ipa_get_res(resid);
    return res ? res->online_retries : 0u;
}
