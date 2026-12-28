/*
 * NT 5.1 DHCP Server core helpers ported to standalone freestanding C -> WASM.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/dhcp/server/server/dhcpdef.h  - address states, DynDNS bits, audit IDs, timeouts, stats
 *   net/dhcp/server/server/dhcpacc.h  - access masks (DHCP_VIEW_ACCESS, DHCP_ADMIN_ACCESS, DHCP_ALL_ACCESS)
 *   net/dhcp/server/server/access.c   - DhcpCreateSecurityObjects DACL order, DhcpApiAccessCheck
 *   net/dhcp/server/server/bootphlp.c - DhcpParseBootFileString, ScanBootFileTable
 *   net/dhcp/server/server/convguid.h - ConvertGuidToIfNameString, ConvertGuidFromIfNameString
 *   net/dhcp/server/server/convguid.c - GUID formatting/parsing rules
 *   net/dhcp/server/server/cltapi.c   - DhcpCreateClientEntry (bug #65666), DhcpIsClientValid
 *   net/dhcp/inc/dhcp.h               - CLASSD_HOST_ADDR, OPTION_*, BOOT_FILE_SIZE, magic cookie
 */

#include <stdint.h>

/* dhcpdef.h: server version */
#define DHCP_SERVER_MAJOR_VERSION_NUMBER 5u
#define DHCP_SERVER_MINOR_VERSION_NUMBER 6u

/* dhcp.h: address classification */
#define CLASSD_HOST_ADDR(a) (((a) & 0xF0000000u) == 0xE0000000u)
#define CLASSE_HOST_ADDR(a) (((a) & 0xF0000000u) == 0xF0000000u)

/* dhcp.h: BOOTP/DHCP field sizes and magic cookie */
#define BOOT_FILE_SIZE   128u
#define BOOT_SERVER_SIZE 64u
#define DHCP_MAGIC_B0    99u
#define DHCP_MAGIC_B1    130u
#define DHCP_MAGIC_B2    83u
#define DHCP_MAGIC_B3    99u

/* dhcp.h: DHCP message types */
#define DHCP_DISCOVER_MESSAGE 1u
#define DHCP_OFFER_MESSAGE    2u
#define DHCP_REQUEST_MESSAGE  3u
#define DHCP_DECLINE_MESSAGE  4u
#define DHCP_ACK_MESSAGE      5u
#define DHCP_NACK_MESSAGE     6u
#define DHCP_RELEASE_MESSAGE  7u
#define DHCP_INFORM_MESSAGE   8u

/* dhcp.h: DHCP option codes */
#define OPTION_PAD                 0u
#define OPTION_SUBNET_MASK         1u
#define OPTION_ROUTER_ADDRESS      3u
#define OPTION_DOMAIN_NAME_SERVERS 6u
#define OPTION_REQUESTED_ADDRESS   50u
#define OPTION_LEASE_TIME          51u
#define OPTION_MESSAGE_TYPE        53u
#define OPTION_SERVER_IDENTIFIER   54u
#define OPTION_RENEWAL_TIME        58u
#define OPTION_REBIND_TIME         59u
#define OPTION_TFTP_SERVER_NAME    66u
#define OPTION_BOOTFILE_NAME       67u
#define OPTION_END                 255u

/* dhcpdef.h: IP address states */
#define ADDRESS_STATE_OFFERED  0u
#define ADDRESS_STATE_ACTIVE   1u
#define ADDRESS_STATE_DECLINED 2u
#define ADDRESS_STATE_DOOM     3u

/* dhcpdef.h: DynDns address state bits */
#define ADDRESS_BIT_MASK_IGN     0xF0u
#define ADDRESS_BIT_DELETED      0x80u
#define ADDRESS_BIT_UNREGISTERED 0x40u
#define ADDRESS_BIT_BOTH_REC     0x20u
#define ADDRESS_BIT_CLEANUP      0x10u

/* dhcpdef.h: option hierarchy levels */
#define DHCP_OPTION_LEVEL_GLOBAL      1u
#define DHCP_OPTION_LEVEL_SCOPE       2u
#define DHCP_OPTION_LEVEL_RESERVATION 3u

/* dhcpdef.h: audit log event IDs */
#define DHCP_IP_LOG_START            0u
#define DHCP_IP_LOG_STOP             1u
#define DHCP_IP_LOG_DISK_SPACE_LOW   2u
#define DHCP_IP_LOG_ASSIGN           10u
#define DHCP_IP_LOG_RENEW            11u
#define DHCP_IP_LOG_RELEASE          12u
#define DHCP_IP_LOG_CONFLICT         13u
#define DHCP_IP_LOG_RANGE_FULL       14u
#define DHCP_IP_LOG_NACK             15u
#define DHCP_IP_LOG_DELETED          16u
#define DHCP_IP_LOG_EXPIRED          17u
#define DHCP_IP_LOG_BOOTP            20u
#define DHCP_IP_LOG_DYNBOOTP         21u
#define DHCP_IP_BOOTP_LOG_RANGE_FULL 22u
#define DHCP_IP_BOOTP_LOG_DELETED    23u
#define DHCP_IP_LOG_ROGUE_BASE       50u
#define DHCP_AUDIT_MAX_ID            64u

