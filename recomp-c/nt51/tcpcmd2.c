/*
 * NT 5.1 (Windows XP) TCP/IP commands shared utility library (common2)
 * ported to standalone freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/commands/common2/:
 *   - common2.h:
 *       MAX_ID_LENGTH, TYPE_IF..TYPE_ICMP6 / TYPE_MAX, table entry structs
 *   - util.c:
 *       InetEqual
 *   - snmpinfo.c:
 *       MAX_RETRY_COUNT, ID_IF_*, ID_IP_*, ID_IPADDR_*, ID_ROUTE_*,
 *       ID_ARP_*, ID_ICMP_*, ID_TCP_*, ID_TCPCONN_*, ID_TCPNEWCONN_*,
 *       ID_UDP_*, ID_UDPCONN_*, ID_UDPLISTENER_*, OIDdef table definitions
 *       (PreambleDef, IfInfoDef, IPInfoDef, IPAddrInfoDef, RouteInfoDef,
 *       ARPInfoDef, ICMPInfoDef, TCPConnDef, UDPConnDef, TCP6ConnDef,
 *       UDP6ListenerDef), MapSnmpErrorToNt, ReadTable OID build/match/skip
 *       logic, SaveData_IF/IP/IPAddr/ROUTE/ARP/ICMP/TCP/TCPCONN/TCP6CONN/
 *       UDP/UDPCONN/UDP6LISTENER.
 *
 * Zero imports, no stubs, no fake UI, plain ASCII only.
 * All large buffers are static to respect the 64 KiB wasm stack.
 * Byte loops are used instead of memcpy/memset to avoid compiler intrinsics.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Common constants from common2.h and snmpinfo.c ---- */

#define TRUE  1u
#define FALSE 0u

#define NO_ERROR                0u
#define ERROR_INVALID_ACCESS    5u
#define ERROR_INVALID_PARAMETER 87u

#define SNMP_ERRORSTATUS_NOERROR    0u
#define SNMP_ERRORSTATUS_TOOBIG     1u
#define SNMP_ERRORSTATUS_NOSUCHNAME 2u
#define SNMP_ERRORSTATUS_BADVALUE   3u
#define SNMP_ERRORSTATUS_READONLY   4u
#define SNMP_ERRORSTATUS_GENERR     5u

#define MAX_ID_LENGTH   50u
#define MAX_RETRY_COUNT 10u
#define MAX_IFDESCR_LEN 256u
#define MAX_PHYSADDR_LEN 8u

/* Table types from common2.h */
#define TYPE_IF           0u
#define TYPE_IP           1u
#define TYPE_IPADDR       2u
#define TYPE_ROUTE        3u
#define TYPE_ARP          4u
#define TYPE_ICMP         5u
#define TYPE_TCP          6u
#define TYPE_TCPCONN      7u
#define TYPE_UDP          8u
#define TYPE_UDPCONN      9u
#define TYPE_IP6          10u
#define TYPE_TCP6         11u
#define TYPE_TCP6CONN     12u
#define TYPE_UDP6         13u
#define TYPE_UDP6LISTENER 14u
#define TYPE_ICMP6        15u
#define TYPE_MAX          TYPE_ICMP6

/* Interface ID values from snmpinfo.c */
#define ID_IF_INDEX          1u
#define ID_IF_DESC           2u
#define ID_IF_TYPE           3u
#define ID_IF_MTU            4u
#define ID_IF_SPEED          5u
#define ID_IF_PHYSADDR       6u
#define ID_IF_ADMINSTATUS    7u
#define ID_IF_OPERSTATUS     8u
#define ID_IF_LASTCHANGE     9u
#define ID_IF_INOCTETS       10u
#define ID_IF_INUCASTPKTS    11u
#define ID_IF_INNUCASTPKTS   12u
#define ID_IF_INDISCARDS     13u
#define ID_IF_INERRORS       14u
#define ID_IF_INUKNOWNPROTOS 15u
#define ID_IF_OUTOCTETS      16u
#define ID_IF_OUTUCASTPKTS   17u
#define ID_IF_OUTNUCASTPKTS  18u
#define ID_IF_OUTDISCARDS    19u
#define ID_IF_OUTERRORS      20u
#define ID_IF_OUTQLEN        21u

/* IP ID values from snmpinfo.c */
#define ID_IP_FORWARDING      1u
#define ID_IP_DEFAULTTTL      2u
#define ID_IP_INRECEIVES      3u
#define ID_IP_INHDRERRORS     4u
#define ID_IP_INADDRERRORS    5u
#define ID_IP_FORWDATAGRAMS   6u
#define ID_IP_INUNKNOWNPROTOS 7u
#define ID_IP_INDISCARDS      8u
#define ID_IP_INDELIVERS      9u
#define ID_IP_OUTREQUESTS     10u
#define ID_IP_OUTDISCARDS     11u
#define ID_IP_OUTNOROUTES     12u
#define ID_IP_REASMTIMEOUTS   13u
#define ID_IP_REASMREQDS      14u
#define ID_IP_REASMOKS        15u
#define ID_IP_REASMFAILS      16u
#define ID_IP_FRAGOKS         17u
#define ID_IP_FRAGFAILS       18u
#define ID_IP_FRAGCREATES     19u
#define ID_IP_ADDRTABLE       20u
#define ID_IP_ROUTETABLE      21u
#define ID_IP_ARPTABLE        22u
#define ID_IP_ROUTINGDISCARDS 23u

/* IPAddr ID values from snmpinfo.c */
#define ID_IPADDR_ADDR      1u
#define ID_IPADDR_INDEX     2u
#define ID_IPADDR_MASK      3u
#define ID_IPADDR_BCASTADDR 4u
#define ID_IPADDR_REASMSIZE 5u

/* Route ID values from snmpinfo.c */
#define ID_ROUTE_DEST    1u
#define ID_ROUTE_IFINDEX 2u
#define ID_ROUTE_METRIC1 3u
#define ID_ROUTE_METRIC2 4u
#define ID_ROUTE_METRIC3 5u
#define ID_ROUTE_METRIC4 6u
#define ID_ROUTE_NEXTHOP 7u
#define ID_ROUTE_TYPE    8u
#define ID_ROUTE_PROTO   9u
#define ID_ROUTE_AGE     10u
#define ID_ROUTE_MASK    11u
#define ID_ROUTE_METRIC5 12u

/* ARP ID values from snmpinfo.c */
#define ID_ARP_IFINDEX  1u
#define ID_ARP_PHYSADDR 2u
#define ID_ARP_NETADDR  3u
#define ID_ARP_TYPE     4u

