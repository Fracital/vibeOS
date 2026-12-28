/*
 * NT 5.1 (Windows XP SP1) Unimodem 5.0 TSP core helpers
 * AT command builder, dial-string sanitizer, modem response classifier,
 * CONNECT speed parser, and call state machine in freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/net/unimodem/:
 *   - inc/umdmmini.h:
 *       RESPONSE_OK (0x0), RESPONSE_LOOP (0x1), RESPONSE_CONNECT (0x2),
 *       RESPONSE_ERROR (0x3), RESPONSE_NOCARRIER (0x4),
 *       RESPONSE_NODIALTONE (0x5), RESPONSE_BUSY (0x6),
 *       RESPONSE_NOANSWER (0x7), RESPONSE_RING (0x8),
 *       RESPONSE_DRON (0x11), RESPONSE_DROF (0x12),
 *       RESPONSE_DATE (0x13), RESPONSE_TIME (0x14),
 *       RESPONSE_NMBR (0x15), RESPONSE_NAME (0x16), RESPONSE_MESG (0x17),
 *       RESPONSE_RINGA (0x18), RESPONSE_RINGB (0x19), RESPONSE_RINGC (0x1A),
 *       RESPONSE_BLACKLISTED (0x1c), RESPONSE_DELAYED (0x1d),
 *       RESPONSE_DIAG (0x1e), RESPONSE_V8 (0x1f).
 *   - src/tsp/iderr.h:
 *       IDERR_SUCCESS (0x0), IDERR_WRONGSTATE (0x4), IDERR_SAMESTATE (0x6),
 *       IDERR_INVALIDHANDLE (0x8), IDERR_MD_DEVICE_NOT_RESPONDING (0x13),
 *       IDERR_MD_DEVICE_ERROR (0x14), IDERR_MD_LINE_NOCARRIER (0x15),
 *       IDERR_MD_LINE_NODIALTONE (0x16), IDERR_MD_LINE_BUSY (0x17),
 *       IDERR_MD_LINE_NOANSWER (0x18), IDERR_MD_BAD_PARAM (0x1c),
 *       IDERR_MD_LINE_BLACKLISTED (0x24), IDERR_MD_LINE_DELAYED (0x25).
 *   - src/tsp/cmini.h:
 *       CTspMiniDriver::MapMDError mapping ERROR_UNIMODEM_RESPONSE_* to IDERR_MD_*.
 *   - src/tsp/cdev.h:
 *       LineState flags fOFFHOOK, fMONITORING, fDIALING, fANSWERING, fCONNECTED,
 *       fDROPPING, fPASSTHROUGH and LS_* states; CALLINFO flags fCALL_ACTIVE,
 *       fCALL_INBOUND, fCALL_ABORTING, fCALL_ANSWERED.
 *   - src/tsp/cdevcall.cpp:
 *       CTspDev::mfn_ConstructDialableString tone/pulse prefix detection
 *       ('T'/'t', 'P'/'p'), subaddress/name termination ('|', '^'), and
 *       dialable string filtering.
 *   - src/tsp/apptspi.h:
 *       MAXDEVICENAME (128).
 *   - src/atmini/read.c:
 *       Response dispatch for RESPONSE_OK, RESPONSE_CONNECT, RESPONSE_ERROR,
 *       RESPONSE_NOCARRIER, RESPONSE_NODIALTONE, RESPONSE_BUSY,
 *       RESPONSE_NOANSWER, RESPONSE_RING/RINGA/RINGB/RINGC.
 *   - src/atmini/util.c:
 *       DefResponses[] canonical <cr><lf>OK/RING/ERROR/BUSY<cr><lf> strings.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- NT 5.1 inc/umdmmini.h RESPONSE_* constants --- */

#define RESPONSE_OK             0x00u
#define RESPONSE_LOOP           0x01u
#define RESPONSE_CONNECT        0x02u
#define RESPONSE_ERROR          0x03u
#define RESPONSE_NOCARRIER      0x04u
#define RESPONSE_NODIALTONE     0x05u
#define RESPONSE_BUSY           0x06u
#define RESPONSE_NOANSWER       0x07u
#define RESPONSE_RING           0x08u

#define RESPONSE_DRON           0x11u
#define RESPONSE_DROF           0x12u
#define RESPONSE_DATE           0x13u
#define RESPONSE_TIME           0x14u
#define RESPONSE_NMBR           0x15u
#define RESPONSE_NAME           0x16u
#define RESPONSE_MESG           0x17u
#define RESPONSE_RINGA          0x18u
#define RESPONSE_RINGB          0x19u
#define RESPONSE_RINGC          0x1Au
#define RESPONSE_BLACKLISTED    0x1Cu
#define RESPONSE_DELAYED        0x1Du
#define RESPONSE_DIAG           0x1Eu
#define RESPONSE_V8             0x1Fu

