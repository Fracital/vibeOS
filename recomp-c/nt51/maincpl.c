/*
 * NT 5.1 (Windows XP SP1) Mouse & Keyboard Control Panel (main.cpl)
 * core input parameter, acceleration curve, wheel, repeat-rate, caret blink,
 * and double-click hit-test helpers ported to freestanding C -> wasm32.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/cpls/main/main.h:
 *       MAIN.CPL shared definitions
 *   - shell/cpls/main/mousebut.c:
 *       DBLCLICK_MIN (200), DBLCLICK_MAX (900), DBLCLICK_DEFAULT_TIME (500),
 *       DBLCLICK_TIME_SLIDER_MIN (0), DBLCLICK_TIME_SLIDER_MAX (10),
 *       DBLCLICK_TICKS_TO_TIME, DBLCLICK_TIME_TO_TICKS,
 *       CLICKLOCK_TIME_SLIDER_MIN (1), CLICKLOCK_TIME_SLIDER_MAX (11),
 *       CLICKLOCK_TIME_FACTOR (200)
 *   - shell/cpls/main/mousemov.c:
 *       TRAILMIN (2), TRAILMAX (7),
 *       MOTION_TB_MIN (0), MOTION_TB_MAX (10), MOTION_TB_STEP (1),
 *       _SetPointerAcceleration (Thresh1=6, Thresh2=10, Accel=1 when enhanced),
 *       _SetPointerMotion, _GetPointerMotion
 *   - shell/cpls/main/mousewhl.c:
 *       SCROLL_DEFAULT (3), MIN_SCROLL_LINES (1), MAX_SCROLL_LINES (100),
 *       WHEEL_PAGESCROLL (0xFFFFFFFF)
 *   - shell/cpls/main/keybdspd.c:
 *       KSPEED_MIN (0), KSPEED_MAX (31), KDELAY_MIN (0), KDELAY_MAX (3),
 *       CURSORMIN (200), CURSORMAX (1300, converted to -1 = off; max active 1200)
 *   - windows/core/ntuser/kernel/rare.c:
 *       CalculateMouseSensitivity (256-scaled LUT for sensitivity 1..20)
 *   - windows/core/ntuser/kernel/ntinput.c:
 *       DoMouseAccel, sensitivity remainder accumulation
 *   - windows/core/ntuser/kernel/userk.h:
 *       MOUSE_SENSITIVITY_MIN (1), MOUSE_SENSITIVITY_DEFAULT (10),
 *       MOUSE_SENSITIVITY_MAX (20)
 *
 * Plain ASCII only. Zero imports, no memcpy/memset, no __multi3.
 */

#include <stdint.h>

#define MAINCPL_EXPORT __attribute__((visibility("default")))

/* Double-click constants (shell/cpls/main/mousebut.c) */
#define DBLCLICK_VALID_MIN        100u
#define DBLCLICK_MIN              200u
#define DBLCLICK_MAX              900u
#define DBLCLICK_DEFAULT_TIME     500u
#define DBLCLICK_TIME_SLIDER_MIN  0u
#define DBLCLICK_TIME_SLIDER_MAX  10u
#define DBLCLICK_TICKMULT         70u /* (900 - 200) / (10 - 0) */
#define DBLCLICK_MAX_DIM_PX       64u
#define DBLCLICK_DEFAULT_W_PX     4u
#define DBLCLICK_DEFAULT_H_PX     4u

/* ClickLock constants (shell/cpls/main/mousebut.c) */
#define CLICKLOCK_TIME_SLIDER_MIN 1u
#define CLICKLOCK_TIME_SLIDER_MAX 11u
#define CLICKLOCK_TIME_FACTOR     200u
#define CLICKLOCK_MIN_MS          (CLICKLOCK_TIME_SLIDER_MIN * CLICKLOCK_TIME_FACTOR)
#define CLICKLOCK_MAX_MS          (CLICKLOCK_TIME_SLIDER_MAX * CLICKLOCK_TIME_FACTOR)
#define CLICKLOCK_DEFAULT_MS      1200u

