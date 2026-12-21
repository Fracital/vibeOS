#![forbid(unsafe_code)]

//! Internet Explorer IDA Pro (`iexplore.exe`) + NT 5.1 (`browseui` / `shdocvw`)
//! exact 1:1 draw calls, UI geometry, RGBA32 chrome + document renderer, and hit-testing
//! across all Windows IE eras:
//! - IE 4.01 Classic (Win95 / NT4)
//! - IE 5.01 Classic (Win98 / Win2K)
//! - IE 5.5 Classic (WinME / Win2K)
//! - IE 6.0 Luna (WinXP)
//! - IE 7.0 Aero Glass (Vista / Win7)
//! - IE 8.0 Aero Glass (Win7, matches live IDA `iexplore.exe`)
//! - IE 9.0 / IE 11 Aero Glass (Win7 unified single-row nav + tabs)
//! - IE 11 Flat (Win8.1 / Win10)

extern crate alloc;

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Live IDA Pro Ground Truth Constants (win7/pe/iexplore.exe)
// ============================================================================

/// SHA-256 of `/home/dev/.cache/vibebox/rsrc/win7/pe/iexplore.exe`.
pub const IEXPLORE_SHA256: &str =
    "04c66a2139e7e531da18bb4f240798b1b69c2b240c39ba9ff102e5a9ef8a79ba";

/// PE image base of `iexplore.exe` (x86 32-bit).
pub const IEXPLORE_IMAGEBASE: u32 = 0x0040_0000;

/// Key IDA Pro function virtual addresses extracted from `iexplore.exe`.
pub const VA_WWINMAIN: u32 = 0x0040_12A3;
pub const VA_GET_APP_ID_FOR_IE: u32 = 0x0040_18D3;
pub const VA_THIS_IS_A_TAB_PROCESS: u32 = 0x0040_194B;
pub const VA_IS_NEW_TAB_SWITCH_HANDLED: u32 = 0x0040_19D9;
pub const VA_IE_SET_PROCESS_DPI_AWARE: u32 = 0x0040_1B20;
pub const VA_GET_ARGUMENTS: u32 = 0x0040_1E8B;
pub const VA_LCIE_START_AS_TAB_PROCESS: u32 = 0x0040_2D16;
pub const VA_LCIE_UNIFIED_FRAME: u32 = 0x0040_2D33;
pub const VA_IS_RIGHT_OS_VER: u32 = 0x0040_2D81;
pub const VA_LCIE_START_AS_FRAME: u32 = 0x0040_2FB5;
pub const VA_SEND_NEW_TAB_MESSAGE: u32 = 0x0040_708A;
pub const VA_LAUNCH_LORIE_MODE_IE: u32 = 0x0040_7147;
pub const VA_LAUNCH_STANDARD_MODE_IE: u32 = 0x0040_77C5;
pub const VA_IURL_QUALIFY_WITH_CONTEXT: u32 = 0x0040_97AB;
pub const VA_URL_SUBSTITUTION: u32 = 0x0040_9D4B;

/// `SendNewTabMessage` (`0x40708a`) sends `Msg = 0x80DA` with `SMTO_ABORTIFHUNG (2)` and `400ms` timeout.
pub const WM_IE_NEW_TAB: u32 = 0x80DA;
pub const IE_NEW_TAB_TIMEOUT_MS: u32 = 0x190; // 400 ms
pub const IE_FRAME_WINDOW_CLASS: &str = "IEFrame";
pub const IE_APP_USER_MODEL_ID: &str = "Microsoft.InternetExplorer.Default";

// ============================================================================
// NT 5.1 Source Constants (shell/browseui & shell/shdocvw)
// ============================================================================

/// `browseui/brand.cpp`: exact throbber brand heights and animation timer constants.
pub const BRANDHEIGHT_WEBLARGE: i32 = 38;
pub const BRANDHEIGHT_WEBSMALL: i32 = 26;
pub const BRANDHEIGHT_WEBMICRO: i32 = 22;
pub const THROBBER_ANIMATION_TIMER_ID: u32 = 5678;
pub const THROBBER_ANIMATION_PERIOD_MS: u32 = 30;
pub const THROBBER_ANIMATION_PERIOD_FAST_MS: u32 = 15;

/// `browseui/itbar.cpp`: exact toolbar bitmap and separator sizes.
pub const TB_SMBMP_CX: i32 = 16;
pub const TB_BMP_CX_CLASSIC: i32 = 20;
pub const TB_BMP_CX_ALPHABITMAP: i32 = 24;
pub const TB_CX_SEPARATOR: i32 = 6;

/// `browseui/shbrows2.h`: exact Explorer Bar (Favorites panel) default widths.
pub const INFOBAR_WIDTH_CLASSIC: i32 = 204;
pub const INFOBAR_WIDTH_XP: i32 = 277;
pub const COMMBAR_HEIGHT: i32 = 100;

/// `shdocvw/dochost.cpp` + `priv.h`: exact 6-pane status bar metrics.
pub const STATUS_PANES: usize = 6;
pub const STATUS_PROGRESS_WIDTH: i32 = 100;
pub const STATUS_ICON_PANE_WIDTH: i32 = 24; // SM_CXSMICON(16) + SM_CXEDGE(2) * 4
pub const ZONES_PANE_MIN_WIDTH: i32 = 70;
pub const ZONES_PANE_DEFAULT_WIDTH: i32 = 152;
pub const STATUS_ZOOM_PANE_WIDTH: i32 = 54;
pub const LINKS_BAR_CHEVRON_WIDTH: i32 = 62;

/// Authentic NT 5.1 IE error page resource URL (`shdoclc.dll`).
pub const DNS_ERROR_URL: &str = "res://shdoclc.dll/dnserror.htm";
pub const DNS_ERROR_TITLE: &str = "Cannot find server - Microsoft Internet Explorer";
pub const DNS_ERROR_HEADING: &str = "The page cannot be displayed";

/// Default window viewport for golden draw scenes.
pub const DEFAULT_VIEWPORT_W: i32 = 1024;
pub const DEFAULT_VIEWPORT_H: i32 = 768;

// ============================================================================
// Editions & Interactive States
// ============================================================================

/// Every Internet Explorer era across Windows 95 through Windows 10.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IeEdition {
    Ie4Classic,
    Ie5Classic,
    Ie55Classic,
    Ie6XpLuna,
    Ie7Aero,
    Ie8Aero,
    Ie9Aero,
    Ie11Flat,
}

impl IeEdition {
    pub const ALL: [IeEdition; 8] = [
        IeEdition::Ie4Classic,
        IeEdition::Ie5Classic,
        IeEdition::Ie55Classic,
        IeEdition::Ie6XpLuna,
        IeEdition::Ie7Aero,
        IeEdition::Ie8Aero,
        IeEdition::Ie9Aero,
        IeEdition::Ie11Flat,
    ];

    pub const fn slug(self) -> &'static str {
        match self {
            IeEdition::Ie4Classic => "ie4_classic",
            IeEdition::Ie5Classic => "ie5_classic",
            IeEdition::Ie55Classic => "ie55_classic",
            IeEdition::Ie6XpLuna => "ie6_xp_luna",
            IeEdition::Ie7Aero => "ie7_win7_aero",
            IeEdition::Ie8Aero => "ie8_win7_aero",
            IeEdition::Ie9Aero => "ie9_win7_aero",
            IeEdition::Ie11Flat => "ie11_win81_win10_flat",
        }
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            IeEdition::Ie4Classic => "Internet Explorer 4.01 (Win95/NT4 Classic)",
            IeEdition::Ie5Classic => "Internet Explorer 5.01 (Win98/Win2K Classic)",
            IeEdition::Ie55Classic => "Internet Explorer 5.5 (WinME/Win2K Classic)",
            IeEdition::Ie6XpLuna => "Internet Explorer 6.0 (Windows XP Luna)",
            IeEdition::Ie7Aero => "Internet Explorer 7.0 (Windows Vista/7 Aero Glass)",
            IeEdition::Ie8Aero => "Internet Explorer 8.0 (Windows 7 Aero Glass)",
            IeEdition::Ie9Aero => "Internet Explorer 9.0 (Windows 7 Aero Glass)",
            IeEdition::Ie11Flat => "Internet Explorer 11 (Windows 8.1/10 Flat)",
        }
    }

    pub const fn window_title(self) -> &'static str {
        match self {
            IeEdition::Ie4Classic | IeEdition::Ie5Classic | IeEdition::Ie55Classic | IeEdition::Ie6XpLuna => {
                "Welcome to MSN.com - Microsoft Internet Explorer"
            }
            IeEdition::Ie7Aero | IeEdition::Ie8Aero | IeEdition::Ie9Aero => {
                "MSN.com - Windows Internet Explorer"
            }
            IeEdition::Ie11Flat => "MSN.com - Internet Explorer",
        }
    }

    pub const fn has_tabs(self) -> bool {
        matches!(
            self,
            IeEdition::Ie7Aero | IeEdition::Ie8Aero | IeEdition::Ie9Aero | IeEdition::Ie11Flat
        )
    }

    pub const fn is_unified_nav_tab_row(self) -> bool {
        matches!(self, IeEdition::Ie9Aero | IeEdition::Ie11Flat)
    }

    pub const fn uses_aero_glass(self) -> bool {
        matches!(
            self,
            IeEdition::Ie7Aero | IeEdition::Ie8Aero | IeEdition::Ie9Aero
        )
    }

    pub const fn uses_uxtheme(self) -> bool {
        matches!(
            self,
            IeEdition::Ie6XpLuna
                | IeEdition::Ie7Aero
                | IeEdition::Ie8Aero
                | IeEdition::Ie9Aero
        )
    }

    pub const fn is_classic(self) -> bool {
        matches!(
            self,
            IeEdition::Ie4Classic | IeEdition::Ie5Classic | IeEdition::Ie55Classic
        )
    }

    pub const fn has_menu_bar_by_default(self) -> bool {
        matches!(
            self,
            IeEdition::Ie4Classic
                | IeEdition::Ie5Classic
                | IeEdition::Ie55Classic
                | IeEdition::Ie6XpLuna
        )
    }

    pub const fn has_throbber(self) -> bool {
        matches!(
            self,
            IeEdition::Ie4Classic
                | IeEdition::Ie5Classic
                | IeEdition::Ie55Classic
                | IeEdition::Ie6XpLuna
        )
    }

    pub const fn has_go_button(self) -> bool {
        matches!(
            self,
            IeEdition::Ie5Classic | IeEdition::Ie55Classic | IeEdition::Ie6XpLuna
        )
    }

    pub const fn has_separate_search_box(self) -> bool {
        matches!(self, IeEdition::Ie7Aero | IeEdition::Ie8Aero)
    }

    pub const fn has_inline_find_bar(self) -> bool {
        matches!(
            self,
            IeEdition::Ie7Aero | IeEdition::Ie8Aero | IeEdition::Ie9Aero | IeEdition::Ie11Flat
        )
    }
}

/// Interactive UI states captured for every IE edition.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IeUiState {
    Idle,
    HoverBackForward,
    AddressBarFocusedDropdown,
    PageLoading,
    MultiTabHoverNewTab,
    FavoritesPanelOpen,
    ContextMenuOpen,
    FindBarOpen,
}

impl IeUiState {
    pub const ALL: [IeUiState; 8] = [
        IeUiState::Idle,
        IeUiState::HoverBackForward,
        IeUiState::AddressBarFocusedDropdown,
        IeUiState::PageLoading,
        IeUiState::MultiTabHoverNewTab,
        IeUiState::FavoritesPanelOpen,
        IeUiState::ContextMenuOpen,
        IeUiState::FindBarOpen,
    ];

    pub const fn slug(self) -> &'static str {
        match self {
            IeUiState::Idle => "idle",
            IeUiState::HoverBackForward => "hover_back_forward",
            IeUiState::AddressBarFocusedDropdown => "address_bar_focused_dropdown",
            IeUiState::PageLoading => "page_loading",
            IeUiState::MultiTabHoverNewTab => "multi_tab_hover_new_tab",
            IeUiState::FavoritesPanelOpen => "favorites_panel_open",
            IeUiState::ContextMenuOpen => "context_menu_open",
            IeUiState::FindBarOpen => "find_bar_open",
        }
    }
}

// ============================================================================
// Geometry & Per-Era Chrome Metrics
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct IeRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl IeRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn xywh(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        }
    }

    pub const fn width(self) -> i32 {
        self.right - self.left
    }

    pub const fn height(self) -> i32 {
        self.bottom - self.top
    }

    pub const fn contains(self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    pub const fn center(self) -> (i32, i32) {
        ((self.left + self.right) / 2, (self.top + self.bottom) / 2)
    }

    pub const fn is_empty(self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }
}

/// Exact per-era chrome metrics and palette colors (0xAARRGGBB).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IeChromeMetrics {
    pub border_px: i32,
    pub caption_height_px: i32,
    pub menu_bar_height_px: i32,
    pub toolbar_height_px: i32,
    pub address_bar_height_px: i32,
    pub tab_bar_height_px: i32,
    pub status_bar_height_px: i32,
    pub throbber_size_px: i32,
    pub toolbar_icon_px: i32,
    pub favorites_panel_width_px: i32,
    pub find_bar_height_px: i32,
    pub ui_font: &'static str,
    pub ui_font_pt: u8,
    pub caption_bg: u32,
    pub caption_bg_end: u32,
    pub caption_fg: u32,
    pub chrome_bg: u32,
    pub chrome_border: u32,
    pub button_hover_bg: u32,
    pub button_hover_border: u32,
    pub address_bg: u32,
    pub address_border: u32,
    pub address_focus_border: u32,
    pub tab_active_bg: u32,
    pub tab_inactive_bg: u32,
    pub tab_hover_bg: u32,
    pub progress_fill: u32,
    pub accent_color: u32,
    pub aero_glass_tint: u32,
}

impl IeChromeMetrics {
    pub const fn for_edition(edition: IeEdition) -> Self {
        match edition {
            IeEdition::Ie4Classic => Self {
                border_px: 4,
                caption_height_px: 19,
                menu_bar_height_px: 20,
                toolbar_height_px: 42,
                address_bar_height_px: 24,
                tab_bar_height_px: 0,
                status_bar_height_px: 20,
                throbber_size_px: BRANDHEIGHT_WEBLARGE,
                toolbar_icon_px: TB_BMP_CX_CLASSIC,
                favorites_panel_width_px: INFOBAR_WIDTH_CLASSIC,
                find_bar_height_px: 0,
                ui_font: "MS Sans Serif",
                ui_font_pt: 8,
                caption_bg: 0xFF00_0080,
                caption_bg_end: 0xFF00_0080,
                caption_fg: 0xFFFF_FFFF,
                chrome_bg: 0xFFC0_C0C0,
                chrome_border: 0xFF80_8080,
                button_hover_bg: 0xFFD4_D0C8,
                button_hover_border: 0xFFFF_FFFF,
                address_bg: 0xFFFF_FFFF,
                address_border: 0xFF80_8080,
                address_focus_border: 0xFF00_0080,
                tab_active_bg: 0xFFC0_C0C0,
                tab_inactive_bg: 0xFFB0_B0B0,
                tab_hover_bg: 0xFFD4_D0C8,
                progress_fill: 0xFF00_0080,
                accent_color: 0xFF00_0080,
                aero_glass_tint: 0x0000_0000,
            },
            IeEdition::Ie5Classic => Self {
                border_px: 4,
                caption_height_px: 19,
                menu_bar_height_px: 20,
                toolbar_height_px: 42,
                address_bar_height_px: 24,
                tab_bar_height_px: 0,
                status_bar_height_px: 20,
                throbber_size_px: BRANDHEIGHT_WEBLARGE,
                toolbar_icon_px: TB_BMP_CX_CLASSIC,
                favorites_panel_width_px: INFOBAR_WIDTH_CLASSIC,
                find_bar_height_px: 0,
                ui_font: "Tahoma",
                ui_font_pt: 8,
                caption_bg: 0xFF0A_246A,
                caption_bg_end: 0xFFA6_CAF0,
                caption_fg: 0xFFFF_FFFF,
                chrome_bg: 0xFFD4_D0C8,
                chrome_border: 0xFF80_8080,
                button_hover_bg: 0xFFE2_DFD8,
                button_hover_border: 0xFFFF_FFFF,
                address_bg: 0xFFFF_FFFF,
                address_border: 0xFF80_8080,
                address_focus_border: 0xFF0A_246A,
                tab_active_bg: 0xFFD4_D0C8,
                tab_inactive_bg: 0xFFC4_C0B8,
                tab_hover_bg: 0xFFE2_DFD8,
                progress_fill: 0xFF0A_246A,
                accent_color: 0xFF0A_246A,
                aero_glass_tint: 0x0000_0000,
            },
            IeEdition::Ie55Classic => Self {
                border_px: 4,
                caption_height_px: 19,
                menu_bar_height_px: 20,
                toolbar_height_px: 40,
                address_bar_height_px: 24,
                tab_bar_height_px: 0,
                status_bar_height_px: 20,
                throbber_size_px: BRANDHEIGHT_WEBLARGE,
                toolbar_icon_px: TB_BMP_CX_CLASSIC,
                favorites_panel_width_px: INFOBAR_WIDTH_CLASSIC,
                find_bar_height_px: 0,
                ui_font: "Tahoma",
                ui_font_pt: 8,
                caption_bg: 0xFF0A_246A,
                caption_bg_end: 0xFFA6_CAF0,
                caption_fg: 0xFFFF_FFFF,
                chrome_bg: 0xFFD4_D0C8,
                chrome_border: 0xFF80_8080,
                button_hover_bg: 0xFFE6_E3DC,
                button_hover_border: 0xFFFF_FFFF,
                address_bg: 0xFFFF_FFFF,
                address_border: 0xFF80_8080,
                address_focus_border: 0xFF0A_246A,
                tab_active_bg: 0xFFD4_D0C8,
                tab_inactive_bg: 0xFFC4_C0B8,
                tab_hover_bg: 0xFFE6_E3DC,
                progress_fill: 0xFF0A_246A,
                accent_color: 0xFF0A_246A,
                aero_glass_tint: 0x0000_0000,
            },
            IeEdition::Ie6XpLuna => Self {
                border_px: 4,
                caption_height_px: 30,
                menu_bar_height_px: 20,
                toolbar_height_px: 42,
                address_bar_height_px: 24,
                tab_bar_height_px: 0,
                status_bar_height_px: 22,
                throbber_size_px: BRANDHEIGHT_WEBLARGE,
                toolbar_icon_px: TB_BMP_CX_ALPHABITMAP,
                favorites_panel_width_px: INFOBAR_WIDTH_XP,
                find_bar_height_px: 0,
                ui_font: "Tahoma",
                ui_font_pt: 8,
                caption_bg: 0xFF00_54E3,
                caption_bg_end: 0xFF3D_95FF,
                caption_fg: 0xFFFF_FFFF,
                chrome_bg: 0xFFEC_E9D8,
                chrome_border: 0xFFAC_A899,
                button_hover_bg: 0xFFF7_F5EC,
                button_hover_border: 0xFF31_6AC5,
                address_bg: 0xFFFF_FFFF,
                address_border: 0xFF7F_9DB9,
                address_focus_border: 0xFF31_6AC5,
                tab_active_bg: 0xFFEC_E9D8,
                tab_inactive_bg: 0xFFDC_D8C8,
                tab_hover_bg: 0xFFF7_F5EC,
                progress_fill: 0xFF28_B428,
                accent_color: 0xFF00_54E3,
                aero_glass_tint: 0x0000_0000,
            },
            IeEdition::Ie7Aero => Self {
                border_px: 8,
                caption_height_px: 29,
                menu_bar_height_px: 0,
                toolbar_height_px: 34,
                address_bar_height_px: 24,
                tab_bar_height_px: 26,
                status_bar_height_px: 22,
                throbber_size_px: 0,
                toolbar_icon_px: 16,
                favorites_panel_width_px: 280,
                find_bar_height_px: 28,
                ui_font: "Segoe UI",
                ui_font_pt: 9,
                caption_bg: 0xFF6B_9DD4,
                caption_bg_end: 0xFFA4_C8EE,
                caption_fg: 0xFF00_0000,
                chrome_bg: 0xFFE8_F0F8,
                chrome_border: 0xFF9E_B2C8,
                button_hover_bg: 0xFFD9_ECFF,
                button_hover_border: 0xFF3C_7FB1,
                address_bg: 0xFFFF_FFFF,
                address_border: 0xFF7A_96B4,
                address_focus_border: 0xFF33_99FF,
                tab_active_bg: 0xFFFF_FFFF,
                tab_inactive_bg: 0xFFD6_E4F2,
                tab_hover_bg: 0xFFEE_F6FF,
                progress_fill: 0xFF2E_B82E,
                accent_color: 0xFF33_99FF,
                aero_glass_tint: 0x6B74_B8FC,
            },
            IeEdition::Ie8Aero => Self {
                border_px: 8,
                caption_height_px: 29,
                menu_bar_height_px: 0,
                toolbar_height_px: 34,
                address_bar_height_px: 24,
                tab_bar_height_px: 26,
                status_bar_height_px: 22,
                throbber_size_px: 0,
                toolbar_icon_px: 16,
                favorites_panel_width_px: 280,
                find_bar_height_px: 28,
                ui_font: "Segoe UI",
                ui_font_pt: 9,
                caption_bg: 0xFF6B_9DD4,
                caption_bg_end: 0xFFA4_C8EE,
                caption_fg: 0xFF00_0000,
                chrome_bg: 0xFFE9_F1FA,
                chrome_border: 0xFF96_AEC8,
                button_hover_bg: 0xFFD6_EAFF,
                button_hover_border: 0xFF3C_7FB1,
                address_bg: 0xFFFF_FFFF,
                address_border: 0xFF78_96B4,
                address_focus_border: 0xFF28_88E8,
                tab_active_bg: 0xFFFF_FFFF,
                tab_inactive_bg: 0xFFD4_E3F3,
                tab_hover_bg: 0xFFEC_F5FF,
                progress_fill: 0xFF2E_B82E,
                accent_color: 0xFF28_88E8,
                aero_glass_tint: 0x6B74_B8FC,
            },
            IeEdition::Ie9Aero => Self {
                border_px: 8,
                caption_height_px: 29,
                menu_bar_height_px: 0,
                toolbar_height_px: 36,
                address_bar_height_px: 24,
                tab_bar_height_px: 28,
                status_bar_height_px: 22,
                throbber_size_px: 0,
                toolbar_icon_px: 16,
                favorites_panel_width_px: 280,
                find_bar_height_px: 30,
                ui_font: "Segoe UI",
                ui_font_pt: 9,
                caption_bg: 0xFF6B_9DD4,
                caption_bg_end: 0xFFA4_C8EE,
                caption_fg: 0xFF00_0000,
                chrome_bg: 0xFFE6_F0FA,
                chrome_border: 0xFF8C_A8C6,
                button_hover_bg: 0xFFD4_E9FF,
                button_hover_border: 0xFF33_77B5,
                address_bg: 0xF2FF_FFFF,
                address_border: 0xFF7A_98B6,
                address_focus_border: 0xFF1F_7EDB,
                tab_active_bg: 0xFFFF_FFFF,
                tab_inactive_bg: 0xCCCF_E0F2,
                tab_hover_bg: 0xF0E8_F4FF,
                progress_fill: 0xFF2E_B82E,
                accent_color: 0xFF1F_7EDB,
                aero_glass_tint: 0x6B74_B8FC,
            },
            IeEdition::Ie11Flat => Self {
                border_px: 1,
                caption_height_px: 30,
                menu_bar_height_px: 0,
                toolbar_height_px: 34,
                address_bar_height_px: 24,
                tab_bar_height_px: 28,
                status_bar_height_px: 22,
                throbber_size_px: 0,
                toolbar_icon_px: 16,
                favorites_panel_width_px: 280,
                find_bar_height_px: 30,
                ui_font: "Segoe UI",
                ui_font_pt: 9,
                caption_bg: 0xFFE8_ECEF,
                caption_bg_end: 0xFFE8_ECEF,
                caption_fg: 0xFF11_1111,
                chrome_bg: 0xFFF2_F4F7,
                chrome_border: 0xFFCC_D1D9,
                button_hover_bg: 0xFFDCE_6F2,
                button_hover_border: 0xFF00_78D7,
                address_bg: 0xFFFF_FFFF,
                address_border: 0xFFB8_C0CC,
                address_focus_border: 0xFF00_78D7,
                tab_active_bg: 0xFFFF_FFFF,
                tab_inactive_bg: 0xFFE1_E5EA,
                tab_hover_bg: 0xFFED_F1F6,
                progress_fill: 0xFF00_78D7,
                accent_color: 0xFF00_78D7,
                aero_glass_tint: 0x0000_0000,
            },
        }
    }
}

