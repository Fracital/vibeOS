/*
 * Structured C11 decomp reference for Windows 3.1 / 3.11 USER.EXE
 * (16-bit Windows 3.10 / 3.11 Desktop Window Manager).
 *
 * Models:
 *   - USER.EXE frame geometry: solid #000080 active titlebar with centered
 *     caption text, #FFFFFF inactive titlebar, 19px caption height, left [-]
 *     18x19 system menu box (no right-side close button), right 18x19 down-
 *     triangle minimize and up-triangle maximize/restore buttons, 3px resizable
 *     border frame with 1px black outer outline and #C0C0C0 border fill, 0px
 *     corner radius, zero shadows, zero glass blur, zero modern animations.
 *   - TileWindows (MDITILE_HORIZONTAL / MDITILE_VERTICAL) and CascadeWindows
 *     arranging visible non-minimized top-level windows across the desktop
 *     workarea (leaving space for parked iconic windows when present).
 *   - Minimized desktop icon parking (ArrangeIconicWindows): 32x32 icons in
 *     75x75 grid cells parked along the bottom edge of the desktop workarea
 *     (Windows 3.1 has no taskbar).
 *   - Wireframe drag outline (XOR 3px outline during move/resize, committing
 *     the final window rect on release without repainting client contents
 *     mid-drag).
 *   - Magnetic border docking (<= 8px snap to workarea edges and sibling
 *     window borders) and automatic adjacent-border split-screen detection
 *     (<= 8px) with synchronized divider drag resizing both paired windows in
 *     lockstep while enforcing min_width/min_height and workarea bounds.
 */

#ifndef DWM_WIN31_C_REF_H
#define DWM_WIN31_C_REF_H

#include <stdbool.h>
#include <stdint.h>

#define DWM_WIN31_CORNER_RADIUS_PX         0
#define DWM_WIN31_BORDER_WIDTH_PX          3
#define DWM_WIN31_OUTER_OUTLINE_PX         1
#define DWM_WIN31_TITLEBAR_HEIGHT_PX       19
#define DWM_WIN31_SYS_MENU_BTN_WIDTH_PX    18
#define DWM_WIN31_SYS_MENU_BTN_HEIGHT_PX   19
#define DWM_WIN31_CAPTION_BTN_WIDTH_PX     18
#define DWM_WIN31_CAPTION_BTN_HEIGHT_PX    19
#define DWM_WIN31_WIREFRAME_WIDTH_PX       3
#define DWM_WIN31_CASCADE_STEP_X_PX        22
#define DWM_WIN31_CASCADE_STEP_Y_PX        22
#define DWM_WIN31_ICON_SIZE_PX             32
#define DWM_WIN31_ICON_CELL_WIDTH_PX       75
#define DWM_WIN31_ICON_CELL_HEIGHT_PX      75
#define DWM_WIN31_SPLIT_TOLERANCE_PX       8
#define DWM_WIN31_MAGNETIC_DOCK_PX         8
#define DWM_WIN31_DIVIDER_HIT_HALF_PX      6
#define DWM_WIN31_DEFAULT_MIN_WIDTH_PX     112
#define DWM_WIN31_DEFAULT_MIN_HEIGHT_PX    48

/* Classic Windows 3.1 RGBA8 colors (0xRRGGBBAA) */
#define DWM_WIN31_ACTIVE_TITLE_RGBA        0x000080FFu /* Solid #000080 navy */
#define DWM_WIN31_ACTIVE_TEXT_RGBA         0xFFFFFFFFu /* #FFFFFF white */
#define DWM_WIN31_INACTIVE_TITLE_RGBA      0xFFFFFFFFu /* #FFFFFF white */
#define DWM_WIN31_INACTIVE_TEXT_RGBA       0x000000FFu /* #000000 black */
#define DWM_WIN31_OUTER_OUTLINE_RGBA       0x000000FFu /* #000000 black */
#define DWM_WIN31_BORDER_FILL_RGBA         0xC0C0C0FFu /* #C0C0C0 silver */
#define DWM_WIN31_BUTTON_FACE_RGBA         0xC0C0C0FFu /* #C0C0C0 silver */
#define DWM_WIN31_BUTTON_HIGHLIGHT_RGBA    0xFFFFFFFFu /* #FFFFFF white */
#define DWM_WIN31_BUTTON_SHADOW_RGBA       0x808080FFu /* #808080 dark gray */
#define DWM_WIN31_DESKTOP_BG_RGBA          0xC0C0C0FFu /* #C0C0C0 default */

