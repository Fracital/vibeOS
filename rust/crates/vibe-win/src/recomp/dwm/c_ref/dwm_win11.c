/*
 * Windows 11 dwm.exe / uDWM.dll C11 Reference Implementation
 *
 * Models CTopLevelWindow, CDesktopManager, CSnapArrangeManager,
 * DwmGetWindowAttribute, DwmSetWindowAttribute, DwmExtendFrameIntoClientArea,
 * Snap Layouts, Snap Assist, and automatic shared split-screen border detection
 * with synchronized divider drag.
 */

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

#define DWM_WIN11_MAX_WINDOWS          64
#define DWM_WIN11_CORNER_RADIUS_PX     8
#define DWM_WIN11_TITLEBAR_HEIGHT_PX   32
#define DWM_WIN11_CAPTION_BTN_W_PX     46
#define DWM_WIN11_CAPTION_BTN_H_PX     32
#define DWM_WIN11_SPLIT_TOLERANCE_PX   8
#define DWM_WIN11_MIN_SHARED_SPAN_PX   32
#define DWM_WIN11_DIVIDER_PILL_THICK   4
#define DWM_WIN11_DIVIDER_PILL_LEN     48

typedef enum {
    DWMWA_NCRENDERING_ENABLED        = 1,
    DWMWA_EXTENDED_FRAME_BOUNDS      = 9,
    DWMWA_WINDOW_CORNER_PREFERENCE   = 33,
    DWMWA_SYSTEMBACKDROP_TYPE        = 38
} DWM_WINDOW_ATTRIBUTE;

typedef enum {
    DWMSBT_NONE            = 1,
    DWMSBT_MAINWINDOW_MICA = 2,
    DWMSBT_TRANSIENT_ACRYLIC = 3,
    DWMSBT_TABBED_MICA_ALT = 4
} DWM_SYSTEMBACKDROP_TYPE;

typedef enum {
    SNAP_NONE = 0,
    SNAP_LEFT_HALF,
    SNAP_RIGHT_HALF,
    SNAP_TOP_LEFT_QUADRANT,
    SNAP_TOP_RIGHT_QUADRANT,
    SNAP_BOTTOM_LEFT_QUADRANT,
    SNAP_BOTTOM_RIGHT_QUADRANT,
    SNAP_LEFT_THIRD,
    SNAP_CENTER_THIRD,
    SNAP_RIGHT_THIRD,
    SNAP_MAXIMIZE
} WIN11_SNAP_ZONE;

typedef enum {
    SPLIT_VERTICAL = 0,
    SPLIT_HORIZONTAL = 1
} SPLIT_ORIENTATION;

typedef struct {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} DWM_RECT;

typedef struct {
    int32_t left;
    int32_t right;
    int32_t top;
    int32_t bottom;
} DWM_MARGINS;

typedef struct {
    uint32_t id;
    DWM_RECT rect;
    DWM_RECT restore_rect;
    int32_t min_width;
    int32_t min_height;
    bool visible;
    bool minimized;
    bool maximized;
    WIN11_SNAP_ZONE snap_zone;
    DWM_SYSTEMBACKDROP_TYPE backdrop;
    int32_t corner_radius;
    DWM_MARGINS extended_margins;
    uint32_t z_order;
} CTopLevelWindow;

typedef struct {
    uint32_t primary_id;
    uint32_t partner_id;
    SPLIT_ORIENTATION orientation;
    int32_t divider_pos;
    int32_t span_start;
    int32_t span_end;
    DWM_RECT pill_rect;
} CSplitBorderPair;

typedef struct {
    bool active;
    CSplitBorderPair pair;
} CActiveDividerDrag;

typedef struct {
    DWM_RECT workarea;
    CTopLevelWindow windows[DWM_WIN11_MAX_WINDOWS];
    uint32_t window_count;
    CActiveDividerDrag divider_drag;
} CDesktopManager;

