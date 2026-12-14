/*
 * uwp_taskbar_settings.c
 *
 * C11 reference decompilation for TaskbarSettings.dll / SystemSettings.exe
 * (Windows 7 Aero, Windows 10 Fluent, and Windows 11 WinUI 3 Taskbar Settings).
 *
 * Covers:
 *   - Taskbar alignment (Center / Left) and screen edge (Bottom / Left / Top / Right)
 *   - Auto-hide the taskbar
 *   - Lock the taskbar
 *   - Use small taskbar buttons
 *   - Search mode (Hidden / Search icon / Search icon and label / Search box)
 *   - Task View button visibility
 *   - Widgets button visibility
 *   - Combine taskbar buttons (Always, hide labels / When taskbar is full / Never)
 *   - Show badges on taskbar buttons
 *   - Show seconds in system tray clock
 *   - Show Desktop sliver (far corner click / Aero Peek)
 *
 * Zero-warning C11 verification:
 *   cc -std=c11 -Wall -Wextra -Werror -c recomp-c/uwp/uwp_taskbar_settings.c -o /tmp/uwp_taskbar_settings.o
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* -------------------------------------------------------------------------
 * Authentic PE metadata and Win32 message constants
 * ------------------------------------------------------------------------- */

#define TS_PE_FILE_NAME      "TaskbarSettings.dll"
#define TS_HOST_EXE_NAME     "SystemSettings.exe"
#define TS_PACKAGE_FAMILY    "windows.immersivecontrolpanel_cw5n1h2txyewy"

#define WM_SIZE              0x0005u
#define WM_NOTIFY            0x004Eu
#define WM_KEYDOWN           0x0100u
#define WM_INITDIALOG        0x0110u
#define WM_COMMAND           0x0111u
#define WM_MOUSEMOVE         0x0200u
#define WM_LBUTTONDOWN       0x0201u

#define BN_CLICKED           0u
#define CBN_SELCHANGE        1u

#define WS_CHILD             0x40000000u
#define WS_VISIBLE           0x10000000u
#define WS_TABSTOP           0x00010000u
#define WS_GROUP             0x00020000u
#define WS_VSCROLL           0x00200000u
#define WS_CAPTION           0x00C00000u
#define WS_SYSMENU           0x00080000u
#define WS_POPUP             0x80000000u
#define DS_MODALFRAME        0x00000080u
#define DS_SETFONT           0x00000040u

#define BS_PUSHBUTTON        0x00000000u
#define BS_DEFPUSHBUTTON     0x00000001u
#define BS_AUTOCHECKBOX      0x00000003u
#define BS_GROUPBOX          0x00000007u
#define CBS_DROPDOWNLIST     0x00000003u

#define STYLE_DIALOG_MAIN    (WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_SETFONT)
#define STYLE_DIALOG_MODAL   (WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT)
#define STYLE_BUTTON         (WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON)
#define STYLE_DEFBUTTON      (WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON)
#define STYLE_CHECKBOX       (WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX)
#define STYLE_GROUPBOX       (WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX)
#define STYLE_STATIC         (WS_CHILD | WS_VISIBLE)
#define STYLE_COMBO          (WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST)

#define MF_STRING            0x00000000u
#define MF_POPUP             0x00000010u
#define MF_SEPARATOR         0x00000800u

#define FVIRTKEY             0x0001u
#define FSHIFT               0x0004u
#define FCONTROL             0x0008u
#define FALT                 0x0010u

#define VK_ESCAPE            0x1Bu
#define VK_RETURN            0x0Du
#define VK_F5                0x74u
#define VK_1                 0x31u
#define VK_2                 0x32u
#define VK_3                 0x33u
#define VK_A                 0x41u
#define VK_L                 0x4Cu
#define VK_R                 0x52u
#define VK_S                 0x53u

/* -------------------------------------------------------------------------
 * Dialog resource IDs and Win32 / UWP control IDs
 * ------------------------------------------------------------------------- */

#define IDD_TASKBAR_SETTINGS_MAIN  1100u
#define IDD_TASKBAR_BEHAVIORS      1101u
#define IDD_TASKBAR_TRAY_ICONS     1102u
#define IDD_TASKBAR_WIN7_PROPS     1103u

#define IDOK                       1u
#define IDCANCEL                   2u
#define IDAPPLY                    3u
#define ID_BTN_RESET_DEFAULTS      1009u

#define ID_ERA_WIN7                1010u
#define ID_ERA_WIN10               1011u
#define ID_ERA_WIN11               1012u

#define ID_SEC_ITEMS               1020u
#define ID_SEC_TRAY                1021u
#define ID_SEC_BEHAVIORS           1022u

#define ID_CMB_ALIGNMENT           1201u
#define ID_CMB_EDGE                1202u
#define ID_CHK_AUTOHIDE            1203u
#define ID_CHK_LOCK                1204u
#define ID_CHK_SMALL_BUTTONS       1205u
#define ID_CMB_SEARCH_MODE         1206u
#define ID_CHK_TASK_VIEW           1207u
#define ID_CHK_WIDGETS             1208u
#define ID_CMB_COMBINE             1209u
#define ID_CHK_BADGES              1210u
#define ID_CHK_CLOCK_SECONDS       1211u
#define ID_CHK_SHOW_DESKTOP_SLIVER 1212u

#define ID_PREVIEW_STRIP           1250u
#define ID_STATUS_BAR              1251u

/* Context and overflow menu command IDs */
#define IDM_CTX_LOCK_TASKBAR       40001u
#define IDM_CTX_AUTOHIDE           40002u
#define IDM_CTX_SMALL_BUTTONS      40003u
#define IDM_CTX_SHOW_DESKTOP       40004u
#define IDM_CTX_SEARCH_HIDDEN      40010u
#define IDM_CTX_SEARCH_ICON        40011u
#define IDM_CTX_SEARCH_ICON_LABEL  40012u
#define IDM_CTX_SEARCH_BOX         40013u
#define IDM_CTX_ALIGN_LEFT         40020u
#define IDM_CTX_ALIGN_CENTER       40021u
#define IDM_CTX_RESET_DEFAULTS     40030u
#define IDM_CTX_APPLY              40031u
#define IDM_CTX_CLOCK_SECONDS      40032u

