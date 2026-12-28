/*
 * NT 5.1 (Windows XP SP1) IP Multicast SNMP Subagent MIB (freestanding C->WASM)
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/net/rras/:
 *   ip/mcastmib/defs.h      IP_ADDRESS_LEN, IPMULTI_IF_CACHE_TIMEOUT,
 *                           CLOSEST_MEMBER_HOPS (undef), THREE_PHASE (undef),
 *                           ASN conversion macro semantics
 *   ip/mcastmib/mibentry.h  mi_* entry indices, ne_* and ni_* table counts
 *   ip/mcastmib/mibentry.c  ids_multicast (1.3.6.1.3.60.1.1), sub-OID arrays,
 *                           mib_multicast[], tbl_multicast[]
 *   ip/mcastmib/mibfuncs.h  buf_* and sav_* structures
 *   ip/mcastmib/mibfuncs.c  CACHE_SIZE, ROWSTATUS_ACTIVE, MCAST_IF_CONFIG,
 *                           GetCacheIdx, UpdateCacheInterfaceConfig,
 *                           AddCacheInterfaceConfig, SaveInterfaceConfig,
 *                           ForceGetCacheInterfaceConfig, GetInterfaceProtocol,
 *                           get_global, get_ipMRouteInterfaceEntry,
 *                           get_ipMRouteEntry, LocateMfeOif,
 *                           get_ipMRouteNextHopEntry,
 *                           set_ipMRouteScopeEntry, get_ipMRouteScopeEntry,
 *                           set_ipMRouteBoundaryEntry, get_ipMRouteBoundaryEntry
 *   public/sdk/inc/iprtrmib.h
 *                           IPRTRMGR_PID, MCAST_MFE, MCAST_MFE_STATS,
 *                           MCAST_IF_ENTRY, MCAST_GLOBAL, MCAST_BOUNDARY,
 *                           MCAST_SCOPE, MCAST_MFE_STATS_EX, MAX_SCOPE_NAME_LEN
 *
 * Freestanding wasm32 rules:
 *   - uint8_t / uint32_t for all exported parameters (no signext i8)
 *   - static byte loops instead of memcpy / memset / struct copies
 *   - static storage only (no heap, avoid 64 KiB wasm32 stack pressure)
 *   - no 64-bit multiplies (avoid __multi3)
 *   - IPv4 uint32_t values are in network byte order (octet 0 in bits 0..7,
 *     octet 1 in bits 8..15, octet 2 in bits 16..23, octet 3 in bits 24..31
 *     on little-endian wasm32), converted with ntohl_u32() before range or
 *     lexicographical comparisons.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* SNMP MIB action and status codes (snmpexts.h / mibfuncs.c)                */
/* ------------------------------------------------------------------------- */

#define MIB_ACTION_GET                  0u
#define MIB_ACTION_GETFIRST             1u
#define MIB_ACTION_GETNEXT              2u
#define MIB_ACTION_VALIDATE             3u
#define MIB_ACTION_SET                  4u
#define MIB_ACTION_CLEANUP              5u

#define MIB_S_SUCCESS                   0u
#define MIB_S_NO_MORE_ENTRIES           1u
#define MIB_S_ENTRY_NOT_FOUND           2u
#define MIB_S_INVALID_PARAMETER         3u
#define MIB_S_NOT_SUPPORTED             4u
#define MIB_S_TABLE_FULL                5u

/* ASN type tags (snmp.h / defs.h) */
#define MCAST_ASN_NONE                  0u
#define MCAST_ASN_INTEGER               2u
#define MCAST_ASN_OCTETSTRING           4u
#define MCAST_ASN_IPADDRESS             0x40u
#define MCAST_ASN_COUNTER               0x41u
#define MCAST_ASN_TIMETICKS             0x43u

/* Access flags matching MIB_* macros in mibentry.c */
#define MCAST_ACCESS_NONE               0u
#define MCAST_ACCESS_NA                 1u /* not-accessible (index) */
#define MCAST_ACCESS_RO                 2u /* read-only */
#define MCAST_ACCESS_AC                 3u /* accessible-for-notify / create index */
#define MCAST_ACCESS_RW                 4u /* read-write / read-create */

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants (defs.h, mibfuncs.c, public/sdk/inc/iprtrmib.h)          */
/* ------------------------------------------------------------------------- */

#define IP_ADDRESS_LEN                  4u     /* defs.h */
#define IPMULTI_IF_CACHE_TIMEOUT        1000u  /* defs.h: (1 * 1000) ms */
#define CACHE_SIZE                      100u   /* mibfuncs.c */
#define ROWSTATUS_ACTIVE                1u     /* mibfuncs.c */
#define ROWSTATUS_NOT_IN_SERVICE        2u
#define ROWSTATUS_NOT_READY             3u
#define ROWSTATUS_CREATE_AND_GO         4u
#define ROWSTATUS_CREATE_AND_WAIT       5u
#define ROWSTATUS_DESTROY               6u

#define MAX_SCOPE_NAME_LEN              255u   /* iprtrmib.h */
#define IPRTRMGR_PID                    10000u /* iprtrmib.h */

/* iprtrmib.h exported MIB variable IDs */
#define MCAST_MFE                       18u
#define MCAST_MFE_STATS                 19u
#define MCAST_IF_ENTRY                  23u
#define MCAST_GLOBAL                    24u
#define MCAST_BOUNDARY                  26u
#define MCAST_SCOPE                     27u
#define MCAST_MFE_STATS_EX              35u

/* RFC 2932 ipMRouteEnable values */
#define MROUTE_ENABLE_ENABLED           1u
#define MROUTE_ENABLE_DISABLED          2u

/* RFC 2932 ipMRouteNextHopState value used in get_ipMRouteNextHopEntry */
#define MROUTE_NEXTHOP_STATE_PRUNED     1u
#define MROUTE_NEXTHOP_STATE_FORWARDING 2u

/* Table IDs for metadata queries */
#define TBL_IPMROUTE                    0u
#define TBL_IPMROUTE_NEXTHOP            1u
#define TBL_IPMROUTE_INTERFACE          2u
#define TBL_IPMROUTE_BOUNDARY           3u
#define TBL_IPMROUTE_SCOPE              4u
#define TBL_COUNT                       5u

/* Table column / index counts (ip/mcastmib/mibentry.h, CLOSEST_MEMBER_HOPS undef) */
#define ne_ipMRouteEntry                14u
#define ni_ipMRouteEntry                3u
#define ne_ipMRouteNextHopEntry         10u
#define ni_ipMRouteNextHopEntry         5u
#define ne_ipMRouteInterfaceEntry       6u
#define ni_ipMRouteInterfaceEntry       1u
#define ne_ipMRouteBoundaryEntry        4u
#define ni_ipMRouteBoundaryEntry        3u
#define ne_ipMRouteScopeEntry           4u
#define ni_ipMRouteScopeEntry           2u

/* Static table capacities */
#define MAX_MROUTE_ENTRIES              16u
#define MAX_OIF_PER_MFE                 4u
#define MAX_IF_ENTRIES                  16u
#define MAX_BOUNDARY_ENTRIES            16u
#define MAX_SCOPE_ENTRIES               16u
#define SCRATCH_BUF_SIZE                320u

/* Partial-index bitmask for mcastmib_mroute_get */
#define MROUTE_PART_GROUP               0x01u
#define MROUTE_PART_SOURCE              0x02u
#define MROUTE_PART_MASK                0x04u
#define MROUTE_PART_ALL                 0x07u

/* ------------------------------------------------------------------------- */
/* MIB entry indices (mi_* from ip/mcastmib/mibentry.h)                      */
/* ------------------------------------------------------------------------- */

#define mi_ipMRouteEnable                       0u
#define mi_ipMRouteTable                        1u
#define mi_ipMRouteEntry                        2u
#define mi_ipMRouteGroup                        3u
#define mi_ipMRouteSource                       4u
#define mi_ipMRouteSourceMask                   5u
#define mi_ipMRouteUpstreamNeighbor             6u
#define mi_ipMRouteInIfIndex                    7u
#define mi_ipMRouteUpTime                       8u
#define mi_ipMRouteExpiryTime                   9u
#define mi_ipMRoutePkts                         10u
#define mi_ipMRouteDifferentInIfPackets         11u
#define mi_ipMRouteOctets                       12u
#define mi_ipMRouteProtocol                     13u
#define mi_ipMRouteRtProto                      14u
#define mi_ipMRouteRtAddress                    15u
#define mi_ipMRouteRtMask                       16u

