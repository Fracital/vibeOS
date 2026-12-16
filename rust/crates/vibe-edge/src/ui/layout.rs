//! Faithful 1:1 port of `LegacyEdge/MainPage.xaml` (lines 1-881) and the
//! keyboard accelerator table in `LegacyEdge/MainPage.xaml.cs`.
//!
//! Exposes structured layout descriptors (`MainPageLayout`, `CommandButtonSpec`,
//! `ShortcutBinding`, `ChromeRects`, `XamlStyleSpec`, `ChromeElementSpec`) so
//! both the Win10 visual-parity browser UI and `vibe-win` native renderer can
//! render pixel-accurate Legacy Edge chrome on `x86_64` and `wasm32`.

use serde::{Deserialize, Serialize};

use crate::theme::{
    EDGE_BLUE, EDGE_PDF_CANVAS_BG, EDGE_PDF_TOOLBAR_BG, EDGE_SECURE_LOCK_GREEN, EdgePalette,
    RgbaColor, ThemeMode,
};

/// Segoe MDL2 Assets icon codepoints used across `MainPage.xaml` and `MainPage.xaml.cs`.
pub mod glyphs {
    pub const CHEVRON_DOWN: &str = "\u{E70D}";
    pub const EDIT_WEB_NOTE: &str = "\u{E70F}";
    pub const ADD: &str = "\u{E710}";
    pub const CLOSE: &str = "\u{E711}";
    pub const MORE: &str = "\u{E712}";
    pub const SETTINGS: &str = "\u{E713}";
    pub const PIN: &str = "\u{E718}";
    pub const STOP: &str = "\u{E71A}";
    pub const ZOOM: &str = "\u{E71C}";
    pub const SEARCH: &str = "\u{E721}";
    pub const FORWARD: &str = "\u{E72A}";
    pub const BACK: &str = "\u{E72B}";
    pub const REFRESH: &str = "\u{E72C}";
    pub const SHARE: &str = "\u{E72D}";
    pub const LOCK: &str = "\u{E72E}";
    pub const FAVORITE_OUTLINE: &str = "\u{E734}";
    pub const FAVORITE_SOLID: &str = "\u{E735}";
    pub const READING_VIEW: &str = "\u{E736}";
    pub const OPEN_TAB: &str = "\u{E737}";
    pub const ZOOM_OUT: &str = "\u{E738}";
    pub const PRINT: &str = "\u{E749}";
    pub const SAVE: &str = "\u{E74E}";
    pub const VOLUME: &str = "\u{E767}";
    pub const PLAY: &str = "\u{E768}";
    pub const PAUSE: &str = "\u{E769}";
    pub const CHEVRON_LEFT: &str = "\u{E76B}";
    pub const CHEVRON_RIGHT: &str = "\u{E76C}";
    pub const GLOBE: &str = "\u{E774}";
    pub const ROTATE_CW: &str = "\u{E7AD}";
    pub const WARNING: &str = "\u{E7BA}";
    pub const SHOW_IN_TOOLBAR: &str = "\u{E7F4}";
    pub const HOME: &str = "\u{E80F}";
    pub const HISTORY: &str = "\u{E81C}";
    pub const BOOKS: &str = "\u{E82D}";
    pub const PREVIOUS: &str = "\u{E892}";
    pub const NEXT: &str = "\u{E893}";
    pub const DOWNLOADS: &str = "\u{E896}";
    pub const HELP: &str = "\u{E897}";
    pub const LOCAL_FILE: &str = "\u{E8A5}";
    pub const NEW_WINDOW: &str = "\u{E8A7}";
    pub const INFO: &str = "\u{E946}";
    pub const FIT_WIDTH: &str = "\u{E9A6}";
    pub const PDF_DOC: &str = "\u{EA90}";
}

/// Core layout constants matching `MainPage.xaml` (L74-L880).
pub mod metrics {
    pub const TITLE_BAR_HEIGHT: f64 = 40.0;
    pub const DEFAULT_CAPTION_BUTTONS_WIDTH: f64 = 138.0;
    pub const SET_ASIDE_CONTROLS_WIDTH: f64 = 80.0;
    pub const TITLE_ACTION_BUTTON_WIDTH: f64 = 40.0;
    pub const TAB_MIN_WIDTH: f64 = 140.0;
    pub const TAB_MAX_WIDTH: f64 = 252.0;
    pub const PINNED_TAB_WIDTH: f64 = 48.0;
    pub const TAB_DRAG_RESERVE_WIDTH: f64 = 80.0;
    pub const TAB_PREVIEW_BAR_HEIGHT: f64 = 138.0;

    pub const MAIN_TOOLBAR_HEIGHT: f64 = 53.0;
    pub const TOOLBAR_LEADING_PAD: f64 = 2.0;
    pub const TOOLBAR_BUTTON_WIDTH: f64 = 48.0;
    pub const ADDRESS_SECURITY_WIDTH: f64 = 56.0;
    pub const ADDRESS_ACTION_WIDTH: f64 = 40.0;
    pub const LOADING_PROGRESS_HEIGHT: f64 = 2.0;

    pub const FAVORITES_BAR_HEIGHT: f64 = 32.0;
    pub const FAVORITES_ITEM_WIDTH: f64 = 176.0;
    pub const FIND_BAR_HEIGHT: f64 = 42.0;
    pub const FIND_BAR_WIDTH: f64 = 500.0;
    pub const NOTE_BAR_HEIGHT: f64 = 52.0;
    pub const READ_ALOUD_BAR_HEIGHT: f64 = 52.0;
    pub const PDF_BAR_HEIGHT: f64 = 52.0;
    pub const PAGE_SCROLLBAR_WIDTH: f64 = 16.0;
    pub const DOWNLOAD_SHELF_MIN_HEIGHT: f64 = 72.0;
    pub const LEGACY_SUPPORT_MIN_HEIGHT: f64 = 80.0;

    pub const OMNIBOX_ROW_MIN_HEIGHT: f64 = 32.0;
    pub const OMNIBOX_BOTTOM_PAD: f64 = 8.0;
    pub const SIDE_PANE_WIDTH: f64 = 562.0;
    pub const HUB_NAV_RAIL_WIDTH: f64 = 200.0;
    pub const HUB_HEADER_HEIGHT: f64 = 65.0;
    pub const HUB_COMPACT_TABS_HEIGHT: f64 = 52.0;
    pub const SETTINGS_NAV_RAIL_WIDTH: f64 = 190.0;
    pub const SETTINGS_COMPACT_HEADER_HEIGHT: f64 = 54.0;
    pub const MORE_MENU_WIDTH: f64 = 330.0;
    pub const MORE_MENU_MAX_HEIGHT: f64 = 650.0;
    pub const SECURITY_FLYOUT_WIDTH: f64 = 360.0;
    pub const FAVORITE_FLYOUT_WIDTH: f64 = 370.0;
    pub const PREFERRED_MIN_WINDOW_WIDTH: f64 = 500.0;
    pub const PREFERRED_MIN_WINDOW_HEIGHT: f64 = 320.0;
}

/// XAML `Thickness` (left, top, right, bottom).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct Thickness {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl Thickness {
    pub const ZERO: Self = Self {
        left: 0.0,
        top: 0.0,
        right: 0.0,
        bottom: 0.0,
    };

    pub const fn new(left: f64, top: f64, right: f64, bottom: f64) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn uniform(value: f64) -> Self {
        Self::new(value, value, value, value)
    }

    pub const fn hv(horizontal: f64, vertical: f64) -> Self {
        Self::new(horizontal, vertical, horizontal, vertical)
    }
}

/// Axis-aligned layout rectangle in DIPs (device-independent pixels).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub const ZERO: Self = Self {
        x: 0.0,
        y: 0.0,
        width: 0.0,
        height: 0.0,
    };

    pub const fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub fn right(self) -> f64 {
        self.x + self.width
    }

    pub fn bottom(self) -> f64 {
        self.y + self.height
    }

    pub fn is_empty(self) -> bool {
        self.width <= 0.0 || self.height <= 0.0
    }

    pub fn contains(self, px: f64, py: f64) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// XAML `GridLength` (`Auto`, fixed pixels, or star weight).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub enum GridLength {
    Auto,
    Pixels(f64),
    Star(f64),
}

/// Logical visual region inside `MainPage.xaml`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ChromeRegion {
    TitleBar,
    TabPreviewBar,
    MainToolbar,
    AddressBar,
    MoreMenu,
    FavoritesBar,
    FindBar,
    NoteBar,
    ReadAloudBar,
    PdfBar,
    ContentArea,
    DownloadShelf,
    OmniboxPopup,
    HubPane,
    SettingsPane,
    LegacySupportPopup,
}

/// XAML `Page.Resources` style descriptor (L15-L71).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct XamlStyleSpec {
    pub key: String,
    pub target_type: String,
    pub based_on: Option<String>,
    pub font_family: Option<String>,
    pub font_size: Option<f64>,
    pub width: Option<f64>,
    pub min_width: Option<f64>,
    pub height: Option<f64>,
    pub min_height: Option<f64>,
    pub padding: Thickness,
    pub margin: Thickness,
    pub border_thickness: Thickness,
}

/// Custom vector icon geometry (for Set Aside controls and Hub button in `MainPage.xaml`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VectorIconSpec {
    pub viewbox_width: f64,
    pub viewbox_height: f64,
    pub paths: Vec<String>,
}

