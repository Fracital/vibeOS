/*
 * explorer_win2k.c - Structured C11 decomp reference for Windows 2000
 * `explorer.exe` (NT 5.0 shell browser, WebView left info panel, classic 3D chrome).
 *
 * Authentic Windows 2000 features:
 *   - Classic 3D Menu bar: File, Edit, View, Favorites, Tools, Help
 *   - Standard Buttons toolbar: Back | Forward | Up | Search | Folders | History | Views
 *   - Address bar with editable path and Go button
 *   - WebView left info panel (blue wavy header strip + folder/file description)
 *     switchable with Folders tree, Search pane, and History pane
 *   - My Computer with Local Disk (C:) only (ZERO fake D: drive)
 *   - Details / List / Large Icons / Small Icons views, column sort and resize
 *   - Classic sunken 3D status bar
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#define WIN2K_EXP_MAX_ENTRIES  64
#define WIN2K_EXP_MAX_HISTORY  32
#define WIN2K_EXP_NUM_COLS     4
#define WIN2K_EXP_MIN_COL_W    48

typedef enum Win2kViewMode {
    WIN2K_VIEW_LARGE_ICONS = 0,
    WIN2K_VIEW_SMALL_ICONS = 1,
    WIN2K_VIEW_LIST        = 2,
    WIN2K_VIEW_DETAILS     = 3
} Win2kViewMode;

typedef enum Win2kLeftBarMode {
    WIN2K_LEFT_WEBVIEW = 0,
    WIN2K_LEFT_FOLDERS = 1,
    WIN2K_LEFT_SEARCH  = 2,
    WIN2K_LEFT_HISTORY = 3
} Win2kLeftBarMode;

typedef enum Win2kSortColumn {
    WIN2K_SORT_NAME     = 0,
    WIN2K_SORT_SIZE     = 1,
    WIN2K_SORT_TYPE     = 2,
    WIN2K_SORT_MODIFIED = 3
} Win2kSortColumn;

typedef enum Win2kToolbarCmd {
    WIN2K_TB_BACK    = 0,
    WIN2K_TB_FORWARD = 1,
    WIN2K_TB_UP      = 2,
    WIN2K_TB_SEARCH  = 3,
    WIN2K_TB_FOLDERS = 4,
    WIN2K_TB_HISTORY = 5,
    WIN2K_TB_VIEWS   = 6
} Win2kToolbarCmd;

typedef struct Win2kExplorerMetrics {
    int32_t  menu_bar_height;       /* 20px classic menu bar */
    int32_t  toolbar_height;        /* 36px Standard Buttons with text labels */
    int32_t  address_bar_height;    /* 24px Address bar + Go button */
    int32_t  webview_panel_width;   /* 200px left WebView / Folders pane */
    int32_t  webview_wave_height;   /* 46px Win2K blue wavy header banner */
    int32_t  status_bar_height;     /* 20px sunken classic status bar */
    uint32_t chrome_face_rgb;       /* #D4D0C8 */
    uint32_t webview_wave_top_rgb;  /* #4A7BB5 */
    uint32_t webview_wave_bot_rgb;  /* #A6CAF0 */
    uint32_t webview_bg_rgb;        /* #FFFFFF */
    bool     has_webview_panel;     /* true on Win2K */
    bool     has_ribbon;            /* false */
    bool     has_tabs;              /* false */
} Win2kExplorerMetrics;

typedef struct Win2kFileEntry {
    char     name[64];
    char     type_desc[32];
    char     modified[24];
    uint64_t size_bytes;
    bool     is_folder;
    bool     is_drive;
} Win2kFileEntry;

typedef struct Win2kWebViewInfo {
    char     heading[64];
    char     subtitle[64];
    char     description[160];
    uint64_t selected_size_bytes;
    bool     has_selection;
} Win2kWebViewInfo;

