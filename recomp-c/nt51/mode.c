/*
 * Standalone freestanding C -> WASM port of NT 5.1 mode.com COM/CON/LPT
 * device configuration parser, converters, bounds validators, and classifier.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/mode/mode.hxx
 *   base/fs/utils/mode/com.hxx
 *   base/fs/utils/mode/com.cxx
 *   base/fs/utils/mode/cons.hxx
 *   base/fs/utils/mode/cons.cxx
 *   base/fs/utils/mode/lpt.hxx
 *   base/fs/utils/mode/argument.cxx
 *   base/fs/utils/ulib/inc/comm.hxx
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

#define MODE_INVALID                0xFFFFFFFFu

/* DEVICE_TTYPE from base/fs/utils/mode/mode.hxx */
#define DEVICE_TYPE_LPT             0u
#define DEVICE_TYPE_COM             1u
#define DEVICE_TYPE_CON             2u
#define DEVICE_TYPE_ALL             3u
#define NUMBER_OF_DEVICE_TYPES      4u

#define LAST_LPT                    9u
#define LAST_COM                    9u
#define ALL_DEVICES                 0xFFFFFFFFu

/* REQUEST_TYPE from base/fs/utils/mode/mode.hxx */
#define REQUEST_TYPE_NULL               0u
#define REQUEST_TYPE_STATUS             1u
#define REQUEST_TYPE_CODEPAGE_PREPARE   2u
#define REQUEST_TYPE_CODEPAGE_SELECT    3u
#define REQUEST_TYPE_CODEPAGE_REFRESH   4u
#define REQUEST_TYPE_CODEPAGE_STATUS    5u
#define REQUEST_TYPE_LPT_SETUP          6u
#define REQUEST_TYPE_LPT_REDIRECT       7u
#define REQUEST_TYPE_LPT_ENDREDIR       8u
#define REQUEST_TYPE_COM_SET            9u
#define REQUEST_TYPE_CON_SET_ROWCOL     10u
#define REQUEST_TYPE_CON_SET_TYPEMATIC  11u

/* Win32 / ULIB COMM_PARITY_* from ulib/inc/comm.hxx (winbase.h values) */
#define COMM_PARITY_NONE            0u
#define COMM_PARITY_ODD             1u
#define COMM_PARITY_EVEN            2u
#define COMM_PARITY_MARK            3u
#define COMM_PARITY_SPACE           4u

/* Win32 / ULIB COMM_STOPBITS_* from ulib/inc/comm.hxx (winbase.h values) */
#define COMM_STOPBITS_1             0u
#define COMM_STOPBITS_15            1u
#define COMM_STOPBITS_2             2u

/* Win32 / ULIB DTR_CONTROL_* from ulib/inc/comm.hxx */
#define DTR_DISABLE                 0u
#define DTR_ENABLE                  1u
#define DTR_HANDSHAKE               2u

/* Win32 / ULIB RTS_CONTROL_* from ulib/inc/comm.hxx */
#define RTS_DISABLE                 0u
#define RTS_ENABLE                  1u
#define RTS_HANDSHAKE               2u
#define RTS_TOGGLE                  3u

/* Defaults from base/fs/utils/mode/com.cxx */
#define DEFAULT_PARITY              COMM_PARITY_EVEN
#define DEFAULT_DATA_BITS           7u

/* COM Set flag bitmask matching REQUEST_DATA_COM_SET in com.hxx */
#define COM_SET_BAUD                0x0001u
#define COM_SET_DATA_BITS           0x0002u
#define COM_SET_STOP_BITS           0x0004u
#define COM_SET_PARITY              0x0008u
#define COM_SET_RETRY               0x0010u
#define COM_SET_TIMEOUT             0x0020u
#define COM_SET_XON                 0x0040u
#define COM_SET_ODSR                0x0080u
#define COM_SET_IDSR                0x0100u
#define COM_SET_OCTS                0x0200u
#define COM_SET_DTR_CONTROL         0x0400u
#define COM_SET_RTS_CONTROL         0x0800u

/* CON / LPT option flag bitmasks */
#define CON_SET_COL                 0x0001u
#define CON_SET_LINES               0x0002u
#define CON_SET_RATE                0x0004u
#define CON_SET_DELAY               0x0008u
#define CON_SET_CODEPAGE            0x0010u

#define LPT_SET_COL                 0x0001u
#define LPT_SET_LINES               0x0002u
#define LPT_SET_RETRY               0x0004u

/* Status / error codes */
#define MODE_OK                     0u
#define MODE_ERR_INVALID_DEVICE     1u
#define MODE_ERR_INVALID_PARAM      2u
#define MODE_ERR_INVALID_BAUD       3u
#define MODE_ERR_INVALID_PARITY     4u
#define MODE_ERR_INVALID_DATA       5u
#define MODE_ERR_INVALID_STOP       6u
#define MODE_ERR_INVALID_DTR        7u
#define MODE_ERR_INVALID_RTS        8u
#define MODE_ERR_INVALID_SCREEN     9u
#define MODE_ERR_INVALID_RATE       10u
#define MODE_ERR_INVALID_DELAY      11u
#define MODE_ERR_INVALID_CODEPAGE   12u
#define MODE_ERR_TOO_LONG           13u

