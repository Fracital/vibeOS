//! 1:1 Rust port of `recomp-c/uwp/uwp_taskbar_settings.c` (`TaskbarSettings.dll` /
//! `SystemSettings.exe`: complete Windows 7, Windows 10, and Windows 11 Taskbar Settings).
//!
//! Covers all classic and modern taskbar controls:
//! - Taskbar alignment (Center / Left) and screen edge (Bottom / Left / Top / Right)
//! - Auto-hide the taskbar
//! - Lock the taskbar
//! - Use small taskbar buttons
//! - Search mode (Hidden / Search icon / Search icon and label / Search box)
//! - Task View button visibility
//! - Widgets button visibility
//! - Combine taskbar buttons (Always, hide labels / When taskbar is full / Never)
//! - Show badges on taskbar buttons
//! - Show seconds in system tray clock
//! - Show Desktop sliver (far corner click / Aero Peek)

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata and Win32 message/style constants
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "TaskbarSettings.dll";
pub const HOST_EXE_NAME: &str = "SystemSettings.exe";
pub const PACKAGE_FAMILY: &str = "windows.immersivecontrolpanel_cw5n1h2txyewy";

pub const WM_SIZE: u32 = 0x0005;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;

pub const BN_CLICKED: u32 = 0;
pub const CBN_SELCHANGE: u32 = 1;

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_POPUP: u32 = 0x8000_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_GROUPBOX: u32 = 0x0000_0007;
const CBS_DROPDOWNLIST: u32 = 0x0000_0003;

const STYLE_DIALOG_MAIN: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_SETFONT;
#[allow(dead_code)]
const STYLE_DIALOG_MODAL: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT;
const STYLE_BUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON;
const STYLE_DEFBUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON;
const STYLE_CHECKBOX: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX;
const STYLE_GROUPBOX: u32 = WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX;
const STYLE_STATIC: u32 = WS_CHILD | WS_VISIBLE;
const STYLE_COMBO: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST;

pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_F5: u16 = 0x74;
pub const VK_1: u16 = 0x31;
pub const VK_2: u16 = 0x32;
pub const VK_3: u16 = 0x33;
pub const VK_A: u16 = 0x41;
pub const VK_L: u16 = 0x4C;
pub const VK_R: u16 = 0x52;
pub const VK_S: u16 = 0x53;

// ---------------------------------------------------------------------------
// Dialog resource IDs and Win32 / UWP control IDs (1:1 with C11 reference)
// ---------------------------------------------------------------------------

pub const IDD_TASKBAR_SETTINGS_MAIN: u32 = 1100;
pub const IDD_TASKBAR_BEHAVIORS: u32 = 1101;
pub const IDD_TASKBAR_TRAY_ICONS: u32 = 1102;
pub const IDD_TASKBAR_WIN7_PROPS: u32 = 1103;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDAPPLY: u32 = 3;
pub const ID_BTN_RESET_DEFAULTS: u32 = 1009;

pub const ID_ERA_WIN7: u32 = 1010;
pub const ID_ERA_WIN10: u32 = 1011;
pub const ID_ERA_WIN11: u32 = 1012;

pub const ID_SEC_ITEMS: u32 = 1020;
pub const ID_SEC_TRAY: u32 = 1021;
pub const ID_SEC_BEHAVIORS: u32 = 1022;

pub const ID_CMB_ALIGNMENT: u32 = 1201;
pub const ID_CMB_EDGE: u32 = 1202;
pub const ID_CHK_AUTOHIDE: u32 = 1203;
pub const ID_CHK_LOCK: u32 = 1204;
pub const ID_CHK_SMALL_BUTTONS: u32 = 1205;
pub const ID_CMB_SEARCH_MODE: u32 = 1206;
pub const ID_CHK_TASK_VIEW: u32 = 1207;
pub const ID_CHK_WIDGETS: u32 = 1208;
pub const ID_CMB_COMBINE: u32 = 1209;
pub const ID_CHK_BADGES: u32 = 1210;
pub const ID_CHK_CLOCK_SECONDS: u32 = 1211;
pub const ID_CHK_SHOW_DESKTOP_SLIVER: u32 = 1212;

pub const ID_PREVIEW_STRIP: u32 = 1250;
pub const ID_STATUS_BAR: u32 = 1251;

// Context and overflow menu command IDs.
pub const IDM_CTX_LOCK_TASKBAR: u32 = 40001;
pub const IDM_CTX_AUTOHIDE: u32 = 40002;
pub const IDM_CTX_SMALL_BUTTONS: u32 = 40003;
pub const IDM_CTX_SHOW_DESKTOP: u32 = 40004;
pub const IDM_CTX_SEARCH_HIDDEN: u32 = 40010;
pub const IDM_CTX_SEARCH_ICON: u32 = 40011;
pub const IDM_CTX_SEARCH_ICON_LABEL: u32 = 40012;
pub const IDM_CTX_SEARCH_BOX: u32 = 40013;
pub const IDM_CTX_ALIGN_LEFT: u32 = 40020;
pub const IDM_CTX_ALIGN_CENTER: u32 = 40021;
pub const IDM_CTX_RESET_DEFAULTS: u32 = 40030;
pub const IDM_CTX_APPLY: u32 = 40031;
pub const IDM_CTX_CLOCK_SECONDS: u32 = 40032;

// ---------------------------------------------------------------------------
// Authentic PE dialog, menu, accelerator, and string tables
// ---------------------------------------------------------------------------

pub const MAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_ERA_WIN7,
        class_name: "BUTTON",
        text: "Windows 7",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_ERA_WIN10,
        class_name: "BUTTON",
        text: "Windows 10",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 74,
        y: 8,
        cx: 64,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_ERA_WIN11,
        class_name: "BUTTON",
        text: "Windows 11",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 142,
        y: 8,
        cx: 64,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_PREVIEW_STRIP,
        class_name: "STATIC",
        text: "Live Taskbar Preview",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 26,
        cx: 360,
        cy: 32,
    },
    RecompControlSpec {
        id: ID_SEC_ITEMS,
        class_name: "BUTTON",
        text: "Taskbar items",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 62,
        cx: 360,
        cy: 62,
    },
    RecompControlSpec {
        id: ID_CMB_SEARCH_MODE,
        class_name: "COMBOBOX",
        text: "Search",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 236,
        y: 74,
        cx: 124,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_CHK_TASK_VIEW,
        class_name: "BUTTON",
        text: "Task view",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 20,
        y: 92,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_CHK_WIDGETS,
        class_name: "BUTTON",
        text: "Widgets",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 20,
        y: 106,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_SEC_TRAY,
        class_name: "BUTTON",
        text: "System tray and badges",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 128,
        cx: 360,
        cy: 56,
    },
    RecompControlSpec {
        id: ID_CHK_CLOCK_SECONDS,
        class_name: "BUTTON",
        text: "Show seconds in system tray clock",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 20,
        y: 140,
        cx: 220,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_CHK_BADGES,
        class_name: "BUTTON",
        text: "Show badges on taskbar apps",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 20,
        y: 154,
        cx: 220,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_CHK_SHOW_DESKTOP_SLIVER,
        class_name: "BUTTON",
        text: "Select far corner to show desktop",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 20,
        y: 168,
        cx: 220,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_SEC_BEHAVIORS,
        class_name: "BUTTON",
        text: "Taskbar behaviors",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 188,
        cx: 360,
        cy: 102,
    },
    RecompControlSpec {
        id: ID_CMB_ALIGNMENT,
        class_name: "COMBOBOX",
        text: "Taskbar alignment",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 236,
        y: 200,
        cx: 124,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_CMB_EDGE,
        class_name: "COMBOBOX",
        text: "Taskbar location on screen",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 236,
        y: 216,
        cx: 124,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_CHK_AUTOHIDE,
        class_name: "BUTTON",
        text: "Automatically hide the taskbar",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 20,
        y: 234,
        cx: 200,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_CHK_LOCK,
        class_name: "BUTTON",
        text: "Lock the taskbar",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 20,
        y: 248,
        cx: 200,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_CHK_SMALL_BUTTONS,
        class_name: "BUTTON",
        text: "Use small taskbar buttons",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 20,
        y: 262,
        cx: 200,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_CMB_COMBINE,
        class_name: "COMBOBOX",
        text: "Combine taskbar buttons",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 236,
        y: 274,
        cx: 124,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_STATUS_BAR,
        class_name: "STATIC",
        text: "Ready",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 296,
        cx: 190,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_BTN_RESET_DEFAULTS,
        class_name: "BUTTON",
        text: "&Reset defaults",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 204,
        y: 294,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 266,
        y: 294,
        cx: 34,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 304,
        y: 294,
        cx: 34,
        cy: 14,
    },
    RecompControlSpec {
        id: IDAPPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 342,
        y: 294,
        cx: 34,
        cy: 14,
    },
];

pub const DIALOG_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TASKBAR_SETTINGS_MAIN,
    title: "Taskbar settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MAIN,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 380,
    cy: 316,
    controls: MAIN_CONTROLS,
};

pub const DIALOG_SPECS: &[RecompDialogSpec] = &[DIALOG_MAIN];

pub const MENU_SEARCH_SUBITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CTX_SEARCH_HIDDEN,
        flags: MF_STRING,
        text: "&Hidden",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_SEARCH_ICON,
        flags: MF_STRING,
        text: "Show search &icon",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_SEARCH_ICON_LABEL,
        flags: MF_STRING,
        text: "Search icon and &label",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_SEARCH_BOX,
        flags: MF_STRING,
        text: "Show search &box",
        children: &[],
    },
];

pub const MENU_ALIGNMENT_SUBITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CTX_ALIGN_LEFT,
        flags: MF_STRING,
        text: "&Left",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_ALIGN_CENTER,
        flags: MF_STRING,
        text: "&Center",
        children: &[],
    },
];

