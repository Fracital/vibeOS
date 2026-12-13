//! Shared Windows Draw-Call IR (`AppDrawOp`, `DrawList`) and Win32
//! theme/GDI primitives for inbox applications across Classic, XP Luna,
//! Windows 7 Aero, Windows 10 Fluent, and Windows 11 Mica.

use alloc::string::{String, ToString};
use alloc::vec::Vec;

/// Supported Windows visual style eras for inbox app draw-call emission.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ThemeEra {
    Classic,
    XpLunaBlue,
    XpLunaOlive,
    XpLunaSilver,
    Win7Aero,
    Win10Fluent,
    Win11MicaLight,
    Win11MicaDark,
}

impl ThemeEra {
    /// Returns all supported eras in chronological order.
    pub const fn all() -> [ThemeEra; 8] {
        [
            ThemeEra::Classic,
            ThemeEra::XpLunaBlue,
            ThemeEra::XpLunaOlive,
            ThemeEra::XpLunaSilver,
            ThemeEra::Win7Aero,
            ThemeEra::Win10Fluent,
            ThemeEra::Win11MicaLight,
            ThemeEra::Win11MicaDark,
        ]
    }

    /// True when `uxtheme.dll` visual styles are active (all eras except Classic).
    pub const fn is_themed(self) -> bool {
        !matches!(self, ThemeEra::Classic)
    }

    /// True for Windows XP Luna color schemes.
    pub const fn is_xp_luna(self) -> bool {
        matches!(
            self,
            ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver
        )
    }

    /// True for Windows 7 Aero Glass.
    pub const fn is_aero(self) -> bool {
        matches!(self, ThemeEra::Win7Aero)
    }

    /// True for Windows 11 dark theme.
    pub const fn is_dark(self) -> bool {
        matches!(self, ThemeEra::Win11MicaDark)
    }

    /// Standard title bar height in pixels at 96 DPI.
    pub const fn caption_height(self) -> i32 {
        match self {
            ThemeEra::Classic => 19,
            ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver => 26,
            ThemeEra::Win7Aero => 28,
            ThemeEra::Win10Fluent => 30,
            ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark => 32,
        }
    }

    /// Standard window frame border thickness in pixels at 96 DPI.
    pub const fn border_width(self) -> i32 {
        match self {
            ThemeEra::Classic => 4,
            ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver => 4,
            ThemeEra::Win7Aero => 8,
            ThemeEra::Win10Fluent | ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark => 1,
        }
    }

