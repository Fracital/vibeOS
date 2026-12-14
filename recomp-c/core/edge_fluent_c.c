/*
 * Reference C11 implementation of Windows 11 Microsoft Edge (msedge.exe)
 * Authentic Fluent UI shell, layout, hit-testing, state machine, and RGBA32
 * software rasterizer.
 *
 * Design highlights:
 *  - Single merged titlebar and Fluent tab strip (WM_NCCALCSIZE returns 0,
 *    zero double titlebar, Win11 Min/Max/Close caption buttons integrated
 *    directly into the tab strip band)
 *  - Full-width content viewport with zero right-sidebar C/S/T/D icon blobs
 *  - Pill-shaped Fluent omnibox with URL/search resolution, security badge,
 *    and inline Favorites star toggle
 *  - Subtle scenic Bing gradient New Tab Page (edge://newtab) with:
 *      * 4-color Microsoft Start logo (2x2 squares)
 *      * Crisp shadowed pill search bar with magnifying glass, microphone,
 *        and Copilot glyphs
 *      * Clean white rounded quick-link cards with hover elevation
 *  - Tab lifecycle (new, close, reopen closed stack, duplicate, pin, mute,
 *    per-tab back/forward history, zoom, InPrivate mode, Light/Dark Mica)
 *  - Win32 WndProc dispatch (WM_CREATE, WM_SIZE, WM_NCCALCSIZE, WM_NCHITTEST,
 *    WM_COMMAND, WM_KEYDOWN, WM_CHAR, WM_MOUSEMOVE, WM_LBUTTONDOWN,
 *    WM_LBUTTONUP, WM_LBUTTONDBLCLK, WM_MOUSEWHEEL, WM_PAINT, WM_CLOSE)
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* PE metadata and Win32 window class constants                              */
/* ------------------------------------------------------------------------- */

#define EDGE_PE_FILE_NAME           "msedge.exe"
#define EDGE_PE_PRODUCT_NAME        "Microsoft Edge"
#define EDGE_PE_FILE_VERSION        "131.0.2903.86"
#define EDGE_PE_CHROMIUM_VERSION    "131.0.6778.109"
#define EDGE_PE_IMAGE_BYTES         4291648u
#define EDGE_PE_ENTRY_RVA           0x000B8F20u

#define EDGE_CLASS_WIDGET_WIN       "Chrome_WidgetWin_1"
#define EDGE_CLASS_RENDER_HOST      "Chrome_RenderWidgetHostHWND"
#define EDGE_CLASS_TAB_STRIP        "EdgeFluentTabStrip"
#define EDGE_CLASS_OMNIBOX          "EdgeOmniboxView"

#define EDGE_URL_NEWTAB             "edge://newtab"
#define EDGE_URL_SETTINGS           "edge://settings"
#define EDGE_URL_HISTORY            "edge://history"
#define EDGE_URL_DOWNLOADS          "edge://downloads"
#define EDGE_URL_VERSION            "edge://version"
#define EDGE_URL_FAVORITES          "edge://favorites"

/* Architectural invariants: single merged titlebar, no right sidebar blobs. */
#define EDGE_DOUBLE_TITLEBAR        0u
#define EDGE_RIGHT_SIDEBAR_BLOBS    0u

/* ------------------------------------------------------------------------- */
/* Win32 message constants                                                   */
/* ------------------------------------------------------------------------- */

#define WM_CREATE                   0x0001u
#define WM_DESTROY                  0x0002u
#define WM_SIZE                     0x0005u
#define WM_ACTIVATE                 0x0006u
#define WM_SETFOCUS                 0x0007u
#define WM_KILLFOCUS                0x0008u
#define WM_PAINT                    0x000Fu
#define WM_CLOSE                    0x0010u
#define WM_ERASEBKGND               0x0014u
#define WM_NCCALCSIZE               0x0083u
#define WM_NCHITTEST                0x0084u
#define WM_KEYDOWN                  0x0100u
#define WM_KEYUP                    0x0101u
#define WM_CHAR                     0x0102u
#define WM_COMMAND                  0x0111u
#define WM_SYSCOMMAND               0x0112u
#define WM_TIMER                    0x0113u
#define WM_MOUSEMOVE                0x0200u
#define WM_LBUTTONDOWN              0x0201u
#define WM_LBUTTONUP                0x0202u
#define WM_LBUTTONDBLCLK            0x0203u
#define WM_RBUTTONDOWN              0x0204u
#define WM_RBUTTONUP                0x0205u
#define WM_MOUSEWHEEL               0x020Au
#define WM_DPICHANGED               0x02E0u
#define WM_THEMECHANGED             0x031Au
#define WM_USER                     0x0400u

/* ------------------------------------------------------------------------- */
/* Win32 WM_NCHITTEST return codes                                           */
/* ------------------------------------------------------------------------- */

#define HTNOWHERE                   0
#define HTCLIENT                    1
#define HTCAPTION                   2
#define HTMINBUTTON                 8
#define HTMAXBUTTON                 9
#define HTLEFT                      10
#define HTRIGHT                     11
#define HTTOP                       12
#define HTTOPLEFT                   13
#define HTTOPRIGHT                  14
#define HTBOTTOM                    15
#define HTBOTTOMLEFT                16
#define HTBOTTOMRIGHT               17
#define HTCLOSE                     20

/* ------------------------------------------------------------------------- */
/* Win32 WM_SYSCOMMAND and virtual key constants                             */
/* ------------------------------------------------------------------------- */

#define SC_MINIMIZE                 0xF020u
#define SC_MAXIMIZE                 0xF030u
#define SC_CLOSE                    0xF060u
#define SC_RESTORE                  0xF120u

#define VK_BACK                     0x08u
#define VK_TAB                      0x09u
#define VK_RETURN                   0x0Du
#define VK_ESCAPE                   0x1Bu
#define VK_LEFT                     0x25u
#define VK_UP                       0x26u
#define VK_RIGHT                    0x27u
#define VK_DOWN                     0x28u
#define VK_DELETE                   0x2Eu
#define VK_F5                       0x74u
#define VK_F6                       0x75u
#define VK_F11                      0x7Au
#define VK_OEM_PLUS                 0xBBu
#define VK_OEM_MINUS                0xBDu

#define MK_LBUTTON                  0x0001u
#define MK_SHIFT                    0x0004u
#define MK_CONTROL                  0x0008u

/* ------------------------------------------------------------------------- */
/* Edge command, dialog, and control IDs                                     */
/* ------------------------------------------------------------------------- */

#define ID_NEW_TAB                  41001u
#define ID_NEW_WINDOW               41002u
#define ID_NEW_INPRIVATE            41003u
#define ID_CLOSE_TAB                41004u
#define ID_REOPEN_CLOSED_TAB        41005u
#define ID_DUPLICATE_TAB            41006u
#define ID_PIN_TAB                  41007u
#define ID_MUTE_TAB                 41008u
#define ID_CLOSE_OTHER_TABS         41009u
#define ID_NEXT_TAB                 41011u
#define ID_PREV_TAB                 41012u

#define ID_NAV_BACK                 41020u
#define ID_NAV_FORWARD              41021u
#define ID_NAV_RELOAD               41022u
#define ID_NAV_STOP                 41023u
#define ID_NAV_HOME                 41024u
#define ID_FOCUS_OMNIBOX            41025u
#define ID_FOCUS_NTP_SEARCH         41026u

#define ID_ADD_FAVORITE             41030u
#define ID_TOGGLE_FAVORITES_BAR     41031u
#define ID_OPEN_FAVORITES           41032u

#define ID_OPEN_DOWNLOADS           41040u
#define ID_OPEN_HISTORY             41041u
#define ID_OPEN_MENU                41042u
#define ID_OPEN_SETTINGS            41044u
#define ID_OPEN_PROFILE             41045u
#define ID_OPEN_COPILOT_PROMPT      41046u
#define ID_VOICE_SEARCH             41047u

#define ID_ZOOM_IN                  41050u
#define ID_ZOOM_OUT                 41051u
#define ID_ZOOM_RESET               41052u
#define ID_TOGGLE_THEME             41053u
#define ID_TOGGLE_FULLSCREEN        41058u

#define ID_WINDOW_MINIMIZE          41080u
#define ID_WINDOW_MAXIMIZE          41081u
#define ID_WINDOW_CLOSE             41082u

#define ID_ABOUT_EDGE               41070u
#define ID_EXIT                     41071u

#define IDD_ADD_FAVORITE            5001u
#define IDD_DOWNLOADS_FLYOUT        5002u
#define IDD_HISTORY_FLYOUT          5003u
#define IDD_SETTINGS_FLYOUT         5004u
#define IDD_ABOUT_EDGE              5006u

#define IDC_TAB_STRIP               5100u
#define IDC_OMNIBOX_EDIT            5101u
#define IDC_NTP_SEARCH_EDIT         5102u
#define IDC_FAVORITES_BAR           5103u
#define IDC_CONTENT_VIEW            5104u

/* ------------------------------------------------------------------------- */
/* Fluent layout geometry constants (100% DPI / 96 DPI base metrics)         */
/* ------------------------------------------------------------------------- */

#define EDGE_TAB_STRIP_HEIGHT       40
#define EDGE_TOOLBAR_HEIGHT         40
#define EDGE_FAVBAR_HEIGHT          28
#define EDGE_CAPTION_BTN_WIDTH      46
#define EDGE_CAPTION_BTN_HEIGHT     32
#define EDGE_CAPTION_TOTAL_WIDTH    (EDGE_CAPTION_BTN_WIDTH * 3)
#define EDGE_RESIZE_BORDER          6

#define EDGE_TAB_LEFT_PAD           8
#define EDGE_TAB_TOP_PAD            6
#define EDGE_TAB_HEIGHT             34
#define EDGE_TAB_MIN_WIDTH          76
#define EDGE_TAB_MAX_WIDTH          232
#define EDGE_TAB_PINNED_WIDTH       42
#define EDGE_TAB_GAP                2
#define EDGE_TAB_RADIUS             8
#define EDGE_NEW_TAB_BTN_SIZE       28

#define EDGE_NAV_BTN_SIZE           30
#define EDGE_NAV_BTN_GAP            4
#define EDGE_OMNIBOX_HEIGHT         30
#define EDGE_OMNIBOX_RADIUS         15
#define EDGE_TOOLBAR_PAD_X          8

#define EDGE_NTP_LOGO_SIZE          28
#define EDGE_NTP_LOGO_GAP           2
#define EDGE_NTP_PILL_MAX_W         620
#define EDGE_NTP_PILL_MIN_W         260
#define EDGE_NTP_PILL_H             48
#define EDGE_NTP_PILL_RADIUS        24
#define EDGE_NTP_CARD_W             96
#define EDGE_NTP_CARD_H             92
#define EDGE_NTP_CARD_RADIUS        12
#define EDGE_NTP_CARD_GAP           16

/* Fixed table capacities (zero heap allocation in C11). */
#define EDGE_MAX_TABS               16u
#define EDGE_MAX_CLOSED_TABS        16u
#define EDGE_MAX_TAB_HISTORY        16u
#define EDGE_MAX_QUICK_LINKS        8u
#define EDGE_MAX_FAVORITES          16u
#define EDGE_MAX_GLOBAL_HISTORY     32u
#define EDGE_MAX_DOWNLOADS          16u
#define EDGE_TITLE_CAP              96u
#define EDGE_URL_CAP                256u
#define EDGE_TEXT_CAP               256u

/* ------------------------------------------------------------------------- */
/* Authentic Win11 Fluent & Bing NTP RGBA32 color palette (0xRRGGBBAA)       */
/* ------------------------------------------------------------------------- */

/* Light Mica chrome */
#define COL_LIGHT_TAB_STRIP         0xE8EEF5FFu
#define COL_LIGHT_TAB_ACTIVE        0xFFFFFFFFu
#define COL_LIGHT_TAB_HOVER         0xF3F6FAFFu
#define COL_LIGHT_TAB_SEP           0xC8D1DCFFu
#define COL_LIGHT_TOOLBAR           0xFFFFFFFFu
#define COL_LIGHT_TOOLBAR_BORDER    0xE5E8ECFFu
#define COL_LIGHT_OMNIBOX_BG        0xF3F5F8FFu
#define COL_LIGHT_OMNIBOX_FOCUS_BG  0xFFFFFFFFu
#define COL_LIGHT_OMNIBOX_BORDER    0xD8DDE6FFu
#define COL_LIGHT_ACCENT            0x0067C0FFu
#define COL_LIGHT_TEXT              0x1F2328FFu
#define COL_LIGHT_TEXT_MUTED        0x5F6368FFu
#define COL_LIGHT_BTN_HOVER         0xE9EDF2FFu
#define COL_CAPTION_CLOSE_HOVER     0xC42B1CFFu
#define COL_WHITE                   0xFFFFFFFFu