pub const MENU_TASKBAR_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Search",
        children: MENU_SEARCH_SUBITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Alignment",
        children: MENU_ALIGNMENT_SUBITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_LOCK_TASKBAR,
        flags: MF_STRING,
        text: "&Lock the taskbar",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_AUTOHIDE,
        flags: MF_STRING,
        text: "&Auto-hide the taskbar",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_SMALL_BUTTONS,
        flags: MF_STRING,
        text: "Use &small taskbar buttons",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_CLOCK_SECONDS,
        flags: MF_STRING,
        text: "Show &seconds in system tray clock",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_SHOW_DESKTOP,
        flags: MF_STRING,
        text: "Show &desktop sliver",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_RESET_DEFAULTS,
        flags: MF_STRING,
        text: "&Reset era defaults",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_APPLY,
        flags: MF_STRING,
        text: "&Apply changes",
        children: &[],
    },
];

pub const ACCELERATORS: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_S,
        cmd: IDAPPLY as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_R,
        cmd: ID_BTN_RESET_DEFAULTS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_L,
        cmd: ID_CHK_LOCK as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_A,
        cmd: ID_CMB_ALIGNMENT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_1,
        cmd: ID_ERA_WIN7 as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_2,
        cmd: ID_ERA_WIN10 as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_3,
        cmd: ID_ERA_WIN11 as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_ESCAPE,
        cmd: IDCANCEL as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_RETURN,
        cmd: IDOK as u16,
    },
];

pub const STRING_TABLE: &[(u32, &str)] = &[
    (100, "Taskbar settings"),
    (101, "Personalization > Taskbar"),
    (102, "Taskbar and Start Menu Properties"),
    (103, "Taskbar items"),
    (104, "System tray and badges"),
    (105, "Taskbar behaviors"),
    (106, "ms-settings:taskbar"),
];

// ---------------------------------------------------------------------------
// Domain enumerations (1:1 with C11 reference)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TsEra {
    Win7 = 0,
    Win10 = 1,
    Win11 = 2,
}

impl TsEra {
    pub const fn theme_era(self) -> ThemeEra {
        match self {
            Self::Win7 => ThemeEra::Win7Aero,
            Self::Win10 => ThemeEra::Win10Fluent,
            Self::Win11 => ThemeEra::Win11WinUi3,
        }
    }

