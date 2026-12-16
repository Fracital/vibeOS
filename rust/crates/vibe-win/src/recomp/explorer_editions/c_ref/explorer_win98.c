/*
 * Structured C11 decomp reference for Windows 98 / 98 SE / Windows ME
 * explorer.exe / shdocvw.dll / webvw.dll shell folder browser
 * (4.10.1998, 4.10.2222A, 4.90.3000).
 *
 * Models:
 *   - Classic 3D rebar chrome: Menu bar (File, Edit, View, Go, Favorites, Help),
 *     Standard Buttons toolbar (Back, Forward, Up, Cut, Copy, Paste, Undo,
 *     Delete, Properties, Views), Address bar + Go, and Links bar.
 *   - Active Desktop WebView left info panel ("View -> as Web Page") with
 *     Win98 cloud/blue gradient header strip, selected folder/file metadata,
 *     and drive capacity readout.
 *   - My Computer namespace with Local Disk (C:) and system folders (strictly
 *     zero fake D: drive).
 *   - Details / List / LargeIcons / SmallIcons views, column sorting
 *     (directories first, ascending/descending) and column width resizing.
 *   - Classic 3D sunken status bar (object count, selection bytes, zone).
 */

#ifndef EXPLORER_WIN98_C_REF_H
#define EXPLORER_WIN98_C_REF_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Classic Win98 / ME Explorer chrome metrics */
#define EXPLORER_WIN98_MENUBAR_HEIGHT_PX       19
#define EXPLORER_WIN98_TOOLBAR_HEIGHT_PX       38
#define EXPLORER_WIN98_ADDRESSBAR_HEIGHT_PX    24
#define EXPLORER_WIN98_LINKSBAR_HEIGHT_PX      22
#define EXPLORER_WIN98_STATUSBAR_HEIGHT_PX     20
#define EXPLORER_WIN98_WEBVIEW_WIDTH_PX        200
#define EXPLORER_WIN98_MIN_COLUMN_WIDTH_PX     40
#define EXPLORER_WIN98_COLUMN_COUNT            4

/* Win98 Active Desktop WebView & 3D chrome palette (0xAABBGGRR) */
#define EXPLORER_WIN98_FACE_3D_BGRA            0xFFC0C0C0u /* #C0C0C0 */
#define EXPLORER_WIN98_CLOUD_STRIP_LEFT_BGRA   0xFF800000u /* #000080 */
#define EXPLORER_WIN98_CLOUD_STRIP_RIGHT_BGRA  0xFFD08410u /* #1084D0 */
#define EXPLORER_WIN98_WEBVIEW_BG_BGRA         0xFFFFFFFFu /* #FFFFFF */
#define EXPLORER_WIN98_LIST_BG_BGRA            0xFFFFFFFFu /* #FFFFFF */
#define EXPLORER_WIN98_HIGHLIGHT_BGRA          0xFF800000u /* #000080 */

typedef enum ExplorerWin98Variant {
    EXPLORER_WIN98_VARIANT_98 = 0,
    EXPLORER_WIN98_VARIANT_98SE = 1,
    EXPLORER_WIN98_VARIANT_ME = 2
} ExplorerWin98Variant;

typedef enum ExplorerWin98ViewMode {
    EXPLORER_WIN98_VIEW_LARGE_ICONS = 0,
    EXPLORER_WIN98_VIEW_SMALL_ICONS = 1,
    EXPLORER_WIN98_VIEW_LIST = 2,
    EXPLORER_WIN98_VIEW_DETAILS = 3
} ExplorerWin98ViewMode;

typedef enum ExplorerWin98SortColumn {
    EXPLORER_WIN98_SORT_NAME = 0,
    EXPLORER_WIN98_SORT_SIZE = 1,
    EXPLORER_WIN98_SORT_TYPE = 2,
    EXPLORER_WIN98_SORT_MODIFIED = 3
} ExplorerWin98SortColumn;

typedef enum ExplorerWin98ItemKind {
    EXPLORER_WIN98_KIND_DRIVE = 0,
    EXPLORER_WIN98_KIND_FOLDER = 1,
    EXPLORER_WIN98_KIND_SYSTEM_FOLDER = 2,
    EXPLORER_WIN98_KIND_FILE = 3
} ExplorerWin98ItemKind;

typedef struct ExplorerWin98ChromeMetrics {
    int32_t menubar_height;
    int32_t toolbar_height;
    int32_t addressbar_height;
    int32_t linksbar_height;
    int32_t statusbar_height;
    int32_t webview_width;
    bool show_standard_buttons;
    bool show_address_bar;
    bool show_links_bar;
    bool webview_as_web_page;
    uint32_t face_3d_bgra;
    uint32_t cloud_strip_left_bgra;
    uint32_t cloud_strip_right_bgra;
    uint32_t webview_bg_bgra;
} ExplorerWin98ChromeMetrics;

