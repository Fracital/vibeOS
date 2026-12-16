/*
 * Windows 7 SP1 Windows Explorer (explorer.exe / explorerframe.dll, NT 6.1.7601)
 * Structured C11 decompilation reference for 1:1 Rust port (recomp/explorer_editions/win7.rs).
 *
 * Models:
 *   - explorerframe!CExplorerFrame::Layout (Aero Glass top toolbar, Command Bar,
 *     collapsible Navigation Pane, ShellView, and bottom Details Pane)
 *   - Circular Aero Glass Back/Forward buttons (28x28), Breadcrumb bar, Instant Search
 *   - Command Bar: Organize, Include in library, Share with, New folder, Change your view
 *   - Libraries (Documents, Music, Pictures, Videos) + Computer (Local Disk (C:) ONLY, no D:)
 *   - Details / Icons / List / Tiles views, column sort + resize, bottom Details pane
 */

#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include <string.h>

#define WIN7_EXP_MAX_PATH           260
#define WIN7_EXP_MAX_NAME           128
#define WIN7_EXP_MAX_ITEMS          128
#define WIN7_EXP_MAX_HISTORY        64
#define WIN7_EXP_MAX_NAV_NODES      32
#define WIN7_EXP_COLUMN_COUNT       4

/* Authentic Windows 7 Explorer layout metrics (96 DPI). */
#define WIN7_EXP_GLASS_TOOLBAR_H    38
#define WIN7_EXP_NAV_BTN_DIAMETER   28
#define WIN7_EXP_CMD_BAR_H          30
#define WIN7_EXP_NAV_PANE_W         196
#define WIN7_EXP_DETAILS_PANE_H     54
#define WIN7_EXP_COL_HEADER_H       24
#define WIN7_EXP_ROW_H              22
#define WIN7_EXP_MIN_COL_W          48

typedef struct win7_exp_rect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} win7_exp_rect_t;

typedef enum win7_exp_view_mode {
    WIN7_VIEW_DETAILS      = 0,
    WIN7_VIEW_LARGE_ICONS  = 1,
    WIN7_VIEW_MEDIUM_ICONS = 2,
    WIN7_VIEW_LIST         = 3,
    WIN7_VIEW_TILES        = 4
} win7_exp_view_mode_t;

typedef enum win7_exp_sort_column {
    WIN7_COL_NAME          = 0,
    WIN7_COL_DATE_MODIFIED = 1,
    WIN7_COL_TYPE          = 2,
    WIN7_COL_SIZE          = 3
} win7_exp_sort_column_t;

typedef enum win7_exp_cmd_bar_btn {
    WIN7_CMD_ORGANIZE           = 0,
    WIN7_CMD_INCLUDE_IN_LIBRARY = 1,
    WIN7_CMD_SHARE_WITH         = 2,
    WIN7_CMD_NEW_FOLDER         = 3,
    WIN7_CMD_CHANGE_VIEW        = 4
} win7_exp_cmd_bar_btn_t;

typedef enum win7_exp_library {
    WIN7_LIB_DOCUMENTS = 0,
    WIN7_LIB_MUSIC     = 1,
    WIN7_LIB_PICTURES  = 2,
    WIN7_LIB_VIDEOS    = 3
} win7_exp_library_t;

typedef enum win7_exp_share_target {
    WIN7_SHARE_NOBODY             = 0,
    WIN7_SHARE_HOMEGROUP_READ     = 1,
    WIN7_SHARE_HOMEGROUP_RW       = 2,
    WIN7_SHARE_SPECIFIC_PEOPLE    = 3
} win7_exp_share_target_t;

typedef struct win7_exp_layout {
    win7_exp_rect_t glass_toolbar;
    win7_exp_rect_t btn_back;
    win7_exp_rect_t btn_forward;
    win7_exp_rect_t breadcrumb_bar;
    win7_exp_rect_t search_box;
    win7_exp_rect_t command_bar;
    win7_exp_rect_t nav_pane;
    win7_exp_rect_t content_pane;
    win7_exp_rect_t details_pane;
} win7_exp_layout_t;

typedef struct win7_exp_nav_node {
    uint32_t id;
    uint32_t parent_id; /* 0 = root section */
    char label[WIN7_EXP_MAX_NAME];
    char target_path[WIN7_EXP_MAX_PATH];
    bool expanded;
    bool expandable;
} win7_exp_nav_node_t;

typedef struct win7_exp_item {
    char name[WIN7_EXP_MAX_NAME];
    char full_path[WIN7_EXP_MAX_PATH];
    char type_desc[64];
    bool is_dir;
    bool is_drive;
    uint64_t size_bytes;
    uint64_t free_bytes;
    uint64_t total_bytes;
    uint64_t modified_unix;
    bool selected;
} win7_exp_item_t;

typedef struct win7_exp_column {
    win7_exp_sort_column_t kind;
    char title[32];
    int32_t width_px;
} win7_exp_column_t;

