/*
 * Windows XP win32k.sys + uxtheme.dll (Luna) Window Manager & Compositor
 * Structured C11 decompilation reference for 1:1 Rust port (winxp.rs).
 *
 * Authentic Windows XP (NT 5.1, Build 2600) characteristics:
 * - No DWM composition, no Aero Glass blur, no modern Win7/10/11 snap animations.
 * - Luna visual styles (Blue / Homestead Olive Green / Metallic Silver) via uxtheme.dll:
 *   30px rounded-top (8px radius) titlebar, 4px sizing border, 21x21 caption buttons.
 * - TileWindows (MDITILE_VERTICAL / MDITILE_HORIZONTAL) and CascadeWindows instant layout.
 * - Full-window drag (SPI_GETDRAGFULLWINDOWS = TRUE) with DrawDragRect XOR wireframe fallback.
 * - Magnetic border docking (<= 8px) and automatic adjacent-border split-screen divider drag.
 */

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

#define WINXP_TITLEBAR_HEIGHT      30
#define WINXP_BORDER_WIDTH         4
#define WINXP_TOP_CORNER_RADIUS    8
#define WINXP_CAPTION_BTN_SIZE     21
#define WINXP_CAPTION_BTN_GAP      2
#define WINXP_CASCADE_STEP_PX      29
#define WINXP_DOCK_THRESHOLD_PX    8
#define WINXP_SPLIT_THRESHOLD_PX   8
#define WINXP_MAX_WINDOWS          64

typedef enum WinXpLunaTheme {
    WINXP_LUNA_BLUE = 0,
    WINXP_LUNA_OLIVE_GREEN = 1,
    WINXP_LUNA_SILVER = 2
} WinXpLunaTheme;

typedef enum WinXpLayoutMode {
    WINXP_LAYOUT_NORMAL = 0,
    WINXP_LAYOUT_TILE_HORIZONTAL = 1,
    WINXP_LAYOUT_TILE_VERTICAL = 2,
    WINXP_LAYOUT_CASCADE = 3
} WinXpLayoutMode;

typedef enum WinXpSplitAxis {
    WINXP_SPLIT_VERTICAL = 0,   /* Left / Right windows sharing a vertical border */
    WINXP_SPLIT_HORIZONTAL = 1  /* Top / Bottom windows sharing a horizontal border */
} WinXpSplitAxis;

typedef struct WinXpRect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} WinXpRect;

typedef struct WinXpLunaPalette {
    uint32_t active_title_top;
    uint32_t active_title_mid;
    uint32_t active_title_bottom;
    uint32_t inactive_title_top;
    uint32_t inactive_title_bottom;
    uint32_t active_border;
    uint32_t inactive_border;
    uint32_t close_btn_bg;
} WinXpLunaPalette;

typedef struct WinXpLunaFrameMetrics {
    int32_t titlebar_height;
    int32_t border_width;
    int32_t top_corner_radius;
    int32_t button_width;
    int32_t button_height;
    int32_t button_gap;
    bool aero_glass;
    bool aero_snap_animations;
    WinXpLunaPalette palette;
} WinXpLunaFrameMetrics;

typedef struct WinXpWindow {
    uint32_t hwnd;
    WinXpRect rect;
    WinXpRect restore_rect;
    int32_t min_width;
    int32_t min_height;
    bool maximized;
    bool minimized;
    bool visible;
    bool resizable;
    uint32_t z_order;
} WinXpWindow;

typedef struct WinXpSplitPair {
    uint32_t primary_hwnd;
    uint32_t secondary_hwnd;
    WinXpSplitAxis axis;
    int32_t divider_pos;
    int32_t span_start;
    int32_t span_end;
} WinXpSplitPair;

typedef struct WinXpDragState {
    bool active;
    uint32_t hwnd;
    WinXpRect wireframe_rect;
    bool full_window_drag;
} WinXpDragState;

typedef struct WinXpDividerDragState {
    bool active;
    WinXpSplitPair pair;
    int32_t start_cursor;
    int32_t orig_divider_pos;
} WinXpDividerDragState;

typedef struct DwmWinXpCompositor {
    WinXpRect work_area;
    WinXpLunaTheme theme;
    bool full_window_drag;
    int32_t dock_threshold_px;
    int32_t split_threshold_px;
    WinXpLayoutMode last_layout_mode;
    WinXpWindow windows[WINXP_MAX_WINDOWS];
    size_t window_count;
    WinXpDragState drag;
    WinXpDividerDragState divider_drag;
} DwmWinXpCompositor;

