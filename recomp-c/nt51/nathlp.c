/*
 * NT 5.1 (Windows XP SP1) ICS/NAT Helper subsystem (freestanding C->WASM)
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/net/rras/ip/nathlp/:
 *   inc/compref.h       COMPONENT_REFERENCE acquire/release/reset FSM
 *   inc/range.h         MostGeneralMask / DecomposeRange CIDR decomposition
 *   inc/natio.h         NAT_INTERFACE, NAT_INTERFACE_FLAG_*, NAT_IF_CHAR_*
 *   inc/natconn.h       NAT_PORT_MAPPING_ENTRY, NAT_UDP_BROADCAST_MAPPING
 *   inc/rmnat.h         NatComponentReference / NatRm* declarations
 *   inc/rmdhcp.h        DhcpComponentReference / DhcpRm* declarations
 *   inc/rmdns.h         DnsComponentReference / DnsRm* declarations
 *   dhcp/dhcpif.h       DHCP_INTERFACE, DHCP_INTERFACE_FLAG_*, DHCP_INTERFACE_ACTIVE
 *   dhcp/dhcpmsg.h      DHCP_MAGIC_COOKIE, DHCP_TAG_*, DHCP_MESSAGE_*, DHCP_MAXIMUM_RENEWAL_TIME
 *   dhcp/dhcpauto.h     MAX_HARDWARE_ADDRESS_LENGTH, DhcpGenerateAddress declarations
 *   dhcp/dhcpauto.cpp   DhcpAcquireUniqueAddress / DhcpGenerateAddress hash algorithm
 *   dns/dnsif.h         DNS_PROXY_TYPE, DNS_INTERFACE, DNS_INTERFACE_FLAG_*
 *   dns/dnsquery.h      DNS_QUERY, DNS_QUERY_TIMEOUT, DNS_QUERY_RETRY
 *   dns/dnsmsg.h        DNS_MESSAGE_QUERY, DNS_MESSAGE_RESPONSE
 *
 * Freestanding wasm32 rules:
 *   - uint8_t / uint32_t exported params (no signext i8)
 *   - static byte loops instead of memcpy / memset / struct copy
 *   - large tables kept static (avoid blowing 64 KiB wasm32 stack)
 *   - no 64-bit arithmetic that emits __multi3
 *   - IPv4 uint32_t values use network-order integer form:
 *     (octet0 << 24) | (octet1 << 16) | (octet2 << 8) | octet3
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* Return codes                                                              */
/* ------------------------------------------------------------------------- */

#define NH_OK                       0u
#define NH_ERR_INVALID_PARAM        1u
#define NH_ERR_NOT_FOUND            2u
#define NH_ERR_TABLE_FULL           3u
#define NH_ERR_ALREADY_EXISTS       4u
#define NH_ERR_NO_ADDRESS           5u
#define NH_ERR_DELETED              6u
#define NH_ERR_INACTIVE             7u
#define NH_ERR_BAD_PACKET           8u

/* ------------------------------------------------------------------------- */
/* Component identifiers (rmnat.h, rmdhcp.h, rmdns.h)                        */
/* ------------------------------------------------------------------------- */

#define NH_COMP_NAT                 0u
#define NH_COMP_DHCP                1u
#define NH_COMP_DNS                 2u
#define NH_COMP_COUNT               3u

/* ------------------------------------------------------------------------- */
/* NAT interface flags & characteristics (inc/natio.h)                       */
/* ------------------------------------------------------------------------- */

#define NAT_INTERFACE_FLAG_ADDED_FTP    0x80000000u
#define NAT_INTERFACE_FLAG_BOUND        0x40000000u
#define NAT_INTERFACE_FLAG_ADDED_H323   0x10000000u
#define NAT_INTERFACE_FLAG_ADDED_ALG    0x08000000u

#define NAT_IF_CHAR_BOUNDARY            0x00000001u
#define NAT_IF_CHAR_PRIVATE             0x00000002u
#define NAT_IF_CHAR_FW                  0x00000004u

/* ------------------------------------------------------------------------- */
/* DHCP allocator constants & flags (dhcp/dhcpif.h, dhcp/dhcpmsg.h)          */
/* ------------------------------------------------------------------------- */

#define DHCP_INTERFACE_FLAG_DELETED         0x80000000u
#define DHCP_INTERFACE_FLAG_BOUND           0x40000000u
#define DHCP_INTERFACE_FLAG_ENABLED         0x20000000u
#define DHCP_INTERFACE_FLAG_CONFIGURED      0x10000000u
#define DHCP_INTERFACE_FLAG_NAT_NONBOUNDARY 0x08000000u

#define DHCP_INTERFACE_ACTIVE_MASK \
    (DHCP_INTERFACE_FLAG_BOUND | DHCP_INTERFACE_FLAG_ENABLED)

#define DHCP_MAXIMUM_RENEWAL_TIME   (5u * 60u) /* dhcpmsg.h: 300 s */
#define DHCP_DEFAULT_LEASE_TIME     (7u * 24u * 60u * 60u) /* 604800 s */

#define DHCP_NBT_NODE_TYPE_B        1u
#define DHCP_NBT_NODE_TYPE_P        2u
#define DHCP_NBT_NODE_TYPE_M        4u
#define DHCP_NBT_NODE_TYPE_H        8u

#define BOOTP_OPERATION_REQUEST     1u
#define BOOTP_OPERATION_REPLY       2u
#define BOOTP_FLAG_BROADCAST        0x0080u /* dhcpmsg.h */
#define BOOTP_VENDOR_LENGTH         64u

#define DHCP_MAGIC_COOKIE           0x63825363u /* (99<<24)|(83<<16)|(130<<8)|99 */
#define DHCP_MAGIC_COOKIE_SIZE      4u
#define DHCP_HEADER_FIXED_SIZE      236u
#define DHCP_OPTIONS_OFFSET         (DHCP_HEADER_FIXED_SIZE + DHCP_MAGIC_COOKIE_SIZE)

#define DHCP_TAG_PAD                    0u
#define DHCP_TAG_SUBNET_MASK            1u
#define DHCP_TAG_ROUTER                 3u
#define DHCP_TAG_DNS_SERVER             6u
#define DHCP_TAG_HOST_NAME              12u
#define DHCP_TAG_DOMAIN_NAME            15u
#define DHCP_TAG_REQUESTED_ADDRESS      50u
#define DHCP_TAG_LEASE_TIME             51u
#define DHCP_TAG_MESSAGE_TYPE           53u
#define DHCP_TAG_SERVER_IDENTIFIER      54u
#define DHCP_TAG_PARAMETER_REQUEST_LIST 55u
#define DHCP_TAG_RENEWAL_TIME           58u
#define DHCP_TAG_REBINDING_TIME         59u
#define DHCP_TAG_CLIENT_IDENTIFIER      61u
#define DHCP_TAG_END                    255u

