/*
 * Standalone freestanding C->WASM port of the NT 5.1 Telnet Client
 * command parser and IAC/SB negotiation state machine.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/services/telnet/client/:
 *   - commands.h : TelnetCommand dispatch declarations, SfuZeroMemory
 *   - commands.c : CloseTelnetSession, DisplayParameters, OpenTelnetSession,
 *                  QuitTelnet, PrintStatus, SendOptions, SetOptions,
 *                  UnsetOptions, GetRequestedTermType, SqueezeWhiteSpace,
 *                  RemoveLeadingNTrailingWhiteSpaces, SkipLeadingWhiteSpaces,
 *                  GetPortNumber, PrepareForNAWS
 *   - netio.c    : rgchTermType, FProcessDont, DoNawsSubNegotiation,
 *                  FProcessDo, FProcessWont, FProcessWill, StuffEscapeIACs,
 *                  GetVariable, FProcessSB, FProcessIAC, FProcessFDRead
 *   - telnet.h   : IAC, DONT, DO, WONT, WILL, SB, GA, EL, EC, AYT, AO, IP,
 *                  BREAK, DM, NOP, SE, TO_*, TT_*, VAR, VALUE, ESC, USERVAR,
 *                  AU_*, AUTH_TYPE_*, NTLM_*
 *   - wintel.h   : TT_UNKNOWN..TT_VTNT, fdwLocalEcho, TELNET_PORT,
 *                  cchMaxHostName, MAX_STRING_LENGTH, MAX_BUFFER_SIZE,
 *                  Connecting..Telnet
 */

#define WASM_EXPORT __attribute__((visibility("default")))

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

/* telnet.h: Telnet protocol commands */
#define IAC     255u
#define DONT    254u
#define DO      253u
#define WONT    252u
#define WILL    251u
#define SB      250u
#define GA      249u
#define EL      248u
#define EC      247u
#define AYT     246u
#define AO      245u
#define IP      244u
#define BREAK   243u
#define DM      242u
#define NOP     241u
#define SE      240u
#define SYNCH   242u

/* telnet.h: Telnet options */
#define TO_BINARY               0u
#define TO_ECHO                 1u
#define TO_SGA                  3u
#define TO_TM                   6u
#define TO_TERM_TYPE            24u
#define TO_NAWS                 31u
#define TO_TOGGLE_FLOW_CONTROL  33u
#define TO_ENVIRON              36u
#define TO_AUTH                 37u
#define TO_NEW_ENVIRON          39u

/* telnet.h: subnegotiation tags */
#define TT_IS       0u
#define TT_SEND     1u

#define VAR         0u
#define VALUE       1u
#define ESC         2u
#define USERVAR     3u

#define AU_IS       0u
#define AU_SEND     1u
#define AU_REPLY    2u
#define AU_NAME     3u

#define AUTH_TYPE_NULL  0u
#define AUTH_TYPE_NTLM  15u

#define NTLM_AUTH       0u
#define NTLM_CHALLENGE  1u
#define NTLM_RESPONSE   2u
#define NTLM_ACCEPT     3u
#define NTLM_REJECT     4u

/* wintel.h: terminal types (TT_UNKNOWN represented as 0xFFFFFFFFu) */
#define TT_UNKNOWN  0xFFFFFFFFu
#define TT_ANSI     0u
#define TT_VT100    1u
#define TT_VT52     2u
#define TT_VTNT     3u
#define TT_COUNT    4u

/* wintel.h: connection states */
#define STATE_CONNECTING            0u
#define STATE_AUTHENTICATING        1u
#define STATE_AUTH_CHALLENGE_RECVD  2u
#define STATE_TELNET                3u
#define STATE_DISCONNECTED          4u

/* wintel.h: flags and defaults */
#define TELNET_PORT         23u
#define FDW_LOCAL_ECHO      0x0010u
#define MODE_CONSOLE        0u
#define MODE_STREAM         1u
#define MAX_HOST_LEN        256u
#define MAX_LOGFILE_LEN     260u
#define MAX_BUF_SZ          2048u
#define MAX_PENDING_SZ      512u
#define DEFAULT_ROWS        25u
#define DEFAULT_COLS        80u
#define DEFAULT_ESCAPE_CHAR 0x1Du /* Ctrl+] */

/* Command IDs matching commands.h / commands.c */
#define CMD_NONE        0u
#define CMD_OPEN        1u
#define CMD_CLOSE       2u
#define CMD_DISPLAY     3u
#define CMD_SET         4u
#define CMD_UNSET       5u
#define CMD_SEND        6u
#define CMD_STATUS      7u
#define CMD_QUIT        8u
#define CMD_HELP        9u
#define CMD_UNKNOWN     10u

/* Error / status return codes */
#define ERR_OK              0u
#define ERR_INVALID_ARG     1u
#define ERR_NOT_CONNECTED   2u
#define ERR_BAD_TERM        3u
#define ERR_BAD_MODE        4u
#define ERR_UNKNOWN_OPT     5u
#define ERR_BUF_OVERFLOW    6u
#define ERR_UNKNOWN_CMD     7u
#define ERR_NO_LOGFILE      8u

/* Option bitmask exposed by telnetc_get_flags() */
#define FLAG_CONNECTED          (1u << 0)
#define FLAG_WILL_AUTH          (1u << 1)
#define FLAG_LOCAL_ECHO         (1u << 2)
#define FLAG_CRLF               (1u << 3)
#define FLAG_LOGGING            (1u << 4)
#define FLAG_BSASDEL            (1u << 5)
#define FLAG_DELASBS            (1u << 6)
#define FLAG_ESCAPE_VALID       (1u << 7)
#define FLAG_MODE_STREAM        (1u << 8)
#define FLAG_SENT_WILL_NAWS     (1u << 9)
#define FLAG_DONT_NAWS_RECVD    (1u << 10)
#define FLAG_RESP_WILL_ECHO     (1u << 11)
#define FLAG_RESP_WILL_SGA      (1u << 12)
#define FLAG_RESP_DO_AUTH       (1u << 13)
#define FLAG_RESP_DO_NAWS       (1u << 14)
#define FLAG_NOT_TELNET         (1u << 15)
#define FLAG_FLUSH_OUT          (1u << 16)
#define FLAG_QUIT_REQUESTED     (1u << 17)

