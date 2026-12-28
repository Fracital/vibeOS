/*
 * ipinip.c - Windows XP SP1 IP-in-IP Tunnel Driver (ipinip.sys)
 * Freestanding C->WASM port of RFC 2003 encapsulation/decapsulation,
 * RFC 1071 IPv4 header checksum, TTL/DF propagation, loop detection,
 * ICMP error translation, and 16-slot tunnel adapter table.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ip/ipinip/):
 *   ipinip.h  - PROTO_IPINIP (4), PROTO_ICMP (1), IP_VERSION_4 (4),
 *               MIN_IP_HEADER_LENGTH (20), MAX_IP_HEADER_LENGTH (60),
 *               IP_VERSION_LEN (0x45), IP_DF_FLAG (0x0040 LE / 0x4000 BE),
 *               DEFAULT_MTU (1500 - 60 = 1440), DEFAULT_SPEED (100000000),
 *               TS_* admin flags, IsUnicastAddr, IsClassDAddr, IsClassEAddr,
 *               HW_NAME_SEED, TUNNEL struct fields and MIB-II counters.
 *   adapter.h - Tunnel adapter lifecycle declarations (CreateTunnel,
 *               DeleteTunnel, FindTunnel, IpIpAddAddress, etc.).
 *   send.c    - IpIpTransmit encapsulation path: outer IP_HEADER fields,
 *               RFC 2003 p.6 self-encapsulation / remote-endpoint loop check,
 *               DF bit copy, Class E rejection, tx counters.
 *   rcv.c     - IpIpRcvDatagram decapsulation path: outer header checks,
 *               tunnel lookup (REMADDR=outer_src, LOCALADDR=outer_dst),
 *               length validation, Class E rejection, rx counters.
 *   icmpfn.h  - ICMP_TYPE_DEST_UNREACHABLE (3), ICMP_TYPE_TIME_EXCEEDED (11),
 *               ICMP_CODE_NET/HOST/PROTO/PORT_UNREACHABLE, ICMP_CODE_DGRAM_TOO_BIG (4).
 *   icmpfn.c  - HandleTimeExceeded, HandleDestUnreachable (MTU reduction and
 *               marking tunnel non-operational with TS_TTL_TOO_LOW / TS_DEST_UNREACH).
 *
 * Conventions:
 *   - All exported function parameters use uint32_t to avoid wasm32 signext i8.
 *   - IPv4 address parameters (local_ip, remote_ip, inner_src, inner_dst,
 *     outer_src, outer_dst) are host-order big-endian values: 0xAABBCCDD = A.B.C.D.
 *   - All buffers are static to respect the 64 KiB wasm32 stack limit.
 *   - Zero libc imports: static byte loops only, no 64-bit multiplies.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 ipinip.h / icmpfn.h constants                               */
/* ------------------------------------------------------------------ */

#define PROTO_ICMP                  1u
#define PROTO_IPINIP                4u
#define IP_VERSION_4                4u
#define MIN_IP_HEADER_LENGTH        20u
#define MAX_IP_HEADER_LENGTH        60u
#define ICMP_HEADER_LENGTH          8u
#define IP_VERSION_LEN              0x45u

/* Network byte order DF bit (bit 14 of Flags+Fragment Offset word).
 * ipinip.h defines IP_DF_FLAG as 0x0040 for little-endian wire layout. */
#define IP_DF_BIT_BE                0x4000u
#define IP_FRAG_MASK_BE             0x1FFFu

#define DEFAULT_MTU                 (1500u - 60u)
#define DEFAULT_TTL                 128u
#define DEFAULT_SPEED               100000000u
#define ARP_802_ADDR_LENGTH         6u

#define INVALID_IP_ADDRESS          0x00000000u

/* Tunnel state bits stored in dwAdminState (ipinip.h) */
#define TS_ADDRESS_PRESENT          0x01000000u
#define TS_ADDRESS_REACHABLE        0x02000000u
#define TS_DELETING                 0x04000000u
#define TS_MAPPED                   0x08000000u
#define TS_DEST_UNREACH             0x10000000u
#define TS_TTL_TOO_LOW              0x20000000u
#define TS_ERROR_BITS               (TS_DEST_UNREACH | TS_TTL_TOO_LOW)

/* MIB-II admin and operational states */
#define IF_ADMIN_STATUS_UP          1u
#define IF_ADMIN_STATUS_DOWN        2u
#define IF_OPER_STATUS_NON_OP       0u
#define IF_OPER_STATUS_OPERATIONAL  1u

/* ICMP types and codes (icmpfn.h) */
#define ICMP_TYPE_DEST_UNREACHABLE  3u
#define ICMP_TYPE_TIME_EXCEEDED     11u
#define ICMP_TYPE_PARAM_PROBLEM     12u