    /// Standard UI font face name for this Windows era.
    pub const fn ui_font_name(self) -> &'static str {
        match self {
            ThemeEra::Classic => "MS Sans Serif",
            ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver => "Tahoma",
            ThemeEra::Win7Aero | ThemeEra::Win10Fluent => "Segoe UI",
            ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark => "Segoe UI Variable",
        }
    }

    /// Standard UI font point size at 96 DPI.
    pub const fn ui_font_size(self) -> i32 {
        match self {
            ThemeEra::Classic | ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver => 8,
            ThemeEra::Win7Aero | ThemeEra::Win10Fluent | ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark => 9,
        }
    }

    /// Dialog / 3D face background color (`COLOR_3DFACE`).
    pub const fn face_bg(self) -> Rgba {
        match self {
            ThemeEra::Classic => Rgba::rgb(0xD4, 0xD0, 0xC8),
            ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive => Rgba::rgb(0xEC, 0xE9, 0xD8),
            ThemeEra::XpLunaSilver => Rgba::rgb(0xE0, 0xDF, 0xE3),
            ThemeEra::Win7Aero | ThemeEra::Win10Fluent => Rgba::rgb(0xF0, 0xF0, 0xF0),
            ThemeEra::Win11MicaLight => Rgba::rgb(0xF3, 0xF3, 0xF3),
            ThemeEra::Win11MicaDark => Rgba::rgb(0x20, 0x20, 0x20),
        }
    }

    /// Editable / document window background color (`COLOR_WINDOW`).
    pub const fn window_bg(self) -> Rgba {
        if self.is_dark() {
            Rgba::rgb(0x1E, 0x1E, 0x1E)
        } else {
            Rgba::WHITE
        }
    }

    /// Primary text color (`COLOR_WINDOWTEXT`).
    pub const fn text_color(self) -> Rgba {
        if self.is_dark() {
            Rgba::rgb(0xFF, 0xFF, 0xFF)
        } else {
            Rgba::BLACK
        }
    }

    /// Disabled text color (`COLOR_GRAYTEXT`).
    pub const fn disabled_text_color(self) -> Rgba {
        if self.is_dark() {
            Rgba::rgb(0x80, 0x80, 0x80)
        } else {
            Rgba::rgb(0x80, 0x80, 0x80)
        }
    }

    /// Selected item background (`COLOR_HIGHLIGHT`).
    pub const fn highlight_bg(self) -> Rgba {
        match self {
            ThemeEra::Classic => Rgba::rgb(0x0A, 0x24, 0x6A),
            ThemeEra::XpLunaBlue => Rgba::rgb(0x31, 0x6A, 0xC5),
            ThemeEra::XpLunaOlive => Rgba::rgb(0x93, 0xA0, 0x70),
            ThemeEra::XpLunaSilver => Rgba::rgb(0xB2, 0xB4, 0xBF),
            ThemeEra::Win7Aero => Rgba::rgb(0x33, 0x99, 0xFF),
            ThemeEra::Win10Fluent => Rgba::rgb(0x00, 0x78, 0xD7),
            ThemeEra::Win11MicaLight => Rgba::rgb(0x00, 0x67, 0xC0),
            ThemeEra::Win11MicaDark => Rgba::rgb(0x4C, 0xC2, 0xFF),
        }
    }

    /// Selected item text color (`COLOR_HIGHLIGHTTEXT`).
    pub const fn highlight_text(self) -> Rgba {
        match self {
            ThemeEra::Win11MicaDark => Rgba::BLACK,
            _ => Rgba::WHITE,
        }
    }

    /// Active title bar gradient start color.
    pub const fn caption_active_start(self) -> Rgba {
        match self {
            ThemeEra::Classic => Rgba::rgb(0x0A, 0x24, 0x6A),
            ThemeEra::XpLunaBlue => Rgba::rgb(0x00, 0x58, 0xEE),
            ThemeEra::XpLunaOlive => Rgba::rgb(0xA5, 0xB3, 0x7E),
            ThemeEra::XpLunaSilver => Rgba::rgb(0xC8, 0xCA, 0xD4),
            ThemeEra::Win7Aero => Rgba::rgba(0xB9, 0xD1, 0xEA, 0xD8),
            ThemeEra::Win10Fluent => Rgba::WHITE,
            ThemeEra::Win11MicaLight => Rgba::rgb(0xF3, 0xF3, 0xF3),
            ThemeEra::Win11MicaDark => Rgba::rgb(0x20, 0x20, 0x20),
        }
    }

    /// Active title bar gradient end color.
    pub const fn caption_active_end(self) -> Rgba {
        match self {
            ThemeEra::Classic => Rgba::rgb(0xA6, 0xCA, 0xF0),
            ThemeEra::XpLunaBlue => Rgba::rgb(0x35, 0x93, 0xFF),
            ThemeEra::XpLunaOlive => Rgba::rgb(0xC5, 0xD2, 0xA0),
            ThemeEra::XpLunaSilver => Rgba::rgb(0xE1, 0xE2, 0xEC),
            ThemeEra::Win7Aero => Rgba::rgba(0xD7, 0xE4, 0xF2, 0xD8),
            ThemeEra::Win10Fluent => Rgba::WHITE,
            ThemeEra::Win11MicaLight => Rgba::rgb(0xF3, 0xF3, 0xF3),
            ThemeEra::Win11MicaDark => Rgba::rgb(0x20, 0x20, 0x20),
        }
    }

    /// Active title bar text color.
    pub const fn caption_text(self, active: bool) -> Rgba {
        if !active {
            return match self {
                ThemeEra::Classic => Rgba::rgb(0xD4, 0xD0, 0xC8),
                ThemeEra::XpLunaBlue => Rgba::rgb(0xD8, 0xE4, 0xF8),
                ThemeEra::Win11MicaDark => Rgba::rgb(0x99, 0x99, 0x99),
                _ => Rgba::rgb(0x66, 0x66, 0x66),
            };
        }
        match self {
            ThemeEra::Classic | ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive => Rgba::WHITE,
            ThemeEra::XpLunaSilver | ThemeEra::Win7Aero | ThemeEra::Win10Fluent | ThemeEra::Win11MicaLight => {
                Rgba::BLACK
            }
            ThemeEra::Win11MicaDark => Rgba::WHITE,
        }
    }

    /// Separator / subtle border line color.
    pub const fn separator_color(self) -> Rgba {
        if self.is_dark() {
            Rgba::rgb(0x38, 0x38, 0x38)
        } else {
            Rgba::rgb(0xAC, 0xA8, 0x99)
        }
    }

    /// Authentic Microsoft Windows product name for Winver.
    pub const fn winver_product_name(self) -> &'static str {
        match self {
            ThemeEra::Classic => "Microsoft Windows 2000",
            ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver => {
                "Microsoft Windows XP"
            }
            ThemeEra::Win7Aero => "Microsoft Windows 7",
            ThemeEra::Win10Fluent => "Microsoft Windows 10",
            ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark => "Microsoft Windows 11",
        }
    }

    /// Authentic Windows version and build string for Winver.
    pub const fn winver_version_line(self) -> &'static str {
        match self {
            ThemeEra::Classic => "Version 5.0 (Build 2195: Service Pack 4)",
            ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver => {
                "Version 5.1 (Build 2600.xpsp_sp3_gdr.130704-0421 : Service Pack 3)"
            }
            ThemeEra::Win7Aero => "Version 6.1 (Build 7601: Service Pack 1)",
            ThemeEra::Win10Fluent => "Version 22H2 (OS Build 19045.3803)",
            ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark => {
                "Version 23H2 (OS Build 22631.3007)"
            }
        }
    }

    /// Authentic Microsoft copyright notice for Winver.
    pub const fn winver_copyright(self) -> &'static str {
        match self {
            ThemeEra::Classic => "Copyright (c) 1981-1999 Microsoft Corporation",
            ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver => {
                "Copyright (c) 1981-2001 Microsoft Corporation"
            }
            ThemeEra::Win7Aero => "Copyright (c) 2009 Microsoft Corporation. All rights reserved.",
            ThemeEra::Win10Fluent => {
                "Copyright (c) Microsoft Corporation. All rights reserved."
            }
            ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark => {
                "Copyright (c) Microsoft Corporation. All rights reserved."
            }
        }
    }

    /// Era-specific Winver banner bitmap identifier.
    pub const fn winver_banner_id(self) -> &'static str {
        match self {
            ThemeEra::Classic => "winver.banner.classic",
            ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver => {
                "winver.banner.xp"
            }
            ThemeEra::Win7Aero => "winver.banner.win7",
            ThemeEra::Win10Fluent => "winver.banner.win10",
            ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark => "winver.banner.win11",
        }
    }
}

/// Straight-alpha 8-bit RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const BLACK: Rgba = Rgba::rgb(0x00, 0x00, 0x00);
    pub const WHITE: Rgba = Rgba::rgb(0xFF, 0xFF, 0xFF);
    pub const RED: Rgba = Rgba::rgb(0xFF, 0x00, 0x00);
    pub const GREEN: Rgba = Rgba::rgb(0x00, 0xFF, 0x00);
    pub const BLUE: Rgba = Rgba::rgb(0x00, 0x00, 0xFF);
    pub const YELLOW: Rgba = Rgba::rgb(0xFF, 0xFF, 0x00);
    pub const PURPLE: Rgba = Rgba::rgb(0xFF, 0x00, 0xFF);

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 0xFF }
    }

    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    /// Converts to Win32 `COLORREF` (`0x00BBGGRR`).
    pub const fn to_colorref(self) -> u32 {
        (self.r as u32) | ((self.g as u32) << 8) | ((self.b as u32) << 16)
    }

    /// Converts to `0xAARRGGBB`.
    pub const fn to_argb(self) -> u32 {
        ((self.a as u32) << 24)
            | ((self.r as u32) << 16)
            | ((self.g as u32) << 8)
            | (self.b as u32)
    }
}

