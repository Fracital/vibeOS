/*
 * NT 5.1 (Windows XP SP1) SoftPC Keyboard/Mouse BIOS core ported from real
 * NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/softpc.new/base/inc/bios.h:
 *       BIOS_KB_BUFFER_HEAD  (0x40:001A)
 *       BIOS_KB_BUFFER_TAIL  (0x40:001C)
 *       BIOS_KB_BUFFER       (0x001E, 0x40:001E..0x40:003D)
 *       BIOS_KB_BUFFER_SIZE  (16 words, 15 usable entries)
 *       BIOS_KB_BUFFER_START (0x40:0080)
 *       BIOS_KB_BUFFER_END   (0x40:0082)
 *   - base/mvdm/softpc.new/base/inc/keyboard.h:
 *       kb_flag (0x417): INS_STATE 0x80, CAPS_STATE 0x40, NUM_STATE 0x20,
 *         SCROLL_STATE 0x10, ALT_SHIFT 0x08, CTL_SHIFT 0x04,
 *         LEFT_SHIFT 0x02, RIGHT_SHIFT 0x01.
 *       kb_flag_1 (0x418): INS_SHIFT 0x80, CAPS_SHIFT 0x40, NUM_SHIFT 0x20,
 *         SCROLL_SHIFT 0x10, HOLD_STATE 0x08, SYS_SHIFT 0x04.
 *       alt_input (0x419).
 *       kb_flag_3 (0x496): LC_E1 0x01, LC_E0 0x02, R_CTL_SHIFT 0x04,
 *         GRAPH_ON 0x08, KBX 0x10, SET_NUM_LK 0x20, LC_AB 0x40, RD_ID 0x80.
 *       kb_flag_2 (0x497): KB_LEDS 0x07, KB_FA 0x10, KB_FE 0x20,
 *         KB_PR_LED 0x40, KB_ERR 0x80.
 *       Key scan codes: LEFT_SHIFTKEY 42, RIGHT_SHIFTKEY 54, CTL_KEY 29,
 *         ALT_KEY 56, CAPS_KEY 58, NUM_KEY 69, SCROLL_KEY 70, INS_KEY 82,
 *         DEL_KEY 83, SYS_KEY 84, F1_KEY 59, F10_KEY 68, F11_M 87, F12_M 88,
 *         MC_E0 0xE0, MC_E1 0xE1, PC_KEY_UP 0x80.
 *   - base/mvdm/softpc.new/base/keymouse/keybd_io.c:
 *       keyboard_post(), inc_buffer_ptr(), check_indicators(),
 *       translate_std(), translate_ext(), keyboard_int(), keyboard_io(),
 *       bios_buffer_size(), INT16H_DEC (0x12).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte arrays and scalar globals only (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- BDA Offsets (bios.h / keyboard.h) ---- */
#define BDA_SIZE              256u
#define BDA_KB_FLAG           0x17u  /* 0x40:0017 */
#define BDA_KB_FLAG_1         0x18u  /* 0x40:0018 */
#define BDA_ALT_INPUT         0x19u  /* 0x40:0019 */
#define BDA_KB_BUFFER_HEAD    0x1Au  /* 0x40:001A */
#define BDA_KB_BUFFER_TAIL    0x1Cu  /* 0x40:001C */
#define BDA_KB_BUFFER         0x1Eu  /* 0x40:001E..0x40:003D */
#define BDA_KB_BUFFER_SIZE    16u    /* 16 uint16_t slots, 15 usable */
#define BDA_KB_BUFFER_END     (BDA_KB_BUFFER + 2u * BDA_KB_BUFFER_SIZE)
#define BDA_BIOS_BREAK        0x71u  /* 0x40:0071 */
#define BDA_KB_BUFFER_START   0x80u  /* 0x40:0080 */
#define BDA_KB_BUFFER_END_PTR 0x82u  /* 0x40:0082 */
#define BDA_KB_FLAG_3         0x96u  /* 0x40:0096 */
#define BDA_KB_FLAG_2         0x97u  /* 0x40:0097 */

