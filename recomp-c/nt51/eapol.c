/*
 * nt51-eapol.c - Windows XP SP1 IEEE 802.1X EAPOL (wzcsapi/eapol) subsystem
 * Freestanding C->WASM port of EAPOL 0x888E framing, 802.1P tag skipping,
 * EAPOL-Key descriptor validation with replay counter protection,
 * IEEE 802.1X PAE supplicant state machine, timer/retry tracking, and
 * EAPOL_STATS counters.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/layer2svc/eapol/service/eldefs.h      - MAX_PACKET_SIZE (1518),
 *                                               MAX_EAPOL_BUFFER_SIZE (1498),
 *                                               SIZE_ETHERNET_CRC (4),
 *                                               SIZE_ETHERNET_TYPE (2),
 *                                               SIZE_MAC_ADDR (6),
 *                                               EAPOL_8021P_TAG_TYPE (0x0081),
 *                                               EAPOL_INIT_START_PERIOD (1),
 *                                               EAPOL_MIN_RESTART_INTERVAL (2000),
 *                                               EAPOL_MAX_START (3),
 *                                               EAPOL_START_PERIOD (60),
 *                                               EAPOL_AUTH_PERIOD (30),
 *                                               EAPOL_HELD_PERIOD (60),
 *                                               EAPOL_MAX_AUTH_FAIL_COUNT (3),
 *                                               EAPOL_TOTAL_MAX_AUTH_FAIL_COUNT (9),
 *                                               EAP_TYPE_MD5 (4), EAP_TYPE_TLS (13)
 *   net/layer2svc/eapol/service/elport.c      - g_bEtherType8021X ({0x88, 0x8E})
 *   net/layer2svc/eapol/service/elport.h      - EAPOL_PORT_FLAG_*, EAPOL_*_TIMER,
 *                                               ETH_HEADER, EAPOL_PCB
 *   net/layer2svc/eapol/service/elprotocol.h  - EAPOL_PACKET_TYPE, EAPOL_PACKET,
 *                                               EAPOL_KEY_DESC, EAPOL_KEY_DESC_RC4,
 *                                               EAPOL_KEY_DESC_PER_STA,
 *                                               KEY_IV_LENGTH (16), RC4_PAD_LENGTH (256),
 *                                               EAPOL_TRANSMIT_KEY_INTERVAL (5)
 *   net/layer2svc/eapol/service/elprotocol.c  - ElProcessReceivedPacket, FSMDisconnected,
 *                                               FSMLogoff, FSMConnecting, FSMAcquired,
 *                                               FSMAuthenticating, FSMHeld,
 *                                               FSMAuthenticated, FSMKeyReceive,
 *                                               ElKeyReceiveRC4
 *   net/layer2svc/eapol/service/eapol.h       - EAPOL_STATS, EAPOL_CONFIG,
 *                                               EAPSTATE, EAPTYPE, ELEAP_ACTION,
 *                                               EAPOL_AUTHENTICATION_TYPE
 *   net/inc/wzcsapi.h                         - EAPOL_STATE, EAPUISTATE,
 *                                               EAPOL_VERSION_1..3,
 *                                               SUPPLICANT_MODE_0..3,
 *                                               EAPOL_AUTH_MODE_0..2
 *   public/sdk/inc/raseapif.h                 - EAPCODE_Request..Failure (1..4)
 *
 * All exported parameters use uint32_t to avoid wasm32 signext i8 issues.
 * Zero libc imports: no memcpy/memset/memcmp, no 64-bit multiplies,
 * static storage for PCB table and scratch buffer.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 EAPOL constants                                             */
/* ------------------------------------------------------------------ */

/* eldefs.h */
#define MAX_PACKET_SIZE                 1518u
#define MAX_EAPOL_BUFFER_SIZE           1498u
#define SIZE_ETHERNET_CRC               4u
#define SIZE_ETHERNET_TYPE              2u
#define SIZE_MAC_ADDR                   6u
#define ETH_HEADER_SIZE                 12u
#define VLAN_TAG_SIZE                   4u
#define EAPOL_8021P_TAG_TYPE            0x0081u /* wire LE bytes 0x81 0x00 */
#define EAPOL_8021P_TPID_BE             0x8100u

#define EAPOL_INIT_START_PERIOD         1u
#define EAPOL_MIN_RESTART_INTERVAL      2000u
#define EAPOL_MAX_START                 3u
#define EAPOL_START_PERIOD              60u
#define EAPOL_AUTH_PERIOD               30u
#define EAPOL_HELD_PERIOD               60u
#define EAPOL_MAX_AUTH_FAIL_COUNT       3u
#define EAPOL_TOTAL_MAX_AUTH_FAIL_COUNT 9u

#define EAP_TYPE_MD5                    4u
#define EAP_TYPE_TLS                    13u

/* elport.c: g_bEtherType8021X = { 0x88, 0x8E } */
#define EAPOL_ETHERTYPE                 0x888Eu

/* net/inc/wzcsapi.h */
#define EAPOL_VERSION_1                 1u
#define EAPOL_VERSION_2                 2u
#define EAPOL_VERSION_3                 3u
#define EAPOL_CURRENT_VERSION           EAPOL_VERSION_3

/* elprotocol.h: EAPOL_PACKET_TYPE */
#define EAP_PACKET                      0u
#define EAPOL_START                     1u
#define EAPOL_LOGOFF                    2u
#define EAPOL_KEY                       3u
#define MAX_EAPOL_PACKET_TYPE           EAPOL_KEY

/* elprotocol.h: EAPOL_KEY_DESC constants */
#define EAPOL_HDR_SIZE                  6u  /* EtherType(2)+Version(1)+Type(1)+BodyLen(2) */
#define EAPOL_MIN_HDR_BYTES             4u  /* EtherType(2)+Version(1)+Type(1) */
#define EAPOL_KEY_DESC_RC4              1u
#define EAPOL_KEY_DESC_PER_STA          2u
#define MAX_KEY_DESC                    EAPOL_KEY_DESC_PER_STA
#define EAPOL_KEY_REPLAY_LEN            8u
#define KEY_IV_LENGTH                   16u
#define EAPOL_KEY_SIGN_LEN              16u
#define EAPOL_KEY_DESC_FIXED_SIZE       44u /* 1+2+8+16+1+16 */
#define RC4_PAD_LENGTH                  256u
#define EAPOL_TRANSMIT_KEY_INTERVAL     5u

/* public/sdk/inc/raseapif.h */
#define EAPCODE_REQUEST                 1u
#define EAPCODE_RESPONSE                2u
#define EAPCODE_SUCCESS                 3u
#define EAPCODE_FAILURE                 4u
#define MAXEAPCODE                      4u
#define EAP_HDR_MIN_SIZE                4u  /* Code(1)+Id(1)+Length(2) */

