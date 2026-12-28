/*
 * NT 5.1 (Windows XP SP1) BOOTP Relay SNMP Subagent MIB (freestanding C->WASM)
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/net/rras/:
 *   ip/btpagnt/defs.h      IPBOOTP_DEF_*, FIND_SERVER_ENTRY, DELETE_SERVER_ENTRY,
 *                          FIND_IP_ADDRESS, InetCmp
 *   ip/btpagnt/mibentry.h  mi_* entry indices, ne_* and ni_* table counts, d_* enums
 *   ip/btpagnt/mibentry.c  ids_msipbootp (1.3.6.1.4.1.311.1.12), OID subids,
 *                          mib_msipbootp[], tbl_msipbootp[],
 *                          MIB_INTEGER_RW_L(ifCEMaxHopCount, 1, 16)
 *   ip/btpagnt/mibfuncs.h  buf_*, sav_* structures
 *   ip/btpagnt/mibfuncs.c  get_global, set_global, get_globalBOOTPServerEntry,
 *                          set_globalBOOTPServerEntry, get_ifStatsEntry,
 *                          get_ifConfigEntry, set_ifConfigEntry,
 *                          get_ifBindingEntry, get_ifAddressEntry,
 *                          ValidateInterfaceConfig, UpdateGlobalInfo,
 *                          UpdateBOOTPServerTable
 *   inc/ipbootp.h          IPBOOTP_GLOBAL_CONFIG_ID..IPBOOTP_IF_BINDING_ID,
 *                          IPBOOTP_LOGGING_*, IPBOOTP_STATE_*, IPBOOTP_RELAY_*,
 *                          IPBOOTP_GLOBAL_CONFIG_SIZE, IPBOOTP_IF_BINDING_SIZE
 *
 * Freestanding wasm32 rules:
 *   - uint8_t / uint32_t for all exported parameters (no signext i8)
 *   - static byte loops instead of memcpy / memset / struct copies
 *   - static storage only (no heap, avoid 64 KiB wasm32 stack pressure)
 *   - no 64-bit multiplies (avoid __multi3)
 *   - IPv4 uint32_t values are in network byte order (matching InetCmp in defs.h:
 *     octet 0 in bits 0..7, octet 1 in bits 8..15, octet 2 in bits 16..23,
 *     octet 3 in bits 24..31 on little-endian x86/wasm32)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* SNMP MIB action and status codes (snmpexts.h / mibfuncs.c)                */
/* ------------------------------------------------------------------------- */

#define MIB_ACTION_GET              0u
#define MIB_ACTION_GETFIRST         1u
#define MIB_ACTION_GETNEXT          2u
#define MIB_ACTION_VALIDATE         3u
#define MIB_ACTION_SET              4u
#define MIB_ACTION_CLEANUP          5u

#define MIB_S_SUCCESS               0u
#define MIB_S_NO_MORE_ENTRIES       1u
#define MIB_S_ENTRY_NOT_FOUND       2u
#define MIB_S_INVALID_PARAMETER     3u
#define MIB_S_NOT_SUPPORTED         4u
#define MIB_S_TABLE_FULL            5u

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants from inc/ipbootp.h and ip/btpagnt/defs.h                 */
/* ------------------------------------------------------------------------- */

#define BOOTP_CONFIG_VERSION_500    500u

#define IPBOOTP_GLOBAL_CONFIG_ID    0u
#define IPBOOTP_IF_STATS_ID         1u
#define IPBOOTP_IF_CONFIG_ID        2u
#define IPBOOTP_IF_BINDING_ID       3u

#define IPBOOTP_LOGGING_NONE        0u
#define IPBOOTP_LOGGING_ERROR       1u
#define IPBOOTP_LOGGING_WARN        2u
#define IPBOOTP_LOGGING_INFO        3u

#define IPBOOTP_STATE_ENABLED       0x00000001u
#define IPBOOTP_STATE_BOUND         0x00000002u

#define IPBOOTP_RELAY_DISABLED      0u
#define IPBOOTP_RELAY_ENABLED       1u

#define IPBOOTP_DEF_RECV_Q_SIZE     (1024u * 1024u) /* defs.h */
#define IP_ADDRESS_LEN              4u              /* defs.h */
#define INADDR_NONE_U32             0xFFFFFFFFu

/* Struct base sizes in bytes (inc/ipbootp.h) */
#define SIZEOF_IPBOOTP_GLOBAL_CONFIG  12u /* 3 x DWORD */
#define SIZEOF_IPBOOTP_IF_STATS       32u /* 8 x DWORD */
#define SIZEOF_IPBOOTP_IF_CONFIG      16u /* 4 x DWORD */
#define SIZEOF_IPBOOTP_IF_BINDING      8u /* 2 x DWORD */
#define SIZEOF_IPBOOTP_IP_ADDRESS      8u /* 2 x DWORD */

/* ------------------------------------------------------------------------- */
/* NT 5.1 ASN enum constants from ip/btpagnt/mibentry.h                      */
/* ------------------------------------------------------------------------- */

#define d_globalLoggingLevel_none           1u
#define d_globalLoggingLevel_error          2u
#define d_globalLoggingLevel_warning        3u
#define d_globalLoggingLevel_information    4u

#define d_globalBOOTPServerTag_create       1u
#define d_globalBOOTPServerTag_delete       2u

#define d_ifSEState_enabled                 1u
#define d_ifSEState_bound                   2u
#define d_ifCEState_enabled                 1u
#define d_ifCEState_bound                   2u
#define d_ifCERelayMode_disabled            1u
#define d_ifCERelayMode_enabled             2u
#define d_ifBindingState_enabled            1u
#define d_ifBindingState_bound              2u

