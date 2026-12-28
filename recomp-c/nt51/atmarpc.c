/*
 * NT 5.1 (Windows XP SP1) ATMARP Client Driver (atmarpc.sys / net/atm/arp/atmarpc)
 * RFC 1483/2684 LLC/SNAP header, RFC 2225 ATMARP/InATMARP packet codec,
 * IPv4<->20-byte ATM NSAP cache table, and ATM AAL5/Traffic Descriptor math
 * ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/net/atm/arp/atmarpc/:
 *   - arppkt.h:
 *       AA_PKT_LLC_SNAP_HEADER (8 bytes: AA AA 03 00 00 00 + EtherType BE16),
 *       AA_PKT_ETHERTYPE_IP (0x0800), AA_PKT_ETHERTYPE_ARP (0x0806),
 *       AA_ARP_PKT_HEADER (20 bytes fixed before Variable[1]),
 *       AA_PKT_HRD (0x0013 / AA_PKT_ATM_FORUM_AF 19), AA_PKT_PRO (0x0800),
 *       AA_PKT_OP_TYPE_ARP_REQUEST (1), AA_PKT_OP_TYPE_ARP_REPLY (2),
 *       AA_PKT_OP_TYPE_INARP_REQUEST (8), AA_PKT_OP_TYPE_INARP_REPLY (9),
 *       AA_PKT_OP_TYPE_ARP_NAK (10),
 *       AA_PKT_ATM_ADDRESS_NSAP (0x00), AA_PKT_ATM_ADDRESS_E164 (0x40),
 *       AA_PKT_ATM_ADDRESS_BIT (0x40), AA_IPV4_ADDRESS_LENGTH (4),
 *       AA_ATM_ESI_LEN (6), AA_ATM_ESI_OFFSET (13).
 *   - arppkt.c:
 *       AtmArpBuildARPPacket (LLC/SNAP + fixed header + variable fields),
 *       AtmArpHandleARPPacket (LLC/SNAP check, hrd/pro check, spln/tpln check,
 *       zero IP detection, variable field bounds check, NAK swap semantics).
 *   - atmarp.h:
 *       AA_IP_ENTRY_STATE_MASK (0x0F), AA_IP_ENTRY_IDLE (0),
 *       AA_IP_ENTRY_IDLE2 (1), AA_IP_ENTRY_ARPING (2),
 *       AA_IP_ENTRY_INARPING (3), AA_IP_ENTRY_RESOLVED (4),
 *       AA_IP_ENTRY_COMM_ERROR (5), AA_IP_ENTRY_ABORTING (6),
 *       AA_IP_ENTRY_AGED_OUT (7), AA_IP_ENTRY_SEEN_NAK (8),
 *       AA_IP_ENTRY_IS_STATIC (0x20000000),
 *       AA_DEF_ATM_MAX_PACKET_SIZE (9188+8), AA_MAX_ATM_MAX_PACKET_SIZE (65535),
 *       AA_DEF_SERVER_REGISTRATION_TIMEOUT (3),
 *       AA_DEF_ADDRESS_RESOLUTION_TIMEOUT (3),
 *       AA_DEF_ARP_ENTRY_AGING_TIMEOUT (900),
 *       AA_DEF_VC_AGING_TIMEOUT (60),
 *       AA_DEF_INARP_WAIT_TIMEOUT (5).
 *   - aaqos.h:
 *       ENCAPSULATION_TYPE_LLCSNAP (0), ENCAPSULATION_TYPE_NULL (1),
 *       AAF_DEF_LOWBW_SEND_BANDWIDTH (6000 B/s),
 *       AAF_DEF_HIGHBW_SEND_BANDWIDTH (250000 B/s),
 *       AAF_DEF_LOWBW_AGING_TIME (30 s),
 *       AAF_DEF_HIGHBW_AGING_TIME (10 s).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Freestanding byte helpers (avoid libc memcpy/memset imports) --- */

static void aa_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static void aa_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static int32_t aa_cmp(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        if (a[i] != b[i]) {
            return (int32_t)a[i] - (int32_t)b[i];
        }
    }
    return 0;
}

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0] << 8) | (uint32_t)p[1]);
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* --- Constants from NT 5.1 net/atm/arp/atmarpc/arppkt.h --- */

#define LLC_SNAP_LLC0                    0xAAu
#define LLC_SNAP_LLC1                    0xAAu
#define LLC_SNAP_LLC2                    0x03u
#define LLC_SNAP_OUI0                    0x00u
#define LLC_SNAP_OUI1                    0x00u
#define LLC_SNAP_OUI2                    0x00u

