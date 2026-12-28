/*
 * NT 5.1 (Windows XP SP1) Telnet Protocol core (RFC 854 / RFC 855 / RFC 1073 /
 * RFC 1091 / RFC 1143) ported from real NT 5.1 source to freestanding C for
 * wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/tcpip/services/telnet/client/telnet.h:
 *       Commands: IAC (255), DONT (254), DO (253), WONT (252), WILL (251),
 *         SB (250), GA (249), EL (248), EC (247), AYT (246), AO (245),
 *         IP (244), BREAK (243), DM (242), NOP (241), SE (240).
 *       Options: TO_BINARY (0), TO_ECHO (1), TO_SGA (3), TO_STATUS (5),
 *         TO_TM (6), TO_TERM_TYPE (24), TO_NAWS (31),
 *         TO_TOGGLE_FLOW_CONTROL (33), TO_ENVIRON (36), TO_AUTH (37),
 *         TO_NEW_ENVIRON (39), TO_EXOPL (255).
 *       Subnegotiation tags: TT_IS (0), TT_SEND (1).
 *   - net/tcpip/services/telnet/server/tlntsess/fsm.h and fsm.cpp:
 *       Socket-input FSM states: TS_DATA (0), TS_IAC (1), TS_WOPT (2),
 *         TS_DOPT (3), TS_SUBNEG (4), TS_SUBIAC (5).
 *       Transition tables: telnetTransTable and subNegTransTable.
 *   - net/tcpip/services/telnet/server/tlntsess/rfcproto.h and rfcproto.cpp:
 *       CRFCProtocol::AskForSendingTermType (6-byte IAC SB 24 1 IAC SE),
 *       CRFCProtocol::SubTermType, CRFCProtocol::SubNaws (MAX_ROWS=300,
 *       MAX_COLS=300).
 *
 * Note on Q-method option negotiation (RFC 1143):
 *   NT 5.1 tracks pending flags (m_fWaitingForResponseToA_DO_ForTO_*,
 *   m_fWaitingForAResponseToA_WILL_ForTO_*) alongside m_remoteOptions[256]
 *   and m_localOptions[256]. Here we generalize that into per-option Q-method
 *   states (NO, YES, WANTNO_EMPTY, WANTNO_OPPOSITE, WANTYES_EMPTY,
 *   WANTYES_OPPOSITE) to prevent negotiation loops.
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Telnet commands (client/telnet.h) ---- */

#define TELNET_SE       240u  /* SE: end subnegotiation */
#define TELNET_NOP      241u  /* NOP: no operation */
#define TELNET_DM       242u  /* DM: data mark */
#define TELNET_BRK      243u  /* BREAK: NVT character BRK */
#define TELNET_IP       244u  /* IP: interrupt process */
#define TELNET_AO       245u  /* AO: abort output */
#define TELNET_AYT      246u  /* AYT: are you there */
#define TELNET_EC       247u  /* EC: erase character */
#define TELNET_EL       248u  /* EL: erase line */
#define TELNET_GA       249u  /* GA: go ahead */
#define TELNET_SB       250u  /* SB: begin subnegotiation */
#define TELNET_WILL     251u  /* WILL */
#define TELNET_WONT     252u  /* WONT */
#define TELNET_DO       253u  /* DO */
#define TELNET_DONT     254u  /* DONT */
#define TELNET_IAC      255u  /* IAC: interpret as command */

/* ---- Telnet options (client/telnet.h + RFC 1079 / RFC 1184) ---- */

#define TELNET_OPT_BINARY       0u   /* TO_BINARY */
#define TELNET_OPT_ECHO         1u   /* TO_ECHO */
#define TELNET_OPT_SUPPRESS_GA  3u   /* TO_SGA */
#define TELNET_OPT_STATUS       5u   /* TO_STATUS */
#define TELNET_OPT_TIMING_MARK  6u   /* TO_TM */
#define TELNET_OPT_TERM_TYPE    24u  /* TO_TERM_TYPE */
#define TELNET_OPT_NAWS         31u  /* TO_NAWS */
#define TELNET_OPT_TERM_SPEED   32u  /* RFC 1079 TERMINAL-SPEED */
#define TELNET_OPT_FLOW_CTRL    33u  /* TO_TOGGLE_FLOW_CONTROL */
#define TELNET_OPT_LINEMODE     34u  /* RFC 1184 LINEMODE */
#define TELNET_OPT_NEW_ENVIRON  39u  /* TO_NEW_ENVIRON */

