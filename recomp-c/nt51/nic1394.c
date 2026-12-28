/*
 * NT 5.1 (Windows XP SP1) IP-over-1394 Driver (nic1394.sys / net/1394/nic/sys)
 * RFC 2734 encapsulation, fragmentation/reassembly headers, GASP 8-byte header,
 * ARP1394 packet encode/decode, max_rec/speed payload calculation, and EUI-64 to
 * fake Ethernet MAC derivation ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/1394/nic/sys/ccdefs.h:
 *       GASP_SPECIFIER_ID_HI (0), GASP_SPECIFIER_ID_LO (0x5E),
 *       HEADER_FRAGMENTED_MASK (0xC0000000), MAX_ALLOWED_FRAGMENTS (20),
 *       BROADCAST_CHANNEL (31), ISOCH_TAG (3),
 *       ASYNC_PAYLOAD_800_RATE_LOCAL (4096), ASYNC_PAYLOAD_1600_RATE_LOCAL (8192),
 *       ASYNC_PAYLOAD_3200_RATE_LOCAL (16384),
 *       MAX_REC_800_RATE_LOCAL (0x0B), MAX_REC_1600_RATE_LOCAL (0x0C),
 *       MAX_REC_3200_RATE_LOCAL (0x0D).
 *   - net/1394/nic/sys/priv.h:
 *       GASP_HEADER, NDIS1394_FRAGMENT_HEADER.
 *   - net/1394/nic/sys/send.c:
 *       nicMakeGaspHeader() (lines 1058-1120).
 *   - net/1394/nic/sys/mp.c:
 *       nicGetMaxRecFromBytes() (lines 5058-5087),
 *       nicGetMaxRecFromSpeed() (lines 5093-5122).
 *   - net/1394/nic/sys/cm.c:
 *       nicGetMaxPayLoadForSpeed() (lines 4543-4612).
 *   - net/1394/nic/sys/md5.c:
 *       MD5Init/MD5Update/MD5Final/MD5Transform,
 *       nicGetMacAddressFromEuid() (lines 373-408),
 *       nicGetFakeMacAddress() (lines 415-427).
 *   - net/1394/inc/nicarp.h:
 *       NDIS1394_FRAGMENT_LF (lf_Unfragmented=0, lf_FirstFragment=1,
 *       lf_LastFragment=2, lf_InteriorFragment=3),
 *       NDIS1394_UNFRAGMENTED_HEADER, ARP_802_ADDR_LENGTH (6).
 *   - net/1394/inc/rfc2734.h:
 *       IP1394_ARP_PKT, IP1394_HARDWARE_TYPE (0x0018),
 *       IP1394_PROTOCOL_TYPE (0x0800), IP1394_HW_ADDR_LEN (16),
 *       IP1394_ARP_REQUEST (1), IP1394_ARP_RESPONSE (2),
 *       IP1394_SSPD_S100..S3200 (0..5).
 *   - net/1394/arp/sys/arp.c:
 *       arpParseArpPkt() (lines 72-270), arpPrepareArpPkt() (lines 313-372).
 *   - public/ddk/inc/wdm/1394.h:
 *       ASYNC_PAYLOAD_100/200/400_RATE (512/1024/2048),
 *       ISOCH_PAYLOAD_100/200/400/800/1600_RATE (1024/2048/4096/8192/16384),
 *       MAX_REC_100/200/400_RATE (0x08/0x09/0x0A),
 *       SPEED_FLAGS_100..3200 (0x01..0x20).
 *
 * Note on rfc2734.h: line 95 documents size = 2^(max_rec+1), matching
 * 1394.h (max_rec 8 -> 512, 9 -> 1024, 10 -> 2048). Line 97 has a typo
 * macro (2 << ((_max_rec)+1)) which is 2x too large; this port uses the
 * real IEEE 1394 formula (1U << (max_rec + 1)).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- RFC 2734 encapsulation LF values (net/1394/inc/nicarp.h) ---- */

#define LF_UNFRAGMENTED      0U
#define LF_FIRST_FRAGMENT    1U
#define LF_LAST_FRAGMENT     2U
#define LF_INTERIOR_FRAGMENT 3U

/* ---- EtherTypes (net/1394/nic/sys/priv.h, arp/sys/arp.c) ---- */

#define NIC1394_ETHERTYPE_IP   0x0800U
#define NIC1394_ETHERTYPE_ARP  0x0806U
#define NIC1394_ETHERTYPE_IPV6 0x86DDU

/* ---- GASP constants (net/1394/nic/sys/ccdefs.h) ---- */

#define GASP_HEADER_SIZE     8U
#define GASP_SPECIFIER_ID_HI 0x0000U
#define GASP_SPECIFIER_ID_LO 0x5EU
#define BROADCAST_CHANNEL    31U
#define ISOCH_TAG            3U

/* ---- RFC 2734 ARP1394 constants (net/1394/inc/rfc2734.h) ---- */

#define IP1394_HARDWARE_TYPE    0x0018U
#define IP1394_PROTOCOL_TYPE    0x0800U
#define IP1394_HW_ADDR_LEN      16U
#define IP1394_IP_ADDR_LEN      4U
#define IP1394_ARP_REQUEST      1U
#define IP1394_ARP_RESPONSE     2U
#define IP1394_ARP_PAYLOAD_SIZE 32U
#define IP1394_ARP_PKT_SIZE     36U

/* ---- RFC 2734 speed codes (net/1394/inc/rfc2734.h) ---- */

#define IP1394_SSPD_S100  0U
#define IP1394_SSPD_S200  1U
#define IP1394_SSPD_S400  2U
#define IP1394_SSPD_S800  3U
#define IP1394_SSPD_S1600 4U
#define IP1394_SSPD_S3200 5U