/* ---- kb_flag (0x40:0017) bits (keyboard.h) ---- */
#define INS_STATE     0x80u
#define CAPS_STATE    0x40u
#define NUM_STATE     0x20u
#define SCROLL_STATE  0x10u
#define ALT_SHIFT     0x08u
#define CTL_SHIFT     0x04u
#define LEFT_SHIFT    0x02u
#define RIGHT_SHIFT   0x01u
#define LR_SHIFT      0x03u

/* ---- kb_flag_1 (0x40:0018) bits (keyboard.h) ---- */
#define INS_SHIFT     0x80u
#define CAPS_SHIFT    0x40u
#define NUM_SHIFT     0x20u
#define SCROLL_SHIFT  0x10u
#define HOLD_STATE    0x08u
#define SYS_SHIFT     0x04u

/* ---- kb_flag_2 (0x40:0097) bits (keyboard.h) ---- */
#define KB_LEDS       0x07u
#define KB_FA         0x10u
#define KB_FE         0x20u
#define KB_PR_LED     0x40u
#define KB_ERR        0x80u

/* ---- kb_flag_3 (0x40:0096) bits (keyboard.h) ---- */
#define LC_E1         0x01u
#define LC_E0         0x02u
#define R_CTL_SHIFT   0x04u
#define GRAPH_ON      0x08u
#define KBX           0x10u
#define SET_NUM_LK    0x20u
#define LC_AB         0x40u
#define RD_ID         0x80u

/* ---- Scan code constants (keyboard.h) ---- */
#define PC_KEY_UP       0x80u
#define MC_E0           0xE0u
#define MC_E1           0xE1u
#define BS_KEY          14u
#define TAB_KEY         15u
#define KEY_PAD_ENTER   28u
#define CTL_KEY         29u
#define LEFT_SHIFTKEY   42u
#define KEY_PAD_SLASH   53u
#define RIGHT_SHIFTKEY  54u
#define PRINT_SCR_KEY   55u
#define ALT_KEY         56u
#define SPACEBAR        57u
#define CAPS_KEY        58u
#define F1_KEY          59u
#define F10_KEY         68u
#define NUM_KEY         69u
#define SCROLL_KEY      70u
#define KEY_PAD_MINUS   74u
#define KEY_PAD_PLUS    78u
#define INS_KEY         82u
#define DEL_KEY         83u
#define SYS_KEY         84u
#define F11_M           87u
#define F12_M           88u

/* ---- INT 16h classifier constants (keybd_io.c) ---- */
#define INT16H_DEC            0x12u
#define INT16_CLASS_INVALID   0u
#define INT16_CLASS_READ      1u   /* AH = 0x00 / 0x10 */
#define INT16_CLASS_PEEK      2u   /* AH = 0x01 / 0x11 */
#define INT16_CLASS_FLAGS     3u   /* AH = 0x02 / 0x12 */
#define INT16_CLASS_TYPEMATIC 4u   /* AH = 0x03 */
#define INT16_CLASS_STUFF     5u   /* AH = 0x05 */

/* ---- Static BDA image (0x40:0000..0x40:00FF) ---- */
static uint8_t s_bda[BDA_SIZE];
static uint8_t s_typematic_rate;
static uint8_t s_typematic_delay;

/* ---- Local byte helpers (no libc memcpy/memset) ---- */
static uint16_t bda_read16(uint32_t off) {
    return (uint16_t)((uint32_t)s_bda[off] | ((uint32_t)s_bda[off + 1u] << 8));
}

static void bda_write16(uint32_t off, uint16_t val) {
    s_bda[off] = (uint8_t)(val & 0xFFu);
    s_bda[off + 1u] = (uint8_t)((val >> 8) & 0xFFu);
}

/* Matches inc_buffer_ptr() in keybd_io.c */
static uint16_t inc_buffer_ptr(uint16_t buf_p) {
    uint16_t start = bda_read16(BDA_KB_BUFFER_START);
    uint16_t end = bda_read16(BDA_KB_BUFFER_END_PTR);
    buf_p = (uint16_t)(buf_p + 2u);
    if (buf_p >= end || buf_p < start) {
        buf_p = start;
    }
    return buf_p;
}

