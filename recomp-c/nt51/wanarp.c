/*
 * nt51-wanarp.c - Windows XP SP1 WAN ARP Driver (wanarp.sys)
 * Freestanding C->WASM port of core demand-dial/PPP interface table,
 * connection state machine, IPv4 destination classifier / demand-dial
 * filter rules, idle-timeout detector, and MTU/statistics helpers.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ip/wanarp2/):
 *   wanarp.h  - WANARP_DEFAULT_MTU (1500), WANARP_DEFAULT_SPEED (28000),
 *               WANARP_MAX_PENDING_PACKETS (32), ARP_802_ADDR_LENGTH (6),
 *               HW_NAME_SEED, BuildHardwareAddrFromIndex,
 *               INVALID_IP_ADDRESS, IsUnicastAddr, IsClassDAddr,
 *               CS_DISCONNECTING/CS_CONNECTING/CS_CONNECTED,
 *               CONN_ENTRY, UMODE_INTERFACE
 *   conn.h    - WAN_INIT_CONN_TABLE_SIZE (16)
 *   conn.c    - WanDemandDialRequest, WanpLinkUpIndication,
 *               WanpLinkDownIndication, DU_CALLIN/DU_CALLOUT/DU_ROUTER
 *   info.h    - WanIpQueryInfo, WanIpSetInfo
 *   info.c    - MIB-II IFEntry query semantics
 *   send.c    - WanIpTransmit, unicast/non-unicast & discard stat counters
 *
 * All exported parameters use uint32_t to avoid wasm32 signext i8 issues.
 * Zero libc imports: no memcpy/memset, no 64-bit multiplies (__multi3),
 * and all table storage is static to stay well inside the 64 KiB stack.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 wanarp.sys constants                                        */
/* ------------------------------------------------------------------ */

/* conn.h */
#define WAN_INIT_CONN_TABLE_SIZE       16u

/* wanarp.h */
#define WANARP_DEFAULT_MTU             1500u
#define WANARP_DEFAULT_SPEED           28000u
#define WANARP_MAX_PENDING_PACKETS     32u
#define WANARP_MIN_MTU                 68u
#define WANARP_MAX_MTU                 65535u
#define ARP_802_ADDR_LENGTH            6u
#define INVALID_IP_ADDRESS             0x00000000u
#define INVALID_IF_INDEX               0xFFFFFFFFu

/* Operational / demand-dial interface states (conn.c / wanarp.h) */
#define WAN_OPER_DISCONNECTED          0u
#define WAN_OPER_CONNECTING            1u
#define WAN_OPER_CONNECTED             2u
#define WAN_OPER_DISCONNECTING         3u

/* Administrative states */
#define WAN_ADMIN_DOWN                 0u
#define WAN_ADMIN_UP                   1u

/* DIAL_USAGE values (wanarp.h / conn.c) */
#define WAN_DU_CALLIN                  0u
#define WAN_DU_CALLOUT                 1u
#define WAN_DU_ROUTER                  2u

/* Demand-dial trigger filter flags */
#define WAN_DD_ALLOW_BROADCAST         0x01u
#define WAN_DD_ALLOW_MULTICAST         0x02u
#define WAN_DD_ALLOW_LOOPBACK          0x04u

/* IPv4 destination classes (host byte order) */
#define WAN_IP_INVALID                 0u
#define WAN_IP_UNICAST                 1u
#define WAN_IP_SUBNET_BCAST            2u
#define WAN_IP_LIMITED_BCAST           3u
#define WAN_IP_MULTICAST               4u
#define WAN_IP_LOOPBACK                5u

/* Demand-dial decision codes */
#define WAN_DD_BLOCK                   0u
#define WAN_DD_DIAL                    1u
#define WAN_DD_ALREADY_ACTIVE          2u
#define WAN_DD_ADMIN_DOWN              3u
#define WAN_DD_INVALID_SLOT            4u

