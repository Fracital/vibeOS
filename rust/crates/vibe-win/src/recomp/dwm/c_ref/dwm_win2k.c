/*
 * dwm_win2k.c - Structured C11 decomp reference for Windows 2000 and Classic
 * (Win95 / Win98 / NT 4.0) win32k.sys window manager and classic compositor.
 *
 * Authentic era fidelity:
 *   - 4px 3D sunken/raised sizing frame (SM_CXSIZEFRAME = 4, SM_CYSIZEFRAME = 4)
 *   - 18px caption bar (SM_CYCAPTION = 18)
 *   - 16x14 classic caption buttons (SM_CXSIZE = 16, SM_CYSIZE = 14)
 *   - Win95 / NT4 solid #000080 active titlebar vs Win98 / Win2K horizontal gradient
 *   - TileWindows (MDITILE_VERTICAL / MDITILE_HORIZONTAL), CascadeWindows
 *   - DrawDragRect classic XOR wireframe drag when SPI_GETDRAGFULLWINDOWS == FALSE
 *   - Magnetic border docking and automatic adjacent-border split-screen detection
 *     with synchronized divider drag (zero modern Aero/Mica animations)
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define WIN2K_MAX_WINDOWS        64
#define WIN2K_SNAP_TOLERANCE_PX  8
#define WIN2K_MIN_OVERLAP_PX     24
#define WIN2K_CASCADE_STEP_PX    24
#define WIN2K_WIREFRAME_BORDER   4

#define MDITILE_VERTICAL         0x0000u
#define MDITILE_HORIZONTAL       0x0001u

typedef enum Win2kClassicEra {
    WIN2K_ERA_WIN95   = 0,
    WIN2K_ERA_WIN98   = 1,
    WIN2K_ERA_WINNT4  = 2,
    WIN2K_ERA_WIN2000 = 3
} Win2kClassicEra;

typedef struct Win2kFrameMetrics {
    int32_t  caption_height;       /* SM_CYCAPTION = 18 */
    int32_t  border_width;         /* SM_CXSIZEFRAME = 4 */
    int32_t  button_width;         /* SM_CXSIZE = 16 */
    int32_t  button_height;        /* SM_CYSIZE = 14 */
    int32_t  corner_radius;        /* 0px square classic corners */
    uint32_t active_caption_start; /* 0xRRGGBB */
    uint32_t active_caption_end;   /* 0xRRGGBB */
    uint32_t inactive_caption_start;
    uint32_t inactive_caption_end;
    bool     gradient_caption;     /* false on Win95/NT4, true on Win98/Win2K */
    uint32_t face_color;           /* COLOR_3DFACE */
    uint32_t highlight_color;      /* COLOR_3DHILIGHT */
    uint32_t shadow_color;         /* COLOR_3DSHADOW */
    uint32_t dark_shadow_color;    /* COLOR_3DDKSHADOW */
    bool     animations_enabled;   /* always false (instant classic layout) */
} Win2kFrameMetrics;

typedef struct Win2kRect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} Win2kRect;

typedef enum Win2kResizeEdge {
    WIN2K_EDGE_LEFT        = 0,
    WIN2K_EDGE_RIGHT       = 1,
    WIN2K_EDGE_TOP         = 2,
    WIN2K_EDGE_BOTTOM      = 3,
    WIN2K_EDGE_TOP_LEFT    = 4,
    WIN2K_EDGE_TOP_RIGHT   = 5,
    WIN2K_EDGE_BOTTOM_LEFT = 6,
    WIN2K_EDGE_BOTTOM_RIGHT= 7
} Win2kResizeEdge;

typedef enum Win2kSplitOrientation {
    WIN2K_SPLIT_VERTICAL_DIVIDER   = 0, /* left/right windows sharing a vertical seam */
    WIN2K_SPLIT_HORIZONTAL_DIVIDER = 1  /* top/bottom windows sharing a horizontal seam */
} Win2kSplitOrientation;

typedef struct Win2kSplitPair {
    uint32_t              primary_hwnd; /* left (or top) window */
    uint32_t              partner_hwnd; /* right (or bottom) window */
    Win2kSplitOrientation orientation;
    int32_t               divider_pos;
    Win2kRect             divider_rect;
} Win2kSplitPair;

typedef struct Win2kWireframeState {
    bool      active;
    Win2kRect outline_rect;
    int32_t   border_thickness;
} Win2kWireframeState;

