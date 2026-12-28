/*
 * NT 5.1 (Windows XP SP1) PPP Bandwidth Allocation Control Protocol (BACP)
 * Freestanding C->WASM port.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   net/rras/ras/ppp/rasbacp/rasbacp.h   BACP_OPTION_FAVORED_PEER, BACPCB
 *   net/rras/ras/ppp/rasbacp/rasbacp.c   CreateMagicNumber, BacpInit,
 *                                        BacpBegin, BacpEnd, BacpReset,
 *                                        BacpThisLayerUp,
 *                                        BacpMakeConfigRequest,
 *                                        BacpMakeConfigResult,
 *                                        BacpConfigAckOrRejReceived,
 *                                        BacpConfigNakReceived, BacpGetInfo
 *   net/rras/ras/inc/pppcp.h             PPP_BACP_PROTOCOL, PPP_BAP_PROTOCOL,
 *                                        CONFIG_REQ, CONFIG_ACK, CONFIG_NAK,
 *                                        CONFIG_REJ, PROT_REJ, PPP_CONFIG,
 *                                        PPP_CONFIG_HDR_LEN, BAP_RESPONSE,
 *                                        BAP_RESPONSE_HDR_LEN, PPP_OPTION,
 *                                        PPP_OPTION_HDR_LEN
 *   net/rras/ras/ppp/engine/bap.h        BAP_PACKET_*, BAP_OPTION_*,
 *                                        BAP_SUB_OPTION_*, BAP_N_*,
 *                                        BAP_RESPONSE_*, BAP_TIMEOUT_FAV_PEER
 *   public/sdk/inc/raserror.h            RASBASE, ERROR_BUFFER_TOO_SMALL,
 *                                        ERROR_PPP_INVALID_PACKET
 *   public/sdk/inc/winerror.h            NO_ERROR, ERROR_INVALID_PARAMETER
 *
 * Freestanding wasm32 rules:
 *   - uint8_t / uint32_t exported params (avoid signext i8)
 *   - static byte loops instead of memcpy / memset / struct copy
 *   - static buffers only (avoid overflowing 64 KiB wasm32 stack)
 *   - no 64-bit multiplies (avoid __multi3)
 *   - zero imports
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants                                                          */
/* ------------------------------------------------------------------------- */

/* net/rras/ras/inc/pppcp.h */
#define PPP_BACP_PROTOCOL           0xC02Bu
#define PPP_BAP_PROTOCOL            0xC02Du

#define CONFIG_REQ                  1u
#define CONFIG_ACK                  2u
#define CONFIG_NAK                  3u
#define CONFIG_REJ                  4u
#define TERM_REQ                    5u
#define TERM_ACK                    6u
#define CODE_REJ                    7u
#define PROT_REJ                    8u

#define PPP_CONFIG_HDR_LEN          4u
#define BAP_RESPONSE_HDR_LEN        5u
#define PPP_OPTION_HDR_LEN          2u

/* net/rras/ras/ppp/rasbacp/rasbacp.h */
#define BACP_OPTION_FAVORED_PEER    0x01u
#define BACP_FAVORED_PEER_DATA_LEN  4u
#define BACP_FAVORED_PEER_OPT_LEN   (PPP_OPTION_HDR_LEN + BACP_FAVORED_PEER_DATA_LEN)
#define BACP_FAVORED_PEER_PKT_LEN   (PPP_CONFIG_HDR_LEN + BACP_FAVORED_PEER_OPT_LEN)

/* net/rras/ras/ppp/engine/bap.h: BAP packet types */
#define BAP_PACKET_CALL_REQ         0x01u
#define BAP_PACKET_CALL_RESP        0x02u
#define BAP_PACKET_CALLBACK_REQ     0x03u
#define BAP_PACKET_CALLBACK_RESP    0x04u
#define BAP_PACKET_DROP_REQ         0x05u
#define BAP_PACKET_DROP_RESP        0x06u
#define BAP_PACKET_STATUS_IND       0x07u
#define BAP_PACKET_STAT_RESP        0x08u
#define BAP_PACKET_LIMIT            0x08u

/* net/rras/ras/ppp/engine/bap.h: BAP option types */
#define BAP_OPTION_LINK_TYPE        0x01u
#define BAP_OPTION_PHONE_DELTA      0x02u
#define BAP_OPTION_NO_PH_NEEDED     0x03u
#define BAP_OPTION_REASON           0x04u
#define BAP_OPTION_LINK_DISC        0x05u
#define BAP_OPTION_CALL_STATUS      0x06u
#define BAP_OPTION_LIMIT            0x06u

/* net/rras/ras/ppp/engine/bap.h: BAP sub-option types */
#define BAP_SUB_OPTION_UNIQUE_DIGITS 0x01u
#define BAP_SUB_OPTION_SUBSCRIB_NUM  0x02u
#define BAP_SUB_OPTION_SUB_ADDR      0x03u

/* net/rras/ras/ppp/engine/bap.h: BAP option bitmasks */
#define BAP_N_LINK_TYPE             (1u << BAP_OPTION_LINK_TYPE)
#define BAP_N_PHONE_DELTA           (1u << BAP_OPTION_PHONE_DELTA)
#define BAP_N_NO_PH_NEEDED          (1u << BAP_OPTION_NO_PH_NEEDED)
#define BAP_N_REASON                (1u << BAP_OPTION_REASON)
#define BAP_N_LINK_DISC             (1u << BAP_OPTION_LINK_DISC)
#define BAP_N_CALL_STATUS           (1u << BAP_OPTION_CALL_STATUS)

/* net/rras/ras/ppp/engine/bap.h: BAP response codes */
#define BAP_RESPONSE_ACK            0x00u
#define BAP_RESPONSE_NAK            0x01u
#define BAP_RESPONSE_REJ            0x02u
#define BAP_RESPONSE_FULL_NAK       0x03u

/* net/rras/ras/ppp/engine/bap.h: favored peer timeout in seconds */
#define BAP_TIMEOUT_FAV_PEER        45u

