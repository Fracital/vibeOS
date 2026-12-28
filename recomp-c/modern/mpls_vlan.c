/*
 * Modern IEEE 802.1Q/802.1ad VLAN, RFC 3032 MPLS label stack, RFC 2516 PPPoE
 * header/TLV codec, and Ethernet II EtherType dispatcher ported to standalone
 * C for wasm32-freestanding.
 *
 * Specifications:
 *   - IEEE 802.1Q: Virtual Bridged Local Area Networks (TPID 0x8100)
 *   - IEEE 802.1ad: Provider Bridges / QinQ S-TAG (TPID 0x88A8)
 *   - IETF RFC 3032: MPLS Label Stack Encoding (Label 20b, TC 3b, S 1b, TTL 8b)
 *   - IETF RFC 3270 / 5462: TC field naming (formerly EXP)
 *   - IETF RFC 2516: A Method for Transmitting PPP Over Ethernet (PPPoE)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - Exported parameters use uint8_t/uint32_t (no signext i8).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Module ABI & static scratch buffers ---- */

#define MV_ABI_VERSION          0x00010000u
#define MV_SCRATCH_SIZE         4096u

static uint8_t g_mv_scratch[MV_SCRATCH_SIZE];

/* ---- Status / error codes ---- */

#define MV_OK                    0
#define MV_ERR_INVALID          -1
#define MV_ERR_BUFFER_SMALL     -2
#define MV_ERR_TRUNCATED        -3
#define MV_ERR_BAD_TPID         -4
#define MV_ERR_RESERVED_VID     -5
#define MV_ERR_STACK_OVERFLOW   -6
#define MV_ERR_NO_BOS           -7
#define MV_ERR_BAD_VER_TYPE     -8
#define MV_ERR_BAD_CODE         -9
#define MV_ERR_BAD_LENGTH       -10
#define MV_ERR_NOT_FOUND        -11
#define MV_ERR_BAD_SESSION      -12

/* ---- EtherType / TPID constants ---- */

#define ETH_HDR_LEN             14u
#define ETH_ADDR_LEN            6u

#define ETH_TYPE_IPV4           0x0800u
#define ETH_TYPE_ARP            0x0806u
#define ETH_TYPE_VLAN_CTAG      0x8100u /* IEEE 802.1Q C-TAG */
#define ETH_TYPE_IPV6           0x86DDu
#define ETH_TYPE_MPLS_UNICAST   0x8847u /* RFC 3032 */
#define ETH_TYPE_MPLS_MULTICAST 0x8848u /* RFC 3032 */
#define ETH_TYPE_PPPOE_DISC     0x8863u /* RFC 2516 Discovery */
#define ETH_TYPE_PPPOE_SESS     0x8864u /* RFC 2516 Session */
#define ETH_TYPE_VLAN_STAG      0x88A8u /* IEEE 802.1ad S-TAG */
#define ETH_TYPE_VLAN_LEGACY    0x9100u /* Legacy QinQ TPID */

/* Dispatch protocol family tags returned by mv_eth_dispatch */
#define MV_PROTO_UNKNOWN        0u
#define MV_PROTO_IPV4           1u
#define MV_PROTO_IPV6           2u
#define MV_PROTO_ARP            3u
#define MV_PROTO_MPLS_UC        4u
#define MV_PROTO_MPLS_MC        5u
#define MV_PROTO_PPPOE_DISC     6u
#define MV_PROTO_PPPOE_SESS     7u
#define MV_PROTO_VLAN_CTAG      8u
#define MV_PROTO_VLAN_STAG      9u

/* ---- VLAN constants ---- */

#define VLAN_TAG_LEN            4u
#define VLAN_VID_MIN_VALID      0u      /* 0x000: priority-tagged */
#define VLAN_VID_MAX_VALID      0xFFEu  /* 0xFFF: reserved */
#define VLAN_VID_RESERVED       0xFFFu

/* ---- MPLS constants (RFC 3032 / RFC 7274) ---- */

#define MPLS_LSE_LEN            4u
#define MPLS_MAX_LABEL          0xFFFFFu
#define MPLS_SPECIAL_MAX        15u     /* Reserved special-purpose labels 0..15 */
#define MPLS_MAX_STACK_DEPTH    16u

