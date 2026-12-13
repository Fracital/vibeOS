#![forbid(unsafe_code)]

//! Wave 273: IDA Pro + NT 5.1 Draw-Call Parity Audit & Exact Draw-Call Emitters
//! for Control Panel and Inbox Apps Across Every Windows Edition.
//!
//! Verified directly against:
//! - NT 5.1 XPSP1 `shell/shell32/shell32.rc` (`IDS_CPCAT_*`, `IDS_CP_PICKCATEGORY`,
//!   `IDS_CPTASK_SWITCHTOCLASSICVIEW_TITLE`, `IDS_CPTASK_WINDOWSUPDATE_TITLE`,
//!   `IDS_CPTASK_HELPANDSUPPORT_TITLE`, `IDS_CPL_*`)
//! - NT 5.1 XPSP1 `shell/shell32/cpview.uix` (`CategoryList` `gridlayout(5,2)`,
//!   `CategoryView`, `BannerSS`, `DirectiveSS`, `CategoryListItemSS`)
//! - NT 5.1 XPSP1 `shell/shell32/cpview.cpp` (`CCplView::_DisplayIndexToCategoryIndex`)
//! - NT 5.1 XPSP1 `shell/shell32/selfreg.inx` (`SCID_CONTROLPANELCATEGORY` 0x0..0x9)
//! - NT 5.1 XPSP1 `shell/themes/themedir/shellstyle/cpstyle_common.uix` and
//!   `shellstyle/{blue,classic,metallic}/cpstyle.uix`
//! - Windows 7 `shell32.dll` DUIXML (`ControlPanelCategoryModule`, `HomePagePanel`,
//!   `AllItemsPanel`, `CategoryOrAppletSection`, `AppletSectionSmall`,
//!   `CategoryPanelStyle` with `dtb(ControlPanel,2,0)`, `gtc(ControlPanelStyle,5,0,3803)`,
//!   `gtc(ControlPanelStyle,11,1,3803)`, `gtc(ControlPanelStyle,10,1,3803)`)
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

// ============================================================================
// Win32 / UxTheme / DWM Constants
// ============================================================================

pub mod draw_flags {
    pub const BDR_RAISEDOUTER: u32 = 0x0001;
    pub const BDR_SUNKENOUTER: u32 = 0x0002;
    pub const BDR_RAISEDINNER: u32 = 0x0004;
    pub const BDR_SUNKENINNER: u32 = 0x0008;
    pub const EDGE_RAISED: u32 = BDR_RAISEDOUTER | BDR_RAISEDINNER;
    pub const EDGE_SUNKEN: u32 = BDR_SUNKENOUTER | BDR_SUNKENINNER;
    pub const EDGE_ETCHED: u32 = BDR_SUNKENOUTER | BDR_RAISEDINNER;
    pub const BF_RECT: u32 = 0x000F;

    pub const DFC_CAPTION: u32 = 1;
    pub const DFC_BUTTON: u32 = 4;
    pub const DFCS_CAPTIONCLOSE: u32 = 0x0000;
    pub const DFCS_CAPTIONMIN: u32 = 0x0001;
    pub const DFCS_CAPTIONMAX: u32 = 0x0002;
    pub const DFCS_BUTTONPUSH: u32 = 0x0010;

    pub const DT_LEFT: u32 = 0x0000;
    pub const DT_CENTER: u32 = 0x0001;
    pub const DT_RIGHT: u32 = 0x0002;
    pub const DT_VCENTER: u32 = 0x0004;
    pub const DT_WORDBREAK: u32 = 0x0010;
    pub const DT_SINGLELINE: u32 = 0x0020;
    pub const DT_END_ELLIPSIS: u32 = 0x8000;

    // UxTheme ControlPanel / ControlPanelStyle parts from Win7 shell32.dll DUIXML
    pub const CPANEL_NAVIGATIONPANE: i32 = 1;
    pub const CPANEL_CONTENTPANE: i32 = 2;
    pub const CPANEL_TITLE: i32 = 5;
    pub const CPANEL_BODYTEXT: i32 = 9;
    pub const CPANEL_CONTENTLINK: i32 = 10;
    pub const CPANEL_SECTIONTITLELINK: i32 = 11;

    pub const CPSTL_NORMAL: i32 = 1;
    pub const CPSTL_HOT: i32 = 2;
    pub const CPCL_NORMAL: i32 = 1;
    pub const CPCL_HOT: i32 = 2;

    pub const LVP_LISTITEM: i32 = 1;
    pub const LISS_HOT: i32 = 2;
    pub const COMMANDMODULE_SEPARATOR: i32 = 11;
}

/// NT 5.1 `SCID_CONTROLPANELCATEGORY` identifiers from `shell/shell32/selfreg.inx`.
pub mod scid_category {
    pub const OTHER: u32 = 0x0000_0000;
    pub const APPEARANCE: u32 = 0x0000_0001;
    pub const HARDWARE: u32 = 0x0000_0002;
    pub const NETWORK: u32 = 0x0000_0003;
    pub const SOUNDS: u32 = 0x0000_0004;
    pub const PERFMAINT: u32 = 0x0000_0005;
    pub const REGIONAL: u32 = 0x0000_0006;
    pub const ACCESSIBILITY: u32 = 0x0000_0007;
    pub const ARP: u32 = 0x0000_0008;
    pub const ACCOUNTS: u32 = 0x0000_0009;
    pub const NONE: u32 = 0xFFFF_FFFF;
}

/// NT 5.1 `shell/themes/themedir/shellstyle/blue/cpstyle.uix` reference palette.
pub mod nt51_luna_cpstyle {
    use super::Rgb;

    pub const BANNER_GRADIENT_START: Rgb = Rgb(51, 102, 204); // #3366CC
    pub const BANNER_GRADIENT_END: Rgb = Rgb(99, 117, 214); // #6375D6
    pub const CATEGORY_LIST_BG_BLUE: Rgb = Rgb(99, 117, 214); // #6375D6
    pub const DIRECTIVE_COLOR_BLUE: Rgb = Rgb(214, 223, 245); // #D6DFF5
    pub const TASK_PANE_GRADIENT_TOP: Rgb = Rgb(123, 162, 231); // #7BA2E7
    pub const TASK_PANE_GRADIENT_BOTTOM: Rgb = Rgb(99, 117, 214); // #6375D6
    pub const TASK_CARD_HEADER_START: Rgb = Rgb(255, 255, 255); // #FFFFFF
    pub const TASK_CARD_HEADER_END: Rgb = Rgb(198, 211, 247); // #C6D3F7
    pub const TASK_CARD_BODY_BG: Rgb = Rgb(214, 223, 247); // #D6DFF7
    pub const TASK_LINK_BLUE: Rgb = Rgb(33, 93, 198); // #215DC6
    pub const TASK_LINK_HOT: Rgb = Rgb(66, 142, 255); // #428EFF
    pub const CATEGORY_HEADING_BLUE: Rgb = Rgb(0, 51, 153); // #003399
}

// ============================================================================
// Core Geometry, Color, Typography, and Edition Types
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rgb(pub u8, pub u8, pub u8);

impl Rgb {
    pub const WHITE: Rgb = Rgb(255, 255, 255);
    pub const BLACK: Rgb = Rgb(0, 0, 0);
    pub const CLASSIC_FACE: Rgb = Rgb(192, 192, 192); // #C0C0C0
    pub const WIN2K_FACE: Rgb = Rgb(212, 208, 200); // #D4D0C8
    pub const CLASSIC_SHADOW: Rgb = Rgb(128, 128, 128); // #808080
    pub const CLASSIC_DARK_SHADOW: Rgb = Rgb(64, 64, 64); // #404040
    pub const CLASSIC_NAVY: Rgb = Rgb(0, 0, 128); // #000080
    pub const WIN2K_NAVY: Rgb = Rgb(10, 36, 106); // #0A246A
    pub const XP_TITLE_BLUE: Rgb = Rgb(0, 84, 227); // #0054E3
    pub const XP_TITLE_BLUE_END: Rgb = Rgb(61, 149, 255); // #3D95FF
    pub const XP_HEADING_BLUE: Rgb = Rgb(0, 51, 153); // #003399
    pub const WIN7_HEADING_BLUE: Rgb = Rgb(0, 51, 153); // #003399
    pub const WIN7_CAT_GREEN: Rgb = Rgb(0, 102, 0); // #006600
    pub const WIN7_CAT_GREEN_HOT: Rgb = Rgb(0, 153, 0); // #009900
    pub const WIN7_LINK_BLUE: Rgb = Rgb(0, 102, 204); // #0066CC
    pub const WIN7_LINK_HOT: Rgb = Rgb(51, 153, 255); // #3399FF
    pub const WIN7_GLASS_TINT: Rgb = Rgb(185, 209, 234); // #B9D1EA
    pub const WIN7_SEPARATOR: Rgb = Rgb(220, 226, 234); // #DCE2EA
    pub const WIN7_HOVER_FILL: Rgb = Rgb(232, 242, 254); // #E8F2FE
    pub const WIN10_ACCENT: Rgb = Rgb(0, 120, 215); // #0078D7
    pub const WIN10_HOVER_BG: Rgb = Rgb(242, 242, 242); // #F2F2F2
    pub const WIN10_MUTED_TEXT: Rgb = Rgb(102, 102, 102); // #666666
    pub const WIN10_BORDER: Rgb = Rgb(204, 204, 204); // #CCCCCC
    pub const WIN11_MICA_BG: Rgb = Rgb(243, 243, 243); // #F3F3F3
    pub const WIN11_CARD_BORDER: Rgb = Rgb(229, 229, 229); // #E5E5E5
    pub const WIN11_ACCENT: Rgb = Rgb(0, 103, 192); // #0067C0

    pub const fn to_u32(self) -> u32 {
        ((self.0 as u32) << 16) | ((self.1 as u32) << 8) | (self.2 as u32)
    }

    pub fn to_hex(self) -> String {
        format!("#{:02X}{:02X}{:02X}", self.0, self.1, self.2)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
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

    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }

    pub const fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FontSpec {
    pub face: &'static str,
    pub size_pt: u16,
    pub weight: u16,
    pub underline: bool,
    pub antialiased: bool,
}

impl FontSpec {
    pub const fn new(
        face: &'static str,
        size_pt: u16,
        weight: u16,
        underline: bool,
        antialiased: bool,
    ) -> Self {
        Self {
            face,
            size_pt,
            weight,
            underline,
            antialiased,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsEdition {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    Win7,
    Win10,
    Win11,
}

impl WindowsEdition {
    pub const ALL: &'static [WindowsEdition] = &[
        WindowsEdition::Win31,
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2000,
        WindowsEdition::WinXp,
        WindowsEdition::Win7,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    pub const fn default_control_panel_view(self) -> ControlPanelViewMode {
        match self {
            WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => ControlPanelViewMode::LargeIcons,
            WindowsEdition::WinXp
            | WindowsEdition::Win7
            | WindowsEdition::Win10
            | WindowsEdition::Win11 => ControlPanelViewMode::Category,
        }
    }

    pub const fn is_classic_explorer(self) -> bool {
        matches!(
            self,
            WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
        )
    }

    pub const fn is_modern_fluent_or_metro(self) -> bool {
        matches!(self, WindowsEdition::Win10 | WindowsEdition::Win11)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlPanelViewMode {
    Category,
    LargeIcons,
    SmallIcons,
    SettingsHome,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DrawApiLayer {
    Gdi32,
    User32,
    UxTheme,
    DwmApi,
    DirectWrite,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlPanelDrawCall {
    DwmExtendFrameIntoClientArea {
        left: i32,
        right: i32,
        top: i32,
        bottom: i32,
        glass_tint: Rgb,
    },
    FillRect {
        rect: Rect,
        color: Rgb,
        role: &'static str,
    },
    GradientFill {
        rect: Rect,
        start: Rgb,
        end: Rgb,
        vertical: bool,
        role: &'static str,
    },
    RoundRect {
        rect: Rect,
        radius: i32,
        fill: Rgb,
        border: Rgb,
        border_width: i32,
        role: &'static str,
    },
    DrawEdge {
        rect: Rect,
        edge_flags: u32,
        border_flags: u32,
        role: &'static str,
    },
    DrawFrameControl {
        rect: Rect,
        control_type: u32,
        state_flags: u32,
        role: &'static str,
    },
    DrawThemeBackground {
        class_name: &'static str,
        part_id: i32,
        state_id: i32,
        rect: Rect,
        fallback_fill: Rgb,
        role: &'static str,
    },
    DrawLine {
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
        color: Rgb,
        width: i32,
        role: &'static str,
    },
    DrawIconEx {
        rect: Rect,
        icon_source: &'static str,
        icon_id: i32,
        size: i32,
        role: &'static str,
    },
    DrawTextEx {
        rect: Rect,
        text: String,
        color: Rgb,
        font: FontSpec,
        align_flags: u32,
        role: &'static str,
    },
    DrawFocusRect {
        rect: Rect,
        color: Rgb,
        role: &'static str,
    },
}

impl ControlPanelDrawCall {
    pub fn api_layer(&self) -> DrawApiLayer {
        match self {
            ControlPanelDrawCall::DwmExtendFrameIntoClientArea { .. } => DrawApiLayer::DwmApi,
            ControlPanelDrawCall::DrawThemeBackground { .. } => DrawApiLayer::UxTheme,
            ControlPanelDrawCall::DrawEdge { .. }
            | ControlPanelDrawCall::DrawFrameControl { .. }
            | ControlPanelDrawCall::DrawIconEx { .. }
            | ControlPanelDrawCall::DrawFocusRect { .. } => DrawApiLayer::User32,
            ControlPanelDrawCall::FillRect { .. }
            | ControlPanelDrawCall::GradientFill { .. }
            | ControlPanelDrawCall::RoundRect { .. }
            | ControlPanelDrawCall::DrawLine { .. } => DrawApiLayer::Gdi32,
            ControlPanelDrawCall::DrawTextEx { font, .. } => {
                if font.face == "Segoe UI Variable" || font.face == "Segoe MDL2 Assets" {
                    DrawApiLayer::DirectWrite
                } else {
                    DrawApiLayer::User32
                }
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HitTarget {
    Category {
        id: &'static str,
        title: &'static str,
        scid_category: u32,
    },
    SubTask {
        category_id: &'static str,
        id: &'static str,
        title: &'static str,
        command: &'static str,
    },
    Applet {
        id: &'static str,
        title: &'static str,
        cpl_module: &'static str,
        scid_category: u32,
    },
    CommonTask {
        id: &'static str,
        title: &'static str,
    },
    ViewSwitch {
        mode: ControlPanelViewMode,
        label: &'static str,
    },
    MenuBarItem {
        label: &'static str,
    },
    Breadcrumb {
        label: &'static str,
    },
    SearchBox,
    SettingsTile {
        id: &'static str,
        title: &'static str,
        ms_settings_uri: &'static str,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HitRegion {
    pub rect: Rect,
    pub target: HitTarget,
}

#[derive(Debug, Clone)]
pub struct ControlPanelState {
    pub edition: WindowsEdition,
    pub view_mode: ControlPanelViewMode,
    pub viewport_w: i32,
    pub viewport_h: i32,
    pub hovered_id: Option<&'static str>,
    pub selected_id: Option<&'static str>,
    pub search_query: String,
    /// When `false` (default), Win XP Luna right pane uses `#FFFFFF` with `#003399`
    /// 14pt Franklin Gothic / Tahoma bold headings and `#003399` bold category links.
    /// When `true`, uses the NT 5.1 `shellstyle/blue/cpstyle.uix` `#6375D6` fill with
    /// `#D6DFF5` 21pt directive and white bold Tahoma links.
    pub xp_authentic_luna_blue_bg: bool,
}

impl ControlPanelState {
    pub fn new(edition: WindowsEdition, viewport_w: i32, viewport_h: i32) -> Self {
        Self {
            edition,
            view_mode: edition.default_control_panel_view(),
            viewport_w,
            viewport_h,
            hovered_id: None,
            selected_id: None,
            search_query: String::new(),
            xp_authentic_luna_blue_bg: false,
        }
    }

    pub fn with_view(mut self, view_mode: ControlPanelViewMode) -> Self {
        self.view_mode = view_mode;
        self
    }

    pub fn with_hover(mut self, hovered_id: &'static str) -> Self {
        self.hovered_id = Some(hovered_id);
        self
    }

    pub fn with_selected(mut self, selected_id: &'static str) -> Self {
        self.selected_id = Some(selected_id);
        self
    }
}

#[derive(Debug, Clone)]
pub struct ControlPanelFrame {
    pub edition: WindowsEdition,
    pub view_mode: ControlPanelViewMode,
    pub viewport: Rect,
    pub calls: Vec<ControlPanelDrawCall>,
    pub hit_regions: Vec<HitRegion>,
}

impl ControlPanelFrame {
    pub fn hit_test(&self, x: i32, y: i32) -> Option<&HitTarget> {
        // Iterate in reverse so topmost overlapping hit regions win.
        for region in self.hit_regions.iter().rev() {
            if region.rect.contains(x, y) {
                return Some(&region.target);
            }
        }
        None
    }

    pub fn count_by_layer(&self, layer: DrawApiLayer) -> usize {
        self.calls.iter().filter(|c| c.api_layer() == layer).count()
    }
}

// ============================================================================
// Verified Static Control Panel Tables (Per Windows Edition)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClassicAppletSpec {
    pub id: &'static str,
    pub title: &'static str,
    pub cpl_module: &'static str,
    pub icon_source: &'static str,
    pub icon_id: i32,
    pub scid_category: u32,
}

/// Exact Windows 3.1 Control Panel 12-applet icon grid (`CONTROL.EXE`).
pub const WIN31_MENU_ITEMS: &[&str] = &["Settings", "Help"];

pub const WIN31_APPLETS: &[ClassicAppletSpec] = &[
    ClassicAppletSpec {
        id: "win31_color",
        title: "Color",
        cpl_module: "main.cpl",
        icon_source: "main.cpl",
        icon_id: 100,
        scid_category: scid_category::APPEARANCE,
    },
    ClassicAppletSpec {
        id: "win31_fonts",
        title: "Fonts",
        cpl_module: "main.cpl",
        icon_source: "main.cpl",
        icon_id: 101,
        scid_category: scid_category::APPEARANCE,
    },
    ClassicAppletSpec {
        id: "win31_ports",
        title: "Ports",
        cpl_module: "main.cpl",
        icon_source: "main.cpl",
        icon_id: 102,
        scid_category: scid_category::HARDWARE,
    },
    ClassicAppletSpec {
        id: "win31_mouse",
        title: "Mouse",
        cpl_module: "main.cpl",
        icon_source: "main.cpl",
        icon_id: 103,
        scid_category: scid_category::HARDWARE,
    },
    ClassicAppletSpec {
        id: "win31_desktop",
        title: "Desktop",
        cpl_module: "main.cpl",
        icon_source: "main.cpl",
        icon_id: 104,
        scid_category: scid_category::APPEARANCE,
    },
    ClassicAppletSpec {
        id: "win31_keyboard",
        title: "Keyboard",
        cpl_module: "main.cpl",
        icon_source: "main.cpl",
        icon_id: 105,
        scid_category: scid_category::HARDWARE,
    },
    ClassicAppletSpec {
        id: "win31_printers",
        title: "Printers",
        cpl_module: "main.cpl",
        icon_source: "main.cpl",
        icon_id: 106,
        scid_category: scid_category::HARDWARE,
    },
    ClassicAppletSpec {
        id: "win31_international",
        title: "International",
        cpl_module: "main.cpl",
        icon_source: "main.cpl",
        icon_id: 107,
        scid_category: scid_category::REGIONAL,
    },
    ClassicAppletSpec {
        id: "win31_datetime",
        title: "Date/Time",
        cpl_module: "main.cpl",
        icon_source: "main.cpl",
        icon_id: 108,
        scid_category: scid_category::REGIONAL,
    },
    ClassicAppletSpec {
        id: "win31_386enh",
        title: "386 Enhanced",
        cpl_module: "main.cpl",
        icon_source: "main.cpl",
        icon_id: 109,
        scid_category: scid_category::PERFMAINT,
    },
    ClassicAppletSpec {
        id: "win31_drivers",
        title: "Drivers",
        cpl_module: "drivers.cpl",
        icon_source: "drivers.cpl",
        icon_id: 110,
        scid_category: scid_category::HARDWARE,
    },
    ClassicAppletSpec {
        id: "win31_sound",
        title: "Sound",
        cpl_module: "snd.cpl",
        icon_source: "snd.cpl",
        icon_id: 111,
        scid_category: scid_category::SOUNDS,
    },
];

/// Exact Win 95 / 98 / ME / NT 4 / 2000 Classic Explorer Control Panel menu bar and 17 applets.
pub const CLASSIC_EXPLORER_MENU_ITEMS: &[&str] =
    &["File", "Edit", "View", "Favorites", "Tools", "Help"];

pub const CLASSIC_9X_2K_APPLETS: &[ClassicAppletSpec] = &[
    ClassicAppletSpec {
        id: "cpl_hdwwiz",
        title: "Add/Remove Hardware",
        cpl_module: "hdwwiz.cpl",
        icon_source: "hdwwiz.cpl",
        icon_id: 100,
        scid_category: scid_category::NONE,
    },
    ClassicAppletSpec {
        id: "cpl_appwiz",
        title: "Add/Remove Programs",
        cpl_module: "appwiz.cpl",
        icon_source: "appwiz.cpl",
        icon_id: 1500,
        scid_category: scid_category::ARP,
    },
    ClassicAppletSpec {
        id: "cpl_admintools",
        title: "Administrative Tools",
        cpl_module: "shell32.dll",
        icon_source: "main.cpl",
        icon_id: 200,
        scid_category: scid_category::PERFMAINT,
    },
    ClassicAppletSpec {
        id: "cpl_timedate",
        title: "Date/Time",
        cpl_module: "timedate.cpl",
        icon_source: "timedate.cpl",
        icon_id: 200,
        scid_category: scid_category::REGIONAL,
    },
    ClassicAppletSpec {
        id: "cpl_desk",
        title: "Display",
        cpl_module: "desk.cpl",
        icon_source: "desk.cpl",
        icon_id: 40,
        scid_category: scid_category::APPEARANCE,
    },
    ClassicAppletSpec {
        id: "cpl_folderopt",
        title: "Folder Options",
        cpl_module: "shell32.dll",
        icon_source: "shell32.dll",
        icon_id: 210,
        scid_category: scid_category::APPEARANCE,
    },
    ClassicAppletSpec {
        id: "cpl_fonts",
        title: "Fonts",
        cpl_module: "fontext.dll",
        icon_source: "shell32.dll",
        icon_id: 39,
        scid_category: scid_category::APPEARANCE,
    },
    ClassicAppletSpec {
        id: "cpl_inetcpl",
        title: "Internet Options",
        cpl_module: "inetcpl.cpl",
        icon_source: "inetcpl.cpl",
        icon_id: 4487,
        scid_category: scid_category::NETWORK,
    },
    ClassicAppletSpec {
        id: "cpl_keyboard",
        title: "Keyboard",
        cpl_module: "main.cpl",
        icon_source: "main.cpl",
        icon_id: 200,
        scid_category: scid_category::HARDWARE,
    },
    ClassicAppletSpec {
        id: "cpl_mouse",
        title: "Mouse",
        cpl_module: "main.cpl",
        icon_source: "main.cpl",
        icon_id: 100,
        scid_category: scid_category::HARDWARE,
    },
    ClassicAppletSpec {
        id: "cpl_ncpa",
        title: "Network and Dial-up Connections",
        cpl_module: "ncpa.cpl",
        icon_source: "netshell.dll",
        icon_id: 1900,
        scid_category: scid_category::NETWORK,
    },
    ClassicAppletSpec {
        id: "cpl_powercfg",
        title: "Power Options",
        cpl_module: "powercfg.cpl",
        icon_source: "powercfg.cpl",
        icon_id: 202,
        scid_category: scid_category::PERFMAINT,
    },
    ClassicAppletSpec {
        id: "cpl_printers",
        title: "Printers",
        cpl_module: "shell32.dll",
        icon_source: "shell32.dll",
        icon_id: 138,
        scid_category: scid_category::HARDWARE,
    },
    ClassicAppletSpec {
        id: "cpl_intl",
        title: "Regional Options",
        cpl_module: "intl.cpl",
        icon_source: "intl.cpl",
        icon_id: 200,
        scid_category: scid_category::REGIONAL,
    },
    ClassicAppletSpec {
        id: "cpl_mmsys",
        title: "Sounds and Multimedia",
        cpl_module: "mmsys.cpl",
        icon_source: "mmsys.cpl",
        icon_id: 3004,
        scid_category: scid_category::SOUNDS,
    },
    ClassicAppletSpec {
        id: "cpl_sysdm",
        title: "System",
        cpl_module: "sysdm.cpl",
        icon_source: "sysdm.cpl",
        icon_id: 60,
        scid_category: scid_category::PERFMAINT,
    },
    ClassicAppletSpec {
        id: "cpl_nusrmgr",
        title: "Users and Passwords",
        cpl_module: "nusrmgr.cpl",
        icon_source: "nusrmgr.cpl",
        icon_id: 100,
        scid_category: scid_category::ACCOUNTS,
    },
];

/// Exact NT 5.1 XP 10 categories in `CCplView::_DisplayIndexToCategoryIndex`
/// (`shell/shell32/cpview.cpp` lines 1108-1119) and `shell32.rc` strings.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct XpCategorySpec {
    pub id: &'static str,
    pub scid_category: u32,
    pub title: &'static str,
    pub infotip: &'static str,
    pub icon_resource: &'static str,
    pub icon_id: i32,
    pub grid_row: i32,
    pub grid_col: i32,
}

pub const XP_CATEGORIES: &[XpCategorySpec] = &[
    XpCategorySpec {
        id: "xp_cat_appearance",
        scid_category: scid_category::APPEARANCE,
        title: "Appearance and Themes",
        infotip: "Change the appearance of desktop items, apply a theme or screen saver to your computer, or customize the Start menu and taskbar.",
        icon_resource: "shell32.dll",
        icon_id: 270, // IDI_CPCAT_APPEARANCE (cpappearance.ico)
        grid_row: 0,
        grid_col: 0,
    },
    XpCategorySpec {
        id: "xp_cat_hardware",
        scid_category: scid_category::HARDWARE,
        title: "Printers and Other Hardware",
        infotip: "Change the settings for your printer, keyboard, mouse, camera, and other hardware.",
        icon_resource: "shell32.dll",
        icon_id: 272, // IDI_CPCAT_HARDWARE (cphardware.ico)
        grid_row: 0,
        grid_col: 1,
    },
    XpCategorySpec {
        id: "xp_cat_network",
        scid_category: scid_category::NETWORK,
        title: "Network and Internet Connections",
        infotip: "Connect to the Internet, create a home or small office network, configure network settings to work from home, or change modem, phone, and Internet settings.",
        icon_resource: "shell32.dll",
        icon_id: 273, // IDI_CPCAT_NETWORK (cpnetwork.ico)
        grid_row: 1,
        grid_col: 0,
    },
    XpCategorySpec {
        id: "xp_cat_accounts",
        scid_category: scid_category::ACCOUNTS,
        title: "User Accounts",
        infotip: "Change user account settings, passwords, and pictures.",
        icon_resource: "shell32.dll",
        icon_id: 269, // IDI_CPCAT_ACCOUNTS (cpusers.ico)
        grid_row: 1,
        grid_col: 1,
    },
    XpCategorySpec {
        id: "xp_cat_arp",
        scid_category: scid_category::ARP,
        title: "Add or Remove Programs",
        infotip: "Install or remove programs and Windows components.",
        icon_resource: "shell32.dll",
        icon_id: 271, // IDI_CPCAT_ARP (cparp.ico)
        grid_row: 2,
        grid_col: 0,
    },
    XpCategorySpec {
        id: "xp_cat_regional",
        scid_category: scid_category::REGIONAL,
        title: "Date, Time, Language, and Regional Options",
        infotip: "Change the date, time, and time zone for your computer, the language to use, and the way numbers, currencies, dates, and times are displayed.",
        icon_resource: "shell32.dll",
        icon_id: 276, // IDI_CPCAT_REGIONAL (cpregional.ico)
        grid_row: 2,
        grid_col: 1,
    },
    XpCategorySpec {
        id: "xp_cat_sounds",
        scid_category: scid_category::SOUNDS,
        title: "Sounds, Speech, and Audio Devices",
        infotip: "Change the entire sound scheme or individual sounds made by your computer, or configure the settings for your speakers and recording devices.",
        icon_resource: "shell32.dll",
        icon_id: 277, // IDI_CPCAT_SOUNDS (cpsounds.ico)
        grid_row: 3,
        grid_col: 0,
    },
    XpCategorySpec {
        id: "xp_cat_accessibility",
        scid_category: scid_category::ACCESSIBILITY,
        title: "Accessibility Options",
        infotip: "Adjust your computer settings for vision, hearing, and mobility.",
        icon_resource: "shell32.dll",
        icon_id: 268, // IDI_CPCAT_ACCESSIBILITY (cpaccess.ico)
        grid_row: 3,
        grid_col: 1,
    },
    XpCategorySpec {
        id: "xp_cat_perfmaint",
        scid_category: scid_category::PERFMAINT,
        title: "Performance and Maintenance",
        infotip: "Schedule regular maintenance checks, increase space on your hard disk, or configure energy-saving settings.",
        icon_resource: "shell32.dll",
        icon_id: 275, // IDI_CPCAT_PERFMAINT (cpperf.ico)
        grid_row: 4,
        grid_col: 0,
    },
    XpCategorySpec {
        id: "xp_cat_other",
        scid_category: scid_category::OTHER,
        title: "Other Control Panel Options",
        infotip: "Change settings for other Control Panel items.",
        icon_resource: "shell32.dll",
        icon_id: 274, // IDI_CPCAT_OTHERCPLS (cpother.ico)
        grid_row: 4,
        grid_col: 1,
    },
];

/// Exact Windows 7 / 10 / 11 classic Control Panel 8 categories and sub-task links
/// (`shell32.dll` `ControlPanelCategoryModule`, `HomePagePanel`, `PanelLeft` + `PanelRight`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win7SubTaskSpec {
    pub id: &'static str,
    pub title: &'static str,
    pub command: &'static str,
    pub elevated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win7CategorySpec {
    pub id: &'static str,
    pub scid_category: u32,
    pub title: &'static str,
    pub icon_source: &'static str,
    pub icon_id: i32,
    pub column: i32, // 0 = PanelLeft, 1 = PanelRight
    pub sub_tasks: &'static [Win7SubTaskSpec],
}

pub const WIN7_CATEGORIES: &[Win7CategorySpec] = &[
    Win7CategorySpec {
        id: "win7_cat_syssec",
        scid_category: scid_category::PERFMAINT,
        title: "System and Security",
        icon_source: "imageres.dll",
        icon_id: 195,
        column: 0,
        sub_tasks: &[
            Win7SubTaskSpec {
                id: "win7_task_status",
                title: "Review your computer's status",
                command: "control.exe /name Microsoft.ActionCenter",
                elevated: false,
            },
            Win7SubTaskSpec {
                id: "win7_task_backup",
                title: "Back up your computer",
                command: "control.exe /name Microsoft.BackupAndRestore",
                elevated: false,
            },
            Win7SubTaskSpec {
                id: "win7_task_troubleshoot",
                title: "Find and fix problems",
                command: "control.exe /name Microsoft.Troubleshooting",
                elevated: false,
            },
        ],
    },
    Win7CategorySpec {
        id: "win7_cat_network",
        scid_category: scid_category::NETWORK,
        title: "Network and Internet",
        icon_source: "imageres.dll",
        icon_id: 196,
        column: 0,
        sub_tasks: &[
            Win7SubTaskSpec {
                id: "win7_task_netstatus",
                title: "View network status and tasks",
                command: "control.exe /name Microsoft.NetworkAndSharingCenter",
                elevated: false,
            },
            Win7SubTaskSpec {
                id: "win7_task_homegroup",
                title: "Choose homegroup and sharing options",
                command: "control.exe /name Microsoft.HomeGroup",
                elevated: false,
            },
        ],
    },
    Win7CategorySpec {
        id: "win7_cat_hardware",
        scid_category: scid_category::HARDWARE,
        title: "Hardware and Sound",
        icon_source: "imageres.dll",
        icon_id: 197,
        column: 0,
        sub_tasks: &[
            Win7SubTaskSpec {
                id: "win7_task_devices",
                title: "View devices and printers",
                command: "control.exe /name Microsoft.DevicesAndPrinters",
                elevated: false,
            },
            Win7SubTaskSpec {
                id: "win7_task_adddevice",
                title: "Add a device",
                command: "DevicePairingWizard.exe",
                elevated: false,
            },
        ],
    },
    Win7CategorySpec {
        id: "win7_cat_programs",
        scid_category: scid_category::ARP,
        title: "Programs",
        icon_source: "imageres.dll",
        icon_id: 198,
        column: 0,
        sub_tasks: &[Win7SubTaskSpec {
            id: "win7_task_uninstall",
            title: "Uninstall a program",
            command: "appwiz.cpl",
            elevated: false,
        }],
    },
    Win7CategorySpec {
        id: "win7_cat_accounts",
        scid_category: scid_category::ACCOUNTS,
        title: "User Accounts and Family Safety",
        icon_source: "imageres.dll",
        icon_id: 199,
        column: 1,
        sub_tasks: &[
            Win7SubTaskSpec {
                id: "win7_task_useracct",
                title: "Add or remove user accounts",
                command: "control.exe /name Microsoft.UserAccounts",
                elevated: true,
            },
            Win7SubTaskSpec {
                id: "win7_task_parental",
                title: "Set up parental controls for any user",
                command: "control.exe /name Microsoft.ParentalControls",
                elevated: true,
            },
        ],
    },
    Win7CategorySpec {
        id: "win7_cat_appearance",
        scid_category: scid_category::APPEARANCE,
        title: "Appearance and Personalization",
        icon_source: "imageres.dll",
        icon_id: 200,
        column: 1,
        sub_tasks: &[
            Win7SubTaskSpec {
                id: "win7_task_theme",
                title: "Change the theme",
                command: "control.exe /name Microsoft.Personalization",
                elevated: false,
            },
            Win7SubTaskSpec {
                id: "win7_task_wallpaper",
                title: "Change desktop background",
                command: "control.exe /name Microsoft.Personalization /page pageWallpaper",
                elevated: false,
            },
            Win7SubTaskSpec {
                id: "win7_task_resolution",
                title: "Adjust screen resolution",
                command: "desk.cpl",
                elevated: false,
            },
        ],
    },
    Win7CategorySpec {
        id: "win7_cat_clock",
        scid_category: scid_category::REGIONAL,
        title: "Clock, Language, and Region",
        icon_source: "imageres.dll",
        icon_id: 201,
        column: 1,
        sub_tasks: &[
            Win7SubTaskSpec {
                id: "win7_task_keyboards",
                title: "Change keyboards or other input methods",
                command: "intl.cpl",
                elevated: false,
            },
            Win7SubTaskSpec {
                id: "win7_task_language",
                title: "Change display language",
                command: "intl.cpl",
                elevated: false,
            },
        ],
    },
    Win7CategorySpec {
        id: "win7_cat_ease",
        scid_category: scid_category::ACCESSIBILITY,
        title: "Ease of Access",
        icon_source: "imageres.dll",
        icon_id: 202,
        column: 1,
        sub_tasks: &[
            Win7SubTaskSpec {
                id: "win7_task_suggest",
                title: "Let Windows suggest settings",
                command: "control.exe /name Microsoft.EaseOfAccessCenter",
                elevated: false,
            },
            Win7SubTaskSpec {
                id: "win7_task_visual",
                title: "Optimize visual display",
                command: "control.exe /name Microsoft.EaseOfAccessCenter /page pageNoVisualFeedback",
                elevated: false,
            },
        ],
    },
];

/// Win 10 / Win 11 Classic Control Panel 8 categories (updated titles for
/// `User Accounts` and `Clock and Region`).
pub const WIN10_11_CLASSIC_CATEGORIES: &[Win7CategorySpec] = &[
    WIN7_CATEGORIES[0],
    WIN7_CATEGORIES[1],
    WIN7_CATEGORIES[2],
    WIN7_CATEGORIES[3],
    Win7CategorySpec {
        id: "win10_cat_accounts",
        scid_category: scid_category::ACCOUNTS,
        title: "User Accounts",
        icon_source: "imageres.dll",
        icon_id: 199,
        column: 1,
        sub_tasks: &[Win7SubTaskSpec {
            id: "win10_task_accttype",
            title: "Change account type",
            command: "control.exe /name Microsoft.UserAccounts",
            elevated: true,
        }],
    },
    WIN7_CATEGORIES[5],
    Win7CategorySpec {
        id: "win10_cat_clock",
        scid_category: scid_category::REGIONAL,
        title: "Clock and Region",
        icon_source: "imageres.dll",
        icon_id: 201,
        column: 1,
        sub_tasks: &[Win7SubTaskSpec {
            id: "win10_task_dateformat",
            title: "Change date, time, or number formats",
            command: "intl.cpl",
            elevated: false,
        }],
    },
    WIN7_CATEGORIES[7],
];

/// Exact Windows 10 / 11 Settings Home 13 tiles (`SystemSettings.exe`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SettingsTileSpec {
    pub id: &'static str,
    pub title: &'static str,
    pub subtitle: &'static str,
    pub ms_settings_uri: &'static str,
    pub mdl2_glyph: &'static str,
    pub icon_id: i32,
}

pub const WIN10_11_SETTINGS_HOME_TILES: &[SettingsTileSpec] = &[
    SettingsTileSpec {
        id: "settings_system",
        title: "System",
        subtitle: "Display, sound, notifications, power",
        ms_settings_uri: "ms-settings:display",
        mdl2_glyph: "\u{E770}",
        icon_id: 1001,
    },
    SettingsTileSpec {
        id: "settings_devices",
        title: "Devices",
        subtitle: "Bluetooth, printers, mouse",
        ms_settings_uri: "ms-settings:bluetooth",
        mdl2_glyph: "\u{E772}",
        icon_id: 1002,
    },
    SettingsTileSpec {
        id: "settings_phone",
        title: "Phone",
        subtitle: "Link your Android, iPhone",
        ms_settings_uri: "ms-settings:mobile-devices",
        mdl2_glyph: "\u{E8EA}",
        icon_id: 1003,
    },
    SettingsTileSpec {
        id: "settings_network",
        title: "Network & Internet",
        subtitle: "Wi-Fi, airplane mode, VPN",
        ms_settings_uri: "ms-settings:network-status",
        mdl2_glyph: "\u{E774}",
        icon_id: 1004,
    },
    SettingsTileSpec {
        id: "settings_personalization",
        title: "Personalization",
        subtitle: "Background, lock screen, colors",
        ms_settings_uri: "ms-settings:personalization",
        mdl2_glyph: "\u{E771}",
        icon_id: 1005,
    },
    SettingsTileSpec {
        id: "settings_apps",
        title: "Apps",
        subtitle: "Uninstall, defaults, optional features",
        ms_settings_uri: "ms-settings:appsfeatures",
        mdl2_glyph: "\u{E71D}",
        icon_id: 1006,
    },
    SettingsTileSpec {
        id: "settings_accounts",
        title: "Accounts",
        subtitle: "Your accounts, email, sync, work, family",
        ms_settings_uri: "ms-settings:yourinfo",
        mdl2_glyph: "\u{E77B}",
        icon_id: 1007,
    },
    SettingsTileSpec {
        id: "settings_timelanguage",
        title: "Time & Language",
        subtitle: "Speech, region, date",
        ms_settings_uri: "ms-settings:dateandtime",
        mdl2_glyph: "\u{E775}",
        icon_id: 1008,
    },
    SettingsTileSpec {
        id: "settings_gaming",
        title: "Gaming",
        subtitle: "Xbox Game Bar, captures, Game Mode",
        ms_settings_uri: "ms-settings:gaming-gamebar",
        mdl2_glyph: "\u{E7FC}",
        icon_id: 1009,
    },
    SettingsTileSpec {
        id: "settings_easeofaccess",
        title: "Ease of Access",
        subtitle: "Narrator, magnifier, high contrast",
        ms_settings_uri: "ms-settings:easeofaccess-display",
        mdl2_glyph: "\u{E776}",
        icon_id: 1010,
    },
    SettingsTileSpec {
        id: "settings_search",
        title: "Search",
        subtitle: "Find my files, permissions",
        ms_settings_uri: "ms-settings:search",
        mdl2_glyph: "\u{E721}",
        icon_id: 1011,
    },
    SettingsTileSpec {
        id: "settings_privacy",
        title: "Privacy",
        subtitle: "Location, camera, microphone",
        ms_settings_uri: "ms-settings:privacy",
        mdl2_glyph: "\u{E72E}",
        icon_id: 1012,
    },
    SettingsTileSpec {
        id: "settings_update",
        title: "Update & Security",
        subtitle: "Windows Update, recovery, backup",
        ms_settings_uri: "ms-settings:windowsupdate",
        mdl2_glyph: "\u{E895}",
        icon_id: 1013,
    },
];

// ============================================================================
// Public Entry Points
// ============================================================================

/// Emits the exact GDI32 / User32 / UxTheme / DWM / DirectWrite draw-call stream
/// and interactive hit regions for Control Panel on any Windows edition and view mode.
pub fn emit_control_panel_draw_calls(state: &ControlPanelState) -> ControlPanelFrame {
    let viewport = Rect::xywh(0, 0, state.viewport_w.max(320), state.viewport_h.max(240));
    let mut calls = Vec::new();
    let mut hit_regions = Vec::new();

    match state.edition {
        WindowsEdition::Win31 => emit_win31_control_panel(state, viewport, &mut calls, &mut hit_regions),
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000 => {
            emit_classic_explorer_control_panel(state, viewport, &mut calls, &mut hit_regions)
        }
        WindowsEdition::WinXp => {
            emit_winxp_control_panel(state, viewport, &mut calls, &mut hit_regions)
        }
        WindowsEdition::Win7 => {
            emit_win7_control_panel(state, viewport, &mut calls, &mut hit_regions)
        }
        WindowsEdition::Win10 | WindowsEdition::Win11 => {
            if state.view_mode == ControlPanelViewMode::SettingsHome {
                emit_win10_11_settings_home(state, viewport, &mut calls, &mut hit_regions);
            } else {
                emit_win10_11_classic_control_panel(state, viewport, &mut calls, &mut hit_regions);
            }
        }
    }

    ControlPanelFrame {
        edition: state.edition,
        view_mode: state.view_mode,
        viewport,
        calls,
        hit_regions,
    }
}

/// Interactive hit-testing for Control Panel categories, sub-task links, applets,
/// view switchers, common tasks, and Settings tiles.
pub fn hit_test_category_or_applet(state: &ControlPanelState, x: i32, y: i32) -> Option<HitTarget> {
    let frame = emit_control_panel_draw_calls(state);
    frame.hit_test(x, y).cloned()
}

// ============================================================================
// Edition 1: Windows 3.1 Control Panel (`CONTROL.EXE`)
// ============================================================================

fn emit_win31_control_panel(
    state: &ControlPanelState,
    vp: Rect,
    calls: &mut Vec<ControlPanelDrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let font_title = FontSpec::new("System", 10, 700, false, false);
    let font_ui = FontSpec::new("MS Sans Serif", 8, 400, false, false);

    // Outer 3px resizable frame
    calls.push(ControlPanelDrawCall::FillRect {
        rect: vp,
        color: Rgb::CLASSIC_FACE,
        role: "win31_window_frame",
    });
    calls.push(ControlPanelDrawCall::DrawEdge {
        rect: vp,
        edge_flags: draw_flags::EDGE_RAISED,
        border_flags: draw_flags::BF_RECT,
        role: "win31_outer_border",
    });

    // Title bar (19px high, solid #000080 navy)
    let title_bar = Rect::new(3, 3, vp.right - 3, 22);
    calls.push(ControlPanelDrawCall::FillRect {
        rect: title_bar,
        color: Rgb::CLASSIC_NAVY,
        role: "win31_title_bar",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: title_bar,
        text: "Control Panel".to_string(),
        color: Rgb::WHITE,
        font: font_title,
        align_flags: draw_flags::DT_CENTER | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "win31_title_text",
    });

    // System menu box (left) and minimize/maximize buttons (right)
    calls.push(ControlPanelDrawCall::DrawFrameControl {
        rect: Rect::xywh(3, 3, 19, 19),
        control_type: draw_flags::DFC_BUTTON,
        state_flags: draw_flags::DFCS_BUTTONPUSH,
        role: "win31_sysmenu_box",
    });
    calls.push(ControlPanelDrawCall::DrawFrameControl {
        rect: Rect::xywh(vp.right - 22, 3, 19, 19),
        control_type: draw_flags::DFC_CAPTION,
        state_flags: draw_flags::DFCS_CAPTIONMIN,
        role: "win31_min_btn",
    });

    // Menu bar: Settings | Help
    let menu_bar = Rect::new(3, 22, vp.right - 3, 41);
    calls.push(ControlPanelDrawCall::FillRect {
        rect: menu_bar,
        color: Rgb::WHITE,
        role: "win31_menu_bar",
    });
    calls.push(ControlPanelDrawCall::DrawLine {
        x1: 3,
        y1: 41,
        x2: vp.right - 3,
        y2: 41,
        color: Rgb::BLACK,
        width: 1,
        role: "win31_menu_divider",
    });
    let mut mx = 10;
    for &item in WIN31_MENU_ITEMS {
        let w = (item.len() as i32) * 7 + 12;
        let r = Rect::xywh(mx, 23, w, 17);
        calls.push(ControlPanelDrawCall::DrawTextEx {
            rect: r,
            text: item.to_string(),
            color: Rgb::BLACK,
            font: font_ui,
            align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
            role: "win31_menu_item",
        });
        hits.push(HitRegion {
            rect: r,
            target: HitTarget::MenuBarItem { label: item },
        });
        mx += w + 4;
    }

    // White client area with 32x32 icon grid
    let client = Rect::new(3, 42, vp.right - 3, vp.bottom - 22);
    calls.push(ControlPanelDrawCall::FillRect {
        rect: client,
        color: Rgb::WHITE,
        role: "win31_client_bg",
    });

    let cell_w = 88;
    let cell_h = 68;
    let cols = ((client.width() - 24) / cell_w).max(1);
    for (idx, applet) in WIN31_APPLETS.iter().enumerate() {
        let col = (idx as i32) % cols;
        let row = (idx as i32) / cols;
        let cx = client.left + 16 + col * cell_w;
        let cy = client.top + 14 + row * cell_h;
        let cell_rect = Rect::xywh(cx, cy, cell_w - 6, cell_h - 6);
        let icon_rect = Rect::xywh(cx + (cell_w - 6 - 32) / 2, cy + 2, 32, 32);
        let label_rect = Rect::xywh(cx, cy + 38, cell_w - 6, 22);

        let selected = state.selected_id == Some(applet.id);
        calls.push(ControlPanelDrawCall::DrawIconEx {
            rect: icon_rect,
            icon_source: applet.icon_source,
            icon_id: applet.icon_id,
            size: 32,
            role: "win31_applet_icon",
        });
        if selected {
            calls.push(ControlPanelDrawCall::FillRect {
                rect: label_rect,
                color: Rgb::CLASSIC_NAVY,
                role: "win31_applet_selected_bg",
            });
            calls.push(ControlPanelDrawCall::DrawFocusRect {
                rect: label_rect,
                color: Rgb::WHITE,
                role: "win31_applet_focus_rect",
            });
        }
        calls.push(ControlPanelDrawCall::DrawTextEx {
            rect: label_rect,
            text: applet.title.to_string(),
            color: if selected { Rgb::WHITE } else { Rgb::BLACK },
            font: font_ui,
            align_flags: draw_flags::DT_CENTER | draw_flags::DT_WORDBREAK,
            role: "win31_applet_label",
        });
        hits.push(HitRegion {
            rect: cell_rect,
            target: HitTarget::Applet {
                id: applet.id,
                title: applet.title,
                cpl_module: applet.cpl_module,
                scid_category: applet.scid_category,
            },
        });
    }

    // Status bar
    let status = Rect::new(3, vp.bottom - 22, vp.right - 3, vp.bottom - 3);
    calls.push(ControlPanelDrawCall::FillRect {
        rect: status,
        color: Rgb::CLASSIC_FACE,
        role: "win31_status_bar",
    });
    calls.push(ControlPanelDrawCall::DrawLine {
        x1: 3,
        y1: vp.bottom - 22,
        x2: vp.right - 3,
        y2: vp.bottom - 22,
        color: Rgb::BLACK,
        width: 1,
        role: "win31_status_divider",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(8, vp.bottom - 20, vp.right - 8, vp.bottom - 4),
        text: "Changes colors of Windows screen elements".to_string(),
        color: Rgb::BLACK,
        font: font_ui,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "win31_status_text",
    });
}

// ============================================================================
// Edition 2: Win 95 / 98 / ME / NT 4 / 2000 Classic Explorer Control Panel
// ============================================================================

fn emit_classic_explorer_control_panel(
    state: &ControlPanelState,
    vp: Rect,
    calls: &mut Vec<ControlPanelDrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let face = if matches!(state.edition, WindowsEdition::Win2000 | WindowsEdition::WinMe) {
        Rgb::WIN2K_FACE
    } else {
        Rgb::CLASSIC_FACE
    };
    let font_face = if state.edition == WindowsEdition::Win2000 {
        "Tahoma"
    } else {
        "MS Sans Serif"
    };
    let font_title = FontSpec::new(font_face, 8, 700, false, false);
    let font_ui = FontSpec::new(font_face, 8, 400, false, false);
    let sel_bg = if state.edition == WindowsEdition::Win2000 {
        Rgb::WIN2K_NAVY
    } else {
        Rgb::CLASSIC_NAVY
    };

    // Window frame
    calls.push(ControlPanelDrawCall::FillRect {
        rect: vp,
        color: face,
        role: "classic_window_bg",
    });
    calls.push(ControlPanelDrawCall::DrawEdge {
        rect: vp,
        edge_flags: draw_flags::EDGE_RAISED,
        border_flags: draw_flags::BF_RECT,
        role: "classic_window_frame",
    });

    // Title bar (solid navy on 95/NT4, horizontal gradient on 98/ME/2000)
    let title_bar = Rect::new(4, 4, vp.right - 4, 22);
    if matches!(state.edition, WindowsEdition::Win95 | WindowsEdition::WinNt4) {
        calls.push(ControlPanelDrawCall::FillRect {
            rect: title_bar,
            color: Rgb::CLASSIC_NAVY,
            role: "classic_title_bar",
        });
    } else {
        let end_color = if state.edition == WindowsEdition::Win2000 {
            Rgb(166, 202, 240)
        } else {
            Rgb(16, 132, 208)
        };
        calls.push(ControlPanelDrawCall::GradientFill {
            rect: title_bar,
            start: sel_bg,
            end: end_color,
            vertical: false,
            role: "classic_title_bar_gradient",
        });
    }
    calls.push(ControlPanelDrawCall::DrawIconEx {
        rect: Rect::xywh(6, 5, 16, 16),
        icon_source: "shell32.dll",
        icon_id: 137,
        size: 16,
        role: "classic_title_icon",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(26, 4, vp.right - 60, 22),
        text: "Control Panel".to_string(),
        color: Rgb::WHITE,
        font: font_title,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "classic_title_text",
    });
    for (i, flag) in [
        draw_flags::DFCS_CAPTIONMIN,
        draw_flags::DFCS_CAPTIONMAX,
        draw_flags::DFCS_CAPTIONCLOSE,
    ]
    .iter()
    .enumerate()
    {
        let bx = vp.right - 56 + (i as i32) * 18;
        calls.push(ControlPanelDrawCall::DrawFrameControl {
            rect: Rect::xywh(bx, 6, 16, 14),
            control_type: draw_flags::DFC_CAPTION,
            state_flags: *flag,
            role: "classic_caption_btn",
        });
    }

    // Menu bar: File | Edit | View | Favorites | Tools | Help
    let menu_y = 24;
    let mut mx = 8;
    for &item in CLASSIC_EXPLORER_MENU_ITEMS {
        let w = (item.len() as i32) * 6 + 12;
        let r = Rect::xywh(mx, menu_y, w, 18);
        calls.push(ControlPanelDrawCall::DrawTextEx {
            rect: r,
            text: item.to_string(),
            color: Rgb::BLACK,
            font: font_ui,
            align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
            role: "classic_menu_item",
        });
        hits.push(HitRegion {
            rect: r,
            target: HitTarget::MenuBarItem { label: item },
        });
        mx += w + 2;
    }

    // Address bar
    let addr_bar = Rect::new(6, 44, vp.right - 6, 66);
    calls.push(ControlPanelDrawCall::DrawEdge {
        rect: addr_bar,
        edge_flags: draw_flags::EDGE_ETCHED,
        border_flags: draw_flags::BF_RECT,
        role: "classic_rebar_band",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::xywh(12, 47, 48, 16),
        text: "Address".to_string(),
        color: Rgb::BLACK,
        font: font_ui,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "classic_address_label",
    });
    let addr_edit = Rect::new(62, 46, vp.right - 12, 64);
    calls.push(ControlPanelDrawCall::FillRect {
        rect: addr_edit,
        color: Rgb::WHITE,
        role: "classic_address_edit_bg",
    });
    calls.push(ControlPanelDrawCall::DrawEdge {
        rect: addr_edit,
        edge_flags: draw_flags::EDGE_SUNKEN,
        border_flags: draw_flags::BF_RECT,
        role: "classic_address_edit_border",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(68, 47, vp.right - 16, 63),
        text: "Control Panel".to_string(),
        color: Rgb::BLACK,
        font: font_ui,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "classic_address_text",
    });

    // Sunken SysListView32 client area
    let list_rect = Rect::new(6, 70, vp.right - 6, vp.bottom - 24);
    calls.push(ControlPanelDrawCall::FillRect {
        rect: list_rect,
        color: Rgb::WHITE,
        role: "classic_listview_bg",
    });
    calls.push(ControlPanelDrawCall::DrawEdge {
        rect: list_rect,
        edge_flags: draw_flags::EDGE_SUNKEN,
        border_flags: draw_flags::BF_RECT,
        role: "classic_listview_border",
    });

    emit_classic_applet_grid(
        CLASSIC_9X_2K_APPLETS,
        list_rect,
        state.view_mode == ControlPanelViewMode::SmallIcons,
        state.selected_id,
        sel_bg,
        font_ui,
        calls,
        hits,
    );

    // Status bar
    let status_rect = Rect::new(4, vp.bottom - 22, vp.right - 4, vp.bottom - 4);
    calls.push(ControlPanelDrawCall::DrawEdge {
        rect: status_rect,
        edge_flags: draw_flags::EDGE_SUNKEN,
        border_flags: draw_flags::BF_RECT,
        role: "classic_status_bar",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(10, vp.bottom - 20, vp.right - 10, vp.bottom - 5),
        text: format!("{} object(s)", CLASSIC_9X_2K_APPLETS.len()),
        color: Rgb::BLACK,
        font: font_ui,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "classic_status_text",
    });
}

#[allow(clippy::too_many_arguments)]
fn emit_classic_applet_grid(
    applets: &[ClassicAppletSpec],
    list_rect: Rect,
    small_icons: bool,
    selected_id: Option<&'static str>,
    sel_bg: Rgb,
    font: FontSpec,
    calls: &mut Vec<ControlPanelDrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    if small_icons {
        let cell_w = 190;
        let cell_h = 22;
        let rows = ((list_rect.height() - 16) / cell_h).max(1);
        for (idx, applet) in applets.iter().enumerate() {
            let col = (idx as i32) / rows;
            let row = (idx as i32) % rows;
            let x = list_rect.left + 10 + col * cell_w;
            let y = list_rect.top + 8 + row * cell_h;
            let item_rect = Rect::xywh(x, y, cell_w - 6, cell_h - 2);
            let icon_rect = Rect::xywh(x + 2, y + 2, 16, 16);
            let label_rect = Rect::xywh(x + 22, y + 2, cell_w - 30, 16);
            let selected = selected_id == Some(applet.id);

            calls.push(ControlPanelDrawCall::DrawIconEx {
                rect: icon_rect,
                icon_source: applet.icon_source,
                icon_id: applet.icon_id,
                size: 16,
                role: "classic_small_applet_icon",
            });
            if selected {
                calls.push(ControlPanelDrawCall::FillRect {
                    rect: label_rect,
                    color: sel_bg,
                    role: "classic_applet_selected_bg",
                });
            }
            calls.push(ControlPanelDrawCall::DrawTextEx {
                rect: label_rect,
                text: applet.title.to_string(),
                color: if selected { Rgb::WHITE } else { Rgb::BLACK },
                font,
                align_flags: draw_flags::DT_LEFT
                    | draw_flags::DT_VCENTER
                    | draw_flags::DT_SINGLELINE
                    | draw_flags::DT_END_ELLIPSIS,
                role: "classic_small_applet_label",
            });
            hits.push(HitRegion {
                rect: item_rect,
                target: HitTarget::Applet {
                    id: applet.id,
                    title: applet.title,
                    cpl_module: applet.cpl_module,
                    scid_category: applet.scid_category,
                },
            });
        }
    } else {
        let cell_w = 96;
        let cell_h = 74;
        let cols = ((list_rect.width() - 20) / cell_w).max(1);
        for (idx, applet) in applets.iter().enumerate() {
            let col = (idx as i32) % cols;
            let row = (idx as i32) / cols;
            let x = list_rect.left + 12 + col * cell_w;
            let y = list_rect.top + 12 + row * cell_h;
            let item_rect = Rect::xywh(x, y, cell_w - 6, cell_h - 6);
            let icon_rect = Rect::xywh(x + (cell_w - 6 - 32) / 2, y + 2, 32, 32);
            let label_rect = Rect::xywh(x, y + 38, cell_w - 6, 28);
            let selected = selected_id == Some(applet.id);

            calls.push(ControlPanelDrawCall::DrawIconEx {
                rect: icon_rect,
                icon_source: applet.icon_source,
                icon_id: applet.icon_id,
                size: 32,
                role: "classic_large_applet_icon",
            });
            if selected {
                calls.push(ControlPanelDrawCall::FillRect {
                    rect: label_rect,
                    color: sel_bg,
                    role: "classic_applet_selected_bg",
                });
                calls.push(ControlPanelDrawCall::DrawFocusRect {
                    rect: label_rect,
                    color: Rgb::WHITE,
                    role: "classic_applet_focus_rect",
                });
            }
            calls.push(ControlPanelDrawCall::DrawTextEx {
                rect: label_rect,
                text: applet.title.to_string(),
                color: if selected { Rgb::WHITE } else { Rgb::BLACK },
                font,
                align_flags: draw_flags::DT_CENTER | draw_flags::DT_WORDBREAK,
                role: "classic_large_applet_label",
            });
            hits.push(HitRegion {
                rect: item_rect,
                target: HitTarget::Applet {
                    id: applet.id,
                    title: applet.title,
                    cpl_module: applet.cpl_module,
                    scid_category: applet.scid_category,
                },
            });
        }
    }
}

// ============================================================================
// Edition 3: Windows XP (Luna) Control Panel (`shell32.rc` + `cpview.uix`)
// ============================================================================

fn emit_winxp_control_panel(
    state: &ControlPanelState,
    vp: Rect,
    calls: &mut Vec<ControlPanelDrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let font_title = FontSpec::new("Trebuchet MS", 10, 700, false, true);
    let font_ui = FontSpec::new("Tahoma", 8, 400, false, true);
    let font_card_hdr = FontSpec::new("Tahoma", 8, 700, false, true);

    // Luna window frame and blue caption bar
    calls.push(ControlPanelDrawCall::FillRect {
        rect: vp,
        color: Rgb(236, 233, 216), // #ECE9D8 Luna 3DFACE
        role: "xp_window_bg",
    });
    let title_bar = Rect::new(0, 0, vp.right, 28);
    calls.push(ControlPanelDrawCall::GradientFill {
        rect: title_bar,
        start: Rgb::XP_TITLE_BLUE,
        end: Rgb::XP_TITLE_BLUE_END,
        vertical: true,
        role: "xp_luna_caption",
    });
    calls.push(ControlPanelDrawCall::DrawIconEx {
        rect: Rect::xywh(8, 6, 16, 16),
        icon_source: "shell32.dll",
        icon_id: 137,
        size: 16,
        role: "xp_title_icon",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(28, 4, vp.right - 84, 24),
        text: "Control Panel".to_string(),
        color: Rgb::WHITE,
        font: font_title,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "xp_title_text",
    });

    // Menu bar: File | Edit | View | Favorites | Tools | Help
    let mut mx = 10;
    for &item in CLASSIC_EXPLORER_MENU_ITEMS {
        let w = (item.len() as i32) * 6 + 12;
        let r = Rect::xywh(mx, 30, w, 18);
        calls.push(ControlPanelDrawCall::DrawTextEx {
            rect: r,
            text: item.to_string(),
            color: Rgb::BLACK,
            font: font_ui,
            align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
            role: "xp_menu_item",
        });
        hits.push(HitRegion {
            rect: r,
            target: HitTarget::MenuBarItem { label: item },
        });
        mx += w + 2;
    }

    // Address bar
    let addr_y = 52;
    calls.push(ControlPanelDrawCall::DrawLine {
        x1: 0,
        y1: addr_y - 2,
        x2: vp.right,
        y2: addr_y - 2,
        color: Rgb(216, 210, 189),
        width: 1,
        role: "xp_toolbar_divider",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::xywh(10, addr_y + 2, 48, 18),
        text: "Address".to_string(),
        color: Rgb(120, 118, 108),
        font: font_ui,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "xp_address_label",
    });
    let addr_box = Rect::new(60, addr_y + 1, vp.right - 10, addr_y + 21);
    calls.push(ControlPanelDrawCall::FillRect {
        rect: addr_box,
        color: Rgb::WHITE,
        role: "xp_address_box",
    });
    calls.push(ControlPanelDrawCall::DrawEdge {
        rect: addr_box,
        edge_flags: draw_flags::EDGE_SUNKEN,
        border_flags: draw_flags::BF_RECT,
        role: "xp_address_border",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(66, addr_y + 2, vp.right - 16, addr_y + 20),
        text: "Control Panel".to_string(),
        color: Rgb::BLACK,
        font: font_ui,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "xp_address_text",
    });

    // Two-column body
    let body_top = 76;
    let task_pane_w = 210;
    let task_pane = Rect::new(0, body_top, task_pane_w, vp.bottom - 20);
    let right_pane = Rect::new(task_pane_w, body_top, vp.right, vp.bottom - 20);

    // Left blue Common Tasks pane
    calls.push(ControlPanelDrawCall::GradientFill {
        rect: task_pane,
        start: nt51_luna_cpstyle::TASK_PANE_GRADIENT_TOP,
        end: nt51_luna_cpstyle::TASK_PANE_GRADIENT_BOTTOM,
        vertical: true,
        role: "xp_common_tasks_pane",
    });

    // Card 1: Control Panel -> Switch to Classic View / Switch to Category View
    let card1_top = body_top + 12;
    let card1_hdr = Rect::new(12, card1_top, task_pane_w - 12, card1_top + 24);
    let card1_body = Rect::new(12, card1_top + 24, task_pane_w - 12, card1_top + 62);
    calls.push(ControlPanelDrawCall::GradientFill {
        rect: card1_hdr,
        start: nt51_luna_cpstyle::TASK_CARD_HEADER_START,
        end: nt51_luna_cpstyle::TASK_CARD_HEADER_END,
        vertical: false,
        role: "xp_task_card_header",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(22, card1_top + 3, task_pane_w - 22, card1_top + 21),
        text: "Control Panel".to_string(),
        color: nt51_luna_cpstyle::TASK_LINK_BLUE,
        font: font_card_hdr,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "xp_task_card_title",
    });
    calls.push(ControlPanelDrawCall::FillRect {
        rect: card1_body,
        color: nt51_luna_cpstyle::TASK_CARD_BODY_BG,
        role: "xp_task_card_body",
    });

    let (switch_mode, switch_label, switch_id) =
        if state.view_mode == ControlPanelViewMode::Category {
            (
                ControlPanelViewMode::LargeIcons,
                "Switch to Classic View",
                "xp_switch_classic",
            )
        } else {
            (
                ControlPanelViewMode::Category,
                "Switch to Category View",
                "xp_switch_category",
            )
        };
    let switch_hot = state.hovered_id == Some(switch_id);
    let switch_rect = Rect::new(22, card1_top + 34, task_pane_w - 20, card1_top + 52);
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: switch_rect,
        text: switch_label.to_string(),
        color: if switch_hot {
            nt51_luna_cpstyle::TASK_LINK_HOT
        } else {
            nt51_luna_cpstyle::TASK_LINK_BLUE
        },
        font: FontSpec::new("Tahoma", 8, 400, switch_hot, true),
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "xp_switch_view_link",
    });
    hits.push(HitRegion {
        rect: switch_rect,
        target: HitTarget::ViewSwitch {
            mode: switch_mode,
            label: switch_label,
        },
    });

    // Card 2: See Also -> Windows Update, Help and Support
    let card2_top = card1_top + 76;
    let card2_hdr = Rect::new(12, card2_top, task_pane_w - 12, card2_top + 24);
    let card2_body = Rect::new(12, card2_top + 24, task_pane_w - 12, card2_top + 82);
    calls.push(ControlPanelDrawCall::GradientFill {
        rect: card2_hdr,
        start: nt51_luna_cpstyle::TASK_CARD_HEADER_START,
        end: nt51_luna_cpstyle::TASK_CARD_HEADER_END,
        vertical: false,
        role: "xp_seealso_card_header",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(22, card2_top + 3, task_pane_w - 22, card2_top + 21),
        text: "See Also".to_string(),
        color: nt51_luna_cpstyle::TASK_LINK_BLUE,
        font: font_card_hdr,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "xp_seealso_card_title",
    });
    calls.push(ControlPanelDrawCall::FillRect {
        rect: card2_body,
        color: nt51_luna_cpstyle::TASK_CARD_BODY_BG,
        role: "xp_seealso_card_body",
    });

    let see_also_links: &[(&str, &str)] = &[
        ("xp_seealso_winupdate", "Windows Update"),
        ("xp_seealso_helpsupport", "Help and Support"),
    ];
    for (idx, &(link_id, title)) in see_also_links.iter().enumerate() {
        let ly = card2_top + 34 + (idx as i32) * 22;
        let lr = Rect::new(22, ly, task_pane_w - 20, ly + 18);
        let hot = state.hovered_id == Some(link_id);
        calls.push(ControlPanelDrawCall::DrawTextEx {
            rect: lr,
            text: title.to_string(),
            color: if hot {
                nt51_luna_cpstyle::TASK_LINK_HOT
            } else {
                nt51_luna_cpstyle::TASK_LINK_BLUE
            },
            font: FontSpec::new("Tahoma", 8, 400, hot, true),
            align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
            role: "xp_seealso_link",
        });
        hits.push(HitRegion {
            rect: lr,
            target: HitTarget::CommonTask { id: link_id, title },
        });
    }

    // 1px separator between task pane and content pane (`cpview.uix` atom(separator))
    calls.push(ControlPanelDrawCall::DrawLine {
        x1: task_pane_w,
        y1: body_top,
        x2: task_pane_w,
        y2: vp.bottom - 20,
        color: Rgb(148, 187, 255),
        width: 1,
        role: "xp_pane_separator",
    });

    // Right pane: Category View or Classic Icon View
    if state.view_mode == ControlPanelViewMode::Category {
        let (pane_bg, heading_color, link_color, heading_pt) = if state.xp_authentic_luna_blue_bg {
            (
                nt51_luna_cpstyle::CATEGORY_LIST_BG_BLUE,
                nt51_luna_cpstyle::DIRECTIVE_COLOR_BLUE,
                Rgb::WHITE,
                21,
            )
        } else {
            (Rgb::WHITE, Rgb::XP_HEADING_BLUE, Rgb::XP_HEADING_BLUE, 14)
        };

        calls.push(ControlPanelDrawCall::FillRect {
            rect: right_pane,
            color: pane_bg,
            role: "xp_category_pane_bg",
        });

        // Directive: "Pick a category" (`IDS_CP_PICKCATEGORY`)
        let directive_rect = Rect::new(
            right_pane.left + 20,
            right_pane.top + 20,
            right_pane.right - 20,
            right_pane.top + 52,
        );
        calls.push(ControlPanelDrawCall::DrawTextEx {
            rect: directive_rect,
            text: "Pick a category".to_string(),
            color: heading_color,
            font: FontSpec::new("Franklin Gothic Medium", heading_pt, 700, false, true),
            align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
            role: "xp_pick_a_category_heading",
        });

        // 2-column x 5-row grid (`cpview.uix` gridlayout(5, 2))
        let grid_left = right_pane.left + 20;
        let grid_top = right_pane.top + 64;
        let col_w = ((right_pane.width() - 40) / 2).max(200);
        let row_h = 56;

        for cat in XP_CATEGORIES {
            let x = grid_left + cat.grid_col * col_w;
            let y = grid_top + cat.grid_row * row_h;
            let cell_rect = Rect::xywh(x, y, col_w - 12, row_h - 8);
            let icon_rect = Rect::xywh(x + 8, y + 8, 32, 32);
            let label_rect = Rect::xywh(x + 48, y + 6, col_w - 64, 38);
            let hot = state.hovered_id == Some(cat.id);

            calls.push(ControlPanelDrawCall::DrawIconEx {
                rect: icon_rect,
                icon_source: cat.icon_resource,
                icon_id: cat.icon_id,
                size: 32,
                role: "xp_category_icon",
            });
            calls.push(ControlPanelDrawCall::DrawTextEx {
                rect: label_rect,
                text: cat.title.to_string(),
                color: link_color,
                font: FontSpec::new("Tahoma", 8, 700, hot, true),
                align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_WORDBREAK,
                role: "xp_category_title",
            });
            hits.push(HitRegion {
                rect: cell_rect,
                target: HitTarget::Category {
                    id: cat.id,
                    title: cat.title,
                    scid_category: cat.scid_category,
                },
            });
        }
    } else {
        calls.push(ControlPanelDrawCall::FillRect {
            rect: right_pane,
            color: Rgb::WHITE,
            role: "xp_classic_view_bg",
        });
        emit_classic_applet_grid(
            CLASSIC_9X_2K_APPLETS,
            right_pane,
            state.view_mode == ControlPanelViewMode::SmallIcons,
            state.selected_id,
            Rgb(49, 106, 197),
            font_ui,
            calls,
            hits,
        );
    }

    // Status bar
    let status_rect = Rect::new(0, vp.bottom - 20, vp.right, vp.bottom);
    calls.push(ControlPanelDrawCall::FillRect {
        rect: status_rect,
        color: Rgb(236, 233, 216),
        role: "xp_status_bar",
    });
}

// ============================================================================
// Edition 4: Windows 7 (Aero) Control Panel (`shell32.dll` DUIXML)
// ============================================================================

fn emit_win7_control_panel(
    state: &ControlPanelState,
    vp: Rect,
    calls: &mut Vec<ControlPanelDrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let font_ui = FontSpec::new("Segoe UI", 9, 400, false, true);

    // Extended Aero Glass frame (top 40px covers nav buttons + breadcrumb + search)
    calls.push(ControlPanelDrawCall::DwmExtendFrameIntoClientArea {
        left: 0,
        right: 0,
        top: 40,
        bottom: 0,
        glass_tint: Rgb::WIN7_GLASS_TINT,
    });
    calls.push(ControlPanelDrawCall::GradientFill {
        rect: Rect::new(0, 0, vp.right, 40),
        start: Rgb(203, 224, 245),
        end: Rgb::WIN7_GLASS_TINT,
        vertical: true,
        role: "win7_aero_glass_bar",
    });

    // Breadcrumb bar ("Control Panel")
    let crumb_rect = Rect::new(72, 8, vp.right - 220, 32);
    calls.push(ControlPanelDrawCall::RoundRect {
        rect: crumb_rect,
        radius: 2,
        fill: Rgb(245, 249, 253),
        border: Rgb(137, 165, 196),
        border_width: 1,
        role: "win7_breadcrumb_bar",
    });
    calls.push(ControlPanelDrawCall::DrawIconEx {
        rect: Rect::xywh(78, 12, 16, 16),
        icon_source: "imageres.dll",
        icon_id: 27,
        size: 16,
        role: "win7_breadcrumb_icon",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(100, 10, crumb_rect.right - 8, 30),
        text: "Control Panel".to_string(),
        color: Rgb::BLACK,
        font: font_ui,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "win7_breadcrumb_text",
    });
    hits.push(HitRegion {
        rect: crumb_rect,
        target: HitTarget::Breadcrumb {
            label: "Control Panel",
        },
    });

    // Search Control Panel box
    let search_rect = Rect::new(vp.right - 210, 8, vp.right - 12, 32);
    calls.push(ControlPanelDrawCall::RoundRect {
        rect: search_rect,
        radius: 2,
        fill: Rgb::WHITE,
        border: Rgb(137, 165, 196),
        border_width: 1,
        role: "win7_search_box",
    });
    let search_text = if state.search_query.is_empty() {
        "Search Control Panel".to_string()
    } else {
        state.search_query.clone()
    };
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(search_rect.left + 8, 10, search_rect.right - 24, 30),
        text: search_text,
        color: if state.search_query.is_empty() {
            Rgb(109, 109, 109)
        } else {
            Rgb::BLACK
        },
        font: font_ui,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "win7_search_placeholder",
    });
    hits.push(HitRegion {
        rect: search_rect,
        target: HitTarget::SearchBox,
    });

    // White ControlPanel content body (`dtb(ControlPanel, 2, 0)`)
    let body = Rect::new(0, 40, vp.right, vp.bottom);
    calls.push(ControlPanelDrawCall::DrawThemeBackground {
        class_name: "ControlPanel",
        part_id: draw_flags::CPANEL_CONTENTPANE,
        state_id: 0,
        rect: body,
        fallback_fill: Rgb::WHITE,
        role: "win7_content_pane",
    });

    emit_win7_or_10_control_panel_body(
        state,
        body,
        WIN7_CATEGORIES,
        true,
        calls,
        hits,
    );
}

fn emit_win7_or_10_control_panel_body(
    state: &ControlPanelState,
    body: Rect,
    categories: &[Win7CategorySpec],
    use_uxtheme_parts: bool,
    calls: &mut Vec<ControlPanelDrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let font_heading = FontSpec::new("Segoe UI", 12, 400, false, true);
    let font_ui = FontSpec::new("Segoe UI", 9, 400, false, true);
    let is_category = state.view_mode == ControlPanelViewMode::Category;
    let header_h = if is_category { 60 } else { 61 };
    let pad_left = if is_category { 70 } else { 15 };

    // HomePageHeader (`HomePageTitle` = "Adjust your computer's settings", `TopViewPrefix` = "View by:")
    let title_rect = Rect::new(
        body.left + pad_left,
        body.top + 18,
        body.right - 220,
        body.top + header_h - 10,
    );
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: title_rect,
        text: "Adjust your computer's settings".to_string(),
        color: Rgb::WIN7_HEADING_BLUE,
        font: font_heading,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "win7_homepage_title",
    });

    // View by: Category / Large icons / Small icons switcher on the right
    let view_label = match state.view_mode {
        ControlPanelViewMode::Category | ControlPanelViewMode::SettingsHome => "Category",
        ControlPanelViewMode::LargeIcons => "Large icons",
        ControlPanelViewMode::SmallIcons => "Small icons",
    };
    let next_mode = match state.view_mode {
        ControlPanelViewMode::Category | ControlPanelViewMode::SettingsHome => {
            ControlPanelViewMode::LargeIcons
        }
        ControlPanelViewMode::LargeIcons => ControlPanelViewMode::SmallIcons,
        ControlPanelViewMode::SmallIcons => ControlPanelViewMode::Category,
    };
    let view_btn_rect = Rect::new(body.right - 190, body.top + 20, body.right - 32, body.top + 42);
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: view_btn_rect,
        text: format!("View by: {} v", view_label),
        color: Rgb::BLACK,
        font: font_ui,
        align_flags: draw_flags::DT_RIGHT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "win7_view_by_selector",
    });
    hits.push(HitRegion {
        rect: view_btn_rect,
        target: HitTarget::ViewSwitch {
            mode: next_mode,
            label: view_label,
        },
    });

    if !is_category {
        // `HomePageHeaderSeparatorBar` (`dtb(CommandModule, 11, 0)`, height=1rp)
        let sep_rect = Rect::new(body.left, body.top + 60, body.right, body.top + 61);
        if use_uxtheme_parts {
            calls.push(ControlPanelDrawCall::DrawThemeBackground {
                class_name: "CommandModule",
                part_id: draw_flags::COMMANDMODULE_SEPARATOR,
                state_id: 0,
                rect: sep_rect,
                fallback_fill: Rgb::WIN7_SEPARATOR,
                role: "win7_header_separator",
            });
        } else {
            calls.push(ControlPanelDrawCall::DrawLine {
                x1: body.left,
                y1: body.top + 60,
                x2: body.right,
                y2: body.top + 60,
                color: Rgb::WIN7_SEPARATOR,
                width: 1,
                role: "win10_header_separator",
            });
        }
    }

    let content_top = body.top + header_h + 10;

    if is_category {
        // Exact 2-column grid (`PanelLeft` = 4 categories, `PanelRight` = 4 categories)
        let content_w = (body.width() - 143).max(400);
        let col_w = content_w / 2;
        let mut col_y = [content_top, content_top];

        for cat in categories {
            let col = (cat.column as usize).min(1);
            let x = body.left + 70 + (col as i32) * col_w;
            let y = col_y[col];

            let icon_rect = Rect::xywh(x + 4, y + 4, 48, 48);
            calls.push(ControlPanelDrawCall::DrawIconEx {
                rect: icon_rect,
                icon_source: cat.icon_source,
                icon_id: cat.icon_id,
                size: 48,
                role: "win7_category_icon",
            });

            let cat_hot = state.hovered_id == Some(cat.id);
            let title_r = Rect::xywh(x + 61, y + 2, col_w - 72, 22);
            calls.push(ControlPanelDrawCall::DrawTextEx {
                rect: title_r,
                text: cat.title.to_string(),
                color: if cat_hot {
                    Rgb::WIN7_CAT_GREEN_HOT
                } else {
                    Rgb::WIN7_CAT_GREEN
                },
                font: FontSpec::new("Segoe UI", 11, 400, cat_hot, true),
                align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
                role: "win7_category_heading",
            });
            hits.push(HitRegion {
                rect: Rect::new(x, y, x + col_w - 12, y + 26),
                target: HitTarget::Category {
                    id: cat.id,
                    title: cat.title,
                    scid_category: cat.scid_category,
                },
            });

            let mut ty = y + 26;
            for task in cat.sub_tasks {
                let task_hot = state.hovered_id == Some(task.id);
                let mut tx = x + 61;
                if task.elevated {
                    // `ElevationIcon`: `icon(78, sysmetric(49), sysmetric(50), library(imageres.dll))`
                    calls.push(ControlPanelDrawCall::DrawIconEx {
                        rect: Rect::xywh(tx, ty + 1, 16, 16),
                        icon_source: "imageres.dll",
                        icon_id: 78,
                        size: 16,
                        role: "win7_uac_shield_icon",
                    });
                    tx += 20;
                }
                let tr = Rect::xywh(tx, ty, col_w - (tx - x) - 10, 18);
                calls.push(ControlPanelDrawCall::DrawTextEx {
                    rect: tr,
                    text: task.title.to_string(),
                    color: if task_hot {
                        Rgb::WIN7_LINK_HOT
                    } else {
                        Rgb::WIN7_LINK_BLUE
                    },
                    font: FontSpec::new("Segoe UI", 9, 400, task_hot, true),
                    align_flags: draw_flags::DT_LEFT
                        | draw_flags::DT_VCENTER
                        | draw_flags::DT_SINGLELINE,
                    role: "win7_subtask_link",
                });
                hits.push(HitRegion {
                    rect: tr,
                    target: HitTarget::SubTask {
                        category_id: cat.id,
                        id: task.id,
                        title: task.title,
                        command: task.command,
                    },
                });
                ty += 20;
            }

            col_y[col] = (ty + 18).max(y + 84);
        }
    } else {
        // Large icons (`CategoryOrAppletSection`, 32x32) or Small icons (`AppletSectionSmall`, 16x16)
        let small = state.view_mode == ControlPanelViewMode::SmallIcons;
        let icon_sz = if small { 16 } else { 32 };
        let cell_w = if small { 210 } else { 230 };
        let cell_h = if small { 24 } else { 44 };
        let cols = ((body.width() - 26) / cell_w).max(1);

        for (idx, applet) in CLASSIC_9X_2K_APPLETS.iter().enumerate() {
            let col = (idx as i32) % cols;
            let row = (idx as i32) / cols;
            let x = body.left + 13 + col * cell_w;
            let y = content_top + row * cell_h;
            let item_rect = Rect::xywh(x, y, cell_w - 6, cell_h - 4);
            let hot = state.hovered_id == Some(applet.id);

            if hot {
                if use_uxtheme_parts {
                    calls.push(ControlPanelDrawCall::DrawThemeBackground {
                        class_name: "Explorer::ListView",
                        part_id: draw_flags::LVP_LISTITEM,
                        state_id: draw_flags::LISS_HOT,
                        rect: item_rect,
                        fallback_fill: Rgb::WIN7_HOVER_FILL,
                        role: "win7_allitems_hover",
                    });
                } else {
                    calls.push(ControlPanelDrawCall::FillRect {
                        rect: item_rect,
                        color: Rgb::WIN7_HOVER_FILL,
                        role: "win10_allitems_hover",
                    });
                }
            }

            let icon_rect = Rect::xywh(x + 4, y + (cell_h - 4 - icon_sz) / 2, icon_sz, icon_sz);
            calls.push(ControlPanelDrawCall::DrawIconEx {
                rect: icon_rect,
                icon_source: applet.icon_source,
                icon_id: applet.icon_id,
                size: icon_sz,
                role: if small {
                    "win7_small_applet_icon"
                } else {
                    "win7_large_applet_icon"
                },
            });

            let label_rect = Rect::xywh(
                x + icon_sz + 12,
                y + 2,
                cell_w - icon_sz - 20,
                cell_h - 8,
            );
            calls.push(ControlPanelDrawCall::DrawTextEx {
                rect: label_rect,
                text: applet.title.to_string(),
                color: if hot {
                    Rgb::WIN7_LINK_HOT
                } else {
                    Rgb::WIN7_LINK_BLUE
                },
                font: FontSpec::new("Segoe UI", 9, 400, hot, true),
                align_flags: draw_flags::DT_LEFT
                    | draw_flags::DT_VCENTER
                    | draw_flags::DT_SINGLELINE
                    | draw_flags::DT_END_ELLIPSIS,
                role: if small {
                    "win7_small_applet_label"
                } else {
                    "win7_large_applet_label"
                },
            });
            hits.push(HitRegion {
                rect: item_rect,
                target: HitTarget::Applet {
                    id: applet.id,
                    title: applet.title,
                    cpl_module: applet.cpl_module,
                    scid_category: applet.scid_category,
                },
            });
        }
    }
}

// ============================================================================
// Edition 5: Windows 10 & Windows 11 Classic Control Panel + Settings Home
// ============================================================================

fn emit_win10_11_classic_control_panel(
    state: &ControlPanelState,
    vp: Rect,
    calls: &mut Vec<ControlPanelDrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let font_ui = FontSpec::new("Segoe UI", 9, 400, false, true);

    // Flat title bar (32px) + address/search bar (36px)
    let title_bar = Rect::new(0, 0, vp.right, 32);
    calls.push(ControlPanelDrawCall::FillRect {
        rect: title_bar,
        color: Rgb::WHITE,
        role: "win10_title_bar",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(32, 0, vp.right - 140, 32),
        text: "Control Panel".to_string(),
        color: Rgb::BLACK,
        font: font_ui,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "win10_title_text",
    });

    let nav_bar = Rect::new(0, 32, vp.right, 68);
    calls.push(ControlPanelDrawCall::FillRect {
        rect: nav_bar,
        color: Rgb::WHITE,
        role: "win10_nav_bar",
    });
    let crumb_rect = Rect::new(72, 37, vp.right - 230, 63);
    calls.push(ControlPanelDrawCall::RoundRect {
        rect: crumb_rect,
        radius: if state.edition == WindowsEdition::Win11 { 4 } else { 0 },
        fill: Rgb::WHITE,
        border: Rgb::WIN10_BORDER,
        border_width: 1,
        role: "win10_breadcrumb_bar",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(82, 38, crumb_rect.right - 8, 62),
        text: "Control Panel".to_string(),
        color: Rgb::BLACK,
        font: font_ui,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "win10_breadcrumb_text",
    });
    hits.push(HitRegion {
        rect: crumb_rect,
        target: HitTarget::Breadcrumb {
            label: "Control Panel",
        },
    });

    let search_rect = Rect::new(vp.right - 220, 37, vp.right - 12, 63);
    calls.push(ControlPanelDrawCall::RoundRect {
        rect: search_rect,
        radius: if state.edition == WindowsEdition::Win11 { 4 } else { 0 },
        fill: Rgb::WHITE,
        border: Rgb::WIN10_BORDER,
        border_width: 1,
        role: "win10_search_box",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(search_rect.left + 8, 38, search_rect.right - 8, 62),
        text: if state.search_query.is_empty() {
            "Search Control Panel".to_string()
        } else {
            state.search_query.clone()
        },
        color: Rgb::WIN10_MUTED_TEXT,
        font: font_ui,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "win10_search_placeholder",
    });
    hits.push(HitRegion {
        rect: search_rect,
        target: HitTarget::SearchBox,
    });

    let body = Rect::new(0, 68, vp.right, vp.bottom);
    calls.push(ControlPanelDrawCall::FillRect {
        rect: body,
        color: Rgb::WHITE,
        role: "win10_control_panel_body",
    });

    emit_win7_or_10_control_panel_body(
        state,
        body,
        WIN10_11_CLASSIC_CATEGORIES,
        false,
        calls,
        hits,
    );
}

fn emit_win10_11_settings_home(
    state: &ControlPanelState,
    vp: Rect,
    calls: &mut Vec<ControlPanelDrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let is_win11 = state.edition == WindowsEdition::Win11;
    let bg = if is_win11 {
        Rgb::WIN11_MICA_BG
    } else {
        Rgb::WHITE
    };
    let accent = if is_win11 {
        Rgb::WIN11_ACCENT
    } else {
        Rgb::WIN10_ACCENT
    };
    let font_face = if is_win11 {
        "Segoe UI Variable"
    } else {
        "Segoe UI"
    };

    calls.push(ControlPanelDrawCall::FillRect {
        rect: vp,
        color: bg,
        role: "settings_home_bg",
    });

    // Title bar ("Settings")
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(16, 0, vp.right - 140, 32),
        text: "Settings".to_string(),
        color: Rgb::BLACK,
        font: FontSpec::new(font_face, 9, 400, false, true),
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "settings_title_bar_text",
    });