/* MIB_INTEGER_RW_L(ifCEMaxHopCount, 1, 16) in mibentry.c */
#define IFCE_MAX_HOP_COUNT_MIN              1u
#define IFCE_MAX_HOP_COUNT_MAX              16u

/* ------------------------------------------------------------------------- */
/* MIB entry indices (mi_* from ip/btpagnt/mibentry.h)                       */
/* ------------------------------------------------------------------------- */

#define mi_global                           0u
#define mi_globalLoggingLevel               1u
#define mi_globalMaxRecQueueSize            2u
#define mi_globalServerCount                3u
#define mi_globalBOOTPServerTable           4u
#define mi_globalBOOTPServerEntry           5u
#define mi_globalBOOTPServerAddr            6u
#define mi_globalBOOTPServerTag             7u
#define mi_interface                        8u
#define mi_ifStatsTable                     9u
#define mi_ifStatsEntry                     10u
#define mi_ifSEIndex                        11u
#define mi_ifSEState                        12u
#define mi_ifSESendFailures                 13u
#define mi_ifSEReceiveFailures              14u
#define mi_ifSEArpUpdateFailures            15u
#define mi_ifSERequestReceiveds             16u
#define mi_ifSERequestDiscards              17u
#define mi_ifSEReplyReceiveds               18u
#define mi_ifSEReplyDiscards                19u
#define mi_ifConfigTable                    20u
#define mi_ifConfigEntry                    21u
#define mi_ifCEIndex                        22u
#define mi_ifCEState                        23u
#define mi_ifCERelayMode                    24u
#define mi_ifCEMaxHopCount                  25u
#define mi_ifCEMinSecondsSinceBoot          26u
#define mi_ifBindingTable                   27u
#define mi_ifBindingEntry                   28u
#define mi_ifBindingIndex                   29u
#define mi_ifBindingState                   30u
#define mi_ifBindingAddrCount               31u
#define mi_ifAddressTable                   32u
#define mi_ifAddressEntry                   33u
#define mi_ifAEIfIndex                      34u
#define mi_ifAEAddress                      35u
#define mi_ifAEMask                         36u
#define BTPAGNT_MIB_ENTRY_COUNT             37u

/* Table element / index counts (ne_* / ni_* from mibentry.h) */
#define TBL_GLOBAL_BOOTP_SERVER_ENTRY       0u
#define TBL_IF_STATS_ENTRY                  1u
#define TBL_IF_CONFIG_ENTRY                 2u
#define TBL_IF_BINDING_ENTRY                3u
#define TBL_IF_ADDRESS_ENTRY                4u
#define BTPAGNT_TABLE_COUNT                 5u

#define ne_globalBOOTPServerEntry           2u
#define ni_globalBOOTPServerEntry           1u
#define ne_ifStatsEntry                     9u
#define ni_ifStatsEntry                     1u
#define ne_ifConfigEntry                    5u
#define ni_ifConfigEntry                    1u
#define ne_ifBindingEntry                   3u
#define ni_ifBindingEntry                   1u
#define ne_ifAddressEntry                   3u
#define ni_ifAddressEntry                   3u

/* MIB entry type tags */
#define BTPAGNT_TYPE_GROUP                  0u
#define BTPAGNT_TYPE_TABLE_ROOT             1u
#define BTPAGNT_TYPE_TABLE_ENTRY            2u
#define BTPAGNT_TYPE_INTEGER                3u
#define BTPAGNT_TYPE_COUNTER                4u
#define BTPAGNT_TYPE_IPADDRESS              5u

/* MIB entry access flags */
#define BTPAGNT_ACCESS_NONE                 0u
#define BTPAGNT_ACCESS_RO                   1u
#define BTPAGNT_ACCESS_RW                   2u

/* Static table capacities */
#define BTPAGNT_MAX_SERVERS                 32u
#define BTPAGNT_MAX_INTERFACES              16u
#define BTPAGNT_MAX_IF_ADDRS                8u

/* ------------------------------------------------------------------------- */
/* Static OID and MIB entry tables (from ip/btpagnt/mibentry.c)              */
/* ------------------------------------------------------------------------- */

/* ids_msipbootp[] = {1,3,6,1,4,1,311,1,12} */
static const uint32_t g_root_oid[9] = { 1u, 3u, 6u, 1u, 4u, 1u, 311u, 1u, 12u };

typedef struct _btpagnt_mib_meta {
    uint8_t  type;
    uint8_t  access;
    uint8_t  oid_len;
    uint8_t  pad;
    uint32_t range_min;
    uint32_t range_max;
    uint32_t oid[4];
} btpagnt_mib_meta;

