/*
 * NT 5.1 (Windows XP SP1) PPP Password Authentication Protocol (PAP)
 * Standalone freestanding C->WASM port.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   net/rras/ras/ppp/raspap/raspap.h   PAPCODE_*, MAXPAPCODE, ERRORBADPACKET,
 *                                      PAPSTATE, PAPWB, BNextIdPap,
 *                                      fFollowStrictSequencing
 *   net/rras/ras/ppp/raspap/raspap.c   PapInit, PapGetInfo, PapBegin, PapEnd,
 *                                      PapMakeMessage, PapCMakeMessage,
 *                                      PapSMakeMessage, PapMakeRequestMessage,
 *                                      PapMakeResultMessage, PapExtractMessage,
 *                                      GetCredentialsFromRequest, GetErrorFromNak
 *   net/rras/ras/ppp/common/pwutil.c   EncodePw, DecodePw, ReverseString, WipePw
 *   net/rras/ras/inc/pppcp.h           PPP_PAP_PROTOCOL, PPP_CONFIG,
 *                                      PPP_CONFIG_HDR_LEN, PPPAP_ACTION
 *   public/sdk/inc/lmcons.h            DNLEN (15), UNLEN (256), PWLEN (256)
 *   public/sdk/inc/winerror.h          NO_ERROR (0), ERROR_NOT_ENOUGH_MEMORY (8),
 *                                      ERROR_INVALID_PARAMETER (87)
 *   public/sdk/inc/raserror.h          RASBASE (600),
 *                                      ERROR_AUTHENTICATION_FAILURE (691)
 *
 * Freestanding wasm32 rules:
 *   - uint8_t / uint32_t exported params (no signext i8)
 *   - static byte loops instead of memcpy / memset / struct copy
 *   - static buffers in linear memory (avoid 64 KiB wasm32 stack overflow)
 *   - no 64-bit arithmetic (avoid __multi3)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants                                                          */
/* ------------------------------------------------------------------------- */

/* net/rras/ras/inc/pppcp.h */
#define PPP_PAP_PROTOCOL                0xC023u
#define PPP_CONFIG_HDR_LEN              4u

/* PPPAP_ACTION from net/rras/ras/inc/pppcp.h */
#define APA_NoAction                    0u
#define APA_Done                        1u
#define APA_SendAndDone                 2u
#define APA_Send                        3u
#define APA_SendWithTimeout             4u
#define APA_SendWithTimeout2            5u
#define APA_Authenticate                6u

/* net/rras/ras/ppp/raspap/raspap.h */
#define PAPCODE_Req                     1u
#define PAPCODE_Ack                     2u
#define PAPCODE_Nak                     3u
#define MAXPAPCODE                      3u
#define PAP_RECOGNIZE                   (MAXPAPCODE + 1u)
#define ERRORBADPACKET                  0xFFFFFFFFu

/* PAPSTATE from net/rras/ras/ppp/raspap/raspap.h */
#define PS_Initial                      0u
#define PS_RequestSent                  1u
#define PS_WaitForRequest               2u
#define PS_WaitForAuthenticationToComplete 3u
#define PS_Done                         4u

/* public/sdk/inc/lmcons.h */
#define DNLEN                           15u
#define UNLEN                           256u
#define PWLEN                           256u

/* public/sdk/inc/winerror.h and public/sdk/inc/raserror.h */
#define NO_ERROR                        0u
#define ERROR_NOT_ENOUGH_MEMORY         8u
#define ERROR_INVALID_PARAMETER         87u
#define RASBASE                         600u
#define ERROR_AUTHENTICATION_FAILURE    (RASBASE + 91u)

/* Bounds */
#define PAP_MAX_PEER_ID_LEN             255u
#define PAP_MAX_PASSWORD_LEN            256u /* max(PWLEN, 255) in PapBegin */
#define PAP_ACCOUNT_BUF_SIZE            (DNLEN + 1u + UNLEN + 1u)
#define PAP_PASSWORD_BUF_SIZE           (PWLEN + 1u)
#define PAP_REPLY_BUF_SIZE              256u
#define PAP_IO_BUF_SIZE                 1024u
#define PAP_MAX_SESSIONS                16u
#define PAP_MAX_MSG_LEN                 255u

/* Statistics indices */
#define PAP_STAT_REQ_BUILT              0u
#define PAP_STAT_REQ_PARSED             1u
#define PAP_STAT_ACK_BUILT              2u
#define PAP_STAT_ACK_PARSED             3u
#define PAP_STAT_NAK_BUILT              4u
#define PAP_STAT_NAK_PARSED             5u
#define PAP_STAT_BAD_PACKETS            6u
#define PAP_STAT_SEQ_DROPS              7u
#define PAP_STAT_TIMEOUTS               8u
#define PAP_STAT_AUTH_OK                9u
#define PAP_STAT_AUTH_FAIL              10u
#define PAP_STAT_REPLAYS                11u
#define PAP_STAT_SESSIONS_CREATED       12u
#define PAP_STAT_SESSIONS_ENDED         13u
#define PAP_STAT_COUNT                  14u