/* Dark Mica chrome */
#define COL_DARK_TAB_STRIP          0x1E2228FFu
#define COL_DARK_TAB_ACTIVE         0x2D3138FFu
#define COL_DARK_TAB_HOVER          0x272B32FFu
#define COL_DARK_TAB_SEP            0x3D434DFFu
#define COL_DARK_TOOLBAR            0x2D3138FFu
#define COL_DARK_TOOLBAR_BORDER     0x3E444EFFu
#define COL_DARK_OMNIBOX_BG         0x1F2329FFu
#define COL_DARK_OMNIBOX_FOCUS_BG   0x1A1E24FFu
#define COL_DARK_OMNIBOX_BORDER     0x454B55FFu
#define COL_DARK_ACCENT             0x60CDFFFFu
#define COL_DARK_TEXT               0xF3F5F8FFu
#define COL_DARK_TEXT_MUTED         0xA6AEBAFFu
#define COL_DARK_BTN_HOVER          0x3A3F47FFu

/* InPrivate subtle tint */
#define COL_INPRIVATE_STRIP         0x1B2038FFu
#define COL_INPRIVATE_TOOLBAR       0x262C4AFFu

/* Subtle scenic Bing NTP gradient stops (Light & Dark) */
#define COL_NTP_LIGHT_SKY_TOP       0xD2E4F7FFu
#define COL_NTP_LIGHT_SKY_MID       0xE6F0FAFFu
#define COL_NTP_LIGHT_HORIZON       0xF5F7FAFFu
#define COL_NTP_LIGHT_RIDGE_FAR     0xC7D9EAFFu
#define COL_NTP_LIGHT_RIDGE_NEAR    0xB6CCE0FFu

#define COL_NTP_DARK_SKY_TOP        0x141D2BFFu
#define COL_NTP_DARK_SKY_MID        0x1D2B3FFFu
#define COL_NTP_DARK_HORIZON        0x26374DFFu
#define COL_NTP_DARK_RIDGE_FAR      0x182536FFu
#define COL_NTP_DARK_RIDGE_NEAR     0x121C29FFu

/* 4-color Microsoft Start logo squares */
#define COL_MS_RED                  0xF25022FFu
#define COL_MS_GREEN                0x7FBA00FFu
#define COL_MS_BLUE                 0x00A4EFFFu
#define COL_MS_YELLOW               0xFFB900FFu

/* NTP search pill & quick-link card surfaces */
#define COL_NTP_PILL_BG             0xFFFFFFFFu
#define COL_NTP_PILL_BORDER         0xE2E6ECFFu
#define COL_NTP_CARD_BG             0xFFFFFFFFu
#define COL_NTP_CARD_HOVER          0xF8FAFDFFu
#define COL_NTP_CARD_BORDER         0xE5E9F0FFu
#define COL_COPILOT_BLUE            0x0078D4FFu
#define COL_COPILOT_CYAN            0x28AFEAFFu

/* ------------------------------------------------------------------------- */
/* Core data structures                                                      */
/* ------------------------------------------------------------------------- */

typedef struct {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} EdgeRect;

typedef enum {
    EDGE_THEME_LIGHT = 0,
    EDGE_THEME_DARK = 1
} EdgeTheme;

typedef enum {
    EDGE_SECURITY_INTERNAL = 0,
    EDGE_SECURITY_HTTPS = 1,
    EDGE_SECURITY_HTTP = 2
} EdgeSecurityState;

typedef enum {
    EDGE_FOCUS_NONE = 0,
    EDGE_FOCUS_OMNIBOX = 1,
    EDGE_FOCUS_NTP_SEARCH = 2,
    EDGE_FOCUS_PAGE = 3
} EdgeFocusTarget;

typedef enum {
    EDGE_FLYOUT_NONE = 0,
    EDGE_FLYOUT_MENU = 1,
    EDGE_FLYOUT_DOWNLOADS = 2,
    EDGE_FLYOUT_HISTORY = 3,
    EDGE_FLYOUT_FAVORITES = 4,
    EDGE_FLYOUT_PROFILE = 5
} EdgeFlyoutKind;

typedef enum {
    EDGE_HIT_NONE = 0,
    EDGE_HIT_CAPTION_DRAG = 1,
    EDGE_HIT_CAPTION_MIN = 2,
    EDGE_HIT_CAPTION_MAX = 3,
    EDGE_HIT_CAPTION_CLOSE = 4,
    EDGE_HIT_TAB = 5,
    EDGE_HIT_TAB_CLOSE = 6,
    EDGE_HIT_NEW_TAB = 7,
    EDGE_HIT_NAV_BACK = 8,
    EDGE_HIT_NAV_FORWARD = 9,
    EDGE_HIT_NAV_RELOAD = 10,
    EDGE_HIT_OMNIBOX = 11,
    EDGE_HIT_OMNIBOX_STAR = 12,
    EDGE_HIT_BTN_FAVORITES = 13,
    EDGE_HIT_BTN_DOWNLOADS = 14,
    EDGE_HIT_BTN_PROFILE = 15,
    EDGE_HIT_BTN_MENU = 16,
    EDGE_HIT_FAVBAR_ITEM = 17,
    EDGE_HIT_NTP_SEARCH_PILL = 18,
    EDGE_HIT_NTP_SEARCH_MAG = 19,
    EDGE_HIT_NTP_SEARCH_MIC = 20,
    EDGE_HIT_NTP_SEARCH_COPILOT = 21,
    EDGE_HIT_NTP_QUICK_LINK = 22,
    EDGE_HIT_VIEWPORT = 23
} EdgeHitKind;

typedef struct {
    EdgeHitKind kind;
    int32_t index;
} EdgeHitResult;

typedef struct {
    uint32_t id;
    char title[EDGE_TITLE_CAP];
    char url[EDGE_URL_CAP];
    bool is_pinned;
    bool is_muted;
    bool is_loading;
    EdgeSecurityState security;
    int32_t zoom_percent;
    int32_t scroll_y;
    char history_urls[EDGE_MAX_TAB_HISTORY][EDGE_URL_CAP];
    char history_titles[EDGE_MAX_TAB_HISTORY][EDGE_TITLE_CAP];
    uint32_t history_len;
    uint32_t history_index;
} EdgeTab;

typedef struct {
    char title[EDGE_TITLE_CAP];
    char url[EDGE_URL_CAP];
    bool was_pinned;
} EdgeClosedTab;

typedef struct {
    char title[EDGE_TITLE_CAP];
    char url[EDGE_URL_CAP];
    uint32_t accent_rgba;
    char glyph;
} EdgeQuickLink;

typedef struct {
    char title[EDGE_TITLE_CAP];
    char url[EDGE_URL_CAP];
} EdgeFavorite;

typedef struct {
    char title[EDGE_TITLE_CAP];
    char url[EDGE_URL_CAP];
    uint32_t visit_count;
} EdgeHistoryEntry;

typedef enum {
    EDGE_DL_IN_PROGRESS = 0,
    EDGE_DL_PAUSED = 1,
    EDGE_DL_COMPLETED = 2,
    EDGE_DL_CANCELLED = 3
} EdgeDownloadState;

typedef struct {
    char filename[EDGE_TITLE_CAP];
    char url[EDGE_URL_CAP];
    uint64_t total_bytes;
    uint64_t received_bytes;
    EdgeDownloadState state;
} EdgeDownloadItem;

typedef struct {
    int32_t window_w;
    int32_t window_h;

    /* Merged single titlebar / tab strip (starts at y = 0, ZERO double titlebar). */
    EdgeRect tab_strip;
    EdgeRect caption_min;
    EdgeRect caption_max;
    EdgeRect caption_close;
    EdgeRect tabs[EDGE_MAX_TABS];
    EdgeRect tab_closes[EDGE_MAX_TABS];
    uint32_t tab_count;
    EdgeRect new_tab_btn;

    /* Navigation toolbar */
    EdgeRect toolbar;
    EdgeRect nav_back;
    EdgeRect nav_forward;
    EdgeRect nav_reload;
    EdgeRect omnibox;
    EdgeRect omnibox_star;
    EdgeRect btn_favorites;
    EdgeRect btn_downloads;
    EdgeRect btn_profile;
    EdgeRect btn_menu;

    /* Optional favorites bar */
    EdgeRect favbar;
    EdgeRect fav_items[EDGE_MAX_FAVORITES];
    uint32_t fav_visible_count;

    /* Full-width content viewport (ZERO right-sidebar blobs). */
    EdgeRect viewport;

    /* Scenic Bing NTP geometry (relative to window coordinates). */
    EdgeRect ntp_logo;
    EdgeRect ntp_search_pill;
    EdgeRect ntp_mag_glyph;
    EdgeRect ntp_mic_glyph;
    EdgeRect ntp_copilot_glyph;
    EdgeRect ntp_cards[EDGE_MAX_QUICK_LINKS];
    uint32_t ntp_card_count;
} EdgeLayout;

typedef struct {
    int32_t window_w;
    int32_t window_h;
    bool is_maximized;
    bool is_minimized;
    bool is_fullscreen;
    bool is_closed;
    bool is_inprivate;
    bool show_favorites_bar;
    bool has_double_titlebar;
    bool has_right_sidebar_blobs;
    EdgeTheme theme;
    EdgeFocusTarget focus;
    EdgeFlyoutKind active_flyout;

    EdgeTab tabs[EDGE_MAX_TABS];
    uint32_t tab_count;
    uint32_t active_tab;
    uint32_t next_tab_id;

    EdgeClosedTab closed_tabs[EDGE_MAX_CLOSED_TABS];
    uint32_t closed_tab_count;

    EdgeQuickLink quick_links[EDGE_MAX_QUICK_LINKS];
    uint32_t quick_link_count;

    EdgeFavorite favorites[EDGE_MAX_FAVORITES];
    uint32_t favorite_count;

    EdgeHistoryEntry global_history[EDGE_MAX_GLOBAL_HISTORY];
    uint32_t global_history_count;

    EdgeDownloadItem downloads[EDGE_MAX_DOWNLOADS];
    uint32_t download_count;

    char omnibox_text[EDGE_TEXT_CAP];
    char ntp_search_text[EDGE_TEXT_CAP];
    char status_text[EDGE_TITLE_CAP];

    EdgeHitResult hover;
    EdgeHitResult pressed;
    EdgeLayout layout;
} EdgeFluentApp;

/* ------------------------------------------------------------------------- */
/* Small helper utilities (bounded C11 string & geometry helpers)            */
/* ------------------------------------------------------------------------- */

