/*
 * nt51-dvmrp.c - Windows XP SP1 DVMRP Multicast Routing Protocol (dvmrp.dll)
 * Freestanding C->WASM port of core RFC 1075 / IGMP-type-0x13 packet codec,
 * probe/report parser, prune/graft codec, RPF validation, and route table.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ip/dvmrp/):
 *   defines.h - ALL_DVMRP_ROUTERS_MCAST_GROUP (0x040000E0 LE), INET_CMP
 *   dvmrp.h   - DVMRP_PROBE..DVMRP_GRAFT_ACK, DVMRP_ROUTE_*_INTERVAL,
 *               DVMRP_PROBE_INTERVAL, PEER_TIMEOUT_INTERVAL,
 *               MIN_TRIGGERED_UPDATE_INTERVAL, DVMRP_IF_ENABLED_IN_CONFIG,
 *               DVMRP_FILTER_*
 *   packet.h  - DVMRP_HEADER (8 bytes), MIN_PACKET_SIZE, IPVERSION,
 *               PACKET_BUFFER_SIZE (4000)
 *   packet.c  - ProcessAsyncReceivePacket (Protocol==0x02, Vertype==0x13,
 *               Code switch), ProcessDvmrpProbe/Report/Prune/Graft/GraftAck
 *   peer.h    - PEER_ENTRY fields (IpAddr, Status, MajorVersion, MinorVersion,
 *               GenerationId)
 *   main.h    - IF_CREATED_FLAG..IF_ACTIVATED_FLAG, DVMRP_STATUS_CODE
 *
 * ABI notes:
 *   - All exported parameters use uint32_t to avoid wasm signext i8 issues.
 *   - Large buffers and tables are static (64 KiB wasm32 stack limit).
 *   - Zero libc imports: no memcpy/memset/64-bit multiply helpers.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 DVMRP protocol constants                                    */
/* ------------------------------------------------------------------ */

/* packet.c:267 and packet.c:285 */
#define IPPROTO_IGMP                    0x02u
#define DVMRP_IGMP_TYPE                 0x13u
#define DVMRP_HEADER_SIZE               8u
#define IPVERSION_4                     4u
#define DVMRP_PACKET_BUFFER_SIZE        4000u

/* dvmrp.h:142-154 */
#define DVMRP_PROBE                     1u
#define DVMRP_REPORT                    2u
#define DVMRP_ASK_NEIGHBORS             3u
#define DVMRP_NEIGHBORS                 4u
#define DVMRP_ASK_NEIGHBORS2            5u
#define DVMRP_NEIGHBORS2                6u
#define DVMRP_PRUNE                     7u
#define DVMRP_GRAFT                     8u
#define DVMRP_GRAFT_ACK                 9u

/* DVMRP v3 version bytes (mrouted / NT 5.1 DVMRP v3) */
#define DVMRP_MINOR_VERSION_V3          0xFFu
#define DVMRP_MAJOR_VERSION_V3          0x03u

/* DVMRP v3 capability flags (header byte 5) */
#define DVMRP_CAP_LEAF                  0x01u
#define DVMRP_CAP_PRUNE                 0x02u
#define DVMRP_CAP_GENID                 0x04u
#define DVMRP_CAP_MTRACE                0x08u

/* defines.h:84 - 224.0.0.4 in network (big-endian) and LE order */
#define ALL_DVMRP_ROUTERS_MCAST_BE      0xE0000004u
#define ALL_DVMRP_ROUTERS_MCAST_LE      0x040000E0u

/* dvmrp.h:66-69 and 115-117 (milliseconds) */
#define DVMRP_ROUTE_REPORT_INTERVAL     60000u
#define DVMRP_ROUTE_EXPIRATION_INTERVAL 140000u
#define DVMRP_ROUTE_HOLDDOWN_INTERVAL   (2u * DVMRP_ROUTE_REPORT_INTERVAL)
#define DVMRP_PRUNE_LIFETIME_INTERVAL   7200000u
#define DVMRP_PROBE_INTERVAL            10000u
#define DVMRP_PEER_TIMEOUT_INTERVAL     35000u
#define DVMRP_MIN_TRIGGERED_INTERVAL    5000u

/* dvmrp.h:124 and 134-136 */
#define DVMRP_IF_ENABLED_IN_CONFIG      0x0001u
#define DVMRP_FILTER_DISABLED           0u
#define DVMRP_FILTER_INCLUDE            1u
#define DVMRP_FILTER_EXCLUDE            2u

/* RFC 1075 DVMRP route metric rules */
#define DVMRP_INFINITY                  32u
#define DVMRP_METRIC_MASK               0x7Fu
#define DVMRP_END_OF_MASK_FLAG          0x80u
#define DVMRP_MAX_POISONED_METRIC       63u

/* Control payload sizes (excluding 8-byte DVMRP header) */
#define DVMRP_PRUNE_PAYLOAD_SIZE        12u
#define DVMRP_GRAFT_PAYLOAD_SIZE        8u
#define DVMRP_PROBE_GENID_SIZE          4u

/* Status / error codes */
#define DVMRP_OK                        0u
#define DVMRP_ERR_INVALID_ARG           1u
#define DVMRP_ERR_TOO_SHORT             2u
#define DVMRP_ERR_BAD_TYPE              3u
#define DVMRP_ERR_BAD_CODE              4u
#define DVMRP_ERR_BAD_CHECKSUM          5u
#define DVMRP_ERR_TABLE_FULL            6u
#define DVMRP_ERR_NOT_FOUND             7u
#define DVMRP_ERR_OVERFLOW              8u

