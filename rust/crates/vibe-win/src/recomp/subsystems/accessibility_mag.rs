//! Reassembled Windows Accessibility Magnifier (`magnify.exe`) and
//! StickyKeys / High-Contrast shortcut handler (`sethc.exe`).
//!
//! Covers two Windows accessibility subsystems in `#![forbid(unsafe_code)]` Rust:
//! - `magnify.exe` (Microsoft Screen Magnifier): 100% to 400% RGBA32 pixel
//!   zoomer (`magnify_rgba32`) supporting FullScreen, Lens, and Docked
//!   (Top/Bottom/Left/Right) presentation modes, RGB color inversion with alpha
//!   preservation, Nearest and Bilinear sampling, cursor/focus/caret tracking,
//!   authentic `RecompDialogSpec` toolbar and settings templates, and global
//!   hotkey dispatch (`Win+Plus`, `Win+Minus`, `Win+Esc`, `Ctrl+Alt+F/L/D/I`).
//! - `sethc.exe` (Windows Accessibility Shortcut Daemon): 5x Shift consecutive
//!   tap detector (ignoring key auto-repeat and resetting on intervening keys or
//!   timeout), authentic `StickyKeysDialog` (`RecompDialogSpec`), interactive
//!   dialog state machine and RGBA32 renderer, `SPI_SETSTICKYKEYS` flags, and
//!   StickyKeys modifier latch/lock/two-keys-off behavior.

#![forbid(unsafe_code)]

use std::fmt;

// ---------------------------------------------------------------------------
// Recomp dialog, geometry, menu, and accelerator primitives
// ---------------------------------------------------------------------------

/// Exact Win32 `MulDiv(nNumber, nNumerator, nDenominator)` with round-to-nearest.
pub const fn mul_div(n: i32, num: i32, den: i32) -> i32 {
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

/// Dialog base units for a Windows dialog font (MS Shell Dlg 8pt = (6, 13),
/// Tahoma 8pt = (6, 13), Segoe UI 9pt = (7, 15)).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DialogBaseUnits {
    pub x: i32,
    pub y: i32,
}

impl DialogBaseUnits {
    pub const MS_SHELL_DLG_8: Self = Self { x: 6, y: 13 };
    pub const TAHOMA_8: Self = Self { x: 6, y: 13 };
    pub const SEGOE_UI_9: Self = Self { x: 7, y: 15 };

    /// Exact Win32 `MapDialogRect` DLU to pixel conversion.
    pub const fn map_rect(self, x: i16, y: i16, cx: i16, cy: i16) -> PxRect {
        PxRect {
            x: mul_div(x as i32, self.x, 4),
            y: mul_div(y as i32, self.y, 8),
            w: mul_div(cx as i32, self.x, 4),
            h: mul_div(cy as i32, self.y, 8),
        }
    }
}

/// Integer pixel rectangle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PxRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl PxRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        self.w > 0
            && self.h > 0
            && px >= self.x
            && py >= self.y
            && px < self.x + self.w
            && py < self.y + self.h
    }

    pub fn clamp_to_bounds(self, max_w: i32, max_h: i32) -> Self {
        if max_w <= 0 || max_h <= 0 || self.w <= 0 || self.h <= 0 {
            return Self::new(0, 0, 0, 0);
        }
        let x0 = self.x.clamp(0, max_w);
        let y0 = self.y.clamp(0, max_h);
        let x1 = self.x.saturating_add(self.w).clamp(0, max_w);
        let y1 = self.y.saturating_add(self.h).clamp(0, max_h);
        Self::new(x0, y0, (x1 - x0).max(0), (y1 - y0).max(0))
    }
}

/// Extracted PE `DLGITEMTEMPLATE` / `DLGITEMTEMPLATEEX` control descriptor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompControlSpec {
    pub id: u32,
    pub class_name: &'static str,
    pub text: &'static str,
    pub style: u32,
    pub ex_style: u32,
    pub x: i16,
    pub y: i16,
    pub cx: i16,
    pub cy: i16,
}

/// Extracted PE `DLGTEMPLATE` / `DLGTEMPLATEEX` descriptor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompDialogSpec {
    pub res_id: u32,
    pub title: &'static str,
    pub font_name: &'static str,
    pub font_size: u16,
    pub style: u32,
    pub ex_style: u32,
    pub x: i16,
    pub y: i16,
    pub cx: i16,
    pub cy: i16,
    pub controls: &'static [RecompControlSpec],
}

/// Extracted PE `RT_MENU` item.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompMenuItem {
    pub id: u32,
    pub flags: u32,
    pub text: &'static str,
    pub children: &'static [RecompMenuItem],
}

/// Extracted PE `RT_ACCELERATOR` entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompAccel {
    pub virt: u16,
    pub key: u16,
    pub cmd: u16,
}

/// Live instantiated Win32 child `HWND` created in `DLGTEMPLATE` order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecompHwnd {
    pub hwnd: u32,
    pub control_id: u32,
    pub class_name: &'static str,
    pub text: String,
    pub style: u32,
    pub ex_style: u32,
    pub rect: PxRect,
    pub visible: bool,
    pub enabled: bool,
    pub checked: bool,
}

/// Win32 dialog/window tree instantiated from a `RecompDialogSpec`.
#[derive(Clone, Debug)]
pub struct RecompDialogTree {
    pub dialog_res_id: u32,
    pub root_hwnd: u32,
    pub title: String,
    pub client_size: PxRect,
    pub base_units: DialogBaseUnits,
    pub children: Vec<RecompHwnd>,
}

impl RecompDialogTree {
    /// Instantiates a dialog and all child `HWND`s in `DLGTEMPLATE` order.
    pub fn from_spec(spec: &RecompDialogSpec, base_hwnd: u32, base_units: DialogBaseUnits) -> Self {
        let client_size = base_units.map_rect(0, 0, spec.cx, spec.cy);
        let mut children = Vec::with_capacity(spec.controls.len());
        for (idx, ctrl) in spec.controls.iter().enumerate() {
            let visible = (ctrl.style & WS_VISIBLE) != 0;
            let enabled = (ctrl.style & WS_DISABLED) == 0;
            children.push(RecompHwnd {
                hwnd: base_hwnd.wrapping_add((idx as u32) + 1),
                control_id: ctrl.id,
                class_name: ctrl.class_name,
                text: ctrl.text.to_string(),
                style: ctrl.style,
                ex_style: ctrl.ex_style,
                rect: base_units.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy),
                visible,
                enabled,
                checked: false,
            });
        }
        Self {
            dialog_res_id: spec.res_id,
            root_hwnd: base_hwnd,
            title: spec.title.to_string(),
            client_size,
            base_units,
            children,
        }
    }

    pub fn find_control(&self, control_id: u32) -> Option<&RecompHwnd> {
        self.children.iter().find(|c| c.control_id == control_id)
    }

    pub fn find_control_mut(&mut self, control_id: u32) -> Option<&mut RecompHwnd> {
        self.children.iter_mut().find(|c| c.control_id == control_id)
    }

    /// Hit-tests client coordinates against visible, enabled controls in reverse z-order.
    pub fn hit_test(&self, px: i32, py: i32) -> Option<u32> {
        for child in self.children.iter().rev() {
            if child.visible && child.enabled && child.rect.contains(px, py) {
                return Some(child.control_id);
            }
        }
        None
    }
}

// ---------------------------------------------------------------------------
// PE metadata, Win32 constants, and resource IDs
// ---------------------------------------------------------------------------

pub const PE_MAGNIFY_FILE_NAME: &str = "magnify.exe";
pub const PE_MAGNIFY_DESCRIPTION: &str = "Microsoft Screen Magnifier";
pub const PE_SETHC_FILE_NAME: &str = "sethc.exe";
pub const PE_SETHC_DESCRIPTION: &str = "Accessibility Shortcut Keys";

pub const CLASS_MAG_UI: &str = "MagUIClass";
pub const CLASS_MAG_HOST: &str = "Screen Magnifier Window";
pub const CLASS_MAG_LENS: &str = "MagnifierLensWindow";
pub const CLASS_DIALOG: &str = "#32770";

// Win32 messages.
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_SYSKEYDOWN: u32 = 0x0104;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;

// Standard dialog button IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDYES: u32 = 6;
pub const IDNO: u32 = 7;
pub const IDC_STATIC: u32 = 0xFFFF;

// Dialog resource IDs.
pub const IDD_SETHC_STICKYKEYS: u32 = 101;
pub const IDD_MAG_TOOLBAR: u32 = 201;
pub const IDD_MAG_SETTINGS: u32 = 202;

// StickyKeys confirmation dialog control IDs (sethc.exe).
pub const IDC_SK_ICON: u32 = 1001;
pub const IDC_SK_HEADING: u32 = 1002;
pub const IDC_SK_BODY: u32 = 1003;
pub const IDC_SK_EASE_LINK: u32 = 1004;

// Magnifier toolbar control IDs (magnify.exe).
pub const IDC_MAG_ZOOM_OUT: u32 = 2001;
pub const IDC_MAG_ZOOM_LABEL: u32 = 2002;
pub const IDC_MAG_ZOOM_IN: u32 = 2003;
pub const IDC_MAG_VIEWS_BTN: u32 = 2004;
pub const IDC_MAG_OPTIONS_BTN: u32 = 2005;
pub const IDC_MAG_CLOSE_BTN: u32 = 2006;

// Magnifier settings dialog control IDs (magnify.exe).
pub const IDC_MAG_LEVEL_EDIT: u32 = 2101;
pub const IDC_MAG_FOLLOW_MOUSE: u32 = 2102;
pub const IDC_MAG_FOLLOW_FOCUS: u32 = 2103;
pub const IDC_MAG_FOLLOW_CARET: u32 = 2104;
pub const IDC_MAG_INVERT_COLORS: u32 = 2105;
pub const IDC_MAG_START_MINIMIZED: u32 = 2106;
pub const IDC_MAG_MODE_FULLSCREEN: u32 = 2107;
pub const IDC_MAG_MODE_LENS: u32 = 2108;
pub const IDC_MAG_MODE_DOCKED: u32 = 2109;
pub const IDC_MAG_DOCK_EDGE: u32 = 2110;
pub const IDC_MAG_HELP_BTN: u32 = 2111;

// Magnifier menu / accelerator command IDs.
pub const IDM_MAG_VIEW_FULLSCREEN: u32 = 40001;
pub const IDM_MAG_VIEW_LENS: u32 = 40002;
pub const IDM_MAG_VIEW_DOCKED: u32 = 40003;
pub const IDM_MAG_INVERT_COLORS: u32 = 40004;
pub const IDM_MAG_ZOOM_IN: u32 = 40005;
pub const IDM_MAG_ZOOM_OUT: u32 = 40006;
pub const IDM_MAG_OPTIONS: u32 = 40007;
pub const IDM_MAG_EXIT: u32 = 40008;

// Win32 window and control styles.
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_DISABLED: u32 = 0x0800_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_POPUP: u32 = 0x8000_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;
const DS_CENTER: u32 = 0x0000_0800;

