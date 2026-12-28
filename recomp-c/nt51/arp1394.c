/*
 * NT 5.1 IP over IEEE 1394 ARP driver (arp1394.sys) freestanding C->WASM port.
 *
 * Grounded in:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/1394/arp/sys/ccdefs.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/1394/arp/sys/arp.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/1394/arp/sys/eth.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/1394/arp/sys/cfg.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/1394/arp/sys/priv.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/1394/inc/rfc2734.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/1394/inc/nicarp.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/inc/nic1394.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from ccdefs.h */
#define ARP1394_NT_ENABLED          1
#define ARP1394_NDIS50_ENABLED      1
#define ARP1394_ARP_DEFERIFINIT     1
#define ARP1394_ARP_ICS_HACK        1

/* Constants from priv.h */
#define ARP1394_NDIS_MAJOR_VERSION              5u
#define ARP1394_NDIS_MINOR_VERSION              0u
#define ARP1394_IP_PHYSADDR_LEN                 6u
#define ARP1394_ADAPTER_MTU                     1520u
#define ARP1394_MAX_PROTOCOL_PKTS               1000u
#define ARP1394_MAX_PROTOCOL_PACKET_SIZE        1600u
#define ARP1394_ADDRESS_RESOLUTION_TIMEOUT      1000u
#define ARP1394_MAX_ETHERNET_PKTS               4u
#define ARP1394_WAIT_FOR_CONNECT_STATUS_TIMEOUT 5000u
#define ARP1394_BACKUP_TASKS                    4u
#define ARP1394_GLOBALS_SIG                     0x47333141u /* 'G31A' */

/* Constants from arp.c */
#define ARP_DEFAULT_MAXREC          0x8u

/* Constants from rfc2734.h */
#define IP1394_HARDWARE_TYPE        0x0018u
#define IP1394_PROTOCOL_TYPE        0x0800u
#define IP1394_HW_ADDR_LEN          16u
#define IP1394_IP_ADDR_LEN          4u
#define IP1394_ARP_REQUEST          1u
#define IP1394_ARP_RESPONSE         2u

#define IP1394_SSPD_S100            0u
#define IP1394_SSPD_S200            1u
#define IP1394_SSPD_S400            2u
#define IP1394_SSPD_S800            3u
#define IP1394_SSPD_S1600           4u
#define IP1394_SSPD_S3200           5u

#define IP1394_MAXREC_MIN           1u
#define IP1394_MAXREC_MAX           0xDu

/* Constants from nic1394.h */
#define NIC1394_ETHERTYPE_IP        0x0800u
#define NIC1394_ETHERTYPE_ARP       0x0806u
#define NIC1394_ETHERTYPE_MCAP      0x8861u
#define NIC1394_MAX_FRAGMENT_BUFFER_SIZE 0x0FFFu
#define NIC1394_MAX_FRAGMENT_OFFSET      0x0FFFu
#define NIC1394_MAX_NICINFO_NODES        64u
#define NIC1394_STATUS_BUS_RESET         0x13940001u

/* Constants from nicarp.h */
#define ARP_802_ADDR_LENGTH         6u
#define LF_UNFRAGMENTED             0u
#define LF_FIRST_FRAGMENT           1u
#define LF_LAST_FRAGMENT            2u
#define LF_INTERIOR_FRAGMENT        3u

/* Constants from eth.c */
#define ARP_ETH_ETYPE_IP            0x0800u
#define ARP_ETH_ETYPE_ARP           0x0806u
#define ARP_ETH_REQUEST             1u
#define ARP_ETH_RESPONSE            2u
#define ARP_ETH_HW_ENET             1u
#define ARP_ETH_HW_802              6u
#define ARP_MCAST_MASK              0xFFFF7F00u
#define ETHERNET_HEADER_SIZE        14u
#define IP1394_ARP_PKT_SIZE         36u
#define ETH_ARP_PKT_SIZE            42u
#define NIC1394_UNFRAG_HDR_SIZE     4u
#define NIC1394_FIRST_FRAG_HDR_SIZE 8u
#define NIC1394_SUB_FRAG_HDR_SIZE   6u

/* Config keys for arp1394_get_config_default */
#define CFG_NDIS_MAJOR              0u
#define CFG_NDIS_MINOR              1u
#define CFG_ADAPTER_MTU             2u
#define CFG_MAX_PROTOCOL_PKTS       3u
#define CFG_MAX_PROTOCOL_PKT_SIZE   4u
#define CFG_ADDR_RES_TIMEOUT_MS     5u
#define CFG_MAX_ETHERNET_PKTS       6u
#define CFG_CONNECT_TIMEOUT_MS      7u
#define CFG_BACKUP_TASKS            8u
#define CFG_DEFAULT_MAXREC          9u
#define CFG_IP_PHYSADDR_LEN         10u
#define CFG_GLOBALS_SIG             11u