#define DHCP_MESSAGE_BOOTP          0u
#define DHCP_MESSAGE_DISCOVER       1u
#define DHCP_MESSAGE_OFFER          2u
#define DHCP_MESSAGE_REQUEST        3u
#define DHCP_MESSAGE_DECLINE        4u
#define DHCP_MESSAGE_ACK            5u
#define DHCP_MESSAGE_NAK            6u
#define DHCP_MESSAGE_RELEASE        7u
#define DHCP_MESSAGE_INFORM         8u

#define IP1394_HTYPE                0x18u
#define MAX_HARDWARE_ADDRESS_LENGTH 32u /* dhcpauto.h */
#define DHCP_HWADDR_STORE_LEN       16u

/* ------------------------------------------------------------------------- */
/* DNS/WINS proxy constants & flags (dns/dnsif.h, dns/dnsquery.h, dnsmsg.h)  */
/* ------------------------------------------------------------------------- */

#define DNS_PROXY_DNS               0u
#define DNS_PROXY_WINS              1u
#define DNS_PROXY_COUNT             2u

#define DNS_PORT_SERVER             53u
#define WINS_PORT_SERVER            137u

#define DNS_INTERFACE_FLAG_DELETED      0x80000000u
#define DNS_INTERFACE_FLAG_BOUND        0x40000000u
#define DNS_INTERFACE_FLAG_ENABLED      0x20000000u
#define DNS_INTERFACE_FLAG_CONFIGURED   0x10000000u

#define DNS_INTERFACE_ACTIVE_MASK \
    (DNS_INTERFACE_FLAG_BOUND | DNS_INTERFACE_FLAG_ENABLED)

#define DNS_QUERY_TIMEOUT           4000u /* dnsquery.h: 4 * 1000 ms */
#define DNS_QUERY_RETRY             3u    /* dnsquery.h */

#define DNS_MESSAGE_QUERY           0u    /* dnsmsg.h */
#define DNS_MESSAGE_RESPONSE        1u    /* dnsmsg.h */

/* ------------------------------------------------------------------------- */
/* Static table capacities                                                   */
/* ------------------------------------------------------------------------- */

#define MAX_NAT_INTERFACES          16u
#define MAX_PORT_MAPPINGS           64u
#define MAX_DHCP_INTERFACES         16u
#define MAX_DHCP_LEASES             128u
#define MAX_DNS_INTERFACES          16u
#define MAX_DNS_QUERIES             128u
#define MAX_DNS_SERVERS             16u
#define MAX_RANGE_PREFIXES          64u
#define SCRATCH_BUF_SIZE            1024u

/* ------------------------------------------------------------------------- */
/* Freestanding byte helpers                                                 */
/* ------------------------------------------------------------------------- */

