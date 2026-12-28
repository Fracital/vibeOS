/*
 * NT 5.1 Terminal Concentrator Client (tcclnt) standalone C -> WASM port.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/headless/tcsrv/:
 *   inc/tcsrvc.h      - CLIENT_INFO, SERVICE_PORT (3876), MAX_BUFFER_SIZE (256)
 *   client/tcclnt.h   - MAX_TERMINAL_WIDTH (80), MAX_TERMINAL_HEIGHT (24),
 *                       MB_CUR_MAX (2)
 *   client/keymap.h   - ZERO, ESCP, K_HOME..K_PAGEDOWN, K_F1..K_F12,
 *                       K_SF1..K_SF12, CTLA..CTLZ, CTL1..CTL5
 *   client/console.c  - MAX_VK (0x7f), RegularTable, ShiftedTable, ControlTable,
 *                       ALT_PRESSED, CTL_PRESSED, inchar() key handling
 *   client/parser.c   - FinalCharacters ("mHJKr"), InEscape, lastCharM,
 *                       EscapeBuffer, ScrollTop, ScrollBottom, PrintChar,
 *                       FinalCharacter, ProcessEscapeSequence,
 *                       ProcessTextAttributes, vt100Attributes, OutputConsole
 *   client/main.c     - argc/argv parsing, TERM VT100/ANSI selection,
 *                       default 127.0.0.1, SERVICE_PORT, WSAStartup(514),
 *                       CLIENT_INFO handshake packet, console mode setup
 */

#include <stdint.h>

#ifdef __wasm__
#define TCCLNT_EXPORT __attribute__((visibility("default")))
#else
#define TCCLNT_EXPORT
#endif

/* Constants from client/tcclnt.h */
#define TCCLNT_MAX_TERMINAL_WIDTH   80u
#define TCCLNT_MAX_TERMINAL_HEIGHT  24u
#define TCCLNT_SCREEN_CELLS         (TCCLNT_MAX_TERMINAL_WIDTH * TCCLNT_MAX_TERMINAL_HEIGHT)
#define TCCLNT_MB_CUR_MAX           2u

/* Constants from inc/tcsrvc.h */
#define TCCLNT_MAX_BUFFER_SIZE      256u
#define TCCLNT_SERVICE_PORT         3876u
#define TCCLNT_CLIENT_INFO_SIZE     (4u + TCCLNT_MAX_BUFFER_SIZE)

/* Constants from client/console.c */
#define TCCLNT_MAX_VK               0x7Fu

/* Win32 console control key state flags used in client/console.c */
#define TCCLNT_RIGHT_ALT_PRESSED    0x0001u
#define TCCLNT_LEFT_ALT_PRESSED     0x0002u
#define TCCLNT_RIGHT_CTRL_PRESSED   0x0004u
#define TCCLNT_LEFT_CTRL_PRESSED    0x0008u
#define TCCLNT_SHIFT_PRESSED        0x0010u
#define TCCLNT_ALT_PRESSED          (TCCLNT_RIGHT_ALT_PRESSED | TCCLNT_LEFT_ALT_PRESSED)
#define TCCLNT_CTL_PRESSED          (TCCLNT_RIGHT_CTRL_PRESSED | TCCLNT_LEFT_CTRL_PRESSED)

/* Win32 console mode flags used in client/main.c and client/parser.c */
#define TCCLNT_ENABLE_PROCESSED_OUTPUT    0x0001u
#define TCCLNT_ENABLE_WRAP_AT_EOL_OUTPUT  0x0002u

/* Win32 console character attribute bits used in client/parser.c */
#define TCCLNT_FG_BLUE              0x0001u
#define TCCLNT_FG_GREEN             0x0002u
#define TCCLNT_FG_RED               0x0004u
#define TCCLNT_FG_INTENSITY         0x0008u
#define TCCLNT_BG_BLUE              0x0010u
#define TCCLNT_BG_GREEN             0x0020u
#define TCCLNT_BG_RED               0x0040u
#define TCCLNT_BG_INTENSITY         0x0080u
#define TCCLNT_ATTR_WHITE_ON_BLACK  (TCCLNT_FG_RED | TCCLNT_FG_BLUE | TCCLNT_FG_GREEN)
#define TCCLNT_ATTR_REVERSE_WHITE   (TCCLNT_BG_RED | TCCLNT_BG_BLUE | TCCLNT_BG_GREEN)

/* Winsock version from client/main.c: WSAStartup(514, &data) == 0x0202 */
#define TCCLNT_WSA_VERSION          514u

/* Keycodes from client/keymap.h */
#define TCCLNT_ZERO      0x00u
#define TCCLNT_ESCP      0x1Bu
#define TCCLNT_K_HOME    0x80u
#define TCCLNT_K_END     0x81u
#define TCCLNT_K_INSERT  0x82u
#define TCCLNT_K_DELETE  0x83u
#define TCCLNT_K_UARROW  0x84u
#define TCCLNT_K_DARROW  0x85u
#define TCCLNT_K_LARROW  0x86u
#define TCCLNT_K_RARROW  0x87u
#define TCCLNT_K_CGRAVE  0x88u
#define TCCLNT_K_PAGEUP  0x89u
#define TCCLNT_K_PAGEDN  0x8Au
#define TCCLNT_K_F1      0x8Bu
#define TCCLNT_K_F2      0x8Cu
#define TCCLNT_K_F3      0x8Du
#define TCCLNT_K_F4      0x8Eu
#define TCCLNT_K_F5      0x8Fu
#define TCCLNT_K_F6      0x90u
#define TCCLNT_K_F7      0x91u
#define TCCLNT_K_F8      0x92u
#define TCCLNT_K_F9      0x93u
#define TCCLNT_K_F10     0x94u
#define TCCLNT_K_F11     0x95u
#define TCCLNT_K_F12     0x96u
#define TCCLNT_K_SF1     0x97u
#define TCCLNT_K_SF2     0x98u
#define TCCLNT_K_SF3     0x99u
#define TCCLNT_K_SF4     0x9Au
#define TCCLNT_K_SF5     0x9Bu
#define TCCLNT_K_SF6     0x9Cu
#define TCCLNT_K_SF7     0x9Du
#define TCCLNT_K_SF8     0x9Eu
#define TCCLNT_K_SF9     0x9Fu
#define TCCLNT_K_SF10    0xA0u
#define TCCLNT_K_SF11    0xA1u
#define TCCLNT_K_SF12    0xA2u