/// Win32 integer rectangle (`RECT`: left, top, right, bottom).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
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

    pub const fn from_xywh(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        }
    }

    pub const fn width(self) -> i32 {
        if self.right > self.left {
            self.right - self.left
        } else {
            0
        }
    }

    pub const fn height(self) -> i32 {
        if self.bottom > self.top {
            self.bottom - self.top
        } else {
            0
        }
    }

    pub const fn deflate(self, dx: i32, dy: i32) -> Self {
        Self {
            left: self.left + dx,
            top: self.top + dy,
            right: self.right - dx,
            bottom: self.bottom - dy,
        }
    }

    pub const fn is_empty(self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }
}

// ============================================================================
// Exact Win32 `DrawText` / `DrawEdge` / `DrawFrameControl` Constants
// ============================================================================

pub const DT_TOP: u32 = 0x0000_0000;
pub const DT_LEFT: u32 = 0x0000_0000;
pub const DT_CENTER: u32 = 0x0000_0001;
pub const DT_RIGHT: u32 = 0x0000_0002;
pub const DT_VCENTER: u32 = 0x0000_0004;
pub const DT_BOTTOM: u32 = 0x0000_0008;
pub const DT_WORDBREAK: u32 = 0x0000_0010;
pub const DT_SINGLELINE: u32 = 0x0000_0020;
pub const DT_NOPREFIX: u32 = 0x0000_0800;
pub const DT_END_ELLIPSIS: u32 = 0x0000_8000;

pub const BDR_RAISEDOUTER: u32 = 0x0001;
pub const BDR_SUNKENOUTER: u32 = 0x0002;
pub const BDR_RAISEDINNER: u32 = 0x0004;
pub const BDR_SUNKENINNER: u32 = 0x0008;

pub const EDGE_RAISED: u32 = BDR_RAISEDOUTER | BDR_RAISEDINNER;
pub const EDGE_SUNKEN: u32 = BDR_SUNKENOUTER | BDR_SUNKENINNER;
pub const EDGE_ETCHED: u32 = BDR_SUNKENOUTER | BDR_RAISEDINNER;
pub const EDGE_BUMP: u32 = BDR_RAISEDOUTER | BDR_SUNKENINNER;

pub const BF_LEFT: u32 = 0x0001;
pub const BF_TOP: u32 = 0x0002;
pub const BF_RIGHT: u32 = 0x0004;
pub const BF_BOTTOM: u32 = 0x0008;
pub const BF_RECT: u32 = BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM;
pub const BF_MIDDLE: u32 = 0x0800;
pub const BF_SOFT: u32 = 0x1000;
pub const BF_FLAT: u32 = 0x4000;

pub const DFC_CAPTION: u32 = 1;
pub const DFC_MENU: u32 = 2;
pub const DFC_SCROLL: u32 = 3;
pub const DFC_BUTTON: u32 = 4;
pub const DFC_POPUPMENU: u32 = 5;

pub const DFCS_CAPTIONCLOSE: u32 = 0x0000;
pub const DFCS_CAPTIONMIN: u32 = 0x0001;
pub const DFCS_CAPTIONMAX: u32 = 0x0002;
pub const DFCS_CAPTIONRESTORE: u32 = 0x0003;
pub const DFCS_CAPTIONHELP: u32 = 0x0004;

pub const DFCS_SCROLLUP: u32 = 0x0000;
pub const DFCS_SCROLLDOWN: u32 = 0x0001;
pub const DFCS_SCROLLLEFT: u32 = 0x0002;
pub const DFCS_SCROLLRIGHT: u32 = 0x0003;
pub const DFCS_SCROLLCOMBOBOX: u32 = 0x0005;
pub const DFCS_SCROLLSIZEGRIP: u32 = 0x0008;

pub const DFCS_BUTTONCHECK: u32 = 0x0000;
pub const DFCS_BUTTONRADIO: u32 = 0x0004;
pub const DFCS_BUTTONPUSH: u32 = 0x0010;

pub const DFCS_INACTIVE: u32 = 0x0100;
pub const DFCS_PUSHED: u32 = 0x0200;
pub const DFCS_CHECKED: u32 = 0x0400;

// ============================================================================
// Exact Win32 `uxtheme.dll` / `vsstyle.h` Class, Part, and State Constants
// ============================================================================

/// Visual style class name passed to `OpenThemeData`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ThemeClass {
    Window,
    Menu,
    Edit,
    ScrollBar,
    Status,
    Tab,
    Header,
    ListView,
    TreeView,
    Button,
    ToolBar,
    ComboBox,
    ExplorerBar,
}

impl ThemeClass {
    /// Canonical Win32 `OpenThemeData` class name string.
    pub const fn as_str(self) -> &'static str {
        match self {
            ThemeClass::Window => "Window",
            ThemeClass::Menu => "Menu",
            ThemeClass::Edit => "Edit",
            ThemeClass::ScrollBar => "ScrollBar",
            ThemeClass::Status => "Status",
            ThemeClass::Tab => "Tab",
            ThemeClass::Header => "Header",
            ThemeClass::ListView => "ListView",
            ThemeClass::TreeView => "TreeView",
            ThemeClass::Button => "Button",
            ThemeClass::ToolBar => "Toolbar",
            ThemeClass::ComboBox => "ComboBox",
            ThemeClass::ExplorerBar => "ExplorerBar",
        }
    }
}

// WINDOW parts and states
pub const WP_CAPTION: i32 = 1;
pub const WP_FRAMELEFT: i32 = 7;
pub const WP_FRAMERIGHT: i32 = 8;
pub const WP_FRAMEBOTTOM: i32 = 9;
pub const WP_MINBUTTON: i32 = 15;
pub const WP_MAXBUTTON: i32 = 17;
pub const WP_CLOSEBUTTON: i32 = 18;
pub const WP_RESTOREBUTTON: i32 = 21;

pub const CS_ACTIVE: i32 = 1;
pub const CS_INACTIVE: i32 = 2;
pub const FS_ACTIVE: i32 = 1;
pub const FS_INACTIVE: i32 = 2;
pub const MINBS_NORMAL: i32 = 1;
pub const MAXBS_NORMAL: i32 = 1;
pub const CLS_NORMAL: i32 = 1;

// MENU parts and states
pub const MENU_BARBACKGROUND: i32 = 7;
pub const MENU_BARITEM: i32 = 8;
pub const MB_ACTIVE: i32 = 1;
pub const MB_INACTIVE: i32 = 2;
pub const MPI_NORMAL: i32 = 1;
pub const MPI_HOT: i32 = 2;
pub const MPI_DISABLED: i32 = 3;

