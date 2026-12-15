//! Reassembled Windows 11 Sticky Notes UWP (`Microsoft.Notes.exe` / `Microsoft.MicrosoftStickyNotes`).
//!
//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/uwp/uwp_sticky_notes.c`:
//! - Multi-color sticky notes (Yellow, Green, Pink, Purple, Blue, Charcoal, Gray)
//! - Notes List with live case-insensitive search, color filter chips, pin badges,
//!   modified timestamps, open/closed status, and card actions
//! - Active Sticky Note editor with colored header bar, pin toggle, overflow color picker,
//!   rich text editing (bold, italic, underline, strikethrough, bulleted lists with
//!   auto-continuation), image attachment placeholder, and live word/character counter
//! - Settings page (Win11 Dark / Win11 Light / Win10 Fluent, confirm before deleting,
//!   enable insights, show formatting toolbar)
//! - Delete confirmation dialog with "Don't ask me again" toggle
//! - `RecompDialogSpec` / `RecompMenuItem` / `RecompAccel` tables and `RecompDialogTree` sync
//! - WinUI 3 Dark / Light and Win10 Fluent RGBA32 rendering via `uxtheme`

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Win32 message and virtual key constants (1:1 with uwp_sticky_notes.c)
// ---------------------------------------------------------------------------

pub const UWP_WM_CREATE: u32 = 0x0001;
pub const UWP_WM_SIZE: u32 = 0x0005;
pub const UWP_WM_CLOSE: u32 = 0x0010;
pub const UWP_WM_KEYDOWN: u32 = 0x0100;
pub const UWP_WM_CHAR: u32 = 0x0102;
pub const UWP_WM_COMMAND: u32 = 0x0111;
pub const UWP_WM_TIMER: u32 = 0x0113;
pub const UWP_WM_LBUTTONDOWN: u32 = 0x0201;

pub const UWP_VK_BACK: u32 = 0x08;
pub const UWP_VK_RETURN: u32 = 0x0D;
pub const UWP_VK_ESCAPE: u32 = 0x1B;
pub const UWP_VK_UP: u32 = 0x26;
pub const UWP_VK_DOWN: u32 = 0x28;
pub const UWP_VK_B: u32 = 0x42;
pub const UWP_VK_D: u32 = 0x44;
pub const UWP_VK_F: u32 = 0x46;
pub const UWP_VK_H: u32 = 0x48;
pub const UWP_VK_I: u32 = 0x49;
pub const UWP_VK_L: u32 = 0x4C;
pub const UWP_VK_N: u32 = 0x4E;
pub const UWP_VK_T: u32 = 0x54;
pub const UWP_VK_U: u32 = 0x55;

pub const UWP_KEY_MOD_CTRL: u32 = 0x0001;
pub const UWP_KEY_MOD_SHIFT: u32 = 0x0002;

pub const UWP_TIMER_ID_SYNC: u32 = 1;

// ---------------------------------------------------------------------------
// Dialog resource IDs (UWP XAML pages mapped to Win32 DLGTEMPLATE IDs)
// ---------------------------------------------------------------------------

pub const IDD_NOTES_LIST: u32 = 0x2601;
pub const IDD_NOTE_EDITOR: u32 = 0x2602;
pub const IDD_NOTES_SETTINGS: u32 = 0x2603;
pub const IDD_NOTES_DELETE_CONFIRM: u32 = 0x2604;

// ---------------------------------------------------------------------------
// Notes List and Search control IDs
// ---------------------------------------------------------------------------

pub const IDC_LIST_NEW_NOTE: u32 = 6001;
pub const IDC_LIST_SETTINGS: u32 = 6002;
pub const IDC_LIST_TITLE: u32 = 6003;
pub const IDC_SEARCH_EDIT: u32 = 6004;
pub const IDC_SEARCH_CLEAR: u32 = 6005;
pub const IDC_FILTER_ALL: u32 = 6010;
pub const IDC_FILTER_COLOR_BASE: u32 = 6011;
pub const IDC_NOTE_CARD_BASE: u32 = 6100;
pub const IDC_NOTE_CARD_DELETE_BASE: u32 = 6120;
pub const IDC_NOTE_CARD_PIN_BASE: u32 = 6140;

// ---------------------------------------------------------------------------
// Active Sticky Note editor and formatting toolbar control IDs
// ---------------------------------------------------------------------------

pub const IDC_NOTE_NEW: u32 = 6201;
pub const IDC_NOTE_PIN: u32 = 6202;
pub const IDC_NOTE_MENU: u32 = 6203;
pub const IDC_NOTE_CLOSE: u32 = 6204;
pub const IDC_NOTE_LIST_TOGGLE: u32 = 6205;
pub const IDC_NOTE_EDITOR_BODY: u32 = 6206;
pub const IDC_NOTE_STATUS: u32 = 6207;

pub const IDC_COLOR_PICK_BASE: u32 = 6220;
pub const IDC_MENU_NOTES_LIST: u32 = 6230;
pub const IDC_MENU_DELETE_NOTE: u32 = 6231;

pub const IDC_FMT_BOLD: u32 = 6240;
pub const IDC_FMT_ITALIC: u32 = 6241;
pub const IDC_FMT_UNDERLINE: u32 = 6242;
pub const IDC_FMT_STRIKE: u32 = 6243;
pub const IDC_FMT_BULLET: u32 = 6244;
pub const IDC_FMT_ADD_IMAGE: u32 = 6245;

pub const IDC_NOTE_LINE_BASE: u32 = 6260;

// ---------------------------------------------------------------------------
// Settings page control IDs
// ---------------------------------------------------------------------------

pub const IDC_SET_BACK: u32 = 6301;
pub const IDC_SET_THEME_DARK: u32 = 6302;
pub const IDC_SET_THEME_LIGHT: u32 = 6303;
pub const IDC_SET_THEME_WIN10: u32 = 6304;
pub const IDC_SET_CONFIRM_DELETE: u32 = 6305;
pub const IDC_SET_ENABLE_INSIGHTS: u32 = 6306;
pub const IDC_SET_SHOW_TOOLBAR: u32 = 6307;

// ---------------------------------------------------------------------------
// Delete confirmation dialog control IDs
// ---------------------------------------------------------------------------

pub const IDC_DEL_CONFIRM_YES: u32 = 6401;
pub const IDC_DEL_CONFIRM_NO: u32 = 6402;
pub const IDC_DEL_DONT_ASK: u32 = 6403;

// ---------------------------------------------------------------------------
// Capacities, formatting flags, and default geometry constants
// ---------------------------------------------------------------------------

pub const UWP_STICKY_DEFAULT_W: i32 = 860;
pub const UWP_STICKY_DEFAULT_H: i32 = 580;
pub const UWP_STICKY_MIN_W: i32 = 320;
pub const UWP_STICKY_MIN_H: i32 = 320;
pub const UWP_STICKY_SPLIT_THRESH: i32 = 680;
pub const UWP_STICKY_LIST_W: i32 = 300;
pub const UWP_STICKY_HEADER_H: i32 = 44;
pub const UWP_STICKY_TOOLBAR_H: i32 = 40;

pub const UWP_MAX_NOTES: usize = 16;
pub const UWP_MAX_NOTE_LINES: usize = 16;
pub const UWP_MAX_LINE_LEN: usize = 96;
pub const UWP_MAX_SEARCH_LEN: usize = 48;

pub const NOTE_FMT_NONE: u8 = 0x00;
pub const NOTE_FMT_BOLD: u8 = 0x01;
pub const NOTE_FMT_ITALIC: u8 = 0x02;
pub const NOTE_FMT_UNDERLINE: u8 = 0x04;
pub const NOTE_FMT_STRIKE: u8 = 0x08;

pub const NOTE_COLOR_COUNT: usize = 7;

const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CHILD: u32 = 0x4000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_OVERLAPPEDWINDOW: u32 = 0x00CF_0000;
const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const SS_LEFT: u32 = 0x0000_0000;
const ES_LEFT: u32 = 0x0000_0000;
const ES_MULTILINE: u32 = 0x0000_0004;

const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;
const FVIRTKEY: u16 = 0x0001;
const FSHIFT: u16 = 0x0004;
const FCONTROL: u16 = 0x0008;

// ---------------------------------------------------------------------------
// RecompDialogSpec / RecompMenuItem / RecompAccel resource tables
// ---------------------------------------------------------------------------

const CONTROLS_NOTES_LIST: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_LIST_NEW_NOTE, class_name: "BUTTON", text: "+", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: IDC_LIST_TITLE, class_name: "STATIC", text: "Sticky Notes", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 28, y: 6, cx: 100, cy: 14 },
    RecompControlSpec { id: IDC_LIST_SETTINGS, class_name: "BUTTON", text: "Settings", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 140, y: 4, cx: 40, cy: 16 },
    RecompControlSpec { id: IDC_SEARCH_EDIT, class_name: "EDIT", text: "", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT, ex_style: 0, x: 8, y: 26, cx: 148, cy: 16 },
    RecompControlSpec { id: IDC_SEARCH_CLEAR, class_name: "BUTTON", text: "X", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 160, y: 26, cx: 20, cy: 16 },
    RecompControlSpec { id: IDC_FILTER_ALL, class_name: "BUTTON", text: "All", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 8, y: 46, cx: 24, cy: 14 },
];

const CONTROLS_NOTE_EDITOR: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_NOTE_NEW, class_name: "BUTTON", text: "+", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 18, cy: 16 },
    RecompControlSpec { id: IDC_NOTE_LIST_TOGGLE, class_name: "BUTTON", text: "Notes", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 26, y: 4, cx: 36, cy: 16 },
    RecompControlSpec { id: IDC_NOTE_PIN, class_name: "BUTTON", text: "Pin", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 190, y: 4, cx: 28, cy: 16 },
    RecompControlSpec { id: IDC_NOTE_MENU, class_name: "BUTTON", text: "...", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 222, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: IDC_NOTE_CLOSE, class_name: "BUTTON", text: "X", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 246, y: 4, cx: 18, cy: 16 },
    RecompControlSpec { id: IDC_NOTE_EDITOR_BODY, class_name: "EDIT", text: "", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | ES_LEFT | ES_MULTILINE, ex_style: 0, x: 6, y: 26, cx: 258, cy: 200 },
    RecompControlSpec { id: IDC_FMT_BOLD, class_name: "BUTTON", text: "B", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 6, y: 232, cx: 20, cy: 16 },
    RecompControlSpec { id: IDC_FMT_ITALIC, class_name: "BUTTON", text: "I", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 28, y: 232, cx: 20, cy: 16 },
    RecompControlSpec { id: IDC_FMT_UNDERLINE, class_name: "BUTTON", text: "U", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 50, y: 232, cx: 20, cy: 16 },
    RecompControlSpec { id: IDC_FMT_STRIKE, class_name: "BUTTON", text: "ab", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 72, y: 232, cx: 22, cy: 16 },
    RecompControlSpec { id: IDC_FMT_BULLET, class_name: "BUTTON", text: "List", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 96, y: 232, cx: 26, cy: 16 },
    RecompControlSpec { id: IDC_FMT_ADD_IMAGE, class_name: "BUTTON", text: "Img", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 124, y: 232, cx: 26, cy: 16 },
    RecompControlSpec { id: IDC_NOTE_STATUS, class_name: "STATIC", text: "0 words", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 160, y: 234, cx: 100, cy: 14 },
];

const CONTROLS_SETTINGS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_SET_BACK, class_name: "BUTTON", text: "Back", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 8, y: 8, cx: 48, cy: 16 },
    RecompControlSpec { id: IDC_SET_THEME_DARK, class_name: "BUTTON", text: "Dark", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 12, y: 56, cx: 60, cy: 18 },
    RecompControlSpec { id: IDC_SET_THEME_LIGHT, class_name: "BUTTON", text: "Light", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 78, y: 56, cx: 60, cy: 18 },
    RecompControlSpec { id: IDC_SET_THEME_WIN10, class_name: "BUTTON", text: "Win10", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 144, y: 56, cx: 60, cy: 18 },
    RecompControlSpec { id: IDC_SET_CONFIRM_DELETE, class_name: "BUTTON", text: "Confirm before deleting", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 12, y: 88, cx: 150, cy: 16 },
    RecompControlSpec { id: IDC_SET_ENABLE_INSIGHTS, class_name: "BUTTON", text: "Enable insights", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 12, y: 110, cx: 150, cy: 16 },
    RecompControlSpec { id: IDC_SET_SHOW_TOOLBAR, class_name: "BUTTON", text: "Show formatting toolbar", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 12, y: 132, cx: 150, cy: 16 },
];