/* Special return from tcclnt_translate_key for Alt+X exit shortcut in console.c */
#define TCCLNT_KEY_EXIT_REQUEST  0xFFFFFFFFu

/* Terminal attribute modes from client/main.c */
#define TCCLNT_TERM_ANSI   0u
#define TCCLNT_TERM_VT100  1u

/* Session states */
#define TCCLNT_STATE_IDLE        0u
#define TCCLNT_STATE_READY       1u
#define TCCLNT_STATE_ERROR       2u
#define TCCLNT_STATE_EXITING     3u

/* Command-line parse status codes */
#define TCCLNT_OK                0u
#define TCCLNT_ERR_USAGE         1u
#define TCCLNT_ERR_BAD_IP        2u
#define TCCLNT_ERR_BAD_DEVICE    3u

/* Constant query IDs for tcclnt_get_constant */
#define TCCLNT_CONST_WIDTH       0u
#define TCCLNT_CONST_HEIGHT      1u
#define TCCLNT_CONST_BUF_SIZE    2u
#define TCCLNT_CONST_PORT        3u
#define TCCLNT_CONST_INFO_SIZE   4u
#define TCCLNT_CONST_MAX_VK      5u
#define TCCLNT_CONST_WSA_VER     6u
#define TCCLNT_CONST_MB_CUR_MAX  7u

/* Static ring buffer size (power of two) */
#define TCCLNT_RING_SIZE         256u
#define TCCLNT_RING_MASK         (TCCLNT_RING_SIZE - 1u)

/* FinalCharacters[] from client/parser.c */
static const uint8_t g_final_chars[] = "mHJKr";

/* RegularTable[128] from client/console.c */
static const uint8_t g_regular_table[128] = {
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, TCCLNT_ESCP, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, TCCLNT_K_PAGEUP, TCCLNT_K_PAGEDN, TCCLNT_K_END,
    TCCLNT_K_HOME, TCCLNT_K_LARROW, TCCLNT_K_UARROW, TCCLNT_K_RARROW,
    TCCLNT_K_DARROW, 0x00u, 0x00u, 0x00u, 0x00u, TCCLNT_K_INSERT, TCCLNT_K_DELETE, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    TCCLNT_K_F1, TCCLNT_K_F2, TCCLNT_K_F3, TCCLNT_K_F4,
    TCCLNT_K_F5, TCCLNT_K_F6, TCCLNT_K_F7, TCCLNT_K_F8,
    TCCLNT_K_F9, TCCLNT_K_F10, TCCLNT_K_F11, TCCLNT_K_F12,
    0x00u, 0x00u, 0x00u, 0x00u
};

/* ShiftedTable[128] from client/console.c */
static const uint8_t g_shifted_table[128] = {
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, TCCLNT_ESCP, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, TCCLNT_K_PAGEUP, TCCLNT_K_PAGEDN, TCCLNT_K_END,
    TCCLNT_K_HOME, TCCLNT_K_LARROW, TCCLNT_K_UARROW, TCCLNT_K_RARROW,
    TCCLNT_K_DARROW, 0x00u, 0x00u, 0x00u, 0x00u, TCCLNT_K_INSERT, TCCLNT_K_DELETE, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    TCCLNT_K_SF1, TCCLNT_K_SF2, TCCLNT_K_SF3, TCCLNT_K_SF4,
    TCCLNT_K_SF5, TCCLNT_K_SF6, TCCLNT_K_SF7, TCCLNT_K_SF8,
    TCCLNT_K_SF9, TCCLNT_K_SF10, TCCLNT_K_SF11, TCCLNT_K_SF12,
    0x00u, 0x00u, 0x00u, 0x00u
};

/* ControlTable[128] from client/console.c */
static const uint8_t g_control_table[128] = {
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, TCCLNT_ESCP, 0x00u, 0x00u, TCCLNT_K_CGRAVE, 0x00u,
    0x00u, TCCLNT_K_PAGEUP, TCCLNT_K_PAGEDN, TCCLNT_K_END,
    TCCLNT_K_HOME, TCCLNT_K_LARROW, TCCLNT_K_UARROW, TCCLNT_K_RARROW,
    TCCLNT_K_DARROW, 0x00u, 0x00u, 0x00u, 0x00u, TCCLNT_K_INSERT, TCCLNT_K_DELETE, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    /* 0x40..0x5F: CTLA..CTLZ, CTL1..CTL5 */
    0x00u, 0x01u, 0x02u, 0x03u, 0x04u, 0x05u, 0x06u, 0x07u,
    0x08u, 0x09u, 0x0Au, 0x0Bu, 0x0Cu, 0x0Du, 0x0Eu, 0x0Fu,
    0x10u, 0x11u, 0x12u, 0x13u, 0x14u, 0x15u, 0x16u, 0x17u,
    0x18u, 0x19u, 0x1Au, 0x1Bu, 0x1Cu, 0x1Du, 0x1Eu, 0x1Fu,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u
};