/// A named interactive toolbar button or menu item with exact bounding box.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IeButtonBox {
    pub id: &'static str,
    pub label: &'static str,
    pub rect: IeRect,
}

/// A tab item with its main rect and close button rect.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IeTabBox {
    pub title: &'static str,
    pub rect: IeRect,
    pub close_rect: IeRect,
    pub active: bool,
    pub hovered: bool,
}

/// Full computed IE window layout for a given edition, state, and viewport.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IeLayout {
    pub edition: IeEdition,
    pub state: IeUiState,
    pub metrics: IeChromeMetrics,
    pub window_rect: IeRect,
    pub caption_rect: IeRect,
    pub btn_minimize: IeRect,
    pub btn_maximize: IeRect,
    pub btn_close: IeRect,
    pub menu_bar_rect: IeRect,
    pub menu_items: Vec<IeButtonBox>,
    pub toolbar_rect: IeRect,
    pub btn_back: IeRect,
    pub btn_back_dropdown: IeRect,
    pub btn_forward: IeRect,
    pub btn_forward_dropdown: IeRect,
    pub btn_stop: IeRect,
    pub btn_refresh: IeRect,
    pub btn_home: IeRect,
    pub btn_search: IeRect,
    pub btn_favorites: IeRect,
    pub btn_history: IeRect,
    pub btn_tools: IeRect,
    pub throbber_rect: IeRect,
    pub address_band_rect: IeRect,
    pub address_input_rect: IeRect,
    pub address_dropdown_btn: IeRect,
    pub address_go_btn: IeRect,
    pub links_bar_rect: IeRect,
    pub address_dropdown_popup: IeRect,
    pub address_dropdown_items: Vec<IeRect>,
    pub search_box_rect: IeRect,
    pub tab_strip_rect: IeRect,
    pub tabs: Vec<IeTabBox>,
    pub new_tab_btn: IeRect,
    pub favorites_panel_rect: IeRect,
    pub favorites_close_btn: IeRect,
    pub favorites_add_btn: IeRect,
    pub favorites_org_btn: IeRect,
    pub favorites_items: Vec<IeButtonBox>,
    pub find_bar_rect: IeRect,
    pub find_input_rect: IeRect,
    pub find_prev_btn: IeRect,
    pub find_next_btn: IeRect,
    pub find_close_btn: IeRect,
    pub document_rect: IeRect,
    pub document_links: Vec<IeButtonBox>,
    pub status_bar_rect: IeRect,
    pub status_panes: [IeRect; STATUS_PANES],
    pub status_zoom_rect: IeRect,
    pub context_menu_rect: IeRect,
    pub context_menu_items: Vec<IeButtonBox>,
}