/* ICMP ID values from snmpinfo.c */
#define ID_ICMP_INMSGS           1u
#define ID_ICMP_INERRORS         2u
#define ID_ICMP_INDESTUNREACHES  3u
#define ID_ICMP_INTIMEEXCDS      4u
#define ID_ICMP_INPARMPROBS      5u
#define ID_ICMP_INSRCQUENCHS     6u
#define ID_ICMP_INREDIRECTS      7u
#define ID_ICMP_INECHOS          8u
#define ID_ICMP_INECHOREPS       9u
#define ID_ICMP_INTIMESTAMPS     10u
#define ID_ICMP_INTIMESTAMPREPS  11u
#define ID_ICMP_INADDRMASKS      12u
#define ID_ICMP_INADDRMASKREPS   13u
#define ID_ICMP_OUTMSGS          14u
#define ID_ICMP_OUTERRORS        15u
#define ID_ICMP_OUTDESTUNREACHES 16u
#define ID_ICMP_OUTTIMEEXCDS     17u
#define ID_ICMP_OUTPARMPROBS     18u
#define ID_ICMP_OUTSRCQUENCHS    19u
#define ID_ICMP_OUTREDIRECTS     20u
#define ID_ICMP_OUTECHOS         21u
#define ID_ICMP_OUTECHOREPS      22u
#define ID_ICMP_OUTTIMESTAMPS    23u
#define ID_ICMP_OUTTIMESTAMPREPS 24u
#define ID_ICMP_OUTADDRMASKS     25u
#define ID_ICMP_OUTADDRMASKREPS  26u

/* TCP ID values from snmpinfo.c */
#define ID_TCP_RTOALGORITHM 1u
#define ID_TCP_RTOMIN       2u
#define ID_TCP_RTOMAX       3u
#define ID_TCP_MAXCONN      4u
#define ID_TCP_ACTIVEOPENS  5u
#define ID_TCP_PASSIVEOPENS 6u
#define ID_TCP_ATTEMPTFAILS 7u
#define ID_TCP_ESTABRESETS  8u
#define ID_TCP_CURRESTABS   9u
#define ID_TCP_INSEGS       10u
#define ID_TCP_OUTSEGS      11u
#define ID_TCP_RETRANSSEGS  12u
#define ID_TCP_CONNTABLE    13u
#define ID_TCP_INERRS       14u
#define ID_TCP_OUTRSTS      15u

/* TCP CONN ID values from snmpinfo.c */
#define ID_TCPCONN_STATE      1u
#define ID_TCPCONN_LOCALADDR  2u
#define ID_TCPCONN_LOCALPORT  3u
#define ID_TCPCONN_REMOTEADDR 4u
#define ID_TCPCONN_REMOTEPORT 5u

/* TCP New CONN ID values (IPv4 and IPv6) from snmpinfo.c */
#define ID_TCPNEWCONN_LOCALADDRTYPE  1u
#define ID_TCPNEWCONN_LOCALADDR      2u
#define ID_TCPNEWCONN_LOCALPORT      3u
#define ID_TCPNEWCONN_REMOTEADDRTYPE 4u
#define ID_TCPNEWCONN_REMOTEADDR     5u
#define ID_TCPNEWCONN_REMOTEPORT     6u
#define ID_TCPNEWCONN_STATE          7u

/* UDP ID values from snmpinfo.c */
#define ID_UDP_INDATAGRAMS  1u
#define ID_UDP_NOPORTS      2u
#define ID_UDP_INERRORS     3u
#define ID_UDP_OUTDATAGRAMS 4u
#define ID_UDP_CONNTABLE    5u

/* UDP CONN ID values from snmpinfo.c */
#define ID_UDPCONN_LOCALADDR 1u
#define ID_UDPCONN_LOCALPORT 2u

/* UDP LISTENER ID values (IPv4 and IPv6) from snmpinfo.c */
#define ID_UDPLISTENER_LOCALADDRTYPE 1u
#define ID_UDPLISTENER_LOCALADDR     2u
#define ID_UDPLISTENER_LOCALPORT     3u

/* ---- Data structures matching common2.h / snmpinfo.c ---- */

typedef struct {
    uint32_t Length;
    uint32_t Val[MAX_ID_LENGTH];
    uint32_t EntElemOffset;
    uint32_t BackOffset;
} OIDdef;

typedef struct {
    uint32_t if_index;
    uint32_t if_type;
    uint32_t if_mtu;
    uint32_t if_speed;
    uint32_t if_physaddrlen;
    uint8_t  if_physaddr[MAX_PHYSADDR_LEN];
    uint32_t if_adminstatus;
    uint32_t if_operstatus;
    uint32_t if_lastchange;
    uint32_t if_inoctets;
    uint32_t if_inucastpkts;
    uint32_t if_innucastpkts;
    uint32_t if_indiscards;
    uint32_t if_inerrors;
    uint32_t if_inunknownprotos;
    uint32_t if_outoctets;
    uint32_t if_outucastpkts;
    uint32_t if_outnucastpkts;
    uint32_t if_outdiscards;
    uint32_t if_outerrors;
    uint32_t if_outqlen;
    uint32_t if_descrlen;
    uint8_t  if_descr[MAX_IFDESCR_LEN];
} TCPCMD_IFEntry;

typedef struct {
    uint32_t ipsi_forwarding;
    uint32_t ipsi_defaultttl;
    uint32_t ipsi_inreceives;
    uint32_t ipsi_inhdrerrors;
    uint32_t ipsi_inaddrerrors;
    uint32_t ipsi_forwdatagrams;
    uint32_t ipsi_inunknownprotos;
    uint32_t ipsi_indiscards;
    uint32_t ipsi_indelivers;
    uint32_t ipsi_outrequests;
    uint32_t ipsi_outdiscards;
    uint32_t ipsi_outnoroutes;
    uint32_t ipsi_reasmtimeout;
    uint32_t ipsi_reasmreqds;
    uint32_t ipsi_reasmoks;
    uint32_t ipsi_reasmfails;
    uint32_t ipsi_fragoks;
    uint32_t ipsi_fragfails;
    uint32_t ipsi_fragcreates;
} TCPCMD_IPSNMPInfo;

typedef struct {
    uint32_t iae_addr;
    uint32_t iae_index;
    uint32_t iae_mask;
    uint32_t iae_bcastaddr;
    uint32_t iae_reasmsize;
} TCPCMD_IPAddrEntry;

typedef struct {
    uint32_t ire_dest;
    uint32_t ire_index;
    uint32_t ire_metric1;
    uint32_t ire_metric2;
    uint32_t ire_metric3;
    uint32_t ire_metric4;
    uint32_t ire_nexthop;
    uint32_t ire_type;
    uint32_t ire_proto;
    uint32_t ire_age;
    uint32_t ire_mask;
    uint32_t ire_metric5;
} TCPCMD_IPRouteEntry;

typedef struct {
    uint32_t inme_index;
    uint32_t inme_physaddrlen;
    uint8_t  inme_physaddr[MAX_PHYSADDR_LEN];
    uint32_t inme_addr;
    uint32_t inme_type;
} TCPCMD_IPNetToMediaEntry;

typedef struct {
    uint32_t icmps_msgs;
    uint32_t icmps_errors;
    uint32_t icmps_destunreachs;
    uint32_t icmps_timeexcds;
    uint32_t icmps_parmprobs;
    uint32_t icmps_srcquenchs;
    uint32_t icmps_redirects;
    uint32_t icmps_echos;
    uint32_t icmps_echoreps;
    uint32_t icmps_timestamps;
    uint32_t icmps_timestampreps;
    uint32_t icmps_addrmasks;
    uint32_t icmps_addrmaskreps;
} TCPCMD_ICMPStats;