/* ---- Subnegotiation tags (client/telnet.h) ---- */

#define TELNET_TT_IS    0u  /* TT_IS */
#define TELNET_TT_SEND  1u  /* TT_SEND */

/* ---- Parser FSM states (maps to TS_* in server/tlntsess/fsm.h) ---- */

#define TELNET_STATE_DATA     0u  /* TS_DATA */
#define TELNET_STATE_IAC      1u  /* TS_IAC */
#define TELNET_STATE_CMD_OPT  2u  /* TS_WOPT / TS_DOPT combined */
#define TELNET_STATE_SB       3u  /* TS_SUBNEG (expecting option byte) */
#define TELNET_STATE_SB_DATA  4u  /* TS_SUBNEG (collecting payload) */
#define TELNET_STATE_SB_IAC   5u  /* TS_SUBIAC */

/* ---- Parser action codes returned by telnet_parser_feed_byte ---- */

#define TELNET_ACT_NONE         0u
#define TELNET_ACT_DATA         1u  /* literal data byte (incl. IAC IAC) */
#define TELNET_ACT_CMD          2u  /* single-byte command (NOP/AYT/EC/EL/IP/BRK/...) */
#define TELNET_ACT_OPT          3u  /* WILL/WONT/DO/DONT + option byte */
#define TELNET_ACT_SB_END       4u  /* complete SB <opt> <data...> IAC SE */
#define TELNET_ACT_SB_OVERFLOW  5u  /* SB payload exceeded static buffer */

/* ---- Q-method option states (RFC 1143) ---- */

#define TELNET_Q_NO               0u
#define TELNET_Q_YES              1u
#define TELNET_Q_WANTNO_EMPTY     2u
#define TELNET_Q_WANTNO_OPPOSITE  3u
#define TELNET_Q_WANTYES_EMPTY    4u
#define TELNET_Q_WANTYES_OPPOSITE 5u

/* ---- Static buffers (avoid heap and large wasm32 stack frames) ---- */

#define TELNET_SB_CAP       512u
#define TELNET_IN_CAP       2048u
#define TELNET_OUT_CAP      2048u
#define TELNET_SCRATCH_CAP  512u
#define TELNET_TTYPE_CAP    256u
#define TELNET_NAWS_PKT_LEN 9u

static uint32_t g_state = TELNET_STATE_DATA;
static uint32_t g_data_byte = 0u;
static uint32_t g_cmd = 0u;
static uint32_t g_opt = 0u;
static uint32_t g_sb_opt = 0u;
static uint32_t g_sb_len = 0u;
static uint32_t g_sb_overflow = 0u;

static uint32_t g_data_count = 0u;
static uint32_t g_cmd_count = 0u;
static uint32_t g_opt_count = 0u;
static uint32_t g_sb_count = 0u;

static uint8_t g_sb_buf[TELNET_SB_CAP];
static uint8_t g_in_buf[TELNET_IN_CAP];
static uint8_t g_out_buf[TELNET_OUT_CAP];
static uint32_t g_out_len = 0u;

static uint8_t g_scratch[TELNET_SCRATCH_CAP];

/* Per-option Q-method state and policy tables */
static uint8_t g_local_state[256];
static uint8_t g_remote_state[256];
static uint8_t g_local_allow[256];
static uint8_t g_remote_allow[256];

/* Last decoded NAWS dimensions */
static uint32_t g_naws_width = 0u;
static uint32_t g_naws_height = 0u;

/* Last decoded TERM_TYPE */
static uint32_t g_ttype_cmd = 0xFFFFFFFFu;
static uint32_t g_ttype_len = 0u;
static uint8_t g_ttype_buf[TELNET_TTYPE_CAP];

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i = 0u;
    while (i < n) {
        dst[i] = 0u;
        i++;
    }
}

