/*
 * NT 5.1 (Windows XP SP1) Remote Boot UDP Login Utility (udplogin)
 * Standalone freestanding C->WASM port.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   base/remoteboot/udplogin/udplogin.c
 *       SOCKET_NUMBER (0x3412), BUFFER_SIZE (3072), MAXIMUM_FRAGMENT_LENGTH (1400),
 *       SEAL_MESSAGES (1), SCREEN_COUNT (5), ScreenNames, ErrorScreen,
 *       CLIENT_STATE, DumpBuffer, PrintTime, PrintStatus, SendUdpMessage,
 *       and main loop handling NEG/CHL/AUT/RES/EXIT/REQ/RSP/ERR packets.
 *   public/internal/base/inc/oscpkt.h
 *       4-byte packet signatures (\x81NEG..\x82SPS), LOGIN_PACKET, SIGNED_PACKET,
 *       FRAGMENT_PACKET, and offset macros.
 *   public/sdk/inc/ntlmsp.h
 *       NTLMSSP_MESSAGE_SIGNATURE (16 bytes), NTLM_SIGN_VERSION (1).
 *   public/sdk/inc/winerror.h
 *       ERROR_* and SEC_E_* status codes used by PrintStatus.
 *   public/sdk/inc/lmerr.h
 *       NERR_BASE (2100) and NERR_* status codes used by PrintStatus.
 *
 * Freestanding wasm32 rules:
 *   - static buffers only (no heap allocation)
 *   - static byte loops instead of memcpy / memset / struct copies
 *   - uint8_t / uint32_t parameters (no 64-bit ops)
 *   - plain ASCII only
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants from base/remoteboot/udplogin/udplogin.c                 */
/* ------------------------------------------------------------------------- */

#define SEAL_MESSAGES               1u
#define SOCKET_NUMBER               0x3412u
#define BUFFER_SIZE                 3072u
#define MAXIMUM_FRAGMENT_LENGTH     1400u
#define TEMP_MESSAGE_SIZE           1500u
#define SCREEN_COUNT                5u
#define MAX_SCREEN_NAME_BYTES       20u
#define MAX_SCREEN_BUF_BYTES        1024u
#define MAX_SEQ_MOD                 10000u
#define DUMP_NUM_CHARS              16u
#define MAX_FRAGS                   4u
#define OUT_BUF_SIZE                4096u
#define MAX_CHAL_TOKEN_BYTES        64u

/* ------------------------------------------------------------------------- */
/* Packet layout constants from public/internal/base/inc/oscpkt.h            */
/* and public/sdk/inc/ntlmsp.h                                               */
/* ------------------------------------------------------------------------- */

#define NTLM_SIGN_VERSION               1u
#define NTLMSSP_MESSAGE_SIGNATURE_SIZE  16u

#define LOGIN_PACKET_DATA_OFFSET        8u

#define SIGNED_PACKET_DATA_OFFSET       36u
#define SIGNED_PACKET_EMPTY_LENGTH      28u
#define SIGNED_PACKET_ERROR_LENGTH      12u

#define FRAGMENT_PACKET_DATA_OFFSET     16u
#define FRAGMENT_PACKET_EMPTY_LENGTH    8u

/* ------------------------------------------------------------------------- */
/* Status codes from public/sdk/inc/lmerr.h and winerror.h                   */
/* ------------------------------------------------------------------------- */

#define NERR_BASE                       2100u
#define NERR_Success                    0u
#define NERR_NetNotStarted              (NERR_BASE + 2u)
#define NERR_ServerNotStarted           (NERR_BASE + 14u)
#define NERR_WkstaNotStarted            (NERR_BASE + 38u)
#define NERR_BrowserNotStarted          (NERR_BASE + 39u)
#define NERR_BadTransactConfig          (NERR_BASE + 41u)
#define NERR_ServiceNotInstalled        (NERR_BASE + 84u)
#define NERR_DCNotFound                 (NERR_BASE + 353u)

#define ERROR_SUCCESS                   0u
#define ERROR_FILE_NOT_FOUND            2u
#define ERROR_ACCESS_DENIED             5u
#define ERROR_NOT_SUPPORTED             50u
#define ERROR_BAD_NETPATH               53u
#define ERROR_NO_LOGON_SERVERS          1311u
#define ERROR_LOGON_FAILURE             1326u
#define ERROR_NO_SUCH_DOMAIN            1355u
#define ERROR_NO_TRUST_LSA_SECRET       1786u
#define ERROR_NO_TRUST_SAM_ACCOUNT      1787u
#define ERROR_DOMAIN_TRUST_INCONSISTENT 1810u

#define SEC_E_INSUFFICIENT_MEMORY       0x80090300u
#define SEC_E_INVALID_HANDLE            0x80090301u
#define SEC_E_UNSUPPORTED_FUNCTION      0x80090302u
#define SEC_E_INTERNAL_ERROR            0x80090304u
#define SEC_E_NOT_OWNER                 0x80090306u
#define SEC_E_CANNOT_INSTALL            0x80090307u
#define SEC_E_INVALID_TOKEN             0x80090308u
#define SEC_E_CANNOT_PACK               0x80090309u
#define SEC_E_QOP_NOT_SUPPORTED         0x8009030Au
#define SEC_E_NO_IMPERSONATION          0x8009030Bu
#define SEC_E_LOGON_DENIED              0x8009030Cu
#define SEC_E_UNKNOWN_CREDENTIALS       0x8009030Du
#define SEC_E_NO_CREDENTIALS            0x8009030Eu
#define SEC_E_MESSAGE_ALTERED           0x8009030Fu
#define SEC_E_OUT_OF_SEQUENCE           0x80090310u
#define SEC_E_BAD_PKGID                 0x80090316u
#define SEC_E_NO_SPM                    SEC_E_INTERNAL_ERROR
#define SEC_E_NOT_SUPPORTED             SEC_E_UNSUPPORTED_FUNCTION

