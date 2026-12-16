/*
 * Structured C11 decomp reference for Windows 95 / Windows NT 4.0
 * explorer.exe (4.00.950 / 4.00.1381 Shell Namespace & Exploring Window).
 *
 * Authentic era fidelity (pre-IE4 Shell Update / pre-Active Desktop):
 *   - Classic 3D menu bar: File, Edit, View, Tools, Help.
 *   - Single-row classic icon toolbar with a root/drive dropdown combobox
 *     ("Go to a different folder"), Up One Level, Cut/Copy/Paste, Undo,
 *     Delete, Properties, and Large/Small/List/Details view toggle buttons.
 *   - NO Back/Forward WebView navigation buttons, NO WebView left HTML pane,
 *     NO Address bar, NO Ribbon, NO Tabs, NO Aero Glass.
 *   - Split two-pane layout: left "All Folders" TreeView + resizable 4px
 *     splitter + right SysListView32 file pane.
 *   - My Computer exposes Local Disk (C:) only (zero synthetic secondary drives),
 *     plus authentic virtual folders (Control Panel, Printers, Dial-Up Networking).
 *   - Views: LargeIcons, SmallIcons, List, Details.
 *   - Details column sort (Name, Size, Type, Modified; ascending/descending,
 *     folders grouped before files) and live column width resizing.
 *   - Classic sunken 3D status bar reporting object count, selection count,
 *     and formatted byte size / free disk space.
 */

#ifndef EXPLORER_WIN95_C_REF_H
#define EXPLORER_WIN95_C_REF_H

#include <stdbool.h>
#include <stdint.h>

/* Authentic Windows 95 / NT 4.0 Explorer chrome metrics (96 DPI). */
#define EXPLORER_WIN95_MENUBAR_HEIGHT_PX      19
#define EXPLORER_WIN95_TOOLBAR_HEIGHT_PX      28
#define EXPLORER_WIN95_DRIVE_COMBO_WIDTH_PX   220
#define EXPLORER_WIN95_DRIVE_COMBO_HEIGHT_PX  21
#define EXPLORER_WIN95_SPLITTER_WIDTH_PX      4
#define EXPLORER_WIN95_TREE_DEFAULT_WIDTH_PX  210
#define EXPLORER_WIN95_TREE_MIN_WIDTH_PX      96
#define EXPLORER_WIN95_LIST_MIN_WIDTH_PX      160
#define EXPLORER_WIN95_HEADER_HEIGHT_PX       19
#define EXPLORER_WIN95_ROW_HEIGHT_PX          17
#define EXPLORER_WIN95_STATUSBAR_HEIGHT_PX    20
#define EXPLORER_WIN95_COL_MIN_WIDTH_PX       40

/* Classic 3D palette (0xAARRGGBB). */
#define EXPLORER_WIN95_COLOR_BTNFACE          0xFFC0C0C0u
#define EXPLORER_WIN95_COLOR_WINDOW           0xFFFFFFFFu
#define EXPLORER_WIN95_COLOR_WINDOWTEXT       0xFF000000u
#define EXPLORER_WIN95_COLOR_HIGHLIGHT        0xFF000080u
#define EXPLORER_WIN95_COLOR_HIGHLIGHTTEXT    0xFFFFFFFFu
#define EXPLORER_WIN95_COLOR_3DSHADOW         0xFF808080u
#define EXPLORER_WIN95_COLOR_3DHILIGHT        0xFFFFFFFFu

/* Menu bar identifiers matching Win95 explorer.exe MENU resource. */
typedef enum ExplorerWin95MenuId {
    EXPLORER_WIN95_MENU_FILE  = 0,
    EXPLORER_WIN95_MENU_EDIT  = 1,
    EXPLORER_WIN95_MENU_VIEW  = 2,
    EXPLORER_WIN95_MENU_TOOLS = 3,
    EXPLORER_WIN95_MENU_HELP  = 4
} ExplorerWin95MenuId;

/* SysListView32 view modes supported in Windows 95 / NT 4.0. */
typedef enum ExplorerWin95ViewMode {
    EXPLORER_WIN95_VIEW_LARGE_ICONS = 0,
    EXPLORER_WIN95_VIEW_SMALL_ICONS = 1,
    EXPLORER_WIN95_VIEW_LIST        = 2,
    EXPLORER_WIN95_VIEW_DETAILS     = 3
} ExplorerWin95ViewMode;

/* Details view column identifiers. */
typedef enum ExplorerWin95ColumnId {
    EXPLORER_WIN95_COL_NAME     = 0,
    EXPLORER_WIN95_COL_SIZE     = 1,
    EXPLORER_WIN95_COL_TYPE     = 2,
    EXPLORER_WIN95_COL_MODIFIED = 3
} ExplorerWin95ColumnId;

typedef enum ExplorerWin95SortOrder {
    EXPLORER_WIN95_SORT_ASC  = 0,
    EXPLORER_WIN95_SORT_DESC = 1
} ExplorerWin95SortOrder;

typedef struct ExplorerWin95Rect {
    int32_t x;
    int32_t y;
    int32_t width;
    int32_t height;
} ExplorerWin95Rect;

typedef struct ExplorerWin95ChromeCapabilities {
    bool has_menu_bar;
    bool has_single_row_toolbar;
    bool has_drive_dropdown_combo;
    bool has_back_forward_buttons;
    bool has_webview_pane;
    bool has_address_bar;
    bool has_ribbon;
    bool has_tabs;
    bool has_folder_tree_pane;
    bool has_sunken_status_bar;
    int32_t menubar_height;
    int32_t toolbar_height;
    int32_t splitter_width;
    int32_t statusbar_height;
} ExplorerWin95ChromeCapabilities;