/* Extended AT response codes for fax class and Caller ID */
#define RESPONSE_FCLASS         0x20u
#define RESPONSE_VCID           0x21u
#define RESPONSE_UNKNOWN        0xFFu

/* --- NT 5.1 src/tsp/iderr.h IDERR_* constants --- */

#define IDERR_SUCCESS                   0x00u
#define IDERR_WRONGSTATE                0x04u
#define IDERR_SAMESTATE                 0x06u
#define IDERR_MD_DEVICE_NOT_RESPONDING  0x13u
#define IDERR_MD_DEVICE_ERROR           0x14u
#define IDERR_MD_LINE_NOCARRIER         0x15u
#define IDERR_MD_LINE_NODIALTONE        0x16u
#define IDERR_MD_LINE_BUSY              0x17u
#define IDERR_MD_LINE_NOANSWER          0x18u
#define IDERR_MD_BAD_PARAM              0x1Cu
#define IDERR_MD_LINE_BLACKLISTED       0x24u
#define IDERR_MD_LINE_DELAYED           0x25u

/* --- NT 5.1 src/tsp/cdev.h LineState flags and LS_* states --- */

#define fOFFHOOK                (1u << 0)
#define fMONITORING             (1u << 1)
#define fDIALING                (1u << 9)
#define fANSWERING              (1u << 10)
#define fCONNECTED              (1u << 11)
#define fDROPPING               (1u << 12)

#define LS_ONHOOK_NOTMONITORING 0u
#define LS_ONHOOK_MONITORING    fMONITORING
#define LS_OFFHOOK_DIALING      (fOFFHOOK | fDIALING)
#define LS_OFFHOOK_ANSWERING    (fOFFHOOK | fANSWERING)
#define LS_OFFHOOK_CONNECTED    (fOFFHOOK | fCONNECTED)
#define LS_OFFHOOK_DROPPING     (fOFFHOOK | fDROPPING)

/* --- NT 5.1 src/tsp/apptspi.h --- */

#define UM_MAX_DEVICE_NAME      128u

/* --- AT command builder IDs --- */

#define UM_CMD_ATZ              1u
#define UM_CMD_ATE              2u
#define UM_CMD_ATV              3u
#define UM_CMD_ATQ              4u
#define UM_CMD_ATDT             5u
#define UM_CMD_ATDP             6u
#define UM_CMD_ATH              7u
#define UM_CMD_ATA              8u
#define UM_CMD_ATS0             9u
#define UM_CMD_AT_PLUS_MS       10u

#define UM_MS_QUERY             0xFFFFFFFFu

/* --- Call state machine states --- */

#define UM_CALL_IDLE            0u
#define UM_CALL_DIALING         1u
#define UM_CALL_RINGING         2u
#define UM_CALL_OFFERING        3u
#define UM_CALL_CONNECTED       4u
#define UM_CALL_DISCONNECTING   5u
#define UM_CALL_BUSY            6u
#define UM_CALL_NO_CARRIER      7u

/* --- Call state machine events --- */

#define UM_EVT_DIAL                 1u
#define UM_EVT_RING                 2u
#define UM_EVT_OFFER                3u
#define UM_EVT_ANSWER               4u
#define UM_EVT_CONNECT              5u
#define UM_EVT_BUSY                 6u
#define UM_EVT_NO_CARRIER           7u
#define UM_EVT_NO_DIALTONE          8u
#define UM_EVT_NO_ANSWER            9u
#define UM_EVT_HANGUP               10u
#define UM_EVT_COMPLETE_DISCONNECT  11u
#define UM_EVT_RESET                12u
#define UM_EVT_ERROR                13u

/* --- Static buffers (keep stack small for 64 KiB wasm32 limit) --- */

#define UM_SCRATCH_SIZE 512u

static uint8_t g_input_buf[UM_SCRATCH_SIZE];
static uint8_t g_output_buf[UM_SCRATCH_SIZE];

/* --- Global FSM state --- */

static uint32_t g_call_state = UM_CALL_IDLE;
static uint32_t g_connect_bps = 0u;
static uint32_t g_ring_count = 0u;
static uint32_t g_last_error = IDERR_SUCCESS;
static uint32_t g_last_response = RESPONSE_UNKNOWN;