/* Static capacities */
#define DVMRP_SCRATCH_SIZE              4096u
#define DVMRP_RESULT_SIZE               256u
#define DVMRP_MAX_DECODED_ROUTES        64u
#define DVMRP_MAX_NEIGHBORS             32u
#define DVMRP_MAX_ROUTES                32u
#define DVMRP_INVALID_INDEX             0xFFFFFFFFu

/* ------------------------------------------------------------------ */
/* Static state buffers                                               */
/* ------------------------------------------------------------------ */

static uint8_t g_dvmrp_scratch[DVMRP_SCRATCH_SIZE];
static uint8_t g_dvmrp_result[DVMRP_RESULT_SIZE];

typedef struct {
    uint32_t prefix_be;
    uint32_t mask_be;
    uint8_t  metric;
    uint8_t  is_poisoned;
    uint8_t  is_infinity;
    uint8_t  prefix_bytes;
} dvmrp_decoded_route_t;

static dvmrp_decoded_route_t g_decoded_routes[DVMRP_MAX_DECODED_ROUTES];
static uint32_t g_decoded_route_count;

static uint32_t g_probe_genid;
static uint32_t g_probe_neighbors[DVMRP_MAX_NEIGHBORS];
static uint32_t g_probe_neighbor_count;

typedef struct {
    uint32_t prefix_be;
    uint32_t mask_be;
    uint32_t gateway_be;
    uint32_t if_index;
    uint32_t age_ms;
    uint32_t holddown_ms;
    uint8_t  valid;
    uint8_t  metric;
    uint8_t  prefix_len;
    uint8_t  poisoned;
} dvmrp_route_entry_t;

static dvmrp_route_entry_t g_route_table[DVMRP_MAX_ROUTES];

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (no memcpy/memset imports)               */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           ((uint32_t)p[3]);
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0] << 8) | (uint32_t)p[1]);
}

static void write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t is_valid_code(uint32_t code) {
    return (code >= DVMRP_PROBE && code <= DVMRP_GRAFT_ACK) ? 1u : 0u;
}

/* Compute contiguous mask prefix length (0..32) from BE IPv4 mask. */
static uint8_t mask_to_prefix_len(uint32_t mask_be) {
    uint8_t len = 0u;
    uint32_t bit = 0x80000000u;
    while (bit != 0u && (mask_be & bit) != 0u) {
        len++;
        bit >>= 1;
    }
    return len;
}

/* Determine encoded prefix byte count (1..4) from 3-byte DVMRP mask suffix. */
static uint8_t dvmrp_mask_prefix_bytes(uint8_t m1, uint8_t m2, uint8_t m3) {
    if (m3 != 0u) {
        return 4u;
    }
    if (m2 != 0u) {
        return 3u;
    }
    if (m1 != 0u) {
        return 2u;
    }
    return 1u;
}

/* RFC 1071 16-bit one's complement checksum over bytes in g_dvmrp_scratch. */
static uint16_t rfc1071_checksum(const uint8_t *buf, uint32_t len) {
    uint32_t sum = 0u;
    uint32_t i = 0u;
    while (i + 1u < len) {
        uint16_t word = read_be16(&buf[i]);
        sum += (uint32_t)word;
        i += 2u;
    }
    if (i < len) {
        sum += ((uint32_t)buf[i] << 8);
    }
    while ((sum >> 16) != 0u) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (uint16_t)(~sum & 0xFFFFu);
}

/* ------------------------------------------------------------------ */
/* Scratch buffer and state management exports                        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t dvmrp_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_dvmrp_scratch;
}

WASM_EXPORT uint32_t dvmrp_get_scratch_size(void) {
    return DVMRP_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t dvmrp_get_result_ptr(void) {
    return (uint32_t)(uintptr_t)g_dvmrp_result;
}

WASM_EXPORT uint32_t dvmrp_get_result_size(void) {
    return DVMRP_RESULT_SIZE;
}

WASM_EXPORT void dvmrp_reset(void) {
    zero_bytes(g_dvmrp_scratch, DVMRP_SCRATCH_SIZE);
    zero_bytes(g_dvmrp_result, DVMRP_RESULT_SIZE);
    zero_bytes((uint8_t *)g_decoded_routes, (uint32_t)sizeof(g_decoded_routes));
    g_decoded_route_count = 0u;
    g_probe_genid = 0u;
    zero_bytes((uint8_t *)g_probe_neighbors, (uint32_t)sizeof(g_probe_neighbors));
    g_probe_neighbor_count = 0u;
    zero_bytes((uint8_t *)g_route_table, (uint32_t)sizeof(g_route_table));
}

WASM_EXPORT uint32_t dvmrp_read_u8(uint32_t off) {
    if (off >= DVMRP_SCRATCH_SIZE) {
        return 0u;
    }
    return (uint32_t)g_dvmrp_scratch[off];
}

WASM_EXPORT void dvmrp_write_u8(uint32_t off, uint32_t val) {
    if (off < DVMRP_SCRATCH_SIZE) {
        g_dvmrp_scratch[off] = (uint8_t)(val & 0xFFu);
    }
}

WASM_EXPORT uint32_t dvmrp_read_u32_be(uint32_t off) {
    if (off + 4u > DVMRP_SCRATCH_SIZE) {
        return 0u;
    }
    return read_be32(&g_dvmrp_scratch[off]);
}

WASM_EXPORT void dvmrp_write_u32_be(uint32_t off, uint32_t val) {
    if (off + 4u <= DVMRP_SCRATCH_SIZE) {
        write_be32(&g_dvmrp_scratch[off], val);
    }
}

WASM_EXPORT uint32_t dvmrp_all_routers_group_be(void) {
    return ALL_DVMRP_ROUTERS_MCAST_BE;
}

WASM_EXPORT uint32_t dvmrp_all_routers_group_le(void) {
    return ALL_DVMRP_ROUTERS_MCAST_LE;
}

/* Matches INET_CMP macro from NT 5.1 defines.h:93 (network byte order args). */
WASM_EXPORT uint32_t dvmrp_inet_cmp(uint32_t a_be, uint32_t b_be) {
    if (a_be == b_be) {
        return 0u;
    }
    return (a_be < b_be) ? 0xFFFFFFFFu : 1u;
}

