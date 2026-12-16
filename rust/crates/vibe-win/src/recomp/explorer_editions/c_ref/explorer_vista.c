/*
 * Structured C11 decomp reference for Windows Vista explorer.exe
 * (6.0.6000 - 6.0.6002, shell32.dll / browseui.dll / explorerframe).
 *
 * Models authentic Windows Vista Explorer architecture:
 *   - Aero Glass top bar: circular Back/Forward buttons (26x26) with history
 *     stack, clickable Breadcrumb address bar, and instant Search box.
 *   - Dark-teal Vista Command Bar ("Organize", "Views", "Burn", "New Folder")
 *     replacing the classic WinXP menu/standard toolbar by default.
 *   - Left Navigation Pane: "Favorite Links" section above a collapsible
 *     "Folders" tree.
 *   - "Computer" view listing Local Disk (C:) with Vista's horizontal
 *     capacity meter (cyan-blue fill, turning red at >= 90% full).
 *   - Bottom Details pane displaying selected item metadata or total item count.
 *   - Details column sorting (folders first, Name/DateModified/Type/Size,
 *     ascending/descending) and clamped column resizing.
 */

#ifndef EXPLORER_VISTA_C_REF_H
#define EXPLORER_VISTA_C_REF_H

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

/* Vista Explorer layout metrics */
#define EXPLORER_VISTA_TOPBAR_HEIGHT_PX          38
#define EXPLORER_VISTA_NAV_BTN_DIAMETER_PX       26
#define EXPLORER_VISTA_SEARCH_BOX_WIDTH_PX       210
#define EXPLORER_VISTA_COMMANDBAR_HEIGHT_PX      31
#define EXPLORER_VISTA_NAV_PANE_WIDTH_PX         196
#define EXPLORER_VISTA_DETAILS_PANE_HEIGHT_PX    56
#define EXPLORER_VISTA_COL_HEADER_HEIGHT_PX      24
#define EXPLORER_VISTA_ROW_HEIGHT_PX             22
#define EXPLORER_VISTA_MIN_COL_WIDTH_PX          48
#define EXPLORER_VISTA_MAX_COL_WIDTH_PX          640

/* Authentic Vista Explorer BGRA palette */
#define EXPLORER_VISTA_GLASS_TOPBAR_BGRA         0xA64B89B8u
#define EXPLORER_VISTA_COMMANDBAR_TOP_BGRA       0xFF5C4D1Bu /* Dark teal #1B4D5C */
#define EXPLORER_VISTA_COMMANDBAR_BOTTOM_BGRA    0xFF3A2F0Du /* Deep teal #0D2F3A */
#define EXPLORER_VISTA_DETAILS_PANE_BGRA         0xFFF8F1E8u /* Soft Aero blue #E8F1F8 */
#define EXPLORER_VISTA_DRIVE_BAR_BLUE_BGRA       0xFFD8A026u /* Vista cyan-blue fill */
#define EXPLORER_VISTA_DRIVE_BAR_RED_BGRA        0xFF2828DAu /* Vista low-space red fill */
#define EXPLORER_VISTA_LOW_SPACE_PERMILLE        900u

/* Default column widths */
#define EXPLORER_VISTA_COL_NAME_WIDTH_PX         240
#define EXPLORER_VISTA_COL_DATE_WIDTH_PX         130
#define EXPLORER_VISTA_COL_TYPE_WIDTH_PX         120
#define EXPLORER_VISTA_COL_SIZE_WIDTH_PX         90

typedef enum ExplorerVistaViewMode {
    EXPLORER_VISTA_VIEW_EXTRA_LARGE_ICONS = 0,
    EXPLORER_VISTA_VIEW_LARGE_ICONS = 1,
    EXPLORER_VISTA_VIEW_MEDIUM_ICONS = 2,
    EXPLORER_VISTA_VIEW_SMALL_ICONS = 3,
    EXPLORER_VISTA_VIEW_LIST = 4,
    EXPLORER_VISTA_VIEW_DETAILS = 5,
    EXPLORER_VISTA_VIEW_TILES = 6
} ExplorerVistaViewMode;

typedef enum ExplorerVistaSortColumn {
    EXPLORER_VISTA_SORT_NAME = 0,
    EXPLORER_VISTA_SORT_DATE_MODIFIED = 1,
    EXPLORER_VISTA_SORT_TYPE = 2,
    EXPLORER_VISTA_SORT_SIZE = 3
} ExplorerVistaSortColumn;

typedef enum ExplorerVistaSortOrder {
    EXPLORER_VISTA_ORDER_ASC = 0,
    EXPLORER_VISTA_ORDER_DESC = 1
} ExplorerVistaSortOrder;

typedef enum ExplorerVistaCommandId {
    EXPLORER_VISTA_CMD_ORGANIZE = 0,
    EXPLORER_VISTA_CMD_VIEWS = 1,
    EXPLORER_VISTA_CMD_BURN = 2,
    EXPLORER_VISTA_CMD_NEW_FOLDER = 3,
    EXPLORER_VISTA_CMD_PROPERTIES = 4
} ExplorerVistaCommandId;

