/*
 * raseap.c - Windows XP SP1 PPP Extensible Authentication Protocol (EAP)
 * Freestanding C->WASM port of packet build/parse/validation, EAP type
 * classification, protocol table lookup, authenticator/authenticatee session
 * state machine, retry/timeout handling, and statistics.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/rras/ras/ppp/raseap/raseap.h
 *     - EAPSTATE (Initial, IdentityRequestSent, Working,
 *       EapPacketSentToAuthServer, EapPacketSentToClient,
 *       NotificationSentToClient)
 *     - EAPTYPE (Identity=1, Notification=2, Nak=3, MD5Challenge=4,
 *       SKey=5, GenericTokenCard=6)
 *     - EAPCB, EAP_INFO, bNextId, gbldwGuid, gbldwNumEapProtocols
 *   net/rras/ras/ppp/raseap/raseap.c
 *     - EapBegin, EapEnd, EapMakeMessage, MakeAuthenticateeMessage,
 *       MakeAuthenticatorMessage, EapDllWork action mapping,
 *       GetEapTypeIndex, MakeRequestAttributes
 *   net/rras/ras/inc/eaptypeid.h
 *     - PPP_EAP_CHAP (4), PPP_EAP_TLS (13), PPP_EAP_PEAP (25),
 *       PPP_EAP_MSCHAPv2 (26)
 *   net/rras/ras/inc/pppcp.h
 *     - PPP_EAP_PROTOCOL (0xC227), PPP_CONFIG_HDR_LEN (4)
 *     - APA_NoAction..APA_Authenticate
 *   public/sdk/inc/raseapif.h
 *     - EAPCODE_Request (1), EAPCODE_Response (2), EAPCODE_Success (3),
 *       EAPCODE_Failure (4), MAXEAPCODE (4)
 *     - PPP_EAP_PACKET_HDR_LEN (4)
 *     - RAS_EAP_ROLE_* and RAS_EAP_FLAG_* flags
 *     - EAPACTION_* enum values
 *     - RAS_AUTH_ATTRIBUTE_TYPE (raatUserName=1, raatReplyMessage=18,
 *       raatState=24, raatSessionTimeout=27, raatEAPMessage=79)
 *   public/sdk/inc/lmcons.h
 *     - CNLEN (15), DNLEN (15), UNLEN (256), PWLEN (256)
 *   public/sdk/inc/winerror.h, public/sdk/inc/raserror.h
 *     - NO_ERROR (0), ERROR_NOT_ENOUGH_MEMORY (8), ERROR_NOT_SUPPORTED (50)
 *     - RASBASE (600), ERROR_BUFFER_TOO_SMALL (603),
 *       ERROR_AUTHENTICATION_FAILURE (691), ERROR_INTERACTIVE_MODE (703),
 *       ERROR_PPP_INVALID_PACKET (722)
 *
 * ABI rules:
 *   - Exported scalar parameters use uint32_t to avoid wasm32 signext i8.
 *   - All large buffers and tables are static (64 KiB wasm32 stack).
 *   - Zero libc imports: static byte loops for zero/copy, no 64-bit multiplies.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 constants                                                   */
/* ------------------------------------------------------------------ */

/* net/rras/ras/inc/pppcp.h */
#define PPP_EAP_PROTOCOL                0xC227u
#define PPP_CONFIG_HDR_LEN              4u

#define APA_NoAction                    0u
#define APA_Done                        1u
#define APA_SendAndDone                 2u
#define APA_Send                        3u
#define APA_SendWithTimeout             4u
#define APA_SendWithTimeout2            5u
#define APA_Authenticate                6u

/* public/sdk/inc/raseapif.h */
#define EAPCODE_Request                 1u
#define EAPCODE_Response                2u
#define EAPCODE_Success                 3u
#define EAPCODE_Failure                 4u
#define MAXEAPCODE                      4u
#define PPP_EAP_PACKET_HDR_LEN          4u

#define RAS_EAP_ROLE_AUTHENTICATOR      0x00000001u
#define RAS_EAP_ROLE_AUTHENTICATEE      0x00000002u
#define RAS_EAP_ROLE_EXCLUDE_IN_EAP     0x00000004u
#define RAS_EAP_ROLE_EXCLUDE_IN_PEAP    0x00000008u
#define RAS_EAP_ROLE_WIRELESS_EAP       0x00000010u
#define RAS_EAP_ROLE_VPN_EAP            0x00000020u

#define RAS_EAP_FLAG_ROUTER             0x00000001u
#define RAS_EAP_FLAG_NON_INTERACTIVE    0x00000002u
#define RAS_EAP_FLAG_LOGON              0x00000004u
#define RAS_EAP_FLAG_PREVIEW            0x00000008u
#define RAS_EAP_FLAG_FIRST_LINK         0x00000010u
#define RAS_EAP_FLAG_MACHINE_AUTH       0x00000020u
#define RAS_EAP_FLAG_GUEST_ACCESS       0x00000040u
#define RAS_EAP_FLAG_8021X_AUTH         0x00000080u

#define EAPACTION_NoAction              0u
#define EAPACTION_Authenticate          1u
#define EAPACTION_Done                  2u
#define EAPACTION_SendAndDone           3u
#define EAPACTION_Send                  4u
#define EAPACTION_SendWithTimeout       5u
#define EAPACTION_SendWithTimeoutInteractive 6u

#define RAAT_UserName                   1u
#define RAAT_ReplyMessage               18u
#define RAAT_State                      24u
#define RAAT_SessionTimeout             27u
#define RAAT_EAPMessage                 79u

/* net/rras/ras/ppp/raseap/raseap.h */
#define EAPSTATE_Initial                    0u
#define EAPSTATE_IdentityRequestSent        1u
#define EAPSTATE_Working                    2u
#define EAPSTATE_EapPacketSentToAuthServer  3u
#define EAPSTATE_EapPacketSentToClient      4u
#define EAPSTATE_NotificationSentToClient   5u

#define EAPTYPE_Identity                1u
#define EAPTYPE_Notification            2u
#define EAPTYPE_Nak                     3u
#define EAPTYPE_MD5Challenge            4u
#define EAPTYPE_SKey                    5u
#define EAPTYPE_GenericTokenCard        6u

/* net/rras/ras/inc/eaptypeid.h */
#define PPP_EAP_CHAP                    4u
#define PPP_EAP_TLS                     13u
#define PPP_EAP_PEAP                    25u
#define PPP_EAP_MSCHAPv2                26u

/* public/sdk/inc/lmcons.h */
#define CNLEN                           15u
#define DNLEN                           CNLEN
#define UNLEN                           256u
#define PWLEN                           256u
#define EAP_MAX_IDENTITY_LEN            (DNLEN + UNLEN + 1u)

/* public/sdk/inc/winerror.h, public/sdk/inc/raserror.h */
#define NO_ERROR                        0u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_NOT_ENOUGH_MEMORY         8u
#define ERROR_NOT_SUPPORTED             50u
#define RASBASE                         600u
#define ERROR_BUFFER_TOO_SMALL          (RASBASE + 3u)
#define ERROR_AUTHENTICATION_FAILURE    (RASBASE + 91u)
#define ERROR_INTERACTIVE_MODE          (RASBASE + 103u)
#define ERROR_PPP_INVALID_PACKET        (RASBASE + 122u)

#define INVALID_INDEX                   0xFFFFFFFFu

/* EAP code classifier ids */
#define EAP_CODE_CLASS_UNKNOWN          0u
#define EAP_CODE_CLASS_REQUEST          1u
#define EAP_CODE_CLASS_RESPONSE         2u
#define EAP_CODE_CLASS_SUCCESS          3u
#define EAP_CODE_CLASS_FAILURE          4u

