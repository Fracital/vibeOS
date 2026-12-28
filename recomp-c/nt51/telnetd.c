/*
 * telnetd.c - Windows XP SP1 Telnet Server Session and IAC Protocol Engine
 * Standalone freestanding C->WASM port of the real NT 5.1 Telnet Server
 * finite state machines, option negotiation, subnegotiation (NAWS,
 * TERMINAL-TYPE, NEW-ENVIRON, AUTH/NTLM), and session limits/statistics.
 *
 * Source references (NT 5.1 XPSP1, net/tcpip/services/telnet/server/):
 *   tlntsvr/telnet.h       - TC_* command codes, TO_* option codes,
 *                            TT_*, AU_*, NTLM_*, NEW_ENVIRON constants
 *   tlntsvr/telnetd.h      - DEFAULT_TELNET_PORT (23), NO_NTLM (4),
 *                            NTLM_ELSE_OR_LOGIN (6), NTLM_ONLY (2),
 *                            DEFAULT_MAX_CONNECTIONS (2 Whistler / 63 svr),
 *                            DEFAULT_MAX_FAILED_LOGINS (3),
 *                            DEFAULT_LICENSES_FOR_NTWKSTA (10),
 *                            DEFAULT_IDLE_SESSION_TIME_OUT (3600),
 *                            PRE_SESSION_STATE_TIMEOUT (100000),
 *                            WILL_OPTION/WONT_OPTION/DO_OPTION/DONT_OPTION
 *   tlntsess/fsm.h         - TS_* socket-input FSM states (0..5),
 *                            SS_* subnegotiation FSM states (0..11),
 *                            FS_INVALID (0xFF), TC_ANY (NUM_CHARS+1)
 *   tlntsess/fsm.cpp       - telnetTransTable[], subNegTransTable[]
 *   tlntsess/rfcproto.h    - CRFCProtocol state fields, waiting flags,
 *                            E_UNDEFINED/E_DEFINED_BUT_NONE,
 *                            E_UNKNOWN/E_USER/E_SFUTLNTVER/E_SFUTLNTMODE
 *   tlntsess/rfcproto.cpp  - InitialNegotiation, FSMInit, SubNaws,
 *                            SubTermType, SubNewEnv*, SubAuth, SubEnd,
 *                            Do/Will option handlers, MAX_ROWS/MAX_COLS (300)
 *   tlntsess/session.h     - DEFAULT_COLS (80), DEFAULT_ROWS (25),
 *                            MAX_HANDLES (4)
 *   tlntsess/scraper.h     - TERMVT52, TERMVT100, TERMVT80, TERMVTNT,
 *                            TERMANSI
 *   tlntsess/vtnt.h        - RELATIVE_COORDS (1), ABSOLUTE_COORDS (0)
 *
 * ABI rules:
 *   All exported parameters and return values use uint32_t (no signext i8).
 *   Large state arrays are static globals (64 KiB wasm stack).
 *   Static byte loops avoid compiler emission of memcpy/memset imports.
 *   No 64-bit arithmetic is used (avoids __multi3 imports).
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef unsigned long uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* Telnet command codes (tlntsvr/telnet.h)                            */
/* ------------------------------------------------------------------ */

#define TC_IAC    255u
#define TC_DONT   254u
#define TC_DO     253u
#define TC_WONT   252u
#define TC_WILL   251u
#define TC_SB     250u
#define TC_GA     249u
#define TC_EL     248u
#define TC_EC     247u
#define TC_AYT    246u
#define TC_AO     245u
#define TC_IP     244u
#define TC_BREAK  243u
#define TC_DM     242u
#define TC_NOP    241u
#define TC_SE     240u

/* ------------------------------------------------------------------ */
/* Telnet option codes (tlntsvr/telnet.h)                             */
/* ------------------------------------------------------------------ */

#define TO_TXBINARY     0u
#define TO_ECHO         1u
#define TO_SGA          3u
#define TO_TERMTYPE     24u
#define TO_NAWS         31u
#define TO_LFLOW        33u
#define TO_ENVIRON      36u
#define TO_AUTH         37u
#define TO_NEW_ENVIRON  39u

/* NEW_ENVIRON subnegotiation bytes (tlntsvr/telnet.h) */
#define ENV_VAR         0u
#define ENV_VALUE       1u
#define ENV_ESC         2u
#define ENV_USERVAR     3u
#define ENV_IS          0u
#define ENV_SEND        1u
#define ENV_INFO        2u

/* AUTH subnegotiation bytes (tlntsvr/telnet.h, tlntsvr/telnetd.h) */
#define AU_IS                 0u
#define AU_SEND               1u
#define AU_REPLY              2u
#define AUTH_TYPE_NULL        0u
#define AUTH_TYPE_NTLM        15u
#define AUTH_WHO_MASK         1u
#define AUTH_CLIENT_TO_SERVER 0u
#define AUTH_SERVER_TO_CLIENT 1u
#define AUTH_HOW_MASK         2u
#define AUTH_HOW_ONE_WAY      0u
#define AUTH_HOW_MUTUAL       2u

/* NTLM sub-suboption commands (tlntsvr/telnet.h) */
#define NTLM_AUTH             0u
#define NTLM_CHALLENGE        1u
#define NTLM_RESPONSE         2u
#define NTLM_ACCEPT           3u
#define NTLM_REJECT           4u

/* TERMINAL-TYPE subnegotiation bytes (tlntsvr/telnet.h) */
#define TT_IS                 0u
#define TT_SEND               1u

/* ------------------------------------------------------------------ */
/* FSM states (tlntsess/fsm.h, tlntsess/rfcproto.h)                   */
/* ------------------------------------------------------------------ */

#define TS_DATA        0u
#define TS_IAC         1u
#define TS_WOPT        2u
#define TS_DOPT        3u
#define TS_SUBNEG      4u
#define TS_SUBIAC      5u
#define NUM_TS_STATES  6u

#define SS_START          0u
#define SS_TERMTYPE       1u
#define SS_AUTH1          2u
#define SS_AUTH2          3u
#define SS_NAWS           4u
#define SS_END_FAIL       5u
#define SS_END_SUCC       6u
#define SS_NEW_ENVIRON1   7u
#define SS_NEW_ENVIRON2   8u
#define SS_NEW_ENVIRON3   9u
#define SS_NEW_ENVIRON4   10u
#define SS_NEW_ENVIRON5   11u
#define NUM_SS_STATES     12u

#define NUM_CHARS      256u
#define FS_INVALID     0xFFu
#define T_INVALID      0xFFu
#define TC_ANY         (NUM_CHARS + 1u)

/* ------------------------------------------------------------------ */
/* Server defaults and limits (tlntsvr/telnetd.h, session.h, scraper.h)*/
/* ------------------------------------------------------------------ */

#define DEFAULT_TELNET_PORT             23u
#define DEFAULT_MAX_CONNECTIONS_WHISTLER 2u
#define DEFAULT_MAX_CONNECTIONS_SVR     63u
#define DEFAULT_MAX_FAILED_LOGINS       3u
#define DEFAULT_LICENSES_FOR_NTWKSTA    10u
#define DEFAULT_IDLE_SESSION_TIME_OUT   3600u
#define PRE_SESSION_STATE_TIMEOUT       100000u

#define NO_NTLM                         4u
#define NTLM_ELSE_OR_LOGIN              6u
#define NTLM_ONLY                       2u
#define DEFAULT_SECURITY_MECHANISM      6u

#define DISABLED                        0u
#define ENABLED                         1u

