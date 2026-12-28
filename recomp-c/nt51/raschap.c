/*
 * NT 5.1 (Windows XP SP1) PPP CHAP / MS-CHAP / MS-CHAPv2 subsystem
 * Standalone freestanding C->WASM port.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/net/rras/ras/:
 *   inc/pppcp.h             PPP_CHAP_PROTOCOL, PPP_CHAP_DIGEST_*, PPP_CONFIG_HDR_LEN
 *   ppp/raschap/raschap.h   CHAPCODE_*, CHAPSTATE, CHANGEPW1/2/3, CHAPWB, MAX*LEN
 *   ppp/raschap/raschap.c   HexCharValue, GetChallengeFromChallenge,
 *                           GetCredentialsFromResponse, GetInfoFromFailure,
 *                           MakeChallengeMessage, ChapMakeResultMessage,
 *                           GetInfoFromChangePw1/2/3
 *   ppp/raschap/eapchap.c   EAPTYPE_MD5Challenge, VENDOR_MICROSOFT,
 *                           EAPMSCHAPv2STATE, EAPMSCHAPv2_FLAG_*
 *
 * Freestanding wasm32 ABI rules:
 *   - uint8_t / uint32_t exported params only (no signext i8)
 *   - static byte loops instead of memcpy / memset / struct copies
 *   - static buffers (64 KiB wasm32 stack limit)
 *   - no 64-bit multiplies (avoid __multi3)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants from net/rras/ras/inc/pppcp.h                            */
/* ------------------------------------------------------------------------- */

#define PPP_CHAP_PROTOCOL           0xC223u
#define PPP_CHAP_DIGEST_MD5         0x05u   /* PPP standard MD5 */
#define PPP_CHAP_DIGEST_MSEXT       0x80u   /* Microsoft extended CHAP v1 */
#define PPP_CHAP_DIGEST_MSEXT_NEW   0x81u   /* Microsoft extended CHAP v2 */
#define PPP_CONFIG_HDR_LEN          4u      /* Code (1) + Id (1) + Length (2) */

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants from net/rras/ras/ppp/raschap/raschap.h                  */
/* ------------------------------------------------------------------------- */

#define CHAPCODE_Challenge          1u
#define CHAPCODE_Response           2u
#define CHAPCODE_Success            3u
#define CHAPCODE_Failure            4u
#define CHAPCODE_ChangePw1          5u
#define CHAPCODE_ChangePw2          6u
#define CHAPCODE_ChangePw3          7u
#define MAXCHAPCODE                 7u

#define ERRORBADPACKET              0xFFFFFFFFu

#define MSV1_0_CHALLENGE_LENGTH     8u
#define MSCHAPV2_CHALLENGE_LENGTH   16u
#define MD5_LEN                     16u
#define LM_RESPONSE_LENGTH          24u
#define NT_RESPONSE_LENGTH          24u

#define MAXCHALLENGELEN             255u
#define MSRESPONSELEN               (LM_RESPONSE_LENGTH + NT_RESPONSE_LENGTH + 1u) /* 49 */
#define MD5RESPONSELEN              MD5_LEN                                         /* 16 */
#define MAXRESPONSELEN              MSRESPONSELEN                                   /* 49 */
#define MAXINFOLEN                  1500u

/* Change password payload sizes (excluding 4-byte PPP_CONFIG header) */
#define CHANGEPW1_LEN               68u     /* 16*4 + 2 + 2; wire pkt = 72 */
#define CHANGEPW2_LEN               1114u   /* 516 + 16 + 516 + 16 + 24 + 24 + 2 */
#define CHANGEPW3_LEN               582u    /* 516 + 16 + 24 + 24 + 2 */

/* CHANGEPW1 / CHANGEPW2 flag bits (raschap.h) */
#define CPW1F_UseNtResponse         0x0001u
#define CPW2F_UseNtResponse         0x0001u
#define CPW2F_LmPasswordPresent     0x0002u

/* Common RAS error codes referenced by raschap.c */
#define NO_ERROR_CODE               0u
#define ERROR_PASSWD_EXPIRED        648u
#define ERROR_AUTHENTICATION_FAILURE 691u
#define ERROR_NOT_SUPPORTED_CODE    50u

/* CHAP protocol states (enum tagCHAPSTATE in raschap.h) */
#define CS_Initial                              0u
#define CS_WaitForChallenge                     1u
#define CS_ChallengeSent                        2u
#define CS_ResponseSent                         3u
#define CS_Retry                                4u
#define CS_ChangePw                             5u
#define CS_ChangePw1                            6u
#define CS_ChangePw2                            7u
#define CS_ChangePw1Sent                        8u
#define CS_ChangePw2Sent                        9u
#define CS_WaitForAuthenticationToComplete1     10u
#define CS_WaitForAuthenticationToComplete2     11u
#define CS_Done                                 12u

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants from net/rras/ras/ppp/raschap/eapchap.c                  */
/* ------------------------------------------------------------------------- */

#define EAPTYPE_MD5Challenge        4u
#define VENDOR_MICROSOFT            311u

#define EMV2_Initial                0u
#define EMV2_RequestSend            1u
#define EMV2_ResponseSend           2u
#define EMV2_CHAPAuthSuccess        3u
#define EMV2_CHAPAuthFail           4u
#define EMV2_Success                5u
#define EMV2_Failure                6u