#define AA_PKT_LLC_SNAP_HEADER_LENGTH    8u
#define AA_ARP_PKT_HEADER_LENGTH         20u

#define AA_PKT_ETHERTYPE_IP              0x0800u
#define AA_PKT_ETHERTYPE_ARP             0x0806u

#define AA_PKT_HRD                       0x0013u
#define AA_PKT_PRO                       0x0800u

#define AA_PKT_OP_TYPE_ARP_REQUEST       1u
#define AA_PKT_OP_TYPE_ARP_REPLY         2u
#define AA_PKT_OP_TYPE_INARP_REQUEST     8u
#define AA_PKT_OP_TYPE_INARP_REPLY       9u
#define AA_PKT_OP_TYPE_ARP_NAK           10u

#define AA_PKT_ATM_ADDRESS_NSAP          0x00u
#define AA_PKT_ATM_ADDRESS_E164          0x40u
#define AA_PKT_ATM_ADDRESS_BIT           0x40u

#define AA_IPV4_ADDRESS_LENGTH           4u
#define ATM_ADDRESS_LENGTH               20u

/* --- Constants from NT 5.1 net/atm/arp/atmarpc/atmarp.h --- */

#define AA_IP_ENTRY_STATE_MASK           0x0000000Fu
#define AA_IP_ENTRY_IDLE                 0x00000000u
#define AA_IP_ENTRY_IDLE2                0x00000001u
#define AA_IP_ENTRY_ARPING               0x00000002u
#define AA_IP_ENTRY_INARPING             0x00000003u
#define AA_IP_ENTRY_RESOLVED             0x00000004u
#define AA_IP_ENTRY_COMM_ERROR           0x00000005u
#define AA_IP_ENTRY_ABORTING             0x00000006u
#define AA_IP_ENTRY_AGED_OUT             0x00000007u
#define AA_IP_ENTRY_SEEN_NAK             0x00000008u
#define AA_IP_ENTRY_IS_STATIC            0x20000000u

#define AA_DEF_SERVER_REGISTRATION_TIMEOUT 3u
#define AA_DEF_ADDRESS_RESOLUTION_TIMEOUT  3u
#define AA_DEF_ARP_ENTRY_AGING_TIMEOUT     900u
#define AA_DEF_VC_AGING_TIMEOUT            60u
#define AA_DEF_INARP_WAIT_TIMEOUT          5u

#define AA_DEF_ATM_MAX_PACKET_SIZE         9196u
#define AA_MAX_ATM_MAX_PACKET_SIZE         65535u

/* --- Standard ATM AAL5 cell constants --- */

#define ATM_CELL_HEADER_BYTES            5u
#define ATM_CELL_PAYLOAD_BYTES           48u
#define ATM_CELL_TOTAL_BYTES             53u
#define ATM_AAL5_TRAILER_BYTES           8u

/* --- Error codes for packet decode --- */

#define AA_ERR_OK                        0
#define AA_ERR_BAD_ARG                   (-1)
#define AA_ERR_BAD_LLCSNAP               (-2)
#define AA_ERR_BAD_ETHERTYPE             (-3)
#define AA_ERR_BAD_HRD_PRO               (-4)
#define AA_ERR_BAD_PROTO_LEN             (-5)
#define AA_ERR_BAD_OPCODE                (-6)
#define AA_ERR_TRUNCATED                 (-7)
#define AA_ERR_INFO_TOO_SMALL            (-8)

/* Parsed info output buffer size (16 x uint32_t) */
#define AA_PARSED_INFO_BYTES             64u

/* --- Static scratch buffer for JS/WASM callers --- */

#define ATMARPC_SCRATCH_SIZE             4096u
static uint8_t g_scratch[ATMARPC_SCRATCH_SIZE];

WASM_EXPORT uint32_t atmarpc_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t atmarpc_scratch_size(void) {
    return ATMARPC_SCRATCH_SIZE;
}

/* --- Default timeout helper (from atmarp.h) --- */

WASM_EXPORT uint32_t atmarpc_default_timeout(uint32_t kind) {
    switch (kind) {
        case 0u: return AA_DEF_ARP_ENTRY_AGING_TIMEOUT;
        case 1u: return AA_DEF_VC_AGING_TIMEOUT;
        case 2u: return AA_DEF_INARP_WAIT_TIMEOUT;
        case 3u: return AA_DEF_ADDRESS_RESOLUTION_TIMEOUT;
        case 4u: return AA_DEF_SERVER_REGISTRATION_TIMEOUT;
        default: return 0u;
    }
}

