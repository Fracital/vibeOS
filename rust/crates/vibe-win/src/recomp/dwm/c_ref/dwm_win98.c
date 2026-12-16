/*
 * Structured C11 decomp reference for Windows 98 / 98 SE / Windows ME
 * user32 / user.exe desktop window manager (4.10.1998, 4.10.2222A, 4.90.3000).
 *
 * Models:
 *   - Classic Win98 / ME non-client frame geometry: 4px 3D beveled sizing
 *     borders, 18px caption bar, 16x14 classic 3D caption buttons (Close,
 *     Maximize/Restore, Minimize), and horizontal gradient caption bar
 *     (#000080 -> #1084D0 active, #808080 -> #B5B5B5 inactive).
 *   - user32 TileWindows (MDITILE_HORIZONTAL, MDITILE_VERTICAL) and
 *     CascadeWindows layout routines with zero modern Aero/Mica animations.
 *   - Full-window drag (SPI_GETDRAGFULLWINDOWS) versus classic XOR wireframe
 *     drag (DrawDragRect / PatBlt DSTINVERT).
 *   - Magnetic edge docking to workarea and neighbor borders (<= 8px),
 *     automatic adjacent-border split-screen detection (<= 8px), and
 *     synchronized divider drag resizing both paired windows within
 *     workarea and min_width/min_height bounds.
 */

#ifndef DWM_WIN98_C_REF_H
#define DWM_WIN98_C_REF_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Classic Windows 98 / 98 SE / ME frame metrics */
#define DWM_WIN98_BORDER_WIDTH_PX          4
#define DWM_WIN98_CAPTION_HEIGHT_PX        18
#define DWM_WIN98_CAPTION_BTN_WIDTH_PX     16
#define DWM_WIN98_CAPTION_BTN_HEIGHT_PX    14
#define DWM_WIN98_CASCADE_STEP_PX          22  /* caption 18 + border 4 */
#define DWM_WIN98_DEFAULT_MIN_WIDTH_PX     112
#define DWM_WIN98_DEFAULT_MIN_HEIGHT_PX    27
#define DWM_WIN98_MAGNETIC_TOLERANCE_PX    8
#define DWM_WIN98_SPLIT_TOLERANCE_PX       8
#define DWM_WIN98_SPLIT_MIN_SPAN_PX        32
#define DWM_WIN98_DIVIDER_HIT_HALF_PX      6

/* Win98 / 98 SE classic palette in 0xAABBGGRR format */
#define DWM_WIN98_ACTIVE_LEFT_BGRA         0xFF800000u /* #000080 */
#define DWM_WIN98_ACTIVE_RIGHT_BGRA        0xFFD08410u /* #1084D0 */
#define DWM_WIN98_INACTIVE_LEFT_BGRA       0xFF808080u /* #808080 */
#define DWM_WIN98_INACTIVE_RIGHT_BGRA      0xFFB5B5B5u /* #B5B5B5 */
#define DWM_WIN98_FACE_3D_BGRA             0xFFC0C0C0u /* #C0C0C0 */
#define DWM_WIN98_HIGHLIGHT_3D_BGRA        0xFFFFFFFFu /* #FFFFFF */
#define DWM_WIN98_SHADOW_3D_BGRA           0xFF808080u /* #808080 */
#define DWM_WIN98_DARK_SHADOW_3D_BGRA      0xFF000000u /* #000000 */

/* Windows ME updated Standard scheme palette in 0xAABBGGRR format */
#define DWM_WINME_ACTIVE_LEFT_BGRA         0xFF6A240Au /* #0A246A */
#define DWM_WINME_ACTIVE_RIGHT_BGRA        0xFFF0CAA6u /* #A6CAF0 */
#define DWM_WINME_FACE_3D_BGRA             0xFFC8D0D4u /* #D4D0C8 */

/* TileWindows / CascadeWindows flags */
#define DWM_WIN98_MDITILE_VERTICAL         0x0000u
#define DWM_WIN98_MDITILE_HORIZONTAL       0x0001u