/// Structured command button descriptor matching `MainPage.xaml` buttons.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommandButtonSpec {
    pub id: String,
    pub region: ChromeRegion,
    pub handler: String,
    pub glyph: Option<String>,
    pub vector_icon: Option<VectorIconSpec>,
    pub label: String,
    pub tooltip: String,
    pub automation_name: String,
    pub automation_id: Option<String>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub font_size: f64,
    pub shortcut_hint: Option<String>,
}

/// Named element descriptor for the `MainPage.xaml` visual tree.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChromeElementSpec {
    pub name: String,
    pub kind: String,
    pub region: ChromeRegion,
    pub visible_by_default: bool,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub min_height: Option<f64>,
    pub background_token: Option<String>,
    pub border_token: Option<String>,
    pub border_thickness: Thickness,
    pub margin: Thickness,
    pub padding: Thickness,
}

/// Entry in the `MoreMenu` (`...`) flyout (L253-L285).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MoreMenuEntrySpec {
    pub id: String,
    pub label: String,
    pub glyph: String,
    pub shortcut_hint: Option<String>,
    pub handler: String,
    pub has_submenu: bool,
    pub separator_after: bool,
}

/// Hub navigation section descriptor (L546-L581).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HubSectionSpec {
    pub id: String,
    pub label: String,
    pub glyph: String,
    pub nav_indicator_name: String,
    pub compact_indicator_name: String,
    pub handler: String,
}

/// Settings navigation section descriptor (L717-L746).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SettingsSectionSpec {
    pub tag: String,
    pub label: String,
    pub nav_button_name: String,
    pub indicator_name: String,
    pub panel_name: String,
}

/// Modifier key mask for `ShortcutBinding`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub struct ShortcutModifiers {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
}

impl ShortcutModifiers {
    pub const NONE: Self = Self {
        ctrl: false,
        shift: false,
        alt: false,
    };
    pub const CTRL: Self = Self {
        ctrl: true,
        shift: false,
        alt: false,
    };
    pub const CTRL_SHIFT: Self = Self {
        ctrl: true,
        shift: true,
        alt: false,
    };
    pub const ALT: Self = Self {
        ctrl: false,
        shift: false,
        alt: true,
    };
    pub const SHIFT: Self = Self {
        ctrl: false,
        shift: true,
        alt: false,
    };
}

/// Keyboard accelerator binding matching `MainPage.xaml.cs` (`FindKeyboardAccelerator`
/// and `Dispatcher_AcceleratorKeyActivated` L7343-L7403).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShortcutBinding {
    pub id: String,
    pub key: String,
    pub modifiers: ShortcutModifiers,
    pub action: String,
    pub display_text: String,
    pub pdf_only: bool,
}

/// Runtime visibility and sizing inputs needed to compute `ChromeRects`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayoutVisibilityState {
    pub is_private_window: bool,
    pub is_full_screen: bool,
    pub show_tab_previews: bool,
    pub show_home_button: bool,
    pub show_favorites_bar: bool,
    pub show_find_bar: bool,
    pub show_note_bar: bool,
    pub show_read_aloud_bar: bool,
    pub show_pdf_bar: bool,
    pub show_download_shelf: bool,
    pub show_page_scrollbar: bool,
    pub show_omnibox_popup: bool,
    pub omnibox_item_count: usize,
    pub show_side_pane: bool,
    pub side_pane_is_settings: bool,
    pub hub_expanded: bool,
    pub show_legacy_support: bool,
    pub caption_buttons_width: f64,
    pub pinned_tab_count: usize,
    pub regular_tab_count: usize,
}

impl Default for LayoutVisibilityState {
    fn default() -> Self {
        Self {
            is_private_window: false,
            is_full_screen: false,
            show_tab_previews: false,
            show_home_button: true,
            show_favorites_bar: false,
            show_find_bar: false,
            show_note_bar: false,
            show_read_aloud_bar: false,
            show_pdf_bar: false,
            show_download_shelf: false,
            show_page_scrollbar: false,
            show_omnibox_popup: false,
            omnibox_item_count: 0,
            show_side_pane: false,
            side_pane_is_settings: false,
            hub_expanded: true,
            show_legacy_support: false,
            caption_buttons_width: metrics::DEFAULT_CAPTION_BUTTONS_WIDTH,
            pinned_tab_count: 0,
            regular_tab_count: 1,
        }
    }
}

/// Pixel-accurate layout rectangles for every chrome region of `MainPage.xaml`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChromeRects {
    pub viewport: Rect,
    pub title_bar: Rect,
    pub set_aside_controls: Rect,
    pub tabs_scroller: Rect,
    pub new_tab_button: Rect,
    pub tab_preview_toggle_button: Rect,
    pub title_bar_drag_region: Rect,
    pub caption_buttons: Rect,
    pub tab_preview_bar: Rect,

    pub main_toolbar: Rect,
    pub back_button: Rect,
    pub forward_button: Rect,
    pub refresh_button: Rect,
    pub home_button: Rect,
    pub address_bar_host: Rect,
    pub security_button: Rect,
    pub address_box: Rect,
    pub reading_view_button: Rect,
    pub favorite_button: Rect,
    pub hub_button: Rect,
    pub web_note_button: Rect,
    pub share_button: Rect,
    pub more_button: Rect,
    pub loading_progress: Rect,

    pub favorites_bar: Rect,
    pub find_bar: Rect,
    pub find_bar_layout: Rect,
    pub note_bar: Rect,
    pub read_aloud_bar: Rect,
    pub pdf_bar: Rect,

    pub content_area: Rect,
    pub browser_viewport: Rect,
    pub page_scrollbar: Rect,
    pub pdf_surface: Rect,
    pub note_surface: Rect,
    pub status_bubble: Rect,

    pub download_shelf: Rect,
    pub omnibox_popup: Rect,
    pub side_pane: Rect,
    pub legacy_support_popup: Rect,

    pub tabs_available_width: f64,
    pub regular_tab_width: f64,
}

/// Complete declarative blueprint for `LegacyEdge/MainPage.xaml`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MainPageLayout {
    pub theme_mode: ThemeMode,
    pub root_rows: Vec<GridLength>,
    pub styles: Vec<XamlStyleSpec>,
    pub title_bar_buttons: Vec<CommandButtonSpec>,
    pub toolbar_buttons: Vec<CommandButtonSpec>,
    pub more_menu_entries: Vec<MoreMenuEntrySpec>,
    pub hub_sections: Vec<HubSectionSpec>,
    pub settings_sections: Vec<SettingsSectionSpec>,
    pub shortcuts: Vec<ShortcutBinding>,
    pub elements: Vec<ChromeElementSpec>,
    pub accent_blue: RgbaColor,
    pub secure_lock_green: RgbaColor,
    pub pdf_toolbar_bg: RgbaColor,
    pub pdf_canvas_bg: RgbaColor,
}

impl Default for MainPageLayout {
    fn default() -> Self {
        Self::new(ThemeMode::Light)
    }
}

impl MainPageLayout {
    /// Builds the complete 1:1 `MainPage.xaml` layout descriptor for `theme_mode`.
    pub fn new(theme_mode: ThemeMode) -> Self {
        Self {
            theme_mode,
            root_rows: vec![
                GridLength::Auto,
                GridLength::Pixels(metrics::MAIN_TOOLBAR_HEIGHT),
                GridLength::Auto,
                GridLength::Auto,
                GridLength::Auto,
                GridLength::Star(1.0),
                GridLength::Auto,
            ],
            styles: build_xaml_styles(),
            title_bar_buttons: build_title_bar_buttons(),
            toolbar_buttons: build_toolbar_buttons(),
            more_menu_entries: build_more_menu_entries(),
            hub_sections: build_hub_sections(),
            settings_sections: build_settings_sections(),
            shortcuts: build_shortcut_bindings(),
            elements: build_chrome_elements(),
            accent_blue: EDGE_BLUE,
            secure_lock_green: EDGE_SECURE_LOCK_GREEN,
            pdf_toolbar_bg: EDGE_PDF_TOOLBAR_BG,
            pdf_canvas_bg: EDGE_PDF_CANVAS_BG,
        }
    }

    /// Returns the active `EdgePalette` for the current theme mode.
    pub fn palette(&self) -> EdgePalette {
        EdgePalette::resolve(self.theme_mode, false)
    }

    /// Finds a named XAML element descriptor by its `x:Name`.
    pub fn element(&self, name: &str) -> Option<&ChromeElementSpec> {
        self.elements.iter().find(|el| el.name == name)
    }

    /// Finds a `Page.Resources` style descriptor by its `x:Key`.
    pub fn style(&self, key: &str) -> Option<&XamlStyleSpec> {
        self.styles.iter().find(|style| style.key == key)
    }

    /// Matches a keyboard chord against `Dispatcher_AcceleratorKeyActivated` bindings.
    pub fn match_shortcut(
        &self,
        key: &str,
        modifiers: ShortcutModifiers,
        is_pdf_view: bool,
    ) -> Option<&ShortcutBinding> {
        self.shortcuts.iter().find(|binding| {
            (!binding.pdf_only || is_pdf_view)
                && binding.modifiers == modifiers
                && binding.key.eq_ignore_ascii_case(key)
        })
    }

