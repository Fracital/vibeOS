/*
 * NT 5.1 (Windows XP SP1) ANSI.SYS core parser, SGR, cursor, and erase helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/dev/ansi/ansi.inc:
 *       CR (13), BACKSP (8), ESC_CHAR (1Bh), ASNMAX (400),
 *       DEFAULT_LENGTH (25), MODE7 (7), MODE13 (13), MODE19 (19),
 *       OFF (0), ON (1), REQ_CRSR_POS (3).
 *   - base/mvdm/dos/v86/dev/ansi/ansi.asm:
 *       CMDTABL final bytes: A (CUU), B (CUD), C (CUF), D (CUB), H/f (CUP),
 *         J (ED), K (EL), R (CPR), h (SM), l (RM), m (SGR), n (DSR),
 *         p (KEYASN), q (EXTKEY), s (PSCP), u (PRCP).
 *       GRMODE table (lines 163-185): SGR mask/set pairs for
 *         0, 1, 4, 5, 7, 8, 30..37, 40..47 (RGB-to-BGR CGA/VGA order).
 *       State machine: S1 (GROUND), S2 (ESC), S3 (CSI_PARAM), S4 (CSI_STRING).
 *       WRAP variable: 0 = wrap enabled, 1 = no wrap (SM ESC[=7h clears,
 *         RM ESC[=7l sets).
 *       ATTR default: 00000111B (0x07).
 *       MAXCOL default: 79 (80 columns).
 *       REPORT buffer: ESC '[00;00R' CR (9 bytes, 1-based row/col).
 *       BIN2ASC, SGR, MOVCUR, CUP, CUU, CUD, CUF, CUB, PSCP, PRCP,
 *         ED, EL (0/1/2 variants from IFDEF JAPAN block), DSR, SM, RM,
 *         EXTKEY, KEYASN.
 *   - base/mvdm/dos/v86/dev/ansi/ansivid.inc:
 *       VGA_TABLE mode entries for modes 0..3, 7, 13..19.
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from ansi.inc and ansi.asm ---- */

#define ANSI_ESC_CHAR       0x1Bu
#define ANSI_CR             13u
#define ANSI_LF             10u
#define ANSI_BS             8u
#define ANSI_BEL            7u

#define ANSI_ASNMAX         400u  /* ASNMAX in ansi.inc */
#define ANSI_DEFAULT_LEN    25u   /* DEFAULT_LENGTH in ansi.inc */
#define ANSI_DEFAULT_COLS   80u   /* MAXCOL + 1 (79 + 1) in ansi.asm */
#define ANSI_DEFAULT_ROWS   25u
#define ANSI_DEFAULT_ATTR   0x07u /* ATTR DB 00000111B in ansi.asm */
#define ANSI_DEFAULT_MODE   3u    /* MODE DB 3 in ansi.asm */

#define ANSI_MODE7          7u
#define ANSI_MODE13         13u
#define ANSI_MODE19         19u

/* Parser states corresponding to S1..S4 in ansi.asm */
#define ANSI_STATE_GROUND     0u  /* S1 */
#define ANSI_STATE_ESC        1u  /* S2 */
#define ANSI_STATE_CSI_PARAM  2u  /* S3 */
#define ANSI_STATE_CSI_STRING 3u  /* S4 */

/* Action codes returned by ansi_feed_byte */
#define ANSI_ACT_NONE       0u
#define ANSI_ACT_PRINT      1u
#define ANSI_ACT_CMD        2u

#define ANSI_MAX_PARAMS     64u
#define ANSI_SCRATCH_SIZE   256u
#define ANSI_DSR_LEN        9u

/* ---- Real NT 5.1 GRMODE table (ansi.asm lines 163-185) ----
 * Each entry is { sgr_code, and_mask, or_value }.
 * SGR applies: attr = (attr & and_mask) | or_value.
 * CGA/VGA text attributes use BGR bit order (bit0=B, bit1=G, bit2=R).
 */