#define EAPMSCHAPv2_FLAG_SAVE_UID_PWD           0x00000001u
#define EAPMSCHAPv2_FLAG_USE_WINLOGON_CREDS     0x00000002u
#define EAPMSCHAPv2_FLAG_ALLOW_CHANGEPWD        0x00000004u
#define EAPMSCHAPv2_FLAG_MACHINE_AUTH           0x00000008u
#define EAPMSCHAPv2_FLAG_CALLED_WITHIN_WINLOGON 0x00000010u
#define EAPMSCHAPv2_FLAG_8021x                  0x00000020u
#define EAPMSCHAPv2_FLAG_ALL_KNOWN              0x0000003Fu

/* ------------------------------------------------------------------------- */
/* Module limits, return codes, and stat indices                             */
/* ------------------------------------------------------------------------- */

#define MAX_SESSIONS                8u
#define MAX_NAME_LEN                128u
#define MAX_BUF_LEN                 1600u
#define DEFAULT_MAX_TRIES           3u

#define CHAP_OK                     0u
#define CHAP_ERR_BAD_SESSION        1u
#define CHAP_ERR_BAD_PARAM          2u
#define CHAP_ERR_BAD_ALGORITHM      3u
#define CHAP_ERR_BAD_CODE           4u
#define CHAP_ERR_BAD_ID             5u
#define CHAP_ERR_BAD_LENGTH         6u
#define CHAP_ERR_BAD_STATE          7u
#define CHAP_ERR_BUF_TOO_SMALL      8u
#define CHAP_ERR_NO_RETRIES         9u

/* Constant query IDs for chap_get_const() */
#define CONST_PPP_CHAP_PROTOCOL     1u
#define CONST_DIGEST_MD5            2u
#define CONST_DIGEST_MSEXT          3u
#define CONST_DIGEST_MSEXT_NEW      4u
#define CONST_HDR_LEN               5u
#define CONST_MAX_CHAP_CODE         6u
#define CONST_MAX_CHALLENGE_LEN     7u
#define CONST_MS_RESPONSE_LEN       8u
#define CONST_MD5_RESPONSE_LEN      9u
#define CONST_MAX_RESPONSE_LEN      10u
#define CONST_MAX_INFO_LEN          11u
#define CONST_CHANGEPW1_LEN         12u
#define CONST_CHANGEPW2_LEN         13u
#define CONST_CHANGEPW3_LEN         14u
#define CONST_EAPTYPE_MD5           15u
#define CONST_VENDOR_MICROSOFT      16u
#define CONST_ERROR_AUTH_FAILURE    17u
#define CONST_ERROR_PASSWD_EXPIRED  18u

/* Stat indices for chap_get_stat() */
#define STAT_PKTS_BUILT             0u
#define STAT_PKTS_PARSED            1u
#define STAT_PKTS_REJECTED          2u
#define STAT_CHALLENGES             3u
#define STAT_RESPONSES              4u
#define STAT_SUCCESSES              5u
#define STAT_FAILURES               6u
#define STAT_RETRIES                7u
#define STAT_CHANGEPW               8u
#define STAT_EAP_TRANSITIONS        9u
#define STAT_COUNT                  10u

/* ------------------------------------------------------------------------- */
/* Static state (no heap, no large stack locals)                             */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint8_t active;
    uint8_t algorithm;
    uint8_t is_server;
    uint8_t state;

    uint8_t id_expected;
    uint8_t id_to_send;
    uint8_t cb_challenge;
    uint8_t cb_response;

    uint8_t new_challenge_provided;
    uint8_t last_retry;
    uint8_t eap_state;
    uint8_t pad0;

    uint32_t tries_left;
    uint32_t last_error;
    uint32_t last_version;
    uint32_t eap_flags;

    uint8_t challenge[MAXCHALLENGELEN];
    uint8_t response[MAXRESPONSELEN];
    uint8_t identity[MAX_NAME_LEN];
    uint8_t cb_identity;
    uint8_t pad1[3];
} CHAP_SESSION;

static CHAP_SESSION g_sessions[MAX_SESSIONS];
static uint8_t g_tx_buf[MAX_BUF_LEN];
static uint8_t g_rx_buf[MAX_BUF_LEN];
static uint8_t g_tmp_msg[MAXINFOLEN + 2u];
static uint32_t g_tx_len = 0u;
static uint32_t g_stats[STAT_COUNT];

/* ------------------------------------------------------------------------- */
/* Freestanding byte/string helpers (avoid libc memcpy/memset)               */
/* ------------------------------------------------------------------------- */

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

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t valid_session(uint32_t sid) {
    return (sid < MAX_SESSIONS) ? 1u : 0u;
}

/* Matches raschap.c: HexCharValue() */
WASM_EXPORT
uint32_t chap_hex_char_value(uint8_t ch) {
    if (ch >= (uint8_t)'0' && ch <= (uint8_t)'9') {
        return (uint32_t)(ch - (uint8_t)'0');
    }
    if (ch >= (uint8_t)'A' && ch <= (uint8_t)'F') {
        return (uint32_t)(ch - (uint8_t)'A' + 10u);
    }
    if (ch >= (uint8_t)'a' && ch <= (uint8_t)'f') {
        return (uint32_t)(ch - (uint8_t)'a' + 10u);
    }
    return 0xFFu;
}