/* public/sdk/inc/winerror.h and public/sdk/inc/raserror.h */
#define NO_ERROR                    0u
#define ERROR_INVALID_PARAMETER     87u
#define RASBASE                     600u
#define ERROR_BUFFER_TOO_SMALL      (RASBASE + 3u)     /* 603 */
#define ERROR_PPP_INVALID_PACKET    (RASBASE + 122u)   /* 722 */

/* BACP control-block states (mirrors PPP control protocol lifecycle) */
#define BACP_STATE_CLOSED           0u
#define BACP_STATE_INITIAL          1u
#define BACP_STATE_REQ_SENT         2u
#define BACP_STATE_ACK_RCVD         3u
#define BACP_STATE_ACK_SENT         4u
#define BACP_STATE_OPENED           5u

/* Favored-peer comparison results (RFC 2125 section 5.1) */
#define BACP_FAV_NONE               0u
#define BACP_FAV_LOCAL              1u
#define BACP_FAV_REMOTE             2u

/* Link discriminator check codes */
#define BAP_DISC_INVALID_ZERO       0u
#define BAP_DISC_OK                 1u
#define BAP_DISC_COLLISION_LOCAL    2u
#define BAP_DISC_COLLISION_PEER     3u

/* Stat IDs for bacp_get_stat */
#define BACP_STAT_REQ_SENT          0u
#define BACP_STAT_REQ_RCVD          1u
#define BACP_STAT_ACK_SENT          2u
#define BACP_STAT_ACK_RCVD          3u
#define BACP_STAT_NAK_SENT          4u
#define BACP_STAT_NAK_RCVD          5u
#define BACP_STAT_REJ_SENT          6u
#define BACP_STAT_REJ_RCVD          7u
#define BACP_STAT_INVALID_PKTS      8u
#define BACP_STAT_MAGIC_COLLISIONS  9u
#define BACP_STAT_LAYER_UP          10u
#define BACP_STAT_BAP_OPT_BUILT     11u
#define BACP_STAT_BAP_OPT_PARSED    12u
#define BACP_STAT_LINK_DISC_CHECKS  13u
#define BACP_STAT_LINK_DISC_MATCHES 14u
#define BACP_STAT_COUNT             15u

#define BACP_MAX_SESSIONS           8u
#define BACP_BUF_SIZE               256u
#define BACP_INVALID_SLOT           0xFFFFFFFFu

/* ------------------------------------------------------------------------- */
/* Static structures and buffers                                             */
/* ------------------------------------------------------------------------- */

/* Mirrors BACPCB from net/rras/ras/ppp/rasbacp/rasbacp.h */
typedef struct _BACP_SESSION {
    uint32_t in_use;
    uint32_t dwLocalMagicNumber;
    uint32_t dwRemoteMagicNumber;
    uint32_t state;
    uint32_t last_error;
    uint32_t last_packet_code;
    uint32_t rng_state;
    uint32_t local_link_disc;
    uint32_t peer_link_disc;
    uint32_t ack_sent;
    uint32_t ack_rcvd;
} BACP_SESSION;

static uint32_t g_initialized = 0u;
static BACP_SESSION g_sessions[BACP_MAX_SESSIONS];
static uint32_t g_stats[BACP_STAT_COUNT];

static uint8_t g_tx_buf[BACP_BUF_SIZE];
static uint32_t g_tx_len = 0u;
static uint8_t g_rx_buf[BACP_BUF_SIZE];
static uint8_t g_bap_buf[BACP_BUF_SIZE];
static uint32_t g_bap_len = 0u;

static uint32_t g_last_parse_error = NO_ERROR;
static uint32_t g_last_bap_speed = 0u;
static uint32_t g_last_bap_link_type = 0u;
static uint32_t g_last_bap_link_disc = 0u;
static uint32_t g_last_bap_call_status = 0u;
static uint32_t g_last_bap_call_action = 0u;

/* ------------------------------------------------------------------------- */
/* Freestanding byte and wire-format helpers (ppputil.h equivalents)         */
/* ------------------------------------------------------------------------- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static void host_to_wire16(uint32_t val, uint8_t *out) {
    out[0] = (uint8_t)((val >> 8u) & 0xFFu);
    out[1] = (uint8_t)(val & 0xFFu);
}

static uint32_t wire_to_host16(const uint8_t *in) {
    return ((uint32_t)in[0] << 8u) | (uint32_t)in[1];
}

static void host_to_wire32(uint32_t val, uint8_t *out) {
    out[0] = (uint8_t)((val >> 24u) & 0xFFu);
    out[1] = (uint8_t)((val >> 16u) & 0xFFu);
    out[2] = (uint8_t)((val >> 8u) & 0xFFu);
    out[3] = (uint8_t)(val & 0xFFu);
}

static uint32_t wire_to_host32(const uint8_t *in) {
    return ((uint32_t)in[0] << 24u) |
           ((uint32_t)in[1] << 16u) |
           ((uint32_t)in[2] << 8u)  |
           (uint32_t)in[3];
}

/*
 * Deterministic replacement for CreateMagicNumber() in rasbacp.c,
 * which called srand(GetCurrentTime()); return rand();
 * Always returns a non-zero 32-bit magic number.
 */
static uint32_t create_magic_number(BACP_SESSION *cb) {
    uint32_t x = cb->rng_state;
    if (x == 0u) {
        x = 0x6D2B79F5u;
    }
    x ^= (x << 13u);
    x ^= (x >> 17u);
    x ^= (x << 5u);
    if (x == 0u) {
        x = 0xA5A55A5Au;
    }
    cb->rng_state = x;
    return x;
}

static void reset_session_fields(BACP_SESSION *cb) {
    cb->in_use = 0u;
    cb->dwLocalMagicNumber = 0u;
    cb->dwRemoteMagicNumber = 0u;
    cb->state = BACP_STATE_CLOSED;
    cb->last_error = NO_ERROR;
    cb->last_packet_code = 0u;
    cb->rng_state = 0u;
    cb->local_link_disc = 0u;
    cb->peer_link_disc = 0u;
    cb->ack_sent = 0u;
    cb->ack_rcvd = 0u;
}