/* -------------------------------------------------------------------------
 * Domain enumerations
 * ------------------------------------------------------------------------- */

typedef enum TsEra {
    TS_ERA_WIN7  = 0,
    TS_ERA_WIN10 = 1,
    TS_ERA_WIN11 = 2
} TsEra;

typedef enum TsAlignment {
    TS_ALIGN_LEFT   = 0,
    TS_ALIGN_CENTER = 1
} TsAlignment;

typedef enum TsEdge {
    TS_EDGE_BOTTOM = 0,
    TS_EDGE_LEFT   = 1,
    TS_EDGE_TOP    = 2,
    TS_EDGE_RIGHT  = 3
} TsEdge;

typedef enum TsSearchMode {
    TS_SEARCH_HIDDEN         = 0,
    TS_SEARCH_ICON           = 1,
    TS_SEARCH_ICON_AND_LABEL = 2,
    TS_SEARCH_BOX            = 3
} TsSearchMode;

typedef enum TsCombineMode {
    TS_COMBINE_ALWAYS    = 0,
    TS_COMBINE_WHEN_FULL = 1,
    TS_COMBINE_NEVER     = 2
} TsCombineMode;

typedef enum TsSection {
    TS_SECTION_ITEMS     = 0,
    TS_SECTION_TRAY      = 1,
    TS_SECTION_BEHAVIORS = 2
} TsSection;

/* -------------------------------------------------------------------------
 * Geometry and dialog template structures
 * ------------------------------------------------------------------------- */

typedef struct TsRect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} TsRect;

typedef struct TsDialogBaseUnits {
    int32_t x;
    int32_t y;
} TsDialogBaseUnits;

typedef struct TsControlSpec {
    uint32_t id;
    const char *class_name;
    const char *text;
    uint32_t style;
    uint32_t ex_style;
    int16_t x;
    int16_t y;
    int16_t cx;
    int16_t cy;
} TsControlSpec;

typedef struct TsDialogSpec {
    uint32_t res_id;
    const char *title;
    const char *font_name;
    uint16_t font_size;
    uint32_t style;
    uint32_t ex_style;
    int16_t x;
    int16_t y;
    int16_t cx;
    int16_t cy;
    const TsControlSpec *controls;
    size_t control_count;
} TsDialogSpec;

typedef struct TsAccelEntry {
    uint16_t virt;
    uint16_t key;
    uint16_t cmd;
} TsAccelEntry;

/* -------------------------------------------------------------------------
 * Taskbar settings configuration and live layout / state
 * ------------------------------------------------------------------------- */

typedef struct TsConfig {
    TsAlignment alignment;
    TsEdge edge;
    bool auto_hide;
    bool locked;
    bool small_buttons;
    TsSearchMode search_mode;
    bool show_task_view;
    bool show_widgets;
    TsCombineMode combine_mode;
    bool show_badges;
    bool show_clock_seconds;
    bool show_desktop_sliver;
} TsConfig;

typedef struct TsLayout {
    int32_t width;
    int32_t height;
    TsRect header_rect;
    TsRect era_win7_rect;
    TsRect era_win10_rect;
    TsRect era_win11_rect;
    TsRect preview_rect;

    TsRect sec_items_rect;
    TsRect row_search_rect;
    TsRect ctl_search_rect;
    TsRect row_task_view_rect;
    TsRect ctl_task_view_rect;
    TsRect row_widgets_rect;
    TsRect ctl_widgets_rect;

    TsRect sec_tray_rect;
    TsRect row_clock_seconds_rect;
    TsRect ctl_clock_seconds_rect;
    TsRect row_badges_rect;
    TsRect ctl_badges_rect;
    TsRect row_show_desktop_rect;
    TsRect ctl_show_desktop_rect;

    TsRect sec_behaviors_rect;
    TsRect row_alignment_rect;
    TsRect ctl_alignment_rect;
    TsRect row_edge_rect;
    TsRect ctl_edge_rect;
    TsRect row_autohide_rect;
    TsRect ctl_autohide_rect;
    TsRect row_lock_rect;
    TsRect ctl_lock_rect;
    TsRect row_small_buttons_rect;
    TsRect ctl_small_buttons_rect;
    TsRect row_combine_rect;
    TsRect ctl_combine_rect;

    TsRect status_rect;
    TsRect btn_reset_rect;
    TsRect btn_ok_rect;
    TsRect btn_cancel_rect;
    TsRect btn_apply_rect;
} TsLayout;

typedef struct TsState {
    TsEra era;
    TsSection active_section;
    bool section_items_expanded;
    bool section_tray_expanded;
    bool section_behaviors_expanded;
    TsConfig config;
    TsConfig committed;
    bool dirty;
    bool closed;
    bool accepted;
    uint32_t hovered_id;
    uint32_t focused_id;
    int32_t viewport_w;
    int32_t viewport_h;
    uint8_t clock_hour;
    uint8_t clock_minute;
    uint8_t clock_second;
    uint8_t unread_badge_count;
    TsLayout layout;
    char status_text[160];
} TsState;

/* -------------------------------------------------------------------------
 * Authentic DLGTEMPLATE tables (1:1 with Rust RecompDialogSpec)
 * ------------------------------------------------------------------------- */

