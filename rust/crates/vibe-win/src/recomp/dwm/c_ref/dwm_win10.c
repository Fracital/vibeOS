/*
 * Structured C11 decomp reference for Windows 10 dwm.exe / uDWM.dll
 * (10.0.19041 / 20H1-22H2 Desktop Window Manager).
 *
 * Models:
 *   - CDesktopManager / CTopLevelWindow frame geometry (0px square corners,
 *     1px colored accent border, 32px flat Fluent titlebar, 46x32 Segoe MDL2
 *     caption buttons, Acrylic backdrop parameters).
 *   - CAeroSnapManager 2x2 Quadrant Aero Snap (Left 50%, Right 50%,
 *     Top-Left, Top-Right, Bottom-Left, Bottom-Right, Maximize) and Snap Assist
 *     remaining-space overlay.
 *   - Shared split-screen border detection (<= 8px snap tolerance), magnetic
 *     border docking when dragging a window edge flush against another window,
 *     and synchronized split-divider resizing of both paired windows in lockstep
 *     while enforcing min_width/min_height and workarea bounds.
 */

#ifndef DWM_WIN10_C_REF_H
#define DWM_WIN10_C_REF_H

#include <stdbool.h>
#include <stdint.h>

#define DWM_WIN10_CORNER_RADIUS_PX        0
#define DWM_WIN10_BORDER_WIDTH_PX         1
#define DWM_WIN10_INVISIBLE_RESIZE_PX     7
#define DWM_WIN10_TITLEBAR_HEIGHT_PX      32
#define DWM_WIN10_CAPTION_BTN_WIDTH_PX    46
#define DWM_WIN10_CAPTION_BTN_HEIGHT_PX   32
#define DWM_WIN10_SPLIT_TOLERANCE_PX      8
#define DWM_WIN10_DIVIDER_HIT_HALF_PX     6
#define DWM_WIN10_DIVIDER_BAR_WIDTH_PX    8
#define DWM_WIN10_ACCENT_ACTIVE_BGRA      0xFFD77800u /* #0078D7 */
#define DWM_WIN10_BORDER_INACTIVE_BGRA    0xFFAAAAAAu /* #AAAAAA */
#define DWM_WIN10_CLOSE_HOVER_BGRA        0xFF2311E8u /* #E81123 */
#define DWM_WIN10_ACRYLIC_TINT_OPACITY    0xCCu       /* 80% tint */
#define DWM_WIN10_ACRYLIC_BLUR_RADIUS_PX  30

typedef struct DwmWin10Rect {
    int32_t x;
    int32_t y;
    int32_t width;
    int32_t height;
} DwmWin10Rect;

typedef enum DwmWin10SnapZone {
    DWM_WIN10_SNAP_NONE = 0,
    DWM_WIN10_SNAP_LEFT_HALF = 1,
    DWM_WIN10_SNAP_RIGHT_HALF = 2,
    DWM_WIN10_SNAP_TOP_LEFT = 3,
    DWM_WIN10_SNAP_TOP_RIGHT = 4,
    DWM_WIN10_SNAP_BOTTOM_LEFT = 5,
    DWM_WIN10_SNAP_BOTTOM_RIGHT = 6,
    DWM_WIN10_SNAP_MAXIMIZE = 7
} DwmWin10SnapZone;

typedef enum DwmWin10SplitAxis {
    DWM_WIN10_SPLIT_VERTICAL = 0,   /* Left | Right shared vertical border */
    DWM_WIN10_SPLIT_HORIZONTAL = 1  /* Top / Bottom shared horizontal border */
} DwmWin10SplitAxis;

typedef struct DwmWin10FrameMetrics {
    int32_t corner_radius;
    int32_t border_width;
    int32_t invisible_resize_border;
    int32_t titlebar_height;
    int32_t caption_btn_width;
    int32_t caption_btn_height;
    uint32_t active_accent_color;
    uint32_t inactive_border_color;
    uint32_t close_hover_color;
    uint8_t acrylic_tint_opacity;
    int32_t acrylic_blur_radius;
} DwmWin10FrameMetrics;

typedef struct DwmWin10TopLevelWindow {
    uint32_t hwnd;
    DwmWin10Rect rect;
    DwmWin10Rect restore_rect;
    int32_t min_width;
    int32_t min_height;
    DwmWin10SnapZone snap_zone;
    bool visible;
    bool minimized;
    bool active;
    bool acrylic_enabled;
    int32_t z_order;
} DwmWin10TopLevelWindow;