/* ------------------------------------------------------------------------- */
/* Static storage (no heap, no large stack locals)                           */
/* ------------------------------------------------------------------------- */

typedef struct PapSession {
    uint8_t  in_use;
    uint8_t  f_server;
    uint8_t  state;
    uint8_t  b_id_sent;
    uint8_t  b_last_id_received;
    uint8_t  ch_seed;
    uint8_t  has_result;
    uint8_t  f_retry;
    uint32_t h_port;
    uint32_t last_action;
    uint32_t last_error;
    uint32_t retry_count;
    uint32_t timeout_count;
    uint32_t account_len;
    uint32_t password_len;
    uint32_t reply_len;
    uint32_t result_error;
    uint32_t result_action;
    uint8_t  sz_account[PAP_ACCOUNT_BUF_SIZE];
    uint8_t  sz_password[PAP_PASSWORD_BUF_SIZE];
    uint8_t  sz_user_name[UNLEN + 1u];
    uint8_t  sz_reply_msg[PAP_REPLY_BUF_SIZE];
} PapSession;

static PapSession g_sessions[PAP_MAX_SESSIONS];

/* Global sequence ID (BNextIdPap) and strict sequencing flag (bug #22508) */
static uint8_t  g_next_id_pap = 0u;
static uint8_t  g_strict_sequencing = 0u;
static uint32_t g_rng_state = 0x13579BDFu;
static uint32_t g_stats[PAP_STAT_COUNT];

/* Shared scratch buffers for JS <-> WASM calls */
static uint8_t g_io_buf[PAP_IO_BUF_SIZE];
static uint8_t g_rx_buf[PAP_IO_BUF_SIZE];
static uint8_t g_tx_buf[PAP_IO_BUF_SIZE];
static uint8_t g_user_buf[UNLEN + 2u];
static uint8_t g_domain_buf[DNLEN + 2u];
static uint8_t g_pass_buf[PWLEN + 2u];
static uint8_t g_reply_buf[PAP_REPLY_BUF_SIZE];
static uint8_t g_ident_buf[UNLEN + DNLEN + 2u];

/* Last parsed lengths / outputs */
static uint32_t g_last_ident_len = 0u;
static uint32_t g_last_pass_len = 0u;
static uint32_t g_last_reply_len = 0u;
static uint32_t g_last_tx_len = 0u;
static uint32_t g_last_error = 0u;
static uint32_t g_last_action = 0u;
static uint32_t g_last_id_expected = 0u;
static uint32_t g_last_code = 0u;
static uint32_t g_last_id = 0u;
static uint32_t g_last_pkt_len = 0u;

/* ------------------------------------------------------------------------- */
/* Freestanding byte/string helpers                                          */
/* ------------------------------------------------------------------------- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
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

static uint32_t bounded_strlen(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        ++i;
    }
    return i;
}

static uint32_t format_u32_dec(uint32_t val, uint8_t *dst, uint32_t max_len) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    uint32_t i;
    if (max_len == 0u) {
        return 0u;
    }
    if (val == 0u) {
        dst[0] = (uint8_t)'0';
        return 1u;
    }
    while (val > 0u && n < 12u) {
        tmp[n++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }
    if (n > max_len) {
        n = max_len;
    }
    for (i = 0u; i < n; ++i) {
        dst[i] = tmp[n - 1u - i];
    }
    return n;
}

/* Deterministic stand-in for GEN_RAND_ENCODE_SEED: 1 + (rand() % 250) */
static uint8_t next_encode_seed(void) {
    g_rng_state = g_rng_state * 1664525u + 1013904223u;
    return (uint8_t)(1u + ((g_rng_state >> 16) % 250u));
}

/* net/rras/ras/ppp/common/pwutil.c: ReverseString / EncodePw / DecodePw */
static void reverse_bytes(uint8_t *buf, uint32_t len) {
    uint32_t i = 0u;
    uint32_t j;
    uint8_t t;
    if (len < 2u) {
        return;
    }
    j = len - 1u;
    while (i < j) {
        t = buf[i];
        buf[i] = buf[j];
        buf[j] = t;
        ++i;
        --j;
    }
}

static void encode_pw_inplace(uint8_t seed, uint8_t *buf, uint32_t len) {
    uint32_t i;
    reverse_bytes(buf, len);
    for (i = 0u; i < len; ++i) {
        if (buf[i] != seed) {
            buf[i] = (uint8_t)(buf[i] ^ seed);
        }
    }
}

static void wipe_session(PapSession *s) {
    zero_bytes((uint8_t *)s, (uint32_t)sizeof(PapSession));
}

static PapSession *get_session(uint32_t handle) {
    if (handle >= PAP_MAX_SESSIONS) {
        return 0;
    }
    if (!g_sessions[handle].in_use) {
        return 0;
    }
    return &g_sessions[handle];
}

/* ------------------------------------------------------------------------- */
/* Internal protocol routines matching raspap.c                              */
/* ------------------------------------------------------------------------- */