/* ------------------------------------------------------------------------- */
/* Signature classification IDs (from oscpkt.h + udplogin.c "EXIT")          */
/* ------------------------------------------------------------------------- */

#define SIG_UNKNOWN                     0u
#define SIG_NEGOTIATE                   1u  /* \x81NEG */
#define SIG_CHALLENGE                   2u  /* \x82CHL */
#define SIG_AUTHENTICATE                3u  /* \x81AUT */
#define SIG_AUTHENTICATE_FLIPPED        4u  /* \x81AU2 */
#define SIG_RESULT                      5u  /* \x82RES */
#define SIG_REQUEST_UNSIGNED            6u  /* \x81RQU */
#define SIG_RESPONSE_UNSIGNED           7u  /* \x82RSU */
#define SIG_REQUEST_SIGNED              8u  /* \x81REQ */
#define SIG_RESPONSE_SIGNED             9u  /* \x82RSP */
#define SIG_ERROR_SIGNED                10u /* \x82ERR */
#define SIG_UNRECOGNIZED_CLIENT         11u /* \x82UNR */
#define SIG_LOGOFF                      12u /* \x81OFF */
#define SIG_NEGATIVE_ACK                13u /* \x82NAK */
#define SIG_NETCARD_REQUEST             14u /* \x81NCQ */
#define SIG_NETCARD_RESPONSE            15u /* \x82NCR */
#define SIG_NETCARD_ERROR               16u /* \x82NCE */
#define SIG_HAL_REQUEST                 17u /* \x81HLQ */
#define SIG_HAL_RESPONSE                18u /* \x82HLR */
#define SIG_SETUP_REQUEST               19u /* \x81SPQ */
#define SIG_SETUP_RESPONSE              20u /* \x82SPS */
#define SIG_EXIT                        21u /* EXIT */

/* ------------------------------------------------------------------------- */
/* Action return codes from udplogin_process_message                         */
/* ------------------------------------------------------------------------- */

#define UDPLOGIN_ACT_UNKNOWN            0u
#define UDPLOGIN_ACT_SEND_CHAL          1u
#define UDPLOGIN_ACT_DROP_CHAL          2u
#define UDPLOGIN_ACT_SEND_RES           3u
#define UDPLOGIN_ACT_RESEND_RES         4u
#define UDPLOGIN_ACT_DROP_RES           5u
#define UDPLOGIN_ACT_AUTH_NO_NEG        6u
#define UDPLOGIN_ACT_EXIT               7u
#define UDPLOGIN_ACT_SEND_RSPS          8u
#define UDPLOGIN_ACT_RESEND_RSPS        9u
#define UDPLOGIN_ACT_SEND_ERRS_UNAUTH   10u
#define UDPLOGIN_ACT_SEND_ERRS_VERIFY   11u
#define UDPLOGIN_ACT_BAD_SEQ            12u
#define UDPLOGIN_ACT_SHORT_PACKET       13u

/* ------------------------------------------------------------------------- */
/* Static state buffers (no heap)                                            */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint32_t context_lower;
    uint32_t context_upper;
    uint32_t context_attributes;
    uint32_t negotiate_processed;
    uint32_t authenticate_processed;
    uint32_t authenticate_status;
    uint32_t authenticate_response_len;
    uint32_t last_sequence_number;
    uint32_t last_response_len;
} CLIENT_STATE_WASM;

typedef struct {
    uint8_t  name[MAX_SCREEN_NAME_BYTES];
    uint32_t name_len;
    uint8_t  buf[MAX_SCREEN_BUF_BYTES];
    uint32_t buf_len;
    uint32_t loaded;
} SCREEN_WASM;

static const uint8_t k_sig_neg[4]  = { 0x81u, 'N', 'E', 'G' };
static const uint8_t k_sig_chl[4]  = { 0x82u, 'C', 'H', 'L' };
static const uint8_t k_sig_aut[4]  = { 0x81u, 'A', 'U', 'T' };
static const uint8_t k_sig_au2[4]  = { 0x81u, 'A', 'U', '2' };
static const uint8_t k_sig_res[4]  = { 0x82u, 'R', 'E', 'S' };
static const uint8_t k_sig_rqu[4]  = { 0x81u, 'R', 'Q', 'U' };
static const uint8_t k_sig_rsu[4]  = { 0x82u, 'R', 'S', 'U' };
static const uint8_t k_sig_req[4]  = { 0x81u, 'R', 'E', 'Q' };
static const uint8_t k_sig_rsp[4]  = { 0x82u, 'R', 'S', 'P' };
static const uint8_t k_sig_err[4]  = { 0x82u, 'E', 'R', 'R' };
static const uint8_t k_sig_unr[4]  = { 0x82u, 'U', 'N', 'R' };
static const uint8_t k_sig_off[4]  = { 0x81u, 'O', 'F', 'F' };
static const uint8_t k_sig_nak[4]  = { 0x82u, 'N', 'A', 'K' };
static const uint8_t k_sig_ncq[4]  = { 0x81u, 'N', 'C', 'Q' };
static const uint8_t k_sig_ncr[4]  = { 0x82u, 'N', 'C', 'R' };
static const uint8_t k_sig_nce[4]  = { 0x82u, 'N', 'C', 'E' };
static const uint8_t k_sig_hlq[4]  = { 0x81u, 'H', 'L', 'Q' };
static const uint8_t k_sig_hlr[4]  = { 0x82u, 'H', 'L', 'R' };
static const uint8_t k_sig_spq[4]  = { 0x81u, 'S', 'P', 'Q' };
static const uint8_t k_sig_sps[4]  = { 0x82u, 'S', 'P', 'S' };
static const uint8_t k_sig_exit[4] = { 'E', 'X', 'I', 'T' };

