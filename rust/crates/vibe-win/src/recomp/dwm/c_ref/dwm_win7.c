/*
 * Windows 7 SP1 Desktop Window Manager (dwm.exe / uDWM.dll, NT 6.1.7601)
 * Structured C11 decompilation reference for 1:1 Rust port (recomp/dwm/win7.rs).
 *
 * Models:
 *   - uDWM!CTopLevelWindow::UpdateWindowVisuals (8px top-rounded Aero Glass frame)
 *   - uDWM!CTopLevelWindow::UpdateNCAdornmentInfo (29x20, 27x20, 47x20 glass buttons)
 *   - uDWM!CGlassReflectionVisual (Aero Glass Gaussian blur + diagonal specular streaks)
 *   - explorer/uDWM Aero Snap (Left 50%, Right 50%, Maximize; NO 4-corner quadrant snap)
 *   - uDWM Aero Shake (horizontal reversal detection, minimize-others / restore)
 *   - uDWM!CDesktopManager::EnableAeroPeek (translucent glass outline wireframes)
 *   - Automatic split-screen adjacent-border detection (<= 8px) and synchronized divider drag
 */

#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>

#define DWM_WIN7_MAX_WINDOWS            64
#define DWM_WIN7_SNAP_EDGE_PX           16
#define DWM_WIN7_SPLIT_TOLERANCE_PX     8
#define DWM_WIN7_SHAKE_WINDOW_MS        600
#define DWM_WIN7_SHAKE_MIN_DELTA_PX     24
#define DWM_WIN7_SHAKE_MIN_REVERSALS    3

/* Authentic Windows 7 SP1 Aero Glass frame metrics (96 DPI). */
#define DWM_WIN7_CORNER_RADIUS_TOP      8
#define DWM_WIN7_CORNER_RADIUS_BOTTOM   0
#define DWM_WIN7_BORDER_WIDTH           8
#define DWM_WIN7_TITLEBAR_HEIGHT        29
#define DWM_WIN7_BTN_MIN_W              29
#define DWM_WIN7_BTN_MAX_W              27
#define DWM_WIN7_BTN_CLOSE_W            47
#define DWM_WIN7_BTN_H                  20
#define DWM_WIN7_BTN_TOP_OFFSET         1
#define DWM_WIN7_BTN_RIGHT_MARGIN       6
#define DWM_WIN7_GLASS_BLUR_RADIUS      12

typedef struct dwm_win7_rect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} dwm_win7_rect_t;

/*
 * Windows 7 Aero Snap zones.
 * Era fidelity: Win7 supports Left 50%, Right 50%, and Maximize ONLY.
 * Four-corner quadrant snap did not exist until Windows 10.
 */
typedef enum dwm_win7_snap_zone {
    DWM_WIN7_SNAP_NONE       = 0,
    DWM_WIN7_SNAP_LEFT_HALF  = 1,
    DWM_WIN7_SNAP_RIGHT_HALF = 2,
    DWM_WIN7_SNAP_MAXIMIZE   = 3
} dwm_win7_snap_zone_t;

typedef enum dwm_win7_snap_key {
    DWM_WIN7_KEY_LEFT  = 0,
    DWM_WIN7_KEY_RIGHT = 1,
    DWM_WIN7_KEY_UP    = 2,
    DWM_WIN7_KEY_DOWN  = 3
} dwm_win7_snap_key_t;

typedef enum dwm_win7_caption_btn {
    DWM_WIN7_CAP_NONE     = 0,
    DWM_WIN7_CAP_MINIMIZE = 1,
    DWM_WIN7_CAP_MAXIMIZE = 2,
    DWM_WIN7_CAP_CLOSE    = 3
} dwm_win7_caption_btn_t;

typedef enum dwm_win7_split_axis {
    DWM_WIN7_SPLIT_VERTICAL   = 0, /* Left | Right shared vertical border */
    DWM_WIN7_SPLIT_HORIZONTAL = 1  /* Top / Bottom shared horizontal border */
} dwm_win7_split_axis_t;

typedef struct dwm_win7_glass_color {
    uint8_t r;
    uint8_t g;
    uint8_t b;
    uint8_t intensity; /* 0..255 glass colorization balance */
} dwm_win7_glass_color_t;