/* raspap.c: PapBegin credential length validation */
static uint32_t validate_credentials(
    uint32_t cb_user,
    uint32_t cb_domain,
    uint32_t cb_password) {
    if (cb_user > UNLEN) {
        return ERROR_INVALID_PARAMETER;
    }
    if (cb_domain > DNLEN) {
        return ERROR_INVALID_PARAMETER;
    }
    /* Exact check from raspap.c: cbDomain + 1 + cbUserName > 255 */
    if (cb_domain + 1u + cb_user > PAP_MAX_PEER_ID_LEN) {
        return ERROR_INVALID_PARAMETER;
    }
    /* Exact check from raspap.c: cbPassword > max(PWLEN, 255) == 256 */
    if (cb_password > PAP_MAX_PASSWORD_LEN) {
        return ERROR_INVALID_PARAMETER;
    }
    return NO_ERROR;
}

/* raspap.c: GetCredentialsFromRequest */
static uint32_t parse_auth_req(
    const uint8_t *pkt,
    uint32_t pkt_buf_len,
    uint8_t *out_ident,
    uint32_t *out_ident_len,
    uint8_t *out_pass,
    uint32_t *out_pass_len) {
    uint32_t cb_packet;
    uint32_t cb_peer_id;
    uint32_t cb_password;
    uint32_t off_pass_len;

    if (pkt_buf_len < PPP_CONFIG_HDR_LEN) {
        return ERRORBADPACKET;
    }
    cb_packet = read_be16(pkt + 2u);
    if (cb_packet > pkt_buf_len) {
        return ERRORBADPACKET;
    }
    if (cb_packet < PPP_CONFIG_HDR_LEN + 1u) {
        return ERRORBADPACKET;
    }

    cb_peer_id = (uint32_t)pkt[PPP_CONFIG_HDR_LEN];
    if (cb_packet < PPP_CONFIG_HDR_LEN + 1u + cb_peer_id) {
        return ERRORBADPACKET;
    }
    if (cb_peer_id > UNLEN + DNLEN + 1u) {
        return ERRORBADPACKET;
    }

    off_pass_len = PPP_CONFIG_HDR_LEN + 1u + cb_peer_id;
    if (cb_packet < off_pass_len + 1u) {
        return ERRORBADPACKET;
    }
    cb_password = (uint32_t)pkt[off_pass_len];
    if (cb_packet < off_pass_len + 1u + cb_password) {
        return ERRORBADPACKET;
    }
    if (cb_password > PWLEN) {
        return ERRORBADPACKET;
    }

    copy_bytes(out_ident, pkt + PPP_CONFIG_HDR_LEN + 1u, cb_peer_id);
    out_ident[cb_peer_id] = 0u;
    *out_ident_len = cb_peer_id;

    copy_bytes(out_pass, pkt + off_pass_len + 1u, cb_password);
    out_pass[cb_password] = 0u;
    *out_pass_len = cb_password;

    return NO_ERROR;
}

/* raspap.c: GetErrorFromNak
 * Note: NT 5.1 raspap.c:429 wrote (*pcbMsg > 2 && pchMsg[0] == 'E' || pchMsg[1] == '=')
 * with loose || precedence. Here we require both 'E' and '=' and check cb_packet bounds.
 */
static uint32_t parse_error_from_nak(const uint8_t *pkt, uint32_t pkt_buf_len) {
    uint32_t dw_error = 0u;
    uint32_t cb_packet;
    uint32_t cb_msg;
    uint32_t i;
    const uint8_t *pch_msg;

    if (pkt_buf_len < PPP_CONFIG_HDR_LEN) {
        return ERROR_AUTHENTICATION_FAILURE;
    }
    cb_packet = read_be16(pkt + 2u);
    if (cb_packet > pkt_buf_len || cb_packet <= PPP_CONFIG_HDR_LEN) {
        return ERROR_AUTHENTICATION_FAILURE;
    }

    cb_msg = (uint32_t)pkt[PPP_CONFIG_HDR_LEN];
    if (PPP_CONFIG_HDR_LEN + 1u + cb_msg > cb_packet) {
        cb_msg = cb_packet - PPP_CONFIG_HDR_LEN - 1u;
    }

    if (cb_msg > 2u) {
        pch_msg = pkt + PPP_CONFIG_HDR_LEN + 1u;
        if (pch_msg[0] == (uint8_t)'E' && pch_msg[1] == (uint8_t)'=') {
            for (i = 2u; i < cb_msg; ++i) {
                uint8_t c = pch_msg[i];
                if (c < (uint8_t)'0' || c > (uint8_t)'9') {
                    break;
                }
                /* Saturate to avoid 32-bit overflow */
                if (dw_error <= 429496728u) {
                    dw_error = dw_error * 10u + (uint32_t)(c - (uint8_t)'0');
                }
            }
        }
    }

    if (dw_error == 0u) {
        dw_error = ERROR_AUTHENTICATION_FAILURE;
    }
    return dw_error;
}