#define ICMP_CODE_NET_UNREACHABLE   0u
#define ICMP_CODE_HOST_UNREACHABLE  1u
#define ICMP_CODE_PROTO_UNREACHABLE 2u
#define ICMP_CODE_PORT_UNREACHABLE  3u
#define ICMP_CODE_DGRAM_TOO_BIG     4u

/* Tunnel table limits and scratch buffers */
#define IPINIP_MAX_TUNNELS          16u
#define IPINIP_WORK_BUF_SIZE        2048u

/* DF propagation modes for ipinip_encap_raw */
#define IPINIP_DF_COPY              0u
#define IPINIP_DF_CLEAR             1u
#define IPINIP_DF_SET               2u

/* Loop / self-encapsulation detection bitmask */
#define IPINIP_LOOP_NONE            0x00u
#define IPINIP_LOOP_LOCAL_EQ_REMOTE 0x01u
#define IPINIP_LOOP_DST_EQ_REMOTE   0x02u
#define IPINIP_LOOP_SRC_EQ_LOCAL    0x04u
#define IPINIP_LOOP_SRC_EQ_REMOTE   0x08u
#define IPINIP_LOOP_DST_EQ_LOCAL    0x10u

/* ICMP translation action codes */
#define IPINIP_ICMP_IGNORE          0u
#define IPINIP_ICMP_DOWN_UNREACH    1u
#define IPINIP_ICMP_DOWN_TTL        2u
#define IPINIP_ICMP_UPDATE_MTU      3u

/* Error return codes (negative int32_t) */
#define IPINIP_ERR_INVALID_SLOT     (-1)
#define IPINIP_ERR_TABLE_FULL       (-2)
#define IPINIP_ERR_BAD_ADDR         (-3)
#define IPINIP_ERR_NULL_BUF         (-4)
#define IPINIP_ERR_SHORT_PKT        (-5)
#define IPINIP_ERR_BUF_TOO_SMALL    (-6)
#define IPINIP_ERR_BAD_VERSION      (-7)
#define IPINIP_ERR_BAD_IHL          (-8)
#define IPINIP_ERR_BAD_LENGTH       (-9)
#define IPINIP_ERR_BAD_PROTO        (-10)
#define IPINIP_ERR_BAD_CHECKSUM     (-11)
#define IPINIP_ERR_CLASS_E          (-12)
#define IPINIP_ERR_LOOP             (-13)
#define IPINIP_ERR_MTU_EXCEEDED     (-14)
#define IPINIP_ERR_TTL_EXCEEDED     (-15)
#define IPINIP_ERR_TUNNEL_DOWN      (-16)
#define IPINIP_ERR_ENDPOINT_MISMATCH (-17)

/* ------------------------------------------------------------------ */
/* Tunnel adapter slot structure (mirrors TUNNEL in ipinip.h)         */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t in_use;
    uint32_t if_index;
    uint32_t local_ip;      /* LOCALADDR (big-endian u32) */
    uint32_t remote_ip;     /* REMADDR (big-endian u32) */
    uint32_t mtu;           /* ulMtu */
    uint32_t ttl;           /* byTtl */
    uint32_t admin_state;   /* IF_ADMIN_STATUS_UP / DOWN */
    uint32_t admin_flags;   /* TS_* bits */
    uint32_t oper_state;    /* IF_OPER_STATUS_OPERATIONAL / NON_OP */

    uint32_t tx_packets;
    uint32_t tx_bytes;      /* ulOutOctets */
    uint32_t rx_packets;
    uint32_t rx_bytes;      /* ulInOctets */

    uint32_t out_uni_pkts;
    uint32_t out_nonuni_pkts;
    uint32_t out_errors;
    uint32_t out_discards;

    uint32_t in_uni_pkts;
    uint32_t in_nonuni_pkts;
    uint32_t in_errors;
    uint32_t in_discards;

    uint8_t  hw_addr[ARP_802_ADDR_LENGTH];
} IpIpTunnel;

static IpIpTunnel g_tunnels[IPINIP_MAX_TUNNELS];
static uint32_t g_next_if_index = 1u;

static uint8_t g_work_buf[IPINIP_WORK_BUF_SIZE];
static uint8_t g_out_buf[IPINIP_WORK_BUF_SIZE];

/* ------------------------------------------------------------------ */
/* Internal byte helpers (no libc memcpy/memset imports)              */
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

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static void write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static void clear_tunnel_slot(IpIpTunnel *t) {
    uint8_t *p = (uint8_t *)t;
    zero_bytes(p, (uint32_t)sizeof(IpIpTunnel));
}

