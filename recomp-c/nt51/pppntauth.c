/*
 * NT 5.1 PPP NT Authentication provider helpers (standalone C -> WASM).
 *
 * Ported from Windows XP SP1 source tree:
 *   net/rras/ras/ppp/auth/nt/ntauth.h
 *   net/rras/ras/ppp/auth/nt/ntauth.c
 *   net/rras/ras/ppp/auth/nt/rasauth.def
 *   net/published/idlole/iaspolcy.idl
 *   public/sdk/inc/raseapif.h
 *   public/sdk/inc/raserror.h
 *   public/sdk/inc/mprerror.h
 *   public/sdk/inc/winerror.h
 *
 * Freestanding: zero libc imports, static buffers only (64 KiB wasm stack),
 * explicit byte loops (no memcpy/memset lowering), 32-bit math only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / RAS / MPR error codes ---- */
#define NO_ERROR                            0u
#define ERROR_NOT_ENOUGH_MEMORY             8u      /* winerror.h */
#define ERROR_INVALID_PARAMETER             87u     /* winerror.h */

#define RASBASE                             600u    /* raserror.h */
#define ERROR_ACCT_DISABLED                 (RASBASE + 47u)   /* 647 */
#define ERROR_NO_DIALIN_PERMISSION          (RASBASE + 49u)   /* 649 */
#define ERROR_AUTHENTICATION_FAILURE        (RASBASE + 91u)   /* 691 */
#define ERROR_ACCT_EXPIRED                  (RASBASE + 108u)  /* 708 */
#define ERROR_CHANGING_PASSWORD             (RASBASE + 109u)  /* 709 */

#define ROUTEBASE                           900u    /* mprerror.h */
#define ERROR_AUTH_SERVER_TIMEOUT           (ROUTEBASE + 30u) /* 930 */
#define ERROR_DIALIN_HOURS_RESTRICTION      (ROUTEBASE + 40u) /* 940 */
#define ERROR_ALLOWED_PORT_TYPE_RESTRICTION (ROUTEBASE + 41u) /* 941 */
#define ERROR_AUTH_PROTOCOL_RESTRICTION     (ROUTEBASE + 42u) /* 942 */

/* ---- Constants from net/rras/ras/ppp/auth/nt/ntauth.h ---- */
#define NTAUTH_MAX_CHARS_UNAUTH_USER        100u    /* MaxCharsUnauthUser_c */
#define NTAUTH_INVALID_TRACEID              0xFFFFFFFFu
#define NTAUTH_TRACE_MASK                   0x00010000u /* TRACE_NTAUTH base */

/* RAS_IAS_REQUEST_TYPE (ntauth.h) */
#define RAS_IAS_START_ACCOUNTING            0u
#define RAS_IAS_STOP_ACCOUNTING             1u
#define RAS_IAS_INTERIM_ACCOUNTING          2u
#define RAS_IAS_ACCOUNTING_ON               3u
#define RAS_IAS_ACCOUNTING_OFF              4u
#define RAS_IAS_ACCESS_REQUEST              5u

/* ---- Constants from net/published/idlole/iaspolcy.idl ---- */
/* IASREASON */
#define IAS_SUCCESS                         0x00u
#define IAS_INTERNAL_ERROR                  0x01u
#define IAS_ACCESS_DENIED                   0x02u
#define IAS_MALFORMED_REQUEST               0x03u
#define IAS_GLOBAL_CATALOG_UNAVAILABLE      0x04u
#define IAS_DOMAIN_UNAVAILABLE              0x05u
#define IAS_SERVER_UNAVAILABLE              0x06u
#define IAS_NO_SUCH_DOMAIN                  0x07u
#define IAS_NO_SUCH_USER                    0x08u
#define IAS_AUTH_FAILURE                    0x10u
#define IAS_CHANGE_PASSWORD_FAILURE         0x11u
#define IAS_UNSUPPORTED_AUTH_TYPE           0x12u
#define IAS_NO_CLEARTEXT_PASSWORD           0x13u
#define IAS_LM_NOT_ALLOWED                  0x14u
#define IAS_LOCAL_USERS_ONLY                0x20u
#define IAS_PASSWORD_MUST_CHANGE            0x21u
#define IAS_ACCOUNT_DISABLED                0x22u
#define IAS_ACCOUNT_EXPIRED                 0x23u
#define IAS_ACCOUNT_LOCKED_OUT              0x24u
#define IAS_INVALID_LOGON_HOURS             0x25u
#define IAS_ACCOUNT_RESTRICTION             0x26u
#define IAS_NO_POLICY_MATCH                 0x30u
#define IAS_NO_CONN_REQ_POLICY_MATCH        0x31u
#define IAS_DIALIN_LOCKED_OUT               0x40u
#define IAS_DIALIN_DISABLED                 0x41u
#define IAS_INVALID_AUTH_TYPE               0x42u
#define IAS_INVALID_CALLING_STATION         0x43u
#define IAS_INVALID_DIALIN_HOURS            0x44u
#define IAS_INVALID_CALLED_STATION          0x45u
#define IAS_INVALID_PORT_TYPE               0x46u
#define IAS_DIALIN_RESTRICTION              0x47u
#define IAS_CPW_NOT_ALLOWED                 0x48u
#define IAS_INVALID_CERT_EKU                0x49u
#define IAS_NO_RECORD                       0x50u
#define IAS_SESSION_TIMEOUT                 0x60u
#define IAS_UNEXPECTED_REQUEST              0x61u
#define IAS_PROXY_REJECT                    0x70u
#define IAS_PROXY_UNKNOWN_GROUP             0x71u
#define IAS_PROXY_UNKNOWN_SERVER            0x72u
#define IAS_PROXY_PACKET_TOO_LONG           0x73u
#define IAS_PROXY_SEND_ERROR                0x74u
#define IAS_PROXY_TIMEOUT                   0x75u
#define IAS_PROXY_MALFORMED_RESPONSE        0x76u