/* raspap.c: PapExtractMessage */
static uint32_t extract_reply_msg(
    const uint8_t *pkt,
    uint32_t pkt_buf_len,
    uint8_t *out_msg,
    uint32_t max_out) {
    uint32_t cb_packet;
    uint32_t num_bytes;

    if (pkt_buf_len < PPP_CONFIG_HDR_LEN) {
        return 0u;
    }
    cb_packet = read_be16(pkt + 2u);
    if (cb_packet > pkt_buf_len || cb_packet <= PPP_CONFIG_HDR_LEN + 1u) {
        return 0u;
    }

    num_bytes = cb_packet - PPP_CONFIG_HDR_LEN - 1u;
    if (num_bytes >= max_out) {
        num_bytes = max_out - 1u;
    }
    copy_bytes(out_msg, pkt + PPP_CONFIG_HDR_LEN + 1u, num_bytes);
    out_msg[num_bytes] = 0u;
    return num_bytes;
}

/* raspap.c: PapMakeRequestMessage */
static uint32_t build_auth_req(
    uint8_t id,
    const uint8_t *ident,
    uint32_t ident_len,
    const uint8_t *pass,
    uint32_t pass_len,
    uint8_t *out_buf,
    uint32_t out_cap) {
    uint32_t total_len;
    if (ident_len > PAP_MAX_PEER_ID_LEN || pass_len > 255u) {
        return 0u;
    }
    total_len = PPP_CONFIG_HDR_LEN + 1u + ident_len + 1u + pass_len;
    if (total_len > out_cap) {
        return 0u;
    }

    out_buf[0] = (uint8_t)PAPCODE_Req;
    out_buf[1] = id;
    write_be16(out_buf + 2u, total_len);
    out_buf[PPP_CONFIG_HDR_LEN] = (uint8_t)ident_len;
    copy_bytes(out_buf + PPP_CONFIG_HDR_LEN + 1u, ident, ident_len);
    out_buf[PPP_CONFIG_HDR_LEN + 1u + ident_len] = (uint8_t)pass_len;
    copy_bytes(out_buf + PPP_CONFIG_HDR_LEN + 2u + ident_len, pass, pass_len);
    return total_len;
}

/* raspap.c: PapMakeResultMessage */
static uint32_t build_result_msg(
    uint32_t dw_error,
    uint8_t id,
    const uint8_t *reply_msg,
    uint32_t reply_len,
    uint8_t *out_buf,
    uint32_t out_cap) {
    uint32_t cb_msg = 0u;
    uint32_t total_len;
    uint32_t room;
    uint8_t *pch_msg;

    if (out_cap < PPP_CONFIG_HDR_LEN + 1u) {
        return 0u;
    }

    out_buf[1] = id;
    pch_msg = out_buf + PPP_CONFIG_HDR_LEN + 1u;

    if (dw_error == NO_ERROR) {
        out_buf[0] = (uint8_t)PAPCODE_Ack;
        cb_msg = 0u;
    } else {
        uint32_t num_len;
        if (out_cap < PPP_CONFIG_HDR_LEN + 1u + 12u) {
            return 0u;
        }
        out_buf[0] = (uint8_t)PAPCODE_Nak;
        pch_msg[0] = (uint8_t)'E';
        pch_msg[1] = (uint8_t)'=';
        num_len = format_u32_dec(dw_error, pch_msg + 2u, out_cap - PPP_CONFIG_HDR_LEN - 3u);
        cb_msg = 2u + num_len;
    }

    if (reply_msg != 0 && reply_len > 0u) {
        uint32_t copy_len = reply_len;
        if (copy_len + cb_msg > PAP_MAX_MSG_LEN) {
            copy_len = PAP_MAX_MSG_LEN - cb_msg;
        }
        room = out_cap - PPP_CONFIG_HDR_LEN - 1u - cb_msg;
        if (copy_len > room) {
            copy_len = room;
        }
        copy_bytes(pch_msg + cb_msg, reply_msg, copy_len);
        cb_msg += copy_len;
    }

    total_len = PPP_CONFIG_HDR_LEN + 1u + cb_msg;
    out_buf[PPP_CONFIG_HDR_LEN] = (uint8_t)cb_msg;
    write_be16(out_buf + 2u, total_len);
    return total_len;
}

/* ------------------------------------------------------------------------- */
/* Exported WASM API                                                         */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t pap_get_protocol_id(void) {
    return PPP_PAP_PROTOCOL;
}

WASM_EXPORT uint32_t pap_get_recognize_count(void) {
    return PAP_RECOGNIZE;
}

WASM_EXPORT uint32_t pap_get_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t pap_get_io_buf_size(void) {
    return PAP_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t pap_get_tx_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_tx_buf;
}

WASM_EXPORT uint32_t pap_get_rx_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_rx_buf;
}

WASM_EXPORT uint32_t pap_get_user_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_user_buf;
}

WASM_EXPORT uint32_t pap_get_domain_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_domain_buf;
}

WASM_EXPORT uint32_t pap_get_pass_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_pass_buf;
}

WASM_EXPORT uint32_t pap_get_reply_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_reply_buf;
}

WASM_EXPORT uint32_t pap_get_ident_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_ident_buf;
}