/* EAP type classifier ids */
#define EAP_TYPE_CLASS_UNKNOWN          0u
#define EAP_TYPE_CLASS_IDENTITY         1u
#define EAP_TYPE_CLASS_NOTIFICATION     2u
#define EAP_TYPE_CLASS_NAK              3u
#define EAP_TYPE_CLASS_MD5_CHALLENGE    4u
#define EAP_TYPE_CLASS_SKEY             5u
#define EAP_TYPE_CLASS_GTC              6u
#define EAP_TYPE_CLASS_TLS              7u
#define EAP_TYPE_CLASS_PEAP             8u
#define EAP_TYPE_CLASS_MSCHAPV2         9u

/* Static pool limits */
#define EAP_MAX_PROTOCOLS               16u
#define EAP_MAX_SESSIONS                8u
#define EAP_MAX_PACKET_LEN              1500u
#define EAP_MAX_STATE_ATTR_LEN          256u
#define EAP_DEFAULT_MAX_RETRIES         3u
#define EAP_DEFAULT_TIMEOUT_MS          3000u
#define EAP_INTERACTIVE_TIMEOUT_THRESH  10u

/* Stat IDs */
#define EAP_STAT_PACKETS_BUILT          0u
#define EAP_STAT_PACKETS_PARSED         1u
#define EAP_STAT_PACKETS_VALID          2u
#define EAP_STAT_PACKETS_INVALID        3u
#define EAP_STAT_PACKETS_DROPPED        4u
#define EAP_STAT_RETRIES                5u
#define EAP_STAT_TIMEOUTS               6u
#define EAP_STAT_IDENTITY_REQS          7u
#define EAP_STAT_IDENTITY_RESPS         8u
#define EAP_STAT_NOTIF_REQS             9u
#define EAP_STAT_NOTIF_RESPS            10u
#define EAP_STAT_NAKS_SENT              11u
#define EAP_STAT_SUCCESSES              12u
#define EAP_STAT_FAILURES               13u
#define EAP_STAT_SESSIONS_BEGIN         14u
#define EAP_STAT_SESSIONS_END           15u
#define EAP_STAT_AUTH_COMPLETIONS       16u
#define EAP_STAT_AUTH_FAILURES          17u
#define EAP_STAT_COUNT                  18u

/* ------------------------------------------------------------------ */
/* Static structs and state                                           */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t in_use;
    uint32_t type_id;
    uint32_t roles;
    uint32_t flags;
} EapProtocolEntry;

typedef struct {
    uint32_t in_use;
    uint32_t eap_state;
    uint32_t f_authenticator;
    uint32_t dw_eap_index;
    uint32_t dw_eap_type_to_be_used;
    uint32_t dw_flags;
    uint32_t dw_id_expected;
    uint32_t f_interactive_timeout;
    uint32_t retry_count;
    uint32_t max_retries;
    uint32_t timeout_ms;
    uint32_t session_timeout_sec;
    uint32_t last_action;
    uint32_t last_error;
    uint32_t saved_auth_result;
    uint32_t ui_invocation_id;
    uint32_t cb_identity;
    uint32_t cb_send_buf;
    uint32_t cb_saved_auth_pkt;
    uint32_t cb_state_attr;
    uint8_t  sz_identity[EAP_MAX_IDENTITY_LEN + 1u];
    uint8_t  send_buf[EAP_MAX_PACKET_LEN];
    uint8_t  saved_auth_pkt[EAP_MAX_PACKET_LEN];
    uint8_t  state_attr[EAP_MAX_STATE_ATTR_LEN];
} EapSession;

/* Globals mirroring raseap.h */
static uint32_t g_next_id = 0u;
static uint32_t g_guid = 1u;
static uint32_t g_num_protocols = 0u;
static uint32_t g_initialized = 0u;

static EapProtocolEntry g_eap_table[EAP_MAX_PROTOCOLS];
static EapSession g_sessions[EAP_MAX_SESSIONS];
static uint32_t g_stats[EAP_STAT_COUNT];

/* Static scratch buffers for JS linear memory callers */
static uint8_t g_in_buf[EAP_MAX_PACKET_LEN];
static uint8_t g_out_buf[EAP_MAX_PACKET_LEN];

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (no libc memcpy/memset)                  */
/* ------------------------------------------------------------------ */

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

/* HostToWireFormat16 / WireToHostFormat16 from ppputil.h */
static uint32_t wire_to_host16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void host_to_wire16(uint32_t val, uint8_t *p) {
    p[0] = (uint8_t)((val >> 8) & 0xFFu);
    p[1] = (uint8_t)(val & 0xFFu);
}

static uint32_t get_type_index_internal(uint32_t eap_type_id) {
    uint32_t i;
    for (i = 0u; i < g_num_protocols; i++) {
        if (g_eap_table[i].in_use && g_eap_table[i].type_id == eap_type_id) {
            return i;
        }
    }
    return INVALID_INDEX;
}

static void register_default_types(void) {
    /* Built-in NT 5.1 EAP protocol types (eaptypeid.h, raseap.h) */
    g_num_protocols = 0u;

    g_eap_table[0].in_use = 1u;
    g_eap_table[0].type_id = PPP_EAP_CHAP; /* MD5-Challenge = 4 */
    g_eap_table[0].roles = RAS_EAP_ROLE_AUTHENTICATOR |
                           RAS_EAP_ROLE_AUTHENTICATEE |
                           RAS_EAP_ROLE_EXCLUDE_IN_PEAP;
    g_eap_table[0].flags = 0u;

    g_eap_table[1].in_use = 1u;
    g_eap_table[1].type_id = PPP_EAP_TLS; /* Smartcard/TLS = 13 */
    g_eap_table[1].roles = RAS_EAP_ROLE_AUTHENTICATOR |
                           RAS_EAP_ROLE_AUTHENTICATEE |
                           RAS_EAP_ROLE_WIRELESS_EAP |
                           RAS_EAP_ROLE_VPN_EAP;
    g_eap_table[1].flags = RAS_EAP_FLAG_MACHINE_AUTH | RAS_EAP_FLAG_8021X_AUTH;

    g_eap_table[2].in_use = 1u;
    g_eap_table[2].type_id = PPP_EAP_PEAP; /* PEAP = 25 */
    g_eap_table[2].roles = RAS_EAP_ROLE_AUTHENTICATOR |
                           RAS_EAP_ROLE_AUTHENTICATEE |
                           RAS_EAP_ROLE_WIRELESS_EAP |
                           RAS_EAP_ROLE_EXCLUDE_IN_PEAP;
    g_eap_table[2].flags = RAS_EAP_FLAG_8021X_AUTH;

    g_eap_table[3].in_use = 1u;
    g_eap_table[3].type_id = PPP_EAP_MSCHAPv2; /* MSCHAPv2 = 26 */
    g_eap_table[3].roles = RAS_EAP_ROLE_AUTHENTICATOR |
                           RAS_EAP_ROLE_AUTHENTICATEE |
                           RAS_EAP_ROLE_VPN_EAP;
    g_eap_table[3].flags = 0u;

    g_num_protocols = 4u;
}

static void ensure_init(void) {
    if (!g_initialized) {
        g_initialized = 1u;
        register_default_types();
    }
}

static EapSession *get_session(uint32_t handle) {
    uint32_t idx;
    if (handle == 0u || handle > EAP_MAX_SESSIONS) {
        return (EapSession *)0;
    }
    idx = handle - 1u;
    if (!g_sessions[idx].in_use) {
        return (EapSession *)0;
    }
    return &g_sessions[idx];
}