typedef struct DwmWin31Rect {
    int32_t x;
    int32_t y;
    int32_t width;
    int32_t height;
} DwmWin31Rect;

typedef enum DwmWin31WindowState {
    DWM_WIN31_STATE_NORMAL = 0,
    DWM_WIN31_STATE_MINIMIZED = 1,
    DWM_WIN31_STATE_MAXIMIZED = 2
} DwmWin31WindowState;

typedef enum DwmWin31TileMode {
    DWM_WIN31_TILE_HORIZONTALLY = 0, /* MDITILE_HORIZONTAL: stacked rows */
    DWM_WIN31_TILE_VERTICALLY = 1,   /* MDITILE_VERTICAL: side-by-side columns */
    DWM_WIN31_CASCADE = 2            /* CascadeWindows staggered diagonal */
} DwmWin31TileMode;

typedef enum DwmWin31SplitAxis {
    DWM_WIN31_SPLIT_VERTICAL = 0,   /* Left | Right shared vertical border */
    DWM_WIN31_SPLIT_HORIZONTAL = 1  /* Top / Bottom shared horizontal border */
} DwmWin31SplitAxis;

typedef enum DwmWin31WireframeMode {
    DWM_WIN31_WIRE_MOVE = 0,
    DWM_WIN31_WIRE_RESIZE_LEFT = 1,
    DWM_WIN31_WIRE_RESIZE_RIGHT = 2,
    DWM_WIN31_WIRE_RESIZE_TOP = 3,
    DWM_WIN31_WIRE_RESIZE_BOTTOM = 4,
    DWM_WIN31_WIRE_RESIZE_TOP_LEFT = 5,
    DWM_WIN31_WIRE_RESIZE_TOP_RIGHT = 6,
    DWM_WIN31_WIRE_RESIZE_BOTTOM_LEFT = 7,
    DWM_WIN31_WIRE_RESIZE_BOTTOM_RIGHT = 8
} DwmWin31WireframeMode;

typedef enum DwmWin31ChromeHit {
    DWM_WIN31_HIT_NONE = 0,
    DWM_WIN31_HIT_CLIENT = 1,
    DWM_WIN31_HIT_CAPTION = 2,
    DWM_WIN31_HIT_SYS_MENU = 3,      /* Left [-] system menu box */
    DWM_WIN31_HIT_MIN_BUTTON = 4,    /* Right down-triangle minimize button */
    DWM_WIN31_HIT_MAX_BUTTON = 5,    /* Right up-triangle maximize/restore button */
    DWM_WIN31_HIT_BORDER_LEFT = 6,
    DWM_WIN31_HIT_BORDER_RIGHT = 7,
    DWM_WIN31_HIT_BORDER_TOP = 8,
    DWM_WIN31_HIT_BORDER_BOTTOM = 9,
    DWM_WIN31_HIT_CORNER_TL = 10,
    DWM_WIN31_HIT_CORNER_TR = 11,
    DWM_WIN31_HIT_CORNER_BL = 12,
    DWM_WIN31_HIT_CORNER_BR = 13,
    DWM_WIN31_HIT_SHARED_DIVIDER = 14
} DwmWin31ChromeHit;

typedef struct DwmWin31FrameMetrics {
    int32_t corner_radius;
    int32_t border_width;
    int32_t outer_outline_width;
    int32_t titlebar_height;
    int32_t sys_menu_btn_width;
    int32_t sys_menu_btn_height;
    int32_t caption_btn_width;
    int32_t caption_btn_height;
    int32_t wireframe_width;
    int32_t cascade_step_x;
    int32_t cascade_step_y;
    int32_t icon_size;
    int32_t icon_cell_width;
    int32_t icon_cell_height;
    int32_t split_tolerance;
    int32_t magnetic_dock_threshold;
    uint32_t active_title_rgba;
    uint32_t active_text_rgba;
    uint32_t inactive_title_rgba;
    uint32_t inactive_text_rgba;
    uint32_t outer_outline_rgba;
    uint32_t border_fill_rgba;
    bool caption_centered;
    bool has_right_close_button;
} DwmWin31FrameMetrics;

typedef struct DwmWin31Window {
    uint32_t hwnd;
    DwmWin31Rect rect;
    DwmWin31Rect restore_rect;
    int32_t min_width;
    int32_t min_height;
    DwmWin31WindowState state;
    bool visible;
    bool active;
    bool has_sys_menu;
    bool has_min_box;
    bool has_max_box;
    bool resizable;
    int32_t z_order;
    int32_t icon_slot; /* -1 when not minimized/parked */
    int32_t icon_x;
    int32_t icon_y;
} DwmWin31Window;

