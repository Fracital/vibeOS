/*
 * nt51-bridge.c - Windows XP SP1 MAC Bridge Driver (bridge.sys)
 * Freestanding C->WASM port of core IEEE 802.1D forwarding database (FDB),
 * STP BPDU codec, port state machine, and bridge ID superiority helpers.
 *
 * Source references (NT 5.1 XPSP1, net/homenet/bridge/):
 *   inc/bioctl.h   - PORT_STATE enum, BRIDGE_ID_LEN, ETH_LENGTH_OF_ADDRESS
 *   sys/brdgcach.h - Cache design notes (fixed-size static tables)
 *   sys/brdgtbl.h  - DEFAULT_MAX_TBL_AGE (300 * 1000 ms)
 *   sys/brdgtbl.c  - BrdgTblHashAddress, BrdgTblNoteAddress, BrdgTblFindTargetAdapter
 *   sys/brdgsta.h  - STA public API
 *   sys/brdgsta.c  - CONFIG_BPDU_PACKET_SIZE (35), TCN_BPDU_PACKET_SIZE (4),
 *                    DEFAULT_MAX_AGE, DEFAULT_HELLO_TIME, DEFAULT_FORWARD_DELAY,
 *                    PORT_PRIORITY, BrdgSTABridgeIDCmp, BrdgSTALinkCostFromLinkSpeed,
 *                    BrdgSTAReceivePacket, BrdgSTATransmitConfigBPDUPacket,
 *                    BrdgSTATransmitTCNPacket, BrdgSTASupersedesPortInfo
 *   sys/brdgfwd.c  - STA_MAC_ADDR, BrdgFwdIsSTAGroupAddress, port state checks
 *
 * All exported parameters use uint32_t to avoid wasm32 signext i8 issues.
 * Zero libc imports: no memcpy/memset/stack-heavy locals or 64-bit multiplies.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 bridge.sys constants                                        */
/* ------------------------------------------------------------------ */

/* bioctl.h */
#define ETH_LENGTH_OF_ADDRESS      6u
#define BRIDGE_ID_LEN              8u

/* PORT_STATE (bioctl.h) */
#define PORT_STATE_DISABLED        0u
#define PORT_STATE_BLOCKING        1u
#define PORT_STATE_LISTENING       2u
#define PORT_STATE_LEARNING        3u
#define PORT_STATE_FORWARDING      4u

/* brdgtbl.h / brdgtbl.c */
#define DEFAULT_MAX_TBL_AGE        (300u * 1000u)
#define BRIDGE_FDB_MAX_ENTRIES     64u
#define BRIDGE_MAX_PORTS           16u
#define NUM_HASH_BUCKETS           256u

/* Action / sentinel return codes */
#define BRIDGE_FDB_FLOOD           0xFFFFFFFFu
#define BRIDGE_ACTION_BPDU         0xFFFFFFFEu
#define BRIDGE_ACTION_DROP         0xFFFFFFFDu
#define BRIDGE_INVALID_PORT        0xFFFFFFFFu

/* brdgsta.c */
#define CONFIG_BPDU_PACKET_SIZE    35u
#define TCN_BPDU_PACKET_SIZE       4u
#define BPDU_TYPE_CONFIG           0x00u
#define BPDU_TYPE_TCN              0x80u
#define BPDU_FLAG_TC               0x01u
#define BPDU_FLAG_TCA              0x80u
#define DEFAULT_MAX_AGE            (8u * 256u)
#define DEFAULT_HELLO_TIME         (2u * 256u)
#define DEFAULT_FORWARD_DELAY      (5u * 256u)
#define PORT_PRIORITY              0x8000u

/* Decode error codes */
#define BPDU_OK                    1
#define BPDU_ERR_NULL              (-1)
#define BPDU_ERR_LEN               (-2)
#define BPDU_ERR_HEADER            (-3)
#define BPDU_ERR_TYPE              (-4)
#define BPDU_ERR_TIMER_ZERO        (-5)

/* Static scratch buffer size for JS callers */
#define BRIDGE_WORK_BUF_SIZE       256u

/* ------------------------------------------------------------------ */
/* Static state (avoid large wasm32 stack frames)                     */
/* ------------------------------------------------------------------ */