static uint32_t is_unicast_be(uint32_t ip_be) {
    uint32_t first = (ip_be >> 24) & 0xFFu;
    return (first < 0xE0u) ? 1u : 0u;
}

static uint32_t is_class_d_be(uint32_t ip_be) {
    uint32_t first = (ip_be >> 24) & 0xFFu;
    return ((first & 0xF0u) == 0xE0u) ? 1u : 0u;
}

static uint32_t is_class_e_be(uint32_t ip_be) {
    uint32_t first = (ip_be >> 24) & 0xFFu;
    return ((first & 0xF8u) == 0xF0u) ? 1u : 0u;
}

/* RFC 1071 ones-complement checksum returned in host value matching BE bytes. */
static uint16_t compute_rfc1071(const uint8_t *data, uint32_t len) {
    uint32_t sum = 0u;
    uint32_t i = 0u;

    while (i + 1u < len) {
        uint32_t word = ((uint32_t)data[i] << 8) | (uint32_t)data[i + 1u];
        sum += word;
        i += 2u;
    }
    if (i < len) {
        sum += ((uint32_t)data[i] << 8);
    }

    while ((sum >> 16) != 0u) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (uint16_t)(~sum & 0xFFFFu);
}

static uint32_t check_loop_mask(
    uint32_t local_ip,
    uint32_t remote_ip,
    uint32_t inner_src,
    uint32_t inner_dst
) {
    uint32_t mask = IPINIP_LOOP_NONE;

    if (local_ip == remote_ip) {
        mask |= IPINIP_LOOP_LOCAL_EQ_REMOTE;
    }
    /* NT 5.1 send.c / RFC 2003 p.6: inner dest matching remote endpoint */
    if (inner_dst == remote_ip) {
        mask |= IPINIP_LOOP_DST_EQ_REMOTE;
    }
    /* RFC 2003 p.6: inner source matching router's own address */
    if (inner_src == local_ip) {
        mask |= IPINIP_LOOP_SRC_EQ_LOCAL;
    }
    if (inner_src == remote_ip) {
        mask |= IPINIP_LOOP_SRC_EQ_REMOTE;
    }
    if (inner_dst == local_ip) {
        mask |= IPINIP_LOOP_DST_EQ_LOCAL;
    }
    return mask;
}

static int32_t build_encap_packet(
    uint32_t outer_src,
    uint32_t outer_dst,
    uint32_t ttl_override,
    uint32_t df_mode,
    uint32_t tunnel_mtu,
    uint32_t enforce_mtu,
    const uint8_t *inner,
    uint32_t inner_len,
    uint8_t *out,
    uint32_t out_cap
) {
    uint8_t inner_ver;
    uint32_t inner_ihl;
    uint32_t inner_total_len;
    uint8_t inner_tos;
    uint16_t inner_id;
    uint16_t inner_flagoff;
    uint8_t inner_ttl;
    uint8_t outer_ttl;
    uint16_t outer_flagoff;
    uint32_t outer_total_len;
    uint32_t inner_src;
    uint32_t inner_dst;
    uint16_t csum;

    if (inner == (const uint8_t *)0 || out == (uint8_t *)0) {
        return IPINIP_ERR_NULL_BUF;
    }
    if (inner_len < MIN_IP_HEADER_LENGTH) {
        return IPINIP_ERR_SHORT_PKT;
    }

    inner_ver = (uint8_t)((inner[0] >> 4) & 0x0Fu);
    if (inner_ver != IP_VERSION_4) {
        return IPINIP_ERR_BAD_VERSION;
    }
    inner_ihl = (uint32_t)(inner[0] & 0x0Fu) << 2;
    if (inner_ihl < MIN_IP_HEADER_LENGTH || inner_ihl > inner_len) {
        return IPINIP_ERR_BAD_IHL;
    }

    inner_total_len = (uint32_t)read_be16(inner + 2u);
    if (inner_total_len < inner_ihl || inner_total_len > inner_len) {
        return IPINIP_ERR_BAD_LENGTH;
    }

    inner_tos = inner[1];
    inner_id = read_be16(inner + 4u);
    inner_flagoff = read_be16(inner + 6u);
    inner_ttl = inner[8];
    inner_src = read_be32(inner + 12u);
    inner_dst = read_be32(inner + 16u);

    if (is_class_e_be(inner_dst) != 0u) {
        return IPINIP_ERR_CLASS_E;
    }

    if (check_loop_mask(outer_src, outer_dst, inner_src, inner_dst) != IPINIP_LOOP_NONE) {
        return IPINIP_ERR_LOOP;
    }

    if (enforce_mtu != 0u && inner_total_len > tunnel_mtu) {
        return IPINIP_ERR_MTU_EXCEEDED;
    }

    outer_total_len = inner_total_len + MIN_IP_HEADER_LENGTH;
    if (outer_total_len > 0xFFFFu) {
        return IPINIP_ERR_BAD_LENGTH;
    }
    if (outer_total_len > out_cap) {
        return IPINIP_ERR_BUF_TOO_SMALL;
    }

    /* TTL handling: ttl_override 1..255 uses fixed tunnel TTL (NT 5.1 send.c),
     * while ttl_override == 0 decrements inner TTL per RFC 2003 propagation. */
    if (ttl_override == 0u) {
        if (inner_ttl <= 1u) {
            return IPINIP_ERR_TTL_EXCEEDED;
        }
        outer_ttl = (uint8_t)(inner_ttl - 1u);
    } else if (ttl_override > 255u) {
        outer_ttl = 255u;
    } else {
        outer_ttl = (uint8_t)ttl_override;
    }

    /* DF bit handling: NT 5.1 send.c copies inner DF bit only. */
    if (df_mode == IPINIP_DF_CLEAR) {
        outer_flagoff = 0u;
    } else if (df_mode == IPINIP_DF_SET) {
        outer_flagoff = (uint16_t)IP_DF_BIT_BE;
    } else {
        outer_flagoff = (uint16_t)(inner_flagoff & IP_DF_BIT_BE);
    }

    /* Write inner payload first so overlapping buffers (out == inner + 20)
     * do not break; standard callers use separate buffers. */
    copy_bytes(out + MIN_IP_HEADER_LENGTH, inner, inner_total_len);

    /* Outer 20-byte IPv4 header (send.c IpIpTransmit) */
    out[0] = (uint8_t)IP_VERSION_LEN;
    out[1] = inner_tos;
    write_be16(out + 2u, (uint16_t)outer_total_len);
    write_be16(out + 4u, inner_id);
    write_be16(out + 6u, outer_flagoff);
    out[8] = outer_ttl;
    out[9] = (uint8_t)PROTO_IPINIP;
    write_be16(out + 10u, 0u);
    write_be32(out + 12u, outer_src);
    write_be32(out + 16u, outer_dst);

    csum = compute_rfc1071(out, MIN_IP_HEADER_LENGTH);
    write_be16(out + 10u, csum);

    return (int32_t)outer_total_len;
}