/// Compute exact 1:1 IE layout geometry for any edition, interactive state, and viewport size.
pub fn compute_ie_layout(
    edition: IeEdition,
    state: IeUiState,
    viewport_w: i32,
    viewport_h: i32,
) -> IeLayout {
    let m = IeChromeMetrics::for_edition(edition);
    let w = viewport_w.max(640);
    let h = viewport_h.max(480);
    let b = m.border_px;

    let window_rect = IeRect::new(0, 0, w, h);
    let inner_l = b;
    let inner_r = w - b;
    let inner_w = inner_r - inner_l;

    // Caption bar & caption buttons
    let caption_rect = IeRect::new(inner_l, b, inner_r, b + m.caption_height_px);
    let (btn_min, btn_max, btn_close) = if edition.is_classic() {
        let bw = 16;
        let bh = 14;
        let by = caption_rect.top + (m.caption_height_px - bh) / 2;
        let close = IeRect::xywh(inner_r - 2 - bw, by, bw, bh);
        let max_b = IeRect::xywh(close.left - 2 - bw, by, bw, bh);
        let min_b = IeRect::xywh(max_b.left - bw, by, bw, bh);
        (min_b, max_b, close)
    } else if edition == IeEdition::Ie6XpLuna {
        let bw = 21;
        let bh = 21;
        let by = caption_rect.top + 4;
        let close = IeRect::xywh(inner_r - 4 - bw, by, bw, bh);
        let max_b = IeRect::xywh(close.left - 2 - bw, by, bw, bh);
        let min_b = IeRect::xywh(max_b.left - 2 - bw, by, bw, bh);
        (min_b, max_b, close)
    } else if edition.uses_aero_glass() {
        // Win7 Aero caption buttons: 26, 26, 44, height 18..20 at top edge
        let bh = 20;
        let by = b;
        let close = IeRect::xywh(inner_r - 44, by, 44, bh);
        let max_b = IeRect::xywh(close.left - 26, by, 26, bh);
        let min_b = IeRect::xywh(max_b.left - 26, by, 26, bh);
        (min_b, max_b, close)
    } else {
        // Win8.1/10 flat caption buttons: 46x30 each
        let bw = 46;
        let bh = m.caption_height_px;
        let by = caption_rect.top;
        let close = IeRect::xywh(inner_r - bw, by, bw, bh);
        let max_b = IeRect::xywh(close.left - bw, by, bw, bh);
        let min_b = IeRect::xywh(max_b.left - bw, by, bw, bh);
        (min_b, max_b, close)
    };

    let mut cur_y = caption_rect.bottom;

    // Menu bar (IE 4 / 5 / 5.5 / 6)
    let mut menu_bar_rect = IeRect::default();
    let mut menu_items = Vec::new();
    if edition.has_menu_bar_by_default() {
        let throbber_w = m.throbber_size_px;
        menu_bar_rect = IeRect::new(inner_l, cur_y, inner_r - throbber_w, cur_y + m.menu_bar_height_px);
        let labels = ["File", "Edit", "View", "Favorites", "Tools", "Help"];
        let widths = [32, 32, 36, 56, 38, 36];
        let mut mx = inner_l + 6;
        for (idx, (&label, &mw)) in labels.iter().zip(widths.iter()).enumerate() {
            menu_items.push(IeButtonBox {
                id: match idx {
                    0 => "menu_file",
                    1 => "menu_edit",
                    2 => "menu_view",
                    3 => "menu_favorites",
                    4 => "menu_tools",
                    _ => "menu_help",
                },
                label,
                rect: IeRect::xywh(mx, cur_y + 1, mw, m.menu_bar_height_px - 2),
            });
            mx += mw;
        }
        cur_y = menu_bar_rect.bottom;
    }

    // Chrome band rects (assigned in all three era branches below)
    let toolbar_rect;
    let btn_back;
    let btn_back_dropdown;
    let btn_forward;
    let btn_forward_dropdown;
    let btn_stop;
    let btn_refresh;
    let btn_home;
    let btn_search;
    let btn_favorites;
    let btn_history;
    let btn_tools;
    let mut throbber_rect = IeRect::default();
    let address_band_rect;
    let address_input_rect;
    let address_dropdown_btn;
    let mut address_go_btn = IeRect::default();
    let mut links_bar_rect = IeRect::default();
    let mut search_box_rect = IeRect::default();
    let mut tab_strip_rect = IeRect::default();
    let mut tabs = Vec::new();
    let mut new_tab_btn = IeRect::default();

    if edition.has_throbber() {
        // Classic & XP Luna layout: Standard Toolbar + Address Bar + 38x38 Throbber
        let throb_s = m.throbber_size_px;
        throbber_rect = IeRect::xywh(inner_r - throb_s, caption_rect.bottom + 2, throb_s, throb_s);

        toolbar_rect = IeRect::new(inner_l, cur_y, inner_r - throb_s, cur_y + m.toolbar_height_px);
        let mut bx = inner_l + 8;
        let by = cur_y + 3;
        let bh = m.toolbar_height_px - 6;

        // Back (with text + dropdown per itbar.cpp: BTNS_DROPDOWN | BTNS_SHOWTEXT)
        btn_back = IeRect::xywh(bx, by, 54, bh);
        btn_back_dropdown = IeRect::xywh(btn_back.right, by, 12, bh);
        bx = btn_back_dropdown.right + 2;

        // Forward (BTNS_DROPDOWN)
        btn_forward = IeRect::xywh(bx, by, 28, bh);
        btn_forward_dropdown = IeRect::xywh(btn_forward.right, by, 12, bh);
        bx = btn_forward_dropdown.right + 4;

        // Stop, Refresh, Home
        btn_stop = IeRect::xywh(bx, by, 30, bh);
        bx = btn_stop.right + 2;
        btn_refresh = IeRect::xywh(bx, by, 30, bh);
        bx = btn_refresh.right + 2;
        btn_home = IeRect::xywh(bx, by, 30, bh);
        bx = btn_home.right + TB_CX_SEPARATOR + 4;

        // Search, Favorites, History
        btn_search = IeRect::xywh(bx, by, 64, bh);
        bx = btn_search.right + 2;
        btn_favorites = IeRect::xywh(bx, by, 76, bh);
        bx = btn_favorites.right + 2;
        btn_history = IeRect::xywh(bx, by, 34, bh);
        bx = btn_history.right + TB_CX_SEPARATOR + 4;
        btn_tools = IeRect::xywh(bx, by, 34, bh);

        cur_y = toolbar_rect.bottom;

        // Address band (+ green Go button on IE5/5.5/6 + "Links >>" bar on right)
        address_band_rect = IeRect::new(inner_l, cur_y, inner_r, cur_y + m.address_bar_height_px);
        let addr_l = inner_l + 58; // "Address" label occupies 58px
        let links_w = if edition.has_go_button() {
            LINKS_BAR_CHEVRON_WIDTH
        } else {
            0
        };
        let go_w = if edition.has_go_button() { 44 } else { 0 };
        let drop_w = 18;
        let addr_r = inner_r - links_w - go_w - 6;
        address_input_rect = IeRect::new(addr_l, cur_y + 2, addr_r - drop_w, cur_y + m.address_bar_height_px - 2);
        address_dropdown_btn = IeRect::new(address_input_rect.right, cur_y + 2, addr_r, cur_y + m.address_bar_height_px - 2);
        if edition.has_go_button() {
            address_go_btn = IeRect::new(addr_r + 2, cur_y + 2, addr_r + 2 + go_w - 2, cur_y + m.address_bar_height_px - 2);
            links_bar_rect = IeRect::new(address_go_btn.right + 2, cur_y + 2, inner_r - 2, cur_y + m.address_bar_height_px - 2);
        }
        cur_y = address_band_rect.bottom;
    } else if edition.has_separate_search_box() {
        // IE 7 / IE 8 Aero Glass: Navigation Bar (Back/Fwd + Address + Refresh/Stop + Search Box) + Tab Row
        toolbar_rect = IeRect::new(inner_l, cur_y, inner_r, cur_y + m.toolbar_height_px);
        let nav_cy = cur_y + 4;
        btn_back = IeRect::xywh(inner_l + 8, nav_cy, 26, 26);
        btn_forward = IeRect::xywh(btn_back.right + 2, nav_cy + 1, 24, 24);
        btn_back_dropdown = IeRect::xywh(btn_forward.right + 2, nav_cy + 3, 14, 20);
        btn_forward_dropdown = btn_back_dropdown;

        let search_w = 196;
        search_box_rect = IeRect::xywh(inner_r - search_w - 10, cur_y + 5, search_w, m.address_bar_height_px);

        let addr_l = btn_back_dropdown.right + 8;
        let addr_r = search_box_rect.left - 8;
        address_band_rect = IeRect::new(addr_l, cur_y + 5, addr_r, cur_y + 5 + m.address_bar_height_px);
        btn_stop = IeRect::xywh(addr_r - 22, cur_y + 5, 22, m.address_bar_height_px);
        btn_refresh = IeRect::xywh(btn_stop.left - 22, cur_y + 5, 22, m.address_bar_height_px);
        address_dropdown_btn = IeRect::xywh(btn_refresh.left - 18, cur_y + 5, 18, m.address_bar_height_px);
        address_input_rect = IeRect::new(addr_l, cur_y + 5, address_dropdown_btn.left, cur_y + 5 + m.address_bar_height_px);

        cur_y = toolbar_rect.bottom;

        // Tab strip row (26px) + Command bar buttons on right
        tab_strip_rect = IeRect::new(inner_l, cur_y, inner_r, cur_y + m.tab_bar_height_px);
        btn_favorites = IeRect::xywh(inner_l + 6, cur_y + 2, 24, 22);
        let tab_start_x = btn_favorites.right + 6;
        let tab_count = if state == IeUiState::MultiTabHoverNewTab { 3 } else { 2 };
        let tab_w = 168;
        let mut tx = tab_start_x;
        let tab_titles = ["MSN.com - Home", "Windows 7 Guide", "New Tab"];
        for idx in 0..tab_count {
            let tr = IeRect::xywh(tx, cur_y + 2, tab_w, m.tab_bar_height_px - 2);
            let close_r = IeRect::xywh(tr.right - 18, tr.top + 5, 14, 14);
            tabs.push(IeTabBox {
                title: tab_titles[idx],
                rect: tr,
                close_rect: close_r,
                active: idx == 0,
                hovered: state == IeUiState::MultiTabHoverNewTab && idx == 1,
            });
            tx += tab_w + 2;
        }
        new_tab_btn = IeRect::xywh(tx + 2, cur_y + 3, 24, 20);

        // Right-aligned command bar (Home, Tools)
        btn_tools = IeRect::xywh(inner_r - 52, cur_y + 2, 46, 22);
        btn_home = IeRect::xywh(btn_tools.left - 28, cur_y + 2, 26, 22);
        btn_search = IeRect::xywh(search_box_rect.right - 22, search_box_rect.top + 1, 21, search_box_rect.height() - 2);
        btn_history = IeRect::xywh(btn_home.left - 28, cur_y + 2, 26, 22);

        cur_y = tab_strip_rect.bottom;
    } else {
        // IE 9 Aero Glass & IE 11 Flat: Unified single-row Nav + One Box + Inline Tabs + Right utility icons
        toolbar_rect = IeRect::new(inner_l, cur_y, inner_r, cur_y + m.toolbar_height_px);
        let row_y = cur_y + 4;
        btn_back = IeRect::xywh(inner_l + 6, row_y, 28, 28);
        btn_forward = IeRect::xywh(btn_back.right + 2, row_y + 2, 24, 24);
        btn_back_dropdown = btn_back;
        btn_forward_dropdown = btn_forward;

        // Right-side Home / Favorites Star / Tools Gear
        btn_tools = IeRect::xywh(inner_r - 30, row_y + 2, 24, 24);
        btn_favorites = IeRect::xywh(btn_tools.left - 26, row_y + 2, 24, 24);
        btn_home = IeRect::xywh(btn_favorites.left - 26, row_y + 2, 24, 24);
        btn_history = btn_favorites;

        // One Box Address/Search bar (~38% of inner width)
        let addr_l = btn_forward.right + 8;
        let addr_w = (inner_w * 38) / 100;
        let addr_r = addr_l + addr_w;
        address_band_rect = IeRect::new(addr_l, cur_y + 5, addr_r, cur_y + 5 + m.address_bar_height_px);
        btn_stop = IeRect::xywh(addr_r - 22, cur_y + 5, 22, m.address_bar_height_px);
        btn_refresh = IeRect::xywh(btn_stop.left - 22, cur_y + 5, 22, m.address_bar_height_px);
        address_dropdown_btn = IeRect::xywh(btn_refresh.left - 16, cur_y + 5, 16, m.address_bar_height_px);
        address_input_rect = IeRect::new(addr_l, cur_y + 5, address_dropdown_btn.left, cur_y + 5 + m.address_bar_height_px);
        btn_search = btn_refresh;

        // Inline Tabs on the same row
        let tab_l = addr_r + 8;
        let tab_r = btn_home.left - 8;
        tab_strip_rect = IeRect::new(tab_l, cur_y + 4, tab_r, cur_y + m.toolbar_height_px);
        let tab_count = if state == IeUiState::MultiTabHoverNewTab { 3 } else { 2 };
        let avail_tab_w = (tab_r - tab_l - 30).max(120);
        let tab_w = (avail_tab_w / tab_count as i32).min(156);
        let mut tx = tab_l;
        let tab_titles = ["MSN.com", "Bing Search", "New Tab"];
        for idx in 0..tab_count {
            let tr = IeRect::xywh(tx, cur_y + 4, tab_w, m.tab_bar_height_px);
            let close_r = IeRect::xywh(tr.right - 18, tr.top + 6, 14, 14);
            tabs.push(IeTabBox {
                title: tab_titles[idx],
                rect: tr,
                close_rect: close_r,
                active: idx == 0,
                hovered: state == IeUiState::MultiTabHoverNewTab && idx == 1,
            });
            tx += tab_w + 2;
        }
        new_tab_btn = IeRect::xywh(tx + 2, cur_y + 6, 24, 22);

        cur_y = toolbar_rect.bottom;
    }

    // Status bar at bottom (6 panes per shdocvw/dochost.cpp:_PlaceProgressBar)
    let status_bar_rect = IeRect::new(inner_l, h - b - m.status_bar_height_px, inner_r, h - b);
    let sb_w = status_bar_rect.width();
    let progress_w = if state == IeUiState::PageLoading {
        STATUS_PROGRESS_WIDTH
    } else {
        0
    };
    let zone_w = ZONES_PANE_DEFAULT_WIDTH.max(ZONES_PANE_MIN_WIDTH);
    let icon_w = STATUS_ICON_PANE_WIDTH;
    let mut req = zone_w + progress_w + icon_w * 3;
    let p0_r = inner_l + (sb_w - req).max(1);
    req -= progress_w;
    let p1_r = inner_l + (sb_w - req).max(1);
    req -= icon_w;
    let p2_r = inner_l + (sb_w - req).max(1);
    req -= icon_w;
    let p3_r = inner_l + (sb_w - req).max(1);
    req -= icon_w;
    let p4_r = inner_l + (sb_w - req).max(1);

    let status_zoom_rect = if edition.has_tabs() {
        IeRect::new(
            inner_r - STATUS_ZOOM_PANE_WIDTH,
            status_bar_rect.top,
            inner_r,
            status_bar_rect.bottom,
        )
    } else {
        IeRect::default()
    };
    let status_panes = [
        IeRect::new(inner_l, status_bar_rect.top, p0_r, status_bar_rect.bottom),
        IeRect::new(p0_r, status_bar_rect.top, p1_r, status_bar_rect.bottom),
        IeRect::new(p1_r, status_bar_rect.top, p2_r, status_bar_rect.bottom),
        IeRect::new(p2_r, status_bar_rect.top, p3_r, status_bar_rect.bottom),
        IeRect::new(p3_r, status_bar_rect.top, p4_r, status_bar_rect.bottom),
        IeRect::new(
            p4_r,
            status_bar_rect.top,
            if edition.has_tabs() {
                status_zoom_rect.left
            } else {
                inner_r
            },
            status_bar_rect.bottom,
        ),
    ];

    // Document area (shrunk by Favorites panel and/or inline Find bar)
    let mut doc_l = inner_l;
    let mut doc_t = cur_y;
    let mut doc_r = inner_r;
    let doc_b = status_bar_rect.top;

    // Favorites panel
    let mut favorites_panel_rect = IeRect::default();
    let mut favorites_close_btn = IeRect::default();
    let mut favorites_add_btn = IeRect::default();
    let mut favorites_org_btn = IeRect::default();
    let mut favorites_items = Vec::new();
    if state == IeUiState::FavoritesPanelOpen {
        let fw = m.favorites_panel_width_px;
        if edition.is_unified_nav_tab_row() {
            // IE9/IE11 dock Favorites Center on right under Star button
            favorites_panel_rect = IeRect::new(inner_r - fw, doc_t, inner_r, doc_b);
            doc_r = favorites_panel_rect.left;
        } else {
            // IE4-8 dock Favorites Explorer Bar on left
            favorites_panel_rect = IeRect::new(inner_l, doc_t, inner_l + fw, doc_b);
            doc_l = favorites_panel_rect.right;
        }
        favorites_close_btn = IeRect::xywh(
            favorites_panel_rect.right - 22,
            favorites_panel_rect.top + 4,
            18,
            18,
        );
        favorites_add_btn = IeRect::xywh(
            favorites_panel_rect.left + 6,
            favorites_panel_rect.top + 26,
            78,
            22,
        );
        favorites_org_btn = IeRect::xywh(
            favorites_add_btn.right + 6,
            favorites_panel_rect.top + 26,
            88,
            22,
        );
        let fav_labels = [
            "Links",
            "MSN.com",
            "Microsoft Windows Update",
            "Internet Start",
            "Web Events",
        ];
        let mut fy = favorites_panel_rect.top + 56;
        for (i, &label) in fav_labels.iter().enumerate() {
            favorites_items.push(IeButtonBox {
                id: match i {
                    0 => "fav_links",
                    1 => "fav_msn",
                    2 => "fav_winupdate",
                    3 => "fav_start",
                    _ => "fav_events",
                },
                label,
                rect: IeRect::new(
                    favorites_panel_rect.left + 8,
                    fy,
                    favorites_panel_rect.right - 8,
                    fy + 22,
                ),
            });
            fy += 24;
        }
    }

    // Find bar (inline for IE7-11, classic modal Find dialog for IE4-6)
    let mut find_bar_rect = IeRect::default();
    let mut find_input_rect = IeRect::default();
    let mut find_prev_btn = IeRect::default();
    let mut find_next_btn = IeRect::default();
    let mut find_close_btn = IeRect::default();
    if state == IeUiState::FindBarOpen {
        if edition.has_inline_find_bar() {
            let fh = m.find_bar_height_px;
            if edition.is_unified_nav_tab_row() {
                // IE9/IE11 inline Find bar at top of viewport
                find_bar_rect = IeRect::new(doc_l, doc_t, doc_r, doc_t + fh);
                doc_t = find_bar_rect.bottom;
            } else {
                // IE7/IE8 Find bar at top of viewport
                find_bar_rect = IeRect::new(doc_l, doc_t, doc_r, doc_t + fh);
                doc_t = find_bar_rect.bottom;
            }
            find_close_btn = IeRect::xywh(find_bar_rect.left + 6, find_bar_rect.top + 5, 18, 18);
            find_input_rect = IeRect::xywh(find_close_btn.right + 8, find_bar_rect.top + 4, 210, fh - 8);
            find_prev_btn = IeRect::xywh(find_input_rect.right + 8, find_bar_rect.top + 4, 72, fh - 8);
            find_next_btn = IeRect::xywh(find_prev_btn.right + 6, find_bar_rect.top + 4, 58, fh - 8);
        } else {
            // Classic NT5.1 shdocvw/find.dlg modal Find dialog (33.5em x 13.2em ~= 376 x 154 px)
            let fw = 376;
            let fh = 154;
            let fx = doc_l + (doc_r - doc_l - fw) / 2;
            let fy = doc_t + 90;
            find_bar_rect = IeRect::xywh(fx, fy, fw, fh);
            find_close_btn = IeRect::xywh(fx + fw - 20, fy + 4, 16, 14);
            find_input_rect = IeRect::xywh(fx + 74, fy + 34, 196, 20);
            find_next_btn = IeRect::xywh(fx + 282, fy + 32, 82, 23);
            find_prev_btn = IeRect::xywh(fx + 282, fy + 60, 82, 23);
        }
    }

    let document_rect = IeRect::new(doc_l, doc_t, doc_r, doc_b);

    // Document sample clickable links inside the page viewport
    let document_links = vec![
        IeButtonBox {
            id: "link_home",
            label: "MSN Home",
            rect: IeRect::xywh(document_rect.left + 32, document_rect.top + 86, 120, 22),
        },
        IeButtonBox {
            id: "link_news",
            label: "Top News Headlines",
            rect: IeRect::xywh(document_rect.left + 32, document_rect.top + 116, 180, 22),
        },
        IeButtonBox {
            id: "link_downloads",
            label: "Windows Update & Downloads",
            rect: IeRect::xywh(document_rect.left + 32, document_rect.top + 146, 230, 22),
        },
    ];

    // Address bar dropdown popup (when AddressBarFocusedDropdown)
    let mut address_dropdown_popup = IeRect::default();
    let mut address_dropdown_items = Vec::new();
    if state == IeUiState::AddressBarFocusedDropdown {
        let item_h = 22;
        let count = 4;
        address_dropdown_popup = IeRect::new(
            address_input_rect.left,
            address_input_rect.bottom,
            address_dropdown_btn.right,
            address_input_rect.bottom + item_h * count + 4,
        );
        for i in 0..count {
            address_dropdown_items.push(IeRect::new(
                address_dropdown_popup.left + 2,
                address_dropdown_popup.top + 2 + i * item_h,
                address_dropdown_popup.right - 2,
                address_dropdown_popup.top + 2 + (i + 1) * item_h,
            ));
        }
    }

    // Context menu popup (when ContextMenuOpen)
    let mut context_menu_rect = IeRect::default();
    let mut context_menu_items = Vec::new();
    if state == IeUiState::ContextMenuOpen {
        let cx = document_rect.left + 260;
        let cy = document_rect.top + 120;
        let cw = 196;
        let item_h = 22;
        let labels = [
            "Back",
            "Forward",
            "Refresh",
            "View Source",
            "Encoding",
            "Print...",
            "Properties",
        ];
        context_menu_rect = IeRect::xywh(cx, cy, cw, item_h * labels.len() as i32 + 6);
        for (i, &label) in labels.iter().enumerate() {
            context_menu_items.push(IeButtonBox {
                id: match i {
                    0 => "ctx_back",
                    1 => "ctx_forward",
                    2 => "ctx_refresh",
                    3 => "ctx_view_source",
                    4 => "ctx_encoding",
                    5 => "ctx_print",
                    _ => "ctx_properties",
                },
                label,
                rect: IeRect::xywh(cx + 3, cy + 3 + i as i32 * item_h, cw - 6, item_h),
            });
        }
    }

    IeLayout {
        edition,
        state,
        metrics: m,
        window_rect,
        caption_rect,
        btn_minimize: btn_min,
        btn_maximize: btn_max,
        btn_close,
        menu_bar_rect,
        menu_items,
        toolbar_rect,
        btn_back,
        btn_back_dropdown,
        btn_forward,
        btn_forward_dropdown,
        btn_stop,
        btn_refresh,
        btn_home,
        btn_search,
        btn_favorites,
        btn_history,
        btn_tools,
        throbber_rect,
        address_band_rect,
        address_input_rect,
        address_dropdown_btn,
        address_go_btn,
        links_bar_rect,
        address_dropdown_popup,
        address_dropdown_items,
        search_box_rect,
        tab_strip_rect,
        tabs,
        new_tab_btn,
        favorites_panel_rect,
        favorites_close_btn,
        favorites_add_btn,
        favorites_org_btn,
        favorites_items,
        find_bar_rect,
        find_input_rect,
        find_prev_btn,
        find_next_btn,
        find_close_btn,
        document_rect,
        document_links,
        status_bar_rect,
        status_panes,
        status_zoom_rect,
        context_menu_rect,
        context_menu_items,
    }
}

// ============================================================================
// Exact Win32 Draw Call Representation
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IeDrawLayer {
    Gdi32,
    User32,
    UxTheme,
    DwmApi,
    ComCtl32,
}