// EDIT parts and states
pub const EP_EDITTEXT: i32 = 1;
pub const ETS_NORMAL: i32 = 1;
pub const ETS_HOT: i32 = 2;
pub const ETS_SELECTED: i32 = 3;
pub const ETS_DISABLED: i32 = 4;
pub const ETS_FOCUSED: i32 = 5;
pub const ETS_READONLY: i32 = 6;

// SCROLLBAR parts and states
pub const SBP_ARROWBTN: i32 = 1;
pub const SBP_THUMBBTNHORZ: i32 = 2;
pub const SBP_THUMBBTNVERT: i32 = 3;
pub const SBP_LOWERTRACKHORZ: i32 = 4;
pub const SBP_UPPERTRACKHORZ: i32 = 5;
pub const SBP_LOWERTRACKVERT: i32 = 6;
pub const SBP_UPPERTRACKVERT: i32 = 7;
pub const SBP_GRIPPERHORZ: i32 = 8;
pub const SBP_GRIPPERVERT: i32 = 9;
pub const SBP_SIZEBOX: i32 = 10;

pub const ABS_UPNORMAL: i32 = 1;
pub const ABS_DOWNNORMAL: i32 = 5;
pub const ABS_LEFTNORMAL: i32 = 9;
pub const ABS_RIGHTNORMAL: i32 = 13;
pub const SCRBS_NORMAL: i32 = 1;
pub const SCRBS_HOT: i32 = 2;
pub const SCRBS_PRESSED: i32 = 3;
pub const SCRBS_DISABLED: i32 = 4;

// STATUS parts
pub const SP_PANE: i32 = 1;
pub const SP_GRIPPERPANE: i32 = 2;
pub const SP_GRIPPER: i32 = 3;

// TAB parts and states
pub const TABP_TABITEM: i32 = 1;
pub const TABP_TABITEMLEFTEDGE: i32 = 2;
pub const TABP_TABITEMRIGHTEDGE: i32 = 3;
pub const TABP_PANE: i32 = 9;
pub const TABP_BODY: i32 = 10;

pub const TIS_NORMAL: i32 = 1;
pub const TIS_HOT: i32 = 2;
pub const TIS_SELECTED: i32 = 3;
pub const TIS_DISABLED: i32 = 4;
pub const TIS_FOCUSED: i32 = 5;

// HEADER parts and states
pub const HP_HEADERITEM: i32 = 1;
pub const HP_HEADERSORTARROW: i32 = 4;
pub const HIS_NORMAL: i32 = 1;
pub const HIS_HOT: i32 = 2;
pub const HIS_PRESSED: i32 = 3;
pub const HIS_SORTEDNORMAL: i32 = 4;

// LISTVIEW parts and states
pub const LVP_LISTITEM: i32 = 1;
pub const LISS_NORMAL: i32 = 1;
pub const LISS_HOT: i32 = 2;
pub const LISS_SELECTED: i32 = 3;
pub const LISS_DISABLED: i32 = 4;
pub const LISS_SELECTEDNOTFOCUS: i32 = 5;

// TREEVIEW parts and states
pub const TVP_TREEITEM: i32 = 1;
pub const TVP_GLYPH: i32 = 2;
pub const TVP_BRANCH: i32 = 3;
pub const TREIS_NORMAL: i32 = 1;
pub const TREIS_HOT: i32 = 2;
pub const TREIS_SELECTED: i32 = 3;
pub const GLPS_CLOSED: i32 = 1;
pub const GLPS_OPENED: i32 = 2;

// BUTTON parts and states
pub const BP_PUSHBUTTON: i32 = 1;
pub const BP_RADIOBUTTON: i32 = 2;
pub const BP_CHECKBOX: i32 = 3;
pub const BP_GROUPBOX: i32 = 4;

pub const PBS_NORMAL: i32 = 1;
pub const PBS_HOT: i32 = 2;
pub const PBS_PRESSED: i32 = 3;
pub const PBS_DISABLED: i32 = 4;
pub const PBS_DEFAULTED: i32 = 5;

pub const RBS_UNCHECKEDNORMAL: i32 = 1;
pub const RBS_CHECKEDNORMAL: i32 = 5;

pub const CBS_UNCHECKEDNORMAL: i32 = 1;
pub const CBS_CHECKEDNORMAL: i32 = 5;

pub const GBS_NORMAL: i32 = 1;

// TOOLBAR parts and states
pub const TP_BUTTON: i32 = 1;
pub const TP_DROPDOWNBUTTON: i32 = 2;
pub const TP_SEPARATOR: i32 = 5;
pub const TS_NORMAL: i32 = 1;
pub const TS_HOT: i32 = 2;
pub const TS_PRESSED: i32 = 3;
pub const TS_DISABLED: i32 = 4;
pub const TS_CHECKED: i32 = 5;

// COMBOBOX parts and states
pub const CP_DROPDOWNBUTTON: i32 = 1;
pub const CP_BACKGROUND: i32 = 2;
pub const CP_BORDER: i32 = 4;
pub const CP_READONLY: i32 = 5;
pub const CBXS_NORMAL: i32 = 1;
pub const CBXS_HOT: i32 = 2;
pub const CBXS_PRESSED: i32 = 3;
pub const CBXS_DISABLED: i32 = 4;

// EXPLORERBAR parts and states
pub const EBP_HEADERBACKGROUND: i32 = 1;
pub const EBP_NORMALGROUPBACKGROUND: i32 = 5;
pub const EBP_NORMALGROUPHEAD: i32 = 8;
pub const EBP_SPECIALGROUPBACKGROUND: i32 = 9;
pub const EBP_SPECIALGROUPHEAD: i32 = 12;

// ============================================================================
// Exact Windows Draw-Call IR (`AppDrawOp` & `DrawList`)
// ============================================================================