    /// Computes pixel-accurate rectangles for every region of `MainPage.xaml` at
    /// the given viewport dimensions and visibility state.
    pub fn compute_rects(
        &self,
        viewport_width: f64,
        viewport_height: f64,
        state: &LayoutVisibilityState,
    ) -> ChromeRects {
        let w = viewport_width.max(0.0);
        let h = viewport_height.max(0.0);
        let viewport = Rect::new(0.0, 0.0, w, h);

        let caption_w = if state.is_full_screen {
            0.0
        } else {
            state.caption_buttons_width.max(0.0)
        };
        let set_aside_w = if state.is_private_window {
            0.0
        } else {
            metrics::SET_ASIDE_CONTROLS_WIDTH
        };

        // Row 0: TitleBar (40px strip + optional 138px TabPreviewBar).
        let title_strip_h = if state.is_full_screen {
            0.0
        } else {
            metrics::TITLE_BAR_HEIGHT
        };
        let preview_h = if !state.is_full_screen && state.show_tab_previews {
            metrics::TAB_PREVIEW_BAR_HEIGHT
        } else {
            0.0
        };
        let title_bar = Rect::new(0.0, 0.0, w, title_strip_h + preview_h);

        // Exact RebuildTabs() width formula (MainPage.xaml.cs L993-L999).
        let tabs_available_width = (w
            - set_aside_w
            - metrics::TITLE_ACTION_BUTTON_WIDTH
            - metrics::TITLE_ACTION_BUTTON_WIDTH
            - caption_w
            - metrics::TAB_DRAG_RESERVE_WIDTH)
            .max(metrics::TAB_MIN_WIDTH);
        let pinned_w = state.pinned_tab_count as f64 * metrics::PINNED_TAB_WIDTH;
        let regular_available = (tabs_available_width - pinned_w).max(metrics::TAB_MIN_WIDTH);
        let regular_tab_width = (regular_available / state.regular_tab_count.max(1) as f64)
            .clamp(metrics::TAB_MIN_WIDTH, metrics::TAB_MAX_WIDTH);
        let tabs_scroller_w = if state.is_full_screen {
            0.0
        } else {
            tabs_available_width
                .min(pinned_w + regular_tab_width * state.regular_tab_count as f64)
        };

        let set_aside_controls = Rect::new(0.0, 0.0, set_aside_w, title_strip_h);
        let tabs_scroller = Rect::new(set_aside_w, 0.0, tabs_scroller_w, title_strip_h);
        let new_tab_x = tabs_scroller.right();
        let new_tab_button = Rect::new(
            new_tab_x,
            0.0,
            if state.is_full_screen {
                0.0
            } else {
                metrics::TITLE_ACTION_BUTTON_WIDTH
            },
            title_strip_h,
        );
        let preview_toggle_x = new_tab_button.right();
        let tab_preview_toggle_button = Rect::new(
            preview_toggle_x,
            0.0,
            if state.is_full_screen {
                0.0
            } else {
                metrics::TITLE_ACTION_BUTTON_WIDTH
            },
            title_strip_h,
        );
        let drag_x = tab_preview_toggle_button.right();
        let drag_w = (w - caption_w - drag_x).max(0.0);
        let title_bar_drag_region = Rect::new(drag_x, 0.0, drag_w, title_strip_h);
        let caption_buttons = Rect::new((w - caption_w).max(0.0), 0.0, caption_w, title_strip_h);
        let tab_preview_bar = Rect::new(0.0, title_strip_h, w, preview_h);

        let mut y = title_bar.bottom();

        // Row 1: MainToolbar (53px).
        let toolbar_h = if state.is_full_screen {
            0.0
        } else {
            metrics::MAIN_TOOLBAR_HEIGHT
        };
        let main_toolbar = Rect::new(0.0, y, w, toolbar_h);
        let btn_w = metrics::TOOLBAR_BUTTON_WIDTH;
        let back_button = Rect::new(metrics::TOOLBAR_LEADING_PAD, y, btn_w, toolbar_h);
        let forward_button = Rect::new(back_button.right(), y, btn_w, toolbar_h);
        let refresh_button = Rect::new(forward_button.right(), y, btn_w, toolbar_h);
        let home_w = if state.show_home_button { btn_w } else { 0.0 };
        let home_button = Rect::new(refresh_button.right(), y, home_w, toolbar_h);

        // Right-side toolbar buttons (Hub, Web Note, Share, More) with narrow-window adaptive collapse.
        let compact_toolbar = w < 620.0;
        let more_button = Rect::new((w - btn_w).max(0.0), y, btn_w, toolbar_h);
        let share_w = if compact_toolbar { 0.0 } else { btn_w };
        let share_button = Rect::new((more_button.x - share_w).max(0.0), y, share_w, toolbar_h);
        let web_note_w = if compact_toolbar { 0.0 } else { btn_w };
        let web_note_button = Rect::new(
            (share_button.x - web_note_w).max(0.0),
            y,
            web_note_w,
            toolbar_h,
        );
        let hub_w = if w < 460.0 { 0.0 } else { btn_w };
        let hub_button = Rect::new((web_note_button.x - hub_w).max(0.0), y, hub_w, toolbar_h);

        // AddressBarHost: Margin="2,6,8,6" inside column 6.
        let addr_x = home_button.right() + 2.0;
        let addr_w = (hub_button.x - 8.0 - addr_x).max(0.0);
        let addr_h = (toolbar_h - 12.0).max(0.0);
        let address_bar_host = Rect::new(addr_x, y + 6.0, addr_w, addr_h);
        let security_button = Rect::new(
            address_bar_host.x,
            address_bar_host.y,
            metrics::ADDRESS_SECURITY_WIDTH.min(addr_w),
            addr_h,
        );
        let favorite_button = Rect::new(
            (address_bar_host.right() - metrics::ADDRESS_ACTION_WIDTH).max(address_bar_host.x),
            address_bar_host.y,
            metrics::ADDRESS_ACTION_WIDTH.min(addr_w),
            addr_h,
        );
        let reading_view_button = Rect::new(
            (favorite_button.x - metrics::ADDRESS_ACTION_WIDTH).max(security_button.right()),
            address_bar_host.y,
            metrics::ADDRESS_ACTION_WIDTH.min(addr_w),
            addr_h,
        );
        let address_box = Rect::new(
            security_button.right(),
            address_bar_host.y,
            (reading_view_button.x - security_button.right()).max(0.0),
            addr_h,
        );
        let loading_progress = Rect::new(
            0.0,
            (main_toolbar.bottom() - metrics::LOADING_PROGRESS_HEIGHT).max(y),
            w,
            if toolbar_h > 0.0 {
                metrics::LOADING_PROGRESS_HEIGHT
            } else {
                0.0
            },
        );
        y = main_toolbar.bottom();

        // Row 2: FavoritesBar (32px when visible).
        let fav_h = if !state.is_full_screen && state.show_favorites_bar {
            metrics::FAVORITES_BAR_HEIGHT
        } else {
            0.0
        };
        let favorites_bar = Rect::new(0.0, y, w, fav_h);
        y = favorites_bar.bottom();

        // Row 3: FindBar (42px when visible).
        let find_h = if state.show_find_bar {
            metrics::FIND_BAR_HEIGHT
        } else {
            0.0
        };
        let find_bar = Rect::new(0.0, y, w, find_h);
        let find_layout_w = metrics::FIND_BAR_WIDTH.min((w - 20.0).max(0.0));
        let find_bar_layout = Rect::new(
            (w - find_layout_w - 10.0).max(0.0),
            y,
            find_layout_w,
            find_h,
        );
        y = find_bar.bottom();

        // Row 4: Mutually exclusive mode bars (NoteBar, ReadAloudBar, PdfBar).
        let note_h = if state.show_note_bar {
            metrics::NOTE_BAR_HEIGHT
        } else {
            0.0
        };
        let note_bar = Rect::new(0.0, y, w, note_h);

        let read_aloud_h = if state.show_read_aloud_bar && !state.show_note_bar {
            metrics::READ_ALOUD_BAR_HEIGHT
        } else {
            0.0
        };
        let read_aloud_bar = Rect::new(0.0, y, w, read_aloud_h);

        let pdf_h = if state.show_pdf_bar && !state.show_note_bar && !state.show_read_aloud_bar {
            metrics::PDF_BAR_HEIGHT
        } else {
            0.0
        };
        let pdf_bar = Rect::new(0.0, y, w, pdf_h);

        let mode_bar_h = note_h.max(read_aloud_h).max(pdf_h);
        y += mode_bar_h;

        // Row 6: DownloadShelf (pinned at bottom, min 72px when visible).
        let shelf_h = if state.show_download_shelf {
            metrics::DOWNLOAD_SHELF_MIN_HEIGHT
        } else {
            0.0
        };
        let download_shelf = Rect::new(0.0, (h - shelf_h).max(y), w, shelf_h);

        // Row 5: ContentArea (*).
        let content_h = (download_shelf.y - y).max(0.0);
        let content_area = Rect::new(0.0, y, w, content_h);

        let sb_w = if state.show_page_scrollbar && !state.show_pdf_bar && !state.show_note_bar {
            metrics::PAGE_SCROLLBAR_WIDTH
        } else {
            0.0
        };
        let browser_viewport = Rect::new(0.0, y, (w - sb_w).max(0.0), content_h);
        let page_scrollbar = Rect::new(browser_viewport.right(), y, sb_w, content_h);
        let pdf_surface = if state.show_pdf_bar {
            content_area
        } else {
            Rect::ZERO
        };
        let note_surface = if state.show_note_bar {
            content_area
        } else {
            Rect::ZERO
        };
        let status_bubble = Rect::new(
            8.0,
            (content_area.bottom() - 34.0).max(content_area.y),
            620.0_f64.min((w - 16.0).max(0.0)),
            26.0,
        );

        // Popups positioned above the native content surface.
        let omnibox_popup = if state.show_omnibox_popup && state.omnibox_item_count > 0 {
            let popup_h = (state.omnibox_item_count as f64 * metrics::OMNIBOX_ROW_MIN_HEIGHT
                + metrics::OMNIBOX_BOTTOM_PAD)
                .min((h - main_toolbar.bottom()).max(0.0));
            Rect::new(
                address_bar_host.x,
                address_bar_host.bottom(),
                address_bar_host.width,
                popup_h,
            )
        } else {
            Rect::ZERO
        };

        let side_pane = if state.show_side_pane {
            let target_w = if state.side_pane_is_settings || state.hub_expanded {
                metrics::SIDE_PANE_WIDTH
            } else {
                metrics::SIDE_PANE_WIDTH - metrics::HUB_NAV_RAIL_WIDTH
            };
            let pane_w = target_w.min(w);
            let pane_top = main_toolbar.bottom();
            Rect::new(
                (w - pane_w).max(0.0),
                pane_top,
                pane_w,
                (h - pane_top).max(0.0),
            )
        } else {
            Rect::ZERO
        };

        let legacy_support_popup = if state.show_legacy_support {
            let sh = metrics::LEGACY_SUPPORT_MIN_HEIGHT;
            let sy = (download_shelf.y - sh).max(y);
            Rect::new(0.0, sy, w, sh)
        } else {
            Rect::ZERO
        };

        ChromeRects {
            viewport,
            title_bar,
            set_aside_controls,
            tabs_scroller,
            new_tab_button,
            tab_preview_toggle_button,
            title_bar_drag_region,
            caption_buttons,
            tab_preview_bar,
            main_toolbar,
            back_button,
            forward_button,
            refresh_button,
            home_button,
            address_bar_host,
            security_button,
            address_box,
            reading_view_button,
            favorite_button,
            hub_button,
            web_note_button,
            share_button,
            more_button,
            loading_progress,
            favorites_bar,
            find_bar,
            find_bar_layout,
            note_bar,
            read_aloud_bar,
            pdf_bar,
            content_area,
            browser_viewport,
            page_scrollbar,
            pdf_surface,
            note_surface,
            status_bubble,
            download_shelf,
            omnibox_popup,
            side_pane,
            legacy_support_popup,
            tabs_available_width,
            regular_tab_width,
        }
    }
}