/* ---- Streaming IAC Parser ---- */

WASM_EXPORT void telnet_parser_reset(void) {
    g_state = TELNET_STATE_DATA;
    g_data_byte = 0u;
    g_cmd = 0u;
    g_opt = 0u;
    g_sb_opt = 0u;
    g_sb_len = 0u;
    g_sb_overflow = 0u;
    g_data_count = 0u;
    g_cmd_count = 0u;
    g_opt_count = 0u;
    g_sb_count = 0u;
    g_out_len = 0u;
    zero_bytes(g_sb_buf, TELNET_SB_CAP);
    zero_bytes(g_out_buf, TELNET_OUT_CAP);
}

WASM_EXPORT uint32_t telnet_parser_feed_byte(uint8_t b) {
    uint32_t byte = (uint32_t)b;

    switch (g_state) {
    case TELNET_STATE_DATA:
        if (byte == TELNET_IAC) {
            g_state = TELNET_STATE_IAC;
            return TELNET_ACT_NONE;
        }
        g_data_byte = byte;
        g_data_count++;
        return TELNET_ACT_DATA;

    case TELNET_STATE_IAC:
        if (byte == TELNET_IAC) {
            /* Escaped 0xFF 0xFF -> literal 0xFF (RFC 854, fsm.cpp TS_IAC/TC_IAC) */
            g_state = TELNET_STATE_DATA;
            g_data_byte = TELNET_IAC;
            g_data_count++;
            return TELNET_ACT_DATA;
        }
        if (byte == TELNET_WILL || byte == TELNET_WONT ||
            byte == TELNET_DO   || byte == TELNET_DONT) {
            g_cmd = byte;
            g_state = TELNET_STATE_CMD_OPT;
            return TELNET_ACT_NONE;
        }
        if (byte == TELNET_SB) {
            g_cmd = TELNET_SB;
            g_sb_opt = 0u;
            g_sb_len = 0u;
            g_sb_overflow = 0u;
            g_state = TELNET_STATE_SB;
            return TELNET_ACT_NONE;
        }
        /* Single-byte Telnet commands: NOP, DM, BRK, IP, AO, AYT, EC, EL, GA, SE */
        g_cmd = byte;
        g_state = TELNET_STATE_DATA;
        g_cmd_count++;
        return TELNET_ACT_CMD;

    case TELNET_STATE_CMD_OPT:
        g_opt = byte;
        g_state = TELNET_STATE_DATA;
        g_opt_count++;
        return TELNET_ACT_OPT;

    case TELNET_STATE_SB:
        g_sb_opt = byte;
        g_opt = byte;
        g_sb_len = 0u;
        g_sb_overflow = 0u;
        g_state = TELNET_STATE_SB_DATA;
        return TELNET_ACT_NONE;

    case TELNET_STATE_SB_DATA:
        if (byte == TELNET_IAC) {
            g_state = TELNET_STATE_SB_IAC;
            return TELNET_ACT_NONE;
        }
        if (g_sb_len < TELNET_SB_CAP) {
            g_sb_buf[g_sb_len++] = (uint8_t)byte;
            return TELNET_ACT_NONE;
        }
        g_sb_overflow = 1u;
        return TELNET_ACT_SB_OVERFLOW;

    case TELNET_STATE_SB_IAC:
        if (byte == TELNET_SE) {
            g_state = TELNET_STATE_DATA;
            g_sb_count++;
            return TELNET_ACT_SB_END;
        }
        if (byte == TELNET_IAC) {
            /* Escaped 0xFF inside subnegotiation payload */
            g_state = TELNET_STATE_SB_DATA;
            if (g_sb_len < TELNET_SB_CAP) {
                g_sb_buf[g_sb_len++] = (uint8_t)TELNET_IAC;
                return TELNET_ACT_NONE;
            }
            g_sb_overflow = 1u;
            return TELNET_ACT_SB_OVERFLOW;
        }
        /* RFC 855 / fsm.cpp TS_SUBIAC TC_ANY -> TS_SUBNEG */
        g_state = TELNET_STATE_SB_DATA;
        if (g_sb_len < TELNET_SB_CAP) {
            g_sb_buf[g_sb_len++] = (uint8_t)byte;
            return TELNET_ACT_NONE;
        }
        g_sb_overflow = 1u;
        return TELNET_ACT_SB_OVERFLOW;

    default:
        g_state = TELNET_STATE_DATA;
        return TELNET_ACT_NONE;
    }
}