const WS_EX_TOPMOST: u32 = 0x0000_0008;
const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;
const BS_GROUPBOX: u32 = 0x0000_0007;
const SS_ICON: u32 = 0x0000_0003;
const ES_NUMBER: u32 = 0x0000_2000;

const STYLE_DIALOG_MODAL: u32 =
    WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT | DS_CENTER;
const STYLE_DIALOG_TOOLBAR: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_SETFONT;
const STYLE_BUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON;
const STYLE_DEFBUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON;
const STYLE_CHECKBOX: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX;
const STYLE_RADIO: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON;
const STYLE_STATIC: u32 = WS_CHILD | WS_VISIBLE;
const STYLE_ICON: u32 = WS_CHILD | WS_VISIBLE | SS_ICON;
const STYLE_GROUPBOX: u32 = WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX;
const STYLE_EDIT_NUM: u32 = WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_NUMBER;

// Win32 menu flags.
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Win32 accelerator flags.
pub const FVIRTKEY: u16 = 0x0001;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Virtual key codes.
pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_SHIFT: u16 = 0x10;
pub const VK_CONTROL: u16 = 0x11;
pub const VK_MENU: u16 = 0x12;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_SPACE: u16 = 0x20;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_LWIN: u16 = 0x5B;
pub const VK_RWIN: u16 = 0x5C;
pub const VK_ADD: u16 = 0x6B;
pub const VK_SUBTRACT: u16 = 0x6D;
pub const VK_LSHIFT: u16 = 0xA0;
pub const VK_RSHIFT: u16 = 0xA1;
pub const VK_OEM_PLUS: u16 = 0xBB;
pub const VK_OEM_MINUS: u16 = 0xBD;
pub const VK_KEY_D: u16 = 0x44;
pub const VK_KEY_F: u16 = 0x46;
pub const VK_KEY_I: u16 = 0x49;
pub const VK_KEY_L: u16 = 0x4C;
pub const VK_KEY_N: u16 = 0x4E;
pub const VK_KEY_Y: u16 = 0x59;

// Authentic Win32 StickyKeys flags (winuser.h `SKF_*`).
pub const SKF_STICKYKEYSON: u32 = 0x0000_0001;
pub const SKF_AVAILABLE: u32 = 0x0000_0002;
pub const SKF_HOTKEYACTIVE: u32 = 0x0000_0004;
pub const SKF_CONFIRMHOTKEY: u32 = 0x0000_0008;
pub const SKF_HOTKEYSOUND: u32 = 0x0000_0010;
pub const SKF_INDICATOR: u32 = 0x0000_0020;
pub const SKF_AUDIBLEFEEDBACK: u32 = 0x0000_0040;
pub const SKF_TRISTATE: u32 = 0x0000_0080;
pub const SKF_TWOKEYSOFF: u32 = 0x0000_0100;

/// Default StickyKeys flag mask matching Windows desktop defaults.
pub const DEFAULT_STICKYKEYS_FLAGS: u32 = SKF_AVAILABLE
    | SKF_HOTKEYACTIVE
    | SKF_CONFIRMHOTKEY
    | SKF_HOTKEYSOUND
    | SKF_INDICATOR
    | SKF_AUDIBLEFEEDBACK
    | SKF_TRISTATE
    | SKF_TWOKEYSOFF;

/// Number of consecutive Shift taps required by `sethc.exe` to trigger StickyKeys.
pub const SHIFT_TRIGGER_COUNT: u32 = 5;
/// Maximum interval between consecutive Shift taps before the counter resets (10 seconds).
pub const SHIFT_TAP_WINDOW_MS: u64 = 10_000;

// Magnifier zoom bounds required by `magnify.exe` (100% to 400%).
pub const MAGNIFY_MIN_ZOOM_PERCENT: u32 = 100;
pub const MAGNIFY_MAX_ZOOM_PERCENT: u32 = 400;
pub const MAGNIFY_DEFAULT_ZOOM_PERCENT: u32 = 200;
pub const MAGNIFY_DEFAULT_STEP_PERCENT: u32 = 50;
pub const MAGNIFY_DEFAULT_LENS_WIDTH: u32 = 240;
pub const MAGNIFY_DEFAULT_LENS_HEIGHT: u32 = 160;
pub const MAGNIFY_DEFAULT_DOCK_THICKNESS: u32 = 140;

// ---------------------------------------------------------------------------
// Authentic PE dialog, menu, and accelerator tables
// ---------------------------------------------------------------------------

pub const DLG_STICKYKEYS_CONFIRM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SK_ICON,
        class_name: "Static",
        text: "",
        style: STYLE_ICON,
        ex_style: 0,
        x: 12,
        y: 12,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SK_HEADING,
        class_name: "Static",
        text: "Do you want to turn on Sticky Keys?",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 40,
        y: 12,
        cx: 214,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SK_BODY,
        class_name: "Static",
        text: "Sticky Keys lets you use the SHIFT, CTRL, ALT, or Windows Logo keys by pressing one key at a time. The keyboard shortcut to turn on Sticky Keys is to press the SHIFT key 5 times.",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 40,
        y: 30,
        cx: 214,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_SK_EASE_LINK,
        class_name: "SysLink",
        text: "Go to the Ease of Access Center to disable the keyboard shortcut",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 40,
        y: 68,
        cx: 214,
        cy: 14,
    },
    RecompControlSpec {
        id: IDYES,
        class_name: "Button",
        text: "&Yes",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 100,
        y: 92,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDNO,
        class_name: "Button",
        text: "&No",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 154,
        y: 92,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "Button",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 208,
        y: 92,
        cx: 48,
        cy: 14,
    },
];

/// Authentic `sethc.exe` StickyKeys confirmation `RecompDialogSpec`.
pub const DLG_STICKYKEYS_CONFIRM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETHC_STICKYKEYS,
    title: "Sticky Keys",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: WS_EX_TOPMOST,
    x: 0,
    y: 0,
    cx: 266,
    cy: 114,
    controls: DLG_STICKYKEYS_CONFIRM_CONTROLS,
};

pub const DLG_MAGNIFIER_TOOLBAR_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_MAG_ZOOM_OUT,
        class_name: "Button",
        text: "-",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 6,
        y: 6,
        cx: 18,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MAG_ZOOM_LABEL,
        class_name: "Static",
        text: "200%",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 28,
        y: 9,
        cx: 30,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_MAG_ZOOM_IN,
        class_name: "Button",
        text: "+",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 62,
        y: 6,
        cx: 18,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MAG_VIEWS_BTN,
        class_name: "Button",
        text: "Views",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 86,
        y: 6,
        cx: 42,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MAG_OPTIONS_BTN,
        class_name: "Button",
        text: "Options",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 132,
        y: 6,
        cx: 44,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MAG_CLOSE_BTN,
        class_name: "Button",
        text: "X",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 180,
        y: 6,
        cx: 18,
        cy: 16,
    },
];

/// Floating `magnify.exe` toolbar `RecompDialogSpec`.
pub const DLG_MAGNIFIER_TOOLBAR: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAG_TOOLBAR,
    title: "Magnifier",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_TOOLBAR,
    ex_style: WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
    x: 16,
    y: 16,
    cx: 204,
    cy: 28,
    controls: DLG_MAGNIFIER_TOOLBAR_CONTROLS,
};

pub const DLG_MAGNIFIER_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "Static",
        text: "Magnification level (100% - 400%):",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 12,
        cx: 128,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_MAG_LEVEL_EDIT,
        class_name: "Edit",
        text: "200",
        style: STYLE_EDIT_NUM,
        ex_style: WS_EX_CLIENTEDGE,
        x: 142,
        y: 10,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "Button",
        text: "View",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 30,
        cx: 176,
        cy: 46,
    },
    RecompControlSpec {
        id: IDC_MAG_MODE_FULLSCREEN,
        class_name: "Button",
        text: "&Full screen",
        style: STYLE_RADIO,
        ex_style: 0,
        x: 18,
        y: 42,
        cx: 54,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_MAG_MODE_LENS,
        class_name: "Button",
        text: "&Lens",
        style: STYLE_RADIO,
        ex_style: 0,
        x: 78,
        y: 42,
        cx: 42,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_MAG_MODE_DOCKED,
        class_name: "Button",
        text: "&Docked",
        style: STYLE_RADIO,
        ex_style: 0,
        x: 126,
        y: 42,
        cx: 50,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_MAG_DOCK_EDGE,
        class_name: "Button",
        text: "Dock edge: Top",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 18,
        y: 58,
        cx: 96,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "Button",
        text: "Tracking",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 80,
        cx: 176,
        cy: 52,
    },
    RecompControlSpec {
        id: IDC_MAG_FOLLOW_MOUSE,
        class_name: "Button",
        text: "Follow &mouse cursor",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 18,
        y: 92,
        cx: 150,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_MAG_FOLLOW_FOCUS,
        class_name: "Button",
        text: "Follow &keyboard focus",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 18,
        y: 105,
        cx: 150,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_MAG_FOLLOW_CARET,
        class_name: "Button",
        text: "Follow text &editing",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 18,
        y: 118,
        cx: 150,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_MAG_INVERT_COLORS,
        class_name: "Button",
        text: "Turn on color &inversion",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 10,
        y: 138,
        cx: 150,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_MAG_START_MINIMIZED,
        class_name: "Button",
        text: "Start &minimized",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 10,
        y: 152,
        cx: 150,
        cy: 11,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "Button",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 24,
        y: 170,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "Button",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 78,
        y: 170,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_MAG_HELP_BTN,
        class_name: "Button",
        text: "&Help",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 132,
        y: 170,
        cx: 48,
        cy: 14,
    },
];

/// Magnifier Settings `RecompDialogSpec` (`magnify.exe`).
pub const DLG_MAGNIFIER_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAG_SETTINGS,
    title: "Magnifier Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: WS_EX_TOPMOST,
    x: 0,
    y: 0,
    cx: 196,
    cy: 192,
    controls: DLG_MAGNIFIER_SETTINGS_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_STICKYKEYS_CONFIRM,
    &DLG_MAGNIFIER_TOOLBAR,
    &DLG_MAGNIFIER_SETTINGS,
];

pub fn dialog_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

pub const MENU_MAGNIFIER_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_MAG_VIEW_FULLSCREEN,
        flags: MF_STRING,
        text: "&Full screen\tCtrl+Alt+F",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_MAG_VIEW_LENS,
        flags: MF_STRING,
        text: "&Lens\tCtrl+Alt+L",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_MAG_VIEW_DOCKED,
        flags: MF_STRING,
        text: "&Docked\tCtrl+Alt+D",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_MAG_INVERT_COLORS,
        flags: MF_STRING,
        text: "&Invert colors\tCtrl+Alt+I",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_MAG_OPTIONS,
        flags: MF_STRING,
        text: "&Options...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_MAG_EXIT,
        flags: MF_STRING,
        text: "E&xit\tWin+Esc",
        children: &[],
    },
];

pub const MENU_MAGNIFIER_VIEWS: RecompMenuItem = RecompMenuItem {
    id: 0,
    flags: MF_POPUP,
    text: "Views",
    children: MENU_MAGNIFIER_VIEW_ITEMS,
};