/* eapol.h: EAPTYPE */
#define EAPTYPE_IDENTITY                1u
#define EAPTYPE_NOTIFICATION            2u
#define EAPTYPE_NAK                     3u
#define EAPTYPE_MD5_CHALLENGE           4u
#define EAPTYPE_SKEY                    5u
#define EAPTYPE_GENERIC_TOKEN_CARD      6u

/* net/inc/wzcsapi.h: EAPOL_STATE */
#define EAPOLSTATE_LOGOFF               0u
#define EAPOLSTATE_DISCONNECTED         1u
#define EAPOLSTATE_CONNECTING           2u
#define EAPOLSTATE_ACQUIRED             3u
#define EAPOLSTATE_AUTHENTICATING       4u
#define EAPOLSTATE_HELD                 5u
#define EAPOLSTATE_AUTHENTICATED        6u
#define EAPOLSTATE_UNDEFINED            7u

/* net/inc/wzcsapi.h: EAPUISTATE */
#define EAPUISTATE_WAITING_FOR_IDENTITY     1u
#define EAPUISTATE_WAITING_FOR_UI_RESPONSE  2u

/* net/inc/wzcsapi.h: Supplicant and Auth modes */
#define SUPPLICANT_MODE_0               0u
#define SUPPLICANT_MODE_1               1u
#define SUPPLICANT_MODE_2               2u
#define SUPPLICANT_MODE_3               3u
#define MAX_SUPPLICANT_MODE             SUPPLICANT_MODE_3
#define EAPOL_DEFAULT_SUPPLICANT_MODE   SUPPLICANT_MODE_2

#define EAPOL_AUTH_MODE_0               0u
#define EAPOL_AUTH_MODE_1               1u
#define EAPOL_AUTH_MODE_2               2u
#define MAX_EAPOL_AUTH_MODE             EAPOL_AUTH_MODE_2
#define EAPOL_DEFAULT_AUTH_MODE         EAPOL_AUTH_MODE_1

/* elport.h: EAPOL PCB State Flags */
#define EAPOL_PORT_FLAG_DELETED         0x8000u
#define EAPOL_PORT_FLAG_ACTIVE          0x4000u
#define EAPOL_PORT_FLAG_DISABLED        0x2000u

/* elport.h: EAPOL Timer Flags */
#define EAPOL_NO_TIMER                  0x0000u
#define EAPOL_TRANSMIT_KEY_TIMER        0x1000u
#define EAPOL_START_TIMER               0x2000u
#define EAPOL_HELD_TIMER                0x4000u
#define EAPOL_AUTH_TIMER                0x8000u

/* FSM events exposed by eapol_port_event */
#define EAPOL_EVT_MEDIA_DISCONNECT      0u
#define EAPOL_EVT_MEDIA_CONNECT         1u
#define EAPOL_EVT_USER_LOGON            2u
#define EAPOL_EVT_USER_LOGOFF           3u
#define EAPOL_EVT_RESTART               4u
#define EAPOL_EVT_REQ_ID                5u
#define EAPOL_EVT_REQ_AUTH              6u
#define EAPOL_EVT_EAP_SUCCESS           7u
#define EAPOL_EVT_EAP_FAILURE           8u
#define EAPOL_EVT_RX_KEY                9u

/* Error / status codes */
#define EAPOL_OK                        0
#define EAPOL_ERR_NULL                  (-1)
#define EAPOL_ERR_PORT                  (-2)
#define EAPOL_ERR_LEN                   (-3)
#define EAPOL_ERR_ETHERTYPE             (-4)
#define EAPOL_ERR_TYPE                  (-5)
#define EAPOL_ERR_SELF_MAC              (-6)
#define EAPOL_ERR_EAP_LEN               (-7)
#define EAPOL_ERR_EAP_CODE              (-8)
#define EAPOL_ERR_KEY_DESC              (-9)
#define EAPOL_ERR_KEY_LEN               (-10)
#define EAPOL_ERR_REPLAY                (-11)
#define EAPOL_ERR_INACTIVE              (-12)
#define EAPOL_ERR_UNEXPECTED_SUCCESS    (-13)
#define EAPOL_ERR_ARG                   (-14)

/* EAPOL_STATS field indices for eapol_port_get_stats */
#define STAT_FRAMES_RCVD                0u
#define STAT_FRAMES_XMT                 1u
#define STAT_START_FRAMES_XMT           2u
#define STAT_LOGOFF_FRAMES_XMT          3u
#define STAT_RESP_ID_FRAMES_XMT         4u
#define STAT_RESP_FRAMES_XMT            5u
#define STAT_REQ_ID_FRAMES_RCVD         6u
#define STAT_REQ_FRAMES_RCVD            7u
#define STAT_INVALID_FRAMES_RCVD        8u
#define STAT_LENGTH_ERROR_FRAMES_RCVD   9u
#define STAT_LAST_FRAME_VERSION         10u

/* Constant query ids for eapol_get_const */
#define CONST_ETHERTYPE                 0u
#define CONST_CURRENT_VERSION           1u
#define CONST_MAX_PACKET_SIZE           2u
#define CONST_MAX_EAPOL_BUFFER_SIZE     3u
#define CONST_MAX_START                 4u
#define CONST_START_PERIOD              5u
#define CONST_AUTH_PERIOD               6u
#define CONST_HELD_PERIOD               7u
#define CONST_INIT_START_PERIOD         8u
#define CONST_MIN_RESTART_INTERVAL      9u
#define CONST_MAX_AUTH_FAIL_COUNT       10u
#define CONST_TOTAL_MAX_AUTH_FAIL_COUNT 11u
#define CONST_TRANSMIT_KEY_INTERVAL     12u
#define CONST_KEY_DESC_FIXED_SIZE       13u
#define CONST_KEY_IV_LENGTH             14u
#define CONST_RC4_PAD_LENGTH            15u
#define CONST_DEFAULT_SUPPLICANT_MODE   16u
#define CONST_DEFAULT_AUTH_MODE         17u

/* Static module limits */
#define EAPOL_MAX_PORTS                 8u
#define EAPOL_WORK_BUF_SIZE             1520u

/* ------------------------------------------------------------------ */
/* Static state (avoid large wasm32 stack frames)                     */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t frames_rcvd;
    uint32_t frames_xmt;
    uint32_t start_frames_xmt;
    uint32_t logoff_frames_xmt;
    uint32_t resp_id_frames_xmt;
    uint32_t resp_frames_xmt;
    uint32_t req_id_frames_rcvd;
    uint32_t req_frames_rcvd;
    uint32_t invalid_frames_rcvd;
    uint32_t length_error_frames_rcvd;
    uint32_t last_frame_version;
    uint8_t  last_frame_src[SIZE_MAC_ADDR];
} eapol_stats_t;

