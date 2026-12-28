/*
 * nt51-ipx.c - Windows XP SP1 NWLink IPX Driver (nwlnkipx.sys)
 * Freestanding C->WASM port of core 30-byte IPX header codec,
 * Ethernet framing and well-known socket classifiers, RIP/SAP
 * entry codecs, and a 32-entry IPX network routing table.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/inc/isnipx.h       - IPX_HEADER, RIP_NETWORK_ENTRY, RIP_PACKET,
 *                            ISN_FRAME_TYPE_*, RIP_*, SAP_*, NB_SOCKET,
 *                            REORDER_USHORT, REORDER_ULONG
 *   net/nwlink/inc/bind.h  - IPX_ROUTE_ENTRY, IPX_ROUTER_* flags
 *   net/nwlink/ipx/ind.c   - Ethernet II / 802.3 / 802.2 / SNAP detection
 *                            and DefHeaderSizes[] (14, 14, 17, 22)
 *   net/nwlink/ipx/rip.c   - RipGetLocalTarget, RipProcessResponse,
 *                            RipInsertLocalNetwork, unreachable hops=16
 *   net/nwlink/ipx/mac.h   - NDIS medium/MAC header definitions
 *   net/nwlink/ipx/ipxtypes.h - PACKET_HEADER_SIZE, IPX protocol types
 *
 * All exported scalar parameters use uint32_t to avoid wasm signext i8.
 * Zero libc imports: no memcpy/memset/stack-heavy locals.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 IPX constants (net/inc/isnipx.h and net/nwlink/inc/bind.h)  */
/* ------------------------------------------------------------------ */

#define IPX_WIRE_HEADER_SIZE         30u
#define IPX_CHECKSUM_NONE            0xFFFFu
#define IPX_ETHERTYPE_IPX            0x8137u

/* Frame types (net/inc/isnipx.h) */
#define ISN_FRAME_TYPE_ETHERNET_II   0u
#define ISN_FRAME_TYPE_802_3         1u
#define ISN_FRAME_TYPE_802_2         2u
#define ISN_FRAME_TYPE_SNAP          3u
#define ISN_FRAME_TYPE_ARCNET        4u
#define ISN_FRAME_TYPE_MAX           4u
#define ISN_FRAME_TYPE_AUTO          0xFFu

/* MAC header sizes per frame type (net/nwlink/ipx/ind.c) */
#define IPX_MAC_HDR_ETH_II           14u
#define IPX_MAC_HDR_802_3            14u
#define IPX_MAC_HDR_802_2            17u
#define IPX_MAC_HDR_SNAP             22u

/* Well-known IPX sockets in host byte order */
#define IPX_SOCK_NCP                 0x0451u
#define IPX_SOCK_SAP                 0x0452u /* SAP_SOCKET = 0x5204 wire */
#define IPX_SOCK_RIP                 0x0453u /* RIP_SOCKET = 0x5304 wire */
#define IPX_SOCK_NETBIOS             0x0455u /* NB_SOCKET  = 0x5504 wire */
#define IPX_SOCK_DIAGNOSTICS         0x0456u
#define IPX_SOCK_SERIALIZATION       0x0457u

/* Socket classification return codes */
#define IPX_SOCK_CLASS_UNKNOWN       0u
#define IPX_SOCK_CLASS_NCP           1u
#define IPX_SOCK_CLASS_SAP           2u
#define IPX_SOCK_CLASS_RIP           3u
#define IPX_SOCK_CLASS_NETBIOS       4u
#define IPX_SOCK_CLASS_DIAGNOSTICS   5u
#define IPX_SOCK_CLASS_SERIALIZATION 6u

/* RIP and SAP protocol constants (net/inc/isnipx.h, rip.c) */
#define IPX_RIP_PACKET_TYPE          0x01u
#define IPX_SAP_PACKET_TYPE          0x04u
#define IPX_SPX_PACKET_TYPE          0x05u
#define IPX_RIP_OP_REQUEST           1u
#define IPX_RIP_OP_RESPONSE          2u
#define IPX_RIP_ENTRY_SIZE           8u
#define IPX_RIP_PACKET_SIZE          10u
#define IPX_RIP_UNREACHABLE_HOPS     16u