typedef struct Win2kWindow {
    uint32_t  hwnd;
    Win2kRect rect;
    Win2kRect restore_rect;
    int32_t   min_width;
    int32_t   min_height;
    uint32_t  z_order;
    bool      visible;
    bool      minimized;
    bool      maximized;
    bool      resizable;
    bool      active;
} Win2kWindow;

typedef enum Win2kDragKind {
    WIN2K_DRAG_NONE          = 0,
    WIN2K_DRAG_MOVE          = 1,
    WIN2K_DRAG_RESIZE_EDGE   = 2,
    WIN2K_DRAG_SPLIT_DIVIDER = 3
} Win2kDragKind;

typedef struct Win2kCompositor {
    Win2kClassicEra     era;
    Win2kRect           work_area;
    Win2kWindow         windows[WIN2K_MAX_WINDOWS];
    size_t              window_count;
    bool                full_window_drag; /* SPI_GETDRAGFULLWINDOWS */
    int32_t             snap_tolerance_px;
    Win2kDragKind       drag_kind;
    uint32_t            drag_hwnd;
    Win2kResizeEdge     drag_edge;
    int32_t             drag_start_x;
    int32_t             drag_start_y;
    Win2kRect           drag_orig_rect;
    Win2kRect           drag_partner_orig_rect;
    Win2kWireframeState wireframe;
    bool                has_active_split;
    Win2kSplitPair      active_split;
} Win2kCompositor;

static inline int32_t win2k_abs(int32_t v) {
    return v < 0 ? -v : v;
}

static inline int32_t win2k_min(int32_t a, int32_t b) {
    return a < b ? a : b;
}

static inline int32_t win2k_max(int32_t a, int32_t b) {
    return a > b ? a : b;
}

