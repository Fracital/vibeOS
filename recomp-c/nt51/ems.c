/*
 * NT 5.1 Headless EMS Special Administration Console (SAC) helpers.
 * Standalone freestanding C -> WASM module (zero imports, no libc).
 *
 * Verified NT 5.1 source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 * - base/headless/ems/sac/saccommunicator/saccommunicator.h
 *     BUF_LEN (512), s_vctrCommPorts ("COM1", "COM2"),
 *     SacCommand default timeout (5000 ms), PagingOff helper.
 * - base/headless/ems/sac/saccommunicator/saccommunicator.cpp
 *     "SAC>" prompt scan, "p\r" paging toggle, "OFF" response check.
 * - base/headless/ems/sac/sacrunner/sacrunner.cpp
 *     BUFFER_SIZE (1024), g_vConnectionParams ("COM1", "9600", "8", "0", "1"),
 *     script line comment/repeat (:N) parser, "Paging Off\r" special command,
 *     WriteBvtLog status enum (NOCONFIG=0, PASS=1, FAIL=2, ratioPassLimit=0.5).
 * - base/headless/ems/sac/sacrunner/test.sac
 *     Sample commands: PagingOff, p :30, r 1020 10 :10, l, r.
 * - base/published/hdlsterm.w
 *     HEADLESS_LOG_* (0x01..0x15), HEADLESS_TERM_DEFAULT_BKGD_COLOR (40),
 *     HEADLESS_TERM_DEFAULT_TEXT_COLOR (37), HEADLESS_SCREEN_HEIGHT (24),
 *     HEADLESS_CMD enum (1..22).
 * - base/published/hdlsblk.w
 *     HEADLESS_LOADER_BLOCK fields and TerminalType values:
 *     0=VT100, 1=VT100+, 2=VT-UTF8, 3=PC ANSI.
 */

#include <stdint.h>

#define EMS_EXPORT __attribute__((visibility("default")))

/* Constants from saccommunicator.h and sacrunner.cpp */
#define EMS_SAC_BUF_LEN         512u
#define EMS_SAC_SCRIPT_BUF_SIZE 1024u
#define EMS_DEFAULT_TIMEOUT_MS  5000u
#define EMS_DEFAULT_PORT_NUM    1u
#define EMS_DEFAULT_BAUD_RATE   9600u
#define EMS_DEFAULT_DATA_BITS   8u
#define EMS_DEFAULT_PARITY      0u
#define EMS_DEFAULT_STOP_BITS   1u

/* Constants from base/published/hdlsterm.w */
#define EMS_HEADLESS_LOG_FIRST  0x01u
#define EMS_HEADLESS_LOG_LAST   0x15u
#define EMS_HEADLESS_CMD_FIRST  1u
#define EMS_HEADLESS_CMD_LAST   22u
#define EMS_TERM_DEFAULT_BG     40u
#define EMS_TERM_DEFAULT_FG     37u
#define EMS_SCREEN_WIDTH        80u
#define EMS_SCREEN_HEIGHT       24u

/* Terminal types from base/published/hdlsblk.w HEADLESS_LOADER_BLOCK */
#define EMS_TERM_VT100          0u
#define EMS_TERM_VT100_PLUS     1u
#define EMS_TERM_VT_UTF8        2u
#define EMS_TERM_PC_ANSI        3u

/* WriteBvtLog status values from sacrunner.cpp */
#define EMS_BVT_NOCONFIG        0u
#define EMS_BVT_PASS            1u
#define EMS_BVT_FAIL            2u

/* Channel table limits and state flags */
#define EMS_MAX_CHANNELS        16u
#define EMS_CH_TYPE_NONE        0u
#define EMS_CH_TYPE_RAW         1u
#define EMS_CH_TYPE_VTUTF8      2u
#define EMS_CH_TYPE_CMD         3u

#define EMS_CH_FLAG_IN_USE      0x0001u
#define EMS_CH_FLAG_ACTIVE      0x0002u
#define EMS_CH_FLAG_CLOSE_PEND  0x0004u
#define EMS_CH_FLAG_RAW         0x0008u
#define EMS_CH_FLAG_HAS_OUTPUT  0x0010u
#define EMS_CH_FLAG_HAS_INPUT   0x0020u
#define EMS_CH_FLAG_PAGING_OFF  0x0040u

/* SAC command IDs */
#define EMS_CMD_UNKNOWN         0u
#define EMS_CMD_HELP            1u
#define EMS_CMD_CH              2u
#define EMS_CMD_D               3u
#define EMS_CMD_F               4u
#define EMS_CMD_I               5u
#define EMS_CMD_K               6u
#define EMS_CMD_L               7u
#define EMS_CMD_M               8u
#define EMS_CMD_P               9u
#define EMS_CMD_R               10u
#define EMS_CMD_S               11u
#define EMS_CMD_T               12u
#define EMS_CMD_U               13u
#define EMS_CMD_CMD             14u
#define EMS_CMD_PAGING_OFF      15u
#define EMS_CMD_RESTART         16u
#define EMS_CMD_SHUTDOWN        17u
#define EMS_CMD_CRASHDUMP       18u
#define EMS_CMD_LOCK            19u
#define EMS_CMD_ID              20u