typedef struct {
    uint32_t held_period;
    uint32_t auth_period;
    uint32_t start_period;
    uint32_t max_start;
} eapol_config_t;

typedef struct {
    uint32_t       flags;
    uint32_t       state;
    uint32_t       ui_state;
    uint32_t       protocol_version;
    uint32_t       supplicant_mode;
    uint32_t       auth_mode;
    uint32_t       timer_flags;
    uint32_t       timer_remaining;
    uint32_t       start_count;
    uint32_t       auth_fail_count;
    uint32_t       local_eap_auth_success;
    uint32_t       local_eap_auth_result;
    uint32_t       remote_eapol_aware;
    uint32_t       transmission_flag;
    uint32_t       logoff_sent;
    uint32_t       transmit_key_received;
    uint32_t       user_logged_on;
    uint32_t       last_eap_id;
    uint32_t       last_replay_hi;
    uint32_t       last_replay_lo;
    uint32_t       replay_initialized;
    uint8_t        src_mac[SIZE_MAC_ADDR];
    uint8_t        dst_mac[SIZE_MAC_ADDR];
    uint8_t        prev_dst_mac[SIZE_MAC_ADDR];
    eapol_config_t config;
    eapol_stats_t  stats;
} eapol_pcb_t;

/* Parsed frame output struct layout written by eapol_parse_frame:
 * [0]  eapol_offset (uint32_t)
 * [4]  has_vlan_tag (uint32_t)
 * [8]  version (uint32_t)
 * [12] packet_type (uint32_t)
 * [16] body_length (uint32_t)
 * [20] body_offset (uint32_t)
 */
#define PARSE_OUT_SIZE                  24u

/* Parsed key descriptor output struct layout written by eapol_validate_key_desc:
 * [0]  descriptor_type (uint32_t)
 * [4]  key_length (uint32_t)
 * [8]  key_index (uint32_t)
 * [12] is_unicast (uint32_t)
 * [16] replay_hi (uint32_t)
 * [20] replay_lo (uint32_t)
 * [24] key_offset (uint32_t)
 */
#define KEY_OUT_SIZE                    28u

static eapol_pcb_t g_ports[EAPOL_MAX_PORTS];
static uint8_t     g_work_buf[EAPOL_WORK_BUF_SIZE];

/* ------------------------------------------------------------------ */
/* Freestanding helpers (no libc imports)                             */
/* ------------------------------------------------------------------ */