/* --- Freestanding ASCII helpers (no libc imports) --- */

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - (uint8_t)('a' - 'A'));
    }
    return c;
}

static uint32_t ascii_is_ws(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t ascii_is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t trim_bounds(const uint8_t *buf, uint32_t len, uint32_t *out_start) {
    uint32_t s = 0u;
    uint32_t e = len;
    while (s < e && ascii_is_ws(buf[s])) {
        s++;
    }
    while (e > s && ascii_is_ws(buf[e - 1u])) {
        e--;
    }
    *out_start = s;
    return e - s;
}

static uint32_t str_eq_ci(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (ascii_upper(buf[i]) != ascii_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len) ? 1u : 0u;
}

static uint32_t str_starts_ci(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (ascii_upper(buf[i]) != ascii_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

static uint32_t str_contains_ci(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t lit_len = 0u;
    uint32_t i;
    while (lit[lit_len] != '\0') {
        lit_len++;
    }
    if (lit_len == 0u || lit_len > len) {
        return 0u;
    }
    for (i = 0u; i + lit_len <= len; i++) {
        uint32_t j;
        uint32_t match = 1u;
        for (j = 0u; j < lit_len; j++) {
            if (ascii_upper(buf[i + j]) != ascii_upper((uint8_t)lit[j])) {
                match = 0u;
                break;
            }
        }
        if (match) {
            return 1u;
        }
    }
    return 0u;
}

static uint32_t buf_append_lit(uint8_t *out, uint32_t cap, uint32_t pos, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (pos >= cap) {
            return cap + 1u;
        }
        out[pos++] = (uint8_t)lit[i];
        i++;
    }
    return pos;
}

static uint32_t buf_append_byte(uint8_t *out, uint32_t cap, uint32_t pos, uint8_t b) {
    if (pos >= cap) {
        return cap + 1u;
    }
    out[pos++] = b;
    return pos;
}

static uint32_t buf_append_u32(uint8_t *out, uint32_t cap, uint32_t pos, uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (val == 0u) {
        return buf_append_byte(out, cap, pos, (uint8_t)'0');
    }
    while (val > 0u && n < 12u) {
        uint32_t q = val / 10u;
        uint32_t r = val - (q * 10u);
        tmp[n++] = (uint8_t)((uint32_t)'0' + r);
        val = q;
    }
    while (n > 0u) {
        n--;
        pos = buf_append_byte(out, cap, pos, tmp[n]);
        if (pos > cap) {
            return pos;
        }
    }
    return pos;
}

/* --- Exported buffer accessors --- */

WASM_EXPORT uint32_t unimodem_input_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_input_buf[0];
}

WASM_EXPORT uint32_t unimodem_output_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_output_buf[0];
}

WASM_EXPORT uint32_t unimodem_scratch_size(void) {
    return UM_SCRATCH_SIZE;
}

/* --- Modem result code classifier (umdmmini.h RESPONSE_*) --- */