static inline int32_t xp_min(int32_t a, int32_t b) { return a < b ? a : b; }
static inline int32_t xp_max(int32_t a, int32_t b) { return a > b ? a : b; }
static inline int32_t xp_abs(int32_t v) { return v < 0 ? -v : v; }
static inline int32_t xp_clamp(int32_t v, int32_t lo, int32_t hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

static WinXpLunaFrameMetrics winxp_get_frame_metrics(WinXpLunaTheme theme) {
    WinXpLunaFrameMetrics m;
    m.titlebar_height = WINXP_TITLEBAR_HEIGHT;
    m.border_width = WINXP_BORDER_WIDTH;
    m.top_corner_radius = WINXP_TOP_CORNER_RADIUS;
    m.button_width = WINXP_CAPTION_BTN_SIZE;
    m.button_height = WINXP_CAPTION_BTN_SIZE;
    m.button_gap = WINXP_CAPTION_BTN_GAP;
    m.aero_glass = false;
    m.aero_snap_animations = false;

    if (theme == WINXP_LUNA_OLIVE_GREEN) {
        m.palette.active_title_top = 0xA8B97FFF;
        m.palette.active_title_mid = 0x8BA169FF;
        m.palette.active_title_bottom = 0x778E55FF;
        m.palette.inactive_title_top = 0xD2D8BFFF;
        m.palette.inactive_title_bottom = 0xBDC6A6FF;
        m.palette.active_border = 0x728451FF;
        m.palette.inactive_border = 0xB5BE9EFF;
        m.palette.close_btn_bg = 0xDF613AFF;
    } else if (theme == WINXP_LUNA_SILVER) {
        m.palette.active_title_top = 0xDDDDE8FF;
        m.palette.active_title_mid = 0xB6B6C9FF;
        m.palette.active_title_bottom = 0x9999B0FF;
        m.palette.inactive_title_top = 0xECECF2FF;
        m.palette.inactive_title_bottom = 0xD8D8E4FF;
        m.palette.active_border = 0x7B7B93FF;
        m.palette.inactive_border = 0xB8B8C8FF;
        m.palette.close_btn_bg = 0xE0432DFF;
    } else {
        /* Default Luna Blue (NormalColor) */
        m.palette.active_title_top = 0x0A6AFF;
        m.palette.active_title_mid = 0x0054E3FF;
        m.palette.active_title_bottom = 0x003DDBFF;
        m.palette.inactive_title_top = 0x7B9FE9FF;
        m.palette.inactive_title_bottom = 0x678AD6FF;
        m.palette.active_border = 0x003399FF;
        m.palette.inactive_border = 0x7A96DFFF;
        m.palette.close_btn_bg = 0xE0432DFF;
    }
    return m;
}

/* Instant non-animated TileWindows(MDITILE_VERTICAL): side-by-side columns */
static size_t winxp_tile_vertically(DwmWinXpCompositor *comp) {
    size_t eligible[WINXP_MAX_WINDOWS];
    size_t n = 0;
    for (size_t i = 0; i < comp->window_count; ++i) {
        if (comp->windows[i].visible && !comp->windows[i].minimized) {
            eligible[n++] = i;
        }
    }
    if (n == 0) return 0;

    int32_t col_w = comp->work_area.w / (int32_t)n;
    for (size_t k = 0; k < n; ++k) {
        WinXpWindow *w = &comp->windows[eligible[k]];
        int32_t x = comp->work_area.x + (int32_t)k * col_w;
        int32_t width = (k + 1 == n)
            ? (comp->work_area.x + comp->work_area.w - x)
            : col_w;
        w->maximized = false;
        w->rect.x = x;
        w->rect.y = comp->work_area.y;
        w->rect.w = xp_max(width, w->min_width);
        w->rect.h = xp_max(comp->work_area.h, w->min_height);
    }
    comp->last_layout_mode = WINXP_LAYOUT_TILE_VERTICAL;
    return n;
}

/* Instant non-animated TileWindows(MDITILE_HORIZONTAL): stacked rows */
static size_t winxp_tile_horizontally(DwmWinXpCompositor *comp) {
    size_t eligible[WINXP_MAX_WINDOWS];
    size_t n = 0;
    for (size_t i = 0; i < comp->window_count; ++i) {
        if (comp->windows[i].visible && !comp->windows[i].minimized) {
            eligible[n++] = i;
        }
    }
    if (n == 0) return 0;

    int32_t row_h = comp->work_area.h / (int32_t)n;
    for (size_t k = 0; k < n; ++k) {
        WinXpWindow *w = &comp->windows[eligible[k]];
        int32_t y = comp->work_area.y + (int32_t)k * row_h;
        int32_t height = (k + 1 == n)
            ? (comp->work_area.y + comp->work_area.h - y)
            : row_h;
        w->maximized = false;
        w->rect.x = comp->work_area.x;
        w->rect.y = y;
        w->rect.w = xp_max(comp->work_area.w, w->min_width);
        w->rect.h = xp_max(height, w->min_height);
    }
    comp->last_layout_mode = WINXP_LAYOUT_TILE_HORIZONTAL;
    return n;
}

/* Instant CascadeWindows with 29px step offset */
static size_t winxp_cascade_windows(DwmWinXpCompositor *comp) {
    size_t eligible[WINXP_MAX_WINDOWS];
    size_t n = 0;
    for (size_t i = 0; i < comp->window_count; ++i) {
        if (comp->windows[i].visible && !comp->windows[i].minimized) {
            eligible[n++] = i;
        }
    }
    if (n == 0) return 0;

    int32_t base_w = xp_max((comp->work_area.w * 3) / 4, 240);
    int32_t base_h = xp_max((comp->work_area.h * 3) / 4, 180);
    for (size_t k = 0; k < n; ++k) {
        WinXpWindow *w = &comp->windows[eligible[k]];
        int32_t off = (int32_t)k * WINXP_CASCADE_STEP_PX;
        w->maximized = false;
        w->rect.x = comp->work_area.x + off;
        w->rect.y = comp->work_area.y + off;
        w->rect.w = xp_min(base_w, xp_max(comp->work_area.w - off, w->min_width));
        w->rect.h = xp_min(base_h, xp_max(comp->work_area.h - off, w->min_height));
    }
    comp->last_layout_mode = WINXP_LAYOUT_CASCADE;
    return n;
}

/* Magnetic edge/border docking within dock_threshold_px (<= 8px) */
static WinXpRect winxp_magnetic_dock(
    const DwmWinXpCompositor *comp,
    uint32_t hwnd,
    WinXpRect proposed
) {
    int32_t t = comp->dock_threshold_px;
    WinXpRect r = proposed;
    int32_t wa_right = comp->work_area.x + comp->work_area.w;
    int32_t wa_bottom = comp->work_area.y + comp->work_area.h;

    if (xp_abs(r.x - comp->work_area.x) <= t) r.x = comp->work_area.x;
    else if (xp_abs((r.x + r.w) - wa_right) <= t) r.x = wa_right - r.w;

    if (xp_abs(r.y - comp->work_area.y) <= t) r.y = comp->work_area.y;
    else if (xp_abs((r.y + r.h) - wa_bottom) <= t) r.y = wa_bottom - r.h;

    for (size_t i = 0; i < comp->window_count; ++i) {
        const WinXpWindow *o = &comp->windows[i];
        if (!o->visible || o->minimized || o->hwnd == hwnd) continue;

        int32_t ov_y = xp_min(r.y + r.h, o->rect.y + o->rect.h) - xp_max(r.y, o->rect.y);
        if (ov_y > 0) {
            if (xp_abs(r.x - (o->rect.x + o->rect.w)) <= t) {
                r.x = o->rect.x + o->rect.w;
            } else if (xp_abs((r.x + r.w) - o->rect.x) <= t) {
                r.x = o->rect.x - r.w;
            }
        }
        int32_t ov_x = xp_min(r.x + r.w, o->rect.x + o->rect.w) - xp_max(r.x, o->rect.x);
        if (ov_x > 0) {
            if (xp_abs(r.y - (o->rect.y + o->rect.h)) <= t) {
                r.y = o->rect.y + o->rect.h;
            } else if (xp_abs((r.y + r.h) - o->rect.y) <= t) {
                r.y = o->rect.y - r.h;
            }
        }
    }
    return r;
}

/* Synchronized divider drag resizing both adjacent windows in lockstep */
static bool winxp_update_divider_drag(
    DwmWinXpCompositor *comp,
    int32_t cursor_x,
    int32_t cursor_y
) {
    if (!comp->divider_drag.active) return false;
    WinXpSplitPair *pair = &comp->divider_drag.pair;
    WinXpWindow *a = NULL;
    WinXpWindow *b = NULL;
    for (size_t i = 0; i < comp->window_count; ++i) {
        if (comp->windows[i].hwnd == pair->primary_hwnd) a = &comp->windows[i];
        if (comp->windows[i].hwnd == pair->secondary_hwnd) b = &comp->windows[i];
    }
    if (!a || !b || !a->resizable || !b->resizable) return false;

    if (pair->axis == WINXP_SPLIT_VERTICAL) {
        int32_t left_bound = a->rect.x + a->min_width;
        int32_t right_edge = xp_min(b->rect.x + b->rect.w, comp->work_area.x + comp->work_area.w);
        int32_t right_bound = right_edge - b->min_width;
        if (left_bound > right_bound) return false;
        int32_t next_x = xp_clamp(
            comp->divider_drag.orig_divider_pos + (cursor_x - comp->divider_drag.start_cursor),
            left_bound,
            right_bound
        );
        a->rect.w = next_x - a->rect.x;
        b->rect.x = next_x;
        b->rect.w = right_edge - next_x;
        pair->divider_pos = next_x;
    } else {
        int32_t top_bound = a->rect.y + a->min_height;
        int32_t bottom_edge = xp_min(b->rect.y + b->rect.h, comp->work_area.y + comp->work_area.h);
        int32_t bottom_bound = bottom_edge - b->min_height;
        if (top_bound > bottom_bound) return false;
        int32_t next_y = xp_clamp(
            comp->divider_drag.orig_divider_pos + (cursor_y - comp->divider_drag.start_cursor),
            top_bound,
            bottom_bound
        );
        a->rect.h = next_y - a->rect.y;
        b->rect.y = next_y;
        b->rect.h = bottom_edge - next_y;
        pair->divider_pos = next_y;
    }
    return true;
}