typedef struct DwmWin10SplitPair {
    uint32_t primary_hwnd;   /* Left (vertical) or Top (horizontal) */
    uint32_t secondary_hwnd; /* Right (vertical) or Bottom (horizontal) */
    DwmWin10SplitAxis axis;
    int32_t divider_pos;     /* X for vertical, Y for horizontal */
    int32_t span_start;      /* Shared overlap start */
    int32_t span_end;        /* Shared overlap end */
} DwmWin10SplitPair;

typedef struct DwmWin10SnapAssistState {
    bool active;
    uint32_t anchor_hwnd;
    DwmWin10SnapZone target_zone;
    DwmWin10Rect preview_rect;
} DwmWin10SnapAssistState;

static inline DwmWin10FrameMetrics dwm_win10_default_frame_metrics(void) {
    DwmWin10FrameMetrics m;
    m.corner_radius = DWM_WIN10_CORNER_RADIUS_PX;
    m.border_width = DWM_WIN10_BORDER_WIDTH_PX;
    m.invisible_resize_border = DWM_WIN10_INVISIBLE_RESIZE_PX;
    m.titlebar_height = DWM_WIN10_TITLEBAR_HEIGHT_PX;
    m.caption_btn_width = DWM_WIN10_CAPTION_BTN_WIDTH_PX;
    m.caption_btn_height = DWM_WIN10_CAPTION_BTN_HEIGHT_PX;
    m.active_accent_color = DWM_WIN10_ACCENT_ACTIVE_BGRA;
    m.inactive_border_color = DWM_WIN10_BORDER_INACTIVE_BGRA;
    m.close_hover_color = DWM_WIN10_CLOSE_HOVER_BGRA;
    m.acrylic_tint_opacity = DWM_WIN10_ACRYLIC_TINT_OPACITY;
    m.acrylic_blur_radius = DWM_WIN10_ACRYLIC_BLUR_RADIUS_PX;
    return m;
}

/*
 * Computes the exact workarea rectangle for any Windows 10 2x2 Quadrant or
 * half-screen Aero Snap zone.
 */
static inline DwmWin10Rect dwm_win10_snap_rect(DwmWin10Rect workarea, DwmWin10SnapZone zone) {
    int32_t half_w = workarea.width / 2;
    int32_t rem_w = workarea.width - half_w;
    int32_t half_h = workarea.height / 2;
    int32_t rem_h = workarea.height - half_h;
    DwmWin10Rect r = workarea;

    switch (zone) {
        case DWM_WIN10_SNAP_LEFT_HALF:
            r.x = workarea.x;
            r.y = workarea.y;
            r.width = half_w;
            r.height = workarea.height;
            break;
        case DWM_WIN10_SNAP_RIGHT_HALF:
            r.x = workarea.x + half_w;
            r.y = workarea.y;
            r.width = rem_w;
            r.height = workarea.height;
            break;
        case DWM_WIN10_SNAP_TOP_LEFT:
            r.x = workarea.x;
            r.y = workarea.y;
            r.width = half_w;
            r.height = half_h;
            break;
        case DWM_WIN10_SNAP_TOP_RIGHT:
            r.x = workarea.x + half_w;
            r.y = workarea.y;
            r.width = rem_w;
            r.height = half_h;
            break;
        case DWM_WIN10_SNAP_BOTTOM_LEFT:
            r.x = workarea.x;
            r.y = workarea.y + half_h;
            r.width = half_w;
            r.height = rem_h;
            break;
        case DWM_WIN10_SNAP_BOTTOM_RIGHT:
            r.x = workarea.x + half_w;
            r.y = workarea.y + half_h;
            r.width = rem_w;
            r.height = rem_h;
            break;
        case DWM_WIN10_SNAP_MAXIMIZE:
        case DWM_WIN10_SNAP_NONE:
        default:
            break;
    }
    return r;
}

/*
 * Detects whether two visible non-minimized windows share an adjacent vertical
 * or horizontal border within DWM_WIN10_SPLIT_TOLERANCE_PX (8px).
 */