#define mi_ipMRouteNextHopTable                 17u
#define mi_ipMRouteNextHopEntry                 18u
#define mi_ipMRouteNextHopGroup                 19u
#define mi_ipMRouteNextHopSource                20u
#define mi_ipMRouteNextHopSourceMask            21u
#define mi_ipMRouteNextHopIfIndex               22u
#define mi_ipMRouteNextHopAddress               23u
#define mi_ipMRouteNextHopState                 24u
#define mi_ipMRouteNextHopUpTime                25u
#define mi_ipMRouteNextHopExpiryTime            26u
#define mi_ipMRouteNextHopProtocol              27u
#define mi_ipMRouteNextHopPkts                  28u

#define mi_ipMRouteInterfaceTable               29u
#define mi_ipMRouteInterfaceEntry               30u
#define mi_ipMRouteInterfaceIfIndex             31u
#define mi_ipMRouteInterfaceTtl                 32u
#define mi_ipMRouteInterfaceProtocol            33u
#define mi_ipMRouteInterfaceRateLimit           34u
#define mi_ipMRouteInterfaceInMcastOctets       35u
#define mi_ipMRouteInterfaceOutMcastOctets      36u

#define mi_ipMRouteBoundaryTable                37u
#define mi_ipMRouteBoundaryEntry                38u
#define mi_ipMRouteBoundaryIfIndex              39u
#define mi_ipMRouteBoundaryAddress              40u
#define mi_ipMRouteBoundaryAddressMask          41u
#define mi_ipMRouteBoundaryStatus               42u

#define mi_ipMRouteScopeTable                   43u
#define mi_ipMRouteScopeEntry                   44u
#define mi_ipMRouteScopeAddress                 45u
#define mi_ipMRouteScopeAddressMask             46u
#define mi_ipMRouteScopeName                    47u
#define mi_ipMRouteScopeStatus                  48u
#define MIB_MULTICAST_ENTRY_COUNT               49u

/* ------------------------------------------------------------------------- */
/* Static OID descriptors from ip/mcastmib/mibentry.c                        */
/* ------------------------------------------------------------------------- */

/* static UINT ids_multicast[] = {1,3,6,1,3,60,1,1}; */
static const uint32_t g_ids_multicast[8] = { 1u, 3u, 6u, 1u, 3u, 60u, 1u, 1u };

typedef struct {
    uint8_t  len;
    uint8_t  asn_type;
    uint8_t  access;
    uint8_t  subid[3];
} McastOidDesc;

static const McastOidDesc g_mib_entries[MIB_MULTICAST_ENTRY_COUNT] = {
    /*  0: ipMRouteEnable */                  { 2u, MCAST_ASN_INTEGER,     MCAST_ACCESS_RO,   { 1u, 0u, 0u } },
    /*  1: ipMRouteTable */                   { 1u, MCAST_ASN_NONE,        MCAST_ACCESS_NONE, { 2u, 0u, 0u } },
    /*  2: ipMRouteEntry */                   { 2u, MCAST_ASN_NONE,        MCAST_ACCESS_NONE, { 2u, 1u, 0u } },
    /*  3: ipMRouteGroup */                   { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_NA,   { 2u, 1u, 1u } },
    /*  4: ipMRouteSource */                  { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_NA,   { 2u, 1u, 2u } },
    /*  5: ipMRouteSourceMask */              { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_NA,   { 2u, 1u, 3u } },
    /*  6: ipMRouteUpstreamNeighbor */        { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_RO,   { 2u, 1u, 4u } },
    /*  7: ipMRouteInIfIndex */               { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_RO,   { 2u, 1u, 5u } },
    /*  8: ipMRouteUpTime */                  { 3u, MCAST_ASN_TIMETICKS,   MCAST_ACCESS_RO,   { 2u, 1u, 6u } },
    /*  9: ipMRouteExpiryTime */              { 3u, MCAST_ASN_TIMETICKS,   MCAST_ACCESS_RO,   { 2u, 1u, 7u } },
    /* 10: ipMRoutePkts */                    { 3u, MCAST_ASN_COUNTER,     MCAST_ACCESS_RO,   { 2u, 1u, 8u } },
    /* 11: ipMRouteDifferentInIfPackets */    { 3u, MCAST_ASN_COUNTER,     MCAST_ACCESS_RO,   { 2u, 1u, 9u } },
    /* 12: ipMRouteOctets */                  { 3u, MCAST_ASN_COUNTER,     MCAST_ACCESS_RO,   { 2u, 1u, 10u } },
    /* 13: ipMRouteProtocol */                { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_RO,   { 2u, 1u, 11u } },
    /* 14: ipMRouteRtProto */                 { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_RO,   { 2u, 1u, 12u } },
    /* 15: ipMRouteRtAddress */               { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_RO,   { 2u, 1u, 13u } },
    /* 16: ipMRouteRtMask */                  { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_RO,   { 2u, 1u, 14u } },

    /* 17: ipMRouteNextHopTable */            { 1u, MCAST_ASN_NONE,        MCAST_ACCESS_NONE, { 3u, 0u, 0u } },
    /* 18: ipMRouteNextHopEntry */            { 2u, MCAST_ASN_NONE,        MCAST_ACCESS_NONE, { 3u, 1u, 0u } },
    /* 19: ipMRouteNextHopGroup */            { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_NA,   { 3u, 1u, 1u } },
    /* 20: ipMRouteNextHopSource */           { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_NA,   { 3u, 1u, 2u } },
    /* 21: ipMRouteNextHopSourceMask */       { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_NA,   { 3u, 1u, 3u } },
    /* 22: ipMRouteNextHopIfIndex */          { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_NA,   { 3u, 1u, 4u } },
    /* 23: ipMRouteNextHopAddress */          { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_NA,   { 3u, 1u, 5u } },
    /* 24: ipMRouteNextHopState */            { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_RO,   { 3u, 1u, 6u } },
    /* 25: ipMRouteNextHopUpTime */           { 3u, MCAST_ASN_TIMETICKS,   MCAST_ACCESS_RO,   { 3u, 1u, 7u } },
    /* 26: ipMRouteNextHopExpiryTime */       { 3u, MCAST_ASN_TIMETICKS,   MCAST_ACCESS_RO,   { 3u, 1u, 8u } },
    /* 27: ipMRouteNextHopProtocol (subid 10, CLOSEST_MEMBER_HOPS undef) */
                                              { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_RO,   { 3u, 1u, 10u } },
    /* 28: ipMRouteNextHopPkts */             { 3u, MCAST_ASN_COUNTER,     MCAST_ACCESS_RO,   { 3u, 1u, 11u } },

    /* 29: ipMRouteInterfaceTable */          { 1u, MCAST_ASN_NONE,        MCAST_ACCESS_NONE, { 4u, 0u, 0u } },
    /* 30: ipMRouteInterfaceEntry */          { 2u, MCAST_ASN_NONE,        MCAST_ACCESS_NONE, { 4u, 1u, 0u } },
    /* 31: ipMRouteInterfaceIfIndex */        { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_NA,   { 4u, 1u, 1u } },
    /* 32: ipMRouteInterfaceTtl */            { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_RO,   { 4u, 1u, 2u } },
    /* 33: ipMRouteInterfaceProtocol */       { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_RO,   { 4u, 1u, 3u } },
    /* 34: ipMRouteInterfaceRateLimit */      { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_RO,   { 4u, 1u, 4u } },
    /* 35: ipMRouteInterfaceInMcastOctets */  { 3u, MCAST_ASN_COUNTER,     MCAST_ACCESS_RO,   { 4u, 1u, 5u } },
    /* 36: ipMRouteInterfaceOutMcastOctets */ { 3u, MCAST_ASN_COUNTER,     MCAST_ACCESS_RO,   { 4u, 1u, 6u } },

    /* 37: ipMRouteBoundaryTable */           { 1u, MCAST_ASN_NONE,        MCAST_ACCESS_NONE, { 5u, 0u, 0u } },
    /* 38: ipMRouteBoundaryEntry */           { 2u, MCAST_ASN_NONE,        MCAST_ACCESS_NONE, { 5u, 1u, 0u } },
    /* 39: ipMRouteBoundaryIfIndex */         { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_AC,   { 5u, 1u, 1u } },
    /* 40: ipMRouteBoundaryAddress */         { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_AC,   { 5u, 1u, 2u } },
    /* 41: ipMRouteBoundaryAddressMask */     { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_AC,   { 5u, 1u, 3u } },
    /* 42: ipMRouteBoundaryStatus */          { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_RW,   { 5u, 1u, 4u } },

    /* 43: ipMRouteScopeTable */              { 1u, MCAST_ASN_NONE,        MCAST_ACCESS_NONE, { 6u, 0u, 0u } },
    /* 44: ipMRouteScopeEntry */              { 2u, MCAST_ASN_NONE,        MCAST_ACCESS_NONE, { 6u, 1u, 0u } },
    /* 45: ipMRouteScopeAddress */            { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_AC,   { 6u, 1u, 1u } },
    /* 46: ipMRouteScopeAddressMask */        { 3u, MCAST_ASN_IPADDRESS,   MCAST_ACCESS_AC,   { 6u, 1u, 2u } },
    /* 47: ipMRouteScopeName (0..255) */      { 3u, MCAST_ASN_OCTETSTRING, MCAST_ACCESS_RW,   { 6u, 1u, 3u } },
    /* 48: ipMRouteScopeStatus */             { 3u, MCAST_ASN_INTEGER,     MCAST_ACCESS_RW,   { 6u, 1u, 4u } }
};

