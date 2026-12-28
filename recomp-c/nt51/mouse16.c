/*
 * NT 5.1 (Windows XP SP1) WOW16 MOUSE.DRV (base/mvdm/wow16/drivers/mouse)
 * MOUSEINFO encoding/validation, mickey-to-pixel acceleration and clamping,
 * mouse event bitmask/button transition packets, hardware enable/disable
 * state machine, and INT 33h coordinate normalization ported to freestanding
 * C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/wow16/:
 *   - drivers/mouse/mouse.asm:
 *       MOUSE (entry returns AX=1), Inquire(lp_mouse_info),
 *       Enable(new_event_proc) (saves new_event_proc even when already enabled),
 *       Disable() (no-op when already disabled), WEP() (returns AX=1),
 *       MouseGetIntVect() (returns -1 when no hardware mouse is found).
 *   - drivers/mouse/mouse.def:
 *       LIBRARY MOUSE; EXPORTS Inquire @1, Enable @2, Disable @3,
 *       MouseGetIntVect @4, WEP.
 *   - drivers/mouse/mouse.rcv:
 *       VFT_DRV / VFT2_DRV_MOUSE / "WOW MOUSE Driver Module" / "MOUSE.DRV".
 *   - inc/windefs.inc (lines 76-85) and user/user.inc (lines 1549-1558):
 *       MOUSEINFO / SMOUSEINFO 14-byte layout:
 *         +0  msExists      (BYTE)
 *         +1  msRelative    (BYTE)
 *         +2  msNumButtons  (WORD)
 *         +4  msRate        (WORD)
 *         +6  msXThresh     (WORD)
 *         +8  msYThresh     (WORD)
 *         +10 msXRes        (WORD)
 *         +12 msYRes        (WORD)
 *   - user/user.h (lines 518-529):
 *       tagMOUSEINFO 16-byte extended layout adding:
 *         +14 mouseCommPort (WORD)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- NT 5.1 MOUSE.DRV / MOUSEINFO constants --- */

#define MOUSEINFO_SIZE          14u  /* windefs.inc MOUSEINFO / user.inc SMOUSEINFO */
#define MOUSEINFO_EXT_SIZE      16u  /* user.h tagMOUSEINFO (includes mouseCommPort) */

#define MOUSE_MOVE              0x0001u
#define MOUSE_LEFTDOWN          0x0002u
#define MOUSE_LEFTUP            0x0004u
#define MOUSE_RIGHTDOWN         0x0008u
#define MOUSE_RIGHTUP           0x0010u
#define MOUSE_MIDDLEDOWN        0x0020u
#define MOUSE_MIDDLEUP          0x0040u
#define MOUSE_ABSOLUTE          0x8000u

#define MOUSE_BTN_LEFT          0x0001u
#define MOUSE_BTN_RIGHT         0x0002u
#define MOUSE_BTN_MIDDLE        0x0004u

#define MOUSE_PACKET_SIZE       12u
#define INT33_MAX_COORD         0xFFFFu

#define MOUSE_DEFAULT_BUTTONS   2u
#define MOUSE_DEFAULT_RATE      40u
#define MOUSE_DEFAULT_THRESH    4u
#define MOUSE_DEFAULT_WIDTH     640u
#define MOUSE_DEFAULT_HEIGHT    480u
#define MOUSE_DEFAULT_RATIO     8u   /* INT 33h AX=0Fh default: 8 mickeys per 8 pixels */

#define MOUSE_MAX_BUTTONS       8u
#define MOUSE_MAX_RATE          1000u
#define MOUSE_MAX_COMM_PORT     4u

#define MOUSE_ERR_U32           0xFFFFFFFFu

/* Field indices for mouse16_decode_info_field */
#define MOUSE_FIELD_EXISTS      0u
#define MOUSE_FIELD_RELATIVE    1u
#define MOUSE_FIELD_BUTTONS     2u
#define MOUSE_FIELD_RATE        3u
#define MOUSE_FIELD_XTHRESH     4u
#define MOUSE_FIELD_YTHRESH     5u
#define MOUSE_FIELD_XRES        6u
#define MOUSE_FIELD_YRES        7u
#define MOUSE_FIELD_COMMPORT    8u

/* --- Internal driver state (static, zero heap, small wasm32 stack) --- */

