/*
 * NT 5.1 (Windows XP SP1) H.323 TAPI Service Provider (H323.TSP)
 * Standalone freestanding C->WASM port of core call table, state machines,
 * address classifiers, gatekeeper/config validation, and call statistics.
 *
 * Verified source origins under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/net/tapi/skywalker/h323/tsp/:
 *   - call.h:
 *       IsValidDTMFDigit, MakeCallIndex, IsTransferredCall,
 *       CHECKRESTRICTION_EXPIRE_TIME (15000),
 *       CALLREROUTING_EXPIRE_TIME (10000),
 *       CTIDENTIFY_SENT_TIMEOUT (30000),
 *       CTIDENTIFYRR_SENT_TIMEOUT (45000),
 *       CTINITIATE_SENT_TIMEOUT (60000),
 *       CALLOBJECT_STATE, FAST_START_STATE, RASCALL_STATE, H323_CALLTYPE,
 *       SUPP_CALLSTATE, Q931_STATE, Q931_CALL_STATE,
 *       H323_CALL_INBOUNDSTATES, H323_CALL_OUTBOUNDSTATES.
 *   - call.cpp:
 *       IsPhoneNumber, IsValidE164String, ValidateE164Address,
 *       CH323Call::ChangeCallState.
 *   - config.h / config.cpp:
 *       Gatekeeper/gateway/proxy precedence (GK enabled overrides GW/proxy),
 *       alerting timeout bounds (30000..CALL_ALERTING_TIMEOUT).
 *   - globals.h:
 *       CALL_ALERTING_TIMEOUT (180000), Q931_CALL_PORT (1720),
 *       H323_MAXCALLSPERLINE (32768), MAX_E164_ADDR_LEN (127),
 *       MAX_H323_ADDR_LEN (255), H221_COUNTRY_CODE_USA (0xB5),
 *       H221_COUNTRY_EXT_USA (0x00), H221_MFG_CODE_MICROSOFT (0x534C),
 *       H323_REJECT_* (1..25), H323_ALIAS_H323_PHONE_CHARS,
 *       H323_ODOTTO_CHARS, H450_OPERATION_TYPE, H450_OPCODE,
 *       H323_ADDRTYPE, DEBUG_LEVEL_FORCE, IO_BUFFER_SIZE (0x2000).
 *   - registry.cpp:
 *       Q931ListenPort range (1000..32000, default Q931_CALL_PORT),
 *       Q931AlertingTimeout range (30000..180000, default CALL_ALERTING_TIMEOUT).
 *   - debug.cpp:
 *       H323AddressTypeToString, H323CallStateToString.
 *
 * Verified TAPI SDK constants from public/sdk/inc/tapi.h:
 *   - LINEADDRESSTYPE_PHONENUMBER (0x01), LINEADDRESSTYPE_SDP (0x02),
 *     LINEADDRESSTYPE_EMAILNAME (0x04), LINEADDRESSTYPE_DOMAINNAME (0x08),
 *     LINEADDRESSTYPE_IPADDRESS (0x10).
 *   - LINECALLORIGIN_OUTBOUND (0x01), LINECALLORIGIN_INBOUND (0x80).
 *   - LINECALLSTATE_IDLE (0x0001) .. LINECALLSTATE_UNKNOWN (0x8000).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Constants from globals.h --- */

#define CALL_ALERTING_TIMEOUT          180000u
#define CALL_ALERTING_TIMEOUT_MIN       30000u
#define Q931_CALL_PORT                   1720u
#define Q931_LISTEN_PORT_MIN             1000u
#define Q931_LISTEN_PORT_MAX            32000u

#define H323_MAXCALLSPERLINE            32768u
#define MAX_E164_ADDR_LEN                 127u
#define MAX_H323_ADDR_LEN                 255u

#define H221_COUNTRY_CODE_USA            0xB5u
#define H221_COUNTRY_EXT_USA             0x00u
#define H221_MFG_CODE_MICROSOFT        0x534Cu
#define IO_BUFFER_SIZE                 0x2000u

#define DEBUG_LEVEL_FORCE                   0u

/* H323_REJECT_* reason codes (globals.h:134-158) */
#define H323_REJECT_MIN                     1u
#define H323_REJECT_MAX                    25u

/* H323_ADDRTYPE (globals.h:228-234) */
#define H323_ADDR_NOT_DEFINED               0u
#define H323_IP_DOMAIN_NAME                 1u
#define H323_IP_DOT                         2u
#define H323_IP_BINARY                      3u

/* --- Constants from call.h --- */

#define CHECKRESTRICTION_EXPIRE_TIME    15000u
#define CALLREROUTING_EXPIRE_TIME       10000u
#define CTIDENTIFY_SENT_TIMEOUT         30000u
#define CTIDENTIFYRR_SENT_TIMEOUT       45000u
#define CTINITIATE_SENT_TIMEOUT         60000u

/* CALLOBJECT_STATE (call.h:71-78) */
#define CALLOBJECT_INITIALIZED         0x00000001u
#define CALLOBJECT_SHUTDOWN            0x00000002u
#define H245_START_MSG_SENT            0x00000004u
#define TSPI_CALL_LOCAL_HOLD           0x00000008u

/* FAST_START_STATE (call.h:81-90) */
#define FAST_START_UNDECIDED           0x00000001u
#define FAST_START_NOTAVAIL            0x00000002u
#define FAST_START_AVAIL               0x00000004u
#define FAST_START_SELF_AVAIL          0x00000008u
#define FAST_START_PEER_AVAIL          0x00000010u

/* RASCALL_STATE (call.h:93-105) */
#define RASCALL_STATE_IDLE             0x00000001u
#define RASCALL_STATE_ARQSENT          0x00000002u
#define RASCALL_STATE_ARQEXPIRED       0x00000004u
#define RASCALL_STATE_DRQSENT          0x00000008u
#define RASCALL_STATE_DRQEXPIRED       0x00000010u
#define RASCALL_STATE_REGISTERED       0x00000020u
#define RASCALL_STATE_UNREGISTERED     0x00000040u
#define RASCALL_STATE_ARJRECVD         0x00000080u