struct ansi_grmode_entry {
    uint8_t code;
    uint8_t and_mask;
    uint8_t or_val;
};

static const struct ansi_grmode_entry g_grmode[] = {
    {  0u, 0x00u, 0x07u }, /* Reset: gray on black */
    {  1u, 0xFFu, 0x08u }, /* Bold / high intensity foreground */
    {  4u, 0xF8u, 0x01u }, /* Underscore (blue fg on color CGA/VGA) */
    {  5u, 0xFFu, 0x80u }, /* Blink */
    {  7u, 0xF8u, 0x70u }, /* Reverse video (black fg on gray bg) */
    {  8u, 0x88u, 0x00u }, /* Concealed (invisible) */
    { 30u, 0xF8u, 0x00u }, /* FG Black   */
    { 31u, 0xF8u, 0x04u }, /* FG Red     (R -> bit 2) */
    { 32u, 0xF8u, 0x02u }, /* FG Green   (G -> bit 1) */
    { 33u, 0xF8u, 0x06u }, /* FG Yellow  (R+G -> bits 2,1) */
    { 34u, 0xF8u, 0x01u }, /* FG Blue    (B -> bit 0) */
    { 35u, 0xF8u, 0x05u }, /* FG Magenta (R+B -> bits 2,0) */
    { 36u, 0xF8u, 0x03u }, /* FG Cyan    (G+B -> bits 1,0) */
    { 37u, 0xF8u, 0x07u }, /* FG White   */
    { 40u, 0x8Fu, 0x00u }, /* BG Black   */
    { 41u, 0x8Fu, 0x40u }, /* BG Red     */
    { 42u, 0x8Fu, 0x20u }, /* BG Green   */
    { 43u, 0x8Fu, 0x60u }, /* BG Yellow  */
    { 44u, 0x8Fu, 0x10u }, /* BG Blue    */
    { 45u, 0x8Fu, 0x50u }, /* BG Magenta */
    { 46u, 0x8Fu, 0x30u }, /* BG Cyan    */
    { 47u, 0x8Fu, 0x70u }  /* BG White   */
};

#define ANSI_GRMODE_COUNT (sizeof(g_grmode) / sizeof(g_grmode[0]))

/* ANSI RGB (0=blk, 1=red, 2=grn, 3=yel, 4=blu, 5=mag, 6=cyn, 7=wht)
 * to CGA/VGA BGR (0=blk, 1=blu, 2=grn, 3=cyn, 4=red, 5=mag, 6=yel, 7=wht).
 */
static const uint8_t g_rgb_to_bgr[8] = {
    0u, 4u, 2u, 6u, 1u, 5u, 3u, 7u
};

/* ---- Static driver state (no heap, no large stack frames) ---- */

static uint32_t g_state = ANSI_STATE_GROUND;
static uint32_t g_cols = ANSI_DEFAULT_COLS;
static uint32_t g_rows = ANSI_DEFAULT_ROWS;
static uint32_t g_col = 0u;
static uint32_t g_row = 0u;
static uint32_t g_saved_col = 0u;
static uint32_t g_saved_row = 0u;
static uint32_t g_wrap = 0u;       /* NT 5.1 WRAP: 0 = wrap, 1 = no wrap */
static uint32_t g_mode = ANSI_DEFAULT_MODE;
static uint32_t g_ext_key = 0u;    /* SWITCH_X (ESC[0q / ESC[1q) */
static uint8_t  g_attr = ANSI_DEFAULT_ATTR;

static uint8_t  g_quote = 0u;      /* INQ: '"' or '\'' while in CSI_STRING */
static uint8_t  g_prefix = 0u;     /* '=' or '?' if seen in CSI_PARAM */
static uint8_t  g_last_cmd = 0u;
static uint8_t  g_last_print = 0u;

static uint8_t  g_params[ANSI_MAX_PARAMS];
static uint32_t g_param_count = 0u; /* Active count (index of current param) */

static uint32_t g_erase_start = 0u;
static uint32_t g_erase_end = 0u;

