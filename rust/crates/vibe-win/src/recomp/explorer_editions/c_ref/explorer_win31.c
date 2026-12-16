/*
 * Structured C11 decomp reference for Windows 3.1 / 3.11 WINFILE.EXE
 * (16-bit File Manager, 3.10 / 3.11).
 *
 * Models authentic WINFILE.EXE architecture:
 *   - Top-level MDI frame menu bar:
 *     File | Disk | Tree | View | Options | Window | Help
 *   - Drive Bar showing only authentic drives [A:] and [C:] (ZERO fake D: drive).
 *   - MDI child split window: left directory tree pane + movable vertical
 *     splitter bar + right DOS 8.3 uppercase file list pane
 *     (COMMAND.COM, WIN.INI, SYSTEM.INI, CALC.EXE, NOTEPAD.EXE, WRITE.EXE, ...).
 *   - View sorting by Name, Type (extension), Size, or Date.
 *   - Classic two-part status bar ("C: <free>KB free, <total>KB total" and
 *     "Total N file(s) (<bytes> bytes)").
 *   - No taskbar, no WebView pane, no Ribbon, no Back/Forward browser buttons.
 */

#ifndef EXPLORER_WIN31_C_REF_H
#define EXPLORER_WIN31_C_REF_H

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#define WINFILE_EDITION_TAG              "win31"
#define WINFILE_APP_TITLE                "File Manager"
#define WINFILE_MENU_COUNT               7
#define WINFILE_DRIVE_COUNT              2   /* [A:] and [C:] only, ZERO D: */
#define WINFILE_TITLEBAR_HEIGHT_PX       19
#define WINFILE_MENUBAR_HEIGHT_PX        18
#define WINFILE_DRIVEBAR_HEIGHT_PX       24
#define WINFILE_STATUSBAR_HEIGHT_PX      20
#define WINFILE_SPLITTER_WIDTH_PX        4
#define WINFILE_MIN_PANE_WIDTH_PX        80
#define WINFILE_ROW_HEIGHT_PX            16
#define WINFILE_MAX_NAME_LEN             12  /* DOS 8.3: 8 + '.' + 3 */

/* Classic Windows 3.1 File Manager colors (RGBA8: 0xRRGGBBAA) */
#define WINFILE_ACTIVE_TITLE_RGBA        0x000080FFu /* #000080 */
#define WINFILE_WINDOW_BG_RGBA           0xFFFFFFFFu /* #FFFFFF */
#define WINFILE_BUTTON_FACE_RGBA         0xC0C0C0FFu /* #C0C0C0 */
#define WINFILE_SELECTION_BG_RGBA        0x000080FFu /* #000080 */
#define WINFILE_SELECTION_TEXT_RGBA      0xFFFFFFFFu /* #FFFFFF */
#define WINFILE_TEXT_RGBA                0x000000FFu /* #000000 */

typedef enum Win31DriveType {
    WIN31_DRIVE_REMOVABLE = 2, /* [A:] Floppy */
    WIN31_DRIVE_FIXED = 3      /* [C:] Hard Disk */
} Win31DriveType;

typedef enum Win31FileSortKey {
    WIN31_SORT_NAME = 0,
    WIN31_SORT_TYPE = 1,
    WIN31_SORT_SIZE = 2,
    WIN31_SORT_DATE = 3
} Win31FileSortKey;

typedef enum Win31ViewMode {
    WIN31_VIEW_NAME_ONLY = 0,
    WIN31_VIEW_ALL_FILE_DETAILS = 1,
    WIN31_VIEW_PARTIAL_DETAILS = 2
} Win31ViewMode;

typedef enum Win31PaneMode {
    WIN31_PANE_TREE_AND_DIRECTORY = 0,
    WIN31_PANE_TREE_ONLY = 1,
    WIN31_PANE_DIRECTORY_ONLY = 2
} Win31PaneMode;

typedef struct Win31FileManagerMetrics {
    int32_t titlebar_height;
    int32_t menubar_height;
    int32_t drivebar_height;
    int32_t statusbar_height;
    int32_t splitter_width;
    int32_t min_pane_width;
    int32_t row_height;
    bool has_webview_pane;
    bool has_ribbon;
    bool has_tabs;
    bool has_back_forward_buttons;
    bool enforce_dos_8_3_uppercase;
} Win31FileManagerMetrics;

typedef struct Win31DriveInfo {
    char letter; /* 'A' or 'C' only */
    Win31DriveType drive_type;
    const char *label;
    uint32_t total_kb;
    uint32_t free_kb;
} Win31DriveInfo;

typedef struct Win31FileEntry {
    const char *name;      /* DOS 8.3 uppercase, e.g. "COMMAND.COM" */
    const char *extension; /* Uppercase extension, e.g. "COM" */
    uint32_t size_bytes;
    uint16_t dos_date;     /* Packed DOS date: (year-1980)<<9 | month<<5 | day */
    uint16_t dos_time;     /* Packed DOS time: hour<<11 | min<<5 | (sec/2) */
    uint8_t attributes;    /* 0x01=R, 0x02=H, 0x04=S, 0x10=DIR, 0x20=A */
    bool is_directory;
} Win31FileEntry;

