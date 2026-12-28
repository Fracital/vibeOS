/*
 * NT 5.1 (Windows XP SP1) i8042 PS/2 Keyboard/Mouse Port Driver (i8042prt.sys)
 * core scan-code, mouse packet, controller register, protocol, and typematic
 * helpers ported to freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/input/pnpi8042/i8042cfg.h:
 *       I8042_RESEND_DEFAULT (3), I8042_PHYSICAL_BASE (0x60),
 *       I8042_COMMAND_REGISTER_OFFSET (4), I8042_STATUS_REGISTER_OFFSET (4)
 *   - drivers/input/pnpi8042/i8042prt.h:
 *       OUTPUT_BUFFER_FULL (0x01), INPUT_BUFFER_FULL (0x02),
 *       MOUSE_OUTPUT_BUFFER_FULL (0x20),
 *       CCB_ENABLE_KEYBOARD_INTERRUPT (0x01), CCB_ENABLE_MOUSE_INTERRUPT (0x02),
 *       CCB_DISABLE_KEYBOARD_DEVICE (0x10), CCB_DISABLE_MOUSE_DEVICE (0x20),
 *       CCB_KEYBOARD_TRANSLATE_MODE (0x40),
 *       LEFT_BUTTON (0x01), RIGHT_BUTTON (0x02), MIDDLE_BUTTON (0x04),
 *       BUTTON_4 (0x10), BUTTON_5 (0x20),
 *       X_DATA_SIGN (0x10), Y_DATA_SIGN (0x20),
 *       X_OVERFLOW (0x40), Y_OVERFLOW (0x80),
 *       MOUSE_MAXIMUM_POSITIVE_DELTA (0x000000FF),
 *       MOUSE_MAXIMUM_NEGATIVE_DELTA (0xFFFFFF00),
 *       MOUSE_RESENDS_MAX (4), MOUSE_RESET_RESENDS_MAX (10),
 *       ACKNOWLEDGE (0xFA), RESEND (0xFE), FAILURE (0xFC),
 *       KEYBOARD_COMPLETE_SUCCESS (0xAA), MOUSE_COMPLETE (0xAA),
 *       SET_KEYBOARD_TYPEMATIC (0xF3)
 *   - drivers/input/pnpi8042/kbddep.c:
 *       I8042KeyboardInterruptService (scan-code Set 1 state machine,
 *       0xE0/0xE1 prefix handling, 0xFF overrun, break bit 0x80,
 *       ACK/RESEND handling and ResendCount),
 *       I8xConvertTypematicParameters (TypematicPeriod[28] table)
 *   - drivers/input/pnpi8042/moudep.c:
 *       I8042MouseInterruptService (3-byte standard and 4-byte wheel /
 *       5-button PS/2 packet state machine, sync bit 3 check, overflow
 *       direction correction, Y negation, wheel delta * -120)
 *
 * Zero imports, static state only, no memcpy/memset, no 64-bit math.
 * Exported scalar parameters use uint8_t/uint32_t to avoid signext i8 ABI bugs.
 * Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- i8042 Status Register (port 0x64 read) bits (i8042prt.h + AT 8042) ---- */

#define I8042_STS_OBF               0x01U /* OUTPUT_BUFFER_FULL */
#define I8042_STS_IBF               0x02U /* INPUT_BUFFER_FULL */
#define I8042_STS_SYS_FLAG          0x04U /* System flag (POST passed) */
#define I8042_STS_CMD_DATA          0x08U /* 0=data (0x60), 1=cmd (0x64) */
#define I8042_STS_KEY_LOCK          0x10U /* Keyboard inhibit / lock */
#define I8042_STS_AUX_OBF           0x20U /* MOUSE_OUTPUT_BUFFER_FULL */
#define I8042_STS_TIMEOUT           0x40U /* General transmit/receive timeout */
#define I8042_STS_PARITY_ERR        0x80U /* Parity error */

/* ---- i8042 Controller Command Byte (CCB) bits (i8042prt.h) ---- */

#define CCB_ENABLE_KBD_INT          0x01U /* CCB_ENABLE_KEYBOARD_INTERRUPT */
#define CCB_ENABLE_MOUSE_INT        0x02U /* CCB_ENABLE_MOUSE_INTERRUPT */
#define CCB_SYSTEM_FLAG             0x04U /* System flag */
#define CCB_DISABLE_KBD             0x10U /* CCB_DISABLE_KEYBOARD_DEVICE */
#define CCB_DISABLE_MOUSE           0x20U /* CCB_DISABLE_MOUSE_DEVICE */
#define CCB_KBD_TRANSLATE           0x40U /* CCB_KEYBOARD_TRANSLATE_MODE */
#define CCB_VALID_MASK              (CCB_ENABLE_KBD_INT | CCB_ENABLE_MOUSE_INT | \
                                     CCB_SYSTEM_FLAG | CCB_DISABLE_KBD | \
                                     CCB_DISABLE_MOUSE | CCB_KBD_TRANSLATE)