static uint8_t nibble_to_hex(uint32_t v) {
    v &= 0x0Fu;
    if (v < 10u) {
        return (uint8_t)('0' + v);
    }
    return (uint8_t)('A' + (v - 10u));
}

static uint32_t append_dec(uint8_t *dst, uint32_t pos, uint32_t cap, uint32_t val) {
    uint8_t rev[10];
    uint32_t n = 0u;
    uint32_t i;

    if (val == 0u) {
        if (pos < cap) {
            dst[pos++] = (uint8_t)'0';
        }
        return pos;
    }

    while (val > 0u && n < 10u) {
        rev[n++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }

    for (i = 0u; i < n && pos < cap; i++) {
        dst[pos++] = rev[n - 1u - i];
    }
    return pos;
}

static uint32_t find_key(const uint8_t *buf, uint32_t len, uint8_t key) {
    uint32_t i;
    if (len < 2u) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i + 1u < len; i++) {
        if (buf[i] == key && buf[i + 1u] == (uint8_t)'=') {
            return i + 2u;
        }
    }
    return 0xFFFFFFFFu;
}

static uint32_t parse_dec(const uint8_t *buf, uint32_t len, uint32_t pos, uint32_t fallback) {
    uint32_t v = 0u;
    uint32_t digits = 0u;
    while (pos < len) {
        uint8_t c = buf[pos++];
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            break;
        }
        v = v * 10u + (uint32_t)(c - (uint8_t)'0');
        digits++;
    }
    return (digits > 0u) ? v : fallback;
}

/* ------------------------------------------------------------------------- */
/* Constants and shared buffer accessors                                     */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t chap_get_const(uint32_t id) {
    switch (id) {
        case CONST_PPP_CHAP_PROTOCOL:    return PPP_CHAP_PROTOCOL;
        case CONST_DIGEST_MD5:           return PPP_CHAP_DIGEST_MD5;
        case CONST_DIGEST_MSEXT:         return PPP_CHAP_DIGEST_MSEXT;
        case CONST_DIGEST_MSEXT_NEW:     return PPP_CHAP_DIGEST_MSEXT_NEW;
        case CONST_HDR_LEN:              return PPP_CONFIG_HDR_LEN;
        case CONST_MAX_CHAP_CODE:        return MAXCHAPCODE;
        case CONST_MAX_CHALLENGE_LEN:    return MAXCHALLENGELEN;
        case CONST_MS_RESPONSE_LEN:      return MSRESPONSELEN;
        case CONST_MD5_RESPONSE_LEN:     return MD5RESPONSELEN;
        case CONST_MAX_RESPONSE_LEN:     return MAXRESPONSELEN;
        case CONST_MAX_INFO_LEN:         return MAXINFOLEN;
        case CONST_CHANGEPW1_LEN:        return CHANGEPW1_LEN;
        case CONST_CHANGEPW2_LEN:        return CHANGEPW2_LEN;
        case CONST_CHANGEPW3_LEN:        return CHANGEPW3_LEN;
        case CONST_EAPTYPE_MD5:          return EAPTYPE_MD5Challenge;
        case CONST_VENDOR_MICROSOFT:     return VENDOR_MICROSOFT;
        case CONST_ERROR_AUTH_FAILURE:   return ERROR_AUTHENTICATION_FAILURE;
        case CONST_ERROR_PASSWD_EXPIRED: return ERROR_PASSWD_EXPIRED;
        default:                         return 0u;
    }
}

WASM_EXPORT
uint32_t chap_get_tx_ptr(void) {
    return (uint32_t)(uintptr_t)&g_tx_buf[0];
}

WASM_EXPORT
uint32_t chap_get_rx_ptr(void) {
    return (uint32_t)(uintptr_t)&g_rx_buf[0];
}

WASM_EXPORT
uint32_t chap_get_buf_cap(void) {
    return MAX_BUF_LEN;
}

WASM_EXPORT
uint32_t chap_get_tx_len(void) {
    return g_tx_len;
}

/* ------------------------------------------------------------------------- */
/* Validators and algorithm sizing (raschap.c)                               */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t chap_is_valid_code(uint8_t code) {
    return (code >= CHAPCODE_Challenge && code <= MAXCHAPCODE) ? 1u : 0u;
}

WASM_EXPORT
uint32_t chap_is_valid_algorithm(uint8_t alg) {
    return (alg == PPP_CHAP_DIGEST_MD5 ||
            alg == PPP_CHAP_DIGEST_MSEXT ||
            alg == PPP_CHAP_DIGEST_MSEXT_NEW) ? 1u : 0u;
}

/* Challenge length rules from MakeChallengeMessage() in raschap.c */
WASM_EXPORT
uint32_t chap_expected_challenge_len(uint8_t alg) {
    if (alg == PPP_CHAP_DIGEST_MSEXT) {
        return MSV1_0_CHALLENGE_LENGTH;
    }
    if (alg == PPP_CHAP_DIGEST_MSEXT_NEW || alg == PPP_CHAP_DIGEST_MD5) {
        return MSCHAPV2_CHALLENGE_LENGTH;
    }
    return 0u;
}

/* Response length rules from GetCredentialsFromResponse() in raschap.c */
WASM_EXPORT
uint32_t chap_expected_response_len(uint8_t alg) {
    if (alg == PPP_CHAP_DIGEST_MD5) {
        return MD5RESPONSELEN;
    }
    if (alg == PPP_CHAP_DIGEST_MSEXT || alg == PPP_CHAP_DIGEST_MSEXT_NEW) {
        return MSRESPONSELEN;
    }
    return 0u;
}