typedef struct {
    uint8_t  mac[ETH_LENGTH_OF_ADDRESS];
    uint8_t  valid;
    uint8_t  pad;
    uint32_t port;
    uint32_t timestamp_ms;
} fdb_entry_t;

static fdb_entry_t g_fdb[BRIDGE_FDB_MAX_ENTRIES];
static uint32_t    g_fdb_timeout_ms = DEFAULT_MAX_TBL_AGE;
static uint32_t    g_port_state[BRIDGE_MAX_PORTS];
static uint8_t     g_work_buf[BRIDGE_WORK_BUF_SIZE];

/* brdgfwd.c: STA_MAC_ADDR = { 0x01, 0x80, 0xC2, 0x00, 0x00, 0x00 } */
static const uint8_t g_sta_mac[ETH_LENGTH_OF_ADDRESS] = {
    0x01u, 0x80u, 0xC2u, 0x00u, 0x00u, 0x00u
};

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (no libc memcpy/memset)                  */
/* ------------------------------------------------------------------ */

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t mac_eq(const uint8_t *a, const uint8_t *b) {
    uint32_t i;
    for (i = 0; i < ETH_LENGTH_OF_ADDRESS; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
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

static uint32_t is_multicast_mac_internal(const uint8_t *mac) {
    return (mac[0] & 0x01u) != 0u ? 1u : 0u;
}

static uint32_t is_sta_group_mac_internal(const uint8_t *mac) {
    return (mac[0] == g_sta_mac[0] &&
            mac[1] == g_sta_mac[1] &&
            mac[2] == g_sta_mac[2] &&
            mac[3] == g_sta_mac[3] &&
            mac[4] == g_sta_mac[4]) ? 1u : 0u;
}

static int32_t bridge_id_cmp_internal(const uint8_t *a, const uint8_t *b) {
    uint32_t i;
    for (i = 0; i < BRIDGE_ID_LEN; i++) {
        if (a[i] > b[i]) {
            return 1;
        }
        if (a[i] < b[i]) {
            return -1;
        }
    }
    return 0;
}

static uint32_t fdb_flush_port_internal(uint32_t port) {
    uint32_t i;
    uint32_t removed = 0u;
    for (i = 0; i < BRIDGE_FDB_MAX_ENTRIES; i++) {
        if (g_fdb[i].valid && g_fdb[i].port == port) {
            byte_zero(g_fdb[i].mac, ETH_LENGTH_OF_ADDRESS);
            g_fdb[i].valid = 0u;
            g_fdb[i].port = 0u;
            g_fdb[i].timestamp_ms = 0u;
            removed++;
        }
    }
    return removed;
}

static uint32_t fdb_learn_internal(const uint8_t *mac, uint32_t port, uint32_t now_ms) {
    uint32_t i;
    uint32_t free_idx = BRIDGE_FDB_MAX_ENTRIES;
    uint32_t oldest_idx = 0u;
    uint32_t oldest_age = 0u;

    /* brdgtbl.c: BrdgTblNoteAddress refuses non-unicast (multicast/broadcast) addresses */
    if (is_multicast_mac_internal(mac)) {
        return 0u;
    }

    for (i = 0; i < BRIDGE_FDB_MAX_ENTRIES; i++) {
        if (g_fdb[i].valid) {
            if (mac_eq(g_fdb[i].mac, mac)) {
                g_fdb[i].port = port;
                g_fdb[i].timestamp_ms = now_ms;
                return 2u; /* updated */
            }
            uint32_t age = now_ms - g_fdb[i].timestamp_ms;
            if (age >= oldest_age) {
                oldest_age = age;
                oldest_idx = i;
            }
        } else if (free_idx == BRIDGE_FDB_MAX_ENTRIES) {
            free_idx = i;
        }
    }

    uint32_t target = (free_idx < BRIDGE_FDB_MAX_ENTRIES) ? free_idx : oldest_idx;
    byte_copy(g_fdb[target].mac, mac, ETH_LENGTH_OF_ADDRESS);
    g_fdb[target].valid = 1u;
    g_fdb[target].port = port;
    g_fdb[target].timestamp_ms = now_ms;
    return 1u; /* inserted */
}

static uint32_t fdb_lookup_internal(const uint8_t *mac, uint32_t now_ms) {
    uint32_t i;

    if (is_multicast_mac_internal(mac)) {
        return BRIDGE_FDB_FLOOD;
    }

    for (i = 0; i < BRIDGE_FDB_MAX_ENTRIES; i++) {
        if (g_fdb[i].valid && mac_eq(g_fdb[i].mac, mac)) {
            if ((now_ms - g_fdb[i].timestamp_ms) >= g_fdb_timeout_ms) {
                /* Entry aged out */
                byte_zero(g_fdb[i].mac, ETH_LENGTH_OF_ADDRESS);
                g_fdb[i].valid = 0u;
                g_fdb[i].port = 0u;
                g_fdb[i].timestamp_ms = 0u;
                return BRIDGE_FDB_FLOOD;
            }
            return g_fdb[i].port;
        }
    }
    return BRIDGE_FDB_FLOOD;
}

/* ------------------------------------------------------------------ */
/* Work buffer accessors                                              */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t bridge_work_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_work_buf[0];
}

WASM_EXPORT
uint32_t bridge_work_buf_size(void) {
    return BRIDGE_WORK_BUF_SIZE;
}

/* ------------------------------------------------------------------ */
/* MAC helpers (brdgtbl.c, brdgfwd.c)                                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t bridge_is_multicast_mac(uint32_t mac_ptr) {
    if (mac_ptr == 0u) {
        return 0u;
    }
    return is_multicast_mac_internal((const uint8_t *)(uintptr_t)mac_ptr);
}

WASM_EXPORT
uint32_t bridge_is_sta_group_mac(uint32_t mac_ptr) {
    if (mac_ptr == 0u) {
        return 0u;
    }
    return is_sta_group_mac_internal((const uint8_t *)(uintptr_t)mac_ptr);
}

/* brdgtbl.c: BrdgTblHashAddress uses byte 4 masked by NUM_HASH_BUCKETS - 1 */
WASM_EXPORT
uint32_t bridge_fdb_hash_mac(uint32_t mac_ptr) {
    const uint8_t *mac;
    if (mac_ptr == 0u) {
        return 0u;
    }
    mac = (const uint8_t *)(uintptr_t)mac_ptr;
    return (uint32_t)(mac[ETH_LENGTH_OF_ADDRESS - 2u] & (NUM_HASH_BUCKETS - 1u));
}

/* ------------------------------------------------------------------ */
/* Forwarding Database (FDB) API (brdgtbl.h, brdgtbl.c)               */
/* ------------------------------------------------------------------ */

WASM_EXPORT
void bridge_fdb_init(void) {
    uint32_t i;
    for (i = 0; i < BRIDGE_FDB_MAX_ENTRIES; i++) {
        byte_zero(g_fdb[i].mac, ETH_LENGTH_OF_ADDRESS);
        g_fdb[i].valid = 0u;
        g_fdb[i].pad = 0u;
        g_fdb[i].port = 0u;
        g_fdb[i].timestamp_ms = 0u;
    }
    g_fdb_timeout_ms = DEFAULT_MAX_TBL_AGE;
}

WASM_EXPORT
void bridge_fdb_clear(void) {
    bridge_fdb_init();
}

WASM_EXPORT
void bridge_fdb_set_timeout(uint32_t timeout_ms) {
    g_fdb_timeout_ms = timeout_ms;
}

WASM_EXPORT
void bridge_fdb_revert_timeout(void) {
    g_fdb_timeout_ms = DEFAULT_MAX_TBL_AGE;
}

WASM_EXPORT
uint32_t bridge_fdb_get_timeout(void) {
    return g_fdb_timeout_ms;
}

WASM_EXPORT
uint32_t bridge_fdb_capacity(void) {
    return BRIDGE_FDB_MAX_ENTRIES;
}

WASM_EXPORT
uint32_t bridge_fdb_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0; i < BRIDGE_FDB_MAX_ENTRIES; i++) {
        if (g_fdb[i].valid) {
            count++;
        }
    }
    return count;
}