#define MPLS_LBL_IPV4_EXPLICIT_NULL  0u
#define MPLS_LBL_ROUTER_ALERT        1u
#define MPLS_LBL_IPV6_EXPLICIT_NULL  2u
#define MPLS_LBL_IMPLICIT_NULL       3u
#define MPLS_LBL_ENTROPY_INDICATOR   7u
#define MPLS_LBL_GAL                 13u
#define MPLS_LBL_OAM_ALERT           14u
#define MPLS_LBL_EXTENSION           15u

/* ---- PPPoE constants (RFC 2516) ---- */

#define PPPOE_HDR_LEN           6u
#define PPPOE_VER               1u
#define PPPOE_TYPE              1u

#define PPPOE_CODE_SESSION      0x00u
#define PPPOE_CODE_PADO         0x07u
#define PPPOE_CODE_PADI         0x09u
#define PPPOE_CODE_PADR         0x19u
#define PPPOE_CODE_PADS         0x65u
#define PPPOE_CODE_PADT         0xA7u

/* PPPoE Discovery TLV tag types (RFC 2516 Section 5.1 / Appendix A) */
#define PPPOE_TAG_END_OF_LIST        0x0000u
#define PPPOE_TAG_SERVICE_NAME       0x0101u
#define PPPOE_TAG_AC_NAME            0x0102u
#define PPPOE_TAG_HOST_UNIQ          0x0103u
#define PPPOE_TAG_AC_COOKIE          0x0104u
#define PPPOE_TAG_VENDOR_SPECIFIC    0x0105u
#define PPPOE_TAG_RELAY_SESSION_ID   0x0110u
#define PPPOE_TAG_SERVICE_NAME_ERR   0x0201u
#define PPPOE_TAG_AC_SYSTEM_ERR      0x0202u
#define PPPOE_TAG_GENERIC_ERR        0x0203u

#define PPPOE_TLV_HDR_LEN       4u

/* ---- Internal helpers (no libc imports) ---- */

INTERNAL void mv_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

