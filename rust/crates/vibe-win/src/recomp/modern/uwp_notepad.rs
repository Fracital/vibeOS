//! Reassembled Windows 11 Tabbed UWP Notepad (`Notepad.exe`, x64, WinUI 3 / Mica).
//!
//! Direct 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/uwp/uwp_notepad.c`,
//! modeling `Microsoft.WindowsNotepad_8wekyb3d8bbwe` (version `11.2405.13.0`):
//! - Mica tab strip with rounded tabs, unsaved dot indicator, per-tab close button,
//!   `+` new tab button, and Win11 caption controls
//! - File / Edit / View menu bar with dropdown menus and right-aligned Settings gear
//! - Floating rounded Find / Replace card (compact Find and expanded Replace modes,
//!   Match case, Wrap around, match counter, Replace, Replace All)
//! - Multi-tab text editor with undo/redo, clipboard, selection, Go To Line, zoom,
//!   line endings (CRLF/LF/CR), encodings (UTF-8, UTF-8 with BOM, UTF-16 LE/BE, ANSI),
//!   and Ln/Col/Character-count status bar
//! - Authentic `RecompDialogSpec`, `RecompMenuItem`, `RecompAccel`, `RecompDialogTree`,
//!   and `uxtheme` (`ThemeEra::Win11WinUi3`) RGBA32 software rendering.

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
// Authentic PE / UWP package metadata for Windows 11 Notepad.exe
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "Notepad.exe";
pub const PE_ORIGINAL_NAME: &str = "Notepad.exe";
pub const PE_PACKAGE_FAMILY: &str = "Microsoft.WindowsNotepad_8wekyb3d8bbwe";
pub const PE_PRODUCT_NAME: &str = "Windows Notepad";
pub const PE_FILE_VERSION: &str = "11.2405.13.0";
pub const PE_PRODUCT_VERSION: &str = "11.2405.13.0";
pub const PE_FILE_DESCRIPTION: &str = "Windows Notepad";
pub const PE_COMPANY_NAME: &str = "Microsoft Corporation";
pub const PE_LEGAL_COPYRIGHT: &str = "Copyright (C) Microsoft Corporation. All rights reserved.";
pub const PE_EDITION_TAG: &str = "Win11 23H2 Fluent Mica";
pub const PE_ARCH: &str = "x64";
pub const PE_MACHINE: u16 = 0x8664;
pub const PE_SUBSYSTEM: u16 = 2; // IMAGE_SUBSYSTEM_WINDOWS_GUI

pub const CLASS_NOTEPAD_FRAME: &str = "Notepad";
pub const CLASS_TAB_STRIP: &str = "NotepadTabStrip";
pub const CLASS_RICHEDIT_HOST: &str = "RichEditD2DPT";

pub const IMPORT_DLLS: &[&str] = &[
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "dwmapi.dll",
    "uxtheme.dll",
    "ole32.dll",
    "SHELL32.dll",
    "SHLWAPI.dll",
    "d3d11.dll",
    "dxgi.dll",
    "dwrite.dll",
    "Microsoft.UI.Xaml.dll",
];

// ---------------------------------------------------------------------------
// Win32 message, style, menu, and virtual key constants
// ---------------------------------------------------------------------------

pub const UWP_WM_SIZE: u32 = 0x0005;
pub const UWP_WM_CLOSE: u32 = 0x0010;
pub const UWP_WM_KEYDOWN: u32 = 0x0100;
pub const UWP_WM_CHAR: u32 = 0x0102;
pub const UWP_WM_COMMAND: u32 = 0x0111;
pub const UWP_WM_LBUTTONDOWN: u32 = 0x0201;

pub const UWP_VK_BACK: u32 = 0x08;
pub const UWP_VK_TAB: u32 = 0x09;
pub const UWP_VK_RETURN: u32 = 0x0D;
pub const UWP_VK_ESCAPE: u32 = 0x1B;
pub const UWP_VK_LEFT: u32 = 0x25;
pub const UWP_VK_UP: u32 = 0x26;
pub const UWP_VK_RIGHT: u32 = 0x27;
pub const UWP_VK_DOWN: u32 = 0x28;
pub const UWP_VK_DELETE: u32 = 0x2E;
pub const UWP_VK_F3: u32 = 0x72;
pub const UWP_VK_F5: u32 = 0x74;

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_POPUP: u32 = 0x8000_0000;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_GROUPBOX: u32 = 0x0000_0007;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const CBS_DROPDOWNLIST: u32 = 0x0000_0003;

const STYLE_DIALOG_MODAL: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT;
const STYLE_DIALOG_FLYOUT: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_SETFONT;
const STYLE_BUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON;
const STYLE_DEFBUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON;
const STYLE_CHECKBOX: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX;
const STYLE_GROUPBOX: u32 = WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX;
const STYLE_STATIC: u32 = WS_CHILD | WS_VISIBLE;
const STYLE_EDIT: u32 = WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL;
const STYLE_COMBO: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST;

pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

pub const VK_OEM_PLUS: u16 = 0xBB;
pub const VK_OEM_MINUS: u16 = 0xBD;

// ---------------------------------------------------------------------------
// Command IDs (identical to recomp-c/uwp/uwp_notepad.c)
// ---------------------------------------------------------------------------

pub const IDM_FILE_NEW_TAB: u32 = 1001;
pub const IDM_FILE_NEW_WINDOW: u32 = 1002;
pub const IDM_FILE_OPEN: u32 = 1003;
pub const IDM_FILE_SAVE: u32 = 1004;
pub const IDM_FILE_SAVE_AS: u32 = 1005;
pub const IDM_FILE_SAVE_ALL: u32 = 1006;
pub const IDM_FILE_PAGE_SETUP: u32 = 1007;
pub const IDM_FILE_PRINT: u32 = 1008;
pub const IDM_FILE_CLOSE_TAB: u32 = 1009;
pub const IDM_FILE_CLOSE_WINDOW: u32 = 1010;
pub const IDM_FILE_EXIT: u32 = 1011;
pub const IDM_TAB_NEXT: u32 = 1012;
pub const IDM_TAB_PREV: u32 = 1013;

pub const IDM_EDIT_UNDO: u32 = 2001;
pub const IDM_EDIT_REDO: u32 = 2002;
pub const IDM_EDIT_CUT: u32 = 2003;
pub const IDM_EDIT_COPY: u32 = 2004;
pub const IDM_EDIT_PASTE: u32 = 2005;
pub const IDM_EDIT_DELETE: u32 = 2006;
pub const IDM_EDIT_FIND: u32 = 2007;
pub const IDM_EDIT_FIND_NEXT: u32 = 2008;
pub const IDM_EDIT_FIND_PREV: u32 = 2009;
pub const IDM_EDIT_REPLACE: u32 = 2010;
pub const IDM_EDIT_GOTO: u32 = 2011;
pub const IDM_EDIT_SELECT_ALL: u32 = 2012;
pub const IDM_EDIT_TIME_DATE: u32 = 2013;
pub const IDM_EDIT_FONT: u32 = 2014;

pub const IDM_VIEW_ZOOM_IN: u32 = 3001;
pub const IDM_VIEW_ZOOM_OUT: u32 = 3002;
pub const IDM_VIEW_ZOOM_RESTORE: u32 = 3003;
pub const IDM_VIEW_STATUS_BAR: u32 = 3004;
pub const IDM_VIEW_WORD_WRAP: u32 = 3005;

pub const IDM_OPEN_SETTINGS: u32 = 4001;
pub const IDM_CLOSE_SETTINGS: u32 = 4002;
pub const IDM_THEME_LIGHT: u32 = 4010;
pub const IDM_THEME_DARK: u32 = 4011;
pub const IDM_THEME_SYSTEM: u32 = 4012;
pub const IDM_EOL_CRLF: u32 = 4020;
pub const IDM_EOL_LF: u32 = 4021;
pub const IDM_EOL_CR: u32 = 4022;
pub const IDM_ENC_UTF8: u32 = 4030;
pub const IDM_ENC_UTF8_BOM: u32 = 4031;
pub const IDM_ENC_UTF16_LE: u32 = 4032;
pub const IDM_ENC_UTF16_BE: u32 = 4033;
pub const IDM_ENC_ANSI: u32 = 4034;
pub const IDM_ABOUT: u32 = 4040;

// ---------------------------------------------------------------------------
// Dialog and Control IDs (identical to recomp-c/uwp/uwp_notepad.c)
// ---------------------------------------------------------------------------

pub const IDD_FIND_REPLACE: u32 = 5001;
pub const IDD_GOTO_LINE: u32 = 5002;
pub const IDD_SETTINGS_PAGE: u32 = 5003;
pub const IDD_UNSAVED_PROMPT: u32 = 5004;
pub const IDD_ABOUT_NOTEPAD: u32 = 5005;

pub const ID_NONE: u32 = 0;
pub const ID_OK: u32 = 1;
pub const ID_CANCEL: u32 = 2;

pub const ID_TAB_ADD_BTN: u32 = 6001;
pub const ID_TAB_ITEM_BASE: u32 = 6100;
pub const ID_TAB_CLOSE_BASE: u32 = 6200;

pub const ID_MENU_FILE: u32 = 6301;
pub const ID_MENU_EDIT: u32 = 6302;
pub const ID_MENU_VIEW: u32 = 6303;
pub const ID_BTN_SETTINGS_GEAR: u32 = 6304;
pub const ID_CAPTION_MINIMIZE: u32 = 6310;
pub const ID_CAPTION_MAXIMIZE: u32 = 6311;
pub const ID_CAPTION_CLOSE: u32 = 6312;

pub const ID_EDITOR_CANVAS: u32 = 6401;

pub const ID_FIND_EDIT: u32 = 6501;
pub const ID_FIND_PREV_BTN: u32 = 6502;
pub const ID_FIND_NEXT_BTN: u32 = 6503;
pub const ID_FIND_EXPAND_REPLACE_BTN: u32 = 6504;
pub const ID_FIND_CLOSE_BTN: u32 = 6505;
pub const ID_FIND_MATCH_CASE: u32 = 6506;
pub const ID_FIND_WRAP_AROUND: u32 = 6507;
pub const ID_REPLACE_EDIT: u32 = 6508;
pub const ID_REPLACE_ONE_BTN: u32 = 6509;
pub const ID_REPLACE_ALL_BTN: u32 = 6510;

pub const ID_STATUS_LN_COL: u32 = 6601;
pub const ID_STATUS_CHAR_COUNT: u32 = 6602;
pub const ID_STATUS_ZOOM: u32 = 6603;
pub const ID_STATUS_EOL: u32 = 6604;
pub const ID_STATUS_ENCODING: u32 = 6605;

pub const ID_GOTO_LINE_EDIT: u32 = 6701;
pub const ID_GOTO_OK_BTN: u32 = 6702;
pub const ID_GOTO_CANCEL_BTN: u32 = 6703;

pub const ID_SETTINGS_BACK_BTN: u32 = 6801;
pub const ID_SETTINGS_THEME_COMBO: u32 = 6802;
pub const ID_SETTINGS_FONT_FAMILY: u32 = 6803;
pub const ID_SETTINGS_FONT_STYLE: u32 = 6804;
pub const ID_SETTINGS_FONT_SIZE: u32 = 6805;
pub const ID_SETTINGS_WORD_WRAP_TOGGLE: u32 = 6806;
pub const ID_SETTINGS_STATUS_BAR_TOGGLE: u32 = 6807;
pub const ID_SETTINGS_OPENING_BEHAVIOR: u32 = 6808;

pub const ID_UNSAVED_SAVE_BTN: u32 = 6901;
pub const ID_UNSAVED_DONTSAVE_BTN: u32 = 6902;
pub const ID_UNSAVED_CANCEL_BTN: u32 = 6903;

// ---------------------------------------------------------------------------
// Layout geometry constants (identical to recomp-c/uwp/uwp_notepad.c)
// ---------------------------------------------------------------------------

pub const UWP_MAX_TABS: usize = 16;
pub const UWP_TAB_STRIP_HEIGHT: i32 = 40;
pub const UWP_MENU_BAR_HEIGHT: i32 = 32;
pub const UWP_STATUS_BAR_HEIGHT: i32 = 28;
pub const UWP_APP_ICON_PAD_LEFT: i32 = 12;
pub const UWP_APP_ICON_WIDTH: i32 = 28;
pub const UWP_TAB_MIN_WIDTH: i32 = 120;
pub const UWP_TAB_MAX_WIDTH: i32 = 240;
pub const UWP_TAB_HEIGHT: i32 = 32;
pub const UWP_TAB_TOP_MARGIN: i32 = 8;
pub const UWP_TAB_GAP: i32 = 4;
pub const UWP_TAB_CLOSE_SIZE: i32 = 20;
pub const UWP_ADD_BTN_SIZE: i32 = 28;
pub const UWP_CAPTION_BTN_WIDTH: i32 = 46;
pub const UWP_MENU_ITEM_WIDTH: i32 = 48;
pub const UWP_SETTINGS_GEAR_SIZE: i32 = 28;
pub const UWP_FIND_BAR_WIDTH: i32 = 420;
pub const UWP_FIND_BAR_HEIGHT_COMPACT: i32 = 46;
pub const UWP_FIND_BAR_HEIGHT_REPLACE: i32 = 86;
pub const UWP_FIND_BAR_MARGIN_RIGHT: i32 = 16;
pub const UWP_FIND_BAR_MARGIN_TOP: i32 = 8;
pub const UWP_ZOOM_MIN: i32 = 10;
pub const UWP_ZOOM_MAX: i32 = 500;
pub const UWP_ZOOM_STEP: i32 = 10;
pub const UWP_ZOOM_DEFAULT: i32 = 100;