WASM_EXPORT
uint32_t chap_validate_packet(uint32_t rx_len, uint8_t expect_id, uint8_t check_id) {
    uint8_t code;
    uint8_t pkt_id;
    uint32_t declared_len;

    if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > MAX_BUF_LEN) {
        g_stats[STAT_PKTS_REJECTED]++;
        return CHAP_ERR_BAD_LENGTH;
    }

    code = g_rx_buf[0];
    pkt_id = g_rx_buf[1];
    declared_len = read_be16(&g_rx_buf[2]);

    if (!chap_is_valid_code(code)) {
        g_stats[STAT_PKTS_REJECTED]++;
        return CHAP_ERR_BAD_CODE;
    }

    if (declared_len < PPP_CONFIG_HDR_LEN || declared_len > rx_len) {
        g_stats[STAT_PKTS_REJECTED]++;
        return CHAP_ERR_BAD_LENGTH;
    }

    if (check_id && pkt_id != expect_id) {
        g_stats[STAT_PKTS_REJECTED]++;
        return CHAP_ERR_BAD_ID;
    }

    return CHAP_OK;
}

/* ------------------------------------------------------------------------- */
/* Session lifecycle and accessors                                           */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t chap_session_init(uint32_t sid, uint8_t alg, uint8_t is_server, uint8_t initial_id) {
    CHAP_SESSION *s;
    if (!valid_session(sid)) {
        return CHAP_ERR_BAD_SESSION;
    }
    if (!chap_is_valid_algorithm(alg)) {
        return CHAP_ERR_BAD_ALGORITHM;
    }
    s = &g_sessions[sid];
    byte_zero((uint8_t *)s, (uint32_t)sizeof(CHAP_SESSION));
    s->active = 1u;
    s->algorithm = alg;
    s->is_server = (is_server != 0u) ? 1u : 0u;
    s->state = CS_Initial;
    s->id_expected = initial_id;
    s->id_to_send = initial_id;
    s->tries_left = (alg == PPP_CHAP_DIGEST_MD5) ? 1u : DEFAULT_MAX_TRIES;
    s->last_error = NO_ERROR_CODE;
    s->last_version = 2u;
    s->eap_state = EMV2_Initial;
    return CHAP_OK;
}

WASM_EXPORT
uint32_t chap_session_get_state(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_sessions[sid].state;
}

WASM_EXPORT
uint32_t chap_session_get_id_expected(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0u;
    }
    return (uint32_t)g_sessions[sid].id_expected;
}

WASM_EXPORT
uint32_t chap_session_get_id_to_send(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0u;
    }
    return (uint32_t)g_sessions[sid].id_to_send;
}

WASM_EXPORT
uint32_t chap_session_get_tries_left(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0u;
    }
    return g_sessions[sid].tries_left;
}

WASM_EXPORT
uint32_t chap_session_get_last_error(uint32_t sid) {
    if (!valid_session(sid)) {
        return ERROR_AUTHENTICATION_FAILURE;
    }
    return g_sessions[sid].last_error;
}

WASM_EXPORT
uint32_t chap_session_get_last_retry(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0u;
    }
    return (uint32_t)g_sessions[sid].last_retry;
}

WASM_EXPORT
uint32_t chap_session_get_last_version(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0u;
    }
    return g_sessions[sid].last_version;
}

WASM_EXPORT
uint32_t chap_session_get_new_challenge_flag(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0u;
    }
    return (uint32_t)g_sessions[sid].new_challenge_provided;
}

WASM_EXPORT
uint32_t chap_session_get_challenge_len(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0u;
    }
    return (uint32_t)g_sessions[sid].cb_challenge;
}

WASM_EXPORT
uint32_t chap_session_get_challenge_ptr(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)&g_sessions[sid].challenge[0];
}

WASM_EXPORT
uint32_t chap_session_get_response_len(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0u;
    }
    return (uint32_t)g_sessions[sid].cb_response;
}

WASM_EXPORT
uint32_t chap_session_get_response_ptr(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)&g_sessions[sid].response[0];
}

WASM_EXPORT
uint32_t chap_session_get_identity_len(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0u;
    }
    return (uint32_t)g_sessions[sid].cb_identity;
}

WASM_EXPORT
uint32_t chap_session_get_identity_ptr(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)&g_sessions[sid].identity[0];
}

/* ------------------------------------------------------------------------- */
/* Packet builders (matching MakeChallengeMessage / ChapMakeResultMessage)   */
/* ------------------------------------------------------------------------- */

/* Build CHAP Challenge packet in g_tx_buf from g_rx_buf[0..chal_len] + name.
 * Caller places challenge bytes at g_rx_buf[0..chal_len) and optional name at
 * g_rx_buf[chal_len..chal_len+name_len).
 */