/* Stat indices for arp1394_get_stat */
#define STAT_TOTAL_QUERIES          0u
#define STAT_SUCCESSFUL_QUERIES     1u
#define STAT_FAILED_QUERIES         2u
#define STAT_TOTAL_RESPONSES        3u
#define STAT_ARP_PKTS_BUILT         4u
#define STAT_ARP_PKTS_PARSED        5u
#define STAT_ARP_PKTS_INVALID       6u
#define STAT_CACHE_UPDATES          7u
#define STAT_CACHE_EVICTIONS        8u
#define STAT_CACHE_AGED             9u
#define STAT_BUS_RESETS             10u
#define STAT_ETH_ARP_BUILT          11u
#define STAT_ETH_ARP_PARSED         12u
#define STAT_FRAGS_ENCODED          13u
#define STAT_FRAGS_DECODED          14u
#define STAT_COUNT                  15u

/* Static cache entry matching NIC1394_FIFO_ADDRESS + sender params */
struct arp_cache_entry {
    uint8_t valid;
    uint8_t maxrec;
    uint8_t sspd;
    uint8_t pad;
    uint32_t ip;
    uint32_t uid_hi;
    uint32_t uid_lo;
    uint32_t fifo_hi;
    uint32_t fifo_lo;
    uint32_t last_tick;
};

/* All large buffers live in static memory to avoid overflowing the 64 KiB wasm stack. */
static uint8_t g_pkt_buf[64];
static uint8_t g_eth_buf[64];
static uint8_t g_frag_buf[32];
static uint32_t g_info_buf[16];
static struct arp_cache_entry g_cache[NIC1394_MAX_NICINFO_NODES];
static uint32_t g_stats[STAT_COUNT];

