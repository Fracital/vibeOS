/*
 * Structured C11 decomp reference for Windows NT 3.51 progman.exe
 * (3.51.1057 32-bit MDI Program Manager, NewShell-ready build).
 *
 * Models authentic Windows NT 3.51 PROGMAN.EXE architecture:
 *   - 32-bit MDI client frame with multiple independent draggable/resizable
 *     program group child windows:
 *       * Main (Personal)
 *       * Accessories (Personal)
 *       * Administrative Tools (Common)
 *       * Games (Personal)
 *       * StartUp (Personal)
 *       * Network Administration (Common)
 *   - Common vs Personal group separation (NT security-backed shared groups
 *     marked with a distinct Common group icon badge).
 *   - NT 3.51 chrome metrics: 18px caption bar, 3px resizable MDI child border,
 *     18x18 caption controls, 3D NewShell-ready raised bevels, #000080 active
 *     and #808080 inactive caption colors.
 *   - Full MDI window management: multi-group dragging, resizing, z-order
 *     focus, minimize-to-icon parking at the bottom of the MDI client,
 *     restore, maximize, Window -> Cascade / Tile / Arrange Icons, and
 *     File -> Logoff / Shutdown.
 */

#ifndef PROGMAN_NT351_C_REF_H
#define PROGMAN_NT351_C_REF_H

#include <stdbool.h>
#include <stdint.h>

/* Windows NT 3.51 Program Manager chrome & MDI metrics */
#define PROGMAN_NT351_CAPTION_HEIGHT_PX        18
#define PROGMAN_NT351_MENU_BAR_HEIGHT_PX       19
#define PROGMAN_NT351_MDI_BORDER_PX            3
#define PROGMAN_NT351_CAPTION_BTN_SIZE_PX      18
#define PROGMAN_NT351_MIN_GROUP_WIDTH_PX       140
#define PROGMAN_NT351_MIN_GROUP_HEIGHT_PX      100
#define PROGMAN_NT351_ICON_CELL_WIDTH_PX       75
#define PROGMAN_NT351_ICON_CELL_HEIGHT_PX      64
#define PROGMAN_NT351_MINIMIZED_ICON_TILE_PX   32
#define PROGMAN_NT351_MINIMIZED_ICON_W_PX      75
#define PROGMAN_NT351_MINIMIZED_ICON_H_PX      56
#define PROGMAN_NT351_MINIMIZED_LABEL_H_PX     16
#define PROGMAN_NT351_MINIMIZED_LABEL_GAP_PX   4
#define PROGMAN_NT351_CASCADE_STEP_X_PX        22
#define PROGMAN_NT351_CASCADE_STEP_Y_PX        22

/* NT 3.51 NewShell-ready classic palette (BGRA) */
#define PROGMAN_NT351_ACTIVE_CAPTION_BGRA      0xFF800000u /* #000080 */
#define PROGMAN_NT351_INACTIVE_CAPTION_BGRA    0xFF808080u /* #808080 */
#define PROGMAN_NT351_MDI_WORKSPACE_BGRA       0xFFC0C0C0u /* #C0C0C0 */
#define PROGMAN_NT351_GROUP_CLIENT_BGRA        0xFFFFFFFFu /* #FFFFFF */
#define PROGMAN_NT351_COMMON_BADGE_BGRA        0xFF808000u /* Teal NT Common badge */

/* NT 3.51 Program Manager menu command IDs (matching progman.h) */
#define IDM_NEW            101
#define IDM_OPEN           102
#define IDM_MOVE           103
#define IDM_COPY           104
#define IDM_DELETE         105
#define IDM_PROPS          106
#define IDM_RUN            107
#define IDM_EXIT           108
#define IDM_SHUTDOWN       111
#define IDM_LOGOFF         112
#define IDM_CASCADE        401
#define IDM_TILE           402
#define IDM_ARRANGEICONS   403

typedef struct ProgmanNt351Rect {
    int32_t x;
    int32_t y;
    int32_t width;
    int32_t height;
} ProgmanNt351Rect;

typedef enum ProgmanNt351GroupScope {
    PROGMAN_NT351_SCOPE_PERSONAL = 0,
    PROGMAN_NT351_SCOPE_COMMON = 1
} ProgmanNt351GroupScope;

typedef enum ProgmanNt351WindowState {
    PROGMAN_NT351_STATE_NORMAL = 0,
    PROGMAN_NT351_STATE_MINIMIZED = 1,
    PROGMAN_NT351_STATE_MAXIMIZED = 2
} ProgmanNt351WindowState;

typedef enum ProgmanNt351SessionAction {
    PROGMAN_NT351_SESSION_ACTIVE = 0,
    PROGMAN_NT351_SESSION_LOGOFF_REQUESTED = 1,
    PROGMAN_NT351_SESSION_SHUTDOWN_REQUESTED = 2
} ProgmanNt351SessionAction;