impl IeDrawLayer {
    pub const fn as_str(self) -> &'static str {
        match self {
            IeDrawLayer::Gdi32 => "Gdi32",
            IeDrawLayer::User32 => "User32",
            IeDrawLayer::UxTheme => "UxTheme",
            IeDrawLayer::DwmApi => "DwmApi",
            IeDrawLayer::ComCtl32 => "ComCtl32",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IeDrawCall {
    DwmExtendFrameIntoClientArea {
        left: i32,
        right: i32,
        top: i32,
        bottom: i32,
    },
    DwmEnableBlurBehindWindow {
        blur_rect: IeRect,
        radius: u32,
    },
    DwmCompositeGlass {
        rect: IeRect,
        colorization: u32,
        blur_balance: u8,
    },
    FillRect {
        rect: IeRect,
        color: u32,
    },
    FrameRect {
        rect: IeRect,
        color: u32,
    },
    DrawEdge {
        rect: IeRect,
        edge_style: &'static str,
    },
    RoundRect {
        rect: IeRect,
        rx: i32,
        ry: i32,
        fill: u32,
        stroke: u32,
    },
    MoveToLineTo {
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
        color: u32,
    },
    DrawThemeBackground {
        class: &'static str,
        part_id: u32,
        state_id: u32,
        rect: IeRect,
    },
    DrawThemeTextEx {
        class: &'static str,
        part_id: u32,
        state_id: u32,
        text: String,
        rect: IeRect,
        glow_size: u32,
        color: u32,
    },
    DrawTextW {
        rect: IeRect,
        text: String,
        color: u32,
        bold: bool,
    },
    DrawIconEx {
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        icon_id: &'static str,
    },
    ThrobberFrameBlt {
        rect: IeRect,
        frame_index: u32,
        period_ms: u32,
        animating: bool,
    },
    ProgressBarPaint {
        rect: IeRect,
        percent: u8,
        fill_color: u32,
    },
    TreeViewDrawItem {
        rect: IeRect,
        label: String,
        depth: u8,
        selected: bool,
    },
    TrackPopupMenuEx {
        rect: IeRect,
        item_count: usize,
        selected_index: usize,
    },
}

impl IeDrawCall {
    pub const fn layer(&self) -> IeDrawLayer {
        match self {
            IeDrawCall::DwmExtendFrameIntoClientArea { .. }
            | IeDrawCall::DwmEnableBlurBehindWindow { .. }
            | IeDrawCall::DwmCompositeGlass { .. } => IeDrawLayer::DwmApi,
            IeDrawCall::DrawThemeBackground { .. } | IeDrawCall::DrawThemeTextEx { .. } => {
                IeDrawLayer::UxTheme
            }
            IeDrawCall::DrawIconEx { .. }
            | IeDrawCall::DrawEdge { .. }
            | IeDrawCall::TrackPopupMenuEx { .. } => IeDrawLayer::User32,
            IeDrawCall::ProgressBarPaint { .. } | IeDrawCall::TreeViewDrawItem { .. } => {
                IeDrawLayer::ComCtl32
            }
            IeDrawCall::FillRect { .. }
            | IeDrawCall::FrameRect { .. }
            | IeDrawCall::RoundRect { .. }
            | IeDrawCall::MoveToLineTo { .. }
            | IeDrawCall::DrawTextW { .. }
            | IeDrawCall::ThrobberFrameBlt { .. } => IeDrawLayer::Gdi32,
        }
    }

    pub const fn api_name(&self) -> &'static str {
        match self {
            IeDrawCall::DwmExtendFrameIntoClientArea { .. } => "DwmExtendFrameIntoClientArea",
            IeDrawCall::DwmEnableBlurBehindWindow { .. } => "DwmEnableBlurBehindWindow",
            IeDrawCall::DwmCompositeGlass { .. } => "DwmCompositeGlass",
            IeDrawCall::FillRect { .. } => "FillRect",
            IeDrawCall::FrameRect { .. } => "FrameRect",
            IeDrawCall::DrawEdge { .. } => "DrawEdge",
            IeDrawCall::RoundRect { .. } => "RoundRect",
            IeDrawCall::MoveToLineTo { .. } => "MoveToEx/LineTo",
            IeDrawCall::DrawThemeBackground { .. } => "DrawThemeBackground",
            IeDrawCall::DrawThemeTextEx { .. } => "DrawThemeTextEx",
            IeDrawCall::DrawTextW { .. } => "DrawTextW",
            IeDrawCall::DrawIconEx { .. } => "DrawIconEx",
            IeDrawCall::ThrobberFrameBlt { .. } => "BitBlt(CBrandBand)",
            IeDrawCall::ProgressBarPaint { .. } => "ProgressBarPaint",
            IeDrawCall::TreeViewDrawItem { .. } => "TreeViewDrawItem",
            IeDrawCall::TrackPopupMenuEx { .. } => "TrackPopupMenuEx",
        }
    }
}

/// Emit the exact ordered Win32 draw-call stream for an IE edition and interactive state
/// at the default 1024x768 viewport.
pub fn emit_ie_draw_calls(edition: IeEdition, state: IeUiState) -> Vec<IeDrawCall> {
    emit_ie_draw_calls_for_viewport(edition, state, DEFAULT_VIEWPORT_W, DEFAULT_VIEWPORT_H)
}

/// Emit the exact ordered Win32 draw-call stream for an IE edition, state, and viewport.
pub fn emit_ie_draw_calls_for_viewport(
    edition: IeEdition,
    state: IeUiState,
    viewport_w: i32,
    viewport_h: i32,
) -> Vec<IeDrawCall> {
    let layout = compute_ie_layout(edition, state, viewport_w, viewport_h);
    let m = layout.metrics;
    let mut calls = Vec::with_capacity(96);

    // 1. Window frame & DWM Aero Glass / UxTheme / Classic outer border
    if edition.uses_aero_glass() {
        let top_glass = layout.document_rect.top - m.border_px;
        calls.push(IeDrawCall::DwmExtendFrameIntoClientArea {
            left: m.border_px,
            right: m.border_px,
            top: top_glass,
            bottom: m.border_px,
        });
        let glass_band = IeRect::new(0, 0, layout.window_rect.right, layout.document_rect.top);
        calls.push(IeDrawCall::DwmEnableBlurBehindWindow {
            blur_rect: glass_band,
            radius: 12,
        });
        calls.push(IeDrawCall::DwmCompositeGlass {
            rect: glass_band,
            colorization: m.aero_glass_tint,
            blur_balance: 49,
        });
        calls.push(IeDrawCall::DrawThemeBackground {
            class: "Window",
            part_id: 1,
            state_id: 1,
            rect: layout.caption_rect,
        });
        calls.push(IeDrawCall::DrawIconEx {
            x: layout.caption_rect.left + 4,
            y: layout.caption_rect.top + 6,
            cx: 16,
            cy: 16,
            icon_id: "ieframe_app_icon",
        });
        calls.push(IeDrawCall::DrawThemeTextEx {
            class: "Window",
            part_id: 1,
            state_id: 1,
            text: String::from(edition.window_title()),
            rect: IeRect::new(
                layout.caption_rect.left + 26,
                layout.caption_rect.top + 4,
                layout.btn_minimize.left - 8,
                layout.caption_rect.bottom - 2,
            ),
            glow_size: 12,
            color: m.caption_fg,
        });
    } else if edition == IeEdition::Ie6XpLuna {
        calls.push(IeDrawCall::FillRect {
            rect: layout.window_rect,
            color: m.caption_bg,
        });
        calls.push(IeDrawCall::DrawThemeBackground {
            class: "Window",
            part_id: 1,
            state_id: 1,
            rect: layout.caption_rect,
        });
        calls.push(IeDrawCall::DrawIconEx {
            x: layout.caption_rect.left + 4,
            y: layout.caption_rect.top + 7,
            cx: 16,
            cy: 16,
            icon_id: "ie6_app_icon",
        });
        calls.push(IeDrawCall::DrawTextW {
            rect: IeRect::new(
                layout.caption_rect.left + 26,
                layout.caption_rect.top + 6,
                layout.btn_minimize.left - 8,
                layout.caption_rect.bottom - 4,
            ),
            text: String::from(edition.window_title()),
            color: m.caption_fg,
            bold: true,
        });
    } else {
        // Classic 3D (IE4/5/5.5) or Flat (IE11)
        calls.push(IeDrawCall::FillRect {
            rect: layout.window_rect,
            color: m.chrome_bg,
        });
        if edition.is_classic() {
            calls.push(IeDrawCall::DrawEdge {
                rect: layout.window_rect,
                edge_style: "EDGE_RAISED",
            });
        } else {
            calls.push(IeDrawCall::FrameRect {
                rect: layout.window_rect,
                color: m.chrome_border,
            });
        }
        calls.push(IeDrawCall::FillRect {
            rect: layout.caption_rect,
            color: m.caption_bg,
        });
        calls.push(IeDrawCall::DrawIconEx {
            x: layout.caption_rect.left + 3,
            y: layout.caption_rect.top + (m.caption_height_px - 16) / 2,
            cx: 16,
            cy: 16,
            icon_id: if edition.is_classic() {
                "ie_classic_icon"
            } else {
                "ie11_flat_icon"
            },
        });
        calls.push(IeDrawCall::DrawTextW {
            rect: IeRect::new(
                layout.caption_rect.left + 24,
                layout.caption_rect.top + 2,
                layout.btn_minimize.left - 8,
                layout.caption_rect.bottom - 2,
            ),
            text: String::from(edition.window_title()),
            color: m.caption_fg,
            bold: edition.is_classic(),
        });
    }

    // Caption buttons (Min, Max, Close)
    for &(part_id, rect, icon) in &[
        (15u32, layout.btn_minimize, "caption_min"),
        (17u32, layout.btn_maximize, "caption_max"),
        (18u32, layout.btn_close, "caption_close"),
    ] {
        if edition.uses_uxtheme() {
            calls.push(IeDrawCall::DrawThemeBackground {
                class: "Window",
                part_id,
                state_id: 1,
                rect,
            });
        } else if edition.is_classic() {
            calls.push(IeDrawCall::FillRect {
                rect,
                color: m.chrome_bg,
            });
            calls.push(IeDrawCall::DrawEdge {
                rect,
                edge_style: "EDGE_RAISED",
            });
        } else {
            calls.push(IeDrawCall::FillRect {
                rect,
                color: m.caption_bg,
            });
        }
        calls.push(IeDrawCall::DrawIconEx {
            x: rect.left + (rect.width() - 10) / 2,
            y: rect.top + (rect.height() - 10) / 2,
            cx: 10,
            cy: 10,
            icon_id: icon,
        });
    }

    // 2. Menu Bar (IE 4 / 5 / 5.5 / 6)
    if !layout.menu_bar_rect.is_empty() {
        calls.push(IeDrawCall::FillRect {
            rect: layout.menu_bar_rect,
            color: m.chrome_bg,
        });
        for item in &layout.menu_items {
            calls.push(IeDrawCall::DrawTextW {
                rect: item.rect,
                text: String::from(item.label),
                color: 0xFF00_0000,
                bold: false,
            });
        }
        calls.push(IeDrawCall::MoveToLineTo {
            x1: layout.menu_bar_rect.left,
            y1: layout.menu_bar_rect.bottom - 1,
            x2: layout.menu_bar_rect.right,
            y2: layout.menu_bar_rect.bottom - 1,
            color: m.chrome_border,
        });
    }

    // 3. Toolbar / Navigation Bar
    if !edition.uses_aero_glass() {
        calls.push(IeDrawCall::FillRect {
            rect: layout.toolbar_rect,
            color: m.chrome_bg,
        });
    } else {
        calls.push(IeDrawCall::DrawThemeBackground {
            class: "Rebar",
            part_id: 6,
            state_id: 1,
            rect: layout.toolbar_rect,
        });
    }

    let back_fwd_hover = state == IeUiState::HoverBackForward;
    let is_loading = state == IeUiState::PageLoading;

    // Back & Forward buttons
    for &(rect, icon, hovered) in &[
        (layout.btn_back, "nav_back", back_fwd_hover),
        (layout.btn_forward, "nav_forward", back_fwd_hover),
    ] {
        if edition.uses_aero_glass() || edition == IeEdition::Ie11Flat {
            calls.push(IeDrawCall::RoundRect {
                rect,
                rx: rect.width() / 2,
                ry: rect.height() / 2,
                fill: if hovered {
                    m.button_hover_bg
                } else {
                    m.accent_color
                },
                stroke: if hovered {
                    m.button_hover_border
                } else {
                    m.chrome_border
                },
            });
        } else if hovered {
            calls.push(IeDrawCall::FillRect {
                rect,
                color: m.button_hover_bg,
            });
            calls.push(IeDrawCall::DrawEdge {
                rect,
                edge_style: "BDR_RAISEDINNER",
            });
        }
        calls.push(IeDrawCall::DrawIconEx {
            x: rect.left + 4,
            y: rect.top + (rect.height() - m.toolbar_icon_px) / 2,
            cx: m.toolbar_icon_px,
            cy: m.toolbar_icon_px,
            icon_id: icon,
        });
    }

    if back_fwd_hover {
        // Tooltip for Back button
        let tip_rect = IeRect::xywh(layout.btn_back.left, layout.btn_back.bottom + 2, 132, 20);
        calls.push(IeDrawCall::FillRect {
            rect: tip_rect,
            color: 0xFFFF_FFE1,
        });
        calls.push(IeDrawCall::FrameRect {
            rect: tip_rect,
            color: 0xFF76_7676,
        });
        calls.push(IeDrawCall::DrawTextW {
            rect: tip_rect,
            text: String::from("Back (Alt+Left Arrow)"),
            color: 0xFF00_0000,
            bold: false,
        });
    }

    // Classic/XP standard toolbar buttons + Throbber
    if edition.has_throbber() {
        for &(rect, icon) in &[
            (layout.btn_stop, if is_loading { "nav_stop_active" } else { "nav_stop" }),
            (layout.btn_refresh, "nav_refresh"),
            (layout.btn_home, "nav_home"),
            (layout.btn_search, "nav_search"),
            (layout.btn_favorites, "nav_favorites"),
            (layout.btn_history, "nav_history"),
            (layout.btn_tools, "nav_print"),
        ] {
            calls.push(IeDrawCall::DrawIconEx {
                x: rect.left + 3,
                y: rect.top + (rect.height() - m.toolbar_icon_px) / 2,
                cx: m.toolbar_icon_px,
                cy: m.toolbar_icon_px,
                icon_id: icon,
            });
        }
        // CBrandBand throbber (38x38, 30ms period)
        calls.push(IeDrawCall::ThrobberFrameBlt {
            rect: layout.throbber_rect,
            frame_index: if is_loading { 7 } else { 0 },
            period_ms: THROBBER_ANIMATION_PERIOD_MS as u32,
            animating: is_loading,
        });
    }

    // 4. Address Bar (+ Go button / Refresh / Stop / Search box)
    if edition.has_throbber() {
        calls.push(IeDrawCall::FillRect {
            rect: layout.address_band_rect,
            color: m.chrome_bg,
        });
        calls.push(IeDrawCall::DrawTextW {
            rect: IeRect::new(
                layout.address_band_rect.left + 8,
                layout.address_band_rect.top + 4,
                layout.address_input_rect.left - 4,
                layout.address_band_rect.bottom - 2,
            ),
            text: String::from("Address"),
            color: 0xFF00_0000,
            bold: false,
        });
    }

    let addr_focused = state == IeUiState::AddressBarFocusedDropdown;
    calls.push(IeDrawCall::FillRect {
        rect: layout.address_input_rect,
        color: m.address_bg,
    });
    if edition.is_classic() {
        calls.push(IeDrawCall::DrawEdge {
            rect: layout.address_input_rect,
            edge_style: "EDGE_SUNKEN",
        });
    } else {
        calls.push(IeDrawCall::FrameRect {
            rect: layout.address_input_rect,
            color: if addr_focused {
                m.address_focus_border
            } else {
                m.address_border
            },
        });
    }
    calls.push(IeDrawCall::DrawIconEx {
        x: layout.address_input_rect.left + 4,
        y: layout.address_input_rect.top + 2,
        cx: 16,
        cy: 16,
        icon_id: "favicon_page",
    });
    if addr_focused {
        // Highlighted URL selection
        calls.push(IeDrawCall::FillRect {
            rect: IeRect::new(
                layout.address_input_rect.left + 22,
                layout.address_input_rect.top + 3,
                layout.address_input_rect.left + 178,
                layout.address_input_rect.bottom - 3,
            ),
            color: m.accent_color,
        });
    }
    calls.push(IeDrawCall::DrawTextW {
        rect: IeRect::new(
            layout.address_input_rect.left + 24,
            layout.address_input_rect.top + 3,
            layout.address_input_rect.right - 4,
            layout.address_input_rect.bottom - 2,
        ),
        text: String::from("http://www.msn.com/"),
        color: if addr_focused { 0xFFFF_FFFF } else { 0xFF00_0000 },
        bold: false,
    });

    // Address dropdown chevron button
    calls.push(IeDrawCall::FillRect {
        rect: layout.address_dropdown_btn,
        color: m.chrome_bg,
    });
    calls.push(IeDrawCall::DrawIconEx {
        x: layout.address_dropdown_btn.left + 3,
        y: layout.address_dropdown_btn.top + 5,
        cx: 10,
        cy: 10,
        icon_id: "combo_chevron_down",
    });

    if !layout.address_go_btn.is_empty() {
        calls.push(IeDrawCall::FillRect {
            rect: layout.address_go_btn,
            color: m.chrome_bg,
        });
        calls.push(IeDrawCall::DrawIconEx {
            x: layout.address_go_btn.left + 2,
            y: layout.address_go_btn.top + 2,
            cx: 16,
            cy: 16,
            icon_id: "addr_go_arrow_green",
        });
        calls.push(IeDrawCall::DrawTextW {
            rect: IeRect::new(
                layout.address_go_btn.left + 20,
                layout.address_go_btn.top + 2,
                layout.address_go_btn.right,
                layout.address_go_btn.bottom,
            ),
            text: String::from("Go"),
            color: 0xFF00_0000,
            bold: false,
        });
    }
    if !layout.links_bar_rect.is_empty() {
        calls.push(IeDrawCall::MoveToLineTo {
            x1: layout.links_bar_rect.left,
            y1: layout.links_bar_rect.top + 2,
            x2: layout.links_bar_rect.left,
            y2: layout.links_bar_rect.bottom - 2,
            color: m.chrome_border,
        });
        calls.push(IeDrawCall::DrawTextW {
            rect: IeRect::new(
                layout.links_bar_rect.left + 6,
                layout.links_bar_rect.top + 2,
                layout.links_bar_rect.right - 2,
                layout.links_bar_rect.bottom - 2,
            ),
            text: String::from("Links >>"),
            color: 0xFF00_0000,
            bold: false,
        });
    }

    if !edition.has_throbber() {
        // Inline Refresh & Stop inside address bar
        calls.push(IeDrawCall::DrawIconEx {
            x: layout.btn_refresh.left + 3,
            y: layout.btn_refresh.top + 4,
            cx: 16,
            cy: 16,
            icon_id: "nav_refresh",
        });
        calls.push(IeDrawCall::DrawIconEx {
            x: layout.btn_stop.left + 3,
            y: layout.btn_stop.top + 4,
            cx: 16,
            cy: 16,
            icon_id: if is_loading { "nav_stop_active" } else { "nav_stop" },
        });
    }

    if !layout.search_box_rect.is_empty() {
        calls.push(IeDrawCall::FillRect {
            rect: layout.search_box_rect,
            color: m.address_bg,
        });
        calls.push(IeDrawCall::FrameRect {
            rect: layout.search_box_rect,
            color: m.address_border,
        });
        calls.push(IeDrawCall::DrawTextW {
            rect: IeRect::new(
                layout.search_box_rect.left + 6,
                layout.search_box_rect.top + 3,
                layout.search_box_rect.right - 24,
                layout.search_box_rect.bottom - 2,
            ),
            text: String::from("Live Search"),
            color: 0xFF76_7676,
            bold: false,
        });
        calls.push(IeDrawCall::DrawIconEx {
            x: layout.search_box_rect.right - 19,
            y: layout.search_box_rect.top + 4,
            cx: 16,
            cy: 16,
            icon_id: "search_magnifier",
        });
    }

    // 5. Tab Strip (IE 7 / 8 / 9 / 11)
    if edition.has_tabs() {
        if !edition.is_unified_nav_tab_row() {
            calls.push(IeDrawCall::FillRect {
                rect: layout.tab_strip_rect,
                color: m.chrome_bg,
            });
        }
        for tab in &layout.tabs {
            let bg = if tab.active {
                m.tab_active_bg
            } else if tab.hovered {
                m.tab_hover_bg
            } else {
                m.tab_inactive_bg
            };
            if edition.uses_aero_glass() {
                calls.push(IeDrawCall::DrawThemeBackground {
                    class: "Tab",
                    part_id: 1,
                    state_id: if tab.active { 3 } else if tab.hovered { 2 } else { 1 },
                    rect: tab.rect,
                });
            } else {
                calls.push(IeDrawCall::FillRect { rect: tab.rect, color: bg });
                calls.push(IeDrawCall::FrameRect {
                    rect: tab.rect,
                    color: m.chrome_border,
                });
            }
            calls.push(IeDrawCall::DrawIconEx {
                x: tab.rect.left + 6,
                y: tab.rect.top + 5,
                cx: 14,
                cy: 14,
                icon_id: if is_loading && tab.active {
                    "tab_spinner_frame"
                } else {
                    "favicon_page"
                },
            });
            calls.push(IeDrawCall::DrawTextW {
                rect: IeRect::new(
                    tab.rect.left + 24,
                    tab.rect.top + 4,
                    tab.close_rect.left - 2,
                    tab.rect.bottom - 2,
                ),
                text: String::from(tab.title),
                color: 0xFF00_0000,
                bold: tab.active,
            });
            calls.push(IeDrawCall::DrawIconEx {
                x: tab.close_rect.left + 2,
                y: tab.close_rect.top + 2,
                cx: 10,
                cy: 10,
                icon_id: "tab_close_x",
            });
        }
        // New Tab '+' button (sends WM_IE_NEW_TAB = 0x80DA)
        let new_tab_hover = state == IeUiState::MultiTabHoverNewTab;
        calls.push(IeDrawCall::FillRect {
            rect: layout.new_tab_btn,
            color: if new_tab_hover {
                m.button_hover_bg
            } else {
                m.tab_inactive_bg
            },
        });
        calls.push(IeDrawCall::FrameRect {
            rect: layout.new_tab_btn,
            color: if new_tab_hover {
                m.button_hover_border
            } else {
                m.chrome_border
            },
        });
        calls.push(IeDrawCall::DrawTextW {
            rect: layout.new_tab_btn,
            text: String::from("+"),
            color: 0xFF00_0000,
            bold: true,
        });

        // Right-side Home / Favorites / Tools icons
        for &(rect, icon) in &[
            (layout.btn_home, "cmd_home"),
            (layout.btn_favorites, "cmd_favorites_star"),
            (layout.btn_tools, "cmd_tools_gear"),
        ] {
            calls.push(IeDrawCall::DrawIconEx {
                x: rect.left + 4,
                y: rect.top + 3,
                cx: 16,
                cy: 16,
                icon_id: icon,
            });
        }
    }

    // 6. Document Viewport + Links
    calls.push(IeDrawCall::FillRect {
        rect: layout.document_rect,
        color: 0xFFFF_FFFF,
    });
    calls.push(IeDrawCall::FrameRect {
        rect: layout.document_rect,
        color: m.chrome_border,
    });
    calls.push(IeDrawCall::DrawTextW {
        rect: IeRect::xywh(
            layout.document_rect.left + 32,
            layout.document_rect.top + 28,
            460,
            30,
        ),
        text: String::from("Welcome to Microsoft Internet Explorer"),
        color: 0xFF00_3366,
        bold: true,
    });
    for link in &layout.document_links {
        calls.push(IeDrawCall::DrawTextW {
            rect: link.rect,
            text: String::from(link.label),
            color: 0xFF00_00EE,
            bold: false,
        });
        calls.push(IeDrawCall::MoveToLineTo {
            x1: link.rect.left,
            y1: link.rect.bottom - 2,
            x2: link.rect.right - 8,
            y2: link.rect.bottom - 2,
            color: 0xFF00_00EE,
        });
    }

    // 7. Favorites Panel (when FavoritesPanelOpen)
    if !layout.favorites_panel_rect.is_empty() {
        calls.push(IeDrawCall::FillRect {
            rect: layout.favorites_panel_rect,
            color: m.chrome_bg,
        });
        calls.push(IeDrawCall::FrameRect {
            rect: layout.favorites_panel_rect,
            color: m.chrome_border,
        });
        calls.push(IeDrawCall::DrawTextW {
            rect: IeRect::new(
                layout.favorites_panel_rect.left + 8,
                layout.favorites_panel_rect.top + 4,
                layout.favorites_close_btn.left - 4,
                layout.favorites_panel_rect.top + 22,
            ),
            text: String::from("Favorites"),
            color: 0xFF00_0000,
            bold: true,
        });
        calls.push(IeDrawCall::DrawIconEx {
            x: layout.favorites_close_btn.left + 4,
            y: layout.favorites_close_btn.top + 4,
            cx: 10,
            cy: 10,
            icon_id: "panel_close_x",
        });
        for &(rect, label) in &[
            (layout.favorites_add_btn, "Add..."),
            (layout.favorites_org_btn, "Organize..."),
        ] {
            calls.push(IeDrawCall::FillRect {
                rect,
                color: m.button_hover_bg,
            });
            calls.push(IeDrawCall::FrameRect {
                rect,
                color: m.chrome_border,
            });
            calls.push(IeDrawCall::DrawTextW {
                rect,
                text: String::from(label),
                color: 0xFF00_0000,
                bold: false,
            });
        }
        for (i, item) in layout.favorites_items.iter().enumerate() {
            calls.push(IeDrawCall::TreeViewDrawItem {
                rect: item.rect,
                label: String::from(item.label),
                depth: if i == 0 { 0 } else { 1 },
                selected: i == 1,
            });
        }
    }

    // 8. Find Bar / Classic Find Dialog (when FindBarOpen)
    if !layout.find_bar_rect.is_empty() {
        calls.push(IeDrawCall::FillRect {
            rect: layout.find_bar_rect,
            color: m.chrome_bg,
        });
        if edition.has_inline_find_bar() {
            calls.push(IeDrawCall::MoveToLineTo {
                x1: layout.find_bar_rect.left,
                y1: layout.find_bar_rect.bottom - 1,
                x2: layout.find_bar_rect.right,
                y2: layout.find_bar_rect.bottom - 1,
                color: m.chrome_border,
            });
        } else {
            calls.push(IeDrawCall::DrawEdge {
                rect: layout.find_bar_rect,
                edge_style: "EDGE_RAISED",
            });
            calls.push(IeDrawCall::FillRect {
                rect: IeRect::new(
                    layout.find_bar_rect.left + 2,
                    layout.find_bar_rect.top + 2,
                    layout.find_bar_rect.right - 2,
                    layout.find_bar_rect.top + 22,
                ),
                color: m.caption_bg,
            });
            calls.push(IeDrawCall::DrawTextW {
                rect: IeRect::xywh(layout.find_bar_rect.left + 8, layout.find_bar_rect.top + 4, 120, 16),
                text: String::from("Find"),
                color: m.caption_fg,
                bold: true,
            });
        }
        calls.push(IeDrawCall::FillRect {
            rect: layout.find_input_rect,
            color: 0xFFFF_FFFF,
        });
        calls.push(IeDrawCall::FrameRect {
            rect: layout.find_input_rect,
            color: m.address_focus_border,
        });
        calls.push(IeDrawCall::DrawTextW {
            rect: layout.find_input_rect,
            text: String::from("Windows"),
            color: 0xFF00_0000,
            bold: false,
        });
        for &(rect, label) in &[
            (layout.find_prev_btn, "Previous"),
            (layout.find_next_btn, "Next"),
            (layout.find_close_btn, "X"),
        ] {
            calls.push(IeDrawCall::FillRect {
                rect,
                color: m.button_hover_bg,
            });
            calls.push(IeDrawCall::FrameRect {
                rect,
                color: m.chrome_border,
            });
            calls.push(IeDrawCall::DrawTextW {
                rect,
                text: String::from(label),
                color: 0xFF00_0000,
                bold: false,
            });
        }
    }

    // 9. Status Bar (6 panes from shdocvw/dochost.cpp:_PlaceProgressBar)
    calls.push(IeDrawCall::FillRect {
        rect: layout.status_bar_rect,
        color: m.chrome_bg,
    });
    calls.push(IeDrawCall::MoveToLineTo {
        x1: layout.status_bar_rect.left,
        y1: layout.status_bar_rect.top,
        x2: layout.status_bar_rect.right,
        y2: layout.status_bar_rect.top,
        color: m.chrome_border,
    });
    calls.push(IeDrawCall::DrawTextW {
        rect: IeRect::new(
            layout.status_panes[0].left + 6,
            layout.status_panes[0].top + 3,
            layout.status_panes[0].right - 4,
            layout.status_panes[0].bottom - 2,
        ),
        text: String::from(if is_loading {
            "Opening page http://www.msn.com/..."
        } else {
            "Done"
        }),
        color: 0xFF00_0000,
        bold: false,
    });
    if is_loading && !layout.status_panes[1].is_empty() {
        calls.push(IeDrawCall::ProgressBarPaint {
            rect: IeRect::new(
                layout.status_panes[1].left + 2,
                layout.status_panes[1].top + 3,
                layout.status_panes[1].right - 2,
                layout.status_panes[1].bottom - 3,
            ),
            percent: 64,
            fill_color: m.progress_fill,
        });
    }
    calls.push(IeDrawCall::DrawIconEx {
        x: layout.status_panes[4].left + 4,
        y: layout.status_panes[4].top + 3,
        cx: 16,
        cy: 16,
        icon_id: "status_ssl_lock",
    });
    calls.push(IeDrawCall::DrawIconEx {
        x: layout.status_panes[5].left + 4,
        y: layout.status_panes[5].top + 3,
        cx: 16,
        cy: 16,
        icon_id: "status_zone_internet",
    });
    calls.push(IeDrawCall::DrawTextW {
        rect: IeRect::new(
            layout.status_panes[5].left + 24,
            layout.status_panes[5].top + 3,
            layout.status_panes[5].right - 4,
            layout.status_panes[5].bottom - 2,
        ),
        text: String::from(if edition.has_tabs() {
            "Internet | Protected Mode: On"
        } else {
            "Internet"
        }),
        color: 0xFF00_0000,
        bold: false,
    });
    if !layout.status_zoom_rect.is_empty() {
        calls.push(IeDrawCall::MoveToLineTo {
            x1: layout.status_zoom_rect.left,
            y1: layout.status_zoom_rect.top + 2,
            x2: layout.status_zoom_rect.left,
            y2: layout.status_zoom_rect.bottom - 2,
            color: m.chrome_border,
        });
        calls.push(IeDrawCall::DrawIconEx {
            x: layout.status_zoom_rect.left + 4,
            y: layout.status_zoom_rect.top + 4,
            cx: 12,
            cy: 12,
            icon_id: "status_zoom_magnifier",
        });
        calls.push(IeDrawCall::DrawTextW {
            rect: IeRect::new(
                layout.status_zoom_rect.left + 18,
                layout.status_zoom_rect.top + 3,
                layout.status_zoom_rect.right - 2,
                layout.status_zoom_rect.bottom - 2,
            ),
            text: String::from("100%"),
            color: 0xFF00_0000,
            bold: false,
        });
    }

    // 10. Overlays: Address Bar Dropdown Popup & Context Menu
    if !layout.address_dropdown_popup.is_empty() {
        calls.push(IeDrawCall::FillRect {
            rect: layout.address_dropdown_popup,
            color: 0xFFFF_FFFF,
        });
        calls.push(IeDrawCall::FrameRect {
            rect: layout.address_dropdown_popup,
            color: m.address_focus_border,
        });
        let urls = [
            "http://www.msn.com/",
            "http://www.microsoft.com/windows/",
            "http://windowsupdate.microsoft.com/",
            "about:blank",
        ];
        for (i, (&rect, &url)) in layout.address_dropdown_items.iter().zip(urls.iter()).enumerate() {
            if i == 0 {
                calls.push(IeDrawCall::FillRect {
                    rect,
                    color: m.accent_color,
                });
            }
            calls.push(IeDrawCall::DrawTextW {
                rect: IeRect::new(rect.left + 6, rect.top + 2, rect.right - 4, rect.bottom - 2),
                text: String::from(url),
                color: if i == 0 { 0xFFFF_FFFF } else { 0xFF00_0000 },
                bold: false,
            });
        }
    }

    if !layout.context_menu_rect.is_empty() {
        calls.push(IeDrawCall::TrackPopupMenuEx {
            rect: layout.context_menu_rect,
            item_count: layout.context_menu_items.len(),
            selected_index: 2,
        });
        calls.push(IeDrawCall::FillRect {
            rect: layout.context_menu_rect,
            color: 0xFFF2_F2F2,
        });
        calls.push(IeDrawCall::FrameRect {
            rect: layout.context_menu_rect,
            color: 0xFF97_9797,
        });
        for (i, item) in layout.context_menu_items.iter().enumerate() {
            if i == 2 {
                calls.push(IeDrawCall::FillRect {
                    rect: item.rect,
                    color: m.accent_color,
                });
            }
            calls.push(IeDrawCall::DrawTextW {
                rect: IeRect::new(item.rect.left + 12, item.rect.top + 3, item.rect.right - 6, item.rect.bottom - 2),
                text: String::from(item.label),
                color: if i == 2 { 0xFFFF_FFFF } else { 0xFF00_0000 },
                bold: false,
            });
        }
    }

    calls
}

// ============================================================================
// Hit Testing for Every IE Chrome & Document Target
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IeHitTarget {
    None,
    CaptionMinimize,
    CaptionMaximize,
    CaptionClose,
    CaptionBar,
    MenuItem(usize),
    BackButton,
    BackDropdown,
    ForwardButton,
    ForwardDropdown,
    StopButton,
    RefreshButton,
    HomeButton,
    SearchButton,
    FavoritesButton,
    HistoryButton,
    ToolsButton,
    Throbber,
    AddressBarInput,
    AddressBarDropdownButton,
    AddressBarGoButton,
    LinksBarChevron,
    AddressDropdownItem(usize),
    SearchBoxInput,
    Tab(usize),
    TabClose(usize),
    NewTabButton,
    FavoritesPanelClose,
    FavoritesAddButton,
    FavoritesOrganizeButton,
    FavoritesItem(usize),
    FindBarClose,
    FindBarInput,
    FindBarPrev,
    FindBarNext,
    ContextMenuItem(usize),
    DocumentLink(usize),
    DocumentViewport,
    StatusBarPane(usize),
    StatusZoomButton,
}

/// Exact z-ordered hit-testing for every interactive element in Internet Explorer.
pub fn hit_test_ie(
    edition: IeEdition,
    state: IeUiState,
    viewport_w: i32,
    viewport_h: i32,
    x: i32,
    y: i32,
) -> IeHitTarget {
    let layout = compute_ie_layout(edition, state, viewport_w, viewport_h);

    // Highest z-order: Context menu popup
    if !layout.context_menu_rect.is_empty() && layout.context_menu_rect.contains(x, y) {
        for (i, item) in layout.context_menu_items.iter().enumerate() {
            if item.rect.contains(x, y) {
                return IeHitTarget::ContextMenuItem(i);
            }
        }
        return IeHitTarget::None;
    }

    // Address dropdown popup
    if !layout.address_dropdown_popup.is_empty() && layout.address_dropdown_popup.contains(x, y) {
        for (i, item_rect) in layout.address_dropdown_items.iter().enumerate() {
            if item_rect.contains(x, y) {
                return IeHitTarget::AddressDropdownItem(i);
            }
        }
        return IeHitTarget::None;
    }

    // Find bar / modal Find dialog
    if !layout.find_bar_rect.is_empty() && layout.find_bar_rect.contains(x, y) {
        if layout.find_close_btn.contains(x, y) {
            return IeHitTarget::FindBarClose;
        }
        if layout.find_input_rect.contains(x, y) {
            return IeHitTarget::FindBarInput;
        }
        if layout.find_prev_btn.contains(x, y) {
            return IeHitTarget::FindBarPrev;
        }
        if layout.find_next_btn.contains(x, y) {
            return IeHitTarget::FindBarNext;
        }
        return IeHitTarget::None;
    }

    // Caption buttons & caption bar
    if layout.btn_close.contains(x, y) {
        return IeHitTarget::CaptionClose;
    }
    if layout.btn_maximize.contains(x, y) {
        return IeHitTarget::CaptionMaximize;
    }
    if layout.btn_minimize.contains(x, y) {
        return IeHitTarget::CaptionMinimize;
    }
    if layout.caption_rect.contains(x, y) {
        return IeHitTarget::CaptionBar;
    }

    // Throbber
    if !layout.throbber_rect.is_empty() && layout.throbber_rect.contains(x, y) {
        return IeHitTarget::Throbber;
    }

    // Menu bar
    for (i, item) in layout.menu_items.iter().enumerate() {
        if item.rect.contains(x, y) {
            return IeHitTarget::MenuItem(i);
        }
    }

    // Tabs (check close button before tab body)
    for (i, tab) in layout.tabs.iter().enumerate() {
        if tab.close_rect.contains(x, y) {
            return IeHitTarget::TabClose(i);
        }
        if tab.rect.contains(x, y) {
            return IeHitTarget::Tab(i);
        }
    }
    if !layout.new_tab_btn.is_empty() && layout.new_tab_btn.contains(x, y) {
        return IeHitTarget::NewTabButton;
    }

    // Navigation & toolbar buttons
    if layout.btn_back.contains(x, y) {
        return IeHitTarget::BackButton;
    }
    if layout.btn_back_dropdown != layout.btn_back && layout.btn_back_dropdown.contains(x, y) {
        return IeHitTarget::BackDropdown;
    }
    if layout.btn_forward.contains(x, y) {
        return IeHitTarget::ForwardButton;
    }
    if layout.btn_forward_dropdown != layout.btn_forward
        && layout.btn_forward_dropdown != layout.btn_back_dropdown
        && layout.btn_forward_dropdown.contains(x, y)
    {
        return IeHitTarget::ForwardDropdown;
    }
    if layout.btn_stop.contains(x, y) {
        return IeHitTarget::StopButton;
    }
    if layout.btn_refresh.contains(x, y) {
        return IeHitTarget::RefreshButton;
    }
    if layout.btn_home.contains(x, y) {
        return IeHitTarget::HomeButton;
    }
    if !layout.btn_favorites.is_empty() && layout.btn_favorites.contains(x, y) {
        return IeHitTarget::FavoritesButton;
    }
    if !layout.btn_tools.is_empty() && layout.btn_tools.contains(x, y) {
        return IeHitTarget::ToolsButton;
    }
    if !layout.btn_history.is_empty()
        && layout.btn_history != layout.btn_favorites
        && layout.btn_history.contains(x, y)
    {
        return IeHitTarget::HistoryButton;
    }

    // Address bar & search box
    if layout.address_input_rect.contains(x, y) {
        return IeHitTarget::AddressBarInput;
    }
    if layout.address_dropdown_btn.contains(x, y) {
        return IeHitTarget::AddressBarDropdownButton;
    }
    if !layout.address_go_btn.is_empty() && layout.address_go_btn.contains(x, y) {
        return IeHitTarget::AddressBarGoButton;
    }
    if !layout.links_bar_rect.is_empty() && layout.links_bar_rect.contains(x, y) {
        return IeHitTarget::LinksBarChevron;
    }
    if !layout.btn_search.is_empty()
        && layout.btn_search != layout.btn_refresh
        && layout.btn_search.contains(x, y)
    {
        return IeHitTarget::SearchButton;
    }
    if !layout.search_box_rect.is_empty() && layout.search_box_rect.contains(x, y) {
        return IeHitTarget::SearchBoxInput;
    }

    // Favorites panel
    if !layout.favorites_panel_rect.is_empty() && layout.favorites_panel_rect.contains(x, y) {
        if layout.favorites_close_btn.contains(x, y) {
            return IeHitTarget::FavoritesPanelClose;
        }
        if layout.favorites_add_btn.contains(x, y) {
            return IeHitTarget::FavoritesAddButton;
        }
        if layout.favorites_org_btn.contains(x, y) {
            return IeHitTarget::FavoritesOrganizeButton;
        }
        for (i, item) in layout.favorites_items.iter().enumerate() {
            if item.rect.contains(x, y) {
                return IeHitTarget::FavoritesItem(i);
            }
        }
        return IeHitTarget::None;
    }

    // Status bar zoom button & panes
    if !layout.status_zoom_rect.is_empty() && layout.status_zoom_rect.contains(x, y) {
        return IeHitTarget::StatusZoomButton;
    }
    for (i, pane) in layout.status_panes.iter().enumerate() {
        if !pane.is_empty() && pane.contains(x, y) {
            return IeHitTarget::StatusBarPane(i);
        }
    }

    // Document links & viewport
    for (i, link) in layout.document_links.iter().enumerate() {
        if link.rect.contains(x, y) {
            return IeHitTarget::DocumentLink(i);
        }
    }
    if layout.document_rect.contains(x, y) {
        return IeHitTarget::DocumentViewport;
    }

    IeHitTarget::None
}

// ============================================================================
// RGBA32 Software Chrome + Document Renderer
// ============================================================================

#[inline]
fn blend_pixel(dst: &mut [u8], argb: u32) {
    let a = ((argb >> 24) & 0xFF) as u32;
    let r = ((argb >> 16) & 0xFF) as u32;
    let g = ((argb >> 8) & 0xFF) as u32;
    let b = (argb & 0xFF) as u32;
    if a == 255 {
        dst[0] = r as u8;
        dst[1] = g as u8;
        dst[2] = b as u8;
        dst[3] = 255;
    } else if a > 0 {
        let inv = 255 - a;
        dst[0] = ((r * a + dst[0] as u32 * inv) / 255) as u8;
        dst[1] = ((g * a + dst[1] as u32 * inv) / 255) as u8;
        dst[2] = ((b * a + dst[2] as u32 * inv) / 255) as u8;
        dst[3] = 255;
    }
}

fn fill_rect_rgba32(buf: &mut [u8], w: i32, h: i32, rect: IeRect, argb: u32) {
    let x0 = rect.left.clamp(0, w);
    let y0 = rect.top.clamp(0, h);
    let x1 = rect.right.clamp(0, w);
    let y1 = rect.bottom.clamp(0, h);
    for y in y0..y1 {
        let row = (y * w) as usize;
        for x in x0..x1 {
            let idx = (row + x as usize) * 4;
            blend_pixel(&mut buf[idx..idx + 4], argb);
        }
    }
}

fn frame_rect_rgba32(buf: &mut [u8], w: i32, h: i32, rect: IeRect, argb: u32) {
    if rect.is_empty() {
        return;
    }
    fill_rect_rgba32(buf, w, h, IeRect::new(rect.left, rect.top, rect.right, rect.top + 1), argb);
    fill_rect_rgba32(buf, w, h, IeRect::new(rect.left, rect.bottom - 1, rect.right, rect.bottom), argb);
    fill_rect_rgba32(buf, w, h, IeRect::new(rect.left, rect.top, rect.left + 1, rect.bottom), argb);
    fill_rect_rgba32(buf, w, h, IeRect::new(rect.right - 1, rect.top, rect.right, rect.bottom), argb);
}

fn draw_edge_rgba32(buf: &mut [u8], w: i32, h: i32, rect: IeRect, sunken: bool) {
    if rect.width() < 2 || rect.height() < 2 {
        return;
    }
    let tl = if sunken { 0xFF80_8080 } else { 0xFFFF_FFFF };
    let br = if sunken { 0xFFFF_FFFF } else { 0xFF40_4040 };
    fill_rect_rgba32(buf, w, h, IeRect::new(rect.left, rect.top, rect.right, rect.top + 1), tl);
    fill_rect_rgba32(buf, w, h, IeRect::new(rect.left, rect.top, rect.left + 1, rect.bottom), tl);
    fill_rect_rgba32(buf, w, h, IeRect::new(rect.left, rect.bottom - 1, rect.right, rect.bottom), br);
    fill_rect_rgba32(buf, w, h, IeRect::new(rect.right - 1, rect.top, rect.right, rect.bottom), br);
}

fn draw_text_in_rect_rgba32(
    buf: &mut [u8],
    w: i32,
    rect: IeRect,
    text: &str,
    color: u32,
    bold: bool,
) {
    if text.is_empty() || w <= 0 || rect.width() <= 0 || rect.height() <= 0 {
        return;
    }
    let rgba = [
        ((color >> 16) & 0xFF) as u8,
        ((color >> 8) & 0xFF) as u8,
        (color & 0xFF) as u8,
        ((color >> 24) & 0xFF) as u8,
    ];
    let style = crate::ported::text_render::TextStyle {
        size_px: 11.0,
        bold,
        italic: false,
        mono: false,
    };
    let x = rect.left + 2;
    let y = rect.top + (rect.height() - 11).max(0) / 2;
    let max_x = rect.right.min(w);
    crate::ported::text_render::draw_text_rgba32(buf, w as usize, x, y, text, rgba, style, max_x);
}

/// Render a complete Internet Explorer window (chrome + active interactive state + HTML document)
/// into a tightly packed RGBA32 pixel buffer (`width * height * 4` bytes).
pub fn render_ie_window_rgba32(
    edition: IeEdition,
    state: IeUiState,
    width: u32,
    height: u32,
) -> Vec<u8> {
    let w = width.max(1) as i32;
    let h = height.max(1) as i32;
    let mut buf = vec![0xFFu8; (w as usize) * (h as usize) * 4];
    let calls = emit_ie_draw_calls_for_viewport(edition, state, w, h);

    for call in &calls {
        match call {
            IeDrawCall::DwmCompositeGlass { rect, colorization, .. } => {
                // Base translucent glass gradient over light sky desktop backdrop
                fill_rect_rgba32(&mut buf, w, h, *rect, 0xFFD0_E4F8);
                fill_rect_rgba32(&mut buf, w, h, *rect, *colorization);
            }
            IeDrawCall::FillRect { rect, color } => {
                fill_rect_rgba32(&mut buf, w, h, *rect, *color);
            }
            IeDrawCall::FrameRect { rect, color } => {
                frame_rect_rgba32(&mut buf, w, h, *rect, *color);
            }
            IeDrawCall::DrawEdge { rect, edge_style } => {
                draw_edge_rgba32(&mut buf, w, h, *rect, *edge_style == "EDGE_SUNKEN");
            }
            IeDrawCall::RoundRect { rect, fill, stroke, .. } => {
                fill_rect_rgba32(&mut buf, w, h, *rect, *fill);
                frame_rect_rgba32(&mut buf, w, h, *rect, *stroke);
            }
            IeDrawCall::MoveToLineTo { x1, y1, x2, y2, color } => {
                let r = IeRect::new((*x1).min(*x2), (*y1).min(*y2), (*x1).max(*x2) + 1, (*y1).max(*y2) + 1);
                fill_rect_rgba32(&mut buf, w, h, r, *color);
            }
            IeDrawCall::DrawThemeBackground { class, state_id, rect, .. } => {
                let color = match (*class, *state_id) {
                    ("Window", _) => IeChromeMetrics::for_edition(edition).caption_bg,
                    ("Tab", 3) => 0xFFFF_FFFF,
                    ("Tab", 2) => 0xFFEE_F6FF,
                    ("Tab", _) => 0xFFD4_E3F3,
                    _ => IeChromeMetrics::for_edition(edition).chrome_bg,
                };
                fill_rect_rgba32(&mut buf, w, h, *rect, color);
                frame_rect_rgba32(&mut buf, w, h, *rect, IeChromeMetrics::for_edition(edition).chrome_border);
            }
            IeDrawCall::DrawThemeTextEx { text, rect, color, .. } => {
                draw_text_in_rect_rgba32(&mut buf, w, *rect, text, *color, false);
            }
            IeDrawCall::DrawTextW { rect, text, color, bold } => {
                draw_text_in_rect_rgba32(&mut buf, w, *rect, text, *color, *bold);
            }
            IeDrawCall::DrawIconEx { x, y, cx, cy, icon_id } => {
                let color = if icon_id.contains("stop_active") {
                    0xFFD0_2020
                } else if icon_id.contains("back") || icon_id.contains("forward") || icon_id.contains("go") {
                    0xFF28_9830
                } else if icon_id.contains("favorites") {
                    0xFFE8_B020
                } else if icon_id.contains("close") {
                    0xFFC8_3030
                } else {
                    0xFF20_60B0
                };
                fill_rect_rgba32(&mut buf, w, h, IeRect::xywh(*x, *y, *cx, *cy), color);
            }
            IeDrawCall::ThrobberFrameBlt { rect, animating, .. } => {
                fill_rect_rgba32(&mut buf, w, h, *rect, 0xFF00_0000);
                let inner = IeRect::new(rect.left + 6, rect.top + 6, rect.right - 6, rect.bottom - 6);
                fill_rect_rgba32(
                    &mut buf,
                    w,
                    h,
                    inner,
                    if *animating { 0xFF33_AAFF } else { 0xFF18_64C8 },
                );
            }
            IeDrawCall::ProgressBarPaint { rect, percent, fill_color } => {
                fill_rect_rgba32(&mut buf, w, h, *rect, 0xFFE6_E6E6);
                let fw = (rect.width() * (*percent as i32)) / 100;
                fill_rect_rgba32(
                    &mut buf,
                    w,
                    h,
                    IeRect::new(rect.left, rect.top, rect.left + fw, rect.bottom),
                    *fill_color,
                );
                frame_rect_rgba32(&mut buf, w, h, *rect, 0xFF80_8080);
            }
            IeDrawCall::TreeViewDrawItem { rect, label, depth, selected } => {
                if *selected {
                    fill_rect_rgba32(&mut buf, w, h, *rect, IeChromeMetrics::for_edition(edition).accent_color);
                }
                let tr = IeRect::new(rect.left + (*depth as i32) * 14 + 4, rect.top, rect.right, rect.bottom);
                draw_text_in_rect_rgba32(
                    &mut buf,
                    w,
                    tr,
                    label,
                    if *selected { 0xFFFF_FFFF } else { 0xFF00_0000 },
                    false,
                );
            }
            IeDrawCall::DwmExtendFrameIntoClientArea { .. }
            | IeDrawCall::DwmEnableBlurBehindWindow { .. }
            | IeDrawCall::TrackPopupMenuEx { .. } => {}
        }
    }

    buf
}

/// Format an `IeDrawCall` as a compact JSON object matching `tooling/golden-draws/*.json`.
pub fn draw_call_to_json(seq: usize, call: &IeDrawCall) -> String {
    let layer = call.layer().as_str();
    let api = call.api_name();
    let args = match call {
        IeDrawCall::DwmExtendFrameIntoClientArea { left, right, top, bottom } => {
            format!("{{\"margins\":[{},{},{},{}]}}", left, right, top, bottom)
        }
        IeDrawCall::DwmEnableBlurBehindWindow { blur_rect, radius } => {
            format!(
                "{{\"blur_rect\":[{},{},{},{}],\"radius\":{}}}",
                blur_rect.left, blur_rect.top, blur_rect.right, blur_rect.bottom, radius
            )
        }
        IeDrawCall::DwmCompositeGlass { rect, colorization, blur_balance } => {
            format!(
                "{{\"rect\":[{},{},{},{}],\"colorization\":\"0x{:08X}\",\"blur_balance\":{}}}",
                rect.left, rect.top, rect.right, rect.bottom, colorization, blur_balance
            )
        }
        IeDrawCall::FillRect { rect, color } | IeDrawCall::FrameRect { rect, color } => {
            format!(
                "{{\"rect\":[{},{},{},{}],\"color\":\"0x{:08X}\"}}",
                rect.left, rect.top, rect.right, rect.bottom, color
            )
        }
        IeDrawCall::DrawEdge { rect, edge_style } => {
            format!(
                "{{\"rect\":[{},{},{},{}],\"edge\":\"{}\"}}",
                rect.left, rect.top, rect.right, rect.bottom, edge_style
            )
        }
        IeDrawCall::RoundRect { rect, rx, ry, fill, stroke } => {
            format!(
                "{{\"rect\":[{},{},{},{}],\"rx\":{},\"ry\":{},\"fill\":\"0x{:08X}\",\"stroke\":\"0x{:08X}\"}}",
                rect.left, rect.top, rect.right, rect.bottom, rx, ry, fill, stroke
            )
        }
        IeDrawCall::MoveToLineTo { x1, y1, x2, y2, color } => {
            format!(
                "{{\"x1\":{},\"y1\":{},\"x2\":{},\"y2\":{},\"color\":\"0x{:08X}\"}}",
                x1, y1, x2, y2, color
            )
        }
        IeDrawCall::DrawThemeBackground { class, part_id, state_id, rect } => {
            format!(
                "{{\"class\":\"{}\",\"part_id\":{},\"state_id\":{},\"rect\":[{},{},{},{}]}}",
                class, part_id, state_id, rect.left, rect.top, rect.right, rect.bottom
            )
        }
        IeDrawCall::DrawThemeTextEx { class, part_id, state_id, text, rect, glow_size, color } => {
            format!(
                "{{\"class\":\"{}\",\"part_id\":{},\"state_id\":{},\"text\":\"{}\",\"rect\":[{},{},{},{}],\"glow_size\":{},\"color\":\"0x{:08X}\"}}",
                class, part_id, state_id, text, rect.left, rect.top, rect.right, rect.bottom, glow_size, color
            )
        }
        IeDrawCall::DrawTextW { rect, text, color, bold } => {
            format!(
                "{{\"rect\":[{},{},{},{}],\"text\":\"{}\",\"color\":\"0x{:08X}\",\"bold\":{}}}",
                rect.left, rect.top, rect.right, rect.bottom, text, color, bold
            )
        }
        IeDrawCall::DrawIconEx { x, y, cx, cy, icon_id } => {
            format!(
                "{{\"x\":{},\"y\":{},\"cx\":{},\"cy\":{},\"icon_id\":\"{}\"}}",
                x, y, cx, cy, icon_id
            )
        }
        IeDrawCall::ThrobberFrameBlt { rect, frame_index, period_ms, animating } => {
            format!(
                "{{\"rect\":[{},{},{},{}],\"frame_index\":{},\"period_ms\":{},\"animating\":{}}}",
                rect.left, rect.top, rect.right, rect.bottom, frame_index, period_ms, animating
            )
        }
        IeDrawCall::ProgressBarPaint { rect, percent, fill_color } => {
            format!(
                "{{\"rect\":[{},{},{},{}],\"percent\":{},\"fill\":\"0x{:08X}\"}}",
                rect.left, rect.top, rect.right, rect.bottom, percent, fill_color
            )
        }
        IeDrawCall::TreeViewDrawItem { rect, label, depth, selected } => {
            format!(
                "{{\"rect\":[{},{},{},{}],\"label\":\"{}\",\"depth\":{},\"selected\":{}}}",
                rect.left, rect.top, rect.right, rect.bottom, label, depth, selected
            )
        }
        IeDrawCall::TrackPopupMenuEx { rect, item_count, selected_index } => {
            format!(
                "{{\"rect\":[{},{},{},{}],\"item_count\":{},\"selected_index\":{}}}",
                rect.left, rect.top, rect.right, rect.bottom, item_count, selected_index
            )
        }
    };
    format!(
        "{{\"seq\":{},\"layer\":\"{}\",\"api\":\"{}\",\"args\":{}}}",
        seq, layer, api, args
    )
}

/// Export the IE golden-draw bundle JSON containing live IDA Pro VAs,
/// segments, NT 5.1 constants, per-era chrome metrics, and all 64 (8 eras x 8 states)
/// draw-call scenes.
pub fn export_all_editions_golden_json() -> String {
    let mut out = String::with_capacity(262_144);
    out.push_str("{\n");
    out.push_str("  \"schema\": \"vibeos.ie_golden_draw_bundle.v1\",\n");
    out.push_str("  \"generated_by\": \"vibe-win (ida-pro-mcp + NT 5.1 browseui/shdocvw)\",\n");
    out.push_str("  \"generated_at\": \"2026-12-13\",\n");
    out.push_str("  \"viewport\": [1024, 768],\n");

    // Live IDA Pro binary ground truth
    out.push_str("  \"ida_binary\": {\n");
    out.push_str("    \"path\": \"/home/dev/.cache/vibebox/rsrc/win7/pe/iexplore.exe\",\n");
    out.push_str("    \"module\": \"iexplore.exe\",\n");
    out.push_str("    \"arch\": \"x86\",\n");
    out.push_str("    \"imagebase\": \"0x400000\",\n");
    out.push_str("    \"image_size\": \"0xa6000\",\n");
    out.push_str("    \"md5\": \"2c32e3e596cfe660353753eabefb0540\",\n");
    out.push_str(&format!("    \"sha256\": \"{}\",\n", IEXPLORE_SHA256));
    out.push_str("    \"total_functions\": 208,\n");
    out.push_str("    \"total_strings\": 459,\n");
    out.push_str("    \"segments\": [\n");
    out.push_str("      {\"name\": \"HEADER\", \"start\": \"0x400000\", \"end\": \"0x401000\", \"size\": \"0x1000\", \"permissions\": \"---\"},\n");
    out.push_str("      {\"name\": \".idata\", \"start\": \"0x401000\", \"end\": \"0x40126c\", \"size\": \"0x26c\", \"permissions\": \"rx\"},\n");
    out.push_str("      {\"name\": \".text\", \"start\": \"0x40126c\", \"end\": \"0x40c000\", \"size\": \"0xad94\", \"permissions\": \"rx\"},\n");
    out.push_str("      {\"name\": \".idata\", \"start\": \"0x40c000\", \"end\": \"0x40c018\", \"size\": \"0x18\", \"permissions\": \"rw\"},\n");
    out.push_str("      {\"name\": \".data\", \"start\": \"0x40c018\", \"end\": \"0x40d000\", \"size\": \"0xfe8\", \"permissions\": \"rw\"}\n");
    out.push_str("    ],\n");
    out.push_str("    \"functions\": [\n");
    out.push_str("      {\"va\": \"0x4012a3\", \"name\": \"_wWinMain@16\", \"size\": \"0x2ab\", \"notes\": \"Entrypoint: DEP, DPI awareness, AppUserModelID, LCIE frame/tab dispatch\"},\n");
    out.push_str("      {\"va\": \"0x4018d3\", \"name\": \"GetAppIDForIE\", \"size\": \"0x2b\", \"notes\": \"Returns L\\\"Microsoft.InternetExplorer.Default\\\" (0x401900)\"},\n");
    out.push_str("      {\"va\": \"0x40194b\", \"name\": \"ThisIsATabProcess\", \"size\": \"0x4c\", \"notes\": \"Checks SCODEF:/CREDAT: command-line markers\"},\n");
    out.push_str("      {\"va\": \"0x4019d9\", \"name\": \"IsNewTabSwitchHandled\", \"size\": \"0x2f\", \"notes\": \"FindWindowExW(NULL, hwnd, L\\\"IEFrame\\\", NULL) for -newtab\"},\n");
    out.push_str("      {\"va\": \"0x401b20\", \"name\": \"IESetProcessDPIAware\", \"size\": \"0x38\", \"notes\": \"Dynamically calls user32!SetProcessDPIAware\"},\n");
    out.push_str("      {\"va\": \"0x401e8b\", \"name\": \"GetArguments\", \"size\": \"0xcc\", \"notes\": \"Parses -eval, -new, -nowait and broker GUID prefix\"},\n");
    out.push_str("      {\"va\": \"0x402d16\", \"name\": \"LCIEStartAsTabProcess\", \"size\": \"0x6\", \"notes\": \"Delay-load thunk to IEFRAME.dll\"},\n");
    out.push_str("      {\"va\": \"0x402d33\", \"name\": \"LCIEUnifiedFrame\", \"size\": \"0x6\", \"notes\": \"Queries unified frame mode from iertutil.dll\"},\n");
    out.push_str("      {\"va\": \"0x402d81\", \"name\": \"IsRightOSVer\", \"size\": \"0xae\", \"notes\": \"VerifyVersionInfoW >= 6.0 (Vista/Win7 Aero)\"},\n");
    out.push_str("      {\"va\": \"0x402fb5\", \"name\": \"LCIEStartAsFrame\", \"size\": \"0x6\", \"notes\": \"Delay-load thunk to IEFRAME.dll frame host\"},\n");
    out.push_str("      {\"va\": \"0x40708a\", \"name\": \"SendNewTabMessage\", \"size\": \"0x50\", \"notes\": \"SendMessageTimeoutW(hwnd, 0x80DA, 0, 0, SMTO_ABORTIFHUNG=2, 400ms)\"},\n");
    out.push_str("      {\"va\": \"0x407147\", \"name\": \"LaunchLoRIEModeIE\", \"size\": \"0x8e\", \"notes\": \"Protected Mode Low-Integrity broker launch\"},\n");
    out.push_str("      {\"va\": \"0x4077c5\", \"name\": \"LaunchStandardModeIE\", \"size\": \"0xe6\", \"notes\": \"CoCreateUserBroker -> CLSID_CShdocvwBroker (0x4078bc)\"},\n");
    out.push_str("      {\"va\": \"0x4097ab\", \"name\": \"IURLQualifyWithContext\", \"size\": \"0x383\", \"notes\": \"Address bar URL canonicalization and search hooks\"},\n");
    out.push_str("      {\"va\": \"0x409d4b\", \"name\": \"URLSubstitution\", \"size\": \"0x1f6\", \"notes\": \"Registry URL template expansion\"}\n");
    out.push_str("    ],\n");
    out.push_str("    \"constants\": {\n");
    out.push_str("      \"WM_IE_NEW_TAB\": \"0x80DA\",\n");
    out.push_str(&format!("      \"IE_NEW_TAB_TIMEOUT_MS\": {},\n", IE_NEW_TAB_TIMEOUT_MS));
    out.push_str(&format!("      \"IE_FRAME_WINDOW_CLASS\": \"{}\",\n", IE_FRAME_WINDOW_CLASS));
    out.push_str(&format!("      \"IE_APP_USER_MODEL_ID\": \"{}\"\n", IE_APP_USER_MODEL_ID));
    out.push_str("    }\n");
    out.push_str("  },\n");

    // NT 5.1 source ground truth
    out.push_str("  \"nt51_source_constants\": {\n");
    out.push_str("    \"sources\": [\"shell/browseui/brand.cpp\", \"shell/browseui/itbar.cpp\", \"shell/browseui/shbrows2.h\", \"shell/shdocvw/dochost.cpp\", \"shell/shdocvw/priv.h\", \"shell/shdocvw/favband.cpp\", \"shell/shdocvw/find.dlg\"],\n");
    out.push_str(&format!("    \"BRANDHEIGHT_WEBLARGE\": {},\n", BRANDHEIGHT_WEBLARGE));
    out.push_str(&format!("    \"BRANDHEIGHT_WEBSMALL\": {},\n", BRANDHEIGHT_WEBSMALL));
    out.push_str(&format!("    \"BRANDHEIGHT_WEBMICRO\": {},\n", BRANDHEIGHT_WEBMICRO));
    out.push_str(&format!("    \"THROBBER_ANIMATION_TIMER_ID\": {},\n", THROBBER_ANIMATION_TIMER_ID));
    out.push_str(&format!("    \"THROBBER_ANIMATION_PERIOD_MS\": {},\n", THROBBER_ANIMATION_PERIOD_MS));
    out.push_str(&format!("    \"THROBBER_ANIMATION_PERIOD_FAST_MS\": {},\n", THROBBER_ANIMATION_PERIOD_FAST_MS));
    out.push_str(&format!("    \"TB_SMBMP_CX\": {},\n", TB_SMBMP_CX));
    out.push_str(&format!("    \"TB_BMP_CX_CLASSIC\": {},\n", TB_BMP_CX_CLASSIC));
    out.push_str(&format!("    \"TB_BMP_CX_ALPHABITMAP\": {},\n", TB_BMP_CX_ALPHABITMAP));
    out.push_str(&format!("    \"TB_CX_SEPARATOR\": {},\n", TB_CX_SEPARATOR));
    out.push_str(&format!("    \"INFOBAR_WIDTH_CLASSIC\": {},\n", INFOBAR_WIDTH_CLASSIC));
    out.push_str(&format!("    \"INFOBAR_WIDTH_XP\": {},\n", INFOBAR_WIDTH_XP));
    out.push_str(&format!("    \"COMMBAR_HEIGHT\": {},\n", COMMBAR_HEIGHT));
    out.push_str(&format!("    \"STATUS_PANES\": {},\n", STATUS_PANES));
    out.push_str(&format!("    \"STATUS_PROGRESS_WIDTH\": {},\n", STATUS_PROGRESS_WIDTH));
    out.push_str(&format!("    \"STATUS_ICON_PANE_WIDTH\": {},\n", STATUS_ICON_PANE_WIDTH));
    out.push_str(&format!("    \"ZONES_PANE_MIN_WIDTH\": {}\n", ZONES_PANE_MIN_WIDTH));
    out.push_str("  },\n");

    // Per-edition bundles
    out.push_str("  \"editions\": [\n");
    let mut grand_total_calls = 0usize;
    for (ed_idx, edition) in IeEdition::ALL.iter().copied().enumerate() {
        let m = IeChromeMetrics::for_edition(edition);
        let mut ed_total = 0usize;
        let mut scenes_json = Vec::with_capacity(IeUiState::ALL.len());
        for state in IeUiState::ALL {
            let calls = emit_ie_draw_calls(edition, state);
            ed_total += calls.len();
            let mut gdi = 0usize;
            let mut user = 0usize;
            let mut uxt = 0usize;
            let mut dwm = 0usize;
            let mut ctl = 0usize;
            let mut call_strs = Vec::with_capacity(calls.len());
            for (seq, c) in calls.iter().enumerate() {
                match c.layer() {
                    IeDrawLayer::Gdi32 => gdi += 1,
                    IeDrawLayer::User32 => user += 1,
                    IeDrawLayer::UxTheme => uxt += 1,
                    IeDrawLayer::DwmApi => dwm += 1,
                    IeDrawLayer::ComCtl32 => ctl += 1,
                }
                call_strs.push(draw_call_to_json(seq, c));
            }
            scenes_json.push(format!(
                "        {{\"edition\":\"{}\",\"state\":\"{}\",\"call_count\":{},\"layers\":{{\"Gdi32\":{},\"User32\":{},\"UxTheme\":{},\"DwmApi\":{},\"ComCtl32\":{}}},\"calls\":[{}]}}",
                edition.slug(),
                state.slug(),
                calls.len(),
                gdi,
                user,
                uxt,
                dwm,
                ctl,
                call_strs.join(",")
            ));
        }
        grand_total_calls += ed_total;
        out.push_str("    {\n");
        out.push_str(&format!("      \"edition\": \"{}\",\n", edition.slug()));
        out.push_str(&format!("      \"display_name\": \"{}\",\n", edition.display_name()));
        out.push_str(&format!("      \"state_count\": {},\n", IeUiState::ALL.len()));
        out.push_str(&format!("      \"total_calls\": {},\n", ed_total));
        out.push_str(&format!(
            "      \"metrics\": {{\"border_px\":{},\"caption_height_px\":{},\"menu_bar_height_px\":{},\"toolbar_height_px\":{},\"address_bar_height_px\":{},\"tab_bar_height_px\":{},\"status_bar_height_px\":{},\"throbber_size_px\":{},\"toolbar_icon_px\":{},\"favorites_panel_width_px\":{},\"find_bar_height_px\":{},\"ui_font\":\"{}\",\"ui_font_pt\":{},\"uses_aero_glass\":{},\"has_tabs\":{},\"unified_nav_tab_row\":{}}},\n",
            m.border_px,
            m.caption_height_px,
            m.menu_bar_height_px,
            m.toolbar_height_px,
            m.address_bar_height_px,
            m.tab_bar_height_px,
            m.status_bar_height_px,
            m.throbber_size_px,
            m.toolbar_icon_px,
            m.favorites_panel_width_px,
            m.find_bar_height_px,
            m.ui_font,
            m.ui_font_pt,
            edition.uses_aero_glass(),
            edition.has_tabs(),
            edition.is_unified_nav_tab_row()
        ));
        out.push_str("      \"states\": [\n");
        out.push_str(&scenes_json.join(",\n"));
        out.push_str("\n      ]\n");
        out.push_str(if ed_idx + 1 < IeEdition::ALL.len() { "    },\n" } else { "    }\n" });
    }
    out.push_str("  ],\n");
    out.push_str(&format!("  \"edition_count\": {},\n", IeEdition::ALL.len()));
    out.push_str(&format!("  \"total_scenes\": {},\n", IeEdition::ALL.len() * IeUiState::ALL.len()));
    out.push_str(&format!("  \"grand_total_calls\": {}\n", grand_total_calls));
    out.push_str("}\n");
    out
}

// ============================================================================
// Authentic Windows IE Quirks & Full Interactive Browser Session
// ============================================================================

/// Keyboard shortcuts supported natively by Internet Explorer across eras.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IeShortcut {
    /// `Alt`: toggles the hidden classic Menu Bar on IE 7/8/9/11 (always shown on IE 4/5/6).
    Alt,
    /// `Ctrl+T`: opens a new tab (IE 7-11, mirrors `SendNewTabMessage` 0x80DA).
    CtrlT,
    /// `Ctrl+W`: closes the active tab (IE 7-11).
    CtrlW,
    /// `Ctrl+Tab`: cycles to the next open tab (IE 7-11).
    CtrlTab,
    /// `Ctrl+I`: toggles the Favorites side pane.
    CtrlI,
    /// `Ctrl+H`: toggles the History side pane.
    CtrlH,
    /// `Ctrl+D`: adds the active page to Favorites.
    CtrlD,
    /// `Ctrl+F`: toggles the inline Find bar (IE 7-11) or modal Find dialog (IE 4-6).
    CtrlF,
    /// `Ctrl+Shift+P`: toggles InPrivate Browsing mode (IE 8/9/11).
    CtrlShiftP,
    /// `F11`: toggles Full Screen mode (hides window caption, borders, and status bar).
    F11,
    /// `Ctrl++`: increases page zoom (50%..400%).
    CtrlPlus,
    /// `Ctrl+-`: decreases page zoom (50%..400%).
    CtrlMinus,
    /// `Ctrl+0`: resets page zoom to 100%.
    CtrlZero,
    /// `F5`: reloads the active page.
    F5,
    /// `Esc`: stops loading or closes Find bar / Internet Options.
    Esc,
}

