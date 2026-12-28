/*
 * NT 5.1 (Windows XP SP1) RAS IP Helper subsystem (freestanding C->WASM)
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/net/rras/ras/ppp/rasiphlp/:
 *   rasiphlp_.h  ADDR_POOL, REGVAL, HOST_MASK, ALL_NETWORKS_ROUTE, INVALID_INDEX,
 *                CLASSA/B/C_HBO_ADDR, LOOPBACK_HBO_ADDR, INVALID_HBO_CLASS,
 *                CLASSA/B/C_HBO_ADDR_MASK, REGVAL_DISABLE_NETBT
 *   rasdhcp.h    RasDhcpInitialize, RasDhcpUninitialize, RasDhcpAcquireAddress,
 *                RasDhcpReleaseAddress
 *   rasdhcp_.h   RAS_PREPEND, RETRY_TIME, AI_FLAG_RENEW, AI_FLAG_IN_USE,
 *                ADDR_INFO, AVAIL_INDEX
 *   rasdhcp.c    EasyNet/DHCP transition, client UID layout, round-robin free pool,
 *                lease renewal eligibility, T1/T2 expiry and index recycling
 *   rasstat.h    RasStatInitialize, RasStatUninitialize, RasStatAddrPoolsDiffer,
 *                RasStatAcquireAddress, RasStatReleaseAddress
 *   rasstat_.h   IPADDR_NODE
 *   rasstat.c    rasStatBadAddress, rasStatMaskFromAddrPair, round-robin free pool,
 *                HOST_MASK assignment
 *   rassrvr.h    IPINFO, RasSrvrInitialize, RasSrvrStart, RasSrvrStop,
 *                RasSrvrAcquireAddress, RasSrvrReleaseAddress, RasSrvrActivateIp,
 *                RasSrvrQueryServerAddresses, RasSrvrDhcpCallback,
 *                RasSrvrEnableRouter, RasSrvrAdapterUnmapped
 *   rassrvr_.h   SERVER_HPORT, AINODE_FLAG_NOTIFY_DLL, AINODE_FLAG_ACTIVATED,
 *                AINODE_FLAG_EASYNET, AINODE
 *   rassrvr.c    DNS/WINS suppression & override logic, proxy ARP / route tracking,
 *                server vs client lease expiry handling
 *   helper.h     HelperChangeNotification, HelperSetDefaultInterfaceNet,
 *                HelperResetDefaultInterfaceNet
 *   timer.h      TIMERLIST delta scheduling constants
 *
 * Freestanding wasm32 rules:
 *   - uint8_t / uint32_t exported params (no signext i8)
 *   - static tables and buffers (avoid blowing 64 KiB wasm32 stack)
 *   - static byte loops instead of memcpy / memset / struct copies
 *   - strictly 32-bit integer arithmetic (no __multi3)
 *
 * Address byte order convention:
 *   - hbo* values are host byte order uint32_t: (a << 24) | (b << 16) | (c << 8) | d
 *   - nbo* values are network byte order uint32_t (byte-swapped from hbo on LE)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants from rasiphlp_.h, rasdhcp_.h, rassrvr_.h, raserror.h     */
/* ------------------------------------------------------------------------- */

#define RASIP_NO_ERROR                  0u
#define RASIP_ERROR_ACCESS_DENIED       5u
#define RASIP_ERROR_INVALID_PARAMETER   87u
#define RASIP_ERROR_NOT_FOUND           1168u
#define RASIP_ERROR_NO_IP_ADDRESSES     730u
#define RASIP_ERROR_IP_CONFIGURATION    732u
#define RASIP_ERROR_OUTOFMEMORY         14u
#define RASIP_ERROR_FAIL                0x80004005u

/* rasiphlp_.h */
#define HOST_MASK                       0xFFFFFFFFu
#define ALL_NETWORKS_ROUTE              0x00000000u
#define INVALID_INDEX                   0xFFFFFFFFu
#define INADDR_LOOPBACK_HBO             0x7F000001u
#define INADDR_NONE_HBO                 0xFFFFFFFFu
#define REGVAL_DISABLE_NETBT            2u

#define CLASSA_HBO_ADDR_MASK            0xFF000000u
#define CLASSB_HBO_ADDR_MASK            0xFFFF0000u
#define CLASSC_HBO_ADDR_MASK            0xFFFFFF00u

#define CLASSA_HBO_ADDR(a)              (((a) & 0x80000000u) == 0u)
#define CLASSB_HBO_ADDR(a)              (((a) & 0xC0000000u) == 0x80000000u)
#define CLASSC_HBO_ADDR(a)              (((a) & 0xE0000000u) == 0xC0000000u)
#define LOOPBACK_HBO_ADDR(a)            (((a) & 0xFF000000u) == 0x7F000000u)
#define INVALID_HBO_CLASS(a)            ((a) >= 0xE0000000u)

/* rasdhcp_.h */
#define RAS_PREPEND_LEN                 4u
#define RASDHCP_RETRY_TIME              120u  /* RETRY_TIME: 120 seconds */
#define AI_FLAG_RENEW                   0x00000001u
#define AI_FLAG_IN_USE                  0x00000002u

/* NT product types (ntddk.h) */
#define NT_PRODUCT_WINNT                0u    /* NtProductWinNt: 2 initial addrs */
#define NT_PRODUCT_SERVER               1u    /* LanManNt / Server: dwChunkSize */

/* rassrvr_.h */
#define SERVER_HPORT                    0xEE170466u
#define AINODE_FLAG_NOTIFY_DLL          0x00000001u
#define AINODE_FLAG_ACTIVATED           0x00000002u
#define AINODE_FLAG_EASYNET             0x00000004u

/* Port usage flag from rassrvr.c (DU_ROUTER) */
#define DU_ROUTER                       2u

/* Table capacities (static storage, no heap) */
#define MAX_ADDR_POOLS                  16u
#define MAX_STAT_NODES                  128u
#define MAX_DHCP_LEASES                 64u
#define MAX_AVAIL_INDEXES               64u
#define MAX_AINODES                     64u
#define MAX_ROUTES                      64u
#define MAX_PROXY_ARPS                  64u

#define DEFAULT_CHUNK_SIZE              10u

/* Stat selector IDs for rasiphlp_get_stat */
#define STAT_STAT_ACQUIRES              0u
#define STAT_STAT_RELEASES              1u
#define STAT_STAT_BAD_DISCARDED         2u
#define STAT_STAT_CHUNK_ALLOCS          3u
#define STAT_DHCP_ACQUIRES              4u
#define STAT_DHCP_RELEASES              5u
#define STAT_DHCP_RENEW_OK              6u
#define STAT_DHCP_RENEW_FAIL            7u
#define STAT_DHCP_EXPIRES               8u
#define STAT_SRVR_ACQUIRES              9u
#define STAT_SRVR_RELEASES              10u
#define STAT_SRVR_ACTIVATIONS           11u
#define STAT_SRVR_RESETS                12u
#define STAT_PROXY_ARP_ADDS             13u
#define STAT_PROXY_ARP_DELS             14u
#define STAT_ROUTE_ADDS                 15u
#define STAT_ROUTE_DELS                 16u
#define STAT_ROUTER_ENABLES             17u
#define STAT_EASYNET_TO_DHCP            18u
#define STAT_COUNT                      19u

/* IPINFO field selector IDs for rassrvr_get_ipinfo_field */
#define IPINFO_WINS1                    0u
#define IPINFO_WINS2                    1u
#define IPINFO_DNS1                     2u
#define IPINFO_DNS2                     3u
#define IPINFO_SERVER_IP                4u
#define IPINFO_SERVER_MASK              5u