WASM_EXPORT uint32_t unimodem_classify_response(const uint8_t *buf, uint32_t len) {
    uint32_t start = 0u;
    uint32_t tlen;
    const uint8_t *p;

    if (!buf || len == 0u) {
        return RESPONSE_UNKNOWN;
    }
    tlen = trim_bounds(buf, len, &start);
    if (tlen == 0u) {
        return RESPONSE_UNKNOWN;
    }
    p = buf + start;

    /* Numeric V.250 result codes (ATV0 mode) */
    if (tlen == 1u && ascii_is_digit(p[0])) {
        switch (p[0]) {
            case '0': return RESPONSE_OK;
            case '1': return RESPONSE_CONNECT;
            case '2': return RESPONSE_RING;
            case '3': return RESPONSE_NOCARRIER;
            case '4': return RESPONSE_ERROR;
            case '6': return RESPONSE_NODIALTONE;
            case '7': return RESPONSE_BUSY;
            case '8': return RESPONSE_NOANSWER;
            default:  return RESPONSE_UNKNOWN;
        }
    }

    if (str_eq_ci(p, tlen, "OK")) {
        return RESPONSE_OK;
    }
    if (str_starts_ci(p, tlen, "CONNECT")) {
        if (tlen == 7u || p[7] == (uint8_t)' ' || p[7] == (uint8_t)'/' || p[7] == (uint8_t)'\t') {
            return RESPONSE_CONNECT;
        }
    }
    if (str_eq_ci(p, tlen, "RING")) {
        return RESPONSE_RING;
    }
    if (str_eq_ci(p, tlen, "RINGA") || str_eq_ci(p, tlen, "RING A")) {
        return RESPONSE_RINGA;
    }
    if (str_eq_ci(p, tlen, "RINGB") || str_eq_ci(p, tlen, "RING B")) {
        return RESPONSE_RINGB;
    }
    if (str_eq_ci(p, tlen, "RINGC") || str_eq_ci(p, tlen, "RING C")) {
        return RESPONSE_RINGC;
    }
    if (str_eq_ci(p, tlen, "NO CARRIER")) {
        return RESPONSE_NOCARRIER;
    }
    if (str_eq_ci(p, tlen, "ERROR") || str_starts_ci(p, tlen, "+CME ERROR") ||
        str_starts_ci(p, tlen, "+CMS ERROR")) {
        return RESPONSE_ERROR;
    }
    if (str_eq_ci(p, tlen, "NO DIALTONE") || str_eq_ci(p, tlen, "NO DIAL TONE")) {
        return RESPONSE_NODIALTONE;
    }
    if (str_eq_ci(p, tlen, "BUSY")) {
        return RESPONSE_BUSY;
    }
    if (str_eq_ci(p, tlen, "NO ANSWER")) {
        return RESPONSE_NOANSWER;
    }
    if (str_eq_ci(p, tlen, "BLACKLISTED")) {
        return RESPONSE_BLACKLISTED;
    }
    if (str_eq_ci(p, tlen, "DELAYED")) {
        return RESPONSE_DELAYED;
    }
    if (str_starts_ci(p, tlen, "+FCLASS")) {
        return RESPONSE_FCLASS;
    }
    if (str_starts_ci(p, tlen, "+VCID")) {
        return RESPONSE_VCID;
    }
    if (str_starts_ci(p, tlen, "DRON")) {
        return RESPONSE_DRON;
    }
    if (str_starts_ci(p, tlen, "DROF")) {
        return RESPONSE_DROF;
    }
    if (str_starts_ci(p, tlen, "DATE")) {
        return RESPONSE_DATE;
    }
    if (str_starts_ci(p, tlen, "TIME")) {
        return RESPONSE_TIME;
    }
    if (str_starts_ci(p, tlen, "NMBR")) {
        return RESPONSE_NMBR;
    }
    if (str_starts_ci(p, tlen, "NAME")) {
        return RESPONSE_NAME;
    }
    if (str_starts_ci(p, tlen, "MESG")) {
        return RESPONSE_MESG;
    }

    return RESPONSE_UNKNOWN;
}

/* Map RESPONSE_* to NT 5.1 iderr.h IDERR_* (mirrors CTspMiniDriver::MapMDError) */
WASM_EXPORT uint32_t unimodem_response_to_iderr(uint32_t resp_code) {
    switch (resp_code) {
        case RESPONSE_OK:
        case RESPONSE_CONNECT:
        case RESPONSE_RING:
        case RESPONSE_RINGA:
        case RESPONSE_RINGB:
        case RESPONSE_RINGC:
        case RESPONSE_FCLASS:
        case RESPONSE_VCID:
            return IDERR_SUCCESS;
        case RESPONSE_ERROR:
            return IDERR_MD_DEVICE_ERROR;
        case RESPONSE_NOCARRIER:
            return IDERR_MD_LINE_NOCARRIER;
        case RESPONSE_NODIALTONE:
            return IDERR_MD_LINE_NODIALTONE;
        case RESPONSE_BUSY:
            return IDERR_MD_LINE_BUSY;
        case RESPONSE_NOANSWER:
            return IDERR_MD_LINE_NOANSWER;
        case RESPONSE_BLACKLISTED:
            return IDERR_MD_LINE_BLACKLISTED;
        case RESPONSE_DELAYED:
            return IDERR_MD_LINE_DELAYED;
        default:
            return IDERR_MD_DEVICE_ERROR;
    }
}

/* --- CONNECT speed parser --- */

/* Extracts bps integer from "CONNECT 57600/ARQ/V90/LAPM" style responses.
 * Returns 0 if not a CONNECT response or no numeric baud rate is present.
 */