/* Pointer motion & trails constants (shell/cpls/main/mousemov.c, userk.h) */
#define TRAILMIN                  2u
#define TRAILMAX                  7u
#define MOTION_TB_MIN             0u
#define MOTION_TB_MAX             10u
#define MOTION_TB_DEFAULT         5u
#define MOUSE_SENSITIVITY_MIN     1u
#define MOUSE_SENSITIVITY_DEFAULT 10u
#define MOUSE_SENSITIVITY_MAX     20u
#define ENHANCED_THRESH1          6u
#define ENHANCED_THRESH2          10u
#define ENHANCED_ACCEL            1u

/* Mouse wheel constants (shell/cpls/main/mousewhl.c) */
#define SCROLL_DEFAULT            3u
#define MIN_SCROLL_LINES          1u
#define MAX_SCROLL_LINES          100u
#define WHEEL_DELTA               120
#define WHEEL_PAGESCROLL          0xFFFFFFFFu

/* Keyboard repeat & caret blink constants (shell/cpls/main/keybdspd.c) */
#define KSPEED_MIN                0u
#define KSPEED_MAX                31u
#define KDELAY_MIN                0u
#define KDELAY_MAX                3u
#define KDELAY_DEFAULT            1u
#define KSPEED_DEFAULT            31u
#define CURSORMIN                 200u
#define CURSOR_ACTIVE_MAX         1200u
#define CURSORMAX                 1300u
#define CARET_DEFAULT_MS          530u

/* Validation bitmask flags for maincpl_validate_mouse_buttons */
#define MB_ERR_SWAP               (1u << 0)
#define MB_ERR_DBL_TIME           (1u << 1)
#define MB_ERR_DBL_WIDTH          (1u << 2)
#define MB_ERR_DBL_HEIGHT         (1u << 3)
#define MB_ERR_CLICKLOCK_FLAG     (1u << 4)
#define MB_ERR_CLICKLOCK_TIME     (1u << 5)
#define MB_ERR_SONAR              (1u << 6)
#define MB_ERR_HIDE_POINTER       (1u << 7)
#define MB_ERR_SNAP_TO_DEFAULT    (1u << 8)

/*
 * Exact 256-scaled sensitivity factor lookup table from NT 5.1
 * windows/core/ntuser/kernel/rare.c CalculateMouseSensitivity():
 *   0..2:   lSens * 256 / 32
 *   3..10:  (lSens - 2) * 256 / 8
 *   11..20: (lSens - 6) * 256 / 4
 */
static const uint32_t g_sensitivity_lut[21] = {
      0u, /*  0: 0/32 (not selectable via SPI_SETMOUSESPEED) */
      8u, /*  1: 1/32 */
     16u, /*  2: 1/16 */
     32u, /*  3: 1/8  */
     64u, /*  4: 1/4  */
     96u, /*  5: 3/8  */
    128u, /*  6: 1/2  */
    160u, /*  7: 5/8  */
    192u, /*  8: 3/4  */
    224u, /*  9: 7/8  */
    256u, /* 10: 1    */
    320u, /* 11: 5/4  */
    384u, /* 12: 3/2  */
    448u, /* 13: 7/4  */
    512u, /* 14: 2    */
    576u, /* 15: 9/4  */
    640u, /* 16: 5/2  */
    704u, /* 17: 11/4 */
    768u, /* 18: 3    */
    832u, /* 19: 13/4 */
    896u  /* 20: 7/2  */
};

