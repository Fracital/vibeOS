/*
 * Windows 8.1 explorer.exe Reference Implementation (C11)
 *
 * Models authentic Windows 8.1 File Explorer:
 *   - Flat Metro Ribbon: File (#1979CA), Home, Share, View tabs + collapse/expand
 *   - "This PC" root with 6 special folders (Desktop, Documents, Downloads, Music,
 *     Pictures, Videos) and "Local Disk (C:)" only (zero fake D: drive)
 *   - Flat Metro Breadcrumb address bar + Back / Forward / Up + Search box
 *   - Collapsible Navigation Pane (Favorites, OneDrive, This PC, Network)
 *   - Details / Icons views with sortable and resizable columns
 */

#ifndef VIBEOS_EXPLORER_WIN81_C_REF_H
#define VIBEOS_EXPLORER_WIN81_C_REF_H

#include <stdbool.h>
#include <stdint.h>

#define EXPLORER_WIN81_CORNER_RADIUS_PX   0
#define EXPLORER_WIN81_RIBBON_TAB_H_PX    24
#define EXPLORER_WIN81_RIBBON_BODY_H_PX   92
#define EXPLORER_WIN81_ADDR_BAR_H_PX      30
#define EXPLORER_WIN81_NAV_PANE_W_PX      200
#define EXPLORER_WIN81_STATUS_BAR_H_PX    24
#define EXPLORER_WIN81_FILE_TAB_RGB       0x1979CAu
#define EXPLORER_WIN81_RIBBON_BG_RGB      0xF5F6F7u
#define EXPLORER_WIN81_MAX_HISTORY        64
#define EXPLORER_WIN81_MAX_COLUMNS        4

typedef enum ExplorerWin81RibbonTab {
    EXPLORER_WIN81_TAB_FILE = 0,
    EXPLORER_WIN81_TAB_HOME = 1,
    EXPLORER_WIN81_TAB_SHARE = 2,
    EXPLORER_WIN81_TAB_VIEW = 3
} ExplorerWin81RibbonTab;

typedef enum ExplorerWin81ViewMode {
    EXPLORER_WIN81_VIEW_DETAILS = 0,
    EXPLORER_WIN81_VIEW_LARGE_ICONS = 1,
    EXPLORER_WIN81_VIEW_MEDIUM_ICONS = 2,
    EXPLORER_WIN81_VIEW_LIST = 3,
    EXPLORER_WIN81_VIEW_TILES = 4
} ExplorerWin81ViewMode;

typedef enum ExplorerWin81SortCol {
    EXPLORER_WIN81_SORT_NAME = 0,
    EXPLORER_WIN81_SORT_DATE = 1,
    EXPLORER_WIN81_SORT_TYPE = 2,
    EXPLORER_WIN81_SORT_SIZE = 3
} ExplorerWin81SortCol;

typedef struct ExplorerWin81Column {
    ExplorerWin81SortCol col;
    const char *label;
    int32_t width_px;
    int32_t min_width_px;
} ExplorerWin81Column;

typedef struct ExplorerWin81State {
    ExplorerWin81RibbonTab active_tab;
    bool ribbon_collapsed;
    ExplorerWin81ViewMode view_mode;
    ExplorerWin81SortCol sort_col;
    bool sort_ascending;
    bool nav_pane_visible;
    int32_t nav_pane_width_px;
    ExplorerWin81Column columns[EXPLORER_WIN81_MAX_COLUMNS];
    uint32_t history_index;
    uint32_t history_len;
} ExplorerWin81State;

static inline void explorer_win81_init(ExplorerWin81State *st) {
    st->active_tab = EXPLORER_WIN81_TAB_HOME;
    st->ribbon_collapsed = false;
    st->view_mode = EXPLORER_WIN81_VIEW_DETAILS;
    st->sort_col = EXPLORER_WIN81_SORT_NAME;
    st->sort_ascending = true;
    st->nav_pane_visible = true;
    st->nav_pane_width_px = EXPLORER_WIN81_NAV_PANE_W_PX;
    st->columns[0] = (ExplorerWin81Column){ EXPLORER_WIN81_SORT_NAME, "Name", 220, 80 };
    st->columns[1] = (ExplorerWin81Column){ EXPLORER_WIN81_SORT_DATE, "Date modified", 140, 72 };
    st->columns[2] = (ExplorerWin81Column){ EXPLORER_WIN81_SORT_TYPE, "Type", 120, 64 };
    st->columns[3] = (ExplorerWin81Column){ EXPLORER_WIN81_SORT_SIZE, "Size", 90, 56 };
    st->history_index = 0;
    st->history_len = 1;
}

static inline void explorer_win81_click_column(ExplorerWin81State *st, ExplorerWin81SortCol col) {
    if (st->sort_col == col) {
        st->sort_ascending = !st->sort_ascending;
    } else {
        st->sort_col = col;
        st->sort_ascending = true;
    }
}

static inline int32_t explorer_win81_resize_column(
    ExplorerWin81State *st,
    ExplorerWin81SortCol col,
    int32_t new_width
) {
    uint32_t idx = (uint32_t)col;
    if (idx >= EXPLORER_WIN81_MAX_COLUMNS) return 0;
    int32_t clamped = new_width < st->columns[idx].min_width_px
        ? st->columns[idx].min_width_px
        : (new_width > 640 ? 640 : new_width);
    st->columns[idx].width_px = clamped;
    return clamped;
}

#endif /* VIBEOS_EXPLORER_WIN81_C_REF_H */