fn build_xaml_styles() -> Vec<XamlStyleSpec> {
    vec![
        XamlStyleSpec {
            key: "HubTabStyle".to_string(),
            target_type: "Button".to_string(),
            based_on: Some("ChromeButtonStyle".to_string()),
            font_family: None,
            font_size: Some(20.0),
            width: None,
            min_width: None,
            height: Some(52.0),
            min_height: None,
            padding: Thickness::ZERO,
            margin: Thickness::ZERO,
            border_thickness: Thickness::ZERO,
        },
        XamlStyleSpec {
            key: "LegacyFlyoutPresenterStyle".to_string(),
            target_type: "FlyoutPresenter".to_string(),
            based_on: None,
            font_family: None,
            font_size: None,
            width: None,
            min_width: None,
            height: None,
            min_height: None,
            padding: Thickness::ZERO,
            margin: Thickness::ZERO,
            border_thickness: Thickness::uniform(1.0),
        },
        XamlStyleSpec {
            key: "SettingsNavigationButtonStyle".to_string(),
            target_type: "Button".to_string(),
            based_on: Some("MenuRowStyle".to_string()),
            font_family: None,
            font_size: Some(15.0),
            width: None,
            min_width: None,
            height: None,
            min_height: Some(52.0),
            padding: Thickness::ZERO,
            margin: Thickness::ZERO,
            border_thickness: Thickness::ZERO,
        },
        XamlStyleSpec {
            key: "SettingsSectionHeaderStyle".to_string(),
            target_type: "TextBlock".to_string(),
            based_on: None,
            font_family: Some("Segoe UI Semibold".to_string()),
            font_size: Some(18.0),
            width: None,
            min_width: None,
            height: None,
            min_height: None,
            padding: Thickness::ZERO,
            margin: Thickness::new(0.0, 22.0, 0.0, 8.0),
            border_thickness: Thickness::ZERO,
        },
        XamlStyleSpec {
            key: "SettingsLabelStyle".to_string(),
            target_type: "TextBlock".to_string(),
            based_on: None,
            font_family: None,
            font_size: Some(15.0),
            width: None,
            min_width: None,
            height: None,
            min_height: None,
            padding: Thickness::ZERO,
            margin: Thickness::new(0.0, 9.0, 0.0, 6.0),
            border_thickness: Thickness::ZERO,
        },
        XamlStyleSpec {
            key: "SettingsDescriptionStyle".to_string(),
            target_type: "TextBlock".to_string(),
            based_on: None,
            font_family: None,
            font_size: Some(12.0),
            width: None,
            min_width: None,
            height: None,
            min_height: None,
            padding: Thickness::ZERO,
            margin: Thickness::ZERO,
            border_thickness: Thickness::ZERO,
        },
        XamlStyleSpec {
            key: "PageContextMenuPresenterStyle".to_string(),
            target_type: "MenuFlyoutPresenter".to_string(),
            based_on: None,
            font_family: None,
            font_size: None,
            width: None,
            min_width: Some(260.0),
            height: None,
            min_height: None,
            padding: Thickness::hv(0.0, 5.0),
            margin: Thickness::ZERO,
            border_thickness: Thickness::uniform(1.0),
        },
        XamlStyleSpec {
            key: "PageContextMenuItemStyle".to_string(),
            target_type: "MenuFlyoutItem".to_string(),
            based_on: None,
            font_family: Some("Segoe UI".to_string()),
            font_size: Some(14.0),
            width: None,
            min_width: None,
            height: Some(38.0),
            min_height: None,
            padding: Thickness::hv(16.0, 0.0),
            margin: Thickness::ZERO,
            border_thickness: Thickness::ZERO,
        },
        XamlStyleSpec {
            key: "MoreMenuIconStyle".to_string(),
            target_type: "FontIcon".to_string(),
            based_on: None,
            font_family: Some("Segoe MDL2 Assets".to_string()),
            font_size: Some(16.0),
            width: Some(24.0),
            min_width: None,
            height: None,
            min_height: None,
            padding: Thickness::ZERO,
            margin: Thickness::ZERO,
            border_thickness: Thickness::ZERO,
        },
    ]
}

fn build_title_bar_buttons() -> Vec<CommandButtonSpec> {
    vec![
        CommandButtonSpec {
            id: "ShowSetAsideTabsButton".to_string(),
            region: ChromeRegion::TitleBar,
            handler: "ShowSetAsideTabs_Click".to_string(),
            glyph: None,
            vector_icon: Some(VectorIconSpec {
                viewbox_width: 18.0,
                viewbox_height: 18.0,
                paths: vec![
                    "M4,5 H16 V15 H4 Z".to_string(),
                    "M2,13 L2,3 L14,3".to_string(),
                    "M2,3 L4,5".to_string(),
                ],
            }),
            label: "Tabs you've set aside".to_string(),
            tooltip: "Tabs you've set aside".to_string(),
            automation_name: "Tabs you've set aside".to_string(),
            automation_id: None,
            width: Some(40.0),
            height: Some(40.0),
            font_size: 16.0,
            shortcut_hint: None,
        },
        CommandButtonSpec {
            id: "SetTabsAsideButton".to_string(),
            region: ChromeRegion::TitleBar,
            handler: "SetTabsAside_Click".to_string(),
            glyph: None,
            vector_icon: Some(VectorIconSpec {
                viewbox_width: 18.0,
                viewbox_height: 18.0,
                paths: vec![
                    "M7,3 H16 V15 H7 Z".to_string(),
                    "M1,9 L12,9 M1,9 L5,5 M1,9 L5,13".to_string(),
                ],
            }),
            label: "Set these tabs aside".to_string(),
            tooltip: "Set these tabs aside".to_string(),
            automation_name: "Set these tabs aside".to_string(),
            automation_id: None,
            width: Some(40.0),
            height: Some(40.0),
            font_size: 16.0,
            shortcut_hint: None,
        },
        CommandButtonSpec {
            id: "NewTabButton".to_string(),
            region: ChromeRegion::TitleBar,
            handler: "NewTab_Click".to_string(),
            glyph: Some(glyphs::ADD.to_string()),
            vector_icon: None,
            label: "New tab".to_string(),
            tooltip: "New tab (Ctrl+T)".to_string(),
            automation_name: "New tab".to_string(),
            automation_id: Some("NewTabButton".to_string()),
            width: Some(40.0),
            height: Some(40.0),
            font_size: 17.0,
            shortcut_hint: Some("Ctrl+T".to_string()),
        },
        CommandButtonSpec {
            id: "TabPreviewToggleButton".to_string(),
            region: ChromeRegion::TitleBar,
            handler: "ShowTabs_Click".to_string(),
            glyph: Some(glyphs::CHEVRON_DOWN.to_string()),
            vector_icon: None,
            label: "Show tab previews".to_string(),
            tooltip: "Show tab previews".to_string(),
            automation_name: "Show tab previews".to_string(),
            automation_id: Some("TabPreviewToggleButton".to_string()),
            width: Some(40.0),
            height: Some(40.0),
            font_size: 14.0,
            shortcut_hint: None,
        },
    ]
}

