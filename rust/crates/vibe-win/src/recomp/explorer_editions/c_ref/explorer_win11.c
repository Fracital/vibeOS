/*
 * Windows 11 File Explorer (explorer.exe / Microsoft.UI.Xaml.Controls)
 * Structured C11 decomp reference for 1:1 Rust port in win11.rs.
 *
 * Models CabinetWClass / ShellTabWindowClass (Win11 22H2/23H2):
 * - Multi-tab Mica Alt titlebar (40px) with new/close/switch tabs
 * - Navigation bar (44px): Back, Forward, Up, Refresh, rounded breadcrumb pill, Search box
 * - Mica Command Bar (48px): New, Cut, Copy, Paste, Rename, Share, Delete, Sort, View
 * - Collapsible Navigation Pane (220px): Home, Gallery, Quick folders, This PC (Local Disk (C:) only)
 * - Details / Icons / Tiles views, column sort (Name/Date/Type/Size asc/desc), column resize
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define EXPLORER_WIN11_TAB_BAR_H 40
#define EXPLORER_WIN11_NAV_BAR_H 44
#define EXPLORER_WIN11_CMD_BAR_H 48
#define EXPLORER_WIN11_NAV_PANE_W 220
#define EXPLORER_WIN11_STATUS_BAR_H 26
#define EXPLORER_WIN11_CORNER_RADIUS_PX 8
#define EXPLORER_WIN11_MAX_TABS 16
#define EXPLORER_WIN11_MIN_COL_W 60
#define EXPLORER_WIN11_MAX_COL_W 640

typedef enum ExplorerWin11ViewMode {
    EXPLORER_WIN11_VIEW_DETAILS = 0,
    EXPLORER_WIN11_VIEW_LARGE_ICONS = 1,
    EXPLORER_WIN11_VIEW_MEDIUM_ICONS = 2,
    EXPLORER_WIN11_VIEW_TILES = 3,
    EXPLORER_WIN11_VIEW_LIST = 4,
    EXPLORER_WIN11_VIEW_COMPACT = 5
} ExplorerWin11ViewMode;

typedef enum ExplorerWin11SortColumn {
    EXPLORER_WIN11_SORT_NAME = 0,
    EXPLORER_WIN11_SORT_DATE_MODIFIED = 1,
    EXPLORER_WIN11_SORT_TYPE = 2,
    EXPLORER_WIN11_SORT_SIZE = 3
} ExplorerWin11SortColumn;

typedef enum ExplorerWin11CommandId {
    EXPLORER_WIN11_CMD_NEW_FOLDER = 1001,
    EXPLORER_WIN11_CMD_CUT = 1002,
    EXPLORER_WIN11_CMD_COPY = 1003,
    EXPLORER_WIN11_CMD_PASTE = 1004,
    EXPLORER_WIN11_CMD_RENAME = 1005,
    EXPLORER_WIN11_CMD_SHARE = 1006,
    EXPLORER_WIN11_CMD_DELETE = 1007,
    EXPLORER_WIN11_CMD_SORT = 1008,
    EXPLORER_WIN11_CMD_VIEW = 1009
} ExplorerWin11CommandId;

typedef struct ExplorerWin11Metrics {
    int32_t tab_bar_h;
    int32_t nav_bar_h;
    int32_t cmd_bar_h;
    int32_t nav_pane_w;
    int32_t status_bar_h;
    int32_t corner_radius_px;
    bool has_tabs;
    bool has_mica_command_bar;
    bool has_home_and_gallery;
    bool has_ribbon;
    bool has_classic_menubar;
} ExplorerWin11Metrics;

typedef struct ExplorerWin11Column {
    ExplorerWin11SortColumn kind;
    int32_t width_px;
} ExplorerWin11Column;

typedef struct ExplorerWin11Item {
    const char *name;
    const char *item_type;
    uint64_t size_bytes;
    uint64_t modified_epoch;
    bool is_folder;
} ExplorerWin11Item;

static inline ExplorerWin11Metrics explorer_win11_authentic_metrics(void) {
    ExplorerWin11Metrics m;
    m.tab_bar_h = EXPLORER_WIN11_TAB_BAR_H;
    m.nav_bar_h = EXPLORER_WIN11_NAV_BAR_H;
    m.cmd_bar_h = EXPLORER_WIN11_CMD_BAR_H;
    m.nav_pane_w = EXPLORER_WIN11_NAV_PANE_W;
    m.status_bar_h = EXPLORER_WIN11_STATUS_BAR_H;
    m.corner_radius_px = EXPLORER_WIN11_CORNER_RADIUS_PX;
    m.has_tabs = true;
    m.has_mica_command_bar = true;
    m.has_home_and_gallery = true;
    m.has_ribbon = false;
    m.has_classic_menubar = false;
    return m;
}

static inline int32_t explorer_win11_clamp_column_width(int32_t width_px) {
    if (width_px < EXPLORER_WIN11_MIN_COL_W) {
        return EXPLORER_WIN11_MIN_COL_W;
    }
    if (width_px > EXPLORER_WIN11_MAX_COL_W) {
        return EXPLORER_WIN11_MAX_COL_W;
    }
    return width_px;
}

static inline int explorer_win11_compare_items(
    const ExplorerWin11Item *a,
    const ExplorerWin11Item *b,
    ExplorerWin11SortColumn col,
    bool ascending
) {
    if (a->is_folder != b->is_folder) {
        return a->is_folder ? -1 : 1;
    }
    int cmp = 0;
    if (col == EXPLORER_WIN11_SORT_SIZE) {
        cmp = (a->size_bytes < b->size_bytes) ? -1 : (a->size_bytes > b->size_bytes ? 1 : 0);
    } else if (col == EXPLORER_WIN11_SORT_DATE_MODIFIED) {
        cmp = (a->modified_epoch < b->modified_epoch)
            ? -1
            : (a->modified_epoch > b->modified_epoch ? 1 : 0);
    } else {
        const char *sa = (col == EXPLORER_WIN11_SORT_TYPE) ? a->item_type : a->name;
        const char *sb = (col == EXPLORER_WIN11_SORT_TYPE) ? b->item_type : b->name;
        while (*sa && *sb && *sa == *sb) {
            sa++;
            sb++;
        }
        cmp = ((unsigned char)*sa < (unsigned char)*sb)
            ? -1
            : ((unsigned char)*sa > (unsigned char)*sb ? 1 : 0);
    }
    return ascending ? cmp : -cmp;
}

static inline size_t explorer_win11_next_active_tab_after_close(
    size_t active_idx,
    size_t closed_idx,
    size_t remaining_count
) {
    if (remaining_count == 0) {
        return 0;
    }
    if (closed_idx < active_idx) {
        return active_idx - 1;
    }
    if (active_idx >= remaining_count) {
        return remaining_count - 1;
    }
    return active_idx;
}
