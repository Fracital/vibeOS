/*
 * NT 5.1 (Windows XP SP1) Remote Boot OS Display Utility (osdisp)
 * Standalone freestanding C->WASM port.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   base/remoteboot/osdisp/osdisp.c
 *     - main(): 81x25 console sizing, NextScreen dispatch (REBOOT, LAUNCH,
 *       empty string, or "<name>.osc" transition)
 *     - TextGetCursorPosition / TextSetCursorPosition
 *     - TextGetCurrentAttribute / TextSetCurrentAttribute
 *     - TextCharOut / TextClearToEndOfLine / TextClearFromStartOfLine
 *     - TextClearToEndOfDisplay / TextClearDisplay
 *     - BiosConsoleWrite() (from ..\lib\i386\biosdrv.c): ESC '[' CSI parser,
 *       SGR attributes (0, 1, 4, 5, 7, 10..19, 30..37, 40..47), J/K/H commands,
 *       font selection space sequence, TranslateColor[] ANSI-to-VGA table
 *     - BiosConsoleGetKey(): scancode/ASCII packing and Shift+Tab 0x0F00 case
 *     - BiosConsoleGetCounter(): millisecond to 18.2 Hz BIOS tick conversion
 *     - BlpPositionCursor / BlpClearScreen (from ..\lib\regboot.c)
 *   base/remoteboot/osdisp/sources
 *     - TARGETNAME=osdisp, MAJORCOMP=tcpcmd, MINORCOMP=osdisp, UMTYPE=console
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
/* NT 5.1 constants from base/remoteboot/osdisp/osdisp.c                     */
/* ------------------------------------------------------------------------- */

#define OSDISP_DEFAULT_WIDTH            81u
#define OSDISP_DEFAULT_HEIGHT           25u
#define OSDISP_MAX_WIDTH                81u
#define OSDISP_MAX_HEIGHT               25u
#define OSDISP_MAX_CELLS                (OSDISP_MAX_WIDTH * OSDISP_MAX_HEIGHT)

#define OSDISP_DEFAULT_ATTR             0x07u

#define OSDISP_CSI                      0x95u
#define OSDISP_ASCI_ESC                 0x1Bu
#define OSDISP_SGR_NORMAL               0u
#define OSDISP_SGR_INVERSE              7u

#define OSDISP_CONTROL_SEQ_MAX_PARAM    10u
#define OSDISP_KEY_INPUT_BUFFER_SIZE    16u
#define OSDISP_SHIFT_TAB_KEY            0x0F00u
#define OSDISP_SHIFT_PRESSED            0x0010u

#define OSDISP_CRED_FIELD_SIZE          64u
#define OSDISP_OUTPUT_STRING_SIZE       1024u

/* NextScreen dispatch results matching main() in osdisp.c */
#define OSDISP_ACTION_EMPTY             0u
#define OSDISP_ACTION_REBOOT            1u
#define OSDISP_ACTION_LAUNCH            2u
#define OSDISP_ACTION_NEXT_SCREEN       3u

/* Credential field selectors for DomainName / UserName / Password */
#define OSDISP_CRED_DOMAIN              0u
#define OSDISP_CRED_USERNAME            1u
#define OSDISP_CRED_PASSWORD            2u

/* ANSI color index (0..7) to VGA attribute nibble translation (osdisp.c) */
static const uint8_t g_TranslateColor[8] = {
    0u, 4u, 2u, 6u, 1u, 5u, 3u, 7u
};

/* ------------------------------------------------------------------------- */
/* Static state buffers (no heap)                                            */
/* ------------------------------------------------------------------------- */

static uint8_t g_DomainName[OSDISP_CRED_FIELD_SIZE];
static uint8_t g_UserName[OSDISP_CRED_FIELD_SIZE];
static uint8_t g_Password[OSDISP_CRED_FIELD_SIZE];

static uint8_t g_OutputString[OSDISP_OUTPUT_STRING_SIZE];
static uint8_t g_IoBuffer[OSDISP_OUTPUT_STRING_SIZE];

static uint8_t g_ScreenChars[OSDISP_MAX_CELLS];
static uint8_t g_ScreenAttrs[OSDISP_MAX_CELLS];