/* netio.c: char *rgchTermType[] = { "ANSI", "VT100", "VT52", "VTNT" }; */
static const char *const s_term_types[TT_COUNT] = {
    "ANSI",
    "VT100",
    "VT52",
    "VTNT"
};

/* Static buffers (keep wasm 64 KiB stack clean) */
static uint8_t s_in_buf[MAX_BUF_SZ];
static uint8_t s_out_buf[MAX_BUF_SZ];
static uint8_t s_resp_buf[MAX_BUF_SZ];
static uint8_t s_pending_buf[MAX_PENDING_SZ];
static uint8_t s_host_buf[MAX_HOST_LEN];
static uint8_t s_logfile_buf[MAX_LOGFILE_LEN];
static uint8_t s_user_buf[64];

static uint32_t s_in_len;
static uint32_t s_out_len;
static uint32_t s_resp_len;
static uint32_t s_pending_len; /* pwi->nd.cbOld */

/* Session / UI / Terminal state */
static uint32_t s_state;
static uint32_t s_connected;
static uint32_t s_port;
static uint32_t s_rows;
static uint32_t s_cols;
static uint32_t s_mode;
static uint32_t s_debug_flags;
static uint32_t s_honor_local_echo;
static uint32_t s_will_auth;
static uint32_t s_crlf;
static uint32_t s_logging;
static uint32_t s_bs_as_del;
static uint32_t s_del_as_bs;
static uint32_t s_escape_valid;
static uint32_t s_escape_char;
static uint32_t s_not_telnet;
static uint32_t s_flush_out;
static uint32_t s_quit_requested;

static uint32_t s_req_term_type;
static uint32_t s_cur_term_type;
static uint32_t s_sent_term_type;
static uint32_t s_first_term_type_sent;

/* Negotiation guards from netio.c */
static uint32_t s_sent_will_naws;
static uint32_t s_dont_naws_recvd;
static uint32_t s_resp_will_echo;
static uint32_t s_resp_will_sga;
static uint32_t s_resp_do_auth;
static uint32_t s_resp_do_naws;

/* Stats */
static uint32_t s_stat_rx_bytes;
static uint32_t s_stat_resp_bytes;
static uint32_t s_stat_plain_bytes;
static uint32_t s_stat_iac;
static uint32_t s_stat_do;
static uint32_t s_stat_dont;
static uint32_t s_stat_will;
static uint32_t s_stat_wont;
static uint32_t s_stat_sb;
static uint32_t s_stat_naws;
static uint32_t s_stat_term_type;
static uint32_t s_stat_auth_reject;
static uint32_t s_stat_cmds;
static uint32_t s_last_cmd;
static uint32_t s_last_err;

/* commands.c: SfuZeroMemory byte-by-byte zeroing without emitting memset */
static void zero_bytes(uint8_t *ptr, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        ptr[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
}

static uint32_t str_len(const uint8_t *s) {
    uint32_t n = 0u;
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t is_ws(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t str_icmp_c(const uint8_t *a, const char *b) {
    uint32_t i = 0u;
    while (a[i] != 0u && b[i] != 0) {
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)b[i])) {
            return 0u;
        }
        i++;
    }
    return (a[i] == 0u && b[i] == 0) ? 1u : 0u;
}

static uint32_t str_icmp_prefix_c(const uint8_t *a, const char *prefix, uint32_t *out_len) {
    uint32_t i = 0u;
    while (prefix[i] != 0) {
        if (a[i] == 0u || ascii_lower(a[i]) != ascii_lower((uint8_t)prefix[i])) {
            return 0u;
        }
        i++;
    }
    *out_len = i;
    return 1u;
}

static void out_append_byte(uint8_t b) {
    if (s_out_len < MAX_BUF_SZ) {
        s_out_buf[s_out_len++] = b;
    }
}

static void out_append_cstr(const char *s) {
    uint32_t i = 0u;
    while (s[i] != 0) {
        out_append_byte((uint8_t)s[i]);
        i++;
    }
}

static void out_append_str(const uint8_t *s) {
    uint32_t i = 0u;
    while (s[i] != 0u) {
        out_append_byte(s[i]);
        i++;
    }
}

static void out_append_u32(uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (val == 0u) {
        out_append_byte((uint8_t)'0');
        return;
    }
    while (val > 0u && n < 12u) {
        tmp[n++] = (uint8_t)((uint8_t)'0' + (uint8_t)(val % 10u));
        val /= 10u;
    }
    while (n > 0u) {
        n--;
        out_append_byte(tmp[n]);
    }
}

static void resp_append_byte(uint8_t b) {
    if (s_resp_len < MAX_BUF_SZ) {
        s_resp_buf[s_resp_len++] = b;
        s_stat_resp_bytes++;
    }
}

static void resp_append_bytes(const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        resp_append_byte(src[i]);
    }
}

static void reset_negotiation_flags(void) {
    s_sent_will_naws = 0u;
    s_dont_naws_recvd = 0u;
    s_resp_will_echo = 0u;
    s_resp_will_sga = 0u;
    s_resp_do_auth = 0u;
    s_resp_do_naws = 0u;
    s_pending_len = 0u;
    zero_bytes(s_pending_buf, MAX_PENDING_SZ);
}

