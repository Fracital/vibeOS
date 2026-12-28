/*
 * nt51-atalk.c - Windows XP SP1 AppleTalk Driver (sfmatlk.sys)
 * Freestanding C->WASM port of core DDP, AARP, ATP, and NBP
 * framing, checksum, and wildcard matching helpers.
 *
 * Source references (NT 5.1 XPSP1, net/sfm/atalk/sys/):
 *   ddp.h    - LDDP/SDDP header lengths, offsets, masks, protocol types
 *   ddp.c    - AtalkDdpCheckSumBuffer, AtalkDdpCheckSumPacket
 *   atkndis.h- AARP_ELAP_HW_TYPE, AARP_TLAP_HW_TYPE, AARP_ATALK_PROTO_TYPE
 *   aarp.h   - AARP offsets and AARP_REQUEST/RESPONSE/PROBE commands
 *   aarp.c   - AtalkAarpBuildPacket
 *   atp.h    - ATP header masks, function codes, offsets, sizes
 *   ports.h  - MAX_ENTITY_LENGTH
 *   nbp.h    - NBP_WILD_CHARACTER, MIN/MAX_NBP_TUPLELENGTH
 *   nbp.c    - atalkNbpEncodeTuple, atalkNbpDecodeTuple, atalkNbpMatchWild
 *
 * All exported parameters use uint32_t to avoid wasm signext i8 issues.
 * Zero libc imports: no memcpy/memset/stack-heavy locals.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 AppleTalk protocol constants                                */
/* ------------------------------------------------------------------ */

/* ddp.h */
#define SDDP_HDR_LEN               5u
#define LDDP_HDR_LEN               13u
#define LEADING_UNCHECKSUMED_BYTES 4u
#define DDP_LEN_MASK1              0x03u
#define DDP_LEN_MASK2              0xFFu
#define LDDP_HOPCOUNT_MASK         0x3Cu
#define MAX_DGRAM_SIZE             586u
#define MAX_LDDP_PKT_SIZE          600u
#define MAX_SDDP_PKT_SIZE          592u

/* aarp.h and atkndis.h */
#define AARP_ELAP_HW_TYPE          1u
#define AARP_TLAP_HW_TYPE          2u
#define AARP_ATALK_PROTO_TYPE      0x809Bu
#define AARP_HW_ADDR_LEN_ETH       6u
#define AARP_PROTO_ADDR_LEN        4u
#define AARP_MIN_DATA_SIZE         28u
#define AARP_REQUEST               1u
#define AARP_RESPONSE              2u
#define AARP_PROBE                 3u

/* atp.h */
#define ATP_REL_TIMER_MASK         0x07u
#define ATP_STS_MASK               0x08u
#define ATP_EOM_MASK               0x10u
#define ATP_XO_MASK                0x20u
#define ATP_REQUEST                0x40u
#define ATP_RESPONSE               0x80u
#define ATP_RELEASE                0xC0u
#define ATP_FUNC_MASK              0xC0u
#define ATP_HEADER_SIZE            8u
#define ATP_USERBYTES_SIZE         4u

/* ports.h and nbp.h */
#define MAX_ENTITY_LENGTH          32u
#define NBP_TUPLE_HDR_LEN          5u
#define MIN_NBP_TUPLELENGTH        (NBP_TUPLE_HDR_LEN + 3u * 2u)
#define MAX_NBP_TUPLELENGTH        (NBP_TUPLE_HDR_LEN + 3u * (MAX_ENTITY_LENGTH + 1u))
#define NBP_WILD_CHARACTER         0xC5u

/* Static scratch buffers to stay well under the 64 KiB wasm32 stack limit. */
#define ATALK_SCRATCH_SIZE         4096u
#define ATALK_RESULT_SIZE          128u

static uint8_t g_atalk_buf[ATALK_SCRATCH_SIZE];
static uint8_t g_atalk_result[ATALK_RESULT_SIZE];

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

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0] << 8) | (uint32_t)p[1]);
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t ascii_lower(uint32_t c) {
    if (c >= (uint32_t)'A' && c <= (uint32_t)'Z') {
        return c + 32u;
    }
    return c;
}