static void nh_zero(void *dst, uint32_t len) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static void nh_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t nh_bytes_equal(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

/* ------------------------------------------------------------------------- */
/* Internal data structures                                                  */
/* ------------------------------------------------------------------------- */

/* Mirrors COMPONENT_REFERENCE in inc/compref.h */
typedef struct {
    uint32_t reference_count;
    uint32_t deleted;
    uint32_t cleanup_count;
} nh_compref_t;

/* Mirrors DecomposeRange output pair in inc/range.h */
typedef struct {
    uint32_t address;
    uint32_t mask;
} nh_cidr_pair_t;

/* Mirrors NAT_INTERFACE in inc/natio.h */
typedef struct {
    uint32_t valid;
    uint32_t index;
    uint32_t adapter_index;
    uint32_t if_type;
    uint32_t flags;
    uint32_t characteristics;
} nh_nat_if_t;

/* Mirrors NAT_PORT_MAPPING_ENTRY in inc/natconn.h */
typedef struct {
    uint32_t valid;
    uint32_t if_index;
    uint32_t protocol;
    uint32_t public_port;
    uint32_t private_addr;
    uint32_t private_port;
    uint32_t name_active;
    uint32_t udp_bcast;
} nh_port_mapping_t;

/* Mirrors DHCP_INTERFACE in dhcp/dhcpif.h */
typedef struct {
    uint32_t valid;
    uint32_t index;
    uint32_t if_type;
    uint32_t flags;
    uint32_t address;
    uint32_t mask;
    uint32_t binding_count;
} nh_dhcp_if_t;

/* DHCP allocator lease record */
typedef struct {
    uint32_t valid;
    uint32_t reserved;
    uint32_t address;
    uint32_t if_index;
    uint32_t hw_len;
    uint8_t  hw_addr[DHCP_HWADDR_STORE_LEN];
    uint32_t lease_start_s;
    uint32_t lease_duration_s;
    uint32_t renew_time_s;
} nh_dhcp_lease_t;

/* DHCP allocator counters (IP_AUTO_DHCP_STATISTICS style) */
typedef struct {
    uint32_t messages_received;
    uint32_t discovers;
    uint32_t offers;
    uint32_t requests;
    uint32_t acks;
    uint32_t naks;
    uint32_t declines;
    uint32_t releases;
    uint32_t informs;
    uint32_t collisions;
    uint32_t dropped;
} nh_dhcp_stats_t;

/* Mirrors DNS_INTERFACE in dns/dnsif.h */
typedef struct {
    uint32_t valid;
    uint32_t index;
    uint32_t if_type;
    uint32_t flags;
    uint32_t address;
    uint32_t mask;
    uint32_t binding_count;
} nh_dns_if_t;

/* Mirrors DNS_QUERY in dns/dnsquery.h */
typedef struct {
    uint32_t valid;
    uint32_t if_index;
    uint32_t query_id;
    uint32_t source_id;
    uint32_t source_addr;
    uint32_t source_port;
    uint32_t proxy_type;
    uint32_t retry_count;
    uint32_t sent_ms;
    uint32_t query_len;
} nh_dns_query_t;

/* DNS proxy statistics counters */
typedef struct {
    uint32_t queries_received;
    uint32_t queries_forwarded;
    uint32_t queries_retried;
    uint32_t queries_timed_out;
    uint32_t duplicates_dropped;
    uint32_t responses_forwarded;
    uint32_t responses_unmatched;
} nh_dns_stats_t;

/* ------------------------------------------------------------------------- */
/* Static global state                                                       */
/* ------------------------------------------------------------------------- */

static nh_compref_t g_compref[NH_COMP_COUNT];

static nh_cidr_pair_t g_range_out[MAX_RANGE_PREFIXES];
static uint32_t g_range_count = 0u;

static nh_nat_if_t g_nat_ifs[MAX_NAT_INTERFACES];
static nh_port_mapping_t g_mappings[MAX_PORT_MAPPINGS];

static nh_dhcp_if_t g_dhcp_ifs[MAX_DHCP_INTERFACES];
static nh_dhcp_lease_t g_dhcp_leases[MAX_DHCP_LEASES];
static nh_dhcp_stats_t g_dhcp_stats;
static uint32_t g_dhcp_scope_network = 0xC0A80000u; /* 192.168.0.0 */
static uint32_t g_dhcp_scope_mask = 0xFFFFFF00u;    /* 255.255.255.0 */
static uint32_t g_dhcp_seed = 0x51A7C0DEu;
static uint32_t g_dhcp_server_addr = 0xC0A80001u;   /* 192.168.0.1 */

static nh_dns_if_t g_dns_ifs[MAX_DNS_INTERFACES];
static nh_dns_query_t g_dns_queries[MAX_DNS_QUERIES];
static nh_dns_stats_t g_dns_stats;
static uint32_t g_dns_next_query_id = 1u;
static uint32_t g_dns_servers[DNS_PROXY_COUNT][MAX_DNS_SERVERS];
static uint32_t g_dns_server_count[DNS_PROXY_COUNT];

/* Last matched DNS response source tuple for JS readout */
static uint32_t g_dns_last_source_id = 0u;
static uint32_t g_dns_last_source_addr = 0u;
static uint32_t g_dns_last_source_port = 0u;
static uint32_t g_dns_last_proxy_type = 0u;

/* Scratch buffer for linear-memory packet inspection */
static uint8_t g_scratch[SCRATCH_BUF_SIZE];

/* ------------------------------------------------------------------------- */
/* Subsystem initialization                                                  */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
void nathlp_reset(void) {
    uint32_t i;

    nh_zero(g_compref, sizeof(g_compref));
    for (i = 0u; i < NH_COMP_COUNT; i++) {
        /* Initial reference matches InitializeComponentReference */
        g_compref[i].reference_count = 1u;
    }

    nh_zero(g_range_out, sizeof(g_range_out));
    g_range_count = 0u;

    nh_zero(g_nat_ifs, sizeof(g_nat_ifs));
    nh_zero(g_mappings, sizeof(g_mappings));

    nh_zero(g_dhcp_ifs, sizeof(g_dhcp_ifs));
    nh_zero(g_dhcp_leases, sizeof(g_dhcp_leases));
    nh_zero(&g_dhcp_stats, sizeof(g_dhcp_stats));
    g_dhcp_scope_network = 0xC0A80000u;
    g_dhcp_scope_mask = 0xFFFFFF00u;
    g_dhcp_server_addr = 0xC0A80001u;
    g_dhcp_seed = 0x51A7C0DEu;

    nh_zero(g_dns_ifs, sizeof(g_dns_ifs));
    nh_zero(g_dns_queries, sizeof(g_dns_queries));
    nh_zero(&g_dns_stats, sizeof(g_dns_stats));
    nh_zero(g_dns_servers, sizeof(g_dns_servers));
    nh_zero(g_dns_server_count, sizeof(g_dns_server_count));
    g_dns_next_query_id = 1u;

    g_dns_last_source_id = 0u;
    g_dns_last_source_addr = 0u;
    g_dns_last_source_port = 0u;
    g_dns_last_proxy_type = 0u;

    nh_zero(g_scratch, sizeof(g_scratch));
}

WASM_EXPORT
uint32_t nathlp_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT
uint32_t nathlp_scratch_cap(void) {
    return SCRATCH_BUF_SIZE;
}

/* ------------------------------------------------------------------------- */
/* Component reference FSM (inc/compref.h)                                   */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t nathlp_compref_init(uint32_t comp_id) {
    if (comp_id >= NH_COMP_COUNT) {
        return NH_ERR_INVALID_PARAM;
    }
    g_compref[comp_id].reference_count = 1u;
    g_compref[comp_id].deleted = 0u;
    g_compref[comp_id].cleanup_count = 0u;
    return NH_OK;
}

WASM_EXPORT
uint32_t nathlp_compref_acquire(uint32_t comp_id) {
    if (comp_id >= NH_COMP_COUNT) {
        return 0u;
    }
    if (g_compref[comp_id].deleted != 0u) {
        return 0u;
    }
    g_compref[comp_id].reference_count++;
    return 1u;
}

WASM_EXPORT
uint32_t nathlp_compref_release(uint32_t comp_id) {
    if (comp_id >= NH_COMP_COUNT) {
        return 0u;
    }
    if (g_compref[comp_id].reference_count == 0u) {
        return 0u;
    }
    g_compref[comp_id].reference_count--;
    if (g_compref[comp_id].reference_count == 0u &&
        g_compref[comp_id].deleted != 0u) {
        g_compref[comp_id].cleanup_count++;
        return 1u;
    }
    return 0u;
}

WASM_EXPORT
uint32_t nathlp_compref_release_initial(uint32_t comp_id) {
    if (comp_id >= NH_COMP_COUNT) {
        return 0u;
    }
    if (g_compref[comp_id].deleted != 0u) {
        return 0u;
    }
    g_compref[comp_id].deleted = 1u;
    return nathlp_compref_release(comp_id);
}

WASM_EXPORT
uint32_t nathlp_compref_reset(uint32_t comp_id) {
    if (comp_id >= NH_COMP_COUNT) {
        return NH_ERR_INVALID_PARAM;
    }
    g_compref[comp_id].reference_count = 1u;
    g_compref[comp_id].deleted = 0u;
    return NH_OK;
}

WASM_EXPORT
uint32_t nathlp_compref_count(uint32_t comp_id) {
    if (comp_id >= NH_COMP_COUNT) {
        return 0u;
    }
    return g_compref[comp_id].reference_count;
}

WASM_EXPORT
uint32_t nathlp_compref_deleted(uint32_t comp_id) {
    if (comp_id >= NH_COMP_COUNT) {
        return 0u;
    }
    return g_compref[comp_id].deleted;
}

WASM_EXPORT
uint32_t nathlp_compref_cleanups(uint32_t comp_id) {
    if (comp_id >= NH_COMP_COUNT) {
        return 0u;
    }
    return g_compref[comp_id].cleanup_count;
}

/* ------------------------------------------------------------------------- */
/* IP range decomposition (inc/range.h)                                      */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t nathlp_most_general_mask(uint32_t start_addr, uint32_t end_addr) {
    uint32_t mask = 0xFFFFFFFFu;
    while (mask != 0u) {
        uint32_t next = mask << 1;
        if ((start_addr & next) == start_addr &&
            (end_addr | ~next) == end_addr) {
            mask = next;
        } else {
            break;
        }
    }
    return mask;
}

static void decompose_range_rec(uint32_t start_addr, uint32_t end_addr, uint32_t mask) {
    uint32_t lo_end;
    uint32_t hi_start;
    uint32_t split_bit;

    if (g_range_count >= MAX_RANGE_PREFIXES) {
        return;
    }
    if ((start_addr & mask) == start_addr &&
        (end_addr | ~mask) == end_addr) {
        g_range_out[g_range_count].address = start_addr;
        g_range_out[g_range_count].mask = mask;
        g_range_count++;
        return;
    }
    if (mask == 0u) {
        return;
    }
    /* Split subtree on the lowest bit set in mask */
    split_bit = (~mask + 1u) >> 1;
    if (split_bit == 0u) {
        /* Fallback for single-address boundary */
        g_range_out[g_range_count].address = start_addr;
        g_range_out[g_range_count].mask = 0xFFFFFFFFu;
        g_range_count++;
        return;
    }
    lo_end = (start_addr | (split_bit - 1u)) & ~split_bit;
    hi_start = lo_end + 1u;
    if (lo_end >= start_addr && lo_end <= end_addr) {
        uint32_t lm = nathlp_most_general_mask(start_addr, lo_end);
        decompose_range_rec(start_addr, lo_end, lm);
    }
    if (hi_start > lo_end && hi_start <= end_addr) {
        uint32_t hm = nathlp_most_general_mask(hi_start, end_addr);
        decompose_range_rec(hi_start, end_addr, hm);
    }
}

WASM_EXPORT
uint32_t nathlp_decompose_range(uint32_t start_addr, uint32_t end_addr) {
    uint32_t mask;
    if (start_addr > end_addr) {
        return 0u;
    }
    g_range_count = 0u;
    mask = nathlp_most_general_mask(start_addr, end_addr);
    decompose_range_rec(start_addr, end_addr, mask);
    return g_range_count;
}

WASM_EXPORT
uint32_t nathlp_range_addr(uint32_t idx) {
    if (idx >= g_range_count) {
        return 0u;
    }
    return g_range_out[idx].address;
}

WASM_EXPORT
uint32_t nathlp_range_mask(uint32_t idx) {
    if (idx >= g_range_count) {
        return 0u;
    }
    return g_range_out[idx].mask;
}

/* ------------------------------------------------------------------------- */
/* NAT interface & port mapping table (inc/natio.h, inc/natconn.h)           */
/* ------------------------------------------------------------------------- */

static nh_nat_if_t *find_nat_if(uint32_t index) {
    uint32_t i;
    for (i = 0u; i < MAX_NAT_INTERFACES; i++) {
        if (g_nat_ifs[i].valid != 0u && g_nat_ifs[i].index == index) {
            return &g_nat_ifs[i];
        }
    }
    return (nh_nat_if_t *)0;
}

WASM_EXPORT
uint32_t nathlp_nat_add_if(
    uint32_t index,
    uint32_t adapter_index,
    uint32_t if_type,
    uint32_t characteristics
) {
    uint32_t i;
    if (find_nat_if(index) != (nh_nat_if_t *)0) {
        return NH_ERR_ALREADY_EXISTS;
    }
    for (i = 0u; i < MAX_NAT_INTERFACES; i++) {
        if (g_nat_ifs[i].valid == 0u) {
            g_nat_ifs[i].valid = 1u;
            g_nat_ifs[i].index = index;
            g_nat_ifs[i].adapter_index = adapter_index;
            g_nat_ifs[i].if_type = if_type;
            g_nat_ifs[i].flags = 0u;
            g_nat_ifs[i].characteristics = characteristics;
            return NH_OK;
        }
    }
    return NH_ERR_TABLE_FULL;
}

WASM_EXPORT
uint32_t nathlp_nat_delete_if(uint32_t index) {
    nh_nat_if_t *iface = find_nat_if(index);
    uint32_t i;
    if (iface == (nh_nat_if_t *)0) {
        return NH_ERR_NOT_FOUND;
    }
    iface->valid = 0u;
    for (i = 0u; i < MAX_PORT_MAPPINGS; i++) {
        if (g_mappings[i].valid != 0u && g_mappings[i].if_index == index) {
            g_mappings[i].valid = 0u;
        }
    }
    return NH_OK;
}

WASM_EXPORT
uint32_t nathlp_nat_set_if_flags(uint32_t index, uint32_t set_mask, uint32_t clear_mask) {
    nh_nat_if_t *iface = find_nat_if(index);
    if (iface == (nh_nat_if_t *)0) {
        return NH_ERR_NOT_FOUND;
    }
    iface->flags = (iface->flags & ~clear_mask) | set_mask;
    return NH_OK;
}

WASM_EXPORT
uint32_t nathlp_nat_get_if_flags(uint32_t index) {
    nh_nat_if_t *iface = find_nat_if(index);
    if (iface == (nh_nat_if_t *)0) {
        return 0u;
    }
    return iface->flags;
}

WASM_EXPORT
uint32_t nathlp_nat_get_if_chars(uint32_t index) {
    nh_nat_if_t *iface = find_nat_if(index);
    if (iface == (nh_nat_if_t *)0) {
        return 0u;
    }
    return iface->characteristics;
}

WASM_EXPORT
uint32_t nathlp_nat_if_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < MAX_NAT_INTERFACES; i++) {
        if (g_nat_ifs[i].valid != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
uint32_t nathlp_mapping_add(
    uint32_t if_index,
    uint32_t protocol,
    uint32_t public_port,
    uint32_t private_addr,
    uint32_t private_port,
    uint32_t udp_bcast
) {
    uint32_t i;
    if (public_port == 0u || public_port > 65535u ||
        private_port == 0u || private_port > 65535u) {
        return NH_ERR_INVALID_PARAM;
    }
    if (find_nat_if(if_index) == (nh_nat_if_t *)0) {
        return NH_ERR_NOT_FOUND;
    }
    for (i = 0u; i < MAX_PORT_MAPPINGS; i++) {
        if (g_mappings[i].valid != 0u &&
            g_mappings[i].if_index == if_index &&
            g_mappings[i].protocol == protocol &&
            g_mappings[i].public_port == public_port) {
            return NH_ERR_ALREADY_EXISTS;
        }
    }
    for (i = 0u; i < MAX_PORT_MAPPINGS; i++) {
        if (g_mappings[i].valid == 0u) {
            g_mappings[i].valid = 1u;
            g_mappings[i].if_index = if_index;
            g_mappings[i].protocol = protocol;
            g_mappings[i].public_port = public_port;
            g_mappings[i].private_addr = private_addr;
            g_mappings[i].private_port = private_port;
            g_mappings[i].name_active = 0u;
            g_mappings[i].udp_bcast = (udp_bcast != 0u) ? 1u : 0u;
            return NH_OK;
        }
    }
    return NH_ERR_TABLE_FULL;
}

WASM_EXPORT
uint32_t nathlp_mapping_lookup_addr(
    uint32_t if_index,
    uint32_t protocol,
    uint32_t public_port
) {
    uint32_t i;
    for (i = 0u; i < MAX_PORT_MAPPINGS; i++) {
        if (g_mappings[i].valid != 0u &&
            g_mappings[i].if_index == if_index &&
            g_mappings[i].protocol == protocol &&
            g_mappings[i].public_port == public_port) {
            return g_mappings[i].private_addr;
        }
    }
    return 0u;
}

WASM_EXPORT
uint32_t nathlp_mapping_lookup_port(
    uint32_t if_index,
    uint32_t protocol,
    uint32_t public_port
) {
    uint32_t i;
    for (i = 0u; i < MAX_PORT_MAPPINGS; i++) {
        if (g_mappings[i].valid != 0u &&
            g_mappings[i].if_index == if_index &&
            g_mappings[i].protocol == protocol &&
            g_mappings[i].public_port == public_port) {
            return g_mappings[i].private_port;
        }
    }
    return 0u;
}

WASM_EXPORT
uint32_t nathlp_mapping_delete(
    uint32_t if_index,
    uint32_t protocol,
    uint32_t public_port
) {
    uint32_t i;
    for (i = 0u; i < MAX_PORT_MAPPINGS; i++) {
        if (g_mappings[i].valid != 0u &&
            g_mappings[i].if_index == if_index &&
            g_mappings[i].protocol == protocol &&
            g_mappings[i].public_port == public_port) {
            g_mappings[i].valid = 0u;
            return NH_OK;
        }
    }
    return NH_ERR_NOT_FOUND;
}

WASM_EXPORT
uint32_t nathlp_mapping_count(uint32_t if_index, uint32_t udp_bcast_only) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < MAX_PORT_MAPPINGS; i++) {
        if (g_mappings[i].valid == 0u) {
            continue;
        }
        if (if_index != 0xFFFFFFFFu && g_mappings[i].if_index != if_index) {
            continue;
        }
        if (udp_bcast_only != 0u && g_mappings[i].udp_bcast == 0u) {
            continue;
        }
        count++;
    }
    return count;
}