// ---------------------------------------------------------------------------
// Authentic RecompMenuItem trees
// ---------------------------------------------------------------------------

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FILE_NEW_TAB,
        flags: MF_STRING,
        text: "New &tab\tCtrl+N",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_NEW_WINDOW,
        flags: MF_STRING,
        text: "New &window\tCtrl+Shift+N",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_OPEN,
        flags: MF_STRING,
        text: "&Open\tCtrl+O",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SAVE,
        flags: MF_STRING,
        text: "&Save\tCtrl+S",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SAVE_AS,
        flags: MF_STRING,
        text: "Save &as\tCtrl+Shift+S",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SAVE_ALL,
        flags: MF_STRING,
        text: "Save a&ll\tCtrl+Alt+S",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_PAGE_SETUP,
        flags: MF_STRING,
        text: "Page set&up",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_PRINT,
        flags: MF_STRING,
        text: "&Print\tCtrl+P",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_CLOSE_TAB,
        flags: MF_STRING,
        text: "&Close tab\tCtrl+W",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_CLOSE_WINDOW,
        flags: MF_STRING,
        text: "Close window\tCtrl+Shift+W",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_EXIT,
        flags: MF_STRING,
        text: "E&xit",
        children: &[],
    },
];

pub const MENU_EDIT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_EDIT_UNDO,
        flags: MF_STRING,
        text: "&Undo\tCtrl+Z",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_REDO,
        flags: MF_STRING,
        text: "&Redo\tCtrl+Y",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_CUT,
        flags: MF_STRING,
        text: "Cu&t\tCtrl+X",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_COPY,
        flags: MF_STRING,
        text: "&Copy\tCtrl+C",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_PASTE,
        flags: MF_STRING,
        text: "&Paste\tCtrl+V",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_DELETE,
        flags: MF_STRING,
        text: "&Delete\tDel",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_FIND,
        flags: MF_STRING,
        text: "&Find\tCtrl+F",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_FIND_NEXT,
        flags: MF_STRING,
        text: "Find &next\tF3",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_FIND_PREV,
        flags: MF_STRING,
        text: "Find pre&vious\tShift+F3",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_REPLACE,
        flags: MF_STRING,
        text: "&Replace\tCtrl+H",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_GOTO,
        flags: MF_STRING,
        text: "&Go to\tCtrl+G",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_SELECT_ALL,
        flags: MF_STRING,
        text: "Select &all\tCtrl+A",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_TIME_DATE,
        flags: MF_STRING,
        text: "Time/&Date\tF5",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_FONT,
        flags: MF_STRING,
        text: "Font",
        children: &[],
    },
];

pub const MENU_VIEW_ZOOM_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_IN,
        flags: MF_STRING,
        text: "Zoom &in\tCtrl+Plus",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_OUT,
        flags: MF_STRING,
        text: "Zoom &out\tCtrl+Minus",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_RESTORE,
        flags: MF_STRING,
        text: "&Restore default zoom\tCtrl+0",
        children: &[],
    },
];

pub const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Zoom",
        children: MENU_VIEW_ZOOM_ITEMS,
    },
    RecompMenuItem {
        id: IDM_VIEW_STATUS_BAR,
        flags: MF_STRING,
        text: "&Status bar",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_WORD_WRAP,
        flags: MF_STRING,
        text: "&Word wrap",
        children: &[],
    },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_MENU_FILE,
        flags: MF_POPUP,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: ID_MENU_EDIT,
        flags: MF_POPUP,
        text: "&Edit",
        children: MENU_EDIT_ITEMS,
    },
    RecompMenuItem {
        id: ID_MENU_VIEW,
        flags: MF_POPUP,
        text: "&View",
        children: MENU_VIEW_ITEMS,
    },
];

// ---------------------------------------------------------------------------
// Authentic RecompAccel keyboard shortcuts
// ---------------------------------------------------------------------------

pub const ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'N' as u16, cmd: IDM_FILE_NEW_TAB as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'N' as u16, cmd: IDM_FILE_NEW_WINDOW as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'O' as u16, cmd: IDM_FILE_OPEN as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'S' as u16, cmd: IDM_FILE_SAVE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'S' as u16, cmd: IDM_FILE_SAVE_AS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FALT, key: b'S' as u16, cmd: IDM_FILE_SAVE_ALL as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'P' as u16, cmd: IDM_FILE_PRINT as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'W' as u16, cmd: IDM_FILE_CLOSE_TAB as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_TAB as u16, cmd: IDM_TAB_NEXT as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: UWP_VK_TAB as u16, cmd: IDM_TAB_PREV as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Z' as u16, cmd: IDM_EDIT_UNDO as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Y' as u16, cmd: IDM_EDIT_REDO as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'X' as u16, cmd: IDM_EDIT_CUT as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'C' as u16, cmd: IDM_EDIT_COPY as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'V' as u16, cmd: IDM_EDIT_PASTE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'F' as u16, cmd: IDM_EDIT_FIND as u16 },
    RecompAccel { virt: FVIRTKEY, key: UWP_VK_F3 as u16, cmd: IDM_EDIT_FIND_NEXT as u16 },
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: UWP_VK_F3 as u16, cmd: IDM_EDIT_FIND_PREV as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'H' as u16, cmd: IDM_EDIT_REPLACE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'G' as u16, cmd: IDM_EDIT_GOTO as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'A' as u16, cmd: IDM_EDIT_SELECT_ALL as u16 },
    RecompAccel { virt: FVIRTKEY, key: UWP_VK_F5 as u16, cmd: IDM_EDIT_TIME_DATE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_OEM_PLUS, cmd: IDM_VIEW_ZOOM_IN as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_OEM_MINUS, cmd: IDM_VIEW_ZOOM_OUT as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'0' as u16, cmd: IDM_VIEW_ZOOM_RESTORE as u16 },
];

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec templates
// ---------------------------------------------------------------------------

const DLG_FIND_REPLACE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_FIND_EXPAND_REPLACE_BTN,
        class_name: "BUTTON",
        text: ">",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 4,
        y: 6,
        cx: 14,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_FIND_EDIT,
        class_name: "EDIT",
        text: "",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 22,
        y: 6,
        cx: 120,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_FIND_MATCH_CASE,
        class_name: "BUTTON",
        text: "Match case",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 22,
        y: 44,
        cx: 56,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_FIND_WRAP_AROUND,
        class_name: "BUTTON",
        text: "Wrap around",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 84,
        y: 44,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_FIND_PREV_BTN,
        class_name: "BUTTON",
        text: "Prev",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 146,
        y: 6,
        cx: 24,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_FIND_NEXT_BTN,
        class_name: "BUTTON",
        text: "Next",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 174,
        y: 6,
        cx: 24,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_FIND_CLOSE_BTN,
        class_name: "BUTTON",
        text: "X",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 202,
        y: 6,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_REPLACE_EDIT,
        class_name: "EDIT",
        text: "",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 22,
        y: 25,
        cx: 120,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_REPLACE_ONE_BTN,
        class_name: "BUTTON",
        text: "Replace",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 146,
        y: 25,
        cx: 34,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_REPLACE_ALL_BTN,
        class_name: "BUTTON",
        text: "Replace all",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 184,
        y: 25,
        cx: 34,
        cy: 14,
    },
];

pub const DLG_FIND_REPLACE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FIND_REPLACE,
    title: "Find and Replace",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_FLYOUT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 224,
    cy: 62,
    controls: DLG_FIND_REPLACE_CONTROLS,
};

const DLG_GOTO_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 6700,
        class_name: "STATIC",
        text: "Line number:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 12,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: ID_GOTO_LINE_EDIT,
        class_name: "EDIT",
        text: "1",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 12,
        y: 26,
        cx: 156,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_GOTO_OK_BTN,
        class_name: "BUTTON",
        text: "Go to",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 70,
        y: 48,
        cx: 46,
        cy: 15,
    },
    RecompControlSpec {
        id: ID_GOTO_CANCEL_BTN,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 122,
        y: 48,
        cx: 46,
        cy: 15,
    },
];

pub const DLG_GOTO_LINE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_GOTO_LINE,
    title: "Go to line",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 180,
    cy: 72,
    controls: DLG_GOTO_CONTROLS,
};

const DLG_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_SETTINGS_BACK_BTN,
        class_name: "BUTTON",
        text: "Back",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: 6810,
        class_name: "STATIC",
        text: "App theme",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 34,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: ID_SETTINGS_THEME_COMBO,
        class_name: "COMBOBOX",
        text: "Light",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 120,
        y: 32,
        cx: 110,
        cy: 14,
    },
    RecompControlSpec {
        id: 6811,
        class_name: "BUTTON",
        text: "Font",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 12,
        y: 54,
        cx: 224,
        cy: 64,
    },
    RecompControlSpec {
        id: ID_SETTINGS_FONT_FAMILY,
        class_name: "COMBOBOX",
        text: "Consolas",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 22,
        y: 70,
        cx: 100,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SETTINGS_FONT_STYLE,
        class_name: "COMBOBOX",
        text: "Regular",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 128,
        y: 70,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SETTINGS_FONT_SIZE,
        class_name: "COMBOBOX",
        text: "11",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 188,
        y: 70,
        cx: 38,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SETTINGS_WORD_WRAP_TOGGLE,
        class_name: "BUTTON",
        text: "Word wrap",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 16,
        y: 128,
        cx: 100,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_SETTINGS_STATUS_BAR_TOGGLE,
        class_name: "BUTTON",
        text: "Show status bar",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 126,
        y: 128,
        cx: 100,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_SETTINGS_OPENING_BEHAVIOR,
        class_name: "BUTTON",
        text: "Continue previous session",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 16,
        y: 148,
        cx: 160,
        cy: 12,
    },
];

pub const DLG_SETTINGS_PAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETTINGS_PAGE,
    title: "Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_FLYOUT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 248,
    cy: 172,
    controls: DLG_SETTINGS_CONTROLS,
};

const DLG_UNSAVED_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 6900,
        class_name: "STATIC",
        text: "Do you want to save changes to Untitled?",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 14,
        y: 14,
        cx: 184,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_UNSAVED_SAVE_BTN,
        class_name: "BUTTON",
        text: "Save",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 14,
        y: 42,
        cx: 56,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_UNSAVED_DONTSAVE_BTN,
        class_name: "BUTTON",
        text: "Don't save",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 78,
        y: 42,
        cx: 60,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_UNSAVED_CANCEL_BTN,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 144,
        y: 42,
        cx: 54,
        cy: 16,
    },
];

pub const DLG_UNSAVED_PROMPT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UNSAVED_PROMPT,
    title: "Notepad",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 212,
    cy: 68,
    controls: DLG_UNSAVED_CONTROLS,
};

const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 6950,
        class_name: "STATIC",
        text: "Windows Notepad 11.2405.13.0",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 14,
        y: 14,
        cx: 170,
        cy: 12,
    },
    RecompControlSpec {
        id: 6951,
        class_name: "STATIC",
        text: "Microsoft.WindowsNotepad_8wekyb3d8bbwe",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 14,
        y: 30,
        cx: 170,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_OK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 136,
        y: 50,
        cx: 48,
        cy: 15,
    },
];

pub const DLG_ABOUT_NOTEPAD: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT_NOTEPAD,
    title: "About Notepad",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 198,
    cy: 74,
    controls: DLG_ABOUT_CONTROLS,
};

// ---------------------------------------------------------------------------
// State enums and structs (1:1 with recomp-c/uwp/uwp_notepad.c)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UwpThemeMode {
    Light = 0,
    Dark = 1,
    System = 2,
}