#define DEFAULT_COLS                    80u
#define DEFAULT_ROWS                    25u
#define MAX_COLS                        300u
#define MAX_ROWS                        300u

#define CONSOLE_MODE                    1u
#define STREAM_MODE                     2u

#define TERMVT52                        0x0001u
#define TERMVT100                       0x0002u
#define TERMVT80                        0x0004u
#define TERMVTNT                        0x0008u
#define TERMANSI                        0x0010u

#define RELATIVE_COORDS                 1u
#define ABSOLUTE_COORDS                 0u

/* CIoHandler socket control states */
#define SOCKET_STATE_INIT               0u
#define SOCKET_STATE_NTLMAUTH           1u
#define SOCKET_STATE_BANNER_FOR_AUTH    2u
#define SOCKET_STATE_SESSION            3u
#define SOCKET_STATE_TERMINATE          4u

/* CRFCProtocol NEW_ENVIRON variable tracking (tlntsess/rfcproto.h) */
#define E_UNDEFINED                     0u
#define E_DEFINED_BUT_NONE              1u

#define E_UNKNOWN                       0u
#define E_USER                          1u
#define E_SFUTLNTVER                    2u
#define E_SFUTLNTMODE                   3u

/* Waiting flag bitmask for telemetry/inspection */
#define WAIT_DO_ECHO         (1u << 0)
#define WAIT_WILL_ECHO       (1u << 1)
#define WAIT_DO_AUTH         (1u << 2)
#define WAIT_DO_NAWS         (1u << 3)
#define WAIT_DO_SGA          (1u << 4)
#define WAIT_WILL_SGA        (1u << 5)
#define WAIT_DO_TXBINARY     (1u << 6)
#define WAIT_WILL_TXBINARY   (1u << 7)
#define WAIT_DO_TERMTYPE     (1u << 8)
#define WAIT_DO_NEWENVIRON   (1u << 9)

/* Action IDs matching CRFCProtocol member actions in fsm.cpp */
enum {
    ACT_NOOP = 0,
    ACT_PUTBACK,
    ACT_DATA_MARK,
    ACT_GO_AHEAD,
    ACT_ERASE_LINE,
    ACT_ERASE_CHAR,
    ACT_ARE_YOU_THERE,
    ACT_ABORT_OUTPUT,
    ACT_INTERRUPT_PROCESS,
    ACT_BREAK,
    ACT_RECORD_OPTION,
    ACT_SUB_OPTION,
    ACT_SUB_END,
    ACT_DO_ECHO,
    ACT_DO_NAWS,
    ACT_DO_SGA,
    ACT_DO_TXBINARY,
    ACT_DO_TERMTYPE,
    ACT_DO_AUTH,
    ACT_DO_NEW_ENVIRON,
    ACT_DO_NOT_SUP,
    ACT_WILL_TXBINARY,
    ACT_WILL_SGA,
    ACT_WILL_ECHO,
    ACT_WILL_NOT_SUP,
    ACT_ABORT,

    /* Subnegotiation actions */
    ACT_SUB_NAWS,
    ACT_SUB_NEW_ENV_LOGIN_PROMPT,
    ACT_SUB_NEW_ENV_GET_STRING,
    ACT_SUB_NEW_ENV_GET_VALUE,
    ACT_SUB_NEW_ENV_GET_VARIABLE,
    ACT_SUB_AUTH,
    ACT_SUB_TERMTYPE
};

typedef struct {
    uint8_t curr_state;
    uint16_t input_char;
    uint8_t next_state;
    uint8_t action;
} FsmTransition;

/* Exact mirror of telnetTransTable[] from tlntsess/fsm.cpp */
static const FsmTransition kTelnetTransTable[] = {
    { TS_DATA,   TC_IAC,         TS_IAC,     ACT_NOOP              },
    { TS_DATA,   TC_ANY,         TS_DATA,    ACT_PUTBACK           },
    { TS_IAC,    TC_IAC,         TS_DATA,    ACT_PUTBACK           },
    { TS_IAC,    TC_SB,          TS_SUBNEG,  ACT_NOOP              },

    /* Telnet Commands */
    { TS_IAC,    TC_NOP,         TS_DATA,    ACT_NOOP              },
    { TS_IAC,    TC_DM,          TS_DATA,    ACT_DATA_MARK         },
    { TS_IAC,    TC_GA,          TS_DATA,    ACT_GO_AHEAD          },
    { TS_IAC,    TC_EL,          TS_DATA,    ACT_ERASE_LINE        },
    { TS_IAC,    TC_EC,          TS_DATA,    ACT_ERASE_CHAR        },
    { TS_IAC,    TC_AYT,         TS_DATA,    ACT_ARE_YOU_THERE     },
    { TS_IAC,    TC_AO,          TS_DATA,    ACT_ABORT_OUTPUT      },
    { TS_IAC,    TC_IP,          TS_DATA,    ACT_INTERRUPT_PROCESS },
    { TS_IAC,    TC_BREAK,       TS_DATA,    ACT_BREAK             },

    /* Option Negotiation */
    { TS_IAC,    TC_WILL,        TS_WOPT,    ACT_RECORD_OPTION     },
    { TS_IAC,    TC_WONT,        TS_WOPT,    ACT_RECORD_OPTION     },
    { TS_IAC,    TC_DO,          TS_DOPT,    ACT_RECORD_OPTION     },
    { TS_IAC,    TC_DONT,        TS_DOPT,    ACT_RECORD_OPTION     },
    { TS_IAC,    TC_ANY,         TS_DATA,    ACT_NOOP              },

    /* Option Subnegotiation */
    { TS_SUBNEG, TC_IAC,         TS_SUBIAC,  ACT_NOOP              },
    { TS_SUBNEG, TC_ANY,         TS_SUBNEG,  ACT_SUB_OPTION        },
    { TS_SUBIAC, TC_SE,          TS_DATA,    ACT_SUB_END           },
    { TS_SUBIAC, TC_ANY,         TS_SUBNEG,  ACT_SUB_OPTION        },

    { TS_WOPT,   TO_ECHO,        TS_DATA,    ACT_DO_ECHO           },
    { TS_WOPT,   TO_NAWS,        TS_DATA,    ACT_DO_NAWS           },
    { TS_WOPT,   TO_SGA,         TS_DATA,    ACT_DO_SGA            },
    { TS_WOPT,   TO_TXBINARY,    TS_DATA,    ACT_DO_TXBINARY       },
    { TS_WOPT,   TO_TERMTYPE,    TS_DATA,    ACT_DO_TERMTYPE       },
    { TS_WOPT,   TO_AUTH,        TS_DATA,    ACT_DO_AUTH           },
    { TS_WOPT,   TO_NEW_ENVIRON, TS_DATA,    ACT_DO_NEW_ENVIRON    },
    { TS_WOPT,   TC_ANY,         TS_DATA,    ACT_DO_NOT_SUP        },

    { TS_DOPT,   TO_TXBINARY,    TS_DATA,    ACT_WILL_TXBINARY     },
    { TS_DOPT,   TO_SGA,         TS_DATA,    ACT_WILL_SGA          },
    { TS_DOPT,   TO_ECHO,        TS_DATA,    ACT_WILL_ECHO         },
    { TS_DOPT,   TC_ANY,         TS_DATA,    ACT_WILL_NOT_SUP      },

    { FS_INVALID, TC_ANY,        FS_INVALID, ACT_ABORT             }
};