static int32_t dwm_abs_i32(int32_t v) { return v < 0 ? -v : v; }
static int32_t dwm_min_i32(int32_t a, int32_t b) { return a < b ? a : b; }
static int32_t dwm_max_i32(int32_t a, int32_t b) { return a > b ? a : b; }
static int32_t dwm_clamp_i32(int32_t v, int32_t lo, int32_t hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static CTopLevelWindow *CDesktopManager_FindWindow(CDesktopManager *mgr, uint32_t id) {
    for (uint32_t i = 0; i < mgr->window_count; i++) {
        if (mgr->windows[i].id == id) return &mgr->windows[i];
    }
    return NULL;
}

int32_t DwmExtendFrameIntoClientArea(CDesktopManager *mgr, uint32_t win_id, DWM_MARGINS margins) {
    CTopLevelWindow *win = CDesktopManager_FindWindow(mgr, win_id);
    if (!win) return -1;
    win->extended_margins = margins;
    return 0;
}

int32_t DwmGetWindowAttribute(const CDesktopManager *mgr, uint32_t win_id, DWM_WINDOW_ATTRIBUTE attr, int32_t *out_val) {
    if (!mgr || !out_val) return -1;
    for (uint32_t i = 0; i < mgr->window_count; i++) {
        const CTopLevelWindow *win = &mgr->windows[i];
        if (win->id != win_id) continue;
        switch (attr) {
            case DWMWA_NCRENDERING_ENABLED:
                *out_val = 1;
                return 0;
            case DWMWA_WINDOW_CORNER_PREFERENCE:
                *out_val = win->maximized ? 0 : win->corner_radius;
                return 0;
            case DWMWA_SYSTEMBACKDROP_TYPE:
                *out_val = (int32_t)win->backdrop;
                return 0;
            default:
                return -1;
        }
    }
    return -1;
}

DWM_RECT CSnapArrangeManager_ZoneRect(DWM_RECT wa, WIN11_SNAP_ZONE zone) {
    int32_t half_w = wa.w / 2;
    int32_t half_h = wa.h / 2;
    int32_t third_w = wa.w / 3;
    DWM_RECT r = wa;
    switch (zone) {
        case SNAP_LEFT_HALF:
            r = (DWM_RECT){ wa.x, wa.y, half_w, wa.h };
            break;
        case SNAP_RIGHT_HALF:
            r = (DWM_RECT){ wa.x + half_w, wa.y, wa.w - half_w, wa.h };
            break;
        case SNAP_TOP_LEFT_QUADRANT:
            r = (DWM_RECT){ wa.x, wa.y, half_w, half_h };
            break;
        case SNAP_TOP_RIGHT_QUADRANT:
            r = (DWM_RECT){ wa.x + half_w, wa.y, wa.w - half_w, half_h };
            break;
        case SNAP_BOTTOM_LEFT_QUADRANT:
            r = (DWM_RECT){ wa.x, wa.y + half_h, half_w, wa.h - half_h };
            break;
        case SNAP_BOTTOM_RIGHT_QUADRANT:
            r = (DWM_RECT){ wa.x + half_w, wa.y + half_h, wa.w - half_w, wa.h - half_h };
            break;
        case SNAP_LEFT_THIRD:
            r = (DWM_RECT){ wa.x, wa.y, third_w, wa.h };
            break;
        case SNAP_CENTER_THIRD:
            r = (DWM_RECT){ wa.x + third_w, wa.y, third_w, wa.h };
            break;
        case SNAP_RIGHT_THIRD:
            r = (DWM_RECT){ wa.x + third_w * 2, wa.y, wa.w - third_w * 2, wa.h };
            break;
        case SNAP_MAXIMIZE:
        default:
            r = wa;
            break;
    }
    return r;
}

/*
 * Detect if two visible non-minimized windows share an adjacent vertical or
 * horizontal border within DWM_WIN11_SPLIT_TOLERANCE_PX (8px).
 */
bool CSnapArrangeManager_CheckPair(
    const CTopLevelWindow *a,
    const CTopLevelWindow *b,
    CSplitBorderPair *out_pair
) {
    if (!a->visible || a->minimized || !b->visible || b->minimized) return false;
    int32_t a_right = a->rect.x + a->rect.w;
    int32_t a_bottom = a->rect.y + a->rect.h;
    int32_t b_right = b->rect.x + b->rect.w;
    int32_t b_bottom = b->rect.y + b->rect.h;

    /* Vertical shared border: a on left, b on right */
    int32_t v_overlap_top = dwm_max_i32(a->rect.y, b->rect.y);
    int32_t v_overlap_bot = dwm_min_i32(a_bottom, b_bottom);
    if (v_overlap_bot - v_overlap_top >= DWM_WIN11_MIN_SHARED_SPAN_PX &&
        dwm_abs_i32(a_right - b->rect.x) <= DWM_WIN11_SPLIT_TOLERANCE_PX) {
        int32_t div_x = (a_right + b->rect.x) / 2;
        int32_t mid_y = (v_overlap_top + v_overlap_bot) / 2;
        out_pair->primary_id = a->id;
        out_pair->partner_id = b->id;
        out_pair->orientation = SPLIT_VERTICAL;
        out_pair->divider_pos = div_x;
        out_pair->span_start = v_overlap_top;
        out_pair->span_end = v_overlap_bot;
        out_pair->pill_rect = (DWM_RECT){
            div_x - DWM_WIN11_DIVIDER_PILL_THICK / 2,
            mid_y - DWM_WIN11_DIVIDER_PILL_LEN / 2,
            DWM_WIN11_DIVIDER_PILL_THICK,
            DWM_WIN11_DIVIDER_PILL_LEN
        };
        return true;
    }

    /* Horizontal shared border: a on top, b on bottom */
    int32_t h_overlap_left = dwm_max_i32(a->rect.x, b->rect.x);
    int32_t h_overlap_right = dwm_min_i32(a_right, b_right);
    if (h_overlap_right - h_overlap_left >= DWM_WIN11_MIN_SHARED_SPAN_PX &&
        dwm_abs_i32(a_bottom - b->rect.y) <= DWM_WIN11_SPLIT_TOLERANCE_PX) {
        int32_t div_y = (a_bottom + b->rect.y) / 2;
        int32_t mid_x = (h_overlap_left + h_overlap_right) / 2;
        out_pair->primary_id = a->id;
        out_pair->partner_id = b->id;
        out_pair->orientation = SPLIT_HORIZONTAL;
        out_pair->divider_pos = div_y;
        out_pair->span_start = h_overlap_left;
        out_pair->span_end = h_overlap_right;
        out_pair->pill_rect = (DWM_RECT){
            mid_x - DWM_WIN11_DIVIDER_PILL_LEN / 2,
            div_y - DWM_WIN11_DIVIDER_PILL_THICK / 2,
            DWM_WIN11_DIVIDER_PILL_LEN,
            DWM_WIN11_DIVIDER_PILL_THICK
        };
        return true;
    }
    return false;
}

/*
 * Synchronized divider drag: resizes both paired windows proportionally in
 * lockstep while enforcing min_width / min_height and workarea bounds.
 */
bool CSnapArrangeManager_UpdateDividerDrag(CDesktopManager *mgr, int32_t px, int32_t py) {
    if (!mgr->divider_drag.active) return false;
    CTopLevelWindow *a = CDesktopManager_FindWindow(mgr, mgr->divider_drag.pair.primary_id);
    CTopLevelWindow *b = CDesktopManager_FindWindow(mgr, mgr->divider_drag.pair.partner_id);
    if (!a || !b) return false;

    if (mgr->divider_drag.pair.orientation == SPLIT_VERTICAL) {
        int32_t b_right = dwm_min_i32(b->rect.x + b->rect.w, mgr->workarea.x + mgr->workarea.w);
        int32_t lo = dwm_max_i32(a->rect.x + a->min_width, mgr->workarea.x);
        int32_t hi = b_right - b->min_width;
        if (lo > hi) return false;
        int32_t next_x = dwm_clamp_i32(px, lo, hi);
        a->rect.w = next_x - a->rect.x;
        b->rect.x = next_x;
        b->rect.w = b_right - next_x;
        mgr->divider_drag.pair.divider_pos = next_x;
        return true;
    } else {
        int32_t b_bottom = dwm_min_i32(b->rect.y + b->rect.h, mgr->workarea.y + mgr->workarea.h);
        int32_t lo = dwm_max_i32(a->rect.y + a->min_height, mgr->workarea.y);
        int32_t hi = b_bottom - b->min_height;
        if (lo > hi) return false;
        int32_t next_y = dwm_clamp_i32(py, lo, hi);
        a->rect.h = next_y - a->rect.y;
        b->rect.y = next_y;
        b->rect.h = b_bottom - next_y;
        mgr->divider_drag.pair.divider_pos = next_y;
        return true;
    }
}