/* ------------------------------------------------------------------------- */
/* DHCP allocator (dhcp/dhcpif.h, dhcp/dhcpauto.cpp, dhcp/dhcpmsg.h)         */
/* ------------------------------------------------------------------------- */

static nh_dhcp_if_t *find_dhcp_if(uint32_t index) {
    uint32_t i;
    for (i = 0u; i < MAX_DHCP_INTERFACES; i++) {
        if (g_dhcp_ifs[i].valid != 0u && g_dhcp_ifs[i].index == index) {
            return &g_dhcp_ifs[i];
        }
    }
    return (nh_dhcp_if_t *)0;
}

WASM_EXPORT
uint32_t nathlp_dhcp_set_scope(uint32_t scope_network, uint32_t scope_mask, uint32_t server_addr) {
    if (scope_mask == 0u || scope_mask == 0xFFFFFFFFu) {
        return NH_ERR_INVALID_PARAM;
    }
    g_dhcp_scope_network = scope_network & scope_mask;
    g_dhcp_scope_mask = scope_mask;
    g_dhcp_server_addr = server_addr;
    return NH_OK;
}

WASM_EXPORT
uint32_t nathlp_dhcp_set_seed(uint32_t seed) {
    g_dhcp_seed = seed;
    return NH_OK;
}

