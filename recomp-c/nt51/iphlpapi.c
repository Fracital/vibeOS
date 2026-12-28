/*
 * NT 5.1 (Windows XP) iphlpapi.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/tcpip/apis/iphlpapi/dll/compare.c:
 *       CompareIfRow, CompareIpAddrRow, CompareTcpRow, CompareUdpRow,
 *       CompareIpNetRow, CompareIpForwardRow
 *   - net/tcpip/apis/iphlpapi/dll/add2strt.h (add2stra.c, add2strw.c):
 *       RtlIpv4AddressToStringExA, RtlIpv4AddressToStringExW,
 *       RtlIpv6AddressToStringExA, RtlIpv6AddressToStringExW
 *   - net/tcpip/apis/iphlpapi/dll/str2addt.h (str2adda.c, str2addw.c):
 *       RtlIpv4StringToAddressExA, RtlIpv4StringToAddressExW,
 *       RtlIpv6StringToAddressExA, RtlIpv6StringToAddressExW
 *   - net/tcpip/apis/iphlpapi/dll/error.c and localmsg.mc:
 *       ErrorTable, GetIpErrorString
 *   - net/tcpip/apis/iphlpapi/dll/extapi.c:
 *       GetNumberOfInterfaces, GetIfTable, GetIfEntry, SetIfEntry,
 *       GetIpAddrTable, GetIpNetTable, CreateIpNetEntry, SetIpNetEntry,
 *       DeleteIpNetEntry, FlushIpNetTable, GetIpForwardTable,
 *       CreateIpForwardEntry, SetIpForwardEntry, DeleteIpForwardEntry,
 *       GetTcpTable, SetTcpEntry, GetUdpTable, GetBestInterface, GetBestRoute,
 *       GetIpStatistics, SetIpStatistics, GetTcpStatistics, GetUdpStatistics,
 *       SetIpTTL
 *   - net/tcpip/apis/iphlpapi/dll/internal.c:
 *       IsLocalAddress, GetNetworkParams, GetAdaptersInfo,
 *       GetFriendlyIfIndex, AddIPAddress, DeleteIPAddress
 *
 * Struct layouts verified against public/sdk/inc/iprtrmib.h, iptypes.h,
 * and ipexport.h. Zero imports, static pools only, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 base types (wasm32 ILP32 matches Win32 LLP64-32 layout) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef char     CHAR;
typedef uint8_t  UCHAR;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t UINT;
typedef int32_t  INT;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;
typedef uint32_t IPAddr;
typedef uint32_t IP_STATUS;
typedef uint32_t time32_t;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error and status codes ---- */

#define NO_ERROR                    0u
#define ERROR_SUCCESS               0u
#define ERROR_INVALID_PARAMETER     87u
#define ERROR_INSUFFICIENT_BUFFER   122u
#define ERROR_ALREADY_EXISTS        183u
#define ERROR_NO_MORE_ITEMS         259u
#define ERROR_NOT_FOUND             1168u
#define ERROR_OUTOFMEMORY           14u
#define ERROR_NOT_SUPPORTED         50u
#define ERROR_BUFFER_OVERFLOW       111u
#define ERROR_GEN_FAILURE           31u
#define ERROR_NO_DATA               232u

#define STATUS_SUCCESS              ((NTSTATUS)0x00000000)
#define STATUS_INVALID_PARAMETER    ((NTSTATUS)0xC000000D)

/* ---- IP status codes (public/sdk/inc/ipexport.h) ---- */

#define IP_STATUS_BASE              11000u
#define IP_BUF_TOO_SMALL            (IP_STATUS_BASE + 1u)
#define IP_DEST_NO_ROUTE            (IP_STATUS_BASE + 2u)
#define IP_DEST_ADDR_UNREACHABLE    (IP_STATUS_BASE + 3u)
#define IP_DEST_PROHIBITED          (IP_STATUS_BASE + 4u)
#define IP_DEST_PORT_UNREACHABLE    (IP_STATUS_BASE + 5u)
#define IP_NO_RESOURCES             (IP_STATUS_BASE + 6u)
#define IP_BAD_OPTION               (IP_STATUS_BASE + 7u)
#define IP_HW_ERROR                 (IP_STATUS_BASE + 8u)
#define IP_PACKET_TOO_BIG           (IP_STATUS_BASE + 9u)
#define IP_REQ_TIMED_OUT            (IP_STATUS_BASE + 10u)
#define IP_BAD_REQ                  (IP_STATUS_BASE + 11u)
#define IP_BAD_ROUTE                (IP_STATUS_BASE + 12u)
#define IP_HOP_LIMIT_EXCEEDED       (IP_STATUS_BASE + 13u)
#define IP_REASSEMBLY_TIME_EXCEEDED (IP_STATUS_BASE + 14u)
#define IP_PARAMETER_PROBLEM        (IP_STATUS_BASE + 15u)
#define IP_OPTION_TOO_BIG           (IP_STATUS_BASE + 17u)
#define IP_BAD_DESTINATION          (IP_STATUS_BASE + 18u)
#define IP_DEST_UNREACHABLE         (IP_STATUS_BASE + 40u)
#define IP_TIME_EXCEEDED            (IP_STATUS_BASE + 41u)
#define IP_BAD_HEADER               (IP_STATUS_BASE + 42u)
#define IP_UNRECOGNIZED_NEXT_HEADER (IP_STATUS_BASE + 43u)
#define IP_ICMP_ERROR               (IP_STATUS_BASE + 44u)
#define IP_DEST_SCOPE_MISMATCH      (IP_STATUS_BASE + 45u)
#define IP_GENERAL_FAILURE          (IP_STATUS_BASE + 50u)

/* ---- Constants (public/sdk/inc/iprtrmib.h, iptypes.h) ---- */

#define MAX_INTERFACE_NAME_LEN          256u
#define MAXLEN_IFDESCR                  256u
#define MAXLEN_PHYSADDR                 8u

#define MAX_ADAPTER_DESCRIPTION_LENGTH  128u
#define MAX_ADAPTER_NAME_LENGTH         256u
#define MAX_ADAPTER_ADDRESS_LENGTH      8u
#define MAX_HOSTNAME_LEN                128u
#define MAX_DOMAIN_NAME_LEN             128u
#define MAX_SCOPE_ID_LEN                256u

#define INET_ADDRSTRLEN                 22u
#define INET6_ADDRSTRLEN                65u

#define INADDR_NONE                     0xFFFFFFFFu
#define LOOPBACK_ADDR                   0x0100007Fu  /* 127.0.0.1 in network order */

#define IF_TYPE_ETHERNET_CSMACD         6u
#define IF_TYPE_SOFTWARE_LOOPBACK       24u

#define MIB_IF_ADMIN_STATUS_UP          1u
#define MIB_IF_ADMIN_STATUS_DOWN        2u
#define MIB_IF_OPER_STATUS_OPERATIONAL  5u
#define MIB_IF_OPER_STATUS_NON_OPERATIONAL 0u

#define MIB_IP_FORWARDING               1u
#define MIB_IP_NOT_FORWARDING           2u
#define MIB_USE_CURRENT_TTL             0xFFFFFFFFu
#define MIB_USE_CURRENT_FORWARDING      0xFFFFFFFFu

#define MIB_IPADDR_PRIMARY              0x0001u
#define MIB_IPADDR_DYNAMIC              0x0004u

#define MIB_IPROUTE_TYPE_OTHER          1u
#define MIB_IPROUTE_TYPE_INVALID        2u
#define MIB_IPROUTE_TYPE_DIRECT         3u
#define MIB_IPROUTE_TYPE_INDIRECT       4u

#define MIB_IPPROTO_OTHER               1u
#define MIB_IPPROTO_LOCAL               2u
#define MIB_IPPROTO_NETMGMT             3u

#define MIB_IPNET_TYPE_OTHER            1u
#define MIB_IPNET_TYPE_INVALID          2u
#define MIB_IPNET_TYPE_DYNAMIC          3u
#define MIB_IPNET_TYPE_STATIC           4u

#define MIB_TCP_RTO_VANJ                4u
#define MIB_TCP_MAXCONN_DYNAMIC         0xFFFFFFFFu
#define MIB_TCP_STATE_CLOSED            1u
#define MIB_TCP_STATE_LISTEN            2u
#define MIB_TCP_STATE_SYN_SENT          3u
#define MIB_TCP_STATE_SYN_RCVD          4u
#define MIB_TCP_STATE_ESTAB             5u
#define MIB_TCP_STATE_FIN_WAIT1         6u
#define MIB_TCP_STATE_FIN_WAIT2         7u
#define MIB_TCP_STATE_CLOSE_WAIT        8u
#define MIB_TCP_STATE_CLOSING           9u
#define MIB_TCP_STATE_LAST_ACK          10u
#define MIB_TCP_STATE_TIME_WAIT         11u
#define MIB_TCP_STATE_DELETE_TCB        12u

#define BROADCAST_NODETYPE              1u
#define HYBRID_NODETYPE                 8u

/* ---- Struct definitions matching NT 5.1 headers ---- */

typedef struct in_addr {
    union {
        struct { UCHAR s_b1, s_b2, s_b3, s_b4; } S_un_b;
        struct { WORD s_w1, s_w2; } S_un_w;
        ULONG S_addr;
    } S_un;
} IN_ADDR;

typedef struct in6_addr {
    UCHAR s6_addr[16];
} IN6_ADDR;

typedef struct _MIB_IFROW {
    WCHAR wszName[MAX_INTERFACE_NAME_LEN];
    DWORD dwIndex;
    DWORD dwType;
    DWORD dwMtu;
    DWORD dwSpeed;
    DWORD dwPhysAddrLen;
    BYTE  bPhysAddr[MAXLEN_PHYSADDR];
    DWORD dwAdminStatus;
    DWORD dwOperStatus;
    DWORD dwLastChange;
    DWORD dwInOctets;
    DWORD dwInUcastPkts;
    DWORD dwInNUcastPkts;
    DWORD dwInDiscards;
    DWORD dwInErrors;
    DWORD dwInUnknownProtos;
    DWORD dwOutOctets;
    DWORD dwOutUcastPkts;
    DWORD dwOutNUcastPkts;
    DWORD dwOutDiscards;
    DWORD dwOutErrors;
    DWORD dwOutQLen;
    DWORD dwDescrLen;
    BYTE  bDescr[MAXLEN_IFDESCR];
} MIB_IFROW, *PMIB_IFROW;

typedef struct _MIB_IFTABLE {
    DWORD     dwNumEntries;
    MIB_IFROW table[1];
} MIB_IFTABLE, *PMIB_IFTABLE;

typedef struct _MIB_IPADDRROW {
    DWORD  dwAddr;
    DWORD  dwIndex;
    DWORD  dwMask;
    DWORD  dwBCastAddr;
    DWORD  dwReasmSize;
    USHORT unused1;
    USHORT wType;
} MIB_IPADDRROW, *PMIB_IPADDRROW;