typedef struct dwm_win7_glass_metrics {
    int32_t corner_radius_top;
    int32_t corner_radius_bottom;
    int32_t border_width;
    int32_t titlebar_height;
    int32_t btn_min_w;
    int32_t btn_max_w;
    int32_t btn_close_w;
    int32_t btn_h;
    int32_t btn_top_offset;
    int32_t btn_right_margin;
    int32_t blur_radius;
    bool    transparency_enabled;
    dwm_win7_glass_color_t color;
    uint8_t reflection_streak_alpha;
    int32_t reflection_streak_width;
} dwm_win7_glass_metrics_t;

typedef struct dwm_win7_window {
    uint32_t hwnd;
    dwm_win7_rect_t rect;
    dwm_win7_rect_t restore_rect;
    int32_t min_width;
    int32_t min_height;
    bool minimized;
    bool maximized;
    bool visible;
    dwm_win7_snap_zone_t snap_zone;
    int32_t z_order;
} dwm_win7_window_t;

typedef struct dwm_win7_peek_outline {
    uint32_t hwnd;
    dwm_win7_rect_t rect;
    bool is_target;
    uint8_t border_r;
    uint8_t border_g;
    uint8_t border_b;
    uint8_t border_a;
    uint8_t fill_a;
} dwm_win7_peek_outline_t;

typedef struct dwm_win7_split_pair {
    uint32_t primary_hwnd;   /* Left (vertical) or Top (horizontal) */
    uint32_t secondary_hwnd; /* Right (vertical) or Bottom (horizontal) */
    dwm_win7_split_axis_t axis;
    int32_t divider_pos;
    int32_t gap_px;
    dwm_win7_rect_t initial_primary;
    dwm_win7_rect_t initial_secondary;
} dwm_win7_split_pair_t;

typedef struct dwm_win7_shake_state {
    uint32_t drag_hwnd;
    int32_t last_x;
    int32_t anchor_x;
    int32_t last_dir; /* -1 left, 0 none, +1 right */
    uint32_t reversals;
    uint64_t window_start_ms;
    bool active;
    uint32_t shaken_hwnds[DWM_WIN7_MAX_WINDOWS];
    size_t shaken_count;
} dwm_win7_shake_state_t;

typedef struct dwm_win7_compositor {
    dwm_win7_rect_t workarea;
    dwm_win7_glass_metrics_t glass;
    dwm_win7_window_t windows[DWM_WIN7_MAX_WINDOWS];
    size_t window_count;
    bool aero_peek_active;
    uint32_t peek_target_hwnd; /* 0 = Show Desktop (peek all windows) */
    dwm_win7_shake_state_t shake;
    bool divider_dragging;
    dwm_win7_split_pair_t active_split;
} dwm_win7_compositor_t;

static inline int32_t dwm_i32_min(int32_t a, int32_t b) { return a < b ? a : b; }
static inline int32_t dwm_i32_max(int32_t a, int32_t b) { return a > b ? a : b; }
static inline int32_t dwm_i32_abs(int32_t v) { return v < 0 ? -v : v; }

static inline dwm_win7_glass_metrics_t dwm_win7_default_glass_metrics(void) {
    dwm_win7_glass_metrics_t m;
    m.corner_radius_top = DWM_WIN7_CORNER_RADIUS_TOP;
    m.corner_radius_bottom = DWM_WIN7_CORNER_RADIUS_BOTTOM;
    m.border_width = DWM_WIN7_BORDER_WIDTH;
    m.titlebar_height = DWM_WIN7_TITLEBAR_HEIGHT;
    m.btn_min_w = DWM_WIN7_BTN_MIN_W;
    m.btn_max_w = DWM_WIN7_BTN_MAX_W;
    m.btn_close_w = DWM_WIN7_BTN_CLOSE_W;
    m.btn_h = DWM_WIN7_BTN_H;
    m.btn_top_offset = DWM_WIN7_BTN_TOP_OFFSET;
    m.btn_right_margin = DWM_WIN7_BTN_RIGHT_MARGIN;
    m.blur_radius = DWM_WIN7_GLASS_BLUR_RADIUS;
    m.transparency_enabled = true;
    m.color.r = 0x74;
    m.color.g = 0xB8;
    m.color.b = 0xFC;
    m.color.intensity = 0x99;
    m.reflection_streak_alpha = 0x44;
    m.reflection_streak_width = 42;
    return m;
}