pub const ACCEL_MAGNIFIER: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FALT,
        key: VK_KEY_F,
        cmd: IDM_MAG_VIEW_FULLSCREEN as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FALT,
        key: VK_KEY_L,
        cmd: IDM_MAG_VIEW_LENS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FALT,
        key: VK_KEY_D,
        cmd: IDM_MAG_VIEW_DOCKED as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FALT,
        key: VK_KEY_I,
        cmd: IDM_MAG_INVERT_COLORS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FALT,
        key: VK_OEM_PLUS,
        cmd: IDM_MAG_ZOOM_IN as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FALT,
        key: VK_OEM_MINUS,
        cmd: IDM_MAG_ZOOM_OUT as u16,
    },
];

// ---------------------------------------------------------------------------
// `magnify_rgba32` pixel zoomer
// ---------------------------------------------------------------------------

/// Presentation mode for `magnify.exe`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MagnifierMode {
    FullScreen,
    Lens,
    Docked,
}

/// Edge where the docked magnifier viewport is anchored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DockEdge {
    Top,
    Bottom,
    Left,
    Right,
}

impl DockEdge {
    pub const fn next(self) -> Self {
        match self {
            Self::Top => Self::Bottom,
            Self::Bottom => Self::Left,
            Self::Left => Self::Right,
            Self::Right => Self::Top,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Top => "Dock edge: Top",
            Self::Bottom => "Dock edge: Bottom",
            Self::Left => "Dock edge: Left",
            Self::Right => "Dock edge: Right",
        }
    }
}

/// Resampling filter used by `magnify_rgba32`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MagnifyFilter {
    Nearest,
    Bilinear,
}

/// Parameters controlling `magnify_rgba32`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MagnifyParams {
    /// Zoom percentage clamped to `100..=400`.
    pub zoom_percent: u32,
    pub mode: MagnifierMode,
    pub dock_edge: DockEdge,
    /// Height (for Top/Bottom) or width (for Left/Right) in pixels of the docked band.
    pub dock_thickness: u32,
    /// Width of the floating lens in pixels.
    pub lens_width: u32,
    /// Height of the floating lens in pixels.
    pub lens_height: u32,
    /// Focal point in source image coordinates (cursor, keyboard focus, or caret).
    pub focus_x: i32,
    pub focus_y: i32,
    /// Invert RGB channels (`255 - c`) while keeping alpha untouched.
    pub invert_colors: bool,
    pub filter: MagnifyFilter,
    /// Optional 1px frame drawn around the lens or along the docked divider.
    pub border_rgba: Option<[u8; 4]>,
}

impl Default for MagnifyParams {
    fn default() -> Self {
        Self {
            zoom_percent: MAGNIFY_DEFAULT_ZOOM_PERCENT,
            mode: MagnifierMode::FullScreen,
            dock_edge: DockEdge::Top,
            dock_thickness: MAGNIFY_DEFAULT_DOCK_THICKNESS,
            lens_width: MAGNIFY_DEFAULT_LENS_WIDTH,
            lens_height: MAGNIFY_DEFAULT_LENS_HEIGHT,
            focus_x: 0,
            focus_y: 0,
            invert_colors: false,
            filter: MagnifyFilter::Nearest,
            border_rgba: Some([0x28, 0x28, 0x28, 0xFF]),
        }
    }
}

/// Errors returned by `magnify_rgba32` on invalid input dimensions or buffers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MagnifyError {
    ZeroDimension,
    SourceBufferTooSmall { expected: usize, actual: usize },
    DestBufferTooSmall { expected: usize, actual: usize },
}

impl fmt::Display for MagnifyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ZeroDimension => write!(f, "source and destination dimensions must be non-zero"),
            Self::SourceBufferTooSmall { expected, actual } => {
                write!(f, "source RGBA32 buffer too small: need {expected}, got {actual}")
            }
            Self::DestBufferTooSmall { expected, actual } => {
                write!(f, "destination RGBA32 buffer too small: need {expected}, got {actual}")
            }
        }
    }
}

/// Clamps any requested zoom percentage to the authentic 100% to 400% range.
pub const fn clamp_zoom_percent(zoom_percent: u32) -> u32 {
    if zoom_percent < MAGNIFY_MIN_ZOOM_PERCENT {
        MAGNIFY_MIN_ZOOM_PERCENT
    } else if zoom_percent > MAGNIFY_MAX_ZOOM_PERCENT {
        MAGNIFY_MAX_ZOOM_PERCENT
    } else {
        zoom_percent
    }
}

#[inline]
fn read_rgba32(buf: &[u8], w: usize, x: usize, y: usize) -> [u8; 4] {
    let idx = (y * w + x) * 4;
    [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
}

#[inline]
fn write_rgba32(buf: &mut [u8], w: usize, x: usize, y: usize, px: [u8; 4]) {
    let idx = (y * w + x) * 4;
    buf[idx] = px[0];
    buf[idx + 1] = px[1];
    buf[idx + 2] = px[2];
    buf[idx + 3] = px[3];
}

#[inline]
fn maybe_invert(px: [u8; 4], invert: bool) -> [u8; 4] {
    if invert {
        [255 - px[0], 255 - px[1], 255 - px[2], px[3]]
    } else {
        px
    }
}

/// Inverts RGB channels inside `rect` in place, preserving alpha.
pub fn invert_rgba32_rect(buf: &mut [u8], width: u32, height: u32, rect: PxRect) {
    if width == 0 || height == 0 {
        return;
    }
    let w = width as usize;
    let h = height as usize;
    if buf.len() < w.saturating_mul(h).saturating_mul(4) {
        return;
    }
    let clamped = rect.clamp_to_bounds(width as i32, height as i32);
    for y in clamped.y..(clamped.y + clamped.h) {
        for x in clamped.x..(clamped.x + clamped.w) {
            let idx = (y as usize * w + x as usize) * 4;
            buf[idx] = 255 - buf[idx];
            buf[idx + 1] = 255 - buf[idx + 1];
            buf[idx + 2] = 255 - buf[idx + 2];
        }
    }
}

/// Computes the destination rectangle where magnified pixels are placed.
pub fn compute_magnified_dest_rect(dst_w: u32, dst_h: u32, params: &MagnifyParams) -> PxRect {
    let dw = dst_w as i32;
    let dh = dst_h as i32;
    match params.mode {
        MagnifierMode::FullScreen => PxRect::new(0, 0, dw, dh),
        MagnifierMode::Lens => {
            let lw = (params.lens_width.max(1) as i32).min(dw);
            let lh = (params.lens_height.max(1) as i32).min(dh);
            let x = (params.focus_x - lw / 2).clamp(0, dw - lw);
            let y = (params.focus_y - lh / 2).clamp(0, dh - lh);
            PxRect::new(x, y, lw, lh)
        }
        MagnifierMode::Docked => {
            let thick = params.dock_thickness.max(1) as i32;
            match params.dock_edge {
                DockEdge::Top => PxRect::new(0, 0, dw, thick.min(dh)),
                DockEdge::Bottom => {
                    let h = thick.min(dh);
                    PxRect::new(0, dh - h, dw, h)
                }
                DockEdge::Left => PxRect::new(0, 0, thick.min(dw), dh),
                DockEdge::Right => {
                    let w = thick.min(dw);
                    PxRect::new(dw - w, 0, w, dh)
                }
            }
        }
    }
}

/// Copies the unmagnified source into destination (1:1 for overlapping region).
fn blit_base_rgba32(
    src: &[u8],
    src_w: usize,
    src_h: usize,
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
) {
    let copy_w = src_w.min(dst_w);
    let copy_h = src_h.min(dst_h);
    if src_w == dst_w && src_h == dst_h {
        let byte_len = dst_w * dst_h * 4;
        dst[..byte_len].copy_from_slice(&src[..byte_len]);
        return;
    }
    for byte in &mut dst[..dst_w * dst_h * 4] {
        *byte = 0;
    }
    for y in 0..copy_h {
        let src_row = y * src_w * 4;
        let dst_row = y * dst_w * 4;
        let row_bytes = copy_w * 4;
        dst[dst_row..dst_row + row_bytes].copy_from_slice(&src[src_row..src_row + row_bytes]);
    }
}

fn draw_rect_border_rgba32(
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    rect: PxRect,
    color: [u8; 4],
) {
    let r = rect.clamp_to_bounds(dst_w as i32, dst_h as i32);
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x as usize;
    let y0 = r.y as usize;
    let x1 = (r.x + r.w - 1) as usize;
    let y1 = (r.y + r.h - 1) as usize;
    for x in x0..=x1 {
        write_rgba32(dst, dst_w, x, y0, color);
        write_rgba32(dst, dst_w, x, y1, color);
    }
    for y in y0..=y1 {
        write_rgba32(dst, dst_w, x0, y, color);
        write_rgba32(dst, dst_w, x1, y, color);
    }
}

fn draw_dock_divider_rgba32(
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    rect: PxRect,
    edge: DockEdge,
    color: [u8; 4],
) {
    let r = rect.clamp_to_bounds(dst_w as i32, dst_h as i32);
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    match edge {
        DockEdge::Top => {
            let y = (r.y + r.h - 1) as usize;
            for x in (r.x as usize)..((r.x + r.w) as usize) {
                write_rgba32(dst, dst_w, x, y, color);
            }
        }
        DockEdge::Bottom => {
            let y = r.y as usize;
            for x in (r.x as usize)..((r.x + r.w) as usize) {
                write_rgba32(dst, dst_w, x, y, color);
            }
        }
        DockEdge::Left => {
            let x = (r.x + r.w - 1) as usize;
            for y in (r.y as usize)..((r.y + r.h) as usize) {
                write_rgba32(dst, dst_w, x, y, color);
            }
        }
        DockEdge::Right => {
            let x = r.x as usize;
            for y in (r.y as usize)..((r.y + r.h) as usize) {
                write_rgba32(dst, dst_w, x, y, color);
            }
        }
    }
}

/// Magnifies an RGBA32 framebuffer according to `params` (100% to 400% zoom,
/// FullScreen / Lens / Docked modes, optional RGB color inversion).
///
/// Returns the destination `PxRect` into which the magnified pixels were drawn.
pub fn magnify_rgba32(
    src: &[u8],
    src_w: u32,
    src_h: u32,
    dst: &mut [u8],
    dst_w: u32,
    dst_h: u32,
    params: &MagnifyParams,
) -> Result<PxRect, MagnifyError> {
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
        return Err(MagnifyError::ZeroDimension);
    }
    let sw = src_w as usize;
    let sh = src_h as usize;
    let dw = dst_w as usize;
    let dh = dst_h as usize;

    let expected_src = sw
        .checked_mul(sh)
        .and_then(|v| v.checked_mul(4))
        .ok_or(MagnifyError::ZeroDimension)?;
    let expected_dst = dw
        .checked_mul(dh)
        .and_then(|v| v.checked_mul(4))
        .ok_or(MagnifyError::ZeroDimension)?;

    if src.len() < expected_src {
        return Err(MagnifyError::SourceBufferTooSmall {
            expected: expected_src,
            actual: src.len(),
        });
    }
    if dst.len() < expected_dst {
        return Err(MagnifyError::DestBufferTooSmall {
            expected: expected_dst,
            actual: dst.len(),
        });
    }

    if params.mode != MagnifierMode::FullScreen {
        blit_base_rgba32(src, sw, sh, dst, dw, dh);
    }

    let zoom = clamp_zoom_percent(params.zoom_percent) as f64 / 100.0;
    let dest_rect = compute_magnified_dest_rect(dst_w, dst_h, params);

    // Source span visible inside `dest_rect` at the clamped zoom level.
    let src_span_w = (dest_rect.w as f64 / zoom).clamp(1.0, src_w as f64);
    let src_span_h = (dest_rect.h as f64 / zoom).clamp(1.0, src_h as f64);

    let focus_x = params.focus_x.clamp(0, (src_w - 1) as i32) as f64;
    let focus_y = params.focus_y.clamp(0, (src_h - 1) as i32) as f64;

    let max_origin_x = (src_w as f64 - src_span_w).max(0.0);
    let max_origin_y = (src_h as f64 - src_span_h).max(0.0);

    let origin_x = (focus_x - src_span_w * 0.5).clamp(0.0, max_origin_x);
    let origin_y = (focus_y - src_span_h * 0.5).clamp(0.0, max_origin_y);

    let max_sx = (sw - 1) as i64;
    let max_sy = (sh - 1) as i64;

    for local_y in 0..dest_rect.h {
        let dy = (dest_rect.y + local_y) as usize;
        let sy_f = origin_y + (local_y as f64) / zoom;

        for local_x in 0..dest_rect.w {
            let dx = (dest_rect.x + local_x) as usize;
            let sx_f = origin_x + (local_x as f64) / zoom;

            let sampled = match params.filter {
                MagnifyFilter::Nearest => {
                    let sx = (sx_f.floor() as i64).clamp(0, max_sx) as usize;
                    let sy = (sy_f.floor() as i64).clamp(0, max_sy) as usize;
                    read_rgba32(src, sw, sx, sy)
                }
                MagnifyFilter::Bilinear => {
                    let x0 = (sx_f.floor() as i64).clamp(0, max_sx) as usize;
                    let y0 = (sy_f.floor() as i64).clamp(0, max_sy) as usize;
                    let x1 = (x0 + 1).min(sw - 1);
                    let y1 = (y0 + 1).min(sh - 1);
                    let fx = (sx_f - (x0 as f64)).clamp(0.0, 1.0);
                    let fy = (sy_f - (y0 as f64)).clamp(0.0, 1.0);

                    let c00 = read_rgba32(src, sw, x0, y0);
                    let c10 = read_rgba32(src, sw, x1, y0);
                    let c01 = read_rgba32(src, sw, x0, y1);
                    let c11 = read_rgba32(src, sw, x1, y1);

                    let w00 = (1.0 - fx) * (1.0 - fy);
                    let w10 = fx * (1.0 - fy);
                    let w01 = (1.0 - fx) * fy;
                    let w11 = fx * fy;

                    let mut out = [0u8; 4];
                    for ch in 0..4 {
                        let val = c00[ch] as f64 * w00
                            + c10[ch] as f64 * w10
                            + c01[ch] as f64 * w01
                            + c11[ch] as f64 * w11;
                        out[ch] = val.round().clamp(0.0, 255.0) as u8;
                    }
                    out
                }
            };

            write_rgba32(dst, dw, dx, dy, maybe_invert(sampled, params.invert_colors));
        }
    }

    if let Some(border) = params.border_rgba {
        match params.mode {
            MagnifierMode::Lens => draw_rect_border_rgba32(dst, dw, dh, dest_rect, border),
            MagnifierMode::Docked => {
                draw_dock_divider_rgba32(dst, dw, dh, dest_rect, params.dock_edge, border)
            }
            MagnifierMode::FullScreen => {}
        }
    }

    Ok(dest_rect)
}