    // Heading: "Windows Settings"
    let heading_rect = Rect::new(0, 44, vp.right, 80);
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: heading_rect,
        text: "Windows Settings".to_string(),
        color: Rgb::BLACK,
        font: FontSpec::new(font_face, 18, 400, false, true),
        align_flags: draw_flags::DT_CENTER | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "settings_home_heading",
    });

    // Centered "Find a setting" search box
    let search_w = 360.min(vp.width() - 40);
    let search_x = (vp.width() - search_w) / 2;
    let search_rect = Rect::xywh(search_x, 92, search_w, 34);
    calls.push(ControlPanelDrawCall::RoundRect {
        rect: search_rect,
        radius: if is_win11 { 6 } else { 0 },
        fill: Rgb::WHITE,
        border: if is_win11 {
            Rgb::WIN11_CARD_BORDER
        } else {
            Rgb(153, 153, 153)
        },
        border_width: 1,
        role: "settings_find_box",
    });
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(
            search_rect.left + 12,
            search_rect.top,
            search_rect.right - 12,
            search_rect.bottom,
        ),
        text: if state.search_query.is_empty() {
            "Find a setting".to_string()
        } else {
            state.search_query.clone()
        },
        color: Rgb::WIN10_MUTED_TEXT,
        font: FontSpec::new(font_face, 10, 400, false, true),
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "settings_find_placeholder",
    });
    hits.push(HitRegion {
        rect: search_rect,
        target: HitTarget::SearchBox,
    });

    // 13-tile Settings Home grid
    let tile_w = 212;
    let tile_h = 84;
    let gap = 12;
    let cols = ((vp.width() - 48) / (tile_w + gap)).clamp(1, 5);
    let total_grid_w = cols * tile_w + (cols - 1) * gap;
    let start_x = (vp.width() - total_grid_w) / 2;
    let start_y = 148;

    for (idx, tile) in WIN10_11_SETTINGS_HOME_TILES.iter().enumerate() {
        let col = (idx as i32) % cols;
        let row = (idx as i32) / cols;
        let x = start_x + col * (tile_w + gap);
        let y = start_y + row * (tile_h + gap);
        let tile_rect = Rect::xywh(x, y, tile_w, tile_h);
        let hot = state.hovered_id == Some(tile.id);

        if is_win11 {
            calls.push(ControlPanelDrawCall::RoundRect {
                rect: tile_rect,
                radius: 8,
                fill: if hot { Rgb(249, 249, 249) } else { Rgb::WHITE },
                border: Rgb::WIN11_CARD_BORDER,
                border_width: 1,
                role: "win11_settings_card",
            });
        } else if hot {
            calls.push(ControlPanelDrawCall::FillRect {
                rect: tile_rect,
                color: Rgb::WIN10_HOVER_BG,
                role: "win10_settings_tile_hover",
            });
        }

        // MDL2 icon glyph
        calls.push(ControlPanelDrawCall::DrawTextEx {
            rect: Rect::xywh(x + 12, y + 14, 34, 34),
            text: tile.mdl2_glyph.to_string(),
            color: accent,
            font: FontSpec::new("Segoe MDL2 Assets", 20, 400, false, true),
            align_flags: draw_flags::DT_CENTER | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
            role: "settings_tile_glyph",
        });

        // Tile title
        calls.push(ControlPanelDrawCall::DrawTextEx {
            rect: Rect::xywh(x + 54, y + 14, tile_w - 62, 22),
            text: tile.title.to_string(),
            color: Rgb::BLACK,
            font: FontSpec::new(font_face, 11, 600, false, true),
            align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
            role: "settings_tile_title",
        });

        // Tile subtitle
        calls.push(ControlPanelDrawCall::DrawTextEx {
            rect: Rect::xywh(x + 54, y + 36, tile_w - 62, 36),
            text: tile.subtitle.to_string(),
            color: Rgb::WIN10_MUTED_TEXT,
            font: FontSpec::new(font_face, 9, 400, false, true),
            align_flags: draw_flags::DT_LEFT | draw_flags::DT_WORDBREAK,
            role: "settings_tile_subtitle",
        });

        hits.push(HitRegion {
            rect: tile_rect,
            target: HitTarget::SettingsTile {
                id: tile.id,
                title: tile.title,
                ms_settings_uri: tile.ms_settings_uri,
            },
        });
    }
}