/* Explicit byte loops avoid compiler-emitted memset/memcpy imports. */
static void zero_u8(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static void zero_u32(uint32_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0;
    }
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

WASM_EXPORT uint32_t arp1394_get_pkt_buf(void) {
    return (uint32_t)(__UINTPTR_TYPE__)g_pkt_buf;
}

WASM_EXPORT uint32_t arp1394_get_eth_buf(void) {
    return (uint32_t)(__UINTPTR_TYPE__)g_eth_buf;
}

WASM_EXPORT uint32_t arp1394_get_frag_buf(void) {
    return (uint32_t)(__UINTPTR_TYPE__)g_frag_buf;
}

WASM_EXPORT uint32_t arp1394_get_info_buf(void) {
    return (uint32_t)(__UINTPTR_TYPE__)g_info_buf;
}

WASM_EXPORT void arp1394_init(void) {
    uint32_t i;
    zero_u8(g_pkt_buf, sizeof(g_pkt_buf));
    zero_u8(g_eth_buf, sizeof(g_eth_buf));
    zero_u8(g_frag_buf, sizeof(g_frag_buf));
    zero_u32(g_info_buf, 16u);
    zero_u32(g_stats, STAT_COUNT);
    for (i = 0; i < NIC1394_MAX_NICINFO_NODES; i++) {
        g_cache[i].valid = 0;
        g_cache[i].maxrec = 0;
        g_cache[i].sspd = 0;
        g_cache[i].pad = 0;
        g_cache[i].ip = 0;
        g_cache[i].uid_hi = 0;
        g_cache[i].uid_lo = 0;
        g_cache[i].fifo_hi = 0;
        g_cache[i].fifo_lo = 0;
        g_cache[i].last_tick = 0;
    }
}

/*
 * rfc2734.h defines IP1394_IS_VALID_MAXREC and documents max_rec -> size as
 * 2^(max_rec + 1) bytes for max_rec in [0x1, 0xD].
 * Note: the macro in rfc2734.h line 97 writes (2 << ((_max_rec)+1)), which is
 * off by one factor of 2 relative to its comment on line 89; here we use the
 * RFC 2734 formula 1u << (maxrec + 1).
 */
WASM_EXPORT uint32_t arp1394_is_valid_maxrec(uint32_t maxrec) {
    return (maxrec >= IP1394_MAXREC_MIN && maxrec <= IP1394_MAXREC_MAX) ? 1u : 0u;
}

WASM_EXPORT uint32_t arp1394_maxrec_to_size(uint32_t maxrec) {
    if (!arp1394_is_valid_maxrec(maxrec)) {
        return 0u;
    }
    return 1u << (maxrec + 1u);
}

/* Matches arpParseArpPkt in arp.c: clamp values > SCODE_3200_RATE (5) to 5. */
WASM_EXPORT uint32_t arp1394_clamp_sspd(uint32_t sspd) {
    return (sspd > IP1394_SSPD_S3200) ? IP1394_SSPD_S3200 : sspd;
}

WASM_EXPORT uint32_t arp1394_get_config_default(uint32_t key) {
    switch (key) {
    case CFG_NDIS_MAJOR:            return ARP1394_NDIS_MAJOR_VERSION;
    case CFG_NDIS_MINOR:            return ARP1394_NDIS_MINOR_VERSION;
    case CFG_ADAPTER_MTU:           return ARP1394_ADAPTER_MTU;
    case CFG_MAX_PROTOCOL_PKTS:     return ARP1394_MAX_PROTOCOL_PKTS;
    case CFG_MAX_PROTOCOL_PKT_SIZE: return ARP1394_MAX_PROTOCOL_PACKET_SIZE;
    case CFG_ADDR_RES_TIMEOUT_MS:   return ARP1394_ADDRESS_RESOLUTION_TIMEOUT;
    case CFG_MAX_ETHERNET_PKTS:     return ARP1394_MAX_ETHERNET_PKTS;
    case CFG_CONNECT_TIMEOUT_MS:    return ARP1394_WAIT_FOR_CONNECT_STATUS_TIMEOUT;
    case CFG_BACKUP_TASKS:          return ARP1394_BACKUP_TASKS;
    case CFG_DEFAULT_MAXREC:        return ARP_DEFAULT_MAXREC;
    case CFG_IP_PHYSADDR_LEN:       return ARP1394_IP_PHYSADDR_LEN;
    case CFG_GLOBALS_SIG:           return ARP1394_GLOBALS_SIG;
    default:                        return 0u;
    }
}

/*
 * Build a 36-byte RFC 2734 IP1394_ARP_PKT into g_pkt_buf.
 * Matches arpPrepareArpPkt in arp.c, including the 32-bit DWORD swap of
 * sender_unique_ID for network byte order.
 * Returns IP1394_ARP_PKT_SIZE (36) on success, 0 on invalid arguments.
 */
WASM_EXPORT uint32_t arp1394_build_arp_pkt(
    uint32_t opcode,
    uint32_t uid_hi,
    uint32_t uid_lo,
    uint32_t maxrec,
    uint32_t sspd,
    uint32_t fifo_hi,
    uint32_t fifo_lo,
    uint32_t sender_ip,
    uint32_t target_ip,
    uint32_t has_src_node,
    uint32_t src_node
) {
    if (opcode != IP1394_ARP_REQUEST && opcode != IP1394_ARP_RESPONSE) {
        return 0u;
    }
    if (!arp1394_is_valid_maxrec(maxrec)) {
        return 0u;
    }
    sspd = arp1394_clamp_sspd(sspd);

    zero_u8(g_pkt_buf, IP1394_ARP_PKT_SIZE);
    g_pkt_buf[0] = has_src_node ? 1u : 0u;
    g_pkt_buf[1] = (uint8_t)(src_node & 0xFFu);
    write_be16(&g_pkt_buf[2], NIC1394_ETHERTYPE_ARP);
    write_be16(&g_pkt_buf[4], IP1394_HARDWARE_TYPE);
    write_be16(&g_pkt_buf[6], IP1394_PROTOCOL_TYPE);
    g_pkt_buf[8] = (uint8_t)IP1394_HW_ADDR_LEN;
    g_pkt_buf[9] = (uint8_t)IP1394_IP_ADDR_LEN;
    write_be16(&g_pkt_buf[10], opcode);

    /*
     * arp.c swaps the two 32-bit words of sender_unique_ID into network order:
     * puDest[0] = puSrc[1]; puDest[1] = puSrc[0];
     */
    write_be32(&g_pkt_buf[12], uid_lo);
    write_be32(&g_pkt_buf[16], uid_hi);

    g_pkt_buf[20] = (uint8_t)maxrec;
    g_pkt_buf[21] = (uint8_t)sspd;
    write_be16(&g_pkt_buf[22], fifo_hi & 0xFFFFu);
    write_be32(&g_pkt_buf[24], fifo_lo);
    write_be32(&g_pkt_buf[28], sender_ip);
    write_be32(&g_pkt_buf[32], target_ip);

    g_stats[STAT_ARP_PKTS_BUILT]++;
    return IP1394_ARP_PKT_SIZE;
}

/*
 * Parse a 36-byte RFC 2734 IP1394_ARP_PKT from g_pkt_buf into g_info_buf.
 * Matches arpParseArpPkt in arp.c.
 * g_info_buf layout on success (11 uint32_t words):
 *   [0] opcode
 *   [1] sender_maxrec
 *   [2] sender_sspd (clamped to <= 5)
 *   [3] uid_hi
 *   [4] uid_lo
 *   [5] fifo_hi
 *   [6] fifo_lo
 *   [7] sender_ip
 *   [8] target_ip
 *   [9] has_src_node
 *   [10] src_node
 * Returns 1 on success, 0 on validation failure.
 */
WASM_EXPORT uint32_t arp1394_parse_arp_pkt(uint32_t buf_len) {
    uint32_t opcode;
    uint32_t maxrec;
    uint32_t sspd;

    if (buf_len < IP1394_ARP_PKT_SIZE) {
        g_stats[STAT_ARP_PKTS_INVALID]++;
        return 0u;
    }
    if (read_be16(&g_pkt_buf[2]) != NIC1394_ETHERTYPE_ARP) {
        g_stats[STAT_ARP_PKTS_INVALID]++;
        return 0u;
    }
    if (read_be16(&g_pkt_buf[4]) != IP1394_HARDWARE_TYPE) {
        g_stats[STAT_ARP_PKTS_INVALID]++;
        return 0u;
    }
    if (read_be16(&g_pkt_buf[6]) != IP1394_PROTOCOL_TYPE) {
        g_stats[STAT_ARP_PKTS_INVALID]++;
        return 0u;
    }
    if (g_pkt_buf[8] != IP1394_HW_ADDR_LEN || g_pkt_buf[9] != IP1394_IP_ADDR_LEN) {
        g_stats[STAT_ARP_PKTS_INVALID]++;
        return 0u;
    }

    opcode = read_be16(&g_pkt_buf[10]);
    if (opcode != IP1394_ARP_REQUEST && opcode != IP1394_ARP_RESPONSE) {
        g_stats[STAT_ARP_PKTS_INVALID]++;
        return 0u;
    }

    maxrec = (uint32_t)g_pkt_buf[20];
    if (!arp1394_is_valid_maxrec(maxrec)) {
        g_stats[STAT_ARP_PKTS_INVALID]++;
        return 0u;
    }

    sspd = arp1394_clamp_sspd((uint32_t)g_pkt_buf[21]);

    zero_u32(g_info_buf, 16u);
    g_info_buf[0] = opcode;
    g_info_buf[1] = maxrec;
    g_info_buf[2] = sspd;
    /* Undo the 32-bit word swap performed by arpPrepareArpPkt. */
    g_info_buf[3] = read_be32(&g_pkt_buf[16]); /* uid_hi */
    g_info_buf[4] = read_be32(&g_pkt_buf[12]); /* uid_lo */
    g_info_buf[5] = read_be16(&g_pkt_buf[22]); /* fifo_hi */
    g_info_buf[6] = read_be32(&g_pkt_buf[24]); /* fifo_lo */
    g_info_buf[7] = read_be32(&g_pkt_buf[28]); /* sender_ip */
    g_info_buf[8] = read_be32(&g_pkt_buf[32]); /* target_ip */
    g_info_buf[9] = (g_pkt_buf[0] == 1u) ? 1u : 0u;
    g_info_buf[10] = (uint32_t)g_pkt_buf[1];

    g_stats[STAT_ARP_PKTS_PARSED]++;
    if (opcode == IP1394_ARP_RESPONSE) {
        g_stats[STAT_TOTAL_RESPONSES]++;
    }
    return 1u;
}

/*
 * EUI-64 / IPv4 ARP cache table (64 entries, matching NIC1394_MAX_NICINFO_NODES).
 */
WASM_EXPORT uint32_t arp1394_cache_update(
    uint32_t ip,
    uint32_t uid_hi,
    uint32_t uid_lo,
    uint32_t maxrec,
    uint32_t sspd,
    uint32_t fifo_hi,
    uint32_t fifo_lo,
    uint32_t now_tick
) {
    uint32_t i;
    uint32_t free_idx = NIC1394_MAX_NICINFO_NODES;
    uint32_t oldest_idx = 0u;
    uint32_t oldest_age = 0u;

    if (ip == 0u || !arp1394_is_valid_maxrec(maxrec)) {
        return 0u;
    }
    sspd = arp1394_clamp_sspd(sspd);

    for (i = 0; i < NIC1394_MAX_NICINFO_NODES; i++) {
        if (g_cache[i].valid && g_cache[i].ip == ip) {
            free_idx = i;
            break;
        }
        if (!g_cache[i].valid && free_idx == NIC1394_MAX_NICINFO_NODES) {
            free_idx = i;
        }
        if (g_cache[i].valid) {
            uint32_t age = now_tick - g_cache[i].last_tick;
            if (age >= oldest_age) {
                oldest_age = age;
                oldest_idx = i;
            }
        }
    }

    if (free_idx == NIC1394_MAX_NICINFO_NODES) {
        free_idx = oldest_idx;
        g_stats[STAT_CACHE_EVICTIONS]++;
    }

    g_cache[free_idx].valid = 1u;
    g_cache[free_idx].maxrec = (uint8_t)maxrec;
    g_cache[free_idx].sspd = (uint8_t)sspd;
    g_cache[free_idx].pad = 0u;
    g_cache[free_idx].ip = ip;
    g_cache[free_idx].uid_hi = uid_hi;
    g_cache[free_idx].uid_lo = uid_lo;
    g_cache[free_idx].fifo_hi = fifo_hi & 0xFFFFu;
    g_cache[free_idx].fifo_lo = fifo_lo;
    g_cache[free_idx].last_tick = now_tick;

    g_stats[STAT_CACHE_UPDATES]++;
    return 1u;
}

/*
 * Lookup an IPv4 address in the ARP cache.
 * On hit, fills g_info_buf[0..7] = {ip, uid_hi, uid_lo, maxrec, sspd, fifo_hi, fifo_lo, last_tick}.
 * Returns 1 on hit, 0 on miss or expired entry.
 */
WASM_EXPORT uint32_t arp1394_cache_lookup(uint32_t ip, uint32_t now_tick, uint32_t max_age) {
    uint32_t i;
    g_stats[STAT_TOTAL_QUERIES]++;

    for (i = 0; i < NIC1394_MAX_NICINFO_NODES; i++) {
        if (g_cache[i].valid && g_cache[i].ip == ip) {
            if (max_age > 0u && (now_tick - g_cache[i].last_tick) >= max_age) {
                g_cache[i].valid = 0u;
                g_stats[STAT_CACHE_AGED]++;
                g_stats[STAT_FAILED_QUERIES]++;
                return 0u;
            }
            zero_u32(g_info_buf, 16u);
            g_info_buf[0] = g_cache[i].ip;
            g_info_buf[1] = g_cache[i].uid_hi;
            g_info_buf[2] = g_cache[i].uid_lo;
            g_info_buf[3] = (uint32_t)g_cache[i].maxrec;
            g_info_buf[4] = (uint32_t)g_cache[i].sspd;
            g_info_buf[5] = g_cache[i].fifo_hi;
            g_info_buf[6] = g_cache[i].fifo_lo;
            g_info_buf[7] = g_cache[i].last_tick;
            g_stats[STAT_SUCCESSFUL_QUERIES]++;
            return 1u;
        }
    }

    g_stats[STAT_FAILED_QUERIES]++;
    return 0u;
}

WASM_EXPORT uint32_t arp1394_cache_age(uint32_t now_tick, uint32_t max_age) {
    uint32_t i;
    uint32_t aged = 0u;
    if (max_age == 0u) {
        return 0u;
    }
    for (i = 0; i < NIC1394_MAX_NICINFO_NODES; i++) {
        if (g_cache[i].valid && (now_tick - g_cache[i].last_tick) >= max_age) {
            g_cache[i].valid = 0u;
            aged++;
        }
    }
    g_stats[STAT_CACHE_AGED] += aged;
    return aged;
}

WASM_EXPORT uint32_t arp1394_cache_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0; i < NIC1394_MAX_NICINFO_NODES; i++) {
        if (g_cache[i].valid) {
            count++;
        }
    }
    return count;
}