typedef struct DwmWin31SplitPair {
    uint32_t primary_hwnd;   /* Left (vertical) or Top (horizontal) */
    uint32_t secondary_hwnd; /* Right (vertical) or Bottom (horizontal) */
    DwmWin31SplitAxis axis;
    int32_t divider_pos;     /* X for vertical, Y for horizontal */
    int32_t span_start;      /* Shared perpendicular overlap start */
    int32_t span_end;        /* Shared perpendicular overlap end */
} DwmWin31SplitPair;

typedef struct DwmWin31WireframeDrag {
    bool active;
    uint32_t hwnd;
    DwmWin31WireframeMode mode;
    DwmWin31Rect origin_rect;
    DwmWin31Rect outline_rect;
    int32_t anchor_x;
    int32_t anchor_y;
    int32_t border_width;
} DwmWin31WireframeDrag;

typedef struct DwmWin31DividerDrag {
    bool active;
    DwmWin31SplitPair pair;
    DwmWin31Rect initial_primary;
    DwmWin31Rect initial_secondary;
    int32_t current_divider_pos;
} DwmWin31DividerDrag;

static inline int32_t dwm_win31_abs_i32(int32_t v) {
    return v < 0 ? -v : v;
}

static inline int32_t dwm_win31_min_i32(int32_t a, int32_t b) {
    return a < b ? a : b;
}

static inline int32_t dwm_win31_max_i32(int32_t a, int32_t b) {
    return a > b ? a : b;
}

static inline int32_t dwm_win31_clamp_i32(int32_t v, int32_t lo, int32_t hi) {
    if (lo > hi) {
        return lo;
    }
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}

static inline DwmWin31FrameMetrics dwm_win31_default_frame_metrics(void) {
    DwmWin31FrameMetrics m;
    m.corner_radius = DWM_WIN31_CORNER_RADIUS_PX;
    m.border_width = DWM_WIN31_BORDER_WIDTH_PX;
    m.outer_outline_width = DWM_WIN31_OUTER_OUTLINE_PX;
    m.titlebar_height = DWM_WIN31_TITLEBAR_HEIGHT_PX;
    m.sys_menu_btn_width = DWM_WIN31_SYS_MENU_BTN_WIDTH_PX;
    m.sys_menu_btn_height = DWM_WIN31_SYS_MENU_BTN_HEIGHT_PX;
    m.caption_btn_width = DWM_WIN31_CAPTION_BTN_WIDTH_PX;
    m.caption_btn_height = DWM_WIN31_CAPTION_BTN_HEIGHT_PX;
    m.wireframe_width = DWM_WIN31_WIREFRAME_WIDTH_PX;
    m.cascade_step_x = DWM_WIN31_CASCADE_STEP_X_PX;
    m.cascade_step_y = DWM_WIN31_CASCADE_STEP_Y_PX;
    m.icon_size = DWM_WIN31_ICON_SIZE_PX;
    m.icon_cell_width = DWM_WIN31_ICON_CELL_WIDTH_PX;
    m.icon_cell_height = DWM_WIN31_ICON_CELL_HEIGHT_PX;
    m.split_tolerance = DWM_WIN31_SPLIT_TOLERANCE_PX;
    m.magnetic_dock_threshold = DWM_WIN31_MAGNETIC_DOCK_PX;
    m.active_title_rgba = DWM_WIN31_ACTIVE_TITLE_RGBA;
    m.active_text_rgba = DWM_WIN31_ACTIVE_TEXT_RGBA;
    m.inactive_title_rgba = DWM_WIN31_INACTIVE_TITLE_RGBA;
    m.inactive_text_rgba = DWM_WIN31_INACTIVE_TEXT_RGBA;
    m.outer_outline_rgba = DWM_WIN31_OUTER_OUTLINE_RGBA;
    m.border_fill_rgba = DWM_WIN31_BORDER_FILL_RGBA;
    m.caption_centered = true;
    m.has_right_close_button = false;
    return m;
}

/*
 * USER.EXE ArrangeIconicWindows:
 * Parks minimized windows along the bottom edge of the desktop workarea,
 * left to right in 75x75 icon cells, wrapping upward when a row fills.
 */