WASM_EXPORT uint32_t unimodem_parse_connect_speed(const uint8_t *buf, uint32_t len) {
    uint32_t start = 0u;
    uint32_t tlen;
    uint32_t i;
    uint32_t bps = 0u;
    uint32_t seen_digit = 0u;
    const uint8_t *p;

    if (!buf || len == 0u) {
        return 0u;
    }
    tlen = trim_bounds(buf, len, &start);
    if (tlen < 7u) {
        return 0u;
    }
    p = buf + start;
    if (!str_starts_ci(p, tlen, "CONNECT")) {
        return 0u;
    }
    if (tlen == 7u) {
        return 0u;
    }
    if (p[7] != (uint8_t)' ' && p[7] != (uint8_t)'\t' && p[7] != (uint8_t)'/') {
        return 0u;
    }

    i = 7u;
    while (i < tlen && (p[i] == (uint8_t)' ' || p[i] == (uint8_t)'\t')) {
        i++;
    }
    while (i < tlen && ascii_is_digit(p[i])) {
        uint32_t digit = (uint32_t)(p[i] - (uint8_t)'0');
        if (bps > 400000000u) {
            return bps;
        }
        bps = (bps * 10u) + digit;
        seen_digit = 1u;
        i++;
    }
    return seen_digit ? bps : 0u;
}

WASM_EXPORT uint32_t unimodem_parse_connect_speed_or_default(const uint8_t *buf, uint32_t len) {
    uint32_t bps = unimodem_parse_connect_speed(buf, len);
    if (bps != 0u) {
        return bps;
    }
    if (unimodem_classify_response(buf, len) == RESPONSE_CONNECT) {
        return 300u;
    }
    return 0u;
}

WASM_EXPORT uint32_t unimodem_parse_connect_has_arq(const uint8_t *buf, uint32_t len) {
    if (unimodem_classify_response(buf, len) != RESPONSE_CONNECT) {
        return 0u;
    }
    if (str_contains_ci(buf, len, "/ARQ") || str_contains_ci(buf, len, "/REL")) {
        return 1u;
    }
    return 0u;
}

/* --- Dial-string sanitizer (mirrors cdevcall.cpp mfn_ConstructDialableString) --- */

static uint32_t is_valid_dial_char(uint8_t c) {
    if (c >= (uint8_t)'0' && c <= (uint8_t)'9') {
        return 1u;
    }
    if (c >= (uint8_t)'A' && c <= (uint8_t)'D') {
        return 1u;
    }
    if (c == (uint8_t)'*' || c == (uint8_t)'#' ||
        c == (uint8_t)'T' || c == (uint8_t)'P' ||
        c == (uint8_t)',' || c == (uint8_t)'!' ||
        c == (uint8_t)'W' || c == (uint8_t)'@') {
        return 1u;
    }
    return 0u;
}

/* Strips invalid characters and preserves 0-9, *, #, A-D, T, P, ',', '!', 'W', '@'.
 * Stops at '|' (subaddress) or '^' (name field), matching mfn_ConstructDialableString.
 * Writes NUL terminator when room remains; returns byte count excluding NUL.
 */
WASM_EXPORT uint32_t unimodem_sanitize_dial_string(
    const uint8_t *in_buf,
    uint32_t in_len,
    uint8_t *out_buf,
    uint32_t out_cap
) {
    uint32_t i;
    uint32_t pos = 0u;

    if (!out_buf || out_cap == 0u) {
        return 0u;
    }
    if (!in_buf || in_len == 0u) {
        out_buf[0] = 0u;
        return 0u;
    }
    for (i = 0u; i < in_len; i++) {
        uint8_t raw = in_buf[i];
        uint8_t up;
        if (raw == (uint8_t)'|' || raw == (uint8_t)'^' || raw == 0u) {
            break;
        }
        up = ascii_upper(raw);
        if (is_valid_dial_char(up)) {
            if (pos + 1u >= out_cap) {
                break;
            }
            out_buf[pos++] = up;
        }
    }
    out_buf[pos] = 0u;
    return pos;
}

/* --- AT command string builder --- */

/* Builds a CR-terminated, NUL-terminated AT command string in out_buf.
 * Returns length written (excluding NUL), or 0 on error / insufficient capacity.
 *
 * cmd_id:
 *   1 ATZ (param 0 -> "ATZ\r", param 1..9 -> "ATZ<n>\r")
 *   2 ATE (param 0/1 -> "ATE0\r" / "ATE1\r")
 *   3 ATV (param 0/1 -> "ATV0\r" / "ATV1\r")
 *   4 ATQ (param 0/1 -> "ATQ0\r" / "ATQ1\r")
 *   5 ATDT ("ATDT<sanitized dial_buf>\r")
 *   6 ATDP ("ATDP<sanitized dial_buf>\r")
 *   7 ATH (param 0 -> "ATH0\r", param 1 -> "ATH1\r")
 *   8 ATA ("ATA\r")
 *   9 ATS0 (param 0..255 -> "ATS0=<n>\r")
 *  10 AT+MS (dial_len>0 -> "AT+MS=<filtered args>\r",
 *            param==0xFFFFFFFF -> "AT+MS?\r",
 *            else -> "AT+MS=<param>\r")
 */