typedef struct ExplorerWin95Column {
    ExplorerWin95ColumnId id;
    int32_t width_px;
    int32_t min_width_px;
    bool right_aligned;
} ExplorerWin95Column;

typedef struct ExplorerWin95Layout {
    ExplorerWin95Rect menu_bar;
    ExplorerWin95Rect toolbar;
    ExplorerWin95Rect drive_combo;
    ExplorerWin95Rect tree_pane;
    ExplorerWin95Rect splitter;
    ExplorerWin95Rect list_pane;
    ExplorerWin95Rect status_bar;
} ExplorerWin95Layout;

static inline int32_t explorer_win95_clamp_i32(int32_t v, int32_t lo, int32_t hi) {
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

static inline ExplorerWin95ChromeCapabilities explorer_win95_chrome_caps(void) {
    ExplorerWin95ChromeCapabilities c;
    c.has_menu_bar = true;
    c.has_single_row_toolbar = true;
    c.has_drive_dropdown_combo = true;
    c.has_back_forward_buttons = false;
    c.has_webview_pane = false;
    c.has_address_bar = false;
    c.has_ribbon = false;
    c.has_tabs = false;
    c.has_folder_tree_pane = true;
    c.has_sunken_status_bar = true;
    c.menubar_height = EXPLORER_WIN95_MENUBAR_HEIGHT_PX;
    c.toolbar_height = EXPLORER_WIN95_TOOLBAR_HEIGHT_PX;
    c.splitter_width = EXPLORER_WIN95_SPLITTER_WIDTH_PX;
    c.statusbar_height = EXPLORER_WIN95_STATUSBAR_HEIGHT_PX;
    return c;
}

/*
 * Computes the classic Win95 / NT 4.0 Explorer client area layout:
 * menu bar + single-row icon toolbar (with drive dropdown combobox) +
 * split Folders tree / ListView + sunken status bar.
 */
static inline ExplorerWin95Layout explorer_win95_compute_layout(
    int32_t client_w,
    int32_t client_h,
    int32_t tree_width,
    bool show_toolbar,
    bool show_status_bar
) {
    ExplorerWin95Layout l;
    int32_t y = 0;

    l.menu_bar.x = 0;
    l.menu_bar.y = y;
    l.menu_bar.width = client_w;
    l.menu_bar.height = EXPLORER_WIN95_MENUBAR_HEIGHT_PX;
    y += l.menu_bar.height;

    if (show_toolbar) {
        l.toolbar.x = 0;
        l.toolbar.y = y;
        l.toolbar.width = client_w;
        l.toolbar.height = EXPLORER_WIN95_TOOLBAR_HEIGHT_PX;

        l.drive_combo.x = 4;
        l.drive_combo.y = y + 3;
        l.drive_combo.width = EXPLORER_WIN95_DRIVE_COMBO_WIDTH_PX;
        l.drive_combo.height = EXPLORER_WIN95_DRIVE_COMBO_HEIGHT_PX;
        y += l.toolbar.height;
    } else {
        l.toolbar.x = 0;
        l.toolbar.y = y;
        l.toolbar.width = 0;
        l.toolbar.height = 0;
        l.drive_combo.x = 0;
        l.drive_combo.y = y;
        l.drive_combo.width = 0;
        l.drive_combo.height = 0;
    }

    int32_t status_h = show_status_bar ? EXPLORER_WIN95_STATUSBAR_HEIGHT_PX : 0;
    int32_t body_h = client_h - y - status_h;
    if (body_h < 0) {
        body_h = 0;
    }

    int32_t max_tree_w = client_w - EXPLORER_WIN95_SPLITTER_WIDTH_PX - EXPLORER_WIN95_LIST_MIN_WIDTH_PX;
    int32_t clamped_tree_w = explorer_win95_clamp_i32(
        tree_width,
        EXPLORER_WIN95_TREE_MIN_WIDTH_PX,
        max_tree_w
    );

    l.tree_pane.x = 0;
    l.tree_pane.y = y;
    l.tree_pane.width = clamped_tree_w;
    l.tree_pane.height = body_h;

    l.splitter.x = clamped_tree_w;
    l.splitter.y = y;
    l.splitter.width = EXPLORER_WIN95_SPLITTER_WIDTH_PX;
    l.splitter.height = body_h;

    int32_t list_x = clamped_tree_w + EXPLORER_WIN95_SPLITTER_WIDTH_PX;
    int32_t list_w = client_w - list_x;
    if (list_w < 0) {
        list_w = 0;
    }
    l.list_pane.x = list_x;
    l.list_pane.y = y;
    l.list_pane.width = list_w;
    l.list_pane.height = body_h;

    l.status_bar.x = 0;
    l.status_bar.y = y + body_h;
    l.status_bar.width = client_w;
    l.status_bar.height = status_h;

    return l;
}

/*
 * Resizes a Details view column while enforcing its minimum width.
 */
static inline int32_t explorer_win95_resize_column(
    ExplorerWin95Column *col,
    int32_t new_width_px
) {
    int32_t min_w = col->min_width_px > 0 ? col->min_width_px : EXPLORER_WIN95_COL_MIN_WIDTH_PX;
    col->width_px = new_width_px < min_w ? min_w : new_width_px;
    return col->width_px;
}

#endif /* EXPLORER_WIN95_C_REF_H */