static inline void dwm_win31_compute_icon_slot_pos(
    DwmWin31Rect workarea,
    int32_t slot_index,
    int32_t *out_x,
    int32_t *out_y
) {
    int32_t cols = workarea.width / DWM_WIN31_ICON_CELL_WIDTH_PX;
    if (cols < 1) {
        cols = 1;
    }
    int32_t col = slot_index % cols;
    int32_t row = slot_index / cols;
    int32_t cell_x = workarea.x + col * DWM_WIN31_ICON_CELL_WIDTH_PX;
    int32_t cell_y = (workarea.y + workarea.height) - (row + 1) * DWM_WIN31_ICON_CELL_HEIGHT_PX;
    if (cell_y < workarea.y) {
        cell_y = workarea.y;
    }
    *out_x = cell_x + (DWM_WIN31_ICON_CELL_WIDTH_PX - DWM_WIN31_ICON_SIZE_PX) / 2;
    *out_y = cell_y + 8;
}

/*
 * USER.EXE TileWindows (MDITILE_HORIZONTAL / MDITILE_VERTICAL):
 * Arranges count windows into horizontal stacked rows (MDITILE_HORIZONTAL)
 * or vertical side-by-side columns (MDITILE_VERTICAL) inside effective_area.
 */
static inline DwmWin31Rect dwm_win31_compute_tile_rect(
    DwmWin31Rect area,
    DwmWin31TileMode mode,
    int32_t index,
    int32_t count
) {
    DwmWin31Rect r = area;
    if (count <= 1) {
        return r;
    }
    if (mode == DWM_WIN31_TILE_HORIZONTALLY) {
        int32_t base_h = area.height / count;
        int32_t y0 = area.y + index * base_h;
        int32_t y1 = (index == count - 1) ? (area.y + area.height) : (y0 + base_h);
        r.x = area.x;
        r.y = y0;
        r.width = area.width;
        r.height = y1 - y0;
    } else {
        int32_t base_w = area.width / count;
        int32_t x0 = area.x + index * base_w;
        int32_t x1 = (index == count - 1) ? (area.x + area.width) : (x0 + base_w);
        r.x = x0;
        r.y = area.y;
        r.width = x1 - x0;
        r.height = area.height;
    }
    return r;
}

/*
 * USER.EXE CascadeWindows:
 * Staggers windows diagonally by (22px, 22px) with 75% workarea dimensions,
 * wrapping cleanly back to origin when the next step would overflow.
 */
static inline DwmWin31Rect dwm_win31_compute_cascade_rect(
    DwmWin31Rect area,
    int32_t index
) {
    int32_t win_w = (area.width * 3) / 4;
    int32_t win_h = (area.height * 3) / 4;
    if (win_w < DWM_WIN31_DEFAULT_MIN_WIDTH_PX) {
        win_w = dwm_win31_min_i32(area.width, DWM_WIN31_DEFAULT_MIN_WIDTH_PX);
    }
    if (win_h < DWM_WIN31_DEFAULT_MIN_HEIGHT_PX) {
        win_h = dwm_win31_min_i32(area.height, DWM_WIN31_DEFAULT_MIN_HEIGHT_PX);
    }
    int32_t max_steps_x = (area.width - win_w) / DWM_WIN31_CASCADE_STEP_X_PX;
    int32_t max_steps_y = (area.height - win_h) / DWM_WIN31_CASCADE_STEP_Y_PX;
    int32_t max_steps = dwm_win31_min_i32(max_steps_x, max_steps_y);
    int32_t cycle = (max_steps >= 1) ? (max_steps + 1) : 1;
    int32_t step = index % cycle;
    DwmWin31Rect r;
    r.x = area.x + step * DWM_WIN31_CASCADE_STEP_X_PX;
    r.y = area.y + step * DWM_WIN31_CASCADE_STEP_Y_PX;
    r.width = win_w;
    r.height = win_h;
    return r;
}

/*
 * Automatic adjacent-border split-screen detection (<= 8px tolerance).
 * Returns true if window `a` and window `b` share an adjacent vertical
 * (Left|Right) or horizontal (Top/Bottom) border with positive overlap.
 */