impl UwpThemeMode {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Light => "Light",
            Self::Dark => "Dark",
            Self::System => "Use system setting",
        }
    }

    pub const fn is_dark(self) -> bool {
        matches!(self, Self::Dark)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UwpEolMode {
    Crlf = 0,
    Lf = 1,
    Cr = 2,
}

impl UwpEolMode {
    pub const fn status_label(self) -> &'static str {
        match self {
            Self::Crlf => "Windows (CRLF)",
            Self::Lf => "Unix (LF)",
            Self::Cr => "Macintosh (CR)",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Crlf => Self::Lf,
            Self::Lf => Self::Cr,
            Self::Cr => Self::Crlf,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UwpEncoding {
    Utf8 = 0,
    Utf8Bom = 1,
    Utf16Le = 2,
    Utf16Be = 3,
    Ansi = 4,
}

impl UwpEncoding {
    pub const fn status_label(self) -> &'static str {
        match self {
            Self::Utf8 => "UTF-8",
            Self::Utf8Bom => "UTF-8 with BOM",
            Self::Utf16Le => "UTF-16 LE",
            Self::Utf16Be => "UTF-16 BE",
            Self::Ansi => "ANSI",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Utf8 => Self::Utf8Bom,
            Self::Utf8Bom => Self::Utf16Le,
            Self::Utf16Le => Self::Utf16Be,
            Self::Utf16Be => Self::Ansi,
            Self::Ansi => Self::Utf8,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UwpActiveMenu {
    None = 0,
    File = 1,
    Edit = 2,
    View = 3,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UwpNotepadTab {
    pub tab_id: u32,
    pub title: String,
    pub file_path: String,
    pub text: String,
    pub undo_text: Option<String>,
    pub redo_text: Option<String>,
    pub dirty: bool,
    pub cursor_pos: usize,
    pub sel_start: usize,
    pub sel_end: usize,
    pub line: u32,
    pub col: u32,
    pub eol: UwpEolMode,
    pub encoding: UwpEncoding,
    pub zoom_pct: i32,
}

impl UwpNotepadTab {
    pub fn new(tab_id: u32, title: impl Into<String>) -> Self {
        Self {
            tab_id,
            title: title.into(),
            file_path: String::new(),
            text: String::new(),
            undo_text: None,
            redo_text: None,
            dirty: false,
            cursor_pos: 0,
            sel_start: 0,
            sel_end: 0,
            line: 1,
            col: 1,
            eol: UwpEolMode::Crlf,
            encoding: UwpEncoding::Utf8,
            zoom_pct: UWP_ZOOM_DEFAULT,
        }
    }

    pub fn char_count(&self) -> usize {
        self.text.chars().count()
    }

    pub fn recompute_cursor(&mut self) {
        if self.cursor_pos > self.text.len() {
            self.cursor_pos = self.text.len();
        }
        let mut line = 1u32;
        let mut col = 1u32;
        for &b in &self.text.as_bytes()[..self.cursor_pos] {
            if b == b'\n' {
                line += 1;
                col = 1;
            } else if b != b'\r' {
                col += 1;
            }
        }
        self.line = line;
        self.col = col;
    }

    fn push_undo(&mut self) {
        self.undo_text = Some(self.text.clone());
        self.redo_text = None;
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UwpNotepadLayout {
    pub width: i32,
    pub height: i32,
    pub tab_strip: PxRect,
    pub tab_rects: Vec<PxRect>,
    pub tab_close_rects: Vec<PxRect>,
    pub add_tab_btn: PxRect,
    pub caption_min: PxRect,
    pub caption_max: PxRect,
    pub caption_close: PxRect,
    pub menu_bar: PxRect,
    pub menu_file: PxRect,
    pub menu_edit: PxRect,
    pub menu_view: PxRect,
    pub settings_gear: PxRect,
    pub editor: PxRect,
    pub find_overlay: PxRect,
    pub find_expand_btn: PxRect,
    pub find_input: PxRect,
    pub find_prev_btn: PxRect,
    pub find_next_btn: PxRect,
    pub find_close_btn: PxRect,
    pub replace_input: PxRect,
    pub replace_one_btn: PxRect,
    pub replace_all_btn: PxRect,
    pub find_match_case_btn: PxRect,
    pub find_wrap_btn: PxRect,
    pub status_bar: PxRect,
    pub status_ln_col: PxRect,
    pub status_chars: PxRect,
    pub status_zoom: PxRect,
    pub status_eol: PxRect,
    pub status_encoding: PxRect,
    pub settings_back_btn: PxRect,
}

const EMPTY_RECT: PxRect = PxRect { x: 0, y: 0, w: 0, h: 0 };

const fn make_rect(x: i32, y: i32, w: i32, h: i32) -> PxRect {
    PxRect {
        x,
        y,
        w: if w > 0 { w } else { 0 },
        h: if h > 0 { h } else { 0 },
    }
}

fn eq_bytes(a: &[u8], b: &[u8], match_case: bool) -> bool {
    if a.len() != b.len() {
        return false;
    }
    if match_case {
        a == b
    } else {
        a.iter()
            .zip(b.iter())
            .all(|(x, y)| x.to_ascii_lowercase() == y.to_ascii_lowercase())
    }
}

#[derive(Clone, Debug)]
pub struct UwpNotepadState {
    pub client_width: i32,
    pub client_height: i32,
    pub tabs: Vec<UwpNotepadTab>,
    pub active_tab: usize,
    pub next_tab_id: u32,

    pub word_wrap: bool,
    pub status_bar_visible: bool,
    pub theme_mode: UwpThemeMode,
    pub font_family: String,
    pub font_style: String,
    pub font_size: i32,
    pub open_previous_session: bool,

    pub active_menu: UwpActiveMenu,
    pub settings_open: bool,
    pub goto_open: bool,
    pub about_open: bool,
    pub unsaved_prompt_tab: Option<usize>,
    pub should_close: bool,
    pub is_maximized: bool,
    pub is_minimized: bool,

    pub find_open: bool,
    pub replace_expanded: bool,
    pub find_query: String,
    pub replace_query: String,
    pub match_case: bool,
    pub wrap_around: bool,
    pub match_count: u32,
    pub active_match_idx: i32,

    pub clipboard: String,
}

impl Default for UwpNotepadState {
    fn default() -> Self {
        Self::new(960, 640)
    }
}

impl UwpNotepadState {
    /// Mirrors `uwp_notepad_init`.
    pub fn new(width: i32, height: i32) -> Self {
        let mut st = Self {
            client_width: if width > 0 { width } else { 960 },
            client_height: if height > 0 { height } else { 640 },
            tabs: Vec::with_capacity(UWP_MAX_TABS),
            active_tab: 0,
            next_tab_id: 2,
            word_wrap: true,
            status_bar_visible: true,
            theme_mode: UwpThemeMode::Light,
            font_family: "Consolas".to_string(),
            font_style: "Regular".to_string(),
            font_size: 11,
            open_previous_session: true,
            active_menu: UwpActiveMenu::None,
            settings_open: false,
            goto_open: false,
            about_open: false,
            unsaved_prompt_tab: None,
            should_close: false,
            is_maximized: false,
            is_minimized: false,
            find_open: false,
            replace_expanded: false,
            find_query: String::new(),
            replace_query: String::new(),
            match_case: false,
            wrap_around: true,
            match_count: 0,
            active_match_idx: -1,
            clipboard: String::new(),
        };
        st.tabs.push(UwpNotepadTab::new(1, "Untitled"));
        st
    }

    pub fn current_tab(&self) -> Option<&UwpNotepadTab> {
        self.tabs.get(self.active_tab)
    }

    pub fn current_tab_mut(&mut self) -> Option<&mut UwpNotepadTab> {
        self.tabs.get_mut(self.active_tab)
    }

    /// Mirrors `uwp_notepad_new_tab`.
    pub fn new_tab(&mut self, title: &str) -> bool {
        if self.tabs.len() >= UWP_MAX_TABS {
            return false;
        }
        let id = self.next_tab_id;
        self.next_tab_id += 1;
        let label = if title.is_empty() { "Untitled" } else { title };
        self.tabs.push(UwpNotepadTab::new(id, label));
        self.active_tab = self.tabs.len() - 1;
        self.active_menu = UwpActiveMenu::None;
        self.settings_open = false;
        self.recount_matches();
        true
    }

    /// Mirrors `uwp_notepad_force_close_tab`.
    pub fn force_close_tab(&mut self, idx: usize) -> bool {
        if idx >= self.tabs.len() {
            return false;
        }
        self.tabs.remove(idx);
        if self.tabs.is_empty() {
            let id = self.next_tab_id;
            self.next_tab_id += 1;
            self.tabs.push(UwpNotepadTab::new(id, "Untitled"));
            self.active_tab = 0;
        } else if self.active_tab >= self.tabs.len() {
            self.active_tab = self.tabs.len() - 1;
        }
        self.unsaved_prompt_tab = None;
        self.recount_matches();
        true
    }

    /// Mirrors `uwp_notepad_request_close_tab`.
    pub fn request_close_tab(&mut self, idx: usize) -> bool {
        if idx >= self.tabs.len() {
            return false;
        }
        if self.tabs[idx].dirty {
            self.unsaved_prompt_tab = Some(idx);
            return false;
        }
        self.force_close_tab(idx)
    }

    /// Mirrors `uwp_notepad_insert_text`.
    pub fn insert_text(&mut self, s: &str) -> bool {
        if self.tabs.is_empty() {
            return false;
        }
        if s.is_empty() {
            return true;
        }
        let tab = &mut self.tabs[self.active_tab];
        tab.push_undo();
        let sel_len = tab.sel_end.saturating_sub(tab.sel_start);
        if sel_len > 0 && tab.sel_end <= tab.text.len() {
            tab.text.replace_range(tab.sel_start..tab.sel_end, s);
            tab.cursor_pos = tab.sel_start + s.len();
        } else {
            let pos = tab.cursor_pos.min(tab.text.len());
            tab.text.insert_str(pos, s);
            tab.cursor_pos = pos + s.len();
        }
        tab.sel_start = tab.cursor_pos;
        tab.sel_end = tab.cursor_pos;
        tab.dirty = true;
        tab.recompute_cursor();
        self.recount_matches();
        true
    }

    /// Mirrors `uwp_notepad_goto_line`.
    pub fn goto_line(&mut self, target_line: u32) -> bool {
        if self.tabs.is_empty() || target_line == 0 {
            return false;
        }
        let tab = &mut self.tabs[self.active_tab];
        if target_line == 1 {
            tab.cursor_pos = 0;
            tab.sel_start = 0;
            tab.sel_end = 0;
            tab.recompute_cursor();
            self.goto_open = false;
            return true;
        }
        let mut line = 1u32;
        for (i, &b) in tab.text.as_bytes().iter().enumerate() {
            if b == b'\n' {
                line += 1;
                if line == target_line {
                    tab.cursor_pos = i + 1;
                    tab.sel_start = tab.cursor_pos;
                    tab.sel_end = tab.cursor_pos;
                    tab.recompute_cursor();
                    self.goto_open = false;
                    return true;
                }
            }
        }
        false
    }

    /// Mirrors `uwp_notepad_recount_matches`.
    pub fn recount_matches(&mut self) {
        self.match_count = 0;
        self.active_match_idx = -1;
        if self.tabs.is_empty() || self.find_query.is_empty() {
            return;
        }
        let tab = &self.tabs[self.active_tab];
        let hay = tab.text.as_bytes();
        let needle = self.find_query.as_bytes();
        if hay.len() < needle.len() {
            return;
        }
        let mut count = 0u32;
        let mut i = 0usize;
        while i + needle.len() <= hay.len() {
            if eq_bytes(&hay[i..i + needle.len()], needle, self.match_case) {
                if tab.sel_start == i && tab.sel_end == i + needle.len() {
                    self.active_match_idx = count as i32;
                }
                count += 1;
                i += needle.len();
            } else {
                i += 1;
            }
        }
        self.match_count = count;
    }

    /// Mirrors `uwp_notepad_find_next`.
    pub fn find_next(&mut self, forward: bool) -> bool {
        if self.tabs.is_empty() || self.find_query.is_empty() {
            return false;
        }
        let needle = self.find_query.as_bytes().to_vec();
        let match_case = self.match_case;
        let wrap_around = self.wrap_around;
        let tab = &mut self.tabs[self.active_tab];
        let hay = tab.text.as_bytes();
        let qlen = needle.len();
        if hay.len() < qlen {
            return false;
        }

        let mut found = None;
        if forward {
            let start = if tab.sel_end > tab.sel_start {
                tab.sel_end
            } else {
                tab.cursor_pos
            }
            .min(hay.len());
            let mut i = start;
            while i + qlen <= hay.len() {
                if eq_bytes(&hay[i..i + qlen], &needle, match_case) {
                    found = Some(i);
                    break;
                }
                i += 1;
            }
            if found.is_none() && wrap_around {
                let mut j = 0usize;
                while j < start && j + qlen <= hay.len() {
                    if eq_bytes(&hay[j..j + qlen], &needle, match_case) {
                        found = Some(j);
                        break;
                    }
                    j += 1;
                }
            }
        } else {
            let start = tab.sel_start.min(hay.len());
            let mut i = start;
            while i > 0 {
                i -= 1;
                if i + qlen <= hay.len() && eq_bytes(&hay[i..i + qlen], &needle, match_case) {
                    found = Some(i);
                    break;
                }
            }
            if found.is_none() && wrap_around {
                let mut j = hay.len() - qlen + 1;
                while j > 0 {
                    j -= 1;
                    if eq_bytes(&hay[j..j + qlen], &needle, match_case) {
                        found = Some(j);
                        break;
                    }
                }
            }
        }

        if let Some(pos) = found {
            tab.sel_start = pos;
            tab.sel_end = pos + qlen;
            tab.cursor_pos = pos + qlen;
            tab.recompute_cursor();
        }
        self.recount_matches();
        found.is_some()
    }

    /// Mirrors `uwp_notepad_replace_one`.
    pub fn replace_one(&mut self) -> bool {
        if self.tabs.is_empty() || self.find_query.is_empty() {
            return false;
        }
        let qlen = self.find_query.len();
        let needs_find = {
            let tab = &self.tabs[self.active_tab];
            let sel_len = tab.sel_end.saturating_sub(tab.sel_start);
            sel_len != qlen
                || tab.sel_end > tab.text.len()
                || !eq_bytes(
                    &tab.text.as_bytes()[tab.sel_start..tab.sel_end],
                    self.find_query.as_bytes(),
                    self.match_case,
                )
        };
        if needs_find && !self.find_next(true) {
            return false;
        }
        let r = self.replace_query.clone();
        let tab = &mut self.tabs[self.active_tab];
        tab.push_undo();
        tab.text.replace_range(tab.sel_start..tab.sel_end, &r);
        tab.sel_end = tab.sel_start + r.len();
        tab.cursor_pos = tab.sel_end;
        tab.dirty = true;
        tab.recompute_cursor();
        self.recount_matches();
        true
    }

    /// Mirrors `uwp_notepad_replace_all`.
    pub fn replace_all(&mut self) -> u32 {
        if self.tabs.is_empty() || self.find_query.is_empty() {
            return 0;
        }
        let needle = self.find_query.as_bytes();
        let qlen = needle.len();
        let r = self.replace_query.as_str();
        let match_case = self.match_case;
        let tab = &mut self.tabs[self.active_tab];
        let hay = tab.text.as_bytes();

        let mut out = String::with_capacity(tab.text.len());
        let mut i = 0usize;
        let mut replaced = 0u32;
        while i < hay.len() {
            if i + qlen <= hay.len() && eq_bytes(&hay[i..i + qlen], needle, match_case) {
                out.push_str(r);
                i += qlen;
                replaced += 1;
            } else {
                out.push(hay[i] as char);
                i += 1;
            }
        }

        if replaced > 0 {
            tab.push_undo();
            tab.text = out;
            let len = tab.text.len();
            tab.sel_start = len;
            tab.sel_end = len;
            tab.cursor_pos = len;
            tab.dirty = true;
            tab.recompute_cursor();
        }
        self.recount_matches();
        replaced
    }

    /// Mirrors `uwp_notepad_compute_layout` line-for-line.
    pub fn compute_layout(&self) -> UwpNotepadLayout {
        let w = self.client_width.max(320);
        let h = self.client_height.max(200);
        let caption_total_w = UWP_CAPTION_BTN_WIDTH * 3;
        let tabs_start_x = UWP_APP_ICON_PAD_LEFT + UWP_APP_ICON_WIDTH + 8;
        let tabs_avail_w = w - tabs_start_x - caption_total_w - UWP_ADD_BTN_SIZE - 16;
        let mut tab_w = UWP_TAB_MAX_WIDTH;
        let mut cur_x = tabs_start_x;
        let editor_top = UWP_TAB_STRIP_HEIGHT + UWP_MENU_BAR_HEIGHT;
        let status_h = if self.status_bar_visible {
            UWP_STATUS_BAR_HEIGHT
        } else {
            0
        };
        let editor_h = (h - editor_top - status_h).max(0);

        let tab_strip = make_rect(0, 0, w, UWP_TAB_STRIP_HEIGHT);
        if !self.tabs.is_empty() && tabs_avail_w > 0 {
            let per_tab = (tabs_avail_w - ((self.tabs.len() as i32) - 1) * UWP_TAB_GAP)
                / (self.tabs.len() as i32);
            tab_w = per_tab.clamp(UWP_TAB_MIN_WIDTH, UWP_TAB_MAX_WIDTH);
        }

        let mut tab_rects = Vec::with_capacity(self.tabs.len());
        let mut tab_close_rects = Vec::with_capacity(self.tabs.len());
        for _ in 0..self.tabs.len().min(UWP_MAX_TABS) {
            tab_rects.push(make_rect(cur_x, UWP_TAB_TOP_MARGIN, tab_w, UWP_TAB_HEIGHT));
            tab_close_rects.push(make_rect(
                cur_x + tab_w - UWP_TAB_CLOSE_SIZE - 6,
                UWP_TAB_TOP_MARGIN + (UWP_TAB_HEIGHT - UWP_TAB_CLOSE_SIZE) / 2,
                UWP_TAB_CLOSE_SIZE,
                UWP_TAB_CLOSE_SIZE,
            ));
            cur_x += tab_w + UWP_TAB_GAP;
        }

        let add_tab_btn = make_rect(
            cur_x + 2,
            UWP_TAB_TOP_MARGIN + (UWP_TAB_HEIGHT - UWP_ADD_BTN_SIZE) / 2,
            UWP_ADD_BTN_SIZE,
            UWP_ADD_BTN_SIZE,
        );

        let caption_min = make_rect(w - caption_total_w, 0, UWP_CAPTION_BTN_WIDTH, UWP_TAB_STRIP_HEIGHT);
        let caption_max = make_rect(
            w - UWP_CAPTION_BTN_WIDTH * 2,
            0,
            UWP_CAPTION_BTN_WIDTH,
            UWP_TAB_STRIP_HEIGHT,
        );
        let caption_close = make_rect(
            w - UWP_CAPTION_BTN_WIDTH,
            0,
            UWP_CAPTION_BTN_WIDTH,
            UWP_TAB_STRIP_HEIGHT,
        );

        let menu_bar = make_rect(0, UWP_TAB_STRIP_HEIGHT, w, UWP_MENU_BAR_HEIGHT);
        let menu_file = make_rect(8, UWP_TAB_STRIP_HEIGHT + 2, UWP_MENU_ITEM_WIDTH, UWP_MENU_BAR_HEIGHT - 4);
        let menu_edit = make_rect(
            8 + UWP_MENU_ITEM_WIDTH + 4,
            UWP_TAB_STRIP_HEIGHT + 2,
            UWP_MENU_ITEM_WIDTH,
            UWP_MENU_BAR_HEIGHT - 4,
        );
        let menu_view = make_rect(
            8 + (UWP_MENU_ITEM_WIDTH + 4) * 2,
            UWP_TAB_STRIP_HEIGHT + 2,
            UWP_MENU_ITEM_WIDTH,
            UWP_MENU_BAR_HEIGHT - 4,
        );
        let settings_gear = make_rect(
            w - UWP_SETTINGS_GEAR_SIZE - 10,
            UWP_TAB_STRIP_HEIGHT + (UWP_MENU_BAR_HEIGHT - UWP_SETTINGS_GEAR_SIZE) / 2,
            UWP_SETTINGS_GEAR_SIZE,
            UWP_SETTINGS_GEAR_SIZE,
        );

        let editor = make_rect(0, editor_top, w, editor_h);

        let mut find_overlay = EMPTY_RECT;
        let mut find_expand_btn = EMPTY_RECT;
        let mut find_input = EMPTY_RECT;
        let mut find_prev_btn = EMPTY_RECT;
        let mut find_next_btn = EMPTY_RECT;
        let mut find_close_btn = EMPTY_RECT;
        let mut replace_input = EMPTY_RECT;
        let mut replace_one_btn = EMPTY_RECT;
        let mut replace_all_btn = EMPTY_RECT;
        let mut find_match_case_btn = EMPTY_RECT;
        let mut find_wrap_btn = EMPTY_RECT;

        if self.find_open && !self.settings_open {
            let fb_w = (w - 32).min(UWP_FIND_BAR_WIDTH);
            let fb_h = if self.replace_expanded {
                UWP_FIND_BAR_HEIGHT_REPLACE
            } else {
                UWP_FIND_BAR_HEIGHT_COMPACT
            };
            let fb_x = w - fb_w - UWP_FIND_BAR_MARGIN_RIGHT;
            let fb_y = editor_top + UWP_FIND_BAR_MARGIN_TOP;
            let row1_y = fb_y + 9;
            let input_x = fb_x + 36;
            let input_w = (fb_w - 176).max(80);

            find_overlay = make_rect(fb_x, fb_y, fb_w, fb_h);
            find_expand_btn = make_rect(fb_x + 6, row1_y, 24, 28);
            find_input = make_rect(input_x, row1_y, input_w, 28);
            find_match_case_btn = make_rect(input_x + input_w + 4, row1_y, 26, 28);
            find_wrap_btn = make_rect(input_x + input_w + 32, row1_y, 26, 28);
            find_prev_btn = make_rect(input_x + input_w + 60, row1_y, 24, 28);
            find_next_btn = make_rect(input_x + input_w + 86, row1_y, 24, 28);
            find_close_btn = make_rect(input_x + input_w + 112, row1_y, 24, 28);

            if self.replace_expanded {
                let row2_y = fb_y + 47;
                replace_input = make_rect(input_x, row2_y, input_w, 28);
                replace_one_btn = make_rect(input_x + input_w + 4, row2_y, 62, 28);
                replace_all_btn = make_rect(input_x + input_w + 70, row2_y, 66, 28);
            }
        }

        let mut status_bar = EMPTY_RECT;
        let mut status_ln_col = EMPTY_RECT;
        let mut status_chars = EMPTY_RECT;
        let mut status_zoom = EMPTY_RECT;
        let mut status_eol = EMPTY_RECT;
        let mut status_encoding = EMPTY_RECT;

        if self.status_bar_visible && !self.settings_open {
            let sy = h - UWP_STATUS_BAR_HEIGHT;
            status_bar = make_rect(0, sy, w, UWP_STATUS_BAR_HEIGHT);
            status_ln_col = make_rect(12, sy, 128, UWP_STATUS_BAR_HEIGHT);
            status_chars = make_rect(148, sy, 120, UWP_STATUS_BAR_HEIGHT);
            status_encoding = make_rect(w - 110, sy, 102, UWP_STATUS_BAR_HEIGHT);
            status_eol = make_rect(w - 242, sy, 124, UWP_STATUS_BAR_HEIGHT);
            status_zoom = make_rect(w - 314, sy, 64, UWP_STATUS_BAR_HEIGHT);
        }

        let settings_back_btn = if self.settings_open {
            make_rect(12, UWP_TAB_STRIP_HEIGHT + 8, 36, 32)
        } else {
            EMPTY_RECT
        };

        UwpNotepadLayout {
            width: w,
            height: h,
            tab_strip,
            tab_rects,
            tab_close_rects,
            add_tab_btn,
            caption_min,
            caption_max,
            caption_close,
            menu_bar,
            menu_file,
            menu_edit,
            menu_view,
            settings_gear,
            editor,
            find_overlay,
            find_expand_btn,
            find_input,
            find_prev_btn,
            find_next_btn,
            find_close_btn,
            replace_input,
            replace_one_btn,
            replace_all_btn,
            find_match_case_btn,
            find_wrap_btn,
            status_bar,
            status_ln_col,
            status_chars,
            status_zoom,
            status_eol,
            status_encoding,
            settings_back_btn,
        }
    }

    /// Mirrors `uwp_notepad_hit_test` line-for-line.
    pub fn hit_test(&self, px: i32, py: i32) -> u32 {
        let layout = self.compute_layout();

        if layout.caption_close.contains(px, py) {
            return ID_CAPTION_CLOSE;
        }
        if layout.caption_max.contains(px, py) {
            return ID_CAPTION_MAXIMIZE;
        }
        if layout.caption_min.contains(px, py) {
            return ID_CAPTION_MINIMIZE;
        }

        if self.settings_open && layout.settings_back_btn.contains(px, py) {
            return ID_SETTINGS_BACK_BTN;
        }

        for i in 0..layout.tab_rects.len() {
            if layout.tab_close_rects[i].contains(px, py) {
                return ID_TAB_CLOSE_BASE + (i as u32);
            }
            if layout.tab_rects[i].contains(px, py) {
                return ID_TAB_ITEM_BASE + (i as u32);
            }
        }

        if layout.add_tab_btn.contains(px, py) {
            return ID_TAB_ADD_BTN;
        }

        if !self.settings_open {
            if layout.menu_file.contains(px, py) {
                return ID_MENU_FILE;
            }
            if layout.menu_edit.contains(px, py) {
                return ID_MENU_EDIT;
            }
            if layout.menu_view.contains(px, py) {
                return ID_MENU_VIEW;
            }
            if layout.settings_gear.contains(px, py) {
                return ID_BTN_SETTINGS_GEAR;
            }

            if self.find_open && layout.find_overlay.contains(px, py) {
                if layout.find_expand_btn.contains(px, py) {
                    return ID_FIND_EXPAND_REPLACE_BTN;
                }
                if layout.find_close_btn.contains(px, py) {
                    return ID_FIND_CLOSE_BTN;
                }
                if layout.find_prev_btn.contains(px, py) {
                    return ID_FIND_PREV_BTN;
                }
                if layout.find_next_btn.contains(px, py) {
                    return ID_FIND_NEXT_BTN;
                }
                if layout.find_match_case_btn.contains(px, py) {
                    return ID_FIND_MATCH_CASE;
                }
                if layout.find_wrap_btn.contains(px, py) {
                    return ID_FIND_WRAP_AROUND;
                }
                if layout.find_input.contains(px, py) {
                    return ID_FIND_EDIT;
                }
                if self.replace_expanded {
                    if layout.replace_one_btn.contains(px, py) {
                        return ID_REPLACE_ONE_BTN;
                    }
                    if layout.replace_all_btn.contains(px, py) {
                        return ID_REPLACE_ALL_BTN;
                    }
                    if layout.replace_input.contains(px, py) {
                        return ID_REPLACE_EDIT;
                    }
                }
                return IDD_FIND_REPLACE;
            }

            if self.status_bar_visible && layout.status_bar.contains(px, py) {
                if layout.status_ln_col.contains(px, py) {
                    return ID_STATUS_LN_COL;
                }
                if layout.status_chars.contains(px, py) {
                    return ID_STATUS_CHAR_COUNT;
                }
                if layout.status_zoom.contains(px, py) {
                    return ID_STATUS_ZOOM;
                }
                if layout.status_eol.contains(px, py) {
                    return ID_STATUS_EOL;
                }
                if layout.status_encoding.contains(px, py) {
                    return ID_STATUS_ENCODING;
                }
            }

            if layout.editor.contains(px, py) {
                return ID_EDITOR_CANVAS;
            }
        }

        ID_NONE
    }

    /// Mirrors `uwp_notepad_dispatch_command`.
    pub fn dispatch_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDM_FILE_NEW_TAB => self.new_tab("Untitled"),
            IDM_FILE_SAVE => {
                if let Some(tab) = self.current_tab_mut() {
                    tab.dirty = false;
                    self.active_menu = UwpActiveMenu::None;
                    true
                } else {
                    false
                }
            }
            IDM_FILE_SAVE_ALL => {
                for tab in &mut self.tabs {
                    tab.dirty = false;
                }
                self.active_menu = UwpActiveMenu::None;
                true
            }
            IDM_FILE_CLOSE_TAB => {
                self.active_menu = UwpActiveMenu::None;
                self.request_close_tab(self.active_tab)
            }
            IDM_FILE_CLOSE_WINDOW | IDM_FILE_EXIT => {
                self.should_close = true;
                self.active_menu = UwpActiveMenu::None;
                true
            }
            IDM_TAB_NEXT => {
                if self.tabs.len() > 1 {
                    self.active_tab = (self.active_tab + 1) % self.tabs.len();
                    self.recount_matches();
                }
                true
            }
            IDM_TAB_PREV => {
                if self.tabs.len() > 1 {
                    self.active_tab = (self.active_tab + self.tabs.len() - 1) % self.tabs.len();
                    self.recount_matches();
                }
                true
            }
            IDM_EDIT_UNDO => {
                let changed = if let Some(tab) = self.current_tab_mut() {
                    if let Some(prev) = tab.undo_text.take() {
                        tab.redo_text = Some(tab.text.clone());
                        tab.text = prev;
                        let len = tab.text.len();
                        tab.cursor_pos = len;
                        tab.sel_start = len;
                        tab.sel_end = len;
                        tab.dirty = true;
                        tab.recompute_cursor();
                        true
                    } else {
                        false
                    }
                } else {
                    false
                };
                if changed {
                    self.recount_matches();
                }
                changed
            }
            IDM_EDIT_REDO => {
                let changed = if let Some(tab) = self.current_tab_mut() {
                    if let Some(next) = tab.redo_text.take() {
                        tab.undo_text = Some(tab.text.clone());
                        tab.text = next;
                        let len = tab.text.len();
                        tab.cursor_pos = len;
                        tab.sel_start = len;
                        tab.sel_end = len;
                        tab.dirty = true;
                        tab.recompute_cursor();
                        true
                    } else {
                        false
                    }
                } else {
                    false
                };
                if changed {
                    self.recount_matches();
                }
                changed
            }
            IDM_EDIT_COPY => {
                if let Some(tab) = self.current_tab() {
                    if tab.sel_end > tab.sel_start && tab.sel_end <= tab.text.len() {
                        self.clipboard = tab.text[tab.sel_start..tab.sel_end].to_string();
                        return true;
                    }
                }
                false
            }
            IDM_EDIT_CUT => {
                let cut_text = if let Some(tab) = self.current_tab_mut() {
                    if tab.sel_end > tab.sel_start && tab.sel_end <= tab.text.len() {
                        tab.push_undo();
                        let s = tab.text[tab.sel_start..tab.sel_end].to_string();
                        tab.text.replace_range(tab.sel_start..tab.sel_end, "");
                        tab.cursor_pos = tab.sel_start;
                        tab.sel_end = tab.sel_start;
                        tab.dirty = true;
                        tab.recompute_cursor();
                        Some(s)
                    } else {
                        None
                    }
                } else {
                    None
                };
                if let Some(s) = cut_text {
                    self.clipboard = s;
                    self.recount_matches();
                    true
                } else {
                    false
                }
            }
            IDM_EDIT_PASTE => {
                if !self.clipboard.is_empty() {
                    let clip = self.clipboard.clone();
                    self.insert_text(&clip)
                } else {
                    false
                }
            }
            IDM_EDIT_DELETE => {
                let deleted = if let Some(tab) = self.current_tab_mut() {
                    if tab.sel_end > tab.sel_start && tab.sel_end <= tab.text.len() {
                        tab.push_undo();
                        tab.text.replace_range(tab.sel_start..tab.sel_end, "");
                        tab.cursor_pos = tab.sel_start;
                        tab.sel_end = tab.sel_start;
                        tab.dirty = true;
                        tab.recompute_cursor();
                        true
                    } else {
                        false
                    }
                } else {
                    false
                };
                if deleted {
                    self.recount_matches();
                }
                deleted
            }
            IDM_EDIT_SELECT_ALL => {
                if let Some(tab) = self.current_tab_mut() {
                    tab.sel_start = 0;
                    tab.sel_end = tab.text.len();
                    tab.cursor_pos = tab.text.len();
                    tab.recompute_cursor();
                    true
                } else {
                    false
                }
            }
            IDM_EDIT_FIND => {
                self.find_open = true;
                self.replace_expanded = false;
                self.settings_open = false;
                self.active_menu = UwpActiveMenu::None;
                self.recount_matches();
                true
            }
            IDM_EDIT_REPLACE => {
                self.find_open = true;
                self.replace_expanded = true;
                self.settings_open = false;
                self.active_menu = UwpActiveMenu::None;
                self.recount_matches();
                true
            }
            IDM_EDIT_FIND_NEXT => self.find_next(true),
            IDM_EDIT_FIND_PREV => self.find_next(false),
            IDM_EDIT_GOTO => {
                self.goto_open = true;
                self.active_menu = UwpActiveMenu::None;
                true
            }
            IDM_EDIT_TIME_DATE => self.insert_text("12:00 PM 12/14/2026"),
            IDM_EDIT_FONT | IDM_OPEN_SETTINGS => {
                self.settings_open = true;
                self.active_menu = UwpActiveMenu::None;
                true
            }
            IDM_CLOSE_SETTINGS => {
                self.settings_open = false;
                true
            }
            IDM_VIEW_ZOOM_IN => {
                if let Some(tab) = self.current_tab_mut() {
                    if tab.zoom_pct + UWP_ZOOM_STEP <= UWP_ZOOM_MAX {
                        tab.zoom_pct += UWP_ZOOM_STEP;
                    }
                }
                true
            }
            IDM_VIEW_ZOOM_OUT => {
                if let Some(tab) = self.current_tab_mut() {
                    if tab.zoom_pct - UWP_ZOOM_STEP >= UWP_ZOOM_MIN {
                        tab.zoom_pct -= UWP_ZOOM_STEP;
                    }
                }
                true
            }
            IDM_VIEW_ZOOM_RESTORE => {
                if let Some(tab) = self.current_tab_mut() {
                    tab.zoom_pct = UWP_ZOOM_DEFAULT;
                }
                true
            }
            IDM_VIEW_STATUS_BAR => {
                self.status_bar_visible = !self.status_bar_visible;
                self.active_menu = UwpActiveMenu::None;
                true
            }
            IDM_VIEW_WORD_WRAP => {
                self.word_wrap = !self.word_wrap;
                self.active_menu = UwpActiveMenu::None;
                true
            }
            IDM_THEME_LIGHT => {
                self.theme_mode = UwpThemeMode::Light;
                true
            }
            IDM_THEME_DARK => {
                self.theme_mode = UwpThemeMode::Dark;
                true
            }
            IDM_THEME_SYSTEM => {
                self.theme_mode = UwpThemeMode::System;
                true
            }
            IDM_EOL_CRLF => {
                if let Some(tab) = self.current_tab_mut() {
                    tab.eol = UwpEolMode::Crlf;
                    return true;
                }
                false
            }
            IDM_EOL_LF => {
                if let Some(tab) = self.current_tab_mut() {
                    tab.eol = UwpEolMode::Lf;
                    return true;
                }
                false
            }
            IDM_EOL_CR => {
                if let Some(tab) = self.current_tab_mut() {
                    tab.eol = UwpEolMode::Cr;
                    return true;
                }
                false
            }
            IDM_ENC_UTF8 => {
                if let Some(tab) = self.current_tab_mut() {
                    tab.encoding = UwpEncoding::Utf8;
                    return true;
                }
                false
            }
            IDM_ENC_UTF8_BOM => {
                if let Some(tab) = self.current_tab_mut() {
                    tab.encoding = UwpEncoding::Utf8Bom;
                    return true;
                }
                false
            }
            IDM_ENC_UTF16_LE => {
                if let Some(tab) = self.current_tab_mut() {
                    tab.encoding = UwpEncoding::Utf16Le;
                    return true;
                }
                false
            }
            IDM_ENC_UTF16_BE => {
                if let Some(tab) = self.current_tab_mut() {
                    tab.encoding = UwpEncoding::Utf16Be;
                    return true;
                }
                false
            }
            IDM_ENC_ANSI => {
                if let Some(tab) = self.current_tab_mut() {
                    tab.encoding = UwpEncoding::Ansi;
                    return true;
                }
                false
            }
            IDM_ABOUT => {
                self.about_open = true;
                self.active_menu = UwpActiveMenu::None;
                true
            }
            _ => false,
        }
    }

    /// Mirrors `uwp_notepad_wnd_proc`.
    pub fn wnd_proc(&mut self, msg: u32, wparam: u32, lparam: i32) -> i32 {
        match msg {
            UWP_WM_SIZE => {
                self.client_width = lparam & 0xFFFF;
                self.client_height = (lparam >> 16) & 0xFFFF;
                0
            }
            UWP_WM_COMMAND => {
                if self.dispatch_command(wparam & 0xFFFF) {
                    0
                } else {
                    1
                }
            }
            UWP_WM_LBUTTONDOWN => {
                let px = (lparam & 0xFFFF) as i16 as i32;
                let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                let hit = self.hit_test(px, py);

                if hit == ID_TAB_ADD_BTN {
                    self.new_tab("Untitled");
                    return 0;
                }
                if (ID_TAB_ITEM_BASE..ID_TAB_ITEM_BASE + UWP_MAX_TABS as u32).contains(&hit) {
                    let idx = (hit - ID_TAB_ITEM_BASE) as usize;
                    if idx < self.tabs.len() {
                        self.active_tab = idx;
                        self.settings_open = false;
                        self.active_menu = UwpActiveMenu::None;
                        self.recount_matches();
                    }
                    return 0;
                }
                if (ID_TAB_CLOSE_BASE..ID_TAB_CLOSE_BASE + UWP_MAX_TABS as u32).contains(&hit) {
                    let idx = (hit - ID_TAB_CLOSE_BASE) as usize;
                    self.request_close_tab(idx);
                    return 0;
                }
                match hit {
                    ID_MENU_FILE => {
                        self.active_menu = if self.active_menu == UwpActiveMenu::File {
                            UwpActiveMenu::None
                        } else {
                            UwpActiveMenu::File
                        };
                    }
                    ID_MENU_EDIT => {
                        self.active_menu = if self.active_menu == UwpActiveMenu::Edit {
                            UwpActiveMenu::None
                        } else {
                            UwpActiveMenu::Edit
                        };
                    }
                    ID_MENU_VIEW => {
                        self.active_menu = if self.active_menu == UwpActiveMenu::View {
                            UwpActiveMenu::None
                        } else {
                            UwpActiveMenu::View
                        };
                    }
                    ID_BTN_SETTINGS_GEAR => {
                        self.settings_open = !self.settings_open;
                        self.active_menu = UwpActiveMenu::None;
                    }
                    ID_SETTINGS_BACK_BTN => {
                        self.settings_open = false;
                    }
                    ID_CAPTION_MINIMIZE => {
                        self.is_minimized = true;
                    }
                    ID_CAPTION_MAXIMIZE => {
                        self.is_maximized = !self.is_maximized;
                    }
                    ID_CAPTION_CLOSE => {
                        self.should_close = true;
                    }
                    ID_FIND_EXPAND_REPLACE_BTN => {
                        self.replace_expanded = !self.replace_expanded;
                    }
                    ID_FIND_CLOSE_BTN => {
                        self.find_open = false;
                    }
                    ID_FIND_PREV_BTN => {
                        self.find_next(false);
                    }
                    ID_FIND_NEXT_BTN => {
                        self.find_next(true);
                    }
                    ID_FIND_MATCH_CASE => {
                        self.match_case = !self.match_case;
                        self.recount_matches();
                    }
                    ID_FIND_WRAP_AROUND => {
                        self.wrap_around = !self.wrap_around;
                    }
                    ID_REPLACE_ONE_BTN => {
                        self.replace_one();
                    }
                    ID_REPLACE_ALL_BTN => {
                        self.replace_all();
                    }
                    ID_STATUS_EOL => {
                        if let Some(t) = self.current_tab_mut() {
                            t.eol = t.eol.next();
                        }
                    }
                    ID_STATUS_ENCODING => {
                        if let Some(t) = self.current_tab_mut() {
                            t.encoding = t.encoding.next();
                        }
                    }
                    ID_STATUS_ZOOM => {
                        if let Some(t) = self.current_tab_mut() {
                            t.zoom_pct = UWP_ZOOM_DEFAULT;
                        }
                    }
                    ID_EDITOR_CANVAS => {
                        self.active_menu = UwpActiveMenu::None;
                    }
                    _ => {}
                }
                0
            }
            UWP_WM_KEYDOWN => {
                if wparam == UWP_VK_ESCAPE {
                    if self.active_menu != UwpActiveMenu::None {
                        self.active_menu = UwpActiveMenu::None;
                    } else if self.goto_open {
                        self.goto_open = false;
                    } else if self.about_open {
                        self.about_open = false;
                    } else if self.unsaved_prompt_tab.is_some() {
                        self.unsaved_prompt_tab = None;
                    } else if self.find_open {
                        self.find_open = false;
                    } else if self.settings_open {
                        self.settings_open = false;
                    }
                } else if wparam == UWP_VK_F3 {
                    self.find_next(true);
                } else if wparam == UWP_VK_F5 {
                    self.dispatch_command(IDM_EDIT_TIME_DATE);
                }
                0
            }
            UWP_WM_CHAR => {
                if (0x20..=0x7E).contains(&wparam) {
                    let ch = char::from(wparam as u8);
                    let mut buf = [0u8; 4];
                    let s = ch.encode_utf8(&mut buf);
                    self.insert_text(s);
                } else if wparam == UWP_VK_RETURN {
                    self.insert_text("\n");
                }
                0
            }
            UWP_WM_CLOSE => {
                self.should_close = true;
                0
            }
            _ => 0,
        }
    }

    /// Instantiates a live `RecompDialogTree` for Find / Replace.
    pub fn build_find_replace_tree(&self, base_hwnd: u32) -> RecompDialogTree {
        let mut tree = RecompDialogTree::from_spec(&DLG_FIND_REPLACE, base_hwnd, DialogBaseUnits::SEGOE_UI_9);
        tree.set_dlg_item_text(ID_FIND_EDIT, self.find_query.clone());
        tree.set_dlg_item_text(ID_REPLACE_EDIT, self.replace_query.clone());
        for c in &mut tree.children {
            if c.control_id == ID_FIND_MATCH_CASE {
                c.checked = self.match_case;
            } else if c.control_id == ID_FIND_WRAP_AROUND {
                c.checked = self.wrap_around;
            } else if matches!(
                c.control_id,
                ID_REPLACE_EDIT | ID_REPLACE_ONE_BTN | ID_REPLACE_ALL_BTN
            ) {
                c.visible = self.replace_expanded;
            }
        }
        tree
    }

    /// Instantiates a live `RecompDialogTree` for Go To Line.
    pub fn build_goto_tree(&self, base_hwnd: u32) -> RecompDialogTree {
        let mut tree = RecompDialogTree::from_spec(&DLG_GOTO_LINE, base_hwnd, DialogBaseUnits::SEGOE_UI_9);
        let cur_line = self.current_tab().map_or(1, |t| t.line);
        tree.set_dlg_item_text(ID_GOTO_LINE_EDIT, cur_line.to_string());
        tree
    }

    /// Instantiates a live `RecompDialogTree` for Settings.
    pub fn build_settings_tree(&self, base_hwnd: u32) -> RecompDialogTree {
        let mut tree = RecompDialogTree::from_spec(&DLG_SETTINGS_PAGE, base_hwnd, DialogBaseUnits::SEGOE_UI_9);
        tree.set_dlg_item_text(ID_SETTINGS_THEME_COMBO, self.theme_mode.label());
        tree.set_dlg_item_text(ID_SETTINGS_FONT_FAMILY, self.font_family.clone());
        tree.set_dlg_item_text(ID_SETTINGS_FONT_STYLE, self.font_style.clone());
        tree.set_dlg_item_text(ID_SETTINGS_FONT_SIZE, self.font_size.to_string());
        for c in &mut tree.children {
            if c.control_id == ID_SETTINGS_WORD_WRAP_TOGGLE {
                c.checked = self.word_wrap;
            } else if c.control_id == ID_SETTINGS_STATUS_BAR_TOGGLE {
                c.checked = self.status_bar_visible;
            } else if c.control_id == ID_SETTINGS_OPENING_BEHAVIOR {
                c.checked = self.open_previous_session;
            }
        }
        tree
    }

    /// Instantiates a live `RecompDialogTree` for Unsaved Changes prompt.
    pub fn build_unsaved_prompt_tree(&self, base_hwnd: u32) -> RecompDialogTree {
        let mut tree = RecompDialogTree::from_spec(&DLG_UNSAVED_PROMPT, base_hwnd, DialogBaseUnits::SEGOE_UI_9);
        let title = self
            .unsaved_prompt_tab
            .and_then(|i| self.tabs.get(i))
            .map_or("Untitled", |t| t.title.as_str());
        tree.set_dlg_item_text(6900, format!("Do you want to save changes to {title}?"));
        tree
    }

    /// Instantiates a live `RecompDialogTree` for About Notepad.
    pub fn build_about_tree(&self, base_hwnd: u32) -> RecompDialogTree {
        RecompDialogTree::from_spec(&DLG_ABOUT_NOTEPAD, base_hwnd, DialogBaseUnits::SEGOE_UI_9)
    }

    // -----------------------------------------------------------------------
    // Win11 Fluent / Mica RGBA32 software renderer
    // -----------------------------------------------------------------------

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(1) as usize;
        let h = height.max(1) as usize;
        let mut buf = vec![0u8; w * h * 4];

        let mut render_state = self.clone();
        render_state.client_width = width as i32;
        render_state.client_height = height as i32;
        let layout = render_state.compute_layout();

        let dark = self.theme_mode.is_dark();
        let mica_bg: [u8; 4] = if dark {
            [0x20, 0x20, 0x20, 0xFF]
        } else {
            [0xEE, 0xF2, 0xF7, 0xFF]
        };
        let active_tab_bg: [u8; 4] = if dark {
            [0x2C, 0x2C, 0x2C, 0xFF]
        } else {
            [0xF9, 0xF9, 0xF9, 0xFF]
        };
        let inactive_tab_bg: [u8; 4] = if dark {
            [0x24, 0x24, 0x24, 0xFF]
        } else {
            [0xE5, 0xEA, 0xF0, 0xFF]
        };
        let menu_bg: [u8; 4] = active_tab_bg;
        let editor_bg: [u8; 4] = if dark {
            [0x27, 0x27, 0x27, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        };
        let status_bg: [u8; 4] = if dark {
            [0x20, 0x20, 0x20, 0xFF]
        } else {
            [0xF3, 0xF3, 0xF3, 0xFF]
        };
        let border_col: [u8; 4] = if dark {
            [0x3D, 0x3D, 0x3D, 0xFF]
        } else {
            [0xE0, 0xE0, 0xE0, 0xFF]
        };
        let text_primary: [u8; 4] = if dark {
            [0xF3, 0xF3, 0xF3, 0xFF]
        } else {
            [0x1B, 0x1B, 0x1B, 0xFF]
        };
        let text_muted: [u8; 4] = if dark {
            [0xB4, 0xB4, 0xB4, 0xFF]
        } else {
            [0x5F, 0x5F, 0x5F, 0xFF]
        };
        let accent: [u8; 4] = if dark {
            [0x60, 0xCD, 0xFF, 0xFF]
        } else {
            [0x00, 0x67, 0xC0, 0xFF]
        };

        // 1. Fill base Mica background
        fill_rect_rgba(&mut buf, w, h, make_rect(0, 0, width as i32, height as i32), mica_bg);

        // 2. Notepad icon on left of Mica tab strip
        let icon_rect = make_rect(UWP_APP_ICON_PAD_LEFT, 10, 20, 20);
        fill_rect_rgba(&mut buf, w, h, icon_rect, [0x14, 0x79, 0xD3, 0xFF]);
        fill_rect_rgba(&mut buf, w, h, make_rect(icon_rect.x + 3, icon_rect.y + 4, 14, 3), [0x89, 0xD2, 0xFF, 0xFF]);
        fill_rect_rgba(&mut buf, w, h, make_rect(icon_rect.x + 3, icon_rect.y + 10, 14, 2), [0xFF, 0xFF, 0xFF, 0xFF]);
        fill_rect_rgba(&mut buf, w, h, make_rect(icon_rect.x + 3, icon_rect.y + 14, 10, 2), [0xFF, 0xFF, 0xFF, 0xFF]);

        // 3. Mica Tabs (with unsaved dot and close x)
        for (idx, tr) in layout.tab_rects.iter().enumerate() {
            let is_active = idx == self.active_tab;
            let bg = if is_active { active_tab_bg } else { inactive_tab_bg };
            fill_rounded_top_rect(&mut buf, w, h, *tr, bg, 6);
            if is_active {
                draw_rect_border(&mut buf, w, h, *tr, border_col);
                fill_rect_rgba(&mut buf, w, h, make_rect(tr.x + 1, tr.y + tr.h - 1, tr.w - 2, 2), active_tab_bg);
            }
            if let Some(tab) = self.tabs.get(idx) {
                let mut text_x = tr.x + 10;
                if tab.dirty {
                    // Win11 Notepad unsaved dot indicator
                    draw_filled_circle(&mut buf, w, h, text_x + 3, tr.y + tr.h / 2, 3, accent);
                    text_x += 12;
                }
                let close_r = layout.tab_close_rects[idx];
                draw_text_rgba32(
                    &mut buf,
                    w,
                    text_x,
                    tr.y + 10,
                    &tab.title,
                    text_primary,
                    TextStyle::regular(12.0),
                    close_r.x - 4,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    close_r.x + 6,
                    close_r.y + 4,
                    "x",
                    text_muted,
                    TextStyle::regular(11.0),
                    close_r.x + close_r.w,
                );
            }
        }

        // 4. `+` New Tab button
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            ThemeEra::Win11WinUi3,
            ThemePart::Button,
            ControlState::Normal,
            to_theme_rect(layout.add_tab_btn),
            Some("+"),
            0,
        );

        // 5. Win11 Caption buttons (-, [], X)
        draw_text_rgba32(
            &mut buf,
            w,
            layout.caption_min.x + 19,
            13,
            "-",
            text_primary,
            TextStyle::regular(12.0),
            layout.caption_min.x + layout.caption_min.w,
        );
        draw_rect_border(
            &mut buf,
            w,
            h,
            make_rect(layout.caption_max.x + 18, 15, 10, 10),
            text_primary,
        );
        draw_text_rgba32(
            &mut buf,
            w,
            layout.caption_close.x + 19,
            13,
            "X",
            text_primary,
            TextStyle::regular(12.0),
            layout.caption_close.x + layout.caption_close.w,
        );

        if self.settings_open {
            // Render Win11 Settings full-view page
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                make_rect(0, UWP_TAB_STRIP_HEIGHT, width as i32, height as i32 - UWP_TAB_STRIP_HEIGHT),
                status_bg,
            );
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::Button,
                ControlState::Normal,
                to_theme_rect(layout.settings_back_btn),
                Some("<-"),
                0,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                60,
                UWP_TAB_STRIP_HEIGHT + 14,
                "Settings",
                text_primary,
                TextStyle::bold(18.0),
                width as i32 - 16,
            );

            // Render Settings cards via uxtheme
            let card_w = (width as i32 - 80).clamp(240, 640);
            let card1 = make_rect(40, UWP_TAB_STRIP_HEIGHT + 56, card_w, 52);
            fill_rect_rgba(&mut buf, w, h, card1, active_tab_bg);
            draw_rect_border(&mut buf, w, h, card1, border_col);
            draw_theme_text_rgba32(
                &mut buf,
                w,
                ThemeEra::Win11WinUi3,
                ControlState::Normal,
                card1.x + 14,
                card1.y + 18,
                "App theme",
                Some(text_primary),
                card1.x + card1.w - 150,
            );
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::ComboBox,
                ControlState::Normal,
                ThemeRect::new(card1.x + card1.w - 144, card1.y + 12, 130, 28),
                Some(self.theme_mode.label()),
                0,
            );

            let card2 = make_rect(40, UWP_TAB_STRIP_HEIGHT + 118, card_w, 52);
            fill_rect_rgba(&mut buf, w, h, card2, active_tab_bg);
            draw_rect_border(&mut buf, w, h, card2, border_col);
            let font_summary = format!("Font: {} {} {}pt", self.font_family, self.font_style, self.font_size);
            draw_theme_text_rgba32(
                &mut buf,
                w,
                ThemeEra::Win11WinUi3,
                ControlState::Normal,
                card2.x + 14,
                card2.y + 18,
                &font_summary,
                Some(text_primary),
                card2.x + card2.w - 14,
            );

            let card3 = make_rect(40, UWP_TAB_STRIP_HEIGHT + 180, card_w, 52);
            fill_rect_rgba(&mut buf, w, h, card3, active_tab_bg);
            draw_rect_border(&mut buf, w, h, card3, border_col);
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::CheckBox,
                if self.word_wrap { ControlState::Checked } else { ControlState::Normal },
                ThemeRect::new(card3.x + 14, card3.y + 16, 120, 20),
                Some("Word wrap"),
                0,
            );
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::CheckBox,
                if self.status_bar_visible { ControlState::Checked } else { ControlState::Normal },
                ThemeRect::new(card3.x + 150, card3.y + 16, 150, 20),
                Some("Status bar"),
                0,
            );
            return buf;
        }

        // 6. Menu Bar (File / Edit / View + Settings gear)
        fill_rect_rgba(&mut buf, w, h, layout.menu_bar, menu_bg);
        fill_rect_rgba(
            &mut buf,
            w,
            h,
            make_rect(0, layout.menu_bar.y + layout.menu_bar.h - 1, width as i32, 1),
            border_col,
        );

        let menus = [
            (layout.menu_file, "File", UwpActiveMenu::File),
            (layout.menu_edit, "Edit", UwpActiveMenu::Edit),
            (layout.menu_view, "View", UwpActiveMenu::View),
        ];
        for (mr, label, which) in menus {
            if self.active_menu == which {
                fill_rect_rgba(&mut buf, w, h, mr, inactive_tab_bg);
            }
            draw_text_rgba32(
                &mut buf,
                w,
                mr.x + 10,
                mr.y + 7,
                label,
                text_primary,
                TextStyle::regular(12.0),
                mr.x + mr.w - 2,
            );
        }

        // Settings gear icon button on right of menu bar
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            ThemeEra::Win11WinUi3,
            ThemePart::Button,
            ControlState::Normal,
            to_theme_rect(layout.settings_gear),
            Some("*"),
            0,
        );

        // 7. Editor canvas
        fill_rect_rgba(&mut buf, w, h, layout.editor, editor_bg);
        if let Some(tab) = self.current_tab() {
            let font_px = ((self.font_size as f32) * (tab.zoom_pct as f32) / 100.0).clamp(9.0, 32.0);
            let style = TextStyle::mono(font_px);
            let line_h = (font_px + 6.0) as i32;
            let mut y = layout.editor.y + 12;
            let x = layout.editor.x + 14;
            let max_x = layout.editor.x + layout.editor.w - 14;
            let max_y = layout.editor.y + layout.editor.h - 8;

            if tab.text.is_empty() {
                // Caret at start of empty document
                fill_rect_rgba(&mut buf, w, h, make_rect(x, y, 2, line_h - 4), accent);
            } else {
                let mut byte_offset = 0usize;
                for line_str in tab.text.split('\n') {
                    if y + line_h > max_y {
                        break;
                    }
                    let line_end = byte_offset + line_str.len();
                    if tab.sel_end > tab.sel_start
                        && tab.sel_start < line_end
                        && tab.sel_end > byte_offset
                    {
                        let s0 = tab.sel_start.max(byte_offset) - byte_offset;
                        let s1 = tab.sel_end.min(line_end) - byte_offset;
                        let pre_w = measure_text_px(&line_str[..s0], style);
                        let sel_w = measure_text_px(&line_str[s0..s1], style).max(6);
                        fill_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            make_rect(x + pre_w, y - 1, sel_w, line_h - 2),
                            [0x00, 0x67, 0xC0, 0x66],
                        );
                    }
                    draw_text_rgba32(&mut buf, w, x, y, line_str, text_primary, style, max_x);
                    if tab.cursor_pos >= byte_offset && tab.cursor_pos <= line_end {
                        let cx_off = measure_text_px(&line_str[..(tab.cursor_pos - byte_offset)], style);
                        fill_rect_rgba(&mut buf, w, h, make_rect(x + cx_off, y, 2, line_h - 4), accent);
                    }
                    byte_offset = line_end + 1;
                    y += line_h;
                }
            }
        }

        // 8. Floating Find / Replace card overlay
        if self.find_open {
            fill_rect_rgba(&mut buf, w, h, layout.find_overlay, active_tab_bg);
            draw_rect_border(&mut buf, w, h, layout.find_overlay, border_col);

            let exp_label = if self.replace_expanded { "v" } else { ">" };
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::Button,
                ControlState::Normal,
                to_theme_rect(layout.find_expand_btn),
                Some(exp_label),
                0,
            );
            let find_display = if self.find_query.is_empty() {
                "Find"
            } else {
                self.find_query.as_str()
            };
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::Edit,
                ControlState::Normal,
                to_theme_rect(layout.find_input),
                Some(find_display),
                0,
            );
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::Button,
                if self.match_case { ControlState::Checked } else { ControlState::Normal },
                to_theme_rect(layout.find_match_case_btn),
                Some("Aa"),
                0,
            );
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::Button,
                if self.wrap_around { ControlState::Checked } else { ControlState::Normal },
                to_theme_rect(layout.find_wrap_btn),
                Some("W"),
                0,
            );
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::Button,
                ControlState::Normal,
                to_theme_rect(layout.find_prev_btn),
                Some("^"),
                0,
            );
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::Button,
                ControlState::Normal,
                to_theme_rect(layout.find_next_btn),
                Some("v"),
                0,
            );
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::Button,
                ControlState::Normal,
                to_theme_rect(layout.find_close_btn),
                Some("X"),
                0,
            );

            if self.replace_expanded {
                let rep_display = if self.replace_query.is_empty() {
                    "Replace"
                } else {
                    self.replace_query.as_str()
                };
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    ThemeEra::Win11WinUi3,
                    ThemePart::Edit,
                    ControlState::Normal,
                    to_theme_rect(layout.replace_input),
                    Some(rep_display),
                    0,
                );
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    ThemeEra::Win11WinUi3,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(layout.replace_one_btn),
                    Some("Replace"),
                    0,
                );
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    ThemeEra::Win11WinUi3,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(layout.replace_all_btn),
                    Some("All"),
                    0,
                );
            }
        }

        // 9. Status Bar (Ln/Col, char count, zoom, EOL, Encoding)
        if self.status_bar_visible {
            fill_rect_rgba(&mut buf, w, h, layout.status_bar, status_bg);
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                make_rect(0, layout.status_bar.y, width as i32, 1),
                border_col,
            );
            if let Some(tab) = self.current_tab() {
                let ln_col = format!("Ln {}, Col {}", tab.line, tab.col);
                let chars = format!("{} characters", tab.char_count());
                let zoom = format!("{}%", tab.zoom_pct);
                let sy = layout.status_bar.y + 8;

                draw_text_rgba32(
                    &mut buf,
                    w,
                    layout.status_ln_col.x,
                    sy,
                    &ln_col,
                    text_muted,
                    TextStyle::regular(11.0),
                    layout.status_ln_col.x + layout.status_ln_col.w,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    layout.status_chars.x,
                    sy,
                    &chars,
                    text_muted,
                    TextStyle::regular(11.0),
                    layout.status_chars.x + layout.status_chars.w,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    layout.status_zoom.x,
                    sy,
                    &zoom,
                    text_muted,
                    TextStyle::regular(11.0),
                    layout.status_zoom.x + layout.status_zoom.w,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    layout.status_eol.x,
                    sy,
                    tab.eol.status_label(),
                    text_muted,
                    TextStyle::regular(11.0),
                    layout.status_eol.x + layout.status_eol.w,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    layout.status_encoding.x,
                    sy,
                    tab.encoding.status_label(),
                    text_muted,
                    TextStyle::regular(11.0),
                    layout.status_encoding.x + layout.status_encoding.w,
                );
            }
        }

        // 10. Active menu dropdown overlay
        if self.active_menu != UwpActiveMenu::None {
            let (anchor, items): (PxRect, &[RecompMenuItem]) = match self.active_menu {
                UwpActiveMenu::File => (layout.menu_file, MENU_FILE_ITEMS),
                UwpActiveMenu::Edit => (layout.menu_edit, MENU_EDIT_ITEMS),
                UwpActiveMenu::View => (layout.menu_view, MENU_VIEW_ITEMS),
                UwpActiveMenu::None => (EMPTY_RECT, &[]),
            };
            let drop_w = 210;
            let mut drop_h = 8;
            for it in items {
                drop_h += if (it.flags & MF_SEPARATOR) != 0 { 9 } else { 24 };
            }
            let drop_r = make_rect(anchor.x, layout.menu_bar.y + layout.menu_bar.h, drop_w, drop_h);
            fill_rect_rgba(&mut buf, w, h, drop_r, active_tab_bg);
            draw_rect_border(&mut buf, w, h, drop_r, border_col);

            let mut iy = drop_r.y + 4;
            for it in items {
                if (it.flags & MF_SEPARATOR) != 0 {
                    fill_rect_rgba(&mut buf, w, h, make_rect(drop_r.x + 8, iy + 4, drop_r.w - 16, 1), border_col);
                    iy += 9;
                } else {
                    let clean = it.text.replace('&', "").replace('\t', "  ");
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        drop_r.x + 12,
                        iy + 5,
                        &clean,
                        text_primary,
                        TextStyle::regular(12.0),
                        drop_r.x + drop_r.w - 8,
                    );
                    iy += 24;
                }
            }
        }

        // 11. Modal dialog overlays rendered via RecompDialogTree
        if self.unsaved_prompt_tab.is_some() {
            let tree = self.build_unsaved_prompt_tree(0x9000);
            blit_centered_dialog(&mut buf, w, h, &tree, active_tab_bg);
        } else if self.goto_open {
            let tree = self.build_goto_tree(0x9100);
            blit_centered_dialog(&mut buf, w, h, &tree, active_tab_bg);
        } else if self.about_open {
            let tree = self.build_about_tree(0x9200);
            blit_centered_dialog(&mut buf, w, h, &tree, active_tab_bg);
        }

        buf
    }
}