WASM_EXPORT
uint32_t nathlp_dhcp_add_if(uint32_t index, uint32_t if_type) {
    uint32_t i;
    if (find_dhcp_if(index) != (nh_dhcp_if_t *)0) {
        return NH_ERR_ALREADY_EXISTS;
    }
    for (i = 0u; i < MAX_DHCP_INTERFACES; i++) {
        if (g_dhcp_ifs[i].valid == 0u) {
            g_dhcp_ifs[i].valid = 1u;
            g_dhcp_ifs[i].index = index;
            g_dhcp_ifs[i].if_type = if_type;
            g_dhcp_ifs[i].flags = DHCP_INTERFACE_FLAG_CONFIGURED;
            g_dhcp_ifs[i].address = 0u;
            g_dhcp_ifs[i].mask = 0u;
            g_dhcp_ifs[i].binding_count = 0u;
            return NH_OK;
        }
    }
    return NH_ERR_TABLE_FULL;
}

WASM_EXPORT
uint32_t nathlp_dhcp_bind_if(uint32_t index, uint32_t addr, uint32_t mask) {
    nh_dhcp_if_t *iface = find_dhcp_if(index);
    if (iface == (nh_dhcp_if_t *)0) {
        return NH_ERR_NOT_FOUND;
    }
    if ((iface->flags & DHCP_INTERFACE_FLAG_DELETED) != 0u) {
        return NH_ERR_DELETED;
    }
    iface->address = addr;
    iface->mask = mask;
    iface->binding_count = 1u;
    iface->flags |= DHCP_INTERFACE_FLAG_BOUND;
    return NH_OK;
}

WASM_EXPORT
uint32_t nathlp_dhcp_enable_if(uint32_t index, uint32_t enable) {
    nh_dhcp_if_t *iface = find_dhcp_if(index);
    if (iface == (nh_dhcp_if_t *)0) {
        return NH_ERR_NOT_FOUND;
    }
    if ((iface->flags & DHCP_INTERFACE_FLAG_DELETED) != 0u) {
        return NH_ERR_DELETED;
    }
    if (enable != 0u) {
        iface->flags |= DHCP_INTERFACE_FLAG_ENABLED;
    } else {
        iface->flags &= ~DHCP_INTERFACE_FLAG_ENABLED;
    }
    return NH_OK;
}

WASM_EXPORT
uint32_t nathlp_dhcp_if_active(uint32_t index) {
    nh_dhcp_if_t *iface = find_dhcp_if(index);
    if (iface == (nh_dhcp_if_t *)0) {
        return 0u;
    }
    return ((iface->flags & DHCP_INTERFACE_ACTIVE_MASK) == DHCP_INTERFACE_ACTIVE_MASK) ? 1u : 0u;
}

WASM_EXPORT
uint32_t nathlp_dhcp_if_flags(uint32_t index) {
    nh_dhcp_if_t *iface = find_dhcp_if(index);
    if (iface == (nh_dhcp_if_t *)0) {
        return 0u;
    }
    return iface->flags;
}

/*
 * Mirrors DhcpGenerateAddress from dhcp/dhcpauto.cpp using the LCG formula
 * (Seed = Seed * 1103515245 + 12345) and hardware address byte folding.
 */
static uint32_t dhcp_generate_address(const uint8_t *hw, uint32_t hw_len) {
    uint32_t hash;
    uint32_t shift;
    uint32_t i;

    g_dhcp_seed = g_dhcp_seed * 1103515245u + 12345u;
    hash = g_dhcp_seed >> 16;
    hash <<= 16;
    g_dhcp_seed = g_dhcp_seed * 1103515245u + 12345u;
    hash += g_dhcp_seed >> 16;

    shift = hash & 3u;
    for (i = 0u; i < hw_len; i++) {
        hash += ((uint32_t)hw[i]) << (8u * shift);
        shift = (shift + 1u) & 3u;
    }

    return (hash & ~g_dhcp_scope_mask) | g_dhcp_scope_network;
}