#define IPX_SAP_NAME_LEN             48u
#define IPX_SAP_ENTRY_SIZE           64u

/* Routing table flags (net/nwlink/inc/bind.h) */
#define IPX_ROUTER_PERMANENT_ENTRY   0x0001u
#define IPX_ROUTER_LOCAL_NET         0x0002u
#define IPX_ROUTER_SCHEDULE_ROUTE    0x0004u
#define IPX_ROUTER_GLOBAL_WAN_NET    0x0008u

#define IPX_MAX_ROUTES               32u

/* Static scratch buffers to stay well under the 64 KiB wasm32 stack limit. */
#define IPX_SCRATCH_SIZE             4096u
#define IPX_OUT_SIZE                 256u

static uint8_t g_ipx_buf[IPX_SCRATCH_SIZE];
static uint8_t g_ipx_out[IPX_OUT_SIZE];

typedef struct {
    uint8_t network[4];
    uint8_t next_router[6];
    uint16_t nic_id;
    uint16_t hop_count;
    uint16_t tick_count;
    uint16_t flags;
    uint8_t in_use;
    uint8_t pad;
} IpxRouteSlot;

static IpxRouteSlot g_routes[IPX_MAX_ROUTES];

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (no memcpy/memset imports)               */
/* ------------------------------------------------------------------ */

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t net_equal(const uint8_t *a, const uint8_t *b) {
    return (a[0] == b[0]) && (a[1] == b[1]) && (a[2] == b[2]) && (a[3] == b[3]);
}

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0] << 8) | (uint32_t)p[1]);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static void write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* ------------------------------------------------------------------ */
/* Scratch buffer and constant exports                                */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipx_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_ipx_buf;
}

WASM_EXPORT uint32_t ipx_buf_size(void) {
    return IPX_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t ipx_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_ipx_out;
}

WASM_EXPORT uint32_t ipx_out_size(void) {
    return IPX_OUT_SIZE;
}

WASM_EXPORT uint32_t ipx_header_size(void) {
    return IPX_WIRE_HEADER_SIZE;
}

WASM_EXPORT uint32_t ipx_rip_entry_size(void) {
    return IPX_RIP_ENTRY_SIZE;
}

WASM_EXPORT uint32_t ipx_sap_entry_size(void) {
    return IPX_SAP_ENTRY_SIZE;
}

WASM_EXPORT uint32_t ipx_max_routes(void) {
    return IPX_MAX_ROUTES;
}

/* Byte-order helpers matching REORDER_USHORT / REORDER_ULONG (isnipx.h) */
WASM_EXPORT uint32_t ipx_swap16(uint32_t v) {
    return ((v & 0xFF00u) >> 8) | ((v & 0x00FFu) << 8);
}

WASM_EXPORT uint32_t ipx_swap32(uint32_t v) {
    return ((v & 0xFF000000u) >> 24) |
           ((v & 0x00FF0000u) >> 8)  |
           ((v & 0x0000FF00u) << 8)  |
           ((v & 0x000000FFu) << 24);
}

/* ------------------------------------------------------------------ */
/* 30-byte IPX Header codec and validator (net/inc/isnipx.h)          */
/* ------------------------------------------------------------------ */

/*
 * Wire layout (big-endian, 30 bytes):
 *   0..1   CheckSum (0xFFFF = not computed)
 *   2..3   PacketLength (>= 30)
 *   4      TransportControl (hop count)
 *   5      PacketType
 *   6..9   DestinationNetwork
 *  10..15  DestinationNode
 *  16..17  DestinationSocket
 *  18..21  SourceNetwork
 *  22..27  SourceNode
 *  28..29  SourceSocket
 */