static uint32_t g_TextColumn = 0u;
static uint32_t g_TextRow = 0u;
static uint32_t g_ScreenWidthCells = OSDISP_DEFAULT_WIDTH;
static uint32_t g_ScreenHeightCells = OSDISP_DEFAULT_HEIGHT;
static uint8_t g_TextCurrentAttribute = OSDISP_DEFAULT_ATTR;

/* Static console I/O parser state from osdisp.c */
static uint8_t g_ControlSequence = 0u;
static uint8_t g_EscapeSequence = 0u;
static uint8_t g_FontSelection = 0u;
static uint8_t g_HighIntensity = 0u;
static uint8_t g_Blink = 0u;
static uint32_t g_PCount = 0u;
static uint32_t g_Parameter[OSDISP_CONTROL_SEQ_MAX_PARAM];

/* Key input ring buffer from osdisp.c */
static uint8_t g_KeyBuffer[OSDISP_KEY_INPUT_BUFFER_SIZE];
static uint32_t g_KeyBufferStart = 0u;
static uint32_t g_KeyBufferEnd = 0u;

static uint32_t g_LastBytesWritten = 0u;
static uint32_t g_EscapeCount = 0u;

/* ------------------------------------------------------------------------- */
/* Static byte helpers (avoid clang libc intrinsic calls)                    */
/* ------------------------------------------------------------------------- */

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint32_t str_eq_lit(const uint8_t *s, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (s[i] != (uint8_t)lit[i]) {
            return 0u;
        }
        i++;
    }
    return (s[i] == 0u) ? 1u : 0u;
}

static uint32_t clamp_col(uint32_t col) {
    if (g_ScreenWidthCells == 0u) {
        return 0u;
    }
    if (col >= g_ScreenWidthCells) {
        return g_ScreenWidthCells - 1u;
    }
    return col;
}

static uint32_t clamp_row(uint32_t row) {
    if (g_ScreenHeightCells == 0u) {
        return 0u;
    }
    if (row >= g_ScreenHeightCells) {
        return g_ScreenHeightCells - 1u;
    }
    return row;
}

static uint32_t cell_index(uint32_t col, uint32_t row) {
    return (row * OSDISP_MAX_WIDTH) + col;
}

static void write_cell(uint32_t col, uint32_t row, uint8_t ch, uint8_t attr) {
    if ((col < g_ScreenWidthCells) && (row < g_ScreenHeightCells)) {
        uint32_t idx = cell_index(col, row);
        g_ScreenChars[idx] = ch;
        g_ScreenAttrs[idx] = attr;
    }
}

