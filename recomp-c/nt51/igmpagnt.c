/*
 * nt51-igmpagnt.c - Windows XP SP1 IP IGMP SNMP Subagent MIB Subsystem
 * Freestanding C->WASM port of the NT 5.1 IGMP MIB tables, OID tree,
 * interface table GET/GETFIRST/GETNEXT/SET validation, cache/group
 * membership table, and error/status mapping.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ip/igmpagnt/, net/rras/inc/,
 * and net/inc/):
 *   defs.h     - IGMP_DEF_LOGGING_LEVEL, IGMP_DEF_RAS_CLIENT_STATS,
 *                IP_ADDRESS_LEN (4), IGMP_MIB_GET/GETFIRST/GETNEXT error
 *                remapping, Cmp, InetCmp, PRINT_IPADDR
 *   mibentry.h - mi_igmpInterfaceTable .. mi_igmpCacheVersion1HostTimer
 *                (0..26), ne_igmpInterfaceEntry (15), ni_igmpInterfaceEntry
 *                (1), ne_igmpCacheEntry (8), ni_igmpCacheEntry (2)
 *   mibentry.c - ids_igmp (1.3.6.1.3.59.1.1), relative sub-OIDs (including
 *                RFC 2933 numbering gaps 7/8/12), ASN types and access flags
 *                for mib_igmp[], tbl_igmp[], v_igmp
 *   mibfuncs.h - buf_igmpInterfaceEntry, sav_igmpInterfaceEntry,
 *                buf_igmpCacheEntry, sav_igmpCacheEntry
 *   mibfuncs.c - GetInterfaceInfo, get_igmpInterfaceEntry,
 *                ValidateInterfaceConfig, SetInterfaceConfig,
 *                set_igmpInterfaceEntry, GetCacheEntry, get_igmpCacheEntry,
 *                set_igmpCacheEntry
 *   igmprm.h   - IGMP_CONFIG_VERSION_500/600, IGMP_VERSION_1_2/3,
 *                IGMP_GLOBAL_CONFIG_ID .. IGMP_PROXY_IF_INDEX_ID (0..7),
 *                IGMP_ENUM_* flags, IGMP_IF_* types, IGMP_PROXY/ROUTER_V1..V3,
 *                IGMP_LOGGING_*, IGMP_STATE_*, RTR_QUERIER/RTR_NOT_QUERIER,
 *                IGMP_INTERFACE_ENABLED_IN_CONFIG, IGMP_GROUP_* flags,
 *                IGMP_MIB_IF_CONFIG, IGMP_MIB_IF_STATS, IGMP_MIB_GROUP_INFO
 *   snmpexts.h - MIB_ACCESS_*, MIB_ACTION_*, MIB_S_*
 *   snmp.h     - ASN_* type tags, SNMP_PDU_*
 *
 * ABI notes:
 *   All exported scalar parameters use uint32_t to avoid wasm32 signext i8.
 *   No libc imports: no memcpy/memset, no 64-bit multiplies, all tables and
 *   scratch buffers are static to respect the 64 KiB wasm32 stack limit.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 net/rras/ip/igmpagnt/defs.h constants                       */
/* ------------------------------------------------------------------ */

#define IP_ADDRESS_LEN                          4u
#define IGMP_DEF_RAS_CLIENT_STATS               0u

/* ------------------------------------------------------------------ */
/* NT 5.1 net/rras/inc/igmprm.h constants                             */
/* ------------------------------------------------------------------ */

#define IGMP_CONFIG_VERSION_500                 0x500u
#define IGMP_CONFIG_VERSION_600                 0x600u

#define IGMP_VERSION_1_2                        0x201u
#define IGMP_VERSION_1_2_5                      0x250u
#define IGMP_VERSION_3                          0x301u
#define IGMP_VERSION_3_5                        0x351u

/* MIB table TypeId values */
#define IGMP_GLOBAL_CONFIG_ID                   0u
#define IGMP_GLOBAL_STATS_ID                    1u
#define IGMP_IF_BINDING_ID                      2u
#define IGMP_IF_CONFIG_ID                       3u
#define IGMP_IF_STATS_ID                        4u
#define IGMP_IF_GROUPS_LIST_ID                  5u
#define IGMP_GROUP_IFS_LIST_ID                  6u
#define IGMP_PROXY_IF_INDEX_ID                  7u
#define IGMP_LAST_TABLE_ID                      7u

/* IGMP_MIB_GET_INPUT_DATA.Flags */
#define IGMP_ENUM_FOR_RAS_CLIENTS               0x0001u
#define IGMP_ENUM_ONE_ENTRY                     0x0002u
#define IGMP_ENUM_ALL_INTERFACES_GROUPS         0x0004u
#define IGMP_ENUM_ALL_TABLES                    0x0008u
#define IGMP_ENUM_SUPPORT_FORMAT_IGMPV3         0x0010u
#define IGMP_ENUM_INTERFACE_TABLE_BEGIN         0x0100u
#define IGMP_ENUM_INTERFACE_TABLE_CONTINUE      0x0200u
#define IGMP_ENUM_INTERFACE_TABLE_END           0x0400u
#define IGMP_ENUM_FORMAT_IGMPV3                 0x1000u

/* Interface IfType values */
#define IGMP_IF_NOT_RAS                         1u
#define IGMP_IF_RAS_ROUTER                      2u
#define IGMP_IF_RAS_SERVER                      3u
#define IGMP_IF_RAS_CLIENT                      4u
#define IGMP_IF_PROXY                           8u

/* IgmpProtocolType values */
#define IGMP_PROXY                              0u
#define IGMP_ROUTER_V1                          1u
#define IGMP_ROUTER_V2                          2u
#define IGMP_ROUTER_V3                          3u
#define IGMP_PROXY_V3                           0x10u

/* LoggingLevel values */
#define IGMP_LOGGING_NONE                       0u
#define IGMP_LOGGING_ERROR                      1u
#define IGMP_LOGGING_WARN                       2u
#define IGMP_LOGGING_INFO                       3u
#define IGMP_DEF_LOGGING_LEVEL                  IGMP_LOGGING_ERROR

/* State flags (IGMP_MIB_IF_STATS::State, etc.) */
#define IGMP_STATE_BOUND                        0x01u
#define IGMP_STATE_ENABLED_BY_RTRMGR            0x02u
#define IGMP_STATE_ENABLED_IN_CONFIG            0x04u
#define IGMP_STATE_ENABLED_BY_MGM               0x08u
#define IGMP_STATE_MGM_JOINS_ENABLED            0x10u
#define IGMP_STATE_ACTIVATED                    0x07u

/* QuerierState values */
#define RTR_NOT_QUERIER                         0x00u
#define RTR_QUERIER                             0x10u

/* IGMP_MIB_IF_CONFIG::Flags */
#define IGMP_INTERFACE_ENABLED_IN_CONFIG        0x0001u
#define IGMP_ACCEPT_RTRALERT_PACKETS_ONLY       0x0002u

/* IGMP_MIB_GROUP_INFO::Flags */
#define IGMP_GROUP_TYPE_NON_STATIC              0x0001u
#define IGMP_GROUP_TYPE_STATIC                  0x0002u
#define IGMP_GROUP_FWD_TO_MGM                   0x0004u
#define IGMP_GROUP_ALLOW                        0x0010u
#define IGMP_GROUP_BLOCK                        0x0020u
#define IGMP_GROUP_NO_STATE                     0x0040u