/* --- RFC 1483/2684 LLC/SNAP header (arppkt.h AA_PKT_LLC_SNAP_HEADER) --- */

WASM_EXPORT uint32_t atmarpc_llc_snap_encode(uint32_t out_ptr, uint32_t out_len, uint32_t ethertype) {
    uint8_t *p = (uint8_t *)(uintptr_t)out_ptr;
    if (out_ptr == 0u || out_len < AA_PKT_LLC_SNAP_HEADER_LENGTH) {
        return 0u;
    }
    p[0] = LLC_SNAP_LLC0;
    p[1] = LLC_SNAP_LLC1;
    p[2] = LLC_SNAP_LLC2;
    p[3] = LLC_SNAP_OUI0;
    p[4] = LLC_SNAP_OUI1;
    p[5] = LLC_SNAP_OUI2;
    write_be16(p + 6, ethertype & 0xFFFFu);
    return AA_PKT_LLC_SNAP_HEADER_LENGTH;
}

WASM_EXPORT uint32_t atmarpc_llc_snap_validate(uint32_t pkt_ptr, uint32_t pkt_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)pkt_ptr;
    if (pkt_ptr == 0u || pkt_len < AA_PKT_LLC_SNAP_HEADER_LENGTH) {
        return 0u;
    }
    if (p[0] == LLC_SNAP_LLC0 &&
        p[1] == LLC_SNAP_LLC1 &&
        p[2] == LLC_SNAP_LLC2 &&
        p[3] == LLC_SNAP_OUI0 &&
        p[4] == LLC_SNAP_OUI1 &&
        p[5] == LLC_SNAP_OUI2) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t atmarpc_llc_snap_decode(uint32_t pkt_ptr, uint32_t pkt_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)pkt_ptr;
    if (!atmarpc_llc_snap_validate(pkt_ptr, pkt_len)) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)read_be16(p + 6);
}

/* --- RFC 2225 ATMARP / InATMARP packet codec (arppkt.h, arppkt.c) --- */

static uint32_t is_valid_op(uint32_t op) {
    return (op == AA_PKT_OP_TYPE_ARP_REQUEST ||
            op == AA_PKT_OP_TYPE_ARP_REPLY ||
            op == AA_PKT_OP_TYPE_INARP_REQUEST ||
            op == AA_PKT_OP_TYPE_INARP_REPLY ||
            op == AA_PKT_OP_TYPE_ARP_NAK) ? 1u : 0u;
}

static uint32_t is_zero_ipv4(const uint8_t *p) {
    return (p[0] == 0u && p[1] == 0u && p[2] == 0u && p[3] == 0u) ? 1u : 0u;
}

/*
 * Encodes an RFC 2225 ATMARP/InATMARP packet with LLC/SNAP encapsulation.
 * shtl/sstl/thtl/tstl follow NT 5.1 arppkt.h Type+Length encoding:
 *   bit 6 (0x40) = 0 for NSAP (AA_PKT_ATM_ADDRESS_NSAP),
 *   bit 6 (0x40) = 1 for E.164 (AA_PKT_ATM_ADDRESS_E164),
 *   bits 5..0 (0x3F) = length in bytes (0..63).
 * Pass 0 for any optional pointer (or 0 type+len) to omit that field.
 * Returns total encoded packet length in bytes, or 0 on error.
 */