static uint32_t append_dec_u32(uint8_t *dst, uint32_t pos, uint32_t max_len, uint32_t val) {
    uint8_t tmp[10];
    uint32_t n = 0u;
    if (val == 0u) {
        if (pos < max_len) {
            dst[pos++] = (uint8_t)'0';
        }
        return pos;
    }
    while ((val > 0u) && (n < 10u)) {
        tmp[n++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }
    while (n > 0u) {
        n--;
        if (pos < max_len) {
            dst[pos++] = tmp[n];
        }
    }
    return pos;
}

/* ------------------------------------------------------------------------- */
/* Internal Text* routines matching osdisp.c                                 */
/* ------------------------------------------------------------------------- */

static void text_set_cursor_position(uint32_t x, uint32_t y) {
    g_TextColumn = clamp_col(x);
    g_TextRow = clamp_row(y);
}

static void text_scroll_up_one(void) {
    uint32_t r;
    uint32_t c;
    for (r = 1u; r < g_ScreenHeightCells; r++) {
        for (c = 0u; c < g_ScreenWidthCells; c++) {
            uint32_t dst = cell_index(c, r - 1u);
            uint32_t src = cell_index(c, r);
            g_ScreenChars[dst] = g_ScreenChars[src];
            g_ScreenAttrs[dst] = g_ScreenAttrs[src];
        }
    }
    if (g_ScreenHeightCells > 0u) {
        uint32_t last = g_ScreenHeightCells - 1u;
        for (c = 0u; c < g_ScreenWidthCells; c++) {
            write_cell(c, last, (uint8_t)' ', g_TextCurrentAttribute);
        }
    }
}

static void text_char_out(uint8_t ch) {
    if (ch == (uint8_t)'\r') {
        g_TextColumn = 0u;
        return;
    }
    if (ch == (uint8_t)'\n') {
        g_TextRow++;
        if (g_TextRow >= g_ScreenHeightCells) {
            text_scroll_up_one();
            g_TextRow = (g_ScreenHeightCells > 0u) ? (g_ScreenHeightCells - 1u) : 0u;
        }
        return;
    }
    write_cell(g_TextColumn, g_TextRow, ch, g_TextCurrentAttribute);
    g_TextColumn++;
    if (g_TextColumn >= g_ScreenWidthCells) {
        g_TextColumn = 0u;
        g_TextRow++;
        if (g_TextRow >= g_ScreenHeightCells) {
            text_scroll_up_one();
            g_TextRow = (g_ScreenHeightCells > 0u) ? (g_ScreenHeightCells - 1u) : 0u;
        }
    }
}

static void text_clear_to_end_of_line(void) {
    uint32_t c;
    for (c = g_TextColumn; c < g_ScreenWidthCells; c++) {
        write_cell(c, g_TextRow, (uint8_t)' ', g_TextCurrentAttribute);
    }
}

static void text_clear_from_start_of_line(void) {
    uint32_t c;
    for (c = 0u; c < g_TextColumn; c++) {
        write_cell(c, g_TextRow, (uint8_t)' ', g_TextCurrentAttribute);
    }
}

static void text_clear_to_end_of_display(void) {
    uint32_t r;
    uint32_t c;
    text_clear_to_end_of_line();
    for (r = g_TextRow + 1u; r < g_ScreenHeightCells; r++) {
        for (c = 0u; c < g_ScreenWidthCells; c++) {
            write_cell(c, r, (uint8_t)' ', g_TextCurrentAttribute);
        }
    }
}

static void text_clear_display(void) {
    uint32_t r;
    uint32_t c;
    for (r = 0u; r < g_ScreenHeightCells; r++) {
        for (c = 0u; c < g_ScreenWidthCells; c++) {
            write_cell(c, r, (uint8_t)' ', g_TextCurrentAttribute);
        }
    }
    text_set_cursor_position(0u, 0u);
}

/* ------------------------------------------------------------------------- */
/* BiosConsoleWrite() single-byte ANSI/VT state machine from osdisp.c        */
/* ------------------------------------------------------------------------- */

static void apply_sgr(void) {
    uint32_t index;
    uint8_t a;

    /*
     * Per osdisp.c: Blink and HighIntensity are cleared each time a new
     * SGR sequence starts, unless re-enabled inside the parameter list.
     */
    g_HighIntensity = 0u;
    g_Blink = 0u;

    for (index = 0u; index <= g_PCount; index++) {
        uint32_t p = g_Parameter[index];
        switch (p) {
        case 0u:
            g_TextCurrentAttribute = OSDISP_DEFAULT_ATTR;
            g_HighIntensity = 0u;
            g_Blink = 0u;
            break;
        case 1u:
            g_TextCurrentAttribute = 0x0Fu;
            g_HighIntensity = 1u;
            break;
        case 4u:
            /* Underline is a no-op in osdisp.c */
            break;
        case 5u:
            g_TextCurrentAttribute = 0x87u;
            g_Blink = 1u;
            break;
        case 7u:
            g_TextCurrentAttribute = 0x70u;
            g_HighIntensity = 0u;
            g_Blink = 0u;
            break;
        case 10u: case 11u: case 12u: case 13u: case 14u:
        case 15u: case 16u: case 17u: case 18u: case 19u:
            /* Font selection not implemented in osdisp.c */
            break;
        case 30u: case 31u: case 32u: case 33u:
        case 34u: case 35u: case 36u: case 37u:
            a = g_TextCurrentAttribute;
            a &= 0x70u;
            a |= g_TranslateColor[p - 30u];
            if (g_HighIntensity != 0u) {
                a |= 0x08u;
            }
            if (g_Blink != 0u) {
                a |= 0x80u;
            }
            g_TextCurrentAttribute = a;
            break;
        case 40u: case 41u: case 42u: case 43u:
        case 44u: case 45u: case 46u: case 47u:
            a = g_TextCurrentAttribute;
            a &= 0x8Fu;
            a |= (uint8_t)(g_TranslateColor[p - 40u] << 4u);
            g_TextCurrentAttribute = a;
            break;
        default:
            break;
        }
    }
}

static void console_write_byte(uint8_t ch) {
    if (g_ControlSequence != 0u) {
        if ((ch >= (uint8_t)'0') && (ch <= (uint8_t)'9')) {
            g_Parameter[g_PCount] = (g_Parameter[g_PCount] * 10u) + (uint32_t)(ch - (uint8_t)'0');
            return;
        }
        if (g_FontSelection != 0u) {
            g_ControlSequence = 0u;
            g_FontSelection = 0u;
            return;
        }

        switch (ch) {
        case (uint8_t)';':
            /*
             * Original osdisp.c clamps PCount > CONTROL_SEQUENCE_MAX_PARAMETER,
             * which can index Parameter[10] out of bounds; clamp to MAX - 1.
             */
            g_PCount++;
            if (g_PCount >= OSDISP_CONTROL_SEQ_MAX_PARAM) {
                g_PCount = OSDISP_CONTROL_SEQ_MAX_PARAM - 1u;
            }
            g_Parameter[g_PCount] = 0u;
            break;
        case (uint8_t)'J':
            if (g_Parameter[0] == 0u) {
                text_clear_to_end_of_display();
            } else if (g_Parameter[0] == 1u) {
                /* Erase from beginning of screen is a no-op in osdisp.c */
            } else {
                text_clear_display();
            }
            g_ControlSequence = 0u;
            g_EscapeCount++;
            break;
        case (uint8_t)'K':
            if (g_Parameter[0] == 0u) {
                text_clear_to_end_of_line();
            } else if (g_Parameter[0] == 1u) {
                text_clear_from_start_of_line();
            } else {
                text_clear_from_start_of_line();
                text_clear_to_end_of_line();
            }
            g_ControlSequence = 0u;
            g_EscapeCount++;
            break;
        case (uint8_t)'H': {
            uint32_t row = (g_Parameter[0] > 0u) ? (g_Parameter[0] - 1u) : 0u;
            uint32_t col = (g_PCount >= 1u && g_Parameter[1] > 0u) ? (g_Parameter[1] - 1u) : 0u;
            text_set_cursor_position(col, row);
            g_ControlSequence = 0u;
            g_EscapeCount++;
            break;
        }
        case (uint8_t)' ':
            g_FontSelection = 1u;
            break;
        case (uint8_t)'m':
            apply_sgr();
            g_ControlSequence = 0u;
            g_EscapeCount++;
            break;
        default:
            g_ControlSequence = 0u;
            break;
        }
        return;
    }

    if (g_EscapeSequence != 0u) {
        if (ch == (uint8_t)'[') {
            g_ControlSequence = 1u;
            g_PCount = 0u;
            g_Parameter[0] = 0u;
            if (OSDISP_CONTROL_SEQ_MAX_PARAM > 1u) {
                g_Parameter[1] = 0u;
            }
        }
        g_EscapeSequence = 0u;
        return;
    }

    if (ch == OSDISP_ASCI_ESC) {
        g_EscapeSequence = 1u;
        return;
    }

    text_char_out(ch);
}

static uint32_t console_write_buf(const uint8_t *buf, uint32_t length) {
    uint32_t i;
    for (i = 0u; i < length; i++) {
        console_write_byte(buf[i]);
    }
    g_LastBytesWritten = length;
    return length;
}

/* ------------------------------------------------------------------------- */
/* Exported WASM API                                                         */
/* ------------------------------------------------------------------------- */

WASM_EXPORT void osdisp_reset(void) {
    uint32_t i;
    g_ScreenWidthCells = OSDISP_DEFAULT_WIDTH;
    g_ScreenHeightCells = OSDISP_DEFAULT_HEIGHT;
    g_TextCurrentAttribute = OSDISP_DEFAULT_ATTR;
    g_TextColumn = 0u;
    g_TextRow = 0u;

    g_ControlSequence = 0u;
    g_EscapeSequence = 0u;
    g_FontSelection = 0u;
    g_HighIntensity = 0u;
    g_Blink = 0u;
    g_PCount = 0u;
    for (i = 0u; i < OSDISP_CONTROL_SEQ_MAX_PARAM; i++) {
        g_Parameter[i] = 0u;
    }

    zero_bytes(g_KeyBuffer, OSDISP_KEY_INPUT_BUFFER_SIZE);
    g_KeyBufferStart = 0u;
    g_KeyBufferEnd = 0u;

    zero_bytes(g_DomainName, OSDISP_CRED_FIELD_SIZE);
    zero_bytes(g_UserName, OSDISP_CRED_FIELD_SIZE);
    zero_bytes(g_Password, OSDISP_CRED_FIELD_SIZE);
    zero_bytes(g_OutputString, OSDISP_OUTPUT_STRING_SIZE);
    zero_bytes(g_IoBuffer, OSDISP_OUTPUT_STRING_SIZE);

    g_LastBytesWritten = 0u;
    g_EscapeCount = 0u;

    text_clear_display();
}

WASM_EXPORT uint32_t osdisp_set_screen_size(uint32_t width, uint32_t height) {
    if ((width == 0u) || (width > OSDISP_MAX_WIDTH) ||
        (height == 0u) || (height > OSDISP_MAX_HEIGHT)) {
        return 0u;
    }
    g_ScreenWidthCells = width;
    g_ScreenHeightCells = height;
    text_clear_display();
    return 1u;
}

WASM_EXPORT uint32_t osdisp_get_screen_width(void) {
    return g_ScreenWidthCells;
}

WASM_EXPORT uint32_t osdisp_get_screen_height(void) {
    return g_ScreenHeightCells;
}

WASM_EXPORT uint32_t osdisp_get_cursor_x(void) {
    return g_TextColumn;
}

WASM_EXPORT uint32_t osdisp_get_cursor_y(void) {
    return g_TextRow;
}

WASM_EXPORT void osdisp_set_cursor_position(uint32_t x, uint32_t y) {
    text_set_cursor_position(x, y);
}

WASM_EXPORT uint32_t osdisp_get_attribute(void) {
    return (uint32_t)g_TextCurrentAttribute;
}

WASM_EXPORT void osdisp_set_attribute(uint8_t attr) {
    g_TextCurrentAttribute = attr;
}

WASM_EXPORT uint32_t osdisp_translate_color(uint32_t ansi_color) {
    return (uint32_t)g_TranslateColor[ansi_color & 7u];
}

WASM_EXPORT uint32_t osdisp_get_cell_char(uint32_t col, uint32_t row) {
    if ((col >= g_ScreenWidthCells) || (row >= g_ScreenHeightCells)) {
        return 0u;
    }
    return (uint32_t)g_ScreenChars[cell_index(col, row)];
}

WASM_EXPORT uint32_t osdisp_get_cell_attr(uint32_t col, uint32_t row) {
    if ((col >= g_ScreenWidthCells) || (row >= g_ScreenHeightCells)) {
        return 0u;
    }
    return (uint32_t)g_ScreenAttrs[cell_index(col, row)];
}

WASM_EXPORT uint32_t osdisp_get_char_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)g_ScreenChars;
}