typedef struct Win2kExplorerState {
    char             current_path[260];
    char             address_input[260];
    char             history[WIN2K_EXP_MAX_HISTORY][260];
    size_t           history_len;
    size_t           history_idx;
    Win2kViewMode    view_mode;
    Win2kLeftBarMode left_bar;
    Win2kSortColumn  sort_column;
    bool             sort_ascending;
    int32_t          column_widths[WIN2K_EXP_NUM_COLS];
    Win2kFileEntry   entries[WIN2K_EXP_MAX_ENTRIES];
    size_t           entry_count;
    int32_t          selected_index; /* -1 = none */
    Win2kWebViewInfo webview;
} Win2kExplorerState;

Win2kExplorerMetrics Win2kExplorer_GetMetrics(void) {
    Win2kExplorerMetrics m;
    m.menu_bar_height      = 20;
    m.toolbar_height       = 36;
    m.address_bar_height   = 24;
    m.webview_panel_width  = 200;
    m.webview_wave_height  = 46;
    m.status_bar_height    = 20;
    m.chrome_face_rgb      = 0xD4D0C8u;
    m.webview_wave_top_rgb = 0x4A7BB5u;
    m.webview_wave_bot_rgb = 0xA6CAF0u;
    m.webview_bg_rgb       = 0xFFFFFFu;
    m.has_webview_panel    = true;
    m.has_ribbon           = false;
    m.has_tabs             = false;
    return m;
}

static void win2k_copy_str(char *dst, size_t cap, const char *src) {
    if (cap == 0) return;
    size_t n = strlen(src);
    if (n >= cap) n = cap - 1;
    memcpy(dst, src, n);
    dst[n] = '\0';
}

void Win2kExplorer_Init(Win2kExplorerState *st) {
    if (!st) return;
    memset(st, 0, sizeof(*st));
    win2k_copy_str(st->current_path, sizeof(st->current_path), "My Computer");
    win2k_copy_str(st->address_input, sizeof(st->address_input), "My Computer");
    win2k_copy_str(st->history[0], sizeof(st->history[0]), "My Computer");
    st->history_len       = 1;
    st->history_idx       = 0;
    st->view_mode         = WIN2K_VIEW_DETAILS;
    st->left_bar          = WIN2K_LEFT_WEBVIEW;
    st->sort_column       = WIN2K_SORT_NAME;
    st->sort_ascending    = true;
    st->column_widths[0]  = 180; /* Name */
    st->column_widths[1]  = 80;  /* Size */
    st->column_widths[2]  = 120; /* Type */
    st->column_widths[3]  = 130; /* Modified */
    st->selected_index    = -1;

    /* My Computer: Local Disk (C:) only, zero fake D: drive. */
    st->entry_count = 1;
    win2k_copy_str(st->entries[0].name, sizeof(st->entries[0].name), "Local Disk (C:)");
    win2k_copy_str(st->entries[0].type_desc, sizeof(st->entries[0].type_desc), "Local Disk");
    win2k_copy_str(st->entries[0].modified, sizeof(st->entries[0].modified), "");
    st->entries[0].size_bytes = 21474836480ULL;
    st->entries[0].is_folder  = true;
    st->entries[0].is_drive   = true;

    win2k_copy_str(st->webview.heading, sizeof(st->webview.heading), "My Computer");
    win2k_copy_str(st->webview.subtitle, sizeof(st->webview.subtitle), "System Folder");
    win2k_copy_str(
        st->webview.description,
        sizeof(st->webview.description),
        "Select an item to view its description."
    );
}

bool Win2kExplorer_ResizeColumn(Win2kExplorerState *st, size_t col_idx, int32_t new_width) {
    if (!st || col_idx >= WIN2K_EXP_NUM_COLS) return false;
    if (new_width < WIN2K_EXP_MIN_COL_W) new_width = WIN2K_EXP_MIN_COL_W;
    if (new_width > 480) new_width = 480;
    st->column_widths[col_idx] = new_width;
    return true;
}

void Win2kExplorer_ToggleLeftBar(Win2kExplorerState *st, Win2kLeftBarMode target) {
    if (!st) return;
    if (st->left_bar == target) {
        st->left_bar = WIN2K_LEFT_WEBVIEW;
    } else {
        st->left_bar = target;
    }
}

void Win2kExplorer_CycleViewMode(Win2kExplorerState *st) {
    if (!st) return;
    st->view_mode = (Win2kViewMode)(((int)st->view_mode + 1) % 4);
}