/* Win32 SystemParametersInfo bounds used by ConSetTypematic in cons.cxx */
#define CON_MAX_SCREEN_DIM          32767u
#define CON_MAX_KB_SPEED            31u
#define CON_MAX_KB_DELAY            3u

#define MODE_INPUT_CAP              1024u

/* Static buffer to keep well inside the 64 KiB wasm stack. */
static uint8_t g_input_buf[MODE_INPUT_CAP];

/* Parsed REQUEST_HEADER state */
static uint32_t g_device_type;
static uint32_t g_device_number;
static uint32_t g_request_type;
static uint32_t g_last_error;

/* Parsed REQUEST_DATA_COM_SET state */
static uint32_t g_com_flags;
static uint32_t g_com_baud;
static uint32_t g_com_data_bits;
static uint32_t g_com_stop_bits;
static uint32_t g_com_parity;
static uint32_t g_com_retry;
static uint32_t g_com_timeout;
static uint32_t g_com_xon;
static uint32_t g_com_odsr;
static uint32_t g_com_idsr;
static uint32_t g_com_octs;
static uint32_t g_com_dtr;
static uint32_t g_com_rts;
static uint32_t g_com_defaults_applied;

/* Parsed CON_REQUEST_DATA state */
static uint32_t g_con_flags;
static uint32_t g_con_cols;
static uint32_t g_con_lines;
static uint32_t g_con_rate;
static uint32_t g_con_delay;
static uint32_t g_con_codepage;

/* Parsed REQUEST_DATA_LPT_SETUP state */
static uint32_t g_lpt_flags;
static uint32_t g_lpt_cols;
static uint32_t g_lpt_lines;
static uint32_t g_lpt_retry;

/* Statistics */
static uint32_t g_stat_parsed_ok;
static uint32_t g_stat_parsed_err;
static uint32_t g_stat_com_cmds;
static uint32_t g_stat_con_cmds;
static uint32_t g_stat_lpt_cmds;
static uint32_t g_stat_status_cmds;

/* Manual byte loop avoids emitting memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_alpha(uint8_t c) {
    uint8_t u = to_upper_ascii(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'Z') ? 1u : 0u;
}

static uint32_t str_eq_ci(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i = 0;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (to_upper_ascii(s[i]) != to_upper_ascii((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len) ? 1u : 0u;
}

static uint32_t str_prefix_ci(const uint8_t *s, uint32_t len, const char *lit, uint32_t *out_adv) {
    uint32_t i = 0;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (to_upper_ascii(s[i]) != to_upper_ascii((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    if (out_adv) {
        *out_adv = i;
    }
    return 1u;
}

static uint32_t parse_u32(const uint8_t *s, uint32_t len, uint32_t *out_val) {
    uint32_t i;
    uint32_t val = 0;
    if (len == 0) {
        return 0u;
    }
    for (i = 0; i < len; i++) {
        if (!is_digit(s[i])) {
            return 0u;
        }
        uint32_t d = (uint32_t)(s[i] - (uint8_t)'0');
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0u;
        }
        val = val * 10u + d;
    }
    *out_val = val;
    return 1u;
}

static void reset_parsed_state(void) {
    g_device_type = DEVICE_TYPE_ALL;
    g_device_number = ALL_DEVICES;
    g_request_type = REQUEST_TYPE_NULL;
    g_last_error = MODE_OK;

    g_com_flags = 0u;
    g_com_baud = 0u;
    g_com_data_bits = 0u;
    g_com_stop_bits = 0u;
    g_com_parity = 0u;
    g_com_retry = 0u;
    g_com_timeout = 0u;
    g_com_xon = 0u;
    g_com_odsr = 0u;
    g_com_idsr = 0u;
    g_com_octs = 0u;
    g_com_dtr = 0u;
    g_com_rts = 0u;
    g_com_defaults_applied = 0u;

    g_con_flags = 0u;
    g_con_cols = 0u;
    g_con_lines = 0u;
    g_con_rate = 0u;
    g_con_delay = 0u;
    g_con_codepage = 0u;

    g_lpt_flags = 0u;
    g_lpt_cols = 0u;
    g_lpt_lines = 0u;
    g_lpt_retry = 0u;
}

WASM_EXPORT void mode_reset(void) {
    zero_bytes(g_input_buf, MODE_INPUT_CAP);
    reset_parsed_state();
    g_stat_parsed_ok = 0u;
    g_stat_parsed_err = 0u;
    g_stat_com_cmds = 0u;
    g_stat_con_cmds = 0u;
    g_stat_lpt_cmds = 0u;
    g_stat_status_cmds = 0u;
}

WASM_EXPORT uint32_t mode_input_ptr(void) {
    return (uint32_t)(__UINTPTR_TYPE__)g_input_buf;
}

WASM_EXPORT uint32_t mode_input_cap(void) {
    return MODE_INPUT_CAP;
}

/* ConvertBaudRate from base/fs/utils/mode/com.cxx */
WASM_EXPORT uint32_t mode_convert_baud(uint32_t baud_in) {
    switch (baud_in) {
    case 11u:
    case 110u:
        return 110u;
    case 15u:
    case 150u:
        return 150u;
    case 30u:
    case 300u:
        return 300u;
    case 60u:
    case 600u:
        return 600u;
    case 12u:
    case 1200u:
        return 1200u;
    case 24u:
    case 2400u:
        return 2400u;
    case 48u:
    case 4800u:
        return 4800u;
    case 96u:
    case 9600u:
        return 9600u;
    case 19u:
    case 19200u:
        return 19200u;
    default:
        return baud_in;
    }
}