WASM_EXPORT uint32_t osdisp_get_attr_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)g_ScreenAttrs;
}

WASM_EXPORT uint32_t osdisp_get_io_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)g_IoBuffer;
}

WASM_EXPORT uint32_t osdisp_get_io_buffer_size(void) {
    return OSDISP_OUTPUT_STRING_SIZE;
}

WASM_EXPORT uint32_t osdisp_get_output_string_ptr(void) {
    return (uint32_t)(uintptr_t)g_OutputString;
}

WASM_EXPORT void osdisp_clear_display(void) {
    text_clear_display();
}

WASM_EXPORT void osdisp_clear_to_end_of_display(void) {
    text_clear_to_end_of_display();
}

WASM_EXPORT void osdisp_clear_to_end_of_line(void) {
    text_clear_to_end_of_line();
}

WASM_EXPORT void osdisp_clear_from_start_of_line(void) {
    text_clear_from_start_of_line();
}

WASM_EXPORT void osdisp_write_byte(uint8_t ch) {
    console_write_byte(ch);
    g_LastBytesWritten = 1u;
}

WASM_EXPORT uint32_t osdisp_write_io(uint32_t length) {
    if (length > OSDISP_OUTPUT_STRING_SIZE) {
        length = OSDISP_OUTPUT_STRING_SIZE;
    }
    return console_write_buf(g_IoBuffer, length);
}