typedef struct Win31SplitLayout {
    int32_t total_width;
    int32_t total_height;
    int32_t tree_x;
    int32_t tree_width;
    int32_t splitter_x;
    int32_t splitter_width;
    int32_t list_x;
    int32_t list_width;
    int32_t content_y;
    int32_t content_height;
} Win31SplitLayout;

static inline Win31FileManagerMetrics winfile_win31_default_metrics(void) {
    Win31FileManagerMetrics m;
    m.titlebar_height = WINFILE_TITLEBAR_HEIGHT_PX;
    m.menubar_height = WINFILE_MENUBAR_HEIGHT_PX;
    m.drivebar_height = WINFILE_DRIVEBAR_HEIGHT_PX;
    m.statusbar_height = WINFILE_STATUSBAR_HEIGHT_PX;
    m.splitter_width = WINFILE_SPLITTER_WIDTH_PX;
    m.min_pane_width = WINFILE_MIN_PANE_WIDTH_PX;
    m.row_height = WINFILE_ROW_HEIGHT_PX;
    m.has_webview_pane = false;
    m.has_ribbon = false;
    m.has_tabs = false;
    m.has_back_forward_buttons = false;
    m.enforce_dos_8_3_uppercase = true;
    return m;
}

static inline uint16_t winfile_pack_dos_date(uint16_t year, uint16_t month, uint16_t day) {
    uint16_t y = (year >= 1980u) ? (uint16_t)(year - 1980u) : 0u;
    return (uint16_t)((y << 9u) | ((month & 0x0Fu) << 5u) | (day & 0x1Fu));
}

static inline uint16_t winfile_pack_dos_time(uint16_t hour, uint16_t minute, uint16_t second) {
    return (uint16_t)(((hour & 0x1Fu) << 11u) | ((minute & 0x3Fu) << 5u) | ((second / 2u) & 0x1Fu));
}

/*
 * Validates authentic DOS 8.3 uppercase filename rules:
 *   - 1..8 base chars, optional '.' + 1..3 extension chars
 *   - No lowercase ASCII letters, no spaces, at most one '.'
 */
static inline bool winfile_is_valid_dos_8_3_name(const char *name) {
    if (!name || name[0] == '\0') {
        return false;
    }
    if (strcmp(name, "..") == 0) {
        return true;
    }
    int32_t base_len = 0;
    int32_t ext_len = 0;
    bool seen_dot = false;
    for (size_t i = 0; name[i] != '\0'; ++i) {
        char c = name[i];
        if (c >= 'a' && c <= 'z') {
            return false;
        }
        if (c == ' ' || c == '\\' || c == '/' || c == ':') {
            return false;
        }
        if (c == '.') {
            if (seen_dot || base_len == 0) {
                return false;
            }
            seen_dot = true;
            continue;
        }
        if (!seen_dot) {
            base_len++;
            if (base_len > 8) {
                return false;
            }
        } else {
            ext_len++;
            if (ext_len > 3) {
                return false;
            }
        }
    }
    if (seen_dot && ext_len == 0) {
        return false;
    }
    return base_len >= 1;
}

static inline int32_t winfile_clamp_splitter_x(int32_t desired_x, int32_t total_width) {
    int32_t min_x = WINFILE_MIN_PANE_WIDTH_PX;
    int32_t max_x = total_width - WINFILE_SPLITTER_WIDTH_PX - WINFILE_MIN_PANE_WIDTH_PX;
    if (max_x < min_x) {
        return total_width / 2;
    }
    if (desired_x < min_x) {
        return min_x;
    }
    if (desired_x > max_x) {
        return max_x;
    }
    return desired_x;
}

static inline Win31SplitLayout winfile_compute_split_layout(
    int32_t total_width,
    int32_t total_height,
    int32_t splitter_x,
    Win31PaneMode pane_mode
) {
    Win31SplitLayout l;
    l.total_width = total_width;
    l.total_height = total_height;
    l.content_y = WINFILE_MENUBAR_HEIGHT_PX + WINFILE_DRIVEBAR_HEIGHT_PX;
    l.content_height = total_height - l.content_y - WINFILE_STATUSBAR_HEIGHT_PX;
    if (l.content_height < 0) {
        l.content_height = 0;
    }

    if (pane_mode == WIN31_PANE_TREE_ONLY) {
        l.tree_x = 0;
        l.tree_width = total_width;
        l.splitter_x = total_width;
        l.splitter_width = 0;
        l.list_x = total_width;
        l.list_width = 0;
    } else if (pane_mode == WIN31_PANE_DIRECTORY_ONLY) {
        l.tree_x = 0;
        l.tree_width = 0;
        l.splitter_x = 0;
        l.splitter_width = 0;
        l.list_x = 0;
        l.list_width = total_width;
    } else {
        int32_t sx = winfile_clamp_splitter_x(splitter_x, total_width);
        l.tree_x = 0;
        l.tree_width = sx;
        l.splitter_x = sx;
        l.splitter_width = WINFILE_SPLITTER_WIDTH_PX;
        l.list_x = sx + WINFILE_SPLITTER_WIDTH_PX;
        l.list_width = total_width - l.list_x;
        if (l.list_width < 0) {
            l.list_width = 0;
        }
    }
    return l;
}

#endif /* EXPLORER_WIN31_C_REF_H */
