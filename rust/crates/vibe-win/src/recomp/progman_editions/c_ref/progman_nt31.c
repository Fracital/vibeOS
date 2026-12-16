/*
 * Structured C11 decomp reference for Windows NT 3.1 PROGMAN.EXE
 * (32-bit Windows NT 3.1 Build 528 MDI Program Manager).
 *
 * Models:
 *   - 32-bit MDI Program Manager frame and child group metrics: 18px classic
 *     caption bar, 3px resizable MDI child border, 19px menu bar (File,
 *     Options, Window, Help), solid #000080 active caption, #C0C0C0 MDI
 *     workspace.
 *   - Windows NT 3.1 Common vs Personal program groups (Main, Accessories,
 *     Administrative Tools, Games, StartUp) with distinct Common-group icon
 *     badge.
 *   - Multi-group MDI dragging, resizing, z-order focus, minimize-to-icon
 *     parking along the bottom of the MDI client area, restore, and maximize.
 *   - Window -> Cascade, Window -> Tile, Window -> Arrange Icons, and
 *     File -> Logoff / File -> Shutdown session actions.
 */

#ifndef PROGMAN_NT31_C_REF_H
#define PROGMAN_NT31_C_REF_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Authentic Windows NT 3.1 PROGMAN.EXE metrics */
#define PROGMAN_NT31_CAPTION_HEIGHT_PX      18
#define PROGMAN_NT31_BORDER_WIDTH_PX        3
#define PROGMAN_NT31_MENUBAR_HEIGHT_PX      19
#define PROGMAN_NT31_CASCADE_STEP_PX        21  /* caption 18 + border 3 */
#define PROGMAN_NT31_MIN_GROUP_WIDTH_PX     120
#define PROGMAN_NT31_MIN_GROUP_HEIGHT_PX    80
#define PROGMAN_NT31_ICON_CELL_WIDTH_PX     75
#define PROGMAN_NT31_ICON_CELL_HEIGHT_PX    64
#define PROGMAN_NT31_MINIMIZED_ICON_TILE_PX 32  /* uniform 32x32 mini-window tile */
#define PROGMAN_NT31_MINIMIZED_ICON_W_PX    75  /* uniform 75px horizontal spacing */
#define PROGMAN_NT31_MINIMIZED_ICON_H_PX    64  /* uniform bottom row cell height */
#define PROGMAN_NT31_MINIMIZED_LABEL_H_PX   18  /* centered label underneath */
#define PROGMAN_NT31_MINI_GRID_ROWS         2
#define PROGMAN_NT31_MINI_GRID_COLS         3

/* Classic Windows NT 3.1 palette (0xAABBGGRR) */
#define PROGMAN_NT31_ACTIVE_CAPTION_BGRA    0xFF800000u /* #000080 */
#define PROGMAN_NT31_INACTIVE_CAPTION_BGRA  0xFFFFFFFFu /* #FFFFFF */
#define PROGMAN_NT31_MDI_WORKSPACE_BGRA     0xFFC0C0C0u /* #C0C0C0 */
#define PROGMAN_NT31_GROUP_BG_BGRA          0xFFFFFFFFu /* #FFFFFF */
#define PROGMAN_NT31_COMMON_BADGE_BGRA      0xFF808000u /* #008080 teal badge */
#define PROGMAN_NT31_PERSONAL_BADGE_BGRA    0xFF800000u /* #000080 navy badge */

typedef enum ProgmanNt31GroupScope {
    PROGMAN_NT31_SCOPE_PERSONAL = 0,
    PROGMAN_NT31_SCOPE_COMMON = 1
} ProgmanNt31GroupScope;

typedef enum ProgmanNt31GroupState {
    PROGMAN_NT31_STATE_NORMAL = 0,
    PROGMAN_NT31_STATE_MINIMIZED = 1,
    PROGMAN_NT31_STATE_MAXIMIZED = 2
} ProgmanNt31GroupState;

typedef enum ProgmanNt31SessionAction {
    PROGMAN_NT31_SESSION_NONE = 0,
    PROGMAN_NT31_SESSION_LOGOFF = 1,
    PROGMAN_NT31_SESSION_SHUTDOWN = 2
} ProgmanNt31SessionAction;

typedef struct ProgmanNt31Rect {
    int32_t x;
    int32_t y;
    int32_t width;
    int32_t height;
} ProgmanNt31Rect;

typedef struct ProgmanNt31Metrics {
    int32_t caption_height;
    int32_t border_width;
    int32_t menubar_height;
    int32_t cascade_step;
    int32_t min_group_width;
    int32_t min_group_height;
    int32_t icon_cell_width;
    int32_t icon_cell_height;
    uint32_t active_caption_bgra;
    uint32_t inactive_caption_bgra;
    uint32_t mdi_workspace_bgra;
    uint32_t common_badge_bgra;
    uint32_t personal_badge_bgra;
} ProgmanNt31Metrics;

