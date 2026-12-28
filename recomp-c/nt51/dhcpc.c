/*
 * NT 5.1 (Windows XP SP1) DHCP Client APIPA/AutoNet, media-sense, and
 * message helper core (freestanding C->WASM).
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/net/dhcp/:
 *   client/dhcp/autonet.c     GrandHashing, DhcpPerformIPAutoconfiguration
 *   client/dhcp/mediasns.c    ProcessMediaConnectEvent
 *   client/dhcp/dhcpmsg.c     SendDhcpMessage, DHCP_MIN_SEND_RECV_PK_SIZE
 *   client/inc/dhcpdef.h      DHCP_CONTEXT, DHCP_IPAUTOCONFIGURATION_CONTEXT,
 *                             state flags, retry/backoff/APIPA constants
 *   inc/dhcp.h                DHCP_MESSAGE, DHCP_DISCOVER_MESSAGE..INFORM,
 *                             OPTION_*, DHCP_CLIENT_PORT, DHCP_SERVR_PORT,
 *                             DHCP_MAGIC_COOKIE_BYTE1..4
 *
 * Freestanding wasm32 rules:
 *   - uint8_t / uint32_t exported params only (no signext i8)
 *   - static byte loops instead of memcpy / memset / struct copy
 *   - static buffers (64 KiB wasm32 stack)
 *   - no 64-bit multiplies (avoid __multi3)
 *   - IPv4 uint32_t values use host-readable big-endian integer order:
 *     (octet0 << 24) | (octet1 << 16) | (octet2 << 8) | octet3
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants (client/inc/dhcpdef.h, client/dhcp/autonet.c, inc/dhcp.h) */
/* ------------------------------------------------------------------------- */

/* IP autoconfiguration (APIPA) defaults: client/inc/dhcpdef.h */
#define DHCP_IPAUTOCONFIG_DEFAULT_SUBNET    0xA9FE0000u /* 169.254.0.0   */
#define DHCP_IPAUTOCONFIG_DEFAULT_MASK      0xFFFF0000u /* 255.255.0.0   */
#define DHCP_RESERVED_AUTOCFG_SUBNET        0xA9FEFF00u /* 169.254.255.0 */
#define DHCP_RESERVED_AUTOCFG_MASK          0xFFFFFF00u /* 255.255.255.0 */
#define DHCP_RESERVED_AUTOCFG_FLAG          1u
#define DHCP_IPAUTOCONFIG_ATTEMPTS          10u /* autonet.c */
#define DHCP_SELF_DEFAULT_METRIC            3u  /* dhcpdef.h */

/* Retry and backoff timing constants: client/inc/dhcpdef.h */
#define ADDRESS_ALLOCATION_RETRY            300u
#define EASYNET_ALLOCATION_RETRY            300u
#define RENEWAL_RETRY                       600u
#define ADDRESS_CONFLICT_RETRY              10u
#define DHCP_MAX_RETRIES                    4u
#define DHCP_ACCEPT_RETRIES                 2u
#define DHCP_MAX_RENEW_RETRIES              3u
#define DHCP_DEFAULT_INFORM_SEPARATION      60u
#define DHCP_EXPO_DELAY                     4u
#define WAIT_FOR_RESPONSE_TIME              5u
#define MAX_RETRY_TIME                      3600u
#define MIN_SLEEP_TIME                      5u
#define DHCP_MINIMUM_LEASE                  3600u

/* Ports and flags: inc/dhcp.h */
#define DHCP_CLIENT_PORT                    68u
#define DHCP_SERVR_PORT                     67u
#define DHCP_BROADCAST                      0x8000u
#define DHCP_NO_BROADCAST                   0x0000u
#define DHCP_MBIT                           0x4000u

/* Operations: inc/dhcp.h */
#define BOOT_REQUEST                        1u
#define BOOT_REPLY                          2u

/* Message types: inc/dhcp.h */
#define DHCP_DISCOVER_MESSAGE               1u
#define DHCP_OFFER_MESSAGE                  2u
#define DHCP_REQUEST_MESSAGE                3u
#define DHCP_DECLINE_MESSAGE                4u
#define DHCP_ACK_MESSAGE                    5u
#define DHCP_NACK_MESSAGE                   6u
#define DHCP_RELEASE_MESSAGE                7u
#define DHCP_INFORM_MESSAGE                 8u

/* Magic cookie bytes: inc/dhcp.h */
#define DHCP_MAGIC_COOKIE_BYTE1             99u
#define DHCP_MAGIC_COOKIE_BYTE2             130u
#define DHCP_MAGIC_COOKIE_BYTE3             83u
#define DHCP_MAGIC_COOKIE_BYTE4             99u

/* Wire sizes: inc/dhcp.h */
#define DHCP_MESSAGE_FIXED_PART_SIZE        236u
#define DHCP_COOKIE_SIZE                    4u
#define DHCP_OPTIONS_OFFSET                 (DHCP_MESSAGE_FIXED_PART_SIZE + DHCP_COOKIE_SIZE)
#define DHCP_MIN_SEND_RECV_PK_SIZE          (DHCP_MESSAGE_FIXED_PART_SIZE + 64u) /* 300 */
#define DHCP_MESSAGE_SIZE                   576u
#define DHCP_SEND_MESSAGE_SIZE              1024u