/* H323_CALLTYPE (call.h:108-126) */
#define CALLTYPE_NORMAL                0x00000000u
#define CALLTYPE_TRANSFEREDSRC         0x00000020u
#define CALLTYPE_TRANSFERED_PRIMARY    0x00000200u

/* SUPP_CALLSTATE (call.h:129-153) */
#define H4503_CALLSTATE_IDLE           0x00000000u

/* Q931_STATE (call.h:157-163) */
#define Q931_CALL_CONNECTING           0x00010000u
#define Q931_CALL_CONNECTED            0x00100000u
#define Q931_CALL_DISCONNECTED         0x01000000u

/* Q931_CALL_STATE (call.h:174-194) */
#define Q931_CALL_STATE_NONE                0u
#define Q931_ORIGINATE_ADMISSION_PENDING    1u
#define Q931_SETUP_SENT                     2u
#define Q931_ALERT_RECVD                    3u
#define Q931_PROCEED_RECVD                  4u
#define Q931_CONNECT_RECVD                  5u
#define Q931_RELEASE_RECVD                  6u
#define Q931_ANSWER_ADMISSION_PENDING       7u
#define Q931_SETUP_RECVD                    8u
#define Q931_ALERT_SENT                     9u
#define Q931_PROCEED_SENT                  10u
#define Q931_CONNECT_SENT                  11u
#define Q931_RELEASE_SENT                  12u

/* --- Constants from public/sdk/inc/tapi.h --- */

#define LINEADDRESSTYPE_PHONENUMBER    0x00000001u
#define LINEADDRESSTYPE_SDP            0x00000002u
#define LINEADDRESSTYPE_EMAILNAME      0x00000004u
#define LINEADDRESSTYPE_DOMAINNAME     0x00000008u
#define LINEADDRESSTYPE_IPADDRESS      0x00000010u

#define LINECALLORIGIN_OUTBOUND        0x00000001u
#define LINECALLORIGIN_INBOUND         0x00000080u

#define LINECALLSTATE_IDLE             0x00000001u
#define LINECALLSTATE_OFFERING         0x00000002u
#define LINECALLSTATE_ACCEPTED         0x00000004u
#define LINECALLSTATE_DIALTONE         0x00000008u
#define LINECALLSTATE_DIALING          0x00000010u
#define LINECALLSTATE_RINGBACK         0x00000020u
#define LINECALLSTATE_BUSY             0x00000040u
#define LINECALLSTATE_SPECIALINFO      0x00000080u
#define LINECALLSTATE_CONNECTED        0x00000100u
#define LINECALLSTATE_PROCEEDING       0x00000200u
#define LINECALLSTATE_ONHOLD           0x00000400u
#define LINECALLSTATE_CONFERENCED      0x00000800u
#define LINECALLSTATE_ONHOLDPENDCONF   0x00001000u
#define LINECALLSTATE_ONHOLDPENDTRANS  0x00002000u
#define LINECALLSTATE_DISCONNECTED     0x00004000u
#define LINECALLSTATE_UNKNOWN          0x00008000u

/* call.h:372-386 */
#define H323_CALL_INBOUNDSTATES (LINECALLSTATE_ACCEPTED     | \
                                 LINECALLSTATE_CONNECTED    | \
                                 LINECALLSTATE_DISCONNECTED | \
                                 LINECALLSTATE_IDLE         | \
                                 LINECALLSTATE_OFFERING     | \
                                 LINECALLSTATE_RINGBACK     | \
                                 LINECALLSTATE_ONHOLD)

#define H323_CALL_OUTBOUNDSTATES (LINECALLSTATE_CONNECTED    | \
                                  LINECALLSTATE_DIALING      | \
                                  LINECALLSTATE_DISCONNECTED | \
                                  LINECALLSTATE_IDLE         | \
                                  LINECALLSTATE_RINGBACK     | \
                                  LINECALLSTATE_ONHOLD)

/* --- H450_OPCODE (globals.h:181-212) --- */

#define H450_CHECKRESTRICTION_OPCODE       18u
#define H450_CALLREROUTING_OPCODE          19u
#define H450_DIVERTINGLEGINFO1_OPCODE      20u
#define H450_DIVERTINGLEGINFO2_OPCODE      21u
#define H450_DIVERTINGLEGINFO3_OPCODE      22u
#define H450_CTIDENTIFY_OPCODE              7u
#define H450_CTINITIATE_OPCODE              9u
#define H450_CTSETUP_OPCODE                10u
#define H450_HOLDNOTIFIC_OPCODE           101u
#define H450_RETRIEVENOTIFIC_OPCODE       102u
#define H450_REMOTEHOLD_OPCODE            103u
#define H450_REMOTERETRIEVE_OPCODE        104u
#define H450_CPREQUEST_OPCODE             106u
#define H450_CPSETUP_OPCODE               107u
#define H450_GROUPINDON_OPCODE            108u
#define H450_GROUPINDOFF_OPCODE           109u
#define H450_PICKREQU_OPCODE              110u
#define H450_PICKUP_OPCODE                111u
#define H450_PICKEXE_OPCODE               112u
#define H450_CPNOTIFY_OPCODE              113u
#define H450_CPICKUPNOTIFY_OPCODE         114u
#define H450_DUMMYTYPERETURNRESULT_APDU    50u
#define H450_RETURNERROR_APDU              51u
#define H450_REJECT_APDU                   52u

/* --- Internal tables and scratch buffer --- */

#define H323_IO_BUF_SIZE   512u
#define H323_CALL_SLOTS     64u