static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t byte_equal(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* Compare two 64-bit replay counters represented as (hi, lo).
 * Returns 1 if (a_hi, a_lo) > (b_hi, b_lo), 0 if equal, -1 if less. */
static int32_t cmp_u64_pair(uint32_t a_hi, uint32_t a_lo,
                            uint32_t b_hi, uint32_t b_lo) {
    if (a_hi > b_hi) {
        return 1;
    }
    if (a_hi < b_hi) {
        return -1;
    }
    if (a_lo > b_lo) {
        return 1;
    }
    if (a_lo < b_lo) {
        return -1;
    }
    return 0;
}

static uint32_t port_can_tx(const eapol_pcb_t *pcb) {
    /* elprotocol.c: FSMLogoff / FSMConnecting transmission condition */
    if (pcb->supplicant_mode == SUPPLICANT_MODE_3) {
        return 1u;
    }
    if (pcb->supplicant_mode == SUPPLICANT_MODE_2 && pcb->transmission_flag != 0u) {
        return 1u;
    }
    return 0u;
}

static uint32_t auth_mode_allows_logoff(const eapol_pcb_t *pcb) {
    /* elprotocol.c: FSMLogoff switch (pPCB->dwEAPOLAuthMode) */
    return (pcb->auth_mode == EAPOL_AUTH_MODE_0) ? 1u : 0u;
}

static void pcb_reset_defaults(eapol_pcb_t *pcb) {
    byte_zero((uint8_t *)pcb, (uint32_t)sizeof(eapol_pcb_t));
    pcb->flags = EAPOL_PORT_FLAG_ACTIVE;
    pcb->state = EAPOLSTATE_DISCONNECTED;
    pcb->protocol_version = EAPOL_CURRENT_VERSION;
    pcb->supplicant_mode = EAPOL_DEFAULT_SUPPLICANT_MODE;
    pcb->auth_mode = EAPOL_DEFAULT_AUTH_MODE;
    pcb->timer_flags = EAPOL_NO_TIMER;
    pcb->config.held_period = EAPOL_HELD_PERIOD;
    pcb->config.auth_period = EAPOL_AUTH_PERIOD;
    pcb->config.start_period = EAPOL_START_PERIOD;
    pcb->config.max_start = EAPOL_MAX_START;
}

static void fsm_set_timer(eapol_pcb_t *pcb, uint32_t flag, uint32_t seconds) {
    pcb->timer_flags = flag;
    pcb->timer_remaining = seconds;
}

static void fsm_enter_authenticated(eapol_pcb_t *pcb) {
    /* elprotocol.c: FSMAuthenticated */
    pcb->state = EAPOLSTATE_AUTHENTICATED;
    pcb->ui_state = 0u;
    pcb->start_count = 0u;
    pcb->transmit_key_received = 0u;
    fsm_set_timer(pcb, EAPOL_TRANSMIT_KEY_TIMER, EAPOL_TRANSMIT_KEY_INTERVAL);
}

static void fsm_enter_connecting(eapol_pcb_t *pcb) {
    /* elprotocol.c: FSMConnecting */
    uint32_t interval;
    pcb->local_eap_auth_success = 0u;
    pcb->local_eap_auth_result = 0u;

    if (pcb->state == EAPOLSTATE_CONNECTING) {
        pcb->start_count++;
        if (pcb->start_count > pcb->config.max_start) {
            pcb->start_count = 0u;
            pcb->remote_eapol_aware = 0u;
            fsm_enter_authenticated(pcb);
            return;
        }
    } else {
        pcb->start_count = 1u;
    }

    byte_zero(pcb->prev_dst_mac, SIZE_MAC_ADDR);
    interval = (pcb->user_logged_on != 0u)
        ? pcb->config.start_period
        : EAPOL_INIT_START_PERIOD;
    fsm_set_timer(pcb, EAPOL_START_TIMER, interval);
    pcb->state = EAPOLSTATE_CONNECTING;

    if (port_can_tx(pcb)) {
        pcb->stats.start_frames_xmt++;
        pcb->stats.frames_xmt++;
    }
}

static void fsm_enter_acquired(eapol_pcb_t *pcb) {
    /* elprotocol.c: FSMAcquired */
    pcb->state = EAPOLSTATE_ACQUIRED;
    pcb->start_count = 0u;
    pcb->ui_state |= EAPUISTATE_WAITING_FOR_IDENTITY;
    pcb->stats.req_id_frames_rcvd++;
    fsm_set_timer(pcb, EAPOL_AUTH_TIMER, pcb->config.auth_period);
    if (port_can_tx(pcb)) {
        pcb->stats.resp_id_frames_xmt++;
        pcb->stats.frames_xmt++;
    }
}

static void fsm_enter_authenticating(eapol_pcb_t *pcb) {
    /* elprotocol.c: FSMAuthenticating */
    pcb->state = EAPOLSTATE_AUTHENTICATING;
    pcb->ui_state &= ~EAPUISTATE_WAITING_FOR_IDENTITY;
    pcb->ui_state |= EAPUISTATE_WAITING_FOR_UI_RESPONSE;
    pcb->stats.req_frames_rcvd++;
    fsm_set_timer(pcb, EAPOL_AUTH_TIMER, pcb->config.auth_period);
    if (port_can_tx(pcb)) {
        pcb->stats.resp_frames_xmt++;
        pcb->stats.frames_xmt++;
    }
}

static void fsm_enter_held(eapol_pcb_t *pcb) {
    /* elprotocol.c: FSMHeld */
    pcb->state = EAPOLSTATE_HELD;
    pcb->ui_state = 0u;
    if (pcb->local_eap_auth_result != 0u) {
        pcb->auth_fail_count++;
    }
    fsm_set_timer(pcb, EAPOL_HELD_TIMER, pcb->config.held_period);
}

static void fsm_enter_logoff(eapol_pcb_t *pcb) {
    /* elprotocol.c: FSMLogoff */
    pcb->state = EAPOLSTATE_LOGOFF;
    pcb->ui_state = 0u;
    pcb->start_count = 0u;
    fsm_set_timer(pcb, EAPOL_NO_TIMER, 0u);
    if (port_can_tx(pcb) && auth_mode_allows_logoff(pcb)) {
        pcb->logoff_sent = 1u;
        pcb->stats.logoff_frames_xmt++;
        pcb->stats.frames_xmt++;
    }
}

static void fsm_enter_disconnected(eapol_pcb_t *pcb) {
    /* elprotocol.c: FSMDisconnected */
    pcb->state = EAPOLSTATE_DISCONNECTED;
    pcb->ui_state = 0u;
    pcb->start_count = 0u;
    pcb->auth_fail_count = 0u;
    pcb->logoff_sent = 0u;
    pcb->transmit_key_received = 0u;
    fsm_set_timer(pcb, EAPOL_NO_TIMER, 0u);
}

/* ------------------------------------------------------------------ */
/* Exported API                                                       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t eapol_get_work_buf(void) {
    return (uint32_t)(uintptr_t)&g_work_buf[0];
}

WASM_EXPORT uint32_t eapol_get_work_buf_size(void) {
    return EAPOL_WORK_BUF_SIZE;
}

WASM_EXPORT uint32_t eapol_ethertype(void) {
    return EAPOL_ETHERTYPE;
}

WASM_EXPORT uint32_t eapol_get_const(uint32_t id) {
    switch (id) {
        case CONST_ETHERTYPE:                 return EAPOL_ETHERTYPE;
        case CONST_CURRENT_VERSION:           return EAPOL_CURRENT_VERSION;
        case CONST_MAX_PACKET_SIZE:           return MAX_PACKET_SIZE;
        case CONST_MAX_EAPOL_BUFFER_SIZE:     return MAX_EAPOL_BUFFER_SIZE;
        case CONST_MAX_START:                 return EAPOL_MAX_START;
        case CONST_START_PERIOD:              return EAPOL_START_PERIOD;
        case CONST_AUTH_PERIOD:               return EAPOL_AUTH_PERIOD;
        case CONST_HELD_PERIOD:               return EAPOL_HELD_PERIOD;
        case CONST_INIT_START_PERIOD:         return EAPOL_INIT_START_PERIOD;
        case CONST_MIN_RESTART_INTERVAL:      return EAPOL_MIN_RESTART_INTERVAL;
        case CONST_MAX_AUTH_FAIL_COUNT:       return EAPOL_MAX_AUTH_FAIL_COUNT;
        case CONST_TOTAL_MAX_AUTH_FAIL_COUNT: return EAPOL_TOTAL_MAX_AUTH_FAIL_COUNT;
        case CONST_TRANSMIT_KEY_INTERVAL:     return EAPOL_TRANSMIT_KEY_INTERVAL;
        case CONST_KEY_DESC_FIXED_SIZE:       return EAPOL_KEY_DESC_FIXED_SIZE;
        case CONST_KEY_IV_LENGTH:             return KEY_IV_LENGTH;
        case CONST_RC4_PAD_LENGTH:            return RC4_PAD_LENGTH;
        case CONST_DEFAULT_SUPPLICANT_MODE:   return EAPOL_DEFAULT_SUPPLICANT_MODE;
        case CONST_DEFAULT_AUTH_MODE:         return EAPOL_DEFAULT_AUTH_MODE;
        default:                              return 0u;
    }
}

WASM_EXPORT void eapol_init(void) {
    uint32_t i;
    for (i = 0u; i < EAPOL_MAX_PORTS; i++) {
        pcb_reset_defaults(&g_ports[i]);
    }
    byte_zero(g_work_buf, EAPOL_WORK_BUF_SIZE);
}

WASM_EXPORT int32_t eapol_port_init(uint32_t port_idx) {
    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOL_ERR_PORT;
    }
    pcb_reset_defaults(&g_ports[port_idx]);
    return EAPOL_OK;
}

WASM_EXPORT int32_t eapol_port_set_flags(uint32_t port_idx, uint32_t flags) {
    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOL_ERR_PORT;
    }
    g_ports[port_idx].flags = flags;
    return EAPOL_OK;
}

WASM_EXPORT int32_t eapol_port_set_config(
    uint32_t port_idx,
    uint32_t held_period,
    uint32_t auth_period,
    uint32_t start_period,
    uint32_t max_start
) {
    eapol_pcb_t *pcb;
    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOL_ERR_PORT;
    }
    pcb = &g_ports[port_idx];
    pcb->config.held_period = held_period;
    pcb->config.auth_period = auth_period;
    pcb->config.start_period = start_period;
    pcb->config.max_start = max_start;
    return EAPOL_OK;
}

WASM_EXPORT int32_t eapol_port_set_modes(
    uint32_t port_idx,
    uint32_t supplicant_mode,
    uint32_t auth_mode,
    uint32_t user_logged_on
) {
    eapol_pcb_t *pcb;
    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOL_ERR_PORT;
    }
    if (supplicant_mode > MAX_SUPPLICANT_MODE || auth_mode > MAX_EAPOL_AUTH_MODE) {
        return EAPOL_ERR_ARG;
    }
    pcb = &g_ports[port_idx];
    pcb->supplicant_mode = supplicant_mode;
    pcb->auth_mode = auth_mode;
    pcb->user_logged_on = (user_logged_on != 0u) ? 1u : 0u;
    return EAPOL_OK;
}

WASM_EXPORT int32_t eapol_port_set_mac(uint32_t port_idx, uint32_t mac_ptr, uint32_t is_dst) {
    const uint8_t *mac = (const uint8_t *)(uintptr_t)mac_ptr;
    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOL_ERR_PORT;
    }
    if (mac == 0) {
        return EAPOL_ERR_NULL;
    }
    if (is_dst != 0u) {
        byte_copy(g_ports[port_idx].dst_mac, mac, SIZE_MAC_ADDR);
    } else {
        byte_copy(g_ports[port_idx].src_mac, mac, SIZE_MAC_ADDR);
    }
    return EAPOL_OK;
}

WASM_EXPORT int32_t eapol_port_set_local_auth(
    uint32_t port_idx,
    uint32_t success,
    uint32_t result_code
) {
    eapol_pcb_t *pcb;
    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOL_ERR_PORT;
    }
    pcb = &g_ports[port_idx];
    pcb->local_eap_auth_success = (success != 0u) ? 1u : 0u;
    pcb->local_eap_auth_result = result_code;
    return EAPOL_OK;
}

WASM_EXPORT uint32_t eapol_port_get_state(uint32_t port_idx) {
    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOLSTATE_UNDEFINED;
    }
    return g_ports[port_idx].state;
}

WASM_EXPORT uint32_t eapol_port_get_ui_state(uint32_t port_idx) {
    if (port_idx >= EAPOL_MAX_PORTS) {
        return 0u;
    }
    return g_ports[port_idx].ui_state;
}

WASM_EXPORT uint32_t eapol_port_get_timer_flags(uint32_t port_idx) {
    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOL_NO_TIMER;
    }
    return g_ports[port_idx].timer_flags;
}

WASM_EXPORT uint32_t eapol_port_get_timer_remaining(uint32_t port_idx) {
    if (port_idx >= EAPOL_MAX_PORTS) {
        return 0u;
    }
    return g_ports[port_idx].timer_remaining;
}

WASM_EXPORT uint32_t eapol_port_get_start_count(uint32_t port_idx) {
    if (port_idx >= EAPOL_MAX_PORTS) {
        return 0u;
    }
    return g_ports[port_idx].start_count;
}

WASM_EXPORT uint32_t eapol_port_get_auth_fail_count(uint32_t port_idx) {
    if (port_idx >= EAPOL_MAX_PORTS) {
        return 0u;
    }
    return g_ports[port_idx].auth_fail_count;
}

WASM_EXPORT uint32_t eapol_port_can_transmit(uint32_t port_idx) {
    if (port_idx >= EAPOL_MAX_PORTS) {
        return 0u;
    }
    return port_can_tx(&g_ports[port_idx]);
}

WASM_EXPORT uint32_t eapol_port_get_last_replay_hi(uint32_t port_idx) {
    if (port_idx >= EAPOL_MAX_PORTS) {
        return 0u;
    }
    return g_ports[port_idx].last_replay_hi;
}

WASM_EXPORT uint32_t eapol_port_get_last_replay_lo(uint32_t port_idx) {
    if (port_idx >= EAPOL_MAX_PORTS) {
        return 0u;
    }
    return g_ports[port_idx].last_replay_lo;
}

WASM_EXPORT uint32_t eapol_port_get_stats(uint32_t port_idx, uint32_t stat_id) {
    const eapol_stats_t *s;
    if (port_idx >= EAPOL_MAX_PORTS) {
        return 0u;
    }
    s = &g_ports[port_idx].stats;
    switch (stat_id) {
        case STAT_FRAMES_RCVD:              return s->frames_rcvd;
        case STAT_FRAMES_XMT:               return s->frames_xmt;
        case STAT_START_FRAMES_XMT:         return s->start_frames_xmt;
        case STAT_LOGOFF_FRAMES_XMT:        return s->logoff_frames_xmt;
        case STAT_RESP_ID_FRAMES_XMT:       return s->resp_id_frames_xmt;
        case STAT_RESP_FRAMES_XMT:          return s->resp_frames_xmt;
        case STAT_REQ_ID_FRAMES_RCVD:       return s->req_id_frames_rcvd;
        case STAT_REQ_FRAMES_RCVD:          return s->req_frames_rcvd;
        case STAT_INVALID_FRAMES_RCVD:      return s->invalid_frames_rcvd;
        case STAT_LENGTH_ERROR_FRAMES_RCVD: return s->length_error_frames_rcvd;
        case STAT_LAST_FRAME_VERSION:       return s->last_frame_version;
        default:                            return 0u;
    }
}

WASM_EXPORT int32_t eapol_port_reset_stats(uint32_t port_idx) {
    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOL_ERR_PORT;
    }
    byte_zero((uint8_t *)&g_ports[port_idx].stats, (uint32_t)sizeof(eapol_stats_t));
    return EAPOL_OK;
}

/* Build an Ethernet + EAPOL 0x888E frame in out_ptr.
 * Returns total frame length in bytes, or negative EAPOL_ERR_* code. */
WASM_EXPORT int32_t eapol_build_frame(
    uint32_t out_ptr,
    uint32_t out_cap,
    uint32_t dst_mac_ptr,
    uint32_t src_mac_ptr,
    uint32_t version,
    uint32_t packet_type,
    uint32_t body_ptr,
    uint32_t body_len
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *dst_mac = (const uint8_t *)(uintptr_t)dst_mac_ptr;
    const uint8_t *src_mac = (const uint8_t *)(uintptr_t)src_mac_ptr;
    const uint8_t *body = (const uint8_t *)(uintptr_t)body_ptr;
    uint32_t total;
    uint32_t max_body;

    if (out == 0 || dst_mac == 0 || src_mac == 0) {
        return EAPOL_ERR_NULL;
    }
    if (packet_type > MAX_EAPOL_PACKET_TYPE) {
        return EAPOL_ERR_TYPE;
    }
    max_body = MAX_PACKET_SIZE - (SIZE_ETHERNET_CRC + ETH_HEADER_SIZE + EAPOL_HDR_SIZE);
    if (body_len > max_body) {
        return EAPOL_ERR_LEN;
    }
    if (body_len > 0u && body == 0) {
        return EAPOL_ERR_NULL;
    }
    total = ETH_HEADER_SIZE + EAPOL_HDR_SIZE + body_len;
    if (out_cap < total) {
        return EAPOL_ERR_LEN;
    }

    byte_copy(out, dst_mac, SIZE_MAC_ADDR);
    byte_copy(out + SIZE_MAC_ADDR, src_mac, SIZE_MAC_ADDR);
    write_be16(out + ETH_HEADER_SIZE, EAPOL_ETHERTYPE);
    out[ETH_HEADER_SIZE + 2u] = (uint8_t)(version & 0xFFu);
    out[ETH_HEADER_SIZE + 3u] = (uint8_t)(packet_type & 0xFFu);
    write_be16(out + ETH_HEADER_SIZE + 4u, body_len);
    if (body_len > 0u) {
        byte_copy(out + ETH_HEADER_SIZE + EAPOL_HDR_SIZE, body, body_len);
    }
    return (int32_t)total;
}

/* Parse an Ethernet + optional 802.1P VLAN tag + EAPOL 0x888E frame.
 * Writes PARSE_OUT_SIZE (24) bytes to out_ptr as little-endian uint32_t fields. */
WASM_EXPORT int32_t eapol_parse_frame(uint32_t frame_ptr, uint32_t frame_len, uint32_t out_ptr) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)frame_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t vlan_size = 0u;
    uint32_t eapol_off;
    uint32_t tpid;
    uint32_t ethertype;
    uint32_t version;
    uint32_t ptype;
    uint32_t body_len;
    uint32_t max_body;

    if (buf == 0 || out == 0) {
        return EAPOL_ERR_NULL;
    }
    if (frame_len < (ETH_HEADER_SIZE + EAPOL_MIN_HDR_BYTES)) {
        return EAPOL_ERR_LEN;
    }

    /* Check for 802.1P VLAN tag (0x8100 on wire, EAPOL_8021P_TAG_TYPE = 0x0081 LE). */
    tpid = read_be16(buf + ETH_HEADER_SIZE);
    if (tpid == EAPOL_8021P_TPID_BE) {
        vlan_size = VLAN_TAG_SIZE;
    }
    eapol_off = ETH_HEADER_SIZE + vlan_size;
    if (frame_len < (eapol_off + EAPOL_HDR_SIZE)) {
        return EAPOL_ERR_LEN;
    }

    ethertype = read_be16(buf + eapol_off);
    if (ethertype != EAPOL_ETHERTYPE) {
        return EAPOL_ERR_ETHERTYPE;
    }

    version = (uint32_t)buf[eapol_off + 2u];
    ptype = (uint32_t)buf[eapol_off + 3u];
    if (ptype > MAX_EAPOL_PACKET_TYPE) {
        return EAPOL_ERR_TYPE;
    }

    body_len = read_be16(buf + eapol_off + 4u);
    max_body = MAX_PACKET_SIZE - (SIZE_ETHERNET_CRC + ETH_HEADER_SIZE + vlan_size + EAPOL_HDR_SIZE);
    if (body_len > max_body) {
        return EAPOL_ERR_LEN;
    }
    if (eapol_off + EAPOL_HDR_SIZE + body_len > frame_len) {
        return EAPOL_ERR_LEN;
    }

    write_le32(out + 0u,  eapol_off);
    write_le32(out + 4u,  (vlan_size != 0u) ? 1u : 0u);
    write_le32(out + 8u,  version);
    write_le32(out + 12u, ptype);
    write_le32(out + 16u, body_len);
    write_le32(out + 20u, eapol_off + EAPOL_HDR_SIZE);
    return EAPOL_OK;
}