/* ---- 1394.h bus constants (public/ddk/inc/wdm/1394.h, ccdefs.h) ---- */

#define ASYNC_PAYLOAD_100_RATE        512U
#define ASYNC_PAYLOAD_200_RATE        1024U
#define ASYNC_PAYLOAD_400_RATE        2048U
#define ASYNC_PAYLOAD_800_RATE_LOCAL  4096U
#define ASYNC_PAYLOAD_1600_RATE_LOCAL 8192U
#define ASYNC_PAYLOAD_3200_RATE_LOCAL 16384U

#define ISOCH_PAYLOAD_100_RATE  1024U
#define ISOCH_PAYLOAD_200_RATE  2048U
#define ISOCH_PAYLOAD_400_RATE  4096U
#define ISOCH_PAYLOAD_800_RATE  8192U
#define ISOCH_PAYLOAD_1600_RATE 16384U

#define MAX_REC_100_RATE        0x08U
#define MAX_REC_200_RATE        0x09U
#define MAX_REC_400_RATE        0x0AU
#define MAX_REC_800_RATE_LOCAL  0x0BU
#define MAX_REC_1600_RATE_LOCAL 0x0CU
#define MAX_REC_3200_RATE_LOCAL 0x0DU

#define SPEED_FLAGS_100  0x01U
#define SPEED_FLAGS_200  0x02U
#define SPEED_FLAGS_400  0x04U
#define SPEED_FLAGS_800  0x08U
#define SPEED_FLAGS_1600 0x10U
#define SPEED_FLAGS_3200 0x20U

#define HEADER_FRAGMENTED_MASK 0xC0000000U
#define MAX_ALLOWED_FRAGMENTS  20U
#define ARP_802_ADDR_LENGTH    6U

/* ---- Static scratch buffer for JS/WASM callers ---- */

#define SCRATCH_BUF_SIZE 256U
static uint8_t g_scratch[SCRATCH_BUF_SIZE];

WASM_EXPORT uint8_t *nic1394_get_scratch_buf(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t nic1394_get_scratch_size(void) {
    return SCRATCH_BUF_SIZE;
}

/* ---- Local freestanding helpers (no libc imports) ---- */

static void mem_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0U;
    }
}

static void mem_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static void put_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFU);
    p[1] = (uint8_t)(v & 0xFFU);
}

static void put_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFU);
    p[1] = (uint8_t)((v >> 16) & 0xFFU);
    p[2] = (uint8_t)((v >> 8) & 0xFFU);
    p[3] = (uint8_t)(v & 0xFFU);
}

static uint32_t get_be16(const uint8_t *p) {
    return (((uint32_t)p[0]) << 8) | ((uint32_t)p[1]);
}

static uint32_t get_be32(const uint8_t *p) {
    return (((uint32_t)p[0]) << 24) |
           (((uint32_t)p[1]) << 16) |
           (((uint32_t)p[2]) << 8) |
           ((uint32_t)p[3]);
}

/* ---- RFC 2734 encapsulation & fragmentation headers (priv.h, nicarp.h) ---- */

/*
 * Encode a 4-byte unfragmented encapsulation header in big-endian wire order.
 * Layout: lf (2b = 0) | rsv (14b = 0) | ether_type (16b).
 */
WASM_EXPORT uint32_t nic1394_encode_unfrag_header(
    uint8_t *out,
    uint32_t ether_type
) {
    uint32_t q0;
    if (out == 0) {
        return 0U;
    }
    q0 = (LF_UNFRAGMENTED << 30) | (ether_type & 0xFFFFU);
    put_be32(out, q0);
    return 4U;
}

/*
 * Decode a 4-byte unfragmented encapsulation header.
 * Returns 1 if valid unfragmented header (len >= 4 and lf == 0), else 0.
 */
WASM_EXPORT uint32_t nic1394_decode_unfrag_header(
    const uint8_t *in,
    uint32_t len,
    uint32_t *out_lf,
    uint32_t *out_ether_type
) {
    uint32_t q0;
    uint32_t lf;
    if (in == 0 || len < 4U) {
        return 0U;
    }
    q0 = get_be32(in);
    lf = (q0 >> 30) & 0x3U;
    if (out_lf != 0) {
        *out_lf = lf;
    }
    if (out_ether_type != 0) {
        *out_ether_type = q0 & 0xFFFFU;
    }
    return (lf == LF_UNFRAGMENTED) ? 1U : 0U;
}

/*
 * Encode an 8-byte first-fragment encapsulation header (NDIS1394_FRAGMENT_HEADER).
 * Q0: lf (2b = 1) | rsv_1 (2b = 0) | datagram_size (12b) | ether_type (16b)
 * Q1: dgl (16b) | rsv (16b = 0)
 */
WASM_EXPORT uint32_t nic1394_encode_frag_first_header(
    uint8_t *out,
    uint32_t datagram_size,
    uint32_t ether_type,
    uint32_t dgl
) {
    uint32_t q0;
    uint32_t q1;
    if (out == 0) {
        return 0U;
    }
    q0 = (LF_FIRST_FRAGMENT << 30) |
         ((datagram_size & 0x0FFFU) << 16) |
         (ether_type & 0xFFFFU);
    q1 = (dgl & 0xFFFFU) << 16;
    put_be32(out, q0);
    put_be32(out + 4U, q1);
    return 8U;
}

/*
 * Encode an 8-byte subsequent-fragment encapsulation header (last or interior).
 * lf must be LF_LAST_FRAGMENT (2) or LF_INTERIOR_FRAGMENT (3).
 * Q0: lf (2b) | rsv_1 (2b = 0) | datagram_size (12b) | rsv_0 (4b = 0) | fragment_offset (12b)
 * Q1: dgl (16b) | rsv (16b = 0)
 */