/// Active side explorer bar pane.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IeSidePane {
    None,
    Favorites,
    History,
}

/// Internet Options -> Security tab zones.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IeSecurityZone {
    Internet,
    LocalIntranet,
    TrustedSites,
    RestrictedSites,
}

impl IeSecurityZone {
    pub const fn label(self) -> &'static str {
        match self {
            IeSecurityZone::Internet => "Internet",
            IeSecurityZone::LocalIntranet => "Local intranet",
            IeSecurityZone::TrustedSites => "Trusted sites",
            IeSecurityZone::RestrictedSites => "Restricted sites",
        }
    }
}

/// Security level slider values in `Tools -> Internet Options -> Security`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IeSecurityLevel {
    Low,
    MediumLow,
    Medium,
    MediumHigh,
    High,
}

/// State backing `Tools -> Internet Options` property sheet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IeInternetOptions {
    pub home_page: String,
    pub temp_internet_files: Vec<String>,
    pub selected_zone: IeSecurityZone,
    pub zone_levels: [IeSecurityLevel; 4],
    pub protected_mode_enabled: bool,
}

impl IeInternetOptions {
    pub fn default_for(edition: IeEdition) -> Self {
        Self {
            home_page: String::from("http://www.msn.com/"),
            temp_internet_files: vec![
                String::from("msn_home[1].htm"),
                String::from("logo[1].gif"),
                String::from("styles[1].css"),
            ],
            selected_zone: IeSecurityZone::Internet,
            zone_levels: [
                IeSecurityLevel::MediumHigh, // Internet
                IeSecurityLevel::MediumLow,  // Local intranet
                IeSecurityLevel::Medium,     // Trusted sites
                IeSecurityLevel::High,       // Restricted sites
            ],
            protected_mode_enabled: edition.has_tabs(),
        }
    }