WASM_EXPORT uint32_t pap_get_last_ident_len(void) { return g_last_ident_len; }
WASM_EXPORT uint32_t pap_get_last_pass_len(void)  { return g_last_pass_len; }
WASM_EXPORT uint32_t pap_get_last_reply_len(void) { return g_last_reply_len; }
WASM_EXPORT uint32_t pap_get_last_tx_len(void)    { return g_last_tx_len; }
WASM_EXPORT uint32_t pap_get_last_error(void)     { return g_last_error; }
WASM_EXPORT uint32_t pap_get_last_action(void)    { return g_last_action; }
WASM_EXPORT uint32_t pap_get_last_id_expected(void) { return g_last_id_expected; }
WASM_EXPORT uint32_t pap_get_last_code(void)      { return g_last_code; }
WASM_EXPORT uint32_t pap_get_last_id(void)        { return g_last_id; }
WASM_EXPORT uint32_t pap_get_last_pkt_len(void)   { return g_last_pkt_len; }

/* PapInit: resets subsystem state and sets fFollowStrictSequencing */
WASM_EXPORT uint32_t pap_init(uint32_t strict_sequencing) {
    uint32_t i;
    for (i = 0u; i < PAP_MAX_SESSIONS; ++i) {
        wipe_session(&g_sessions[i]);
    }
    for (i = 0u; i < PAP_STAT_COUNT; ++i) {
        g_stats[i] = 0u;
    }
    g_next_id_pap = 0u;
    g_strict_sequencing = strict_sequencing ? 1u : 0u;
    g_rng_state = 0x13579BDFu;
    g_last_ident_len = 0u;
    g_last_pass_len = 0u;
    g_last_reply_len = 0u;
    g_last_tx_len = 0u;
    g_last_error = 0u;
    g_last_action = 0u;
    g_last_id_expected = 0u;
    g_last_code = 0u;
    g_last_id = 0u;
    g_last_pkt_len = 0u;
    return NO_ERROR;
}

WASM_EXPORT void pap_set_strict_sequencing(uint32_t enabled) {
    g_strict_sequencing = enabled ? 1u : 0u;
}

WASM_EXPORT uint32_t pap_get_strict_sequencing(void) {
    return (uint32_t)g_strict_sequencing;
}

WASM_EXPORT uint32_t pap_get_next_id(void) {
    return (uint32_t)g_next_id_pap;
}

WASM_EXPORT void pap_set_next_id(uint8_t next_id) {
    g_next_id_pap = next_id;
}

WASM_EXPORT uint32_t pap_get_stat(uint32_t idx) {
    if (idx >= PAP_STAT_COUNT) {
        return 0u;
    }
    return g_stats[idx];
}

WASM_EXPORT void pap_reset_stats(void) {
    uint32_t i;
    for (i = 0u; i < PAP_STAT_COUNT; ++i) {
        g_stats[i] = 0u;
    }
}

/* Public credential bounds check (PapBegin) */
WASM_EXPORT uint32_t pap_validate_credentials(
    uint32_t cb_user,
    uint32_t cb_domain,
    uint32_t cb_password) {
    return validate_credentials(cb_user, cb_domain, cb_password);
}