typedef enum DwmWin98Variant {
    DWM_WIN98_VARIANT_98 = 0,
    DWM_WIN98_VARIANT_98SE = 1,
    DWM_WIN98_VARIANT_ME = 2
} DwmWin98Variant;

typedef enum DwmWin98DragMode {
    DWM_WIN98_DRAG_FULL_WINDOW = 0,
    DWM_WIN98_DRAG_WIREFRAME = 1
} DwmWin98DragMode;

typedef enum DwmWin98LayoutAction {
    DWM_WIN98_LAYOUT_TILE_HORIZONTAL = 0,
    DWM_WIN98_LAYOUT_TILE_VERTICAL = 1,
    DWM_WIN98_LAYOUT_CASCADE = 2
} DwmWin98LayoutAction;

typedef enum DwmWin98SplitAxis {
    DWM_WIN98_SPLIT_VERTICAL = 0,   /* Left | Right shared vertical border */
    DWM_WIN98_SPLIT_HORIZONTAL = 1  /* Top / Bottom shared horizontal border */
} DwmWin98SplitAxis;

typedef struct DwmWin98Rect {
    int32_t x;
    int32_t y;
    int32_t width;
    int32_t height;
} DwmWin98Rect;

typedef struct DwmWin98FrameMetrics {
    int32_t border_width;
    int32_t caption_height;
    int32_t caption_btn_width;
    int32_t caption_btn_height;
    uint32_t active_caption_left;
    uint32_t active_caption_right;
    uint32_t inactive_caption_left;
    uint32_t inactive_caption_right;
    uint32_t face_3d;
    uint32_t highlight_3d;
    uint32_t shadow_3d;
    uint32_t dark_shadow_3d;
    bool gradient_captions;
    bool drag_full_windows;
    bool animations_enabled;
} DwmWin98FrameMetrics;

typedef struct DwmWin98Window {
    uint32_t hwnd;
    DwmWin98Rect rect;
    DwmWin98Rect restore_rect;
    int32_t min_width;
    int32_t min_height;
    bool visible;
    bool minimized;
    bool maximized;
    bool active;
    int32_t z_order;
} DwmWin98Window;

typedef struct DwmWin98SplitPair {
    uint32_t primary_hwnd;   /* Left (vertical) or Top (horizontal) */
    uint32_t secondary_hwnd; /* Right (vertical) or Bottom (horizontal) */
    DwmWin98SplitAxis axis;
    int32_t divider_pos;     /* X for vertical, Y for horizontal */
    int32_t span_start;      /* Shared overlap start */
    int32_t span_end;        /* Shared overlap end */
} DwmWin98SplitPair;

typedef struct DwmWin98DockResult {
    DwmWin98Rect rect;
    bool snapped_left;
    bool snapped_right;
    bool snapped_top;
    bool snapped_bottom;
    bool docked_to_window;
    uint32_t docked_hwnd;
} DwmWin98DockResult;

static inline int32_t dwm_win98_abs_i32(int32_t v) {
    return v < 0 ? -v : v;
}

static inline int32_t dwm_win98_isqrt(int32_t n) {
    if (n <= 0) return 0;
    int32_t r = 1;
    while ((r + 1) * (r + 1) <= n) {
        r++;
    }
    return r;
}