static const btpagnt_mib_meta g_mib_entries[BTPAGNT_MIB_ENTRY_COUNT] = {
    /* mi_global */
    { BTPAGNT_TYPE_GROUP,       BTPAGNT_ACCESS_NONE, 2u, 0u, 0u, 0u, { 1u, 0u, 0u, 0u } },
    /* mi_globalLoggingLevel */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RW,   3u, 0u, d_globalLoggingLevel_none, d_globalLoggingLevel_information, { 1u, 1u, 0u, 0u } },
    /* mi_globalMaxRecQueueSize */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RW,   3u, 0u, 0u, 0u, { 1u, 2u, 0u, 0u } },
    /* mi_globalServerCount */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RO,   3u, 0u, 0u, 0u, { 1u, 3u, 0u, 0u } },
    /* mi_globalBOOTPServerTable */
    { BTPAGNT_TYPE_TABLE_ROOT,  BTPAGNT_ACCESS_NONE, 3u, 0u, 0u, 0u, { 1u, 4u, 0u, 0u } },
    /* mi_globalBOOTPServerEntry */
    { BTPAGNT_TYPE_TABLE_ENTRY, BTPAGNT_ACCESS_NONE, 3u, 0u, 0u, 0u, { 1u, 4u, 1u, 0u } },
    /* mi_globalBOOTPServerAddr */
    { BTPAGNT_TYPE_IPADDRESS,   BTPAGNT_ACCESS_RW,   4u, 0u, 0u, 0u, { 1u, 4u, 1u, 1u } },
    /* mi_globalBOOTPServerTag */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RW,   4u, 0u, d_globalBOOTPServerTag_create, d_globalBOOTPServerTag_delete, { 1u, 4u, 1u, 2u } },
    /* mi_interface */
    { BTPAGNT_TYPE_GROUP,       BTPAGNT_ACCESS_NONE, 2u, 0u, 0u, 0u, { 2u, 0u, 0u, 0u } },
    /* mi_ifStatsTable */
    { BTPAGNT_TYPE_TABLE_ROOT,  BTPAGNT_ACCESS_NONE, 3u, 0u, 0u, 0u, { 2u, 1u, 0u, 0u } },
    /* mi_ifStatsEntry */
    { BTPAGNT_TYPE_TABLE_ENTRY, BTPAGNT_ACCESS_NONE, 3u, 0u, 0u, 0u, { 2u, 1u, 1u, 0u } },
    /* mi_ifSEIndex */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 1u, 1u, 1u } },
    /* mi_ifSEState */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RO,   4u, 0u, d_ifSEState_enabled, d_ifSEState_bound, { 2u, 1u, 1u, 2u } },
    /* mi_ifSESendFailures */
    { BTPAGNT_TYPE_COUNTER,     BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 1u, 1u, 3u } },
    /* mi_ifSEReceiveFailures */
    { BTPAGNT_TYPE_COUNTER,     BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 1u, 1u, 4u } },
    /* mi_ifSEArpUpdateFailures */
    { BTPAGNT_TYPE_COUNTER,     BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 1u, 1u, 5u } },
    /* mi_ifSERequestReceiveds */
    { BTPAGNT_TYPE_COUNTER,     BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 1u, 1u, 6u } },
    /* mi_ifSERequestDiscards */
    { BTPAGNT_TYPE_COUNTER,     BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 1u, 1u, 7u } },
    /* mi_ifSEReplyReceiveds */
    { BTPAGNT_TYPE_COUNTER,     BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 1u, 1u, 8u } },
    /* mi_ifSEReplyDiscards */
    { BTPAGNT_TYPE_COUNTER,     BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 1u, 1u, 9u } },
    /* mi_ifConfigTable */
    { BTPAGNT_TYPE_TABLE_ROOT,  BTPAGNT_ACCESS_NONE, 3u, 0u, 0u, 0u, { 2u, 2u, 0u, 0u } },
    /* mi_ifConfigEntry */
    { BTPAGNT_TYPE_TABLE_ENTRY, BTPAGNT_ACCESS_NONE, 3u, 0u, 0u, 0u, { 2u, 2u, 1u, 0u } },
    /* mi_ifCEIndex */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 2u, 1u, 1u } },
    /* mi_ifCEState */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RO,   4u, 0u, d_ifCEState_enabled, d_ifCEState_bound, { 2u, 2u, 1u, 2u } },
    /* mi_ifCERelayMode */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RW,   4u, 0u, d_ifCERelayMode_disabled, d_ifCERelayMode_enabled, { 2u, 2u, 1u, 3u } },
    /* mi_ifCEMaxHopCount: MIB_INTEGER_RW_L(ifCEMaxHopCount, 1, 16) */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RW,   4u, 0u, IFCE_MAX_HOP_COUNT_MIN, IFCE_MAX_HOP_COUNT_MAX, { 2u, 2u, 1u, 4u } },
    /* mi_ifCEMinSecondsSinceBoot */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RW,   4u, 0u, 0u, 0u, { 2u, 2u, 1u, 5u } },
    /* mi_ifBindingTable */
    { BTPAGNT_TYPE_TABLE_ROOT,  BTPAGNT_ACCESS_NONE, 3u, 0u, 0u, 0u, { 2u, 3u, 0u, 0u } },
    /* mi_ifBindingEntry */
    { BTPAGNT_TYPE_TABLE_ENTRY, BTPAGNT_ACCESS_NONE, 3u, 0u, 0u, 0u, { 2u, 3u, 1u, 0u } },
    /* mi_ifBindingIndex */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 3u, 1u, 1u } },
    /* mi_ifBindingState */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RO,   4u, 0u, d_ifBindingState_enabled, d_ifBindingState_bound, { 2u, 3u, 1u, 2u } },
    /* mi_ifBindingAddrCount */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 3u, 1u, 3u } },
    /* mi_ifAddressTable */
    { BTPAGNT_TYPE_TABLE_ROOT,  BTPAGNT_ACCESS_NONE, 3u, 0u, 0u, 0u, { 2u, 4u, 0u, 0u } },
    /* mi_ifAddressEntry */
    { BTPAGNT_TYPE_TABLE_ENTRY, BTPAGNT_ACCESS_NONE, 3u, 0u, 0u, 0u, { 2u, 4u, 1u, 0u } },
    /* mi_ifAEIfIndex */
    { BTPAGNT_TYPE_INTEGER,     BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 4u, 1u, 1u } },
    /* mi_ifAEAddress */
    { BTPAGNT_TYPE_IPADDRESS,   BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 4u, 1u, 2u } },
    /* mi_ifAEMask */
    { BTPAGNT_TYPE_IPADDRESS,   BTPAGNT_ACCESS_RO,   4u, 0u, 0u, 0u, { 2u, 4u, 1u, 3u } }
};

static const uint8_t g_table_ne[BTPAGNT_TABLE_COUNT] = {
    ne_globalBOOTPServerEntry,
    ne_ifStatsEntry,
    ne_ifConfigEntry,
    ne_ifBindingEntry,
    ne_ifAddressEntry
};