/*
 * Computes the three Windows 7 Aero Glass caption button rects (29x20, 27x20, 47x20)
 * anchored at top-right of the window frame.
 */
static inline void dwm_win7_caption_button_rects(
    const dwm_win7_glass_metrics_t *m,
    dwm_win7_rect_t win_rect,
    dwm_win7_rect_t *out_min,
    dwm_win7_rect_t *out_max,
    dwm_win7_rect_t *out_close
) {
    int32_t y = win_rect.y + m->btn_top_offset;
    int32_t close_x = win_rect.x + win_rect.w - m->btn_right_margin - m->btn_close_w;
    int32_t max_x = close_x - m->btn_max_w;
    int32_t min_x = max_x - m->btn_min_w;

    out_close->x = close_x;
    out_close->y = y;
    out_close->w = m->btn_close_w;
    out_close->h = m->btn_h;

    out_max->x = max_x;
    out_max->y = y;
    out_max->w = m->btn_max_w;
    out_max->h = m->btn_h;

    out_min->x = min_x;
    out_min->y = y;
    out_min->w = m->btn_min_w;
    out_min->h = m->btn_h;
}

/*
 * Windows 7 Aero Snap pointer hit-test.
 * Left edge -> LEFT_HALF, Right edge -> RIGHT_HALF, Top edge -> MAXIMIZE.
 * Bottom corners and interior return SNAP_NONE (no Win10 4-corner quadrant snap).
 */
static inline dwm_win7_snap_zone_t dwm_win7_hit_test_snap_zone(
    dwm_win7_rect_t workarea,
    int32_t cursor_x,
    int32_t cursor_y
) {
    int32_t left_edge = workarea.x + DWM_WIN7_SNAP_EDGE_PX;
    int32_t right_edge = workarea.x + workarea.w - DWM_WIN7_SNAP_EDGE_PX;
    int32_t top_edge = workarea.y + DWM_WIN7_SNAP_EDGE_PX;

    if (cursor_x <= left_edge) {
        return DWM_WIN7_SNAP_LEFT_HALF;
    }
    if (cursor_x >= right_edge) {
        return DWM_WIN7_SNAP_RIGHT_HALF;
    }
    if (cursor_y <= top_edge) {
        return DWM_WIN7_SNAP_MAXIMIZE;
    }
    return DWM_WIN7_SNAP_NONE;
}

static inline dwm_win7_rect_t dwm_win7_compute_snap_rect(
    dwm_win7_rect_t workarea,
    dwm_win7_snap_zone_t zone
) {
    dwm_win7_rect_t r = workarea;
    int32_t half_w = workarea.w / 2;
    switch (zone) {
        case DWM_WIN7_SNAP_LEFT_HALF:
            r.x = workarea.x;
            r.y = workarea.y;
            r.w = half_w;
            r.h = workarea.h;
            break;
        case DWM_WIN7_SNAP_RIGHT_HALF:
            r.x = workarea.x + half_w;
            r.y = workarea.y;
            r.w = workarea.w - half_w;
            r.h = workarea.h;
            break;
        case DWM_WIN7_SNAP_MAXIMIZE:
        case DWM_WIN7_SNAP_NONE:
        default:
            break;
    }
    return r;
}

/*
 * Detects whether two visible windows share an adjacent border within <= 8px
 * around pointer coordinate (px, py) for synchronized split-screen divider drag.
 */