WASM_EXPORT uint32_t nic1394_encode_frag_next_header(
    uint8_t *out,
    uint8_t lf,
    uint32_t datagram_size,
    uint32_t frag_offset,
    uint32_t dgl
) {
    uint32_t q0;
    uint32_t q1;
    if (out == 0) {
        return 0U;
    }
    if (lf != LF_LAST_FRAGMENT && lf != LF_INTERIOR_FRAGMENT) {
        return 0U;
    }
    q0 = (((uint32_t)lf) << 30) |
         ((datagram_size & 0x0FFFU) << 16) |
         (frag_offset & 0x0FFFU);
    q1 = (dgl & 0xFFFFU) << 16;
    put_be32(out, q0);
    put_be32(out + 4U, q1);
    return 8U;
}

/*
 * Return the 2-bit LF field from an RFC 2734 encapsulation header,
 * or 0xFFFFFFFF if len < 4.
 */
WASM_EXPORT uint32_t nic1394_get_encap_lf(const uint8_t *in, uint32_t len) {
    if (in == 0 || len < 4U) {
        return 0xFFFFFFFFU;
    }
    return (get_be32(in) >> 30) & 0x3U;
}

/*
 * Decode any RFC 2734 encapsulation header (unfragmented or fragmented).
 * Returns header length in bytes (4 for unfragmented, 8 for fragmented), or 0 on error.
 * For lf == 0: out_datagram_size = 0, out_etype_or_offset = ether_type, out_dgl = 0.
 * For lf == 1: out_datagram_size = datagram_size, out_etype_or_offset = ether_type, out_dgl = dgl.
 * For lf == 2/3: out_datagram_size = datagram_size, out_etype_or_offset = fragment_offset, out_dgl = dgl.
 */
WASM_EXPORT uint32_t nic1394_decode_encap_header(
    const uint8_t *in,
    uint32_t len,
    uint32_t *out_lf,
    uint32_t *out_datagram_size,
    uint32_t *out_etype_or_offset,
    uint32_t *out_dgl
) {
    uint32_t q0;
    uint32_t q1;
    uint32_t lf;
    if (in == 0 || len < 4U) {
        return 0U;
    }
    q0 = get_be32(in);
    lf = (q0 >> 30) & 0x3U;

    if (lf == LF_UNFRAGMENTED) {
        if (out_lf != 0) *out_lf = lf;
        if (out_datagram_size != 0) *out_datagram_size = 0U;
        if (out_etype_or_offset != 0) *out_etype_or_offset = q0 & 0xFFFFU;
        if (out_dgl != 0) *out_dgl = 0U;
        return 4U;
    }

    if (len < 8U) {
        return 0U;
    }
    q1 = get_be32(in + 4U);

    if (out_lf != 0) *out_lf = lf;
    if (out_datagram_size != 0) *out_datagram_size = (q0 >> 16) & 0x0FFFU;
    if (lf == LF_FIRST_FRAGMENT) {
        if (out_etype_or_offset != 0) *out_etype_or_offset = q0 & 0xFFFFU;
    } else {
        if (out_etype_or_offset != 0) *out_etype_or_offset = q0 & 0x0FFFU;
    }
    if (out_dgl != 0) *out_dgl = (q1 >> 16) & 0xFFFFU;
    return 8U;
}

/*
 * Calculate number of 1394 packets needed for a datagram of datagram_size
 * bytes given max_payload bytes per async packet (including encap header).
 * Returns 0 if max_payload <= 8 or datagram_size == 0.
 */
WASM_EXPORT uint32_t nic1394_calc_fragment_count(
    uint32_t datagram_size,
    uint32_t max_payload
) {
    uint32_t frag_data;
    if (datagram_size == 0U || max_payload <= 8U) {
        return 0U;
    }
    if (datagram_size + 4U <= max_payload) {
        return 1U;
    }
    frag_data = max_payload - 8U;
    return (datagram_size + frag_data - 1U) / frag_data;
}

/* ---- GASP 8-byte header encode/decode (ccdefs.h, priv.h, send.c) ---- */

/*
 * Encode an 8-byte IEEE 1394 GASP header in big-endian wire order.
 * Q0: source_ID (16b) | specifier_ID_hi (16b)
 * Q1: specifier_ID_lo (8b) | version (24b)
 */
WASM_EXPORT uint32_t nic1394_encode_gasp_header(
    uint8_t *out,
    uint32_t source_id,
    uint32_t spec_id_hi,
    uint32_t spec_id_lo,
    uint32_t version
) {
    uint32_t q0;
    uint32_t q1;
    if (out == 0) {
        return 0U;
    }
    q0 = ((source_id & 0xFFFFU) << 16) | (spec_id_hi & 0xFFFFU);
    q1 = ((spec_id_lo & 0xFFU) << 24) | (version & 0x00FFFFFFU);
    put_be32(out, q0);
    put_be32(out + 4U, q1);
    return GASP_HEADER_SIZE;
}

/*
 * Encode an IP-over-1394 GASP header using ccdefs.h specifier ID 0x00005E.
 */
WASM_EXPORT uint32_t nic1394_encode_ip1394_gasp_header(
    uint8_t *out,
    uint32_t source_id,
    uint32_t version
) {
    return nic1394_encode_gasp_header(
        out,
        source_id,
        GASP_SPECIFIER_ID_HI,
        GASP_SPECIFIER_ID_LO,
        version
    );
}

/*
 * Decode an 8-byte GASP header. Returns 1 on success, 0 if in == 0 or len < 8.
 */