/* IASTYPE */
#define IASTYPE_INVALID                     0u
#define IASTYPE_BOOLEAN                     1u
#define IASTYPE_INTEGER                     2u
#define IASTYPE_ENUM                        3u
#define IASTYPE_INET_ADDR                   4u
#define IASTYPE_STRING                      5u
#define IASTYPE_OCTET_STRING                6u
#define IASTYPE_UTC_TIME                    7u
#define IASTYPE_PROV_SPECIFIC               8u

/* IASREQUEST */
#define IAS_REQUEST_ACCESS_REQUEST          0u
#define IAS_REQUEST_ACCOUNTING              1u
#define IAS_REQUEST_CHALLENGE_RESPONSE      2u
#define IAS_REQUEST_NAS_STATE               3u
#define IAS_REQUEST_PROXY_PACKET            999u

/* IASRESPONSE */
#define IAS_RESPONSE_INVALID                0u
#define IAS_RESPONSE_ACCESS_ACCEPT          1u
#define IAS_RESPONSE_ACCESS_REJECT          2u
#define IAS_RESPONSE_ACCESS_CHALLENGE       3u
#define IAS_RESPONSE_ACCOUNTING             4u
#define IAS_RESPONSE_DISCARD_PACKET         5u
#define IAS_RESPONSE_FORWARD_PACKET         999u

/* IASPROTOCOL */
#define IAS_PROTOCOL_RAS                    5u

/* ---- Internal IAS attribute IDs inserted by ntauth.c ---- */
#define IAS_ATTR_CLIENT_IP_ADDRESS          4108u
#define IAS_ATTR_CLIENT_FRIENDLY_NAME       4128u

/* Vendor / MS-CHAP / ARAP constants checked in IASSendReceiveAttributes */
#define NTAUTH_VENDOR_MICROSOFT             311u
#define NTAUTH_FRAMED_PROTOCOL_ARAP         3u
#define NTAUTH_MSCHAP_VSA_RESPONSE          1u
#define NTAUTH_MSCHAP_VSA_CPW1              3u
#define NTAUTH_MSCHAP_VSA_CPW2              4u

/* Acct-Status-Type values (ntauth.c) */
#define ACCT_STATUS_START                   1u
#define ACCT_STATUS_STOP                    2u
#define ACCT_STATUS_INTERIM                 3u
#define ACCT_STATUS_ACCOUNTING_ON           7u
#define ACCT_STATUS_ACCOUNTING_OFF          8u

/* ---- RAS_AUTH_ATTRIBUTE_TYPE subset (public/sdk/inc/raseapif.h) ---- */
#define RAAT_MINIMUM                        0u
#define RAAT_USER_NAME                      1u
#define RAAT_USER_PASSWORD                  2u
#define RAAT_MD5_CHAP_PASSWORD              3u
#define RAAT_NAS_IP_ADDRESS                 4u
#define RAAT_NAS_PORT                       5u
#define RAAT_SERVICE_TYPE                   6u
#define RAAT_FRAMED_PROTOCOL                7u
#define RAAT_FRAMED_IP_ADDRESS              8u
#define RAAT_FRAMED_IP_NETMASK              9u
#define RAAT_FRAMED_ROUTING                 10u
#define RAAT_FILTER_ID                      11u
#define RAAT_FRAMED_MTU                     12u
#define RAAT_FRAMED_COMPRESSION             13u
#define RAAT_LOGIN_IP_HOST                  14u
#define RAAT_LOGIN_SERVICE                  15u
#define RAAT_LOGIN_TCP_PORT                 16u
#define RAAT_REPLY_MESSAGE                  18u
#define RAAT_CALLBACK_NUMBER                19u
#define RAAT_CALLBACK_ID                    20u
#define RAAT_FRAMED_ROUTE                   22u
#define RAAT_FRAMED_IPX_NETWORK             23u
#define RAAT_VENDOR_SPECIFIC                26u
#define RAAT_SESSION_TIMEOUT                27u
#define RAAT_IDLE_TIMEOUT                   28u
#define RAAT_TERMINATION_ACTION             29u
#define RAAT_CALLED_STATION_ID              30u
#define RAAT_CALLING_STATION_ID             31u
#define RAAT_NAS_IDENTIFIER                 32u
#define RAAT_FRAMED_APPLETALK_LINK          37u
#define RAAT_FRAMED_APPLETALK_NETWORK       38u
#define RAAT_ACCT_STATUS_TYPE               40u
#define RAAT_ACCT_DELAY_TIME                41u
#define RAAT_ACCT_INPUT_OCTETS              42u
#define RAAT_ACCT_OUTPUT_OCTETS             43u
#define RAAT_ACCT_SESSION_ID                44u
#define RAAT_ACCT_AUTHENTIC                 45u
#define RAAT_ACCT_SESSION_TIME              46u
#define RAAT_ACCT_INPUT_PACKETS             47u
#define RAAT_ACCT_OUTPUT_PACKETS            48u
#define RAAT_ACCT_TERMINATE_CAUSE           49u
#define RAAT_ACCT_LINK_COUNT                51u
#define RAAT_ACCT_EVENT_TIMESTAMP           55u
#define RAAT_NAS_PORT_TYPE                  61u
#define RAAT_PORT_LIMIT                     62u
#define RAAT_TUNNEL_TYPE                    64u
#define RAAT_TUNNEL_MEDIUM_TYPE             65u
#define RAAT_ARAP_PASSWORD                  70u
#define RAAT_ARAP_ZONE_ACCESS               72u
#define RAAT_ARAP_SECURITY                  73u
#define RAAT_PASSWORD_RETRY                 75u
#define RAAT_PROMPT                         76u
#define RAAT_EAP_MESSAGE                    79u

/* ARAP VSA attribute ids (raseapif.h) */
#define RAAT_ARAP_OLD_PASSWORD              19u
#define RAAT_ARAP_NEW_PASSWORD              20u
#define RAAT_ARAP_PASSWORD_CHANGE_REASON    21u
#define RAAT_ARAP_CHALLENGE                 33u