const CONTROLS_DELETE_CONFIRM: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_DEL_DONT_ASK, class_name: "BUTTON", text: "Don't ask me again", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 12, y: 40, cx: 120, cy: 16 },
    RecompControlSpec { id: IDC_DEL_CONFIRM_YES, class_name: "BUTTON", text: "Delete", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 12, y: 64, cx: 70, cy: 18 },
    RecompControlSpec { id: IDC_DEL_CONFIRM_NO, class_name: "BUTTON", text: "Cancel", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 92, y: 64, cx: 70, cy: 18 },
];

pub const DIALOG_NOTES_LIST: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NOTES_LIST,
    title: "Sticky Notes",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 190,
    cy: 300,
    controls: CONTROLS_NOTES_LIST,
};

pub const DIALOG_NOTE_EDITOR: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NOTE_EDITOR,
    title: "Sticky Notes",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 270,
    cy: 260,
    controls: CONTROLS_NOTE_EDITOR,
};

pub const DIALOG_NOTES_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NOTES_SETTINGS,
    title: "Sticky Notes - Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 200,
    controls: CONTROLS_SETTINGS,
};

pub const DIALOG_NOTES_DELETE_CONFIRM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NOTES_DELETE_CONFIRM,
    title: "Delete note",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 180,
    cy: 96,
    controls: CONTROLS_DELETE_CONFIRM,
};

pub const ALL_DIALOG_SPECS: &[&RecompDialogSpec] = &[
    &DIALOG_NOTES_LIST,
    &DIALOG_NOTE_EDITOR,
    &DIALOG_NOTES_SETTINGS,
    &DIALOG_NOTES_DELETE_CONFIRM,
];

const OVERFLOW_SUBITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDC_COLOR_PICK_BASE, flags: MF_STRING, text: "Yellow", children: &[] },
    RecompMenuItem { id: IDC_COLOR_PICK_BASE + 1, flags: MF_STRING, text: "Green", children: &[] },
    RecompMenuItem { id: IDC_COLOR_PICK_BASE + 2, flags: MF_STRING, text: "Pink", children: &[] },
    RecompMenuItem { id: IDC_COLOR_PICK_BASE + 3, flags: MF_STRING, text: "Purple", children: &[] },
    RecompMenuItem { id: IDC_COLOR_PICK_BASE + 4, flags: MF_STRING, text: "Blue", children: &[] },
    RecompMenuItem { id: IDC_COLOR_PICK_BASE + 5, flags: MF_STRING, text: "Charcoal", children: &[] },
    RecompMenuItem { id: IDC_COLOR_PICK_BASE + 6, flags: MF_STRING, text: "Gray", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDC_MENU_NOTES_LIST, flags: MF_STRING, text: "Notes list", children: &[] },
    RecompMenuItem { id: IDC_MENU_DELETE_NOTE, flags: MF_STRING, text: "Delete note", children: &[] },
];

pub const MENU_NOTE_OVERFLOW: &[RecompMenuItem] = &[RecompMenuItem {
    id: IDC_NOTE_MENU,
    flags: MF_POPUP,
    text: "Note menu",
    children: OVERFLOW_SUBITEMS,
}];

pub const MENU_NOTES_LIST: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDC_LIST_NEW_NOTE, flags: MF_STRING, text: "New note", children: &[] },
    RecompMenuItem { id: IDC_SEARCH_EDIT, flags: MF_STRING, text: "Search notes", children: &[] },
    RecompMenuItem { id: IDC_LIST_SETTINGS, flags: MF_STRING, text: "Settings", children: &[] },
];

pub const ALL_MENU_TREES: &[&[RecompMenuItem]] = &[MENU_NOTE_OVERFLOW, MENU_NOTES_LIST];

pub const UWP_STICKY_ACCELERATORS: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_N as u16, cmd: IDC_NOTE_NEW as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_B as u16, cmd: IDC_FMT_BOLD as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_I as u16, cmd: IDC_FMT_ITALIC as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_U as u16, cmd: IDC_FMT_UNDERLINE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_T as u16, cmd: IDC_FMT_STRIKE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: UWP_VK_L as u16, cmd: IDC_FMT_BULLET as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_D as u16, cmd: IDC_MENU_DELETE_NOTE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_F as u16, cmd: IDC_SEARCH_EDIT as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_H as u16, cmd: IDC_NOTE_LIST_TOGGLE as u16 },
    RecompAccel { virt: FVIRTKEY, key: UWP_VK_ESCAPE as u16, cmd: IDC_DEL_CONFIRM_NO as u16 },
];

// ---------------------------------------------------------------------------
// Enums and data structures (1:1 with uwp_sticky_notes.c)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum NoteColor {
    Yellow = 0,
    Green = 1,
    Pink = 2,
    Purple = 3,
    Blue = 4,
    Charcoal = 5,
    Gray = 6,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NotePalette {
    pub header_rgba: [u8; 4],
    pub body_rgba: [u8; 4],
    pub border_rgba: [u8; 4],
    pub text_rgba: [u8; 4],
    pub muted_rgba: [u8; 4],
}

impl NoteColor {
    pub const ALL: [Self; NOTE_COLOR_COUNT] = [
        Self::Yellow,
        Self::Green,
        Self::Pink,
        Self::Purple,
        Self::Blue,
        Self::Charcoal,
        Self::Gray,
    ];