/* ------------------------------------------------------------------------- */
/* Static table storage (no heap, no large stack locals)                     */
/* ------------------------------------------------------------------------- */

/* MCAST_IF_CONFIG cache slot (ip/mcastmib/mibfuncs.c) */
typedef struct {
    uint8_t  valid;
    uint32_t if_index;
    uint32_t protocol;
    uint32_t timestamp_ms;
} McastIfConfigCache;

/* MIB_IPMCAST_IF_ENTRY (iprtrmib.h) */
typedef struct {
    uint8_t  used;
    uint32_t if_index;
    uint32_t ttl;
    uint32_t protocol;
    uint32_t rate_limit;
    uint32_t in_mcast_octets;
    uint32_t out_mcast_octets;
} McastIfRow;

/* MIB_IPMCAST_OIF_STATS (iprtrmib.h) */
typedef struct {
    uint8_t  used;
    uint32_t out_if_index;
    uint32_t next_hop_addr;
    uint32_t out_packets;
} McastOifRow;

/* MIB_IPMCAST_MFE_STATS (iprtrmib.h) */
typedef struct {
    uint8_t     used;
    uint32_t    group;
    uint32_t    source;
    uint32_t    src_mask;
    uint32_t    up_strm_ngbr;
    uint32_t    in_if_index;
    uint32_t    up_time;
    uint32_t    expiry_time;
    uint32_t    in_pkts;
    uint32_t    pkts_different_if;
    uint32_t    in_octets;
    uint32_t    route_protocol;
    uint32_t    route_network;
    uint32_t    route_mask;
    uint32_t    oif_count;
    McastOifRow oifs[MAX_OIF_PER_MFE];
} McastMfeRow;

/* MIB_IPMCAST_BOUNDARY (iprtrmib.h) */
typedef struct {
    uint8_t  used;
    uint32_t if_index;
    uint32_t group_addr;
    uint32_t group_mask;
    uint32_t status;
} McastBoundaryRow;

/* MIB_IPMCAST_SCOPE (iprtrmib.h) */
typedef struct {
    uint8_t  used;
    uint32_t group_addr;
    uint32_t group_mask;
    uint32_t status;
    uint32_t name_len;
    uint8_t  name[MAX_SCOPE_NAME_LEN + 1u];
} McastScopeRow;

static uint32_t           g_mroute_enable;
static McastIfConfigCache g_if_cache[CACHE_SIZE];
static McastIfRow         g_if_table[MAX_IF_ENTRIES];
static McastMfeRow        g_mroute_table[MAX_MROUTE_ENTRIES];
static McastBoundaryRow   g_boundary_table[MAX_BOUNDARY_ENTRIES];
static McastScopeRow      g_scope_table[MAX_SCOPE_ENTRIES];
static uint8_t            g_scratch_buf[SCRATCH_BUF_SIZE];

/* ------------------------------------------------------------------------- */
/* Freestanding byte/IP helpers (no libc memcpy/memset)                      */
/* ------------------------------------------------------------------------- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t ntohl_u32(uint32_t v) {
    return ((v & 0x000000FFu) << 24) |
           ((v & 0x0000FF00u) << 8)  |
           ((v & 0x00FF0000u) >> 8)  |
           ((v & 0xFF000000u) >> 24);
}

static uint32_t cmp_u32(uint32_t a, uint32_t b) {
    if (a < b) return 0u;
    if (a > b) return 2u;
    return 1u;
}

static uint32_t cmp_ip(uint32_t a_net, uint32_t b_net) {
    return cmp_u32(ntohl_u32(a_net), ntohl_u32(b_net));
}

static uint32_t cmp_mfe_key(
    uint32_t g1, uint32_t s1, uint32_t m1,
    uint32_t g2, uint32_t s2, uint32_t m2
) {
    uint32_t c = cmp_ip(g1, g2);
    if (c != 1u) return c;
    c = cmp_ip(s1, s2);
    if (c != 1u) return c;
    return cmp_ip(m1, m2);
}

static uint32_t cmp_nexthop_key(
    uint32_t g1, uint32_t s1, uint32_t m1, uint32_t i1, uint32_t a1,
    uint32_t g2, uint32_t s2, uint32_t m2, uint32_t i2, uint32_t a2
) {
    uint32_t c = cmp_mfe_key(g1, s1, m1, g2, s2, m2);
    if (c != 1u) return c;
    c = cmp_u32(i1, i2);
    if (c != 1u) return c;
    return cmp_ip(a1, a2);
}

static uint32_t cmp_boundary_key(
    uint32_t i1, uint32_t a1, uint32_t m1,
    uint32_t i2, uint32_t a2, uint32_t m2
) {
    uint32_t c = cmp_u32(i1, i2);
    if (c != 1u) return c;
    c = cmp_ip(a1, a2);
    if (c != 1u) return c;
    return cmp_ip(m1, m2);
}

static uint32_t cmp_scope_key(
    uint32_t a1, uint32_t m1,
    uint32_t a2, uint32_t m2
) {
    uint32_t c = cmp_ip(a1, a2);
    if (c != 1u) return c;
    return cmp_ip(m1, m2);
}

/* ------------------------------------------------------------------------- */
/* Interface config cache helpers (ip/mcastmib/mibfuncs.c)                   */
/* ------------------------------------------------------------------------- */

static int32_t get_cache_idx(uint32_t if_index) {
    uint32_t i;
    for (i = 0u; i < CACHE_SIZE; i++) {
        if (g_if_cache[i].valid && g_if_cache[i].if_index == if_index) {
            return (int32_t)i;
        }
    }
    return -1;
}

static void save_interface_config(uint32_t if_index, uint32_t protocol, uint32_t now_ms) {
    int32_t idx = get_cache_idx(if_index);
    uint32_t target;

    if (idx >= 0) {
        target = (uint32_t)idx;
    } else {
        uint32_t i;
        uint32_t best = 0u;
        uint8_t found_empty = 0u;
        for (i = 0u; i < CACHE_SIZE; i++) {
            if (!g_if_cache[i].valid) {
                best = i;
                found_empty = 1u;
                break;
            }
            if (g_if_cache[i].timestamp_ms < g_if_cache[best].timestamp_ms) {
                best = i;
            }
        }
        (void)found_empty;
        target = best;
    }

    g_if_cache[target].valid = 1u;
    g_if_cache[target].if_index = if_index;
    g_if_cache[target].protocol = protocol;
    g_if_cache[target].timestamp_ms = now_ms;
}

static uint32_t get_interface_protocol(uint32_t if_index, uint32_t now_ms) {
    int32_t ci = get_cache_idx(if_index);
    uint32_t i;

    /* ForceGetCacheInterfaceConfig: consult cache within IPMULTI_IF_CACHE_TIMEOUT */
    if (ci >= 0 && (now_ms - g_if_cache[ci].timestamp_ms) < IPMULTI_IF_CACHE_TIMEOUT) {
        return g_if_cache[ci].protocol;
    }

    /* Cache miss: look up in interface table and refresh cache */
    for (i = 0u; i < MAX_IF_ENTRIES; i++) {
        if (g_if_table[i].used && g_if_table[i].if_index == if_index) {
            save_interface_config(g_if_table[i].if_index, g_if_table[i].protocol, now_ms);
            return g_if_table[i].protocol;
        }
    }
    return 0u;
}

/* ------------------------------------------------------------------------- */
/* Exported initialization and scratch buffer                                */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t mcastmib_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch_buf[0];
}

WASM_EXPORT
void mcastmib_reset(void) {
    g_mroute_enable = MROUTE_ENABLE_ENABLED;
    zero_bytes((uint8_t *)g_if_cache, (uint32_t)sizeof(g_if_cache));
    zero_bytes((uint8_t *)g_if_table, (uint32_t)sizeof(g_if_table));
    zero_bytes((uint8_t *)g_mroute_table, (uint32_t)sizeof(g_mroute_table));
    zero_bytes((uint8_t *)g_boundary_table, (uint32_t)sizeof(g_boundary_table));
    zero_bytes((uint8_t *)g_scope_table, (uint32_t)sizeof(g_scope_table));
    zero_bytes(g_scratch_buf, SCRATCH_BUF_SIZE);
}