/* ---- Session info presence bitmask ---- */
#define SESS_HAS_USERNAME                   0x0001u
#define SESS_HAS_FRAMED_IP                  0x0002u
#define SESS_HAS_FRAMED_NETMASK             0x0004u
#define SESS_HAS_NAS_IP                     0x0008u
#define SESS_HAS_SERVICE_TYPE               0x0010u
#define SESS_HAS_FRAMED_PROTOCOL            0x0020u
#define SESS_HAS_SESSION_TIMEOUT            0x0040u
#define SESS_HAS_IDLE_TIMEOUT               0x0080u
#define SESS_HAS_PORT_LIMIT                 0x0100u
#define SESS_HAS_CALLBACK_NUMBER            0x0200u
#define SESS_HAS_ACCT_STATUS_TYPE           0x0400u
#define SESS_HAS_ACCT_TERM_CAUSE            0x0800u
#define SESS_HAS_CALLING_STATION            0x1000u
#define SESS_HAS_NAS_IDENTIFIER             0x2000u

/* ---- Stat IDs for ntauth_get_stat ---- */
#define STAT_AUTH_REQUESTS                  0u
#define STAT_ACCT_START                     1u
#define STAT_ACCT_STOP                      2u
#define STAT_ACCT_INTERIM                   3u
#define STAT_ACCT_ON                        4u
#define STAT_ACCT_OFF                       5u
#define STAT_ACCESS_ACCEPT                  6u
#define STAT_ACCESS_REJECT                  7u
#define STAT_ACCESS_CHALLENGE               8u
#define STAT_DISCARD_PACKET                 9u
#define STAT_PROMOTED_ACCESS_REQ            10u
#define STAT_ATTRS_PROCESSED                11u
#define STAT_LAST_FAILURE_REASON            12u
#define STAT_LAST_RESULT_CODE               13u
#define STAT_LAST_IAS_REQUEST               14u
#define STAT_COUNT                          15u

/* ---- Static module state (keeps 64 KiB wasm stack untouched) ---- */
#define NTAUTH_SCRATCH_SIZE                 4096u
#define NTAUTH_MAX_NAME_LEN                 128u

static uint32_t g_fInitialized = 0u;
static uint32_t g_fAcctInitialized = 0u;
static uint32_t g_dwTraceIdNt = NTAUTH_INVALID_TRACEID;
static uint32_t g_LoggingLevel = 0u;
static uint8_t  g_aszUnauthenticatedUser[NTAUTH_MAX_CHARS_UNAUTH_USER + 1u];

static uint8_t  g_scratch[NTAUTH_SCRATCH_SIZE];
static uint32_t g_scratch_len = 0u;

static uint32_t g_stats[STAT_COUNT];

/* Extracted session state */
static uint32_t g_sess_flags = 0u;
static uint32_t g_sess_framed_ip = 0u;
static uint32_t g_sess_framed_netmask = 0u;
static uint32_t g_sess_nas_ip = 0u;
static uint32_t g_sess_service_type = 0u;
static uint32_t g_sess_framed_protocol = 0u;
static uint32_t g_sess_session_timeout = 0u;
static uint32_t g_sess_idle_timeout = 0u;
static uint32_t g_sess_port_limit = 0u;
static uint32_t g_sess_acct_status_type = 0u;
static uint32_t g_sess_acct_term_cause = 0u;
static uint8_t  g_sess_username[NTAUTH_MAX_NAME_LEN];
static uint32_t g_sess_username_len = 0u;
static uint8_t  g_sess_callback[NTAUTH_MAX_NAME_LEN];
static uint32_t g_sess_callback_len = 0u;

/* ---- Internal freestanding byte helpers (no libc memcpy/memset) ---- */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0])
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* Matches WireToHostFormat32 (big-endian wire format) used in ntauth.c for vendor ID 311. */
static uint32_t read_u32_be(const uint8_t *p) {
    return ((uint32_t)p[0] << 24)
         | ((uint32_t)p[1] << 16)
         | ((uint32_t)p[2] << 8)
         | ((uint32_t)p[3]);
}

static uint32_t buf_append_tlv(uint8_t *out, uint32_t out_cap, uint32_t pos,
                               uint32_t raa_type, const uint8_t *data, uint32_t len) {
    if (pos > out_cap || (out_cap - pos) < 8u) {
        return 0xFFFFFFFFu;
    }
    if ((out_cap - pos - 8u) < len) {
        return 0xFFFFFFFFu;
    }
    write_u32_le(out + pos, raa_type);
    write_u32_le(out + pos + 4u, len);
    if (len > 0u && data != 0) {
        copy_bytes(out + pos + 8u, data, len);
    }
    return pos + 8u + len;
}

/* ---- Provider lifecycle and configuration (ntauth.c) ---- */

WASM_EXPORT void ntauth_reset(void) {
    uint32_t i;
    g_fInitialized = 0u;
    g_fAcctInitialized = 0u;
    g_dwTraceIdNt = NTAUTH_INVALID_TRACEID;
    g_LoggingLevel = 0u;
    zero_bytes(g_aszUnauthenticatedUser, NTAUTH_MAX_CHARS_UNAUTH_USER + 1u);
    zero_bytes(g_scratch, NTAUTH_SCRATCH_SIZE);
    g_scratch_len = 0u;
    for (i = 0u; i < STAT_COUNT; i++) {
        g_stats[i] = 0u;
    }
    g_sess_flags = 0u;
    g_sess_framed_ip = 0u;
    g_sess_framed_netmask = 0u;
    g_sess_nas_ip = 0u;
    g_sess_service_type = 0u;
    g_sess_framed_protocol = 0u;
    g_sess_session_timeout = 0u;
    g_sess_idle_timeout = 0u;
    g_sess_port_limit = 0u;
    g_sess_acct_status_type = 0u;
    g_sess_acct_term_cause = 0u;
    zero_bytes(g_sess_username, NTAUTH_MAX_NAME_LEN);
    g_sess_username_len = 0u;
    zero_bytes(g_sess_callback, NTAUTH_MAX_NAME_LEN);
    g_sess_callback_len = 0u;
}

