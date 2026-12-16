/*
 * Windows XP (NT 5.1, Build 2600) explorer.exe / shell32.dll + browseui.dll
 * Structured C11 decompilation reference for 1:1 Rust port (explorer_editions/winxp.rs).
 *
 * Authentic Windows XP Luna Explorer chrome and behavior:
 * - Menu bar: File | Edit | View | Favorites | Tools | Help (20px)
 * - Standard Buttons toolbar: Back | Forward | Up | Search | Folders | Views (34px)
 * - Address bar: "Address" label + editable path combobox + green "Go" button (24px)
 * - Blue Luna left "Common Tasks" accordion pane (192px) with 3 collapsible cards:
 *   "File and Folder Tasks", "Other Places", "Details" (swappable with Folders tree or Search)
 * - My Computer root shows "Local Disk (C:)" only (ZERO fake D: drive)
 * - View modes: Details, Tiles, Icons, List, Thumbnails
 * - Sortable and resizable Details columns: Name, Size, Type, Date Modified
 * - Classic 20px status bar ("N objects", total size, "My Computer" zone)
 */

#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

#define WINXP_EXP_MENUBAR_H       20
#define WINXP_EXP_TOOLBAR_H       34
#define WINXP_EXP_ADDRESSBAR_H    24
#define WINXP_EXP_STATUSBAR_H     20
#define WINXP_EXP_TASK_PANE_W     192
#define WINXP_EXP_HEADER_H        20
#define WINXP_EXP_ROW_H           19
#define WINXP_EXP_MAX_ITEMS       64
#define WINXP_EXP_MAX_HISTORY     32

typedef enum WinXpExplorerViewMode {
    WINXP_VIEW_DETAILS = 0,
    WINXP_VIEW_TILES = 1,
    WINXP_VIEW_ICONS = 2,
    WINXP_VIEW_LIST = 3,
    WINXP_VIEW_THUMBNAILS = 4
} WinXpExplorerViewMode;

typedef enum WinXpExplorerSortColumn {
    WINXP_COL_NAME = 0,
    WINXP_COL_SIZE = 1,
    WINXP_COL_TYPE = 2,
    WINXP_COL_DATE_MODIFIED = 3
} WinXpExplorerSortColumn;

typedef enum WinXpLeftPaneMode {
    WINXP_PANE_COMMON_TASKS = 0,
    WINXP_PANE_FOLDERS_TREE = 1,
    WINXP_PANE_SEARCH_COMPANION = 2
} WinXpLeftPaneMode;

typedef enum WinXpTaskCard {
    WINXP_CARD_FILE_FOLDER_TASKS = 0,
    WINXP_CARD_OTHER_PLACES = 1,
    WINXP_CARD_DETAILS = 2
} WinXpTaskCard;

typedef struct WinXpExpRect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} WinXpExpRect;

typedef struct WinXpExpMetrics {
    int32_t menubar_height;
    int32_t toolbar_height;
    int32_t addressbar_height;
    int32_t statusbar_height;
    int32_t left_pane_width;
    bool has_ribbon;
    bool has_tabs;
    bool has_luna_common_tasks;
    bool has_address_go_button;
    uint32_t task_pane_top_rgba;
    uint32_t task_pane_bottom_rgba;
    uint32_t card_header_rgba;
    uint32_t card_body_rgba;
} WinXpExpMetrics;

typedef struct WinXpFsEntry {
    char name[64];
    char entry_type[48];
    uint64_t size_bytes;
    uint64_t modified_epoch;
    bool is_folder;
    bool is_drive;
} WinXpFsEntry;

typedef struct WinXpExplorerLayout {
    WinXpExpRect menubar;
    WinXpExpRect toolbar;
    WinXpExpRect addressbar;
    WinXpExpRect go_button;
    WinXpExpRect left_pane;
    WinXpExpRect list_view;
    WinXpExpRect status_bar;
} WinXpExplorerLayout;

static inline int32_t xp_exp_max(int32_t a, int32_t b) { return a > b ? a : b; }
static inline int32_t xp_exp_clamp(int32_t v, int32_t lo, int32_t hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

static WinXpExpMetrics winxp_explorer_metrics(void) {
    WinXpExpMetrics m;
    m.menubar_height = WINXP_EXP_MENUBAR_H;
    m.toolbar_height = WINXP_EXP_TOOLBAR_H;
    m.addressbar_height = WINXP_EXP_ADDRESSBAR_H;
    m.statusbar_height = WINXP_EXP_STATUSBAR_H;
    m.left_pane_width = WINXP_EXP_TASK_PANE_W;
    m.has_ribbon = false;
    m.has_tabs = false;
    m.has_luna_common_tasks = true;
    m.has_address_go_button = true;
    m.task_pane_top_rgba = 0x7BA2E7FF;
    m.task_pane_bottom_rgba = 0x6375D6FF;
    m.card_header_rgba = 0xFFFFFFFD;
    m.card_body_rgba = 0xD6DFF7FF;
    return m;
}

static WinXpExplorerLayout winxp_explorer_compute_layout(int32_t width, int32_t height) {
    int32_t w = xp_exp_max(width, 320);
    int32_t h = xp_exp_max(height, 240);
    int32_t y = 0;
    WinXpExplorerLayout lay;

    lay.menubar = (WinXpExpRect){ 0, y, w, WINXP_EXP_MENUBAR_H };
    y += WINXP_EXP_MENUBAR_H;

    lay.toolbar = (WinXpExpRect){ 0, y, w, WINXP_EXP_TOOLBAR_H };
    y += WINXP_EXP_TOOLBAR_H;

    lay.addressbar = (WinXpExpRect){ 0, y, w, WINXP_EXP_ADDRESSBAR_H };
    int32_t go_w = 44;
    lay.go_button = (WinXpExpRect){ w - go_w - 4, y + 2, go_w, WINXP_EXP_ADDRESSBAR_H - 4 };
    y += WINXP_EXP_ADDRESSBAR_H;

    int32_t body_h = xp_exp_max(h - y - WINXP_EXP_STATUSBAR_H, 60);
    int32_t pane_w = xp_exp_clamp(w / 3, 120, WINXP_EXP_TASK_PANE_W);
    lay.left_pane = (WinXpExpRect){ 0, y, pane_w, body_h };
    lay.list_view = (WinXpExpRect){ pane_w, y, xp_exp_max(w - pane_w, 120), body_h };
    lay.status_bar = (WinXpExpRect){ 0, h - WINXP_EXP_STATUSBAR_H, w, WINXP_EXP_STATUSBAR_H };
    return lay;
}

static int32_t winxp_explorer_resize_column(int32_t *col_widths, size_t idx, int32_t new_w) {
    if (idx >= 4) return 0;
    int32_t clamped = xp_exp_clamp(new_w, 48, 420);
    col_widths[idx] = clamped;
    return clamped;
}
