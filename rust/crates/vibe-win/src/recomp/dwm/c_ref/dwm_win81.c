/*
 * Windows 8.1 dwm.exe / uDWM.dll Compositor Reference (C11)
 *
 * Models authentic Windows 8.1 Desktop Window Manager behavior:
 *   - Flat Metro square chrome (0px corner radius, 1px solid border, zero Aero glass)
 *   - Centered 30px titlebar caption text
 *   - Caption buttons: 28x20 Minimize, 28x20 Maximize/Restore, 45x20 #C75050 Close
 *   - Variable-ratio side-by-side Metro Snap (50/50, 30/70, 70/30, continuous)
 *   - 22px draggable Metro split divider gutter with 3-dot grip handle
 *   - Automatic adjacent-border split-screen detection (<= 8px tolerance)
 *     and synchronized two-window divider drag with min-size clamping
 */

#ifndef VIBEOS_DWM_WIN81_C_REF_H
#define VIBEOS_DWM_WIN81_C_REF_H

#include <stdbool.h>
#include <stdint.h>

#define DWM_WIN81_MAX_WINDOWS           64
#define DWM_WIN81_CORNER_RADIUS_PX      0
#define DWM_WIN81_BORDER_PX             1
#define DWM_WIN81_TITLEBAR_H_PX         30
#define DWM_WIN81_MIN_BTN_W_PX          28
#define DWM_WIN81_MIN_BTN_H_PX          20
#define DWM_WIN81_MAX_BTN_W_PX          28
#define DWM_WIN81_MAX_BTN_H_PX          20
#define DWM_WIN81_CLOSE_BTN_W_PX        45
#define DWM_WIN81_CLOSE_BTN_H_PX        20
#define DWM_WIN81_CLOSE_BTN_BG_RGB      0xC75050u
#define DWM_WIN81_CLOSE_BTN_HOVER_RGB   0xE04343u
#define DWM_WIN81_DIVIDER_GUTTER_PX     22
#define DWM_WIN81_DIVIDER_BG_RGB        0x1F1F1Fu
#define DWM_WIN81_DIVIDER_DOT_RGB       0xFFFFFFu
#define DWM_WIN81_SNAP_TOLERANCE_PX     8
#define DWM_WIN81_DEFAULT_MIN_PANE_W_PX 320
#define DWM_WIN81_DEFAULT_MIN_PANE_H_PX 200

typedef struct DwmWin81Rect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} DwmWin81Rect;

typedef enum DwmWin81SnapZone {
    DWM_WIN81_SNAP_NONE = 0,
    DWM_WIN81_SNAP_LEFT = 1,
    DWM_WIN81_SNAP_RIGHT = 2,
    DWM_WIN81_SNAP_MAXIMIZED = 3
} DwmWin81SnapZone;

typedef enum DwmWin81SplitAxis {
    DWM_WIN81_AXIS_VERTICAL = 0,
    DWM_WIN81_AXIS_HORIZONTAL = 1
} DwmWin81SplitAxis;

typedef struct DwmWin81Window {
    uint32_t id;
    DwmWin81Rect rect;
    DwmWin81Rect restore_rect;
    int32_t min_width;
    int32_t min_height;
    bool visible;
    bool minimized;
    DwmWin81SnapZone snap_zone;
    uint32_t z_order;
} DwmWin81Window;

typedef struct DwmWin81SplitPair {
    uint32_t first_id;
    uint32_t second_id;
    DwmWin81SplitAxis axis;
    int32_t divider_pos;
    int32_t gutter_width;
    DwmWin81Rect gutter_rect;
} DwmWin81SplitPair;

typedef struct CWin81DesktopManager {
    DwmWin81Rect work_area;
    DwmWin81Window windows[DWM_WIN81_MAX_WINDOWS];
    uint32_t window_count;
    bool divider_drag_active;
    DwmWin81SplitPair active_pair;
} CWin81DesktopManager;