WASM_EXPORT
uint32_t chap_build_challenge(uint32_t sid, uint32_t chal_len, uint32_t name_len) {
    CHAP_SESSION *s;
    uint32_t expected_len;
    uint32_t total;

    if (!valid_session(sid)) {
        return CHAP_ERR_BAD_SESSION;
    }
    s = &g_sessions[sid];
    expected_len = chap_expected_challenge_len(s->algorithm);
    if (expected_len == 0u) {
        return CHAP_ERR_BAD_ALGORITHM;
    }
    if (chal_len != expected_len) {
        return CHAP_ERR_BAD_LENGTH;
    }
    if (name_len > MAX_NAME_LEN) {
        name_len = MAX_NAME_LEN;
    }
    total = PPP_CONFIG_HDR_LEN + 1u + chal_len + name_len;
    if (total > MAX_BUF_LEN || chal_len + name_len > MAX_BUF_LEN) {
        return CHAP_ERR_BUF_TOO_SMALL;
    }

    byte_copy(s->challenge, g_rx_buf, chal_len);
    s->cb_challenge = (uint8_t)chal_len;

    g_tx_buf[0] = (uint8_t)CHAPCODE_Challenge;
    g_tx_buf[1] = s->id_to_send;
    write_be16(&g_tx_buf[2], total);
    g_tx_buf[4] = (uint8_t)chal_len;
    byte_copy(&g_tx_buf[5], s->challenge, chal_len);
    if (name_len > 0u) {
        byte_copy(&g_tx_buf[5u + chal_len], &g_rx_buf[chal_len], name_len);
    }

    g_tx_len = total;
    s->id_expected = s->id_to_send;
    s->state = CS_ChallengeSent;
    g_stats[STAT_PKTS_BUILT]++;
    g_stats[STAT_CHALLENGES]++;
    return CHAP_OK;
}

/* Build CHAP Response packet in g_tx_buf.
 * Caller places response bytes at g_rx_buf[0..resp_len) and optional identity
 * at g_rx_buf[resp_len..resp_len+id_len).
 */
WASM_EXPORT
uint32_t chap_build_response(uint32_t sid, uint32_t resp_len, uint32_t id_len) {
    CHAP_SESSION *s;
    uint32_t expected_len;
    uint32_t total;

    if (!valid_session(sid)) {
        return CHAP_ERR_BAD_SESSION;
    }
    s = &g_sessions[sid];
    expected_len = chap_expected_response_len(s->algorithm);
    if (expected_len == 0u) {
        return CHAP_ERR_BAD_ALGORITHM;
    }
    if (resp_len != expected_len) {
        return CHAP_ERR_BAD_LENGTH;
    }
    if (id_len > MAX_NAME_LEN) {
        id_len = MAX_NAME_LEN;
    }
    total = PPP_CONFIG_HDR_LEN + 1u + resp_len + id_len;
    if (total > MAX_BUF_LEN || resp_len + id_len > MAX_BUF_LEN) {
        return CHAP_ERR_BUF_TOO_SMALL;
    }

    byte_copy(s->response, g_rx_buf, resp_len);
    s->cb_response = (uint8_t)resp_len;
    if (id_len > 0u) {
        byte_copy(s->identity, &g_rx_buf[resp_len], id_len);
    }
    s->cb_identity = (uint8_t)id_len;

    g_tx_buf[0] = (uint8_t)CHAPCODE_Response;
    g_tx_buf[1] = s->id_to_send;
    write_be16(&g_tx_buf[2], total);
    g_tx_buf[4] = (uint8_t)resp_len;
    byte_copy(&g_tx_buf[5], s->response, resp_len);
    if (id_len > 0u) {
        byte_copy(&g_tx_buf[5u + resp_len], s->identity, id_len);
    }

    g_tx_len = total;
    s->id_expected = s->id_to_send;
    s->state = CS_ResponseSent;
    g_stats[STAT_PKTS_BUILT]++;
    g_stats[STAT_RESPONSES]++;
    return CHAP_OK;
}

/* Build CHAP Success packet in g_tx_buf.
 * For PPP_CHAP_DIGEST_MSEXT_NEW, caller may place optional MS-CHAP2-Success
 * message (e.g. "S=...") at g_rx_buf[0..msg_len).
 */
WASM_EXPORT
uint32_t chap_build_success(uint32_t sid, uint32_t msg_len) {
    CHAP_SESSION *s;
    uint32_t total;

    if (!valid_session(sid)) {
        return CHAP_ERR_BAD_SESSION;
    }
    s = &g_sessions[sid];
    if (s->algorithm != PPP_CHAP_DIGEST_MSEXT_NEW) {
        msg_len = 0u;
    }
    if (msg_len > MAXINFOLEN) {
        msg_len = MAXINFOLEN;
    }
    total = PPP_CONFIG_HDR_LEN + msg_len;
    if (total > MAX_BUF_LEN) {
        return CHAP_ERR_BUF_TOO_SMALL;
    }

    g_tx_buf[0] = (uint8_t)CHAPCODE_Success;
    g_tx_buf[1] = s->id_to_send;
    write_be16(&g_tx_buf[2], total);
    if (msg_len > 0u) {
        byte_copy(&g_tx_buf[4], g_rx_buf, msg_len);
    }

    g_tx_len = total;
    s->last_error = NO_ERROR_CODE;
    s->state = CS_Done;
    g_stats[STAT_PKTS_BUILT]++;
    g_stats[STAT_SUCCESSES]++;
    return CHAP_OK;
}

/* Build CHAP Failure packet matching ChapMakeResultMessage() in raschap.c:
 *   "E=<err> R=<0|1> V=<ver>" (and optional " C=<hex>" when include_chal != 0)
 */