typedef struct _MIB_IPADDRTABLE {
    DWORD         dwNumEntries;
    MIB_IPADDRROW table[1];
} MIB_IPADDRTABLE, *PMIB_IPADDRTABLE;

typedef struct _MIB_IPFORWARDROW {
    DWORD dwForwardDest;
    DWORD dwForwardMask;
    DWORD dwForwardPolicy;
    DWORD dwForwardNextHop;
    DWORD dwForwardIfIndex;
    DWORD dwForwardType;
    DWORD dwForwardProto;
    DWORD dwForwardAge;
    DWORD dwForwardNextHopAS;
    DWORD dwForwardMetric1;
    DWORD dwForwardMetric2;
    DWORD dwForwardMetric3;
    DWORD dwForwardMetric4;
    DWORD dwForwardMetric5;
} MIB_IPFORWARDROW, *PMIB_IPFORWARDROW;

typedef struct _MIB_IPFORWARDTABLE {
    DWORD            dwNumEntries;
    MIB_IPFORWARDROW table[1];
} MIB_IPFORWARDTABLE, *PMIB_IPFORWARDTABLE;

typedef struct _MIB_IPNETROW {
    DWORD dwIndex;
    DWORD dwPhysAddrLen;
    BYTE  bPhysAddr[MAXLEN_PHYSADDR];
    DWORD dwAddr;
    DWORD dwType;
} MIB_IPNETROW, *PMIB_IPNETROW;

typedef struct _MIB_IPNETTABLE {
    DWORD        dwNumEntries;
    MIB_IPNETROW table[1];
} MIB_IPNETTABLE, *PMIB_IPNETTABLE;

typedef struct _MIB_TCPROW {
    DWORD dwState;
    DWORD dwLocalAddr;
    DWORD dwLocalPort;
    DWORD dwRemoteAddr;
    DWORD dwRemotePort;
} MIB_TCPROW, *PMIB_TCPROW;

typedef struct _MIB_TCPTABLE {
    DWORD      dwNumEntries;
    MIB_TCPROW table[1];
} MIB_TCPTABLE, *PMIB_TCPTABLE;

typedef struct _MIB_UDPROW {
    DWORD dwLocalAddr;
    DWORD dwLocalPort;
} MIB_UDPROW, *PMIB_UDPROW;

typedef struct _MIB_UDPTABLE {
    DWORD      dwNumEntries;
    MIB_UDPROW table[1];
} MIB_UDPTABLE, *PMIB_UDPTABLE;

typedef struct _MIB_IPSTATS {
    DWORD dwForwarding;
    DWORD dwDefaultTTL;
    DWORD dwInReceives;
    DWORD dwInHdrErrors;
    DWORD dwInAddrErrors;
    DWORD dwForwDatagrams;
    DWORD dwInUnknownProtos;
    DWORD dwInDiscards;
    DWORD dwInDelivers;
    DWORD dwOutRequests;
    DWORD dwRoutingDiscards;
    DWORD dwOutDiscards;
    DWORD dwOutNoRoutes;
    DWORD dwReasmTimeout;
    DWORD dwReasmReqds;
    DWORD dwReasmOks;
    DWORD dwReasmFails;
    DWORD dwFragOks;
    DWORD dwFragFails;
    DWORD dwFragCreates;
    DWORD dwNumIf;
    DWORD dwNumAddr;
    DWORD dwNumRoutes;
} MIB_IPSTATS, *PMIB_IPSTATS;

typedef struct _MIB_TCPSTATS {
    DWORD dwRtoAlgorithm;
    DWORD dwRtoMin;
    DWORD dwRtoMax;
    DWORD dwMaxConn;
    DWORD dwActiveOpens;
    DWORD dwPassiveOpens;
    DWORD dwAttemptFails;
    DWORD dwEstabResets;
    DWORD dwCurrEstab;
    DWORD dwInSegs;
    DWORD dwOutSegs;
    DWORD dwRetransSegs;
    DWORD dwInErrs;
    DWORD dwOutRsts;
    DWORD dwNumConns;
} MIB_TCPSTATS, *PMIB_TCPSTATS;

typedef struct _MIB_UDPSTATS {
    DWORD dwInDatagrams;
    DWORD dwNoPorts;
    DWORD dwInErrors;
    DWORD dwOutDatagrams;
    DWORD dwNumAddrs;
} MIB_UDPSTATS, *PMIB_UDPSTATS;

typedef struct {
    CHAR String[16];
} IP_ADDRESS_STRING;

typedef struct _IP_ADDR_STRING {
    struct _IP_ADDR_STRING *Next;
    IP_ADDRESS_STRING       IpAddress;
    IP_ADDRESS_STRING       IpMask;
    DWORD                   Context;
} IP_ADDR_STRING, *PIP_ADDR_STRING;

typedef struct _IP_ADAPTER_INFO {
    struct _IP_ADAPTER_INFO *Next;
    DWORD                    ComboIndex;
    CHAR                     AdapterName[MAX_ADAPTER_NAME_LENGTH + 4u];
    CHAR                     Description[MAX_ADAPTER_DESCRIPTION_LENGTH + 4u];
    UINT                     AddressLength;
    BYTE                     Address[MAX_ADAPTER_ADDRESS_LENGTH];
    DWORD                    Index;
    UINT                     Type;
    UINT                     DhcpEnabled;
    PIP_ADDR_STRING          CurrentIpAddress;
    IP_ADDR_STRING           IpAddressList;
    IP_ADDR_STRING           GatewayList;
    IP_ADDR_STRING           DhcpServer;
    BOOL                     HaveWins;
    IP_ADDR_STRING           PrimaryWinsServer;
    IP_ADDR_STRING           SecondaryWinsServer;
    time32_t                 LeaseObtained;
    time32_t                 LeaseExpires;
} IP_ADAPTER_INFO, *PIP_ADAPTER_INFO;

typedef struct {
    CHAR            HostName[MAX_HOSTNAME_LEN + 4u];
    CHAR            DomainName[MAX_DOMAIN_NAME_LEN + 4u];
    PIP_ADDR_STRING CurrentDnsServer;
    IP_ADDR_STRING  DnsServerList;
    UINT            NodeType;
    CHAR            ScopeId[MAX_SCOPE_ID_LEN + 4u];
    UINT            EnableRouting;
    UINT            EnableProxy;
    UINT            EnableDns;
} FIXED_INFO, *PFIXED_INFO;

typedef struct _LARGE_INTEGER_PAIR {
    ULONG LowPart;
    LONG  HighPart;
} FILETIME_PAIR;

/* ---- Freestanding byte and string helpers (zero imports) ---- */

__attribute__((visibility("hidden")))
void *memcpy(void *dst, const void *src, size_t n)
{
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n--) {
        *d++ = *s++;
    }
    return dst;
}

__attribute__((visibility("hidden")))
void *memset(void *dst, int c, size_t n)
{
    BYTE *d = (BYTE *)dst;
    BYTE v = (BYTE)c;
    while (n--) {
        *d++ = v;
    }
    return dst;
}

static void ip_zero(void *dst, size_t n)
{
    memset(dst, 0, n);
}

static void ip_copy(void *dst, const void *src, size_t n)
{
    memcpy(dst, src, n);
}

static size_t ip_strlen_a(const CHAR *s)
{
    size_t len = 0;
    while (s[len] != '\0') {
        len++;
    }
    return len;
}