/* dhcpdef.h: timing and alert constants (retail build) */
#define DHCP_MINIMUM_LEASE_DURATION  3600u
#define DHCP_LEASE_EXTENSION         14400u
#define CLOCK_SKEW_ALLOWANCE         1800u
#define DHCP_DEFAULT_ALERT_COUNT     80u
#define DHCP_DEFAULT_ALERT_PERCENT   80u
#define MAX_DETECT_CONFLICT_RETRIES  5u
#define INFINIT_LEASE                0xFFFFFFFFu

/* dhcpacc.h: simplified object access mask bits */
#define DHCP_VIEW_ACCESS  0x00120089u
#define DHCP_ADMIN_ACCESS 0x00120116u
#define DHCP_ALL_ACCESS   0x001F01FFu
#define GENERIC_ALL_MASK  0x10000000u

/* Win32 status codes returned by helpers */
#define ERROR_SUCCESS           0u
#define ERROR_ACCESS_DENIED     5u
#define ERROR_INVALID_PARAMETER 87u

/* Static table capacities (kept in BSS, never on 64 KiB wasm stack) */
#define MAX_EXCLUSIONS   16u
#define MAX_LEASES       64u
#define OPTION_BUF_CAP   512u
#define BOOTFILE_IN_CAP  256u
#define GUID_BIN_SIZE    16u
#define IFNAME_STR_LEN   38u /* "{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}" */
#define IFNAME_BUF_CAP   64u

/* Stat selector IDs */
#define STAT_DISCOVERS   0u
#define STAT_OFFERS      1u
#define STAT_REQUESTS    2u
#define STAT_INFORMS     3u
#define STAT_ACKS        4u
#define STAT_NACKS       5u
#define STAT_DECLINES    6u
#define STAT_RELEASES    7u
#define STAT_ACTIVE      8u
#define STAT_DECLINED    9u
#define STAT_DOOMED      10u
#define STAT_TOTAL_ALLOC 11u
#define STAT_COUNT       12u

struct dhcp_excl {
    uint32_t start_ip;
    uint32_t end_ip;
    uint32_t used;
};

struct dhcp_lease {
    uint32_t ip;
    uint32_t hw_hash;
    uint32_t expires_sec;
    uint32_t state; /* lower nibble: ADDRESS_STATE_*, upper nibble: ADDRESS_BIT_* */
    uint32_t used;
};

struct dhcp_scope {
    uint32_t subnet;
    uint32_t mask;
    uint32_t range_start;
    uint32_t range_end;
    uint32_t lease_sec;
    uint32_t configured;
};

static struct dhcp_scope g_scope;
static struct dhcp_excl  g_exclusions[MAX_EXCLUSIONS];
static struct dhcp_lease g_leases[MAX_LEASES];
static uint32_t          g_audit_counts[DHCP_AUDIT_MAX_ID];
static uint32_t          g_audit_last_event;
static uint32_t          g_stats[STAT_COUNT];

static uint8_t g_option_buf[OPTION_BUF_CAP];
static uint8_t g_boot_in_buf[BOOTFILE_IN_CAP];
static uint8_t g_boot_generic[BOOT_FILE_SIZE];
static uint8_t g_boot_server[BOOT_SERVER_SIZE];
static uint8_t g_boot_file[BOOT_FILE_SIZE];
static uint8_t g_guid_buf[GUID_BIN_SIZE];
static uint8_t g_ifname_buf[IFNAME_BUF_CAP];

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void record_audit(uint32_t event_id) {
    g_audit_last_event = event_id;
    if (event_id < DHCP_AUDIT_MAX_ID) {
        g_audit_counts[event_id] += 1u;
    }
}

static uint32_t is_contiguous_mask(uint32_t mask) {
    uint32_t inv;
    if (mask == 0u || mask == 0xFFFFFFFFu) {
        return 0u;
    }
    inv = ~mask;
    return ((inv & (inv + 1u)) == 0u) ? 1u : 0u;
}

static uint32_t hex_nibble_to_char(uint32_t n) {
    n &= 0xFu;
    return (n < 10u) ? (0x30u + n) : (0x61u + (n - 10u));
}