static uint32_t dhcp_addr_in_use(uint32_t addr) {
    uint32_t i;
    if (addr == g_dhcp_server_addr) {
        return 1u;
    }
    if ((addr & ~g_dhcp_scope_mask) == 0u ||
        (addr & ~g_dhcp_scope_mask) == ~g_dhcp_scope_mask) {
        return 1u;
    }
    for (i = 0u; i < MAX_DHCP_LEASES; i++) {
        if (g_dhcp_leases[i].valid != 0u && g_dhcp_leases[i].address == addr) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT
uint32_t nathlp_dhcp_alloc_lease(
    uint32_t if_index,
    uint32_t hw_len,
    uint32_t now_s,
    uint32_t duration_s
) {
    uint32_t i;
    uint32_t free_slot = MAX_DHCP_LEASES;
    uint32_t addr = 0u;
    uint32_t attempt;
    uint32_t host_part;
    uint32_t max_hosts;

    if (hw_len == 0u || hw_len > DHCP_HWADDR_STORE_LEN) {
        return 0u;
    }
    if (duration_s == 0u) {
        duration_s = DHCP_DEFAULT_LEASE_TIME;
    }

    /* Reuse existing lease for matching MAC address */
    for (i = 0u; i < MAX_DHCP_LEASES; i++) {
        if (g_dhcp_leases[i].valid != 0u &&
            g_dhcp_leases[i].hw_len == hw_len &&
            nh_bytes_equal(g_dhcp_leases[i].hw_addr, g_scratch, hw_len) != 0u) {
            g_dhcp_leases[i].if_index = if_index;
            g_dhcp_leases[i].lease_start_s = now_s;
            g_dhcp_leases[i].lease_duration_s = duration_s;
            g_dhcp_leases[i].renew_time_s =
                ((duration_s >> 1) > DHCP_MAXIMUM_RENEWAL_TIME)
                    ? DHCP_MAXIMUM_RENEWAL_TIME
                    : (duration_s >> 1);
            g_dhcp_stats.acks++;
            return g_dhcp_leases[i].address;
        }
        if (free_slot == MAX_DHCP_LEASES && g_dhcp_leases[i].valid == 0u) {
            free_slot = i;
        }
    }

    if (free_slot == MAX_DHCP_LEASES) {
        g_dhcp_stats.dropped++;
        return 0u;
    }

    /* Up to 4 hashed attempts as in DhcpAcquireUniqueAddress */
    for (attempt = 0u; attempt < 4u; attempt++) {
        uint32_t candidate = dhcp_generate_address(g_scratch, hw_len);
        if (dhcp_addr_in_use(candidate) == 0u) {
            addr = candidate;
            break;
        }
        g_dhcp_stats.collisions++;
    }

    /* Sequential fallback scan inside scope if all 4 hashes collided */
    if (addr == 0u) {
        max_hosts = ~g_dhcp_scope_mask;
        for (host_part = 1u; host_part < max_hosts; host_part++) {
            uint32_t candidate = g_dhcp_scope_network | host_part;
            if (dhcp_addr_in_use(candidate) == 0u) {
                addr = candidate;
                break;
            }
        }
    }

    if (addr == 0u) {
        g_dhcp_stats.naks++;
        return 0u;
    }

    g_dhcp_leases[free_slot].valid = 1u;
    g_dhcp_leases[free_slot].reserved = 0u;
    g_dhcp_leases[free_slot].address = addr;
    g_dhcp_leases[free_slot].if_index = if_index;
    g_dhcp_leases[free_slot].hw_len = hw_len;
    nh_copy(g_dhcp_leases[free_slot].hw_addr, g_scratch, hw_len);
    g_dhcp_leases[free_slot].lease_start_s = now_s;
    g_dhcp_leases[free_slot].lease_duration_s = duration_s;
    g_dhcp_leases[free_slot].renew_time_s =
        ((duration_s >> 1) > DHCP_MAXIMUM_RENEWAL_TIME)
            ? DHCP_MAXIMUM_RENEWAL_TIME
            : (duration_s >> 1);
    g_dhcp_stats.offers++;
    g_dhcp_stats.acks++;
    return addr;
}

WASM_EXPORT
uint32_t nathlp_dhcp_release_lease(uint32_t addr) {
    uint32_t i;
    for (i = 0u; i < MAX_DHCP_LEASES; i++) {
        if (g_dhcp_leases[i].valid != 0u && g_dhcp_leases[i].address == addr) {
            if (g_dhcp_leases[i].reserved != 0u) {
                return NH_ERR_INVALID_PARAM;
            }
            g_dhcp_leases[i].valid = 0u;
            g_dhcp_stats.releases++;
            return NH_OK;
        }
    }
    return NH_ERR_NOT_FOUND;
}

WASM_EXPORT
uint32_t nathlp_dhcp_reserve_addr(uint32_t if_index, uint32_t addr, uint32_t hw_len) {
    uint32_t i;
    if (hw_len == 0u || hw_len > DHCP_HWADDR_STORE_LEN) {
        return NH_ERR_INVALID_PARAM;
    }
    if ((addr & g_dhcp_scope_mask) != g_dhcp_scope_network) {
        return NH_ERR_INVALID_PARAM;
    }
    for (i = 0u; i < MAX_DHCP_LEASES; i++) {
        if (g_dhcp_leases[i].valid != 0u && g_dhcp_leases[i].address == addr) {
            return NH_ERR_ALREADY_EXISTS;
        }
    }
    for (i = 0u; i < MAX_DHCP_LEASES; i++) {
        if (g_dhcp_leases[i].valid == 0u) {
            g_dhcp_leases[i].valid = 1u;
            g_dhcp_leases[i].reserved = 1u;
            g_dhcp_leases[i].address = addr;
            g_dhcp_leases[i].if_index = if_index;
            g_dhcp_leases[i].hw_len = hw_len;
            nh_copy(g_dhcp_leases[i].hw_addr, g_scratch, hw_len);
            g_dhcp_leases[i].lease_start_s = 0u;
            g_dhcp_leases[i].lease_duration_s = 0xFFFFFFFFu;
            g_dhcp_leases[i].renew_time_s = DHCP_MAXIMUM_RENEWAL_TIME;
            return NH_OK;
        }
    }
    return NH_ERR_TABLE_FULL;
}

WASM_EXPORT
uint32_t nathlp_dhcp_expire_leases(uint32_t now_s) {
    uint32_t i;
    uint32_t expired = 0u;
    for (i = 0u; i < MAX_DHCP_LEASES; i++) {
        if (g_dhcp_leases[i].valid == 0u || g_dhcp_leases[i].reserved != 0u) {
            continue;
        }
        if ((now_s - g_dhcp_leases[i].lease_start_s) >= g_dhcp_leases[i].lease_duration_s) {
            g_dhcp_leases[i].valid = 0u;
            expired++;
        }
    }
    return expired;
}

WASM_EXPORT
uint32_t nathlp_dhcp_lease_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < MAX_DHCP_LEASES; i++) {
        if (g_dhcp_leases[i].valid != 0u) {
            count++;
        }
    }
    return count;
}

/*
 * Parse DHCP message type (option 53) from a packet placed in g_scratch.
 * Validates BOOTP request op and DHCP magic cookie (0x63825363).
 */