static const uint8_t g_table_ni[BTPAGNT_TABLE_COUNT] = {
    ni_globalBOOTPServerEntry,
    ni_ifStatsEntry,
    ni_ifConfigEntry,
    ni_ifBindingEntry,
    ni_ifAddressEntry
};

/* ------------------------------------------------------------------------- */
/* Internal state (all static, zero heap allocation)                         */
/* ------------------------------------------------------------------------- */

typedef struct _btpagnt_ip_addr {
    uint32_t addr;
    uint32_t mask;
} btpagnt_ip_addr;

typedef struct _btpagnt_if_entry {
    uint32_t        in_use;
    uint32_t        if_index;
    uint32_t        state;
    /* IPBOOTP_IF_STATS fields */
    uint32_t        send_failures;
    uint32_t        receive_failures;
    uint32_t        arp_update_failures;
    uint32_t        requests_received;
    uint32_t        requests_discarded;
    uint32_t        replies_received;
    uint32_t        replies_discarded;
    /* IPBOOTP_IF_CONFIG fields */
    uint32_t        relay_mode;           /* internal: 0=disabled, 1=enabled */
    uint32_t        max_hop_count;        /* 1..16 */
    uint32_t        min_secs_since_boot;
    /* IPBOOTP_IF_BINDING fields */
    uint32_t        addr_count;
    btpagnt_ip_addr addrs[BTPAGNT_MAX_IF_ADDRS];
} btpagnt_if_entry;

/* Global config state (IPBOOTP_GLOBAL_CONFIG) */
static uint32_t g_logging_level = IPBOOTP_LOGGING_ERROR;
static uint32_t g_max_recv_queue_size = IPBOOTP_DEF_RECV_Q_SIZE;
static uint32_t g_server_count = 0u;
static uint32_t g_servers[BTPAGNT_MAX_SERVERS];

/* Interface table */
static btpagnt_if_entry g_ifs[BTPAGNT_MAX_INTERFACES];

/* Output registers populated by GET / GETFIRST / GETNEXT queries */
static uint32_t g_last_if_index = 0u;
static uint32_t g_last_ip = 0u;
static uint32_t g_last_mask = 0u;
static uint32_t g_last_fields[8];

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

/* InetCmp from ip/btpagnt/defs.h: compares network-order IPv4 byte by byte */
static int32_t inet_cmp_internal(uint32_t a, uint32_t b) {
    int32_t r;
    r = (int32_t)(a & 0x000000FFu) - (int32_t)(b & 0x000000FFu);
    if (r != 0) {
        return r;
    }
    r = (int32_t)(a & 0x0000FF00u) - (int32_t)(b & 0x0000FF00u);
    if (r != 0) {
        return r;
    }
    r = (int32_t)(a & 0x00FF0000u) - (int32_t)(b & 0x00FF0000u);
    if (r != 0) {
        return r;
    }
    return (int32_t)((a >> 24) & 0xFFu) - (int32_t)((b >> 24) & 0xFFu);
}

/* FIND_SERVER_ENTRY from ip/btpagnt/defs.h */
static uint32_t find_server_internal(uint32_t ip_addr) {
    uint32_t i;
    for (i = 0u; i < g_server_count; i++) {
        if (inet_cmp_internal(ip_addr, g_servers[i]) == 0) {
            break;
        }
    }
    return i;
}

/* Find exact interface index slot, or BTPAGNT_MAX_INTERFACES if absent */
static uint32_t find_if_slot(uint32_t if_index) {
    uint32_t i;
    for (i = 0u; i < BTPAGNT_MAX_INTERFACES; i++) {
        if (g_ifs[i].in_use && g_ifs[i].if_index == if_index) {
            return i;
        }
    }
    return BTPAGNT_MAX_INTERFACES;
}

/* Find interface slot with smallest if_index (GETFIRST) */
static uint32_t find_if_first(void) {
    uint32_t i;
    uint32_t best = BTPAGNT_MAX_INTERFACES;
    for (i = 0u; i < BTPAGNT_MAX_INTERFACES; i++) {
        if (!g_ifs[i].in_use) {
            continue;
        }
        if (best == BTPAGNT_MAX_INTERFACES ||
            g_ifs[i].if_index < g_ifs[best].if_index) {
            best = i;
        }
    }
    return best;
}

/* Find interface slot with smallest if_index strictly greater than target */
static uint32_t find_if_next(uint32_t after_index) {
    uint32_t i;
    uint32_t best = BTPAGNT_MAX_INTERFACES;
    for (i = 0u; i < BTPAGNT_MAX_INTERFACES; i++) {
        if (!g_ifs[i].in_use || g_ifs[i].if_index <= after_index) {
            continue;
        }
        if (best == BTPAGNT_MAX_INTERFACES ||
            g_ifs[i].if_index < g_ifs[best].if_index) {
            best = i;
        }
    }
    return best;
}

/* Resolve interface slot according to MIB_ACTION_GET / GETFIRST / GETNEXT */
static uint32_t resolve_if_action(uint32_t action_id, uint32_t if_index, uint32_t *out_slot) {
    uint32_t slot;
    if (action_id == MIB_ACTION_GETNEXT && if_index == 0u) {
        action_id = MIB_ACTION_GETFIRST;
    }
    switch (action_id) {
    case MIB_ACTION_GET:
        slot = find_if_slot(if_index);
        if (slot == BTPAGNT_MAX_INTERFACES) {
            return MIB_S_ENTRY_NOT_FOUND;
        }
        *out_slot = slot;
        return MIB_S_SUCCESS;
    case MIB_ACTION_GETFIRST:
        slot = find_if_first();
        if (slot == BTPAGNT_MAX_INTERFACES) {
            return MIB_S_NO_MORE_ENTRIES;
        }
        *out_slot = slot;
        return MIB_S_SUCCESS;
    case MIB_ACTION_GETNEXT:
        slot = find_if_next(if_index);
        if (slot == BTPAGNT_MAX_INTERFACES) {
            return MIB_S_NO_MORE_ENTRIES;
        }
        *out_slot = slot;
        return MIB_S_SUCCESS;
    default:
        return MIB_S_INVALID_PARAMETER;
    }
}