/* DHCP options: inc/dhcp.h */
#define OPTION_PAD                          0u
#define OPTION_SUBNET_MASK                  1u
#define OPTION_ROUTER_ADDRESS               3u
#define OPTION_DOMAIN_NAME_SERVERS          6u
#define OPTION_HOST_NAME                    12u
#define OPTION_DOMAIN_NAME                  15u
#define OPTION_BROADCAST_ADDRESS            28u
#define OPTION_REQUESTED_ADDRESS            50u
#define OPTION_LEASE_TIME                   51u
#define OPTION_OK_TO_OVERLAY                52u
#define OPTION_MESSAGE_TYPE                 53u
#define OPTION_SERVER_IDENTIFIER            54u
#define OPTION_PARAMETER_REQUEST_LIST       55u
#define OPTION_MESSAGE                      56u
#define OPTION_MESSAGE_LENGTH               57u
#define OPTION_RENEWAL_TIME                 58u
#define OPTION_REBIND_TIME                  59u
#define OPTION_CLIENT_CLASS_INFO            60u
#define OPTION_CLIENT_ID                    61u
#define OPTION_IETF_AUTOCONF                116u
#define OPTION_MSFT_AUTOCONF                251u
#define OPTION_END                          255u

/* DHCP_MESSAGE wire offsets */
#define OFF_OP                              0u
#define OFF_HTYPE                           1u
#define OFF_HLEN                            2u
#define OFF_HOPS                            3u
#define OFF_XID                             4u
#define OFF_SECS                            8u
#define OFF_FLAGS                           10u
#define OFF_CIADDR                          12u
#define OFF_YIADDR                          16u
#define OFF_SIADDR                          20u
#define OFF_GIADDR                          24u
#define OFF_CHADDR                          28u

/* Media states from DHCP_CONTEXT.State.MediaState (dhcpdef.h) */
#define DHCPC_MEDIA_CONNECTED               0u
#define DHCPC_MEDIA_RECONNECTED             1u
#define DHCPC_MEDIA_DISCONNECTED            2u
#define DHCPC_MEDIA_UNBOUND                 3u

/* Media events (mediasns.c) */
#define DHCPC_EVENT_MEDIA_CONNECT           1u
#define DHCPC_EVENT_BIND_ADAPTER            2u
#define DHCPC_EVENT_MEDIA_DISCONNECT        3u
#define DHCPC_EVENT_UNBIND_ADAPTER          4u

/* Gateway reachability status (mediasns.c) */
#define DHCPC_GW_UNREACHABLE                0u
#define DHCPC_GW_REACHABLE                  1u
#define DHCPC_GW_REQUEST_CANCELLED          2u

/* Renewal function IDs (mediasns.c) */
#define DHCPC_RENEW_NONE                    0u
#define DHCPC_RENEW_REOBTAIN_INITIAL        1u
#define DHCPC_RENEW_RERENEW                 2u

/* Lease state codes */
#define DHCPC_LEASE_INIT                    0u
#define DHCPC_LEASE_BOUND                   1u
#define DHCPC_LEASE_RENEWING                2u
#define DHCPC_LEASE_REBINDING               3u
#define DHCPC_LEASE_EXPIRED                 4u
#define DHCPC_LEASE_AUTONET                 5u

/* Return codes */
#define DHCPC_OK                            0u
#define DHCPC_ERR_INVALID_PARAM             87u   /* ERROR_INVALID_PARAMETER */
#define DHCPC_ERR_NOT_FOUND                 1168u /* ERROR_NOT_FOUND */
#define DHCPC_ERR_NO_SPACE                  111u  /* ERROR_BUFFER_OVERFLOW */
#define DHCPC_ERR_CONFLICT                  4111u /* conflict sentinel */
#define DHCPC_ERR_DISABLED                  50u   /* ERROR_NOT_SUPPORTED */

#define INADDR_BROADCAST_BE                 0xFFFFFFFFu

/* Limits */
#define DHCPC_MAX_HWADDR                    16u
#define DHCPC_MAX_CONFLICTS                 16u
#define DHCPC_MAX_CONTEXTS                  8u
#define DHCPC_PKT_CAP                       1024u

/* ------------------------------------------------------------------------- */
/* Static structures (mirrors DHCP_CONTEXT and DHCP_IPAUTOCONFIGURATION_CONTEXT) */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint32_t address;
    uint32_t subnet;
    uint32_t mask;
    uint32_t seed;
} dhc_autonet_t;

typedef struct {
    uint32_t plumbed;
    uint32_t server_reached;
    uint32_t autonet_enabled;
    uint32_t has_been_looked;
    uint32_t dhcp_enabled;
    uint32_t auto_mode;
    uint32_t media_state;
    uint32_t mdhcp;
    uint32_t power_resumed;
    uint32_t fallback;
} dhc_state_t;

typedef struct {
    uint32_t in_use;
    uint32_t hw_len;
    uint8_t  hw_addr[DHCPC_MAX_HWADDR];
    uint32_t ip_addr;
    uint32_t subnet_mask;
    uint32_t server_addr;
    uint32_t conflict_addr;
    uint32_t lease;
    uint32_t lease_obtained;
    uint32_t t1_time;
    uint32_t t2_time;
    uint32_t lease_expires;
    uint32_t last_xid;
    uint32_t renewal_fn;
    uint32_t wakeup_delay;
    uint32_t gw_status;
    dhc_autonet_t autonet;
    dhc_state_t   state;
} dhc_context_t;

