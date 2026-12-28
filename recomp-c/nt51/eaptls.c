/*
 * NT 5.1 (Windows XP SP1) PPP EAP-TLS Authentication Protocol (freestanding C->WASM)
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   net/rras/ras/ppp/eaptls/eaptls.h   EAPTLS_PACKET_FLAG_*, EAPTLS_PACKET_HDR_LEN*,
 *                                      EAPTLS_STATE, EAPTLSCB_FLAG_*, EAPTLS_CONN_*,
 *                                      EAPTLS_USER_*, PEAP_*, MAX_HASH_SIZE
 *   net/rras/ras/ppp/eaptls/eaptls.c   DEFAULT_MAX_BLOB_SIzE, FValidPacket, BuildPacket,
 *                                      AlertFromError, MakeReplyMessage,
 *                                      EapTlsCMakeMessage, EapTlsSMakeMessage,
 *                                      EapTlsReset
 *   net/rras/ras/ppp/eaptls/util.c     EAP-TLS helper definitions
 *   net/rras/ras/inc/eaptypeid.h       PPP_EAP_TLS (13)
 *   public/sdk/inc/raseapif.h          PPP_EAP_PACKET_HDR_LEN, EAPACTION_*
 *   public/sdk/inc/schannel.h          TLS1_ALERT_*
 *
 * Freestanding wasm32 rules:
 *   - uint8_t / uint32_t for all exported parameters (no signext i8)
 *   - static byte loops instead of memcpy / memset / struct copies
 *   - static storage only (no heap, avoid 64 KiB wasm32 stack pressure)
 *   - no 64-bit multiplies (avoid __multi3)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 EAP / EAP-TLS protocol constants                                   */
/* ------------------------------------------------------------------------- */

/* raseapif.h: PPP_EAP_PACKET.Code */
#define EAPCODE_REQUEST                 1u
#define EAPCODE_RESPONSE                2u
#define EAPCODE_SUCCESS                 3u
#define EAPCODE_FAILURE                 4u

/* net/rras/ras/inc/eaptypeid.h */
#define PPP_EAP_TLS                     13u

/* raseapif.h: sizeof(PPP_EAP_PACKET) - 1 */
#define PPP_EAP_PACKET_HDR_LEN          4u

/* eaptls.h: EAPTLS_PACKET flags */
#define EAPTLS_PACKET_FLAG_LENGTH_INCL      0x80u
#define EAPTLS_PACKET_FLAG_MORE_FRAGMENTS   0x40u
#define EAPTLS_PACKET_FLAG_TLS_START        0x20u
#define EAPTLS_PACKET_FLAG_RESERVED_MASK    0x1Fu

/* eaptls.h: PEAP versioning */
#define EAPTLS_PACKET_HIGHEST_SUPPORTED_VERSION 0x00u
#define EAPTLS_PACKET_LOWEST_SUPPORTED_VERSION  0x00u
#define EAPTLS_PACKET_CURRENT_VERSION           0x00u

/* eaptls.h: sizeof(EAPTLS_PACKET) - 1 and + 4 for TLS message length */
#define EAPTLS_PACKET_HDR_LEN           6u
#define EAPTLS_PACKET_HDR_LEN_MAX       10u

/* eaptls.h: certificate hash size and conn prop watermark */
#define MAX_HASH_SIZE                   20u
#define EAPTLS_CONN_PROP_WATERMARK      0xBEEFFEEBu

/* eaptls.h: EAPTLS_CONN_PROPERTIES->fFlags */
#define EAPTLS_CONN_FLAG_REGISTRY           0x00000001u
#define EAPTLS_CONN_FLAG_NO_VALIDATE_CERT   0x00000002u
#define EAPTLS_CONN_FLAG_NO_VALIDATE_NAME   0x00000004u
#define EAPTLS_CONN_FLAG_DIFF_USER          0x00000008u
#define EAPTLS_CONN_FLAG_SIMPLE_CERT_SEL    0x00000010u

/* eaptls.h: EAPTLS_USER_PROPERTIES->fFlags */
#define EAPTLS_USER_FLAG_OLD_SAVE_PIN       0x00000001u
#define EAPTLS_USER_FLAG_SAVE_PIN           0x00000002u

/* eaptls.h: PEAP AVP constants */
#define PEAP_TYPE_AVP                       0x21u
#define PEAP_AVP_FLAG_MANDATORY             0x80u
#define MS_PEAP_AVP_LANGUAGE_NEGOTIATE      0x01u
#define MS_PEAP_AVP_CIPHERSUITE_NEGOTIATE   0x02u
#define MS_PEAP_AVP_TYPE_STATUS             0x03u
#define MS_PEAP_AVP_VALUE_SUCCESS           0x01u
#define MS_PEAP_AVP_VALUE_FAILURE           0x02u

/* eaptls.c:169 DEFAULT_MAX_BLOB_SIzE */
#define DEFAULT_MAX_BLOB_SIZE               0x4000u

/* eaptls.h: enum EAPTLS_STATE */
#define EAPTLS_STATE_INITIAL                0u
#define EAPTLS_STATE_SENT_START             1u  /* Server only */
#define EAPTLS_STATE_SENT_HELLO             2u
#define EAPTLS_STATE_SENT_FINISHED          3u
#define EAPTLS_STATE_RECD_FINISHED          4u  /* Client only */
#define EAPTLS_STATE_SENT_RESULT            5u  /* Server only */
#define EAPTLS_STATE_RECD_RESULT            6u  /* Client only */
#define EAPTLS_STATE_WAIT_FOR_USER_OK       7u  /* Client only */
#define EAPTLS_STATE_LIMIT                  EAPTLS_STATE_RECD_RESULT

/* eaptls.h: EAPTLSCB->fFlags */
#define EAPTLSCB_FLAG_SERVER                0x00000001u
#define EAPTLSCB_FLAG_ROUTER                0x00000002u
#define EAPTLSCB_FLAG_LOGON                 0x00000004u
#define EAPTLSCB_FLAG_SUCCESS               0x00000008u
#define EAPTLSCB_FLAG_RECEIVING_FRAGMENTS   0x00000010u
#define EAPTLSCB_FLAG_HCRED_INVALID         0x00000020u
#define EAPTLSCB_FLAG_HCTXT_INVALID         0x00000040u
#define EAPTLSCB_FLAG_NON_INTERACTIVE       0x00000080u
#define EAPTLSCB_FLAG_FIRST_LINK            0x00000100u
#define EAPTLSCB_FLAG_WINLOGON_DATA         0x00000200u
#define EAPTLSCB_FLAG_MACHINE_AUTH          0x00000400u
#define EAPTLSCB_FLAG_GUEST_ACCESS          0x00000800u
#define EAPTLSCB_FLAG_8021X_AUTH            0x00001000u
#define EAPTLSCB_FLAG_USING_CACHED_CREDS    0x00002000u
#define EAPTLSCB_FLAG_EXECUTING_PEAP        0x00004000u

/* raseapif.h: enum _PPP_EAP_ACTION */
#define EAPACTION_NO_ACTION                     0u
#define EAPACTION_AUTHENTICATE                  1u
#define EAPACTION_DONE                          2u
#define EAPACTION_SEND_AND_DONE                 3u
#define EAPACTION_SEND                          4u
#define EAPACTION_SEND_WITH_TIMEOUT             5u
#define EAPACTION_SEND_WITH_TIMEOUT_INTERACTIVE 6u

/* public/sdk/inc/schannel.h: TLS 1.0 alert levels and descriptions */
#define TLS1_ALERT_WARNING                  1u
#define TLS1_ALERT_FATAL                    2u