/* Matches check_indicators() LED bit sync in keybd_io.c */
static void sync_indicators(void) {
    uint8_t leds = (uint8_t)((s_bda[BDA_KB_FLAG] &
                              (CAPS_STATE | NUM_STATE | SCROLL_STATE)) >> 4);
    s_bda[BDA_KB_FLAG_2] = (uint8_t)((s_bda[BDA_KB_FLAG_2] & 0xF8u) | (leds & KB_LEDS));
}

/* ---- US Set 1 scan-code tables (index 0..88) ---- */
static const uint8_t s_us_unshifted[89] = {
    0x00, 0x1B, '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  /* 0..9 */
    '9',  '0',  '-',  '=',  0x08, 0x09, 'q',  'w',  'e',  'r',  /* 10..19 */
    't',  'y',  'u',  'i',  'o',  'p',  '[',  ']',  0x0D, 0x00, /* 20..29 */
    'a',  's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  ';',  /* 30..39 */
    '\'', '`',  0x00, '\\', 'z',  'x',  'c',  'v',  'b',  'n',  /* 40..49 */
    'm',  ',',  '.',  '/',  0x00, '*',  0x00, ' ',  0x00, 0x00, /* 50..59 */
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, /* 60..69 */
    0x00, 0x00, 0x00, 0x00, '-',  0x00, 0x00, 0x00, '+',  0x00, /* 70..79 */
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00        /* 80..88 */
};

static const uint8_t s_us_shifted[89] = {
    0x00, 0x1B, '!',  '@',  '#',  '$',  '%',  '^',  '&',  '*',  /* 0..9 */
    '(',  ')',  '_',  '+',  0x08, 0x00, 'Q',  'W',  'E',  'R',  /* 10..19 */
    'T',  'Y',  'U',  'I',  'O',  'P',  '{',  '}',  0x0D, 0x00, /* 20..29 */
    'A',  'S',  'D',  'F',  'G',  'H',  'J',  'K',  'L',  ':',  /* 30..39 */
    '"',  '~',  0x00, '|',  'Z',  'X',  'C',  'V',  'B',  'N',  /* 40..49 */
    'M',  '<',  '>',  '?',  0x00, '*',  0x00, ' ',  0x00, 0x00, /* 50..59 */
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, /* 60..69 */
    0x00, '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',  '1',  /* 70..79 */
    '2',  '3',  '0',  '.',  0x00, 0x00, 0x00, 0x00, 0x00        /* 80..88 */
};

static const uint8_t s_us_ctrl[89] = {
    0x00, 0x1B, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1E, 0x00, 0x00, /* 0..9 */
    0x00, 0x00, 0x1F, 0x00, 0x7F, 0x00, 0x11, 0x17, 0x05, 0x12, /* 10..19 */
    0x14, 0x19, 0x15, 0x09, 0x0F, 0x10, 0x1B, 0x1D, 0x0A, 0x00, /* 20..29 */
    0x01, 0x13, 0x04, 0x06, 0x07, 0x08, 0x0A, 0x0B, 0x0C, 0x00, /* 30..39 */
    0x00, 0x00, 0x00, 0x1C, 0x1A, 0x18, 0x03, 0x16, 0x02, 0x0E, /* 40..49 */
    0x0D, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, ' ',  0x00, 0x00, /* 50..59 */
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, /* 60..69 */
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, /* 70..79 */
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00        /* 80..88 */
};

static int is_alpha_scan(uint8_t sc) {
    if (sc >= 16u && sc <= 25u) return 1; /* Q..P */
    if (sc >= 30u && sc <= 38u) return 1; /* A..L */
    if (sc >= 44u && sc <= 50u) return 1; /* Z..M */
    return 0;
}

/* ---- Public initialization ---- */