static inline int32_t win2k_clamp(int32_t v, int32_t lo, int32_t hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

Win2kFrameMetrics Win2k_GetFrameMetrics(Win2kClassicEra era) {
    Win2kFrameMetrics m;
    m.caption_height    = 18;
    m.border_width      = 4;
    m.button_width      = 16;
    m.button_height     = 14;
    m.corner_radius     = 0;
    m.highlight_color   = 0xFFFFFFu;
    m.shadow_color      = 0x808080u;
    m.dark_shadow_color = 0x404040u;
    m.animations_enabled = false;

    switch (era) {
        case WIN2K_ERA_WIN95:
        case WIN2K_ERA_WINNT4:
            m.active_caption_start   = 0x000080u;
            m.active_caption_end     = 0x000080u;
            m.inactive_caption_start = 0x808080u;
            m.inactive_caption_end   = 0x808080u;
            m.gradient_caption       = false;
            m.face_color             = 0xC0C0C0u;
            break;
        case WIN2K_ERA_WIN98:
            m.active_caption_start   = 0x000080u;
            m.active_caption_end     = 0x1084D0u;
            m.inactive_caption_start = 0x808080u;
            m.inactive_caption_end   = 0xB5B5B5u;
            m.gradient_caption       = true;
            m.face_color             = 0xC0C0C0u;
            break;
        case WIN2K_ERA_WIN2000:
        default:
            m.active_caption_start   = 0x0A246Au;
            m.active_caption_end     = 0xA6CAF0u;
            m.inactive_caption_start = 0x808080u;
            m.inactive_caption_end   = 0xC0C0C0u;
            m.gradient_caption       = true;
            m.face_color             = 0xD4D0C8u;
            break;
    }
    return m;
}

/* Classic win32k.sys DrawDragRect: updates the 4px XOR wireframe outline. */
void Win2k_DrawDragRect(Win2kWireframeState *wf, Win2kRect new_rect) {
    if (!wf) return;
    wf->active           = true;
    wf->outline_rect     = new_rect;
    wf->border_thickness = WIN2K_WIREFRAME_BORDER;
}

/* user32!TileWindows: MDITILE_VERTICAL (side-by-side) or MDITILE_HORIZONTAL (stacked). */
size_t Win2k_TileWindows(Win2kCompositor *comp, uint32_t flags) {
    if (!comp) return 0;
    size_t eligible[WIN2K_MAX_WINDOWS];
    size_t count = 0;
    for (size_t i = 0; i < comp->window_count; ++i) {
        if (comp->windows[i].visible && !comp->windows[i].minimized) {
            eligible[count++] = i;
        }
    }
    if (count == 0) return 0;

    for (size_t k = 0; k < count; ++k) {
        Win2kWindow *w = &comp->windows[eligible[k]];
        w->maximized = false;
        if (flags == MDITILE_HORIZONTAL) {
            int32_t row_h = comp->work_area.h / (int32_t)count;
            int32_t y0    = comp->work_area.y + (int32_t)k * row_h;
            int32_t y1    = (k + 1 == count)
                                ? (comp->work_area.y + comp->work_area.h)
                                : (y0 + row_h);
            w->rect.x = comp->work_area.x;
            w->rect.y = y0;
            w->rect.w = comp->work_area.w;
            w->rect.h = win2k_max(1, y1 - y0);
        } else {
            int32_t col_w = comp->work_area.w / (int32_t)count;
            int32_t x0    = comp->work_area.x + (int32_t)k * col_w;
            int32_t x1    = (k + 1 == count)
                                ? (comp->work_area.x + comp->work_area.w)
                                : (x0 + col_w);
            w->rect.x = x0;
            w->rect.y = comp->work_area.y;
            w->rect.w = win2k_max(1, x1 - x0);
            w->rect.h = comp->work_area.h;
        }
    }
    return count;
}

/* user32!CascadeWindows: diagonal 24px step cascade inside the work area. */
size_t Win2k_CascadeWindows(Win2kCompositor *comp) {
    if (!comp) return 0;
    size_t count = 0;
    int32_t def_w = win2k_max(240, (comp->work_area.w * 3) / 4);
    int32_t def_h = win2k_max(180, (comp->work_area.h * 3) / 4);
    for (size_t i = 0; i < comp->window_count; ++i) {
        Win2kWindow *w = &comp->windows[i];
        if (!w->visible || w->minimized) continue;
        w->maximized = false;
        int32_t off = (int32_t)(count % 8) * WIN2K_CASCADE_STEP_PX;
        w->rect.x = comp->work_area.x + off;
        w->rect.y = comp->work_area.y + off;
        w->rect.w = win2k_max(w->min_width, win2k_min(def_w, comp->work_area.w - off));
        w->rect.h = win2k_max(w->min_height, win2k_min(def_h, comp->work_area.h - off));
        count++;
    }
    comp->has_active_split = false;
    return count;
}

/* Detects an adjacent split-screen partner sharing a border within snap_tolerance_px. */
bool Win2k_DetectAdjacentSplitPair(
    const Win2kCompositor *comp,
    uint32_t               hwnd,
    Win2kResizeEdge        edge,
    Win2kSplitPair        *out_pair
) {
    if (!comp || !out_pair) return false;
    const Win2kWindow *src = NULL;
    for (size_t i = 0; i < comp->window_count; ++i) {
        if (comp->windows[i].hwnd == hwnd) {
            src = &comp->windows[i];
            break;
        }
    }
    if (!src || !src->visible || src->minimized || src->maximized) return false;

    int32_t tol = comp->snap_tolerance_px;
    int32_t src_r = src->rect.x + src->rect.w;
    int32_t src_b = src->rect.y + src->rect.h;

    for (size_t i = 0; i < comp->window_count; ++i) {
        const Win2kWindow *other = &comp->windows[i];
        if (other->hwnd == hwnd || !other->visible || other->minimized || other->maximized) {
            continue;
        }
        int32_t oth_r = other->rect.x + other->rect.w;
        int32_t oth_b = other->rect.y + other->rect.h;

        if (edge == WIN2K_EDGE_RIGHT) {
            int32_t overlap_y = win2k_min(src_b, oth_b) - win2k_max(src->rect.y, other->rect.y);
            if (overlap_y >= WIN2K_MIN_OVERLAP_PX && win2k_abs(src_r - other->rect.x) <= tol) {
                int32_t div_x = (src_r + other->rect.x) / 2;
                int32_t top_y = win2k_max(src->rect.y, other->rect.y);
                out_pair->primary_hwnd = src->hwnd;
                out_pair->partner_hwnd = other->hwnd;
                out_pair->orientation  = WIN2K_SPLIT_VERTICAL_DIVIDER;
                out_pair->divider_pos  = div_x;
                out_pair->divider_rect = (Win2kRect){ div_x - 2, top_y, 4, overlap_y };
                return true;
            }
        } else if (edge == WIN2K_EDGE_LEFT) {
            int32_t overlap_y = win2k_min(src_b, oth_b) - win2k_max(src->rect.y, other->rect.y);
            if (overlap_y >= WIN2K_MIN_OVERLAP_PX && win2k_abs(src->rect.x - oth_r) <= tol) {
                int32_t div_x = (oth_r + src->rect.x) / 2;
                int32_t top_y = win2k_max(src->rect.y, other->rect.y);
                out_pair->primary_hwnd = other->hwnd;
                out_pair->partner_hwnd = src->hwnd;
                out_pair->orientation  = WIN2K_SPLIT_VERTICAL_DIVIDER;
                out_pair->divider_pos  = div_x;
                out_pair->divider_rect = (Win2kRect){ div_x - 2, top_y, 4, overlap_y };
                return true;
            }
        } else if (edge == WIN2K_EDGE_BOTTOM) {
            int32_t overlap_x = win2k_min(src_r, oth_r) - win2k_max(src->rect.x, other->rect.x);
            if (overlap_x >= WIN2K_MIN_OVERLAP_PX && win2k_abs(src_b - other->rect.y) <= tol) {
                int32_t div_y  = (src_b + other->rect.y) / 2;
                int32_t left_x = win2k_max(src->rect.x, other->rect.x);
                out_pair->primary_hwnd = src->hwnd;
                out_pair->partner_hwnd = other->hwnd;
                out_pair->orientation  = WIN2K_SPLIT_HORIZONTAL_DIVIDER;
                out_pair->divider_pos  = div_y;
                out_pair->divider_rect = (Win2kRect){ left_x, div_y - 2, overlap_x, 4 };
                return true;
            }
        } else if (edge == WIN2K_EDGE_TOP) {
            int32_t overlap_x = win2k_min(src_r, oth_r) - win2k_max(src->rect.x, other->rect.x);
            if (overlap_x >= WIN2K_MIN_OVERLAP_PX && win2k_abs(src->rect.y - oth_b) <= tol) {
                int32_t div_y  = (oth_b + src->rect.y) / 2;
                int32_t left_x = win2k_max(src->rect.x, other->rect.x);
                out_pair->primary_hwnd = other->hwnd;
                out_pair->partner_hwnd = src->hwnd;
                out_pair->orientation  = WIN2K_SPLIT_HORIZONTAL_DIVIDER;
                out_pair->divider_pos  = div_y;
                out_pair->divider_rect = (Win2kRect){ left_x, div_y - 2, overlap_x, 4 };
                return true;
            }
        }
    }
    return false;
}

/* Synchronized split-screen divider update: resizes both paired windows in lockstep. */
bool Win2k_ApplySplitDividerPos(Win2kCompositor *comp, int32_t desired_pos) {
    if (!comp || !comp->has_active_split) return false;
    Win2kWindow *a = NULL;
    Win2kWindow *b = NULL;
    for (size_t i = 0; i < comp->window_count; ++i) {
        if (comp->windows[i].hwnd == comp->active_split.primary_hwnd) a = &comp->windows[i];
        if (comp->windows[i].hwnd == comp->active_split.partner_hwnd) b = &comp->windows[i];
    }
    if (!a || !b) return false;

    if (comp->active_split.orientation == WIN2K_SPLIT_VERTICAL_DIVIDER) {
        int32_t left_bound  = a->rect.x;
        int32_t right_bound = win2k_min(b->rect.x + b->rect.w, comp->work_area.x + comp->work_area.w);
        int32_t min_div     = left_bound + a->min_width;
        int32_t max_div     = right_bound - b->min_width;
        if (min_div > max_div) return false;
        int32_t div_x = win2k_clamp(desired_pos, min_div, max_div);
        a->rect.w = div_x - left_bound;
        b->rect.x = div_x;
        b->rect.w = right_bound - div_x;
        comp->active_split.divider_pos    = div_x;
        comp->active_split.divider_rect.x = div_x - 2;
        return true;
    } else {
        int32_t top_bound    = a->rect.y;
        int32_t bottom_bound = win2k_min(b->rect.y + b->rect.h, comp->work_area.y + comp->work_area.h);
        int32_t min_div      = top_bound + a->min_height;
        int32_t max_div      = bottom_bound - b->min_height;
        if (min_div > max_div) return false;
        int32_t div_y = win2k_clamp(desired_pos, min_div, max_div);
        a->rect.h = div_y - top_bound;
        b->rect.y = div_y;
        b->rect.h = bottom_bound - div_y;
        comp->active_split.divider_pos    = div_y;
        comp->active_split.divider_rect.y = div_y - 2;
        return true;
    }
}