/* Invalidate all entries on NIC1394_STATUS_BUS_RESET (0x13940001). */
WASM_EXPORT uint32_t arp1394_cache_bus_reset(void) {
    uint32_t i;
    uint32_t cleared = 0u;
    for (i = 0; i < NIC1394_MAX_NICINFO_NODES; i++) {
        if (g_cache[i].valid) {
            g_cache[i].valid = 0u;
            cleared++;
        }
    }
    g_stats[STAT_BUS_RESETS]++;
    return cleared;
}

/*
 * Encode NIC1394_FIRST_FRAGMENT_HEADER (8 bytes) from nic1394.h into g_frag_buf.
 */
WASM_EXPORT uint32_t arp1394_encode_first_frag(
    uint32_t lf,
    uint32_t buf_size,
    uint32_t ethertype,
    uint32_t dgl
) {
    uint32_t lfbufsz;
    if (lf != LF_FIRST_FRAGMENT) {
        return 0u;
    }
    if (buf_size > NIC1394_MAX_FRAGMENT_BUFFER_SIZE) {
        return 0u;
    }
    lfbufsz = ((lf & 0x3u) << 14) | (buf_size & 0x0FFFu);
    zero_u8(g_frag_buf, NIC1394_FIRST_FRAG_HDR_SIZE);
    write_be16(&g_frag_buf[0], lfbufsz);
    write_be16(&g_frag_buf[2], ethertype & 0xFFFFu);
    g_frag_buf[4] = (uint8_t)(dgl & 0xFFu);
    g_frag_buf[5] = (uint8_t)((dgl >> 8) & 0xFFu);
    g_frag_buf[6] = 0u;
    g_frag_buf[7] = 0u;
    g_stats[STAT_FRAGS_ENCODED]++;
    return NIC1394_FIRST_FRAG_HDR_SIZE;
}

