/*
 * Structured C11 decomp reference for Windows 95 / Windows NT 4.0
 * user32.dll / win32k.sys classic window manager (4.00.950 / 4.00.1381).
 *
 * Models:
 *   - Classic 3D beveled frame geometry: 0px square corners, 4px beveled
 *     sizing borders (SM_CXSIZEFRAME / SM_CYSIZEFRAME), 18px solid caption bar
 *     (SM_CYCAPTION), 16x14 classic 3D caption buttons (SM_CXSIZE / SM_CYSIZE),
 *     solid #000080 active caption (COLOR_ACTIVECAPTION), solid #808080
 *     inactive caption (COLOR_INACTIVECAPTION), zero gradient, zero animations.
 *   - Classic MDI/Desktop arrangement routines: TileWindows (MDITILE_HORIZONTAL,
 *     MDITILE_VERTICAL) and CascadeWindows (classic stair-stepped overlap).
 *   - XOR wireframe drag outline (DrawDragRect / PatBlt PATINVERT 3px frame)
 *     for default non-full-window drag (SPI_GETDRAGFULLWINDOWS == FALSE).
 *   - Magnetic edge docking to workarea and sibling window borders (<= 8px).
 *   - Automatic adjacent-border split-screen detection (<= 8px tolerance) and
 *     synchronized divider drag resizing both paired windows proportionally in
 *     lockstep while enforcing min_width/min_height and workarea bounds.
 */

#ifndef DWM_WIN95_C_REF_H
#define DWM_WIN95_C_REF_H

#include <stdbool.h>
#include <stdint.h>

/* Authentic Windows 95 / NT 4.0 GetSystemMetrics constants (96 DPI). */
#define DWM_WIN95_CORNER_RADIUS_PX          0
#define DWM_WIN95_BORDER_WIDTH_PX           4   /* SM_CXSIZEFRAME / SM_CYSIZEFRAME */
#define DWM_WIN95_CAPTION_HEIGHT_PX         18  /* SM_CYCAPTION */
#define DWM_WIN95_CAPTION_BTN_WIDTH_PX      16  /* SM_CXSIZE */
#define DWM_WIN95_CAPTION_BTN_HEIGHT_PX     14  /* SM_CYSIZE */
#define DWM_WIN95_CAPTION_BTN_PAD_Y_PX      2
#define DWM_WIN95_CAPTION_BTN_CLOSE_GAP_PX  2   /* Gap between Max/Restore and Close */
#define DWM_WIN95_XOR_FRAME_THICKNESS_PX    3   /* DrawDragRect PatBlt border width */
#define DWM_WIN95_CASCADE_STEP_PX           22  /* SM_CYCAPTION + SM_CYSIZEFRAME */
#define DWM_WIN95_SPLIT_TOLERANCE_PX        8   /* Adjacent-border split detection */
#define DWM_WIN95_DOCK_TOLERANCE_PX         8   /* Magnetic edge docking tolerance */
#define DWM_WIN95_DIVIDER_HIT_HALF_PX       6
#define DWM_WIN95_DEFAULT_MIN_WIDTH_PX      112 /* SM_CXMINTRACK */
#define DWM_WIN95_DEFAULT_MIN_HEIGHT_PX     27  /* SM_CYMINTRACK */

/* Authentic Windows 95 / NT 4.0 classic system colors (0xAARRGGBB). */
#define DWM_WIN95_COLOR_ACTIVECAPTION       0xFF000080u /* Solid #000080 navy */
#define DWM_WIN95_COLOR_INACTIVECAPTION     0xFF808080u /* Solid #808080 gray */
#define DWM_WIN95_COLOR_CAPTIONTEXT         0xFFFFFFFFu /* #FFFFFF white */
#define DWM_WIN95_COLOR_INACTIVECAPTIONTEXT 0xFFC0C0C0u /* #C0C0C0 silver */
#define DWM_WIN95_COLOR_BTNFACE             0xFFC0C0C0u /* #C0C0C0 3D face */
#define DWM_WIN95_COLOR_3DLIGHT             0xFFDFDFDFu /* #DFDFDF outer highlight */
#define DWM_WIN95_COLOR_3DHILIGHT           0xFFFFFFFFu /* #FFFFFF inner highlight */
#define DWM_WIN95_COLOR_3DSHADOW            0xFF808080u /* #808080 inner shadow */
#define DWM_WIN95_COLOR_3DDKSHADOW          0xFF000000u /* #000000 outer shadow */
#define DWM_WIN95_COLOR_DESKTOP             0xFF008080u /* #008080 classic teal */