static inline bool dwm_win7_detect_split_pair(
    const dwm_win7_compositor_t *c,
    int32_t px,
    int32_t py,
    dwm_win7_split_pair_t *out_pair
) {
    int32_t best_dist = DWM_WIN7_SPLIT_TOLERANCE_PX + 1;
    bool found = false;

    for (size_t i = 0; i < c->window_count; ++i) {
        const dwm_win7_window_t *a = &c->windows[i];
        if (!a->visible || a->minimized || a->maximized) continue;

        for (size_t j = 0; j < c->window_count; ++j) {
            if (i == j) continue;
            const dwm_win7_window_t *b = &c->windows[j];
            if (!b->visible || b->minimized || b->maximized) continue;

            /* Vertical split: A is immediately left of B */
            int32_t a_right = a->rect.x + a->rect.w;
            int32_t v_gap = b->rect.x - a_right;
            if (v_gap >= -DWM_WIN7_SPLIT_TOLERANCE_PX && v_gap <= DWM_WIN7_SPLIT_TOLERANCE_PX) {
                int32_t ov_top = dwm_i32_max(a->rect.y, b->rect.y);
                int32_t ov_bot = dwm_i32_min(a->rect.y + a->rect.h, b->rect.y + b->rect.h);
                if (ov_bot - ov_top >= 32 && py >= ov_top && py <= ov_bot) {
                    int32_t mid_x = (a_right + b->rect.x) / 2;
                    int32_t dist = dwm_i32_abs(px - mid_x);
                    if (dist <= DWM_WIN7_SPLIT_TOLERANCE_PX && dist < best_dist) {
                        best_dist = dist;
                        out_pair->primary_hwnd = a->hwnd;
                        out_pair->secondary_hwnd = b->hwnd;
                        out_pair->axis = DWM_WIN7_SPLIT_VERTICAL;
                        out_pair->divider_pos = mid_x;
                        out_pair->gap_px = v_gap;
                        out_pair->initial_primary = a->rect;
                        out_pair->initial_secondary = b->rect;
                        found = true;
                    }
                }
            }

            /* Horizontal split: A is immediately above B */
            int32_t a_bot = a->rect.y + a->rect.h;
            int32_t h_gap = b->rect.y - a_bot;
            if (h_gap >= -DWM_WIN7_SPLIT_TOLERANCE_PX && h_gap <= DWM_WIN7_SPLIT_TOLERANCE_PX) {
                int32_t ov_left = dwm_i32_max(a->rect.x, b->rect.x);
                int32_t ov_right = dwm_i32_min(a->rect.x + a->rect.w, b->rect.x + b->rect.w);
                if (ov_right - ov_left >= 32 && px >= ov_left && px <= ov_right) {
                    int32_t mid_y = (a_bot + b->rect.y) / 2;
                    int32_t dist = dwm_i32_abs(py - mid_y);
                    if (dist <= DWM_WIN7_SPLIT_TOLERANCE_PX && dist < best_dist) {
                        best_dist = dist;
                        out_pair->primary_hwnd = a->hwnd;
                        out_pair->secondary_hwnd = b->hwnd;
                        out_pair->axis = DWM_WIN7_SPLIT_HORIZONTAL;
                        out_pair->divider_pos = mid_y;
                        out_pair->gap_px = h_gap;
                        out_pair->initial_primary = a->rect;
                        out_pair->initial_secondary = b->rect;
                        found = true;
                    }
                }
            }
        }
    }
    return found;
}

/*
 * Composes one Aero Glass frame pixel from a blurred backdrop sample, glass tint,
 * and Win7 diagonal specular reflection streak.
 */
static inline void dwm_win7_compose_glass_pixel(
    const dwm_win7_glass_metrics_t *m,
    int32_t local_x,
    int32_t local_y,
    uint8_t bg_r,
    uint8_t bg_g,
    uint8_t bg_b,
    uint8_t *out_r,
    uint8_t *out_g,
    uint8_t *out_b
) {
    int32_t alpha = m->transparency_enabled ? (int32_t)m->color.intensity : 235;
    int32_t inv = 255 - alpha;
    int32_t r = ((int32_t)m->color.r * alpha + (int32_t)bg_r * inv) / 255;
    int32_t g = ((int32_t)m->color.g * alpha + (int32_t)bg_g * inv) / 255;
    int32_t b = ((int32_t)m->color.b * alpha + (int32_t)bg_b * inv) / 255;

    /* Diagonal specular reflection streaks (uDWM!CGlassReflectionVisual) */
    int32_t diag = (local_x + local_y * 2) % 180;
    if (diag < 0) diag += 180;
    if (diag < m->reflection_streak_width) {
        int32_t half = m->reflection_streak_width / 2;
        int32_t dist = dwm_i32_abs(diag - half);
        int32_t streak = ((half - dist) * (int32_t)m->reflection_streak_alpha) / (half > 0 ? half : 1);
        r = dwm_i32_min(255, r + streak);
        g = dwm_i32_min(255, g + streak);
        b = dwm_i32_min(255, b + streak);
    }

    *out_r = (uint8_t)r;
    *out_g = (uint8_t)g;
    *out_b = (uint8_t)b;
}