/* Matches keyboard_post() in keybd_io.c */
WASM_EXPORT void spkeym_init(void) {
    uint32_t i;
    for (i = 0; i < BDA_SIZE; i++) {
        s_bda[i] = 0;
    }
    bda_write16(BDA_KB_BUFFER_HEAD, (uint16_t)BDA_KB_BUFFER);
    bda_write16(BDA_KB_BUFFER_TAIL, (uint16_t)BDA_KB_BUFFER);
    bda_write16(BDA_KB_BUFFER_START, (uint16_t)BDA_KB_BUFFER);
    bda_write16(BDA_KB_BUFFER_END_PTR, (uint16_t)BDA_KB_BUFFER_END);

    s_bda[BDA_KB_FLAG] = NUM_STATE;
    s_bda[BDA_KB_FLAG_1] = 0;
    s_bda[BDA_KB_FLAG_2] = 0x02u; /* Num Lock LED matches NUM_STATE */
    s_bda[BDA_KB_FLAG_3] = KBX;
    s_bda[BDA_ALT_INPUT] = 0;
    s_typematic_rate = 0;
    s_typematic_delay = 0;
}

/* ---- BDA Ring Buffer exports (0x40:001E..0x40:003D) ---- */

WASM_EXPORT uint32_t spkeym_buf_head(void) {
    return (uint32_t)bda_read16(BDA_KB_BUFFER_HEAD);
}

WASM_EXPORT uint32_t spkeym_buf_tail(void) {
    return (uint32_t)bda_read16(BDA_KB_BUFFER_TAIL);
}

/* Matches bios_buffer_size() in keybd_io.c */
WASM_EXPORT uint32_t spkeym_buf_count(void) {
    uint16_t head = bda_read16(BDA_KB_BUFFER_HEAD);
    uint16_t tail = bda_read16(BDA_KB_BUFFER_TAIL);
    if (tail >= head) {
        return (uint32_t)((tail - head) >> 1);
    }
    return (uint32_t)(((BDA_KB_BUFFER_END - head) + (tail - BDA_KB_BUFFER)) >> 1);
}

WASM_EXPORT uint32_t spkeym_buf_is_empty(void) {
    return (bda_read16(BDA_KB_BUFFER_HEAD) == bda_read16(BDA_KB_BUFFER_TAIL)) ? 1u : 0u;
}

WASM_EXPORT uint32_t spkeym_buf_is_full(void) {
    uint16_t next = inc_buffer_ptr(bda_read16(BDA_KB_BUFFER_TAIL));
    return (next == bda_read16(BDA_KB_BUFFER_HEAD)) ? 1u : 0u;
}

WASM_EXPORT void spkeym_buf_flush(void) {
    uint16_t start = bda_read16(BDA_KB_BUFFER_START);
    bda_write16(BDA_KB_BUFFER_HEAD, start);
    bda_write16(BDA_KB_BUFFER_TAIL, start);
}

/* Push (scancode, ascii). Returns 1 on success, 0 if full (matches INT 16h AH=05). */
WASM_EXPORT uint32_t spkeym_buf_push(uint8_t scancode, uint8_t ascii) {
    uint16_t tail = bda_read16(BDA_KB_BUFFER_TAIL);
    uint16_t head = bda_read16(BDA_KB_BUFFER_HEAD);
    uint16_t next = inc_buffer_ptr(tail);
    if (next == head) {
        return 0u;
    }
    s_bda[tail] = ascii;
    s_bda[tail + 1u] = scancode;
    bda_write16(BDA_KB_BUFFER_TAIL, next);
    return 1u;
}

/* Peek next word: returns (scancode << 8) | ascii, or 0xFFFFFFFF if empty. */
WASM_EXPORT uint32_t spkeym_buf_peek(void) {
    uint16_t head = bda_read16(BDA_KB_BUFFER_HEAD);
    uint16_t tail = bda_read16(BDA_KB_BUFFER_TAIL);
    if (head == tail) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)bda_read16(head);
}

/* Pop next word: returns (scancode << 8) | ascii, or 0xFFFFFFFF if empty. */
WASM_EXPORT uint32_t spkeym_buf_pop(void) {
    uint16_t head = bda_read16(BDA_KB_BUFFER_HEAD);
    uint16_t tail = bda_read16(BDA_KB_BUFFER_TAIL);
    uint32_t word;
    if (head == tail) {
        return 0xFFFFFFFFu;
    }
    word = (uint32_t)bda_read16(head);
    bda_write16(BDA_KB_BUFFER_HEAD, inc_buffer_ptr(head));
    return word;
}