/* Win32 TileWindows / CascadeWindows flags. */
#define DWM_WIN95_MDITILE_VERTICAL          0x0000u
#define DWM_WIN95_MDITILE_HORIZONTAL        0x0001u
#define DWM_WIN95_MDITILE_SKIPDISABLED      0x0002u

typedef struct DwmWin95Rect {
    int32_t x;
    int32_t y;
    int32_t width;
    int32_t height;
} DwmWin95Rect;

typedef enum DwmWin95TileMode {
    DWM_WIN95_TILE_HORIZONTALLY = 0,
    DWM_WIN95_TILE_VERTICALLY = 1,
    DWM_WIN95_CASCADE = 2
} DwmWin95TileMode;

typedef enum DwmWin95SplitAxis {
    DWM_WIN95_SPLIT_VERTICAL = 0,   /* Left | Right shared vertical border */
    DWM_WIN95_SPLIT_HORIZONTAL = 1  /* Top / Bottom shared horizontal border */
} DwmWin95SplitAxis;

typedef struct DwmWin95FrameMetrics {
    int32_t corner_radius;
    int32_t border_width;
    int32_t caption_height;
    int32_t caption_btn_width;
    int32_t caption_btn_height;
    int32_t xor_frame_thickness;
    uint32_t active_caption_color;
    uint32_t inactive_caption_color;
    uint32_t active_caption_text_color;
    uint32_t inactive_caption_text_color;
    uint32_t btn_face_color;
    uint32_t bevel_outer_light;
    uint32_t bevel_inner_light;
    uint32_t bevel_inner_shadow;
    uint32_t bevel_outer_shadow;
    bool caption_gradient_enabled;
    bool animations_enabled;
} DwmWin95FrameMetrics;

typedef struct DwmWin95Window {
    uint32_t hwnd;
    DwmWin95Rect rect;
    DwmWin95Rect restore_rect;
    int32_t min_width;
    int32_t min_height;
    bool visible;
    bool minimized;
    bool maximized;
    bool active;
    int32_t z_order;
} DwmWin95Window;

typedef struct DwmWin95XorDragRect {
    bool active;
    uint32_t hwnd;
    DwmWin95Rect origin_rect;
    DwmWin95Rect current_rect;
    int32_t grab_offset_x;
    int32_t grab_offset_y;
    int32_t frame_thickness;
    bool drag_full_windows;
} DwmWin95XorDragRect;

typedef struct DwmWin95SplitPair {
    uint32_t primary_hwnd;   /* Left (vertical) or Top (horizontal) */
    uint32_t secondary_hwnd; /* Right (vertical) or Bottom (horizontal) */
    DwmWin95SplitAxis axis;
    int32_t divider_pos;     /* Shared X for vertical, Y for horizontal */
    int32_t gap_px;          /* Initial gap between borders (0..=8px) */
    int32_t span_start;      /* Perpendicular overlap start */
    int32_t span_end;        /* Perpendicular overlap end */
} DwmWin95SplitPair;

static inline int32_t dwm_win95_abs_i32(int32_t v) {
    return v < 0 ? -v : v;
}

static inline int32_t dwm_win95_min_i32(int32_t a, int32_t b) {
    return a < b ? a : b;
}

static inline int32_t dwm_win95_max_i32(int32_t a, int32_t b) {
    return a > b ? a : b;
}