fn build_toolbar_buttons() -> Vec<CommandButtonSpec> {
    vec![
        CommandButtonSpec {
            id: "BackButton".to_string(),
            region: ChromeRegion::MainToolbar,
            handler: "Back_Click".to_string(),
            glyph: Some(glyphs::BACK.to_string()),
            vector_icon: None,
            label: "Back".to_string(),
            tooltip: "Back (Alt+Left)".to_string(),
            automation_name: "Back".to_string(),
            automation_id: Some("BackButton".to_string()),
            width: Some(48.0),
            height: Some(53.0),
            font_size: 16.0,
            shortcut_hint: Some("Alt+Left".to_string()),
        },
        CommandButtonSpec {
            id: "ForwardButton".to_string(),
            region: ChromeRegion::MainToolbar,
            handler: "Forward_Click".to_string(),
            glyph: Some(glyphs::FORWARD.to_string()),
            vector_icon: None,
            label: "Forward".to_string(),
            tooltip: "Forward (Alt+Right)".to_string(),
            automation_name: "Forward".to_string(),
            automation_id: Some("ForwardButton".to_string()),
            width: Some(48.0),
            height: Some(53.0),
            font_size: 16.0,
            shortcut_hint: Some("Alt+Right".to_string()),
        },
        CommandButtonSpec {
            id: "RefreshButton".to_string(),
            region: ChromeRegion::MainToolbar,
            handler: "Refresh_Click".to_string(),
            glyph: Some(glyphs::REFRESH.to_string()),
            vector_icon: None,
            label: "Refresh".to_string(),
            tooltip: "Refresh (Ctrl+R)".to_string(),
            automation_name: "Refresh".to_string(),
            automation_id: Some("RefreshButton".to_string()),
            width: Some(48.0),
            height: Some(53.0),
            font_size: 16.0,
            shortcut_hint: Some("Ctrl+R".to_string()),
        },
        CommandButtonSpec {
            id: "HomeButton".to_string(),
            region: ChromeRegion::MainToolbar,
            handler: "Home_Click".to_string(),
            glyph: Some(glyphs::HOME.to_string()),
            vector_icon: None,
            label: "Home".to_string(),
            tooltip: "Home (Alt+Home)".to_string(),
            automation_name: "Home".to_string(),
            automation_id: Some("HomeButton".to_string()),
            width: Some(48.0),
            height: Some(53.0),
            font_size: 16.0,
            shortcut_hint: Some("Alt+Home".to_string()),
        },
        CommandButtonSpec {
            id: "SecurityButton".to_string(),
            region: ChromeRegion::AddressBar,
            handler: "SecurityFlyout_Opening".to_string(),
            glyph: Some(glyphs::LOCK.to_string()),
            vector_icon: None,
            label: "Site information".to_string(),
            tooltip: "Site information".to_string(),
            automation_name: "Site information".to_string(),
            automation_id: Some("SecurityButton".to_string()),
            width: Some(56.0),
            height: Some(41.0),
            font_size: 17.0,
            shortcut_hint: None,
        },
        CommandButtonSpec {
            id: "ReadingViewButton".to_string(),
            region: ChromeRegion::AddressBar,
            handler: "ReadingView_Click".to_string(),
            glyph: Some(glyphs::READING_VIEW.to_string()),
            vector_icon: None,
            label: "Reading view".to_string(),
            tooltip: "Reading view (Ctrl+Shift+R)".to_string(),
            automation_name: "Reading view".to_string(),
            automation_id: Some("ReadingViewButton".to_string()),
            width: Some(40.0),
            height: Some(41.0),
            font_size: 18.0,
            shortcut_hint: Some("Ctrl+Shift+R".to_string()),
        },
        CommandButtonSpec {
            id: "FavoriteButton".to_string(),
            region: ChromeRegion::AddressBar,
            handler: "FavoriteFlyout_Opening".to_string(),
            glyph: Some(glyphs::FAVORITE_OUTLINE.to_string()),
            vector_icon: None,
            label: "Add to favorites or reading list".to_string(),
            tooltip: "Add to favorites or reading list (Ctrl+D)".to_string(),
            automation_name: "Add to favorites or reading list".to_string(),
            automation_id: Some("FavoriteButton".to_string()),
            width: Some(40.0),
            height: Some(41.0),
            font_size: 21.0,
            shortcut_hint: Some("Ctrl+D".to_string()),
        },
        CommandButtonSpec {
            id: "HubButton".to_string(),
            region: ChromeRegion::MainToolbar,
            handler: "Hub_Click".to_string(),
            glyph: None,
            vector_icon: Some(VectorIconSpec {
                viewbox_width: 22.0,
                viewbox_height: 22.0,
                paths: vec![
                    "M6.5,4.5 L8.2,9.1 L13,9.3 L9.2,12.2 L10.4,17 L6.5,14.3 L2.6,17 L3.8,12.2 L0,9.3 L4.8,9.1 Z"
                        .to_string(),
                    "M13,6 L21,6".to_string(),
                    "M13,11 L21,11".to_string(),
                    "M13,16 L21,16".to_string(),
                ],
            }),
            label: "Hub".to_string(),
            tooltip: "Hub (favorites, reading list, history, downloads)".to_string(),
            automation_name: "Hub".to_string(),
            automation_id: Some("HubButton".to_string()),
            width: Some(48.0),
            height: Some(53.0),
            font_size: 16.0,
            shortcut_hint: None,
        },
        CommandButtonSpec {
            id: "WebNoteButton".to_string(),
            region: ChromeRegion::MainToolbar,
            handler: "WebNote_Click".to_string(),
            glyph: Some(glyphs::EDIT_WEB_NOTE.to_string()),
            vector_icon: None,
            label: "Make a Web Note".to_string(),
            tooltip: "Make a Web Note".to_string(),
            automation_name: "Make a Web Note".to_string(),
            automation_id: Some("WebNoteButton".to_string()),
            width: Some(48.0),
            height: Some(53.0),
            font_size: 16.0,
            shortcut_hint: None,
        },
        CommandButtonSpec {
            id: "ShareButton".to_string(),
            region: ChromeRegion::MainToolbar,
            handler: "Share_Click".to_string(),
            glyph: Some(glyphs::SHARE.to_string()),
            vector_icon: None,
            label: "Share".to_string(),
            tooltip: "Share".to_string(),
            automation_name: "Share".to_string(),
            automation_id: Some("ShareButton".to_string()),
            width: Some(48.0),
            height: Some(53.0),
            font_size: 16.0,
            shortcut_hint: None,
        },
        CommandButtonSpec {
            id: "MoreButton".to_string(),
            region: ChromeRegion::MainToolbar,
            handler: "MoreMenu_Opened".to_string(),
            glyph: Some(glyphs::MORE.to_string()),
            vector_icon: None,
            label: "Settings and more".to_string(),
            tooltip: "Settings and more (Alt+X)".to_string(),
            automation_name: "Settings and more".to_string(),
            automation_id: Some("MoreButton".to_string()),
            width: Some(48.0),
            height: Some(53.0),
            font_size: 16.0,
            shortcut_hint: Some("Alt+X".to_string()),
        },
    ]
}

fn build_more_menu_entries() -> Vec<MoreMenuEntrySpec> {
    vec![
        MoreMenuEntrySpec {
            id: "MoreNewTab".to_string(),
            label: "New tab".to_string(),
            glyph: glyphs::ADD.to_string(),
            shortcut_hint: Some("Ctrl+T".to_string()),
            handler: "NewTab_Click".to_string(),
            has_submenu: false,
            separator_after: false,
        },
        MoreMenuEntrySpec {
            id: "MoreNewWindow".to_string(),
            label: "New window".to_string(),
            glyph: glyphs::NEW_WINDOW.to_string(),
            shortcut_hint: Some("Ctrl+N".to_string()),
            handler: "NewWindow_Click".to_string(),
            has_submenu: false,
            separator_after: false,
        },
        MoreMenuEntrySpec {
            id: "MoreNewInPrivate".to_string(),
            label: "New InPrivate window".to_string(),
            glyph: glyphs::LOCK.to_string(),
            shortcut_hint: Some("Ctrl+Shift+P".to_string()),
            handler: "NewPrivateWindow_Click".to_string(),
            has_submenu: false,
            separator_after: true,
        },
        MoreMenuEntrySpec {
            id: "MoreZoom".to_string(),
            label: "Zoom".to_string(),
            glyph: glyphs::ZOOM.to_string(),
            shortcut_hint: None,
            handler: "ResetZoom_Click".to_string(),
            has_submenu: false,
            separator_after: false,
        },
        MoreMenuEntrySpec {
            id: "MoreFavorites".to_string(),
            label: "Favorites".to_string(),
            glyph: glyphs::FAVORITE_OUTLINE.to_string(),
            shortcut_hint: None,
            handler: "Favorites_Click".to_string(),
            has_submenu: false,
            separator_after: false,
        },
        MoreMenuEntrySpec {
            id: "MoreReadingList".to_string(),
            label: "Reading list".to_string(),
            glyph: glyphs::READING_VIEW.to_string(),
            shortcut_hint: None,
            handler: "ReadingList_Click".to_string(),
            has_submenu: false,
            separator_after: false,
        },
        MoreMenuEntrySpec {
            id: "MoreHistory".to_string(),
            label: "History".to_string(),
            glyph: glyphs::HISTORY.to_string(),
            shortcut_hint: None,
            handler: "History_Click".to_string(),
            has_submenu: false,
            separator_after: false,
        },
        MoreMenuEntrySpec {
            id: "MoreDownloads".to_string(),
            label: "Downloads".to_string(),
            glyph: glyphs::DOWNLOADS.to_string(),
            shortcut_hint: None,
            handler: "Downloads_Click".to_string(),
            has_submenu: false,
            separator_after: true,
        },
        MoreMenuEntrySpec {
            id: "ShowInToolbarMenuButton".to_string(),
            label: "Show in toolbar".to_string(),
            glyph: glyphs::SHOW_IN_TOOLBAR.to_string(),
            shortcut_hint: None,
            handler: "ShowInToolbarFlyout".to_string(),
            has_submenu: true,
            separator_after: false,
        },
        MoreMenuEntrySpec {
            id: "MorePrint".to_string(),
            label: "Print".to_string(),
            glyph: glyphs::PRINT.to_string(),
            shortcut_hint: Some("Ctrl+P".to_string()),
            handler: "Print_Click".to_string(),
            has_submenu: false,
            separator_after: false,
        },
        MoreMenuEntrySpec {
            id: "MoreFind".to_string(),
            label: "Find on page".to_string(),
            glyph: glyphs::SEARCH.to_string(),
            shortcut_hint: Some("Ctrl+F".to_string()),
            handler: "Find_Click".to_string(),
            has_submenu: false,
            separator_after: false,
        },
        MoreMenuEntrySpec {
            id: "MoreReadAloud".to_string(),
            label: "Read aloud".to_string(),
            glyph: glyphs::VOLUME.to_string(),
            shortcut_hint: Some("Ctrl+Shift+G".to_string()),
            handler: "ReadAloud_Click".to_string(),
            has_submenu: false,
            separator_after: false,
        },
        MoreMenuEntrySpec {
            id: "MoreTools".to_string(),
            label: "More tools".to_string(),
            glyph: glyphs::MORE.to_string(),
            shortcut_hint: None,
            handler: "MoreToolsFlyout".to_string(),
            has_submenu: true,
            separator_after: true,
        },
        MoreMenuEntrySpec {
            id: "MoreSettings".to_string(),
            label: "Settings".to_string(),
            glyph: glyphs::SETTINGS.to_string(),
            shortcut_hint: None,
            handler: "Settings_Click".to_string(),
            has_submenu: false,
            separator_after: false,
        },
        MoreMenuEntrySpec {
            id: "MoreHelpFeedback".to_string(),
            label: "Help and feedback".to_string(),
            glyph: glyphs::HELP.to_string(),
            shortcut_hint: None,
            handler: "HelpFeedbackFlyout".to_string(),
            has_submenu: true,
            separator_after: false,
        },
    ]
}