static uint32_t g_keyasn_count = 0u;
static uint32_t g_keyasn_used = 4u; /* Initial ASNPTR DW 4 in ansi.asm */

static uint8_t  g_dsr_report[ANSI_DSR_LEN];
static uint8_t  g_scratch[ANSI_SCRATCH_SIZE];

/* ---- Internal helpers ---- */

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint32_t clamp_val(uint32_t v, uint32_t hi) {
    return (v > hi) ? hi : v;
}

static uint8_t sgr_apply_internal(uint8_t attr, uint8_t code) {
    uint32_t i;
    for (i = 0u; i < ANSI_GRMODE_COUNT; i++) {
        if (g_grmode[i].code == code) {
            return (uint8_t)((attr & g_grmode[i].and_mask) | g_grmode[i].or_val);
        }
    }
    return attr;
}

static void bin2asc_pair(uint32_t zero_based, uint8_t *tens, uint8_t *ones) {
    /* Mirrors BIN2ASC in ansi.asm (lines 1621-1627): 1-based two ASCII digits. */
    uint32_t v = (zero_based + 1u) % 100u;
    *tens = (uint8_t)('0' + (v / 10u));
    *ones = (uint8_t)('0' + (v % 10u));
}

static uint32_t format_dsr_internal(uint32_t row0, uint32_t col0) {
    /* Mirrors REPORT DB ESC_CHAR,'[00;00R',CR (ansi.asm line 401). */
    g_dsr_report[0] = ANSI_ESC_CHAR;
    g_dsr_report[1] = (uint8_t)'[';
    bin2asc_pair(row0, &g_dsr_report[2], &g_dsr_report[3]);
    g_dsr_report[4] = (uint8_t)';';
    bin2asc_pair(col0, &g_dsr_report[5], &g_dsr_report[6]);
    g_dsr_report[7] = (uint8_t)'R';
    g_dsr_report[8] = ANSI_CR;
    return ANSI_DSR_LEN;
}

static void calc_ed_internal(uint32_t mode, uint32_t col, uint32_t row,
                             uint32_t cols, uint32_t rows) {
    uint32_t total;
    uint32_t c;
    uint32_t r;
    uint32_t pos;

    if (cols == 0u || rows == 0u) {
        g_erase_start = 0u;
        g_erase_end = 0u;
        return;
    }
    total = cols * rows;
    c = clamp_val(col, cols - 1u);
    r = clamp_val(row, rows - 1u);
    pos = r * cols + c;

    if (mode == 0u) {
        /* ESC[0J: cursor to end of display (IFDEF JAPAN ED ed_func0). */
        g_erase_start = pos;
        g_erase_end = total;
    } else if (mode == 1u) {
        /* ESC[1J: start of display through cursor inclusive (ed_func1). */
        g_erase_start = 0u;
        g_erase_end = pos + 1u;
    } else {
        /* ESC[2J: entire display (ansi.asm ED). */
        g_erase_start = 0u;
        g_erase_end = total;
    }
}

static void calc_el_internal(uint32_t mode, uint32_t col, uint32_t row,
                             uint32_t cols, uint32_t rows) {
    uint32_t c;
    uint32_t r;
    uint32_t line_start;
    uint32_t line_end;

    if (cols == 0u || rows == 0u) {
        g_erase_start = 0u;
        g_erase_end = 0u;
        return;
    }
    c = clamp_val(col, cols - 1u);
    r = clamp_val(row, rows - 1u);
    line_start = r * cols;
    line_end = line_start + cols;

    if (mode == 0u) {
        /* ESC[0K: cursor to end of line (IFDEF JAPAN EL). */
        g_erase_start = line_start + c;
        g_erase_end = line_end;
    } else if (mode == 1u) {
        /* ESC[1K: start of line through cursor inclusive (el_func1). */
        g_erase_start = line_start;
        g_erase_end = line_start + c + 1u;
    } else {
        /* ESC[2K: entire line (el_func2). */
        g_erase_start = line_start;
        g_erase_end = line_end;
    }
}