/* BlpPositionCursor() from ..\lib\regboot.c: formats ESC[<row>;<col>H */
WASM_EXPORT uint32_t osdisp_position_cursor_esc(uint32_t col, uint32_t row) {
    uint32_t pos = 0u;
    g_IoBuffer[pos++] = OSDISP_ASCI_ESC;
    g_IoBuffer[pos++] = (uint8_t)'[';
    pos = append_dec_u32(g_IoBuffer, pos, OSDISP_OUTPUT_STRING_SIZE - 1u, row);
    g_IoBuffer[pos++] = (uint8_t)';';
    pos = append_dec_u32(g_IoBuffer, pos, OSDISP_OUTPUT_STRING_SIZE - 1u, col);
    g_IoBuffer[pos++] = (uint8_t)'H';
    g_IoBuffer[pos] = 0u;
    return console_write_buf(g_IoBuffer, pos);
}

/* BlpClearScreen() from ..\lib\regboot.c: formats ESC[2J */
WASM_EXPORT uint32_t osdisp_clear_screen_esc(void) {
    g_IoBuffer[0] = OSDISP_ASCI_ESC;
    g_IoBuffer[1] = (uint8_t)'[';
    g_IoBuffer[2] = (uint8_t)'2';
    g_IoBuffer[3] = (uint8_t)'J';
    g_IoBuffer[4] = 0u;
    return console_write_buf(g_IoBuffer, 4u);
}