/* commands.c: GetRequestedTermType */
static uint32_t get_requested_term_type(const uint8_t *term) {
    if (str_icmp_c(term, "ansi")) {
        return TT_ANSI;
    }
    if (str_icmp_c(term, "vt100")) {
        return TT_VT100;
    }
    if (str_icmp_c(term, "vt52")) {
        return TT_VT52;
    }
    if (str_icmp_c(term, "vtnt")) {
        return TT_VTNT;
    }
    return TT_UNKNOWN;
}

/* netio.c: DoNawsSubNegotiation */
static void do_naws_subnegotiation(void) {
    uint8_t sbuf[9];
    uint32_t i = 0u;
    sbuf[i++] = (uint8_t)IAC;
    sbuf[i++] = (uint8_t)SB;
    sbuf[i++] = (uint8_t)TO_NAWS;
    sbuf[i++] = (uint8_t)((s_cols >> 8) & 0xFFu);
    sbuf[i++] = (uint8_t)(s_cols & 0xFFu);
    sbuf[i++] = (uint8_t)((s_rows >> 8) & 0xFFu);
    sbuf[i++] = (uint8_t)(s_rows & 0xFFu);
    sbuf[i++] = (uint8_t)IAC;
    sbuf[i++] = (uint8_t)SE;
    resp_append_bytes(sbuf, i);
    s_stat_naws++;
}

/* netio.c: FProcessDont */
static void process_dont(uint8_t opt) {
    uint8_t sbuf[3];
    sbuf[0] = (uint8_t)IAC;
    sbuf[1] = (uint8_t)WONT;
    sbuf[2] = opt;
    resp_append_bytes(sbuf, 3u);
    if (opt == (uint8_t)TO_NAWS) {
        s_dont_naws_recvd = 1u;
    }
}

/* netio.c: FProcessDo */
static void process_do(uint8_t opt) {
    uint8_t sbuf[6];
    uint32_t write_net = 1u;

    sbuf[0] = (uint8_t)IAC;
    sbuf[1] = (uint8_t)WONT;
    sbuf[2] = opt;

    switch (opt) {
    case TO_NEW_ENVIRON:
        sbuf[1] = (uint8_t)WILL;
        sbuf[2] = (uint8_t)TO_NEW_ENVIRON;
        break;

    case TO_NAWS:
        if (!s_sent_will_naws) {
            sbuf[1] = (uint8_t)WILL;
            sbuf[2] = (uint8_t)TO_NAWS;
            resp_append_bytes(sbuf, 3u);
            s_sent_will_naws = 1u;
        }
        do_naws_subnegotiation();
        s_resp_do_naws = 1u;
        write_net = 0u;
        break;

    case TO_ECHO:
        sbuf[1] = (uint8_t)WILL;
        sbuf[2] = (uint8_t)TO_ECHO;
        break;

    case TO_BINARY:
        sbuf[1] = (uint8_t)WILL;
        sbuf[2] = (uint8_t)TO_BINARY;
        break;

    case TO_TERM_TYPE:
        sbuf[1] = (uint8_t)WILL;
        sbuf[2] = (uint8_t)TO_TERM_TYPE;
        if (!s_resp_do_naws && !s_sent_will_naws) {
            sbuf[3] = (uint8_t)IAC;
            sbuf[4] = (uint8_t)WILL;
            sbuf[5] = (uint8_t)TO_NAWS;
            resp_append_bytes(sbuf, 6u);
            s_sent_will_naws = 1u;
            write_net = 0u;
        }
        s_sent_term_type = TT_UNKNOWN;
        break;

    case TO_AUTH:
        if (s_resp_do_auth) {
            return;
        }
        if (s_will_auth) {
            sbuf[1] = (uint8_t)WILL;
        }
        sbuf[2] = (uint8_t)TO_AUTH;
        s_resp_do_auth = 1u;
        break;

    case TO_SGA:
        sbuf[1] = (uint8_t)WILL;
        sbuf[2] = (uint8_t)TO_SGA;
        break;

    default:
        break;
    }

    if (write_net) {
        resp_append_bytes(sbuf, 3u);
    }
}

/* netio.c: FProcessWont */
static void process_wont(uint8_t opt) {
    uint8_t sbuf[3];
    sbuf[0] = (uint8_t)IAC;
    sbuf[1] = (uint8_t)DONT;
    sbuf[2] = opt;

    if (opt == (uint8_t)TO_TM) {
        s_flush_out = 0u;
        return;
    }
    resp_append_bytes(sbuf, 3u);
}

/* netio.c: FProcessWill */
static void process_will(uint8_t opt) {
    uint8_t sbuf[3];
    sbuf[0] = (uint8_t)IAC;
    sbuf[1] = (uint8_t)DONT;
    sbuf[2] = opt;

    switch (opt) {
    case TO_ECHO:
        if (s_resp_will_echo) {
            return;
        }
        sbuf[1] = (uint8_t)DO;
        sbuf[2] = (uint8_t)TO_ECHO;
        s_resp_will_echo = 1u;
        break;

    case TO_TM:
        s_flush_out = 0u;
        return;

    case TO_SGA:
        if (s_resp_will_sga) {
            return;
        }
        sbuf[1] = (uint8_t)DO;
        sbuf[2] = (uint8_t)TO_SGA;
        s_resp_will_sga = 1u;
        break;

    case TO_BINARY:
        sbuf[1] = (uint8_t)DO;
        sbuf[2] = (uint8_t)TO_BINARY;
        break;

    default:
        break;
    }

    resp_append_bytes(sbuf, 3u);
}