static void move_cursor_internal(uint8_t dir, uint32_t count) {
    uint32_t n = (count == 0u) ? 1u : count;
    uint32_t max_col = (g_cols > 0u) ? (g_cols - 1u) : 0u;
    uint32_t max_row = (g_rows > 0u) ? (g_rows - 1u) : 0u;

    /* Mirrors MOVCUR/CUU/CUD/CUF/CUB in ansi.asm (lines 1363-1474). */
    switch (dir) {
    case 'A': /* CUU: up */
        g_row = (n > g_row) ? 0u : (g_row - n);
        break;
    case 'B': /* CUD: down */
        g_row = clamp_val(g_row + n, max_row);
        break;
    case 'C': /* CUF: forward */
        g_col = clamp_val(g_col + n, max_col);
        break;
    case 'D': /* CUB: back */
        g_col = (n > g_col) ? 0u : (g_col - n);
        break;
    default:
        break;
    }
}

static void exec_csi_cmd(uint8_t cmd) {
    uint32_t p0 = g_params[0];
    uint32_t p1 = (g_param_count >= 2u) ? g_params[1] : 0u;
    uint32_t n0 = (p0 == 0u) ? 1u : p0;
    uint32_t i;

    g_last_cmd = cmd;

    switch (cmd) {
    case 'A':
    case 'B':
    case 'C':
    case 'D':
        move_cursor_internal(cmd, n0);
        break;

    case 'H':
    case 'f': {
        /* CUP in ansi.asm (lines 1425-1452): 1-based row;col, 0 treated as 1. */
        uint32_t row1 = n0;
        uint32_t col1 = (p1 == 0u) ? 1u : p1;
        if (row1 <= g_rows && g_cols > 0u) {
            g_row = row1 - 1u;
            g_col = clamp_val(col1 - 1u, g_cols - 1u);
        }
        break;
    }

    case 's': /* PSCP */
        g_saved_col = g_col;
        g_saved_row = g_row;
        break;

    case 'u': /* PRCP */
        g_col = g_saved_col;
        g_row = g_saved_row;
        break;

    case 'J': /* ED */
        calc_ed_internal(p0, g_col, g_row, g_cols, g_rows);
        if (p0 == 2u) {
            /* ansi.asm ED homes cursor on ESC[2J. */
            g_col = 0u;
            g_row = 0u;
        }
        break;

    case 'K': /* EL */
        calc_el_internal(p0, g_col, g_row, g_cols, g_rows);
        break;

    case 'm': /* SGR (ansi.asm lines 1485-1506) */
        for (i = 0u; i < g_param_count; i++) {
            g_attr = sgr_apply_internal(g_attr, g_params[i]);
        }
        break;

    case 'h': /* SM (ansi.asm lines 1656-1695): wrap=0 on =7h */
    case 'l': /* RM (ansi.asm lines 1654-1695): wrap=1 on =7l */
        if (p0 < ANSI_MODE7 || (p0 >= ANSI_MODE13 && p0 <= ANSI_MODE19)) {
            g_mode = p0;
        } else if (p0 == 7u) {
            g_wrap = (cmd == (uint8_t)'l') ? 1u : 0u;
        }
        break;

    case 'n': /* DSR */
        format_dsr_internal(g_row, g_col);
        break;

    case 'q': /* EXTKEY (ansi.asm lines 1476-1484) */
        if (p0 == 0u) {
            g_ext_key = 0u;
        } else if (p0 == 1u) {
            g_ext_key = 1u;
        }
        break;

    case 'p': /* KEYASN: record bounded usage against ASNMAX */
        if (g_param_count >= 2u) {
            uint32_t entry_len = g_param_count + 1u;
            if (g_keyasn_used + entry_len < ANSI_ASNMAX) {
                g_keyasn_used += entry_len;
                g_keyasn_count++;
            }
        }
        break;

    case 'R': /* CPR: no-op on output stream */
    default:
        break;
    }
}

