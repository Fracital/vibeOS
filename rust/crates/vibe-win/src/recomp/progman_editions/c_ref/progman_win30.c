/*
 * Structured C11 decomp reference for Windows 3.0 PROGMAN.EXE
 * (16-bit Windows 3.00 MDI Program Manager).
 *
 * Models authentic Windows 3.0 PROGMAN.EXE architecture:
 *   - Frame menu bar: File | Options | Window | Help
 *   - Multiple MDI child group windows:
 *       1. Main
 *       2. Accessories
 *       3. Games (Solitaire, Reversi)
 *       4. Windows Applications
 *       5. Non-Windows Applications
 *   - Authentic Win 3.0 chrome metrics: 18px caption interior (19px total),
 *     3px resizable frame border, 1px black outline, flat 2D 32x32 icons,
 *     solid #000080 active titlebar, #FFFFFF inactive titlebar, #FFFFFF MDI
 *     client background, #C0C0C0 border fill, zero modern shadows/blur.
 *   - Full MDI child management: titlebar dragging clamped to MDI client,
 *     resizing, z-order focus raise, minimize to bottom-row group icons,
 *     double-click restore, maximize, Window -> Cascade / Tile / Arrange Icons,
 *     and File -> New / Open / Move / Copy / Delete / Properties.
 */

#ifndef PROGMAN_WIN30_C_REF_H
#define PROGMAN_WIN30_C_REF_H

#include <stdbool.h>
#include <stdint.h>

#define PROGMAN_WIN30_EDITION_TAG          "win30"
#define PROGMAN_WIN30_APP_TITLE            "Program Manager"
#define PROGMAN_WIN30_MENU_COUNT           4   /* File Options Window Help */
#define PROGMAN_WIN30_DEFAULT_GROUP_COUNT  5
#define PROGMAN_WIN30_CAPTION_INTERIOR_PX  18
#define PROGMAN_WIN30_CAPTION_TOTAL_PX     19
#define PROGMAN_WIN30_BORDER_WIDTH_PX      3
#define PROGMAN_WIN30_CORNER_RADIUS_PX     0
#define PROGMAN_WIN30_ICON_SIZE_PX         32
#define PROGMAN_WIN30_ICON_CELL_W_PX       75
#define PROGMAN_WIN30_ICON_CELL_H_PX       64
#define PROGMAN_WIN30_ICON_LABEL_H_PX      16
#define PROGMAN_WIN30_ICON_MINI_GRID_ROWS  2
#define PROGMAN_WIN30_ICON_MINI_GRID_COLS  3
#define PROGMAN_WIN30_MIN_GROUP_W_PX       140
#define PROGMAN_WIN30_MIN_GROUP_H_PX       96
#define PROGMAN_WIN30_CASCADE_STEP_X_PX    22
#define PROGMAN_WIN30_CASCADE_STEP_Y_PX    22

/* Classic Windows 3.0 RGBA8 colors (0xRRGGBBAA) */
#define PROGMAN_WIN30_ACTIVE_TITLE_RGBA    0x000080FFu /* #000080 navy */
#define PROGMAN_WIN30_ACTIVE_TEXT_RGBA     0xFFFFFFFFu /* #FFFFFF white */
#define PROGMAN_WIN30_INACTIVE_TITLE_RGBA  0xFFFFFFFFu /* #FFFFFF white */
#define PROGMAN_WIN30_INACTIVE_TEXT_RGBA   0x000000FFu /* #000000 black */
#define PROGMAN_WIN30_MDI_CLIENT_BG_RGBA   0xFFFFFFFFu /* #FFFFFF workspace */
#define PROGMAN_WIN30_BORDER_FILL_RGBA     0xC0C0C0FFu /* #C0C0C0 silver */
#define PROGMAN_WIN30_OUTER_OUTLINE_RGBA   0x000000FFu /* #000000 black */

typedef struct ProgmanWin30Rect {
    int32_t x;
    int32_t y;
    int32_t width;
    int32_t height;
} ProgmanWin30Rect;

typedef enum ProgmanWin30GroupState {
    PROGMAN_WIN30_STATE_NORMAL = 0,
    PROGMAN_WIN30_STATE_MINIMIZED = 1,
    PROGMAN_WIN30_STATE_MAXIMIZED = 2
} ProgmanWin30GroupState;

typedef enum ProgmanWin30FileOp {
    PROGMAN_WIN30_FILE_NEW = 0,
    PROGMAN_WIN30_FILE_OPEN = 1,
    PROGMAN_WIN30_FILE_MOVE = 2,
    PROGMAN_WIN30_FILE_COPY = 3,
    PROGMAN_WIN30_FILE_DELETE = 4,
    PROGMAN_WIN30_FILE_PROPERTIES = 5,
    PROGMAN_WIN30_FILE_RUN = 6,
    PROGMAN_WIN30_FILE_EXIT = 7
} ProgmanWin30FileOp;

