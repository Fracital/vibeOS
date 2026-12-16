/*
 * Structured C11 decomp reference for Windows 3.1 / 3.11 PROGMAN.EXE
 * (16-bit NE Program Manager MDI shell, 3.10.103 / 3.11).
 *
 * Models authentic Windows 3.1 / 3.11 Program Manager MDI behavior:
 *   - Top-level menu bar: File, Options, Window, Help.
 *   - Multiple MDI child group windows inside the MDI client area:
 *     "Main" open by default, plus minimized group icons ("Accessories",
 *     "Games", "StartUp", "Applications") parked along the bottom of the
 *     MDI client; double-clicking any minimized group icon restores its
 *     draggable MDI child window.
 *   - Exact Windows 3.1 MDI child titlebar metrics: 18px solid blue interior
 *     (#000080 active / #FFFFFF inactive), 19px total caption height including
 *     the 1px bottom separator line, 3px resizable border frame with pixel-exact
 *     corner notches (18px from each outer corner), 18x18 left [-] system menu
 *     box and right down/up triangle minimize/maximize buttons.
 *   - Titlebar dragging, border resizing, Z-order focus, minimize-to-icon,
 *     restore, maximize, Window -> Cascade / Tile / Arrange Icons.
 *   - Options -> Auto Arrange, Minimize on Use, Save Settings on Exit.
 *   - Inter-group program item drag-and-drop and double-click item launch.
 */

#ifndef PROGMAN_WIN31_C_REF_H
#define PROGMAN_WIN31_C_REF_H

#include <stdbool.h>
#include <stdint.h>

/* Authentic Windows 3.1 / 3.11 PROGMAN.EXE frame & MDI metrics (96 DPI). */
#define PROGMAN_WIN31_MENUBAR_HEIGHT_PX         19
#define PROGMAN_WIN31_CAPTION_INTERIOR_PX       18  /* Exact 18px blue interior */
#define PROGMAN_WIN31_CAPTION_TOTAL_PX          19  /* 18px interior + 1px bottom line */
#define PROGMAN_WIN31_BORDER_WIDTH_PX           3   /* 3px classic Win 3.1 sizing border */
#define PROGMAN_WIN31_CORNER_NOTCH_OFFSET_PX    18  /* Corner notch tick offset from corner */
#define PROGMAN_WIN31_TITLE_BTN_SIZE_PX         18  /* 18x18 [-], minimize, maximize boxes */
#define PROGMAN_WIN31_GROUP_MIN_WIDTH_PX        140
#define PROGMAN_WIN31_GROUP_MIN_HEIGHT_PX       96
#define PROGMAN_WIN31_ICON_CELL_W_PX            75
#define PROGMAN_WIN31_ICON_CELL_H_PX            60
#define PROGMAN_WIN31_MIN_ICON_TILE_PX          32  /* Uniform 32x32 mini-window group icon */
#define PROGMAN_WIN31_MIN_ICON_SPACING_X_PX     75  /* Uniform 75px horizontal spacing */
#define PROGMAN_WIN31_MIN_ICON_W_PX             75
#define PROGMAN_WIN31_MIN_ICON_H_PX             56  /* 32px tile + 4px gap + 16px label + 4px pad */
#define PROGMAN_WIN31_MIN_ICON_LABEL_H_PX       16
#define PROGMAN_WIN31_MIN_ICON_MINI_ROWS        2   /* 2x3 tiny item squares inside mini-window */
#define PROGMAN_WIN31_MIN_ICON_MINI_COLS        3
#define PROGMAN_WIN31_CASCADE_STEP_PX           22