/* Build an EAPOL_KEY_DESC (44-byte fixed header + optional key bytes).
 * Returns total descriptor length in bytes, or negative EAPOL_ERR_*. */
WASM_EXPORT int32_t eapol_build_key_desc(
    uint32_t out_ptr,
    uint32_t out_cap,
    uint32_t desc_type,
    uint32_t key_len,
    uint32_t replay_hi,
    uint32_t replay_lo,
    uint32_t key_index,
    uint32_t key_ptr
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *key = (const uint8_t *)(uintptr_t)key_ptr;
    uint32_t total;

    if (out == 0) {
        return EAPOL_ERR_NULL;
    }
    if (desc_type != EAPOL_KEY_DESC_RC4 && desc_type != EAPOL_KEY_DESC_PER_STA) {
        return EAPOL_ERR_KEY_DESC;
    }
    total = EAPOL_KEY_DESC_FIXED_SIZE + key_len;
    if (out_cap < total) {
        return EAPOL_ERR_LEN;
    }
    if (key_len > 0u && key == 0) {
        return EAPOL_ERR_NULL;
    }

    byte_zero(out, EAPOL_KEY_DESC_FIXED_SIZE);
    out[0] = (uint8_t)(desc_type & 0xFFu);
    write_be16(out + 1u, key_len);
    write_be32(out + 3u, replay_hi);
    write_be32(out + 7u, replay_lo);
    out[27] = (uint8_t)(key_index & 0xFFu);
    if (key_len > 0u) {
        byte_copy(out + EAPOL_KEY_DESC_FIXED_SIZE, key, key_len);
    }
    return (int32_t)total;
}