typedef struct ProgmanNt351Metrics {
    int32_t caption_height;
    int32_t menu_bar_height;
    int32_t mdi_border_width;
    int32_t caption_btn_size;
    int32_t min_group_width;
    int32_t min_group_height;
    int32_t icon_cell_width;
    int32_t icon_cell_height;
    int32_t cascade_step_x;
    int32_t cascade_step_y;
    uint32_t active_caption_bgra;
    uint32_t inactive_caption_bgra;
    uint32_t workspace_bgra;
    uint32_t common_badge_bgra;
    bool newshell_3d_bevels;
} ProgmanNt351Metrics;

typedef struct ProgmanNt351GroupGeom {
    uint32_t group_id;
    ProgmanNt351GroupScope scope;
    ProgmanNt351WindowState state;
    ProgmanNt351Rect rect;
    ProgmanNt351Rect restore_rect;
    int32_t icon_x;
    int32_t icon_y;
    int32_t z_order;
    bool active;
} ProgmanNt351GroupGeom;

static inline ProgmanNt351Metrics progman_nt351_default_metrics(void) {
    ProgmanNt351Metrics m;
    m.caption_height = PROGMAN_NT351_CAPTION_HEIGHT_PX;
    m.menu_bar_height = PROGMAN_NT351_MENU_BAR_HEIGHT_PX;
    m.mdi_border_width = PROGMAN_NT351_MDI_BORDER_PX;
    m.caption_btn_size = PROGMAN_NT351_CAPTION_BTN_SIZE_PX;
    m.min_group_width = PROGMAN_NT351_MIN_GROUP_WIDTH_PX;
    m.min_group_height = PROGMAN_NT351_MIN_GROUP_HEIGHT_PX;
    m.icon_cell_width = PROGMAN_NT351_ICON_CELL_WIDTH_PX;
    m.icon_cell_height = PROGMAN_NT351_ICON_CELL_HEIGHT_PX;
    m.cascade_step_x = PROGMAN_NT351_CASCADE_STEP_X_PX;
    m.cascade_step_y = PROGMAN_NT351_CASCADE_STEP_Y_PX;
    m.active_caption_bgra = PROGMAN_NT351_ACTIVE_CAPTION_BGRA;
    m.inactive_caption_bgra = PROGMAN_NT351_INACTIVE_CAPTION_BGRA;
    m.workspace_bgra = PROGMAN_NT351_MDI_WORKSPACE_BGRA;
    m.common_badge_bgra = PROGMAN_NT351_COMMON_BADGE_BGRA;
    m.newshell_3d_bevels = true;
    return m;
}

/*
 * Clamps a dragged MDI group position so its titlebar remains reachable
 * inside the MDI client workspace.
 */
static inline ProgmanNt351Rect progman_nt351_clamp_drag_rect(
    ProgmanNt351Rect candidate,
    ProgmanNt351Rect client
) {
    ProgmanNt351Rect out = candidate;
    if (out.width < PROGMAN_NT351_MIN_GROUP_WIDTH_PX) {
        out.width = PROGMAN_NT351_MIN_GROUP_WIDTH_PX;
    }
    if (out.height < PROGMAN_NT351_MIN_GROUP_HEIGHT_PX) {
        out.height = PROGMAN_NT351_MIN_GROUP_HEIGHT_PX;
    }
    int32_t min_x = client.x - out.width + 48;
    int32_t max_x = client.x + client.width - 48;
    int32_t min_y = client.y;
    int32_t max_y = client.y + client.height - PROGMAN_NT351_CAPTION_HEIGHT_PX;
    if (max_y < min_y) max_y = min_y;

    if (out.x < min_x) out.x = min_x;
    if (out.x > max_x) out.x = max_x;
    if (out.y < min_y) out.y = min_y;
    if (out.y > max_y) out.y = max_y;
    return out;
}

/*
 * Computes the MDI Window -> Cascade rectangle for the idx-th non-minimized
 * group window.
 */
static inline ProgmanNt351Rect progman_nt351_cascade_rect(
    ProgmanNt351Rect client,
    uint32_t idx
) {
    int32_t w = (client.width * 3) / 5;
    int32_t h = (client.height * 3) / 5;
    if (w < PROGMAN_NT351_MIN_GROUP_WIDTH_PX) w = PROGMAN_NT351_MIN_GROUP_WIDTH_PX;
    if (h < PROGMAN_NT351_MIN_GROUP_HEIGHT_PX) h = PROGMAN_NT351_MIN_GROUP_HEIGHT_PX;

    ProgmanNt351Rect r;
    r.x = client.x + (int32_t)idx * PROGMAN_NT351_CASCADE_STEP_X_PX;
    r.y = client.y + (int32_t)idx * PROGMAN_NT351_CASCADE_STEP_Y_PX;
    r.width = w;
    r.height = h;
    return progman_nt351_clamp_drag_rect(r, client);
}