/* Common return codes */
#define WAN_OK                         0u
#define WAN_ERR_INVALID_SLOT           1u
#define WAN_ERR_NO_FREE_SLOT           2u
#define WAN_ERR_DUPLICATE_INDEX        3u
#define WAN_ERR_INVALID_STATE          4u
#define WAN_ERR_INVALID_MTU            5u
#define WAN_ERR_ADMIN_DOWN             6u
#define WAN_ERR_PACKET_TOO_LARGE       7u
#define WAN_ERR_NOT_CONNECTED          8u
#define WAN_ERR_QUEUE_FULL             9u

/* ------------------------------------------------------------------ */
/* Interface slot table (static storage)                              */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t in_use;
    uint32_t if_index;
    uint32_t local_ip;
    uint32_t remote_ip;
    uint32_t mask;
    uint32_t mtu;
    uint32_t speed;
    uint32_t admin_state;
    uint32_t oper_state;
    uint32_t usage;
    uint32_t filter_flags;
    uint32_t idle_timeout;
    uint32_t last_activity_tick;
    uint32_t last_change_tick;
    uint32_t pending_packets;
    uint32_t tx_pkts;
    uint32_t tx_non_uni_pkts;
    uint32_t tx_bytes;
    uint32_t tx_discards;
    uint32_t rx_pkts;
    uint32_t rx_non_uni_pkts;
    uint32_t rx_bytes;
    uint32_t rx_discards;
    uint8_t  hw_addr[ARP_802_ADDR_LENGTH];
    uint8_t  pad[2];
} wan_if_entry_t;

static wan_if_entry_t g_if_table[WAN_INIT_CONN_TABLE_SIZE];
static uint8_t        g_hw_scratch[ARP_802_ADDR_LENGTH];

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (avoid libc memset/memcpy imports)       */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

/* wanarp.h: HW_NAME_SEED "\0SExx\0" + BuildHardwareAddrFromIndex */
static void build_hw_addr(uint8_t out[ARP_802_ADDR_LENGTH], uint32_t if_index) {
    out[0] = 0x00u;
    out[1] = (uint8_t)'S';
    out[2] = (uint8_t)'E';
    out[3] = (uint8_t)((if_index >> 8) & 0xFFu);
    out[4] = (uint8_t)(if_index & 0xFFu);
    out[5] = 0x00u;
}

static uint32_t is_valid_slot(uint32_t slot) {
    return (slot < WAN_INIT_CONN_TABLE_SIZE && g_if_table[slot].in_use != 0u) ? 1u : 0u;
}