WASM_EXPORT uint32_t mode_is_standard_baud(uint32_t baud) {
    switch (baud) {
    case 110u:
    case 150u:
    case 300u:
    case 600u:
    case 1200u:
    case 2400u:
    case 4800u:
    case 9600u:
    case 14400u:
    case 19200u:
    case 38400u:
    case 57600u:
    case 115200u:
        return 1u;
    default:
        return 0u;
    }
}

/* ConvertDataBits from base/fs/utils/mode/com.cxx */
WASM_EXPORT uint32_t mode_convert_data_bits(uint32_t bits_in) {
    if (bits_in != 5u && bits_in != 6u && bits_in != 7u && bits_in != 8u) {
        return MODE_INVALID;
    }
    return bits_in;
}

/* ConvertStopBits from base/fs/utils/mode/com.cxx (plus 1.5 encoded as 15) */
WASM_EXPORT uint32_t mode_convert_stop_bits(uint32_t stop_in) {
    switch (stop_in) {
    case 1u:
        return COMM_STOPBITS_1;
    case 2u:
        return COMM_STOPBITS_2;
    case 15u:
        return COMM_STOPBITS_15;
    default:
        return MODE_INVALID;
    }
}

/* ConvertParity from base/fs/utils/mode/com.cxx */
WASM_EXPORT uint32_t mode_convert_parity(uint32_t ch) {
    uint8_t u = to_upper_ascii((uint8_t)(ch & 0xFFu));
    switch (u) {
    case (uint8_t)'N':
        return COMM_PARITY_NONE;
    case (uint8_t)'O':
        return COMM_PARITY_ODD;
    case (uint8_t)'E':
        return COMM_PARITY_EVEN;
    case (uint8_t)'M':
        return COMM_PARITY_MARK;
    case (uint8_t)'S':
        return COMM_PARITY_SPACE;
    default:
        return MODE_INVALID;
    }
}

static uint32_t convert_dtr_bytes(const uint8_t *s, uint32_t len) {
    if (str_eq_ci(s, len, "ON")) {
        return DTR_ENABLE;
    }
    if (str_eq_ci(s, len, "OFF")) {
        return DTR_DISABLE;
    }
    if (str_eq_ci(s, len, "HS")) {
        return DTR_HANDSHAKE;
    }
    return MODE_INVALID;
}

static uint32_t convert_rts_bytes(const uint8_t *s, uint32_t len) {
    if (str_eq_ci(s, len, "ON")) {
        return RTS_ENABLE;
    }
    if (str_eq_ci(s, len, "OFF")) {
        return RTS_DISABLE;
    }
    if (str_eq_ci(s, len, "HS")) {
        return RTS_HANDSHAKE;
    }
    if (str_eq_ci(s, len, "TG")) {
        return RTS_TOGGLE;
    }
    return MODE_INVALID;
}

/* ConvertDtrControl from base/fs/utils/mode/com.cxx (reads g_input_buf[0..len)) */
WASM_EXPORT uint32_t mode_convert_dtr_input(uint32_t len) {
    if (len > MODE_INPUT_CAP) {
        return MODE_INVALID;
    }
    return convert_dtr_bytes(g_input_buf, len);
}

/* ConvertRtsControl from base/fs/utils/mode/com.cxx (reads g_input_buf[0..len)) */
WASM_EXPORT uint32_t mode_convert_rts_input(uint32_t len) {
    if (len > MODE_INPUT_CAP) {
        return MODE_INVALID;
    }
    return convert_rts_bytes(g_input_buf, len);
}

static uint32_t parse_on_off(const uint8_t *s, uint32_t len, uint32_t *out_val) {
    if (str_eq_ci(s, len, "ON")) {
        *out_val = 1u;
        return 1u;
    }
    if (str_eq_ci(s, len, "OFF")) {
        *out_val = 0u;
        return 1u;
    }
    return 0u;
}

/* Validate CON COLS/LINES range (cons.cxx ConSetRowCol) */
WASM_EXPORT uint32_t mode_validate_con_rowcol(uint32_t cols, uint32_t lines) {
    if (cols == 0u || cols > CON_MAX_SCREEN_DIM) {
        return MODE_ERR_INVALID_SCREEN;
    }
    if (lines == 0u || lines > CON_MAX_SCREEN_DIM) {
        return MODE_ERR_INVALID_SCREEN;
    }
    return MODE_OK;
}

/* Validate CON typematic RATE/DELAY (cons.cxx ConSetTypematic -> SystemParametersInfo) */
WASM_EXPORT uint32_t mode_validate_con_typematic(uint32_t has_rate, uint32_t rate,
                                                 uint32_t has_delay, uint32_t delay) {
    if (has_rate && rate > CON_MAX_KB_SPEED) {
        return MODE_ERR_INVALID_RATE;
    }
    if (has_delay && delay > CON_MAX_KB_DELAY) {
        return MODE_ERR_INVALID_DELAY;
    }
    return MODE_OK;
}