WASM_EXPORT uint32_t nic1394_decode_gasp_header(
    const uint8_t *in,
    uint32_t len,
    uint32_t *out_source_id,
    uint32_t *out_spec_id_hi,
    uint32_t *out_spec_id_lo,
    uint32_t *out_version
) {
    uint32_t q0;
    uint32_t q1;
    if (in == 0 || len < GASP_HEADER_SIZE) {
        return 0U;
    }
    q0 = get_be32(in);
    q1 = get_be32(in + 4U);
    if (out_source_id != 0) *out_source_id = (q0 >> 16) & 0xFFFFU;
    if (out_spec_id_hi != 0) *out_spec_id_hi = q0 & 0xFFFFU;
    if (out_spec_id_lo != 0) *out_spec_id_lo = (q1 >> 24) & 0xFFU;
    if (out_version != 0) *out_version = q1 & 0x00FFFFFFU;
    return 1U;
}

/*
 * Validate that an 8-byte GASP header carries the IP/1394 specifier ID (0x00005E).
 */
WASM_EXPORT uint32_t nic1394_validate_gasp_header(
    const uint8_t *in,
    uint32_t len
) {
    uint32_t q0;
    uint32_t q1;
    if (in == 0 || len < GASP_HEADER_SIZE) {
        return 0U;
    }
    q0 = get_be32(in);
    q1 = get_be32(in + 4U);
    return ((q0 & 0xFFFFU) == GASP_SPECIFIER_ID_HI &&
            ((q1 >> 24) & 0xFFU) == GASP_SPECIFIER_ID_LO)
        ? 1U
        : 0U;
}

/* ---- max_rec & speed payload helpers (mp.c, cm.c, rfc2734.h) ---- */

WASM_EXPORT uint32_t nic1394_is_valid_max_rec(uint8_t max_rec) {
    return (max_rec > 0U && max_rec < 0x0EU) ? 1U : 0U;
}

WASM_EXPORT uint32_t nic1394_is_valid_sspd(uint8_t sspd) {
    return (sspd <= IP1394_SSPD_S3200) ? 1U : 0U;
}

/*
 * Convert IEEE 1394 max_rec (1..13) to max packet size in bytes: 2^(max_rec + 1).
 * Returns 0 for out-of-range max_rec.
 */
WASM_EXPORT uint32_t nic1394_max_rec_to_bytes(uint8_t max_rec) {
    if (!nic1394_is_valid_max_rec(max_rec)) {
        return 0U;
    }
    return 1U << ((uint32_t)max_rec + 1U);
}

/*
 * Port of nicGetMaxRecFromBytes() from net/1394/nic/sys/mp.c (lines 5058-5087).
 */
WASM_EXPORT uint32_t nic1394_get_max_rec_from_bytes(uint32_t byte_size) {
    if (byte_size == ASYNC_PAYLOAD_100_RATE) return MAX_REC_100_RATE;
    if (byte_size == ASYNC_PAYLOAD_200_RATE) return MAX_REC_200_RATE;
    if (byte_size == ASYNC_PAYLOAD_400_RATE) return MAX_REC_400_RATE;
    if (byte_size == ASYNC_PAYLOAD_800_RATE_LOCAL) return MAX_REC_800_RATE_LOCAL;
    if (byte_size == ASYNC_PAYLOAD_1600_RATE_LOCAL) return MAX_REC_1600_RATE_LOCAL;
    if (byte_size == ASYNC_PAYLOAD_3200_RATE_LOCAL) return MAX_REC_3200_RATE_LOCAL;
    return MAX_REC_400_RATE;
}

/*
 * Port of nicGetMaxRecFromSpeed() from net/1394/nic/sys/mp.c (lines 5093-5122).
 */
WASM_EXPORT uint32_t nic1394_get_max_rec_from_speed(uint32_t scode) {
    if (scode == SPEED_FLAGS_100) return MAX_REC_100_RATE;
    if (scode == SPEED_FLAGS_200) return MAX_REC_200_RATE;
    if (scode == SPEED_FLAGS_400) return MAX_REC_400_RATE;
    if (scode == SPEED_FLAGS_800) return MAX_REC_800_RATE_LOCAL;
    if (scode == SPEED_FLAGS_1600) return MAX_REC_1600_RATE_LOCAL;
    if (scode == SPEED_FLAGS_3200) return MAX_REC_3200_RATE_LOCAL;
    return MAX_REC_400_RATE;
}

/*
 * Port of nicGetMaxPayLoadForSpeed() from net/1394/nic/sys/cm.c (lines 4543-4612).
 * Maps SPEED_FLAGS_* to ISOCH_PAYLOAD_*_RATE, capped at mtu.
 */
WASM_EXPORT uint32_t nic1394_get_max_payload_for_speed(
    uint32_t speed,
    uint32_t mtu
) {
    uint32_t max_isoch_payload;
    switch (speed) {
        case SPEED_FLAGS_100:
            max_isoch_payload = ISOCH_PAYLOAD_100_RATE;
            break;
        case SPEED_FLAGS_200:
            max_isoch_payload = ISOCH_PAYLOAD_200_RATE;
            break;
        case SPEED_FLAGS_400:
            max_isoch_payload = ISOCH_PAYLOAD_400_RATE;
            break;
        case SPEED_FLAGS_800:
            max_isoch_payload = ISOCH_PAYLOAD_800_RATE;
            break;
        case SPEED_FLAGS_1600:
            max_isoch_payload = ISOCH_PAYLOAD_1600_RATE;
            break;
        default:
            max_isoch_payload = ISOCH_PAYLOAD_1600_RATE;
            break;
    }
    if (max_isoch_payload > mtu) {
        max_isoch_payload = mtu;
    }
    return max_isoch_payload;
}