/* RasAuthProviderInitialize (ntauth.c) */
WASM_EXPORT uint32_t ntauth_provider_init(uint32_t logging_level) {
    if (g_fInitialized) {
        return NO_ERROR;
    }
    g_dwTraceIdNt = 1u;
    g_LoggingLevel = logging_level;
    g_fInitialized = 1u;
    return NO_ERROR;
}

/* RasAuthProviderTerminate (ntauth.c) */
WASM_EXPORT uint32_t ntauth_provider_terminate(void) {
    if (!g_fInitialized) {
        return NO_ERROR;
    }
    g_fInitialized = 0u;
    g_dwTraceIdNt = NTAUTH_INVALID_TRACEID;
    return NO_ERROR;
}

/* RasAcctProviderInitialize (ntauth.c) */
WASM_EXPORT uint32_t ntauth_acct_init(uint32_t logging_level) {
    uint32_t rc = ntauth_provider_init(logging_level);
    if (rc != NO_ERROR) {
        return rc;
    }
    if (!g_fAcctInitialized) {
        g_fAcctInitialized = 1u;
        g_stats[STAT_ACCT_ON]++;
    }
    g_LoggingLevel = logging_level;
    return NO_ERROR;
}

/* RasAcctProviderTerminate (ntauth.c) */
WASM_EXPORT uint32_t ntauth_acct_terminate(void) {
    if (g_fAcctInitialized) {
        g_fAcctInitialized = 0u;
        g_stats[STAT_ACCT_OFF]++;
    }
    return ntauth_provider_terminate();
}

/* RasAuthConfigChangeNotification (ntauth.c) */
WASM_EXPORT uint32_t ntauth_config_change(uint32_t logging_level) {
    g_LoggingLevel = logging_level;
    return NO_ERROR;
}

/* RasAcctConfigChangeNotification (ntauth.c) */
WASM_EXPORT uint32_t ntauth_acct_config_change(uint32_t logging_level) {
    g_LoggingLevel = logging_level;
    return NO_ERROR;
}

WASM_EXPORT uint32_t ntauth_is_initialized(void) {
    return g_fInitialized;
}

WASM_EXPORT uint32_t ntauth_is_acct_initialized(void) {
    return g_fAcctInitialized;
}

WASM_EXPORT uint32_t ntauth_get_logging_level(void) {
    return g_LoggingLevel;
}