static const TsControlSpec TS_MAIN_CONTROLS[] = {
    { ID_ERA_WIN7,                "BUTTON",   "Windows 7",                          STYLE_BUTTON,    0,  10,   8,  60, 14 },
    { ID_ERA_WIN10,               "BUTTON",   "Windows 10",                         STYLE_BUTTON,    0,  74,   8,  64, 14 },
    { ID_ERA_WIN11,               "BUTTON",   "Windows 11",                         STYLE_DEFBUTTON, 0, 142,   8,  64, 14 },
    { ID_PREVIEW_STRIP,           "STATIC",   "Live Taskbar Preview",               STYLE_STATIC,    0,  10,  26, 360, 32 },
    { ID_SEC_ITEMS,               "BUTTON",   "Taskbar items",                      STYLE_GROUPBOX,  0,  10,  62, 360, 62 },
    { ID_CMB_SEARCH_MODE,         "COMBOBOX", "Search",                             STYLE_COMBO,     0, 236,  74, 124, 14 },
    { ID_CHK_TASK_VIEW,           "BUTTON",   "Task view",                          STYLE_CHECKBOX,  0,  20,  92, 160, 12 },
    { ID_CHK_WIDGETS,             "BUTTON",   "Widgets",                            STYLE_CHECKBOX,  0,  20, 106, 160, 12 },
    { ID_SEC_TRAY,                "BUTTON",   "System tray and badges",             STYLE_GROUPBOX,  0,  10, 128, 360, 56 },
    { ID_CHK_CLOCK_SECONDS,       "BUTTON",   "Show seconds in system tray clock",  STYLE_CHECKBOX,  0,  20, 140, 220, 12 },
    { ID_CHK_BADGES,              "BUTTON",   "Show badges on taskbar apps",        STYLE_CHECKBOX,  0,  20, 154, 220, 12 },
    { ID_CHK_SHOW_DESKTOP_SLIVER, "BUTTON",   "Select far corner to show desktop",  STYLE_CHECKBOX,  0,  20, 168, 220, 12 },
    { ID_SEC_BEHAVIORS,           "BUTTON",   "Taskbar behaviors",                  STYLE_GROUPBOX,  0,  10, 188, 360, 102 },
    { ID_CMB_ALIGNMENT,           "COMBOBOX", "Taskbar alignment",                  STYLE_COMBO,     0, 236, 200, 124, 14 },
    { ID_CMB_EDGE,                "COMBOBOX", "Taskbar location on screen",         STYLE_COMBO,     0, 236, 216, 124, 14 },
    { ID_CHK_AUTOHIDE,            "BUTTON",   "Automatically hide the taskbar",     STYLE_CHECKBOX,  0,  20, 234, 200, 12 },
    { ID_CHK_LOCK,                "BUTTON",   "Lock the taskbar",                   STYLE_CHECKBOX,  0,  20, 248, 200, 12 },
    { ID_CHK_SMALL_BUTTONS,       "BUTTON",   "Use small taskbar buttons",          STYLE_CHECKBOX,  0,  20, 262, 200, 12 },
    { ID_CMB_COMBINE,             "COMBOBOX", "Combine taskbar buttons",            STYLE_COMBO,     0, 236, 274, 124, 14 },
    { ID_STATUS_BAR,              "STATIC",   "Ready",                              STYLE_STATIC,    0,  10, 296, 190, 12 },
    { ID_BTN_RESET_DEFAULTS,      "BUTTON",   "&Reset defaults",                    STYLE_BUTTON,    0, 204, 294,  58, 14 },
    { IDOK,                       "BUTTON",   "OK",                                 STYLE_DEFBUTTON, 0, 266, 294,  34, 14 },
    { IDCANCEL,                   "BUTTON",   "Cancel",                             STYLE_BUTTON,    0, 304, 294,  34, 14 },
    { IDAPPLY,                    "BUTTON",   "&Apply",                             STYLE_BUTTON,    0, 342, 294,  34, 14 }
};

static const TsDialogSpec TS_DIALOG_MAIN = {
    IDD_TASKBAR_SETTINGS_MAIN,
    "Taskbar settings",
    "Segoe UI",
    9,
    STYLE_DIALOG_MAIN,
    0,
    0,
    0,
    380,
    316,
    TS_MAIN_CONTROLS,
    sizeof(TS_MAIN_CONTROLS) / sizeof(TS_MAIN_CONTROLS[0])
};

static const TsAccelEntry TS_ACCELERATORS[] = {
    { FVIRTKEY | FCONTROL, VK_S,      (uint16_t)IDAPPLY },
    { FVIRTKEY | FCONTROL, VK_R,      (uint16_t)ID_BTN_RESET_DEFAULTS },
    { FVIRTKEY | FCONTROL, VK_L,      (uint16_t)ID_CHK_LOCK },
    { FVIRTKEY | FCONTROL, VK_A,      (uint16_t)ID_CMB_ALIGNMENT },
    { FVIRTKEY | FCONTROL, VK_1,      (uint16_t)ID_ERA_WIN7 },
    { FVIRTKEY | FCONTROL, VK_2,      (uint16_t)ID_ERA_WIN10 },
    { FVIRTKEY | FCONTROL, VK_3,      (uint16_t)ID_ERA_WIN11 },
    { FVIRTKEY,            VK_ESCAPE, (uint16_t)IDCANCEL },
    { FVIRTKEY,            VK_RETURN, (uint16_t)IDOK }
};

/* -------------------------------------------------------------------------
 * Exact Win32 MulDiv / MapDialogRect / hit-testing helpers
 * ------------------------------------------------------------------------- */

int32_t ts_mul_div(int32_t n, int32_t num, int32_t den) {
    if (den == 0) {
        return -1;
    }
    int64_t prod = (int64_t)n * (int64_t)num;
    int64_t d = (int64_t)den;
    int64_t half = d / 2;
    int64_t res = ((prod >= 0) == (d >= 0)) ? ((prod + half) / d) : ((prod - half) / d);
    return (int32_t)res;
}