/* Authentic Windows 3.1 default palette (0xAARRGGBB). */
#define PROGMAN_WIN31_COLOR_ACTIVECAPTION       0xFF000080u /* #000080 navy */
#define PROGMAN_WIN31_COLOR_INACTIVECAPTION     0xFFFFFFFFu /* #FFFFFF white */
#define PROGMAN_WIN31_COLOR_CAPTIONTEXT         0xFFFFFFFFu /* #FFFFFF white */
#define PROGMAN_WIN31_COLOR_INACTIVECAPTIONTEXT 0xFF000000u /* #000000 black */
#define PROGMAN_WIN31_COLOR_ACTIVEBORDER        0xFFC0C0C0u /* #C0C0C0 silver */
#define PROGMAN_WIN31_COLOR_WINDOWFRAME         0xFF000000u /* #000000 black */
#define PROGMAN_WIN31_COLOR_APPWORKSPACE        0xFFFFFFFFu /* #FFFFFF MDI client */
#define PROGMAN_WIN31_COLOR_WINDOW              0xFFFFFFFFu /* #FFFFFF group bg */
#define PROGMAN_WIN31_COLOR_BTNFACE             0xFFC0C0C0u /* #C0C0C0 classic face */

/* Menu bar identifiers: File, Options, Window, Help. */
typedef enum ProgmanWin31MenuId {
    PROGMAN_WIN31_MENU_FILE    = 0,
    PROGMAN_WIN31_MENU_OPTIONS = 1,
    PROGMAN_WIN31_MENU_WINDOW  = 2,
    PROGMAN_WIN31_MENU_HELP    = 3
} ProgmanWin31MenuId;

/* MDI child window state. */
typedef enum ProgmanWin31GroupState {
    PROGMAN_WIN31_GROUP_NORMAL    = 0,
    PROGMAN_WIN31_GROUP_MINIMIZED = 1,
    PROGMAN_WIN31_GROUP_MAXIMIZED = 2
} ProgmanWin31GroupState;

typedef struct ProgmanWin31Rect {
    int32_t x;
    int32_t y;
    int32_t width;
    int32_t height;
} ProgmanWin31Rect;

typedef struct ProgmanWin31Metrics {
    int32_t menubar_height;
    int32_t caption_interior_height;
    int32_t caption_total_height;
    int32_t border_width;
    int32_t corner_notch_offset;
    int32_t title_btn_size;
    uint32_t active_caption_color;
    uint32_t inactive_caption_color;
    uint32_t active_caption_text_color;
    uint32_t inactive_caption_text_color;
    uint32_t border_color;
    uint32_t frame_outline_color;
    uint32_t mdi_client_bg_color;
} ProgmanWin31Metrics;

typedef struct ProgmanWin31Options {
    bool auto_arrange;
    bool minimize_on_use;
    bool save_settings_on_exit;
} ProgmanWin31Options;

typedef struct ProgmanWin31MinimizedIconLayout {
    uint32_t group_id;
    ProgmanWin31Rect cell_rect;
    ProgmanWin31Rect icon_tile_rect; /* Exact 32x32 centered horizontally */
    ProgmanWin31Rect label_rect;     /* Centered label underneath */
    bool has_blue_titlebar;
    uint8_t mini_item_rows;
    uint8_t mini_item_cols;
    bool selected;
} ProgmanWin31MinimizedIconLayout;

typedef struct ProgmanWin31Group {
    uint32_t group_id;
    ProgmanWin31Rect rect;
    ProgmanWin31Rect restore_rect;
    ProgmanWin31Rect minimized_icon_rect;
    ProgmanWin31GroupState state;
    int32_t z_order;
    bool active;
} ProgmanWin31Group;