/// A single authentic Win32 `uxtheme` or GDI draw call emitted by an inbox app.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AppDrawOp {
    /// `uxtheme!DrawThemeBackground(hTheme, hdc, iPartId, iStateId, pRect, pClipRect)`
    DrawThemeBackground {
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
        rect: Rect,
        clip: Option<Rect>,
    },
    /// `uxtheme!DrawThemeText(hTheme, hdc, iPartId, iStateId, pszText, cchText, dwTextFlags, pRect)`
    DrawThemeText {
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
        text: String,
        flags: u32,
        rect: Rect,
        color: Option<Rgba>,
    },
    /// `user32!DrawEdge(hdc, qrc, edge, grfFlags)`
    DrawEdge {
        rect: Rect,
        edge: u32,
        flags: u32,
    },
    /// `user32!DrawFrameControl(hdc, lprc, uType, uState)`
    DrawFrameControl {
        rect: Rect,
        kind: u32,
        state: u32,
    },
    /// `user32!FillRect(hdc, lprc, hbr)`
    FillRect {
        rect: Rect,
        color: Rgba,
    },
    /// `msimg32!GradientFill`
    GradientFill {
        rect: Rect,
        start_color: Rgba,
        end_color: Rgba,
        vertical: bool,
    },
    /// `gdi32!ExtTextOutW`
    ExtTextOut {
        x: i32,
        y: i32,
        rect: Rect,
        text: String,
        color: Rgba,
        bg_color: Option<Rgba>,
        font_name: String,
        font_size: i32,
        bold: bool,
        italic: bool,
        underline: bool,
        flags: u32,
    },
    /// `gdi32!MoveToEx` + `gdi32!LineTo`
    Line {
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
        color: Rgba,
        width: i32,
    },
    /// `gdi32!Polyline`
    Polyline {
        points: Vec<(i32, i32)>,
        color: Rgba,
        width: i32,
    },
    /// `user32!DrawIconEx`
    Icon {
        rect: Rect,
        icon_id: String,
    },
    /// `gdi32!BitBlt` / `StretchBlt` of a named system bitmap resource
    Bitmap {
        rect: Rect,
        bitmap_id: String,
    },
}

/// Ordered sequence of Win32 draw calls produced by an inbox app emitter.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DrawList {
    pub ops: Vec<AppDrawOp>,
}

impl DrawList {
    pub fn new() -> Self {
        Self { ops: Vec::new() }
    }

    pub fn push(&mut self, op: AppDrawOp) {
        self.ops.push(op);
    }

    pub fn len(&self) -> usize {
        self.ops.len()
    }

    pub fn is_empty(&self) -> bool {
        self.ops.is_empty()
    }

    pub fn draw_theme_bg(
        &mut self,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
        rect: Rect,
    ) {
        self.ops.push(AppDrawOp::DrawThemeBackground {
            class,
            part_id,
            state_id,
            rect,
            clip: None,
        });
    }

    pub fn draw_theme_text(
        &mut self,
        class: ThemeClass,
        part_id: i32,
        state_id: i32,
        text: &str,
        flags: u32,
        rect: Rect,
        color: Option<Rgba>,
    ) {
        self.ops.push(AppDrawOp::DrawThemeText {
            class,
            part_id,
            state_id,
            text: text.to_string(),
            flags,
            rect,
            color,
        });
    }

    pub fn draw_edge(&mut self, rect: Rect, edge: u32, flags: u32) {
        self.ops.push(AppDrawOp::DrawEdge { rect, edge, flags });
    }

    pub fn draw_frame_control(&mut self, rect: Rect, kind: u32, state: u32) {
        self.ops
            .push(AppDrawOp::DrawFrameControl { rect, kind, state });
    }

    pub fn fill_rect(&mut self, rect: Rect, color: Rgba) {
        self.ops.push(AppDrawOp::FillRect { rect, color });
    }

    pub fn gradient_fill(&mut self, rect: Rect, start_color: Rgba, end_color: Rgba, vertical: bool) {
        self.ops.push(AppDrawOp::GradientFill {
            rect,
            start_color,
            end_color,
            vertical,
        });
    }

    pub fn ext_text_out(
        &mut self,
        rect: Rect,
        text: &str,
        color: Rgba,
        font_name: &str,
        font_size: i32,
        flags: u32,
    ) {
        self.ops.push(AppDrawOp::ExtTextOut {
            x: rect.left,
            y: rect.top,
            rect,
            text: text.to_string(),
            color,
            bg_color: None,
            font_name: font_name.to_string(),
            font_size,
            bold: false,
            italic: false,
            underline: false,
            flags,
        });
    }

    #[allow(clippy::too_many_arguments)]
    pub fn ext_text_out_styled(
        &mut self,
        rect: Rect,
        text: &str,
        color: Rgba,
        bg_color: Option<Rgba>,
        font_name: &str,
        font_size: i32,
        bold: bool,
        italic: bool,
        underline: bool,
        flags: u32,
    ) {
        self.ops.push(AppDrawOp::ExtTextOut {
            x: rect.left,
            y: rect.top,
            rect,
            text: text.to_string(),
            color,
            bg_color,
            font_name: font_name.to_string(),
            font_size,
            bold,
            italic,
            underline,
            flags,
        });
    }

    pub fn line(&mut self, x1: i32, y1: i32, x2: i32, y2: i32, color: Rgba, width: i32) {
        self.ops.push(AppDrawOp::Line {
            x1,
            y1,
            x2,
            y2,
            color,
            width,
        });
    }

    pub fn polyline(&mut self, points: Vec<(i32, i32)>, color: Rgba, width: i32) {
        self.ops.push(AppDrawOp::Polyline {
            points,
            color,
            width,
        });
    }

    pub fn icon(&mut self, rect: Rect, icon_id: &str) {
        self.ops.push(AppDrawOp::Icon {
            rect,
            icon_id: icon_id.to_string(),
        });
    }

    pub fn bitmap(&mut self, rect: Rect, bitmap_id: &str) {
        self.ops.push(AppDrawOp::Bitmap {
            rect,
            bitmap_id: bitmap_id.to_string(),
        });
    }