/*
 * Encode NIC1394_FRAGMENT_HEADER (6 bytes) from nic1394.h into g_frag_buf.
 */
WASM_EXPORT uint32_t arp1394_encode_sub_frag(
    uint32_t lf,
    uint32_t buf_size,
    uint32_t dgl,
    uint32_t frag_offset
) {
    uint32_t lfbufsz;
    if (lf != LF_LAST_FRAGMENT && lf != LF_INTERIOR_FRAGMENT) {
        return 0u;
    }
    if (buf_size > NIC1394_MAX_FRAGMENT_BUFFER_SIZE || frag_offset > NIC1394_MAX_FRAGMENT_OFFSET) {
        return 0u;
    }
    lfbufsz = ((lf & 0x3u) << 14) | (buf_size & 0x0FFFu);
    zero_u8(g_frag_buf, NIC1394_SUB_FRAG_HDR_SIZE);
    write_be16(&g_frag_buf[0], lfbufsz);
    g_frag_buf[2] = (uint8_t)(dgl & 0xFFu);
    g_frag_buf[3] = (uint8_t)((dgl >> 8) & 0xFFu);
    write_be16(&g_frag_buf[4], frag_offset & 0x0FFFu);
    g_stats[STAT_FRAGS_ENCODED]++;
    return NIC1394_SUB_FRAG_HDR_SIZE;
}

