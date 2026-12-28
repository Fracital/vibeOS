/*
 * NT 5.1 (Windows XP SP1) tcpip.sys UDP and IGMP core helpers ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/tcpip/driver/tcp/udp.h:
 *       PROTOCOL_UDP, UDPHeader
 *   - net/tcpip/driver/tcp/udp.c:
 *       UDPRcv validation/checksum/truncation, UDPSend header/pseudo-header
 *       checksum (0x0000 -> 0xFFFF), UDPDeliver checks, UDPStats counters
 *   - net/tcpip/driver/ipv4/igmp.h:
 *       PROT_IGMP, IGMPAddr, IGMPSrcAddr, IGMPV1/IGMPV2/IGMPV3,
 *       NO_RESP/GROUP_RESP/GROUP_SOURCE_RESP, NO_CHANGE/MODE_CHANGE/SOURCE_CHANGE,
 *       IGMP_TABLE_SIZE
 *   - net/tcpip/driver/ipv4/igmp.c:
 *       IGMP_QUERY/IGMP_REPORT_V1/IGMP_REPORT_V2/IGMP_LEAVE/IGMP_REPORT_V3,
 *       IGMPv3 group record types (MODE_IS_INCLUDE..BLOCK_OLD_SOURCES),
 *       ALL_HOST_MCAST, IGMPV3_RTRS_MCAST, DEFAULT_ROBUSTNESS,
 *       DEFAULT_QUERY_RESP_INTERVAL, DEFAULT_QUERY_INTERVAL,
 *       UNSOLICITED_REPORT_INTERVAL, IS_SOURCE_ALLOWED, IS_GROUP_ALLOWED,
 *       IS_SOURCE_DELETABLE, IS_GROUP_DELETABLE, IGMPRandomTicks, SetVersion,
 *       ProcessGeneralQuery, ProcessGroupQuery, ProcessGroupAndSourceQuery,
 *       IGMPRcvQuery, IGMPRcv, JoinIGMPAddr, LeaveIGMPAddr,
 *       IsMCastSourceAllowed, InitIGMPForNTE
 *
 * Standards: RFC 768 (UDP), RFC 1071 (checksum), RFC 2236 (IGMPv2),
 *            RFC 3376 (IGMPv3).
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit exported parameters use BYTE (uint8_t) to avoid wasm32
 * signed-char sign extension mismatches when called from JS.
 * All IPv4 addresses and ports passed to/from exported APIs use host byte
 * order (for example 0xE0000001u for 224.0.0.1); wire buffers use network
 * byte order (big-endian).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t IPAddr;
typedef uint32_t IP_STATUS;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- IP_STATUS codes (public/sdk/inc/ipexport.h) ---- */

#define IP_STATUS_BASE              11000u
#define IP_SUCCESS                  0u
#define IP_BUF_TOO_SMALL            (IP_STATUS_BASE + 1u)
#define IP_NO_RESOURCES             (IP_STATUS_BASE + 6u)
#define IP_BAD_REQ                  (IP_STATUS_BASE + 11u)
#define IP_GENERAL_FAILURE          (IP_STATUS_BASE + 50u)

/* ---- Protocol numbers and header sizes ---- */

#define PROTOCOL_UDP                17u
#define PROT_IGMP                   2u
#define UDP_HEADER_LEN              8u
#define IGMP_MIN_HEADER_LEN         8u
#define IGMPV3_QUERY_MIN_LEN        12u
#define IGMPV3_REPORT_HEADER_LEN    8u
#define IGMPV3_RECORD_HEADER_LEN    8u

/* ---- UDP AddrObj flags (net/tcpip/driver/tcp/addr.h) ---- */

#define AO_RAW_FLAG                 0x0001u
#define AO_DHCP_FLAG                0x0002u
#define AO_BROADCAST_FLAG           0x0004u
#define AO_XSUM_FLAG                0x0008u
#define AO_CONNUDP_FLAG             0x0010u
#define AO_MCAST_LOOP_FLAG          0x0020u
#define AO_PKTINFO_FLAG             0x0040u

/* ---- IGMP message types (net/tcpip/driver/ipv4/igmp.c) ---- */

#define IGMP_QUERY                  0x11u
#define IGMP_REPORT_V1              0x12u
#define IGMP_REPORT_V2              0x16u
#define IGMP_LEAVE                  0x17u
#define IGMP_REPORT_V3              0x22u

/* ---- IGMPv3 group record types ---- */

#define MODE_IS_INCLUDE             1u
#define MODE_IS_EXCLUDE             2u
#define CHANGE_TO_INCLUDE_MODE      3u
#define CHANGE_TO_EXCLUDE_MODE      4u
#define ALLOW_NEW_SOURCES           5u
#define BLOCK_OLD_SOURCES           6u

/* ---- IGMP versions (net/tcpip/driver/ipv4/igmp.h) ---- */

#define IGMPV1                      2u
#define IGMPV2                      3u
#define IGMPV3                      4u

/* ---- IGMP response/change types (net/tcpip/driver/ipv4/igmp.h) ---- */

#define NO_RESP                     0u
#define GROUP_RESP                  1u
#define GROUP_SOURCE_RESP           2u

#define NO_CHANGE                   0u
#define MODE_CHANGE                 1u
#define SOURCE_CHANGE               2u

/* ---- IGMP constants (host byte order for IPv4 addresses) ---- */

#define ALL_HOST_MCAST              0xE0000001u /* 224.0.0.1 */
#define ALL_RTRS_MCAST              0xE0000002u /* 224.0.0.2 */
#define IGMPV3_RTRS_MCAST           0xE0000016u /* 224.0.0.22 */

#define UNSOLICITED_REPORT_INTERVAL 2u
#define DEFAULT_ROBUSTNESS          2u
#define DEFAULT_QUERY_RESP_INTERVAL 100u /* 10 seconds in 1/10 sec units */
#define DEFAULT_QUERY_INTERVAL      250u /* 125 seconds in 1/2 sec units */

/* ---- Static pool capacities ---- */

#define UDP_MAX_SOCKETS             64u
#define UDP_DEFAULT_EPHEM_MIN       1024u
#define UDP_DEFAULT_EPHEM_MAX       5000u

#define IGMP_MAX_IFS                4u
#define IGMP_MAX_GROUPS             32u  /* IGMP_TABLE_SIZE from igmp.h */
#define IGMP_MAX_SOURCES_PER_GROUP  16u

#define SCRATCH_BUF_SIZE            4096u

/* ---- Static buffers and tables ---- */

static BYTE g_scratch[SCRATCH_BUF_SIZE];

typedef struct UdpSocket {
    BYTE     in_use;
    BYTE     mcast_ttl;
    WORD     local_port;
    IPAddr   local_ip;
    IPAddr   remote_ip;
    WORD     remote_port;
    WORD     reserved;
    ULONG    flags;
    ULONG    mcast_if;
    ULONG    rx_packets;
    ULONG    tx_packets;
    ULONG    rx_bytes;
    ULONG    tx_bytes;
} UdpSocket;

typedef struct UdpStats {
    ULONG us_indatagrams;
    ULONG us_noports;
    ULONG us_inerrors;
    ULONG us_outdatagrams;
} UdpStats;

static UdpSocket g_udp_sockets[UDP_MAX_SOCKETS];
static UdpStats  g_udp_stats;
static WORD      g_ephem_min = UDP_DEFAULT_EPHEM_MIN;
static WORD      g_ephem_max = UDP_DEFAULT_EPHEM_MAX;
static WORD      g_ephem_next = UDP_DEFAULT_EPHEM_MIN;
static ULONG     g_udp_last_error = 0u;

typedef struct IgmpSrcEntry {
    BYTE   in_use;
    BYTE   xmitleft;
    BYTE   csmarked;
    BYTE   pad;
    IPAddr addr;
    ULONG  irefcnt;
    ULONG  xrefcnt;
} IgmpSrcEntry;