static uint8_t  g_ms_exists     = 1u;
static uint8_t  g_ms_relative   = 1u;
static uint16_t g_ms_buttons    = (uint16_t)MOUSE_DEFAULT_BUTTONS;
static uint16_t g_ms_rate       = (uint16_t)MOUSE_DEFAULT_RATE;
static uint16_t g_ms_x_thresh   = (uint16_t)MOUSE_DEFAULT_THRESH;
static uint16_t g_ms_y_thresh   = (uint16_t)MOUSE_DEFAULT_THRESH;
static uint16_t g_ms_x_res      = (uint16_t)MOUSE_DEFAULT_WIDTH;
static uint16_t g_ms_y_res      = (uint16_t)MOUSE_DEFAULT_HEIGHT;
static uint16_t g_ms_comm_port  = 0u;

static uint8_t  g_enabled       = 0u;
static uint32_t g_event_proc    = 0u;
static int32_t  g_int_vect      = -1;  /* mouse.asm MouseGetIntVect: -1 if no mouse */

static int32_t  g_rect_left     = 0;
static int32_t  g_rect_top      = 0;
static int32_t  g_rect_right    = (int32_t)MOUSE_DEFAULT_WIDTH;
static int32_t  g_rect_bottom   = (int32_t)MOUSE_DEFAULT_HEIGHT;

static int32_t  g_cursor_x      = 0;
static int32_t  g_cursor_y      = 0;
static int32_t  g_frac_x        = 0;
static int32_t  g_frac_y        = 0;
static uint32_t g_ratio_x       = MOUSE_DEFAULT_RATIO;
static uint32_t g_ratio_y       = MOUSE_DEFAULT_RATIO;
static uint32_t g_btn_state     = 0u;

static uint8_t  g_scratch[64];

/* --- Static little-endian and byte helpers (no libc imports) --- */

static void write_u16_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static uint32_t read_u16_le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void zero_bytes(uint8_t *p, uint32_t n) {
    uint32_t i = 0u;
    while (i < n) {
        p[i] = 0u;
        i++;
    }
}

static int32_t clamp_i32(int32_t v, int32_t lo, int32_t hi) {
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}

static int32_t abs_i32(int32_t v) {
    return (v < 0) ? -v : v;
}

static uint32_t validate_info_values(
    uint32_t exists,
    uint32_t relative,
    uint32_t buttons,
    uint32_t rate,
    uint32_t x_thresh,
    uint32_t y_thresh,
    uint32_t x_res,
    uint32_t y_res,
    uint32_t comm_port
) {
    if (exists > 1u || relative > 1u) {
        return 0u;
    }
    if (buttons > MOUSE_MAX_BUTTONS) {
        return 0u;
    }
    if (rate > MOUSE_MAX_RATE) {
        return 0u;
    }
    if (x_thresh > 0xFFFFu || y_thresh > 0xFFFFu) {
        return 0u;
    }
    if (x_res > 0xFFFFu || y_res > 0xFFFFu) {
        return 0u;
    }
    if (comm_port > MOUSE_MAX_COMM_PORT) {
        return 0u;
    }
    return 1u;
}

/* --- Exported helpers --- */

WASM_EXPORT uint8_t *mouse16_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t mouse16_info_size(void) {
    return MOUSEINFO_SIZE;
}

WASM_EXPORT uint32_t mouse16_info_ext_size(void) {
    return MOUSEINFO_EXT_SIZE;
}

WASM_EXPORT uint32_t mouse16_init_drv(void) {
    /* Mirrors MOUSE entry routine in drivers/mouse/mouse.asm */
    return 1u;
}

WASM_EXPORT uint32_t mouse16_wep(uint32_t exit_code) {
    /* Mirrors WEP in drivers/mouse/mouse.asm: always returns 1 */
    (void)exit_code;
    return 1u;
}