static uint32_t is_transition_allowed(uint32_t cur, uint32_t next, uint32_t admin_state) {
    if (next > WAN_OPER_DISCONNECTING) {
        return 0u;
    }
    if (cur == next) {
        return 1u;
    }
    switch (cur) {
    case WAN_OPER_DISCONNECTED:
        return (next == WAN_OPER_CONNECTING && admin_state == WAN_ADMIN_UP) ? 1u : 0u;
    case WAN_OPER_CONNECTING:
        return (next == WAN_OPER_CONNECTED ||
                next == WAN_OPER_DISCONNECTING ||
                next == WAN_OPER_DISCONNECTED) ? 1u : 0u;
    case WAN_OPER_CONNECTED:
        return (next == WAN_OPER_DISCONNECTING ||
                next == WAN_OPER_DISCONNECTED) ? 1u : 0u;
    case WAN_OPER_DISCONNECTING:
        return (next == WAN_OPER_DISCONNECTED) ? 1u : 0u;
    default:
        return 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Module initialization                                              */
/* ------------------------------------------------------------------ */

WASM_EXPORT
void wanarp_reset(void) {
    zero_bytes((uint8_t *)g_if_table, (uint32_t)sizeof(g_if_table));
    zero_bytes(g_hw_scratch, ARP_802_ADDR_LENGTH);
}

WASM_EXPORT
uint32_t wanarp_max_slots(void) {
    return WAN_INIT_CONN_TABLE_SIZE;
}

/* ------------------------------------------------------------------ */
/* IPv4 destination classifier (host byte order + wanarp.h NBO)       */
/* ------------------------------------------------------------------ */

/*
 * Matches NT 5.1 wanarp.h macros on little-endian network-byte-order DWORDs:
 *   IsUnicastAddr(X) ((DWORD)((X) & 0x000000F0) < (DWORD)(0x000000E0))
 *   IsClassDAddr(X)  (((X) & 0x000000F0) == 0x000000E0)
 */
WASM_EXPORT
uint32_t wanarp_is_unicast_nbo(uint32_t ip_nbo) {
    return ((ip_nbo & 0x000000F0u) < 0x000000E0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t wanarp_is_classd_nbo(uint32_t ip_nbo) {
    return ((ip_nbo & 0x000000F0u) == 0x000000E0u) ? 1u : 0u;
}

/*
 * Classify IPv4 destination address (host byte order, e.g. 0x7F000001 = 127.0.0.1)
 * for demand-dial trigger filtering.
 */
WASM_EXPORT
uint32_t wanarp_classify_ipv4(uint32_t dst_ip, uint32_t local_ip, uint32_t mask) {
    uint32_t top;

    if (dst_ip == INVALID_IP_ADDRESS) {
        return WAN_IP_INVALID;
    }
    if (dst_ip == 0xFFFFFFFFu) {
        return WAN_IP_LIMITED_BCAST;
    }
    top = dst_ip >> 24;
    if (top == 127u) {
        return WAN_IP_LOOPBACK;
    }
    if (top >= 224u && top <= 239u) {
        return WAN_IP_MULTICAST;
    }
    if (mask != 0u && mask != 0xFFFFFFFFu) {
        uint32_t subnet_bcast = (local_ip & mask) | (~mask);
        if (dst_ip == subnet_bcast) {
            return WAN_IP_SUBNET_BCAST;
        }
    }
    if (top >= 240u) {
        return WAN_IP_INVALID;
    }
    return WAN_IP_UNICAST;
}

/* ------------------------------------------------------------------ */
/* Interface slot table management                                    */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t wanarp_if_find(uint32_t if_index) {
    uint32_t i;
    for (i = 0u; i < WAN_INIT_CONN_TABLE_SIZE; i++) {
        if (g_if_table[i].in_use != 0u && g_if_table[i].if_index == if_index) {
            return i;
        }
    }
    return INVALID_IF_INDEX;
}

WASM_EXPORT
uint32_t wanarp_if_alloc(uint32_t if_index, uint32_t local_ip, uint32_t remote_ip,
                         uint32_t mask, uint32_t mtu, uint32_t usage) {
    uint32_t i;
    uint32_t free_slot = INVALID_IF_INDEX;

    if (if_index == INVALID_IF_INDEX) {
        return INVALID_IF_INDEX;
    }
    if (usage > WAN_DU_ROUTER) {
        usage = WAN_DU_ROUTER;
    }
    if (mtu == 0u) {
        mtu = WANARP_DEFAULT_MTU;
    }
    if (mtu < WANARP_MIN_MTU || mtu > WANARP_MAX_MTU) {
        return INVALID_IF_INDEX;
    }

    for (i = 0u; i < WAN_INIT_CONN_TABLE_SIZE; i++) {
        if (g_if_table[i].in_use != 0u) {
            if (g_if_table[i].if_index == if_index) {
                return INVALID_IF_INDEX;
            }
        } else if (free_slot == INVALID_IF_INDEX) {
            free_slot = i;
        }
    }

    if (free_slot == INVALID_IF_INDEX) {
        return INVALID_IF_INDEX;
    }

    zero_bytes((uint8_t *)&g_if_table[free_slot], (uint32_t)sizeof(wan_if_entry_t));
    g_if_table[free_slot].in_use = 1u;
    g_if_table[free_slot].if_index = if_index;
    g_if_table[free_slot].local_ip = local_ip;
    g_if_table[free_slot].remote_ip = remote_ip;
    g_if_table[free_slot].mask = mask;
    g_if_table[free_slot].mtu = mtu;
    g_if_table[free_slot].speed = WANARP_DEFAULT_SPEED;
    g_if_table[free_slot].admin_state = WAN_ADMIN_UP;
    g_if_table[free_slot].oper_state = WAN_OPER_DISCONNECTED;
    g_if_table[free_slot].usage = usage;
    g_if_table[free_slot].filter_flags = 0u;
    g_if_table[free_slot].idle_timeout = 0u;
    build_hw_addr(g_if_table[free_slot].hw_addr, if_index);
    return free_slot;
}

WASM_EXPORT
uint32_t wanarp_if_free(uint32_t slot) {
    if (!is_valid_slot(slot)) {
        return WAN_ERR_INVALID_SLOT;
    }
    zero_bytes((uint8_t *)&g_if_table[slot], (uint32_t)sizeof(wan_if_entry_t));
    return WAN_OK;
}

WASM_EXPORT
uint32_t wanarp_if_count(void) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0u; i < WAN_INIT_CONN_TABLE_SIZE; i++) {
        if (g_if_table[i].in_use != 0u) {
            n++;
        }
    }
    return n;
}

/* ------------------------------------------------------------------ */
/* Interface configuration & FSM                                      */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t wanarp_set_admin_state(uint32_t slot, uint32_t admin_state, uint32_t now_tick) {
    if (!is_valid_slot(slot)) {
        return WAN_ERR_INVALID_SLOT;
    }
    g_if_table[slot].admin_state = (admin_state != 0u) ? WAN_ADMIN_UP : WAN_ADMIN_DOWN;
    if (g_if_table[slot].admin_state == WAN_ADMIN_DOWN &&
        g_if_table[slot].oper_state != WAN_OPER_DISCONNECTED) {
        g_if_table[slot].oper_state = WAN_OPER_DISCONNECTED;
        g_if_table[slot].pending_packets = 0u;
        g_if_table[slot].last_change_tick = now_tick;
    }
    return WAN_OK;
}

WASM_EXPORT
uint32_t wanarp_set_oper_state(uint32_t slot, uint32_t next_state, uint32_t now_tick) {
    wan_if_entry_t *e;
    if (!is_valid_slot(slot)) {
        return WAN_ERR_INVALID_SLOT;
    }
    e = &g_if_table[slot];
    if (!is_transition_allowed(e->oper_state, next_state, e->admin_state)) {
        return WAN_ERR_INVALID_STATE;
    }
    if (e->oper_state != next_state) {
        e->oper_state = next_state;
        e->last_change_tick = now_tick;
        if (next_state == WAN_OPER_CONNECTED) {
            e->last_activity_tick = now_tick;
            e->pending_packets = 0u;
        } else if (next_state == WAN_OPER_DISCONNECTED) {
            e->pending_packets = 0u;
        }
    }
    return WAN_OK;
}

WASM_EXPORT
uint32_t wanarp_set_filter_flags(uint32_t slot, uint32_t flags) {
    if (!is_valid_slot(slot)) {
        return WAN_ERR_INVALID_SLOT;
    }
    g_if_table[slot].filter_flags = flags & (WAN_DD_ALLOW_BROADCAST |
                                             WAN_DD_ALLOW_MULTICAST |
                                             WAN_DD_ALLOW_LOOPBACK);
    return WAN_OK;
}

WASM_EXPORT
uint32_t wanarp_set_idle_timeout(uint32_t slot, uint32_t timeout_ticks) {
    if (!is_valid_slot(slot)) {
        return WAN_ERR_INVALID_SLOT;
    }
    g_if_table[slot].idle_timeout = timeout_ticks;
    return WAN_OK;
}

WASM_EXPORT
uint32_t wanarp_set_mtu(uint32_t slot, uint32_t mtu) {
    if (!is_valid_slot(slot)) {
        return WAN_ERR_INVALID_SLOT;
    }
    if (mtu < WANARP_MIN_MTU || mtu > WANARP_MAX_MTU) {
        return WAN_ERR_INVALID_MTU;
    }
    g_if_table[slot].mtu = mtu;
    return WAN_OK;
}

WASM_EXPORT
uint32_t wanarp_set_speed(uint32_t slot, uint32_t speed) {
    if (!is_valid_slot(slot)) {
        return WAN_ERR_INVALID_SLOT;
    }
    g_if_table[slot].speed = speed;
    return WAN_OK;
}

/* ------------------------------------------------------------------ */
/* Demand-dial trigger & idle-timeout detection                       */
/* ------------------------------------------------------------------ */

/*
 * Evaluates whether an outbound IPv4 packet to dst_ip should trigger
 * a demand-dial connection on slot (mirrors WanDemandDialRequest checks
 * in conn.c). Does not mutate state; use wanarp_trigger_dial to also
 * transition DISCONNECTED -> CONNECTING.
 */
WASM_EXPORT
uint32_t wanarp_should_demand_dial(uint32_t slot, uint32_t dst_ip) {
    wan_if_entry_t *e;
    uint32_t cls;

    if (!is_valid_slot(slot)) {
        return WAN_DD_INVALID_SLOT;
    }
    e = &g_if_table[slot];
    if (e->admin_state != WAN_ADMIN_UP) {
        return WAN_DD_ADMIN_DOWN;
    }
    if (e->oper_state == WAN_OPER_CONNECTING || e->oper_state == WAN_OPER_CONNECTED) {
        return WAN_DD_ALREADY_ACTIVE;
    }
    if (e->oper_state != WAN_OPER_DISCONNECTED) {
        return WAN_DD_BLOCK;
    }

    cls = wanarp_classify_ipv4(dst_ip, e->local_ip, e->mask);
    switch (cls) {
    case WAN_IP_UNICAST:
        return WAN_DD_DIAL;
    case WAN_IP_SUBNET_BCAST:
    case WAN_IP_LIMITED_BCAST:
        return (e->filter_flags & WAN_DD_ALLOW_BROADCAST) ? WAN_DD_DIAL : WAN_DD_BLOCK;
    case WAN_IP_MULTICAST:
        return (e->filter_flags & WAN_DD_ALLOW_MULTICAST) ? WAN_DD_DIAL : WAN_DD_BLOCK;
    case WAN_IP_LOOPBACK:
        return (e->filter_flags & WAN_DD_ALLOW_LOOPBACK) ? WAN_DD_DIAL : WAN_DD_BLOCK;
    default:
        return WAN_DD_BLOCK;
    }
}

WASM_EXPORT
uint32_t wanarp_trigger_dial(uint32_t slot, uint32_t dst_ip, uint32_t now_tick) {
    uint32_t decision = wanarp_should_demand_dial(slot, dst_ip);
    if (decision == WAN_DD_DIAL) {
        g_if_table[slot].oper_state = WAN_OPER_CONNECTING;
        g_if_table[slot].last_change_tick = now_tick;
        g_if_table[slot].last_activity_tick = now_tick;
    }
    return decision;
}

/*
 * Wrap-safe 32-bit idle timeout check:
 * unsigned (now_tick - last_activity_tick) >= idle_timeout.
 */
WASM_EXPORT
uint32_t wanarp_is_idle_expired(uint32_t last_tick, uint32_t now_tick, uint32_t timeout_ticks) {
    uint32_t elapsed;
    if (timeout_ticks == 0u) {
        return 0u;
    }
    elapsed = (uint32_t)(now_tick - last_tick);
    return (elapsed >= timeout_ticks) ? 1u : 0u;
}

WASM_EXPORT
uint32_t wanarp_check_idle_timeout(uint32_t slot, uint32_t now_tick) {
    wan_if_entry_t *e;
    if (!is_valid_slot(slot)) {
        return 0u;
    }
    e = &g_if_table[slot];
    if (e->oper_state != WAN_OPER_CONNECTED) {
        return 0u;
    }
    return wanarp_is_idle_expired(e->last_activity_tick, now_tick, e->idle_timeout);
}

/* ------------------------------------------------------------------ */
/* TX/RX packet accounting & MTU enforcement (send.c semantics)       */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t wanarp_record_tx(uint32_t slot, uint32_t dst_ip, uint32_t bytes, uint32_t now_tick) {
    wan_if_entry_t *e;
    uint32_t cls;

    if (!is_valid_slot(slot)) {
        return WAN_ERR_INVALID_SLOT;
    }
    e = &g_if_table[slot];

    if (e->oper_state == WAN_OPER_CONNECTING) {
        if (e->usage != WAN_DU_ROUTER) {
            e->tx_discards++;
            return WAN_ERR_NOT_CONNECTED;
        }
        if (e->pending_packets >= WANARP_MAX_PENDING_PACKETS) {
            e->tx_discards++;
            return WAN_ERR_QUEUE_FULL;
        }
        e->pending_packets++;
        e->last_activity_tick = now_tick;
        return WAN_OK;
    }

    if (e->oper_state != WAN_OPER_CONNECTED) {
        e->tx_discards++;
        return WAN_ERR_NOT_CONNECTED;
    }

    if (bytes > e->mtu) {
        e->tx_discards++;
        return WAN_ERR_PACKET_TOO_LARGE;
    }

    cls = wanarp_classify_ipv4(dst_ip, e->local_ip, e->mask);
    if (cls == WAN_IP_UNICAST) {
        e->tx_pkts++;
    } else {
        e->tx_non_uni_pkts++;
    }
    e->tx_bytes += bytes;
    e->last_activity_tick = now_tick;
    return WAN_OK;
}

WASM_EXPORT
uint32_t wanarp_record_rx(uint32_t slot, uint32_t dst_ip, uint32_t bytes, uint32_t now_tick) {
    wan_if_entry_t *e;
    uint32_t cls;

    if (!is_valid_slot(slot)) {
        return WAN_ERR_INVALID_SLOT;
    }
    e = &g_if_table[slot];

    if (e->oper_state != WAN_OPER_CONNECTED) {
        e->rx_discards++;
        return WAN_ERR_NOT_CONNECTED;
    }

    if (bytes > e->mtu) {
        e->rx_discards++;
        return WAN_ERR_PACKET_TOO_LARGE;
    }

    cls = wanarp_classify_ipv4(dst_ip, e->local_ip, e->mask);
    if (cls == WAN_IP_UNICAST) {
        e->rx_pkts++;
    } else {
        e->rx_non_uni_pkts++;
    }
    e->rx_bytes += bytes;
    e->last_activity_tick = now_tick;
    return WAN_OK;
}

/* ------------------------------------------------------------------ */
/* Interface field getters                                            */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t wanarp_get_if_index(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].if_index : INVALID_IF_INDEX;
}

WASM_EXPORT
uint32_t wanarp_get_local_ip(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].local_ip : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_remote_ip(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].remote_ip : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_mask(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].mask : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_mtu(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].mtu : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_speed(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].speed : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_admin_state(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].admin_state : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_oper_state(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].oper_state : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_usage(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].usage : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_last_activity(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].last_activity_tick : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_pending_packets(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].pending_packets : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_tx_pkts(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].tx_pkts : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_tx_non_uni_pkts(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].tx_non_uni_pkts : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_tx_bytes(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].tx_bytes : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_tx_discards(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].tx_discards : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_rx_pkts(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].rx_pkts : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_rx_non_uni_pkts(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].rx_non_uni_pkts : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_rx_bytes(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].rx_bytes : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_rx_discards(uint32_t slot) {
    return is_valid_slot(slot) ? g_if_table[slot].rx_discards : 0u;
}

WASM_EXPORT
uint32_t wanarp_get_hw_addr_byte(uint32_t slot, uint32_t index) {
    if (!is_valid_slot(slot) || index >= ARP_802_ADDR_LENGTH) {
        return 0u;
    }
    return (uint32_t)g_if_table[slot].hw_addr[index];
}

WASM_EXPORT
uint32_t wanarp_build_hw_addr_ptr(uint32_t if_index) {
    build_hw_addr(g_hw_scratch, if_index);
    return (uint32_t)(__UINTPTR_TYPE__)g_hw_scratch;
}