WASM_EXPORT uint32_t ipx_header_encode(
    uint32_t out_ptr,
    uint32_t pkt_len,
    uint32_t transport_control,
    uint32_t packet_type,
    uint32_t dst_net,
    uint32_t dst_node_ptr,
    uint32_t dst_socket,
    uint32_t src_net,
    uint32_t src_node_ptr,
    uint32_t src_socket
) {
    uint8_t *out;
    const uint8_t *dst_node;
    const uint8_t *src_node;

    if (out_ptr == 0u || pkt_len < IPX_WIRE_HEADER_SIZE || pkt_len > 0xFFFFu) {
        return 0u;
    }

    out = (uint8_t *)(uintptr_t)out_ptr;
    write_be16(out + 0, IPX_CHECKSUM_NONE);
    write_be16(out + 2, pkt_len);
    out[4] = (uint8_t)(transport_control & 0xFFu);
    out[5] = (uint8_t)(packet_type & 0xFFu);
    write_be32(out + 6, dst_net);
    if (dst_node_ptr != 0u) {
        dst_node = (const uint8_t *)(uintptr_t)dst_node_ptr;
        copy_bytes(out + 10, dst_node, 6u);
    } else {
        zero_bytes(out + 10, 6u);
    }
    write_be16(out + 16, dst_socket);
    write_be32(out + 18, src_net);
    if (src_node_ptr != 0u) {
        src_node = (const uint8_t *)(uintptr_t)src_node_ptr;
        copy_bytes(out + 22, src_node, 6u);
    } else {
        zero_bytes(out + 22, 6u);
    }
    write_be16(out + 28, src_socket);

    return IPX_WIRE_HEADER_SIZE;
}

WASM_EXPORT uint32_t ipx_header_validate(uint32_t pkt_ptr, uint32_t buf_len) {
    const uint8_t *p;
    uint32_t csum;
    uint32_t plen;

    if (pkt_ptr == 0u || buf_len < IPX_WIRE_HEADER_SIZE) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)pkt_ptr;
    csum = read_be16(p + 0);
    plen = read_be16(p + 2);
    if (csum != IPX_CHECKSUM_NONE) {
        return 0u;
    }
    if (plen < IPX_WIRE_HEADER_SIZE || plen > buf_len) {
        return 0u;
    }
    return 1u;
}

/*
 * Decoded IPX header record written to out_ptr (32 bytes, little-endian scalars):
 *   0..1   checksum (u16)
 *   2..3   length (u16)
 *   4      transport_control (u8)
 *   5      packet_type (u8)
 *   6..7   dst_socket (u16)
 *   8..9   src_socket (u16)
 *  10      valid (u8: 1 if checksum==0xFFFF and 30<=length<=buf_len)
 *  11      reserved (0)
 *  12..15  dst_net (u32)
 *  16..19  src_net (u32)
 *  20..25  dst_node (6B raw)
 *  26..31  src_node (6B raw)
 */
WASM_EXPORT uint32_t ipx_header_decode(uint32_t pkt_ptr, uint32_t buf_len, uint32_t out_ptr) {
    const uint8_t *p;
    uint8_t *out;
    uint32_t csum;
    uint32_t plen;
    uint32_t valid;

    if (pkt_ptr == 0u || out_ptr == 0u || buf_len < IPX_WIRE_HEADER_SIZE) {
        return 0u;
    }

    p = (const uint8_t *)(uintptr_t)pkt_ptr;
    out = (uint8_t *)(uintptr_t)out_ptr;

    csum = read_be16(p + 0);
    plen = read_be16(p + 2);
    valid = (csum == IPX_CHECKSUM_NONE && plen >= IPX_WIRE_HEADER_SIZE && plen <= buf_len) ? 1u : 0u;

    write_le16(out + 0, csum);
    write_le16(out + 2, plen);
    out[4] = p[4];
    out[5] = p[5];
    write_le16(out + 6, read_be16(p + 16));
    write_le16(out + 8, read_be16(p + 28));
    out[10] = (uint8_t)valid;
    out[11] = 0u;
    write_le32(out + 12, read_be32(p + 6));
    write_le32(out + 16, read_be32(p + 18));
    copy_bytes(out + 20, p + 10, 6u);
    copy_bytes(out + 26, p + 22, 6u);

    return IPX_WIRE_HEADER_SIZE;
}