WASM_EXPORT void mouse16_reset(void) {
    g_ms_exists    = 1u;
    g_ms_relative  = 1u;
    g_ms_buttons   = (uint16_t)MOUSE_DEFAULT_BUTTONS;
    g_ms_rate      = (uint16_t)MOUSE_DEFAULT_RATE;
    g_ms_x_thresh  = (uint16_t)MOUSE_DEFAULT_THRESH;
    g_ms_y_thresh  = (uint16_t)MOUSE_DEFAULT_THRESH;
    g_ms_x_res     = (uint16_t)MOUSE_DEFAULT_WIDTH;
    g_ms_y_res     = (uint16_t)MOUSE_DEFAULT_HEIGHT;
    g_ms_comm_port = 0u;

    g_enabled      = 0u;
    g_event_proc   = 0u;
    g_int_vect     = -1;

    g_rect_left    = 0;
    g_rect_top     = 0;
    g_rect_right   = (int32_t)MOUSE_DEFAULT_WIDTH;
    g_rect_bottom  = (int32_t)MOUSE_DEFAULT_HEIGHT;

    g_cursor_x     = 0;
    g_cursor_y     = 0;
    g_frac_x       = 0;
    g_frac_y       = 0;
    g_ratio_x      = MOUSE_DEFAULT_RATIO;
    g_ratio_y      = MOUSE_DEFAULT_RATIO;
    g_btn_state    = 0u;

    zero_bytes(g_scratch, (uint32_t)sizeof(g_scratch));
}

/* --- Hardware enable/disable/vector state machine (mouse.asm) --- */

WASM_EXPORT uint32_t mouse16_enable(uint32_t event_proc) {
    /*
     * Per mouse.asm Enable: always save new_event_proc even when already
     * enabled, skipping hardware re-initialization.
     * Returns 1 on initial enable, 2 if already enabled (proc updated).
     */
    g_event_proc = event_proc;
    if (g_enabled != 0u) {
        return 2u;
    }
    g_enabled = 1u;
    g_frac_x = 0;
    g_frac_y = 0;
    return 1u;
}

WASM_EXPORT uint32_t mouse16_disable(void) {
    /*
     * Per mouse.asm Disable: ignore if already disabled.
     * Returns 1 when transitioning enabled -> disabled, 0 if already disabled.
     */
    if (g_enabled == 0u) {
        return 0u;
    }
    g_enabled = 0u;
    g_event_proc = 0u;
    g_frac_x = 0;
    g_frac_y = 0;
    return 1u;
}

WASM_EXPORT uint32_t mouse16_is_enabled(void) {
    return (uint32_t)g_enabled;
}

WASM_EXPORT uint32_t mouse16_get_event_proc(void) {
    return g_event_proc;
}

WASM_EXPORT int32_t mouse16_get_int_vect(void) {
    /* Per mouse.asm MouseGetIntVect: returns -1 if no mouse vector is set */
    return g_int_vect;
}

WASM_EXPORT int32_t mouse16_set_int_vect(int32_t vect) {
    int32_t prev = g_int_vect;
    if (vect != -1 && (vect < 0 || vect > 255)) {
        return -1;
    }
    g_int_vect = vect;
    return prev;
}

/* --- MOUSEINFO encode / decode / validate / Inquire --- */

WASM_EXPORT uint32_t mouse16_encode_info(
    uint8_t *buf,
    uint32_t buf_len,
    uint32_t exists,
    uint32_t relative,
    uint32_t buttons,
    uint32_t rate,
    uint32_t x_thresh,
    uint32_t y_thresh,
    uint32_t x_res,
    uint32_t y_res,
    uint32_t comm_port
) {
    if (buf == 0 || buf_len < MOUSEINFO_SIZE) {
        return 0u;
    }
    if (validate_info_values(
            exists, relative, buttons, rate,
            x_thresh, y_thresh, x_res, y_res,
            (buf_len >= MOUSEINFO_EXT_SIZE) ? comm_port : 0u) == 0u) {
        return 0u;
    }

    buf[0] = (uint8_t)exists;
    buf[1] = (uint8_t)relative;
    write_u16_le(buf + 2, buttons);
    write_u16_le(buf + 4, rate);
    write_u16_le(buf + 6, x_thresh);
    write_u16_le(buf + 8, y_thresh);
    write_u16_le(buf + 10, x_res);
    write_u16_le(buf + 12, y_res);

    if (buf_len >= MOUSEINFO_EXT_SIZE) {
        write_u16_le(buf + 14, comm_port);
        return MOUSEINFO_EXT_SIZE;
    }
    return MOUSEINFO_SIZE;
}