/*
 * Decode unfragmented, first fragment, or subsequent fragment header from g_frag_buf.
 * g_info_buf[0..5] = {lf, buf_size, ethertype, dgl, frag_offset, header_size}.
 */
WASM_EXPORT uint32_t arp1394_decode_frag(uint32_t buf_len) {
    uint32_t lfbufsz;
    uint32_t lf;

    if (buf_len < NIC1394_UNFRAG_HDR_SIZE) {
        return 0u;
    }
    lfbufsz = read_be16(&g_frag_buf[0]);
    lf = (lfbufsz >> 14) & 0x3u;

    zero_u32(g_info_buf, 16u);
    g_info_buf[0] = lf;

    if (lf == LF_UNFRAGMENTED) {
        g_info_buf[1] = 0u;
        g_info_buf[2] = read_be16(&g_frag_buf[2]);
        g_info_buf[3] = 0u;
        g_info_buf[4] = 0u;
        g_info_buf[5] = NIC1394_UNFRAG_HDR_SIZE;
    } else if (lf == LF_FIRST_FRAGMENT) {
        if (buf_len < NIC1394_FIRST_FRAG_HDR_SIZE) {
            return 0u;
        }
        g_info_buf[1] = lfbufsz & 0x0FFFu;
        g_info_buf[2] = read_be16(&g_frag_buf[2]);
        g_info_buf[3] = (uint32_t)g_frag_buf[4] | ((uint32_t)g_frag_buf[5] << 8);
        g_info_buf[4] = 0u;
        g_info_buf[5] = NIC1394_FIRST_FRAG_HDR_SIZE;
    } else {
        if (buf_len < NIC1394_SUB_FRAG_HDR_SIZE) {
            return 0u;
        }
        g_info_buf[1] = lfbufsz & 0x0FFFu;
        g_info_buf[2] = 0u;
        g_info_buf[3] = (uint32_t)g_frag_buf[2] | ((uint32_t)g_frag_buf[3] << 8);
        g_info_buf[4] = read_be16(&g_frag_buf[4]) & 0x0FFFu;
        g_info_buf[5] = NIC1394_SUB_FRAG_HDR_SIZE;
    }

    g_stats[STAT_FRAGS_DECODED]++;
    return 1u;
}