typedef struct {
    uint32_t autonet_attempts;
    uint32_t autonet_reserved_skips;
    uint32_t autonet_conflicts;
    uint32_t autonet_successes;
    uint32_t autonet_giveups;
    uint32_t media_connects;
    uint32_t media_disconnects;
    uint32_t media_gw_reachable_skips;
    uint32_t tx_messages;
    uint32_t tx_broadcasts;
    uint32_t tx_unicasts;
    uint32_t opt_lookups;
    uint32_t lease_renew_transitions;
    uint32_t lease_rebind_transitions;
    uint32_t lease_expire_transitions;
} dhc_stats_t;

static dhc_context_t g_ctx[DHCPC_MAX_CONTEXTS];
static uint32_t g_conflicts[DHCPC_MAX_CONFLICTS];
static uint32_t g_conflict_count;
static uint8_t  g_pkt[DHCPC_PKT_CAP];
static uint32_t g_pkt_len;
static uint32_t g_xid_seed;
static dhc_stats_t g_stats;

/* ------------------------------------------------------------------------- */
/* Freestanding byte/endian helpers (no memcpy/memset/64-bit ops)            */
/* ------------------------------------------------------------------------- */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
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

static uint32_t lcg_next(uint32_t *seed) {
    /* Exact LCG multiplier/increment from autonet.c GrandHashing() */
    *seed = (*seed) * 1103515245u + 12345u;
    return *seed;
}

static uint32_t valid_ctx(uint32_t idx) {
    return idx < DHCPC_MAX_CONTEXTS;
}

static void init_single_ctx(dhc_context_t *c) {
    uint32_t i;
    zero_bytes((uint8_t *)c, (uint32_t)sizeof(dhc_context_t));
    for (i = 0; i < DHCPC_MAX_HWADDR; i++) {
        c->hw_addr[i] = 0u;
    }
    c->autonet.subnet = DHCP_IPAUTOCONFIG_DEFAULT_SUBNET;
    c->autonet.mask   = DHCP_IPAUTOCONFIG_DEFAULT_MASK;
    c->state.dhcp_enabled = 1u;
    c->state.autonet_enabled = 1u;
    c->state.media_state = DHCPC_MEDIA_CONNECTED;
}

static uint32_t is_reserved_autonet(uint32_t addr) {
    /* autonet.c + dhcpdef.h: 169.254.255.0 / 255.255.255.0 */
    if (!DHCP_RESERVED_AUTOCFG_FLAG) {
        return 0u;
    }
    return (addr & DHCP_RESERVED_AUTOCFG_MASK) == DHCP_RESERVED_AUTOCFG_SUBNET;
}

static uint32_t is_conflict_addr(uint32_t addr) {
    uint32_t i;
    for (i = 0; i < g_conflict_count; i++) {
        if (g_conflicts[i] == addr) {
            return 1u;
        }
    }
    return 0u;
}

/*
 * Exact port of GrandHashing() from client/dhcp/autonet.c.
 */
static uint32_t grand_hashing(
    const uint8_t *hw_addr,
    uint32_t hw_len,
    uint32_t *seed,
    uint32_t mask,
    uint32_t subnet
) {
    uint32_t i;
    uint32_t hash;
    uint32_t shift;

    for (i = 0; i < hw_len; i++) {
        *seed += (uint32_t)hw_addr[i];
    }

    hash = (lcg_next(seed) >> 16) << 16;
    hash += lcg_next(seed) >> 16;

    shift = hash % 4u;
    for (i = 0; i < hw_len; i++) {
        hash += ((uint32_t)hw_addr[i]) << (8u * shift);
        shift = (shift + 1u) % 4u;
    }

    return (hash & ~mask) | subnet;
}

/* ------------------------------------------------------------------------- */
/* Initialization and buffer access                                          */
/* ------------------------------------------------------------------------- */

WASM_EXPORT void dhcpc_reset(void) {
    uint32_t i;
    for (i = 0; i < DHCPC_MAX_CONTEXTS; i++) {
        init_single_ctx(&g_ctx[i]);
    }
    for (i = 0; i < DHCPC_MAX_CONFLICTS; i++) {
        g_conflicts[i] = 0u;
    }
    g_conflict_count = 0u;
    zero_bytes(g_pkt, DHCPC_PKT_CAP);
    g_pkt_len = 0u;
    g_xid_seed = 0x51A7C0DEu;
    zero_bytes((uint8_t *)&g_stats, (uint32_t)sizeof(dhc_stats_t));
}

WASM_EXPORT uint32_t dhcpc_get_pkt_ptr(void) {
    return (uint32_t)(uintptr_t)g_pkt;
}

WASM_EXPORT uint32_t dhcpc_get_pkt_cap(void) {
    return DHCPC_PKT_CAP;
}

WASM_EXPORT uint32_t dhcpc_get_pkt_len(void) {
    return g_pkt_len;
}