WASM_EXPORT uint32_t unimodem_build_at_cmd(
    uint32_t cmd_id,
    uint32_t param,
    const uint8_t *dial_buf,
    uint32_t dial_len,
    uint8_t *out_buf,
    uint32_t out_cap
) {
    uint32_t pos = 0u;
    uint32_t usable;

    if (!out_buf || out_cap < 4u) {
        return 0u;
    }
    usable = out_cap - 1u; /* reserve room for trailing NUL */

    switch (cmd_id) {
        case UM_CMD_ATZ:
            pos = buf_append_lit(out_buf, usable, pos, "ATZ");
            if (param > 0u && param <= 9u) {
                pos = buf_append_u32(out_buf, usable, pos, param);
            }
            break;

        case UM_CMD_ATE:
            pos = buf_append_lit(out_buf, usable, pos, (param != 0u) ? "ATE1" : "ATE0");
            break;

        case UM_CMD_ATV:
            pos = buf_append_lit(out_buf, usable, pos, (param != 0u) ? "ATV1" : "ATV0");
            break;

        case UM_CMD_ATQ:
            pos = buf_append_lit(out_buf, usable, pos, (param != 0u) ? "ATQ1" : "ATQ0");
            break;

        case UM_CMD_ATDT:
        case UM_CMD_ATDP: {
            uint32_t dlen;
            pos = buf_append_lit(out_buf, usable, pos,
                                 (cmd_id == UM_CMD_ATDT) ? "ATDT" : "ATDP");
            if (pos >= usable) {
                return 0u;
            }
            if (dial_buf && dial_len > 0u) {
                dlen = unimodem_sanitize_dial_string(dial_buf, dial_len,
                                                     out_buf + pos, usable - pos);
                pos += dlen;
            }
            break;
        }

        case UM_CMD_ATH:
            pos = buf_append_lit(out_buf, usable, pos, (param != 0u) ? "ATH1" : "ATH0");
            break;

        case UM_CMD_ATA:
            pos = buf_append_lit(out_buf, usable, pos, "ATA");
            break;

        case UM_CMD_ATS0:
            if (param > 255u) {
                param = 255u;
            }
            pos = buf_append_lit(out_buf, usable, pos, "ATS0=");
            pos = buf_append_u32(out_buf, usable, pos, param);
            break;

        case UM_CMD_AT_PLUS_MS:
            pos = buf_append_lit(out_buf, usable, pos, "AT+MS");
            if (dial_buf && dial_len > 0u) {
                uint32_t i;
                pos = buf_append_byte(out_buf, usable, pos, (uint8_t)'=');
                for (i = 0u; i < dial_len; i++) {
                    uint8_t c = ascii_upper(dial_buf[i]);
                    if ((c >= (uint8_t)'0' && c <= (uint8_t)'9') ||
                        (c >= (uint8_t)'A' && c <= (uint8_t)'Z') ||
                        c == (uint8_t)',' || c == (uint8_t)'_') {
                        pos = buf_append_byte(out_buf, usable, pos, c);
                        if (pos > usable) {
                            return 0u;
                        }
                    }
                }
            } else if (param == UM_MS_QUERY) {
                pos = buf_append_byte(out_buf, usable, pos, (uint8_t)'?');
            } else {
                pos = buf_append_byte(out_buf, usable, pos, (uint8_t)'=');
                pos = buf_append_u32(out_buf, usable, pos, param);
            }
            break;

        default:
            return 0u;
    }

    if (pos >= usable) {
        return 0u;
    }
    pos = buf_append_byte(out_buf, usable, pos, (uint8_t)'\r');
    if (pos > usable) {
        return 0u;
    }
    out_buf[pos] = 0u;
    return pos;
}

/* --- Call state machine (cdev.h LineState / CALLINFO semantics) --- */

WASM_EXPORT void unimodem_fsm_reset(void) {
    g_call_state = UM_CALL_IDLE;
    g_connect_bps = 0u;
    g_ring_count = 0u;
    g_last_error = IDERR_SUCCESS;
    g_last_response = RESPONSE_UNKNOWN;
}

