/*
 * NT 5.1 (Windows XP SP1) BOOTP / DHCP Relay Agent core (freestanding C->WASM)
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/net/rras/:
 *   ip/bootp/defs.h     IPBOOTP_PACKET, DHCP_PACKET, op/flag/port/size constants
 *   ip/bootp/work.c     ProcessSocket, ProcessRequest, ProcessReply
 *   ip/bootp/table.h    IF_TABLE_ENTRY, ITEFLAG_BOUND, ITEFLAG_ENABLED
 *   ip/bootp/table.c    ValidateIfConfig
 *   ip/bootp/api.h      IPBOOTP_STATUS_*, IPBOOTP_GLOBALS
 *   inc/ipbootp.h       IPBOOTP_RELAY_*, IPBOOTP_IF_STATS, IPBOOTP_IF_CONFIG
 *
 * Standards:
 *   RFC 1542 - Clarifications and Extensions for BOOTP
 *   RFC 3046 - DHCP Relay Agent Information Option (Option 82)
 *
 * Freestanding wasm32 rules:
 *   - uint8_t / uint32_t exported params (avoid signext i8)
 *   - static byte loops instead of memcpy / memset / struct copy
 *   - static scratch buffer (avoid blowing 64 KiB wasm32 stack)
 *   - no 64-bit multiplies (avoid __multi3)
 *   - IPv4 uint32_t values are in network-order integer form:
 *     (octet0 << 24) | (octet1 << 16) | (octet2 << 8) | octet3
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants from ip/bootp/defs.h and inc/ipbootp.h                   */
/* ------------------------------------------------------------------------- */

#define IPBOOTP_OPERATION_REQUEST   1u
#define IPBOOTP_OPERATION_REPLY     2u

#define IPBOOTP_MAX_HOP_COUNT       16u  /* defs.h: IPBOOTP_MAX_HOP_COUNT */
#define IPBOOTP_DEFAULT_MAX_HOPS    4u   /* RFC 1542 / Windows RRAS default */
#define IPBOOTP_DEFAULT_MIN_SECS    0u

#define IPBOOTP_FLAG_BROADCAST      0x8000u  /* defs.h: IPBOOTP_FLAG_BROADCAST */

#define IPBOOTP_SERVER_PORT         67u  /* defs.h: IPBOOTP_SERVER_PORT */
#define IPBOOTP_CLIENT_PORT         68u  /* defs.h: IPBOOTP_CLIENT_PORT */

#define MAX_MACADDR_LENGTH          16u  /* defs.h: MAX_MACADDR_LENGTH */
#define MAX_HOSTNAME_LENGTH         64u  /* defs.h: MAX_HOSTNAME_LENGTH */
#define MAX_BOOTFILENAME_LENGTH     128u /* defs.h: MAX_BOOTFILENAME_LENGTH */

#define IPBOOTP_HEADER_SIZE         236u /* sizeof(IPBOOTP_PACKET) in defs.h */
#define DHCP_COOKIE_SIZE            4u
#define DHCP_OPTIONS_OFFSET         (IPBOOTP_HEADER_SIZE + DHCP_COOKIE_SIZE)
#define MIN_PACKET_SIZE             (IPBOOTP_HEADER_SIZE + 64u) /* defs.h: 300 */
#define MAX_PACKET_SIZE             576u /* defs.h: MAX_PACKET_SIZE */

/* DHCP magic cookie bytes: 99, 83, 130, 99 (0x63, 0x82, 0x53, 0x63) */
#define DHCP_COOKIE_B0              99u
#define DHCP_COOKIE_B1              83u
#define DHCP_COOKIE_B2              130u
#define DHCP_COOKIE_B3              99u

#define DHCP_OPT_PAD                0u
#define DHCP_OPT_MESSAGE_TYPE       53u  /* defs.h: DHCP_TAG_MESSAGE_TYPE */
#define DHCP_OPT_RELAY_AGENT_INFO   82u  /* RFC 3046 Option 82 */
#define DHCP_OPT_END                255u

#define DHCP_MESSAGE_INFORM         8u   /* defs.h: DHCP_MESSAGE_INFORM */

#define OPT82_SUBOPT_CIRCUIT_ID     1u   /* RFC 3046 Section 3.1 */
#define OPT82_SUBOPT_REMOTE_ID      2u   /* RFC 3046 Section 3.2 */