/* Static runtime state (no heap, no libc) */
static uint8_t  g_screen_chars[TCCLNT_SCREEN_CELLS];
static uint8_t  g_screen_attrs[TCCLNT_SCREEN_CELLS];
static uint8_t  g_escape_buf[TCCLNT_MAX_TERMINAL_WIDTH];
static uint8_t  g_io_buf[TCCLNT_MAX_BUFFER_SIZE];
static uint8_t  g_client_info[TCCLNT_CLIENT_INFO_SIZE];
static uint8_t  g_device_name[TCCLNT_MAX_BUFFER_SIZE];
static uint8_t  g_tx_ring[TCCLNT_RING_SIZE];

static uint32_t g_tx_head = 0u;
static uint32_t g_tx_tail = 0u;
static uint32_t g_tx_count = 0u;

static uint32_t g_cursor_x = 0u;
static uint32_t g_cursor_y = 0u;
static uint32_t g_scroll_top = 0u;
static uint32_t g_scroll_bottom = TCCLNT_MAX_TERMINAL_HEIGHT - 1u;
static uint32_t g_current_attr = TCCLNT_ATTR_WHITE_ON_BLACK;
static uint32_t g_console_mode = TCCLNT_ENABLE_PROCESSED_OUTPUT;

static uint32_t g_in_escape = 0u;
static uint32_t g_last_char_m = 0u;
static uint32_t g_escape_index = 0u;
static uint32_t g_term_mode = TCCLNT_TERM_ANSI;

static uint32_t g_session_state = TCCLNT_STATE_IDLE;
static uint32_t g_exit_requested = 0u;
static uint32_t g_server_ip = 0x7F000001u; /* 127.0.0.1 host byte order */
static uint32_t g_server_port = TCCLNT_SERVICE_PORT;
static uint32_t g_device_len = 0u;
static uint32_t g_esc_seq_count = 0u;
static uint32_t g_scroll_count = 0u;

/* Static byte helpers (avoid clang emitting memcpy/memset) */
static void tc_fill_bytes(uint8_t *dst, uint8_t val, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = val;
    }
}