/* ------------------------------------------------------------------------- */
/* Static helper routines (no libc memcpy/memset)                            */
/* ------------------------------------------------------------------------- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void zero_u32(uint32_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint32_t swap32(uint32_t v) {
    return ((v & 0x000000FFu) << 24) |
           ((v & 0x0000FF00u) << 8)  |
           ((v & 0x00FF0000u) >> 8)  |
           ((v & 0xFF000000u) >> 24);
}

static uint32_t htonl_u32(uint32_t hbo) {
    return swap32(hbo);
}

static uint32_t ntohl_u32(uint32_t nbo) {
    return swap32(nbo);
}

/* ------------------------------------------------------------------------- */
/* Data structures matching rasiphlp_.h / rasstat_.h / rasdhcp_.h / rassrvr_.h */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint32_t hbo_first;
    uint32_t hbo_last;
    uint32_t hbo_mask;
    uint32_t hbo_next;
    uint8_t  in_use;
    uint8_t  pad[3];
} addr_pool_entry_t;

typedef struct {
    uint32_t hbo_first;
    uint32_t hbo_last;
    uint32_t hbo_mask;
} addr_pool_snap_t;

typedef struct {
    uint32_t hPort;
    uint32_t hbo_ip;
    uint8_t  used;
    uint8_t  pad[3];
    uint32_t next; /* INVALID_INDEX for end of list */
} stat_node_t;

typedef struct {
    uint32_t hbo_ip;
    uint32_t hbo_mask;
    uint32_t hbo_dhcp_server;
    uint32_t lease_sec;
    uint32_t lease_obtained;
    uint32_t t1_time;
    uint32_t t2_time;
    uint32_t lease_expires;
    uint32_t retry_due;
    uint32_t flags;       /* AI_FLAG_RENEW | AI_FLAG_IN_USE */
    uint32_t hPort;
    uint32_t uid_words[4]; /* "RAS " + 8-byte MAC + 4-byte index */
    uint8_t  used;
    uint8_t  easynet;
    uint8_t  pad[2];
    uint32_t next;        /* INVALID_INDEX for end of list */
} dhcp_lease_t;

typedef struct {
    uint32_t hPort;
    uint32_t nbo_ip;
    uint32_t flags;       /* AINODE_FLAG_* */
    uint8_t  used;
    uint8_t  pad[3];
} ai_node_t;

typedef struct {
    uint32_t nbo_dest;
    uint32_t nbo_mask;
    uint32_t nbo_next_hop;
    uint8_t  host_route;
    uint8_t  used;
    uint8_t  pad[2];
} route_entry_t;

typedef struct {
    uint32_t nbo_ip;
    uint8_t  used;
    uint8_t  pad[3];
} proxy_arp_entry_t;

/* ------------------------------------------------------------------------- */
/* Static module state                                                       */
/* ------------------------------------------------------------------------- */

/* HelperRegVal from rasiphlp_.h */
static uint32_t g_suppress_wins = 0u;
static uint32_t g_suppress_dns = 0u;
static uint32_t g_chunk_size = DEFAULT_CHUNK_SIZE;
static uint32_t g_use_dhcp = 1u;
static uint32_t g_enable_route = 1u;
static uint32_t g_reg_wins1_nbo = 0u;
static uint32_t g_reg_wins2_nbo = 0u;
static uint32_t g_reg_dns1_nbo = 0u;
static uint32_t g_reg_dns2_nbo = 0u;

/* Preferred adapter info (GetPreferredAdapterInfo) */
static uint32_t g_pref_ip_nbo = 0u;
static uint32_t g_pref_dns1_nbo = 0u;
static uint32_t g_pref_dns2_nbo = 0u;
static uint32_t g_pref_wins1_nbo = 0u;
static uint32_t g_pref_wins2_nbo = 0u;
static uint8_t  g_pref_mac[8];

/* Static address pools (rasstat.c) */
static addr_pool_entry_t g_pools[MAX_ADDR_POOLS];
static uint32_t g_pool_count = 0u;
static uint32_t g_current_pool = 0u;
static addr_pool_snap_t g_pool_snap[MAX_ADDR_POOLS];
static uint32_t g_pool_snap_count = 0u;

static stat_node_t g_stat_nodes[MAX_STAT_NODES];
static uint32_t g_stat_free_head = INVALID_INDEX;
static uint32_t g_stat_alloc_head = INVALID_INDEX;

/* DHCP address state (rasdhcp_.h) */
static uint32_t g_nt_product_type = NT_PRODUCT_WINNT;
static dhcp_lease_t g_dhcp_leases[MAX_DHCP_LEASES];
static uint32_t g_dhcp_free_head = INVALID_INDEX;
static uint32_t g_dhcp_alloc_head = INVALID_INDEX;
static uint32_t g_avail_indexes[MAX_AVAIL_INDEXES];
static uint32_t g_avail_index_count = 0u;
static uint32_t g_using_easynet = 1u;
static uint32_t g_dhcp_num_alloced = 0u;
static uint32_t g_dhcp_num_req = 0u;
static uint32_t g_dhcp_next_index = 0u;
static uint32_t g_dhcp_clock_sec = 0u;
static uint32_t g_last_uid_words[4];

/* RAS server state (rassrvr_.h) */
static uint32_t g_srvr_running = 0u;
static uint32_t g_srvr_adapter_mapped = 0u;
static uint32_t g_srvr_ip_nbo = 0u;
static uint32_t g_srvr_mask_nbo = 0u;
static uint32_t g_router_enabled = 0u;
static ai_node_t g_ainodes[MAX_AINODES];

/* Cached IPINFO from RasSrvrQueryServerAddresses */
static uint32_t g_ipinfo[6];

/* Default interface state (helper.h) */
static uint32_t g_default_if_active = 0u;
static uint32_t g_default_if_local_nbo = 0u;
static uint32_t g_default_if_remote_nbo = 0u;
static uint32_t g_default_if_prioritize = 0u;

/* Proxy ARP and Route tracking tables */
static proxy_arp_entry_t g_proxy_arps[MAX_PROXY_ARPS];
static route_entry_t g_routes[MAX_ROUTES];

/* Last output values (pointer-free ABI) */
static uint32_t g_last_ip_nbo = 0u;
static uint32_t g_last_mask_nbo = 0u;
static uint32_t g_last_easynet = 0u;

/* Subsystem counters */
static uint32_t g_stats[STAT_COUNT];

/* ------------------------------------------------------------------------- */
/* Internal helpers                                                          */
/* ------------------------------------------------------------------------- */

static uint32_t count_stat_list(uint32_t head) {
    uint32_t count = 0u;
    uint32_t idx = head;
    while (idx != INVALID_INDEX && count < MAX_STAT_NODES) {
        count++;
        idx = g_stat_nodes[idx].next;
    }
    return count;
}

static uint32_t count_dhcp_list(uint32_t head) {
    uint32_t count = 0u;
    uint32_t idx = head;
    while (idx != INVALID_INDEX && count < MAX_DHCP_LEASES) {
        count++;
        idx = g_dhcp_leases[idx].next;
    }
    return count;
}

static void record_proxy_arp(uint32_t nbo_ip, uint32_t add) {
    uint32_t i;
    if (add != 0u) {
        for (i = 0u; i < MAX_PROXY_ARPS; i++) {
            if (g_proxy_arps[i].used != 0u && g_proxy_arps[i].nbo_ip == nbo_ip) {
                return;
            }
        }
        for (i = 0u; i < MAX_PROXY_ARPS; i++) {
            if (g_proxy_arps[i].used == 0u) {
                g_proxy_arps[i].used = 1u;
                g_proxy_arps[i].nbo_ip = nbo_ip;
                g_stats[STAT_PROXY_ARP_ADDS]++;
                return;
            }
        }
    } else {
        for (i = 0u; i < MAX_PROXY_ARPS; i++) {
            if (g_proxy_arps[i].used != 0u && g_proxy_arps[i].nbo_ip == nbo_ip) {
                g_proxy_arps[i].used = 0u;
                g_proxy_arps[i].nbo_ip = 0u;
                g_stats[STAT_PROXY_ARP_DELS]++;
                return;
            }
        }
    }
}