WASM_EXPORT uint32_t mouse16_validate_info(const uint8_t *buf, uint32_t buf_len) {
    uint32_t exists;
    uint32_t relative;
    uint32_t buttons;
    uint32_t rate;
    uint32_t x_thresh;
    uint32_t y_thresh;
    uint32_t x_res;
    uint32_t y_res;
    uint32_t comm_port = 0u;

    if (buf == 0 || buf_len < MOUSEINFO_SIZE) {
        return 0u;
    }

    exists   = (uint32_t)buf[0];
    relative = (uint32_t)buf[1];
    buttons  = read_u16_le(buf + 2);
    rate     = read_u16_le(buf + 4);
    x_thresh = read_u16_le(buf + 6);
    y_thresh = read_u16_le(buf + 8);
    x_res    = read_u16_le(buf + 10);
    y_res    = read_u16_le(buf + 12);
    if (buf_len >= MOUSEINFO_EXT_SIZE) {
        comm_port = read_u16_le(buf + 14);
    }

    return validate_info_values(
        exists, relative, buttons, rate,
        x_thresh, y_thresh, x_res, y_res, comm_port
    );
}

WASM_EXPORT uint32_t mouse16_decode_info_field(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t field_id
) {
    if (buf == 0 || buf_len < MOUSEINFO_SIZE) {
        return MOUSE_ERR_U32;
    }

    switch (field_id) {
        case MOUSE_FIELD_EXISTS:   return (uint32_t)buf[0];
        case MOUSE_FIELD_RELATIVE: return (uint32_t)buf[1];
        case MOUSE_FIELD_BUTTONS:  return read_u16_le(buf + 2);
        case MOUSE_FIELD_RATE:     return read_u16_le(buf + 4);
        case MOUSE_FIELD_XTHRESH:  return read_u16_le(buf + 6);
        case MOUSE_FIELD_YTHRESH:  return read_u16_le(buf + 8);
        case MOUSE_FIELD_XRES:     return read_u16_le(buf + 10);
        case MOUSE_FIELD_YRES:     return read_u16_le(buf + 12);
        case MOUSE_FIELD_COMMPORT:
            if (buf_len < MOUSEINFO_EXT_SIZE) {
                return MOUSE_ERR_U32;
            }
            return read_u16_le(buf + 14);
        default:
            return MOUSE_ERR_U32;
    }
}

WASM_EXPORT uint32_t mouse16_set_info(
    uint32_t exists,
    uint32_t relative,
    uint32_t buttons,
    uint32_t rate,
    uint32_t x_thresh,
    uint32_t y_thresh,
    uint32_t x_res,
    uint32_t y_res,
    uint32_t comm_port
) {
    if (validate_info_values(
            exists, relative, buttons, rate,
            x_thresh, y_thresh, x_res, y_res, comm_port) == 0u) {
        return 0u;
    }

    g_ms_exists    = (uint8_t)exists;
    g_ms_relative  = (uint8_t)relative;
    g_ms_buttons   = (uint16_t)buttons;
    g_ms_rate      = (uint16_t)rate;
    g_ms_x_thresh  = (uint16_t)x_thresh;
    g_ms_y_thresh  = (uint16_t)y_thresh;
    g_ms_x_res     = (uint16_t)x_res;
    g_ms_y_res     = (uint16_t)y_res;
    g_ms_comm_port = (uint16_t)comm_port;
    return 1u;
}

WASM_EXPORT uint32_t mouse16_inquire(uint8_t *buf, uint32_t buf_len) {
    /*
     * Mirrors Inquire(lp_mouse_info) in drivers/mouse/mouse.asm.
     * Returns number of bytes written (14 for MOUSEINFO, 16 for tagMOUSEINFO).
     */
    return mouse16_encode_info(
        buf, buf_len,
        (uint32_t)g_ms_exists,
        (uint32_t)g_ms_relative,
        (uint32_t)g_ms_buttons,
        (uint32_t)g_ms_rate,
        (uint32_t)g_ms_x_thresh,
        (uint32_t)g_ms_y_thresh,
        (uint32_t)g_ms_x_res,
        (uint32_t)g_ms_y_res,
        (uint32_t)g_ms_comm_port
    );
}

/* --- Screen rect, mickey-to-pixel acceleration, and cursor clamping --- */

WASM_EXPORT uint32_t mouse16_set_screen_rect(
    int32_t left,
    int32_t top,
    int32_t right,
    int32_t bottom
) {
    if (right <= left || bottom <= top) {
        return 0u;
    }
    g_rect_left   = left;
    g_rect_top    = top;
    g_rect_right  = right;
    g_rect_bottom = bottom;
    g_cursor_x = clamp_i32(g_cursor_x, g_rect_left, g_rect_right - 1);
    g_cursor_y = clamp_i32(g_cursor_y, g_rect_top, g_rect_bottom - 1);
    return 1u;
}