static int32_t parse_and_decap_packet(
    uint32_t expected_local,
    uint32_t expected_remote,
    uint32_t check_endpoints,
    const uint8_t *pkt,
    uint32_t pkt_len,
    uint8_t *out,
    uint32_t out_cap,
    uint32_t *out_inner_dst
) {
    uint8_t outer_ver;
    uint32_t outer_ihl;
    uint32_t outer_total_len;
    uint8_t outer_ttl;
    uint8_t outer_proto;
    uint32_t outer_src;
    uint32_t outer_dst;
    uint16_t outer_csum;
    const uint8_t *inner;
    uint32_t inner_avail;
    uint8_t inner_ver;
    uint32_t inner_ihl;
    uint32_t inner_total_len;
    uint32_t inner_dst;

    if (pkt == (const uint8_t *)0 || out == (uint8_t *)0) {
        return IPINIP_ERR_NULL_BUF;
    }
    if (pkt_len < MIN_IP_HEADER_LENGTH * 2u) {
        return IPINIP_ERR_SHORT_PKT;
    }

    outer_ver = (uint8_t)((pkt[0] >> 4) & 0x0Fu);
    if (outer_ver != IP_VERSION_4) {
        return IPINIP_ERR_BAD_VERSION;
    }
    outer_ihl = (uint32_t)(pkt[0] & 0x0Fu) << 2;
    if (outer_ihl < MIN_IP_HEADER_LENGTH || outer_ihl + MIN_IP_HEADER_LENGTH > pkt_len) {
        return IPINIP_ERR_BAD_IHL;
    }

    outer_total_len = (uint32_t)read_be16(pkt + 2u);
    if (outer_total_len != pkt_len) {
        return IPINIP_ERR_BAD_LENGTH;
    }

    outer_ttl = pkt[8];
    if (outer_ttl == 0u) {
        return IPINIP_ERR_TTL_EXCEEDED;
    }

    outer_proto = pkt[9];
    if (outer_proto != PROTO_IPINIP) {
        return IPINIP_ERR_BAD_PROTO;
    }

    outer_csum = compute_rfc1071(pkt, outer_ihl);
    if (outer_csum != 0u) {
        return IPINIP_ERR_BAD_CHECKSUM;
    }

    outer_src = read_be32(pkt + 12u);
    outer_dst = read_be32(pkt + 16u);

    /* rcv.c: REMADDR = dwSrcAddr, LOCALADDR = dwDestAddr */
    if (check_endpoints != 0u) {
        if (outer_src != expected_remote || outer_dst != expected_local) {
            return IPINIP_ERR_ENDPOINT_MISMATCH;
        }
    }

    inner = pkt + outer_ihl;
    inner_avail = pkt_len - outer_ihl;

    inner_ver = (uint8_t)((inner[0] >> 4) & 0x0Fu);
    if (inner_ver != IP_VERSION_4) {
        return IPINIP_ERR_BAD_VERSION;
    }
    inner_ihl = (uint32_t)(inner[0] & 0x0Fu) << 2;
    if (inner_ihl < MIN_IP_HEADER_LENGTH || inner_ihl > inner_avail) {
        return IPINIP_ERR_BAD_IHL;
    }

    inner_total_len = (uint32_t)read_be16(inner + 2u);
    if (inner_total_len != inner_avail) {
        return IPINIP_ERR_BAD_LENGTH;
    }

    inner_dst = read_be32(inner + 16u);
    if (out_inner_dst != (uint32_t *)0) {
        *out_inner_dst = inner_dst;
    }

    if (is_class_e_be(inner_dst) != 0u) {
        return IPINIP_ERR_CLASS_E;
    }

    if (inner_total_len > out_cap) {
        return IPINIP_ERR_BUF_TOO_SMALL;
    }

    copy_bytes(out, inner, inner_total_len);
    return (int32_t)inner_total_len;
}