/* ------------------------------------------------------------------ */
/* Framing and well-known socket classifiers (ind.c, isnipx.h)        */
/* ------------------------------------------------------------------ */

/*
 * Matches the Ethernet frame-type detection order in net/nwlink/ipx/ind.c:
 *   Header[12] < 0x06 (IEEE 802.3 length field < 1536):
 *     bytes 14..15 == 0xFFFF                           -> ISN_FRAME_TYPE_802_3
 *     bytes 14..16 == 0xE0, 0xE0, 0x03                 -> ISN_FRAME_TYPE_802_2
 *     bytes 14..16 == 0xAA, 0xAA, 0x03 && eth == 0x8137-> ISN_FRAME_TYPE_SNAP
 *   Otherwise (EtherType field >= 0x0600):
 *     bytes 12..13 == 0x8137                           -> ISN_FRAME_TYPE_ETHERNET_II
 */
WASM_EXPORT uint32_t ipx_classify_frame(uint32_t frame_ptr, uint32_t frame_len) {
    const uint8_t *h;
    uint32_t eth_type;

    if (frame_ptr == 0u || frame_len < IPX_MAC_HDR_ETH_II) {
        return ISN_FRAME_TYPE_AUTO;
    }

    h = (const uint8_t *)(uintptr_t)frame_ptr;
    if (h[12] < 0x06u) {
        if (frame_len >= 16u && h[14] == 0xFFu && h[15] == 0xFFu) {
            return ISN_FRAME_TYPE_802_3;
        }
        if (frame_len >= 17u && h[14] == 0xE0u && h[15] == 0xE0u && h[16] == 0x03u) {
            return ISN_FRAME_TYPE_802_2;
        }
        if (frame_len >= 22u &&
            h[14] == 0xAAu && h[15] == 0xAAu && h[16] == 0x03u &&
            read_be16(h + 20) == IPX_ETHERTYPE_IPX) {
            return ISN_FRAME_TYPE_SNAP;
        }
        return ISN_FRAME_TYPE_AUTO;
    }

    eth_type = read_be16(h + 12);
    if (eth_type == IPX_ETHERTYPE_IPX) {
        return ISN_FRAME_TYPE_ETHERNET_II;
    }
    return ISN_FRAME_TYPE_AUTO;
}

/* DefHeaderSizes[] from net/nwlink/ipx/ind.c:5898-5901 */
WASM_EXPORT uint32_t ipx_frame_header_size(uint32_t frame_type) {
    switch (frame_type) {
        case ISN_FRAME_TYPE_ETHERNET_II: return IPX_MAC_HDR_ETH_II;
        case ISN_FRAME_TYPE_802_3:       return IPX_MAC_HDR_802_3;
        case ISN_FRAME_TYPE_802_2:       return IPX_MAC_HDR_802_2;
        case ISN_FRAME_TYPE_SNAP:        return IPX_MAC_HDR_SNAP;
        default:                         return 0u;
    }
}

WASM_EXPORT uint32_t ipx_classify_socket(uint32_t socket) {
    switch (socket & 0xFFFFu) {
        case IPX_SOCK_NCP:           return IPX_SOCK_CLASS_NCP;
        case IPX_SOCK_SAP:           return IPX_SOCK_CLASS_SAP;
        case IPX_SOCK_RIP:           return IPX_SOCK_CLASS_RIP;
        case IPX_SOCK_NETBIOS:       return IPX_SOCK_CLASS_NETBIOS;
        case IPX_SOCK_DIAGNOSTICS:   return IPX_SOCK_CLASS_DIAGNOSTICS;
        case IPX_SOCK_SERIALIZATION: return IPX_SOCK_CLASS_SERIALIZATION;
        default:                     return IPX_SOCK_CLASS_UNKNOWN;
    }
}

/* ------------------------------------------------------------------ */
/* RIP entry (8B) and single-entry RIP packet (10B) codec             */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipx_rip_entry_encode(
    uint32_t out_ptr,
    uint32_t network,
    uint32_t hops,
    uint32_t ticks
) {
    uint8_t *out;

    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    write_be32(out + 0, network);
    write_be16(out + 4, hops);
    write_be16(out + 6, ticks);
    return IPX_RIP_ENTRY_SIZE;
}