/* Validate an EAPOL_KEY_DESC buffer against NT 5.1 FSMKeyReceive / ElKeyReceiveRC4 rules.
 * Writes KEY_OUT_SIZE (28) bytes of parsed fields to out_ptr. */
WASM_EXPORT int32_t eapol_validate_key_desc(
    uint32_t desc_ptr,
    uint32_t desc_len,
    uint32_t out_ptr
) {
    const uint8_t *d = (const uint8_t *)(uintptr_t)desc_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t desc_type;
    uint32_t key_len;
    uint32_t replay_hi;
    uint32_t replay_lo;
    uint32_t key_index;

    if (d == 0 || out == 0) {
        return EAPOL_ERR_NULL;
    }
    if (desc_len < EAPOL_KEY_DESC_FIXED_SIZE) {
        return EAPOL_ERR_KEY_LEN;
    }

    desc_type = (uint32_t)d[0];
    if (desc_type != EAPOL_KEY_DESC_RC4 && desc_type != EAPOL_KEY_DESC_PER_STA) {
        return EAPOL_ERR_KEY_DESC;
    }

    key_len = read_be16(d + 1u);
    if (desc_len > EAPOL_KEY_DESC_FIXED_SIZE) {
        if (key_len != (desc_len - EAPOL_KEY_DESC_FIXED_SIZE)) {
            return EAPOL_ERR_KEY_LEN;
        }
    } else if (key_len > 0u && desc_len < (EAPOL_KEY_DESC_FIXED_SIZE + key_len)) {
        /* Allow RC4 key length referencing MPPE key length only when body has 0 key bytes?
         * NT 5.1 ElKeyReceiveRC4 checks PacketBodyLength > sizeof(EAPOL_KEY_DESC) before
         * enforcing key_len == body_len - fixed_size, so exact fixed_size is allowed. */
    }

    replay_hi = read_be32(d + 3u);
    replay_lo = read_be32(d + 7u);
    key_index = (uint32_t)d[27];

    write_le32(out + 0u,  desc_type);
    write_le32(out + 4u,  key_len);
    write_le32(out + 8u,  key_index & 0x7Fu);
    write_le32(out + 12u, (key_index & 0x80u) ? 1u : 0u);
    write_le32(out + 16u, replay_hi);
    write_le32(out + 20u, replay_lo);
    write_le32(out + 24u, EAPOL_KEY_DESC_FIXED_SIZE);
    return EAPOL_OK;
}