#define TLS1_ALERT_CLOSE_NOTIFY             0u
#define TLS1_ALERT_UNEXPECTED_MESSAGE       10u
#define TLS1_ALERT_BAD_RECORD_MAC           20u
#define TLS1_ALERT_DECRYPTION_FAILED        21u
#define TLS1_ALERT_RECORD_OVERFLOW          22u
#define TLS1_ALERT_DECOMPRESSION_FAIL       30u
#define TLS1_ALERT_HANDSHAKE_FAILURE        40u
#define TLS1_ALERT_BAD_CERTIFICATE          42u
#define TLS1_ALERT_UNSUPPORTED_CERT         43u
#define TLS1_ALERT_CERTIFICATE_REVOKED      44u
#define TLS1_ALERT_CERTIFICATE_EXPIRED      45u
#define TLS1_ALERT_CERTIFICATE_UNKNOWN      46u
#define TLS1_ALERT_ILLEGAL_PARAMETER        47u
#define TLS1_ALERT_UNKNOWN_CA               48u
#define TLS1_ALERT_ACCESS_DENIED            49u
#define TLS1_ALERT_DECODE_ERROR             50u
#define TLS1_ALERT_DECRYPT_ERROR            51u
#define TLS1_ALERT_EXPORT_RESTRICTION       60u
#define TLS1_ALERT_PROTOCOL_VERSION         70u
#define TLS1_ALERT_INSUFFICIENT_SECURITY    71u /* TLS1_ALERT_INSUFFIENT_SECURITY in schannel.h */
#define TLS1_ALERT_INTERNAL_ERROR           80u
#define TLS1_ALERT_USER_CANCELED            90u
#define TLS1_ALERT_NO_RENEGOTIATION         100u

/* NT 5.1 SSPI / Win32 / RAS error codes referenced by AlertFromError and state machine */
#define NO_ERROR_CODE                       0u
#define ERROR_INVALID_PARAMETER_CODE        87u
#define ERROR_PPP_INVALID_PACKET_CODE       636u
#define ERROR_UNABLE_TO_AUTH_SERVER_CODE    794u
#define TYPE_E_BUFFERTOOSMALL_CODE          0x80028016u
#define E_FAIL_CODE                         0x80004005u
#define SEC_E_UNSUPPORTED_FUNCTION_CODE     0x80090302u
#define SEC_E_LOGON_DENIED_CODE             0x8009030Cu
#define SEC_E_NO_IMPERSONATION_CODE         0x8009030Eu
#define SEC_E_MESSAGE_ALTERED_CODE          0x8009030Fu
#define SEC_E_UNTRUSTED_ROOT_CODE           0x80090325u
#define SEC_E_ILLEGAL_MESSAGE_CODE          0x80090326u
#define SEC_E_CERT_UNKNOWN_CODE             0x80090327u
#define SEC_E_CERT_EXPIRED_CODE             0x80090328u
#define SEC_E_DECRYPT_FAILURE_CODE          0x80090330u
#define SEC_E_ALGORITHM_MISMATCH_CODE       0x80090331u
#define SEC_E_MULTIPLE_ACCOUNTS_CODE        0x80090349u
#define CRYPT_E_REVOKED_CODE                0x80092010u

/* Local status codes for parse/reassembly helpers */
#define EAPTLS_OK                           0u
#define EAPTLS_ERR_INVALID_PACKET           1u
#define EAPTLS_ERR_NOT_TLS                  2u
#define EAPTLS_ERR_BUFFER_TOO_SMALL         3u
#define EAPTLS_ERR_LENGTH_REQUIRED          4u
#define EAPTLS_ERR_BLOB_TOO_LARGE           5u
#define EAPTLS_ERR_OVERFLOW                 6u
#define EAPTLS_ERR_BAD_STATE                7u
#define EAPTLS_ERR_INVALID_CODE             8u
#define EAPTLS_ERR_BAD_PARAM                9u

/* Stat IDs for eaptls_get_stat() */
#define EAPTLS_STAT_TX_PACKETS              0u
#define EAPTLS_STAT_RX_PACKETS              1u
#define EAPTLS_STAT_TX_FRAGMENTS            2u
#define EAPTLS_STAT_RX_FRAGMENTS            3u
#define EAPTLS_STAT_TX_RETRIES              4u
#define EAPTLS_STAT_RX_DUPLICATES           5u
#define EAPTLS_STAT_INVALID_PACKETS         6u
#define EAPTLS_STAT_TLS_STARTS              7u
#define EAPTLS_STAT_ALERTS_SENT             8u
#define EAPTLS_STAT_ALERTS_RECEIVED         9u
#define EAPTLS_STAT_RESETS                  10u

/* Static buffer capacities */
#define EAPTLS_PKT_BUF_CAP                  2048u
#define EAPTLS_BLOB_BUF_CAP                 DEFAULT_MAX_BLOB_SIZE

/* ------------------------------------------------------------------------- */
/* Static state (avoid heap and 64 KiB wasm32 stack pressure)                */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint32_t state;
    uint32_t flags;
    uint32_t max_blob_size;

    uint32_t cb_blob_in;
    uint32_t blob_in_remaining;

    uint32_t cb_blob_out;
    uint32_t blob_out_offset;
    uint32_t blob_out_offset_new;

    uint32_t b_code;
    uint32_t b_id;
    uint32_t b_next_id;

    uint32_t auth_result_code;
    uint32_t last_alert;
    uint32_t last_alert_level;
    uint32_t last_action;
    uint32_t last_tx_len;
    uint32_t last_err;
    uint32_t needs_host_tls;

    uint32_t stats[11];
} eaptls_cb_t;

typedef struct {
    uint32_t code;
    uint32_t id;
    uint32_t pkt_len;
    uint32_t type;
    uint32_t flags;
    uint32_t has_tls_len;
    uint32_t tls_len;
    uint32_t payload_off;
    uint32_t payload_len;
} eaptls_parsed_t;

static eaptls_cb_t g_cb;
static eaptls_parsed_t g_parsed;
static uint8_t g_pkt_buf[EAPTLS_PKT_BUF_CAP];
static uint8_t g_blob_in[EAPTLS_BLOB_BUF_CAP];
static uint8_t g_blob_out[EAPTLS_BLOB_BUF_CAP];

/* ------------------------------------------------------------------------- */
/* Freestanding byte loops and wire format helpers                           */
/* ------------------------------------------------------------------------- */

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t wire_to_host16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void host_to_wire16(uint32_t val, uint8_t *p) {
    p[0] = (uint8_t)((val >> 8) & 0xFFu);
    p[1] = (uint8_t)(val & 0xFFu);
}

static uint32_t wire_to_host32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static void host_to_wire32(uint32_t val, uint8_t *p) {
    p[0] = (uint8_t)((val >> 24) & 0xFFu);
    p[1] = (uint8_t)((val >> 16) & 0xFFu);
    p[2] = (uint8_t)((val >> 8) & 0xFFu);
    p[3] = (uint8_t)(val & 0xFFu);
}

static void zero_parsed(void) {
    g_parsed.code = 0u;
    g_parsed.id = 0u;
    g_parsed.pkt_len = 0u;
    g_parsed.type = 0u;
    g_parsed.flags = 0u;
    g_parsed.has_tls_len = 0u;
    g_parsed.tls_len = 0u;
    g_parsed.payload_off = 0u;
    g_parsed.payload_len = 0u;
}

static void clear_cb_buffers(void) {
    g_cb.cb_blob_in = 0u;
    g_cb.blob_in_remaining = 0u;
    g_cb.cb_blob_out = 0u;
    g_cb.blob_out_offset = 0u;
    g_cb.blob_out_offset_new = 0u;
    g_cb.flags &= ~(EAPTLSCB_FLAG_RECEIVING_FRAGMENTS | EAPTLSCB_FLAG_SUCCESS);
    g_cb.auth_result_code = NO_ERROR_CODE;
    g_cb.needs_host_tls = 0u;
}