/* FIND_IP_ADDRESS from ip/btpagnt/defs.h */
static uint32_t find_if_addr_internal(const btpagnt_if_entry *e, uint32_t ip_addr, uint32_t netmask) {
    uint32_t i;
    for (i = 0u; i < e->addr_count; i++) {
        if (inet_cmp_internal(ip_addr, e->addrs[i].addr) == 0 &&
            inet_cmp_internal(netmask, e->addrs[i].mask) == 0) {
            break;
        }
    }
    return i;
}

/* ------------------------------------------------------------------------- */
/* Exported lifecycle and metadata helpers                                   */
/* ------------------------------------------------------------------------- */

WASM_EXPORT void btpagnt_reset(void) {
    uint32_t i;
    g_logging_level = IPBOOTP_LOGGING_ERROR;
    g_max_recv_queue_size = IPBOOTP_DEF_RECV_Q_SIZE;
    g_server_count = 0u;
    zero_bytes((uint8_t *)g_servers, (uint32_t)sizeof(g_servers));
    for (i = 0u; i < BTPAGNT_MAX_INTERFACES; i++) {
        zero_bytes((uint8_t *)&g_ifs[i], (uint32_t)sizeof(btpagnt_if_entry));
    }
    g_last_if_index = 0u;
    g_last_ip = 0u;
    g_last_mask = 0u;
    zero_bytes((uint8_t *)g_last_fields, (uint32_t)sizeof(g_last_fields));
}

WASM_EXPORT uint32_t btpagnt_root_oid_len(void) {
    return 9u;
}

WASM_EXPORT uint32_t btpagnt_root_oid_get(uint32_t idx) {
    if (idx >= 9u) {
        return 0u;
    }
    return g_root_oid[idx];
}

WASM_EXPORT uint32_t btpagnt_mib_entry_count(void) {
    return BTPAGNT_MIB_ENTRY_COUNT;
}

WASM_EXPORT uint32_t btpagnt_mib_entry_oid_len(uint32_t mi) {
    if (mi >= BTPAGNT_MIB_ENTRY_COUNT) {
        return 0u;
    }
    return (uint32_t)g_mib_entries[mi].oid_len;
}

WASM_EXPORT uint32_t btpagnt_mib_entry_oid_get(uint32_t mi, uint32_t pos) {
    if (mi >= BTPAGNT_MIB_ENTRY_COUNT || pos >= (uint32_t)g_mib_entries[mi].oid_len) {
        return 0u;
    }
    return g_mib_entries[mi].oid[pos];
}

WASM_EXPORT uint32_t btpagnt_mib_entry_type(uint32_t mi) {
    if (mi >= BTPAGNT_MIB_ENTRY_COUNT) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_mib_entries[mi].type;
}

WASM_EXPORT uint32_t btpagnt_mib_entry_access(uint32_t mi) {
    if (mi >= BTPAGNT_MIB_ENTRY_COUNT) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_mib_entries[mi].access;
}

WASM_EXPORT uint32_t btpagnt_mib_entry_range_min(uint32_t mi) {
    if (mi >= BTPAGNT_MIB_ENTRY_COUNT) {
        return 0u;
    }
    return g_mib_entries[mi].range_min;
}

WASM_EXPORT uint32_t btpagnt_mib_entry_range_max(uint32_t mi) {
    if (mi >= BTPAGNT_MIB_ENTRY_COUNT) {
        return 0u;
    }
    return g_mib_entries[mi].range_max;
}

WASM_EXPORT uint32_t btpagnt_table_ne(uint32_t table_id) {
    if (table_id >= BTPAGNT_TABLE_COUNT) {
        return 0u;
    }
    return (uint32_t)g_table_ne[table_id];
}

WASM_EXPORT uint32_t btpagnt_table_ni(uint32_t table_id) {
    if (table_id >= BTPAGNT_TABLE_COUNT) {
        return 0u;
    }
    return (uint32_t)g_table_ni[table_id];
}

WASM_EXPORT uint32_t btpagnt_inet_cmp(uint32_t ip1, uint32_t ip2) {
    int32_t r = inet_cmp_internal(ip1, ip2);
    if (r < 0) {
        return 0xFFFFFFFFu;
    }
    if (r > 0) {
        return 1u;
    }
    return 0u;
}

/* IPBOOTP_GLOBAL_CONFIG_SIZE / IPBOOTP_IF_BINDING_SIZE from inc/ipbootp.h */
WASM_EXPORT uint32_t btpagnt_mib_size_global_config(uint32_t server_count) {
    return SIZEOF_IPBOOTP_GLOBAL_CONFIG + (server_count * 4u);
}

WASM_EXPORT uint32_t btpagnt_mib_size_if_binding(uint32_t addr_count) {
    return SIZEOF_IPBOOTP_IF_BINDING + (addr_count * SIZEOF_IPBOOTP_IP_ADDRESS);
}