WASM_EXPORT
uint32_t nathlp_dhcp_parse_msg_type(uint32_t pkt_len) {
    uint32_t off;
    uint32_t cookie;
    uint32_t msg_type = DHCP_MESSAGE_BOOTP;

    if (pkt_len > SCRATCH_BUF_SIZE || pkt_len < DHCP_OPTIONS_OFFSET) {
        g_dhcp_stats.dropped++;
        return 0xFFFFFFFFu;
    }
    g_dhcp_stats.messages_received++;
    if (g_scratch[0] != BOOTP_OPERATION_REQUEST) {
        g_dhcp_stats.dropped++;
        return 0xFFFFFFFFu;
    }
    cookie = read_be32(&g_scratch[DHCP_HEADER_FIXED_SIZE]);
    if (cookie != DHCP_MAGIC_COOKIE) {
        return DHCP_MESSAGE_BOOTP;
    }

    off = DHCP_OPTIONS_OFFSET;
    while (off < pkt_len) {
        uint8_t tag = g_scratch[off];
        if (tag == DHCP_TAG_PAD) {
            off++;
            continue;
        }
        if (tag == DHCP_TAG_END) {
            break;
        }
        if (off + 1u >= pkt_len) {
            break;
        }
        {
            uint8_t opt_len = g_scratch[off + 1u];
            if (off + 2u + opt_len > pkt_len) {
                break;
            }
            if (tag == DHCP_TAG_MESSAGE_TYPE && opt_len == 1u) {
                msg_type = (uint32_t)g_scratch[off + 2u];
                break;
            }
            off += 2u + opt_len;
        }
    }

    switch (msg_type) {
    case DHCP_MESSAGE_DISCOVER: g_dhcp_stats.discovers++; break;
    case DHCP_MESSAGE_REQUEST:  g_dhcp_stats.requests++;  break;
    case DHCP_MESSAGE_DECLINE:  g_dhcp_stats.declines++;  break;
    case DHCP_MESSAGE_RELEASE:  g_dhcp_stats.releases++;  break;
    case DHCP_MESSAGE_INFORM:   g_dhcp_stats.informs++;   break;
    default: break;
    }
    return msg_type;
}

WASM_EXPORT
uint32_t nathlp_dhcp_stat(uint32_t stat_id) {
    switch (stat_id) {
    case 0u:  return g_dhcp_stats.messages_received;
    case 1u:  return g_dhcp_stats.discovers;
    case 2u:  return g_dhcp_stats.offers;
    case 3u:  return g_dhcp_stats.requests;
    case 4u:  return g_dhcp_stats.acks;
    case 5u:  return g_dhcp_stats.naks;
    case 6u:  return g_dhcp_stats.declines;
    case 7u:  return g_dhcp_stats.releases;
    case 8u:  return g_dhcp_stats.informs;
    case 9u:  return g_dhcp_stats.collisions;
    case 10u: return g_dhcp_stats.dropped;
    default:  return 0u;
    }
}

/* ------------------------------------------------------------------------- */
/* DNS / WINS proxy (dns/dnsif.h, dns/dnsquery.h, dns/dnsmsg.h)              */
/* ------------------------------------------------------------------------- */

static nh_dns_if_t *find_dns_if(uint32_t index) {
    uint32_t i;
    for (i = 0u; i < MAX_DNS_INTERFACES; i++) {
        if (g_dns_ifs[i].valid != 0u && g_dns_ifs[i].index == index) {
            return &g_dns_ifs[i];
        }
    }
    return (nh_dns_if_t *)0;
}

WASM_EXPORT
uint32_t nathlp_dns_add_if(uint32_t index, uint32_t if_type) {
    uint32_t i;
    if (find_dns_if(index) != (nh_dns_if_t *)0) {
        return NH_ERR_ALREADY_EXISTS;
    }
    for (i = 0u; i < MAX_DNS_INTERFACES; i++) {
        if (g_dns_ifs[i].valid == 0u) {
            g_dns_ifs[i].valid = 1u;
            g_dns_ifs[i].index = index;
            g_dns_ifs[i].if_type = if_type;
            g_dns_ifs[i].flags = DNS_INTERFACE_FLAG_CONFIGURED;
            g_dns_ifs[i].address = 0u;
            g_dns_ifs[i].mask = 0u;
            g_dns_ifs[i].binding_count = 0u;
            return NH_OK;
        }
    }
    return NH_ERR_TABLE_FULL;
}

WASM_EXPORT
uint32_t nathlp_dns_bind_if(uint32_t index, uint32_t addr, uint32_t mask) {
    nh_dns_if_t *iface = find_dns_if(index);
    if (iface == (nh_dns_if_t *)0) {
        return NH_ERR_NOT_FOUND;
    }
    iface->address = addr;
    iface->mask = mask;
    iface->binding_count = 1u;
    iface->flags |= DNS_INTERFACE_FLAG_BOUND;
    return NH_OK;
}

WASM_EXPORT
uint32_t nathlp_dns_enable_if(uint32_t index, uint32_t enable) {
    nh_dns_if_t *iface = find_dns_if(index);
    if (iface == (nh_dns_if_t *)0) {
        return NH_ERR_NOT_FOUND;
    }
    if (enable != 0u) {
        iface->flags |= DNS_INTERFACE_FLAG_ENABLED;
    } else {
        iface->flags &= ~DNS_INTERFACE_FLAG_ENABLED;
    }
    return NH_OK;
}

WASM_EXPORT
uint32_t nathlp_dns_if_active(uint32_t index) {
    nh_dns_if_t *iface = find_dns_if(index);
    if (iface == (nh_dns_if_t *)0) {
        return 0u;
    }
    return ((iface->flags & DNS_INTERFACE_ACTIVE_MASK) == DNS_INTERFACE_ACTIVE_MASK) ? 1u : 0u;
}

WASM_EXPORT
uint32_t nathlp_dns_proxy_port(uint32_t proxy_type) {
    return (proxy_type == DNS_PROXY_DNS) ? DNS_PORT_SERVER : WINS_PORT_SERVER;
}

WASM_EXPORT
uint32_t nathlp_dns_add_server(uint32_t proxy_type, uint32_t addr) {
    uint32_t count;
    uint32_t i;
    if (proxy_type >= DNS_PROXY_COUNT || addr == 0u) {
        return NH_ERR_INVALID_PARAM;
    }
    count = g_dns_server_count[proxy_type];
    for (i = 0u; i < count; i++) {
        if (g_dns_servers[proxy_type][i] == addr) {
            return NH_ERR_ALREADY_EXISTS;
        }
    }
    if (count >= MAX_DNS_SERVERS) {
        return NH_ERR_TABLE_FULL;
    }
    g_dns_servers[proxy_type][count] = addr;
    g_dns_server_count[proxy_type] = count + 1u;
    return NH_OK;
}