static BACP_SESSION *get_session(uint32_t slot) {
    if (slot >= BACP_MAX_SESSIONS) {
        return (BACP_SESSION *)0;
    }
    if (!g_sessions[slot].in_use) {
        return (BACP_SESSION *)0;
    }
    return &g_sessions[slot];
}

/* ------------------------------------------------------------------------- */
/* Buffer and metadata exports                                               */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t bacp_tx_ptr(void) {
    return (uint32_t)(uintptr_t)&g_tx_buf[0];
}

WASM_EXPORT uint32_t bacp_tx_len(void) {
    return g_tx_len;
}

WASM_EXPORT uint32_t bacp_rx_ptr(void) {
    return (uint32_t)(uintptr_t)&g_rx_buf[0];
}

WASM_EXPORT uint32_t bacp_bap_ptr(void) {
    return (uint32_t)(uintptr_t)&g_bap_buf[0];
}

WASM_EXPORT uint32_t bacp_bap_len(void) {
    return g_bap_len;
}

WASM_EXPORT uint32_t bacp_get_tx_byte(uint32_t idx) {
    if (idx >= BACP_BUF_SIZE) {
        return 0u;
    }
    return (uint32_t)g_tx_buf[idx];
}

WASM_EXPORT void bacp_set_rx_byte(uint32_t idx, uint8_t val) {
    if (idx < BACP_BUF_SIZE) {
        g_rx_buf[idx] = val;
    }
}

WASM_EXPORT uint32_t bacp_get_bap_byte(uint32_t idx) {
    if (idx >= BACP_BUF_SIZE) {
        return 0u;
    }
    return (uint32_t)g_bap_buf[idx];
}

WASM_EXPORT void bacp_set_bap_byte(uint32_t idx, uint8_t val) {
    if (idx < BACP_BUF_SIZE) {
        g_bap_buf[idx] = val;
    }
}

WASM_EXPORT void bacp_clear_buffers(void) {
    zero_bytes(g_tx_buf, BACP_BUF_SIZE);
    zero_bytes(g_rx_buf, BACP_BUF_SIZE);
    zero_bytes(g_bap_buf, BACP_BUF_SIZE);
    g_tx_len = 0u;
    g_bap_len = 0u;
}

WASM_EXPORT uint32_t bacp_get_protocol_id(void) {
    return PPP_BACP_PROTOCOL;
}

WASM_EXPORT uint32_t bacp_get_bap_protocol_id(void) {
    return PPP_BAP_PROTOCOL;
}

WASM_EXPORT uint32_t bacp_get_recognize_code(void) {
    return PROT_REJ;
}

WASM_EXPORT uint32_t bacp_get_option_type(void) {
    return BACP_OPTION_FAVORED_PEER;
}

WASM_EXPORT uint32_t bacp_get_fav_peer_timeout(void) {
    return BAP_TIMEOUT_FAV_PEER;
}

WASM_EXPORT uint32_t bacp_get_last_parse_error(void) {
    return g_last_parse_error;
}

/* ------------------------------------------------------------------------- */
/* BacpInit / BacpGetInfo / BacpBegin / BacpEnd / BacpReset / BacpThisLayerUp*/
/* ------------------------------------------------------------------------- */

/*
 * Mirrors BacpInit() in net/rras/ras/ppp/rasbacp/rasbacp.c.
 */
WASM_EXPORT uint32_t bacp_init(uint32_t f_initialize) {
    uint32_t i;
    if (f_initialize && !g_initialized) {
        g_initialized = 1u;
        for (i = 0u; i < BACP_MAX_SESSIONS; i++) {
            reset_session_fields(&g_sessions[i]);
        }
        for (i = 0u; i < BACP_STAT_COUNT; i++) {
            g_stats[i] = 0u;
        }
        bacp_clear_buffers();
    } else if (!f_initialize && g_initialized) {
        g_initialized = 0u;
        for (i = 0u; i < BACP_MAX_SESSIONS; i++) {
            reset_session_fields(&g_sessions[i]);
        }
    }
    return NO_ERROR;
}

/*
 * Mirrors BacpGetInfo() protocol validation in rasbacp.c.
 * Accepts only PPP_BACP_PROTOCOL (0xC02B).
 */
WASM_EXPORT uint32_t bacp_get_info(uint32_t protocol_id) {
    if (protocol_id != PPP_BACP_PROTOCOL) {
        return ERROR_INVALID_PARAMETER;
    }
    return NO_ERROR;
}

/*
 * Mirrors BacpBegin() in rasbacp.c.
 * Allocates a BACPCB slot from the static pool.
 */
WASM_EXPORT uint32_t bacp_begin(uint32_t seed) {
    uint32_t i;
    if (!g_initialized) {
        (void)bacp_init(1u);
    }
    for (i = 0u; i < BACP_MAX_SESSIONS; i++) {
        if (!g_sessions[i].in_use) {
            reset_session_fields(&g_sessions[i]);
            g_sessions[i].in_use = 1u;
            g_sessions[i].state = BACP_STATE_INITIAL;
            g_sessions[i].rng_state = seed ? seed : (0x9E3779B9u ^ (i + 1u));
            return i;
        }
    }
    return BACP_INVALID_SLOT;
}

/*
 * Mirrors BacpEnd() in rasbacp.c.
 */
WASM_EXPORT uint32_t bacp_end(uint32_t slot) {
    if (slot >= BACP_MAX_SESSIONS) {
        return ERROR_INVALID_PARAMETER;
    }
    reset_session_fields(&g_sessions[slot]);
    return NO_ERROR;
}

/*
 * Mirrors BacpReset() in rasbacp.c.
 * Generates a fresh dwLocalMagicNumber and zeroes dwRemoteMagicNumber.
 */