static uint32_t write_packet_internal(
    uint32_t code,
    uint32_t id,
    uint32_t eap_type,
    const uint8_t *payload,
    uint32_t payload_len,
    uint8_t *out,
    uint32_t out_cap
) {
    uint32_t total_len;
    uint32_t has_type;

    if (out == (uint8_t *)0) {
        return 0u;
    }
    if (code < EAPCODE_Request || code > MAXEAPCODE) {
        return 0u;
    }

    has_type = (code == EAPCODE_Request || code == EAPCODE_Response) ? 1u : 0u;
    total_len = PPP_EAP_PACKET_HDR_LEN + has_type;
    if (has_type && payload_len > 0u) {
        if (payload == (const uint8_t *)0) {
            return 0u;
        }
        if (payload_len > (EAP_MAX_PACKET_LEN - total_len)) {
            return 0u;
        }
        total_len += payload_len;
    }

    if (total_len > out_cap || total_len > EAP_MAX_PACKET_LEN) {
        return 0u;
    }

    out[0] = (uint8_t)(code & 0xFFu);
    out[1] = (uint8_t)(id & 0xFFu);
    host_to_wire16(total_len, &out[2]);
    if (has_type) {
        out[4] = (uint8_t)(eap_type & 0xFFu);
        if (payload_len > 0u) {
            copy_bytes(&out[5], payload, payload_len);
        }
    }

    g_stats[EAP_STAT_PACKETS_BUILT]++;
    if (code == EAPCODE_Request && eap_type == EAPTYPE_Identity) {
        g_stats[EAP_STAT_IDENTITY_REQS]++;
    } else if (code == EAPCODE_Response && eap_type == EAPTYPE_Identity) {
        g_stats[EAP_STAT_IDENTITY_RESPS]++;
    } else if (code == EAPCODE_Request && eap_type == EAPTYPE_Notification) {
        g_stats[EAP_STAT_NOTIF_REQS]++;
    } else if (code == EAPCODE_Response && eap_type == EAPTYPE_Notification) {
        g_stats[EAP_STAT_NOTIF_RESPS]++;
    } else if (code == EAPCODE_Response && eap_type == EAPTYPE_Nak) {
        g_stats[EAP_STAT_NAKS_SENT]++;
    } else if (code == EAPCODE_Success) {
        g_stats[EAP_STAT_SUCCESSES]++;
    } else if (code == EAPCODE_Failure) {
        g_stats[EAP_STAT_FAILURES]++;
    }

    return total_len;
}