typedef struct {
    TCPCMD_ICMPStats InInfo;
    TCPCMD_ICMPStats OutInfo;
} TCPCMD_IcmpEntry;

typedef struct {
    uint32_t ts_rtoalgorithm;
    uint32_t ts_rtomin;
    uint32_t ts_rtomax;
    uint32_t ts_maxconn;
    uint32_t ts_activeopens;
    uint32_t ts_passiveopens;
    uint32_t ts_attemptfails;
    uint32_t ts_estabresets;
    uint32_t ts_currestab;
    uint32_t ts_insegs;
    uint32_t ts_outsegs;
    uint32_t ts_retranssegs;
    uint32_t ts_inerrs;
    uint32_t ts_outrsts;
} TCPCMD_TCPStats;

typedef struct {
    uint32_t tct_state;
    uint32_t tct_localaddr;
    uint32_t tct_localport;
    uint32_t tct_remoteaddr;
    uint32_t tct_remoteport;
} TCPCMD_TCPConnTableEntry;

typedef struct {
    uint8_t  tct_localaddr[16];
    uint32_t tct_localscopeid;
    uint32_t tct_localport;
    uint8_t  tct_remoteaddr[16];
    uint32_t tct_remotescopeid;
    uint32_t tct_remoteport;
    uint32_t tct_state;
} TCPCMD_TCP6ConnTableEntry;

typedef struct {
    uint32_t us_indatagrams;
    uint32_t us_noports;
    uint32_t us_inerrors;
    uint32_t us_outdatagrams;
} TCPCMD_UDPStats;

typedef struct {
    uint32_t ue_localaddr;
    uint32_t ue_localport;
} TCPCMD_UDPEntry;

typedef struct {
    uint8_t  ule_localaddr[16];
    uint32_t ule_localscopeid;
    uint32_t ule_localport;
} TCPCMD_UDP6ListenerEntry;

/* ---- Exact OID definitions from snmpinfo.c ---- */

static const OIDdef g_PreambleDef     = { 6u, { 1u, 3u, 6u, 1u, 2u, 1u }, 0u, 0u };
static const OIDdef g_IfInfoDef       = { 4u, { 2u, 2u, 1u, 1u },         9u, 2u };
static const OIDdef g_IPInfoDef       = { 2u, { 4u, 1u },                 7u, 1u };
static const OIDdef g_IPAddrInfoDef   = { 4u, { 4u, 20u, 1u, 1u },        9u, 2u };
static const OIDdef g_RouteInfoDef    = { 4u, { 4u, 21u, 1u, 1u },        9u, 2u };
static const OIDdef g_ARPInfoDef      = { 4u, { 4u, 22u, 1u, 1u },        9u, 2u };
static const OIDdef g_ICMPInfoDef     = { 2u, { 5u, 1u },                 7u, 1u };
static const OIDdef g_TCPConnDef      = { 4u, { 6u, 13u, 1u, 1u },        9u, 2u };
static const OIDdef g_UDPConnDef      = { 4u, { 7u, 5u, 1u, 1u },         9u, 2u };
static const OIDdef g_TCP6ConnDef     = { 4u, { 6u, 19u, 1u, 1u },        9u, 2u };
static const OIDdef g_UDP6ListenerDef = { 4u, { 7u, 7u, 1u, 1u },         9u, 2u };

/* ---- Static state (zero heap, fits well inside wasm linear memory) ---- */

#define SCRATCH_SIZE 4096u

static uint8_t                   g_scratch[SCRATCH_SIZE];
static TCPCMD_IFEntry            g_if_entry;
static TCPCMD_IPSNMPInfo         g_ip_entry;
static TCPCMD_IPAddrEntry        g_ipaddr_entry;
static TCPCMD_IPRouteEntry       g_route_entry;
static TCPCMD_IPNetToMediaEntry  g_arp_entry;
static TCPCMD_IcmpEntry          g_icmp_entry;
static TCPCMD_TCPStats           g_tcp_entry;
static TCPCMD_TCPConnTableEntry  g_tcpconn_entry;
static TCPCMD_TCP6ConnTableEntry g_tcp6conn_entry;
static TCPCMD_UDPStats           g_udp_entry;
static TCPCMD_UDPEntry           g_udpconn_entry;
static TCPCMD_UDP6ListenerEntry  g_udp6listener_entry;

/* Runtime counters: 0=saved_fields, 1=skipped_oids, 2=oid_builds, 3=error_maps */
static uint32_t g_stats[4];

/* ---- Internal helpers ---- */

static void zero_bytes(void *ptr, uint32_t len) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static uint32_t read_be32_from_bytes(const uint8_t *b) {
    return ((uint32_t)b[0] << 24) |
           ((uint32_t)b[1] << 16) |
           ((uint32_t)b[2] << 8)  |
           ((uint32_t)b[3]);
}

static void store_ipv4_octets(uint32_t *dst, const uint8_t *src, uint32_t src_len) {
    uint8_t *p = (uint8_t *)dst;
    if (src == (const uint8_t *)0 || src_len < 4u) {
        return;
    }
    p[0] = src[0];
    p[1] = src[1];
    p[2] = src[2];
    p[3] = src[3];
}

static const OIDdef *lookup_oid_def(uint32_t table_type) {
    switch (table_type) {
    case TYPE_IF:           return &g_IfInfoDef;
    case TYPE_IP:           return &g_IPInfoDef;
    case TYPE_IPADDR:       return &g_IPAddrInfoDef;
    case TYPE_ROUTE:        return &g_RouteInfoDef;
    case TYPE_ARP:          return &g_ARPInfoDef;
    case TYPE_ICMP:         return &g_ICMPInfoDef;
    case TYPE_TCPCONN:      return &g_TCPConnDef;
    case TYPE_TCP6CONN:     return &g_TCP6ConnDef;
    case TYPE_UDPCONN:      return &g_UDPConnDef;
    case TYPE_UDP6LISTENER: return &g_UDP6ListenerDef;
    default:                return (const OIDdef *)0;
    }
}