static void make_alert_internal(uint32_t alert_desc, uint32_t level) {
    g_cb.last_alert = alert_desc;
    g_cb.last_alert_level = level;
    g_cb.stats[EAPTLS_STAT_ALERTS_SENT]++;
    /* Store a minimal 2-byte TLS alert record header payload in blob_out
     * so callers can inspect or transmit it without heap allocation. */
    g_blob_out[0] = (uint8_t)(level & 0xFFu);
    g_blob_out[1] = (uint8_t)(alert_desc & 0xFFu);
    g_cb.cb_blob_out = 2u;
    g_cb.blob_out_offset = 0u;
    g_cb.blob_out_offset_new = 0u;
}

/* ------------------------------------------------------------------------- */
/* Buffer accessors                                                          */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t eaptls_get_pkt_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_pkt_buf;
}

WASM_EXPORT uint32_t eaptls_get_pkt_buf_cap(void) {
    return EAPTLS_PKT_BUF_CAP;
}

WASM_EXPORT uint32_t eaptls_get_blob_in_ptr(void) {
    return (uint32_t)(uintptr_t)g_blob_in;
}

WASM_EXPORT uint32_t eaptls_get_blob_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_blob_out;
}

WASM_EXPORT uint32_t eaptls_get_blob_cap(void) {
    return EAPTLS_BLOB_BUF_CAP;
}

/* ------------------------------------------------------------------------- */
/* Wire format and protocol constant helpers                                 */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t eaptls_wire_read16(uint32_t offset) {
    if (offset + 2u > EAPTLS_PKT_BUF_CAP) {
        return 0u;
    }
    return wire_to_host16(&g_pkt_buf[offset]);
}

WASM_EXPORT uint32_t eaptls_wire_read32(uint32_t offset) {
    if (offset + 4u > EAPTLS_PKT_BUF_CAP) {
        return 0u;
    }
    return wire_to_host32(&g_pkt_buf[offset]);
}

WASM_EXPORT uint32_t eaptls_check_conn_watermark(uint32_t watermark) {
    return (watermark == EAPTLS_CONN_PROP_WATERMARK) ? 1u : 0u;
}