WASM_EXPORT uint32_t dvmrp_checksum(uint32_t off, uint32_t len) {
    if (off > DVMRP_SCRATCH_SIZE || len > DVMRP_SCRATCH_SIZE - off) {
        return 0u;
    }
    return (uint32_t)rfc1071_checksum(&g_dvmrp_scratch[off], len);
}

/* ------------------------------------------------------------------ */
/* 8-byte DVMRP header encode / decode / verify (packet.h, packet.c)  */
/* ------------------------------------------------------------------ */

/*
 * Encodes an 8-byte DVMRP header at g_dvmrp_scratch[off] and computes
 * RFC 1071 checksum over (DVMRP_HEADER_SIZE + payload_len) bytes.
 * Layout:
 *   [0] Vertype (0x13)
 *   [1] Code (1..9)
 *   [2..3] Checksum (BE)
 *   [4] Reserved (0x00)
 *   [5] Capabilities (Leaf=0x01, Prune=0x02, GenID=0x04, Mtrace=0x08)
 *   [6] MinorVersion (0xFF for v3)
 *   [7] MajorVersion (0x03 for v3)
 */
WASM_EXPORT uint32_t dvmrp_header_encode(
    uint32_t off,
    uint32_t code,
    uint32_t capabilities,
    uint32_t minor_ver,
    uint32_t major_ver,
    uint32_t payload_len
) {
    uint32_t total_len;
    uint16_t sum;
    uint8_t *hdr;

    if (is_valid_code(code) == 0u) {
        return DVMRP_ERR_BAD_CODE;
    }
    if (payload_len > DVMRP_SCRATCH_SIZE - DVMRP_HEADER_SIZE) {
        return DVMRP_ERR_OVERFLOW;
    }
    total_len = DVMRP_HEADER_SIZE + payload_len;
    if (off > DVMRP_SCRATCH_SIZE || total_len > DVMRP_SCRATCH_SIZE - off) {
        return DVMRP_ERR_OVERFLOW;
    }

    hdr = &g_dvmrp_scratch[off];
    hdr[0] = DVMRP_IGMP_TYPE;
    hdr[1] = (uint8_t)(code & 0xFFu);
    hdr[2] = 0u;
    hdr[3] = 0u;
    hdr[4] = 0u;
    hdr[5] = (uint8_t)(capabilities & 0xFFu);
    hdr[6] = (uint8_t)(minor_ver & 0xFFu);
    hdr[7] = (uint8_t)(major_ver & 0xFFu);

    sum = rfc1071_checksum(hdr, total_len);
    write_be16(&hdr[2], sum);
    return DVMRP_OK;
}

/*
 * Verifies DVMRP packet header (length >= 8, Vertype == 0x13, Code 1..9,
 * RFC 1071 checksum folds to 0x0000).
 */
WASM_EXPORT uint32_t dvmrp_header_verify(uint32_t off, uint32_t len) {
    const uint8_t *hdr;
    if (off > DVMRP_SCRATCH_SIZE || len > DVMRP_SCRATCH_SIZE - off) {
        return DVMRP_ERR_INVALID_ARG;
    }
    if (len < DVMRP_HEADER_SIZE) {
        return DVMRP_ERR_TOO_SHORT;
    }
    hdr = &g_dvmrp_scratch[off];
    if (hdr[0] != DVMRP_IGMP_TYPE) {
        return DVMRP_ERR_BAD_TYPE;
    }
    if (is_valid_code((uint32_t)hdr[1]) == 0u) {
        return DVMRP_ERR_BAD_CODE;
    }
    if (rfc1071_checksum(hdr, len) != 0u) {
        return DVMRP_ERR_BAD_CHECKSUM;
    }
    return DVMRP_OK;
}

/*
 * Decodes an 8-byte DVMRP header into g_dvmrp_result[0..11]:
 *   [0] vertype, [1] code, [2..3] checksum BE, [4] reserved,
 *   [5] capabilities, [6] minor_ver, [7] major_ver, [8] verify_status.
 */
WASM_EXPORT uint32_t dvmrp_header_decode(uint32_t off, uint32_t len) {
    uint32_t st = dvmrp_header_verify(off, len);
    if (off > DVMRP_SCRATCH_SIZE || len > DVMRP_SCRATCH_SIZE - off || len < DVMRP_HEADER_SIZE) {
        g_dvmrp_result[8] = (uint8_t)st;
        return st;
    }
    g_dvmrp_result[0] = g_dvmrp_scratch[off + 0u];
    g_dvmrp_result[1] = g_dvmrp_scratch[off + 1u];
    g_dvmrp_result[2] = g_dvmrp_scratch[off + 2u];
    g_dvmrp_result[3] = g_dvmrp_scratch[off + 3u];
    g_dvmrp_result[4] = g_dvmrp_scratch[off + 4u];
    g_dvmrp_result[5] = g_dvmrp_scratch[off + 5u];
    g_dvmrp_result[6] = g_dvmrp_scratch[off + 6u];
    g_dvmrp_result[7] = g_dvmrp_scratch[off + 7u];
    g_dvmrp_result[8] = (uint8_t)st;
    return st;
}