WASM_EXPORT uint32_t atmarpc_pkt_encode(
    uint32_t out_ptr,
    uint32_t out_len,
    uint32_t op,
    uint32_t shtl,
    uint32_t src_atm_ptr,
    uint32_t sstl,
    uint32_t src_sub_ptr,
    uint32_t src_ip_ptr,
    uint32_t thtl,
    uint32_t dst_atm_ptr,
    uint32_t tstl,
    uint32_t dst_sub_ptr,
    uint32_t dst_ip_ptr
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t src_atm_len = shtl & ~AA_PKT_ATM_ADDRESS_BIT;
    uint32_t src_sub_len = sstl & ~AA_PKT_ATM_ADDRESS_BIT;
    uint32_t dst_atm_len = thtl & ~AA_PKT_ATM_ADDRESS_BIT;
    uint32_t dst_sub_len = tstl & ~AA_PKT_ATM_ADDRESS_BIT;
    uint32_t spln = (src_ip_ptr != 0u) ? AA_IPV4_ADDRESS_LENGTH : 0u;
    uint32_t tpln = (dst_ip_ptr != 0u) ? AA_IPV4_ADDRESS_LENGTH : 0u;
    uint32_t total;
    uint32_t off;

    if (out_ptr == 0u || !is_valid_op(op)) {
        return 0u;
    }
    if ((shtl & 0xBFu) != src_atm_len || (sstl & 0xBFu) != src_sub_len ||
        (thtl & 0xBFu) != dst_atm_len || (tstl & 0xBFu) != dst_sub_len) {
        return 0u;
    }
    if (src_atm_len > 0u && src_atm_ptr == 0u) return 0u;
    if (src_sub_len > 0u && src_sub_ptr == 0u) return 0u;
    if (dst_atm_len > 0u && dst_atm_ptr == 0u) return 0u;
    if (dst_sub_len > 0u && dst_sub_ptr == 0u) return 0u;

    total = AA_ARP_PKT_HEADER_LENGTH +
            src_atm_len + src_sub_len + spln +
            dst_atm_len + dst_sub_len + tpln;

    if (total > out_len) {
        return 0u;
    }

    aa_zero(out, total);

    /* LLC/SNAP header (bytes 0..7) */
    out[0] = LLC_SNAP_LLC0;
    out[1] = LLC_SNAP_LLC1;
    out[2] = LLC_SNAP_LLC2;
    out[3] = LLC_SNAP_OUI0;
    out[4] = LLC_SNAP_OUI1;
    out[5] = LLC_SNAP_OUI2;
    write_be16(out + 6, AA_PKT_ETHERTYPE_ARP);

    /* Fixed ATMARP header (bytes 8..19) */
    write_be16(out + 8, AA_PKT_HRD);
    write_be16(out + 10, AA_PKT_PRO);
    out[12] = (src_atm_len > 0u) ? (uint8_t)(shtl & 0xFFu) : 0u;
    out[13] = (src_sub_len > 0u) ? (uint8_t)(sstl & 0xFFu) : 0u;
    write_be16(out + 14, op);
    out[16] = (uint8_t)spln;
    out[17] = (dst_atm_len > 0u) ? (uint8_t)(thtl & 0xFFu) : 0u;
    out[18] = (dst_sub_len > 0u) ? (uint8_t)(tstl & 0xFFu) : 0u;
    out[19] = (uint8_t)tpln;

    /* Variable fields starting at byte 20 */
    off = AA_ARP_PKT_HEADER_LENGTH;
    if (src_atm_len > 0u) {
        aa_copy(out + off, (const uint8_t *)(uintptr_t)src_atm_ptr, src_atm_len);
        off += src_atm_len;
    }
    if (src_sub_len > 0u) {
        aa_copy(out + off, (const uint8_t *)(uintptr_t)src_sub_ptr, src_sub_len);
        off += src_sub_len;
    }
    if (spln > 0u) {
        aa_copy(out + off, (const uint8_t *)(uintptr_t)src_ip_ptr, AA_IPV4_ADDRESS_LENGTH);
        off += AA_IPV4_ADDRESS_LENGTH;
    }
    if (dst_atm_len > 0u) {
        aa_copy(out + off, (const uint8_t *)(uintptr_t)dst_atm_ptr, dst_atm_len);
        off += dst_atm_len;
    }
    if (dst_sub_len > 0u) {
        aa_copy(out + off, (const uint8_t *)(uintptr_t)dst_sub_ptr, dst_sub_len);
        off += dst_sub_len;
    }
    if (tpln > 0u) {
        aa_copy(out + off, (const uint8_t *)(uintptr_t)dst_ip_ptr, AA_IPV4_ADDRESS_LENGTH);
        off += AA_IPV4_ADDRESS_LENGTH;
    }

    return off;
}

/*
 * Decodes and validates an RFC 2225 ATMARP/InATMARP packet.
 * Mirrors NT 5.1 AtmArpHandleARPPacket checks (LLC/SNAP, EtherType 0x0806,
 * hrd 0x0013, pro 0x0800, spln/tpln 0 or 4, valid opcode, bounds check).
 * Writes 16 little-endian uint32_t fields into out_info_ptr (64 bytes):
 *   [0]  op            [4]  shtl          [8]  sstl          [12] spln
 *   [16] thtl          [20] tstl          [24] tpln          [28] total_len
 *   [32] src_atm_off   [36] src_sub_off   [40] src_ip_off    [44] dst_atm_off
 *   [48] dst_sub_off   [52] dst_ip_off    [56] src_ip_zero   [60] dst_ip_zero
 * Returns 0 on success or negative AA_ERR_* code.
 */
