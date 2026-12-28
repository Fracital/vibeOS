/*
 * nt51-ripagnt.c - Windows XP SP1 IP RIPv2 SNMP Subagent MIB Subsystem
 * Freestanding C->WASM port of the NT 5.1 RIPv2 MIB tables, OID tree,
 * validation logic, global/interface/peer counters and configuration tables.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ip/ripagnt/ and net/rras/inc/):
 *   defs.h     - IPRIP_DEF_LOG_LEVEL, IPRIP_DEF_SEND_Q_SIZE,
 *                IPRIP_DEF_RECV_Q_SIZE, IPRIP_DEF_MIN_TRIG_UPDATE_INTR,
 *                IPRIP_DEF_PEER_FILTER_MODE, MAX_PROTOCOL_FLAG_VALUE (0x1ff),
 *                IP_ADDRESS_LEN (4), InetCmp, FIND_PEER_ENTRY, DELETE_PEER_ENTRY,
 *                FIND_FILTER, FIND_IP_ADDRESS
 *   mibentry.h - mi_global .. mi_ifPSPeerBadResponseEntries (0..82),
 *                ne_* / ni_* table column and index counts,
 *                d_globalLoggingLevel_*, d_globalPeerFilterMode_*,
 *                d_ifSEState_*, d_ifCEState_*, d_ifCEUpdateMode_*,
 *                d_ifCEAcceptMode_*, d_ifCEAnnounceMode_*,
 *                d_ifCEAuthenticationType_*, d_ifCEUnicastPeerMode_*,
 *                d_ifCEAcceptFilterMode_*, d_ifCEAnnounceFilterMode_*,
 *                d_ifBindingState_*, d_Tag_create (1), d_Tag_delete (2)
 *   mibentry.c - ids_msiprip2 (1.3.6.1.4.1.311.1.11), per-entry relative OIDs,
 *                MIB access (RO/RW) and ASN types for mib_msiprip2[]
 *   mibfuncs.h - buf_*, sav_* instrumentation buffer layouts
 *   mibfuncs.c - get_global, set_global, get_ifStatsEntry, get_ifConfigEntry,
 *                set_ifConfigEntry, ValidateInterfaceConfig,
 *                get_ifPeerStatsEntry, get_globalPeerFilterEntry
 *   ipriprm.h  - IPRIP_GLOBAL_STATS_ID .. IPRIP_PEER_STATS_ID,
 *                IPRIP_LOGGING_*, IPRIP_FILTER_*, IPRIP_STATE_*,
 *                IPRIP_FLAG_*, IPRIP_UPDATE_*, IPRIP_ACCEPT_*,
 *                IPRIP_ANNOUNCE_*, IPRIP_AUTHTYPE_*, IPRIP_PEER_*,
 *                IPRIP_MAX_AUTHKEY_SIZE (16), structure layouts
 *
 * ABI notes:
 *   All exported scalar parameters use uint32_t to avoid wasm32 signext i8.
 *   No libc imports: no memcpy/memset, no 64-bit multiplies, all state and
 *   scratch buffers are static to respect the 64 KiB wasm32 stack limit.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 net/rras/inc/ipriprm.h constants                            */
/* ------------------------------------------------------------------ */

#define IPRIP_GLOBAL_STATS_ID                   0u
#define IPRIP_GLOBAL_CONFIG_ID                  1u
#define IPRIP_IF_STATS_ID                       2u
#define IPRIP_IF_CONFIG_ID                      3u
#define IPRIP_IF_BINDING_ID                     4u
#define IPRIP_PEER_STATS_ID                     5u

#define IPRIP_LOGGING_NONE                      0u
#define IPRIP_LOGGING_ERROR                     1u
#define IPRIP_LOGGING_WARN                      2u
#define IPRIP_LOGGING_INFO                      3u

#define IPRIP_FILTER_DISABLED                   0u
#define IPRIP_FILTER_INCLUDE                    1u
#define IPRIP_FILTER_EXCLUDE                    2u

#define IPRIP_STATE_ENABLED                     0x00000001u
#define IPRIP_STATE_BOUND                       0x00000002u

#define IPRIP_MAX_AUTHKEY_SIZE                  16u
#define IP_ADDRESS_LEN                          4u

#define IPRIP_FLAG_ACCEPT_HOST_ROUTES           0x00000001u
#define IPRIP_FLAG_ANNOUNCE_HOST_ROUTES         0x00000002u
#define IPRIP_FLAG_ACCEPT_DEFAULT_ROUTES        0x00000004u
#define IPRIP_FLAG_ANNOUNCE_DEFAULT_ROUTES      0x00000008u
#define IPRIP_FLAG_SPLIT_HORIZON                0x00000010u
#define IPRIP_FLAG_POISON_REVERSE               0x00000020u
#define IPRIP_FLAG_GRACEFUL_SHUTDOWN            0x00000040u
#define IPRIP_FLAG_TRIGGERED_UPDATES            0x00000080u
#define IPRIP_FLAG_OVERWRITE_STATIC_ROUTES      0x00000100u
#define IPRIP_FLAG_NO_SUBNET_SUMMARY            0x00000200u

/* defs.h */
#define MAX_PROTOCOL_FLAG_VALUE                 0x000001FFu

#define IPRIP_UPDATE_PERIODIC                   0u
#define IPRIP_UPDATE_DEMAND                     1u

#define IPRIP_ACCEPT_DISABLED                   0u
#define IPRIP_ACCEPT_RIP1                       1u
#define IPRIP_ACCEPT_RIP1_COMPAT                2u
#define IPRIP_ACCEPT_RIP2                       3u

#define IPRIP_ANNOUNCE_DISABLED                 0u
#define IPRIP_ANNOUNCE_RIP1                     1u
#define IPRIP_ANNOUNCE_RIP1_COMPAT              2u
#define IPRIP_ANNOUNCE_RIP2                     3u

#define IPRIP_AUTHTYPE_NONE                     1u
#define IPRIP_AUTHTYPE_SIMPLE_PASSWORD          2u
#define IPRIP_AUTHTYPE_MD5                      3u

#define IPRIP_PEER_DISABLED                     0u
#define IPRIP_PEER_ALSO                         1u
#define IPRIP_PEER_ONLY                         2u

/* defs.h filter types */
#define RIP_MIB_ACCEPT_FILTER                   1u
#define RIP_MIB_ANNOUNCE_FILTER                 2u

/* ------------------------------------------------------------------ */
/* NT 5.1 net/rras/ip/ripagnt/mibentry.h enumerations                 */
/* ------------------------------------------------------------------ */

#define d_globalLoggingLevel_none               1u
#define d_globalLoggingLevel_error              2u
#define d_globalLoggingLevel_warning            3u
#define d_globalLoggingLevel_information        4u

#define d_globalPeerFilterMode_disable          1u
#define d_globalPeerFilterMode_include          2u
#define d_globalPeerFilterMode_exclude          3u

#define d_ifSEState_enabled                     1u
#define d_ifSEState_bound                       2u
#define d_ifCEState_enabled                     1u
#define d_ifCEState_bound                       2u

#define d_ifCEUpdateMode_periodic               1u
#define d_ifCEUpdateMode_demand                 2u

#define d_ifCEAcceptMode_disable                1u
#define d_ifCEAcceptMode_rip1                   2u
#define d_ifCEAcceptMode_rip1Compat             3u
#define d_ifCEAcceptMode_rip2                   4u

#define d_ifCEAnnounceMode_disable              1u
#define d_ifCEAnnounceMode_rip1                 2u
#define d_ifCEAnnounceMode_rip1Compat           3u
#define d_ifCEAnnounceMode_rip2                 4u

#define d_ifCEAuthenticationType_noAuth         1u
#define d_ifCEAuthenticationType_simplePassword 2u
#define d_ifCEAuthenticationType_md5            3u

#define d_ifCEUnicastPeerMode_disable           1u
#define d_ifCEUnicastPeerMode_peerAlso          2u
#define d_ifCEUnicastPeerMode_peerOnly          3u

#define d_ifCEAcceptFilterMode_disable          1u
#define d_ifCEAcceptFilterMode_include          2u
#define d_ifCEAcceptFilterMode_exclude          3u

#define d_ifCEAnnounceFilterMode_disable        1u
#define d_ifCEAnnounceFilterMode_include        2u
#define d_ifCEAnnounceFilterMode_exclude        3u

#define d_ifBindingState_enabled                1u
#define d_ifBindingState_bound                  2u

#define d_Tag_create                            1u
#define d_Tag_delete                            2u

/* defs.h global config defaults */
#define IPRIP_DEF_LOG_LEVEL                     d_globalLoggingLevel_none
#define IPRIP_DEF_SEND_Q_SIZE                   (1024u * 1024u)
#define IPRIP_DEF_RECV_Q_SIZE                   (1024u * 1024u)
#define IPRIP_DEF_MIN_TRIG_UPDATE_INTR          5u
#define IPRIP_DEF_PEER_FILTER_MODE              d_globalPeerFilterMode_disable

/* ------------------------------------------------------------------ */
/* MIB entry indices (mibentry.h)                                     */
/* ------------------------------------------------------------------ */