WASM_EXPORT uint32_t dhcpc_set_pkt_len(uint32_t len) {
    if (len > DHCPC_PKT_CAP) {
        return DHCPC_ERR_NO_SPACE;
    }
    g_pkt_len = len;
    return DHCPC_OK;
}

/* ------------------------------------------------------------------------- */
/* Context setup                                                             */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t dhcpc_ctx_init(uint32_t idx, uint32_t seed, uint32_t hw_len) {
    dhc_context_t *c;
    if (!valid_ctx(idx) || hw_len > DHCPC_MAX_HWADDR) {
        return DHCPC_ERR_INVALID_PARAM;
    }
    c = &g_ctx[idx];
    init_single_ctx(c);
    c->in_use = 1u;
    c->hw_len = hw_len;
    c->autonet.seed = seed;
    return DHCPC_OK;
}

WASM_EXPORT uint32_t dhcpc_ctx_set_hw_byte(uint32_t idx, uint32_t pos, uint8_t b) {
    if (!valid_ctx(idx) || pos >= DHCPC_MAX_HWADDR) {
        return DHCPC_ERR_INVALID_PARAM;
    }
    g_ctx[idx].hw_addr[pos] = b;
    return DHCPC_OK;
}

WASM_EXPORT uint32_t dhcpc_ctx_set_flags(
    uint32_t idx,
    uint32_t dhcp_enabled,
    uint32_t autonet_enabled,
    uint32_t fallback,
    uint32_t plumbed
) {
    dhc_context_t *c;
    if (!valid_ctx(idx)) {
        return DHCPC_ERR_INVALID_PARAM;
    }
    c = &g_ctx[idx];
    c->state.dhcp_enabled = dhcp_enabled ? 1u : 0u;
    c->state.autonet_enabled = autonet_enabled ? 1u : 0u;
    c->state.fallback = fallback ? 1u : 0u;
    c->state.plumbed = plumbed ? 1u : 0u;
    return DHCPC_OK;
}

WASM_EXPORT uint32_t dhcpc_ctx_get_ip(uint32_t idx) {
    return valid_ctx(idx) ? g_ctx[idx].ip_addr : 0u;
}

WASM_EXPORT uint32_t dhcpc_ctx_get_mask(uint32_t idx) {
    return valid_ctx(idx) ? g_ctx[idx].subnet_mask : 0u;
}

WASM_EXPORT uint32_t dhcpc_ctx_get_seed(uint32_t idx) {
    return valid_ctx(idx) ? g_ctx[idx].autonet.seed : 0u;
}

WASM_EXPORT uint32_t dhcpc_ctx_get_media_state(uint32_t idx) {
    return valid_ctx(idx) ? g_ctx[idx].state.media_state : DHCPC_MEDIA_UNBOUND;
}

WASM_EXPORT uint32_t dhcpc_ctx_get_renewal_fn(uint32_t idx) {
    return valid_ctx(idx) ? g_ctx[idx].renewal_fn : DHCPC_RENEW_NONE;
}

WASM_EXPORT uint32_t dhcpc_ctx_get_wakeup_delay(uint32_t idx) {
    return valid_ctx(idx) ? g_ctx[idx].wakeup_delay : 0u;
}

WASM_EXPORT uint32_t dhcpc_ctx_get_state_bits(uint32_t idx) {
    const dhc_state_t *s;
    if (!valid_ctx(idx)) {
        return 0u;
    }
    s = &g_ctx[idx].state;
    return (s->plumbed        << 0) |
           (s->server_reached << 1) |
           (s->autonet_enabled<< 2) |
           (s->has_been_looked<< 3) |
           (s->dhcp_enabled   << 4) |
           (s->auto_mode      << 5) |
           ((s->media_state & 3u) << 6) |
           (s->mdhcp          << 8) |
           (s->power_resumed  << 9) |
           (s->fallback       << 10);
}

/* ------------------------------------------------------------------------- */
/* APIPA / AutoNet (client/dhcp/autonet.c)                                   */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t dhcpc_is_reserved_autonet(uint32_t addr) {
    return is_reserved_autonet(addr);
}

WASM_EXPORT uint32_t dhcpc_conflict_clear(void) {
    uint32_t i;
    for (i = 0; i < DHCPC_MAX_CONFLICTS; i++) {
        g_conflicts[i] = 0u;
    }
    g_conflict_count = 0u;
    return DHCPC_OK;
}

WASM_EXPORT uint32_t dhcpc_conflict_add(uint32_t addr) {
    if (g_conflict_count >= DHCPC_MAX_CONFLICTS) {
        return DHCPC_ERR_NO_SPACE;
    }
    g_conflicts[g_conflict_count++] = addr;
    return DHCPC_OK;
}

WASM_EXPORT uint32_t dhcpc_autonet_hash(uint32_t idx) {
    dhc_context_t *c;
    if (!valid_ctx(idx)) {
        return 0u;
    }
    c = &g_ctx[idx];
    return grand_hashing(
        c->hw_addr,
        c->hw_len,
        &c->autonet.seed,
        c->autonet.mask,
        c->autonet.subnet
    );
}

/*
 * Exact port of DhcpPerformIPAutoconfiguration() from client/dhcp/autonet.c.
 * Attempts up to DHCP_IPAUTOCONFIG_ATTEMPTS (10) addresses, skipping the
 * reserved 169.254.255.0/24 subnet without consuming an attempt.
 */