/* Exact mirror of subNegTransTable[] from tlntsess/fsm.cpp */
static const FsmTransition kSubNegTransTable[] = {
    { SS_START,        TO_TERMTYPE,    SS_TERMTYPE,     ACT_NOOP                     },
    { SS_START,        TO_AUTH,        SS_AUTH1,        ACT_NOOP                     },
    { SS_START,        TO_NAWS,        SS_NAWS,         ACT_NOOP                     },
    { SS_START,        TO_NEW_ENVIRON, SS_NEW_ENVIRON1, ACT_NOOP                     },
    { SS_START,        TC_ANY,         SS_END_FAIL,     ACT_NOOP                     },

    { SS_NAWS,         TC_ANY,         SS_NAWS,         ACT_SUB_NAWS                 },

    { SS_TERMTYPE,     TT_IS,          SS_END_SUCC,     ACT_NOOP                     },
    { SS_TERMTYPE,     TC_ANY,         SS_END_FAIL,     ACT_NOOP                     },

    { SS_NEW_ENVIRON1, ENV_IS,         SS_NEW_ENVIRON2, ACT_SUB_NEW_ENV_LOGIN_PROMPT },
    { SS_NEW_ENVIRON1, ENV_INFO,       SS_NEW_ENVIRON2, ACT_NOOP                     },
    { SS_NEW_ENVIRON1, TC_ANY,         SS_END_FAIL,     ACT_NOOP                     },

    { SS_NEW_ENVIRON2, ENV_VAR,        SS_NEW_ENVIRON3, ACT_NOOP                     },
    { SS_NEW_ENVIRON2, ENV_USERVAR,    SS_NEW_ENVIRON3, ACT_NOOP                     },
    { SS_NEW_ENVIRON2, TC_ANY,         SS_END_FAIL,     ACT_NOOP                     },

    { SS_NEW_ENVIRON3, ENV_VAR,        SS_NEW_ENVIRON3, ACT_NOOP                     },
    { SS_NEW_ENVIRON3, ENV_USERVAR,    SS_NEW_ENVIRON3, ACT_NOOP                     },
    { SS_NEW_ENVIRON3, ENV_VALUE,      SS_NEW_ENVIRON3, ACT_NOOP                     },
    { SS_NEW_ENVIRON3, ENV_ESC,        SS_NEW_ENVIRON5, ACT_NOOP                     },
    { SS_NEW_ENVIRON3, TC_ANY,         SS_NEW_ENVIRON4, ACT_SUB_NEW_ENV_GET_STRING   },

    { SS_NEW_ENVIRON4, ENV_VAR,        SS_NEW_ENVIRON3, ACT_SUB_NEW_ENV_GET_VALUE    },
    { SS_NEW_ENVIRON4, ENV_USERVAR,    SS_NEW_ENVIRON3, ACT_SUB_NEW_ENV_GET_VALUE    },
    { SS_NEW_ENVIRON4, ENV_VALUE,      SS_NEW_ENVIRON3, ACT_SUB_NEW_ENV_GET_VARIABLE },
    { SS_NEW_ENVIRON4, ENV_ESC,        SS_NEW_ENVIRON5, ACT_NOOP                     },
    { SS_NEW_ENVIRON4, TC_ANY,         SS_NEW_ENVIRON4, ACT_SUB_NEW_ENV_GET_STRING   },

    { SS_NEW_ENVIRON5, TC_ANY,         SS_NEW_ENVIRON4, ACT_SUB_NEW_ENV_GET_STRING   },

    { SS_AUTH1,        AU_IS,          SS_AUTH2,        ACT_NOOP                     },
    { SS_AUTH1,        TC_ANY,         SS_END_FAIL,     ACT_NOOP                     },

    { SS_AUTH2,        TC_ANY,         SS_AUTH2,        ACT_SUB_AUTH                 },

    { SS_END_FAIL,     TC_ANY,         SS_END_FAIL,     ACT_NOOP                     },
    { SS_END_SUCC,     TC_ANY,         SS_END_SUCC,     ACT_SUB_TERMTYPE             },

    { FS_INVALID,      TC_ANY,         FS_INVALID,      ACT_ABORT                    }
};

/* ------------------------------------------------------------------ */
/* Static buffers and session state                                   */
/* ------------------------------------------------------------------ */

#define TLNT_MAX_SLOTS     8u
#define TLNT_STR_MAX       64u
#define TLNT_NTLM_MAX      2048u
#define TLNT_IO_BUF_CAP    4096u

typedef struct {
    uint8_t active;
    uint8_t locked_out;
    uint8_t telnet_state;
    uint8_t subneg_state;

    uint8_t option_cmd;
    uint8_t socket_state;
    uint8_t wait_for_env_over;
    uint8_t shutdown_after_io;

    uint8_t f_sub_termtype;
    uint8_t f_sub_naws;
    uint8_t f_sub_naws_first;
    uint8_t f_sub_auth;

    uint8_t f_sub_new_env;
    uint8_t is_username_provided;
    uint8_t is_stream_mode;
    uint8_t is_version2;

    uint8_t negotiated_termtype;
    uint8_t pad0;
    uint16_t cols;
    uint16_t rows;
    uint16_t failed_logins;

    uint32_t waiting_flags;
    uint32_t exclude_term;
    uint32_t term_flag;
    uint32_t which_var;
    uint32_t what_val;
    uint32_t sub_naws_byte_num;
    uint32_t ntlm_len;

    uint8_t local_options[256];
    uint8_t remote_options[256];

    uint8_t term_type[TLNT_STR_MAX];
    uint8_t prev_term_type[TLNT_STR_MAX];
    uint8_t curr_env_var[TLNT_STR_MAX];
    uint8_t username[TLNT_STR_MAX];
    uint8_t ntlm_buf[TLNT_NTLM_MAX];
} TelnetSession;

typedef struct {
    uint32_t sessions_opened;
    uint32_t sessions_closed;
    uint32_t sessions_rejected;
    uint32_t bytes_in;
    uint32_t bytes_data;
    uint32_t bytes_resp;
    uint32_t iac_count;
    uint32_t ayt_count;
    uint32_t ip_count;
    uint32_t break_count;
    uint32_t naws_updates;
    uint32_t termtype_negotiations;
    uint32_t auth_chunks;
    uint32_t failed_logins;
    uint32_t lockouts;
    uint32_t option_replies;
    uint32_t invalid_transitions;
} TelnetStats;

static uint8_t g_telnet_fsm[NUM_TS_STATES][NUM_CHARS];
static uint8_t g_subneg_fsm[NUM_SS_STATES][NUM_CHARS];
static uint8_t g_fsm_ready = 0u;

static uint32_t g_ntlm_setting = DEFAULT_SECURITY_MECHANISM;
static uint32_t g_max_conns = DEFAULT_MAX_CONNECTIONS_SVR;
static uint32_t g_max_failed_logins = DEFAULT_MAX_FAILED_LOGINS;

static uint32_t g_last_data_len = 0u;
static uint32_t g_last_resp_len = 0u;

static TelnetSession g_sessions[TLNT_MAX_SLOTS];
static TelnetStats g_stats;

static uint8_t g_in_buf[TLNT_IO_BUF_CAP];
static uint8_t g_out_buf[TLNT_IO_BUF_CAP];
static uint8_t g_data_buf[TLNT_IO_BUF_CAP];

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (no libc / no memcpy / no memset)        */
/* ------------------------------------------------------------------ */

static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static uint32_t cstr_len(const uint8_t *s) {
    uint32_t n = 0u;
    while (n < TLNT_STR_MAX - 1u && s[n] != 0u) {
        ++n;
    }
    return n;
}