/* ------------------------------------------------------------------ */
/* NT 5.1 net/inc/snmpexts.h and public/sdk/inc/snmp.h constants      */
/* ------------------------------------------------------------------ */

#define ASN_UNIVERSAL                           0x00u
#define ASN_APPLICATION                         0x40u
#define ASN_CONTEXT                             0x80u
#define ASN_PRIVATE                             0xC0u
#define ASN_PRIMITIVE                           0x00u
#define ASN_CONSTRUCTOR                         0x20u

#define ASN_INTEGER                             (ASN_UNIVERSAL | ASN_PRIMITIVE | 0x02u)
#define ASN_OCTETSTRING                         (ASN_UNIVERSAL | ASN_PRIMITIVE | 0x04u)
#define ASN_NULL                                (ASN_UNIVERSAL | ASN_PRIMITIVE | 0x05u)
#define ASN_OBJECTIDENTIFIER                    (ASN_UNIVERSAL | ASN_PRIMITIVE | 0x06u)
#define ASN_IPADDRESS                           (ASN_APPLICATION | ASN_PRIMITIVE | 0x00u)
#define ASN_COUNTER32                           (ASN_APPLICATION | ASN_PRIMITIVE | 0x01u)
#define ASN_GAUGE32                             (ASN_APPLICATION | ASN_PRIMITIVE | 0x02u)
#define ASN_TIMETICKS                           (ASN_APPLICATION | ASN_PRIMITIVE | 0x03u)

#define MIB_ACCESS_NONE                         0x00u
#define MIB_ACCESS_READ                         0x01u
#define MIB_ACCESS_WRITE                        0x02u
#define MIB_ACCESS_ALL                          0x03u

#define MIB_ACTION_GET                          (ASN_CONTEXT | ASN_CONSTRUCTOR | 0x00u) /* 0xA0 */
#define MIB_ACTION_GETNEXT                      (ASN_CONTEXT | ASN_CONSTRUCTOR | 0x01u) /* 0xA1 */
#define MIB_ACTION_SET                          (ASN_CONTEXT | ASN_CONSTRUCTOR | 0x03u) /* 0xA3 */
#define MIB_ACTION_GETFIRST                     (ASN_PRIVATE | ASN_CONSTRUCTOR | 0x00u) /* 0xE0 */
#define MIB_ACTION_VALIDATE                     (ASN_PRIVATE | ASN_CONSTRUCTOR | 0x01u) /* 0xE1 */
#define MIB_ACTION_CLEANUP                      (ASN_PRIVATE | ASN_CONSTRUCTOR | 0x02u) /* 0xE2 */

/* Win32 error codes mapped to MIB_S_* in snmpexts.h */
#define ERROR_SUCCESS                           0u
#define ERROR_FILE_NOT_FOUND                    2u
#define ERROR_NOT_ENOUGH_MEMORY                 8u
#define ERROR_NOT_SUPPORTED                     50u
#define ERROR_INVALID_PARAMETER                 87u
#define ERROR_NO_MORE_ITEMS                     259u
#define ERROR_CAN_NOT_COMPLETE                  1003u
#define RPC_S_UNKNOWN_IF                        1717u
#define RPC_S_SERVER_UNAVAILABLE                1722u

#define MIB_S_SUCCESS                           ERROR_SUCCESS
#define MIB_S_NOT_SUPPORTED                     ERROR_NOT_SUPPORTED
#define MIB_S_NO_MORE_ENTRIES                   ERROR_NO_MORE_ITEMS
#define MIB_S_ENTRY_NOT_FOUND                   ERROR_FILE_NOT_FOUND
#define MIB_S_INVALID_PARAMETER                 ERROR_INVALID_PARAMETER

/* ------------------------------------------------------------------ */
/* NT 5.1 net/rras/ip/igmpagnt/mibentry.h indices and table info      */
/* ------------------------------------------------------------------ */

#define mi_igmpInterfaceTable                   0u
#define mi_igmpInterfaceEntry                   1u
#define mi_igmpInterfaceIfIndex                 2u
#define mi_igmpInterfaceQueryInterval           3u
#define mi_igmpInterfaceStatus                  4u
#define mi_igmpInterfaceVersion                 5u
#define mi_igmpInterfaceQuerier                 6u
#define mi_igmpInterfaceQueryMaxResponseTime    7u
#define mi_igmpInterfaceVersion1QuerierTimer    8u
#define mi_igmpInterfaceWrongVersionQueries     9u
#define mi_igmpInterfaceJoins                   10u
#define mi_igmpInterfaceGroups                  11u
#define mi_igmpInterfaceRobustness              12u
#define mi_igmpInterfaceLastMembQueryInterval   13u
#define mi_igmpInterfaceProxyIfIndex            14u
#define mi_igmpInterfaceQuerierUpTime           15u
#define mi_igmpInterfaceQuerierExpiryTime       16u

#define mi_igmpCacheTable                       17u
#define mi_igmpCacheEntry                       18u
#define mi_igmpCacheAddress                     19u
#define mi_igmpCacheIfIndex                     20u
#define mi_igmpCacheSelf                        21u
#define mi_igmpCacheLastReporter                22u
#define mi_igmpCacheUpTime                      23u
#define mi_igmpCacheExpiryTime                  24u
#define mi_igmpCacheStatus                      25u
#define mi_igmpCacheVersion1HostTimer           26u

#define IGMP_MIB_ENTRY_COUNT                    27u
#define IGMP_MIB_TABLE_COUNT                    2u

#define ne_igmpInterfaceEntry                   15u
#define ni_igmpInterfaceEntry                   1u

#define ne_igmpCacheEntry                       8u
#define ni_igmpCacheEntry                       2u

#define IGMP_ROOT_OID_LEN                       8u
#define IGMP_MAX_SUBOID_LEN                     3u

/* Table kind tags for mib_igmp[] descriptor array */
#define IGMP_ENTRY_KIND_TABLE_ROOT              1u
#define IGMP_ENTRY_KIND_TABLE_ENTRY             2u
#define IGMP_ENTRY_KIND_COLUMN                  3u

/* ------------------------------------------------------------------ */
/* Freestanding byte helper (no libc memset)                          */
/* ------------------------------------------------------------------ */

static void igmp_zero_bytes(void *dst, uint32_t len) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

/*
 * Network-byte-order IPv4 comparison matching InetCmp in
 * net/rras/ip/igmpagnt/defs.h (first octet in low byte).
 * Returns <0 if a < b, 0 if a == b, >0 if a > b.
 */
static int32_t igmp_inet_cmp(uint32_t a, uint32_t b) {
    uint32_t shift;
    for (shift = 0u; shift < 32u; shift += 8u) {
        uint32_t ba = (a >> shift) & 0xFFu;
        uint32_t bb = (b >> shift) & 0xFFu;
        if (ba != bb) {
            return (ba < bb) ? -1 : 1;
        }
    }
    return 0;
}

/* ------------------------------------------------------------------ */
/* NT 5.1 mibentry.c OID tree and table descriptors                   */
/* ------------------------------------------------------------------ */

/* Root OID: ids_igmp[] = {1,3,6,1,3,59,1,1} (RFC 2933 experimental.59.1.1) */
static const uint32_t g_ids_igmp[IGMP_ROOT_OID_LEN] = {
    1u, 3u, 6u, 1u, 3u, 59u, 1u, 1u
};