/* Apply ComSetup defaults from base/fs/utils/mode/com.cxx */
WASM_EXPORT uint32_t mode_apply_com_defaults(void) {
    uint32_t applied = 0u;
    if ((g_com_flags & COM_SET_DATA_BITS) == 0u) {
        g_com_data_bits = DEFAULT_DATA_BITS;
        applied |= COM_SET_DATA_BITS;
    }
    if ((g_com_flags & COM_SET_STOP_BITS) == 0u) {
        if (g_com_baud == 110u) {
            g_com_stop_bits = COMM_STOPBITS_2;
        } else {
            g_com_stop_bits = COMM_STOPBITS_1;
        }
        applied |= COM_SET_STOP_BITS;
    }
    if ((g_com_flags & COM_SET_PARITY) == 0u) {
        g_com_parity = DEFAULT_PARITY;
        applied |= COM_SET_PARITY;
    }
    g_com_defaults_applied = applied;
    return applied;
}

static uint32_t classify_device_token(const uint8_t *tok, uint32_t len,
                                      uint32_t *out_type, uint32_t *out_num) {
    /* Strip trailing colon if present (e.g., COM1:, LPT1:, CON:) */
    if (len > 0 && tok[len - 1u] == (uint8_t)':') {
        len--;
    }
    if (str_eq_ci(tok, len, "CON")) {
        *out_type = DEVICE_TYPE_CON;
        *out_num = 0u;
        return 1u;
    }
    if (len >= 4u && to_upper_ascii(tok[0]) == (uint8_t)'C' &&
        to_upper_ascii(tok[1]) == (uint8_t)'O' &&
        to_upper_ascii(tok[2]) == (uint8_t)'M') {
        uint32_t num = 0u;
        if (parse_u32(tok + 3u, len - 3u, &num) && num >= 1u && num <= LAST_COM) {
            *out_type = DEVICE_TYPE_COM;
            *out_num = num;
            return 1u;
        }
        return 0u;
    }
    if (len >= 4u && to_upper_ascii(tok[0]) == (uint8_t)'L' &&
        to_upper_ascii(tok[1]) == (uint8_t)'P' &&
        to_upper_ascii(tok[2]) == (uint8_t)'T') {
        uint32_t num = 0u;
        if (parse_u32(tok + 3u, len - 3u, &num) && num >= 1u && num <= LAST_LPT) {
            *out_type = DEVICE_TYPE_LPT;
            *out_num = num;
            return 1u;
        }
        return 0u;
    }
    return 0u;
}

WASM_EXPORT uint32_t mode_classify_device(uint32_t len) {
    if (len > MODE_INPUT_CAP) {
        return MODE_INVALID;
    }
    uint32_t i = 0u;
    while (i < len && is_space(g_input_buf[i])) {
        i++;
    }
    uint32_t start = i;
    while (i < len && !is_space(g_input_buf[i])) {
        i++;
    }
    uint32_t dtype = 0u;
    uint32_t dnum = 0u;
    if (i == start) {
        g_device_type = DEVICE_TYPE_ALL;
        g_device_number = ALL_DEVICES;
        return DEVICE_TYPE_ALL;
    }
    if (!classify_device_token(g_input_buf + start, i - start, &dtype, &dnum)) {
        return MODE_INVALID;
    }
    g_device_type = dtype;
    g_device_number = dnum;
    return dtype;
}

static uint32_t is_status_switch(const uint8_t *s, uint32_t len) {
    uint32_t adv = 0u;
    if (str_prefix_ci(s, len, "/STA", &adv)) {
        return 1u;
    }
    return 0u;
}

static uint32_t next_token(const uint8_t *buf, uint32_t len, uint32_t *pos,
                           uint32_t *out_start, uint32_t *out_len) {
    uint32_t p = *pos;
    while (p < len && is_space(buf[p])) {
        p++;
    }
    if (p >= len) {
        *pos = p;
        return 0u;
    }
    uint32_t s = p;
    while (p < len && !is_space(buf[p])) {
        p++;
    }
    *out_start = s;
    *out_len = p - s;
    *pos = p;
    return 1u;
}