static inline DwmWin98FrameMetrics dwm_win98_default_frame_metrics(DwmWin98Variant variant) {
    DwmWin98FrameMetrics m;
    m.border_width = DWM_WIN98_BORDER_WIDTH_PX;
    m.caption_height = DWM_WIN98_CAPTION_HEIGHT_PX;
    m.caption_btn_width = DWM_WIN98_CAPTION_BTN_WIDTH_PX;
    m.caption_btn_height = DWM_WIN98_CAPTION_BTN_HEIGHT_PX;
    if (variant == DWM_WIN98_VARIANT_ME) {
        m.active_caption_left = DWM_WINME_ACTIVE_LEFT_BGRA;
        m.active_caption_right = DWM_WINME_ACTIVE_RIGHT_BGRA;
        m.face_3d = DWM_WINME_FACE_3D_BGRA;
    } else {
        m.active_caption_left = DWM_WIN98_ACTIVE_LEFT_BGRA;
        m.active_caption_right = DWM_WIN98_ACTIVE_RIGHT_BGRA;
        m.face_3d = DWM_WIN98_FACE_3D_BGRA;
    }
    m.inactive_caption_left = DWM_WIN98_INACTIVE_LEFT_BGRA;
    m.inactive_caption_right = DWM_WIN98_INACTIVE_RIGHT_BGRA;
    m.highlight_3d = DWM_WIN98_HIGHLIGHT_3D_BGRA;
    m.shadow_3d = DWM_WIN98_SHADOW_3D_BGRA;
    m.dark_shadow_3d = DWM_WIN98_DARK_SHADOW_3D_BGRA;
    m.gradient_captions = true;
    m.drag_full_windows = true;
    m.animations_enabled = false;
    return m;
}

/*
 * Computes the horizontal linear RGB gradient color for a Windows 98 / ME
 * titlebar column at x in [0, width).
 */
static inline uint32_t dwm_win98_titlebar_gradient_color(
    uint32_t left_bgra,
    uint32_t right_bgra,
    int32_t x,
    int32_t width,
    bool gradient_enabled
) {
    if (!gradient_enabled || width <= 1) {
        return left_bgra;
    }
    int32_t clamped_x = x;
    if (clamped_x < 0) clamped_x = 0;
    if (clamped_x >= width) clamped_x = width - 1;
    int32_t denom = width - 1;

    int32_t r0 = (int32_t)(left_bgra & 0xFFu);
    int32_t g0 = (int32_t)((left_bgra >> 8) & 0xFFu);
    int32_t b0 = (int32_t)((left_bgra >> 16) & 0xFFu);

    int32_t r1 = (int32_t)(right_bgra & 0xFFu);
    int32_t g1 = (int32_t)((right_bgra >> 8) & 0xFFu);
    int32_t b1 = (int32_t)((right_bgra >> 16) & 0xFFu);

    uint32_t r = (uint32_t)(r0 + ((r1 - r0) * clamped_x) / denom);
    uint32_t g = (uint32_t)(g0 + ((g1 - g0) * clamped_x) / denom);
    uint32_t b = (uint32_t)(b0 + ((b1 - b0) * clamped_x) / denom);
    return 0xFF000000u | (b << 16) | (g << 8) | r;
}

/*
 * Windows 98 user32!TileWindows implementation.
 * Arranges eligible (visible, non-minimized) windows in a grid inside workarea:
 *   - MDITILE_VERTICAL: side-by-side columns (rows = floor(sqrt(n)))
 *   - MDITILE_HORIZONTAL: stacked rows (cols = floor(sqrt(n)))
 * Remainder pixels go to the final row/column so adjacent borders touch with 0px gap.
 */