#define mi_global                               0u
#define mi_globalSystemRouteChanges             1u
#define mi_globalTotalResponseSends             2u
#define mi_globalLoggingLevel                   3u
#define mi_globalMaxRecQueueSize                4u
#define mi_globalMaxSendQueueSize               5u
#define mi_globalMinTriggeredUpdateInterval     6u
#define mi_globalPeerFilterMode                 7u
#define mi_globalPeerFilterCount                8u
#define mi_globalPeerFilterTable                9u
#define mi_globalPeerFilterEntry                10u
#define mi_globalPFAddr                         11u
#define mi_globalPFTag                          12u
#define mi_interface                            13u
#define mi_ifStatsTable                         14u
#define mi_ifStatsEntry                         15u
#define mi_ifSEIndex                            16u
#define mi_ifSEState                            17u
#define mi_ifSESendFailures                     18u
#define mi_ifSEReceiveFailures                  19u
#define mi_ifSERequestSends                     20u
#define mi_ifSERequestReceiveds                 21u
#define mi_ifSEResponseSends                    22u
#define mi_ifSEResponseReceiveds                23u
#define mi_ifSEBadResponsePacketReceiveds       24u
#define mi_ifSEBadResponseEntriesReceiveds      25u
#define mi_ifSETriggeredUpdateSends             26u
#define mi_ifConfigTable                        27u
#define mi_ifConfigEntry                        28u
#define mi_ifCEIndex                            29u
#define mi_ifCEState                            30u
#define mi_ifCEMetric                           31u
#define mi_ifCEUpdateMode                       32u
#define mi_ifCEAcceptMode                       33u
#define mi_ifCEAnnounceMode                     34u
#define mi_ifCEProtocolFlags                    35u
#define mi_ifCERouteExpirationInterval          36u
#define mi_ifCERouteRemovalInterval             37u
#define mi_ifCEFullUpdateInterval               38u
#define mi_ifCEAuthenticationType               39u
#define mi_ifCEAuthenticationKey                40u
#define mi_ifCERouteTag                         41u
#define mi_ifCEUnicastPeerMode                  42u
#define mi_ifCEAcceptFilterMode                 43u
#define mi_ifCEAnnounceFilterMode               44u
#define mi_ifCEUnicastPeerCount                 45u
#define mi_ifCEAcceptFilterCount                46u
#define mi_ifCEAnnounceFilterCount              47u
#define mi_ifUnicastPeersTable                  48u
#define mi_ifUnicastPeersEntry                  49u
#define mi_ifUPIfIndex                          50u
#define mi_ifUPAddress                          51u
#define mi_ifUPTag                              52u
#define mi_ifAcceptRouteFilterTable             53u
#define mi_ifAcceptRouteFilterEntry             54u
#define mi_ifAcceptRFIfIndex                    55u
#define mi_ifAcceptRFLoAddress                  56u
#define mi_ifAcceptRFHiAddress                  57u
#define mi_ifAcceptRFTag                        58u
#define mi_ifAnnounceRouteFilterTable           59u
#define mi_ifAnnounceRouteFilterEntry           60u
#define mi_ifAnnounceRFIfIndex                  61u
#define mi_ifAnnounceRFLoAddress                62u
#define mi_ifAnnounceRFHiAddress                63u
#define mi_ifAnnounceRFTag                      64u
#define mi_ifBindingTable                       65u
#define mi_ifBindingEntry                       66u
#define mi_ifBindingIndex                       67u
#define mi_ifBindingState                       68u
#define mi_ifBindingCounts                      69u
#define mi_ifAddressTable                       70u
#define mi_ifAddressEntry                       71u
#define mi_ifAEIfIndex                          72u
#define mi_ifAEAddress                          73u
#define mi_ifAEMask                             74u
#define mi_peer                                 75u
#define mi_ifPeerStatsTable                     76u
#define mi_ifPeerStatsEntry                     77u
#define mi_ifPSAddress                          78u
#define mi_ifPSLastPeerRouteTag                 79u
#define mi_ifPSLastPeerUpdateTickCount          80u
#define mi_ifPSLastPeerUpdateVersion            81u
#define mi_ifPSPeerBadResponsePackets           82u
#define mi_ifPSPeerBadResponseEntries           83u
#define MIB_ENTRY_COUNT                         84u

/* Table element/index counts (mibentry.h) */
#define ne_globalPeerFilterEntry                2u
#define ni_globalPeerFilterEntry                1u
#define ne_ifStatsEntry                         11u
#define ni_ifStatsEntry                         1u
#define ne_ifConfigEntry                        19u
#define ni_ifConfigEntry                        1u
#define ne_ifUnicastPeersEntry                  3u
#define ni_ifUnicastPeersEntry                  2u
#define ne_ifAcceptRouteFilterEntry             4u
#define ni_ifAcceptRouteFilterEntry             3u
#define ne_ifAnnounceRouteFilterEntry           4u
#define ni_ifAnnounceRouteFilterEntry           3u
#define ne_ifBindingEntry                       3u
#define ni_ifBindingEntry                       1u
#define ne_ifAddressEntry                       3u
#define ni_ifAddressEntry                       3u
#define ne_ifPeerStatsEntry                     6u
#define ni_ifPeerStatsEntry                     1u

/* ------------------------------------------------------------------ */
/* SNMP MIB action and status codes                                   */
/* ------------------------------------------------------------------ */

#define MIB_ACTION_GET                          0u
#define MIB_ACTION_GETNEXT                      1u
#define MIB_ACTION_GETFIRST                     2u
#define MIB_ACTION_VALIDATE                     3u
#define MIB_ACTION_SET                          4u
#define MIB_ACTION_CLEANUP                      5u

#define MIB_S_SUCCESS                           0u
#define MIB_S_NO_MORE_ENTRIES                   1u
#define MIB_S_INVALID_PARAMETER                 2u
#define MIB_S_ENTRY_NOT_FOUND                   3u
#define MIB_S_NOT_SUPPORTED                     4u
#define MIB_S_NO_SPACE                          5u
#define MIB_S_ACCESS_DENIED                     6u

/* MIB entry access flags matching mibentry.c */
#define MIB_ACCESS_NONE                         0u
#define MIB_ACCESS_READ                         1u
#define MIB_ACCESS_WRITE                        2u
#define MIB_ACCESS_READWRITE                    3u

/* Simplified ASN value types matching mibentry.c */
#define MIB_TYPE_NONE                           0u
#define MIB_TYPE_INTEGER                        1u
#define MIB_TYPE_COUNTER                        2u
#define MIB_TYPE_TIMETICKS                      3u
#define MIB_TYPE_OCTETSTRING                    4u
#define MIB_TYPE_IPADDRESS                      5u
#define MIB_TYPE_CONTAINER                      6u

/* ------------------------------------------------------------------ */
/* Capacity limits (static storage, no heap)                          */
/* ------------------------------------------------------------------ */

#define MAX_GLOBAL_PEER_FILTERS                 32u
#define MAX_INTERFACES                          16u
#define MAX_UNICAST_PEERS                       8u
#define MAX_ROUTE_FILTERS                       8u
#define MAX_IF_BINDINGS                         4u
#define MAX_PEER_STATS                          32u
#define SCRATCH_BUF_SIZE                        256u

/* ------------------------------------------------------------------ */
/* Structures (matching ipriprm.h)                                    */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t GS_SystemRouteChanges;
    uint32_t GS_TotalResponsesSent;
} IPRIP_GLOBAL_STATS;

typedef struct {
    uint32_t GC_LoggingLevel;
    uint32_t GC_MaxRecvQueueSize;
    uint32_t GC_MaxSendQueueSize;
    uint32_t GC_MinTriggeredUpdateInterval;
    uint32_t GC_PeerFilterMode;
    uint32_t GC_PeerFilterCount;
} IPRIP_GLOBAL_CONFIG;

typedef struct {
    uint32_t IS_State;
    uint32_t IS_SendFailures;
    uint32_t IS_ReceiveFailures;
    uint32_t IS_RequestsSent;
    uint32_t IS_RequestsReceived;
    uint32_t IS_ResponsesSent;
    uint32_t IS_ResponsesReceived;
    uint32_t IS_BadResponsePacketsReceived;
    uint32_t IS_BadResponseEntriesReceived;
    uint32_t IS_TriggeredUpdatesSent;
} IPRIP_IF_STATS;

typedef struct {
    uint32_t IC_State;
    uint32_t IC_Metric;
    uint32_t IC_UpdateMode;
    uint32_t IC_AcceptMode;
    uint32_t IC_AnnounceMode;
    uint32_t IC_ProtocolFlags;
    uint32_t IC_RouteExpirationInterval;
    uint32_t IC_RouteRemovalInterval;
    uint32_t IC_FullUpdateInterval;
    uint32_t IC_AuthenticationType;
    uint8_t  IC_AuthenticationKey[IPRIP_MAX_AUTHKEY_SIZE];
    uint32_t IC_AuthenticationKeyLen;
    uint32_t IC_RouteTag;
    uint32_t IC_UnicastPeerMode;
    uint32_t IC_AcceptFilterMode;
    uint32_t IC_AnnounceFilterMode;
    uint32_t IC_UnicastPeerCount;
    uint32_t IC_AcceptFilterCount;
    uint32_t IC_AnnounceFilterCount;
} IPRIP_IF_CONFIG;