typedef struct ProgmanNt31Group {
    uint32_t group_id;
    ProgmanNt31GroupScope scope;
    ProgmanNt31GroupState state;
    ProgmanNt31Rect rect;
    ProgmanNt31Rect restore_rect;
    int32_t icon_x;
    int32_t icon_y;
    int32_t z_order;
    bool active;
    bool has_common_badge;
} ProgmanNt31Group;

static inline int32_t progman_nt31_isqrt(int32_t n) {
    if (n <= 0) return 0;
    int32_t r = 1;
    while ((r + 1) * (r + 1) <= n) {
        r++;
    }
    return r;
}

static inline ProgmanNt31Metrics progman_nt31_default_metrics(void) {
    ProgmanNt31Metrics m;
    m.caption_height = PROGMAN_NT31_CAPTION_HEIGHT_PX;
    m.border_width = PROGMAN_NT31_BORDER_WIDTH_PX;
    m.menubar_height = PROGMAN_NT31_MENUBAR_HEIGHT_PX;
    m.cascade_step = PROGMAN_NT31_CASCADE_STEP_PX;
    m.min_group_width = PROGMAN_NT31_MIN_GROUP_WIDTH_PX;
    m.min_group_height = PROGMAN_NT31_MIN_GROUP_HEIGHT_PX;
    m.icon_cell_width = PROGMAN_NT31_ICON_CELL_WIDTH_PX;
    m.icon_cell_height = PROGMAN_NT31_ICON_CELL_HEIGHT_PX;
    m.active_caption_bgra = PROGMAN_NT31_ACTIVE_CAPTION_BGRA;
    m.inactive_caption_bgra = PROGMAN_NT31_INACTIVE_CAPTION_BGRA;
    m.mdi_workspace_bgra = PROGMAN_NT31_MDI_WORKSPACE_BGRA;
    m.common_badge_bgra = PROGMAN_NT31_COMMON_BADGE_BGRA;
    m.personal_badge_bgra = PROGMAN_NT31_PERSONAL_BADGE_BGRA;
    return m;
}

/*
 * Clamps a dragged MDI group rectangle so its titlebar stays reachable inside
 * the MDI client workspace.
 */
static inline ProgmanNt31Rect progman_nt31_clamp_drag_rect(
    ProgmanNt31Rect proposed,
    ProgmanNt31Rect client_area
) {
    int32_t min_x = client_area.x;
    int32_t min_y = client_area.y;
    int32_t max_x = client_area.x + client_area.width - PROGMAN_NT31_MIN_GROUP_WIDTH_PX / 2;
    int32_t max_y = client_area.y + client_area.height - PROGMAN_NT31_CAPTION_HEIGHT_PX;
    if (max_x < min_x) max_x = min_x;
    if (max_y < min_y) max_y = min_y;

    ProgmanNt31Rect out = proposed;
    if (out.x < min_x) out.x = min_x;
    if (out.x > max_x) out.x = max_x;
    if (out.y < min_y) out.y = min_y;
    if (out.y > max_y) out.y = max_y;
    return out;
}

/*
 * Window -> Cascade: cascades all non-minimized MDI groups diagonally by 21px.
 */
static inline size_t progman_nt31_cascade_groups(
    ProgmanNt31Group *groups,
    size_t count,
    ProgmanNt31Rect client_area
) {
    int32_t step = PROGMAN_NT31_CASCADE_STEP_PX;
    int32_t base_w = (client_area.width * 3) / 4;
    int32_t base_h = (client_area.height * 3) / 4;
    if (base_w < PROGMAN_NT31_MIN_GROUP_WIDTH_PX) base_w = PROGMAN_NT31_MIN_GROUP_WIDTH_PX;
    if (base_h < PROGMAN_NT31_MIN_GROUP_HEIGHT_PX) base_h = PROGMAN_NT31_MIN_GROUP_HEIGHT_PX;

    int32_t max_x = (client_area.width - base_w) / step;
    int32_t max_y = (client_area.height - base_h) / step;
    int32_t max_slots = max_x < max_y ? max_x : max_y;
    if (max_slots < 1) max_slots = 1;

    size_t placed = 0;
    int32_t slot = 0;
    for (size_t i = 0; i < count; i++) {
        if (groups[i].state == PROGMAN_NT31_STATE_MINIMIZED) {
            continue;
        }
        int32_t off = (slot % (max_slots + 1)) * step;
        groups[i].state = PROGMAN_NT31_STATE_NORMAL;
        groups[i].rect.x = client_area.x + off;
        groups[i].rect.y = client_area.y + off;
        groups[i].rect.width = base_w;
        groups[i].rect.height = base_h;
        groups[i].restore_rect = groups[i].rect;
        groups[i].z_order = (int32_t)placed + 1;
        slot++;
        placed++;
    }
    return placed;
}

/*
 * Window -> Tile: tiles all non-minimized MDI groups across the MDI client area.
 */