static uint32_t append_u32_dec(uint32_t val, uint8_t *out, uint32_t pos, uint32_t cap) {
    uint8_t digits[10];
    uint32_t n = 0u;
    uint32_t i;

    if (pos >= cap) {
        return pos;
    }
    if (val == 0u) {
        out[pos++] = (uint8_t)'0';
        return pos;
    }
    while (val > 0u && n < 10u) {
        digits[n++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }
    for (i = 0u; i < n && pos < cap; i++) {
        out[pos++] = digits[n - 1u - i];
    }
    return pos;
}

static uint32_t append_hex_byte(uint32_t val, uint8_t *out, uint32_t pos, uint32_t cap) {
    static const uint8_t hex[] = "0123456789abcdef";
    if (pos + 2u > cap) {
        return pos;
    }
    out[pos++] = hex[(val >> 4) & 0x0Fu];
    out[pos++] = hex[val & 0x0Fu];
    return pos;
}

/* ---- Exported API ---- */

WASM_EXPORT void tcpcmd2_reset(void) {
    zero_bytes(g_scratch, sizeof(g_scratch));
    zero_bytes(&g_if_entry, sizeof(g_if_entry));
    zero_bytes(&g_ip_entry, sizeof(g_ip_entry));
    zero_bytes(&g_ipaddr_entry, sizeof(g_ipaddr_entry));
    zero_bytes(&g_route_entry, sizeof(g_route_entry));
    zero_bytes(&g_arp_entry, sizeof(g_arp_entry));
    zero_bytes(&g_icmp_entry, sizeof(g_icmp_entry));
    zero_bytes(&g_tcp_entry, sizeof(g_tcp_entry));
    zero_bytes(&g_tcpconn_entry, sizeof(g_tcpconn_entry));
    zero_bytes(&g_tcp6conn_entry, sizeof(g_tcp6conn_entry));
    zero_bytes(&g_udp_entry, sizeof(g_udp_entry));
    zero_bytes(&g_udpconn_entry, sizeof(g_udpconn_entry));
    zero_bytes(&g_udp6listener_entry, sizeof(g_udp6listener_entry));
    zero_bytes(g_stats, sizeof(g_stats));
}

WASM_EXPORT uint32_t tcpcmd2_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t tcpcmd2_get_scratch_size(void) {
    return SCRATCH_SIZE;
}

/* From util.c: InetEqual */
WASM_EXPORT uint32_t tcpcmd2_inet_equal(const uint8_t *inet1, const uint8_t *inet2) {
    if (inet1 == (const uint8_t *)0 || inet2 == (const uint8_t *)0) {
        return FALSE;
    }
    if ((inet1[0] == inet2[0]) && (inet1[1] == inet2[1]) &&
        (inet1[2] == inet2[2]) && (inet1[3] == inet2[3])) {
        return TRUE;
    }
    return FALSE;
}

/* From snmpinfo.c: MapSnmpErrorToNt */
WASM_EXPORT uint32_t tcpcmd2_map_snmp_error_to_nt(uint32_t err_code) {
    g_stats[3]++;
    switch (err_code) {
    case SNMP_ERRORSTATUS_NOERROR:
        return NO_ERROR;
    case SNMP_ERRORSTATUS_TOOBIG:
    case SNMP_ERRORSTATUS_NOSUCHNAME:
    case SNMP_ERRORSTATUS_BADVALUE:
    case SNMP_ERRORSTATUS_GENERR:
        return ERROR_INVALID_PARAMETER;
    case SNMP_ERRORSTATUS_READONLY:
        return ERROR_INVALID_ACCESS;
    default:
        return ERROR_INVALID_PARAMETER;
    }
}

/* Mirrors ReadTable direct-stack dispatch in snmpinfo.c */
WASM_EXPORT uint32_t tcpcmd2_is_stack_direct_type(uint32_t table_type) {
    switch (table_type) {
    case TYPE_IP6:
    case TYPE_ICMP6:
    case TYPE_TCP:
    case TYPE_TCP6:
    case TYPE_UDP:
    case TYPE_UDP6:
        return TRUE;
    default:
        return FALSE;
    }
}

/* Mirrors GetTable entry size selection in snmpinfo.c */
WASM_EXPORT uint32_t tcpcmd2_table_entry_size(uint32_t table_type) {
    switch (table_type) {
    case TYPE_IF:           return (uint32_t)sizeof(TCPCMD_IFEntry);
    case TYPE_IP:
    case TYPE_IP6:          return (uint32_t)sizeof(TCPCMD_IPSNMPInfo);
    case TYPE_IPADDR:       return (uint32_t)sizeof(TCPCMD_IPAddrEntry);
    case TYPE_ROUTE:        return (uint32_t)sizeof(TCPCMD_IPRouteEntry);
    case TYPE_ARP:          return (uint32_t)sizeof(TCPCMD_IPNetToMediaEntry);
    case TYPE_ICMP:         return (uint32_t)sizeof(TCPCMD_IcmpEntry);
    case TYPE_ICMP6:        return (uint32_t)sizeof(TCPCMD_IcmpEntry);
    case TYPE_TCP:
    case TYPE_TCP6:         return (uint32_t)sizeof(TCPCMD_TCPStats);
    case TYPE_TCPCONN:      return (uint32_t)sizeof(TCPCMD_TCPConnTableEntry);
    case TYPE_TCP6CONN:     return (uint32_t)sizeof(TCPCMD_TCP6ConnTableEntry);
    case TYPE_UDP:
    case TYPE_UDP6:         return (uint32_t)sizeof(TCPCMD_UDPStats);
    case TYPE_UDPCONN:      return (uint32_t)sizeof(TCPCMD_UDPEntry);
    case TYPE_UDP6LISTENER: return (uint32_t)sizeof(TCPCMD_UDP6ListenerEntry);
    default:                return 0u;
    }
}

/* Builds PreambleDef + table-specific OIDdef from snmpinfo.c:ReadTable.
 * Returns total OID length (0 if unsupported or out_ids_cap too small). */
WASM_EXPORT uint32_t tcpcmd2_build_table_oid(
    uint32_t table_type,
    uint32_t *out_ids,
    uint32_t out_ids_cap,
    uint32_t *out_ent_offset,
    uint32_t *out_back_offset
) {
    const OIDdef *p_oid = lookup_oid_def(table_type);
    uint32_t total;
    uint32_t i;

    if (p_oid == (const OIDdef *)0 || out_ids == (uint32_t *)0) {
        return 0u;
    }
    total = g_PreambleDef.Length + p_oid->Length;
    if (total > out_ids_cap || total > MAX_ID_LENGTH) {
        return 0u;
    }
    for (i = 0u; i < g_PreambleDef.Length; i++) {
        out_ids[i] = g_PreambleDef.Val[i];
    }
    for (i = 0u; i < p_oid->Length; i++) {
        out_ids[g_PreambleDef.Length + i] = p_oid->Val[i];
    }
    if (out_ent_offset != (uint32_t *)0) {
        *out_ent_offset = p_oid->EntElemOffset;
    }
    if (out_back_offset != (uint32_t *)0) {
        *out_back_offset = p_oid->BackOffset;
    }
    g_stats[2]++;
    return total;
}

/* Exact OID prefix termination check from snmpinfo.c:ReadTable */
WASM_EXPORT uint32_t tcpcmd2_oid_matches_table(
    uint32_t table_type,
    const uint32_t *ids,
    uint32_t id_len
) {
    const OIDdef *p_oid = lookup_oid_def(table_type);
    uint32_t i;
    uint32_t limit;

    if (p_oid == (const OIDdef *)0 || ids == (const uint32_t *)0) {
        return FALSE;
    }
    if (id_len < (g_PreambleDef.Length + p_oid->Length)) {
        return FALSE;
    }
    for (i = 0u; i < g_PreambleDef.Length; i++) {
        if (ids[i] != g_PreambleDef.Val[i]) {
            return FALSE;
        }
    }
    limit = g_PreambleDef.Length + p_oid->Length - p_oid->BackOffset;
    for (i = g_PreambleDef.Length; i < limit; i++) {
        if (ids[i] != p_oid->Val[i - g_PreambleDef.Length]) {
            return FALSE;
        }
    }
    return TRUE;
}

/* Exact skip rules from snmpinfo.c:ReadTable */
WASM_EXPORT uint32_t tcpcmd2_should_skip_oid(
    uint32_t table_type,
    const uint32_t *ids,
    uint32_t id_len
) {
    const OIDdef *p_oid = lookup_oid_def(table_type);
    uint32_t elem;

    if (p_oid == (const OIDdef *)0 || ids == (const uint32_t *)0) {
        return TRUE;
    }
    if (id_len <= p_oid->EntElemOffset) {
        return TRUE;
    }
    elem = ids[p_oid->EntElemOffset];

    switch (table_type) {
    case TYPE_IP:
        if (elem == ID_IP_ADDRTABLE ||
            elem == ID_IP_ROUTETABLE ||
            elem == ID_IP_ARPTABLE) {
            g_stats[1]++;
            return TRUE;
        }
        break;
    case TYPE_TCP:
        if (elem == ID_TCP_CONNTABLE) {
            g_stats[1]++;
            return TRUE;
        }
        break;
    case TYPE_UDP:
        if (elem == ID_UDP_CONNTABLE) {
            g_stats[1]++;
            return TRUE;
        }
        break;
    case TYPE_TCP6CONN:
    case TYPE_UDP6LISTENER:
        if (id_len <= 10u || ids[10] != 2u) {
            g_stats[1]++;
            return TRUE;
        }
        break;
    default:
        break;
    }
    return FALSE;
}

/* Formats OID into dotted decimal ASCII (like snmpinfo.c verbose trace) */
WASM_EXPORT uint32_t tcpcmd2_oid_to_str(
    const uint32_t *ids,
    uint32_t id_len,
    uint8_t *out_buf,
    uint32_t out_cap
) {
    uint32_t i;
    uint32_t pos = 0u;

    if (ids == (const uint32_t *)0 || out_buf == (uint8_t *)0 || out_cap == 0u) {
        return 0u;
    }
    for (i = 0u; i < id_len; i++) {
        if (i > 0u) {
            if (pos + 1u >= out_cap) {
                break;
            }
            out_buf[pos++] = (uint8_t)'.';
        }
        pos = append_u32_dec(ids[i], out_buf, pos, out_cap - 1u);
    }
    out_buf[pos] = 0u;
    return pos;
}

/* Formats IPv4 address (4 bytes) to dotted decimal string */
WASM_EXPORT uint32_t tcpcmd2_format_ipv4(
    const uint8_t *addr,
    uint8_t *out_buf,
    uint32_t out_cap
) {
    uint32_t pos = 0u;
    uint32_t i;

    if (addr == (const uint8_t *)0 || out_buf == (uint8_t *)0 || out_cap == 0u) {
        return 0u;
    }
    for (i = 0u; i < 4u; i++) {
        if (i > 0u) {
            if (pos + 1u >= out_cap) {
                break;
            }
            out_buf[pos++] = (uint8_t)'.';
        }
        pos = append_u32_dec((uint32_t)addr[i], out_buf, pos, out_cap - 1u);
    }
    out_buf[pos] = 0u;
    return pos;
}

/* Formats physical hardware address bytes as xx-xx-xx-xx-xx-xx */
WASM_EXPORT uint32_t tcpcmd2_format_hwaddr(
    const uint8_t *addr,
    uint32_t addr_len,
    uint8_t *out_buf,
    uint32_t out_cap
) {
    uint32_t pos = 0u;
    uint32_t i;

    if (addr == (const uint8_t *)0 || out_buf == (uint8_t *)0 || out_cap == 0u) {
        return 0u;
    }
    for (i = 0u; i < addr_len; i++) {
        if (i > 0u) {
            if (pos + 1u >= out_cap) {
                break;
            }
            out_buf[pos++] = (uint8_t)'-';
        }
        if (pos + 2u >= out_cap) {
            break;
        }
        pos = append_hex_byte((uint32_t)addr[i], out_buf, pos, out_cap - 1u);
    }
    out_buf[pos] = 0u;
    return pos;
}

/* Validates contiguous IPv4 subnet mask and returns CIDR prefix length (0..32),
 * or 0xFFFFFFFF if non-contiguous. */
WASM_EXPORT uint32_t tcpcmd2_prefix_len_from_mask(const uint8_t *mask) {
    uint32_t m;
    uint32_t i;
    uint32_t seen_zero = 0u;
    uint32_t ones = 0u;

    if (mask == (const uint8_t *)0) {
        return 0xFFFFFFFFu;
    }
    m = ((uint32_t)mask[0] << 24) |
        ((uint32_t)mask[1] << 16) |
        ((uint32_t)mask[2] << 8)  |
        ((uint32_t)mask[3]);
    for (i = 0u; i < 32u; i++) {
        uint32_t bit = (m >> (31u - i)) & 1u;
        if (bit == 1u) {
            if (seen_zero != 0u) {
                return 0xFFFFFFFFu;
            }
            ones++;
        } else {
            seen_zero = 1u;
        }
    }
    return ones;
}

/* From snmpinfo.c: SaveData_IF */
WASM_EXPORT void tcpcmd2_save_if_field(
    uint32_t field_id,
    uint32_t num_val,
    const uint8_t *str_val,
    uint32_t str_len
) {
    uint32_t i;
    uint32_t n;

    g_stats[0]++;
    switch (field_id) {
    case ID_IF_INDEX:
        g_if_entry.if_index = num_val;
        break;
    case ID_IF_DESC:
        n = (str_len < MAX_IFDESCR_LEN) ? str_len : MAX_IFDESCR_LEN;
        g_if_entry.if_descrlen = n;
        if (str_val != (const uint8_t *)0) {
            for (i = 0u; i < n; i++) {
                g_if_entry.if_descr[i] = str_val[i];
            }
        }
        break;
    case ID_IF_TYPE:
        g_if_entry.if_type = num_val;
        break;
    case ID_IF_MTU:
        g_if_entry.if_mtu = num_val;
        break;
    case ID_IF_SPEED:
        g_if_entry.if_speed = num_val;
        break;
    case ID_IF_PHYSADDR:
        n = (str_len < MAX_PHYSADDR_LEN) ? str_len : MAX_PHYSADDR_LEN;
        g_if_entry.if_physaddrlen = n;
        if (str_val != (const uint8_t *)0) {
            for (i = 0u; i < n; i++) {
                g_if_entry.if_physaddr[i] = str_val[i];
            }
        }
        break;
    case ID_IF_ADMINSTATUS:
        g_if_entry.if_adminstatus = num_val;
        break;
    case ID_IF_OPERSTATUS:
        g_if_entry.if_operstatus = num_val;
        break;
    case ID_IF_LASTCHANGE:
        g_if_entry.if_lastchange = num_val;
        break;
    case ID_IF_INOCTETS:
        g_if_entry.if_inoctets = num_val;
        break;
    case ID_IF_INUCASTPKTS:
        g_if_entry.if_inucastpkts = num_val;
        break;
    case ID_IF_INNUCASTPKTS:
        g_if_entry.if_innucastpkts = num_val;
        break;
    case ID_IF_INDISCARDS:
        g_if_entry.if_indiscards = num_val;
        break;
    case ID_IF_INERRORS:
        g_if_entry.if_inerrors = num_val;
        break;
    case ID_IF_INUKNOWNPROTOS:
        g_if_entry.if_inunknownprotos = num_val;
        break;
    case ID_IF_OUTOCTETS:
        g_if_entry.if_outoctets = num_val;
        break;
    case ID_IF_OUTUCASTPKTS:
        g_if_entry.if_outucastpkts = num_val;
        break;
    case ID_IF_OUTNUCASTPKTS:
        g_if_entry.if_outnucastpkts = num_val;
        break;
    case ID_IF_OUTDISCARDS:
        g_if_entry.if_outdiscards = num_val;
        break;
    case ID_IF_OUTERRORS:
        g_if_entry.if_outerrors = num_val;
        break;
    case ID_IF_OUTQLEN:
        g_if_entry.if_outqlen = num_val;
        break;
    default:
        break;
    }
}

/* From snmpinfo.c: SaveData_IP */
WASM_EXPORT void tcpcmd2_save_ip_field(uint32_t field_id, uint32_t num_val) {
    g_stats[0]++;
    switch (field_id) {
    case ID_IP_FORWARDING:      g_ip_entry.ipsi_forwarding = num_val; break;
    case ID_IP_DEFAULTTTL:      g_ip_entry.ipsi_defaultttl = num_val; break;
    case ID_IP_INRECEIVES:      g_ip_entry.ipsi_inreceives = num_val; break;
    case ID_IP_INHDRERRORS:     g_ip_entry.ipsi_inhdrerrors = num_val; break;
    case ID_IP_INADDRERRORS:    g_ip_entry.ipsi_inaddrerrors = num_val; break;
    case ID_IP_FORWDATAGRAMS:   g_ip_entry.ipsi_forwdatagrams = num_val; break;
    case ID_IP_INUNKNOWNPROTOS: g_ip_entry.ipsi_inunknownprotos = num_val; break;
    case ID_IP_INDISCARDS:      g_ip_entry.ipsi_indiscards = num_val; break;
    case ID_IP_INDELIVERS:      g_ip_entry.ipsi_indelivers = num_val; break;
    case ID_IP_OUTREQUESTS:     g_ip_entry.ipsi_outrequests = num_val; break;
    case ID_IP_OUTDISCARDS:     g_ip_entry.ipsi_outdiscards = num_val; break;
    case ID_IP_OUTNOROUTES:     g_ip_entry.ipsi_outnoroutes = num_val; break;
    case ID_IP_REASMTIMEOUTS:   g_ip_entry.ipsi_reasmtimeout = num_val; break;
    case ID_IP_REASMREQDS:      g_ip_entry.ipsi_reasmreqds = num_val; break;
    case ID_IP_REASMOKS:        g_ip_entry.ipsi_reasmoks = num_val; break;
    case ID_IP_REASMFAILS:      g_ip_entry.ipsi_reasmfails = num_val; break;
    case ID_IP_FRAGOKS:         g_ip_entry.ipsi_fragoks = num_val; break;
    case ID_IP_FRAGFAILS:       g_ip_entry.ipsi_fragfails = num_val; break;
    case ID_IP_FRAGCREATES:     g_ip_entry.ipsi_fragcreates = num_val; break;
    default: break;
    }
}

/* From snmpinfo.c: SaveData_IPAddr */
WASM_EXPORT void tcpcmd2_save_ipaddr_field(
    uint32_t field_id,
    uint32_t num_val,
    const uint8_t *str_val,
    uint32_t str_len
) {
    g_stats[0]++;
    switch (field_id) {
    case ID_IPADDR_ADDR:      store_ipv4_octets(&g_ipaddr_entry.iae_addr, str_val, str_len); break;
    case ID_IPADDR_INDEX:     g_ipaddr_entry.iae_index = num_val; break;
    case ID_IPADDR_MASK:      store_ipv4_octets(&g_ipaddr_entry.iae_mask, str_val, str_len); break;
    case ID_IPADDR_BCASTADDR: g_ipaddr_entry.iae_bcastaddr = num_val; break;
    case ID_IPADDR_REASMSIZE: g_ipaddr_entry.iae_reasmsize = num_val; break;
    default: break;
    }
}

/* From snmpinfo.c: SaveData_ROUTE */
WASM_EXPORT void tcpcmd2_save_route_field(
    uint32_t field_id,
    uint32_t num_val,
    const uint8_t *str_val,
    uint32_t str_len
) {
    g_stats[0]++;
    switch (field_id) {
    case ID_ROUTE_DEST:    store_ipv4_octets(&g_route_entry.ire_dest, str_val, str_len); break;
    case ID_ROUTE_IFINDEX: g_route_entry.ire_index = num_val; break;
    case ID_ROUTE_METRIC1: g_route_entry.ire_metric1 = num_val; break;
    case ID_ROUTE_METRIC2: g_route_entry.ire_metric2 = num_val; break;
    case ID_ROUTE_METRIC3: g_route_entry.ire_metric3 = num_val; break;
    case ID_ROUTE_METRIC4: g_route_entry.ire_metric4 = num_val; break;
    case ID_ROUTE_NEXTHOP: store_ipv4_octets(&g_route_entry.ire_nexthop, str_val, str_len); break;
    case ID_ROUTE_TYPE:    g_route_entry.ire_type = num_val; break;
    case ID_ROUTE_PROTO:   g_route_entry.ire_proto = num_val; break;
    case ID_ROUTE_AGE:     g_route_entry.ire_age = num_val; break;
    case ID_ROUTE_MASK:    store_ipv4_octets(&g_route_entry.ire_mask, str_val, str_len); break;
    case ID_ROUTE_METRIC5: g_route_entry.ire_metric5 = num_val; break;
    default: break;
    }
}

/* From snmpinfo.c: SaveData_ARP */
WASM_EXPORT void tcpcmd2_save_arp_field(
    uint32_t field_id,
    uint32_t num_val,
    const uint8_t *str_val,
    uint32_t str_len
) {
    uint32_t i;
    uint32_t n;

    g_stats[0]++;
    switch (field_id) {
    case ID_ARP_IFINDEX:
        g_arp_entry.inme_index = num_val;
        break;
    case ID_ARP_PHYSADDR:
        n = (str_len < MAX_PHYSADDR_LEN) ? str_len : MAX_PHYSADDR_LEN;
        g_arp_entry.inme_physaddrlen = n;
        if (str_val != (const uint8_t *)0) {
            for (i = 0u; i < n; i++) {
                g_arp_entry.inme_physaddr[i] = str_val[i];
            }
        }
        break;
    case ID_ARP_NETADDR:
        store_ipv4_octets(&g_arp_entry.inme_addr, str_val, str_len);
        break;
    case ID_ARP_TYPE:
        g_arp_entry.inme_type = num_val;
        break;
    default:
        break;
    }
}

/* From snmpinfo.c: SaveData_ICMP */
WASM_EXPORT void tcpcmd2_save_icmp_field(uint32_t field_id, uint32_t num_val) {
    g_stats[0]++;
    switch (field_id) {
    case ID_ICMP_INMSGS:           g_icmp_entry.InInfo.icmps_msgs = num_val; break;
    case ID_ICMP_INERRORS:         g_icmp_entry.InInfo.icmps_errors = num_val; break;
    case ID_ICMP_INDESTUNREACHES:  g_icmp_entry.InInfo.icmps_destunreachs = num_val; break;
    case ID_ICMP_INTIMEEXCDS:      g_icmp_entry.InInfo.icmps_timeexcds = num_val; break;
    case ID_ICMP_INPARMPROBS:      g_icmp_entry.InInfo.icmps_parmprobs = num_val; break;
    case ID_ICMP_INSRCQUENCHS:     g_icmp_entry.InInfo.icmps_srcquenchs = num_val; break;
    case ID_ICMP_INREDIRECTS:      g_icmp_entry.InInfo.icmps_redirects = num_val; break;
    case ID_ICMP_INECHOS:          g_icmp_entry.InInfo.icmps_echos = num_val; break;
    case ID_ICMP_INECHOREPS:       g_icmp_entry.InInfo.icmps_echoreps = num_val; break;
    case ID_ICMP_INTIMESTAMPS:     g_icmp_entry.InInfo.icmps_timestamps = num_val; break;
    case ID_ICMP_INTIMESTAMPREPS:  g_icmp_entry.InInfo.icmps_timestampreps = num_val; break;
    case ID_ICMP_INADDRMASKS:      g_icmp_entry.InInfo.icmps_addrmasks = num_val; break;
    case ID_ICMP_INADDRMASKREPS:   g_icmp_entry.InInfo.icmps_addrmaskreps = num_val; break;
    case ID_ICMP_OUTMSGS:          g_icmp_entry.OutInfo.icmps_msgs = num_val; break;
    case ID_ICMP_OUTERRORS:        g_icmp_entry.OutInfo.icmps_errors = num_val; break;
    case ID_ICMP_OUTDESTUNREACHES: g_icmp_entry.OutInfo.icmps_destunreachs = num_val; break;
    case ID_ICMP_OUTTIMEEXCDS:     g_icmp_entry.OutInfo.icmps_timeexcds = num_val; break;
    case ID_ICMP_OUTPARMPROBS:     g_icmp_entry.OutInfo.icmps_parmprobs = num_val; break;
    case ID_ICMP_OUTSRCQUENCHS:    g_icmp_entry.OutInfo.icmps_srcquenchs = num_val; break;
    case ID_ICMP_OUTREDIRECTS:     g_icmp_entry.OutInfo.icmps_redirects = num_val; break;
    case ID_ICMP_OUTECHOS:         g_icmp_entry.OutInfo.icmps_echos = num_val; break;
    case ID_ICMP_OUTECHOREPS:      g_icmp_entry.OutInfo.icmps_echoreps = num_val; break;
    case ID_ICMP_OUTTIMESTAMPS:    g_icmp_entry.OutInfo.icmps_timestamps = num_val; break;
    case ID_ICMP_OUTTIMESTAMPREPS: g_icmp_entry.OutInfo.icmps_timestampreps = num_val; break;
    case ID_ICMP_OUTADDRMASKS:     g_icmp_entry.OutInfo.icmps_addrmasks = num_val; break;
    case ID_ICMP_OUTADDRMASKREPS:  g_icmp_entry.OutInfo.icmps_addrmaskreps = num_val; break;
    default: break;
    }
}

/* From snmpinfo.c: SaveData_TCP */
WASM_EXPORT void tcpcmd2_save_tcp_field(uint32_t field_id, uint32_t num_val) {
    g_stats[0]++;
    switch (field_id) {
    case ID_TCP_RTOALGORITHM: g_tcp_entry.ts_rtoalgorithm = num_val; break;
    case ID_TCP_RTOMIN:       g_tcp_entry.ts_rtomin = num_val; break;
    case ID_TCP_RTOMAX:       g_tcp_entry.ts_rtomax = num_val; break;
    case ID_TCP_MAXCONN:      g_tcp_entry.ts_maxconn = num_val; break;
    case ID_TCP_ACTIVEOPENS:  g_tcp_entry.ts_activeopens = num_val; break;
    case ID_TCP_PASSIVEOPENS: g_tcp_entry.ts_passiveopens = num_val; break;
    case ID_TCP_ATTEMPTFAILS: g_tcp_entry.ts_attemptfails = num_val; break;
    case ID_TCP_ESTABRESETS:  g_tcp_entry.ts_estabresets = num_val; break;
    case ID_TCP_CURRESTABS:   g_tcp_entry.ts_currestab = num_val; break;
    case ID_TCP_INSEGS:       g_tcp_entry.ts_insegs = num_val; break;
    case ID_TCP_OUTSEGS:      g_tcp_entry.ts_outsegs = num_val; break;
    case ID_TCP_RETRANSSEGS:  g_tcp_entry.ts_retranssegs = num_val; break;
    case ID_TCP_INERRS:       g_tcp_entry.ts_inerrs = num_val; break;
    case ID_TCP_OUTRSTS:      g_tcp_entry.ts_outrsts = num_val; break;
    default: break;
    }
}

/* From snmpinfo.c: SaveData_TCPCONN */
WASM_EXPORT void tcpcmd2_save_tcpconn_field(
    uint32_t field_id,
    uint32_t num_val,
    const uint8_t *str_val,
    uint32_t str_len
) {
    g_stats[0]++;
    switch (field_id) {
    case ID_TCPCONN_STATE:      g_tcpconn_entry.tct_state = num_val; break;
    case ID_TCPCONN_LOCALADDR:  store_ipv4_octets(&g_tcpconn_entry.tct_localaddr, str_val, str_len); break;
    case ID_TCPCONN_LOCALPORT:  g_tcpconn_entry.tct_localport = num_val; break;
    case ID_TCPCONN_REMOTEADDR: store_ipv4_octets(&g_tcpconn_entry.tct_remoteaddr, str_val, str_len); break;
    case ID_TCPCONN_REMOTEPORT: g_tcpconn_entry.tct_remoteport = num_val; break;
    default: break;
    }
}

/* From snmpinfo.c: SaveData_TCP6CONN (decodes IPv6 addr, optional scope id, ports) */
WASM_EXPORT uint32_t tcpcmd2_save_tcp6conn_oid(
    const uint32_t *ids,
    uint32_t id_len,
    uint32_t state_val
) {
    uint32_t curr = 10u;
    uint32_t len;
    uint32_t i;
    uint8_t scope_bytes[4];

    if (ids == (const uint32_t *)0 || id_len <= 10u) {
        return FALSE;
    }
    if (ids[g_TCP6ConnDef.EntElemOffset] != ID_TCPNEWCONN_STATE) {
        return FALSE;
    }

    /* skip local address type */
    curr++;
    if (curr >= id_len) {
        return FALSE;
    }
    len = ids[curr++];
    if (len < 16u || curr + 16u > id_len) {
        return FALSE;
    }
    for (i = 0u; i < 16u; i++) {
        g_tcp6conn_entry.tct_localaddr[i] = (uint8_t)ids[curr++];
    }
    if (len > 16u) {
        if (curr + 4u > id_len) {
            return FALSE;
        }
        for (i = 0u; i < 4u; i++) {
            scope_bytes[i] = (uint8_t)ids[curr++];
        }
        g_tcp6conn_entry.tct_localscopeid = read_be32_from_bytes(scope_bytes);
    } else {
        g_tcp6conn_entry.tct_localscopeid = 0u;
    }
    if (curr >= id_len) {
        return FALSE;
    }
    g_tcp6conn_entry.tct_localport = ids[curr++];

    /* skip remote address type */
    curr++;
    if (curr >= id_len) {
        return FALSE;
    }
    len = ids[curr++];
    if (len < 16u || curr + 16u > id_len) {
        return FALSE;
    }
    for (i = 0u; i < 16u; i++) {
        g_tcp6conn_entry.tct_remoteaddr[i] = (uint8_t)ids[curr++];
    }
    if (len > 16u) {
        if (curr + 4u > id_len) {
            return FALSE;
        }
        for (i = 0u; i < 4u; i++) {
            scope_bytes[i] = (uint8_t)ids[curr++];
        }
        g_tcp6conn_entry.tct_remotescopeid = read_be32_from_bytes(scope_bytes);
    } else {
        g_tcp6conn_entry.tct_remotescopeid = 0u;
    }
    if (curr >= id_len) {
        return FALSE;
    }
    g_tcp6conn_entry.tct_remoteport = ids[curr++];
    g_tcp6conn_entry.tct_state = state_val;
    g_stats[0]++;
    return TRUE;
}

/* From snmpinfo.c: SaveData_UDP */
WASM_EXPORT void tcpcmd2_save_udp_field(uint32_t field_id, uint32_t num_val) {
    g_stats[0]++;
    switch (field_id) {
    case ID_UDP_INDATAGRAMS:  g_udp_entry.us_indatagrams = num_val; break;
    case ID_UDP_NOPORTS:      g_udp_entry.us_noports = num_val; break;
    case ID_UDP_INERRORS:     g_udp_entry.us_inerrors = num_val; break;
    case ID_UDP_OUTDATAGRAMS: g_udp_entry.us_outdatagrams = num_val; break;
    default: break;
    }
}

/* From snmpinfo.c: SaveData_UDPCONN */
WASM_EXPORT void tcpcmd2_save_udpconn_field(
    uint32_t field_id,
    uint32_t num_val,
    const uint8_t *str_val,
    uint32_t str_len
) {
    g_stats[0]++;
    switch (field_id) {
    case ID_UDPCONN_LOCALADDR: store_ipv4_octets(&g_udpconn_entry.ue_localaddr, str_val, str_len); break;
    case ID_UDPCONN_LOCALPORT: g_udpconn_entry.ue_localport = num_val; break;
    default: break;
    }
}

/* From snmpinfo.c: SaveData_UDP6LISTENER */
WASM_EXPORT uint32_t tcpcmd2_save_udp6listener_oid(
    const uint32_t *ids,
    uint32_t id_len,
    uint32_t port_val
) {
    uint32_t curr = 10u;
    uint32_t len;
    uint32_t i;
    uint8_t scope_bytes[4];

    if (ids == (const uint32_t *)0 || id_len <= 10u) {
        return FALSE;
    }
    if (ids[g_UDP6ListenerDef.EntElemOffset] != ID_UDPLISTENER_LOCALPORT) {
        return FALSE;
    }

    /* skip local address type */
    curr++;
    if (curr >= id_len) {
        return FALSE;
    }
    len = ids[curr++];
    if (len < 16u || curr + 16u > id_len) {
        return FALSE;
    }
    for (i = 0u; i < 16u; i++) {
        g_udp6listener_entry.ule_localaddr[i] = (uint8_t)ids[curr++];
    }
    if (len > 16u) {
        if (curr + 4u > id_len) {
            return FALSE;
        }
        for (i = 0u; i < 4u; i++) {
            scope_bytes[i] = (uint8_t)ids[curr++];
        }
        g_udp6listener_entry.ule_localscopeid = read_be32_from_bytes(scope_bytes);
    } else {
        g_udp6listener_entry.ule_localscopeid = 0u;
    }
    g_udp6listener_entry.ule_localport = port_val;
    g_stats[0]++;
    return TRUE;
}

/* Entry buffer accessors */
WASM_EXPORT uint32_t tcpcmd2_get_if_entry_ptr(void)           { return (uint32_t)(uintptr_t)&g_if_entry; }
WASM_EXPORT uint32_t tcpcmd2_get_ip_entry_ptr(void)           { return (uint32_t)(uintptr_t)&g_ip_entry; }
WASM_EXPORT uint32_t tcpcmd2_get_ipaddr_entry_ptr(void)       { return (uint32_t)(uintptr_t)&g_ipaddr_entry; }
WASM_EXPORT uint32_t tcpcmd2_get_route_entry_ptr(void)        { return (uint32_t)(uintptr_t)&g_route_entry; }
WASM_EXPORT uint32_t tcpcmd2_get_arp_entry_ptr(void)          { return (uint32_t)(uintptr_t)&g_arp_entry; }
WASM_EXPORT uint32_t tcpcmd2_get_icmp_entry_ptr(void)         { return (uint32_t)(uintptr_t)&g_icmp_entry; }
WASM_EXPORT uint32_t tcpcmd2_get_tcp_entry_ptr(void)          { return (uint32_t)(uintptr_t)&g_tcp_entry; }
WASM_EXPORT uint32_t tcpcmd2_get_tcpconn_entry_ptr(void)      { return (uint32_t)(uintptr_t)&g_tcpconn_entry; }
WASM_EXPORT uint32_t tcpcmd2_get_tcp6conn_entry_ptr(void)     { return (uint32_t)(uintptr_t)&g_tcp6conn_entry; }
WASM_EXPORT uint32_t tcpcmd2_get_udp_entry_ptr(void)          { return (uint32_t)(uintptr_t)&g_udp_entry; }
WASM_EXPORT uint32_t tcpcmd2_get_udpconn_entry_ptr(void)      { return (uint32_t)(uintptr_t)&g_udpconn_entry; }
WASM_EXPORT uint32_t tcpcmd2_get_udp6listener_entry_ptr(void) { return (uint32_t)(uintptr_t)&g_udp6listener_entry; }

WASM_EXPORT uint32_t tcpcmd2_get_stats(uint32_t which) {
    if (which >= 4u) {
        return 0u;
    }
    return g_stats[which];
}