/* Static state holding validated main.cpl mouse button settings */
static uint32_t g_swap_buttons;
static uint32_t g_dbl_click_ms = DBLCLICK_DEFAULT_TIME;
static uint32_t g_dbl_w_px = DBLCLICK_DEFAULT_W_PX;
static uint32_t g_dbl_h_px = DBLCLICK_DEFAULT_H_PX;
static uint32_t g_clicklock_enable;
static uint32_t g_clicklock_ms = CLICKLOCK_DEFAULT_MS;
static uint32_t g_sonar;
static uint32_t g_hide_pointer;
static uint32_t g_snap_to_default;

static uint32_t u32_abs_i32(int32_t v)
{
    if (v >= 0) {
        return (uint32_t)v;
    }
    return 0u - (uint32_t)v;
}

static uint32_t u32_clamp(uint32_t v, uint32_t lo, uint32_t hi)
{
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}

MAINCPL_EXPORT void maincpl_init_defaults(void)
{
    g_swap_buttons = 0u;
    g_dbl_click_ms = DBLCLICK_DEFAULT_TIME;
    g_dbl_w_px = DBLCLICK_DEFAULT_W_PX;
    g_dbl_h_px = DBLCLICK_DEFAULT_H_PX;
    g_clicklock_enable = 0u;
    g_clicklock_ms = CLICKLOCK_DEFAULT_MS;
    g_sonar = 0u;
    g_hide_pointer = 0u;
    g_snap_to_default = 0u;
}

/*
 * Validates mouse button and double-click settings.
 * Returns 0 when all parameters are valid, or a bitmask of MB_ERR_* flags.
 */
MAINCPL_EXPORT uint32_t maincpl_validate_mouse_buttons(
    uint32_t swap_buttons,
    uint32_t dbl_click_ms,
    uint32_t dbl_w_px,
    uint32_t dbl_h_px,
    uint32_t clicklock_enable,
    uint32_t clicklock_ms,
    uint32_t sonar,
    uint32_t hide_pointer,
    uint32_t snap_to_default)
{
    uint32_t err = 0u;

    if (swap_buttons > 1u) {
        err |= MB_ERR_SWAP;
    }
    if (dbl_click_ms < DBLCLICK_VALID_MIN || dbl_click_ms > DBLCLICK_MAX) {
        err |= MB_ERR_DBL_TIME;
    }
    if (dbl_w_px > DBLCLICK_MAX_DIM_PX) {
        err |= MB_ERR_DBL_WIDTH;
    }
    if (dbl_h_px > DBLCLICK_MAX_DIM_PX) {
        err |= MB_ERR_DBL_HEIGHT;
    }
    if (clicklock_enable > 1u) {
        err |= MB_ERR_CLICKLOCK_FLAG;
    }
    if (clicklock_ms < CLICKLOCK_MIN_MS || clicklock_ms > CLICKLOCK_MAX_MS) {
        err |= MB_ERR_CLICKLOCK_TIME;
    }
    if (sonar > 1u) {
        err |= MB_ERR_SONAR;
    }
    if (hide_pointer > 1u) {
        err |= MB_ERR_HIDE_POINTER;
    }
    if (snap_to_default > 1u) {
        err |= MB_ERR_SNAP_TO_DEFAULT;
    }

    return err;
}

/*
 * Validates, clamps, and stores mouse button settings into static state.
 * Returns the validation error bitmask (0 if no field needed clamping).
 */