static void record_route(uint32_t nbo_dest, uint32_t nbo_mask, uint32_t nbo_hop, uint32_t host, uint32_t add) {
    uint32_t i;
    if (add != 0u) {
        for (i = 0u; i < MAX_ROUTES; i++) {
            if (g_routes[i].used != 0u &&
                g_routes[i].nbo_dest == nbo_dest &&
                g_routes[i].nbo_mask == nbo_mask) {
                g_routes[i].nbo_next_hop = nbo_hop;
                g_routes[i].host_route = (uint8_t)(host != 0u ? 1u : 0u);
                return;
            }
        }
        for (i = 0u; i < MAX_ROUTES; i++) {
            if (g_routes[i].used == 0u) {
                g_routes[i].used = 1u;
                g_routes[i].nbo_dest = nbo_dest;
                g_routes[i].nbo_mask = nbo_mask;
                g_routes[i].nbo_next_hop = nbo_hop;
                g_routes[i].host_route = (uint8_t)(host != 0u ? 1u : 0u);
                g_stats[STAT_ROUTE_ADDS]++;
                return;
            }
        }
    } else {
        for (i = 0u; i < MAX_ROUTES; i++) {
            if (g_routes[i].used != 0u &&
                g_routes[i].nbo_dest == nbo_dest &&
                g_routes[i].nbo_mask == nbo_mask) {
                g_routes[i].used = 0u;
                g_routes[i].nbo_dest = 0u;
                g_routes[i].nbo_mask = 0u;
                g_routes[i].nbo_next_hop = 0u;
                g_routes[i].host_route = 0u;
                g_stats[STAT_ROUTE_DELS]++;
                return;
            }
        }
    }
}

/* rasDhcpBuildClientUid: "RAS " (4 bytes) + 8-byte MAC + 4-byte index */
static void build_uid_words(uint32_t out_words[4], uint32_t index) {
    /* Little-endian packing of ASCII "RAS " */
    out_words[0] = ((uint32_t)'R') |
                   ((uint32_t)'A' << 8) |
                   ((uint32_t)'S' << 16) |
                   ((uint32_t)' ' << 24);
    out_words[1] = ((uint32_t)g_pref_mac[0]) |
                   ((uint32_t)g_pref_mac[1] << 8) |
                   ((uint32_t)g_pref_mac[2] << 16) |
                   ((uint32_t)g_pref_mac[3] << 24);
    out_words[2] = ((uint32_t)g_pref_mac[4]) |
                   ((uint32_t)g_pref_mac[5] << 8) |
                   ((uint32_t)g_pref_mac[6] << 16) |
                   ((uint32_t)g_pref_mac[7] << 24);
    out_words[3] = index;
}

static uint32_t pop_avail_index(uint32_t *out_index) {
    if (g_avail_index_count == 0u) {
        return 0u;
    }
    g_avail_index_count--;
    *out_index = g_avail_indexes[g_avail_index_count];
    return 1u;
}

static void push_avail_index(uint32_t index) {
    if (g_avail_index_count < MAX_AVAIL_INDEXES) {
        g_avail_indexes[g_avail_index_count] = index;
        g_avail_index_count++;
    }
}

static void dhcp_delete_lists(void) {
    uint32_t i;
    if (g_using_easynet != 0u) {
        for (i = 0u; i < MAX_DHCP_LEASES; i++) {
            if (g_dhcp_leases[i].used != 0u) {
                record_proxy_arp(htonl_u32(g_dhcp_leases[i].hbo_ip), 0u);
            }
        }
    }
    zero_bytes((uint8_t *)g_dhcp_leases, (uint32_t)sizeof(g_dhcp_leases));
    g_dhcp_free_head = INVALID_INDEX;
    g_dhcp_alloc_head = INVALID_INDEX;
    g_avail_index_count = 0u;
    zero_u32(g_avail_indexes, MAX_AVAIL_INDEXES);

    if (g_nt_product_type == NT_PRODUCT_WINNT) {
        g_dhcp_num_req = 2u;
    } else {
        g_dhcp_num_req = g_chunk_size;
    }
    g_dhcp_next_index = 0u;
    g_dhcp_num_alloced = 0u;
}

static uint32_t find_dhcp_slot_by_ip(uint32_t hbo_ip) {
    uint32_t i;
    for (i = 0u; i < MAX_DHCP_LEASES; i++) {
        if (g_dhcp_leases[i].used != 0u && g_dhcp_leases[i].hbo_ip == hbo_ip) {
            return i;
        }
    }
    return INVALID_INDEX;
}

static uint32_t find_free_ainode(void) {
    uint32_t i;
    for (i = 0u; i < MAX_AINODES; i++) {
        if (g_ainodes[i].used == 0u) {
            return i;
        }
    }
    return INVALID_INDEX;
}

static uint32_t find_ainode_by_ip(uint32_t nbo_ip) {
    uint32_t i;
    for (i = 0u; i < MAX_AINODES; i++) {
        if (g_ainodes[i].used != 0u && g_ainodes[i].nbo_ip == nbo_ip) {
            return i;
        }
    }
    return INVALID_INDEX;
}

static void stat_delete_lists(void) {
    zero_bytes((uint8_t *)g_stat_nodes, (uint32_t)sizeof(g_stat_nodes));
    g_stat_free_head = INVALID_INDEX;
    g_stat_alloc_head = INVALID_INDEX;
}

static void stat_allocate_chunk(void) {
    uint32_t to_get = g_chunk_size;
    uint32_t tail = g_stat_free_head;
    uint32_t guard = 0u;

    if (tail != INVALID_INDEX) {
        while (g_stat_nodes[tail].next != INVALID_INDEX && guard < MAX_STAT_NODES) {
            tail = g_stat_nodes[tail].next;
            guard++;
        }
    }

    while (to_get > 0u) {
        uint32_t hbo_ip;
        uint32_t slot = INVALID_INDEX;
        uint32_t i;

        if (g_current_pool >= g_pool_count || g_pools[g_current_pool].in_use == 0u) {
            return;
        }

        hbo_ip = g_pools[g_current_pool].hbo_next;

        /* Advance cursor before bad-address check (matches rasStatAllocateAddresses) */
        if (g_pools[g_current_pool].hbo_next == g_pools[g_current_pool].hbo_last) {
            g_current_pool++;
        } else {
            g_pools[g_current_pool].hbo_next++;
        }

        /* Inline rasStatBadAddress check */
        if (INVALID_HBO_CLASS(hbo_ip) || LOOPBACK_HBO_ADDR(hbo_ip) ||
            (hbo_ip & 0xFF000000u) == 0u) {
            g_stats[STAT_STAT_BAD_DISCARDED]++;
            continue;
        }
        {
            uint32_t mask = 0u;
            if (CLASSA_HBO_ADDR(hbo_ip)) {
                mask = CLASSA_HBO_ADDR_MASK;
            } else if (CLASSB_HBO_ADDR(hbo_ip)) {
                mask = CLASSB_HBO_ADDR_MASK;
            } else if (CLASSC_HBO_ADDR(hbo_ip)) {
                mask = CLASSC_HBO_ADDR_MASK;
            } else {
                g_stats[STAT_STAT_BAD_DISCARDED]++;
                continue;
            }
            if ((hbo_ip & mask) == hbo_ip || (hbo_ip | ~mask) == hbo_ip) {
                g_stats[STAT_STAT_BAD_DISCARDED]++;
                continue;
            }
        }

        for (i = 0u; i < MAX_STAT_NODES; i++) {
            if (g_stat_nodes[i].used == 0u) {
                slot = i;
                break;
            }
        }
        if (slot == INVALID_INDEX) {
            return;
        }

        g_stat_nodes[slot].used = 1u;
        g_stat_nodes[slot].hPort = 0u;
        g_stat_nodes[slot].hbo_ip = hbo_ip;
        g_stat_nodes[slot].next = INVALID_INDEX;

        if (tail == INVALID_INDEX) {
            g_stat_free_head = slot;
        } else {
            g_stat_nodes[tail].next = slot;
        }
        tail = slot;
        to_get--;
        g_stats[STAT_STAT_CHUNK_ALLOCS]++;
    }
}