static const char *k_default_screen_names[SCREEN_COUNT] = {
    "SCREEN2",
    "AUTOSETUP",
    "MANSETUP",
    "REPLACE",
    "REPLACEHELP"
};

/* ErrorScreen text from base/remoteboot/udplogin/udplogin.c lines 101-105 */
static const char k_error_screen[] =
    "NAME ERROR\n"
    "TYPE NONE\n"
    "F3 REBOOT\n"
    "TEXT 10 10 ;0m Invalid screen - hit F3 to reboot\n";

static uint8_t g_in_buf[BUFFER_SIZE];
static uint8_t g_message[BUFFER_SIZE];
static uint32_t g_message_len;
static uint8_t g_last_response_buf[BUFFER_SIZE];
static uint8_t g_auth_response_buf[LOGIN_PACKET_DATA_OFFSET + 4u];
static uint8_t g_frag_bufs[MAX_FRAGS][TEMP_MESSAGE_SIZE];
static uint32_t g_frag_lens[MAX_FRAGS];
static uint32_t g_frag_count;
static uint32_t g_dropped_frags;
static uint8_t g_out_buf[OUT_BUF_SIZE];
static uint32_t g_out_len;

static uint32_t g_fail_negotiate_response;
static uint32_t g_fail_authenticate_response;
static uint32_t g_drop_last_fragment;
static uint32_t g_quiet_mode;
static uint32_t g_last_action;
static uint32_t g_session_counter;

static CLIENT_STATE_WASM g_client;
static SCREEN_WASM g_screens[SCREEN_COUNT];

/* ------------------------------------------------------------------------- */
/* Freestanding byte helpers (no libc, no 64-bit ops)                        */
/* ------------------------------------------------------------------------- */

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

static uint32_t eq_bytes(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t str_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t read_le32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static uint32_t hex_digit(uint32_t v) {
    v &= 0xFu;
    return (v < 10u) ? ('0' + v) : ('a' + (v - 10u));
}

static uint32_t out_push_byte(uint8_t b) {
    if (g_out_len < OUT_BUF_SIZE) {
        g_out_buf[g_out_len++] = b;
        return 1u;
    }
    return 0u;
}

static uint32_t out_push_cstr(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        if (!out_push_byte((uint8_t)s[i])) {
            break;
        }
        i++;
    }
    return i;
}

/* Deterministic 32-bit mixing helper for token signature tag framing */
static uint32_t fnv1a_bytes(const uint8_t *p, uint32_t n, uint32_t seed) {
    uint32_t h = seed ^ 2166136261u;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        h ^= (uint32_t)p[i];
        h *= 16777619u;
    }
    return h;
}

static void write_token_sig(uint8_t *sig_out, uint32_t seq, const uint8_t *data, uint32_t data_len) {
    uint32_t checksum = fnv1a_bytes(data, data_len, seq ^ g_client.context_lower);
    uint32_t pad = fnv1a_bytes(g_client.authenticate_response_len ? g_auth_response_buf : k_sig_res, 4u, seq);
    /* NTLMSSP_MESSAGE_SIGNATURE layout from ntlmsp.h */
    write_le32(sig_out + 0u, NTLM_SIGN_VERSION);
    write_le32(sig_out + 4u, pad);
    write_le32(sig_out + 8u, checksum);
    write_le32(sig_out + 12u, seq);
}

static uint32_t classify_sig4(const uint8_t *p) {
    if (eq_bytes(p, k_sig_neg, 4u))  return SIG_NEGOTIATE;
    if (eq_bytes(p, k_sig_chl, 4u))  return SIG_CHALLENGE;
    if (eq_bytes(p, k_sig_aut, 4u))  return SIG_AUTHENTICATE;
    if (eq_bytes(p, k_sig_au2, 4u))  return SIG_AUTHENTICATE_FLIPPED;
    if (eq_bytes(p, k_sig_res, 4u))  return SIG_RESULT;
    if (eq_bytes(p, k_sig_rqu, 4u))  return SIG_REQUEST_UNSIGNED;
    if (eq_bytes(p, k_sig_rsu, 4u))  return SIG_RESPONSE_UNSIGNED;
    if (eq_bytes(p, k_sig_req, 4u))  return SIG_REQUEST_SIGNED;
    if (eq_bytes(p, k_sig_rsp, 4u))  return SIG_RESPONSE_SIGNED;
    if (eq_bytes(p, k_sig_err, 4u))  return SIG_ERROR_SIGNED;
    if (eq_bytes(p, k_sig_unr, 4u))  return SIG_UNRECOGNIZED_CLIENT;
    if (eq_bytes(p, k_sig_off, 4u))  return SIG_LOGOFF;
    if (eq_bytes(p, k_sig_nak, 4u))  return SIG_NEGATIVE_ACK;
    if (eq_bytes(p, k_sig_ncq, 4u))  return SIG_NETCARD_REQUEST;
    if (eq_bytes(p, k_sig_ncr, 4u))  return SIG_NETCARD_RESPONSE;
    if (eq_bytes(p, k_sig_nce, 4u))  return SIG_NETCARD_ERROR;
    if (eq_bytes(p, k_sig_hlq, 4u))  return SIG_HAL_REQUEST;
    if (eq_bytes(p, k_sig_hlr, 4u))  return SIG_HAL_RESPONSE;
    if (eq_bytes(p, k_sig_spq, 4u))  return SIG_SETUP_REQUEST;
    if (eq_bytes(p, k_sig_sps, 4u))  return SIG_SETUP_RESPONSE;
    if (eq_bytes(p, k_sig_exit, 4u)) return SIG_EXIT;
    return SIG_UNKNOWN;
}

