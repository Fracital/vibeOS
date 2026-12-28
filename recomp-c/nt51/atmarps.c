/*
 * NT 5.1 (Windows XP SP1) ATM ARP Server Driver (atmarps.sys)
 * Source tree: /home/dev/src/NT5.1/Source/XPSP1/NT/net/atm/arp/atmarps/
 *
 * Files referenced:
 *   - arp.h:    ARPS_HEADER, LLC_SNAP_HDR, ATMARP opcodes, ATM_HWTYPE,
 *               IP_PROTOCOL_TYPE, IP_ADDR_LEN, ESI_START_OFFSET, TL macros,
 *               ADDR_TYPE_NSAP, ADDR_TYPE_E164, big-endian byte macros.
 *   - data.c:   ArpSLlcSnapHdr, MarsCntrlLlcSnapHdr, MarsData1LlcSnapHdr,
 *               MarsData2LlcSnapHdr.
 *   - intf.h:   ARP_TABLE_SIZE (64), MARS_TABLE_SIZE (32), ARP_HASH,
 *               MARS_HASH, FLUSH_TIME (240), ARP_AGE (80),
 *               REDIRECT_INTERVAL (4), INTF_* and ARPVC_* flags.
 *   - timer.h:  MULTIPLIER (4 ticks/min, 15s tick units).
 *   - mars.h:   MIN_CLASSD_IPADDR_VALUE, MAX_CLASSD_IPADDR_VALUE,
 *               IP_BROADCAST_ADDR_VALUE, IPADDR_FULL_RANGE, MARS_HWTYPE,
 *               OP_MARS_* opcodes, MARS_HEADER.
 *   - ioctl.h:  ARPS_IOCTL_* codes, ARP_SERVER_STATISTICS,
 *               MARS_SERVER_STATISTICS, MARSENTRY_MCS_SERVED, SIG_MARSENTRY.
 *   - arps.c:   RFC 1577/2225 request handling in ArpSReqThread, packet
 *               validation in ArpSHandleArpRequest, ArpSLookupEntryByIpAddr,
 *               ArpSLookupEntryByAtmAddr, ArpSAddArpEntry, ArpSUpdateArpEntry,
 *               ArpSBuildArpReply, ArpSAgeEntry.
 *
 * Standalone freestanding C->WASM module: 0 imports, static buffers only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Freestanding byte helpers (avoid memcpy/memset/memcmp imports) --- */

static void arps_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static void arps_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    if (dst == src || n == 0) {
        return;
    }
    if (dst < src) {
        for (i = 0; i < n; i++) {
            dst[i] = src[i];
        }
    } else {
        i = n;
        while (i > 0) {
            i--;
            dst[i] = src[i];
        }
    }
}