// ============================================================================
// Inbox Applications Draw-Call Parity Audit Across All Windows Editions
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InboxAppId {
    Notepad,
    Calculator,
    Paint,
    WordPad,
    CommandPrompt,
    TaskManager,
    RegistryEditor,
    Explorer,
    ControlPanel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InboxAppParitySpec {
    pub app: InboxAppId,
    pub binary_name: &'static str,
    pub window_title: &'static str,
    pub menu_items: &'static [&'static str],
    pub client_bg: Rgb,
    pub client_fg: Rgb,
    pub client_font_face: &'static str,
    pub client_font_pt: u16,
}

pub const INBOX_APP_PARITY_TABLE: &[InboxAppParitySpec] = &[
    InboxAppParitySpec {
        app: InboxAppId::Notepad,
        binary_name: "notepad.exe",
        window_title: "Untitled - Notepad",
        menu_items: &["File", "Edit", "Format", "View", "Help"],
        client_bg: Rgb::WHITE,
        client_fg: Rgb::BLACK,
        client_font_face: "Lucida Console",
        client_font_pt: 10,
    },
    InboxAppParitySpec {
        app: InboxAppId::Calculator,
        binary_name: "calc.exe",
        window_title: "Calculator",
        menu_items: &["Edit", "View", "Help"],
        client_bg: Rgb::CLASSIC_FACE,
        client_fg: Rgb::BLACK,
        client_font_face: "Tahoma",
        client_font_pt: 8,
    },
    InboxAppParitySpec {
        app: InboxAppId::Paint,
        binary_name: "mspaint.exe",
        window_title: "untitled - Paint",
        menu_items: &["File", "Edit", "View", "Image", "Colors", "Help"],
        client_bg: Rgb(171, 171, 171),
        client_fg: Rgb::BLACK,
        client_font_face: "Tahoma",
        client_font_pt: 8,
    },
    InboxAppParitySpec {
        app: InboxAppId::WordPad,
        binary_name: "wordpad.exe",
        window_title: "Document - WordPad",
        menu_items: &["File", "Edit", "View", "Insert", "Format", "Help"],
        client_bg: Rgb::WHITE,
        client_fg: Rgb::BLACK,
        client_font_face: "Times New Roman",
        client_font_pt: 10,
    },
    InboxAppParitySpec {
        app: InboxAppId::CommandPrompt,
        binary_name: "cmd.exe",
        window_title: "Command Prompt",
        menu_items: &[],
        client_bg: Rgb::BLACK,
        client_fg: Rgb(192, 192, 192),
        client_font_face: "Terminal",
        client_font_pt: 10,
    },
    InboxAppParitySpec {
        app: InboxAppId::TaskManager,
        binary_name: "taskmgr.exe",
        window_title: "Windows Task Manager",
        menu_items: &["File", "Options", "View", "Shut Down", "Help"],
        client_bg: Rgb(236, 233, 216),
        client_fg: Rgb::BLACK,
        client_font_face: "Tahoma",
        client_font_pt: 8,
    },
    InboxAppParitySpec {
        app: InboxAppId::RegistryEditor,
        binary_name: "regedit.exe",
        window_title: "Registry Editor",
        menu_items: &["File", "Edit", "View", "Favorites", "Help"],
        client_bg: Rgb::WHITE,
        client_fg: Rgb::BLACK,
        client_font_face: "Tahoma",
        client_font_pt: 8,
    },
    InboxAppParitySpec {
        app: InboxAppId::Explorer,
        binary_name: "explorer.exe",
        window_title: "My Computer",
        menu_items: &["File", "Edit", "View", "Favorites", "Tools", "Help"],
        client_bg: Rgb::WHITE,
        client_fg: Rgb::BLACK,
        client_font_face: "Tahoma",
        client_font_pt: 8,
    },
    InboxAppParitySpec {
        app: InboxAppId::ControlPanel,
        binary_name: "control.exe",
        window_title: "Control Panel",
        menu_items: &["File", "Edit", "View", "Favorites", "Tools", "Help"],
        client_bg: Rgb::WHITE,
        client_fg: Rgb::BLACK,
        client_font_face: "Tahoma",
        client_font_pt: 8,
    },
];