// ---------------------------------------------------------------------------
// `StickyKeysDialog` (`RecompDialogSpec`) and `sethc.exe` state machine
// ---------------------------------------------------------------------------

/// Result returned when user input is dispatched to `StickyKeysDialog`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StickyKeysDialogAction {
    None,
    EnableStickyKeys,
    Decline,
    OpenEaseOfAccessSettings,
    Dismissed,
}

const STICKY_TAB_ORDER: &[u32] = &[IDYES, IDNO, IDCANCEL, IDC_SK_EASE_LINK];

/// Interactive `sethc.exe` StickyKeys confirmation dialog backed by `RecompDialogSpec`.
#[derive(Clone, Debug)]
pub struct StickyKeysDialog {
    pub tree: RecompDialogTree,
    pub open: bool,
    pub focused_control_id: u32,
    pub pressed_control_id: Option<u32>,
    pub last_action: StickyKeysDialogAction,
}

impl Default for StickyKeysDialog {
    fn default() -> Self {
        Self::new()
    }
}

impl StickyKeysDialog {
    /// Static PE dialog template for `sethc.exe` StickyKeys confirmation.
    pub const SPEC: RecompDialogSpec = DLG_STICKYKEYS_CONFIRM;

    pub fn new() -> Self {
        let tree = RecompDialogTree::from_spec(&Self::SPEC, 0x0053_0000, DialogBaseUnits::SEGOE_UI_9);
        Self {
            tree,
            open: false,
            focused_control_id: IDYES,
            pressed_control_id: None,
            last_action: StickyKeysDialogAction::None,
        }
    }

    pub fn spec(&self) -> &'static RecompDialogSpec {
        &DLG_STICKYKEYS_CONFIRM
    }

    pub fn tree(&self) -> &RecompDialogTree {
        &self.tree
    }

    pub fn open_dialog(&mut self) {
        self.open = true;
        self.focused_control_id = IDYES;
        self.pressed_control_id = None;
        self.last_action = StickyKeysDialogAction::None;
    }

    pub fn close_dialog(&mut self) {
        self.open = false;
        self.pressed_control_id = None;
    }

    fn cycle_focus(&mut self, forward: bool) {
        let idx = STICKY_TAB_ORDER
            .iter()
            .position(|&id| id == self.focused_control_id)
            .unwrap_or(0);
        let next = if forward {
            (idx + 1) % STICKY_TAB_ORDER.len()
        } else {
            (idx + STICKY_TAB_ORDER.len() - 1) % STICKY_TAB_ORDER.len()
        };
        self.focused_control_id = STICKY_TAB_ORDER[next];
    }

    fn activate_control(&mut self, control_id: u32) -> StickyKeysDialogAction {
        let action = match control_id {
            IDYES => {
                self.close_dialog();
                StickyKeysDialogAction::EnableStickyKeys
            }
            IDNO => {
                self.close_dialog();
                StickyKeysDialogAction::Decline
            }
            IDCANCEL => {
                self.close_dialog();
                StickyKeysDialogAction::Dismissed
            }
            IDC_SK_EASE_LINK => {
                self.close_dialog();
                StickyKeysDialogAction::OpenEaseOfAccessSettings
            }
            _ => StickyKeysDialogAction::None,
        };
        self.last_action = action;
        action
    }

    /// Dispatches a Win32 message (`WM_COMMAND`, `WM_KEYDOWN`, `WM_LBUTTONDOWN`,
    /// `WM_LBUTTONUP`, `WM_CLOSE`) to the StickyKeys dialog.
    pub fn handle_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> StickyKeysDialogAction {
        if !self.open {
            return StickyKeysDialogAction::None;
        }
        match msg {
            WM_CLOSE => {
                self.close_dialog();
                self.last_action = StickyKeysDialogAction::Dismissed;
                StickyKeysDialogAction::Dismissed
            }
            WM_COMMAND => {
                let control_id = wparam & 0xFFFF;
                self.activate_control(control_id)
            }
            WM_KEYDOWN => {
                let vk = (wparam & 0xFFFF) as u16;
                let shift_held = (lparam & 1) != 0;
                match vk {
                    VK_ESCAPE => {
                        self.close_dialog();
                        self.last_action = StickyKeysDialogAction::Dismissed;
                        StickyKeysDialogAction::Dismissed
                    }
                    VK_RETURN | VK_SPACE => self.activate_control(self.focused_control_id),
                    VK_KEY_Y => self.activate_control(IDYES),
                    VK_KEY_N => self.activate_control(IDNO),
                    VK_TAB => {
                        self.cycle_focus(!shift_held);
                        StickyKeysDialogAction::None
                    }
                    VK_RIGHT | VK_DOWN => {
                        self.cycle_focus(true);
                        StickyKeysDialogAction::None
                    }
                    VK_LEFT | VK_UP => {
                        self.cycle_focus(false);
                        StickyKeysDialogAction::None
                    }
                    _ => StickyKeysDialogAction::None,
                }
            }
            WM_LBUTTONDOWN => {
                let px = (lparam & 0xFFFF) as i16 as i32;
                let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                if let Some(id) = self.tree.hit_test(px, py) {
                    if STICKY_TAB_ORDER.contains(&id) {
                        self.focused_control_id = id;
                        self.pressed_control_id = Some(id);
                    }
                }
                StickyKeysDialogAction::None
            }
            WM_LBUTTONUP => {
                let px = (lparam & 0xFFFF) as i16 as i32;
                let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                let pressed = self.pressed_control_id.take();
                if let Some(id) = pressed {
                    if self.tree.hit_test(px, py) == Some(id) {
                        return self.activate_control(id);
                    }
                }
                StickyKeysDialogAction::None
            }
            _ => StickyKeysDialogAction::None,
        }
    }

    /// Renders the StickyKeys confirmation dialog into an RGBA32 framebuffer at `(origin_x, origin_y)`.
    pub fn render_rgba32(
        &self,
        dst: &mut [u8],
        dst_w: u32,
        dst_h: u32,
        origin_x: i32,
        origin_y: i32,
    ) {
        if !self.open || dst_w == 0 || dst_h == 0 {
            return;
        }
        let dw = dst_w as usize;
        let dh = dst_h as usize;
        if dst.len() < dw.saturating_mul(dh).saturating_mul(4) {
            return;
        }

        let title_bar_h = 26;
        let dlg_w = self.tree.client_size.w;
        let dlg_h = self.tree.client_size.h + title_bar_h;
        let frame_rect = PxRect::new(origin_x, origin_y, dlg_w, dlg_h);

        // Dialog window background (#F0F0F0) and title bar (#DCE6F4).
        fill_rect_rgba32(dst, dw, dh, frame_rect, [0xF0, 0xF0, 0xF0, 0xFF]);
        let title_rect = PxRect::new(origin_x, origin_y, dlg_w, title_bar_h);
        fill_rect_rgba32(dst, dw, dh, title_rect, [0xDC, 0xE6, 0xF4, 0xFF]);
        draw_rect_border_rgba32(dst, dw, dh, frame_rect, [0x4A, 0x67, 0x8C, 0xFF]);

        // Footer strip behind Yes / No / Cancel buttons.
        let footer_y = origin_y + title_bar_h + self.tree.client_size.h - 42;
        let footer_rect = PxRect::new(origin_x + 1, footer_y, dlg_w - 2, 41);
        fill_rect_rgba32(dst, dw, dh, footer_rect, [0xE4, 0xE4, 0xE4, 0xFF]);

        for child in &self.tree.children {
            if !child.visible {
                continue;
            }
            let r = PxRect::new(
                origin_x + child.rect.x,
                origin_y + title_bar_h + child.rect.y,
                child.rect.w,
                child.rect.h,
            );
            match child.class_name {
                "Button" => {
                    let focused = child.control_id == self.focused_control_id;
                    let pressed = self.pressed_control_id == Some(child.control_id);
                    let fill = if pressed {
                        [0xCC, 0xE4, 0xF7, 0xFF]
                    } else {
                        [0xE1, 0xE1, 0xE1, 0xFF]
                    };
                    let border = if focused {
                        [0x00, 0x78, 0xD7, 0xFF]
                    } else {
                        [0xAD, 0xAD, 0xAD, 0xFF]
                    };
                    fill_rect_rgba32(dst, dw, dh, r, fill);
                    draw_rect_border_rgba32(dst, dw, dh, r, border);
                }
                "SysLink" => {
                    // Blue link underline cue.
                    let underline = PxRect::new(r.x, r.y + r.h - 2, r.w.min(180), 1);
                    fill_rect_rgba32(dst, dw, dh, underline, [0x00, 0x66, 0xCC, 0xFF]);
                }
                "Static" if child.control_id == IDC_SK_ICON => {
                    // Blue accessibility shield/key badge.
                    fill_rect_rgba32(dst, dw, dh, r, [0x00, 0x66, 0xCC, 0xFF]);
                    draw_rect_border_rgba32(dst, dw, dh, r, [0x00, 0x3F, 0x80, 0xFF]);
                }
                _ => {}
            }
        }
    }
}