// ---------------------------------------------------------------------------
// Software RGBA32 drawing helpers
// ---------------------------------------------------------------------------

const fn to_theme_rect(r: PxRect) -> ThemeRect {
    ThemeRect::new(r.x, r.y, r.w, r.h)
}

fn fill_rect_rgba(buf: &mut [u8], stride: usize, height: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(stride as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(height as i32).max(0) as usize;
    let alpha = rgba[3] as u32;
    for py in y0..y1 {
        let row = py * stride;
        for px in x0..x1 {
            let idx = (row + px) * 4;
            if alpha == 255 {
                buf[idx..idx + 4].copy_from_slice(&rgba);
            } else if alpha > 0 {
                let inv = 255 - alpha;
                buf[idx] = ((rgba[0] as u32 * alpha + buf[idx] as u32 * inv) / 255) as u8;
                buf[idx + 1] = ((rgba[1] as u32 * alpha + buf[idx + 1] as u32 * inv) / 255) as u8;
                buf[idx + 2] = ((rgba[2] as u32 * alpha + buf[idx + 2] as u32 * inv) / 255) as u8;
                buf[idx + 3] = 0xFF;
            }
        }
    }
}

fn fill_rounded_top_rect(
    buf: &mut [u8],
    stride: usize,
    height: usize,
    r: PxRect,
    rgba: [u8; 4],
    radius: i32,
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    for dy in 0..r.h {
        let inset = if dy < rad { rad - dy } else { 0 };
        fill_rect_rgba(
            buf,
            stride,
            height,
            make_rect(r.x + inset, r.y + dy, r.w - inset * 2, 1),
            rgba,
        );
    }
}

fn draw_rect_border(buf: &mut [u8], stride: usize, height: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect_rgba(buf, stride, height, make_rect(r.x, r.y, r.w, 1), rgba);
    fill_rect_rgba(buf, stride, height, make_rect(r.x, r.y + r.h - 1, r.w, 1), rgba);
    fill_rect_rgba(buf, stride, height, make_rect(r.x, r.y, 1, r.h), rgba);
    fill_rect_rgba(buf, stride, height, make_rect(r.x + r.w - 1, r.y, 1, r.h), rgba);
}

fn draw_filled_circle(
    buf: &mut [u8],
    stride: usize,
    height: usize,
    cx: i32,
    cy: i32,
    radius: i32,
    rgba: [u8; 4],
) {
    let r2 = radius * radius;
    for dy in -radius..=radius {
        for dx in -radius..=radius {
            if dx * dx + dy * dy <= r2 {
                let px = cx + dx;
                let py = cy + dy;
                if px >= 0 && py >= 0 && (px as usize) < stride && (py as usize) < height {
                    let idx = (py as usize * stride + px as usize) * 4;
                    buf[idx..idx + 4].copy_from_slice(&rgba);
                }
            }
        }
    }
}

fn blit_centered_dialog(
    buf: &mut [u8],
    stride: usize,
    height: usize,
    tree: &RecompDialogTree,
    bg: [u8; 4],
) {
    let dw = tree.client_size.w.max(120) as u32;
    let dh = tree.client_size.h.max(64) as u32;
    let dlg_buf = tree.render_rgba32(dw, dh, bg);
    let ox = ((stride as i32 - dw as i32) / 2).max(0);
    let oy = ((height as i32 - dh as i32) / 2).max(0);
    for dy in 0..(dh as usize) {
        let ty = oy as usize + dy;
        if ty >= height {
            break;
        }
        for dx in 0..(dw as usize) {
            let tx = ox as usize + dx;
            if tx >= stride {
                break;
            }
            let src = (dy * dw as usize + dx) * 4;
            let dst = (ty * stride + tx) * 4;
            buf[dst..dst + 4].copy_from_slice(&dlg_buf[src..src + 4]);
        }
    }
    draw_rect_border(
        buf,
        stride,
        height,
        make_rect(ox, oy, dw as i32, dh as i32),
        [0x80, 0x80, 0x80, 0xFF],
    );
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn pack_lparam(x: i32, y: i32) -> i32 {
        ((y & 0xFFFF) << 16) | (x & 0xFFFF)
    }

    #[test]
    fn test_initial_state_and_metadata() {
        let st = UwpNotepadState::new(1024, 680);
        assert_eq!(PE_FILE_NAME, "Notepad.exe");
        assert_eq!(PE_PACKAGE_FAMILY, "Microsoft.WindowsNotepad_8wekyb3d8bbwe");
        assert_eq!(st.tabs.len(), 1);
        assert_eq!(st.active_tab, 0);
        assert_eq!(st.tabs[0].title, "Untitled");
        assert!(!st.tabs[0].dirty);
        assert_eq!(st.tabs[0].line, 1);
        assert_eq!(st.tabs[0].col, 1);
        assert_eq!(st.tabs[0].eol, UwpEolMode::Crlf);
        assert_eq!(st.tabs[0].encoding, UwpEncoding::Utf8);
        assert_eq!(st.tabs[0].zoom_pct, 100);
        assert!(st.status_bar_visible);
        assert!(st.word_wrap);
    }

    #[test]
    fn test_mica_tabs_add_switch_unsaved_dot_and_close_prompt() {
        let mut st = UwpNotepadState::new(960, 640);
        let layout0 = st.compute_layout();
        let add_x = layout0.add_tab_btn.x + 10;
        let add_y = layout0.add_tab_btn.y + 10;
        assert_eq!(st.hit_test(add_x, add_y), ID_TAB_ADD_BTN);

        // Click + to open second tab
        st.wnd_proc(UWP_WM_LBUTTONDOWN, 0, pack_lparam(add_x, add_y));
        assert_eq!(st.tabs.len(), 2);
        assert_eq!(st.active_tab, 1);

        // Type text into tab 1 -> sets dirty (unsaved dot)
        st.insert_text("Hello\nWin11");
        assert!(st.tabs[1].dirty);
        assert_eq!(st.tabs[1].line, 2);
        assert_eq!(st.tabs[1].col, 6);

        // Request close on dirty tab -> triggers unsaved prompt instead of closing
        let layout1 = st.compute_layout();
        let close1 = layout1.tab_close_rects[1];
        assert_eq!(st.hit_test(close1.x + 5, close1.y + 5), ID_TAB_CLOSE_BASE + 1);
        st.wnd_proc(UWP_WM_LBUTTONDOWN, 0, pack_lparam(close1.x + 5, close1.y + 5));
        assert_eq!(st.unsaved_prompt_tab, Some(1));
        assert_eq!(st.tabs.len(), 2);

        // Save clears dirty flag, then closing succeeds immediately
        st.dispatch_command(IDM_FILE_SAVE);
        assert!(!st.tabs[1].dirty);
        assert!(st.request_close_tab(1));
        assert_eq!(st.tabs.len(), 1);
        assert_eq!(st.active_tab, 0);
    }

    #[test]
    fn test_menus_settings_gear_and_status_bar_hit_testing() {
        let mut st = UwpNotepadState::new(960, 640);
        let layout = st.compute_layout();

        // File / Edit / View menu triggers
        assert_eq!(st.hit_test(layout.menu_file.x + 10, layout.menu_file.y + 10), ID_MENU_FILE);
        assert_eq!(st.hit_test(layout.menu_edit.x + 10, layout.menu_edit.y + 10), ID_MENU_EDIT);
        assert_eq!(st.hit_test(layout.menu_view.x + 10, layout.menu_view.y + 10), ID_MENU_VIEW);
        assert_eq!(
            st.hit_test(layout.settings_gear.x + 10, layout.settings_gear.y + 10),
            ID_BTN_SETTINGS_GEAR
        );

        st.wnd_proc(
            UWP_WM_LBUTTONDOWN,
            0,
            pack_lparam(layout.menu_file.x + 10, layout.menu_file.y + 10),
        );
        assert_eq!(st.active_menu, UwpActiveMenu::File);

        // Open Settings via gear click
        st.wnd_proc(
            UWP_WM_LBUTTONDOWN,
            0,
            pack_lparam(layout.settings_gear.x + 10, layout.settings_gear.y + 10),
        );
        assert!(st.settings_open);
        assert_eq!(st.active_menu, UwpActiveMenu::None);

        // Close Settings via Back button
        let slayout = st.compute_layout();
        assert_eq!(
            st.hit_test(slayout.settings_back_btn.x + 10, slayout.settings_back_btn.y + 10),
            ID_SETTINGS_BACK_BTN
        );
        st.wnd_proc(
            UWP_WM_LBUTTONDOWN,
            0,
            pack_lparam(slayout.settings_back_btn.x + 10, slayout.settings_back_btn.y + 10),
        );
        assert!(!st.settings_open);

        // Status bar EOL and Encoding cycling on click
        let eol_pt = layout.status_eol;
        let enc_pt = layout.status_encoding;
        assert_eq!(st.hit_test(eol_pt.x + 10, eol_pt.y + 10), ID_STATUS_EOL);
        assert_eq!(st.hit_test(enc_pt.x + 10, enc_pt.y + 10), ID_STATUS_ENCODING);

        st.wnd_proc(UWP_WM_LBUTTONDOWN, 0, pack_lparam(eol_pt.x + 10, eol_pt.y + 10));
        assert_eq!(st.tabs[0].eol, UwpEolMode::Lf);
        st.wnd_proc(UWP_WM_LBUTTONDOWN, 0, pack_lparam(enc_pt.x + 10, enc_pt.y + 10));
        assert_eq!(st.tabs[0].encoding, UwpEncoding::Utf8Bom);
    }

    #[test]
    fn test_find_and_replace_state_machine() {
        let mut st = UwpNotepadState::new(960, 640);
        st.insert_text("alpha Beta alpha BETA alpha");
        st.tabs[0].cursor_pos = 0;
        st.tabs[0].sel_start = 0;
        st.tabs[0].sel_end = 0;

        st.dispatch_command(IDM_EDIT_FIND);
        assert!(st.find_open);
        assert!(!st.replace_expanded);

        st.find_query = "beta".to_string();
        st.match_case = false;
        st.recount_matches();
        assert_eq!(st.match_count, 2);

        assert!(st.find_next(true));
        assert_eq!(st.tabs[0].sel_start, 6);
        assert_eq!(st.tabs[0].sel_end, 10);

        st.match_case = true;
        st.recount_matches();
        assert_eq!(st.match_count, 0);

        st.match_case = false;
        st.dispatch_command(IDM_EDIT_REPLACE);
        assert!(st.replace_expanded);
        st.find_query = "alpha".to_string();
        st.replace_query = "gamma".to_string();
        let replaced = st.replace_all();
        assert_eq!(replaced, 3);
        assert_eq!(st.tabs[0].text, "gamma Beta gamma BETA gamma");

        // Undo restores previous text
        assert!(st.dispatch_command(IDM_EDIT_UNDO));
        assert_eq!(st.tabs[0].text, "alpha Beta alpha BETA alpha");
        assert!(st.dispatch_command(IDM_EDIT_REDO));
        assert_eq!(st.tabs[0].text, "gamma Beta gamma BETA gamma");
    }

    #[test]
    fn test_goto_zoom_clipboard_and_dialogs() {
        let mut st = UwpNotepadState::new(960, 640);
        st.insert_text("line1\nline2\nline3");
        assert!(st.goto_line(2));
        assert_eq!(st.tabs[0].line, 2);
        assert_eq!(st.tabs[0].col, 1);

        st.dispatch_command(IDM_EDIT_SELECT_ALL);
        assert!(st.dispatch_command(IDM_EDIT_COPY));
        assert_eq!(st.clipboard, "line1\nline2\nline3");
        assert!(st.dispatch_command(IDM_EDIT_CUT));
        assert!(st.tabs[0].text.is_empty());
        assert!(st.dispatch_command(IDM_EDIT_PASTE));
        assert_eq!(st.tabs[0].text, "line1\nline2\nline3");

        st.dispatch_command(IDM_VIEW_ZOOM_IN);
        assert_eq!(st.tabs[0].zoom_pct, 110);
        st.dispatch_command(IDM_VIEW_ZOOM_OUT);
        assert_eq!(st.tabs[0].zoom_pct, 100);
        st.dispatch_command(IDM_VIEW_ZOOM_IN);
        st.dispatch_command(IDM_VIEW_ZOOM_RESTORE);
        assert_eq!(st.tabs[0].zoom_pct, 100);

        assert!(!MENU_MAIN.is_empty());
        assert!(!ACCEL_TABLE.is_empty());
        let fr_tree = st.build_find_replace_tree(0x1000);
        assert_eq!(fr_tree.dialog_res_id, IDD_FIND_REPLACE);
        let gt_tree = st.build_goto_tree(0x2000);
        assert_eq!(gt_tree.dialog_res_id, IDD_GOTO_LINE);
        let st_tree = st.build_settings_tree(0x3000);
        assert_eq!(st_tree.dialog_res_id, IDD_SETTINGS_PAGE);
        let up_tree = st.build_unsaved_prompt_tree(0x4000);
        assert_eq!(up_tree.dialog_res_id, IDD_UNSAVED_PROMPT);
        let ab_tree = st.build_about_tree(0x5000);
        assert_eq!(ab_tree.dialog_res_id, IDD_ABOUT_NOTEPAD);
    }

    #[test]
    fn test_rgba32_rendering_light_dark_find_and_settings() {
        let mut st = UwpNotepadState::new(800, 520);
        st.insert_text("Windows 11 Tabbed Notepad\nMica + Fluent");
        st.new_tab("notes.txt");
        st.insert_text("Second tab content");

        // Light mode + Find/Replace overlay
        st.dispatch_command(IDM_EDIT_REPLACE);
        let light_buf = st.render_rgba32(800, 520);
        assert_eq!(light_buf.len(), 800 * 520 * 4);
        assert!(light_buf.chunks_exact(4).all(|px| px[3] == 0xFF));

        // Dark mode must produce visually distinct pixels
        st.dispatch_command(IDM_THEME_DARK);
        let dark_buf = st.render_rgba32(800, 520);
        assert_eq!(dark_buf.len(), 800 * 520 * 4);
        assert_ne!(light_buf, dark_buf);

        // Settings overlay renders cleanly
        st.dispatch_command(IDM_OPEN_SETTINGS);
        let settings_buf = st.render_rgba32(800, 520);
        assert_eq!(settings_buf.len(), 800 * 520 * 4);
        assert_ne!(dark_buf, settings_buf);

        // Unsaved prompt modal renders cleanly
        st.dispatch_command(IDM_CLOSE_SETTINGS);
        st.request_close_tab(1);
        assert_eq!(st.unsaved_prompt_tab, Some(1));
        let modal_buf = st.render_rgba32(800, 520);
        assert_eq!(modal_buf.len(), 800 * 520 * 4);
        assert_ne!(dark_buf, modal_buf);
    }
}