MAINCPL_EXPORT uint32_t maincpl_set_mouse_buttons(
    uint32_t swap_buttons,
    uint32_t dbl_click_ms,
    uint32_t dbl_w_px,
    uint32_t dbl_h_px,
    uint32_t clicklock_enable,
    uint32_t clicklock_ms,
    uint32_t sonar,
    uint32_t hide_pointer,
    uint32_t snap_to_default)
{
    uint32_t err = maincpl_validate_mouse_buttons(
        swap_buttons,
        dbl_click_ms,
        dbl_w_px,
        dbl_h_px,
        clicklock_enable,
        clicklock_ms,
        sonar,
        hide_pointer,
        snap_to_default);

    g_swap_buttons = swap_buttons ? 1u : 0u;
    g_dbl_click_ms = u32_clamp(dbl_click_ms, DBLCLICK_VALID_MIN, DBLCLICK_MAX);
    g_dbl_w_px = u32_clamp(dbl_w_px, 0u, DBLCLICK_MAX_DIM_PX);
    g_dbl_h_px = u32_clamp(dbl_h_px, 0u, DBLCLICK_MAX_DIM_PX);
    g_clicklock_enable = clicklock_enable ? 1u : 0u;
    g_clicklock_ms = u32_clamp(clicklock_ms, CLICKLOCK_MIN_MS, CLICKLOCK_MAX_MS);
    g_sonar = sonar ? 1u : 0u;
    g_hide_pointer = hide_pointer ? 1u : 0u;
    g_snap_to_default = snap_to_default ? 1u : 0u;

    return err;
}

/* Writes the 9 stored mouse button settings into out_buf (9 uint32_t slots). */
MAINCPL_EXPORT uint32_t maincpl_get_mouse_buttons(uint32_t *out_buf)
{
    if (!out_buf) {
        return 0u;
    }
    out_buf[0] = g_swap_buttons;
    out_buf[1] = g_dbl_click_ms;
    out_buf[2] = g_dbl_w_px;
    out_buf[3] = g_dbl_h_px;
    out_buf[4] = g_clicklock_enable;
    out_buf[5] = g_clicklock_ms;
    out_buf[6] = g_sonar;
    out_buf[7] = g_hide_pointer;
    out_buf[8] = g_snap_to_default;
    return 9u;
}

/* DBLCLICK_TICKS_TO_TIME from shell/cpls/main/mousebut.c */
MAINCPL_EXPORT uint32_t maincpl_dblclick_ticks_to_time(uint32_t ticks)
{
    uint32_t t = u32_clamp(ticks, DBLCLICK_TIME_SLIDER_MIN, DBLCLICK_TIME_SLIDER_MAX);
    return ((DBLCLICK_TIME_SLIDER_MAX - t) * DBLCLICK_TICKMULT) + DBLCLICK_MIN;
}

/* DBLCLICK_TIME_TO_TICKS from shell/cpls/main/mousebut.c */
MAINCPL_EXPORT uint32_t maincpl_dblclick_time_to_ticks(uint32_t ms)
{
    uint32_t m = u32_clamp(ms, DBLCLICK_MIN, DBLCLICK_MAX);
    return DBLCLICK_TIME_SLIDER_MAX - ((m - DBLCLICK_MIN) / DBLCLICK_TICKMULT);
}

/* ClickLock slider <-> ms conversion from shell/cpls/main/mousebut.c */
MAINCPL_EXPORT uint32_t maincpl_clicklock_ticks_to_ms(uint32_t ticks)
{
    uint32_t t = u32_clamp(ticks, CLICKLOCK_TIME_SLIDER_MIN, CLICKLOCK_TIME_SLIDER_MAX);
    return t * CLICKLOCK_TIME_FACTOR;
}

MAINCPL_EXPORT uint32_t maincpl_clicklock_ms_to_ticks(uint32_t ms)
{
    uint32_t t = ms / CLICKLOCK_TIME_FACTOR;
    return u32_clamp(t, CLICKLOCK_TIME_SLIDER_MIN, CLICKLOCK_TIME_SLIDER_MAX);
}

/*
 * _GetPointerMotion mapping from shell/cpls/main/mousemov.c:
 * valid SPI_GETMOUSESPEED values 1..20 map to spi_speed / 2;
 * invalid values default to midpoint 5.
 */
MAINCPL_EXPORT uint32_t maincpl_mouse_speed_to_trackbar(uint32_t spi_speed)
{
    if (spi_speed >= MOUSE_SENSITIVITY_MIN && spi_speed <= MOUSE_SENSITIVITY_MAX) {
        return spi_speed / 2u;
    }
    return MOTION_TB_DEFAULT;
}