    pub fn set_home_page(&mut self, url: &str) {
        self.home_page = String::from(url);
    }

    pub fn clear_temp_internet_files(&mut self) -> usize {
        let count = self.temp_internet_files.len();
        self.temp_internet_files.clear();
        count
    }

    pub fn zone_level(&self, zone: IeSecurityZone) -> IeSecurityLevel {
        match zone {
            IeSecurityZone::Internet => self.zone_levels[0],
            IeSecurityZone::LocalIntranet => self.zone_levels[1],
            IeSecurityZone::TrustedSites => self.zone_levels[2],
            IeSecurityZone::RestrictedSites => self.zone_levels[3],
        }
    }

    pub fn set_zone_level(&mut self, zone: IeSecurityZone, level: IeSecurityLevel) {
        let idx = match zone {
            IeSecurityZone::Internet => 0,
            IeSecurityZone::LocalIntranet => 1,
            IeSecurityZone::TrustedSites => 2,
            IeSecurityZone::RestrictedSites => 3,
        };
        self.zone_levels[idx] = level;
    }
}

/// Per-tab navigation and HTML source state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IeTabState {
    pub title: String,
    pub url: String,
    pub html_source: String,
    pub is_https: bool,
    pub is_loading: bool,
    pub is_dns_error: bool,
    pub back_stack: Vec<String>,
    pub forward_stack: Vec<String>,
}