/* Script line parse result codes */
#define EMS_SCRIPT_SKIP         0u
#define EMS_SCRIPT_COMMAND      1u
#define EMS_SCRIPT_PAGING_OFF   2u
#define EMS_SCRIPT_ERR_EMPTY    3u

/* VT100 / UTF-8 parser states */
#define EMS_VT_STATE_GROUND     0u
#define EMS_VT_STATE_ESC        1u
#define EMS_VT_STATE_CSI        2u
#define EMS_VT_STATE_OSC        3u
#define EMS_VT_STATE_UTF8       4u
#define EMS_VT_MAX_PARAMS       4u

/* Shared static buffers (kept off the 64 KiB wasm stack) */
#define EMS_IO_BUF_SIZE         1024u
static uint8_t g_io_buf[EMS_IO_BUF_SIZE];
static uint8_t g_out_buf[EMS_IO_BUF_SIZE];

/* Headless loader COM configuration state */
typedef struct {
    uint32_t port_number;
    uint32_t baud_rate;
    uint32_t data_bits;
    uint32_t parity;
    uint32_t stop_bits;
    uint32_t terminal_type;
    uint32_t timeout_ms;
    uint32_t paging_off;
} EmsConfig;

typedef struct {
    uint32_t flags;
    uint32_t ch_type;
    uint32_t tx_bytes;
    uint32_t rx_bytes;
    uint32_t seq;
} EmsChannel;

typedef struct {
    uint32_t state;
    uint32_t row;
    uint32_t col;
    uint32_t fg;
    uint32_t bg;
    uint32_t inverse;
    uint32_t last_cmd;
    uint32_t param_count;
    uint32_t params[EMS_VT_MAX_PARAMS];
    uint32_t utf8_cp;
    uint32_t utf8_rem;
    uint32_t utf8_min;
    uint32_t utf8_errors;
} EmsVtParser;

typedef struct {
    uint32_t commands;
    uint32_t vt_bytes;
    uint32_t csi_seqs;
    uint32_t utf8_chars;
    uint32_t channel_ops;
    uint32_t script_lines;
    uint32_t prompt_hits;
    uint32_t paging_toggles;
} EmsStats;

static EmsConfig g_cfg;
static EmsChannel g_channels[EMS_MAX_CHANNELS];
static uint32_t g_active_channel;
static uint32_t g_channel_seq;
static EmsVtParser g_vt;
static EmsStats g_stats;

/* Explicit byte loops prevent clang from lowering zeroing to memset. */
static void ems_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint8_t ems_to_lower(uint8_t c) {
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(c + ('a' - 'A'));
    }
    return c;
}

static uint32_t ems_is_space(uint8_t c) {
    return (c == ' ' || c == '\t');
}

static uint32_t ems_is_digit(uint8_t c) {
    return (c >= '0' && c <= '9');
}