static void cstr_copy(uint8_t *dst, const uint8_t *src, uint32_t cap) {
    uint32_t i = 0u;
    if (cap == 0u) {
        return;
    }
    while (i + 1u < cap && src[i] != 0u) {
        dst[i] = src[i];
        ++i;
    }
    dst[i] = 0u;
}

static void cstr_copy_lit(uint8_t *dst, const char *lit, uint32_t cap) {
    uint32_t i = 0u;
    if (cap == 0u) {
        return;
    }
    while (i + 1u < cap && lit[i] != '\0') {
        dst[i] = (uint8_t)lit[i];
        ++i;
    }
    dst[i] = 0u;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t cstr_eq_ci(const uint8_t *a, const char *b) {
    uint32_t i = 0u;
    while (i < TLNT_STR_MAX) {
        uint8_t ca = ascii_lower(a[i]);
        uint8_t cb = ascii_lower((uint8_t)b[i]);
        if (ca != cb) {
            return 0u;
        }
        if (ca == 0u) {
            return 1u;
        }
        ++i;
    }
    return 1u;
}

static uint32_t cstr_eq_ci_bb(const uint8_t *a, const uint8_t *b) {
    uint32_t i = 0u;
    while (i < TLNT_STR_MAX) {
        uint8_t ca = ascii_lower(a[i]);
        uint8_t cb = ascii_lower(b[i]);
        if (ca != cb) {
            return 0u;
        }
        if (ca == 0u) {
            return 1u;
        }
        ++i;
    }
    return 1u;
}

static void cstr_append_char(uint8_t *dst, uint8_t ch, uint32_t cap) {
    uint32_t n = cstr_len(dst);
    if (n + 1u < cap) {
        dst[n] = ch;
        dst[n + 1u] = 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Output emit helpers (matching macros in tlntsvr/telnetd.h)         */
/* ------------------------------------------------------------------ */

static void emit_byte(uint8_t *out, uint32_t cap, uint32_t *pos, uint8_t b) {
    if (out != (uint8_t *)0 && *pos < cap) {
        out[*pos] = b;
        (*pos)++;
    }
}

static void emit_option(uint8_t *out, uint32_t cap, uint32_t *pos, uint8_t cmd, uint8_t opt) {
    if (out != (uint8_t *)0 && *pos + 3u <= cap) {
        out[*pos] = TC_IAC;
        out[*pos + 1u] = cmd;
        out[*pos + 2u] = opt;
        *pos += 3u;
        g_stats.option_replies++;
    }
}

static void emit_str(uint8_t *out, uint32_t cap, uint32_t *pos, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        emit_byte(out, cap, pos, (uint8_t)s[i]);
        ++i;
    }
}

/* DO_TERMTYPE_SUB_NE in tlntsvr/telnetd.h */
static void emit_termtype_send(uint8_t *out, uint32_t cap, uint32_t *pos) {
    if (out != (uint8_t *)0 && *pos + 6u <= cap) {
        out[*pos + 0u] = TC_IAC;
        out[*pos + 1u] = TC_SB;
        out[*pos + 2u] = TO_TERMTYPE;
        out[*pos + 3u] = TT_SEND;
        out[*pos + 4u] = TC_IAC;
        out[*pos + 5u] = TC_SE;
        *pos += 6u;
    }
}

/* DO_AUTH_SUB_NE_NTLM in tlntsvr/telnetd.h */
static void emit_auth_send_ntlm(uint8_t *out, uint32_t cap, uint32_t *pos) {
    if (out != (uint8_t *)0 && *pos + 8u <= cap) {
        out[*pos + 0u] = TC_IAC;
        out[*pos + 1u] = TC_SB;
        out[*pos + 2u] = TO_AUTH;
        out[*pos + 3u] = AU_SEND;
        out[*pos + 4u] = AUTH_TYPE_NTLM;
        out[*pos + 5u] = AUTH_CLIENT_TO_SERVER | AUTH_HOW_ONE_WAY;
        out[*pos + 6u] = TC_IAC;
        out[*pos + 7u] = TC_SE;
        *pos += 8u;
    }
}

/* DO_NEW_ENVIRON_SUB_NE and DO_NEW_ENVIRON_SUB_NE_MY_VARS in telnetd.h */
static void emit_new_environ_send(uint8_t *out, uint32_t cap, uint32_t *pos) {
    emit_byte(out, cap, pos, TC_IAC);
    emit_byte(out, cap, pos, TC_SB);
    emit_byte(out, cap, pos, TO_NEW_ENVIRON);
    emit_byte(out, cap, pos, ENV_SEND);
    emit_byte(out, cap, pos, TC_IAC);
    emit_byte(out, cap, pos, TC_SE);

    emit_byte(out, cap, pos, TC_IAC);
    emit_byte(out, cap, pos, TC_SB);
    emit_byte(out, cap, pos, TO_NEW_ENVIRON);
    emit_byte(out, cap, pos, ENV_SEND);
    emit_byte(out, cap, pos, ENV_USERVAR);
    emit_str(out, cap, pos, "SFUTLNTVER");
    emit_byte(out, cap, pos, ENV_USERVAR);
    emit_str(out, cap, pos, "SFUTLNTMODE");
    emit_byte(out, cap, pos, TC_IAC);
    emit_byte(out, cap, pos, TC_SE);
}

/* ------------------------------------------------------------------ */
/* FSM table builder (mirrors CRFCProtocol::FSMInit in rfcproto.cpp)  */
/* ------------------------------------------------------------------ */

static void fsm_init(uint8_t fsm[][NUM_CHARS], const FsmTransition *table, uint32_t num_states) {
    uint32_t s;
    uint32_t c;
    uint32_t idx;
    uint32_t abort_idx = 0u;

    for (c = 0u; c < NUM_CHARS; ++c) {
        for (s = 0u; s < num_states; ++s) {
            fsm[s][c] = T_INVALID;
        }
    }

    for (idx = 0u; table[idx].curr_state != FS_INVALID; ++idx) {
        s = table[idx].curr_state;
        if (table[idx].input_char == TC_ANY) {
            for (c = 0u; c < NUM_CHARS; ++c) {
                if (fsm[s][c] == T_INVALID) {
                    fsm[s][c] = (uint8_t)idx;
                }
            }
        } else {
            fsm[s][table[idx].input_char] = (uint8_t)idx;
        }
    }
    abort_idx = idx;

    for (c = 0u; c < NUM_CHARS; ++c) {
        for (s = 0u; s < num_states; ++s) {
            if (fsm[s][c] == T_INVALID) {
                fsm[s][c] = (uint8_t)abort_idx;
            }
        }
    }
}

static void ensure_fsms(void) {
    if (g_fsm_ready == 0u) {
        fsm_init(g_telnet_fsm, kTelnetTransTable, NUM_TS_STATES);
        fsm_init(g_subneg_fsm, kSubNegTransTable, NUM_SS_STATES);
        g_fsm_ready = 1u;
    }
}

/* ------------------------------------------------------------------ */
/* Session helpers                                                    */
/* ------------------------------------------------------------------ */

static void reset_session(TelnetSession *s) {
    byte_zero((uint8_t *)s, (uint32_t)sizeof(TelnetSession));
    s->telnet_state = (uint8_t)TS_DATA;
    s->subneg_state = (uint8_t)SS_START;
    s->f_sub_naws_first = 1u;
    s->cols = (uint16_t)DEFAULT_COLS;
    s->rows = (uint16_t)DEFAULT_ROWS;
    s->socket_state = (uint8_t)SOCKET_STATE_INIT;
    s->which_var = E_UNKNOWN;
    s->what_val = E_UNDEFINED;
}

static TelnetSession *get_session(uint32_t sid) {
    if (sid >= TLNT_MAX_SLOTS) {
        return (TelnetSession *)0;
    }
    if (g_sessions[sid].active == 0u) {
        return (TelnetSession *)0;
    }
    return &g_sessions[sid];
}

static uint32_t classify_term(const uint8_t *name) {
    if (cstr_eq_ci(name, "vt52") != 0u) {
        return TERMVT52;
    }
    if (cstr_eq_ci(name, "vt100") != 0u) {
        return TERMVT100;
    }
    if (cstr_eq_ci(name, "vt80") != 0u) {
        return TERMVT80;
    }
    if (cstr_eq_ci(name, "vtnt") != 0u) {
        return TERMVTNT;
    }
    if (cstr_eq_ci(name, "ansi") != 0u) {
        return TERMANSI;
    }
    return 0u;
}

static void find_env_var(TelnetSession *s) {
    s->which_var = E_UNKNOWN;
    if (cstr_eq_ci(s->curr_env_var, "USER") != 0u) {
        s->which_var = E_USER;
    } else if (cstr_eq_ci(s->curr_env_var, "SFUTLNTVER") != 0u) {
        s->which_var = E_SFUTLNTVER;
    } else if (cstr_eq_ci(s->curr_env_var, "SFUTLNTMODE") != 0u) {
        s->which_var = E_SFUTLNTMODE;
    }
}

static void sub_new_env_get_value(TelnetSession *s) {
    if (s->what_val == E_UNDEFINED) {
        find_env_var(s);
        s->curr_env_var[0] = 0u;
    }

    switch (s->which_var) {
        case E_USER:
            s->is_username_provided = 1u;
            cstr_copy(s->username, s->curr_env_var, TLNT_STR_MAX);
            break;
        case E_SFUTLNTVER:
            if (cstr_eq_ci(s->curr_env_var, "2") != 0u) {
                s->is_version2 = 1u;
            }
            break;
        case E_SFUTLNTMODE:
            if (cstr_eq_ci(s->curr_env_var, "stream") != 0u) {
                s->is_stream_mode = 1u;
            }
            break;
        default:
            break;
    }

    s->which_var = E_UNKNOWN;
    s->what_val = E_UNDEFINED;
    s->curr_env_var[0] = 0u;
}

static void disallow_vtnt(TelnetSession *s, uint8_t *out, uint32_t out_cap, uint32_t *out_pos) {
    if ((s->exclude_term & TERMVTNT) == 0u) {
        s->exclude_term |= TERMVTNT;
        if (cstr_eq_ci(s->term_type, "vtnt") != 0u) {
            if (s->remote_options[TO_TERMTYPE] == ENABLED) {
                emit_termtype_send(out, out_cap, out_pos);
            }
        }
    }
}

static void handle_do_option(TelnetSession *s, uint8_t opt, uint32_t wait_flag,
                             uint8_t *out, uint32_t out_cap, uint32_t *out_pos) {
    if (s->option_cmd == TC_WILL) {
        if (s->remote_options[opt] == ENABLED) {
            return;
        }
        if ((s->waiting_flags & wait_flag) != 0u) {
            s->remote_options[opt] = ENABLED;
            s->waiting_flags &= ~wait_flag;
        } else {
            s->remote_options[opt] = ENABLED;
            emit_option(out, out_cap, out_pos, TC_DO, opt);
            s->waiting_flags |= wait_flag;
        }
    } else if (s->option_cmd == TC_WONT) {
        if ((s->waiting_flags & wait_flag) != 0u) {
            s->waiting_flags &= ~wait_flag;
        } else if (s->remote_options[opt] == ENABLED) {
            s->remote_options[opt] = DISABLED;
        }
    }
}

static void handle_will_option(TelnetSession *s, uint8_t opt, uint32_t wait_flag,
                               uint8_t *out, uint32_t out_cap, uint32_t *out_pos) {
    if (s->option_cmd == TC_DO) {
        if (s->local_options[opt] == ENABLED) {
            return;
        }
        if ((s->waiting_flags & wait_flag) != 0u) {
            s->waiting_flags &= ~wait_flag;
            s->local_options[opt] = ENABLED;
        } else {
            emit_option(out, out_cap, out_pos, TC_WILL, opt);
            s->local_options[opt] = ENABLED;
        }
    } else if (s->option_cmd == TC_DONT) {
        if ((s->waiting_flags & wait_flag) != 0u) {
            s->waiting_flags &= ~wait_flag;
        } else if (s->local_options[opt] == ENABLED) {
            s->local_options[opt] = DISABLED;
        }
    }
}

static void handle_sub_byte(TelnetSession *s, uint8_t b) {
    uint8_t tidx = g_subneg_fsm[s->subneg_state][b];
    const FsmTransition *t = &kSubNegTransTable[tidx];

    switch (t->action) {
        case ACT_SUB_NAWS:
            /* NT 5.1 SubNaws ignores bytes 1 and 3, uses byte 2 (cols) and byte 4 (rows). */
            s->sub_naws_byte_num++;
            if (s->sub_naws_byte_num == 2u) {
                uint32_t val = (uint32_t)b;
                if (val > 0u && val <= MAX_COLS) {
                    s->cols = (uint16_t)val;
                }
            }
            if (s->sub_naws_byte_num == 4u) {
                uint32_t val = (uint32_t)b;
                if (val > 0u && val <= MAX_ROWS) {
                    s->rows = (uint16_t)val;
                }
            }
            s->f_sub_naws = 1u;
            break;

        case ACT_SUB_TERMTYPE:
            cstr_append_char(s->term_type, b, TLNT_STR_MAX);
            s->f_sub_termtype = 1u;
            break;

        case ACT_SUB_NEW_ENV_LOGIN_PROMPT:
            s->wait_for_env_over = 1u;
            break;

        case ACT_SUB_NEW_ENV_GET_VARIABLE:
            s->what_val = E_DEFINED_BUT_NONE;
            s->which_var = E_UNKNOWN;
            if (s->curr_env_var[0] != 0u) {
                find_env_var(s);
            }
            s->curr_env_var[0] = 0u;
            break;

        case ACT_SUB_NEW_ENV_GET_VALUE:
            sub_new_env_get_value(s);
            break;

        case ACT_SUB_NEW_ENV_GET_STRING:
            cstr_append_char(s->curr_env_var, b, TLNT_STR_MAX);
            s->f_sub_new_env = 1u;
            break;

        case ACT_SUB_AUTH:
            if (s->ntlm_len < (TLNT_NTLM_MAX - 1u)) {
                s->ntlm_buf[s->ntlm_len++] = b;
            }
            s->f_sub_auth = 1u;
            break;

        case ACT_ABORT:
            g_stats.invalid_transitions++;
            break;

        default:
            break;
    }

    s->subneg_state = t->next_state;
}

static void handle_sub_end(TelnetSession *s, uint8_t *out, uint32_t out_cap, uint32_t *out_pos) {
    if (s->f_sub_termtype != 0u) {
        uint32_t tf = classify_term(s->term_type);
        if (tf == TERMVT52 || tf == TERMVT100 || tf == TERMANSI ||
            ((s->exclude_term & TERMVTNT) == 0u && tf == TERMVTNT)) {
            s->term_flag = tf;
            s->negotiated_termtype = 1u;
            g_stats.termtype_negotiations++;
        } else if (cstr_eq_ci_bb(s->prev_term_type, s->term_type) == 0u) {
            emit_termtype_send(out, out_cap, out_pos);
            cstr_copy(s->prev_term_type, s->term_type, TLNT_STR_MAX);
            s->term_type[0] = 0u;
        } else {
            /* Client repeated same unsupported terminal type: default to vt100 stream mode. */
            cstr_copy_lit(s->term_type, "vt100", TLNT_STR_MAX);
            s->term_flag = TERMVT100;
            s->is_stream_mode = 1u;
            s->negotiated_termtype = 1u;
            g_stats.termtype_negotiations++;
        }
        s->f_sub_termtype = 0u;
    }

    if (s->f_sub_auth != 0u) {
        g_stats.auth_chunks++;
        s->f_sub_auth = 0u;
    }

    if (s->f_sub_naws != 0u) {
        s->f_sub_naws = 0u;
        s->f_sub_naws_first = 0u;
        s->sub_naws_byte_num = 0u;
        g_stats.naws_updates++;
    }

    if (s->f_sub_new_env != 0u) {
        sub_new_env_get_value(s);
        s->f_sub_new_env = 0u;
    }

    s->subneg_state = (uint8_t)SS_START;
}

static uint32_t process_one_byte(TelnetSession *s, uint8_t b,
                                 uint8_t *data, uint32_t data_cap, uint32_t *data_pos,
                                 uint8_t *out, uint32_t out_cap, uint32_t *out_pos) {
    uint8_t tidx = g_telnet_fsm[s->telnet_state][b];
    const FsmTransition *t = &kTelnetTransTable[tidx];

    if (s->telnet_state == TS_DATA && b == TC_IAC) {
        g_stats.iac_count++;
    }

    switch (t->action) {
        case ACT_PUTBACK:
            emit_byte(data, data_cap, data_pos, b);
            break;

        case ACT_ARE_YOU_THERE:
            g_stats.ayt_count++;
            emit_str(out, out_cap, out_pos, "\r\n[Yes]\r\n");
            break;

        case ACT_INTERRUPT_PROCESS:
            g_stats.ip_count++;
            break;

        case ACT_BREAK:
            g_stats.break_count++;
            break;

        case ACT_RECORD_OPTION:
            s->option_cmd = b;
            break;

        case ACT_SUB_OPTION:
            handle_sub_byte(s, b);
            break;

        case ACT_SUB_END:
            handle_sub_end(s, out, out_cap, out_pos);
            break;

        case ACT_DO_ECHO:
            handle_do_option(s, TO_ECHO, WAIT_DO_ECHO, out, out_cap, out_pos);
            break;

        case ACT_DO_NAWS:
            handle_do_option(s, TO_NAWS, WAIT_DO_NAWS, out, out_cap, out_pos);
            break;

        case ACT_DO_SGA:
            handle_do_option(s, TO_SGA, WAIT_DO_SGA, out, out_cap, out_pos);
            break;

        case ACT_DO_TXBINARY:
            handle_do_option(s, TO_TXBINARY, WAIT_DO_TXBINARY, out, out_cap, out_pos);
            if (s->option_cmd == TC_WONT) {
                disallow_vtnt(s, out, out_cap, out_pos);
            }
            break;

        case ACT_DO_NEW_ENVIRON:
            if (s->option_cmd == TC_WILL) {
                if (s->remote_options[TO_NEW_ENVIRON] == ENABLED) {
                    break;
                }
                if ((s->waiting_flags & WAIT_DO_NEWENVIRON) != 0u) {
                    s->remote_options[TO_NEW_ENVIRON] = ENABLED;
                    s->waiting_flags &= ~WAIT_DO_NEWENVIRON;
                    emit_new_environ_send(out, out_cap, out_pos);
                } else {
                    emit_option(out, out_cap, out_pos, TC_DO, TO_NEW_ENVIRON);
                    s->waiting_flags |= WAIT_DO_NEWENVIRON;
                    s->remote_options[TO_NEW_ENVIRON] = ENABLED;
                }
            } else if (s->option_cmd == TC_WONT) {
                s->wait_for_env_over = 1u;
                if ((s->waiting_flags & WAIT_DO_NEWENVIRON) != 0u) {
                    s->waiting_flags &= ~WAIT_DO_NEWENVIRON;
                } else if (s->remote_options[TO_NEW_ENVIRON] == ENABLED) {
                    s->remote_options[TO_NEW_ENVIRON] = DISABLED;
                }
            }
            break;

        case ACT_DO_TERMTYPE:
            if (s->option_cmd == TC_WILL) {
                if (s->remote_options[TO_TERMTYPE] == ENABLED) {
                    break;
                }
                if ((s->waiting_flags & WAIT_DO_TERMTYPE) != 0u) {
                    s->remote_options[TO_TERMTYPE] = ENABLED;
                    s->waiting_flags &= ~WAIT_DO_TERMTYPE;
                    emit_termtype_send(out, out_cap, out_pos);
                } else {
                    emit_option(out, out_cap, out_pos, TC_DO, TO_TERMTYPE);
                    s->remote_options[TO_TERMTYPE] = ENABLED;
                    s->waiting_flags &= ~WAIT_DO_TERMTYPE;
                }
            } else if (s->option_cmd == TC_WONT) {
                if ((s->waiting_flags & WAIT_DO_TERMTYPE) != 0u) {
                    s->waiting_flags &= ~WAIT_DO_TERMTYPE;
                    cstr_copy_lit(s->term_type, "vt100", TLNT_STR_MAX);
                    s->term_flag = TERMVT100;
                    s->is_stream_mode = 1u;
                    s->negotiated_termtype = 1u;
                } else if (s->remote_options[TO_TERMTYPE] == ENABLED) {
                    s->remote_options[TO_TERMTYPE] = DISABLED;
                }
            }
            break;

        case ACT_DO_AUTH:
            if (s->option_cmd == TC_WILL) {
                if (s->remote_options[TO_AUTH] == ENABLED) {
                    break;
                }
                if ((s->waiting_flags & WAIT_DO_AUTH) != 0u) {
                    s->remote_options[TO_AUTH] = ENABLED;
                    if (s->socket_state == SOCKET_STATE_INIT) {
                        s->socket_state = (uint8_t)SOCKET_STATE_NTLMAUTH;
                    }
                    emit_auth_send_ntlm(out, out_cap, out_pos);
                    s->waiting_flags &= ~WAIT_DO_AUTH;
                }
            } else if (s->option_cmd == TC_WONT) {
                if ((s->waiting_flags & WAIT_DO_AUTH) != 0u) {
                    s->waiting_flags &= ~WAIT_DO_AUTH;
                    if (g_ntlm_setting == NTLM_ONLY) {
                        emit_str(out, out_cap, out_pos,
                                 "\r\nTelnet Server is configured to use NTLM authentication only.\r\n"
                                 "Contact your administrator to enable username/password authentication.\r\n"
                                 "\r\nTelnet Server has closed the connection\r\n");
                        s->socket_state = (uint8_t)SOCKET_STATE_TERMINATE;
                        s->shutdown_after_io = 1u;
                    } else if (s->socket_state == SOCKET_STATE_INIT) {
                        s->socket_state = (uint8_t)SOCKET_STATE_BANNER_FOR_AUTH;
                    }
                } else if (s->remote_options[TO_AUTH] == ENABLED) {
                    s->remote_options[TO_AUTH] = DISABLED;
                }
            }
            break;

        case ACT_DO_NOT_SUP:
            if (s->option_cmd == TC_WILL) {
                if (s->remote_options[b] != ENABLED) {
                    emit_option(out, out_cap, out_pos, TC_DONT, b);
                }
            } else if (s->option_cmd == TC_WONT) {
                if (s->remote_options[b] == ENABLED) {
                    s->remote_options[b] = DISABLED;
                }
            }
            break;

        case ACT_WILL_TXBINARY:
            handle_will_option(s, TO_TXBINARY, WAIT_WILL_TXBINARY, out, out_cap, out_pos);
            if (s->option_cmd == TC_DONT) {
                disallow_vtnt(s, out, out_cap, out_pos);
            }
            break;

        case ACT_WILL_SGA:
            handle_will_option(s, TO_SGA, WAIT_WILL_SGA, out, out_cap, out_pos);
            break;

        case ACT_WILL_ECHO:
            handle_will_option(s, TO_ECHO, WAIT_WILL_ECHO, out, out_cap, out_pos);
            break;

        case ACT_WILL_NOT_SUP:
            if (s->option_cmd == TC_DO) {
                if (s->local_options[b] != ENABLED) {
                    emit_option(out, out_cap, out_pos, TC_WONT, b);
                }
            } else if (s->option_cmd == TC_DONT) {
                if (s->local_options[b] == ENABLED) {
                    s->local_options[b] = DISABLED;
                }
            }
            break;

        case ACT_ABORT:
            g_stats.invalid_transitions++;
            break;

        default:
            break;
    }

    s->telnet_state = t->next_state;
    return (uint32_t)t->action;
}

/* ------------------------------------------------------------------ */
/* Exported WASM API                                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t telnetd_get_in_buf(void) {
    return (uint32_t)(uintptr_t)g_in_buf;
}

WASM_EXPORT uint32_t telnetd_get_out_buf(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t telnetd_get_data_buf(void) {
    return (uint32_t)(uintptr_t)g_data_buf;
}

WASM_EXPORT uint32_t telnetd_get_buf_cap(void) {
    return TLNT_IO_BUF_CAP;
}

WASM_EXPORT uint32_t telnetd_reset(void) {
    uint32_t i;
    ensure_fsms();
    for (i = 0u; i < TLNT_MAX_SLOTS; ++i) {
        reset_session(&g_sessions[i]);
    }
    byte_zero((uint8_t *)&g_stats, (uint32_t)sizeof(TelnetStats));
    g_last_data_len = 0u;
    g_last_resp_len = 0u;
    return 0u;
}

WASM_EXPORT uint32_t telnetd_init(uint32_t ntlm_setting, uint32_t max_conns, uint32_t max_failed_logins) {
    if (ntlm_setting == NO_NTLM || ntlm_setting == NTLM_ELSE_OR_LOGIN || ntlm_setting == NTLM_ONLY) {
        g_ntlm_setting = ntlm_setting;
    } else {
        g_ntlm_setting = DEFAULT_SECURITY_MECHANISM;
    }
    if (max_conns == 0u) {
        g_max_conns = DEFAULT_MAX_CONNECTIONS_SVR;
    } else {
        g_max_conns = max_conns;
    }
    if (max_failed_logins == 0u) {
        g_max_failed_logins = DEFAULT_MAX_FAILED_LOGINS;
    } else {
        g_max_failed_logins = max_failed_logins;
    }
    telnetd_reset();
    return 1u;
}

WASM_EXPORT uint32_t telnetd_session_active_count(void) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0u; i < TLNT_MAX_SLOTS; ++i) {
        if (g_sessions[i].active != 0u) {
            ++n;
        }
    }
    return n;
}

WASM_EXPORT uint32_t telnetd_session_open(void) {
    uint32_t i;
    uint32_t active = telnetd_session_active_count();
    ensure_fsms();
    if (active >= g_max_conns) {
        g_stats.sessions_rejected++;
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i < TLNT_MAX_SLOTS; ++i) {
        if (g_sessions[i].active == 0u) {
            reset_session(&g_sessions[i]);
            g_sessions[i].active = 1u;
            g_stats.sessions_opened++;
            return i;
        }
    }
    g_stats.sessions_rejected++;
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t telnetd_session_close(uint32_t sid) {
    TelnetSession *s = get_session(sid);
    if (s == (TelnetSession *)0) {
        return 0u;
    }
    reset_session(s);
    g_stats.sessions_closed++;
    return 1u;
}

WASM_EXPORT uint32_t telnetd_session_record_failed_login(uint32_t sid) {
    TelnetSession *s = get_session(sid);
    if (s == (TelnetSession *)0) {
        return 0u;
    }
    s->failed_logins++;
    g_stats.failed_logins++;
    if ((uint32_t)s->failed_logins >= g_max_failed_logins) {
        s->locked_out = 1u;
        s->socket_state = (uint8_t)SOCKET_STATE_TERMINATE;
        s->shutdown_after_io = 1u;
        g_stats.lockouts++;
        return 1u;
    }
    return 0u;
}

/* Mirrors CRFCProtocol::InitialNegotiation in tlntsess/rfcproto.cpp */
WASM_EXPORT uint32_t telnetd_build_initial_neg(uint32_t sid, uint32_t out_ptr, uint32_t out_cap) {
    TelnetSession *s = get_session(sid);
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pos = 0u;
    if (s == (TelnetSession *)0) {
        return 0u;
    }
    s->socket_state = (uint8_t)SOCKET_STATE_INIT;

    if (g_ntlm_setting != NO_NTLM) {
        s->waiting_flags |= WAIT_DO_AUTH;
        emit_option(out, out_cap, &pos, TC_DO, TO_AUTH);
    }

    s->waiting_flags |= WAIT_WILL_ECHO;
    emit_option(out, out_cap, &pos, TC_WILL, TO_ECHO);

    s->waiting_flags |= WAIT_WILL_SGA;
    emit_option(out, out_cap, &pos, TC_WILL, TO_SGA);

    s->waiting_flags |= WAIT_DO_NEWENVIRON;
    emit_option(out, out_cap, &pos, TC_DO, TO_NEW_ENVIRON);

    s->waiting_flags |= WAIT_DO_NAWS;
    emit_option(out, out_cap, &pos, TC_DO, TO_NAWS);

    s->waiting_flags |= WAIT_DO_TXBINARY;
    emit_option(out, out_cap, &pos, TC_DO, TO_TXBINARY);

    s->waiting_flags |= WAIT_WILL_TXBINARY;
    emit_option(out, out_cap, &pos, TC_WILL, TO_TXBINARY);

    if (g_ntlm_setting == NO_NTLM) {
        s->socket_state = (uint8_t)SOCKET_STATE_BANNER_FOR_AUTH;
    }

    g_stats.bytes_resp += pos;
    return pos;
}

WASM_EXPORT uint32_t telnetd_process_bytes(uint32_t sid,
                                           uint32_t in_ptr, uint32_t in_len,
                                           uint32_t data_ptr, uint32_t data_cap,
                                           uint32_t out_ptr, uint32_t out_cap) {
    TelnetSession *s = get_session(sid);
    const uint8_t *in_buf = (const uint8_t *)(uintptr_t)in_ptr;
    uint8_t *data_buf = (uint8_t *)(uintptr_t)data_ptr;
    uint8_t *out_buf = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t data_pos = 0u;
    uint32_t out_pos = 0u;
    uint32_t i;

    if (s == (TelnetSession *)0) {
        g_last_data_len = 0u;
        g_last_resp_len = 0u;
        return 0u;
    }

    ensure_fsms();
    for (i = 0u; i < in_len; ++i) {
        process_one_byte(s, in_buf[i], data_buf, data_cap, &data_pos, out_buf, out_cap, &out_pos);
    }

    g_stats.bytes_in += in_len;
    g_stats.bytes_data += data_pos;
    g_stats.bytes_resp += out_pos;
    g_last_data_len = data_pos;
    g_last_resp_len = out_pos;

    return (data_pos & 0xFFFFu) | ((out_pos & 0xFFFFu) << 16);
}

WASM_EXPORT uint32_t telnetd_get_last_data_len(void) {
    return g_last_data_len;
}

WASM_EXPORT uint32_t telnetd_get_last_resp_len(void) {
    return g_last_resp_len;
}

WASM_EXPORT uint32_t telnetd_fsm_step(uint32_t curr_ts_state, uint32_t input_byte) {
    uint8_t tidx;
    ensure_fsms();
    if (curr_ts_state >= NUM_TS_STATES) {
        return FS_INVALID;
    }
    tidx = g_telnet_fsm[curr_ts_state][input_byte & 0xFFu];
    return (uint32_t)kTelnetTransTable[tidx].next_state;
}

WASM_EXPORT uint32_t telnetd_subneg_step(uint32_t curr_ss_state, uint32_t input_byte) {
    uint8_t tidx;
    ensure_fsms();
    if (curr_ss_state >= NUM_SS_STATES) {
        return FS_INVALID;
    }
    tidx = g_subneg_fsm[curr_ss_state][input_byte & 0xFFu];
    return (uint32_t)kSubNegTransTable[tidx].next_state;
}

/* Pure helper matching NT 5.1 SubNaws byte-2/byte-4 clamping (1..300). */
WASM_EXPORT uint32_t telnetd_parse_naws(uint32_t b0, uint32_t b1, uint32_t b2, uint32_t b3) {
    uint32_t cols = DEFAULT_COLS;
    uint32_t rows = DEFAULT_ROWS;
    (void)b0;
    (void)b2;
    if ((b1 & 0xFFu) > 0u && (b1 & 0xFFu) <= MAX_COLS) {
        cols = b1 & 0xFFu;
    }
    if ((b3 & 0xFFu) > 0u && (b3 & 0xFFu) <= MAX_ROWS) {
        rows = b3 & 0xFFu;
    }
    return (cols & 0xFFFFu) | ((rows & 0xFFFFu) << 16);
}

WASM_EXPORT uint32_t telnetd_get_ts_state(uint32_t sid) {
    TelnetSession *s = get_session(sid);
    return s ? (uint32_t)s->telnet_state : FS_INVALID;
}

WASM_EXPORT uint32_t telnetd_get_ss_state(uint32_t sid) {
    TelnetSession *s = get_session(sid);
    return s ? (uint32_t)s->subneg_state : FS_INVALID;
}

WASM_EXPORT uint32_t telnetd_get_socket_state(uint32_t sid) {
    TelnetSession *s = get_session(sid);
    return s ? (uint32_t)s->socket_state : 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t telnetd_get_cols(uint32_t sid) {
    TelnetSession *s = get_session(sid);
    return s ? (uint32_t)s->cols : 0u;
}

WASM_EXPORT uint32_t telnetd_get_rows(uint32_t sid) {
    TelnetSession *s = get_session(sid);
    return s ? (uint32_t)s->rows : 0u;
}

WASM_EXPORT uint32_t telnetd_get_term_flag(uint32_t sid) {
    TelnetSession *s = get_session(sid);
    return s ? s->term_flag : 0u;
}

WASM_EXPORT uint32_t telnetd_get_term_type(uint32_t sid, uint32_t out_ptr, uint32_t max_len) {
    TelnetSession *s = get_session(sid);
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t n;
    uint32_t i;
    if (s == (TelnetSession *)0 || out == (uint8_t *)0 || max_len == 0u) {
        return 0u;
    }
    n = cstr_len(s->term_type);
    if (n > max_len) {
        n = max_len;
    }
    for (i = 0u; i < n; ++i) {
        out[i] = s->term_type[i];
    }
    return n;
}

WASM_EXPORT uint32_t telnetd_get_username(uint32_t sid, uint32_t out_ptr, uint32_t max_len) {
    TelnetSession *s = get_session(sid);
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t n;
    uint32_t i;
    if (s == (TelnetSession *)0 || out == (uint8_t *)0 || max_len == 0u) {
        return 0u;
    }
    n = cstr_len(s->username);
    if (n > max_len) {
        n = max_len;
    }
    for (i = 0u; i < n; ++i) {
        out[i] = s->username[i];
    }
    return n;
}

WASM_EXPORT uint32_t telnetd_get_is_stream_mode(uint32_t sid) {
    TelnetSession *s = get_session(sid);
    return s ? (uint32_t)s->is_stream_mode : 0u;
}

WASM_EXPORT uint32_t telnetd_get_is_version2(uint32_t sid) {
    TelnetSession *s = get_session(sid);
    return s ? (uint32_t)s->is_version2 : 0u;
}

WASM_EXPORT uint32_t telnetd_get_local_option(uint32_t sid, uint32_t opt) {
    TelnetSession *s = get_session(sid);
    return s ? (uint32_t)s->local_options[opt & 0xFFu] : 0u;
}

WASM_EXPORT uint32_t telnetd_get_remote_option(uint32_t sid, uint32_t opt) {
    TelnetSession *s = get_session(sid);
    return s ? (uint32_t)s->remote_options[opt & 0xFFu] : 0u;
}

WASM_EXPORT uint32_t telnetd_get_waiting_flags(uint32_t sid) {
    TelnetSession *s = get_session(sid);
    return s ? s->waiting_flags : 0u;
}

WASM_EXPORT uint32_t telnetd_get_stats(uint32_t stat_id) {
    switch (stat_id) {
        case 0u:  return g_stats.sessions_opened;
        case 1u:  return g_stats.sessions_closed;
        case 2u:  return g_stats.sessions_rejected;
        case 3u:  return g_stats.bytes_in;
        case 4u:  return g_stats.bytes_data;
        case 5u:  return g_stats.bytes_resp;
        case 6u:  return g_stats.iac_count;
        case 7u:  return g_stats.ayt_count;
        case 8u:  return g_stats.ip_count;
        case 9u:  return g_stats.break_count;
        case 10u: return g_stats.naws_updates;
        case 11u: return g_stats.termtype_negotiations;
        case 12u: return g_stats.auth_chunks;
        case 13u: return g_stats.failed_logins;
        case 14u: return g_stats.lockouts;
        case 15u: return g_stats.option_replies;
        case 16u: return g_stats.invalid_transitions;
        default:  return 0u;
    }
}

WASM_EXPORT uint32_t telnetd_get_const(uint32_t const_id) {
    switch (const_id) {
        case 0u:  return DEFAULT_TELNET_PORT;
        case 1u:  return DEFAULT_MAX_CONNECTIONS_WHISTLER;
        case 2u:  return DEFAULT_MAX_CONNECTIONS_SVR;
        case 3u:  return DEFAULT_MAX_FAILED_LOGINS;
        case 4u:  return DEFAULT_LICENSES_FOR_NTWKSTA;
        case 5u:  return DEFAULT_IDLE_SESSION_TIME_OUT;
        case 6u:  return PRE_SESSION_STATE_TIMEOUT;
        case 7u:  return DEFAULT_COLS;
        case 8u:  return DEFAULT_ROWS;
        case 9u:  return MAX_COLS;
        case 10u: return MAX_ROWS;
        case 11u: return NO_NTLM;
        case 12u: return NTLM_ELSE_OR_LOGIN;
        case 13u: return NTLM_ONLY;
        case 14u: return AUTH_TYPE_NTLM;
        case 15u: return RELATIVE_COORDS;
        case 16u: return ABSOLUTE_COORDS;
        default:  return 0u;
    }
}