typedef struct {
    uint32_t RF_LoAddress;
    uint32_t RF_HiAddress;
} IPRIP_ROUTE_FILTER;

typedef struct {
    uint32_t IA_Address;
    uint32_t IA_Netmask;
} IPRIP_IP_ADDRESS;

typedef struct {
    uint32_t PS_LastPeerRouteTag;
    uint32_t PS_LastPeerUpdateTickCount;
    uint32_t PS_LastPeerUpdateVersion;
    uint32_t PS_BadResponsePacketsFromPeer;
    uint32_t PS_BadResponseEntriesFromPeer;
} IPRIP_PEER_STATS;

typedef struct {
    uint32_t in_use;
    uint32_t if_index;
    IPRIP_IF_STATS stats;
    IPRIP_IF_CONFIG config;
    uint32_t unicast_peers[MAX_UNICAST_PEERS];
    IPRIP_ROUTE_FILTER accept_filters[MAX_ROUTE_FILTERS];
    IPRIP_ROUTE_FILTER announce_filters[MAX_ROUTE_FILTERS];
    uint32_t binding_count;
    IPRIP_IP_ADDRESS bindings[MAX_IF_BINDINGS];
} RIP_IF_ENTRY;

typedef struct {
    uint32_t in_use;
    uint32_t peer_addr;
    IPRIP_PEER_STATS stats;
} RIP_PEER_ENTRY;

typedef struct {
    uint8_t oid_len;
    uint8_t access;
    uint8_t type;
    uint8_t oid[4];
} MIB_META;

/* ------------------------------------------------------------------ */
/* Root OID and per-entry metadata from mibentry.c                    */
/* ------------------------------------------------------------------ */

static const uint32_t ids_msiprip2[9] = {
    1u, 3u, 6u, 1u, 4u, 1u, 311u, 1u, 11u
};

static const MIB_META g_mib_meta[MIB_ENTRY_COUNT] = {
    /* 0  mi_global */
    { 2, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 1, 0, 0, 0 } },
    /* 1  mi_globalSystemRouteChanges */
    { 3, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 1, 1, 0, 0 } },
    /* 2  mi_globalTotalResponseSends */
    { 3, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 1, 2, 0, 0 } },
    /* 3  mi_globalLoggingLevel */
    { 3, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 1, 3, 0, 0 } },
    /* 4  mi_globalMaxRecQueueSize */
    { 3, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 1, 4, 0, 0 } },
    /* 5  mi_globalMaxSendQueueSize */
    { 3, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 1, 5, 0, 0 } },
    /* 6  mi_globalMinTriggeredUpdateInterval */
    { 3, MIB_ACCESS_READWRITE, MIB_TYPE_TIMETICKS,   { 1, 6, 0, 0 } },
    /* 7  mi_globalPeerFilterMode */
    { 3, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 1, 7, 0, 0 } },
    /* 8  mi_globalPeerFilterCount */
    { 3, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 1, 8, 0, 0 } },
    /* 9  mi_globalPeerFilterTable */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 1, 9, 0, 0 } },
    /* 10 mi_globalPeerFilterEntry */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 1, 9, 1, 0 } },
    /* 11 mi_globalPFAddr */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_IPADDRESS,   { 1, 9, 1, 1 } },
    /* 12 mi_globalPFTag */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 1, 9, 1, 2 } },
    /* 13 mi_interface */
    { 2, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 0, 0, 0 } },
    /* 14 mi_ifStatsTable */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 1, 0, 0 } },
    /* 15 mi_ifStatsEntry */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 1, 1, 0 } },
    /* 16 mi_ifSEIndex */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 1, 1, 1 } },
    /* 17 mi_ifSEState */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 1, 1, 2 } },
    /* 18 mi_ifSESendFailures */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 2, 1, 1, 3 } },
    /* 19 mi_ifSEReceiveFailures */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 2, 1, 1, 4 } },
    /* 20 mi_ifSERequestSends */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 2, 1, 1, 5 } },
    /* 21 mi_ifSERequestReceiveds */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 2, 1, 1, 6 } },
    /* 22 mi_ifSEResponseSends */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 2, 1, 1, 7 } },
    /* 23 mi_ifSEResponseReceiveds */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 2, 1, 1, 8 } },
    /* 24 mi_ifSEBadResponsePacketReceiveds */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 2, 1, 1, 9 } },
    /* 25 mi_ifSEBadResponseEntriesReceiveds */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 2, 1, 1, 10 } },
    /* 26 mi_ifSETriggeredUpdateSends */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 2, 1, 1, 11 } },
    /* 27 mi_ifConfigTable */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 2, 0, 0 } },
    /* 28 mi_ifConfigEntry */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 2, 1, 0 } },
    /* 29 mi_ifCEIndex */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 2, 1, 1 } },
    /* 30 mi_ifCEState */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 2, 1, 2 } },
    /* 31 mi_ifCEMetric */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 2, 2, 1, 3 } },
    /* 32 mi_ifCEUpdateMode */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 2, 2, 1, 4 } },
    /* 33 mi_ifCEAcceptMode */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 2, 2, 1, 5 } },
    /* 34 mi_ifCEAnnounceMode */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 2, 2, 1, 6 } },
    /* 35 mi_ifCEProtocolFlags */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 2, 2, 1, 7 } },
    /* 36 mi_ifCERouteExpirationInterval */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_TIMETICKS,   { 2, 2, 1, 8 } },
    /* 37 mi_ifCERouteRemovalInterval */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_TIMETICKS,   { 2, 2, 1, 9 } },
    /* 38 mi_ifCEFullUpdateInterval */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_TIMETICKS,   { 2, 2, 1, 10 } },
    /* 39 mi_ifCEAuthenticationType */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 2, 2, 1, 11 } },
    /* 40 mi_ifCEAuthenticationKey */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_OCTETSTRING, { 2, 2, 1, 12 } },
    /* 41 mi_ifCERouteTag */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 2, 2, 1, 13 } },
    /* 42 mi_ifCEUnicastPeerMode */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 2, 2, 1, 14 } },
    /* 43 mi_ifCEAcceptFilterMode */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 2, 2, 1, 15 } },
    /* 44 mi_ifCEAnnounceFilterMode */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_INTEGER,     { 2, 2, 1, 16 } },
    /* 45 mi_ifCEUnicastPeerCount */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 2, 1, 17 } },
    /* 46 mi_ifCEAcceptFilterCount */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 2, 1, 18 } },
    /* 47 mi_ifCEAnnounceFilterCount */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 2, 1, 19 } },
    /* 48 mi_ifUnicastPeersTable */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 3, 0, 0 } },
    /* 49 mi_ifUnicastPeersEntry */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 3, 1, 0 } },
    /* 50 mi_ifUPIfIndex */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 3, 1, 1 } },
    /* 51 mi_ifUPAddress */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_IPADDRESS,   { 2, 3, 1, 2 } },
    /* 52 mi_ifUPTag */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 3, 1, 3 } },
    /* 53 mi_ifAcceptRouteFilterTable */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 4, 0, 0 } },
    /* 54 mi_ifAcceptRouteFilterEntry */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 4, 1, 0 } },
    /* 55 mi_ifAcceptRFIfIndex */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 4, 1, 1 } },
    /* 56 mi_ifAcceptRFLoAddress */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_IPADDRESS,   { 2, 4, 1, 2 } },
    /* 57 mi_ifAcceptRFHiAddress */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_IPADDRESS,   { 2, 4, 1, 3 } },
    /* 58 mi_ifAcceptRFTag */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 4, 1, 4 } },
    /* 59 mi_ifAnnounceRouteFilterTable */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 5, 0, 0 } },
    /* 60 mi_ifAnnounceRouteFilterEntry */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 5, 1, 0 } },
    /* 61 mi_ifAnnounceRFIfIndex */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 5, 1, 1 } },
    /* 62 mi_ifAnnounceRFLoAddress */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_IPADDRESS,   { 2, 5, 1, 2 } },
    /* 63 mi_ifAnnounceRFHiAddress */
    { 4, MIB_ACCESS_READWRITE, MIB_TYPE_IPADDRESS,   { 2, 5, 1, 3 } },
    /* 64 mi_ifAnnounceRFTag */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 5, 1, 4 } },
    /* 65 mi_ifBindingTable */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 6, 0, 0 } },
    /* 66 mi_ifBindingEntry */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 6, 1, 0 } },
    /* 67 mi_ifBindingIndex */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 6, 1, 1 } },
    /* 68 mi_ifBindingState */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 6, 1, 2 } },
    /* 69 mi_ifBindingCounts */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 2, 6, 1, 3 } },
    /* 70 mi_ifAddressTable */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 7, 0, 0 } },
    /* 71 mi_ifAddressEntry */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 2, 7, 1, 0 } },
    /* 72 mi_ifAEIfIndex */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 2, 7, 1, 1 } },
    /* 73 mi_ifAEAddress */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_IPADDRESS,   { 2, 7, 1, 2 } },
    /* 74 mi_ifAEMask */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_IPADDRESS,   { 2, 7, 1, 3 } },
    /* 75 mi_peer */
    { 2, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 3, 0, 0, 0 } },
    /* 76 mi_ifPeerStatsTable */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 3, 1, 0, 0 } },
    /* 77 mi_ifPeerStatsEntry */
    { 3, MIB_ACCESS_NONE,      MIB_TYPE_CONTAINER,   { 3, 1, 1, 0 } },
    /* 78 mi_ifPSAddress */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_IPADDRESS,   { 3, 1, 1, 1 } },
    /* 79 mi_ifPSLastPeerRouteTag */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 3, 1, 1, 2 } },
    /* 80 mi_ifPSLastPeerUpdateTickCount */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_TIMETICKS,   { 3, 1, 1, 3 } },
    /* 81 mi_ifPSLastPeerUpdateVersion */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_INTEGER,     { 3, 1, 1, 4 } },
    /* 82 mi_ifPSPeerBadResponsePackets */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 3, 1, 1, 5 } },
    /* 83 mi_ifPSPeerBadResponseEntries */
    { 4, MIB_ACCESS_READ,      MIB_TYPE_COUNTER,     { 3, 1, 1, 6 } }
};