/*
 * _SetPointerMotion mapping from shell/cpls/main/mousemov.c:
 * trackbar 0 maps to 1 (SPI_SETMOUSESPEED rejects 0), 1..10 map to trackbar * 2.
 */
MAINCPL_EXPORT uint32_t maincpl_trackbar_to_mouse_speed(uint32_t trackbar)
{
    if (trackbar > MOTION_TB_MAX) {
        return MOUSE_SENSITIVITY_DEFAULT;
    }
    if (trackbar == 0u) {
        return MOUSE_SENSITIVITY_MIN;
    }
    return trackbar * 2u;
}

/*
 * Returns the 256-scaled sensitivity factor from NT 5.1
 * CalculateMouseSensitivity (rare.c), clamped to [1, 20].
 */
MAINCPL_EXPORT uint32_t maincpl_get_sensitivity_factor(uint32_t spi_speed)
{
    uint32_t s = u32_clamp(spi_speed, MOUSE_SENSITIVITY_MIN, MOUSE_SENSITIVITY_MAX);
    return g_sensitivity_lut[s];
}

/*
 * _SetPointerAcceleration from shell/cpls/main/mousemov.c:
 * Enhanced Pointer Precision checked -> Thresh1=6, Thresh2=10, Accel=1.
 * Unchecked -> Thresh1=0, Thresh2=0, Accel=0.
 */
MAINCPL_EXPORT uint32_t maincpl_get_accel_params(
    uint32_t enhanced,
    uint32_t *out_thresh1,
    uint32_t *out_thresh2,
    uint32_t *out_accel)
{
    uint32_t t1 = 0u;
    uint32_t t2 = 0u;
    uint32_t ac = 0u;

    if (enhanced != 0u) {
        t1 = ENHANCED_THRESH1;
        t2 = ENHANCED_THRESH2;
        ac = ENHANCED_ACCEL;
    }
    if (out_thresh1) {
        *out_thresh1 = t1;
    }
    if (out_thresh2) {
        *out_thresh2 = t2;
    }
    if (out_accel) {
        *out_accel = ac;
    }
    return enhanced ? 1u : 0u;
}

/* DoMouseAccel from windows/core/ntuser/kernel/ntinput.c */
MAINCPL_EXPORT int32_t maincpl_apply_mouse_accel(
    int32_t delta,
    uint32_t thresh1,
    uint32_t thresh2,
    uint32_t accel)
{
    int32_t new_delta = delta;
    uint32_t mag = u32_abs_i32(delta);

    if (accel != 0u && mag > thresh1) {
        new_delta *= 2;
        if (accel == 2u && mag > thresh2) {
            new_delta *= 2;
        }
    }
    return new_delta;
}

/*
 * Sub-unit mouse sensitivity scaling from ntinput.c:3239-3256.
 * Applies g_sensitivity_lut[spi_speed] / 256 with remainder accumulation.
 */
MAINCPL_EXPORT int32_t maincpl_apply_sensitivity(
    int32_t delta,
    uint32_t spi_speed,
    int32_t remainder,
    int32_t *out_remainder)
{
    int32_t factor = (int32_t)maincpl_get_sensitivity_factor(spi_speed);
    int32_t num;
    int32_t out_delta = 0;
    int32_t rem = remainder;

    if (delta != 0) {
        num = delta * factor + remainder;
        out_delta = num / 256;
        rem = num % 256;
        if (num < 0 && rem > 0) {
            out_delta++;
            rem -= 256;
        }
    }
    if (out_remainder) {
        *out_remainder = rem;
    }
    return out_delta;
}

/* Pointer trails validator from shell/cpls/main/mousemov.c (0 = off, 2..7 = on) */
MAINCPL_EXPORT uint32_t maincpl_validate_pointer_trails(uint32_t trails)
{
    if (trails == 0u) {
        return 1u;
    }
    return (trails >= TRAILMIN && trails <= TRAILMAX) ? 1u : 0u;
}