/* ---- ntddkbd.h KEYBOARD_INPUT_DATA flags & overrun ---- */

#define KEYBOARD_OVERRUN_MAKE_CODE  0xFFU
#define KEY_MAKE                    0x0000U
#define KEY_BREAK                   0x0001U
#define KEY_E0                      0x0002U
#define KEY_E1                      0x0004U

#define SCANCODE_E0_PREFIX          0xE0U
#define SCANCODE_E1_PREFIX          0xE1U
#define SCANCODE_BREAK_BIT          0x80U
#define SCANCODE_PAUSE_E1_MAKE_2    0x1DU
#define SCANCODE_PAUSE_E1_MAKE_3    0x45U
#define SCANCODE_PAUSE_E1_BREAK_2   0x9DU
#define SCANCODE_PAUSE_E1_BREAK_3   0xC5U

/* Keyboard scan-code Set 1 state machine states */
#define KBD_STATE_NORMAL            0U
#define KBD_STATE_GOT_E0            1U
#define KBD_STATE_GOT_E1            2U
#define KBD_STATE_GOT_E1_1D         3U
#define KBD_STATE_GOT_E1_9D         4U

/* ---- i8042prt.h & ntddmou.h PS/2 mouse constants ---- */

#define MOUSE_LEFT_BUTTON           0x01U
#define MOUSE_RIGHT_BUTTON          0x02U
#define MOUSE_MIDDLE_BUTTON         0x04U
#define MOUSE_RML_BUTTONS           (MOUSE_LEFT_BUTTON | MOUSE_RIGHT_BUTTON | \
                                     MOUSE_MIDDLE_BUTTON)
#define MOUSE_SYNC_BIT              0x08U
#define MOUSE_BUTTON_4              0x10U
#define MOUSE_BUTTON_5              0x20U
#define MOUSE_BUTTONS_4_5           (MOUSE_BUTTON_4 | MOUSE_BUTTON_5)

#define MOUSE_X_SIGN                0x10U
#define MOUSE_Y_SIGN                0x20U
#define MOUSE_X_OVERFLOW            0x40U
#define MOUSE_Y_OVERFLOW            0x80U
#define MOUSE_SIGN_OVERFLOW_MASK    (MOUSE_X_SIGN | MOUSE_Y_SIGN | \
                                     MOUSE_X_OVERFLOW | MOUSE_Y_OVERFLOW)

#define MOUSE_MAX_POS_DELTA         0x000000FFU
#define MOUSE_MAX_NEG_DELTA         0xFFFFFF00U

/* MOUSE_INPUT_DATA.ButtonFlags (public/ddk/inc/ntddmou.h) */
#define MOUSE_LEFT_BUTTON_DOWN      0x0001U
#define MOUSE_LEFT_BUTTON_UP        0x0002U
#define MOUSE_RIGHT_BUTTON_DOWN     0x0004U
#define MOUSE_RIGHT_BUTTON_UP       0x0008U
#define MOUSE_MIDDLE_BUTTON_DOWN    0x0010U
#define MOUSE_MIDDLE_BUTTON_UP      0x0020U
#define MOUSE_BUTTON_4_DOWN         0x0040U
#define MOUSE_BUTTON_4_UP           0x0080U
#define MOUSE_BUTTON_5_DOWN         0x0100U
#define MOUSE_BUTTON_5_UP           0x0200U
#define MOUSE_WHEEL                 0x0400U

/* Mouse modes */
#define MOUSE_MODE_STANDARD_3B      0U
#define MOUSE_MODE_WHEEL_4B         1U
#define MOUSE_MODE_5BTN_4B          2U

/* Mouse packet state machine states (mirrors moudep.c InputState) */
#define MOU_STATE_IDLE              0U
#define MOU_STATE_X_MOVEMENT        1U
#define MOU_STATE_Y_MOVEMENT        2U
#define MOU_STATE_Z_MOVEMENT        3U

/* Mouse feed return codes */
#define MOU_FEED_PENDING            0U
#define MOU_FEED_PACKET_READY       1U
#define MOU_FEED_RESYNC             2U

/* ---- i8042prt.h & i8042cfg.h command/response protocol constants ---- */