WASM_EXPORT uint32_t eaptls_is_peap_avp_mandatory(uint32_t flags) {
    return ((flags & PEAP_AVP_FLAG_MANDATORY) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t eaptls_check_max_blob_len(uint32_t tls_len) {
    if (tls_len == 0u || tls_len > g_cb.max_blob_size) {
        return 0u;
    }
    return 1u;
}

/*
 * AlertFromError (eaptls.c:4409)
 * Maps NT 5.1 SSPI / Win32 / RAS status codes to TLS1_ALERT_* descriptions.
 */
WASM_EXPORT uint32_t eaptls_alert_from_error(uint32_t win_err) {
    switch (win_err) {
    case SEC_E_MESSAGE_ALTERED_CODE:
        return TLS1_ALERT_BAD_RECORD_MAC;
    case SEC_E_DECRYPT_FAILURE_CODE:
        return TLS1_ALERT_DECRYPTION_FAILED;
    case SEC_E_CERT_UNKNOWN_CODE:
        return TLS1_ALERT_BAD_CERTIFICATE;
    case CRYPT_E_REVOKED_CODE:
        return TLS1_ALERT_CERTIFICATE_REVOKED;
    case SEC_E_CERT_EXPIRED_CODE:
        return TLS1_ALERT_CERTIFICATE_EXPIRED;
    case SEC_E_UNTRUSTED_ROOT_CODE:
        return TLS1_ALERT_UNKNOWN_CA;
    case SEC_E_LOGON_DENIED_CODE:
    case ERROR_UNABLE_TO_AUTH_SERVER_CODE:
    case SEC_E_NO_IMPERSONATION_CODE:
        return TLS1_ALERT_ACCESS_DENIED;
    case SEC_E_ILLEGAL_MESSAGE_CODE:
        return TLS1_ALERT_DECODE_ERROR;
    case SEC_E_UNSUPPORTED_FUNCTION_CODE:
        return TLS1_ALERT_PROTOCOL_VERSION;
    case SEC_E_ALGORITHM_MISMATCH_CODE:
        return TLS1_ALERT_INSUFFICIENT_SECURITY;
    case SEC_E_MULTIPLE_ACCOUNTS_CODE:
        return TLS1_ALERT_CERTIFICATE_UNKNOWN;
    default:
        return TLS1_ALERT_ACCESS_DENIED;
    }
}

WASM_EXPORT uint32_t eaptls_is_valid_alert(uint32_t alert_desc) {
    switch (alert_desc) {
    case TLS1_ALERT_CLOSE_NOTIFY:
    case TLS1_ALERT_UNEXPECTED_MESSAGE:
    case TLS1_ALERT_BAD_RECORD_MAC:
    case TLS1_ALERT_DECRYPTION_FAILED:
    case TLS1_ALERT_RECORD_OVERFLOW:
    case TLS1_ALERT_DECOMPRESSION_FAIL:
    case TLS1_ALERT_HANDSHAKE_FAILURE:
    case TLS1_ALERT_BAD_CERTIFICATE:
    case TLS1_ALERT_UNSUPPORTED_CERT:
    case TLS1_ALERT_CERTIFICATE_REVOKED:
    case TLS1_ALERT_CERTIFICATE_EXPIRED:
    case TLS1_ALERT_CERTIFICATE_UNKNOWN:
    case TLS1_ALERT_ILLEGAL_PARAMETER:
    case TLS1_ALERT_UNKNOWN_CA:
    case TLS1_ALERT_ACCESS_DENIED:
    case TLS1_ALERT_DECODE_ERROR:
    case TLS1_ALERT_DECRYPT_ERROR:
    case TLS1_ALERT_EXPORT_RESTRICTION:
    case TLS1_ALERT_PROTOCOL_VERSION:
    case TLS1_ALERT_INSUFFICIENT_SECURITY:
    case TLS1_ALERT_INTERNAL_ERROR:
    case TLS1_ALERT_USER_CANCELED:
    case TLS1_ALERT_NO_RENEGOTIATION:
        return 1u;
    default:
        return 0u;
    }
}

/* ------------------------------------------------------------------------- */
/* Control block lifecycle and getters                                       */
/* ------------------------------------------------------------------------- */

WASM_EXPORT void eaptls_init(uint32_t is_server, uint32_t initial_id, uint32_t flags) {
    uint32_t i;
    g_cb.state = EAPTLS_STATE_INITIAL;
    g_cb.flags = flags & ~EAPTLSCB_FLAG_SERVER;
    if (is_server != 0u) {
        g_cb.flags |= EAPTLSCB_FLAG_SERVER;
    }
    g_cb.max_blob_size = DEFAULT_MAX_BLOB_SIZE;
    g_cb.b_code = 0u;
    g_cb.b_id = initial_id & 0xFFu;
    g_cb.b_next_id = 0u;
    g_cb.last_alert = 0u;
    g_cb.last_alert_level = 0u;
    g_cb.last_action = EAPACTION_NO_ACTION;
    g_cb.last_tx_len = 0u;
    g_cb.last_err = EAPTLS_OK;
    for (i = 0u; i < 11u; i++) {
        g_cb.stats[i] = 0u;
    }
    clear_cb_buffers();
    zero_parsed();
}

/* EapTlsReset (eaptls.c:1488) */
WASM_EXPORT uint32_t eaptls_reset(void) {
    g_cb.state = EAPTLS_STATE_INITIAL;
    clear_cb_buffers();
    g_cb.last_action = EAPACTION_NO_ACTION;
    g_cb.last_tx_len = 0u;
    g_cb.last_err = EAPTLS_OK;
    g_cb.stats[EAPTLS_STAT_RESETS]++;
    return EAPTLS_OK;
}

WASM_EXPORT uint32_t eaptls_set_max_blob_size(uint32_t max_bytes) {
    if (max_bytes == 0u || max_bytes > EAPTLS_BLOB_BUF_CAP) {
        return EAPTLS_ERR_BAD_PARAM;
    }
    g_cb.max_blob_size = max_bytes;
    return EAPTLS_OK;
}

WASM_EXPORT uint32_t eaptls_get_max_blob_size(void) {
    return g_cb.max_blob_size;
}

WASM_EXPORT uint32_t eaptls_get_state(void) { return g_cb.state; }
WASM_EXPORT uint32_t eaptls_get_flags(void) { return g_cb.flags; }
WASM_EXPORT uint32_t eaptls_get_last_code(void) { return g_cb.b_code; }
WASM_EXPORT uint32_t eaptls_get_last_id(void) { return g_cb.b_id; }
WASM_EXPORT uint32_t eaptls_get_last_action(void) { return g_cb.last_action; }
WASM_EXPORT uint32_t eaptls_get_last_tx_len(void) { return g_cb.last_tx_len; }
WASM_EXPORT uint32_t eaptls_get_last_err(void) { return g_cb.last_err; }
WASM_EXPORT uint32_t eaptls_get_auth_result(void) { return g_cb.auth_result_code; }
WASM_EXPORT uint32_t eaptls_get_last_alert(void) { return g_cb.last_alert; }
WASM_EXPORT uint32_t eaptls_get_last_alert_level(void) { return g_cb.last_alert_level; }
WASM_EXPORT uint32_t eaptls_get_needs_host_tls(void) { return g_cb.needs_host_tls; }
WASM_EXPORT uint32_t eaptls_get_cb_blob_in(void) { return g_cb.cb_blob_in; }
WASM_EXPORT uint32_t eaptls_get_blob_in_remaining(void) { return g_cb.blob_in_remaining; }
WASM_EXPORT uint32_t eaptls_get_cb_blob_out(void) { return g_cb.cb_blob_out; }
WASM_EXPORT uint32_t eaptls_get_blob_out_offset(void) { return g_cb.blob_out_offset; }
WASM_EXPORT uint32_t eaptls_get_blob_out_offset_new(void) { return g_cb.blob_out_offset_new; }

WASM_EXPORT uint32_t eaptls_get_stat(uint32_t stat_id) {
    if (stat_id >= 11u) {
        return 0u;
    }
    return g_cb.stats[stat_id];
}

/* Parsed packet getters */
WASM_EXPORT uint32_t eaptls_parsed_code(void) { return g_parsed.code; }
WASM_EXPORT uint32_t eaptls_parsed_id(void) { return g_parsed.id; }
WASM_EXPORT uint32_t eaptls_parsed_len(void) { return g_parsed.pkt_len; }
WASM_EXPORT uint32_t eaptls_parsed_type(void) { return g_parsed.type; }
WASM_EXPORT uint32_t eaptls_parsed_flags(void) { return g_parsed.flags; }
WASM_EXPORT uint32_t eaptls_parsed_has_tls_len(void) { return g_parsed.has_tls_len; }
WASM_EXPORT uint32_t eaptls_parsed_tls_len(void) { return g_parsed.tls_len; }
WASM_EXPORT uint32_t eaptls_parsed_payload_off(void) { return g_parsed.payload_off; }
WASM_EXPORT uint32_t eaptls_parsed_payload_len(void) { return g_parsed.payload_len; }

/* ------------------------------------------------------------------------- */
/* Packet validation, parsing, and building                                  */
/* ------------------------------------------------------------------------- */

/*
 * FValidPacket (eaptls.c:371)
 * Validates the EAP / EAP-TLS packet currently staged in g_pkt_buf[0..buf_len).
 * Returns 1 if valid (including non-TLS EAP packets), 0 if malformed.
 */
WASM_EXPORT uint32_t eaptls_validate_packet(uint32_t buf_len) {
    uint32_t w_len;
    uint32_t b_code;
    uint32_t b_type;
    uint32_t b_flags;

    if (buf_len < PPP_EAP_PACKET_HDR_LEN || buf_len > EAPTLS_PKT_BUF_CAP) {
        return 0u;
    }

    b_code = g_pkt_buf[0];
    w_len = wire_to_host16(&g_pkt_buf[2]);

    if (w_len > buf_len) {
        return 0u;
    }

    switch (b_code) {
    case EAPCODE_REQUEST:
    case EAPCODE_RESPONSE:
        if (w_len < PPP_EAP_PACKET_HDR_LEN + 1u) {
            return 0u;
        }
        b_type = g_pkt_buf[4];
        if (b_type != PPP_EAP_TLS) {
            /* Match FValidPacket: non-TLS EAP packet is valid here. */
            return 1u;
        }
        if (w_len < EAPTLS_PACKET_HDR_LEN) {
            return 0u;
        }
        b_flags = g_pkt_buf[5];
        if ((b_flags & EAPTLS_PACKET_FLAG_LENGTH_INCL) != 0u &&
            w_len < EAPTLS_PACKET_HDR_LEN_MAX) {
            return 0u;
        }
        return 1u;

    case EAPCODE_SUCCESS:
    case EAPCODE_FAILURE:
        return (w_len == PPP_EAP_PACKET_HDR_LEN) ? 1u : 0u;

    default:
        return 0u;
    }
}

/*
 * Parse EAP-TLS packet in g_pkt_buf[0..buf_len) into g_parsed.
 * Returns EAPTLS_OK or EAPTLS_ERR_*.
 */
WASM_EXPORT uint32_t eaptls_parse_packet_header(uint32_t buf_len) {
    uint32_t hdr_len;
    zero_parsed();

    if (buf_len < PPP_EAP_PACKET_HDR_LEN || buf_len > EAPTLS_PKT_BUF_CAP) {
        g_cb.stats[EAPTLS_STAT_INVALID_PACKETS]++;
        return EAPTLS_ERR_INVALID_PACKET;
    }

    g_parsed.code = g_pkt_buf[0];
    g_parsed.id = g_pkt_buf[1];
    g_parsed.pkt_len = wire_to_host16(&g_pkt_buf[2]);

    if (g_parsed.pkt_len > buf_len || g_parsed.pkt_len < PPP_EAP_PACKET_HDR_LEN) {
        g_cb.stats[EAPTLS_STAT_INVALID_PACKETS]++;
        return EAPTLS_ERR_INVALID_PACKET;
    }

    if (g_parsed.code == EAPCODE_SUCCESS || g_parsed.code == EAPCODE_FAILURE) {
        if (g_parsed.pkt_len != PPP_EAP_PACKET_HDR_LEN) {
            g_cb.stats[EAPTLS_STAT_INVALID_PACKETS]++;
            return EAPTLS_ERR_INVALID_PACKET;
        }
        g_parsed.payload_off = PPP_EAP_PACKET_HDR_LEN;
        g_parsed.payload_len = 0u;
        return EAPTLS_OK;
    }

    if (g_parsed.code != EAPCODE_REQUEST && g_parsed.code != EAPCODE_RESPONSE) {
        g_cb.stats[EAPTLS_STAT_INVALID_PACKETS]++;
        return EAPTLS_ERR_INVALID_CODE;
    }

    if (g_parsed.pkt_len < PPP_EAP_PACKET_HDR_LEN + 1u) {
        g_cb.stats[EAPTLS_STAT_INVALID_PACKETS]++;
        return EAPTLS_ERR_INVALID_PACKET;
    }

    g_parsed.type = g_pkt_buf[4];
    if (g_parsed.type != PPP_EAP_TLS) {
        return EAPTLS_ERR_NOT_TLS;
    }

    if (g_parsed.pkt_len < EAPTLS_PACKET_HDR_LEN) {
        g_cb.stats[EAPTLS_STAT_INVALID_PACKETS]++;
        return EAPTLS_ERR_INVALID_PACKET;
    }

    g_parsed.flags = g_pkt_buf[5];
    if ((g_parsed.flags & EAPTLS_PACKET_FLAG_LENGTH_INCL) != 0u) {
        if (g_parsed.pkt_len < EAPTLS_PACKET_HDR_LEN_MAX) {
            g_cb.stats[EAPTLS_STAT_INVALID_PACKETS]++;
            return EAPTLS_ERR_INVALID_PACKET;
        }
        g_parsed.has_tls_len = 1u;
        g_parsed.tls_len = wire_to_host32(&g_pkt_buf[6]);
        hdr_len = EAPTLS_PACKET_HDR_LEN_MAX;
    } else {
        hdr_len = EAPTLS_PACKET_HDR_LEN;
    }

    g_parsed.payload_off = hdr_len;
    g_parsed.payload_len = g_parsed.pkt_len - hdr_len;
    return EAPTLS_OK;
}

/*
 * Build a raw EAP-TLS header into g_pkt_buf.
 * Returns total packet length (header + payload_len), or 0 on invalid arguments.
 */
WASM_EXPORT uint32_t eaptls_build_header(
    uint32_t code,
    uint32_t id,
    uint32_t flags,
    uint32_t total_tls_len,
    uint32_t payload_len
) {
    uint32_t hdr_len;
    uint32_t total_len;

    if (code == EAPCODE_SUCCESS || code == EAPCODE_FAILURE) {
        if (payload_len != 0u) {
            return 0u;
        }
        g_pkt_buf[0] = (uint8_t)code;
        g_pkt_buf[1] = (uint8_t)(id & 0xFFu);
        host_to_wire16(PPP_EAP_PACKET_HDR_LEN, &g_pkt_buf[2]);
        return PPP_EAP_PACKET_HDR_LEN;
    }

    if (code != EAPCODE_REQUEST && code != EAPCODE_RESPONSE) {
        return 0u;
    }

    hdr_len = ((flags & EAPTLS_PACKET_FLAG_LENGTH_INCL) != 0u)
        ? EAPTLS_PACKET_HDR_LEN_MAX
        : EAPTLS_PACKET_HDR_LEN;
    total_len = hdr_len + payload_len;
    if (total_len > EAPTLS_PKT_BUF_CAP || total_len > 0xFFFFu) {
        return 0u;
    }

    g_pkt_buf[0] = (uint8_t)code;
    g_pkt_buf[1] = (uint8_t)(id & 0xFFu);
    host_to_wire16(total_len, &g_pkt_buf[2]);
    g_pkt_buf[4] = (uint8_t)PPP_EAP_TLS;
    g_pkt_buf[5] = (uint8_t)(flags & 0xFFu);
    if ((flags & EAPTLS_PACKET_FLAG_LENGTH_INCL) != 0u) {
        host_to_wire32(total_tls_len, &g_pkt_buf[6]);
    }
    return total_len;
}

/*
 * BuildPacket (eaptls.c:2833)
 * Builds the next outbound packet in g_pkt_buf from g_cb.
 * Sets g_cb.last_tx_len and g_cb.last_err. Returns EAPTLS_OK or EAPTLS_ERR_*.
 */
WASM_EXPORT uint32_t eaptls_build_packet(uint32_t max_pkt_len) {
    uint32_t cap = max_pkt_len;
    uint32_t flags = 0u;
    uint32_t hdr_len;
    uint32_t bytes_remaining;
    uint32_t bytes_to_send;
    uint32_t len_included = 0u;

    g_cb.last_tx_len = 0u;
    if (cap > EAPTLS_PKT_BUF_CAP) {
        cap = EAPTLS_PKT_BUF_CAP;
    }
    if (cap > 0xFFFFu) {
        cap = 0xFFFFu;
    }
    if (cap < PPP_EAP_PACKET_HDR_LEN) {
        g_cb.last_err = EAPTLS_ERR_BUFFER_TOO_SMALL;
        return g_cb.last_err;
    }

    g_pkt_buf[0] = (uint8_t)(g_cb.b_code & 0xFFu);
    g_pkt_buf[1] = (uint8_t)(g_cb.b_id & 0xFFu);
    host_to_wire16(PPP_EAP_PACKET_HDR_LEN, &g_pkt_buf[2]);

    if (g_cb.b_code == EAPCODE_SUCCESS || g_cb.b_code == EAPCODE_FAILURE) {
        g_cb.last_tx_len = PPP_EAP_PACKET_HDR_LEN;
        g_cb.last_err = EAPTLS_OK;
        g_cb.stats[EAPTLS_STAT_TX_PACKETS]++;
        return EAPTLS_OK;
    }

    if (g_cb.b_code != EAPCODE_REQUEST && g_cb.b_code != EAPCODE_RESPONSE) {
        g_cb.last_err = EAPTLS_ERR_INVALID_CODE;
        return g_cb.last_err;
    }

    if (cap < EAPTLS_PACKET_HDR_LEN_MAX + 1u) {
        g_cb.last_err = EAPTLS_ERR_BUFFER_TOO_SMALL;
        return g_cb.last_err;
    }

    g_pkt_buf[4] = (uint8_t)PPP_EAP_TLS;
    g_pkt_buf[5] = 0u;

    if (g_cb.cb_blob_out == 0u) {
        if ((g_cb.flags & EAPTLSCB_FLAG_SERVER) != 0u &&
            g_cb.state == EAPTLS_STATE_INITIAL) {
            flags |= EAPTLS_PACKET_FLAG_TLS_START;
            g_cb.stats[EAPTLS_STAT_TLS_STARTS]++;
        }
        g_pkt_buf[5] = (uint8_t)flags;
        host_to_wire16(EAPTLS_PACKET_HDR_LEN, &g_pkt_buf[2]);
        g_cb.last_tx_len = EAPTLS_PACKET_HDR_LEN;
        g_cb.last_err = EAPTLS_OK;
        g_cb.stats[EAPTLS_STAT_TX_PACKETS]++;
        return EAPTLS_OK;
    }

    if (g_cb.blob_out_offset == 0u) {
        len_included = 1u;
        flags |= EAPTLS_PACKET_FLAG_LENGTH_INCL;
        hdr_len = EAPTLS_PACKET_HDR_LEN_MAX;
    } else {
        hdr_len = EAPTLS_PACKET_HDR_LEN;
    }

    bytes_remaining = g_cb.cb_blob_out - g_cb.blob_out_offset;
    bytes_to_send = cap - hdr_len;
    if (bytes_remaining < bytes_to_send) {
        bytes_to_send = bytes_remaining;
    }
    if (bytes_remaining > bytes_to_send) {
        flags |= EAPTLS_PACKET_FLAG_MORE_FRAGMENTS;
        g_cb.stats[EAPTLS_STAT_TX_FRAGMENTS]++;
    }

    g_pkt_buf[5] = (uint8_t)flags;
    host_to_wire16(hdr_len + bytes_to_send, &g_pkt_buf[2]);
    if (len_included != 0u) {
        host_to_wire32(g_cb.cb_blob_out, &g_pkt_buf[6]);
    }
    copy_bytes(&g_pkt_buf[hdr_len], &g_blob_out[g_cb.blob_out_offset], bytes_to_send);
    g_cb.blob_out_offset_new = g_cb.blob_out_offset + bytes_to_send;
    g_cb.last_tx_len = hdr_len + bytes_to_send;
    g_cb.last_err = EAPTLS_OK;
    g_cb.stats[EAPTLS_STAT_TX_PACKETS]++;
    return EAPTLS_OK;
}

/* ------------------------------------------------------------------------- */
/* Outbound / inbound TLS blob fragmentation & reassembly                    */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t eaptls_load_blob_out(uint32_t len) {
    if (len > g_cb.max_blob_size || len > EAPTLS_BLOB_BUF_CAP) {
        return EAPTLS_ERR_BLOB_TOO_LARGE;
    }
    g_cb.cb_blob_out = len;
    g_cb.blob_out_offset = 0u;
    g_cb.blob_out_offset_new = 0u;
    return EAPTLS_OK;
}

WASM_EXPORT uint32_t eaptls_commit_blob_out_ack(void) {
    g_cb.blob_out_offset = g_cb.blob_out_offset_new;
    if (g_cb.blob_out_offset == g_cb.cb_blob_out) {
        g_cb.cb_blob_out = 0u;
        g_cb.blob_out_offset = 0u;
        g_cb.blob_out_offset_new = 0u;
        return 1u; /* Complete */
    }
    return 0u; /* More fragments remain */
}

WASM_EXPORT void eaptls_clear_blob_in(void) {
    g_cb.cb_blob_in = 0u;
    g_cb.blob_in_remaining = 0u;
    g_cb.flags &= ~EAPTLSCB_FLAG_RECEIVING_FRAGMENTS;
}

/*
 * Fragment reassembly logic extracted from MakeReplyMessage (eaptls.c:4609).
 * Expects packet already staged in g_pkt_buf[0..pkt_len).
 * Sets g_cb.needs_host_tls = 1 when a complete TLS blob has been reassembled.
 */
WASM_EXPORT uint32_t eaptls_recv_fragment(uint32_t pkt_len) {
    uint32_t err;
    uint32_t f_len_incl;
    uint32_t f_more_frags;
    uint32_t blob_recv;

    err = eaptls_parse_packet_header(pkt_len);
    if (err != EAPTLS_OK) {
        return err;
    }
    if (g_parsed.code != EAPCODE_REQUEST && g_parsed.code != EAPCODE_RESPONSE) {
        return EAPTLS_ERR_INVALID_CODE;
    }

    f_len_incl = (g_parsed.flags & EAPTLS_PACKET_FLAG_LENGTH_INCL) != 0u;
    f_more_frags = (g_parsed.flags & EAPTLS_PACKET_FLAG_MORE_FRAGMENTS) != 0u;
    blob_recv = g_parsed.payload_len;

    if ((g_cb.flags & EAPTLSCB_FLAG_RECEIVING_FRAGMENTS) == 0u) {
        if (f_more_frags == 0u) {
            if (g_cb.cb_blob_in + blob_recv > g_cb.max_blob_size) {
                g_cb.auth_result_code = ERROR_INVALID_PARAMETER_CODE;
                g_cb.last_alert = TLS1_ALERT_ILLEGAL_PARAMETER;
                g_cb.last_alert_level = TLS1_ALERT_FATAL;
                return EAPTLS_ERR_BLOB_TOO_LARGE;
            }
        } else {
            if (f_len_incl == 0u) {
                /* eaptls.c:4681 "TLS Message Length is required" */
                g_cb.auth_result_code = ERROR_INVALID_PARAMETER_CODE;
                g_cb.last_alert = TLS1_ALERT_ILLEGAL_PARAMETER;
                g_cb.last_alert_level = TLS1_ALERT_FATAL;
                return EAPTLS_ERR_LENGTH_REQUIRED;
            }
            if (g_parsed.tls_len > g_cb.max_blob_size ||
                g_cb.cb_blob_in + g_parsed.tls_len > EAPTLS_BLOB_BUF_CAP) {
                /* eaptls.c:4691 "Blob size %d is unacceptable" */
                g_cb.auth_result_code = ERROR_INVALID_PARAMETER_CODE;
                g_cb.last_alert = TLS1_ALERT_ILLEGAL_PARAMETER;
                g_cb.last_alert_level = TLS1_ALERT_FATAL;
                return EAPTLS_ERR_BLOB_TOO_LARGE;
            }
            g_cb.blob_in_remaining = g_parsed.tls_len;
            g_cb.flags |= EAPTLSCB_FLAG_RECEIVING_FRAGMENTS;
        }
    }

    if ((g_cb.flags & EAPTLSCB_FLAG_RECEIVING_FRAGMENTS) != 0u) {
        g_cb.stats[EAPTLS_STAT_RX_FRAGMENTS]++;
        if (g_cb.blob_in_remaining < blob_recv) {
            /* eaptls.c:4734 "Peer is sending more bytes than promised" */
            g_cb.auth_result_code = ERROR_INVALID_PARAMETER_CODE;
            g_cb.last_alert = TLS1_ALERT_ILLEGAL_PARAMETER;
            g_cb.last_alert_level = TLS1_ALERT_FATAL;
            return EAPTLS_ERR_OVERFLOW;
        }
        g_cb.blob_in_remaining -= blob_recv;
        if (g_cb.blob_in_remaining == 0u) {
            g_cb.flags &= ~EAPTLSCB_FLAG_RECEIVING_FRAGMENTS;
        }
    }

    if (g_cb.cb_blob_in + blob_recv > EAPTLS_BLOB_BUF_CAP) {
        return EAPTLS_ERR_OVERFLOW;
    }

    copy_bytes(&g_blob_in[g_cb.cb_blob_in], &g_pkt_buf[g_parsed.payload_off], blob_recv);
    g_cb.cb_blob_in += blob_recv;

    if ((g_cb.flags & EAPTLSCB_FLAG_RECEIVING_FRAGMENTS) == 0u) {
        g_cb.needs_host_tls = 1u;
    } else {
        g_cb.needs_host_tls = 0u;
    }
    return EAPTLS_OK;
}

/* ------------------------------------------------------------------------- */
/* Server & client EAP-TLS state machines                                    */
/* ------------------------------------------------------------------------- */

/*
 * EapTlsSMakeMessage initial server Start emission (eaptls.c:5334).
 */
WASM_EXPORT uint32_t eaptls_server_start(uint32_t max_pkt_len) {
    uint32_t err;
    g_cb.flags |= EAPTLSCB_FLAG_SERVER;
    g_cb.state = EAPTLS_STATE_INITIAL;
    clear_cb_buffers();

    g_cb.b_code = EAPCODE_REQUEST;
    err = eaptls_build_packet(max_pkt_len);
    if (err != EAPTLS_OK) {
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = err;
        return g_cb.last_action;
    }

    g_cb.last_action = EAPACTION_SEND_WITH_TIMEOUT_INTERACTIVE;
    g_cb.state = EAPTLS_STATE_SENT_START;
    g_cb.last_err = EAPTLS_OK;
    return g_cb.last_action;
}

/*
 * EapTlsSMakeMessage timeout resend (eaptls.c:5372).
 */
WASM_EXPORT uint32_t eaptls_server_timeout(uint32_t max_pkt_len) {
    uint32_t err;
    if (g_cb.state != EAPTLS_STATE_SENT_START &&
        g_cb.state != EAPTLS_STATE_SENT_HELLO &&
        g_cb.state != EAPTLS_STATE_SENT_FINISHED) {
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = EAPTLS_ERR_BAD_STATE;
        return g_cb.last_action;
    }

    g_cb.b_code = EAPCODE_REQUEST;
    err = eaptls_build_packet(max_pkt_len);
    if (err != EAPTLS_OK) {
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = err;
        return g_cb.last_action;
    }

    g_cb.stats[EAPTLS_STAT_TX_RETRIES]++;
    g_cb.last_action = EAPACTION_SEND_WITH_TIMEOUT_INTERACTIVE;
    g_cb.last_err = EAPTLS_OK;
    return g_cb.last_action;
}

/*
 * Set server TLS handshake output after the host/SSPI processes g_blob_in.
 * mark_finished != 0 transitions state to EAPTLS_STATE_SENT_FINISHED.
 */
WASM_EXPORT uint32_t eaptls_server_set_handshake_out(
    uint32_t blob_len,
    uint32_t mark_finished,
    uint32_t success_flag,
    uint32_t auth_result
) {
    uint32_t err = eaptls_load_blob_out(blob_len);
    if (err != EAPTLS_OK) {
        return err;
    }
    eaptls_clear_blob_in();
    g_cb.needs_host_tls = 0u;
    g_cb.auth_result_code = auth_result;
    if (success_flag != 0u) {
        g_cb.flags |= EAPTLSCB_FLAG_SUCCESS;
    } else {
        g_cb.flags &= ~EAPTLSCB_FLAG_SUCCESS;
    }
    if (mark_finished != 0u) {
        g_cb.state = EAPTLS_STATE_SENT_FINISHED;
    } else if (g_cb.state == EAPTLS_STATE_SENT_START ||
               g_cb.state == EAPTLS_STATE_INITIAL) {
        g_cb.state = EAPTLS_STATE_SENT_HELLO;
    }
    return EAPTLS_OK;
}

/*
 * EapTlsSMakeMessage (eaptls.c:5301) step on received packet in g_pkt_buf.
 */
WASM_EXPORT uint32_t eaptls_server_step(uint32_t rx_pkt_len, uint32_t max_tx_pkt_len) {
    uint32_t err;
    uint32_t f_session_resumed = 0u;

    if (rx_pkt_len == 0u) {
        return eaptls_server_timeout(max_tx_pkt_len);
    }

    g_cb.stats[EAPTLS_STAT_RX_PACKETS]++;
    if (eaptls_validate_packet(rx_pkt_len) == 0u) {
        g_cb.stats[EAPTLS_STAT_INVALID_PACKETS]++;
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = EAPTLS_ERR_INVALID_PACKET;
        return g_cb.last_action;
    }

    err = eaptls_parse_packet_header(rx_pkt_len);
    if (err != EAPTLS_OK) {
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = err;
        return g_cb.last_action;
    }

    if (g_parsed.code != EAPCODE_RESPONSE) {
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = EAPTLS_ERR_INVALID_CODE;
        return g_cb.last_action;
    }

    if (g_parsed.id != g_cb.b_id) {
        g_cb.stats[EAPTLS_STAT_RX_DUPLICATES]++;
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = EAPTLS_OK;
        return g_cb.last_action;
    }

    /* Peer acknowledged our last outbound fragment/packet. */
    (void)eaptls_commit_blob_out_ack();

    switch (g_cb.state) {
    case EAPTLS_STATE_SENT_START:
    case EAPTLS_STATE_SENT_HELLO:
    case EAPTLS_STATE_SENT_FINISHED:
        if (g_cb.cb_blob_out != 0u) {
            if (g_parsed.pkt_len == EAPTLS_PACKET_HDR_LEN) {
                /* Client sent empty Response ACK asking for next fragment. */
                g_cb.b_id = (g_cb.b_id + 1u) & 0xFFu;
                g_cb.b_code = EAPCODE_REQUEST;
                err = eaptls_build_packet(max_tx_pkt_len);
                g_cb.last_err = err;
                g_cb.last_action = (err == EAPTLS_OK)
                    ? EAPACTION_SEND_WITH_TIMEOUT_INTERACTIVE
                    : EAPACTION_NO_ACTION;
                return g_cb.last_action;
            }
            /* Peer sent data before draining our outbound buffer: discard ours. */
            g_cb.cb_blob_out = 0u;
            g_cb.blob_out_offset = 0u;
            g_cb.blob_out_offset_new = 0u;
        }

        if (g_cb.state != EAPTLS_STATE_SENT_FINISHED) {
            err = eaptls_recv_fragment(rx_pkt_len);
            if (err != EAPTLS_OK) {
                g_cb.last_action = EAPACTION_NO_ACTION;
                g_cb.last_err = err;
                return g_cb.last_action;
            }
            if (g_cb.state == EAPTLS_STATE_SENT_START) {
                g_cb.state = EAPTLS_STATE_SENT_HELLO;
            }
            if (g_cb.cb_blob_out == 0u &&
                g_cb.state == EAPTLS_STATE_SENT_FINISHED) {
                if ((g_cb.flags & EAPTLSCB_FLAG_SUCCESS) != 0u) {
                    f_session_resumed = 1u;
                }
            } else {
                g_cb.b_id = (g_cb.b_id + 1u) & 0xFFu;
                g_cb.b_code = EAPCODE_REQUEST;
                err = eaptls_build_packet(max_tx_pkt_len);
                g_cb.last_err = err;
                g_cb.last_action = (err == EAPTLS_OK)
                    ? EAPACTION_SEND_WITH_TIMEOUT_INTERACTIVE
                    : EAPACTION_NO_ACTION;
                return g_cb.last_action;
            }
        }

        /* Final decision in EAPTLS_STATE_SENT_FINISHED */
        if ((g_cb.flags & EAPTLSCB_FLAG_SUCCESS) == 0u) {
            g_cb.b_code = EAPCODE_FAILURE;
        } else if (g_parsed.pkt_len == EAPTLS_PACKET_HDR_LEN || f_session_resumed != 0u) {
            g_cb.b_code = EAPCODE_SUCCESS;
        } else {
            /* Client sent an alert instead of empty ack. */
            if (g_parsed.payload_len >= 2u) {
                g_cb.last_alert_level = g_pkt_buf[g_parsed.payload_off];
                g_cb.last_alert = g_pkt_buf[g_parsed.payload_off + 1u];
            }
            g_cb.stats[EAPTLS_STAT_ALERTS_RECEIVED]++;
            g_cb.b_code = EAPCODE_FAILURE;
        }

        err = eaptls_build_packet(max_tx_pkt_len);
        g_cb.last_err = err;
        if (err != EAPTLS_OK) {
            g_cb.last_action = EAPACTION_NO_ACTION;
        } else {
            g_cb.state = EAPTLS_STATE_SENT_RESULT;
            g_cb.last_action = EAPACTION_SEND_AND_DONE;
        }
        return g_cb.last_action;

    default:
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = EAPTLS_ERR_BAD_STATE;
        return g_cb.last_action;
    }
}

/*
 * Set client TLS handshake output after the host/SSPI processes g_blob_in.
 */
WASM_EXPORT uint32_t eaptls_client_set_handshake_out(
    uint32_t blob_len,
    uint32_t next_state,
    uint32_t auth_result
) {
    uint32_t err = eaptls_load_blob_out(blob_len);
    if (err != EAPTLS_OK) {
        return err;
    }
    eaptls_clear_blob_in();
    g_cb.needs_host_tls = 0u;
    g_cb.auth_result_code = auth_result;
    if (next_state <= EAPTLS_STATE_WAIT_FOR_USER_OK) {
        g_cb.state = next_state;
    }
    if (auth_result == NO_ERROR_CODE && next_state == EAPTLS_STATE_RECD_FINISHED) {
        g_cb.flags |= EAPTLSCB_FLAG_SUCCESS;
    }
    return EAPTLS_OK;
}

/*
 * EapTlsCMakeMessage (eaptls.c:5132) handling of EAPTLS_STATE_WAIT_FOR_USER_OK.
 */
WASM_EXPORT uint32_t eaptls_client_user_ok(uint32_t accepted, uint32_t max_tx_pkt_len) {
    uint32_t err;
    if (g_cb.state != EAPTLS_STATE_WAIT_FOR_USER_OK) {
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = EAPTLS_ERR_BAD_STATE;
        return g_cb.last_action;
    }

    if (accepted == 0u) {
        eaptls_clear_blob_in();
        g_cb.flags &= ~EAPTLSCB_FLAG_SUCCESS;
        g_cb.auth_result_code = ERROR_UNABLE_TO_AUTH_SERVER_CODE;
        make_alert_internal(eaptls_alert_from_error(g_cb.auth_result_code), TLS1_ALERT_FATAL);
    } else {
        g_cb.flags |= EAPTLSCB_FLAG_SUCCESS;
        g_cb.auth_result_code = NO_ERROR_CODE;
    }

    g_cb.state = EAPTLS_STATE_RECD_FINISHED;
    g_cb.b_id = g_cb.b_next_id;
    g_cb.b_code = EAPCODE_RESPONSE;
    err = eaptls_build_packet(max_tx_pkt_len);
    g_cb.last_err = err;
    g_cb.last_action = (err == EAPTLS_OK) ? EAPACTION_SEND : EAPACTION_NO_ACTION;
    return g_cb.last_action;
}

/*
 * EapTlsCMakeMessage (eaptls.c:4943) step on received packet in g_pkt_buf.
 */
WASM_EXPORT uint32_t eaptls_client_step(uint32_t rx_pkt_len, uint32_t max_tx_pkt_len) {
    uint32_t err;

    if (rx_pkt_len == 0u) {
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = EAPTLS_OK;
        return g_cb.last_action;
    }

    g_cb.stats[EAPTLS_STAT_RX_PACKETS]++;
    if (eaptls_validate_packet(rx_pkt_len) == 0u) {
        g_cb.stats[EAPTLS_STAT_INVALID_PACKETS]++;
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = EAPTLS_ERR_INVALID_PACKET;
        return g_cb.last_action;
    }

    err = eaptls_parse_packet_header(rx_pkt_len);
    if (err != EAPTLS_OK) {
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = err;
        return g_cb.last_action;
    }

    /* Duplicate Request ID handling (eaptls.c:4963) */
    if (g_parsed.code == EAPCODE_REQUEST) {
        if (g_cb.b_id == g_parsed.id && g_cb.state != EAPTLS_STATE_INITIAL) {
            g_cb.stats[EAPTLS_STAT_TX_RETRIES]++;
            g_cb.b_code = EAPCODE_RESPONSE;
            err = eaptls_build_packet(max_tx_pkt_len);
            g_cb.last_err = err;
            g_cb.last_action = (err == EAPTLS_OK) ? EAPACTION_SEND : EAPACTION_NO_ACTION;
            return g_cb.last_action;
        }
        if ((g_parsed.flags & EAPTLS_PACKET_FLAG_TLS_START) != 0u) {
            /* Server wants to renegotiate (eaptls.c:4984) */
            (void)eaptls_reset();
            g_cb.stats[EAPTLS_STAT_TLS_STARTS]++;
        }
    }

    /* Server moved on to a new ID, so our last outbound chunk arrived. */
    (void)eaptls_commit_blob_out_ack();

    switch (g_cb.state) {
    case EAPTLS_STATE_INITIAL:
    case EAPTLS_STATE_SENT_HELLO:
    case EAPTLS_STATE_SENT_FINISHED:
        if (g_parsed.code != EAPCODE_REQUEST) {
            g_cb.last_action = EAPACTION_NO_ACTION;
            g_cb.last_err = EAPTLS_ERR_INVALID_CODE;
            return g_cb.last_action;
        }

        if (g_cb.cb_blob_out != 0u) {
            if (g_parsed.pkt_len == EAPTLS_PACKET_HDR_LEN) {
                /* Server requested next fragment with an empty Request. */
                g_cb.b_id = g_parsed.id;
                g_cb.b_code = EAPCODE_RESPONSE;
                err = eaptls_build_packet(max_tx_pkt_len);
                g_cb.last_err = err;
                g_cb.last_action = (err == EAPTLS_OK) ? EAPACTION_SEND : EAPACTION_NO_ACTION;
                return g_cb.last_action;
            }
            g_cb.cb_blob_out = 0u;
            g_cb.blob_out_offset = 0u;
            g_cb.blob_out_offset_new = 0u;
        }

        if ((g_parsed.flags & EAPTLS_PACKET_FLAG_TLS_START) != 0u &&
            g_parsed.payload_len == 0u) {
            g_cb.needs_host_tls = 1u;
            g_cb.state = EAPTLS_STATE_SENT_HELLO;
        } else {
            err = eaptls_recv_fragment(rx_pkt_len);
            if (err != EAPTLS_OK) {
                g_cb.last_action = EAPACTION_NO_ACTION;
                g_cb.last_err = err;
                return g_cb.last_action;
            }
        }

        if (g_cb.state == EAPTLS_STATE_WAIT_FOR_USER_OK) {
            g_cb.b_next_id = g_parsed.id;
            g_cb.last_action = EAPACTION_NO_ACTION;
            g_cb.last_err = EAPTLS_OK;
            return g_cb.last_action;
        }

        g_cb.b_id = g_parsed.id;
        g_cb.b_code = EAPCODE_RESPONSE;
        err = eaptls_build_packet(max_tx_pkt_len);
        g_cb.last_err = err;
        g_cb.last_action = (err == EAPTLS_OK) ? EAPACTION_SEND : EAPACTION_NO_ACTION;
        return g_cb.last_action;

    case EAPTLS_STATE_RECD_FINISHED:
        if (g_parsed.code == EAPCODE_SUCCESS) {
            g_cb.flags |= EAPTLSCB_FLAG_SUCCESS;
            g_cb.auth_result_code = NO_ERROR_CODE;
            g_cb.state = EAPTLS_STATE_RECD_RESULT;
            g_cb.last_action = EAPACTION_DONE;
            g_cb.last_err = EAPTLS_OK;
            return g_cb.last_action;
        }
        if (g_parsed.code == EAPCODE_FAILURE) {
            g_cb.flags &= ~EAPTLSCB_FLAG_SUCCESS;
            if (g_cb.auth_result_code == NO_ERROR_CODE) {
                g_cb.auth_result_code = E_FAIL_CODE;
            }
            g_cb.state = EAPTLS_STATE_RECD_RESULT;
            g_cb.last_action = EAPACTION_DONE;
            g_cb.last_err = EAPTLS_OK;
            return g_cb.last_action;
        }
        /* eaptls.c:5235 PEAP treats incoming Request after finished as result. */
        if (g_parsed.code == EAPCODE_REQUEST &&
            (g_cb.flags & EAPTLSCB_FLAG_EXECUTING_PEAP) != 0u) {
            g_cb.state = EAPTLS_STATE_RECD_RESULT;
            g_cb.last_action = EAPACTION_DONE;
            g_cb.last_err = EAPTLS_OK;
            return g_cb.last_action;
        }
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = EAPTLS_ERR_INVALID_CODE;
        return g_cb.last_action;

    default:
        g_cb.last_action = EAPACTION_NO_ACTION;
        g_cb.last_err = EAPTLS_ERR_BAD_STATE;
        return g_cb.last_action;
    }
}