    pub const fn from_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(Self::Yellow),
            1 => Some(Self::Green),
            2 => Some(Self::Pink),
            3 => Some(Self::Purple),
            4 => Some(Self::Blue),
            5 => Some(Self::Charcoal),
            6 => Some(Self::Gray),
            _ => None,
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Yellow => "Yellow",
            Self::Green => "Green",
            Self::Pink => "Pink",
            Self::Purple => "Purple",
            Self::Blue => "Blue",
            Self::Charcoal => "Charcoal",
            Self::Gray => "Gray",
        }
    }

    pub const fn palette(self) -> NotePalette {
        match self {
            Self::Yellow => NotePalette {
                header_rgba: [0xFF, 0xF2, 0xAB, 0xFF],
                body_rgba: [0xFF, 0xF7, 0xD1, 0xFF],
                border_rgba: [0xE6, 0xD4, 0x7A, 0xFF],
                text_rgba: [0x1F, 0x1F, 0x1F, 0xFF],
                muted_rgba: [0x66, 0x5E, 0x3D, 0xFF],
            },
            Self::Green => NotePalette {
                header_rgba: [0xCB, 0xF1, 0xC4, 0xFF],
                body_rgba: [0xE4, 0xF9, 0xE0, 0xFF],
                border_rgba: [0xA5, 0xD9, 0x9C, 0xFF],
                text_rgba: [0x1F, 0x1F, 0x1F, 0xFF],
                muted_rgba: [0x44, 0x62, 0x41, 0xFF],
            },
            Self::Pink => NotePalette {
                header_rgba: [0xFF, 0xCC, 0xE5, 0xFF],
                body_rgba: [0xFF, 0xE4, 0xF1, 0xFF],
                border_rgba: [0xE6, 0xA8, 0xC7, 0xFF],
                text_rgba: [0x1F, 0x1F, 0x1F, 0xFF],
                muted_rgba: [0x6E, 0x45, 0x59, 0xFF],
            },
            Self::Purple => NotePalette {
                header_rgba: [0xE7, 0xCF, 0xFF, 0xFF],
                body_rgba: [0xF2, 0xE6, 0xFF, 0xFF],
                border_rgba: [0xC8, 0xA8, 0xE6, 0xFF],
                text_rgba: [0x1F, 0x1F, 0x1F, 0xFF],
                muted_rgba: [0x58, 0x47, 0x6B, 0xFF],
            },
            Self::Blue => NotePalette {
                header_rgba: [0xCD, 0xE9, 0xFF, 0xFF],
                body_rgba: [0xE2, 0xF1, 0xFF, 0xFF],
                border_rgba: [0x9E, 0xC8, 0xE6, 0xFF],
                text_rgba: [0x1F, 0x1F, 0x1F, 0xFF],
                muted_rgba: [0x3D, 0x5A, 0x73, 0xFF],
            },
            Self::Charcoal => NotePalette {
                header_rgba: [0x49, 0x47, 0x45, 0xFF],
                body_rgba: [0x33, 0x33, 0x33, 0xFF],
                border_rgba: [0x5A, 0x58, 0x56, 0xFF],
                text_rgba: [0xF5, 0xF5, 0xF5, 0xFF],
                muted_rgba: [0xB8, 0xB6, 0xB4, 0xFF],
            },
            Self::Gray => NotePalette {
                header_rgba: [0xE1, 0xDF, 0xDD, 0xFF],
                body_rgba: [0xF3, 0xF2, 0xF1, 0xFF],
                border_rgba: [0xC8, 0xC6, 0xC4, 0xFF],
                text_rgba: [0x1F, 0x1F, 0x1F, 0xFF],
                muted_rgba: [0x5E, 0x5C, 0x5A, 0xFF],
            },
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StickyView {
    Split = 0,
    NotesList = 1,
    NoteEditor = 2,
    Settings = 3,
}

impl StickyView {
    pub const ALL: [Self; 4] = [
        Self::Split,
        Self::NotesList,
        Self::NoteEditor,
        Self::Settings,
    ];

    pub const fn dialog_spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::Split | Self::NoteEditor => &DIALOG_NOTE_EDITOR,
            Self::NotesList => &DIALOG_NOTES_LIST,
            Self::Settings => &DIALOG_NOTES_SETTINGS,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StickyTheme {
    Win11Dark = 0,
    Win11Light = 1,
    Win10Light = 2,
}

impl StickyTheme {
    pub const fn is_dark(self) -> bool {
        matches!(self, Self::Win11Dark)
    }

    pub const fn theme_era(self) -> ThemeEra {
        match self {
            Self::Win11Dark | Self::Win11Light => ThemeEra::Win11WinUi3,
            Self::Win10Light => ThemeEra::Win10Fluent,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct UwpStickyRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl UwpStickyRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }

    pub const fn to_px_rect(self) -> PxRect {
        PxRect {
            x: self.x,
            y: self.y,
            w: self.w,
            h: self.h,
        }
    }

    pub const fn to_theme_rect(self) -> ThemeRect {
        ThemeRect {
            x: self.x,
            y: self.y,
            w: self.w,
            h: self.h,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UwpStickyHitRegion {
    pub control_id: u32,
    pub rect: UwpStickyRect,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UwpStickyLayout {
    pub width: i32,
    pub height: i32,
    pub split_active: bool,
    pub list_pane: UwpStickyRect,
    pub editor_pane: UwpStickyRect,
    pub editor_header: UwpStickyRect,
    pub editor_body: UwpStickyRect,
    pub editor_toolbar: UwpStickyRect,
    pub color_menu: UwpStickyRect,
    pub delete_modal: UwpStickyRect,
    pub hits: Vec<UwpStickyHitRegion>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NoteLine {
    pub text: String,
    pub fmt: u8,
    pub bulleted: bool,
}

impl NoteLine {
    pub fn new(text: impl Into<String>, fmt: u8, bulleted: bool) -> Self {
        let mut s = text.into();
        if s.len() >= UWP_MAX_LINE_LEN {
            s.truncate(UWP_MAX_LINE_LEN - 1);
        }
        Self {
            text: s,
            fmt,
            bulleted,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StickyNote {
    pub id: u32,
    pub color: NoteColor,
    pub lines: Vec<NoteLine>,
    pub active_line: usize,
    pub active_fmt: u8,
    pub open: bool,
    pub pinned: bool,
    pub has_image: bool,
    pub modified_label: String,
    pub modified_seq: u32,
}

impl StickyNote {
    pub fn word_count(&self) -> usize {
        self.lines
            .iter()
            .map(|l| l.text.split_whitespace().count())
            .sum()
    }

    pub fn char_count(&self) -> usize {
        self.lines.iter().map(|l| l.text.len()).sum()
    }

    pub fn plain_text(&self) -> String {
        self.lines
            .iter()
            .map(|l| {
                if l.bulleted {
                    format!("- {}", l.text)
                } else {
                    l.text.clone()
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StickySettings {
    pub theme: StickyTheme,
    pub confirm_delete: bool,
    pub enable_insights: bool,
    pub show_toolbar: bool,
}

#[derive(Clone, Debug)]
pub struct Win11StickyNotesUwpRecomp {
    pub notes: Vec<StickyNote>,
    pub next_note_id: u32,
    pub active_note_id: u32,
    pub view: StickyView,
    pub menu_open: bool,
    pub delete_confirm_open: bool,
    pub delete_target_id: u32,
    pub delete_dont_ask: bool,
    pub search_focused: bool,
    pub search_query: String,
    pub filter_color: Option<NoteColor>,
    pub width: i32,
    pub height: i32,
    pub sync_ticks: u32,
    pub closed: bool,
    pub settings: StickySettings,
}

impl Default for Win11StickyNotesUwpRecomp {
    fn default() -> Self {
        Self::new()
    }
}

fn contains_ci(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return true;
    }
    haystack
        .to_ascii_lowercase()
        .contains(&needle.to_ascii_lowercase())
}

impl Win11StickyNotesUwpRecomp {
    /// Initializes Sticky Notes UWP with the 6 default multi-color sample notes
    /// (1:1 with `uwp_sticky_init` in `uwp_sticky_notes.c`).
    pub fn new() -> Self {
        let notes = vec![
            StickyNote {
                id: 1,
                color: NoteColor::Yellow,
                lines: vec![
                    NoteLine::new("Groceries & Errands", NOTE_FMT_BOLD, false),
                    NoteLine::new("Oat milk and espresso beans", NOTE_FMT_NONE, true),
                    NoteLine::new("Pick up dry cleaning", NOTE_FMT_NONE, true),
                    NoteLine::new("Call dentist at 3:00 PM", NOTE_FMT_NONE, true),
                ],
                active_line: 0,
                active_fmt: NOTE_FMT_BOLD,
                open: true,
                pinned: true,
                has_image: false,
                modified_label: "10:42 AM".to_string(),
                modified_seq: 6,
            },
            StickyNote {
                id: 2,
                color: NoteColor::Blue,
                lines: vec![
                    NoteLine::new("Release Checklist", NOTE_FMT_BOLD, false),
                    NoteLine::new("Run unit tests and check layout", NOTE_FMT_NONE, true),
                    NoteLine::new("Verify C11 zero-warning build", NOTE_FMT_NONE, true),
                    NoteLine::new("Inspect RGBA32 screenshots", NOTE_FMT_NONE, true),
                ],
                active_line: 0,
                active_fmt: NOTE_FMT_BOLD,
                open: true,
                pinned: false,
                has_image: false,
                modified_label: "9:15 AM".to_string(),
                modified_seq: 5,
            },
            StickyNote {
                id: 3,
                color: NoteColor::Pink,
                lines: vec![
                    NoteLine::new("Reading List", NOTE_FMT_ITALIC, false),
                    NoteLine::new("Designing Data-Intensive Applications", NOTE_FMT_NONE, false),
                    NoteLine::new(
                        "The Art of Doing Science and Engineering",
                        NOTE_FMT_NONE,
                        false,
                    ),
                ],
                active_line: 0,
                active_fmt: NOTE_FMT_ITALIC,
                open: true,
                pinned: false,
                has_image: false,
                modified_label: "Yesterday".to_string(),
                modified_seq: 4,
            },
            StickyNote {
                id: 4,
                color: NoteColor::Green,
                lines: vec![
                    NoteLine::new("Weekend Hike", NOTE_FMT_BOLD, false),
                    NoteLine::new("Trailhead opens at 7:30 AM", NOTE_FMT_NONE, false),
                    NoteLine::new("Bring water, map, and rain shell", NOTE_FMT_NONE, true),
                ],
                active_line: 0,
                active_fmt: NOTE_FMT_BOLD,
                open: false,
                pinned: false,
                has_image: false,
                modified_label: "Mon".to_string(),
                modified_seq: 3,
            },
            StickyNote {
                id: 5,
                color: NoteColor::Purple,
                lines: vec![
                    NoteLine::new("Shortcuts", NOTE_FMT_UNDERLINE, false),
                    NoteLine::new("Ctrl+N new note, Ctrl+B bold", NOTE_FMT_NONE, false),
                    NoteLine::new("Ctrl+I italic, Ctrl+Shift+L list", NOTE_FMT_NONE, false),
                ],
                active_line: 0,
                active_fmt: NOTE_FMT_UNDERLINE,
                open: false,
                pinned: false,
                has_image: false,
                modified_label: "Sun".to_string(),
                modified_seq: 2,
            },
            StickyNote {
                id: 6,
                color: NoteColor::Charcoal,
                lines: vec![
                    NoteLine::new("Dark Mode Notes", NOTE_FMT_BOLD, false),
                    NoteLine::new("High contrast charcoal surface", NOTE_FMT_NONE, false),
                    NoteLine::new("Subtle 1px Fluent borders", NOTE_FMT_NONE, false),
                ],
                active_line: 0,
                active_fmt: NOTE_FMT_BOLD,
                open: false,
                pinned: false,
                has_image: false,
                modified_label: "Sat".to_string(),
                modified_seq: 1,
            },
        ];

        Self {
            notes,
            next_note_id: 7,
            active_note_id: 1,
            view: StickyView::Split,
            menu_open: false,
            delete_confirm_open: false,
            delete_target_id: 0,
            delete_dont_ask: false,
            search_focused: false,
            search_query: String::new(),
            filter_color: None,
            width: UWP_STICKY_DEFAULT_W,
            height: UWP_STICKY_DEFAULT_H,
            sync_ticks: 0,
            closed: false,
            settings: StickySettings {
                theme: StickyTheme::Win11Dark,
                confirm_delete: true,
                enable_insights: true,
                show_toolbar: true,
            },
        }
    }

    pub fn find_note_index(&self, note_id: u32) -> Option<usize> {
        self.notes.iter().position(|n| n.id == note_id)
    }

    pub fn active_note(&self) -> Option<&StickyNote> {
        let idx = self.find_note_index(self.active_note_id)?;
        self.notes.get(idx)
    }

    pub fn active_note_mut(&mut self) -> Option<&mut StickyNote> {
        let idx = self.find_note_index(self.active_note_id)?;
        self.notes.get_mut(idx)
    }

    pub fn note_matches_filter(&self, note: &StickyNote) -> bool {
        if let Some(fc) = self.filter_color {
            if note.color != fc {
                return false;
            }
        }
        if self.search_query.is_empty() {
            return true;
        }
        if contains_ci(note.color.name(), &self.search_query) {
            return true;
        }
        note.lines
            .iter()
            .any(|l| contains_ci(&l.text, &self.search_query))
    }

    /// Returns indices into `self.notes` matching current search and color filter,
    /// with pinned notes ordered first (1:1 with `uwp_sticky_visible_notes`).
    pub fn visible_note_indices(&self) -> Vec<usize> {
        let mut out = Vec::with_capacity(self.notes.len());
        for want_pinned in [true, false] {
            for (i, n) in self.notes.iter().enumerate() {
                if n.pinned == want_pinned && self.note_matches_filter(n) {
                    out.push(i);
                }
            }
        }
        out
    }

    pub fn create_note(&mut self, color: NoteColor) -> Option<u32> {
        if self.notes.len() >= UWP_MAX_NOTES {
            return None;
        }
        let id = self.next_note_id;
        self.next_note_id += 1;
        self.notes.push(StickyNote {
            id,
            color,
            lines: vec![NoteLine::new("", NOTE_FMT_NONE, false)],
            active_line: 0,
            active_fmt: NOTE_FMT_NONE,
            open: true,
            pinned: false,
            has_image: false,
            modified_label: "Just now".to_string(),
            modified_seq: self.sync_ticks + 10,
        });
        self.active_note_id = id;
        self.menu_open = false;
        self.search_focused = false;
        if matches!(self.view, StickyView::NotesList | StickyView::Settings) {
            self.view = if self.width >= UWP_STICKY_SPLIT_THRESH {
                StickyView::Split
            } else {
                StickyView::NoteEditor
            };
        }
        Some(id)
    }

    pub fn delete_note_now(&mut self, note_id: u32) -> bool {
        let Some(idx) = self.find_note_index(note_id) else {
            return false;
        };
        self.notes.remove(idx);
        self.menu_open = false;
        self.delete_confirm_open = false;
        self.delete_target_id = 0;
        if self.active_note_id == note_id {
            if !self.notes.is_empty() {
                let next_idx = idx.min(self.notes.len() - 1);
                self.active_note_id = self.notes[next_idx].id;
            } else {
                self.active_note_id = 0;
            }
        }
        true
    }

    pub fn request_delete(&mut self, note_id: u32) -> bool {
        if self.find_note_index(note_id).is_none() {
            return false;
        }
        self.menu_open = false;
        if self.settings.confirm_delete {
            self.delete_confirm_open = true;
            self.delete_target_id = note_id;
            self.delete_dont_ask = false;
            true
        } else {
            self.delete_note_now(note_id)
        }
    }

    pub fn insert_char(&mut self, ch: char) -> bool {
        if !ch.is_ascii() || (ch as u8) < 0x20 || (ch as u8) > 0x7E {
            return false;
        }
        if self.search_focused {
            if self.search_query.len() + 1 < UWP_MAX_SEARCH_LEN {
                self.search_query.push(ch);
                return true;
            }
            return false;
        }
        let Some(n) = self.active_note_mut() else {
            return false;
        };
        if n.lines.is_empty() {
            n.lines.push(NoteLine::new("", n.active_fmt, false));
            n.active_line = 0;
        }
        let active_fmt = n.active_fmt;
        let line = &mut n.lines[n.active_line];
        if line.text.len() + 1 >= UWP_MAX_LINE_LEN {
            return false;
        }
        line.text.push(ch);
        line.fmt = active_fmt;
        n.modified_label = "Just now".to_string();
        true
    }

    pub fn type_str(&mut self, text: &str) {
        for ch in text.chars() {
            if ch == '\n' {
                self.insert_newline();
            } else {
                self.insert_char(ch);
            }
        }
    }

    pub fn backspace(&mut self) -> bool {
        if self.search_focused {
            return self.search_query.pop().is_some();
        }
        let Some(n) = self.active_note_mut() else {
            return false;
        };
        if n.lines.is_empty() {
            return false;
        }
        let cur = n.active_line;
        if n.lines[cur].text.pop().is_some() {
            n.modified_label = "Just now".to_string();
            return true;
        }
        if n.lines[cur].bulleted {
            n.lines[cur].bulleted = false;
            return true;
        }
        if cur > 0 {
            n.lines.remove(cur);
            n.active_line = cur - 1;
            n.active_fmt = n.lines[n.active_line].fmt;
            n.modified_label = "Just now".to_string();
            return true;
        }
        false
    }

    pub fn insert_newline(&mut self) -> bool {
        if self.search_focused {
            self.search_focused = false;
            return true;
        }
        let Some(n) = self.active_note_mut() else {
            return false;
        };
        if n.lines.is_empty() {
            n.lines.push(NoteLine::new("", n.active_fmt, false));
            n.active_line = 0;
        }
        let cur = n.active_line;
        if n.lines[cur].bulleted && n.lines[cur].text.is_empty() {
            n.lines[cur].bulleted = false;
            return true;
        }
        if n.lines.len() >= UWP_MAX_NOTE_LINES {
            return false;
        }
        let inherit_bullet = n.lines[cur].bulleted;
        let insert_at = cur + 1;
        n.lines
            .insert(insert_at, NoteLine::new("", n.active_fmt, inherit_bullet));
        n.active_line = insert_at;
        n.modified_label = "Just now".to_string();
        true
    }

    pub fn toggle_format(&mut self, fmt_flag: u8) -> bool {
        let Some(n) = self.active_note_mut() else {
            return false;
        };
        n.active_fmt ^= fmt_flag;
        if let Some(line) = n.lines.get_mut(n.active_line) {
            line.fmt = n.active_fmt;
        }
        true
    }

    pub fn toggle_bullet(&mut self) -> bool {
        let Some(n) = self.active_note_mut() else {
            return false;
        };
        if let Some(line) = n.lines.get_mut(n.active_line) {
            line.bulleted = !line.bulleted;
            return true;
        }
        false
    }

    // -----------------------------------------------------------------------
    // Layout geometry and hit-testing (1:1 with uwp_sticky_compute_layout)
    // -----------------------------------------------------------------------

    pub fn compute_layout(&self) -> UwpStickyLayout {
        let w = self.width.max(UWP_STICKY_MIN_W);
        let h = self.height.max(UWP_STICKY_MIN_H);
        let mut out = UwpStickyLayout {
            width: w,
            height: h,
            ..Default::default()
        };

        if self.delete_confirm_open {
            let mw = 320;
            let mh = 168;
            let mx = (w - mw) / 2;
            let my = (h - mh) / 2;
            out.delete_modal = UwpStickyRect::new(mx, my, mw, mh);
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_DEL_DONT_ASK,
                rect: UwpStickyRect::new(mx + 20, my + 74, 180, 24),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_DEL_CONFIRM_YES,
                rect: UwpStickyRect::new(mx + 20, my + 114, 130, 34),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_DEL_CONFIRM_NO,
                rect: UwpStickyRect::new(mx + 168, my + 114, 132, 34),
            });
            return out;
        }

        if self.view == StickyView::Settings {
            out.list_pane = UwpStickyRect::new(0, 0, w, h);
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_SET_BACK,
                rect: UwpStickyRect::new(16, 12, 84, 30),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_SET_THEME_DARK,
                rect: UwpStickyRect::new(24, 112, 110, 32),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_SET_THEME_LIGHT,
                rect: UwpStickyRect::new(144, 112, 110, 32),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_SET_THEME_WIN10,
                rect: UwpStickyRect::new(264, 112, 118, 32),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_SET_CONFIRM_DELETE,
                rect: UwpStickyRect::new(24, 174, 260, 32),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_SET_ENABLE_INSIGHTS,
                rect: UwpStickyRect::new(24, 218, 260, 32),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_SET_SHOW_TOOLBAR,
                rect: UwpStickyRect::new(24, 262, 260, 32),
            });
            return out;
        }

        let split = self.view == StickyView::Split && w >= UWP_STICKY_SPLIT_THRESH;
        out.split_active = split;

        let show_list = split || self.view == StickyView::NotesList;
        let show_editor =
            split || self.view == StickyView::NoteEditor || (self.view == StickyView::Split && !split);

        if show_list {
            let lw = if split { UWP_STICKY_LIST_W } else { w };
            out.list_pane = UwpStickyRect::new(0, 0, lw, h);

            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_LIST_NEW_NOTE,
                rect: UwpStickyRect::new(8, 8, 32, 28),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_LIST_SETTINGS,
                rect: UwpStickyRect::new(lw - 40, 8, 32, 28),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_SEARCH_EDIT,
                rect: UwpStickyRect::new(12, 50, lw - 54, 30),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_SEARCH_CLEAR,
                rect: UwpStickyRect::new(lw - 38, 50, 26, 30),
            });

            let mut fx = 12;
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_FILTER_ALL,
                rect: UwpStickyRect::new(fx, 88, 32, 22),
            });
            fx += 38;
            for c in 0..NOTE_COLOR_COUNT {
                out.hits.push(UwpStickyHitRegion {
                    control_id: IDC_FILTER_COLOR_BASE + c as u32,
                    rect: UwpStickyRect::new(fx, 88, 22, 22),
                });
                fx += 28;
            }

            let visible = self.visible_note_indices();
            let mut card_y = 120;
            for (slot, _) in visible.iter().enumerate() {
                if card_y + 76 > h - 8 {
                    break;
                }
                let card_w = lw - 24;
                out.hits.push(UwpStickyHitRegion {
                    control_id: IDC_NOTE_CARD_BASE + slot as u32,
                    rect: UwpStickyRect::new(12, card_y, card_w, 72),
                });
                out.hits.push(UwpStickyHitRegion {
                    control_id: IDC_NOTE_CARD_PIN_BASE + slot as u32,
                    rect: UwpStickyRect::new(12 + card_w - 56, card_y + 8, 22, 22),
                });
                out.hits.push(UwpStickyHitRegion {
                    control_id: IDC_NOTE_CARD_DELETE_BASE + slot as u32,
                    rect: UwpStickyRect::new(12 + card_w - 28, card_y + 8, 22, 22),
                });
                card_y += 80;
            }
        }

        if show_editor {
            let ex = if split { UWP_STICKY_LIST_W } else { 0 };
            let ew = w - ex;
            let tb_h = if self.settings.show_toolbar {
                UWP_STICKY_TOOLBAR_H
            } else {
                0
            };
            out.editor_pane = UwpStickyRect::new(ex, 0, ew, h);
            out.editor_header = UwpStickyRect::new(ex, 0, ew, UWP_STICKY_HEADER_H);
            out.editor_body =
                UwpStickyRect::new(ex, UWP_STICKY_HEADER_H, ew, h - UWP_STICKY_HEADER_H - tb_h);
            out.editor_toolbar = UwpStickyRect::new(ex, h - tb_h, ew, tb_h);

            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_NOTE_NEW,
                rect: UwpStickyRect::new(ex + 8, 8, 30, 28),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_NOTE_LIST_TOGGLE,
                rect: UwpStickyRect::new(ex + 44, 8, 30, 28),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_NOTE_PIN,
                rect: UwpStickyRect::new(ex + ew - 108, 8, 30, 28),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_NOTE_MENU,
                rect: UwpStickyRect::new(ex + ew - 72, 8, 30, 28),
            });
            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_NOTE_CLOSE,
                rect: UwpStickyRect::new(ex + ew - 36, 8, 30, 28),
            });

            out.hits.push(UwpStickyHitRegion {
                control_id: IDC_NOTE_EDITOR_BODY,
                rect: out.editor_body,
            });
            if let Some(n) = self.active_note() {
                let mut ly = out.editor_body.y + 14;
                for i in 0..n.lines.len() {
                    if ly + 24 > out.editor_body.y + out.editor_body.h {
                        break;
                    }
                    out.hits.push(UwpStickyHitRegion {
                        control_id: IDC_NOTE_LINE_BASE + i as u32,
                        rect: UwpStickyRect::new(ex + 14, ly, ew - 28, 24),
                    });
                    ly += 26;
                }
            }

            if self.settings.show_toolbar {
                let ty = out.editor_toolbar.y + 6;
                out.hits.push(UwpStickyHitRegion {
                    control_id: IDC_FMT_BOLD,
                    rect: UwpStickyRect::new(ex + 10, ty, 30, 28),
                });
                out.hits.push(UwpStickyHitRegion {
                    control_id: IDC_FMT_ITALIC,
                    rect: UwpStickyRect::new(ex + 44, ty, 30, 28),
                });
                out.hits.push(UwpStickyHitRegion {
                    control_id: IDC_FMT_UNDERLINE,
                    rect: UwpStickyRect::new(ex + 78, ty, 30, 28),
                });
                out.hits.push(UwpStickyHitRegion {
                    control_id: IDC_FMT_STRIKE,
                    rect: UwpStickyRect::new(ex + 112, ty, 34, 28),
                });
                out.hits.push(UwpStickyHitRegion {
                    control_id: IDC_FMT_BULLET,
                    rect: UwpStickyRect::new(ex + 150, ty, 34, 28),
                });
                out.hits.push(UwpStickyHitRegion {
                    control_id: IDC_FMT_ADD_IMAGE,
                    rect: UwpStickyRect::new(ex + 188, ty, 34, 28),
                });
            }

            if self.menu_open {
                let mw = if ew < 280 { ew - 16 } else { 280 };
                let mh = 112;
                let mx = ex + ew - mw - 8;
                let my = UWP_STICKY_HEADER_H;
                out.color_menu = UwpStickyRect::new(mx, my, mw, mh);

                let sw = mw / NOTE_COLOR_COUNT as i32;
                for c in 0..NOTE_COLOR_COUNT {
                    out.hits.push(UwpStickyHitRegion {
                        control_id: IDC_COLOR_PICK_BASE + c as u32,
                        rect: UwpStickyRect::new(mx + c as i32 * sw, my, sw, 40),
                    });
                }
                out.hits.push(UwpStickyHitRegion {
                    control_id: IDC_MENU_NOTES_LIST,
                    rect: UwpStickyRect::new(mx + 8, my + 46, mw - 16, 28),
                });
                out.hits.push(UwpStickyHitRegion {
                    control_id: IDC_MENU_DELETE_NOTE,
                    rect: UwpStickyRect::new(mx + 8, my + 78, mw - 16, 28),
                });
            }
        }

        out
    }

    pub fn hit_test(&self, x: i32, y: i32) -> Option<u32> {
        let layout = self.compute_layout();
        layout
            .hits
            .iter()
            .rev()
            .find(|h| h.rect.contains(x, y))
            .map(|h| h.control_id)
    }

    // -----------------------------------------------------------------------
    // Command dispatch and WndProc (1:1 with uwp_sticky_notes.c)
    // -----------------------------------------------------------------------

    pub fn dispatch_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDC_DEL_DONT_ASK => {
                self.delete_dont_ask = !self.delete_dont_ask;
                return true;
            }
            IDC_DEL_CONFIRM_YES => {
                if self.delete_dont_ask {
                    self.settings.confirm_delete = false;
                }
                return self.delete_note_now(self.delete_target_id);
            }
            IDC_DEL_CONFIRM_NO => {
                self.delete_confirm_open = false;
                self.delete_target_id = 0;
                return true;
            }
            IDC_LIST_NEW_NOTE | IDC_NOTE_NEW => {
                let next_color = NoteColor::from_index((self.next_note_id as usize) % NOTE_COLOR_COUNT)
                    .unwrap_or(NoteColor::Yellow);
                return self.create_note(next_color).is_some();
            }
            IDC_LIST_SETTINGS => {
                self.view = StickyView::Settings;
                self.menu_open = false;
                self.search_focused = false;
                return true;
            }
            IDC_SEARCH_EDIT => {
                self.search_focused = true;
                return true;
            }
            IDC_SEARCH_CLEAR => {
                self.search_query.clear();
                self.filter_color = None;
                self.search_focused = false;
                return true;
            }
            IDC_FILTER_ALL => {
                self.filter_color = None;
                return true;
            }
            IDC_NOTE_PIN => {
                let Some(n) = self.active_note_mut() else {
                    return false;
                };
                n.pinned = !n.pinned;
                return true;
            }
            IDC_NOTE_MENU => {
                self.menu_open = !self.menu_open;
                return true;
            }
            IDC_NOTE_CLOSE => {
                if let Some(n) = self.active_note_mut() {
                    n.open = false;
                }
                self.menu_open = false;
                if self.view == StickyView::NoteEditor {
                    self.view = StickyView::NotesList;
                }
                return true;
            }
            IDC_NOTE_LIST_TOGGLE | IDC_MENU_NOTES_LIST => {
                self.menu_open = false;
                if self.width >= UWP_STICKY_SPLIT_THRESH {
                    self.view = if self.view == StickyView::Split {
                        StickyView::NoteEditor
                    } else {
                        StickyView::Split
                    };
                } else {
                    self.view = if self.view == StickyView::NotesList {
                        StickyView::NoteEditor
                    } else {
                        StickyView::NotesList
                    };
                }
                return true;
            }
            IDC_MENU_DELETE_NOTE => {
                return self.request_delete(self.active_note_id);
            }
            IDC_FMT_BOLD => return self.toggle_format(NOTE_FMT_BOLD),
            IDC_FMT_ITALIC => return self.toggle_format(NOTE_FMT_ITALIC),
            IDC_FMT_UNDERLINE => return self.toggle_format(NOTE_FMT_UNDERLINE),
            IDC_FMT_STRIKE => return self.toggle_format(NOTE_FMT_STRIKE),
            IDC_FMT_BULLET => return self.toggle_bullet(),
            IDC_FMT_ADD_IMAGE => {
                let Some(n) = self.active_note_mut() else {
                    return false;
                };
                n.has_image = !n.has_image;
                return true;
            }
            IDC_NOTE_EDITOR_BODY => {
                self.search_focused = false;
                self.menu_open = false;
                return true;
            }
            IDC_SET_BACK => {
                self.view = if self.width >= UWP_STICKY_SPLIT_THRESH {
                    StickyView::Split
                } else {
                    StickyView::NotesList
                };
                return true;
            }
            IDC_SET_THEME_DARK => {
                self.settings.theme = StickyTheme::Win11Dark;
                return true;
            }
            IDC_SET_THEME_LIGHT => {
                self.settings.theme = StickyTheme::Win11Light;
                return true;
            }
            IDC_SET_THEME_WIN10 => {
                self.settings.theme = StickyTheme::Win10Light;
                return true;
            }
            IDC_SET_CONFIRM_DELETE => {
                self.settings.confirm_delete = !self.settings.confirm_delete;
                return true;
            }
            IDC_SET_ENABLE_INSIGHTS => {
                self.settings.enable_insights = !self.settings.enable_insights;
                return true;
            }
            IDC_SET_SHOW_TOOLBAR => {
                self.settings.show_toolbar = !self.settings.show_toolbar;
                return true;
            }
            _ => {}
        }

        // Color filter chips
        if (IDC_FILTER_COLOR_BASE..IDC_FILTER_COLOR_BASE + NOTE_COLOR_COUNT as u32).contains(&cmd_id)
        {
            if let Some(col) = NoteColor::from_index((cmd_id - IDC_FILTER_COLOR_BASE) as usize) {
                self.filter_color = if self.filter_color == Some(col) {
                    None
                } else {
                    Some(col)
                };
                return true;
            }
        }

        // Note list cards
        if (IDC_NOTE_CARD_BASE..IDC_NOTE_CARD_BASE + UWP_MAX_NOTES as u32).contains(&cmd_id) {
            let slot = (cmd_id - IDC_NOTE_CARD_BASE) as usize;
            let vis = self.visible_note_indices();
            if let Some(&note_idx) = vis.get(slot) {
                self.notes[note_idx].open = true;
                self.active_note_id = self.notes[note_idx].id;
                self.menu_open = false;
                self.search_focused = false;
                if self.view == StickyView::NotesList {
                    self.view = if self.width >= UWP_STICKY_SPLIT_THRESH {
                        StickyView::Split
                    } else {
                        StickyView::NoteEditor
                    };
                }
                return true;
            }
            return false;
        }
        if (IDC_NOTE_CARD_PIN_BASE..IDC_NOTE_CARD_PIN_BASE + UWP_MAX_NOTES as u32).contains(&cmd_id)
        {
            let slot = (cmd_id - IDC_NOTE_CARD_PIN_BASE) as usize;
            let vis = self.visible_note_indices();
            if let Some(&note_idx) = vis.get(slot) {
                self.notes[note_idx].pinned = !self.notes[note_idx].pinned;
                return true;
            }
            return false;
        }
        if (IDC_NOTE_CARD_DELETE_BASE..IDC_NOTE_CARD_DELETE_BASE + UWP_MAX_NOTES as u32)
            .contains(&cmd_id)
        {
            let slot = (cmd_id - IDC_NOTE_CARD_DELETE_BASE) as usize;
            let vis = self.visible_note_indices();
            if let Some(&note_idx) = vis.get(slot) {
                let target_id = self.notes[note_idx].id;
                return self.request_delete(target_id);
            }
            return false;
        }

        // Overflow color picker
        if (IDC_COLOR_PICK_BASE..IDC_COLOR_PICK_BASE + NOTE_COLOR_COUNT as u32).contains(&cmd_id) {
            let Some(col) = NoteColor::from_index((cmd_id - IDC_COLOR_PICK_BASE) as usize) else {
                return false;
            };
            let Some(n) = self.active_note_mut() else {
                return false;
            };
            n.color = col;
            self.menu_open = false;
            return true;
        }

        // Editor line focus
        if (IDC_NOTE_LINE_BASE..IDC_NOTE_LINE_BASE + UWP_MAX_NOTE_LINES as u32).contains(&cmd_id) {
            let line_idx = (cmd_id - IDC_NOTE_LINE_BASE) as usize;
            let Some(n) = self.active_note_mut() else {
                return false;
            };
            if line_idx < n.lines.len() {
                n.active_line = line_idx;
                n.active_fmt = n.lines[line_idx].fmt;
                self.search_focused = false;
                self.menu_open = false;
                return true;
            }
            return false;
        }

        false
    }

    pub fn wndproc(&mut self, msg: u32, wparam: u64, lparam: i64) -> i64 {
        match msg {
            UWP_WM_CREATE => {
                *self = Self::new();
                0
            }
            UWP_WM_SIZE => {
                let nw = (lparam & 0xFFFF) as i32;
                let nh = ((lparam >> 16) & 0xFFFF) as i32;
                self.width = nw.max(UWP_STICKY_MIN_W);
                self.height = nh.max(UWP_STICKY_MIN_H);
                0
            }
            UWP_WM_CLOSE => {
                self.closed = true;
                0
            }
            UWP_WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u32;
                if self.dispatch_command(cmd_id) { 0 } else { 1 }
            }
            UWP_WM_TIMER => {
                if wparam as u32 == UWP_TIMER_ID_SYNC {
                    self.sync_ticks = self.sync_ticks.wrapping_add(1);
                    0
                } else {
                    1
                }
            }
            UWP_WM_LBUTTONDOWN => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                if let Some(hit) = self.hit_test(x, y) {
                    self.dispatch_command(hit);
                    0
                } else {
                    self.menu_open = false;
                    1
                }
            }
            UWP_WM_CHAR => {
                let ch = (wparam & 0x7F) as u8 as char;
                if self.insert_char(ch) { 0 } else { 1 }
            }
            UWP_WM_KEYDOWN => {
                let vk = (wparam & 0xFFFF) as u32;
                let mods = (lparam & 0xFFFF) as u32;
                let ctrl = (mods & UWP_KEY_MOD_CTRL) != 0;
                let shift = (mods & UWP_KEY_MOD_SHIFT) != 0;

                if vk == UWP_VK_ESCAPE {
                    if self.delete_confirm_open {
                        self.delete_confirm_open = false;
                        self.delete_target_id = 0;
                    } else if self.menu_open {
                        self.menu_open = false;
                    } else if self.search_focused {
                        self.search_query.clear();
                        self.search_focused = false;
                    }
                    return 0;
                }
                if vk == UWP_VK_BACK {
                    return if self.backspace() { 0 } else { 1 };
                }
                if vk == UWP_VK_RETURN {
                    return if self.insert_newline() { 0 } else { 1 };
                }
                if vk == UWP_VK_UP {
                    if let Some(n) = self.active_note_mut() {
                        if n.active_line > 0 {
                            n.active_line -= 1;
                            n.active_fmt = n.lines[n.active_line].fmt;
                            return 0;
                        }
                    }
                    return 1;
                }
                if vk == UWP_VK_DOWN {
                    if let Some(n) = self.active_note_mut() {
                        if n.active_line + 1 < n.lines.len() {
                            n.active_line += 1;
                            n.active_fmt = n.lines[n.active_line].fmt;
                            return 0;
                        }
                    }
                    return 1;
                }
                if ctrl {
                    let cmd = match vk {
                        UWP_VK_N => Some(IDC_NOTE_NEW),
                        UWP_VK_B => Some(IDC_FMT_BOLD),
                        UWP_VK_I => Some(IDC_FMT_ITALIC),
                        UWP_VK_U => Some(IDC_FMT_UNDERLINE),
                        UWP_VK_T => Some(IDC_FMT_STRIKE),
                        UWP_VK_L if shift => Some(IDC_FMT_BULLET),
                        UWP_VK_D => Some(IDC_MENU_DELETE_NOTE),
                        UWP_VK_F => Some(IDC_SEARCH_EDIT),
                        UWP_VK_H => Some(IDC_NOTE_LIST_TOGGLE),
                        _ => None,
                    };
                    if let Some(c) = cmd {
                        return if self.dispatch_command(c) { 0 } else { 1 };
                    }
                }
                1
            }
            _ => 1,
        }
    }

    // -----------------------------------------------------------------------
    // Live RecompDialogTree synchronization
    // -----------------------------------------------------------------------

    pub fn dialog_tree(&self) -> RecompDialogTree {
        let spec = if self.delete_confirm_open {
            &DIALOG_NOTES_DELETE_CONFIRM
        } else {
            self.view.dialog_spec()
        };
        let mut tree = RecompDialogTree::from_spec(spec, 0x2600_0000, DialogBaseUnits::SEGOE_UI_9);

        if self.delete_confirm_open {
            if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == IDC_DEL_DONT_ASK) {
                c.checked = self.delete_dont_ask;
            }
            return tree;
        }

        match self.view {
            StickyView::NotesList => {
                tree.set_dlg_item_text(IDC_SEARCH_EDIT, self.search_query.clone());
                tree.set_dlg_item_text(
                    IDC_LIST_TITLE,
                    format!("Sticky Notes ({})", self.visible_note_indices().len()),
                );
            }
            StickyView::Split | StickyView::NoteEditor => {
                if let Some(n) = self.active_note() {
                    tree.set_dlg_item_text(IDC_NOTE_EDITOR_BODY, n.plain_text());
                    tree.set_dlg_item_text(
                        IDC_NOTE_STATUS,
                        format!(
                            "{} | {} words, {} chars",
                            n.color.name(),
                            n.word_count(),
                            n.char_count()
                        ),
                    );
                    let bulleted = n
                        .lines
                        .get(n.active_line)
                        .map(|l| l.bulleted)
                        .unwrap_or(false);
                    for c in &mut tree.children {
                        match c.control_id {
                            IDC_FMT_BOLD => c.checked = (n.active_fmt & NOTE_FMT_BOLD) != 0,
                            IDC_FMT_ITALIC => c.checked = (n.active_fmt & NOTE_FMT_ITALIC) != 0,
                            IDC_FMT_UNDERLINE => {
                                c.checked = (n.active_fmt & NOTE_FMT_UNDERLINE) != 0
                            }
                            IDC_FMT_STRIKE => c.checked = (n.active_fmt & NOTE_FMT_STRIKE) != 0,
                            IDC_FMT_BULLET => c.checked = bulleted,
                            _ => {}
                        }
                    }
                }
            }
            StickyView::Settings => {
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_SET_CONFIRM_DELETE => c.checked = self.settings.confirm_delete,
                        IDC_SET_ENABLE_INSIGHTS => c.checked = self.settings.enable_insights,
                        IDC_SET_SHOW_TOOLBAR => c.checked = self.settings.show_toolbar,
                        _ => {}
                    }
                }
            }
        }
        tree
    }

    // -----------------------------------------------------------------------
    // WinUI 3 / Fluent RGBA32 rendering
    // -----------------------------------------------------------------------

    pub fn render_rgba32(&self) -> (u32, u32, Vec<u8>) {
        let w = self.width.max(UWP_STICKY_MIN_W) as u32;
        let h = self.height.max(UWP_STICKY_MIN_H) as u32;
        let buf = self.render_rgba32_sized(w, h);
        (w, h, buf)
    }

    pub fn render_rgba32_sized(&self, width: u32, height: u32) -> Vec<u8> {
        let mut sized = self.clone();
        sized.width = width as i32;
        sized.height = height as i32;
        let layout = sized.compute_layout();
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        if w == 0 || h == 0 {
            return buf;
        }

        let dark = self.settings.theme.is_dark();
        let era = self.settings.theme.theme_era();
        let bg = if dark {
            [0x20, 0x20, 0x20, 0xFF]
        } else {
            [0xF5, 0xF5, 0xF5, 0xFF]
        };
        let card_bg = if dark {
            [0x2D, 0x2D, 0x30, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        };
        let card_border = if dark {
            [0x3E, 0x3E, 0x42, 0xFF]
        } else {
            [0xD8, 0xD8, 0xDC, 0xFF]
        };
        let text_primary = if dark {
            [0xF3, 0xF3, 0xF3, 0xFF]
        } else {
            [0x1C, 0x1C, 0x1C, 0xFF]
        };
        let text_muted = if dark {
            [0xA8, 0xA8, 0xB0, 0xFF]
        } else {
            [0x60, 0x60, 0x66, 0xFF]
        };
        let accent = if dark {
            [0x60, 0xCD, 0xFF, 0xFF]
        } else {
            [0x00, 0x67, 0xC0, 0xFF]
        };
        let accent_text = if dark {
            [0x14, 0x14, 0x14, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        };

        fill_rect_rgba32(&mut buf, w, h, UwpStickyRect::new(0, 0, layout.width, layout.height), bg);

        if self.view == StickyView::Settings {
            self.render_settings_page(
                &mut buf,
                w,
                h,
                era,
                &layout,
                card_bg,
                card_border,
                text_primary,
                text_muted,
                accent,
                accent_text,
            );
            return buf;
        }

        if layout.list_pane.w > 0 {
            self.render_notes_list_pane(
                &mut buf,
                w,
                h,
                era,
                &layout,
                bg,
                card_bg,
                card_border,
                text_primary,
                text_muted,
                accent,
            );
        }

        if layout.editor_pane.w > 0 {
            self.render_note_editor_pane(
                &mut buf,
                w,
                h,
                era,
                &layout,
                dark,
                card_bg,
                card_border,
                text_primary,
                accent,
            );
        }

        if self.delete_confirm_open {
            self.render_delete_modal(
                &mut buf,
                w,
                h,
                era,
                &layout,
                card_bg,
                card_border,
                text_primary,
                text_muted,
                accent,
                accent_text,
            );
        }

        buf
    }

    #[allow(clippy::too_many_arguments)]
    fn render_notes_list_pane(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        era: ThemeEra,
        layout: &UwpStickyLayout,
        bg: [u8; 4],
        card_bg: [u8; 4],
        card_border: [u8; 4],
        text_primary: [u8; 4],
        text_muted: [u8; 4],
        accent: [u8; 4],
    ) {
        let lp = layout.list_pane;
        fill_rect_rgba32(buf, w, h, lp, bg);
        if layout.split_active {
            fill_rect_rgba32(
                buf,
                w,
                h,
                UwpStickyRect::new(lp.x + lp.w - 1, lp.y, 1, lp.h),
                card_border,
            );
        }

        // Top header bar
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            era,
            ThemePart::Button,
            ControlState::Normal,
            UwpStickyRect::new(8, 8, 32, 28).to_theme_rect(),
            Some("+"),
            0,
        );
        draw_text_rgba32(
            buf,
            w,
            48,
            15,
            "Sticky Notes",
            text_primary,
            TextStyle::bold(14.0),
            lp.w - 48,
        );
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            era,
            ThemePart::Button,
            ControlState::Normal,
            UwpStickyRect::new(lp.w - 40, 8, 32, 28).to_theme_rect(),
            Some("*"),
            0,
        );

        // Search box
        let search_rect = UwpStickyRect::new(12, 50, lp.w - 54, 30);
        let search_border = if self.search_focused { accent } else { card_border };
        draw_card_rgba32(buf, w, h, search_rect, card_bg, search_border);
        let search_label = if self.search_query.is_empty() {
            "Search..."
        } else {
            &self.search_query
        };
        let search_color = if self.search_query.is_empty() {
            text_muted
        } else {
            text_primary
        };
        draw_text_rgba32(
            buf,
            w,
            search_rect.x + 8,
            search_rect.y + 8,
            search_label,
            search_color,
            TextStyle::regular(12.0),
            search_rect.x + search_rect.w - 6,
        );
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            era,
            ThemePart::Button,
            ControlState::Normal,
            UwpStickyRect::new(lp.w - 38, 50, 26, 30).to_theme_rect(),
            Some("X"),
            0,
        );

        // Color filter chips
        let all_rect = UwpStickyRect::new(12, 88, 32, 22);
        let all_border = if self.filter_color.is_none() {
            accent
        } else {
            card_border
        };
        draw_card_rgba32(buf, w, h, all_rect, card_bg, all_border);
        draw_text_rgba32(
            buf,
            w,
            all_rect.x + 6,
            all_rect.y + 5,
            "All",
            text_primary,
            TextStyle::regular(11.0),
            all_rect.x + all_rect.w - 2,
        );

        let mut fx = 50;
        for col in NoteColor::ALL {
            let pal = col.palette();
            let chip = UwpStickyRect::new(fx, 88, 22, 22);
            let border = if self.filter_color == Some(col) {
                accent
            } else {
                pal.border_rgba
            };
            draw_card_rgba32(buf, w, h, chip, pal.header_rgba, border);
            if self.filter_color == Some(col) {
                draw_rect_outline(buf, w, h, chip, accent, 2);
            }
            fx += 28;
        }

        // Visible note cards
        let visible = self.visible_note_indices();
        let mut card_y = 120;
        for &note_idx in &visible {
            if card_y + 76 > lp.h - 8 {
                break;
            }
            let note = &self.notes[note_idx];
            let pal = note.color.palette();
            let card_w = lp.w - 24;
            let card_rect = UwpStickyRect::new(12, card_y, card_w, 72);
            let is_active = note.id == self.active_note_id;
            let border = if is_active { accent } else { card_border };
            draw_card_rgba32(buf, w, h, card_rect, card_bg, border);
            // 4px color accent strip at top of card
            fill_rect_rgba32(
                buf,
                w,
                h,
                UwpStickyRect::new(card_rect.x + 1, card_rect.y + 1, card_rect.w - 2, 4),
                pal.header_rgba,
            );

            // Timestamp and pin/delete indicators
            draw_text_rgba32(
                buf,
                w,
                card_rect.x + 10,
                card_rect.y + 10,
                &note.modified_label,
                text_muted,
                TextStyle::regular(10.0),
                card_rect.x + card_w - 64,
            );
            let pin_label = if note.pinned { "P*" } else { "P" };
            draw_text_rgba32(
                buf,
                w,
                card_rect.x + card_w - 52,
                card_rect.y + 10,
                pin_label,
                if note.pinned { accent } else { text_muted },
                TextStyle::bold(10.0),
                card_rect.x + card_w - 30,
            );
            draw_text_rgba32(
                buf,
                w,
                card_rect.x + card_w - 22,
                card_rect.y + 10,
                "x",
                text_muted,
                TextStyle::bold(11.0),
                card_rect.x + card_w - 4,
            );

            // First two lines preview
            for (li, line) in note.lines.iter().take(2).enumerate() {
                let py = card_rect.y + 28 + (li as i32) * 18;
                let preview = if line.bulleted {
                    format!("* {}", line.text)
                } else {
                    line.text.clone()
                };
                let style = if li == 0 {
                    TextStyle::bold(12.0)
                } else {
                    TextStyle::regular(11.0)
                };
                let col_txt = if li == 0 { text_primary } else { text_muted };
                draw_text_rgba32(
                    buf,
                    w,
                    card_rect.x + 10,
                    py,
                    &preview,
                    col_txt,
                    style,
                    card_rect.x + card_w - 10,
                );
            }

            card_y += 80;
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn render_note_editor_pane(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        era: ThemeEra,
        layout: &UwpStickyLayout,
        dark: bool,
        card_bg: [u8; 4],
        card_border: [u8; 4],
        text_primary: [u8; 4],
        accent: [u8; 4],
    ) {
        let Some(note) = self.active_note() else {
            draw_text_rgba32(
                buf,
                w,
                layout.editor_pane.x + 24,
                layout.editor_pane.y + 60,
                "No note selected. Click + to create a sticky note.",
                text_primary,
                TextStyle::regular(13.0),
                layout.editor_pane.x + layout.editor_pane.w - 24,
            );
            return;
        };

        let pal = note.color.palette();
        let ex = layout.editor_pane.x;
        let ew = layout.editor_pane.w;

        // Colored note header bar
        fill_rect_rgba32(buf, w, h, layout.editor_header, pal.header_rgba);
        fill_rect_rgba32(
            buf,
            w,
            h,
            UwpStickyRect::new(ex, layout.editor_header.h - 1, ew, 1),
            pal.border_rgba,
        );

        let header_buttons = [
            (UwpStickyRect::new(ex + 8, 8, 30, 28), "+"),
            (UwpStickyRect::new(ex + 44, 8, 30, 28), "="),
            (
                UwpStickyRect::new(ex + ew - 108, 8, 30, 28),
                if note.pinned { "P*" } else { "P" },
            ),
            (UwpStickyRect::new(ex + ew - 72, 8, 30, 28), "..."),
            (UwpStickyRect::new(ex + ew - 36, 8, 30, 28), "X"),
        ];
        for (rect, label) in header_buttons {
            draw_text_rgba32(
                buf,
                w,
                rect.x + 8,
                rect.y + 7,
                label,
                pal.text_rgba,
                TextStyle::bold(12.0),
                rect.x + rect.w - 2,
            );
        }

        // Colored note body
        fill_rect_rgba32(buf, w, h, layout.editor_body, pal.body_rgba);
        let mut ly = layout.editor_body.y + 14;
        for (idx, line) in note.lines.iter().enumerate() {
            if ly + 24 > layout.editor_body.y + layout.editor_body.h {
                break;
            }
            if idx == note.active_line {
                let hi = if note.color == NoteColor::Charcoal {
                    [0x3E, 0x3E, 0x40, 0xFF]
                } else {
                    pal.header_rgba
                };
                fill_rect_rgba32(buf, w, h, UwpStickyRect::new(ex + 10, ly - 2, ew - 20, 22), hi);
            }

            let mut tx = ex + 16;
            if line.bulleted {
                // Draw bullet dot
                fill_rect_rgba32(buf, w, h, UwpStickyRect::new(tx + 2, ly + 7, 5, 5), pal.text_rgba);
                tx += 14;
            }
            let bold = (line.fmt & NOTE_FMT_BOLD) != 0;
            let italic = (line.fmt & NOTE_FMT_ITALIC) != 0;
            let style = TextStyle::new(13.0, bold, italic, false);
            draw_text_rgba32(buf, w, tx, ly + 2, &line.text, pal.text_rgba, style, ex + ew - 16);

            let text_w = measure_text_px(&line.text, style).min((ew - 36).max(0));
            if (line.fmt & NOTE_FMT_UNDERLINE) != 0 && text_w > 0 {
                fill_rect_rgba32(
                    buf,
                    w,
                    h,
                    UwpStickyRect::new(tx, ly + 16, text_w, 1),
                    pal.text_rgba,
                );
            }
            if (line.fmt & NOTE_FMT_STRIKE) != 0 && text_w > 0 {
                fill_rect_rgba32(
                    buf,
                    w,
                    h,
                    UwpStickyRect::new(tx, ly + 9, text_w, 1),
                    pal.text_rgba,
                );
            }
            ly += 26;
        }

        if note.has_image && ly + 64 <= layout.editor_body.y + layout.editor_body.h {
            let img_rect = UwpStickyRect::new(ex + 16, ly + 4, (ew - 32).min(240), 56);
            draw_card_rgba32(buf, w, h, img_rect, pal.header_rgba, pal.border_rgba);
            draw_text_rgba32(
                buf,
                w,
                img_rect.x + 12,
                img_rect.y + 20,
                "[Attached image]",
                pal.muted_rgba,
                TextStyle::regular(11.0),
                img_rect.x + img_rect.w - 8,
            );
        }

        // Bottom formatting toolbar
        if self.settings.show_toolbar && layout.editor_toolbar.h > 0 {
            fill_rect_rgba32(buf, w, h, layout.editor_toolbar, pal.header_rgba);
            fill_rect_rgba32(
                buf,
                w,
                h,
                UwpStickyRect::new(ex, layout.editor_toolbar.y, ew, 1),
                pal.border_rgba,
            );
            let ty = layout.editor_toolbar.y + 6;
            let cur_bullet = note
                .lines
                .get(note.active_line)
                .map(|l| l.bulleted)
                .unwrap_or(false);
            let fmt_buttons = [
                (
                    UwpStickyRect::new(ex + 10, ty, 30, 28),
                    "B",
                    (note.active_fmt & NOTE_FMT_BOLD) != 0,
                ),
                (
                    UwpStickyRect::new(ex + 44, ty, 30, 28),
                    "I",
                    (note.active_fmt & NOTE_FMT_ITALIC) != 0,
                ),
                (
                    UwpStickyRect::new(ex + 78, ty, 30, 28),
                    "U",
                    (note.active_fmt & NOTE_FMT_UNDERLINE) != 0,
                ),
                (
                    UwpStickyRect::new(ex + 112, ty, 34, 28),
                    "ab",
                    (note.active_fmt & NOTE_FMT_STRIKE) != 0,
                ),
                (UwpStickyRect::new(ex + 150, ty, 34, 28), "*=", cur_bullet),
                (UwpStickyRect::new(ex + 188, ty, 34, 28), "Img", note.has_image),
            ];
            for (rect, label, active) in fmt_buttons {
                if active {
                    draw_card_rgba32(buf, w, h, rect, pal.body_rgba, pal.text_rgba);
                }
                draw_text_rgba32(
                    buf,
                    w,
                    rect.x + 8,
                    rect.y + 7,
                    label,
                    pal.text_rgba,
                    TextStyle::bold(11.0),
                    rect.x + rect.w - 2,
                );
            }

            let status = format!("{}w", note.word_count());
            if ew > 260 {
                draw_text_rgba32(
                    buf,
                    w,
                    ex + ew - 56,
                    ty + 8,
                    &status,
                    pal.muted_rgba,
                    TextStyle::regular(11.0),
                    ex + ew - 8,
                );
            }
        }

        // Overflow color picker menu overlay
        if self.menu_open && layout.color_menu.w > 0 {
            let cm = layout.color_menu;
            draw_card_rgba32(buf, w, h, cm, card_bg, card_border);
            let sw = cm.w / NOTE_COLOR_COUNT as i32;
            for (c, col) in NoteColor::ALL.iter().enumerate() {
                let sp = col.palette();
                let r = UwpStickyRect::new(cm.x + c as i32 * sw, cm.y, sw, 40);
                fill_rect_rgba32(buf, w, h, r, sp.header_rgba);
                if *col == note.color {
                    draw_text_rgba32(
                        buf,
                        w,
                        r.x + sw / 2 - 4,
                        r.y + 13,
                        "v",
                        sp.text_rgba,
                        TextStyle::bold(12.0),
                        r.x + r.w,
                    );
                }
            }
            let menu_text_col = if dark {
                [0xF3, 0xF3, 0xF3, 0xFF]
            } else {
                [0x1C, 0x1C, 0x1C, 0xFF]
            };
            draw_theme_text_rgba32(
                buf,
                w,
                era,
                ControlState::Normal,
                cm.x + 14,
                cm.y + 54,
                "Notes list",
                Some(menu_text_col),
                cm.x + cm.w - 10,
            );
            draw_theme_text_rgba32(
                buf,
                w,
                era,
                ControlState::Normal,
                cm.x + 14,
                cm.y + 84,
                "Delete note",
                Some([0xE8, 0x4A, 0x5F, 0xFF]),
                cm.x + cm.w - 10,
            );
            let _ = accent;
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn render_settings_page(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        era: ThemeEra,
        layout: &UwpStickyLayout,
        card_bg: [u8; 4],
        card_border: [u8; 4],
        text_primary: [u8; 4],
        text_muted: [u8; 4],
        accent: [u8; 4],
        accent_text: [u8; 4],
    ) {
        draw_action_button(
            buf,
            w,
            h,
            era,
            UwpStickyRect::new(16, 12, 84, 30),
            "< Back",
            false,
            accent,
            accent_text,
        );
        draw_text_rgba32(
            buf,
            w,
            24,
            58,
            "Settings",
            text_primary,
            TextStyle::bold(20.0),
            layout.width - 24,
        );
        draw_text_rgba32(
            buf,
            w,
            24,
            90,
            "Color mode",
            text_muted,
            TextStyle::regular(12.0),
            layout.width - 24,
        );
        draw_action_button(
            buf,
            w,
            h,
            era,
            UwpStickyRect::new(24, 112, 110, 32),
            "Win11 Dark",
            self.settings.theme == StickyTheme::Win11Dark,
            accent,
            accent_text,
        );
        draw_action_button(
            buf,
            w,
            h,
            era,
            UwpStickyRect::new(144, 112, 110, 32),
            "Win11 Light",
            self.settings.theme == StickyTheme::Win11Light,
            accent,
            accent_text,
        );
        draw_action_button(
            buf,
            w,
            h,
            era,
            UwpStickyRect::new(264, 112, 118, 32),
            "Win10 Fluent",
            self.settings.theme == StickyTheme::Win10Light,
            accent,
            accent_text,
        );

        let toggles = [
            (174, "Confirm before deleting", self.settings.confirm_delete),
            (218, "Enable insights", self.settings.enable_insights),
            (262, "Show formatting toolbar", self.settings.show_toolbar),
        ];
        for (ty, label, checked) in toggles {
            draw_card_rgba32(
                buf,
                w,
                h,
                UwpStickyRect::new(24, ty, (layout.width - 48).min(420), 36),
                card_bg,
                card_border,
            );
            draw_toggle_switch(
                buf,
                w,
                h,
                UwpStickyRect::new(34, ty + 6, 46, 24),
                checked,
                accent,
                card_border,
            );
            draw_theme_text_rgba32(
                buf,
                w,
                era,
                ControlState::Normal,
                92,
                ty + 11,
                label,
                Some(text_primary),
                layout.width - 32,
            );
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn render_delete_modal(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        era: ThemeEra,
        layout: &UwpStickyLayout,
        card_bg: [u8; 4],
        card_border: [u8; 4],
        text_primary: [u8; 4],
        text_muted: [u8; 4],
        accent: [u8; 4],
        accent_text: [u8; 4],
    ) {
        // Dim background
        for px in buf.chunks_exact_mut(4) {
            px[0] /= 2;
            px[1] /= 2;
            px[2] /= 2;
        }
        let m = layout.delete_modal;
        draw_card_rgba32(buf, w, h, m, card_bg, card_border);
        draw_text_rgba32(
            buf,
            w,
            m.x + 20,
            m.y + 20,
            "Do you want to delete this note?",
            text_primary,
            TextStyle::bold(14.0),
            m.x + m.w - 20,
        );
        draw_text_rgba32(
            buf,
            w,
            m.x + 20,
            m.y + 44,
            "This action cannot be undone.",
            text_muted,
            TextStyle::regular(11.0),
            m.x + m.w - 20,
        );
        let cb = UwpStickyRect::new(m.x + 20, m.y + 76, 16, 16);
        draw_card_rgba32(
            buf,
            w,
            h,
            cb,
            if self.delete_dont_ask { accent } else { card_bg },
            card_border,
        );
        draw_text_rgba32(
            buf,
            w,
            m.x + 44,
            m.y + 78,
            "Don't ask me again",
            text_primary,
            TextStyle::regular(12.0),
            m.x + m.w - 20,
        );
        draw_action_button(
            buf,
            w,
            h,
            era,
            UwpStickyRect::new(m.x + 20, m.y + 114, 130, 34),
            "Delete",
            true,
            [0xD1, 0x34, 0x38, 0xFF],
            [0xFF, 0xFF, 0xFF, 0xFF],
        );
        draw_action_button(
            buf,
            w,
            h,
            era,
            UwpStickyRect::new(m.x + 168, m.y + 114, 132, 34),
            "Cancel",
            false,
            accent,
            accent_text,
        );
    }
}

// ---------------------------------------------------------------------------
// Software RGBA32 drawing primitives
// ---------------------------------------------------------------------------

fn fill_rect_rgba32(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    r: UwpStickyRect,
    color: [u8; 4],
) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(stride_px as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(height_px as i32).max(0) as usize;
    for y in y0..y1 {
        let row = y * stride_px * 4;
        for x in x0..x1 {
            let off = row + x * 4;
            buf[off..off + 4].copy_from_slice(&color);
        }
    }
}

fn draw_rect_outline(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    r: UwpStickyRect,
    color: [u8; 4],
    thickness: i32,
) {
    fill_rect_rgba32(buf, stride_px, height_px, UwpStickyRect::new(r.x, r.y, r.w, thickness), color);
    fill_rect_rgba32(
        buf,
        stride_px,
        height_px,
        UwpStickyRect::new(r.x, r.y + r.h - thickness, r.w, thickness),
        color,
    );
    fill_rect_rgba32(buf, stride_px, height_px, UwpStickyRect::new(r.x, r.y, thickness, r.h), color);
    fill_rect_rgba32(
        buf,
        stride_px,
        height_px,
        UwpStickyRect::new(r.x + r.w - thickness, r.y, thickness, r.h),
        color,
    );
}

fn draw_card_rgba32(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    r: UwpStickyRect,
    fill: [u8; 4],
    border: [u8; 4],
) {
    fill_rect_rgba32(buf, stride_px, height_px, r, fill);
    draw_rect_outline(buf, stride_px, height_px, r, border, 1);
}

#[allow(clippy::too_many_arguments)]
fn draw_action_button(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    era: ThemeEra,
    rect: UwpStickyRect,
    label: &str,
    primary: bool,
    accent: [u8; 4],
    accent_text: [u8; 4],
) {
    if primary {
        fill_rect_rgba32(buf, stride_px, height_px, rect, accent);
        draw_text_rgba32(
            buf,
            stride_px,
            rect.x + 10,
            rect.y + (rect.h - 12) / 2,
            label,
            accent_text,
            TextStyle::bold(12.0),
            rect.x + rect.w - 4,
        );
    } else {
        draw_theme_background_rgba32(
            buf,
            stride_px,
            height_px,
            era,
            ThemePart::Button,
            ControlState::Normal,
            rect.to_theme_rect(),
            Some(label),
            0,
        );
    }
}

fn draw_toggle_switch(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    rect: UwpStickyRect,
    on: bool,
    accent: [u8; 4],
    border: [u8; 4],
) {
    let track_fill = if on { accent } else { [0x3A, 0x3A, 0x3E, 0xFF] };
    draw_card_rgba32(buf, stride_px, height_px, rect, track_fill, border);
    let knob = (rect.h - 8).max(8);
    let kx = if on {
        rect.x + rect.w - knob - 4
    } else {
        rect.x + 4
    };
    let ky = rect.y + (rect.h - knob) / 2;
    fill_rect_rgba32(
        buf,
        stride_px,
        height_px,
        UwpStickyRect::new(kx, ky, knob, knob),
        [0xFF, 0xFF, 0xFF, 0xFF],
    );
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn specs_menus_and_accelerators_are_complete() {
        assert_eq!(ALL_DIALOG_SPECS.len(), 4);
        assert_eq!(ALL_MENU_TREES.len(), 2);
        assert!(UWP_STICKY_ACCELERATORS.len() >= 10);
        for spec in ALL_DIALOG_SPECS {
            assert!(!spec.controls.is_empty());
        }
        assert_eq!(NoteColor::ALL.len(), 7);
        for col in NoteColor::ALL {
            assert_eq!(col.palette().header_rgba[3], 0xFF);
            assert_eq!(col.palette().body_rgba[3], 0xFF);
        }
    }

    #[test]
    fn create_switch_color_pin_and_filter_notes() {
        let mut app = Win11StickyNotesUwpRecomp::new();
        assert_eq!(app.notes.len(), 6);
        assert_eq!(app.active_note().unwrap().color, NoteColor::Yellow);

        // Open overflow menu and switch active note to Charcoal.
        assert!(app.dispatch_command(IDC_NOTE_MENU));
        assert!(app.menu_open);
        assert!(app.dispatch_command(IDC_COLOR_PICK_BASE + NoteColor::Charcoal as u32));
        assert!(!app.menu_open);
        assert_eq!(app.active_note().unwrap().color, NoteColor::Charcoal);

        // Filter by Pink: only Note 3 matches.
        assert!(app.dispatch_command(IDC_FILTER_COLOR_BASE + NoteColor::Pink as u32));
        let vis = app.visible_note_indices();
        assert_eq!(vis.len(), 1);
        assert_eq!(app.notes[vis[0]].color, NoteColor::Pink);

        // Clear filter and search case-insensitively.
        assert!(app.dispatch_command(IDC_FILTER_ALL));
        assert!(app.dispatch_command(IDC_SEARCH_EDIT));
        app.type_str("checklist");
        let vis_search = app.visible_note_indices();
        assert_eq!(vis_search.len(), 1);
        assert_eq!(app.notes[vis_search[0]].id, 2);

        // Clear search and create a new note.
        assert!(app.dispatch_command(IDC_SEARCH_CLEAR));
        assert!(app.dispatch_command(IDC_LIST_NEW_NOTE));
        assert_eq!(app.notes.len(), 7);
        assert_eq!(app.active_note().unwrap().id, 7);
    }

    #[test]
    fn rich_text_formatting_and_bullet_list_auto_continuation() {
        let mut app = Win11StickyNotesUwpRecomp::new();
        let new_id = app.create_note(NoteColor::Green).expect("create note");
        assert_eq!(app.active_note_id, new_id);

        // Enable bold + italic and type heading.
        assert!(app.dispatch_command(IDC_FMT_BOLD));
        assert!(app.dispatch_command(IDC_FMT_ITALIC));
        app.type_str("Sprint Plan");
        let n = app.active_note().unwrap();
        assert_eq!(n.lines[0].text, "Sprint Plan");
        assert_eq!(n.lines[0].fmt, NOTE_FMT_BOLD | NOTE_FMT_ITALIC);

        // Start a bulleted list on line 2 and verify Enter auto-continues bullets.
        assert!(app.insert_newline());
        assert!(app.dispatch_command(IDC_FMT_BOLD)); // turn off bold
        assert!(app.dispatch_command(IDC_FMT_ITALIC)); // turn off italic
        assert!(app.dispatch_command(IDC_FMT_BULLET));
        app.type_str("Item one");
        assert!(app.insert_newline());
        app.type_str("Item two");
        assert!(app.insert_newline());
        // Pressing Enter on an empty bulleted line exits bullet mode.
        assert!(app.active_note().unwrap().lines[3].bulleted);
        assert!(app.insert_newline());
        assert!(!app.active_note().unwrap().lines[3].bulleted);

        // Underline and strikethrough toggles.
        assert!(app.dispatch_command(IDC_FMT_UNDERLINE));
        assert!(app.dispatch_command(IDC_FMT_STRIKE));
        let n = app.active_note().unwrap();
        assert_eq!(n.lines[3].fmt, NOTE_FMT_UNDERLINE | NOTE_FMT_STRIKE);
        assert_eq!(n.word_count(), 6);

        // Backspace removes empty line and moves up.
        assert!(app.backspace());
        assert_eq!(app.active_note().unwrap().lines.len(), 3);
    }

    #[test]
    fn delete_confirmation_modal_and_dont_ask_again() {
        let mut app = Win11StickyNotesUwpRecomp::new();
        assert!(app.settings.confirm_delete);
        let initial_count = app.notes.len();

        // Request delete opens confirmation modal without deleting yet.
        assert!(app.dispatch_command(IDC_MENU_DELETE_NOTE));
        assert!(app.delete_confirm_open);
        assert_eq!(app.notes.len(), initial_count);

        // Cancel closes modal and preserves note.
        assert!(app.dispatch_command(IDC_DEL_CONFIRM_NO));
        assert!(!app.delete_confirm_open);
        assert_eq!(app.notes.len(), initial_count);

        // Request delete again, check "Don't ask me again", confirm.
        assert!(app.dispatch_command(IDC_MENU_DELETE_NOTE));
        assert!(app.dispatch_command(IDC_DEL_DONT_ASK));
        assert!(app.delete_dont_ask);
        assert!(app.dispatch_command(IDC_DEL_CONFIRM_YES));
        assert!(!app.delete_confirm_open);
        assert!(!app.settings.confirm_delete);
        assert_eq!(app.notes.len(), initial_count - 1);

        // Next delete happens immediately without modal.
        assert!(app.dispatch_command(IDC_MENU_DELETE_NOTE));
        assert!(!app.delete_confirm_open);
        assert_eq!(app.notes.len(), initial_count - 2);
    }

    #[test]
    fn wndproc_shortcuts_hit_test_dialog_tree_and_rgba32_render() {
        let mut app = Win11StickyNotesUwpRecomp::new();
        assert_eq!(app.wndproc(UWP_WM_SIZE, 0, (600 << 16) | 880), 0);
        assert_eq!((app.width, app.height), (880, 600));

        // Hit-test the overflow menu button and click via WM_LBUTTONDOWN.
        let layout = app.compute_layout();
        assert!(layout.split_active);
        let menu_hit = layout
            .hits
            .iter()
            .find(|h| h.control_id == IDC_NOTE_MENU)
            .expect("menu hit region");
        let cx = menu_hit.rect.x + 8;
        let cy = menu_hit.rect.y + 8;
        assert_eq!(app.hit_test(cx, cy), Some(IDC_NOTE_MENU));
        assert_eq!(
            app.wndproc(UWP_WM_LBUTTONDOWN, 0, ((cy as i64) << 16) | (cx as i64)),
            0
        );
        assert!(app.menu_open);

        // Escape closes menu; Ctrl+N creates a note; WM_CHAR types; Ctrl+B toggles bold.
        assert_eq!(app.wndproc(UWP_WM_KEYDOWN, UWP_VK_ESCAPE as u64, 0), 0);
        assert!(!app.menu_open);
        assert_eq!(
            app.wndproc(UWP_WM_KEYDOWN, UWP_VK_N as u64, UWP_KEY_MOD_CTRL as i64),
            0
        );
        assert_eq!(app.wndproc(UWP_WM_CHAR, b'O' as u64, 0), 0);
        assert_eq!(app.wndproc(UWP_WM_CHAR, b'K' as u64, 0), 0);
        assert_eq!(
            app.wndproc(UWP_WM_KEYDOWN, UWP_VK_B as u64, UWP_KEY_MOD_CTRL as i64),
            0
        );
        assert_eq!(app.wndproc(UWP_WM_TIMER, UWP_TIMER_ID_SYNC as u64, 0), 0);
        assert_eq!(app.sync_ticks, 1);

        // Dialog tree reflects live note text and bold state.
        let tree = app.dialog_tree();
        assert_eq!(tree.get_dlg_item_text(IDC_NOTE_EDITOR_BODY), Some("OK"));
        let bold_ctrl = tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_FMT_BOLD)
            .expect("bold control");
        assert!(bold_ctrl.checked);

        // Render every view and verify all produce non-empty distinct RGBA32 frames.
        let mut prev: Option<Vec<u8>> = None;
        for view in StickyView::ALL {
            app.view = view;
            let (rw, rh, rgba) = app.render_rgba32();
            assert_eq!(rgba.len(), (rw * rh * 4) as usize);
            assert!(rgba.iter().any(|&b| b != 0));
            if let Some(p) = &prev {
                assert_ne!(p, &rgba, "view {view:?} should render distinctly");
            }
            prev = Some(rgba);
        }

        // Render all 7 note colors in NoteEditor view and verify every color is distinct.
        app.view = StickyView::NoteEditor;
        let mut color_frames = Vec::new();
        for col in NoteColor::ALL {
            app.active_note_mut().unwrap().color = col;
            let frame = app.render_rgba32_sized(420, 420);
            assert!(!color_frames.contains(&frame), "color {col:?} should render uniquely");
            color_frames.push(frame);
        }

        // Verify dark vs light theme renders distinctly on Settings page.
        app.view = StickyView::Settings;
        let dark_frame = app.render_rgba32_sized(640, 480);
        app.dispatch_command(IDC_SET_THEME_LIGHT);
        let light_frame = app.render_rgba32_sized(640, 480);
        assert_ne!(dark_frame, light_frame);
    }

    #[test]
    fn interactive_new_delete_typing_color_swatches_and_host_truetype_render() {
        use std::cell::Cell;
        use crate::ported::text_render::install_host_text_renderer;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = Win11StickyNotesUwpRecomp::new();
        assert_eq!(app.wndproc(UWP_WM_SIZE, 0, (600 << 16) | 880), 0);
        let initial_count = app.notes.len();

        let click_control = |app: &mut Win11StickyNotesUwpRecomp, ctrl_id: u32| -> bool {
            let layout = app.compute_layout();
            let Some(hit) = layout.hits.iter().find(|h| h.control_id == ctrl_id) else {
                return false;
            };
            let cx = hit.rect.x + (hit.rect.w / 2).max(1);
            let cy = hit.rect.y + (hit.rect.h / 2).max(1);
            app.wndproc(
                UWP_WM_LBUTTONDOWN,
                0,
                ((cy as i64) << 16) | ((cx as i64) & 0xFFFF),
            ) == 0
        };

        // Click '+' new note button
        assert!(click_control(&mut app, IDC_NOTE_NEW));
        assert_eq!(app.notes.len(), initial_count + 1);
        let before_typing = app.render_rgba32_sized(880, 600);

        // Live text typing via WM_CHAR + WM_KEYDOWN
        for ch in "Buy milk".chars() {
            assert_eq!(app.wndproc(UWP_WM_CHAR, ch as u64, 0), 0);
        }
        assert_eq!(app.active_note().unwrap().lines[0].text, "Buy milk");
        let after_typing = app.render_rgba32_sized(880, 600);
        assert_ne!(before_typing, after_typing);

        // Switch through Yellow, Green, Pink, Blue, Purple swatches via mouse click
        let target_colors = [
            NoteColor::Yellow,
            NoteColor::Green,
            NoteColor::Pink,
            NoteColor::Blue,
            NoteColor::Purple,
        ];
        let mut swatch_frames = Vec::new();
        for col in target_colors {
            assert!(click_control(&mut app, IDC_NOTE_MENU));
            assert!(app.menu_open);
            assert!(click_control(&mut app, IDC_COLOR_PICK_BASE + col as u32));
            assert!(!app.menu_open);
            assert_eq!(app.active_note().unwrap().color, col);
            let frame = app.render_rgba32_sized(880, 600);
            assert!(!swatch_frames.contains(&frame));
            swatch_frames.push(frame);
        }

        // Click card 'x' delete button and confirm deletion
        let count_before_del = app.notes.len();
        assert!(click_control(&mut app, IDC_NOTE_CARD_DELETE_BASE));
        assert!(app.delete_confirm_open);
        assert!(click_control(&mut app, IDC_DEL_CONFIRM_YES));
        assert!(!app.delete_confirm_open);
        assert_eq!(app.notes.len(), count_before_del - 1);

        // Verify host TrueType text renderer is invoked during render_rgba32_sized
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32_sized(880, 600);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