/* ------------------------------------------------------------------ */
/* Static state                                                       */
/* ------------------------------------------------------------------ */

static IPRIP_GLOBAL_STATS g_global_stats;
static IPRIP_GLOBAL_CONFIG g_global_config;
static uint32_t g_global_peer_filters[MAX_GLOBAL_PEER_FILTERS];
static RIP_IF_ENTRY g_interfaces[MAX_INTERFACES];
static RIP_PEER_ENTRY g_peers[MAX_PEER_STATS];
static uint32_t g_last_index;
static uint32_t g_last_status;
static uint32_t g_initialized;
static uint8_t g_scratch[SCRATCH_BUF_SIZE];

/* ------------------------------------------------------------------ */
/* Internal freestanding helpers                                      */
/* ------------------------------------------------------------------ */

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

/*
 * Network-byte-order IPv4 comparison matching InetCmp in defs.h.
 * Returns <0 if a < b, 0 if equal, >0 if a > b in dotted-quad order.
 */
static int32_t inet_cmp_nbo(uint32_t a, uint32_t b) {
    int32_t r;
    r = (int32_t)(a & 0x000000FFu) - (int32_t)(b & 0x000000FFu);
    if (r != 0) {
        return r;
    }
    r = (int32_t)((a >> 8) & 0xFFu) - (int32_t)((b >> 8) & 0xFFu);
    if (r != 0) {
        return r;
    }
    r = (int32_t)((a >> 16) & 0xFFu) - (int32_t)((b >> 16) & 0xFFu);
    if (r != 0) {
        return r;
    }
    return (int32_t)((a >> 24) & 0xFFu) - (int32_t)((b >> 24) & 0xFFu);
}

static void ensure_init(void) {
    if (g_initialized) {
        return;
    }
    zero_bytes((uint8_t *)&g_global_stats, (uint32_t)sizeof(g_global_stats));
    zero_bytes((uint8_t *)&g_global_config, (uint32_t)sizeof(g_global_config));
    zero_bytes((uint8_t *)g_global_peer_filters, (uint32_t)sizeof(g_global_peer_filters));
    zero_bytes((uint8_t *)g_interfaces, (uint32_t)sizeof(g_interfaces));
    zero_bytes((uint8_t *)g_peers, (uint32_t)sizeof(g_peers));

    /* Apply NT 5.1 defaults from defs.h */
    g_global_config.GC_LoggingLevel = IPRIP_LOGGING_NONE;
    g_global_config.GC_MaxRecvQueueSize = IPRIP_DEF_RECV_Q_SIZE;
    g_global_config.GC_MaxSendQueueSize = IPRIP_DEF_SEND_Q_SIZE;
    g_global_config.GC_MinTriggeredUpdateInterval = IPRIP_DEF_MIN_TRIG_UPDATE_INTR;
    g_global_config.GC_PeerFilterMode = IPRIP_FILTER_DISABLED;
    g_global_config.GC_PeerFilterCount = 0u;

    g_last_index = 0u;
    g_last_status = MIB_S_SUCCESS;
    g_initialized = 1u;
}