/* Returns 1 if inserted, 2 if updated, 0 if ignored (null or multicast src). */
WASM_EXPORT
uint32_t bridge_fdb_learn(uint32_t mac_ptr, uint32_t port, uint32_t now_ms) {
    if (mac_ptr == 0u) {
        return 0u;
    }
    return fdb_learn_internal((const uint8_t *)(uintptr_t)mac_ptr, port, now_ms);
}

/* Returns port id or BRIDGE_FDB_FLOOD (0xFFFFFFFF). */
WASM_EXPORT
uint32_t bridge_fdb_lookup(uint32_t mac_ptr, uint32_t now_ms) {
    if (mac_ptr == 0u) {
        return BRIDGE_FDB_FLOOD;
    }
    return fdb_lookup_internal((const uint8_t *)(uintptr_t)mac_ptr, now_ms);
}

/* Removes entries with (now_ms - timestamp_ms) >= max_age_ms. Returns count removed. */
WASM_EXPORT
uint32_t bridge_fdb_age_out(uint32_t now_ms, uint32_t max_age_ms) {
    uint32_t i;
    uint32_t removed = 0u;
    for (i = 0; i < BRIDGE_FDB_MAX_ENTRIES; i++) {
        if (g_fdb[i].valid && (now_ms - g_fdb[i].timestamp_ms) >= max_age_ms) {
            byte_zero(g_fdb[i].mac, ETH_LENGTH_OF_ADDRESS);
            g_fdb[i].valid = 0u;
            g_fdb[i].port = 0u;
            g_fdb[i].timestamp_ms = 0u;
            removed++;
        }
    }
    return removed;
}