/* ------------------------------------------------------------------------- */
/* Exported configuration & lifecycle functions                              */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
void rasiphlp_reset(void) {
    g_suppress_wins = 0u;
    g_suppress_dns = 0u;
    g_chunk_size = DEFAULT_CHUNK_SIZE;
    g_use_dhcp = 1u;
    g_enable_route = 1u;
    g_reg_wins1_nbo = 0u;
    g_reg_wins2_nbo = 0u;
    g_reg_dns1_nbo = 0u;
    g_reg_dns2_nbo = 0u;

    g_pref_ip_nbo = 0u;
    g_pref_dns1_nbo = 0u;
    g_pref_dns2_nbo = 0u;
    g_pref_wins1_nbo = 0u;
    g_pref_wins2_nbo = 0u;
    zero_bytes(g_pref_mac, 8u);

    zero_bytes((uint8_t *)g_pools, (uint32_t)sizeof(g_pools));
    g_pool_count = 0u;
    g_current_pool = 0u;
    zero_bytes((uint8_t *)g_pool_snap, (uint32_t)sizeof(g_pool_snap));
    g_pool_snap_count = 0u;
    stat_delete_lists();

    g_nt_product_type = NT_PRODUCT_WINNT;
    g_using_easynet = 1u;
    g_dhcp_clock_sec = 0u;
    zero_u32(g_last_uid_words, 4u);
    dhcp_delete_lists();

    g_srvr_running = 0u;
    g_srvr_adapter_mapped = 0u;
    g_srvr_ip_nbo = 0u;
    g_srvr_mask_nbo = 0u;
    g_router_enabled = 0u;
    zero_bytes((uint8_t *)g_ainodes, (uint32_t)sizeof(g_ainodes));
    zero_u32(g_ipinfo, 6u);

    g_default_if_active = 0u;
    g_default_if_local_nbo = 0u;
    g_default_if_remote_nbo = 0u;
    g_default_if_prioritize = 0u;

    zero_bytes((uint8_t *)g_proxy_arps, (uint32_t)sizeof(g_proxy_arps));
    zero_bytes((uint8_t *)g_routes, (uint32_t)sizeof(g_routes));

    g_last_ip_nbo = 0u;
    g_last_mask_nbo = 0u;
    g_last_easynet = 0u;
    zero_u32(g_stats, STAT_COUNT);
}

WASM_EXPORT
void rasiphlp_set_product_type(uint32_t product_type) {
    g_nt_product_type = (product_type == NT_PRODUCT_WINNT) ? NT_PRODUCT_WINNT : NT_PRODUCT_SERVER;
}

WASM_EXPORT
void rasiphlp_set_chunk_size(uint32_t chunk_size) {
    g_chunk_size = (chunk_size == 0u) ? 1u : chunk_size;
}

WASM_EXPORT
void rasiphlp_set_use_dhcp(uint32_t use_dhcp) {
    g_use_dhcp = (use_dhcp != 0u) ? 1u : 0u;
}

WASM_EXPORT
void rasiphlp_set_enable_route(uint32_t enable_route) {
    g_enable_route = (enable_route != 0u) ? 1u : 0u;
}

WASM_EXPORT
void rasiphlp_set_suppress_dns(uint32_t suppress) {
    g_suppress_dns = (suppress != 0u) ? 1u : 0u;
}

WASM_EXPORT
void rasiphlp_set_suppress_wins(uint32_t suppress) {
    g_suppress_wins = (suppress != 0u) ? 1u : 0u;
}

WASM_EXPORT
void rasiphlp_set_dns_override(uint32_t nbo_dns1, uint32_t nbo_dns2) {
    g_reg_dns1_nbo = nbo_dns1;
    g_reg_dns2_nbo = nbo_dns2;
}

WASM_EXPORT
void rasiphlp_set_wins_override(uint32_t nbo_wins1, uint32_t nbo_wins2) {
    g_reg_wins1_nbo = nbo_wins1;
    g_reg_wins2_nbo = nbo_wins2;
}

WASM_EXPORT
void rasiphlp_set_preferred_adapter(uint32_t nbo_ip,
                                    uint32_t nbo_dns1,
                                    uint32_t nbo_dns2,
                                    uint32_t nbo_wins1,
                                    uint32_t nbo_wins2,
                                    uint32_t mac_lo,
                                    uint32_t mac_hi) {
    g_pref_ip_nbo = nbo_ip;
    g_pref_dns1_nbo = nbo_dns1;
    g_pref_dns2_nbo = nbo_dns2;
    g_pref_wins1_nbo = nbo_wins1;
    g_pref_wins2_nbo = nbo_wins2;
    g_pref_mac[0] = (uint8_t)(mac_lo & 0xFFu);
    g_pref_mac[1] = (uint8_t)((mac_lo >> 8) & 0xFFu);
    g_pref_mac[2] = (uint8_t)((mac_lo >> 16) & 0xFFu);
    g_pref_mac[3] = (uint8_t)((mac_lo >> 24) & 0xFFu);
    g_pref_mac[4] = (uint8_t)(mac_hi & 0xFFu);
    g_pref_mac[5] = (uint8_t)((mac_hi >> 8) & 0xFFu);
    g_pref_mac[6] = (uint8_t)((mac_hi >> 16) & 0xFFu);
    g_pref_mac[7] = (uint8_t)((mac_hi >> 24) & 0xFFu);
}

WASM_EXPORT
void rasiphlp_set_server_adapter(uint32_t nbo_ip, uint32_t nbo_mask) {
    g_srvr_ip_nbo = nbo_ip;
    g_srvr_mask_nbo = nbo_mask;
}

WASM_EXPORT
void rasiphlp_set_adapter_mapped(uint32_t mapped) {
    g_srvr_adapter_mapped = (mapped != 0u) ? 1u : 0u;
}

/* ------------------------------------------------------------------------- */
/* Static address pool exports (rasstat.c)                                   */
/* ------------------------------------------------------------------------- */

/* rasStatBadAddress from rasstat.c */
WASM_EXPORT
uint32_t rasstat_bad_address(uint32_t hbo_ip) {
    uint32_t mask;
    if (INVALID_HBO_CLASS(hbo_ip) || LOOPBACK_HBO_ADDR(hbo_ip)) {
        return 1u;
    }
    if ((hbo_ip & 0xFF000000u) == 0u) {
        return 1u;
    }
    if (CLASSA_HBO_ADDR(hbo_ip)) {
        mask = CLASSA_HBO_ADDR_MASK;
    } else if (CLASSB_HBO_ADDR(hbo_ip)) {
        mask = CLASSB_HBO_ADDR_MASK;
    } else if (CLASSC_HBO_ADDR(hbo_ip)) {
        mask = CLASSC_HBO_ADDR_MASK;
    } else {
        return 1u;
    }
    if ((hbo_ip & mask) == hbo_ip) {
        return 1u;
    }
    if ((hbo_ip | ~mask) == hbo_ip) {
        return 1u;
    }
    return 0u;
}

/* rasStatMaskFromAddrPair from rasstat.c */
WASM_EXPORT
uint32_t rasstat_mask_from_addr_pair(uint32_t hbo_first, uint32_t hbo_last) {
    uint32_t same = ~(hbo_first ^ hbo_last);
    uint32_t mask = 0u;
    uint32_t temp = 0u;
    uint32_t bit;
    for (bit = 0u; bit < 32u; bit++) {
        temp >>= 1;
        temp |= 0x80000000u;
        if ((temp & same) != temp) {
            break;
        }
        mask = temp;
    }
    return mask;
}