/* Check and update port replay counter.
 * Returns EAPOL_OK if strictly greater than last replay counter (or first key),
 * EAPOL_ERR_REPLAY otherwise. */
WASM_EXPORT int32_t eapol_port_check_replay(
    uint32_t port_idx,
    uint32_t replay_hi,
    uint32_t replay_lo
) {
    eapol_pcb_t *pcb;
    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOL_ERR_PORT;
    }
    pcb = &g_ports[port_idx];
    if (pcb->replay_initialized != 0u) {
        if (cmp_u64_pair(replay_hi, replay_lo, pcb->last_replay_hi, pcb->last_replay_lo) <= 0) {
            return EAPOL_ERR_REPLAY;
        }
    }
    pcb->replay_initialized = 1u;
    pcb->last_replay_hi = replay_hi;
    pcb->last_replay_lo = replay_lo;
    return EAPOL_OK;
}

/* Drive an explicit IEEE 802.1X PAE event on a port.
 * Returns new EAPOL_STATE on success, or negative EAPOL_ERR_* code. */
WASM_EXPORT int32_t eapol_port_event(uint32_t port_idx, uint32_t evt) {
    eapol_pcb_t *pcb;
    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOL_ERR_PORT;
    }
    pcb = &g_ports[port_idx];

    if (evt == EAPOL_EVT_MEDIA_DISCONNECT) {
        fsm_enter_disconnected(pcb);
        return (int32_t)pcb->state;
    }
    if (evt == EAPOL_EVT_USER_LOGOFF) {
        fsm_enter_logoff(pcb);
        return (int32_t)pcb->state;
    }
    if ((pcb->flags & EAPOL_PORT_FLAG_ACTIVE) == 0u ||
        (pcb->flags & EAPOL_PORT_FLAG_DISABLED) != 0u ||
        (pcb->flags & EAPOL_PORT_FLAG_DELETED) != 0u) {
        return EAPOL_ERR_INACTIVE;
    }

    switch (evt) {
        case EAPOL_EVT_MEDIA_CONNECT:
        case EAPOL_EVT_USER_LOGON:
        case EAPOL_EVT_RESTART:
            if (pcb->supplicant_mode == SUPPLICANT_MODE_0) {
                fsm_enter_disconnected(pcb);
            } else {
                fsm_enter_connecting(pcb);
            }
            return (int32_t)pcb->state;

        case EAPOL_EVT_RX_KEY:
            pcb->transmit_key_received = 1u;
            if (pcb->timer_flags == EAPOL_TRANSMIT_KEY_TIMER) {
                fsm_set_timer(pcb, EAPOL_NO_TIMER, 0u);
            }
            return (int32_t)pcb->state;

        case EAPOL_EVT_REQ_ID:
            if (pcb->state == EAPOLSTATE_LOGOFF || pcb->state == EAPOLSTATE_DISCONNECTED) {
                return (int32_t)pcb->state;
            }
            pcb->remote_eapol_aware = 1u;
            if (pcb->supplicant_mode == SUPPLICANT_MODE_2 ||
                pcb->supplicant_mode == SUPPLICANT_MODE_3) {
                pcb->transmission_flag = 1u;
            }
            fsm_enter_acquired(pcb);
            return (int32_t)pcb->state;

        case EAPOL_EVT_REQ_AUTH:
            if (pcb->state == EAPOLSTATE_ACQUIRED ||
                pcb->state == EAPOLSTATE_AUTHENTICATING) {
                fsm_enter_authenticating(pcb);
            }
            return (int32_t)pcb->state;

        case EAPOL_EVT_EAP_SUCCESS:
            if (pcb->state == EAPOLSTATE_CONNECTING ||
                pcb->state == EAPOLSTATE_ACQUIRED ||
                pcb->state == EAPOLSTATE_AUTHENTICATING) {
                if (pcb->local_eap_auth_success == 0u) {
                    return EAPOL_ERR_UNEXPECTED_SUCCESS;
                }
                fsm_enter_authenticated(pcb);
            }
            return (int32_t)pcb->state;

        case EAPOL_EVT_EAP_FAILURE:
            if (pcb->state == EAPOLSTATE_CONNECTING ||
                pcb->state == EAPOLSTATE_ACQUIRED ||
                pcb->state == EAPOLSTATE_AUTHENTICATING ||
                pcb->state == EAPOLSTATE_AUTHENTICATED) {
                fsm_enter_held(pcb);
            }
            return (int32_t)pcb->state;

        default:
            return EAPOL_ERR_ARG;
    }
}

/* Advance a port's active timer by elapsed seconds.
 * Triggers NT 5.1 timeout transitions when timer hits 0:
 *   EAPOL_START_TIMER        -> FSMConnecting (or FSMAuthenticated after maxStart)
 *   EAPOL_AUTH_TIMER         -> FSMConnecting
 *   EAPOL_HELD_TIMER         -> FSMConnecting
 *   EAPOL_TRANSMIT_KEY_TIMER -> clears timer flag
 * Returns new EAPOL_STATE. */
WASM_EXPORT int32_t eapol_port_tick(uint32_t port_idx, uint32_t seconds) {
    eapol_pcb_t *pcb;
    uint32_t expired_flag;
    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOL_ERR_PORT;
    }
    pcb = &g_ports[port_idx];
    if (pcb->timer_flags == EAPOL_NO_TIMER) {
        return (int32_t)pcb->state;
    }
    if (seconds < pcb->timer_remaining) {
        pcb->timer_remaining -= seconds;
        return (int32_t)pcb->state;
    }

    expired_flag = pcb->timer_flags;
    pcb->timer_flags = EAPOL_NO_TIMER;
    pcb->timer_remaining = 0u;

    switch (expired_flag) {
        case EAPOL_START_TIMER:
        case EAPOL_AUTH_TIMER:
        case EAPOL_HELD_TIMER:
            fsm_enter_connecting(pcb);
            break;
        case EAPOL_TRANSMIT_KEY_TIMER:
            break;
        default:
            break;
    }
    return (int32_t)pcb->state;
}