static uint32_t arps_eq(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

/* GETSHORT2SHORT / PUTSHORT2SHORT / GETULONG2ULONG / PUTULONG2ULONG (arp.h) */

static uint32_t get_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void put_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t get_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static void put_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

/* --- Constants from NT 5.1 net/atm/arp/atmarps/arp.h --- */

#define ARPS_OP_REQUEST         0x0001u /* wire BE16 for ATMARP_Request   (0x0100 LE) */
#define ARPS_OP_REPLY           0x0002u /* wire BE16 for ATMARP_Reply     (0x0200 LE) */
#define ARPS_OP_INARP_REQUEST   0x0008u /* wire BE16 for InATMARP_Request (0x0800 LE) */
#define ARPS_OP_INARP_REPLY     0x0009u /* wire BE16 for InATMARP_Reply   (0x0900 LE) */
#define ARPS_OP_NAK             0x000Au /* wire BE16 for ATMARP_Nak       (0x0A00 LE) */

#define ARPS_ATM_HWTYPE         0x0013u /* wire BE16 for ATM_HWTYPE       (0x1300 LE) */
#define ARPS_IP_PROTOCOL_TYPE   0x0800u /* wire BE16 for IP_PROTOCOL_TYPE (0x0008 LE) */
#define ARPS_IP_ADDR_LEN        4u      /* IP_ADDR_LEN */
#define ARPS_ATM_ADDR_LEN       20u     /* ATM_ADDRESS_LENGTH */
#define ARPS_ESI_START_OFFSET   13u     /* ESI_START_OFFSET */

#define ARPS_ADDR_TYPE_NSAP     0u      /* ADDR_TYPE_NSAP */
#define ARPS_ADDR_TYPE_E164     1u      /* ADDR_TYPE_E164 */

#define TL_LEN(x)               ((x) & 0x3Fu)
#define TL_TYPE(x)              (((x) & 0x40u) >> 6)
#define TL_RESERVED(x)          (((x) & 0x80u) >> 7)
#define TL_MAKE(t, l)           ((uint8_t)((((t) & 1u) << 6) | ((l) & 0x3Fu)))

#define ARPS_LLC_SNAP_LEN       8u      /* sizeof(LLC_SNAP_HDR) */
#define ARPS_HEADER_LEN         20u     /* sizeof(ARPS_HEADER) = 8 + 12 */
#define ARPS_MAX_PKT_LEN        (ARPS_HEADER_LEN + (ARPS_ATM_ADDR_LEN * 4u) + (ARPS_IP_ADDR_LEN * 2u))

/* Packet classification (data.c LLC_SNAP_HDR globals) */
#define ARPS_PKT_INVALID        0u
#define ARPS_PKT_ARP            1u      /* AA AA 03 00 00 00 08 06 */
#define ARPS_PKT_MARS_CTRL      2u      /* AA AA 03 00 00 5E 00 03 */
#define ARPS_PKT_MARS_DATA1     3u      /* AA AA 03 00 00 5E 00 01 */
#define ARPS_PKT_MARS_DATA2     4u      /* AA AA 03 00 00 5E 00 04 */

/* --- Constants from NT 5.1 net/atm/arp/atmarps/intf.h & timer.h --- */

#define ARPS_ARP_TABLE_SIZE     64u     /* ARP_TABLE_SIZE (power of 2) */
#define ARPS_MARS_TABLE_SIZE    32u     /* MARS_TABLE_SIZE (power of 2) */
#define ARPS_MULTIPLIER         4u      /* MULTIPLIER: 4 * 15s = 1 minute */
#define ARPS_FLUSH_TIME         (60u * ARPS_MULTIPLIER) /* FLUSH_TIME = 240 */
#define ARPS_ARP_AGE            (20u * ARPS_MULTIPLIER) /* ARP_AGE = 80 */
#define ARPS_REDIRECT_INTERVAL  (1u * ARPS_MULTIPLIER)  /* REDIRECT_INTERVAL = 4 */

#define ARPS_ARP_HASH(ip)       ((ip) & (ARPS_ARP_TABLE_SIZE - 1u))
#define ARPS_MARS_HASH(ip)      ((ip) & (ARPS_MARS_TABLE_SIZE - 1u))

/* --- Constants from NT 5.1 net/atm/arp/atmarps/mars.h & ioctl.h --- */

#define ARPS_MIN_CLASSD_IP      0xE0000000u /* MIN_CLASSD_IPADDR_VALUE 224.0.0.0 */
#define ARPS_MAX_CLASSD_IP      0xEFFFFFFFu /* MAX_CLASSD_IPADDR_VALUE 239.255.255.255 */
#define ARPS_IP_BROADCAST       0xFFFFFFFFu /* IP_BROADCAST_ADDR_VALUE 255.255.255.255 */
#define ARPS_IP_FULL_RANGE      0x00000000u /* IPADDR_FULL_RANGE */

#define ARPS_MARS_HWTYPE        0x000Fu /* wire BE16 for MARS_HWTYPE (0x0F00 LE) */
#define ARPS_MARS_OP_REQUEST    0x0001u
#define ARPS_MARS_OP_MULTI      0x0002u
#define ARPS_MARS_OP_MSERV      0x0003u
#define ARPS_MARS_OP_JOIN       0x0004u
#define ARPS_MARS_OP_LEAVE      0x0005u
#define ARPS_MARS_OP_NAK        0x0006u
#define ARPS_MARS_OP_UNSERV     0x0007u
#define ARPS_MARS_OP_SJOIN      0x0008u
#define ARPS_MARS_OP_SLEAVE     0x0009u
#define ARPS_MARS_OP_REDIRECT   0x000Cu
#define ARPS_MARS_OP_MIGRATE    0x000Du

#define ARPS_MARSENTRY_MCS_SERVED 0x1u      /* MARSENTRY_MCS_SERVED */
#define ARPS_SIG_MARSENTRY        0xF69052F5u /* SIG_MARSENTRY */

/* Return codes for packet/table operations */
#define ARPS_OK                 0u
#define ARPS_ERR_BAD_ARG        1u
#define ARPS_ERR_SHORT_PKT      2u
#define ARPS_ERR_BAD_LLC        3u
#define ARPS_ERR_BAD_HWTYPE     4u
#define ARPS_ERR_BAD_PROTO      5u
#define ARPS_ERR_BAD_OPCODE     6u
#define ARPS_ERR_BAD_TL         7u
#define ARPS_ERR_BAD_ADDR_PAIR  8u
#define ARPS_ERR_NULL_IP        9u
#define ARPS_ERR_NOT_FOUND      10u
#define ARPS_ERR_FULL           11u
#define ARPS_ERR_DUPLICATE_IP   12u
#define ARPS_ERR_NOT_MCAST      13u

/* Outcomes returned by atmarps_process_request (matches ArpSReqThread) */
#define ARPS_ACT_DROP           0u
#define ARPS_ACT_REPLY          1u
#define ARPS_ACT_NAK            2u
#define ARPS_ACT_DUP_REPLY      3u

/* IOCTL function codes (ioctl.h) */
#define ARPS_IOCTL_QUERY_INTERFACES     100u
#define ARPS_IOCTL_FLUSH_ARPCACHE       101u
#define ARPS_IOCTL_QUERY_ARPCACHE       102u
#define ARPS_IOCTL_ADD_ARPENTRY         103u
#define ARPS_IOCTL_QUERY_IP_FROM_ATM    104u
#define ARPS_IOCTL_QUERY_ATM_FROM_IP    105u
#define ARPS_IOCTL_QUERY_ARP_STATISTICS 106u
#define ARPS_IOCTL_QUERY_MARSCACHE      110u
#define ARPS_IOCTL_QUERY_MARS_STATISTICS 111u
#define ARPS_IOCTL_RESET_STATISTICS     112u

/* Static table capacities */
#define ARPS_MAX_CACHE_ENTRIES  128u
#define ARPS_MAX_MARS_GROUPS    64u
#define ARPS_MAX_MARS_MEMBERS   16u
#define ARPS_SCRATCH_SIZE       512u

/* --- LLC/SNAP headers from data.c --- */

static const uint8_t g_llc_arp[ARPS_LLC_SNAP_LEN] = {
    0xAAu, 0xAAu, 0x03u, 0x00u, 0x00u, 0x00u, 0x08u, 0x06u
};
static const uint8_t g_llc_mars_ctrl[ARPS_LLC_SNAP_LEN] = {
    0xAAu, 0xAAu, 0x03u, 0x00u, 0x00u, 0x5Eu, 0x00u, 0x03u
};
static const uint8_t g_llc_mars_data1[ARPS_LLC_SNAP_LEN] = {
    0xAAu, 0xAAu, 0x03u, 0x00u, 0x00u, 0x5Eu, 0x00u, 0x01u
};
static const uint8_t g_llc_mars_data2[ARPS_LLC_SNAP_LEN] = {
    0xAAu, 0xAAu, 0x03u, 0x00u, 0x00u, 0x5Eu, 0x00u, 0x04u
};

/* --- Static state (ARP cache, MARS cache, stats, scratch buffer) --- */

typedef struct {
    uint8_t  in_use;
    uint8_t  addr_type;
    uint8_t  addr_len;
    uint8_t  subaddr_type;
    uint8_t  subaddr_len;
    uint8_t  pad[3];
    uint32_t ip_addr;
    uint32_t vc_id;
    uint32_t age;
    uint8_t  addr[ARPS_ATM_ADDR_LEN];
    uint8_t  subaddr[ARPS_ATM_ADDR_LEN];
} arps_entry_t;

typedef struct {
    uint8_t  in_use;
    uint8_t  addr_type;
    uint8_t  addr_len;
    uint8_t  pad;
    uint8_t  addr[ARPS_ATM_ADDR_LEN];
} mars_member_t;

typedef struct {
    uint8_t       in_use;
    uint8_t       pad[3];
    uint32_t      group_ip;
    uint32_t      flags; /* ARPS_MARSENTRY_MCS_SERVED */
    uint32_t      member_count;
    mars_member_t members[ARPS_MAX_MARS_MEMBERS];
} mars_group_t;

typedef struct {
    uint32_t elapsed_seconds;
    uint32_t total_recv_pkts;
    uint32_t discarded_recv_pkts;
    uint32_t current_arp_entries;
    uint32_t max_arp_entries;
    uint32_t acks;
    uint32_t naks;
    uint32_t current_client_vcs;
    uint32_t max_client_vcs;
    uint32_t total_active_vcs;
    uint32_t total_incoming_calls;
    uint32_t failed_incoming_calls;
} arps_stats_t;

typedef struct {
    uint32_t elapsed_seconds;
    uint32_t total_recv_pkts;
    uint32_t discarded_recv_pkts;
    uint32_t total_mc_data_pkts;
    uint32_t discarded_mc_data_pkts;
    uint32_t reflected_mc_data_pkts;
    uint32_t current_groups;
    uint32_t max_groups;
    uint32_t total_joins;
    uint32_t failed_joins;
    uint32_t duplicate_joins;
    uint32_t total_leaves;
    uint32_t failed_leaves;
    uint32_t max_addresses_per_group;
} mars_stats_t;

static arps_entry_t g_arp_entries[ARPS_MAX_CACHE_ENTRIES];
static mars_group_t g_mars_groups[ARPS_MAX_MARS_GROUPS];
static arps_stats_t g_arp_stats;
static mars_stats_t g_mars_stats;
static uint32_t     g_csn = 1u;
static uint8_t      g_scratch[ARPS_SCRATCH_SIZE];
static uint8_t      g_reply_buf[ARPS_MAX_PKT_LEN];

/* Parsed packet descriptor (stored in static storage for zero stack bloat) */
typedef struct {
    uint32_t opcode;
    uint32_t src_addr_type;
    uint32_t src_addr_len;
    uint32_t src_subaddr_type;
    uint32_t src_subaddr_len;
    uint32_t src_ip;
    uint32_t dst_addr_type;
    uint32_t dst_addr_len;
    uint32_t dst_subaddr_type;
    uint32_t dst_subaddr_len;
    uint32_t dst_ip;
    uint8_t  src_addr[ARPS_ATM_ADDR_LEN];
    uint8_t  src_subaddr[ARPS_ATM_ADDR_LEN];
    uint8_t  dst_addr[ARPS_ATM_ADDR_LEN];
    uint8_t  dst_subaddr[ARPS_ATM_ADDR_LEN];
} arps_parsed_t;

static arps_parsed_t g_parsed;

/* --- Internal helpers --- */

static uint32_t is_valid_opcode(uint32_t op) {
    return (op == ARPS_OP_REQUEST ||
            op == ARPS_OP_REPLY ||
            op == ARPS_OP_INARP_REQUEST ||
            op == ARPS_OP_INARP_REPLY ||
            op == ARPS_OP_NAK);
}

/*
 * Enforce RFC 1577/2225 address/sub-address pairing rules from
 * ArpSHandleArpRequest (arps.c):
 *   Structure 1: NSAP + null subaddress
 *   Structure 2: E.164 + null subaddress
 *   Structure 3: E.164 + NSAP subaddress
 */
static uint32_t check_addr_tl_pair(uint32_t addr_tl, uint32_t sub_tl) {
    uint32_t addr_len = TL_LEN(addr_tl);
    uint32_t sub_len = TL_LEN(sub_tl);

    if (TL_RESERVED(addr_tl) != 0u || TL_RESERVED(sub_tl) != 0u) {
        return ARPS_ERR_BAD_TL;
    }
    if (addr_len > ARPS_ATM_ADDR_LEN || sub_len > ARPS_ATM_ADDR_LEN) {
        return ARPS_ERR_BAD_TL;
    }
    if (sub_len > 0u) {
        if (TL_TYPE(addr_tl) == ARPS_ADDR_TYPE_NSAP ||
            TL_TYPE(sub_tl) == ARPS_ADDR_TYPE_E164) {
            return ARPS_ERR_BAD_ADDR_PAIR;
        }
    }
    return ARPS_OK;
}

static uint32_t entry_addr_eq(const arps_entry_t *e,
                              uint32_t addr_type, uint32_t addr_len, const uint8_t *addr,
                              uint32_t sub_type, uint32_t sub_len, const uint8_t *subaddr) {
    if ((uint32_t)e->addr_type != addr_type || (uint32_t)e->addr_len != addr_len) {
        return 0u;
    }
    if (addr_len > 0u && !arps_eq(e->addr, addr, addr_len)) {
        return 0u;
    }
    if ((uint32_t)e->subaddr_len != sub_len) {
        return 0u;
    }
    if (sub_len > 0u) {
        if ((uint32_t)e->subaddr_type != sub_type) {
            return 0u;
        }
        if (!arps_eq(e->subaddr, subaddr, sub_len)) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t find_arp_by_ip(uint32_t ip_addr) {
    uint32_t i;
    for (i = 0; i < ARPS_MAX_CACHE_ENTRIES; i++) {
        if (g_arp_entries[i].in_use && g_arp_entries[i].ip_addr == ip_addr) {
            return i;
        }
    }
    return ARPS_MAX_CACHE_ENTRIES;
}

static uint32_t find_arp_free(void) {
    uint32_t i;
    for (i = 0; i < ARPS_MAX_CACHE_ENTRIES; i++) {
        if (!g_arp_entries[i].in_use) {
            return i;
        }
    }
    return ARPS_MAX_CACHE_ENTRIES;
}

static uint32_t find_mars_group(uint32_t group_ip) {
    uint32_t i;
    for (i = 0; i < ARPS_MAX_MARS_GROUPS; i++) {
        if (g_mars_groups[i].in_use && g_mars_groups[i].group_ip == group_ip) {
            return i;
        }
    }
    return ARPS_MAX_MARS_GROUPS;
}

static uint32_t find_mars_free(void) {
    uint32_t i;
    for (i = 0; i < ARPS_MAX_MARS_GROUPS; i++) {
        if (!g_mars_groups[i].in_use) {
            return i;
        }
    }
    return ARPS_MAX_MARS_GROUPS;
}

static uint32_t is_mcast_ip(uint32_t ip_addr) {
    return ((ip_addr >= ARPS_MIN_CLASSD_IP && ip_addr <= ARPS_MAX_CLASSD_IP) ||
            ip_addr == ARPS_IP_BROADCAST ||
            ip_addr == ARPS_IP_FULL_RANGE);
}

static uint32_t internal_add_or_update_arp(uint32_t ip_addr,
                                           uint32_t addr_type, uint32_t addr_len, const uint8_t *addr,
                                           uint32_t sub_type, uint32_t sub_len, const uint8_t *subaddr,
                                           uint32_t vc_id) {
    uint32_t idx;
    if (ip_addr == 0u || addr_len == 0u || addr_len > ARPS_ATM_ADDR_LEN || sub_len > ARPS_ATM_ADDR_LEN) {
        return ARPS_ERR_BAD_ARG;
    }
    if (sub_len > 0u && (addr_type == ARPS_ADDR_TYPE_NSAP || sub_type == ARPS_ADDR_TYPE_E164)) {
        return ARPS_ERR_BAD_ADDR_PAIR;
    }
    idx = find_arp_by_ip(ip_addr);
    if (idx == ARPS_MAX_CACHE_ENTRIES) {
        idx = find_arp_free();
        if (idx == ARPS_MAX_CACHE_ENTRIES) {
            return ARPS_ERR_FULL;
        }
        arps_zero((uint8_t *)&g_arp_entries[idx], (uint32_t)sizeof(arps_entry_t));
        g_arp_entries[idx].in_use = 1u;
        g_arp_entries[idx].ip_addr = ip_addr;
        g_arp_stats.current_arp_entries++;
        if (g_arp_stats.current_arp_entries > g_arp_stats.max_arp_entries) {
            g_arp_stats.max_arp_entries = g_arp_stats.current_arp_entries;
        }
    }
    g_arp_entries[idx].addr_type = (uint8_t)(addr_type & 1u);
    g_arp_entries[idx].addr_len = (uint8_t)addr_len;
    g_arp_entries[idx].subaddr_type = (uint8_t)(sub_type & 1u);
    g_arp_entries[idx].subaddr_len = (uint8_t)sub_len;
    g_arp_entries[idx].vc_id = vc_id;
    g_arp_entries[idx].age = ARPS_ARP_AGE;
    arps_zero(g_arp_entries[idx].addr, ARPS_ATM_ADDR_LEN);
    arps_copy(g_arp_entries[idx].addr, addr, addr_len);
    arps_zero(g_arp_entries[idx].subaddr, ARPS_ATM_ADDR_LEN);
    if (sub_len > 0u && subaddr != 0) {
        arps_copy(g_arp_entries[idx].subaddr, subaddr, sub_len);
    }
    return ARPS_OK;
}

static uint32_t internal_build_packet(uint8_t *out, uint32_t out_cap,
                                      uint32_t opcode,
                                      uint32_t src_addr_type, uint32_t src_addr_len, const uint8_t *src_addr,
                                      uint32_t src_sub_type, uint32_t src_sub_len, const uint8_t *src_subaddr,
                                      uint32_t src_ip,
                                      uint32_t dst_addr_type, uint32_t dst_addr_len, const uint8_t *dst_addr,
                                      uint32_t dst_sub_type, uint32_t dst_sub_len, const uint8_t *dst_subaddr,
                                      uint32_t dst_ip) {
    uint32_t src_plen = (src_ip != 0u) ? ARPS_IP_ADDR_LEN : 0u;
    uint32_t dst_plen = (dst_ip != 0u) ? ARPS_IP_ADDR_LEN : 0u;
    uint32_t total;
    uint32_t off;

    if (!is_valid_opcode(opcode)) {
        return 0u;
    }
    if (src_addr_len > ARPS_ATM_ADDR_LEN || src_sub_len > ARPS_ATM_ADDR_LEN ||
        dst_addr_len > ARPS_ATM_ADDR_LEN || dst_sub_len > ARPS_ATM_ADDR_LEN) {
        return 0u;
    }
    if (src_sub_len > 0u && (src_addr_type == ARPS_ADDR_TYPE_NSAP || src_sub_type == ARPS_ADDR_TYPE_E164)) {
        return 0u;
    }
    if (dst_sub_len > 0u && (dst_addr_type == ARPS_ADDR_TYPE_NSAP || dst_sub_type == ARPS_ADDR_TYPE_E164)) {
        return 0u;
    }
    if (opcode == ARPS_OP_REQUEST || opcode == ARPS_OP_REPLY ||
        opcode == ARPS_OP_INARP_REQUEST || opcode == ARPS_OP_INARP_REPLY) {
        src_plen = ARPS_IP_ADDR_LEN;
        dst_plen = ARPS_IP_ADDR_LEN;
    }
    total = ARPS_HEADER_LEN + src_addr_len + src_sub_len + src_plen +
            dst_addr_len + dst_sub_len + dst_plen;
    if (out_cap < total) {
        return 0u;
    }

    arps_copy(out, g_llc_arp, ARPS_LLC_SNAP_LEN);
    put_be16(out + 8u, ARPS_ATM_HWTYPE);
    put_be16(out + 10u, ARPS_IP_PROTOCOL_TYPE);
    out[12u] = (src_addr_len > 0u) ? TL_MAKE(src_addr_type, src_addr_len) : 0u;
    out[13u] = (src_sub_len > 0u) ? TL_MAKE(src_sub_type, src_sub_len) : 0u;
    put_be16(out + 14u, opcode);
    out[16u] = (uint8_t)src_plen;
    out[17u] = (dst_addr_len > 0u) ? TL_MAKE(dst_addr_type, dst_addr_len) : 0u;
    out[18u] = (dst_sub_len > 0u) ? TL_MAKE(dst_sub_type, dst_sub_len) : 0u;
    out[19u] = (uint8_t)dst_plen;

    off = ARPS_HEADER_LEN;
    if (src_addr_len > 0u && src_addr != 0) {
        arps_copy(out + off, src_addr, src_addr_len);
        off += src_addr_len;
    }
    if (src_sub_len > 0u && src_subaddr != 0) {
        arps_copy(out + off, src_subaddr, src_sub_len);
        off += src_sub_len;
    }
    if (src_plen == ARPS_IP_ADDR_LEN) {
        put_be32(out + off, src_ip);
        off += ARPS_IP_ADDR_LEN;
    }
    if (dst_addr_len > 0u && dst_addr != 0) {
        arps_copy(out + off, dst_addr, dst_addr_len);
        off += dst_addr_len;
    }
    if (dst_sub_len > 0u && dst_subaddr != 0) {
        arps_copy(out + off, dst_subaddr, dst_sub_len);
        off += dst_sub_len;
    }
    if (dst_plen == ARPS_IP_ADDR_LEN) {
        put_be32(out + off, dst_ip);
        off += ARPS_IP_ADDR_LEN;
    }
    return off;
}

/* --- Exported lifecycle and scratch buffer --- */

WASM_EXPORT
void atmarps_reset(void) {
    arps_zero((uint8_t *)g_arp_entries, (uint32_t)sizeof(g_arp_entries));
    arps_zero((uint8_t *)g_mars_groups, (uint32_t)sizeof(g_mars_groups));
    arps_zero((uint8_t *)&g_arp_stats, (uint32_t)sizeof(g_arp_stats));
    arps_zero((uint8_t *)&g_mars_stats, (uint32_t)sizeof(g_mars_stats));
    arps_zero((uint8_t *)&g_parsed, (uint32_t)sizeof(g_parsed));
    arps_zero(g_scratch, ARPS_SCRATCH_SIZE);
    arps_zero(g_reply_buf, ARPS_MAX_PKT_LEN);
    g_csn = 1u;
}

WASM_EXPORT
uint32_t atmarps_get_buf(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT
uint32_t atmarps_get_buf_size(void) {
    return ARPS_SCRATCH_SIZE;
}

WASM_EXPORT
uint32_t atmarps_get_reply_buf(void) {
    return (uint32_t)(uintptr_t)g_reply_buf;
}

WASM_EXPORT
uint32_t atmarps_arp_hash(uint32_t ip_addr) {
    return ARPS_ARP_HASH(ip_addr);
}

WASM_EXPORT
uint32_t atmarps_mars_hash(uint32_t ip_addr) {
    return ARPS_MARS_HASH(ip_addr);
}

/* --- Exported packet classification, build, and parse --- */

WASM_EXPORT
uint32_t atmarps_classify_llc(const uint8_t *pkt, uint32_t pkt_len) {
    if (pkt == 0 || pkt_len < ARPS_LLC_SNAP_LEN) {
        return ARPS_PKT_INVALID;
    }
    if (arps_eq(pkt, g_llc_arp, ARPS_LLC_SNAP_LEN)) {
        return ARPS_PKT_ARP;
    }
    if (arps_eq(pkt, g_llc_mars_ctrl, ARPS_LLC_SNAP_LEN)) {
        return ARPS_PKT_MARS_CTRL;
    }
    if (arps_eq(pkt, g_llc_mars_data1, ARPS_LLC_SNAP_LEN)) {
        return ARPS_PKT_MARS_DATA1;
    }
    if (arps_eq(pkt, g_llc_mars_data2, ARPS_LLC_SNAP_LEN)) {
        return ARPS_PKT_MARS_DATA2;
    }
    return ARPS_PKT_INVALID;
}

WASM_EXPORT
uint32_t atmarps_parse_packet(const uint8_t *pkt, uint32_t pkt_len) {
    uint32_t hwtype;
    uint32_t proto;
    uint32_t opcode;
    uint32_t src_atl, src_stl, dst_atl, dst_stl;
    uint32_t src_plen, dst_plen;
    uint32_t need;
    uint32_t off;
    uint32_t rc;

    if (pkt == 0 || pkt_len < ARPS_HEADER_LEN) {
        return ARPS_ERR_SHORT_PKT;
    }
    if (!arps_eq(pkt, g_llc_arp, ARPS_LLC_SNAP_LEN)) {
        return ARPS_ERR_BAD_LLC;
    }
    hwtype = get_be16(pkt + 8u);
    if (hwtype != ARPS_ATM_HWTYPE) {
        return ARPS_ERR_BAD_HWTYPE;
    }
    proto = get_be16(pkt + 10u);
    if (proto != ARPS_IP_PROTOCOL_TYPE) {
        return ARPS_ERR_BAD_PROTO;
    }
    src_atl = pkt[12u];
    src_stl = pkt[13u];
    opcode = get_be16(pkt + 14u);
    src_plen = pkt[16u];
    dst_atl = pkt[17u];
    dst_stl = pkt[18u];
    dst_plen = pkt[19u];

    if (!is_valid_opcode(opcode)) {
        return ARPS_ERR_BAD_OPCODE;
    }
    rc = check_addr_tl_pair(src_atl, src_stl);
    if (rc != ARPS_OK) {
        return rc;
    }
    rc = check_addr_tl_pair(dst_atl, dst_stl);
    if (rc != ARPS_OK) {
        return rc;
    }
    if ((src_plen != 0u && src_plen != ARPS_IP_ADDR_LEN) ||
        (dst_plen != 0u && dst_plen != ARPS_IP_ADDR_LEN)) {
        return ARPS_ERR_BAD_TL;
    }

    need = ARPS_HEADER_LEN +
           TL_LEN(src_atl) + TL_LEN(src_stl) + src_plen +
           TL_LEN(dst_atl) + TL_LEN(dst_stl) + dst_plen;
    if (pkt_len < need) {
        return ARPS_ERR_SHORT_PKT;
    }

    arps_zero((uint8_t *)&g_parsed, (uint32_t)sizeof(g_parsed));
    g_parsed.opcode = opcode;
    g_parsed.src_addr_type = TL_TYPE(src_atl);
    g_parsed.src_addr_len = TL_LEN(src_atl);
    g_parsed.src_subaddr_type = TL_TYPE(src_stl);
    g_parsed.src_subaddr_len = TL_LEN(src_stl);
    g_parsed.dst_addr_type = TL_TYPE(dst_atl);
    g_parsed.dst_addr_len = TL_LEN(dst_atl);
    g_parsed.dst_subaddr_type = TL_TYPE(dst_stl);
    g_parsed.dst_subaddr_len = TL_LEN(dst_stl);

    off = ARPS_HEADER_LEN;
    if (g_parsed.src_addr_len > 0u) {
        arps_copy(g_parsed.src_addr, pkt + off, g_parsed.src_addr_len);
        off += g_parsed.src_addr_len;
    }
    if (g_parsed.src_subaddr_len > 0u) {
        arps_copy(g_parsed.src_subaddr, pkt + off, g_parsed.src_subaddr_len);
        off += g_parsed.src_subaddr_len;
    }
    if (src_plen == ARPS_IP_ADDR_LEN) {
        g_parsed.src_ip = get_be32(pkt + off);
        off += ARPS_IP_ADDR_LEN;
    }
    if (g_parsed.dst_addr_len > 0u) {
        arps_copy(g_parsed.dst_addr, pkt + off, g_parsed.dst_addr_len);
        off += g_parsed.dst_addr_len;
    }
    if (g_parsed.dst_subaddr_len > 0u) {
        arps_copy(g_parsed.dst_subaddr, pkt + off, g_parsed.dst_subaddr_len);
        off += g_parsed.dst_subaddr_len;
    }
    if (dst_plen == ARPS_IP_ADDR_LEN) {
        g_parsed.dst_ip = get_be32(pkt + off);
    }
    return ARPS_OK;
}

WASM_EXPORT
uint32_t atmarps_get_parsed_field(uint32_t field_id) {
    switch (field_id) {
        case 0u:  return g_parsed.opcode;
        case 1u:  return g_parsed.src_addr_type;
        case 2u:  return g_parsed.src_addr_len;
        case 3u:  return g_parsed.src_subaddr_len;
        case 4u:  return g_parsed.src_ip;
        case 5u:  return g_parsed.dst_addr_type;
        case 6u:  return g_parsed.dst_addr_len;
        case 7u:  return g_parsed.dst_subaddr_len;
        case 8u:  return g_parsed.dst_ip;
        case 9u:  return (uint32_t)(uintptr_t)g_parsed.src_addr;
        case 10u: return (uint32_t)(uintptr_t)g_parsed.dst_addr;
        default:  return 0u;
    }
}

WASM_EXPORT
uint32_t atmarps_build_packet(uint8_t *out, uint32_t out_cap,
                              uint32_t opcode,
                              uint32_t src_addr_type, uint32_t src_addr_len, const uint8_t *src_addr,
                              uint32_t src_ip,
                              uint32_t dst_addr_type, uint32_t dst_addr_len, const uint8_t *dst_addr,
                              uint32_t dst_ip) {
    if (out == 0) {
        return 0u;
    }
    return internal_build_packet(out, out_cap, opcode,
                                 src_addr_type, src_addr_len, src_addr,
                                 0u, 0u, 0, src_ip,
                                 dst_addr_type, dst_addr_len, dst_addr,
                                 0u, 0u, 0, dst_ip);
}

/* --- Exported ARP cache helpers (intf.h / arps.c) --- */

WASM_EXPORT
uint32_t atmarps_add_entry(uint32_t ip_addr,
                           uint32_t addr_type, uint32_t addr_len, const uint8_t *addr,
                           uint32_t vc_id) {
    if (addr == 0) {
        return ARPS_ERR_BAD_ARG;
    }
    return internal_add_or_update_arp(ip_addr, addr_type, addr_len, addr, 0u, 0u, 0, vc_id);
}

WASM_EXPORT
uint32_t atmarps_add_entry_sub(uint32_t ip_addr,
                               uint32_t addr_type, uint32_t addr_len, const uint8_t *addr,
                               uint32_t sub_type, uint32_t sub_len, const uint8_t *subaddr,
                               uint32_t vc_id) {
    if (addr == 0) {
        return ARPS_ERR_BAD_ARG;
    }
    return internal_add_or_update_arp(ip_addr, addr_type, addr_len, addr,
                                      sub_type, sub_len, subaddr, vc_id);
}

WASM_EXPORT
uint32_t atmarps_lookup_by_ip(uint32_t ip_addr, uint8_t *out_addr, uint32_t out_cap) {
    uint32_t idx = find_arp_by_ip(ip_addr);
    if (idx == ARPS_MAX_CACHE_ENTRIES) {
        return 0u;
    }
    if (out_addr != 0 && out_cap >= g_arp_entries[idx].addr_len) {
        arps_copy(out_addr, g_arp_entries[idx].addr, g_arp_entries[idx].addr_len);
    }
    return (uint32_t)g_arp_entries[idx].addr_len;
}

WASM_EXPORT
uint32_t atmarps_lookup_by_atm(uint32_t addr_type, uint32_t addr_len, const uint8_t *addr) {
    uint32_t i;
    if (addr == 0 || addr_len == 0u || addr_len > ARPS_ATM_ADDR_LEN) {
        return 0u;
    }
    for (i = 0; i < ARPS_MAX_CACHE_ENTRIES; i++) {
        if (g_arp_entries[i].in_use &&
            entry_addr_eq(&g_arp_entries[i], addr_type, addr_len, addr, 0u, 0u, 0)) {
            return g_arp_entries[i].ip_addr;
        }
    }
    return 0u;
}

WASM_EXPORT
uint32_t atmarps_get_entry_age(uint32_t ip_addr) {
    uint32_t idx = find_arp_by_ip(ip_addr);
    if (idx == ARPS_MAX_CACHE_ENTRIES) {
        return 0u;
    }
    return g_arp_entries[idx].age;
}

WASM_EXPORT
uint32_t atmarps_delete_entry(uint32_t ip_addr) {
    uint32_t idx = find_arp_by_ip(ip_addr);
    if (idx == ARPS_MAX_CACHE_ENTRIES) {
        return ARPS_ERR_NOT_FOUND;
    }
    arps_zero((uint8_t *)&g_arp_entries[idx], (uint32_t)sizeof(arps_entry_t));
    if (g_arp_stats.current_arp_entries > 0u) {
        g_arp_stats.current_arp_entries--;
    }
    return ARPS_OK;
}

WASM_EXPORT
uint32_t atmarps_flush_arp_cache(void) {
    uint32_t i;
    uint32_t removed = 0u;
    for (i = 0; i < ARPS_MAX_CACHE_ENTRIES; i++) {
        if (g_arp_entries[i].in_use) {
            removed++;
        }
    }
    arps_zero((uint8_t *)g_arp_entries, (uint32_t)sizeof(g_arp_entries));
    g_arp_stats.current_arp_entries = 0u;
    return removed;
}

/*
 * ArpSAgeEntry sweep (arps.c): decrement Age by ticks (in 15s units) for
 * every active entry; remove entries that reach 0. Returns count expired.
 */
WASM_EXPORT
uint32_t atmarps_age_sweep(uint32_t ticks) {
    uint32_t i;
    uint32_t expired = 0u;
    for (i = 0; i < ARPS_MAX_CACHE_ENTRIES; i++) {
        if (!g_arp_entries[i].in_use) {
            continue;
        }
        if (ticks >= g_arp_entries[i].age) {
            arps_zero((uint8_t *)&g_arp_entries[i], (uint32_t)sizeof(arps_entry_t));
            if (g_arp_stats.current_arp_entries > 0u) {
                g_arp_stats.current_arp_entries--;
            }
            expired++;
        } else {
            g_arp_entries[i].age -= ticks;
        }
    }
    g_arp_stats.elapsed_seconds += ticks * 15u;
    g_mars_stats.elapsed_seconds += ticks * 15u;
    return expired;
}

/*
 * RFC 1577/2225 ATMARP_Request processor mirroring ArpSReqThread (arps.c).
 * Writes any Reply or NAK packet into g_reply_buf and returns its length via
 * atmarps_get_reply_len(). Return value is ARPS_ACT_*.
 */
static uint32_t g_reply_len = 0u;

WASM_EXPORT
uint32_t atmarps_get_reply_len(void) {
    return g_reply_len;
}

WASM_EXPORT
uint32_t atmarps_process_request(const uint8_t *pkt, uint32_t pkt_len, uint32_t vc_id) {
    uint32_t rc;
    uint32_t idx;
    uint32_t act = ARPS_ACT_DROP;

    g_reply_len = 0u;
    g_arp_stats.total_recv_pkts++;

    rc = atmarps_parse_packet(pkt, pkt_len);
    if (rc != ARPS_OK || g_parsed.opcode != ARPS_OP_REQUEST) {
        g_arp_stats.discarded_recv_pkts++;
        return ARPS_ACT_DROP;
    }

    if (g_parsed.src_ip == 0u || g_parsed.dst_ip == 0u) {
        g_arp_stats.discarded_recv_pkts++;
        return ARPS_ACT_DROP;
    }

    if (g_parsed.src_ip == g_parsed.dst_ip) {
        /* Registration / gratuitous ATMARP_Request */
        idx = find_arp_by_ip(g_parsed.src_ip);
        if (idx != ARPS_MAX_CACHE_ENTRIES &&
            !entry_addr_eq(&g_arp_entries[idx],
                           g_parsed.src_addr_type, g_parsed.src_addr_len, g_parsed.src_addr,
                           g_parsed.src_subaddr_type, g_parsed.src_subaddr_len, g_parsed.src_subaddr) &&
            g_arp_entries[idx].vc_id != 0u && g_arp_entries[idx].vc_id != vc_id) {
            /* Duplicate IP on another VC: reply with existing owner */
            g_reply_len = internal_build_packet(
                g_reply_buf, ARPS_MAX_PKT_LEN, ARPS_OP_REPLY,
                g_arp_entries[idx].addr_type, g_arp_entries[idx].addr_len, g_arp_entries[idx].addr,
                g_arp_entries[idx].subaddr_type, g_arp_entries[idx].subaddr_len, g_arp_entries[idx].subaddr,
                g_arp_entries[idx].ip_addr,
                g_parsed.src_addr_type, g_parsed.src_addr_len, g_parsed.src_addr,
                g_parsed.src_subaddr_type, g_parsed.src_subaddr_len, g_parsed.src_subaddr,
                g_parsed.src_ip);
            g_arp_stats.acks++;
            return ARPS_ACT_DUP_REPLY;
        }
        if (idx == ARPS_MAX_CACHE_ENTRIES || g_arp_entries[idx].vc_id == 0u ||
            g_arp_entries[idx].vc_id == vc_id) {
            rc = internal_add_or_update_arp(
                g_parsed.src_ip,
                g_parsed.src_addr_type, g_parsed.src_addr_len, g_parsed.src_addr,
                g_parsed.src_subaddr_type, g_parsed.src_subaddr_len, g_parsed.src_subaddr,
                vc_id);
            if (rc == ARPS_OK) {
                idx = find_arp_by_ip(g_parsed.src_ip);
                g_reply_len = internal_build_packet(
                    g_reply_buf, ARPS_MAX_PKT_LEN, ARPS_OP_REPLY,
                    g_arp_entries[idx].addr_type, g_arp_entries[idx].addr_len, g_arp_entries[idx].addr,
                    g_arp_entries[idx].subaddr_type, g_arp_entries[idx].subaddr_len, g_arp_entries[idx].subaddr,
                    g_arp_entries[idx].ip_addr,
                    g_parsed.src_addr_type, g_parsed.src_addr_len, g_parsed.src_addr,
                    g_parsed.src_subaddr_type, g_parsed.src_subaddr_len, g_parsed.src_subaddr,
                    g_parsed.src_ip);
                g_arp_stats.acks++;
                act = ARPS_ACT_REPLY;
            } else {
                g_reply_len = internal_build_packet(
                    g_reply_buf, ARPS_MAX_PKT_LEN, ARPS_OP_NAK,
                    g_parsed.src_addr_type, g_parsed.src_addr_len, g_parsed.src_addr,
                    g_parsed.src_subaddr_type, g_parsed.src_subaddr_len, g_parsed.src_subaddr,
                    g_parsed.src_ip,
                    g_parsed.dst_addr_type, g_parsed.dst_addr_len, g_parsed.dst_addr,
                    g_parsed.dst_subaddr_type, g_parsed.dst_subaddr_len, g_parsed.dst_subaddr,
                    g_parsed.dst_ip);
                g_arp_stats.naks++;
                act = ARPS_ACT_NAK;
            }
        }
        return act;
    }

    /* Normal query (src_ip != dst_ip) */
    idx = find_arp_by_ip(g_parsed.dst_ip);
    if (idx != ARPS_MAX_CACHE_ENTRIES) {
        g_reply_len = internal_build_packet(
            g_reply_buf, ARPS_MAX_PKT_LEN, ARPS_OP_REPLY,
            g_arp_entries[idx].addr_type, g_arp_entries[idx].addr_len, g_arp_entries[idx].addr,
            g_arp_entries[idx].subaddr_type, g_arp_entries[idx].subaddr_len, g_arp_entries[idx].subaddr,
            g_arp_entries[idx].ip_addr,
            g_parsed.src_addr_type, g_parsed.src_addr_len, g_parsed.src_addr,
            g_parsed.src_subaddr_type, g_parsed.src_subaddr_len, g_parsed.src_subaddr,
            g_parsed.src_ip);
        g_arp_stats.acks++;
        act = ARPS_ACT_REPLY;
    } else {
        g_reply_len = internal_build_packet(
            g_reply_buf, ARPS_MAX_PKT_LEN, ARPS_OP_NAK,
            g_parsed.src_addr_type, g_parsed.src_addr_len, g_parsed.src_addr,
            g_parsed.src_subaddr_type, g_parsed.src_subaddr_len, g_parsed.src_subaddr,
            g_parsed.src_ip,
            g_parsed.dst_addr_type, g_parsed.dst_addr_len, g_parsed.dst_addr,
            g_parsed.dst_subaddr_type, g_parsed.dst_subaddr_len, g_parsed.dst_subaddr,
            g_parsed.dst_ip);
        g_arp_stats.naks++;
        act = ARPS_ACT_NAK;
    }

    /* Learn or refresh source entry per RFC 1577 */
    idx = find_arp_by_ip(g_parsed.src_ip);
    if (idx == ARPS_MAX_CACHE_ENTRIES) {
        (void)internal_add_or_update_arp(
            g_parsed.src_ip,
            g_parsed.src_addr_type, g_parsed.src_addr_len, g_parsed.src_addr,
            g_parsed.src_subaddr_type, g_parsed.src_subaddr_len, g_parsed.src_subaddr,
            vc_id);
    } else if (entry_addr_eq(&g_arp_entries[idx],
                             g_parsed.src_addr_type, g_parsed.src_addr_len, g_parsed.src_addr,
                             g_parsed.src_subaddr_type, g_parsed.src_subaddr_len, g_parsed.src_subaddr) &&
               g_arp_entries[idx].vc_id == vc_id) {
        g_arp_entries[idx].age = ARPS_ARP_AGE;
    }

    return act;
}

/* --- Exported MARS / multicast entry helpers (mars.h / ioctl.h) --- */

WASM_EXPORT
uint32_t atmarps_mars_is_mcast_ip(uint32_t ip_addr) {
    return is_mcast_ip(ip_addr);
}

WASM_EXPORT
uint32_t atmarps_mars_join(uint32_t group_ip, uint32_t addr_type, uint32_t addr_len,
                           const uint8_t *addr, uint32_t mcs_served) {
    uint32_t gidx;
    uint32_t i;
    uint32_t free_m = ARPS_MAX_MARS_MEMBERS;

    g_mars_stats.total_joins++;
    if (!is_mcast_ip(group_ip)) {
        g_mars_stats.failed_joins++;
        return ARPS_ERR_NOT_MCAST;
    }
    if (addr == 0 || addr_len == 0u || addr_len > ARPS_ATM_ADDR_LEN) {
        g_mars_stats.failed_joins++;
        return ARPS_ERR_BAD_ARG;
    }
    gidx = find_mars_group(group_ip);
    if (gidx == ARPS_MAX_MARS_GROUPS) {
        gidx = find_mars_free();
        if (gidx == ARPS_MAX_MARS_GROUPS) {
            g_mars_stats.failed_joins++;
            return ARPS_ERR_FULL;
        }
        arps_zero((uint8_t *)&g_mars_groups[gidx], (uint32_t)sizeof(mars_group_t));
        g_mars_groups[gidx].in_use = 1u;
        g_mars_groups[gidx].group_ip = group_ip;
        g_mars_groups[gidx].flags = mcs_served ? ARPS_MARSENTRY_MCS_SERVED : 0u;
        g_mars_stats.current_groups++;
        if (g_mars_stats.current_groups > g_mars_stats.max_groups) {
            g_mars_stats.max_groups = g_mars_stats.current_groups;
        }
    }

    for (i = 0; i < ARPS_MAX_MARS_MEMBERS; i++) {
        if (g_mars_groups[gidx].members[i].in_use) {
            if ((uint32_t)g_mars_groups[gidx].members[i].addr_type == addr_type &&
                (uint32_t)g_mars_groups[gidx].members[i].addr_len == addr_len &&
                arps_eq(g_mars_groups[gidx].members[i].addr, addr, addr_len)) {
                g_mars_stats.duplicate_joins++;
                return ARPS_OK;
            }
        } else if (free_m == ARPS_MAX_MARS_MEMBERS) {
            free_m = i;
        }
    }
    if (free_m == ARPS_MAX_MARS_MEMBERS) {
        g_mars_stats.failed_joins++;
        return ARPS_ERR_FULL;
    }
    g_mars_groups[gidx].members[free_m].in_use = 1u;
    g_mars_groups[gidx].members[free_m].addr_type = (uint8_t)(addr_type & 1u);
    g_mars_groups[gidx].members[free_m].addr_len = (uint8_t)addr_len;
    arps_copy(g_mars_groups[gidx].members[free_m].addr, addr, addr_len);
    g_mars_groups[gidx].member_count++;
    if (g_mars_groups[gidx].member_count > g_mars_stats.max_addresses_per_group) {
        g_mars_stats.max_addresses_per_group = g_mars_groups[gidx].member_count;
    }
    g_csn++;
    return ARPS_OK;
}

WASM_EXPORT
uint32_t atmarps_mars_leave(uint32_t group_ip, uint32_t addr_type, uint32_t addr_len,
                            const uint8_t *addr) {
    uint32_t gidx;
    uint32_t i;

    g_mars_stats.total_leaves++;
    if (addr == 0 || addr_len == 0u || addr_len > ARPS_ATM_ADDR_LEN) {
        g_mars_stats.failed_leaves++;
        return ARPS_ERR_BAD_ARG;
    }
    gidx = find_mars_group(group_ip);
    if (gidx == ARPS_MAX_MARS_GROUPS) {
        g_mars_stats.failed_leaves++;
        return ARPS_ERR_NOT_FOUND;
    }
    for (i = 0; i < ARPS_MAX_MARS_MEMBERS; i++) {
        if (g_mars_groups[gidx].members[i].in_use &&
            (uint32_t)g_mars_groups[gidx].members[i].addr_type == addr_type &&
            (uint32_t)g_mars_groups[gidx].members[i].addr_len == addr_len &&
            arps_eq(g_mars_groups[gidx].members[i].addr, addr, addr_len)) {
            arps_zero((uint8_t *)&g_mars_groups[gidx].members[i], (uint32_t)sizeof(mars_member_t));
            g_mars_groups[gidx].member_count--;
            if (g_mars_groups[gidx].member_count == 0u) {
                arps_zero((uint8_t *)&g_mars_groups[gidx], (uint32_t)sizeof(mars_group_t));
                if (g_mars_stats.current_groups > 0u) {
                    g_mars_stats.current_groups--;
                }
            }
            g_csn++;
            return ARPS_OK;
        }
    }
    g_mars_stats.failed_leaves++;
    return ARPS_ERR_NOT_FOUND;
}

WASM_EXPORT
uint32_t atmarps_mars_query_group(uint32_t group_ip) {
    uint32_t gidx = find_mars_group(group_ip);
    if (gidx == ARPS_MAX_MARS_GROUPS) {
        return 0u;
    }
    return g_mars_groups[gidx].member_count;
}

WASM_EXPORT
uint32_t atmarps_mars_get_flags(uint32_t group_ip) {
    uint32_t gidx = find_mars_group(group_ip);
    if (gidx == ARPS_MAX_MARS_GROUPS) {
        return 0u;
    }
    return g_mars_groups[gidx].flags;
}

WASM_EXPORT
uint32_t atmarps_get_csn(void) {
    return g_csn;
}

/* --- Exported statistics (ARPS_IOCTL_QUERY_*_STATISTICS / RESET) --- */

WASM_EXPORT
uint32_t atmarps_get_stat(uint32_t stat_id) {
    switch (stat_id) {
        case 0u:  return g_arp_stats.elapsed_seconds;
        case 1u:  return g_arp_stats.total_recv_pkts;
        case 2u:  return g_arp_stats.discarded_recv_pkts;
        case 3u:  return g_arp_stats.current_arp_entries;
        case 4u:  return g_arp_stats.max_arp_entries;
        case 5u:  return g_arp_stats.acks;
        case 6u:  return g_arp_stats.naks;
        case 7u:  return g_mars_stats.current_groups;
        case 8u:  return g_mars_stats.max_groups;
        case 9u:  return g_mars_stats.total_joins;
        case 10u: return g_mars_stats.failed_joins;
        case 11u: return g_mars_stats.duplicate_joins;
        case 12u: return g_mars_stats.total_leaves;
        case 13u: return g_mars_stats.failed_leaves;
        case 14u: return g_mars_stats.max_addresses_per_group;
        case 15u: return ARPS_SIG_MARSENTRY;
        default:  return 0u;
    }
}

WASM_EXPORT
void atmarps_reset_stats(void) {
    uint32_t cur_arp = g_arp_stats.current_arp_entries;
    uint32_t cur_grp = g_mars_stats.current_groups;
    arps_zero((uint8_t *)&g_arp_stats, (uint32_t)sizeof(g_arp_stats));
    arps_zero((uint8_t *)&g_mars_stats, (uint32_t)sizeof(g_mars_stats));
    g_arp_stats.current_arp_entries = cur_arp;
    g_arp_stats.max_arp_entries = cur_arp;
    g_mars_stats.current_groups = cur_grp;
    g_mars_stats.max_groups = cur_grp;
}