/* Public EncodePw/DecodePw wrapper on g_io_buf */
WASM_EXPORT uint32_t pap_encode_pw(uint8_t seed, uint32_t len) {
    if (len > PAP_IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    encode_pw_inplace(seed, g_io_buf, len);
    return NO_ERROR;
}

/* Public standalone packet builder: Authenticate-Req into g_tx_buf */
WASM_EXPORT uint32_t pap_build_req(
    uint8_t id,
    uint32_t ident_len,
    uint32_t pass_len) {
    uint32_t len;
    if (ident_len > PAP_MAX_PEER_ID_LEN || pass_len > 255u) {
        return 0u;
    }
    len = build_auth_req(id, g_ident_buf, ident_len, g_pass_buf, pass_len,
                         g_tx_buf, PAP_IO_BUF_SIZE);
    if (len > 0u) {
        g_stats[PAP_STAT_REQ_BUILT]++;
        g_last_tx_len = len;
    }
    return len;
}

/* Public standalone packet builder: Authenticate-Ack / Authenticate-Nak into g_tx_buf */
WASM_EXPORT uint32_t pap_build_result(
    uint32_t dw_error,
    uint8_t id,
    uint32_t reply_len) {
    uint32_t len;
    if (reply_len > PAP_REPLY_BUF_SIZE) {
        reply_len = PAP_REPLY_BUF_SIZE;
    }
    len = build_result_msg(dw_error, id, g_reply_buf, reply_len,
                           g_tx_buf, PAP_IO_BUF_SIZE);
    if (len > 0u) {
        if (dw_error == NO_ERROR) {
            g_stats[PAP_STAT_ACK_BUILT]++;
        } else {
            g_stats[PAP_STAT_NAK_BUILT]++;
        }
        g_last_tx_len = len;
    }
    return len;
}

/* Public standalone packet parser for g_rx_buf */
WASM_EXPORT uint32_t pap_parse_packet(uint32_t buf_len) {
    uint32_t cb_packet;
    uint32_t code;
    uint32_t err;

    g_last_ident_len = 0u;
    g_last_pass_len = 0u;
    g_last_reply_len = 0u;
    g_last_error = NO_ERROR;
    g_last_code = 0u;
    g_last_id = 0u;
    g_last_pkt_len = 0u;

    if (buf_len < PPP_CONFIG_HDR_LEN || buf_len > PAP_IO_BUF_SIZE) {
        g_stats[PAP_STAT_BAD_PACKETS]++;
        return ERRORBADPACKET;
    }

    code = (uint32_t)g_rx_buf[0];
    cb_packet = read_be16(g_rx_buf + 2u);
    if (cb_packet < PPP_CONFIG_HDR_LEN || cb_packet > buf_len) {
        g_stats[PAP_STAT_BAD_PACKETS]++;
        return ERRORBADPACKET;
    }

    g_last_code = code;
    g_last_id = (uint32_t)g_rx_buf[1];
    g_last_pkt_len = cb_packet;

    if (code == PAPCODE_Req) {
        err = parse_auth_req(g_rx_buf, buf_len,
                             g_ident_buf, &g_last_ident_len,
                             g_pass_buf, &g_last_pass_len);
        if (err != NO_ERROR) {
            g_stats[PAP_STAT_BAD_PACKETS]++;
            return err;
        }
        g_stats[PAP_STAT_REQ_PARSED]++;
        return NO_ERROR;
    }

    if (code == PAPCODE_Ack) {
        g_last_reply_len = extract_reply_msg(g_rx_buf, buf_len,
                                             g_reply_buf, PAP_REPLY_BUF_SIZE);
        g_stats[PAP_STAT_ACK_PARSED]++;
        return NO_ERROR;
    }

    if (code == PAPCODE_Nak) {
        g_last_reply_len = extract_reply_msg(g_rx_buf, buf_len,
                                             g_reply_buf, PAP_REPLY_BUF_SIZE);
        g_last_error = parse_error_from_nak(g_rx_buf, buf_len);
        g_stats[PAP_STAT_NAK_PARSED]++;
        return NO_ERROR;
    }

    g_stats[PAP_STAT_BAD_PACKETS]++;
    return ERRORBADPACKET;
}

/* PapBegin: allocate a session slot. Returns handle (0..15) or 0xFFFFFFFF on error.
 * For client sessions, reads g_user_buf/g_domain_buf/g_pass_buf with explicit lengths.
 * If validation fails, check pap_get_last_error() for ERROR_INVALID_PARAMETER or ERROR_NOT_ENOUGH_MEMORY.
 */
WASM_EXPORT uint32_t pap_begin(
    uint32_t f_server,
    uint32_t h_port,
    uint32_t user_len,
    uint32_t domain_len,
    uint32_t pass_len) {
    uint32_t i;
    uint32_t err;
    uint32_t pos;
    PapSession *s = 0;
    uint32_t handle = 0xFFFFFFFFu;

    for (i = 0u; i < PAP_MAX_SESSIONS; ++i) {
        if (!g_sessions[i].in_use) {
            s = &g_sessions[i];
            handle = i;
            break;
        }
    }
    if (s == 0) {
        g_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return 0xFFFFFFFFu;
    }

    wipe_session(s);
    s->in_use = 1u;
    s->f_server = f_server ? 1u : 0u;
    s->ch_seed = next_encode_seed();
    s->state = PS_Initial;

    if (!s->f_server) {
        uint32_t actual_user = bounded_strlen(g_user_buf, user_len);
        uint32_t actual_domain = bounded_strlen(g_domain_buf, domain_len);
        uint32_t actual_pass = bounded_strlen(g_pass_buf, pass_len);

        err = validate_credentials(actual_user, actual_domain, actual_pass);
        if (err != NO_ERROR) {
            wipe_session(s);
            g_last_error = err;
            return 0xFFFFFFFFu;
        }

        pos = 0u;
        if (actual_domain > 0u) {
            copy_bytes(s->sz_account, g_domain_buf, actual_domain);
            pos = actual_domain;
            s->sz_account[pos++] = (uint8_t)'\\';
        }
        copy_bytes(s->sz_account + pos, g_user_buf, actual_user);
        pos += actual_user;
        s->sz_account[pos] = 0u;
        s->account_len = pos;

        copy_bytes(s->sz_password, g_pass_buf, actual_pass);
        s->sz_password[actual_pass] = 0u;
        s->password_len = actual_pass;
        encode_pw_inplace(s->ch_seed, s->sz_password, s->password_len);
    } else {
        s->h_port = h_port;
    }

    g_stats[PAP_STAT_SESSIONS_CREATED]++;
    g_last_error = NO_ERROR;
    return handle;
}

/* PapEnd */
WASM_EXPORT uint32_t pap_end(uint32_t handle) {
    PapSession *s = get_session(handle);
    if (s == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    wipe_session(s);
    g_stats[PAP_STAT_SESSIONS_ENDED]++;
    return NO_ERROR;
}

WASM_EXPORT uint32_t pap_get_session_state(uint32_t handle) {
    PapSession *s = get_session(handle);
    if (s == 0) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)s->state;
}

WASM_EXPORT uint32_t pap_get_session_retries(uint32_t handle) {
    PapSession *s = get_session(handle);
    if (s == 0) {
        return 0u;
    }
    return s->retry_count;
}

WASM_EXPORT uint32_t pap_get_session_timeouts(uint32_t handle) {
    PapSession *s = get_session(handle);
    if (s == 0) {
        return 0u;
    }
    return s->timeout_count;
}

WASM_EXPORT uint32_t pap_get_session_id_sent(uint32_t handle) {
    PapSession *s = get_session(handle);
    if (s == 0) {
        return 0u;
    }
    return (uint32_t)s->b_id_sent;
}

WASM_EXPORT uint32_t pap_get_session_last_id_rx(uint32_t handle) {
    PapSession *s = get_session(handle);
    if (s == 0) {
        return 0u;
    }
    return (uint32_t)s->b_last_id_received;
}

/* PapCMakeMessage (client state machine)
 * has_rx == 0 indicates timeout / initial send.
 * Returns APA_* action and updates g_last_tx_len, g_last_id_expected, g_last_error.
 */
WASM_EXPORT uint32_t pap_client_step(
    uint32_t handle,
    uint32_t has_rx,
    uint32_t rx_len) {
    PapSession *s = get_session(handle);
    uint8_t tmp_pw[PAP_PASSWORD_BUF_SIZE];
    uint32_t code;
    uint8_t id;

    g_last_tx_len = 0u;
    g_last_error = NO_ERROR;
    g_last_id_expected = 0u;
    g_last_reply_len = 0u;

    if (s == 0 || s->f_server) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_last_action = APA_NoAction;
        return APA_NoAction;
    }

    if (!has_rx && s->state != PS_Initial) {
        s->state = PS_Initial;
        s->timeout_count++;
        s->retry_count++;
        g_stats[PAP_STAT_TIMEOUTS]++;
    }

    switch (s->state) {
        case PS_Initial: {
            uint32_t tx_len;
            uint32_t pw_len = s->password_len;
            if (pw_len > 255u) {
                pw_len = 255u;
            }
            copy_bytes(tmp_pw, s->sz_password, s->password_len);
            encode_pw_inplace(s->ch_seed, tmp_pw, s->password_len);

            g_last_id_expected = (uint32_t)g_next_id_pap;
            s->b_id_sent = g_next_id_pap++;
            tx_len = build_auth_req(s->b_id_sent,
                                    s->sz_account, s->account_len,
                                    tmp_pw, pw_len,
                                    g_tx_buf, PAP_IO_BUF_SIZE);
            zero_bytes(tmp_pw, PAP_PASSWORD_BUF_SIZE);

            if (tx_len == 0u) {
                g_last_error = ERROR_INVALID_PARAMETER;
                g_last_action = APA_Done;
                s->state = PS_Done;
                return APA_Done;
            }
            g_last_tx_len = tx_len;
            g_stats[PAP_STAT_REQ_BUILT]++;
            s->state = PS_RequestSent;
            s->last_action = APA_SendWithTimeout;
            g_last_action = APA_SendWithTimeout;
            return APA_SendWithTimeout;
        }

        case PS_RequestSent: {
            if (!has_rx || rx_len < PPP_CONFIG_HDR_LEN || rx_len > PAP_IO_BUF_SIZE) {
                g_stats[PAP_STAT_BAD_PACKETS]++;
                g_last_action = APA_NoAction;
                return APA_NoAction;
            }
            if (read_be16(g_rx_buf + 2u) > rx_len ||
                read_be16(g_rx_buf + 2u) < PPP_CONFIG_HDR_LEN) {
                g_stats[PAP_STAT_BAD_PACKETS]++;
                g_last_action = APA_NoAction;
                return APA_NoAction;
            }

            code = (uint32_t)g_rx_buf[0];
            id = g_rx_buf[1];

            if (id != s->b_id_sent && g_strict_sequencing) {
                g_stats[PAP_STAT_SEQ_DROPS]++;
                g_last_action = APA_NoAction;
                return APA_NoAction;
            }

            s->f_retry = 0u;
            g_last_reply_len = extract_reply_msg(g_rx_buf, rx_len,
                                                 g_reply_buf, PAP_REPLY_BUF_SIZE);
            copy_bytes(s->sz_reply_msg, g_reply_buf, g_last_reply_len);
            s->sz_reply_msg[g_last_reply_len] = 0u;
            s->reply_len = g_last_reply_len;

            if (code == PAPCODE_Ack) {
                g_stats[PAP_STAT_ACK_PARSED]++;
                g_stats[PAP_STAT_AUTH_OK]++;
                s->result_error = NO_ERROR;
                s->last_error = NO_ERROR;
                s->last_action = APA_Done;
                s->state = PS_Done;
                g_last_error = NO_ERROR;
                g_last_action = APA_Done;
                return APA_Done;
            } else if (code == PAPCODE_Nak) {
                uint32_t err = parse_error_from_nak(g_rx_buf, rx_len);
                g_stats[PAP_STAT_NAK_PARSED]++;
                g_stats[PAP_STAT_AUTH_FAIL]++;
                s->result_error = err;
                s->last_error = err;
                s->last_action = APA_Done;
                s->state = PS_Done;
                g_last_error = err;
                g_last_action = APA_Done;
                return APA_Done;
            } else {
                g_stats[PAP_STAT_BAD_PACKETS]++;
                g_last_action = APA_NoAction;
                return APA_NoAction;
            }
        }

        default:
            g_last_action = APA_NoAction;
            return APA_NoAction;
    }
}