/* Legacy positional COM syntax from argument.cxx: baud[,parity[,data[,stop[,x|p]]]] */
static uint32_t parse_com_positional(const uint8_t *s, uint32_t len) {
    uint32_t p = 0u;
    uint32_t field = 0u;

    /* Default handshaking for positional syntax (argument.cxx) */
    g_com_flags |= COM_SET_XON | COM_SET_ODSR | COM_SET_OCTS |
                   COM_SET_DTR_CONTROL | COM_SET_RTS_CONTROL;
    g_com_xon = 0u;
    g_com_odsr = 0u;
    g_com_octs = 0u;
    g_com_dtr = DTR_ENABLE;
    g_com_rts = RTS_ENABLE;

    while (p <= len) {
        uint32_t start = p;
        while (p < len && s[p] != (uint8_t)',') {
            p++;
        }
        uint32_t flen = p - start;
        const uint8_t *fp = s + start;

        if (field == 0u) {
            uint32_t val = 0u;
            if (!parse_u32(fp, flen, &val)) {
                return MODE_ERR_INVALID_BAUD;
            }
            g_com_baud = mode_convert_baud(val);
            g_com_flags |= COM_SET_BAUD;
        } else if (field == 1u) {
            if (flen == 1u) {
                uint32_t par = mode_convert_parity(fp[0]);
                if (par == MODE_INVALID) {
                    return MODE_ERR_INVALID_PARITY;
                }
                g_com_parity = par;
                g_com_flags |= COM_SET_PARITY;
            } else if (flen > 1u) {
                return MODE_ERR_INVALID_PARITY;
            }
        } else if (field == 2u) {
            if (flen > 0u) {
                uint32_t val = 0u;
                if (!parse_u32(fp, flen, &val)) {
                    return MODE_ERR_INVALID_DATA;
                }
                uint32_t bits = mode_convert_data_bits(val);
                if (bits == MODE_INVALID) {
                    return MODE_ERR_INVALID_DATA;
                }
                g_com_data_bits = bits;
                g_com_flags |= COM_SET_DATA_BITS;
            }
        } else if (field == 3u) {
            if (flen > 0u) {
                if (str_eq_ci(fp, flen, "1.5")) {
                    g_com_stop_bits = COMM_STOPBITS_15;
                    g_com_flags |= COM_SET_STOP_BITS;
                } else {
                    uint32_t val = 0u;
                    if (!parse_u32(fp, flen, &val)) {
                        return MODE_ERR_INVALID_STOP;
                    }
                    uint32_t sb = mode_convert_stop_bits(val);
                    if (sb == MODE_INVALID) {
                        return MODE_ERR_INVALID_STOP;
                    }
                    g_com_stop_bits = sb;
                    g_com_flags |= COM_SET_STOP_BITS;
                }
            }
        } else if (field == 4u) {
            if (flen == 1u && to_upper_ascii(fp[0]) == (uint8_t)'X') {
                g_com_xon = 1u;
                g_com_odsr = 0u;
                g_com_octs = 0u;
                g_com_dtr = DTR_ENABLE;
                g_com_rts = RTS_ENABLE;
            } else if (flen == 1u && to_upper_ascii(fp[0]) == (uint8_t)'P') {
                g_com_xon = 0u;
                g_com_odsr = 1u;
                g_com_octs = 1u;
                g_com_dtr = DTR_HANDSHAKE;
                g_com_rts = RTS_HANDSHAKE;
            } else if (flen > 0u) {
                return MODE_ERR_INVALID_PARAM;
            }
        } else if (flen > 0u) {
            return MODE_ERR_INVALID_PARAM;
        }

        if (p == len) {
            break;
        }
        p++;
        field++;
    }
    return MODE_OK;
}

static uint32_t parse_com_tagged(const uint8_t *buf, uint32_t len, uint32_t pos) {
    uint32_t ts = 0u, tl = 0u;
    while (next_token(buf, len, &pos, &ts, &tl)) {
        const uint8_t *tok = buf + ts;
        uint32_t adv = 0u;
        uint32_t val = 0u;

        if (str_prefix_ci(tok, tl, "BAUD=", &adv)) {
            if (!parse_u32(tok + adv, tl - adv, &val)) {
                return MODE_ERR_INVALID_BAUD;
            }
            g_com_baud = mode_convert_baud(val);
            g_com_flags |= COM_SET_BAUD;
        } else if (str_prefix_ci(tok, tl, "PARITY=", &adv)) {
            if (tl - adv != 1u) {
                return MODE_ERR_INVALID_PARITY;
            }
            val = mode_convert_parity(tok[adv]);
            if (val == MODE_INVALID) {
                return MODE_ERR_INVALID_PARITY;
            }
            g_com_parity = val;
            g_com_flags |= COM_SET_PARITY;
        } else if (str_prefix_ci(tok, tl, "DATA=", &adv)) {
            if (!parse_u32(tok + adv, tl - adv, &val)) {
                return MODE_ERR_INVALID_DATA;
            }
            val = mode_convert_data_bits(val);
            if (val == MODE_INVALID) {
                return MODE_ERR_INVALID_DATA;
            }
            g_com_data_bits = val;
            g_com_flags |= COM_SET_DATA_BITS;
        } else if (str_prefix_ci(tok, tl, "STOP=", &adv)) {
            if (str_eq_ci(tok + adv, tl - adv, "1.5")) {
                g_com_stop_bits = COMM_STOPBITS_15;
                g_com_flags |= COM_SET_STOP_BITS;
            } else {
                if (!parse_u32(tok + adv, tl - adv, &val)) {
                    return MODE_ERR_INVALID_STOP;
                }
                val = mode_convert_stop_bits(val);
                if (val == MODE_INVALID) {
                    return MODE_ERR_INVALID_STOP;
                }
                g_com_stop_bits = val;
                g_com_flags |= COM_SET_STOP_BITS;
            }
        } else if (str_prefix_ci(tok, tl, "RETRY=", &adv)) {
            if (tl - adv != 1u || !is_alpha(tok[adv])) {
                return MODE_ERR_INVALID_PARAM;
            }
            g_com_retry = (uint32_t)to_upper_ascii(tok[adv]);
            g_com_flags |= COM_SET_RETRY;
        } else if (str_prefix_ci(tok, tl, "TO=", &adv)) {
            /* argument.cxx: TO=ON sets TimeOut=FALSE (finite); TO=OFF sets TimeOut=TRUE (infinite) */
            if (!parse_on_off(tok + adv, tl - adv, &val)) {
                return MODE_ERR_INVALID_PARAM;
            }
            g_com_timeout = val ? 0u : 1u;
            g_com_flags |= COM_SET_TIMEOUT;
        } else if (str_prefix_ci(tok, tl, "XON=", &adv)) {
            if (!parse_on_off(tok + adv, tl - adv, &val)) {
                return MODE_ERR_INVALID_PARAM;
            }
            g_com_xon = val;
            g_com_flags |= COM_SET_XON;
        } else if (str_prefix_ci(tok, tl, "ODSR=", &adv)) {
            if (!parse_on_off(tok + adv, tl - adv, &val)) {
                return MODE_ERR_INVALID_PARAM;
            }
            g_com_odsr = val;
            g_com_flags |= COM_SET_ODSR;
        } else if (str_prefix_ci(tok, tl, "IDSR=", &adv)) {
            if (!parse_on_off(tok + adv, tl - adv, &val)) {
                return MODE_ERR_INVALID_PARAM;
            }
            g_com_idsr = val;
            g_com_flags |= COM_SET_IDSR;
        } else if (str_prefix_ci(tok, tl, "OCTS=", &adv)) {
            if (!parse_on_off(tok + adv, tl - adv, &val)) {
                return MODE_ERR_INVALID_PARAM;
            }
            g_com_octs = val;
            g_com_flags |= COM_SET_OCTS;
        } else if (str_prefix_ci(tok, tl, "DTR=", &adv)) {
            val = convert_dtr_bytes(tok + adv, tl - adv);
            if (val == MODE_INVALID) {
                return MODE_ERR_INVALID_DTR;
            }
            g_com_dtr = val;
            g_com_flags |= COM_SET_DTR_CONTROL;
        } else if (str_prefix_ci(tok, tl, "RTS=", &adv)) {
            val = convert_rts_bytes(tok + adv, tl - adv);
            if (val == MODE_INVALID) {
                return MODE_ERR_INVALID_RTS;
            }
            g_com_rts = val;
            g_com_flags |= COM_SET_RTS_CONTROL;
        } else {
            return MODE_ERR_INVALID_PARAM;
        }
    }
    return MODE_OK;
}