WASM_EXPORT uint32_t unimodem_fsm_get_state(void) {
    return g_call_state;
}

WASM_EXPORT uint32_t unimodem_fsm_get_line_state(void) {
    switch (g_call_state) {
        case UM_CALL_IDLE:
        case UM_CALL_BUSY:
        case UM_CALL_NO_CARRIER:
            return LS_ONHOOK_NOTMONITORING;
        case UM_CALL_RINGING:
        case UM_CALL_OFFERING:
            return LS_ONHOOK_MONITORING;
        case UM_CALL_DIALING:
            return LS_OFFHOOK_DIALING;
        case UM_CALL_CONNECTED:
            return LS_OFFHOOK_CONNECTED;
        case UM_CALL_DISCONNECTING:
            return LS_OFFHOOK_DROPPING;
        default:
            return LS_ONHOOK_NOTMONITORING;
    }
}

WASM_EXPORT uint32_t unimodem_fsm_get_connect_bps(void) {
    return g_connect_bps;
}

WASM_EXPORT uint32_t unimodem_fsm_get_ring_count(void) {
    return g_ring_count;
}

WASM_EXPORT uint32_t unimodem_fsm_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t unimodem_fsm_get_last_response(void) {
    return g_last_response;
}

WASM_EXPORT uint32_t unimodem_fsm_can_transition(uint32_t from_state, uint32_t to_state) {
    if (from_state == to_state) {
        return 1u;
    }
    switch (from_state) {
        case UM_CALL_IDLE:
            return (to_state == UM_CALL_DIALING ||
                    to_state == UM_CALL_RINGING ||
                    to_state == UM_CALL_OFFERING) ? 1u : 0u;
        case UM_CALL_DIALING:
            return (to_state == UM_CALL_CONNECTED ||
                    to_state == UM_CALL_BUSY ||
                    to_state == UM_CALL_NO_CARRIER ||
                    to_state == UM_CALL_DISCONNECTING ||
                    to_state == UM_CALL_IDLE) ? 1u : 0u;
        case UM_CALL_RINGING:
            return (to_state == UM_CALL_OFFERING ||
                    to_state == UM_CALL_CONNECTED ||
                    to_state == UM_CALL_DISCONNECTING ||
                    to_state == UM_CALL_NO_CARRIER ||
                    to_state == UM_CALL_IDLE) ? 1u : 0u;
        case UM_CALL_OFFERING:
            return (to_state == UM_CALL_CONNECTED ||
                    to_state == UM_CALL_DISCONNECTING ||
                    to_state == UM_CALL_NO_CARRIER ||
                    to_state == UM_CALL_IDLE) ? 1u : 0u;
        case UM_CALL_CONNECTED:
            return (to_state == UM_CALL_DISCONNECTING ||
                    to_state == UM_CALL_NO_CARRIER ||
                    to_state == UM_CALL_IDLE) ? 1u : 0u;
        case UM_CALL_DISCONNECTING:
            return (to_state == UM_CALL_IDLE ||
                    to_state == UM_CALL_NO_CARRIER) ? 1u : 0u;
        case UM_CALL_BUSY:
        case UM_CALL_NO_CARRIER:
            return (to_state == UM_CALL_IDLE ||
                    to_state == UM_CALL_DIALING ||
                    to_state == UM_CALL_RINGING) ? 1u : 0u;
        default:
            return 0u;
    }
}

static uint32_t fsm_apply_state(uint32_t target, uint32_t err) {
    if (!unimodem_fsm_can_transition(g_call_state, target)) {
        g_last_error = IDERR_WRONGSTATE;
        return g_call_state;
    }
    g_call_state = target;
    g_last_error = err;
    return g_call_state;
}