typedef struct ProgmanWin30Metrics {
    int32_t caption_interior_height;
    int32_t caption_total_height;
    int32_t border_width;
    int32_t corner_radius;
    int32_t icon_size;
    int32_t icon_cell_w;
    int32_t icon_cell_h;
    int32_t min_group_w;
    int32_t min_group_h;
    int32_t cascade_step_x;
    int32_t cascade_step_y;
    uint32_t active_title_rgba;
    uint32_t inactive_title_rgba;
    uint32_t mdi_client_bg_rgba;
    uint32_t border_fill_rgba;
    uint32_t outer_outline_rgba;
    bool flat_2d_icons;
    bool has_common_groups;
} ProgmanWin30Metrics;

typedef struct ProgmanWin30Item {
    uint32_t item_id;
    const char *title;
    const char *command_line;
    const char *working_dir;
    int32_t icon_index;
    int32_t x;
    int32_t y;
} ProgmanWin30Item;

typedef struct ProgmanWin30Group {
    uint32_t group_id;
    const char *title;
    ProgmanWin30Rect rect;
    ProgmanWin30Rect restore_rect;
    ProgmanWin30GroupState state;
    int32_t z_order;
    bool active;
    int32_t icon_slot; /* -1 when open */
    int32_t icon_x;
    int32_t icon_y;
} ProgmanWin30Group;

static inline int32_t progman_win30_min_i32(int32_t a, int32_t b) {
    return a < b ? a : b;
}

static inline int32_t progman_win30_max_i32(int32_t a, int32_t b) {
    return a > b ? a : b;
}