static void sb_append_default_vars(uint8_t *buf, uint32_t *idx, uint32_t cap) {
    uint32_t user_len = str_len(s_user_buf);
    static const char k_user[] = "USER";
    static const char k_systype[] = "SYSTEMTYPE";
    static const char k_win32[] = "WIN32";
    uint32_t needed;
    uint32_t i;

    if (user_len == 0u) {
        return;
    }
    needed = 1u + cstr_len(k_user) + 1u + user_len +
             1u + cstr_len(k_systype) + 1u + cstr_len(k_win32);
    if (*idx + needed + 2u > cap) {
        return;
    }
    buf[(*idx)++] = (uint8_t)VAR;
    for (i = 0u; k_user[i] != 0; i++) {
        buf[(*idx)++] = (uint8_t)k_user[i];
    }
    buf[(*idx)++] = (uint8_t)VALUE;
    for (i = 0u; i < user_len; i++) {
        buf[(*idx)++] = s_user_buf[i];
    }
    buf[(*idx)++] = (uint8_t)VAR;
    for (i = 0u; k_systype[i] != 0; i++) {
        buf[(*idx)++] = (uint8_t)k_systype[i];
    }
    buf[(*idx)++] = (uint8_t)VALUE;
    for (i = 0u; k_win32[i] != 0; i++) {
        buf[(*idx)++] = (uint8_t)k_win32[i];
    }
}

/* netio.c: FProcessSB (buffer points just after IAC SB, len bytes up to end of SE) */
static void process_sb(const uint8_t *buf, uint32_t len) {
    uint8_t opt;
    uint8_t sbuf[256];
    uint32_t idx;
    uint32_t i;

    if (len < 1u) {
        return;
    }
    opt = buf[0];
    s_stat_sb++;

    switch (opt) {
    case TO_NEW_ENVIRON:
        if (len >= 2u && buf[1] == (uint8_t)TT_SEND) {
            idx = 0u;
            sbuf[idx++] = (uint8_t)IAC;
            sbuf[idx++] = (uint8_t)SB;
            sbuf[idx++] = (uint8_t)TO_NEW_ENVIRON;
            sbuf[idx++] = (uint8_t)TT_IS;
            sb_append_default_vars(sbuf, &idx, 256u);
            sbuf[idx++] = (uint8_t)IAC;
            sbuf[idx++] = (uint8_t)SE;
            resp_append_bytes(sbuf, idx);
        }
        break;

    case TO_TERM_TYPE:
        s_debug_flags |= s_honor_local_echo;
        if (len >= 2u && buf[1] == (uint8_t)TT_SEND) {
            const char *tname;
            idx = 0u;
            sbuf[idx++] = (uint8_t)IAC;
            sbuf[idx++] = (uint8_t)SB;
            sbuf[idx++] = (uint8_t)TO_TERM_TYPE;
            sbuf[idx++] = (uint8_t)TT_IS;

            if (s_sent_term_type == TT_UNKNOWN && s_req_term_type != TT_UNKNOWN) {
                s_cur_term_type = s_req_term_type;
                s_first_term_type_sent = s_cur_term_type;
            } else {
                uint32_t next_tt = (s_cur_term_type + 1u) % TT_COUNT;
                if (next_tt == s_first_term_type_sent) {
                    s_cur_term_type = (s_sent_term_type < TT_COUNT) ? s_sent_term_type : TT_ANSI;
                } else {
                    s_cur_term_type = next_tt;
                }
            }

            tname = s_term_types[s_cur_term_type];
            for (i = 0u; tname[i] != 0 && idx < 13u; i++) {
                sbuf[idx++] = (uint8_t)tname[i];
            }
            sbuf[idx++] = (uint8_t)IAC;
            sbuf[idx++] = (uint8_t)SE;
            s_sent_term_type = s_cur_term_type;
            s_stat_term_type++;
            resp_append_bytes(sbuf, idx);
        }
        break;

    case TO_AUTH:
        /* Without live SSPI credentials, mirror netio.c error fallback: send AUTH_TYPE_NULL */
        if (len >= 3u && buf[1] == (uint8_t)AU_REPLY && buf[2] == (uint8_t)AUTH_TYPE_NTLM) {
            if (len >= 5u && (buf[4] == (uint8_t)NTLM_ACCEPT || buf[4] == (uint8_t)NTLM_REJECT)) {
                s_state = STATE_TELNET;
                break;
            }
        }
        s_state = STATE_TELNET;
        sbuf[0] = (uint8_t)IAC;
        sbuf[1] = (uint8_t)SB;
        sbuf[2] = (uint8_t)TO_AUTH;
        sbuf[3] = (uint8_t)AU_IS;
        sbuf[4] = (uint8_t)AUTH_TYPE_NULL;
        sbuf[5] = 0u;
        sbuf[6] = (uint8_t)IAC;
        sbuf[7] = (uint8_t)SE;
        s_stat_auth_reject++;
        resp_append_bytes(sbuf, 8u);
        break;

    default:
        break;
    }
}

/* Parse a decimal port number or default to TELNET_PORT (23) */
static uint32_t parse_port(const uint8_t *s) {
    uint32_t val = 0u;
    uint32_t i = 0u;
    if (s[0] == 0u) {
        return TELNET_PORT;
    }
    if (!is_digit(s[0])) {
        if (str_icmp_c(s, "telnet")) {
            return TELNET_PORT;
        }
        return 0u;
    }
    while (s[i] != 0u && is_digit(s[i])) {
        val = val * 10u + (uint32_t)(s[i] - (uint8_t)'0');
        if (val > 65535u) {
            return 0u;
        }
        i++;
    }
    return val;
}

static uint32_t read_token(const uint8_t *src, uint32_t *pos, uint8_t *dst, uint32_t cap) {
    uint32_t i = *pos;
    uint32_t n = 0u;
    while (src[i] != 0u && is_ws(src[i])) {
        i++;
    }
    while (src[i] != 0u && !is_ws(src[i])) {
        if (n + 1u < cap) {
            dst[n++] = src[i];
        }
        i++;
    }
    dst[n] = 0u;
    *pos = i;
    return n;
}