/*
 * Mouse wheel scroll lines validator from shell/cpls/main/mousewhl.c.
 * Accepts 0..100 or WHEEL_PAGESCROLL (0xFFFFFFFF).
 */
MAINCPL_EXPORT uint32_t maincpl_validate_wheel_lines(uint32_t lines)
{
    if (lines == WHEEL_PAGESCROLL) {
        return 1u;
    }
    return (lines <= MAX_SCROLL_LINES) ? 1u : 0u;
}

/* Normalizes invalid scroll lines to SCROLL_DEFAULT (3) */
MAINCPL_EXPORT uint32_t maincpl_normalize_wheel_lines(uint32_t lines)
{
    if (lines == WHEEL_PAGESCROLL || lines <= MAX_SCROLL_LINES) {
        return lines;
    }
    return SCROLL_DEFAULT;
}

/*
 * Converts raw WM_MOUSEWHEEL delta (120 per notch) to logical lines.
 * Overflow-safe without 64-bit math.
 */
MAINCPL_EXPORT int32_t maincpl_wheel_delta_to_lines(
    int32_t wheel_delta,
    uint32_t scroll_lines,
    uint32_t page_lines)
{
    int32_t notches = wheel_delta / WHEEL_DELTA;
    int32_t rem = wheel_delta % WHEEL_DELTA;
    int32_t scale;

    if (scroll_lines == WHEEL_PAGESCROLL) {
        scale = (int32_t)page_lines;
    } else if (scroll_lines <= MAX_SCROLL_LINES) {
        scale = (int32_t)scroll_lines;
    } else {
        scale = (int32_t)SCROLL_DEFAULT;
    }

    return notches * scale + (rem * scale) / WHEEL_DELTA;
}

/*
 * Converts raw WM_MOUSEWHEEL delta (120 per notch) to pixels.
 * Overflow-safe without 64-bit math.
 */
MAINCPL_EXPORT int32_t maincpl_wheel_delta_to_pixels(
    int32_t wheel_delta,
    uint32_t scroll_lines,
    uint32_t line_height_px,
    uint32_t page_height_px)
{
    int32_t notches = wheel_delta / WHEEL_DELTA;
    int32_t rem = wheel_delta % WHEEL_DELTA;
    int32_t px_per_notch;

    if (scroll_lines == WHEEL_PAGESCROLL) {
        px_per_notch = (int32_t)page_height_px;
    } else if (scroll_lines <= MAX_SCROLL_LINES) {
        px_per_notch = (int32_t)(scroll_lines * line_height_px);
    } else {
        px_per_notch = (int32_t)(SCROLL_DEFAULT * line_height_px);
    }

    return notches * px_per_notch + (rem * px_per_notch) / WHEEL_DELTA;
}

/* Keyboard repeat delay (0..3 -> 250/500/750/1000 ms, keybdspd.c) */
MAINCPL_EXPORT uint32_t maincpl_kbd_delay_to_ms(uint32_t delay_idx)
{
    uint32_t idx = u32_clamp(delay_idx, KDELAY_MIN, KDELAY_MAX);
    return (idx + 1u) * 250u;
}

MAINCPL_EXPORT uint32_t maincpl_kbd_ms_to_delay(uint32_t delay_ms)
{
    if (delay_ms < 375u) {
        return 0u;
    }
    if (delay_ms < 625u) {
        return 1u;
    }
    if (delay_ms < 875u) {
        return 2u;
    }
    return 3u;
}

/* UI inversion KDELAY_MAX - nDelay + KDELAY_MIN from keybdspd.c:239,280 */
MAINCPL_EXPORT uint32_t maincpl_kbd_delay_ui_invert(uint32_t val)
{
    uint32_t v = u32_clamp(val, KDELAY_MIN, KDELAY_MAX);
    return KDELAY_MAX - v + KDELAY_MIN;
}