    /// Emits authentic top-level Windows frame chrome and returns the inner client rectangle.
    #[allow(clippy::too_many_arguments)]
    pub fn emit_window_chrome(
        &mut self,
        era: ThemeEra,
        rect: Rect,
        title: &str,
        icon_id: &str,
        active: bool,
        has_min: bool,
        has_max: bool,
        has_close: bool,
    ) -> Rect {
        let cap_h = era.caption_height();
        let bw = era.border_width();
        let cap_state = if active { CS_ACTIVE } else { CS_INACTIVE };
        let frame_state = if active { FS_ACTIVE } else { FS_INACTIVE };

        let cap_rect = Rect::new(rect.left, rect.top, rect.right, rect.top + cap_h);
        let left_frame = Rect::new(rect.left, rect.top + cap_h, rect.left + bw, rect.bottom - bw);
        let right_frame = Rect::new(
            rect.right - bw,
            rect.top + cap_h,
            rect.right,
            rect.bottom - bw,
        );
        let bottom_frame = Rect::new(rect.left, rect.bottom - bw, rect.right, rect.bottom);
        let client_rect = Rect::new(
            rect.left + bw,
            rect.top + cap_h,
            rect.right - bw,
            rect.bottom - bw,
        );

        // Fill window face behind client controls.
        self.fill_rect(client_rect, era.face_bg());

        if era.is_themed() {
            self.draw_theme_bg(ThemeClass::Window, WP_CAPTION, cap_state, cap_rect);
            self.draw_theme_bg(ThemeClass::Window, WP_FRAMELEFT, frame_state, left_frame);
            self.draw_theme_bg(ThemeClass::Window, WP_FRAMERIGHT, frame_state, right_frame);
            self.draw_theme_bg(ThemeClass::Window, WP_FRAMEBOTTOM, frame_state, bottom_frame);
        } else {
            self.draw_edge(rect, EDGE_RAISED, BF_RECT | BF_MIDDLE);
            let inner_cap = Rect::new(
                rect.left + bw,
                rect.top + bw,
                rect.right - bw,
                rect.top + cap_h,
            );
            let (c_start, c_end) = if active {
                (era.caption_active_start(), era.caption_active_end())
            } else {
                (Rgba::rgb(0x80, 0x80, 0x80), Rgba::rgb(0xC0, 0xC0, 0xC0))
            };
            self.gradient_fill(inner_cap, c_start, c_end, false);
        }

        // Small window icon at left of title bar.
        let icon_rect = Rect::from_xywh(
            rect.left + bw + 4,
            rect.top + ((cap_h - 16) / 2).max(2),
            16,
            16,
        );
        self.icon(icon_rect, icon_id);

        // Caption buttons from right to left.
        let btn_w = if era.is_themed() { 21 } else { 16 };
        let btn_h = if era.is_themed() { 21 } else { 14 };
        let btn_y = rect.top + ((cap_h - btn_h) / 2).max(2);
        let mut cursor_x = rect.right - bw - 2;

        if has_close {
            cursor_x -= btn_w;
            let r = Rect::from_xywh(cursor_x, btn_y, btn_w, btn_h);
            if era.is_themed() {
                self.draw_theme_bg(ThemeClass::Window, WP_CLOSEBUTTON, CLS_NORMAL, r);
            } else {
                self.draw_frame_control(r, DFC_CAPTION, DFCS_CAPTIONCLOSE);
            }
            cursor_x -= 2;
        }
        if has_max {
            cursor_x -= btn_w;
            let r = Rect::from_xywh(cursor_x, btn_y, btn_w, btn_h);
            if era.is_themed() {
                self.draw_theme_bg(ThemeClass::Window, WP_MAXBUTTON, MAXBS_NORMAL, r);
            } else {
                self.draw_frame_control(r, DFC_CAPTION, DFCS_CAPTIONMAX);
            }
            cursor_x -= 2;
        }
        if has_min {
            cursor_x -= btn_w;
            let r = Rect::from_xywh(cursor_x, btn_y, btn_w, btn_h);
            if era.is_themed() {
                self.draw_theme_bg(ThemeClass::Window, WP_MINBUTTON, MINBS_NORMAL, r);
            } else {
                self.draw_frame_control(r, DFC_CAPTION, DFCS_CAPTIONMIN);
            }
            cursor_x -= 2;
        }

        let title_rect = Rect::new(icon_rect.right + 4, rect.top + 2, cursor_x - 2, rect.top + cap_h);
        if era.is_themed() {
            self.draw_theme_text(
                ThemeClass::Window,
                WP_CAPTION,
                cap_state,
                title,
                DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS,
                title_rect,
                Some(era.caption_text(active)),
            );
        } else {
            self.ext_text_out_styled(
                title_rect,
                title,
                era.caption_text(active),
                None,
                era.ui_font_name(),
                era.ui_font_size(),
                true,
                false,
                false,
                DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS,
            );
        }

        client_rect
    }

    /// Emits a standard Win32 top-level menu bar and returns the remaining client rectangle below it.
    pub fn emit_menu_bar(
        &mut self,
        era: ThemeEra,
        client_rect: Rect,
        items: &[&str],
        active: bool,
        hot_index: Option<usize>,
    ) -> Rect {
        let menu_h = 20;
        let bar_rect = Rect::new(
            client_rect.left,
            client_rect.top,
            client_rect.right,
            client_rect.top + menu_h,
        );

        if era.is_themed() {
            let bar_state = if active { MB_ACTIVE } else { MB_INACTIVE };
            self.draw_theme_bg(ThemeClass::Menu, MENU_BARBACKGROUND, bar_state, bar_rect);
        } else {
            self.fill_rect(bar_rect, era.face_bg());
        }

        let mut x = bar_rect.left + 4;
        for (idx, item) in items.iter().enumerate() {
            let item_w = (item.len() as i32) * 7 + 12;
            let item_rect = Rect::from_xywh(x, bar_rect.top + 1, item_w, menu_h - 2);
            let is_hot = hot_index == Some(idx);
            let item_state = if is_hot { MPI_HOT } else { MPI_NORMAL };

            if era.is_themed() {
                self.draw_theme_bg(ThemeClass::Menu, MENU_BARITEM, item_state, item_rect);
                self.draw_theme_text(
                    ThemeClass::Menu,
                    MENU_BARITEM,
                    item_state,
                    item,
                    DT_CENTER | DT_VCENTER | DT_SINGLELINE,
                    item_rect,
                    Some(if is_hot {
                        era.highlight_text()
                    } else {
                        era.text_color()
                    }),
                );
            } else {
                if is_hot {
                    self.fill_rect(item_rect, era.highlight_bg());
                }
                self.ext_text_out(
                    item_rect,
                    item,
                    if is_hot {
                        era.highlight_text()
                    } else {
                        era.text_color()
                    },
                    era.ui_font_name(),
                    era.ui_font_size(),
                    DT_CENTER | DT_VCENTER | DT_SINGLELINE,
                );
            }
            x += item_w;
        }

        self.line(
            bar_rect.left,
            bar_rect.bottom - 1,
            bar_rect.right,
            bar_rect.bottom - 1,
            era.separator_color(),
            1,
        );

        Rect::new(
            client_rect.left,
            bar_rect.bottom,
            client_rect.right,
            client_rect.bottom,
        )
    }