static uint32_t load_screen_internal(uint32_t slot, const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t name_start;
    uint32_t name_len = 0u;
    if (slot >= SCREEN_COUNT || len < 6u || len > MAX_SCREEN_BUF_BYTES) {
        return 0u;
    }
    /* Match udplogin.c lines 740-758: buffer must start with "NAME" */
    if (buf[0] != 'N' || buf[1] != 'A' || buf[2] != 'M' || buf[3] != 'E') {
        return 0u;
    }
    name_start = 5u;
    i = name_start;
    while (i < len && buf[i] != '\n' && buf[i] != '\r') {
        i++;
    }
    name_len = i - name_start;
    if (name_len == 0u || name_len >= MAX_SCREEN_NAME_BYTES) {
        return 0u;
    }
    zero_bytes(g_screens[slot].name, MAX_SCREEN_NAME_BYTES);
    copy_bytes(g_screens[slot].name, buf + name_start, name_len);
    g_screens[slot].name_len = name_len;
    copy_bytes(g_screens[slot].buf, buf, len);
    g_screens[slot].buf_len = len;
    g_screens[slot].loaded = 1u;
    return 1u;
}

static uint32_t loaded_screen_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < SCREEN_COUNT; i++) {
        if (g_screens[i].loaded) {
            count++;
        }
    }
    return count;
}

static uint32_t find_screen(const uint8_t *name, uint32_t name_len) {
    uint32_t k;
    for (k = 0u; k < SCREEN_COUNT; k++) {
        if (g_screens[k].loaded &&
            g_screens[k].name_len == name_len &&
            eq_bytes(g_screens[k].name, name, name_len)) {
            return k;
        }
    }
    return 0xFFFFFFFFu;
}

/* ------------------------------------------------------------------------- */
/* SendUdpMessage fragmentation logic from udplogin.c lines 513-599          */
/* ------------------------------------------------------------------------- */

static uint32_t fragment_current_message(uint32_t enable_fragment) {
    uint32_t msg_no_hdr;
    uint32_t frag_total;
    uint32_t frag_num;
    uint32_t bytes_sent;
    uint32_t bytes_this_send;
    uint8_t header[FRAGMENT_PACKET_DATA_OFFSET];

    g_frag_count = 0u;
    g_dropped_frags = 0u;

    if (g_message_len < FRAGMENT_PACKET_DATA_OFFSET || g_message_len > BUFFER_SIZE) {
        return 0u;
    }

    msg_no_hdr = g_message_len - FRAGMENT_PACKET_DATA_OFFSET;
    frag_total = (msg_no_hdr + MAXIMUM_FRAGMENT_LENGTH - 1u) / MAXIMUM_FRAGMENT_LENGTH;

    if (!enable_fragment || frag_total <= 1u) {
        if (g_message_len > TEMP_MESSAGE_SIZE) {
            /* Single unfragmented send exceeding TempMessage still copies into g_message */
            g_frag_lens[0] = g_message_len;
            g_frag_count = 1u;
            return 1u;
        }
        copy_bytes(g_frag_bufs[0], g_message, g_message_len);
        g_frag_lens[0] = g_message_len;
        g_frag_count = 1u;
        return 1u;
    }

    if (frag_total > MAX_FRAGS) {
        frag_total = MAX_FRAGS;
    }

    copy_bytes(header, g_message, FRAGMENT_PACKET_DATA_OFFSET);
    bytes_sent = 0u;

    for (frag_num = 0u; frag_num < frag_total; frag_num++) {
        if (frag_num == (frag_total - 1u)) {
            bytes_this_send = msg_no_hdr - bytes_sent;
        } else {
            bytes_this_send = MAXIMUM_FRAGMENT_LENGTH;
        }
        if (bytes_this_send + FRAGMENT_PACKET_DATA_OFFSET > TEMP_MESSAGE_SIZE) {
            bytes_this_send = TEMP_MESSAGE_SIZE - FRAGMENT_PACKET_DATA_OFFSET;
        }

        copy_bytes(g_frag_bufs[frag_num], header, FRAGMENT_PACKET_DATA_OFFSET);
        copy_bytes(
            g_frag_bufs[frag_num] + FRAGMENT_PACKET_DATA_OFFSET,
            g_message + FRAGMENT_PACKET_DATA_OFFSET + (frag_num * MAXIMUM_FRAGMENT_LENGTH),
            bytes_this_send
        );
        write_le32(g_frag_bufs[frag_num] + 4u, bytes_this_send + FRAGMENT_PACKET_EMPTY_LENGTH);
        write_le16(g_frag_bufs[frag_num] + 12u, frag_num + 1u);
        write_le16(g_frag_bufs[frag_num] + 14u, frag_total);

        if (g_drop_last_fragment && (bytes_this_send != MAXIMUM_FRAGMENT_LENGTH)) {
            g_drop_last_fragment = 0u;
            g_dropped_frags++;
            g_frag_lens[frag_num] = 0u;
        } else {
            g_frag_lens[frag_num] = bytes_this_send + FRAGMENT_PACKET_DATA_OFFSET;
            g_frag_count++;
        }

        bytes_sent += bytes_this_send;
    }

    return g_frag_count;
}

static void save_last_response(void) {
    if (g_message_len <= BUFFER_SIZE) {
        copy_bytes(g_last_response_buf, g_message, g_message_len);
        g_client.last_response_len = g_message_len;
    }
}

/* ------------------------------------------------------------------------- */
/* Exported API                                                              */
/* ------------------------------------------------------------------------- */

