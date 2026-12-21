//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/core/edge_fluent_c.c`.
//!
//! Authentic Windows 11 Microsoft Edge (`msedge.exe`, Fluent UI):
//! - Single merged titlebar and Fluent tab strip (`WM_NCCALCSIZE` returns 0,
//!   zero double titlebar, integrated Win11 Min/Max/Close caption buttons)
//! - Full-width content viewport with zero right-sidebar C/S/T/D icon blobs
//! - Pill-shaped Fluent omnibox with URL/search resolution, security badge,
//!   and inline Favorites star toggle
//! - Subtle scenic Bing gradient New Tab Page (`edge://newtab`) with:
//!   - 4-color Microsoft Start logo (2x2 squares)
//!   - Crisp shadowed pill search bar with magnifying glass, microphone,
//!     and Copilot glyphs
//!   - Clean white rounded quick-link cards with hover elevation
//! - Tab lifecycle, per-tab history, zoom, InPrivate mode, Light/Dark Mica,
//!   Win32 `WndProc` dispatch, and RGBA32 software rasterizer.

#![forbid(unsafe_code)]
#![allow(dead_code)]

/* ------------------------------------------------------------------------- */
/* PE metadata and Win32 window class constants                              */
/* ------------------------------------------------------------------------- */

pub const EDGE_PE_FILE_NAME: &str = "msedge.exe";
pub const EDGE_PE_PRODUCT_NAME: &str = "Microsoft Edge";
pub const EDGE_PE_FILE_VERSION: &str = "131.0.2903.86";
pub const EDGE_PE_CHROMIUM_VERSION: &str = "131.0.6778.109";
pub const EDGE_PE_IMAGE_BYTES: u32 = 4_291_648;
pub const EDGE_PE_ENTRY_RVA: u32 = 0x000B_8F20;

pub const EDGE_CLASS_WIDGET_WIN: &str = "Chrome_WidgetWin_1";
pub const EDGE_CLASS_RENDER_HOST: &str = "Chrome_RenderWidgetHostHWND";
pub const EDGE_CLASS_TAB_STRIP: &str = "EdgeFluentTabStrip";
pub const EDGE_CLASS_OMNIBOX: &str = "EdgeOmniboxView";

pub const EDGE_URL_NEWTAB: &str = "edge://newtab";
pub const EDGE_URL_SETTINGS: &str = "edge://settings";
pub const EDGE_URL_HISTORY: &str = "edge://history";
pub const EDGE_URL_DOWNLOADS: &str = "edge://downloads";
pub const EDGE_URL_VERSION: &str = "edge://version";
pub const EDGE_URL_FAVORITES: &str = "edge://favorites";

/* Architectural invariants: single merged titlebar, no right sidebar blobs. */
pub const EDGE_DOUBLE_TITLEBAR: u32 = 0;
pub const EDGE_RIGHT_SIDEBAR_BLOBS: u32 = 0;

/* ------------------------------------------------------------------------- */
/* Win32 message constants                                                   */
/* ------------------------------------------------------------------------- */

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_ACTIVATE: u32 = 0x0006;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_KILLFOCUS: u32 = 0x0008;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_ERASEBKGND: u32 = 0x0014;
pub const WM_NCCALCSIZE: u32 = 0x0083;
pub const WM_NCHITTEST: u32 = 0x0084;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_RBUTTONUP: u32 = 0x0205;
pub const WM_MOUSEWHEEL: u32 = 0x020A;
pub const WM_DPICHANGED: u32 = 0x02E0;
pub const WM_THEMECHANGED: u32 = 0x031A;
pub const WM_USER: u32 = 0x0400;

/* ------------------------------------------------------------------------- */
/* Win32 WM_NCHITTEST return codes                                           */
/* ------------------------------------------------------------------------- */

pub const HTNOWHERE: i32 = 0;
pub const HTCLIENT: i32 = 1;
pub const HTCAPTION: i32 = 2;
pub const HTMINBUTTON: i32 = 8;
pub const HTMAXBUTTON: i32 = 9;
pub const HTLEFT: i32 = 10;
pub const HTRIGHT: i32 = 11;
pub const HTTOP: i32 = 12;
pub const HTTOPLEFT: i32 = 13;
pub const HTTOPRIGHT: i32 = 14;
pub const HTBOTTOM: i32 = 15;
pub const HTBOTTOMLEFT: i32 = 16;
pub const HTBOTTOMRIGHT: i32 = 17;
pub const HTCLOSE: i32 = 20;

/* ------------------------------------------------------------------------- */
/* Win32 WM_SYSCOMMAND and virtual key constants                             */
/* ------------------------------------------------------------------------- */

pub const SC_MINIMIZE: u32 = 0xF020;
pub const SC_MAXIMIZE: u32 = 0xF030;
pub const SC_CLOSE: u32 = 0xF060;
pub const SC_RESTORE: u32 = 0xF120;

pub const VK_BACK: u32 = 0x08;
pub const VK_TAB: u32 = 0x09;
pub const VK_RETURN: u32 = 0x0D;
pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_LEFT: u32 = 0x25;
pub const VK_UP: u32 = 0x26;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DOWN: u32 = 0x28;
pub const VK_DELETE: u32 = 0x2E;
pub const VK_F5: u32 = 0x74;
pub const VK_F6: u32 = 0x75;
pub const VK_F11: u32 = 0x7A;
pub const VK_OEM_PLUS: u32 = 0xBB;
pub const VK_OEM_MINUS: u32 = 0xBD;

pub const MK_LBUTTON: u32 = 0x0001;
pub const MK_SHIFT: u32 = 0x0004;
pub const MK_CONTROL: u32 = 0x0008;

/* ------------------------------------------------------------------------- */
/* Edge command, dialog, and control IDs                                     */
/* ------------------------------------------------------------------------- */

pub const ID_NEW_TAB: u32 = 41001;
pub const ID_NEW_WINDOW: u32 = 41002;
pub const ID_NEW_INPRIVATE: u32 = 41003;
pub const ID_CLOSE_TAB: u32 = 41004;
pub const ID_REOPEN_CLOSED_TAB: u32 = 41005;
pub const ID_DUPLICATE_TAB: u32 = 41006;
pub const ID_PIN_TAB: u32 = 41007;
pub const ID_MUTE_TAB: u32 = 41008;
pub const ID_CLOSE_OTHER_TABS: u32 = 41009;
pub const ID_NEXT_TAB: u32 = 41011;
pub const ID_PREV_TAB: u32 = 41012;

pub const ID_NAV_BACK: u32 = 41020;
pub const ID_NAV_FORWARD: u32 = 41021;
pub const ID_NAV_RELOAD: u32 = 41022;
pub const ID_NAV_STOP: u32 = 41023;
pub const ID_NAV_HOME: u32 = 41024;
pub const ID_FOCUS_OMNIBOX: u32 = 41025;
pub const ID_FOCUS_NTP_SEARCH: u32 = 41026;

pub const ID_ADD_FAVORITE: u32 = 41030;
pub const ID_TOGGLE_FAVORITES_BAR: u32 = 41031;
pub const ID_OPEN_FAVORITES: u32 = 41032;

pub const ID_OPEN_DOWNLOADS: u32 = 41040;
pub const ID_OPEN_HISTORY: u32 = 41041;
pub const ID_OPEN_MENU: u32 = 41042;
pub const ID_OPEN_SETTINGS: u32 = 41044;
pub const ID_OPEN_PROFILE: u32 = 41045;
pub const ID_OPEN_COPILOT_PROMPT: u32 = 41046;
pub const ID_VOICE_SEARCH: u32 = 41047;

pub const ID_ZOOM_IN: u32 = 41050;
pub const ID_ZOOM_OUT: u32 = 41051;
pub const ID_ZOOM_RESET: u32 = 41052;
pub const ID_TOGGLE_THEME: u32 = 41053;
pub const ID_TOGGLE_FULLSCREEN: u32 = 41058;

pub const ID_WINDOW_MINIMIZE: u32 = 41080;
pub const ID_WINDOW_MAXIMIZE: u32 = 41081;
pub const ID_WINDOW_CLOSE: u32 = 41082;

pub const ID_ABOUT_EDGE: u32 = 41070;
pub const ID_EXIT: u32 = 41071;

pub const IDD_ADD_FAVORITE: u32 = 5001;
pub const IDD_DOWNLOADS_FLYOUT: u32 = 5002;
pub const IDD_HISTORY_FLYOUT: u32 = 5003;
pub const IDD_SETTINGS_FLYOUT: u32 = 5004;
pub const IDD_ABOUT_EDGE: u32 = 5006;

pub const IDC_TAB_STRIP: u32 = 5100;
pub const IDC_OMNIBOX_EDIT: u32 = 5101;
pub const IDC_NTP_SEARCH_EDIT: u32 = 5102;
pub const IDC_FAVORITES_BAR: u32 = 5103;
pub const IDC_CONTENT_VIEW: u32 = 5104;

/* ------------------------------------------------------------------------- */
/* Fluent layout geometry constants (100% DPI / 96 DPI base metrics)         */
/* ------------------------------------------------------------------------- */

pub const EDGE_TAB_STRIP_HEIGHT: i32 = 40;
pub const EDGE_TOOLBAR_HEIGHT: i32 = 40;
pub const EDGE_FAVBAR_HEIGHT: i32 = 28;
pub const EDGE_CAPTION_BTN_WIDTH: i32 = 46;
pub const EDGE_CAPTION_BTN_HEIGHT: i32 = 32;
pub const EDGE_CAPTION_TOTAL_WIDTH: i32 = EDGE_CAPTION_BTN_WIDTH * 3;
pub const EDGE_RESIZE_BORDER: i32 = 6;

pub const EDGE_TAB_LEFT_PAD: i32 = 8;
pub const EDGE_TAB_TOP_PAD: i32 = 6;
pub const EDGE_TAB_HEIGHT: i32 = 34;
pub const EDGE_TAB_MIN_WIDTH: i32 = 76;
pub const EDGE_TAB_MAX_WIDTH: i32 = 232;
pub const EDGE_TAB_PINNED_WIDTH: i32 = 42;
pub const EDGE_TAB_GAP: i32 = 2;
pub const EDGE_TAB_RADIUS: i32 = 8;
pub const EDGE_NEW_TAB_BTN_SIZE: i32 = 28;

pub const EDGE_NAV_BTN_SIZE: i32 = 30;
pub const EDGE_NAV_BTN_GAP: i32 = 4;
pub const EDGE_OMNIBOX_HEIGHT: i32 = 30;
pub const EDGE_OMNIBOX_RADIUS: i32 = 15;
pub const EDGE_TOOLBAR_PAD_X: i32 = 8;

pub const EDGE_NTP_LOGO_SIZE: i32 = 28;
pub const EDGE_NTP_LOGO_GAP: i32 = 2;
pub const EDGE_NTP_PILL_MAX_W: i32 = 620;
pub const EDGE_NTP_PILL_MIN_W: i32 = 260;
pub const EDGE_NTP_PILL_H: i32 = 48;
pub const EDGE_NTP_PILL_RADIUS: i32 = 24;
pub const EDGE_NTP_CARD_W: i32 = 96;
pub const EDGE_NTP_CARD_H: i32 = 92;
pub const EDGE_NTP_CARD_RADIUS: i32 = 12;
pub const EDGE_NTP_CARD_GAP: i32 = 16;

pub const EDGE_MAX_TABS: usize = 16;
pub const EDGE_MAX_CLOSED_TABS: usize = 16;
pub const EDGE_MAX_TAB_HISTORY: usize = 16;
pub const EDGE_MAX_QUICK_LINKS: usize = 8;
pub const EDGE_MAX_FAVORITES: usize = 16;
pub const EDGE_MAX_GLOBAL_HISTORY: usize = 32;
pub const EDGE_MAX_DOWNLOADS: usize = 16;

/* ------------------------------------------------------------------------- */
/* Authentic Win11 Fluent & Bing NTP RGBA32 color palette (0xRRGGBBAA)       */
/* ------------------------------------------------------------------------- */

pub const COL_LIGHT_TAB_STRIP: u32 = 0xE8EE_F5FF;
pub const COL_LIGHT_TAB_ACTIVE: u32 = 0xFFFF_FFFF;
pub const COL_LIGHT_TAB_HOVER: u32 = 0xF3F6_FAFF;
pub const COL_LIGHT_TAB_SEP: u32 = 0xC8D1_DCFF;
pub const COL_LIGHT_TOOLBAR: u32 = 0xFFFF_FFFF;
pub const COL_LIGHT_TOOLBAR_BORDER: u32 = 0xE5E8_ECFF;
pub const COL_LIGHT_OMNIBOX_BG: u32 = 0xF3F5_F8FF;
pub const COL_LIGHT_OMNIBOX_FOCUS_BG: u32 = 0xFFFF_FFFF;
pub const COL_LIGHT_OMNIBOX_BORDER: u32 = 0xD8DD_E6FF;
pub const COL_LIGHT_ACCENT: u32 = 0x0067_C0FF;
pub const COL_LIGHT_TEXT: u32 = 0x1F23_28FF;
pub const COL_LIGHT_TEXT_MUTED: u32 = 0x5F63_68FF;
pub const COL_LIGHT_BTN_HOVER: u32 = 0xE9ED_F2FF;
pub const COL_CAPTION_CLOSE_HOVER: u32 = 0xC42B_1CFF;
pub const COL_WHITE: u32 = 0xFFFF_FFFF;