    /// Emits a Win32 vertical scrollbar (`SBP_ARROWBTN`, `SBP_UPPERTRACKVERT`, `SBP_THUMBBTNVERT`, `SBP_LOWERTRACKVERT`).
    pub fn emit_scrollbar_vert(
        &mut self,
        era: ThemeEra,
        rect: Rect,
        thumb_ratio_pct: i32,
        scroll_pos_pct: i32,
    ) {
        let btn_h = rect.width().min(17);
        let up_rect = Rect::new(rect.left, rect.top, rect.right, rect.top + btn_h);
        let down_rect = Rect::new(rect.left, rect.bottom - btn_h, rect.right, rect.bottom);
        let track_top = up_rect.bottom;
        let track_bottom = down_rect.top.max(track_top);
        let track_h = (track_bottom - track_top).max(0);
        let clamped_ratio = thumb_ratio_pct.clamp(15, 100);
        let thumb_h = ((track_h * clamped_ratio) / 100).max(16).min(track_h);
        let avail = (track_h - thumb_h).max(0);
        let thumb_y = track_top + (avail * scroll_pos_pct.clamp(0, 100)) / 100;

        let upper_track = Rect::new(rect.left, track_top, rect.right, thumb_y);
        let thumb_rect = Rect::new(rect.left, thumb_y, rect.right, thumb_y + thumb_h);
        let lower_track = Rect::new(rect.left, thumb_rect.bottom, rect.right, track_bottom);

        if era.is_themed() {
            self.draw_theme_bg(ThemeClass::ScrollBar, SBP_ARROWBTN, ABS_UPNORMAL, up_rect);
            if !upper_track.is_empty() {
                self.draw_theme_bg(
                    ThemeClass::ScrollBar,
                    SBP_UPPERTRACKVERT,
                    SCRBS_NORMAL,
                    upper_track,
                );
            }
            self.draw_theme_bg(
                ThemeClass::ScrollBar,
                SBP_THUMBBTNVERT,
                SCRBS_NORMAL,
                thumb_rect,
            );
            self.draw_theme_bg(
                ThemeClass::ScrollBar,
                SBP_GRIPPERVERT,
                SCRBS_NORMAL,
                thumb_rect,
            );
            self.draw_theme_bg(
                ThemeClass::ScrollBar,
                SBP_LOWERTRACKVERT,
                SCRBS_NORMAL,
                lower_track,
            );
            self.draw_theme_bg(
                ThemeClass::ScrollBar,
                SBP_ARROWBTN,
                ABS_DOWNNORMAL,
                down_rect,
            );
        } else {
            self.fill_rect(
                Rect::new(rect.left, track_top, rect.right, track_bottom),
                Rgba::rgb(0xE8, 0xE6, 0xE0),
            );
            self.draw_frame_control(up_rect, DFC_SCROLL, DFCS_SCROLLUP);
            self.draw_edge(thumb_rect, EDGE_RAISED, BF_RECT | BF_MIDDLE);
            self.draw_frame_control(down_rect, DFC_SCROLL, DFCS_SCROLLDOWN);
        }
    }

    /// Emits a Win32 horizontal scrollbar.
    pub fn emit_scrollbar_horz(
        &mut self,
        era: ThemeEra,
        rect: Rect,
        thumb_ratio_pct: i32,
        scroll_pos_pct: i32,
    ) {
        let btn_w = rect.height().min(17);
        let left_rect = Rect::new(rect.left, rect.top, rect.left + btn_w, rect.bottom);
        let right_rect = Rect::new(rect.right - btn_w, rect.top, rect.right, rect.bottom);
        let track_left = left_rect.right;
        let track_right = right_rect.left.max(track_left);
        let track_w = (track_right - track_left).max(0);
        let clamped_ratio = thumb_ratio_pct.clamp(15, 100);
        let thumb_w = ((track_w * clamped_ratio) / 100).max(16).min(track_w);
        let avail = (track_w - thumb_w).max(0);
        let thumb_x = track_left + (avail * scroll_pos_pct.clamp(0, 100)) / 100;

        let upper_track = Rect::new(track_left, rect.top, thumb_x, rect.bottom);
        let thumb_rect = Rect::new(thumb_x, rect.top, thumb_x + thumb_w, rect.bottom);
        let lower_track = Rect::new(thumb_rect.right, rect.top, track_right, rect.bottom);

        if era.is_themed() {
            self.draw_theme_bg(
                ThemeClass::ScrollBar,
                SBP_ARROWBTN,
                ABS_LEFTNORMAL,
                left_rect,
            );
            if !upper_track.is_empty() {
                self.draw_theme_bg(
                    ThemeClass::ScrollBar,
                    SBP_UPPERTRACKHORZ,
                    SCRBS_NORMAL,
                    upper_track,
                );
            }
            self.draw_theme_bg(
                ThemeClass::ScrollBar,
                SBP_THUMBBTNHORZ,
                SCRBS_NORMAL,
                thumb_rect,
            );
            self.draw_theme_bg(
                ThemeClass::ScrollBar,
                SBP_GRIPPERHORZ,
                SCRBS_NORMAL,
                thumb_rect,
            );
            self.draw_theme_bg(
                ThemeClass::ScrollBar,
                SBP_LOWERTRACKHORZ,
                SCRBS_NORMAL,
                lower_track,
            );
            self.draw_theme_bg(
                ThemeClass::ScrollBar,
                SBP_ARROWBTN,
                ABS_RIGHTNORMAL,
                right_rect,
            );
        } else {
            self.fill_rect(
                Rect::new(track_left, rect.top, track_right, rect.bottom),
                Rgba::rgb(0xE8, 0xE6, 0xE0),
            );
            self.draw_frame_control(left_rect, DFC_SCROLL, DFCS_SCROLLLEFT);
            self.draw_edge(thumb_rect, EDGE_RAISED, BF_RECT | BF_MIDDLE);
            self.draw_frame_control(right_rect, DFC_SCROLL, DFCS_SCROLLRIGHT);
        }
    }