#define I8042_RESP_ACK              0xFAU /* ACKNOWLEDGE */
#define I8042_RESP_RESEND           0xFEU /* RESEND */
#define I8042_RESP_FAILURE          0xFCU /* FAILURE */
#define I8042_RESP_SELF_TEST_PASS   0xAAU /* KEYBOARD_COMPLETE_SUCCESS / MOUSE_COMPLETE */
#define I8042_RESP_ECHO             0xEEU /* Echo response */

#define I8042_RESEND_DEFAULT        3U    /* i8042cfg.h */
#define I8042_MOUSE_RESENDS_MAX     4U    /* i8042prt.h */
#define I8042_MOUSE_RESET_RESENDS   10U   /* i8042prt.h */

#define CMD_STATE_IDLE              0U
#define CMD_STATE_SENDING           1U

#define CMD_ACT_IGNORE              0U
#define CMD_ACT_SEND_NEXT           1U
#define CMD_ACT_COMPLETE            2U
#define CMD_ACT_RESEND              3U
#define CMD_ACT_RETRIES_EXCEEDED    4U
#define CMD_ACT_SELF_TEST_PASS      5U
#define CMD_ACT_ECHO                6U
#define CMD_ACT_FAILURE             7U

/* ---- Static module state (no heap, minimal stack) ---- */

static uint32_t g_kbd_state = KBD_STATE_NORMAL;
static uint32_t g_kbd_pending_flags = 0U;
static uint32_t g_kbd_last_makecode = 0U;
static uint32_t g_kbd_last_flags = 0U;

static uint32_t g_mou_mode = MOUSE_MODE_STANDARD_3B;
static uint32_t g_mou_state = MOU_STATE_IDLE;
static uint8_t  g_mou_prev_buttons = 0U;
static uint8_t  g_mou_cur_sign_ovf = 0U;
static uint8_t  g_mou_prev_sign_ovf = 0U;
static uint32_t g_mou_last_btn_flags = 0U;
static int32_t  g_mou_last_btn_data = 0;
static int32_t  g_mou_last_x = 0;
static int32_t  g_mou_last_y = 0;
static uint32_t g_mou_last_overflow = 0U;

static uint32_t g_cmd_state = CMD_STATE_IDLE;
static uint32_t g_cmd_bytes_total = 0U;
static uint32_t g_cmd_current_byte = 0U;
static uint32_t g_cmd_resend_count = 0U;
static uint32_t g_cmd_resend_max = I8042_RESEND_DEFAULT;

/* NT 5.1 kbddep.c: I8xConvertTypematicParameters period lookup table (0..27 cps) */
static const uint8_t g_typematic_period[28] = {
    31U, /* 0 cps */
    31U, /* 1 cps */
    28U, /* 2 cps (really 2.5) */
    26U, /* 3 cps */
    23U, /* 4 cps */
    20U, /* 5 cps */
    18U, /* 6 cps */
    17U, /* 7 cps */
    15U, /* 8 cps */
    13U, /* 9 cps */
    12U, /* 10 cps */
    11U, /* 11 cps */
    10U, /* 12 cps */
     9U, /* 13 cps */
     9U, /* 14 cps */
     8U, /* 15 cps */
     7U, /* 16 cps */
     6U, /* 17 cps */
     5U, /* 18 cps */
     4U, /* 19 cps */
     4U, /* 20 cps */
     3U, /* 21 cps */
     3U, /* 22 cps */
     2U, /* 23 cps */
     2U, /* 24 cps */
     1U, /* 25 cps */
     1U, /* 26 cps */
     1U  /* 27 cps; >27 uses 0 */
};

/* =========================================================================
 * 8042 Status Register (0x64) & Controller Command Byte (CCB) helpers
 * ========================================================================= */

WASM_EXPORT uint32_t i8042_status_encode(
    uint32_t obf,
    uint32_t ibf,
    uint32_t sys_flag,
    uint32_t cmd_data,
    uint32_t key_lock,
    uint32_t aux_obf,
    uint32_t timeout,
    uint32_t parity_err
) {
    uint32_t sts = 0U;
    if (obf)        sts |= I8042_STS_OBF;
    if (ibf)        sts |= I8042_STS_IBF;
    if (sys_flag)   sts |= I8042_STS_SYS_FLAG;
    if (cmd_data)   sts |= I8042_STS_CMD_DATA;
    if (key_lock)   sts |= I8042_STS_KEY_LOCK;
    if (aux_obf)    sts |= I8042_STS_AUX_OBF;
    if (timeout)    sts |= I8042_STS_TIMEOUT;
    if (parity_err) sts |= I8042_STS_PARITY_ERR;
    return sts;
}