typedef struct {
    uint32_t in_use;
    uint32_t hd_call;
    uint32_t origin;
    uint32_t call_state;
    uint32_t call_state_mode;
    uint32_t call_type;
    uint32_t obj_flags;
    uint32_t q931_state;
    uint32_t q931_flags;
    uint32_t ras_state;
    uint32_t fast_start;
    uint32_t supp_state;
    uint32_t addr_type;
    uint32_t call_ref;
    uint32_t arq_seq;
    uint32_t drq_seq;
} H323CallSlot;

typedef struct {
    uint32_t alerting_timeout;
    uint32_t listen_port;
    uint32_t gw_enabled;
    uint32_t proxy_enabled;
    uint32_t gk_enabled;
    uint32_t gk_addr_ipv4;
    uint32_t gk_port;
    uint32_t gk_logon_phone_enabled;
    uint32_t gk_logon_acct_enabled;
    uint32_t log_level;
} H323Config;

typedef struct {
    uint32_t active_calls;
    uint32_t peak_active_calls;
    uint32_t total_alloc;
    uint32_t total_outbound;
    uint32_t total_inbound;
    uint32_t total_connected;
    uint32_t total_disconnected;
    uint32_t total_closed;
    uint32_t state_transitions;
    uint32_t invalid_transitions;
    uint32_t hold_ops;
    uint32_t arq_count;
    uint32_t drq_count;
} H323Stats;

static uint8_t g_io_buf[H323_IO_BUF_SIZE];
static H323CallSlot g_calls[H323_CALL_SLOTS];
static H323Config g_cfg;
static H323Stats g_stats;
static uint32_t g_next_gen = 1u;
static uint32_t g_next_call_ref = 1u;
static uint32_t g_last_error = 0u;

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t is_single_bit(uint32_t v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

static uint32_t is_ascii_digit(uint32_t c) {
    return (c >= '0') && (c <= '9');
}

static uint32_t is_ascii_alpha(uint32_t c) {
    return ((c >= 'A') && (c <= 'Z')) || ((c >= 'a') && (c <= 'z'));
}

static uint32_t to_lower_ascii(uint32_t c) {
    if ((c >= 'A') && (c <= 'Z')) {
        return c + 32u;
    }
    return c;
}

static uint32_t is_e164_phone_char(uint32_t c) {
    /* H323_ALIAS_H323_PHONE_CHARS = L"0123456789#*," (globals.h:162) */
    return is_ascii_digit(c) || (c == '#') || (c == '*') || (c == ',');
}

static int32_t find_call_slot(uint32_t hd_call) {
    uint32_t idx;
    if (hd_call == 0u) {
        return -1;
    }
    idx = hd_call & 0xFFFFu;
    if (idx >= H323_CALL_SLOTS) {
        return -1;
    }
    if (!g_calls[idx].in_use || g_calls[idx].hd_call != hd_call) {
        return -1;
    }
    return (int32_t)idx;
}

/* --- Exported buffer and status accessors --- */

WASM_EXPORT uint32_t h323tsp_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_io_buf[0];
}