/*
 * Synthetic Ethernet address helper matching ARP_FAKE_ETH_ADDRESS in eth.c:
 *   byte0 = 0x02 | ((adapter_num & 0x3f) << 2)
 *   byte1 = adapter_num & 0x3f
 *   bytes 2..5 = 0
 * Writes 6 bytes to g_eth_buf[0..5] and returns 6.
 */
WASM_EXPORT uint32_t arp1394_fake_eth_addr(uint32_t adapter_num) {
    uint32_t n = adapter_num & 0x3Fu;
    g_eth_buf[0] = (uint8_t)(0x02u | (n << 2));
    g_eth_buf[1] = (uint8_t)n;
    g_eth_buf[2] = 0u;
    g_eth_buf[3] = 0u;
    g_eth_buf[4] = 0u;
    g_eth_buf[5] = 0u;
    return ARP_802_ADDR_LENGTH;
}

/*
 * Convert an IPv4 destination (host-order 32-bit, or network bytes passed via
 * big-endian uint32_t) to an Ethernet MAC address matching arpGetEthAddrFromIpAddr
 * in eth.c.
 * Writes 6 bytes to g_eth_buf[0..5]:
 *   unicast: local_mac_hi (top 16 bits) + local_mac_lo (low 32 bits)
 *   class D (224.0.0.0/4): 01:00:5E:(b1&0x7F):b2:b3
 *   other non-unicast: FF:FF:FF:FF:FF:FF
 */
WASM_EXPORT uint32_t arp1394_ip_to_eth_addr(
    uint32_t dest_ip,
    uint32_t is_unicast,
    uint32_t local_mac_hi,
    uint32_t local_mac_lo
) {
    if (is_unicast) {
        g_eth_buf[0] = (uint8_t)((local_mac_hi >> 8) & 0xFFu);
        g_eth_buf[1] = (uint8_t)(local_mac_hi & 0xFFu);
        g_eth_buf[2] = (uint8_t)((local_mac_lo >> 24) & 0xFFu);
        g_eth_buf[3] = (uint8_t)((local_mac_lo >> 16) & 0xFFu);
        g_eth_buf[4] = (uint8_t)((local_mac_lo >> 8) & 0xFFu);
        g_eth_buf[5] = (uint8_t)(local_mac_lo & 0xFFu);
    } else if ((dest_ip & 0xF0000000u) == 0xE0000000u) {
        /* Class D multicast: 01:00:5E plus low 23 bits of IPv4 address. */
        g_eth_buf[0] = 0x01u;
        g_eth_buf[1] = 0x00u;
        g_eth_buf[2] = 0x5Eu;
        g_eth_buf[3] = (uint8_t)((dest_ip >> 16) & 0x7Fu);
        g_eth_buf[4] = (uint8_t)((dest_ip >> 8) & 0xFFu);
        g_eth_buf[5] = (uint8_t)(dest_ip & 0xFFu);
    } else {
        g_eth_buf[0] = 0xFFu;
        g_eth_buf[1] = 0xFFu;
        g_eth_buf[2] = 0xFFu;
        g_eth_buf[3] = 0xFFu;
        g_eth_buf[4] = 0xFFu;
        g_eth_buf[5] = 0xFFu;
    }
    return ARP_802_ADDR_LENGTH;
}

/*
 * Build a 14-byte ENetHeader in g_eth_buf.
 */
WASM_EXPORT uint32_t arp1394_build_eth_hdr(
    uint32_t dst_hi,
    uint32_t dst_lo,
    uint32_t src_hi,
    uint32_t src_lo,
    uint32_t ethertype
) {
    g_eth_buf[0] = (uint8_t)((dst_hi >> 8) & 0xFFu);
    g_eth_buf[1] = (uint8_t)(dst_hi & 0xFFu);
    write_be32(&g_eth_buf[2], dst_lo);
    g_eth_buf[6] = (uint8_t)((src_hi >> 8) & 0xFFu);
    g_eth_buf[7] = (uint8_t)(src_hi & 0xFFu);
    write_be32(&g_eth_buf[8], src_lo);
    write_be16(&g_eth_buf[12], ethertype & 0xFFFFu);
    return ETHERNET_HEADER_SIZE;
}