fn build_hub_sections() -> Vec<HubSectionSpec> {
    vec![
        HubSectionSpec {
            id: "favorites".to_string(),
            label: "Favorites".to_string(),
            glyph: glyphs::FAVORITE_OUTLINE.to_string(),
            nav_indicator_name: "HubNavFavoritesIndicator".to_string(),
            compact_indicator_name: "HubFavoritesIndicator".to_string(),
            handler: "Favorites_Click".to_string(),
        },
        HubSectionSpec {
            id: "reading".to_string(),
            label: "Reading list".to_string(),
            glyph: glyphs::READING_VIEW.to_string(),
            nav_indicator_name: "HubNavReadingIndicator".to_string(),
            compact_indicator_name: "HubReadingIndicator".to_string(),
            handler: "ReadingList_Click".to_string(),
        },
        HubSectionSpec {
            id: "books".to_string(),
            label: "Books".to_string(),
            glyph: glyphs::BOOKS.to_string(),
            nav_indicator_name: "HubNavBooksIndicator".to_string(),
            compact_indicator_name: "HubBooksIndicator".to_string(),
            handler: "Books_Click".to_string(),
        },
        HubSectionSpec {
            id: "history".to_string(),
            label: "History".to_string(),
            glyph: glyphs::HISTORY.to_string(),
            nav_indicator_name: "HubNavHistoryIndicator".to_string(),
            compact_indicator_name: "HubHistoryIndicator".to_string(),
            handler: "History_Click".to_string(),
        },
        HubSectionSpec {
            id: "downloads".to_string(),
            label: "Downloads".to_string(),
            glyph: glyphs::DOWNLOADS.to_string(),
            nav_indicator_name: "HubNavDownloadsIndicator".to_string(),
            compact_indicator_name: "HubDownloadsIndicator".to_string(),
            handler: "Downloads_Click".to_string(),
        },
    ]
}

fn build_settings_sections() -> Vec<SettingsSectionSpec> {
    vec![
        SettingsSectionSpec {
            tag: "general".to_string(),
            label: "General".to_string(),
            nav_button_name: "SettingsGeneralNavigation".to_string(),
            indicator_name: "SettingsGeneralIndicator".to_string(),
            panel_name: "SettingsGeneralPanel".to_string(),
        },
        SettingsSectionSpec {
            tag: "privacy".to_string(),
            label: "Privacy & security".to_string(),
            nav_button_name: "SettingsPrivacyNavigation".to_string(),
            indicator_name: "SettingsPrivacyIndicator".to_string(),
            panel_name: "SettingsPrivacyPanel".to_string(),
        },
        SettingsSectionSpec {
            tag: "passwords".to_string(),
            label: "Passwords & autofill".to_string(),
            nav_button_name: "SettingsPasswordsNavigation".to_string(),
            indicator_name: "SettingsPasswordsIndicator".to_string(),
            panel_name: "SettingsPasswordsPanel".to_string(),
        },
        SettingsSectionSpec {
            tag: "advanced".to_string(),
            label: "Advanced".to_string(),
            nav_button_name: "SettingsAdvancedNavigation".to_string(),
            indicator_name: "SettingsAdvancedIndicator".to_string(),
            panel_name: "SettingsAdvancedPanel".to_string(),
        },
    ]
}

fn shortcut(
    id: &str,
    key: &str,
    modifiers: ShortcutModifiers,
    action: &str,
    display_text: &str,
    pdf_only: bool,
) -> ShortcutBinding {
    ShortcutBinding {
        id: id.to_string(),
        key: key.to_string(),
        modifiers,
        action: action.to_string(),
        display_text: display_text.to_string(),
        pdf_only,
    }
}

fn build_shortcut_bindings() -> Vec<ShortcutBinding> {
    vec![
        shortcut("reopen_closed_tab", "T", ShortcutModifiers::CTRL_SHIFT, "ReopenClosedTab", "Ctrl+Shift+T", false),
        shortcut("read_aloud", "G", ShortcutModifiers::CTRL_SHIFT, "ReadAloud", "Ctrl+Shift+G", false),
        shortcut("reading_view", "R", ShortcutModifiers::CTRL_SHIFT, "ReadingView", "Ctrl+Shift+R", false),
        shortcut("new_inprivate_window", "P", ShortcutModifiers::CTRL_SHIFT, "NewPrivateWindow", "Ctrl+Shift+P", false),
        shortcut("clear_browsing_data", "Delete", ShortcutModifiers::CTRL_SHIFT, "ClearData", "Ctrl+Shift+Delete", false),
        shortcut("new_tab", "T", ShortcutModifiers::CTRL, "NewTab", "Ctrl+T", false),
        shortcut("new_window", "N", ShortcutModifiers::CTRL, "NewWindow", "Ctrl+N", false),
        shortcut("open_file", "O", ShortcutModifiers::CTRL, "OpenFile", "Ctrl+O", false),
        shortcut("close_tab_w", "W", ShortcutModifiers::CTRL, "CloseTab", "Ctrl+W", false),
        shortcut("close_tab_f4", "F4", ShortcutModifiers::CTRL, "CloseTab", "Ctrl+F4", false),
        shortcut("focus_address_l", "L", ShortcutModifiers::CTRL, "FocusAddressBar", "Ctrl+L", false),
        shortcut("focus_address_k", "K", ShortcutModifiers::CTRL, "FocusAddressBar", "Ctrl+K", false),
        shortcut("focus_address_e", "E", ShortcutModifiers::CTRL, "FocusAddressBar", "Ctrl+E", false),
        shortcut("focus_address_alt_d", "D", ShortcutModifiers::ALT, "FocusAddressBar", "Alt+D", false),
        shortcut("focus_address_f4", "F4", ShortcutModifiers::NONE, "FocusAddressBar", "F4", false),
        shortcut("refresh_ctrl_r", "R", ShortcutModifiers::CTRL, "Refresh", "Ctrl+R", false),
        shortcut("refresh_f5", "F5", ShortcutModifiers::NONE, "Refresh", "F5", false),
        shortcut("find_on_page", "F", ShortcutModifiers::CTRL, "FindOnPage", "Ctrl+F", false),
        shortcut("find_next_f3", "F3", ShortcutModifiers::NONE, "FindNext", "F3", false),
        shortcut("find_prev_shift_f3", "F3", ShortcutModifiers::SHIFT, "FindPrevious", "Shift+F3", false),
        shortcut("favorite_page", "D", ShortcutModifiers::CTRL, "Favorite", "Ctrl+D", false),
        shortcut("open_history", "H", ShortcutModifiers::CTRL, "OpenHubHistory", "Ctrl+H", false),
        shortcut("open_downloads", "J", ShortcutModifiers::CTRL, "OpenHubDownloads", "Ctrl+J", false),
        shortcut("print_page", "P", ShortcutModifiers::CTRL, "Print", "Ctrl+P", false),
        shortcut("save_page", "S", ShortcutModifiers::CTRL, "SavePage", "Ctrl+S", false),
        shortcut("pdf_fit_width", "Backslash", ShortcutModifiers::CTRL, "PdfFitWidth", "Ctrl+\\", true),
        shortcut("pdf_rotate_ccw", "OpenBracket", ShortcutModifiers::CTRL, "PdfRotateCcw", "Ctrl+[", true),
        shortcut("pdf_rotate_cw", "CloseBracket", ShortcutModifiers::CTRL, "PdfRotateCw", "Ctrl+]", true),
        shortcut("pdf_prev_page", "PageUp", ShortcutModifiers::NONE, "PdfPreviousPage", "PageUp", true),
        shortcut("pdf_next_page", "PageDown", ShortcutModifiers::NONE, "PdfNextPage", "PageDown", true),
        shortcut("zoom_in_plus", "Plus", ShortcutModifiers::CTRL, "ZoomIn", "Ctrl++", false),
        shortcut("zoom_in_add", "Add", ShortcutModifiers::CTRL, "ZoomIn", "Ctrl+Add", false),
        shortcut("zoom_out_minus", "Minus", ShortcutModifiers::CTRL, "ZoomOut", "Ctrl+-", false),
        shortcut("zoom_out_sub", "Subtract", ShortcutModifiers::CTRL, "ZoomOut", "Ctrl+Subtract", false),
        shortcut("zoom_reset", "0", ShortcutModifiers::CTRL, "ResetZoom", "Ctrl+0", false),
        shortcut("tab_1", "1", ShortcutModifiers::CTRL, "ActivateTab1", "Ctrl+1", false),
        shortcut("tab_2", "2", ShortcutModifiers::CTRL, "ActivateTab2", "Ctrl+2", false),
        shortcut("tab_3", "3", ShortcutModifiers::CTRL, "ActivateTab3", "Ctrl+3", false),
        shortcut("tab_4", "4", ShortcutModifiers::CTRL, "ActivateTab4", "Ctrl+4", false),
        shortcut("tab_5", "5", ShortcutModifiers::CTRL, "ActivateTab5", "Ctrl+5", false),
        shortcut("tab_6", "6", ShortcutModifiers::CTRL, "ActivateTab6", "Ctrl+6", false),
        shortcut("tab_7", "7", ShortcutModifiers::CTRL, "ActivateTab7", "Ctrl+7", false),
        shortcut("tab_8", "8", ShortcutModifiers::CTRL, "ActivateTab8", "Ctrl+8", false),
        shortcut("tab_last", "9", ShortcutModifiers::CTRL, "ActivateLastTab", "Ctrl+9", false),
        shortcut("next_tab", "Tab", ShortcutModifiers::CTRL, "CycleNextTab", "Ctrl+Tab", false),
        shortcut("prev_tab", "Tab", ShortcutModifiers::CTRL_SHIFT, "CyclePreviousTab", "Ctrl+Shift+Tab", false),
        shortcut("context_menu_shift_f10", "F10", ShortcutModifiers::SHIFT, "OpenKeyboardPageContextMenu", "Shift+F10", false),
        shortcut("context_menu_app", "Application", ShortcutModifiers::NONE, "OpenKeyboardPageContextMenu", "Menu", false),
        shortcut("back", "Left", ShortcutModifiers::ALT, "Back", "Alt+Left", false),
        shortcut("forward", "Right", ShortcutModifiers::ALT, "Forward", "Alt+Right", false),
        shortcut("home", "Home", ShortcutModifiers::ALT, "Home", "Alt+Home", false),
        shortcut("more_menu", "X", ShortcutModifiers::ALT, "MoreMenu", "Alt+X", false),
        shortcut("full_screen", "F11", ShortcutModifiers::NONE, "ToggleFullScreen", "F11", false),
        shortcut("escape", "Escape", ShortcutModifiers::NONE, "HandleEscape", "Esc", false),
    ]
}