static uint32_t char_to_hex_nibble(uint32_t c, uint32_t *out) {
    if (c >= 0x30u && c <= 0x39u) {
        *out = c - 0x30u;
        return 1u;
    }
    if (c >= 0x41u && c <= 0x46u) {
        *out = 10u + (c - 0x41u);
        return 1u;
    }
    if (c >= 0x61u && c <= 0x66u) {
        *out = 10u + (c - 0x61u);
        return 1u;
    }
    return 0u;
}

static void recount_lease_stats(void) {
    uint32_t i;
    uint32_t active = 0u;
    uint32_t declined = 0u;
    uint32_t doomed = 0u;
    for (i = 0u; i < MAX_LEASES; i++) {
        uint32_t st;
        if (!g_leases[i].used) {
            continue;
        }
        st = g_leases[i].state & ~ADDRESS_BIT_MASK_IGN;
        if (st == ADDRESS_STATE_ACTIVE) {
            active += 1u;
        } else if (st == ADDRESS_STATE_DECLINED) {
            declined += 1u;
        } else if (st == ADDRESS_STATE_DOOM) {
            doomed += 1u;
        }
    }
    g_stats[STAT_ACTIVE] = active;
    g_stats[STAT_DECLINED] = declined;
    g_stats[STAT_DOOMED] = doomed;
}

static uint32_t find_or_alloc_lease_slot(uint32_t ip) {
    uint32_t i;
    uint32_t free_slot = 0xFFFFFFFFu;
    uint32_t doom_slot = 0xFFFFFFFFu;
    for (i = 0u; i < MAX_LEASES; i++) {
        if (g_leases[i].used && g_leases[i].ip == ip) {
            return i;
        }
        if (!g_leases[i].used && free_slot == 0xFFFFFFFFu) {
            free_slot = i;
        }
        if (g_leases[i].used &&
            ((g_leases[i].state & ~ADDRESS_BIT_MASK_IGN) == ADDRESS_STATE_DOOM) &&
            doom_slot == 0xFFFFFFFFu) {
            doom_slot = i;
        }
    }
    if (free_slot != 0xFFFFFFFFu) {
        return free_slot;
    }
    return doom_slot;
}

__attribute__((export_name("dhcpcore_reset")))
void dhcpcore_reset(void) {
    zero_bytes((uint8_t *)&g_scope, (uint32_t)sizeof(g_scope));
    zero_bytes((uint8_t *)g_exclusions, (uint32_t)sizeof(g_exclusions));
    zero_bytes((uint8_t *)g_leases, (uint32_t)sizeof(g_leases));
    zero_bytes((uint8_t *)g_audit_counts, (uint32_t)sizeof(g_audit_counts));
    zero_bytes((uint8_t *)g_stats, (uint32_t)sizeof(g_stats));
    zero_bytes(g_option_buf, OPTION_BUF_CAP);
    zero_bytes(g_boot_in_buf, BOOTFILE_IN_CAP);
    zero_bytes(g_boot_generic, BOOT_FILE_SIZE);
    zero_bytes(g_boot_server, BOOT_SERVER_SIZE);
    zero_bytes(g_boot_file, BOOT_FILE_SIZE);
    zero_bytes(g_guid_buf, GUID_BIN_SIZE);
    zero_bytes(g_ifname_buf, IFNAME_BUF_CAP);
    g_audit_last_event = DHCP_IP_LOG_START;
    record_audit(DHCP_IP_LOG_START);
}

__attribute__((export_name("dhcpcore_version")))
uint32_t dhcpcore_version(void) {
    return (DHCP_SERVER_MAJOR_VERSION_NUMBER << 16) | DHCP_SERVER_MINOR_VERSION_NUMBER;
}

/* dhcp.h: CLASSD_HOST_ADDR / CLASSE_HOST_ADDR */
__attribute__((export_name("dhcpcore_is_classd_or_classe")))
uint32_t dhcpcore_is_classd_or_classe(uint32_t ip) {
    return (CLASSD_HOST_ADDR(ip) || CLASSE_HOST_ADDR(ip)) ? 1u : 0u;
}

__attribute__((export_name("dhcpcore_validate_subnet_mask")))
uint32_t dhcpcore_validate_subnet_mask(uint32_t mask) {
    return is_contiguous_mask(mask);
}

/* dhcpdef.h: ADD_EXTENSION overflow-safe lease extension */
__attribute__((export_name("dhcpcore_add_extension")))
uint32_t dhcpcore_add_extension(uint32_t base_sec, uint32_t ext_sec) {
    uint32_t sum = base_sec + ext_sec;
    return (sum < base_sec) ? INFINIT_LEASE : sum;
}