WASM_EXPORT void udplogin_reset(void) {
    uint32_t i;
    zero_bytes(g_in_buf, BUFFER_SIZE);
    zero_bytes(g_message, BUFFER_SIZE);
    zero_bytes(g_last_response_buf, BUFFER_SIZE);
    zero_bytes(g_auth_response_buf, LOGIN_PACKET_DATA_OFFSET + 4u);
    zero_bytes(g_out_buf, OUT_BUF_SIZE);
    for (i = 0u; i < MAX_FRAGS; i++) {
        g_frag_lens[i] = 0u;
    }
    for (i = 0u; i < SCREEN_COUNT; i++) {
        zero_bytes(g_screens[i].name, MAX_SCREEN_NAME_BYTES);
        g_screens[i].name_len = 0u;
        g_screens[i].buf_len = 0u;
        g_screens[i].loaded = 0u;
    }
    g_message_len = 0u;
    g_frag_count = 0u;
    g_dropped_frags = 0u;
    g_out_len = 0u;
    g_fail_negotiate_response = 0u;
    g_fail_authenticate_response = 0u;
    g_drop_last_fragment = 0u;
    g_quiet_mode = 0u;
    g_last_action = UDPLOGIN_ACT_UNKNOWN;
    g_session_counter = 1u;

    g_client.context_lower = 0u;
    g_client.context_upper = 0u;
    g_client.context_attributes = 0u;
    g_client.negotiate_processed = 0u;
    g_client.authenticate_processed = 0u;
    g_client.authenticate_status = ERROR_SUCCESS;
    g_client.authenticate_response_len = 0u;
    g_client.last_sequence_number = 0u;
    g_client.last_response_len = 0u;
}

WASM_EXPORT uint32_t udplogin_get_socket_port(void) {
    return SOCKET_NUMBER;
}

WASM_EXPORT uint32_t udplogin_get_socket_port_nbo(void) {
    return ((SOCKET_NUMBER & 0xFFu) << 8) | ((SOCKET_NUMBER >> 8) & 0xFFu);
}

WASM_EXPORT uint32_t udplogin_get_buffer_size(void) {
    return BUFFER_SIZE;
}

WASM_EXPORT uint32_t udplogin_get_max_fragment_len(void) {
    return MAXIMUM_FRAGMENT_LENGTH;
}

WASM_EXPORT uint32_t udplogin_get_seal_messages(void) {
    return SEAL_MESSAGES;
}

WASM_EXPORT uint32_t udplogin_get_login_data_offset(void) {
    return LOGIN_PACKET_DATA_OFFSET;
}

WASM_EXPORT uint32_t udplogin_get_signed_data_offset(void) {
    return SIGNED_PACKET_DATA_OFFSET;
}

WASM_EXPORT uint32_t udplogin_get_signed_empty_len(void) {
    return SIGNED_PACKET_EMPTY_LENGTH;
}

WASM_EXPORT uint32_t udplogin_get_signed_error_len(void) {
    return SIGNED_PACKET_ERROR_LENGTH;
}

WASM_EXPORT uint32_t udplogin_get_fragment_data_offset(void) {
    return FRAGMENT_PACKET_DATA_OFFSET;
}

WASM_EXPORT uint32_t udplogin_get_fragment_empty_len(void) {
    return FRAGMENT_PACKET_EMPTY_LENGTH;
}

WASM_EXPORT uint32_t udplogin_get_ntlm_sig_size(void) {
    return NTLMSSP_MESSAGE_SIGNATURE_SIZE;
}

WASM_EXPORT uint32_t udplogin_get_screen_count(void) {
    return SCREEN_COUNT;
}

WASM_EXPORT uint32_t udplogin_get_in_ptr(void) {
    return (uint32_t)(uintptr_t)g_in_buf;
}

WASM_EXPORT uint32_t udplogin_get_msg_ptr(void) {
    return (uint32_t)(uintptr_t)g_message;
}

WASM_EXPORT uint32_t udplogin_get_msg_len(void) {
    return g_message_len;
}

WASM_EXPORT uint32_t udplogin_get_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t udplogin_get_out_len(void) {
    return g_out_len;
}

WASM_EXPORT uint32_t udplogin_get_frag_ptr(uint32_t index) {
    if (index >= MAX_FRAGS) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)g_frag_bufs[index];
}

WASM_EXPORT uint32_t udplogin_get_frag_len(uint32_t index) {
    if (index >= MAX_FRAGS) {
        return 0u;
    }
    return g_frag_lens[index];
}

WASM_EXPORT void udplogin_set_flag(uint32_t which, uint32_t val) {
    uint32_t v = (val != 0u) ? 1u : 0u;
    if (which == 0u)      g_fail_negotiate_response = v;
    else if (which == 1u) g_fail_authenticate_response = v;
    else if (which == 2u) g_drop_last_fragment = v;
    else if (which == 3u) g_quiet_mode = v;
}

WASM_EXPORT uint32_t udplogin_get_flag(uint32_t which) {
    if (which == 0u)      return g_fail_negotiate_response;
    else if (which == 1u) return g_fail_authenticate_response;
    else if (which == 2u) return g_drop_last_fragment;
    else if (which == 3u) return g_quiet_mode;
    return 0u;
}

WASM_EXPORT uint32_t udplogin_get_state(uint32_t which) {
    switch (which) {
    case 0u: return g_client.negotiate_processed;
    case 1u: return g_client.authenticate_processed;
    case 2u: return g_client.authenticate_status;
    case 3u: return g_client.last_sequence_number;
    case 4u: return g_client.last_response_len;
    case 5u: return g_message_len;
    case 6u: return g_last_action;
    case 7u: return g_frag_count;
    case 8u: return g_dropped_frags;
    case 9u: return loaded_screen_count();
    default: return 0u;
    }
}

WASM_EXPORT uint32_t udplogin_get_default_screen_name(uint32_t index) {
    g_out_len = 0u;
    if (index >= SCREEN_COUNT) {
        return 0u;
    }
    return out_push_cstr(k_default_screen_names[index]);
}