typedef struct IgmpGroupEntry {
    BYTE         in_use;
    BYTE         changetype;
    BYTE         xmitleft;
    BYTE         resptype;
    ULONG        if_index;
    IPAddr       addr;
    ULONG        grefcnt;
    ULONG        isrccnt;
    ULONG        resptimer;
    ULONG        trtimer;
    IgmpSrcEntry sources[IGMP_MAX_SOURCES_PER_GROUP];
} IgmpGroupEntry;

typedef struct IgmpIfState {
    BYTE  initialized;
    BYTE  version;
    BYTE  robustness;
    BYTE  pad;
    ULONG general_timer;
    ULONG ver1_timeout;
    ULONG ver2_timeout;
    ULONG reports_due;
} IgmpIfState;

static IgmpIfState    g_igmp_ifs[IGMP_MAX_IFS];
static IgmpGroupEntry g_igmp_groups[IGMP_MAX_GROUPS];
static int32_t        g_igmp_random = 1234567;
static int32_t        g_igmp_seed = 1234567;
static ULONG          g_igmp_level = 2u;

/* ---- Internal helpers ---- */

static void mem_zero(void *ptr, uint32_t len) {
    BYTE *p = (BYTE *)ptr;
    uint32_t i;
    for (i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

static void mem_copy(BYTE *dst, const BYTE *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static WORD read_be16(const BYTE *p) {
    return (WORD)(((ULONG)p[0] << 8) | (ULONG)p[1]);
}

static void write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static ULONG read_be32(const BYTE *p) {
    return ((ULONG)p[0] << 24) |
           ((ULONG)p[1] << 16) |
           ((ULONG)p[2] << 8)  |
           ((ULONG)p[3]);
}

static void write_be32(BYTE *p, ULONG v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

/* Fold 32-bit ones-complement accumulator to 16 bits. */
static WORD fold_sum(ULONG sum) {
    while (sum >> 16) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (WORD)sum;
}

/* RFC 1071 ones-complement accumulator over a big-endian byte buffer. */
static ULONG accum_bytes(ULONG sum, const BYTE *data, uint32_t len) {
    uint32_t i = 0;
    while (i + 1u < len) {
        sum += ((ULONG)data[i] << 8) | (ULONG)data[i + 1u];
        i += 2u;
    }
    if (i < len) {
        sum += (ULONG)data[i] << 8;
    }
    return sum;
}

/* NT 5.1 PHXSUM equivalent over host-order IPv4 addresses, protocol, length. */
static ULONG phxsum_accum(IPAddr src_ip, IPAddr dst_ip, BYTE protocol, WORD len) {
    ULONG sum = 0u;
    sum += (src_ip >> 16) & 0xFFFFu;
    sum += src_ip & 0xFFFFu;
    sum += (dst_ip >> 16) & 0xFFFFu;
    sum += dst_ip & 0xFFFFu;
    sum += (ULONG)protocol;
    sum += (ULONG)len;
    return sum;
}

/* ---- Scratch buffer accessors (for JS callers without malloc) ---- */

WASM_EXPORT
BYTE *UdpIgmp_GetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT
uint32_t UdpIgmp_GetScratchSize(void) {
    return SCRATCH_BUF_SIZE;
}

/* ---- Generic RFC 1071 checksum ---- */

WASM_EXPORT
WORD UdpIgmp_Checksum(const BYTE *buf, uint32_t len) {
    ULONG sum;
    if (buf == NULL) {
        return 0u;
    }
    sum = accum_bytes(0u, buf, len);
    return (WORD)(~fold_sum(sum) & 0xFFFFu);
}

/* ---- UDP checksum and header pack/parse (NT 5.1 udp.c) ---- */

WASM_EXPORT
WORD Udp_PseudoHeaderSum(IPAddr src_ip, IPAddr dst_ip, WORD udp_len) {
    return fold_sum(phxsum_accum(src_ip, dst_ip, PROTOCOL_UDP, udp_len));
}

/*
 * Computes RFC 768 UDP checksum over pseudo-header + 8-byte header + payload.
 * Applies the RFC 768 rule: if the negated checksum is 0x0000, transmit 0xFFFF.
 * Matches NT 5.1 UDPSend: if (UDPXsum != 0xffff) UDPXsum = ~UDPXsum;
 */
WASM_EXPORT
WORD Udp_PseudoHeaderChecksum(
    IPAddr src_ip,
    IPAddr dst_ip,
    WORD src_port,
    WORD dst_port,
    const BYTE *payload,
    uint32_t payload_len)
{
    ULONG total_len = (ULONG)UDP_HEADER_LEN + payload_len;
    ULONG sum;
    WORD folded;

    if (total_len > 0xFFFFu) {
        return 0u;
    }

    sum = phxsum_accum(src_ip, dst_ip, PROTOCOL_UDP, (WORD)total_len);
    sum += (ULONG)src_port;
    sum += (ULONG)dst_port;
    sum += total_len;
    if (payload != NULL && payload_len > 0u) {
        sum = accum_bytes(sum, payload, payload_len);
    }

    folded = fold_sum(sum);
    if (folded != 0xFFFFu) {
        folded = (WORD)(~folded & 0xFFFFu);
    }
    return folded;
}

/*
 * Verify RFC 768 checksum on a raw UDP packet (header + payload).
 * If strict == 0 and wire checksum is 0x0000, returns 1 (checksum disabled).
 * Otherwise returns 1 iff folded ones-complement sum equals 0xFFFF.
 */
WASM_EXPORT
uint32_t Udp_VerifyPacketChecksum(
    IPAddr src_ip,
    IPAddr dst_ip,
    const BYTE *udp_pkt,
    uint32_t pkt_len,
    BYTE strict)
{
    WORD wire_len;
    WORD wire_xsum;
    ULONG sum;

    if (udp_pkt == NULL || pkt_len < UDP_HEADER_LEN) {
        return 0u;
    }

    wire_len = read_be16(udp_pkt + 4);
    wire_xsum = read_be16(udp_pkt + 6);

    if (wire_len < UDP_HEADER_LEN || wire_len > pkt_len) {
        return 0u;
    }

    if (wire_xsum == 0u && !strict) {
        return 1u;
    }

    sum = phxsum_accum(src_ip, dst_ip, PROTOCOL_UDP, wire_len);
    sum = accum_bytes(sum, udp_pkt, wire_len);
    return (fold_sum(sum) == 0xFFFFu) ? 1u : 0u;
}

WASM_EXPORT
uint32_t Udp_PackHeader(
    BYTE *out,
    uint32_t out_cap,
    WORD src_port,
    WORD dst_port,
    WORD total_len,
    WORD checksum)
{
    if (out == NULL || out_cap < UDP_HEADER_LEN || total_len < UDP_HEADER_LEN) {
        return 0u;
    }
    write_be16(out + 0, src_port);
    write_be16(out + 2, dst_port);
    write_be16(out + 4, total_len);
    write_be16(out + 6, checksum);
    return UDP_HEADER_LEN;
}

WASM_EXPORT
uint32_t Udp_PackDatagram(
    BYTE *out,
    uint32_t out_cap,
    IPAddr src_ip,
    IPAddr dst_ip,
    WORD src_port,
    WORD dst_port,
    const BYTE *payload,
    uint32_t payload_len,
    BYTE compute_checksum)
{
    ULONG total_len = (ULONG)UDP_HEADER_LEN + payload_len;
    WORD xsum = 0u;

    if (out == NULL || total_len > 0xFFFFu || out_cap < total_len) {
        return 0u;
    }
    if (payload_len > 0u && payload == NULL) {
        return 0u;
    }

    if (compute_checksum) {
        xsum = Udp_PseudoHeaderChecksum(
            src_ip, dst_ip, src_port, dst_port, payload, payload_len);
    }

    write_be16(out + 0, src_port);
    write_be16(out + 2, dst_port);
    write_be16(out + 4, (WORD)total_len);
    write_be16(out + 6, xsum);

    if (payload_len > 0u) {
        mem_copy(out + UDP_HEADER_LEN, payload, payload_len);
    }
    return total_len;
}

/*
 * Parse an 8-byte UDP header and apply NT 5.1 UDPRcv length bounds:
 * length must be >= 8 and <= pkt_len.
 */
WASM_EXPORT
IP_STATUS Udp_ParseHeader(
    const BYTE *pkt,
    uint32_t pkt_len,
    WORD *out_src_port,
    WORD *out_dst_port,
    WORD *out_length,
    WORD *out_checksum)
{
    WORD uh_length;

    if (pkt == NULL || pkt_len < UDP_HEADER_LEN) {
        return IP_BAD_REQ;
    }

    uh_length = read_be16(pkt + 4);
    if (uh_length < UDP_HEADER_LEN || uh_length > pkt_len) {
        return IP_BAD_REQ;
    }

    if (out_src_port != NULL) {
        *out_src_port = read_be16(pkt + 0);
    }
    if (out_dst_port != NULL) {
        *out_dst_port = read_be16(pkt + 2);
    }
    if (out_length != NULL) {
        *out_length = uh_length;
    }
    if (out_checksum != NULL) {
        *out_checksum = read_be16(pkt + 6);
    }
    return IP_SUCCESS;
}

/* ---- UDP ephemeral port allocator and socket binding table ---- */

static uint32_t udp_is_port_bound(IPAddr local_ip, WORD port) {
    uint32_t i;
    for (i = 0; i < UDP_MAX_SOCKETS; i++) {
        if (!g_udp_sockets[i].in_use) {
            continue;
        }
        if (g_udp_sockets[i].local_port != port) {
            continue;
        }
        if (g_udp_sockets[i].local_ip == 0u ||
            local_ip == 0u ||
            g_udp_sockets[i].local_ip == local_ip)
        {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT
void Udp_Reset(void) {
    mem_zero(g_udp_sockets, sizeof(g_udp_sockets));
    mem_zero(&g_udp_stats, sizeof(g_udp_stats));
    g_ephem_min = UDP_DEFAULT_EPHEM_MIN;
    g_ephem_max = UDP_DEFAULT_EPHEM_MAX;
    g_ephem_next = UDP_DEFAULT_EPHEM_MIN;
    g_udp_last_error = 0u;
}

WASM_EXPORT
uint32_t Udp_SetEphemeralRange(WORD min_port, WORD max_port) {
    if (min_port == 0u || max_port < min_port) {
        return 0u;
    }
    g_ephem_min = min_port;
    g_ephem_max = max_port;
    if (g_ephem_next < min_port || g_ephem_next > max_port) {
        g_ephem_next = min_port;
    }
    return 1u;
}

WASM_EXPORT
WORD Udp_AllocEphemeralPort(IPAddr local_ip) {
    ULONG span = (ULONG)(g_ephem_max - g_ephem_min) + 1u;
    ULONG tries;
    WORD candidate = g_ephem_next;

    for (tries = 0; tries < span; tries++) {
        if (candidate < g_ephem_min || candidate > g_ephem_max) {
            candidate = g_ephem_min;
        }
        if (!udp_is_port_bound(local_ip, candidate)) {
            g_ephem_next = (candidate == g_ephem_max) ? g_ephem_min : (WORD)(candidate + 1u);
            return candidate;
        }
        candidate = (candidate == g_ephem_max) ? g_ephem_min : (WORD)(candidate + 1u);
    }
    return 0u;
}

/*
 * Bind a UDP socket slot. Returns handle in [1, UDP_MAX_SOCKETS], or 0 on error.
 * If local_port == 0, allocates an ephemeral port.
 */
WASM_EXPORT
uint32_t Udp_Bind(IPAddr local_ip, WORD local_port, ULONG flags) {
    uint32_t i;
    WORD assigned_port = local_port;

    if (assigned_port == 0u) {
        assigned_port = Udp_AllocEphemeralPort(local_ip);
        if (assigned_port == 0u) {
            g_udp_last_error = IP_NO_RESOURCES;
            return 0u;
        }
    } else if (udp_is_port_bound(local_ip, assigned_port)) {
        g_udp_last_error = IP_BAD_REQ;
        return 0u;
    }

    for (i = 0; i < UDP_MAX_SOCKETS; i++) {
        if (!g_udp_sockets[i].in_use) {
            UdpSocket *s = &g_udp_sockets[i];
            mem_zero(s, sizeof(*s));
            s->in_use = 1u;
            s->mcast_ttl = 1u;
            s->local_ip = local_ip;
            s->local_port = assigned_port;
            s->flags = (flags == 0u) ? (AO_BROADCAST_FLAG | AO_XSUM_FLAG | AO_MCAST_LOOP_FLAG) : flags;
            g_udp_last_error = IP_SUCCESS;
            return i + 1u;
        }
    }

    g_udp_last_error = IP_NO_RESOURCES;
    return 0u;
}

WASM_EXPORT
uint32_t Udp_Connect(uint32_t handle, IPAddr remote_ip, WORD remote_port) {
    UdpSocket *s;
    if (handle == 0u || handle > UDP_MAX_SOCKETS) {
        return 0u;
    }
    s = &g_udp_sockets[handle - 1u];
    if (!s->in_use) {
        return 0u;
    }
    s->remote_ip = remote_ip;
    s->remote_port = remote_port;
    if (remote_ip != 0u && remote_port != 0u) {
        s->flags |= AO_CONNUDP_FLAG;
    } else {
        s->flags &= ~AO_CONNUDP_FLAG;
    }
    return 1u;
}

WASM_EXPORT
uint32_t Udp_Close(uint32_t handle) {
    UdpSocket *s;
    if (handle == 0u || handle > UDP_MAX_SOCKETS) {
        return 0u;
    }
    s = &g_udp_sockets[handle - 1u];
    if (!s->in_use) {
        return 0u;
    }
    mem_zero(s, sizeof(*s));
    return 1u;
}

WASM_EXPORT
WORD Udp_GetBoundPort(uint32_t handle) {
    if (handle == 0u || handle > UDP_MAX_SOCKETS) {
        return 0u;
    }
    if (!g_udp_sockets[handle - 1u].in_use) {
        return 0u;
    }
    return g_udp_sockets[handle - 1u].local_port;
}

WASM_EXPORT
IPAddr Udp_GetBoundIp(uint32_t handle) {
    if (handle == 0u || handle > UDP_MAX_SOCKETS) {
        return 0u;
    }
    if (!g_udp_sockets[handle - 1u].in_use) {
        return 0u;
    }
    return g_udp_sockets[handle - 1u].local_ip;
}

WASM_EXPORT
ULONG Udp_GetFlags(uint32_t handle) {
    if (handle == 0u || handle > UDP_MAX_SOCKETS) {
        return 0u;
    }
    if (!g_udp_sockets[handle - 1u].in_use) {
        return 0u;
    }
    return g_udp_sockets[handle - 1u].flags;
}

WASM_EXPORT
uint32_t Udp_SetFlags(uint32_t handle, ULONG flags) {
    if (handle == 0u || handle > UDP_MAX_SOCKETS) {
        return 0u;
    }
    if (!g_udp_sockets[handle - 1u].in_use) {
        return 0u;
    }
    g_udp_sockets[handle - 1u].flags = flags;
    return 1u;
}

/*
 * Match NT 5.1 GetBestAddrObj precedence:
 *   4: exact local_ip + connected exact remote_ip & remote_port
 *   3: wildcard local_ip + connected exact remote_ip & remote_port
 *   2: exact local_ip + local_port (unconnected)
 *   1: wildcard local_ip + local_port (unconnected)
 */
WASM_EXPORT
uint32_t Udp_LookupBest(IPAddr dst_ip, WORD dst_port, IPAddr src_ip, WORD src_port) {
    uint32_t i;
    uint32_t best_handle = 0u;
    uint32_t best_score = 0u;

    for (i = 0; i < UDP_MAX_SOCKETS; i++) {
        const UdpSocket *s = &g_udp_sockets[i];
        uint32_t score = 0u;
        if (!s->in_use || s->local_port != dst_port) {
            continue;
        }
        if (s->local_ip != 0u && s->local_ip != dst_ip) {
            continue;
        }
        if (s->flags & AO_CONNUDP_FLAG) {
            if (s->remote_ip != src_ip || s->remote_port != src_port) {
                continue;
            }
            score = (s->local_ip == dst_ip) ? 4u : 3u;
        } else {
            score = (s->local_ip == dst_ip) ? 2u : 1u;
        }
        if (score > best_score) {
            best_score = score;
            best_handle = i + 1u;
        }
    }
    return best_handle;
}

/*
 * Validate an incoming UDP datagram following NT 5.1 UDPRcv:
 *   1. Length check (header >= 8, uh_length >= 8, uh_length <= pkt_len).
 *   2. Broadcast source/flag checks and socket lookup.
 *   3. Checksum verification if uh_xsum != 0.
 *   4. Update UStats (us_indatagrams, us_inerrors, us_noports).
 * Returns IP_SUCCESS on delivery/drop, IP_GENERAL_FAILURE on no matching port
 * (signaling IP to send ICMP port unreachable).
 */
WASM_EXPORT
IP_STATUS Udp_RcvValidate(
    IPAddr src_ip,
    IPAddr dst_ip,
    const BYTE *pkt,
    uint32_t pkt_len,
    BYTE is_bcast,
    uint32_t *out_handle)
{
    WORD src_port;
    WORD dst_port;
    WORD uh_length;
    WORD uh_xsum;
    uint32_t handle;

    if (out_handle != NULL) {
        *out_handle = 0u;
    }

    if (pkt == NULL || pkt_len < UDP_HEADER_LEN) {
        g_udp_stats.us_inerrors++;
        return IP_SUCCESS;
    }

    src_port = read_be16(pkt + 0);
    dst_port = read_be16(pkt + 2);
    uh_length = read_be16(pkt + 4);
    uh_xsum = read_be16(pkt + 6);

    if (uh_length < UDP_HEADER_LEN || uh_length > pkt_len) {
        g_udp_stats.us_inerrors++;
        return IP_SUCCESS;
    }

    if (uh_xsum != 0u) {
        if (!Udp_VerifyPacketChecksum(src_ip, dst_ip, pkt, uh_length, 1u)) {
            g_udp_stats.us_inerrors++;
            return IP_SUCCESS;
        }
    }

    handle = Udp_LookupBest(dst_ip, dst_port, src_ip, src_port);
    if (handle == 0u) {
        g_udp_stats.us_noports++;
        return is_bcast ? IP_SUCCESS : IP_GENERAL_FAILURE;
    }

    {
        UdpSocket *s = &g_udp_sockets[handle - 1u];
        if (is_bcast && !(s->flags & AO_BROADCAST_FLAG)) {
            return IP_SUCCESS;
        }
        s->rx_packets++;
        s->rx_bytes += (ULONG)(uh_length - UDP_HEADER_LEN);
    }

    g_udp_stats.us_indatagrams++;
    if (out_handle != NULL) {
        *out_handle = handle;
    }
    return IP_SUCCESS;
}

WASM_EXPORT
void Udp_RecordTx(uint32_t handle, uint32_t payload_bytes) {
    g_udp_stats.us_outdatagrams++;
    if (handle > 0u && handle <= UDP_MAX_SOCKETS && g_udp_sockets[handle - 1u].in_use) {
        g_udp_sockets[handle - 1u].tx_packets++;
        g_udp_sockets[handle - 1u].tx_bytes += payload_bytes;
    }
}

WASM_EXPORT
void Udp_RecordInError(void) {
    g_udp_stats.us_inerrors++;
}

WASM_EXPORT
void Udp_RecordNoPorts(void) {
    g_udp_stats.us_noports++;
}

WASM_EXPORT
ULONG Udp_GetInDatagrams(void) {
    return g_udp_stats.us_indatagrams;
}

WASM_EXPORT
ULONG Udp_GetOutDatagrams(void) {
    return g_udp_stats.us_outdatagrams;
}

WASM_EXPORT
ULONG Udp_GetInErrors(void) {
    return g_udp_stats.us_inerrors;
}

WASM_EXPORT
ULONG Udp_GetNoPorts(void) {
    return g_udp_stats.us_noports;
}

WASM_EXPORT
ULONG Udp_GetLastError(void) {
    return g_udp_last_error;
}

WASM_EXPORT
void Udp_GetStats(
    ULONG *out_in_dgrams,
    ULONG *out_out_dgrams,
    ULONG *out_in_errors,
    ULONG *out_no_ports)
{
    if (out_in_dgrams != NULL) {
        *out_in_dgrams = g_udp_stats.us_indatagrams;
    }
    if (out_out_dgrams != NULL) {
        *out_out_dgrams = g_udp_stats.us_outdatagrams;
    }
    if (out_in_errors != NULL) {
        *out_in_errors = g_udp_stats.us_inerrors;
    }
    if (out_no_ports != NULL) {
        *out_no_ports = g_udp_stats.us_noports;
    }
}

/* ---- IGMP message helpers (NT 5.1 igmp.c / RFC 2236 / RFC 3376) ---- */

WASM_EXPORT
uint32_t Igmp_IsClassD(IPAddr addr) {
    return ((addr & 0xF0000000u) == 0xE0000000u) ? 1u : 0u;
}

/* RFC 3376 floating-point code decode (Max Resp Code and QQIC). */
static ULONG igmp_decode_fp_code(BYTE code) {
    if (code < 128u) {
        return (ULONG)code;
    }
    return ((ULONG)((code & 0x0Fu) | 0x10u)) << (((ULONG)((code >> 4) & 0x07u)) + 3u);
}

WASM_EXPORT
ULONG Igmp_DecodeMaxRespCode(BYTE code) {
    return igmp_decode_fp_code(code);
}

WASM_EXPORT
BYTE Igmp_EncodeMaxRespCode(ULONG tenths_sec) {
    ULONG exp = 0u;
    ULONG mant;
    if (tenths_sec < 128u) {
        return (BYTE)tenths_sec;
    }
    mant = tenths_sec >> 3;
    while (mant > 31u && exp < 7u) {
        mant >>= 1;
        exp++;
    }
    if (mant > 31u) {
        return 0xFFu;
    }
    return (BYTE)(0x80u | ((exp & 0x07u) << 4) | (mant & 0x0Fu));
}

WASM_EXPORT
ULONG Igmp_DecodeQQIC(BYTE code) {
    return igmp_decode_fp_code(code);
}

WASM_EXPORT
uint32_t Igmp_VerifyChecksum(const BYTE *pkt, uint32_t pkt_len) {
    ULONG sum;
    if (pkt == NULL || pkt_len < IGMP_MIN_HEADER_LEN) {
        return 0u;
    }
    sum = accum_bytes(0u, pkt, pkt_len);
    return (fold_sum(sum) == 0xFFFFu) ? 1u : 0u;
}

/*
 * Pack an 8-byte IGMPv1 or IGMPv2 message (query, report v1/v2, or leave).
 */
WASM_EXPORT
uint32_t Igmp_PackV1V2(
    BYTE *out,
    uint32_t out_cap,
    BYTE type,
    BYTE max_resp_time,
    IPAddr group_addr)
{
    WORD xsum;
    if (out == NULL || out_cap < IGMP_MIN_HEADER_LEN) {
        return 0u;
    }
    out[0] = type;
    out[1] = (type == IGMP_QUERY) ? max_resp_time : 0u;
    out[2] = 0u;
    out[3] = 0u;
    write_be32(out + 4, group_addr);

    xsum = UdpIgmp_Checksum(out, IGMP_MIN_HEADER_LEN);
    write_be16(out + 2, xsum);
    return IGMP_MIN_HEADER_LEN;
}

/*
 * Pack an IGMPv3 Membership Query (12 + 4 * num_sources bytes).
 */
WASM_EXPORT
uint32_t Igmp_PackV3Query(
    BYTE *out,
    uint32_t out_cap,
    BYTE max_resp_code,
    IPAddr group_addr,
    BYTE qrv,
    BYTE suppress,
    BYTE qqic,
    const IPAddr *sources,
    uint32_t num_sources)
{
    uint32_t total_len = IGMPV3_QUERY_MIN_LEN + num_sources * 4u;
    uint32_t i;
    WORD xsum;

    if (out == NULL || num_sources > 0xFFFFu || out_cap < total_len) {
        return 0u;
    }
    if (num_sources > 0u && sources == NULL) {
        return 0u;
    }

    out[0] = IGMP_QUERY;
    out[1] = max_resp_code;
    out[2] = 0u;
    out[3] = 0u;
    write_be32(out + 4, group_addr);
    out[8] = (BYTE)(((suppress ? 1u : 0u) << 3) | (qrv & 0x07u));
    out[9] = qqic;
    write_be16(out + 10, (WORD)num_sources);

    for (i = 0; i < num_sources; i++) {
        write_be32(out + IGMPV3_QUERY_MIN_LEN + i * 4u, sources[i]);
    }

    xsum = UdpIgmp_Checksum(out, total_len);
    write_be16(out + 2, xsum);
    return total_len;
}

WASM_EXPORT
uint32_t Igmp_PackV3ReportHeader(BYTE *out, uint32_t out_cap, WORD num_records) {
    if (out == NULL || out_cap < IGMPV3_REPORT_HEADER_LEN) {
        return 0u;
    }
    out[0] = IGMP_REPORT_V3;
    out[1] = 0u;
    out[2] = 0u;
    out[3] = 0u;
    out[4] = 0u;
    out[5] = 0u;
    write_be16(out + 6, num_records);
    return IGMPV3_REPORT_HEADER_LEN;
}

WASM_EXPORT
uint32_t Igmp_PackV3GroupRecord(
    BYTE *out,
    uint32_t out_cap,
    BYTE record_type,
    IPAddr group_addr,
    const IPAddr *sources,
    uint32_t num_sources,
    const BYTE *aux_data,
    BYTE aux_words)
{
    uint32_t aux_bytes = (uint32_t)aux_words * 4u;
    uint32_t total_len = IGMPV3_RECORD_HEADER_LEN + num_sources * 4u + aux_bytes;
    uint32_t i;

    if (out == NULL || num_sources > 0xFFFFu || out_cap < total_len) {
        return 0u;
    }
    if (num_sources > 0u && sources == NULL) {
        return 0u;
    }
    if (aux_bytes > 0u && aux_data == NULL) {
        return 0u;
    }

    out[0] = record_type;
    out[1] = aux_words;
    write_be16(out + 2, (WORD)num_sources);
    write_be32(out + 4, group_addr);

    for (i = 0; i < num_sources; i++) {
        write_be32(out + IGMPV3_RECORD_HEADER_LEN + i * 4u, sources[i]);
    }
    if (aux_bytes > 0u) {
        mem_copy(out + IGMPV3_RECORD_HEADER_LEN + num_sources * 4u, aux_data, aux_bytes);
    }
    return total_len;
}

WASM_EXPORT
uint32_t Igmp_FinalizeV3Report(BYTE *pkt, uint32_t pkt_len) {
    WORD xsum;
    if (pkt == NULL || pkt_len < IGMPV3_REPORT_HEADER_LEN || pkt[0] != IGMP_REPORT_V3) {
        return 0u;
    }
    pkt[2] = 0u;
    pkt[3] = 0u;
    xsum = UdpIgmp_Checksum(pkt, pkt_len);
    write_be16(pkt + 2, xsum);
    return 1u;
}

WASM_EXPORT
IP_STATUS Igmp_ParseHeader(
    const BYTE *pkt,
    uint32_t pkt_len,
    BYTE *out_type,
    BYTE *out_max_resp,
    WORD *out_checksum,
    IPAddr *out_group_addr)
{
    if (pkt == NULL || pkt_len < IGMP_MIN_HEADER_LEN) {
        return IP_BAD_REQ;
    }
    if (out_type != NULL) {
        *out_type = pkt[0];
    }
    if (out_max_resp != NULL) {
        *out_max_resp = pkt[1];
    }
    if (out_checksum != NULL) {
        *out_checksum = read_be16(pkt + 2);
    }
    if (out_group_addr != NULL) {
        *out_group_addr = read_be32(pkt + 4);
    }
    return IP_SUCCESS;
}

/*
 * Determine query version matching NT 5.1 IGMPRcvQuery:
 *   Size == 8 && maxresp == 0 -> IGMPV1 (2)
 *   Size == 8 && maxresp != 0 -> IGMPV2 (3)
 *   Size >= 12 && rsvd2 == 0 && Size >= 12 + 4*numsrc -> IGMPV3 (4)
 *   Otherwise -> 0 (invalid / drop)
 */
WASM_EXPORT
uint32_t Igmp_DetectQueryVersion(const BYTE *pkt, uint32_t pkt_len) {
    WORD num_src;
    if (pkt == NULL || pkt_len < IGMP_MIN_HEADER_LEN || pkt[0] != IGMP_QUERY) {
        return 0u;
    }
    if (pkt_len == IGMP_MIN_HEADER_LEN) {
        return (pkt[1] == 0u) ? IGMPV1 : IGMPV2;
    }
    if (pkt_len < IGMPV3_QUERY_MIN_LEN) {
        return 0u;
    }
    if ((pkt[8] & 0xF0u) != 0u) {
        return 0u;
    }
    num_src = read_be16(pkt + 10);
    if (pkt_len < IGMPV3_QUERY_MIN_LEN + (uint32_t)num_src * 4u) {
        return 0u;
    }
    return IGMPV3;
}

WASM_EXPORT
IP_STATUS Igmp_ParseV3Query(
    const BYTE *pkt,
    uint32_t pkt_len,
    IPAddr *out_group_addr,
    ULONG *out_max_resp_tenths,
    BYTE *out_qrv,
    BYTE *out_suppress,
    ULONG *out_qqic_sec,
    WORD *out_num_sources)
{
    WORD num_src;
    if (Igmp_DetectQueryVersion(pkt, pkt_len) != IGMPV3) {
        return IP_BAD_REQ;
    }
    num_src = read_be16(pkt + 10);
    if (out_group_addr != NULL) {
        *out_group_addr = read_be32(pkt + 4);
    }
    if (out_max_resp_tenths != NULL) {
        *out_max_resp_tenths = igmp_decode_fp_code(pkt[1]);
    }
    if (out_qrv != NULL) {
        *out_qrv = (BYTE)(pkt[8] & 0x07u);
    }
    if (out_suppress != NULL) {
        *out_suppress = (BYTE)((pkt[8] >> 3) & 0x01u);
    }
    if (out_qqic_sec != NULL) {
        *out_qqic_sec = igmp_decode_fp_code(pkt[9]);
    }
    if (out_num_sources != NULL) {
        *out_num_sources = num_src;
    }
    return IP_SUCCESS;
}

/* ---- IGMP group and source membership state (NT 5.1 igmp.c) ---- */

static uint32_t igmp_group_has_sources(const IgmpGroupEntry *grp) {
    uint32_t i;
    for (i = 0; i < IGMP_MAX_SOURCES_PER_GROUP; i++) {
        if (grp->sources[i].in_use) {
            return 1u;
        }
    }
    return 0u;
}

static uint32_t igmp_is_source_allowed(const IgmpGroupEntry *grp, const IgmpSrcEntry *src) {
    return ((src->xrefcnt != grp->grefcnt) || (src->irefcnt != 0u)) ? 1u : 0u;
}

static uint32_t igmp_is_group_allowed(const IgmpGroupEntry *grp) {
    return ((grp->grefcnt != 0u) || igmp_group_has_sources(grp)) ? 1u : 0u;
}

static uint32_t igmp_is_source_deletable(const IgmpSrcEntry *src) {
    return (src->irefcnt == 0u &&
            src->xrefcnt == 0u &&
            src->xmitleft == 0u &&
            src->csmarked == 0u) ? 1u : 0u;
}

static uint32_t igmp_is_group_deletable(const IgmpGroupEntry *grp) {
    return (!igmp_is_group_allowed(grp) &&
            grp->xmitleft == 0u &&
            grp->resptimer == 0u) ? 1u : 0u;
}

static IgmpGroupEntry *igmp_find_group(uint32_t if_index, IPAddr addr) {
    uint32_t i;
    for (i = 0; i < IGMP_MAX_GROUPS; i++) {
        if (g_igmp_groups[i].in_use &&
            g_igmp_groups[i].if_index == if_index &&
            g_igmp_groups[i].addr == addr)
        {
            return &g_igmp_groups[i];
        }
    }
    return NULL;
}

static IgmpGroupEntry *igmp_find_or_create_group(uint32_t if_index, IPAddr addr) {
    IgmpGroupEntry *grp = igmp_find_group(if_index, addr);
    uint32_t i;
    if (grp != NULL) {
        return grp;
    }
    for (i = 0; i < IGMP_MAX_GROUPS; i++) {
        if (!g_igmp_groups[i].in_use) {
            grp = &g_igmp_groups[i];
            mem_zero(grp, sizeof(*grp));
            grp->in_use = 1u;
            grp->if_index = if_index;
            grp->addr = addr;
            return grp;
        }
    }
    return NULL;
}

static void igmp_delete_group(IgmpGroupEntry *grp) {
    mem_zero(grp, sizeof(*grp));
}

static IgmpSrcEntry *igmp_find_source(IgmpGroupEntry *grp, IPAddr src_addr) {
    uint32_t i;
    for (i = 0; i < IGMP_MAX_SOURCES_PER_GROUP; i++) {
        if (grp->sources[i].in_use && grp->sources[i].addr == src_addr) {
            return &grp->sources[i];
        }
    }
    return NULL;
}

static IgmpSrcEntry *igmp_find_or_create_source(IgmpGroupEntry *grp, IPAddr src_addr) {
    IgmpSrcEntry *src = igmp_find_source(grp, src_addr);
    uint32_t i;
    if (src != NULL) {
        return src;
    }
    for (i = 0; i < IGMP_MAX_SOURCES_PER_GROUP; i++) {
        if (!grp->sources[i].in_use) {
            src = &grp->sources[i];
            mem_zero(src, sizeof(*src));
            src->in_use = 1u;
            src->addr = src_addr;
            return src;
        }
    }
    return NULL;
}

static void igmp_delete_source(IgmpSrcEntry *src) {
    mem_zero(src, sizeof(*src));
}

static void igmp_cancel_group_resp_timer(IgmpGroupEntry *grp) {
    uint32_t i;
    grp->resptimer = 0u;
    grp->resptype = NO_RESP;
    for (i = 0; i < IGMP_MAX_SOURCES_PER_GROUP; i++) {
        if (grp->sources[i].in_use) {
            grp->sources[i].csmarked = 0u;
            if (igmp_is_source_deletable(&grp->sources[i])) {
                igmp_delete_source(&grp->sources[i]);
            }
        }
    }
}

/* NT 5.1 IGMPRandomTicks LCG: multiplier 1220703125. */
WASM_EXPORT
uint32_t Igmp_RandomTicks(uint32_t time_delay_half_sec) {
    uint32_t delay = (time_delay_half_sec == 0u) ? 1u : time_delay_half_sec;
    g_igmp_random = (int32_t)((uint32_t)g_igmp_random * 1220703125u);
    if (g_igmp_random < 0) {
        g_igmp_random = (int32_t)((uint32_t)g_igmp_random + 2147483647u + 1u);
    }
    if (g_igmp_random == 0) {
        g_igmp_random = (g_igmp_seed % 100000000) | 1;
    }
    return ((uint32_t)g_igmp_random % delay) + 1u;
}

static void igmp_reset_group_resp_timer(IgmpGroupEntry *grp, uint32_t delay_half_sec) {
    uint32_t ticks = Igmp_RandomTicks(delay_half_sec);
    if (grp->resptype == NO_RESP || ticks < grp->resptimer) {
        grp->resptimer = ticks;
    }
    grp->resptype = GROUP_RESP;
}

static void igmp_reset_group_src_timer(IgmpGroupEntry *grp, uint32_t delay_half_sec) {
    uint32_t ticks = Igmp_RandomTicks(delay_half_sec);
    if (grp->resptype == GROUP_RESP && grp->resptimer <= ticks) {
        return;
    }
    if (grp->resptype == NO_RESP || ticks < grp->resptimer) {
        grp->resptimer = ticks;
    }
    if (grp->resptype == NO_RESP) {
        grp->resptype = GROUP_SOURCE_RESP;
    }
}

WASM_EXPORT
void Igmp_Reset(void) {
    mem_zero(g_igmp_ifs, sizeof(g_igmp_ifs));
    mem_zero(g_igmp_groups, sizeof(g_igmp_groups));
    g_igmp_random = 1234567;
    g_igmp_seed = 1234567;
    g_igmp_level = 2u;
}

WASM_EXPORT
IP_STATUS Igmp_InitInterface(uint32_t if_index) {
    IgmpIfState *ifs;
    IgmpGroupEntry *grp;

    if (if_index >= IGMP_MAX_IFS) {
        return IP_BAD_REQ;
    }
    ifs = &g_igmp_ifs[if_index];
    mem_zero(ifs, sizeof(*ifs));
    ifs->initialized = 1u;
    ifs->version = IGMPV3;
    ifs->robustness = DEFAULT_ROBUSTNESS;

    /* NT 5.1 InitIGMPForNTE adds ALL_HOST_MCAST (224.0.0.1). */
    grp = igmp_find_or_create_group(if_index, ALL_HOST_MCAST);
    if (grp == NULL) {
        return IP_NO_RESOURCES;
    }
    if (grp->grefcnt == 0u) {
        grp->grefcnt = 1u;
    }
    return IP_SUCCESS;
}

WASM_EXPORT
uint32_t Igmp_GetVersion(uint32_t if_index) {
    if (if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized) {
        return 0u;
    }
    return (uint32_t)g_igmp_ifs[if_index].version;
}

WASM_EXPORT
IP_STATUS Igmp_SetVersion(uint32_t if_index, uint32_t version) {
    uint32_t i;
    uint32_t s;
    IgmpIfState *ifs;

    if (if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized) {
        return IP_BAD_REQ;
    }
    if (version != IGMPV1 && version != IGMPV2 && version != IGMPV3) {
        return IP_BAD_REQ;
    }

    ifs = &g_igmp_ifs[if_index];
    ifs->version = (BYTE)version;
    ifs->general_timer = 0u;

    for (i = 0; i < IGMP_MAX_GROUPS; i++) {
        IgmpGroupEntry *grp = &g_igmp_groups[i];
        if (!grp->in_use || grp->if_index != if_index) {
            continue;
        }
        for (s = 0; s < IGMP_MAX_SOURCES_PER_GROUP; s++) {
            IgmpSrcEntry *src = &grp->sources[s];
            if (!src->in_use) {
                continue;
            }
            src->xmitleft = 0u;
            src->csmarked = 0u;
            if (igmp_is_source_deletable(src)) {
                igmp_delete_source(src);
            }
        }
        grp->trtimer = 0u;
        grp->changetype = NO_CHANGE;
        grp->xmitleft = 0u;
        igmp_cancel_group_resp_timer(grp);
        if (igmp_is_group_deletable(grp)) {
            igmp_delete_group(grp);
        }
    }
    return IP_SUCCESS;
}

WASM_EXPORT
IP_STATUS Igmp_JoinGroup(uint32_t if_index, IPAddr group_addr) {
    IgmpIfState *ifs;
    IgmpGroupEntry *grp;
    uint32_t was_allowed;

    if (if_index >= IGMP_MAX_IFS || !Igmp_IsClassD(group_addr)) {
        return IP_BAD_REQ;
    }
    ifs = &g_igmp_ifs[if_index];
    if (!ifs->initialized) {
        IP_STATUS st = Igmp_InitInterface(if_index);
        if (st != IP_SUCCESS) {
            return st;
        }
    }

    grp = igmp_find_or_create_group(if_index, group_addr);
    if (grp == NULL) {
        return IP_NO_RESOURCES;
    }

    was_allowed = igmp_is_group_allowed(grp);
    if (grp->grefcnt == 0u && group_addr != ALL_HOST_MCAST) {
        grp->changetype = MODE_CHANGE;
        grp->xmitleft = ifs->robustness;
    }
    grp->grefcnt++;

    if (group_addr != ALL_HOST_MCAST) {
        if (ifs->version == IGMPV3 || !was_allowed) {
            grp->trtimer = Igmp_RandomTicks(UNSOLICITED_REPORT_INTERVAL);
        }
    }
    return IP_SUCCESS;
}

WASM_EXPORT
IP_STATUS Igmp_LeaveGroup(uint32_t if_index, IPAddr group_addr) {
    IgmpIfState *ifs;
    IgmpGroupEntry *grp;

    if (if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized) {
        return IP_BAD_REQ;
    }
    grp = igmp_find_group(if_index, group_addr);
    if (grp == NULL || grp->grefcnt == 0u) {
        return IP_BAD_REQ;
    }
    /* Match NT 5.1 LeaveIGMPAddr: never remove ALL_HOST_MCAST. */
    if (group_addr == ALL_HOST_MCAST) {
        return IP_SUCCESS;
    }

    ifs = &g_igmp_ifs[if_index];
    grp->grefcnt--;
    if (grp->grefcnt == 0u && ifs->version == IGMPV3) {
        grp->changetype = MODE_CHANGE;
        grp->xmitleft = ifs->robustness;
        grp->trtimer = Igmp_RandomTicks(UNSOLICITED_REPORT_INTERVAL);
    }

    if (igmp_is_group_deletable(grp)) {
        igmp_delete_group(grp);
    }
    return IP_SUCCESS;
}

WASM_EXPORT
IP_STATUS Igmp_JoinSource(uint32_t if_index, IPAddr group_addr, IPAddr src_addr) {
    IgmpIfState *ifs;
    IgmpGroupEntry *grp;
    IgmpSrcEntry *src;

    if (if_index >= IGMP_MAX_IFS || !Igmp_IsClassD(group_addr) || src_addr == 0u) {
        return IP_BAD_REQ;
    }
    ifs = &g_igmp_ifs[if_index];
    if (!ifs->initialized) {
        IP_STATUS st = Igmp_InitInterface(if_index);
        if (st != IP_SUCCESS) {
            return st;
        }
    }

    grp = igmp_find_or_create_group(if_index, group_addr);
    if (grp == NULL) {
        return IP_NO_RESOURCES;
    }
    src = igmp_find_or_create_source(grp, src_addr);
    if (src == NULL) {
        if (igmp_is_group_deletable(grp)) {
            igmp_delete_group(grp);
        }
        return IP_NO_RESOURCES;
    }
    if (src->irefcnt == 0u) {
        grp->isrccnt++;
    }
    src->irefcnt++;
    if (ifs->version == IGMPV3) {
        src->xmitleft = ifs->robustness;
        grp->changetype = SOURCE_CHANGE;
        grp->trtimer = Igmp_RandomTicks(UNSOLICITED_REPORT_INTERVAL);
    }
    return IP_SUCCESS;
}

WASM_EXPORT
IP_STATUS Igmp_LeaveSource(uint32_t if_index, IPAddr group_addr, IPAddr src_addr) {
    IgmpGroupEntry *grp;
    IgmpSrcEntry *src;

    if (if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized) {
        return IP_BAD_REQ;
    }
    grp = igmp_find_group(if_index, group_addr);
    if (grp == NULL) {
        return IP_BAD_REQ;
    }
    src = igmp_find_source(grp, src_addr);
    if (src == NULL || src->irefcnt == 0u) {
        return IP_BAD_REQ;
    }
    src->irefcnt--;
    if (src->irefcnt == 0u && grp->isrccnt > 0u) {
        grp->isrccnt--;
    }
    if (igmp_is_source_deletable(src)) {
        igmp_delete_source(src);
    }
    if (igmp_is_group_deletable(grp)) {
        igmp_delete_group(grp);
    }
    return IP_SUCCESS;
}

WASM_EXPORT
IP_STATUS Igmp_BlockSource(uint32_t if_index, IPAddr group_addr, IPAddr src_addr) {
    IgmpGroupEntry *grp;
    IgmpSrcEntry *src;

    if (if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized || src_addr == 0u) {
        return IP_BAD_REQ;
    }
    grp = igmp_find_group(if_index, group_addr);
    if (grp == NULL || grp->grefcnt == 0u) {
        return IP_BAD_REQ;
    }
    src = igmp_find_or_create_source(grp, src_addr);
    if (src == NULL) {
        return IP_NO_RESOURCES;
    }
    src->xrefcnt++;
    return IP_SUCCESS;
}

WASM_EXPORT
IP_STATUS Igmp_UnblockSource(uint32_t if_index, IPAddr group_addr, IPAddr src_addr) {
    IgmpGroupEntry *grp;
    IgmpSrcEntry *src;

    if (if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized) {
        return IP_BAD_REQ;
    }
    grp = igmp_find_group(if_index, group_addr);
    if (grp == NULL) {
        return IP_BAD_REQ;
    }
    src = igmp_find_source(grp, src_addr);
    if (src == NULL || src->xrefcnt == 0u) {
        return IP_BAD_REQ;
    }
    src->xrefcnt--;
    if (igmp_is_source_deletable(src)) {
        igmp_delete_source(src);
    }
    return IP_SUCCESS;
}

WASM_EXPORT
uint32_t Igmp_IsGroupMember(uint32_t if_index, IPAddr group_addr) {
    IgmpGroupEntry *grp;
    if (if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized) {
        return 0u;
    }
    grp = igmp_find_group(if_index, group_addr);
    if (grp == NULL) {
        return 0u;
    }
    return (grp->grefcnt > 0u || grp->isrccnt > 0u) ? 1u : 0u;
}

WASM_EXPORT
ULONG Igmp_GetGroupRefCount(uint32_t if_index, IPAddr group_addr) {
    IgmpGroupEntry *grp;
    if (if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized) {
        return 0u;
    }
    grp = igmp_find_group(if_index, group_addr);
    if (grp == NULL) {
        return 0u;
    }
    return grp->grefcnt;
}

/*
 * Exact port of NT 5.1 IsMCastSourceAllowed:
 *   - PROT_IGMP is always allowed (so queries are never blocked by source filter).
 *   - If source entry exists, check IS_SOURCE_ALLOWED(grp, src).
 *   - Otherwise check IS_GROUP_ALLOWED(grp).
 */
WASM_EXPORT
uint32_t Igmp_IsSourceAllowed(uint32_t if_index, IPAddr group_addr, IPAddr src_addr, BYTE protocol) {
    IgmpGroupEntry *grp;
    IgmpSrcEntry *src;

    if (g_igmp_level != 2u || if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized) {
        return 0u;
    }
    if (protocol == PROT_IGMP) {
        return 1u;
    }
    grp = igmp_find_group(if_index, group_addr);
    if (grp == NULL) {
        return 0u;
    }
    src = igmp_find_source(grp, src_addr);
    if (src != NULL) {
        return igmp_is_source_allowed(grp, src);
    }
    return (grp->grefcnt > 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t Igmp_GetGroupCount(uint32_t if_index) {
    uint32_t i;
    uint32_t count = 0u;
    if (if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized) {
        return 0u;
    }
    for (i = 0; i < IGMP_MAX_GROUPS; i++) {
        if (g_igmp_groups[i].in_use && g_igmp_groups[i].if_index == if_index) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
ULONG Igmp_GetGroupRespTimer(uint32_t if_index, IPAddr group_addr) {
    IgmpGroupEntry *grp = igmp_find_group(if_index, group_addr);
    return (grp != NULL) ? grp->resptimer : 0u;
}

WASM_EXPORT
ULONG Igmp_GetGeneralTimer(uint32_t if_index) {
    if (if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized) {
        return 0u;
    }
    return g_igmp_ifs[if_index].general_timer;
}

/*
 * Process a received IGMP message (NT 5.1 IGMPRcv + IGMPRcvQuery).
 * Returns IP_SUCCESS on valid processing or silent ignore per RFC,
 * IP_BAD_REQ on bad interface or invalid checksum.
 */
WASM_EXPORT
IP_STATUS Igmp_ProcessPacket(uint32_t if_index, IPAddr dst_ip, const BYTE *pkt, uint32_t pkt_len) {
    IgmpIfState *ifs;
    BYTE type;
    IPAddr group_addr;

    if (if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized) {
        return IP_BAD_REQ;
    }
    if (pkt == NULL || pkt_len < IGMP_MIN_HEADER_LEN || !Igmp_VerifyChecksum(pkt, pkt_len)) {
        return IP_BAD_REQ;
    }

    ifs = &g_igmp_ifs[if_index];
    type = pkt[0];
    group_addr = read_be32(pkt + 4);

    if (type == IGMP_QUERY) {
        uint32_t qver = Igmp_DetectQueryVersion(pkt, pkt_len);
        ULONG max_resp;
        ULONG delay_half_sec;
        WORD num_src = 0u;
        BYTE qrv = 0u;
        uint32_t i;

        if (qver == 0u) {
            return IP_SUCCESS;
        }
        if (qver == IGMPV3) {
            qrv = (BYTE)(pkt[8] & 0x07u);
            num_src = read_be16(pkt + 10);
            max_resp = igmp_decode_fp_code(pkt[1]);
        } else if (qver == IGMPV2) {
            if (ifs->version > IGMPV2) {
                Igmp_SetVersion(if_index, IGMPV2);
            }
            max_resp = (ULONG)pkt[1];
            ifs->ver2_timeout = (ULONG)ifs->robustness * DEFAULT_QUERY_INTERVAL + (max_resp + 4u) / 5u;
        } else {
            if (ifs->version > IGMPV1) {
                Igmp_SetVersion(if_index, IGMPV1);
            }
            max_resp = DEFAULT_QUERY_RESP_INTERVAL;
            ifs->ver1_timeout = (ULONG)ifs->robustness * DEFAULT_QUERY_INTERVAL + (max_resp + 4u) / 5u;
        }

        if (qrv != 0u) {
            ifs->robustness = qrv;
        } else if (qver == IGMPV3) {
            ifs->robustness = DEFAULT_ROBUSTNESS;
        }

        delay_half_sec = (max_resp > 5u) ? (max_resp / 5u) : 1u;

        if (group_addr == 0u) {
            /* General Query */
            if (ifs->version == IGMPV3) {
                ULONG ticks = Igmp_RandomTicks(delay_half_sec);
                if (ifs->general_timer == 0u || ticks < ifs->general_timer) {
                    ifs->general_timer = ticks;
                }
            } else {
                for (i = 0; i < IGMP_MAX_GROUPS; i++) {
                    IgmpGroupEntry *grp = &g_igmp_groups[i];
                    if (!grp->in_use || grp->if_index != if_index) {
                        continue;
                    }
                    if (grp->addr == ALL_HOST_MCAST) {
                        continue;
                    }
                    if (igmp_is_group_allowed(grp)) {
                        igmp_reset_group_resp_timer(grp, delay_half_sec);
                    }
                }
            }
        } else if (group_addr != ALL_HOST_MCAST) {
            IgmpGroupEntry *grp = igmp_find_group(if_index, group_addr);
            if (grp != NULL) {
                if (num_src == 0u) {
                    if (igmp_is_group_allowed(grp)) {
                        igmp_reset_group_resp_timer(grp, delay_half_sec);
                    }
                } else {
                    igmp_reset_group_src_timer(grp, delay_half_sec);
                    for (i = 0; i < num_src; i++) {
                        IPAddr saddr = read_be32(pkt + IGMPV3_QUERY_MIN_LEN + i * 4u);
                        IgmpSrcEntry *src = igmp_find_source(grp, saddr);
                        if (src == NULL && grp->grefcnt > 0u) {
                            src = igmp_find_or_create_source(grp, saddr);
                        }
                        if (src != NULL) {
                            src->csmarked = 1u;
                        } else if (igmp_is_group_allowed(grp)) {
                            igmp_reset_group_resp_timer(grp, delay_half_sec);
                            break;
                        }
                    }
                }
                if (igmp_is_group_deletable(grp)) {
                    igmp_delete_group(grp);
                }
            }
        }
        return IP_SUCCESS;
    }

    if (type == IGMP_REPORT_V1 || type == IGMP_REPORT_V2) {
        if (dst_ip == group_addr) {
            IgmpGroupEntry *grp = igmp_find_group(if_index, group_addr);
            if (grp != NULL) {
                igmp_cancel_group_resp_timer(grp);
                if (igmp_is_group_deletable(grp)) {
                    igmp_delete_group(grp);
                }
            }
        }
        return IP_SUCCESS;
    }

    return IP_SUCCESS;
}

/*
 * Advance interface timers by one 500ms tick (NT 5.1 IGMPTimer).
 * Returns the number of reports due on this tick.
 */
WASM_EXPORT
uint32_t Igmp_TimerTick(uint32_t if_index) {
    IgmpIfState *ifs;
    uint32_t reports_due = 0u;
    uint32_t i;
    uint32_t s;

    if (if_index >= IGMP_MAX_IFS || !g_igmp_ifs[if_index].initialized) {
        return 0u;
    }
    ifs = &g_igmp_ifs[if_index];

    if (ifs->ver1_timeout > 0u) {
        ifs->ver1_timeout--;
        if (ifs->ver1_timeout == 0u && ifs->version == IGMPV1) {
            Igmp_SetVersion(if_index, (ifs->ver2_timeout > 0u) ? IGMPV2 : IGMPV3);
        }
    }
    if (ifs->ver2_timeout > 0u) {
        ifs->ver2_timeout--;
        if (ifs->ver2_timeout == 0u && ifs->version == IGMPV2 && ifs->ver1_timeout == 0u) {
            Igmp_SetVersion(if_index, IGMPV3);
        }
    }

    if (ifs->general_timer > 0u) {
        ifs->general_timer--;
        if (ifs->general_timer == 0u) {
            reports_due++;
        }
    }

    for (i = 0; i < IGMP_MAX_GROUPS; i++) {
        IgmpGroupEntry *grp = &g_igmp_groups[i];
        if (!grp->in_use || grp->if_index != if_index) {
            continue;
        }
        if (grp->resptimer > 0u) {
            grp->resptimer--;
            if (grp->resptimer == 0u) {
                reports_due++;
                grp->resptype = NO_RESP;
                for (s = 0; s < IGMP_MAX_SOURCES_PER_GROUP; s++) {
                    if (grp->sources[s].in_use) {
                        grp->sources[s].csmarked = 0u;
                        if (igmp_is_source_deletable(&grp->sources[s])) {
                            igmp_delete_source(&grp->sources[s]);
                        }
                    }
                }
            }
        }
        if (grp->trtimer > 0u) {
            grp->trtimer--;
            if (grp->trtimer == 0u) {
                reports_due++;
                if (grp->xmitleft > 0u) {
                    grp->xmitleft--;
                }
                if (grp->xmitleft > 0u) {
                    grp->trtimer = Igmp_RandomTicks(UNSOLICITED_REPORT_INTERVAL);
                } else {
                    grp->changetype = NO_CHANGE;
                }
            }
        }
        if (igmp_is_group_deletable(grp)) {
            igmp_delete_group(grp);
        }
    }

    ifs->reports_due += reports_due;
    return reports_due;
}