/* Process a raw Ethernet EAPOL frame on a port (ElProcessReceivedPacket model).
 * Validates MAC loopback, 802.1P tag, 0x888E ethertype, body length, EAP/Key payload,
 * updates EAPOL_STATS, and advances the PAE state machine.
 * Returns new EAPOL_STATE on success, or negative EAPOL_ERR_* code. */
WASM_EXPORT int32_t eapol_port_process_frame(
    uint32_t port_idx,
    uint32_t frame_ptr,
    uint32_t frame_len
) {
    eapol_pcb_t *pcb;
    const uint8_t *buf = (const uint8_t *)(uintptr_t)frame_ptr;
    uint8_t parsed[PARSE_OUT_SIZE];
    uint8_t key_info[KEY_OUT_SIZE];
    uint32_t version;
    uint32_t ptype;
    uint32_t body_len;
    uint32_t body_off;
    int32_t rc;

    if (port_idx >= EAPOL_MAX_PORTS) {
        return EAPOL_ERR_PORT;
    }
    if (buf == 0) {
        return EAPOL_ERR_NULL;
    }
    pcb = &g_ports[port_idx];
    pcb->stats.frames_rcvd++;

    if (frame_len < (ETH_HEADER_SIZE + EAPOL_MIN_HDR_BYTES)) {
        pcb->stats.length_error_frames_rcvd++;
        return EAPOL_ERR_LEN;
    }

    /* Drop multicast loopback matching our own source MAC (ElProcessReceivedPacket). */
    if (byte_equal(buf + SIZE_MAC_ADDR, pcb->src_mac, SIZE_MAC_ADDR) != 0u) {
        pcb->stats.invalid_frames_rcvd++;
        return EAPOL_ERR_SELF_MAC;
    }

    byte_copy(pcb->stats.last_frame_src, buf + SIZE_MAC_ADDR, SIZE_MAC_ADDR);

    rc = eapol_parse_frame(frame_ptr, frame_len, (uint32_t)(uintptr_t)&parsed[0]);
    if (rc != EAPOL_OK) {
        if (rc == EAPOL_ERR_LEN) {
            pcb->stats.length_error_frames_rcvd++;
        } else {
            pcb->stats.invalid_frames_rcvd++;
        }
        return rc;
    }

    version  = parsed[8]  | ((uint32_t)parsed[9]  << 8) | ((uint32_t)parsed[10] << 16) | ((uint32_t)parsed[11] << 24);
    ptype    = parsed[12] | ((uint32_t)parsed[13] << 8) | ((uint32_t)parsed[14] << 16) | ((uint32_t)parsed[15] << 24);
    body_len = parsed[16] | ((uint32_t)parsed[17] << 8) | ((uint32_t)parsed[18] << 16) | ((uint32_t)parsed[19] << 24);
    body_off = parsed[20] | ((uint32_t)parsed[21] << 8) | ((uint32_t)parsed[22] << 16) | ((uint32_t)parsed[23] << 24);

    pcb->stats.last_frame_version = version;

    if ((pcb->flags & EAPOL_PORT_FLAG_ACTIVE) == 0u ||
        (pcb->flags & EAPOL_PORT_FLAG_DISABLED) != 0u ||
        (pcb->flags & EAPOL_PORT_FLAG_DELETED) != 0u) {
        return EAPOL_ERR_INACTIVE;
    }

    if (ptype == EAP_PACKET) {
        const uint8_t *eap;
        uint32_t eap_code;
        uint32_t eap_id;
        uint32_t eap_len;

        if (body_len < EAP_HDR_MIN_SIZE) {
            pcb->stats.length_error_frames_rcvd++;
            return EAPOL_ERR_EAP_LEN;
        }
        eap = buf + body_off;
        eap_code = (uint32_t)eap[0];
        eap_id   = (uint32_t)eap[1];
        eap_len  = read_be16(eap + 2u);
        if (eap_len != body_len) {
            pcb->stats.length_error_frames_rcvd++;
            return EAPOL_ERR_EAP_LEN;
        }
        pcb->last_eap_id = eap_id;

        if (eap_code == EAPCODE_REQUEST) {
            if (body_len < (EAP_HDR_MIN_SIZE + 1u)) {
                pcb->stats.length_error_frames_rcvd++;
                return EAPOL_ERR_EAP_LEN;
            }
            if (eap[4] == EAPTYPE_IDENTITY) {
                return eapol_port_event(port_idx, EAPOL_EVT_REQ_ID);
            }
            return eapol_port_event(port_idx, EAPOL_EVT_REQ_AUTH);
        }
        if (eap_code == EAPCODE_SUCCESS) {
            return eapol_port_event(port_idx, EAPOL_EVT_EAP_SUCCESS);
        }
        if (eap_code == EAPCODE_FAILURE) {
            return eapol_port_event(port_idx, EAPOL_EVT_EAP_FAILURE);
        }
        pcb->stats.invalid_frames_rcvd++;
        return EAPOL_ERR_EAP_CODE;
    }

    if (ptype == EAPOL_KEY) {
        uint32_t replay_hi;
        uint32_t replay_lo;
        rc = eapol_validate_key_desc(
            (uint32_t)(uintptr_t)(buf + body_off),
            body_len,
            (uint32_t)(uintptr_t)&key_info[0]
        );
        if (rc != EAPOL_OK) {
            pcb->stats.invalid_frames_rcvd++;
            return rc;
        }
        /* NT 5.1 FSMKeyReceive only dispatches RC4 in XP SP1 (PER_STA is #if 0). */
        if (key_info[0] != EAPOL_KEY_DESC_RC4) {
            pcb->stats.invalid_frames_rcvd++;
            return EAPOL_ERR_KEY_DESC;
        }
        replay_hi = key_info[16] | ((uint32_t)key_info[17] << 8) | ((uint32_t)key_info[18] << 16) | ((uint32_t)key_info[19] << 24);
        replay_lo = key_info[20] | ((uint32_t)key_info[21] << 8) | ((uint32_t)key_info[22] << 16) | ((uint32_t)key_info[23] << 24);
        rc = eapol_port_check_replay(port_idx, replay_hi, replay_lo);
        if (rc != EAPOL_OK) {
            pcb->stats.invalid_frames_rcvd++;
            return rc;
        }
        return eapol_port_event(port_idx, EAPOL_EVT_RX_KEY);
    }

    /* EAPOL_Start / EAPOL_Logoff received by supplicant are ignored. */
    return (int32_t)pcb->state;
}