/*
 * BiosConsoleGetKey() scancode/ASCII packing from osdisp.c.
 * Special-cases Shift+Tab (0x09 + SHIFT_PRESSED) to 0x0F00.
 */
WASM_EXPORT uint32_t osdisp_encode_key(
    uint32_t scan_code,
    uint8_t ascii_char,
    uint32_t control_key_state
) {
    if ((ascii_char == 0x09u) && ((control_key_state & OSDISP_SHIFT_PRESSED) != 0u)) {
        return OSDISP_SHIFT_TAB_KEY;
    }
    return ((scan_code & 0xFFu) << 8u) + (uint32_t)ascii_char;
}

WASM_EXPORT uint32_t osdisp_key_push(uint8_t ch) {
    uint32_t next = (g_KeyBufferEnd + 1u) & (OSDISP_KEY_INPUT_BUFFER_SIZE - 1u);
    if (next == g_KeyBufferStart) {
        return 0u;
    }
    g_KeyBuffer[g_KeyBufferEnd] = ch;
    g_KeyBufferEnd = next;
    return 1u;
}

WASM_EXPORT uint32_t osdisp_key_pop(void) {
    uint8_t ch;
    if (g_KeyBufferStart == g_KeyBufferEnd) {
        return 0u;
    }
    ch = g_KeyBuffer[g_KeyBufferStart];
    g_KeyBufferStart = (g_KeyBufferStart + 1u) & (OSDISP_KEY_INPUT_BUFFER_SIZE - 1u);
    return (uint32_t)ch;
}

WASM_EXPORT uint32_t osdisp_key_count(void) {
    return (g_KeyBufferEnd - g_KeyBufferStart) & (OSDISP_KEY_INPUT_BUFFER_SIZE - 1u);
}

/*
 * BiosConsoleGetCounter() from osdisp.c:
 * Converts millisecond tick count to an 18.2 Hz BIOS counter without 64-bit math.
 */