WASM_EXPORT
uint32_t nathlp_dns_get_server(uint32_t proxy_type, uint32_t idx) {
    if (proxy_type >= DNS_PROXY_COUNT || idx >= g_dns_server_count[proxy_type]) {
        return 0u;
    }
    return g_dns_servers[proxy_type][idx];
}

WASM_EXPORT
uint32_t nathlp_dns_server_count(uint32_t proxy_type) {
    if (proxy_type >= DNS_PROXY_COUNT) {
        return 0u;
    }
    return g_dns_server_count[proxy_type];
}

static uint32_t dns_alloc_query_id(void) {
    uint32_t tries;
    for (tries = 0u; tries < 65535u; tries++) {
        uint32_t id = g_dns_next_query_id & 0xFFFFu;
        uint32_t i;
        uint32_t used = 0u;
        g_dns_next_query_id = (g_dns_next_query_id + 1u) & 0xFFFFu;
        if (g_dns_next_query_id == 0u) {
            g_dns_next_query_id = 1u;
        }
        if (id == 0u) {
            continue;
        }
        for (i = 0u; i < MAX_DNS_QUERIES; i++) {
            if (g_dns_queries[i].valid != 0u && g_dns_queries[i].query_id == id) {
                used = 1u;
                break;
            }
        }
        if (used == 0u) {
            return id;
        }
    }
    return 0u;
}

/*
 * Mirrors DnsIsPendingQuery + DnsRecordQuery from dns/dnsquery.cpp.
 * Returns assigned 16-bit proxy QueryId (1..65535), or 0 on duplicate/full/inactive.
 */
WASM_EXPORT
uint32_t nathlp_dns_record_query(
    uint32_t if_index,
    uint32_t source_id,
    uint32_t source_addr,
    uint32_t source_port,
    uint32_t proxy_type,
    uint32_t query_len,
    uint32_t now_ms
) {
    uint32_t i;
    uint32_t free_slot = MAX_DNS_QUERIES;
    uint32_t proxy_id;

    if (proxy_type >= DNS_PROXY_COUNT || nathlp_dns_if_active(if_index) == 0u) {
        return 0u;
    }

    g_dns_stats.queries_received++;
    for (i = 0u; i < MAX_DNS_QUERIES; i++) {
        if (g_dns_queries[i].valid != 0u) {
            if (g_dns_queries[i].if_index == if_index &&
                g_dns_queries[i].source_id == (source_id & 0xFFFFu) &&
                g_dns_queries[i].source_addr == source_addr &&
                g_dns_queries[i].source_port == (source_port & 0xFFFFu) &&
                g_dns_queries[i].proxy_type == proxy_type) {
                g_dns_stats.duplicates_dropped++;
                return 0u;
            }
        } else if (free_slot == MAX_DNS_QUERIES) {
            free_slot = i;
        }
    }

    if (free_slot == MAX_DNS_QUERIES) {
        return 0u;
    }

    proxy_id = dns_alloc_query_id();
    if (proxy_id == 0u) {
        return 0u;
    }

    g_dns_queries[free_slot].valid = 1u;
    g_dns_queries[free_slot].if_index = if_index;
    g_dns_queries[free_slot].query_id = proxy_id;
    g_dns_queries[free_slot].source_id = source_id & 0xFFFFu;
    g_dns_queries[free_slot].source_addr = source_addr;
    g_dns_queries[free_slot].source_port = source_port & 0xFFFFu;
    g_dns_queries[free_slot].proxy_type = proxy_type;
    g_dns_queries[free_slot].retry_count = 0u;
    g_dns_queries[free_slot].sent_ms = now_ms;
    g_dns_queries[free_slot].query_len = query_len;

    g_dns_stats.queries_forwarded++;
    return proxy_id;
}

/*
 * Mirrors DnsMapResponseToQuery from dns/dnsquery.cpp.
 * Returns 1 if matched (and populates last_source_* fields), 0 otherwise.
 */
WASM_EXPORT
uint32_t nathlp_dns_map_response(uint32_t if_index, uint32_t response_id) {
    uint32_t i;
    uint32_t rid = response_id & 0xFFFFu;
    for (i = 0u; i < MAX_DNS_QUERIES; i++) {
        if (g_dns_queries[i].valid != 0u &&
            g_dns_queries[i].if_index == if_index &&
            g_dns_queries[i].query_id == rid) {
            g_dns_last_source_id = g_dns_queries[i].source_id;
            g_dns_last_source_addr = g_dns_queries[i].source_addr;
            g_dns_last_source_port = g_dns_queries[i].source_port;
            g_dns_last_proxy_type = g_dns_queries[i].proxy_type;
            g_dns_queries[i].valid = 0u;
            g_dns_stats.responses_forwarded++;
            return 1u;
        }
    }
    g_dns_stats.responses_unmatched++;
    return 0u;
}

WASM_EXPORT
uint32_t nathlp_dns_last_source_id(void) { return g_dns_last_source_id; }

WASM_EXPORT
uint32_t nathlp_dns_last_source_addr(void) { return g_dns_last_source_addr; }

WASM_EXPORT
uint32_t nathlp_dns_last_source_port(void) { return g_dns_last_source_port; }

WASM_EXPORT
uint32_t nathlp_dns_last_proxy_type(void) { return g_dns_last_proxy_type; }

/*
 * Advances query timeout state machine using DNS_QUERY_TIMEOUT (4000 ms)
 * and DNS_QUERY_RETRY (3) from dns/dnsquery.h.
 * Returns count of queries expired on this tick.
 */
WASM_EXPORT
uint32_t nathlp_dns_tick_timeouts(uint32_t now_ms) {
    uint32_t i;
    uint32_t expired = 0u;
    for (i = 0u; i < MAX_DNS_QUERIES; i++) {
        if (g_dns_queries[i].valid == 0u) {
            continue;
        }
        if ((now_ms - g_dns_queries[i].sent_ms) >= DNS_QUERY_TIMEOUT) {
            g_dns_queries[i].retry_count++;
            if (g_dns_queries[i].retry_count >= DNS_QUERY_RETRY) {
                g_dns_queries[i].valid = 0u;
                g_dns_stats.queries_timed_out++;
                expired++;
            } else {
                g_dns_queries[i].sent_ms = now_ms;
                g_dns_stats.queries_retried++;
            }
        }
    }
    return expired;
}

WASM_EXPORT
uint32_t nathlp_dns_pending_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < MAX_DNS_QUERIES; i++) {
        if (g_dns_queries[i].valid != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
uint32_t nathlp_dns_stat(uint32_t stat_id) {
    switch (stat_id) {
    case 0u: return g_dns_stats.queries_received;
    case 1u: return g_dns_stats.queries_forwarded;
    case 2u: return g_dns_stats.queries_retried;
    case 3u: return g_dns_stats.queries_timed_out;
    case 4u: return g_dns_stats.duplicates_dropped;
    case 5u: return g_dns_stats.responses_forwarded;
    case 6u: return g_dns_stats.responses_unmatched;
    default: return 0u;
    }
}