/*
 * Calculate max async payload in bytes from RFC 2734 max_rec and sspd
 * (S100=0 -> 512, S200=1 -> 1024, S400=2 -> 2048, S800=3 -> 4096,
 * S1600=4 -> 8192, S3200=5 -> 16384). Returns 0 for invalid inputs.
 */
WASM_EXPORT uint32_t nic1394_calc_max_payload(uint8_t max_rec, uint8_t sspd) {
    uint32_t rec_bytes;
    uint32_t spd_bytes;
    rec_bytes = nic1394_max_rec_to_bytes(max_rec);
    if (rec_bytes == 0U || !nic1394_is_valid_sspd(sspd)) {
        return 0U;
    }
    switch (sspd) {
        case IP1394_SSPD_S100:
            spd_bytes = ASYNC_PAYLOAD_100_RATE;
            break;
        case IP1394_SSPD_S200:
            spd_bytes = ASYNC_PAYLOAD_200_RATE;
            break;
        case IP1394_SSPD_S400:
            spd_bytes = ASYNC_PAYLOAD_400_RATE;
            break;
        case IP1394_SSPD_S800:
            spd_bytes = ASYNC_PAYLOAD_800_RATE_LOCAL;
            break;
        case IP1394_SSPD_S1600:
            spd_bytes = ASYNC_PAYLOAD_1600_RATE_LOCAL;
            break;
        case IP1394_SSPD_S3200:
            spd_bytes = ASYNC_PAYLOAD_3200_RATE_LOCAL;
            break;
        default:
            return 0U;
    }
    return (rec_bytes < spd_bytes) ? rec_bytes : spd_bytes;
}

/* ---- RFC 2734 ARP1394 packet encode/decode (rfc2734.h, arp.c) ---- */

/*
 * Encode the 32-byte RFC 2734 ARP1394 payload (without the 4B encap header).
 * Wire layout (big-endian):
 *   0..1   hardware_type          (0x0018)
 *   2..3   protocol_type          (0x0800)
 *   4      hw_addr_len            (16)
 *   5      IP_addr_len            (4)
 *   6..7   opcode                 (1 = request, 2 = response)
 *   8..15  sender_unique_ID       (8 bytes: uid_hi, uid_lo)
 *   16     sender_maxrec
 *   17     sspd
 *   18..19 sender_unicast_FIFO_hi (16b)
 *   20..23 sender_unicast_FIFO_lo (32b)
 *   24..27 sender_IP_address      (32b)
 *   28..31 target_IP_address      (32b)
 */
WASM_EXPORT uint32_t nic1394_encode_arp_payload(
    uint8_t *out,
    uint32_t opcode,
    uint32_t uid_hi,
    uint32_t uid_lo,
    uint8_t max_rec,
    uint8_t sspd,
    uint32_t fifo_hi,
    uint32_t fifo_lo,
    uint32_t sender_ip,
    uint32_t target_ip
) {
    if (out == 0) {
        return 0U;
    }
    if (opcode != IP1394_ARP_REQUEST && opcode != IP1394_ARP_RESPONSE) {
        return 0U;
    }
    put_be16(out + 0U, IP1394_HARDWARE_TYPE);
    put_be16(out + 2U, IP1394_PROTOCOL_TYPE);
    out[4] = (uint8_t)IP1394_HW_ADDR_LEN;
    out[5] = (uint8_t)IP1394_IP_ADDR_LEN;
    put_be16(out + 6U, opcode);
    put_be32(out + 8U, uid_hi);
    put_be32(out + 12U, uid_lo);
    out[16] = max_rec;
    out[17] = sspd;
    put_be16(out + 18U, fifo_hi);
    put_be32(out + 20U, fifo_lo);
    put_be32(out + 24U, sender_ip);
    put_be32(out + 28U, target_ip);
    return IP1394_ARP_PAYLOAD_SIZE;
}

/*
 * Encode a full 36-byte IP1394_ARP_PKT (4B unfragmented encap header + 32B ARP payload).
 * Matches arpPrepareArpPkt() in net/1394/arp/sys/arp.c.
 */
WASM_EXPORT uint32_t nic1394_encode_arp_packet(
    uint8_t *out,
    uint32_t opcode,
    uint32_t uid_hi,
    uint32_t uid_lo,
    uint8_t max_rec,
    uint8_t sspd,
    uint32_t fifo_hi,
    uint32_t fifo_lo,
    uint32_t sender_ip,
    uint32_t target_ip
) {
    if (out == 0) {
        return 0U;
    }
    if (nic1394_encode_arp_payload(
            out + 4U, opcode, uid_hi, uid_lo, max_rec, sspd,
            fifo_hi, fifo_lo, sender_ip, target_ip) == 0U) {
        return 0U;
    }
    nic1394_encode_unfrag_header(out, NIC1394_ETHERTYPE_ARP);
    return IP1394_ARP_PKT_SIZE;
}

/*
 * Decode and validate a 32-byte RFC 2734 ARP1394 payload.
 * Writes 9 uint32_t values to out_fields:
 *   [0] opcode
 *   [1] uid_hi
 *   [2] uid_lo
 *   [3] max_rec
 *   [4] sspd
 *   [5] fifo_hi
 *   [6] fifo_lo
 *   [7] sender_ip
 *   [8] target_ip
 * Returns 1 on success, 0 on validation failure.
 */