/* Validate IPv4 header protocol == IPPROTO_IGMP (0x02), packet.c:267. */
WASM_EXPORT uint32_t dvmrp_validate_ip_igmp(uint32_t ip_off, uint32_t total_len) {
    uint32_t ihl;
    uint32_t ver;
    if (ip_off > DVMRP_SCRATCH_SIZE || total_len > DVMRP_SCRATCH_SIZE - ip_off) {
        return DVMRP_ERR_INVALID_ARG;
    }
    if (total_len < 20u + DVMRP_HEADER_SIZE) {
        return DVMRP_ERR_TOO_SHORT;
    }
    ver = (uint32_t)(g_dvmrp_scratch[ip_off] >> 4);
    ihl = (uint32_t)(g_dvmrp_scratch[ip_off] & 0x0Fu) * 4u;
    if (ver != IPVERSION_4 || ihl < 20u || ihl + DVMRP_HEADER_SIZE > total_len) {
        return DVMRP_ERR_INVALID_ARG;
    }
    if (g_dvmrp_scratch[ip_off + 9u] != IPPROTO_IGMP) {
        return DVMRP_ERR_BAD_TYPE;
    }
    return dvmrp_header_verify(ip_off + ihl, total_len - ihl);
}

/* ------------------------------------------------------------------ */
/* DVMRP Probe codec (4B Generation ID + neighbor IPv4 list)          */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t dvmrp_probe_encode(
    uint32_t off,
    uint32_t genid,
    uint32_t capabilities,
    uint32_t neighbor_count
) {
    uint32_t payload_len;
    if (neighbor_count > DVMRP_MAX_NEIGHBORS) {
        return DVMRP_ERR_OVERFLOW;
    }
    payload_len = DVMRP_PROBE_GENID_SIZE + neighbor_count * 4u;
    if (off > DVMRP_SCRATCH_SIZE || DVMRP_HEADER_SIZE + payload_len > DVMRP_SCRATCH_SIZE - off) {
        return DVMRP_ERR_OVERFLOW;
    }
    write_be32(&g_dvmrp_scratch[off + DVMRP_HEADER_SIZE], genid);
    return dvmrp_header_encode(
        off,
        DVMRP_PROBE,
        capabilities | DVMRP_CAP_GENID,
        DVMRP_MINOR_VERSION_V3,
        DVMRP_MAJOR_VERSION_V3,
        payload_len
    );
}

WASM_EXPORT uint32_t dvmrp_probe_decode(uint32_t off, uint32_t len) {
    uint32_t st;
    uint32_t payload_off;
    uint32_t payload_len;
    uint32_t n;
    uint32_t i;

    st = dvmrp_header_verify(off, len);
    if (st != DVMRP_OK) {
        return st;
    }
    if (g_dvmrp_scratch[off + 1u] != DVMRP_PROBE) {
        return DVMRP_ERR_BAD_CODE;
    }
    payload_off = off + DVMRP_HEADER_SIZE;
    payload_len = len - DVMRP_HEADER_SIZE;
    if (payload_len < DVMRP_PROBE_GENID_SIZE) {
        return DVMRP_ERR_TOO_SHORT;
    }
    g_probe_genid = read_be32(&g_dvmrp_scratch[payload_off]);
    payload_off += DVMRP_PROBE_GENID_SIZE;
    payload_len -= DVMRP_PROBE_GENID_SIZE;
    n = payload_len / 4u;
    if (n > DVMRP_MAX_NEIGHBORS) {
        n = DVMRP_MAX_NEIGHBORS;
    }
    for (i = 0u; i < n; i++) {
        g_probe_neighbors[i] = read_be32(&g_dvmrp_scratch[payload_off + i * 4u]);
    }
    g_probe_neighbor_count = n;
    return DVMRP_OK;
}

WASM_EXPORT uint32_t dvmrp_probe_get_genid(void) {
    return g_probe_genid;
}

WASM_EXPORT uint32_t dvmrp_probe_get_neighbor_count(void) {
    return g_probe_neighbor_count;
}

WASM_EXPORT uint32_t dvmrp_probe_get_neighbor(uint32_t idx) {
    if (idx >= g_probe_neighbor_count) {
        return 0u;
    }
    return g_probe_neighbors[idx];
}

/* ------------------------------------------------------------------ */
/* DVMRP Report route-entry decoder (RFC 1075 / mrouted v3)           */
/* ------------------------------------------------------------------ */

/*
 * Encodes one DVMRP Report mask header (3 bytes: mask[1], mask[2], mask[3])
 * at g_dvmrp_scratch[off]. Returns 3 on success, 0 on overflow.
 */
WASM_EXPORT uint32_t dvmrp_report_encode_mask(uint32_t off, uint32_t mask_be) {
    if (off > DVMRP_SCRATCH_SIZE || 3u > DVMRP_SCRATCH_SIZE - off) {
        return 0u;
    }
    g_dvmrp_scratch[off + 0u] = (uint8_t)((mask_be >> 16) & 0xFFu);
    g_dvmrp_scratch[off + 1u] = (uint8_t)((mask_be >> 8) & 0xFFu);
    g_dvmrp_scratch[off + 2u] = (uint8_t)(mask_be & 0xFFu);
    return 3u;
}