WASM_EXPORT
uint32_t chap_build_failure(
    uint32_t sid,
    uint32_t err_code,
    uint8_t retry,
    uint32_t version,
    uint8_t include_chal
) {
    CHAP_SESSION *s;
    uint32_t pos = PPP_CONFIG_HDR_LEN;
    uint32_t i;

    if (!valid_session(sid)) {
        return CHAP_ERR_BAD_SESSION;
    }
    s = &g_sessions[sid];
    if (err_code == 0u) {
        err_code = ERROR_AUTHENTICATION_FAILURE;
    }

    g_tx_buf[0] = (uint8_t)CHAPCODE_Failure;
    g_tx_buf[1] = s->id_to_send;

    if (pos + 2u < MAX_BUF_LEN) {
        g_tx_buf[pos++] = (uint8_t)'E';
        g_tx_buf[pos++] = (uint8_t)'=';
        pos = append_dec(g_tx_buf, pos, MAX_BUF_LEN, err_code);
    }

    if (pos + 4u < MAX_BUF_LEN) {
        g_tx_buf[pos++] = (uint8_t)' ';
        g_tx_buf[pos++] = (uint8_t)'R';
        g_tx_buf[pos++] = (uint8_t)'=';
        g_tx_buf[pos++] = (retry != 0u) ? (uint8_t)'1' : (uint8_t)'0';
    }

    if (pos + 3u < MAX_BUF_LEN) {
        g_tx_buf[pos++] = (uint8_t)' ';
        g_tx_buf[pos++] = (uint8_t)'V';
        g_tx_buf[pos++] = (uint8_t)'=';
        pos = append_dec(g_tx_buf, pos, MAX_BUF_LEN, version);
    }

    if (include_chal != 0u && s->cb_challenge > 0u) {
        if (pos + 3u + ((uint32_t)s->cb_challenge * 2u) <= MAX_BUF_LEN) {
            g_tx_buf[pos++] = (uint8_t)' ';
            g_tx_buf[pos++] = (uint8_t)'C';
            g_tx_buf[pos++] = (uint8_t)'=';
            for (i = 0u; i < (uint32_t)s->cb_challenge; i++) {
                g_tx_buf[pos++] = nibble_to_hex((uint32_t)(s->challenge[i] >> 4));
                g_tx_buf[pos++] = nibble_to_hex((uint32_t)(s->challenge[i] & 0x0Fu));
            }
        }
    }

    write_be16(&g_tx_buf[2], pos);
    g_tx_len = pos;
    s->last_error = err_code;
    s->last_retry = (retry != 0u) ? 1u : 0u;
    s->last_version = version;
    if (retry != 0u && s->tries_left > 0u) {
        s->tries_left--;
        s->id_to_send = (uint8_t)(s->id_to_send + 1u);
        s->state = (err_code == ERROR_PASSWD_EXPIRED) ? CS_ChangePw : CS_Retry;
        g_stats[STAT_RETRIES]++;
    } else {
        s->state = CS_Done;
    }
    g_stats[STAT_PKTS_BUILT]++;
    g_stats[STAT_FAILURES]++;
    return CHAP_OK;
}

/* ------------------------------------------------------------------------- */
/* Packet parsers (matching raschap.c)                                       */
/* ------------------------------------------------------------------------- */

/* Matches GetChallengeFromChallenge() in raschap.c */
WASM_EXPORT
uint32_t chap_parse_challenge(uint32_t sid, uint32_t rx_len) {
    CHAP_SESSION *s;
    uint32_t cb_packet;
    uint32_t cb_chal;
    uint32_t name_off;
    uint32_t name_len;

    if (!valid_session(sid)) {
        return CHAP_ERR_BAD_SESSION;
    }
    if (rx_len < PPP_CONFIG_HDR_LEN + 1u || rx_len > MAX_BUF_LEN) {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }
    cb_packet = read_be16(&g_rx_buf[2]);
    if (g_rx_buf[0] != CHAPCODE_Challenge || cb_packet > rx_len || cb_packet < PPP_CONFIG_HDR_LEN + 1u) {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }
    cb_chal = (uint32_t)g_rx_buf[4];
    if (cb_packet < PPP_CONFIG_HDR_LEN + 1u + cb_chal || cb_chal > MAXCHALLENGELEN) {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }

    s = &g_sessions[sid];
    s->id_to_send = g_rx_buf[1];
    s->id_expected = g_rx_buf[1];
    s->cb_challenge = (uint8_t)cb_chal;
    byte_copy(s->challenge, &g_rx_buf[5], cb_chal);

    name_off = PPP_CONFIG_HDR_LEN + 1u + cb_chal;
    name_len = cb_packet - name_off;
    if (name_len > MAX_NAME_LEN) {
        name_len = MAX_NAME_LEN;
    }
    if (name_len > 0u) {
        byte_copy(s->identity, &g_rx_buf[name_off], name_len);
    }
    s->cb_identity = (uint8_t)name_len;
    g_stats[STAT_PKTS_PARSED]++;
    g_stats[STAT_CHALLENGES]++;
    return CHAP_OK;
}