WASM_EXPORT uint32_t h323tsp_buf_size(void) {
    return H323_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t h323tsp_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t h323tsp_make_call_index(uint32_t hd_call) {
    /* MakeCallIndex(HDRVCALL) in call.h:358 returns LOWORD(hdCall). */
    return hd_call & 0xFFFFu;
}

WASM_EXPORT uint32_t h323tsp_is_transferred(uint32_t call_type) {
    /* IsTransferredCall macro in call.h:1007. */
    return ((call_type & CALLTYPE_TRANSFEREDSRC) != 0u) ||
           ((call_type & CALLTYPE_TRANSFERED_PRIMARY) != 0u);
}

/* --- Config defaults and validation (globals.h, config.h, registry.cpp) --- */

WASM_EXPORT void h323tsp_config_reset_defaults(void) {
    zero_bytes((uint8_t *)&g_cfg, (uint32_t)sizeof(g_cfg));
    g_cfg.alerting_timeout = CALL_ALERTING_TIMEOUT;
    g_cfg.listen_port = Q931_CALL_PORT;
    g_cfg.gk_port = Q931_CALL_PORT;
    g_cfg.log_level = DEBUG_LEVEL_FORCE;
}

WASM_EXPORT void h323tsp_reset(void) {
    zero_bytes((uint8_t *)g_calls, (uint32_t)sizeof(g_calls));
    zero_bytes((uint8_t *)&g_stats, (uint32_t)sizeof(g_stats));
    h323tsp_config_reset_defaults();
    g_next_gen = 1u;
    g_next_call_ref = 1u;
    g_last_error = 0u;
}

WASM_EXPORT uint32_t h323tsp_validate_listen_port(uint32_t port) {
    /* registry.cpp:407-408 */
    return (port >= Q931_LISTEN_PORT_MIN) && (port <= Q931_LISTEN_PORT_MAX);
}

WASM_EXPORT uint32_t h323tsp_validate_alerting_timeout(uint32_t ms) {
    /* registry.cpp:443-444, config.cpp:275,717 */
    return (ms >= CALL_ALERTING_TIMEOUT_MIN) && (ms <= CALL_ALERTING_TIMEOUT);
}

WASM_EXPORT uint32_t h323tsp_config_set_listen_port(uint32_t port) {
    if (h323tsp_validate_listen_port(port)) {
        g_cfg.listen_port = port;
        return 1u;
    }
    g_cfg.listen_port = Q931_CALL_PORT;
    return 0u;
}

WASM_EXPORT uint32_t h323tsp_config_get_listen_port(void) {
    return g_cfg.listen_port ? g_cfg.listen_port : Q931_CALL_PORT;
}

WASM_EXPORT uint32_t h323tsp_config_set_alerting_timeout(uint32_t ms) {
    if (h323tsp_validate_alerting_timeout(ms)) {
        g_cfg.alerting_timeout = ms;
        return 1u;
    }
    g_cfg.alerting_timeout = CALL_ALERTING_TIMEOUT;
    return 0u;
}

WASM_EXPORT uint32_t h323tsp_config_get_alerting_timeout(void) {
    return g_cfg.alerting_timeout ? g_cfg.alerting_timeout : CALL_ALERTING_TIMEOUT;
}

WASM_EXPORT void h323tsp_config_set_mode(
    uint32_t gw_enabled,
    uint32_t proxy_enabled,
    uint32_t gk_enabled
) {
    g_cfg.gw_enabled = (gw_enabled != 0u) ? 1u : 0u;
    g_cfg.proxy_enabled = (proxy_enabled != 0u) ? 1u : 0u;
    g_cfg.gk_enabled = (gk_enabled != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t h323tsp_config_get_effective_route(void) {
    /*
     * config.h:122: if Gatekeeper is enabled, Gateway and Proxy settings
     * are ignored. Returns: 0=direct, 1=gateway, 2=proxy, 3=gatekeeper.
     */
    if (g_cfg.gk_enabled) {
        return 3u;
    }
    if (g_cfg.proxy_enabled) {
        return 2u;
    }
    if (g_cfg.gw_enabled) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t h323tsp_config_set_gk_addr(uint32_t ipv4_addr, uint32_t port) {
    if (port != 0u && !h323tsp_validate_listen_port(port)) {
        g_last_error = 1u;
        return 0u;
    }
    g_cfg.gk_addr_ipv4 = ipv4_addr;
    g_cfg.gk_port = (port != 0u) ? port : Q931_CALL_PORT;
    g_last_error = 0u;
    return 1u;
}

WASM_EXPORT uint32_t h323tsp_config_get_gk_addr(void) {
    return g_cfg.gk_addr_ipv4;
}

WASM_EXPORT uint32_t h323tsp_config_get_gk_port(void) {
    return g_cfg.gk_port ? g_cfg.gk_port : Q931_CALL_PORT;
}

WASM_EXPORT void h323tsp_config_set_gk_logon(
    uint32_t phone_enabled,
    uint32_t acct_enabled
) {
    g_cfg.gk_logon_phone_enabled = (phone_enabled != 0u) ? 1u : 0u;
    g_cfg.gk_logon_acct_enabled = (acct_enabled != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t h323tsp_config_get_timeout_ms(uint32_t kind) {
    switch (kind) {
        case 0u: return CALL_ALERTING_TIMEOUT;
        case 1u: return CHECKRESTRICTION_EXPIRE_TIME;
        case 2u: return CALLREROUTING_EXPIRE_TIME;
        case 3u: return CTIDENTIFY_SENT_TIMEOUT;
        case 4u: return CTIDENTIFYRR_SENT_TIMEOUT;
        case 5u: return CTINITIATE_SENT_TIMEOUT;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t h323tsp_get_constant(uint32_t id) {
    switch (id) {
        case 0u: return Q931_CALL_PORT;
        case 1u: return CALL_ALERTING_TIMEOUT;
        case 2u: return H323_MAXCALLSPERLINE;
        case 3u: return MAX_E164_ADDR_LEN;
        case 4u: return MAX_H323_ADDR_LEN;
        case 5u: return H221_COUNTRY_CODE_USA;
        case 6u: return H221_MFG_CODE_MICROSOFT;
        case 7u: return IO_BUFFER_SIZE;
        case 8u: return H323_CALL_INBOUNDSTATES;
        case 9u: return H323_CALL_OUTBOUNDSTATES;
        default: return 0u;
    }
}

/* --- LINECALLSTATE and Q.931 state machine validators --- */

WASM_EXPORT uint32_t h323tsp_call_is_valid_transition(
    uint32_t origin,
    uint32_t from_state,
    uint32_t to_state
) {
    uint32_t allowed_mask;

    if (!is_single_bit(to_state)) {
        return 0u;
    }
    if (origin == LINECALLORIGIN_INBOUND) {
        allowed_mask = H323_CALL_INBOUNDSTATES;
    } else if (origin == LINECALLORIGIN_OUTBOUND) {
        allowed_mask = H323_CALL_OUTBOUNDSTATES;
    } else {
        return 0u;
    }
    if ((to_state & allowed_mask) == 0u) {
        return 0u;
    }
    if (from_state == 0u) {
        if (origin == LINECALLORIGIN_INBOUND) {
            return (to_state == LINECALLSTATE_OFFERING) ||
                   (to_state == LINECALLSTATE_IDLE);
        }
        return (to_state == LINECALLSTATE_DIALING) ||
               (to_state == LINECALLSTATE_IDLE);
    }
    if (!is_single_bit(from_state) || (from_state & allowed_mask) == 0u) {
        return 0u;
    }
    if (from_state == to_state) {
        return 1u;
    }
    if (to_state == LINECALLSTATE_IDLE) {
        return (from_state == LINECALLSTATE_DISCONNECTED) ||
               (from_state == LINECALLSTATE_OFFERING) ||
               (from_state == LINECALLSTATE_DIALING);
    }
    if (from_state == LINECALLSTATE_IDLE) {
        return 0u;
    }
    if (from_state == LINECALLSTATE_DISCONNECTED) {
        return (to_state == LINECALLSTATE_IDLE);
    }
    if (to_state == LINECALLSTATE_DISCONNECTED) {
        return 1u;
    }

    switch (from_state) {
        case LINECALLSTATE_OFFERING:
            return (to_state == LINECALLSTATE_ACCEPTED) ||
                   (to_state == LINECALLSTATE_RINGBACK) ||
                   (to_state == LINECALLSTATE_CONNECTED);
        case LINECALLSTATE_ACCEPTED:
            return (to_state == LINECALLSTATE_RINGBACK) ||
                   (to_state == LINECALLSTATE_CONNECTED);
        case LINECALLSTATE_DIALING:
            return (to_state == LINECALLSTATE_RINGBACK) ||
                   (to_state == LINECALLSTATE_CONNECTED);
        case LINECALLSTATE_RINGBACK:
            return (to_state == LINECALLSTATE_CONNECTED);
        case LINECALLSTATE_CONNECTED:
            return (to_state == LINECALLSTATE_ONHOLD);
        case LINECALLSTATE_ONHOLD:
            return (to_state == LINECALLSTATE_CONNECTED);
        default:
            return 0u;
    }
}

static uint32_t is_valid_q931_transition(
    uint32_t origin,
    uint32_t from_q931,
    uint32_t to_q931
) {
    if (from_q931 == to_q931) {
        return 1u;
    }
    if (origin == LINECALLORIGIN_OUTBOUND) {
        switch (from_q931) {
            case Q931_CALL_STATE_NONE:
                return (to_q931 == Q931_ORIGINATE_ADMISSION_PENDING) ||
                       (to_q931 == Q931_SETUP_SENT);
            case Q931_ORIGINATE_ADMISSION_PENDING:
                return (to_q931 == Q931_SETUP_SENT) ||
                       (to_q931 == Q931_RELEASE_SENT) ||
                       (to_q931 == Q931_RELEASE_RECVD);
            case Q931_SETUP_SENT:
                return (to_q931 == Q931_PROCEED_RECVD) ||
                       (to_q931 == Q931_ALERT_RECVD) ||
                       (to_q931 == Q931_CONNECT_RECVD) ||
                       (to_q931 == Q931_RELEASE_RECVD) ||
                       (to_q931 == Q931_RELEASE_SENT);
            case Q931_PROCEED_RECVD:
                return (to_q931 == Q931_ALERT_RECVD) ||
                       (to_q931 == Q931_CONNECT_RECVD) ||
                       (to_q931 == Q931_RELEASE_RECVD) ||
                       (to_q931 == Q931_RELEASE_SENT);
            case Q931_ALERT_RECVD:
                return (to_q931 == Q931_CONNECT_RECVD) ||
                       (to_q931 == Q931_RELEASE_RECVD) ||
                       (to_q931 == Q931_RELEASE_SENT);
            case Q931_CONNECT_RECVD:
                return (to_q931 == Q931_RELEASE_RECVD) ||
                       (to_q931 == Q931_RELEASE_SENT);
            default:
                return 0u;
        }
    }
    if (origin == LINECALLORIGIN_INBOUND) {
        switch (from_q931) {
            case Q931_CALL_STATE_NONE:
                return (to_q931 == Q931_SETUP_RECVD) ||
                       (to_q931 == Q931_ANSWER_ADMISSION_PENDING);
            case Q931_SETUP_RECVD:
                return (to_q931 == Q931_PROCEED_SENT) ||
                       (to_q931 == Q931_ALERT_SENT) ||
                       (to_q931 == Q931_ANSWER_ADMISSION_PENDING) ||
                       (to_q931 == Q931_CONNECT_SENT) ||
                       (to_q931 == Q931_RELEASE_SENT) ||
                       (to_q931 == Q931_RELEASE_RECVD);
            case Q931_ANSWER_ADMISSION_PENDING:
                return (to_q931 == Q931_PROCEED_SENT) ||
                       (to_q931 == Q931_ALERT_SENT) ||
                       (to_q931 == Q931_CONNECT_SENT) ||
                       (to_q931 == Q931_RELEASE_SENT) ||
                       (to_q931 == Q931_RELEASE_RECVD);
            case Q931_PROCEED_SENT:
                return (to_q931 == Q931_ALERT_SENT) ||
                       (to_q931 == Q931_CONNECT_SENT) ||
                       (to_q931 == Q931_RELEASE_SENT) ||
                       (to_q931 == Q931_RELEASE_RECVD);
            case Q931_ALERT_SENT:
                return (to_q931 == Q931_CONNECT_SENT) ||
                       (to_q931 == Q931_RELEASE_SENT) ||
                       (to_q931 == Q931_RELEASE_RECVD);
            case Q931_CONNECT_SENT:
                return (to_q931 == Q931_RELEASE_SENT) ||
                       (to_q931 == Q931_RELEASE_RECVD);
            default:
                return 0u;
        }
    }
    return 0u;
}

/* --- Call handle table operations --- */

WASM_EXPORT uint32_t h323tsp_call_alloc(
    uint32_t origin,
    uint32_t call_type,
    uint32_t addr_type
) {
    uint32_t i;
    uint32_t gen;
    uint32_t hd;

    if (origin != LINECALLORIGIN_OUTBOUND && origin != LINECALLORIGIN_INBOUND) {
        g_last_error = 2u;
        return 0u;
    }

    for (i = 0; i < H323_CALL_SLOTS; i++) {
        if (!g_calls[i].in_use) {
            gen = g_next_gen++;
            if (gen == 0u || gen > 0x7FFFu) {
                gen = 1u;
                g_next_gen = 2u;
            }
            hd = (gen << 16) | i;

            zero_bytes((uint8_t *)&g_calls[i], (uint32_t)sizeof(g_calls[i]));
            g_calls[i].in_use = 1u;
            g_calls[i].hd_call = hd;
            g_calls[i].origin = origin;
            g_calls[i].call_state = (origin == LINECALLORIGIN_INBOUND)
                                        ? LINECALLSTATE_OFFERING
                                        : LINECALLSTATE_DIALING;
            g_calls[i].call_type = call_type;
            g_calls[i].obj_flags = CALLOBJECT_INITIALIZED;
            g_calls[i].q931_state = Q931_CALL_STATE_NONE;
            g_calls[i].ras_state = RASCALL_STATE_IDLE;
            g_calls[i].fast_start = FAST_START_UNDECIDED;
            g_calls[i].supp_state = H4503_CALLSTATE_IDLE;
            g_calls[i].addr_type = addr_type;
            g_calls[i].call_ref = g_next_call_ref & 0x7FFFu;
            g_next_call_ref++;
            if ((g_next_call_ref & 0x7FFFu) == 0u) {
                g_next_call_ref = 1u;
            }

            g_stats.active_calls++;
            if (g_stats.active_calls > g_stats.peak_active_calls) {
                g_stats.peak_active_calls = g_stats.active_calls;
            }
            g_stats.total_alloc++;
            if (origin == LINECALLORIGIN_INBOUND) {
                g_stats.total_inbound++;
            } else {
                g_stats.total_outbound++;
            }
            g_last_error = 0u;
            return hd;
        }
    }

    g_last_error = 3u;
    return 0u;
}

WASM_EXPORT uint32_t h323tsp_call_close(uint32_t hd_call) {
    int32_t idx = find_call_slot(hd_call);
    if (idx < 0) {
        g_last_error = 4u;
        return 0u;
    }
    g_calls[idx].obj_flags |= CALLOBJECT_SHUTDOWN;
    g_calls[idx].call_state = LINECALLSTATE_IDLE;
    g_calls[idx].in_use = 0u;
    g_calls[idx].hd_call = 0u;
    if (g_stats.active_calls > 0u) {
        g_stats.active_calls--;
    }
    g_stats.total_closed++;
    g_last_error = 0u;
    return 1u;
}

WASM_EXPORT uint32_t h323tsp_call_set_state(
    uint32_t hd_call,
    uint32_t new_state,
    uint32_t mode
) {
    int32_t idx = find_call_slot(hd_call);
    uint32_t old_state;

    if (idx < 0) {
        g_last_error = 4u;
        return 0u;
    }
    old_state = g_calls[idx].call_state;
    if (!h323tsp_call_is_valid_transition(g_calls[idx].origin, old_state, new_state)) {
        g_stats.invalid_transitions++;
        g_last_error = 5u;
        return 0u;
    }
    g_calls[idx].call_state = new_state;
    g_calls[idx].call_state_mode = mode;
    if (new_state != LINECALLSTATE_ONHOLD) {
        g_calls[idx].obj_flags &= ~TSPI_CALL_LOCAL_HOLD;
    }
    g_stats.state_transitions++;
    if (new_state == LINECALLSTATE_CONNECTED && old_state != LINECALLSTATE_CONNECTED &&
        old_state != LINECALLSTATE_ONHOLD) {
        g_stats.total_connected++;
    } else if (new_state == LINECALLSTATE_DISCONNECTED &&
               old_state != LINECALLSTATE_DISCONNECTED) {
        g_stats.total_disconnected++;
    }
    g_last_error = 0u;
    return 1u;
}

WASM_EXPORT uint32_t h323tsp_call_set_q931_state(
    uint32_t hd_call,
    uint32_t q931_state,
    uint32_t q931_flags
) {
    int32_t idx = find_call_slot(hd_call);
    uint32_t valid_flags = Q931_CALL_CONNECTING | Q931_CALL_CONNECTED | Q931_CALL_DISCONNECTED;

    if (idx < 0) {
        g_last_error = 4u;
        return 0u;
    }
    if ((q931_flags & ~valid_flags) != 0u) {
        g_last_error = 6u;
        return 0u;
    }
    if (!is_valid_q931_transition(g_calls[idx].origin, g_calls[idx].q931_state, q931_state)) {
        g_stats.invalid_transitions++;
        g_last_error = 5u;
        return 0u;
    }
    g_calls[idx].q931_state = q931_state;
    g_calls[idx].q931_flags = q931_flags;
    g_last_error = 0u;
    return 1u;
}

WASM_EXPORT uint32_t h323tsp_call_set_ras_state(uint32_t hd_call, uint32_t ras_state) {
    int32_t idx = find_call_slot(hd_call);
    uint32_t valid_mask = RASCALL_STATE_IDLE | RASCALL_STATE_ARQSENT |
                          RASCALL_STATE_ARQEXPIRED | RASCALL_STATE_DRQSENT |
                          RASCALL_STATE_DRQEXPIRED | RASCALL_STATE_REGISTERED |
                          RASCALL_STATE_UNREGISTERED | RASCALL_STATE_ARJRECVD;
    if (idx < 0) {
        g_last_error = 4u;
        return 0u;
    }
    if (!is_single_bit(ras_state) || (ras_state & valid_mask) == 0u) {
        g_last_error = 6u;
        return 0u;
    }
    g_calls[idx].ras_state = ras_state;
    if (ras_state == RASCALL_STATE_ARQSENT) {
        g_calls[idx].arq_seq++;
        g_stats.arq_count++;
    } else if (ras_state == RASCALL_STATE_DRQSENT) {
        g_calls[idx].drq_seq++;
        g_stats.drq_count++;
    }
    g_last_error = 0u;
    return 1u;
}

WASM_EXPORT uint32_t h323tsp_call_set_supp_state(uint32_t hd_call, uint32_t supp_state) {
    int32_t idx = find_call_slot(hd_call);
    if (idx < 0) {
        g_last_error = 4u;
        return 0u;
    }
    if ((supp_state & ~0x000FFFFFu) != 0u) {
        g_last_error = 6u;
        return 0u;
    }
    g_calls[idx].supp_state = supp_state;
    g_last_error = 0u;
    return 1u;
}

WASM_EXPORT uint32_t h323tsp_call_set_hold(uint32_t hd_call, uint32_t local_hold) {
    int32_t idx = find_call_slot(hd_call);
    if (idx < 0) {
        g_last_error = 4u;
        return 0u;
    }
    if (g_calls[idx].call_state == LINECALLSTATE_CONNECTED) {
        g_calls[idx].call_state = LINECALLSTATE_ONHOLD;
        if (local_hold) {
            g_calls[idx].obj_flags |= TSPI_CALL_LOCAL_HOLD;
        } else {
            g_calls[idx].obj_flags &= ~TSPI_CALL_LOCAL_HOLD;
        }
        g_stats.hold_ops++;
        g_stats.state_transitions++;
        g_last_error = 0u;
        return 1u;
    }
    if (g_calls[idx].call_state == LINECALLSTATE_ONHOLD) {
        g_calls[idx].call_state = LINECALLSTATE_CONNECTED;
        g_calls[idx].obj_flags &= ~TSPI_CALL_LOCAL_HOLD;
        g_stats.hold_ops++;
        g_stats.state_transitions++;
        g_last_error = 0u;
        return 1u;
    }
    g_stats.invalid_transitions++;
    g_last_error = 5u;
    return 0u;
}

WASM_EXPORT uint32_t h323tsp_call_is_on_hold(uint32_t hd_call) {
    int32_t idx = find_call_slot(hd_call);
    if (idx < 0) {
        return 0u;
    }
    return g_calls[idx].call_state == LINECALLSTATE_ONHOLD;
}

WASM_EXPORT uint32_t h323tsp_call_is_on_local_hold(uint32_t hd_call) {
    int32_t idx = find_call_slot(hd_call);
    if (idx < 0) {
        return 0u;
    }
    return (g_calls[idx].call_state == LINECALLSTATE_ONHOLD) &&
           ((g_calls[idx].obj_flags & TSPI_CALL_LOCAL_HOLD) != 0u);
}

WASM_EXPORT uint32_t h323tsp_call_get_state(uint32_t hd_call) {
    int32_t idx = find_call_slot(hd_call);
    return (idx < 0) ? 0u : g_calls[idx].call_state;
}

WASM_EXPORT uint32_t h323tsp_call_get_q931_state(uint32_t hd_call) {
    int32_t idx = find_call_slot(hd_call);
    return (idx < 0) ? 0u : g_calls[idx].q931_state;
}

WASM_EXPORT uint32_t h323tsp_call_get_ras_state(uint32_t hd_call) {
    int32_t idx = find_call_slot(hd_call);
    return (idx < 0) ? 0u : g_calls[idx].ras_state;
}

WASM_EXPORT uint32_t h323tsp_call_get_flags(uint32_t hd_call) {
    int32_t idx = find_call_slot(hd_call);
    return (idx < 0) ? 0u : g_calls[idx].obj_flags;
}

WASM_EXPORT uint32_t h323tsp_call_get_call_ref(uint32_t hd_call) {
    int32_t idx = find_call_slot(hd_call);
    return (idx < 0) ? 0u : g_calls[idx].call_ref;
}

/* --- Address type classifiers and digit validators (call.h, call.cpp, globals.h) --- */

WASM_EXPORT uint32_t h323tsp_is_valid_dtmf_digit(uint32_t ch) {
    /* Exact IsValidDTMFDigit macro from call.h:46-52. */
    return ((ch >= '0') && (ch <= '9')) ||
           ((ch >= 'A') && (ch <= 'D')) ||
           (ch == '*') || (ch == '#') || (ch == '!') || (ch == ',');
}

WASM_EXPORT uint32_t h323tsp_is_phone_number(uint32_t len) {
    /* Exact IsPhoneNumber from call.cpp:11791. */
    uint32_t i;
    if (len == 0u || len > H323_IO_BUF_SIZE) {
        return 0u;
    }
    for (i = 0; i < len; i++) {
        uint32_t c = g_io_buf[i];
        if (!is_ascii_digit(c) && c != '#' && c != '*' && c != '+') {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t h323tsp_is_valid_e164(uint32_t len) {
    /* Exact IsValidE164String from call.cpp:11811. */
    uint32_t i;
    if (len == 0u || len > MAX_E164_ADDR_LEN || len > H323_IO_BUF_SIZE) {
        return 0u;
    }
    for (i = 0; i < len; i++) {
        uint32_t c = g_io_buf[i];
        if (!is_ascii_digit(c) && c != '*' && c != '#' && c != '!' && c != ',') {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t h323tsp_filter_e164(uint32_t in_len, uint32_t out_off) {
    /*
     * Filters g_io_buf[0..in_len] into g_io_buf[out_off..] keeping only
     * H323_ALIAS_H323_PHONE_CHARS ("0123456789#*,"), matching
     * ValidateE164Address in call.cpp:2647.
     */
    uint32_t i;
    uint32_t out_len = 0u;

    if (in_len > H323_IO_BUF_SIZE || out_off >= H323_IO_BUF_SIZE) {
        return 0u;
    }
    for (i = 0; i < in_len; i++) {
        uint32_t c = g_io_buf[i];
        if (is_e164_phone_char(c)) {
            if (out_off + out_len >= H323_IO_BUF_SIZE || out_len >= MAX_E164_ADDR_LEN) {
                break;
            }
            g_io_buf[out_off + out_len] = (uint8_t)c;
            out_len++;
        }
    }
    if (out_off + out_len < H323_IO_BUF_SIZE) {
        g_io_buf[out_off + out_len] = 0u;
    }
    return out_len;
}

WASM_EXPORT uint32_t h323tsp_parse_ipv4(uint32_t len) {
    uint32_t i;
    uint32_t octets[4];
    uint32_t part = 0u;
    uint32_t val = 0u;
    uint32_t digits = 0u;

    if (len < 7u || len > 15u || len > H323_IO_BUF_SIZE) {
        g_last_error = 7u;
        return 0u;
    }
    octets[0] = 0u;
    octets[1] = 0u;
    octets[2] = 0u;
    octets[3] = 0u;

    for (i = 0; i < len; i++) {
        uint32_t c = g_io_buf[i];
        if (is_ascii_digit(c)) {
            val = val * 10u + (c - '0');
            digits++;
            if (val > 255u || digits > 3u) {
                g_last_error = 7u;
                return 0u;
            }
        } else if (c == '.') {
            if (digits == 0u || part >= 3u) {
                g_last_error = 7u;
                return 0u;
            }
            octets[part++] = val;
            val = 0u;
            digits = 0u;
        } else {
            g_last_error = 7u;
            return 0u;
        }
    }
    if (part != 3u || digits == 0u) {
        g_last_error = 7u;
        return 0u;
    }
    octets[3] = val;
    g_last_error = 0u;
    return (octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3];
}

static uint32_t has_url_scheme(uint32_t len) {
    uint32_t i;
    if (len < 3u || !is_ascii_alpha(g_io_buf[0])) {
        return 0u;
    }
    for (i = 1u; i < len; i++) {
        uint32_t c = to_lower_ascii(g_io_buf[i]);
        if (c == ':') {
            return (i + 1u < len) ? 1u : 0u;
        }
        if (!is_ascii_alpha(c) && !is_ascii_digit(c) &&
            c != '+' && c != '-' && c != '.') {
            return 0u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t h323tsp_classify_address(uint32_t len) {
    uint32_t i;
    uint32_t at_count = 0u;
    uint32_t at_pos = 0u;
    uint32_t has_invalid_host = 0u;

    if (len == 0u || len > MAX_H323_ADDR_LEN || len > H323_IO_BUF_SIZE) {
        return 0u;
    }
    if (has_url_scheme(len)) {
        return LINEADDRESSTYPE_SDP;
    }
    if (h323tsp_parse_ipv4(len) != 0u || (len == 7u && g_last_error == 0u)) {
        return LINEADDRESSTYPE_IPADDRESS;
    }
    if (h323tsp_is_phone_number(len)) {
        return LINEADDRESSTYPE_PHONENUMBER;
    }

    for (i = 0; i < len; i++) {
        uint32_t c = g_io_buf[i];
        if (c == '@') {
            at_count++;
            at_pos = i;
        } else if (!is_ascii_alpha(c) && !is_ascii_digit(c) &&
                   c != '.' && c != '-' && c != '_') {
            has_invalid_host = 1u;
        }
    }
    if (at_count == 1u && at_pos > 0u && at_pos + 1u < len && !has_invalid_host) {
        return LINEADDRESSTYPE_EMAILNAME;
    }
    if (at_count == 0u && !has_invalid_host &&
        g_io_buf[0] != '.' && g_io_buf[len - 1u] != '.') {
        return LINEADDRESSTYPE_DOMAINNAME;
    }
    return 0u;
}

WASM_EXPORT uint32_t h323tsp_addr_type_for_line_type(uint32_t line_addr_type) {
    /* Maps TAPI LINEADDRESSTYPE_* to H323_ADDRTYPE (globals.h:228-234). */
    switch (line_addr_type) {
        case LINEADDRESSTYPE_IPADDRESS:
            return H323_IP_DOT;
        case LINEADDRESSTYPE_DOMAINNAME:
        case LINEADDRESSTYPE_EMAILNAME:
        case LINEADDRESSTYPE_SDP:
            return H323_IP_DOMAIN_NAME;
        default:
            return H323_ADDR_NOT_DEFINED;
    }
}

WASM_EXPORT uint32_t h323tsp_is_valid_h450_opcode(uint32_t opcode) {
    switch (opcode) {
        case H450_DUMMYTYPERETURNRESULT_APDU:
        case H450_RETURNERROR_APDU:
        case H450_REJECT_APDU:
        case H450_CHECKRESTRICTION_OPCODE:
        case H450_CALLREROUTING_OPCODE:
        case H450_DIVERTINGLEGINFO1_OPCODE:
        case H450_DIVERTINGLEGINFO2_OPCODE:
        case H450_DIVERTINGLEGINFO3_OPCODE:
        case H450_CTIDENTIFY_OPCODE:
        case H450_CTINITIATE_OPCODE:
        case H450_CTSETUP_OPCODE:
        case H450_HOLDNOTIFIC_OPCODE:
        case H450_RETRIEVENOTIFIC_OPCODE:
        case H450_REMOTEHOLD_OPCODE:
        case H450_REMOTERETRIEVE_OPCODE:
        case H450_CPREQUEST_OPCODE:
        case H450_CPSETUP_OPCODE:
        case H450_GROUPINDON_OPCODE:
        case H450_GROUPINDOFF_OPCODE:
        case H450_PICKREQU_OPCODE:
        case H450_PICKUP_OPCODE:
        case H450_PICKEXE_OPCODE:
        case H450_CPNOTIFY_OPCODE:
        case H450_CPICKUPNOTIFY_OPCODE:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t h323tsp_is_valid_reject_reason(uint32_t reason) {
    /* H323_REJECT_NO_BANDWIDTH (1) .. H323_REJECT_GATEKEEPER_TERMINATED (25) */
    return (reason >= H323_REJECT_MIN) && (reason <= H323_REJECT_MAX);
}

/* --- Call statistics --- */

WASM_EXPORT uint32_t h323tsp_stats_get(uint32_t metric) {
    switch (metric) {
        case 0u:  return g_stats.active_calls;
        case 1u:  return g_stats.peak_active_calls;
        case 2u:  return g_stats.total_alloc;
        case 3u:  return g_stats.total_outbound;
        case 4u:  return g_stats.total_inbound;
        case 5u:  return g_stats.total_connected;
        case 6u:  return g_stats.total_disconnected;
        case 7u:  return g_stats.total_closed;
        case 8u:  return g_stats.state_transitions;
        case 9u:  return g_stats.invalid_transitions;
        case 10u: return g_stats.hold_ops;
        case 11u: return g_stats.arq_count;
        case 12u: return g_stats.drq_count;
        case 13u: return H323_CALL_SLOTS;
        default:  return 0u;
    }
}