WASM_EXPORT int32_t atmarpc_pkt_decode(
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t out_info_ptr,
    uint32_t out_info_len
) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)pkt_ptr;
    uint8_t *info = (uint8_t *)(uintptr_t)out_info_ptr;
    uint32_t ethertype;
    uint32_t hrd;
    uint32_t pro;
    uint32_t shtl;
    uint32_t sstl;
    uint32_t op;
    uint32_t spln;
    uint32_t thtl;
    uint32_t tstl;
    uint32_t tpln;
    uint32_t src_atm_len;
    uint32_t src_sub_len;
    uint32_t dst_atm_len;
    uint32_t dst_sub_len;
    uint32_t off;
    uint32_t src_atm_off = 0u;
    uint32_t src_sub_off = 0u;
    uint32_t src_ip_off = 0u;
    uint32_t dst_atm_off = 0u;
    uint32_t dst_sub_off = 0u;
    uint32_t dst_ip_off = 0u;
    uint32_t src_ip_zero = 0u;
    uint32_t dst_ip_zero = 0u;

    if (pkt_ptr == 0u || out_info_ptr == 0u) {
        return AA_ERR_BAD_ARG;
    }
    if (out_info_len < AA_PARSED_INFO_BYTES) {
        return AA_ERR_INFO_TOO_SMALL;
    }
    if (pkt_len < AA_PKT_LLC_SNAP_HEADER_LENGTH) {
        return AA_ERR_TRUNCATED;
    }
    if (!atmarpc_llc_snap_validate(pkt_ptr, pkt_len)) {
        return AA_ERR_BAD_LLCSNAP;
    }
    ethertype = (uint32_t)read_be16(p + 6);
    if (ethertype != AA_PKT_ETHERTYPE_ARP) {
        return AA_ERR_BAD_ETHERTYPE;
    }
    if (pkt_len < AA_ARP_PKT_HEADER_LENGTH) {
        return AA_ERR_TRUNCATED;
    }

    hrd = (uint32_t)read_be16(p + 8);
    pro = (uint32_t)read_be16(p + 10);
    if (hrd != AA_PKT_HRD || pro != AA_PKT_PRO) {
        return AA_ERR_BAD_HRD_PRO;
    }

    shtl = (uint32_t)p[12];
    sstl = (uint32_t)p[13];
    op = (uint32_t)read_be16(p + 14);
    spln = (uint32_t)p[16];
    thtl = (uint32_t)p[17];
    tstl = (uint32_t)p[18];
    tpln = (uint32_t)p[19];

    if (!is_valid_op(op)) {
        return AA_ERR_BAD_OPCODE;
    }
    if (spln != 0u && spln != AA_IPV4_ADDRESS_LENGTH) {
        return AA_ERR_BAD_PROTO_LEN;
    }
    if (tpln != 0u && tpln != AA_IPV4_ADDRESS_LENGTH) {
        return AA_ERR_BAD_PROTO_LEN;
    }

    src_atm_len = shtl & ~AA_PKT_ATM_ADDRESS_BIT;
    src_sub_len = sstl & ~AA_PKT_ATM_ADDRESS_BIT;
    dst_atm_len = thtl & ~AA_PKT_ATM_ADDRESS_BIT;
    dst_sub_len = tstl & ~AA_PKT_ATM_ADDRESS_BIT;

    off = AA_ARP_PKT_HEADER_LENGTH;
    if (pkt_len - off < src_atm_len) return AA_ERR_TRUNCATED;
    if (shtl != 0u) {
        src_atm_off = off;
        off += src_atm_len;
    }
    if (pkt_len - off < src_sub_len) return AA_ERR_TRUNCATED;
    if (sstl != 0u) {
        src_sub_off = off;
        off += src_sub_len;
    }
    if (pkt_len - off < spln) return AA_ERR_TRUNCATED;
    if (spln != 0u) {
        src_ip_off = off;
        src_ip_zero = is_zero_ipv4(p + off);
        off += spln;
    }
    if (pkt_len - off < dst_atm_len) return AA_ERR_TRUNCATED;
    if (thtl != 0u) {
        dst_atm_off = off;
        off += dst_atm_len;
    }
    if (pkt_len - off < dst_sub_len) return AA_ERR_TRUNCATED;
    if (tstl != 0u) {
        dst_sub_off = off;
        off += dst_sub_len;
    }
    if (pkt_len - off < tpln) return AA_ERR_TRUNCATED;
    if (tpln != 0u) {
        dst_ip_off = off;
        dst_ip_zero = is_zero_ipv4(p + off);
        off += tpln;
    }

    write_le32(info + 0, op);
    write_le32(info + 4, shtl);
    write_le32(info + 8, sstl);
    write_le32(info + 12, spln);
    write_le32(info + 16, thtl);
    write_le32(info + 20, tstl);
    write_le32(info + 24, tpln);
    write_le32(info + 28, off);
    write_le32(info + 32, src_atm_off);
    write_le32(info + 36, src_sub_off);
    write_le32(info + 40, src_ip_off);
    write_le32(info + 44, dst_atm_off);
    write_le32(info + 48, dst_sub_off);
    write_le32(info + 52, dst_ip_off);
    write_le32(info + 56, src_ip_zero);
    write_le32(info + 60, dst_ip_zero);

    return AA_ERR_OK;
}

