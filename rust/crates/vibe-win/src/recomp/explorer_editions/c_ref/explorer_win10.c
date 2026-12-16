/*
 * Structured C11 decomp reference for Windows 10 explorer.exe
 * (10.0.19041 / 20H1-22H2 CabinetWClass / UIRibbonCommandBar / ShellTabWindowClass).
 *
 * Models:
 *   - Fluent Ribbon (File, Home, Share, View tabs + ribbon collapse/expand).
 *   - Quick Access + This PC (6 special folders: Desktop, Documents, Downloads,
 *     Music, Pictures, Videos + Local Disk (C:); zero fake D: drive).
 *   - Breadcrumb address bar (clickable segments + Back/Forward/Up + Instant Search).
 *   - Preview pane / Details pane toggles (mutually exclusive on Win10 View tab)
 *     and Navigation pane toggle.
 *   - Details / LargeIcons views, 4-column sort (Name, Date modified, Type, Size
 *     ascending/descending with folders grouped first), and column width resizing.
 *   - Collapsible Navigation Pane tree (Quick access, OneDrive, This PC,
 *     Local Disk (C:), Program Files, Users, Network).
 */

#ifndef EXPLORER_WIN10_C_REF_H
#define EXPLORER_WIN10_C_REF_H

#include <stdbool.h>
#include <stdint.h>

#define WIN10_EXPLORER_TAB_STRIP_H_PX        24
#define WIN10_EXPLORER_RIBBON_EXPANDED_H_PX  92
#define WIN10_EXPLORER_RIBBON_COLLAPSED_H_PX 0
#define WIN10_EXPLORER_NAV_BAR_H_PX          30
#define WIN10_EXPLORER_STATUS_BAR_H_PX       22
#define WIN10_EXPLORER_MIN_COL_WIDTH_PX      48
#define WIN10_EXPLORER_SIDE_PANE_W_PX        220
#define WIN10_EXPLORER_FILE_TAB_ACCENT_ARGB  0xFF0066B8u /* #0066B8 */

typedef enum Win10RibbonTab {
    WIN10_RIBBON_FILE = 0,
    WIN10_RIBBON_HOME = 1,
    WIN10_RIBBON_SHARE = 2,
    WIN10_RIBBON_VIEW = 3
} Win10RibbonTab;

typedef enum Win10ExplorerViewMode {
    WIN10_VIEW_DETAILS = 0,
    WIN10_VIEW_LARGE_ICONS = 1
} Win10ExplorerViewMode;

typedef enum Win10SortColumn {
    WIN10_SORT_NAME = 0,
    WIN10_SORT_DATE_MODIFIED = 1,
    WIN10_SORT_TYPE = 2,
    WIN10_SORT_SIZE = 3
} Win10SortColumn;

typedef enum Win10RightPane {
    WIN10_RIGHT_PANE_NONE = 0,
    WIN10_RIGHT_PANE_PREVIEW = 1,
    WIN10_RIGHT_PANE_DETAILS = 2
} Win10RightPane;

typedef struct Win10ExplorerLayout {
    int32_t tab_strip_h;
    int32_t ribbon_h;
    int32_t nav_bar_h;
    int32_t status_bar_h;
    int32_t nav_pane_w;
    int32_t right_pane_w;
    int32_t list_x;
    int32_t list_y;
    int32_t list_w;
    int32_t list_h;
} Win10ExplorerLayout;

static inline Win10ExplorerLayout win10_explorer_compute_layout(
    int32_t win_w,
    int32_t win_h,
    bool ribbon_collapsed,
    bool show_nav_pane,
    Win10RightPane right_pane
) {
    Win10ExplorerLayout l;
    l.tab_strip_h = WIN10_EXPLORER_TAB_STRIP_H_PX;
    l.ribbon_h = ribbon_collapsed
        ? WIN10_EXPLORER_RIBBON_COLLAPSED_H_PX
        : WIN10_EXPLORER_RIBBON_EXPANDED_H_PX;
    l.nav_bar_h = WIN10_EXPLORER_NAV_BAR_H_PX;
    l.status_bar_h = WIN10_EXPLORER_STATUS_BAR_H_PX;
    l.nav_pane_w = show_nav_pane ? ((win_w * 22) / 100) : 0;
    if (show_nav_pane) {
        if (l.nav_pane_w < 145) l.nav_pane_w = 145;
        if (l.nav_pane_w > 220) l.nav_pane_w = 220;
    }
    l.right_pane_w = (right_pane != WIN10_RIGHT_PANE_NONE && win_w >= 560)
        ? WIN10_EXPLORER_SIDE_PANE_W_PX
        : 0;
    l.list_x = l.nav_pane_w;
    l.list_y = l.tab_strip_h + l.ribbon_h + l.nav_bar_h;
    l.list_w = win_w - l.nav_pane_w - l.right_pane_w;
    if (l.list_w < 64) l.list_w = 64;
    l.list_h = win_h - l.list_y - l.status_bar_h;
    if (l.list_h < 40) l.list_h = 40;
    return l;
}

/*
 * Applies a column divider drag between col_idx and col_idx + 1 while keeping
 * both columns >= WIN10_EXPLORER_MIN_COL_WIDTH_PX and preserving total width.
 */
static inline void win10_explorer_drag_column(
    int32_t col_widths[4],
    int32_t col_idx,
    int32_t delta_px
) {
    if (col_idx < 0 || col_idx >= 3) return;
    int32_t pair_sum = col_widths[col_idx] + col_widths[col_idx + 1];
    int32_t min_w = WIN10_EXPLORER_MIN_COL_WIDTH_PX;
    if (pair_sum < min_w * 2) return;
    int32_t next_w = col_widths[col_idx] + delta_px;
    if (next_w < min_w) next_w = min_w;
    if (next_w > pair_sum - min_w) next_w = pair_sum - min_w;
    col_widths[col_idx] = next_w;
    col_widths[col_idx + 1] = pair_sum - next_w;
}

#endif /* EXPLORER_WIN10_C_REF_H */