/*
 * Encodes one variable-length (1..4 byte) prefix + 1-byte metric route entry
 * at g_dvmrp_scratch[off]. If is_last != 0, sets MSB (0x80) end-of-mask flag.
 * Returns bytes written (2..5) on success, 0 on overflow.
 */
WASM_EXPORT uint32_t dvmrp_report_encode_entry(
    uint32_t off,
    uint32_t mask_be,
    uint32_t prefix_be,
    uint32_t metric,
    uint32_t is_last
) {
    uint8_t m1 = (uint8_t)((mask_be >> 16) & 0xFFu);
    uint8_t m2 = (uint8_t)((mask_be >> 8) & 0xFFu);
    uint8_t m3 = (uint8_t)(mask_be & 0xFFu);
    uint8_t pbytes = dvmrp_mask_prefix_bytes(m1, m2, m3);
    uint32_t i;
    uint8_t mbyte;

    if (off > DVMRP_SCRATCH_SIZE || (uint32_t)(pbytes + 1u) > DVMRP_SCRATCH_SIZE - off) {
        return 0u;
    }
    for (i = 0u; i < (uint32_t)pbytes; i++) {
        uint32_t shift = (3u - i) * 8u;
        g_dvmrp_scratch[off + i] = (uint8_t)((prefix_be >> shift) & 0xFFu);
    }
    mbyte = (uint8_t)(metric & DVMRP_METRIC_MASK);
    if (is_last != 0u) {
        mbyte = (uint8_t)(mbyte | DVMRP_END_OF_MASK_FLAG);
    }
    g_dvmrp_scratch[off + pbytes] = mbyte;
    return (uint32_t)pbytes + 1u;
}

/*
 * Decodes a DVMRP Report payload (bytes starting at off, length len).
 * If off points to a full DVMRP packet with header (Vertype==0x13, Code==2),
 * use dvmrp_report_decode_packet instead.
 * Each mask group begins with a 3-byte mask suffix (m1,m2,m3) implying
 * 255.m1.m2.m3 (or 0.0.0.0 when all three are 0 and prefix byte is 0),
 * followed by 1..N entries of (1..4 byte prefix + 1 byte metric).
 * MSB=1 on metric terminates the mask group.
 * Metric == 32 is infinity; 33..63 indicates poisoned reverse.
 */
WASM_EXPORT uint32_t dvmrp_report_decode_payload(uint32_t off, uint32_t len) {
    uint32_t pos;
    uint32_t end;

    g_decoded_route_count = 0u;
    if (off > DVMRP_SCRATCH_SIZE || len > DVMRP_SCRATCH_SIZE - off) {
        return DVMRP_ERR_INVALID_ARG;
    }
    pos = off;
    end = off + len;

    while (pos < end) {
        uint8_t m1;
        uint8_t m2;
        uint8_t m3;
        uint8_t pbytes;
        uint32_t mask_be;
        uint32_t group_done;

        if (end - pos < 3u) {
            return DVMRP_ERR_TOO_SHORT;
        }
        m1 = g_dvmrp_scratch[pos + 0u];
        m2 = g_dvmrp_scratch[pos + 1u];
        m3 = g_dvmrp_scratch[pos + 2u];
        pos += 3u;

        pbytes = dvmrp_mask_prefix_bytes(m1, m2, m3);
        mask_be = (0xFF000000u) |
                  ((uint32_t)m1 << 16) |
                  ((uint32_t)m2 << 8) |
                  ((uint32_t)m3);

        group_done = 0u;
        while (group_done == 0u) {
            uint32_t prefix_be = 0u;
            uint32_t i;
            uint8_t raw_metric;
            uint8_t metric;
            uint32_t entry_mask;

            if (end - pos < (uint32_t)pbytes + 1u) {
                return DVMRP_ERR_TOO_SHORT;
            }
            for (i = 0u; i < (uint32_t)pbytes; i++) {
                uint32_t shift = (3u - i) * 8u;
                prefix_be |= ((uint32_t)g_dvmrp_scratch[pos + i] << shift);
            }
            pos += (uint32_t)pbytes;

            raw_metric = g_dvmrp_scratch[pos];
            pos += 1u;

            metric = (uint8_t)(raw_metric & DVMRP_METRIC_MASK);
            if ((raw_metric & DVMRP_END_OF_MASK_FLAG) != 0u) {
                group_done = 1u;
            }

            /* Default route convention: 0.0.0.0 with 0x00,0x00,0x00 mask. */
            if (m1 == 0u && m2 == 0u && m3 == 0u && prefix_be == 0u) {
                entry_mask = 0u;
            } else {
                entry_mask = mask_be;
            }

            if (g_decoded_route_count < DVMRP_MAX_DECODED_ROUTES) {
                dvmrp_decoded_route_t *r = &g_decoded_routes[g_decoded_route_count];
                r->prefix_be = prefix_be;
                r->mask_be = entry_mask;
                r->metric = metric;
                r->is_poisoned = (metric > DVMRP_INFINITY && metric <= DVMRP_MAX_POISONED_METRIC) ? 1u : 0u;
                r->is_infinity = (metric >= DVMRP_INFINITY) ? 1u : 0u;
                r->prefix_bytes = pbytes;
                g_decoded_route_count++;
            }
        }
    }

    return DVMRP_OK;
}