static void reset_params(void) {
    zero_bytes(g_params, ANSI_MAX_PARAMS);
    g_param_count = 1u;
    g_quote = 0u;
    g_prefix = 0u;
}

/* ---- Exported API ---- */

WASM_EXPORT void ansi_reset(void) {
    g_state = ANSI_STATE_GROUND;
    g_cols = ANSI_DEFAULT_COLS;
    g_rows = ANSI_DEFAULT_ROWS;
    g_col = 0u;
    g_row = 0u;
    g_saved_col = 0u;
    g_saved_row = 0u;
    g_wrap = 0u;
    g_mode = ANSI_DEFAULT_MODE;
    g_ext_key = 0u;
    g_attr = ANSI_DEFAULT_ATTR;
    g_last_cmd = 0u;
    g_last_print = 0u;
    g_erase_start = 0u;
    g_erase_end = 0u;
    g_keyasn_count = 0u;
    g_keyasn_used = 4u;
    reset_params();
    g_param_count = 0u;
    zero_bytes(g_dsr_report, ANSI_DSR_LEN);
    zero_bytes(g_scratch, ANSI_SCRATCH_SIZE);
}

WASM_EXPORT void ansi_set_dimensions(uint32_t cols, uint32_t rows) {
    if (cols > 0u) {
        g_cols = cols;
    }
    if (rows > 0u) {
        g_rows = rows;
    }
    g_col = clamp_val(g_col, g_cols - 1u);
    g_row = clamp_val(g_row, g_rows - 1u);
    g_saved_col = clamp_val(g_saved_col, g_cols - 1u);
    g_saved_row = clamp_val(g_saved_row, g_rows - 1u);
}

WASM_EXPORT uint32_t ansi_get_cols(void) { return g_cols; }
WASM_EXPORT uint32_t ansi_get_rows(void) { return g_rows; }
WASM_EXPORT uint32_t ansi_get_mode(void) { return g_mode; }
WASM_EXPORT uint32_t ansi_get_state(void) { return g_state; }
WASM_EXPORT uint32_t ansi_get_prefix(void) { return (uint32_t)g_prefix; }
WASM_EXPORT uint32_t ansi_get_last_cmd(void) { return (uint32_t)g_last_cmd; }
WASM_EXPORT uint32_t ansi_get_last_print(void) { return (uint32_t)g_last_print; }
WASM_EXPORT uint32_t ansi_get_param_count(void) { return g_param_count; }

WASM_EXPORT uint32_t ansi_get_param(uint32_t index) {
    if (index >= ANSI_MAX_PARAMS) {
        return 0u;
    }
    return (uint32_t)g_params[index];
}