/* ------------------------------------------------------------------------- */
/* Exported OID & metadata accessors (mibentry.h / mibentry.c / iprtrmib.h)  */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t mcastmib_get_root_oid(uint32_t *out, uint32_t max_len) {
    uint32_t i;
    if (!out || max_len < 8u) return 0u;
    for (i = 0u; i < 8u; i++) {
        out[i] = g_ids_multicast[i];
    }
    return 8u;
}

WASM_EXPORT
uint32_t mcastmib_get_entry_count(void) {
    return MIB_MULTICAST_ENTRY_COUNT;
}

WASM_EXPORT
uint32_t mcastmib_get_entry_oid(uint32_t mi, uint32_t *out, uint32_t max_len) {
    uint32_t i;
    if (mi >= MIB_MULTICAST_ENTRY_COUNT) return 0u;
    if (!out || max_len < g_mib_entries[mi].len) return 0u;
    for (i = 0u; i < g_mib_entries[mi].len; i++) {
        out[i] = g_mib_entries[mi].subid[i];
    }
    return g_mib_entries[mi].len;
}

WASM_EXPORT
uint32_t mcastmib_get_entry_asn_type(uint32_t mi) {
    if (mi >= MIB_MULTICAST_ENTRY_COUNT) return MCAST_ASN_NONE;
    return g_mib_entries[mi].asn_type;
}

WASM_EXPORT
uint32_t mcastmib_get_entry_access(uint32_t mi) {
    if (mi >= MIB_MULTICAST_ENTRY_COUNT) return MCAST_ACCESS_NONE;
    return g_mib_entries[mi].access;
}

WASM_EXPORT
uint32_t mcastmib_get_table_cols(uint32_t tbl) {
    switch (tbl) {
    case TBL_IPMROUTE:           return ne_ipMRouteEntry;
    case TBL_IPMROUTE_NEXTHOP:   return ne_ipMRouteNextHopEntry;
    case TBL_IPMROUTE_INTERFACE: return ne_ipMRouteInterfaceEntry;
    case TBL_IPMROUTE_BOUNDARY:  return ne_ipMRouteBoundaryEntry;
    case TBL_IPMROUTE_SCOPE:     return ne_ipMRouteScopeEntry;
    default:                     return 0u;
    }
}

WASM_EXPORT
uint32_t mcastmib_get_table_index_cols(uint32_t tbl) {
    switch (tbl) {
    case TBL_IPMROUTE:           return ni_ipMRouteEntry;
    case TBL_IPMROUTE_NEXTHOP:   return ni_ipMRouteNextHopEntry;
    case TBL_IPMROUTE_INTERFACE: return ni_ipMRouteInterfaceEntry;
    case TBL_IPMROUTE_BOUNDARY:  return ni_ipMRouteBoundaryEntry;
    case TBL_IPMROUTE_SCOPE:     return ni_ipMRouteScopeEntry;
    default:                     return 0u;
    }
}

WASM_EXPORT
uint32_t mcastmib_get_var_id(uint32_t which) {
    switch (which) {
    case 0u: return MCAST_MFE;
    case 1u: return MCAST_MFE_STATS;
    case 2u: return MCAST_IF_ENTRY;
    case 3u: return MCAST_GLOBAL;
    case 4u: return MCAST_BOUNDARY;
    case 5u: return MCAST_SCOPE;
    case 6u: return MCAST_MFE_STATS_EX;
    case 7u: return IPRTRMGR_PID;
    default: return 0u;
    }
}

WASM_EXPORT
uint32_t mcastmib_get_mib_constant(uint32_t which) {
    switch (which) {
    case 0u: return IP_ADDRESS_LEN;
    case 1u: return IPMULTI_IF_CACHE_TIMEOUT;
    case 2u: return CACHE_SIZE;
    case 3u: return MAX_SCOPE_NAME_LEN;
    case 4u: return ROWSTATUS_ACTIVE;
    case 5u: return TBL_COUNT;
    default: return 0u;
    }
}