/* ------------------------------------------------------------------ */
/* Exported scratch buffer accessors                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t ipinip_get_work_buf(void) {
    return (uint32_t)(uintptr_t)g_work_buf;
}

WASM_EXPORT
uint32_t ipinip_get_work_buf_size(void) {
    return IPINIP_WORK_BUF_SIZE;
}

WASM_EXPORT
uint32_t ipinip_get_out_buf(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT
uint32_t ipinip_get_out_buf_size(void) {
    return IPINIP_WORK_BUF_SIZE;
}

/* ------------------------------------------------------------------ */
/* Exported RFC 1071 checksum helpers                                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t ipinip_checksum_rfc1071(uint32_t ptr, uint32_t len) {
    if (ptr == 0u || len == 0u) {
        return 0u;
    }
    return (uint32_t)compute_rfc1071((const uint8_t *)(uintptr_t)ptr, len);
}

WASM_EXPORT
uint32_t ipinip_verify_header_checksum(uint32_t hdr_ptr, uint32_t hdr_len) {
    const uint8_t *hdr;
    if (hdr_ptr == 0u || hdr_len < MIN_IP_HEADER_LENGTH || hdr_len > MAX_IP_HEADER_LENGTH) {
        return 0u;
    }
    hdr = (const uint8_t *)(uintptr_t)hdr_ptr;
    return (compute_rfc1071(hdr, hdr_len) == 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ipinip_update_header_checksum(uint32_t hdr_ptr, uint32_t hdr_len) {
    uint8_t *hdr;
    uint16_t csum;
    if (hdr_ptr == 0u || hdr_len < MIN_IP_HEADER_LENGTH || hdr_len > MAX_IP_HEADER_LENGTH) {
        return 0u;
    }
    hdr = (uint8_t *)(uintptr_t)hdr_ptr;
    write_be16(hdr + 10u, 0u);
    csum = compute_rfc1071(hdr, hdr_len);
    write_be16(hdr + 10u, csum);
    return (uint32_t)csum;
}

/* ------------------------------------------------------------------ */
/* Exported address & MTU helpers (ipinip.h)                          */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t ipinip_is_unicast(uint32_t ip_be) {
    return is_unicast_be(ip_be);
}

WASM_EXPORT
uint32_t ipinip_is_class_d(uint32_t ip_be) {
    return is_class_d_be(ip_be);
}

WASM_EXPORT
uint32_t ipinip_is_class_e(uint32_t ip_be) {
    return is_class_e_be(ip_be);
}

/* RFC 2003: inner MTU = outer MTU - 20 (MIN_IP_HEADER_LENGTH). */
WASM_EXPORT
uint32_t ipinip_inner_mtu(uint32_t outer_mtu) {
    return (outer_mtu > MIN_IP_HEADER_LENGTH) ? (outer_mtu - MIN_IP_HEADER_LENGTH) : 0u;
}

/* NT 5.1 icmpfn.c conservative subtraction: outer MTU - 60 (MAX_IP_HEADER_LENGTH). */
WASM_EXPORT
uint32_t ipinip_inner_mtu_conservative(uint32_t outer_mtu) {
    return (outer_mtu > MAX_IP_HEADER_LENGTH) ? (outer_mtu - MAX_IP_HEADER_LENGTH) : 0u;
}