static uint32_t validate_packet_internal(const uint8_t *buf, uint32_t buf_len) {
    uint32_t code;
    uint32_t wire_len;

    if (buf == (const uint8_t *)0 || buf_len < PPP_EAP_PACKET_HDR_LEN) {
        g_stats[EAP_STAT_PACKETS_INVALID]++;
        return ERROR_PPP_INVALID_PACKET;
    }

    code = (uint32_t)buf[0];
    wire_len = wire_to_host16(&buf[2]);

    if (code < EAPCODE_Request || code > MAXEAPCODE) {
        g_stats[EAP_STAT_PACKETS_INVALID]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    if (wire_len < PPP_EAP_PACKET_HDR_LEN || wire_len > buf_len) {
        g_stats[EAP_STAT_PACKETS_INVALID]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    if ((code == EAPCODE_Request || code == EAPCODE_Response) &&
        wire_len < (PPP_EAP_PACKET_HDR_LEN + 1u)) {
        g_stats[EAP_STAT_PACKETS_INVALID]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    if ((code == EAPCODE_Success || code == EAPCODE_Failure) &&
        wire_len != PPP_EAP_PACKET_HDR_LEN) {
        g_stats[EAP_STAT_PACKETS_INVALID]++;
        return ERROR_PPP_INVALID_PACKET;
    }

    g_stats[EAP_STAT_PACKETS_VALID]++;
    return NO_ERROR;
}

static void fill_result(
    uint32_t *out_result,
    uint32_t action,
    uint32_t err,
    uint32_t id_expected,
    uint32_t eap_type_id,
    uint32_t send_len,
    uint32_t state
) {
    if (out_result != (uint32_t *)0) {
        out_result[0] = action;
        out_result[1] = err;
        out_result[2] = id_expected & 0xFFu;
        out_result[3] = eap_type_id;
        out_result[4] = send_len;
        out_result[5] = state;
    }
}

/* ------------------------------------------------------------------ */
/* Lifecycle and protocol table exports                               */
/* ------------------------------------------------------------------ */

WASM_EXPORT void raseap_reset(void) {
    uint32_t i;
    g_next_id = 0u;
    g_guid = 1u;
    g_num_protocols = 0u;
    for (i = 0u; i < EAP_MAX_PROTOCOLS; i++) {
        zero_bytes((uint8_t *)&g_eap_table[i], (uint32_t)sizeof(EapProtocolEntry));
    }
    for (i = 0u; i < EAP_MAX_SESSIONS; i++) {
        zero_bytes((uint8_t *)&g_sessions[i], (uint32_t)sizeof(EapSession));
    }
    for (i = 0u; i < EAP_STAT_COUNT; i++) {
        g_stats[i] = 0u;
    }
    zero_bytes(g_in_buf, EAP_MAX_PACKET_LEN);
    zero_bytes(g_out_buf, EAP_MAX_PACKET_LEN);
    register_default_types();
    g_initialized = 1u;
}

WASM_EXPORT uint32_t raseap_get_protocol_id(void) {
    return PPP_EAP_PROTOCOL;
}

WASM_EXPORT uint32_t raseap_get_max_code(void) {
    return MAXEAPCODE;
}

WASM_EXPORT uint32_t raseap_get_hdr_len(void) {
    return PPP_EAP_PACKET_HDR_LEN;
}

WASM_EXPORT uint8_t *raseap_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT uint8_t *raseap_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t raseap_get_buf_cap(void) {
    return EAP_MAX_PACKET_LEN;
}

WASM_EXPORT uint32_t raseap_register_type(
    uint32_t eap_type_id,
    uint32_t roles,
    uint32_t flags
) {
    uint32_t idx;
    ensure_init();
    if (eap_type_id == 0u || eap_type_id > 255u) {
        return ERROR_INVALID_PARAMETER;
    }
    idx = get_type_index_internal(eap_type_id);
    if (idx != INVALID_INDEX) {
        g_eap_table[idx].roles = roles;
        g_eap_table[idx].flags = flags;
        return NO_ERROR;
    }
    if (g_num_protocols >= EAP_MAX_PROTOCOLS) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    idx = g_num_protocols++;
    g_eap_table[idx].in_use = 1u;
    g_eap_table[idx].type_id = eap_type_id;
    g_eap_table[idx].roles = roles;
    g_eap_table[idx].flags = flags;
    return NO_ERROR;
}

WASM_EXPORT uint32_t raseap_get_num_types(void) {
    ensure_init();
    return g_num_protocols;
}

/* Mirrors GetEapTypeIndex in net/rras/ras/ppp/raseap/raseap.c */
WASM_EXPORT uint32_t raseap_get_type_index(uint32_t eap_type_id) {
    ensure_init();
    return get_type_index_internal(eap_type_id);
}

WASM_EXPORT uint32_t raseap_get_type_id_at(uint32_t index) {
    ensure_init();
    if (index >= g_num_protocols || !g_eap_table[index].in_use) {
        return 0u;
    }
    return g_eap_table[index].type_id;
}

WASM_EXPORT uint32_t raseap_is_type_registered(uint32_t eap_type_id) {
    ensure_init();
    return (get_type_index_internal(eap_type_id) != INVALID_INDEX) ? 1u : 0u;
}

WASM_EXPORT uint32_t raseap_type_supports_role(
    uint32_t eap_type_id,
    uint32_t role_mask
) {
    uint32_t idx;
    ensure_init();
    idx = get_type_index_internal(eap_type_id);
    if (idx == INVALID_INDEX) {
        return 0u;
    }
    return ((g_eap_table[idx].roles & role_mask) == role_mask) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* Classifiers and wire helpers                                       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t raseap_classify_code(uint32_t code) {
    switch (code) {
    case EAPCODE_Request:  return EAP_CODE_CLASS_REQUEST;
    case EAPCODE_Response: return EAP_CODE_CLASS_RESPONSE;
    case EAPCODE_Success:  return EAP_CODE_CLASS_SUCCESS;
    case EAPCODE_Failure:  return EAP_CODE_CLASS_FAILURE;
    default:               return EAP_CODE_CLASS_UNKNOWN;
    }
}

WASM_EXPORT uint32_t raseap_classify_type(uint32_t eap_type) {
    switch (eap_type) {
    case EAPTYPE_Identity:          return EAP_TYPE_CLASS_IDENTITY;
    case EAPTYPE_Notification:      return EAP_TYPE_CLASS_NOTIFICATION;
    case EAPTYPE_Nak:               return EAP_TYPE_CLASS_NAK;
    case EAPTYPE_MD5Challenge:      return EAP_TYPE_CLASS_MD5_CHALLENGE;
    case EAPTYPE_SKey:              return EAP_TYPE_CLASS_SKEY;
    case EAPTYPE_GenericTokenCard:  return EAP_TYPE_CLASS_GTC;
    case PPP_EAP_TLS:               return EAP_TYPE_CLASS_TLS;
    case PPP_EAP_PEAP:              return EAP_TYPE_CLASS_PEAP;
    case PPP_EAP_MSCHAPv2:          return EAP_TYPE_CLASS_MSCHAPV2;
    default:                        return EAP_TYPE_CLASS_UNKNOWN;
    }
}

/* raseap.c: Response Data[0] > EAPTYPE_Nak indicates an auth method */
WASM_EXPORT uint32_t raseap_is_auth_type(uint32_t eap_type) {
    return (eap_type > EAPTYPE_Nak && eap_type <= 255u) ? 1u : 0u;
}

/* Mirrors action mapping in EapDllWork (raseap.c) */
WASM_EXPORT uint32_t raseap_map_eap_action(uint32_t eap_action) {
    switch (eap_action) {
    case EAPACTION_NoAction:    return APA_NoAction;
    case EAPACTION_Send:        return APA_Send;
    case EAPACTION_Done:        return APA_Done;
    case EAPACTION_SendAndDone: return APA_SendAndDone;
    default:                    return APA_NoAction;
    }
}

/*
 * Deterministic single-byte obfuscation helper matching the chSeed
 * password-hiding convention in raseap.h / raseap.c (EncodePw/DecodePw).
 */
WASM_EXPORT uint32_t raseap_encode_pw_byte(uint32_t seed, uint32_t ch) {
    uint32_t s = seed & 0xFFu;
    uint32_t b = ch & 0xFFu;
    return ((b ^ s) + s) & 0xFFu;
}

WASM_EXPORT uint32_t raseap_decode_pw_byte(uint32_t seed, uint32_t ch) {
    uint32_t s = seed & 0xFFu;
    uint32_t b = ch & 0xFFu;
    return (((b - s) & 0xFFu) ^ s) & 0xFFu;
}

/* ------------------------------------------------------------------ */
/* Packet validation, build, and parse                                */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t raseap_validate_header(
    const uint8_t *buf,
    uint32_t buf_len
) {
    uint32_t code;
    uint32_t wire_len;

    ensure_init();
    if (buf == (const uint8_t *)0 || buf_len < PPP_EAP_PACKET_HDR_LEN) {
        g_stats[EAP_STAT_PACKETS_INVALID]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    code = (uint32_t)buf[0];
    wire_len = wire_to_host16(&buf[2]);
    if (code < EAPCODE_Request || code > MAXEAPCODE) {
        g_stats[EAP_STAT_PACKETS_INVALID]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    if (wire_len < PPP_EAP_PACKET_HDR_LEN || wire_len > buf_len) {
        g_stats[EAP_STAT_PACKETS_INVALID]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    return NO_ERROR;
}

WASM_EXPORT uint32_t raseap_validate_packet(
    const uint8_t *buf,
    uint32_t buf_len
) {
    ensure_init();
    return validate_packet_internal(buf, buf_len);
}

WASM_EXPORT uint32_t raseap_build_packet(
    uint32_t code,
    uint32_t id,
    uint32_t eap_type,
    const uint8_t *payload,
    uint32_t payload_len,
    uint8_t *out,
    uint32_t out_cap
) {
    ensure_init();
    return write_packet_internal(code, id, eap_type, payload, payload_len, out, out_cap);
}

WASM_EXPORT uint32_t raseap_build_identity_request(
    uint32_t id,
    uint8_t *out,
    uint32_t out_cap
) {
    ensure_init();
    return write_packet_internal(
        EAPCODE_Request, id, EAPTYPE_Identity,
        (const uint8_t *)0, 0u, out, out_cap
    );
}

WASM_EXPORT uint32_t raseap_build_identity_response(
    uint32_t id,
    const uint8_t *identity,
    uint32_t identity_len,
    uint8_t *out,
    uint32_t out_cap
) {
    ensure_init();
    if (identity_len > EAP_MAX_IDENTITY_LEN) {
        identity_len = EAP_MAX_IDENTITY_LEN;
    }
    return write_packet_internal(
        EAPCODE_Response, id, EAPTYPE_Identity,
        identity, identity_len, out, out_cap
    );
}

WASM_EXPORT uint32_t raseap_build_notification_request(
    uint32_t id,
    const uint8_t *msg,
    uint32_t msg_len,
    uint8_t *out,
    uint32_t out_cap
) {
    ensure_init();
    return write_packet_internal(
        EAPCODE_Request, id, EAPTYPE_Notification,
        msg, msg_len, out, out_cap
    );
}

WASM_EXPORT uint32_t raseap_build_notification_response(
    uint32_t id,
    uint8_t *out,
    uint32_t out_cap
) {
    ensure_init();
    return write_packet_internal(
        EAPCODE_Response, id, EAPTYPE_Notification,
        (const uint8_t *)0, 0u, out, out_cap
    );
}

WASM_EXPORT uint32_t raseap_build_nak(
    uint32_t id,
    uint32_t desired_type,
    uint8_t *out,
    uint32_t out_cap
) {
    uint8_t desired[1];
    ensure_init();
    desired[0] = (uint8_t)(desired_type & 0xFFu);
    return write_packet_internal(
        EAPCODE_Response, id, EAPTYPE_Nak,
        desired, 1u, out, out_cap
    );
}

WASM_EXPORT uint32_t raseap_build_success(
    uint32_t id,
    uint8_t *out,
    uint32_t out_cap
) {
    ensure_init();
    return write_packet_internal(
        EAPCODE_Success, id, 0u,
        (const uint8_t *)0, 0u, out, out_cap
    );
}

WASM_EXPORT uint32_t raseap_build_failure(
    uint32_t id,
    uint8_t *out,
    uint32_t out_cap
) {
    ensure_init();
    return write_packet_internal(
        EAPCODE_Failure, id, 0u,
        (const uint8_t *)0, 0u, out, out_cap
    );
}

/*
 * Parse packet into out_fields[0..5]:
 *   [0] code
 *   [1] id
 *   [2] wire_len
 *   [3] eap_type (0 for Success/Failure)
 *   [4] payload_offset (5 for Request/Response, 4 for Success/Failure)
 *   [5] payload_len
 */
WASM_EXPORT uint32_t raseap_parse_packet(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t *out_fields
) {
    uint32_t err;
    uint32_t code;
    uint32_t wire_len;

    ensure_init();
    err = validate_packet_internal(buf, buf_len);
    if (err != NO_ERROR) {
        return err;
    }

    code = (uint32_t)buf[0];
    wire_len = wire_to_host16(&buf[2]);

    if (out_fields != (uint32_t *)0) {
        out_fields[0] = code;
        out_fields[1] = (uint32_t)buf[1];
        out_fields[2] = wire_len;
        if (code == EAPCODE_Request || code == EAPCODE_Response) {
            out_fields[3] = (uint32_t)buf[4];
            out_fields[4] = PPP_EAP_PACKET_HDR_LEN + 1u;
            out_fields[5] = wire_len - (PPP_EAP_PACKET_HDR_LEN + 1u);
        } else {
            out_fields[3] = 0u;
            out_fields[4] = PPP_EAP_PACKET_HDR_LEN;
            out_fields[5] = 0u;
        }
    }

    g_stats[EAP_STAT_PACKETS_PARSED]++;
    return NO_ERROR;
}

/* ------------------------------------------------------------------ */
/* EAP session state machine (EapBegin/EapEnd/EapMakeMessage)         */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t raseap_session_begin(
    uint32_t is_authenticator,
    uint32_t eap_type_to_use,
    uint32_t flags,
    const uint8_t *identity,
    uint32_t identity_len,
    uint32_t max_retries,
    uint32_t timeout_ms
) {
    uint32_t i;
    EapSession *s = (EapSession *)0;

    ensure_init();

    /* EapBegin checks requested EAP type if not INVALID_INDEX (-1) */
    if (eap_type_to_use != INVALID_INDEX) {
        if (get_type_index_internal(eap_type_to_use) == INVALID_INDEX) {
            return 0u;
        }
    }

    for (i = 0u; i < EAP_MAX_SESSIONS; i++) {
        if (!g_sessions[i].in_use) {
            s = &g_sessions[i];
            break;
        }
    }
    if (s == (EapSession *)0) {
        return 0u;
    }

    zero_bytes((uint8_t *)s, (uint32_t)sizeof(EapSession));
    s->in_use = 1u;
    s->eap_state = EAPSTATE_Initial;
    s->f_authenticator = is_authenticator ? 1u : 0u;
    s->dw_eap_index = INVALID_INDEX;
    s->dw_eap_type_to_be_used = eap_type_to_use;
    s->dw_flags = flags;
    s->max_retries = (max_retries == 0u) ? EAP_DEFAULT_MAX_RETRIES : max_retries;
    s->timeout_ms = (timeout_ms == 0u) ? EAP_DEFAULT_TIMEOUT_MS : timeout_ms;
    s->last_action = APA_NoAction;
    s->last_error = NO_ERROR;
    s->ui_invocation_id = g_guid++;

    if (!s->f_authenticator && identity != (const uint8_t *)0 && identity_len > 0u) {
        if (identity_len > EAP_MAX_IDENTITY_LEN) {
            identity_len = EAP_MAX_IDENTITY_LEN;
        }
        copy_bytes(s->sz_identity, identity, identity_len);
        s->sz_identity[identity_len] = 0u;
        s->cb_identity = identity_len;
    }

    g_stats[EAP_STAT_SESSIONS_BEGIN]++;
    return i + 1u;
}

WASM_EXPORT uint32_t raseap_session_end(uint32_t handle) {
    EapSession *s = get_session(handle);
    if (s == (EapSession *)0) {
        return ERROR_INVALID_PARAMETER;
    }
    /* Nuke any session state/credentials in memory (EapEnd in raseap.c) */
    zero_bytes((uint8_t *)s, (uint32_t)sizeof(EapSession));
    g_stats[EAP_STAT_SESSIONS_END]++;
    return NO_ERROR;
}

WASM_EXPORT uint32_t raseap_session_get_state(uint32_t handle) {
    EapSession *s = get_session(handle);
    return (s != (EapSession *)0) ? s->eap_state : 0u;
}

WASM_EXPORT uint32_t raseap_session_get_expected_id(uint32_t handle) {
    EapSession *s = get_session(handle);
    return (s != (EapSession *)0) ? (s->dw_id_expected & 0xFFu) : 0u;
}

WASM_EXPORT uint32_t raseap_session_get_eap_type(uint32_t handle) {
    EapSession *s = get_session(handle);
    return (s != (EapSession *)0) ? s->dw_eap_type_to_be_used : INVALID_INDEX;
}

WASM_EXPORT uint32_t raseap_session_get_last_action(uint32_t handle) {
    EapSession *s = get_session(handle);
    return (s != (EapSession *)0) ? s->last_action : APA_NoAction;
}

WASM_EXPORT uint32_t raseap_session_get_last_error(uint32_t handle) {
    EapSession *s = get_session(handle);
    return (s != (EapSession *)0) ? s->last_error : ERROR_INVALID_PARAMETER;
}

WASM_EXPORT uint32_t raseap_session_get_retry_count(uint32_t handle) {
    EapSession *s = get_session(handle);
    return (s != (EapSession *)0) ? s->retry_count : 0u;
}

WASM_EXPORT uint32_t raseap_session_is_interactive_timeout(uint32_t handle) {
    EapSession *s = get_session(handle);
    return (s != (EapSession *)0) ? s->f_interactive_timeout : 0u;
}

WASM_EXPORT uint32_t raseap_session_get_identity(
    uint32_t handle,
    uint8_t *out,
    uint32_t out_cap
) {
    EapSession *s = get_session(handle);
    uint32_t n;
    if (s == (EapSession *)0 || out == (uint8_t *)0) {
        return 0u;
    }
    n = s->cb_identity;
    if (n > out_cap) {
        n = out_cap;
    }
    copy_bytes(out, s->sz_identity, n);
    return n;
}

WASM_EXPORT uint32_t raseap_session_set_state_attr(
    uint32_t handle,
    const uint8_t *data,
    uint32_t len
) {
    EapSession *s = get_session(handle);
    if (s == (EapSession *)0) {
        return ERROR_INVALID_PARAMETER;
    }
    if (len > EAP_MAX_STATE_ATTR_LEN) {
        return ERROR_BUFFER_TOO_SMALL;
    }
    if (len > 0u && data == (const uint8_t *)0) {
        return ERROR_INVALID_PARAMETER;
    }
    if (len > 0u) {
        copy_bytes(s->state_attr, data, len);
    }
    s->cb_state_attr = len;
    return NO_ERROR;
}

WASM_EXPORT uint32_t raseap_session_get_state_attr(
    uint32_t handle,
    uint8_t *out,
    uint32_t out_cap
) {
    EapSession *s = get_session(handle);
    uint32_t n;
    if (s == (EapSession *)0 || out == (uint8_t *)0) {
        return 0u;
    }
    n = s->cb_state_attr;
    if (n > out_cap) {
        n = out_cap;
    }
    if (n > 0u) {
        copy_bytes(out, s->state_attr, n);
    }
    return n;
}

static uint32_t make_authenticatee_message(
    EapSession *s,
    const uint8_t *recv_buf,
    uint32_t recv_len,
    uint8_t *send_buf,
    uint32_t send_cap,
    uint32_t *out_result
) {
    uint32_t code;
    uint32_t id;
    uint32_t req_type;
    uint32_t eap_idx;
    uint32_t desired_type;
    uint32_t send_len;

    if (s->eap_state == EAPSTATE_Initial) {
        if (recv_buf == (const uint8_t *)0 || recv_len == 0u) {
            s->last_action = APA_NoAction;
            s->last_error = NO_ERROR;
            fill_result(out_result, APA_NoAction, NO_ERROR, 0u,
                        s->dw_eap_type_to_be_used, 0u, s->eap_state);
            return NO_ERROR;
        }
        if (validate_packet_internal(recv_buf, recv_len) != NO_ERROR) {
            g_stats[EAP_STAT_PACKETS_DROPPED]++;
            s->last_action = APA_NoAction;
            s->last_error = ERROR_PPP_INVALID_PACKET;
            fill_result(out_result, APA_NoAction, ERROR_PPP_INVALID_PACKET, 0u,
                        s->dw_eap_type_to_be_used, 0u, s->eap_state);
            return NO_ERROR;
        }
        code = (uint32_t)recv_buf[0];
        if (code != EAPCODE_Request) {
            g_stats[EAP_STAT_PACKETS_DROPPED]++;
            s->last_action = APA_NoAction;
            s->last_error = NO_ERROR;
            fill_result(out_result, APA_NoAction, NO_ERROR, 0u,
                        s->dw_eap_type_to_be_used, 0u, s->eap_state);
            return NO_ERROR;
        }

        id = (uint32_t)recv_buf[1];
        req_type = (uint32_t)recv_buf[4];
        eap_idx = get_type_index_internal(req_type);

        if (eap_idx == INVALID_INDEX ||
            (s->dw_eap_type_to_be_used != INVALID_INDEX &&
             eap_idx != get_type_index_internal(s->dw_eap_type_to_be_used))) {
            uint8_t desired[1];
            desired_type = (s->dw_eap_type_to_be_used != INVALID_INDEX)
                ? s->dw_eap_type_to_be_used
                : g_eap_table[0].type_id;
            desired[0] = (uint8_t)(desired_type & 0xFFu);
            send_len = write_packet_internal(
                EAPCODE_Response, id, EAPTYPE_Nak,
                desired, 1u, send_buf, send_cap
            );
            s->last_action = APA_Send;
            s->last_error = NO_ERROR;
            fill_result(out_result, APA_Send, NO_ERROR, id,
                        EAPTYPE_Nak, send_len, s->eap_state);
            return NO_ERROR;
        }

        s->dw_eap_index = eap_idx;
        s->dw_eap_type_to_be_used = req_type;
        s->eap_state = EAPSTATE_Working;
        /* Fall through to EAPSTATE_Working matching raseap.c */
    }

    if (s->eap_state == EAPSTATE_Working) {
        if (recv_buf == (const uint8_t *)0 || recv_len == 0u) {
            s->last_action = APA_NoAction;
            s->last_error = NO_ERROR;
            fill_result(out_result, APA_NoAction, NO_ERROR, 0u,
                        s->dw_eap_type_to_be_used, 0u, s->eap_state);
            return NO_ERROR;
        }
        if (validate_packet_internal(recv_buf, recv_len) != NO_ERROR) {
            g_stats[EAP_STAT_PACKETS_DROPPED]++;
            s->last_action = APA_NoAction;
            s->last_error = ERROR_PPP_INVALID_PACKET;
            fill_result(out_result, APA_NoAction, ERROR_PPP_INVALID_PACKET, 0u,
                        s->dw_eap_type_to_be_used, 0u, s->eap_state);
            return NO_ERROR;
        }
        code = (uint32_t)recv_buf[0];
        id = (uint32_t)recv_buf[1];

        if (code != EAPCODE_Request &&
            code != EAPCODE_Success &&
            code != EAPCODE_Failure) {
            g_stats[EAP_STAT_PACKETS_DROPPED]++;
            s->last_action = APA_NoAction;
            s->last_error = NO_ERROR;
            fill_result(out_result, APA_NoAction, NO_ERROR, 0u,
                        s->dw_eap_type_to_be_used, 0u, s->eap_state);
            return NO_ERROR;
        }

        if (code == EAPCODE_Success) {
            s->last_action = APA_Done;
            s->last_error = NO_ERROR;
            fill_result(out_result, APA_Done, NO_ERROR, id,
                        s->dw_eap_type_to_be_used, 0u, s->eap_state);
            return NO_ERROR;
        }

        if (code == EAPCODE_Failure) {
            s->last_action = APA_Done;
            s->last_error = ERROR_AUTHENTICATION_FAILURE;
            fill_result(out_result, APA_Done, ERROR_AUTHENTICATION_FAILURE, id,
                        s->dw_eap_type_to_be_used, 0u, s->eap_state);
            return NO_ERROR;
        }

        req_type = (uint32_t)recv_buf[4];
        if (s->dw_eap_index == INVALID_INDEX ||
            req_type != g_eap_table[s->dw_eap_index].type_id) {
            g_stats[EAP_STAT_PACKETS_DROPPED]++;
            s->last_action = APA_NoAction;
            s->last_error = NO_ERROR;
            fill_result(out_result, APA_NoAction, NO_ERROR, 0u,
                        s->dw_eap_type_to_be_used, 0u, s->eap_state);
            return NO_ERROR;
        }

        /* Forward negotiated method packet as Response awaiting EAP DLL work */
        send_len = write_packet_internal(
            EAPCODE_Response, id, req_type,
            &recv_buf[5], wire_to_host16(&recv_buf[2]) - 5u,
            send_buf, send_cap
        );
        s->dw_id_expected = id;
        s->last_action = APA_Send;
        s->last_error = NO_ERROR;
        fill_result(out_result, APA_Send, NO_ERROR, id,
                    req_type, send_len, s->eap_state);
        return NO_ERROR;
    }

    s->last_action = APA_NoAction;
    s->last_error = ERROR_INVALID_PARAMETER;
    fill_result(out_result, APA_NoAction, ERROR_INVALID_PARAMETER, 0u,
                s->dw_eap_type_to_be_used, 0u, s->eap_state);
    return ERROR_INVALID_PARAMETER;
}

static uint32_t make_authenticator_message(
    EapSession *s,
    const uint8_t *recv_buf,
    uint32_t recv_len,
    uint8_t *send_buf,
    uint32_t send_cap,
    uint32_t *out_result
) {
    uint32_t send_len;
    uint32_t wire_len;
    uint32_t id_len;
    uint32_t action;

    switch (s->eap_state) {
    case EAPSTATE_IdentityRequestSent:
        if (recv_buf != (const uint8_t *)0 && recv_len > 0u) {
            if (validate_packet_internal(recv_buf, recv_len) == NO_ERROR &&
                recv_buf[0] == EAPCODE_Response &&
                recv_buf[4] == EAPTYPE_Identity) {
                wire_len = wire_to_host16(&recv_buf[2]);
                id_len = wire_len - (PPP_EAP_PACKET_HDR_LEN + 1u);
                if (id_len > EAP_MAX_IDENTITY_LEN) {
                    id_len = EAP_MAX_IDENTITY_LEN;
                }
                if (id_len > 0u) {
                    copy_bytes(s->sz_identity, &recv_buf[5], id_len);
                }
                s->sz_identity[id_len] = 0u;
                s->cb_identity = id_len;
                s->retry_count = 0u;
                s->eap_state = EAPSTATE_EapPacketSentToAuthServer;
                s->last_action = APA_Authenticate;
                s->last_error = NO_ERROR;
                fill_result(out_result, APA_Authenticate, NO_ERROR,
                            s->dw_id_expected, s->dw_eap_type_to_be_used,
                            0u, s->eap_state);
                return NO_ERROR;
            }
            g_stats[EAP_STAT_PACKETS_DROPPED]++;
            s->last_action = APA_NoAction;
            s->last_error = NO_ERROR;
            fill_result(out_result, APA_NoAction, NO_ERROR,
                        s->dw_id_expected, s->dw_eap_type_to_be_used,
                        0u, s->eap_state);
            return NO_ERROR;
        }
        /* Fall through to resend Identity Request on timeout */
        /* fall through */

    case EAPSTATE_Initial:
        s->dw_id_expected = (g_next_id++) & 0xFFu;
        send_len = write_packet_internal(
            EAPCODE_Request, s->dw_id_expected, EAPTYPE_Identity,
            (const uint8_t *)0, 0u, send_buf, send_cap
        );
        if (send_len > 0u) {
            copy_bytes(s->send_buf, send_buf, send_len);
            s->cb_send_buf = send_len;
        }
        s->f_interactive_timeout = 0u;
        s->eap_state = EAPSTATE_IdentityRequestSent;
        s->last_action = APA_SendWithTimeout;
        s->last_error = NO_ERROR;
        fill_result(out_result, APA_SendWithTimeout, NO_ERROR,
                    s->dw_id_expected, s->dw_eap_type_to_be_used,
                    send_len, s->eap_state);
        return NO_ERROR;

    case EAPSTATE_EapPacketSentToAuthServer:
        /* Waiting on back-end auth completion via raseap_session_auth_complete */
        s->last_action = APA_NoAction;
        s->last_error = NO_ERROR;
        fill_result(out_result, APA_NoAction, NO_ERROR,
                    s->dw_id_expected, s->dw_eap_type_to_be_used,
                    0u, s->eap_state);
        return NO_ERROR;

    case EAPSTATE_NotificationSentToClient:
        if (recv_buf != (const uint8_t *)0 && recv_len > 0u) {
            if (validate_packet_internal(recv_buf, recv_len) != NO_ERROR ||
                recv_buf[1] != (uint8_t)(s->dw_id_expected & 0xFFu)) {
                g_stats[EAP_STAT_PACKETS_DROPPED]++;
                s->last_action = APA_NoAction;
                s->last_error = NO_ERROR;
                fill_result(out_result, APA_NoAction, NO_ERROR,
                            s->dw_id_expected, s->dw_eap_type_to_be_used,
                            0u, s->eap_state);
                return NO_ERROR;
            }
            if (s->cb_saved_auth_pkt > 0u) {
                if (s->cb_saved_auth_pkt > send_cap) {
                    s->last_error = ERROR_BUFFER_TOO_SMALL;
                    s->last_action = APA_Done;
                    fill_result(out_result, APA_Done, ERROR_BUFFER_TOO_SMALL,
                                s->dw_id_expected, s->dw_eap_type_to_be_used,
                                0u, s->eap_state);
                    return ERROR_BUFFER_TOO_SMALL;
                }
                copy_bytes(send_buf, s->saved_auth_pkt, s->cb_saved_auth_pkt);
                copy_bytes(s->send_buf, s->saved_auth_pkt, s->cb_saved_auth_pkt);
                s->cb_send_buf = s->cb_saved_auth_pkt;

                if (s->saved_auth_result != NO_ERROR) {
                    s->last_error = s->saved_auth_result;
                    s->last_action = APA_SendAndDone;
                    fill_result(out_result, APA_SendAndDone, s->saved_auth_result,
                                send_buf[1], s->dw_eap_type_to_be_used,
                                s->cb_saved_auth_pkt, s->eap_state);
                    return NO_ERROR;
                }
                if (send_buf[0] == EAPCODE_Success) {
                    s->last_error = NO_ERROR;
                    s->last_action = APA_SendAndDone;
                    fill_result(out_result, APA_SendAndDone, NO_ERROR,
                                send_buf[1], s->dw_eap_type_to_be_used,
                                s->cb_saved_auth_pkt, s->eap_state);
                    return NO_ERROR;
                }
            }
            s->last_error = ERROR_AUTHENTICATION_FAILURE;
            s->last_action = APA_Done;
            fill_result(out_result, APA_Done, ERROR_AUTHENTICATION_FAILURE,
                        s->dw_id_expected, s->dw_eap_type_to_be_used,
                        0u, s->eap_state);
            return NO_ERROR;
        }
        /* Fall through to resend notification packet */
        /* fall through */

    case EAPSTATE_EapPacketSentToClient:
        if (recv_buf != (const uint8_t *)0 && recv_len > 0u) {
            if (validate_packet_internal(recv_buf, recv_len) != NO_ERROR ||
                recv_buf[1] != (uint8_t)(s->dw_id_expected & 0xFFu)) {
                g_stats[EAP_STAT_PACKETS_DROPPED]++;
                s->last_action = APA_NoAction;
                s->last_error = NO_ERROR;
                fill_result(out_result, APA_NoAction, NO_ERROR,
                            s->dw_id_expected, s->dw_eap_type_to_be_used,
                            0u, s->eap_state);
                return NO_ERROR;
            }
            if (recv_buf[0] == EAPCODE_Response && recv_buf[4] > EAPTYPE_Nak) {
                s->dw_eap_type_to_be_used = (uint32_t)recv_buf[4];
            }
            s->retry_count = 0u;
            s->eap_state = EAPSTATE_EapPacketSentToAuthServer;
            s->last_action = APA_Authenticate;
            s->last_error = NO_ERROR;
            fill_result(out_result, APA_Authenticate, NO_ERROR,
                        s->dw_id_expected, s->dw_eap_type_to_be_used,
                        0u, s->eap_state);
            return NO_ERROR;
        }
        if (s->cb_send_buf > 0u && s->cb_send_buf <= send_cap) {
            copy_bytes(send_buf, s->send_buf, s->cb_send_buf);
            action = s->f_interactive_timeout
                ? APA_SendWithTimeout2
                : APA_SendWithTimeout;
            s->last_action = action;
            s->last_error = NO_ERROR;
            fill_result(out_result, action, NO_ERROR,
                        s->dw_id_expected, s->dw_eap_type_to_be_used,
                        s->cb_send_buf, s->eap_state);
            return NO_ERROR;
        }
        s->last_action = APA_NoAction;
        s->last_error = NO_ERROR;
        fill_result(out_result, APA_NoAction, NO_ERROR,
                    s->dw_id_expected, s->dw_eap_type_to_be_used,
                    0u, s->eap_state);
        return NO_ERROR;

    default:
        s->last_action = APA_NoAction;
        s->last_error = ERROR_INVALID_PARAMETER;
        fill_result(out_result, APA_NoAction, ERROR_INVALID_PARAMETER,
                    0u, s->dw_eap_type_to_be_used, 0u, s->eap_state);
        return ERROR_INVALID_PARAMETER;
    }
}

WASM_EXPORT uint32_t raseap_session_make_message(
    uint32_t handle,
    const uint8_t *recv_buf,
    uint32_t recv_len,
    uint8_t *send_buf,
    uint32_t send_cap,
    uint32_t *out_result
) {
    EapSession *s = get_session(handle);
    uint32_t send_len;

    if (s == (EapSession *)0) {
        fill_result(out_result, APA_NoAction, ERROR_INVALID_PARAMETER, 0u, 0u, 0u, 0u);
        return ERROR_INVALID_PARAMETER;
    }

    /* EapMakeMessage in raseap.c always replies to Notification/Identity Request */
    if (recv_buf != (const uint8_t *)0 &&
        recv_len >= (PPP_EAP_PACKET_HDR_LEN + 1u) &&
        recv_buf[0] == EAPCODE_Request) {
        if (recv_buf[4] == EAPTYPE_Notification) {
            if (validate_packet_internal(recv_buf, recv_len) != NO_ERROR) {
                g_stats[EAP_STAT_PACKETS_DROPPED]++;
                fill_result(out_result, APA_NoAction, ERROR_PPP_INVALID_PACKET,
                            0u, EAPTYPE_Notification, 0u, s->eap_state);
                return NO_ERROR;
            }
            send_len = write_packet_internal(
                EAPCODE_Response, recv_buf[1], EAPTYPE_Notification,
                (const uint8_t *)0, 0u, send_buf, send_cap
            );
            s->last_action = APA_Send;
            s->last_error = NO_ERROR;
            fill_result(out_result, APA_Send, NO_ERROR, recv_buf[1],
                        EAPTYPE_Notification, send_len, s->eap_state);
            return NO_ERROR;
        }
        if (recv_buf[4] == EAPTYPE_Identity) {
            if (validate_packet_internal(recv_buf, recv_len) != NO_ERROR) {
                g_stats[EAP_STAT_PACKETS_DROPPED]++;
                fill_result(out_result, APA_NoAction, ERROR_PPP_INVALID_PACKET,
                            0u, EAPTYPE_Identity, 0u, s->eap_state);
                return NO_ERROR;
            }
            if (!s->f_authenticator) {
                send_len = write_packet_internal(
                    EAPCODE_Response, recv_buf[1], EAPTYPE_Identity,
                    s->sz_identity, s->cb_identity, send_buf, send_cap
                );
            } else {
                send_len = write_packet_internal(
                    EAPCODE_Response, recv_buf[1], EAPTYPE_Identity,
                    (const uint8_t *)0, 0u, send_buf, send_cap
                );
            }
            s->last_action = APA_Send;
            s->last_error = NO_ERROR;
            fill_result(out_result, APA_Send, NO_ERROR, recv_buf[1],
                        EAPTYPE_Identity, send_len, s->eap_state);
            return NO_ERROR;
        }
    }

    return s->f_authenticator
        ? make_authenticator_message(s, recv_buf, recv_len, send_buf, send_cap, out_result)
        : make_authenticatee_message(s, recv_buf, recv_len, send_buf, send_cap, out_result);
}

/*
 * Timeout/retry handler matching EAPACTION_SendWithTimeout vs
 * EAPACTION_SendWithTimeoutInteractive (raseapif.h:396-398).
 */
WASM_EXPORT uint32_t raseap_session_timeout(
    uint32_t handle,
    uint8_t *send_buf,
    uint32_t send_cap,
    uint32_t *out_result
) {
    EapSession *s = get_session(handle);
    uint32_t action;

    if (s == (EapSession *)0) {
        fill_result(out_result, APA_NoAction, ERROR_INVALID_PARAMETER, 0u, 0u, 0u, 0u);
        return ERROR_INVALID_PARAMETER;
    }

    g_stats[EAP_STAT_TIMEOUTS]++;

    if (s->eap_state != EAPSTATE_IdentityRequestSent &&
        s->eap_state != EAPSTATE_EapPacketSentToClient &&
        s->eap_state != EAPSTATE_NotificationSentToClient) {
        s->last_action = APA_NoAction;
        s->last_error = NO_ERROR;
        fill_result(out_result, APA_NoAction, NO_ERROR,
                    s->dw_id_expected, s->dw_eap_type_to_be_used,
                    0u, s->eap_state);
        return NO_ERROR;
    }

    if (!s->f_interactive_timeout) {
        s->retry_count++;
        if (s->retry_count > s->max_retries) {
            g_stats[EAP_STAT_AUTH_FAILURES]++;
            s->last_action = APA_Done;
            s->last_error = ERROR_AUTHENTICATION_FAILURE;
            fill_result(out_result, APA_Done, ERROR_AUTHENTICATION_FAILURE,
                        s->dw_id_expected, s->dw_eap_type_to_be_used,
                        0u, s->eap_state);
            return NO_ERROR;
        }
    }

    g_stats[EAP_STAT_RETRIES]++;
    if (s->cb_send_buf > 0u && s->cb_send_buf <= send_cap) {
        copy_bytes(send_buf, s->send_buf, s->cb_send_buf);
    }
    action = s->f_interactive_timeout ? APA_SendWithTimeout2 : APA_SendWithTimeout;
    s->last_action = action;
    s->last_error = NO_ERROR;
    fill_result(out_result, action, NO_ERROR,
                s->dw_id_expected, s->dw_eap_type_to_be_used,
                (s->cb_send_buf <= send_cap) ? s->cb_send_buf : 0u,
                s->eap_state);
    return NO_ERROR;
}

/*
 * Back-end auth server completion handler mirroring
 * EAPSTATE_EapPacketSentToAuthServer in MakeAuthenticatorMessage (raseap.c).
 */
WASM_EXPORT uint32_t raseap_session_auth_complete(
    uint32_t handle,
    uint32_t auth_result_code,
    uint32_t session_timeout_sec,
    const uint8_t *eap_msg,
    uint32_t eap_msg_len,
    const uint8_t *reply_msg,
    uint32_t reply_msg_len,
    uint8_t *send_buf,
    uint32_t send_cap,
    uint32_t *out_result
) {
    EapSession *s = get_session(handle);
    uint32_t b_code;
    uint32_t notif_id;
    uint32_t notif_len;

    if (s == (EapSession *)0) {
        fill_result(out_result, APA_NoAction, ERROR_INVALID_PARAMETER, 0u, 0u, 0u, 0u);
        return ERROR_INVALID_PARAMETER;
    }
    if (!s->f_authenticator || s->eap_state != EAPSTATE_EapPacketSentToAuthServer) {
        fill_result(out_result, APA_NoAction, ERROR_INVALID_PARAMETER,
                    s->dw_id_expected, s->dw_eap_type_to_be_used,
                    0u, s->eap_state);
        return ERROR_INVALID_PARAMETER;
    }

    g_stats[EAP_STAT_AUTH_COMPLETIONS]++;
    s->session_timeout_sec = session_timeout_sec;

    /* No EAP-Message attribute returned: fail auth (raseap.c:1239-1248) */
    if (eap_msg == (const uint8_t *)0 || eap_msg_len < PPP_EAP_PACKET_HDR_LEN) {
        uint32_t final_err = (auth_result_code == NO_ERROR)
            ? ERROR_AUTHENTICATION_FAILURE
            : auth_result_code;
        g_stats[EAP_STAT_AUTH_FAILURES]++;
        s->last_action = APA_Done;
        s->last_error = final_err;
        fill_result(out_result, APA_Done, final_err,
                    s->dw_id_expected, s->dw_eap_type_to_be_used,
                    0u, s->eap_state);
        return NO_ERROR;
    }

    if (eap_msg_len > EAP_MAX_PACKET_LEN || eap_msg_len > send_cap) {
        s->last_action = APA_Done;
        s->last_error = ERROR_BUFFER_TOO_SMALL;
        fill_result(out_result, APA_Done, ERROR_BUFFER_TOO_SMALL,
                    s->dw_id_expected, s->dw_eap_type_to_be_used,
                    0u, s->eap_state);
        return ERROR_BUFFER_TOO_SMALL;
    }

    b_code = (uint32_t)eap_msg[0];

    /* Optional Reply-Message wrapped in EAP Notification before final Success/Failure */
    if (reply_msg != (const uint8_t *)0 && reply_msg_len > 0u &&
        (b_code == EAPCODE_Success || b_code == EAPCODE_Failure) &&
        (PPP_EAP_PACKET_HDR_LEN + 1u + reply_msg_len) <= send_cap) {
        copy_bytes(s->saved_auth_pkt, eap_msg, eap_msg_len);
        s->cb_saved_auth_pkt = eap_msg_len;
        s->saved_auth_result = auth_result_code;

        notif_id = ((uint32_t)eap_msg[1] + 1u) & 0xFFu;
        notif_len = write_packet_internal(
            EAPCODE_Request, notif_id, EAPTYPE_Notification,
            reply_msg, reply_msg_len, send_buf, send_cap
        );
        copy_bytes(s->send_buf, send_buf, notif_len);
        s->cb_send_buf = notif_len;
        s->f_interactive_timeout = 0u;
        s->dw_id_expected = notif_id;
        s->eap_state = EAPSTATE_NotificationSentToClient;
        s->last_action = APA_SendWithTimeout;
        s->last_error = NO_ERROR;
        fill_result(out_result, APA_SendWithTimeout, NO_ERROR,
                    notif_id, s->dw_eap_type_to_be_used,
                    notif_len, s->eap_state);
        return NO_ERROR;
    }

    copy_bytes(s->send_buf, eap_msg, eap_msg_len);
    s->cb_send_buf = eap_msg_len;
    copy_bytes(send_buf, eap_msg, eap_msg_len);

    if (auth_result_code != NO_ERROR) {
        g_stats[EAP_STAT_AUTH_FAILURES]++;
        s->last_action = APA_SendAndDone;
        s->last_error = auth_result_code;
        fill_result(out_result, APA_SendAndDone, auth_result_code,
                    eap_msg[1], s->dw_eap_type_to_be_used,
                    eap_msg_len, s->eap_state);
        return NO_ERROR;
    }

    if (b_code == EAPCODE_Success) {
        s->last_action = APA_SendAndDone;
        s->last_error = NO_ERROR;
        fill_result(out_result, APA_SendAndDone, NO_ERROR,
                    eap_msg[1], s->dw_eap_type_to_be_used,
                    eap_msg_len, s->eap_state);
        return NO_ERROR;
    }

    /* Challenge packet: use interactive timeout when Session-Timeout > 10 (raseap.c:1296) */
    s->f_interactive_timeout = (session_timeout_sec > EAP_INTERACTIVE_TIMEOUT_THRESH) ? 1u : 0u;
    s->dw_id_expected = (uint32_t)eap_msg[1];
    s->retry_count = 0u;
    s->eap_state = EAPSTATE_EapPacketSentToClient;
    s->last_action = s->f_interactive_timeout ? APA_SendWithTimeout2 : APA_SendWithTimeout;
    s->last_error = NO_ERROR;
    fill_result(out_result, s->last_action, NO_ERROR,
                s->dw_id_expected, s->dw_eap_type_to_be_used,
                eap_msg_len, s->eap_state);
    return NO_ERROR;
}

/* ------------------------------------------------------------------ */
/* Stats exports                                                      */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t raseap_get_stat(uint32_t stat_id) {
    if (stat_id >= EAP_STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}

WASM_EXPORT void raseap_reset_stats(void) {
    uint32_t i;
    for (i = 0u; i < EAP_STAT_COUNT; i++) {
        g_stats[i] = 0u;
    }
}