WASM_EXPORT uint32_t telnet_parser_feed_buf(uint32_t ptr, uint32_t len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i = 0u;
    g_out_len = 0u;
    while (i < len) {
        uint32_t act = telnet_parser_feed_byte(src[i]);
        if (act == TELNET_ACT_DATA && g_out_len < TELNET_OUT_CAP) {
            g_out_buf[g_out_len++] = (uint8_t)g_data_byte;
        }
        i++;
    }
    return g_out_len;
}

WASM_EXPORT uint32_t telnet_parser_get_state(void)      { return g_state; }
WASM_EXPORT uint32_t telnet_parser_get_data_byte(void)  { return g_data_byte; }
WASM_EXPORT uint32_t telnet_parser_get_cmd(void)        { return g_cmd; }
WASM_EXPORT uint32_t telnet_parser_get_opt(void)        { return g_opt; }
WASM_EXPORT uint32_t telnet_parser_get_sb_opt(void)     { return g_sb_opt; }
WASM_EXPORT uint32_t telnet_parser_get_sb_len(void)     { return g_sb_len; }
WASM_EXPORT uint32_t telnet_parser_get_sb_overflow(void){ return g_sb_overflow; }
WASM_EXPORT uint32_t telnet_parser_get_sb_ptr(void)     { return (uint32_t)(uintptr_t)g_sb_buf; }
WASM_EXPORT uint32_t telnet_parser_get_in_ptr(void)     { return (uint32_t)(uintptr_t)g_in_buf; }
WASM_EXPORT uint32_t telnet_parser_get_in_cap(void)     { return TELNET_IN_CAP; }
WASM_EXPORT uint32_t telnet_parser_get_out_ptr(void)    { return (uint32_t)(uintptr_t)g_out_buf; }
WASM_EXPORT uint32_t telnet_parser_get_out_len(void)    { return g_out_len; }
WASM_EXPORT uint32_t telnet_parser_get_data_count(void) { return g_data_count; }
WASM_EXPORT uint32_t telnet_parser_get_cmd_count(void)  { return g_cmd_count; }
WASM_EXPORT uint32_t telnet_parser_get_opt_count(void)  { return g_opt_count; }
WASM_EXPORT uint32_t telnet_parser_get_sb_count(void)   { return g_sb_count; }

WASM_EXPORT uint32_t telnet_get_scratch_ptr(void)       { return (uint32_t)(uintptr_t)g_scratch; }
WASM_EXPORT uint32_t telnet_get_scratch_cap(void)       { return TELNET_SCRATCH_CAP; }

/* ---- Q-method option negotiation (RFC 1143) ---- */