WASM_EXPORT uint32_t dhcpc_autonet_perform(uint32_t idx) {
    dhc_context_t *c;
    uint32_t tries;
    uint32_t seed;
    uint32_t attempted;

    if (!valid_ctx(idx)) {
        return DHCPC_ERR_INVALID_PARAM;
    }
    c = &g_ctx[idx];
    if (!c->state.autonet_enabled) {
        return DHCPC_ERR_DISABLED;
    }

    seed = c->autonet.seed;
    if (c->autonet.address != 0u) {
        attempted = c->autonet.address;
    } else {
        attempted = grand_hashing(
            c->hw_addr, c->hw_len, &seed, c->autonet.mask, c->autonet.subnet
        );
    }

    tries = 0u;
    while (tries < DHCP_IPAUTOCONFIG_ATTEMPTS) {
        if (is_reserved_autonet(attempted)) {
            g_stats.autonet_reserved_skips++;
            c->autonet.seed = seed;
            attempted = grand_hashing(
                c->hw_addr, c->hw_len, &seed, c->autonet.mask, c->autonet.subnet
            );
            continue;
        }

        tries++;
        g_stats.autonet_attempts++;
        c->autonet.address = attempted;

        if (!is_conflict_addr(attempted)) {
            c->ip_addr = attempted;
            c->subnet_mask = c->autonet.mask;
            c->state.plumbed = 1u;
            c->state.auto_mode = 1u;
            c->conflict_addr = 0u;
            g_stats.autonet_successes++;
            return DHCPC_OK;
        }

        /* Address conflict detected */
        g_stats.autonet_conflicts++;
        c->autonet.seed = seed;
        c->conflict_addr = attempted;

        if (c->state.fallback) {
            tries = DHCP_IPAUTOCONFIG_ATTEMPTS;
            break;
        }

        attempted = grand_hashing(
            c->hw_addr, c->hw_len, &seed, c->autonet.mask, c->autonet.subnet
        );
    }

    /* Exhausted all 10 attempts: unplumb and report conflict */
    c->ip_addr = 0u;
    c->subnet_mask = 0u;
    c->state.plumbed = 0u;
    g_stats.autonet_giveups++;
    return DHCPC_ERR_CONFLICT;
}

/* ------------------------------------------------------------------------- */
/* Media-sense state machine (client/dhcp/mediasns.c)                        */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t dhcpc_media_event(
    uint32_t idx,
    uint32_t media_event,
    uint32_t gw_status
) {
    dhc_context_t *c;
    if (!valid_ctx(idx)) {
        return DHCPC_ERR_INVALID_PARAM;
    }
    c = &g_ctx[idx];

    if (media_event == DHCPC_EVENT_MEDIA_DISCONNECT) {
        c->state.media_state = DHCPC_MEDIA_DISCONNECTED;
        c->wakeup_delay = 0u;
        g_stats.media_disconnects++;
        return DHCPC_OK;
    }

    if (media_event == DHCPC_EVENT_UNBIND_ADAPTER) {
        c->state.media_state = DHCPC_MEDIA_UNBOUND;
        c->state.plumbed = 0u;
        c->renewal_fn = DHCPC_RENEW_NONE;
        c->wakeup_delay = 0u;
        return DHCPC_OK;
    }

    /* ProcessMediaConnectEvent(): IP_MEDIA_CONNECT or IP_BIND_ADAPTER */
    if (media_event != DHCPC_EVENT_MEDIA_CONNECT &&
        media_event != DHCPC_EVENT_BIND_ADAPTER) {
        return DHCPC_ERR_INVALID_PARAM;
    }

    g_stats.media_connects++;
    c->gw_status = gw_status;

    if (!c->state.dhcp_enabled) {
        /* Static IP addresses are ignored by ProcessMediaConnectEvent */
        c->state.media_state = DHCPC_MEDIA_CONNECTED;
        return DHCPC_OK;
    }

    if (gw_status == DHCPC_GW_REACHABLE) {
        g_stats.media_gw_reachable_skips++;
        c->state.media_state = DHCPC_MEDIA_CONNECTED;
        return DHCPC_OK;
    }

    c->state.media_state = DHCPC_MEDIA_RECONNECTED;
    c->state.has_been_looked = 0u; /* CTXT_WAS_NOT_LOOKED: allow autonet again */

    /* DhcpIsInitState: unplumbed or zero IP or auto mode triggers ReObtain */
    if (!c->state.plumbed || c->ip_addr == 0u || c->state.auto_mode) {
        c->renewal_fn = DHCPC_RENEW_REOBTAIN_INITIAL;
    } else {
        c->renewal_fn = DHCPC_RENEW_RERENEW;
    }

    /* mediasns.c: ScheduleWakeUp delay 6s if gateway request cancelled, else 0 */
    c->wakeup_delay = (gw_status == DHCPC_GW_REQUEST_CANCELLED) ? 6u : 0u;
    return DHCPC_OK;
}