WASM_EXPORT uint32_t arp1394_parse_eth_hdr(uint32_t buf_len) {
    uint32_t ethertype;
    if (buf_len < ETHERNET_HEADER_SIZE) {
        return 0u;
    }
    zero_u32(g_info_buf, 16u);
    g_info_buf[0] = ((uint32_t)g_eth_buf[0] << 8) | (uint32_t)g_eth_buf[1];
    g_info_buf[1] = read_be32(&g_eth_buf[2]);
    g_info_buf[2] = ((uint32_t)g_eth_buf[6] << 8) | (uint32_t)g_eth_buf[7];
    g_info_buf[3] = read_be32(&g_eth_buf[8]);
    ethertype = read_be16(&g_eth_buf[12]);
    g_info_buf[4] = ethertype;
    return ethertype;
}

/*
 * Build a 42-byte ETH_ARP_PKT matching arpPrepareEthArpPkt in eth.c.
 */
WASM_EXPORT uint32_t arp1394_build_eth_arp_pkt(
    uint32_t opcode,
    uint32_t src_ip,
    uint32_t dst_ip,
    uint32_t src_mac_hi,
    uint32_t src_mac_lo,
    uint32_t dst_mac_hi,
    uint32_t dst_mac_lo
) {
    if (opcode != ARP_ETH_REQUEST && opcode != ARP_ETH_RESPONSE) {
        return 0u;
    }
    zero_u8(g_eth_buf, ETH_ARP_PKT_SIZE);
    arp1394_build_eth_hdr(dst_mac_hi, dst_mac_lo, src_mac_hi, src_mac_lo, ARP_ETH_ETYPE_ARP);
    write_be16(&g_eth_buf[14], ARP_ETH_HW_ENET);
    write_be16(&g_eth_buf[16], ARP_ETH_ETYPE_IP);
    g_eth_buf[18] = (uint8_t)ARP_802_ADDR_LENGTH;
    g_eth_buf[19] = (uint8_t)IP1394_IP_ADDR_LEN;
    write_be16(&g_eth_buf[20], opcode);
    g_eth_buf[22] = (uint8_t)((src_mac_hi >> 8) & 0xFFu);
    g_eth_buf[23] = (uint8_t)(src_mac_hi & 0xFFu);
    write_be32(&g_eth_buf[24], src_mac_lo);
    write_be32(&g_eth_buf[28], src_ip);
    g_eth_buf[32] = (uint8_t)((dst_mac_hi >> 8) & 0xFFu);
    g_eth_buf[33] = (uint8_t)(dst_mac_hi & 0xFFu);
    write_be32(&g_eth_buf[34], dst_mac_lo);
    write_be32(&g_eth_buf[38], dst_ip);
    g_stats[STAT_ETH_ARP_BUILT]++;
    return ETH_ARP_PKT_SIZE;
}

/*
 * Parse a 42-byte ETH_ARP_PKT matching arpParseEthArpPkt in eth.c.
 * g_info_buf[0..6] = {opcode, src_ip, dst_ip, src_mac_hi, src_mac_lo, dst_mac_hi, dst_mac_lo}.
 */
WASM_EXPORT uint32_t arp1394_parse_eth_arp_pkt(uint32_t buf_len) {
    uint32_t opcode;
    if (buf_len < ETH_ARP_PKT_SIZE) {
        return 0u;
    }
    if (read_be16(&g_eth_buf[12]) != ARP_ETH_ETYPE_ARP) {
        return 0u;
    }
    if (read_be16(&g_eth_buf[16]) != ARP_ETH_ETYPE_IP) {
        return 0u;
    }
    if (g_eth_buf[18] != ARP_802_ADDR_LENGTH || g_eth_buf[19] != IP1394_IP_ADDR_LEN) {
        return 0u;
    }
    opcode = read_be16(&g_eth_buf[20]);
    if (opcode != ARP_ETH_REQUEST && opcode != ARP_ETH_RESPONSE) {
        return 0u;
    }

    zero_u32(g_info_buf, 16u);
    g_info_buf[0] = opcode;
    g_info_buf[1] = read_be32(&g_eth_buf[28]);
    g_info_buf[2] = read_be32(&g_eth_buf[38]);
    g_info_buf[3] = ((uint32_t)g_eth_buf[22] << 8) | (uint32_t)g_eth_buf[23];
    g_info_buf[4] = read_be32(&g_eth_buf[24]);
    g_info_buf[5] = ((uint32_t)g_eth_buf[32] << 8) | (uint32_t)g_eth_buf[33];
    g_info_buf[6] = read_be32(&g_eth_buf[34]);
    g_stats[STAT_ETH_ARP_PARSED]++;
    return 1u;
}

WASM_EXPORT uint32_t arp1394_get_stat(uint32_t which) {
    if (which >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[which];
}