/* ------------------------------------------------------------------ */
/* Exported loop detector & ICMP error translation                    */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t ipinip_check_loop(
    uint32_t local_ip,
    uint32_t remote_ip,
    uint32_t inner_src,
    uint32_t inner_dst
) {
    return check_loop_mask(local_ip, remote_ip, inner_src, inner_dst);
}

WASM_EXPORT
uint32_t ipinip_translate_icmp_error(
    uint32_t slot,
    uint32_t icmp_type,
    uint32_t icmp_code,
    uint32_t next_hop_mtu,
    uint32_t outer_src,
    uint32_t outer_dst
) {
    IpIpTunnel *t;
    uint32_t new_mtu;

    if (slot >= IPINIP_MAX_TUNNELS || g_tunnels[slot].in_use == 0u) {
        return IPINIP_ICMP_IGNORE;
    }
    t = &g_tunnels[slot];

    /* Only translate ICMP errors for packets matching this tunnel's endpoints */
    if (outer_src != t->local_ip || outer_dst != t->remote_ip) {
        return IPINIP_ICMP_IGNORE;
    }

    if (icmp_type == ICMP_TYPE_TIME_EXCEEDED) {
        /* icmpfn.c HandleTimeExceeded */
        t->oper_state = IF_OPER_STATUS_NON_OP;
        t->admin_flags |= TS_TTL_TOO_LOW;
        return IPINIP_ICMP_DOWN_TTL;
    }

    if (icmp_type == ICMP_TYPE_DEST_UNREACHABLE) {
        /* icmpfn.c HandleDestUnreachable */
        if (icmp_code == ICMP_CODE_DGRAM_TOO_BIG) {
            new_mtu = (next_hop_mtu > MIN_IP_HEADER_LENGTH)
                          ? (next_hop_mtu - MIN_IP_HEADER_LENGTH)
                          : 0u;
            if (new_mtu > 0u && new_mtu < t->mtu) {
                t->mtu = new_mtu;
                return IPINIP_ICMP_UPDATE_MTU;
            }
            return IPINIP_ICMP_IGNORE;
        }
        if (icmp_code == ICMP_CODE_NET_UNREACHABLE ||
            icmp_code == ICMP_CODE_HOST_UNREACHABLE ||
            icmp_code == ICMP_CODE_PROTO_UNREACHABLE) {
            t->oper_state = IF_OPER_STATUS_NON_OP;
            t->admin_flags |= TS_DEST_UNREACH;
            return IPINIP_ICMP_DOWN_UNREACH;
        }
    }

    return IPINIP_ICMP_IGNORE;
}

/* ------------------------------------------------------------------ */
/* Exported stateless RFC 2003 encap/decap helpers                    */
/* ------------------------------------------------------------------ */

WASM_EXPORT
int32_t ipinip_encap_raw(
    uint32_t outer_src,
    uint32_t outer_dst,
    uint32_t ttl_override,
    uint32_t df_mode,
    uint32_t inner_ptr,
    uint32_t inner_len,
    uint32_t out_ptr,
    uint32_t out_cap
) {
    return build_encap_packet(
        outer_src,
        outer_dst,
        ttl_override,
        df_mode,
        0xFFFFu,
        0u,
        (const uint8_t *)(uintptr_t)inner_ptr,
        inner_len,
        (uint8_t *)(uintptr_t)out_ptr,
        out_cap
    );
}

WASM_EXPORT
int32_t ipinip_decap_raw(
    uint32_t expected_local,
    uint32_t expected_remote,
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t out_ptr,
    uint32_t out_cap
) {
    uint32_t check_ep = (expected_local != 0u || expected_remote != 0u) ? 1u : 0u;
    return parse_and_decap_packet(
        expected_local,
        expected_remote,
        check_ep,
        (const uint8_t *)(uintptr_t)pkt_ptr,
        pkt_len,
        (uint8_t *)(uintptr_t)out_ptr,
        out_cap,
        (uint32_t *)0
    );
}

/* ------------------------------------------------------------------ */
/* Exported 16-slot tunnel adapter table (ipinip.h / adapter.h)       */
/* ------------------------------------------------------------------ */

WASM_EXPORT
void ipinip_reset(void) {
    uint32_t i;
    for (i = 0u; i < IPINIP_MAX_TUNNELS; i++) {
        clear_tunnel_slot(&g_tunnels[i]);
    }
    g_next_if_index = 1u;
    zero_bytes(g_work_buf, IPINIP_WORK_BUF_SIZE);
    zero_bytes(g_out_buf, IPINIP_WORK_BUF_SIZE);
}