typedef struct IgmpMibEntryDesc {
    uint32_t index;
    uint32_t kind;
    uint32_t asn_type;
    uint32_t access;
    uint32_t suboid_len;
    uint32_t suboid[IGMP_MAX_SUBOID_LEN];
} IgmpMibEntryDesc;

/*
 * Exact mirror of mib_igmp[] in net/rras/ip/igmpagnt/mibentry.c.
 * Note that RFC 2933 omits sub-OIDs 1.1.7, 1.1.8, and 1.1.12.
 */
static const IgmpMibEntryDesc g_mib_entries[IGMP_MIB_ENTRY_COUNT] = {
    /* igmpInterfaceTable (1.3.6.1.3.59.1.1.1) */
    { mi_igmpInterfaceTable,                 IGMP_ENTRY_KIND_TABLE_ROOT,  0u,              MIB_ACCESS_NONE, 1u, { 1u, 0u,  0u } },
    { mi_igmpInterfaceEntry,                 IGMP_ENTRY_KIND_TABLE_ENTRY, 0u,              MIB_ACCESS_NONE, 2u, { 1u, 1u,  0u } },
    { mi_igmpInterfaceIfIndex,               IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_NONE, 3u, { 1u, 1u,  1u } },
    { mi_igmpInterfaceQueryInterval,         IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_ALL,  3u, { 1u, 1u,  2u } },
    { mi_igmpInterfaceStatus,                IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_ALL,  3u, { 1u, 1u,  3u } },
    { mi_igmpInterfaceVersion,               IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_ALL,  3u, { 1u, 1u,  4u } },
    { mi_igmpInterfaceQuerier,               IGMP_ENTRY_KIND_COLUMN,      ASN_IPADDRESS,   MIB_ACCESS_READ, 3u, { 1u, 1u,  5u } },
    { mi_igmpInterfaceQueryMaxResponseTime,  IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_ALL,  3u, { 1u, 1u,  6u } },
    { mi_igmpInterfaceVersion1QuerierTimer,  IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_READ, 3u, { 1u, 1u,  9u } },
    { mi_igmpInterfaceWrongVersionQueries,   IGMP_ENTRY_KIND_COLUMN,      ASN_COUNTER32,   MIB_ACCESS_READ, 3u, { 1u, 1u, 10u } },
    { mi_igmpInterfaceJoins,                 IGMP_ENTRY_KIND_COLUMN,      ASN_COUNTER32,   MIB_ACCESS_READ, 3u, { 1u, 1u, 11u } },
    { mi_igmpInterfaceGroups,                IGMP_ENTRY_KIND_COLUMN,      ASN_GAUGE32,     MIB_ACCESS_READ, 3u, { 1u, 1u, 13u } },
    { mi_igmpInterfaceRobustness,            IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_ALL,  3u, { 1u, 1u, 14u } },
    { mi_igmpInterfaceLastMembQueryInterval, IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_ALL,  3u, { 1u, 1u, 15u } },
    { mi_igmpInterfaceProxyIfIndex,          IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_ALL,  3u, { 1u, 1u, 16u } },
    { mi_igmpInterfaceQuerierUpTime,         IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_READ, 3u, { 1u, 1u, 17u } },
    { mi_igmpInterfaceQuerierExpiryTime,     IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_READ, 3u, { 1u, 1u, 18u } },

    /* igmpCacheTable (1.3.6.1.3.59.1.1.2) */
    { mi_igmpCacheTable,                     IGMP_ENTRY_KIND_TABLE_ROOT,  0u,              MIB_ACCESS_NONE, 1u, { 2u, 0u,  0u } },
    { mi_igmpCacheEntry,                     IGMP_ENTRY_KIND_TABLE_ENTRY, 0u,              MIB_ACCESS_NONE, 2u, { 2u, 1u,  0u } },
    { mi_igmpCacheAddress,                   IGMP_ENTRY_KIND_COLUMN,      ASN_IPADDRESS,   MIB_ACCESS_NONE, 3u, { 2u, 1u,  1u } },
    { mi_igmpCacheIfIndex,                   IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_NONE, 3u, { 2u, 1u,  2u } },
    { mi_igmpCacheSelf,                      IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_ALL,  3u, { 2u, 1u,  3u } },
    { mi_igmpCacheLastReporter,              IGMP_ENTRY_KIND_COLUMN,      ASN_IPADDRESS,   MIB_ACCESS_READ, 3u, { 2u, 1u,  4u } },
    { mi_igmpCacheUpTime,                    IGMP_ENTRY_KIND_COLUMN,      ASN_TIMETICKS,   MIB_ACCESS_READ, 3u, { 2u, 1u,  5u } },
    { mi_igmpCacheExpiryTime,                IGMP_ENTRY_KIND_COLUMN,      ASN_TIMETICKS,   MIB_ACCESS_READ, 3u, { 2u, 1u,  6u } },
    { mi_igmpCacheStatus,                    IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_ALL,  3u, { 2u, 1u,  7u } },
    { mi_igmpCacheVersion1HostTimer,         IGMP_ENTRY_KIND_COLUMN,      ASN_INTEGER,     MIB_ACCESS_READ, 3u, { 2u, 1u,  8u } }
};

typedef struct IgmpTableDesc {
    uint32_t root_index;
    uint32_t entry_index;
    uint32_t num_columns;
    uint32_t num_indices;
} IgmpTableDesc;

static const IgmpTableDesc g_mib_tables[IGMP_MIB_TABLE_COUNT] = {
    { mi_igmpInterfaceTable, mi_igmpInterfaceEntry, ne_igmpInterfaceEntry, ni_igmpInterfaceEntry },
    { mi_igmpCacheTable,     mi_igmpCacheEntry,     ne_igmpCacheEntry,     ni_igmpCacheEntry }
};

/* ------------------------------------------------------------------ */
/* Static runtime state (global config, interfaces, cache, local grp) */
/* ------------------------------------------------------------------ */

#define MAX_IGMP_INTERFACES                     16u
#define MAX_IGMP_CACHE                          64u
#define MAX_LOCAL_GROUPS                        32u

typedef struct IgmpGlobalConfig {
    uint32_t version;
    uint32_t logging_level;
    uint32_t ras_client_stats;
} IgmpGlobalConfig;

typedef struct IgmpGlobalStats {
    uint32_t current_group_memberships;
    uint32_t group_memberships_added;
} IgmpGlobalStats;

/* Combined IGMP_MIB_IF_CONFIG + IGMP_MIB_IF_STATS record */
typedef struct IgmpIfRecord {
    uint32_t in_use;
    /* Config (IGMP_MIB_IF_CONFIG) */
    uint32_t version;
    uint32_t if_index;
    uint32_t ip_addr;
    uint32_t if_type;
    uint32_t flags;
    uint32_t igmp_protocol_type;
    uint32_t robustness_variable;
    uint32_t startup_query_interval;
    uint32_t startup_query_count;
    uint32_t gen_query_interval;
    uint32_t gen_query_max_response_time;
    uint32_t last_mem_query_interval;
    uint32_t last_mem_query_count;
    uint32_t other_querier_present_interval;
    uint32_t group_membership_timeout;
    uint32_t num_static_groups;
    /* Stats (IGMP_MIB_IF_STATS) */
    uint32_t state;
    uint32_t querier_state;
    uint32_t querier_ip_addr;
    uint32_t proxy_if_index;
    uint32_t querier_present_time_left;
    uint32_t last_querier_change_time;
    uint32_t v1_querier_present_time_left;
    uint32_t uptime;
    uint32_t total_igmp_packets_received;
    uint32_t total_igmp_packets_for_router;
    uint32_t general_queries_received;
    uint32_t wrong_version_queries;
    uint32_t joins_received;
    uint32_t leaves_received;
    uint32_t current_group_memberships;
    uint32_t group_memberships_added;
    uint32_t wrong_checksum_packets;
    uint32_t short_packets_received;
    uint32_t long_packets_received;
    uint32_t packets_without_rtr_alert;
} IgmpIfRecord;