static uint32_t is_known_option(uint8_t opt) {
    switch ((uint32_t)opt) {
    case TELNET_OPT_ECHO:
    case TELNET_OPT_SUPPRESS_GA:
    case TELNET_OPT_STATUS:
    case TELNET_OPT_TIMING_MARK:
    case TELNET_OPT_TERM_TYPE:
    case TELNET_OPT_NAWS:
    case TELNET_OPT_TERM_SPEED:
    case TELNET_OPT_FLOW_CTRL:
    case TELNET_OPT_LINEMODE:
    case TELNET_OPT_NEW_ENVIRON:
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT void telnet_opt_reset(void) {
    zero_bytes(g_local_state, 256u);
    zero_bytes(g_remote_state, 256u);
    zero_bytes(g_local_allow, 256u);
    zero_bytes(g_remote_allow, 256u);

    /* Default policy matching typical NT 5.1 Telnet server/client set */
    g_local_allow[TELNET_OPT_ECHO] = 1u;
    g_local_allow[TELNET_OPT_SUPPRESS_GA] = 1u;
    g_local_allow[TELNET_OPT_STATUS] = 1u;
    g_local_allow[TELNET_OPT_TIMING_MARK] = 1u;

    g_remote_allow[TELNET_OPT_ECHO] = 1u;
    g_remote_allow[TELNET_OPT_SUPPRESS_GA] = 1u;
    g_remote_allow[TELNET_OPT_STATUS] = 1u;
    g_remote_allow[TELNET_OPT_TIMING_MARK] = 1u;
    g_remote_allow[TELNET_OPT_TERM_TYPE] = 1u;
    g_remote_allow[TELNET_OPT_NAWS] = 1u;
    g_remote_allow[TELNET_OPT_TERM_SPEED] = 1u;
    g_remote_allow[TELNET_OPT_FLOW_CTRL] = 1u;
    g_remote_allow[TELNET_OPT_LINEMODE] = 1u;
    g_remote_allow[TELNET_OPT_NEW_ENVIRON] = 1u;
}

WASM_EXPORT uint32_t telnet_opt_is_supported(uint8_t opt) {
    return is_known_option(opt);
}

WASM_EXPORT void telnet_opt_set_policy(uint8_t opt, uint8_t allow_local, uint8_t allow_remote) {
    g_local_allow[opt] = allow_local ? 1u : 0u;
    g_remote_allow[opt] = allow_remote ? 1u : 0u;
}

WASM_EXPORT uint32_t telnet_opt_get_local_state(uint8_t opt) {
    return (uint32_t)g_local_state[opt];
}

WASM_EXPORT uint32_t telnet_opt_get_remote_state(uint8_t opt) {
    return (uint32_t)g_remote_state[opt];
}

static uint32_t pack_reply(uint32_t cmd, uint8_t opt) {
    return (cmd << 8) | (uint32_t)opt;
}

/*
 * Handles an incoming WILL/WONT/DO/DONT command using RFC 1143 Q-method.
 * Returns packed (reply_cmd << 8) | opt, or 0 if no reply should be sent.
 */
WASM_EXPORT uint32_t telnet_opt_handle_cmd(uint8_t cmd, uint8_t opt) {
    uint32_t c = (uint32_t)cmd;
    uint8_t st;

    if (c == TELNET_WILL) {
        st = g_remote_state[opt];
        switch (st) {
        case TELNET_Q_NO:
            if (g_remote_allow[opt]) {
                g_remote_state[opt] = TELNET_Q_YES;
                return pack_reply(TELNET_DO, opt);
            }
            return pack_reply(TELNET_DONT, opt);
        case TELNET_Q_YES:
            return 0u;
        case TELNET_Q_WANTNO_EMPTY:
            g_remote_state[opt] = TELNET_Q_NO;
            return 0u;
        case TELNET_Q_WANTNO_OPPOSITE:
            g_remote_state[opt] = TELNET_Q_YES;
            return 0u;
        case TELNET_Q_WANTYES_EMPTY:
            g_remote_state[opt] = TELNET_Q_YES;
            return 0u;
        case TELNET_Q_WANTYES_OPPOSITE:
            g_remote_state[opt] = TELNET_Q_WANTNO_EMPTY;
            return pack_reply(TELNET_DONT, opt);
        default:
            g_remote_state[opt] = TELNET_Q_NO;
            return 0u;
        }
    }

    if (c == TELNET_WONT) {
        st = g_remote_state[opt];
        switch (st) {
        case TELNET_Q_NO:
            return 0u;
        case TELNET_Q_YES:
            g_remote_state[opt] = TELNET_Q_NO;
            return pack_reply(TELNET_DONT, opt);
        case TELNET_Q_WANTNO_EMPTY:
            g_remote_state[opt] = TELNET_Q_NO;
            return 0u;
        case TELNET_Q_WANTNO_OPPOSITE:
            g_remote_state[opt] = TELNET_Q_WANTYES_EMPTY;
            return pack_reply(TELNET_DO, opt);
        case TELNET_Q_WANTYES_EMPTY:
            g_remote_state[opt] = TELNET_Q_NO;
            return 0u;
        case TELNET_Q_WANTYES_OPPOSITE:
            g_remote_state[opt] = TELNET_Q_NO;
            return 0u;
        default:
            g_remote_state[opt] = TELNET_Q_NO;
            return 0u;
        }
    }

    if (c == TELNET_DO) {
        st = g_local_state[opt];
        switch (st) {
        case TELNET_Q_NO:
            if (g_local_allow[opt]) {
                g_local_state[opt] = TELNET_Q_YES;
                return pack_reply(TELNET_WILL, opt);
            }
            return pack_reply(TELNET_WONT, opt);
        case TELNET_Q_YES:
            return 0u;
        case TELNET_Q_WANTNO_EMPTY:
            g_local_state[opt] = TELNET_Q_NO;
            return 0u;
        case TELNET_Q_WANTNO_OPPOSITE:
            g_local_state[opt] = TELNET_Q_YES;
            return 0u;
        case TELNET_Q_WANTYES_EMPTY:
            g_local_state[opt] = TELNET_Q_YES;
            return 0u;
        case TELNET_Q_WANTYES_OPPOSITE:
            g_local_state[opt] = TELNET_Q_WANTNO_EMPTY;
            return pack_reply(TELNET_WONT, opt);
        default:
            g_local_state[opt] = TELNET_Q_NO;
            return 0u;
        }
    }

    if (c == TELNET_DONT) {
        st = g_local_state[opt];
        switch (st) {
        case TELNET_Q_NO:
            return 0u;
        case TELNET_Q_YES:
            g_local_state[opt] = TELNET_Q_NO;
            return pack_reply(TELNET_WONT, opt);
        case TELNET_Q_WANTNO_EMPTY:
            g_local_state[opt] = TELNET_Q_NO;
            return 0u;
        case TELNET_Q_WANTNO_OPPOSITE:
            g_local_state[opt] = TELNET_Q_WANTYES_EMPTY;
            return pack_reply(TELNET_WILL, opt);
        case TELNET_Q_WANTYES_EMPTY:
            g_local_state[opt] = TELNET_Q_NO;
            return 0u;
        case TELNET_Q_WANTYES_OPPOSITE:
            g_local_state[opt] = TELNET_Q_NO;
            return 0u;
        default:
            g_local_state[opt] = TELNET_Q_NO;
            return 0u;
        }
    }

    return 0u;
}

WASM_EXPORT uint32_t telnet_opt_request_enable_local(uint8_t opt) {
    uint8_t st = g_local_state[opt];
    if (st == TELNET_Q_NO) {
        g_local_state[opt] = TELNET_Q_WANTYES_EMPTY;
        return pack_reply(TELNET_WILL, opt);
    }
    if (st == TELNET_Q_WANTNO_EMPTY) {
        g_local_state[opt] = TELNET_Q_WANTNO_OPPOSITE;
        return 0u;
    }
    return 0u;
}

WASM_EXPORT uint32_t telnet_opt_request_disable_local(uint8_t opt) {
    uint8_t st = g_local_state[opt];
    if (st == TELNET_Q_YES) {
        g_local_state[opt] = TELNET_Q_WANTNO_EMPTY;
        return pack_reply(TELNET_WONT, opt);
    }
    if (st == TELNET_Q_WANTYES_EMPTY) {
        g_local_state[opt] = TELNET_Q_WANTYES_OPPOSITE;
        return 0u;
    }
    return 0u;
}

WASM_EXPORT uint32_t telnet_opt_request_enable_remote(uint8_t opt) {
    uint8_t st = g_remote_state[opt];
    if (st == TELNET_Q_NO) {
        g_remote_state[opt] = TELNET_Q_WANTYES_EMPTY;
        return pack_reply(TELNET_DO, opt);
    }
    if (st == TELNET_Q_WANTNO_EMPTY) {
        g_remote_state[opt] = TELNET_Q_WANTNO_OPPOSITE;
        return 0u;
    }
    return 0u;
}

WASM_EXPORT uint32_t telnet_opt_request_disable_remote(uint8_t opt) {
    uint8_t st = g_remote_state[opt];
    if (st == TELNET_Q_YES) {
        g_remote_state[opt] = TELNET_Q_WANTNO_EMPTY;
        return pack_reply(TELNET_DONT, opt);
    }
    if (st == TELNET_Q_WANTYES_EMPTY) {
        g_remote_state[opt] = TELNET_Q_WANTYES_OPPOSITE;
        return 0u;
    }
    return 0u;
}

/* ---- NAWS (RFC 1073, option 31) 9-byte SB packet encode/decode ---- */

/*
 * Encodes standard 9-byte NAWS packet:
 *   IAC SB NAWS <width_hi> <width_lo> <height_hi> <height_lo> IAC SE
 * Returns 9 on success, 0 if out_cap < 9.
 */
WASM_EXPORT uint32_t telnet_naws_encode(
    uint32_t out_ptr,
    uint32_t out_cap,
    uint32_t width,
    uint32_t height
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t w = width & 0xFFFFu;
    uint32_t h = height & 0xFFFFu;
    if (out_cap < TELNET_NAWS_PKT_LEN) {
        return 0u;
    }
    out[0] = (uint8_t)TELNET_IAC;
    out[1] = (uint8_t)TELNET_SB;
    out[2] = (uint8_t)TELNET_OPT_NAWS;
    out[3] = (uint8_t)((w >> 8) & 0xFFu);
    out[4] = (uint8_t)(w & 0xFFu);
    out[5] = (uint8_t)((h >> 8) & 0xFFu);
    out[6] = (uint8_t)(h & 0xFFu);
    out[7] = (uint8_t)TELNET_IAC;
    out[8] = (uint8_t)TELNET_SE;
    return TELNET_NAWS_PKT_LEN;
}

/*
 * Decodes a 9-byte NAWS packet (IAC SB 31 W_HI W_LO H_HI H_LO IAC SE).
 * Returns (width << 16) | height, or 0xFFFFFFFFu on invalid packet.
 */
WASM_EXPORT uint32_t telnet_naws_decode(uint32_t in_ptr, uint32_t in_len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    if (in_len != TELNET_NAWS_PKT_LEN) {
        return 0xFFFFFFFFu;
    }
    if (in[0] != TELNET_IAC || in[1] != TELNET_SB || in[2] != TELNET_OPT_NAWS ||
        in[7] != TELNET_IAC || in[8] != TELNET_SE) {
        return 0xFFFFFFFFu;
    }
    g_naws_width = ((uint32_t)in[3] << 8) | (uint32_t)in[4];
    g_naws_height = ((uint32_t)in[5] << 8) | (uint32_t)in[6];
    return (g_naws_width << 16) | g_naws_height;
}

/*
 * Decodes a 4-byte NAWS subnegotiation payload (W_HI W_LO H_HI H_LO).
 * Returns (width << 16) | height, or 0xFFFFFFFFu if in_len != 4.
 */
WASM_EXPORT uint32_t telnet_naws_decode_payload(uint32_t in_ptr, uint32_t in_len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    if (in_len != 4u) {
        return 0xFFFFFFFFu;
    }
    g_naws_width = ((uint32_t)in[0] << 8) | (uint32_t)in[1];
    g_naws_height = ((uint32_t)in[2] << 8) | (uint32_t)in[3];
    return (g_naws_width << 16) | g_naws_height;
}

WASM_EXPORT uint32_t telnet_naws_get_width(void)  { return g_naws_width; }
WASM_EXPORT uint32_t telnet_naws_get_height(void) { return g_naws_height; }

/* ---- TERM_TYPE (RFC 1091, option 24) SEND / IS subnegotiation ---- */

/*
 * Builds IAC SB TERM_TYPE SEND IAC SE (6 bytes), matching
 * CRFCProtocol::AskForSendingTermType in server/tlntsess/rfcproto.cpp.
 */
WASM_EXPORT uint32_t telnet_ttype_build_send(uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out_cap < 6u) {
        return 0u;
    }
    out[0] = (uint8_t)TELNET_IAC;
    out[1] = (uint8_t)TELNET_SB;
    out[2] = (uint8_t)TELNET_OPT_TERM_TYPE;
    out[3] = (uint8_t)TELNET_TT_SEND;
    out[4] = (uint8_t)TELNET_IAC;
    out[5] = (uint8_t)TELNET_SE;
    return 6u;
}

/*
 * Builds IAC SB TERM_TYPE IS <name...> IAC SE.
 * Escapes any 0xFF byte inside name as 0xFF 0xFF.
 * Returns total bytes written, or 0 if out_cap is insufficient.
 */
WASM_EXPORT uint32_t telnet_ttype_build_is(
    uint32_t out_ptr,
    uint32_t out_cap,
    uint32_t name_ptr,
    uint32_t name_len
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *name = (const uint8_t *)(uintptr_t)name_ptr;
    uint32_t pos = 0u;
    uint32_t i = 0u;

    if (out_cap < 6u) {
        return 0u;
    }
    out[pos++] = (uint8_t)TELNET_IAC;
    out[pos++] = (uint8_t)TELNET_SB;
    out[pos++] = (uint8_t)TELNET_OPT_TERM_TYPE;
    out[pos++] = (uint8_t)TELNET_TT_IS;

    while (i < name_len) {
        uint8_t ch = name[i++];
        if (ch == TELNET_IAC) {
            if (pos + 4u > out_cap) {
                return 0u;
            }
            out[pos++] = (uint8_t)TELNET_IAC;
            out[pos++] = (uint8_t)TELNET_IAC;
        } else {
            if (pos + 3u > out_cap) {
                return 0u;
            }
            out[pos++] = ch;
        }
    }

    if (pos + 2u > out_cap) {
        return 0u;
    }
    out[pos++] = (uint8_t)TELNET_IAC;
    out[pos++] = (uint8_t)TELNET_SE;
    return pos;
}

/*
 * Parses a full TERM_TYPE subnegotiation packet:
 *   IAC SB 24 SEND IAC SE          -> returns 1 (TT_SEND)
 *   IAC SB 24 IS <name...> IAC SE  -> returns 2 (TT_IS + 1)
 *   invalid                        -> returns 0
 * Decoded name is stored in g_ttype_buf and optionally copied to name_out_ptr.
 */
WASM_EXPORT uint32_t telnet_ttype_parse(
    uint32_t in_ptr,
    uint32_t in_len,
    uint32_t name_out_ptr,
    uint32_t name_out_cap
) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)name_out_ptr;
    uint32_t i;
    uint32_t end;
    uint32_t out_len = 0u;

    g_ttype_cmd = 0xFFFFFFFFu;
    g_ttype_len = 0u;

    if (in_len < 6u) {
        return 0u;
    }
    if (in[0] != TELNET_IAC || in[1] != TELNET_SB || in[2] != TELNET_OPT_TERM_TYPE ||
        in[in_len - 2u] != TELNET_IAC || in[in_len - 1u] != TELNET_SE) {
        return 0u;
    }

    if (in[3] == TELNET_TT_SEND) {
        if (in_len != 6u) {
            return 0u;
        }
        g_ttype_cmd = TELNET_TT_SEND;
        return 1u;
    }

    if (in[3] != TELNET_TT_IS) {
        return 0u;
    }

    g_ttype_cmd = TELNET_TT_IS;
    i = 4u;
    end = in_len - 2u;
    while (i < end) {
        uint8_t ch = in[i++];
        if (ch == TELNET_IAC) {
            if (i >= end || in[i] != TELNET_IAC) {
                return 0u;
            }
            i++;
        }
        if (out_len < TELNET_TTYPE_CAP) {
            g_ttype_buf[out_len] = ch;
        }
        if (dst != (uint8_t *)0 && out_len < name_out_cap) {
            dst[out_len] = ch;
        }
        out_len++;
    }
    g_ttype_len = (out_len < TELNET_TTYPE_CAP) ? out_len : TELNET_TTYPE_CAP;
    return 2u;
}

WASM_EXPORT uint32_t telnet_ttype_get_cmd(void)      { return g_ttype_cmd; }
WASM_EXPORT uint32_t telnet_ttype_get_name_len(void) { return g_ttype_len; }
WASM_EXPORT uint32_t telnet_ttype_get_name_ptr(void) { return (uint32_t)(uintptr_t)g_ttype_buf; }