/* Relay mode constants from inc/ipbootp.h */
#define IPBOOTP_RELAY_DISABLED      0u
#define IPBOOTP_RELAY_ENABLED       1u

/* Interface flags from ip/bootp/table.h */
#define ITEFLAG_BOUND               0x00000001u
#define ITEFLAG_ENABLED             0x00000002u

/* Reply delivery decisions */
#define BOOTP_DELIVER_DROP          0u
#define BOOTP_DELIVER_UNICAST       1u
#define BOOTP_DELIVER_BROADCAST     2u

/* Return / error codes */
#define BOOTP_OK                    0u
#define BOOTP_ERR_BAD_PARAM         1u
#define BOOTP_ERR_TOO_SMALL         2u
#define BOOTP_ERR_BAD_OPCODE        3u
#define BOOTP_ERR_HOPS_EXCEEDED     4u
#define BOOTP_ERR_SECS_TOO_LOW      5u
#define BOOTP_ERR_RELAY_DISABLED    6u
#define BOOTP_ERR_BAD_IF_INDEX      7u
#define BOOTP_ERR_IF_NOT_BOUND      8u
#define BOOTP_ERR_NO_COOKIE         9u
#define BOOTP_ERR_NO_SPACE          10u
#define BOOTP_ERR_NOT_FOUND         11u
#define BOOTP_ERR_TABLE_FULL        12u
#define BOOTP_ERR_MALFORMED_OPT     13u
#define BOOTP_ERR_BAD_HLEN          14u
#define BOOTP_ERR_UNKNOWN_GIADDR    15u

/* Wire offsets inside IPBOOTP_PACKET (ip/bootp/defs.h) */
#define OFF_OP                      0u
#define OFF_HTYPE                   1u
#define OFF_HLEN                    2u
#define OFF_HOPS                    3u
#define OFF_XID                     4u
#define OFF_SECS                    8u
#define OFF_FLAGS                   10u
#define OFF_CIADDR                  12u
#define OFF_YIADDR                  16u
#define OFF_SIADDR                  20u
#define OFF_GIADDR                  24u
#define OFF_CHADDR                  28u

#define IPBOOTP_MAX_SERVERS         16u
#define IPBOOTP_MAX_INTERFACES      8u
#define IPBOOTP_SCRATCH_CAP         2048u

#define INADDR_BROADCAST_BE         0xFFFFFFFFu

/* ------------------------------------------------------------------------- */
/* Internal state                                                            */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint32_t valid;
    uint32_t flags;               /* ITEFLAG_BOUND | ITEFLAG_ENABLED */
    uint32_t relay_mode;          /* IPBOOTP_RELAY_DISABLED / ENABLED */
    uint32_t max_hops;            /* 0..IPBOOTP_MAX_HOP_COUNT */
    uint32_t min_secs;            /* minimum IP_SecondsSinceBoot */
    uint32_t giaddr;              /* local interface IPv4 (network order) */
    /* Per-interface counters (inc/ipbootp.h IPBOOTP_IF_STATS + detail) */
    uint32_t requests_received;
    uint32_t requests_forwarded;
    uint32_t requests_discarded;
    uint32_t replies_received;
    uint32_t replies_forwarded;
    uint32_t replies_discarded;
    uint32_t dropped_hops;
    uint32_t dropped_secs;
    uint32_t dropped_bad_pkt;
    uint32_t send_failures;
    uint32_t arp_update_failures;
} bootp_if_t;

static uint32_t g_servers[IPBOOTP_MAX_SERVERS];
static uint32_t g_server_count = 0u;
static uint32_t g_dhcp_inform_server = 0u;
static bootp_if_t g_ifs[IPBOOTP_MAX_INTERFACES];
static uint8_t g_scratch[IPBOOTP_SCRATCH_CAP];

/* ------------------------------------------------------------------------- */
/* Freestanding byte helpers (no libc imports)                               */
/* ------------------------------------------------------------------------- */