WASM_EXPORT uint32_t ansi_is_known_cmd(uint8_t ch) {
    /* Mirrors CMDTABL in ansi.asm (lines 125-161). */
    switch (ch) {
    case 'A':
    case 'B':
    case 'C':
    case 'D':
    case 'H':
    case 'J':
    case 'K':
    case 'R':
    case 'f':
    case 'h':
    case 'l':
    case 'm':
    case 'n':
    case 'p':
    case 'q':
    case 's':
    case 'u':
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t ansi_get_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t ansi_sgr_apply(uint8_t current_attr, uint8_t sgr_code) {
    return (uint32_t)sgr_apply_internal(current_attr, sgr_code);
}

WASM_EXPORT uint32_t ansi_get_attr(void) { return (uint32_t)g_attr; }
WASM_EXPORT void ansi_set_attr(uint8_t attr) { g_attr = attr; }

WASM_EXPORT uint32_t ansi_rgb_to_vga_index(uint8_t ansi_color) {
    return (uint32_t)g_rgb_to_bgr[ansi_color & 7u];
}

WASM_EXPORT uint32_t ansi_get_col(void) { return g_col; }
WASM_EXPORT uint32_t ansi_get_row(void) { return g_row; }

WASM_EXPORT void ansi_set_cursor(uint32_t col, uint32_t row) {
    g_col = (g_cols > 0u) ? clamp_val(col, g_cols - 1u) : 0u;
    g_row = (g_rows > 0u) ? clamp_val(row, g_rows - 1u) : 0u;
}

WASM_EXPORT void ansi_save_cursor(void) {
    g_saved_col = g_col;
    g_saved_row = g_row;
}

WASM_EXPORT void ansi_restore_cursor(void) {
    g_col = g_saved_col;
    g_row = g_saved_row;
}

WASM_EXPORT void ansi_move_cursor(uint8_t dir, uint32_t count) {
    move_cursor_internal(dir, count);
}

WASM_EXPORT uint32_t ansi_get_wrap_enabled(void) {
    return (g_wrap == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ansi_get_wrap_raw(void) {
    return g_wrap;
}

WASM_EXPORT void ansi_set_wrap_enabled(uint32_t enabled) {
    g_wrap = (enabled != 0u) ? 0u : 1u;
}

WASM_EXPORT uint32_t ansi_get_ext_key(void) {
    return g_ext_key;
}

WASM_EXPORT uint32_t ansi_put_char(uint8_t ch) {
    /* Mirrors chrout in ansi.asm (lines 470-585). Returns 1 if scroll needed. */
    uint32_t max_col = (g_cols > 0u) ? (g_cols - 1u) : 0u;
    uint32_t max_row = (g_rows > 0u) ? (g_rows - 1u) : 0u;

    if (ch == ANSI_CR) {
        g_col = 0u;
        return 0u;
    }
    if (ch == ANSI_LF) {
        if (g_row < max_row) {
            g_row++;
            return 0u;
        }
        g_row = max_row;
        return 1u;
    }
    if (ch == ANSI_BEL) {
        return 0u;
    }
    if (ch == ANSI_BS) {
        if (g_col > 0u) {
            g_col--;
        }
        return 0u;
    }

    if (g_col < max_col) {
        g_col++;
        return 0u;
    }
    if (g_wrap != 0u) {
        /* Wrap disabled (WRAP=1): stay pinned at MAXCOL. */
        g_col = max_col;
        return 0u;
    }
    g_col = 0u;
    if (g_row < max_row) {
        g_row++;
        return 0u;
    }
    g_row = max_row;
    return 1u;
}

WASM_EXPORT uint32_t ansi_feed_byte(uint8_t ch) {
    /* Mirrors S1/S2/S3/S4/S7 state machine in ansi.asm (lines 1164-1315). */
    switch (g_state) {
    case ANSI_STATE_GROUND:
        if (ch == ANSI_ESC_CHAR) {
            g_state = ANSI_STATE_ESC;
            return ANSI_ACT_NONE;
        }
        g_last_print = ch;
        return ANSI_ACT_PRINT;

    case ANSI_STATE_ESC:
        if (ch == (uint8_t)'[') {
            reset_params();
            g_state = ANSI_STATE_CSI_PARAM;
            return ANSI_ACT_NONE;
        }
        if (ch == ANSI_ESC_CHAR) {
            return ANSI_ACT_NONE;
        }
        g_state = ANSI_STATE_GROUND;
        g_last_print = ch;
        return ANSI_ACT_PRINT;

    case ANSI_STATE_CSI_PARAM:
        if (ch == (uint8_t)';') {
            if (g_param_count < ANSI_MAX_PARAMS) {
                g_params[g_param_count] = 0u;
                g_param_count++;
            }
            return ANSI_ACT_NONE;
        }
        if (ch >= (uint8_t)'0' && ch <= (uint8_t)'9') {
            uint32_t idx = (g_param_count > 0u) ? (g_param_count - 1u) : 0u;
            /* ansi.asm S3C uses 8-bit mul 10 + digit. */
            g_params[idx] = (uint8_t)(g_params[idx] * 10u + (uint32_t)(ch - '0'));
            return ANSI_ACT_NONE;
        }
        if (ch == (uint8_t)'=' || ch == (uint8_t)'?') {
            g_prefix = ch;
            return ANSI_ACT_NONE;
        }
        if (ch == (uint8_t)'"' || ch == (uint8_t)'\'') {
            g_quote = ch;
            g_state = ANSI_STATE_CSI_STRING;
            return ANSI_ACT_NONE;
        }
        if (ansi_is_known_cmd(ch)) {
            exec_csi_cmd(ch);
            g_state = ANSI_STATE_GROUND;
            return ANSI_ACT_CMD;
        }
        g_state = ANSI_STATE_GROUND;
        g_last_print = ch;
        return ANSI_ACT_PRINT;

    case ANSI_STATE_CSI_STRING:
        if (ch == g_quote) {
            if (g_param_count > 1u) {
                g_param_count--;
            }
            g_quote = 0u;
            g_state = ANSI_STATE_CSI_PARAM;
            return ANSI_ACT_NONE;
        }
        if (g_param_count < ANSI_MAX_PARAMS) {
            uint32_t idx = (g_param_count > 0u) ? (g_param_count - 1u) : 0u;
            g_params[idx] = ch;
            g_param_count++;
            if (g_param_count <= ANSI_MAX_PARAMS) {
                g_params[g_param_count - 1u] = 0u;
            }
        }
        return ANSI_ACT_NONE;

    default:
        g_state = ANSI_STATE_GROUND;
        g_last_print = ch;
        return ANSI_ACT_PRINT;
    }
}

WASM_EXPORT uint32_t ansi_feed_bytes(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i;
    uint32_t cmds = 0u;

    for (i = 0u; i < len; i++) {
        uint32_t act = ansi_feed_byte(buf[i]);
        if (act == ANSI_ACT_CMD) {
            cmds++;
        } else if (act == ANSI_ACT_PRINT) {
            (void)ansi_put_char(buf[i]);
        }
    }
    return cmds;
}

WASM_EXPORT uint32_t ansi_calc_ed_range(uint32_t mode, uint32_t col, uint32_t row,
                                        uint32_t cols, uint32_t rows) {
    calc_ed_internal(mode, col, row, cols, rows);
    return g_erase_end - g_erase_start;
}

WASM_EXPORT uint32_t ansi_calc_el_range(uint32_t mode, uint32_t col, uint32_t row,
                                        uint32_t cols, uint32_t rows) {
    calc_el_internal(mode, col, row, cols, rows);
    return g_erase_end - g_erase_start;
}

WASM_EXPORT uint32_t ansi_get_erase_start(void) { return g_erase_start; }
WASM_EXPORT uint32_t ansi_get_erase_end(void) { return g_erase_end; }

WASM_EXPORT uint32_t ansi_format_dsr(uint32_t row_zero_based, uint32_t col_zero_based) {
    return format_dsr_internal(row_zero_based, col_zero_based);
}

WASM_EXPORT uint32_t ansi_get_dsr_byte(uint32_t index) {
    if (index >= ANSI_DSR_LEN) {
        return 0u;
    }
    return (uint32_t)g_dsr_report[index];
}

WASM_EXPORT uint32_t ansi_get_keyasn_count(void) { return g_keyasn_count; }
WASM_EXPORT uint32_t ansi_get_keyasn_used(void) { return g_keyasn_used; }

WASM_EXPORT uint32_t ansi_video_mode_cols(uint32_t mode) {
    /* Mirrors VGA_TABLE in ansivid.inc (lines 2-14). */
    switch (mode) {
    case 0u:
    case 1u:
    case 13u:
    case 19u:
        return 40u;
    case 2u:
    case 3u:
    case 7u:
    case 14u:
    case 15u:
    case 16u:
    case 17u:
    case 18u:
        return 80u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t ansi_video_mode_rows(uint32_t mode) {
    /* Mirrors VGA_TABLE in ansivid.inc (lines 2-14). */
    switch (mode) {
    case 0u:
    case 1u:
    case 2u:
    case 3u:
    case 7u:
    case 13u:
    case 14u:
    case 15u:
    case 16u:
    case 19u:
        return 25u;
    case 17u:
    case 18u:
        return 30u;
    default:
        return 0u;
    }
}