/* ------------------------------------------------------------------------- */
/* DHCP message helpers (client/dhcp/dhcpmsg.c, inc/dhcp.h)                  */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t dhcpc_send_dest_addr(uint32_t idx, uint32_t time_now) {
    const dhc_context_t *c;
    if (!valid_ctx(idx)) {
        return INADDR_BROADCAST_BE;
    }
    c = &g_ctx[idx];
    g_stats.tx_messages++;

    /*
     * SendDhcpMessage() in client/dhcp/dhcpmsg.c:
     * Unicast to server only when plumbed, not media-reconnected,
     * not power-resumed, timeNow <= T2Time, and DhcpServerAddress != 0.
     */
    if (c->state.plumbed &&
        c->state.media_state != DHCPC_MEDIA_RECONNECTED &&
        !c->state.power_resumed &&
        time_now <= c->t2_time &&
        c->server_addr != 0u) {
        g_stats.tx_unicasts++;
        return c->server_addr;
    }
    g_stats.tx_broadcasts++;
    return INADDR_BROADCAST_BE;
}

WASM_EXPORT uint32_t dhcpc_clamp_send_len(uint32_t msg_len) {
    /* dhcpmsg.c: clamp minimum to DHCP_MIN_SEND_RECV_PK_SIZE (300) */
    return (msg_len > DHCP_MIN_SEND_RECV_PK_SIZE) ? msg_len : DHCP_MIN_SEND_RECV_PK_SIZE;
}

WASM_EXPORT uint32_t dhcpc_next_xid(uint32_t idx) {
    uint32_t xid;
    xid = (lcg_next(&g_xid_seed) & 0xFFFF0000u) | (lcg_next(&g_xid_seed) >> 16);
    if (xid == 0u) {
        xid = 1u;
    }
    if (valid_ctx(idx)) {
        g_ctx[idx].last_xid = xid;
    }
    return xid;
}

WASM_EXPORT uint32_t dhcpc_build_message(
    uint32_t idx,
    uint8_t msg_type,
    uint32_t xid,
    uint32_t secs,
    uint32_t flags,
    uint32_t req_ip,
    uint32_t server_id
) {
    dhc_context_t *c;
    uint32_t i;
    uint32_t pos;

    if (!valid_ctx(idx) || msg_type < DHCP_DISCOVER_MESSAGE || msg_type > DHCP_INFORM_MESSAGE) {
        return 0u;
    }
    c = &g_ctx[idx];
    if (xid == 0u) {
        xid = dhcpc_next_xid(idx);
    } else {
        c->last_xid = xid;
    }

    zero_bytes(g_pkt, DHCP_MIN_SEND_RECV_PK_SIZE);

    g_pkt[OFF_OP] = (uint8_t)BOOT_REQUEST;
    g_pkt[OFF_HTYPE] = 1u; /* HARDWARE_TYPE_10MB_EITHERNET */
    g_pkt[OFF_HLEN] = (uint8_t)c->hw_len;
    g_pkt[OFF_HOPS] = 0u;
    write_be32(&g_pkt[OFF_XID], xid);
    write_be16(&g_pkt[OFF_SECS], secs);
    write_be16(&g_pkt[OFF_FLAGS], flags);
    if (msg_type == DHCP_INFORM_MESSAGE || msg_type == DHCP_RELEASE_MESSAGE ||
        (msg_type == DHCP_REQUEST_MESSAGE && c->state.plumbed && req_ip == 0u)) {
        write_be32(&g_pkt[OFF_CIADDR], c->ip_addr);
    }
    for (i = 0; i < c->hw_len && i < DHCPC_MAX_HWADDR; i++) {
        g_pkt[OFF_CHADDR + i] = c->hw_addr[i];
    }

    /* Magic cookie: 99, 130, 83, 99 */
    g_pkt[DHCP_MESSAGE_FIXED_PART_SIZE + 0u] = DHCP_MAGIC_COOKIE_BYTE1;
    g_pkt[DHCP_MESSAGE_FIXED_PART_SIZE + 1u] = DHCP_MAGIC_COOKIE_BYTE2;
    g_pkt[DHCP_MESSAGE_FIXED_PART_SIZE + 2u] = DHCP_MAGIC_COOKIE_BYTE3;
    g_pkt[DHCP_MESSAGE_FIXED_PART_SIZE + 3u] = DHCP_MAGIC_COOKIE_BYTE4;

    pos = DHCP_OPTIONS_OFFSET;
    g_pkt[pos++] = (uint8_t)OPTION_MESSAGE_TYPE;
    g_pkt[pos++] = 1u;
    g_pkt[pos++] = msg_type;

    if (req_ip != 0u) {
        g_pkt[pos++] = (uint8_t)OPTION_REQUESTED_ADDRESS;
        g_pkt[pos++] = 4u;
        write_be32(&g_pkt[pos], req_ip);
        pos += 4u;
    }

    if (server_id != 0u) {
        g_pkt[pos++] = (uint8_t)OPTION_SERVER_IDENTIFIER;
        g_pkt[pos++] = 4u;
        write_be32(&g_pkt[pos], server_id);
        pos += 4u;
    }

    g_pkt[pos++] = (uint8_t)OPTION_END;
    g_pkt_len = (pos > DHCP_MIN_SEND_RECV_PK_SIZE) ? pos : DHCP_MIN_SEND_RECV_PK_SIZE;
    return g_pkt_len;
}