fn fill_rect_rgba32(dst: &mut [u8], dst_w: usize, dst_h: usize, rect: PxRect, color: [u8; 4]) {
    let r = rect.clamp_to_bounds(dst_w as i32, dst_h as i32);
    for y in r.y..(r.y + r.h) {
        for x in r.x..(r.x + r.w) {
            write_rgba32(dst, dst_w, x as usize, y as usize, color);
        }
    }
}

/// StickyKeys modifier key identity.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StickyModifier {
    Shift,
    Control,
    Alt,
    Win,
}

/// Per-modifier latch state when StickyKeys is enabled.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModifierLatchState {
    Off,
    Latched,
    Locked,
}

/// Audible / shell events emitted by `SethcStateMachine`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SethcEvent {
    PromptOpened,
    StickyKeysEnabled,
    StickyKeysDisabled,
    OpenEaseOfAccess,
    PlayTone { freq_hz: u32, duration_ms: u32 },
}

/// Interactive `sethc.exe` 5x Shift detector and StickyKeys modifier state machine.
#[derive(Clone, Debug)]
pub struct SethcStateMachine {
    pub flags: u32,
    pub dialog: StickyKeysDialog,
    pub shift_tap_count: u32,
    pub last_shift_tap_ms: Option<u64>,
    pub shift_state: ModifierLatchState,
    pub ctrl_state: ModifierLatchState,
    pub alt_state: ModifierLatchState,
    pub win_state: ModifierLatchState,
    shift_down: bool,
    ctrl_down: bool,
    alt_down: bool,
    win_down: bool,
    pub events: Vec<SethcEvent>,
}

impl Default for SethcStateMachine {
    fn default() -> Self {
        Self::new()
    }
}

impl SethcStateMachine {
    pub fn new() -> Self {
        Self {
            flags: DEFAULT_STICKYKEYS_FLAGS,
            dialog: StickyKeysDialog::new(),
            shift_tap_count: 0,
            last_shift_tap_ms: None,
            shift_state: ModifierLatchState::Off,
            ctrl_state: ModifierLatchState::Off,
            alt_state: ModifierLatchState::Off,
            win_state: ModifierLatchState::Off,
            shift_down: false,
            ctrl_down: false,
            alt_down: false,
            win_down: false,
            events: Vec::new(),
        }
    }

    pub fn is_sticky_keys_on(&self) -> bool {
        (self.flags & SKF_STICKYKEYSON) != 0
    }

    pub fn set_sticky_keys_on(&mut self, enabled: bool) {
        if enabled {
            self.flags |= SKF_STICKYKEYSON;
            self.events.push(SethcEvent::StickyKeysEnabled);
            if (self.flags & SKF_HOTKEYSOUND) != 0 {
                self.events.push(SethcEvent::PlayTone {
                    freq_hz: 880,
                    duration_ms: 80,
                });
            }
        } else {
            self.flags &= !SKF_STICKYKEYSON;
            self.clear_all_latches();
            self.events.push(SethcEvent::StickyKeysDisabled);
            if (self.flags & SKF_HOTKEYSOUND) != 0 {
                self.events.push(SethcEvent::PlayTone {
                    freq_hz: 440,
                    duration_ms: 80,
                });
            }
        }
    }

    pub fn clear_all_latches(&mut self) {
        self.shift_state = ModifierLatchState::Off;
        self.ctrl_state = ModifierLatchState::Off;
        self.alt_state = ModifierLatchState::Off;
        self.win_state = ModifierLatchState::Off;
    }

    pub fn drain_events(&mut self) -> Vec<SethcEvent> {
        std::mem::take(&mut self.events)
    }

    /// Returns a 4-bit mask representing active modifier quadrants in the tray indicator:
    /// bit 0 = Shift, bit 1 = Ctrl, bit 2 = Alt, bit 3 = Win.
    pub fn tray_indicator_mask(&self) -> u8 {
        if !self.is_sticky_keys_on() || (self.flags & SKF_INDICATOR) == 0 {
            return 0;
        }
        let mut mask = 0u8;
        if self.shift_state != ModifierLatchState::Off {
            mask |= 1 << 0;
        }
        if self.ctrl_state != ModifierLatchState::Off {
            mask |= 1 << 1;
        }
        if self.alt_state != ModifierLatchState::Off {
            mask |= 1 << 2;
        }
        if self.win_state != ModifierLatchState::Off {
            mask |= 1 << 3;
        }
        mask
    }

    fn is_shift_vk(vk: u16) -> bool {
        matches!(vk, VK_SHIFT | VK_LSHIFT | VK_RSHIFT)
    }

    fn modifier_for_vk(vk: u16) -> Option<StickyModifier> {
        match vk {
            VK_SHIFT | VK_LSHIFT | VK_RSHIFT => Some(StickyModifier::Shift),
            VK_CONTROL => Some(StickyModifier::Control),
            VK_MENU => Some(StickyModifier::Alt),
            VK_LWIN | VK_RWIN => Some(StickyModifier::Win),
            _ => None,
        }
    }

    fn count_held_modifiers(&self) -> u32 {
        (self.shift_down as u32)
            + (self.ctrl_down as u32)
            + (self.alt_down as u32)
            + (self.win_down as u32)
    }

    fn set_modifier_held(&mut self, modifier: StickyModifier, down: bool) {
        match modifier {
            StickyModifier::Shift => self.shift_down = down,
            StickyModifier::Control => self.ctrl_down = down,
            StickyModifier::Alt => self.alt_down = down,
            StickyModifier::Win => self.win_down = down,
        }
    }

    fn advance_modifier_latch(&mut self, modifier: StickyModifier) {
        let tristate = (self.flags & SKF_TRISTATE) != 0;
        let slot = match modifier {
            StickyModifier::Shift => &mut self.shift_state,
            StickyModifier::Control => &mut self.ctrl_state,
            StickyModifier::Alt => &mut self.alt_state,
            StickyModifier::Win => &mut self.win_state,
        };
        let next = match *slot {
            ModifierLatchState::Off => ModifierLatchState::Latched,
            ModifierLatchState::Latched => {
                if tristate {
                    ModifierLatchState::Locked
                } else {
                    ModifierLatchState::Off
                }
            }
            ModifierLatchState::Locked => ModifierLatchState::Off,
        };
        *slot = next;

        if (self.flags & SKF_AUDIBLEFEEDBACK) != 0 {
            let freq_hz = match next {
                ModifierLatchState::Latched => 1046,
                ModifierLatchState::Locked => 1318,
                ModifierLatchState::Off => 523,
            };
            self.events.push(SethcEvent::PlayTone {
                freq_hz,
                duration_ms: 45,
            });
        }
    }

    fn consume_latched_modifiers(&mut self) {
        if self.shift_state == ModifierLatchState::Latched {
            self.shift_state = ModifierLatchState::Off;
        }
        if self.ctrl_state == ModifierLatchState::Latched {
            self.ctrl_state = ModifierLatchState::Off;
        }
        if self.alt_state == ModifierLatchState::Latched {
            self.alt_state = ModifierLatchState::Off;
        }
        if self.win_state == ModifierLatchState::Latched {
            self.win_state = ModifierLatchState::Off;
        }
    }

    /// Processes a keyboard down event at `timestamp_ms`.
    pub fn on_key_down(&mut self, vk: u16, timestamp_ms: u64, is_repeat: bool) {
        if self.dialog.open {
            let lparam = if self.shift_down { 1 } else { 0 };
            let action = self.dialog.handle_message(WM_KEYDOWN, vk as u32, lparam);
            self.apply_dialog_action(action);
            return;
        }

        if let Some(modifier) = Self::modifier_for_vk(vk) {
            self.set_modifier_held(modifier, true);
            if self.is_sticky_keys_on()
                && (self.flags & SKF_TWOKEYSOFF) != 0
                && self.count_held_modifiers() >= 2
            {
                self.set_sticky_keys_on(false);
                self.shift_tap_count = 0;
                self.last_shift_tap_ms = None;
                return;
            }
        } else {
            // Intervening non-Shift key breaks the 5x Shift sequence.
            self.shift_tap_count = 0;
            self.last_shift_tap_ms = None;

            if self.is_sticky_keys_on() {
                if (self.flags & SKF_TWOKEYSOFF) != 0 && self.count_held_modifiers() >= 1 {
                    self.set_sticky_keys_on(false);
                    return;
                }
                self.consume_latched_modifiers();
            }
            return;
        }

        // Only distinct Shift presses (non-repeat) advance the 5x Shift counter.
        if !Self::is_shift_vk(vk) {
            self.shift_tap_count = 0;
            self.last_shift_tap_ms = None;
            return;
        }
        if is_repeat {
            return;
        }

        if (self.flags & SKF_HOTKEYACTIVE) == 0 {
            return;
        }

        if let Some(prev_ms) = self.last_shift_tap_ms {
            if timestamp_ms.saturating_sub(prev_ms) > SHIFT_TAP_WINDOW_MS {
                self.shift_tap_count = 0;
            }
        }
        self.last_shift_tap_ms = Some(timestamp_ms);
        self.shift_tap_count += 1;

        if self.shift_tap_count >= SHIFT_TRIGGER_COUNT {
            self.shift_tap_count = 0;
            self.last_shift_tap_ms = None;
            if self.is_sticky_keys_on() {
                self.set_sticky_keys_on(false);
            } else if (self.flags & SKF_CONFIRMHOTKEY) != 0 {
                self.dialog.open_dialog();
                self.events.push(SethcEvent::PromptOpened);
                if (self.flags & SKF_HOTKEYSOUND) != 0 {
                    self.events.push(SethcEvent::PlayTone {
                        freq_hz: 784,
                        duration_ms: 90,
                    });
                }
            } else {
                self.set_sticky_keys_on(true);
            }
        }
    }