/* Matches GetCredentialsFromResponse() in raschap.c */
WASM_EXPORT
uint32_t chap_parse_response(uint32_t sid, uint32_t rx_len) {
    CHAP_SESSION *s;
    uint32_t cb_packet;
    uint32_t cb_resp;
    uint32_t expected_resp;
    uint32_t id_off;
    uint32_t id_len;

    if (!valid_session(sid)) {
        return CHAP_ERR_BAD_SESSION;
    }
    s = &g_sessions[sid];
    if (rx_len < PPP_CONFIG_HDR_LEN + 1u || rx_len > MAX_BUF_LEN) {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }
    cb_packet = read_be16(&g_rx_buf[2]);
    if (g_rx_buf[0] != CHAPCODE_Response || cb_packet > rx_len || cb_packet < PPP_CONFIG_HDR_LEN + 1u) {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }

    cb_resp = (uint32_t)g_rx_buf[4];
    expected_resp = chap_expected_response_len(s->algorithm);
    if (expected_resp == 0u || cb_resp != expected_resp) {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }
    if (cb_packet < PPP_CONFIG_HDR_LEN + 1u + cb_resp) {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }

    byte_copy(s->response, &g_rx_buf[5], cb_resp);
    s->cb_response = (uint8_t)cb_resp;

    id_off = PPP_CONFIG_HDR_LEN + 1u + cb_resp;
    id_len = cb_packet - id_off;
    if (id_len > MAX_NAME_LEN) {
        id_len = MAX_NAME_LEN;
    }
    if (id_len > 0u) {
        byte_copy(s->identity, &g_rx_buf[id_off], id_len);
    }
    s->cb_identity = (uint8_t)id_len;
    g_stats[STAT_PKTS_PARSED]++;
    g_stats[STAT_RESPONSES]++;
    return CHAP_OK;
}

/* Matches GetInfoFromFailure() in raschap.c:
 * Scans "E=dddd", "R=1", "V=v", and "C=xxxx..." (hex challenge).
 */
WASM_EXPORT
uint32_t chap_parse_failure(uint32_t sid, uint32_t rx_len) {
    CHAP_SESSION *s;
    uint32_t cb_packet;
    uint32_t cb_err;
    uint32_t pos;
    uint32_t i;

    if (!valid_session(sid)) {
        return CHAP_ERR_BAD_SESSION;
    }
    s = &g_sessions[sid];
    s->last_error = ERROR_AUTHENTICATION_FAILURE;
    s->last_retry = 0u;
    s->last_version = 2u;
    s->new_challenge_provided = 0u;

    if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > MAX_BUF_LEN) {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }
    cb_packet = read_be16(&g_rx_buf[2]);
    if (g_rx_buf[0] != CHAPCODE_Failure || cb_packet > rx_len || cb_packet < PPP_CONFIG_HDR_LEN) {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }

    if (cb_packet > PPP_CONFIG_HDR_LEN) {
        cb_err = cb_packet - PPP_CONFIG_HDR_LEN;
        if (cb_err > MAXINFOLEN) {
            cb_err = MAXINFOLEN;
        }
        byte_copy(g_tmp_msg, &g_rx_buf[PPP_CONFIG_HDR_LEN], cb_err);
        g_tmp_msg[cb_err] = 0u;
        g_tmp_msg[cb_err + 1u] = 0u;

        pos = find_key(g_tmp_msg, cb_err, (uint8_t)'E');
        if (pos != 0xFFFFFFFFu) {
            s->last_error = parse_dec(g_tmp_msg, cb_err, pos, ERROR_AUTHENTICATION_FAILURE);
        }

        pos = find_key(g_tmp_msg, cb_err, (uint8_t)'R');
        if (pos != 0xFFFFFFFFu && pos < cb_err && g_tmp_msg[pos] == (uint8_t)'1') {
            s->last_retry = 1u;
        }

        pos = find_key(g_tmp_msg, cb_err, (uint8_t)'V');
        if (pos != 0xFFFFFFFFu) {
            s->last_version = parse_dec(g_tmp_msg, cb_err, pos, 2u);
        }

        pos = find_key(g_tmp_msg, cb_err, (uint8_t)'C');
        if (pos != 0xFFFFFFFFu) {
            uint32_t max_hex = (uint32_t)s->cb_challenge * 2u;
            uint32_t hex_idx = 0u;
            if (max_hex == 0u) {
                max_hex = chap_expected_challenge_len(s->algorithm) * 2u;
            }
            s->new_challenge_provided = 1u;
            byte_zero(s->challenge, MAXCHALLENGELEN);
            for (i = 0u; i < max_hex && pos + i < cb_err; i++) {
                uint32_t hv = chap_hex_char_value(g_tmp_msg[pos + i]);
                if (hv == 0xFFu) {
                    break;
                }
                if ((i & 1u) != 0u) {
                    s->challenge[i >> 1] = (uint8_t)(s->challenge[i >> 1] + (uint8_t)hv);
                } else {
                    s->challenge[i >> 1] = (uint8_t)(hv << 4);
                }
                hex_idx = (i >> 1) + 1u;
            }
            if (hex_idx > 0u) {
                s->cb_challenge = (uint8_t)hex_idx;
            }
        }
    }

    if (s->last_retry != 0u) {
        if (s->last_error == ERROR_PASSWD_EXPIRED) {
            s->state = (s->last_version >= 2u) ? CS_ChangePw2 : CS_ChangePw1;
        } else {
            s->state = CS_Retry;
            if (s->tries_left > 0u) {
                s->tries_left--;
            }
            g_stats[STAT_RETRIES]++;
        }
    } else {
        s->state = CS_Done;
    }

    g_stats[STAT_PKTS_PARSED]++;
    g_stats[STAT_FAILURES]++;
    return CHAP_OK;
}