INTERNAL void mv_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL uint16_t mv_rd16be(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

INTERNAL void mv_wr16be(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

INTERNAL uint32_t mv_rd32be(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

INTERNAL void mv_wr32be(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

INTERNAL uint32_t mv_is_vlan_tpid(uint32_t tpid) {
    return (tpid == ETH_TYPE_VLAN_CTAG || tpid == ETH_TYPE_VLAN_STAG) ? 1u : 0u;
}

INTERNAL uint32_t mv_is_valid_pppoe_code(uint32_t code) {
    switch (code) {
    case PPPOE_CODE_SESSION:
    case PPPOE_CODE_PADI:
    case PPPOE_CODE_PADO:
    case PPPOE_CODE_PADR:
    case PPPOE_CODE_PADS:
    case PPPOE_CODE_PADT:
        return 1u;
    default:
        return 0u;
    }
}

INTERNAL uint32_t mv_ethertype_to_proto(uint32_t etype) {
    switch (etype) {
    case ETH_TYPE_IPV4:           return MV_PROTO_IPV4;
    case ETH_TYPE_IPV6:           return MV_PROTO_IPV6;
    case ETH_TYPE_ARP:            return MV_PROTO_ARP;
    case ETH_TYPE_MPLS_UNICAST:   return MV_PROTO_MPLS_UC;
    case ETH_TYPE_MPLS_MULTICAST: return MV_PROTO_MPLS_MC;
    case ETH_TYPE_PPPOE_DISC:     return MV_PROTO_PPPOE_DISC;
    case ETH_TYPE_PPPOE_SESS:     return MV_PROTO_PPPOE_SESS;
    case ETH_TYPE_VLAN_CTAG:      return MV_PROTO_VLAN_CTAG;
    case ETH_TYPE_VLAN_STAG:      return MV_PROTO_VLAN_STAG;
    default:                      return MV_PROTO_UNKNOWN;
    }
}

/* ---- Module info & scratch buffer exports ---- */

WASM_EXPORT uint32_t mv_abi_version(void) {
    return MV_ABI_VERSION;
}

WASM_EXPORT uint8_t *mv_scratch_ptr(void) {
    return g_mv_scratch;
}

WASM_EXPORT uint32_t mv_scratch_size(void) {
    return MV_SCRATCH_SIZE;
}

WASM_EXPORT void mv_scratch_clear(void) {
    mv_zero(g_mv_scratch, MV_SCRATCH_SIZE);
}

/* ---- IEEE 802.1Q / 802.1ad VLAN tag codec ---- */

/*
 * Pack a 4-byte VLAN tag (TPID:16 | PCP:3 | DEI:1 | VID:12) in big-endian.
 * Accepts TPID 0x8100 (802.1Q C-TAG) or 0x88A8 (802.1ad S-TAG).
 * Rejects reserved VID 0xFFF.
 */
WASM_EXPORT int32_t mv_vlan_encode(uint8_t *out, uint32_t out_len,
                                   uint32_t tpid, uint32_t pcp,
                                   uint32_t dei, uint32_t vid) {
    uint16_t tci;
    if (!out) {
        return MV_ERR_INVALID;
    }
    if (out_len < VLAN_TAG_LEN) {
        return MV_ERR_BUFFER_SMALL;
    }
    if (!mv_is_vlan_tpid(tpid)) {
        return MV_ERR_BAD_TPID;
    }
    if (pcp > 7u || dei > 1u || vid > VLAN_VID_RESERVED) {
        return MV_ERR_INVALID;
    }
    if (vid == VLAN_VID_RESERVED) {
        return MV_ERR_RESERVED_VID;
    }

    tci = (uint16_t)(((pcp & 0x7u) << 13) |
                     ((dei & 0x1u) << 12) |
                     (vid & 0x0FFFu));
    mv_wr16be(out, (uint16_t)tpid);
    mv_wr16be(out + 2, tci);
    return (int32_t)VLAN_TAG_LEN;
}

/*
 * Decode a 4-byte VLAN tag into out_fields[4] = { tpid, pcp, dei, vid }.
 * Validates TPID (0x8100 or 0x88A8) and rejects reserved VID 0xFFF.
 */
WASM_EXPORT int32_t mv_vlan_decode(const uint8_t *in, uint32_t in_len,
                                   uint32_t *out_fields) {
    uint16_t tpid;
    uint16_t tci;
    uint32_t pcp;
    uint32_t dei;
    uint32_t vid;
    if (!in || !out_fields) {
        return MV_ERR_INVALID;
    }
    if (in_len < VLAN_TAG_LEN) {
        return MV_ERR_TRUNCATED;
    }

    tpid = mv_rd16be(in);
    if (!mv_is_vlan_tpid((uint32_t)tpid)) {
        return MV_ERR_BAD_TPID;
    }

    tci = mv_rd16be(in + 2);
    pcp = (uint32_t)((tci >> 13) & 0x7u);
    dei = (uint32_t)((tci >> 12) & 0x1u);
    vid = (uint32_t)(tci & 0x0FFFu);
    if (vid == VLAN_VID_RESERVED) {
        return MV_ERR_RESERVED_VID;
    }

    out_fields[0] = (uint32_t)tpid;
    out_fields[1] = pcp;
    out_fields[2] = dei;
    out_fields[3] = vid;
    return MV_OK;
}

/*
 * Validate whether a 4-byte VLAN tag has a valid TPID (0x8100/0x88A8) and
 * non-reserved VID (0x000..0xFFE). Returns 1 if valid, 0 otherwise.
 */
WASM_EXPORT uint32_t mv_vlan_is_valid_vid(uint32_t vid) {
    return (vid <= VLAN_VID_MAX_VALID) ? 1u : 0u;
}

/*
 * Parse 0, 1 (802.1Q / 802.1ad), or 2 (QinQ S-TAG + C-TAG) VLAN tags starting
 * at an Ethernet frame's first EtherType field (i.e. byte offset 12 of an
 * Ethernet II frame).
 *
 * Input: `in` points to the first 2-byte EtherType (followed by optional VLAN
 *        tags and inner EtherType).
 * Output:
 *   out_info[0] = tag_count (0, 1, or 2)
 *   out_info[1] = outer_tpid (0 if none)
 *   out_info[2] = outer_pcp
 *   out_info[3] = outer_dei
 *   out_info[4] = outer_vid
 *   out_info[5] = inner_tpid (0 if <2 tags)
 *   out_info[6] = inner_pcp
 *   out_info[7] = inner_dei
 *   out_info[8] = inner_vid
 *   out_info[9] = inner_ethertype (after all parsed tags)
 *   out_info[10] = bytes_consumed (2 + 4 * tag_count)
 *
 * QinQ validation rules:
 *   - Reserved VID 0xFFF on either outer or inner tag is rejected.
 *   - Two tags with an 802.1Q C-TAG outer (0x8100) and 802.1ad S-TAG inner
 *     (0x88A8) are rejected as invalid nesting order.
 *
 * Returns MV_OK (0) on success, negative error code on failure.
 */
WASM_EXPORT int32_t mv_qinq_parse(const uint8_t *in, uint32_t in_len,
                                  uint32_t *out_info) {
    uint32_t i;
    uint32_t off = 0;
    uint32_t tpid;
    uint32_t f[4];
    int32_t rc;

    if (!in || !out_info) {
        return MV_ERR_INVALID;
    }
    for (i = 0; i < 11u; i++) {
        out_info[i] = 0;
    }
    if (in_len < 2u) {
        return MV_ERR_TRUNCATED;
    }

    tpid = (uint32_t)mv_rd16be(in + off);
    if (!mv_is_vlan_tpid(tpid)) {
        out_info[0] = 0;
        out_info[9] = tpid;
        out_info[10] = 2u;
        return MV_OK;
    }

    /* Outer tag: requires 4-byte tag + 2-byte next EtherType */
    if (in_len - off < VLAN_TAG_LEN + 2u) {
        return MV_ERR_TRUNCATED;
    }
    rc = mv_vlan_decode(in + off, in_len - off, f);
    if (rc != MV_OK) {
        return rc;
    }
    out_info[0] = 1u;
    out_info[1] = f[0];
    out_info[2] = f[1];
    out_info[3] = f[2];
    out_info[4] = f[3];
    off += VLAN_TAG_LEN;

    /* Check for inner tag */
    tpid = (uint32_t)mv_rd16be(in + off);
    if (mv_is_vlan_tpid(tpid)) {
        /* Reject C-TAG wrapping S-TAG */
        if (out_info[1] == ETH_TYPE_VLAN_CTAG && tpid == ETH_TYPE_VLAN_STAG) {
            return MV_ERR_BAD_TPID;
        }
        if (in_len - off < VLAN_TAG_LEN + 2u) {
            return MV_ERR_TRUNCATED;
        }
        rc = mv_vlan_decode(in + off, in_len - off, f);
        if (rc != MV_OK) {
            return rc;
        }
        out_info[0] = 2u;
        out_info[5] = f[0];
        out_info[6] = f[1];
        out_info[7] = f[2];
        out_info[8] = f[3];
        off += VLAN_TAG_LEN;
        tpid = (uint32_t)mv_rd16be(in + off);
    }

    out_info[9] = tpid;
    out_info[10] = off + 2u;
    return MV_OK;
}

/* ---- RFC 3032 MPLS Label Stack Entry (LSE) codec & walker ---- */

/*
 * Encode a 4-byte MPLS Label Stack Entry in big-endian:
 *   bits 31..12: Label (20 bits)
 *   bits 11..9:  TC / Traffic Class (3 bits, formerly EXP)
 *   bit  8:      S / Bottom-of-Stack (1 bit)
 *   bits 7..0:   TTL / Time to Live (8 bits)
 */
WASM_EXPORT int32_t mv_mpls_encode_lse(uint8_t *out, uint32_t out_len,
                                       uint32_t label, uint32_t tc,
                                       uint32_t bos, uint32_t ttl) {
    uint32_t word;
    if (!out) {
        return MV_ERR_INVALID;
    }
    if (out_len < MPLS_LSE_LEN) {
        return MV_ERR_BUFFER_SMALL;
    }
    if (label > MPLS_MAX_LABEL || tc > 7u || bos > 1u || ttl > 0xFFu) {
        return MV_ERR_INVALID;
    }

    word = ((label & 0xFFFFFu) << 12) |
           ((tc & 0x7u) << 9) |
           ((bos & 0x1u) << 8) |
           (ttl & 0xFFu);
    mv_wr32be(out, word);
    return (int32_t)MPLS_LSE_LEN;
}

/*
 * Decode a 4-byte MPLS LSE into out_fields[5]:
 *   out_fields[0] = label (20b)
 *   out_fields[1] = tc (3b)
 *   out_fields[2] = bos / S (1b)
 *   out_fields[3] = ttl (8b)
 *   out_fields[4] = is_special (1 if label <= 15, else 0)
 */
WASM_EXPORT int32_t mv_mpls_decode_lse(const uint8_t *in, uint32_t in_len,
                                       uint32_t *out_fields) {
    uint32_t word;
    uint32_t label;
    if (!in || !out_fields) {
        return MV_ERR_INVALID;
    }
    if (in_len < MPLS_LSE_LEN) {
        return MV_ERR_TRUNCATED;
    }

    word = mv_rd32be(in);
    label = (word >> 12) & 0xFFFFFu;
    out_fields[0] = label;
    out_fields[1] = (word >> 9) & 0x7u;
    out_fields[2] = (word >> 8) & 0x1u;
    out_fields[3] = word & 0xFFu;
    out_fields[4] = (label <= MPLS_SPECIAL_MAX) ? 1u : 0u;
    return MV_OK;
}

WASM_EXPORT uint32_t mv_mpls_is_special_label(uint32_t label) {
    return (label <= MPLS_SPECIAL_MAX) ? 1u : 0u;
}

/*
 * Walk an MPLS label stack until Bottom-of-Stack (S=1) is seen.
 *
 * Output summary `out_summary[4]`:
 *   out_summary[0] = depth (number of LSEs parsed, 1..max_depth)
 *   out_summary[1] = bytes_consumed (depth * 4)
 *   out_summary[2] = special_count (number of entries with label 0..15)
 *   out_summary[3] = special_mask (bitmask of seen special labels 0..15)
 *
 * Optional `out_labels` (may be NULL): if non-NULL, writes 4 uint32_t per LSE:
 *   [label, tc, bos, ttl].
 *
 * Returns depth (>0) on success, or negative error code:
 *   MV_ERR_TRUNCATED      if buffer ends before S=1
 *   MV_ERR_STACK_OVERFLOW if max_depth is reached before S=1
 *   MV_ERR_NO_BOS         if 0 entries could be read
 */
WASM_EXPORT int32_t mv_mpls_walk_stack(const uint8_t *in, uint32_t in_len,
                                       uint32_t max_depth,
                                       uint32_t *out_summary,
                                       uint32_t *out_labels) {
    uint32_t depth = 0;
    uint32_t special_count = 0;
    uint32_t special_mask = 0;
    uint32_t off = 0;
    uint32_t f[5];
    int32_t rc;

    if (!in || !out_summary) {
        return MV_ERR_INVALID;
    }
    if (max_depth == 0u) {
        max_depth = MPLS_MAX_STACK_DEPTH;
    }
    out_summary[0] = 0;
    out_summary[1] = 0;
    out_summary[2] = 0;
    out_summary[3] = 0;

    while (depth < max_depth) {
        if (in_len - off < MPLS_LSE_LEN) {
            return MV_ERR_TRUNCATED;
        }
        rc = mv_mpls_decode_lse(in + off, in_len - off, f);
        if (rc != MV_OK) {
            return rc;
        }
        if (out_labels) {
            uint32_t base = depth * 4u;
            out_labels[base + 0u] = f[0];
            out_labels[base + 1u] = f[1];
            out_labels[base + 2u] = f[2];
            out_labels[base + 3u] = f[3];
        }
        if (f[4] != 0u) {
            special_count++;
            special_mask |= (1u << f[0]);
        }
        off += MPLS_LSE_LEN;
        depth++;

        if (f[2] == 1u) {
            out_summary[0] = depth;
            out_summary[1] = off;
            out_summary[2] = special_count;
            out_summary[3] = special_mask;
            return (int32_t)depth;
        }
    }

    return MV_ERR_STACK_OVERFLOW;
}

/* ---- RFC 2516 PPPoE header & Discovery TLV walker ---- */

/*
 * Encode a 6-byte PPPoE header:
 *   byte 0: Ver (4b = 1) | Type (4b = 1) -> 0x11
 *   byte 1: Code (PADI=0x09, PADO=0x07, PADR=0x19, PADS=0x65, PADT=0xA7, Session=0x00)
 *   bytes 2..3: Session ID (big-endian)
 *   bytes 4..5: Payload Length (big-endian)
 */
WASM_EXPORT int32_t mv_pppoe_encode_hdr(uint8_t *out, uint32_t out_len,
                                        uint32_t code, uint32_t session_id,
                                        uint32_t payload_len) {
    if (!out) {
        return MV_ERR_INVALID;
    }
    if (out_len < PPPOE_HDR_LEN) {
        return MV_ERR_BUFFER_SMALL;
    }
    if (!mv_is_valid_pppoe_code(code)) {
        return MV_ERR_BAD_CODE;
    }
    if (session_id > 0xFFFFu || payload_len > 0xFFFFu) {
        return MV_ERR_INVALID;
    }
    /* RFC 2516: PADI and PADR must use session ID 0x0000 */
    if ((code == PPPOE_CODE_PADI || code == PPPOE_CODE_PADR) && session_id != 0u) {
        return MV_ERR_BAD_SESSION;
    }

    out[0] = (uint8_t)((PPPOE_VER << 4) | PPPOE_TYPE);
    out[1] = (uint8_t)(code & 0xFFu);
    mv_wr16be(out + 2, (uint16_t)session_id);
    mv_wr16be(out + 4, (uint16_t)payload_len);
    return (int32_t)PPPOE_HDR_LEN;
}

/*
 * Decode a 6-byte PPPoE header into out_fields[5]:
 *   out_fields[0] = version (must be 1)
 *   out_fields[1] = type (must be 1)
 *   out_fields[2] = code
 *   out_fields[3] = session_id
 *   out_fields[4] = payload_len
 */
WASM_EXPORT int32_t mv_pppoe_decode_hdr(const uint8_t *in, uint32_t in_len,
                                        uint32_t *out_fields) {
    uint32_t ver;
    uint32_t type;
    uint32_t code;
    uint32_t sid;
    uint32_t plen;

    if (!in || !out_fields) {
        return MV_ERR_INVALID;
    }
    if (in_len < PPPOE_HDR_LEN) {
        return MV_ERR_TRUNCATED;
    }

    ver = (uint32_t)((in[0] >> 4) & 0x0Fu);
    type = (uint32_t)(in[0] & 0x0Fu);
    if (ver != PPPOE_VER || type != PPPOE_TYPE) {
        return MV_ERR_BAD_VER_TYPE;
    }

    code = (uint32_t)in[1];
    if (!mv_is_valid_pppoe_code(code)) {
        return MV_ERR_BAD_CODE;
    }

    sid = (uint32_t)mv_rd16be(in + 2);
    plen = (uint32_t)mv_rd16be(in + 4);
    if (in_len - PPPOE_HDR_LEN < plen) {
        return MV_ERR_BAD_LENGTH;
    }

    out_fields[0] = ver;
    out_fields[1] = type;
    out_fields[2] = code;
    out_fields[3] = sid;
    out_fields[4] = plen;
    return MV_OK;
}

/*
 * Encode a single PPPoE Discovery TLV tag (Type:16, Length:16, Value[len]).
 */
WASM_EXPORT int32_t mv_pppoe_encode_tlv(uint8_t *out, uint32_t out_len,
                                        uint32_t tag_type,
                                        const uint8_t *val, uint32_t val_len) {
    if (!out) {
        return MV_ERR_INVALID;
    }
    if (tag_type > 0xFFFFu || val_len > 0xFFFFu) {
        return MV_ERR_INVALID;
    }
    if (val_len > 0u && !val) {
        return MV_ERR_INVALID;
    }
    if (tag_type == PPPOE_TAG_END_OF_LIST && val_len != 0u) {
        return MV_ERR_BAD_LENGTH;
    }
    if (out_len < PPPOE_TLV_HDR_LEN + val_len) {
        return MV_ERR_BUFFER_SMALL;
    }

    mv_wr16be(out, (uint16_t)tag_type);
    mv_wr16be(out + 2, (uint16_t)val_len);
    if (val_len > 0u) {
        mv_copy(out + PPPOE_TLV_HDR_LEN, val, val_len);
    }
    return (int32_t)(PPPOE_TLV_HDR_LEN + val_len);
}

/*
 * Walk PPPoE Discovery TLV tags in `in[0..in_len)`.
 * Stops at End-of-List (0x0000) or end of buffer.
 *
 * `out_summary[4]`:
 *   out_summary[0] = tag_count (including End-of-List if seen)
 *   out_summary[1] = bytes_consumed
 *   out_summary[2] = seen_eol (1 if End-of-List 0x0000 encountered, else 0)
 *   out_summary[3] = known_mask:
 *       bit 0 (0x01): End-of-List (0x0000)
 *       bit 1 (0x02): Service-Name (0x0101)
 *       bit 2 (0x04): AC-Name (0x0102)
 *       bit 3 (0x08): Host-Uniq (0x0103)
 *       bit 4 (0x10): AC-Cookie (0x0104)
 *
 * Optional `out_tags` (may be NULL): if non-NULL and tag_count < max_tags,
 * writes 4 uint32_t per tag: [tag_type, tag_len, value_offset, end_offset].
 *
 * Returns tag_count (>=0) on success, or negative error code on truncation/bad length.
 */
WASM_EXPORT int32_t mv_pppoe_walk_tlvs(const uint8_t *in, uint32_t in_len,
                                       uint32_t max_tags,
                                       uint32_t *out_summary,
                                       uint32_t *out_tags) {
    uint32_t off = 0;
    uint32_t count = 0;
    uint32_t seen_eol = 0;
    uint32_t known_mask = 0;

    if (!in || !out_summary) {
        return MV_ERR_INVALID;
    }
    out_summary[0] = 0;
    out_summary[1] = 0;
    out_summary[2] = 0;
    out_summary[3] = 0;

    while (off < in_len) {
        uint32_t ttype;
        uint32_t tlen;
        uint32_t voff;

        if (in_len - off < PPPOE_TLV_HDR_LEN) {
            return MV_ERR_TRUNCATED;
        }
        ttype = (uint32_t)mv_rd16be(in + off);
        tlen = (uint32_t)mv_rd16be(in + off + 2u);
        voff = off + PPPOE_TLV_HDR_LEN;

        if (in_len - voff < tlen) {
            return MV_ERR_TRUNCATED;
        }
        if (ttype == PPPOE_TAG_END_OF_LIST && tlen != 0u) {
            return MV_ERR_BAD_LENGTH;
        }

        if (out_tags && count < max_tags) {
            uint32_t base = count * 4u;
            out_tags[base + 0u] = ttype;
            out_tags[base + 1u] = tlen;
            out_tags[base + 2u] = voff;
            out_tags[base + 3u] = voff + tlen;
        }

        switch (ttype) {
        case PPPOE_TAG_END_OF_LIST:  known_mask |= 0x01u; break;
        case PPPOE_TAG_SERVICE_NAME: known_mask |= 0x02u; break;
        case PPPOE_TAG_AC_NAME:      known_mask |= 0x04u; break;
        case PPPOE_TAG_HOST_UNIQ:    known_mask |= 0x08u; break;
        case PPPOE_TAG_AC_COOKIE:    known_mask |= 0x10u; break;
        default: break;
        }

        count++;
        off = voff + tlen;

        if (ttype == PPPOE_TAG_END_OF_LIST) {
            seen_eol = 1u;
            break;
        }
    }

    out_summary[0] = count;
    out_summary[1] = off;
    out_summary[2] = seen_eol;
    out_summary[3] = known_mask;
    return (int32_t)count;
}

/*
 * Find the first PPPoE Discovery TLV with the given `target_type`.
 * Writes [value_offset, value_len] to `out_slice[2]`.
 * Returns MV_OK (0) if found, MV_ERR_NOT_FOUND if absent, or error code.
 */
WASM_EXPORT int32_t mv_pppoe_find_tlv(const uint8_t *in, uint32_t in_len,
                                      uint32_t target_type,
                                      uint32_t *out_slice) {
    uint32_t off = 0;
    if (!in || !out_slice) {
        return MV_ERR_INVALID;
    }
    out_slice[0] = 0;
    out_slice[1] = 0;

    while (off < in_len) {
        uint32_t ttype;
        uint32_t tlen;
        uint32_t voff;
        if (in_len - off < PPPOE_TLV_HDR_LEN) {
            return MV_ERR_TRUNCATED;
        }
        ttype = (uint32_t)mv_rd16be(in + off);
        tlen = (uint32_t)mv_rd16be(in + off + 2u);
        voff = off + PPPOE_TLV_HDR_LEN;
        if (in_len - voff < tlen) {
            return MV_ERR_TRUNCATED;
        }
        if (ttype == target_type) {
            out_slice[0] = voff;
            out_slice[1] = tlen;
            return MV_OK;
        }
        if (ttype == PPPOE_TAG_END_OF_LIST) {
            if (tlen != 0u) {
                return MV_ERR_BAD_LENGTH;
            }
            break;
        }
        off = voff + tlen;
    }

    return MV_ERR_NOT_FOUND;
}

/* ---- Ethernet II header + VLAN/QinQ/MPLS/PPPoE dispatcher ---- */

/*
 * Encode a 14-byte Ethernet II header (dst[6], src[6], ethertype:16be).
 */
WASM_EXPORT int32_t mv_eth_encode_hdr(uint8_t *out, uint32_t out_len,
                                      const uint8_t *dst_mac,
                                      const uint8_t *src_mac,
                                      uint32_t ethertype) {
    if (!out || !dst_mac || !src_mac) {
        return MV_ERR_INVALID;
    }
    if (out_len < ETH_HDR_LEN) {
        return MV_ERR_BUFFER_SMALL;
    }
    if (ethertype > 0xFFFFu) {
        return MV_ERR_INVALID;
    }

    mv_copy(out, dst_mac, ETH_ADDR_LEN);
    mv_copy(out + ETH_ADDR_LEN, src_mac, ETH_ADDR_LEN);
    mv_wr16be(out + 12u, (uint16_t)ethertype);
    return (int32_t)ETH_HDR_LEN;
}

/*
 * Dispatch an Ethernet II frame across optional 802.1Q/802.1ad (QinQ) VLAN
 * tags, then inspect MPLS label stacks or PPPoE headers.
 *
 * Output `out_dispatch[10]`:
 *   out_dispatch[0] = proto_id (MV_PROTO_*)
 *   out_dispatch[1] = inner_ethertype
 *   out_dispatch[2] = vlan_count (0, 1, or 2)
 *   out_dispatch[3] = outer_vid (0 if none)
 *   out_dispatch[4] = inner_vid (0 if <2 tags)
 *   out_dispatch[5] = l3_offset (byte offset where payload starts after Eth + VLAN)
 *   out_dispatch[6] = mpls_depth (if MPLS) or pppoe_code (if PPPoE)
 *   out_dispatch[7] = mpls_special_count (if MPLS) or pppoe_session_id (if PPPoE)
 *   out_dispatch[8] = payload_offset (after MPLS stack or PPPoE header)
 *   out_dispatch[9] = pppoe_tlv_count (if PPPoE Discovery) or 0
 *
 * Returns MV_OK (0) on success, or negative error code on invalid/truncated frame.
 */
WASM_EXPORT int32_t mv_eth_dispatch(const uint8_t *frame, uint32_t frame_len,
                                    uint32_t *out_dispatch) {
    uint32_t i;
    uint32_t qinfo[11];
    uint32_t inner_etype;
    uint32_t l3_off;
    uint32_t proto;
    int32_t rc;

    if (!frame || !out_dispatch) {
        return MV_ERR_INVALID;
    }
    for (i = 0; i < 10u; i++) {
        out_dispatch[i] = 0;
    }
    if (frame_len < ETH_HDR_LEN) {
        return MV_ERR_TRUNCATED;
    }

    rc = mv_qinq_parse(frame + 12u, frame_len - 12u, qinfo);
    if (rc != MV_OK) {
        return rc;
    }

    inner_etype = qinfo[9];
    l3_off = 12u + qinfo[10];
    proto = mv_ethertype_to_proto(inner_etype);

    out_dispatch[0] = proto;
    out_dispatch[1] = inner_etype;
    out_dispatch[2] = qinfo[0];
    out_dispatch[3] = (qinfo[0] >= 1u) ? qinfo[4] : 0u;
    out_dispatch[4] = (qinfo[0] >= 2u) ? qinfo[8] : 0u;
    out_dispatch[5] = l3_off;
    out_dispatch[8] = l3_off;

    if (proto == MV_PROTO_MPLS_UC || proto == MV_PROTO_MPLS_MC) {
        uint32_t msum[4];
        rc = mv_mpls_walk_stack(frame + l3_off, frame_len - l3_off,
                                MPLS_MAX_STACK_DEPTH, msum, NULL);
        if (rc < 0) {
            return rc;
        }
        out_dispatch[6] = msum[0];
        out_dispatch[7] = msum[2];
        out_dispatch[8] = l3_off + msum[1];
    } else if (proto == MV_PROTO_PPPOE_DISC || proto == MV_PROTO_PPPOE_SESS) {
        uint32_t pf[5];
        rc = mv_pppoe_decode_hdr(frame + l3_off, frame_len - l3_off, pf);
        if (rc != MV_OK) {
            return rc;
        }
        out_dispatch[6] = pf[2]; /* code */
        out_dispatch[7] = pf[3]; /* session_id */
        out_dispatch[8] = l3_off + PPPOE_HDR_LEN;
        if (proto == MV_PROTO_PPPOE_DISC) {
            uint32_t tsum[4];
            rc = mv_pppoe_walk_tlvs(frame + l3_off + PPPOE_HDR_LEN,
                                    pf[4], 0u, tsum, NULL);
            if (rc < 0) {
                return rc;
            }
            out_dispatch[9] = tsum[0];
        }
    }

    return MV_OK;
}