pub const COL_DARK_TAB_STRIP: u32 = 0x1E22_28FF;
pub const COL_DARK_TAB_ACTIVE: u32 = 0x2D31_38FF;
pub const COL_DARK_TAB_HOVER: u32 = 0x272B_32FF;
pub const COL_DARK_TAB_SEP: u32 = 0x3D43_4DFF;
pub const COL_DARK_TOOLBAR: u32 = 0x2D31_38FF;
pub const COL_DARK_TOOLBAR_BORDER: u32 = 0x3E44_4EFF;
pub const COL_DARK_OMNIBOX_BG: u32 = 0x1F23_29FF;
pub const COL_DARK_OMNIBOX_FOCUS_BG: u32 = 0x1A1E_24FF;
pub const COL_DARK_OMNIBOX_BORDER: u32 = 0x454B_55FF;
pub const COL_DARK_ACCENT: u32 = 0x60CD_FFFF;
pub const COL_DARK_TEXT: u32 = 0xF3F5_F8FF;
pub const COL_DARK_TEXT_MUTED: u32 = 0xA6AE_BAFF;
pub const COL_DARK_BTN_HOVER: u32 = 0x3A3F_47FF;

pub const COL_INPRIVATE_STRIP: u32 = 0x1B20_38FF;
pub const COL_INPRIVATE_TOOLBAR: u32 = 0x262C_4AFF;

pub const COL_NTP_LIGHT_SKY_TOP: u32 = 0xD2E4_F7FF;
pub const COL_NTP_LIGHT_SKY_MID: u32 = 0xE6F0_FAFF;
pub const COL_NTP_LIGHT_HORIZON: u32 = 0xF5F7_FAFF;
pub const COL_NTP_LIGHT_RIDGE_FAR: u32 = 0xC7D9_EAFF;
pub const COL_NTP_LIGHT_RIDGE_NEAR: u32 = 0xB6CC_E0FF;

pub const COL_NTP_DARK_SKY_TOP: u32 = 0x141D_2BFF;
pub const COL_NTP_DARK_SKY_MID: u32 = 0x1D2B_3FFF;
pub const COL_NTP_DARK_HORIZON: u32 = 0x2637_4DFF;
pub const COL_NTP_DARK_RIDGE_FAR: u32 = 0x1825_36FF;
pub const COL_NTP_DARK_RIDGE_NEAR: u32 = 0x121C_29FF;

pub const COL_MS_RED: u32 = 0xF250_22FF;
pub const COL_MS_GREEN: u32 = 0x7FBA_00FF;
pub const COL_MS_BLUE: u32 = 0x00A4_EFFF;
pub const COL_MS_YELLOW: u32 = 0xFFB9_00FF;

pub const COL_NTP_PILL_BG: u32 = 0xFFFF_FFFF;
pub const COL_NTP_PILL_BORDER: u32 = 0xE2E6_ECFF;
pub const COL_NTP_CARD_BG: u32 = 0xFFFF_FFFF;
pub const COL_NTP_CARD_HOVER: u32 = 0xF8FA_FDFF;
pub const COL_NTP_CARD_BORDER: u32 = 0xE5E9_F0FF;
pub const COL_COPILOT_BLUE: u32 = 0x0078_D4FF;
pub const COL_COPILOT_CYAN: u32 = 0x28AF_EAFF;

/* ------------------------------------------------------------------------- */
/* Core data structures                                                      */
/* ------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct EdgeRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl EdgeRect {
    pub fn make(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            x,
            y,
            w: w.max(0),
            h: h.max(0),
        }
    }

    pub fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && py >= self.y && px < (self.x + self.w) && py < (self.y + self.h)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EdgeTheme {
    Light = 0,
    Dark = 1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EdgeSecurityState {
    Internal = 0,
    Https = 1,
    Http = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EdgeFocusTarget {
    None = 0,
    Omnibox = 1,
    NtpSearch = 2,
    Page = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EdgeFlyoutKind {
    None = 0,
    Menu = 1,
    Downloads = 2,
    History = 3,
    Favorites = 4,
    Profile = 5,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EdgeHitKind {
    None = 0,
    CaptionDrag = 1,
    CaptionMin = 2,
    CaptionMax = 3,
    CaptionClose = 4,
    Tab = 5,
    TabClose = 6,
    NewTab = 7,
    NavBack = 8,
    NavForward = 9,
    NavReload = 10,
    Omnibox = 11,
    OmniboxStar = 12,
    BtnFavorites = 13,
    BtnDownloads = 14,
    BtnProfile = 15,
    BtnMenu = 16,
    FavbarItem = 17,
    NtpSearchPill = 18,
    NtpSearchMag = 19,
    NtpSearchMic = 20,
    NtpSearchCopilot = 21,
    NtpQuickLink = 22,
    Viewport = 23,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EdgeHitResult {
    pub kind: EdgeHitKind,
    pub index: i32,
}

impl Default for EdgeHitResult {
    fn default() -> Self {
        Self {
            kind: EdgeHitKind::None,
            index: -1,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EdgeTab {
    pub id: u32,
    pub title: String,
    pub url: String,
    pub is_pinned: bool,
    pub is_muted: bool,
    pub is_loading: bool,
    pub security: EdgeSecurityState,
    pub zoom_percent: i32,
    pub scroll_y: i32,
    pub history_urls: Vec<String>,
    pub history_titles: Vec<String>,
    pub history_index: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EdgeClosedTab {
    pub title: String,
    pub url: String,
    pub was_pinned: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EdgeQuickLink {
    pub title: String,
    pub url: String,
    pub accent_rgba: u32,
    pub glyph: char,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EdgeFavorite {
    pub title: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EdgeHistoryEntry {
    pub title: String,
    pub url: String,
    pub visit_count: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EdgeDownloadState {
    InProgress = 0,
    Paused = 1,
    Completed = 2,
    Cancelled = 3,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EdgeDownloadItem {
    pub filename: String,
    pub url: String,
    pub total_bytes: u64,
    pub received_bytes: u64,
    pub state: EdgeDownloadState,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct EdgeLayout {
    pub window_w: i32,
    pub window_h: i32,

    pub tab_strip: EdgeRect,
    pub caption_min: EdgeRect,
    pub caption_max: EdgeRect,
    pub caption_close: EdgeRect,
    pub tabs: Vec<EdgeRect>,
    pub tab_closes: Vec<EdgeRect>,
    pub new_tab_btn: EdgeRect,

    pub toolbar: EdgeRect,
    pub nav_back: EdgeRect,
    pub nav_forward: EdgeRect,
    pub nav_reload: EdgeRect,
    pub omnibox: EdgeRect,
    pub omnibox_star: EdgeRect,
    pub btn_favorites: EdgeRect,
    pub btn_downloads: EdgeRect,
    pub btn_profile: EdgeRect,
    pub btn_menu: EdgeRect,

    pub favbar: EdgeRect,
    pub fav_items: Vec<EdgeRect>,

    pub viewport: EdgeRect,

    pub ntp_logo: EdgeRect,
    pub ntp_search_pill: EdgeRect,
    pub ntp_mag_glyph: EdgeRect,
    pub ntp_mic_glyph: EdgeRect,
    pub ntp_copilot_glyph: EdgeRect,
    pub ntp_cards: Vec<EdgeRect>,
}

#[derive(Debug, Clone)]
pub struct EdgeFluentApp {
    pub window_w: i32,
    pub window_h: i32,
    pub is_maximized: bool,
    pub is_minimized: bool,
    pub is_fullscreen: bool,
    pub is_closed: bool,
    pub is_inprivate: bool,
    pub show_favorites_bar: bool,
    pub has_double_titlebar: bool,
    pub has_right_sidebar_blobs: bool,
    pub theme: EdgeTheme,
    pub focus: EdgeFocusTarget,
    pub active_flyout: EdgeFlyoutKind,

    pub tabs: Vec<EdgeTab>,
    pub active_tab: usize,
    pub next_tab_id: u32,

    pub closed_tabs: Vec<EdgeClosedTab>,
    pub quick_links: Vec<EdgeQuickLink>,
    pub favorites: Vec<EdgeFavorite>,
    pub global_history: Vec<EdgeHistoryEntry>,
    pub downloads: Vec<EdgeDownloadItem>,

    pub omnibox_text: String,
    pub ntp_search_text: String,
    pub status_text: String,

    pub hover: EdgeHitResult,
    pub pressed: EdgeHitResult,
    pub layout: EdgeLayout,
}

/* ------------------------------------------------------------------------- */
/* URL / search resolution and security classification                       */
/* ------------------------------------------------------------------------- */

pub fn edge_classify_security(url: &str) -> EdgeSecurityState {
    if url.starts_with("https://") {
        EdgeSecurityState::Https
    } else if url.starts_with("http://") {
        EdgeSecurityState::Http
    } else {
        EdgeSecurityState::Internal
    }
}

pub fn edge_is_new_tab_url(url: &str) -> bool {
    url.is_empty() || url == EDGE_URL_NEWTAB
}

fn edge_derive_title(url: &str) -> String {
    if edge_is_new_tab_url(url) {
        return "New tab".to_string();
    }
    match url {
        EDGE_URL_SETTINGS => return "Settings".to_string(),
        EDGE_URL_HISTORY => return "History".to_string(),
        EDGE_URL_DOWNLOADS => return "Downloads".to_string(),
        EDGE_URL_VERSION => return "About Microsoft Edge".to_string(),
        EDGE_URL_FAVORITES => return "Favorites".to_string(),
        _ => {}
    }
    let mut p = url;
    if let Some(rest) = p.strip_prefix("https://") {
        p = rest;
    } else if let Some(rest) = p.strip_prefix("http://") {
        p = rest;
    }
    if let Some(rest) = p.strip_prefix("www.") {
        p = rest;
    }
    let host: String = p
        .chars()
        .take_while(|&c| c != '/' && c != '?')
        .collect();
    if host.is_empty() {
        "New tab".to_string()
    } else {
        host
    }
}