/* Direct BDA byte access for callers inspecting 0x40:0000..0x40:00FF. */
WASM_EXPORT uint32_t spkeym_bda_read8(uint32_t off) {
    if (off >= BDA_SIZE) return 0u;
    return (uint32_t)s_bda[off];
}

WASM_EXPORT uint32_t spkeym_get_kb_flag(void) {
    return (uint32_t)s_bda[BDA_KB_FLAG];
}

WASM_EXPORT uint32_t spkeym_get_kb_flag_1(void) {
    return (uint32_t)s_bda[BDA_KB_FLAG_1];
}

WASM_EXPORT uint32_t spkeym_get_kb_flag_3(void) {
    return (uint32_t)s_bda[BDA_KB_FLAG_3];
}

WASM_EXPORT uint32_t spkeym_get_kb_flag_2(void) {
    return (uint32_t)s_bda[BDA_KB_FLAG_2];
}

WASM_EXPORT uint32_t spkeym_get_leds(void) {
    return (uint32_t)(s_bda[BDA_KB_FLAG_2] & KB_LEDS);
}

/* ---- Shift / toggle / LED state machine (keybd_io.c keyboard_int()) ---- */

/*
 * Process a Set 1 scan code byte (including 0xE0/0xE1 prefixes and break bit
 * 0x80). Updates kb_flag (0x17), kb_flag_1 (0x18), kb_flag_3 (0x96), and
 * kb_flag_2 (0x97 LEDs).
 * Returns:
 *   1 if scan code was a prefix or modifier/toggle key (consumed),
 *   0 if it was a regular make/break key ready for translation.
 */