static uint32_t ems_streq_ci_lit(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (ems_to_lower(s[i]) != ems_to_lower((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len) ? 1u : 0u;
}

static uint32_t ems_clamp_u32(uint32_t v, uint32_t lo, uint32_t hi) {
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}

static void ems_reset_channels(void) {
    uint32_t i;
    for (i = 0u; i < EMS_MAX_CHANNELS; i++) {
        g_channels[i].flags = 0u;
        g_channels[i].ch_type = EMS_CH_TYPE_NONE;
        g_channels[i].tx_bytes = 0u;
        g_channels[i].rx_bytes = 0u;
        g_channels[i].seq = 0u;
    }
    /* Slot 0 is the built-in SAC console channel. */
    g_channels[0].flags = EMS_CH_FLAG_IN_USE | EMS_CH_FLAG_ACTIVE;
    g_channels[0].ch_type = EMS_CH_TYPE_VTUTF8;
    g_channels[0].seq = 1u;
    g_active_channel = 0u;
    g_channel_seq = 1u;
}

static void ems_vt_reset_params(void) {
    uint32_t i;
    g_vt.param_count = 0u;
    for (i = 0u; i < EMS_VT_MAX_PARAMS; i++) {
        g_vt.params[i] = 0u;
    }
}

EMS_EXPORT uint32_t ems_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

EMS_EXPORT uint32_t ems_out_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

EMS_EXPORT uint32_t ems_buf_size(void) {
    return EMS_IO_BUF_SIZE;
}

EMS_EXPORT void ems_vt_reset(void) {
    g_vt.state = EMS_VT_STATE_GROUND;
    g_vt.row = 0u;
    g_vt.col = 0u;
    g_vt.fg = EMS_TERM_DEFAULT_FG;
    g_vt.bg = EMS_TERM_DEFAULT_BG;
    g_vt.inverse = 0u;
    g_vt.last_cmd = 0u;
    ems_vt_reset_params();
    g_vt.utf8_cp = 0u;
    g_vt.utf8_rem = 0u;
    g_vt.utf8_min = 0u;
    g_vt.utf8_errors = 0u;
}

EMS_EXPORT void ems_stats_reset(void) {
    g_stats.commands = 0u;
    g_stats.vt_bytes = 0u;
    g_stats.csi_seqs = 0u;
    g_stats.utf8_chars = 0u;
    g_stats.channel_ops = 0u;
    g_stats.script_lines = 0u;
    g_stats.prompt_hits = 0u;
    g_stats.paging_toggles = 0u;
}

EMS_EXPORT void ems_reset(void) {
    g_cfg.port_number = EMS_DEFAULT_PORT_NUM;
    g_cfg.baud_rate = EMS_DEFAULT_BAUD_RATE;
    g_cfg.data_bits = EMS_DEFAULT_DATA_BITS;
    g_cfg.parity = EMS_DEFAULT_PARITY;
    g_cfg.stop_bits = EMS_DEFAULT_STOP_BITS;
    g_cfg.terminal_type = EMS_TERM_VT100;
    g_cfg.timeout_ms = EMS_DEFAULT_TIMEOUT_MS;
    g_cfg.paging_off = 0u;
    ems_zero_bytes(g_io_buf, EMS_IO_BUF_SIZE);
    ems_zero_bytes(g_out_buf, EMS_IO_BUF_SIZE);
    ems_reset_channels();
    ems_vt_reset();
    ems_stats_reset();
}

/* COM / HEADLESS_LOADER_BLOCK configuration helpers */
EMS_EXPORT uint32_t ems_set_com_params(uint32_t port_num, uint32_t baud, uint32_t data_bits,
                                       uint32_t parity, uint32_t stop_bits) {
    if (port_num < 1u || port_num > 4u) {
        return 0u;
    }
    if (baud == 0u || baud > 115200u) {
        return 0u;
    }
    if (data_bits < 5u || data_bits > 8u) {
        return 0u;
    }
    if (parity > 4u || stop_bits > 2u) {
        return 0u;
    }
    g_cfg.port_number = port_num;
    g_cfg.baud_rate = baud;
    g_cfg.data_bits = data_bits;
    g_cfg.parity = parity;
    g_cfg.stop_bits = stop_bits;
    return 1u;
}

EMS_EXPORT uint32_t ems_get_port_number(void) { return g_cfg.port_number; }
EMS_EXPORT uint32_t ems_get_baud_rate(void) { return g_cfg.baud_rate; }
EMS_EXPORT uint32_t ems_get_data_bits(void) { return g_cfg.data_bits; }
EMS_EXPORT uint32_t ems_get_parity(void) { return g_cfg.parity; }
EMS_EXPORT uint32_t ems_get_stop_bits(void) { return g_cfg.stop_bits; }
EMS_EXPORT uint32_t ems_get_terminal_type(void) { return g_cfg.terminal_type; }

EMS_EXPORT uint32_t ems_set_terminal_type(uint32_t term_type) {
    if (term_type > EMS_TERM_PC_ANSI) {
        return 0u;
    }
    g_cfg.terminal_type = term_type;
    return 1u;
}

EMS_EXPORT uint32_t ems_toggle_paging(void) {
    g_cfg.paging_off = g_cfg.paging_off ? 0u : 1u;
    if (g_cfg.paging_off) {
        g_channels[0].flags |= EMS_CH_FLAG_PAGING_OFF;
    } else {
        g_channels[0].flags &= ~EMS_CH_FLAG_PAGING_OFF;
    }
    g_stats.paging_toggles++;
    return g_cfg.paging_off;
}

/* Parse sacrunner.cpp -C style string: "COM1, 9600, 8, 0, 1" from g_io_buf */
static uint32_t ems_parse_u32_slice(const uint8_t *buf, uint32_t start, uint32_t end,
                                    uint32_t *out) {
    uint32_t i = start;
    uint32_t val = 0u;
    uint32_t saw_digit = 0u;
    while (i < end && ems_is_space(buf[i])) {
        i++;
    }
    while (i < end && ems_is_digit(buf[i])) {
        uint32_t d = (uint32_t)(buf[i] - '0');
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0u;
        }
        val = val * 10u + d;
        saw_digit = 1u;
        i++;
    }
    if (!saw_digit) {
        return 0u;
    }
    *out = val;
    return 1u;
}

EMS_EXPORT uint32_t ems_parse_conn_params(uint32_t len) {
    uint32_t fields[5];
    uint32_t field_idx = 0u;
    uint32_t start = 0u;
    uint32_t i;

    if (len > EMS_IO_BUF_SIZE) {
        len = EMS_IO_BUF_SIZE;
    }
    for (i = 0u; i <= len && field_idx < 5u; i++) {
        if (i == len || g_io_buf[i] == ',') {
            uint32_t s = start;
            uint32_t e = i;
            while (s < e && ems_is_space(g_io_buf[s])) {
                s++;
            }
            while (e > s && ems_is_space(g_io_buf[e - 1u])) {
                e--;
            }
            if (field_idx == 0u) {
                /* s_vctrCommPorts: "COM1", "COM2" (also accepts COM3/COM4) */
                if ((e - s) == 4u &&
                    ems_to_lower(g_io_buf[s]) == 'c' &&
                    ems_to_lower(g_io_buf[s + 1u]) == 'o' &&
                    ems_to_lower(g_io_buf[s + 2u]) == 'm' &&
                    ems_is_digit(g_io_buf[s + 3u])) {
                    fields[0] = (uint32_t)(g_io_buf[s + 3u] - '0');
                } else {
                    return 0u;
                }
            } else {
                if (!ems_parse_u32_slice(g_io_buf, s, e, &fields[field_idx])) {
                    return 0u;
                }
            }
            field_idx++;
            start = i + 1u;
        }
    }
    if (field_idx != 5u) {
        return 0u;
    }
    return ems_set_com_params(fields[0], fields[1], fields[2], fields[3], fields[4]);
}

/* SAC channel table management */
EMS_EXPORT uint32_t ems_channel_open(uint32_t ch_type) {
    uint32_t i;
    if (ch_type == EMS_CH_TYPE_NONE || ch_type > EMS_CH_TYPE_CMD) {
        return 0xFFFFFFFFu;
    }
    for (i = 1u; i < EMS_MAX_CHANNELS; i++) {
        if ((g_channels[i].flags & EMS_CH_FLAG_IN_USE) == 0u) {
            g_channel_seq++;
            g_channels[i].flags = EMS_CH_FLAG_IN_USE;
            if (ch_type == EMS_CH_TYPE_RAW) {
                g_channels[i].flags |= EMS_CH_FLAG_RAW;
            }
            g_channels[i].ch_type = ch_type;
            g_channels[i].tx_bytes = 0u;
            g_channels[i].rx_bytes = 0u;
            g_channels[i].seq = g_channel_seq;
            g_stats.channel_ops++;
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

EMS_EXPORT uint32_t ems_channel_close(uint32_t id) {
    if (id == 0u || id >= EMS_MAX_CHANNELS) {
        return 0u;
    }
    if ((g_channels[id].flags & EMS_CH_FLAG_IN_USE) == 0u) {
        return 0u;
    }
    g_channels[id].flags = 0u;
    g_channels[id].ch_type = EMS_CH_TYPE_NONE;
    g_channels[id].tx_bytes = 0u;
    g_channels[id].rx_bytes = 0u;
    g_channels[id].seq = 0u;
    if (g_active_channel == id) {
        g_channels[0].flags |= EMS_CH_FLAG_ACTIVE;
        g_active_channel = 0u;
    }
    g_stats.channel_ops++;
    return 1u;
}

EMS_EXPORT uint32_t ems_channel_switch(uint32_t id) {
    if (id >= EMS_MAX_CHANNELS) {
        return 0u;
    }
    if ((g_channels[id].flags & EMS_CH_FLAG_IN_USE) == 0u) {
        return 0u;
    }
    g_channels[g_active_channel].flags &= ~EMS_CH_FLAG_ACTIVE;
    g_channels[id].flags |= EMS_CH_FLAG_ACTIVE;
    g_active_channel = id;
    g_stats.channel_ops++;
    return 1u;
}

EMS_EXPORT uint32_t ems_channel_set_flag(uint32_t id, uint32_t mask) {
    if (id >= EMS_MAX_CHANNELS || (g_channels[id].flags & EMS_CH_FLAG_IN_USE) == 0u) {
        return 0u;
    }
    g_channels[id].flags |= (mask & 0x7Cu);
    return g_channels[id].flags;
}

EMS_EXPORT uint32_t ems_channel_clear_flag(uint32_t id, uint32_t mask) {
    if (id >= EMS_MAX_CHANNELS || (g_channels[id].flags & EMS_CH_FLAG_IN_USE) == 0u) {
        return 0u;
    }
    g_channels[id].flags &= ~(mask & 0x7Cu);
    return g_channels[id].flags;
}

EMS_EXPORT uint32_t ems_channel_get_flags(uint32_t id) {
    if (id >= EMS_MAX_CHANNELS) {
        return 0u;
    }
    return g_channels[id].flags;
}

EMS_EXPORT uint32_t ems_channel_get_type(uint32_t id) {
    if (id >= EMS_MAX_CHANNELS) {
        return EMS_CH_TYPE_NONE;
    }
    return g_channels[id].ch_type;
}

EMS_EXPORT uint32_t ems_channel_active_id(void) {
    return g_active_channel;
}

EMS_EXPORT uint32_t ems_channel_count_active(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < EMS_MAX_CHANNELS; i++) {
        if (g_channels[i].flags & EMS_CH_FLAG_IN_USE) {
            count++;
        }
    }
    return count;
}

EMS_EXPORT uint32_t ems_channel_record_io(uint32_t id, uint32_t tx_add, uint32_t rx_add) {
    if (id >= EMS_MAX_CHANNELS || (g_channels[id].flags & EMS_CH_FLAG_IN_USE) == 0u) {
        return 0u;
    }
    g_channels[id].tx_bytes += tx_add;
    g_channels[id].rx_bytes += rx_add;
    if (tx_add > 0u) {
        g_channels[id].flags |= EMS_CH_FLAG_HAS_OUTPUT;
    }
    if (rx_add > 0u) {
        g_channels[id].flags |= EMS_CH_FLAG_HAS_INPUT;
    }
    return 1u;
}

EMS_EXPORT uint32_t ems_channel_get_tx(uint32_t id) {
    return (id < EMS_MAX_CHANNELS) ? g_channels[id].tx_bytes : 0u;
}

EMS_EXPORT uint32_t ems_channel_get_rx(uint32_t id) {
    return (id < EMS_MAX_CHANNELS) ? g_channels[id].rx_bytes : 0u;
}

/* VT100 / UTF-8 escape-sequence parser (bounds follow hdlsterm.w) */
static void ems_vt_apply_sgr(void) {
    uint32_t i;
    uint32_t n = g_vt.param_count;
    if (n == 0u) {
        g_vt.fg = EMS_TERM_DEFAULT_FG;
        g_vt.bg = EMS_TERM_DEFAULT_BG;
        g_vt.inverse = 0u;
        return;
    }
    for (i = 0u; i < n; i++) {
        uint32_t p = g_vt.params[i];
        if (p == 0u) {
            g_vt.fg = EMS_TERM_DEFAULT_FG;
            g_vt.bg = EMS_TERM_DEFAULT_BG;
            g_vt.inverse = 0u;
        } else if (p == 7u) {
            g_vt.inverse = 1u;
        } else if (p == 27u) {
            g_vt.inverse = 0u;
        } else if (p >= 30u && p <= 37u) {
            g_vt.fg = p;
        } else if (p == 39u) {
            g_vt.fg = EMS_TERM_DEFAULT_FG;
        } else if (p >= 40u && p <= 47u) {
            g_vt.bg = p;
        } else if (p == 49u) {
            g_vt.bg = EMS_TERM_DEFAULT_BG;
        }
    }
}

static void ems_vt_apply_csi(uint32_t final_byte) {
    uint32_t p0 = (g_vt.param_count >= 1u) ? g_vt.params[0] : 0u;
    uint32_t p1 = (g_vt.param_count >= 2u) ? g_vt.params[1] : 0u;
    g_vt.last_cmd = final_byte;
    g_stats.csi_seqs++;

    if (final_byte == 'm') {
        ems_vt_apply_sgr();
    } else if (final_byte == 'H' || final_byte == 'f') {
        uint32_t r = (p0 == 0u) ? 0u : (p0 - 1u);
        uint32_t c = (p1 == 0u) ? 0u : (p1 - 1u);
        g_vt.row = ems_clamp_u32(r, 0u, EMS_SCREEN_HEIGHT - 1u);
        g_vt.col = ems_clamp_u32(c, 0u, EMS_SCREEN_WIDTH - 1u);
    } else if (final_byte == 'A') {
        uint32_t step = (p0 == 0u) ? 1u : p0;
        g_vt.row = (g_vt.row > step) ? (g_vt.row - step) : 0u;
    } else if (final_byte == 'B') {
        uint32_t step = (p0 == 0u) ? 1u : p0;
        g_vt.row = ems_clamp_u32(g_vt.row + step, 0u, EMS_SCREEN_HEIGHT - 1u);
    } else if (final_byte == 'C') {
        uint32_t step = (p0 == 0u) ? 1u : p0;
        g_vt.col = ems_clamp_u32(g_vt.col + step, 0u, EMS_SCREEN_WIDTH - 1u);
    } else if (final_byte == 'D') {
        uint32_t step = (p0 == 0u) ? 1u : p0;
        g_vt.col = (g_vt.col > step) ? (g_vt.col - step) : 0u;
    } else if (final_byte == 'J' && p0 == 2u) {
        g_vt.row = 0u;
        g_vt.col = 0u;
    }
}

EMS_EXPORT uint32_t ems_vt_feed_byte(uint32_t raw_byte) {
    uint32_t b = raw_byte & 0xFFu;
    g_stats.vt_bytes++;

    if (g_vt.state == EMS_VT_STATE_UTF8) {
        if ((b & 0xC0u) == 0x80u) {
            g_vt.utf8_cp = (g_vt.utf8_cp << 6u) | (b & 0x3Fu);
            g_vt.utf8_rem--;
            if (g_vt.utf8_rem == 0u) {
                if (g_vt.utf8_cp < g_vt.utf8_min ||
                    g_vt.utf8_cp > 0x10FFFFu ||
                    (g_vt.utf8_cp >= 0xD800u && g_vt.utf8_cp <= 0xDFFFu)) {
                    g_vt.utf8_errors++;
                } else {
                    g_stats.utf8_chars++;
                    g_vt.col = ems_clamp_u32(g_vt.col + 1u, 0u, EMS_SCREEN_WIDTH - 1u);
                }
                g_vt.state = EMS_VT_STATE_GROUND;
            }
            return g_vt.state;
        }
        g_vt.utf8_errors++;
        g_vt.state = EMS_VT_STATE_GROUND;
        /* Fall through to process current byte in GROUND state. */
    }

    if (g_vt.state == EMS_VT_STATE_GROUND) {
        if (b == 0x1Bu) {
            g_vt.state = EMS_VT_STATE_ESC;
        } else if (b == '\r') {
            g_vt.col = 0u;
        } else if (b == '\n') {
            g_vt.row = ems_clamp_u32(g_vt.row + 1u, 0u, EMS_SCREEN_HEIGHT - 1u);
        } else if (b == 0x08u) {
            if (g_vt.col > 0u) {
                g_vt.col--;
            }
        } else if (b >= 0x20u && b <= 0x7Eu) {
            g_stats.utf8_chars++;
            if (g_vt.col + 1u < EMS_SCREEN_WIDTH) {
                g_vt.col++;
            } else {
                g_vt.col = 0u;
                g_vt.row = ems_clamp_u32(g_vt.row + 1u, 0u, EMS_SCREEN_HEIGHT - 1u);
            }
        } else if ((b & 0xE0u) == 0xC0u) {
            g_vt.utf8_cp = b & 0x1Fu;
            g_vt.utf8_rem = 1u;
            g_vt.utf8_min = 0x80u;
            g_vt.state = EMS_VT_STATE_UTF8;
        } else if ((b & 0xF0u) == 0xE0u) {
            g_vt.utf8_cp = b & 0x0Fu;
            g_vt.utf8_rem = 2u;
            g_vt.utf8_min = 0x800u;
            g_vt.state = EMS_VT_STATE_UTF8;
        } else if ((b & 0xF8u) == 0xF0u) {
            g_vt.utf8_cp = b & 0x07u;
            g_vt.utf8_rem = 3u;
            g_vt.utf8_min = 0x10000u;
            g_vt.state = EMS_VT_STATE_UTF8;
        } else if (b >= 0x80u) {
            g_vt.utf8_errors++;
        }
    } else if (g_vt.state == EMS_VT_STATE_ESC) {
        if (b == '[') {
            ems_vt_reset_params();
            g_vt.state = EMS_VT_STATE_CSI;
        } else if (b == ']') {
            g_vt.state = EMS_VT_STATE_OSC;
        } else if (b == 'c') {
            ems_vt_reset();
        } else {
            g_vt.last_cmd = b;
            g_vt.state = EMS_VT_STATE_GROUND;
        }
    } else if (g_vt.state == EMS_VT_STATE_CSI) {
        if (b >= '0' && b <= '9') {
            if (g_vt.param_count == 0u) {
                g_vt.param_count = 1u;
            }
            if (g_vt.param_count <= EMS_VT_MAX_PARAMS) {
                uint32_t idx = g_vt.param_count - 1u;
                uint32_t val = g_vt.params[idx];
                if (val < 10000u) {
                    g_vt.params[idx] = val * 10u + (b - '0');
                }
            }
        } else if (b == ';') {
            if (g_vt.param_count == 0u) {
                g_vt.param_count = 1u;
            }
            if (g_vt.param_count < EMS_VT_MAX_PARAMS) {
                g_vt.param_count++;
            }
        } else if (b >= 0x40u && b <= 0x7Eu) {
            ems_vt_apply_csi(b);
            g_vt.state = EMS_VT_STATE_GROUND;
        } else if (b == 0x1Bu) {
            g_vt.state = EMS_VT_STATE_ESC;
        }
    } else if (g_vt.state == EMS_VT_STATE_OSC) {
        if (b == 0x07u) {
            g_vt.state = EMS_VT_STATE_GROUND;
        } else if (b == 0x1Bu) {
            g_vt.state = EMS_VT_STATE_ESC;
        }
    }

    return g_vt.state;
}

EMS_EXPORT uint32_t ems_vt_feed_buf(uint32_t len) {
    uint32_t i;
    if (len > EMS_IO_BUF_SIZE) {
        len = EMS_IO_BUF_SIZE;
    }
    for (i = 0u; i < len; i++) {
        ems_vt_feed_byte(g_io_buf[i]);
    }
    return g_vt.state;
}

EMS_EXPORT uint32_t ems_vt_get_state(void) { return g_vt.state; }
EMS_EXPORT uint32_t ems_vt_get_row(void) { return g_vt.row; }
EMS_EXPORT uint32_t ems_vt_get_col(void) { return g_vt.col; }
EMS_EXPORT uint32_t ems_vt_get_fg(void) { return g_vt.fg; }
EMS_EXPORT uint32_t ems_vt_get_bg(void) { return g_vt.bg; }
EMS_EXPORT uint32_t ems_vt_get_inverse(void) { return g_vt.inverse; }
EMS_EXPORT uint32_t ems_vt_get_last_cmd(void) { return g_vt.last_cmd; }
EMS_EXPORT uint32_t ems_vt_get_param(uint32_t idx) {
    return (idx < EMS_VT_MAX_PARAMS) ? g_vt.params[idx] : 0u;
}
EMS_EXPORT uint32_t ems_vt_get_utf8_cp(void) { return g_vt.utf8_cp; }
EMS_EXPORT uint32_t ems_vt_get_utf8_errors(void) { return g_vt.utf8_errors; }

/* SAC command-name classifier */
static uint32_t ems_classify_slice(const uint8_t *buf, uint32_t len) {
    uint32_t s = 0u;
    uint32_t e = 0u;
    uint32_t tok_len;

    while (s < len && ems_is_space(buf[s])) {
        s++;
    }
    if (s >= len) {
        return EMS_CMD_UNKNOWN;
    }
    e = s;
    while (e < len && !ems_is_space(buf[e]) && buf[e] != '\r' && buf[e] != '\n') {
        e++;
    }
    tok_len = e - s;
    g_stats.commands++;

    if (tok_len == 1u) {
        uint8_t c = ems_to_lower(buf[s]);
        if (c == '?') return EMS_CMD_HELP;
        if (c == 'd') return EMS_CMD_D;
        if (c == 'f') return EMS_CMD_F;
        if (c == 'i') return EMS_CMD_I;
        if (c == 'k') return EMS_CMD_K;
        if (c == 'l') return EMS_CMD_L;
        if (c == 'm') return EMS_CMD_M;
        if (c == 'p') return EMS_CMD_P;
        if (c == 'r') return EMS_CMD_R;
        if (c == 's') return EMS_CMD_S;
        if (c == 't') return EMS_CMD_T;
        if (c == 'u') return EMS_CMD_U;
        return EMS_CMD_UNKNOWN;
    }
    if (ems_streq_ci_lit(buf + s, tok_len, "help")) return EMS_CMD_HELP;
    if (ems_streq_ci_lit(buf + s, tok_len, "ch")) return EMS_CMD_CH;
    if (ems_streq_ci_lit(buf + s, tok_len, "cmd")) return EMS_CMD_CMD;
    if (ems_streq_ci_lit(buf + s, tok_len, "pagingoff")) return EMS_CMD_PAGING_OFF;
    if (ems_streq_ci_lit(buf + s, tok_len, "restart")) return EMS_CMD_RESTART;
    if (ems_streq_ci_lit(buf + s, tok_len, "shutdown")) return EMS_CMD_SHUTDOWN;
    if (ems_streq_ci_lit(buf + s, tok_len, "crashdump")) return EMS_CMD_CRASHDUMP;
    if (ems_streq_ci_lit(buf + s, tok_len, "lock")) return EMS_CMD_LOCK;
    if (ems_streq_ci_lit(buf + s, tok_len, "id")) return EMS_CMD_ID;

    /* Check two-word "Paging Off" special command from sacrunner.cpp */
    if (ems_streq_ci_lit(buf + s, tok_len, "paging")) {
        uint32_t s2 = e;
        uint32_t e2;
        while (s2 < len && ems_is_space(buf[s2])) {
            s2++;
        }
        e2 = s2;
        while (e2 < len && !ems_is_space(buf[e2]) && buf[e2] != '\r' && buf[e2] != '\n') {
            e2++;
        }
        if (ems_streq_ci_lit(buf + s2, e2 - s2, "off")) {
            return EMS_CMD_PAGING_OFF;
        }
    }
    return EMS_CMD_UNKNOWN;
}

EMS_EXPORT uint32_t ems_classify_cmd_buf(uint32_t len) {
    if (len > EMS_IO_BUF_SIZE) {
        len = EMS_IO_BUF_SIZE;
    }
    return ems_classify_slice(g_io_buf, len);
}

/*
 * Parse one line from a .sac script following sacrunner.cpp RunSac():
 * skips empty/# comments, honors \\ and // comments, extracts :N repeat
 * count (default 1), trims trailing whitespace, writes normalized command
 * (without trailing CR) into g_out_buf, and returns EMS_SCRIPT_* action code.
 * Query ems_get_last_script_len() and ems_get_last_script_repeat() for details.
 */
static uint32_t g_last_script_len;
static uint32_t g_last_script_repeat;

EMS_EXPORT uint32_t ems_parse_script_line(uint32_t len) {
    uint32_t s = 0u;
    uint32_t i;
    uint32_t cmd_end;
    uint32_t repeat = 1u;
    uint32_t out_len;

    if (len > EMS_IO_BUF_SIZE) {
        len = EMS_IO_BUF_SIZE;
    }
    g_stats.script_lines++;
    g_last_script_len = 0u;
    g_last_script_repeat = 0u;

    while (s < len && ems_is_space(g_io_buf[s])) {
        s++;
    }
    if (s >= len || g_io_buf[s] == '#' || g_io_buf[s] == '\r' || g_io_buf[s] == '\n') {
        return EMS_SCRIPT_SKIP;
    }

    i = s;
    while (i < len && g_io_buf[i] != '\0' && g_io_buf[i] != '\r' &&
           g_io_buf[i] != '\n' && g_io_buf[i] != ':') {
        if ((i + 1u) < len && g_io_buf[i] == '\\' && g_io_buf[i + 1u] == '\\') {
            break;
        }
        i++;
    }
    cmd_end = i;

    if (i < len && g_io_buf[i] == ':') {
        uint32_t j = i + 1u;
        uint32_t rep_end = j;
        uint32_t parsed = 0u;
        while (rep_end < len && g_io_buf[rep_end] != '\0' &&
               g_io_buf[rep_end] != '\r' && g_io_buf[rep_end] != '\n') {
            if ((rep_end + 1u) < len && g_io_buf[rep_end] == '/' &&
                g_io_buf[rep_end + 1u] == '/') {
                break;
            }
            rep_end++;
        }
        if (ems_parse_u32_slice(g_io_buf, j, rep_end, &parsed)) {
            repeat = parsed;
        } else {
            repeat = 0u;
        }
    }

    while (cmd_end > s && ems_is_space(g_io_buf[cmd_end - 1u])) {
        cmd_end--;
    }
    out_len = cmd_end - s;
    if (out_len == 0u) {
        return EMS_SCRIPT_ERR_EMPTY;
    }
    for (i = 0u; i < out_len; i++) {
        g_out_buf[i] = g_io_buf[s + i];
    }
    g_out_buf[out_len] = 0u;
    g_last_script_len = out_len;
    g_last_script_repeat = repeat;

    if (ems_streq_ci_lit(g_out_buf, out_len, "Paging Off") ||
        ems_streq_ci_lit(g_out_buf, out_len, "PagingOff")) {
        return EMS_SCRIPT_PAGING_OFF;
    }
    return EMS_SCRIPT_COMMAND;
}

EMS_EXPORT uint32_t ems_get_last_script_len(void) { return g_last_script_len; }
EMS_EXPORT uint32_t ems_get_last_script_repeat(void) { return g_last_script_repeat; }

/* Locate the last "SAC>" prompt in g_io_buf (saccommunicator.cpp). */
EMS_EXPORT uint32_t ems_find_sac_prompt(uint32_t len) {
    uint32_t i;
    uint32_t found = 0xFFFFFFFFu;
    if (len > EMS_IO_BUF_SIZE) {
        len = EMS_IO_BUF_SIZE;
    }
    if (len < 4u) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i + 4u <= len; i++) {
        if (g_io_buf[i] == 'S' && g_io_buf[i + 1u] == 'A' &&
            g_io_buf[i + 2u] == 'C' && g_io_buf[i + 3u] == '>') {
            found = i;
        }
    }
    if (found != 0xFFFFFFFFu) {
        g_stats.prompt_hits++;
    }
    return found;
}

/* Validate HEADLESS_LOG_* and HEADLESS_CMD ranges from hdlsterm.w */
EMS_EXPORT uint32_t ems_headless_log_valid(uint32_t code) {
    return (code >= EMS_HEADLESS_LOG_FIRST && code <= EMS_HEADLESS_LOG_LAST) ? 1u : 0u;
}

EMS_EXPORT uint32_t ems_headless_cmd_valid(uint32_t cmd) {
    return (cmd >= EMS_HEADLESS_CMD_FIRST && cmd <= EMS_HEADLESS_CMD_LAST) ? 1u : 0u;
}

/*
 * WriteBvtLog status from sacrunner.cpp without floating point:
 * NOCONFIG=0 when total==0; PASS=1 when pass_count >= fail_count
 * (ratio >= 0.5); FAIL=2 otherwise.
 */
EMS_EXPORT uint32_t ems_bvt_result(uint32_t pass_count, uint32_t fail_count) {
    if (pass_count == 0u && fail_count == 0u) {
        return EMS_BVT_NOCONFIG;
    }
    return (pass_count >= fail_count) ? EMS_BVT_PASS : EMS_BVT_FAIL;
}

/* Stats getters */
EMS_EXPORT uint32_t ems_stat_commands(void) { return g_stats.commands; }
EMS_EXPORT uint32_t ems_stat_vt_bytes(void) { return g_stats.vt_bytes; }
EMS_EXPORT uint32_t ems_stat_csi_seqs(void) { return g_stats.csi_seqs; }
EMS_EXPORT uint32_t ems_stat_utf8_chars(void) { return g_stats.utf8_chars; }
EMS_EXPORT uint32_t ems_stat_channel_ops(void) { return g_stats.channel_ops; }
EMS_EXPORT uint32_t ems_stat_script_lines(void) { return g_stats.script_lines; }
EMS_EXPORT uint32_t ems_stat_prompt_hits(void) { return g_stats.prompt_hits; }
EMS_EXPORT uint32_t ems_stat_paging_toggles(void) { return g_stats.paging_toggles; }