static inline int32_t dwm_win95_clamp_i32(int32_t v, int32_t lo, int32_t hi) {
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

static inline DwmWin95FrameMetrics dwm_win95_default_frame_metrics(void) {
    DwmWin95FrameMetrics m;
    m.corner_radius = DWM_WIN95_CORNER_RADIUS_PX;
    m.border_width = DWM_WIN95_BORDER_WIDTH_PX;
    m.caption_height = DWM_WIN95_CAPTION_HEIGHT_PX;
    m.caption_btn_width = DWM_WIN95_CAPTION_BTN_WIDTH_PX;
    m.caption_btn_height = DWM_WIN95_CAPTION_BTN_HEIGHT_PX;
    m.xor_frame_thickness = DWM_WIN95_XOR_FRAME_THICKNESS_PX;
    m.active_caption_color = DWM_WIN95_COLOR_ACTIVECAPTION;
    m.inactive_caption_color = DWM_WIN95_COLOR_INACTIVECAPTION;
    m.active_caption_text_color = DWM_WIN95_COLOR_CAPTIONTEXT;
    m.inactive_caption_text_color = DWM_WIN95_COLOR_INACTIVECAPTIONTEXT;
    m.btn_face_color = DWM_WIN95_COLOR_BTNFACE;
    m.bevel_outer_light = DWM_WIN95_COLOR_3DLIGHT;
    m.bevel_inner_light = DWM_WIN95_COLOR_3DHILIGHT;
    m.bevel_inner_shadow = DWM_WIN95_COLOR_3DSHADOW;
    m.bevel_outer_shadow = DWM_WIN95_COLOR_3DDKSHADOW;
    m.caption_gradient_enabled = false;
    m.animations_enabled = false;
    return m;
}

/*
 * Computes the 4 XOR wireframe border rectangles drawn by user32!DrawDragRect
 * (top, bottom, left, right strips of thickness `frame_thickness`).
 */
static inline void dwm_win95_draw_drag_rect_edges(
    DwmWin95Rect bounds,
    int32_t thickness,
    DwmWin95Rect out_edges[4]
) {
    int32_t t = thickness > 0 ? thickness : DWM_WIN95_XOR_FRAME_THICKNESS_PX;
    int32_t inner_h = bounds.height - 2 * t;
    if (inner_h < 0) {
        inner_h = 0;
    }
    /* Top edge */
    out_edges[0].x = bounds.x;
    out_edges[0].y = bounds.y;
    out_edges[0].width = bounds.width;
    out_edges[0].height = dwm_win95_min_i32(t, bounds.height);
    /* Bottom edge */
    out_edges[1].x = bounds.x;
    out_edges[1].y = bounds.y + bounds.height - dwm_win95_min_i32(t, bounds.height);
    out_edges[1].width = bounds.width;
    out_edges[1].height = dwm_win95_min_i32(t, bounds.height);
    /* Left edge (between top and bottom strips to prevent XOR double-invert) */
    out_edges[2].x = bounds.x;
    out_edges[2].y = bounds.y + t;
    out_edges[2].width = dwm_win95_min_i32(t, bounds.width);
    out_edges[2].height = inner_h;
    /* Right edge (between top and bottom strips to prevent XOR double-invert) */
    out_edges[3].x = bounds.x + bounds.width - dwm_win95_min_i32(t, bounds.width);
    out_edges[3].y = bounds.y + t;
    out_edges[3].width = dwm_win95_min_i32(t, bounds.width);
    out_edges[3].height = inner_h;
}

/*
 * Classic Win95 / NT 4.0 TileWindows (MDITILE_HORIZONTAL / MDITILE_VERTICAL).
 * Tiles `count` eligible windows cleanly across `workarea` with zero animations.
 */
static inline int32_t dwm_win95_tile_windows(
    DwmWin95Window *windows,
    int32_t count,
    DwmWin95Rect workarea,
    uint32_t how
) {
    int32_t eligible = 0;
    for (int32_t i = 0; i < count; ++i) {
        if (windows[i].visible && !windows[i].minimized) {
            eligible++;
        }
    }
    if (eligible <= 0) {
        return 0;
    }

    bool horizontal = (how & DWM_WIN95_MDITILE_HORIZONTAL) != 0;
    int32_t idx = 0;
    for (int32_t i = 0; i < count; ++i) {
        if (!windows[i].visible || windows[i].minimized) {
            continue;
        }
        windows[i].maximized = false;
        if (horizontal) {
            /* Stacked top-to-bottom horizontal bands. */
            int32_t y0 = workarea.y + (workarea.height * idx) / eligible;
            int32_t y1 = workarea.y + (workarea.height * (idx + 1)) / eligible;
            windows[i].rect.x = workarea.x;
            windows[i].rect.y = y0;
            windows[i].rect.width = workarea.width;
            windows[i].rect.height = y1 - y0;
        } else {
            /* Side-by-side left-to-right vertical columns. */
            int32_t x0 = workarea.x + (workarea.width * idx) / eligible;
            int32_t x1 = workarea.x + (workarea.width * (idx + 1)) / eligible;
            windows[i].rect.x = x0;
            windows[i].rect.y = workarea.y;
            windows[i].rect.width = x1 - x0;
            windows[i].rect.height = workarea.height;
        }
        windows[i].restore_rect = windows[i].rect;
        idx++;
    }
    return eligible;
}

/*
 * Classic Win95 / NT 4.0 CascadeWindows.
 * Arranges eligible windows in a stair-step diagonal starting from workarea origin,
 * sizing each to 75% of the workarea (clamped to min_width/min_height).
 */
static inline int32_t dwm_win95_cascade_windows(
    DwmWin95Window *windows,
    int32_t count,
    DwmWin95Rect workarea
) {
    int32_t base_w = (workarea.width * 3) / 4;
    int32_t base_h = (workarea.height * 3) / 4;
    int32_t max_steps_x = (workarea.width - base_w) / DWM_WIN95_CASCADE_STEP_PX;
    int32_t max_steps_y = (workarea.height - base_h) / DWM_WIN95_CASCADE_STEP_PX;
    int32_t wrap_steps = dwm_win95_min_i32(max_steps_x, max_steps_y) + 1;
    if (wrap_steps < 1) {
        wrap_steps = 1;
    }

    int32_t idx = 0;
    for (int32_t i = 0; i < count; ++i) {
        if (!windows[i].visible || windows[i].minimized) {
            continue;
        }
        int32_t step = idx % wrap_steps;
        int32_t w = dwm_win95_max_i32(base_w, windows[i].min_width);
        int32_t h = dwm_win95_max_i32(base_h, windows[i].min_height);
        w = dwm_win95_min_i32(w, workarea.width);
        h = dwm_win95_min_i32(h, workarea.height);

        windows[i].maximized = false;
        windows[i].rect.x = workarea.x + step * DWM_WIN95_CASCADE_STEP_PX;
        windows[i].rect.y = workarea.y + step * DWM_WIN95_CASCADE_STEP_PX;
        windows[i].rect.width = w;
        windows[i].rect.height = h;
        windows[i].restore_rect = windows[i].rect;
        idx++;
    }
    return idx;
}

/*
 * Detects whether two visible, non-minimized, non-maximized windows share an
 * adjacent vertical or horizontal border within `tolerance_px` (default 8px).
 */
static inline bool dwm_win95_detect_adjacent_pair(
    const DwmWin95Window *a,
    const DwmWin95Window *b,
    int32_t tolerance_px,
    DwmWin95SplitPair *out_pair
) {
    if (!a->visible || a->minimized || a->maximized ||
        !b->visible || b->minimized || b->maximized ||
        a->hwnd == b->hwnd) {
        return false;
    }

    int32_t a_right = a->rect.x + a->rect.width;
    int32_t a_bottom = a->rect.y + a->rect.height;
    int32_t b_right = b->rect.x + b->rect.width;
    int32_t b_bottom = b->rect.y + b->rect.height;

    /* Vertical split: A left of B */
    int32_t v_gap_ab = b->rect.x - a_right;
    int32_t v_span_start = dwm_win95_max_i32(a->rect.y, b->rect.y);
    int32_t v_span_end = dwm_win95_min_i32(a_bottom, b_bottom);
    if (v_span_end > v_span_start && dwm_win95_abs_i32(v_gap_ab) <= tolerance_px) {
        out_pair->primary_hwnd = a->hwnd;
        out_pair->secondary_hwnd = b->hwnd;
        out_pair->axis = DWM_WIN95_SPLIT_VERTICAL;
        out_pair->divider_pos = (a_right + b->rect.x) / 2;
        out_pair->gap_px = v_gap_ab;
        out_pair->span_start = v_span_start;
        out_pair->span_end = v_span_end;
        return true;
    }

    /* Vertical split: B left of A */
    int32_t v_gap_ba = a->rect.x - b_right;
    if (v_span_end > v_span_start && dwm_win95_abs_i32(v_gap_ba) <= tolerance_px) {
        out_pair->primary_hwnd = b->hwnd;
        out_pair->secondary_hwnd = a->hwnd;
        out_pair->axis = DWM_WIN95_SPLIT_VERTICAL;
        out_pair->divider_pos = (b_right + a->rect.x) / 2;
        out_pair->gap_px = v_gap_ba;
        out_pair->span_start = v_span_start;
        out_pair->span_end = v_span_end;
        return true;
    }

    /* Horizontal split: A above B */
    int32_t h_gap_ab = b->rect.y - a_bottom;
    int32_t h_span_start = dwm_win95_max_i32(a->rect.x, b->rect.x);
    int32_t h_span_end = dwm_win95_min_i32(a_right, b_right);
    if (h_span_end > h_span_start && dwm_win95_abs_i32(h_gap_ab) <= tolerance_px) {
        out_pair->primary_hwnd = a->hwnd;
        out_pair->secondary_hwnd = b->hwnd;
        out_pair->axis = DWM_WIN95_SPLIT_HORIZONTAL;
        out_pair->divider_pos = (a_bottom + b->rect.y) / 2;
        out_pair->gap_px = h_gap_ab;
        out_pair->span_start = h_span_start;
        out_pair->span_end = h_span_end;
        return true;
    }

    /* Horizontal split: B above A */
    int32_t h_gap_ba = a->rect.y - b_bottom;
    if (h_span_end > h_span_start && dwm_win95_abs_i32(h_gap_ba) <= tolerance_px) {
        out_pair->primary_hwnd = b->hwnd;
        out_pair->secondary_hwnd = a->hwnd;
        out_pair->axis = DWM_WIN95_SPLIT_HORIZONTAL;
        out_pair->divider_pos = (b_bottom + a->rect.y) / 2;
        out_pair->gap_px = h_gap_ba;
        out_pair->span_start = h_span_start;
        out_pair->span_end = h_span_end;
        return true;
    }

    return false;
}

/*
 * Synchronized divider drag: moves the shared border between `primary` and
 * `secondary` to `target_pos` in lockstep, respecting workarea bounds and
 * both windows' min_width/min_height.
 */
static inline int32_t dwm_win95_resize_split_pair(
    DwmWin95Window *primary,
    DwmWin95Window *secondary,
    DwmWin95SplitAxis axis,
    int32_t target_pos,
    DwmWin95Rect workarea
) {
    if (axis == DWM_WIN95_SPLIT_VERTICAL) {
        int32_t left_bound = dwm_win95_max_i32(primary->rect.x, workarea.x);
        int32_t right_bound = dwm_win95_min_i32(
            secondary->rect.x + secondary->rect.width,
            workarea.x + workarea.width
        );
        int32_t min_div = left_bound + primary->min_width;
        int32_t max_div = right_bound - secondary->min_width;
        int32_t clamped = dwm_win95_clamp_i32(target_pos, min_div, max_div);

        primary->rect.x = left_bound;
        primary->rect.width = clamped - left_bound;
        secondary->rect.x = clamped;
        secondary->rect.width = right_bound - clamped;
        primary->restore_rect = primary->rect;
        secondary->restore_rect = secondary->rect;
        return clamped;
    } else {
        int32_t top_bound = dwm_win95_max_i32(primary->rect.y, workarea.y);
        int32_t bottom_bound = dwm_win95_min_i32(
            secondary->rect.y + secondary->rect.height,
            workarea.y + workarea.height
        );
        int32_t min_div = top_bound + primary->min_height;
        int32_t max_div = bottom_bound - secondary->min_height;
        int32_t clamped = dwm_win95_clamp_i32(target_pos, min_div, max_div);

        primary->rect.y = top_bound;
        primary->rect.height = clamped - top_bound;
        secondary->rect.y = clamped;
        secondary->rect.height = bottom_bound - clamped;
        primary->restore_rect = primary->rect;
        secondary->restore_rect = secondary->rect;
        return clamped;
    }
}

#endif /* DWM_WIN95_C_REF_H */