static uint32_t parse_con_args(const uint8_t *buf, uint32_t len, uint32_t pos) {
    uint32_t ts = 0u, tl = 0u;
    uint32_t saved_pos = pos;
    if (!next_token(buf, len, &pos, &ts, &tl)) {
        g_request_type = REQUEST_TYPE_STATUS;
        g_stat_status_cmds++;
        return MODE_OK;
    }

    const uint8_t *first = buf + ts;
    uint32_t adv = 0u;

    if (is_status_switch(first, tl)) {
        g_request_type = REQUEST_TYPE_STATUS;
        g_stat_status_cmds++;
        return MODE_OK;
    }

    if (str_prefix_ci(first, tl, "COLS=", &adv) ||
        str_prefix_ci(first, tl, "LINES=", &adv)) {
        g_request_type = REQUEST_TYPE_CON_SET_ROWCOL;
        pos = saved_pos;
        while (next_token(buf, len, &pos, &ts, &tl)) {
            const uint8_t *tok = buf + ts;
            uint32_t val = 0u;
            if (str_prefix_ci(tok, tl, "COLS=", &adv)) {
                if (!parse_u32(tok + adv, tl - adv, &val) ||
                    val == 0u || val > CON_MAX_SCREEN_DIM) {
                    return MODE_ERR_INVALID_SCREEN;
                }
                g_con_cols = val;
                g_con_flags |= CON_SET_COL;
            } else if (str_prefix_ci(tok, tl, "LINES=", &adv)) {
                if (!parse_u32(tok + adv, tl - adv, &val) ||
                    val == 0u || val > CON_MAX_SCREEN_DIM) {
                    return MODE_ERR_INVALID_SCREEN;
                }
                g_con_lines = val;
                g_con_flags |= CON_SET_LINES;
            } else {
                return MODE_ERR_INVALID_PARAM;
            }
        }
        return MODE_OK;
    }

    if (str_prefix_ci(first, tl, "RATE=", &adv) ||
        str_prefix_ci(first, tl, "DELAY=", &adv)) {
        g_request_type = REQUEST_TYPE_CON_SET_TYPEMATIC;
        pos = saved_pos;
        while (next_token(buf, len, &pos, &ts, &tl)) {
            const uint8_t *tok = buf + ts;
            uint32_t val = 0u;
            if (str_prefix_ci(tok, tl, "RATE=", &adv)) {
                if (!parse_u32(tok + adv, tl - adv, &val) || val > CON_MAX_KB_SPEED) {
                    return MODE_ERR_INVALID_RATE;
                }
                g_con_rate = val;
                g_con_flags |= CON_SET_RATE;
            } else if (str_prefix_ci(tok, tl, "DELAY=", &adv)) {
                if (!parse_u32(tok + adv, tl - adv, &val) || val > CON_MAX_KB_DELAY) {
                    return MODE_ERR_INVALID_DELAY;
                }
                g_con_delay = val;
                g_con_flags |= CON_SET_DELAY;
            } else {
                return MODE_ERR_INVALID_PARAM;
            }
        }
        return MODE_OK;
    }

    if (str_eq_ci(first, tl, "CP") || str_eq_ci(first, tl, "CODEPAGE")) {
        if (!next_token(buf, len, &pos, &ts, &tl)) {
            g_request_type = REQUEST_TYPE_CODEPAGE_STATUS;
            g_stat_status_cmds++;
            return MODE_OK;
        }
        const uint8_t *sub = buf + ts;
        if (is_status_switch(sub, tl)) {
            g_request_type = REQUEST_TYPE_CODEPAGE_STATUS;
            g_stat_status_cmds++;
            return MODE_OK;
        }
        if (str_prefix_ci(sub, tl, "SELECT=", &adv) ||
            str_prefix_ci(sub, tl, "SEL=", &adv)) {
            uint32_t cp = 0u;
            if (!parse_u32(sub + adv, tl - adv, &cp) || cp == 0u) {
                return MODE_ERR_INVALID_CODEPAGE;
            }
            g_con_codepage = cp;
            g_con_flags |= CON_SET_CODEPAGE;
            g_request_type = REQUEST_TYPE_CODEPAGE_SELECT;
            return MODE_OK;
        }
        if (str_prefix_ci(sub, tl, "PREPARE=", &adv) ||
            str_prefix_ci(sub, tl, "PREP=", &adv)) {
            g_request_type = REQUEST_TYPE_CODEPAGE_PREPARE;
            return MODE_OK;
        }
        if (str_eq_ci(sub, tl, "REFRESH") || str_eq_ci(sub, tl, "REF")) {
            g_request_type = REQUEST_TYPE_CODEPAGE_REFRESH;
            return MODE_OK;
        }
        return MODE_ERR_INVALID_PARAM;
    }

    return MODE_ERR_INVALID_PARAM;
}