static inline size_t dwm_win98_tile_windows(
    DwmWin98Window *windows,
    size_t count,
    DwmWin98Rect workarea,
    uint16_t flags
) {
    size_t eligible = 0;
    for (size_t i = 0; i < count; i++) {
        if (windows[i].visible && !windows[i].minimized) {
            eligible++;
        }
    }
    if (eligible == 0) {
        return 0;
    }

    int32_t n = (int32_t)eligible;
    int32_t primary_bands = dwm_win98_isqrt(n);
    if (primary_bands < 1) primary_bands = 1;

    int32_t base_per_band = n / primary_bands;
    int32_t extra_bands = n % primary_bands;

    size_t placed = 0;
    size_t idx = 0;

    if (flags == DWM_WIN98_MDITILE_HORIZONTAL) {
        /* primary_bands = columns; each column stacks rows vertically */
        int32_t cols = primary_bands;
        int32_t cur_x = workarea.x;
        for (int32_t c = 0; c < cols; c++) {
            int32_t col_w = (c == cols - 1)
                ? (workarea.x + workarea.width - cur_x)
                : (workarea.width / cols);
            int32_t rows_in_col = base_per_band + (c >= cols - extra_bands ? 1 : 0);
            int32_t cur_y = workarea.y;
            for (int32_t r = 0; r < rows_in_col; r++) {
                while (idx < count && (!windows[idx].visible || windows[idx].minimized)) {
                    idx++;
                }
                if (idx >= count) break;
                int32_t row_h = (r == rows_in_col - 1)
                    ? (workarea.y + workarea.height - cur_y)
                    : (workarea.height / rows_in_col);
                windows[idx].maximized = false;
                windows[idx].rect.x = cur_x;
                windows[idx].rect.y = cur_y;
                windows[idx].rect.width = col_w;
                windows[idx].rect.height = row_h;
                cur_y += row_h;
                idx++;
                placed++;
            }
            cur_x += col_w;
        }
    } else {
        /* MDITILE_VERTICAL: primary_bands = rows; each row places columns side-by-side */
        int32_t rows = primary_bands;
        int32_t cur_y = workarea.y;
        for (int32_t r = 0; r < rows; r++) {
            int32_t row_h = (r == rows - 1)
                ? (workarea.y + workarea.height - cur_y)
                : (workarea.height / rows);
            int32_t cols_in_row = base_per_band + (r >= rows - extra_bands ? 1 : 0);
            int32_t cur_x = workarea.x;
            for (int32_t c = 0; c < cols_in_row; c++) {
                while (idx < count && (!windows[idx].visible || windows[idx].minimized)) {
                    idx++;
                }
                if (idx >= count) break;
                int32_t col_w = (c == cols_in_row - 1)
                    ? (workarea.x + workarea.width - cur_x)
                    : (workarea.width / cols_in_row);
                windows[idx].maximized = false;
                windows[idx].rect.x = cur_x;
                windows[idx].rect.y = cur_y;
                windows[idx].rect.width = col_w;
                windows[idx].rect.height = row_h;
                cur_x += col_w;
                idx++;
                placed++;
            }
            cur_y += row_h;
        }
    }
    return placed;
}

/*
 * Windows 98 user32!CascadeWindows implementation.
 * Steps each window by DWM_WIN98_CASCADE_STEP_PX (22px) diagonally, sizing
 * each window to 75% of the workarea (clamped to min_width/min_height).
 */
static inline size_t dwm_win98_cascade_windows(
    DwmWin98Window *windows,
    size_t count,
    DwmWin98Rect workarea
) {
    int32_t step = DWM_WIN98_CASCADE_STEP_PX;
    int32_t base_w = (workarea.width * 3) / 4;
    int32_t base_h = (workarea.height * 3) / 4;
    int32_t max_steps_x = (workarea.width - base_w) / step;
    int32_t max_steps_y = (workarea.height - base_h) / step;
    int32_t max_steps = max_steps_x < max_steps_y ? max_steps_x : max_steps_y;
    if (max_steps < 1) max_steps = 1;

    size_t placed = 0;
    int32_t slot = 0;
    for (size_t i = 0; i < count; i++) {
        if (!windows[i].visible || windows[i].minimized) {
            continue;
        }
        int32_t w = base_w < windows[i].min_width ? windows[i].min_width : base_w;
        int32_t h = base_h < windows[i].min_height ? windows[i].min_height : base_h;
        if (w > workarea.width) w = workarea.width;
        if (h > workarea.height) h = workarea.height;

        int32_t offset = (slot % (max_steps + 1)) * step;
        windows[i].maximized = false;
        windows[i].rect.x = workarea.x + offset;
        windows[i].rect.y = workarea.y + offset;
        windows[i].rect.width = w;
        windows[i].rect.height = h;
        windows[i].z_order = (int32_t)placed + 1;
        slot++;
        placed++;
    }
    return placed;
}

/*
 * Magnetic edge docking for a dragged window: snaps its edges to workarea
 * boundaries and to adjacent visible window borders within tolerance_px (<= 8px).
 */