WASM_EXPORT uint32_t nic1394_decode_arp_payload(
    const uint8_t *in,
    uint32_t len,
    uint32_t *out_fields
) {
    uint32_t opcode;
    uint8_t max_rec;
    uint8_t sspd;
    if (in == 0 || out_fields == 0 || len < IP1394_ARP_PAYLOAD_SIZE) {
        return 0U;
    }
    if (get_be16(in + 0U) != IP1394_HARDWARE_TYPE) return 0U;
    if (get_be16(in + 2U) != IP1394_PROTOCOL_TYPE) return 0U;
    if (in[4] != IP1394_HW_ADDR_LEN) return 0U;
    if (in[5] != IP1394_IP_ADDR_LEN) return 0U;
    opcode = get_be16(in + 6U);
    if (opcode != IP1394_ARP_REQUEST && opcode != IP1394_ARP_RESPONSE) return 0U;
    max_rec = in[16];
    sspd = in[17];
    if (!nic1394_is_valid_max_rec(max_rec)) return 0U;
    if (!nic1394_is_valid_sspd(sspd)) return 0U;

    out_fields[0] = opcode;
    out_fields[1] = get_be32(in + 8U);
    out_fields[2] = get_be32(in + 12U);
    out_fields[3] = (uint32_t)max_rec;
    out_fields[4] = (uint32_t)sspd;
    out_fields[5] = get_be16(in + 18U);
    out_fields[6] = get_be32(in + 20U);
    out_fields[7] = get_be32(in + 24U);
    out_fields[8] = get_be32(in + 28U);
    return 1U;
}

/*
 * Decode and validate a full 36-byte IP1394_ARP_PKT (encap header + ARP payload).
 * Matches arpParseArpPkt() in net/1394/arp/sys/arp.c.
 */
WASM_EXPORT uint32_t nic1394_decode_arp_packet(
    const uint8_t *in,
    uint32_t len,
    uint32_t *out_fields
) {
    uint32_t lf;
    uint32_t etype;
    if (in == 0 || out_fields == 0 || len < IP1394_ARP_PKT_SIZE) {
        return 0U;
    }
    if (!nic1394_decode_unfrag_header(in, len, &lf, &etype)) {
        return 0U;
    }
    if (etype != NIC1394_ETHERTYPE_ARP) {
        return 0U;
    }
    return nic1394_decode_arp_payload(in + 4U, len - 4U, out_fields);
}

/* ---- MD5 & EUI-64 -> fake Ethernet MAC (net/1394/nic/sys/md5.c) ---- */

#define MD5_S11 7U
#define MD5_S12 12U
#define MD5_S13 17U
#define MD5_S14 22U
#define MD5_S21 5U
#define MD5_S22 9U
#define MD5_S23 14U
#define MD5_S24 20U
#define MD5_S31 4U
#define MD5_S32 11U
#define MD5_S33 16U
#define MD5_S34 23U
#define MD5_S41 6U
#define MD5_S42 10U
#define MD5_S43 15U
#define MD5_S44 21U

#define MD5_F(x, y, z) (((x) & (y)) | ((~(x)) & (z)))
#define MD5_G(x, y, z) (((x) & (z)) | ((y) & (~(z))))
#define MD5_H(x, y, z) ((x) ^ (y) ^ (z))
#define MD5_I(x, y, z) ((y) ^ ((x) | (~(z))))

#define MD5_ROTL(x, n) (((x) << (n)) | ((x) >> (32U - (n))))

#define MD5_FF(a, b, c, d, x, s, ac) { \
    (a) += MD5_F((b), (c), (d)) + (x) + (uint32_t)(ac); \
    (a) = MD5_ROTL((a), (s)); \
    (a) += (b); \
}
#define MD5_GG(a, b, c, d, x, s, ac) { \
    (a) += MD5_G((b), (c), (d)) + (x) + (uint32_t)(ac); \
    (a) = MD5_ROTL((a), (s)); \
    (a) += (b); \
}
#define MD5_HH(a, b, c, d, x, s, ac) { \
    (a) += MD5_H((b), (c), (d)) + (x) + (uint32_t)(ac); \
    (a) = MD5_ROTL((a), (s)); \
    (a) += (b); \
}
#define MD5_II(a, b, c, d, x, s, ac) { \
    (a) += MD5_I((b), (c), (d)) + (x) + (uint32_t)(ac); \
    (a) = MD5_ROTL((a), (s)); \
    (a) += (b); \
}

typedef struct {
    uint32_t state[4];
    uint32_t count[2];
    uint8_t buffer[64];
} md5_ctx_t;

static md5_ctx_t g_md5_ctx;
static uint32_t g_md5_x[16];
static uint8_t g_md5_bits[8];
static uint8_t g_md5_digest[6];

static const uint8_t g_md5_padding[64] = {
    0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0,    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0,    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0,    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
};

static void md5_encode(uint8_t *out, const uint32_t *in, uint32_t len) {
    uint32_t i;
    uint32_t j;
    for (i = 0U, j = 0U; j < len; i++, j += 4U) {
        out[j] = (uint8_t)(in[i] & 0xFFU);
        if (j + 1U < len) out[j + 1U] = (uint8_t)((in[i] >> 8) & 0xFFU);
        if (j + 2U < len) out[j + 2U] = (uint8_t)((in[i] >> 16) & 0xFFU);
        if (j + 3U < len) out[j + 3U] = (uint8_t)((in[i] >> 24) & 0xFFU);
    }
}

static void md5_decode(uint32_t *out, const uint8_t *in, uint32_t len) {
    uint32_t i;
    uint32_t j;
    for (i = 0U, j = 0U; j < len; i++, j += 4U) {
        out[i] = ((uint32_t)in[j]) |
                 (((uint32_t)in[j + 1U]) << 8) |
                 (((uint32_t)in[j + 2U]) << 16) |
                 (((uint32_t)in[j + 3U]) << 24);
    }
}