static inline bool dwm_win31_detect_shared_border(
    const DwmWin31Window *a,
    const DwmWin31Window *b,
    int32_t tolerance_px,
    DwmWin31SplitPair *out_pair
) {
    if (!a || !b || a->hwnd == b->hwnd) {
        return false;
    }
    if (!a->visible || !b->visible) {
        return false;
    }
    if (a->state != DWM_WIN31_STATE_NORMAL || b->state != DWM_WIN31_STATE_NORMAL) {
        return false;
    }

    int32_t a_right = a->rect.x + a->rect.width;
    int32_t a_bottom = a->rect.y + a->rect.height;
    int32_t b_right = b->rect.x + b->rect.width;
    int32_t b_bottom = b->rect.y + b->rect.height;

    /* Check vertical shared border: a on left, b on right */
    int32_t y_overlap_start = dwm_win31_max_i32(a->rect.y, b->rect.y);
    int32_t y_overlap_end = dwm_win31_min_i32(a_bottom, b_bottom);
    if (y_overlap_end > y_overlap_start) {
        if (dwm_win31_abs_i32(a_right - b->rect.x) <= tolerance_px) {
            out_pair->primary_hwnd = a->hwnd;
            out_pair->secondary_hwnd = b->hwnd;
            out_pair->axis = DWM_WIN31_SPLIT_VERTICAL;
            out_pair->divider_pos = (a_right + b->rect.x) / 2;
            out_pair->span_start = y_overlap_start;
            out_pair->span_end = y_overlap_end;
            return true;
        }
        if (dwm_win31_abs_i32(b_right - a->rect.x) <= tolerance_px) {
            out_pair->primary_hwnd = b->hwnd;
            out_pair->secondary_hwnd = a->hwnd;
            out_pair->axis = DWM_WIN31_SPLIT_VERTICAL;
            out_pair->divider_pos = (b_right + a->rect.x) / 2;
            out_pair->span_start = y_overlap_start;
            out_pair->span_end = y_overlap_end;
            return true;
        }
    }

    /* Check horizontal shared border: a on top, b on bottom */
    int32_t x_overlap_start = dwm_win31_max_i32(a->rect.x, b->rect.x);
    int32_t x_overlap_end = dwm_win31_min_i32(a_right, b_right);
    if (x_overlap_end > x_overlap_start) {
        if (dwm_win31_abs_i32(a_bottom - b->rect.y) <= tolerance_px) {
            out_pair->primary_hwnd = a->hwnd;
            out_pair->secondary_hwnd = b->hwnd;
            out_pair->axis = DWM_WIN31_SPLIT_HORIZONTAL;
            out_pair->divider_pos = (a_bottom + b->rect.y) / 2;
            out_pair->span_start = x_overlap_start;
            out_pair->span_end = x_overlap_end;
            return true;
        }
        if (dwm_win31_abs_i32(b_bottom - a->rect.y) <= tolerance_px) {
            out_pair->primary_hwnd = b->hwnd;
            out_pair->secondary_hwnd = a->hwnd;
            out_pair->axis = DWM_WIN31_SPLIT_HORIZONTAL;
            out_pair->divider_pos = (b_bottom + a->rect.y) / 2;
            out_pair->span_start = x_overlap_start;
            out_pair->span_end = x_overlap_end;
            return true;
        }
    }

    return false;
}

/*
 * Synchronized divider drag: resizes both paired windows in lockstep while
 * clamping divider_pos to each window's min_width/min_height and workarea.
 */
static inline void dwm_win31_apply_synchronized_divider(
    DwmWin31Window *primary,
    DwmWin31Window *secondary,
    DwmWin31SplitAxis axis,
    DwmWin31Rect workarea,
    int32_t desired_divider_pos,
    int32_t *out_clamped_pos
) {
    if (axis == DWM_WIN31_SPLIT_VERTICAL) {
        int32_t sec_right = secondary->rect.x + secondary->rect.width;
        int32_t min_div = dwm_win31_max_i32(workarea.x, primary->rect.x + primary->min_width);
        int32_t max_div = dwm_win31_min_i32(workarea.x + workarea.width, sec_right - secondary->min_width);
        int32_t div_x = dwm_win31_clamp_i32(desired_divider_pos, min_div, max_div);
        primary->rect.width = div_x - primary->rect.x;
        secondary->rect.x = div_x;
        secondary->rect.width = sec_right - div_x;
        if (out_clamped_pos) {
            *out_clamped_pos = div_x;
        }
    } else {
        int32_t sec_bottom = secondary->rect.y + secondary->rect.height;
        int32_t min_div = dwm_win31_max_i32(workarea.y, primary->rect.y + primary->min_height);
        int32_t max_div = dwm_win31_min_i32(workarea.y + workarea.height, sec_bottom - secondary->min_height);
        int32_t div_y = dwm_win31_clamp_i32(desired_divider_pos, min_div, max_div);
        primary->rect.height = div_y - primary->rect.y;
        secondary->rect.y = div_y;
        secondary->rect.height = sec_bottom - div_y;
        if (out_clamped_pos) {
            *out_clamped_pos = div_y;
        }
    }
}

#endif /* DWM_WIN31_C_REF_H */