static inline DwmWin98DockResult dwm_win98_magnetic_dock(
    uint32_t moving_hwnd,
    DwmWin98Rect proposed,
    const DwmWin98Window *windows,
    size_t count,
    DwmWin98Rect workarea,
    int32_t tolerance_px
) {
    DwmWin98DockResult res;
    res.rect = proposed;
    res.snapped_left = false;
    res.snapped_right = false;
    res.snapped_top = false;
    res.snapped_bottom = false;
    res.docked_to_window = false;
    res.docked_hwnd = 0;

    int32_t best_dx = tolerance_px + 1;
    int32_t snap_x = proposed.x;
    int32_t best_dy = tolerance_px + 1;
    int32_t snap_y = proposed.y;

    /* Workarea edge snapping */
    int32_t d_wa_left = dwm_win98_abs_i32(proposed.x - workarea.x);
    if (d_wa_left <= tolerance_px && d_wa_left < best_dx) {
        best_dx = d_wa_left;
        snap_x = workarea.x;
        res.snapped_left = true;
        res.snapped_right = false;
    }
    int32_t wa_right = workarea.x + workarea.width;
    int32_t d_wa_right = dwm_win98_abs_i32((proposed.x + proposed.width) - wa_right);
    if (d_wa_right <= tolerance_px && d_wa_right < best_dx) {
        best_dx = d_wa_right;
        snap_x = wa_right - proposed.width;
        res.snapped_left = false;
        res.snapped_right = true;
    }

    int32_t d_wa_top = dwm_win98_abs_i32(proposed.y - workarea.y);
    if (d_wa_top <= tolerance_px && d_wa_top < best_dy) {
        best_dy = d_wa_top;
        snap_y = workarea.y;
        res.snapped_top = true;
        res.snapped_bottom = false;
    }
    int32_t wa_bottom = workarea.y + workarea.height;
    int32_t d_wa_bottom = dwm_win98_abs_i32((proposed.y + proposed.height) - wa_bottom);
    if (d_wa_bottom <= tolerance_px && d_wa_bottom < best_dy) {
        best_dy = d_wa_bottom;
        snap_y = wa_bottom - proposed.height;
        res.snapped_top = false;
        res.snapped_bottom = true;
    }

    /* Neighbor window border docking */
    for (size_t i = 0; i < count; i++) {
        const DwmWin98Window *other = &windows[i];
        if (other->hwnd == moving_hwnd || !other->visible || other->minimized) {
            continue;
        }
        int32_t o_right = other->rect.x + other->rect.width;
        int32_t o_bottom = other->rect.y + other->rect.height;

        /* Check vertical overlap for left/right docking */
        int32_t y_overlap_start = proposed.y > other->rect.y ? proposed.y : other->rect.y;
        int32_t y_overlap_end = (proposed.y + proposed.height) < o_bottom
            ? (proposed.y + proposed.height)
            : o_bottom;
        if (y_overlap_end - y_overlap_start >= DWM_WIN98_SPLIT_MIN_SPAN_PX) {
            int32_t d_left_to_right = dwm_win98_abs_i32(proposed.x - o_right);
            if (d_left_to_right <= tolerance_px && d_left_to_right < best_dx) {
                best_dx = d_left_to_right;
                snap_x = o_right;
                res.snapped_left = true;
                res.snapped_right = false;
                res.docked_to_window = true;
                res.docked_hwnd = other->hwnd;
            }
            int32_t d_right_to_left = dwm_win98_abs_i32((proposed.x + proposed.width) - other->rect.x);
            if (d_right_to_left <= tolerance_px && d_right_to_left < best_dx) {
                best_dx = d_right_to_left;
                snap_x = other->rect.x - proposed.width;
                res.snapped_left = false;
                res.snapped_right = true;
                res.docked_to_window = true;
                res.docked_hwnd = other->hwnd;
            }
        }

        /* Check horizontal overlap for top/bottom docking */
        int32_t x_overlap_start = proposed.x > other->rect.x ? proposed.x : other->rect.x;
        int32_t x_overlap_end = (proposed.x + proposed.width) < o_right
            ? (proposed.x + proposed.width)
            : o_right;
        if (x_overlap_end - x_overlap_start >= DWM_WIN98_SPLIT_MIN_SPAN_PX) {
            int32_t d_top_to_bottom = dwm_win98_abs_i32(proposed.y - o_bottom);
            if (d_top_to_bottom <= tolerance_px && d_top_to_bottom < best_dy) {
                best_dy = d_top_to_bottom;
                snap_y = o_bottom;
                res.snapped_top = true;
                res.snapped_bottom = false;
                res.docked_to_window = true;
                res.docked_hwnd = other->hwnd;
            }
            int32_t d_bottom_to_top = dwm_win98_abs_i32((proposed.y + proposed.height) - other->rect.y);
            if (d_bottom_to_top <= tolerance_px && d_bottom_to_top < best_dy) {
                best_dy = d_bottom_to_top;
                snap_y = other->rect.y - proposed.height;
                res.snapped_top = false;
                res.snapped_bottom = true;
                res.docked_to_window = true;
                res.docked_hwnd = other->hwnd;
            }
        }
    }

    res.rect.x = snap_x;
    res.rect.y = snap_y;
    return res;
}