WASM_EXPORT
int32_t ipinip_tunnel_create(
    uint32_t local_ip,
    uint32_t remote_ip,
    uint32_t mtu,
    uint32_t ttl
) {
    uint32_t i;
    IpIpTunnel *t;

    if (local_ip == INVALID_IP_ADDRESS || remote_ip == INVALID_IP_ADDRESS) {
        return IPINIP_ERR_BAD_ADDR;
    }
    if (local_ip == remote_ip) {
        return IPINIP_ERR_LOOP;
    }

    /* Find first free slot */
    for (i = 0u; i < IPINIP_MAX_TUNNELS; i++) {
        if (g_tunnels[i].in_use == 0u) {
            break;
        }
    }
    if (i >= IPINIP_MAX_TUNNELS) {
        return IPINIP_ERR_TABLE_FULL;
    }

    t = &g_tunnels[i];
    clear_tunnel_slot(t);
    t->in_use = 1u;
    t->if_index = g_next_if_index++;
    t->local_ip = local_ip;
    t->remote_ip = remote_ip;
    t->mtu = (mtu == 0u) ? DEFAULT_MTU : mtu;
    t->ttl = (ttl == 0u) ? DEFAULT_TTL : ((ttl > 255u) ? 255u : ttl);
    t->admin_state = IF_ADMIN_STATUS_UP;
    t->admin_flags = TS_ADDRESS_PRESENT | TS_ADDRESS_REACHABLE | TS_MAPPED;
    t->oper_state = IF_OPER_STATUS_OPERATIONAL;

    /* BuildHardwareAddrFromIndex (ipinip.h: HW_NAME_SEED "\0SExx\0") */
    t->hw_addr[0] = 0u;
    t->hw_addr[1] = (uint8_t)'S';
    t->hw_addr[2] = (uint8_t)'E';
    t->hw_addr[3] = (uint8_t)((t->if_index >> 8) & 0xFFu);
    t->hw_addr[4] = (uint8_t)(t->if_index & 0xFFu);
    t->hw_addr[5] = 0u;

    return (int32_t)i;
}

WASM_EXPORT
int32_t ipinip_tunnel_delete(uint32_t slot) {
    if (slot >= IPINIP_MAX_TUNNELS || g_tunnels[slot].in_use == 0u) {
        return IPINIP_ERR_INVALID_SLOT;
    }
    clear_tunnel_slot(&g_tunnels[slot]);
    return 0;
}

WASM_EXPORT
int32_t ipinip_tunnel_find(uint32_t local_ip, uint32_t remote_ip) {
    uint32_t i;
    for (i = 0u; i < IPINIP_MAX_TUNNELS; i++) {
        if (g_tunnels[i].in_use != 0u &&
            g_tunnels[i].local_ip == local_ip &&
            g_tunnels[i].remote_ip == remote_ip) {
            return (int32_t)i;
        }
    }
    return IPINIP_ERR_INVALID_SLOT;
}

WASM_EXPORT
int32_t ipinip_tunnel_set_admin(uint32_t slot, uint32_t admin_state) {
    IpIpTunnel *t;
    if (slot >= IPINIP_MAX_TUNNELS || g_tunnels[slot].in_use == 0u) {
        return IPINIP_ERR_INVALID_SLOT;
    }
    t = &g_tunnels[slot];
    t->admin_state = (admin_state == IF_ADMIN_STATUS_UP)
                         ? IF_ADMIN_STATUS_UP
                         : IF_ADMIN_STATUS_DOWN;
    if (t->admin_state == IF_ADMIN_STATUS_DOWN) {
        t->oper_state = IF_OPER_STATUS_NON_OP;
    } else {
        t->admin_flags &= ~TS_ERROR_BITS;
    }
    return 0;
}

WASM_EXPORT
int32_t ipinip_tunnel_set_oper(uint32_t slot, uint32_t oper_state) {
    IpIpTunnel *t;
    if (slot >= IPINIP_MAX_TUNNELS || g_tunnels[slot].in_use == 0u) {
        return IPINIP_ERR_INVALID_SLOT;
    }
    t = &g_tunnels[slot];
    t->oper_state = (oper_state == IF_OPER_STATUS_OPERATIONAL)
                        ? IF_OPER_STATUS_OPERATIONAL
                        : IF_OPER_STATUS_NON_OP;
    if (t->oper_state == IF_OPER_STATUS_OPERATIONAL) {
        t->admin_flags &= ~TS_ERROR_BITS;
    }
    return 0;
}