static void ip_strcpy_n_a(CHAR *dst, const CHAR *src, size_t cap)
{
    size_t i = 0;
    if (cap == 0) {
        return;
    }
    while (i + 1u < cap && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

static void ip_strcpy_n_w_from_a(WCHAR *dst, const CHAR *src, size_t cap)
{
    size_t i = 0;
    if (cap == 0) {
        return;
    }
    while (i + 1u < cap && src[i] != '\0') {
        dst[i] = (WCHAR)(BYTE)src[i];
        i++;
    }
    dst[i] = 0;
}

static int ip_is_digit(BYTE c)
{
    return (c >= '0' && c <= '9');
}

static int ip_is_xdigit(BYTE c)
{
    return (c >= '0' && c <= '9') ||
           (c >= 'a' && c <= 'f') ||
           (c >= 'A' && c <= 'F');
}

static BYTE ip_hex_val(BYTE c)
{
    if (c >= '0' && c <= '9') return (BYTE)(c - '0');
    if (c >= 'a' && c <= 'f') return (BYTE)(c - 'a' + 10);
    return (BYTE)(c - 'A' + 10);
}

/* ---- Byte-order and IPv4 CIDR / subnet / checksum helpers ---- */

WASM_EXPORT DWORD iphlp_htonl(DWORD hostlong)
{
    return ((hostlong & 0x000000FFu) << 24) |
           ((hostlong & 0x0000FF00u) << 8)  |
           ((hostlong & 0x00FF0000u) >> 8)  |
           ((hostlong & 0xFF000000u) >> 24);
}

WASM_EXPORT DWORD iphlp_ntohl(DWORD netlong)
{
    return iphlp_htonl(netlong);
}

WASM_EXPORT WORD iphlp_htons(WORD hostshort)
{
    return (WORD)(((hostshort & 0x00FFu) << 8) |
                  ((hostshort & 0xFF00u) >> 8));
}

WASM_EXPORT WORD iphlp_ntohs(WORD netshort)
{
    return iphlp_htons(netshort);
}

WASM_EXPORT DWORD iphlp_cidr_to_mask(BYTE prefix_len)
{
    if (prefix_len == 0) {
        return 0u;
    }
    if (prefix_len >= 32) {
        return 0xFFFFFFFFu;
    }
    return iphlp_htonl(0xFFFFFFFFu << (32u - (DWORD)prefix_len));
}

WASM_EXPORT BOOL iphlp_is_valid_mask(DWORD net_mask)
{
    DWORD host = iphlp_ntohl(net_mask);
    DWORD inv = ~host;
    /* A contiguous mask has inverse of the form (2^k - 1). */
    return ((inv & (inv + 1u)) == 0u) ? TRUE : FALSE;
}

WASM_EXPORT INT iphlp_mask_to_cidr(DWORD net_mask)
{
    DWORD host;
    INT bits = 0;
    if (!iphlp_is_valid_mask(net_mask)) {
        return -1;
    }
    host = iphlp_ntohl(net_mask);
    while (host != 0u) {
        if ((host & 0x80000000u) == 0u) {
            return -1;
        }
        bits++;
        host <<= 1;
    }
    return bits;
}

WASM_EXPORT DWORD iphlp_network_addr(DWORD net_ip, DWORD net_mask)
{
    return net_ip & net_mask;
}

WASM_EXPORT DWORD iphlp_broadcast_addr(DWORD net_ip, DWORD net_mask)
{
    return (net_ip & net_mask) | (~net_mask);
}

WASM_EXPORT BOOL iphlp_in_subnet(DWORD net_ip, DWORD net_dest, DWORD net_mask)
{
    return ((net_ip & net_mask) == (net_dest & net_mask)) ? TRUE : FALSE;
}

/* RFC 1071 Internet checksum over arbitrary byte buffer. */
WASM_EXPORT WORD iphlp_ip_checksum(const BYTE *buf, DWORD len)
{
    DWORD sum = 0;
    DWORD i = 0;
    if (buf == NULL) {
        return 0;
    }
    while (i + 1u < len) {
        WORD w = (WORD)(((WORD)buf[i] << 8) | (WORD)buf[i + 1u]);
        sum += w;
        i += 2u;
    }
    if (i < len) {
        sum += (DWORD)((WORD)buf[i] << 8);
    }
    while ((sum >> 16) != 0u) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (WORD)(~sum & 0xFFFFu);
}

/* ---- Compare helpers ported from dll/compare.c ---- */

static LONG inet_cmp(DWORD a, DWORD b)
{
    DWORD ha = iphlp_ntohl(a);
    DWORD hb = iphlp_ntohl(b);
    if (ha < hb) return -1;
    if (ha > hb) return 1;
    return 0;
}

static LONG port_cmp(DWORD a, DWORD b)
{
    DWORD ha = iphlp_ntohs((WORD)(a & 0xFFFFu));
    DWORD hb = iphlp_ntohs((WORD)(b & 0xFFFFu));
    if (ha < hb) return -1;
    if (ha > hb) return 1;
    return 0;
}

static LONG dword_cmp(DWORD a, DWORD b)
{
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
}

static int compare_if_row(const MIB_IFROW *r1, const MIB_IFROW *r2)
{
    return (int)dword_cmp(r1->dwIndex, r2->dwIndex);
}

static int compare_ip_addr_row(const MIB_IPADDRROW *r1, const MIB_IPADDRROW *r2)
{
    return (int)inet_cmp(r1->dwAddr, r2->dwAddr);
}

static int compare_tcp_row(const MIB_TCPROW *r1, const MIB_TCPROW *r2)
{
    LONG res = inet_cmp(r1->dwLocalAddr, r2->dwLocalAddr);
    if (res != 0) return (int)res;
    res = port_cmp(r1->dwLocalPort, r2->dwLocalPort);
    if (res != 0) return (int)res;
    res = inet_cmp(r1->dwRemoteAddr, r2->dwRemoteAddr);
    if (res != 0) return (int)res;
    return (int)port_cmp(r1->dwRemotePort, r2->dwRemotePort);
}

static int compare_udp_row(const MIB_UDPROW *r1, const MIB_UDPROW *r2)
{
    LONG res = inet_cmp(r1->dwLocalAddr, r2->dwLocalAddr);
    if (res != 0) return (int)res;
    return (int)port_cmp(r1->dwLocalPort, r2->dwLocalPort);
}

static int compare_ip_net_row(const MIB_IPNETROW *r1, const MIB_IPNETROW *r2)
{
    LONG res = dword_cmp(r1->dwIndex, r2->dwIndex);
    if (res != 0) return (int)res;
    return (int)inet_cmp(r1->dwAddr, r2->dwAddr);
}

static int compare_ip_forward_row(const MIB_IPFORWARDROW *r1,
                                  const MIB_IPFORWARDROW *r2)
{
    LONG res = inet_cmp(r1->dwForwardDest, r2->dwForwardDest);
    if (res != 0) return (int)res;
    res = dword_cmp(r1->dwForwardProto, r2->dwForwardProto);
    if (res != 0) return (int)res;
    res = dword_cmp(r1->dwForwardPolicy, r2->dwForwardPolicy);
    if (res != 0) return (int)res;
    return (int)inet_cmp(r1->dwForwardNextHop, r2->dwForwardNextHop);
}

/* Generic in-place insertion sort for small static MIB pools. */
static void iphlp_sort(void *base, DWORD count, size_t elem_size,
                       int (*cmp)(const void *, const void *))
{
    BYTE tmp[1024];
    BYTE *arr = (BYTE *)base;
    DWORD i;
    if (elem_size > sizeof(tmp)) {
        return;
    }
    for (i = 1u; i < count; i++) {
        DWORD j = i;
        ip_copy(tmp, arr + (size_t)i * elem_size, elem_size);
        while (j > 0u && cmp(arr + (size_t)(j - 1u) * elem_size, tmp) > 0) {
            ip_copy(arr + (size_t)j * elem_size,
                    arr + (size_t)(j - 1u) * elem_size,
                    elem_size);
            j--;
        }
        ip_copy(arr + (size_t)j * elem_size, tmp, elem_size);
    }
}

static int cmp_if_v(const void *a, const void *b)
{
    return compare_if_row((const MIB_IFROW *)a, (const MIB_IFROW *)b);
}
static int cmp_addr_v(const void *a, const void *b)
{
    return compare_ip_addr_row((const MIB_IPADDRROW *)a, (const MIB_IPADDRROW *)b);
}
static int cmp_tcp_v(const void *a, const void *b)
{
    return compare_tcp_row((const MIB_TCPROW *)a, (const MIB_TCPROW *)b);
}
static int cmp_udp_v(const void *a, const void *b)
{
    return compare_udp_row((const MIB_UDPROW *)a, (const MIB_UDPROW *)b);
}
static int cmp_net_v(const void *a, const void *b)
{
    return compare_ip_net_row((const MIB_IPNETROW *)a, (const MIB_IPNETROW *)b);
}
static int cmp_fwd_v(const void *a, const void *b)
{
    return compare_ip_forward_row((const MIB_IPFORWARDROW *)a,
                                  (const MIB_IPFORWARDROW *)b);
}

/* ---- IPv4/IPv6 formatting and parsing (add2strt.h / str2addt.h) ---- */

static CHAR *fmt_uint_dec(CHAR *p, DWORD v)
{
    CHAR rev[16];
    INT n = 0;
    if (v == 0u) {
        *p++ = '0';
        return p;
    }
    while (v != 0u) {
        rev[n++] = (CHAR)('0' + (v % 10u));
        v /= 10u;
    }
    while (n > 0) {
        *p++ = rev[--n];
    }
    return p;
}

static CHAR *fmt_uint_hex(CHAR *p, DWORD v)
{
    static const CHAR hex[] = "0123456789abcdef";
    CHAR rev[8];
    INT n = 0;
    if (v == 0u) {
        *p++ = '0';
        return p;
    }
    while (v != 0u) {
        rev[n++] = hex[v & 0xFu];
        v >>= 4;
    }
    while (n > 0) {
        *p++ = rev[--n];
    }
    return p;
}

static CHAR *rtl_ipv4_to_str_raw(const IN_ADDR *addr, CHAR *s)
{
    const BYTE *b = (const BYTE *)addr;
    s = fmt_uint_dec(s, b[0]); *s++ = '.';
    s = fmt_uint_dec(s, b[1]); *s++ = '.';
    s = fmt_uint_dec(s, b[2]); *s++ = '.';
    s = fmt_uint_dec(s, b[3]);
    *s = '\0';
    return s;
}

static CHAR *rtl_ipv6_to_str_raw(const IN6_ADDR *addr, CHAR *s)
{
    WORD w[8];
    INT i;
    INT best_start = -1;
    INT best_len = 0;
    INT cur_start = -1;
    INT cur_len = 0;
    BOOL need_colon = FALSE;

    for (i = 0; i < 8; i++) {
        w[i] = (WORD)(((WORD)addr->s6_addr[i * 2] << 8) |
                      (WORD)addr->s6_addr[i * 2 + 1]);
    }

    /* Check for IPv4-mapped (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d). */
    if (w[0] == 0 && w[1] == 0 && w[2] == 0 && w[3] == 0 && w[4] == 0) {
        if (w[5] == 0xFFFFu) {
            IN_ADDR v4;
            ip_copy(&v4, &addr->s6_addr[12], 4);
            ip_copy(s, "::ffff:", 7);
            return rtl_ipv4_to_str_raw(&v4, s + 7);
        }
        if (w[5] == 0 && !(w[6] == 0 && (w[7] == 0 || w[7] == 1))) {
            IN_ADDR v4;
            ip_copy(&v4, &addr->s6_addr[12], 4);
            ip_copy(s, "::", 2);
            return rtl_ipv4_to_str_raw(&v4, s + 2);
        }
    }

    /* Find longest run of zero 16-bit groups (length >= 2). */
    for (i = 0; i < 8; i++) {
        if (w[i] == 0) {
            if (cur_start < 0) {
                cur_start = i;
                cur_len = 1;
            } else {
                cur_len++;
            }
            if (cur_len > best_len) {
                best_start = cur_start;
                best_len = cur_len;
            }
        } else {
            cur_start = -1;
            cur_len = 0;
        }
    }
    if (best_len < 2) {
        best_start = -1;
    }

    for (i = 0; i < 8; i++) {
        if (i == best_start) {
            *s++ = ':';
            *s++ = ':';
            i += best_len - 1;
            need_colon = FALSE;
            continue;
        }
        if (need_colon) {
            *s++ = ':';
        }
        s = fmt_uint_hex(s, w[i]);
        need_colon = TRUE;
    }
    *s = '\0';
    return s;
}

WASM_EXPORT NTSTATUS RtlIpv4AddressToStringExA(
    const IN_ADDR *Address,
    USHORT Port,
    CHAR *AddressString,
    ULONG *AddressStringLength)
{
    CHAR buf[INET_ADDRSTRLEN];
    CHAR *s = buf;
    ULONG len;

    if (Address == NULL || AddressString == NULL || AddressStringLength == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    s = rtl_ipv4_to_str_raw(Address, s);
    if (Port != 0u) {
        *s++ = ':';
        s = fmt_uint_dec(s, iphlp_ntohs(Port));
        *s = '\0';
    }
    len = (ULONG)(s - buf + 1);
    if (*AddressStringLength < len) {
        *AddressStringLength = len;
        return STATUS_INVALID_PARAMETER;
    }
    ip_copy(AddressString, buf, len);
    *AddressStringLength = len;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlIpv4AddressToStringExW(
    const IN_ADDR *Address,
    USHORT Port,
    WCHAR *AddressString,
    ULONG *AddressStringLength)
{
    CHAR buf[INET_ADDRSTRLEN];
    ULONG len = INET_ADDRSTRLEN;
    ULONG i;
    NTSTATUS st = RtlIpv4AddressToStringExA(Address, Port, buf, &len);
    if (st != STATUS_SUCCESS) {
        if (AddressStringLength != NULL) {
            *AddressStringLength = len;
        }
        return st;
    }
    if (AddressString == NULL || AddressStringLength == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (*AddressStringLength < len) {
        *AddressStringLength = len;
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < len; i++) {
        AddressString[i] = (WCHAR)(BYTE)buf[i];
    }
    *AddressStringLength = len;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlIpv6AddressToStringExA(
    const IN6_ADDR *Address,
    ULONG ScopeId,
    USHORT Port,
    CHAR *AddressString,
    ULONG *AddressStringLength)
{
    CHAR buf[INET6_ADDRSTRLEN];
    CHAR *s = buf;
    ULONG len;

    if (Address == NULL || AddressString == NULL || AddressStringLength == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (Port != 0u) {
        *s++ = '[';
    }
    s = rtl_ipv6_to_str_raw(Address, s);
    if (ScopeId != 0u) {
        *s++ = '%';
        s = fmt_uint_dec(s, ScopeId);
    }
    if (Port != 0u) {
        *s++ = ']';
        *s++ = ':';
        s = fmt_uint_dec(s, iphlp_ntohs(Port));
    }
    *s = '\0';
    len = (ULONG)(s - buf + 1);
    if (*AddressStringLength < len) {
        *AddressStringLength = len;
        return STATUS_INVALID_PARAMETER;
    }
    *AddressStringLength = len;
    ip_copy(AddressString, buf, len);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlIpv6AddressToStringExW(
    const IN6_ADDR *Address,
    ULONG ScopeId,
    USHORT Port,
    WCHAR *AddressString,
    ULONG *AddressStringLength)
{
    CHAR buf[INET6_ADDRSTRLEN];
    ULONG len = INET6_ADDRSTRLEN;
    ULONG i;
    NTSTATUS st = RtlIpv6AddressToStringExA(Address, ScopeId, Port, buf, &len);
    if (st != STATUS_SUCCESS) {
        if (AddressStringLength != NULL) {
            *AddressStringLength = len;
        }
        return st;
    }
    if (AddressString == NULL || AddressStringLength == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (*AddressStringLength < len) {
        *AddressStringLength = len;
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < len; i++) {
        AddressString[i] = (WCHAR)(BYTE)buf[i];
    }
    *AddressStringLength = len;
    return STATUS_SUCCESS;
}

static NTSTATUS parse_ipv4_core(const CHAR *s, BOOL strict,
                                const CHAR **terminator, IN_ADDR *addr)
{
    DWORD parts[4];
    INT n = 0;
    BYTE *out = (BYTE *)addr;

    for (;;) {
        DWORD val = 0;
        DWORD base = 10;
        INT digits = 0;

        if (*s == '0') {
            if (!strict && (s[1] == 'x' || s[1] == 'X')) {
                base = 16;
                s += 2;
            } else if (!strict && ip_is_digit((BYTE)s[1])) {
                base = 8;
                s++;
            } else {
                s++;
                digits = 1;
            }
        }
        while (*s != '\0') {
            BYTE c = (BYTE)*s;
            DWORD d;
            if (ip_is_digit(c)) {
                d = (DWORD)(c - '0');
                if (d >= base) {
                    break;
                }
            } else if (base == 16 && ip_is_xdigit(c)) {
                d = ip_hex_val(c);
            } else {
                break;
            }
            if (strict && digits == 1 && val == 0) {
                return STATUS_INVALID_PARAMETER;
            }
            val = val * base + d;
            if (val > 0xFFFFFFFFu) {
                return STATUS_INVALID_PARAMETER;
            }
            s++;
            digits++;
        }
        if (digits == 0) {
            return STATUS_INVALID_PARAMETER;
        }
        if (n >= 4) {
            return STATUS_INVALID_PARAMETER;
        }
        parts[n++] = val;
        if (*s == '.') {
            if (n >= 4) {
                return STATUS_INVALID_PARAMETER;
            }
            s++;
            continue;
        }
        break;
    }

    if (strict && n != 4) {
        return STATUS_INVALID_PARAMETER;
    }

    switch (n) {
        case 1:
            out[0] = (BYTE)((parts[0] >> 24) & 0xFFu);
            out[1] = (BYTE)((parts[0] >> 16) & 0xFFu);
            out[2] = (BYTE)((parts[0] >> 8) & 0xFFu);
            out[3] = (BYTE)(parts[0] & 0xFFu);
            break;
        case 2:
            if (parts[0] > 0xFFu || parts[1] > 0xFFFFFFu) {
                return STATUS_INVALID_PARAMETER;
            }
            out[0] = (BYTE)parts[0];
            out[1] = (BYTE)((parts[1] >> 16) & 0xFFu);
            out[2] = (BYTE)((parts[1] >> 8) & 0xFFu);
            out[3] = (BYTE)(parts[1] & 0xFFu);
            break;
        case 3:
            if (parts[0] > 0xFFu || parts[1] > 0xFFu || parts[2] > 0xFFFFu) {
                return STATUS_INVALID_PARAMETER;
            }
            out[0] = (BYTE)parts[0];
            out[1] = (BYTE)parts[1];
            out[2] = (BYTE)((parts[2] >> 8) & 0xFFu);
            out[3] = (BYTE)(parts[2] & 0xFFu);
            break;
        case 4:
            if (parts[0] > 0xFFu || parts[1] > 0xFFu ||
                parts[2] > 0xFFu || parts[3] > 0xFFu) {
                return STATUS_INVALID_PARAMETER;
            }
            out[0] = (BYTE)parts[0];
            out[1] = (BYTE)parts[1];
            out[2] = (BYTE)parts[2];
            out[3] = (BYTE)parts[3];
            break;
        default:
            return STATUS_INVALID_PARAMETER;
    }

    *terminator = s;
    return STATUS_SUCCESS;
}

static NTSTATUS parse_port_suffix(const CHAR *s, USHORT *out_net_port)
{
    DWORD temp = 0;
    DWORD base = 10;
    if (*s == '0') {
        base = 8;
        s++;
        if (*s == 'x' || *s == 'X') {
            base = 16;
            s++;
        }
    }
    while (*s != '\0') {
        BYTE c = (BYTE)*s;
        if (ip_is_digit(c) && (DWORD)(c - '0') < base) {
            temp = temp * base + (DWORD)(c - '0');
        } else if (base == 16 && ip_is_xdigit(c)) {
            temp = (temp << 4) + ip_hex_val(c);
        } else {
            return STATUS_INVALID_PARAMETER;
        }
        if (temp > 0xFFFFu) {
            return STATUS_INVALID_PARAMETER;
        }
        s++;
    }
    *out_net_port = iphlp_htons((WORD)temp);
    return STATUS_SUCCESS;
}

static NTSTATUS parse_ipv6_core(const CHAR *s, const CHAR **terminator,
                                IN6_ADDR *addr)
{
    WORD words[8];
    INT n = 0;
    INT dcolon = -1;
    INT i;

    ip_zero(words, sizeof(words));

    if (s[0] == ':' && s[1] == ':') {
        dcolon = 0;
        s += 2;
    }

    while (*s != '\0' && *s != '%' && *s != ']') {
        const CHAR *group_start = s;
        DWORD val = 0;
        INT digits = 0;

        if (n >= 8) {
            return STATUS_INVALID_PARAMETER;
        }
        while (ip_is_xdigit((BYTE)*s)) {
            val = (val << 4) + ip_hex_val((BYTE)*s);
            if (val > 0xFFFFu) {
                return STATUS_INVALID_PARAMETER;
            }
            s++;
            digits++;
        }
        if (*s == '.' && n <= 6) {
            IN_ADDR v4;
            const CHAR *v4_end = NULL;
            if (parse_ipv4_core(group_start, TRUE, &v4_end, &v4) != STATUS_SUCCESS) {
                return STATUS_INVALID_PARAMETER;
            }
            words[n++] = (WORD)(((WORD)v4.S_un.S_un_b.s_b1 << 8) |
                                (WORD)v4.S_un.S_un_b.s_b2);
            words[n++] = (WORD)(((WORD)v4.S_un.S_un_b.s_b3 << 8) |
                                (WORD)v4.S_un.S_un_b.s_b4);
            s = v4_end;
            break;
        }
        if (digits == 0) {
            break;
        }
        words[n++] = (WORD)val;
        if (*s == ':') {
            if (s[1] == ':') {
                if (dcolon >= 0) {
                    return STATUS_INVALID_PARAMETER;
                }
                dcolon = n;
                s += 2;
            } else {
                s++;
            }
        } else {
            break;
        }
    }

    if (dcolon >= 0) {
        INT tail = n - dcolon;
        INT zeros = 8 - n;
        if (zeros < 0) {
            return STATUS_INVALID_PARAMETER;
        }
        for (i = tail - 1; i >= 0; i--) {
            words[dcolon + zeros + i] = words[dcolon + i];
        }
        for (i = 0; i < zeros; i++) {
            words[dcolon + i] = 0;
        }
    } else if (n != 8) {
        return STATUS_INVALID_PARAMETER;
    }

    for (i = 0; i < 8; i++) {
        addr->s6_addr[i * 2]     = (BYTE)((words[i] >> 8) & 0xFFu);
        addr->s6_addr[i * 2 + 1] = (BYTE)(words[i] & 0xFFu);
    }

    *terminator = s;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlIpv4StringToAddressExA(
    const CHAR *AddressString,
    BOOL Strict,
    IN_ADDR *Address,
    USHORT *Port)
{
    const CHAR *term = NULL;
    USHORT net_port = 0;

    if (AddressString == NULL || Address == NULL || Port == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (parse_ipv4_core(AddressString, Strict, &term, Address) != STATUS_SUCCESS) {
        return STATUS_INVALID_PARAMETER;
    }
    if (Address->S_un.S_addr == INADDR_NONE) {
        return STATUS_INVALID_PARAMETER;
    }
    if (*term == ':') {
        if (parse_port_suffix(term + 1, &net_port) != STATUS_SUCCESS) {
            return STATUS_INVALID_PARAMETER;
        }
    } else if (*term != '\0') {
        return STATUS_INVALID_PARAMETER;
    }
    *Port = net_port;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlIpv4StringToAddressExW(
    const WCHAR *AddressString,
    BOOL Strict,
    IN_ADDR *Address,
    USHORT *Port)
{
    CHAR buf[INET_ADDRSTRLEN + 16u];
    ULONG i = 0;
    if (AddressString == NULL || Address == NULL || Port == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    while (i + 1u < sizeof(buf) && AddressString[i] != 0) {
        if (AddressString[i] > 127u) {
            return STATUS_INVALID_PARAMETER;
        }
        buf[i] = (CHAR)AddressString[i];
        i++;
    }
    buf[i] = '\0';
    return RtlIpv4StringToAddressExA(buf, Strict, Address, Port);
}

WASM_EXPORT NTSTATUS RtlIpv6StringToAddressExA(
    const CHAR *AddressString,
    IN6_ADDR *Address,
    ULONG *ScopeId,
    USHORT *Port)
{
    const CHAR *term = NULL;
    ULONG temp_scope = 0;
    USHORT temp_port = 0;
    BOOL expect_brace = FALSE;

    if (AddressString == NULL || Address == NULL ||
        ScopeId == NULL || Port == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (*AddressString == '[') {
        expect_brace = TRUE;
        AddressString++;
    }
    if (parse_ipv6_core(AddressString, &term, Address) != STATUS_SUCCESS) {
        return STATUS_INVALID_PARAMETER;
    }
    if (*term == '%') {
        term++;
        if (!ip_is_digit((BYTE)*term)) {
            return STATUS_INVALID_PARAMETER;
        }
        while (*term != '\0' && *term != ']') {
            if (!ip_is_digit((BYTE)*term)) {
                return STATUS_INVALID_PARAMETER;
            }
            temp_scope = temp_scope * 10u + (ULONG)(*term - '0');
            term++;
        }
    }
    if (*term == ']') {
        if (!expect_brace) {
            return STATUS_INVALID_PARAMETER;
        }
        expect_brace = FALSE;
        term++;
        if (*term == ':') {
            if (parse_port_suffix(term + 1, &temp_port) != STATUS_SUCCESS) {
                return STATUS_INVALID_PARAMETER;
            }
            while (*term != '\0') {
                term++;
            }
        }
    }
    if (*term != '\0' || expect_brace) {
        return STATUS_INVALID_PARAMETER;
    }
    *ScopeId = temp_scope;
    *Port = temp_port;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlIpv6StringToAddressExW(
    const WCHAR *AddressString,
    IN6_ADDR *Address,
    ULONG *ScopeId,
    USHORT *Port)
{
    CHAR buf[INET6_ADDRSTRLEN + 16u];
    ULONG i = 0;
    if (AddressString == NULL || Address == NULL ||
        ScopeId == NULL || Port == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    while (i + 1u < sizeof(buf) && AddressString[i] != 0) {
        if (AddressString[i] > 127u) {
            return STATUS_INVALID_PARAMETER;
        }
        buf[i] = (CHAR)AddressString[i];
        i++;
    }
    buf[i] = '\0';
    return RtlIpv6StringToAddressExA(buf, Address, ScopeId, Port);
}

/* ---- ErrorTable and GetIpErrorString (dll/error.c, localmsg.mc) ---- */

typedef struct {
    IP_STATUS   Error;
    const CHAR *Message;
} IP_ERROR_ENTRY;

static const IP_ERROR_ENTRY g_error_table[] = {
    { IP_BUF_TOO_SMALL,            "Buffer too small." },
    { IP_DEST_NO_ROUTE,            "No route to destination." },
    { IP_DEST_PROHIBITED,          "Communication prohibited." },
    { IP_DEST_SCOPE_MISMATCH,      "Source address scope too small." },
    { IP_DEST_ADDR_UNREACHABLE,    "Destination address unreachable." },
    { IP_DEST_PORT_UNREACHABLE,    "Destination port unreachable." },
    { IP_DEST_UNREACHABLE,         "Destination unreachable." },
    { IP_NO_RESOURCES,             "No resources." },
    { IP_BAD_OPTION,               "Bad option." },
    { IP_HW_ERROR,                 "Hardware error." },
    { IP_PACKET_TOO_BIG,           "Packet too big and can't fragment." },
    { IP_REQ_TIMED_OUT,            "Request timed out." },
    { IP_BAD_REQ,                  "Bad request." },
    { IP_BAD_ROUTE,                "Invalid source route specified." },
    { IP_HOP_LIMIT_EXCEEDED,       "Hop limit exceeded." },
    { IP_REASSEMBLY_TIME_EXCEEDED, "Reassembly time exceeded." },
    { IP_PARAMETER_PROBLEM,        "Parameter problem." },
    { IP_OPTION_TOO_BIG,           "Option too large." },
    { IP_BAD_DESTINATION,          "Invalid destination." },
    { IP_TIME_EXCEEDED,            "Time exceeded." },
    { IP_BAD_HEADER,               "Invalid field in header." },
    { IP_UNRECOGNIZED_NEXT_HEADER, "Unrecognized next header value." },
    { IP_ICMP_ERROR,               "ICMP error." },
    { IP_GENERAL_FAILURE,          "General failure." }
};

WASM_EXPORT DWORD GetIpErrorString(IP_STATUS ErrorCode, WCHAR *Buffer, DWORD *Size)
{
    size_t i;
    size_t count = sizeof(g_error_table) / sizeof(g_error_table[0]);
    const CHAR *msg = g_error_table[count - 1].Message;
    DWORD len;

    if (Size == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < count; i++) {
        if (g_error_table[i].Error == ErrorCode) {
            msg = g_error_table[i].Message;
            break;
        }
    }
    len = (DWORD)ip_strlen_a(msg);
    if (*Size < len || Buffer == NULL) {
        *Size = len;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    ip_strcpy_n_w_from_a(Buffer, msg, (size_t)len + 1u);
    return NO_ERROR;
}

/* ---- Static MIB pools ---- */

#define MAX_IF_ENTRIES      16u
#define MAX_IPADDR_ENTRIES  32u
#define MAX_ROUTE_ENTRIES   64u
#define MAX_ARP_ENTRIES     64u
#define MAX_TCP_ENTRIES     64u
#define MAX_UDP_ENTRIES     64u
#define MAX_ADAPTER_ENTRIES 16u

typedef struct {
    CHAR  name[MAX_ADAPTER_NAME_LENGTH + 4u];
    CHAR  desc[MAX_ADAPTER_DESCRIPTION_LENGTH + 4u];
    UINT  addr_len;
    BYTE  addr[MAX_ADAPTER_ADDRESS_LENGTH];
    DWORD index;
    UINT  type;
    UINT  dhcp_enabled;
    DWORD ip_addr;
    DWORD ip_mask;
    DWORD gateway;
    DWORD dhcp_server;
    BOOL  have_wins;
    DWORD primary_wins;
    DWORD secondary_wins;
    time32_t lease_obtained;
    time32_t lease_expires;
} ADAPTER_SLOT;

static BOOL             g_initialized = FALSE;

static MIB_IFROW        g_if_rows[MAX_IF_ENTRIES];
static DWORD            g_if_count = 0;

static MIB_IPADDRROW    g_addr_rows[MAX_IPADDR_ENTRIES];
static DWORD            g_addr_contexts[MAX_IPADDR_ENTRIES];
static DWORD            g_next_context = 1u;
static DWORD            g_addr_count = 0;

static MIB_IPFORWARDROW g_route_rows[MAX_ROUTE_ENTRIES];
static DWORD            g_route_count = 0;

static MIB_IPNETROW     g_arp_rows[MAX_ARP_ENTRIES];
static DWORD            g_arp_count = 0;

static MIB_TCPROW       g_tcp_rows[MAX_TCP_ENTRIES];
static DWORD            g_tcp_count = 0;

static MIB_UDPROW       g_udp_rows[MAX_UDP_ENTRIES];
static DWORD            g_udp_count = 0;

static ADAPTER_SLOT     g_adapters[MAX_ADAPTER_ENTRIES];
static DWORD            g_adapter_count = 0;

static MIB_IPSTATS      g_ip_stats;
static MIB_TCPSTATS     g_tcp_stats;
static MIB_UDPSTATS     g_udp_stats;

static CHAR             g_host_name[MAX_HOSTNAME_LEN + 4u];
static CHAR             g_domain_name[MAX_DOMAIN_NAME_LEN + 4u];
static CHAR             g_scope_id[MAX_SCOPE_ID_LEN + 4u];
static DWORD            g_dns_server = 0;
static UINT             g_node_type = HYBRID_NODETYPE;
static UINT             g_enable_routing = 0;
static UINT             g_enable_proxy = 0;
static UINT             g_enable_dns = 0;

/* Scratch buffer exported for JS wasm interop without hardcoded addresses. */
static BYTE             g_scratch[8192];

WASM_EXPORT BYTE *iphlp_scratch_ptr(void)
{
    return g_scratch;
}

WASM_EXPORT DWORD iphlp_scratch_size(void)
{
    return (DWORD)sizeof(g_scratch);
}

static void ip_to_string_buf(DWORD net_addr, CHAR out[16])
{
    IN_ADDR a;
    a.S_un.S_addr = net_addr;
    rtl_ipv4_to_str_raw(&a, out);
}

WASM_EXPORT void iphlp_reset(void)
{
    ip_zero(g_if_rows, sizeof(g_if_rows));
    g_if_count = 0;
    ip_zero(g_addr_rows, sizeof(g_addr_rows));
    ip_zero(g_addr_contexts, sizeof(g_addr_contexts));
    g_next_context = 1u;
    g_addr_count = 0;
    ip_zero(g_route_rows, sizeof(g_route_rows));
    g_route_count = 0;
    ip_zero(g_arp_rows, sizeof(g_arp_rows));
    g_arp_count = 0;
    ip_zero(g_tcp_rows, sizeof(g_tcp_rows));
    g_tcp_count = 0;
    ip_zero(g_udp_rows, sizeof(g_udp_rows));
    g_udp_count = 0;
    ip_zero(g_adapters, sizeof(g_adapters));
    g_adapter_count = 0;

    ip_zero(&g_ip_stats, sizeof(g_ip_stats));
    g_ip_stats.dwForwarding = MIB_IP_NOT_FORWARDING;
    g_ip_stats.dwDefaultTTL = 128u;
    g_ip_stats.dwReasmTimeout = 60u;

    ip_zero(&g_tcp_stats, sizeof(g_tcp_stats));
    g_tcp_stats.dwRtoAlgorithm = MIB_TCP_RTO_VANJ;
    g_tcp_stats.dwRtoMin = 300u;
    g_tcp_stats.dwRtoMax = 120000u;
    g_tcp_stats.dwMaxConn = MIB_TCP_MAXCONN_DYNAMIC;

    ip_zero(&g_udp_stats, sizeof(g_udp_stats));

    ip_zero(g_host_name, sizeof(g_host_name));
    ip_zero(g_domain_name, sizeof(g_domain_name));
    ip_zero(g_scope_id, sizeof(g_scope_id));
    g_dns_server = 0;
    g_node_type = HYBRID_NODETYPE;
    g_enable_routing = 0;
    g_enable_proxy = 0;
    g_enable_dns = 0;

    g_initialized = TRUE;
}

static void ensure_initialized(void)
{
    MIB_IFROW *ifr;
    MIB_IPADDRROW *adr;
    MIB_IPFORWARDROW *rt;
    ADAPTER_SLOT *ad;
    const BYTE mac[6] = { 0x52, 0x54, 0x00, 0x12, 0x34, 0x56 };

    if (g_initialized) {
        return;
    }
    iphlp_reset();

    /* Default interface 1: software loopback (127.0.0.1/8). */
    ifr = &g_if_rows[g_if_count++];
    ip_strcpy_n_w_from_a(ifr->wszName, "\\DEVICE\\TCPIP_{LOOPBACK}",
                         MAX_INTERFACE_NAME_LEN);
    ifr->dwIndex = 1u;
    ifr->dwType = IF_TYPE_SOFTWARE_LOOPBACK;
    ifr->dwMtu = 1520u;
    ifr->dwSpeed = 10000000u;
    ifr->dwAdminStatus = MIB_IF_ADMIN_STATUS_UP;
    ifr->dwOperStatus = MIB_IF_OPER_STATUS_OPERATIONAL;
    ip_strcpy_n_a((CHAR *)ifr->bDescr, "MS TCP Loopback interface",
                  MAXLEN_IFDESCR);
    ifr->dwDescrLen = (DWORD)ip_strlen_a((const CHAR *)ifr->bDescr) + 1u;

    /* Default interface 2: Ethernet adapter (10.0.2.15/24, gw 10.0.2.2). */
    ifr = &g_if_rows[g_if_count++];
    ip_strcpy_n_w_from_a(ifr->wszName,
                         "\\DEVICE\\TCPIP_{00000000-0000-0000-0000-000000000001}",
                         MAX_INTERFACE_NAME_LEN);
    ifr->dwIndex = 2u;
    ifr->dwType = IF_TYPE_ETHERNET_CSMACD;
    ifr->dwMtu = 1500u;
    ifr->dwSpeed = 100000000u;
    ifr->dwPhysAddrLen = 6u;
    ip_copy(ifr->bPhysAddr, mac, 6);
    ifr->dwAdminStatus = MIB_IF_ADMIN_STATUS_UP;
    ifr->dwOperStatus = MIB_IF_OPER_STATUS_OPERATIONAL;
    ip_strcpy_n_a((CHAR *)ifr->bDescr, "vibeOS Virtual Ethernet Adapter",
                  MAXLEN_IFDESCR);
    ifr->dwDescrLen = (DWORD)ip_strlen_a((const CHAR *)ifr->bDescr) + 1u;

    /* IP addresses: 127.0.0.1/8 (if 1) and 10.0.2.15/24 (if 2). */
    adr = &g_addr_rows[g_addr_count];
    adr->dwAddr = LOOPBACK_ADDR;
    adr->dwIndex = 1u;
    adr->dwMask = 0x000000FFu;
    adr->dwBCastAddr = 1u;
    adr->dwReasmSize = 65535u;
    adr->wType = MIB_IPADDR_PRIMARY;
    g_addr_contexts[g_addr_count++] = g_next_context++;

    adr = &g_addr_rows[g_addr_count];
    adr->dwAddr = 0x0F02000Au;  /* 10.0.2.15 */
    adr->dwIndex = 2u;
    adr->dwMask = 0x00FFFFFFu;  /* 255.255.255.0 */
    adr->dwBCastAddr = 1u;
    adr->dwReasmSize = 65535u;
    adr->wType = MIB_IPADDR_PRIMARY | MIB_IPADDR_DYNAMIC;
    g_addr_contexts[g_addr_count++] = g_next_context++;

    /* Routes: default 0.0.0.0/0 -> 10.0.2.2, 10.0.2.0/24 direct, 127.0.0.0/8 direct. */
    rt = &g_route_rows[g_route_count++];
    rt->dwForwardDest = 0u;
    rt->dwForwardMask = 0u;
    rt->dwForwardNextHop = 0x0202000Au; /* 10.0.2.2 */
    rt->dwForwardIfIndex = 2u;
    rt->dwForwardType = MIB_IPROUTE_TYPE_INDIRECT;
    rt->dwForwardProto = MIB_IPPROTO_NETMGMT;
    rt->dwForwardMetric1 = 20u;

    rt = &g_route_rows[g_route_count++];
    rt->dwForwardDest = 0x0002000Au;    /* 10.0.2.0 */
    rt->dwForwardMask = 0x00FFFFFFu;    /* 255.255.255.0 */
    rt->dwForwardNextHop = 0x0F02000Au; /* 10.0.2.15 */
    rt->dwForwardIfIndex = 2u;
    rt->dwForwardType = MIB_IPROUTE_TYPE_DIRECT;
    rt->dwForwardProto = MIB_IPPROTO_LOCAL;
    rt->dwForwardMetric1 = 10u;

    rt = &g_route_rows[g_route_count++];
    rt->dwForwardDest = 0x0000007Fu;    /* 127.0.0.0 */
    rt->dwForwardMask = 0x000000FFu;    /* 255.0.0.0 */
    rt->dwForwardNextHop = LOOPBACK_ADDR;
    rt->dwForwardIfIndex = 1u;
    rt->dwForwardType = MIB_IPROUTE_TYPE_DIRECT;
    rt->dwForwardProto = MIB_IPPROTO_LOCAL;
    rt->dwForwardMetric1 = 1u;

    /* Default adapter entry matching interface 2. */
    ad = &g_adapters[g_adapter_count++];
    ip_strcpy_n_a(ad->name, "{00000000-0000-0000-0000-000000000001}",
                  sizeof(ad->name));
    ip_strcpy_n_a(ad->desc, "vibeOS Virtual Ethernet Adapter",
                  sizeof(ad->desc));
    ad->addr_len = 6u;
    ip_copy(ad->addr, mac, 6);
    ad->index = 2u;
    ad->type = IF_TYPE_ETHERNET_CSMACD;
    ad->dhcp_enabled = 1u;
    ad->ip_addr = 0x0F02000Au;
    ad->ip_mask = 0x00FFFFFFu;
    ad->gateway = 0x0202000Au;
    ad->dhcp_server = 0x0202000Au;

    /* Default FIXED_INFO network params. */
    ip_strcpy_n_a(g_host_name, "vibeos", sizeof(g_host_name));
    ip_strcpy_n_a(g_domain_name, "local", sizeof(g_domain_name));
    g_dns_server = 0x0302000Au; /* 10.0.2.3 */
    g_node_type = HYBRID_NODETYPE;
}

/* ---- Helpers to seed/update static pools for tests and integration ---- */

WASM_EXPORT DWORD iphlp_add_if_entry(const MIB_IFROW *pIfRow)
{
    ensure_initialized();
    if (pIfRow == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (g_if_count >= MAX_IF_ENTRIES) {
        return ERROR_OUTOFMEMORY;
    }
    g_if_rows[g_if_count++] = *pIfRow;
    return NO_ERROR;
}

WASM_EXPORT DWORD iphlp_add_tcp_entry(const MIB_TCPROW *pTcpRow)
{
    ensure_initialized();
    if (pTcpRow == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (g_tcp_count >= MAX_TCP_ENTRIES) {
        return ERROR_OUTOFMEMORY;
    }
    g_tcp_rows[g_tcp_count++] = *pTcpRow;
    if (pTcpRow->dwState == MIB_TCP_STATE_ESTAB) {
        g_tcp_stats.dwCurrEstab++;
    }
    return NO_ERROR;
}

WASM_EXPORT DWORD iphlp_add_udp_entry(const MIB_UDPROW *pUdpRow)
{
    ensure_initialized();
    if (pUdpRow == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (g_udp_count >= MAX_UDP_ENTRIES) {
        return ERROR_OUTOFMEMORY;
    }
    g_udp_rows[g_udp_count++] = *pUdpRow;
    return NO_ERROR;
}

WASM_EXPORT DWORD iphlp_set_network_params(const CHAR *host_name,
                                           const CHAR *domain_name,
                                           DWORD dns_net_addr,
                                           UINT node_type)
{
    ensure_initialized();
    if (host_name != NULL) {
        ip_strcpy_n_a(g_host_name, host_name, sizeof(g_host_name));
    }
    if (domain_name != NULL) {
        ip_strcpy_n_a(g_domain_name, domain_name, sizeof(g_domain_name));
    }
    g_dns_server = dns_net_addr;
    g_node_type = node_type;
    return NO_ERROR;
}

/* ---- Interface / Adapter APIs ---- */

WASM_EXPORT DWORD GetNumberOfInterfaces(DWORD *pdwNumIf)
{
    ensure_initialized();
    if (pdwNumIf == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    *pdwNumIf = g_if_count;
    return NO_ERROR;
}

WASM_EXPORT DWORD GetFriendlyIfIndex(DWORD IfIndex)
{
    return IfIndex & 0x00FFFFFFu;
}

WASM_EXPORT DWORD GetIfEntry(MIB_IFROW *pIfRow)
{
    DWORD i;
    ensure_initialized();
    if (pIfRow == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < g_if_count; i++) {
        if (g_if_rows[i].dwIndex == pIfRow->dwIndex) {
            *pIfRow = g_if_rows[i];
            return NO_ERROR;
        }
    }
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD SetIfEntry(const MIB_IFROW *pIfRow)
{
    DWORD i;
    ensure_initialized();
    if (pIfRow == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < g_if_count; i++) {
        if (g_if_rows[i].dwIndex == pIfRow->dwIndex) {
            g_if_rows[i].dwAdminStatus = pIfRow->dwAdminStatus;
            return NO_ERROR;
        }
    }
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD GetIfTable(MIB_IFTABLE *pIfTable, ULONG *pdwSize, BOOL bOrder)
{
    ULONG needed;
    ensure_initialized();
    if (pdwSize == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    needed = (ULONG)(offsetof(MIB_IFTABLE, table) +
                     g_if_count * sizeof(MIB_IFROW));
    if (pIfTable == NULL || *pdwSize < needed) {
        *pdwSize = needed;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    pIfTable->dwNumEntries = g_if_count;
    if (g_if_count > 0u) {
        ip_copy(pIfTable->table, g_if_rows, g_if_count * sizeof(MIB_IFROW));
        if (bOrder) {
            iphlp_sort(pIfTable->table, g_if_count, sizeof(MIB_IFROW), cmp_if_v);
        }
    }
    *pdwSize = needed;
    return NO_ERROR;
}

WASM_EXPORT DWORD GetIpAddrTable(MIB_IPADDRTABLE *pIpAddrTable,
                                 ULONG *pdwSize, BOOL bOrder)
{
    ULONG needed;
    ensure_initialized();
    if (pdwSize == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    needed = (ULONG)(offsetof(MIB_IPADDRTABLE, table) +
                     g_addr_count * sizeof(MIB_IPADDRROW));
    if (pIpAddrTable == NULL || *pdwSize < needed) {
        *pdwSize = needed;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    pIpAddrTable->dwNumEntries = g_addr_count;
    if (g_addr_count > 0u) {
        ip_copy(pIpAddrTable->table, g_addr_rows,
                g_addr_count * sizeof(MIB_IPADDRROW));
        if (bOrder) {
            iphlp_sort(pIpAddrTable->table, g_addr_count,
                       sizeof(MIB_IPADDRROW), cmp_addr_v);
        }
    }
    *pdwSize = needed;
    return NO_ERROR;
}

WASM_EXPORT DWORD IsLocalAddress(IPAddr InAddress)
{
    DWORD i;
    ensure_initialized();
    if (InAddress == LOOPBACK_ADDR) {
        return NO_ERROR;
    }
    for (i = 0; i < g_addr_count; i++) {
        if (g_addr_rows[i].dwAddr == InAddress) {
            return NO_ERROR;
        }
    }
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD AddIPAddress(IPAddr Address, DWORD IpMask, DWORD IfIndex,
                               ULONG *NTEContext, ULONG *NTEInstance)
{
    DWORD i;
    DWORD ctx;
    ensure_initialized();
    if (NTEContext == NULL || NTEInstance == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!iphlp_is_valid_mask(IpMask)) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < g_addr_count; i++) {
        if (g_addr_rows[i].dwAddr == Address) {
            return ERROR_ALREADY_EXISTS;
        }
    }
    if (g_addr_count >= MAX_IPADDR_ENTRIES) {
        return ERROR_OUTOFMEMORY;
    }
    ctx = g_next_context++;
    g_addr_rows[g_addr_count].dwAddr = Address;
    g_addr_rows[g_addr_count].dwIndex = IfIndex;
    g_addr_rows[g_addr_count].dwMask = IpMask;
    g_addr_rows[g_addr_count].dwBCastAddr = 1u;
    g_addr_rows[g_addr_count].dwReasmSize = 65535u;
    g_addr_rows[g_addr_count].unused1 = 0;
    g_addr_rows[g_addr_count].wType = MIB_IPADDR_DYNAMIC;
    g_addr_contexts[g_addr_count] = ctx;
    g_addr_count++;
    *NTEContext = ctx;
    *NTEInstance = ctx;
    return NO_ERROR;
}

WASM_EXPORT DWORD DeleteIPAddress(ULONG NTEContext)
{
    DWORD i;
    ensure_initialized();
    for (i = 0; i < g_addr_count; i++) {
        if (g_addr_contexts[i] == NTEContext) {
            if (i + 1u < g_addr_count) {
                g_addr_rows[i] = g_addr_rows[g_addr_count - 1u];
                g_addr_contexts[i] = g_addr_contexts[g_addr_count - 1u];
            }
            g_addr_count--;
            return NO_ERROR;
        }
    }
    return ERROR_INVALID_PARAMETER;
}

WASM_EXPORT DWORD GetAdaptersInfo(PIP_ADAPTER_INFO pAdapterInfo,
                                  ULONG *pOutBufLen)
{
    ULONG needed;
    DWORD i;
    ensure_initialized();
    if (pOutBufLen == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (g_adapter_count == 0u) {
        return ERROR_NO_DATA;
    }
    needed = (ULONG)(g_adapter_count * sizeof(IP_ADAPTER_INFO));
    if (pAdapterInfo == NULL || *pOutBufLen < needed) {
        *pOutBufLen = needed;
        return ERROR_BUFFER_OVERFLOW;
    }
    ip_zero(pAdapterInfo, needed);
    for (i = 0; i < g_adapter_count; i++) {
        PIP_ADAPTER_INFO dst = &pAdapterInfo[i];
        const ADAPTER_SLOT *src = &g_adapters[i];
        dst->Next = (i + 1u < g_adapter_count) ? &pAdapterInfo[i + 1u] : NULL;
        dst->ComboIndex = 0;
        ip_strcpy_n_a(dst->AdapterName, src->name, sizeof(dst->AdapterName));
        ip_strcpy_n_a(dst->Description, src->desc, sizeof(dst->Description));
        dst->AddressLength = src->addr_len;
        ip_copy(dst->Address, src->addr, MAX_ADAPTER_ADDRESS_LENGTH);
        dst->Index = src->index;
        dst->Type = src->type;
        dst->DhcpEnabled = src->dhcp_enabled;
        dst->CurrentIpAddress = &dst->IpAddressList;
        ip_to_string_buf(src->ip_addr, dst->IpAddressList.IpAddress.String);
        ip_to_string_buf(src->ip_mask, dst->IpAddressList.IpMask.String);
        ip_to_string_buf(src->gateway, dst->GatewayList.IpAddress.String);
        ip_to_string_buf(src->dhcp_server, dst->DhcpServer.IpAddress.String);
        dst->HaveWins = src->have_wins;
        if (src->have_wins) {
            ip_to_string_buf(src->primary_wins,
                             dst->PrimaryWinsServer.IpAddress.String);
            ip_to_string_buf(src->secondary_wins,
                             dst->SecondaryWinsServer.IpAddress.String);
        }
        dst->LeaseObtained = src->lease_obtained;
        dst->LeaseExpires = src->lease_expires;
    }
    *pOutBufLen = needed;
    return NO_ERROR;
}

WASM_EXPORT DWORD GetNetworkParams(PFIXED_INFO pFixedInfo, ULONG *pOutBufLen)
{
    ULONG needed = (ULONG)sizeof(FIXED_INFO);
    ensure_initialized();
    if (pOutBufLen == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pFixedInfo == NULL || *pOutBufLen < needed) {
        *pOutBufLen = needed;
        return ERROR_BUFFER_OVERFLOW;
    }
    ip_zero(pFixedInfo, needed);
    ip_strcpy_n_a(pFixedInfo->HostName, g_host_name,
                  sizeof(pFixedInfo->HostName));
    ip_strcpy_n_a(pFixedInfo->DomainName, g_domain_name,
                  sizeof(pFixedInfo->DomainName));
    if (g_dns_server != 0u) {
        ip_to_string_buf(g_dns_server,
                         pFixedInfo->DnsServerList.IpAddress.String);
        pFixedInfo->CurrentDnsServer = &pFixedInfo->DnsServerList;
    }
    pFixedInfo->NodeType = g_node_type;
    ip_strcpy_n_a(pFixedInfo->ScopeId, g_scope_id, sizeof(pFixedInfo->ScopeId));
    pFixedInfo->EnableRouting = g_enable_routing;
    pFixedInfo->EnableProxy = g_enable_proxy;
    pFixedInfo->EnableDns = g_enable_dns;
    *pOutBufLen = needed;
    return NO_ERROR;
}

/* ---- Routing table APIs (longest-prefix match + metric tie-break) ---- */

static BOOL route_keys_equal(const MIB_IPFORWARDROW *a,
                             const MIB_IPFORWARDROW *b)
{
    return (a->dwForwardDest == b->dwForwardDest &&
            a->dwForwardMask == b->dwForwardMask &&
            a->dwForwardPolicy == b->dwForwardPolicy &&
            a->dwForwardNextHop == b->dwForwardNextHop &&
            a->dwForwardIfIndex == b->dwForwardIfIndex);
}

WASM_EXPORT DWORD CreateIpForwardEntry(const MIB_IPFORWARDROW *pRoute)
{
    DWORD i;
    ensure_initialized();
    if (pRoute == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!iphlp_is_valid_mask(pRoute->dwForwardMask)) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((pRoute->dwForwardDest & pRoute->dwForwardMask) != pRoute->dwForwardDest) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < g_route_count; i++) {
        if (route_keys_equal(&g_route_rows[i], pRoute)) {
            return ERROR_ALREADY_EXISTS;
        }
    }
    if (g_route_count >= MAX_ROUTE_ENTRIES) {
        return ERROR_OUTOFMEMORY;
    }
    g_route_rows[g_route_count++] = *pRoute;
    return NO_ERROR;
}

WASM_EXPORT DWORD SetIpForwardEntry(const MIB_IPFORWARDROW *pRoute)
{
    DWORD i;
    ensure_initialized();
    if (pRoute == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < g_route_count; i++) {
        if (route_keys_equal(&g_route_rows[i], pRoute)) {
            g_route_rows[i] = *pRoute;
            return NO_ERROR;
        }
    }
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD DeleteIpForwardEntry(const MIB_IPFORWARDROW *pRoute)
{
    DWORD i;
    ensure_initialized();
    if (pRoute == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < g_route_count; i++) {
        if (route_keys_equal(&g_route_rows[i], pRoute)) {
            if (i + 1u < g_route_count) {
                g_route_rows[i] = g_route_rows[g_route_count - 1u];
            }
            g_route_count--;
            return NO_ERROR;
        }
    }
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD GetIpForwardTable(MIB_IPFORWARDTABLE *pIpForwardTable,
                                    ULONG *pdwSize, BOOL bOrder)
{
    ULONG needed;
    ensure_initialized();
    if (pdwSize == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    needed = (ULONG)(offsetof(MIB_IPFORWARDTABLE, table) +
                     g_route_count * sizeof(MIB_IPFORWARDROW));
    if (pIpForwardTable == NULL || *pdwSize < needed) {
        *pdwSize = needed;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    pIpForwardTable->dwNumEntries = g_route_count;
    if (g_route_count > 0u) {
        ip_copy(pIpForwardTable->table, g_route_rows,
                g_route_count * sizeof(MIB_IPFORWARDROW));
        if (bOrder) {
            iphlp_sort(pIpForwardTable->table, g_route_count,
                       sizeof(MIB_IPFORWARDROW), cmp_fwd_v);
        }
    }
    *pdwSize = needed;
    return NO_ERROR;
}

static INT find_best_route_index(DWORD dwDestAddr)
{
    DWORD i;
    INT best_idx = -1;
    INT best_prefix = -1;
    DWORD best_metric = 0xFFFFFFFFu;

    for (i = 0; i < g_route_count; i++) {
        const MIB_IPFORWARDROW *r = &g_route_rows[i];
        INT prefix;
        if (r->dwForwardType == MIB_IPROUTE_TYPE_INVALID) {
            continue;
        }
        if ((dwDestAddr & r->dwForwardMask) !=
            (r->dwForwardDest & r->dwForwardMask)) {
            continue;
        }
        prefix = iphlp_mask_to_cidr(r->dwForwardMask);
        if (prefix < 0) {
            continue;
        }
        if (prefix > best_prefix ||
            (prefix == best_prefix && r->dwForwardMetric1 < best_metric)) {
            best_idx = (INT)i;
            best_prefix = prefix;
            best_metric = r->dwForwardMetric1;
        }
    }
    return best_idx;
}

WASM_EXPORT DWORD GetBestRoute(DWORD dwDestAddr, DWORD dwSourceAddr,
                               MIB_IPFORWARDROW *pBestRoute)
{
    INT idx;
    (void)dwSourceAddr;
    ensure_initialized();
    if (pBestRoute == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    idx = find_best_route_index(dwDestAddr);
    if (idx < 0) {
        return ERROR_NOT_FOUND;
    }
    *pBestRoute = g_route_rows[idx];
    return NO_ERROR;
}

WASM_EXPORT DWORD GetBestInterface(IPAddr dwDestAddr, DWORD *pdwBestIfIndex)
{
    INT idx;
    ensure_initialized();
    if (pdwBestIfIndex == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    idx = find_best_route_index(dwDestAddr);
    if (idx < 0) {
        return ERROR_NOT_FOUND;
    }
    *pdwBestIfIndex = g_route_rows[idx].dwForwardIfIndex;
    return NO_ERROR;
}

/* ---- ARP cache APIs (validation matches dll/extapi.c) ---- */

WASM_EXPORT DWORD CreateIpNetEntry(const MIB_IPNETROW *pArpEntry)
{
    DWORD i;
    DWORD first_octet;
    ensure_initialized();
    if (pArpEntry == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pArpEntry->dwPhysAddrLen == 0u ||
        pArpEntry->dwPhysAddrLen > MAXLEN_PHYSADDR) {
        return ERROR_INVALID_PARAMETER;
    }
    first_octet = pArpEntry->dwAddr & 0x000000FFu;
    if (first_octet == 0x7Fu || first_octet >= 0xE0u) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < g_arp_count; i++) {
        if (g_arp_rows[i].dwIndex == pArpEntry->dwIndex &&
            g_arp_rows[i].dwAddr == pArpEntry->dwAddr) {
            g_arp_rows[i] = *pArpEntry;
            return NO_ERROR;
        }
    }
    if (g_arp_count >= MAX_ARP_ENTRIES) {
        return ERROR_OUTOFMEMORY;
    }
    g_arp_rows[g_arp_count++] = *pArpEntry;
    return NO_ERROR;
}

WASM_EXPORT DWORD SetIpNetEntry(const MIB_IPNETROW *pArpEntry)
{
    DWORD i;
    ensure_initialized();
    if (pArpEntry == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < g_arp_count; i++) {
        if (g_arp_rows[i].dwIndex == pArpEntry->dwIndex &&
            g_arp_rows[i].dwAddr == pArpEntry->dwAddr) {
            g_arp_rows[i] = *pArpEntry;
            return NO_ERROR;
        }
    }
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD DeleteIpNetEntry(const MIB_IPNETROW *pArpEntry)
{
    DWORD i;
    ensure_initialized();
    if (pArpEntry == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < g_arp_count; i++) {
        if (g_arp_rows[i].dwIndex == pArpEntry->dwIndex &&
            g_arp_rows[i].dwAddr == pArpEntry->dwAddr) {
            if (i + 1u < g_arp_count) {
                g_arp_rows[i] = g_arp_rows[g_arp_count - 1u];
            }
            g_arp_count--;
            return NO_ERROR;
        }
    }
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD FlushIpNetTable(DWORD dwIfIndex)
{
    DWORD i = 0;
    ensure_initialized();
    if (dwIfIndex == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    while (i < g_arp_count) {
        if (g_arp_rows[i].dwIndex == dwIfIndex) {
            if (i + 1u < g_arp_count) {
                g_arp_rows[i] = g_arp_rows[g_arp_count - 1u];
            }
            g_arp_count--;
        } else {
            i++;
        }
    }
    return NO_ERROR;
}

WASM_EXPORT DWORD GetIpNetTable(MIB_IPNETTABLE *pIpNetTable,
                                ULONG *pdwSize, BOOL bOrder)
{
    ULONG needed;
    ensure_initialized();
    if (pdwSize == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    needed = (ULONG)(offsetof(MIB_IPNETTABLE, table) +
                     g_arp_count * sizeof(MIB_IPNETROW));
    if (pIpNetTable == NULL || *pdwSize < needed) {
        *pdwSize = needed;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    pIpNetTable->dwNumEntries = g_arp_count;
    if (g_arp_count > 0u) {
        ip_copy(pIpNetTable->table, g_arp_rows,
                g_arp_count * sizeof(MIB_IPNETROW));
        if (bOrder) {
            iphlp_sort(pIpNetTable->table, g_arp_count,
                       sizeof(MIB_IPNETROW), cmp_net_v);
        }
    }
    *pdwSize = needed;
    return NO_ERROR;
}

/* ---- TCP and UDP tables and statistics ---- */

WASM_EXPORT DWORD GetTcpTable(MIB_TCPTABLE *pTcpTable,
                              ULONG *pdwSize, BOOL bOrder)
{
    ULONG needed;
    ensure_initialized();
    if (pdwSize == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    needed = (ULONG)(offsetof(MIB_TCPTABLE, table) +
                     g_tcp_count * sizeof(MIB_TCPROW));
    if (pTcpTable == NULL || *pdwSize < needed) {
        *pdwSize = needed;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    pTcpTable->dwNumEntries = g_tcp_count;
    if (g_tcp_count > 0u) {
        ip_copy(pTcpTable->table, g_tcp_rows, g_tcp_count * sizeof(MIB_TCPROW));
        if (bOrder) {
            iphlp_sort(pTcpTable->table, g_tcp_count,
                       sizeof(MIB_TCPROW), cmp_tcp_v);
        }
    }
    *pdwSize = needed;
    return NO_ERROR;
}

WASM_EXPORT DWORD SetTcpEntry(const MIB_TCPROW *pTcpRow)
{
    DWORD i;
    ensure_initialized();
    if (pTcpRow == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pTcpRow->dwState != MIB_TCP_STATE_DELETE_TCB) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < g_tcp_count; i++) {
        if (g_tcp_rows[i].dwLocalAddr == pTcpRow->dwLocalAddr &&
            g_tcp_rows[i].dwLocalPort == pTcpRow->dwLocalPort &&
            g_tcp_rows[i].dwRemoteAddr == pTcpRow->dwRemoteAddr &&
            g_tcp_rows[i].dwRemotePort == pTcpRow->dwRemotePort) {
            if (g_tcp_rows[i].dwState == MIB_TCP_STATE_ESTAB &&
                g_tcp_stats.dwCurrEstab > 0u) {
                g_tcp_stats.dwCurrEstab--;
            }
            if (i + 1u < g_tcp_count) {
                g_tcp_rows[i] = g_tcp_rows[g_tcp_count - 1u];
            }
            g_tcp_count--;
            return NO_ERROR;
        }
    }
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD GetUdpTable(MIB_UDPTABLE *pUdpTable,
                              ULONG *pdwSize, BOOL bOrder)
{
    ULONG needed;
    ensure_initialized();
    if (pdwSize == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    needed = (ULONG)(offsetof(MIB_UDPTABLE, table) +
                     g_udp_count * sizeof(MIB_UDPROW));
    if (pUdpTable == NULL || *pdwSize < needed) {
        *pdwSize = needed;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    pUdpTable->dwNumEntries = g_udp_count;
    if (g_udp_count > 0u) {
        ip_copy(pUdpTable->table, g_udp_rows, g_udp_count * sizeof(MIB_UDPROW));
        if (bOrder) {
            iphlp_sort(pUdpTable->table, g_udp_count,
                       sizeof(MIB_UDPROW), cmp_udp_v);
        }
    }
    *pdwSize = needed;
    return NO_ERROR;
}

WASM_EXPORT DWORD GetIpStatistics(MIB_IPSTATS *pStats)
{
    ensure_initialized();
    if (pStats == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    g_ip_stats.dwNumIf = g_if_count;
    g_ip_stats.dwNumAddr = g_addr_count;
    g_ip_stats.dwNumRoutes = g_route_count;
    *pStats = g_ip_stats;
    return NO_ERROR;
}

WASM_EXPORT DWORD SetIpStatistics(const MIB_IPSTATS *pIpStats)
{
    ensure_initialized();
    if (pIpStats == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pIpStats->dwForwarding != MIB_USE_CURRENT_FORWARDING) {
        if (pIpStats->dwForwarding != MIB_IP_FORWARDING &&
            pIpStats->dwForwarding != MIB_IP_NOT_FORWARDING) {
            return ERROR_INVALID_PARAMETER;
        }
        g_ip_stats.dwForwarding = pIpStats->dwForwarding;
    }
    if (pIpStats->dwDefaultTTL != MIB_USE_CURRENT_TTL) {
        if (pIpStats->dwDefaultTTL == 0u || pIpStats->dwDefaultTTL > 255u) {
            return ERROR_INVALID_PARAMETER;
        }
        g_ip_stats.dwDefaultTTL = pIpStats->dwDefaultTTL;
    }
    return NO_ERROR;
}

WASM_EXPORT DWORD SetIpTTL(UINT nTTL)
{
    MIB_IPSTATS stats;
    ensure_initialized();
    if (nTTL == 0u || nTTL > 255u) {
        return ERROR_INVALID_PARAMETER;
    }
    ip_zero(&stats, sizeof(stats));
    stats.dwForwarding = MIB_USE_CURRENT_FORWARDING;
    stats.dwDefaultTTL = nTTL;
    return SetIpStatistics(&stats);
}

WASM_EXPORT DWORD GetTcpStatistics(MIB_TCPSTATS *pStats)
{
    ensure_initialized();
    if (pStats == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    g_tcp_stats.dwNumConns = g_tcp_count;
    *pStats = g_tcp_stats;
    return NO_ERROR;
}

WASM_EXPORT DWORD GetUdpStatistics(MIB_UDPSTATS *pStats)
{
    ensure_initialized();
    if (pStats == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    g_udp_stats.dwNumAddrs = g_udp_count;
    *pStats = g_udp_stats;
    return NO_ERROR;
}

/* ---- Time conversion helpers (NT FILETIME <-> NTP timestamp) ---- */

#define NT_EPOCH_TO_NTP_SEC  9435484800ULL /* 1601-01-01 to 1900-01-01 */
#define TICKS_PER_SECOND     10000000ULL

WASM_EXPORT void NTTimeToNTPTime(const FILETIME_PAIR *ntTime, DWORD *ntpTime)
{
    uint64_t ticks;
    uint64_t secs;
    uint64_t frac;

    if (ntTime == NULL || ntpTime == NULL) {
        return;
    }
    ticks = ((uint64_t)(ULONG)ntTime->HighPart << 32) | (uint64_t)ntTime->LowPart;
    secs = ticks / TICKS_PER_SECOND;
    frac = ticks % TICKS_PER_SECOND;
    if (secs >= NT_EPOCH_TO_NTP_SEC) {
        secs -= NT_EPOCH_TO_NTP_SEC;
    } else {
        secs = 0;
    }
    ntpTime[0] = iphlp_htonl((DWORD)(secs & 0xFFFFFFFFULL));
    ntpTime[1] = iphlp_htonl((DWORD)(((frac << 32) / TICKS_PER_SECOND) & 0xFFFFFFFFULL));
}

WASM_EXPORT void NTPTimeToNTFileTime(const DWORD *ntpTime, FILETIME_PAIR *ntTime)
{
    uint64_t secs;
    uint64_t frac;
    uint64_t ticks;

    if (ntpTime == NULL || ntTime == NULL) {
        return;
    }
    secs = (uint64_t)iphlp_ntohl(ntpTime[0]) + NT_EPOCH_TO_NTP_SEC;
    frac = (uint64_t)iphlp_ntohl(ntpTime[1]);
    ticks = secs * TICKS_PER_SECOND + ((frac * TICKS_PER_SECOND) >> 32);
    ntTime->LowPart = (ULONG)(ticks & 0xFFFFFFFFULL);
    ntTime->HighPart = (LONG)((ticks >> 32) & 0xFFFFFFFFULL);
}