WASM_EXPORT uint32_t dvmrp_report_decode_packet(uint32_t off, uint32_t len) {
    uint32_t st = dvmrp_header_verify(off, len);
    if (st != DVMRP_OK) {
        return st;
    }
    if (g_dvmrp_scratch[off + 1u] != DVMRP_REPORT) {
        return DVMRP_ERR_BAD_CODE;
    }
    return dvmrp_report_decode_payload(off + DVMRP_HEADER_SIZE, len - DVMRP_HEADER_SIZE);
}

WASM_EXPORT uint32_t dvmrp_decoded_route_count(void) {
    return g_decoded_route_count;
}

WASM_EXPORT uint32_t dvmrp_decoded_route_prefix(uint32_t idx) {
    if (idx >= g_decoded_route_count) {
        return 0u;
    }
    return g_decoded_routes[idx].prefix_be;
}

WASM_EXPORT uint32_t dvmrp_decoded_route_mask(uint32_t idx) {
    if (idx >= g_decoded_route_count) {
        return 0u;
    }
    return g_decoded_routes[idx].mask_be;
}

WASM_EXPORT uint32_t dvmrp_decoded_route_metric(uint32_t idx) {
    if (idx >= g_decoded_route_count) {
        return 0u;
    }
    return (uint32_t)g_decoded_routes[idx].metric;
}

WASM_EXPORT uint32_t dvmrp_decoded_route_is_poisoned(uint32_t idx) {
    if (idx >= g_decoded_route_count) {
        return 0u;
    }
    return (uint32_t)g_decoded_routes[idx].is_poisoned;
}

WASM_EXPORT uint32_t dvmrp_decoded_route_is_infinity(uint32_t idx) {
    if (idx >= g_decoded_route_count) {
        return 0u;
    }
    return (uint32_t)g_decoded_routes[idx].is_infinity;
}

WASM_EXPORT uint32_t dvmrp_decoded_route_prefix_bytes(uint32_t idx) {
    if (idx >= g_decoded_route_count) {
        return 0u;
    }
    return (uint32_t)g_decoded_routes[idx].prefix_bytes;
}

/* ------------------------------------------------------------------ */
/* DVMRP Prune (12B) & Graft / GraftAck (8B) codec                    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t dvmrp_prune_encode(
    uint32_t off,
    uint32_t src_addr_be,
    uint32_t grp_addr_be,
    uint32_t lifetime_sec
) {
    if (off > DVMRP_SCRATCH_SIZE ||
        DVMRP_HEADER_SIZE + DVMRP_PRUNE_PAYLOAD_SIZE > DVMRP_SCRATCH_SIZE - off) {
        return DVMRP_ERR_OVERFLOW;
    }
    write_be32(&g_dvmrp_scratch[off + DVMRP_HEADER_SIZE + 0u], src_addr_be);
    write_be32(&g_dvmrp_scratch[off + DVMRP_HEADER_SIZE + 4u], grp_addr_be);
    write_be32(&g_dvmrp_scratch[off + DVMRP_HEADER_SIZE + 8u], lifetime_sec);
    return dvmrp_header_encode(
        off,
        DVMRP_PRUNE,
        DVMRP_CAP_PRUNE | DVMRP_CAP_GENID,
        DVMRP_MINOR_VERSION_V3,
        DVMRP_MAJOR_VERSION_V3,
        DVMRP_PRUNE_PAYLOAD_SIZE
    );
}

/*
 * Decodes DVMRP Prune packet into g_dvmrp_result[0..11]:
 *   [0..3] src_addr BE, [4..7] grp_addr BE, [8..11] lifetime BE.
 */
WASM_EXPORT uint32_t dvmrp_prune_decode(uint32_t off, uint32_t len) {
    uint32_t st = dvmrp_header_verify(off, len);
    if (st != DVMRP_OK) {
        return st;
    }
    if (g_dvmrp_scratch[off + 1u] != DVMRP_PRUNE) {
        return DVMRP_ERR_BAD_CODE;
    }
    if (len < DVMRP_HEADER_SIZE + DVMRP_PRUNE_PAYLOAD_SIZE) {
        return DVMRP_ERR_TOO_SHORT;
    }
    write_be32(&g_dvmrp_result[0], read_be32(&g_dvmrp_scratch[off + DVMRP_HEADER_SIZE + 0u]));
    write_be32(&g_dvmrp_result[4], read_be32(&g_dvmrp_scratch[off + DVMRP_HEADER_SIZE + 4u]));
    write_be32(&g_dvmrp_result[8], read_be32(&g_dvmrp_scratch[off + DVMRP_HEADER_SIZE + 8u]));
    return DVMRP_OK;
}

static uint32_t encode_graft_common(
    uint32_t off,
    uint32_t code,
    uint32_t src_addr_be,
    uint32_t grp_addr_be
) {
    if (off > DVMRP_SCRATCH_SIZE ||
        DVMRP_HEADER_SIZE + DVMRP_GRAFT_PAYLOAD_SIZE > DVMRP_SCRATCH_SIZE - off) {
        return DVMRP_ERR_OVERFLOW;
    }
    write_be32(&g_dvmrp_scratch[off + DVMRP_HEADER_SIZE + 0u], src_addr_be);
    write_be32(&g_dvmrp_scratch[off + DVMRP_HEADER_SIZE + 4u], grp_addr_be);
    return dvmrp_header_encode(
        off,
        code,
        DVMRP_CAP_PRUNE | DVMRP_CAP_GENID,
        DVMRP_MINOR_VERSION_V3,
        DVMRP_MAJOR_VERSION_V3,
        DVMRP_GRAFT_PAYLOAD_SIZE
    );
}