static void bootp_zero(void *dst, uint32_t len) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static void bootp_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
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
    p[2] = (uint8_t)((v >> 8)  & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static uint32_t has_dhcp_cookie(const uint8_t *pkt, uint32_t len) {
    if (len < DHCP_OPTIONS_OFFSET) {
        return 0u;
    }
    return (pkt[IPBOOTP_HEADER_SIZE + 0u] == DHCP_COOKIE_B0 &&
            pkt[IPBOOTP_HEADER_SIZE + 1u] == DHCP_COOKIE_B1 &&
            pkt[IPBOOTP_HEADER_SIZE + 2u] == DHCP_COOKIE_B2 &&
            pkt[IPBOOTP_HEADER_SIZE + 3u] == DHCP_COOKIE_B3) ? 1u : 0u;
}

/* ------------------------------------------------------------------------- */
/* Buffer access helpers for wasm32 host                                     */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t bootp_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t bootp_get_scratch_cap(void) {
    return IPBOOTP_SCRATCH_CAP;
}

WASM_EXPORT void bootp_reset(void) {
    uint32_t i;
    g_server_count = 0u;
    g_dhcp_inform_server = 0u;
    for (i = 0u; i < IPBOOTP_MAX_SERVERS; i++) {
        g_servers[i] = 0u;
    }
    for (i = 0u; i < IPBOOTP_MAX_INTERFACES; i++) {
        bootp_zero(&g_ifs[i], (uint32_t)sizeof(bootp_if_t));
    }
    bootp_zero(g_scratch, IPBOOTP_SCRATCH_CAP);
}

/* ------------------------------------------------------------------------- */
/* Constants query                                                           */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t bootp_const_header_size(void) {
    return IPBOOTP_HEADER_SIZE;
}

WASM_EXPORT uint32_t bootp_const_max_hops(void) {
    return IPBOOTP_MAX_HOP_COUNT;
}

WASM_EXPORT uint32_t bootp_const_default_max_hops(void) {
    return IPBOOTP_DEFAULT_MAX_HOPS;
}

WASM_EXPORT uint32_t bootp_const_broadcast_flag(void) {
    return IPBOOTP_FLAG_BROADCAST;
}

/* ------------------------------------------------------------------------- */
/* Server-list forwarding table (up to 16 DHCP server IPv4s)                 */
/* Mirrors IPBOOTP_GLOBAL_CONFIG server array in inc/ipbootp.h & work.c      */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t bootp_server_clear(void) {
    uint32_t i;
    for (i = 0u; i < IPBOOTP_MAX_SERVERS; i++) {
        g_servers[i] = 0u;
    }
    g_server_count = 0u;
    return BOOTP_OK;
}

WASM_EXPORT uint32_t bootp_server_add(uint32_t ip_be) {
    uint32_t i;
    if (ip_be == 0u || ip_be == INADDR_BROADCAST_BE) {
        return BOOTP_ERR_BAD_PARAM;
    }
    for (i = 0u; i < g_server_count; i++) {
        if (g_servers[i] == ip_be) {
            return BOOTP_OK;
        }
    }
    if (g_server_count >= IPBOOTP_MAX_SERVERS) {
        return BOOTP_ERR_TABLE_FULL;
    }
    g_servers[g_server_count] = ip_be;
    g_server_count++;
    return BOOTP_OK;
}

WASM_EXPORT uint32_t bootp_server_remove(uint32_t ip_be) {
    uint32_t i, j;
    for (i = 0u; i < g_server_count; i++) {
        if (g_servers[i] == ip_be) {
            for (j = i; j + 1u < g_server_count; j++) {
                g_servers[j] = g_servers[j + 1u];
            }
            g_server_count--;
            g_servers[g_server_count] = 0u;
            return BOOTP_OK;
        }
    }
    return BOOTP_ERR_NOT_FOUND;
}

WASM_EXPORT uint32_t bootp_server_count(void) {
    return g_server_count;
}

WASM_EXPORT uint32_t bootp_server_get(uint32_t index) {
    if (index >= g_server_count) {
        return 0u;
    }
    return g_servers[index];
}

WASM_EXPORT uint32_t bootp_set_inform_server(uint32_t ip_be) {
    g_dhcp_inform_server = ip_be;
    return BOOTP_OK;
}

WASM_EXPORT uint32_t bootp_get_inform_server(void) {
    return g_dhcp_inform_server;
}

/* ------------------------------------------------------------------------- */
/* Interface configuration and stats                                         */
/* Mirrors table.c (ValidateIfConfig, CreateIfEntry) & inc/ipbootp.h         */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t bootp_if_config(
    uint32_t if_idx,
    uint32_t relay_mode,
    uint32_t max_hops,
    uint32_t min_secs,
    uint32_t giaddr_be
) {
    bootp_if_t *iface;
    if (if_idx >= IPBOOTP_MAX_INTERFACES) {
        return BOOTP_ERR_BAD_IF_INDEX;
    }
    /* table.c: ValidateIfConfig */
    if (relay_mode != IPBOOTP_RELAY_DISABLED &&
        relay_mode != IPBOOTP_RELAY_ENABLED) {
        return BOOTP_ERR_BAD_PARAM;
    }
    if (max_hops > IPBOOTP_MAX_HOP_COUNT) {
        return BOOTP_ERR_BAD_PARAM;
    }
    iface = &g_ifs[if_idx];
    iface->valid = 1u;
    iface->relay_mode = relay_mode;
    iface->max_hops = max_hops;
    iface->min_secs = min_secs;
    iface->giaddr = giaddr_be;
    iface->flags = 0u;
    if (relay_mode == IPBOOTP_RELAY_ENABLED) {
        iface->flags |= ITEFLAG_ENABLED;
    }
    if (giaddr_be != 0u) {
        iface->flags |= ITEFLAG_BOUND;
    }
    return BOOTP_OK;
}

WASM_EXPORT uint32_t bootp_if_reset_stats(uint32_t if_idx) {
    bootp_if_t *iface;
    if (if_idx >= IPBOOTP_MAX_INTERFACES) {
        return BOOTP_ERR_BAD_IF_INDEX;
    }
    iface = &g_ifs[if_idx];
    iface->requests_received = 0u;
    iface->requests_forwarded = 0u;
    iface->requests_discarded = 0u;
    iface->replies_received = 0u;
    iface->replies_forwarded = 0u;
    iface->replies_discarded = 0u;
    iface->dropped_hops = 0u;
    iface->dropped_secs = 0u;
    iface->dropped_bad_pkt = 0u;
    iface->send_failures = 0u;
    iface->arp_update_failures = 0u;
    return BOOTP_OK;
}

/*
 * Stat field IDs for bootp_if_get_stat:
 *   0: requests_received    6: dropped_hops
 *   1: requests_forwarded   7: dropped_secs
 *   2: requests_discarded   8: dropped_bad_pkt
 *   3: replies_received     9: send_failures
 *   4: replies_forwarded   10: arp_update_failures
 *   5: replies_discarded
 */
WASM_EXPORT uint32_t bootp_if_get_stat(uint32_t if_idx, uint32_t stat_id) {
    const bootp_if_t *iface;
    if (if_idx >= IPBOOTP_MAX_INTERFACES) {
        return 0u;
    }
    iface = &g_ifs[if_idx];
    switch (stat_id) {
        case 0u:  return iface->requests_received;
        case 1u:  return iface->requests_forwarded;
        case 2u:  return iface->requests_discarded;
        case 3u:  return iface->replies_received;
        case 4u:  return iface->replies_forwarded;
        case 5u:  return iface->replies_discarded;
        case 6u:  return iface->dropped_hops;
        case 7u:  return iface->dropped_secs;
        case 8u:  return iface->dropped_bad_pkt;
        case 9u:  return iface->send_failures;
        case 10u: return iface->arp_update_failures;
        default:  return 0u;
    }
}

WASM_EXPORT uint32_t bootp_if_find_by_giaddr(uint32_t giaddr_be) {
    uint32_t i;
    if (giaddr_be == 0u) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i < IPBOOTP_MAX_INTERFACES; i++) {
        if (g_ifs[i].valid &&
            (g_ifs[i].flags & ITEFLAG_BOUND) &&
            g_ifs[i].giaddr == giaddr_be) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

/* ------------------------------------------------------------------------- */
/* RFC 1542 validation and packet inspection                                 */
/* Mirrors work.c ProcessSocket / ProcessRequest                             */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t bootp_is_dhcp_inform(uint32_t pkt_ptr, uint32_t pkt_len) {
    const uint8_t *pkt = (const uint8_t *)(uintptr_t)pkt_ptr;
    uint32_t off;
    if (pkt == 0 || pkt_len < DHCP_OPTIONS_OFFSET + 3u) {
        return 0u;
    }
    if (!has_dhcp_cookie(pkt, pkt_len)) {
        return 0u;
    }
    /* Match work.c fast path (first option after cookie) and full scan. */
    off = DHCP_OPTIONS_OFFSET;
    while (off < pkt_len) {
        uint8_t tag = pkt[off];
        if (tag == DHCP_OPT_END) {
            break;
        }
        if (tag == DHCP_OPT_PAD) {
            off++;
            continue;
        }
        if (off + 1u >= pkt_len) {
            break;
        }
        {
            uint32_t olen = (uint32_t)pkt[off + 1u];
            if (off + 2u + olen > pkt_len) {
                break;
            }
            if (tag == DHCP_OPT_MESSAGE_TYPE && olen == 1u) {
                return (pkt[off + 2u] == DHCP_MESSAGE_INFORM) ? 1u : 0u;
            }
            off += 2u + olen;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t bootp_validate_packet(
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t max_hops,
    uint32_t min_secs
) {
    const uint8_t *pkt = (const uint8_t *)(uintptr_t)pkt_ptr;
    uint32_t op, hlen, hops, secs;

    if (pkt == 0) {
        return BOOTP_ERR_BAD_PARAM;
    }
    if (pkt_len < IPBOOTP_HEADER_SIZE) {
        return BOOTP_ERR_TOO_SMALL;
    }
    op = (uint32_t)pkt[OFF_OP];
    if (op != IPBOOTP_OPERATION_REQUEST && op != IPBOOTP_OPERATION_REPLY) {
        return BOOTP_ERR_BAD_OPCODE;
    }
    hlen = (uint32_t)pkt[OFF_HLEN];
    if (hlen > MAX_MACADDR_LENGTH) {
        return BOOTP_ERR_BAD_HLEN;
    }
    if (op == IPBOOTP_OPERATION_REQUEST) {
        hops = (uint32_t)pkt[OFF_HOPS];
        if (hops > IPBOOTP_MAX_HOP_COUNT || hops > max_hops) {
            return BOOTP_ERR_HOPS_EXCEEDED;
        }
        secs = read_be16(&pkt[OFF_SECS]);
        if (secs < min_secs) {
            return BOOTP_ERR_SECS_TOO_LOW;
        }
    }
    return BOOTP_OK;
}

/*
 * Process an incoming BOOTREQUEST on interface if_idx.
 * Mirrors work.c ProcessRequest:
 *   1. Validates length, op == BOOTREQUEST, hlen <= 16.
 *   2. Checks relay_mode == ENABLED and interface is bound.
 *   3. Checks hops <= IPBOOTP_MAX_HOP_COUNT and hops <= iface->max_hops.
 *   4. Checks secs >= iface->min_secs.
 *   5. Increments hops by 1.
 *   6. Sets giaddr to iface->giaddr if giaddr == 0.
 *   7. Updates per-interface stats.
 */
WASM_EXPORT uint32_t bootp_relay_request(uint32_t if_idx, uint32_t pkt_ptr, uint32_t pkt_len) {
    uint8_t *pkt = (uint8_t *)(uintptr_t)pkt_ptr;
    bootp_if_t *iface;
    uint32_t rc;

    if (if_idx >= IPBOOTP_MAX_INTERFACES) {
        return BOOTP_ERR_BAD_IF_INDEX;
    }
    iface = &g_ifs[if_idx];
    if (pkt == 0) {
        iface->dropped_bad_pkt++;
        return BOOTP_ERR_BAD_PARAM;
    }
    if (pkt_len < IPBOOTP_HEADER_SIZE) {
        iface->dropped_bad_pkt++;
        return BOOTP_ERR_TOO_SMALL;
    }
    if ((uint32_t)pkt[OFF_OP] != IPBOOTP_OPERATION_REQUEST) {
        iface->dropped_bad_pkt++;
        return BOOTP_ERR_BAD_OPCODE;
    }
    if ((uint32_t)pkt[OFF_HLEN] > MAX_MACADDR_LENGTH) {
        iface->dropped_bad_pkt++;
        return BOOTP_ERR_BAD_HLEN;
    }

    iface->requests_received++;

    if (!iface->valid || !(iface->flags & ITEFLAG_BOUND)) {
        iface->requests_discarded++;
        return BOOTP_ERR_IF_NOT_BOUND;
    }
    if (iface->relay_mode == IPBOOTP_RELAY_DISABLED) {
        iface->requests_discarded++;
        return BOOTP_ERR_RELAY_DISABLED;
    }

    rc = bootp_validate_packet(pkt_ptr, pkt_len, iface->max_hops, iface->min_secs);
    if (rc == BOOTP_ERR_HOPS_EXCEEDED) {
        iface->dropped_hops++;
        iface->requests_discarded++;
        return rc;
    }
    if (rc == BOOTP_ERR_SECS_TOO_LOW) {
        iface->dropped_secs++;
        iface->requests_discarded++;
        return rc;
    }
    if (rc != BOOTP_OK) {
        iface->dropped_bad_pkt++;
        iface->requests_discarded++;
        return rc;
    }

    /* Increment hop count (work.c: ++pibp->IP_HopCount) */
    pkt[OFF_HOPS] = (uint8_t)((uint32_t)pkt[OFF_HOPS] + 1u);

    /* Set giaddr only if currently zero (RFC 1542 / work.c) */
    if (read_be32(&pkt[OFF_GIADDR]) == 0u) {
        write_be32(&pkt[OFF_GIADDR], iface->giaddr);
    }

    iface->requests_forwarded++;
    return BOOTP_OK;
}

/*
 * Broadcast-flag (0x8000) decision helper for client reply delivery.
 * Mirrors work.c ProcessReply:
 *   if ((flags & 0x8000) != 0 || yiaddr == 0) -> BROADCAST (0xFFFFFFFF)
 *   else -> UNICAST (yiaddr)
 */
WASM_EXPORT uint32_t bootp_reply_delivery_mode(uint32_t flags_be16, uint32_t yiaddr_be) {
    if ((flags_be16 & IPBOOTP_FLAG_BROADCAST) != 0u || yiaddr_be == 0u) {
        return BOOTP_DELIVER_BROADCAST;
    }
    return BOOTP_DELIVER_UNICAST;
}

WASM_EXPORT uint32_t bootp_reply_dest_ip(uint32_t pkt_ptr, uint32_t pkt_len) {
    const uint8_t *pkt = (const uint8_t *)(uintptr_t)pkt_ptr;
    uint32_t flags, yiaddr;
    if (pkt == 0 || pkt_len < IPBOOTP_HEADER_SIZE) {
        return 0u;
    }
    flags = read_be16(&pkt[OFF_FLAGS]);
    yiaddr = read_be32(&pkt[OFF_YIADDR]);
    if (bootp_reply_delivery_mode(flags, yiaddr) == BOOTP_DELIVER_BROADCAST) {
        return INADDR_BROADCAST_BE;
    }
    return yiaddr;
}

/*
 * Process an incoming BOOTREPLY on interface in_if_idx.
 * Looks up the outgoing interface matching giaddr (work.c GetIfByAddress)
 * and updates per-interface reply statistics.
 * Returns BOOTP_DELIVER_UNICAST, BOOTP_DELIVER_BROADCAST, or 0 on drop.
 */
WASM_EXPORT uint32_t bootp_relay_reply(
    uint32_t in_if_idx,
    uint32_t pkt_ptr,
    uint32_t pkt_len
) {
    const uint8_t *pkt = (const uint8_t *)(uintptr_t)pkt_ptr;
    bootp_if_t *if_in;
    bootp_if_t *if_out;
    uint32_t giaddr, out_idx, flags, yiaddr;

    if (in_if_idx >= IPBOOTP_MAX_INTERFACES) {
        return BOOTP_DELIVER_DROP;
    }
    if_in = &g_ifs[in_if_idx];
    if (pkt == 0 || pkt_len < IPBOOTP_HEADER_SIZE) {
        if_in->dropped_bad_pkt++;
        return BOOTP_DELIVER_DROP;
    }
    if ((uint32_t)pkt[OFF_OP] != IPBOOTP_OPERATION_REPLY) {
        if_in->dropped_bad_pkt++;
        return BOOTP_DELIVER_DROP;
    }

    if_in->replies_received++;

    if (!if_in->valid || if_in->relay_mode == IPBOOTP_RELAY_DISABLED) {
        if_in->replies_discarded++;
        return BOOTP_DELIVER_DROP;
    }

    giaddr = read_be32(&pkt[OFF_GIADDR]);
    out_idx = bootp_if_find_by_giaddr(giaddr);
    if (out_idx == 0xFFFFFFFFu) {
        if_in->replies_discarded++;
        return BOOTP_DELIVER_DROP;
    }

    if_out = &g_ifs[out_idx];
    if (if_out->relay_mode == IPBOOTP_RELAY_DISABLED) {
        if_in->replies_discarded++;
        return BOOTP_DELIVER_DROP;
    }

    if_out->replies_forwarded++;
    flags = read_be16(&pkt[OFF_FLAGS]);
    yiaddr = read_be32(&pkt[OFF_YIADDR]);
    return bootp_reply_delivery_mode(flags, yiaddr);
}

/* ------------------------------------------------------------------------- */
/* RFC 3046 Option 82 (DHCP Relay Agent Information) codec                   */
/* Suboption 1: Agent Circuit ID                                             */
/* Suboption 2: Agent Remote ID                                              */
/* ------------------------------------------------------------------------- */

/*
 * Locate Option 82 in DHCP options field.
 * Writes option start offset into *out_off and total option length (2 + len)
 * into *out_total. Returns 1 if found, 0 if not found, 0xFFFFFFFF if malformed.
 */
static uint32_t find_option82(
    const uint8_t *pkt,
    uint32_t pkt_len,
    uint32_t *out_off,
    uint32_t *out_total,
    uint32_t *out_end_off
) {
    uint32_t off;
    uint32_t found = 0u;

    if (!has_dhcp_cookie(pkt, pkt_len)) {
        return 0xFFFFFFFFu;
    }

    off = DHCP_OPTIONS_OFFSET;
    *out_end_off = pkt_len;

    while (off < pkt_len) {
        uint8_t tag = pkt[off];
        if (tag == DHCP_OPT_END) {
            *out_end_off = off;
            return found;
        }
        if (tag == DHCP_OPT_PAD) {
            off++;
            continue;
        }
        if (off + 1u >= pkt_len) {
            return 0xFFFFFFFFu;
        }
        {
            uint32_t olen = (uint32_t)pkt[off + 1u];
            uint32_t total = 2u + olen;
            if (off + total > pkt_len) {
                return 0xFFFFFFFFu;
            }
            if (tag == DHCP_OPT_RELAY_AGENT_INFO) {
                *out_off = off;
                *out_total = total;
                found = 1u;
            }
            off += total;
        }
    }
    return found;
}

/*
 * Strip Option 82 from packet in place.
 * Returns new packet length (or 0 if malformed / invalid args).
 * If Option 82 is absent, returns pkt_len unchanged.
 */
WASM_EXPORT uint32_t bootp_opt82_strip(uint32_t pkt_ptr, uint32_t pkt_len) {
    uint8_t *pkt = (uint8_t *)(uintptr_t)pkt_ptr;
    uint32_t opt_off = 0u;
    uint32_t opt_total = 0u;
    uint32_t end_off = 0u;
    uint32_t found;
    uint32_t i;

    if (pkt == 0 || pkt_len < DHCP_OPTIONS_OFFSET) {
        return 0u;
    }
    found = find_option82(pkt, pkt_len, &opt_off, &opt_total, &end_off);
    if (found == 0xFFFFFFFFu) {
        return 0u;
    }
    if (found == 0u) {
        return pkt_len;
    }

    /* Shift bytes after Option 82 down over it. */
    for (i = opt_off + opt_total; i < pkt_len; i++) {
        pkt[i - opt_total] = pkt[i];
    }
    /* Zero trailing freed bytes. */
    for (i = pkt_len - opt_total; i < pkt_len; i++) {
        pkt[i] = 0u;
    }
    return pkt_len - opt_total;
}

/*
 * Encode Option 82 with Circuit-ID (subopt 1) and/or Remote-ID (subopt 2).
 * If Option 82 already exists, it is replaced cleanly before inserting.
 * Inserts before DHCP_OPT_END (0xFF) and appends DHCP_OPT_END.
 * Returns new packet length on success, or 0 on error (insufficient cap,
 * malformed options, missing cookie, or payload > 255 bytes).
 */
WASM_EXPORT uint32_t bootp_opt82_encode(
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t pkt_cap,
    uint32_t circuit_ptr,
    uint32_t circuit_len,
    uint32_t remote_ptr,
    uint32_t remote_len
) {
    uint8_t *pkt = (uint8_t *)(uintptr_t)pkt_ptr;
    const uint8_t *circuit = (const uint8_t *)(uintptr_t)circuit_ptr;
    const uint8_t *remote = (const uint8_t *)(uintptr_t)remote_ptr;
    uint32_t val_len = 0u;
    uint32_t opt_off = 0u;
    uint32_t opt_total = 0u;
    uint32_t end_off = 0u;
    uint32_t found;
    uint32_t pos;
    uint32_t new_len;

    if (pkt == 0 || pkt_len < DHCP_OPTIONS_OFFSET || pkt_cap < pkt_len) {
        return 0u;
    }
    if ((circuit_len > 0u && circuit == 0) ||
        (remote_len > 0u && remote == 0)) {
        return 0u;
    }
    if (circuit_len == 0u && remote_len == 0u) {
        return pkt_len;
    }
    if (circuit_len > 0u) {
        if (circuit_len > 253u) {
            return 0u;
        }
        val_len += 2u + circuit_len;
    }
    if (remote_len > 0u) {
        if (remote_len > 253u) {
            return 0u;
        }
        val_len += 2u + remote_len;
    }
    if (val_len > 255u) {
        return 0u;
    }

    found = find_option82(pkt, pkt_len, &opt_off, &opt_total, &end_off);
    if (found == 0xFFFFFFFFu) {
        return 0u;
    }
    if (found == 1u) {
        uint32_t stripped = bootp_opt82_strip(pkt_ptr, pkt_len);
        if (stripped == 0u) {
            return 0u;
        }
        pkt_len = stripped;
        found = find_option82(pkt, pkt_len, &opt_off, &opt_total, &end_off);
        if (found == 0xFFFFFFFFu) {
            return 0u;
        }
    }

    /* RFC 3046 recommends inserting Option 82 right before END (0xFF). */
    pos = end_off;
    new_len = pos + 2u + val_len + 1u; /* tag + len + value + END */
    if (new_len > pkt_cap) {
        return 0u;
    }

    pkt[pos++] = (uint8_t)DHCP_OPT_RELAY_AGENT_INFO;
    pkt[pos++] = (uint8_t)val_len;

    if (circuit_len > 0u) {
        pkt[pos++] = (uint8_t)OPT82_SUBOPT_CIRCUIT_ID;
        pkt[pos++] = (uint8_t)circuit_len;
        bootp_copy(&pkt[pos], circuit, circuit_len);
        pos += circuit_len;
    }
    if (remote_len > 0u) {
        pkt[pos++] = (uint8_t)OPT82_SUBOPT_REMOTE_ID;
        pkt[pos++] = (uint8_t)remote_len;
        bootp_copy(&pkt[pos], remote, remote_len);
        pos += remote_len;
    }
    pkt[pos++] = (uint8_t)DHCP_OPT_END;

    return pos;
}

/*
 * Decode a specific suboption (1 = Circuit-ID, 2 = Remote-ID) from Option 82.
 * Copies up to out_cap bytes into out_ptr (if out_ptr != 0 and out_cap > 0).
 * Returns the suboption length on success, or 0xFFFFFFFF if not found / malformed.
 */
WASM_EXPORT uint32_t bootp_opt82_decode_subopt(
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t subopt_code,
    uint32_t out_ptr,
    uint32_t out_cap
) {
    const uint8_t *pkt = (const uint8_t *)(uintptr_t)pkt_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t opt_off = 0u;
    uint32_t opt_total = 0u;
    uint32_t end_off = 0u;
    uint32_t found;
    uint32_t cur;
    uint32_t limit;

    if (pkt == 0 || pkt_len < DHCP_OPTIONS_OFFSET) {
        return 0xFFFFFFFFu;
    }
    found = find_option82(pkt, pkt_len, &opt_off, &opt_total, &end_off);
    if (found != 1u) {
        return 0xFFFFFFFFu;
    }

    cur = opt_off + 2u;
    limit = opt_off + opt_total;
    while (cur < limit) {
        uint8_t scode = pkt[cur];
        uint32_t slen;
        if (cur + 1u >= limit) {
            return 0xFFFFFFFFu;
        }
        slen = (uint32_t)pkt[cur + 1u];
        if (cur + 2u + slen > limit) {
            return 0xFFFFFFFFu;
        }
        if ((uint32_t)scode == subopt_code) {
            if (out != 0 && out_cap > 0u) {
                uint32_t copy_len = (slen < out_cap) ? slen : out_cap;
                bootp_copy(out, &pkt[cur + 2u], copy_len);
            }
            return slen;
        }
        cur += 2u + slen;
    }

    return 0xFFFFFFFFu;
}