/*
 * Computes the MDI Window -> Tile grid rectangle for the idx-th group out of
 * total visible non-minimized groups.
 */
static inline ProgmanNt351Rect progman_nt351_tile_rect(
    ProgmanNt351Rect client,
    uint32_t idx,
    uint32_t total
) {
    if (total == 0) {
        return client;
    }
    uint32_t cols = 1;
    while (cols * cols < total) {
        cols++;
    }
    uint32_t rows = (total + cols - 1) / cols;
    uint32_t col = idx % cols;
    uint32_t row = idx / cols;

    int32_t cell_w = client.width / (int32_t)cols;
    int32_t cell_h = client.height / (int32_t)rows;
    int32_t x = client.x + (int32_t)col * cell_w;
    int32_t y = client.y + (int32_t)row * cell_h;
    int32_t w = (col + 1 == cols) ? (client.x + client.width - x) : cell_w;
    int32_t h = (row + 1 == rows) ? (client.y + client.height - y) : cell_h;

    ProgmanNt351Rect r;
    r.x = x;
    r.y = y;
    r.width = w;
    r.height = h;
    return r;
}

typedef struct ProgmanNt351MinimizedIconLayout {
    uint32_t group_id;
    ProgmanNt351Rect cell_rect;  /* Uniform 75px horizontal spacing, bottom-aligned */
    ProgmanNt351Rect tile_rect;  /* Uniform 32x32 classic mini-window icon tile */
    ProgmanNt351Rect label_rect; /* Centered label strip underneath tile */
    bool has_common_badge;
    bool selected;
} ProgmanNt351MinimizedIconLayout;

/*
 * Computes uniform minimized MDI group icon geometry along the bottom of the
 * MDI client workspace (32x32 icon tile, 75px horizontal spacing, wrapping
 * cleanly upward on narrow MDI clients).
 */
static inline ProgmanNt351MinimizedIconLayout progman_nt351_minimized_icon_layout(
    ProgmanNt351Rect client,
    uint32_t group_id,
    uint32_t slot_index,
    bool has_common_badge,
    bool selected
) {
    int32_t per_row = client.width / PROGMAN_NT351_MINIMIZED_ICON_W_PX;
    if (per_row < 1) per_row = 1;
    int32_t col = (int32_t)slot_index % per_row;
    int32_t row = (int32_t)slot_index / per_row;
    int32_t cell_x = client.x + col * PROGMAN_NT351_MINIMIZED_ICON_W_PX;
    int32_t cell_y = client.y + client.height - (row + 1) * PROGMAN_NT351_MINIMIZED_ICON_H_PX;

    int32_t tile_x = cell_x + (PROGMAN_NT351_MINIMIZED_ICON_W_PX - PROGMAN_NT351_MINIMIZED_ICON_TILE_PX) / 2;
    int32_t tile_y = cell_y + 2;

    ProgmanNt351MinimizedIconLayout layout;
    layout.group_id = group_id;
    layout.cell_rect.x = cell_x;
    layout.cell_rect.y = cell_y;
    layout.cell_rect.width = PROGMAN_NT351_MINIMIZED_ICON_W_PX;
    layout.cell_rect.height = PROGMAN_NT351_MINIMIZED_ICON_H_PX;

    layout.tile_rect.x = tile_x;
    layout.tile_rect.y = tile_y;
    layout.tile_rect.width = PROGMAN_NT351_MINIMIZED_ICON_TILE_PX;
    layout.tile_rect.height = PROGMAN_NT351_MINIMIZED_ICON_TILE_PX;

    layout.label_rect.x = cell_x + 2;
    layout.label_rect.y = tile_y + PROGMAN_NT351_MINIMIZED_ICON_TILE_PX + PROGMAN_NT351_MINIMIZED_LABEL_GAP_PX;
    layout.label_rect.width = PROGMAN_NT351_MINIMIZED_ICON_W_PX - 4;
    layout.label_rect.height = PROGMAN_NT351_MINIMIZED_LABEL_H_PX;

    layout.has_common_badge = has_common_badge;
    layout.selected = selected;
    return layout;
}

/*
 * Computes minimized MDI group icon parking coordinates along the bottom row
 * of the MDI client workspace.
 */
static inline void progman_nt351_minimized_icon_pos(
    ProgmanNt351Rect client,
    uint32_t slot_index,
    int32_t *out_x,
    int32_t *out_y
) {
    ProgmanNt351MinimizedIconLayout layout =
        progman_nt351_minimized_icon_layout(client, 0, slot_index, false, false);
    if (out_x) {
        *out_x = layout.cell_rect.x;
    }
    if (out_y) {
        *out_y = layout.cell_rect.y;
    }
}

#endif /* PROGMAN_NT351_C_REF_H */