WASM_EXPORT
uint32_t rasstat_add_pool(uint32_t hbo_first, uint32_t hbo_last) {
    uint32_t idx;
    if (hbo_last < hbo_first) {
        return RASIP_ERROR_INVALID_PARAMETER;
    }
    if (g_pool_count >= MAX_ADDR_POOLS) {
        return RASIP_ERROR_OUTOFMEMORY;
    }
    idx = g_pool_count;
    g_pools[idx].hbo_first = hbo_first;
    g_pools[idx].hbo_last = hbo_last;
    g_pools[idx].hbo_mask = rasstat_mask_from_addr_pair(hbo_first, hbo_last);
    g_pools[idx].hbo_next = hbo_first;
    g_pools[idx].in_use = 1u;
    g_pool_count++;
    return RASIP_NO_ERROR;
}

WASM_EXPORT
void rasstat_clear_pools(void) {
    zero_bytes((uint8_t *)g_pools, (uint32_t)sizeof(g_pools));
    g_pool_count = 0u;
    g_current_pool = 0u;
    stat_delete_lists();
}

WASM_EXPORT
uint32_t rasstat_pool_count(void) {
    return g_pool_count;
}

WASM_EXPORT
void rasstat_snapshot_pools(void) {
    uint32_t i;
    g_pool_snap_count = g_pool_count;
    for (i = 0u; i < g_pool_count; i++) {
        g_pool_snap[i].hbo_first = g_pools[i].hbo_first;
        g_pool_snap[i].hbo_last = g_pools[i].hbo_last;
        g_pool_snap[i].hbo_mask = g_pools[i].hbo_mask;
    }
}

/* RasStatAddrPoolsDiffer from rasstat.c */
WASM_EXPORT
uint32_t rasstat_pools_differ(void) {
    uint32_t i;
    if (g_pool_count != g_pool_snap_count) {
        return 1u;
    }
    for (i = 0u; i < g_pool_count; i++) {
        if (g_pools[i].hbo_first != g_pool_snap[i].hbo_first ||
            g_pools[i].hbo_last != g_pool_snap[i].hbo_last) {
            return 1u;
        }
    }
    return 0u;
}

/* RasStatInitialize from rasstat.c */
WASM_EXPORT
uint32_t rasstat_init(void) {
    stat_delete_lists();
    g_current_pool = 0u;
    return RASIP_NO_ERROR;
}

/* RasStatUninitialize from rasstat.c */
WASM_EXPORT
void rasstat_uninit(void) {
    uint32_t i;
    stat_delete_lists();
    g_current_pool = 0u;
    for (i = 0u; i < g_pool_count; i++) {
        g_pools[i].hbo_next = g_pools[i].hbo_first;
    }
}

/* RasStatSetRoutes from rasstat.c */
WASM_EXPORT
void rasstat_set_routes(uint32_t nbo_server_ip, uint32_t f_set) {
    uint32_t i;
    for (i = 0u; i < g_pool_count; i++) {
        uint32_t nbo_addr = htonl_u32(g_pools[i].hbo_first & g_pools[i].hbo_mask);
        uint32_t nbo_mask = htonl_u32(g_pools[i].hbo_mask);
        record_route(nbo_addr, nbo_mask, nbo_server_ip, 0u, f_set);
    }
}

/* RasStatAcquireAddress from rasstat.c */
WASM_EXPORT
uint32_t rasstat_acquire(uint32_t hPort) {
    uint32_t idx;
    if (g_stat_free_head == INVALID_INDEX) {
        stat_allocate_chunk();
        if (g_stat_free_head == INVALID_INDEX) {
            return RASIP_ERROR_NO_IP_ADDRESSES;
        }
    }
    idx = g_stat_free_head;
    g_stat_free_head = g_stat_nodes[idx].next;
    g_stat_nodes[idx].next = g_stat_alloc_head;
    g_stat_alloc_head = idx;
    g_stat_nodes[idx].hPort = hPort;

    g_last_ip_nbo = htonl_u32(g_stat_nodes[idx].hbo_ip);
    g_last_mask_nbo = htonl_u32(HOST_MASK);
    g_last_easynet = 0u;
    g_stats[STAT_STAT_ACQUIRES]++;
    return RASIP_NO_ERROR;
}

/* RasStatReleaseAddress from rasstat.c (round-robin tail insert) */
WASM_EXPORT
uint32_t rasstat_release(uint32_t nbo_ip) {
    uint32_t hbo_ip = ntohl_u32(nbo_ip);
    uint32_t prev = INVALID_INDEX;
    uint32_t cur = g_stat_alloc_head;
    uint32_t guard = 0u;

    while (cur != INVALID_INDEX && guard < MAX_STAT_NODES) {
        if (g_stat_nodes[cur].hbo_ip == hbo_ip) {
            /* Unlink from alloc pool */
            if (prev == INVALID_INDEX) {
                g_stat_alloc_head = g_stat_nodes[cur].next;
            } else {
                g_stat_nodes[prev].next = g_stat_nodes[cur].next;
            }
            /* Append to tail of free pool for round-robin reuse */
            g_stat_nodes[cur].next = INVALID_INDEX;
            g_stat_nodes[cur].hPort = 0u;
            if (g_stat_free_head == INVALID_INDEX) {
                g_stat_free_head = cur;
            } else {
                uint32_t tail = g_stat_free_head;
                uint32_t tguard = 0u;
                while (g_stat_nodes[tail].next != INVALID_INDEX && tguard < MAX_STAT_NODES) {
                    tail = g_stat_nodes[tail].next;
                    tguard++;
                }
                g_stat_nodes[tail].next = cur;
            }
            g_stats[STAT_STAT_RELEASES]++;
            return RASIP_NO_ERROR;
        }
        prev = cur;
        cur = g_stat_nodes[cur].next;
        guard++;
    }
    return RASIP_ERROR_NOT_FOUND;
}

WASM_EXPORT
uint32_t rasstat_free_count(void) {
    return count_stat_list(g_stat_free_head);
}

WASM_EXPORT
uint32_t rasstat_alloc_count(void) {
    return count_stat_list(g_stat_alloc_head);
}

/* ------------------------------------------------------------------------- */
/* DHCP lease & timer tracking exports (rasdhcp.c / timer.h)                 */
/* ------------------------------------------------------------------------- */

/* RasDhcpInitialize from rasdhcp.c */
WASM_EXPORT
uint32_t rasdhcp_init(void) {
    dhcp_delete_lists();
    g_using_easynet = 1u;
    return RASIP_NO_ERROR;
}

/* RasDhcpUninitialize from rasdhcp.c */
WASM_EXPORT
void rasdhcp_uninit(void) {
    dhcp_delete_lists();
    g_using_easynet = 1u;
}

/* rasDhcpInitializeAddrInfo UID generation: returns allocated index */
WASM_EXPORT
uint32_t rasdhcp_build_client_uid(uint32_t f_easynet) {
    uint32_t index = 0u;
    if (f_easynet == 0u) {
        if (!pop_avail_index(&index)) {
            index = g_dhcp_next_index++;
        }
    }
    build_uid_words(g_last_uid_words, index);
    return index;
}

WASM_EXPORT
uint32_t rasdhcp_get_last_uid_word(uint32_t word_idx) {
    if (word_idx >= 4u) {
        return 0u;
    }
    return g_last_uid_words[word_idx];
}

/*
 * Simulate completion of rasDhcpAllocateAddress() with lease parameters.
 * hbo_dhcp_server == 0xFFFFFFFF indicates an EasyNet (autonet) lease.
 * Returns slot index on success, or INVALID_INDEX on failure/rejection.
 */