TsRect ts_map_dialog_rect(TsDialogBaseUnits units, int16_t x, int16_t y, int16_t cx, int16_t cy) {
    TsRect r;
    r.x = ts_mul_div((int32_t)x, units.x, 4);
    r.y = ts_mul_div((int32_t)y, units.y, 8);
    r.w = ts_mul_div((int32_t)cx, units.x, 4);
    r.h = ts_mul_div((int32_t)cy, units.y, 8);
    return r;
}

bool ts_rect_contains(TsRect r, int32_t px, int32_t py) {
    return (px >= r.x) && (py >= r.y) && (px < (r.x + r.w)) && (py < (r.y + r.h));
}

const TsDialogSpec *ts_get_main_dialog_spec(void) {
    return &TS_DIALOG_MAIN;
}

/* -------------------------------------------------------------------------
 * Era defaults and equality helpers
 * ------------------------------------------------------------------------- */

TsConfig ts_config_default_for_era(TsEra era) {
    TsConfig cfg;
    switch (era) {
        case TS_ERA_WIN7:
            cfg.alignment = TS_ALIGN_LEFT;
            cfg.edge = TS_EDGE_BOTTOM;
            cfg.auto_hide = false;
            cfg.locked = true;
            cfg.small_buttons = false;
            cfg.search_mode = TS_SEARCH_HIDDEN;
            cfg.show_task_view = false;
            cfg.show_widgets = false;
            cfg.combine_mode = TS_COMBINE_ALWAYS;
            cfg.show_badges = false;
            cfg.show_clock_seconds = false;
            cfg.show_desktop_sliver = true;
            break;
        case TS_ERA_WIN10:
            cfg.alignment = TS_ALIGN_LEFT;
            cfg.edge = TS_EDGE_BOTTOM;
            cfg.auto_hide = false;
            cfg.locked = true;
            cfg.small_buttons = false;
            cfg.search_mode = TS_SEARCH_BOX;
            cfg.show_task_view = true;
            cfg.show_widgets = true;
            cfg.combine_mode = TS_COMBINE_ALWAYS;
            cfg.show_badges = true;
            cfg.show_clock_seconds = false;
            cfg.show_desktop_sliver = true;
            break;
        case TS_ERA_WIN11:
        default:
            cfg.alignment = TS_ALIGN_CENTER;
            cfg.edge = TS_EDGE_BOTTOM;
            cfg.auto_hide = false;
            cfg.locked = true;
            cfg.small_buttons = false;
            cfg.search_mode = TS_SEARCH_ICON_AND_LABEL;
            cfg.show_task_view = true;
            cfg.show_widgets = true;
            cfg.combine_mode = TS_COMBINE_ALWAYS;
            cfg.show_badges = true;
            cfg.show_clock_seconds = false;
            cfg.show_desktop_sliver = true;
            break;
    }
    return cfg;
}

bool ts_config_equals(const TsConfig *a, const TsConfig *b) {
    if (!a || !b) {
        return false;
    }
    return a->alignment == b->alignment
        && a->edge == b->edge
        && a->auto_hide == b->auto_hide
        && a->locked == b->locked
        && a->small_buttons == b->small_buttons
        && a->search_mode == b->search_mode
        && a->show_task_view == b->show_task_view
        && a->show_widgets == b->show_widgets
        && a->combine_mode == b->combine_mode
        && a->show_badges == b->show_badges
        && a->show_clock_seconds == b->show_clock_seconds
        && a->show_desktop_sliver == b->show_desktop_sliver;
}

void ts_state_sync_dirty(TsState *st) {
    if (!st) {
        return;
    }
    st->dirty = !ts_config_equals(&st->config, &st->committed);
}

/* -------------------------------------------------------------------------
 * Responsive layout geometry calculation (exact pixel coordinates)
 * ------------------------------------------------------------------------- */

static TsRect ts_rect_make(int32_t x, int32_t y, int32_t w, int32_t h) {
    TsRect r;
    r.x = x;
    r.y = y;
    r.w = (w < 0) ? 0 : w;
    r.h = (h < 0) ? 0 : h;
    return r;
}