WASM_EXPORT uint32_t dhcpc_pkt_has_cookie(void) {
    if (g_pkt_len < DHCP_OPTIONS_OFFSET) {
        return 0u;
    }
    return g_pkt[DHCP_MESSAGE_FIXED_PART_SIZE + 0u] == DHCP_MAGIC_COOKIE_BYTE1 &&
           g_pkt[DHCP_MESSAGE_FIXED_PART_SIZE + 1u] == DHCP_MAGIC_COOKIE_BYTE2 &&
           g_pkt[DHCP_MESSAGE_FIXED_PART_SIZE + 2u] == DHCP_MAGIC_COOKIE_BYTE3 &&
           g_pkt[DHCP_MESSAGE_FIXED_PART_SIZE + 3u] == DHCP_MAGIC_COOKIE_BYTE4;
}

static uint32_t find_option(uint8_t code, uint32_t *out_off, uint32_t *out_len) {
    uint32_t pos;
    g_stats.opt_lookups++;
    if (!dhcpc_pkt_has_cookie()) {
        return 0u;
    }
    pos = DHCP_OPTIONS_OFFSET;
    while (pos < g_pkt_len) {
        uint8_t opt = g_pkt[pos++];
        if (opt == OPTION_PAD) {
            continue;
        }
        if (opt == OPTION_END) {
            break;
        }
        if (pos >= g_pkt_len) {
            break;
        }
        {
            uint32_t len = (uint32_t)g_pkt[pos++];
            if (pos + len > g_pkt_len) {
                break;
            }
            if (opt == code) {
                *out_off = pos;
                *out_len = len;
                return 1u;
            }
            pos += len;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t dhcpc_pkt_get_msg_type(void) {
    uint32_t off = 0u;
    uint32_t len = 0u;
    if (!find_option((uint8_t)OPTION_MESSAGE_TYPE, &off, &len) || len != 1u) {
        return 0u;
    }
    return (uint32_t)g_pkt[off];
}

WASM_EXPORT uint32_t dhcpc_pkt_get_opt_u32(uint8_t code) {
    uint32_t off = 0u;
    uint32_t len = 0u;
    if (!find_option(code, &off, &len) || len < 4u) {
        return 0u;
    }
    return read_be32(&g_pkt[off]);
}

WASM_EXPORT uint32_t dhcpc_pkt_get_opt_u8(uint8_t code) {
    uint32_t off = 0u;
    uint32_t len = 0u;
    if (!find_option(code, &off, &len) || len < 1u) {
        return 0u;
    }
    return (uint32_t)g_pkt[off];
}

WASM_EXPORT uint32_t dhcpc_pkt_get_yiaddr(void) {
    if (g_pkt_len < DHCP_MESSAGE_FIXED_PART_SIZE) {
        return 0u;
    }
    return read_be32(&g_pkt[OFF_YIADDR]);
}

WASM_EXPORT uint32_t dhcpc_pkt_get_xid(void) {
    if (g_pkt_len < DHCP_MESSAGE_FIXED_PART_SIZE) {
        return 0u;
    }
    return read_be32(&g_pkt[OFF_XID]);
}

WASM_EXPORT uint32_t dhcpc_pkt_get_flags(void) {
    if (g_pkt_len < DHCP_MESSAGE_FIXED_PART_SIZE) {
        return 0u;
    }
    return read_be16(&g_pkt[OFF_FLAGS]);
}

/* ------------------------------------------------------------------------- */
/* Lease T1/T2 timers and binary exponential backoff                         */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t dhcpc_calc_t1(uint32_t lease, uint32_t opt_t1) {
    if (opt_t1 > 0u && opt_t1 < lease) {
        return opt_t1;
    }
    return lease >> 1;
}

WASM_EXPORT uint32_t dhcpc_calc_t2(uint32_t lease, uint32_t opt_t2) {
    uint32_t q;
    uint32_t r;
    if (opt_t2 > 0u && opt_t2 < lease) {
        return opt_t2;
    }
    /* Overflow-safe 7/8 of lease without 64-bit math */
    q = lease / 8u;
    r = lease % 8u;
    return (q * 7u) + ((r * 7u) / 8u);
}

WASM_EXPORT uint32_t dhcpc_ctx_set_lease(
    uint32_t idx,
    uint32_t time_now,
    uint32_t lease,
    uint32_t opt_t1,
    uint32_t opt_t2,
    uint32_t server_addr,
    uint32_t ip_addr,
    uint32_t mask
) {
    dhc_context_t *c;
    uint32_t t1;
    uint32_t t2;

    if (!valid_ctx(idx) || lease == 0u) {
        return DHCPC_ERR_INVALID_PARAM;
    }
    c = &g_ctx[idx];
    t1 = dhcpc_calc_t1(lease, opt_t1);
    t2 = dhcpc_calc_t2(lease, opt_t2);
    if (t2 < t1) {
        t2 = t1;
    }

    c->ip_addr = ip_addr;
    c->subnet_mask = mask;
    c->server_addr = server_addr;
    c->lease = lease;
    c->lease_obtained = time_now;
    c->t1_time = time_now + t1;
    c->t2_time = time_now + t2;
    c->lease_expires = time_now + lease;
    c->state.plumbed = 1u;
    c->state.auto_mode = 0u;
    c->state.server_reached = 1u;
    c->state.has_been_looked = 1u;
    c->state.media_state = DHCPC_MEDIA_CONNECTED;
    return DHCPC_OK;
}

WASM_EXPORT uint32_t dhcpc_lease_state(uint32_t idx, uint32_t time_now) {
    const dhc_context_t *c;
    if (!valid_ctx(idx)) {
        return DHCPC_LEASE_INIT;
    }
    c = &g_ctx[idx];
    if (!c->state.plumbed || c->ip_addr == 0u) {
        return DHCPC_LEASE_INIT;
    }
    if (c->state.auto_mode) {
        return DHCPC_LEASE_AUTONET;
    }
    if (time_now >= c->lease_expires) {
        g_stats.lease_expire_transitions++;
        return DHCPC_LEASE_EXPIRED;
    }
    if (time_now >= c->t2_time) {
        g_stats.lease_rebind_transitions++;
        return DHCPC_LEASE_REBINDING;
    }
    if (time_now >= c->t1_time) {
        g_stats.lease_renew_transitions++;
        return DHCPC_LEASE_RENEWING;
    }
    return DHCPC_LEASE_BOUND;
}

WASM_EXPORT uint32_t dhcpc_ctx_get_t1(uint32_t idx) {
    return valid_ctx(idx) ? g_ctx[idx].t1_time : 0u;
}

WASM_EXPORT uint32_t dhcpc_ctx_get_t2(uint32_t idx) {
    return valid_ctx(idx) ? g_ctx[idx].t2_time : 0u;
}

WASM_EXPORT uint32_t dhcpc_ctx_get_expires(uint32_t idx) {
    return valid_ctx(idx) ? g_ctx[idx].lease_expires : 0u;
}

/*
 * Backoff delay modeled on dhcpdef.h MAX_STARTUP_DELAY / MAX_RENEW_DELAY:
 * base delay = DHCP_EXPO_DELAY * retry (4, 8, 12, 16), capped at MAX_RETRY_TIME.
 */
WASM_EXPORT uint32_t dhcpc_backoff_delay(uint32_t retry_idx) {
    uint32_t d;
    if (retry_idx == 0u) {
        return MIN_SLEEP_TIME;
    }
    d = DHCP_EXPO_DELAY * retry_idx;
    if (d < MIN_SLEEP_TIME) {
        d = MIN_SLEEP_TIME;
    }
    if (d > MAX_RETRY_TIME) {
        d = MAX_RETRY_TIME;
    }
    return d;
}

WASM_EXPORT uint32_t dhcpc_max_startup_delay(void) {
    return DHCP_EXPO_DELAY * ((DHCP_MAX_RETRIES * (DHCP_MAX_RETRIES + 1u)) / 2u) +
           DHCP_MAX_RETRIES + DHCP_MAX_RETRIES * WAIT_FOR_RESPONSE_TIME;
}

WASM_EXPORT uint32_t dhcpc_max_renew_delay(void) {
    return DHCP_EXPO_DELAY * ((DHCP_MAX_RENEW_RETRIES * (DHCP_MAX_RENEW_RETRIES + 1u)) / 2u) +
           DHCP_MAX_RENEW_RETRIES + DHCP_MAX_RENEW_RETRIES * WAIT_FOR_RESPONSE_TIME;
}

/* ------------------------------------------------------------------------- */
/* Stats counters                                                            */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t dhcpc_get_stat(uint32_t which) {
    switch (which) {
    case 0u:  return g_stats.autonet_attempts;
    case 1u:  return g_stats.autonet_reserved_skips;
    case 2u:  return g_stats.autonet_conflicts;
    case 3u:  return g_stats.autonet_successes;
    case 4u:  return g_stats.autonet_giveups;
    case 5u:  return g_stats.media_connects;
    case 6u:  return g_stats.media_disconnects;
    case 7u:  return g_stats.media_gw_reachable_skips;
    case 8u:  return g_stats.tx_messages;
    case 9u:  return g_stats.tx_broadcasts;
    case 10u: return g_stats.tx_unicasts;
    case 11u: return g_stats.opt_lookups;
    case 12u: return g_stats.lease_renew_transitions;
    case 13u: return g_stats.lease_rebind_transitions;
    case 14u: return g_stats.lease_expire_transitions;
    default:  return 0u;
    }
}

WASM_EXPORT uint32_t dhcpc_get_constant(uint32_t which) {
    switch (which) {
    case 0u: return DHCP_IPAUTOCONFIG_DEFAULT_SUBNET;
    case 1u: return DHCP_IPAUTOCONFIG_DEFAULT_MASK;
    case 2u: return DHCP_RESERVED_AUTOCFG_SUBNET;
    case 3u: return DHCP_RESERVED_AUTOCFG_MASK;
    case 4u: return DHCP_IPAUTOCONFIG_ATTEMPTS;
    case 5u: return DHCP_CLIENT_PORT;
    case 6u: return DHCP_SERVR_PORT;
    case 7u: return DHCP_MIN_SEND_RECV_PK_SIZE;
    case 8u: return DHCP_MESSAGE_SIZE;
    case 9u: return DHCP_MINIMUM_LEASE;
    case 10u: return ADDRESS_ALLOCATION_RETRY;
    case 11u: return RENEWAL_RETRY;
    case 12u: return ADDRESS_CONFLICT_RETRY;
    default: return 0u;
    }
}