/* Removes all entries for the given port (BrdgTblScrubAdapter). Returns count removed. */
WASM_EXPORT
uint32_t bridge_fdb_flush_port(uint32_t port) {
    return fdb_flush_port_internal(port);
}

/* ------------------------------------------------------------------ */
/* IEEE 802.1D STP BPDU codec (brdgsta.c)                             */
/* ------------------------------------------------------------------ */

/*
 * Encodes a 35-byte IEEE 802.1D Configuration BPDU matching
 * BrdgSTATransmitConfigBPDUPacket in brdgsta.c:
 *   [0..1]   protocol id = 0x0000
 *   [2]      version     = 0x00
 *   [3]      bpdu type   = 0x00
 *   [4]      flags       (bit 7: TCA, bit 0: TC)
 *   [5..12]  root id     (8 bytes)
 *   [13..16] root path cost (4 bytes BE)
 *   [17..24] bridge id   (8 bytes)
 *   [25..26] port id     (2 bytes BE)
 *   [27..28] message age (2 bytes BE, 1/256 s)
 *   [29..30] max age     (2 bytes BE, 1/256 s)
 *   [31..32] hello time  (2 bytes BE, 1/256 s)
 *   [33..34] fwd delay   (2 bytes BE, 1/256 s)
 */
WASM_EXPORT
uint32_t bridge_bpdu_encode_config(
    uint32_t out_ptr,
    uint32_t flags,
    uint32_t root_id_ptr,
    uint32_t root_path_cost,
    uint32_t bridge_id_ptr,
    uint32_t port_id,
    uint32_t msg_age,
    uint32_t max_age,
    uint32_t hello_time,
    uint32_t fwd_delay
) {
    uint8_t *out;
    if (out_ptr == 0u || root_id_ptr == 0u || bridge_id_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    out[0] = 0x00u;
    out[1] = 0x00u;
    out[2] = 0x00u;
    out[3] = BPDU_TYPE_CONFIG;
    out[4] = (uint8_t)(flags & (BPDU_FLAG_TCA | BPDU_FLAG_TC));
    byte_copy(out + 5, (const uint8_t *)(uintptr_t)root_id_ptr, BRIDGE_ID_LEN);
    write_be32(out + 13, root_path_cost);
    byte_copy(out + 17, (const uint8_t *)(uintptr_t)bridge_id_ptr, BRIDGE_ID_LEN);
    write_be16(out + 25, port_id);
    write_be16(out + 27, msg_age);
    write_be16(out + 29, max_age);
    write_be16(out + 31, hello_time);
    write_be16(out + 33, fwd_delay);
    return CONFIG_BPDU_PACKET_SIZE;
}

/*
 * Decodes and validates a 35-byte Configuration BPDU matching
 * BrdgSTAReceivePacket in brdgsta.c.
 * out_u32_ptr receives 6 uint32_t values (24 bytes):
 *   [0] root_path_cost
 *   [1] port_id
 *   [2] msg_age
 *   [3] max_age
 *   [4] hello_time
 *   [5] fwd_delay
 * out_flags_ptr receives 1 uint32_t (flags byte).
 * out_root_id_ptr and out_bridge_id_ptr each receive 8 bytes.
 * Any optional output pointer may be 0 to skip writing it.
 */
WASM_EXPORT
int32_t bridge_bpdu_decode_config(
    uint32_t in_ptr,
    uint32_t in_len,
    uint32_t out_flags_ptr,
    uint32_t out_root_id_ptr,
    uint32_t out_bridge_id_ptr,
    uint32_t out_u32_ptr
) {
    const uint8_t *in;
    uint32_t max_age;
    uint32_t hello_time;
    uint32_t fwd_delay;

    if (in_ptr == 0u) {
        return BPDU_ERR_NULL;
    }
    if (in_len < CONFIG_BPDU_PACKET_SIZE) {
        return BPDU_ERR_LEN;
    }

    in = (const uint8_t *)(uintptr_t)in_ptr;

    /* proto_id (2B) and version (1B) must be zero */
    if (in[0] != 0u || in[1] != 0u || in[2] != 0u) {
        return BPDU_ERR_HEADER;
    }
    if (in[3] != BPDU_TYPE_CONFIG) {
        return BPDU_ERR_TYPE;
    }

    max_age = read_be16(in + 29);
    hello_time = read_be16(in + 31);
    fwd_delay = read_be16(in + 33);

    /* brdgsta.c ignores BPDUs with zero MaxAge, HelloTime, or ForwardDelay */
    if (max_age == 0u || hello_time == 0u || fwd_delay == 0u) {
        return BPDU_ERR_TIMER_ZERO;
    }

    if (out_flags_ptr != 0u) {
        *(uint32_t *)(uintptr_t)out_flags_ptr = (uint32_t)in[4];
    }
    if (out_root_id_ptr != 0u) {
        byte_copy((uint8_t *)(uintptr_t)out_root_id_ptr, in + 5, BRIDGE_ID_LEN);
    }
    if (out_bridge_id_ptr != 0u) {
        byte_copy((uint8_t *)(uintptr_t)out_bridge_id_ptr, in + 17, BRIDGE_ID_LEN);
    }
    if (out_u32_ptr != 0u) {
        uint32_t *u = (uint32_t *)(uintptr_t)out_u32_ptr;
        u[0] = read_be32(in + 13); /* root_path_cost */
        u[1] = read_be16(in + 25); /* port_id */
        u[2] = read_be16(in + 27); /* msg_age */
        u[3] = max_age;
        u[4] = hello_time;
        u[5] = fwd_delay;
    }
    return BPDU_OK;
}

/* Encodes a 4-byte TCN BPDU (BrdgSTATransmitTCNPacket). */
WASM_EXPORT
uint32_t bridge_bpdu_encode_tcn(uint32_t out_ptr) {
    uint8_t *out;
    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    out[0] = 0x00u;
    out[1] = 0x00u;
    out[2] = 0x00u;
    out[3] = BPDU_TYPE_TCN;
    return TCN_BPDU_PACKET_SIZE;
}

/* Validates a 4-byte TCN BPDU (BrdgSTAReceivePacket). */
WASM_EXPORT
int32_t bridge_bpdu_decode_tcn(uint32_t in_ptr, uint32_t in_len) {
    const uint8_t *in;
    if (in_ptr == 0u) {
        return BPDU_ERR_NULL;
    }
    if (in_len < TCN_BPDU_PACKET_SIZE) {
        return BPDU_ERR_LEN;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    if (in[0] != 0u || in[1] != 0u || in[2] != 0u) {
        return BPDU_ERR_HEADER;
    }
    if (in[3] != BPDU_TYPE_TCN) {
        return BPDU_ERR_TYPE;
    }
    return BPDU_OK;
}

/* ------------------------------------------------------------------ */
/* STP Port State Machine (bioctl.h, brdgsta.c, brdgfwd.c)            */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t bridge_port_can_receive_bpdu(uint32_t state) {
    return (state == PORT_STATE_BLOCKING ||
            state == PORT_STATE_LISTENING ||
            state == PORT_STATE_LEARNING ||
            state == PORT_STATE_FORWARDING) ? 1u : 0u;
}

/* brdgfwd.c:1105 */
WASM_EXPORT
uint32_t bridge_port_can_learn_mac(uint32_t state) {
    return (state == PORT_STATE_LEARNING ||
            state == PORT_STATE_FORWARDING) ? 1u : 0u;
}

/* brdgfwd.c:1113 */
WASM_EXPORT
uint32_t bridge_port_can_forward_data(uint32_t state) {
    return (state == PORT_STATE_FORWARDING) ? 1u : 0u;
}

WASM_EXPORT
void bridge_port_init_all(void) {
    uint32_t i;
    for (i = 0; i < BRIDGE_MAX_PORTS; i++) {
        g_port_state[i] = PORT_STATE_DISABLED;
    }
}

WASM_EXPORT
uint32_t bridge_port_get_state(uint32_t port) {
    if (port >= BRIDGE_MAX_PORTS) {
        return BRIDGE_INVALID_PORT;
    }
    return g_port_state[port];
}

/*
 * Sets a port's STP state. When transitioning out of LEARNING/FORWARDING
 * into DISABLED/BLOCKING/LISTENING, scrubs that port's FDB entries.
 * Returns the new state, or BRIDGE_INVALID_PORT on invalid args.
 */
WASM_EXPORT
uint32_t bridge_port_set_state(uint32_t port, uint32_t new_state) {
    uint32_t old_state;
    if (port >= BRIDGE_MAX_PORTS || new_state > PORT_STATE_FORWARDING) {
        return BRIDGE_INVALID_PORT;
    }
    old_state = g_port_state[port];
    g_port_state[port] = new_state;
    if (bridge_port_can_learn_mac(old_state) && !bridge_port_can_learn_mac(new_state)) {
        fdb_flush_port_internal(port);
    }
    return new_state;
}

/*
 * Advances port state on ForwardDelay timer expiry (BrdgSTAForwardDelayTimerExpiry):
 *   LISTENING -> LEARNING
 *   LEARNING  -> FORWARDING
 * Other states remain unchanged.
 */
WASM_EXPORT
uint32_t bridge_port_step_timer(uint32_t port) {
    uint32_t state;
    if (port >= BRIDGE_MAX_PORTS) {
        return BRIDGE_INVALID_PORT;
    }
    state = g_port_state[port];
    if (state == PORT_STATE_LISTENING) {
        g_port_state[port] = PORT_STATE_LEARNING;
    } else if (state == PORT_STATE_LEARNING) {
        g_port_state[port] = PORT_STATE_FORWARDING;
    }
    return g_port_state[port];
}

/* ------------------------------------------------------------------ */
/* Bridge ID comparison & STP superiority (brdgsta.c)                 */
/* ------------------------------------------------------------------ */

/* brdgsta.c: BrdgSTABridgeIDCmp -> -1 (A < B), 0 (A == B), 1 (A > B) */
WASM_EXPORT
int32_t bridge_id_cmp(uint32_t id_a_ptr, uint32_t id_b_ptr) {
    if (id_a_ptr == 0u || id_b_ptr == 0u) {
        return 0;
    }
    return bridge_id_cmp_internal(
        (const uint8_t *)(uintptr_t)id_a_ptr,
        (const uint8_t *)(uintptr_t)id_b_ptr
    );
}

/*
 * IEEE 802.1D priority vector comparison (BrdgSTASupersedesPortInfo):
 * Returns 1 if vector A is strictly superior to vector B:
 *   1. lower root_id
 *   2. equal root_id, lower root_path_cost
 *   3. equal root_id & cost, lower sender_bridge_id
 *   4. equal root_id, cost & bridge_id, lower sender_port_id
 * Returns 0 otherwise.
 */
WASM_EXPORT
uint32_t bridge_bpdu_is_superior(
    uint32_t a_root_ptr,
    uint32_t a_cost,
    uint32_t a_bridge_ptr,
    uint32_t a_port_id,
    uint32_t b_root_ptr,
    uint32_t b_cost,
    uint32_t b_bridge_ptr,
    uint32_t b_port_id
) {
    int32_t cmp;
    if (a_root_ptr == 0u || a_bridge_ptr == 0u ||
        b_root_ptr == 0u || b_bridge_ptr == 0u) {
        return 0u;
    }

    cmp = bridge_id_cmp_internal(
        (const uint8_t *)(uintptr_t)a_root_ptr,
        (const uint8_t *)(uintptr_t)b_root_ptr
    );
    if (cmp < 0) {
        return 1u;
    }
    if (cmp > 0) {
        return 0u;
    }

    if (a_cost < b_cost) {
        return 1u;
    }
    if (a_cost > b_cost) {
        return 0u;
    }

    cmp = bridge_id_cmp_internal(
        (const uint8_t *)(uintptr_t)a_bridge_ptr,
        (const uint8_t *)(uintptr_t)b_bridge_ptr
    );
    if (cmp < 0) {
        return 1u;
    }
    if (cmp > 0) {
        return 0u;
    }

    return (a_port_id < b_port_id) ? 1u : 0u;
}

/*
 * brdgsta.c: BrdgSTALinkCostFromLinkSpeed
 * link_speed_100bps is reported in units of 100 bps (10 Mbps = 100,000).
 * Returns IEEE 802.1D-1990 recommended path cost (min 1, 0xFFFFFFFF if speed == 0).
 */
WASM_EXPORT
uint32_t bridge_link_cost_from_speed(uint32_t link_speed_100bps) {
    uint32_t cost;
    if (link_speed_100bps == 0u) {
        return 0xFFFFFFFFu;
    }
    cost = 10000000u / link_speed_100bps;
    return (cost == 0u) ? 1u : cost;
}

/* ------------------------------------------------------------------ */
/* Combined frame decision helper (brdgfwd.c)                         */
/* ------------------------------------------------------------------ */

/*
 * Evaluates an ingress frame on in_port according to NT 5.1 BrdgFwdReceive:
 *   - Reserved STA group address 01:80:C2:00:00:00 -> BRIDGE_ACTION_BPDU
 *   - Other reserved 01:80:C2:00:00:xx addresses   -> BRIDGE_ACTION_DROP
 *   - If port is LEARNING or FORWARDING, learn src_mac -> in_port
 *   - If port is not FORWARDING, return BRIDGE_ACTION_DROP
 *   - Lookup dst_mac: if hit == in_port return BRIDGE_ACTION_DROP
 *   - Otherwise return target port or BRIDGE_FDB_FLOOD
 */
WASM_EXPORT
uint32_t bridge_process_frame(
    uint32_t src_mac_ptr,
    uint32_t dst_mac_ptr,
    uint32_t in_port,
    uint32_t now_ms
) {
    const uint8_t *src;
    const uint8_t *dst;
    uint32_t state;
    uint32_t target;

    if (src_mac_ptr == 0u || dst_mac_ptr == 0u || in_port >= BRIDGE_MAX_PORTS) {
        return BRIDGE_ACTION_DROP;
    }

    src = (const uint8_t *)(uintptr_t)src_mac_ptr;
    dst = (const uint8_t *)(uintptr_t)dst_mac_ptr;

    if (is_sta_group_mac_internal(dst)) {
        if (dst[5] == g_sta_mac[5]) {
            return BRIDGE_ACTION_BPDU;
        }
        return BRIDGE_ACTION_DROP;
    }

    state = g_port_state[in_port];
    if (bridge_port_can_learn_mac(state)) {
        fdb_learn_internal(src, in_port, now_ms);
    }

    if (!bridge_port_can_forward_data(state)) {
        return BRIDGE_ACTION_DROP;
    }

    target = fdb_lookup_internal(dst, now_ms);
    if (target == in_port) {
        return BRIDGE_ACTION_DROP;
    }
    return target;
}