WASM_EXPORT
uint32_t rasdhcp_add_lease(uint32_t hbo_ip,
                           uint32_t hbo_mask,
                           uint32_t hbo_dhcp_server,
                           uint32_t lease_sec,
                           uint32_t t1_sec,
                           uint32_t t2_sec) {
    uint32_t f_easynet = (hbo_dhcp_server == 0xFFFFFFFFu) ? 1u : 0u;
    uint32_t index = 0u;
    uint32_t slot = INVALID_INDEX;
    uint32_t i;

    if (f_easynet != 0u) {
        if (g_using_easynet == 0u) {
            return INVALID_INDEX;
        }
        record_proxy_arp(htonl_u32(hbo_ip), 1u);
    } else {
        if (g_using_easynet != 0u) {
            /* Match rasdhcp.c: first real DHCP lease uses index 0 (assigned before
             * PDhcpLeaseIpAddress), and the transition sets RasDhcpNextIndex = 1. */
            dhcp_delete_lists();
            g_dhcp_next_index = 1u;
            g_using_easynet = 0u;
            g_stats[STAT_EASYNET_TO_DHCP]++;
            index = 0u;
        } else if (!pop_avail_index(&index)) {
            index = g_dhcp_next_index++;
        }
    }

    for (i = 0u; i < MAX_DHCP_LEASES; i++) {
        if (g_dhcp_leases[i].used == 0u) {
            slot = i;
            break;
        }
    }
    if (slot == INVALID_INDEX) {
        if (f_easynet == 0u) {
            push_avail_index(index);
        }
        return INVALID_INDEX;
    }

    g_dhcp_leases[slot].used = 1u;
    g_dhcp_leases[slot].easynet = (uint8_t)f_easynet;
    g_dhcp_leases[slot].hbo_ip = hbo_ip;
    g_dhcp_leases[slot].hbo_mask = hbo_mask;
    g_dhcp_leases[slot].hbo_dhcp_server = hbo_dhcp_server;
    g_dhcp_leases[slot].lease_sec = lease_sec;
    g_dhcp_leases[slot].lease_obtained = g_dhcp_clock_sec;
    g_dhcp_leases[slot].t1_time = g_dhcp_clock_sec + t1_sec;
    g_dhcp_leases[slot].t2_time = g_dhcp_clock_sec + t2_sec;
    g_dhcp_leases[slot].lease_expires = g_dhcp_clock_sec + lease_sec;
    g_dhcp_leases[slot].retry_due = 0u;
    g_dhcp_leases[slot].flags = 0u;
    g_dhcp_leases[slot].hPort = 0u;
    build_uid_words(g_dhcp_leases[slot].uid_words, index);
    build_uid_words(g_last_uid_words, index);

    g_dhcp_leases[slot].next = g_dhcp_free_head;
    g_dhcp_free_head = slot;

    if (g_dhcp_num_req > 0u) {
        g_dhcp_num_req--;
    }
    g_dhcp_num_alloced++;
    return slot;
}

/* RasDhcpAcquireAddress from rasdhcp.c */
WASM_EXPORT
uint32_t rasdhcp_acquire(uint32_t hPort) {
    uint32_t slot;
    if (g_dhcp_free_head == INVALID_INDEX) {
        return RASIP_ERROR_NOT_FOUND;
    }
    slot = g_dhcp_free_head;
    g_dhcp_free_head = g_dhcp_leases[slot].next;
    g_dhcp_leases[slot].next = g_dhcp_alloc_head;
    g_dhcp_alloc_head = slot;

    g_dhcp_leases[slot].hPort = hPort;
    g_dhcp_leases[slot].flags |= AI_FLAG_IN_USE;

    g_last_ip_nbo = htonl_u32(g_dhcp_leases[slot].hbo_ip);
    g_last_mask_nbo = htonl_u32(g_dhcp_leases[slot].hbo_mask);
    g_last_easynet = g_using_easynet;

    if (g_dhcp_free_head == INVALID_INDEX && g_dhcp_num_req == 0u) {
        if (g_nt_product_type == NT_PRODUCT_WINNT) {
            g_dhcp_num_req += 1u;
        } else {
            g_dhcp_num_req += g_chunk_size;
        }
    }

    g_stats[STAT_DHCP_ACQUIRES]++;
    return RASIP_NO_ERROR;
}

/* RasDhcpReleaseAddress from rasdhcp.c (round-robin tail insert) */
WASM_EXPORT
uint32_t rasdhcp_release(uint32_t nbo_ip) {
    uint32_t hbo_ip = ntohl_u32(nbo_ip);
    uint32_t prev = INVALID_INDEX;
    uint32_t cur = g_dhcp_alloc_head;
    uint32_t guard = 0u;

    while (cur != INVALID_INDEX && guard < MAX_DHCP_LEASES) {
        if (g_dhcp_leases[cur].hbo_ip == hbo_ip) {
            if (prev == INVALID_INDEX) {
                g_dhcp_alloc_head = g_dhcp_leases[cur].next;
            } else {
                g_dhcp_leases[prev].next = g_dhcp_leases[cur].next;
            }
            g_dhcp_leases[cur].next = INVALID_INDEX;
            g_dhcp_leases[cur].flags &= ~AI_FLAG_IN_USE;
            g_dhcp_leases[cur].hPort = 0u;

            if (g_dhcp_free_head == INVALID_INDEX) {
                g_dhcp_free_head = cur;
            } else {
                uint32_t tail = g_dhcp_free_head;
                uint32_t tguard = 0u;
                while (g_dhcp_leases[tail].next != INVALID_INDEX && tguard < MAX_DHCP_LEASES) {
                    tail = g_dhcp_leases[tail].next;
                    tguard++;
                }
                g_dhcp_leases[tail].next = cur;
            }
            g_stats[STAT_DHCP_RELEASES]++;
            return RASIP_NO_ERROR;
        }
        prev = cur;
        cur = g_dhcp_leases[cur].next;
        guard++;
    }
    return RASIP_ERROR_NOT_FOUND;
}

/* rasDhcpNeedToRenewLease from rasdhcp.c */
WASM_EXPORT
uint32_t rasdhcp_need_to_renew(uint32_t slot) {
    if (slot >= MAX_DHCP_LEASES || g_dhcp_leases[slot].used == 0u) {
        return 0u;
    }
    if ((g_dhcp_leases[slot].flags & AI_FLAG_IN_USE) != 0u) {
        return 1u;
    }
    if (count_dhcp_list(g_dhcp_free_head) > g_chunk_size) {
        return 0u;
    }
    return 1u;
}

/*
 * Advance DHCP timer clock by delta_sec. Marks non-EasyNet leases reaching T1
 * (or retry_due) with AI_FLAG_RENEW. Returns the count of leases needing renewal.
 */
WASM_EXPORT
uint32_t rasdhcp_tick(uint32_t delta_sec) {
    uint32_t i;
    uint32_t due_count = 0u;

    g_dhcp_clock_sec += delta_sec;
    for (i = 0u; i < MAX_DHCP_LEASES; i++) {
        if (g_dhcp_leases[i].used == 0u || g_dhcp_leases[i].easynet != 0u) {
            continue;
        }
        if (g_dhcp_leases[i].retry_due != 0u && g_dhcp_clock_sec >= g_dhcp_leases[i].retry_due) {
            g_dhcp_leases[i].flags |= AI_FLAG_RENEW;
            due_count++;
        } else if (g_dhcp_clock_sec >= g_dhcp_leases[i].t1_time) {
            g_dhcp_leases[i].flags |= AI_FLAG_RENEW;
            due_count++;
        }
    }
    return due_count;
}

/*
 * Complete a renewal attempt (rasDhcpRenewLease outcome).
 * status == 0: renewed, clears AI_FLAG_RENEW and updates T1/T2/LeaseExpires.
 * status == 5 (ERROR_ACCESS_DENIED) or clock > T2: expires lease & recycles index.
 * Other status: schedules retry at clock + RETRY_TIME (120s).
 */