WASM_EXPORT uint32_t osdisp_get_counter(uint32_t tick_ms) {
    uint32_t q = tick_ms / 10000u;
    uint32_t r = tick_ms % 10000u;
    return (q * 182u) + ((r * 182u) / 10000u);
}

/*
 * NextScreen dispatch from main() in osdisp.c:
 * Copies up to the first '\n' from g_IoBuffer into g_OutputString.
 * Returns EMPTY/REBOOT/LAUNCH/NEXT_SCREEN; appends ".osc" for NEXT_SCREEN.
 */
WASM_EXPORT uint32_t osdisp_classify_next_screen(uint32_t length) {
    uint32_t i;
    uint32_t out_len = 0u;
    uint32_t max_copy = OSDISP_OUTPUT_STRING_SIZE - 5u;

    if (length > OSDISP_OUTPUT_STRING_SIZE) {
        length = OSDISP_OUTPUT_STRING_SIZE;
    }
    if (length > max_copy) {
        length = max_copy;
    }

    for (i = 0u; i < length; i++) {
        uint8_t c = g_IoBuffer[i];
        if ((c == 0u) || (c == (uint8_t)'\n')) {
            break;
        }
        g_OutputString[out_len++] = c;
    }
    g_OutputString[out_len] = 0u;

    if (out_len == 0u) {
        return OSDISP_ACTION_EMPTY;
    }
    if (str_eq_lit(g_OutputString, "REBOOT") != 0u) {
        return OSDISP_ACTION_REBOOT;
    }
    if (str_eq_lit(g_OutputString, "LAUNCH") != 0u) {
        return OSDISP_ACTION_LAUNCH;
    }

    g_OutputString[out_len++] = (uint8_t)'.';
    g_OutputString[out_len++] = (uint8_t)'o';
    g_OutputString[out_len++] = (uint8_t)'s';
    g_OutputString[out_len++] = (uint8_t)'c';
    g_OutputString[out_len] = 0u;
    return OSDISP_ACTION_NEXT_SCREEN;
}

WASM_EXPORT uint32_t osdisp_set_credential(uint32_t field_id, uint32_t length) {
    uint8_t *dst;
    uint32_t i;

    if (field_id == OSDISP_CRED_DOMAIN) {
        dst = g_DomainName;
    } else if (field_id == OSDISP_CRED_USERNAME) {
        dst = g_UserName;
    } else if (field_id == OSDISP_CRED_PASSWORD) {
        dst = g_Password;
    } else {
        return 0u;
    }

    if (length >= OSDISP_CRED_FIELD_SIZE) {
        length = OSDISP_CRED_FIELD_SIZE - 1u;
    }
    for (i = 0u; i < length; i++) {
        dst[i] = g_IoBuffer[i];
    }
    dst[length] = 0u;
    return length;
}

WASM_EXPORT uint32_t osdisp_get_credential_ptr(uint32_t field_id) {
    if (field_id == OSDISP_CRED_DOMAIN) {
        return (uint32_t)(uintptr_t)g_DomainName;
    }
    if (field_id == OSDISP_CRED_USERNAME) {
        return (uint32_t)(uintptr_t)g_UserName;
    }
    if (field_id == OSDISP_CRED_PASSWORD) {
        return (uint32_t)(uintptr_t)g_Password;
    }
    return 0u;
}

WASM_EXPORT uint32_t osdisp_get_parser_state(void) {
    uint32_t flags = 0u;
    if (g_ControlSequence != 0u) flags |= 1u;
    if (g_EscapeSequence != 0u)  flags |= 2u;
    if (g_FontSelection != 0u)   flags |= 4u;
    if (g_HighIntensity != 0u)   flags |= 8u;
    if (g_Blink != 0u)           flags |= 16u;
    return flags | (g_PCount << 8u);
}

WASM_EXPORT uint32_t osdisp_get_parameter(uint32_t index) {
    if (index >= OSDISP_CONTROL_SEQ_MAX_PARAM) {
        return 0u;
    }
    return g_Parameter[index];
}

WASM_EXPORT uint32_t osdisp_get_last_bytes_written(void) {
    return g_LastBytesWritten;
}

WASM_EXPORT uint32_t osdisp_get_escape_count(void) {
    return g_EscapeCount;
}