WASM_EXPORT uint32_t mouse16_set_mickey_ratio(
    uint32_t x_mickeys_per_8px,
    uint32_t y_mickeys_per_8px
) {
    if (x_mickeys_per_8px == 0u || y_mickeys_per_8px == 0u) {
        return 0u;
    }
    if (x_mickeys_per_8px > 0xFFFFu || y_mickeys_per_8px > 0xFFFFu) {
        return 0u;
    }
    g_ratio_x = x_mickeys_per_8px;
    g_ratio_y = y_mickeys_per_8px;
    return 1u;
}

WASM_EXPORT uint32_t mouse16_set_cursor_pos(int32_t x, int32_t y) {
    g_cursor_x = clamp_i32(x, g_rect_left, g_rect_right - 1);
    g_cursor_y = clamp_i32(y, g_rect_top, g_rect_bottom - 1);
    g_frac_x = 0;
    g_frac_y = 0;
    return 1u;
}

WASM_EXPORT int32_t mouse16_get_cursor_x(void) {
    return g_cursor_x;
}

WASM_EXPORT int32_t mouse16_get_cursor_y(void) {
    return g_cursor_y;
}

WASM_EXPORT int32_t mouse16_get_frac_x(void) {
    return g_frac_x;
}

WASM_EXPORT int32_t mouse16_get_frac_y(void) {
    return g_frac_y;
}

WASM_EXPORT uint32_t mouse16_apply_mickeys(int32_t dx_mickeys, int32_t dy_mickeys) {
    int32_t scaled_dx = dx_mickeys;
    int32_t scaled_dy = dy_mickeys;
    int32_t total_x;
    int32_t total_y;
    int32_t px_dx;
    int32_t px_dy;
    int32_t new_x;
    int32_t new_y;
    uint32_t flags = 0u;

    /* Apply threshold doubling per Win16 MOUSE.DRV acceleration model */
    if (g_ms_x_thresh > 0u && abs_i32(scaled_dx) > (int32_t)g_ms_x_thresh) {
        scaled_dx = scaled_dx * 2;
    }
    if (g_ms_y_thresh > 0u && abs_i32(scaled_dy) > (int32_t)g_ms_y_thresh) {
        scaled_dy = scaled_dy * 2;
    }

    /* Convert mickeys to pixels with ratio (mickeys per 8 pixels) and retain remainder */
    total_x = scaled_dx * 8 + g_frac_x;
    total_y = scaled_dy * 8 + g_frac_y;

    px_dx = total_x / (int32_t)g_ratio_x;
    px_dy = total_y / (int32_t)g_ratio_y;

    g_frac_x = total_x % (int32_t)g_ratio_x;
    g_frac_y = total_y % (int32_t)g_ratio_y;

    new_x = clamp_i32(g_cursor_x + px_dx, g_rect_left, g_rect_right - 1);
    new_y = clamp_i32(g_cursor_y + px_dy, g_rect_top, g_rect_bottom - 1);

    if (new_x != g_cursor_x || new_y != g_cursor_y) {
        g_cursor_x = new_x;
        g_cursor_y = new_y;
        flags |= MOUSE_MOVE;
    }
    return flags;
}

/* --- INT 33h coordinate normalization (0..65535 <-> screen_w/h) --- */

WASM_EXPORT uint32_t mouse16_norm_x_to_screen(uint32_t abs_x, uint32_t screen_w) {
    uint32_t clamped = (abs_x > INT33_MAX_COORD) ? INT33_MAX_COORD : abs_x;
    if (screen_w <= 1u) {
        return 0u;
    }
    /* (clamped * (screen_w - 1)) fits safely in uint32_t for screen_w <= 65536 */
    if (screen_w > 65536u) {
        screen_w = 65536u;
    }
    return (clamped * (screen_w - 1u)) / INT33_MAX_COORD;
}

WASM_EXPORT uint32_t mouse16_norm_y_to_screen(uint32_t abs_y, uint32_t screen_h) {
    return mouse16_norm_x_to_screen(abs_y, screen_h);
}