static inline int32_t progman_win31_clamp_i32(int32_t v, int32_t lo, int32_t hi) {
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

static inline ProgmanWin31Metrics progman_win31_default_metrics(void) {
    ProgmanWin31Metrics m;
    m.menubar_height = PROGMAN_WIN31_MENUBAR_HEIGHT_PX;
    m.caption_interior_height = PROGMAN_WIN31_CAPTION_INTERIOR_PX;
    m.caption_total_height = PROGMAN_WIN31_CAPTION_TOTAL_PX;
    m.border_width = PROGMAN_WIN31_BORDER_WIDTH_PX;
    m.corner_notch_offset = PROGMAN_WIN31_CORNER_NOTCH_OFFSET_PX;
    m.title_btn_size = PROGMAN_WIN31_TITLE_BTN_SIZE_PX;
    m.active_caption_color = PROGMAN_WIN31_COLOR_ACTIVECAPTION;
    m.inactive_caption_color = PROGMAN_WIN31_COLOR_INACTIVECAPTION;
    m.active_caption_text_color = PROGMAN_WIN31_COLOR_CAPTIONTEXT;
    m.inactive_caption_text_color = PROGMAN_WIN31_COLOR_INACTIVECAPTIONTEXT;
    m.border_color = PROGMAN_WIN31_COLOR_ACTIVEBORDER;
    m.frame_outline_color = PROGMAN_WIN31_COLOR_WINDOWFRAME;
    m.mdi_client_bg_color = PROGMAN_WIN31_COLOR_APPWORKSPACE;
    return m;
}

/*
 * Computes the MDI child titlebar interior rectangle (exact 18px height).
 */
static inline ProgmanWin31Rect progman_win31_group_titlebar_rect(ProgmanWin31Rect group_rect) {
    ProgmanWin31Rect tb;
    int32_t b = PROGMAN_WIN31_BORDER_WIDTH_PX;
    tb.x = group_rect.x + b;
    tb.y = group_rect.y + b;
    tb.width = group_rect.width - 2 * b;
    if (tb.width < 0) {
        tb.width = 0;
    }
    tb.height = PROGMAN_WIN31_CAPTION_INTERIOR_PX;
    return tb;
}

/*
 * Clamps a dragged MDI child group rectangle so its titlebar stays reachable
 * inside the MDI client area.
 */
static inline ProgmanWin31Rect progman_win31_clamp_group_drag(
    ProgmanWin31Rect candidate,
    ProgmanWin31Rect mdi_client
) {
    int32_t max_x = mdi_client.x + mdi_client.width - 32;
    int32_t max_y = mdi_client.y + mdi_client.height - PROGMAN_WIN31_CAPTION_TOTAL_PX;
    ProgmanWin31Rect r = candidate;
    r.x = progman_win31_clamp_i32(r.x, mdi_client.x - r.width + 32, max_x);
    r.y = progman_win31_clamp_i32(r.y, mdi_client.y, max_y);
    return r;
}

/*
 * Arranges minimized group icons uniformly along the bottom of the MDI client
 * (32x32 tile centered in 75px-spaced cells, wrapping cleanly upward on narrow clients).
 */
static inline int32_t progman_win31_arrange_minimized_icons(
    ProgmanWin31Group *groups,
    int32_t count,
    ProgmanWin31Rect mdi_client
) {
    int32_t usable_w = mdi_client.width - 8;
    int32_t cols = usable_w / PROGMAN_WIN31_MIN_ICON_SPACING_X_PX;
    if (cols < 1) {
        cols = 1;
    }
    int32_t idx = 0;
    for (int32_t i = 0; i < count; ++i) {
        if (groups[i].state != PROGMAN_WIN31_GROUP_MINIMIZED) {
            continue;
        }
        int32_t col = idx % cols;
        int32_t row = idx / cols;
        groups[i].minimized_icon_rect.x =
            mdi_client.x + 8 + col * PROGMAN_WIN31_MIN_ICON_SPACING_X_PX;
        groups[i].minimized_icon_rect.y =
            mdi_client.y + mdi_client.height - (row + 1) * PROGMAN_WIN31_MIN_ICON_H_PX - 6;
        groups[i].minimized_icon_rect.width = PROGMAN_WIN31_MIN_ICON_W_PX;
        groups[i].minimized_icon_rect.height = PROGMAN_WIN31_MIN_ICON_H_PX;
        idx++;
    }
    return idx;
}

static inline ProgmanWin31MinimizedIconLayout progman_win31_minimized_icon_layout(
    const ProgmanWin31Group *group
) {
    ProgmanWin31MinimizedIconLayout l;
    l.group_id = group->group_id;
    l.cell_rect = group->minimized_icon_rect;
    l.icon_tile_rect.x =
        l.cell_rect.x + (l.cell_rect.width - PROGMAN_WIN31_MIN_ICON_TILE_PX) / 2;
    l.icon_tile_rect.y = l.cell_rect.y + 2;
    l.icon_tile_rect.width = PROGMAN_WIN31_MIN_ICON_TILE_PX;
    l.icon_tile_rect.height = PROGMAN_WIN31_MIN_ICON_TILE_PX;
    l.label_rect.x = l.cell_rect.x + 2;
    l.label_rect.y = l.icon_tile_rect.y + PROGMAN_WIN31_MIN_ICON_TILE_PX + 4;
    l.label_rect.width = l.cell_rect.width - 4;
    l.label_rect.height = PROGMAN_WIN31_MIN_ICON_LABEL_H_PX;
    l.has_blue_titlebar = true;
    l.mini_item_rows = PROGMAN_WIN31_MIN_ICON_MINI_ROWS;
    l.mini_item_cols = PROGMAN_WIN31_MIN_ICON_MINI_COLS;
    l.selected = group->active;
    return l;
}

/*
 * Window -> Cascade for open (non-minimized) MDI group windows.
 */
static inline int32_t progman_win31_cascade_groups(
    ProgmanWin31Group *groups,
    int32_t count,
    ProgmanWin31Rect mdi_client
) {
    int32_t base_w = (mdi_client.width * 3) / 4;
    int32_t base_h = (mdi_client.height * 3) / 4;
    if (base_w < PROGMAN_WIN31_GROUP_MIN_WIDTH_PX) {
        base_w = PROGMAN_WIN31_GROUP_MIN_WIDTH_PX;
    }
    if (base_h < PROGMAN_WIN31_GROUP_MIN_HEIGHT_PX) {
        base_h = PROGMAN_WIN31_GROUP_MIN_HEIGHT_PX;
    }

    int32_t idx = 0;
    for (int32_t i = 0; i < count; ++i) {
        if (groups[i].state == PROGMAN_WIN31_GROUP_MINIMIZED) {
            continue;
        }
        groups[i].state = PROGMAN_WIN31_GROUP_NORMAL;
        groups[i].rect.x = mdi_client.x + idx * PROGMAN_WIN31_CASCADE_STEP_PX;
        groups[i].rect.y = mdi_client.y + idx * PROGMAN_WIN31_CASCADE_STEP_PX;
        groups[i].rect.width = base_w;
        groups[i].rect.height = base_h;
        groups[i].restore_rect = groups[i].rect;
        idx++;
    }
    return idx;
}

/*
 * Window -> Tile for open (non-minimized) MDI group windows in a grid.
 */
static inline int32_t progman_win31_tile_groups(
    ProgmanWin31Group *groups,
    int32_t count,
    ProgmanWin31Rect mdi_client
) {
    int32_t open_count = 0;
    for (int32_t i = 0; i < count; ++i) {
        if (groups[i].state != PROGMAN_WIN31_GROUP_MINIMIZED) {
            open_count++;
        }
    }
    if (open_count <= 0) {
        return 0;
    }

    /* Leave room at bottom if any minimized group icons exist. */
    bool has_minimized = open_count < count;
    int32_t avail_h = has_minimized
        ? (mdi_client.height - PROGMAN_WIN31_MIN_ICON_H_PX - 8)
        : mdi_client.height;
    if (avail_h < PROGMAN_WIN31_GROUP_MIN_HEIGHT_PX) {
        avail_h = mdi_client.height;
    }

    int32_t cols = 1;
    while (cols * cols < open_count) {
        cols++;
    }
    int32_t rows = (open_count + cols - 1) / cols;

    int32_t idx = 0;
    for (int32_t i = 0; i < count; ++i) {
        if (groups[i].state == PROGMAN_WIN31_GROUP_MINIMIZED) {
            continue;
        }
        int32_t r = idx / cols;
        int32_t c = idx % cols;
        int32_t x0 = mdi_client.x + (mdi_client.width * c) / cols;
        int32_t x1 = mdi_client.x + (mdi_client.width * (c + 1)) / cols;
        int32_t y0 = mdi_client.y + (avail_h * r) / rows;
        int32_t y1 = mdi_client.y + (avail_h * (r + 1)) / rows;
        groups[i].state = PROGMAN_WIN31_GROUP_NORMAL;
        groups[i].rect.x = x0;
        groups[i].rect.y = y0;
        groups[i].rect.width = x1 - x0;
        groups[i].rect.height = y1 - y0;
        groups[i].restore_rect = groups[i].rect;
        idx++;
    }
    return open_count;
}

#endif /* PROGMAN_WIN31_C_REF_H */