WASM_EXPORT uint32_t udplogin_get_error_screen(void) {
    g_out_len = 0u;
    return out_push_cstr(k_error_screen);
}

WASM_EXPORT uint32_t udplogin_is_infinite_time(uint32_t high_part, uint32_t low_part) {
    /* PrintTime in udplogin.c line 213 */
    return (high_part == 0x7FFFFFFFu && low_part == 0xFFFFFFFFu) ? 1u : 0u;
}

WASM_EXPORT uint32_t udplogin_status_name(uint32_t net_status) {
    const char *name = "UNKNOWN";
    g_out_len = 0u;
    switch (net_status) {
    case NERR_Success:                    name = "NERR_Success"; break;
    case NERR_DCNotFound:                 name = "NERR_DCNotFound"; break;
    case ERROR_LOGON_FAILURE:             name = "ERROR_LOGON_FAILURE"; break;
    case ERROR_ACCESS_DENIED:             name = "ERROR_ACCESS_DENIED"; break;
    case ERROR_NOT_SUPPORTED:             name = "ERROR_NOT_SUPPORTED"; break;
    case ERROR_NO_LOGON_SERVERS:          name = "ERROR_NO_LOGON_SERVERS"; break;
    case ERROR_NO_SUCH_DOMAIN:            name = "ERROR_NO_SUCH_DOMAIN"; break;
    case ERROR_NO_TRUST_LSA_SECRET:       name = "ERROR_NO_TRUST_LSA_SECRET"; break;
    case ERROR_NO_TRUST_SAM_ACCOUNT:      name = "ERROR_NO_TRUST_SAM_ACCOUNT"; break;
    case ERROR_DOMAIN_TRUST_INCONSISTENT: name = "ERROR_DOMAIN_TRUST_INCONSISTENT"; break;
    case ERROR_BAD_NETPATH:               name = "ERROR_BAD_NETPATH"; break;
    case ERROR_FILE_NOT_FOUND:            name = "ERROR_FILE_NOT_FOUND"; break;
    case NERR_NetNotStarted:              name = "NERR_NetNotStarted"; break;
    case NERR_WkstaNotStarted:            name = "NERR_WkstaNotStarted"; break;
    case NERR_ServerNotStarted:           name = "NERR_ServerNotStarted"; break;
    case NERR_BrowserNotStarted:          name = "NERR_BrowserNotStarted"; break;
    case NERR_ServiceNotInstalled:        name = "NERR_ServiceNotInstalled"; break;
    case NERR_BadTransactConfig:          name = "NERR_BadTransactConfig"; break;
    case SEC_E_NO_SPM:                    name = "SEC_E_NO_SPM"; break;
    case SEC_E_BAD_PKGID:                 name = "SEC_E_BAD_PKGID"; break;
    case SEC_E_NOT_OWNER:                 name = "SEC_E_NOT_OWNER"; break;
    case SEC_E_CANNOT_INSTALL:            name = "SEC_E_CANNOT_INSTALL"; break;
    case SEC_E_INVALID_TOKEN:             name = "SEC_E_INVALID_TOKEN"; break;
    case SEC_E_CANNOT_PACK:               name = "SEC_E_CANNOT_PACK"; break;
    case SEC_E_QOP_NOT_SUPPORTED:         name = "SEC_E_QOP_NOT_SUPPORTED"; break;
    case SEC_E_NO_IMPERSONATION:          name = "SEC_E_NO_IMPERSONATION"; break;
    case SEC_E_LOGON_DENIED:              name = "SEC_E_LOGON_DENIED"; break;
    case SEC_E_UNKNOWN_CREDENTIALS:       name = "SEC_E_UNKNOWN_CREDENTIALS"; break;
    case SEC_E_NO_CREDENTIALS:            name = "SEC_E_NO_CREDENTIALS"; break;
    case SEC_E_MESSAGE_ALTERED:           name = "SEC_E_MESSAGE_ALTERED"; break;
    case SEC_E_OUT_OF_SEQUENCE:           name = "SEC_E_OUT_OF_SEQUENCE"; break;
    case SEC_E_INSUFFICIENT_MEMORY:       name = "SEC_E_INSUFFICIENT_MEMORY"; break;
    case SEC_E_INVALID_HANDLE:            name = "SEC_E_INVALID_HANDLE"; break;
    case SEC_E_NOT_SUPPORTED:             name = "SEC_E_NOT_SUPPORTED"; break;
    default: break;
    }
    return out_push_cstr(name);
}

WASM_EXPORT uint32_t udplogin_dump_buffer(uint32_t buf_len) {
    /* DumpBuffer from udplogin.c lines 113-173 */
    static const char k_sep[] = "------------------------------------\n";
    uint32_t i;
    uint32_t limit;
    uint8_t text_buf[DUMP_NUM_CHARS];

    g_out_len = 0u;
    if (buf_len > BUFFER_SIZE) {
        buf_len = BUFFER_SIZE;
    }
    out_push_cstr(k_sep);
    if (buf_len == 0u) {
        out_push_cstr(k_sep);
        return g_out_len;
    }

    limit = (((buf_len - 1u) / DUMP_NUM_CHARS) + 1u) * DUMP_NUM_CHARS;
    for (i = 0u; i < limit; i++) {
        uint32_t col = i % DUMP_NUM_CHARS;
        if (i < buf_len) {
            uint8_t b = g_in_buf[i];
            out_push_byte((uint8_t)hex_digit((uint32_t)b >> 4));
            out_push_byte((uint8_t)hex_digit((uint32_t)b));
            out_push_byte((uint8_t)' ');
            if (b < 31u) {
                text_buf[col] = (uint8_t)'.';
            } else if (b == 0u) {
                text_buf[col] = (uint8_t)' ';
            } else {
                text_buf[col] = b;
            }
        } else {
            out_push_byte((uint8_t)' ');
            out_push_byte((uint8_t)' ');
            out_push_byte((uint8_t)' ');
            text_buf[col] = (uint8_t)' ';
        }
        if ((i + 1u) % DUMP_NUM_CHARS == 0u) {
            uint32_t k;
            out_push_byte((uint8_t)' ');
            out_push_byte((uint8_t)' ');
            for (k = 0u; k < DUMP_NUM_CHARS; k++) {
                out_push_byte(text_buf[k]);
            }
            out_push_byte((uint8_t)'\n');
        }
    }
    out_push_cstr(k_sep);
    return g_out_len;
}