typedef struct win7_explorer_state {
    char current_path[WIN7_EXP_MAX_PATH];
    char search_query[WIN7_EXP_MAX_NAME];
    char history[WIN7_EXP_MAX_HISTORY][WIN7_EXP_MAX_PATH];
    size_t history_len;
    size_t history_idx;
    win7_exp_view_mode_t view_mode;
    win7_exp_sort_column_t sort_column;
    bool sort_ascending;
    bool preview_pane_open;
    win7_exp_share_target_t last_share_target;
    win7_exp_column_t columns[WIN7_EXP_COLUMN_COUNT];
    win7_exp_nav_node_t nav_nodes[WIN7_EXP_MAX_NAV_NODES];
    size_t nav_count;
    win7_exp_item_t items[WIN7_EXP_MAX_ITEMS];
    size_t item_count;
} win7_explorer_state_t;

static inline int32_t win7_i32_max(int32_t a, int32_t b) { return a > b ? a : b; }
static inline int32_t win7_i32_min(int32_t a, int32_t b) { return a < b ? a : b; }

/*
 * Computes the Windows 7 ExplorerFrame client layout:
 *   - Top Aero Glass toolbar (circular Back/Forward, Breadcrumb bar, Instant Search)
 *   - Command Bar (Organize, Include in library, Share with, New folder, Change view)
 *   - Collapsible Navigation Pane on the left
 *   - ShellView content pane on the right
 *   - Bottom Details Pane (54px)
 */
static inline win7_exp_layout_t win7_explorer_compute_layout(int32_t width, int32_t height) {
    win7_exp_layout_t l;
    int32_t w = win7_i32_max(width, 320);
    int32_t h = win7_i32_max(height, 240);

    l.glass_toolbar.x = 0;
    l.glass_toolbar.y = 0;
    l.glass_toolbar.w = w;
    l.glass_toolbar.h = WIN7_EXP_GLASS_TOOLBAR_H;

    int32_t btn_y = (WIN7_EXP_GLASS_TOOLBAR_H - WIN7_EXP_NAV_BTN_DIAMETER) / 2;
    l.btn_back.x = 8;
    l.btn_back.y = btn_y;
    l.btn_back.w = WIN7_EXP_NAV_BTN_DIAMETER;
    l.btn_back.h = WIN7_EXP_NAV_BTN_DIAMETER;

    l.btn_forward.x = 8 + WIN7_EXP_NAV_BTN_DIAMETER + 4;
    l.btn_forward.y = btn_y;
    l.btn_forward.w = WIN7_EXP_NAV_BTN_DIAMETER;
    l.btn_forward.h = WIN7_EXP_NAV_BTN_DIAMETER;

    int32_t search_w = win7_i32_min(220, win7_i32_max(120, w / 4));
    int32_t bc_x = l.btn_forward.x + l.btn_forward.w + 10;
    int32_t bc_w = win7_i32_max(80, w - bc_x - search_w - 16);

    l.breadcrumb_bar.x = bc_x;
    l.breadcrumb_bar.y = 7;
    l.breadcrumb_bar.w = bc_w;
    l.breadcrumb_bar.h = 24;

    l.search_box.x = w - search_w - 8;
    l.search_box.y = 7;
    l.search_box.w = search_w;
    l.search_box.h = 24;

    l.command_bar.x = 0;
    l.command_bar.y = WIN7_EXP_GLASS_TOOLBAR_H;
    l.command_bar.w = w;
    l.command_bar.h = WIN7_EXP_CMD_BAR_H;

    int32_t body_y = WIN7_EXP_GLASS_TOOLBAR_H + WIN7_EXP_CMD_BAR_H;
    int32_t body_h = win7_i32_max(60, h - body_y - WIN7_EXP_DETAILS_PANE_H);
    int32_t nav_w = win7_i32_min(WIN7_EXP_NAV_PANE_W, w / 3);

    l.nav_pane.x = 0;
    l.nav_pane.y = body_y;
    l.nav_pane.w = nav_w;
    l.nav_pane.h = body_h;

    l.content_pane.x = nav_w;
    l.content_pane.y = body_y;
    l.content_pane.w = win7_i32_max(100, w - nav_w);
    l.content_pane.h = body_h;

    l.details_pane.x = 0;
    l.details_pane.y = body_y + body_h;
    l.details_pane.w = w;
    l.details_pane.h = WIN7_EXP_DETAILS_PANE_H;

    return l;
}

static inline void win7_explorer_resize_column(
    win7_explorer_state_t *st,
    win7_exp_sort_column_t col,
    int32_t new_width
) {
    size_t idx = (size_t)col;
    if (idx >= WIN7_EXP_COLUMN_COUNT) return;
    st->columns[idx].width_px = win7_i32_max(WIN7_EXP_MIN_COL_W, new_width);
}

static inline bool win7_explorer_can_go_back(const win7_explorer_state_t *st) {
    return st->history_idx > 0;
}

static inline bool win7_explorer_can_go_forward(const win7_explorer_state_t *st) {
    return st->history_len > 0 && st->history_idx + 1 < st->history_len;
}