static uint32_t parse_lpt_args(const uint8_t *buf, uint32_t len, uint32_t pos) {
    uint32_t ts = 0u, tl = 0u;
    uint32_t saved_pos = pos;
    if (!next_token(buf, len, &pos, &ts, &tl)) {
        g_request_type = REQUEST_TYPE_STATUS;
        g_stat_status_cmds++;
        return MODE_OK;
    }
    if (is_status_switch(buf + ts, tl)) {
        g_request_type = REQUEST_TYPE_STATUS;
        g_stat_status_cmds++;
        return MODE_OK;
    }

    g_request_type = REQUEST_TYPE_LPT_SETUP;
    pos = saved_pos;
    while (next_token(buf, len, &pos, &ts, &tl)) {
        const uint8_t *tok = buf + ts;
        uint32_t adv = 0u;
        uint32_t val = 0u;
        if (str_prefix_ci(tok, tl, "COLS=", &adv)) {
            if (!parse_u32(tok + adv, tl - adv, &val) || val == 0u) {
                return MODE_ERR_INVALID_PARAM;
            }
            g_lpt_cols = val;
            g_lpt_flags |= LPT_SET_COL;
        } else if (str_prefix_ci(tok, tl, "LINES=", &adv)) {
            if (!parse_u32(tok + adv, tl - adv, &val) || val == 0u) {
                return MODE_ERR_INVALID_PARAM;
            }
            g_lpt_lines = val;
            g_lpt_flags |= LPT_SET_LINES;
        } else if (str_prefix_ci(tok, tl, "RETRY=", &adv)) {
            if (tl - adv != 1u || !is_alpha(tok[adv])) {
                return MODE_ERR_INVALID_PARAM;
            }
            g_lpt_retry = (uint32_t)to_upper_ascii(tok[adv]);
            g_lpt_flags |= LPT_SET_RETRY;
        } else {
            return MODE_ERR_INVALID_PARAM;
        }
    }
    return MODE_OK;
}