WASM_EXPORT uint32_t unimodem_fsm_step(uint32_t event) {
    switch (event) {
        case UM_EVT_RESET:
            unimodem_fsm_reset();
            return g_call_state;

        case UM_EVT_DIAL:
            g_connect_bps = 0u;
            g_ring_count = 0u;
            return fsm_apply_state(UM_CALL_DIALING, IDERR_SUCCESS);

        case UM_EVT_RING:
            if (g_call_state == UM_CALL_IDLE || g_call_state == UM_CALL_BUSY ||
                g_call_state == UM_CALL_NO_CARRIER) {
                g_ring_count = 1u;
                return fsm_apply_state(UM_CALL_RINGING, IDERR_SUCCESS);
            }
            if (g_call_state == UM_CALL_RINGING) {
                g_ring_count++;
                if (g_ring_count >= 2u) {
                    return fsm_apply_state(UM_CALL_OFFERING, IDERR_SUCCESS);
                }
                g_last_error = IDERR_SUCCESS;
                return g_call_state;
            }
            if (g_call_state == UM_CALL_OFFERING) {
                g_ring_count++;
                g_last_error = IDERR_SUCCESS;
                return g_call_state;
            }
            g_last_error = IDERR_WRONGSTATE;
            return g_call_state;

        case UM_EVT_OFFER:
            return fsm_apply_state(UM_CALL_OFFERING, IDERR_SUCCESS);

        case UM_EVT_ANSWER:
            if (g_call_state == UM_CALL_RINGING || g_call_state == UM_CALL_OFFERING) {
                return fsm_apply_state(UM_CALL_OFFERING, IDERR_SUCCESS);
            }
            g_last_error = IDERR_WRONGSTATE;
            return g_call_state;

        case UM_EVT_CONNECT:
            return fsm_apply_state(UM_CALL_CONNECTED, IDERR_SUCCESS);

        case UM_EVT_BUSY:
            g_connect_bps = 0u;
            return fsm_apply_state(UM_CALL_BUSY, IDERR_MD_LINE_BUSY);

        case UM_EVT_NO_CARRIER:
            g_connect_bps = 0u;
            return fsm_apply_state(UM_CALL_NO_CARRIER, IDERR_MD_LINE_NOCARRIER);

        case UM_EVT_NO_DIALTONE:
            g_connect_bps = 0u;
            return fsm_apply_state(UM_CALL_NO_CARRIER, IDERR_MD_LINE_NODIALTONE);

        case UM_EVT_NO_ANSWER:
            g_connect_bps = 0u;
            return fsm_apply_state(UM_CALL_NO_CARRIER, IDERR_MD_LINE_NOANSWER);

        case UM_EVT_HANGUP:
            if (g_call_state == UM_CALL_IDLE) {
                g_last_error = IDERR_SAMESTATE;
                return g_call_state;
            }
            return fsm_apply_state(UM_CALL_DISCONNECTING, IDERR_SUCCESS);

        case UM_EVT_COMPLETE_DISCONNECT:
            g_connect_bps = 0u;
            g_ring_count = 0u;
            return fsm_apply_state(UM_CALL_IDLE, IDERR_SUCCESS);

        case UM_EVT_ERROR:
            g_last_error = IDERR_MD_DEVICE_ERROR;
            if (g_call_state == UM_CALL_DIALING) {
                return fsm_apply_state(UM_CALL_IDLE, IDERR_MD_DEVICE_ERROR);
            }
            return g_call_state;

        default:
            g_last_error = IDERR_MD_BAD_PARAM;
            return g_call_state;
    }
}

WASM_EXPORT uint32_t unimodem_fsm_on_response(const uint8_t *buf, uint32_t len) {
    uint32_t resp = unimodem_classify_response(buf, len);
    g_last_response = resp;

    switch (resp) {
        case RESPONSE_OK:
            if (g_call_state == UM_CALL_DISCONNECTING) {
                return unimodem_fsm_step(UM_EVT_COMPLETE_DISCONNECT);
            }
            g_last_error = IDERR_SUCCESS;
            return g_call_state;

        case RESPONSE_CONNECT: {
            uint32_t bps = unimodem_parse_connect_speed_or_default(buf, len);
            uint32_t next = unimodem_fsm_step(UM_EVT_CONNECT);
            if (next == UM_CALL_CONNECTED && g_last_error == IDERR_SUCCESS) {
                g_connect_bps = bps;
            }
            return next;
        }

        case RESPONSE_RING:
        case RESPONSE_RINGA:
        case RESPONSE_RINGB:
        case RESPONSE_RINGC:
            return unimodem_fsm_step(UM_EVT_RING);

        case RESPONSE_BUSY:
            return unimodem_fsm_step(UM_EVT_BUSY);

        case RESPONSE_NOCARRIER:
            return unimodem_fsm_step(UM_EVT_NO_CARRIER);

        case RESPONSE_NODIALTONE:
            return unimodem_fsm_step(UM_EVT_NO_DIALTONE);

        case RESPONSE_NOANSWER:
            return unimodem_fsm_step(UM_EVT_NO_ANSWER);

        case RESPONSE_ERROR:
        case RESPONSE_BLACKLISTED:
        case RESPONSE_DELAYED:
            g_last_error = unimodem_response_to_iderr(resp);
            return g_call_state;

        default:
            return g_call_state;
    }
}