/* NtAuthLogWarning macro (ntauth.h): logs only when g_LoggingLevel > 1 */
WASM_EXPORT uint32_t ntauth_should_log_warning(uint32_t logging_level) {
    return (logging_level > 1u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ntauth_set_unauth_user(const uint8_t *ptr, uint32_t len) {
    uint32_t n;
    if (ptr == 0 && len > 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    n = (len > NTAUTH_MAX_CHARS_UNAUTH_USER) ? NTAUTH_MAX_CHARS_UNAUTH_USER : len;
    if (n > 0u) {
        copy_bytes(g_aszUnauthenticatedUser, ptr, n);
    }
    g_aszUnauthenticatedUser[n] = 0u;
    return n;
}

WASM_EXPORT uint32_t ntauth_get_unauth_user(uint8_t *out, uint32_t out_cap) {
    uint32_t n = 0u;
    while (n < NTAUTH_MAX_CHARS_UNAUTH_USER && g_aszUnauthenticatedUser[n] != 0u) {
        n++;
    }
    if (out != 0 && out_cap > 0u) {
        uint32_t copy_n = (n < out_cap) ? n : out_cap;
        copy_bytes(out, g_aszUnauthenticatedUser, copy_n);
        return copy_n;
    }
    return n;
}

/* ---- Core NT auth mapping functions (ntauth.c) ---- */

/* Exact port of MapIasRetCodeToRasError (ntauth.c) */
WASM_EXPORT uint32_t ntauth_map_ias_retcode_to_ras_error(uint32_t failure_reason) {
    switch (failure_reason) {
        case IAS_CHANGE_PASSWORD_FAILURE:
            return ERROR_CHANGING_PASSWORD;
        case IAS_ACCOUNT_DISABLED:
            return ERROR_ACCT_DISABLED;
        case IAS_ACCOUNT_EXPIRED:
            return ERROR_ACCT_EXPIRED;
        case IAS_INVALID_LOGON_HOURS:
        case IAS_INVALID_DIALIN_HOURS:
            return ERROR_DIALIN_HOURS_RESTRICTION;
        case IAS_DIALIN_DISABLED:
            return ERROR_NO_DIALIN_PERMISSION;
        case IAS_SESSION_TIMEOUT:
            return ERROR_AUTH_SERVER_TIMEOUT;
        case IAS_INVALID_PORT_TYPE:
            return ERROR_ALLOWED_PORT_TYPE_RESTRICTION;
        case IAS_INVALID_AUTH_TYPE:
            return ERROR_AUTH_PROTOCOL_RESTRICTION;
        default:
            return ERROR_AUTHENTICATION_FAILURE;
    }
}

/* Maps RAS_IAS_REQUEST_TYPE to IASREQUEST (ntauth.c) */
WASM_EXPORT uint32_t ntauth_request_type_to_ias_request(uint32_t req_type) {
    switch (req_type) {
        case RAS_IAS_START_ACCOUNTING:
        case RAS_IAS_STOP_ACCOUNTING:
        case RAS_IAS_INTERIM_ACCOUNTING:
        case RAS_IAS_ACCOUNTING_ON:
        case RAS_IAS_ACCOUNTING_OFF:
            return IAS_REQUEST_ACCOUNTING;
        case RAS_IAS_ACCESS_REQUEST:
            return IAS_REQUEST_ACCESS_REQUEST;
        default:
            return 0xFFFFFFFFu;
    }
}

/* Maps RAS_IAS_* accounting request to Acct-Status-Type (ntauth.c) */
WASM_EXPORT uint32_t ntauth_acct_request_to_status_type(uint32_t req_type) {
    switch (req_type) {
        case RAS_IAS_START_ACCOUNTING:
            return ACCT_STATUS_START;
        case RAS_IAS_STOP_ACCOUNTING:
            return ACCT_STATUS_STOP;
        case RAS_IAS_INTERIM_ACCOUNTING:
            return ACCT_STATUS_INTERIM;
        case RAS_IAS_ACCOUNTING_ON:
            return ACCT_STATUS_ACCOUNTING_ON;
        case RAS_IAS_ACCOUNTING_OFF:
            return ACCT_STATUS_ACCOUNTING_OFF;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t ntauth_validate_acct_status_type(uint32_t status_type) {
    switch (status_type) {
        case ACCT_STATUS_START:
        case ACCT_STATUS_STOP:
        case ACCT_STATUS_INTERIM:
        case ACCT_STATUS_ACCOUNTING_ON:
        case ACCT_STATUS_ACCOUNTING_OFF:
            return 1u;
        default:
            return 0u;
    }
}

/*
 * Exact attribute type -> IASTYPE classification from IASSendReceiveAttributes
 * (net/rras/ras/ppp/auth/nt/ntauth.c).
 */
WASM_EXPORT uint32_t ntauth_classify_attr_ias_type(uint32_t raa_type) {
    switch (raa_type) {
        case RAAT_NAS_PORT:
        case RAAT_SERVICE_TYPE:
        case RAAT_FRAMED_PROTOCOL:
        case RAAT_FRAMED_ROUTING:
        case RAAT_FRAMED_MTU:
        case RAAT_FRAMED_COMPRESSION:
        case RAAT_LOGIN_IP_HOST:
        case RAAT_LOGIN_SERVICE:
        case RAAT_LOGIN_TCP_PORT:
        case RAAT_FRAMED_IPX_NETWORK:
        case RAAT_SESSION_TIMEOUT:
        case RAAT_IDLE_TIMEOUT:
        case RAAT_TERMINATION_ACTION:
        case RAAT_FRAMED_APPLETALK_LINK:
        case RAAT_FRAMED_APPLETALK_NETWORK:
        case RAAT_NAS_PORT_TYPE:
        case RAAT_PORT_LIMIT:
        case RAAT_TUNNEL_TYPE:
        case RAAT_TUNNEL_MEDIUM_TYPE:
        case RAAT_ACCT_STATUS_TYPE:
        case RAAT_ACCT_DELAY_TIME:
        case RAAT_ACCT_INPUT_OCTETS:
        case RAAT_ACCT_OUTPUT_OCTETS:
        case RAAT_ACCT_AUTHENTIC:
        case RAAT_ACCT_SESSION_TIME:
        case RAAT_ACCT_INPUT_PACKETS:
        case RAAT_ACCT_OUTPUT_PACKETS:
        case RAAT_ACCT_TERMINATE_CAUSE:
        case RAAT_ACCT_LINK_COUNT:
        case RAAT_FRAMED_IP_NETMASK:
        case RAAT_PROMPT:
        case RAAT_PASSWORD_RETRY:
        case RAAT_ARAP_ZONE_ACCESS:
        case RAAT_ARAP_SECURITY:
        case RAAT_ACCT_EVENT_TIMESTAMP:
            return IASTYPE_INTEGER;

        case RAAT_NAS_IP_ADDRESS:
        case RAAT_FRAMED_IP_ADDRESS:
            return IASTYPE_INET_ADDR;

        default:
            return IASTYPE_OCTET_STRING;
    }
}

/*
 * Checks whether an attribute carries a password that forces
 * IAS_REQUEST_ACCESS_REQUEST (ntauth.c IASSendReceiveAttributes).
 */
WASM_EXPORT uint32_t ntauth_is_password_attr(uint32_t raa_type,
                                             const uint8_t *val,
                                             uint32_t len) {
    switch (raa_type) {
        case RAAT_USER_PASSWORD:
        case RAAT_MD5_CHAP_PASSWORD:
        case RAAT_ARAP_PASSWORD:
        case RAAT_EAP_MESSAGE:
            return 1u;

        case RAAT_VENDOR_SPECIFIC:
            if (val != 0 && len >= 8u) {
                if (read_u32_be(val) == NTAUTH_VENDOR_MICROSOFT) {
                    uint32_t vtype = (uint32_t)val[4];
                    switch (vtype) {
                        case NTAUTH_MSCHAP_VSA_RESPONSE:
                        case NTAUTH_MSCHAP_VSA_CPW1:
                        case NTAUTH_MSCHAP_VSA_CPW2:
                        case RAAT_ARAP_OLD_PASSWORD:
                        case RAAT_ARAP_NEW_PASSWORD:
                            return 1u;
                        default:
                            break;
                    }
                }
            }
            return 0u;

        default:
            return 0u;
    }
}

/* Matches lFailureReason + 0x1000 insertion string code in ntauth.c */
WASM_EXPORT uint32_t ntauth_format_failure_insertion_code(uint32_t failure_reason) {
    return failure_reason + 0x1000u;
}

/*
 * Exact port of the IASRESPONSE validation switch in IASSendReceiveAttributes
 * (net/rras/ras/ppp/auth/nt/ntauth.c).
 * Writes *out_result_code and returns dwRetCode.
 */
WASM_EXPORT uint32_t ntauth_validate_ias_response(uint32_t ias_response,
                                                  uint32_t failure_reason,
                                                  uint32_t *out_result_code) {
    uint32_t result_code = ERROR_AUTHENTICATION_FAILURE;
    uint32_t ret_code = NO_ERROR;

    g_stats[STAT_LAST_FAILURE_REASON] = failure_reason;

    switch (ias_response) {
        case IAS_RESPONSE_ACCESS_ACCEPT:
            result_code = NO_ERROR;
            g_stats[STAT_ACCESS_ACCEPT]++;
            break;

        case IAS_RESPONSE_ACCESS_CHALLENGE:
            result_code = NO_ERROR;
            g_stats[STAT_ACCESS_CHALLENGE]++;
            break;

        case IAS_RESPONSE_DISCARD_PACKET:
            result_code = ERROR_AUTH_SERVER_TIMEOUT;
            ret_code = ERROR_AUTH_SERVER_TIMEOUT;
            g_stats[STAT_DISCARD_PACKET]++;
            break;

        case IAS_RESPONSE_ACCESS_REJECT:
            result_code = ntauth_map_ias_retcode_to_ras_error(failure_reason);
            g_stats[STAT_ACCESS_REJECT]++;
            break;

        default:
            result_code = ERROR_AUTHENTICATION_FAILURE;
            break;
    }

    g_stats[STAT_LAST_RESULT_CODE] = result_code;
    if (out_result_code != 0) {
        *out_result_code = result_code;
    }
    return ret_code;
}

/* ---- Standalone TLV RAS_AUTH_ATTRIBUTE buffer helpers ----
 * Format: sequence of [u32 type_le][u32 len_le][len bytes payload].
 * Terminated by type == RAAT_MINIMUM (0).
 */

WASM_EXPORT uint32_t ntauth_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t ntauth_get_scratch_size(void) {
    return NTAUTH_SCRATCH_SIZE;
}

WASM_EXPORT void ntauth_attr_buf_clear(void) {
    zero_bytes(g_scratch, NTAUTH_SCRATCH_SIZE);
    g_scratch_len = 0u;
}

WASM_EXPORT uint32_t ntauth_attr_buf_get_len(void) {
    return g_scratch_len;
}

WASM_EXPORT uint32_t ntauth_attr_buf_add_u32(uint32_t raa_type, uint32_t value) {
    uint8_t tmp[4];
    uint32_t next;
    if (raa_type == RAAT_MINIMUM) {
        return ERROR_INVALID_PARAMETER;
    }
    write_u32_le(tmp, value);
    next = buf_append_tlv(g_scratch, NTAUTH_SCRATCH_SIZE, g_scratch_len, raa_type, tmp, 4u);
    if (next == 0xFFFFFFFFu) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    g_scratch_len = next;
    return NO_ERROR;
}

WASM_EXPORT uint32_t ntauth_attr_buf_add_bytes(uint32_t raa_type,
                                               const uint8_t *data,
                                               uint32_t len) {
    uint32_t next;
    if (raa_type == RAAT_MINIMUM) {
        return ERROR_INVALID_PARAMETER;
    }
    if (len > 0u && data == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    next = buf_append_tlv(g_scratch, NTAUTH_SCRATCH_SIZE, g_scratch_len, raa_type, data, len);
    if (next == 0xFFFFFFFFu) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    g_scratch_len = next;
    return NO_ERROR;
}

WASM_EXPORT uint32_t ntauth_attr_buf_count(const uint8_t *buf, uint32_t buf_len) {
    uint32_t pos = 0u;
    uint32_t count = 0u;
    if (buf == 0) {
        return 0u;
    }
    while (pos <= buf_len && (buf_len - pos) >= 8u) {
        uint32_t t = read_u32_le(buf + pos);
        uint32_t l = read_u32_le(buf + pos + 4u);
        if (t == RAAT_MINIMUM) {
            break;
        }
        if ((buf_len - pos - 8u) < l) {
            break;
        }
        count++;
        pos += 8u + l;
    }
    return count;
}

WASM_EXPORT uint32_t ntauth_attr_buf_find(const uint8_t *buf, uint32_t buf_len,
                                          uint32_t raa_type,
                                          uint32_t *out_offset,
                                          uint32_t *out_len) {
    uint32_t pos = 0u;
    if (buf == 0) {
        return 0u;
    }
    while (pos <= buf_len && (buf_len - pos) >= 8u) {
        uint32_t t = read_u32_le(buf + pos);
        uint32_t l = read_u32_le(buf + pos + 4u);
        if (t == RAAT_MINIMUM) {
            break;
        }
        if ((buf_len - pos - 8u) < l) {
            break;
        }
        if (t == raa_type) {
            if (out_offset != 0) {
                *out_offset = pos + 8u;
            }
            if (out_len != 0) {
                *out_len = l;
            }
            return 1u;
        }
        pos += 8u + l;
    }
    return 0u;
}

WASM_EXPORT uint32_t ntauth_attr_buf_get_u32(const uint8_t *buf, uint32_t buf_len,
                                             uint32_t raa_type,
                                             uint32_t *out_val) {
    uint32_t off = 0u;
    uint32_t len = 0u;
    if (!ntauth_attr_buf_find(buf, buf_len, raa_type, &off, &len)) {
        return 0u;
    }
    if (len < 4u) {
        return 0u;
    }
    if (out_val != 0) {
        *out_val = read_u32_le(buf + off);
    }
    return 1u;
}

/*
 * Builds the IAS request attribute buffer from input RAS_AUTH_ATTRIBUTE TLVs,
 * implementing the exact promotion and synthetic attribute rules in
 * IASSendReceiveAttributes (ntauth.c):
 *   - Promotes accounting request to IAS_REQUEST_ACCESS_REQUEST if ARAP
 *     (raatFramedProtocol == 3) or any password / MS-CHAP VSA attribute appears.
 *   - Appends raatAcctStatusType for IAS_REQUEST_ACCOUNTING requests.
 *   - Appends Client-IP-Address (4108) when raatNASIPAddress != 0.
 *   - Appends Client-Friendly-Name (4128) when raatNASIdentifier is present.
 * Returns written byte length in out_buf, or 0xFFFFFFFFu on error.
 */
WASM_EXPORT uint32_t ntauth_prepare_ias_request(uint32_t req_type,
                                                const uint8_t *in_buf,
                                                uint32_t in_len,
                                                uint8_t *out_buf,
                                                uint32_t out_cap) {
    uint32_t ias_request = ntauth_request_type_to_ias_request(req_type);
    uint32_t orig_ias_request;
    uint32_t pos = 0u;
    uint32_t out_pos = 0u;
    uint32_t inet_addr = 0u;
    uint32_t nas_id_off = 0u;
    uint32_t nas_id_len = 0u;
    uint32_t has_nas_id = 0u;
    uint32_t count = 0u;

    if (ias_request == 0xFFFFFFFFu || out_buf == 0) {
        return 0xFFFFFFFFu;
    }
    if (in_buf == 0 && in_len > 0u) {
        return 0xFFFFFFFFu;
    }

    orig_ias_request = ias_request;

    switch (req_type) {
        case RAS_IAS_START_ACCOUNTING:   g_stats[STAT_ACCT_START]++; break;
        case RAS_IAS_STOP_ACCOUNTING:    g_stats[STAT_ACCT_STOP]++; break;
        case RAS_IAS_INTERIM_ACCOUNTING: g_stats[STAT_ACCT_INTERIM]++; break;
        case RAS_IAS_ACCOUNTING_ON:      g_stats[STAT_ACCT_ON]++; break;
        case RAS_IAS_ACCOUNTING_OFF:     g_stats[STAT_ACCT_OFF]++; break;
        case RAS_IAS_ACCESS_REQUEST:     g_stats[STAT_AUTH_REQUESTS]++; break;
        default: break;
    }

    while (pos <= in_len && (in_len - pos) >= 8u) {
        uint32_t t = read_u32_le(in_buf + pos);
        uint32_t l = read_u32_le(in_buf + pos + 4u);
        const uint8_t *v;
        uint32_t next;

        if (t == RAAT_MINIMUM) {
            break;
        }
        if ((in_len - pos - 8u) < l) {
            return 0xFFFFFFFFu;
        }
        v = in_buf + pos + 8u;

        if (t == RAAT_FRAMED_PROTOCOL && l >= 4u) {
            if (read_u32_le(v) == NTAUTH_FRAMED_PROTOCOL_ARAP) {
                ias_request = IAS_REQUEST_ACCESS_REQUEST;
            }
        }
        if (t == RAAT_NAS_IP_ADDRESS && l >= 4u) {
            inet_addr = read_u32_le(v);
        }
        if (t == RAAT_NAS_IDENTIFIER) {
            has_nas_id = 1u;
            nas_id_off = pos + 8u;
            nas_id_len = l;
        }
        if (ntauth_is_password_attr(t, v, l)) {
            ias_request = IAS_REQUEST_ACCESS_REQUEST;
        }

        next = buf_append_tlv(out_buf, out_cap, out_pos, t, v, l);
        if (next == 0xFFFFFFFFu) {
            return 0xFFFFFFFFu;
        }
        out_pos = next;
        count++;
        pos += 8u + l;
    }

    if (orig_ias_request == IAS_REQUEST_ACCOUNTING &&
        ias_request == IAS_REQUEST_ACCESS_REQUEST) {
        g_stats[STAT_PROMOTED_ACCESS_REQ]++;
    }

    if (ias_request == IAS_REQUEST_ACCOUNTING) {
        uint32_t status_val = ntauth_acct_request_to_status_type(req_type);
        uint8_t tmp[4];
        uint32_t next;
        write_u32_le(tmp, status_val);
        next = buf_append_tlv(out_buf, out_cap, out_pos, RAAT_ACCT_STATUS_TYPE, tmp, 4u);
        if (next == 0xFFFFFFFFu) {
            return 0xFFFFFFFFu;
        }
        out_pos = next;
        count++;
    }

    if (inet_addr != 0u) {
        uint8_t tmp[4];
        uint32_t next;
        write_u32_le(tmp, inet_addr);
        next = buf_append_tlv(out_buf, out_cap, out_pos, IAS_ATTR_CLIENT_IP_ADDRESS, tmp, 4u);
        if (next == 0xFFFFFFFFu) {
            return 0xFFFFFFFFu;
        }
        out_pos = next;
        count++;
    }

    if (has_nas_id) {
        uint32_t next = buf_append_tlv(out_buf, out_cap, out_pos,
                                       IAS_ATTR_CLIENT_FRIENDLY_NAME,
                                       in_buf + nas_id_off, nas_id_len);
        if (next == 0xFFFFFFFFu) {
            return 0xFFFFFFFFu;
        }
        out_pos = next;
        count++;
    }

    g_stats[STAT_ATTRS_PROCESSED] += count;
    g_stats[STAT_LAST_IAS_REQUEST] = ias_request;
    return out_pos;
}

/* ---- Account / privilege / callback / framed-IP extraction ---- */

WASM_EXPORT uint32_t ntauth_extract_session_info(const uint8_t *buf, uint32_t buf_len) {
    uint32_t pos = 0u;
    uint32_t extracted = 0u;

    g_sess_flags = 0u;
    g_sess_framed_ip = 0u;
    g_sess_framed_netmask = 0u;
    g_sess_nas_ip = 0u;
    g_sess_service_type = 0u;
    g_sess_framed_protocol = 0u;
    g_sess_session_timeout = 0u;
    g_sess_idle_timeout = 0u;
    g_sess_port_limit = 0u;
    g_sess_acct_status_type = 0u;
    g_sess_acct_term_cause = 0u;
    g_sess_username_len = 0u;
    g_sess_callback_len = 0u;
    zero_bytes(g_sess_username, NTAUTH_MAX_NAME_LEN);
    zero_bytes(g_sess_callback, NTAUTH_MAX_NAME_LEN);

    if (buf == 0) {
        return 0u;
    }

    while (pos <= buf_len && (buf_len - pos) >= 8u) {
        uint32_t t = read_u32_le(buf + pos);
        uint32_t l = read_u32_le(buf + pos + 4u);
        const uint8_t *v;
        if (t == RAAT_MINIMUM) {
            break;
        }
        if ((buf_len - pos - 8u) < l) {
            break;
        }
        v = buf + pos + 8u;

        switch (t) {
            case RAAT_USER_NAME: {
                uint32_t n = (l < NTAUTH_MAX_NAME_LEN) ? l : NTAUTH_MAX_NAME_LEN;
                copy_bytes(g_sess_username, v, n);
                g_sess_username_len = n;
                g_sess_flags |= SESS_HAS_USERNAME;
                extracted++;
                break;
            }
            case RAAT_CALLBACK_NUMBER: {
                uint32_t n = (l < NTAUTH_MAX_NAME_LEN) ? l : NTAUTH_MAX_NAME_LEN;
                copy_bytes(g_sess_callback, v, n);
                g_sess_callback_len = n;
                g_sess_flags |= SESS_HAS_CALLBACK_NUMBER;
                extracted++;
                break;
            }
            case RAAT_FRAMED_IP_ADDRESS:
                if (l >= 4u) {
                    g_sess_framed_ip = read_u32_le(v);
                    g_sess_flags |= SESS_HAS_FRAMED_IP;
                    extracted++;
                }
                break;
            case RAAT_FRAMED_IP_NETMASK:
                if (l >= 4u) {
                    g_sess_framed_netmask = read_u32_le(v);
                    g_sess_flags |= SESS_HAS_FRAMED_NETMASK;
                    extracted++;
                }
                break;
            case RAAT_NAS_IP_ADDRESS:
                if (l >= 4u) {
                    g_sess_nas_ip = read_u32_le(v);
                    g_sess_flags |= SESS_HAS_NAS_IP;
                    extracted++;
                }
                break;
            case RAAT_SERVICE_TYPE:
                if (l >= 4u) {
                    g_sess_service_type = read_u32_le(v);
                    g_sess_flags |= SESS_HAS_SERVICE_TYPE;
                    extracted++;
                }
                break;
            case RAAT_FRAMED_PROTOCOL:
                if (l >= 4u) {
                    g_sess_framed_protocol = read_u32_le(v);
                    g_sess_flags |= SESS_HAS_FRAMED_PROTOCOL;
                    extracted++;
                }
                break;
            case RAAT_SESSION_TIMEOUT:
                if (l >= 4u) {
                    g_sess_session_timeout = read_u32_le(v);
                    g_sess_flags |= SESS_HAS_SESSION_TIMEOUT;
                    extracted++;
                }
                break;
            case RAAT_IDLE_TIMEOUT:
                if (l >= 4u) {
                    g_sess_idle_timeout = read_u32_le(v);
                    g_sess_flags |= SESS_HAS_IDLE_TIMEOUT;
                    extracted++;
                }
                break;
            case RAAT_PORT_LIMIT:
                if (l >= 4u) {
                    g_sess_port_limit = read_u32_le(v);
                    g_sess_flags |= SESS_HAS_PORT_LIMIT;
                    extracted++;
                }
                break;
            case RAAT_ACCT_STATUS_TYPE:
                if (l >= 4u) {
                    g_sess_acct_status_type = read_u32_le(v);
                    g_sess_flags |= SESS_HAS_ACCT_STATUS_TYPE;
                    extracted++;
                }
                break;
            case RAAT_ACCT_TERMINATE_CAUSE:
                if (l >= 4u) {
                    g_sess_acct_term_cause = read_u32_le(v);
                    g_sess_flags |= SESS_HAS_ACCT_TERM_CAUSE;
                    extracted++;
                }
                break;
            case RAAT_CALLING_STATION_ID:
                g_sess_flags |= SESS_HAS_CALLING_STATION;
                extracted++;
                break;
            case RAAT_NAS_IDENTIFIER:
                g_sess_flags |= SESS_HAS_NAS_IDENTIFIER;
                extracted++;
                break;
            default:
                break;
        }
        pos += 8u + l;
    }

    return extracted;
}

WASM_EXPORT uint32_t ntauth_session_get_flags(void) { return g_sess_flags; }
WASM_EXPORT uint32_t ntauth_session_get_framed_ip(void) { return g_sess_framed_ip; }
WASM_EXPORT uint32_t ntauth_session_get_framed_netmask(void) { return g_sess_framed_netmask; }
WASM_EXPORT uint32_t ntauth_session_get_nas_ip(void) { return g_sess_nas_ip; }
WASM_EXPORT uint32_t ntauth_session_get_service_type(void) { return g_sess_service_type; }
WASM_EXPORT uint32_t ntauth_session_get_framed_protocol(void) { return g_sess_framed_protocol; }
WASM_EXPORT uint32_t ntauth_session_get_session_timeout(void) { return g_sess_session_timeout; }
WASM_EXPORT uint32_t ntauth_session_get_idle_timeout(void) { return g_sess_idle_timeout; }
WASM_EXPORT uint32_t ntauth_session_get_port_limit(void) { return g_sess_port_limit; }
WASM_EXPORT uint32_t ntauth_session_get_acct_status_type(void) { return g_sess_acct_status_type; }
WASM_EXPORT uint32_t ntauth_session_get_acct_terminate_cause(void) { return g_sess_acct_term_cause; }

WASM_EXPORT uint32_t ntauth_session_get_username(uint8_t *out, uint32_t out_cap) {
    if (out != 0 && out_cap > 0u) {
        uint32_t n = (g_sess_username_len < out_cap) ? g_sess_username_len : out_cap;
        copy_bytes(out, g_sess_username, n);
        return n;
    }
    return g_sess_username_len;
}

WASM_EXPORT uint32_t ntauth_session_get_callback_number(uint8_t *out, uint32_t out_cap) {
    if (out != 0 && out_cap > 0u) {
        uint32_t n = (g_sess_callback_len < out_cap) ? g_sess_callback_len : out_cap;
        copy_bytes(out, g_sess_callback, n);
        return n;
    }
    return g_sess_callback_len;
}

/* ---- Stats accessor ---- */
WASM_EXPORT uint32_t ntauth_get_stat(uint32_t stat_id) {
    if (stat_id >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}