/* --- ATMARP IPv4 <-> 20-byte ATM NSAP cache table (32 entries) --- */

#define ATMARPC_CACHE_CAP                32u

typedef struct {
    uint8_t used;
    uint8_t atm_len;
    uint8_t pad[2];
    uint32_t ip_be;
    uint32_t flags;
    uint32_t ttl_sec;
    uint8_t atm_addr[ATM_ADDRESS_LENGTH];
} AtmarpCacheEntry;

static AtmarpCacheEntry g_cache[ATMARPC_CACHE_CAP];

static void cache_entry_clear(AtmarpCacheEntry *e) {
    e->used = 0u;
    e->atm_len = 0u;
    e->pad[0] = 0u;
    e->pad[1] = 0u;
    e->ip_be = 0u;
    e->flags = AA_IP_ENTRY_IDLE;
    e->ttl_sec = 0u;
    aa_zero(e->atm_addr, ATM_ADDRESS_LENGTH);
}

WASM_EXPORT void atmarpc_cache_clear(void) {
    uint32_t i;
    for (i = 0u; i < ATMARPC_CACHE_CAP; i++) {
        cache_entry_clear(&g_cache[i]);
    }
}

WASM_EXPORT uint32_t atmarpc_cache_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < ATMARPC_CACHE_CAP; i++) {
        if (g_cache[i].used != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT int32_t atmarpc_cache_lookup_ip(uint32_t ip_be) {
    uint32_t i;
    for (i = 0u; i < ATMARPC_CACHE_CAP; i++) {
        if (g_cache[i].used != 0u && g_cache[i].ip_be == ip_be) {
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT int32_t atmarpc_cache_lookup_atm(uint32_t atm_ptr, uint32_t atm_len) {
    const uint8_t *addr = (const uint8_t *)(uintptr_t)atm_ptr;
    uint32_t i;
    if (atm_ptr == 0u || atm_len == 0u || atm_len > ATM_ADDRESS_LENGTH) {
        return -1;
    }
    for (i = 0u; i < ATMARPC_CACHE_CAP; i++) {
        if (g_cache[i].used != 0u &&
            g_cache[i].atm_len == (uint8_t)atm_len &&
            aa_cmp(g_cache[i].atm_addr, addr, atm_len) == 0) {
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT int32_t atmarpc_cache_add(
    uint32_t ip_be,
    uint32_t atm_ptr,
    uint32_t atm_len,
    uint32_t state,
    uint32_t ttl_sec,
    uint32_t is_static
) {
    int32_t idx;
    uint32_t i;
    AtmarpCacheEntry *e;

    if (ip_be == 0u || atm_len > ATM_ADDRESS_LENGTH) {
        return -1;
    }
    if (atm_len > 0u && atm_ptr == 0u) {
        return -1;
    }

    idx = atmarpc_cache_lookup_ip(ip_be);
    if (idx < 0) {
        for (i = 0u; i < ATMARPC_CACHE_CAP; i++) {
            if (g_cache[i].used == 0u) {
                idx = (int32_t)i;
                break;
            }
        }
        if (idx < 0) {
            return -1;
        }
    }

    e = &g_cache[(uint32_t)idx];
    e->used = 1u;
    e->ip_be = ip_be;
    e->flags = (state & AA_IP_ENTRY_STATE_MASK) |
               (is_static != 0u ? AA_IP_ENTRY_IS_STATIC : 0u);
    e->ttl_sec = (ttl_sec > 0u) ? ttl_sec : AA_DEF_ARP_ENTRY_AGING_TIMEOUT;
    aa_zero(e->atm_addr, ATM_ADDRESS_LENGTH);
    if (atm_len > 0u) {
        aa_copy(e->atm_addr, (const uint8_t *)(uintptr_t)atm_ptr, atm_len);
        e->atm_len = (uint8_t)atm_len;
    } else {
        e->atm_len = 0u;
    }
    return idx;
}

WASM_EXPORT int32_t atmarpc_cache_set_resolved(
    uint32_t ip_be,
    uint32_t atm_ptr,
    uint32_t atm_len,
    uint32_t ttl_sec
) {
    int32_t idx = atmarpc_cache_lookup_ip(ip_be);
    AtmarpCacheEntry *e;
    if (atm_ptr == 0u || atm_len == 0u || atm_len > ATM_ADDRESS_LENGTH) {
        return -1;
    }
    if (idx < 0) {
        return atmarpc_cache_add(ip_be, atm_ptr, atm_len, AA_IP_ENTRY_RESOLVED, ttl_sec, 0u);
    }
    e = &g_cache[(uint32_t)idx];
    e->flags = (e->flags & ~AA_IP_ENTRY_STATE_MASK) | AA_IP_ENTRY_RESOLVED;
    e->ttl_sec = (ttl_sec > 0u) ? ttl_sec : AA_DEF_ARP_ENTRY_AGING_TIMEOUT;
    aa_zero(e->atm_addr, ATM_ADDRESS_LENGTH);
    aa_copy(e->atm_addr, (const uint8_t *)(uintptr_t)atm_ptr, atm_len);
    e->atm_len = (uint8_t)atm_len;
    return idx;
}

WASM_EXPORT int32_t atmarpc_cache_set_unresolved(uint32_t ip_be, uint32_t state) {
    int32_t idx = atmarpc_cache_lookup_ip(ip_be);
    AtmarpCacheEntry *e;
    uint32_t s = state & AA_IP_ENTRY_STATE_MASK;
    if (idx < 0) {
        return -1;
    }
    if (s == AA_IP_ENTRY_RESOLVED) {
        s = AA_IP_ENTRY_IDLE;
    }
    e = &g_cache[(uint32_t)idx];
    e->flags = (e->flags & ~AA_IP_ENTRY_STATE_MASK) | s;
    e->atm_len = 0u;
    aa_zero(e->atm_addr, ATM_ADDRESS_LENGTH);
    return idx;
}

WASM_EXPORT uint32_t atmarpc_cache_get_ip(uint32_t index) {
    if (index >= ATMARPC_CACHE_CAP || g_cache[index].used == 0u) {
        return 0u;
    }
    return g_cache[index].ip_be;
}

WASM_EXPORT uint32_t atmarpc_cache_get_atm(uint32_t index, uint32_t out_ptr, uint32_t out_len) {
    uint32_t len;
    if (index >= ATMARPC_CACHE_CAP || g_cache[index].used == 0u || out_ptr == 0u) {
        return 0u;
    }
    len = (uint32_t)g_cache[index].atm_len;
    if (len == 0u || out_len < len) {
        return 0u;
    }
    aa_copy((uint8_t *)(uintptr_t)out_ptr, g_cache[index].atm_addr, len);
    return len;
}

WASM_EXPORT uint32_t atmarpc_cache_get_state(uint32_t index) {
    if (index >= ATMARPC_CACHE_CAP || g_cache[index].used == 0u) {
        return 0xFFFFFFFFu;
    }
    return g_cache[index].flags & AA_IP_ENTRY_STATE_MASK;
}

WASM_EXPORT uint32_t atmarpc_cache_get_ttl(uint32_t index) {
    if (index >= ATMARPC_CACHE_CAP || g_cache[index].used == 0u) {
        return 0u;
    }
    return g_cache[index].ttl_sec;
}

WASM_EXPORT uint32_t atmarpc_cache_is_static(uint32_t index) {
    if (index >= ATMARPC_CACHE_CAP || g_cache[index].used == 0u) {
        return 0u;
    }
    return (g_cache[index].flags & AA_IP_ENTRY_IS_STATIC) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t atmarpc_cache_delete_ip(uint32_t ip_be) {
    int32_t idx = atmarpc_cache_lookup_ip(ip_be);
    if (idx < 0) {
        return 0u;
    }
    cache_entry_clear(&g_cache[(uint32_t)idx]);
    return 1u;
}

/*
 * Ages non-static cache entries by elapsed_sec seconds.
 * Entries whose remaining TTL reaches 0 transition to AA_IP_ENTRY_AGED_OUT
 * and are removed from the table. Returns number of entries expired.
 */
WASM_EXPORT uint32_t atmarpc_cache_age(uint32_t elapsed_sec) {
    uint32_t i;
    uint32_t expired = 0u;
    for (i = 0u; i < ATMARPC_CACHE_CAP; i++) {
        AtmarpCacheEntry *e = &g_cache[i];
        if (e->used == 0u) {
            continue;
        }
        if ((e->flags & AA_IP_ENTRY_IS_STATIC) != 0u) {
            continue;
        }
        if (elapsed_sec >= e->ttl_sec) {
            e->flags = (e->flags & ~AA_IP_ENTRY_STATE_MASK) | AA_IP_ENTRY_AGED_OUT;
            cache_entry_clear(e);
            expired++;
        } else {
            e->ttl_sec -= elapsed_sec;
        }
    }
    return expired;
}

/* --- ATM AAL5 / Traffic Descriptor cell-count & bitrate helpers --- */

/*
 * Computes the number of 53-byte ATM cells needed to carry an AAL5 CPCS-SDU
 * of sdu_bytes (adds 8-byte CPCS-PDU trailer, rounded up to 48-byte payloads).
 * Returns 0xFFFFFFFF on 32-bit overflow.
 */
WASM_EXPORT uint32_t atmarpc_aal5_cell_count(uint32_t sdu_bytes) {
    uint32_t overhead = ATM_AAL5_TRAILER_BYTES + (ATM_CELL_PAYLOAD_BYTES - 1u);
    if (sdu_bytes > 0xFFFFFFFFu - overhead) {
        return 0xFFFFFFFFu;
    }
    return (sdu_bytes + overhead) / ATM_CELL_PAYLOAD_BYTES;
}

WASM_EXPORT uint32_t atmarpc_aal5_wire_bytes(uint32_t sdu_bytes) {
    uint32_t cells = atmarpc_aal5_cell_count(sdu_bytes);
    if (cells == 0xFFFFFFFFu || cells > 0xFFFFFFFFu / ATM_CELL_TOTAL_BYTES) {
        return 0xFFFFFFFFu;
    }
    return cells * ATM_CELL_TOTAL_BYTES;
}

WASM_EXPORT uint32_t atmarpc_aal5_pad_bytes(uint32_t sdu_bytes) {
    uint32_t cells = atmarpc_aal5_cell_count(sdu_bytes);
    if (cells == 0xFFFFFFFFu) {
        return 0xFFFFFFFFu;
    }
    return (cells * ATM_CELL_PAYLOAD_BYTES) - sdu_bytes - ATM_AAL5_TRAILER_BYTES;
}

/*
 * Converts cell rate (cells/sec, e.g. PCR) to line bitrate in kbps:
 *   (cps * 53 * 8) / 1000 = (cps * 424) / 1000.
 * Uses split q/r arithmetic to stay in 32-bit math (no __multi3 helper).
 */
WASM_EXPORT uint32_t atmarpc_cps_to_kbps(uint32_t cps) {
    uint32_t q = cps / 1000u;
    uint32_t r = cps % 1000u;
    if (q > 0xFFFFFFFFu / 424u) {
        return 0xFFFFFFFFu;
    }
    return (q * 424u) + ((r * 424u) / 1000u);
}

/*
 * Converts cell rate (cells/sec) to AAL5 payload bitrate in kbps:
 *   (cps * 48 * 8) / 1000 = (cps * 384) / 1000.
 */
WASM_EXPORT uint32_t atmarpc_cps_to_payload_kbps(uint32_t cps) {
    uint32_t q = cps / 1000u;
    uint32_t r = cps % 1000u;
    if (q > 0xFFFFFFFFu / 384u) {
        return 0xFFFFFFFFu;
    }
    return (q * 384u) + ((r * 384u) / 1000u);
}

/*
 * Converts line bitrate in kbps to cell rate (cells/sec), rounded up:
 *   ceil(kbps * 1000 / 424).
 */
WASM_EXPORT uint32_t atmarpc_kbps_to_cps(uint32_t kbps) {
    uint32_t q = kbps / 424u;
    uint32_t r = kbps % 424u;
    if (q > 0xFFFFFFFFu / 1000u) {
        return 0xFFFFFFFFu;
    }
    return (q * 1000u) + (((r * 1000u) + 423u) / 424u);
}

/*
 * Converts NT 5.1 ATMARP_FLOW_SPEC bandwidth (bytes/sec, aaqos.h)
 * to ATM cell rate (cells/sec) based on 48-byte cell payloads.
 */
WASM_EXPORT uint32_t atmarpc_bps_to_cps(uint32_t bytes_per_sec) {
    if (bytes_per_sec == 0u) {
        return 0u;
    }
    if (bytes_per_sec > 0xFFFFFFFFu - (ATM_CELL_PAYLOAD_BYTES - 1u)) {
        return 0xFFFFFFFFu;
    }
    return (bytes_per_sec + (ATM_CELL_PAYLOAD_BYTES - 1u)) / ATM_CELL_PAYLOAD_BYTES;
}