/* Implicit NT 5.1 MS-CHAP retry challenge adjustment from raschap.c comment:
 *   "R=1 implies challenge of last+23" (when C= is not provided).
 */
WASM_EXPORT
uint32_t chap_retry_challenge_add23(uint32_t sid) {
    CHAP_SESSION *s;
    uint32_t i;
    uint32_t carry = 23u;

    if (!valid_session(sid)) {
        return CHAP_ERR_BAD_SESSION;
    }
    s = &g_sessions[sid];
    if (s->cb_challenge == 0u) {
        return CHAP_ERR_BAD_PARAM;
    }
    for (i = (uint32_t)s->cb_challenge; i > 0u && carry > 0u; i--) {
        uint32_t sum = (uint32_t)s->challenge[i - 1u] + carry;
        s->challenge[i - 1u] = (uint8_t)(sum & 0xFFu);
        carry = sum >> 8;
    }
    g_stats[STAT_RETRIES]++;
    return CHAP_OK;
}

/* Validate ChangePw1/2/3 packet lengths (GetInfoFromChangePw* in raschap.c) */
WASM_EXPORT
uint32_t chap_validate_changepw(uint8_t code, uint32_t rx_len) {
    uint32_t cb_packet;
    uint32_t need = 0u;

    if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > MAX_BUF_LEN) {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }
    cb_packet = read_be16(&g_rx_buf[2]);
    if (cb_packet > rx_len || g_rx_buf[0] != code) {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }

    if (code == CHAPCODE_ChangePw1) {
        need = PPP_CONFIG_HDR_LEN + CHANGEPW1_LEN;
    } else if (code == CHAPCODE_ChangePw2) {
        need = PPP_CONFIG_HDR_LEN + CHANGEPW2_LEN;
    } else if (code == CHAPCODE_ChangePw3) {
        need = PPP_CONFIG_HDR_LEN + CHANGEPW3_LEN;
    } else {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }

    if (cb_packet < need) {
        g_stats[STAT_PKTS_REJECTED]++;
        return ERRORBADPACKET;
    }
    g_stats[STAT_PKTS_PARSED]++;
    g_stats[STAT_CHANGEPW]++;
    return CHAP_OK;
}

/* ------------------------------------------------------------------------- */
/* EAP-MSCHAPv2 state machine (eapchap.c: EAPMSCHAPv2STATE)                  */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t eap_mschapv2_init(uint32_t sid, uint32_t flags) {
    if (!valid_session(sid)) {
        return CHAP_ERR_BAD_SESSION;
    }
    g_sessions[sid].eap_state = EMV2_Initial;
    g_sessions[sid].eap_flags = flags & EAPMSCHAPv2_FLAG_ALL_KNOWN;
    return CHAP_OK;
}

WASM_EXPORT
uint32_t eap_mschapv2_get_state(uint32_t sid) {
    if (!valid_session(sid)) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_sessions[sid].eap_state;
}

WASM_EXPORT
uint32_t eap_mschapv2_validate_flags(uint32_t flags) {
    return ((flags & ~EAPMSCHAPv2_FLAG_ALL_KNOWN) == 0u) ? 1u : 0u;
}

/* Step EAP-MSCHAPv2 state machine using CHAP code events. */
WASM_EXPORT
uint32_t eap_mschapv2_step(uint32_t sid, uint8_t event_code) {
    CHAP_SESSION *s;
    uint8_t next;

    if (!valid_session(sid)) {
        return CHAP_ERR_BAD_SESSION;
    }
    s = &g_sessions[sid];
    next = s->eap_state;

    switch (s->eap_state) {
        case EMV2_Initial:
            if (event_code == CHAPCODE_Challenge) {
                next = EMV2_RequestSend;
            } else {
                return CHAP_ERR_BAD_STATE;
            }
            break;
        case EMV2_RequestSend:
            if (event_code == CHAPCODE_Response) {
                next = EMV2_ResponseSend;
            } else {
                return CHAP_ERR_BAD_STATE;
            }
            break;
        case EMV2_ResponseSend:
            if (event_code == CHAPCODE_Success) {
                next = EMV2_CHAPAuthSuccess;
            } else if (event_code == CHAPCODE_Failure) {
                next = EMV2_CHAPAuthFail;
            } else {
                return CHAP_ERR_BAD_STATE;
            }
            break;
        case EMV2_CHAPAuthSuccess:
            if (event_code == CHAPCODE_Success) {
                next = EMV2_Success;
            } else {
                return CHAP_ERR_BAD_STATE;
            }
            break;
        case EMV2_CHAPAuthFail:
            if (event_code == CHAPCODE_Failure) {
                next = EMV2_Failure;
            } else if (event_code == CHAPCODE_ChangePw3) {
                next = EMV2_ResponseSend;
            } else {
                return CHAP_ERR_BAD_STATE;
            }
            break;
        case EMV2_Success:
        case EMV2_Failure:
        default:
            return CHAP_ERR_BAD_STATE;
    }

    s->eap_state = next;
    g_stats[STAT_EAP_TRANSITIONS]++;
    return CHAP_OK;
}

/* ------------------------------------------------------------------------- */
/* Stats counters                                                            */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t chap_get_stat(uint32_t idx) {
    if (idx >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[idx];
}

WASM_EXPORT
void chap_reset_stats(void) {
    uint32_t i;
    for (i = 0u; i < STAT_COUNT; i++) {
        g_stats[i] = 0u;
    }
}