WASM_EXPORT
int32_t ipinip_tunnel_set_mtu(uint32_t slot, uint32_t mtu) {
    if (slot >= IPINIP_MAX_TUNNELS || g_tunnels[slot].in_use == 0u) {
        return IPINIP_ERR_INVALID_SLOT;
    }
    g_tunnels[slot].mtu = mtu;
    return 0;
}

WASM_EXPORT
int32_t ipinip_tunnel_set_ttl(uint32_t slot, uint32_t ttl) {
    if (slot >= IPINIP_MAX_TUNNELS || g_tunnels[slot].in_use == 0u) {
        return IPINIP_ERR_INVALID_SLOT;
    }
    g_tunnels[slot].ttl = (ttl > 255u) ? 255u : ttl;
    return 0;
}

WASM_EXPORT
int32_t ipinip_encap(
    uint32_t slot,
    uint32_t inner_ptr,
    uint32_t inner_len,
    uint32_t out_ptr,
    uint32_t out_cap
) {
    IpIpTunnel *t;
    const uint8_t *inner;
    uint32_t inner_dst = 0u;
    int32_t rc;

    if (slot >= IPINIP_MAX_TUNNELS || g_tunnels[slot].in_use == 0u) {
        return IPINIP_ERR_INVALID_SLOT;
    }
    t = &g_tunnels[slot];

    if (t->admin_state != IF_ADMIN_STATUS_UP ||
        t->oper_state != IF_OPER_STATUS_OPERATIONAL) {
        t->out_discards++;
        return IPINIP_ERR_TUNNEL_DOWN;
    }

    inner = (const uint8_t *)(uintptr_t)inner_ptr;
    if (inner != (const uint8_t *)0 && inner_len >= MIN_IP_HEADER_LENGTH) {
        inner_dst = read_be32(inner + 16u);
    }

    rc = build_encap_packet(
        t->local_ip,
        t->remote_ip,
        t->ttl,
        IPINIP_DF_COPY,
        t->mtu,
        1u,
        inner,
        inner_len,
        (uint8_t *)(uintptr_t)out_ptr,
        out_cap
    );

    if (rc < 0) {
        t->out_errors++;
        return rc;
    }

    if (is_unicast_be(inner_dst) != 0u) {
        t->out_uni_pkts++;
    } else {
        t->out_nonuni_pkts++;
    }
    t->tx_packets++;
    t->tx_bytes += (uint32_t)rc;
    return rc;
}

WASM_EXPORT
int32_t ipinip_decap(
    uint32_t slot,
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t out_ptr,
    uint32_t out_cap
) {
    IpIpTunnel *t;
    uint32_t inner_dst = 0u;
    int32_t rc;

    if (slot >= IPINIP_MAX_TUNNELS || g_tunnels[slot].in_use == 0u) {
        return IPINIP_ERR_INVALID_SLOT;
    }
    t = &g_tunnels[slot];

    if (t->admin_state != IF_ADMIN_STATUS_UP ||
        t->oper_state != IF_OPER_STATUS_OPERATIONAL) {
        t->in_discards++;
        return IPINIP_ERR_TUNNEL_DOWN;
    }

    rc = parse_and_decap_packet(
        t->local_ip,
        t->remote_ip,
        1u,
        (const uint8_t *)(uintptr_t)pkt_ptr,
        pkt_len,
        (uint8_t *)(uintptr_t)out_ptr,
        out_cap,
        &inner_dst
    );

    if (rc < 0) {
        t->in_errors++;
        return rc;
    }

    if (is_unicast_be(inner_dst) != 0u) {
        t->in_uni_pkts++;
    } else {
        t->in_nonuni_pkts++;
    }
    t->rx_packets++;
    t->rx_bytes += pkt_len;
    return rc;
}

/* ------------------------------------------------------------------ */
/* Tunnel slot getters                                                */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t ipinip_tunnel_get_count(void) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0u; i < IPINIP_MAX_TUNNELS; i++) {
        if (g_tunnels[i].in_use != 0u) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_local_ip(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].local_ip : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_remote_ip(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].remote_ip : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_mtu(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].mtu : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_ttl(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].ttl : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_admin_state(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].admin_state : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_admin_flags(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].admin_flags : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_oper_state(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].oper_state : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_tx_packets(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].tx_packets : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_tx_bytes(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].tx_bytes : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_rx_packets(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].rx_packets : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_rx_bytes(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].rx_bytes : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_in_errors(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].in_errors : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_in_discards(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].in_discards : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_out_errors(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].out_errors : 0u;
}

WASM_EXPORT
uint32_t ipinip_tunnel_get_out_discards(uint32_t slot) {
    return (slot < IPINIP_MAX_TUNNELS && g_tunnels[slot].in_use != 0u)
               ? g_tunnels[slot].out_discards : 0u;
}