static uint32_t decode_graft_common(uint32_t off, uint32_t len, uint32_t expected_code) {
    uint32_t st = dvmrp_header_verify(off, len);
    if (st != DVMRP_OK) {
        return st;
    }
    if (g_dvmrp_scratch[off + 1u] != (uint8_t)expected_code) {
        return DVMRP_ERR_BAD_CODE;
    }
    if (len < DVMRP_HEADER_SIZE + DVMRP_GRAFT_PAYLOAD_SIZE) {
        return DVMRP_ERR_TOO_SHORT;
    }
    write_be32(&g_dvmrp_result[0], read_be32(&g_dvmrp_scratch[off + DVMRP_HEADER_SIZE + 0u]));
    write_be32(&g_dvmrp_result[4], read_be32(&g_dvmrp_scratch[off + DVMRP_HEADER_SIZE + 4u]));
    return DVMRP_OK;
}

WASM_EXPORT uint32_t dvmrp_graft_encode(
    uint32_t off,
    uint32_t src_addr_be,
    uint32_t grp_addr_be
) {
    return encode_graft_common(off, DVMRP_GRAFT, src_addr_be, grp_addr_be);
}

WASM_EXPORT uint32_t dvmrp_graft_decode(uint32_t off, uint32_t len) {
    return decode_graft_common(off, len, DVMRP_GRAFT);
}

WASM_EXPORT uint32_t dvmrp_graft_ack_encode(
    uint32_t off,
    uint32_t src_addr_be,
    uint32_t grp_addr_be
) {
    return encode_graft_common(off, DVMRP_GRAFT_ACK, src_addr_be, grp_addr_be);
}

WASM_EXPORT uint32_t dvmrp_graft_ack_decode(uint32_t off, uint32_t len) {
    return decode_graft_common(off, len, DVMRP_GRAFT_ACK);
}

/* ------------------------------------------------------------------ */
/* 32-entry DVMRP route table & RPF validation helpers                */
/* ------------------------------------------------------------------ */

WASM_EXPORT void dvmrp_rt_clear(void) {
    zero_bytes((uint8_t *)g_route_table, (uint32_t)sizeof(g_route_table));
}