static void edge_str_copy(char *dst, size_t cap, const char *src) {
    if (cap == 0u) {
        return;
    }
    if (src == NULL) {
        dst[0] = '\0';
        return;
    }
    size_t i = 0u;
    while (i + 1u < cap && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

static bool edge_str_starts_with(const char *s, const char *prefix) {
    size_t i = 0u;
    while (prefix[i] != '\0') {
        if (s[i] != prefix[i]) {
            return false;
        }
        i++;
    }
    return true;
}

static bool edge_str_eq(const char *a, const char *b) {
    return strcmp(a, b) == 0;
}

static int32_t edge_clamp_i32(int32_t v, int32_t lo, int32_t hi) {
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}

static EdgeRect edge_rect_make(int32_t x, int32_t y, int32_t w, int32_t h) {
    EdgeRect r;
    r.x = x;
    r.y = y;
    r.w = (w > 0) ? w : 0;
    r.h = (h > 0) ? h : 0;
    return r;
}

static bool edge_rect_contains(EdgeRect r, int32_t px, int32_t py) {
    return px >= r.x && py >= r.y && px < (r.x + r.w) && py < (r.y + r.h);
}

/* ------------------------------------------------------------------------- */
/* URL / search resolution and security classification                       */
/* ------------------------------------------------------------------------- */

EdgeSecurityState edge_classify_security(const char *url) {
    if (edge_str_starts_with(url, "https://")) {
        return EDGE_SECURITY_HTTPS;
    }
    if (edge_str_starts_with(url, "http://")) {
        return EDGE_SECURITY_HTTP;
    }
    return EDGE_SECURITY_INTERNAL;
}

bool edge_is_new_tab_url(const char *url) {
    return edge_str_eq(url, EDGE_URL_NEWTAB) || url[0] == '\0';
}

static void edge_derive_title(const char *url, char *out_title, size_t cap) {
    if (edge_is_new_tab_url(url)) {
        edge_str_copy(out_title, cap, "New tab");
        return;
    }
    if (edge_str_eq(url, EDGE_URL_SETTINGS)) {
        edge_str_copy(out_title, cap, "Settings");
        return;
    }
    if (edge_str_eq(url, EDGE_URL_HISTORY)) {
        edge_str_copy(out_title, cap, "History");
        return;
    }
    if (edge_str_eq(url, EDGE_URL_DOWNLOADS)) {
        edge_str_copy(out_title, cap, "Downloads");
        return;
    }
    if (edge_str_eq(url, EDGE_URL_VERSION)) {
        edge_str_copy(out_title, cap, "About Microsoft Edge");
        return;
    }
    if (edge_str_eq(url, EDGE_URL_FAVORITES)) {
        edge_str_copy(out_title, cap, "Favorites");
        return;
    }
    const char *p = url;
    if (edge_str_starts_with(p, "https://")) {
        p += 8;
    } else if (edge_str_starts_with(p, "http://")) {
        p += 7;
    }
    if (edge_str_starts_with(p, "www.")) {
        p += 4;
    }
    size_t i = 0u;
    while (i + 1u < cap && p[i] != '\0' && p[i] != '/' && p[i] != '?') {
        out_title[i] = p[i];
        i++;
    }
    out_title[i] = '\0';
    if (out_title[0] == '\0') {
        edge_str_copy(out_title, cap, "New tab");
    }
}

void edge_resolve_input(const char *input, char *out_url, size_t cap) {
    if (cap == 0u) {
        return;
    }
    if (input == NULL) {
        edge_str_copy(out_url, cap, EDGE_URL_NEWTAB);
        return;
    }

    /* Trim leading and trailing ASCII whitespace. */
    size_t start = 0u;
    while (input[start] == ' ' || input[start] == '\t') {
        start++;
    }
    size_t end = strlen(input);
    while (end > start && (input[end - 1u] == ' ' || input[end - 1u] == '\t')) {
        end--;
    }
    if (start == end) {
        edge_str_copy(out_url, cap, EDGE_URL_NEWTAB);
        return;
    }

    char trimmed[EDGE_URL_CAP];
    size_t len = end - start;
    if (len >= EDGE_URL_CAP) {
        len = EDGE_URL_CAP - 1u;
    }
    memcpy(trimmed, input + start, len);
    trimmed[len] = '\0';

    if (edge_str_starts_with(trimmed, "edge://") ||
        edge_str_starts_with(trimmed, "https://") ||
        edge_str_starts_with(trimmed, "http://")) {
        edge_str_copy(out_url, cap, trimmed);
        return;
    }

    bool has_space = false;
    bool has_dot = false;
    for (size_t i = 0u; i < len; i++) {
        if (trimmed[i] == ' ' || trimmed[i] == '\t') {
            has_space = true;
        } else if (trimmed[i] == '.') {
            has_dot = true;
        }
    }

    if (!has_space && (has_dot || edge_str_starts_with(trimmed, "localhost"))) {
        snprintf(out_url, cap, "https://%s", trimmed);
        return;
    }

    /* Encode query into Bing search URL. */
    const char *prefix = "https://www.bing.com/search?q=";
    size_t out_pos = 0u;
    size_t prefix_len = strlen(prefix);
    while (out_pos < prefix_len && out_pos + 1u < cap) {
        out_url[out_pos] = prefix[out_pos];
        out_pos++;
    }
    for (size_t i = 0u; i < len && out_pos + 1u < cap; i++) {
        char c = trimmed[i];
        if (c == ' ') {
            out_url[out_pos++] = '+';
        } else {
            out_url[out_pos++] = c;
        }
    }
    out_url[out_pos] = '\0';
}

/* ------------------------------------------------------------------------- */
/* Layout computation (merged titlebar/tabs, zero double titlebar, no rail)  */
/* ------------------------------------------------------------------------- */

void edge_compute_layout(EdgeFluentApp *app) {
    EdgeLayout *ly = &app->layout;
    memset(ly, 0, sizeof(*ly));

    int32_t w = (app->window_w > 320) ? app->window_w : 320;
    int32_t h = (app->window_h > 240) ? app->window_h : 240;
    ly->window_w = w;
    ly->window_h = h;

    /* 1. Single merged titlebar and Fluent tab strip at y = 0. */
    int32_t strip_h = app->is_fullscreen ? 0 : EDGE_TAB_STRIP_HEIGHT;
    ly->tab_strip = edge_rect_make(0, 0, w, strip_h);

    if (strip_h > 0) {
        int32_t cap_x = w - EDGE_CAPTION_TOTAL_WIDTH;
        ly->caption_min = edge_rect_make(
            cap_x, 0, EDGE_CAPTION_BTN_WIDTH, EDGE_CAPTION_BTN_HEIGHT);
        ly->caption_max = edge_rect_make(
            cap_x + EDGE_CAPTION_BTN_WIDTH, 0,
            EDGE_CAPTION_BTN_WIDTH, EDGE_CAPTION_BTN_HEIGHT);
        ly->caption_close = edge_rect_make(
            cap_x + EDGE_CAPTION_BTN_WIDTH * 2, 0,
            EDGE_CAPTION_BTN_WIDTH, EDGE_CAPTION_BTN_HEIGHT);

        /* Reserve space for tabs + new-tab button + drag gutter before caption. */
        int32_t drag_gutter = 40;
        int32_t avail_w = cap_x - EDGE_TAB_LEFT_PAD - EDGE_NEW_TAB_BTN_SIZE - drag_gutter;
        if (avail_w < EDGE_TAB_MIN_WIDTH) {
            avail_w = EDGE_TAB_MIN_WIDTH;
        }

        uint32_t pinned_count = 0u;
        uint32_t normal_count = 0u;
        for (uint32_t i = 0u; i < app->tab_count && i < EDGE_MAX_TABS; i++) {
            if (app->tabs[i].is_pinned) {
                pinned_count++;
            } else {
                normal_count++;
            }
        }

        int32_t pinned_total = (int32_t)pinned_count * (EDGE_TAB_PINNED_WIDTH + EDGE_TAB_GAP);
        int32_t rem_w = avail_w - pinned_total;
        int32_t normal_w = EDGE_TAB_MAX_WIDTH;
        if (normal_count > 0u) {
            int32_t per = (rem_w - (int32_t)normal_count * EDGE_TAB_GAP) / (int32_t)normal_count;
            normal_w = edge_clamp_i32(per, EDGE_TAB_MIN_WIDTH, EDGE_TAB_MAX_WIDTH);
        }

        int32_t cursor_x = EDGE_TAB_LEFT_PAD;
        ly->tab_count = app->tab_count;
        for (uint32_t i = 0u; i < app->tab_count && i < EDGE_MAX_TABS; i++) {
            int32_t tw = app->tabs[i].is_pinned ? EDGE_TAB_PINNED_WIDTH : normal_w;
            ly->tabs[i] = edge_rect_make(cursor_x, EDGE_TAB_TOP_PAD, tw, EDGE_TAB_HEIGHT);
            if (!app->tabs[i].is_pinned && tw >= 64) {
                ly->tab_closes[i] = edge_rect_make(
                    cursor_x + tw - 24, EDGE_TAB_TOP_PAD + 8, 18, 18);
            } else {
                ly->tab_closes[i] = edge_rect_make(0, 0, 0, 0);
            }
            cursor_x += tw + EDGE_TAB_GAP;
        }

        ly->new_tab_btn = edge_rect_make(
            cursor_x + 4, EDGE_TAB_TOP_PAD + 3,
            EDGE_NEW_TAB_BTN_SIZE, EDGE_NEW_TAB_BTN_SIZE);
    }

    /* 2. Address / Navigation toolbar directly beneath the merged tab strip. */
    int32_t toolbar_y = strip_h;
    int32_t toolbar_h = app->is_fullscreen ? 0 : EDGE_TOOLBAR_HEIGHT;
    ly->toolbar = edge_rect_make(0, toolbar_y, w, toolbar_h);

    if (toolbar_h > 0) {
        int32_t btn_y = toolbar_y + (toolbar_h - EDGE_NAV_BTN_SIZE) / 2;
        int32_t lx = EDGE_TOOLBAR_PAD_X;
        ly->nav_back = edge_rect_make(lx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);
        lx += EDGE_NAV_BTN_SIZE + EDGE_NAV_BTN_GAP;
        ly->nav_forward = edge_rect_make(lx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);
        lx += EDGE_NAV_BTN_SIZE + EDGE_NAV_BTN_GAP;
        ly->nav_reload = edge_rect_make(lx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);
        lx += EDGE_NAV_BTN_SIZE + 8;

        /* Right toolbar buttons (monochrome Fluent icons, NO colored sidebar blobs). */
        int32_t rx = w - EDGE_TOOLBAR_PAD_X - EDGE_NAV_BTN_SIZE;
        ly->btn_menu = edge_rect_make(rx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);
        rx -= (EDGE_NAV_BTN_SIZE + EDGE_NAV_BTN_GAP);
        ly->btn_profile = edge_rect_make(rx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);
        rx -= (EDGE_NAV_BTN_SIZE + EDGE_NAV_BTN_GAP);
        ly->btn_downloads = edge_rect_make(rx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);
        rx -= (EDGE_NAV_BTN_SIZE + EDGE_NAV_BTN_GAP);
        ly->btn_favorites = edge_rect_make(rx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);

        int32_t omni_w = rx - 8 - lx;
        if (omni_w < 120) {
            omni_w = 120;
        }
        int32_t omni_y = toolbar_y + (toolbar_h - EDGE_OMNIBOX_HEIGHT) / 2;
        ly->omnibox = edge_rect_make(lx, omni_y, omni_w, EDGE_OMNIBOX_HEIGHT);
        ly->omnibox_star = edge_rect_make(
            lx + omni_w - 28, omni_y + 3, 24, 24);
    }

    /* 3. Optional Favorites bar. */
    int32_t fav_y = toolbar_y + toolbar_h;
    int32_t fav_h = (!app->is_fullscreen && app->show_favorites_bar) ? EDGE_FAVBAR_HEIGHT : 0;
    ly->favbar = edge_rect_make(0, fav_y, w, fav_h);
    if (fav_h > 0) {
        int32_t fx = 10;
        uint32_t count = 0u;
        for (uint32_t i = 0u; i < app->favorite_count && i < EDGE_MAX_FAVORITES; i++) {
            int32_t item_w = 96;
            if (fx + item_w > w - 12) {
                break;
            }
            ly->fav_items[i] = edge_rect_make(fx, fav_y + 3, item_w, fav_h - 6);
            fx += item_w + 6;
            count++;
        }
        ly->fav_visible_count = count;
    }

    /* 4. Full-width content viewport (ZERO right-sidebar gutter). */
    int32_t vp_y = fav_y + fav_h;
    int32_t vp_h = (h > vp_y) ? (h - vp_y) : 0;
    ly->viewport = edge_rect_make(0, vp_y, w, vp_h);

    /* 5. Authentic Bing NTP layout (4-color logo, shadowed pill, white cards). */
    int32_t center_x = ly->viewport.x + ly->viewport.w / 2;
    int32_t pill_w = edge_clamp_i32(ly->viewport.w - 120, EDGE_NTP_PILL_MIN_W, EDGE_NTP_PILL_MAX_W);
    int32_t logo_y = ly->viewport.y + edge_clamp_i32(vp_h / 6, 36, 110);

    /* Logo block: 4-color 28x28 square emblem + "Microsoft Start" title band. */
    int32_t logo_total_w = 186;
    ly->ntp_logo = edge_rect_make(center_x - logo_total_w / 2, logo_y, logo_total_w, EDGE_NTP_LOGO_SIZE);

    int32_t pill_y = logo_y + EDGE_NTP_LOGO_SIZE + 26;
    int32_t pill_x = center_x - pill_w / 2;
    ly->ntp_search_pill = edge_rect_make(pill_x, pill_y, pill_w, EDGE_NTP_PILL_H);

    /* Glyphs inside the shadowed pill search bar: magnifying glass, mic, Copilot. */
    ly->ntp_mag_glyph = edge_rect_make(pill_x + 14, pill_y + 12, 24, 24);
    ly->ntp_copilot_glyph = edge_rect_make(pill_x + pill_w - 40, pill_y + 10, 28, 28);
    ly->ntp_mic_glyph = edge_rect_make(pill_x + pill_w - 74, pill_y + 12, 24, 24);

    /* Clean white rounded quick-link cards centered beneath the pill. */
    int32_t cards_y = pill_y + EDGE_NTP_PILL_H + 34;
    uint32_t max_fit = (uint32_t)((ly->viewport.w - 48 + EDGE_NTP_CARD_GAP) /
                                  (EDGE_NTP_CARD_W + EDGE_NTP_CARD_GAP));
    if (max_fit > app->quick_link_count) {
        max_fit = app->quick_link_count;
    }
    if (max_fit > EDGE_MAX_QUICK_LINKS) {
        max_fit = EDGE_MAX_QUICK_LINKS;
    }
    ly->ntp_card_count = max_fit;

    if (max_fit > 0u) {
        int32_t total_cards_w = (int32_t)max_fit * EDGE_NTP_CARD_W +
                                (int32_t)(max_fit - 1u) * EDGE_NTP_CARD_GAP;
        int32_t cx = center_x - total_cards_w / 2;
        for (uint32_t i = 0u; i < max_fit; i++) {
            ly->ntp_cards[i] = edge_rect_make(cx, cards_y, EDGE_NTP_CARD_W, EDGE_NTP_CARD_H);
            cx += EDGE_NTP_CARD_W + EDGE_NTP_CARD_GAP;
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Hit-testing & Win32 WM_NCHITTEST                                          */
/* ------------------------------------------------------------------------- */

EdgeHitResult edge_hit_test(const EdgeFluentApp *app, int32_t x, int32_t y) {
    const EdgeLayout *ly = &app->layout;
    EdgeHitResult res;
    res.kind = EDGE_HIT_NONE;
    res.index = -1;

    if (edge_rect_contains(ly->tab_strip, x, y)) {
        if (edge_rect_contains(ly->caption_close, x, y)) {
            res.kind = EDGE_HIT_CAPTION_CLOSE;
            return res;
        }
        if (edge_rect_contains(ly->caption_max, x, y)) {
            res.kind = EDGE_HIT_CAPTION_MAX;
            return res;
        }
        if (edge_rect_contains(ly->caption_min, x, y)) {
            res.kind = EDGE_HIT_CAPTION_MIN;
            return res;
        }
        for (uint32_t i = 0u; i < ly->tab_count && i < EDGE_MAX_TABS; i++) {
            if (edge_rect_contains(ly->tab_closes[i], x, y)) {
                res.kind = EDGE_HIT_TAB_CLOSE;
                res.index = (int32_t)i;
                return res;
            }
            if (edge_rect_contains(ly->tabs[i], x, y)) {
                res.kind = EDGE_HIT_TAB;
                res.index = (int32_t)i;
                return res;
            }
        }
        if (edge_rect_contains(ly->new_tab_btn, x, y)) {
            res.kind = EDGE_HIT_NEW_TAB;
            return res;
        }
        res.kind = EDGE_HIT_CAPTION_DRAG;
        return res;
    }

    if (edge_rect_contains(ly->toolbar, x, y)) {
        if (edge_rect_contains(ly->nav_back, x, y)) {
            res.kind = EDGE_HIT_NAV_BACK;
            return res;
        }
        if (edge_rect_contains(ly->nav_forward, x, y)) {
            res.kind = EDGE_HIT_NAV_FORWARD;
            return res;
        }
        if (edge_rect_contains(ly->nav_reload, x, y)) {
            res.kind = EDGE_HIT_NAV_RELOAD;
            return res;
        }
        if (edge_rect_contains(ly->omnibox_star, x, y)) {
            res.kind = EDGE_HIT_OMNIBOX_STAR;
            return res;
        }
        if (edge_rect_contains(ly->omnibox, x, y)) {
            res.kind = EDGE_HIT_OMNIBOX;
            return res;
        }
        if (edge_rect_contains(ly->btn_favorites, x, y)) {
            res.kind = EDGE_HIT_BTN_FAVORITES;
            return res;
        }
        if (edge_rect_contains(ly->btn_downloads, x, y)) {
            res.kind = EDGE_HIT_BTN_DOWNLOADS;
            return res;
        }
        if (edge_rect_contains(ly->btn_profile, x, y)) {
            res.kind = EDGE_HIT_BTN_PROFILE;
            return res;
        }
        if (edge_rect_contains(ly->btn_menu, x, y)) {
            res.kind = EDGE_HIT_BTN_MENU;
            return res;
        }
        return res;
    }

    if (edge_rect_contains(ly->favbar, x, y)) {
        for (uint32_t i = 0u; i < ly->fav_visible_count && i < EDGE_MAX_FAVORITES; i++) {
            if (edge_rect_contains(ly->fav_items[i], x, y)) {
                res.kind = EDGE_HIT_FAVBAR_ITEM;
                res.index = (int32_t)i;
                return res;
            }
        }
        return res;
    }

    if (edge_rect_contains(ly->viewport, x, y)) {
        if (app->tab_count > 0u &&
            edge_is_new_tab_url(app->tabs[app->active_tab].url)) {
            if (edge_rect_contains(ly->ntp_mag_glyph, x, y)) {
                res.kind = EDGE_HIT_NTP_SEARCH_MAG;
                return res;
            }
            if (edge_rect_contains(ly->ntp_mic_glyph, x, y)) {
                res.kind = EDGE_HIT_NTP_SEARCH_MIC;
                return res;
            }
            if (edge_rect_contains(ly->ntp_copilot_glyph, x, y)) {
                res.kind = EDGE_HIT_NTP_SEARCH_COPILOT;
                return res;
            }
            if (edge_rect_contains(ly->ntp_search_pill, x, y)) {
                res.kind = EDGE_HIT_NTP_SEARCH_PILL;
                return res;
            }
            for (uint32_t i = 0u; i < ly->ntp_card_count && i < EDGE_MAX_QUICK_LINKS; i++) {
                if (edge_rect_contains(ly->ntp_cards[i], x, y)) {
                    res.kind = EDGE_HIT_NTP_QUICK_LINK;
                    res.index = (int32_t)i;
                    return res;
                }
            }
        }
        res.kind = EDGE_HIT_VIEWPORT;
        return res;
    }

    return res;
}

int32_t edge_nchittest(const EdgeFluentApp *app, int32_t x, int32_t y) {
    if (!app->is_maximized && !app->is_fullscreen) {
        int32_t b = EDGE_RESIZE_BORDER;
        bool left = x < b;
        bool right = x >= (app->window_w - b);
        bool top = y < b;
        bool bottom = y >= (app->window_h - b);
        if (top && left) {
            return HTTOPLEFT;
        }
        if (top && right) {
            return HTTOPRIGHT;
        }
        if (bottom && left) {
            return HTBOTTOMLEFT;
        }
        if (bottom && right) {
            return HTBOTTOMRIGHT;
        }
        if (top) {
            return HTTOP;
        }
        if (bottom) {
            return HTBOTTOM;
        }
        if (left) {
            return HTLEFT;
        }
        if (right) {
            return HTRIGHT;
        }
    }

    EdgeHitResult hit = edge_hit_test(app, x, y);
    switch (hit.kind) {
        case EDGE_HIT_CAPTION_DRAG:
            return HTCAPTION;
        case EDGE_HIT_CAPTION_MIN:
            return HTMINBUTTON;
        case EDGE_HIT_CAPTION_MAX:
            return HTMAXBUTTON;
        case EDGE_HIT_CAPTION_CLOSE:
            return HTCLOSE;
        default:
            return HTCLIENT;
    }
}

/* ------------------------------------------------------------------------- */
/* Browser state operations (tabs, navigation, favorites, history, zoom)     */
/* ------------------------------------------------------------------------- */

static void edge_sync_omnibox(EdgeFluentApp *app) {
    if (app->tab_count == 0u) {
        app->omnibox_text[0] = '\0';
        return;
    }
    const EdgeTab *t = &app->tabs[app->active_tab];
    if (edge_is_new_tab_url(t->url)) {
        app->omnibox_text[0] = '\0';
    } else {
        edge_str_copy(app->omnibox_text, EDGE_TEXT_CAP, t->url);
    }
}

static void edge_record_global_history(EdgeFluentApp *app, const char *title, const char *url) {
    if (edge_is_new_tab_url(url)) {
        return;
    }
    for (uint32_t i = 0u; i < app->global_history_count; i++) {
        if (edge_str_eq(app->global_history[i].url, url)) {
            app->global_history[i].visit_count++;
            edge_str_copy(app->global_history[i].title, EDGE_TITLE_CAP, title);
            return;
        }
    }
    if (app->global_history_count < EDGE_MAX_GLOBAL_HISTORY) {
        EdgeHistoryEntry *e = &app->global_history[app->global_history_count++];
        edge_str_copy(e->title, EDGE_TITLE_CAP, title);
        edge_str_copy(e->url, EDGE_URL_CAP, url);
        e->visit_count = 1u;
    }
}

bool edge_is_url_favorited(const EdgeFluentApp *app, const char *url) {
    for (uint32_t i = 0u; i < app->favorite_count; i++) {
        if (edge_str_eq(app->favorites[i].url, url)) {
            return true;
        }
    }
    return false;
}

bool edge_toggle_favorite(EdgeFluentApp *app) {
    if (app->tab_count == 0u) {
        return false;
    }
    const EdgeTab *t = &app->tabs[app->active_tab];
    if (edge_is_new_tab_url(t->url)) {
        return false;
    }
    for (uint32_t i = 0u; i < app->favorite_count; i++) {
        if (edge_str_eq(app->favorites[i].url, t->url)) {
            for (uint32_t j = i; j + 1u < app->favorite_count; j++) {
                app->favorites[j] = app->favorites[j + 1u];
            }
            app->favorite_count--;
            edge_compute_layout(app);
            return false;
        }
    }
    if (app->favorite_count < EDGE_MAX_FAVORITES) {
        EdgeFavorite *f = &app->favorites[app->favorite_count++];
        edge_str_copy(f->title, EDGE_TITLE_CAP, t->title);
        edge_str_copy(f->url, EDGE_URL_CAP, t->url);
        edge_compute_layout(app);
        return true;
    }
    return false;
}

bool edge_navigate(EdgeFluentApp *app, const char *raw_input) {
    if (app->tab_count == 0u) {
        return false;
    }
    char resolved[EDGE_URL_CAP];
    char title[EDGE_TITLE_CAP];
    edge_resolve_input(raw_input, resolved, sizeof(resolved));
    edge_derive_title(resolved, title, sizeof(title));

    EdgeTab *t = &app->tabs[app->active_tab];
    edge_str_copy(t->url, EDGE_URL_CAP, resolved);
    edge_str_copy(t->title, EDGE_TITLE_CAP, title);
    t->security = edge_classify_security(resolved);
    t->is_loading = false;
    t->scroll_y = 0;

    if (t->history_len > 0u && t->history_index + 1u < t->history_len) {
        t->history_len = t->history_index + 1u;
    }
    if (t->history_len < EDGE_MAX_TAB_HISTORY) {
        edge_str_copy(t->history_urls[t->history_len], EDGE_URL_CAP, resolved);
        edge_str_copy(t->history_titles[t->history_len], EDGE_TITLE_CAP, title);
        t->history_index = t->history_len;
        t->history_len++;
    } else {
        for (uint32_t i = 1u; i < EDGE_MAX_TAB_HISTORY; i++) {
            edge_str_copy(t->history_urls[i - 1u], EDGE_URL_CAP, t->history_urls[i]);
            edge_str_copy(t->history_titles[i - 1u], EDGE_TITLE_CAP, t->history_titles[i]);
        }
        edge_str_copy(t->history_urls[EDGE_MAX_TAB_HISTORY - 1u], EDGE_URL_CAP, resolved);
        edge_str_copy(t->history_titles[EDGE_MAX_TAB_HISTORY - 1u], EDGE_TITLE_CAP, title);
        t->history_index = EDGE_MAX_TAB_HISTORY - 1u;
    }

    if (!app->is_inprivate) {
        edge_record_global_history(app, title, resolved);
    }
    edge_sync_omnibox(app);
    return true;
}

int32_t edge_new_tab(EdgeFluentApp *app, const char *initial_url) {
    if (app->tab_count >= EDGE_MAX_TABS) {
        return -1;
    }
    uint32_t idx = app->tab_count++;
    EdgeTab *t = &app->tabs[idx];
    memset(t, 0, sizeof(*t));
    t->id = app->next_tab_id++;
    t->zoom_percent = 100;
    app->active_tab = idx;
    edge_navigate(app, (initial_url != NULL && initial_url[0] != '\0') ? initial_url : EDGE_URL_NEWTAB);
    edge_compute_layout(app);
    return (int32_t)idx;
}

bool edge_close_tab(EdgeFluentApp *app, uint32_t index) {
    if (index >= app->tab_count) {
        return false;
    }
    if (app->closed_tab_count < EDGE_MAX_CLOSED_TABS) {
        EdgeClosedTab *ct = &app->closed_tabs[app->closed_tab_count++];
        edge_str_copy(ct->title, EDGE_TITLE_CAP, app->tabs[index].title);
        edge_str_copy(ct->url, EDGE_URL_CAP, app->tabs[index].url);
        ct->was_pinned = app->tabs[index].is_pinned;
    }

    for (uint32_t i = index; i + 1u < app->tab_count; i++) {
        app->tabs[i] = app->tabs[i + 1u];
    }
    app->tab_count--;

    if (app->tab_count == 0u) {
        app->is_closed = true;
        app->active_tab = 0u;
    } else if (app->active_tab >= app->tab_count) {
        app->active_tab = app->tab_count - 1u;
    }
    edge_sync_omnibox(app);
    edge_compute_layout(app);
    return true;
}

bool edge_reopen_closed_tab(EdgeFluentApp *app) {
    if (app->closed_tab_count == 0u || app->tab_count >= EDGE_MAX_TABS) {
        return false;
    }
    EdgeClosedTab ct = app->closed_tabs[--app->closed_tab_count];
    int32_t idx = edge_new_tab(app, ct.url);
    if (idx < 0) {
        return false;
    }
    app->tabs[(uint32_t)idx].is_pinned = ct.was_pinned;
    edge_compute_layout(app);
    return true;
}

bool edge_duplicate_tab(EdgeFluentApp *app) {
    if (app->tab_count == 0u || app->tab_count >= EDGE_MAX_TABS) {
        return false;
    }
    char url_copy[EDGE_URL_CAP];
    edge_str_copy(url_copy, EDGE_URL_CAP, app->tabs[app->active_tab].url);
    return edge_new_tab(app, url_copy) >= 0;
}

bool edge_can_go_back(const EdgeFluentApp *app) {
    if (app->tab_count == 0u) {
        return false;
    }
    return app->tabs[app->active_tab].history_index > 0u;
}

bool edge_can_go_forward(const EdgeFluentApp *app) {
    if (app->tab_count == 0u) {
        return false;
    }
    const EdgeTab *t = &app->tabs[app->active_tab];
    return t->history_index + 1u < t->history_len;
}

bool edge_go_back(EdgeFluentApp *app) {
    if (!edge_can_go_back(app)) {
        return false;
    }
    EdgeTab *t = &app->tabs[app->active_tab];
    t->history_index--;
    edge_str_copy(t->url, EDGE_URL_CAP, t->history_urls[t->history_index]);
    edge_str_copy(t->title, EDGE_TITLE_CAP, t->history_titles[t->history_index]);
    t->security = edge_classify_security(t->url);
    edge_sync_omnibox(app);
    return true;
}

bool edge_go_forward(EdgeFluentApp *app) {
    if (!edge_can_go_forward(app)) {
        return false;
    }
    EdgeTab *t = &app->tabs[app->active_tab];
    t->history_index++;
    edge_str_copy(t->url, EDGE_URL_CAP, t->history_urls[t->history_index]);
    edge_str_copy(t->title, EDGE_TITLE_CAP, t->history_titles[t->history_index]);
    t->security = edge_classify_security(t->url);
    edge_sync_omnibox(app);
    return true;
}

void edge_zoom_step(EdgeFluentApp *app, int32_t delta) {
    if (app->tab_count == 0u) {
        return;
    }
    EdgeTab *t = &app->tabs[app->active_tab];
    if (delta == 0) {
        t->zoom_percent = 100;
    } else {
        t->zoom_percent = edge_clamp_i32(t->zoom_percent + delta, 25, 500);
    }
}

/* ------------------------------------------------------------------------- */
/* Initialization                                                            */
/* ------------------------------------------------------------------------- */

void edge_init(EdgeFluentApp *app, int32_t width, int32_t height) {
    memset(app, 0, sizeof(*app));
    app->window_w = (width > 320) ? width : 1280;
    app->window_h = (height > 240) ? height : 800;
    app->theme = EDGE_THEME_LIGHT;
    app->focus = EDGE_FOCUS_NTP_SEARCH;
    app->show_favorites_bar = false;
    app->has_double_titlebar = false;
    app->has_right_sidebar_blobs = false;
    app->next_tab_id = 1u;

    /* Default clean white rounded NTP quick-link cards. */
    const struct {
        const char *title;
        const char *url;
        uint32_t accent;
        char glyph;
    } defaults[6] = {
        { "Microsoft", "https://www.microsoft.com", 0x0078D4FFu, 'M' },
        { "GitHub",    "https://github.com",        0x24292FFFu, 'G' },
        { "Wikipedia", "https://www.wikipedia.org", 0x54595DFFu, 'W' },
        { "Outlook",   "https://outlook.live.com",  0x0F6CBDFFu, 'O' },
        { "YouTube",   "https://www.youtube.com",   0xD93025FFu, 'Y' },
        { "Bing",      "https://www.bing.com",      0x008373FFu, 'B' }
    };
    app->quick_link_count = 6u;
    for (uint32_t i = 0u; i < 6u; i++) {
        edge_str_copy(app->quick_links[i].title, EDGE_TITLE_CAP, defaults[i].title);
        edge_str_copy(app->quick_links[i].url, EDGE_URL_CAP, defaults[i].url);
        app->quick_links[i].accent_rgba = defaults[i].accent;
        app->quick_links[i].glyph = defaults[i].glyph;
    }

    /* Default favorites (shown when Favorites bar is toggled on). */
    app->favorite_count = 3u;
    edge_str_copy(app->favorites[0].title, EDGE_TITLE_CAP, "Microsoft");
    edge_str_copy(app->favorites[0].url, EDGE_URL_CAP, "https://www.microsoft.com");
    edge_str_copy(app->favorites[1].title, EDGE_TITLE_CAP, "GitHub");
    edge_str_copy(app->favorites[1].url, EDGE_URL_CAP, "https://github.com");
    edge_str_copy(app->favorites[2].title, EDGE_TITLE_CAP, "Docs");
    edge_str_copy(app->favorites[2].url, EDGE_URL_CAP, "https://learn.microsoft.com");

    edge_new_tab(app, EDGE_URL_NEWTAB);
    edge_compute_layout(app);
}

/* ------------------------------------------------------------------------- */
/* Win32 WndProc message dispatch                                            */
/* ------------------------------------------------------------------------- */

static void edge_handle_command(EdgeFluentApp *app, uint32_t cmd_id) {
    switch (cmd_id) {
        case ID_NEW_TAB:
            edge_new_tab(app, EDGE_URL_NEWTAB);
            app->focus = EDGE_FOCUS_NTP_SEARCH;
            break;
        case ID_NEW_INPRIVATE:
            app->is_inprivate = !app->is_inprivate;
            break;
        case ID_CLOSE_TAB:
            if (app->tab_count > 0u) {
                edge_close_tab(app, app->active_tab);
            }
            break;
        case ID_REOPEN_CLOSED_TAB:
            edge_reopen_closed_tab(app);
            break;
        case ID_DUPLICATE_TAB:
            edge_duplicate_tab(app);
            break;
        case ID_PIN_TAB:
            if (app->tab_count > 0u) {
                app->tabs[app->active_tab].is_pinned = !app->tabs[app->active_tab].is_pinned;
                edge_compute_layout(app);
            }
            break;
        case ID_MUTE_TAB:
            if (app->tab_count > 0u) {
                app->tabs[app->active_tab].is_muted = !app->tabs[app->active_tab].is_muted;
            }
            break;
        case ID_NEXT_TAB:
            if (app->tab_count > 1u) {
                app->active_tab = (app->active_tab + 1u) % app->tab_count;
                edge_sync_omnibox(app);
            }
            break;
        case ID_PREV_TAB:
            if (app->tab_count > 1u) {
                app->active_tab = (app->active_tab + app->tab_count - 1u) % app->tab_count;
                edge_sync_omnibox(app);
            }
            break;
        case ID_NAV_BACK:
            edge_go_back(app);
            break;
        case ID_NAV_FORWARD:
            edge_go_forward(app);
            break;
        case ID_NAV_RELOAD:
            if (app->tab_count > 0u) {
                app->tabs[app->active_tab].is_loading = false;
                edge_str_copy(app->status_text, EDGE_TITLE_CAP, "Reloaded");
            }
            break;
        case ID_NAV_HOME:
            edge_navigate(app, EDGE_URL_NEWTAB);
            break;
        case ID_FOCUS_OMNIBOX:
            app->focus = EDGE_FOCUS_OMNIBOX;
            break;
        case ID_FOCUS_NTP_SEARCH:
            app->focus = EDGE_FOCUS_NTP_SEARCH;
            break;
        case ID_ADD_FAVORITE:
            edge_toggle_favorite(app);
            break;
        case ID_TOGGLE_FAVORITES_BAR:
            app->show_favorites_bar = !app->show_favorites_bar;
            edge_compute_layout(app);
            break;
        case ID_OPEN_FAVORITES:
            app->active_flyout = (app->active_flyout == EDGE_FLYOUT_FAVORITES)
                                     ? EDGE_FLYOUT_NONE
                                     : EDGE_FLYOUT_FAVORITES;
            break;
        case ID_OPEN_DOWNLOADS:
            app->active_flyout = (app->active_flyout == EDGE_FLYOUT_DOWNLOADS)
                                     ? EDGE_FLYOUT_NONE
                                     : EDGE_FLYOUT_DOWNLOADS;
            break;
        case ID_OPEN_HISTORY:
            app->active_flyout = (app->active_flyout == EDGE_FLYOUT_HISTORY)
                                     ? EDGE_FLYOUT_NONE
                                     : EDGE_FLYOUT_HISTORY;
            break;
        case ID_OPEN_MENU:
            app->active_flyout = (app->active_flyout == EDGE_FLYOUT_MENU)
                                     ? EDGE_FLYOUT_NONE
                                     : EDGE_FLYOUT_MENU;
            break;
        case ID_OPEN_PROFILE:
            app->active_flyout = (app->active_flyout == EDGE_FLYOUT_PROFILE)
                                     ? EDGE_FLYOUT_NONE
                                     : EDGE_FLYOUT_PROFILE;
            break;
        case ID_OPEN_SETTINGS:
            edge_navigate(app, EDGE_URL_SETTINGS);
            break;
        case ID_OPEN_COPILOT_PROMPT:
            edge_str_copy(app->status_text, EDGE_TITLE_CAP, "Copilot search ready");
            app->focus = EDGE_FOCUS_NTP_SEARCH;
            break;
        case ID_VOICE_SEARCH:
            edge_str_copy(app->status_text, EDGE_TITLE_CAP, "Listening for voice search");
            app->focus = EDGE_FOCUS_NTP_SEARCH;
            break;
        case ID_ZOOM_IN:
            edge_zoom_step(app, 10);
            break;
        case ID_ZOOM_OUT:
            edge_zoom_step(app, -10);
            break;
        case ID_ZOOM_RESET:
            edge_zoom_step(app, 0);
            break;
        case ID_TOGGLE_THEME:
            app->theme = (app->theme == EDGE_THEME_LIGHT) ? EDGE_THEME_DARK : EDGE_THEME_LIGHT;
            break;
        case ID_TOGGLE_FULLSCREEN:
            app->is_fullscreen = !app->is_fullscreen;
            edge_compute_layout(app);
            break;
        case ID_WINDOW_MINIMIZE:
            app->is_minimized = true;
            break;
        case ID_WINDOW_MAXIMIZE:
            app->is_maximized = !app->is_maximized;
            edge_compute_layout(app);
            break;
        case ID_WINDOW_CLOSE:
        case ID_EXIT:
            app->is_closed = true;
            break;
        case ID_ABOUT_EDGE:
            edge_navigate(app, EDGE_URL_VERSION);
            break;
        default:
            break;
    }
}

static void edge_append_char(char *buf, size_t cap, char ch) {
    size_t len = strlen(buf);
    if (len + 1u < cap) {
        buf[len] = ch;
        buf[len + 1u] = '\0';
    }
}

static void edge_backspace_char(char *buf) {
    size_t len = strlen(buf);
    if (len > 0u) {
        buf[len - 1u] = '\0';
    }
}

intptr_t edge_wndproc(EdgeFluentApp *app, uint32_t msg, uintptr_t wparam, intptr_t lparam) {
    switch (msg) {
        case WM_CREATE:
            edge_compute_layout(app);
            return 0;

        case WM_NCCALCSIZE:
            /* Returning 0 removes the standard OS caption bar so tabs live
               directly inside the single merged Fluent titlebar. */
            return 0;

        case WM_NCHITTEST: {
            int32_t x = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t y = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            return (intptr_t)edge_nchittest(app, x, y);
        }

        case WM_SIZE: {
            int32_t w = (int32_t)(uint16_t)(lparam & 0xFFFF);
            int32_t h = (int32_t)(uint16_t)((lparam >> 16) & 0xFFFF);
            app->window_w = (w > 320) ? w : 320;
            app->window_h = (h > 240) ? h : 240;
            edge_compute_layout(app);
            return 0;
        }

        case WM_COMMAND:
            edge_handle_command(app, (uint32_t)(wparam & 0xFFFFu));
            return 0;

        case WM_SYSCOMMAND: {
            uint32_t sc = (uint32_t)(wparam & 0xFFF0u);
            if (sc == SC_MINIMIZE) {
                edge_handle_command(app, ID_WINDOW_MINIMIZE);
            } else if (sc == SC_MAXIMIZE || sc == SC_RESTORE) {
                edge_handle_command(app, ID_WINDOW_MAXIMIZE);
            } else if (sc == SC_CLOSE) {
                edge_handle_command(app, ID_WINDOW_CLOSE);
            }
            return 0;
        }

        case WM_MOUSEMOVE: {
            int32_t x = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t y = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            app->hover = edge_hit_test(app, x, y);
            return 0;
        }

        case WM_LBUTTONDOWN: {
            int32_t x = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t y = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            EdgeHitResult hit = edge_hit_test(app, x, y);
            app->pressed = hit;
            if (hit.kind == EDGE_HIT_TAB && hit.index >= 0 &&
                (uint32_t)hit.index < app->tab_count) {
                app->active_tab = (uint32_t)hit.index;
                edge_sync_omnibox(app);
            } else if (hit.kind == EDGE_HIT_OMNIBOX) {
                app->focus = EDGE_FOCUS_OMNIBOX;
            } else if (hit.kind == EDGE_HIT_NTP_SEARCH_PILL) {
                app->focus = EDGE_FOCUS_NTP_SEARCH;
            }
            return 0;
        }

        case WM_LBUTTONUP: {
            int32_t x = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t y = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            EdgeHitResult hit = edge_hit_test(app, x, y);
            EdgeHitResult prev = app->pressed;
            app->pressed.kind = EDGE_HIT_NONE;
            app->pressed.index = -1;

            if (hit.kind != prev.kind || hit.index != prev.index) {
                return 0;
            }
            switch (hit.kind) {
                case EDGE_HIT_CAPTION_MIN:
                    edge_handle_command(app, ID_WINDOW_MINIMIZE);
                    break;
                case EDGE_HIT_CAPTION_MAX:
                    edge_handle_command(app, ID_WINDOW_MAXIMIZE);
                    break;
                case EDGE_HIT_CAPTION_CLOSE:
                    edge_handle_command(app, ID_WINDOW_CLOSE);
                    break;
                case EDGE_HIT_TAB_CLOSE:
                    if (hit.index >= 0) {
                        edge_close_tab(app, (uint32_t)hit.index);
                    }
                    break;
                case EDGE_HIT_NEW_TAB:
                    edge_handle_command(app, ID_NEW_TAB);
                    break;
                case EDGE_HIT_NAV_BACK:
                    edge_handle_command(app, ID_NAV_BACK);
                    break;
                case EDGE_HIT_NAV_FORWARD:
                    edge_handle_command(app, ID_NAV_FORWARD);
                    break;
                case EDGE_HIT_NAV_RELOAD:
                    edge_handle_command(app, ID_NAV_RELOAD);
                    break;
                case EDGE_HIT_OMNIBOX_STAR:
                    edge_handle_command(app, ID_ADD_FAVORITE);
                    break;
                case EDGE_HIT_BTN_FAVORITES:
                    edge_handle_command(app, ID_OPEN_FAVORITES);
                    break;
                case EDGE_HIT_BTN_DOWNLOADS:
                    edge_handle_command(app, ID_OPEN_DOWNLOADS);
                    break;
                case EDGE_HIT_BTN_PROFILE:
                    edge_handle_command(app, ID_OPEN_PROFILE);
                    break;
                case EDGE_HIT_BTN_MENU:
                    edge_handle_command(app, ID_OPEN_MENU);
                    break;
                case EDGE_HIT_FAVBAR_ITEM:
                    if (hit.index >= 0 && (uint32_t)hit.index < app->favorite_count) {
                        edge_navigate(app, app->favorites[hit.index].url);
                    }
                    break;
                case EDGE_HIT_NTP_SEARCH_MAG:
                    if (app->ntp_search_text[0] != '\0') {
                        edge_navigate(app, app->ntp_search_text);
                        app->ntp_search_text[0] = '\0';
                    } else {
                        app->focus = EDGE_FOCUS_NTP_SEARCH;
                    }
                    break;
                case EDGE_HIT_NTP_SEARCH_MIC:
                    edge_handle_command(app, ID_VOICE_SEARCH);
                    break;
                case EDGE_HIT_NTP_SEARCH_COPILOT:
                    edge_handle_command(app, ID_OPEN_COPILOT_PROMPT);
                    break;
                case EDGE_HIT_NTP_QUICK_LINK:
                    if (hit.index >= 0 && (uint32_t)hit.index < app->quick_link_count) {
                        edge_navigate(app, app->quick_links[hit.index].url);
                    }
                    break;
                default:
                    break;
            }
            return 0;
        }

        case WM_LBUTTONDBLCLK: {
            int32_t x = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t y = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            if (edge_hit_test(app, x, y).kind == EDGE_HIT_CAPTION_DRAG) {
                edge_handle_command(app, ID_WINDOW_MAXIMIZE);
            }
            return 0;
        }

        case WM_KEYDOWN: {
            uint32_t vk = (uint32_t)wparam;
            bool ctrl = (lparam & (intptr_t)MK_CONTROL) != 0;
            bool shift = (lparam & (intptr_t)MK_SHIFT) != 0;

            if (ctrl && vk == 'T') {
                edge_handle_command(app, shift ? ID_REOPEN_CLOSED_TAB : ID_NEW_TAB);
                return 0;
            }
            if (ctrl && vk == 'W') {
                edge_handle_command(app, ID_CLOSE_TAB);
                return 0;
            }
            if (ctrl && vk == 'L') {
                edge_handle_command(app, ID_FOCUS_OMNIBOX);
                return 0;
            }
            if (ctrl && vk == 'D') {
                edge_handle_command(app, ID_ADD_FAVORITE);
                return 0;
            }
            if (ctrl && shift && vk == 'B') {
                edge_handle_command(app, ID_TOGGLE_FAVORITES_BAR);
                return 0;
            }
            if (ctrl && vk == VK_TAB) {
                edge_handle_command(app, shift ? ID_PREV_TAB : ID_NEXT_TAB);
                return 0;
            }
            if (ctrl && vk == VK_OEM_PLUS) {
                edge_handle_command(app, ID_ZOOM_IN);
                return 0;
            }
            if (ctrl && vk == VK_OEM_MINUS) {
                edge_handle_command(app, ID_ZOOM_OUT);
                return 0;
            }
            if (ctrl && vk == '0') {
                edge_handle_command(app, ID_ZOOM_RESET);
                return 0;
            }
            if (vk == VK_F5) {
                edge_handle_command(app, ID_NAV_RELOAD);
                return 0;
            }
            if (vk == VK_F11) {
                edge_handle_command(app, ID_TOGGLE_FULLSCREEN);
                return 0;
            }
            if (vk == VK_ESCAPE) {
                app->active_flyout = EDGE_FLYOUT_NONE;
                return 0;
            }
            if (vk == VK_BACK) {
                if (app->focus == EDGE_FOCUS_OMNIBOX) {
                    edge_backspace_char(app->omnibox_text);
                } else if (app->focus == EDGE_FOCUS_NTP_SEARCH) {
                    edge_backspace_char(app->ntp_search_text);
                }
                return 0;
            }
            if (vk == VK_RETURN) {
                if (app->focus == EDGE_FOCUS_OMNIBOX && app->omnibox_text[0] != '\0') {
                    edge_navigate(app, app->omnibox_text);
                    app->focus = EDGE_FOCUS_PAGE;
                } else if (app->focus == EDGE_FOCUS_NTP_SEARCH && app->ntp_search_text[0] != '\0') {
                    edge_navigate(app, app->ntp_search_text);
                    app->ntp_search_text[0] = '\0';
                    app->focus = EDGE_FOCUS_PAGE;
                }
                return 0;
            }
            return 0;
        }

        case WM_CHAR: {
            uint32_t ch = (uint32_t)wparam;
            if (ch >= 0x20u && ch <= 0x7Eu) {
                if (app->focus == EDGE_FOCUS_OMNIBOX) {
                    edge_append_char(app->omnibox_text, EDGE_TEXT_CAP, (char)ch);
                } else if (app->focus == EDGE_FOCUS_NTP_SEARCH) {
                    edge_append_char(app->ntp_search_text, EDGE_TEXT_CAP, (char)ch);
                }
            }
            return 0;
        }

        case WM_MOUSEWHEEL: {
            if (app->tab_count > 0u) {
                int16_t delta = (int16_t)((wparam >> 16) & 0xFFFFu);
                int32_t next_scroll = app->tabs[app->active_tab].scroll_y - (int32_t)delta / 4;
                app->tabs[app->active_tab].scroll_y = (next_scroll > 0) ? next_scroll : 0;
            }
            return 0;
        }

        case WM_CLOSE:
        case WM_DESTROY:
            app->is_closed = true;
            return 0;

        default:
            return 0;
    }
}

/* ------------------------------------------------------------------------- */
/* Self-contained RGBA32 Fluent Software Rasterizer                          */
/* ------------------------------------------------------------------------- */

static uint32_t edge_lerp_rgba(uint32_t c0, uint32_t c1, int32_t num, int32_t den) {
    if (den <= 0) {
        return c0;
    }
    int32_t t = edge_clamp_i32(num, 0, den);
    uint32_t r0 = (c0 >> 24) & 0xFFu;
    uint32_t g0 = (c0 >> 16) & 0xFFu;
    uint32_t b0 = (c0 >> 8) & 0xFFu;
    uint32_t a0 = c0 & 0xFFu;

    uint32_t r1 = (c1 >> 24) & 0xFFu;
    uint32_t g1 = (c1 >> 16) & 0xFFu;
    uint32_t b1 = (c1 >> 8) & 0xFFu;
    uint32_t a1 = c1 & 0xFFu;

    uint32_t r = (uint32_t)((int32_t)r0 + ((int32_t)r1 - (int32_t)r0) * t / den);
    uint32_t g = (uint32_t)((int32_t)g0 + ((int32_t)g1 - (int32_t)g0) * t / den);
    uint32_t b = (uint32_t)((int32_t)b0 + ((int32_t)b1 - (int32_t)b0) * t / den);
    uint32_t a = (uint32_t)((int32_t)a0 + ((int32_t)a1 - (int32_t)a0) * t / den);
    return (r << 24) | (g << 16) | (b << 8) | a;
}

static void edge_blend_px(uint8_t *fb, int32_t fb_w, int32_t fb_h,
                          int32_t x, int32_t y, uint32_t rgba) {
    if (x < 0 || y < 0 || x >= fb_w || y >= fb_h) {
        return;
    }
    uint32_t sa = rgba & 0xFFu;
    if (sa == 0u) {
        return;
    }
    size_t off = ((size_t)y * (size_t)fb_w + (size_t)x) * 4u;
    uint32_t sr = (rgba >> 24) & 0xFFu;
    uint32_t sg = (rgba >> 16) & 0xFFu;
    uint32_t sb = (rgba >> 8) & 0xFFu;

    if (sa == 255u) {
        fb[off + 0u] = (uint8_t)sr;
        fb[off + 1u] = (uint8_t)sg;
        fb[off + 2u] = (uint8_t)sb;
        fb[off + 3u] = 255u;
        return;
    }
    uint32_t inv = 255u - sa;
    fb[off + 0u] = (uint8_t)((sr * sa + (uint32_t)fb[off + 0u] * inv + 127u) / 255u);
    fb[off + 1u] = (uint8_t)((sg * sa + (uint32_t)fb[off + 1u] * inv + 127u) / 255u);
    fb[off + 2u] = (uint8_t)((sb * sa + (uint32_t)fb[off + 2u] * inv + 127u) / 255u);
    fb[off + 3u] = 255u;
}

static void edge_fill_rect(uint8_t *fb, int32_t fb_w, int32_t fb_h,
                           EdgeRect r, uint32_t rgba) {
    int32_t x0 = edge_clamp_i32(r.x, 0, fb_w);
    int32_t y0 = edge_clamp_i32(r.y, 0, fb_h);
    int32_t x1 = edge_clamp_i32(r.x + r.w, 0, fb_w);
    int32_t y1 = edge_clamp_i32(r.y + r.h, 0, fb_h);
    for (int32_t y = y0; y < y1; y++) {
        for (int32_t x = x0; x < x1; x++) {
            edge_blend_px(fb, fb_w, fb_h, x, y, rgba);
        }
    }
}

static bool edge_inside_rrect(int32_t lx, int32_t ly, int32_t w, int32_t h,
                              int32_t r_top, int32_t r_bot) {
    if (lx < 0 || ly < 0 || lx >= w || ly >= h) {
        return false;
    }
    if (r_top > 0 && ly < r_top) {
        int32_t dy = r_top - 1 - ly;
        if (lx < r_top) {
            int32_t dx = r_top - 1 - lx;
            return (dx * dx + dy * dy) <= (r_top * r_top);
        }
        if (lx >= w - r_top) {
            int32_t dx = lx - (w - r_top);
            return (dx * dx + dy * dy) <= (r_top * r_top);
        }
    }
    if (r_bot > 0 && ly >= h - r_bot) {
        int32_t dy = ly - (h - r_bot);
        if (lx < r_bot) {
            int32_t dx = r_bot - 1 - lx;
            return (dx * dx + dy * dy) <= (r_bot * r_bot);
        }
        if (lx >= w - r_bot) {
            int32_t dx = lx - (w - r_bot);
            return (dx * dx + dy * dy) <= (r_bot * r_bot);
        }
    }
    return true;
}

static void edge_fill_rrect(uint8_t *fb, int32_t fb_w, int32_t fb_h,
                            EdgeRect r, int32_t r_top, int32_t r_bot, uint32_t rgba) {
    if (r.w <= 0 || r.h <= 0) {
        return;
    }
    int32_t max_r = (r.w < r.h ? r.w : r.h) / 2;
    r_top = edge_clamp_i32(r_top, 0, max_r);
    r_bot = edge_clamp_i32(r_bot, 0, max_r);

    for (int32_t ly = 0; ly < r.h; ly++) {
        for (int32_t lx = 0; lx < r.w; lx++) {
            if (edge_inside_rrect(lx, ly, r.w, r.h, r_top, r_bot)) {
                edge_blend_px(fb, fb_w, fb_h, r.x + lx, r.y + ly, rgba);
            }
        }
    }
}

static void edge_stroke_rrect(uint8_t *fb, int32_t fb_w, int32_t fb_h,
                              EdgeRect r, int32_t radius, uint32_t rgba) {
    if (r.w <= 2 || r.h <= 2) {
        return;
    }
    int32_t max_r = (r.w < r.h ? r.w : r.h) / 2;
    int32_t rad = edge_clamp_i32(radius, 0, max_r);
    int32_t inner_rad = (rad > 1) ? (rad - 1) : 0;

    for (int32_t ly = 0; ly < r.h; ly++) {
        for (int32_t lx = 0; lx < r.w; lx++) {
            if (edge_inside_rrect(lx, ly, r.w, r.h, rad, rad) &&
                !edge_inside_rrect(lx - 1, ly - 1, r.w - 2, r.h - 2, inner_rad, inner_rad)) {
                edge_blend_px(fb, fb_w, fb_h, r.x + lx, r.y + ly, rgba);
            }
        }
    }
}

static void edge_draw_soft_shadow(uint8_t *fb, int32_t fb_w, int32_t fb_h,
                                  EdgeRect r, int32_t radius, int32_t layers) {
    for (int32_t s = layers; s >= 1; s--) {
        uint32_t alpha = (uint32_t)(6 + (layers - s) * 5);
        EdgeRect sr = edge_rect_make(
            r.x - s, r.y + 2 + s / 2, r.w + s * 2, r.h + s);
        edge_fill_rrect(fb, fb_w, fb_h, sr, radius + s, radius + s, alpha);
    }
}

static void edge_draw_line(uint8_t *fb, int32_t fb_w, int32_t fb_h,
                           int32_t x0, int32_t y0, int32_t x1, int32_t y1, uint32_t rgba) {
    int32_t dx = (x1 >= x0) ? (x1 - x0) : (x0 - x1);
    int32_t dy = (y1 >= y0) ? (y1 - y0) : (y0 - y1);
    int32_t sx = (x0 < x1) ? 1 : -1;
    int32_t sy = (y0 < y1) ? 1 : -1;
    int32_t err = dx - dy;

    for (;;) {
        edge_blend_px(fb, fb_w, fb_h, x0, y0, rgba);
        if (x0 == x1 && y0 == y1) {
            break;
        }
        int32_t e2 = err * 2;
        if (e2 > -dy) {
            err -= dy;
            x0 += sx;
        }
        if (e2 < dx) {
            err += dx;
            y0 += sy;
        }
    }
}

static void edge_draw_circle_outline(uint8_t *fb, int32_t fb_w, int32_t fb_h,
                                     int32_t cx, int32_t cy, int32_t r, uint32_t rgba) {
    for (int32_t dy = -r; dy <= r; dy++) {
        for (int32_t dx = -r; dx <= r; dx++) {
            int32_t d2 = dx * dx + dy * dy;
            if (d2 <= r * r && d2 >= (r - 2) * (r - 2)) {
                edge_blend_px(fb, fb_w, fb_h, cx + dx, cy + dy, rgba);
            }
        }
    }
}

/* 4-color Microsoft Start logo (2x2 crisp squares). */
static void edge_draw_ms_start_logo(uint8_t *fb, int32_t fb_w, int32_t fb_h, EdgeRect logo) {
    int32_t sq = (EDGE_NTP_LOGO_SIZE - EDGE_NTP_LOGO_GAP) / 2;
    int32_t x0 = logo.x;
    int32_t y0 = logo.y;
    int32_t x1 = x0 + sq + EDGE_NTP_LOGO_GAP;
    int32_t y1 = y0 + sq + EDGE_NTP_LOGO_GAP;

    edge_fill_rect(fb, fb_w, fb_h, edge_rect_make(x0, y0, sq, sq), COL_MS_RED);
    edge_fill_rect(fb, fb_w, fb_h, edge_rect_make(x1, y0, sq, sq), COL_MS_GREEN);
    edge_fill_rect(fb, fb_w, fb_h, edge_rect_make(x0, y1, sq, sq), COL_MS_BLUE);
    edge_fill_rect(fb, fb_w, fb_h, edge_rect_make(x1, y1, sq, sq), COL_MS_YELLOW);
}

/* Magnifying glass glyph inside the NTP pill search bar. */
static void edge_draw_mag_glyph(uint8_t *fb, int32_t fb_w, int32_t fb_h,
                                EdgeRect r, uint32_t rgba) {
    int32_t cx = r.x + 10;
    int32_t cy = r.y + 10;
    edge_draw_circle_outline(fb, fb_w, fb_h, cx, cy, 6, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx + 4, cy + 4, cx + 9, cy + 9, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx + 5, cy + 4, cx + 10, cy + 9, rgba);
}

/* Microphone glyph inside the NTP pill search bar. */
static void edge_draw_mic_glyph(uint8_t *fb, int32_t fb_w, int32_t fb_h,
                                EdgeRect r, uint32_t rgba) {
    int32_t cx = r.x + r.w / 2;
    int32_t top = r.y + 4;
    edge_fill_rrect(fb, fb_w, fb_h, edge_rect_make(cx - 3, top, 6, 10), 3, 3, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx - 5, top + 7, cx - 5, top + 11, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx + 5, top + 7, cx + 5, top + 11, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx - 5, top + 11, cx + 5, top + 11, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx, top + 12, cx, top + 16, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx - 3, top + 16, cx + 3, top + 16, rgba);
}

/* Copilot multi-hue Fluent ribbon glyph inside the NTP pill search bar. */
static void edge_draw_copilot_glyph(uint8_t *fb, int32_t fb_w, int32_t fb_h, EdgeRect r) {
    int32_t cx = r.x + r.w / 2;
    int32_t cy = r.y + r.h / 2;
    edge_fill_rrect(fb, fb_w, fb_h, edge_rect_make(cx - 9, cy - 6, 10, 8), 4, 4, COL_COPILOT_BLUE);
    edge_fill_rrect(fb, fb_w, fb_h, edge_rect_make(cx - 1, cy - 6, 10, 8), 4, 4, COL_COPILOT_CYAN);
    edge_fill_rrect(fb, fb_w, fb_h, edge_rect_make(cx - 8, cy, 9, 7), 3, 3, COL_MS_GREEN);
    edge_fill_rrect(fb, fb_w, fb_h, edge_rect_make(cx - 1, cy, 9, 7), 3, 3, COL_MS_YELLOW);
    edge_fill_rrect(fb, fb_w, fb_h, edge_rect_make(cx - 4, cy - 3, 8, 6), 3, 3, COL_WHITE);
}

/* Subtle scenic Bing gradient NTP with horizon mist, 4-color logo, pill, and cards. */
static void edge_render_ntp(const EdgeFluentApp *app, uint8_t *fb, int32_t fb_w, int32_t fb_h) {
    const EdgeLayout *ly = &app->layout;
    EdgeRect vp = ly->viewport;
    if (vp.w <= 0 || vp.h <= 0) {
        return;
    }

    uint32_t sky_top = (app->theme == EDGE_THEME_LIGHT) ? COL_NTP_LIGHT_SKY_TOP : COL_NTP_DARK_SKY_TOP;
    uint32_t sky_mid = (app->theme == EDGE_THEME_LIGHT) ? COL_NTP_LIGHT_SKY_MID : COL_NTP_DARK_SKY_MID;
    uint32_t horizon = (app->theme == EDGE_THEME_LIGHT) ? COL_NTP_LIGHT_HORIZON : COL_NTP_DARK_HORIZON;
    uint32_t ridge_far = (app->theme == EDGE_THEME_LIGHT) ? COL_NTP_LIGHT_RIDGE_FAR : COL_NTP_DARK_RIDGE_FAR;
    uint32_t ridge_near = (app->theme == EDGE_THEME_LIGHT) ? COL_NTP_LIGHT_RIDGE_NEAR : COL_NTP_DARK_RIDGE_NEAR;

    int32_t mid_h = vp.h / 2;
    for (int32_t row = 0; row < vp.h; row++) {
        uint32_t c;
        if (row < mid_h) {
            c = edge_lerp_rgba(sky_top, sky_mid, row, mid_h);
        } else {
            c = edge_lerp_rgba(sky_mid, horizon, row - mid_h, vp.h - mid_h);
        }
        int32_t y = vp.y + row;
        for (int32_t x = vp.x; x < vp.x + vp.w; x++) {
            edge_blend_px(fb, fb_w, fb_h, x, y, c);
        }
    }

    /* Subtle low-contrast scenic horizon ridge silhouettes at the bottom of NTP. */
    int32_t base_far = vp.y + (vp.h * 82) / 100;
    int32_t base_near = vp.y + (vp.h * 90) / 100;
    for (int32_t x = vp.x; x < vp.x + vp.w; x++) {
        int32_t wave_far = ((x * 3) / 19) % 24;
        if (wave_far > 12) {
            wave_far = 24 - wave_far;
        }
        int32_t yf = base_far - wave_far;
        for (int32_t y = yf; y < vp.y + vp.h; y++) {
            edge_blend_px(fb, fb_w, fb_h, x, y, ridge_far);
        }

        int32_t wave_near = ((x * 5 + 41) / 29) % 18;
        if (wave_near > 9) {
            wave_near = 18 - wave_near;
        }
        int32_t yn = base_near - wave_near;
        for (int32_t y = yn; y < vp.y + vp.h; y++) {
            edge_blend_px(fb, fb_w, fb_h, x, y, ridge_near);
        }
    }

    /* 4-color Microsoft Start logo. */
    edge_draw_ms_start_logo(fb, fb_w, fb_h, ly->ntp_logo);

    /* Crisp shadowed pill search bar with magnifying glass, mic, and Copilot. */
    edge_draw_soft_shadow(fb, fb_w, fb_h, ly->ntp_search_pill, EDGE_NTP_PILL_RADIUS, 4);
    edge_fill_rrect(fb, fb_w, fb_h, ly->ntp_search_pill,
                    EDGE_NTP_PILL_RADIUS, EDGE_NTP_PILL_RADIUS, COL_NTP_PILL_BG);
    uint32_t pill_border = (app->focus == EDGE_FOCUS_NTP_SEARCH)
                               ? COL_LIGHT_ACCENT
                               : COL_NTP_PILL_BORDER;
    edge_stroke_rrect(fb, fb_w, fb_h, ly->ntp_search_pill, EDGE_NTP_PILL_RADIUS, pill_border);
    edge_draw_mag_glyph(fb, fb_w, fb_h, ly->ntp_mag_glyph, COL_LIGHT_TEXT_MUTED);
    edge_draw_mic_glyph(fb, fb_w, fb_h, ly->ntp_mic_glyph, COL_LIGHT_ACCENT);
    edge_draw_copilot_glyph(fb, fb_w, fb_h, ly->ntp_copilot_glyph);

    /* Clean white rounded quick-link cards. */
    for (uint32_t i = 0u; i < ly->ntp_card_count && i < EDGE_MAX_QUICK_LINKS; i++) {
        EdgeRect card = ly->ntp_cards[i];
        bool hovered = (app->hover.kind == EDGE_HIT_NTP_QUICK_LINK &&
                        app->hover.index == (int32_t)i);
        edge_draw_soft_shadow(fb, fb_w, fb_h, card, EDGE_NTP_CARD_RADIUS, hovered ? 3 : 2);
        edge_fill_rrect(fb, fb_w, fb_h, card,
                        EDGE_NTP_CARD_RADIUS, EDGE_NTP_CARD_RADIUS,
                        hovered ? COL_NTP_CARD_HOVER : COL_NTP_CARD_BG);
        edge_stroke_rrect(fb, fb_w, fb_h, card, EDGE_NTP_CARD_RADIUS, COL_NTP_CARD_BORDER);

        /* Centered rounded-square favicon tile inside the white card. */
        EdgeRect icon = edge_rect_make(card.x + (card.w - 36) / 2, card.y + 16, 36, 36);
        edge_fill_rrect(fb, fb_w, fb_h, icon, 8, 8, app->quick_links[i].accent_rgba);
        /* Crisp inner highlight dot representing site emblem. */
        EdgeRect dot = edge_rect_make(icon.x + 12, icon.y + 12, 12, 12);
        edge_fill_rrect(fb, fb_w, fb_h, dot, 3, 3, COL_WHITE);
    }
}

/* Render the full Windows 11 Authentic Fluent Edge frame into RGBA32 buffer. */
bool edge_render_rgba32(const EdgeFluentApp *app, uint8_t *fb, int32_t fb_w, int32_t fb_h) {
    if (fb == NULL || fb_w <= 0 || fb_h <= 0) {
        return false;
    }
    const EdgeLayout *ly = &app->layout;
    bool dark = (app->theme == EDGE_THEME_DARK);

    uint32_t strip_bg = app->is_inprivate
                            ? COL_INPRIVATE_STRIP
                            : (dark ? COL_DARK_TAB_STRIP : COL_LIGHT_TAB_STRIP);
    uint32_t tab_active_bg = dark ? COL_DARK_TAB_ACTIVE : COL_LIGHT_TAB_ACTIVE;
    uint32_t tab_hover_bg = dark ? COL_DARK_TAB_HOVER : COL_LIGHT_TAB_HOVER;
    uint32_t tab_sep = dark ? COL_DARK_TAB_SEP : COL_LIGHT_TAB_SEP;
    uint32_t toolbar_bg = app->is_inprivate
                              ? COL_INPRIVATE_TOOLBAR
                              : (dark ? COL_DARK_TOOLBAR : COL_LIGHT_TOOLBAR);
    uint32_t toolbar_border = dark ? COL_DARK_TOOLBAR_BORDER : COL_LIGHT_TOOLBAR_BORDER;
    uint32_t omni_bg = (app->focus == EDGE_FOCUS_OMNIBOX)
                           ? (dark ? COL_DARK_OMNIBOX_FOCUS_BG : COL_LIGHT_OMNIBOX_FOCUS_BG)
                           : (dark ? COL_DARK_OMNIBOX_BG : COL_LIGHT_OMNIBOX_BG);
    uint32_t omni_border = (app->focus == EDGE_FOCUS_OMNIBOX)
                               ? (dark ? COL_DARK_ACCENT : COL_LIGHT_ACCENT)
                               : (dark ? COL_DARK_OMNIBOX_BORDER : COL_LIGHT_OMNIBOX_BORDER);
    uint32_t icon_col = dark ? COL_DARK_TEXT : COL_LIGHT_TEXT;
    uint32_t muted_col = dark ? COL_DARK_TEXT_MUTED : COL_LIGHT_TEXT_MUTED;
    uint32_t btn_hover = dark ? COL_DARK_BTN_HOVER : COL_LIGHT_BTN_HOVER;

    /* 1. Single merged titlebar + Fluent tab strip (ZERO double titlebar). */
    if (ly->tab_strip.h > 0) {
        edge_fill_rect(fb, fb_w, fb_h, ly->tab_strip, strip_bg);

        for (uint32_t i = 0u; i < ly->tab_count && i < EDGE_MAX_TABS; i++) {
            EdgeRect tr = ly->tabs[i];
            bool is_active = (i == app->active_tab);
            bool is_hover = (app->hover.kind == EDGE_HIT_TAB && app->hover.index == (int32_t)i);

            if (is_active) {
                edge_fill_rrect(fb, fb_w, fb_h, tr, EDGE_TAB_RADIUS, 0, tab_active_bg);
            } else if (is_hover) {
                edge_fill_rrect(fb, fb_w, fb_h, tr, EDGE_TAB_RADIUS, 0, tab_hover_bg);
            } else if (i + 1u != app->active_tab) {
                edge_fill_rect(fb, fb_w, fb_h,
                               edge_rect_make(tr.x + tr.w - 1, tr.y + 8, 1, 18), tab_sep);
            }

            /* Close 'x' glyph on active or hovered unpinned tabs. */
            if ((is_active || is_hover) && ly->tab_closes[i].w > 0) {
                EdgeRect cr = ly->tab_closes[i];
                int32_t cx = cr.x + cr.w / 2;
                int32_t cy = cr.y + cr.h / 2;
                edge_draw_line(fb, fb_w, fb_h, cx - 3, cy - 3, cx + 3, cy + 3, muted_col);
                edge_draw_line(fb, fb_w, fb_h, cx + 3, cy - 3, cx - 3, cy + 3, muted_col);
            }
        }

        /* '+' New Tab button inside the merged tab strip. */
        if (app->hover.kind == EDGE_HIT_NEW_TAB) {
            edge_fill_rrect(fb, fb_w, fb_h, ly->new_tab_btn, 6, 6, btn_hover);
        }
        int32_t ncx = ly->new_tab_btn.x + ly->new_tab_btn.w / 2;
        int32_t ncy = ly->new_tab_btn.y + ly->new_tab_btn.h / 2;
        edge_draw_line(fb, fb_w, fb_h, ncx - 5, ncy, ncx + 5, ncy, icon_col);
        edge_draw_line(fb, fb_w, fb_h, ncx, ncy - 5, ncx, ncy + 5, icon_col);

        /* Integrated Win11 caption buttons: Minimize, Maximize, Close. */
        if (app->hover.kind == EDGE_HIT_CAPTION_MIN) {
            edge_fill_rect(fb, fb_w, fb_h, ly->caption_min, btn_hover);
        }
        edge_draw_line(fb, fb_w, fb_h,
                       ly->caption_min.x + 18, ly->caption_min.y + 16,
                       ly->caption_min.x + 28, ly->caption_min.y + 16, icon_col);

        if (app->hover.kind == EDGE_HIT_CAPTION_MAX) {
            edge_fill_rect(fb, fb_w, fb_h, ly->caption_max, btn_hover);
        }
        edge_stroke_rrect(fb, fb_w, fb_h,
                          edge_rect_make(ly->caption_max.x + 18, ly->caption_max.y + 11, 10, 10),
                          1, icon_col);

        bool close_hover = (app->hover.kind == EDGE_HIT_CAPTION_CLOSE);
        if (close_hover) {
            edge_fill_rect(fb, fb_w, fb_h, ly->caption_close, COL_CAPTION_CLOSE_HOVER);
        }
        uint32_t x_col = close_hover ? COL_WHITE : icon_col;
        int32_t clx = ly->caption_close.x + 23;
        int32_t cly = ly->caption_close.y + 16;
        edge_draw_line(fb, fb_w, fb_h, clx - 4, cly - 4, clx + 4, cly + 4, x_col);
        edge_draw_line(fb, fb_w, fb_h, clx + 4, cly - 4, clx - 4, cly + 4, x_col);
    }

    /* 2. Navigation toolbar + pill-shaped Fluent omnibox. */
    if (ly->toolbar.h > 0) {
        edge_fill_rect(fb, fb_w, fb_h, ly->toolbar, toolbar_bg);
        edge_fill_rect(fb, fb_w, fb_h,
                       edge_rect_make(0, ly->toolbar.y + ly->toolbar.h - 1, ly->window_w, 1),
                       toolbar_border);

        /* Back / Forward / Reload glyphs. */
        uint32_t back_col = edge_can_go_back(app) ? icon_col : muted_col;
        int32_t bx = ly->nav_back.x + 15;
        int32_t by = ly->nav_back.y + 15;
        edge_draw_line(fb, fb_w, fb_h, bx - 5, by, bx + 5, by, back_col);
        edge_draw_line(fb, fb_w, fb_h, bx - 5, by, bx - 1, by - 4, back_col);
        edge_draw_line(fb, fb_w, fb_h, bx - 5, by, bx - 1, by + 4, back_col);

        uint32_t fwd_col = edge_can_go_forward(app) ? icon_col : muted_col;
        int32_t fx = ly->nav_forward.x + 15;
        int32_t fy = ly->nav_forward.y + 15;
        edge_draw_line(fb, fb_w, fb_h, fx - 5, fy, fx + 5, fy, fwd_col);
        edge_draw_line(fb, fb_w, fb_h, fx + 5, fy, fx + 1, fy - 4, fwd_col);
        edge_draw_line(fb, fb_w, fb_h, fx + 5, fy, fx + 1, fy + 4, fwd_col);

        edge_draw_circle_outline(fb, fb_w, fb_h,
                                 ly->nav_reload.x + 15, ly->nav_reload.y + 15, 5, icon_col);

        /* Pill omnibox. */
        edge_fill_rrect(fb, fb_w, fb_h, ly->omnibox,
                        EDGE_OMNIBOX_RADIUS, EDGE_OMNIBOX_RADIUS, omni_bg);
        edge_stroke_rrect(fb, fb_w, fb_h, ly->omnibox, EDGE_OMNIBOX_RADIUS, omni_border);

        /* Inline Favorites star indicator inside omnibox. */
        bool fav = (app->tab_count > 0u) &&
                   edge_is_url_favorited(app, app->tabs[app->active_tab].url);
        uint32_t star_col = fav ? (dark ? COL_DARK_ACCENT : COL_LIGHT_ACCENT) : muted_col;
        edge_draw_circle_outline(fb, fb_w, fb_h,
                                 ly->omnibox_star.x + 12, ly->omnibox_star.y + 12, 5, star_col);

        /* Clean monochrome right toolbar icons (Favorites, Downloads, Profile, '...'). */
        edge_draw_circle_outline(fb, fb_w, fb_h,
                                 ly->btn_favorites.x + 15, ly->btn_favorites.y + 15, 5, muted_col);
        edge_draw_line(fb, fb_w, fb_h,
                       ly->btn_downloads.x + 15, ly->btn_downloads.y + 10,
                       ly->btn_downloads.x + 15, ly->btn_downloads.y + 19, muted_col);
        edge_draw_circle_outline(fb, fb_w, fb_h,
                                 ly->btn_profile.x + 15, ly->btn_profile.y + 15, 6, muted_col);
        for (int32_t d = -4; d <= 4; d += 4) {
            edge_fill_rect(fb, fb_w, fb_h,
                           edge_rect_make(ly->btn_menu.x + 14 + d, ly->btn_menu.y + 14, 2, 2),
                           icon_col);
        }
    }

    /* 3. Optional Favorites bar. */
    if (ly->favbar.h > 0) {
        edge_fill_rect(fb, fb_w, fb_h, ly->favbar, toolbar_bg);
        edge_fill_rect(fb, fb_w, fb_h,
                       edge_rect_make(0, ly->favbar.y + ly->favbar.h - 1, ly->window_w, 1),
                       toolbar_border);
    }

    /* 4. Full-width content viewport (scenic Bing NTP or clean page surface). */
    if (app->tab_count > 0u && edge_is_new_tab_url(app->tabs[app->active_tab].url)) {
        edge_render_ntp(app, fb, fb_w, fb_h);
    } else {
        uint32_t page_bg = dark ? 0x1E2228FFu : COL_WHITE;
        edge_fill_rect(fb, fb_w, fb_h, ly->viewport, page_bg);
    }

    return true;
}