WASM_EXPORT
uint32_t rasdhcp_renew_complete(uint32_t slot,
                                uint32_t status,
                                uint32_t new_lease_sec,
                                uint32_t new_t1_sec,
                                uint32_t new_t2_sec) {
    uint32_t *head;
    uint32_t prev = INVALID_INDEX;
    uint32_t cur;
    uint32_t guard = 0u;

    if (slot >= MAX_DHCP_LEASES || g_dhcp_leases[slot].used == 0u) {
        return RASIP_ERROR_NOT_FOUND;
    }

    if (status == RASIP_NO_ERROR) {
        g_dhcp_leases[slot].flags &= ~AI_FLAG_RENEW;
        g_dhcp_leases[slot].lease_sec = new_lease_sec;
        g_dhcp_leases[slot].lease_obtained = g_dhcp_clock_sec;
        g_dhcp_leases[slot].t1_time = g_dhcp_clock_sec + new_t1_sec;
        g_dhcp_leases[slot].t2_time = g_dhcp_clock_sec + new_t2_sec;
        g_dhcp_leases[slot].lease_expires = g_dhcp_clock_sec + new_lease_sec;
        g_dhcp_leases[slot].retry_due = 0u;
        g_stats[STAT_DHCP_RENEW_OK]++;
        return RASIP_NO_ERROR;
    }

    if (status == RASIP_ERROR_ACCESS_DENIED || g_dhcp_clock_sec > g_dhcp_leases[slot].t2_time) {
        if (rasdhcp_need_to_renew(slot) != 0u) {
            g_dhcp_num_req++;
        }
        if (g_dhcp_num_alloced > 0u) {
            g_dhcp_num_alloced--;
        }
        push_avail_index(g_dhcp_leases[slot].uid_words[3]);

        head = ((g_dhcp_leases[slot].flags & AI_FLAG_IN_USE) != 0u)
               ? &g_dhcp_alloc_head
               : &g_dhcp_free_head;
        cur = *head;
        while (cur != INVALID_INDEX && guard < MAX_DHCP_LEASES) {
            if (cur == slot) {
                if (prev == INVALID_INDEX) {
                    *head = g_dhcp_leases[cur].next;
                } else {
                    g_dhcp_leases[prev].next = g_dhcp_leases[cur].next;
                }
                break;
            }
            prev = cur;
            cur = g_dhcp_leases[cur].next;
            guard++;
        }

        g_last_ip_nbo = htonl_u32(g_dhcp_leases[slot].hbo_ip);
        g_dhcp_leases[slot].used = 0u;
        g_dhcp_leases[slot].next = INVALID_INDEX;
        g_stats[STAT_DHCP_EXPIRES]++;
        return RASIP_ERROR_ACCESS_DENIED;
    }

    g_dhcp_leases[slot].retry_due = g_dhcp_clock_sec + RASDHCP_RETRY_TIME;
    g_stats[STAT_DHCP_RENEW_FAIL]++;
    return status;
}

WASM_EXPORT
uint32_t rasdhcp_get_lease_ip(uint32_t slot) {
    if (slot >= MAX_DHCP_LEASES || g_dhcp_leases[slot].used == 0u) {
        return 0u;
    }
    return g_dhcp_leases[slot].hbo_ip;
}

WASM_EXPORT
uint32_t rasdhcp_get_lease_mask(uint32_t slot) {
    if (slot >= MAX_DHCP_LEASES || g_dhcp_leases[slot].used == 0u) {
        return 0u;
    }
    return g_dhcp_leases[slot].hbo_mask;
}

WASM_EXPORT
uint32_t rasdhcp_get_lease_flags(uint32_t slot) {
    if (slot >= MAX_DHCP_LEASES || g_dhcp_leases[slot].used == 0u) {
        return 0u;
    }
    return g_dhcp_leases[slot].flags;
}

WASM_EXPORT
uint32_t rasdhcp_get_lease_t1(uint32_t slot) {
    if (slot >= MAX_DHCP_LEASES || g_dhcp_leases[slot].used == 0u) {
        return 0u;
    }
    return g_dhcp_leases[slot].t1_time;
}

WASM_EXPORT
uint32_t rasdhcp_get_lease_t2(uint32_t slot) {
    if (slot >= MAX_DHCP_LEASES || g_dhcp_leases[slot].used == 0u) {
        return 0u;
    }
    return g_dhcp_leases[slot].t2_time;
}

WASM_EXPORT
uint32_t rasdhcp_get_lease_expires(uint32_t slot) {
    if (slot >= MAX_DHCP_LEASES || g_dhcp_leases[slot].used == 0u) {
        return 0u;
    }
    return g_dhcp_leases[slot].lease_expires;
}

WASM_EXPORT
uint32_t rasdhcp_get_lease_index(uint32_t slot) {
    if (slot >= MAX_DHCP_LEASES || g_dhcp_leases[slot].used == 0u) {
        return INVALID_INDEX;
    }
    return g_dhcp_leases[slot].uid_words[3];
}

WASM_EXPORT
uint32_t rasdhcp_get_retry_due(uint32_t slot) {
    if (slot >= MAX_DHCP_LEASES || g_dhcp_leases[slot].used == 0u) {
        return 0u;
    }
    return g_dhcp_leases[slot].retry_due;
}

WASM_EXPORT
uint32_t rasdhcp_free_count(void) {
    return count_dhcp_list(g_dhcp_free_head);
}

WASM_EXPORT
uint32_t rasdhcp_alloc_count(void) {
    return count_dhcp_list(g_dhcp_alloc_head);
}

WASM_EXPORT
uint32_t rasdhcp_num_req_addrs(void) {
    return g_dhcp_num_req;
}

WASM_EXPORT
uint32_t rasdhcp_avail_index_count(void) {
    return g_avail_index_count;
}

WASM_EXPORT
uint32_t rasdhcp_using_easynet(void) {
    return g_using_easynet;
}

WASM_EXPORT
uint32_t rasdhcp_clock_sec(void) {
    return g_dhcp_clock_sec;
}

/* ------------------------------------------------------------------------- */
/* RAS Server controller exports (rassrvr.c / rassrvr.h)                     */
/* ------------------------------------------------------------------------- */

/* RasSrvrStart from rassrvr.c */
WASM_EXPORT
uint32_t rassrvr_start(void) {
    uint32_t err;
    if (g_use_dhcp != 0u) {
        err = rasdhcp_init();
    } else {
        err = rasstat_init();
    }
    if (err == RASIP_NO_ERROR) {
        g_srvr_running = 1u;
    }
    return err;
}

/* RasSrvrInitialize from rassrvr.c */
WASM_EXPORT
uint32_t rassrvr_init(void) {
    if (g_srvr_running != 0u) {
        return RASIP_NO_ERROR;
    }
    return rassrvr_start();
}

/* RasSrvrStop from rassrvr.c */
WASM_EXPORT
void rassrvr_stop(void) {
    g_srvr_running = 0u;
    rasdhcp_uninit();
    rasstat_uninit();
    zero_bytes((uint8_t *)g_ainodes, (uint32_t)sizeof(g_ainodes));
}

/* RasSrvrAcquireAddress from rassrvr.c */
WASM_EXPORT
uint32_t rassrvr_acquire(uint32_t hPort) {
    uint32_t err;
    uint32_t slot;

    if (g_use_dhcp != 0u) {
        err = rasdhcp_acquire(hPort);
    } else {
        err = rasstat_acquire(hPort);
    }
    if (err != RASIP_NO_ERROR) {
        return err;
    }

    slot = find_free_ainode();
    if (slot == INVALID_INDEX) {
        if (g_use_dhcp != 0u) {
            rasdhcp_release(g_last_ip_nbo);
        } else {
            rasstat_release(g_last_ip_nbo);
        }
        return RASIP_ERROR_OUTOFMEMORY;
    }

    g_ainodes[slot].used = 1u;
    g_ainodes[slot].hPort = hPort;
    g_ainodes[slot].nbo_ip = g_last_ip_nbo;
    g_ainodes[slot].flags = (g_last_easynet != 0u) ? AINODE_FLAG_EASYNET : 0u;
    g_stats[STAT_SRVR_ACQUIRES]++;
    return RASIP_NO_ERROR;
}