WASM_EXPORT uint32_t spkeym_process_scancode(uint8_t raw_code) {
    uint8_t is_break = (uint8_t)(raw_code & PC_KEY_UP);
    uint8_t code = (uint8_t)(raw_code & 0x7Fu);
    uint8_t flag3 = s_bda[BDA_KB_FLAG_3];
    uint8_t is_e0 = (uint8_t)((flag3 & LC_E0) != 0u);
    uint8_t toggle_mask = 0u;

    if (raw_code == MC_E0) {
        s_bda[BDA_KB_FLAG_3] = (uint8_t)(flag3 | LC_E0 | KBX);
        return 1u;
    }
    if (raw_code == MC_E1) {
        s_bda[BDA_KB_FLAG_3] = (uint8_t)(flag3 | LC_E1 | KBX);
        return 1u;
    }

    /* Clear E0/E1 markers after consuming the following byte */
    s_bda[BDA_KB_FLAG_3] = (uint8_t)(flag3 & ~(LC_E0 | LC_E1));

    if (code == LEFT_SHIFTKEY) {
        if (is_e0) return 1u; /* E0 2A is fake shift on enhanced keyboards */
        if (is_break) {
            s_bda[BDA_KB_FLAG] = (uint8_t)(s_bda[BDA_KB_FLAG] & ~LEFT_SHIFT);
        } else {
            s_bda[BDA_KB_FLAG] = (uint8_t)(s_bda[BDA_KB_FLAG] | LEFT_SHIFT);
        }
        return 1u;
    }

    if (code == RIGHT_SHIFTKEY) {
        if (is_e0) return 1u; /* E0 36 is fake shift */
        if (is_break) {
            s_bda[BDA_KB_FLAG] = (uint8_t)(s_bda[BDA_KB_FLAG] & ~RIGHT_SHIFT);
        } else {
            s_bda[BDA_KB_FLAG] = (uint8_t)(s_bda[BDA_KB_FLAG] | RIGHT_SHIFT);
        }
        return 1u;
    }

    if (code == CTL_KEY) {
        if (is_break) {
            if (is_e0) {
                s_bda[BDA_KB_FLAG_3] = (uint8_t)(s_bda[BDA_KB_FLAG_3] & ~R_CTL_SHIFT);
            } else {
                s_bda[BDA_KB_FLAG_1] = (uint8_t)(s_bda[BDA_KB_FLAG_1] & ~(CTL_SHIFT >> 2));
            }
            /* Recompute composite CTL_SHIFT from left (kb_flag_1 bit 0) | right (kb_flag_3 bit 2) */
            if (((s_bda[BDA_KB_FLAG_1] & (CTL_SHIFT >> 2)) == 0u) &&
                ((s_bda[BDA_KB_FLAG_3] & R_CTL_SHIFT) == 0u)) {
                s_bda[BDA_KB_FLAG] = (uint8_t)(s_bda[BDA_KB_FLAG] & ~CTL_SHIFT);
            }
        } else {
            s_bda[BDA_KB_FLAG] = (uint8_t)(s_bda[BDA_KB_FLAG] | CTL_SHIFT);
            if (is_e0) {
                s_bda[BDA_KB_FLAG_3] = (uint8_t)(s_bda[BDA_KB_FLAG_3] | R_CTL_SHIFT);
            } else {
                s_bda[BDA_KB_FLAG_1] = (uint8_t)(s_bda[BDA_KB_FLAG_1] | (CTL_SHIFT >> 2));
            }
        }
        return 1u;
    }

    if (code == ALT_KEY) {
        if (is_break) {
            if (is_e0) {
                s_bda[BDA_KB_FLAG_3] = (uint8_t)(s_bda[BDA_KB_FLAG_3] & ~GRAPH_ON);
            } else {
                s_bda[BDA_KB_FLAG_1] = (uint8_t)(s_bda[BDA_KB_FLAG_1] & ~(ALT_SHIFT >> 2));
            }
            if (((s_bda[BDA_KB_FLAG_1] & (ALT_SHIFT >> 2)) == 0u) &&
                ((s_bda[BDA_KB_FLAG_3] & GRAPH_ON) == 0u)) {
                s_bda[BDA_KB_FLAG] = (uint8_t)(s_bda[BDA_KB_FLAG] & ~ALT_SHIFT);
            }
        } else {
            s_bda[BDA_KB_FLAG] = (uint8_t)(s_bda[BDA_KB_FLAG] | ALT_SHIFT);
            if (is_e0) {
                s_bda[BDA_KB_FLAG_3] = (uint8_t)(s_bda[BDA_KB_FLAG_3] | GRAPH_ON);
            } else {
                s_bda[BDA_KB_FLAG_1] = (uint8_t)(s_bda[BDA_KB_FLAG_1] | (ALT_SHIFT >> 2));
            }
        }
        return 1u;
    }

    if (code == SYS_KEY && !is_e0) {
        if (is_break) {
            s_bda[BDA_KB_FLAG_1] = (uint8_t)(s_bda[BDA_KB_FLAG_1] & ~SYS_SHIFT);
        } else {
            s_bda[BDA_KB_FLAG_1] = (uint8_t)(s_bda[BDA_KB_FLAG_1] | SYS_SHIFT);
        }
        return 1u;
    }

    if (code == CAPS_KEY)   toggle_mask = CAPS_STATE;
    if (code == NUM_KEY)    toggle_mask = NUM_STATE;
    if (code == SCROLL_KEY) toggle_mask = SCROLL_STATE;
    if (code == INS_KEY)    toggle_mask = INS_STATE;

    if (toggle_mask != 0u) {
        if (is_break) {
            s_bda[BDA_KB_FLAG_1] = (uint8_t)(s_bda[BDA_KB_FLAG_1] & ~toggle_mask);
        } else {
            if ((s_bda[BDA_KB_FLAG_1] & toggle_mask) == 0u) {
                s_bda[BDA_KB_FLAG_1] = (uint8_t)(s_bda[BDA_KB_FLAG_1] | toggle_mask);
                s_bda[BDA_KB_FLAG] = (uint8_t)(s_bda[BDA_KB_FLAG] ^ toggle_mask);
                if (toggle_mask & (CAPS_STATE | NUM_STATE | SCROLL_STATE)) {
                    sync_indicators();
                }
            }
        }
        return 1u;
    }

    return 0u;
}