static uint32_t tc_buf_eq(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t tc_is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

/* FinalCharacter() from client/parser.c */
static uint32_t tc_final_character(uint8_t c) {
    uint32_t i;
    for (i = 0u; g_final_chars[i] != 0u; i++) {
        if (g_final_chars[i] == c) {
            return 1u;
        }
    }
    return 0u;
}

/* Parse unsigned decimal integer starting at buf[pos..len) */
static uint32_t tc_parse_uint(const uint8_t *buf, uint32_t len, uint32_t *pos, uint32_t *out) {
    uint32_t p = *pos;
    uint32_t v = 0u;
    uint32_t digits = 0u;
    while (p < len && tc_is_digit(buf[p])) {
        v = v * 10u + (uint32_t)(buf[p] - (uint8_t)'0');
        p++;
        digits++;
    }
    *pos = p;
    *out = v;
    return (digits > 0u) ? 1u : 0u;
}

/* Parse two CSI numeric arguments "\033[%d;%d<final>" */
static uint32_t tc_parse_two_args(const uint8_t *buf, uint32_t len, uint32_t *a, uint32_t *b) {
    uint32_t p = 2u;
    if (len < 6u || buf[0] != 0x1Bu || buf[1] != (uint8_t)'[') {
        return 0u;
    }
    if (!tc_parse_uint(buf, len, &p, a)) {
        return 0u;
    }
    if (p >= len || buf[p] != (uint8_t)';') {
        return 0u;
    }
    p++;
    if (!tc_parse_uint(buf, len, &p, b)) {
        return 0u;
    }
    return 1u;
}

/* Clear cell range [start, start + count) with char 0 and current attr */
static void tc_clear_cells(uint32_t start, uint32_t count) {
    uint32_t i;
    uint32_t end;
    if (start >= TCCLNT_SCREEN_CELLS) {
        return;
    }
    end = start + count;
    if (end > TCCLNT_SCREEN_CELLS) {
        end = TCCLNT_SCREEN_CELLS;
    }
    for (i = start; i < end; i++) {
        g_screen_chars[i] = 0u;
        g_screen_attrs[i] = (uint8_t)(g_current_attr & 0xFFu);
    }
}

/* Clear to end of display assuming 80 x 24 size (parser.c \033[J / \033[0J) */
static void tc_clear_to_end_of_display(void) {
    uint32_t start = g_cursor_y * TCCLNT_MAX_TERMINAL_WIDTH + g_cursor_x;
    uint32_t count = (TCCLNT_MAX_TERMINAL_HEIGHT - g_cursor_y) * TCCLNT_MAX_TERMINAL_WIDTH - g_cursor_x;
    g_console_mode = TCCLNT_ENABLE_WRAP_AT_EOL_OUTPUT | TCCLNT_ENABLE_PROCESSED_OUTPUT;
    tc_clear_cells(start, count);
    g_console_mode = TCCLNT_ENABLE_PROCESSED_OUTPUT;
}

/* Clear to end of line assuming 80 x 24 size (parser.c \033[K / \033[0K / \033[2K) */
static void tc_clear_to_end_of_line(void) {
    uint32_t start = g_cursor_y * TCCLNT_MAX_TERMINAL_WIDTH + g_cursor_x;
    uint32_t count = TCCLNT_MAX_TERMINAL_WIDTH - g_cursor_x;
    tc_clear_cells(start, count);
}

/* Scroll region [top, bottom] up by one row and clear bottom row */
static void tc_scroll_up_region(uint32_t top, uint32_t bottom) {
    uint32_t r;
    uint32_t c;
    if (top >= bottom || bottom >= TCCLNT_MAX_TERMINAL_HEIGHT) {
        return;
    }
    for (r = top; r < bottom; r++) {
        uint32_t dst_row = r * TCCLNT_MAX_TERMINAL_WIDTH;
        uint32_t src_row = (r + 1u) * TCCLNT_MAX_TERMINAL_WIDTH;
        for (c = 0u; c < TCCLNT_MAX_TERMINAL_WIDTH; c++) {
            g_screen_chars[dst_row + c] = g_screen_chars[src_row + c];
            g_screen_attrs[dst_row + c] = g_screen_attrs[src_row + c];
        }
    }
    for (c = 0u; c < TCCLNT_MAX_TERMINAL_WIDTH; c++) {
        uint32_t last_idx = bottom * TCCLNT_MAX_TERMINAL_WIDTH + c;
        g_screen_chars[last_idx] = 0u;
        g_screen_attrs[last_idx] = (uint8_t)TCCLNT_ATTR_WHITE_ON_BLACK;
    }
    g_scroll_count++;
}

/* ProcessTextAttributes() from client/parser.c */
static void tc_process_text_attributes(const uint8_t *buf, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t text_attr = 0u;
    uint32_t reverse = 0u;

    while (pos < len && buf[pos] != (uint8_t)'m') {
        if (!tc_is_digit(buf[pos])) {
            pos++;
        } else {
            uint32_t attr = 0u;
            if (!tc_parse_uint(buf, len, &pos, &attr)) {
                return;
            }
            switch (attr) {
            case 1u:
                text_attr |= TCCLNT_FG_INTENSITY;
                break;
            case 37u:
                text_attr |= TCCLNT_FG_RED | TCCLNT_FG_BLUE | TCCLNT_FG_GREEN;
                break;
            case 47u:
                text_attr |= TCCLNT_BG_RED | TCCLNT_BG_BLUE | TCCLNT_BG_GREEN;
                break;
            case 34u:
                text_attr |= TCCLNT_FG_BLUE;
                break;
            case 44u:
                text_attr |= TCCLNT_BG_BLUE;
                break;
            case 31u:
                text_attr |= TCCLNT_FG_RED;
                break;
            case 41u:
                text_attr |= TCCLNT_BG_RED;
                break;
            /* Matches NT 5.1 parser.c lines 369-374 verbatim */
            case 33u:
                text_attr |= TCCLNT_FG_GREEN | TCCLNT_FG_BLUE;
                break;
            case 43u:
                text_attr |= TCCLNT_BG_GREEN | TCCLNT_BG_BLUE;
                break;
            case 7u:
                reverse = 1u;
                break;
            default:
                break;
            }
            while (pos < len && buf[pos] != (uint8_t)';' && buf[pos] != (uint8_t)'m') {
                pos++;
            }
        }
    }
    if (reverse) {
        if (text_attr == 0u || text_attr == TCCLNT_FG_INTENSITY) {
            text_attr |= TCCLNT_ATTR_REVERSE_WHITE;
        }
    }
    if (text_attr != 0u) {
        g_current_attr = text_attr;
    }
}

/* vt100Attributes() from client/parser.c */
static void tc_vt100_attributes(const uint8_t *buf, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t text_attr = 0u;

    while (pos < len && buf[pos] != (uint8_t)'m') {
        if (!tc_is_digit(buf[pos])) {
            pos++;
        } else {
            uint32_t attr = 0u;
            if (!tc_parse_uint(buf, len, &pos, &attr)) {
                return;
            }
            switch (attr) {
            case 1u:
                text_attr |= TCCLNT_FG_INTENSITY;
                break;
            case 5u:
                text_attr |= TCCLNT_BG_INTENSITY;
                break;
            case 7u:
                text_attr |= TCCLNT_ATTR_REVERSE_WHITE;
                break;
            default:
                break;
            }
            while (pos < len && buf[pos] != (uint8_t)';' && buf[pos] != (uint8_t)'m') {
                pos++;
            }
        }
    }
    if (text_attr != 0u) {
        g_current_attr = text_attr;
    }
}

/* ProcessEscapeSequence() from client/parser.c */
static void tc_process_escape_sequence(const uint8_t *buf, uint32_t len) {
    static const uint8_t seq_H[]  = { 0x1Bu, '[', 'H' };
    static const uint8_t seq_J[]  = { 0x1Bu, '[', 'J' };
    static const uint8_t seq_K[]  = { 0x1Bu, '[', 'K' };
    static const uint8_t seq_r[]  = { 0x1Bu, '[', 'r' };
    static const uint8_t seq_0H[] = { 0x1Bu, '[', '0', 'H' };
    static const uint8_t seq_2J[] = { 0x1Bu, '[', '2', 'J' };
    static const uint8_t seq_0J[] = { 0x1Bu, '[', '0', 'J' };
    static const uint8_t seq_0K[] = { 0x1Bu, '[', '0', 'K' };
    static const uint8_t seq_2K[] = { 0x1Bu, '[', '2', 'K' };
    static const uint8_t seq_0m[] = { 0x1Bu, '[', '0', 'm' };
    static const uint8_t seq_mS[] = { 0x1Bu, '[', 'm', 0x0Fu };
    uint32_t a = 0u;
    uint32_t b = 0u;

    if (len == 0u) {
        return;
    }
    g_esc_seq_count++;

    if (len == 3u) {
        if (tc_buf_eq(buf, seq_H, 3u)) {
            g_cursor_x = 0u;
            g_cursor_y = 0u;
            return;
        }
        if (tc_buf_eq(buf, seq_J, 3u)) {
            tc_clear_to_end_of_display();
            return;
        }
        if (tc_buf_eq(buf, seq_K, 3u)) {
            tc_clear_to_end_of_line();
            return;
        }
        if (tc_buf_eq(buf, seq_r, 3u)) {
            g_scroll_top = 0u;
            g_scroll_bottom = TCCLNT_MAX_TERMINAL_HEIGHT - 1u;
            return;
        }
    }

    if (len == 4u) {
        if (tc_buf_eq(buf, seq_0H, 4u)) {
            g_cursor_x = 0u;
            g_cursor_y = 0u;
            return;
        }
        if (tc_buf_eq(buf, seq_2J, 4u)) {
            g_cursor_x = 0u;
            g_cursor_y = 0u;
            tc_clear_to_end_of_display();
            return;
        }
        if (tc_buf_eq(buf, seq_0J, 4u)) {
            tc_clear_to_end_of_display();
            return;
        }
        if (tc_buf_eq(buf, seq_0K, 4u) || tc_buf_eq(buf, seq_2K, 4u)) {
            tc_clear_to_end_of_line();
            return;
        }
        if (tc_buf_eq(buf, seq_0m, 4u) || tc_buf_eq(buf, seq_mS, 4u)) {
            g_current_attr = TCCLNT_ATTR_WHITE_ON_BLACK;
            return;
        }
    }

    if (buf[len - 1u] == (uint8_t)'m') {
        g_current_attr = TCCLNT_ATTR_WHITE_ON_BLACK;
        if (g_term_mode == TCCLNT_TERM_VT100) {
            tc_vt100_attributes(buf, len);
        } else {
            tc_process_text_attributes(buf, len);
        }
        return;
    }

    if (buf[len - 1u] == (uint8_t)'H') {
        if (tc_parse_two_args(buf, len, &a, &b)) {
            uint32_t y = (a > 0u) ? (a - 1u) : 0u;
            uint32_t x = (b > 0u) ? (b - 1u) : 0u;
            if (y >= TCCLNT_MAX_TERMINAL_HEIGHT) {
                y = TCCLNT_MAX_TERMINAL_HEIGHT - 1u;
            }
            if (x >= TCCLNT_MAX_TERMINAL_WIDTH) {
                x = TCCLNT_MAX_TERMINAL_WIDTH - 1u;
            }
            g_cursor_y = y;
            g_cursor_x = x;
        }
        return;
    }

    if (buf[len - 1u] == (uint8_t)'r') {
        if (tc_parse_two_args(buf, len, &a, &b)) {
            if (a < 1u || a > TCCLNT_MAX_TERMINAL_HEIGHT || b < a) {
                return;
            }
            if (b > TCCLNT_MAX_TERMINAL_HEIGHT) {
                b = TCCLNT_MAX_TERMINAL_HEIGHT;
            }
            g_scroll_top = a - 1u;
            g_scroll_bottom = b - 1u;
        }
    }
}

/* OutputConsole() from client/parser.c */
static void tc_output_console(uint8_t byte) {
    if (byte == (uint8_t)'\n') {
        if (g_cursor_y == g_scroll_bottom || g_cursor_y == TCCLNT_MAX_TERMINAL_HEIGHT - 1u) {
            if (g_cursor_y == g_scroll_bottom && g_scroll_top != g_scroll_bottom) {
                tc_scroll_up_region(g_scroll_top, g_scroll_bottom);
            } else if (g_cursor_y == TCCLNT_MAX_TERMINAL_HEIGHT - 1u) {
                tc_scroll_up_region(0u, TCCLNT_MAX_TERMINAL_HEIGHT - 1u);
            }
            return;
        }
        g_cursor_y++;
        return;
    }

    if (byte == (uint8_t)'\r') {
        g_cursor_x = 0u;
        return;
    }

    if (g_cursor_y < TCCLNT_MAX_TERMINAL_HEIGHT && g_cursor_x < TCCLNT_MAX_TERMINAL_WIDTH) {
        uint32_t idx = g_cursor_y * TCCLNT_MAX_TERMINAL_WIDTH + g_cursor_x;
        g_screen_chars[idx] = byte;
        g_screen_attrs[idx] = (uint8_t)(g_current_attr & 0xFFu);
    }

    g_cursor_x++;
    if (g_cursor_x >= TCCLNT_MAX_TERMINAL_WIDTH) {
        g_cursor_x = 0u;
        if (g_cursor_y == g_scroll_bottom && g_scroll_top != g_scroll_bottom) {
            tc_scroll_up_region(g_scroll_top, g_scroll_bottom);
        } else if (g_cursor_y < TCCLNT_MAX_TERMINAL_HEIGHT - 1u) {
            g_cursor_y++;
        } else {
            tc_scroll_up_region(0u, TCCLNT_MAX_TERMINAL_HEIGHT - 1u);
        }
    }
}

/* Parse IPv4 dotted quad (inet_addr equivalent for client/main.c) */
static uint32_t tc_parse_ipv4(const uint8_t *buf, uint32_t len, uint32_t *out_ip) {
    uint32_t pos = 0u;
    uint32_t ip = 0u;
    uint32_t part;

    for (part = 0u; part < 4u; part++) {
        uint32_t oct = 0u;
        if (!tc_parse_uint(buf, len, &pos, &oct) || oct > 255u) {
            return 0u;
        }
        ip = (ip << 8) | oct;
        if (part < 3u) {
            if (pos >= len || buf[pos] != (uint8_t)'.') {
                return 0u;
            }
            pos++;
        }
    }
    if (pos != len) {
        return 0u;
    }
    *out_ip = ip;
    return 1u;
}

/* Build CLIENT_INFO wire packet (inc/tcsrvc.h): little-endian len + device[256] */
static void tc_build_client_info(void) {
    uint32_t info_len = TCCLNT_CLIENT_INFO_SIZE;
    uint32_t i;

    g_client_info[0] = (uint8_t)(info_len & 0xFFu);
    g_client_info[1] = (uint8_t)((info_len >> 8) & 0xFFu);
    g_client_info[2] = (uint8_t)((info_len >> 16) & 0xFFu);
    g_client_info[3] = (uint8_t)((info_len >> 24) & 0xFFu);

    for (i = 0u; i < TCCLNT_MAX_BUFFER_SIZE; i++) {
        g_client_info[4u + i] = g_device_name[i];
    }
}

/* --- Exported WASM API --- */

TCCLNT_EXPORT void tcclnt_init(void) {
    tc_fill_bytes(g_screen_chars, 0u, TCCLNT_SCREEN_CELLS);
    tc_fill_bytes(g_screen_attrs, (uint8_t)TCCLNT_ATTR_WHITE_ON_BLACK, TCCLNT_SCREEN_CELLS);
    tc_fill_bytes(g_escape_buf, 0u, TCCLNT_MAX_TERMINAL_WIDTH);
    tc_fill_bytes(g_io_buf, 0u, TCCLNT_MAX_BUFFER_SIZE);
    tc_fill_bytes(g_client_info, 0u, TCCLNT_CLIENT_INFO_SIZE);
    tc_fill_bytes(g_device_name, 0u, TCCLNT_MAX_BUFFER_SIZE);
    tc_fill_bytes(g_tx_ring, 0u, TCCLNT_RING_SIZE);

    g_tx_head = 0u;
    g_tx_tail = 0u;
    g_tx_count = 0u;

    g_cursor_x = 0u;
    g_cursor_y = 0u;
    g_scroll_top = 0u;
    g_scroll_bottom = TCCLNT_MAX_TERMINAL_HEIGHT - 1u;
    g_current_attr = TCCLNT_ATTR_WHITE_ON_BLACK;
    g_console_mode = TCCLNT_ENABLE_PROCESSED_OUTPUT;

    g_in_escape = 0u;
    g_last_char_m = 0u;
    g_escape_index = 0u;
    g_term_mode = TCCLNT_TERM_ANSI;

    g_session_state = TCCLNT_STATE_IDLE;
    g_exit_requested = 0u;
    g_server_ip = 0x7F000001u;
    g_server_port = TCCLNT_SERVICE_PORT;
    g_device_len = 0u;
    g_esc_seq_count = 0u;
    g_scroll_count = 0u;
}

TCCLNT_EXPORT uint32_t tcclnt_get_constant(uint32_t id) {
    switch (id) {
    case TCCLNT_CONST_WIDTH:      return TCCLNT_MAX_TERMINAL_WIDTH;
    case TCCLNT_CONST_HEIGHT:     return TCCLNT_MAX_TERMINAL_HEIGHT;
    case TCCLNT_CONST_BUF_SIZE:   return TCCLNT_MAX_BUFFER_SIZE;
    case TCCLNT_CONST_PORT:       return TCCLNT_SERVICE_PORT;
    case TCCLNT_CONST_INFO_SIZE:  return TCCLNT_CLIENT_INFO_SIZE;
    case TCCLNT_CONST_MAX_VK:     return TCCLNT_MAX_VK;
    case TCCLNT_CONST_WSA_VER:    return TCCLNT_WSA_VERSION;
    case TCCLNT_CONST_MB_CUR_MAX: return TCCLNT_MB_CUR_MAX;
    default:                      return 0u;
    }
}

TCCLNT_EXPORT uint8_t *tcclnt_get_io_buf_ptr(void) {
    return g_io_buf;
}

TCCLNT_EXPORT uint32_t tcclnt_get_io_buf_size(void) {
    return TCCLNT_MAX_BUFFER_SIZE;
}

TCCLNT_EXPORT uint8_t *tcclnt_get_client_info_ptr(void) {
    return g_client_info;
}

TCCLNT_EXPORT uint32_t tcclnt_get_client_info_len(void) {
    return TCCLNT_CLIENT_INFO_SIZE;
}

TCCLNT_EXPORT uint8_t *tcclnt_get_device_name_ptr(void) {
    return g_device_name;
}

TCCLNT_EXPORT uint32_t tcclnt_get_device_name_len(void) {
    return g_device_len;
}

/* TERM check from client/main.c: prefix "VT100" or "vt100" selects vt100Attributes */
TCCLNT_EXPORT uint32_t tcclnt_set_term_mode_from_buf(uint32_t len) {
    static const uint8_t vt_upper[] = "VT100";
    static const uint8_t vt_lower[] = "vt100";

    g_term_mode = TCCLNT_TERM_ANSI;
    if (len >= 5u && len <= TCCLNT_MAX_BUFFER_SIZE) {
        if (tc_buf_eq(g_io_buf, vt_upper, 5u) || tc_buf_eq(g_io_buf, vt_lower, 5u)) {
            g_term_mode = TCCLNT_TERM_VT100;
        }
    }
    return g_term_mode;
}

TCCLNT_EXPORT uint32_t tcclnt_get_term_mode(void) {
    return g_term_mode;
}

/*
 * Command-line parsing from client/main.c:
 * g_io_buf[0..total_len) holds NUL-separated argv strings:
 *   argv[0] = program name
 *   argv[1] = COMPORTNAME
 *   argv[2] = optional IPv4 address (defaults to 127.0.0.1)
 */
TCCLNT_EXPORT uint32_t tcclnt_parse_cmdline(uint32_t argc, uint32_t total_len) {
    uint32_t pos = 0u;
    uint32_t arg_idx = 0u;
    uint32_t a1_start = 0u;
    uint32_t a1_len = 0u;
    uint32_t a2_start = 0u;
    uint32_t a2_len = 0u;
    uint32_t i;

    if (argc < 2u || argc > 4u) {
        g_session_state = TCCLNT_STATE_ERROR;
        return TCCLNT_ERR_USAGE;
    }
    if (total_len > TCCLNT_MAX_BUFFER_SIZE) {
        total_len = TCCLNT_MAX_BUFFER_SIZE;
    }

    while (arg_idx < argc && pos <= total_len) {
        uint32_t start = pos;
        while (pos < total_len && g_io_buf[pos] != 0u) {
            pos++;
        }
        if (arg_idx == 1u) {
            a1_start = start;
            a1_len = pos - start;
        } else if (arg_idx == 2u) {
            a2_start = start;
            a2_len = pos - start;
        }
        if (pos < total_len) {
            pos++;
        }
        arg_idx++;
    }

    if (a1_len == 0u || a1_len >= TCCLNT_MAX_BUFFER_SIZE) {
        g_session_state = TCCLNT_STATE_ERROR;
        return TCCLNT_ERR_BAD_DEVICE;
    }

    tc_fill_bytes(g_device_name, 0u, TCCLNT_MAX_BUFFER_SIZE);
    for (i = 0u; i < a1_len; i++) {
        g_device_name[i] = g_io_buf[a1_start + i];
    }
    g_device_len = a1_len;

    if (argc == 3u) {
        uint32_t parsed_ip = 0u;
        if (!tc_parse_ipv4(g_io_buf + a2_start, a2_len, &parsed_ip)) {
            g_session_state = TCCLNT_STATE_ERROR;
            return TCCLNT_ERR_BAD_IP;
        }
        g_server_ip = parsed_ip;
    } else {
        g_server_ip = 0x7F000001u; /* 127.0.0.1 */
    }
    g_server_port = TCCLNT_SERVICE_PORT;
    tc_build_client_info();
    g_session_state = TCCLNT_STATE_READY;
    return TCCLNT_OK;
}

/* Key translation from client/console.c inchar() */
TCCLNT_EXPORT uint32_t tcclnt_translate_key(uint32_t vk, uint32_t ascii_char, uint32_t control_state) {
    const uint8_t *table;
    uint8_t ch = (uint8_t)(ascii_char & 0xFFu);

    if ((control_state & TCCLNT_ALT_PRESSED) != 0u) {
        if (ch == (uint8_t)'x' || ch == (uint8_t)'X') {
            g_exit_requested = 1u;
            g_session_state = TCCLNT_STATE_EXITING;
            return TCCLNT_KEY_EXIT_REQUEST;
        }
        return 0u;
    }

    if ((control_state & TCCLNT_CTL_PRESSED) != 0u) {
        table = g_control_table;
    } else {
        if (ch != 0u) {
            return (uint32_t)ch;
        }
        if ((control_state & TCCLNT_SHIFT_PRESSED) != 0u) {
            table = g_shifted_table;
        } else {
            table = g_regular_table;
        }
    }

    if (vk > TCCLNT_MAX_VK) {
        return 0u;
    }
    return (uint32_t)table[vk];
}

/* Encode a keymap.h special keycode to VT100 escape bytes in g_io_buf */
TCCLNT_EXPORT uint32_t tcclnt_encode_vt100_key(uint32_t keycode) {
    uint8_t k = (uint8_t)(keycode & 0xFFu);
    uint8_t seq[5];
    uint32_t len = 0u;
    uint32_t i;

    switch (k) {
    case TCCLNT_K_UARROW: seq[0] = 0x1Bu; seq[1] = '['; seq[2] = 'A'; len = 3u; break;
    case TCCLNT_K_DARROW: seq[0] = 0x1Bu; seq[1] = '['; seq[2] = 'B'; len = 3u; break;
    case TCCLNT_K_RARROW: seq[0] = 0x1Bu; seq[1] = '['; seq[2] = 'C'; len = 3u; break;
    case TCCLNT_K_LARROW: seq[0] = 0x1Bu; seq[1] = '['; seq[2] = 'D'; len = 3u; break;
    case TCCLNT_K_HOME:   seq[0] = 0x1Bu; seq[1] = '['; seq[2] = 'H'; len = 3u; break;
    case TCCLNT_K_END:    seq[0] = 0x1Bu; seq[1] = '['; seq[2] = 'F'; len = 3u; break;
    case TCCLNT_K_INSERT: seq[0] = 0x1Bu; seq[1] = '['; seq[2] = '2'; seq[3] = '~'; len = 4u; break;
    case TCCLNT_K_DELETE: seq[0] = 0x1Bu; seq[1] = '['; seq[2] = '3'; seq[3] = '~'; len = 4u; break;
    case TCCLNT_K_PAGEUP: seq[0] = 0x1Bu; seq[1] = '['; seq[2] = '5'; seq[3] = '~'; len = 4u; break;
    case TCCLNT_K_PAGEDN: seq[0] = 0x1Bu; seq[1] = '['; seq[2] = '6'; seq[3] = '~'; len = 4u; break;
    case TCCLNT_K_F1:     seq[0] = 0x1Bu; seq[1] = 'O'; seq[2] = 'P'; len = 3u; break;
    case TCCLNT_K_F2:     seq[0] = 0x1Bu; seq[1] = 'O'; seq[2] = 'Q'; len = 3u; break;
    case TCCLNT_K_F3:     seq[0] = 0x1Bu; seq[1] = 'O'; seq[2] = 'R'; len = 3u; break;
    case TCCLNT_K_F4:     seq[0] = 0x1Bu; seq[1] = 'O'; seq[2] = 'S'; len = 3u; break;
    case TCCLNT_K_F5:     seq[0] = 0x1Bu; seq[1] = '['; seq[2] = '1'; seq[3] = '5'; seq[4] = '~'; len = 5u; break;
    case TCCLNT_K_F6:     seq[0] = 0x1Bu; seq[1] = '['; seq[2] = '1'; seq[3] = '7'; seq[4] = '~'; len = 5u; break;
    case TCCLNT_K_F7:     seq[0] = 0x1Bu; seq[1] = '['; seq[2] = '1'; seq[3] = '8'; seq[4] = '~'; len = 5u; break;
    case TCCLNT_K_F8:     seq[0] = 0x1Bu; seq[1] = '['; seq[2] = '1'; seq[3] = '9'; seq[4] = '~'; len = 5u; break;
    case TCCLNT_K_F9:     seq[0] = 0x1Bu; seq[1] = '['; seq[2] = '2'; seq[3] = '0'; seq[4] = '~'; len = 5u; break;
    case TCCLNT_K_F10:    seq[0] = 0x1Bu; seq[1] = '['; seq[2] = '2'; seq[3] = '1'; seq[4] = '~'; len = 5u; break;
    case TCCLNT_K_F11:    seq[0] = 0x1Bu; seq[1] = '['; seq[2] = '2'; seq[3] = '3'; seq[4] = '~'; len = 5u; break;
    case TCCLNT_K_F12:    seq[0] = 0x1Bu; seq[1] = '['; seq[2] = '2'; seq[3] = '4'; seq[4] = '~'; len = 5u; break;
    default:
        if (k != 0u && k < 0x80u) {
            seq[0] = k;
            len = 1u;
        }
        break;
    }

    for (i = 0u; i < len; i++) {
        g_io_buf[i] = seq[i];
    }
    return len;
}

/* PrintChar() state machine from client/parser.c */
TCCLNT_EXPORT void tcclnt_print_char(uint32_t ch) {
    uint8_t c = (uint8_t)(ch & 0xFFu);

    if (c == 0x1Bu) {
        g_in_escape = 1u;
        g_escape_buf[0] = c;
        g_escape_index = 1u;
        return;
    }
    if (g_in_escape != 0u) {
        if (g_escape_index == TCCLNT_MAX_TERMINAL_WIDTH) {
            g_in_escape = 0u;
            g_escape_index = 0u;
            return;
        }
        g_escape_buf[g_escape_index] = c;
        g_escape_index++;
        if (tc_final_character(c)) {
            if (c == (uint8_t)'m') {
                g_last_char_m = 1u;
            }
            tc_process_escape_sequence(g_escape_buf, g_escape_index);
            g_in_escape = 0u;
            g_escape_index = 0u;
        }
        return;
    }
    if (g_last_char_m != 0u && c == 0x0Fu) {
        g_last_char_m = 0u;
        return;
    }
    tc_output_console(c);
}

TCCLNT_EXPORT void tcclnt_feed_stream(uint32_t len) {
    uint32_t i;
    if (len > TCCLNT_MAX_BUFFER_SIZE) {
        len = TCCLNT_MAX_BUFFER_SIZE;
    }
    for (i = 0u; i < len; i++) {
        tcclnt_print_char((uint32_t)g_io_buf[i]);
    }
}

/* Outbound ring buffer mirroring inputUpdate() -> send() */
TCCLNT_EXPORT uint32_t tcclnt_tx_push(uint32_t byte) {
    if (g_tx_count >= TCCLNT_RING_SIZE) {
        return 0u;
    }
    g_tx_ring[g_tx_head] = (uint8_t)(byte & 0xFFu);
    g_tx_head = (g_tx_head + 1u) & TCCLNT_RING_MASK;
    g_tx_count++;
    return 1u;
}

TCCLNT_EXPORT uint32_t tcclnt_tx_pop(void) {
    uint8_t b;
    if (g_tx_count == 0u) {
        return 0xFFFFFFFFu;
    }
    b = g_tx_ring[g_tx_tail];
    g_tx_tail = (g_tx_tail + 1u) & TCCLNT_RING_MASK;
    g_tx_count--;
    return (uint32_t)b;
}

TCCLNT_EXPORT uint32_t tcclnt_tx_count(void) {
    return g_tx_count;
}

TCCLNT_EXPORT void tcclnt_tx_clear(void) {
    g_tx_head = 0u;
    g_tx_tail = 0u;
    g_tx_count = 0u;
}

/* State getters */
TCCLNT_EXPORT uint32_t tcclnt_get_cursor_x(void)        { return g_cursor_x; }
TCCLNT_EXPORT uint32_t tcclnt_get_cursor_y(void)        { return g_cursor_y; }
TCCLNT_EXPORT uint32_t tcclnt_get_scroll_top(void)      { return g_scroll_top; }
TCCLNT_EXPORT uint32_t tcclnt_get_scroll_bottom(void)   { return g_scroll_bottom; }
TCCLNT_EXPORT uint32_t tcclnt_get_attr(void)            { return g_current_attr; }
TCCLNT_EXPORT uint32_t tcclnt_get_console_mode(void)    { return g_console_mode; }
TCCLNT_EXPORT uint32_t tcclnt_get_in_escape(void)       { return g_in_escape; }
TCCLNT_EXPORT uint32_t tcclnt_get_last_char_m(void)     { return g_last_char_m; }
TCCLNT_EXPORT uint32_t tcclnt_get_server_ip(void)       { return g_server_ip; }
TCCLNT_EXPORT uint32_t tcclnt_get_server_port(void)     { return g_server_port; }
TCCLNT_EXPORT uint32_t tcclnt_get_session_state(void)   { return g_session_state; }
TCCLNT_EXPORT uint32_t tcclnt_get_exit_requested(void)  { return g_exit_requested; }
TCCLNT_EXPORT uint32_t tcclnt_get_esc_seq_count(void)   { return g_esc_seq_count; }
TCCLNT_EXPORT uint32_t tcclnt_get_scroll_count(void)    { return g_scroll_count; }

TCCLNT_EXPORT uint32_t tcclnt_get_cell_char(uint32_t x, uint32_t y) {
    if (x >= TCCLNT_MAX_TERMINAL_WIDTH || y >= TCCLNT_MAX_TERMINAL_HEIGHT) {
        return 0u;
    }
    return (uint32_t)g_screen_chars[y * TCCLNT_MAX_TERMINAL_WIDTH + x];
}

TCCLNT_EXPORT uint32_t tcclnt_get_cell_attr(uint32_t x, uint32_t y) {
    if (x >= TCCLNT_MAX_TERMINAL_WIDTH || y >= TCCLNT_MAX_TERMINAL_HEIGHT) {
        return 0u;
    }
    return (uint32_t)g_screen_attrs[y * TCCLNT_MAX_TERMINAL_WIDTH + x];
}

TCCLNT_EXPORT uint32_t tcclnt_get_version(void) {
    return 0x05010001u; /* NT 5.1 tcclnt port v1 */
}