static inline int32_t dwm_win81_clamp(int32_t v, int32_t lo, int32_t hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static inline int32_t dwm_win81_abs(int32_t v) {
    return v < 0 ? -v : v;
}

/*
 * Applies a Win8.1 variable-ratio side-by-side snap between left and right panes
 * separated by the 22px Metro divider gutter.
 */
static inline void dwm_win81_apply_split_ratio(
    const DwmWin81Rect *work_area,
    DwmWin81Window *left_win,
    DwmWin81Window *right_win,
    float left_ratio
) {
    int32_t gutter = DWM_WIN81_DIVIDER_GUTTER_PX;
    int32_t usable_w = work_area->w - gutter;
    if (usable_w < 2) return;

    int32_t min_l = left_win->min_width > 0 ? left_win->min_width : DWM_WIN81_DEFAULT_MIN_PANE_W_PX;
    int32_t min_r = right_win->min_width > 0 ? right_win->min_width : DWM_WIN81_DEFAULT_MIN_PANE_W_PX;
    if (min_l + min_r > usable_w) {
        min_l = usable_w / 2;
        min_r = usable_w - min_l;
    }

    int32_t desired_l = (int32_t)((float)usable_w * left_ratio + 0.5f);
    int32_t left_w = dwm_win81_clamp(desired_l, min_l, usable_w - min_r);
    int32_t right_w = usable_w - left_w;

    left_win->rect.x = work_area->x;
    left_win->rect.y = work_area->y;
    left_win->rect.w = left_w;
    left_win->rect.h = work_area->h;
    left_win->snap_zone = DWM_WIN81_SNAP_LEFT;

    right_win->rect.x = work_area->x + left_w + gutter;
    right_win->rect.y = work_area->y;
    right_win->rect.w = right_w;
    right_win->rect.h = work_area->h;
    right_win->snap_zone = DWM_WIN81_SNAP_RIGHT;
}

/*
 * Detects whether two visible, non-minimized windows share a vertical border
 * (either flush within <= 8px or separated by the 22px Metro split gutter).
 */
static inline bool dwm_win81_detect_vertical_pair(
    const DwmWin81Window *a,
    const DwmWin81Window *b,
    DwmWin81SplitPair *out_pair
) {
    if (!a->visible || a->minimized || !b->visible || b->minimized) {
        return false;
    }
    int32_t top = a->rect.y > b->rect.y ? a->rect.y : b->rect.y;
    int32_t bot_a = a->rect.y + a->rect.h;
    int32_t bot_b = b->rect.y + b->rect.h;
    int32_t bot = bot_a < bot_b ? bot_a : bot_b;
    if (bot - top < 48) {
        return false;
    }

    int32_t gap = b->rect.x - (a->rect.x + a->rect.w);
    bool flush_match = dwm_win81_abs(gap) <= DWM_WIN81_SNAP_TOLERANCE_PX;
    bool gutter_match = dwm_win81_abs(gap - DWM_WIN81_DIVIDER_GUTTER_PX) <= DWM_WIN81_SNAP_TOLERANCE_PX;
    if (!flush_match && !gutter_match) {
        return false;
    }

    int32_t gw = gutter_match ? DWM_WIN81_DIVIDER_GUTTER_PX : 0;
    int32_t center_x = a->rect.x + a->rect.w + (gap / 2);
    out_pair->first_id = a->id;
    out_pair->second_id = b->id;
    out_pair->axis = DWM_WIN81_AXIS_VERTICAL;
    out_pair->divider_pos = center_x;
    out_pair->gutter_width = gw;
    out_pair->gutter_rect.x = center_x - (DWM_WIN81_DIVIDER_GUTTER_PX / 2);
    out_pair->gutter_rect.y = top;
    out_pair->gutter_rect.w = DWM_WIN81_DIVIDER_GUTTER_PX;
    out_pair->gutter_rect.h = bot - top;
    return true;
}

/*
 * Synchronized divider drag update for a vertical split pair.
 */
static inline void dwm_win81_drag_vertical_pair(
    DwmWin81Window *left_win,
    DwmWin81Window *right_win,
    int32_t gutter_width,
    int32_t pointer_x
) {
    int32_t total_left = left_win->rect.x;
    int32_t total_right = right_win->rect.x + right_win->rect.w;
    int32_t usable = total_right - total_left - gutter_width;
    if (usable < 2) return;

    int32_t min_l = left_win->min_width > 0 ? left_win->min_width : 160;
    int32_t min_r = right_win->min_width > 0 ? right_win->min_width : 160;
    if (min_l + min_r > usable) {
        min_l = usable / 2;
        min_r = usable - min_l;
    }

    int32_t desired_left_w = pointer_x - total_left - (gutter_width / 2);
    int32_t new_left_w = dwm_win81_clamp(desired_left_w, min_l, usable - min_r);
    int32_t new_right_w = usable - new_left_w;

    left_win->rect.w = new_left_w;
    right_win->rect.x = total_left + new_left_w + gutter_width;
    right_win->rect.w = new_right_w;
}

#endif /* VIBEOS_DWM_WIN81_C_REF_H */