/* ---- Set 1 scan-code -> INT 16h word (scancode << 8 | ascii) ---- */

/*
 * Lookup US layout INT 16h word using explicit kb_flag bits.
 * Returns 0 if scan code produces no INT 16h entry.
 */
WASM_EXPORT uint32_t spkeym_lookup_us(uint8_t scancode, uint8_t kb_flag) {
    uint8_t ascii = 0u;
    uint8_t out_sc = scancode;
    uint8_t shifted = (uint8_t)((kb_flag & LR_SHIFT) != 0u);
    uint8_t caps = (uint8_t)((kb_flag & CAPS_STATE) != 0u);
    uint8_t ctrl = (uint8_t)((kb_flag & CTL_SHIFT) != 0u);
    uint8_t alt = (uint8_t)((kb_flag & ALT_SHIFT) != 0u);
    uint8_t num = (uint8_t)((kb_flag & NUM_STATE) != 0u);

    if (scancode == 0u || scancode > 88u) {
        return 0u;
    }

    /* Alt combinations */
    if (alt) {
        if (scancode == SPACEBAR) {
            return ((uint32_t)scancode << 8) | ' ';
        }
        if (scancode == TAB_KEY) {
            return 0xA500u; /* Alt-Tab per keybd_io.c */
        }
        if (scancode >= 2u && scancode <= 13u) {
            /* Top row Alt+1..= -> scan + 118 (0x78..0x83), ascii 0 */
            return (uint32_t)(scancode + 118u) << 8;
        }
        if (scancode >= F1_KEY && scancode <= F10_KEY) {
            /* Alt+F1..F10 -> scan + 45 (0x68..0x71), ascii 0 */
            return (uint32_t)(scancode + 45u) << 8;
        }
        if (scancode == F11_M || scancode == F12_M) {
            return (uint32_t)(scancode + 52u) << 8;
        }
        if (is_alpha_scan(scancode)) {
            return (uint32_t)scancode << 8;
        }
        return 0u;
    }

    /* Ctrl combinations */
    if (ctrl) {
        if (scancode == PRINT_SCR_KEY) {
            return 0x7200u; /* Ctrl-PrtSc per keybd_io.c */
        }
        if (scancode == TAB_KEY) {
            return 0x9400u;
        }
        if (scancode >= F1_KEY && scancode <= F10_KEY) {
            return (uint32_t)(scancode + 35u) << 8; /* 0x5E..0x67 */
        }
        if (scancode == F11_M || scancode == F12_M) {
            return (uint32_t)(scancode + 50u) << 8;
        }
        if (scancode == 3u) {
            /* Ctrl-2 -> 0x0300 */
            return 0x0300u;
        }
        ascii = s_us_ctrl[scancode];
        if (ascii != 0u) {
            return ((uint32_t)out_sc << 8) | (uint32_t)ascii;
        }
        return 0u;
    }

    /* Function keys F1..F12 (unshifted/shifted) */
    if (scancode >= F1_KEY && scancode <= F10_KEY) {
        if (shifted) {
            return (uint32_t)(scancode + 25u) << 8; /* 0x54..0x5D */
        }
        return (uint32_t)scancode << 8;
    }
    if (scancode == F11_M || scancode == F12_M) {
        return (uint32_t)(scancode + (shifted ? 48u : 46u)) << 8;
    }

    /* Shift+Tab -> 0x0F00 */
    if (scancode == TAB_KEY && shifted) {
        return 0x0F00u;
    }

    /* Keypad digits/dot honor NUM_STATE XOR shift */
    if (scancode >= 71u && scancode <= 83u &&
        scancode != KEY_PAD_MINUS && scancode != KEY_PAD_PLUS) {
        if (num ^ shifted) {
            ascii = s_us_shifted[scancode];
            return ((uint32_t)out_sc << 8) | (uint32_t)ascii;
        }
        return (uint32_t)out_sc << 8;
    }

    /* Letters honor CAPS_STATE XOR shift */
    if (is_alpha_scan(scancode)) {
        ascii = (shifted ^ caps) ? s_us_shifted[scancode] : s_us_unshifted[scancode];
    } else {
        ascii = shifted ? s_us_shifted[scancode] : s_us_unshifted[scancode];
    }

    if (ascii == 0u) {
        return 0u;
    }
    return ((uint32_t)out_sc << 8) | (uint32_t)ascii;
}