static inline size_t progman_nt31_tile_groups(
    ProgmanNt31Group *groups,
    size_t count,
    ProgmanNt31Rect client_area
) {
    size_t eligible = 0;
    for (size_t i = 0; i < count; i++) {
        if (groups[i].state != PROGMAN_NT31_STATE_MINIMIZED) {
            eligible++;
        }
    }
    if (eligible == 0) return 0;

    int32_t n = (int32_t)eligible;
    int32_t rows = progman_nt31_isqrt(n);
    if (rows < 1) rows = 1;
    int32_t base_cols = n / rows;
    int32_t extra = n % rows;

    size_t idx = 0;
    size_t placed = 0;
    int32_t cur_y = client_area.y;
    for (int32_t r = 0; r < rows; r++) {
        int32_t row_h = (r == rows - 1)
            ? (client_area.y + client_area.height - cur_y)
            : (client_area.height / rows);
        int32_t cols = base_cols + (r >= rows - extra ? 1 : 0);
        int32_t cur_x = client_area.x;
        for (int32_t c = 0; c < cols; c++) {
            while (idx < count && groups[idx].state == PROGMAN_NT31_STATE_MINIMIZED) {
                idx++;
            }
            if (idx >= count) break;
            int32_t col_w = (c == cols - 1)
                ? (client_area.x + client_area.width - cur_x)
                : (client_area.width / cols);
            groups[idx].state = PROGMAN_NT31_STATE_NORMAL;
            groups[idx].rect.x = cur_x;
            groups[idx].rect.y = cur_y;
            groups[idx].rect.width = col_w;
            groups[idx].rect.height = row_h;
            groups[idx].restore_rect = groups[idx].rect;
            cur_x += col_w;
            idx++;
            placed++;
        }
        cur_y += row_h;
    }
    return placed;
}

/*
 * Parks minimized MDI group icons cleanly along the bottom of the MDI client
 * area (Window -> Arrange Icons).
 */
static inline size_t progman_nt31_arrange_minimized_icons(
    ProgmanNt31Group *groups,
    size_t count,
    ProgmanNt31Rect client_area
) {
    int32_t per_row = client_area.width / PROGMAN_NT31_MINIMIZED_ICON_W_PX;
    if (per_row < 1) per_row = 1;
    size_t parked = 0;
    for (size_t i = 0; i < count; i++) {
        if (groups[i].state != PROGMAN_NT31_STATE_MINIMIZED) {
            continue;
        }
        int32_t col = (int32_t)parked % per_row;
        int32_t row = (int32_t)parked / per_row;
        groups[i].icon_x = client_area.x + col * PROGMAN_NT31_MINIMIZED_ICON_W_PX;
        groups[i].icon_y = client_area.y + client_area.height
            - (row + 1) * PROGMAN_NT31_MINIMIZED_ICON_H_PX;
        parked++;
    }
    return parked;
}

typedef struct ProgmanNt31MinimizedIconLayout {
    uint32_t group_id;
    ProgmanNt31Rect cell_rect;
    ProgmanNt31Rect icon_tile_rect; /* 32x32 centered in 75px cell */
    ProgmanNt31Rect label_rect;     /* centered label underneath */
    bool has_common_badge;
    bool selected;
} ProgmanNt31MinimizedIconLayout;

static inline ProgmanNt31MinimizedIconLayout progman_nt31_minimized_icon_layout(
    const ProgmanNt31Group *g
) {
    ProgmanNt31MinimizedIconLayout l;
    l.group_id = g->group_id;
    l.cell_rect.x = g->icon_x;
    l.cell_rect.y = g->icon_y;
    l.cell_rect.width = PROGMAN_NT31_MINIMIZED_ICON_W_PX;
    l.cell_rect.height = PROGMAN_NT31_MINIMIZED_ICON_H_PX;

    int32_t tile_off_x = (PROGMAN_NT31_MINIMIZED_ICON_W_PX - PROGMAN_NT31_MINIMIZED_ICON_TILE_PX) / 2;
    l.icon_tile_rect.x = g->icon_x + tile_off_x;
    l.icon_tile_rect.y = g->icon_y + 4;
    l.icon_tile_rect.width = PROGMAN_NT31_MINIMIZED_ICON_TILE_PX;
    l.icon_tile_rect.height = PROGMAN_NT31_MINIMIZED_ICON_TILE_PX;

    l.label_rect.x = g->icon_x + 2;
    l.label_rect.y = l.icon_tile_rect.y + PROGMAN_NT31_MINIMIZED_ICON_TILE_PX + 4;
    l.label_rect.width = PROGMAN_NT31_MINIMIZED_ICON_W_PX - 4;
    l.label_rect.height = PROGMAN_NT31_MINIMIZED_LABEL_H_PX;

    l.has_common_badge = g->has_common_badge;
    l.selected = g->active;
    return l;
}

#endif /* PROGMAN_NT31_C_REF_H */