pub fn lookup_inbox_app_spec(app: InboxAppId) -> &'static InboxAppParitySpec {
    for spec in INBOX_APP_PARITY_TABLE {
        if spec.app == app {
            return spec;
        }
    }
    &INBOX_APP_PARITY_TABLE[0]
}

/// Emits edition-accurate window chrome + menu bar + client area draw calls
/// for any Windows inbox application across all 10 Windows editions.
pub fn emit_inbox_app_chrome_draw_calls(
    edition: WindowsEdition,
    app: InboxAppId,
    viewport_w: i32,
    viewport_h: i32,
) -> Vec<ControlPanelDrawCall> {
    let spec = lookup_inbox_app_spec(app);
    let vp = Rect::xywh(0, 0, viewport_w.max(240), viewport_h.max(180));
    let mut calls = Vec::new();

    let (title_h, title_font, ui_font) = match edition {
        WindowsEdition::Win31 => (
            20,
            FontSpec::new("System", 10, 700, false, false),
            FontSpec::new("MS Sans Serif", 8, 400, false, false),
        ),
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4 => (
            20,
            FontSpec::new("MS Sans Serif", 8, 700, false, false),
            FontSpec::new("MS Sans Serif", 8, 400, false, false),
        ),
        WindowsEdition::Win2000 => (
            20,
            FontSpec::new("Tahoma", 8, 700, false, false),
            FontSpec::new("Tahoma", 8, 400, false, false),
        ),
        WindowsEdition::WinXp => (
            28,
            FontSpec::new("Trebuchet MS", 10, 700, false, true),
            FontSpec::new("Tahoma", 8, 400, false, true),
        ),
        WindowsEdition::Win7 => (
            28,
            FontSpec::new("Segoe UI", 9, 400, false, true),
            FontSpec::new("Segoe UI", 9, 400, false, true),
        ),
        WindowsEdition::Win10 => (
            32,
            FontSpec::new("Segoe UI", 9, 400, false, true),
            FontSpec::new("Segoe UI", 9, 400, false, true),
        ),
        WindowsEdition::Win11 => (
            32,
            FontSpec::new("Segoe UI Variable", 9, 400, false, true),
            FontSpec::new("Segoe UI Variable", 9, 400, false, true),
        ),
    };

    // Title bar by edition
    let title_rect = Rect::new(0, 0, vp.right, title_h);
    match edition {
        WindowsEdition::Win7 => {
            calls.push(ControlPanelDrawCall::DwmExtendFrameIntoClientArea {
                left: 0,
                right: 0,
                top: title_h,
                bottom: 0,
                glass_tint: Rgb::WIN7_GLASS_TINT,
            });
            calls.push(ControlPanelDrawCall::FillRect {
                rect: title_rect,
                color: Rgb::WIN7_GLASS_TINT,
                role: "inbox_aero_caption",
            });
        }
        WindowsEdition::WinXp => {
            calls.push(ControlPanelDrawCall::GradientFill {
                rect: title_rect,
                start: Rgb::XP_TITLE_BLUE,
                end: Rgb::XP_TITLE_BLUE_END,
                vertical: true,
                role: "inbox_luna_caption",
            });
        }
        WindowsEdition::Win10 | WindowsEdition::Win11 => {
            calls.push(ControlPanelDrawCall::FillRect {
                rect: title_rect,
                color: if edition == WindowsEdition::Win11 {
                    Rgb::WIN11_MICA_BG
                } else {
                    Rgb::WHITE
                },
                role: "inbox_modern_caption",
            });
        }
        _ => {
            calls.push(ControlPanelDrawCall::FillRect {
                rect: title_rect,
                color: Rgb::CLASSIC_NAVY,
                role: "inbox_classic_caption",
            });
        }
    }

    let title_text_color = if matches!(
        edition,
        WindowsEdition::Win7 | WindowsEdition::Win10 | WindowsEdition::Win11
    ) {
        Rgb::BLACK
    } else {
        Rgb::WHITE
    };
    calls.push(ControlPanelDrawCall::DrawTextEx {
        rect: Rect::new(8, 0, vp.right - 72, title_h),
        text: spec.window_title.to_string(),
        color: title_text_color,
        font: title_font,
        align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
        role: "inbox_window_title",
    });

    // Optional menu bar
    let mut client_top = title_h;
    if !spec.menu_items.is_empty() {
        let menu_rect = Rect::new(0, title_h, vp.right, title_h + 20);
        calls.push(ControlPanelDrawCall::FillRect {
            rect: menu_rect,
            color: if matches!(edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
                Rgb::WHITE
            } else {
                Rgb::CLASSIC_FACE
            },
            role: "inbox_menu_bar",
        });
        let mut mx = 8;
        for &item in spec.menu_items {
            let w = (item.len() as i32) * 6 + 12;
            calls.push(ControlPanelDrawCall::DrawTextEx {
                rect: Rect::xywh(mx, title_h + 1, w, 18),
                text: item.to_string(),
                color: Rgb::BLACK,
                font: ui_font,
                align_flags: draw_flags::DT_LEFT | draw_flags::DT_VCENTER | draw_flags::DT_SINGLELINE,
                role: "inbox_menu_item",
            });
            mx += w + 2;
        }
        client_top += 20;
    }

    // Client area
    calls.push(ControlPanelDrawCall::FillRect {
        rect: Rect::new(0, client_top, vp.right, vp.bottom),
        color: spec.client_bg,
        role: "inbox_client_bg",
    });

    calls
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn has_text(frame: &ControlPanelFrame, needle: &str) -> bool {
        frame.calls.iter().any(|c| match c {
            ControlPanelDrawCall::DrawTextEx { text, .. } => text == needle,
            _ => false,
        })
    }

    #[test]
    fn test_win31_control_panel_exact_12_applets_and_menu() {
        let state = ControlPanelState::new(WindowsEdition::Win31, 640, 480);
        let frame = emit_control_panel_draw_calls(&state);

        assert_eq!(WIN31_APPLETS.len(), 12);
        assert!(has_text(&frame, "Control Panel"));
        assert!(has_text(&frame, "Settings"));
        assert!(has_text(&frame, "Help"));
        for expected in [
            "Color",
            "Fonts",
            "Ports",
            "Mouse",
            "Desktop",
            "Keyboard",
            "Printers",
            "International",
            "Date/Time",
            "386 Enhanced",
            "Drivers",
            "Sound",
        ] {
            assert!(has_text(&frame, expected), "Missing Win 3.1 applet: {}", expected);
        }

        // Hit-test first applet ("Color")
        let first_applet = frame
            .hit_regions
            .iter()
            .find(|h| matches!(h.target, HitTarget::Applet { title: "Color", .. }))
            .expect("Color hit region");
        let cx = (first_applet.rect.left + first_applet.rect.right) / 2;
        let cy = (first_applet.rect.top + first_applet.rect.bottom) / 2;
        assert_eq!(
            hit_test_category_or_applet(&state, cx, cy),
            Some(HitTarget::Applet {
                id: "win31_color",
                title: "Color",
                cpl_module: "main.cpl",
                scid_category: scid_category::APPEARANCE,
            })
        );
    }

    #[test]
    fn test_classic_9x_nt4_2000_exact_17_applets_and_aliased_8pt() {
        for edition in [
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2000,
        ] {
            let state = ControlPanelState::new(edition, 800, 600);
            let frame = emit_control_panel_draw_calls(&state);
            assert_eq!(CLASSIC_9X_2K_APPLETS.len(), 17);
            for menu in ["File", "Edit", "View", "Favorites", "Tools", "Help"] {
                assert!(has_text(&frame, menu));
            }
            assert!(has_text(&frame, "Add/Remove Hardware"));
            assert!(has_text(&frame, "Network and Dial-up Connections"));
            assert!(has_text(&frame, "Users and Passwords"));

            // Verify crisp aliased 8pt labels
            let label_call = frame.calls.iter().find(|c| {
                matches!(
                    c,
                    ControlPanelDrawCall::DrawTextEx {
                        role: "classic_large_applet_label",
                        ..
                    }
                )
            });
            match label_call {
                Some(ControlPanelDrawCall::DrawTextEx { font, .. }) => {
                    assert_eq!(font.size_pt, 8);
                    assert!(!font.antialiased);
                }
                _ => panic!("Expected classic_large_applet_label"),
            }
        }
    }

    #[test]
    fn test_winxp_luna_category_view_10_categories_and_hover_underline() {
        let state = ControlPanelState::new(WindowsEdition::WinXp, 800, 600)
            .with_hover("xp_cat_appearance");
        let frame = emit_control_panel_draw_calls(&state);

        assert_eq!(XP_CATEGORIES.len(), 10);
        assert!(has_text(&frame, "Pick a category"));
        assert!(has_text(&frame, "Switch to Classic View"));
        assert!(has_text(&frame, "Windows Update"));
        assert!(has_text(&frame, "Help and Support"));

        // Verify #FFFFFF right pane and #003399 14pt heading
        assert!(frame.calls.iter().any(|c| matches!(
            c,
            ControlPanelDrawCall::FillRect {
                color: Rgb::WHITE,
                role: "xp_category_pane_bg",
                ..
            }
        )));
        assert!(frame.calls.iter().any(|c| matches!(
            c,
            ControlPanelDrawCall::DrawTextEx {
                text,
                color: Rgb::XP_HEADING_BLUE,
                font: FontSpec {
                    size_pt: 14,
                    weight: 700,
                    ..
                },
                role: "xp_pick_a_category_heading",
                ..
            } if text == "Pick a category"
        )));

        // Verify hovered category gets underline while non-hovered does not
        assert!(frame.calls.iter().any(|c| matches!(
            c,
            ControlPanelDrawCall::DrawTextEx {
                text,
                font: FontSpec { underline: true, weight: 700, .. },
                role: "xp_category_title",
                ..
            } if text == "Appearance and Themes"
        )));
        assert!(frame.calls.iter().any(|c| matches!(
            c,
            ControlPanelDrawCall::DrawTextEx {
                text,
                font: FontSpec { underline: false, weight: 700, .. },
                role: "xp_category_title",
                ..
            } if text == "Printers and Other Hardware"
        )));
    }

    #[test]
    fn test_win7_aero_8_categories_colors_dwm_and_icon_views() {
        let state = ControlPanelState::new(WindowsEdition::Win7, 1024, 720)
            .with_hover("win7_task_uninstall");
        let frame = emit_control_panel_draw_calls(&state);

        assert_eq!(WIN7_CATEGORIES.len(), 8);
        assert!(frame.count_by_layer(DrawApiLayer::DwmApi) >= 1);
        assert!(frame.count_by_layer(DrawApiLayer::UxTheme) >= 1);
        assert!(has_text(&frame, "Adjust your computer's settings"));
        assert!(has_text(&frame, "View by: Category v"));
        assert!(has_text(&frame, "Search Control Panel"));

        // Verify #006600 green category heading
        assert!(frame.calls.iter().any(|c| matches!(
            c,
            ControlPanelDrawCall::DrawTextEx {
                text,
                color: Rgb::WIN7_CAT_GREEN,
                role: "win7_category_heading",
                ..
            } if text == "System and Security"
        )));

        // Verify hovered #0066CC -> #3399FF underlined sub-task link
        assert!(frame.calls.iter().any(|c| matches!(
            c,
            ControlPanelDrawCall::DrawTextEx {
                text,
                color: Rgb::WIN7_LINK_HOT,
                font: FontSpec { underline: true, .. },
                role: "win7_subtask_link",
                ..
            } if text == "Uninstall a program"
        )));

        // Verify LargeIcons and SmallIcons views
        let large_frame =
            emit_control_panel_draw_calls(&state.clone().with_view(ControlPanelViewMode::LargeIcons));
        assert!(has_text(&large_frame, "View by: Large icons v"));
        assert!(large_frame
            .calls
            .iter()
            .any(|c| matches!(c, ControlPanelDrawCall::DrawIconEx { size: 32, role: "win7_large_applet_icon", .. })));

        let small_frame =
            emit_control_panel_draw_calls(&state.with_view(ControlPanelViewMode::SmallIcons));
        assert!(has_text(&small_frame, "View by: Small icons v"));
        assert!(small_frame
            .calls
            .iter()
            .any(|c| matches!(c, ControlPanelDrawCall::DrawIconEx { size: 16, role: "win7_small_applet_icon", .. })));
    }

    #[test]
    fn test_win10_and_win11_classic_and_settings_home_13_tiles() {
        for edition in [WindowsEdition::Win10, WindowsEdition::Win11] {
            let classic = ControlPanelState::new(edition, 1024, 720);
            let classic_frame = emit_control_panel_draw_calls(&classic);
            assert!(has_text(&classic_frame, "Adjust your computer's settings"));
            assert!(has_text(&classic_frame, "System and Security"));
            assert!(has_text(&classic_frame, "User Accounts"));
            assert!(has_text(&classic_frame, "Clock and Region"));

            let settings = ControlPanelState::new(edition, 1200, 800)
                .with_view(ControlPanelViewMode::SettingsHome);
            let settings_frame = emit_control_panel_draw_calls(&settings);
            assert_eq!(WIN10_11_SETTINGS_HOME_TILES.len(), 13);
            assert!(has_text(&settings_frame, "Windows Settings"));
            assert!(has_text(&settings_frame, "Find a setting"));
            for tile in [
                "System",
                "Devices",
                "Phone",
                "Network & Internet",
                "Personalization",
                "Apps",
                "Accounts",
                "Time & Language",
                "Gaming",
                "Ease of Access",
                "Search",
                "Privacy",
                "Update & Security",
            ] {
                assert!(
                    has_text(&settings_frame, tile),
                    "Missing Settings tile: {}",
                    tile
                );
            }

            // Hit-test a Settings tile
            let gaming_region = settings_frame
                .hit_regions
                .iter()
                .find(|h| matches!(h.target, HitTarget::SettingsTile { title: "Gaming", .. }))
                .expect("Gaming tile region");
            let hit = hit_test_category_or_applet(
                &settings,
                gaming_region.rect.left + 10,
                gaming_region.rect.top + 10,
            );
            assert!(matches!(
                hit,
                Some(HitTarget::SettingsTile {
                    id: "settings_gaming",
                    ..
                })
            ));
        }
    }

    #[test]
    fn test_inbox_apps_parity_across_all_editions() {
        for &edition in WindowsEdition::ALL {
            for spec in INBOX_APP_PARITY_TABLE {
                let calls = emit_inbox_app_chrome_draw_calls(edition, spec.app, 640, 480);
                assert!(!calls.is_empty());
                assert!(calls.iter().any(|c| matches!(
                    c,
                    ControlPanelDrawCall::DrawTextEx {
                        role: "inbox_window_title",
                        ..
                    }
                )));
            }
        }
    }
}