WASM_EXPORT uint32_t bacp_reset(uint32_t slot, uint32_t seed) {
    BACP_SESSION *cb = get_session(slot);
    if (!cb) {
        return ERROR_INVALID_PARAMETER;
    }
    if (seed != 0u) {
        cb->rng_state = seed;
    }
    cb->dwLocalMagicNumber = create_magic_number(cb);
    cb->dwRemoteMagicNumber = 0u;
    cb->state = BACP_STATE_INITIAL;
    cb->last_error = NO_ERROR;
    cb->last_packet_code = 0u;
    cb->ack_sent = 0u;
    cb->ack_rcvd = 0u;
    return NO_ERROR;
}

/*
 * Mirrors BacpThisLayerUp() in rasbacp.c.
 */
WASM_EXPORT uint32_t bacp_this_layer_up(uint32_t slot) {
    BACP_SESSION *cb = get_session(slot);
    if (!cb) {
        return ERROR_INVALID_PARAMETER;
    }
    cb->state = BACP_STATE_OPENED;
    cb->last_error = NO_ERROR;
    g_stats[BACP_STAT_LAYER_UP]++;
    return NO_ERROR;
}

WASM_EXPORT uint32_t bacp_set_local_magic(uint32_t slot, uint32_t magic) {
    BACP_SESSION *cb = get_session(slot);
    if (!cb) {
        return ERROR_INVALID_PARAMETER;
    }
    cb->dwLocalMagicNumber = magic;
    return NO_ERROR;
}

WASM_EXPORT uint32_t bacp_get_local_magic(uint32_t slot) {
    BACP_SESSION *cb = get_session(slot);
    if (!cb) {
        return 0u;
    }
    return cb->dwLocalMagicNumber;
}

WASM_EXPORT uint32_t bacp_get_remote_magic(uint32_t slot) {
    BACP_SESSION *cb = get_session(slot);
    if (!cb) {
        return 0u;
    }
    return cb->dwRemoteMagicNumber;
}

WASM_EXPORT uint32_t bacp_get_state(uint32_t slot) {
    BACP_SESSION *cb = get_session(slot);
    if (!cb) {
        return BACP_STATE_CLOSED;
    }
    return cb->state;
}

WASM_EXPORT uint32_t bacp_get_last_error(uint32_t slot) {
    BACP_SESSION *cb = get_session(slot);
    if (!cb) {
        return ERROR_INVALID_PARAMETER;
    }
    return cb->last_error;
}

WASM_EXPORT uint32_t bacp_get_last_packet_code(uint32_t slot) {
    BACP_SESSION *cb = get_session(slot);
    if (!cb) {
        return 0u;
    }
    return cb->last_packet_code;
}

/*
 * Favored-peer comparison (RFC 2125 section 5.1).
 * The peer with the lower non-zero magic number is favored.
 */
WASM_EXPORT uint32_t bacp_is_favored_peer(uint32_t slot) {
    BACP_SESSION *cb = get_session(slot);
    if (!cb) {
        return BACP_FAV_NONE;
    }
    if (cb->dwLocalMagicNumber == 0u || cb->dwRemoteMagicNumber == 0u) {
        return BACP_FAV_NONE;
    }
    if (cb->dwLocalMagicNumber == cb->dwRemoteMagicNumber) {
        return BACP_FAV_NONE;
    }
    return (cb->dwLocalMagicNumber < cb->dwRemoteMagicNumber)
        ? BACP_FAV_LOCAL
        : BACP_FAV_REMOTE;
}

/* ------------------------------------------------------------------------- */
/* BACP config packet construction and validation (rasbacp.c)                */
/* ------------------------------------------------------------------------- */

/*
 * Mirrors BacpMakeConfigRequest() in net/rras/ras/ppp/rasbacp/rasbacp.c.
 * Writes the CONFIG_REQ packet into g_tx_buf and sets g_tx_len.
 */
WASM_EXPORT uint32_t bacp_make_config_request(uint32_t slot, uint32_t id, uint32_t buf_cap) {
    BACP_SESSION *cb = get_session(slot);
    if (!cb) {
        return ERROR_INVALID_PARAMETER;
    }
    if (buf_cap > BACP_BUF_SIZE) {
        buf_cap = BACP_BUF_SIZE;
    }
    if (buf_cap < BACP_FAVORED_PEER_PKT_LEN) {
        cb->last_error = ERROR_BUFFER_TOO_SMALL;
        return ERROR_BUFFER_TOO_SMALL;
    }

    g_tx_buf[0] = (uint8_t)CONFIG_REQ;
    g_tx_buf[1] = (uint8_t)(id & 0xFFu);
    host_to_wire16(BACP_FAVORED_PEER_PKT_LEN, &g_tx_buf[2]);

    g_tx_buf[4] = (uint8_t)BACP_OPTION_FAVORED_PEER;
    g_tx_buf[5] = (uint8_t)BACP_FAVORED_PEER_OPT_LEN;
    host_to_wire32(cb->dwLocalMagicNumber, &g_tx_buf[6]);

    g_tx_len = BACP_FAVORED_PEER_PKT_LEN;
    cb->last_packet_code = CONFIG_REQ;
    cb->last_error = NO_ERROR;
    if (cb->state == BACP_STATE_INITIAL || cb->state == BACP_STATE_CLOSED) {
        cb->state = BACP_STATE_REQ_SENT;
    }
    g_stats[BACP_STAT_REQ_SENT]++;
    return NO_ERROR;
}

/*
 * Mirrors BacpMakeConfigResult() in net/rras/ras/ppp/rasbacp/rasbacp.c.
 * Reads incoming CONFIG_REQ from g_rx_buf[0..rx_len) and writes ACK/NAK/REJ
 * into g_tx_buf, preserving NT 5.1 escalation rules (ACK -> NAK -> REJ) and
 * fRejectNaks conversion of NAK into REJ.
 */