/* Flattened output matching buf_igmpInterfaceEntry in mibfuncs.h */
typedef struct IgmpMibIfOutput {
    uint32_t if_index;
    uint32_t query_interval;
    uint32_t status;
    uint32_t version;
    uint32_t querier_ip;
    uint32_t query_max_response_time;
    uint32_t version1_querier_timer;
    uint32_t wrong_version_queries;
    uint32_t joins;
    uint32_t groups;
    uint32_t robustness;
    uint32_t last_memb_query_interval;
    uint32_t proxy_if_index;
    uint32_t querier_up_time;
    uint32_t querier_expiry_time;
} IgmpMibIfOutput;

/* Input matching sav_igmpInterfaceEntry in mibfuncs.h */
typedef struct IgmpMibIfSetInput {
    uint32_t if_index;
    uint32_t query_interval;
    uint32_t status;
    uint32_t version;
    uint32_t query_max_response_time;
    uint32_t robustness;
    uint32_t last_memb_query_interval;
    uint32_t proxy_if_index;
} IgmpMibIfSetInput;

/* Cache/group membership entry (IGMP_MIB_GROUP_INFO) */
typedef struct IgmpCacheRecord {
    uint32_t in_use;
    uint32_t group_addr;
    uint32_t if_index;
    uint32_t ip_addr;
    uint32_t group_up_time;
    uint32_t group_expiry_time;
    uint32_t last_reporter;
    uint32_t v1_host_present_time_left;
    uint32_t flags;
} IgmpCacheRecord;

/* Flattened output matching buf_igmpCacheEntry in mibfuncs.h */
typedef struct IgmpMibCacheOutput {
    uint32_t group_addr;
    uint32_t if_index;
    uint32_t self;
    uint32_t last_reporter;
    uint32_t up_time_ticks;
    uint32_t expiry_time_ticks;
    uint32_t status;
    uint32_t version1_host_timer;
} IgmpMibCacheOutput;

typedef struct IgmpLocalGroupRecord {
    uint32_t in_use;
    uint32_t ip_addr;
    uint32_t group_addr;
} IgmpLocalGroupRecord;

static IgmpGlobalConfig g_global_cfg;
static IgmpGlobalStats g_global_stats;
static IgmpIfRecord g_if_table[MAX_IGMP_INTERFACES];
static IgmpCacheRecord g_cache_table[MAX_IGMP_CACHE];
static IgmpLocalGroupRecord g_local_groups[MAX_LOCAL_GROUPS];

/* Static ABI scratch buffers for zero-copy WASM exchange */
static uint32_t g_oid_buf[16];
static uint32_t g_desc_buf[8];
static IgmpMibIfOutput g_if_out_buf;
static IgmpMibIfSetInput g_if_set_buf;
static IgmpMibCacheOutput g_cache_out_buf;
static uint32_t g_if_raw_buf[40];
static uint32_t g_cache_raw_buf[8];

static uint32_t g_initialized = 0u;
static uint32_t g_router_connected = 0u;

/* ------------------------------------------------------------------ */
/* Internal helpers                                                   */
/* ------------------------------------------------------------------ */