    /// Processes a keyboard up event.
    pub fn on_key_up(&mut self, vk: u16) {
        if let Some(modifier) = Self::modifier_for_vk(vk) {
            let was_down = match modifier {
                StickyModifier::Shift => self.shift_down,
                StickyModifier::Control => self.ctrl_down,
                StickyModifier::Alt => self.alt_down,
                StickyModifier::Win => self.win_down,
            };
            self.set_modifier_held(modifier, false);
            if was_down && self.is_sticky_keys_on() && !self.dialog.open {
                self.advance_modifier_latch(modifier);
            }
        }
    }

    /// Routes a Win32 message directly to the StickyKeys confirmation dialog.
    pub fn handle_dialog_message(
        &mut self,
        msg: u32,
        wparam: u32,
        lparam: u32,
    ) -> StickyKeysDialogAction {
        let action = self.dialog.handle_message(msg, wparam, lparam);
        self.apply_dialog_action(action);
        action
    }

    fn apply_dialog_action(&mut self, action: StickyKeysDialogAction) {
        match action {
            StickyKeysDialogAction::EnableStickyKeys => {
                self.set_sticky_keys_on(true);
            }
            StickyKeysDialogAction::OpenEaseOfAccessSettings => {
                self.events.push(SethcEvent::OpenEaseOfAccess);
            }
            StickyKeysDialogAction::Decline
            | StickyKeysDialogAction::Dismissed
            | StickyKeysDialogAction::None => {}
        }
    }
}

// ---------------------------------------------------------------------------
// Interactive `magnify.exe` + `sethc.exe` subsystem state machine
// ---------------------------------------------------------------------------

/// Tracking flags matching Windows Magnifier settings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MagnifierTracking {
    pub follow_mouse_cursor: bool,
    pub follow_keyboard_focus: bool,
    pub follow_text_insertion: bool,
}

impl Default for MagnifierTracking {
    fn default() -> Self {
        Self {
            follow_mouse_cursor: true,
            follow_keyboard_focus: true,
            follow_text_insertion: true,
        }
    }
}

/// Combined interactive state machine for `magnify.exe` and `sethc.exe`.
#[derive(Clone, Debug)]
pub struct AccessibilityMagState {
    pub magnifier_active: bool,
    pub params: MagnifyParams,
    pub zoom_step_percent: u32,
    pub tracking: MagnifierTracking,
    pub start_minimized: bool,
    pub toolbar_visible: bool,
    pub settings_open: bool,
    pub toolbar_tree: RecompDialogTree,
    pub settings_tree: RecompDialogTree,
    pub sethc: SethcStateMachine,
    win_held: bool,
    ctrl_held: bool,
    alt_held: bool,
}

impl Default for AccessibilityMagState {
    fn default() -> Self {
        Self::new()
    }
}

impl AccessibilityMagState {
    pub fn new() -> Self {
        let mut state = Self {
            magnifier_active: false,
            params: MagnifyParams::default(),
            zoom_step_percent: MAGNIFY_DEFAULT_STEP_PERCENT,
            tracking: MagnifierTracking::default(),
            start_minimized: false,
            toolbar_visible: false,
            settings_open: false,
            toolbar_tree: RecompDialogTree::from_spec(
                &DLG_MAGNIFIER_TOOLBAR,
                0x004D_0000,
                DialogBaseUnits::SEGOE_UI_9,
            ),
            settings_tree: RecompDialogTree::from_spec(
                &DLG_MAGNIFIER_SETTINGS,
                0x004D_1000,
                DialogBaseUnits::SEGOE_UI_9,
            ),
            sethc: SethcStateMachine::new(),
            win_held: false,
            ctrl_held: false,
            alt_held: false,
        };
        state.sync_dialog_controls();
        state
    }

    pub fn launch_magnifier(&mut self) {
        self.magnifier_active = true;
        self.toolbar_visible = !self.start_minimized;
        self.sync_dialog_controls();
    }

    pub fn close_magnifier(&mut self) {
        self.magnifier_active = false;
        self.toolbar_visible = false;
        self.settings_open = false;
    }

    pub fn set_zoom_percent(&mut self, percent: u32) {
        self.params.zoom_percent = clamp_zoom_percent(percent);
        self.sync_dialog_controls();
    }

    pub fn zoom_in(&mut self) {
        if !self.magnifier_active {
            self.launch_magnifier();
        }
        let next = self
            .params
            .zoom_percent
            .saturating_add(self.zoom_step_percent);
        self.set_zoom_percent(next);
    }

    pub fn zoom_out(&mut self) {
        let next = self
            .params
            .zoom_percent
            .saturating_sub(self.zoom_step_percent);
        self.set_zoom_percent(next);
    }

    pub fn set_mode(&mut self, mode: MagnifierMode) {
        self.params.mode = mode;
        self.sync_dialog_controls();
    }

    pub fn set_dock_edge(&mut self, edge: DockEdge) {
        self.params.dock_edge = edge;
        self.sync_dialog_controls();
    }

    pub fn toggle_invert_colors(&mut self) {
        self.params.invert_colors = !self.params.invert_colors;
        self.sync_dialog_controls();
    }

    pub fn on_mouse_move(&mut self, x: i32, y: i32) {
        if self.tracking.follow_mouse_cursor {
            self.params.focus_x = x;
            self.params.focus_y = y;
        }
    }

    pub fn on_focus_move(&mut self, x: i32, y: i32) {
        if self.tracking.follow_keyboard_focus {
            self.params.focus_x = x;
            self.params.focus_y = y;
        }
    }

    pub fn on_caret_move(&mut self, x: i32, y: i32) {
        if self.tracking.follow_text_insertion {
            self.params.focus_x = x;
            self.params.focus_y = y;
        }
    }

    /// Dispatches a global keyboard down event to both `magnify.exe` hotkeys and `sethc.exe`.
    pub fn on_key_down(&mut self, vk: u16, timestamp_ms: u64, is_repeat: bool) {
        match vk {
            VK_LWIN | VK_RWIN => self.win_held = true,
            VK_CONTROL => self.ctrl_held = true,
            VK_MENU => self.alt_held = true,
            _ => {}
        }

        // Global Win+Plus / Win+Minus / Win+Esc Magnifier hotkeys.
        if self.win_held {
            match vk {
                VK_OEM_PLUS | VK_ADD => {
                    self.zoom_in();
                    return;
                }
                VK_OEM_MINUS | VK_SUBTRACT => {
                    if self.magnifier_active {
                        self.zoom_out();
                    }
                    return;
                }
                VK_ESCAPE => {
                    if self.magnifier_active {
                        self.close_magnifier();
                        return;
                    }
                }
                _ => {}
            }
        }

        // Ctrl+Alt+F / L / D / I Magnifier mode and inversion hotkeys.
        if self.magnifier_active && self.ctrl_held && self.alt_held {
            match vk {
                VK_KEY_F => {
                    self.set_mode(MagnifierMode::FullScreen);
                    return;
                }
                VK_KEY_L => {
                    self.set_mode(MagnifierMode::Lens);
                    return;
                }
                VK_KEY_D => {
                    self.set_mode(MagnifierMode::Docked);
                    return;
                }
                VK_KEY_I => {
                    self.toggle_invert_colors();
                    return;
                }
                _ => {}
            }
        }

        // Route remaining keyboard traffic to `sethc.exe` (5x Shift + StickyKeys).
        self.sethc.on_key_down(vk, timestamp_ms, is_repeat);
    }

    pub fn on_key_up(&mut self, vk: u16) {
        match vk {
            VK_LWIN | VK_RWIN => self.win_held = false,
            VK_CONTROL => self.ctrl_held = false,
            VK_MENU => self.alt_held = false,
            _ => {}
        }
        self.sethc.on_key_up(vk);
    }

    /// Dispatches Win32 `WM_COMMAND` IDs from the Magnifier toolbar, menu, or settings dialog.
    pub fn handle_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDC_MAG_ZOOM_IN | IDM_MAG_ZOOM_IN => {
                self.zoom_in();
                true
            }
            IDC_MAG_ZOOM_OUT | IDM_MAG_ZOOM_OUT => {
                self.zoom_out();
                true
            }
            IDC_MAG_OPTIONS_BTN | IDM_MAG_OPTIONS => {
                self.settings_open = true;
                self.sync_dialog_controls();
                true
            }
            IDC_MAG_CLOSE_BTN | IDM_MAG_EXIT => {
                self.close_magnifier();
                true
            }
            IDC_MAG_MODE_FULLSCREEN | IDM_MAG_VIEW_FULLSCREEN => {
                self.set_mode(MagnifierMode::FullScreen);
                true
            }
            IDC_MAG_MODE_LENS | IDM_MAG_VIEW_LENS => {
                self.set_mode(MagnifierMode::Lens);
                true
            }
            IDC_MAG_MODE_DOCKED | IDM_MAG_VIEW_DOCKED => {
                self.set_mode(MagnifierMode::Docked);
                true
            }
            IDC_MAG_DOCK_EDGE => {
                self.set_dock_edge(self.params.dock_edge.next());
                true
            }
            IDC_MAG_INVERT_COLORS | IDM_MAG_INVERT_COLORS => {
                self.toggle_invert_colors();
                true
            }
            IDC_MAG_FOLLOW_MOUSE => {
                self.tracking.follow_mouse_cursor = !self.tracking.follow_mouse_cursor;
                self.sync_dialog_controls();
                true
            }
            IDC_MAG_FOLLOW_FOCUS => {
                self.tracking.follow_keyboard_focus = !self.tracking.follow_keyboard_focus;
                self.sync_dialog_controls();
                true
            }
            IDC_MAG_FOLLOW_CARET => {
                self.tracking.follow_text_insertion = !self.tracking.follow_text_insertion;
                self.sync_dialog_controls();
                true
            }
            IDC_MAG_START_MINIMIZED => {
                self.start_minimized = !self.start_minimized;
                self.sync_dialog_controls();
                true
            }
            IDOK | IDCANCEL if self.settings_open => {
                self.settings_open = false;
                true
            }
            _ => false,
        }
    }

    /// Synchronizes live `RecompDialogTree` control labels and checkmarks with current state.
    pub fn sync_dialog_controls(&mut self) {
        let pct = format!("{}%", self.params.zoom_percent);
        if let Some(ctrl) = self.toolbar_tree.find_control_mut(IDC_MAG_ZOOM_LABEL) {
            ctrl.text = pct;
        }
        if let Some(ctrl) = self.settings_tree.find_control_mut(IDC_MAG_LEVEL_EDIT) {
            ctrl.text = self.params.zoom_percent.to_string();
        }
        if let Some(ctrl) = self.settings_tree.find_control_mut(IDC_MAG_MODE_FULLSCREEN) {
            ctrl.checked = self.params.mode == MagnifierMode::FullScreen;
        }
        if let Some(ctrl) = self.settings_tree.find_control_mut(IDC_MAG_MODE_LENS) {
            ctrl.checked = self.params.mode == MagnifierMode::Lens;
        }
        if let Some(ctrl) = self.settings_tree.find_control_mut(IDC_MAG_MODE_DOCKED) {
            ctrl.checked = self.params.mode == MagnifierMode::Docked;
        }
        if let Some(ctrl) = self.settings_tree.find_control_mut(IDC_MAG_DOCK_EDGE) {
            ctrl.text = self.params.dock_edge.label().to_string();
        }
        if let Some(ctrl) = self.settings_tree.find_control_mut(IDC_MAG_FOLLOW_MOUSE) {
            ctrl.checked = self.tracking.follow_mouse_cursor;
        }
        if let Some(ctrl) = self.settings_tree.find_control_mut(IDC_MAG_FOLLOW_FOCUS) {
            ctrl.checked = self.tracking.follow_keyboard_focus;
        }
        if let Some(ctrl) = self.settings_tree.find_control_mut(IDC_MAG_FOLLOW_CARET) {
            ctrl.checked = self.tracking.follow_text_insertion;
        }
        if let Some(ctrl) = self.settings_tree.find_control_mut(IDC_MAG_INVERT_COLORS) {
            ctrl.checked = self.params.invert_colors;
        }
        if let Some(ctrl) = self.settings_tree.find_control_mut(IDC_MAG_START_MINIMIZED) {
            ctrl.checked = self.start_minimized;
        }
    }

    /// Renders the desktop framebuffer through the active magnifier (if enabled) and
    /// overlays the centered `StickyKeysDialog` if open.
    pub fn render_frame_rgba32(
        &self,
        src: &[u8],
        src_w: u32,
        src_h: u32,
        dst: &mut [u8],
        dst_w: u32,
        dst_h: u32,
    ) -> Result<Option<PxRect>, MagnifyError> {
        let mag_rect = if self.magnifier_active {
            Some(magnify_rgba32(
                src,
                src_w,
                src_h,
                dst,
                dst_w,
                dst_h,
                &self.params,
            )?)
        } else {
            if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
                return Err(MagnifyError::ZeroDimension);
            }
            let expected_src = (src_w as usize) * (src_h as usize) * 4;
            let expected_dst = (dst_w as usize) * (dst_h as usize) * 4;
            if src.len() < expected_src {
                return Err(MagnifyError::SourceBufferTooSmall {
                    expected: expected_src,
                    actual: src.len(),
                });
            }
            if dst.len() < expected_dst {
                return Err(MagnifyError::DestBufferTooSmall {
                    expected: expected_dst,
                    actual: dst.len(),
                });
            }
            blit_base_rgba32(src, src_w as usize, src_h as usize, dst, dst_w as usize, dst_h as usize);
            None
        };

        if self.sethc.dialog.open {
            let dlg_w = self.sethc.dialog.tree.client_size.w;
            let dlg_h = self.sethc.dialog.tree.client_size.h + 26;
            let ox = ((dst_w as i32) - dlg_w) / 2;
            let oy = ((dst_h as i32) - dlg_h) / 2;
            self.sethc.dialog.render_rgba32(dst, dst_w, dst_h, ox, oy);
        }

        Ok(mag_rect)
    }
}