static inline int32_t progman_win30_clamp_i32(int32_t v, int32_t lo, int32_t hi) {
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

static inline ProgmanWin30Metrics progman_win30_default_metrics(void) {
    ProgmanWin30Metrics m;
    m.caption_interior_height = PROGMAN_WIN30_CAPTION_INTERIOR_PX;
    m.caption_total_height = PROGMAN_WIN30_CAPTION_TOTAL_PX;
    m.border_width = PROGMAN_WIN30_BORDER_WIDTH_PX;
    m.corner_radius = PROGMAN_WIN30_CORNER_RADIUS_PX;
    m.icon_size = PROGMAN_WIN30_ICON_SIZE_PX;
    m.icon_cell_w = PROGMAN_WIN30_ICON_CELL_W_PX;
    m.icon_cell_h = PROGMAN_WIN30_ICON_CELL_H_PX;
    m.min_group_w = PROGMAN_WIN30_MIN_GROUP_W_PX;
    m.min_group_h = PROGMAN_WIN30_MIN_GROUP_H_PX;
    m.cascade_step_x = PROGMAN_WIN30_CASCADE_STEP_X_PX;
    m.cascade_step_y = PROGMAN_WIN30_CASCADE_STEP_Y_PX;
    m.active_title_rgba = PROGMAN_WIN30_ACTIVE_TITLE_RGBA;
    m.inactive_title_rgba = PROGMAN_WIN30_INACTIVE_TITLE_RGBA;
    m.mdi_client_bg_rgba = PROGMAN_WIN30_MDI_CLIENT_BG_RGBA;
    m.border_fill_rgba = PROGMAN_WIN30_BORDER_FILL_RGBA;
    m.outer_outline_rgba = PROGMAN_WIN30_OUTER_OUTLINE_RGBA;
    m.flat_2d_icons = true;
    m.has_common_groups = false;
    return m;
}

/*
 * Clamps an MDI child group window rect inside the MDI client bounds
 * so dragging by the titlebar cannot lose the window outside the client area.
 */
static inline ProgmanWin30Rect progman_win30_clamp_to_mdi_client(
    ProgmanWin30Rect r,
    ProgmanWin30Rect client
) {
    int32_t w = progman_win30_max_i32(r.width, PROGMAN_WIN30_MIN_GROUP_W_PX);
    int32_t h = progman_win30_max_i32(r.height, PROGMAN_WIN30_MIN_GROUP_H_PX);
    if (w > client.width) {
        w = client.width;
    }
    if (h > client.height) {
        h = client.height;
    }
    int32_t max_x = client.x + client.width - w;
    int32_t max_y = client.y + client.height - h;
    ProgmanWin30Rect out;
    out.x = progman_win30_clamp_i32(r.x, client.x, max_x);
    out.y = progman_win30_clamp_i32(r.y, client.y, max_y);
    out.width = w;
    out.height = h;
    return out;
}

/*
 * Computes bottom-row parked group icon position inside the MDI client.
 */
static inline void progman_win30_compute_group_icon_pos(
    ProgmanWin30Rect client,
    int32_t slot_index,
    int32_t *out_x,
    int32_t *out_y
) {
    int32_t cols = client.width / PROGMAN_WIN30_ICON_CELL_W_PX;
    if (cols < 1) {
        cols = 1;
    }
    int32_t col = slot_index % cols;
    int32_t row = slot_index / cols;
    int32_t cell_x = client.x + col * PROGMAN_WIN30_ICON_CELL_W_PX;
    int32_t cell_y = (client.y + client.height) - (row + 1) * PROGMAN_WIN30_ICON_CELL_H_PX;
    if (cell_y < client.y) {
        cell_y = client.y;
    }
    *out_x = cell_x + (PROGMAN_WIN30_ICON_CELL_W_PX - PROGMAN_WIN30_ICON_SIZE_PX) / 2;
    *out_y = cell_y + 6;
}

/*
 * Window -> Cascade layout for open MDI child groups.
 */
static inline ProgmanWin30Rect progman_win30_compute_cascade_rect(
    ProgmanWin30Rect area,
    int32_t index
) {
    int32_t win_w = progman_win30_max_i32((area.width * 3) / 4, progman_win30_min_i32(area.width, PROGMAN_WIN30_MIN_GROUP_W_PX));
    int32_t win_h = progman_win30_max_i32((area.height * 3) / 4, progman_win30_min_i32(area.height, PROGMAN_WIN30_MIN_GROUP_H_PX));
    int32_t max_sx = (area.width - win_w) / PROGMAN_WIN30_CASCADE_STEP_X_PX;
    int32_t max_sy = (area.height - win_h) / PROGMAN_WIN30_CASCADE_STEP_Y_PX;
    int32_t max_steps = progman_win30_min_i32(max_sx, max_sy);
    int32_t cycle = (max_steps >= 1) ? (max_steps + 1) : 1;
    int32_t step = index % cycle;
    ProgmanWin30Rect r;
    r.x = area.x + step * PROGMAN_WIN30_CASCADE_STEP_X_PX;
    r.y = area.y + step * PROGMAN_WIN30_CASCADE_STEP_Y_PX;
    r.width = win_w;
    r.height = win_h;
    return r;
}

/*
 * Window -> Tile grid layout for open MDI child groups.
 */
static inline ProgmanWin30Rect progman_win30_compute_tile_rect(
    ProgmanWin30Rect area,
    int32_t index,
    int32_t count
) {
    if (count <= 1) {
        return area;
    }
    int32_t cols = 1;
    while (cols * cols < count) {
        cols++;
    }
    int32_t rows = (count + cols - 1) / cols;
    int32_t col = index % cols;
    int32_t row = index / cols;
    int32_t cell_w = area.width / cols;
    int32_t cell_h = area.height / rows;
    int32_t x0 = area.x + col * cell_w;
    int32_t y0 = area.y + row * cell_h;
    int32_t x1 = (col == cols - 1) ? (area.x + area.width) : (x0 + cell_w);
    int32_t y1 = (row == rows - 1) ? (area.y + area.height) : (y0 + cell_h);
    ProgmanWin30Rect r;
    r.x = x0;
    r.y = y0;
    r.width = x1 - x0;
    r.height = y1 - y0;
    return r;
}

typedef struct ProgmanWin30MinimizedIconLayout {
    uint32_t group_id;
    int32_t slot_index;
    ProgmanWin30Rect icon_rect;  /* Uniform 32x32 mini-window icon */
    ProgmanWin30Rect label_rect; /* Centered 75x16 label underneath */
    uint32_t mini_titlebar_rgba; /* #000080 blue mini-titlebar */
    int32_t mini_grid_rows;      /* 2 rows of tiny item squares */
    int32_t mini_grid_cols;      /* 3 cols of tiny item squares */
    bool selected;
} ProgmanWin30MinimizedIconLayout;

/*
 * Computes uniform bottom-row minimized group icon + centered label geometry.
 */
static inline ProgmanWin30MinimizedIconLayout progman_win30_compute_minimized_icon_layout(
    ProgmanWin30Rect client,
    uint32_t group_id,
    int32_t slot_index,
    bool selected
) {
    int32_t ix = 0;
    int32_t iy = 0;
    progman_win30_compute_group_icon_pos(client, slot_index, &ix, &iy);
    int32_t cell_x = ix - (PROGMAN_WIN30_ICON_CELL_W_PX - PROGMAN_WIN30_ICON_SIZE_PX) / 2;
    ProgmanWin30MinimizedIconLayout out;
    out.group_id = group_id;
    out.slot_index = slot_index;
    out.icon_rect.x = ix;
    out.icon_rect.y = iy;
    out.icon_rect.width = PROGMAN_WIN30_ICON_SIZE_PX;
    out.icon_rect.height = PROGMAN_WIN30_ICON_SIZE_PX;
    out.label_rect.x = cell_x;
    out.label_rect.y = iy + PROGMAN_WIN30_ICON_SIZE_PX + 4;
    out.label_rect.width = PROGMAN_WIN30_ICON_CELL_W_PX;
    out.label_rect.height = PROGMAN_WIN30_ICON_LABEL_H_PX;
    out.mini_titlebar_rgba = PROGMAN_WIN30_ACTIVE_TITLE_RGBA;
    out.mini_grid_rows = PROGMAN_WIN30_ICON_MINI_GRID_ROWS;
    out.mini_grid_cols = PROGMAN_WIN30_ICON_MINI_GRID_COLS;
    out.selected = selected;
    return out;
}

#endif /* PROGMAN_WIN30_C_REF_H */