/* Decodes 8B RIP entry to little-endian { u32 network, u16 hops, u16 ticks }. */
WASM_EXPORT uint32_t ipx_rip_entry_decode(uint32_t in_ptr, uint32_t in_len, uint32_t out_ptr) {
    const uint8_t *in;
    uint8_t *out;

    if (in_ptr == 0u || out_ptr == 0u || in_len < IPX_RIP_ENTRY_SIZE) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    out = (uint8_t *)(uintptr_t)out_ptr;
    write_le32(out + 0, read_be32(in + 0));
    write_le16(out + 4, read_be16(in + 4));
    write_le16(out + 6, read_be16(in + 6));
    return IPX_RIP_ENTRY_SIZE;
}

WASM_EXPORT uint32_t ipx_rip_packet_encode(
    uint32_t out_ptr,
    uint32_t operation,
    uint32_t network,
    uint32_t hops,
    uint32_t ticks
) {
    uint8_t *out;

    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    write_be16(out + 0, operation);
    write_be32(out + 2, network);
    write_be16(out + 6, hops);
    write_be16(out + 8, ticks);
    return IPX_RIP_PACKET_SIZE;
}

/* Decodes 10B RIP packet to { u16 op, u16 pad, u32 network, u16 hops, u16 ticks }. */
WASM_EXPORT uint32_t ipx_rip_packet_decode(uint32_t in_ptr, uint32_t in_len, uint32_t out_ptr) {
    const uint8_t *in;
    uint8_t *out;

    if (in_ptr == 0u || out_ptr == 0u || in_len < IPX_RIP_PACKET_SIZE) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    out = (uint8_t *)(uintptr_t)out_ptr;
    write_le16(out + 0, read_be16(in + 0));
    write_le16(out + 2, 0u);
    write_le32(out + 4, read_be32(in + 2));
    write_le16(out + 8, read_be16(in + 6));
    write_le16(out + 10, read_be16(in + 8));
    return IPX_RIP_PACKET_SIZE;
}

/* ------------------------------------------------------------------ */
/* SAP entry (64B) codec                                              */
/* ------------------------------------------------------------------ */

/*
 * Wire layout (big-endian, 64 bytes):
 *   0..1   ServerType
 *   2..49  ServerName (48 bytes, NUL-padded)
 *  50..53  Network
 *  54..59  Node
 *  60..61  Socket
 *  62..63  HopsToServer
 */
WASM_EXPORT uint32_t ipx_sap_entry_encode(
    uint32_t out_ptr,
    uint32_t server_type,
    uint32_t name_ptr,
    uint32_t name_len,
    uint32_t network,
    uint32_t node_ptr,
    uint32_t socket,
    uint32_t hops
) {
    uint8_t *out;
    const uint8_t *name;
    const uint8_t *node;
    uint32_t i;

    if (out_ptr == 0u) {
        return 0u;
    }

    out = (uint8_t *)(uintptr_t)out_ptr;
    write_be16(out + 0, server_type);

    zero_bytes(out + 2, IPX_SAP_NAME_LEN);
    if (name_ptr != 0u) {
        name = (const uint8_t *)(uintptr_t)name_ptr;
        if (name_len > IPX_SAP_NAME_LEN) {
            name_len = IPX_SAP_NAME_LEN;
        }
        for (i = 0u; i < name_len; i++) {
            if (name[i] == 0u) {
                break;
            }
            out[2u + i] = name[i];
        }
    }

    write_be32(out + 50, network);
    if (node_ptr != 0u) {
        node = (const uint8_t *)(uintptr_t)node_ptr;
        copy_bytes(out + 54, node, 6u);
    } else {
        zero_bytes(out + 54, 6u);
    }
    write_be16(out + 60, socket);
    write_be16(out + 62, hops);

    return IPX_SAP_ENTRY_SIZE;
}