/* Configure primary IPv4 scope; validates mask, unicast range, and subnet membership. */
__attribute__((export_name("dhcpcore_scope_configure")))
uint32_t dhcpcore_scope_configure(
    uint32_t subnet,
    uint32_t mask,
    uint32_t range_start,
    uint32_t range_end,
    uint32_t lease_sec
) {
    if (!is_contiguous_mask(mask)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (CLASSD_HOST_ADDR(subnet) || CLASSE_HOST_ADDR(subnet)) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((subnet & mask) != subnet) {
        return ERROR_INVALID_PARAMETER;
    }
    if (range_start > range_end) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((range_start & mask) != subnet || (range_end & mask) != subnet) {
        return ERROR_INVALID_PARAMETER;
    }
    if (range_start == subnet || range_end == (subnet | ~mask)) {
        return ERROR_INVALID_PARAMETER;
    }
    g_scope.subnet = subnet;
    g_scope.mask = mask;
    g_scope.range_start = range_start;
    g_scope.range_end = range_end;
    g_scope.lease_sec = (lease_sec == 0u) ? DHCP_MINIMUM_LEASE_DURATION : lease_sec;
    g_scope.configured = 1u;
    return ERROR_SUCCESS;
}

__attribute__((export_name("dhcpcore_exclusion_add")))
uint32_t dhcpcore_exclusion_add(uint32_t start_ip, uint32_t end_ip) {
    uint32_t i;
    if (!g_scope.configured || start_ip > end_ip) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((start_ip & g_scope.mask) != g_scope.subnet ||
        (end_ip & g_scope.mask) != g_scope.subnet) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < MAX_EXCLUSIONS; i++) {
        if (!g_exclusions[i].used) {
            g_exclusions[i].start_ip = start_ip;
            g_exclusions[i].end_ip = end_ip;
            g_exclusions[i].used = 1u;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_INVALID_PARAMETER;
}

__attribute__((export_name("dhcpcore_is_ip_excluded")))
uint32_t dhcpcore_is_ip_excluded(uint32_t ip) {
    uint32_t i;
    for (i = 0u; i < MAX_EXCLUSIONS; i++) {
        if (g_exclusions[i].used && ip >= g_exclusions[i].start_ip && ip <= g_exclusions[i].end_ip) {
            return 1u;
        }
    }
    return 0u;
}

__attribute__((export_name("dhcpcore_is_ip_in_scope")))
uint32_t dhcpcore_is_ip_in_scope(uint32_t ip) {
    if (!g_scope.configured) {
        return 0u;
    }
    if (CLASSD_HOST_ADDR(ip) || CLASSE_HOST_ADDR(ip)) {
        return 0u;
    }
    if ((ip & g_scope.mask) != g_scope.subnet) {
        return 0u;
    }
    if (ip < g_scope.range_start || ip > g_scope.range_end) {
        return 0u;
    }
    if (dhcpcore_is_ip_excluded(ip)) {
        return 0u;
    }
    return 1u;
}

/* dhcpdef.h: DHCP_DEFAULT_ALERT_PERCENTAGE (80%) threshold check */
__attribute__((export_name("dhcpcore_subnet_alert_needed")))
uint32_t dhcpcore_subnet_alert_needed(void) {
    uint32_t total;
    uint32_t used;
    if (!g_scope.configured) {
        return 0u;
    }
    total = (g_scope.range_end - g_scope.range_start) + 1u;
    used = g_stats[STAT_ACTIVE] + g_stats[STAT_DECLINED];
    if (total == 0u) {
        return 1u;
    }
    return ((used * 100u) >= (total * DHCP_DEFAULT_ALERT_PERCENT)) ? 1u : 0u;
}

/* dhcpdef.h: GetAddressState / SetAddressState */
__attribute__((export_name("dhcpcore_lease_state_get")))
uint32_t dhcpcore_lease_state_get(uint32_t raw_state) {
    return raw_state & ~ADDRESS_BIT_MASK_IGN;
}

__attribute__((export_name("dhcpcore_lease_state_set")))
uint32_t dhcpcore_lease_state_set(uint32_t raw_state, uint32_t new_state) {
    return (raw_state & ADDRESS_BIT_MASK_IGN) | (new_state & ~ADDRESS_BIT_MASK_IGN);
}

/*
 * Offer an address to a client.
 * Preserves NT 5.1 cltapi.c bug #65666 guard: do not downgrade ADDRESS_STATE_ACTIVE
 * back to ADDRESS_STATE_OFFERED on a late-arriving DHCPDISCOVER.
 */
__attribute__((export_name("dhcpcore_lease_offer")))
uint32_t dhcpcore_lease_offer(uint32_t ip, uint32_t hw_hash, uint32_t now_sec) {
    uint32_t slot;
    g_stats[STAT_DISCOVERS] += 1u;
    if (!dhcpcore_is_ip_in_scope(ip)) {
        g_stats[STAT_NACKS] += 1u;
        record_audit(DHCP_IP_LOG_NACK);
        return ERROR_INVALID_PARAMETER;
    }
    slot = find_or_alloc_lease_slot(ip);
    if (slot == 0xFFFFFFFFu) {
        record_audit(DHCP_IP_LOG_RANGE_FULL);
        return ERROR_INVALID_PARAMETER;
    }
    if (g_leases[slot].used && g_leases[slot].ip == ip) {
        uint32_t cur_state = g_leases[slot].state & ~ADDRESS_BIT_MASK_IGN;
        if (cur_state == ADDRESS_STATE_ACTIVE) {
            /* Bug #65666: keep ACTIVE state intact rather than downgrading to OFFERED. */
            g_stats[STAT_OFFERS] += 1u;
            return ERROR_SUCCESS;
        }
        if (cur_state == ADDRESS_STATE_DECLINED) {
            g_stats[STAT_NACKS] += 1u;
            record_audit(DHCP_IP_LOG_CONFLICT);
            return ERROR_INVALID_PARAMETER;
        }
    }
    g_leases[slot].ip = ip;
    g_leases[slot].hw_hash = hw_hash;
    g_leases[slot].expires_sec = dhcpcore_add_extension(now_sec, 60u);
    g_leases[slot].state = ADDRESS_STATE_OFFERED;
    g_leases[slot].used = 1u;
    g_stats[STAT_OFFERS] += 1u;
    recount_lease_stats();
    return ERROR_SUCCESS;
}

__attribute__((export_name("dhcpcore_lease_activate")))
uint32_t dhcpcore_lease_activate(uint32_t ip, uint32_t hw_hash, uint32_t now_sec, uint32_t lease_sec) {
    uint32_t slot;
    uint32_t is_renew = 0u;
    uint32_t dur;
    g_stats[STAT_REQUESTS] += 1u;
    if (!dhcpcore_is_ip_in_scope(ip)) {
        g_stats[STAT_NACKS] += 1u;
        record_audit(DHCP_IP_LOG_NACK);
        return ERROR_INVALID_PARAMETER;
    }
    slot = find_or_alloc_lease_slot(ip);
    if (slot == 0xFFFFFFFFu) {
        record_audit(DHCP_IP_LOG_RANGE_FULL);
        return ERROR_INVALID_PARAMETER;
    }
    if (g_leases[slot].used && g_leases[slot].ip == ip) {
        uint32_t cur_state = g_leases[slot].state & ~ADDRESS_BIT_MASK_IGN;
        if (cur_state == ADDRESS_STATE_DECLINED) {
            g_stats[STAT_NACKS] += 1u;
            record_audit(DHCP_IP_LOG_NACK);
            return ERROR_INVALID_PARAMETER;
        }
        if (cur_state == ADDRESS_STATE_ACTIVE && g_leases[slot].hw_hash == hw_hash) {
            is_renew = 1u;
        }
    }
    dur = (lease_sec == 0u) ? g_scope.lease_sec : lease_sec;
    g_leases[slot].ip = ip;
    g_leases[slot].hw_hash = hw_hash;
    g_leases[slot].expires_sec = (dur == INFINIT_LEASE) ? INFINIT_LEASE : dhcpcore_add_extension(now_sec, dur);
    g_leases[slot].state = dhcpcore_lease_state_set(g_leases[slot].state, ADDRESS_STATE_ACTIVE);
    g_leases[slot].used = 1u;
    g_stats[STAT_ACKS] += 1u;
    g_stats[STAT_TOTAL_ALLOC] += 1u;
    record_audit(is_renew ? DHCP_IP_LOG_RENEW : DHCP_IP_LOG_ASSIGN);
    recount_lease_stats();
    return ERROR_SUCCESS;
}

__attribute__((export_name("dhcpcore_lease_decline")))
uint32_t dhcpcore_lease_decline(uint32_t ip, uint32_t now_sec) {
    uint32_t slot = find_or_alloc_lease_slot(ip);
    g_stats[STAT_DECLINES] += 1u;
    if (slot == 0xFFFFFFFFu) {
        return ERROR_INVALID_PARAMETER;
    }
    g_leases[slot].ip = ip;
    g_leases[slot].hw_hash = 0u;
    g_leases[slot].expires_sec = dhcpcore_add_extension(now_sec, DHCP_MINIMUM_LEASE_DURATION);
    g_leases[slot].state = ADDRESS_STATE_DECLINED | ADDRESS_BIT_UNREGISTERED;
    g_leases[slot].used = 1u;
    record_audit(DHCP_IP_LOG_CONFLICT);
    recount_lease_stats();
    return ERROR_SUCCESS;
}

__attribute__((export_name("dhcpcore_lease_release")))
uint32_t dhcpcore_lease_release(uint32_t ip, uint32_t hw_hash, uint32_t now_sec) {
    uint32_t i;
    (void)now_sec;
    g_stats[STAT_RELEASES] += 1u;
    for (i = 0u; i < MAX_LEASES; i++) {
        if (g_leases[i].used && g_leases[i].ip == ip && g_leases[i].hw_hash == hw_hash) {
            g_leases[i].state = ADDRESS_STATE_DOOM | ADDRESS_BIT_CLEANUP;
            g_leases[i].expires_sec = 0u;
            record_audit(DHCP_IP_LOG_RELEASE);
            recount_lease_stats();
            return ERROR_SUCCESS;
        }
    }
    return ERROR_INVALID_PARAMETER;
}

/* Scavenge expired leases: ACTIVE/OFFERED/DECLINED -> DOOM, DOOM -> deleted. */
__attribute__((export_name("dhcpcore_lease_scavenge")))
uint32_t dhcpcore_lease_scavenge(uint32_t now_sec) {
    uint32_t i;
    uint32_t transitioned = 0u;
    for (i = 0u; i < MAX_LEASES; i++) {
        uint32_t st;
        if (!g_leases[i].used || g_leases[i].expires_sec == INFINIT_LEASE) {
            continue;
        }
        if (now_sec < g_leases[i].expires_sec) {
            continue;
        }
        st = g_leases[i].state & ~ADDRESS_BIT_MASK_IGN;
        if (st == ADDRESS_STATE_DOOM) {
            g_leases[i].state |= ADDRESS_BIT_DELETED;
            g_leases[i].used = 0u;
            record_audit(DHCP_IP_LOG_DELETED);
            transitioned += 1u;
        } else {
            g_leases[i].state = ADDRESS_STATE_DOOM | ADDRESS_BIT_CLEANUP;
            g_leases[i].expires_sec = dhcpcore_add_extension(now_sec, CLOCK_SKEW_ALLOWANCE);
            record_audit(DHCP_IP_LOG_EXPIRED);
            transitioned += 1u;
        }
    }
    recount_lease_stats();
    return transitioned;
}

__attribute__((export_name("dhcpcore_lease_find")))
uint32_t dhcpcore_lease_find(uint32_t ip) {
    uint32_t i;
    for (i = 0u; i < MAX_LEASES; i++) {
        if (g_leases[i].used && g_leases[i].ip == ip) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

__attribute__((export_name("dhcpcore_lease_get_state")))
uint32_t dhcpcore_lease_get_state(uint32_t ip) {
    uint32_t idx = dhcpcore_lease_find(ip);
    if (idx == 0xFFFFFFFFu) {
        return 0xFFFFFFFFu;
    }
    return g_leases[idx].state;
}

__attribute__((export_name("dhcpcore_lease_get_expiry")))
uint32_t dhcpcore_lease_get_expiry(uint32_t ip) {
    uint32_t idx = dhcpcore_lease_find(ip);
    if (idx == 0xFFFFFFFFu) {
        return 0u;
    }
    return g_leases[idx].expires_sec;
}

/* dhcp.h: magic cookie validation */
__attribute__((export_name("dhcpcore_option_validate_cookie")))
uint32_t dhcpcore_option_validate_cookie(uint32_t b0, uint32_t b1, uint32_t b2, uint32_t b3) {
    return (b0 == DHCP_MAGIC_B0 && b1 == DHCP_MAGIC_B1 &&
            b2 == DHCP_MAGIC_B2 && b3 == DHCP_MAGIC_B3) ? 1u : 0u;
}

__attribute__((export_name("dhcpcore_option_buf_ptr")))
uint32_t dhcpcore_option_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_option_buf;
}

__attribute__((export_name("dhcpcore_option_buf_size")))
uint32_t dhcpcore_option_buf_size(void) {
    return OPTION_BUF_CAP;
}

/* Write a 1-byte or 4-byte (big-endian) DHCP option TLV into g_option_buf. */
__attribute__((export_name("dhcpcore_option_write_tlv")))
uint32_t dhcpcore_option_write_tlv(uint32_t offset, uint32_t code, uint32_t len, uint32_t val_be32) {
    if (code == OPTION_PAD || code == OPTION_END) {
        if (offset >= OPTION_BUF_CAP) {
            return 0xFFFFFFFFu;
        }
        g_option_buf[offset] = (uint8_t)code;
        return offset + 1u;
    }
    if ((len != 1u && len != 4u) || offset + 2u + len > OPTION_BUF_CAP) {
        return 0xFFFFFFFFu;
    }
    g_option_buf[offset] = (uint8_t)code;
    g_option_buf[offset + 1u] = (uint8_t)len;
    if (len == 1u) {
        g_option_buf[offset + 2u] = (uint8_t)(val_be32 & 0xFFu);
    } else {
        g_option_buf[offset + 2u] = (uint8_t)((val_be32 >> 24) & 0xFFu);
        g_option_buf[offset + 3u] = (uint8_t)((val_be32 >> 16) & 0xFFu);
        g_option_buf[offset + 4u] = (uint8_t)((val_be32 >> 8) & 0xFFu);
        g_option_buf[offset + 5u] = (uint8_t)(val_be32 & 0xFFu);
    }
    return offset + 2u + len;
}

/* Scan g_option_buf for option code; returns offset of option value or 0xFFFFFFFF. */
__attribute__((export_name("dhcpcore_option_find")))
uint32_t dhcpcore_option_find(uint32_t buf_len, uint32_t target_code) {
    uint32_t pos = 0u;
    if (buf_len > OPTION_BUF_CAP) {
        buf_len = OPTION_BUF_CAP;
    }
    if (buf_len >= 4u &&
        g_option_buf[0] == DHCP_MAGIC_B0 &&
        g_option_buf[1] == DHCP_MAGIC_B1 &&
        g_option_buf[2] == DHCP_MAGIC_B2 &&
        g_option_buf[3] == DHCP_MAGIC_B3) {
        pos = 4u;
    }
    while (pos < buf_len) {
        uint32_t code = g_option_buf[pos];
        uint32_t len;
        if (code == OPTION_PAD) {
            pos += 1u;
            continue;
        }
        if (code == OPTION_END) {
            break;
        }
        if (pos + 1u >= buf_len) {
            break;
        }
        len = g_option_buf[pos + 1u];
        if (pos + 2u + len > buf_len) {
            break;
        }
        if (code == target_code) {
            return pos + 2u;
        }
        pos += 2u + len;
    }
    return 0xFFFFFFFFu;
}

__attribute__((export_name("dhcpcore_boot_in_ptr")))
uint32_t dhcpcore_boot_in_ptr(void) {
    return (uint32_t)(uintptr_t)g_boot_in_buf;
}

__attribute__((export_name("dhcpcore_boot_out_ptr")))
uint32_t dhcpcore_boot_out_ptr(uint32_t which) {
    if (which == 0u) {
        return (uint32_t)(uintptr_t)g_boot_generic;
    }
    if (which == 1u) {
        return (uint32_t)(uintptr_t)g_boot_server;
    }
    return (uint32_t)(uintptr_t)g_boot_file;
}

/*
 * Port of DhcpParseBootFileString from net/dhcp/server/server/bootphlp.c.
 * Input format in g_boot_in_buf: "<generic>,<server>,<bootfile>"
 * Returns ERROR_SUCCESS (0) or ERROR_INVALID_PARAMETER (87).
 */
__attribute__((export_name("dhcpcore_parse_bootfile_entry")))
uint32_t dhcpcore_parse_bootfile_entry(uint32_t entry_len) {
    uint8_t *out_ptrs[3];
    uint32_t out_caps[3];
    uint32_t field;
    uint32_t pos = 0u;

    if (entry_len > BOOTFILE_IN_CAP) {
        entry_len = BOOTFILE_IN_CAP;
    }
    zero_bytes(g_boot_generic, BOOT_FILE_SIZE);
    zero_bytes(g_boot_server, BOOT_SERVER_SIZE);
    zero_bytes(g_boot_file, BOOT_FILE_SIZE);

    out_ptrs[0] = g_boot_generic;
    out_caps[0] = BOOT_FILE_SIZE;
    out_ptrs[1] = g_boot_server;
    out_caps[1] = BOOT_SERVER_SIZE;
    out_ptrs[2] = g_boot_file;
    out_caps[2] = BOOT_FILE_SIZE;

    for (field = 0u; field < 3u; field++) {
        uint32_t start = pos;
        uint32_t copy_len;
        uint32_t i;
        while (pos < entry_len && g_boot_in_buf[pos] != 0u && g_boot_in_buf[pos] != (uint8_t)',') {
            pos += 1u;
        }
        copy_len = pos - start;
        if (copy_len >= out_caps[field]) {
            return ERROR_INVALID_PARAMETER;
        }
        for (i = 0u; i < copy_len; i++) {
            out_ptrs[field][i] = g_boot_in_buf[start + i];
        }
        out_ptrs[field][copy_len] = 0u;
        if (field < 2u) {
            if (pos >= entry_len || g_boot_in_buf[pos] != (uint8_t)',') {
                return ERROR_INVALID_PARAMETER;
            }
            pos += 1u;
        }
    }

    if (g_boot_file[0] == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

__attribute__((export_name("dhcpcore_guid_buf_ptr")))
uint32_t dhcpcore_guid_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_guid_buf;
}

__attribute__((export_name("dhcpcore_ifname_buf_ptr")))
uint32_t dhcpcore_ifname_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_ifname_buf;
}

/*
 * Port of ConvertGuidToIfNameString (convguid.h / convguid.c).
 * Guard matches convguid.c: out_cap >= sizeof(GUID)*2 + 3 + 4 (39).
 * Formats little-endian GUID bytes in g_guid_buf into ASCII "{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}".
 */
__attribute__((export_name("dhcpcore_guid_to_ifname")))
uint32_t dhcpcore_guid_to_ifname(uint32_t out_cap) {
    static const uint8_t guid_order[16] = {
        3u, 2u, 1u, 0u, 5u, 4u, 7u, 6u, 8u, 9u, 10u, 11u, 12u, 13u, 14u, 15u
    };
    uint32_t i;
    uint32_t pos = 0u;

    if (out_cap < (GUID_BIN_SIZE * 2u + 3u + 4u) || out_cap > IFNAME_BUF_CAP) {
        return 0u;
    }
    g_ifname_buf[pos++] = (uint8_t)'{';
    for (i = 0u; i < 16u; i++) {
        uint8_t b = g_guid_buf[guid_order[i]];
        g_ifname_buf[pos++] = (uint8_t)hex_nibble_to_char(b >> 4);
        g_ifname_buf[pos++] = (uint8_t)hex_nibble_to_char(b);
        if (i == 3u || i == 5u || i == 7u || i == 9u) {
            g_ifname_buf[pos++] = (uint8_t)'-';
        }
    }
    g_ifname_buf[pos++] = (uint8_t)'}';
    g_ifname_buf[pos] = 0u;
    return 1u;
}

/* Port of ConvertGuidFromIfNameString (convguid.h / convguid.c). */
__attribute__((export_name("dhcpcore_guid_from_ifname")))
uint32_t dhcpcore_guid_from_ifname(uint32_t str_len) {
    static const uint8_t guid_order[16] = {
        3u, 2u, 1u, 0u, 5u, 4u, 7u, 6u, 8u, 9u, 10u, 11u, 12u, 13u, 14u, 15u
    };
    uint32_t i;
    uint32_t pos = 1u;

    if (str_len != IFNAME_STR_LEN) {
        return 0u;
    }
    if (g_ifname_buf[0] != (uint8_t)'{' || g_ifname_buf[IFNAME_STR_LEN - 1u] != (uint8_t)'}') {
        return 0u;
    }
    for (i = 0u; i < 16u; i++) {
        uint32_t hi = 0u;
        uint32_t lo = 0u;
        if (!char_to_hex_nibble(g_ifname_buf[pos], &hi) ||
            !char_to_hex_nibble(g_ifname_buf[pos + 1u], &lo)) {
            return 0u;
        }
        g_guid_buf[guid_order[i]] = (uint8_t)((hi << 4) | lo);
        pos += 2u;
        if (i == 3u || i == 5u || i == 7u || i == 9u) {
            if (g_ifname_buf[pos] != (uint8_t)'-') {
                return 0u;
            }
            pos += 1u;
        }
    }
    return 1u;
}

/*
 * Port of DACL access check from access.c (DhcpCreateSecurityObjects / DhcpApiAccessCheck).
 * Role order matches AceData[] in access.c:
 *   0: AliasAdminsSid     -> GENERIC_ALL (grants all)
 *   1: AliasAccountOpsSid -> DHCP_ALL_ACCESS
 *   2: AliasSystemOpsSid  -> DHCP_ALL_ACCESS
 *   3: AliasPowerUsersSid -> DHCP_ALL_ACCESS
 *   4: DhcpAdminSid       -> DHCP_ALL_ACCESS
 *   5: DhcpSid (Users)    -> DHCP_VIEW_ACCESS
 */
__attribute__((export_name("dhcpcore_access_check")))
uint32_t dhcpcore_access_check(uint32_t principal_role, uint32_t desired_access) {
    uint32_t granted = 0u;
    if (principal_role == 0u) {
        return ERROR_SUCCESS;
    } else if (principal_role >= 1u && principal_role <= 4u) {
        granted = DHCP_ALL_ACCESS;
    } else if (principal_role == 5u) {
        granted = DHCP_VIEW_ACCESS;
    } else {
        return ERROR_ACCESS_DENIED;
    }
    return ((desired_access & ~granted) == 0u) ? ERROR_SUCCESS : ERROR_ACCESS_DENIED;
}

__attribute__((export_name("dhcpcore_audit_count")))
uint32_t dhcpcore_audit_count(uint32_t event_id) {
    if (event_id >= DHCP_AUDIT_MAX_ID) {
        return 0u;
    }
    return g_audit_counts[event_id];
}

__attribute__((export_name("dhcpcore_audit_last_event")))
uint32_t dhcpcore_audit_last_event(void) {
    return g_audit_last_event;
}

__attribute__((export_name("dhcpcore_stat_get")))
uint32_t dhcpcore_stat_get(uint32_t stat_id) {
    if (stat_id >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}