static inline bool dwm_win10_detect_shared_border(
    const DwmWin10TopLevelWindow *a,
    const DwmWin10TopLevelWindow *b,
    DwmWin10SplitPair *out_pair
) {
    if (!a || !b || a->hwnd == b->hwnd) return false;
    if (!a->visible || !b->visible || a->minimized || b->minimized) return false;

    int32_t a_right = a->rect.x + a->rect.width;
    int32_t b_right = b->rect.x + b->rect.width;
    int32_t a_bottom = a->rect.y + a->rect.height;
    int32_t b_bottom = b->rect.y + b->rect.height;

    /* Vertical shared border: a on left, b on right */
    int32_t v_gap = b->rect.x - a_right;
    if (v_gap < 0) v_gap = -v_gap;
    int32_t y_start = a->rect.y > b->rect.y ? a->rect.y : b->rect.y;
    int32_t y_end = a_bottom < b_bottom ? a_bottom : b_bottom;
    if (v_gap <= DWM_WIN10_SPLIT_TOLERANCE_PX && (y_end - y_start) >= 32) {
        if (out_pair) {
            out_pair->primary_hwnd = a->hwnd;
            out_pair->secondary_hwnd = b->hwnd;
            out_pair->axis = DWM_WIN10_SPLIT_VERTICAL;
            out_pair->divider_pos = (a_right + b->rect.x) / 2;
            out_pair->span_start = y_start;
            out_pair->span_end = y_end;
        }
        return true;
    }

    /* Horizontal shared border: a on top, b on bottom */
    int32_t h_gap = b->rect.y - a_bottom;
    if (h_gap < 0) h_gap = -h_gap;
    int32_t x_start = a->rect.x > b->rect.x ? a->rect.x : b->rect.x;
    int32_t x_end = a_right < b_right ? a_right : b_right;
    if (h_gap <= DWM_WIN10_SPLIT_TOLERANCE_PX && (x_end - x_start) >= 32) {
        if (out_pair) {
            out_pair->primary_hwnd = a->hwnd;
            out_pair->secondary_hwnd = b->hwnd;
            out_pair->axis = DWM_WIN10_SPLIT_HORIZONTAL;
            out_pair->divider_pos = (a_bottom + b->rect.y) / 2;
            out_pair->span_start = x_start;
            out_pair->span_end = x_end;
        }
        return true;
    }

    return false;
}

/*
 * Synchronized divider drag: resizes both paired windows proportionally in
 * lockstep while clamping to each window's min_width/min_height and workarea.
 */
static inline int32_t dwm_win10_apply_split_divider_drag(
    DwmWin10TopLevelWindow *primary,
    DwmWin10TopLevelWindow *secondary,
    DwmWin10SplitAxis axis,
    int32_t requested_pos,
    DwmWin10Rect workarea
) {
    if (axis == DWM_WIN10_SPLIT_VERTICAL) {
        int32_t left_edge = primary->rect.x;
        int32_t right_edge = secondary->rect.x + secondary->rect.width;
        if (left_edge < workarea.x) left_edge = workarea.x;
        if (right_edge > workarea.x + workarea.width) right_edge = workarea.x + workarea.width;

        int32_t min_pos = left_edge + primary->min_width;
        int32_t max_pos = right_edge - secondary->min_width;
        if (min_pos > max_pos) {
            int32_t mid = (left_edge + right_edge) / 2;
            min_pos = mid;
            max_pos = mid;
        }
        int32_t clamped = requested_pos;
        if (clamped < min_pos) clamped = min_pos;
        if (clamped > max_pos) clamped = max_pos;

        primary->rect.width = clamped - primary->rect.x;
        secondary->rect.x = clamped;
        secondary->rect.width = right_edge - clamped;
        return clamped;
    } else {
        int32_t top_edge = primary->rect.y;
        int32_t bottom_edge = secondary->rect.y + secondary->rect.height;
        if (top_edge < workarea.y) top_edge = workarea.y;
        if (bottom_edge > workarea.y + workarea.height) bottom_edge = workarea.y + workarea.height;

        int32_t min_pos = top_edge + primary->min_height;
        int32_t max_pos = bottom_edge - secondary->min_height;
        if (min_pos > max_pos) {
            int32_t mid = (top_edge + bottom_edge) / 2;
            min_pos = mid;
            max_pos = mid;
        }
        int32_t clamped = requested_pos;
        if (clamped < min_pos) clamped = min_pos;
        if (clamped > max_pos) clamped = max_pos;

        primary->rect.height = clamped - primary->rect.y;
        secondary->rect.y = clamped;
        secondary->rect.height = bottom_edge - clamped;
        return clamped;
    }
}

#endif /* DWM_WIN10_C_REF_H */