/*
 * Decoded SAP entry record written to out_ptr (68 bytes, little-endian scalars):
 *   0..1   server_type (u16)
 *   2..3   socket (u16)
 *   4..5   hops (u16)
 *   6..7   reserved (0)
 *   8..11  network (u32)
 *  12..17  node (6B raw)
 *  18..65  name (48B raw)
 *  66..67  reserved (0)
 */
WASM_EXPORT uint32_t ipx_sap_entry_decode(uint32_t in_ptr, uint32_t in_len, uint32_t out_ptr) {
    const uint8_t *in;
    uint8_t *out;

    if (in_ptr == 0u || out_ptr == 0u || in_len < IPX_SAP_ENTRY_SIZE) {
        return 0u;
    }

    in = (const uint8_t *)(uintptr_t)in_ptr;
    out = (uint8_t *)(uintptr_t)out_ptr;

    write_le16(out + 0, read_be16(in + 0));
    write_le16(out + 2, read_be16(in + 60));
    write_le16(out + 4, read_be16(in + 62));
    write_le16(out + 6, 0u);
    write_le32(out + 8, read_be32(in + 50));
    copy_bytes(out + 12, in + 54, 6u);
    copy_bytes(out + 18, in + 2, IPX_SAP_NAME_LEN);
    out[66] = 0u;
    out[67] = 0u;

    return IPX_SAP_ENTRY_SIZE;
}

/* ------------------------------------------------------------------ */
/* IPX routing table (32 entries, net/nwlink/inc/bind.h, rip.c)       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipx_route_clear(void) {
    uint32_t i;
    for (i = 0u; i < IPX_MAX_ROUTES; i++) {
        zero_bytes((uint8_t *)&g_routes[i], (uint32_t)sizeof(IpxRouteSlot));
    }
    return 0u;
}

WASM_EXPORT uint32_t ipx_route_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < IPX_MAX_ROUTES; i++) {
        if (g_routes[i].in_use != 0u) {
            count++;
        }
    }
    return count;
}

/*
 * Add or update a route keyed by 4-byte network number at net_ptr.
 * Metric preference: lower tick_count wins; ties broken by lower hop_count.
 * Permanent entries (IPX_ROUTER_PERMANENT_ENTRY) are protected against
 * overwrite by non-permanent updates.
 *
 * Returns:
 *   0 = invalid pointer or table full
 *   1 = inserted new route
 *   2 = updated existing route
 *   3 = kept existing route (better metric or permanent)
 */
WASM_EXPORT uint32_t ipx_route_add_or_update(
    uint32_t net_ptr,
    uint32_t router_ptr,
    uint32_t nic_id,
    uint32_t hops,
    uint32_t ticks,
    uint32_t flags
) {
    const uint8_t *net;
    const uint8_t *router;
    uint32_t i;
    uint32_t free_idx = IPX_MAX_ROUTES;
    uint16_t h16 = (uint16_t)(hops & 0xFFFFu);
    uint16_t t16 = (uint16_t)(ticks & 0xFFFFu);
    uint16_t f16 = (uint16_t)(flags & 0xFFFFu);

    if (net_ptr == 0u) {
        return 0u;
    }
    net = (const uint8_t *)(uintptr_t)net_ptr;
    router = (const uint8_t *)(uintptr_t)router_ptr;

    for (i = 0u; i < IPX_MAX_ROUTES; i++) {
        if (g_routes[i].in_use != 0u) {
            if (net_equal(g_routes[i].network, net)) {
                uint32_t existing_perm = (g_routes[i].flags & IPX_ROUTER_PERMANENT_ENTRY) != 0u;
                uint32_t new_perm = (f16 & IPX_ROUTER_PERMANENT_ENTRY) != 0u;
                uint32_t existing_unreach = g_routes[i].hop_count >= IPX_RIP_UNREACHABLE_HOPS;
                uint32_t better = 0u;

                if (existing_perm && !new_perm) {
                    return 3u;
                }
                if (new_perm && !existing_perm) {
                    better = 1u;
                } else if (existing_unreach && h16 < IPX_RIP_UNREACHABLE_HOPS) {
                    better = 1u;
                } else if (t16 < g_routes[i].tick_count) {
                    better = 1u;
                } else if (t16 == g_routes[i].tick_count && h16 < g_routes[i].hop_count) {
                    better = 1u;
                }

                if (!better) {
                    return 3u;
                }

                if (router != 0) {
                    copy_bytes(g_routes[i].next_router, router, 6u);
                } else {
                    zero_bytes(g_routes[i].next_router, 6u);
                }
                g_routes[i].nic_id = (uint16_t)(nic_id & 0xFFFFu);
                g_routes[i].hop_count = h16;
                g_routes[i].tick_count = t16;
                g_routes[i].flags = f16;
                return 2u;
            }
        } else if (free_idx == IPX_MAX_ROUTES) {
            free_idx = i;
        }
    }

    if (free_idx >= IPX_MAX_ROUTES) {
        return 0u;
    }

    copy_bytes(g_routes[free_idx].network, net, 4u);
    if (router != 0) {
        copy_bytes(g_routes[free_idx].next_router, router, 6u);
    } else {
        zero_bytes(g_routes[free_idx].next_router, 6u);
    }
    g_routes[free_idx].nic_id = (uint16_t)(nic_id & 0xFFFFu);
    g_routes[free_idx].hop_count = h16;
    g_routes[free_idx].tick_count = t16;
    g_routes[free_idx].flags = f16;
    g_routes[free_idx].in_use = 1u;
    g_routes[free_idx].pad = 0u;
    return 1u;
}