WASM_EXPORT uint32_t dvmrp_rt_count(void) {
    uint32_t count = 0u;
    uint32_t i;
    for (i = 0u; i < DVMRP_MAX_ROUTES; i++) {
        if (g_route_table[i].valid != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t dvmrp_rt_add_or_update(
    uint32_t prefix_be,
    uint32_t mask_be,
    uint32_t gateway_be,
    uint32_t if_index,
    uint32_t metric
) {
    uint32_t i;
    uint32_t free_idx = DVMRP_INVALID_INDEX;
    uint32_t norm_prefix = prefix_be & mask_be;
    uint8_t clamped_metric = (metric > DVMRP_MAX_POISONED_METRIC)
        ? (uint8_t)DVMRP_MAX_POISONED_METRIC
        : (uint8_t)metric;

    for (i = 0u; i < DVMRP_MAX_ROUTES; i++) {
        if (g_route_table[i].valid != 0u) {
            if (g_route_table[i].prefix_be == norm_prefix &&
                g_route_table[i].mask_be == mask_be) {
                dvmrp_route_entry_t *e = &g_route_table[i];
                /* Accept update from same gateway, strictly better metric, or recovery. */
                if (e->gateway_be == gateway_be ||
                    clamped_metric < e->metric ||
                    e->metric >= DVMRP_INFINITY) {
                    e->gateway_be = gateway_be;
                    e->if_index = if_index;
                    e->metric = clamped_metric;
                    e->age_ms = 0u;
                    if (clamped_metric >= DVMRP_INFINITY) {
                        e->poisoned = 1u;
                        e->holddown_ms = DVMRP_ROUTE_HOLDDOWN_INTERVAL;
                    } else {
                        e->poisoned = 0u;
                        e->holddown_ms = 0u;
                    }
                }
                return i;
            }
        } else if (free_idx == DVMRP_INVALID_INDEX) {
            free_idx = i;
        }
    }

    if (free_idx == DVMRP_INVALID_INDEX) {
        return DVMRP_INVALID_INDEX;
    }

    g_route_table[free_idx].prefix_be = norm_prefix;
    g_route_table[free_idx].mask_be = mask_be;
    g_route_table[free_idx].gateway_be = gateway_be;
    g_route_table[free_idx].if_index = if_index;
    g_route_table[free_idx].age_ms = 0u;
    g_route_table[free_idx].valid = 1u;
    g_route_table[free_idx].metric = clamped_metric;
    g_route_table[free_idx].prefix_len = mask_to_prefix_len(mask_be);
    if (clamped_metric >= DVMRP_INFINITY) {
        g_route_table[free_idx].poisoned = 1u;
        g_route_table[free_idx].holddown_ms = DVMRP_ROUTE_HOLDDOWN_INTERVAL;
    } else {
        g_route_table[free_idx].poisoned = 0u;
        g_route_table[free_idx].holddown_ms = 0u;
    }
    return free_idx;
}

/* Longest-prefix match lookup; returns entry index or DVMRP_INVALID_INDEX. */
WASM_EXPORT uint32_t dvmrp_rt_lookup(uint32_t ip_be) {
    uint32_t i;
    uint32_t best_idx = DVMRP_INVALID_INDEX;
    uint32_t best_plen = 0u;
    uint32_t have_match = 0u;

    for (i = 0u; i < DVMRP_MAX_ROUTES; i++) {
        if (g_route_table[i].valid == 0u) {
            continue;
        }
        if ((ip_be & g_route_table[i].mask_be) == g_route_table[i].prefix_be) {
            uint32_t plen = (uint32_t)g_route_table[i].prefix_len;
            if (have_match == 0u || plen > best_plen) {
                best_idx = i;
                best_plen = plen;
                have_match = 1u;
            }
        }
    }
    return best_idx;
}

WASM_EXPORT uint32_t dvmrp_rt_poison(uint32_t idx) {
    if (idx >= DVMRP_MAX_ROUTES || g_route_table[idx].valid == 0u) {
        return DVMRP_ERR_NOT_FOUND;
    }
    g_route_table[idx].metric = DVMRP_INFINITY;
    g_route_table[idx].poisoned = 1u;
    g_route_table[idx].holddown_ms = DVMRP_ROUTE_HOLDDOWN_INTERVAL;
    return DVMRP_OK;
}

/*
 * Advances route timers by elapsed_ms.
 * Routes reaching DVMRP_ROUTE_EXPIRATION_INTERVAL (140000 ms) are poisoned
 * and enter holddown (DVMRP_ROUTE_HOLDDOWN_INTERVAL = 120000 ms).
 * Poisoned routes whose holddown reaches 0 are removed.
 * Returns the number of entries transitioned (poisoned + removed).
 */
WASM_EXPORT uint32_t dvmrp_rt_age(uint32_t elapsed_ms) {
    uint32_t i;
    uint32_t changed = 0u;

    for (i = 0u; i < DVMRP_MAX_ROUTES; i++) {
        dvmrp_route_entry_t *e = &g_route_table[i];
        if (e->valid == 0u) {
            continue;
        }
        if (e->poisoned != 0u) {
            if (elapsed_ms >= e->holddown_ms) {
                zero_bytes((uint8_t *)e, (uint32_t)sizeof(*e));
                changed++;
            } else {
                e->holddown_ms -= elapsed_ms;
            }
        } else {
            uint32_t new_age = e->age_ms + elapsed_ms;
            if (new_age < e->age_ms) {
                new_age = 0xFFFFFFFFu;
            }
            e->age_ms = new_age;
            if (e->age_ms >= DVMRP_ROUTE_EXPIRATION_INTERVAL) {
                e->metric = DVMRP_INFINITY;
                e->poisoned = 1u;
                e->holddown_ms = DVMRP_ROUTE_HOLDDOWN_INTERVAL;
                changed++;
            }
        }
    }
    return changed;
}

WASM_EXPORT uint32_t dvmrp_rt_get_prefix(uint32_t idx) {
    if (idx >= DVMRP_MAX_ROUTES || g_route_table[idx].valid == 0u) {
        return 0u;
    }
    return g_route_table[idx].prefix_be;
}

WASM_EXPORT uint32_t dvmrp_rt_get_mask(uint32_t idx) {
    if (idx >= DVMRP_MAX_ROUTES || g_route_table[idx].valid == 0u) {
        return 0u;
    }
    return g_route_table[idx].mask_be;
}

WASM_EXPORT uint32_t dvmrp_rt_get_gateway(uint32_t idx) {
    if (idx >= DVMRP_MAX_ROUTES || g_route_table[idx].valid == 0u) {
        return 0u;
    }
    return g_route_table[idx].gateway_be;
}

WASM_EXPORT uint32_t dvmrp_rt_get_if_index(uint32_t idx) {
    if (idx >= DVMRP_MAX_ROUTES || g_route_table[idx].valid == 0u) {
        return 0u;
    }
    return g_route_table[idx].if_index;
}

WASM_EXPORT uint32_t dvmrp_rt_get_metric(uint32_t idx) {
    if (idx >= DVMRP_MAX_ROUTES || g_route_table[idx].valid == 0u) {
        return 0u;
    }
    return (uint32_t)g_route_table[idx].metric;
}

WASM_EXPORT uint32_t dvmrp_rt_get_age_ms(uint32_t idx) {
    if (idx >= DVMRP_MAX_ROUTES || g_route_table[idx].valid == 0u) {
        return 0u;
    }
    return g_route_table[idx].age_ms;
}

WASM_EXPORT uint32_t dvmrp_rt_get_holddown_ms(uint32_t idx) {
    if (idx >= DVMRP_MAX_ROUTES || g_route_table[idx].valid == 0u) {
        return 0u;
    }
    return g_route_table[idx].holddown_ms;
}

/*
 * Reverse Path Forwarding (RPF) check.
 * Returns 1 if a valid non-poisoned route to src_ip_be exists with
 * matching incoming_if_index (and matching incoming_neighbor_be when non-zero).
 */
WASM_EXPORT uint32_t dvmrp_rpf_check(
    uint32_t src_ip_be,
    uint32_t incoming_if_index,
    uint32_t incoming_neighbor_be
) {
    uint32_t idx = dvmrp_rt_lookup(src_ip_be);
    if (idx == DVMRP_INVALID_INDEX) {
        return 0u;
    }
    if (g_route_table[idx].metric >= DVMRP_INFINITY ||
        g_route_table[idx].poisoned != 0u) {
        return 0u;
    }
    if (g_route_table[idx].if_index != incoming_if_index) {
        return 0u;
    }
    if (incoming_neighbor_be != 0u &&
        g_route_table[idx].gateway_be != incoming_neighbor_be) {
        return 0u;
    }
    return 1u;
}