static void write_display_output(void) {
    out_append_cstr("Escape: ");
    if (s_escape_valid) {
        out_append_cstr("0x");
        {
            static const char hex[] = "0123456789ABCDEF";
            out_append_byte((uint8_t)hex[(s_escape_char >> 4) & 0xFu]);
            out_append_byte((uint8_t)hex[s_escape_char & 0xFu]);
        }
    } else {
        out_append_cstr("OFF");
    }
    out_append_cstr("\nNTLM: ");
    out_append_cstr(s_will_auth ? "ON" : "OFF");
    out_append_cstr("\nLocalEcho: ");
    out_append_cstr((s_debug_flags & FDW_LOCAL_ECHO) ? "ON" : "OFF");
    out_append_cstr("\nCRLF: ");
    out_append_cstr(s_crlf ? "CRLF" : "CR");
    out_append_cstr("\nMode: ");
    out_append_cstr((s_mode == MODE_STREAM) ? "STREAM" : "CONSOLE");
    out_append_cstr("\nTermType: ");
    out_append_cstr(s_term_types[s_req_term_type < TT_COUNT ? s_req_term_type : TT_ANSI]);
    if (s_connected && s_sent_term_type < TT_COUNT) {
        out_append_cstr("\nNegotiatedTerm: ");
        out_append_cstr(s_term_types[s_sent_term_type]);
    }
    out_append_cstr("\nLogging: ");
    out_append_cstr(s_logging ? "ON" : "OFF");
    out_append_byte((uint8_t)'\n');
}

static void write_status_output(void) {
    if (s_connected) {
        out_append_cstr("Connected ");
        out_append_str(s_host_buf);
        out_append_byte((uint8_t)':');
        out_append_u32(s_port);
        if (s_sent_term_type < TT_COUNT) {
            out_append_cstr(" (");
            out_append_cstr(s_term_types[s_sent_term_type]);
            out_append_byte((uint8_t)')');
        }
        out_append_byte((uint8_t)'\n');
    } else {
        out_append_cstr("Not connected\n");
    }
}

/* =========================================================================
 * Exported WASM API
 * ========================================================================= */

WASM_EXPORT void telnetc_init(void) {
    zero_bytes(s_in_buf, MAX_BUF_SZ);
    zero_bytes(s_out_buf, MAX_BUF_SZ);
    zero_bytes(s_resp_buf, MAX_BUF_SZ);
    zero_bytes(s_host_buf, MAX_HOST_LEN);
    zero_bytes(s_logfile_buf, MAX_LOGFILE_LEN);
    zero_bytes(s_user_buf, 64u);
    s_in_len = 0u;
    s_out_len = 0u;
    s_resp_len = 0u;

    reset_negotiation_flags();

    s_state = STATE_DISCONNECTED;
    s_connected = 0u;
    s_port = TELNET_PORT;
    s_rows = DEFAULT_ROWS;
    s_cols = DEFAULT_COLS;
    s_mode = MODE_CONSOLE;
    s_debug_flags = 0u;
    s_honor_local_echo = 0u;
    s_will_auth = 0u;
    s_crlf = 0u;
    s_logging = 0u;
    s_bs_as_del = 0u;
    s_del_as_bs = 0u;
    s_escape_valid = 1u;
    s_escape_char = DEFAULT_ESCAPE_CHAR;
    s_not_telnet = 1u;
    s_flush_out = 0u;
    s_quit_requested = 0u;

    s_req_term_type = TT_ANSI;
    s_cur_term_type = TT_ANSI;
    s_sent_term_type = TT_UNKNOWN;
    s_first_term_type_sent = TT_ANSI;

    s_stat_rx_bytes = 0u;
    s_stat_resp_bytes = 0u;
    s_stat_plain_bytes = 0u;
    s_stat_iac = 0u;
    s_stat_do = 0u;
    s_stat_dont = 0u;
    s_stat_will = 0u;
    s_stat_wont = 0u;
    s_stat_sb = 0u;
    s_stat_naws = 0u;
    s_stat_term_type = 0u;
    s_stat_auth_reject = 0u;
    s_stat_cmds = 0u;
    s_last_cmd = CMD_NONE;
    s_last_err = ERR_OK;
}

WASM_EXPORT void telnetc_reset(void) {
    telnetc_init();
}

WASM_EXPORT uint32_t telnetc_in_buf(void) {
    return (uint32_t)(unsigned long)s_in_buf;
}

WASM_EXPORT uint32_t telnetc_out_buf(void) {
    return (uint32_t)(unsigned long)s_out_buf;
}

WASM_EXPORT uint32_t telnetc_resp_buf(void) {
    return (uint32_t)(unsigned long)s_resp_buf;
}

WASM_EXPORT uint32_t telnetc_out_len(void) {
    return s_out_len;
}

WASM_EXPORT uint32_t telnetc_resp_len(void) {
    return s_resp_len;
}

WASM_EXPORT uint32_t telnetc_buf_cap(void) {
    return MAX_BUF_SZ;
}

WASM_EXPORT void telnetc_clear_outputs(void) {
    s_out_len = 0u;
    s_resp_len = 0u;
}

WASM_EXPORT void telnetc_set_window_size(uint32_t cols, uint32_t rows) {
    if (cols == 0u || rows == 0u) {
        s_last_err = ERR_INVALID_ARG;
        return;
    }
    s_cols = (cols > 65535u) ? 65535u : cols;
    s_rows = (rows > 65535u) ? 65535u : rows;
    s_last_err = ERR_OK;
}

WASM_EXPORT void telnetc_set_username(uint32_t len) {
    uint32_t n = (len > 63u) ? 63u : len;
    zero_bytes(s_user_buf, 64u);
    copy_bytes(s_user_buf, s_in_buf, n);
    s_user_buf[n] = 0u;
}

/* netio.c: DoNawsSubNegotiation exposed directly */
WASM_EXPORT uint32_t telnetc_build_naws(void) {
    s_resp_len = 0u;
    do_naws_subnegotiation();
    return s_resp_len;
}