WASM_EXPORT uint32_t i8042_status_decode(uint8_t status) {
    return (uint32_t)status;
}

WASM_EXPORT uint32_t i8042_status_is_obf(uint8_t status) {
    return ((status & I8042_STS_OBF) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t i8042_status_is_ibf(uint8_t status) {
    return ((status & I8042_STS_IBF) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t i8042_status_is_mouse_obf(uint8_t status) {
    return ((status & (I8042_STS_OBF | I8042_STS_AUX_OBF)) ==
            (I8042_STS_OBF | I8042_STS_AUX_OBF)) ? 1U : 0U;
}

WASM_EXPORT uint32_t i8042_status_is_kbd_obf(uint8_t status) {
    return ((status & (I8042_STS_OBF | I8042_STS_AUX_OBF)) ==
            I8042_STS_OBF) ? 1U : 0U;
}

WASM_EXPORT uint32_t i8042_status_can_write(uint8_t status) {
    return ((status & I8042_STS_IBF) == 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t i8042_ccb_encode(
    uint32_t kbd_int,
    uint32_t aux_int,
    uint32_t sys_flag,
    uint32_t kbd_dis,
    uint32_t aux_dis,
    uint32_t xlate
) {
    uint32_t ccb = 0U;
    if (kbd_int)  ccb |= CCB_ENABLE_KBD_INT;
    if (aux_int)  ccb |= CCB_ENABLE_MOUSE_INT;
    if (sys_flag) ccb |= CCB_SYSTEM_FLAG;
    if (kbd_dis)  ccb |= CCB_DISABLE_KBD;
    if (aux_dis)  ccb |= CCB_DISABLE_MOUSE;
    if (xlate)    ccb |= CCB_KBD_TRANSLATE;
    return ccb;
}

WASM_EXPORT uint32_t i8042_ccb_decode(uint8_t ccb) {
    return (uint32_t)(ccb & CCB_VALID_MASK);
}

WASM_EXPORT uint32_t i8042_ccb_has_flag(uint8_t ccb, uint8_t flag) {
    return ((ccb & flag) != 0U) ? 1U : 0U;
}

/* Matches NT 5.1 I8xModifyControllerCommandByte AND/OR pattern (i8042cmn.c) */
WASM_EXPORT uint32_t i8042_ccb_modify(uint8_t ccb, uint8_t mask, uint32_t and_op) {
    if (and_op) {
        return (uint32_t)(ccb & mask);
    }
    return (uint32_t)(ccb | mask);
}

/* =========================================================================
 * Keyboard scan-code Set 1 state machine (kbddep.c)
 * ========================================================================= */

WASM_EXPORT void i8042_kbd_reset(void) {
    g_kbd_state = KBD_STATE_NORMAL;
    g_kbd_pending_flags = 0U;
    g_kbd_last_makecode = 0U;
    g_kbd_last_flags = 0U;
}

WASM_EXPORT uint32_t i8042_kbd_feed_scancode(uint8_t scan_code) {
    /*
     * kbddep.c: In scan code set 1, 0xFF indicates keyboard overrun.
     * Map it to KEYBOARD_OVERRUN_MAKE_CODE with Flags = 0 and reset state.
     */
    if (scan_code == KEYBOARD_OVERRUN_MAKE_CODE) {
        g_kbd_last_makecode = KEYBOARD_OVERRUN_MAKE_CODE;
        g_kbd_last_flags = 0U;
        g_kbd_pending_flags = 0U;
        g_kbd_state = KBD_STATE_NORMAL;
        return 1U;
    }

    switch (g_kbd_state) {
    case KBD_STATE_NORMAL:
        if (scan_code == SCANCODE_E0_PREFIX) {
            g_kbd_pending_flags = KEY_E0;
            g_kbd_state = KBD_STATE_GOT_E0;
            return 0U;
        }
        if (scan_code == SCANCODE_E1_PREFIX) {
            g_kbd_pending_flags = KEY_E1;
            g_kbd_state = KBD_STATE_GOT_E1;
            return 0U;
        }
        /* Single-byte make or break code */
        if (scan_code & SCANCODE_BREAK_BIT) {
            g_kbd_last_makecode = (uint32_t)(scan_code & 0x7FU);
            g_kbd_last_flags = KEY_BREAK;
        } else {
            g_kbd_last_makecode = (uint32_t)scan_code;
            g_kbd_last_flags = KEY_MAKE;
        }
        g_kbd_pending_flags = 0U;
        return 1U;

    case KBD_STATE_GOT_E0:
        if (scan_code & SCANCODE_BREAK_BIT) {
            g_kbd_last_makecode = (uint32_t)(scan_code & 0x7FU);
            g_kbd_last_flags = g_kbd_pending_flags | KEY_BREAK;
        } else {
            g_kbd_last_makecode = (uint32_t)scan_code;
            g_kbd_last_flags = g_kbd_pending_flags;
        }
        g_kbd_pending_flags = 0U;
        g_kbd_state = KBD_STATE_NORMAL;
        return 1U;

    case KBD_STATE_GOT_E1:
        /* Handle standard Pause/Break 6-byte Set 1 sequence: E1 1D 45 E1 9D C5 */
        if (scan_code == SCANCODE_PAUSE_E1_MAKE_2) {
            g_kbd_state = KBD_STATE_GOT_E1_1D;
            return 0U;
        }
        if (scan_code == SCANCODE_PAUSE_E1_BREAK_2) {
            g_kbd_state = KBD_STATE_GOT_E1_9D;
            return 0U;
        }
        if (scan_code & SCANCODE_BREAK_BIT) {
            g_kbd_last_makecode = (uint32_t)(scan_code & 0x7FU);
            g_kbd_last_flags = g_kbd_pending_flags | KEY_BREAK;
        } else {
            g_kbd_last_makecode = (uint32_t)scan_code;
            g_kbd_last_flags = g_kbd_pending_flags;
        }
        g_kbd_pending_flags = 0U;
        g_kbd_state = KBD_STATE_NORMAL;
        return 1U;

    case KBD_STATE_GOT_E1_1D:
        if (scan_code == SCANCODE_PAUSE_E1_MAKE_3) {
            g_kbd_last_makecode = SCANCODE_PAUSE_E1_MAKE_3;
            g_kbd_last_flags = KEY_E1 | KEY_MAKE;
        } else if (scan_code & SCANCODE_BREAK_BIT) {
            g_kbd_last_makecode = (uint32_t)(scan_code & 0x7FU);
            g_kbd_last_flags = KEY_E1 | KEY_BREAK;
        } else {
            g_kbd_last_makecode = (uint32_t)scan_code;
            g_kbd_last_flags = KEY_E1;
        }
        g_kbd_pending_flags = 0U;
        g_kbd_state = KBD_STATE_NORMAL;
        return 1U;

    case KBD_STATE_GOT_E1_9D:
        if (scan_code == SCANCODE_PAUSE_E1_BREAK_3) {
            g_kbd_last_makecode = SCANCODE_PAUSE_E1_MAKE_3;
            g_kbd_last_flags = KEY_E1 | KEY_BREAK;
        } else if (scan_code & SCANCODE_BREAK_BIT) {
            g_kbd_last_makecode = (uint32_t)(scan_code & 0x7FU);
            g_kbd_last_flags = KEY_E1 | KEY_BREAK;
        } else {
            g_kbd_last_makecode = (uint32_t)scan_code;
            g_kbd_last_flags = KEY_E1;
        }
        g_kbd_pending_flags = 0U;
        g_kbd_state = KBD_STATE_NORMAL;
        return 1U;

    default:
        g_kbd_state = KBD_STATE_NORMAL;
        g_kbd_pending_flags = 0U;
        return 0U;
    }
}

WASM_EXPORT uint32_t i8042_kbd_last_makecode(void) {
    return g_kbd_last_makecode;
}

WASM_EXPORT uint32_t i8042_kbd_last_flags(void) {
    return g_kbd_last_flags;
}

WASM_EXPORT uint32_t i8042_kbd_state(void) {
    return g_kbd_state;
}

/* Packs MakeCode (low 16) and Flags (high 16) into one uint32_t */
WASM_EXPORT uint32_t i8042_kbd_last_packed(void) {
    return (g_kbd_last_makecode & 0xFFFFU) | ((g_kbd_last_flags & 0xFFFFU) << 16);
}

/* =========================================================================
 * PS/2 Mouse 3-byte standard & 4-byte wheel/5-button state machine (moudep.c)
 * ========================================================================= */

WASM_EXPORT void i8042_mou_reset(uint32_t mode) {
    if (mode > MOUSE_MODE_5BTN_4B) {
        mode = MOUSE_MODE_STANDARD_3B;
    }
    g_mou_mode = mode;
    g_mou_state = MOU_STATE_IDLE;
    g_mou_prev_buttons = 0U;
    g_mou_cur_sign_ovf = 0U;
    g_mou_prev_sign_ovf = 0U;
    g_mou_last_btn_flags = 0U;
    g_mou_last_btn_data = 0;
    g_mou_last_x = 0;
    g_mou_last_y = 0;
    g_mou_last_overflow = 0U;
}

WASM_EXPORT uint32_t i8042_mou_feed_byte(uint8_t byte) {
    uint8_t prev_buttons;

    switch (g_mou_state) {
    case MOU_STATE_IDLE:
        /*
         * moudep.c: Validate sync bit 3. For wheel / 5-button 4-byte mice,
         * NT 5.1 specifically checks (byte & 0xC8) != 8 to detect a mouse
         * that reset back to 3-byte mode mid-session.
         */
        if (g_mou_mode != MOUSE_MODE_STANDARD_3B) {
            if ((byte & 0xC8U) != MOUSE_SYNC_BIT) {
                g_mou_state = MOU_STATE_IDLE;
                return MOU_FEED_RESYNC;
            }
        } else {
            if ((byte & MOUSE_SYNC_BIT) == 0U) {
                g_mou_state = MOU_STATE_IDLE;
                return MOU_FEED_RESYNC;
            }
        }

        prev_buttons = g_mou_prev_buttons;
        g_mou_last_btn_flags = 0U;
        g_mou_last_btn_data = 0;
        g_mou_last_x = 0;
        g_mou_last_y = 0;
        g_mou_last_overflow = (uint32_t)(byte & (MOUSE_X_OVERFLOW | MOUSE_Y_OVERFLOW));

        if ((byte & MOUSE_LEFT_BUTTON) && !(prev_buttons & MOUSE_LEFT_BUTTON)) {
            g_mou_last_btn_flags |= MOUSE_LEFT_BUTTON_DOWN;
        } else if (!(byte & MOUSE_LEFT_BUTTON) && (prev_buttons & MOUSE_LEFT_BUTTON)) {
            g_mou_last_btn_flags |= MOUSE_LEFT_BUTTON_UP;
        }

        if ((byte & MOUSE_RIGHT_BUTTON) && !(prev_buttons & MOUSE_RIGHT_BUTTON)) {
            g_mou_last_btn_flags |= MOUSE_RIGHT_BUTTON_DOWN;
        } else if (!(byte & MOUSE_RIGHT_BUTTON) && (prev_buttons & MOUSE_RIGHT_BUTTON)) {
            g_mou_last_btn_flags |= MOUSE_RIGHT_BUTTON_UP;
        }

        if ((byte & MOUSE_MIDDLE_BUTTON) && !(prev_buttons & MOUSE_MIDDLE_BUTTON)) {
            g_mou_last_btn_flags |= MOUSE_MIDDLE_BUTTON_DOWN;
        } else if (!(byte & MOUSE_MIDDLE_BUTTON) && (prev_buttons & MOUSE_MIDDLE_BUTTON)) {
            g_mou_last_btn_flags |= MOUSE_MIDDLE_BUTTON_UP;
        }

        /* Preserve buttons 4/5 across byte 1 updates (moudep.c) */
        g_mou_prev_buttons = (uint8_t)((byte & MOUSE_RML_BUTTONS) |
                                       (prev_buttons & MOUSE_BUTTONS_4_5));
        g_mou_cur_sign_ovf = (uint8_t)(byte & MOUSE_SIGN_OVERFLOW_MASK);
        g_mou_state = MOU_STATE_X_MOVEMENT;
        return MOU_FEED_PENDING;

    case MOU_STATE_X_MOVEMENT:
        if (g_mou_cur_sign_ovf & MOUSE_X_OVERFLOW) {
            if ((g_mou_prev_sign_ovf & MOUSE_X_OVERFLOW) &&
                ((g_mou_prev_sign_ovf & MOUSE_X_SIGN) !=
                 (g_mou_cur_sign_ovf & MOUSE_X_SIGN))) {
                g_mou_cur_sign_ovf ^= MOUSE_X_SIGN;
            }
            if (g_mou_cur_sign_ovf & MOUSE_X_SIGN) {
                g_mou_last_x = (int32_t)MOUSE_MAX_NEG_DELTA;
            } else {
                g_mou_last_x = (int32_t)MOUSE_MAX_POS_DELTA;
            }
        } else {
            uint32_t x = (uint32_t)byte;
            if (g_mou_cur_sign_ovf & MOUSE_X_SIGN) {
                x |= MOUSE_MAX_NEG_DELTA;
            }
            g_mou_last_x = (int32_t)x;
        }
        g_mou_state = MOU_STATE_Y_MOVEMENT;
        return MOU_FEED_PENDING;

    case MOU_STATE_Y_MOVEMENT:
        if (g_mou_cur_sign_ovf & MOUSE_Y_OVERFLOW) {
            if ((g_mou_prev_sign_ovf & MOUSE_Y_OVERFLOW) &&
                ((g_mou_prev_sign_ovf & MOUSE_Y_SIGN) !=
                 (g_mou_cur_sign_ovf & MOUSE_Y_SIGN))) {
                g_mou_cur_sign_ovf ^= MOUSE_Y_SIGN;
            }
            if (g_mou_cur_sign_ovf & MOUSE_Y_SIGN) {
                g_mou_last_y = (int32_t)MOUSE_MAX_POS_DELTA;
            } else {
                g_mou_last_y = (int32_t)MOUSE_MAX_NEG_DELTA;
            }
        } else {
            uint32_t y = (uint32_t)byte;
            if (g_mou_cur_sign_ovf & MOUSE_Y_SIGN) {
                y |= MOUSE_MAX_NEG_DELTA;
            }
            /* Negate Y because NT defines positive Y as downward */
            g_mou_last_y = -((int32_t)y);
        }

        g_mou_prev_sign_ovf = g_mou_cur_sign_ovf;

        if (g_mou_mode != MOUSE_MODE_STANDARD_3B) {
            g_mou_state = MOU_STATE_Z_MOVEMENT;
            return MOU_FEED_PENDING;
        }

        g_mou_state = MOU_STATE_IDLE;
        return MOU_FEED_PACKET_READY;

    case MOU_STATE_Z_MOVEMENT:
        if (g_mou_mode == MOUSE_MODE_5BTN_4B) {
            /* 5-button IntelliMouse Explorer: low 4 bits are signed Z delta */
            uint8_t z4 = (uint8_t)(byte & 0x0FU);
            if (z4 != 0U) {
                int32_t delta = (z4 & 0x08U) ? (int32_t)(z4 | 0xFFFFFFF0U)
                                             : (int32_t)z4;
                g_mou_last_btn_data = (-120) * delta;
                g_mou_last_btn_flags |= MOUSE_WHEEL;
            }

            prev_buttons = g_mou_prev_buttons;
            if ((byte & MOUSE_BUTTON_4) && !(prev_buttons & MOUSE_BUTTON_4)) {
                g_mou_last_btn_flags |= MOUSE_BUTTON_4_DOWN;
            } else if (!(byte & MOUSE_BUTTON_4) && (prev_buttons & MOUSE_BUTTON_4)) {
                g_mou_last_btn_flags |= MOUSE_BUTTON_4_UP;
            }

            if ((byte & MOUSE_BUTTON_5) && !(prev_buttons & MOUSE_BUTTON_5)) {
                g_mou_last_btn_flags |= MOUSE_BUTTON_5_DOWN;
            } else if (!(byte & MOUSE_BUTTON_5) && (prev_buttons & MOUSE_BUTTON_5)) {
                g_mou_last_btn_flags |= MOUSE_BUTTON_5_UP;
            }

            g_mou_prev_buttons = (uint8_t)((byte & MOUSE_BUTTONS_4_5) |
                                           (prev_buttons & MOUSE_RML_BUTTONS));
        } else if (byte != 0U) {
            /* Standard 4-byte IntelliMouse: full signed 8-bit Z delta */
            int32_t delta = (byte & 0x80U) ? (int32_t)((uint32_t)byte | 0xFFFFFF00U)
                                           : (int32_t)byte;
            g_mou_last_btn_data = (-120) * delta;
            g_mou_last_btn_flags |= MOUSE_WHEEL;
        }

        g_mou_state = MOU_STATE_IDLE;
        return MOU_FEED_PACKET_READY;

    default:
        g_mou_state = MOU_STATE_IDLE;
        return MOU_FEED_RESYNC;
    }
}

WASM_EXPORT uint32_t i8042_mou_last_button_flags(void) {
    return g_mou_last_btn_flags;
}

WASM_EXPORT int32_t i8042_mou_last_button_data(void) {
    return g_mou_last_btn_data;
}

WASM_EXPORT int32_t i8042_mou_last_x(void) {
    return g_mou_last_x;
}

WASM_EXPORT int32_t i8042_mou_last_y(void) {
    return g_mou_last_y;
}

WASM_EXPORT uint32_t i8042_mou_last_overflow(void) {
    return g_mou_last_overflow;
}

WASM_EXPORT uint32_t i8042_mou_prev_buttons(void) {
    return (uint32_t)g_mou_prev_buttons;
}

WASM_EXPORT uint32_t i8042_mou_state(void) {
    return g_mou_state;
}

WASM_EXPORT uint32_t i8042_mou_mode(void) {
    return g_mou_mode;
}

/* =========================================================================
 * Command ACK/NAK/RESEND protocol state helper (kbddep.c / i8042prt.h)
 * ========================================================================= */

WASM_EXPORT void i8042_cmd_reset(uint32_t resend_max) {
    g_cmd_state = CMD_STATE_IDLE;
    g_cmd_bytes_total = 0U;
    g_cmd_current_byte = 0U;
    g_cmd_resend_count = 0U;
    g_cmd_resend_max = (resend_max == 0U) ? I8042_RESEND_DEFAULT : resend_max;
}

WASM_EXPORT uint32_t i8042_cmd_begin(uint32_t byte_count) {
    if (byte_count == 0U) {
        return 0U;
    }
    g_cmd_state = CMD_STATE_SENDING;
    g_cmd_bytes_total = byte_count;
    g_cmd_current_byte = 1U;
    g_cmd_resend_count = 0U;
    return 1U;
}

WASM_EXPORT uint32_t i8042_cmd_handle_response(uint8_t response) {
    if (response == I8042_RESP_SELF_TEST_PASS) {
        g_cmd_resend_count = 0U;
        return CMD_ACT_SELF_TEST_PASS;
    }
    if (response == I8042_RESP_ECHO) {
        return CMD_ACT_ECHO;
    }
    if (response == I8042_RESP_FAILURE) {
        g_cmd_state = CMD_STATE_IDLE;
        g_cmd_current_byte = 0U;
        g_cmd_bytes_total = 0U;
        return CMD_ACT_FAILURE;
    }

    if (g_cmd_state != CMD_STATE_SENDING) {
        /* kbddep.c: if idle, 0xFA/0xFE are treated as regular scan codes */
        return CMD_ACT_IGNORE;
    }

    if (response == I8042_RESP_ACK) {
        g_cmd_resend_count = 0U;
        if (g_cmd_current_byte < g_cmd_bytes_total) {
            g_cmd_current_byte += 1U;
            return CMD_ACT_SEND_NEXT;
        }
        g_cmd_state = CMD_STATE_IDLE;
        return CMD_ACT_COMPLETE;
    }

    if (response == I8042_RESP_RESEND) {
        if (g_cmd_resend_count < g_cmd_resend_max) {
            g_cmd_resend_count += 1U;
            return CMD_ACT_RESEND;
        }
        g_cmd_state = CMD_STATE_IDLE;
        return CMD_ACT_RETRIES_EXCEEDED;
    }

    return CMD_ACT_IGNORE;
}

WASM_EXPORT uint32_t i8042_cmd_state(void) {
    return g_cmd_state;
}

WASM_EXPORT uint32_t i8042_cmd_resend_count(void) {
    return g_cmd_resend_count;
}

WASM_EXPORT uint32_t i8042_cmd_resend_max(void) {
    return g_cmd_resend_max;
}

WASM_EXPORT uint32_t i8042_cmd_current_byte(void) {
    return g_cmd_current_byte;
}

/* =========================================================================
 * Keyboard typematic byte encoder (0xF3 parameter byte, kbddep.c)
 * ========================================================================= */

/*
 * Direct PS/2 0xF3 parameter byte encoder:
 *   bits 0..4: rate code (0..31)
 *   bits 5..6: delay code (0..3, representing 250/500/750/1000 ms)
 *   bit  7:    0
 */
WASM_EXPORT uint32_t i8042_typematic_encode(uint32_t rate, uint32_t delay) {
    uint32_t r = (rate > 31U) ? 31U : rate;
    uint32_t d = (delay > 3U) ? 3U : delay;
    return (d << 5) | r;
}

/*
 * Exact NT 5.1 I8xConvertTypematicParameters (kbddep.c):
 *   rate_hz:  keys per second (0..27 mapped via TypematicPeriod, >27 -> 0)
 *   delay_ms: milliseconds (clamped to 250..1000, bucketed into 250 ms steps)
 */
WASM_EXPORT uint32_t i8042_typematic_convert_nt(uint32_t rate_hz, uint32_t delay_ms) {
    uint32_t d;
    uint32_t value;

    if (delay_ms < 250U) {
        delay_ms = 250U;
    } else if (delay_ms > 1000U) {
        delay_ms = 1000U;
    }
    d = (delay_ms / 250U) - 1U;
    value = (d << 5);
    if (rate_hz <= 27U) {
        value |= (uint32_t)g_typematic_period[rate_hz];
    }
    return value;
}