WASM_EXPORT uint32_t mode_parse_command(uint32_t len) {
    reset_parsed_state();
    if (len > MODE_INPUT_CAP) {
        g_last_error = MODE_ERR_TOO_LONG;
        g_stat_parsed_err++;
        return g_last_error;
    }

    uint32_t pos = 0u;
    uint32_t ts = 0u, tl = 0u;
    if (!next_token(g_input_buf, len, &pos, &ts, &tl)) {
        g_device_type = DEVICE_TYPE_ALL;
        g_device_number = ALL_DEVICES;
        g_request_type = REQUEST_TYPE_STATUS;
        g_stat_status_cmds++;
        g_stat_parsed_ok++;
        return MODE_OK;
    }

    /* Skip leading "MODE" command verb if provided */
    if (str_eq_ci(g_input_buf + ts, tl, "MODE")) {
        if (!next_token(g_input_buf, len, &pos, &ts, &tl)) {
            g_device_type = DEVICE_TYPE_ALL;
            g_device_number = ALL_DEVICES;
            g_request_type = REQUEST_TYPE_STATUS;
            g_stat_status_cmds++;
            g_stat_parsed_ok++;
            return MODE_OK;
        }
    }

    if (is_status_switch(g_input_buf + ts, tl)) {
        g_device_type = DEVICE_TYPE_ALL;
        g_device_number = ALL_DEVICES;
        g_request_type = REQUEST_TYPE_STATUS;
        g_stat_status_cmds++;
        g_stat_parsed_ok++;
        return MODE_OK;
    }

    uint32_t dtype = 0u;
    uint32_t dnum = 0u;
    if (!classify_device_token(g_input_buf + ts, tl, &dtype, &dnum)) {
        g_last_error = MODE_ERR_INVALID_DEVICE;
        g_stat_parsed_err++;
        return g_last_error;
    }

    g_device_type = dtype;
    g_device_number = dnum;

    uint32_t err = MODE_OK;
    if (dtype == DEVICE_TYPE_COM) {
        g_stat_com_cmds++;
        uint32_t saved_pos = pos;
        if (!next_token(g_input_buf, len, &pos, &ts, &tl)) {
            g_request_type = REQUEST_TYPE_STATUS;
            g_stat_status_cmds++;
        } else if (is_status_switch(g_input_buf + ts, tl)) {
            g_request_type = REQUEST_TYPE_STATUS;
            g_stat_status_cmds++;
        } else if (is_digit(g_input_buf[ts])) {
            g_request_type = REQUEST_TYPE_COM_SET;
            err = parse_com_positional(g_input_buf + ts, tl);
        } else {
            g_request_type = REQUEST_TYPE_COM_SET;
            err = parse_com_tagged(g_input_buf, len, saved_pos);
        }
    } else if (dtype == DEVICE_TYPE_CON) {
        g_stat_con_cmds++;
        err = parse_con_args(g_input_buf, len, pos);
    } else if (dtype == DEVICE_TYPE_LPT) {
        g_stat_lpt_cmds++;
        err = parse_lpt_args(g_input_buf, len, pos);
    }

    g_last_error = err;
    if (err == MODE_OK) {
        g_stat_parsed_ok++;
    } else {
        g_stat_parsed_err++;
    }
    return err;
}

/* Header getters */
WASM_EXPORT uint32_t mode_get_device_type(void) { return g_device_type; }
WASM_EXPORT uint32_t mode_get_device_number(void) { return g_device_number; }
WASM_EXPORT uint32_t mode_get_request_type(void) { return g_request_type; }
WASM_EXPORT uint32_t mode_get_last_error(void) { return g_last_error; }

/* COM getters */
WASM_EXPORT uint32_t mode_get_com_flags(void) { return g_com_flags; }
WASM_EXPORT uint32_t mode_get_com_baud(void) { return g_com_baud; }
WASM_EXPORT uint32_t mode_get_com_data_bits(void) { return g_com_data_bits; }
WASM_EXPORT uint32_t mode_get_com_stop_bits(void) { return g_com_stop_bits; }
WASM_EXPORT uint32_t mode_get_com_parity(void) { return g_com_parity; }
WASM_EXPORT uint32_t mode_get_com_retry(void) { return g_com_retry; }
WASM_EXPORT uint32_t mode_get_com_timeout(void) { return g_com_timeout; }
WASM_EXPORT uint32_t mode_get_com_xon(void) { return g_com_xon; }
WASM_EXPORT uint32_t mode_get_com_odsr(void) { return g_com_odsr; }
WASM_EXPORT uint32_t mode_get_com_idsr(void) { return g_com_idsr; }
WASM_EXPORT uint32_t mode_get_com_octs(void) { return g_com_octs; }
WASM_EXPORT uint32_t mode_get_com_dtr(void) { return g_com_dtr; }
WASM_EXPORT uint32_t mode_get_com_rts(void) { return g_com_rts; }
WASM_EXPORT uint32_t mode_get_com_defaults_applied(void) { return g_com_defaults_applied; }

/* CON getters */
WASM_EXPORT uint32_t mode_get_con_flags(void) { return g_con_flags; }
WASM_EXPORT uint32_t mode_get_con_cols(void) { return g_con_cols; }
WASM_EXPORT uint32_t mode_get_con_lines(void) { return g_con_lines; }
WASM_EXPORT uint32_t mode_get_con_rate(void) { return g_con_rate; }
WASM_EXPORT uint32_t mode_get_con_delay(void) { return g_con_delay; }
WASM_EXPORT uint32_t mode_get_con_codepage(void) { return g_con_codepage; }

/* LPT getters */
WASM_EXPORT uint32_t mode_get_lpt_flags(void) { return g_lpt_flags; }
WASM_EXPORT uint32_t mode_get_lpt_cols(void) { return g_lpt_cols; }
WASM_EXPORT uint32_t mode_get_lpt_lines(void) { return g_lpt_lines; }
WASM_EXPORT uint32_t mode_get_lpt_retry(void) { return g_lpt_retry; }

/* Stats getters */
WASM_EXPORT uint32_t mode_get_stat_parsed_ok(void) { return g_stat_parsed_ok; }
WASM_EXPORT uint32_t mode_get_stat_parsed_err(void) { return g_stat_parsed_err; }
WASM_EXPORT uint32_t mode_get_stat_com_cmds(void) { return g_stat_com_cmds; }
WASM_EXPORT uint32_t mode_get_stat_con_cmds(void) { return g_stat_con_cmds; }
WASM_EXPORT uint32_t mode_get_stat_lpt_cmds(void) { return g_stat_lpt_cmds; }
WASM_EXPORT uint32_t mode_get_stat_status_cmds(void) { return g_stat_status_cmds; }