static int32_t find_if_slot(uint32_t if_index) {
    uint32_t i;
    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (g_interfaces[i].in_use && g_interfaces[i].if_index == if_index) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t resolve_if_slot(uint32_t action, uint32_t if_index) {
    uint32_t i;
    int32_t best = -1;

    if (action == MIB_ACTION_GETNEXT && if_index == 0u) {
        action = MIB_ACTION_GETFIRST;
    }

    if (action == MIB_ACTION_GET) {
        best = find_if_slot(if_index);
        if (best >= 0) {
            g_last_index = g_interfaces[best].if_index;
            g_last_status = MIB_S_SUCCESS;
        } else {
            g_last_status = MIB_S_ENTRY_NOT_FOUND;
        }
        return best;
    }

    if (action == MIB_ACTION_GETFIRST) {
        for (i = 0u; i < MAX_INTERFACES; i++) {
            if (!g_interfaces[i].in_use) {
                continue;
            }
            if (best < 0 || g_interfaces[i].if_index < g_interfaces[best].if_index) {
                best = (int32_t)i;
            }
        }
    } else if (action == MIB_ACTION_GETNEXT) {
        for (i = 0u; i < MAX_INTERFACES; i++) {
            if (!g_interfaces[i].in_use) {
                continue;
            }
            if (g_interfaces[i].if_index > if_index) {
                if (best < 0 || g_interfaces[i].if_index < g_interfaces[best].if_index) {
                    best = (int32_t)i;
                }
            }
        }
    } else {
        g_last_status = MIB_S_INVALID_PARAMETER;
        return -1;
    }

    if (best >= 0) {
        g_last_index = g_interfaces[best].if_index;
        g_last_status = MIB_S_SUCCESS;
    } else {
        g_last_status = MIB_S_NO_MORE_ENTRIES;
    }
    return best;
}

static int32_t find_peer_slot(uint32_t addr_nbo) {
    uint32_t i;
    for (i = 0u; i < MAX_PEER_STATS; i++) {
        if (g_peers[i].in_use && g_peers[i].peer_addr == addr_nbo) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t resolve_peer_slot(uint32_t action, uint32_t addr_nbo) {
    uint32_t i;
    int32_t best = -1;

    if (action == MIB_ACTION_GETNEXT && addr_nbo == 0u) {
        action = MIB_ACTION_GETFIRST;
    }

    if (action == MIB_ACTION_GET) {
        best = find_peer_slot(addr_nbo);
        if (best >= 0) {
            g_last_index = g_peers[best].peer_addr;
            g_last_status = MIB_S_SUCCESS;
        } else {
            g_last_status = MIB_S_ENTRY_NOT_FOUND;
        }
        return best;
    }

    if (action == MIB_ACTION_GETFIRST) {
        for (i = 0u; i < MAX_PEER_STATS; i++) {
            if (!g_peers[i].in_use) {
                continue;
            }
            if (best < 0 || inet_cmp_nbo(g_peers[i].peer_addr, g_peers[best].peer_addr) < 0) {
                best = (int32_t)i;
            }
        }
    } else if (action == MIB_ACTION_GETNEXT) {
        for (i = 0u; i < MAX_PEER_STATS; i++) {
            if (!g_peers[i].in_use) {
                continue;
            }
            if (inet_cmp_nbo(g_peers[i].peer_addr, addr_nbo) > 0) {
                if (best < 0 || inet_cmp_nbo(g_peers[i].peer_addr, g_peers[best].peer_addr) < 0) {
                    best = (int32_t)i;
                }
            }
        }
    } else {
        g_last_status = MIB_S_INVALID_PARAMETER;
        return -1;
    }

    if (best >= 0) {
        g_last_index = g_peers[best].peer_addr;
        g_last_status = MIB_S_SUCCESS;
    } else {
        g_last_status = MIB_S_NO_MORE_ENTRIES;
    }
    return best;
}

/* ------------------------------------------------------------------ */
/* Exported lifecycle and utility functions                           */
/* ------------------------------------------------------------------ */

WASM_EXPORT void ripagnt_reset(void) {
    g_initialized = 0u;
    ensure_init();
}

WASM_EXPORT uint32_t ripagnt_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t ripagnt_last_index(void) {
    return g_last_index;
}

WASM_EXPORT uint32_t ripagnt_last_status(void) {
    return g_last_status;
}

WASM_EXPORT uint32_t ripagnt_inet_cmp(uint32_t a_nbo, uint32_t b_nbo) {
    int32_t r = inet_cmp_nbo(a_nbo, b_nbo);
    if (r < 0) {
        return 0xFFFFFFFFu;
    }
    if (r > 0) {
        return 1u;
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* OID tree and MIB metadata (mibentry.h / mibentry.c)                */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ripagnt_oid_root_len(void) {
    return 9u;
}

WASM_EXPORT uint32_t ripagnt_oid_root_get(uint32_t idx) {
    if (idx >= 9u) {
        return 0xFFFFFFFFu;
    }
    return ids_msiprip2[idx];
}

WASM_EXPORT uint32_t ripagnt_mib_entry_count(void) {
    return MIB_ENTRY_COUNT;
}

WASM_EXPORT uint32_t ripagnt_mib_get_access(uint32_t mi) {
    if (mi >= MIB_ENTRY_COUNT) {
        return MIB_ACCESS_NONE;
    }
    return (uint32_t)g_mib_meta[mi].access;
}

WASM_EXPORT uint32_t ripagnt_mib_get_type(uint32_t mi) {
    if (mi >= MIB_ENTRY_COUNT) {
        return MIB_TYPE_NONE;
    }
    return (uint32_t)g_mib_meta[mi].type;
}

WASM_EXPORT uint32_t ripagnt_mib_get_oid_len(uint32_t mi) {
    if (mi >= MIB_ENTRY_COUNT) {
        return 0u;
    }
    return (uint32_t)g_mib_meta[mi].oid_len;
}

WASM_EXPORT uint32_t ripagnt_mib_get_oid_sub(uint32_t mi, uint32_t sub_idx) {
    if (mi >= MIB_ENTRY_COUNT || sub_idx >= (uint32_t)g_mib_meta[mi].oid_len) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_mib_meta[mi].oid[sub_idx];
}

WASM_EXPORT uint32_t ripagnt_mib_lookup_rel_oid(uint32_t s0, uint32_t s1, uint32_t s2, uint32_t s3, uint32_t len) {
    uint32_t i;
    uint32_t q[4];
    if (len < 2u || len > 4u) {
        return 0xFFFFFFFFu;
    }
    q[0] = s0;
    q[1] = s1;
    q[2] = s2;
    q[3] = s3;
    for (i = 0u; i < MIB_ENTRY_COUNT; i++) {
        uint32_t j;
        uint32_t match = 1u;
        if ((uint32_t)g_mib_meta[i].oid_len != len) {
            continue;
        }
        for (j = 0u; j < len; j++) {
            if ((uint32_t)g_mib_meta[i].oid[j] != q[j]) {
                match = 0u;
                break;
            }
        }
        if (match) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t ripagnt_check_write_access(uint32_t mi, uint32_t value_type) {
    if (mi >= MIB_ENTRY_COUNT) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    if ((g_mib_meta[mi].access & MIB_ACCESS_WRITE) == 0u) {
        return MIB_S_ACCESS_DENIED;
    }
    if ((uint32_t)g_mib_meta[mi].type != value_type) {
        return MIB_S_INVALID_PARAMETER;
    }
    return MIB_S_SUCCESS;
}

/* ------------------------------------------------------------------ */
/* Validation matching set_global and ValidateInterfaceConfig         */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ripagnt_validate_global(uint32_t logging_level, uint32_t peer_filter_mode) {
    if (logging_level < d_globalLoggingLevel_none ||
        logging_level > d_globalLoggingLevel_information) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (peer_filter_mode < d_globalPeerFilterMode_disable ||
        peer_filter_mode > d_globalPeerFilterMode_exclude) {
        return MIB_S_INVALID_PARAMETER;
    }
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t ripagnt_validate_if_config(
    uint32_t metric,
    uint32_t update_mode,
    uint32_t accept_mode,
    uint32_t announce_mode,
    uint32_t proto_flags,
    uint32_t auth_type,
    uint32_t unicast_peer_mode,
    uint32_t accept_filter_mode,
    uint32_t announce_filter_mode
) {
    if (metric > 16u) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (update_mode != d_ifCEUpdateMode_periodic &&
        update_mode != d_ifCEUpdateMode_demand) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (accept_mode < d_ifCEAcceptMode_disable ||
        accept_mode > d_ifCEAcceptMode_rip2) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (announce_mode < d_ifCEAnnounceMode_disable ||
        announce_mode > d_ifCEAnnounceMode_rip2) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (proto_flags > MAX_PROTOCOL_FLAG_VALUE) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (auth_type < d_ifCEAuthenticationType_noAuth ||
        auth_type > d_ifCEAuthenticationType_md5) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (unicast_peer_mode < d_ifCEUnicastPeerMode_disable ||
        unicast_peer_mode > d_ifCEUnicastPeerMode_peerOnly) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (accept_filter_mode < d_ifCEAcceptFilterMode_disable ||
        accept_filter_mode > d_ifCEAcceptFilterMode_exclude) {
        return MIB_S_INVALID_PARAMETER;
    }
    if (announce_filter_mode < d_ifCEAnnounceFilterMode_disable ||
        announce_filter_mode > d_ifCEAnnounceFilterMode_exclude) {
        return MIB_S_INVALID_PARAMETER;
    }
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t ripagnt_validate_filter_range(uint32_t lo_nbo, uint32_t hi_nbo) {
    if (inet_cmp_nbo(lo_nbo, hi_nbo) > 0) {
        return MIB_S_INVALID_PARAMETER;
    }
    return MIB_S_SUCCESS;
}

/* ------------------------------------------------------------------ */
/* Global group (1.3.6.1.4.1.311.1.11.1)                              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ripagnt_global_get_field(uint32_t mi) {
    ensure_init();
    g_last_status = MIB_S_SUCCESS;
    switch (mi) {
    case mi_globalSystemRouteChanges:
        return g_global_stats.GS_SystemRouteChanges;
    case mi_globalTotalResponseSends:
        return g_global_stats.GS_TotalResponsesSent;
    case mi_globalLoggingLevel:
        /* get_global adds +1 to map internal 0-based enum to ASN 1-based enum */
        return g_global_config.GC_LoggingLevel + 1u;
    case mi_globalMaxRecQueueSize:
        return g_global_config.GC_MaxRecvQueueSize;
    case mi_globalMaxSendQueueSize:
        return g_global_config.GC_MaxSendQueueSize;
    case mi_globalMinTriggeredUpdateInterval:
        return g_global_config.GC_MinTriggeredUpdateInterval;
    case mi_globalPeerFilterMode:
        return g_global_config.GC_PeerFilterMode + 1u;
    case mi_globalPeerFilterCount:
        return g_global_config.GC_PeerFilterCount;
    default:
        g_last_status = MIB_S_ENTRY_NOT_FOUND;
        return 0u;
    }
}

WASM_EXPORT uint32_t ripagnt_global_set_field(uint32_t mi, uint32_t val) {
    ensure_init();
    switch (mi) {
    case mi_globalLoggingLevel:
        if (val < d_globalLoggingLevel_none || val > d_globalLoggingLevel_information) {
            return MIB_S_INVALID_PARAMETER;
        }
        g_global_config.GC_LoggingLevel = val - 1u;
        return MIB_S_SUCCESS;
    case mi_globalMaxRecQueueSize:
        g_global_config.GC_MaxRecvQueueSize = val;
        return MIB_S_SUCCESS;
    case mi_globalMaxSendQueueSize:
        g_global_config.GC_MaxSendQueueSize = val;
        return MIB_S_SUCCESS;
    case mi_globalMinTriggeredUpdateInterval:
        g_global_config.GC_MinTriggeredUpdateInterval = val;
        return MIB_S_SUCCESS;
    case mi_globalPeerFilterMode:
        if (val < d_globalPeerFilterMode_disable || val > d_globalPeerFilterMode_exclude) {
            return MIB_S_INVALID_PARAMETER;
        }
        g_global_config.GC_PeerFilterMode = val - 1u;
        return MIB_S_SUCCESS;
    case mi_globalSystemRouteChanges:
    case mi_globalTotalResponseSends:
    case mi_globalPeerFilterCount:
        return MIB_S_ACCESS_DENIED;
    default:
        return MIB_S_ENTRY_NOT_FOUND;
    }
}

WASM_EXPORT uint32_t ripagnt_global_bump_stat(uint32_t mi, uint32_t delta) {
    ensure_init();
    switch (mi) {
    case mi_globalSystemRouteChanges:
        g_global_stats.GS_SystemRouteChanges += delta;
        return g_global_stats.GS_SystemRouteChanges;
    case mi_globalTotalResponseSends:
        g_global_stats.GS_TotalResponsesSent += delta;
        return g_global_stats.GS_TotalResponsesSent;
    default:
        g_last_status = MIB_S_INVALID_PARAMETER;
        return 0u;
    }
}

/* Global peer filter table (1.3.6.1.4.1.311.1.11.1.9.1) */

WASM_EXPORT uint32_t ripagnt_global_pf_add(uint32_t addr_nbo) {
    uint32_t i;
    ensure_init();
    for (i = 0u; i < g_global_config.GC_PeerFilterCount; i++) {
        if (inet_cmp_nbo(addr_nbo, g_global_peer_filters[i]) == 0) {
            return MIB_S_SUCCESS;
        }
    }
    if (g_global_config.GC_PeerFilterCount >= MAX_GLOBAL_PEER_FILTERS) {
        return MIB_S_NO_SPACE;
    }
    g_global_peer_filters[g_global_config.GC_PeerFilterCount++] = addr_nbo;
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t ripagnt_global_pf_del(uint32_t addr_nbo) {
    uint32_t i;
    uint32_t count;
    ensure_init();
    count = g_global_config.GC_PeerFilterCount;
    for (i = 0u; i < count; i++) {
        if (inet_cmp_nbo(addr_nbo, g_global_peer_filters[i]) == 0) {
            uint32_t j;
            for (j = i + 1u; j < count; j++) {
                g_global_peer_filters[j - 1u] = g_global_peer_filters[j];
            }
            g_global_peer_filters[count - 1u] = 0u;
            g_global_config.GC_PeerFilterCount = count - 1u;
            return MIB_S_SUCCESS;
        }
    }
    return MIB_S_ENTRY_NOT_FOUND;
}

WASM_EXPORT uint32_t ripagnt_global_pf_get(uint32_t action, uint32_t addr_nbo) {
    uint32_t i;
    uint32_t count;
    uint32_t found = 0u;
    uint32_t best = 0u;
    ensure_init();
    count = g_global_config.GC_PeerFilterCount;
    if (count == 0u) {
        g_last_status = MIB_S_NO_MORE_ENTRIES;
        return 0u;
    }
    if (action == MIB_ACTION_GETNEXT && addr_nbo == 0u) {
        action = MIB_ACTION_GETFIRST;
    }
    if (action == MIB_ACTION_GET) {
        for (i = 0u; i < count; i++) {
            if (inet_cmp_nbo(g_global_peer_filters[i], addr_nbo) == 0) {
                g_last_index = addr_nbo;
                g_last_status = MIB_S_SUCCESS;
                return addr_nbo;
            }
        }
        g_last_status = MIB_S_ENTRY_NOT_FOUND;
        return 0u;
    }
    if (action == MIB_ACTION_GETFIRST) {
        for (i = 0u; i < count; i++) {
            if (!found || inet_cmp_nbo(g_global_peer_filters[i], best) < 0) {
                best = g_global_peer_filters[i];
                found = 1u;
            }
        }
    } else if (action == MIB_ACTION_GETNEXT) {
        for (i = 0u; i < count; i++) {
            if (inet_cmp_nbo(g_global_peer_filters[i], addr_nbo) > 0) {
                if (!found || inet_cmp_nbo(g_global_peer_filters[i], best) < 0) {
                    best = g_global_peer_filters[i];
                    found = 1u;
                }
            }
        }
    } else {
        g_last_status = MIB_S_INVALID_PARAMETER;
        return 0u;
    }
    if (!found) {
        g_last_status = MIB_S_NO_MORE_ENTRIES;
        return 0u;
    }
    g_last_index = best;
    g_last_status = MIB_S_SUCCESS;
    return best;
}

/* ------------------------------------------------------------------ */
/* Interface table: stats, config, peers, filters, bindings           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ripagnt_if_add(uint32_t if_index, uint32_t state_flags) {
    uint32_t i;
    int32_t slot;
    ensure_init();
    if (if_index == 0u) {
        return MIB_S_INVALID_PARAMETER;
    }
    slot = find_if_slot(if_index);
    if (slot >= 0) {
        g_interfaces[slot].stats.IS_State = state_flags;
        g_interfaces[slot].config.IC_State = state_flags;
        return MIB_S_SUCCESS;
    }
    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (!g_interfaces[i].in_use) {
            RIP_IF_ENTRY *e = &g_interfaces[i];
            zero_bytes((uint8_t *)e, (uint32_t)sizeof(*e));
            e->in_use = 1u;
            e->if_index = if_index;
            e->stats.IS_State = state_flags;
            e->config.IC_State = state_flags;
            e->config.IC_Metric = 1u;
            e->config.IC_UpdateMode = IPRIP_UPDATE_PERIODIC;
            e->config.IC_AcceptMode = IPRIP_ACCEPT_RIP2;
            e->config.IC_AnnounceMode = IPRIP_ANNOUNCE_RIP2;
            e->config.IC_ProtocolFlags =
                IPRIP_FLAG_SPLIT_HORIZON |
                IPRIP_FLAG_POISON_REVERSE |
                IPRIP_FLAG_TRIGGERED_UPDATES;
            e->config.IC_RouteExpirationInterval = 180u;
            e->config.IC_RouteRemovalInterval = 120u;
            e->config.IC_FullUpdateInterval = 30u;
            e->config.IC_AuthenticationType = IPRIP_AUTHTYPE_NONE;
            e->config.IC_UnicastPeerMode = IPRIP_PEER_DISABLED;
            e->config.IC_AcceptFilterMode = IPRIP_FILTER_DISABLED;
            e->config.IC_AnnounceFilterMode = IPRIP_FILTER_DISABLED;
            return MIB_S_SUCCESS;
        }
    }
    return MIB_S_NO_SPACE;
}

WASM_EXPORT uint32_t ripagnt_if_del(uint32_t if_index) {
    int32_t slot;
    ensure_init();
    slot = find_if_slot(if_index);
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    zero_bytes((uint8_t *)&g_interfaces[slot], (uint32_t)sizeof(g_interfaces[slot]));
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t ripagnt_if_count(void) {
    uint32_t i;
    uint32_t n = 0u;
    ensure_init();
    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (g_interfaces[i].in_use) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT uint32_t ripagnt_if_lookup(uint32_t action, uint32_t if_index) {
    int32_t slot;
    ensure_init();
    slot = resolve_if_slot(action, if_index);
    if (slot < 0) {
        return 0u;
    }
    return g_interfaces[slot].if_index;
}

/* ifStatsEntry (1.3.6.1.4.1.311.1.11.2.1.1) */

WASM_EXPORT uint32_t ripagnt_if_stats_get(uint32_t action, uint32_t if_index, uint32_t field_mi) {
    int32_t slot;
    const IPRIP_IF_STATS *s;
    ensure_init();
    slot = resolve_if_slot(action, if_index);
    if (slot < 0) {
        return 0u;
    }
    s = &g_interfaces[slot].stats;
    switch (field_mi) {
    case mi_ifSEIndex:                      return g_interfaces[slot].if_index;
    case mi_ifSEState:                      return s->IS_State;
    case mi_ifSESendFailures:               return s->IS_SendFailures;
    case mi_ifSEReceiveFailures:            return s->IS_ReceiveFailures;
    case mi_ifSERequestSends:               return s->IS_RequestsSent;
    case mi_ifSERequestReceiveds:           return s->IS_RequestsReceived;
    case mi_ifSEResponseSends:              return s->IS_ResponsesSent;
    case mi_ifSEResponseReceiveds:          return s->IS_ResponsesReceived;
    case mi_ifSEBadResponsePacketReceiveds: return s->IS_BadResponsePacketsReceived;
    case mi_ifSEBadResponseEntriesReceiveds:return s->IS_BadResponseEntriesReceived;
    case mi_ifSETriggeredUpdateSends:       return s->IS_TriggeredUpdatesSent;
    default:
        g_last_status = MIB_S_ENTRY_NOT_FOUND;
        return 0u;
    }
}

WASM_EXPORT uint32_t ripagnt_if_stats_bump(uint32_t if_index, uint32_t field_mi, uint32_t delta) {
    int32_t slot;
    IPRIP_IF_STATS *s;
    ensure_init();
    slot = find_if_slot(if_index);
    if (slot < 0) {
        g_last_status = MIB_S_ENTRY_NOT_FOUND;
        return 0u;
    }
    g_last_status = MIB_S_SUCCESS;
    s = &g_interfaces[slot].stats;
    switch (field_mi) {
    case mi_ifSESendFailures:
        s->IS_SendFailures += delta;
        return s->IS_SendFailures;
    case mi_ifSEReceiveFailures:
        s->IS_ReceiveFailures += delta;
        return s->IS_ReceiveFailures;
    case mi_ifSERequestSends:
        s->IS_RequestsSent += delta;
        return s->IS_RequestsSent;
    case mi_ifSERequestReceiveds:
        s->IS_RequestsReceived += delta;
        return s->IS_RequestsReceived;
    case mi_ifSEResponseSends:
        s->IS_ResponsesSent += delta;
        return s->IS_ResponsesSent;
    case mi_ifSEResponseReceiveds:
        s->IS_ResponsesReceived += delta;
        return s->IS_ResponsesReceived;
    case mi_ifSEBadResponsePacketReceiveds:
        s->IS_BadResponsePacketsReceived += delta;
        return s->IS_BadResponsePacketsReceived;
    case mi_ifSEBadResponseEntriesReceiveds:
        s->IS_BadResponseEntriesReceived += delta;
        return s->IS_BadResponseEntriesReceived;
    case mi_ifSETriggeredUpdateSends:
        s->IS_TriggeredUpdatesSent += delta;
        return s->IS_TriggeredUpdatesSent;
    default:
        g_last_status = MIB_S_INVALID_PARAMETER;
        return 0u;
    }
}

/* ifConfigEntry (1.3.6.1.4.1.311.1.11.2.2.1) */

WASM_EXPORT uint32_t ripagnt_if_config_get(uint32_t action, uint32_t if_index, uint32_t field_mi) {
    int32_t slot;
    const IPRIP_IF_CONFIG *c;
    ensure_init();
    slot = resolve_if_slot(action, if_index);
    if (slot < 0) {
        return 0u;
    }
    c = &g_interfaces[slot].config;
    switch (field_mi) {
    case mi_ifCEIndex:                   return g_interfaces[slot].if_index;
    case mi_ifCEState:                   return c->IC_State;
    case mi_ifCEMetric:                  return c->IC_Metric;
    case mi_ifCEUpdateMode:              return c->IC_UpdateMode + 1u;
    case mi_ifCEAcceptMode:              return c->IC_AcceptMode + 1u;
    case mi_ifCEAnnounceMode:            return c->IC_AnnounceMode + 1u;
    case mi_ifCEProtocolFlags:           return c->IC_ProtocolFlags;
    case mi_ifCERouteExpirationInterval: return c->IC_RouteExpirationInterval;
    case mi_ifCERouteRemovalInterval:    return c->IC_RouteRemovalInterval;
    case mi_ifCEFullUpdateInterval:      return c->IC_FullUpdateInterval;
    case mi_ifCEAuthenticationType:      return c->IC_AuthenticationType;
    case mi_ifCEAuthenticationKey:
        /* RFC 1724 / get_ifConfigEntry: auth key is write-only on SNMP GET */
        return 0u;
    case mi_ifCERouteTag:                return c->IC_RouteTag;
    case mi_ifCEUnicastPeerMode:         return c->IC_UnicastPeerMode + 1u;
    case mi_ifCEAcceptFilterMode:        return c->IC_AcceptFilterMode + 1u;
    case mi_ifCEAnnounceFilterMode:      return c->IC_AnnounceFilterMode + 1u;
    case mi_ifCEUnicastPeerCount:        return c->IC_UnicastPeerCount;
    case mi_ifCEAcceptFilterCount:       return c->IC_AcceptFilterCount;
    case mi_ifCEAnnounceFilterCount:     return c->IC_AnnounceFilterCount;
    default:
        g_last_status = MIB_S_ENTRY_NOT_FOUND;
        return 0u;
    }
}

WASM_EXPORT uint32_t ripagnt_if_config_set(uint32_t if_index, uint32_t field_mi, uint32_t val) {
    int32_t slot;
    IPRIP_IF_CONFIG *c;
    ensure_init();
    slot = find_if_slot(if_index);
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    c = &g_interfaces[slot].config;
    switch (field_mi) {
    case mi_ifCEMetric:
        if (val > 16u) {
            return MIB_S_INVALID_PARAMETER;
        }
        c->IC_Metric = val;
        return MIB_S_SUCCESS;
    case mi_ifCEUpdateMode:
        if (val != d_ifCEUpdateMode_periodic && val != d_ifCEUpdateMode_demand) {
            return MIB_S_INVALID_PARAMETER;
        }
        c->IC_UpdateMode = val - 1u;
        return MIB_S_SUCCESS;
    case mi_ifCEAcceptMode:
        if (val < d_ifCEAcceptMode_disable || val > d_ifCEAcceptMode_rip2) {
            return MIB_S_INVALID_PARAMETER;
        }
        c->IC_AcceptMode = val - 1u;
        return MIB_S_SUCCESS;
    case mi_ifCEAnnounceMode:
        if (val < d_ifCEAnnounceMode_disable || val > d_ifCEAnnounceMode_rip2) {
            return MIB_S_INVALID_PARAMETER;
        }
        c->IC_AnnounceMode = val - 1u;
        return MIB_S_SUCCESS;
    case mi_ifCEProtocolFlags:
        if (val > MAX_PROTOCOL_FLAG_VALUE) {
            return MIB_S_INVALID_PARAMETER;
        }
        c->IC_ProtocolFlags = val;
        return MIB_S_SUCCESS;
    case mi_ifCERouteExpirationInterval:
        c->IC_RouteExpirationInterval = val;
        return MIB_S_SUCCESS;
    case mi_ifCERouteRemovalInterval:
        c->IC_RouteRemovalInterval = val;
        return MIB_S_SUCCESS;
    case mi_ifCEFullUpdateInterval:
        c->IC_FullUpdateInterval = val;
        return MIB_S_SUCCESS;
    case mi_ifCEAuthenticationType:
        if (val < d_ifCEAuthenticationType_noAuth || val > d_ifCEAuthenticationType_md5) {
            return MIB_S_INVALID_PARAMETER;
        }
        c->IC_AuthenticationType = val;
        return MIB_S_SUCCESS;
    case mi_ifCERouteTag:
        c->IC_RouteTag = val & 0xFFFFu;
        return MIB_S_SUCCESS;
    case mi_ifCEUnicastPeerMode:
        if (val < d_ifCEUnicastPeerMode_disable || val > d_ifCEUnicastPeerMode_peerOnly) {
            return MIB_S_INVALID_PARAMETER;
        }
        c->IC_UnicastPeerMode = val - 1u;
        return MIB_S_SUCCESS;
    case mi_ifCEAcceptFilterMode:
        if (val < d_ifCEAcceptFilterMode_disable || val > d_ifCEAcceptFilterMode_exclude) {
            return MIB_S_INVALID_PARAMETER;
        }
        c->IC_AcceptFilterMode = val - 1u;
        return MIB_S_SUCCESS;
    case mi_ifCEAnnounceFilterMode:
        if (val < d_ifCEAnnounceFilterMode_disable || val > d_ifCEAnnounceFilterMode_exclude) {
            return MIB_S_INVALID_PARAMETER;
        }
        c->IC_AnnounceFilterMode = val - 1u;
        return MIB_S_SUCCESS;
    case mi_ifCEIndex:
    case mi_ifCEState:
    case mi_ifCEUnicastPeerCount:
    case mi_ifCEAcceptFilterCount:
    case mi_ifCEAnnounceFilterCount:
        return MIB_S_ACCESS_DENIED;
    default:
        return MIB_S_ENTRY_NOT_FOUND;
    }
}

WASM_EXPORT uint32_t ripagnt_if_set_auth_key(uint32_t if_index, uint32_t key_ptr, uint32_t key_len) {
    int32_t slot;
    IPRIP_IF_CONFIG *c;
    ensure_init();
    slot = find_if_slot(if_index);
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    if (key_len > IPRIP_MAX_AUTHKEY_SIZE) {
        return MIB_S_INVALID_PARAMETER;
    }
    c = &g_interfaces[slot].config;
    zero_bytes(c->IC_AuthenticationKey, IPRIP_MAX_AUTHKEY_SIZE);
    if (key_len > 0u && key_ptr != 0u) {
        copy_bytes(c->IC_AuthenticationKey, (const uint8_t *)(uintptr_t)key_ptr, key_len);
    }
    c->IC_AuthenticationKeyLen = key_len;
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t ripagnt_if_add_unicast_peer(uint32_t if_index, uint32_t addr_nbo) {
    int32_t slot;
    RIP_IF_ENTRY *e;
    uint32_t i;
    ensure_init();
    slot = find_if_slot(if_index);
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    e = &g_interfaces[slot];
    for (i = 0u; i < e->config.IC_UnicastPeerCount; i++) {
        if (inet_cmp_nbo(e->unicast_peers[i], addr_nbo) == 0) {
            return MIB_S_SUCCESS;
        }
    }
    if (e->config.IC_UnicastPeerCount >= MAX_UNICAST_PEERS) {
        return MIB_S_NO_SPACE;
    }
    e->unicast_peers[e->config.IC_UnicastPeerCount++] = addr_nbo;
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t ripagnt_if_del_unicast_peer(uint32_t if_index, uint32_t addr_nbo) {
    int32_t slot;
    RIP_IF_ENTRY *e;
    uint32_t i;
    uint32_t count;
    ensure_init();
    slot = find_if_slot(if_index);
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    e = &g_interfaces[slot];
    count = e->config.IC_UnicastPeerCount;
    for (i = 0u; i < count; i++) {
        if (inet_cmp_nbo(e->unicast_peers[i], addr_nbo) == 0) {
            uint32_t j;
            for (j = i + 1u; j < count; j++) {
                e->unicast_peers[j - 1u] = e->unicast_peers[j];
            }
            e->unicast_peers[count - 1u] = 0u;
            e->config.IC_UnicastPeerCount = count - 1u;
            return MIB_S_SUCCESS;
        }
    }
    return MIB_S_ENTRY_NOT_FOUND;
}

WASM_EXPORT uint32_t ripagnt_if_get_unicast_peer(uint32_t if_index, uint32_t idx) {
    int32_t slot;
    ensure_init();
    slot = find_if_slot(if_index);
    if (slot < 0 || idx >= g_interfaces[slot].config.IC_UnicastPeerCount) {
        g_last_status = MIB_S_ENTRY_NOT_FOUND;
        return 0u;
    }
    g_last_status = MIB_S_SUCCESS;
    return g_interfaces[slot].unicast_peers[idx];
}

WASM_EXPORT uint32_t ripagnt_if_add_filter(uint32_t if_index, uint32_t filt_type, uint32_t lo_nbo, uint32_t hi_nbo) {
    int32_t slot;
    RIP_IF_ENTRY *e;
    IPRIP_ROUTE_FILTER *list;
    uint32_t *count_ptr;
    uint32_t i;
    ensure_init();
    if (inet_cmp_nbo(lo_nbo, hi_nbo) > 0) {
        return MIB_S_INVALID_PARAMETER;
    }
    slot = find_if_slot(if_index);
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    e = &g_interfaces[slot];
    if (filt_type == RIP_MIB_ACCEPT_FILTER) {
        list = e->accept_filters;
        count_ptr = &e->config.IC_AcceptFilterCount;
    } else if (filt_type == RIP_MIB_ANNOUNCE_FILTER) {
        list = e->announce_filters;
        count_ptr = &e->config.IC_AnnounceFilterCount;
    } else {
        return MIB_S_INVALID_PARAMETER;
    }
    for (i = 0u; i < *count_ptr; i++) {
        if (inet_cmp_nbo(list[i].RF_LoAddress, lo_nbo) == 0 &&
            inet_cmp_nbo(list[i].RF_HiAddress, hi_nbo) == 0) {
            return MIB_S_SUCCESS;
        }
    }
    if (*count_ptr >= MAX_ROUTE_FILTERS) {
        return MIB_S_NO_SPACE;
    }
    list[*count_ptr].RF_LoAddress = lo_nbo;
    list[*count_ptr].RF_HiAddress = hi_nbo;
    (*count_ptr)++;
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t ripagnt_if_del_filter(uint32_t if_index, uint32_t filt_type, uint32_t lo_nbo, uint32_t hi_nbo) {
    int32_t slot;
    RIP_IF_ENTRY *e;
    IPRIP_ROUTE_FILTER *list;
    uint32_t *count_ptr;
    uint32_t i;
    uint32_t count;
    ensure_init();
    slot = find_if_slot(if_index);
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    e = &g_interfaces[slot];
    if (filt_type == RIP_MIB_ACCEPT_FILTER) {
        list = e->accept_filters;
        count_ptr = &e->config.IC_AcceptFilterCount;
    } else if (filt_type == RIP_MIB_ANNOUNCE_FILTER) {
        list = e->announce_filters;
        count_ptr = &e->config.IC_AnnounceFilterCount;
    } else {
        return MIB_S_INVALID_PARAMETER;
    }
    count = *count_ptr;
    for (i = 0u; i < count; i++) {
        if (inet_cmp_nbo(list[i].RF_LoAddress, lo_nbo) == 0 &&
            inet_cmp_nbo(list[i].RF_HiAddress, hi_nbo) == 0) {
            uint32_t j;
            for (j = i + 1u; j < count; j++) {
                list[j - 1u].RF_LoAddress = list[j].RF_LoAddress;
                list[j - 1u].RF_HiAddress = list[j].RF_HiAddress;
            }
            list[count - 1u].RF_LoAddress = 0u;
            list[count - 1u].RF_HiAddress = 0u;
            *count_ptr = count - 1u;
            return MIB_S_SUCCESS;
        }
    }
    return MIB_S_ENTRY_NOT_FOUND;
}

WASM_EXPORT uint32_t ripagnt_if_add_binding(uint32_t if_index, uint32_t addr_nbo, uint32_t mask_nbo) {
    int32_t slot;
    RIP_IF_ENTRY *e;
    uint32_t i;
    ensure_init();
    slot = find_if_slot(if_index);
    if (slot < 0) {
        return MIB_S_ENTRY_NOT_FOUND;
    }
    e = &g_interfaces[slot];
    for (i = 0u; i < e->binding_count; i++) {
        if (inet_cmp_nbo(e->bindings[i].IA_Address, addr_nbo) == 0 &&
            inet_cmp_nbo(e->bindings[i].IA_Netmask, mask_nbo) == 0) {
            return MIB_S_SUCCESS;
        }
    }
    if (e->binding_count >= MAX_IF_BINDINGS) {
        return MIB_S_NO_SPACE;
    }
    e->bindings[e->binding_count].IA_Address = addr_nbo;
    e->bindings[e->binding_count].IA_Netmask = mask_nbo;
    e->binding_count++;
    return MIB_S_SUCCESS;
}

WASM_EXPORT uint32_t ripagnt_if_binding_count(uint32_t if_index) {
    int32_t slot;
    ensure_init();
    slot = find_if_slot(if_index);
    if (slot < 0) {
        return 0u;
    }
    return g_interfaces[slot].binding_count;
}

WASM_EXPORT uint32_t ripagnt_if_get_binding_addr(uint32_t if_index, uint32_t idx) {
    int32_t slot;
    ensure_init();
    slot = find_if_slot(if_index);
    if (slot < 0 || idx >= g_interfaces[slot].binding_count) {
        return 0u;
    }
    return g_interfaces[slot].bindings[idx].IA_Address;
}

WASM_EXPORT uint32_t ripagnt_if_get_binding_mask(uint32_t if_index, uint32_t idx) {
    int32_t slot;
    ensure_init();
    slot = find_if_slot(if_index);
    if (slot < 0 || idx >= g_interfaces[slot].binding_count) {
        return 0u;
    }
    return g_interfaces[slot].bindings[idx].IA_Netmask;
}

/* ------------------------------------------------------------------ */
/* Peer stats table (1.3.6.1.4.1.311.1.11.3.1.1)                      */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ripagnt_peer_upsert(
    uint32_t addr_nbo,
    uint32_t route_tag,
    uint32_t tick_count,
    uint32_t version
) {
    uint32_t i;
    int32_t slot;
    ensure_init();
    if (addr_nbo == 0u || version > 255u) {
        return MIB_S_INVALID_PARAMETER;
    }
    slot = find_peer_slot(addr_nbo);
    if (slot >= 0) {
        g_peers[slot].stats.PS_LastPeerRouteTag = route_tag & 0xFFFFu;
        g_peers[slot].stats.PS_LastPeerUpdateTickCount = tick_count;
        g_peers[slot].stats.PS_LastPeerUpdateVersion = version;
        return MIB_S_SUCCESS;
    }
    for (i = 0u; i < MAX_PEER_STATS; i++) {
        if (!g_peers[i].in_use) {
            zero_bytes((uint8_t *)&g_peers[i], (uint32_t)sizeof(g_peers[i]));
            g_peers[i].in_use = 1u;
            g_peers[i].peer_addr = addr_nbo;
            g_peers[i].stats.PS_LastPeerRouteTag = route_tag & 0xFFFFu;
            g_peers[i].stats.PS_LastPeerUpdateTickCount = tick_count;
            g_peers[i].stats.PS_LastPeerUpdateVersion = version;
            return MIB_S_SUCCESS;
        }
    }
    return MIB_S_NO_SPACE;
}

WASM_EXPORT uint32_t ripagnt_peer_bump_bad(uint32_t addr_nbo, uint32_t is_entry, uint32_t delta) {
    int32_t slot;
    ensure_init();
    slot = find_peer_slot(addr_nbo);
    if (slot < 0) {
        g_last_status = MIB_S_ENTRY_NOT_FOUND;
        return 0u;
    }
    g_last_status = MIB_S_SUCCESS;
    if (is_entry) {
        g_peers[slot].stats.PS_BadResponseEntriesFromPeer += delta;
        return g_peers[slot].stats.PS_BadResponseEntriesFromPeer;
    }
    g_peers[slot].stats.PS_BadResponsePacketsFromPeer += delta;
    return g_peers[slot].stats.PS_BadResponsePacketsFromPeer;
}

WASM_EXPORT uint32_t ripagnt_peer_count(void) {
    uint32_t i;
    uint32_t n = 0u;
    ensure_init();
    for (i = 0u; i < MAX_PEER_STATS; i++) {
        if (g_peers[i].in_use) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT uint32_t ripagnt_peer_get_field(uint32_t action, uint32_t addr_nbo, uint32_t field_mi) {
    int32_t slot;
    const IPRIP_PEER_STATS *p;
    ensure_init();
    slot = resolve_peer_slot(action, addr_nbo);
    if (slot < 0) {
        return 0u;
    }
    p = &g_peers[slot].stats;
    switch (field_mi) {
    case mi_ifPSAddress:                return g_peers[slot].peer_addr;
    case mi_ifPSLastPeerRouteTag:       return p->PS_LastPeerRouteTag;
    case mi_ifPSLastPeerUpdateTickCount:return p->PS_LastPeerUpdateTickCount;
    case mi_ifPSLastPeerUpdateVersion:  return p->PS_LastPeerUpdateVersion;
    case mi_ifPSPeerBadResponsePackets: return p->PS_BadResponsePacketsFromPeer;
    case mi_ifPSPeerBadResponseEntries: return p->PS_BadResponseEntriesFromPeer;
    default:
        g_last_status = MIB_S_ENTRY_NOT_FOUND;
        return 0u;
    }
}