/* ------------------------------------------------------------------------- */
/* Validators matching set_global, set_globalBOOTPServerEntry,               */
/* ValidateInterfaceConfig, and MIB_INTEGER_RW_L(ifCEMaxHopCount, 1, 16)     */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t btpagnt_validate_global_log_level(uint32_t asn_level) {
    if (asn_level < d_globalLoggingLevel_none ||
        asn_level > d_globalLoggingLevel_information) {
        return MIB_S_INVALID_PARAMETER;
    }
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t btpagnt_validate_server_entry(uint32_t ip_addr, uint32_t asn_tag) {
    /*
     * In NT 5.1 mibfuncs.c set_globalBOOTPServerEntry (MIB_ACTION_VALIDATE),
     * the original code rejects 0/INADDR_NONE and non-{create,delete} tags,
     * though it had a bug overwriting dwRes before checking dwOp. Here both
     * checks are enforced cleanly.
     */
    if (ip_addr == 0u || ip_addr == INADDR_NONE_U32) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (asn_tag != d_globalBOOTPServerTag_create &&
        asn_tag != d_globalBOOTPServerTag_delete) {
        return MIB_S_INVALID_PARAMETER;
    }
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t btpagnt_validate_if_config(
    uint32_t asn_relay_mode,
    uint32_t max_hop_count,
    uint32_t min_secs
) {
    (void)min_secs;
    if (asn_relay_mode != d_ifCERelayMode_disabled &&
        asn_relay_mode != d_ifCERelayMode_enabled) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (max_hop_count < IFCE_MAX_HOP_COUNT_MIN ||
        max_hop_count > IFCE_MAX_HOP_COUNT_MAX) {
        return MIB_S_INVALID_PARAMETER;
    }
    return MIB_S_SUCCESS;
}

/* ------------------------------------------------------------------------- */
/* global group (1.3.6.1.4.1.311.1.12.1)                                     */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t btpagnt_get_global_log_level(void) {
    /* +1 adjusts internal 0..3 to ASN enum 1..4 (mibfuncs.c get_global) */
    return g_logging_level + 1u;
}

WASM_EXPORT uint32_t btpagnt_get_global_max_recv_queue(void) {
    return g_max_recv_queue_size;
}

WASM_EXPORT uint32_t btpagnt_get_global_server_count(void) {
    return g_server_count;
}

WASM_EXPORT uint32_t btpagnt_get_global(uint32_t action_id) {
    switch (action_id) {
    case MIB_ACTION_GET:
    case MIB_ACTION_GETFIRST:
        g_last_fields[0] = g_logging_level + 1u;
        g_last_fields[1] = g_max_recv_queue_size;
        g_last_fields[2] = g_server_count;
        return MIB_S_SUCCESS;
    case MIB_ACTION_GETNEXT:
    default:
        return MIB_S_INVALID_PARAMETER;
    }
}

WASM_EXPORT uint32_t btpagnt_set_global(
    uint32_t action_id,
    uint32_t asn_log_level,
    uint32_t max_recv_queue
) {
    switch (action_id) {
    case MIB_ACTION_VALIDATE:
        return btpagnt_validate_global_log_level(asn_log_level);
    case MIB_ACTION_SET:
        if (asn_log_level != 0u) {
            if (btpagnt_validate_global_log_level(asn_log_level) != MIB_S_SUCCESS) {
                return MIB_S_INVALID_PARAMETER;
            }
            /* -1 adjusts ASN enum 1..4 back to internal 0..3 */
            g_logging_level = asn_log_level - 1u;
        }
        if (max_recv_queue != 0u) {
            g_max_recv_queue_size = max_recv_queue;
        }
        return MIB_S_SUCCESS;
    case MIB_ACTION_CLEANUP:
        return MIB_S_SUCCESS;
    default:
        return MIB_S_INVALID_PARAMETER;
    }
}

/* ------------------------------------------------------------------------- */
/* globalBOOTPServerEntry table (1.3.6.1.4.1.311.1.12.1.4.1)                 */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t btpagnt_server_find(uint32_t ip_addr) {
    uint32_t idx = find_server_internal(ip_addr);
    return (idx < g_server_count) ? idx : 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t btpagnt_server_get(uint32_t action_id, uint32_t query_ip) {
    uint32_t idx;
    if (g_server_count == 0u) {
        return MIB_S_NO_MORE_ENTRIES;
    }
    idx = find_server_internal(query_ip);
    switch (action_id) {
    case MIB_ACTION_GET:
        if (idx >= g_server_count) {
            return MIB_S_ENTRY_NOT_FOUND;
        }
        break;
    case MIB_ACTION_GETFIRST:
        idx = 0u;
        break;
    case MIB_ACTION_GETNEXT:
        if (query_ip == 0u) {
            idx = 0u;
        } else {
            if (idx >= g_server_count) {
                return MIB_S_ENTRY_NOT_FOUND;
            }
            /* Intended next-entry step (fixes XP post-increment bug in mibfuncs.c) */
            idx = idx + 1u;
        }
        if (idx >= g_server_count) {
            return MIB_S_NO_MORE_ENTRIES;
        }
        break;
    default:
        return MIB_S_INVALID_PARAMETER;
    }
    g_last_ip = g_servers[idx];
    g_last_fields[0] = idx;
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t btpagnt_server_set(
    uint32_t action_id,
    uint32_t ip_addr,
    uint32_t asn_tag
) {
    uint32_t idx;
    uint32_t src;
    uint32_t dst;
    switch (action_id) {
    case MIB_ACTION_VALIDATE:
        return btpagnt_validate_server_entry(ip_addr, asn_tag);
    case MIB_ACTION_SET:
        if (btpagnt_validate_server_entry(ip_addr, asn_tag) != MIB_S_SUCCESS) {
            return MIB_S_INVALID_PARAMETER;
        }
        idx = find_server_internal(ip_addr);
        if (asn_tag == d_globalBOOTPServerTag_create) {
            /* UpdateBOOTPServerTable: idempotent if already present */
            if (idx < g_server_count) {
                return MIB_S_SUCCESS;
            }
            if (g_server_count >= BTPAGNT_MAX_SERVERS) {
                return MIB_S_TABLE_FULL;
            }
            g_servers[g_server_count] = ip_addr;
            g_server_count++;
            return MIB_S_SUCCESS;
        }
        /* d_globalBOOTPServerTag_delete: idempotent if absent */
        if (idx >= g_server_count) {
            return MIB_S_SUCCESS;
        }
        /* DELETE_SERVER_ENTRY from ip/btpagnt/defs.h */
        dst = 0u;
        for (src = 0u; src < g_server_count; src++) {
            if (src == idx) {
                continue;
            }
            g_servers[dst] = g_servers[src];
            dst++;
        }
        g_server_count--;
        g_servers[g_server_count] = 0u;
        return MIB_S_SUCCESS;
    case MIB_ACTION_CLEANUP:
        return MIB_S_SUCCESS;
    default:
        return MIB_S_INVALID_PARAMETER;
    }
}

/* ------------------------------------------------------------------------- */
/* interface table management and SNMP table callbacks                       */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t btpagnt_if_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < BTPAGNT_MAX_INTERFACES; i++) {
        if (g_ifs[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t btpagnt_if_add(
    uint32_t if_index,
    uint32_t state,
    uint32_t relay_mode_internal,
    uint32_t max_hop_count,
    uint32_t min_secs
) {
    uint32_t i;
    uint32_t slot;
    if (if_index == 0u) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (relay_mode_internal != IPBOOTP_RELAY_DISABLED &&
        relay_mode_internal != IPBOOTP_RELAY_ENABLED) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (max_hop_count < IFCE_MAX_HOP_COUNT_MIN ||
        max_hop_count > IFCE_MAX_HOP_COUNT_MAX) {
        return MIB_S_INVALID_PARAMETER;
    }
    slot = find_if_slot(if_index);
    if (slot == BTPAGNT_MAX_INTERFACES) {
        for (i = 0u; i < BTPAGNT_MAX_INTERFACES; i++) {
            if (!g_ifs[i].in_use) {
                slot = i;
                break;
            }
        }
        if (slot == BTPAGNT_MAX_INTERFACES) {
            return MIB_S_TABLE_FULL;
        }
        zero_bytes((uint8_t *)&g_ifs[slot], (uint32_t)sizeof(btpagnt_if_entry));
        g_ifs[slot].in_use = 1u;
        g_ifs[slot].if_index = if_index;
    }
    g_ifs[slot].state = state;
    g_ifs[slot].relay_mode = relay_mode_internal;
    g_ifs[slot].max_hop_count = max_hop_count;
    g_ifs[slot].min_secs_since_boot = min_secs;
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t btpagnt_if_remove(uint32_t if_index) {
    uint32_t slot = find_if_slot(if_index);
    if (slot == BTPAGNT_MAX_INTERFACES) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    zero_bytes((uint8_t *)&g_ifs[slot], (uint32_t)sizeof(btpagnt_if_entry));
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t btpagnt_if_set_stats(
    uint32_t if_index,
    uint32_t send_failures,
    uint32_t receive_failures,
    uint32_t arp_update_failures,
    uint32_t requests_received,
    uint32_t requests_discarded,
    uint32_t replies_received,
    uint32_t replies_discarded
) {
    uint32_t slot = find_if_slot(if_index);
    if (slot == BTPAGNT_MAX_INTERFACES) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    g_ifs[slot].send_failures = send_failures;
    g_ifs[slot].receive_failures = receive_failures;
    g_ifs[slot].arp_update_failures = arp_update_failures;
    g_ifs[slot].requests_received = requests_received;
    g_ifs[slot].requests_discarded = requests_discarded;
    g_ifs[slot].replies_received = replies_received;
    g_ifs[slot].replies_discarded = replies_discarded;
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t btpagnt_if_addr_add(
    uint32_t if_index,
    uint32_t ip_addr,
    uint32_t netmask
) {
    uint32_t slot = find_if_slot(if_index);
    uint32_t idx;
    if (slot == BTPAGNT_MAX_INTERFACES) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    if (ip_addr == 0u || ip_addr == INADDR_NONE_U32) {
        return MIB_S_INVALID_PARAMETER;
    }
    idx = find_if_addr_internal(&g_ifs[slot], ip_addr, netmask);
    if (idx < g_ifs[slot].addr_count) {
        return MIB_S_SUCCESS;
    }
    if (g_ifs[slot].addr_count >= BTPAGNT_MAX_IF_ADDRS) {
        return MIB_S_TABLE_FULL;
    }
    idx = g_ifs[slot].addr_count;
    g_ifs[slot].addrs[idx].addr = ip_addr;
    g_ifs[slot].addrs[idx].mask = netmask;
    g_ifs[slot].addr_count++;
    return MIB_S_SUCCESS;
}

/* ifStatsEntry table (1.3.6.1.4.1.311.1.12.2.1.1) */
WASM_EXPORT uint32_t btpagnt_if_stats_get(uint32_t action_id, uint32_t if_index) {
    uint32_t slot = 0u;
    uint32_t res = resolve_if_action(action_id, if_index, &slot);
    if (res != MIB_S_SUCCESS) {
        return res;
    }
    g_last_if_index = g_ifs[slot].if_index;
    g_last_fields[0] = g_ifs[slot].state;
    g_last_fields[1] = g_ifs[slot].send_failures;
    g_last_fields[2] = g_ifs[slot].receive_failures;
    g_last_fields[3] = g_ifs[slot].arp_update_failures;
    g_last_fields[4] = g_ifs[slot].requests_received;
    g_last_fields[5] = g_ifs[slot].requests_discarded;
    g_last_fields[6] = g_ifs[slot].replies_received;
    g_last_fields[7] = g_ifs[slot].replies_discarded;
    return MIB_S_SUCCESS;
}

/* ifConfigEntry table (1.3.6.1.4.1.311.1.12.2.2.1) */
WASM_EXPORT uint32_t btpagnt_if_config_get(uint32_t action_id, uint32_t if_index) {
    uint32_t slot = 0u;
    uint32_t res = resolve_if_action(action_id, if_index, &slot);
    if (res != MIB_S_SUCCESS) {
        return res;
    }
    g_last_if_index = g_ifs[slot].if_index;
    g_last_fields[0] = g_ifs[slot].state;
    /* +1 adjusts internal 0/1 to ASN enum 1/2 (mibfuncs.c get_ifConfigEntry) */
    g_last_fields[1] = g_ifs[slot].relay_mode + 1u;
    g_last_fields[2] = g_ifs[slot].max_hop_count;
    g_last_fields[3] = g_ifs[slot].min_secs_since_boot;
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t btpagnt_if_config_set(
    uint32_t action_id,
    uint32_t if_index,
    uint32_t asn_relay_mode,
    uint32_t max_hop_count,
    uint32_t min_secs
) {
    uint32_t slot;
    switch (action_id) {
    case MIB_ACTION_VALIDATE:
        return btpagnt_validate_if_config(asn_relay_mode, max_hop_count, min_secs);
    case MIB_ACTION_SET:
        slot = find_if_slot(if_index);
        if (slot == BTPAGNT_MAX_INTERFACES) {
            return MIB_S_ENTRY_NOT_FOUND;
        }
        if (asn_relay_mode != 0u) {
            if (asn_relay_mode != d_ifCERelayMode_disabled &&
                asn_relay_mode != d_ifCERelayMode_enabled) {
                return MIB_S_INVALID_PARAMETER;
            }
            /* -1 adjusts ASN enum 1/2 back to internal 0/1 */
            g_ifs[slot].relay_mode = asn_relay_mode - 1u;
        }
        if (max_hop_count != 0u) {
            if (max_hop_count < IFCE_MAX_HOP_COUNT_MIN ||
                max_hop_count > IFCE_MAX_HOP_COUNT_MAX) {
                return MIB_S_INVALID_PARAMETER;
            }
            g_ifs[slot].max_hop_count = max_hop_count;
        }
        g_ifs[slot].min_secs_since_boot = min_secs;
        return MIB_S_SUCCESS;
    case MIB_ACTION_CLEANUP:
        return MIB_S_SUCCESS;
    default:
        return MIB_S_INVALID_PARAMETER;
    }
}

/* ifBindingEntry table (1.3.6.1.4.1.311.1.12.2.3.1) */
WASM_EXPORT uint32_t btpagnt_if_binding_get(uint32_t action_id, uint32_t if_index) {
    uint32_t slot = 0u;
    uint32_t res = resolve_if_action(action_id, if_index, &slot);
    if (res != MIB_S_SUCCESS) {
        return res;
    }
    g_last_if_index = g_ifs[slot].if_index;
    g_last_fields[0] = g_ifs[slot].state;
    g_last_fields[1] = g_ifs[slot].addr_count;
    return MIB_S_SUCCESS;
}

/* ifAddressEntry table (1.3.6.1.4.1.311.1.12.2.4.1) */
WASM_EXPORT uint32_t btpagnt_if_address_get(
    uint32_t action_id,
    uint32_t if_index,
    uint32_t ip_addr,
    uint32_t netmask
) {
    uint32_t slot = 0u;
    uint32_t res;
    uint32_t idx;
    if (action_id == MIB_ACTION_GETNEXT && if_index != 0u) {
        slot = find_if_slot(if_index);
        if (slot == BTPAGNT_MAX_INTERFACES) {
            return MIB_S_ENTRY_NOT_FOUND;
        }
        res = MIB_S_SUCCESS;
    } else {
        res = resolve_if_action(action_id, if_index, &slot);
    }
    if (res != MIB_S_SUCCESS) {
        return res;
    }
    idx = find_if_addr_internal(&g_ifs[slot], ip_addr, netmask);
    switch (action_id) {
    case MIB_ACTION_GET:
        if (idx >= g_ifs[slot].addr_count) {
            return MIB_S_ENTRY_NOT_FOUND;
        }
        break;
    case MIB_ACTION_GETFIRST:
        idx = 0u;
        if (g_ifs[slot].addr_count == 0u) {
            return MIB_S_NO_MORE_ENTRIES;
        }
        break;
    case MIB_ACTION_GETNEXT:
        if (if_index == 0u) {
            idx = 0u;
            if (g_ifs[slot].addr_count == 0u) {
                return MIB_S_NO_MORE_ENTRIES;
            }
            break;
        }
        if (idx >= g_ifs[slot].addr_count) {
            return MIB_S_ENTRY_NOT_FOUND;
        }
        idx = idx + 1u;
        if (idx >= g_ifs[slot].addr_count) {
            return MIB_S_NO_MORE_ENTRIES;
        }
        break;
    default:
        return MIB_S_INVALID_PARAMETER;
    }
    g_last_if_index = g_ifs[slot].if_index;
    g_last_ip = g_ifs[slot].addrs[idx].addr;
    g_last_mask = g_ifs[slot].addrs[idx].mask;
    return MIB_S_SUCCESS;
}

/* ------------------------------------------------------------------------- */
/* Last query result accessors                                               */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t btpagnt_last_if_index(void) {
    return g_last_if_index;
}

WASM_EXPORT uint32_t btpagnt_last_ip(void) {
    return g_last_ip;
}

WASM_EXPORT uint32_t btpagnt_last_mask(void) {
    return g_last_mask;
}

WASM_EXPORT uint32_t btpagnt_last_field(uint32_t field_idx) {
    if (field_idx >= 8u) {
        return 0u;
    }
    return g_last_fields[field_idx];
}