WASM_EXPORT uint32_t mouse16_screen_to_norm_x(uint32_t px, uint32_t screen_w) {
    uint32_t max_px;
    if (screen_w <= 1u) {
        return 0u;
    }
    max_px = screen_w - 1u;
    if (px >= max_px) {
        return INT33_MAX_COORD;
    }
    return (px * INT33_MAX_COORD) / max_px;
}

WASM_EXPORT uint32_t mouse16_screen_to_norm_y(uint32_t py, uint32_t screen_h) {
    return mouse16_screen_to_norm_x(py, screen_h);
}

/* --- Event bitmask, button transitions, and packet builder --- */

WASM_EXPORT uint32_t mouse16_compute_button_flags(
    uint32_t prev_buttons,
    uint32_t new_buttons
) {
    uint32_t changed = prev_buttons ^ new_buttons;
    uint32_t flags = 0u;

    if ((changed & MOUSE_BTN_LEFT) != 0u) {
        flags |= ((new_buttons & MOUSE_BTN_LEFT) != 0u) ? MOUSE_LEFTDOWN : MOUSE_LEFTUP;
    }
    if ((changed & MOUSE_BTN_RIGHT) != 0u) {
        flags |= ((new_buttons & MOUSE_BTN_RIGHT) != 0u) ? MOUSE_RIGHTDOWN : MOUSE_RIGHTUP;
    }
    if ((changed & MOUSE_BTN_MIDDLE) != 0u) {
        flags |= ((new_buttons & MOUSE_BTN_MIDDLE) != 0u) ? MOUSE_MIDDLEDOWN : MOUSE_MIDDLEUP;
    }
    return flags;
}

WASM_EXPORT uint32_t mouse16_get_buttons(void) {
    return g_btn_state;
}

WASM_EXPORT uint32_t mouse16_build_event_packet(
    uint8_t *out,
    uint32_t out_len,
    uint32_t flags,
    int32_t x,
    int32_t y,
    uint32_t buttons,
    uint32_t extra
) {
    if (out == 0 || out_len < MOUSE_PACKET_SIZE) {
        return 0u;
    }
    write_u16_le(out + 0, flags);
    write_u16_le(out + 2, (uint32_t)x);
    write_u16_le(out + 4, (uint32_t)y);
    write_u16_le(out + 6, buttons);
    write_u32_le(out + 8, extra);
    return MOUSE_PACKET_SIZE;
}

WASM_EXPORT uint32_t mouse16_process_relative(
    int32_t dx_mickeys,
    int32_t dy_mickeys,
    uint32_t new_buttons,
    uint8_t *out,
    uint32_t out_len
) {
    uint32_t btn_mask = new_buttons & 0x07u;
    uint32_t flags = mouse16_apply_mickeys(dx_mickeys, dy_mickeys);
    flags |= mouse16_compute_button_flags(g_btn_state, btn_mask);
    g_btn_state = btn_mask;

    if (out != 0 && out_len >= MOUSE_PACKET_SIZE) {
        mouse16_build_event_packet(
            out, out_len, flags, g_cursor_x, g_cursor_y, g_btn_state, 0u
        );
    }
    return flags;
}

WASM_EXPORT uint32_t mouse16_process_absolute(
    uint32_t abs_x,
    uint32_t abs_y,
    uint32_t new_buttons,
    uint8_t *out,
    uint32_t out_len
) {
    uint32_t btn_mask = new_buttons & 0x07u;
    uint32_t rect_w = (uint32_t)(g_rect_right - g_rect_left);
    uint32_t rect_h = (uint32_t)(g_rect_bottom - g_rect_top);
    int32_t new_x = g_rect_left + (int32_t)mouse16_norm_x_to_screen(abs_x, rect_w);
    int32_t new_y = g_rect_top + (int32_t)mouse16_norm_y_to_screen(abs_y, rect_h);
    uint32_t flags = MOUSE_ABSOLUTE;

    if (new_x != g_cursor_x || new_y != g_cursor_y) {
        g_cursor_x = new_x;
        g_cursor_y = new_y;
        flags |= MOUSE_MOVE;
    }
    g_frac_x = 0;
    g_frac_y = 0;

    flags |= mouse16_compute_button_flags(g_btn_state, btn_mask);
    g_btn_state = btn_mask;

    if (out != 0 && out_len >= MOUSE_PACKET_SIZE) {
        mouse16_build_event_packet(
            out, out_len, flags, g_cursor_x, g_cursor_y, g_btn_state, 0u
        );
    }
    return flags;
}