/*
 * Detects whether two visible non-minimized non-maximized windows touch along
 * an adjacent vertical or horizontal border within DWM_WIN98_SPLIT_TOLERANCE_PX (8px).
 */
static inline bool dwm_win98_detect_shared_border(
    const DwmWin98Window *a,
    const DwmWin98Window *b,
    int32_t tolerance_px,
    DwmWin98SplitPair *out_pair
) {
    if (!a || !b || a->hwnd == b->hwnd) return false;
    if (!a->visible || !b->visible || a->minimized || b->minimized) return false;
    if (a->maximized || b->maximized) return false;

    int32_t a_right = a->rect.x + a->rect.width;
    int32_t b_right = b->rect.x + b->rect.width;
    int32_t a_bottom = a->rect.y + a->rect.height;
    int32_t b_bottom = b->rect.y + b->rect.height;

    /* Vertical shared border: a on left, b on right */
    int32_t v_gap = dwm_win98_abs_i32(b->rect.x - a_right);
    int32_t y_start = a->rect.y > b->rect.y ? a->rect.y : b->rect.y;
    int32_t y_end = a_bottom < b_bottom ? a_bottom : b_bottom;
    if (v_gap <= tolerance_px && (y_end - y_start) >= DWM_WIN98_SPLIT_MIN_SPAN_PX) {
        if (out_pair) {
            out_pair->primary_hwnd = a->hwnd;
            out_pair->secondary_hwnd = b->hwnd;
            out_pair->axis = DWM_WIN98_SPLIT_VERTICAL;
            out_pair->divider_pos = (a_right + b->rect.x) / 2;
            out_pair->span_start = y_start;
            out_pair->span_end = y_end;
        }
        return true;
    }

    /* Horizontal shared border: a on top, b on bottom */
    int32_t h_gap = dwm_win98_abs_i32(b->rect.y - a_bottom);
    int32_t x_start = a->rect.x > b->rect.x ? a->rect.x : b->rect.x;
    int32_t x_end = a_right < b_right ? a_right : b_right;
    if (h_gap <= tolerance_px && (x_end - x_start) >= DWM_WIN98_SPLIT_MIN_SPAN_PX) {
        if (out_pair) {
            out_pair->primary_hwnd = a->hwnd;
            out_pair->secondary_hwnd = b->hwnd;
            out_pair->axis = DWM_WIN98_SPLIT_HORIZONTAL;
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
static inline int32_t dwm_win98_apply_split_divider_drag(
    DwmWin98Window *primary,
    DwmWin98Window *secondary,
    DwmWin98SplitAxis axis,
    int32_t requested_pos,
    DwmWin98Rect workarea
) {
    if (axis == DWM_WIN98_SPLIT_VERTICAL) {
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

        primary->rect.x = left_edge;
        primary->rect.width = clamped - left_edge;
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

        primary->rect.y = top_edge;
        primary->rect.height = clamped - top_edge;
        secondary->rect.y = clamped;
        secondary->rect.height = bottom_edge - clamped;
        return clamped;
    }
}

#endif /* DWM_WIN98_C_REF_H */