// ---------------------------------------------------------------------------
// Unit tests (verified standalone with `rustc --edition 2021 --test -D warnings`)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn make_pattern_rgba32(w: u32, h: u32) -> Vec<u8> {
        let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
        for y in 0..h {
            for x in 0..w {
                let idx = ((y * w + x) as usize) * 4;
                buf[idx] = (x * 7 % 256) as u8;
                buf[idx + 1] = (y * 11 % 256) as u8;
                buf[idx + 2] = ((x + y) * 5 % 256) as u8;
                buf[idx + 3] = 200;
            }
        }
        buf
    }

    fn pixel_at(buf: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y * w + x) as usize) * 4;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    fn lparam_xy(x: i32, y: i32) -> u32 {
        ((y as u16 as u32) << 16) | (x as u16 as u32)
    }

    #[test]
    fn dialog_specs_instantiate_and_hit_test() {
        assert_eq!(dialog_by_id(IDD_SETHC_STICKYKEYS), Some(&DLG_STICKYKEYS_CONFIRM));
        assert_eq!(dialog_by_id(IDD_MAG_TOOLBAR), Some(&DLG_MAGNIFIER_TOOLBAR));
        assert_eq!(dialog_by_id(IDD_MAG_SETTINGS), Some(&DLG_MAGNIFIER_SETTINGS));
        assert_eq!(dialog_by_id(9999), None);

        let dlg = StickyKeysDialog::new();
        assert_eq!(dlg.spec().res_id, IDD_SETHC_STICKYKEYS);
        assert_eq!(dlg.spec().title, "Sticky Keys");
        assert_eq!(dlg.tree().children.len(), DLG_STICKYKEYS_CONFIRM_CONTROLS.len());

        let yes = dlg.tree().find_control(IDYES).expect("IDYES control must exist");
        assert!(yes.rect.w > 0 && yes.rect.h > 0);
        assert_eq!(
            dlg.tree().hit_test(yes.rect.x + 2, yes.rect.y + 2),
            Some(IDYES)
        );
    }

    #[test]
    fn magnify_rgba32_identity_at_100_percent() {
        let src = make_pattern_rgba32(16, 12);
        let mut dst = vec![0u8; src.len()];
        let params = MagnifyParams {
            zoom_percent: 100,
            mode: MagnifierMode::FullScreen,
            focus_x: 8,
            focus_y: 6,
            invert_colors: false,
            filter: MagnifyFilter::Nearest,
            border_rgba: None,
            ..MagnifyParams::default()
        };

        let rect = magnify_rgba32(&src, 16, 12, &mut dst, 16, 12, &params).unwrap();
        assert_eq!(rect, PxRect::new(0, 0, 16, 12));
        assert_eq!(dst, src);
    }

    #[test]
    fn magnify_rgba32_clamps_zoom_to_100_400_and_zooms_200_and_400() {
        assert_eq!(clamp_zoom_percent(25), 100);
        assert_eq!(clamp_zoom_percent(100), 100);
        assert_eq!(clamp_zoom_percent(250), 250);
        assert_eq!(clamp_zoom_percent(400), 400);
        assert_eq!(clamp_zoom_percent(1600), 400);

        let src = make_pattern_rgba32(8, 8);
        let mut dst_200 = vec![0u8; src.len()];
        let params_200 = MagnifyParams {
            zoom_percent: 200,
            mode: MagnifierMode::FullScreen,
            focus_x: 0,
            focus_y: 0,
            invert_colors: false,
            filter: MagnifyFilter::Nearest,
            border_rgba: None,
            ..MagnifyParams::default()
        };
        magnify_rgba32(&src, 8, 8, &mut dst_200, 8, 8, &params_200).unwrap();
        // Top-left 2x2 block in dst must all equal src(0, 0).
        let p00 = pixel_at(&src, 8, 0, 0);
        assert_eq!(pixel_at(&dst_200, 8, 0, 0), p00);
        assert_eq!(pixel_at(&dst_200, 8, 1, 0), p00);
        assert_eq!(pixel_at(&dst_200, 8, 0, 1), p00);
        assert_eq!(pixel_at(&dst_200, 8, 1, 1), p00);
        assert_eq!(pixel_at(&dst_200, 8, 2, 0), pixel_at(&src, 8, 1, 0));

        // Requesting 800% must clamp to 400% (4x4 pixel blocks).
        let mut dst_400 = vec![0u8; src.len()];
        let params_800 = MagnifyParams {
            zoom_percent: 800,
            ..params_200
        };
        magnify_rgba32(&src, 8, 8, &mut dst_400, 8, 8, &params_800).unwrap();
        for y in 0..4 {
            for x in 0..4 {
                assert_eq!(pixel_at(&dst_400, 8, x, y), p00);
            }
        }
        assert_eq!(pixel_at(&dst_400, 8, 4, 0), pixel_at(&src, 8, 1, 0));
    }

    #[test]
    fn magnify_rgba32_color_inversion_preserves_alpha() {
        let src = make_pattern_rgba32(8, 8);
        let mut dst = vec![0u8; src.len()];
        let params = MagnifyParams {
            zoom_percent: 100,
            mode: MagnifierMode::FullScreen,
            invert_colors: true,
            border_rgba: None,
            ..MagnifyParams::default()
        };
        magnify_rgba32(&src, 8, 8, &mut dst, 8, 8, &params).unwrap();
        for y in 0..8 {
            for x in 0..8 {
                let s = pixel_at(&src, 8, x, y);
                let d = pixel_at(&dst, 8, x, y);
                assert_eq!(d, [255 - s[0], 255 - s[1], 255 - s[2], s[3]]);
            }
        }
    }

    #[test]
    fn magnify_rgba32_lens_mode_preserves_outside_and_inverts_inside() {
        let src = make_pattern_rgba32(32, 32);
        let mut dst = vec![0u8; src.len()];
        let border = [0x11, 0x22, 0x33, 0xFF];
        let params = MagnifyParams {
            zoom_percent: 200,
            mode: MagnifierMode::Lens,
            lens_width: 12,
            lens_height: 10,
            focus_x: 16,
            focus_y: 16,
            invert_colors: true,
            filter: MagnifyFilter::Nearest,
            border_rgba: Some(border),
            ..MagnifyParams::default()
        };

        let rect = magnify_rgba32(&src, 32, 32, &mut dst, 32, 32, &params).unwrap();
        assert_eq!(rect, PxRect::new(10, 11, 12, 10));

        // Pixel outside lens must match original source verbatim.
        assert_eq!(pixel_at(&dst, 32, 0, 0), pixel_at(&src, 32, 0, 0));
        assert_eq!(pixel_at(&dst, 32, 31, 31), pixel_at(&src, 32, 31, 31));

        // Border pixel on lens edge.
        assert_eq!(pixel_at(&dst, 32, 10, 11), border);

        // Center pixel inside lens is inverted version of focus pixel (16, 16).
        let center_src = pixel_at(&src, 32, 16, 16);
        let center_dst = pixel_at(&dst, 32, 16, 16);
        assert_eq!(
            center_dst,
            [255 - center_src[0], 255 - center_src[1], 255 - center_src[2], center_src[3]]
        );
    }

    #[test]
    fn magnify_rgba32_docked_all_four_edges() {
        let src = make_pattern_rgba32(20, 20);
        let mut dst = vec![0u8; src.len()];

        for (edge, expected_rect, outside_pt) in [
            (DockEdge::Top, PxRect::new(0, 0, 20, 6), (10u32, 18u32)),
            (DockEdge::Bottom, PxRect::new(0, 14, 20, 6), (10, 2)),
            (DockEdge::Left, PxRect::new(0, 0, 6, 20), (18, 10)),
            (DockEdge::Right, PxRect::new(14, 0, 6, 20), (2, 10)),
        ] {
            let params = MagnifyParams {
                zoom_percent: 200,
                mode: MagnifierMode::Docked,
                dock_edge: edge,
                dock_thickness: 6,
                focus_x: 10,
                focus_y: 10,
                invert_colors: false,
                filter: MagnifyFilter::Nearest,
                border_rgba: None,
                ..MagnifyParams::default()
            };
            let rect = magnify_rgba32(&src, 20, 20, &mut dst, 20, 20, &params).unwrap();
            assert_eq!(rect, expected_rect);
            assert_eq!(
                pixel_at(&dst, 20, outside_pt.0, outside_pt.1),
                pixel_at(&src, 20, outside_pt.0, outside_pt.1)
            );
        }
    }

    #[test]
    fn magnify_rgba32_bilinear_interpolates_smoothly() {
        // 2x1 horizontal black-to-white image zoomed 200% into 4x1.
        let src = [0, 0, 0, 255, 255, 255, 255, 255];
        let mut dst = [0u8; 4 * 4];
        let params = MagnifyParams {
            zoom_percent: 200,
            mode: MagnifierMode::FullScreen,
            focus_x: 0,
            focus_y: 0,
            filter: MagnifyFilter::Bilinear,
            border_rgba: None,
            ..MagnifyParams::default()
        };
        magnify_rgba32(&src, 2, 1, &mut dst, 4, 1, &params).unwrap();
        assert_eq!(pixel_at(&dst, 4, 0, 0)[0], 0);
        assert_eq!(pixel_at(&dst, 4, 1, 0)[0], 128);
        assert_eq!(pixel_at(&dst, 4, 2, 0)[0], 255);
    }

    #[test]
    fn magnify_rgba32_rejects_invalid_buffers_and_zero_dims() {
        let src = [0u8; 16];
        let mut dst = [0u8; 16];
        let params = MagnifyParams::default();

        assert_eq!(
            magnify_rgba32(&src, 0, 2, &mut dst, 2, 2, &params),
            Err(MagnifyError::ZeroDimension)
        );
        assert_eq!(
            magnify_rgba32(&src[..8], 2, 2, &mut dst, 2, 2, &params),
            Err(MagnifyError::SourceBufferTooSmall {
                expected: 16,
                actual: 8,
            })
        );
        assert_eq!(
            magnify_rgba32(&src, 2, 2, &mut dst[..12], 2, 2, &params),
            Err(MagnifyError::DestBufferTooSmall {
                expected: 16,
                actual: 12,
            })
        );
    }

    #[test]
    fn sethc_five_shifts_opens_sticky_keys_dialog_and_enables_on_yes() {
        let mut sethc = SethcStateMachine::new();
        assert!(!sethc.is_sticky_keys_on());
        assert!(!sethc.dialog.open);

        // 4 taps must not open the dialog.
        for i in 0..4 {
            let t = i * 250;
            sethc.on_key_down(VK_LSHIFT, t, false);
            // Auto-repeat must be ignored.
            sethc.on_key_down(VK_LSHIFT, t + 50, true);
            sethc.on_key_up(VK_LSHIFT);
            assert!(!sethc.dialog.open);
        }
        assert_eq!(sethc.shift_tap_count, 4);

        // 5th tap opens the confirmation dialog.
        sethc.on_key_down(VK_RSHIFT, 1200, false);
        sethc.on_key_up(VK_RSHIFT);
        assert!(sethc.dialog.open);
        assert_eq!(sethc.dialog.focused_control_id, IDYES);

        let events = sethc.drain_events();
        assert!(events.contains(&SethcEvent::PromptOpened));

        // Pressing Enter activates focused Yes button and turns StickyKeys on.
        sethc.on_key_down(VK_RETURN, 1400, false);
        assert!(!sethc.dialog.open);
        assert!(sethc.is_sticky_keys_on());
        assert_eq!(sethc.dialog.last_action, StickyKeysDialogAction::EnableStickyKeys);
    }

    #[test]
    fn sethc_resets_shift_counter_on_other_key_or_timeout() {
        let mut sethc = SethcStateMachine::new();
        for i in 0..3 {
            sethc.on_key_down(VK_SHIFT, i * 200, false);
            sethc.on_key_up(VK_SHIFT);
        }
        assert_eq!(sethc.shift_tap_count, 3);

        // Intervening non-Shift key resets count.
        sethc.on_key_down(VK_SPACE, 700, false);
        sethc.on_key_up(VK_SPACE);
        assert_eq!(sethc.shift_tap_count, 0);

        // 4 taps followed by a gap > SHIFT_TAP_WINDOW_MS resets count to 1.
        for i in 0..4 {
            sethc.on_key_down(VK_SHIFT, 1000 + i * 200, false);
            sethc.on_key_up(VK_SHIFT);
        }
        assert_eq!(sethc.shift_tap_count, 4);
        sethc.on_key_down(VK_SHIFT, 20_000, false);
        sethc.on_key_up(VK_SHIFT);
        assert_eq!(sethc.shift_tap_count, 1);
        assert!(!sethc.dialog.open);
    }

    #[test]
    fn sticky_keys_dialog_mouse_click_and_tab_navigation() {
        let mut sethc = SethcStateMachine::new();
        for i in 0..5 {
            sethc.on_key_down(VK_SHIFT, i * 100, false);
            sethc.on_key_up(VK_SHIFT);
        }
        assert!(sethc.dialog.open);

        // Tab cycles IDYES -> IDNO -> IDCANCEL -> IDC_SK_EASE_LINK -> IDYES.
        sethc.handle_dialog_message(WM_KEYDOWN, VK_TAB as u32, 0);
        assert_eq!(sethc.dialog.focused_control_id, IDNO);
        sethc.handle_dialog_message(WM_KEYDOWN, VK_TAB as u32, 0);
        assert_eq!(sethc.dialog.focused_control_id, IDCANCEL);
        sethc.handle_dialog_message(WM_KEYDOWN, VK_TAB as u32, 0);
        assert_eq!(sethc.dialog.focused_control_id, IDC_SK_EASE_LINK);
        sethc.handle_dialog_message(WM_KEYDOWN, VK_TAB as u32, 0);
        assert_eq!(sethc.dialog.focused_control_id, IDYES);

        // Click "No" button via WM_LBUTTONDOWN + WM_LBUTTONUP.
        let no_rect = sethc.dialog.tree.find_control(IDNO).unwrap().rect;
        let pt = lparam_xy(no_rect.x + 5, no_rect.y + 5);
        assert_eq!(
            sethc.handle_dialog_message(WM_LBUTTONDOWN, 0, pt),
            StickyKeysDialogAction::None
        );
        assert_eq!(
            sethc.handle_dialog_message(WM_LBUTTONUP, 0, pt),
            StickyKeysDialogAction::Decline
        );
        assert!(!sethc.dialog.open);
        assert!(!sethc.is_sticky_keys_on());
    }

    #[test]
    fn sticky_keys_latch_lock_and_two_keys_off() {
        let mut sethc = SethcStateMachine::new();
        sethc.set_sticky_keys_on(true);

        // First Shift tap latches Shift.
        sethc.on_key_down(VK_SHIFT, 100, false);
        sethc.on_key_up(VK_SHIFT);
        assert_eq!(sethc.shift_state, ModifierLatchState::Latched);
        assert_eq!(sethc.tray_indicator_mask(), 0b0001);

        // Second Shift tap locks Shift (SKF_TRISTATE).
        sethc.on_key_down(VK_SHIFT, 200, false);
        sethc.on_key_up(VK_SHIFT);
        assert_eq!(sethc.shift_state, ModifierLatchState::Locked);

        // A normal key does not clear a locked modifier.
        sethc.on_key_down(VK_SPACE, 300, false);
        sethc.on_key_up(VK_SPACE);
        assert_eq!(sethc.shift_state, ModifierLatchState::Locked);

        // Third Shift tap turns Shift off.
        sethc.on_key_down(VK_SHIFT, 400, false);
        sethc.on_key_up(VK_SHIFT);
        assert_eq!(sethc.shift_state, ModifierLatchState::Off);

        // Latch Ctrl, then consume it with a normal key.
        sethc.on_key_down(VK_CONTROL, 500, false);
        sethc.on_key_up(VK_CONTROL);
        assert_eq!(sethc.ctrl_state, ModifierLatchState::Latched);
        sethc.on_key_down(VK_SPACE, 600, false);
        assert_eq!(sethc.ctrl_state, ModifierLatchState::Off);

        // Holding two modifiers simultaneously disables StickyKeys (SKF_TWOKEYSOFF).
        sethc.on_key_down(VK_SHIFT, 700, false);
        sethc.on_key_down(VK_CONTROL, 720, false);
        assert!(!sethc.is_sticky_keys_on());
    }

    #[test]
    fn accessibility_mag_state_hotkeys_commands_and_render() {
        let mut state = AccessibilityMagState::new();
        assert!(!state.magnifier_active);

        // Win+Plus launches magnifier and steps zoom.
        state.on_key_down(VK_LWIN, 10, false);
        state.on_key_down(VK_OEM_PLUS, 20, false);
        state.on_key_up(VK_OEM_PLUS);
        state.on_key_up(VK_LWIN);
        assert!(state.magnifier_active);
        assert_eq!(state.params.zoom_percent, 250);
        assert_eq!(
            state.toolbar_tree.find_control(IDC_MAG_ZOOM_LABEL).unwrap().text,
            "250%"
        );

        // Ctrl+Alt+L switches to Lens mode; Ctrl+Alt+I toggles color inversion.
        state.on_key_down(VK_CONTROL, 30, false);
        state.on_key_down(VK_MENU, 35, false);
        state.on_key_down(VK_KEY_L, 40, false);
        state.on_key_down(VK_KEY_I, 45, false);
        state.on_key_up(VK_KEY_I);
        state.on_key_up(VK_KEY_L);
        state.on_key_up(VK_MENU);
        state.on_key_up(VK_CONTROL);
        assert_eq!(state.params.mode, MagnifierMode::Lens);
        assert!(state.params.invert_colors);

        // Mouse tracking updates focus_x/focus_y when enabled.
        state.on_mouse_move(120, 80);
        assert_eq!((state.params.focus_x, state.params.focus_y), (120, 80));
        assert!(state.handle_command(IDC_MAG_FOLLOW_MOUSE));
        state.on_mouse_move(10, 10);
        assert_eq!((state.params.focus_x, state.params.focus_y), (120, 80));

        // 5x Shift opens StickyKeysDialog while magnifier is running; render both!
        for i in 0..5 {
            state.on_key_down(VK_SHIFT, 200 + i * 100, false);
            state.on_key_up(VK_SHIFT);
        }
        assert!(state.sethc.dialog.open);

        let src = make_pattern_rgba32(640, 360);
        let mut dst = vec![0u8; src.len()];
        let mag_rect = state
            .render_frame_rgba32(&src, 640, 360, &mut dst, 640, 360)
            .unwrap();
        assert!(mag_rect.is_some());
        // Center pixel of the rendered frame should contain the StickyKeys dialog background.
        let center_px = pixel_at(&dst, 640, 320, 180);
        assert_ne!(center_px, [0, 0, 0, 0]);

        // Win+Esc closes magnifier.
        state.on_key_down(VK_LWIN, 900, false);
        state.on_key_down(VK_ESCAPE, 910, false);
        state.on_key_up(VK_ESCAPE);
        state.on_key_up(VK_LWIN);
        assert!(!state.magnifier_active);
    }
}