static void md5_transform(uint32_t state[4], const uint8_t block[64]) {
    uint32_t a = state[0];
    uint32_t b = state[1];
    uint32_t c = state[2];
    uint32_t d = state[3];

    md5_decode(g_md5_x, block, 64U);

    MD5_FF(a, b, c, d, g_md5_x[0],  MD5_S11, 0xd76aa478U);
    MD5_FF(d, a, b, c, g_md5_x[1],  MD5_S12, 0xe8c7b756U);
    MD5_FF(c, d, a, b, g_md5_x[2],  MD5_S13, 0x242070dbU);
    MD5_FF(b, c, d, a, g_md5_x[3],  MD5_S14, 0xc1bdceeeU);
    MD5_FF(a, b, c, d, g_md5_x[4],  MD5_S11, 0xf57c0fafU);
    MD5_FF(d, a, b, c, g_md5_x[5],  MD5_S12, 0x4787c62aU);
    MD5_FF(c, d, a, b, g_md5_x[6],  MD5_S13, 0xa8304613U);
    MD5_FF(b, c, d, a, g_md5_x[7],  MD5_S14, 0xfd469501U);
    MD5_FF(a, b, c, d, g_md5_x[8],  MD5_S11, 0x698098d8U);
    MD5_FF(d, a, b, c, g_md5_x[9],  MD5_S12, 0x8b44f7afU);
    MD5_FF(c, d, a, b, g_md5_x[10], MD5_S13, 0xffff5bb1U);
    MD5_FF(b, c, d, a, g_md5_x[11], MD5_S14, 0x895cd7beU);
    MD5_FF(a, b, c, d, g_md5_x[12], MD5_S11, 0x6b901122U);
    MD5_FF(d, a, b, c, g_md5_x[13], MD5_S12, 0xfd987193U);
    MD5_FF(c, d, a, b, g_md5_x[14], MD5_S13, 0xa679438eU);
    MD5_FF(b, c, d, a, g_md5_x[15], MD5_S14, 0x49b40821U);

    MD5_GG(a, b, c, d, g_md5_x[1],  MD5_S21, 0xf61e2562U);
    MD5_GG(d, a, b, c, g_md5_x[6],  MD5_S22, 0xc040b340U);
    MD5_GG(c, d, a, b, g_md5_x[11], MD5_S23, 0x265e5a51U);
    MD5_GG(b, c, d, a, g_md5_x[0],  MD5_S24, 0xe9b6c7aaU);
    MD5_GG(a, b, c, d, g_md5_x[5],  MD5_S21, 0xd62f105dU);
    MD5_GG(d, a, b, c, g_md5_x[10], MD5_S22, 0x02441453U);
    MD5_GG(c, d, a, b, g_md5_x[15], MD5_S23, 0xd8a1e681U);
    MD5_GG(b, c, d, a, g_md5_x[4],  MD5_S24, 0xe7d3fbc8U);
    MD5_GG(a, b, c, d, g_md5_x[9],  MD5_S21, 0x21e1cde6U);
    MD5_GG(d, a, b, c, g_md5_x[14], MD5_S22, 0xc33707d6U);
    MD5_GG(c, d, a, b, g_md5_x[3],  MD5_S23, 0xf4d50d87U);
    MD5_GG(b, c, d, a, g_md5_x[8],  MD5_S24, 0x455a14edU);
    MD5_GG(a, b, c, d, g_md5_x[13], MD5_S21, 0xa9e3e905U);
    MD5_GG(d, a, b, c, g_md5_x[2],  MD5_S22, 0xfcefa3f8U);
    MD5_GG(c, d, a, b, g_md5_x[7],  MD5_S23, 0x676f02d9U);
    MD5_GG(b, c, d, a, g_md5_x[12], MD5_S24, 0x8d2a4c8aU);

    MD5_HH(a, b, c, d, g_md5_x[5],  MD5_S31, 0xfffa3942U);
    MD5_HH(d, a, b, c, g_md5_x[8],  MD5_S32, 0x8771f681U);
    MD5_HH(c, d, a, b, g_md5_x[11], MD5_S33, 0x6d9d6122U);
    MD5_HH(b, c, d, a, g_md5_x[14], MD5_S34, 0xfde5380cU);
    MD5_HH(a, b, c, d, g_md5_x[1],  MD5_S31, 0xa4beea44U);
    MD5_HH(d, a, b, c, g_md5_x[4],  MD5_S32, 0x4bdecfa9U);
    MD5_HH(c, d, a, b, g_md5_x[7],  MD5_S33, 0xf6bb4b60U);
    MD5_HH(b, c, d, a, g_md5_x[10], MD5_S34, 0xbebfbc70U);
    MD5_HH(a, b, c, d, g_md5_x[13], MD5_S31, 0x289b7ec6U);
    MD5_HH(d, a, b, c, g_md5_x[0],  MD5_S32, 0xeaa127faU);
    MD5_HH(c, d, a, b, g_md5_x[3],  MD5_S33, 0xd4ef3085U);
    MD5_HH(b, c, d, a, g_md5_x[6],  MD5_S34, 0x04881d05U);
    MD5_HH(a, b, c, d, g_md5_x[9],  MD5_S31, 0xd9d4d039U);
    MD5_HH(d, a, b, c, g_md5_x[12], MD5_S32, 0xe6db99e5U);
    MD5_HH(c, d, a, b, g_md5_x[15], MD5_S33, 0x1fa27cf8U);
    MD5_HH(b, c, d, a, g_md5_x[2],  MD5_S34, 0xc4ac5665U);

    MD5_II(a, b, c, d, g_md5_x[0],  MD5_S41, 0xf4292244U);
    MD5_II(d, a, b, c, g_md5_x[7],  MD5_S42, 0x432aff97U);
    MD5_II(c, d, a, b, g_md5_x[14], MD5_S43, 0xab9423a7U);
    MD5_II(b, c, d, a, g_md5_x[5],  MD5_S44, 0xfc93a039U);
    MD5_II(a, b, c, d, g_md5_x[12], MD5_S41, 0x655b59c3U);
    MD5_II(d, a, b, c, g_md5_x[3],  MD5_S42, 0x8f0ccc92U);
    MD5_II(c, d, a, b, g_md5_x[10], MD5_S43, 0xffeff47dU);
    MD5_II(b, c, d, a, g_md5_x[1],  MD5_S44, 0x85845dd1U);
    MD5_II(a, b, c, d, g_md5_x[8],  MD5_S41, 0x6fa87e4fU);
    MD5_II(d, a, b, c, g_md5_x[15], MD5_S42, 0xfe2ce6e0U);
    MD5_II(c, d, a, b, g_md5_x[6],  MD5_S43, 0xa3014314U);
    MD5_II(b, c, d, a, g_md5_x[13], MD5_S44, 0x4e0811a1U);
    MD5_II(a, b, c, d, g_md5_x[4],  MD5_S41, 0xf7537e82U);
    MD5_II(d, a, b, c, g_md5_x[11], MD5_S42, 0xbd3af235U);
    MD5_II(c, d, a, b, g_md5_x[2],  MD5_S43, 0x2ad7d2bbU);
    MD5_II(b, c, d, a, g_md5_x[9],  MD5_S44, 0xeb86d391U);

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;

    mem_zero((uint8_t *)g_md5_x, 64U);
}