static int32_t find_if_slot(uint32_t if_index) {
    uint32_t i;
    for (i = 0u; i < MAX_IGMP_INTERFACES; i++) {
        if (g_if_table[i].in_use && g_if_table[i].if_index == if_index) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t find_free_if_slot(void) {
    uint32_t i;
    for (i = 0u; i < MAX_IGMP_INTERFACES; i++) {
        if (!g_if_table[i].in_use) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t find_cache_slot(uint32_t group_addr, uint32_t if_index) {
    uint32_t i;
    for (i = 0u; i < MAX_IGMP_CACHE; i++) {
        if (g_cache_table[i].in_use &&
            g_cache_table[i].group_addr == group_addr &&
            g_cache_table[i].if_index == if_index) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t find_free_cache_slot(void) {
    uint32_t i;
    for (i = 0u; i < MAX_IGMP_CACHE; i++) {
        if (!g_cache_table[i].in_use) {
            return (int32_t)i;
        }
    }
    return -1;
}

static uint32_t is_proxy_protocol(uint32_t proto) {
    return (proto == IGMP_PROXY || proto == IGMP_PROXY_V3) ? 1u : 0u;
}

static uint32_t is_local_group_joined(uint32_t ip_addr, uint32_t group_addr) {
    uint32_t i;
    for (i = 0u; i < MAX_LOCAL_GROUPS; i++) {
        if (g_local_groups[i].in_use &&
            g_local_groups[i].ip_addr == ip_addr &&
            g_local_groups[i].group_addr == group_addr) {
            return 1u;
        }
    }
    return 0u;
}

/* Recompute derived IGMP timer values from config (RFC 2236 / mibfuncs.c) */
static void recompute_if_derived(IgmpIfRecord *r) {
    r->startup_query_count = r->robustness_variable;
    /* mibfuncs.c: (DWORD)(0.25 * GenQueryInterval) in integer arithmetic */
    r->startup_query_interval = r->gen_query_interval >> 2;
    r->last_mem_query_count = r->robustness_variable;
    r->other_querier_present_interval =
        (r->robustness_variable * r->gen_query_interval) +
        (r->gen_query_max_response_time >> 1);
    r->group_membership_timeout =
        (r->robustness_variable * r->gen_query_interval) +
        r->gen_query_max_response_time;
}

static void populate_if_output(const IgmpIfRecord *r, IgmpMibIfOutput *out) {
    out->if_index = r->if_index;
    out->query_interval = r->gen_query_interval;
    /* mibfuncs.c: active(1) if IGMP_STATE_ACTIVATED bits all set, else notInService(2) */
    out->status = ((r->state & IGMP_STATE_ACTIVATED) == IGMP_STATE_ACTIVATED) ? 1u : 2u;
    if (r->igmp_protocol_type == IGMP_ROUTER_V1) {
        out->version = 1u;
    } else if (r->igmp_protocol_type == IGMP_ROUTER_V2) {
        out->version = 2u;
    } else if (r->igmp_protocol_type == IGMP_ROUTER_V3) {
        out->version = 3u;
    } else {
        out->version = 0u;
    }
    out->querier_ip = r->querier_ip_addr;
    out->query_max_response_time = r->gen_query_max_response_time;
    out->version1_querier_timer = r->v1_querier_present_time_left;
    out->wrong_version_queries = r->wrong_version_queries;
    out->joins = r->group_memberships_added;
    out->groups = r->current_group_memberships;
    out->robustness = r->robustness_variable;
    /* mibfuncs.c: LastMemQueryInterval stored in ms, reported in 10ths of sec */
    out->last_memb_query_interval = r->last_mem_query_interval / 100u;
    out->proxy_if_index = r->proxy_if_index;
    out->querier_up_time = r->last_querier_change_time;
    out->querier_expiry_time = r->querier_present_time_left;
}

static void populate_cache_output(const IgmpCacheRecord *r, IgmpMibCacheOutput *out) {
    out->group_addr = r->group_addr;
    out->if_index = r->if_index;
    /* mibfuncs.c: 1 if joined on localhost (GetIgmpList), else 2 */
    out->self = is_local_group_joined(r->ip_addr, r->group_addr) ? 1u : 2u;
    out->last_reporter = r->last_reporter;
    /* mibfuncs.c: multiply GroupUpTime and GroupExpiryTime by 100 for TimeTicks */
    out->up_time_ticks = r->group_up_time * 100u;
    out->expiry_time_ticks = r->group_expiry_time * 100u;
    /* mibfuncs.c: cache status is always active(1) */
    out->status = 1u;
    out->version1_host_timer = r->v1_host_present_time_left;
}

static void recompute_group_counts(void) {
    uint32_t i;
    uint32_t total = 0u;
    for (i = 0u; i < MAX_IGMP_INTERFACES; i++) {
        if (g_if_table[i].in_use) {
            g_if_table[i].current_group_memberships = 0u;
        }
    }
    for (i = 0u; i < MAX_IGMP_CACHE; i++) {
        if (g_cache_table[i].in_use) {
            int32_t idx = find_if_slot(g_cache_table[i].if_index);
            total++;
            if (idx >= 0) {
                g_if_table[idx].current_group_memberships++;
            }
        }
    }
    g_global_stats.current_group_memberships = total;
}

/* ------------------------------------------------------------------ */
/* Exported initialization and buffer accessors                       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t igmp_reset(void) {
    igmp_zero_bytes(&g_global_cfg, (uint32_t)sizeof(g_global_cfg));
    igmp_zero_bytes(&g_global_stats, (uint32_t)sizeof(g_global_stats));
    igmp_zero_bytes(g_if_table, (uint32_t)sizeof(g_if_table));
    igmp_zero_bytes(g_cache_table, (uint32_t)sizeof(g_cache_table));
    igmp_zero_bytes(g_local_groups, (uint32_t)sizeof(g_local_groups));
    igmp_zero_bytes(g_oid_buf, (uint32_t)sizeof(g_oid_buf));
    igmp_zero_bytes(g_desc_buf, (uint32_t)sizeof(g_desc_buf));
    igmp_zero_bytes(&g_if_out_buf, (uint32_t)sizeof(g_if_out_buf));
    igmp_zero_bytes(&g_if_set_buf, (uint32_t)sizeof(g_if_set_buf));
    igmp_zero_bytes(&g_cache_out_buf, (uint32_t)sizeof(g_cache_out_buf));
    igmp_zero_bytes(g_if_raw_buf, (uint32_t)sizeof(g_if_raw_buf));
    igmp_zero_bytes(g_cache_raw_buf, (uint32_t)sizeof(g_cache_raw_buf));

    g_global_cfg.version = IGMP_CONFIG_VERSION_500;
    g_global_cfg.logging_level = IGMP_DEF_LOGGING_LEVEL;
    g_global_cfg.ras_client_stats = IGMP_DEF_RAS_CLIENT_STATS;
    g_router_connected = 1u;
    g_initialized = 1u;
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t igmp_set_router_connected(uint32_t connected) {
    g_router_connected = connected ? 1u : 0u;
    return g_router_connected;
}

WASM_EXPORT uint32_t igmp_get_oid_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_oid_buf;
}

WASM_EXPORT uint32_t igmp_get_desc_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_desc_buf;
}

WASM_EXPORT uint32_t igmp_get_if_out_ptr(void) {
    return (uint32_t)(uintptr_t)&g_if_out_buf;
}

WASM_EXPORT uint32_t igmp_get_if_set_ptr(void) {
    return (uint32_t)(uintptr_t)&g_if_set_buf;
}

WASM_EXPORT uint32_t igmp_get_cache_out_ptr(void) {
    return (uint32_t)(uintptr_t)&g_cache_out_buf;
}

WASM_EXPORT uint32_t igmp_get_if_raw_ptr(void) {
    return (uint32_t)(uintptr_t)g_if_raw_buf;
}

WASM_EXPORT uint32_t igmp_get_cache_raw_ptr(void) {
    return (uint32_t)(uintptr_t)g_cache_raw_buf;
}

/* ------------------------------------------------------------------ */
/* Exported MIB schema / OID tree queries (mibentry.h, mibentry.c)    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t igmp_get_entry_count(void) {
    return IGMP_MIB_ENTRY_COUNT;
}

WASM_EXPORT uint32_t igmp_get_table_count(void) {
    return IGMP_MIB_TABLE_COUNT;
}

WASM_EXPORT uint32_t igmp_get_root_oid(void) {
    uint32_t i;
    for (i = 0u; i < IGMP_ROOT_OID_LEN; i++) {
        g_oid_buf[i] = g_ids_igmp[i];
    }
    return IGMP_ROOT_OID_LEN;
}

/*
 * Writes full OID (root + relative sub-OID) into g_oid_buf and returns length.
 * Returns 0 if entry_index is out of bounds.
 */
WASM_EXPORT uint32_t igmp_get_entry_oid(uint32_t entry_index) {
    uint32_t i;
    const IgmpMibEntryDesc *e;
    if (entry_index >= IGMP_MIB_ENTRY_COUNT) {
        return 0u;
    }
    e = &g_mib_entries[entry_index];
    for (i = 0u; i < IGMP_ROOT_OID_LEN; i++) {
        g_oid_buf[i] = g_ids_igmp[i];
    }
    for (i = 0u; i < e->suboid_len; i++) {
        g_oid_buf[IGMP_ROOT_OID_LEN + i] = e->suboid[i];
    }
    return IGMP_ROOT_OID_LEN + e->suboid_len;
}

/*
 * Writes {index, kind, asn_type, access, suboid_len, sub0, sub1, sub2}
 * into g_desc_buf. Returns MIB_S_SUCCESS or MIB_S_INVALID_PARAMETER.
 */
WASM_EXPORT uint32_t igmp_get_entry_desc(uint32_t entry_index) {
    const IgmpMibEntryDesc *e;
    if (entry_index >= IGMP_MIB_ENTRY_COUNT) {
        return MIB_S_INVALID_PARAMETER;
    }
    e = &g_mib_entries[entry_index];
    g_desc_buf[0] = e->index;
    g_desc_buf[1] = e->kind;
    g_desc_buf[2] = e->asn_type;
    g_desc_buf[3] = e->access;
    g_desc_buf[4] = e->suboid_len;
    g_desc_buf[5] = e->suboid[0];
    g_desc_buf[6] = e->suboid[1];
    g_desc_buf[7] = e->suboid[2];
    return MIB_S_SUCCESS;
}

/*
 * Writes {root_index, entry_index, num_columns, num_indices} into g_desc_buf.
 */
WASM_EXPORT uint32_t igmp_get_table_desc(uint32_t table_index) {
    const IgmpTableDesc *t;
    if (table_index >= IGMP_MIB_TABLE_COUNT) {
        return MIB_S_INVALID_PARAMETER;
    }
    t = &g_mib_tables[table_index];
    g_desc_buf[0] = t->root_index;
    g_desc_buf[1] = t->entry_index;
    g_desc_buf[2] = t->num_columns;
    g_desc_buf[3] = t->num_indices;
    g_desc_buf[4] = 0u;
    g_desc_buf[5] = 0u;
    g_desc_buf[6] = 0u;
    g_desc_buf[7] = 0u;
    return MIB_S_SUCCESS;
}

/* Reverse lookup from relative sub-OID (len 1..3) to mi_* index, or 0xFFFFFFFF. */
WASM_EXPORT uint32_t igmp_find_entry_by_suboid(uint32_t len, uint32_t s0, uint32_t s1, uint32_t s2) {
    uint32_t i;
    if (len < 1u || len > IGMP_MAX_SUBOID_LEN) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i < IGMP_MIB_ENTRY_COUNT; i++) {
        const IgmpMibEntryDesc *e = &g_mib_entries[i];
        if (e->suboid_len != len) {
            continue;
        }
        if (e->suboid[0] != s0) {
            continue;
        }
        if (len >= 2u && e->suboid[1] != s1) {
            continue;
        }
        if (len >= 3u && e->suboid[2] != s2) {
            continue;
        }
        return e->index;
    }
    return 0xFFFFFFFFu;
}

/* ------------------------------------------------------------------ */
/* Exported defs.h helpers: InetCmp and MIB error remapping           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t igmp_inet_cmp_u32(uint32_t ip1, uint32_t ip2) {
    int32_t c = igmp_inet_cmp(ip1, ip2);
    if (c < 0) {
        return 0xFFFFFFFFu;
    }
    return (c > 0) ? 1u : 0u;
}

/*
 * Matches error remapping in defs.h (IGMP_MIB_GET / GETFIRST / GETNEXT)
 * and GetInterfaceInfo / GetCacheEntry in mibfuncs.c.
 */
WASM_EXPORT uint32_t igmp_map_mib_error(uint32_t action_id, uint32_t win32_err) {
    if (win32_err == ERROR_SUCCESS) {
        return MIB_S_SUCCESS;
    }
    if (action_id != MIB_ACTION_GET &&
        action_id != MIB_ACTION_GETFIRST &&
        action_id != MIB_ACTION_GETNEXT) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (win32_err == ERROR_INVALID_PARAMETER ||
        win32_err == RPC_S_SERVER_UNAVAILABLE ||
        win32_err == RPC_S_UNKNOWN_IF ||
        win32_err == ERROR_CAN_NOT_COMPLETE ||
        win32_err == MIB_S_NO_MORE_ENTRIES) {
        return (action_id == MIB_ACTION_GET)
            ? MIB_S_ENTRY_NOT_FOUND
            : MIB_S_NO_MORE_ENTRIES;
    }
    return win32_err;
}

/* ------------------------------------------------------------------ */
/* Exported interface table management and SNMP callbacks             */
/* ------------------------------------------------------------------ */

/*
 * Adds or updates an IGMP interface entry with RFC 2236 / NT 5.1 defaults.
 * ip_addr is in network byte order (low byte = first octet).
 */
WASM_EXPORT uint32_t igmp_if_upsert(
    uint32_t if_index,
    uint32_t ip_addr,
    uint32_t if_type,
    uint32_t protocol_type,
    uint32_t state,
    uint32_t querier_ip
) {
    int32_t slot;
    IgmpIfRecord *r;
    if (!g_initialized) {
        igmp_reset();
    }
    if (if_index == 0u) {
        return MIB_S_INVALID_PARAMETER;
    }
    slot = find_if_slot(if_index);
    if (slot < 0) {
        slot = find_free_if_slot();
        if (slot < 0) {
            return ERROR_NOT_ENOUGH_MEMORY;
        }
        r = &g_if_table[slot];
        igmp_zero_bytes(r, (uint32_t)sizeof(*r));
        r->in_use = 1u;
        r->version = IGMP_CONFIG_VERSION_500;
        r->if_index = if_index;
        r->flags = IGMP_INTERFACE_ENABLED_IN_CONFIG;
        /* Standard RFC 2236 / NT 5.1 defaults */
        r->robustness_variable = 2u;
        r->gen_query_interval = 125u;
        r->gen_query_max_response_time = 100u; /* 10.0 sec in tenths */
        r->last_mem_query_interval = 1000u;    /* 1.0 sec in ms */
        r->querier_state = (querier_ip == ip_addr) ? RTR_QUERIER : RTR_NOT_QUERIER;
    } else {
        r = &g_if_table[slot];
    }
    r->ip_addr = ip_addr;
    r->if_type = if_type;
    r->igmp_protocol_type = protocol_type;
    r->state = state;
    r->querier_ip_addr = querier_ip;
    recompute_if_derived(r);
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t igmp_if_remove(uint32_t if_index) {
    int32_t slot = find_if_slot(if_index);
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    igmp_zero_bytes(&g_if_table[slot], (uint32_t)sizeof(g_if_table[slot]));
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t igmp_if_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < MAX_IGMP_INTERFACES; i++) {
        if (g_if_table[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t igmp_if_set_stats(
    uint32_t if_index,
    uint32_t wrong_ver_queries,
    uint32_t joins_added,
    uint32_t v1_querier_timer,
    uint32_t querier_up_time,
    uint32_t querier_expiry_time,
    uint32_t proxy_if_index
) {
    int32_t slot = find_if_slot(if_index);
    IgmpIfRecord *r;
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    r = &g_if_table[slot];
    r->wrong_version_queries = wrong_ver_queries;
    r->group_memberships_added = joins_added;
    r->v1_querier_present_time_left = v1_querier_timer;
    r->last_querier_change_time = querier_up_time;
    r->querier_present_time_left = querier_expiry_time;
    r->proxy_if_index = proxy_if_index;
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t igmp_if_set_last_mem_query_ms(uint32_t if_index, uint32_t ms) {
    int32_t slot = find_if_slot(if_index);
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    g_if_table[slot].last_mem_query_interval = ms;
    return MIB_S_SUCCESS;
}

/*
 * Exports raw IGMP_MIB_IF_CONFIG + derived fields for an interface into
 * g_if_raw_buf (for verifying SetInterfaceConfig recomputation).
 */
WASM_EXPORT uint32_t igmp_if_get_raw_config(uint32_t if_index) {
    int32_t slot = find_if_slot(if_index);
    IgmpIfRecord *r;
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    r = &g_if_table[slot];
    g_if_raw_buf[0] = r->version;
    g_if_raw_buf[1] = r->if_index;
    g_if_raw_buf[2] = r->ip_addr;
    g_if_raw_buf[3] = r->if_type;
    g_if_raw_buf[4] = r->flags;
    g_if_raw_buf[5] = r->igmp_protocol_type;
    g_if_raw_buf[6] = r->robustness_variable;
    g_if_raw_buf[7] = r->startup_query_interval;
    g_if_raw_buf[8] = r->startup_query_count;
    g_if_raw_buf[9] = r->gen_query_interval;
    g_if_raw_buf[10] = r->gen_query_max_response_time;
    g_if_raw_buf[11] = r->last_mem_query_interval;
    g_if_raw_buf[12] = r->last_mem_query_count;
    g_if_raw_buf[13] = r->other_querier_present_interval;
    g_if_raw_buf[14] = r->group_membership_timeout;
    g_if_raw_buf[15] = r->state;
    return MIB_S_SUCCESS;
}

/*
 * Port of get_igmpInterfaceEntry from net/rras/ip/igmpagnt/mibfuncs.c.
 * Writes buf_igmpInterfaceEntry fields into g_if_out_buf.
 */
WASM_EXPORT uint32_t igmp_get_interface_entry(uint32_t action_id, uint32_t if_index) {
    uint32_t effective_action = action_id;
    uint32_t i;
    int32_t best_slot = -1;
    uint32_t best_index = 0xFFFFFFFFu;

    if (!g_initialized) {
        igmp_reset();
    }
    if (!g_router_connected) {
        return igmp_map_mib_error(action_id, RPC_S_SERVER_UNAVAILABLE);
    }
    if (action_id != MIB_ACTION_GET &&
        action_id != MIB_ACTION_GETFIRST &&
        action_id != MIB_ACTION_GETNEXT) {
        return MIB_S_INVALID_PARAMETER;
    }

    /* GetInterfaceInfo: GETNEXT with IfIndex == 0 becomes GETFIRST */
    if (if_index == 0u && action_id == MIB_ACTION_GETNEXT) {
        effective_action = MIB_ACTION_GETFIRST;
    }

    if (effective_action == MIB_ACTION_GET) {
        best_slot = find_if_slot(if_index);
        if (best_slot < 0) {
            return MIB_S_ENTRY_NOT_FOUND;
        }
        /* Note: mibfuncs.c allows GET on IGMP_PROXY interfaces */
    } else if (effective_action == MIB_ACTION_GETFIRST) {
        for (i = 0u; i < MAX_IGMP_INTERFACES; i++) {
            const IgmpIfRecord *r = &g_if_table[i];
            if (!r->in_use) {
                continue;
            }
            /* mibfuncs.c lines 236-243: skip proxy interfaces on walk */
            if (is_proxy_protocol(r->igmp_protocol_type)) {
                continue;
            }
            if (r->if_index < best_index) {
                best_index = r->if_index;
                best_slot = (int32_t)i;
            }
        }
        if (best_slot < 0) {
            return MIB_S_NO_MORE_ENTRIES;
        }
    } else {
        for (i = 0u; i < MAX_IGMP_INTERFACES; i++) {
            const IgmpIfRecord *r = &g_if_table[i];
            if (!r->in_use || r->if_index <= if_index) {
                continue;
            }
            if (is_proxy_protocol(r->igmp_protocol_type)) {
                continue;
            }
            if (r->if_index < best_index) {
                best_index = r->if_index;
                best_slot = (int32_t)i;
            }
        }
        if (best_slot < 0) {
            return MIB_S_NO_MORE_ENTRIES;
        }
    }

    populate_if_output(&g_if_table[best_slot], &g_if_out_buf);
    return MIB_S_SUCCESS;
}

/*
 * Port of ValidateInterfaceConfig from net/rras/ip/igmpagnt/mibfuncs.c.
 * Reads sav_igmpInterfaceEntry from g_if_set_buf.
 *
 * Note: NT 5.1 mibfuncs.c lines 441-460 accidentally checked dwValue
 * (still holding igmpInterfaceVersion) instead of dwMaxRespTime and
 * dwRobustness. Here we validate the actual max_resp_time and robustness
 * parameters against the intended bounds documented in those comments.
 */
WASM_EXPORT uint32_t igmp_validate_interface_config(void) {
    uint32_t if_index = g_if_set_buf.if_index;
    uint32_t query_interval = g_if_set_buf.query_interval;
    uint32_t version = g_if_set_buf.version;
    uint32_t max_resp_time = g_if_set_buf.query_max_response_time;
    uint32_t robustness = g_if_set_buf.robustness;
    uint32_t last_mem_interval = g_if_set_buf.last_memb_query_interval;
    uint32_t group_membership_timeout;

    if (if_index == 0u) {
        return MIB_S_INVALID_PARAMETER;
    }
    /* Minimum 10 seconds to prevent flooding the network */
    if (query_interval < 10u) {
        return MIB_S_INVALID_PARAMETER;
    }
    /* IGMP versions 1 and 2 supported by igmpagnt */
    if (version != 1u && version != 2u) {
        return MIB_S_INVALID_PARAMETER;
    }
    /* QueryMaxResponseTime is in tenths of a second: min 10 (1.0 s) */
    if (max_resp_time < 10u) {
        return MIB_S_INVALID_PARAMETER;
    }
    /* Guard overflow before multiplying query_interval by 10 */
    if (query_interval > (0xFFFFFFFFu / 10u) || max_resp_time > (query_interval * 10u)) {
        return MIB_S_INVALID_PARAMETER;
    }
    /* RobustnessVariable must be non-zero */
    if (robustness == 0u) {
        return MIB_S_INVALID_PARAMETER;
    }
    /* Guard overflow for robustness * query_interval + max_resp_time */
    if (robustness > (0xFFFFFFFFu / query_interval)) {
        return MIB_S_INVALID_PARAMETER;
    }
    group_membership_timeout = robustness * query_interval;
    if (group_membership_timeout > (0xFFFFFFFFu - max_resp_time)) {
        return MIB_S_INVALID_PARAMETER;
    }
    group_membership_timeout += max_resp_time;
    if (last_mem_interval > group_membership_timeout) {
        return MIB_S_INVALID_PARAMETER;
    }
    return MIB_S_SUCCESS;
}

/*
 * Port of set_igmpInterfaceEntry from net/rras/ip/igmpagnt/mibfuncs.c.
 * Handles MIB_ACTION_VALIDATE, MIB_ACTION_SET, and MIB_ACTION_CLEANUP
 * using g_if_set_buf.
 */
WASM_EXPORT uint32_t igmp_set_interface_entry(uint32_t action_id) {
    if (!g_initialized) {
        igmp_reset();
    }
    switch (action_id) {
        case MIB_ACTION_VALIDATE:
            return igmp_validate_interface_config();

        case MIB_ACTION_SET: {
            int32_t slot;
            IgmpIfRecord *r;
            if (!g_router_connected) {
                return igmp_map_mib_error(MIB_ACTION_GET, RPC_S_SERVER_UNAVAILABLE);
            }
            slot = find_if_slot(g_if_set_buf.if_index);
            if (slot < 0) {
                return MIB_S_ENTRY_NOT_FOUND;
            }
            r = &g_if_table[slot];
            if (g_if_set_buf.version != 0u) {
                r->igmp_protocol_type = (g_if_set_buf.version == 1u)
                    ? IGMP_ROUTER_V1
                    : IGMP_ROUTER_V2;
            }
            r->robustness_variable = g_if_set_buf.robustness;
            r->gen_query_interval = g_if_set_buf.query_interval;
            r->gen_query_max_response_time = g_if_set_buf.query_max_response_time;
            r->last_mem_query_interval = g_if_set_buf.last_memb_query_interval;
            recompute_if_derived(r);
            return MIB_S_SUCCESS;
        }

        case MIB_ACTION_CLEANUP:
            return MIB_S_SUCCESS;

        default:
            return MIB_S_INVALID_PARAMETER;
    }
}

/* ------------------------------------------------------------------ */
/* Exported cache / group membership table and SNMP callbacks         */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t igmp_local_group_add(uint32_t ip_addr, uint32_t group_addr) {
    uint32_t i;
    if (!g_initialized) {
        igmp_reset();
    }
    for (i = 0u; i < MAX_LOCAL_GROUPS; i++) {
        if (g_local_groups[i].in_use &&
            g_local_groups[i].ip_addr == ip_addr &&
            g_local_groups[i].group_addr == group_addr) {
            return MIB_S_SUCCESS;
        }
    }
    for (i = 0u; i < MAX_LOCAL_GROUPS; i++) {
        if (!g_local_groups[i].in_use) {
            g_local_groups[i].in_use = 1u;
            g_local_groups[i].ip_addr = ip_addr;
            g_local_groups[i].group_addr = group_addr;
            return MIB_S_SUCCESS;
        }
    }
    return ERROR_NOT_ENOUGH_MEMORY;
}

WASM_EXPORT uint32_t igmp_local_group_remove(uint32_t ip_addr, uint32_t group_addr) {
    uint32_t i;
    for (i = 0u; i < MAX_LOCAL_GROUPS; i++) {
        if (g_local_groups[i].in_use &&
            g_local_groups[i].ip_addr == ip_addr &&
            g_local_groups[i].group_addr == group_addr) {
            g_local_groups[i].in_use = 0u;
            g_local_groups[i].ip_addr = 0u;
            g_local_groups[i].group_addr = 0u;
            return MIB_S_SUCCESS;
        }
    }
    return MIB_S_ENTRY_NOT_FOUND;
}

WASM_EXPORT uint32_t igmp_cache_upsert(
    uint32_t group_addr,
    uint32_t if_index,
    uint32_t ip_addr,
    uint32_t last_reporter,
    uint32_t up_time_sec,
    uint32_t expiry_time_sec,
    uint32_t v1_host_timer,
    uint32_t flags
) {
    int32_t slot;
    IgmpCacheRecord *r;
    if (!g_initialized) {
        igmp_reset();
    }
    if (group_addr == 0u || if_index == 0u) {
        return MIB_S_INVALID_PARAMETER;
    }
    slot = find_cache_slot(group_addr, if_index);
    if (slot < 0) {
        slot = find_free_cache_slot();
        if (slot < 0) {
            return ERROR_NOT_ENOUGH_MEMORY;
        }
        r = &g_cache_table[slot];
        igmp_zero_bytes(r, (uint32_t)sizeof(*r));
        r->in_use = 1u;
        r->group_addr = group_addr;
        r->if_index = if_index;
        g_global_stats.group_memberships_added++;
    } else {
        r = &g_cache_table[slot];
    }
    r->ip_addr = ip_addr;
    r->last_reporter = last_reporter;
    r->group_up_time = up_time_sec;
    r->group_expiry_time = expiry_time_sec;
    r->v1_host_present_time_left = v1_host_timer;
    r->flags = flags;
    recompute_group_counts();
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t igmp_cache_remove(uint32_t group_addr, uint32_t if_index) {
    int32_t slot = find_cache_slot(group_addr, if_index);
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    igmp_zero_bytes(&g_cache_table[slot], (uint32_t)sizeof(g_cache_table[slot]));
    recompute_group_counts();
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t igmp_cache_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < MAX_IGMP_CACHE; i++) {
        if (g_cache_table[i].in_use) {
            count++;
        }
    }
    return count;
}

/*
 * Compare two (group_addr, if_index) cache keys using network-order InetCmp
 * on group_addr, then numeric comparison on if_index.
 */
static int32_t compare_cache_keys(
    uint32_t g1, uint32_t i1,
    uint32_t g2, uint32_t i2
) {
    int32_t c = igmp_inet_cmp(g1, g2);
    if (c != 0) {
        return c;
    }
    if (i1 < i2) {
        return -1;
    }
    return (i1 > i2) ? 1 : 0;
}

/*
 * Port of get_igmpCacheEntry from net/rras/ip/igmpagnt/mibfuncs.c.
 * Two-key ordered lookup by (GroupAddr via InetCmp, IfIndex).
 * Writes buf_igmpCacheEntry fields into g_cache_out_buf.
 */
WASM_EXPORT uint32_t igmp_get_cache_entry(uint32_t action_id, uint32_t group_addr, uint32_t if_index) {
    uint32_t effective_action = action_id;
    uint32_t i;
    int32_t best_slot = -1;

    if (!g_initialized) {
        igmp_reset();
    }
    if (!g_router_connected) {
        return igmp_map_mib_error(action_id, RPC_S_SERVER_UNAVAILABLE);
    }
    if (action_id != MIB_ACTION_GET &&
        action_id != MIB_ACTION_GETFIRST &&
        action_id != MIB_ACTION_GETNEXT) {
        return MIB_S_INVALID_PARAMETER;
    }

    /* mibfuncs.c lines 770-773: GETNEXT with Group == 0 becomes GETFIRST */
    if (group_addr == 0u && action_id == MIB_ACTION_GETNEXT) {
        effective_action = MIB_ACTION_GETFIRST;
    }

    if (effective_action == MIB_ACTION_GET) {
        best_slot = find_cache_slot(group_addr, if_index);
        if (best_slot < 0) {
            return MIB_S_ENTRY_NOT_FOUND;
        }
    } else if (effective_action == MIB_ACTION_GETFIRST) {
        for (i = 0u; i < MAX_IGMP_CACHE; i++) {
            const IgmpCacheRecord *r = &g_cache_table[i];
            if (!r->in_use) {
                continue;
            }
            if (best_slot < 0 ||
                compare_cache_keys(
                    r->group_addr, r->if_index,
                    g_cache_table[best_slot].group_addr, g_cache_table[best_slot].if_index
                ) < 0) {
                best_slot = (int32_t)i;
            }
        }
        if (best_slot < 0) {
            return MIB_S_NO_MORE_ENTRIES;
        }
    } else {
        for (i = 0u; i < MAX_IGMP_CACHE; i++) {
            const IgmpCacheRecord *r = &g_cache_table[i];
            if (!r->in_use) {
                continue;
            }
            if (compare_cache_keys(r->group_addr, r->if_index, group_addr, if_index) <= 0) {
                continue;
            }
            if (best_slot < 0 ||
                compare_cache_keys(
                    r->group_addr, r->if_index,
                    g_cache_table[best_slot].group_addr, g_cache_table[best_slot].if_index
                ) < 0) {
                best_slot = (int32_t)i;
            }
        }
        if (best_slot < 0) {
            return MIB_S_NO_MORE_ENTRIES;
        }
    }

    populate_cache_output(&g_cache_table[best_slot], &g_cache_out_buf);
    return MIB_S_SUCCESS;
}

/* Port of set_igmpCacheEntry from net/rras/ip/igmpagnt/mibfuncs.c */
WASM_EXPORT uint32_t igmp_set_cache_entry(uint32_t action_id) {
    (void)action_id;
    return MIB_S_NOT_SUPPORTED;
}

/* Global stats query helper */
WASM_EXPORT uint32_t igmp_get_global_current_groups(void) {
    return g_global_stats.current_group_memberships;
}

WASM_EXPORT uint32_t igmp_get_global_groups_added(void) {
    return g_global_stats.group_memberships_added;
}

/* Validates an IPv4 multicast group address (224.0.0.0/4) in network order */
WASM_EXPORT uint32_t igmp_is_multicast_addr(uint32_t ip_net_order) {
    uint32_t first_octet = ip_net_order & 0xFFu;
    return (first_octet >= 224u && first_octet <= 239u) ? 1u : 0u;
}