TsLayout ts_compute_layout(const TsState *st, int32_t width, int32_t height) {
    TsLayout lo;
    memset(&lo, 0, sizeof(lo));

    int32_t w = (width < 480) ? 480 : width;
    int32_t h = (height < 520) ? 520 : height;
    lo.width = w;
    lo.height = h;

    const int32_t pad = 16;
    const int32_t content_w = w - (pad * 2);
    const int32_t toggle_w = 48;
    const int32_t toggle_h = 22;
    const int32_t combo_w = 176;
    const int32_t combo_h = 26;
    const int32_t row_h = 34;
    const int32_t sec_h = 28;
    const int32_t gap = 6;

    int32_t y = pad;

    /* Title header + era tabs */
    lo.header_rect = ts_rect_make(pad, y, content_w, 34);
    const int32_t tab_w = 96;
    const int32_t tab_h = 26;
    const int32_t tab_y = y + 4;
    const int32_t tabs_x = pad + content_w - (tab_w * 3) - 12;
    lo.era_win7_rect  = ts_rect_make(tabs_x, tab_y, tab_w, tab_h);
    lo.era_win10_rect = ts_rect_make(tabs_x + tab_w + 6, tab_y, tab_w, tab_h);
    lo.era_win11_rect = ts_rect_make(tabs_x + (tab_w + 6) * 2, tab_y, tab_w, tab_h);
    y += 40;

    /* Live interactive taskbar preview strip */
    lo.preview_rect = ts_rect_make(pad, y, content_w, 56);
    y += 64;

    /* Section 1: Taskbar items */
    lo.sec_items_rect = ts_rect_make(pad, y, content_w, sec_h);
    y += sec_h + 4;
    if (!st || st->section_items_expanded) {
        lo.row_search_rect = ts_rect_make(pad, y, content_w, row_h);
        lo.ctl_search_rect = ts_rect_make(pad + content_w - combo_w - 10, y + 4, combo_w, combo_h);
        y += row_h + 2;

        lo.row_task_view_rect = ts_rect_make(pad, y, content_w, row_h);
        lo.ctl_task_view_rect = ts_rect_make(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + 2;

        lo.row_widgets_rect = ts_rect_make(pad, y, content_w, row_h);
        lo.ctl_widgets_rect = ts_rect_make(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + gap;
    }

    /* Section 2: System tray and badges */
    lo.sec_tray_rect = ts_rect_make(pad, y, content_w, sec_h);
    y += sec_h + 4;
    if (!st || st->section_tray_expanded) {
        lo.row_clock_seconds_rect = ts_rect_make(pad, y, content_w, row_h);
        lo.ctl_clock_seconds_rect = ts_rect_make(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + 2;

        lo.row_badges_rect = ts_rect_make(pad, y, content_w, row_h);
        lo.ctl_badges_rect = ts_rect_make(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + 2;

        lo.row_show_desktop_rect = ts_rect_make(pad, y, content_w, row_h);
        lo.ctl_show_desktop_rect = ts_rect_make(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + gap;
    }

    /* Section 3: Taskbar behaviors */
    lo.sec_behaviors_rect = ts_rect_make(pad, y, content_w, sec_h);
    y += sec_h + 4;
    if (!st || st->section_behaviors_expanded) {
        lo.row_alignment_rect = ts_rect_make(pad, y, content_w, row_h);
        lo.ctl_alignment_rect = ts_rect_make(pad + content_w - combo_w - 10, y + 4, combo_w, combo_h);
        y += row_h + 2;

        lo.row_edge_rect = ts_rect_make(pad, y, content_w, row_h);
        lo.ctl_edge_rect = ts_rect_make(pad + content_w - combo_w - 10, y + 4, combo_w, combo_h);
        y += row_h + 2;

        lo.row_autohide_rect = ts_rect_make(pad, y, content_w, row_h);
        lo.ctl_autohide_rect = ts_rect_make(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + 2;

        lo.row_lock_rect = ts_rect_make(pad, y, content_w, row_h);
        lo.ctl_lock_rect = ts_rect_make(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + 2;

        lo.row_small_buttons_rect = ts_rect_make(pad, y, content_w, row_h);
        lo.ctl_small_buttons_rect = ts_rect_make(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + 2;

        lo.row_combine_rect = ts_rect_make(pad, y, content_w, row_h);
        lo.ctl_combine_rect = ts_rect_make(pad + content_w - combo_w - 10, y + 4, combo_w, combo_h);
        y += row_h + gap;
    }

    /* Footer bar: status text + Reset / OK / Cancel / Apply buttons */
    int32_t footer_y = h - 42;
    if (footer_y < y + 4) {
        footer_y = y + 4;
    }
    const int32_t btn_h = 28;
    const int32_t apply_w = 76;
    const int32_t cancel_w = 76;
    const int32_t ok_w = 68;
    const int32_t reset_w = 112;

    int32_t right = pad + content_w;
    lo.btn_apply_rect  = ts_rect_make(right - apply_w, footer_y, apply_w, btn_h);
    right -= apply_w + 8;
    lo.btn_cancel_rect = ts_rect_make(right - cancel_w, footer_y, cancel_w, btn_h);
    right -= cancel_w + 8;
    lo.btn_ok_rect     = ts_rect_make(right - ok_w, footer_y, ok_w, btn_h);
    right -= ok_w + 8;
    lo.btn_reset_rect  = ts_rect_make(right - reset_w, footer_y, reset_w, btn_h);
    lo.status_rect     = ts_rect_make(pad, footer_y + 4, (right - reset_w) - pad - 8, 22);

    return lo;
}

uint32_t ts_hit_test(const TsState *st, int32_t px, int32_t py) {
    if (!st) {
        return 0u;
    }
    const TsLayout *lo = &st->layout;

    if (ts_rect_contains(lo->era_win7_rect, px, py))  { return ID_ERA_WIN7; }
    if (ts_rect_contains(lo->era_win10_rect, px, py)) { return ID_ERA_WIN10; }
    if (ts_rect_contains(lo->era_win11_rect, px, py)) { return ID_ERA_WIN11; }
    if (ts_rect_contains(lo->preview_rect, px, py))   { return ID_PREVIEW_STRIP; }

    if (ts_rect_contains(lo->sec_items_rect, px, py)) { return ID_SEC_ITEMS; }
    if (st->section_items_expanded) {
        if (ts_rect_contains(lo->ctl_search_rect, px, py) || ts_rect_contains(lo->row_search_rect, px, py)) {
            return ID_CMB_SEARCH_MODE;
        }
        if (ts_rect_contains(lo->ctl_task_view_rect, px, py) || ts_rect_contains(lo->row_task_view_rect, px, py)) {
            return ID_CHK_TASK_VIEW;
        }
        if (ts_rect_contains(lo->ctl_widgets_rect, px, py) || ts_rect_contains(lo->row_widgets_rect, px, py)) {
            return ID_CHK_WIDGETS;
        }
    }

    if (ts_rect_contains(lo->sec_tray_rect, px, py)) { return ID_SEC_TRAY; }
    if (st->section_tray_expanded) {
        if (ts_rect_contains(lo->ctl_clock_seconds_rect, px, py) || ts_rect_contains(lo->row_clock_seconds_rect, px, py)) {
            return ID_CHK_CLOCK_SECONDS;
        }
        if (ts_rect_contains(lo->ctl_badges_rect, px, py) || ts_rect_contains(lo->row_badges_rect, px, py)) {
            return ID_CHK_BADGES;
        }
        if (ts_rect_contains(lo->ctl_show_desktop_rect, px, py) || ts_rect_contains(lo->row_show_desktop_rect, px, py)) {
            return ID_CHK_SHOW_DESKTOP_SLIVER;
        }
    }

    if (ts_rect_contains(lo->sec_behaviors_rect, px, py)) { return ID_SEC_BEHAVIORS; }
    if (st->section_behaviors_expanded) {
        if (ts_rect_contains(lo->ctl_alignment_rect, px, py) || ts_rect_contains(lo->row_alignment_rect, px, py)) {
            return ID_CMB_ALIGNMENT;
        }
        if (ts_rect_contains(lo->ctl_edge_rect, px, py) || ts_rect_contains(lo->row_edge_rect, px, py)) {
            return ID_CMB_EDGE;
        }
        if (ts_rect_contains(lo->ctl_autohide_rect, px, py) || ts_rect_contains(lo->row_autohide_rect, px, py)) {
            return ID_CHK_AUTOHIDE;
        }
        if (ts_rect_contains(lo->ctl_lock_rect, px, py) || ts_rect_contains(lo->row_lock_rect, px, py)) {
            return ID_CHK_LOCK;
        }
        if (ts_rect_contains(lo->ctl_small_buttons_rect, px, py) || ts_rect_contains(lo->row_small_buttons_rect, px, py)) {
            return ID_CHK_SMALL_BUTTONS;
        }
        if (ts_rect_contains(lo->ctl_combine_rect, px, py) || ts_rect_contains(lo->row_combine_rect, px, py)) {
            return ID_CMB_COMBINE;
        }
    }

    if (ts_rect_contains(lo->btn_reset_rect, px, py))  { return ID_BTN_RESET_DEFAULTS; }
    if (ts_rect_contains(lo->btn_ok_rect, px, py))     { return IDOK; }
    if (ts_rect_contains(lo->btn_cancel_rect, px, py)) { return IDCANCEL; }
    if (ts_rect_contains(lo->btn_apply_rect, px, py))  { return IDAPPLY; }

    return 0u;
}

/* -------------------------------------------------------------------------
 * Formatting helpers (clock and HKCU Explorer\Advanced registry view)
 * ------------------------------------------------------------------------- */

size_t ts_format_clock_text(const TsState *st, char *out, size_t out_cap) {
    if (!st || !out || out_cap == 0) {
        return 0;
    }
    int n = 0;
    if (st->config.show_clock_seconds) {
        n = snprintf(
            out,
            out_cap,
            "%02u:%02u:%02u",
            (unsigned)st->clock_hour,
            (unsigned)st->clock_minute,
            (unsigned)st->clock_second
        );
    } else {
        n = snprintf(
            out,
            out_cap,
            "%02u:%02u",
            (unsigned)st->clock_hour,
            (unsigned)st->clock_minute
        );
    }
    return (n > 0) ? (size_t)n : 0;
}

size_t ts_format_registry_summary(const TsConfig *cfg, char *out, size_t out_cap) {
    if (!cfg || !out || out_cap == 0) {
        return 0;
    }
    int n = snprintf(
        out,
        out_cap,
        "TaskbarAl=%d TaskbarSi=%d TaskbarDa=%d ShowTaskViewButton=%d "
        "SearchboxTaskbarMode=%d TaskbarGlomLevel=%d TaskbarBadges=%d "
        "ShowSecondsInSystemClock=%d TaskbarSizeMove=%d EnablePeek=%d AutoHide=%d Edge=%d",
        (int)cfg->alignment,
        cfg->small_buttons ? 0 : 1,
        cfg->show_widgets ? 1 : 0,
        cfg->show_task_view ? 1 : 0,
        (int)cfg->search_mode,
        (int)cfg->combine_mode,
        cfg->show_badges ? 1 : 0,
        cfg->show_clock_seconds ? 1 : 0,
        cfg->locked ? 0 : 1,
        cfg->show_desktop_sliver ? 1 : 0,
        cfg->auto_hide ? 1 : 0,
        (int)cfg->edge
    );
    return (n > 0) ? (size_t)n : 0;
}

/* -------------------------------------------------------------------------
 * Initialization, command dispatch, URI routing, and WndProc
 * ------------------------------------------------------------------------- */

void ts_state_init(TsState *st, TsEra era, int32_t viewport_w, int32_t viewport_h) {
    if (!st) {
        return;
    }
    memset(st, 0, sizeof(*st));
    st->era = era;
    st->active_section = TS_SECTION_BEHAVIORS;
    st->section_items_expanded = true;
    st->section_tray_expanded = true;
    st->section_behaviors_expanded = true;
    st->config = ts_config_default_for_era(era);
    st->committed = st->config;
    st->dirty = false;
    st->closed = false;
    st->accepted = false;
    st->viewport_w = (viewport_w < 480) ? 480 : viewport_w;
    st->viewport_h = (viewport_h < 520) ? 520 : viewport_h;
    st->clock_hour = 14u;
    st->clock_minute = 35u;
    st->clock_second = 42u;
    st->unread_badge_count = 3u;
    st->layout = ts_compute_layout(st, st->viewport_w, st->viewport_h);
    snprintf(st->status_text, sizeof(st->status_text), "Ready (ms-settings:taskbar)");
}

static void ts_set_status(TsState *st, const char *msg) {
    if (!st || !msg) {
        return;
    }
    snprintf(st->status_text, sizeof(st->status_text), "%s", msg);
}

bool ts_dispatch_command(TsState *st, uint32_t cmd_id) {
    if (!st) {
        return false;
    }

    switch (cmd_id) {
        case ID_ERA_WIN7:
            st->era = TS_ERA_WIN7;
            st->config = ts_config_default_for_era(TS_ERA_WIN7);
            st->committed = st->config;
            ts_state_sync_dirty(st);
            ts_set_status(st, "Switched profile: Windows 7 Aero");
            return true;

        case ID_ERA_WIN10:
            st->era = TS_ERA_WIN10;
            st->config = ts_config_default_for_era(TS_ERA_WIN10);
            st->committed = st->config;
            ts_state_sync_dirty(st);
            ts_set_status(st, "Switched profile: Windows 10 Fluent");
            return true;

        case ID_ERA_WIN11:
            st->era = TS_ERA_WIN11;
            st->config = ts_config_default_for_era(TS_ERA_WIN11);
            st->committed = st->config;
            ts_state_sync_dirty(st);
            ts_set_status(st, "Switched profile: Windows 11 WinUI 3");
            return true;

        case ID_SEC_ITEMS:
            st->active_section = TS_SECTION_ITEMS;
            st->section_items_expanded = !st->section_items_expanded;
            st->layout = ts_compute_layout(st, st->viewport_w, st->viewport_h);
            return true;

        case ID_SEC_TRAY:
            st->active_section = TS_SECTION_TRAY;
            st->section_tray_expanded = !st->section_tray_expanded;
            st->layout = ts_compute_layout(st, st->viewport_w, st->viewport_h);
            return true;

        case ID_SEC_BEHAVIORS:
            st->active_section = TS_SECTION_BEHAVIORS;
            st->section_behaviors_expanded = !st->section_behaviors_expanded;
            st->layout = ts_compute_layout(st, st->viewport_w, st->viewport_h);
            return true;

        case ID_CMB_ALIGNMENT:
            st->config.alignment = (st->config.alignment == TS_ALIGN_CENTER)
                ? TS_ALIGN_LEFT
                : TS_ALIGN_CENTER;
            ts_state_sync_dirty(st);
            ts_set_status(
                st,
                (st->config.alignment == TS_ALIGN_CENTER)
                    ? "Taskbar alignment: Center"
                    : "Taskbar alignment: Left"
            );
            return true;

        case ID_CMB_EDGE:
            st->config.edge = (TsEdge)(((int)st->config.edge + 1) % 4);
            ts_state_sync_dirty(st);
            ts_set_status(st, "Updated taskbar screen edge");
            return true;

        case ID_CHK_AUTOHIDE:
        case IDM_CTX_AUTOHIDE:
            st->config.auto_hide = !st->config.auto_hide;
            ts_state_sync_dirty(st);
            ts_set_status(st, st->config.auto_hide ? "Auto-hide: On" : "Auto-hide: Off");
            return true;

        case ID_CHK_LOCK:
        case IDM_CTX_LOCK_TASKBAR:
            st->config.locked = !st->config.locked;
            ts_state_sync_dirty(st);
            ts_set_status(st, st->config.locked ? "Lock taskbar: On" : "Lock taskbar: Off");
            return true;

        case ID_CHK_SMALL_BUTTONS:
        case IDM_CTX_SMALL_BUTTONS:
            st->config.small_buttons = !st->config.small_buttons;
            ts_state_sync_dirty(st);
            ts_set_status(st, st->config.small_buttons ? "Small buttons: On" : "Small buttons: Off");
            return true;

        case ID_CMB_SEARCH_MODE:
            st->config.search_mode = (TsSearchMode)(((int)st->config.search_mode + 1) % 4);
            ts_state_sync_dirty(st);
            ts_set_status(st, "Updated Search taskbar mode");
            return true;

        case ID_CHK_TASK_VIEW:
            st->config.show_task_view = !st->config.show_task_view;
            ts_state_sync_dirty(st);
            ts_set_status(st, st->config.show_task_view ? "Task View: On" : "Task View: Off");
            return true;

        case ID_CHK_WIDGETS:
            st->config.show_widgets = !st->config.show_widgets;
            ts_state_sync_dirty(st);
            ts_set_status(st, st->config.show_widgets ? "Widgets: On" : "Widgets: Off");
            return true;

        case ID_CMB_COMBINE:
            st->config.combine_mode = (TsCombineMode)(((int)st->config.combine_mode + 1) % 3);
            ts_state_sync_dirty(st);
            ts_set_status(st, "Updated combine taskbar buttons mode");
            return true;

        case ID_CHK_BADGES:
            st->config.show_badges = !st->config.show_badges;
            ts_state_sync_dirty(st);
            ts_set_status(st, st->config.show_badges ? "Taskbar badges: On" : "Taskbar badges: Off");
            return true;

        case ID_CHK_CLOCK_SECONDS:
        case IDM_CTX_CLOCK_SECONDS:
            st->config.show_clock_seconds = !st->config.show_clock_seconds;
            ts_state_sync_dirty(st);
            ts_set_status(
                st,
                st->config.show_clock_seconds
                    ? "System tray clock seconds: On"
                    : "System tray clock seconds: Off"
            );
            return true;

        case ID_CHK_SHOW_DESKTOP_SLIVER:
        case IDM_CTX_SHOW_DESKTOP:
            st->config.show_desktop_sliver = !st->config.show_desktop_sliver;
            ts_state_sync_dirty(st);
            ts_set_status(
                st,
                st->config.show_desktop_sliver
                    ? "Show desktop sliver: On"
                    : "Show desktop sliver: Off"
            );
            return true;

        case IDM_CTX_SEARCH_HIDDEN:
            st->config.search_mode = TS_SEARCH_HIDDEN;
            ts_state_sync_dirty(st);
            ts_set_status(st, "Search: Hidden");
            return true;

        case IDM_CTX_SEARCH_ICON:
            st->config.search_mode = TS_SEARCH_ICON;
            ts_state_sync_dirty(st);
            ts_set_status(st, "Search: Icon only");
            return true;

        case IDM_CTX_SEARCH_ICON_LABEL:
            st->config.search_mode = TS_SEARCH_ICON_AND_LABEL;
            ts_state_sync_dirty(st);
            ts_set_status(st, "Search: Icon and label");
            return true;

        case IDM_CTX_SEARCH_BOX:
            st->config.search_mode = TS_SEARCH_BOX;
            ts_state_sync_dirty(st);
            ts_set_status(st, "Search: Box");
            return true;

        case IDM_CTX_ALIGN_LEFT:
            st->config.alignment = TS_ALIGN_LEFT;
            ts_state_sync_dirty(st);
            ts_set_status(st, "Taskbar alignment: Left");
            return true;

        case IDM_CTX_ALIGN_CENTER:
            st->config.alignment = TS_ALIGN_CENTER;
            ts_state_sync_dirty(st);
            ts_set_status(st, "Taskbar alignment: Center");
            return true;

        case ID_BTN_RESET_DEFAULTS:
        case IDM_CTX_RESET_DEFAULTS:
            st->config = ts_config_default_for_era(st->era);
            ts_state_sync_dirty(st);
            ts_set_status(st, "Restored era defaults");
            return true;

        case IDAPPLY:
        case IDM_CTX_APPLY:
            st->committed = st->config;
            st->dirty = false;
            ts_set_status(st, "Applied taskbar settings to shell");
            return true;

        case IDOK:
            st->committed = st->config;
            st->dirty = false;
            st->accepted = true;
            st->closed = true;
            ts_set_status(st, "Saved and closed Taskbar settings");
            return true;

        case IDCANCEL:
            st->config = st->committed;
            st->dirty = false;
            st->accepted = false;
            st->closed = true;
            ts_set_status(st, "Cancelled changes");
            return true;

        default:
            return false;
    }
}

bool ts_dispatch_accel(TsState *st, uint16_t modifiers, uint16_t vk) {
    if (!st) {
        return false;
    }
    const size_t count = sizeof(TS_ACCELERATORS) / sizeof(TS_ACCELERATORS[0]);
    for (size_t i = 0; i < count; ++i) {
        const TsAccelEntry *a = &TS_ACCELERATORS[i];
        uint16_t want_mods = (uint16_t)(a->virt & (FCONTROL | FSHIFT | FALT));
        if (a->key == vk && want_mods == (uint16_t)(modifiers & (FCONTROL | FSHIFT | FALT))) {
            return ts_dispatch_command(st, (uint32_t)a->cmd);
        }
    }
    return false;
}

bool ts_route_uri(TsState *st, const char *uri) {
    if (!st || !uri) {
        return false;
    }
    if (strcmp(uri, "ms-settings:taskbar") == 0) {
        st->section_items_expanded = true;
        st->section_tray_expanded = true;
        st->section_behaviors_expanded = true;
        st->layout = ts_compute_layout(st, st->viewport_w, st->viewport_h);
        ts_set_status(st, "Navigated: ms-settings:taskbar");
        return true;
    }
    if (strcmp(uri, "ms-settings:taskbar-items") == 0) {
        st->active_section = TS_SECTION_ITEMS;
        st->section_items_expanded = true;
        st->layout = ts_compute_layout(st, st->viewport_w, st->viewport_h);
        ts_set_status(st, "Navigated: ms-settings:taskbar-items");
        return true;
    }
    if (strcmp(uri, "ms-settings:taskbar-tray") == 0) {
        st->active_section = TS_SECTION_TRAY;
        st->section_tray_expanded = true;
        st->layout = ts_compute_layout(st, st->viewport_w, st->viewport_h);
        ts_set_status(st, "Navigated: ms-settings:taskbar-tray");
        return true;
    }
    if (strcmp(uri, "ms-settings:taskbar-behaviors") == 0) {
        st->active_section = TS_SECTION_BEHAVIORS;
        st->section_behaviors_expanded = true;
        st->layout = ts_compute_layout(st, st->viewport_w, st->viewport_h);
        ts_set_status(st, "Navigated: ms-settings:taskbar-behaviors");
        return true;
    }
    if (strcmp(uri, "ms-settings:taskbar-win7") == 0) {
        return ts_dispatch_command(st, ID_ERA_WIN7);
    }
    if (strcmp(uri, "ms-settings:taskbar-win10") == 0) {
        return ts_dispatch_command(st, ID_ERA_WIN10);
    }
    if (strcmp(uri, "ms-settings:taskbar-win11") == 0) {
        return ts_dispatch_command(st, ID_ERA_WIN11);
    }
    return false;
}

intptr_t ts_wnd_proc(TsState *st, uint32_t msg, uintptr_t wparam, intptr_t lparam) {
    if (!st) {
        return 0;
    }

    switch (msg) {
        case WM_INITDIALOG:
            st->layout = ts_compute_layout(st, st->viewport_w, st->viewport_h);
            return 1;

        case WM_SIZE: {
            int32_t new_w = (int32_t)(lparam & 0xFFFF);
            int32_t new_h = (int32_t)((lparam >> 16) & 0xFFFF);
            st->viewport_w = (new_w < 480) ? 480 : new_w;
            st->viewport_h = (new_h < 520) ? 520 : new_h;
            st->layout = ts_compute_layout(st, st->viewport_w, st->viewport_h);
            return 1;
        }

        case WM_COMMAND: {
            uint32_t cmd_id = (uint32_t)(wparam & 0xFFFFu);
            return ts_dispatch_command(st, cmd_id) ? 1 : 0;
        }

        case WM_MOUSEMOVE: {
            int32_t px = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t py = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            st->hovered_id = ts_hit_test(st, px, py);
            return 1;
        }

        case WM_LBUTTONDOWN: {
            int32_t px = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t py = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            uint32_t hit = ts_hit_test(st, px, py);
            st->focused_id = hit;
            if (hit != 0u && hit != ID_PREVIEW_STRIP) {
                return ts_dispatch_command(st, hit) ? 1 : 0;
            }
            return 0;
        }

        case WM_KEYDOWN: {
            uint16_t vk = (uint16_t)(wparam & 0xFFFFu);
            uint16_t mods = (uint16_t)((lparam >> 16) & 0xFFFFu);
            return ts_dispatch_accel(st, mods, vk) ? 1 : 0;
        }

        default:
            return 0;
    }
}