/* netio.c: FSendTelnetCommands / FSendSynch */
WASM_EXPORT uint32_t telnetc_build_cmd(uint32_t cmd) {
    s_resp_len = 0u;
    resp_append_byte((uint8_t)IAC);
    resp_append_byte((uint8_t)(cmd & 0xFFu));
    return s_resp_len;
}

/* netio.c: StuffEscapeIACs from s_in_buf[0..len) into s_resp_buf */
WASM_EXPORT uint32_t telnetc_stuff_iacs(uint32_t len) {
    uint32_t i;
    if (len > MAX_BUF_SZ) {
        s_last_err = ERR_BUF_OVERFLOW;
        return 0u;
    }
    s_resp_len = 0u;
    for (i = 0u; i < len; i++) {
        uint8_t b = s_in_buf[i];
        resp_append_byte(b);
        if (b == (uint8_t)IAC) {
            resp_append_byte((uint8_t)IAC);
        }
    }
    s_last_err = ERR_OK;
    return s_resp_len;
}

/*
 * Feed server bytes from s_in_buf[0..len) through the IAC/SB state machine
 * (mirroring FProcessFDRead / FProcessIAC / FProcessSB in netio.c).
 * Plain bytes go to s_out_buf; protocol replies go to s_resp_buf.
 * Returns number of plain bytes written to s_out_buf.
 */
WASM_EXPORT uint32_t telnetc_feed_rx(uint32_t len) {
    static uint8_t work[MAX_PENDING_SZ + MAX_BUF_SZ];
    uint32_t total;
    uint32_t pos = 0u;

    if (len > MAX_BUF_SZ) {
        s_last_err = ERR_BUF_OVERFLOW;
        return 0u;
    }

    s_out_len = 0u;
    s_resp_len = 0u;
    s_stat_rx_bytes += len;

    copy_bytes(work, s_pending_buf, s_pending_len);
    copy_bytes(work + s_pending_len, s_in_buf, len);
    total = s_pending_len + len;
    s_pending_len = 0u;

    while (pos < total) {
        uint8_t c = work[pos];
        if (c == (uint8_t)IAC) {
            if (pos + 1u >= total) {
                s_pending_buf[0] = (uint8_t)IAC;
                s_pending_len = 1u;
                break;
            }
            {
                uint8_t cmd = work[pos + 1u];
                if (cmd == (uint8_t)IAC) {
                    /* Escaped IAC data byte */
                    out_append_byte((uint8_t)IAC);
                    s_stat_plain_bytes++;
                    pos += 2u;
                    continue;
                }

                s_not_telnet = 0u;
                s_stat_iac++;

                if (cmd == (uint8_t)DO || cmd == (uint8_t)DONT ||
                    cmd == (uint8_t)WILL || cmd == (uint8_t)WONT) {
                    if (pos + 2u >= total) {
                        uint32_t rem = total - pos;
                        if (rem > MAX_PENDING_SZ) {
                            rem = MAX_PENDING_SZ;
                        }
                        copy_bytes(s_pending_buf, work + pos, rem);
                        s_pending_len = rem;
                        break;
                    }
                    {
                        uint8_t opt = work[pos + 2u];
                        if (cmd == (uint8_t)DO) {
                            s_stat_do++;
                            process_do(opt);
                        } else if (cmd == (uint8_t)DONT) {
                            s_stat_dont++;
                            process_dont(opt);
                        } else if (cmd == (uint8_t)WILL) {
                            s_stat_will++;
                            process_will(opt);
                        } else {
                            s_stat_wont++;
                            process_wont(opt);
                        }
                        pos += 3u;
                    }
                } else if (cmd == (uint8_t)SB) {
                    uint32_t sb_start = pos + 2u;
                    uint32_t scan = sb_start;
                    uint32_t found = 0u;
                    while (scan < total) {
                        if (work[scan] == (uint8_t)SE) {
                            found = 1u;
                            break;
                        }
                        scan++;
                    }
                    if (!found) {
                        uint32_t rem = total - pos;
                        if (rem > MAX_PENDING_SZ) {
                            rem = MAX_PENDING_SZ;
                        }
                        copy_bytes(s_pending_buf, work + pos, rem);
                        s_pending_len = rem;
                        break;
                    }
                    process_sb(work + sb_start, scan - sb_start);
                    pos = scan + 1u;
                } else {
                    /* Two-byte command (AYT, AO, IP, BREAK, DM, NOP, GA, EC, EL) */
                    pos += 2u;
                }
            }
        } else {
            out_append_byte(c);
            s_stat_plain_bytes++;
            pos++;
        }
    }

    s_last_err = ERR_OK;
    return s_out_len;
}

/*
 * Parse and execute an interactive telnet prompt command line placed in
 * s_in_buf[0..len). Returns CMD_* ID and writes any formatted response to
 * s_out_buf and any wire bytes (from `send`) to s_resp_buf.
 */