/*
 * Look up a route by 4-byte network at net_ptr.
 * On hit, writes 16-byte record to out_ptr (if non-zero):
 *   0..1   nic_id (u16 LE)
 *   2..3   hop_count (u16 LE)
 *   4..5   tick_count (u16 LE)
 *   6..7   flags (u16 LE)
 *   8..13  next_router (6B raw)
 *  14..15  reserved (0)
 * Returns slot index + 1 on hit, 0 on miss.
 */
WASM_EXPORT uint32_t ipx_route_lookup(uint32_t net_ptr, uint32_t out_ptr) {
    const uint8_t *net;
    uint8_t *out;
    uint32_t i;

    if (net_ptr == 0u) {
        return 0u;
    }
    net = (const uint8_t *)(uintptr_t)net_ptr;

    for (i = 0u; i < IPX_MAX_ROUTES; i++) {
        if (g_routes[i].in_use != 0u && net_equal(g_routes[i].network, net)) {
            if (out_ptr != 0u) {
                out = (uint8_t *)(uintptr_t)out_ptr;
                write_le16(out + 0, g_routes[i].nic_id);
                write_le16(out + 2, g_routes[i].hop_count);
                write_le16(out + 4, g_routes[i].tick_count);
                write_le16(out + 6, g_routes[i].flags);
                copy_bytes(out + 8, g_routes[i].next_router, 6u);
                out[14] = 0u;
                out[15] = 0u;
            }
            return i + 1u;
        }
    }
    return 0u;
}

/*
 * Delete a route by 4-byte network at net_ptr.
 * Returns:
 *   0 = not found or invalid pointer
 *   1 = deleted
 *   2 = refused (IPX_ROUTER_PERMANENT_ENTRY)
 */
WASM_EXPORT uint32_t ipx_route_delete(uint32_t net_ptr) {
    const uint8_t *net;
    uint32_t i;

    if (net_ptr == 0u) {
        return 0u;
    }
    net = (const uint8_t *)(uintptr_t)net_ptr;

    for (i = 0u; i < IPX_MAX_ROUTES; i++) {
        if (g_routes[i].in_use != 0u && net_equal(g_routes[i].network, net)) {
            if ((g_routes[i].flags & IPX_ROUTER_PERMANENT_ENTRY) != 0u) {
                return 2u;
            }
            zero_bytes((uint8_t *)&g_routes[i], (uint32_t)sizeof(IpxRouteSlot));
            return 1u;
        }
    }
    return 0u;
}