/*
 * Keyboard repeat rate (0..31 -> 2.0..30.0 chars/sec, returned in tenths: 20..300).
 * Linear mapping across KSPEED_MIN..KSPEED_MAX with exact endpoints.
 */
MAINCPL_EXPORT uint32_t maincpl_kbd_rate_to_cps_x10(uint32_t speed_idx)
{
    uint32_t s = u32_clamp(speed_idx, KSPEED_MIN, KSPEED_MAX);
    return 20u + (s * 280u + 15u) / KSPEED_MAX;
}

/* Repeat interval in ms derived from cps_x10 (speed 0 -> 500 ms, speed 31 -> 33 ms) */
MAINCPL_EXPORT uint32_t maincpl_kbd_rate_to_interval_ms(uint32_t speed_idx)
{
    uint32_t cps_x10 = maincpl_kbd_rate_to_cps_x10(speed_idx);
    return 10000u / cps_x10;
}

MAINCPL_EXPORT uint32_t maincpl_validate_kbd_speed(uint32_t delay_idx, uint32_t speed_idx)
{
    return (delay_idx <= KDELAY_MAX && speed_idx <= KSPEED_MAX) ? 1u : 0u;
}

/*
 * Caret blink rate validator from shell/cpls/main/keybdspd.c.
 * Accepts -1 (no blink) or 200..1200 ms.
 */
MAINCPL_EXPORT uint32_t maincpl_validate_caret_blink(int32_t blink_ms)
{
    if (blink_ms == -1) {
        return 1u;
    }
    return (blink_ms >= (int32_t)CURSORMIN && blink_ms <= (int32_t)CURSOR_ACTIVE_MAX) ? 1u : 0u;
}

/* Caret blink slider (0..11) -> ms from keybdspd.c:363 (0 -> -1 off, 1..11 -> 1200..200) */
MAINCPL_EXPORT int32_t maincpl_caret_slider_to_ms(uint32_t slider_pos)
{
    uint32_t s = u32_clamp(slider_pos, 0u, (CURSORMAX - CURSORMIN) / 100u);
    uint32_t interval = CURSORMAX - (s * 100u);
    if (interval >= CURSORMAX) {
        return -1;
    }
    return (int32_t)interval;
}

/* Inverse of maincpl_caret_slider_to_ms (-1 -> 0, 200..1200 -> 11..1) */
MAINCPL_EXPORT uint32_t maincpl_caret_ms_to_slider(int32_t blink_ms)
{
    if (blink_ms == -1 || blink_ms > (int32_t)CURSOR_ACTIVE_MAX) {
        return 0u;
    }
    if (blink_ms < (int32_t)CURSORMIN) {
        return (CURSORMAX - CURSORMIN) / 100u;
    }
    return (CURSORMAX - (uint32_t)blink_ms) / 100u;
}

/*
 * Double-click hit test helper:
 * returns 1 if dt_ms <= max_ms and |dx| <= dbl_w/2 and |dy| <= dbl_h/2.
 */
MAINCPL_EXPORT uint32_t maincpl_dblclick_hit_test(
    uint32_t dt_ms,
    int32_t dx,
    int32_t dy,
    uint32_t max_ms,
    uint32_t dbl_w,
    uint32_t dbl_h)
{
    if (dt_ms > max_ms) {
        return 0u;
    }
    if (u32_abs_i32(dx) > (dbl_w / 2u)) {
        return 0u;
    }
    if (u32_abs_i32(dy) > (dbl_h / 2u)) {
        return 0u;
    }
    return 1u;
}

MAINCPL_EXPORT uint32_t maincpl_dblclick_hit_test_current(
    uint32_t dt_ms,
    int32_t dx,
    int32_t dy)
{
    return maincpl_dblclick_hit_test(dt_ms, dx, dy, g_dbl_click_ms, g_dbl_w_px, g_dbl_h_px);
}