static void md5_init(md5_ctx_t *ctx) {
    ctx->count[0] = 0U;
    ctx->count[1] = 0U;
    ctx->state[0] = 0x67452301U;
    ctx->state[1] = 0xefcdab89U;
    ctx->state[2] = 0x98badcfeU;
    ctx->state[3] = 0x10325476U;
}

static void md5_update(md5_ctx_t *ctx, const uint8_t *input, uint32_t input_len) {
    uint32_t i;
    uint32_t index;
    uint32_t part_len;

    index = (ctx->count[0] >> 3) & 0x3FU;
    ctx->count[0] += input_len << 3;
    if (ctx->count[0] < (input_len << 3)) {
        ctx->count[1]++;
    }
    ctx->count[1] += input_len >> 29;

    part_len = 64U - index;
    if (input_len >= part_len) {
        mem_copy(&ctx->buffer[index], input, part_len);
        md5_transform(ctx->state, ctx->buffer);
        for (i = part_len; i + 63U < input_len; i += 64U) {
            md5_transform(ctx->state, &input[i]);
        }
        index = 0U;
    } else {
        i = 0U;
    }
    mem_copy(&ctx->buffer[index], &input[i], input_len - i);
}

static void md5_final6(uint8_t digest[6], md5_ctx_t *ctx) {
    uint32_t index;
    uint32_t pad_len;

    md5_encode(g_md5_bits, ctx->count, 8U);
    index = (ctx->count[0] >> 3) & 0x3FU;
    pad_len = (index < 56U) ? (56U - index) : (120U - index);
    md5_update(ctx, g_md5_padding, pad_len);
    md5_update(ctx, g_md5_bits, 8U);
    md5_encode(digest, ctx->state, 6U);
    mem_zero((uint8_t *)ctx, (uint32_t)sizeof(*ctx));
}

/*
 * Exact port of nicGetMacAddressFromEuid() / nicGetFakeMacAddress()
 * from net/1394/nic/sys/md5.c (lines 373-427).
 * Derives a 6-byte fake Ethernet MAC address from an 8-byte IEEE 1394 EUI-64.
 */
WASM_EXPORT uint32_t nic1394_get_mac_from_euid(
    const uint8_t *euid8,
    uint8_t *out_mac6
) {
    if (euid8 == 0 || out_mac6 == 0) {
        return 0U;
    }
    md5_init(&g_md5_ctx);
    md5_update(&g_md5_ctx, euid8, 8U);
    md5_final6(g_md5_digest, &g_md5_ctx);

    mem_copy(out_mac6, g_md5_digest, ARP_802_ADDR_LENGTH);
    out_mac6[0] |= 0x02U;
    out_mac6[0] &= 0xF2U;
    out_mac6[1] ^= 0x2FU;
    out_mac6[2] ^= 0x61U;
    out_mac6[3] ^= 0x7CU;
    out_mac6[4] ^= 0x91U;
    out_mac6[5] ^= 0x30U;
    return 1U;
}

/*
 * Convenience wrapper taking a 64-bit EUI-64 as two 32-bit little-endian words
 * (matching x86 NT 5.1 UINT64 memory layout passed to nicGetFakeMacAddress).
 */
WASM_EXPORT uint32_t nic1394_get_fake_mac_from_u32(
    uint32_t euid_lo,
    uint32_t euid_hi,
    uint8_t *out_mac6
) {
    uint8_t euid[8];
    if (out_mac6 == 0) {
        return 0U;
    }
    euid[0] = (uint8_t)(euid_lo & 0xFFU);
    euid[1] = (uint8_t)((euid_lo >> 8) & 0xFFU);
    euid[2] = (uint8_t)((euid_lo >> 16) & 0xFFU);
    euid[3] = (uint8_t)((euid_lo >> 24) & 0xFFU);
    euid[4] = (uint8_t)(euid_hi & 0xFFU);
    euid[5] = (uint8_t)((euid_hi >> 8) & 0xFFU);
    euid[6] = (uint8_t)((euid_hi >> 16) & 0xFFU);
    euid[7] = (uint8_t)((euid_hi >> 24) & 0xFFU);
    return nic1394_get_mac_from_euid(euid, out_mac6);
}