WASM_EXPORT uint32_t bacp_make_config_result(
    uint32_t slot,
    uint32_t rx_len,
    uint32_t tx_cap,
    uint32_t f_reject_naks
) {
    BACP_SESSION *cb = get_session(slot);
    uint32_t recv_pkt_len;
    int32_t l_recv_len;
    int32_t l_send_len;
    uint32_t recv_off;
    uint32_t send_off;
    uint32_t result_type = CONFIG_ACK;
    uint32_t result;
    uint32_t opt_type;
    uint32_t opt_len;
    uint32_t magic;

    if (!cb) {
        return ERROR_INVALID_PARAMETER;
    }
    if (rx_len > BACP_BUF_SIZE) {
        rx_len = BACP_BUF_SIZE;
    }
    if (tx_cap > BACP_BUF_SIZE) {
        tx_cap = BACP_BUF_SIZE;
    }
    if (rx_len < PPP_CONFIG_HDR_LEN) {
        cb->last_error = ERROR_PPP_INVALID_PACKET;
        g_stats[BACP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    if (tx_cap < PPP_CONFIG_HDR_LEN) {
        cb->last_error = ERROR_BUFFER_TOO_SMALL;
        return ERROR_BUFFER_TOO_SMALL;
    }

    recv_pkt_len = wire_to_host16(&g_rx_buf[2]);
    if (recv_pkt_len < PPP_CONFIG_HDR_LEN || recv_pkt_len > rx_len) {
        cb->last_error = ERROR_PPP_INVALID_PACKET;
        g_stats[BACP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }

    g_stats[BACP_STAT_REQ_RCVD]++;

    l_recv_len = (int32_t)(recv_pkt_len - PPP_CONFIG_HDR_LEN);
    l_send_len = (int32_t)(tx_cap - PPP_CONFIG_HDR_LEN);
    recv_off = PPP_CONFIG_HDR_LEN;
    send_off = PPP_CONFIG_HDR_LEN;

    while (l_recv_len > 0) {
        opt_type = (uint32_t)g_rx_buf[recv_off];
        opt_len = (uint32_t)g_rx_buf[recv_off + 1u];

        if (opt_len == 0u || (int32_t)opt_len > l_recv_len || opt_len < PPP_OPTION_HDR_LEN) {
            cb->last_error = ERROR_PPP_INVALID_PACKET;
            g_stats[BACP_STAT_INVALID_PKTS]++;
            return ERROR_PPP_INVALID_PACKET;
        }
        l_recv_len -= (int32_t)opt_len;

        /* Only BACP_OPTION_FAVORED_PEER (length 6) is recognized. */
        if (opt_len != BACP_FAVORED_PEER_OPT_LEN || opt_type != BACP_OPTION_FAVORED_PEER) {
            result = CONFIG_REJ;
        } else {
            magic = wire_to_host32(&g_rx_buf[recv_off + PPP_OPTION_HDR_LEN]);
            cb->dwRemoteMagicNumber = magic;

            /* A magic number of 0 or equal to local magic must be Nak'd. */
            if (magic == 0u || magic == cb->dwLocalMagicNumber) {
                uint32_t suggested = create_magic_number(cb);
                if (suggested == cb->dwLocalMagicNumber) {
                    suggested ^= 0x00010001u;
                    if (suggested == 0u) {
                        suggested = 1u;
                    }
                }
                cb->dwRemoteMagicNumber = suggested;
                g_stats[BACP_STAT_MAGIC_COLLISIONS]++;
                result = CONFIG_NAK;
            } else {
                result = CONFIG_ACK;
            }
        }

        /* Escalate result buffer: ACK -> NAK -> REJ. */
        if (((result_type == CONFIG_ACK) && (result != CONFIG_ACK)) ||
            ((result_type == CONFIG_NAK) && (result == CONFIG_REJ))) {
            result_type = result;
            send_off = PPP_CONFIG_HDR_LEN;
            l_send_len = (int32_t)(tx_cap - PPP_CONFIG_HDR_LEN);
        }

        if (result == result_type) {
            if ((result == CONFIG_REJ) || ((result == CONFIG_NAK) && f_reject_naks)) {
                if ((int32_t)opt_len > l_send_len) {
                    cb->last_error = ERROR_BUFFER_TOO_SMALL;
                    return ERROR_BUFFER_TOO_SMALL;
                }
                copy_bytes(&g_tx_buf[send_off], &g_rx_buf[recv_off], opt_len);
                send_off += opt_len;
                l_send_len -= (int32_t)opt_len;
            } else {
                if ((int32_t)BACP_FAVORED_PEER_OPT_LEN > l_send_len) {
                    cb->last_error = ERROR_BUFFER_TOO_SMALL;
                    return ERROR_BUFFER_TOO_SMALL;
                }
                g_tx_buf[send_off] = (uint8_t)BACP_OPTION_FAVORED_PEER;
                g_tx_buf[send_off + 1u] = (uint8_t)BACP_FAVORED_PEER_OPT_LEN;
                host_to_wire32(cb->dwRemoteMagicNumber, &g_tx_buf[send_off + PPP_OPTION_HDR_LEN]);
                send_off += BACP_FAVORED_PEER_OPT_LEN;
                l_send_len -= (int32_t)BACP_FAVORED_PEER_OPT_LEN;
            }
        }

        recv_off += opt_len;
    }

    if ((result_type == CONFIG_NAK) && f_reject_naks) {
        g_tx_buf[0] = (uint8_t)CONFIG_REJ;
    } else {
        g_tx_buf[0] = (uint8_t)result_type;
    }
    g_tx_buf[1] = g_rx_buf[1];
    g_tx_len = tx_cap - (uint32_t)l_send_len;
    host_to_wire16(g_tx_len, &g_tx_buf[2]);

    cb->last_packet_code = (uint32_t)g_tx_buf[0];
    cb->last_error = NO_ERROR;

    if (cb->last_packet_code == CONFIG_ACK) {
        cb->ack_sent = 1u;
        g_stats[BACP_STAT_ACK_SENT]++;
        if (cb->ack_rcvd) {
            cb->state = BACP_STATE_OPENED;
        } else {
            cb->state = BACP_STATE_ACK_SENT;
        }
    } else if (cb->last_packet_code == CONFIG_NAK) {
        g_stats[BACP_STAT_NAK_SENT]++;
    } else {
        g_stats[BACP_STAT_REJ_SENT]++;
    }

    return NO_ERROR;
}

/*
 * Mirrors BacpConfigAckOrRejReceived() in net/rras/ras/ppp/rasbacp/rasbacp.c.
 */
static uint32_t check_ack_or_rej(uint32_t slot, uint32_t rx_len, uint32_t is_ack) {
    BACP_SESSION *cb = get_session(slot);
    uint32_t pkt_len;
    uint32_t opt_type;
    uint32_t opt_len;
    uint32_t magic;

    if (!cb) {
        return ERROR_INVALID_PARAMETER;
    }
    if (rx_len > BACP_BUF_SIZE || rx_len < BACP_FAVORED_PEER_PKT_LEN) {
        cb->last_error = ERROR_PPP_INVALID_PACKET;
        g_stats[BACP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }

    pkt_len = wire_to_host16(&g_rx_buf[2]);
    opt_type = (uint32_t)g_rx_buf[4];
    opt_len = (uint32_t)g_rx_buf[5];
    magic = wire_to_host32(&g_rx_buf[6]);

    if (pkt_len != BACP_FAVORED_PEER_PKT_LEN ||
        opt_type != BACP_OPTION_FAVORED_PEER ||
        opt_len != BACP_FAVORED_PEER_OPT_LEN ||
        magic != cb->dwLocalMagicNumber) {
        cb->last_error = ERROR_PPP_INVALID_PACKET;
        g_stats[BACP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }

    cb->last_error = NO_ERROR;
    if (is_ack) {
        cb->last_packet_code = CONFIG_ACK;
        cb->ack_rcvd = 1u;
        g_stats[BACP_STAT_ACK_RCVD]++;
        if (cb->ack_sent) {
            cb->state = BACP_STATE_OPENED;
        } else {
            cb->state = BACP_STATE_ACK_RCVD;
        }
    } else {
        cb->last_packet_code = CONFIG_REJ;
        g_stats[BACP_STAT_REJ_RCVD]++;
    }
    return NO_ERROR;
}

WASM_EXPORT uint32_t bacp_config_ack_received(uint32_t slot, uint32_t rx_len) {
    return check_ack_or_rej(slot, rx_len, 1u);
}

WASM_EXPORT uint32_t bacp_config_rej_received(uint32_t slot, uint32_t rx_len) {
    return check_ack_or_rej(slot, rx_len, 0u);
}

/*
 * Mirrors BacpConfigNakReceived() in net/rras/ras/ppp/rasbacp/rasbacp.c.
 */
WASM_EXPORT uint32_t bacp_config_nak_received(uint32_t slot, uint32_t rx_len) {
    BACP_SESSION *cb = get_session(slot);
    uint32_t pkt_len;
    int32_t l_recv_len;
    uint32_t off;
    uint32_t opt_type;
    uint32_t opt_len;

    if (!cb) {
        return ERROR_INVALID_PARAMETER;
    }
    if (rx_len > BACP_BUF_SIZE) {
        rx_len = BACP_BUF_SIZE;
    }
    if (rx_len < PPP_CONFIG_HDR_LEN) {
        cb->last_error = ERROR_PPP_INVALID_PACKET;
        g_stats[BACP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }

    pkt_len = wire_to_host16(&g_rx_buf[2]);
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > rx_len) {
        cb->last_error = ERROR_PPP_INVALID_PACKET;
        g_stats[BACP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }

    l_recv_len = (int32_t)(pkt_len - PPP_CONFIG_HDR_LEN);
    off = PPP_CONFIG_HDR_LEN;

    while (l_recv_len > 0) {
        opt_type = (uint32_t)g_rx_buf[off];
        opt_len = (uint32_t)g_rx_buf[off + 1u];

        if (opt_len == 0u || (int32_t)opt_len > l_recv_len || opt_len < PPP_OPTION_HDR_LEN) {
            cb->last_error = ERROR_PPP_INVALID_PACKET;
            g_stats[BACP_STAT_INVALID_PKTS]++;
            return ERROR_PPP_INVALID_PACKET;
        }
        l_recv_len -= (int32_t)opt_len;

        if (opt_type == BACP_OPTION_FAVORED_PEER && opt_len == BACP_FAVORED_PEER_OPT_LEN) {
            cb->dwLocalMagicNumber = wire_to_host32(&g_rx_buf[off + PPP_OPTION_HDR_LEN]);
        }

        off += opt_len;
    }

    cb->last_packet_code = CONFIG_NAK;
    cb->last_error = NO_ERROR;
    cb->state = BACP_STATE_REQ_SENT;
    g_stats[BACP_STAT_NAK_RCVD]++;
    return NO_ERROR;
}

/* ------------------------------------------------------------------------- */
/* BACP favored-peer option build / parse helpers                            */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t bacp_build_option(uint32_t opt_type, uint32_t magic, uint32_t out_off, uint32_t out_cap) {
    if (out_off > BACP_BUF_SIZE || out_cap > BACP_BUF_SIZE - out_off) {
        return 0u;
    }
    if (out_cap < BACP_FAVORED_PEER_OPT_LEN) {
        return 0u;
    }
    g_tx_buf[out_off] = (uint8_t)(opt_type & 0xFFu);
    g_tx_buf[out_off + 1u] = (uint8_t)BACP_FAVORED_PEER_OPT_LEN;
    host_to_wire32(magic, &g_tx_buf[out_off + PPP_OPTION_HDR_LEN]);
    if (out_off + BACP_FAVORED_PEER_OPT_LEN > g_tx_len) {
        g_tx_len = out_off + BACP_FAVORED_PEER_OPT_LEN;
    }
    return BACP_FAVORED_PEER_OPT_LEN;
}

WASM_EXPORT uint32_t bacp_parse_option(uint32_t off, uint32_t avail_len) {
    uint32_t opt_type;
    uint32_t opt_len;
    if (off >= BACP_BUF_SIZE || avail_len > BACP_BUF_SIZE - off) {
        g_last_parse_error = ERROR_PPP_INVALID_PACKET;
        return 0u;
    }
    if (avail_len < BACP_FAVORED_PEER_OPT_LEN) {
        g_last_parse_error = ERROR_PPP_INVALID_PACKET;
        return 0u;
    }
    opt_type = (uint32_t)g_rx_buf[off];
    opt_len = (uint32_t)g_rx_buf[off + 1u];
    if (opt_type != BACP_OPTION_FAVORED_PEER || opt_len != BACP_FAVORED_PEER_OPT_LEN) {
        g_last_parse_error = ERROR_PPP_INVALID_PACKET;
        return 0u;
    }
    g_last_parse_error = NO_ERROR;
    return wire_to_host32(&g_rx_buf[off + PPP_OPTION_HDR_LEN]);
}

/* ------------------------------------------------------------------------- */
/* BAP option build / parse / link-discriminator helpers (engine/bap.h)      */
/* ------------------------------------------------------------------------- */

/*
 * Build BAP_OPTION_LINK_TYPE (0x01): type(1), len(7), speed(4 BE), link_type(1).
 * Ref: net/rras/ras/ppp/engine/bap.h, bap.c.
 */
WASM_EXPORT uint32_t bap_build_link_type_option(
    uint32_t speed_bps,
    uint32_t link_type,
    uint32_t out_off,
    uint32_t out_cap
) {
    if (out_off > BACP_BUF_SIZE || out_cap > BACP_BUF_SIZE - out_off || out_cap < 7u) {
        return 0u;
    }
    g_bap_buf[out_off] = (uint8_t)BAP_OPTION_LINK_TYPE;
    g_bap_buf[out_off + 1u] = 7u;
    host_to_wire32(speed_bps, &g_bap_buf[out_off + 2u]);
    g_bap_buf[out_off + 6u] = (uint8_t)(link_type & 0xFFu);
    if (out_off + 7u > g_bap_len) {
        g_bap_len = out_off + 7u;
    }
    g_stats[BACP_STAT_BAP_OPT_BUILT]++;
    return 7u;
}

/*
 * Build BAP_OPTION_NO_PH_NEEDED (0x03): type(1), len(2).
 */
WASM_EXPORT uint32_t bap_build_no_ph_needed_option(uint32_t out_off, uint32_t out_cap) {
    if (out_off > BACP_BUF_SIZE || out_cap > BACP_BUF_SIZE - out_off || out_cap < 2u) {
        return 0u;
    }
    g_bap_buf[out_off] = (uint8_t)BAP_OPTION_NO_PH_NEEDED;
    g_bap_buf[out_off + 1u] = 2u;
    if (out_off + 2u > g_bap_len) {
        g_bap_len = out_off + 2u;
    }
    g_stats[BACP_STAT_BAP_OPT_BUILT]++;
    return 2u;
}

/*
 * Build BAP_OPTION_LINK_DISC (0x05): type(1), len(4), discriminator(2 BE).
 */
WASM_EXPORT uint32_t bap_build_link_disc_option(
    uint32_t discriminator,
    uint32_t out_off,
    uint32_t out_cap
) {
    if (out_off > BACP_BUF_SIZE || out_cap > BACP_BUF_SIZE - out_off || out_cap < 4u) {
        return 0u;
    }
    g_bap_buf[out_off] = (uint8_t)BAP_OPTION_LINK_DISC;
    g_bap_buf[out_off + 1u] = 4u;
    host_to_wire16(discriminator & 0xFFFFu, &g_bap_buf[out_off + 2u]);
    if (out_off + 4u > g_bap_len) {
        g_bap_len = out_off + 4u;
    }
    g_stats[BACP_STAT_BAP_OPT_BUILT]++;
    return 4u;
}

/*
 * Build BAP_OPTION_CALL_STATUS (0x06): type(1), len(4), status(1), action(1).
 */
WASM_EXPORT uint32_t bap_build_call_status_option(
    uint32_t status,
    uint32_t action,
    uint32_t out_off,
    uint32_t out_cap
) {
    if (out_off > BACP_BUF_SIZE || out_cap > BACP_BUF_SIZE - out_off || out_cap < 4u) {
        return 0u;
    }
    g_bap_buf[out_off] = (uint8_t)BAP_OPTION_CALL_STATUS;
    g_bap_buf[out_off + 1u] = 4u;
    g_bap_buf[out_off + 2u] = (uint8_t)(status & 0xFFu);
    g_bap_buf[out_off + 3u] = (uint8_t)(action & 0xFFu);
    if (out_off + 4u > g_bap_len) {
        g_bap_len = out_off + 4u;
    }
    g_stats[BACP_STAT_BAP_OPT_BUILT]++;
    return 4u;
}

/*
 * Parse BAP options in g_bap_buf[off..off+len).
 * Returns bitmask of BAP_N_* options seen, or 0xFFFFFFFF on invalid packet.
 */
WASM_EXPORT uint32_t bap_parse_options(uint32_t off, uint32_t len) {
    uint32_t end;
    uint32_t mask = 0u;
    uint32_t opt_type;
    uint32_t opt_len;

    if (off > BACP_BUF_SIZE || len > BACP_BUF_SIZE - off) {
        g_last_parse_error = ERROR_PPP_INVALID_PACKET;
        g_stats[BACP_STAT_INVALID_PKTS]++;
        return 0xFFFFFFFFu;
    }
    end = off + len;
    g_last_bap_speed = 0u;
    g_last_bap_link_type = 0u;
    g_last_bap_link_disc = 0u;
    g_last_bap_call_status = 0u;
    g_last_bap_call_action = 0u;

    while (off < end) {
        if (end - off < PPP_OPTION_HDR_LEN) {
            g_last_parse_error = ERROR_PPP_INVALID_PACKET;
            g_stats[BACP_STAT_INVALID_PKTS]++;
            return 0xFFFFFFFFu;
        }
        opt_type = (uint32_t)g_bap_buf[off];
        opt_len = (uint32_t)g_bap_buf[off + 1u];
        if (opt_len < PPP_OPTION_HDR_LEN || opt_len > (end - off)) {
            g_last_parse_error = ERROR_PPP_INVALID_PACKET;
            g_stats[BACP_STAT_INVALID_PKTS]++;
            return 0xFFFFFFFFu;
        }

        switch (opt_type) {
        case BAP_OPTION_LINK_TYPE:
            if (opt_len != 7u) {
                g_last_parse_error = ERROR_PPP_INVALID_PACKET;
                g_stats[BACP_STAT_INVALID_PKTS]++;
                return 0xFFFFFFFFu;
            }
            g_last_bap_speed = wire_to_host32(&g_bap_buf[off + 2u]);
            g_last_bap_link_type = (uint32_t)g_bap_buf[off + 6u];
            mask |= BAP_N_LINK_TYPE;
            break;
        case BAP_OPTION_PHONE_DELTA:
            if (opt_len < 4u) {
                g_last_parse_error = ERROR_PPP_INVALID_PACKET;
                g_stats[BACP_STAT_INVALID_PKTS]++;
                return 0xFFFFFFFFu;
            }
            mask |= BAP_N_PHONE_DELTA;
            break;
        case BAP_OPTION_NO_PH_NEEDED:
            if (opt_len != 2u) {
                g_last_parse_error = ERROR_PPP_INVALID_PACKET;
                g_stats[BACP_STAT_INVALID_PKTS]++;
                return 0xFFFFFFFFu;
            }
            mask |= BAP_N_NO_PH_NEEDED;
            break;
        case BAP_OPTION_REASON:
            mask |= BAP_N_REASON;
            break;
        case BAP_OPTION_LINK_DISC:
            if (opt_len != 4u) {
                g_last_parse_error = ERROR_PPP_INVALID_PACKET;
                g_stats[BACP_STAT_INVALID_PKTS]++;
                return 0xFFFFFFFFu;
            }
            g_last_bap_link_disc = wire_to_host16(&g_bap_buf[off + 2u]);
            mask |= BAP_N_LINK_DISC;
            break;
        case BAP_OPTION_CALL_STATUS:
            if (opt_len != 4u) {
                g_last_parse_error = ERROR_PPP_INVALID_PACKET;
                g_stats[BACP_STAT_INVALID_PKTS]++;
                return 0xFFFFFFFFu;
            }
            g_last_bap_call_status = (uint32_t)g_bap_buf[off + 2u];
            g_last_bap_call_action = (uint32_t)g_bap_buf[off + 3u];
            mask |= BAP_N_CALL_STATUS;
            break;
        default:
            /* Unknown BAP option types are ignored here for forward compatibility. */
            break;
        }

        g_stats[BACP_STAT_BAP_OPT_PARSED]++;
        off += opt_len;
    }

    g_last_parse_error = NO_ERROR;
    return mask;
}

WASM_EXPORT uint32_t bap_get_last_speed(void) { return g_last_bap_speed; }
WASM_EXPORT uint32_t bap_get_last_link_type(void) { return g_last_bap_link_type; }
WASM_EXPORT uint32_t bap_get_last_link_disc(void) { return g_last_bap_link_disc; }
WASM_EXPORT uint32_t bap_get_last_call_status(void) { return g_last_bap_call_status; }
WASM_EXPORT uint32_t bap_get_last_call_action(void) { return g_last_bap_call_action; }

WASM_EXPORT uint32_t bap_set_link_discriminator(uint32_t slot, uint32_t local_disc, uint32_t peer_disc) {
    BACP_SESSION *cb = get_session(slot);
    if (!cb) {
        return ERROR_INVALID_PARAMETER;
    }
    cb->local_link_disc = local_disc & 0xFFFFu;
    cb->peer_link_disc = peer_disc & 0xFFFFu;
    return NO_ERROR;
}

WASM_EXPORT uint32_t bap_check_link_discriminator(uint32_t slot, uint32_t candidate_disc) {
    BACP_SESSION *cb = get_session(slot);
    uint32_t disc = candidate_disc & 0xFFFFu;
    if (!cb) {
        return BAP_DISC_INVALID_ZERO;
    }
    g_stats[BACP_STAT_LINK_DISC_CHECKS]++;
    if (disc == 0u) {
        return BAP_DISC_INVALID_ZERO;
    }
    if (disc == cb->local_link_disc) {
        g_stats[BACP_STAT_LINK_DISC_MATCHES]++;
        return BAP_DISC_COLLISION_LOCAL;
    }
    if (disc == cb->peer_link_disc) {
        g_stats[BACP_STAT_LINK_DISC_MATCHES]++;
        return BAP_DISC_COLLISION_PEER;
    }
    return BAP_DISC_OK;
}

/*
 * Validate BAP packet header fields against net/rras/ras/ppp/engine/bap.h
 * and net/rras/ras/inc/pppcp.h (PPP_CONFIG_HDR_LEN / BAP_RESPONSE_HDR_LEN).
 */
WASM_EXPORT uint32_t bap_validate_packet_header(
    uint32_t pkt_type,
    uint32_t pkt_len,
    uint32_t response_code
) {
    if (pkt_type < BAP_PACKET_CALL_REQ || pkt_type > BAP_PACKET_LIMIT) {
        return ERROR_PPP_INVALID_PACKET;
    }
    /* Even packet types are responses carrying BAP_RESPONSE_HDR_LEN (5 bytes). */
    if ((pkt_type & 1u) == 0u) {
        if (pkt_len < BAP_RESPONSE_HDR_LEN) {
            return ERROR_PPP_INVALID_PACKET;
        }
        if (response_code > BAP_RESPONSE_FULL_NAK) {
            return ERROR_PPP_INVALID_PACKET;
        }
    } else {
        if (pkt_len < PPP_CONFIG_HDR_LEN) {
            return ERROR_PPP_INVALID_PACKET;
        }
    }
    return NO_ERROR;
}

/* ------------------------------------------------------------------------- */
/* Stats exports                                                             */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t bacp_get_stat(uint32_t stat_id) {
    if (stat_id >= BACP_STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}

WASM_EXPORT void bacp_reset_stats(void) {
    uint32_t i;
    for (i = 0u; i < BACP_STAT_COUNT; i++) {
        g_stats[i] = 0u;
    }
}