/// Render the authentic NT 5.1 `res://shdoclc.dll/dnserror.htm` HTML document.
pub fn render_dnserror_html(failed_url: &str) -> String {
    format!(
        "<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 4.0 Transitional//EN\">\n\
<html><head><title>{}</title></head>\n\
<body bgcolor=\"#FFFFFF\" text=\"#000000\">\n\
<h1>{}</h1>\n\
<p>The page you are looking for is currently unavailable. The Web site might be experiencing technical difficulties, or you may need to adjust your browser settings.</p>\n\
<hr>\n\
<ul>\n\
  <li>Click the <b>Refresh</b> button, or try again later.</li>\n\
  <li>If you typed the page address in the Address bar, make sure that it is spelled correctly: <code>{}</code>.</li>\n\
  <li>To check your connection settings, click the <b>Tools</b> menu, and then click <b>Internet Options</b>.</li>\n\
</ul>\n\
<h2>Cannot find server or DNS Error<br>Internet Explorer</h2>\n\
</body></html>\n",
        DNS_ERROR_TITLE, DNS_ERROR_HEADING, failed_url
    )
}

/// Authentic stateful Internet Explorer browser session supporting all Windows quirks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IeBrowserSession {
    pub edition: IeEdition,
    pub tabs: Vec<IeTabState>,
    pub active_tab: usize,
    pub menu_bar_visible: bool,
    pub inprivate_mode: bool,
    pub full_screen: bool,
    pub zoom_percent: u16,
    pub side_pane: IeSidePane,
    pub find_bar_open: bool,
    pub find_query: String,
    pub internet_options_open: bool,
    pub internet_options: IeInternetOptions,
    pub favorites: Vec<(String, String)>,
    pub history: Vec<(String, String)>,
}

impl IeBrowserSession {
    pub fn new(edition: IeEdition) -> Self {
        let home = "http://www.msn.com/";
        let home_html = format!(
            "<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 4.01 Transitional//EN\">\n\
<html><head><title>{}</title></head>\n\
<body><h1>Welcome to Microsoft Internet Explorer</h1>\n\
<p><a href=\"http://www.msn.com/\">MSN Home</a></p></body></html>\n",
            edition.window_title()
        );
        Self {
            edition,
            tabs: vec![IeTabState {
                title: String::from("MSN.com - Home"),
                url: String::from(home),
                html_source: home_html,
                is_https: false,
                is_loading: false,
                is_dns_error: false,
                back_stack: Vec::new(),
                forward_stack: Vec::new(),
            }],
            active_tab: 0,
            menu_bar_visible: edition.has_menu_bar_by_default(),
            inprivate_mode: false,
            full_screen: false,
            zoom_percent: 100,
            side_pane: IeSidePane::None,
            find_bar_open: false,
            find_query: String::new(),
            internet_options_open: false,
            internet_options: IeInternetOptions::default_for(edition),
            favorites: vec![
                (String::from("MSN.com"), String::from("http://www.msn.com/")),
                (
                    String::from("Microsoft Windows Update"),
                    String::from("http://windowsupdate.microsoft.com/"),
                ),
            ],
            history: vec![(String::from("MSN.com - Home"), String::from(home))],
        }
    }

    pub fn active(&self) -> &IeTabState {
        &self.tabs[self.active_tab]
    }

    pub fn active_mut(&mut self) -> &mut IeTabState {
        &mut self.tabs[self.active_tab]
    }

    /// Navigate the active tab to a URL (records history unless InPrivate Browsing is active).
    pub fn navigate(&mut self, url: &str, title: &str, html: &str) {
        let prev = self.active().url.clone();
        let tab = self.active_mut();
        if !prev.is_empty() && prev != url {
            tab.back_stack.push(prev);
            tab.forward_stack.clear();
        }
        tab.url = String::from(url);
        tab.title = String::from(title);
        tab.html_source = String::from(html);
        tab.is_https = url.starts_with("https://");
        tab.is_dns_error = false;
        tab.is_loading = false;
        if !self.inprivate_mode {
            self.history.push((String::from(title), String::from(url)));
            self.internet_options
                .temp_internet_files
                .push(format!("cache_{}.htm", self.history.len()));
        }
    }

    /// Trigger the authentic NT 5.1 `res://shdoclc.dll/dnserror.htm` error page.
    pub fn navigate_dns_error(&mut self, failed_url: &str) {
        let html = render_dnserror_html(failed_url);
        let tab = self.active_mut();
        tab.url = String::from(DNS_ERROR_URL);
        tab.title = String::from(DNS_ERROR_TITLE);
        tab.html_source = html;
        tab.is_https = false;
        tab.is_dns_error = true;
        tab.is_loading = false;
    }

    /// `View -> Source`: returns the raw HTML of the active tab for Notepad.
    pub fn view_source_for_notepad(&self) -> String {
        self.active().html_source.clone()
    }

    /// `Tools -> Internet Options`: opens the Internet Options dialog state.
    pub fn open_internet_options(&mut self) {
        self.internet_options_open = true;
    }

    /// Cycle zoom level when clicking the `100%` Zoom control in the status bar.
    pub fn cycle_status_bar_zoom(&mut self) -> u16 {
        self.zoom_percent = match self.zoom_percent {
            100 => 125,
            125 => 150,
            _ => 100,
        };
        self.zoom_percent
    }

    /// Handle authentic Internet Explorer keyboard shortcuts.
    pub fn handle_shortcut(&mut self, key: IeShortcut) {
        match key {
            IeShortcut::Alt => {
                // On IE 7/8/9/11, Alt toggles the hidden classic Menu Bar
                if !self.edition.has_menu_bar_by_default() {
                    self.menu_bar_visible = !self.menu_bar_visible;
                }
            }
            IeShortcut::CtrlT => {
                if self.edition.has_tabs() {
                    let idx = self.tabs.len() + 1;
                    self.tabs.push(IeTabState {
                        title: String::from("New Tab"),
                        url: String::from("about:tabs"),
                        html_source: String::from("<html><head><title>New Tab</title></head><body><h1>New Tab</h1></body></html>"),
                        is_https: false,
                        is_loading: false,
                        is_dns_error: false,
                        back_stack: Vec::new(),
                        forward_stack: Vec::new(),
                    });
                    self.active_tab = idx - 1;
                }
            }
            IeShortcut::CtrlW => {
                if self.edition.has_tabs() && self.tabs.len() > 1 {
                    self.tabs.remove(self.active_tab);
                    if self.active_tab >= self.tabs.len() {
                        self.active_tab = self.tabs.len() - 1;
                    }
                }
            }
            IeShortcut::CtrlTab => {
                if self.edition.has_tabs() && self.tabs.len() > 1 {
                    self.active_tab = (self.active_tab + 1) % self.tabs.len();
                }
            }
            IeShortcut::CtrlI => {
                self.side_pane = if self.side_pane == IeSidePane::Favorites {
                    IeSidePane::None
                } else {
                    IeSidePane::Favorites
                };
            }
            IeShortcut::CtrlH => {
                self.side_pane = if self.side_pane == IeSidePane::History {
                    IeSidePane::None
                } else {
                    IeSidePane::History
                };
            }
            IeShortcut::CtrlD => {
                let entry = (self.active().title.clone(), self.active().url.clone());
                if !self.favorites.iter().any(|(_, u)| u == &entry.1) {
                    self.favorites.push(entry);
                }
            }
            IeShortcut::CtrlF => {
                self.find_bar_open = !self.find_bar_open;
            }
            IeShortcut::CtrlShiftP => {
                if self.edition.has_tabs() {
                    self.inprivate_mode = !self.inprivate_mode;
                }
            }
            IeShortcut::F11 => {
                self.full_screen = !self.full_screen;
            }
            IeShortcut::CtrlPlus => {
                self.zoom_percent = (self.zoom_percent + 25).min(400);
            }
            IeShortcut::CtrlMinus => {
                self.zoom_percent = self.zoom_percent.saturating_sub(25).max(50);
            }
            IeShortcut::CtrlZero => {
                self.zoom_percent = 100;
            }
            IeShortcut::F5 => {
                self.active_mut().is_loading = true;
            }
            IeShortcut::Esc => {
                self.active_mut().is_loading = false;
                self.find_bar_open = false;
                self.internet_options_open = false;
            }
        }
    }