pub fn edge_resolve_input(input: &str) -> String {
    let trimmed = input.trim_matches(|c| c == ' ' || c == '\t');
    if trimmed.is_empty() {
        return EDGE_URL_NEWTAB.to_string();
    }
    if trimmed.starts_with("edge://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("http://")
    {
        return trimmed.to_string();
    }
    let has_space = trimmed.contains(' ') || trimmed.contains('\t');
    let has_dot = trimmed.contains('.');
    if !has_space && (has_dot || trimmed.starts_with("localhost")) {
        return format!("https://{trimmed}");
    }
    let mut out = String::from("https://www.bing.com/search?q=");
    for ch in trimmed.chars() {
        if ch == ' ' {
            out.push('+');
        } else {
            out.push(ch);
        }
    }
    out
}

/* ------------------------------------------------------------------------- */
/* EdgeFluentApp implementation                                              */
/* ------------------------------------------------------------------------- */

impl EdgeFluentApp {
    pub fn new(width: i32, height: i32) -> Self {
        let mut app = Self {
            window_w: if width > 320 { width } else { 1280 },
            window_h: if height > 240 { height } else { 800 },
            is_maximized: false,
            is_minimized: false,
            is_fullscreen: false,
            is_closed: false,
            is_inprivate: false,
            show_favorites_bar: false,
            has_double_titlebar: false,
            has_right_sidebar_blobs: false,
            theme: EdgeTheme::Light,
            focus: EdgeFocusTarget::NtpSearch,
            active_flyout: EdgeFlyoutKind::None,
            tabs: Vec::new(),
            active_tab: 0,
            next_tab_id: 1,
            closed_tabs: Vec::new(),
            quick_links: vec![
                EdgeQuickLink {
                    title: "Microsoft".to_string(),
                    url: "https://www.microsoft.com".to_string(),
                    accent_rgba: 0x0078_D4FF,
                    glyph: 'M',
                },
                EdgeQuickLink {
                    title: "GitHub".to_string(),
                    url: "https://github.com".to_string(),
                    accent_rgba: 0x2429_2FFF,
                    glyph: 'G',
                },
                EdgeQuickLink {
                    title: "Wikipedia".to_string(),
                    url: "https://www.wikipedia.org".to_string(),
                    accent_rgba: 0x5459_5DFF,
                    glyph: 'W',
                },
                EdgeQuickLink {
                    title: "Outlook".to_string(),
                    url: "https://outlook.live.com".to_string(),
                    accent_rgba: 0x0F6C_BDFF,
                    glyph: 'O',
                },
                EdgeQuickLink {
                    title: "YouTube".to_string(),
                    url: "https://www.youtube.com".to_string(),
                    accent_rgba: 0xD930_25FF,
                    glyph: 'Y',
                },
                EdgeQuickLink {
                    title: "Bing".to_string(),
                    url: "https://www.bing.com".to_string(),
                    accent_rgba: 0x0083_73FF,
                    glyph: 'B',
                },
            ],
            favorites: vec![
                EdgeFavorite {
                    title: "Microsoft".to_string(),
                    url: "https://www.microsoft.com".to_string(),
                },
                EdgeFavorite {
                    title: "GitHub".to_string(),
                    url: "https://github.com".to_string(),
                },
                EdgeFavorite {
                    title: "Docs".to_string(),
                    url: "https://learn.microsoft.com".to_string(),
                },
            ],
            global_history: Vec::new(),
            downloads: Vec::new(),
            omnibox_text: String::new(),
            ntp_search_text: String::new(),
            status_text: String::new(),
            hover: EdgeHitResult::default(),
            pressed: EdgeHitResult::default(),
            layout: EdgeLayout::default(),
        };
        app.new_tab(EDGE_URL_NEWTAB);
        app.compute_layout();
        app
    }

    pub fn compute_layout(&mut self) {
        let w = self.window_w.max(320);
        let h = self.window_h.max(240);

        let mut ly = EdgeLayout {
            window_w: w,
            window_h: h,
            ..EdgeLayout::default()
        };

        /* 1. Single merged titlebar and Fluent tab strip at y = 0. */
        let strip_h = if self.is_fullscreen {
            0
        } else {
            EDGE_TAB_STRIP_HEIGHT
        };
        ly.tab_strip = EdgeRect::make(0, 0, w, strip_h);

        if strip_h > 0 {
            let cap_x = w - EDGE_CAPTION_TOTAL_WIDTH;
            ly.caption_min = EdgeRect::make(
                cap_x,
                0,
                EDGE_CAPTION_BTN_WIDTH,
                EDGE_CAPTION_BTN_HEIGHT,
            );
            ly.caption_max = EdgeRect::make(
                cap_x + EDGE_CAPTION_BTN_WIDTH,
                0,
                EDGE_CAPTION_BTN_WIDTH,
                EDGE_CAPTION_BTN_HEIGHT,
            );
            ly.caption_close = EdgeRect::make(
                cap_x + EDGE_CAPTION_BTN_WIDTH * 2,
                0,
                EDGE_CAPTION_BTN_WIDTH,
                EDGE_CAPTION_BTN_HEIGHT,
            );

            let drag_gutter = 40;
            let avail_w =
                (cap_x - EDGE_TAB_LEFT_PAD - EDGE_NEW_TAB_BTN_SIZE - drag_gutter)
                    .max(EDGE_TAB_MIN_WIDTH);

            let pinned_count = self.tabs.iter().filter(|t| t.is_pinned).count() as i32;
            let normal_count = self.tabs.len() as i32 - pinned_count;

            let pinned_total = pinned_count * (EDGE_TAB_PINNED_WIDTH + EDGE_TAB_GAP);
            let rem_w = avail_w - pinned_total;
            let normal_w = if normal_count > 0 {
                ((rem_w - normal_count * EDGE_TAB_GAP) / normal_count)
                    .clamp(EDGE_TAB_MIN_WIDTH, EDGE_TAB_MAX_WIDTH)
            } else {
                EDGE_TAB_MAX_WIDTH
            };

            let mut cursor_x = EDGE_TAB_LEFT_PAD;
            for tab in self.tabs.iter().take(EDGE_MAX_TABS) {
                let tw = if tab.is_pinned {
                    EDGE_TAB_PINNED_WIDTH
                } else {
                    normal_w
                };
                ly.tabs.push(EdgeRect::make(
                    cursor_x,
                    EDGE_TAB_TOP_PAD,
                    tw,
                    EDGE_TAB_HEIGHT,
                ));
                if !tab.is_pinned && tw >= 64 {
                    ly.tab_closes.push(EdgeRect::make(
                        cursor_x + tw - 24,
                        EDGE_TAB_TOP_PAD + 8,
                        18,
                        18,
                    ));
                } else {
                    ly.tab_closes.push(EdgeRect::default());
                }
                cursor_x += tw + EDGE_TAB_GAP;
            }

            ly.new_tab_btn = EdgeRect::make(
                cursor_x + 4,
                EDGE_TAB_TOP_PAD + 3,
                EDGE_NEW_TAB_BTN_SIZE,
                EDGE_NEW_TAB_BTN_SIZE,
            );
        }

        /* 2. Address / Navigation toolbar directly beneath the merged tab strip. */
        let toolbar_y = strip_h;
        let toolbar_h = if self.is_fullscreen {
            0
        } else {
            EDGE_TOOLBAR_HEIGHT
        };
        ly.toolbar = EdgeRect::make(0, toolbar_y, w, toolbar_h);

        if toolbar_h > 0 {
            let btn_y = toolbar_y + (toolbar_h - EDGE_NAV_BTN_SIZE) / 2;
            let mut lx = EDGE_TOOLBAR_PAD_X;
            ly.nav_back = EdgeRect::make(lx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);
            lx += EDGE_NAV_BTN_SIZE + EDGE_NAV_BTN_GAP;
            ly.nav_forward = EdgeRect::make(lx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);
            lx += EDGE_NAV_BTN_SIZE + EDGE_NAV_BTN_GAP;
            ly.nav_reload = EdgeRect::make(lx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);
            lx += EDGE_NAV_BTN_SIZE + 8;

            /* Right toolbar icons (clean monochrome Fluent icons, NO colored sidebar blobs). */
            let mut rx = w - EDGE_TOOLBAR_PAD_X - EDGE_NAV_BTN_SIZE;
            ly.btn_menu = EdgeRect::make(rx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);
            rx -= EDGE_NAV_BTN_SIZE + EDGE_NAV_BTN_GAP;
            ly.btn_profile = EdgeRect::make(rx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);
            rx -= EDGE_NAV_BTN_SIZE + EDGE_NAV_BTN_GAP;
            ly.btn_downloads = EdgeRect::make(rx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);
            rx -= EDGE_NAV_BTN_SIZE + EDGE_NAV_BTN_GAP;
            ly.btn_favorites = EdgeRect::make(rx, btn_y, EDGE_NAV_BTN_SIZE, EDGE_NAV_BTN_SIZE);

            let omni_w = (rx - 8 - lx).max(120);
            let omni_y = toolbar_y + (toolbar_h - EDGE_OMNIBOX_HEIGHT) / 2;
            ly.omnibox = EdgeRect::make(lx, omni_y, omni_w, EDGE_OMNIBOX_HEIGHT);
            ly.omnibox_star = EdgeRect::make(lx + omni_w - 28, omni_y + 3, 24, 24);
        }

        /* 3. Optional Favorites bar. */
        let fav_y = toolbar_y + toolbar_h;
        let fav_h = if !self.is_fullscreen && self.show_favorites_bar {
            EDGE_FAVBAR_HEIGHT
        } else {
            0
        };
        ly.favbar = EdgeRect::make(0, fav_y, w, fav_h);
        if fav_h > 0 {
            let mut fx = 10;
            for _ in self.favorites.iter().take(EDGE_MAX_FAVORITES) {
                let item_w = 96;
                if fx + item_w > w - 12 {
                    break;
                }
                ly.fav_items.push(EdgeRect::make(fx, fav_y + 3, item_w, fav_h - 6));
                fx += item_w + 6;
            }
        }

        /* 4. Full-width content viewport (ZERO right-sidebar gutter). */
        let vp_y = fav_y + fav_h;
        let vp_h = (h - vp_y).max(0);
        ly.viewport = EdgeRect::make(0, vp_y, w, vp_h);

        /* 5. Authentic Bing NTP layout (4-color logo, shadowed pill, white cards). */
        let center_x = ly.viewport.x + ly.viewport.w / 2;
        let pill_w = (ly.viewport.w - 120).clamp(EDGE_NTP_PILL_MIN_W, EDGE_NTP_PILL_MAX_W);
        let logo_y = ly.viewport.y + (vp_h / 6).clamp(36, 110);

        let logo_total_w = 186;
        ly.ntp_logo = EdgeRect::make(
            center_x - logo_total_w / 2,
            logo_y,
            logo_total_w,
            EDGE_NTP_LOGO_SIZE,
        );

        let pill_y = logo_y + EDGE_NTP_LOGO_SIZE + 26;
        let pill_x = center_x - pill_w / 2;
        ly.ntp_search_pill = EdgeRect::make(pill_x, pill_y, pill_w, EDGE_NTP_PILL_H);

        ly.ntp_mag_glyph = EdgeRect::make(pill_x + 14, pill_y + 12, 24, 24);
        ly.ntp_copilot_glyph = EdgeRect::make(pill_x + pill_w - 40, pill_y + 10, 28, 28);
        ly.ntp_mic_glyph = EdgeRect::make(pill_x + pill_w - 74, pill_y + 12, 24, 24);

        let cards_y = pill_y + EDGE_NTP_PILL_H + 34;
        let fit_raw = ((ly.viewport.w - 48 + EDGE_NTP_CARD_GAP)
            / (EDGE_NTP_CARD_W + EDGE_NTP_CARD_GAP))
            .max(0) as usize;
        let max_fit = fit_raw.min(self.quick_links.len()).min(EDGE_MAX_QUICK_LINKS);

        if max_fit > 0 {
            let total_cards_w = max_fit as i32 * EDGE_NTP_CARD_W
                + (max_fit as i32 - 1) * EDGE_NTP_CARD_GAP;
            let mut cx = center_x - total_cards_w / 2;
            for _ in 0..max_fit {
                ly.ntp_cards.push(EdgeRect::make(
                    cx,
                    cards_y,
                    EDGE_NTP_CARD_W,
                    EDGE_NTP_CARD_H,
                ));
                cx += EDGE_NTP_CARD_W + EDGE_NTP_CARD_GAP;
            }
        }

        self.layout = ly;
    }

    pub fn hit_test(&self, x: i32, y: i32) -> EdgeHitResult {
        let ly = &self.layout;
        if ly.tab_strip.contains(x, y) {
            if ly.caption_close.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::CaptionClose,
                    index: -1,
                };
            }
            if ly.caption_max.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::CaptionMax,
                    index: -1,
                };
            }
            if ly.caption_min.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::CaptionMin,
                    index: -1,
                };
            }
            for i in 0..ly.tabs.len() {
                if ly.tab_closes[i].contains(x, y) {
                    return EdgeHitResult {
                        kind: EdgeHitKind::TabClose,
                        index: i as i32,
                    };
                }
                if ly.tabs[i].contains(x, y) {
                    return EdgeHitResult {
                        kind: EdgeHitKind::Tab,
                        index: i as i32,
                    };
                }
            }
            if ly.new_tab_btn.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::NewTab,
                    index: -1,
                };
            }
            return EdgeHitResult {
                kind: EdgeHitKind::CaptionDrag,
                index: -1,
            };
        }

        if ly.toolbar.contains(x, y) {
            if ly.nav_back.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::NavBack,
                    index: -1,
                };
            }
            if ly.nav_forward.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::NavForward,
                    index: -1,
                };
            }
            if ly.nav_reload.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::NavReload,
                    index: -1,
                };
            }
            if ly.omnibox_star.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::OmniboxStar,
                    index: -1,
                };
            }
            if ly.omnibox.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::Omnibox,
                    index: -1,
                };
            }
            if ly.btn_favorites.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::BtnFavorites,
                    index: -1,
                };
            }
            if ly.btn_downloads.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::BtnDownloads,
                    index: -1,
                };
            }
            if ly.btn_profile.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::BtnProfile,
                    index: -1,
                };
            }
            if ly.btn_menu.contains(x, y) {
                return EdgeHitResult {
                    kind: EdgeHitKind::BtnMenu,
                    index: -1,
                };
            }
            return EdgeHitResult::default();
        }

        if ly.favbar.contains(x, y) {
            for (i, rect) in ly.fav_items.iter().enumerate() {
                if rect.contains(x, y) {
                    return EdgeHitResult {
                        kind: EdgeHitKind::FavbarItem,
                        index: i as i32,
                    };
                }
            }
            return EdgeHitResult::default();
        }

        if ly.viewport.contains(x, y) {
            if let Some(tab) = self.tabs.get(self.active_tab) {
                if edge_is_new_tab_url(&tab.url) {
                    if ly.ntp_mag_glyph.contains(x, y) {
                        return EdgeHitResult {
                            kind: EdgeHitKind::NtpSearchMag,
                            index: -1,
                        };
                    }
                    if ly.ntp_mic_glyph.contains(x, y) {
                        return EdgeHitResult {
                            kind: EdgeHitKind::NtpSearchMic,
                            index: -1,
                        };
                    }
                    if ly.ntp_copilot_glyph.contains(x, y) {
                        return EdgeHitResult {
                            kind: EdgeHitKind::NtpSearchCopilot,
                            index: -1,
                        };
                    }
                    if ly.ntp_search_pill.contains(x, y) {
                        return EdgeHitResult {
                            kind: EdgeHitKind::NtpSearchPill,
                            index: -1,
                        };
                    }
                    for (i, card) in ly.ntp_cards.iter().enumerate() {
                        if card.contains(x, y) {
                            return EdgeHitResult {
                                kind: EdgeHitKind::NtpQuickLink,
                                index: i as i32,
                            };
                        }
                    }
                }
            }
            return EdgeHitResult {
                kind: EdgeHitKind::Viewport,
                index: -1,
            };
        }

        EdgeHitResult::default()
    }

    pub fn nchittest(&self, x: i32, y: i32) -> i32 {
        if !self.is_maximized && !self.is_fullscreen {
            let b = EDGE_RESIZE_BORDER;
            let left = x < b;
            let right = x >= (self.window_w - b);
            let top = y < b;
            let bottom = y >= (self.window_h - b);
            match (top, bottom, left, right) {
                (true, _, true, _) => return HTTOPLEFT,
                (true, _, _, true) => return HTTOPRIGHT,
                (_, true, true, _) => return HTBOTTOMLEFT,
                (_, true, _, true) => return HTBOTTOMRIGHT,
                (true, _, _, _) => return HTTOP,
                (_, true, _, _) => return HTBOTTOM,
                (_, _, true, _) => return HTLEFT,
                (_, _, _, true) => return HTRIGHT,
                _ => {}
            }
        }

        match self.hit_test(x, y).kind {
            EdgeHitKind::CaptionDrag => HTCAPTION,
            EdgeHitKind::CaptionMin => HTMINBUTTON,
            EdgeHitKind::CaptionMax => HTMAXBUTTON,
            EdgeHitKind::CaptionClose => HTCLOSE,
            _ => HTCLIENT,
        }
    }

    fn sync_omnibox(&mut self) {
        if let Some(tab) = self.tabs.get(self.active_tab) {
            if edge_is_new_tab_url(&tab.url) {
                self.omnibox_text.clear();
            } else {
                self.omnibox_text = tab.url.clone();
            }
        } else {
            self.omnibox_text.clear();
        }
    }

    fn record_global_history(&mut self, title: &str, url: &str) {
        if edge_is_new_tab_url(url) {
            return;
        }
        for entry in &mut self.global_history {
            if entry.url == url {
                entry.visit_count += 1;
                entry.title = title.to_string();
                return;
            }
        }
        if self.global_history.len() < EDGE_MAX_GLOBAL_HISTORY {
            self.global_history.push(EdgeHistoryEntry {
                title: title.to_string(),
                url: url.to_string(),
                visit_count: 1,
            });
        }
    }

    pub fn is_url_favorited(&self, url: &str) -> bool {
        self.favorites.iter().any(|f| f.url == url)
    }

    pub fn toggle_favorite(&mut self) -> bool {
        let Some(tab) = self.tabs.get(self.active_tab) else {
            return false;
        };
        if edge_is_new_tab_url(&tab.url) {
            return false;
        }
        let url = tab.url.clone();
        let title = tab.title.clone();
        if let Some(pos) = self.favorites.iter().position(|f| f.url == url) {
            self.favorites.remove(pos);
            self.compute_layout();
            return false;
        }
        if self.favorites.len() < EDGE_MAX_FAVORITES {
            self.favorites.push(EdgeFavorite { title, url });
            self.compute_layout();
            return true;
        }
        false
    }

    pub fn navigate(&mut self, raw_input: &str) -> bool {
        if self.tabs.is_empty() {
            return false;
        }
        let resolved = edge_resolve_input(raw_input);
        let title = edge_derive_title(&resolved);

        let tab = &mut self.tabs[self.active_tab];
        tab.url = resolved.clone();
        tab.title = title.clone();
        tab.security = edge_classify_security(&resolved);
        tab.is_loading = false;
        tab.scroll_y = 0;

        if !tab.history_urls.is_empty() && tab.history_index + 1 < tab.history_urls.len() {
            tab.history_urls.truncate(tab.history_index + 1);
            tab.history_titles.truncate(tab.history_index + 1);
        }
        if tab.history_urls.len() < EDGE_MAX_TAB_HISTORY {
            tab.history_urls.push(resolved.clone());
            tab.history_titles.push(title.clone());
            tab.history_index = tab.history_urls.len() - 1;
        } else {
            tab.history_urls.remove(0);
            tab.history_titles.remove(0);
            tab.history_urls.push(resolved.clone());
            tab.history_titles.push(title.clone());
            tab.history_index = EDGE_MAX_TAB_HISTORY - 1;
        }

        if !self.is_inprivate {
            self.record_global_history(&title, &resolved);
        }
        self.sync_omnibox();
        true
    }

    pub fn new_tab(&mut self, initial_url: &str) -> Option<usize> {
        if self.tabs.len() >= EDGE_MAX_TABS {
            return None;
        }
        let id = self.next_tab_id;
        self.next_tab_id += 1;
        self.tabs.push(EdgeTab {
            id,
            title: String::new(),
            url: String::new(),
            is_pinned: false,
            is_muted: false,
            is_loading: false,
            security: EdgeSecurityState::Internal,
            zoom_percent: 100,
            scroll_y: 0,
            history_urls: Vec::new(),
            history_titles: Vec::new(),
            history_index: 0,
        });
        let idx = self.tabs.len() - 1;
        self.active_tab = idx;
        let target = if initial_url.is_empty() {
            EDGE_URL_NEWTAB
        } else {
            initial_url
        };
        self.navigate(target);
        self.compute_layout();
        Some(idx)
    }

    pub fn close_tab(&mut self, index: usize) -> bool {
        if index >= self.tabs.len() {
            return false;
        }
        let removed = self.tabs.remove(index);
        if self.closed_tabs.len() < EDGE_MAX_CLOSED_TABS {
            self.closed_tabs.push(EdgeClosedTab {
                title: removed.title,
                url: removed.url,
                was_pinned: removed.is_pinned,
            });
        }
        if self.tabs.is_empty() {
            self.is_closed = true;
            self.active_tab = 0;
        } else if self.active_tab >= self.tabs.len() {
            self.active_tab = self.tabs.len() - 1;
        }
        self.sync_omnibox();
        self.compute_layout();
        true
    }

    pub fn reopen_closed_tab(&mut self) -> bool {
        if self.closed_tabs.is_empty() || self.tabs.len() >= EDGE_MAX_TABS {
            return false;
        }
        let Some(ct) = self.closed_tabs.pop() else {
            return false;
        };
        let Some(idx) = self.new_tab(&ct.url) else {
            return false;
        };
        self.tabs[idx].is_pinned = ct.was_pinned;
        self.compute_layout();
        true
    }

    pub fn duplicate_tab(&mut self) -> bool {
        if self.tabs.is_empty() || self.tabs.len() >= EDGE_MAX_TABS {
            return false;
        }
        let url_copy = self.tabs[self.active_tab].url.clone();
        self.new_tab(&url_copy).is_some()
    }

    pub fn can_go_back(&self) -> bool {
        self.tabs
            .get(self.active_tab)
            .is_some_and(|t| t.history_index > 0)
    }

    pub fn can_go_forward(&self) -> bool {
        self.tabs
            .get(self.active_tab)
            .is_some_and(|t| t.history_index + 1 < t.history_urls.len())
    }

    pub fn go_back(&mut self) -> bool {
        if !self.can_go_back() {
            return false;
        }
        let tab = &mut self.tabs[self.active_tab];
        tab.history_index -= 1;
        tab.url = tab.history_urls[tab.history_index].clone();
        tab.title = tab.history_titles[tab.history_index].clone();
        tab.security = edge_classify_security(&tab.url);
        self.sync_omnibox();
        true
    }

    pub fn go_forward(&mut self) -> bool {
        if !self.can_go_forward() {
            return false;
        }
        let tab = &mut self.tabs[self.active_tab];
        tab.history_index += 1;
        tab.url = tab.history_urls[tab.history_index].clone();
        tab.title = tab.history_titles[tab.history_index].clone();
        tab.security = edge_classify_security(&tab.url);
        self.sync_omnibox();
        true
    }

    pub fn zoom_step(&mut self, delta: i32) {
        if let Some(tab) = self.tabs.get_mut(self.active_tab) {
            if delta == 0 {
                tab.zoom_percent = 100;
            } else {
                tab.zoom_percent = (tab.zoom_percent + delta).clamp(25, 500);
            }
        }
    }

    fn handle_command(&mut self, cmd_id: u32) {
        match cmd_id {
            ID_NEW_TAB => {
                self.new_tab(EDGE_URL_NEWTAB);
                self.focus = EdgeFocusTarget::NtpSearch;
            }
            ID_NEW_INPRIVATE => {
                self.is_inprivate = !self.is_inprivate;
            }
            ID_CLOSE_TAB => {
                if !self.tabs.is_empty() {
                    self.close_tab(self.active_tab);
                }
            }
            ID_REOPEN_CLOSED_TAB => {
                self.reopen_closed_tab();
            }
            ID_DUPLICATE_TAB => {
                self.duplicate_tab();
            }
            ID_PIN_TAB => {
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    tab.is_pinned = !tab.is_pinned;
                    self.compute_layout();
                }
            }
            ID_MUTE_TAB => {
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    tab.is_muted = !tab.is_muted;
                }
            }
            ID_NEXT_TAB => {
                if self.tabs.len() > 1 {
                    self.active_tab = (self.active_tab + 1) % self.tabs.len();
                    self.sync_omnibox();
                }
            }
            ID_PREV_TAB => {
                if self.tabs.len() > 1 {
                    self.active_tab = (self.active_tab + self.tabs.len() - 1) % self.tabs.len();
                    self.sync_omnibox();
                }
            }
            ID_NAV_BACK => {
                self.go_back();
            }
            ID_NAV_FORWARD => {
                self.go_forward();
            }
            ID_NAV_RELOAD => {
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    tab.is_loading = false;
                    self.status_text = "Reloaded".to_string();
                }
            }
            ID_NAV_HOME => {
                self.navigate(EDGE_URL_NEWTAB);
            }
            ID_FOCUS_OMNIBOX => {
                self.focus = EdgeFocusTarget::Omnibox;
            }
            ID_FOCUS_NTP_SEARCH => {
                self.focus = EdgeFocusTarget::NtpSearch;
            }
            ID_ADD_FAVORITE => {
                self.toggle_favorite();
            }
            ID_TOGGLE_FAVORITES_BAR => {
                self.show_favorites_bar = !self.show_favorites_bar;
                self.compute_layout();
            }
            ID_OPEN_FAVORITES => {
                self.active_flyout = if self.active_flyout == EdgeFlyoutKind::Favorites {
                    EdgeFlyoutKind::None
                } else {
                    EdgeFlyoutKind::Favorites
                };
            }
            ID_OPEN_DOWNLOADS => {
                self.active_flyout = if self.active_flyout == EdgeFlyoutKind::Downloads {
                    EdgeFlyoutKind::None
                } else {
                    EdgeFlyoutKind::Downloads
                };
            }
            ID_OPEN_HISTORY => {
                self.active_flyout = if self.active_flyout == EdgeFlyoutKind::History {
                    EdgeFlyoutKind::None
                } else {
                    EdgeFlyoutKind::History
                };
            }
            ID_OPEN_MENU => {
                self.active_flyout = if self.active_flyout == EdgeFlyoutKind::Menu {
                    EdgeFlyoutKind::None
                } else {
                    EdgeFlyoutKind::Menu
                };
            }
            ID_OPEN_PROFILE => {
                self.active_flyout = if self.active_flyout == EdgeFlyoutKind::Profile {
                    EdgeFlyoutKind::None
                } else {
                    EdgeFlyoutKind::Profile
                };
            }
            ID_OPEN_SETTINGS => {
                self.navigate(EDGE_URL_SETTINGS);
            }
            ID_OPEN_COPILOT_PROMPT => {
                self.status_text = "Copilot search ready".to_string();
                self.focus = EdgeFocusTarget::NtpSearch;
            }
            ID_VOICE_SEARCH => {
                self.status_text = "Listening for voice search".to_string();
                self.focus = EdgeFocusTarget::NtpSearch;
            }
            ID_ZOOM_IN => self.zoom_step(10),
            ID_ZOOM_OUT => self.zoom_step(-10),
            ID_ZOOM_RESET => self.zoom_step(0),
            ID_TOGGLE_THEME => {
                self.theme = match self.theme {
                    EdgeTheme::Light => EdgeTheme::Dark,
                    EdgeTheme::Dark => EdgeTheme::Light,
                };
            }
            ID_TOGGLE_FULLSCREEN => {
                self.is_fullscreen = !self.is_fullscreen;
                self.compute_layout();
            }
            ID_WINDOW_MINIMIZE => {
                self.is_minimized = true;
            }
            ID_WINDOW_MAXIMIZE => {
                self.is_maximized = !self.is_maximized;
                self.compute_layout();
            }
            ID_WINDOW_CLOSE | ID_EXIT => {
                self.is_closed = true;
            }
            ID_ABOUT_EDGE => {
                self.navigate(EDGE_URL_VERSION);
            }
            _ => {}
        }
    }

    pub fn wndproc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            WM_CREATE => {
                self.compute_layout();
                0
            }
            WM_NCCALCSIZE => {
                /* Returning 0 removes the standard OS caption bar so tabs live
                   directly inside the single merged Fluent titlebar. */
                0
            }
            WM_NCHITTEST => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.nchittest(x, y) as isize
            }
            WM_SIZE => {
                let w = (lparam & 0xFFFF) as u16 as i32;
                let h = ((lparam >> 16) & 0xFFFF) as u16 as i32;
                self.window_w = w.max(320);
                self.window_h = h.max(240);
                self.compute_layout();
                0
            }
            WM_COMMAND => {
                self.handle_command((wparam & 0xFFFF) as u32);
                0
            }
            WM_SYSCOMMAND => {
                let sc = (wparam & 0xFFF0) as u32;
                match sc {
                    SC_MINIMIZE => self.handle_command(ID_WINDOW_MINIMIZE),
                    SC_MAXIMIZE | SC_RESTORE => self.handle_command(ID_WINDOW_MAXIMIZE),
                    SC_CLOSE => self.handle_command(ID_WINDOW_CLOSE),
                    _ => {}
                }
                0
            }
            WM_MOUSEMOVE => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.hover = self.hit_test(x, y);
                0
            }
            WM_LBUTTONDOWN => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                let hit = self.hit_test(x, y);
                self.pressed = hit;
                match hit.kind {
                    EdgeHitKind::Tab if hit.index >= 0 && (hit.index as usize) < self.tabs.len() => {
                        self.active_tab = hit.index as usize;
                        self.sync_omnibox();
                    }
                    EdgeHitKind::Omnibox => {
                        self.focus = EdgeFocusTarget::Omnibox;
                    }
                    EdgeHitKind::NtpSearchPill => {
                        self.focus = EdgeFocusTarget::NtpSearch;
                    }
                    _ => {}
                }
                0
            }
            WM_LBUTTONUP => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                let hit = self.hit_test(x, y);
                let prev = self.pressed;
                self.pressed = EdgeHitResult::default();
                if hit != prev {
                    return 0;
                }
                match hit.kind {
                    EdgeHitKind::CaptionMin => self.handle_command(ID_WINDOW_MINIMIZE),
                    EdgeHitKind::CaptionMax => self.handle_command(ID_WINDOW_MAXIMIZE),
                    EdgeHitKind::CaptionClose => self.handle_command(ID_WINDOW_CLOSE),
                    EdgeHitKind::TabClose if hit.index >= 0 => {
                        self.close_tab(hit.index as usize);
                    }
                    EdgeHitKind::NewTab => self.handle_command(ID_NEW_TAB),
                    EdgeHitKind::NavBack => self.handle_command(ID_NAV_BACK),
                    EdgeHitKind::NavForward => self.handle_command(ID_NAV_FORWARD),
                    EdgeHitKind::NavReload => self.handle_command(ID_NAV_RELOAD),
                    EdgeHitKind::OmniboxStar => self.handle_command(ID_ADD_FAVORITE),
                    EdgeHitKind::BtnFavorites => self.handle_command(ID_OPEN_FAVORITES),
                    EdgeHitKind::BtnDownloads => self.handle_command(ID_OPEN_DOWNLOADS),
                    EdgeHitKind::BtnProfile => self.handle_command(ID_OPEN_PROFILE),
                    EdgeHitKind::BtnMenu => self.handle_command(ID_OPEN_MENU),
                    EdgeHitKind::FavbarItem
                        if hit.index >= 0 && (hit.index as usize) < self.favorites.len() =>
                    {
                        let url = self.favorites[hit.index as usize].url.clone();
                        self.navigate(&url);
                    }
                    EdgeHitKind::NtpSearchMag => {
                        if !self.ntp_search_text.is_empty() {
                            let q = self.ntp_search_text.clone();
                            self.ntp_search_text.clear();
                            self.navigate(&q);
                        } else {
                            self.focus = EdgeFocusTarget::NtpSearch;
                        }
                    }
                    EdgeHitKind::NtpSearchMic => self.handle_command(ID_VOICE_SEARCH),
                    EdgeHitKind::NtpSearchCopilot => self.handle_command(ID_OPEN_COPILOT_PROMPT),
                    EdgeHitKind::NtpQuickLink
                        if hit.index >= 0 && (hit.index as usize) < self.quick_links.len() =>
                    {
                        let url = self.quick_links[hit.index as usize].url.clone();
                        self.navigate(&url);
                    }
                    _ => {}
                }
                0
            }
            WM_LBUTTONDBLCLK => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                if self.hit_test(x, y).kind == EdgeHitKind::CaptionDrag {
                    self.handle_command(ID_WINDOW_MAXIMIZE);
                }
                0
            }
            WM_KEYDOWN => {
                let vk = wparam as u32;
                let ctrl = (lparam & (MK_CONTROL as isize)) != 0;
                let shift = (lparam & (MK_SHIFT as isize)) != 0;

                if ctrl && vk == ('T' as u32) {
                    self.handle_command(if shift {
                        ID_REOPEN_CLOSED_TAB
                    } else {
                        ID_NEW_TAB
                    });
                    return 0;
                }
                if ctrl && vk == ('W' as u32) {
                    self.handle_command(ID_CLOSE_TAB);
                    return 0;
                }
                if ctrl && vk == ('L' as u32) {
                    self.handle_command(ID_FOCUS_OMNIBOX);
                    return 0;
                }
                if ctrl && vk == ('D' as u32) {
                    self.handle_command(ID_ADD_FAVORITE);
                    return 0;
                }
                if ctrl && shift && vk == ('B' as u32) {
                    self.handle_command(ID_TOGGLE_FAVORITES_BAR);
                    return 0;
                }
                if ctrl && vk == VK_TAB {
                    self.handle_command(if shift { ID_PREV_TAB } else { ID_NEXT_TAB });
                    return 0;
                }
                if ctrl && vk == VK_OEM_PLUS {
                    self.handle_command(ID_ZOOM_IN);
                    return 0;
                }
                if ctrl && vk == VK_OEM_MINUS {
                    self.handle_command(ID_ZOOM_OUT);
                    return 0;
                }
                if ctrl && vk == ('0' as u32) {
                    self.handle_command(ID_ZOOM_RESET);
                    return 0;
                }
                match vk {
                    VK_F5 => self.handle_command(ID_NAV_RELOAD),
                    VK_F11 => self.handle_command(ID_TOGGLE_FULLSCREEN),
                    VK_ESCAPE => self.active_flyout = EdgeFlyoutKind::None,
                    VK_BACK => match self.focus {
                        EdgeFocusTarget::Omnibox => {
                            self.omnibox_text.pop();
                        }
                        EdgeFocusTarget::NtpSearch => {
                            self.ntp_search_text.pop();
                        }
                        _ => {}
                    },
                    VK_RETURN => match self.focus {
                        EdgeFocusTarget::Omnibox if !self.omnibox_text.is_empty() => {
                            let q = self.omnibox_text.clone();
                            self.navigate(&q);
                            self.focus = EdgeFocusTarget::Page;
                        }
                        EdgeFocusTarget::NtpSearch if !self.ntp_search_text.is_empty() => {
                            let q = self.ntp_search_text.clone();
                            self.ntp_search_text.clear();
                            self.navigate(&q);
                            self.focus = EdgeFocusTarget::Page;
                        }
                        _ => {}
                    },
                    _ => {}
                }
                0
            }
            WM_CHAR => {
                let ch = wparam as u32;
                if (0x20..=0x7E).contains(&ch) {
                    if let Some(c) = char::from_u32(ch) {
                        match self.focus {
                            EdgeFocusTarget::Omnibox => self.omnibox_text.push(c),
                            EdgeFocusTarget::NtpSearch => self.ntp_search_text.push(c),
                            _ => {}
                        }
                    }
                }
                0
            }
            WM_MOUSEWHEEL => {
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    let delta = ((wparam >> 16) & 0xFFFF) as u16 as i16 as i32;
                    tab.scroll_y = (tab.scroll_y - delta / 4).max(0);
                }
                0
            }
            WM_CLOSE | WM_DESTROY => {
                self.is_closed = true;
                0
            }
            _ => 0,
        }
    }

    pub fn render_rgba32(&self, fb: &mut [u8], fb_w: i32, fb_h: i32) -> bool {
        if fb_w <= 0 || fb_h <= 0 || fb.len() < (fb_w as usize * fb_h as usize * 4) {
            return false;
        }
        let ly = &self.layout;
        let dark = self.theme == EdgeTheme::Dark;

        let strip_bg = if self.is_inprivate {
            COL_INPRIVATE_STRIP
        } else if dark {
            COL_DARK_TAB_STRIP
        } else {
            COL_LIGHT_TAB_STRIP
        };
        let tab_active_bg = if dark {
            COL_DARK_TAB_ACTIVE
        } else {
            COL_LIGHT_TAB_ACTIVE
        };
        let tab_hover_bg = if dark {
            COL_DARK_TAB_HOVER
        } else {
            COL_LIGHT_TAB_HOVER
        };
        let tab_sep = if dark {
            COL_DARK_TAB_SEP
        } else {
            COL_LIGHT_TAB_SEP
        };
        let toolbar_bg = if self.is_inprivate {
            COL_INPRIVATE_TOOLBAR
        } else if dark {
            COL_DARK_TOOLBAR
        } else {
            COL_LIGHT_TOOLBAR
        };
        let toolbar_border = if dark {
            COL_DARK_TOOLBAR_BORDER
        } else {
            COL_LIGHT_TOOLBAR_BORDER
        };
        let omni_bg = if self.focus == EdgeFocusTarget::Omnibox {
            if dark {
                COL_DARK_OMNIBOX_FOCUS_BG
            } else {
                COL_LIGHT_OMNIBOX_FOCUS_BG
            }
        } else if dark {
            COL_DARK_OMNIBOX_BG
        } else {
            COL_LIGHT_OMNIBOX_BG
        };
        let omni_border = if self.focus == EdgeFocusTarget::Omnibox {
            if dark {
                COL_DARK_ACCENT
            } else {
                COL_LIGHT_ACCENT
            }
        } else if dark {
            COL_DARK_OMNIBOX_BORDER
        } else {
            COL_LIGHT_OMNIBOX_BORDER
        };
        let icon_col = if dark { COL_DARK_TEXT } else { COL_LIGHT_TEXT };
        let muted_col = if dark {
            COL_DARK_TEXT_MUTED
        } else {
            COL_LIGHT_TEXT_MUTED
        };
        let btn_hover = if dark {
            COL_DARK_BTN_HOVER
        } else {
            COL_LIGHT_BTN_HOVER
        };

        /* 1. Single merged titlebar + Fluent tab strip (ZERO double titlebar). */
        if ly.tab_strip.h > 0 {
            edge_fill_rect(fb, fb_w, fb_h, ly.tab_strip, strip_bg);

            for (i, &tr) in ly.tabs.iter().enumerate() {
                let is_active = i == self.active_tab;
                let is_hover =
                    self.hover.kind == EdgeHitKind::Tab && self.hover.index == i as i32;

                if is_active {
                    edge_fill_rrect(fb, fb_w, fb_h, tr, EDGE_TAB_RADIUS, 0, tab_active_bg);
                } else if is_hover {
                    edge_fill_rrect(fb, fb_w, fb_h, tr, EDGE_TAB_RADIUS, 0, tab_hover_bg);
                } else if i + 1 != self.active_tab {
                    edge_fill_rect(
                        fb,
                        fb_w,
                        fb_h,
                        EdgeRect::make(tr.x + tr.w - 1, tr.y + 8, 1, 18),
                        tab_sep,
                    );
                }

                if (is_active || is_hover) && ly.tab_closes[i].w > 0 {
                    let cr = ly.tab_closes[i];
                    let cx = cr.x + cr.w / 2;
                    let cy = cr.y + cr.h / 2;
                    edge_draw_line(fb, fb_w, fb_h, cx - 3, cy - 3, cx + 3, cy + 3, muted_col);
                    edge_draw_line(fb, fb_w, fb_h, cx + 3, cy - 3, cx - 3, cy + 3, muted_col);
                }
                if let Some(tab) = self.tabs.get(i) {
                    let tx = tr.x + 12;
                    let max_x = if (is_active || is_hover) && ly.tab_closes[i].w > 0 {
                        ly.tab_closes[i].x - 6
                    } else {
                        tr.x + tr.w - 8
                    };
                    if max_x > tx + 8 {
                        let tcol = if is_active { icon_col } else { muted_col };
                        let style = if is_active {
                            crate::ported::text_render::TextStyle::bold(12.0)
                        } else {
                            crate::ported::text_render::TextStyle::regular(12.0)
                        };
                        crate::ported::text_render::draw_text_rgba32(
                            fb,
                            fb_w as usize,
                            tx,
                            tr.y + (tr.h - 14) / 2,
                            &tab.title,
                            edge_rgba_bytes(tcol),
                            style,
                            max_x,
                        );
                    }
                }
            }

            if self.hover.kind == EdgeHitKind::NewTab {
                edge_fill_rrect(fb, fb_w, fb_h, ly.new_tab_btn, 6, 6, btn_hover);
            }
            let ncx = ly.new_tab_btn.x + ly.new_tab_btn.w / 2;
            let ncy = ly.new_tab_btn.y + ly.new_tab_btn.h / 2;
            edge_draw_line(fb, fb_w, fb_h, ncx - 5, ncy, ncx + 5, ncy, icon_col);
            edge_draw_line(fb, fb_w, fb_h, ncx, ncy - 5, ncx, ncy + 5, icon_col);

            if self.hover.kind == EdgeHitKind::CaptionMin {
                edge_fill_rect(fb, fb_w, fb_h, ly.caption_min, btn_hover);
            }
            edge_draw_line(
                fb,
                fb_w,
                fb_h,
                ly.caption_min.x + 18,
                ly.caption_min.y + 16,
                ly.caption_min.x + 28,
                ly.caption_min.y + 16,
                icon_col,
            );

            if self.hover.kind == EdgeHitKind::CaptionMax {
                edge_fill_rect(fb, fb_w, fb_h, ly.caption_max, btn_hover);
            }
            edge_stroke_rrect(
                fb,
                fb_w,
                fb_h,
                EdgeRect::make(ly.caption_max.x + 18, ly.caption_max.y + 11, 10, 10),
                1,
                icon_col,
            );

            let close_hover = self.hover.kind == EdgeHitKind::CaptionClose;
            if close_hover {
                edge_fill_rect(fb, fb_w, fb_h, ly.caption_close, COL_CAPTION_CLOSE_HOVER);
            }
            let x_col = if close_hover { COL_WHITE } else { icon_col };
            let clx = ly.caption_close.x + 23;
            let cly = ly.caption_close.y + 16;
            edge_draw_line(fb, fb_w, fb_h, clx - 4, cly - 4, clx + 4, cly + 4, x_col);
            edge_draw_line(fb, fb_w, fb_h, clx + 4, cly - 4, clx - 4, cly + 4, x_col);
        }

        /* 2. Navigation toolbar + pill-shaped Fluent omnibox. */
        if ly.toolbar.h > 0 {
            edge_fill_rect(fb, fb_w, fb_h, ly.toolbar, toolbar_bg);
            edge_fill_rect(
                fb,
                fb_w,
                fb_h,
                EdgeRect::make(0, ly.toolbar.y + ly.toolbar.h - 1, ly.window_w, 1),
                toolbar_border,
            );

            let back_col = if self.can_go_back() {
                icon_col
            } else {
                muted_col
            };
            let bx = ly.nav_back.x + 15;
            let by = ly.nav_back.y + 15;
            edge_draw_line(fb, fb_w, fb_h, bx - 5, by, bx + 5, by, back_col);
            edge_draw_line(fb, fb_w, fb_h, bx - 5, by, bx - 1, by - 4, back_col);
            edge_draw_line(fb, fb_w, fb_h, bx - 5, by, bx - 1, by + 4, back_col);

            let fwd_col = if self.can_go_forward() {
                icon_col
            } else {
                muted_col
            };
            let fx = ly.nav_forward.x + 15;
            let fy = ly.nav_forward.y + 15;
            edge_draw_line(fb, fb_w, fb_h, fx - 5, fy, fx + 5, fy, fwd_col);
            edge_draw_line(fb, fb_w, fb_h, fx + 5, fy, fx + 1, fy - 4, fwd_col);
            edge_draw_line(fb, fb_w, fb_h, fx + 5, fy, fx + 1, fy + 4, fwd_col);

            edge_draw_circle_outline(
                fb,
                fb_w,
                fb_h,
                ly.nav_reload.x + 15,
                ly.nav_reload.y + 15,
                5,
                icon_col,
            );

            edge_fill_rrect(
                fb,
                fb_w,
                fb_h,
                ly.omnibox,
                EDGE_OMNIBOX_RADIUS,
                EDGE_OMNIBOX_RADIUS,
                omni_bg,
            );
            edge_stroke_rrect(fb, fb_w, fb_h, ly.omnibox, EDGE_OMNIBOX_RADIUS, omni_border);
            let omni_max_x = (ly.omnibox_star.x - 8).max(ly.omnibox.x + 16);
            let omni_label = if !self.omnibox_text.is_empty() {
                self.omnibox_text.as_str()
            } else {
                "Search or enter web address"
            };
            let omni_col = if !self.omnibox_text.is_empty() {
                icon_col
            } else {
                muted_col
            };
            crate::ported::text_render::draw_text_rgba32(
                fb,
                fb_w as usize,
                ly.omnibox.x + 16,
                ly.omnibox.y + (ly.omnibox.h - 14) / 2,
                omni_label,
                edge_rgba_bytes(omni_col),
                crate::ported::text_render::TextStyle::regular(12.5),
                omni_max_x,
            );

            let fav = self
                .tabs
                .get(self.active_tab)
                .is_some_and(|t| self.is_url_favorited(&t.url));
            let star_col = if fav {
                if dark {
                    COL_DARK_ACCENT
                } else {
                    COL_LIGHT_ACCENT
                }
            } else {
                muted_col
            };
            edge_draw_circle_outline(
                fb,
                fb_w,
                fb_h,
                ly.omnibox_star.x + 12,
                ly.omnibox_star.y + 12,
                5,
                star_col,
            );

            edge_draw_circle_outline(
                fb,
                fb_w,
                fb_h,
                ly.btn_favorites.x + 15,
                ly.btn_favorites.y + 15,
                5,
                muted_col,
            );
            edge_draw_line(
                fb,
                fb_w,
                fb_h,
                ly.btn_downloads.x + 15,
                ly.btn_downloads.y + 10,
                ly.btn_downloads.x + 15,
                ly.btn_downloads.y + 19,
                muted_col,
            );
            edge_draw_circle_outline(
                fb,
                fb_w,
                fb_h,
                ly.btn_profile.x + 15,
                ly.btn_profile.y + 15,
                6,
                muted_col,
            );
            for d in [-4, 0, 4] {
                edge_fill_rect(
                    fb,
                    fb_w,
                    fb_h,
                    EdgeRect::make(ly.btn_menu.x + 14 + d, ly.btn_menu.y + 14, 2, 2),
                    icon_col,
                );
            }
        }

        /* 3. Optional Favorites bar. */
        if ly.favbar.h > 0 {
            edge_fill_rect(fb, fb_w, fb_h, ly.favbar, toolbar_bg);
            edge_fill_rect(
                fb,
                fb_w,
                fb_h,
                EdgeRect::make(0, ly.favbar.y + ly.favbar.h - 1, ly.window_w, 1),
                toolbar_border,
            );
        }

        /* 4. Full-width content viewport (scenic Bing NTP or clean page surface). */
        if self
            .tabs
            .get(self.active_tab)
            .is_some_and(|t| edge_is_new_tab_url(&t.url))
        {
            self.render_ntp(fb, fb_w, fb_h);
        } else {
            let page_bg = if dark { 0x1E22_28FF } else { COL_WHITE };
            edge_fill_rect(fb, fb_w, fb_h, ly.viewport, page_bg);
        }

        true
    }

    fn render_ntp(&self, fb: &mut [u8], fb_w: i32, fb_h: i32) {
        let ly = &self.layout;
        let vp = ly.viewport;
        if vp.w <= 0 || vp.h <= 0 {
            return;
        }
        let light = self.theme == EdgeTheme::Light;
        let sky_top = if light {
            COL_NTP_LIGHT_SKY_TOP
        } else {
            COL_NTP_DARK_SKY_TOP
        };
        let sky_mid = if light {
            COL_NTP_LIGHT_SKY_MID
        } else {
            COL_NTP_DARK_SKY_MID
        };
        let horizon = if light {
            COL_NTP_LIGHT_HORIZON
        } else {
            COL_NTP_DARK_HORIZON
        };
        let ridge_far = if light {
            COL_NTP_LIGHT_RIDGE_FAR
        } else {
            COL_NTP_DARK_RIDGE_FAR
        };
        let ridge_near = if light {
            COL_NTP_LIGHT_RIDGE_NEAR
        } else {
            COL_NTP_DARK_RIDGE_NEAR
        };

        let mid_h = vp.h / 2;
        for row in 0..vp.h {
            let c = if row < mid_h {
                edge_lerp_rgba(sky_top, sky_mid, row, mid_h)
            } else {
                edge_lerp_rgba(sky_mid, horizon, row - mid_h, vp.h - mid_h)
            };
            let y = vp.y + row;
            for x in vp.x..(vp.x + vp.w) {
                edge_blend_px(fb, fb_w, fb_h, x, y, c);
            }
        }

        /* Subtle scenic horizon ridge silhouettes at the bottom of NTP. */
        let base_far = vp.y + (vp.h * 82) / 100;
        let base_near = vp.y + (vp.h * 90) / 100;
        for x in vp.x..(vp.x + vp.w) {
            let mut wave_far = ((x * 3) / 19) % 24;
            if wave_far > 12 {
                wave_far = 24 - wave_far;
            }
            let yf = base_far - wave_far;
            for y in yf..(vp.y + vp.h) {
                edge_blend_px(fb, fb_w, fb_h, x, y, ridge_far);
            }

            let mut wave_near = ((x * 5 + 41) / 29) % 18;
            if wave_near > 9 {
                wave_near = 18 - wave_near;
            }
            let yn = base_near - wave_near;
            for y in yn..(vp.y + vp.h) {
                edge_blend_px(fb, fb_w, fb_h, x, y, ridge_near);
            }
        }

        /* 4-color Microsoft Start logo. */
        edge_draw_ms_start_logo(fb, fb_w, fb_h, ly.ntp_logo);

        /* Crisp shadowed pill search bar with magnifying glass, mic, and Copilot. */
        edge_draw_soft_shadow(fb, fb_w, fb_h, ly.ntp_search_pill, EDGE_NTP_PILL_RADIUS, 4);
        edge_fill_rrect(
            fb,
            fb_w,
            fb_h,
            ly.ntp_search_pill,
            EDGE_NTP_PILL_RADIUS,
            EDGE_NTP_PILL_RADIUS,
            COL_NTP_PILL_BG,
        );
        let pill_border = if self.focus == EdgeFocusTarget::NtpSearch {
            COL_LIGHT_ACCENT
        } else {
            COL_NTP_PILL_BORDER
        };
        edge_stroke_rrect(
            fb,
            fb_w,
            fb_h,
            ly.ntp_search_pill,
            EDGE_NTP_PILL_RADIUS,
            pill_border,
        );
        edge_draw_mag_glyph(fb, fb_w, fb_h, ly.ntp_mag_glyph, COL_LIGHT_TEXT_MUTED);
        edge_draw_mic_glyph(fb, fb_w, fb_h, ly.ntp_mic_glyph, COL_LIGHT_ACCENT);
        edge_draw_copilot_glyph(fb, fb_w, fb_h, ly.ntp_copilot_glyph);
        let ntp_text_x = ly.ntp_mag_glyph.x + ly.ntp_mag_glyph.w + 10;
        let ntp_text_max = (ly.ntp_mic_glyph.x - 10).max(ntp_text_x + 20);
        let (ntp_label, ntp_col) = if !self.ntp_search_text.is_empty() {
            (self.ntp_search_text.as_str(), COL_LIGHT_TEXT)
        } else {
            ("Search the web", COL_LIGHT_TEXT_MUTED)
        };
        crate::ported::text_render::draw_text_rgba32(
            fb,
            fb_w as usize,
            ntp_text_x,
            ly.ntp_search_pill.y + (ly.ntp_search_pill.h - 16) / 2,
            ntp_label,
            edge_rgba_bytes(ntp_col),
            crate::ported::text_render::TextStyle::regular(14.0),
            ntp_text_max,
        );

        /* Clean white rounded quick-link cards. */
        for (i, &card) in ly.ntp_cards.iter().enumerate() {
            let hovered =
                self.hover.kind == EdgeHitKind::NtpQuickLink && self.hover.index == i as i32;
            edge_draw_soft_shadow(
                fb,
                fb_w,
                fb_h,
                card,
                EDGE_NTP_CARD_RADIUS,
                if hovered { 3 } else { 2 },
            );
            edge_fill_rrect(
                fb,
                fb_w,
                fb_h,
                card,
                EDGE_NTP_CARD_RADIUS,
                EDGE_NTP_CARD_RADIUS,
                if hovered {
                    COL_NTP_CARD_HOVER
                } else {
                    COL_NTP_CARD_BG
                },
            );
            edge_stroke_rrect(fb, fb_w, fb_h, card, EDGE_NTP_CARD_RADIUS, COL_NTP_CARD_BORDER);

            let icon = EdgeRect::make(card.x + (card.w - 36) / 2, card.y + 16, 36, 36);
            edge_fill_rrect(fb, fb_w, fb_h, icon, 8, 8, self.quick_links[i].accent_rgba);
            let glyph_str = self.quick_links[i].glyph.to_string();
            let g_style = crate::ported::text_render::TextStyle::bold(16.0);
            let g_w = crate::ported::text_render::measure_text_px(&glyph_str, g_style);
            crate::ported::text_render::draw_text_rgba32(
                fb,
                fb_w as usize,
                icon.x + (icon.w - g_w) / 2,
                icon.y + (icon.h - 18) / 2,
                &glyph_str,
                edge_rgba_bytes(COL_WHITE),
                g_style,
                icon.x + icon.w - 2,
            );
            let ql_style = crate::ported::text_render::TextStyle::regular(11.0);
            let ql_w = crate::ported::text_render::measure_text_px(&self.quick_links[i].title, ql_style);
            let ql_x = (card.x + (card.w - ql_w) / 2).max(card.x + 6);
            crate::ported::text_render::draw_text_rgba32(
                fb,
                fb_w as usize,
                ql_x,
                icon.y + icon.h + 8,
                &self.quick_links[i].title,
                edge_rgba_bytes(COL_LIGHT_TEXT),
                ql_style,
                card.x + card.w - 6,
            );
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Self-contained RGBA32 Fluent Software Rasterizer helpers                  */
/* ------------------------------------------------------------------------- */

fn edge_rgba_bytes(rgba: u32) -> [u8; 4] {
    [
        ((rgba >> 24) & 0xFF) as u8,
        ((rgba >> 16) & 0xFF) as u8,
        ((rgba >> 8) & 0xFF) as u8,
        (rgba & 0xFF) as u8,
    ]
}

fn edge_lerp_rgba(c0: u32, c1: u32, num: i32, den: i32) -> u32 {
    if den <= 0 {
        return c0;
    }
    let t = num.clamp(0, den);
    let r0 = ((c0 >> 24) & 0xFF) as i32;
    let g0 = ((c0 >> 16) & 0xFF) as i32;
    let b0 = ((c0 >> 8) & 0xFF) as i32;
    let a0 = (c0 & 0xFF) as i32;

    let r1 = ((c1 >> 24) & 0xFF) as i32;
    let g1 = ((c1 >> 16) & 0xFF) as i32;
    let b1 = ((c1 >> 8) & 0xFF) as i32;
    let a1 = (c1 & 0xFF) as i32;

    let r = (r0 + (r1 - r0) * t / den) as u32;
    let g = (g0 + (g1 - g0) * t / den) as u32;
    let b = (b0 + (b1 - b0) * t / den) as u32;
    let a = (a0 + (a1 - a0) * t / den) as u32;
    (r << 24) | (g << 16) | (b << 8) | a
}

fn edge_blend_px(fb: &mut [u8], fb_w: i32, fb_h: i32, x: i32, y: i32, rgba: u32) {
    if x < 0 || y < 0 || x >= fb_w || y >= fb_h {
        return;
    }
    let sa = rgba & 0xFF;
    if sa == 0 {
        return;
    }
    let off = (y as usize * fb_w as usize + x as usize) * 4;
    let sr = (rgba >> 24) & 0xFF;
    let sg = (rgba >> 16) & 0xFF;
    let sb = (rgba >> 8) & 0xFF;

    if sa == 255 {
        fb[off] = sr as u8;
        fb[off + 1] = sg as u8;
        fb[off + 2] = sb as u8;
        fb[off + 3] = 255;
        return;
    }
    let inv = 255 - sa;
    fb[off] = ((sr * sa + fb[off] as u32 * inv + 127) / 255) as u8;
    fb[off + 1] = ((sg * sa + fb[off + 1] as u32 * inv + 127) / 255) as u8;
    fb[off + 2] = ((sb * sa + fb[off + 2] as u32 * inv + 127) / 255) as u8;
    fb[off + 3] = 255;
}

fn edge_fill_rect(fb: &mut [u8], fb_w: i32, fb_h: i32, r: EdgeRect, rgba: u32) {
    let x0 = r.x.clamp(0, fb_w);
    let y0 = r.y.clamp(0, fb_h);
    let x1 = (r.x + r.w).clamp(0, fb_w);
    let y1 = (r.y + r.h).clamp(0, fb_h);
    for y in y0..y1 {
        for x in x0..x1 {
            edge_blend_px(fb, fb_w, fb_h, x, y, rgba);
        }
    }
}

fn edge_inside_rrect(lx: i32, ly: i32, w: i32, h: i32, r_top: i32, r_bot: i32) -> bool {
    if lx < 0 || ly < 0 || lx >= w || ly >= h {
        return false;
    }
    if r_top > 0 && ly < r_top {
        let dy = r_top - 1 - ly;
        if lx < r_top {
            let dx = r_top - 1 - lx;
            return (dx * dx + dy * dy) <= (r_top * r_top);
        }
        if lx >= w - r_top {
            let dx = lx - (w - r_top);
            return (dx * dx + dy * dy) <= (r_top * r_top);
        }
    }
    if r_bot > 0 && ly >= h - r_bot {
        let dy = ly - (h - r_bot);
        if lx < r_bot {
            let dx = r_bot - 1 - lx;
            return (dx * dx + dy * dy) <= (r_bot * r_bot);
        }
        if lx >= w - r_bot {
            let dx = lx - (w - r_bot);
            return (dx * dx + dy * dy) <= (r_bot * r_bot);
        }
    }
    true
}

fn edge_rrect_coverage(lx: i32, ly: i32, w: i32, h: i32, r_top: i32, r_bot: i32) -> u32 {
    if lx < 0 || ly < 0 || lx >= w || ly >= h {
        return 0;
    }
    let rad = if r_top > 0 && ly < r_top {
        r_top
    } else if r_bot > 0 && ly >= h - r_bot {
        r_bot
    } else {
        return 255;
    };
    let cx = if lx < rad {
        rad as f32 - 0.5
    } else if lx >= w - rad {
        (w - rad) as f32 - 0.5
    } else {
        return 255;
    };
    let cy = if ly < rad {
        rad as f32 - 0.5
    } else {
        (h - rad) as f32 - 0.5
    };
    let dx = (lx as f32 + 0.5) - cx;
    let dy = (ly as f32 + 0.5) - cy;
    let dist = (dx * dx + dy * dy).sqrt();
    let cov = (rad as f32 + 0.5 - dist).clamp(0.0, 1.0);
    (cov * 255.0 + 0.5) as u32
}

fn edge_scale_alpha(rgba: u32, cov: u32) -> u32 {
    let a = rgba & 0xFF;
    let na = (a * cov + 127) / 255;
    (rgba & !0xFF) | na
}

fn edge_fill_rrect(
    fb: &mut [u8],
    fb_w: i32,
    fb_h: i32,
    r: EdgeRect,
    r_top: i32,
    r_bot: i32,
    rgba: u32,
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let max_r = r.w.min(r.h) / 2;
    let rt = r_top.clamp(0, max_r);
    let rb = r_bot.clamp(0, max_r);
    for ly in 0..r.h {
        for lx in 0..r.w {
            let cov = edge_rrect_coverage(lx, ly, r.w, r.h, rt, rb);
            if cov > 0 {
                let c = if cov == 255 { rgba } else { edge_scale_alpha(rgba, cov) };
                edge_blend_px(fb, fb_w, fb_h, r.x + lx, r.y + ly, c);
            }
        }
    }
}

fn edge_stroke_rrect(fb: &mut [u8], fb_w: i32, fb_h: i32, r: EdgeRect, radius: i32, rgba: u32) {
    if r.w <= 2 || r.h <= 2 {
        return;
    }
    let max_r = r.w.min(r.h) / 2;
    let rad = radius.clamp(0, max_r);
    let inner_rad = (rad - 1).max(0);
    for ly in 0..r.h {
        for lx in 0..r.w {
            let outer = edge_rrect_coverage(lx, ly, r.w, r.h, rad, rad);
            if outer == 0 {
                continue;
            }
            let inner = edge_rrect_coverage(lx - 1, ly - 1, r.w - 2, r.h - 2, inner_rad, inner_rad);
            let ring = outer.saturating_sub(inner);
            if ring > 0 {
                let c = if ring == 255 { rgba } else { edge_scale_alpha(rgba, ring) };
                edge_blend_px(fb, fb_w, fb_h, r.x + lx, r.y + ly, c);
            }
        }
    }
}

fn edge_draw_soft_shadow(
    fb: &mut [u8],
    fb_w: i32,
    fb_h: i32,
    r: EdgeRect,
    radius: i32,
    layers: i32,
) {
    let n = layers.max(1);
    for s in (1..=n).rev() {
        let t = (n - s + 1) as f32 / n as f32;
        let alpha = (t * t * 18.0).round() as u32;
        if alpha == 0 {
            continue;
        }
        let sr = EdgeRect::make(r.x - s, r.y + 1 + s / 2, r.w + s * 2, r.h + s + 1);
        edge_fill_rrect(fb, fb_w, fb_h, sr, radius + s, radius + s, alpha);
    }
}

#[allow(clippy::too_many_arguments)]
fn edge_draw_line(
    fb: &mut [u8],
    fb_w: i32,
    fb_h: i32,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    rgba: u32,
) {
    let dx = (x1 - x0).abs();
    let dy = (y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx - dy;

    loop {
        edge_blend_px(fb, fb_w, fb_h, x0, y0, rgba);
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = err * 2;
        if e2 > -dy {
            err -= dy;
            x0 += sx;
        }
        if e2 < dx {
            err += dx;
            y0 += sy;
        }
    }
}

fn edge_draw_circle_outline(
    fb: &mut [u8],
    fb_w: i32,
    fb_h: i32,
    cx: i32,
    cy: i32,
    r: i32,
    rgba: u32,
) {
    for dy in -r..=r {
        for dx in -r..=r {
            let d2 = dx * dx + dy * dy;
            if d2 <= r * r && d2 >= (r - 2) * (r - 2) {
                edge_blend_px(fb, fb_w, fb_h, cx + dx, cy + dy, rgba);
            }
        }
    }
}

fn edge_draw_ms_start_logo(fb: &mut [u8], fb_w: i32, fb_h: i32, logo: EdgeRect) {
    let sq = (EDGE_NTP_LOGO_SIZE - EDGE_NTP_LOGO_GAP) / 2;
    let x0 = logo.x;
    let y0 = logo.y;
    let x1 = x0 + sq + EDGE_NTP_LOGO_GAP;
    let y1 = y0 + sq + EDGE_NTP_LOGO_GAP;

    edge_fill_rect(fb, fb_w, fb_h, EdgeRect::make(x0, y0, sq, sq), COL_MS_RED);
    edge_fill_rect(fb, fb_w, fb_h, EdgeRect::make(x1, y0, sq, sq), COL_MS_GREEN);
    edge_fill_rect(fb, fb_w, fb_h, EdgeRect::make(x0, y1, sq, sq), COL_MS_BLUE);
    edge_fill_rect(fb, fb_w, fb_h, EdgeRect::make(x1, y1, sq, sq), COL_MS_YELLOW);
}

fn edge_draw_mag_glyph(fb: &mut [u8], fb_w: i32, fb_h: i32, r: EdgeRect, rgba: u32) {
    let cx = r.x + 10;
    let cy = r.y + 10;
    edge_draw_circle_outline(fb, fb_w, fb_h, cx, cy, 6, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx + 4, cy + 4, cx + 9, cy + 9, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx + 5, cy + 4, cx + 10, cy + 9, rgba);
}

fn edge_draw_mic_glyph(fb: &mut [u8], fb_w: i32, fb_h: i32, r: EdgeRect, rgba: u32) {
    let cx = r.x + r.w / 2;
    let top = r.y + 4;
    edge_fill_rrect(fb, fb_w, fb_h, EdgeRect::make(cx - 3, top, 6, 10), 3, 3, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx - 5, top + 7, cx - 5, top + 11, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx + 5, top + 7, cx + 5, top + 11, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx - 5, top + 11, cx + 5, top + 11, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx, top + 12, cx, top + 16, rgba);
    edge_draw_line(fb, fb_w, fb_h, cx - 3, top + 16, cx + 3, top + 16, rgba);
}

fn edge_draw_copilot_glyph(fb: &mut [u8], fb_w: i32, fb_h: i32, r: EdgeRect) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    edge_fill_rrect(
        fb,
        fb_w,
        fb_h,
        EdgeRect::make(cx - 9, cy - 6, 10, 8),
        4,
        4,
        COL_COPILOT_BLUE,
    );
    edge_fill_rrect(
        fb,
        fb_w,
        fb_h,
        EdgeRect::make(cx - 1, cy - 6, 10, 8),
        4,
        4,
        COL_COPILOT_CYAN,
    );
    edge_fill_rrect(
        fb,
        fb_w,
        fb_h,
        EdgeRect::make(cx - 8, cy, 9, 7),
        3,
        3,
        COL_MS_GREEN,
    );
    edge_fill_rrect(
        fb,
        fb_w,
        fb_h,
        EdgeRect::make(cx - 1, cy, 9, 7),
        3,
        3,
        COL_MS_YELLOW,
    );
    edge_fill_rrect(
        fb,
        fb_w,
        fb_h,
        EdgeRect::make(cx - 4, cy - 3, 8, 6),
        3,
        3,
        COL_WHITE,
    );
}

/* ------------------------------------------------------------------------- */
/* Unit tests                                                                */
/* ------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;

    fn pack_lparam(x: i32, y: i32) -> isize {
        ((x as u16) as usize | (((y as u16) as usize) << 16)) as isize
    }

    fn sample_rgba(fb: &[u8], w: i32, x: i32, y: i32) -> u32 {
        let off = (y as usize * w as usize + x as usize) * 4;
        ((fb[off] as u32) << 24)
            | ((fb[off + 1] as u32) << 16)
            | ((fb[off + 2] as u32) << 8)
            | (fb[off + 3] as u32)
    }

    #[test]
    fn single_merged_titlebar_and_zero_right_sidebar_blobs() {
        let mut app = EdgeFluentApp::new(1280, 800);
        assert_eq!(EDGE_DOUBLE_TITLEBAR, 0);
        assert_eq!(EDGE_RIGHT_SIDEBAR_BLOBS, 0);
        assert!(!app.has_double_titlebar);
        assert!(!app.has_right_sidebar_blobs);

        /* WM_NCCALCSIZE returns 0 to eliminate OS double titlebar. */
        assert_eq!(app.wndproc(WM_NCCALCSIZE, 1, 0), 0);

        /* Tab strip starts at y = 0 and toolbar sits immediately below it. */
        assert_eq!(app.layout.tab_strip.y, 0);
        assert_eq!(app.layout.tab_strip.h, EDGE_TAB_STRIP_HEIGHT);
        assert_eq!(app.layout.toolbar.y, EDGE_TAB_STRIP_HEIGHT);

        /* Caption buttons live inside the same merged tab strip. */
        assert_eq!(app.layout.caption_min.y, 0);
        assert_eq!(app.layout.caption_max.y, 0);
        assert_eq!(app.layout.caption_close.y, 0);
        assert_eq!(
            app.layout.caption_close.x + app.layout.caption_close.w,
            1280
        );

        /* Content viewport spans full width with zero right-sidebar gutter. */
        assert_eq!(app.layout.viewport.x, 0);
        assert_eq!(app.layout.viewport.w, 1280);
    }

    #[test]
    fn nchittest_merged_caption_and_resize_borders() {
        let mut app = EdgeFluentApp::new(1280, 800);
        /* Empty drag region of merged tab strip -> HTCAPTION */
        let drag_x = app.layout.new_tab_btn.x + app.layout.new_tab_btn.w + 30;
        let drag_y = 18;
        assert_eq!(
            app.wndproc(WM_NCHITTEST, 0, pack_lparam(drag_x, drag_y)),
            HTCAPTION as isize
        );

        /* Integrated caption buttons -> HTMINBUTTON, HTMAXBUTTON, HTCLOSE */
        assert_eq!(
            app.nchittest(app.layout.caption_min.x + 10, 14),
            HTMINBUTTON
        );
        assert_eq!(
            app.nchittest(app.layout.caption_max.x + 10, 14),
            HTMAXBUTTON
        );
        assert_eq!(
            app.nchittest(app.layout.caption_close.x + 10, 14),
            HTCLOSE
        );

        /* Tab itself is HTCLIENT (clickable), not HTCAPTION */
        assert_eq!(app.nchittest(app.layout.tabs[0].x + 20, 18), HTCLIENT);

        /* Outer resize corners */
        assert_eq!(app.nchittest(2, 2), HTTOPLEFT);
        assert_eq!(app.nchittest(1278, 798), HTBOTTOMRIGHT);
    }

    #[test]
    fn url_and_search_resolution() {
        assert_eq!(edge_resolve_input(""), EDGE_URL_NEWTAB);
        assert_eq!(edge_resolve_input("   "), EDGE_URL_NEWTAB);
        assert_eq!(edge_resolve_input("edge://settings"), EDGE_URL_SETTINGS);
        assert_eq!(
            edge_resolve_input("https://github.com/rust-lang"),
            "https://github.com/rust-lang"
        );
        assert_eq!(edge_resolve_input("example.com"), "https://example.com");
        assert_eq!(edge_resolve_input("localhost:8080"), "https://localhost:8080");
        assert_eq!(
            edge_resolve_input("windows 11 fluent"),
            "https://www.bing.com/search?q=windows+11+fluent"
        );
        assert_eq!(
            edge_classify_security("https://example.com"),
            EdgeSecurityState::Https
        );
        assert_eq!(
            edge_classify_security("http://example.com"),
            EdgeSecurityState::Http
        );
        assert_eq!(
            edge_classify_security(EDGE_URL_NEWTAB),
            EdgeSecurityState::Internal
        );
    }

    #[test]
    fn tab_lifecycle_pin_reopen_duplicate_and_close() {
        let mut app = EdgeFluentApp::new(1280, 800);
        assert_eq!(app.tabs.len(), 1);
        assert_eq!(app.tabs[0].url, EDGE_URL_NEWTAB);

        /* Ctrl+T opens a second tab */
        app.wndproc(WM_KEYDOWN, 'T' as usize, MK_CONTROL as isize);
        assert_eq!(app.tabs.len(), 2);
        assert_eq!(app.active_tab, 1);

        app.navigate("github.com");
        assert_eq!(app.tabs[1].url, "https://github.com");
        assert_eq!(app.tabs[1].title, "github.com");

        /* Pin tab shrinks its width to EDGE_TAB_PINNED_WIDTH */
        app.wndproc(WM_COMMAND, ID_PIN_TAB as usize, 0);
        assert!(app.tabs[1].is_pinned);
        assert_eq!(app.layout.tabs[1].w, EDGE_TAB_PINNED_WIDTH);

        /* Duplicate tab */
        app.wndproc(WM_COMMAND, ID_DUPLICATE_TAB as usize, 0);
        assert_eq!(app.tabs.len(), 3);
        assert_eq!(app.tabs[2].url, "https://github.com");

        /* Close active tab with Ctrl+W, then reopen with Ctrl+Shift+T */
        app.wndproc(WM_KEYDOWN, 'W' as usize, MK_CONTROL as isize);
        assert_eq!(app.tabs.len(), 2);
        app.wndproc(
            WM_KEYDOWN,
            'T' as usize,
            (MK_CONTROL | MK_SHIFT) as isize,
        );
        assert_eq!(app.tabs.len(), 3);
        assert_eq!(app.tabs[2].url, "https://github.com");
    }

    #[test]
    fn history_back_forward_zoom_and_inprivate() {
        let mut app = EdgeFluentApp::new(1280, 800);
        assert!(!app.can_go_back());
        app.navigate("https://www.microsoft.com");
        app.navigate("https://github.com");
        assert!(app.can_go_back());
        assert!(!app.can_go_forward());

        assert!(app.go_back());
        assert_eq!(app.tabs[0].url, "https://www.microsoft.com");
        assert!(app.can_go_forward());

        assert!(app.go_forward());
        assert_eq!(app.tabs[0].url, "https://github.com");

        /* Zoom in / out / reset */
        app.wndproc(WM_COMMAND, ID_ZOOM_IN as usize, 0);
        assert_eq!(app.tabs[0].zoom_percent, 110);
        app.wndproc(WM_COMMAND, ID_ZOOM_RESET as usize, 0);
        assert_eq!(app.tabs[0].zoom_percent, 100);

        /* InPrivate suppresses recording new global history */
        let hist_before = app.global_history.len();
        app.wndproc(WM_COMMAND, ID_NEW_INPRIVATE as usize, 0);
        assert!(app.is_inprivate);
        app.navigate("https://private.example.org");
        assert_eq!(app.global_history.len(), hist_before);
    }

    #[test]
    fn ntp_pill_search_and_quick_link_card_click() {
        let mut app = EdgeFluentApp::new(1280, 800);
        assert_eq!(app.focus, EdgeFocusTarget::NtpSearch);
        assert_eq!(app.layout.ntp_cards.len(), 6);

        /* Type into NTP pill search bar and press Enter */
        for ch in "rust lang".chars() {
            app.wndproc(WM_CHAR, ch as usize, 0);
        }
        assert_eq!(app.ntp_search_text, "rust lang");
        app.wndproc(WM_KEYDOWN, VK_RETURN as usize, 0);
        assert_eq!(
            app.tabs[0].url,
            "https://www.bing.com/search?q=rust+lang"
        );
        assert!(app.ntp_search_text.is_empty());

        /* Return to NTP and click the second quick-link card (GitHub) */
        app.wndproc(WM_COMMAND, ID_NAV_HOME as usize, 0);
        let card1 = app.layout.ntp_cards[1];
        let lp = pack_lparam(card1.x + card1.w / 2, card1.y + card1.h / 2);
        app.wndproc(WM_LBUTTONDOWN, MK_LBUTTON as usize, lp);
        app.wndproc(WM_LBUTTONUP, 0, lp);
        assert_eq!(app.tabs[0].url, "https://github.com");
    }

    #[test]
    fn ntp_glyph_clicks_mic_and_copilot() {
        let mut app = EdgeFluentApp::new(1280, 800);
        let mic = app.layout.ntp_mic_glyph;
        let lp_mic = pack_lparam(mic.x + 10, mic.y + 10);
        app.wndproc(WM_LBUTTONDOWN, MK_LBUTTON as usize, lp_mic);
        app.wndproc(WM_LBUTTONUP, 0, lp_mic);
        assert_eq!(app.status_text, "Listening for voice search");

        let copilot = app.layout.ntp_copilot_glyph;
        let lp_cop = pack_lparam(copilot.x + 10, copilot.y + 10);
        app.wndproc(WM_LBUTTONDOWN, MK_LBUTTON as usize, lp_cop);
        app.wndproc(WM_LBUTTONUP, 0, lp_cop);
        assert_eq!(app.status_text, "Copilot search ready");
    }

    #[test]
    fn rgba32_render_verifies_bing_gradient_ms_logo_pill_and_white_cards() {
        let mut app = EdgeFluentApp::new(960, 640);
        let mut fb = vec![0u8; 960 * 640 * 4];
        assert!(app.render_rgba32(&mut fb, 960, 640));

        /* 1. Active tab blends smoothly into white toolbar surface. */
        let tab0 = app.layout.tabs[0];
        assert_eq!(
            sample_rgba(&fb, 960, tab0.x + 20, tab0.y + 20),
            COL_LIGHT_TAB_ACTIVE
        );
        assert_eq!(
            sample_rgba(&fb, 960, 10, app.layout.toolbar.y + 2),
            COL_LIGHT_TOOLBAR
        );

        /* 2. Scenic Bing gradient NTP top pixel matches sky top stop. */
        assert_eq!(
            sample_rgba(&fb, 960, 20, app.layout.viewport.y + 1),
            COL_NTP_LIGHT_SKY_TOP
        );

        /* 3. 4-color Microsoft Start logo renders exact 4 brand squares. */
        let logo = app.layout.ntp_logo;
        let sq = (EDGE_NTP_LOGO_SIZE - EDGE_NTP_LOGO_GAP) / 2;
        assert_eq!(sample_rgba(&fb, 960, logo.x + 4, logo.y + 4), COL_MS_RED);
        assert_eq!(
            sample_rgba(&fb, 960, logo.x + sq + EDGE_NTP_LOGO_GAP + 4, logo.y + 4),
            COL_MS_GREEN
        );
        assert_eq!(
            sample_rgba(&fb, 960, logo.x + 4, logo.y + sq + EDGE_NTP_LOGO_GAP + 4),
            COL_MS_BLUE
        );
        assert_eq!(
            sample_rgba(
                &fb,
                960,
                logo.x + sq + EDGE_NTP_LOGO_GAP + 4,
                logo.y + sq + EDGE_NTP_LOGO_GAP + 4
            ),
            COL_MS_YELLOW
        );

        /* 4. Crisp shadowed pill search bar has white interior and darker shadow below. */
        let pill = app.layout.ntp_search_pill;
        assert_eq!(
            sample_rgba(&fb, 960, pill.x + pill.w / 2, pill.y + pill.h / 2),
            COL_NTP_PILL_BG
        );
        let below_pill = sample_rgba(&fb, 960, pill.x + pill.w / 2, pill.y + pill.h + 2);
        let sky_ref = sample_rgba(&fb, 960, 20, pill.y + pill.h + 2);
        assert!((below_pill >> 24) < (sky_ref >> 24));

        /* 5. Clean white rounded quick-link card has white surface + colored favicon tile. */
        let card0 = app.layout.ntp_cards[0];
        assert_eq!(sample_rgba(&fb, 960, card0.x + 8, card0.y + 70), COL_NTP_CARD_BG);
        assert_eq!(
            sample_rgba(&fb, 960, card0.x + card0.w / 2 - 12, card0.y + 20),
            app.quick_links[0].accent_rgba
        );

        /* 6. Hovering Win11 Close button paints authentic #C42B1C hover red. */
        let close = app.layout.caption_close;
        app.wndproc(
            WM_MOUSEMOVE,
            0,
            pack_lparam(close.x + 4, close.y + 4),
        );
        assert!(app.render_rgba32(&mut fb, 960, 640));
        assert_eq!(
            sample_rgba(&fb, 960, close.x + 4, close.y + 4),
            COL_CAPTION_CLOSE_HOVER
        );
    }

    #[test]
    fn dark_theme_and_favorites_bar_toggle() {
        let mut app = EdgeFluentApp::new(960, 640);
        app.wndproc(WM_COMMAND, ID_TOGGLE_THEME as usize, 0);
        assert_eq!(app.theme, EdgeTheme::Dark);

        app.wndproc(
            WM_KEYDOWN,
            'B' as usize,
            (MK_CONTROL | MK_SHIFT) as isize,
        );
        assert!(app.show_favorites_bar);
        assert_eq!(app.layout.favbar.h, EDGE_FAVBAR_HEIGHT);
        assert_eq!(app.layout.fav_items.len(), 3);

        let mut fb = vec![0u8; 960 * 640 * 4];
        assert!(app.render_rgba32(&mut fb, 960, 640));
        assert_eq!(
            sample_rgba(&fb, 960, 20, app.layout.viewport.y + 1),
            COL_NTP_DARK_SKY_TOP
        );
    }
}