    /// Emits a Win32 `msctls_statusbar32` status bar with panes and optional resize gripper.
    ///
    /// Each entry in `panes` is `(label, width_px)`. A width of `0` takes the remaining space.
    pub fn emit_status_bar(
        &mut self,
        era: ThemeEra,
        bar_rect: Rect,
        panes: &[(&str, i32)],
        show_gripper: bool,
    ) {
        self.fill_rect(bar_rect, era.face_bg());
        self.line(
            bar_rect.left,
            bar_rect.top,
            bar_rect.right,
            bar_rect.top,
            era.separator_color(),
            1,
        );

        let gripper_w = if show_gripper { 16 } else { 0 };
        let usable_right = (bar_rect.right - gripper_w).max(bar_rect.left);
        let fixed_sum: i32 = panes.iter().map(|&(_, w)| w.max(0)).sum();
        let flex_count = panes.iter().filter(|&&(_, w)| w <= 0).count() as i32;
        let flex_w = if flex_count > 0 {
            ((usable_right - bar_rect.left - fixed_sum).max(40)) / flex_count
        } else {
            0
        };

        let mut x = bar_rect.left + 2;
        for &(label, width) in panes {
            let pw = if width > 0 { width } else { flex_w };
            let pane_rect = Rect::new(
                x,
                bar_rect.top + 2,
                (x + pw - 2).min(usable_right),
                bar_rect.bottom - 2,
            );
            if era.is_themed() {
                self.draw_theme_bg(ThemeClass::Status, SP_PANE, 0, pane_rect);
                self.draw_theme_text(
                    ThemeClass::Status,
                    SP_PANE,
                    0,
                    label,
                    DT_LEFT | DT_VCENTER | DT_SINGLELINE,
                    Rect::new(
                        pane_rect.left + 4,
                        pane_rect.top,
                        pane_rect.right - 2,
                        pane_rect.bottom,
                    ),
                    Some(era.text_color()),
                );
            } else {
                self.draw_edge(pane_rect, EDGE_SUNKEN, BF_RECT);
                self.ext_text_out(
                    Rect::new(
                        pane_rect.left + 4,
                        pane_rect.top,
                        pane_rect.right - 2,
                        pane_rect.bottom,
                    ),
                    label,
                    era.text_color(),
                    era.ui_font_name(),
                    era.ui_font_size(),
                    DT_LEFT | DT_VCENTER | DT_SINGLELINE,
                );
            }
            x += pw;
        }

        if show_gripper {
            let grip_rect = Rect::new(
                bar_rect.right - 16,
                bar_rect.bottom - 16,
                bar_rect.right,
                bar_rect.bottom,
            );
            if era.is_themed() {
                self.draw_theme_bg(ThemeClass::Status, SP_GRIPPER, 0, grip_rect);
            } else {
                self.draw_frame_control(grip_rect, DFC_SCROLL, DFCS_SCROLLSIZEGRIP);
            }
        }
    }

    /// Emits a Win32 push button (`Button::BP_PUSHBUTTON` when themed, `DrawFrameControl` when Classic).
    pub fn emit_push_button(
        &mut self,
        era: ThemeEra,
        rect: Rect,
        label: &str,
        state_id: i32,
        text_color_override: Option<Rgba>,
    ) {
        let color = text_color_override.unwrap_or_else(|| {
            if state_id == PBS_DISABLED {
                era.disabled_text_color()
            } else {
                era.text_color()
            }
        });

        if era.is_themed() {
            self.draw_theme_bg(ThemeClass::Button, BP_PUSHBUTTON, state_id, rect);
            self.draw_theme_text(
                ThemeClass::Button,
                BP_PUSHBUTTON,
                state_id,
                label,
                DT_CENTER | DT_VCENTER | DT_SINGLELINE,
                rect,
                Some(color),
            );
        } else {
            let mut dfc_state = DFCS_BUTTONPUSH;
            if state_id == PBS_PRESSED {
                dfc_state |= DFCS_PUSHED;
            } else if state_id == PBS_DISABLED {
                dfc_state |= DFCS_INACTIVE;
            }
            self.draw_frame_control(rect, DFC_BUTTON, dfc_state);
            self.ext_text_out(
                rect,
                label,
                color,
                era.ui_font_name(),
                era.ui_font_size(),
                DT_CENTER | DT_VCENTER | DT_SINGLELINE,
            );
        }
    }

    /// Emits a Win32 `ComboBox` with border, text area, and dropdown button.
    pub fn emit_combo_box(
        &mut self,
        era: ThemeEra,
        rect: Rect,
        text: &str,
        enabled: bool,
    ) {
        let drop_w = 17;
        let text_rect = Rect::new(rect.left + 3, rect.top + 2, rect.right - drop_w - 2, rect.bottom - 2);
        let drop_rect = Rect::new(rect.right - drop_w, rect.top + 1, rect.right - 1, rect.bottom - 1);
        let cb_state = if enabled { CBXS_NORMAL } else { CBXS_DISABLED };
        let edit_state = if enabled { ETS_NORMAL } else { ETS_DISABLED };

        if era.is_themed() {
            self.draw_theme_bg(ThemeClass::ComboBox, CP_BORDER, cb_state, rect);
            self.fill_rect(
                Rect::new(rect.left + 1, rect.top + 1, rect.right - drop_w, rect.bottom - 1),
                era.window_bg(),
            );
            self.draw_theme_bg(ThemeClass::Edit, EP_EDITTEXT, edit_state, text_rect);
            self.draw_theme_bg(ThemeClass::ComboBox, CP_DROPDOWNBUTTON, cb_state, drop_rect);
        } else {
            self.draw_edge(rect, EDGE_SUNKEN, BF_RECT);
            self.fill_rect(
                Rect::new(rect.left + 2, rect.top + 2, rect.right - drop_w, rect.bottom - 2),
                era.window_bg(),
            );
            self.draw_frame_control(drop_rect, DFC_SCROLL, DFCS_SCROLLCOMBOBOX);
        }

        self.ext_text_out(
            text_rect,
            text,
            if enabled {
                era.text_color()
            } else {
                era.disabled_text_color()
            },
            era.ui_font_name(),
            era.ui_font_size(),
            DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS,
        );
    }
}