/* RasSrvrActivateIp from rassrvr.c */
WASM_EXPORT
uint32_t rassrvr_activate_ip(uint32_t nbo_ip, uint32_t dw_usage) {
    uint32_t slot = find_ainode_by_ip(nbo_ip);
    if (slot == INVALID_INDEX) {
        return RASIP_ERROR_IP_CONFIGURATION;
    }
    g_ainodes[slot].flags |= AINODE_FLAG_ACTIVATED;
    record_proxy_arp(nbo_ip, 1u);
    if (dw_usage != DU_ROUTER && g_srvr_ip_nbo != 0u) {
        record_route(nbo_ip, HOST_MASK, g_srvr_ip_nbo, 1u, 1u);
    }
    g_stats[STAT_SRVR_ACTIVATIONS]++;
    return RASIP_NO_ERROR;
}

/* RasSrvrReleaseAddress from rassrvr.c */
WASM_EXPORT
uint32_t rassrvr_release(uint32_t nbo_ip) {
    uint32_t slot = find_ainode_by_ip(nbo_ip);
    if (slot == INVALID_INDEX) {
        return RASIP_ERROR_NOT_FOUND;
    }

    if (g_use_dhcp != 0u) {
        rasdhcp_release(nbo_ip);
    } else {
        rasstat_release(nbo_ip);
    }

    if ((g_ainodes[slot].flags & AINODE_FLAG_ACTIVATED) != 0u) {
        if ((g_ainodes[slot].flags & AINODE_FLAG_EASYNET) == 0u) {
            record_proxy_arp(nbo_ip, 0u);
        }
        if (g_srvr_ip_nbo != 0u) {
            record_route(nbo_ip, HOST_MASK, g_srvr_ip_nbo, 1u, 0u);
        }
    }

    g_ainodes[slot].used = 0u;
    g_ainodes[slot].hPort = 0u;
    g_ainodes[slot].nbo_ip = 0u;
    g_ainodes[slot].flags = 0u;
    g_stats[STAT_SRVR_RELEASES]++;
    return RASIP_NO_ERROR;
}

/* RasSrvrQueryServerAddresses from rassrvr.c */
WASM_EXPORT
uint32_t rassrvr_query_server_addresses(void) {
    uint32_t wins1 = g_pref_wins1_nbo;
    uint32_t wins2 = g_pref_wins2_nbo;
    uint32_t dns1 = g_pref_dns1_nbo;
    uint32_t dns2 = g_pref_dns2_nbo;

    if (g_suppress_wins != 0u) {
        wins1 = 0u;
        wins2 = 0u;
    } else if (g_reg_wins1_nbo != 0u) {
        wins1 = g_reg_wins1_nbo;
        wins2 = g_reg_wins2_nbo;
    }

    if (g_suppress_dns != 0u) {
        dns1 = 0u;
        dns2 = 0u;
    } else if (g_reg_dns1_nbo != 0u) {
        dns1 = g_reg_dns1_nbo;
        dns2 = g_reg_dns2_nbo;
    }

    g_ipinfo[IPINFO_WINS1] = wins1;
    g_ipinfo[IPINFO_WINS2] = wins2;
    g_ipinfo[IPINFO_DNS1] = dns1;
    g_ipinfo[IPINFO_DNS2] = dns2;
    g_ipinfo[IPINFO_SERVER_IP] = g_srvr_ip_nbo;
    g_ipinfo[IPINFO_SERVER_MASK] = g_srvr_mask_nbo;
    return RASIP_NO_ERROR;
}

WASM_EXPORT
uint32_t rassrvr_get_ipinfo_field(uint32_t field_id) {
    if (field_id >= 6u) {
        return 0u;
    }
    return g_ipinfo[field_id];
}

/* RasSrvrDhcpCallback from rassrvr.c */
WASM_EXPORT
uint32_t rassrvr_dhcp_callback(uint32_t nbo_ip) {
    uint32_t i;
    if (nbo_ip == 0u && g_srvr_ip_nbo == 0u) {
        return RASIP_NO_ERROR;
    }
    if (nbo_ip == 0u || nbo_ip == g_srvr_ip_nbo) {
        for (i = 0u; i < MAX_AINODES; i++) {
            if (g_ainodes[i].used != 0u) {
                rassrvr_release(g_ainodes[i].nbo_ip);
            }
        }
        record_proxy_arp(g_srvr_ip_nbo, 0u);
        g_srvr_ip_nbo = 0u;
        g_srvr_mask_nbo = 0u;
        g_stats[STAT_SRVR_RESETS]++;
        return RASIP_NO_ERROR;
    }
    return rassrvr_release(nbo_ip);
}

/* RasSrvrEnableRouter from rassrvr.c */
WASM_EXPORT
void rassrvr_enable_router(uint32_t f_enable) {
    g_router_enabled = (f_enable != 0u) ? 1u : 0u;
    if (f_enable != 0u) {
        g_stats[STAT_ROUTER_ENABLES]++;
    }
}

/* RasSrvrAdapterUnmapped from rassrvr.c */
WASM_EXPORT
void rassrvr_adapter_unmapped(void) {
    g_srvr_adapter_mapped = 0u;
}

WASM_EXPORT
uint32_t rassrvr_get_acquired_flags(uint32_t nbo_ip) {
    uint32_t slot = find_ainode_by_ip(nbo_ip);
    if (slot == INVALID_INDEX) {
        return 0u;
    }
    return g_ainodes[slot].flags;
}

WASM_EXPORT
uint32_t rassrvr_get_acquired_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < MAX_AINODES; i++) {
        if (g_ainodes[i].used != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
uint32_t rassrvr_is_running(void) {
    return g_srvr_running;
}

WASM_EXPORT
uint32_t rassrvr_is_adapter_mapped(void) {
    return g_srvr_adapter_mapped;
}

/* ------------------------------------------------------------------------- */
/* Helper & diagnostics exports (helper.h)                                   */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t rasiphlp_set_default_if(uint32_t nbo_local, uint32_t nbo_remote, uint32_t f_prioritize) {
    g_default_if_active = 1u;
    g_default_if_local_nbo = nbo_local;
    g_default_if_remote_nbo = nbo_remote;
    g_default_if_prioritize = (f_prioritize != 0u) ? 1u : 0u;
    return RASIP_NO_ERROR;
}

WASM_EXPORT
uint32_t rasiphlp_reset_default_if(void) {
    g_default_if_active = 0u;
    g_default_if_local_nbo = 0u;
    g_default_if_remote_nbo = 0u;
    g_default_if_prioritize = 0u;
    return RASIP_NO_ERROR;
}

WASM_EXPORT
uint32_t rasiphlp_get_default_if_active(void) {
    return g_default_if_active;
}

WASM_EXPORT
uint32_t rasiphlp_get_last_ip(void) {
    return g_last_ip_nbo;
}

WASM_EXPORT
uint32_t rasiphlp_get_last_mask(void) {
    return g_last_mask_nbo;
}

WASM_EXPORT
uint32_t rasiphlp_get_last_easynet(void) {
    return g_last_easynet;
}

WASM_EXPORT
uint32_t rasiphlp_get_stat(uint32_t stat_id) {
    if (stat_id >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}

WASM_EXPORT
uint32_t rasiphlp_find_dhcp_slot(uint32_t hbo_ip) {
    return find_dhcp_slot_by_ip(hbo_ip);
}

WASM_EXPORT
uint32_t rasiphlp_proxy_arp_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < MAX_PROXY_ARPS; i++) {
        if (g_proxy_arps[i].used != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
uint32_t rasiphlp_route_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < MAX_ROUTES; i++) {
        if (g_routes[i].used != 0u) {
            count++;
        }
    }
    return count;
}