/* PapSMakeMessage (server state machine)
 * auth_complete == 1 supplies backend auth completion (auth_error, auth_result_code, reply_len in g_reply_buf).
 */
WASM_EXPORT uint32_t pap_server_step(
    uint32_t handle,
    uint32_t has_rx,
    uint32_t rx_len,
    uint32_t auth_complete,
    uint32_t auth_error,
    uint32_t auth_result_code,
    uint32_t reply_len) {
    PapSession *s = get_session(handle);

    g_last_tx_len = 0u;
    g_last_error = NO_ERROR;
    g_last_ident_len = 0u;
    g_last_pass_len = 0u;

    if (s == 0 || !s->f_server) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_last_action = APA_NoAction;
        return APA_NoAction;
    }

    if (reply_len > PAP_REPLY_BUF_SIZE) {
        reply_len = PAP_REPLY_BUF_SIZE;
    }

    switch (s->state) {
        case PS_Initial:
            s->state = PS_WaitForRequest;
            s->last_action = APA_NoAction;
            g_last_action = APA_NoAction;
            return APA_NoAction;

        case PS_WaitForRequest: {
            uint32_t err;
            uint32_t ident_len = 0u;
            uint32_t pass_len = 0u;
            if (!has_rx) {
                g_last_action = APA_NoAction;
                return APA_NoAction;
            }
            if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > PAP_IO_BUF_SIZE) {
                g_stats[PAP_STAT_BAD_PACKETS]++;
                g_last_action = APA_NoAction;
                return APA_NoAction;
            }
            if (g_rx_buf[0] != (uint8_t)PAPCODE_Req) {
                g_stats[PAP_STAT_BAD_PACKETS]++;
                g_last_action = APA_NoAction;
                return APA_NoAction;
            }

            err = parse_auth_req(g_rx_buf, rx_len,
                                 g_ident_buf, &ident_len,
                                 g_pass_buf, &pass_len);
            if (err != NO_ERROR) {
                g_stats[PAP_STAT_BAD_PACKETS]++;
                g_last_action = APA_NoAction;
                return APA_NoAction;
            }

            g_last_ident_len = ident_len;
            g_last_pass_len = pass_len;
            g_stats[PAP_STAT_REQ_PARSED]++;
            s->b_last_id_received = g_rx_buf[1];

            /* Store username truncated to UNLEN */
            if (ident_len > UNLEN) {
                ident_len = UNLEN;
            }
            copy_bytes(s->sz_user_name, g_ident_buf, ident_len);
            s->sz_user_name[ident_len] = 0u;

            s->state = PS_WaitForAuthenticationToComplete;
            s->last_action = APA_Authenticate;
            g_last_action = APA_Authenticate;
            return APA_Authenticate;
        }

        case PS_WaitForAuthenticationToComplete: {
            if (!auth_complete) {
                if (has_rx && rx_len >= PPP_CONFIG_HDR_LEN && rx_len <= PAP_IO_BUF_SIZE) {
                    s->b_last_id_received = g_rx_buf[1];
                }
                g_last_action = APA_NoAction;
                return APA_NoAction;
            }

            if (auth_error != NO_ERROR) {
                g_last_error = auth_error;
                g_last_action = APA_Done;
                s->state = PS_Done;
                s->result_error = auth_error;
                s->result_action = APA_Done;
                s->has_result = 1u;
                return APA_Done;
            }

            s->result_error = auth_result_code;
            s->result_action = APA_SendAndDone;
            s->has_result = 1u;
            s->state = PS_Done;

            if (auth_result_code == NO_ERROR) {
                g_stats[PAP_STAT_AUTH_OK]++;
            } else {
                g_stats[PAP_STAT_AUTH_FAIL]++;
            }
            /* Fall through to PS_Done per raspap.c */
        }

        case PS_Done: {
            uint32_t tx_len;
            if (!has_rx && !auth_complete) {
                g_last_action = APA_NoAction;
                return APA_NoAction;
            }
            if (has_rx && rx_len >= PPP_CONFIG_HDR_LEN && rx_len <= PAP_IO_BUF_SIZE) {
                s->b_last_id_received = g_rx_buf[1];
                if (!auth_complete) {
                    g_stats[PAP_STAT_REPLAYS]++;
                }
            }
            tx_len = build_result_msg(s->result_error,
                                      s->b_last_id_received,
                                      g_reply_buf, reply_len,
                                      g_tx_buf, PAP_IO_BUF_SIZE);
            if (tx_len > 0u) {
                if (s->result_error == NO_ERROR) {
                    g_stats[PAP_STAT_ACK_BUILT]++;
                } else {
                    g_stats[PAP_STAT_NAK_BUILT]++;
                }
                g_last_tx_len = tx_len;
            }
            g_last_error = s->result_error;
            g_last_action = s->result_action;
            return s->result_action;
        }

        default:
            g_last_action = APA_NoAction;
            return APA_NoAction;
    }
}