    /// Emit live draw calls reflecting all active session quirks (Alt menu bar,
    /// InPrivate badge, Full Screen F11, History pane, Zoom %, dnserror.htm, Internet Options).
    pub fn emit_session_draw_calls(&self, viewport_w: i32, viewport_h: i32) -> Vec<IeDrawCall> {
        if self.full_screen {
            let full_rect = IeRect::new(0, 0, viewport_w.max(640), viewport_h.max(480));
            return vec![
                IeDrawCall::FillRect {
                    rect: full_rect,
                    color: 0xFFFF_FFFF,
                },
                IeDrawCall::DrawTextW {
                    rect: IeRect::xywh(24, 24, 520, 28),
                    text: self.active().title.clone(),
                    color: 0xFF00_3366,
                    bold: true,
                },
            ];
        }

        let base_state = if self.find_bar_open {
            IeUiState::FindBarOpen
        } else if self.side_pane == IeSidePane::Favorites {
            IeUiState::FavoritesPanelOpen
        } else if self.active().is_loading {
            IeUiState::PageLoading
        } else if self.tabs.len() >= 3 {
            IeUiState::MultiTabHoverNewTab
        } else {
            IeUiState::Idle
        };

        let mut calls = emit_ie_draw_calls_for_viewport(self.edition, base_state, viewport_w, viewport_h);
        let layout = compute_ie_layout(self.edition, base_state, viewport_w, viewport_h);
        let m = layout.metrics;

        // Alt-toggled classic Menu Bar on IE 7/8/9/11
        if self.menu_bar_visible && !self.edition.has_menu_bar_by_default() {
            let bar_r = IeRect::new(
                layout.window_rect.left + m.border_px,
                layout.document_rect.top,
                layout.window_rect.right - m.border_px,
                layout.document_rect.top + 20,
            );
            calls.push(IeDrawCall::FillRect {
                rect: bar_r,
                color: m.chrome_bg,
            });
            let mut mx = bar_r.left + 8;
            for label in ["File", "Edit", "View", "Favorites", "Tools", "Help"] {
                calls.push(IeDrawCall::DrawTextW {
                    rect: IeRect::xywh(mx, bar_r.top + 2, 48, 16),
                    text: String::from(label),
                    color: 0xFF00_0000,
                    bold: false,
                });
                mx += 48;
            }
        }

        // Ctrl+Shift+P InPrivate badge
        if self.inprivate_mode {
            let badge = IeRect::xywh(
                layout.address_input_rect.left + 2,
                layout.address_input_rect.top + 2,
                68,
                layout.address_input_rect.height() - 4,
            );
            calls.push(IeDrawCall::FillRect {
                rect: badge,
                color: 0xFF1F_4E79,
            });
            calls.push(IeDrawCall::DrawTextW {
                rect: badge,
                text: String::from("InPrivate"),
                color: 0xFFFF_FFFF,
                bold: true,
            });
        }

        // Ctrl+H History side pane
        if self.side_pane == IeSidePane::History {
            let hist_r = IeRect::new(
                layout.window_rect.left + m.border_px,
                layout.document_rect.top,
                layout.window_rect.left + m.border_px + m.favorites_panel_width_px,
                layout.document_rect.bottom,
            );
            calls.push(IeDrawCall::FillRect {
                rect: hist_r,
                color: m.chrome_bg,
            });
            calls.push(IeDrawCall::FrameRect {
                rect: hist_r,
                color: m.chrome_border,
            });
            calls.push(IeDrawCall::DrawTextW {
                rect: IeRect::xywh(hist_r.left + 8, hist_r.top + 6, 120, 18),
                text: String::from("History"),
                color: 0xFF00_0000,
                bold: true,
            });
            for (i, group) in ["Today", "Yesterday", "Last Week"].iter().enumerate() {
                calls.push(IeDrawCall::TreeViewDrawItem {
                    rect: IeRect::xywh(hist_r.left + 8, hist_r.top + 30 + (i as i32) * 24, hist_r.width() - 16, 22),
                    label: String::from(*group),
                    depth: 0,
                    selected: i == 0,
                });
            }
        }

        // Authentic res://shdoclc.dll/dnserror.htm overlay in document viewport
        if self.active().is_dns_error {
            calls.push(IeDrawCall::FillRect {
                rect: layout.document_rect,
                color: 0xFFFF_FFFF,
            });
            calls.push(IeDrawCall::DrawIconEx {
                x: layout.document_rect.left + 28,
                y: layout.document_rect.top + 28,
                cx: 24,
                cy: 24,
                icon_id: "shdoclc_pagerror",
            });
            calls.push(IeDrawCall::DrawTextW {
                rect: IeRect::xywh(layout.document_rect.left + 62, layout.document_rect.top + 30, 420, 26),
                text: String::from(DNS_ERROR_HEADING),
                color: 0xFF00_0000,
                bold: true,
            });
            calls.push(IeDrawCall::DrawTextW {
                rect: IeRect::xywh(layout.document_rect.left + 62, layout.document_rect.top + 96, 420, 22),
                text: String::from("Cannot find server or DNS Error"),
                color: 0xFF33_3333,
                bold: false,
            });
        }

        // Dynamic zoom label when != 100%
        if !layout.status_zoom_rect.is_empty() && self.zoom_percent != 100 {
            calls.push(IeDrawCall::FillRect {
                rect: layout.status_zoom_rect,
                color: m.chrome_bg,
            });
            calls.push(IeDrawCall::DrawTextW {
                rect: IeRect::new(
                    layout.status_zoom_rect.left + 14,
                    layout.status_zoom_rect.top + 3,
                    layout.status_zoom_rect.right - 2,
                    layout.status_zoom_rect.bottom - 2,
                ),
                text: format!("{}%", self.zoom_percent),
                color: 0xFF00_0000,
                bold: false,
            });
        }

        // Tools -> Internet Options property sheet overlay
        if self.internet_options_open {
            let dlg = IeRect::xywh(
                (viewport_w - 412) / 2,
                (viewport_h - 446) / 2,
                412,
                446,
            );
            calls.push(IeDrawCall::FillRect {
                rect: dlg,
                color: m.chrome_bg,
            });
            calls.push(IeDrawCall::DrawEdge {
                rect: dlg,
                edge_style: "EDGE_RAISED",
            });
            calls.push(IeDrawCall::FillRect {
                rect: IeRect::new(dlg.left + 2, dlg.top + 2, dlg.right - 2, dlg.top + 24),
                color: m.caption_bg,
            });
            calls.push(IeDrawCall::DrawTextW {
                rect: IeRect::xywh(dlg.left + 8, dlg.top + 5, 200, 18),
                text: String::from("Internet Options"),
                color: m.caption_fg,
                bold: true,
            });
            calls.push(IeDrawCall::DrawTextW {
                rect: IeRect::xywh(dlg.left + 16, dlg.top + 64, 380, 20),
                text: format!("Home page: {}", self.internet_options.home_page),
                color: 0xFF00_0000,
                bold: false,
            });
            calls.push(IeDrawCall::DrawTextW {
                rect: IeRect::xywh(dlg.left + 16, dlg.top + 96, 380, 20),
                text: format!(
                    "Temporary Internet Files: {} items | Security Zone: {}",
                    self.internet_options.temp_internet_files.len(),
                    self.internet_options.selected_zone.label()
                ),
                color: 0xFF00_0000,
                bold: false,
            });
        }

        calls
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_ida_and_nt51_ground_truth_constants() {
        assert_eq!(IEXPLORE_IMAGEBASE, 0x0040_0000);
        assert_eq!(VA_WWINMAIN, 0x0040_12A3);
        assert_eq!(VA_SEND_NEW_TAB_MESSAGE, 0x0040_708A);
        assert_eq!(WM_IE_NEW_TAB, 0x80DA);
        assert_eq!(IE_NEW_TAB_TIMEOUT_MS, 400);
        assert_eq!(IE_FRAME_WINDOW_CLASS, "IEFrame");
        assert_eq!(BRANDHEIGHT_WEBLARGE, 38);
        assert_eq!(THROBBER_ANIMATION_PERIOD_MS, 30);
        assert_eq!(INFOBAR_WIDTH_CLASSIC, 204);
        assert_eq!(INFOBAR_WIDTH_XP, 277);
        assert_eq!(STATUS_PANES, 6);
        assert_eq!(STATUS_PROGRESS_WIDTH, 100);
        assert_eq!(STATUS_ICON_PANE_WIDTH, 24);
    }

    #[test]
    fn test_all_64_edition_state_scenes_emit_valid_calls() {
        let mut total_calls = 0usize;
        for edition in IeEdition::ALL {
            for state in IeUiState::ALL {
                let calls = emit_ie_draw_calls(edition, state);
                assert!(
                    calls.len() >= 20,
                    "{} {:?} emitted too few calls: {}",
                    edition.slug(),
                    state,
                    calls.len()
                );
                total_calls += calls.len();

                if edition.uses_aero_glass() {
                    assert!(
                        calls.iter().any(|c| matches!(c, IeDrawCall::DwmCompositeGlass { .. })),
                        "{} must emit DwmCompositeGlass",
                        edition.slug()
                    );
                }
                if state == IeUiState::PageLoading {
                    assert!(
                        calls.iter().any(|c| matches!(c, IeDrawCall::ProgressBarPaint { percent: 64, .. })),
                        "{} PageLoading must emit ProgressBarPaint",
                        edition.slug()
                    );
                    if edition.has_throbber() {
                        assert!(
                            calls.iter().any(|c| matches!(c, IeDrawCall::ThrobberFrameBlt { animating: true, .. })),
                            "{} PageLoading must animate throbber",
                            edition.slug()
                        );
                    }
                }
                if state == IeUiState::ContextMenuOpen {
                    assert!(
                        calls.iter().any(|c| matches!(c, IeDrawCall::TrackPopupMenuEx { .. })),
                        "{} ContextMenuOpen must emit TrackPopupMenuEx",
                        edition.slug()
                    );
                }
            }
        }
        assert!(total_calls >= 2000, "expected >= 2000 total calls across 64 scenes, got {}", total_calls);
    }

    #[test]
    fn test_hit_testing_classic_luna_aero_and_flat() {
        for edition in IeEdition::ALL {
            let idle = compute_ie_layout(edition, IeUiState::Idle, 1024, 768);
            let (cx, cy) = idle.btn_close.center();
            assert_eq!(hit_test_ie(edition, IeUiState::Idle, 1024, 768, cx, cy), IeHitTarget::CaptionClose);

            let (bx, by) = idle.btn_back.center();
            assert_eq!(hit_test_ie(edition, IeUiState::Idle, 1024, 768, bx, by), IeHitTarget::BackButton);

            let (ax, ay) = idle.address_input_rect.center();
            assert_eq!(hit_test_ie(edition, IeUiState::Idle, 1024, 768, ax, ay), IeHitTarget::AddressBarInput);

            let (lx, ly) = idle.document_links[0].rect.center();
            assert_eq!(hit_test_ie(edition, IeUiState::Idle, 1024, 768, lx, ly), IeHitTarget::DocumentLink(0));

            if edition.has_tabs() {
                let mt = compute_ie_layout(edition, IeUiState::MultiTabHoverNewTab, 1024, 768);
                let (tx, ty) = mt.tabs[1].rect.center();
                assert_eq!(
                    hit_test_ie(edition, IeUiState::MultiTabHoverNewTab, 1024, 768, tx, ty),
                    IeHitTarget::Tab(1)
                );
                let (tcx, tcy) = mt.tabs[1].close_rect.center();
                assert_eq!(
                    hit_test_ie(edition, IeUiState::MultiTabHoverNewTab, 1024, 768, tcx, tcy),
                    IeHitTarget::TabClose(1)
                );
                let (nx, ny) = mt.new_tab_btn.center();
                assert_eq!(
                    hit_test_ie(edition, IeUiState::MultiTabHoverNewTab, 1024, 768, nx, ny),
                    IeHitTarget::NewTabButton
                );
            }

            if edition.has_throbber() {
                let (thx, thy) = idle.throbber_rect.center();
                assert_eq!(hit_test_ie(edition, IeUiState::Idle, 1024, 768, thx, thy), IeHitTarget::Throbber);
            }

            // Favorites panel hit test
            let fav = compute_ie_layout(edition, IeUiState::FavoritesPanelOpen, 1024, 768);
            let (fx, fy) = fav.favorites_items[1].rect.center();
            assert_eq!(
                hit_test_ie(edition, IeUiState::FavoritesPanelOpen, 1024, 768, fx, fy),
                IeHitTarget::FavoritesItem(1)
            );

            // Context menu hit test
            let ctx = compute_ie_layout(edition, IeUiState::ContextMenuOpen, 1024, 768);
            let (mx, my) = ctx.context_menu_items[2].rect.center();
            assert_eq!(
                hit_test_ie(edition, IeUiState::ContextMenuOpen, 1024, 768, mx, my),
                IeHitTarget::ContextMenuItem(2)
            );

            // Find bar hit test
            let find = compute_ie_layout(edition, IeUiState::FindBarOpen, 1024, 768);
            let (fix, fiy) = find.find_input_rect.center();
            assert_eq!(
                hit_test_ie(edition, IeUiState::FindBarOpen, 1024, 768, fix, fiy),
                IeHitTarget::FindBarInput
            );
        }
    }

    #[test]
    fn test_rgba32_renderer_produces_distinct_non_blank_frames() {
        let ie6 = render_ie_window_rgba32(IeEdition::Ie6XpLuna, IeUiState::Idle, 640, 480);
        let ie8_idle = render_ie_window_rgba32(IeEdition::Ie8Aero, IeUiState::Idle, 640, 480);
        let ie8_load = render_ie_window_rgba32(IeEdition::Ie8Aero, IeUiState::PageLoading, 640, 480);
        let ie11 = render_ie_window_rgba32(IeEdition::Ie11Flat, IeUiState::MultiTabHoverNewTab, 640, 480);

        assert_eq!(ie6.len(), 640 * 480 * 4);
        assert_eq!(ie8_idle.len(), 640 * 480 * 4);
        assert_ne!(ie6, ie8_idle, "IE6 Luna and IE8 Aero frames must differ");
        assert_ne!(ie8_idle, ie8_load, "IE8 Idle and PageLoading frames must differ");
        assert_ne!(ie8_idle, ie11, "IE8 Aero and IE11 Flat frames must differ");
    }

    #[test]
    fn test_authentic_windows_ie_quirks_and_shortcuts() {
        // IE6 Classic/XP: Links >> bar + green Go button + throbber + dnserror.htm
        let ie6_layout = compute_ie_layout(IeEdition::Ie6XpLuna, IeUiState::Idle, 1024, 768);
        assert!(!ie6_layout.links_bar_rect.is_empty());
        assert!(!ie6_layout.address_go_btn.is_empty());
        assert!(!ie6_layout.throbber_rect.is_empty());
        let (lx, ly) = ie6_layout.links_bar_rect.center();
        assert_eq!(
            hit_test_ie(IeEdition::Ie6XpLuna, IeUiState::Idle, 1024, 768, lx, ly),
            IeHitTarget::LinksBarChevron
        );

        let mut ie6 = IeBrowserSession::new(IeEdition::Ie6XpLuna);
        assert!(ie6.menu_bar_visible, "IE6 shows classic Menu Bar by default");
        ie6.navigate_dns_error("http://does-not-exist.invalid/");
        assert_eq!(ie6.active().url, DNS_ERROR_URL);
        let src = ie6.view_source_for_notepad();
        assert!(src.contains(DNS_ERROR_HEADING));
        assert!(src.contains("Cannot find server or DNS Error"));
        let err_calls = ie6.emit_session_draw_calls(1024, 768);
        assert!(err_calls.iter().any(|c| matches!(c, IeDrawCall::DrawTextW { text, .. } if text == DNS_ERROR_HEADING)));

        // IE8 Win7 Aero: Alt menu toggle, Ctrl+T/W/Tab, Ctrl+I/H/D/F, Ctrl+Shift+P, F11, Zoom, Internet Options
        let mut ie8 = IeBrowserSession::new(IeEdition::Ie8Aero);
        assert!(!ie8.menu_bar_visible, "IE8 hides classic Menu Bar by default");
        ie8.handle_shortcut(IeShortcut::Alt);
        assert!(ie8.menu_bar_visible, "Alt toggles hidden Menu Bar on IE8");

        ie8.handle_shortcut(IeShortcut::CtrlT);
        assert_eq!(ie8.tabs.len(), 2);
        assert_eq!(ie8.active_tab, 1);
        ie8.handle_shortcut(IeShortcut::CtrlTab);
        assert_eq!(ie8.active_tab, 0);
        ie8.handle_shortcut(IeShortcut::CtrlW);
        assert_eq!(ie8.tabs.len(), 1);

        ie8.handle_shortcut(IeShortcut::CtrlI);
        assert_eq!(ie8.side_pane, IeSidePane::Favorites);
        ie8.handle_shortcut(IeShortcut::CtrlH);
        assert_eq!(ie8.side_pane, IeSidePane::History);
        let hist_calls = ie8.emit_session_draw_calls(1024, 768);
        assert!(hist_calls.iter().any(|c| matches!(c, IeDrawCall::TreeViewDrawItem { label, .. } if label == "Today")));

        ie8.navigate("https://example.com/", "Example Domain", "<html><body>Example</body></html>");
        assert!(ie8.active().is_https);
        let fav_before = ie8.favorites.len();
        ie8.handle_shortcut(IeShortcut::CtrlD);
        assert_eq!(ie8.favorites.len(), fav_before + 1);
        assert!(ie8.view_source_for_notepad().contains("Example"));

        // InPrivate Browsing (Ctrl+Shift+P) suppresses history recording
        ie8.handle_shortcut(IeShortcut::CtrlShiftP);
        assert!(ie8.inprivate_mode);
        let hist_before = ie8.history.len();
        ie8.navigate("https://private.example/", "Private", "<html></html>");
        assert_eq!(ie8.history.len(), hist_before, "InPrivate must not record history");
        let priv_calls = ie8.emit_session_draw_calls(1024, 768);
        assert!(priv_calls.iter().any(|c| matches!(c, IeDrawCall::DrawTextW { text, .. } if text == "InPrivate")));

        // Ctrl+F Find bar
        ie8.handle_shortcut(IeShortcut::CtrlF);
        assert!(ie8.find_bar_open);

        // Tools -> Internet Options (Home Page, Clear Temp Files, Security Zones)
        ie8.open_internet_options();
        assert!(ie8.internet_options_open);
        ie8.internet_options.set_home_page("https://vibeos.local/");
        ie8.internet_options.set_zone_level(IeSecurityZone::TrustedSites, IeSecurityLevel::Low);
        assert_eq!(ie8.internet_options.zone_level(IeSecurityZone::TrustedSites), IeSecurityLevel::Low);
        let cleared = ie8.internet_options.clear_temp_internet_files();
        assert!(cleared >= 3);
        assert!(ie8.internet_options.temp_internet_files.is_empty());
        let opt_calls = ie8.emit_session_draw_calls(1024, 768);
        assert!(opt_calls.iter().any(|c| matches!(c, IeDrawCall::DrawTextW { text, .. } if text == "Internet Options")));

        // Status bar 100% Zoom control + hit test + keyboard shortcuts
        let ie8_layout = compute_ie_layout(IeEdition::Ie8Aero, IeUiState::Idle, 1024, 768);
        let (zx, zy) = ie8_layout.status_zoom_rect.center();
        assert_eq!(
            hit_test_ie(IeEdition::Ie8Aero, IeUiState::Idle, 1024, 768, zx, zy),
            IeHitTarget::StatusZoomButton
        );
        assert_eq!(ie8.zoom_percent, 100);
        assert_eq!(ie8.cycle_status_bar_zoom(), 125);
        ie8.handle_shortcut(IeShortcut::CtrlPlus);
        assert_eq!(ie8.zoom_percent, 150);
        ie8.handle_shortcut(IeShortcut::CtrlZero);
        assert_eq!(ie8.zoom_percent, 100);

        // F11 Full Screen collapses chrome to document only
        ie8.handle_shortcut(IeShortcut::F11);
        assert!(ie8.full_screen);
        let fs_calls = ie8.emit_session_draw_calls(1024, 768);
        assert_eq!(fs_calls.len(), 2);
    }
}