WASM_EXPORT uint32_t telnetc_exec_command(uint32_t len) {
    static uint8_t line[MAX_BUF_SZ];
    static uint8_t tok[256];
    static uint8_t arg[256];
    uint32_t pos = 0u;
    uint32_t pfx = 0u;
    uint32_t n;

    s_out_len = 0u;
    s_resp_len = 0u;
    s_last_err = ERR_OK;

    if (len >= MAX_BUF_SZ) {
        s_last_err = ERR_BUF_OVERFLOW;
        s_last_cmd = CMD_NONE;
        return CMD_NONE;
    }

    copy_bytes(line, s_in_buf, len);
    line[len] = 0u;

    /* commands.c: trim trailing whitespace */
    n = len;
    while (n > 0u && is_ws(line[n - 1u])) {
        line[n - 1u] = 0u;
        n--;
    }

    if (read_token(line, &pos, tok, 256u) == 0u) {
        s_last_cmd = CMD_NONE;
        return CMD_NONE;
    }
    s_stat_cmds++;

    if (str_icmp_c(tok, "o") || str_icmp_c(tok, "open")) {
        uint8_t host[MAX_HOST_LEN];
        uint8_t port_str[32];
        s_last_cmd = CMD_OPEN;
        if (read_token(line, &pos, host, MAX_HOST_LEN) == 0u) {
            s_last_err = ERR_INVALID_ARG;
            out_append_cstr("Usage: open host [port]\n");
            return CMD_OPEN;
        }
        if (s_connected) {
            s_connected = 0u;
            reset_negotiation_flags();
        }
        zero_bytes(s_host_buf, MAX_HOST_LEN);
        copy_bytes(s_host_buf, host, str_len(host));
        if (read_token(line, &pos, port_str, 32u) > 0u) {
            uint32_t p = parse_port(port_str);
            if (p == 0u) {
                s_last_err = ERR_INVALID_ARG;
                out_append_cstr("Invalid port\n");
                return CMD_OPEN;
            }
            s_port = p;
        } else {
            s_port = TELNET_PORT;
        }
        reset_negotiation_flags();
        s_sent_term_type = TT_UNKNOWN;
        s_cur_term_type = TT_ANSI;
        s_state = STATE_CONNECTING;
        s_connected = 1u;
        out_append_cstr("Connecting To ");
        out_append_str(s_host_buf);
        out_append_cstr("...\n");
        return CMD_OPEN;
    }

    if (str_icmp_c(tok, "c") || str_icmp_c(tok, "close")) {
        s_last_cmd = CMD_CLOSE;
        s_connected = 0u;
        s_state = STATE_DISCONNECTED;
        reset_negotiation_flags();
        s_rows = DEFAULT_ROWS;
        s_cols = DEFAULT_COLS;
        out_append_cstr("Connection closed.\n");
        return CMD_CLOSE;
    }

    if (str_icmp_c(tok, "d") || str_icmp_c(tok, "display")) {
        s_last_cmd = CMD_DISPLAY;
        write_display_output();
        return CMD_DISPLAY;
    }

    if (str_icmp_c(tok, "st") || str_icmp_c(tok, "status")) {
        s_last_cmd = CMD_STATUS;
        write_status_output();
        return CMD_STATUS;
    }

    if (str_icmp_c(tok, "q") || str_icmp_c(tok, "quit")) {
        s_last_cmd = CMD_QUIT;
        s_logging = 0u;
        s_connected = 0u;
        s_state = STATE_DISCONNECTED;
        s_quit_requested = 1u;
        reset_negotiation_flags();
        return CMD_QUIT;
    }

    if (str_icmp_c(tok, "?") || str_icmp_c(tok, "h") || str_icmp_c(tok, "help")) {
        s_last_cmd = CMD_HELP;
        out_append_cstr("close display open quit send set status unset ?\n");
        return CMD_HELP;
    }

    if (str_icmp_c(tok, "set")) {
        s_last_cmd = CMD_SET;
        if (read_token(line, &pos, arg, 256u) == 0u) {
            s_last_err = ERR_INVALID_ARG;
            out_append_cstr("Format: set option\n");
            return CMD_SET;
        }
        if (str_icmp_c(arg, "bsasdel")) {
            s_bs_as_del = 1u;
        } else if (str_icmp_c(arg, "crlf")) {
            s_crlf = 1u;
        } else if (str_icmp_c(arg, "delasbs")) {
            s_del_as_bs = 1u;
        } else if (str_icmp_c(arg, "ntlm")) {
            s_will_auth = 1u;
        } else if (str_icmp_c(arg, "localecho")) {
            s_debug_flags |= FDW_LOCAL_ECHO;
            s_honor_local_echo = FDW_LOCAL_ECHO;
        } else if (str_icmp_c(arg, "logging")) {
            if (s_logfile_buf[0] == 0u) {
                s_last_err = ERR_NO_LOGFILE;
                s_logging = 0u;
            } else {
                s_logging = 1u;
            }
        } else if (str_icmp_c(arg, "logfile")) {
            uint8_t fname[MAX_LOGFILE_LEN];
            if (read_token(line, &pos, fname, MAX_LOGFILE_LEN) == 0u) {
                s_last_err = ERR_INVALID_ARG;
            } else {
                zero_bytes(s_logfile_buf, MAX_LOGFILE_LEN);
                copy_bytes(s_logfile_buf, fname, str_len(fname));
                s_logging = 1u;
            }
        } else if (str_icmp_c(arg, "escape")) {
            uint8_t esc_tok[16];
            if (read_token(line, &pos, esc_tok, 16u) > 0u) {
                s_escape_char = (uint32_t)esc_tok[0];
            }
            s_escape_valid = 1u;
        } else if (str_icmp_c(arg, "mode")) {
            uint8_t mtok[32];
            if (read_token(line, &pos, mtok, 32u) == 0u) {
                s_last_err = ERR_BAD_MODE;
            } else if (str_icmp_c(mtok, "stream")) {
                s_mode = MODE_STREAM;
            } else if (str_icmp_c(mtok, "console")) {
                s_mode = MODE_CONSOLE;
            } else {
                s_last_err = ERR_BAD_MODE;
            }
        } else if (str_icmp_c(arg, "term")) {
            uint8_t ttok[32];
            uint32_t tt;
            if (read_token(line, &pos, ttok, 32u) == 0u) {
                s_last_err = ERR_BAD_TERM;
            } else {
                tt = get_requested_term_type(ttok);
                if (tt == TT_UNKNOWN) {
                    s_last_err = ERR_BAD_TERM;
                } else {
                    s_req_term_type = tt;
                }
            }
        } else {
            s_last_err = ERR_UNKNOWN_OPT;
        }
        return CMD_SET;
    }

    if (str_icmp_c(tok, "unset")) {
        s_last_cmd = CMD_UNSET;
        if (read_token(line, &pos, arg, 256u) == 0u) {
            s_last_err = ERR_INVALID_ARG;
            return CMD_UNSET;
        }
        if (str_icmp_c(arg, "bsasdel")) {
            s_bs_as_del = 0u;
        } else if (str_icmp_c(arg, "crlf")) {
            s_crlf = 0u;
        } else if (str_icmp_c(arg, "delasbs")) {
            s_del_as_bs = 0u;
        } else if (str_icmp_c(arg, "ntlm")) {
            s_will_auth = 0u;
        } else if (str_icmp_c(arg, "localecho")) {
            s_debug_flags &= ~FDW_LOCAL_ECHO;
            s_honor_local_echo = 0u;
        } else if (str_icmp_c(arg, "logging")) {
            s_logging = 0u;
        } else if (str_icmp_c(arg, "escape")) {
            s_escape_valid = 0u;
        } else {
            s_last_err = ERR_UNKNOWN_OPT;
        }
        return CMD_UNSET;
    }

    if (str_icmp_c(tok, "send") || str_icmp_prefix_c(tok, "sen", &pfx)) {
        s_last_cmd = CMD_SEND;
        if (read_token(line, &pos, arg, 256u) == 0u) {
            s_last_err = ERR_INVALID_ARG;
            return CMD_SEND;
        }
        if (!s_connected) {
            s_last_err = ERR_NOT_CONNECTED;
            out_append_cstr("Not connected\n");
            return CMD_SEND;
        }
        if (str_icmp_c(arg, "ao")) {
            resp_append_byte((uint8_t)IAC);
            resp_append_byte((uint8_t)AO);
        } else if (str_icmp_c(arg, "ayt")) {
            resp_append_byte((uint8_t)IAC);
            resp_append_byte((uint8_t)AYT);
        } else if (str_icmp_c(arg, "ip")) {
            resp_append_byte((uint8_t)IAC);
            resp_append_byte((uint8_t)IP);
        } else if (str_icmp_c(arg, "brk")) {
            resp_append_byte((uint8_t)IAC);
            resp_append_byte((uint8_t)BREAK);
        } else if (str_icmp_c(arg, "synch")) {
            resp_append_byte((uint8_t)IAC);
            resp_append_byte((uint8_t)DM);
        } else if (str_icmp_c(arg, "esc")) {
            resp_append_byte((uint8_t)s_escape_char);
        } else {
            resp_append_bytes(arg, str_len(arg));
        }
        return CMD_SEND;
    }

    s_last_cmd = CMD_UNKNOWN;
    s_last_err = ERR_UNKNOWN_CMD;
    out_append_cstr("Invalid Command\n");
    return CMD_UNKNOWN;
}