typedef struct ExplorerVistaChromeMetrics {
    int32_t topbar_height;
    int32_t nav_btn_diameter;
    int32_t search_box_width;
    int32_t commandbar_height;
    int32_t nav_pane_width;
    int32_t details_pane_height;
    int32_t col_header_height;
    int32_t row_height;
    uint32_t glass_topbar_bgra;
    uint32_t commandbar_top_bgra;
    uint32_t commandbar_bottom_bgra;
    uint32_t details_pane_bgra;
} ExplorerVistaChromeMetrics;

typedef struct ExplorerVistaColumnDef {
    ExplorerVistaSortColumn id;
    int32_t width_px;
    bool visible;
} ExplorerVistaColumnDef;

typedef struct ExplorerVistaDriveVolume {
    char letter;
    uint64_t total_bytes;
    uint64_t used_bytes;
} ExplorerVistaDriveVolume;

typedef struct ExplorerVistaListItem {
    const char *name;
    const char *item_type;
    uint64_t size_bytes;
    uint64_t modified_epoch;
    bool is_dir;
    bool selected;
} ExplorerVistaListItem;

static inline ExplorerVistaChromeMetrics explorer_vista_default_metrics(void) {
    ExplorerVistaChromeMetrics m;
    m.topbar_height = EXPLORER_VISTA_TOPBAR_HEIGHT_PX;
    m.nav_btn_diameter = EXPLORER_VISTA_NAV_BTN_DIAMETER_PX;
    m.search_box_width = EXPLORER_VISTA_SEARCH_BOX_WIDTH_PX;
    m.commandbar_height = EXPLORER_VISTA_COMMANDBAR_HEIGHT_PX;
    m.nav_pane_width = EXPLORER_VISTA_NAV_PANE_WIDTH_PX;
    m.details_pane_height = EXPLORER_VISTA_DETAILS_PANE_HEIGHT_PX;
    m.col_header_height = EXPLORER_VISTA_COL_HEADER_HEIGHT_PX;
    m.row_height = EXPLORER_VISTA_ROW_HEIGHT_PX;
    m.glass_topbar_bgra = EXPLORER_VISTA_GLASS_TOPBAR_BGRA;
    m.commandbar_top_bgra = EXPLORER_VISTA_COMMANDBAR_TOP_BGRA;
    m.commandbar_bottom_bgra = EXPLORER_VISTA_COMMANDBAR_BOTTOM_BGRA;
    m.details_pane_bgra = EXPLORER_VISTA_DETAILS_PANE_BGRA;
    return m;
}

static inline int32_t explorer_vista_clamp_column_width(int32_t requested_px) {
    if (requested_px < EXPLORER_VISTA_MIN_COL_WIDTH_PX) {
        return EXPLORER_VISTA_MIN_COL_WIDTH_PX;
    }
    if (requested_px > EXPLORER_VISTA_MAX_COL_WIDTH_PX) {
        return EXPLORER_VISTA_MAX_COL_WIDTH_PX;
    }
    return requested_px;
}

static inline uint32_t explorer_vista_drive_usage_permille(
    uint64_t used_bytes,
    uint64_t total_bytes
) {
    if (total_bytes == 0) return 0u;
    if (used_bytes >= total_bytes) return 1000u;
    return (uint32_t)((used_bytes * 1000u) / total_bytes);
}

static inline bool explorer_vista_drive_is_low_space(
    uint64_t used_bytes,
    uint64_t total_bytes
) {
    return explorer_vista_drive_usage_permille(used_bytes, total_bytes)
        >= EXPLORER_VISTA_LOW_SPACE_PERMILLE;
}

static inline uint32_t explorer_vista_drive_bar_color(
    uint64_t used_bytes,
    uint64_t total_bytes
) {
    return explorer_vista_drive_is_low_space(used_bytes, total_bytes)
        ? EXPLORER_VISTA_DRIVE_BAR_RED_BGRA
        : EXPLORER_VISTA_DRIVE_BAR_BLUE_BGRA;
}

/*
 * Vista ShellView item comparator: folders always sort before files,
 * followed by the active column in ascending or descending order.
 */
static inline int explorer_vista_compare_items(
    const ExplorerVistaListItem *a,
    const ExplorerVistaListItem *b,
    ExplorerVistaSortColumn col,
    ExplorerVistaSortOrder order
) {
    if (a->is_dir != b->is_dir) {
        return a->is_dir ? -1 : 1;
    }
    int cmp = 0;
    switch (col) {
        case EXPLORER_VISTA_SORT_NAME:
            cmp = strcmp(a->name ? a->name : "", b->name ? b->name : "");
            break;
        case EXPLORER_VISTA_SORT_DATE_MODIFIED:
            cmp = (a->modified_epoch < b->modified_epoch)
                ? -1
                : (a->modified_epoch > b->modified_epoch ? 1 : 0);
            break;
        case EXPLORER_VISTA_SORT_TYPE:
            cmp = strcmp(a->item_type ? a->item_type : "", b->item_type ? b->item_type : "");
            break;
        case EXPLORER_VISTA_SORT_SIZE:
            cmp = (a->size_bytes < b->size_bytes)
                ? -1
                : (a->size_bytes > b->size_bytes ? 1 : 0);
            break;
    }
    if (cmp == 0 && col != EXPLORER_VISTA_SORT_NAME) {
        cmp = strcmp(a->name ? a->name : "", b->name ? b->name : "");
    }
    return (order == EXPLORER_VISTA_ORDER_DESC) ? -cmp : cmp;
}

#endif /* EXPLORER_VISTA_C_REF_H */