static uint32_t is_nbp_wild(uint32_t c) {
    return (c == (uint32_t)'=' || c == (uint32_t)'*' || c == NBP_WILD_CHARACTER);
}

/* ------------------------------------------------------------------ */
/* Scratch buffer exports                                             */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t atalk_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_atalk_buf;
}

WASM_EXPORT uint32_t atalk_buf_size(void) {
    return ATALK_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t atalk_result_ptr(void) {
    return (uint32_t)(uintptr_t)g_atalk_result;
}

/* ------------------------------------------------------------------ */
/* DDP Checksum (ddp.c: AtalkDdpCheckSumBuffer / CheckSumPacket)      */
/* Inside AppleTalk, Second Edition, page 4-17:                       */
/*   for each byte: sum = rotl16(sum + byte, 1)                       */
/*   if sum == 0: sum = 0xFFFF                                        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ddp_checksum(uint32_t ptr, uint32_t len, uint32_t initial) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t sum = initial & 0xFFFFu;
    uint32_t i;

    if (ptr == 0u && len > 0u) {
        return 0u;
    }

    for (i = 0u; i < len; i++) {
        sum = (sum + (uint32_t)buf[i]) & 0xFFFFu;
        if (sum & 0x8000u) {
            sum = ((sum << 1) + 1u) & 0xFFFFu;
        } else {
            sum = (sum << 1) & 0xFFFFu;
        }
    }

    if (sum == 0u) {
        sum = 0xFFFFu;
    }
    return sum;
}

/*
 * Checksum a full Long DDP packet starting after LEADING_UNCHECKSUMED_BYTES (4).
 */
WASM_EXPORT uint32_t ddp_checksum_packet(uint32_t pkt_ptr, uint32_t pkt_len) {
    if (pkt_ptr == 0u || pkt_len < LEADING_UNCHECKSUMED_BYTES) {
        return 0u;
    }
    return ddp_checksum(pkt_ptr + LEADING_UNCHECKSUMED_BYTES,
                        pkt_len - LEADING_UNCHECKSUMED_BYTES,
                        0u);
}

/* ------------------------------------------------------------------ */
/* DDP Long Header (13B) and Short Header (5B) (ddp.h)                */
/* ------------------------------------------------------------------ */

/*
 * Encode 13-byte Long DDP header:
 *   [0..1]  hop count (bits 13..10) | datagram length (bits 9..0)
 *   [2..3]  checksum (big-endian; 0 means no checksum)
 *   [4..5]  dest network
 *   [6..7]  src network
 *   [8]     dest node
 *   [9]     src node
 *   [10]    dest socket
 *   [11]    src socket
 *   [12]    protocol type
 * Returns LDDP_HDR_LEN (13) or 0 on invalid arguments.
 */
WASM_EXPORT uint32_t ddp_encode_long(
    uint32_t out_ptr,
    uint32_t hop_count,
    uint32_t pkt_len,
    uint32_t checksum,
    uint32_t dest_net,
    uint32_t src_net,
    uint32_t dest_node,
    uint32_t src_node,
    uint32_t dest_sock,
    uint32_t src_sock,
    uint32_t proto_type
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;

    if (out_ptr == 0u || hop_count > 15u || pkt_len > 0x3FFu) {
        return 0u;
    }

    out[0] = (uint8_t)(((hop_count << 2) & LDDP_HOPCOUNT_MASK) |
                       ((pkt_len >> 8) & DDP_LEN_MASK1));
    out[1] = (uint8_t)(pkt_len & DDP_LEN_MASK2);
    write_be16(&out[2], checksum);
    write_be16(&out[4], dest_net);
    write_be16(&out[6], src_net);
    out[8] = (uint8_t)(dest_node & 0xFFu);
    out[9] = (uint8_t)(src_node & 0xFFu);
    out[10] = (uint8_t)(dest_sock & 0xFFu);
    out[11] = (uint8_t)(src_sock & 0xFFu);
    out[12] = (uint8_t)(proto_type & 0xFFu);
    return LDDP_HDR_LEN;
}

/*
 * Decode 13-byte Long DDP header into out_ptr (10 uint32_t values):
 *   [0] hop_count, [1] pkt_len, [2] checksum, [3] dest_net, [4] src_net,
 *   [5] dest_node, [6] src_node, [7] dest_sock, [8] src_sock, [9] proto_type
 * Returns LDDP_HDR_LEN (13) or 0 if truncated.
 */
WASM_EXPORT uint32_t ddp_decode_long(uint32_t pkt_ptr, uint32_t pkt_len, uint32_t out_ptr) {
    const uint8_t *pkt = (const uint8_t *)(uintptr_t)pkt_ptr;
    uint32_t *out = (uint32_t *)(uintptr_t)out_ptr;

    if (pkt_ptr == 0u || out_ptr == 0u || pkt_len < LDDP_HDR_LEN) {
        return 0u;
    }

    out[0] = ((uint32_t)pkt[0] & LDDP_HOPCOUNT_MASK) >> 2;
    out[1] = (((uint32_t)pkt[0] & DDP_LEN_MASK1) << 8) | (uint32_t)pkt[1];
    out[2] = (uint32_t)read_be16(&pkt[2]);
    out[3] = (uint32_t)read_be16(&pkt[4]);
    out[4] = (uint32_t)read_be16(&pkt[6]);
    out[5] = (uint32_t)pkt[8];
    out[6] = (uint32_t)pkt[9];
    out[7] = (uint32_t)pkt[10];
    out[8] = (uint32_t)pkt[11];
    out[9] = (uint32_t)pkt[12];
    return LDDP_HDR_LEN;
}

/*
 * Encode 5-byte Short DDP header:
 *   [0..1]  datagram length (10 bits)
 *   [2]     dest socket
 *   [3]     src socket
 *   [4]     protocol type
 * Returns SDDP_HDR_LEN (5) or 0 on invalid arguments.
 */
WASM_EXPORT uint32_t ddp_encode_short(
    uint32_t out_ptr,
    uint32_t pkt_len,
    uint32_t dest_sock,
    uint32_t src_sock,
    uint32_t proto_type
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;

    if (out_ptr == 0u || pkt_len > 0x3FFu) {
        return 0u;
    }

    out[0] = (uint8_t)((pkt_len >> 8) & DDP_LEN_MASK1);
    out[1] = (uint8_t)(pkt_len & DDP_LEN_MASK2);
    out[2] = (uint8_t)(dest_sock & 0xFFu);
    out[3] = (uint8_t)(src_sock & 0xFFu);
    out[4] = (uint8_t)(proto_type & 0xFFu);
    return SDDP_HDR_LEN;
}

/*
 * Decode 5-byte Short DDP header into out_ptr (4 uint32_t values):
 *   [0] pkt_len, [1] dest_sock, [2] src_sock, [3] proto_type
 * Returns SDDP_HDR_LEN (5) or 0 if truncated.
 */
WASM_EXPORT uint32_t ddp_decode_short(uint32_t pkt_ptr, uint32_t pkt_len, uint32_t out_ptr) {
    const uint8_t *pkt = (const uint8_t *)(uintptr_t)pkt_ptr;
    uint32_t *out = (uint32_t *)(uintptr_t)out_ptr;

    if (pkt_ptr == 0u || out_ptr == 0u || pkt_len < SDDP_HDR_LEN) {
        return 0u;
    }

    out[0] = (((uint32_t)pkt[0] & DDP_LEN_MASK1) << 8) | (uint32_t)pkt[1];
    out[1] = (uint32_t)pkt[2];
    out[2] = (uint32_t)pkt[3];
    out[3] = (uint32_t)pkt[4];
    return SDDP_HDR_LEN;
}

/* ------------------------------------------------------------------ */
/* AARP (28-byte packet) (aarp.h, aarp.c, atkndis.h)                  */
/* ------------------------------------------------------------------ */

/*
 * Encode 28-byte AARP packet (hlen=6, plen=4, ptype=0x809B):
 *   [0..1]   htype (AARP_ELAP_HW_TYPE=1 or AARP_TLAP_HW_TYPE=2)
 *   [2..3]   ptype (0x809B)
 *   [4]      hlen (6)
 *   [5]      plen (4)
 *   [6..7]   func (1=REQ, 2=RESP, 3=PROBE)
 *   [8..13]  src MAC (6B)
 *   [14]     src proto pad (0)
 *   [15..16] src net (BE16)
 *   [17]     src node
 *   [18..23] dst MAC (6B, zeroed if dst_mac_ptr == 0)
 *   [24]     dst proto pad (0)
 *   [25..26] dst net (BE16)
 *   [27]     dst node
 * Returns AARP_MIN_DATA_SIZE (28) or 0 on invalid arguments.
 */
WASM_EXPORT uint32_t aarp_encode(
    uint32_t out_ptr,
    uint32_t htype,
    uint32_t func,
    uint32_t src_mac_ptr,
    uint32_t src_net,
    uint32_t src_node,
    uint32_t dst_mac_ptr,
    uint32_t dst_net,
    uint32_t dst_node
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;

    if (out_ptr == 0u || src_mac_ptr == 0u) {
        return 0u;
    }
    if (htype != AARP_ELAP_HW_TYPE && htype != AARP_TLAP_HW_TYPE) {
        return 0u;
    }
    if (func != AARP_REQUEST && func != AARP_RESPONSE && func != AARP_PROBE) {
        return 0u;
    }

    write_be16(&out[0], htype);
    write_be16(&out[2], AARP_ATALK_PROTO_TYPE);
    out[4] = (uint8_t)AARP_HW_ADDR_LEN_ETH;
    out[5] = (uint8_t)AARP_PROTO_ADDR_LEN;
    write_be16(&out[6], func);

    copy_bytes(&out[8], (const uint8_t *)(uintptr_t)src_mac_ptr, AARP_HW_ADDR_LEN_ETH);
    out[14] = 0u;
    write_be16(&out[15], src_net);
    out[17] = (uint8_t)(src_node & 0xFFu);

    if (dst_mac_ptr != 0u) {
        copy_bytes(&out[18], (const uint8_t *)(uintptr_t)dst_mac_ptr, AARP_HW_ADDR_LEN_ETH);
    } else {
        zero_bytes(&out[18], AARP_HW_ADDR_LEN_ETH);
    }
    out[24] = 0u;
    write_be16(&out[25], dst_net);
    out[27] = (uint8_t)(dst_node & 0xFFu);

    return AARP_MIN_DATA_SIZE;
}

/*
 * Decode 28-byte AARP packet.
 * Scalar fields written to out_ptr (9 uint32_t values):
 *   [0] htype, [1] ptype, [2] hlen, [3] plen, [4] func,
 *   [5] src_net, [6] src_node, [7] dst_net, [8] dst_node
 * MAC addresses copied to src_mac_out and dst_mac_out if non-zero.
 * Returns AARP_MIN_DATA_SIZE (28) or 0 if invalid/truncated.
 */
WASM_EXPORT uint32_t aarp_decode(
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t out_ptr,
    uint32_t src_mac_out,
    uint32_t dst_mac_out
) {
    const uint8_t *pkt = (const uint8_t *)(uintptr_t)pkt_ptr;
    uint32_t *out = (uint32_t *)(uintptr_t)out_ptr;
    uint32_t hlen;
    uint32_t plen;

    if (pkt_ptr == 0u || out_ptr == 0u || pkt_len < AARP_MIN_DATA_SIZE) {
        return 0u;
    }

    hlen = (uint32_t)pkt[4];
    plen = (uint32_t)pkt[5];
    if (hlen != AARP_HW_ADDR_LEN_ETH || plen != AARP_PROTO_ADDR_LEN) {
        return 0u;
    }

    out[0] = (uint32_t)read_be16(&pkt[0]);
    out[1] = (uint32_t)read_be16(&pkt[2]);
    out[2] = hlen;
    out[3] = plen;
    out[4] = (uint32_t)read_be16(&pkt[6]);
    out[5] = (uint32_t)read_be16(&pkt[15]);
    out[6] = (uint32_t)pkt[17];
    out[7] = (uint32_t)read_be16(&pkt[25]);
    out[8] = (uint32_t)pkt[27];

    if (src_mac_out != 0u) {
        copy_bytes((uint8_t *)(uintptr_t)src_mac_out, &pkt[8], AARP_HW_ADDR_LEN_ETH);
    }
    if (dst_mac_out != 0u) {
        copy_bytes((uint8_t *)(uintptr_t)dst_mac_out, &pkt[18], AARP_HW_ADDR_LEN_ETH);
    }

    return AARP_MIN_DATA_SIZE;
}

/* ------------------------------------------------------------------ */
/* ATP 8-byte header (atp.h)                                          */
/* ------------------------------------------------------------------ */

/*
 * Encode 8-byte ATP header:
 *   [0]    ctrl: (func & ATP_FUNC_MASK) | (flags & ~ATP_FUNC_MASK)
 *          func: ATP_REQUEST (0x40), ATP_RESPONSE (0x80), ATP_RELEASE (0xC0)
 *          flags: ATP_XO_MASK (0x20), ATP_EOM_MASK (0x10), ATP_STS_MASK (0x08),
 *                 plus 3-bit release timer (ATP_REL_TIMER_MASK = 0x07)
 *   [1]    bitmap (TReq) or seqno (TResp) or 0 (TRel)
 *   [2..3] transaction ID (BE16)
 *   [4..7] user bytes (4B, zeroed if user_bytes_ptr == 0)
 * Returns ATP_HEADER_SIZE (8) or 0 on invalid arguments.
 */
WASM_EXPORT uint32_t atp_encode(
    uint32_t out_ptr,
    uint32_t func,
    uint32_t flags,
    uint32_t bitmap_or_seqno,
    uint32_t tid,
    uint32_t user_bytes_ptr
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t masked_func = func & ATP_FUNC_MASK;

    if (out_ptr == 0u) {
        return 0u;
    }
    if (masked_func != ATP_REQUEST &&
        masked_func != ATP_RESPONSE &&
        masked_func != ATP_RELEASE) {
        return 0u;
    }

    out[0] = (uint8_t)(masked_func | (flags & ~ATP_FUNC_MASK));
    out[1] = (uint8_t)(bitmap_or_seqno & 0xFFu);
    write_be16(&out[2], tid);

    if (user_bytes_ptr != 0u) {
        copy_bytes(&out[4], (const uint8_t *)(uintptr_t)user_bytes_ptr, ATP_USERBYTES_SIZE);
    } else {
        zero_bytes(&out[4], ATP_USERBYTES_SIZE);
    }

    return ATP_HEADER_SIZE;
}

/*
 * Decode 8-byte ATP header into out_ptr (6 uint32_t values):
 *   [0] raw ctrl byte
 *   [1] func (ATP_REQUEST / ATP_RESPONSE / ATP_RELEASE)
 *   [2] flags (XO | EOM | STS)
 *   [3] bitmap_or_seqno
 *   [4] tid
 *   [5] rel_timer (bits 2..0)
 * Copies 4 user bytes to user_bytes_out if non-zero.
 * Returns ATP_HEADER_SIZE (8) or 0 if truncated.
 */
WASM_EXPORT uint32_t atp_decode(
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t out_ptr,
    uint32_t user_bytes_out
) {
    const uint8_t *pkt = (const uint8_t *)(uintptr_t)pkt_ptr;
    uint32_t *out = (uint32_t *)(uintptr_t)out_ptr;
    uint32_t ctrl;

    if (pkt_ptr == 0u || out_ptr == 0u || pkt_len < ATP_HEADER_SIZE) {
        return 0u;
    }

    ctrl = (uint32_t)pkt[0];
    out[0] = ctrl;
    out[1] = ctrl & ATP_FUNC_MASK;
    out[2] = ctrl & (ATP_XO_MASK | ATP_EOM_MASK | ATP_STS_MASK);
    out[3] = (uint32_t)pkt[1];
    out[4] = (uint32_t)read_be16(&pkt[2]);
    out[5] = ctrl & ATP_REL_TIMER_MASK;

    if (user_bytes_out != 0u) {
        copy_bytes((uint8_t *)(uintptr_t)user_bytes_out, &pkt[4], ATP_USERBYTES_SIZE);
    }

    return ATP_HEADER_SIZE;
}

/* ------------------------------------------------------------------ */
/* NBP Tuple encode/decode & wildcard matcher (nbp.h, nbp.c)          */
/* ------------------------------------------------------------------ */

/*
 * Encode an on-the-wire NBP tuple:
 *   [0..1] network (BE16)
 *   [2]    node
 *   [3]    socket
 *   [4]    enumerator
 *   [..]   objLen, obj bytes (<= 32)
 *   [..]   typeLen, type bytes (<= 32)
 *   [..]   zoneLen, zone bytes (<= 32)
 * Returns total encoded length or 0 on invalid arguments.
 */
WASM_EXPORT uint32_t nbp_encode_tuple(
    uint32_t out_ptr,
    uint32_t net,
    uint32_t node,
    uint32_t sock,
    uint32_t enumerator,
    uint32_t obj_ptr,
    uint32_t obj_len,
    uint32_t type_ptr,
    uint32_t type_len,
    uint32_t zone_ptr,
    uint32_t zone_len
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pos = 0u;

    if (out_ptr == 0u) {
        return 0u;
    }
    if (obj_len > MAX_ENTITY_LENGTH ||
        type_len > MAX_ENTITY_LENGTH ||
        zone_len > MAX_ENTITY_LENGTH) {
        return 0u;
    }
    if ((obj_len > 0u && obj_ptr == 0u) ||
        (type_len > 0u && type_ptr == 0u) ||
        (zone_len > 0u && zone_ptr == 0u)) {
        return 0u;
    }

    write_be16(&out[0], net);
    out[2] = (uint8_t)(node & 0xFFu);
    out[3] = (uint8_t)(sock & 0xFFu);
    out[4] = (uint8_t)(enumerator & 0xFFu);
    pos = NBP_TUPLE_HDR_LEN;

    out[pos++] = (uint8_t)obj_len;
    if (obj_len > 0u) {
        copy_bytes(&out[pos], (const uint8_t *)(uintptr_t)obj_ptr, obj_len);
        pos += obj_len;
    }

    out[pos++] = (uint8_t)type_len;
    if (type_len > 0u) {
        copy_bytes(&out[pos], (const uint8_t *)(uintptr_t)type_ptr, type_len);
        pos += type_len;
    }

    out[pos++] = (uint8_t)zone_len;
    if (zone_len > 0u) {
        copy_bytes(&out[pos], (const uint8_t *)(uintptr_t)zone_ptr, zone_len);
        pos += zone_len;
    }

    return pos;
}

/*
 * Decode an on-the-wire NBP tuple.
 * Writes 7 uint32_t values to out_hdr_ptr:
 *   [0] net, [1] node, [2] sock, [3] enumerator,
 *   [4] obj_len, [5] type_len, [6] zone_len
 * Copies object, type, and zone bytes into out buffers if non-zero.
 * Returns total bytes consumed or 0 if truncated/invalid.
 */
WASM_EXPORT uint32_t nbp_decode_tuple(
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t out_hdr_ptr,
    uint32_t obj_out,
    uint32_t type_out,
    uint32_t zone_out
) {
    const uint8_t *pkt = (const uint8_t *)(uintptr_t)pkt_ptr;
    uint32_t *hdr = (uint32_t *)(uintptr_t)out_hdr_ptr;
    uint32_t pos;
    uint32_t obj_len;
    uint32_t type_len;
    uint32_t zone_len;

    if (pkt_ptr == 0u || out_hdr_ptr == 0u || pkt_len < NBP_TUPLE_HDR_LEN + 3u) {
        return 0u;
    }

    hdr[0] = (uint32_t)read_be16(&pkt[0]);
    hdr[1] = (uint32_t)pkt[2];
    hdr[2] = (uint32_t)pkt[3];
    hdr[3] = (uint32_t)pkt[4];
    pos = NBP_TUPLE_HDR_LEN;

    obj_len = (uint32_t)pkt[pos++];
    if (obj_len > MAX_ENTITY_LENGTH || pos + obj_len >= pkt_len) {
        return 0u;
    }
    if (obj_out != 0u && obj_len > 0u) {
        copy_bytes((uint8_t *)(uintptr_t)obj_out, &pkt[pos], obj_len);
    }
    pos += obj_len;

    type_len = (uint32_t)pkt[pos++];
    if (type_len > MAX_ENTITY_LENGTH || pos + type_len >= pkt_len) {
        return 0u;
    }
    if (type_out != 0u && type_len > 0u) {
        copy_bytes((uint8_t *)(uintptr_t)type_out, &pkt[pos], type_len);
    }
    pos += type_len;

    zone_len = (uint32_t)pkt[pos++];
    if (zone_len > MAX_ENTITY_LENGTH || pos + zone_len > pkt_len) {
        return 0u;
    }
    if (zone_out != 0u && zone_len > 0u) {
        copy_bytes((uint8_t *)(uintptr_t)zone_out, &pkt[pos], zone_len);
    }
    pos += zone_len;

    hdr[4] = obj_len;
    hdr[5] = type_len;
    hdr[6] = zone_len;
    return pos;
}

/*
 * NBP wildcard matcher (nbp.c: atalkNbpMatchWild).
 * Supports '=', '*', and NBP_WILD_CHARACTER (0xC5) as multi-character wildcards.
 * Case-insensitive for ASCII letters per AppleTalk NBP semantics.
 * Returns 1 on match, 0 otherwise.
 */
WASM_EXPORT uint32_t nbp_match_wild(
    uint32_t wild_ptr,
    uint32_t wild_len,
    uint32_t str_ptr,
    uint32_t str_len
) {
    const uint8_t *w = (const uint8_t *)(uintptr_t)wild_ptr;
    const uint8_t *s = (const uint8_t *)(uintptr_t)str_ptr;
    uint32_t wi = 0u;
    uint32_t si = 0u;
    uint32_t star_wi = 0xFFFFFFFFu;
    uint32_t star_si = 0u;

    if ((wild_len > 0u && wild_ptr == 0u) || (str_len > 0u && str_ptr == 0u)) {
        return 0u;
    }

    if (wild_len == 1u && is_nbp_wild((uint32_t)w[0])) {
        return 1u;
    }

    while (si < str_len) {
        if (wi < wild_len && is_nbp_wild((uint32_t)w[wi])) {
            star_wi = wi;
            star_si = si;
            wi++;
        } else if (wi < wild_len &&
                   ascii_lower((uint32_t)w[wi]) == ascii_lower((uint32_t)s[si])) {
            wi++;
            si++;
        } else if (star_wi != 0xFFFFFFFFu) {
            wi = star_wi + 1u;
            star_si++;
            si = star_si;
        } else {
            return 0u;
        }
    }

    while (wi < wild_len && is_nbp_wild((uint32_t)w[wi])) {
        wi++;
    }

    return (wi == wild_len) ? 1u : 0u;
}