/* ------------------------------------------------------------------------- */
/* Exported validators (set_ipMRouteScopeEntry / BoundaryEntry / RFC 2932)   */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t mcastmib_in_multicast(uint32_t ip_net) {
    /* IN_MULTICAST(ntohl(addr)): class D 224.0.0.0/4 */
    uint32_t h = ntohl_u32(ip_net);
    return ((h & 0xF0000000u) == 0xE0000000u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t mcastmib_validate_addr_mask(uint32_t addr_net, uint32_t mask_net) {
    /* Mirrors set_ipMRouteScopeEntry & set_ipMRouteBoundaryEntry in mibfuncs.c */
    if ((addr_net & mask_net) != addr_net) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (!mcastmib_in_multicast(addr_net)) {
        return MIB_S_INVALID_PARAMETER;
    }
    return MIB_S_SUCCESS;
}

WASM_EXPORT
uint32_t mcastmib_validate_enable(uint32_t val) {
    if (val == MROUTE_ENABLE_ENABLED || val == MROUTE_ENABLE_DISABLED) {
        return MIB_S_SUCCESS;
    }
    return MIB_S_INVALID_PARAMETER;
}

WASM_EXPORT
uint32_t mcastmib_validate_row_status(uint32_t status) {
    if (status == 0u || (status >= ROWSTATUS_ACTIVE && status <= ROWSTATUS_DESTROY)) {
        return MIB_S_SUCCESS;
    }
    return MIB_S_INVALID_PARAMETER;
}

WASM_EXPORT
uint32_t mcastmib_validate_scope_name(const uint8_t *name, uint32_t len) {
    uint32_t i;
    if (len > MAX_SCOPE_NAME_LEN) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (len > 0u && !name) {
        return MIB_S_INVALID_PARAMETER;
    }
    for (i = 0u; i < len; i++) {
        if (name[i] == 0u) {
            return MIB_S_INVALID_PARAMETER;
        }
    }
    return MIB_S_SUCCESS;
}

/* ------------------------------------------------------------------------- */
/* Global group (get_global / set_global)                                    */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t mcastmib_get_global_enable(uint32_t action_id, uint32_t *out_enable) {
    if (!out_enable) return MIB_S_INVALID_PARAMETER;
    if (action_id != MIB_ACTION_GET &&
        action_id != MIB_ACTION_GETFIRST &&
        action_id != MIB_ACTION_GETNEXT) {
        return MIB_S_INVALID_PARAMETER;
    }
    *out_enable = g_mroute_enable;
    return MIB_S_SUCCESS;
}

WASM_EXPORT
uint32_t mcastmib_set_global_enable(uint32_t action_id, uint32_t val) {
    if (action_id == MIB_ACTION_VALIDATE) {
        return mcastmib_validate_enable(val);
    }
    if (action_id == MIB_ACTION_SET) {
        if (mcastmib_validate_enable(val) != MIB_S_SUCCESS) {
            return MIB_S_INVALID_PARAMETER;
        }
        g_mroute_enable = val;
        return MIB_S_SUCCESS;
    }
    if (action_id == MIB_ACTION_CLEANUP) {
        return MIB_S_SUCCESS;
    }
    return MIB_S_INVALID_PARAMETER;
}

/* ------------------------------------------------------------------------- */
/* Interface Table & cache (get_ipMRouteInterfaceEntry / MCAST_IF_CONFIG)    */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t mcastmib_if_count(void) {
    uint32_t i, n = 0u;
    for (i = 0u; i < MAX_IF_ENTRIES; i++) {
        if (g_if_table[i].used) n++;
    }
    return n;
}

WASM_EXPORT
uint32_t mcastmib_if_cache_count(void) {
    uint32_t i, n = 0u;
    for (i = 0u; i < CACHE_SIZE; i++) {
        if (g_if_cache[i].valid) n++;
    }
    return n;
}

WASM_EXPORT
uint32_t mcastmib_if_cache_lookup(uint32_t if_index, uint32_t now_ms, uint32_t *out_proto) {
    int32_t ci = get_cache_idx(if_index);
    if (ci < 0) return MIB_S_ENTRY_NOT_FOUND;
    if ((now_ms - g_if_cache[ci].timestamp_ms) >= IPMULTI_IF_CACHE_TIMEOUT) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    if (out_proto) *out_proto = g_if_cache[ci].protocol;
    return MIB_S_SUCCESS;
}

WASM_EXPORT
uint32_t mcastmib_if_add(
    uint32_t if_index,
    uint32_t ttl,
    uint32_t protocol,
    uint32_t rate_limit,
    uint32_t in_octets,
    uint32_t out_octets
) {
    uint32_t i;
    int32_t free_idx = -1;
    if (if_index == 0u || ttl > 255u) {
        return MIB_S_INVALID_PARAMETER;
    }
    for (i = 0u; i < MAX_IF_ENTRIES; i++) {
        if (g_if_table[i].used && g_if_table[i].if_index == if_index) {
            g_if_table[i].ttl = ttl;
            g_if_table[i].protocol = protocol;
            g_if_table[i].rate_limit = rate_limit;
            g_if_table[i].in_mcast_octets = in_octets;
            g_if_table[i].out_mcast_octets = out_octets;
            return MIB_S_SUCCESS;
        }
        if (!g_if_table[i].used && free_idx < 0) {
            free_idx = (int32_t)i;
        }
    }
    if (free_idx < 0) return MIB_S_TABLE_FULL;
    g_if_table[free_idx].used = 1u;
    g_if_table[free_idx].if_index = if_index;
    g_if_table[free_idx].ttl = ttl;
    g_if_table[free_idx].protocol = protocol;
    g_if_table[free_idx].rate_limit = rate_limit;
    g_if_table[free_idx].in_mcast_octets = in_octets;
    g_if_table[free_idx].out_mcast_octets = out_octets;
    return MIB_S_SUCCESS;
}

/* out_row[6]: ifIndex, ttl, protocol, rateLimit, inMcastOctets, outMcastOctets */
WASM_EXPORT
uint32_t mcastmib_if_get(
    uint32_t action_id,
    uint32_t if_index,
    uint32_t now_ms,
    uint32_t *out_row
) {
    uint32_t i;
    int32_t best = -1;

    if (!out_row) return MIB_S_INVALID_PARAMETER;

    if (action_id == MIB_ACTION_GET) {
        for (i = 0u; i < MAX_IF_ENTRIES; i++) {
            if (g_if_table[i].used && g_if_table[i].if_index == if_index) {
                best = (int32_t)i;
                break;
            }
        }
        if (best < 0) return MIB_S_NO_MORE_ENTRIES;
    } else if (action_id == MIB_ACTION_GETFIRST) {
        for (i = 0u; i < MAX_IF_ENTRIES; i++) {
            if (!g_if_table[i].used) continue;
            if (best < 0 || g_if_table[i].if_index < g_if_table[best].if_index) {
                best = (int32_t)i;
            }
        }
        if (best < 0) return MIB_S_NO_MORE_ENTRIES;
    } else if (action_id == MIB_ACTION_GETNEXT) {
        for (i = 0u; i < MAX_IF_ENTRIES; i++) {
            if (!g_if_table[i].used) continue;
            if (g_if_table[i].if_index <= if_index) continue;
            if (best < 0 || g_if_table[i].if_index < g_if_table[best].if_index) {
                best = (int32_t)i;
            }
        }
        if (best < 0) return MIB_S_NO_MORE_ENTRIES;
    } else {
        return MIB_S_INVALID_PARAMETER;
    }

    save_interface_config(
        g_if_table[best].if_index,
        g_if_table[best].protocol,
        now_ms
    );

    out_row[0] = g_if_table[best].if_index;
    out_row[1] = g_if_table[best].ttl;
    out_row[2] = g_if_table[best].protocol;
    out_row[3] = g_if_table[best].rate_limit;
    out_row[4] = g_if_table[best].in_mcast_octets;
    out_row[5] = g_if_table[best].out_mcast_octets;
    return MIB_S_SUCCESS;
}

WASM_EXPORT
uint32_t mcastmib_if_set(
    uint32_t action_id,
    uint32_t if_index,
    uint32_t ttl,
    uint32_t protocol,
    uint32_t rate_limit
) {
    uint32_t i;
    if (action_id == MIB_ACTION_VALIDATE) {
        if (if_index == 0u || ttl > 255u) return MIB_S_INVALID_PARAMETER;
        return MIB_S_SUCCESS;
    }
    if (action_id == MIB_ACTION_SET) {
        if (if_index == 0u || ttl > 255u) return MIB_S_INVALID_PARAMETER;
        for (i = 0u; i < MAX_IF_ENTRIES; i++) {
            if (g_if_table[i].used && g_if_table[i].if_index == if_index) {
                g_if_table[i].ttl = ttl;
                g_if_table[i].protocol = protocol;
                g_if_table[i].rate_limit = rate_limit;
                return MIB_S_SUCCESS;
            }
        }
        return MIB_S_ENTRY_NOT_FOUND;
    }
    if (action_id == MIB_ACTION_CLEANUP) {
        return MIB_S_SUCCESS;
    }
    return MIB_S_INVALID_PARAMETER;
}

/* ------------------------------------------------------------------------- */
/* MRoute Table (get_ipMRouteEntry)                                          */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t mcastmib_mroute_count(void) {
    uint32_t i, n = 0u;
    for (i = 0u; i < MAX_MROUTE_ENTRIES; i++) {
        if (g_mroute_table[i].used) n++;
    }
    return n;
}

WASM_EXPORT
uint32_t mcastmib_mroute_add(
    uint32_t group_net,
    uint32_t source_net,
    uint32_t mask_net,
    uint32_t up_strm_ngbr_net,
    uint32_t in_if_index,
    uint32_t up_time,
    uint32_t expiry_time,
    uint32_t in_pkts,
    uint32_t pkts_diff_if,
    uint32_t in_octets,
    uint32_t rt_proto,
    uint32_t rt_addr_net,
    uint32_t rt_mask_net
) {
    uint32_t i;
    int32_t free_idx = -1;

    if (!mcastmib_in_multicast(group_net)) {
        return MIB_S_INVALID_PARAMETER;
    }
    if ((source_net & mask_net) != source_net) {
        return MIB_S_INVALID_PARAMETER;
    }

    for (i = 0u; i < MAX_MROUTE_ENTRIES; i++) {
        if (g_mroute_table[i].used &&
            g_mroute_table[i].group == group_net &&
            g_mroute_table[i].source == source_net &&
            g_mroute_table[i].src_mask == mask_net) {
            g_mroute_table[i].up_strm_ngbr = up_strm_ngbr_net;
            g_mroute_table[i].in_if_index = in_if_index;
            g_mroute_table[i].up_time = up_time;
            g_mroute_table[i].expiry_time = expiry_time;
            g_mroute_table[i].in_pkts = in_pkts;
            g_mroute_table[i].pkts_different_if = pkts_diff_if;
            g_mroute_table[i].in_octets = in_octets;
            g_mroute_table[i].route_protocol = rt_proto;
            g_mroute_table[i].route_network = rt_addr_net;
            g_mroute_table[i].route_mask = rt_mask_net;
            return MIB_S_SUCCESS;
        }
        if (!g_mroute_table[i].used && free_idx < 0) {
            free_idx = (int32_t)i;
        }
    }
    if (free_idx < 0) return MIB_S_TABLE_FULL;

    zero_bytes((uint8_t *)&g_mroute_table[free_idx], (uint32_t)sizeof(McastMfeRow));
    g_mroute_table[free_idx].used = 1u;
    g_mroute_table[free_idx].group = group_net;
    g_mroute_table[free_idx].source = source_net;
    g_mroute_table[free_idx].src_mask = mask_net;
    g_mroute_table[free_idx].up_strm_ngbr = up_strm_ngbr_net;
    g_mroute_table[free_idx].in_if_index = in_if_index;
    g_mroute_table[free_idx].up_time = up_time;
    g_mroute_table[free_idx].expiry_time = expiry_time;
    g_mroute_table[free_idx].in_pkts = in_pkts;
    g_mroute_table[free_idx].pkts_different_if = pkts_diff_if;
    g_mroute_table[free_idx].in_octets = in_octets;
    g_mroute_table[free_idx].route_protocol = rt_proto;
    g_mroute_table[free_idx].route_network = rt_addr_net;
    g_mroute_table[free_idx].route_mask = rt_mask_net;
    return MIB_S_SUCCESS;
}

/*
 * out_row[14]:
 *   0:group 1:source 2:sourceMask 3:upstreamNeighbor 4:inIfIndex
 *   5:upTime 6:expiryTime 7:pkts 8:differentInIfPackets 9:octets
 *   10:protocol 11:rtProto 12:rtAddress 13:rtMask
 */
WASM_EXPORT
uint32_t mcastmib_mroute_get(
    uint32_t action_id,
    uint32_t group_net,
    uint32_t source_net,
    uint32_t mask_net,
    uint32_t present_mask,
    uint32_t now_ms,
    uint32_t *out_row
) {
    uint32_t i;
    int32_t best = -1;
    uint32_t g = (present_mask & MROUTE_PART_GROUP) ? group_net : 0u;
    uint32_t s = (present_mask & MROUTE_PART_SOURCE) ? source_net : 0xFFFFFFFFu;
    uint32_t m = (present_mask & MROUTE_PART_MASK) ? mask_net : 0xFFFFFFFFu;

    if (!out_row) return MIB_S_INVALID_PARAMETER;

    /* Partial-instance fixup mirroring get_ipMRouteEntry in ip/mcastmib/mibfuncs.c */
    if (!(present_mask & MROUTE_PART_GROUP)) {
        action_id = MIB_ACTION_GETFIRST;
    } else if (!(present_mask & MROUTE_PART_SOURCE)) {
        uint32_t gh = ntohl_u32(g);
        if (gh > 0u) {
            g = ntohl_u32(gh - 1u);
        } else {
            action_id = MIB_ACTION_GETFIRST;
        }
    } else if (!(present_mask & MROUTE_PART_MASK)) {
        uint32_t sh = ntohl_u32(s);
        if (sh > 0u) {
            s = ntohl_u32(sh - 1u);
        } else {
            uint32_t gh = ntohl_u32(g);
            if (gh > 0u) {
                g = ntohl_u32(gh - 1u);
                s = 0xFFFFFFFFu;
            } else {
                action_id = MIB_ACTION_GETFIRST;
            }
        }
    }

    if (action_id == MIB_ACTION_GET) {
        for (i = 0u; i < MAX_MROUTE_ENTRIES; i++) {
            if (g_mroute_table[i].used &&
                g_mroute_table[i].group == g &&
                g_mroute_table[i].source == s &&
                g_mroute_table[i].src_mask == m) {
                best = (int32_t)i;
                break;
            }
        }
        if (best < 0) return MIB_S_ENTRY_NOT_FOUND;
    } else if (action_id == MIB_ACTION_GETFIRST) {
        for (i = 0u; i < MAX_MROUTE_ENTRIES; i++) {
            if (!g_mroute_table[i].used) continue;
            if (best < 0 ||
                cmp_mfe_key(
                    g_mroute_table[i].group, g_mroute_table[i].source, g_mroute_table[i].src_mask,
                    g_mroute_table[best].group, g_mroute_table[best].source, g_mroute_table[best].src_mask
                ) == 0u) {
                best = (int32_t)i;
            }
        }
        if (best < 0) return MIB_S_NO_MORE_ENTRIES;
    } else if (action_id == MIB_ACTION_GETNEXT) {
        for (i = 0u; i < MAX_MROUTE_ENTRIES; i++) {
            if (!g_mroute_table[i].used) continue;
            if (cmp_mfe_key(
                    g_mroute_table[i].group, g_mroute_table[i].source, g_mroute_table[i].src_mask,
                    g, s, m
                ) != 2u) {
                continue;
            }
            if (best < 0 ||
                cmp_mfe_key(
                    g_mroute_table[i].group, g_mroute_table[i].source, g_mroute_table[i].src_mask,
                    g_mroute_table[best].group, g_mroute_table[best].source, g_mroute_table[best].src_mask
                ) == 0u) {
                best = (int32_t)i;
            }
        }
        if (best < 0) return MIB_S_NO_MORE_ENTRIES;
    } else {
        return MIB_S_INVALID_PARAMETER;
    }

    out_row[0]  = g_mroute_table[best].group;
    out_row[1]  = g_mroute_table[best].source;
    out_row[2]  = g_mroute_table[best].src_mask;
    out_row[3]  = g_mroute_table[best].up_strm_ngbr;
    out_row[4]  = g_mroute_table[best].in_if_index;
    out_row[5]  = g_mroute_table[best].up_time;
    out_row[6]  = g_mroute_table[best].expiry_time;
    out_row[7]  = g_mroute_table[best].in_pkts;
    out_row[8]  = g_mroute_table[best].pkts_different_if;
    out_row[9]  = g_mroute_table[best].in_octets;
    out_row[10] = get_interface_protocol(g_mroute_table[best].in_if_index, now_ms);
    out_row[11] = g_mroute_table[best].route_protocol;
    out_row[12] = g_mroute_table[best].route_network;
    out_row[13] = g_mroute_table[best].route_mask;
    return MIB_S_SUCCESS;
}

/* ------------------------------------------------------------------------- */
/* MRoute NextHop Table (LocateMfeOif / get_ipMRouteNextHopEntry)            */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t mcastmib_nexthop_count(void) {
    uint32_t i, j, n = 0u;
    for (i = 0u; i < MAX_MROUTE_ENTRIES; i++) {
        if (!g_mroute_table[i].used) continue;
        for (j = 0u; j < MAX_OIF_PER_MFE; j++) {
            if (g_mroute_table[i].oifs[j].used) n++;
        }
    }
    return n;
}

WASM_EXPORT
uint32_t mcastmib_nexthop_add(
    uint32_t group_net,
    uint32_t source_net,
    uint32_t mask_net,
    uint32_t out_if_index,
    uint32_t next_hop_addr_net,
    uint32_t out_packets
) {
    uint32_t i, j;
    int32_t mfe_idx = -1;
    int32_t free_oif = -1;

    for (i = 0u; i < MAX_MROUTE_ENTRIES; i++) {
        if (g_mroute_table[i].used &&
            g_mroute_table[i].group == group_net &&
            g_mroute_table[i].source == source_net &&
            g_mroute_table[i].src_mask == mask_net) {
            mfe_idx = (int32_t)i;
            break;
        }
    }
    if (mfe_idx < 0) return MIB_S_ENTRY_NOT_FOUND;

    for (j = 0u; j < MAX_OIF_PER_MFE; j++) {
        if (g_mroute_table[mfe_idx].oifs[j].used &&
            g_mroute_table[mfe_idx].oifs[j].out_if_index == out_if_index &&
            g_mroute_table[mfe_idx].oifs[j].next_hop_addr == next_hop_addr_net) {
            g_mroute_table[mfe_idx].oifs[j].out_packets = out_packets;
            return MIB_S_SUCCESS;
        }
        if (!g_mroute_table[mfe_idx].oifs[j].used && free_oif < 0) {
            free_oif = (int32_t)j;
        }
    }
    if (free_oif < 0) return MIB_S_TABLE_FULL;

    g_mroute_table[mfe_idx].oifs[free_oif].used = 1u;
    g_mroute_table[mfe_idx].oifs[free_oif].out_if_index = out_if_index;
    g_mroute_table[mfe_idx].oifs[free_oif].next_hop_addr = next_hop_addr_net;
    g_mroute_table[mfe_idx].oifs[free_oif].out_packets = out_packets;
    g_mroute_table[mfe_idx].oif_count++;
    return MIB_S_SUCCESS;
}

/*
 * out_row[10]: (CLOSEST_MEMBER_HOPS undef)
 *   0:group 1:source 2:sourceMask 3:ifIndex 4:address
 *   5:state(2=forwarding) 6:upTime 7:expiryTime 8:protocol 9:pkts
 */
WASM_EXPORT
uint32_t mcastmib_nexthop_get(
    uint32_t action_id,
    uint32_t group_net,
    uint32_t source_net,
    uint32_t mask_net,
    uint32_t oif_index,
    uint32_t oif_addr_net,
    uint32_t now_ms,
    uint32_t *out_row
) {
    uint32_t i, j;
    int32_t best_m = -1;
    int32_t best_o = -1;

    if (!out_row) return MIB_S_INVALID_PARAMETER;
    if (action_id != MIB_ACTION_GET &&
        action_id != MIB_ACTION_GETFIRST &&
        action_id != MIB_ACTION_GETNEXT) {
        return MIB_S_INVALID_PARAMETER;
    }

    for (i = 0u; i < MAX_MROUTE_ENTRIES; i++) {
        if (!g_mroute_table[i].used) continue;
        for (j = 0u; j < MAX_OIF_PER_MFE; j++) {
            if (!g_mroute_table[i].oifs[j].used) continue;
            if (action_id == MIB_ACTION_GET) {
                if (g_mroute_table[i].group == group_net &&
                    g_mroute_table[i].source == source_net &&
                    g_mroute_table[i].src_mask == mask_net &&
                    g_mroute_table[i].oifs[j].out_if_index == oif_index &&
                    g_mroute_table[i].oifs[j].next_hop_addr == oif_addr_net) {
                    best_m = (int32_t)i;
                    best_o = (int32_t)j;
                    break;
                }
            } else {
                if (action_id == MIB_ACTION_GETNEXT &&
                    cmp_nexthop_key(
                        g_mroute_table[i].group, g_mroute_table[i].source, g_mroute_table[i].src_mask,
                        g_mroute_table[i].oifs[j].out_if_index, g_mroute_table[i].oifs[j].next_hop_addr,
                        group_net, source_net, mask_net, oif_index, oif_addr_net
                    ) != 2u) {
                    continue;
                }
                if (best_m < 0 ||
                    cmp_nexthop_key(
                        g_mroute_table[i].group, g_mroute_table[i].source, g_mroute_table[i].src_mask,
                        g_mroute_table[i].oifs[j].out_if_index, g_mroute_table[i].oifs[j].next_hop_addr,
                        g_mroute_table[best_m].group, g_mroute_table[best_m].source, g_mroute_table[best_m].src_mask,
                        g_mroute_table[best_m].oifs[best_o].out_if_index, g_mroute_table[best_m].oifs[best_o].next_hop_addr
                    ) == 0u) {
                    best_m = (int32_t)i;
                    best_o = (int32_t)j;
                }
            }
        }
        if (action_id == MIB_ACTION_GET && best_m >= 0) break;
    }

    if (best_m < 0) {
        return (action_id == MIB_ACTION_GET) ? MIB_S_ENTRY_NOT_FOUND : MIB_S_NO_MORE_ENTRIES;
    }

    out_row[0] = g_mroute_table[best_m].group;
    out_row[1] = g_mroute_table[best_m].source;
    out_row[2] = g_mroute_table[best_m].src_mask;
    out_row[3] = g_mroute_table[best_m].oifs[best_o].out_if_index;
    out_row[4] = g_mroute_table[best_m].oifs[best_o].next_hop_addr;
    out_row[5] = MROUTE_NEXTHOP_STATE_FORWARDING;
    out_row[6] = g_mroute_table[best_m].up_time;
    out_row[7] = g_mroute_table[best_m].expiry_time;
    out_row[8] = get_interface_protocol(g_mroute_table[best_m].oifs[best_o].out_if_index, now_ms);
    out_row[9] = g_mroute_table[best_m].oifs[best_o].out_packets;
    return MIB_S_SUCCESS;
}

/* ------------------------------------------------------------------------- */
/* Boundary Table (get/set_ipMRouteBoundaryEntry)                            */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t mcastmib_boundary_count(void) {
    uint32_t i, n = 0u;
    for (i = 0u; i < MAX_BOUNDARY_ENTRIES; i++) {
        if (g_boundary_table[i].used) n++;
    }
    return n;
}

/* out_row[4]: ifIndex, address, addressMask, status */
WASM_EXPORT
uint32_t mcastmib_boundary_get(
    uint32_t action_id,
    uint32_t if_index,
    uint32_t addr_net,
    uint32_t mask_net,
    uint32_t *out_row
) {
    uint32_t i;
    int32_t best = -1;

    if (!out_row) return MIB_S_INVALID_PARAMETER;

    if (action_id == MIB_ACTION_GET) {
        for (i = 0u; i < MAX_BOUNDARY_ENTRIES; i++) {
            if (g_boundary_table[i].used &&
                g_boundary_table[i].if_index == if_index &&
                g_boundary_table[i].group_addr == addr_net &&
                g_boundary_table[i].group_mask == mask_net) {
                best = (int32_t)i;
                break;
            }
        }
        if (best < 0) return MIB_S_ENTRY_NOT_FOUND;
    } else if (action_id == MIB_ACTION_GETFIRST || action_id == MIB_ACTION_GETNEXT) {
        for (i = 0u; i < MAX_BOUNDARY_ENTRIES; i++) {
            if (!g_boundary_table[i].used) continue;
            if (action_id == MIB_ACTION_GETNEXT &&
                cmp_boundary_key(
                    g_boundary_table[i].if_index, g_boundary_table[i].group_addr, g_boundary_table[i].group_mask,
                    if_index, addr_net, mask_net
                ) != 2u) {
                continue;
            }
            if (best < 0 ||
                cmp_boundary_key(
                    g_boundary_table[i].if_index, g_boundary_table[i].group_addr, g_boundary_table[i].group_mask,
                    g_boundary_table[best].if_index, g_boundary_table[best].group_addr, g_boundary_table[best].group_mask
                ) == 0u) {
                best = (int32_t)i;
            }
        }
        if (best < 0) return MIB_S_NO_MORE_ENTRIES;
    } else {
        return MIB_S_INVALID_PARAMETER;
    }

    out_row[0] = g_boundary_table[best].if_index;
    out_row[1] = g_boundary_table[best].group_addr;
    out_row[2] = g_boundary_table[best].group_mask;
    out_row[3] = g_boundary_table[best].status;
    return MIB_S_SUCCESS;
}

WASM_EXPORT
uint32_t mcastmib_boundary_set(
    uint32_t action_id,
    uint32_t if_index,
    uint32_t addr_net,
    uint32_t mask_net,
    uint32_t status
) {
    uint32_t i;
    int32_t free_idx = -1;

    switch (action_id) {
    case MIB_ACTION_VALIDATE:
        if (if_index == 0u) return MIB_S_INVALID_PARAMETER;
        if (mcastmib_validate_addr_mask(addr_net, mask_net) != MIB_S_SUCCESS) {
            return MIB_S_INVALID_PARAMETER;
        }
        return mcastmib_validate_row_status(status);

    case MIB_ACTION_SET:
        if (if_index == 0u ||
            mcastmib_validate_addr_mask(addr_net, mask_net) != MIB_S_SUCCESS ||
            mcastmib_validate_row_status(status) != MIB_S_SUCCESS) {
            return MIB_S_INVALID_PARAMETER;
        }
        for (i = 0u; i < MAX_BOUNDARY_ENTRIES; i++) {
            if (g_boundary_table[i].used &&
                g_boundary_table[i].if_index == if_index &&
                g_boundary_table[i].group_addr == addr_net &&
                g_boundary_table[i].group_mask == mask_net) {
                if (status == ROWSTATUS_DESTROY) {
                    g_boundary_table[i].used = 0u;
                } else if (status != 0u) {
                    g_boundary_table[i].status = ROWSTATUS_ACTIVE;
                }
                return MIB_S_SUCCESS;
            }
            if (!g_boundary_table[i].used && free_idx < 0) {
                free_idx = (int32_t)i;
            }
        }
        if (status == ROWSTATUS_DESTROY) return MIB_S_ENTRY_NOT_FOUND;
        if (free_idx < 0) return MIB_S_TABLE_FULL;
        g_boundary_table[free_idx].used = 1u;
        g_boundary_table[free_idx].if_index = if_index;
        g_boundary_table[free_idx].group_addr = addr_net;
        g_boundary_table[free_idx].group_mask = mask_net;
        g_boundary_table[free_idx].status = ROWSTATUS_ACTIVE;
        return MIB_S_SUCCESS;

    case MIB_ACTION_CLEANUP:
        return MIB_S_SUCCESS;

    default:
        return MIB_S_INVALID_PARAMETER;
    }
}

/* ------------------------------------------------------------------------- */
/* Scope Table (get/set_ipMRouteScopeEntry)                                  */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t mcastmib_scope_count(void) {
    uint32_t i, n = 0u;
    for (i = 0u; i < MAX_SCOPE_ENTRIES; i++) {
        if (g_scope_table[i].used) n++;
    }
    return n;
}

/* out_row[4]: address, addressMask, status, nameLen */
WASM_EXPORT
uint32_t mcastmib_scope_get(
    uint32_t action_id,
    uint32_t addr_net,
    uint32_t mask_net,
    uint32_t *out_row,
    uint8_t *out_name,
    uint32_t max_name_len
) {
    uint32_t i;
    int32_t best = -1;

    if (!out_row) return MIB_S_INVALID_PARAMETER;

    if (action_id == MIB_ACTION_GET) {
        for (i = 0u; i < MAX_SCOPE_ENTRIES; i++) {
            if (g_scope_table[i].used &&
                g_scope_table[i].group_addr == addr_net &&
                g_scope_table[i].group_mask == mask_net) {
                best = (int32_t)i;
                break;
            }
        }
        if (best < 0) return MIB_S_ENTRY_NOT_FOUND;
    } else if (action_id == MIB_ACTION_GETFIRST || action_id == MIB_ACTION_GETNEXT) {
        for (i = 0u; i < MAX_SCOPE_ENTRIES; i++) {
            if (!g_scope_table[i].used) continue;
            if (action_id == MIB_ACTION_GETNEXT &&
                cmp_scope_key(
                    g_scope_table[i].group_addr, g_scope_table[i].group_mask,
                    addr_net, mask_net
                ) != 2u) {
                continue;
            }
            if (best < 0 ||
                cmp_scope_key(
                    g_scope_table[i].group_addr, g_scope_table[i].group_mask,
                    g_scope_table[best].group_addr, g_scope_table[best].group_mask
                ) == 0u) {
                best = (int32_t)i;
            }
        }
        if (best < 0) return MIB_S_NO_MORE_ENTRIES;
    } else {
        return MIB_S_INVALID_PARAMETER;
    }

    out_row[0] = g_scope_table[best].group_addr;
    out_row[1] = g_scope_table[best].group_mask;
    out_row[2] = g_scope_table[best].status;
    out_row[3] = g_scope_table[best].name_len;

    if (out_name && max_name_len > 0u) {
        uint32_t n = g_scope_table[best].name_len;
        if (n >= max_name_len) n = max_name_len - 1u;
        copy_bytes(out_name, g_scope_table[best].name, n);
        out_name[n] = 0u;
    }
    return MIB_S_SUCCESS;
}

WASM_EXPORT
uint32_t mcastmib_scope_set(
    uint32_t action_id,
    uint32_t addr_net,
    uint32_t mask_net,
    const uint8_t *name,
    uint32_t name_len,
    uint32_t status
) {
    uint32_t i;
    int32_t free_idx = -1;

    switch (action_id) {
    case MIB_ACTION_VALIDATE:
        if (mcastmib_validate_addr_mask(addr_net, mask_net) != MIB_S_SUCCESS) {
            return MIB_S_INVALID_PARAMETER;
        }
        if (mcastmib_validate_scope_name(name, name_len) != MIB_S_SUCCESS) {
            return MIB_S_INVALID_PARAMETER;
        }
        return mcastmib_validate_row_status(status);

    case MIB_ACTION_SET:
        if (mcastmib_validate_addr_mask(addr_net, mask_net) != MIB_S_SUCCESS ||
            mcastmib_validate_scope_name(name, name_len) != MIB_S_SUCCESS ||
            mcastmib_validate_row_status(status) != MIB_S_SUCCESS) {
            return MIB_S_INVALID_PARAMETER;
        }
        for (i = 0u; i < MAX_SCOPE_ENTRIES; i++) {
            if (g_scope_table[i].used &&
                g_scope_table[i].group_addr == addr_net &&
                g_scope_table[i].group_mask == mask_net) {
                if (status == ROWSTATUS_DESTROY) {
                    g_scope_table[i].used = 0u;
                } else {
                    /* Empty name ("") or status 0 keeps existing value (mibfuncs.c) */
                    if (name_len > 0u) {
                        copy_bytes(g_scope_table[i].name, name, name_len);
                        g_scope_table[i].name[name_len] = 0u;
                        g_scope_table[i].name_len = name_len;
                    }
                    if (status != 0u) {
                        g_scope_table[i].status = ROWSTATUS_ACTIVE;
                    }
                }
                return MIB_S_SUCCESS;
            }
            if (!g_scope_table[i].used && free_idx < 0) {
                free_idx = (int32_t)i;
            }
        }
        if (status == ROWSTATUS_DESTROY) return MIB_S_ENTRY_NOT_FOUND;
        if (free_idx < 0) return MIB_S_TABLE_FULL;
        g_scope_table[free_idx].used = 1u;
        g_scope_table[free_idx].group_addr = addr_net;
        g_scope_table[free_idx].group_mask = mask_net;
        g_scope_table[free_idx].status = ROWSTATUS_ACTIVE;
        g_scope_table[free_idx].name_len = name_len;
        if (name_len > 0u) {
            copy_bytes(g_scope_table[free_idx].name, name, name_len);
        }
        g_scope_table[free_idx].name[name_len] = 0u;
        return MIB_S_SUCCESS;

    case MIB_ACTION_CLEANUP:
        return MIB_S_SUCCESS;

    default:
        return MIB_S_INVALID_PARAMETER;
    }
}

/* ------------------------------------------------------------------------- */
/* Self-test (returns 0 on pass, bitmask of failed checks otherwise)         */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t mcastmib_self_test(void) {
    uint32_t fail = 0u;
    uint32_t oid[8];
    uint32_t row[14];
    uint32_t proto = 0u;
    uint32_t enable = 0u;
    uint8_t sname[16];
    const uint8_t lab_name[3] = { 'l', 'a', 'b' };

    mcastmib_reset();

    /* 1: root OID is 1.3.6.1.3.60.1.1 */
    if (mcastmib_get_root_oid(oid, 8u) != 8u || oid[5] != 60u || oid[7] != 1u) {
        fail |= (1u << 0);
    }
    /* 2: ipMRouteNextHopProtocol subid is 10 (CLOSEST_MEMBER_HOPS undef) */
    if (mcastmib_get_entry_oid(mi_ipMRouteNextHopProtocol, oid, 3u) != 3u ||
        oid[0] != 3u || oid[1] != 1u || oid[2] != 10u) {
        fail |= (1u << 1);
    }
    /* 3: global enable GET/VALIDATE/SET */
    if (mcastmib_get_global_enable(MIB_ACTION_GET, &enable) != MIB_S_SUCCESS ||
        enable != MROUTE_ENABLE_ENABLED ||
        mcastmib_set_global_enable(MIB_ACTION_VALIDATE, 3u) != MIB_S_INVALID_PARAMETER ||
        mcastmib_set_global_enable(MIB_ACTION_SET, MROUTE_ENABLE_DISABLED) != MIB_S_SUCCESS) {
        fail |= (1u << 2);
    }
    /* 4: multicast address/mask validators (239.0.0.0/8 vs 10.0.0.0/8) */
    if (mcastmib_validate_addr_mask(0x000000EFu, 0x000000FFu) != MIB_S_SUCCESS ||
        mcastmib_validate_addr_mask(0x0000000Au, 0x000000FFu) != MIB_S_INVALID_PARAMETER ||
        mcastmib_validate_addr_mask(0x010000EFu, 0x000000FFu) != MIB_S_INVALID_PARAMETER) {
        fail |= (1u << 3);
    }
    /* 5: interface table + cache timeout */
    if (mcastmib_if_add(2u, 1u, 9u, 0u, 100u, 200u) != MIB_S_SUCCESS ||
        mcastmib_if_get(MIB_ACTION_GETFIRST, 0u, 1000u, row) != MIB_S_SUCCESS ||
        row[0] != 2u || row[2] != 9u ||
        mcastmib_if_cache_lookup(2u, 1500u, &proto) != MIB_S_SUCCESS || proto != 9u ||
        mcastmib_if_cache_lookup(2u, 2000u, &proto) != MIB_S_ENTRY_NOT_FOUND) {
        fail |= (1u << 4);
    }
    /* 6: mroute + partial-index GETFIRST + cached protocol lookup */
    if (mcastmib_mroute_add(0x010101E0u, 0x0100000Au, 0xFFFFFFFFu, 0x0200000Au,
                            2u, 50u, 300u, 10u, 0u, 640u, 2u, 0x0000000Au, 0x000000FFu) != MIB_S_SUCCESS ||
        mcastmib_mroute_get(MIB_ACTION_GET, 0u, 0u, 0u, 0u, 1200u, row) != MIB_S_SUCCESS ||
        row[0] != 0x010101E0u || row[10] != 9u) {
        fail |= (1u << 5);
    }
    /* 7: nexthop LocateMfeOif GET/GETFIRST */
    if (mcastmib_nexthop_add(0x010101E0u, 0x0100000Au, 0xFFFFFFFFu, 3u, 0x0300000Au, 42u) != MIB_S_SUCCESS ||
        mcastmib_nexthop_get(MIB_ACTION_GETFIRST, 0u, 0u, 0u, 0u, 0u, 1200u, row) != MIB_S_SUCCESS ||
        row[3] != 3u || row[5] != MROUTE_NEXTHOP_STATE_FORWARDING || row[9] != 42u) {
        fail |= (1u << 6);
    }
    /* 8: boundary VALIDATE/SET/GET/DESTROY */
    if (mcastmib_boundary_set(MIB_ACTION_SET, 2u, 0x000000EFu, 0x000000FFu, ROWSTATUS_CREATE_AND_GO) != MIB_S_SUCCESS ||
        mcastmib_boundary_get(MIB_ACTION_GET, 2u, 0x000000EFu, 0x000000FFu, row) != MIB_S_SUCCESS ||
        row[3] != ROWSTATUS_ACTIVE ||
        mcastmib_boundary_set(MIB_ACTION_SET, 2u, 0x000000EFu, 0x000000FFu, ROWSTATUS_DESTROY) != MIB_S_SUCCESS ||
        mcastmib_boundary_count() != 0u) {
        fail |= (1u << 7);
    }
    /* 9: scope SET/GET/empty-name preserve/DESTROY */
    if (mcastmib_scope_set(MIB_ACTION_SET, 0x000000EFu, 0x000000FFu, lab_name, 3u, ROWSTATUS_CREATE_AND_GO) != MIB_S_SUCCESS ||
        mcastmib_scope_set(MIB_ACTION_SET, 0x000000EFu, 0x000000FFu, lab_name, 0u, 0u) != MIB_S_SUCCESS ||
        mcastmib_scope_get(MIB_ACTION_GET, 0x000000EFu, 0x000000FFu, row, sname, 16u) != MIB_S_SUCCESS ||
        row[3] != 3u || sname[0] != 'l' || sname[2] != 'b' ||
        mcastmib_scope_set(MIB_ACTION_SET, 0x000000EFu, 0x000000FFu, lab_name, 0u, ROWSTATUS_DESTROY) != MIB_S_SUCCESS ||
        mcastmib_scope_count() != 0u) {
        fail |= (1u << 8);
    }

    mcastmib_reset();
    return fail;
}