WASM_EXPORT uint32_t telnetc_get_flags(void) {
    uint32_t f = 0u;
    if (s_connected) f |= FLAG_CONNECTED;
    if (s_will_auth) f |= FLAG_WILL_AUTH;
    if (s_debug_flags & FDW_LOCAL_ECHO) f |= FLAG_LOCAL_ECHO;
    if (s_crlf) f |= FLAG_CRLF;
    if (s_logging) f |= FLAG_LOGGING;
    if (s_bs_as_del) f |= FLAG_BSASDEL;
    if (s_del_as_bs) f |= FLAG_DELASBS;
    if (s_escape_valid) f |= FLAG_ESCAPE_VALID;
    if (s_mode == MODE_STREAM) f |= FLAG_MODE_STREAM;
    if (s_sent_will_naws) f |= FLAG_SENT_WILL_NAWS;
    if (s_dont_naws_recvd) f |= FLAG_DONT_NAWS_RECVD;
    if (s_resp_will_echo) f |= FLAG_RESP_WILL_ECHO;
    if (s_resp_will_sga) f |= FLAG_RESP_WILL_SGA;
    if (s_resp_do_auth) f |= FLAG_RESP_DO_AUTH;
    if (s_resp_do_naws) f |= FLAG_RESP_DO_NAWS;
    if (s_not_telnet) f |= FLAG_NOT_TELNET;
    if (s_flush_out) f |= FLAG_FLUSH_OUT;
    if (s_quit_requested) f |= FLAG_QUIT_REQUESTED;
    return f;
}

WASM_EXPORT uint32_t telnetc_get_state(void) { return s_state; }
WASM_EXPORT uint32_t telnetc_get_port(void) { return s_port; }
WASM_EXPORT uint32_t telnetc_get_req_term_type(void) { return s_req_term_type; }
WASM_EXPORT uint32_t telnetc_get_cur_term_type(void) { return s_cur_term_type; }
WASM_EXPORT uint32_t telnetc_get_sent_term_type(void) { return s_sent_term_type; }
WASM_EXPORT uint32_t telnetc_get_escape_char(void) { return s_escape_char; }
WASM_EXPORT uint32_t telnetc_get_pending_len(void) { return s_pending_len; }
WASM_EXPORT uint32_t telnetc_get_last_cmd(void) { return s_last_cmd; }
WASM_EXPORT uint32_t telnetc_get_last_err(void) { return s_last_err; }

WASM_EXPORT uint32_t telnetc_get_stat(uint32_t id) {
    switch (id) {
    case 0u:  return s_stat_rx_bytes;
    case 1u:  return s_stat_resp_bytes;
    case 2u:  return s_stat_plain_bytes;
    case 3u:  return s_stat_iac;
    case 4u:  return s_stat_do;
    case 5u:  return s_stat_dont;
    case 6u:  return s_stat_will;
    case 7u:  return s_stat_wont;
    case 8u:  return s_stat_sb;
    case 9u:  return s_stat_naws;
    case 10u: return s_stat_term_type;
    case 11u: return s_stat_auth_reject;
    case 12u: return s_stat_cmds;
    default:  return 0u;
    }
}