    pub const fn title(self) -> &'static str {
        match self {
            Self::Win7 => "Taskbar and Start Menu Properties",
            Self::Win10 => "Taskbar (Windows 10 Settings)",
            Self::Win11 => "Personalization > Taskbar",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TsAlignment {
    Left = 0,
    Center = 1,
}

impl TsAlignment {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Left => "Left",
            Self::Center => "Center",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TsEdge {
    Bottom = 0,
    Left = 1,
    Top = 2,
    Right = 3,
}

impl TsEdge {
    pub const fn next(self) -> Self {
        match self {
            Self::Bottom => Self::Left,
            Self::Left => Self::Top,
            Self::Top => Self::Right,
            Self::Right => Self::Bottom,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Bottom => "Bottom",
            Self::Left => "Left",
            Self::Top => "Top",
            Self::Right => "Right",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TsSearchMode {
    Hidden = 0,
    Icon = 1,
    IconAndLabel = 2,
    Box = 3,
}

impl TsSearchMode {
    pub const fn next(self) -> Self {
        match self {
            Self::Hidden => Self::Icon,
            Self::Icon => Self::IconAndLabel,
            Self::IconAndLabel => Self::Box,
            Self::Box => Self::Hidden,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Hidden => "Hide",
            Self::Icon => "Search icon only",
            Self::IconAndLabel => "Search icon and label",
            Self::Box => "Search box",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TsCombineMode {
    Always = 0,
    WhenFull = 1,
    Never = 2,
}

impl TsCombineMode {
    pub const fn next(self) -> Self {
        match self {
            Self::Always => Self::WhenFull,
            Self::WhenFull => Self::Never,
            Self::Never => Self::Always,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Always => "Always, hide labels",
            Self::WhenFull => "When taskbar is full",
            Self::Never => "Never",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TsSection {
    Items = 0,
    Tray = 1,
    Behaviors = 2,
}

// ---------------------------------------------------------------------------
// Geometry, configuration, and layout structures (1:1 with C11 reference)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TsRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl TsRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            x,
            y,
            w: if w < 0 { 0 } else { w },
            h: if h < 0 { 0 } else { h },
        }
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && py >= self.y && px < (self.x + self.w) && py < (self.y + self.h)
    }

    pub const fn to_theme_rect(self) -> ThemeRect {
        ThemeRect::new(self.x, self.y, self.w, self.h)
    }

    pub const fn center(self) -> (i32, i32) {
        (self.x + self.w / 2, self.y + self.h / 2)
    }
}

/// Exact Win32 `MulDiv` matching `ts_mul_div` in `uwp_taskbar_settings.c`.
pub const fn ts_mul_div(n: i32, num: i32, den: i32) -> i32 {
    if den == 0 {
        return -1;
    }
    let prod = (n as i64) * (num as i64);
    let d = den as i64;
    let half = d / 2;
    let res = if (prod >= 0) == (d >= 0) {
        (prod + half) / d
    } else {
        (prod - half) / d
    };
    res as i32
}

pub const fn ts_map_dialog_rect(
    units: DialogBaseUnits,
    x: i16,
    y: i16,
    cx: i16,
    cy: i16,
) -> TsRect {
    TsRect {
        x: ts_mul_div(x as i32, units.x, 4),
        y: ts_mul_div(y as i32, units.y, 8),
        w: ts_mul_div(cx as i32, units.x, 4),
        h: ts_mul_div(cy as i32, units.y, 8),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TsConfig {
    pub alignment: TsAlignment,
    pub edge: TsEdge,
    pub auto_hide: bool,
    pub locked: bool,
    pub small_buttons: bool,
    pub search_mode: TsSearchMode,
    pub show_task_view: bool,
    pub show_widgets: bool,
    pub combine_mode: TsCombineMode,
    pub show_badges: bool,
    pub show_clock_seconds: bool,
    pub show_desktop_sliver: bool,
}

impl TsConfig {
    pub const fn default_for_era(era: TsEra) -> Self {
        match era {
            TsEra::Win7 => Self {
                alignment: TsAlignment::Left,
                edge: TsEdge::Bottom,
                auto_hide: false,
                locked: true,
                small_buttons: false,
                search_mode: TsSearchMode::Hidden,
                show_task_view: false,
                show_widgets: false,
                combine_mode: TsCombineMode::Always,
                show_badges: false,
                show_clock_seconds: false,
                show_desktop_sliver: true,
            },
            TsEra::Win10 => Self {
                alignment: TsAlignment::Left,
                edge: TsEdge::Bottom,
                auto_hide: false,
                locked: true,
                small_buttons: false,
                search_mode: TsSearchMode::Box,
                show_task_view: true,
                show_widgets: true,
                combine_mode: TsCombineMode::Always,
                show_badges: true,
                show_clock_seconds: false,
                show_desktop_sliver: true,
            },
            TsEra::Win11 => Self {
                alignment: TsAlignment::Center,
                edge: TsEdge::Bottom,
                auto_hide: false,
                locked: true,
                small_buttons: false,
                search_mode: TsSearchMode::IconAndLabel,
                show_task_view: true,
                show_widgets: true,
                combine_mode: TsCombineMode::Always,
                show_badges: true,
                show_clock_seconds: false,
                show_desktop_sliver: true,
            },
        }
    }

    pub fn format_registry_summary(&self) -> String {
        format!(
            "TaskbarAl={} TaskbarSi={} TaskbarDa={} ShowTaskViewButton={} \
             SearchboxTaskbarMode={} TaskbarGlomLevel={} TaskbarBadges={} \
             ShowSecondsInSystemClock={} TaskbarSizeMove={} EnablePeek={} AutoHide={} Edge={}",
            self.alignment as i32,
            if self.small_buttons { 0 } else { 1 },
            if self.show_widgets { 1 } else { 0 },
            if self.show_task_view { 1 } else { 0 },
            self.search_mode as i32,
            self.combine_mode as i32,
            if self.show_badges { 1 } else { 0 },
            if self.show_clock_seconds { 1 } else { 0 },
            if self.locked { 0 } else { 1 },
            if self.show_desktop_sliver { 1 } else { 0 },
            if self.auto_hide { 1 } else { 0 },
            self.edge as i32,
        )
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TsLayout {
    pub width: i32,
    pub height: i32,
    pub header_rect: TsRect,
    pub era_win7_rect: TsRect,
    pub era_win10_rect: TsRect,
    pub era_win11_rect: TsRect,
    pub preview_rect: TsRect,

    pub sec_items_rect: TsRect,
    pub row_search_rect: TsRect,
    pub ctl_search_rect: TsRect,
    pub row_task_view_rect: TsRect,
    pub ctl_task_view_rect: TsRect,
    pub row_widgets_rect: TsRect,
    pub ctl_widgets_rect: TsRect,

    pub sec_tray_rect: TsRect,
    pub row_clock_seconds_rect: TsRect,
    pub ctl_clock_seconds_rect: TsRect,
    pub row_badges_rect: TsRect,
    pub ctl_badges_rect: TsRect,
    pub row_show_desktop_rect: TsRect,
    pub ctl_show_desktop_rect: TsRect,

    pub sec_behaviors_rect: TsRect,
    pub row_alignment_rect: TsRect,
    pub ctl_alignment_rect: TsRect,
    pub row_edge_rect: TsRect,
    pub ctl_edge_rect: TsRect,
    pub row_autohide_rect: TsRect,
    pub ctl_autohide_rect: TsRect,
    pub row_lock_rect: TsRect,
    pub ctl_lock_rect: TsRect,
    pub row_small_buttons_rect: TsRect,
    pub ctl_small_buttons_rect: TsRect,
    pub row_combine_rect: TsRect,
    pub ctl_combine_rect: TsRect,

    pub status_rect: TsRect,
    pub btn_reset_rect: TsRect,
    pub btn_ok_rect: TsRect,
    pub btn_cancel_rect: TsRect,
    pub btn_apply_rect: TsRect,
}

#[derive(Clone, Debug)]
pub struct TsState {
    pub era: TsEra,
    pub active_section: TsSection,
    pub section_items_expanded: bool,
    pub section_tray_expanded: bool,
    pub section_behaviors_expanded: bool,
    pub config: TsConfig,
    pub committed: TsConfig,
    pub dirty: bool,
    pub closed: bool,
    pub accepted: bool,
    pub hovered_id: u32,
    pub focused_id: u32,
    pub viewport_w: i32,
    pub viewport_h: i32,
    pub clock_hour: u8,
    pub clock_minute: u8,
    pub clock_second: u8,
    pub unread_badge_count: u8,
    pub layout: TsLayout,
    pub status_text: String,
}

pub fn ts_compute_layout(
    items_expanded: bool,
    tray_expanded: bool,
    behaviors_expanded: bool,
    width: i32,
    height: i32,
) -> TsLayout {
    let mut lo = TsLayout::default();
    let w = width.max(480);
    let h = height.max(520);
    lo.width = w;
    lo.height = h;

    let pad = 16;
    let content_w = w - (pad * 2);
    let toggle_w = 48;
    let toggle_h = 22;
    let combo_w = 176;
    let combo_h = 26;
    let row_h = 34;
    let sec_h = 28;
    let gap = 6;

    let mut y = pad;

    lo.header_rect = TsRect::new(pad, y, content_w, 34);
    let tab_w = 96;
    let tab_h = 26;
    let tab_y = y + 4;
    let tabs_x = pad + content_w - (tab_w * 3) - 12;
    lo.era_win7_rect = TsRect::new(tabs_x, tab_y, tab_w, tab_h);
    lo.era_win10_rect = TsRect::new(tabs_x + tab_w + 6, tab_y, tab_w, tab_h);
    lo.era_win11_rect = TsRect::new(tabs_x + (tab_w + 6) * 2, tab_y, tab_w, tab_h);
    y += 40;

    lo.preview_rect = TsRect::new(pad, y, content_w, 56);
    y += 64;

    lo.sec_items_rect = TsRect::new(pad, y, content_w, sec_h);
    y += sec_h + 4;
    if items_expanded {
        lo.row_search_rect = TsRect::new(pad, y, content_w, row_h);
        lo.ctl_search_rect = TsRect::new(pad + content_w - combo_w - 10, y + 4, combo_w, combo_h);
        y += row_h + 2;

        lo.row_task_view_rect = TsRect::new(pad, y, content_w, row_h);
        lo.ctl_task_view_rect =
            TsRect::new(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + 2;

        lo.row_widgets_rect = TsRect::new(pad, y, content_w, row_h);
        lo.ctl_widgets_rect =
            TsRect::new(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + gap;
    }

    lo.sec_tray_rect = TsRect::new(pad, y, content_w, sec_h);
    y += sec_h + 4;
    if tray_expanded {
        lo.row_clock_seconds_rect = TsRect::new(pad, y, content_w, row_h);
        lo.ctl_clock_seconds_rect =
            TsRect::new(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + 2;

        lo.row_badges_rect = TsRect::new(pad, y, content_w, row_h);
        lo.ctl_badges_rect =
            TsRect::new(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + 2;

        lo.row_show_desktop_rect = TsRect::new(pad, y, content_w, row_h);
        lo.ctl_show_desktop_rect =
            TsRect::new(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + gap;
    }

    lo.sec_behaviors_rect = TsRect::new(pad, y, content_w, sec_h);
    y += sec_h + 4;
    if behaviors_expanded {
        lo.row_alignment_rect = TsRect::new(pad, y, content_w, row_h);
        lo.ctl_alignment_rect =
            TsRect::new(pad + content_w - combo_w - 10, y + 4, combo_w, combo_h);
        y += row_h + 2;

        lo.row_edge_rect = TsRect::new(pad, y, content_w, row_h);
        lo.ctl_edge_rect = TsRect::new(pad + content_w - combo_w - 10, y + 4, combo_w, combo_h);
        y += row_h + 2;

        lo.row_autohide_rect = TsRect::new(pad, y, content_w, row_h);
        lo.ctl_autohide_rect =
            TsRect::new(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + 2;

        lo.row_lock_rect = TsRect::new(pad, y, content_w, row_h);
        lo.ctl_lock_rect =
            TsRect::new(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + 2;

        lo.row_small_buttons_rect = TsRect::new(pad, y, content_w, row_h);
        lo.ctl_small_buttons_rect =
            TsRect::new(pad + content_w - toggle_w - 10, y + 6, toggle_w, toggle_h);
        y += row_h + 2;

        lo.row_combine_rect = TsRect::new(pad, y, content_w, row_h);
        lo.ctl_combine_rect =
            TsRect::new(pad + content_w - combo_w - 10, y + 4, combo_w, combo_h);
        y += row_h + gap;
    }

    let mut footer_y = h - 42;
    if footer_y < y + 4 {
        footer_y = y + 4;
    }
    let btn_h = 28;
    let apply_w = 76;
    let cancel_w = 76;
    let ok_w = 68;
    let reset_w = 112;

    let mut right = pad + content_w;
    lo.btn_apply_rect = TsRect::new(right - apply_w, footer_y, apply_w, btn_h);
    right -= apply_w + 8;
    lo.btn_cancel_rect = TsRect::new(right - cancel_w, footer_y, cancel_w, btn_h);
    right -= cancel_w + 8;
    lo.btn_ok_rect = TsRect::new(right - ok_w, footer_y, ok_w, btn_h);
    right -= ok_w + 8;
    lo.btn_reset_rect = TsRect::new(right - reset_w, footer_y, reset_w, btn_h);
    lo.status_rect = TsRect::new(pad, footer_y + 4, (right - reset_w) - pad - 8, 22);

    lo
}

impl TsState {
    pub fn new(era: TsEra, viewport_w: i32, viewport_h: i32) -> Self {
        let config = TsConfig::default_for_era(era);
        let vw = viewport_w.max(480);
        let vh = viewport_h.max(520);
        let layout = ts_compute_layout(true, true, true, vw, vh);
        Self {
            era,
            active_section: TsSection::Behaviors,
            section_items_expanded: true,
            section_tray_expanded: true,
            section_behaviors_expanded: true,
            config,
            committed: config,
            dirty: false,
            closed: false,
            accepted: false,
            hovered_id: 0,
            focused_id: 0,
            viewport_w: vw,
            viewport_h: vh,
            clock_hour: 14,
            clock_minute: 35,
            clock_second: 42,
            unread_badge_count: 3,
            layout,
            status_text: "Ready (ms-settings:taskbar)".to_string(),
        }
    }

    pub fn recompute_layout(&mut self) {
        self.layout = ts_compute_layout(
            self.section_items_expanded,
            self.section_tray_expanded,
            self.section_behaviors_expanded,
            self.viewport_w,
            self.viewport_h,
        );
    }

    pub fn sync_dirty(&mut self) {
        self.dirty = self.config != self.committed;
    }

    pub fn format_clock_text(&self) -> String {
        if self.config.show_clock_seconds {
            format!(
                "{:02}:{:02}:{:02}",
                self.clock_hour, self.clock_minute, self.clock_second
            )
        } else {
            format!("{:02}:{:02}", self.clock_hour, self.clock_minute)
        }
    }

    pub fn hit_test(&self, px: i32, py: i32) -> u32 {
        let lo = &self.layout;
        if lo.era_win7_rect.contains(px, py) {
            return ID_ERA_WIN7;
        }
        if lo.era_win10_rect.contains(px, py) {
            return ID_ERA_WIN10;
        }
        if lo.era_win11_rect.contains(px, py) {
            return ID_ERA_WIN11;
        }
        if lo.preview_rect.contains(px, py) {
            return ID_PREVIEW_STRIP;
        }

        if lo.sec_items_rect.contains(px, py) {
            return ID_SEC_ITEMS;
        }
        if self.section_items_expanded {
            if lo.ctl_search_rect.contains(px, py) || lo.row_search_rect.contains(px, py) {
                return ID_CMB_SEARCH_MODE;
            }
            if lo.ctl_task_view_rect.contains(px, py) || lo.row_task_view_rect.contains(px, py) {
                return ID_CHK_TASK_VIEW;
            }
            if lo.ctl_widgets_rect.contains(px, py) || lo.row_widgets_rect.contains(px, py) {
                return ID_CHK_WIDGETS;
            }
        }

        if lo.sec_tray_rect.contains(px, py) {
            return ID_SEC_TRAY;
        }
        if self.section_tray_expanded {
            if lo.ctl_clock_seconds_rect.contains(px, py)
                || lo.row_clock_seconds_rect.contains(px, py)
            {
                return ID_CHK_CLOCK_SECONDS;
            }
            if lo.ctl_badges_rect.contains(px, py) || lo.row_badges_rect.contains(px, py) {
                return ID_CHK_BADGES;
            }
            if lo.ctl_show_desktop_rect.contains(px, py)
                || lo.row_show_desktop_rect.contains(px, py)
            {
                return ID_CHK_SHOW_DESKTOP_SLIVER;
            }
        }

        if lo.sec_behaviors_rect.contains(px, py) {
            return ID_SEC_BEHAVIORS;
        }
        if self.section_behaviors_expanded {
            if lo.ctl_alignment_rect.contains(px, py) || lo.row_alignment_rect.contains(px, py) {
                return ID_CMB_ALIGNMENT;
            }
            if lo.ctl_edge_rect.contains(px, py) || lo.row_edge_rect.contains(px, py) {
                return ID_CMB_EDGE;
            }
            if lo.ctl_autohide_rect.contains(px, py) || lo.row_autohide_rect.contains(px, py) {
                return ID_CHK_AUTOHIDE;
            }
            if lo.ctl_lock_rect.contains(px, py) || lo.row_lock_rect.contains(px, py) {
                return ID_CHK_LOCK;
            }
            if lo.ctl_small_buttons_rect.contains(px, py)
                || lo.row_small_buttons_rect.contains(px, py)
            {
                return ID_CHK_SMALL_BUTTONS;
            }
            if lo.ctl_combine_rect.contains(px, py) || lo.row_combine_rect.contains(px, py) {
                return ID_CMB_COMBINE;
            }
        }

        if lo.btn_reset_rect.contains(px, py) {
            return ID_BTN_RESET_DEFAULTS;
        }
        if lo.btn_ok_rect.contains(px, py) {
            return IDOK;
        }
        if lo.btn_cancel_rect.contains(px, py) {
            return IDCANCEL;
        }
        if lo.btn_apply_rect.contains(px, py) {
            return IDAPPLY;
        }
        0
    }

    pub fn dispatch_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            ID_ERA_WIN7 => {
                self.era = TsEra::Win7;
                self.config = TsConfig::default_for_era(TsEra::Win7);
                self.committed = self.config;
                self.sync_dirty();
                self.status_text = "Switched profile: Windows 7 Aero".to_string();
                true
            }
            ID_ERA_WIN10 => {
                self.era = TsEra::Win10;
                self.config = TsConfig::default_for_era(TsEra::Win10);
                self.committed = self.config;
                self.sync_dirty();
                self.status_text = "Switched profile: Windows 10 Fluent".to_string();
                true
            }
            ID_ERA_WIN11 => {
                self.era = TsEra::Win11;
                self.config = TsConfig::default_for_era(TsEra::Win11);
                self.committed = self.config;
                self.sync_dirty();
                self.status_text = "Switched profile: Windows 11 WinUI 3".to_string();
                true
            }
            ID_SEC_ITEMS => {
                self.active_section = TsSection::Items;
                self.section_items_expanded = !self.section_items_expanded;
                self.recompute_layout();
                true
            }
            ID_SEC_TRAY => {
                self.active_section = TsSection::Tray;
                self.section_tray_expanded = !self.section_tray_expanded;
                self.recompute_layout();
                true
            }
            ID_SEC_BEHAVIORS => {
                self.active_section = TsSection::Behaviors;
                self.section_behaviors_expanded = !self.section_behaviors_expanded;
                self.recompute_layout();
                true
            }
            ID_CMB_ALIGNMENT => {
                self.config.alignment = if self.config.alignment == TsAlignment::Center {
                    TsAlignment::Left
                } else {
                    TsAlignment::Center
                };
                self.sync_dirty();
                self.status_text = format!("Taskbar alignment: {}", self.config.alignment.label());
                true
            }
            ID_CMB_EDGE => {
                self.config.edge = self.config.edge.next();
                self.sync_dirty();
                self.status_text = "Updated taskbar screen edge".to_string();
                true
            }
            ID_CHK_AUTOHIDE | IDM_CTX_AUTOHIDE => {
                self.config.auto_hide = !self.config.auto_hide;
                self.sync_dirty();
                self.status_text = if self.config.auto_hide {
                    "Auto-hide: On".to_string()
                } else {
                    "Auto-hide: Off".to_string()
                };
                true
            }
            ID_CHK_LOCK | IDM_CTX_LOCK_TASKBAR => {
                self.config.locked = !self.config.locked;
                self.sync_dirty();
                self.status_text = if self.config.locked {
                    "Lock taskbar: On".to_string()
                } else {
                    "Lock taskbar: Off".to_string()
                };
                true
            }
            ID_CHK_SMALL_BUTTONS | IDM_CTX_SMALL_BUTTONS => {
                self.config.small_buttons = !self.config.small_buttons;
                self.sync_dirty();
                self.status_text = if self.config.small_buttons {
                    "Small buttons: On".to_string()
                } else {
                    "Small buttons: Off".to_string()
                };
                true
            }
            ID_CMB_SEARCH_MODE => {
                self.config.search_mode = self.config.search_mode.next();
                self.sync_dirty();
                self.status_text = "Updated Search taskbar mode".to_string();
                true
            }
            ID_CHK_TASK_VIEW => {
                self.config.show_task_view = !self.config.show_task_view;
                self.sync_dirty();
                self.status_text = if self.config.show_task_view {
                    "Task View: On".to_string()
                } else {
                    "Task View: Off".to_string()
                };
                true
            }
            ID_CHK_WIDGETS => {
                self.config.show_widgets = !self.config.show_widgets;
                self.sync_dirty();
                self.status_text = if self.config.show_widgets {
                    "Widgets: On".to_string()
                } else {
                    "Widgets: Off".to_string()
                };
                true
            }
            ID_CMB_COMBINE => {
                self.config.combine_mode = self.config.combine_mode.next();
                self.sync_dirty();
                self.status_text = "Updated combine taskbar buttons mode".to_string();
                true
            }
            ID_CHK_BADGES => {
                self.config.show_badges = !self.config.show_badges;
                self.sync_dirty();
                self.status_text = if self.config.show_badges {
                    "Taskbar badges: On".to_string()
                } else {
                    "Taskbar badges: Off".to_string()
                };
                true
            }
            ID_CHK_CLOCK_SECONDS | IDM_CTX_CLOCK_SECONDS => {
                self.config.show_clock_seconds = !self.config.show_clock_seconds;
                self.sync_dirty();
                self.status_text = if self.config.show_clock_seconds {
                    "System tray clock seconds: On".to_string()
                } else {
                    "System tray clock seconds: Off".to_string()
                };
                true
            }
            ID_CHK_SHOW_DESKTOP_SLIVER | IDM_CTX_SHOW_DESKTOP => {
                self.config.show_desktop_sliver = !self.config.show_desktop_sliver;
                self.sync_dirty();
                self.status_text = if self.config.show_desktop_sliver {
                    "Show desktop sliver: On".to_string()
                } else {
                    "Show desktop sliver: Off".to_string()
                };
                true
            }
            IDM_CTX_SEARCH_HIDDEN => {
                self.config.search_mode = TsSearchMode::Hidden;
                self.sync_dirty();
                self.status_text = "Search: Hidden".to_string();
                true
            }
            IDM_CTX_SEARCH_ICON => {
                self.config.search_mode = TsSearchMode::Icon;
                self.sync_dirty();
                self.status_text = "Search: Icon only".to_string();
                true
            }
            IDM_CTX_SEARCH_ICON_LABEL => {
                self.config.search_mode = TsSearchMode::IconAndLabel;
                self.sync_dirty();
                self.status_text = "Search: Icon and label".to_string();
                true
            }
            IDM_CTX_SEARCH_BOX => {
                self.config.search_mode = TsSearchMode::Box;
                self.sync_dirty();
                self.status_text = "Search: Box".to_string();
                true
            }
            IDM_CTX_ALIGN_LEFT => {
                self.config.alignment = TsAlignment::Left;
                self.sync_dirty();
                self.status_text = "Taskbar alignment: Left".to_string();
                true
            }
            IDM_CTX_ALIGN_CENTER => {
                self.config.alignment = TsAlignment::Center;
                self.sync_dirty();
                self.status_text = "Taskbar alignment: Center".to_string();
                true
            }
            ID_BTN_RESET_DEFAULTS | IDM_CTX_RESET_DEFAULTS => {
                self.config = TsConfig::default_for_era(self.era);
                self.sync_dirty();
                self.status_text = "Restored era defaults".to_string();
                true
            }
            IDAPPLY | IDM_CTX_APPLY => {
                self.committed = self.config;
                self.dirty = false;
                self.status_text = "Applied taskbar settings to shell".to_string();
                true
            }
            IDOK => {
                self.committed = self.config;
                self.dirty = false;
                self.accepted = true;
                self.closed = true;
                self.status_text = "Saved and closed Taskbar settings".to_string();
                true
            }
            IDCANCEL => {
                self.config = self.committed;
                self.dirty = false;
                self.accepted = false;
                self.closed = true;
                self.status_text = "Cancelled changes".to_string();
                true
            }
            _ => false,
        }
    }

    pub fn dispatch_accel(&mut self, modifiers: u16, vk: u16) -> bool {
        let mask = FCONTROL | FSHIFT | FALT;
        for a in ACCELERATORS {
            if a.key == vk && (a.virt & mask) == (modifiers & mask) {
                return self.dispatch_command(a.cmd as u32);
            }
        }
        false
    }

    pub fn route_uri(&mut self, uri: &str) -> bool {
        match uri {
            "ms-settings:taskbar" => {
                self.section_items_expanded = true;
                self.section_tray_expanded = true;
                self.section_behaviors_expanded = true;
                self.recompute_layout();
                self.status_text = "Navigated: ms-settings:taskbar".to_string();
                true
            }
            "ms-settings:taskbar-items" => {
                self.active_section = TsSection::Items;
                self.section_items_expanded = true;
                self.recompute_layout();
                self.status_text = "Navigated: ms-settings:taskbar-items".to_string();
                true
            }
            "ms-settings:taskbar-tray" => {
                self.active_section = TsSection::Tray;
                self.section_tray_expanded = true;
                self.recompute_layout();
                self.status_text = "Navigated: ms-settings:taskbar-tray".to_string();
                true
            }
            "ms-settings:taskbar-behaviors" => {
                self.active_section = TsSection::Behaviors;
                self.section_behaviors_expanded = true;
                self.recompute_layout();
                self.status_text = "Navigated: ms-settings:taskbar-behaviors".to_string();
                true
            }
            "ms-settings:taskbar-win7" => self.dispatch_command(ID_ERA_WIN7),
            "ms-settings:taskbar-win10" => self.dispatch_command(ID_ERA_WIN10),
            "ms-settings:taskbar-win11" => self.dispatch_command(ID_ERA_WIN11),
            _ => false,
        }
    }

    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            WM_INITDIALOG => {
                self.recompute_layout();
                1
            }
            WM_SIZE => {
                let new_w = (lparam & 0xFFFF) as i32;
                let new_h = ((lparam >> 16) & 0xFFFF) as i32;
                self.viewport_w = new_w.max(480);
                self.viewport_h = new_h.max(520);
                self.recompute_layout();
                1
            }
            WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u32;
                if self.dispatch_command(cmd_id) {
                    1
                } else {
                    0
                }
            }
            WM_MOUSEMOVE => {
                let px = (lparam & 0xFFFF) as i16 as i32;
                let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.hovered_id = self.hit_test(px, py);
                1
            }
            WM_LBUTTONDOWN => {
                let px = (lparam & 0xFFFF) as i16 as i32;
                let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                let hit = self.hit_test(px, py);
                self.focused_id = hit;
                if hit != 0 && hit != ID_PREVIEW_STRIP {
                    if self.dispatch_command(hit) {
                        1
                    } else {
                        0
                    }
                } else {
                    0
                }
            }
            WM_KEYDOWN => {
                let vk = (wparam & 0xFFFF) as u16;
                let mods = ((lparam >> 16) & 0xFFFF) as u16;
                if self.dispatch_accel(mods, vk) {
                    1
                } else {
                    0
                }
            }
            _ => 0,
        }
    }
}

// ---------------------------------------------------------------------------
// Live Recomp wrapper with RecompDialogTree sync + uxtheme RGBA32 rendering
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct TaskbarSettingsRecomp {
    pub state: TsState,
    pub dialog_tree: RecompDialogTree,
}

impl TaskbarSettingsRecomp {
    pub fn new(era: TsEra) -> Self {
        Self::with_viewport(era, 680, 680)
    }

    pub fn with_viewport(era: TsEra, viewport_w: i32, viewport_h: i32) -> Self {
        let state = TsState::new(era, viewport_w, viewport_h);
        let dialog_tree =
            RecompDialogTree::from_spec(&DIALOG_MAIN, 0x3100, DialogBaseUnits::SEGOE_UI_9);
        let mut this = Self { state, dialog_tree };
        this.sync_dialog_tree();
        this
    }

    pub fn theme_era(&self) -> ThemeEra {
        self.state.era.theme_era()
    }

    pub fn sync_dialog_tree(&mut self) {
        let cfg = self.state.config;
        for child in &mut self.dialog_tree.children {
            match child.control_id {
                ID_CHK_AUTOHIDE => child.checked = cfg.auto_hide,
                ID_CHK_LOCK => child.checked = cfg.locked,
                ID_CHK_SMALL_BUTTONS => child.checked = cfg.small_buttons,
                ID_CHK_TASK_VIEW => child.checked = cfg.show_task_view,
                ID_CHK_WIDGETS => child.checked = cfg.show_widgets,
                ID_CHK_BADGES => child.checked = cfg.show_badges,
                ID_CHK_CLOCK_SECONDS => child.checked = cfg.show_clock_seconds,
                ID_CHK_SHOW_DESKTOP_SLIVER => child.checked = cfg.show_desktop_sliver,
                ID_CMB_ALIGNMENT => child.text = cfg.alignment.label().to_string(),
                ID_CMB_EDGE => child.text = cfg.edge.label().to_string(),
                ID_CMB_SEARCH_MODE => child.text = cfg.search_mode.label().to_string(),
                ID_CMB_COMBINE => child.text = cfg.combine_mode.label().to_string(),
                ID_STATUS_BAR => child.text = self.state.status_text.clone(),
                _ => {}
            }
        }
    }

    pub fn dispatch_command(&mut self, cmd_id: u32) -> bool {
        let handled = self.state.dispatch_command(cmd_id);
        if handled {
            self.sync_dialog_tree();
        }
        handled
    }

    pub fn dispatch_accel(&mut self, modifiers: u16, vk: u16) -> bool {
        let handled = self.state.dispatch_accel(modifiers, vk);
        if handled {
            self.sync_dialog_tree();
        }
        handled
    }

    pub fn route_uri(&mut self, uri: &str) -> bool {
        let handled = self.state.route_uri(uri);
        if handled {
            self.sync_dialog_tree();
        }
        handled
    }

    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        let res = self.state.wnd_proc(msg, wparam, lparam);
        self.sync_dialog_tree();
        res
    }

    pub fn click(&mut self, px: i32, py: i32) -> bool {
        let lparam = ((py as u16 as usize) << 16) | (px as u16 as usize);
        self.wnd_proc(WM_LBUTTONDOWN, 0, lparam as isize) != 0
    }

    pub fn hover(&mut self, px: i32, py: i32) {
        let lparam = ((py as u16 as usize) << 16) | (px as u16 as usize);
        self.wnd_proc(WM_MOUSEMOVE, 0, lparam as isize);
    }

    pub fn resize(&mut self, width: i32, height: i32) {
        let lparam = ((height as u16 as usize) << 16) | (width as u16 as usize);
        self.wnd_proc(WM_SIZE, 0, lparam as isize);
    }

    pub fn render_dialog_tree_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        self.dialog_tree
            .render_rgba32_themed(width, height, self.theme_era())
    }

    /// Renders the complete interactive Taskbar Settings window into an RGBA32 framebuffer
    /// using `uxtheme` control chrome and live taskbar preview synthesis.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(1) as usize;
        let h = height.max(1) as usize;
        let lo = ts_compute_layout(
            self.state.section_items_expanded,
            self.state.section_tray_expanded,
            self.state.section_behaviors_expanded,
            w as i32,
            h as i32,
        );
        let era = self.theme_era();
        let pal = era.palette();

        let bg = match self.state.era {
            TsEra::Win7 => [0xF0, 0xF0, 0xF0, 0xFF],
            TsEra::Win10 => [0xF3, 0xF3, 0xF3, 0xFF],
            TsEra::Win11 => [0xF3, 0xF5, 0xFA, 0xFF],
        };
        let card_bg = match self.state.era {
            TsEra::Win7 => [0xF9, 0xF9, 0xF9, 0xFF],
            TsEra::Win10 => [0xFF, 0xFF, 0xFF, 0xFF],
            TsEra::Win11 => [0xFF, 0xFF, 0xFF, 0xFF],
        };
        let card_border = match self.state.era {
            TsEra::Win7 => [0xC6, 0xC6, 0xC6, 0xFF],
            TsEra::Win10 => [0xDF, 0xDF, 0xDF, 0xFF],
            TsEra::Win11 => [0xE3, 0xE7, 0xEF, 0xFF],
        };

        let mut buf = vec![0u8; w * h * 4];
        fill_rect(&mut buf, w, h, TsRect::new(0, 0, w as i32, h as i32), bg);

        // Header title + era switcher tabs.
        draw_text_rgba32(
            &mut buf,
            w,
            lo.header_rect.x,
            lo.header_rect.y + 8,
            self.state.era.title(),
            pal.control_text,
            TextStyle::bold(15.0),
            lo.era_win7_rect.x - 8,
        );
        self.draw_era_tab(&mut buf, w, h, lo.era_win7_rect, ID_ERA_WIN7, "Win 7 Aero", self.state.era == TsEra::Win7);
        self.draw_era_tab(&mut buf, w, h, lo.era_win10_rect, ID_ERA_WIN10, "Win 10 Fluent", self.state.era == TsEra::Win10);
        self.draw_era_tab(&mut buf, w, h, lo.era_win11_rect, ID_ERA_WIN11, "Win 11 WinUI3", self.state.era == TsEra::Win11);

        // Live interactive taskbar preview strip.
        self.draw_live_taskbar_preview(&mut buf, w, h, lo.preview_rect);

        // Section 1: Taskbar items.
        self.draw_section_header(
            &mut buf,
            w,
            h,
            lo.sec_items_rect,
            ID_SEC_ITEMS,
            "Taskbar items",
            self.state.section_items_expanded,
        );
        if self.state.section_items_expanded {
            self.draw_combo_row(
                &mut buf,
                w,
                h,
                lo.row_search_rect,
                lo.ctl_search_rect,
                ID_CMB_SEARCH_MODE,
                "Search",
                self.state.config.search_mode.label(),
                card_bg,
                card_border,
            );
            self.draw_toggle_row(
                &mut buf,
                w,
                h,
                lo.row_task_view_rect,
                lo.ctl_task_view_rect,
                ID_CHK_TASK_VIEW,
                "Task view",
                self.state.config.show_task_view,
                card_bg,
                card_border,
            );
            self.draw_toggle_row(
                &mut buf,
                w,
                h,
                lo.row_widgets_rect,
                lo.ctl_widgets_rect,
                ID_CHK_WIDGETS,
                "Widgets",
                self.state.config.show_widgets,
                card_bg,
                card_border,
            );
        }

        // Section 2: System tray and badges.
        self.draw_section_header(
            &mut buf,
            w,
            h,
            lo.sec_tray_rect,
            ID_SEC_TRAY,
            "System tray and badges",
            self.state.section_tray_expanded,
        );
        if self.state.section_tray_expanded {
            self.draw_toggle_row(
                &mut buf,
                w,
                h,
                lo.row_clock_seconds_rect,
                lo.ctl_clock_seconds_rect,
                ID_CHK_CLOCK_SECONDS,
                "Show seconds in system tray clock",
                self.state.config.show_clock_seconds,
                card_bg,
                card_border,
            );
            self.draw_toggle_row(
                &mut buf,
                w,
                h,
                lo.row_badges_rect,
                lo.ctl_badges_rect,
                ID_CHK_BADGES,
                "Show badges on taskbar buttons",
                self.state.config.show_badges,
                card_bg,
                card_border,
            );
            self.draw_toggle_row(
                &mut buf,
                w,
                h,
                lo.row_show_desktop_rect,
                lo.ctl_show_desktop_rect,
                ID_CHK_SHOW_DESKTOP_SLIVER,
                "Select far corner of taskbar to show desktop",
                self.state.config.show_desktop_sliver,
                card_bg,
                card_border,
            );
        }

        // Section 3: Taskbar behaviors.
        self.draw_section_header(
            &mut buf,
            w,
            h,
            lo.sec_behaviors_rect,
            ID_SEC_BEHAVIORS,
            "Taskbar behaviors",
            self.state.section_behaviors_expanded,
        );
        if self.state.section_behaviors_expanded {
            self.draw_combo_row(
                &mut buf,
                w,
                h,
                lo.row_alignment_rect,
                lo.ctl_alignment_rect,
                ID_CMB_ALIGNMENT,
                "Taskbar alignment",
                self.state.config.alignment.label(),
                card_bg,
                card_border,
            );
            self.draw_combo_row(
                &mut buf,
                w,
                h,
                lo.row_edge_rect,
                lo.ctl_edge_rect,
                ID_CMB_EDGE,
                "Taskbar location on screen",
                self.state.config.edge.label(),
                card_bg,
                card_border,
            );
            self.draw_toggle_row(
                &mut buf,
                w,
                h,
                lo.row_autohide_rect,
                lo.ctl_autohide_rect,
                ID_CHK_AUTOHIDE,
                "Automatically hide the taskbar",
                self.state.config.auto_hide,
                card_bg,
                card_border,
            );
            self.draw_toggle_row(
                &mut buf,
                w,
                h,
                lo.row_lock_rect,
                lo.ctl_lock_rect,
                ID_CHK_LOCK,
                "Lock the taskbar",
                self.state.config.locked,
                card_bg,
                card_border,
            );
            self.draw_toggle_row(
                &mut buf,
                w,
                h,
                lo.row_small_buttons_rect,
                lo.ctl_small_buttons_rect,
                ID_CHK_SMALL_BUTTONS,
                "Use small taskbar buttons",
                self.state.config.small_buttons,
                card_bg,
                card_border,
            );
            self.draw_combo_row(
                &mut buf,
                w,
                h,
                lo.row_combine_rect,
                lo.ctl_combine_rect,
                ID_CMB_COMBINE,
                "Combine taskbar buttons",
                self.state.config.combine_mode.label(),
                card_bg,
                card_border,
            );
        }

        // Footer: status + action buttons.
        let status_label = if self.state.dirty {
            format!("* {}", self.state.status_text)
        } else {
            self.state.status_text.clone()
        };
        draw_theme_text_rgba32(
            &mut buf,
            w,
            era,
            ControlState::Normal,
            lo.status_rect.x,
            lo.status_rect.y + 3,
            &status_label,
            Some(pal.control_text),
            lo.status_rect.x + lo.status_rect.w,
        );

        self.draw_action_button(&mut buf, w, h, lo.btn_reset_rect, ID_BTN_RESET_DEFAULTS, "Reset defaults", false, true);
        self.draw_action_button(&mut buf, w, h, lo.btn_ok_rect, IDOK, "OK", true, true);
        self.draw_action_button(&mut buf, w, h, lo.btn_cancel_rect, IDCANCEL, "Cancel", false, true);
        self.draw_action_button(&mut buf, w, h, lo.btn_apply_rect, IDAPPLY, "Apply", false, self.state.dirty);

        buf
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_era_tab(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        rect: TsRect,
        id: u32,
        label: &str,
        selected: bool,
    ) {
        let state = if selected {
            ControlState::Checked
        } else if self.state.hovered_id == id {
            ControlState::Hot
        } else {
            ControlState::Normal
        };
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            self.theme_era(),
            ThemePart::TabItem,
            state,
            rect.to_theme_rect(),
            Some(label),
            0,
        );
    }

    fn draw_live_taskbar_preview(&self, buf: &mut [u8], w: usize, h: usize, rect: TsRect) {
        let cfg = self.state.config;
        let wallpaper_bg = match self.state.era {
            TsEra::Win7 => [0x26, 0x6B, 0xA8, 0xFF],
            TsEra::Win10 => [0x14, 0x45, 0x7A, 0xFF],
            TsEra::Win11 => [0x1E, 0x56, 0x9C, 0xFF],
        };
        let bar_bg = match self.state.era {
            TsEra::Win7 => [0x20, 0x3D, 0x5A, 0xFF],
            TsEra::Win10 => [0x1B, 0x1B, 0x1F, 0xFF],
            TsEra::Win11 => [0xEE, 0xF3, 0xFA, 0xFF],
        };
        let bar_fg = match self.state.era {
            TsEra::Win11 => [0x1A, 0x1A, 0x1A, 0xFF],
            _ => [0xFF, 0xFF, 0xFF, 0xFF],
        };

        fill_rect(buf, w, h, rect, wallpaper_bg);
        stroke_rect(buf, w, h, rect, [0x40, 0x6A, 0x99, 0xFF]);

        // Taskbar strip height changes visibly for small_buttons and auto_hide.
        let bar_h = if cfg.auto_hide {
            10
        } else if cfg.small_buttons {
            24
        } else {
            34
        };
        let bar_y = rect.y + rect.h - bar_h - 1;
        let bar_rect = TsRect::new(rect.x + 1, bar_y, rect.w - 2, bar_h);
        fill_rect(buf, w, h, bar_rect, bar_bg);

        if cfg.auto_hide {
            draw_text_rgba32(
                buf,
                w,
                rect.x + 10,
                rect.y + 8,
                "Auto-hide active (move cursor to screen edge to reveal taskbar)",
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::regular(11.0),
                rect.x + rect.w - 10,
            );
            return;
        }

        // Compute width of main icon cluster so Center vs Left alignment shifts visibly.
        let btn_size = if cfg.small_buttons { 18 } else { 24 };
        let app_btn_w = match cfg.combine_mode {
            TsCombineMode::Always => btn_size,
            TsCombineMode::WhenFull => btn_size + 26,
            TsCombineMode::Never => btn_size + 46,
        };
        let search_w = match cfg.search_mode {
            TsSearchMode::Hidden => 0,
            TsSearchMode::Icon => btn_size,
            TsSearchMode::IconAndLabel => 62,
            TsSearchMode::Box => 104,
        };
        let mut cluster_w = btn_size + 4; // Start button
        if search_w > 0 {
            cluster_w += search_w + 4;
        }
        if cfg.show_task_view {
            cluster_w += btn_size + 4;
        }
        if cfg.show_widgets {
            cluster_w += btn_size + 4;
        }
        cluster_w += (app_btn_w + 4) * 2;

        let tray_reserve = if cfg.show_clock_seconds { 116 } else { 96 };
        let mut cx = if cfg.alignment == TsAlignment::Center {
            let avail = (bar_rect.w - tray_reserve).max(cluster_w);
            bar_rect.x + ((avail - cluster_w) / 2).max(6)
        } else {
            bar_rect.x + 6
        };
        let cy = bar_rect.y + (bar_rect.h - btn_size) / 2;

        // Start button.
        fill_rect(buf, w, h, TsRect::new(cx, cy, btn_size, btn_size), [0x00, 0x78, 0xD7, 0xFF]);
        cx += btn_size + 4;

        // Search surface.
        if search_w > 0 {
            let search_bg = if self.state.era == TsEra::Win11 {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x34, 0x3A, 0x44, 0xFF]
            };
            fill_rect(buf, w, h, TsRect::new(cx, cy, search_w, btn_size), search_bg);
            stroke_rect(buf, w, h, TsRect::new(cx, cy, search_w, btn_size), [0x7A, 0x86, 0x99, 0xFF]);
            if cfg.search_mode == TsSearchMode::Box || cfg.search_mode == TsSearchMode::IconAndLabel {
                let s_label = if cfg.search_mode == TsSearchMode::Box {
                    "Type to search"
                } else {
                    "Search"
                };
                draw_text_rgba32(
                    buf,
                    w,
                    cx + 5,
                    cy + (btn_size - 11).max(0) / 2,
                    s_label,
                    bar_fg,
                    TextStyle::regular(10.0),
                    cx + search_w - 4,
                );
            }
            cx += search_w + 4;
        }

        // Task View button.
        if cfg.show_task_view {
            fill_rect(buf, w, h, TsRect::new(cx, cy, btn_size, btn_size), [0x4B, 0x65, 0x84, 0xFF]);
            cx += btn_size + 4;
        }

        // Widgets button.
        if cfg.show_widgets {
            fill_rect(buf, w, h, TsRect::new(cx, cy, btn_size, btn_size), [0x26, 0x9C, 0xD8, 0xFF]);
            cx += btn_size + 4;
        }

        // Sample pinned app buttons (with optional label and unread badge).
        for (idx, app_name) in ["Files", "Mail"].iter().enumerate() {
            let app_rect = TsRect::new(cx, cy, app_btn_w, btn_size);
            fill_rect(buf, w, h, app_rect, [0x4F, 0x7A, 0xB5, 0xFF]);
            if cfg.combine_mode != TsCombineMode::Always {
                draw_text_rgba32(
                    buf,
                    w,
                    cx + 4,
                    cy + (btn_size - 11).max(0) / 2,
                    app_name,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::regular(10.0),
                    cx + app_btn_w - 3,
                );
            }
            if idx == 1 && cfg.show_badges {
                let badge = TsRect::new(cx + app_btn_w - 9, cy - 1, 10, 10);
                fill_rect(buf, w, h, badge, [0xD9, 0x2B, 0x2B, 0xFF]);
            }
            cx += app_btn_w + 4;
        }

        // System tray: lock indicator + clock + optional Show Desktop sliver.
        let mut tray_right = bar_rect.x + bar_rect.w;
        if cfg.show_desktop_sliver {
            let sliver = TsRect::new(tray_right - 8, bar_rect.y + 1, 7, bar_rect.h - 2);
            fill_rect(buf, w, h, sliver, [0x88, 0x9C, 0xB4, 0xFF]);
            tray_right -= 12;
        } else {
            tray_right -= 6;
        }

        let clock = self.state.format_clock_text();
        let clock_w = if cfg.show_clock_seconds { 56 } else { 38 };
        draw_text_rgba32(
            buf,
            w,
            tray_right - clock_w,
            bar_rect.y + (bar_rect.h - 11).max(0) / 2,
            &clock,
            bar_fg,
            TextStyle::regular(11.0),
            tray_right,
        );

        let lock_tag = if cfg.locked { "LOCK" } else { "FREE" };
        draw_text_rgba32(
            buf,
            w,
            tray_right - clock_w - 34,
            bar_rect.y + (bar_rect.h - 11).max(0) / 2,
            lock_tag,
            bar_fg,
            TextStyle::regular(9.0),
            tray_right - clock_w - 4,
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_section_header(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        rect: TsRect,
        id: u32,
        title: &str,
        expanded: bool,
    ) {
        let pal = self.theme_era().palette();
        let bg = if self.state.hovered_id == id {
            [0xE6, 0xEC, 0xF5, 0xFF]
        } else {
            [0xEA, 0xEE, 0xF4, 0xFF]
        };
        fill_rect(buf, w, h, rect, bg);
        stroke_rect(buf, w, h, rect, pal.border);
        let chevron = if expanded { "v" } else { ">" };
        let text = format!("{}  {}", chevron, title);
        draw_text_rgba32(
            buf,
            w,
            rect.x + 10,
            rect.y + 7,
            &text,
            pal.control_text,
            TextStyle::bold(12.0),
            rect.x + rect.w - 10,
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_toggle_row(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        row_rect: TsRect,
        ctl_rect: TsRect,
        id: u32,
        label: &str,
        checked: bool,
        card_bg: [u8; 4],
        card_border: [u8; 4],
    ) {
        let era = self.theme_era();
        let pal = era.palette();
        let fill = if self.state.hovered_id == id {
            [0xF5, 0xF8, 0xFD, 0xFF]
        } else {
            card_bg
        };
        fill_rect(buf, w, h, row_rect, fill);
        stroke_rect(buf, w, h, row_rect, card_border);

        draw_text_rgba32(
            buf,
            w,
            row_rect.x + 12,
            row_rect.y + 10,
            label,
            pal.control_text,
            TextStyle::regular(12.0),
            ctl_rect.x - 10,
        );

        if self.state.era == TsEra::Win7 {
            let state = if checked {
                ControlState::Checked
            } else if self.state.hovered_id == id {
                ControlState::Hot
            } else {
                ControlState::Normal
            };
            draw_theme_background_rgba32(
                buf,
                w,
                h,
                era,
                ThemePart::CheckBox,
                state,
                ctl_rect.to_theme_rect(),
                Some(if checked { "On" } else { "Off" }),
                0,
            );
        } else {
            let radius = ctl_rect.h / 2;
            if checked {
                fill_rounded_rect(buf, w, h, ctl_rect, pal.accent, radius);
            } else {
                fill_rounded_rect(buf, w, h, ctl_rect, pal.border, radius);
                let inner = TsRect::new(
                    ctl_rect.x + 1,
                    ctl_rect.y + 1,
                    (ctl_rect.w - 2).max(1),
                    (ctl_rect.h - 2).max(1),
                );
                fill_rounded_rect(buf, w, h, inner, [0xE6, 0xE8, 0xEC, 0xFF], (radius - 1).max(0));
            }
            let knob_cx = if checked {
                ctl_rect.x + ctl_rect.w - radius
            } else {
                ctl_rect.x + radius
            };
            let knob_cy = ctl_rect.y + radius;
            let knob_col = if checked {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x5C, 0x60, 0x68, 0xFF]
            };
            fill_circle(buf, w, h, knob_cx, knob_cy, (radius - 4).max(4), knob_col);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_combo_row(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        row_rect: TsRect,
        ctl_rect: TsRect,
        id: u32,
        label: &str,
        value_label: &str,
        card_bg: [u8; 4],
        card_border: [u8; 4],
    ) {
        let era = self.theme_era();
        let pal = era.palette();
        let fill = if self.state.hovered_id == id {
            [0xF5, 0xF8, 0xFD, 0xFF]
        } else {
            card_bg
        };
        fill_rect(buf, w, h, row_rect, fill);
        stroke_rect(buf, w, h, row_rect, card_border);

        draw_text_rgba32(
            buf,
            w,
            row_rect.x + 12,
            row_rect.y + 10,
            label,
            pal.control_text,
            TextStyle::regular(12.0),
            ctl_rect.x - 10,
        );

        let state = if self.state.hovered_id == id {
            ControlState::Hot
        } else {
            ControlState::Normal
        };
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            era,
            ThemePart::ComboBox,
            state,
            ctl_rect.to_theme_rect(),
            Some(value_label),
            0,
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_action_button(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        rect: TsRect,
        id: u32,
        label: &str,
        defaulted: bool,
        enabled: bool,
    ) {
        let state = if !enabled {
            ControlState::Disabled
        } else if self.state.hovered_id == id {
            ControlState::Hot
        } else if defaulted {
            ControlState::Defaulted
        } else {
            ControlState::Normal
        };
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            self.theme_era(),
            ThemePart::Button,
            state,
            rect.to_theme_rect(),
            Some(label),
            0,
        );
    }
}

// ---------------------------------------------------------------------------
// Software RGBA32 rectangle primitives (zero unsafe)
// ---------------------------------------------------------------------------

fn fill_rect(buf: &mut [u8], stride_px: usize, height_px: usize, r: TsRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 || stride_px == 0 || height_px == 0 {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(stride_px as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(height_px as i32).max(0) as usize;
    for y in y0..y1 {
        let row = y * stride_px;
        for x in x0..x1 {
            let off = (row + x) * 4;
            if off + 4 <= buf.len() {
                buf[off..off + 4].copy_from_slice(&rgba);
            }
        }
    }
}

fn fill_rounded_rect(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    r: TsRect,
    rgba: [u8; 4],
    radius: i32,
) {
    if r.w <= 0 || r.h <= 0 || stride_px == 0 || height_px == 0 {
        return;
    }
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(stride_px as i32);
    let y1 = (r.y + r.h).min(height_px as i32);
    let rad_f = rad as f32;
    for py in y0..y1 {
        let dy_top = (r.y + rad - py).max(0) as f32;
        let dy_bot = (py - (r.y + r.h - 1 - rad)).max(0) as f32;
        let dy = dy_top.max(dy_bot);
        let row = (py as usize) * stride_px;
        for px in x0..x1 {
            let cov = if dy > 0.0 && rad > 0 {
                let dx_left = (r.x + rad - px).max(0) as f32;
                let dx_right = (px - (r.x + r.w - 1 - rad)).max(0) as f32;
                let dx = dx_left.max(dx_right);
                if dx > 0.0 {
                    (rad_f + 0.5 - (dx * dx + dy * dy).sqrt()).clamp(0.0, 1.0)
                } else {
                    1.0
                }
            } else {
                1.0
            };
            if cov <= 0.0 {
                continue;
            }
            let off = (row + px as usize) * 4;
            if off + 4 <= buf.len() {
                if cov >= 0.999 && rgba[3] == 255 {
                    buf[off..off + 4].copy_from_slice(&rgba);
                } else {
                    let sa = (rgba[3] as f32 / 255.0) * cov;
                    let inv = 1.0 - sa;
                    buf[off] = (rgba[0] as f32 * sa + buf[off] as f32 * inv + 0.5) as u8;
                    buf[off + 1] = (rgba[1] as f32 * sa + buf[off + 1] as f32 * inv + 0.5) as u8;
                    buf[off + 2] = (rgba[2] as f32 * sa + buf[off + 2] as f32 * inv + 0.5) as u8;
                    buf[off + 3] = (255.0 * (sa + (buf[off + 3] as f32 / 255.0) * inv) + 0.5) as u8;
                }
            }
        }
    }
}

fn fill_circle(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    cx: i32,
    cy: i32,
    radius: i32,
    rgba: [u8; 4],
) {
    if radius <= 0 || stride_px == 0 || height_px == 0 {
        return;
    }
    let r2 = radius * radius;
    let y0 = (cy - radius).max(0);
    let y1 = (cy + radius + 1).min(height_px as i32);
    let x0 = (cx - radius).max(0);
    let x1 = (cx + radius + 1).min(stride_px as i32);
    for py in y0..y1 {
        let dy = py - cy;
        let row = (py as usize) * stride_px;
        for px in x0..x1 {
            let dx = px - cx;
            if dx * dx + dy * dy <= r2 {
                let off = (row + px as usize) * 4;
                if off + 4 <= buf.len() {
                    buf[off..off + 4].copy_from_slice(&rgba);
                }
            }
        }
    }
}

fn stroke_rect(buf: &mut [u8], stride_px: usize, height_px: usize, r: TsRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, stride_px, height_px, TsRect::new(r.x, r.y, r.w, 1), rgba);
    fill_rect(
        buf,
        stride_px,
        height_px,
        TsRect::new(r.x, r.y + r.h - 1, r.w, 1),
        rgba,
    );
    fill_rect(buf, stride_px, height_px, TsRect::new(r.x, r.y, 1, r.h), rgba);
    fill_rect(
        buf,
        stride_px,
        height_px,
        TsRect::new(r.x + r.w - 1, r.y, 1, r.h),
        rgba,
    );
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recomp::PxRect;

    #[test]
    fn dialog_specs_menus_accels_and_strings_are_populated() {
        assert_eq!(DIALOG_SPECS.len(), 1);
        assert_eq!(DIALOG_MAIN.res_id, IDD_TASKBAR_SETTINGS_MAIN);
        assert_eq!(DIALOG_MAIN.controls.len(), 24);
        assert!(MENU_TASKBAR_CONTEXT.len() >= 10);
        assert_eq!(ACCELERATORS.len(), 9);
        assert!(STRING_TABLE.len() >= 7);

        let mapped = ts_map_dialog_rect(DialogBaseUnits::SEGOE_UI_9, 10, 8, 60, 14);
        let px: PxRect = DialogBaseUnits::SEGOE_UI_9.map_rect(10, 8, 60, 14);
        assert_eq!((mapped.x, mapped.y, mapped.w, mapped.h), (px.x, px.y, px.w, px.h));
    }

    #[test]
    fn era_defaults_match_win7_win10_win11() {
        let w7 = TsConfig::default_for_era(TsEra::Win7);
        assert_eq!(w7.alignment, TsAlignment::Left);
        assert_eq!(w7.search_mode, TsSearchMode::Hidden);
        assert!(!w7.show_task_view);
        assert!(!w7.show_widgets);
        assert!(!w7.show_badges);
        assert!(w7.show_desktop_sliver);

        let w10 = TsConfig::default_for_era(TsEra::Win10);
        assert_eq!(w10.alignment, TsAlignment::Left);
        assert_eq!(w10.search_mode, TsSearchMode::Box);
        assert!(w10.show_task_view);
        assert!(w10.show_widgets);
        assert!(w10.show_badges);

        let w11 = TsConfig::default_for_era(TsEra::Win11);
        assert_eq!(w11.alignment, TsAlignment::Center);
        assert_eq!(w11.search_mode, TsSearchMode::IconAndLabel);
        assert!(w11.show_task_view);
        assert!(w11.show_widgets);
        assert!(w11.show_badges);
        assert!(!w11.show_clock_seconds);
        assert!(w11.locked);
        assert!(!w11.auto_hide);
        assert!(!w11.small_buttons);
    }

    #[test]
    fn all_twelve_taskbar_controls_transition_and_sync_dialog_tree() {
        let mut app = TaskbarSettingsRecomp::new(TsEra::Win11);
        assert!(!app.state.dirty);

        // 1. Alignment: Center -> Left -> Center
        assert!(app.dispatch_command(ID_CMB_ALIGNMENT));
        assert_eq!(app.state.config.alignment, TsAlignment::Left);
        assert_eq!(app.dialog_tree.get_dlg_item_text(ID_CMB_ALIGNMENT), Some("Left"));
        assert!(app.dispatch_command(ID_CMB_ALIGNMENT));
        assert_eq!(app.state.config.alignment, TsAlignment::Center);

        // 2. Edge: Bottom -> Left -> Top -> Right -> Bottom
        assert!(app.dispatch_command(ID_CMB_EDGE));
        assert_eq!(app.state.config.edge, TsEdge::Left);
        assert!(app.dispatch_command(ID_CMB_EDGE));
        assert_eq!(app.state.config.edge, TsEdge::Top);
        assert!(app.dispatch_command(ID_CMB_EDGE));
        assert_eq!(app.state.config.edge, TsEdge::Right);

        // 3. Auto-hide
        assert!(app.dispatch_command(ID_CHK_AUTOHIDE));
        assert!(app.state.config.auto_hide);

        // 4. Lock
        assert!(app.dispatch_command(ID_CHK_LOCK));
        assert!(!app.state.config.locked);

        // 5. Small buttons
        assert!(app.dispatch_command(ID_CHK_SMALL_BUTTONS));
        assert!(app.state.config.small_buttons);

        // 6. Search mode cycle: IconAndLabel -> Box -> Hidden -> Icon
        assert!(app.dispatch_command(ID_CMB_SEARCH_MODE));
        assert_eq!(app.state.config.search_mode, TsSearchMode::Box);
        assert!(app.dispatch_command(ID_CMB_SEARCH_MODE));
        assert_eq!(app.state.config.search_mode, TsSearchMode::Hidden);
        assert!(app.dispatch_command(ID_CMB_SEARCH_MODE));
        assert_eq!(app.state.config.search_mode, TsSearchMode::Icon);

        // 7. Task View
        assert!(app.dispatch_command(ID_CHK_TASK_VIEW));
        assert!(!app.state.config.show_task_view);

        // 8. Widgets
        assert!(app.dispatch_command(ID_CHK_WIDGETS));
        assert!(!app.state.config.show_widgets);

        // 9. Combine buttons: Always -> WhenFull -> Never -> Always
        assert!(app.dispatch_command(ID_CMB_COMBINE));
        assert_eq!(app.state.config.combine_mode, TsCombineMode::WhenFull);
        assert!(app.dispatch_command(ID_CMB_COMBINE));
        assert_eq!(app.state.config.combine_mode, TsCombineMode::Never);

        // 10. Badges
        assert!(app.dispatch_command(ID_CHK_BADGES));
        assert!(!app.state.config.show_badges);

        // 11. Tray Clock Seconds
        assert_eq!(app.state.format_clock_text(), "14:35");
        assert!(app.dispatch_command(ID_CHK_CLOCK_SECONDS));
        assert!(app.state.config.show_clock_seconds);
        assert_eq!(app.state.format_clock_text(), "14:35:42");

        // 12. Show Desktop sliver
        assert!(app.dispatch_command(ID_CHK_SHOW_DESKTOP_SLIVER));
        assert!(!app.state.config.show_desktop_sliver);
        assert!(app.state.dirty);

        let reg = app.state.config.format_registry_summary();
        assert!(reg.contains("ShowSecondsInSystemClock=1"));
        assert!(reg.contains("EnablePeek=0"));
        assert!(reg.contains("TaskbarSi=0"));
        assert!(reg.contains("AutoHide=1"));
    }

    #[test]
    fn hit_testing_and_mouse_clicks_drive_every_control() {
        let mut app = TaskbarSettingsRecomp::with_viewport(TsEra::Win11, 720, 720);
        let lo = app.state.layout;

        let checks = [
            (lo.era_win7_rect, ID_ERA_WIN7),
            (lo.era_win10_rect, ID_ERA_WIN10),
            (lo.era_win11_rect, ID_ERA_WIN11),
            (lo.ctl_search_rect, ID_CMB_SEARCH_MODE),
            (lo.ctl_task_view_rect, ID_CHK_TASK_VIEW),
            (lo.ctl_widgets_rect, ID_CHK_WIDGETS),
            (lo.ctl_clock_seconds_rect, ID_CHK_CLOCK_SECONDS),
            (lo.ctl_badges_rect, ID_CHK_BADGES),
            (lo.ctl_show_desktop_rect, ID_CHK_SHOW_DESKTOP_SLIVER),
            (lo.ctl_alignment_rect, ID_CMB_ALIGNMENT),
            (lo.ctl_edge_rect, ID_CMB_EDGE),
            (lo.ctl_autohide_rect, ID_CHK_AUTOHIDE),
            (lo.ctl_lock_rect, ID_CHK_LOCK),
            (lo.ctl_small_buttons_rect, ID_CHK_SMALL_BUTTONS),
            (lo.ctl_combine_rect, ID_CMB_COMBINE),
            (lo.btn_reset_rect, ID_BTN_RESET_DEFAULTS),
            (lo.btn_ok_rect, IDOK),
            (lo.btn_cancel_rect, IDCANCEL),
            (lo.btn_apply_rect, IDAPPLY),
        ];

        for (rect, expected_id) in checks {
            let (cx, cy) = rect.center();
            assert_eq!(app.state.hit_test(cx, cy), expected_id);
        }

        let (ax, ay) = lo.ctl_alignment_rect.center();
        assert!(app.click(ax, ay));
        assert_eq!(app.state.config.alignment, TsAlignment::Left);

        // Collapsing a section hides its child rows from hit-testing.
        let (sx, sy) = lo.sec_items_rect.center();
        assert!(app.click(sx, sy));
        assert!(!app.state.section_items_expanded);
    }

    #[test]
    fn apply_cancel_reset_uri_and_accelerators_work() {
        let mut app = TaskbarSettingsRecomp::new(TsEra::Win11);

        assert!(app.dispatch_accel(FCONTROL, VK_L));
        assert!(!app.state.config.locked);
        assert!(app.state.dirty);

        // Apply commits working config.
        assert!(app.dispatch_accel(FCONTROL, VK_S));
        assert!(!app.state.dirty);
        assert!(!app.state.committed.locked);

        // Make another change then Cancel rolls back to committed snapshot.
        assert!(app.dispatch_accel(FCONTROL, VK_A));
        assert_eq!(app.state.config.alignment, TsAlignment::Left);
        assert!(app.dispatch_accel(0, VK_ESCAPE));
        assert!(app.state.closed);
        assert!(!app.state.accepted);
        assert_eq!(app.state.config.alignment, TsAlignment::Center);
        assert!(!app.state.config.locked);

        // URI routing switches eras and expands sections.
        assert!(app.route_uri("ms-settings:taskbar-win7"));
        assert_eq!(app.state.era, TsEra::Win7);
        assert!(app.route_uri("ms-settings:taskbar-win10"));
        assert_eq!(app.state.era, TsEra::Win10);
        assert!(app.route_uri("ms-settings:taskbar"));
        assert!(!app.route_uri("ms-settings:unknown-page"));
    }

    #[test]
    fn rgba32_rendering_produces_distinct_frames_across_eras_and_settings() {
        let mut app = TaskbarSettingsRecomp::with_viewport(TsEra::Win11, 680, 680);
        let frame_win11 = app.render_rgba32(680, 680);
        assert_eq!(frame_win11.len(), 680 * 680 * 4);

        // Toggling alignment + clock seconds + small buttons must change preview pixels.
        app.dispatch_command(ID_CMB_ALIGNMENT);
        app.dispatch_command(ID_CHK_CLOCK_SECONDS);
        app.dispatch_command(ID_CHK_SMALL_BUTTONS);
        let frame_modified = app.render_rgba32(680, 680);
        assert_ne!(frame_win11, frame_modified);

        // Switching to Win 7 Aero changes the theme chrome.
        app.dispatch_command(ID_ERA_WIN7);
        let frame_win7 = app.render_rgba32(680, 680);
        assert_ne!(frame_win11, frame_win7);

        // Switching to Win 10 Fluent changes the theme chrome.
        app.dispatch_command(ID_ERA_WIN10);
        let frame_win10 = app.render_rgba32(680, 680);
        assert_ne!(frame_win7, frame_win10);

        // Dialog tree themed rendering also works cleanly.
        let tree_frame = app.render_dialog_tree_rgba32(680, 520);
        assert_eq!(tree_frame.len(), 680 * 520 * 4);
    }
}