WASM_EXPORT uint32_t udplogin_load_screen(uint32_t slot, uint32_t len) {
    if (len > BUFFER_SIZE) {
        return 0u;
    }
    return load_screen_internal(slot, g_in_buf, len);
}

WASM_EXPORT uint32_t udplogin_match_screen(uint32_t name_len) {
    if (name_len > BUFFER_SIZE) {
        return 0xFFFFFFFFu;
    }
    return find_screen(g_in_buf, name_len);
}

WASM_EXPORT uint32_t udplogin_classify_signature(void) {
    return classify_sig4(g_in_buf);
}

WASM_EXPORT uint32_t udplogin_fragment_message(uint32_t msg_len, uint32_t enable_fragment) {
    if (msg_len > BUFFER_SIZE) {
        return 0u;
    }
    g_message_len = msg_len;
    return fragment_current_message(enable_fragment);
}

WASM_EXPORT uint32_t udplogin_process_message(uint32_t in_len) {
    uint32_t sig;
    uint32_t req_len;
    uint32_t seq;
    uint32_t next_seq;
    uint32_t sign_len;

    g_frag_count = 0u;
    g_dropped_frags = 0u;

    if (in_len < 4u || in_len > BUFFER_SIZE) {
        g_last_action = UDPLOGIN_ACT_SHORT_PACKET;
        return g_last_action;
    }

    copy_bytes(g_message, g_in_buf, in_len);
    g_message_len = in_len;
    sig = classify_sig4(g_message);

    if (sig == SIG_NEGOTIATE) {
        uint32_t token_hash;
        uint32_t chal_len = 16u;
        if (in_len < LOGIN_PACKET_DATA_OFFSET) {
            g_last_action = UDPLOGIN_ACT_SHORT_PACKET;
            return g_last_action;
        }
        req_len = read_le32(g_message + 4u);
        if (req_len > in_len - LOGIN_PACKET_DATA_OFFSET) {
            g_last_action = UDPLOGIN_ACT_SHORT_PACKET;
            return g_last_action;
        }

        /* udplogin.c lines 898-922: reinitialize existing state on new NEG */
        if (g_client.negotiate_processed) {
            g_client.negotiate_processed = 0u;
        }
        if (g_client.authenticate_processed) {
            g_client.authenticate_processed = 0u;
            g_client.authenticate_response_len = 0u;
            g_client.last_sequence_number = 0u;
            g_client.last_response_len = 0u;
        }

        token_hash = fnv1a_bytes(g_message + LOGIN_PACKET_DATA_OFFSET, req_len, g_session_counter);
        g_client.context_lower = g_session_counter++;
        g_client.context_upper = token_hash;
        g_client.context_attributes = 0x00000010u; /* ISC_REQ_SEQUENCE_DETECT */

        copy_bytes(g_message, k_sig_chl, 4u);
        write_le32(g_message + 4u, chal_len);
        write_le32(g_message + 8u, 0x4D4C544Eu); /* "NTLM" tag in challenge body */
        write_le32(g_message + 12u, g_client.context_lower);
        write_le32(g_message + 16u, token_hash);
        write_le32(g_message + 20u, NTLM_SIGN_VERSION);
        g_message_len = LOGIN_PACKET_DATA_OFFSET + chal_len;

        g_client.negotiate_processed = 1u;

        if (g_fail_negotiate_response) {
            g_fail_negotiate_response = 0u;
            g_last_action = UDPLOGIN_ACT_DROP_CHAL;
            return g_last_action;
        }

        fragment_current_message(0u);
        g_last_action = UDPLOGIN_ACT_SEND_CHAL;
        return g_last_action;
    }

    if (sig == SIG_AUTHENTICATE) {
        uint32_t sec_status;
        if (in_len < LOGIN_PACKET_DATA_OFFSET) {
            g_last_action = UDPLOGIN_ACT_SHORT_PACKET;
            return g_last_action;
        }
        /* udplogin.c line 1017: reject AUT without prior NEG */
        if (!g_client.negotiate_processed) {
            g_last_action = UDPLOGIN_ACT_AUTH_NO_NEG;
            return g_last_action;
        }

        /* udplogin.c line 1028: resend cached AuthenticateResponse */
        if (g_client.authenticate_processed) {
            copy_bytes(g_message, g_auth_response_buf, g_client.authenticate_response_len);
            g_message_len = g_client.authenticate_response_len;
            if (g_fail_authenticate_response) {
                g_fail_authenticate_response = 0u;
                g_last_action = UDPLOGIN_ACT_DROP_RES;
                return g_last_action;
            }
            fragment_current_message(0u);
            g_last_action = UDPLOGIN_ACT_RESEND_RES;
            return g_last_action;
        }

        req_len = read_le32(g_message + 4u);
        if (req_len == 0u || req_len > in_len - LOGIN_PACKET_DATA_OFFSET) {
            sec_status = SEC_E_INVALID_TOKEN;
        } else {
            sec_status = ERROR_SUCCESS;
        }

        copy_bytes(g_message, k_sig_res, 4u);
        write_le32(g_message + 4u, 4u);
        write_le32(g_message + 8u, sec_status);
        g_message_len = LOGIN_PACKET_DATA_OFFSET + 4u;

        copy_bytes(g_auth_response_buf, g_message, g_message_len);
        g_client.authenticate_response_len = g_message_len;
        g_client.authenticate_processed = 1u;
        g_client.authenticate_status = sec_status;

        if (g_fail_authenticate_response) {
            g_fail_authenticate_response = 0u;
            g_last_action = UDPLOGIN_ACT_DROP_RES;
            return g_last_action;
        }

        fragment_current_message(0u);
        g_last_action = UDPLOGIN_ACT_SEND_RES;
        return g_last_action;
    }

    if (sig == SIG_EXIT) {
        /* udplogin.c line 1265: delete security context */
        g_client.negotiate_processed = 0u;
        g_client.authenticate_processed = 0u;
        g_client.context_lower = 0u;
        g_client.context_upper = 0u;
        g_client.last_sequence_number = 0u;
        g_client.last_response_len = 0u;
        g_last_action = UDPLOGIN_ACT_EXIT;
        return g_last_action;
    }

    if (sig == SIG_REQUEST_SIGNED) {
        if (in_len < SIGNED_PACKET_ERROR_LENGTH) {
            g_last_action = UDPLOGIN_ACT_SHORT_PACKET;
            return g_last_action;
        }

        /* udplogin.c line 1344: if not authenticated, send ERRS */
        if (!g_client.authenticate_processed) {
            copy_bytes(g_message, k_sig_err, 4u);
            write_le32(g_message + 4u, 4u);
            g_message_len = SIGNED_PACKET_ERROR_LENGTH;
            fragment_current_message(1u);
            g_last_action = UDPLOGIN_ACT_SEND_ERRS_UNAUTH;
            return g_last_action;
        }

        seq = read_le32(g_message + 8u);
        next_seq = (g_client.last_sequence_number % MAX_SEQ_MOD) + 1u;

        if (seq == g_client.last_sequence_number && g_client.last_response_len > 0u) {
            copy_bytes(g_message, g_last_response_buf, g_client.last_response_len);
            g_message_len = g_client.last_response_len;
            fragment_current_message(1u);
            g_last_action = UDPLOGIN_ACT_RESEND_RSPS;
            return g_last_action;
        }

        if (seq != next_seq) {
            g_last_action = UDPLOGIN_ACT_BAD_SEQ;
            return g_last_action;
        }

        if (in_len < SIGNED_PACKET_DATA_OFFSET) {
            g_last_action = UDPLOGIN_ACT_SHORT_PACKET;
            return g_last_action;
        }

        req_len = read_le32(g_message + 4u);
        sign_len = read_le32(g_message + 16u);
        g_client.last_sequence_number = next_seq;

        if (req_len < SIGNED_PACKET_EMPTY_LENGTH || sign_len != NTLMSSP_MESSAGE_SIGNATURE_SIZE) {
            copy_bytes(g_message, k_sig_err, 4u);
            write_le32(g_message + 4u, 4u);
            write_le32(g_message + 8u, g_client.last_sequence_number);
            g_message_len = SIGNED_PACKET_ERROR_LENGTH;
            save_last_response();
            fragment_current_message(1u);
            g_last_action = UDPLOGIN_ACT_SEND_ERRS_VERIFY;
            return g_last_action;
        }

        {
            uint32_t data_len = req_len - SIGNED_PACKET_EMPTY_LENGTH;
            const uint8_t *rsp_ptr = (const uint8_t *)k_error_screen;
            uint32_t rsp_len = str_len(k_error_screen);

            if (data_len == 0u) {
                /* udplogin.c line 1445: empty request returns default screen 0 */
                if (g_screens[0].loaded) {
                    rsp_ptr = g_screens[0].buf;
                    rsp_len = g_screens[0].buf_len;
                }
            } else {
                uint32_t name_len = 0u;
                uint32_t match;
                const uint8_t *name_loc = g_message + SIGNED_PACKET_DATA_OFFSET;
                while (name_len < data_len &&
                       (SIGNED_PACKET_DATA_OFFSET + name_len) < in_len &&
                       name_loc[name_len] != '\n') {
                    name_len++;
                }
                match = find_screen(name_loc, name_len);
                if (match != 0xFFFFFFFFu) {
                    rsp_ptr = g_screens[match].buf;
                    rsp_len = g_screens[match].buf_len;
                }
            }

            if (SIGNED_PACKET_DATA_OFFSET + rsp_len > BUFFER_SIZE) {
                rsp_len = BUFFER_SIZE - SIGNED_PACKET_DATA_OFFSET;
            }

            copy_bytes(g_message, k_sig_rsp, 4u);
            write_le32(g_message + 4u, rsp_len + SIGNED_PACKET_EMPTY_LENGTH);
            write_le32(g_message + 8u, g_client.last_sequence_number);
            write_le16(g_message + 12u, 1u);
            write_le16(g_message + 14u, 1u);
            write_le32(g_message + 16u, NTLMSSP_MESSAGE_SIGNATURE_SIZE);
            copy_bytes(g_message + SIGNED_PACKET_DATA_OFFSET, rsp_ptr, rsp_len);
            write_token_sig(g_message + 20u, g_client.last_sequence_number, rsp_ptr, rsp_len);
            g_message_len = SIGNED_PACKET_DATA_OFFSET + rsp_len;

            save_last_response();
            fragment_current_message(1u);
            g_last_action = UDPLOGIN_ACT_SEND_RSPS;
            return g_last_action;
        }
    }

    g_last_action = UDPLOGIN_ACT_UNKNOWN;
    return g_last_action;
}