/* Convenience wrapper using current BDA kb_flag. */
WASM_EXPORT uint32_t spkeym_lookup_us_current(uint8_t scancode) {
    return spkeym_lookup_us(scancode, s_bda[BDA_KB_FLAG]);
}

/* ---- INT 16h AH function classifier (keybd_io.c keyboard_io()) ---- */

WASM_EXPORT uint32_t spkeym_int16_classify(uint8_t ah) {
    switch (ah) {
    case 0x00u:
    case 0x10u:
        return INT16_CLASS_READ;
    case 0x01u:
    case 0x11u:
        return INT16_CLASS_PEEK;
    case 0x02u:
    case 0x12u:
        return INT16_CLASS_FLAGS;
    case 0x03u:
        return INT16_CLASS_TYPEMATIC;
    case 0x05u:
        return INT16_CLASS_STUFF;
    default:
        return INT16_CLASS_INVALID;
    }
}

/* Returns extended shift status word (AH=kb_flag_1/kb_flag_3, AL=kb_flag) per INT 16h AH=12h. */
WASM_EXPORT uint32_t spkeym_int16_ext_flags(void) {
    uint8_t f1 = s_bda[BDA_KB_FLAG_1];
    uint8_t f3 = s_bda[BDA_KB_FLAG_3];
    uint8_t ah = (uint8_t)(((f1 & SYS_SHIFT) << 5) | (f1 & 0x73u) | (f3 & 0x0Cu));
    return ((uint32_t)ah << 8) | (uint32_t)s_bda[BDA_KB_FLAG];
}

/* INT 16h AH=03h AL=05h typematic rate/delay setter. Returns 1 if valid. */
WASM_EXPORT uint32_t spkeym_int16_set_typematic(uint8_t al, uint8_t bh, uint8_t bl) {
    uint16_t bx = (uint16_t)(((uint32_t)bh << 8) | (uint32_t)bl);
    if (al == 5u && (bx & 0xFCE0u) == 0u) {
        s_typematic_delay = (uint8_t)(bh & 0x03u);
        s_typematic_rate = (uint8_t)(bl & 0x1Fu);
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t spkeym_get_typematic(void) {
    return ((uint32_t)s_typematic_delay << 5) | (uint32_t)s_typematic_rate;
}

/* Matches keybd_io.c default case: AH - INT16H_DEC (0x12) for invalid AH. */
WASM_EXPORT uint32_t spkeym_int16_invalid_ah(uint8_t ah) {
    return (uint32_t)((uint8_t)(ah - INT16H_DEC));
}

/* Matches translate_std() in keybd_io.c. Returns 0xFFFFFFFF if entry should be discarded. */
WASM_EXPORT uint32_t spkeym_translate_std(uint32_t word) {
    uint8_t ah = (uint8_t)((word >> 8) & 0xFFu);
    uint8_t al = (uint8_t)(word & 0xFFu);
    if (ah == 0xE0u) {
        ah = (al == 0x0Du || al == 0x0Au) ? 0x1Cu : 0x35u;
    } else if (ah > 0x84u) {
        return 0xFFFFFFFFu;
    } else if (al == 0xF0u && ah != 0u) {
        return 0xFFFFFFFFu;
    } else if (al == 0xE0u && ah != 0u) {
        al = 0u;
    }
    return ((uint32_t)ah << 8) | (uint32_t)al;
}

/* Matches translate_ext() in keybd_io.c. */
WASM_EXPORT uint32_t spkeym_translate_ext(uint32_t word) {
    uint8_t ah = (uint8_t)((word >> 8) & 0xFFu);
    uint8_t al = (uint8_t)(word & 0xFFu);
    if (al == 0xF0u && ah != 0u) {
        al = 0u;
    }
    return ((uint32_t)ah << 8) | (uint32_t)al;
}