#[allow(clippy::too_many_arguments)]
fn elem(
    name: &str,
    kind: &str,
    region: ChromeRegion,
    visible_by_default: bool,
    width: Option<f64>,
    height: Option<f64>,
    min_height: Option<f64>,
    background_token: Option<&str>,
    border_token: Option<&str>,
    border_thickness: Thickness,
    margin: Thickness,
    padding: Thickness,
) -> ChromeElementSpec {
    ChromeElementSpec {
        name: name.to_string(),
        kind: kind.to_string(),
        region,
        visible_by_default,
        width,
        height,
        min_height,
        background_token: background_token.map(str::to_string),
        border_token: border_token.map(str::to_string),
        border_thickness,
        margin,
        padding,
    }
}

fn build_chrome_elements() -> Vec<ChromeElementSpec> {
    vec![
        elem("LayoutRoot", "Grid", ChromeRegion::ContentArea, true, None, None, None, Some("EdgeElevatedSurfaceBrush"), None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("PrintCanvas", "Canvas", ChromeRegion::ContentArea, true, Some(0.0), Some(0.0), None, None, None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("TitleBar", "Grid", ChromeRegion::TitleBar, true, None, Some(40.0), None, Some("EdgeTitleBarBrush"), None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("SetAsideControls", "StackPanel", ChromeRegion::TitleBar, true, Some(80.0), Some(40.0), None, None, None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("TabsScroller", "ScrollViewer", ChromeRegion::TitleBar, true, None, Some(40.0), None, None, None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("TabsPanel", "StackPanel", ChromeRegion::TitleBar, true, None, Some(40.0), None, None, None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("NewTabButton", "Button", ChromeRegion::TitleBar, true, Some(40.0), Some(40.0), None, None, None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("TabPreviewToggleButton", "Button", ChromeRegion::TitleBar, true, Some(40.0), Some(40.0), None, None, None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("TitleBarDragRegion", "Grid", ChromeRegion::TitleBar, true, None, Some(40.0), None, Some("Transparent"), None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("TabPreviewBar", "Border", ChromeRegion::TabPreviewBar, false, None, Some(138.0), None, Some("EdgePreviewBackgroundBrush"), Some("EdgeBorderBrush"), Thickness::new(0.0, 1.0, 0.0, 1.0), Thickness::ZERO, Thickness::ZERO),
        elem("MainToolbar", "Grid", ChromeRegion::MainToolbar, true, None, Some(53.0), None, Some("EdgeToolbarBrush"), Some("EdgeToolbarDividerBrush"), Thickness::new(0.0, 0.0, 0.0, 1.0), Thickness::ZERO, Thickness::ZERO),
        elem("AddressBarHost", "Grid", ChromeRegion::AddressBar, true, None, None, None, Some("EdgeAddressBackgroundBrush"), Some("EdgeAddressBorderBrush"), Thickness::uniform(1.0), Thickness::new(2.0, 6.0, 8.0, 6.0), Thickness::ZERO),
        elem("SecurityButton", "Button", ChromeRegion::AddressBar, true, Some(56.0), None, None, None, Some("EdgeDividerBrush"), Thickness::new(0.0, 0.0, 1.0, 0.0), Thickness::ZERO, Thickness::ZERO),
        elem("SecurityFlyout", "Flyout", ChromeRegion::AddressBar, false, Some(360.0), None, None, Some("EdgeElevatedSurfaceBrush"), Some("EdgePanelBorderBrush"), Thickness::uniform(1.0), Thickness::ZERO, Thickness::ZERO),
        elem("AddressBox", "TextBox", ChromeRegion::AddressBar, true, None, None, None, Some("Transparent"), None, Thickness::ZERO, Thickness::ZERO, Thickness::new(10.0, 7.0, 4.0, 7.0)),
        elem("ReadingViewButton", "Button", ChromeRegion::AddressBar, true, Some(40.0), None, None, None, None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("FavoriteButton", "Button", ChromeRegion::AddressBar, true, Some(40.0), None, None, None, None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("FavoriteFlyout", "Flyout", ChromeRegion::AddressBar, false, Some(370.0), None, None, Some("EdgeElevatedSurfaceBrush"), Some("EdgePanelBorderBrush"), Thickness::uniform(1.0), Thickness::ZERO, Thickness::ZERO),
        elem("MoreMenu", "Flyout", ChromeRegion::MoreMenu, false, Some(330.0), None, None, Some("EdgeSurfaceBrush"), Some("EdgePanelBorderBrush"), Thickness::uniform(1.0), Thickness::ZERO, Thickness::hv(0.0, 8.0)),
        elem("LoadingProgress", "ProgressBar", ChromeRegion::MainToolbar, false, None, Some(2.0), None, None, None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("FavoritesBar", "Border", ChromeRegion::FavoritesBar, false, None, Some(32.0), None, Some("EdgeSurfaceBrush"), Some("EdgeDividerBrush"), Thickness::new(0.0, 0.0, 0.0, 1.0), Thickness::ZERO, Thickness::ZERO),
        elem("FindBar", "Border", ChromeRegion::FindBar, false, None, Some(42.0), None, Some("EdgeSubtleSurfaceBrush"), Some("EdgeDividerBrush"), Thickness::new(0.0, 0.0, 0.0, 1.0), Thickness::ZERO, Thickness::ZERO),
        elem("FindBarLayout", "Grid", ChromeRegion::FindBar, false, Some(500.0), Some(42.0), None, None, None, Thickness::ZERO, Thickness::new(0.0, 0.0, 10.0, 0.0), Thickness::ZERO),
        elem("NoteBar", "Border", ChromeRegion::NoteBar, false, None, Some(52.0), None, Some("#4A4A4A"), None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("ReadAloudBar", "Border", ChromeRegion::ReadAloudBar, false, None, Some(52.0), None, Some("EdgeSurfaceBrush"), Some("EdgeToolbarDividerBrush"), Thickness::new(0.0, 0.0, 0.0, 1.0), Thickness::ZERO, Thickness::ZERO),
        elem("PdfBar", "Border", ChromeRegion::PdfBar, false, None, Some(52.0), None, Some("#2B2B2B"), Some("#171717"), Thickness::new(0.0, 0.0, 0.0, 1.0), Thickness::ZERO, Thickness::ZERO),
        elem("ContentArea", "Grid", ChromeRegion::ContentArea, true, None, None, None, Some("EdgeElevatedSurfaceBrush"), None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("BrowserSurface", "Grid", ChromeRegion::ContentArea, true, None, None, None, None, None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("BrowserViewport", "Grid", ChromeRegion::ContentArea, true, None, None, None, None, None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("BrowserHost", "Grid", ChromeRegion::ContentArea, true, None, None, None, Some("EdgeElevatedSurfaceBrush"), None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("PageScrollBar", "ScrollBar", ChromeRegion::ContentArea, false, Some(16.0), None, None, Some("ScrollBarTrackFill"), None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("PdfSurface", "Grid", ChromeRegion::ContentArea, false, None, None, None, Some("#555555"), None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("NoteSurface", "Grid", ChromeRegion::ContentArea, false, None, None, None, Some("EdgeElevatedSurfaceBrush"), None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("StatusBubble", "Border", ChromeRegion::ContentArea, false, None, None, None, Some("EdgeStatusBackgroundBrush"), Some("EdgeStatusBorderBrush"), Thickness::uniform(1.0), Thickness::uniform(8.0), Thickness::hv(10.0, 5.0)),
        elem("DownloadShelf", "Border", ChromeRegion::DownloadShelf, false, None, None, Some(72.0), Some("EdgeToolbarBrush"), Some("EdgeDividerBrush"), Thickness::new(0.0, 1.0, 0.0, 0.0), Thickness::ZERO, Thickness::ZERO),
        elem("OmniboxPopup", "Popup", ChromeRegion::OmniboxPopup, false, None, None, None, Some("EdgeElevatedSurfaceBrush"), Some("EdgeDividerBrush"), Thickness::new(0.0, 0.0, 0.0, 1.0), Thickness::ZERO, Thickness::ZERO),
        elem("SidePanePopup", "Popup", ChromeRegion::HubPane, false, Some(562.0), None, None, Some("EdgeSurfaceBrush"), Some("EdgePanelBorderBrush"), Thickness::new(1.0, 0.0, 0.0, 0.0), Thickness::ZERO, Thickness::ZERO),
        elem("HubPanel", "Grid", ChromeRegion::HubPane, true, None, None, None, None, None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("HubNavigationRail", "Border", ChromeRegion::HubPane, true, Some(200.0), None, None, Some("EdgeRailBrush"), Some("EdgeDividerBrush"), Thickness::new(0.0, 0.0, 1.0, 0.0), Thickness::ZERO, Thickness::ZERO),
        elem("SettingsPanel", "Grid", ChromeRegion::SettingsPane, false, None, None, None, Some("EdgeSurfaceBrush"), None, Thickness::ZERO, Thickness::ZERO, Thickness::ZERO),
        elem("SettingsNavigationRail", "Border", ChromeRegion::SettingsPane, true, Some(190.0), None, None, Some("EdgeRailBrush"), Some("EdgeDividerBrush"), Thickness::new(0.0, 0.0, 1.0, 0.0), Thickness::ZERO, Thickness::ZERO),
        elem("LegacySupportPopup", "Popup", ChromeRegion::LegacySupportPopup, false, None, None, Some(80.0), Some("EdgeSupportBackgroundBrush"), Some("#0078D7"), Thickness::uniform(2.0), Thickness::ZERO, Thickness::new(46.0, 0.0, 14.0, 0.0)),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_layout_has_all_xaml_styles_and_sections() {
        let layout = MainPageLayout::new(ThemeMode::Light);
        assert_eq!(layout.styles.len(), 9);
        assert!(layout.style("HubTabStyle").is_some());
        assert!(layout.style("PageContextMenuPresenterStyle").is_some());
        assert_eq!(layout.hub_sections.len(), 5);
        assert_eq!(layout.settings_sections.len(), 4);
        assert_eq!(layout.title_bar_buttons.len(), 4);
        assert_eq!(layout.toolbar_buttons.len(), 11);
        assert_eq!(layout.more_menu_entries.len(), 15);
        assert!(layout.element("TitleBar").is_some());
        assert!(layout.element("MainToolbar").is_some());
        assert!(layout.element("SidePanePopup").is_some());
        assert!(layout.element("LegacySupportPopup").is_some());
    }

    #[test]
    fn chrome_rects_standard_desktop_viewport_match_xaml_metrics() {
        let layout = MainPageLayout::new(ThemeMode::Light);
        let state = LayoutVisibilityState {
            regular_tab_count: 3,
            show_favorites_bar: true,
            show_find_bar: true,
            show_download_shelf: true,
            show_page_scrollbar: true,
            ..Default::default()
        };
        let rects = layout.compute_rects(1280.0, 720.0, &state);
        assert_eq!(rects.title_bar, Rect::new(0.0, 0.0, 1280.0, 40.0));
        assert_eq!(rects.set_aside_controls, Rect::new(0.0, 0.0, 80.0, 40.0));
        assert_eq!(rects.main_toolbar, Rect::new(0.0, 40.0, 1280.0, 53.0));
        assert_eq!(rects.favorites_bar, Rect::new(0.0, 93.0, 1280.0, 32.0));
        assert_eq!(rects.find_bar, Rect::new(0.0, 125.0, 1280.0, 42.0));
        assert_eq!(rects.download_shelf, Rect::new(0.0, 648.0, 1280.0, 72.0));
        assert_eq!(rects.content_area, Rect::new(0.0, 167.0, 1280.0, 481.0));
        assert_eq!(rects.browser_viewport, Rect::new(0.0, 167.0, 1264.0, 481.0));
        assert_eq!(rects.page_scrollbar, Rect::new(1264.0, 167.0, 16.0, 481.0));
        assert_eq!(rects.regular_tab_width, 252.0);
        assert!(rects.address_box.width > 400.0);
    }

    #[test]
    fn chrome_rects_inprivate_and_tab_previews_hide_set_aside_and_expand_title_bar() {
        let layout = MainPageLayout::new(ThemeMode::Dark);
        let state = LayoutVisibilityState {
            is_private_window: true,
            show_tab_previews: true,
            pinned_tab_count: 2,
            regular_tab_count: 4,
            ..Default::default()
        };
        let rects = layout.compute_rects(1024.0, 768.0, &state);
        assert_eq!(rects.set_aside_controls.width, 0.0);
        assert_eq!(rects.title_bar.height, 40.0 + 138.0);
        assert_eq!(rects.tab_preview_bar, Rect::new(0.0, 40.0, 1024.0, 138.0));
        assert_eq!(rects.main_toolbar.y, 178.0);
    }

    #[test]
    fn chrome_rects_fullscreen_collapses_title_and_toolbar() {
        let layout = MainPageLayout::new(ThemeMode::Light);
        let state = LayoutVisibilityState {
            is_full_screen: true,
            ..Default::default()
        };
        let rects = layout.compute_rects(1920.0, 1080.0, &state);
        assert_eq!(rects.title_bar.height, 0.0);
        assert_eq!(rects.main_toolbar.height, 0.0);
        assert_eq!(rects.content_area, Rect::new(0.0, 0.0, 1920.0, 1080.0));
    }

    #[test]
    fn chrome_rects_popups_and_side_pane_position_accurately() {
        let layout = MainPageLayout::new(ThemeMode::Light);
        let state = LayoutVisibilityState {
            show_omnibox_popup: true,
            omnibox_item_count: 5,
            show_side_pane: true,
            hub_expanded: true,
            show_legacy_support: true,
            ..Default::default()
        };
        let rects = layout.compute_rects(1200.0, 800.0, &state);
        assert_eq!(rects.omnibox_popup.x, rects.address_bar_host.x);
        assert_eq!(rects.omnibox_popup.y, rects.address_bar_host.bottom());
        assert_eq!(rects.omnibox_popup.width, rects.address_bar_host.width);
        assert_eq!(rects.omnibox_popup.height, 5.0 * 32.0 + 8.0);
        assert_eq!(rects.side_pane, Rect::new(1200.0 - 562.0, 93.0, 562.0, 707.0));
        assert_eq!(rects.legacy_support_popup, Rect::new(0.0, 720.0, 1200.0, 80.0));
    }

    #[test]
    fn shortcut_matching_respects_modifiers_and_pdf_scope() {
        let layout = MainPageLayout::new(ThemeMode::Light);
        let find = layout
            .match_shortcut("F", ShortcutModifiers::CTRL, false)
            .expect("Ctrl+F must match");
        assert_eq!(find.action, "FindOnPage");

        let reopen = layout
            .match_shortcut("T", ShortcutModifiers::CTRL_SHIFT, false)
            .expect("Ctrl+Shift+T must match");
        assert_eq!(reopen.action, "ReopenClosedTab");

        assert!(
            layout
                .match_shortcut("CloseBracket", ShortcutModifiers::CTRL, false)
                .is_none()
        );
        let pdf_rot = layout
            .match_shortcut("CloseBracket", ShortcutModifiers::CTRL, true)
            .expect("Ctrl+] must match in PDF view");
        assert_eq!(pdf_rot.action, "PdfRotateCw");
    }

    #[test]
    fn serde_roundtrip_layout_and_rects() {
        let layout = MainPageLayout::new(ThemeMode::Dark);
        let json = serde_json::to_string(&layout).expect("serialize layout");
        let parsed: MainPageLayout = serde_json::from_str(&json).expect("deserialize layout");
        assert_eq!(layout, parsed);

        let rects = layout.compute_rects(1024.0, 768.0, &LayoutVisibilityState::default());
        let rects_json = serde_json::to_string(&rects).expect("serialize rects");
        let rects_parsed: ChromeRects =
            serde_json::from_str(&rects_json).expect("deserialize rects");
        assert_eq!(rects, rects_parsed);
    }
}