typedef struct ExplorerWin98Column {
    ExplorerWin98SortColumn id;
    int32_t width_px;
    int32_t min_width_px;
} ExplorerWin98Column;

typedef struct ExplorerWin98Entry {
    uint32_t id;
    ExplorerWin98ItemKind kind;
    uint64_t size_bytes;
    uint64_t modified_unix;
    bool selected;
} ExplorerWin98Entry;

typedef struct ExplorerWin98StatusBar {
    uint32_t total_objects;
    uint32_t selected_objects;
    uint64_t selected_bytes;
    uint64_t free_space_bytes;
    bool is_my_computer_zone;
} ExplorerWin98StatusBar;

static inline ExplorerWin98ChromeMetrics explorer_win98_default_metrics(void) {
    ExplorerWin98ChromeMetrics m;
    m.menubar_height = EXPLORER_WIN98_MENUBAR_HEIGHT_PX;
    m.toolbar_height = EXPLORER_WIN98_TOOLBAR_HEIGHT_PX;
    m.addressbar_height = EXPLORER_WIN98_ADDRESSBAR_HEIGHT_PX;
    m.linksbar_height = EXPLORER_WIN98_LINKSBAR_HEIGHT_PX;
    m.statusbar_height = EXPLORER_WIN98_STATUSBAR_HEIGHT_PX;
    m.webview_width = EXPLORER_WIN98_WEBVIEW_WIDTH_PX;
    m.show_standard_buttons = true;
    m.show_address_bar = true;
    m.show_links_bar = true;
    m.webview_as_web_page = true;
    m.face_3d_bgra = EXPLORER_WIN98_FACE_3D_BGRA;
    m.cloud_strip_left_bgra = EXPLORER_WIN98_CLOUD_STRIP_LEFT_BGRA;
    m.cloud_strip_right_bgra = EXPLORER_WIN98_CLOUD_STRIP_RIGHT_BGRA;
    m.webview_bg_bgra = EXPLORER_WIN98_WEBVIEW_BG_BGRA;
    return m;
}

/*
 * Computes total top rebar height from visible classic bands:
 * Menu bar + Standard Buttons + Address bar + Links bar.
 */
static inline int32_t explorer_win98_top_chrome_height(const ExplorerWin98ChromeMetrics *m) {
    if (!m) return 0;
    int32_t h = m->menubar_height;
    if (m->show_standard_buttons) h += m->toolbar_height;
    if (m->show_address_bar) h += m->addressbar_height;
    if (m->show_links_bar) h += m->linksbar_height;
    return h;
}

/*
 * Computes the horizontal list-view viewport width after accounting for the
 * Active Desktop WebView left info panel (when View -> as Web Page is enabled).
 */
static inline int32_t explorer_win98_listview_width(
    const ExplorerWin98ChromeMetrics *m,
    int32_t client_width
) {
    if (!m) return client_width;
    int32_t left = m->webview_as_web_page ? m->webview_width : 0;
    int32_t rem = client_width - left;
    return rem > 0 ? rem : 0;
}

/*
 * Resizes a Details-view column while clamping to its minimum width (40px).
 */
static inline int32_t explorer_win98_resize_column(ExplorerWin98Column *col, int32_t requested_width) {
    if (!col) return 0;
    int32_t min_w = col->min_width_px > 0 ? col->min_width_px : EXPLORER_WIN98_MIN_COLUMN_WIDTH_PX;
    int32_t clamped = requested_width < min_w ? min_w : requested_width;
    col->width_px = clamped;
    return clamped;
}

/*
 * Computes classic Win98 sunken status bar counts and byte totals.
 */
static inline ExplorerWin98StatusBar explorer_win98_compute_status(
    const ExplorerWin98Entry *entries,
    size_t count,
    uint64_t free_space_bytes
) {
    ExplorerWin98StatusBar sb;
    sb.total_objects = (uint32_t)count;
    sb.selected_objects = 0;
    sb.selected_bytes = 0;
    sb.free_space_bytes = free_space_bytes;
    sb.is_my_computer_zone = true;

    for (size_t i = 0; i < count; i++) {
        if (entries[i].selected) {
            sb.selected_objects++;
            if (entries[i].kind == EXPLORER_WIN98_KIND_FILE) {
                sb.selected_bytes += entries[i].size_bytes;
            }
        }
    }
    return sb;
}

#endif /* EXPLORER_WIN98_C_REF_H */
