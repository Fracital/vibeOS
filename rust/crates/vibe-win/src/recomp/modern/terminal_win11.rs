//! Reassembled Windows 11 Windows Terminal (`WindowsTerminal.exe`, x64, WinUI 3 / ConPTY).
//!
//! Models the Windows 11 inbox Windows Terminal (`Microsoft.WindowsTerminal_8wekyb3d8bbwe`,
//! version `1.21.2911.0`) in `#![forbid(unsafe_code)]` Rust:
//! - Multi-tab shell host supporting Windows PowerShell, Command Prompt, Ubuntu (WSL), and
//!   Git Bash profiles with authentic built-in profile GUIDs
//! - Recursive vertical and horizontal split panes with ratio resizing, directional focus
//!   navigation, pane zoom, and split collapse on close
//! - Authentic `settings.json` serializer and parser with schema URI, profiles, color schemes,
//!   font settings, and backdrop controls
//! - Windows 11 Acrylic, Mica, Mica Alt, and Opaque backdrop compositing rendered with
//!   `RecompDialogTree` and `uxtheme` (`ThemeEra::Win11WinUi3`) into RGBA32 framebuffers
//! - Interactive Settings, Find, Command Palette, Rename Tab, and About dialogs plus
//!   New Tab dropdown, Tab context, Pane context, and Window system menus.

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

/// Authentic PE metadata for Windows 11 `WindowsTerminal.exe`.
pub const PE_FILE_NAME: &str = "WindowsTerminal.exe";
pub const PE_ORIGINAL_NAME: &str = "WindowsTerminal.exe";
pub const PE_PACKAGE_FAMILY: &str = "Microsoft.WindowsTerminal_8wekyb3d8bbwe";
pub const PE_FILE_VERSION: &str = "1.21.2911.0";
pub const PE_PRODUCT_VERSION: &str = "1.21.2911.0";
pub const PE_FILE_DESCRIPTION: &str = "Windows Terminal";
pub const PE_COMPANY_NAME: &str = "Microsoft Corporation";
pub const PE_LEGAL_COPYRIGHT: &str =
    "Copyright (C) Microsoft Corporation. All rights reserved.";
pub const PE_ARCH: &str = "x64";
pub const PE_MACHINE: u16 = 0x8664;
pub const PE_SUBSYSTEM: u16 = 2; // IMAGE_SUBSYSTEM_WINDOWS_GUI
pub const PE_IMAGE_BYTES: usize = 612_352;
pub const PE_ENTRY_RVA: u32 = 0x0003_4A10;

pub const SETTINGS_JSON_PATH: &str =
    r"%LOCALAPPDATA%\Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState\settings.json";
pub const SETTINGS_SCHEMA_URI: &str = "https://aka.ms/terminal-profiles-schema";

/// Authentic built-in Windows Terminal profile GUIDs.
pub const GUID_POWERSHELL: &str = "{61c54bbd-c2c6-5271-96e7-009a87ff44bf}";
pub const GUID_CMD: &str = "{0caa0dad-35be-5f56-a8ff-afceeeaa6101}";
pub const GUID_UBUNTU: &str = "{2c4de342-38b7-51cf-b940-2309a097f518}";
pub const GUID_GIT_BASH: &str = "{2ece5bfe-50ed-5f3a-ab87-5cd4baafed2b}";
pub const GUID_AZURE_CLOUD: &str = "{b453ae62-4e3d-5e58-b989-0a998ec441b8}";

/// Primary PE import DLLs for WindowsTerminal.exe and TerminalApp.dll.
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
    "TerminalApp.dll",
];

// ---------------------------------------------------------------------------
// Command IDs (WM_COMMAND / Action dispatch)
// ---------------------------------------------------------------------------

pub const IDM_NEW_TAB_DEFAULT: u32 = 40001;
pub const IDM_NEW_TAB_POWERSHELL: u32 = 40002;
pub const IDM_NEW_TAB_CMD: u32 = 40003;
pub const IDM_NEW_TAB_UBUNTU: u32 = 40004;
pub const IDM_NEW_TAB_BASH: u32 = 40005;
pub const IDM_DUPLICATE_TAB: u32 = 40006;
pub const IDM_CLOSE_TAB: u32 = 40007;
pub const IDM_CLOSE_OTHER_TABS: u32 = 40008;
pub const IDM_CLOSE_TABS_RIGHT: u32 = 40009;
pub const IDM_NEXT_TAB: u32 = 40010;
pub const IDM_PREV_TAB: u32 = 40011;
pub const IDM_RENAME_TAB: u32 = 40012;
pub const IDM_REOPEN_CLOSED_TAB: u32 = 40013;
pub const IDM_MOVE_TAB_LEFT: u32 = 40014;
pub const IDM_MOVE_TAB_RIGHT: u32 = 40015;
pub const IDM_NEW_TAB_AZURE: u32 = 40016;

pub const IDM_SPLIT_AUTO: u32 = 40020;
pub const IDM_SPLIT_RIGHT: u32 = 40021;
pub const IDM_SPLIT_DOWN: u32 = 40022;
pub const IDM_CLOSE_PANE: u32 = 40023;
pub const IDM_FOCUS_LEFT: u32 = 40024;
pub const IDM_FOCUS_RIGHT: u32 = 40025;
pub const IDM_FOCUS_UP: u32 = 40026;
pub const IDM_FOCUS_DOWN: u32 = 40027;
pub const IDM_RESIZE_LEFT: u32 = 40028;
pub const IDM_RESIZE_RIGHT: u32 = 40029;
pub const IDM_RESIZE_UP: u32 = 40030;
pub const IDM_RESIZE_DOWN: u32 = 40031;
pub const IDM_TOGGLE_PANE_ZOOM: u32 = 40032;
pub const IDM_EQUALIZE_SPLITS: u32 = 40033;
pub const IDM_SWAP_PANE: u32 = 40034;

pub const IDM_COPY: u32 = 40040;
pub const IDM_PASTE: u32 = 40041;
pub const IDM_SELECT_ALL: u32 = 40042;
pub const IDM_FIND: u32 = 40043;
pub const IDM_CLEAR_BUFFER: u32 = 40044;
pub const IDM_EXPORT_TEXT: u32 = 40045;

pub const IDM_ZOOM_IN: u32 = 40050;
pub const IDM_ZOOM_OUT: u32 = 40051;
pub const IDM_ZOOM_RESET: u32 = 40052;
pub const IDM_TOGGLE_FOCUS_MODE: u32 = 40053;
pub const IDM_TOGGLE_FULLSCREEN: u32 = 40054;
pub const IDM_TOGGLE_ALWAYS_ON_TOP: u32 = 40055;

pub const IDM_COMMAND_PALETTE: u32 = 40060;
pub const IDM_SETTINGS_UI: u32 = 40061;
pub const IDM_SETTINGS_JSON: u32 = 40062;
pub const IDM_RELOAD_SETTINGS: u32 = 40063;
pub const IDM_ABOUT: u32 = 40064;
pub const IDM_EXIT: u32 = 40065;

pub const IDM_BACKDROP_OPAQUE: u32 = 40070;
pub const IDM_BACKDROP_ACRYLIC: u32 = 40071;
pub const IDM_BACKDROP_MICA: u32 = 40072;
pub const IDM_BACKDROP_MICA_ALT: u32 = 40073;
pub const IDM_CYCLE_COLOR_SCHEME: u32 = 40074;
pub const IDM_TOGGLE_THEME: u32 = 40075;

pub const IDM_TAB_COLOR_DEFAULT: u32 = 40080;
pub const IDM_TAB_COLOR_RED: u32 = 40081;
pub const IDM_TAB_COLOR_ORANGE: u32 = 40082;
pub const IDM_TAB_COLOR_YELLOW: u32 = 40083;
pub const IDM_TAB_COLOR_GREEN: u32 = 40084;
pub const IDM_TAB_COLOR_BLUE: u32 = 40085;
pub const IDM_TAB_COLOR_PURPLE: u32 = 40086;

// ---------------------------------------------------------------------------
// Dialog and Control IDs
// ---------------------------------------------------------------------------

pub const IDD_SETTINGS: u32 = 3001;
pub const IDD_FIND: u32 = 3002;
pub const IDD_COMMAND_PALETTE: u32 = 3003;
pub const IDD_RENAME_TAB: u32 = 3004;
pub const IDD_ABOUT: u32 = 3005;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

pub const IDC_SETTINGS_DEFAULT_PROFILE: u32 = 3101;
pub const IDC_SETTINGS_THEME: u32 = 3102;
pub const IDC_SETTINGS_BACKDROP: u32 = 3103;
pub const IDC_SETTINGS_OPACITY: u32 = 3104;
pub const IDC_SETTINGS_FONT_FACE: u32 = 3105;
pub const IDC_SETTINGS_FONT_SIZE: u32 = 3106;
pub const IDC_SETTINGS_COLOR_SCHEME: u32 = 3107;
pub const IDC_SETTINGS_ALWAYS_TABS: u32 = 3108;
pub const IDC_SETTINGS_CONFIRM_CLOSE: u32 = 3109;
pub const IDC_SETTINGS_OPEN_JSON: u32 = 3110;

pub const IDC_FIND_EDIT: u32 = 3201;
pub const IDC_FIND_MATCH_CASE: u32 = 3202;
pub const IDC_FIND_PREV: u32 = 3203;
pub const IDC_FIND_NEXT: u32 = 3204;
pub const IDC_FIND_COUNT: u32 = 3205;

pub const IDC_PALETTE_EDIT: u32 = 3301;
pub const IDC_PALETTE_LIST: u32 = 3302;
pub const IDC_PALETTE_RUN: u32 = 3303;

pub const IDC_RENAME_EDIT: u32 = 3401;

pub const IDC_ABOUT_VERSION: u32 = 3501;
pub const IDC_ABOUT_PACKAGE: u32 = 3502;
pub const IDC_ABOUT_COPYRIGHT: u32 = 3503;

// Win32 style constants for dialog templates.
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CHILD: u32 = 0x4000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_POPUP: u32 = 0x8000_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const CBS_DROPDOWNLIST: u32 = 0x0000_0003;
const LBS_NOTIFY: u32 = 0x0000_0001;
const MF_STRING: u32 = 0x0000_0000;
const MF_POPUP: u32 = 0x0000_0010;
const MF_SEPARATOR: u32 = 0x0000_0800;

// Accelerator flags.
pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

/// Authentic Windows Terminal keyboard shortcut table.
pub const ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'T' as u16, cmd: IDM_NEW_TAB_DEFAULT as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'1' as u16, cmd: IDM_NEW_TAB_POWERSHELL as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'2' as u16, cmd: IDM_NEW_TAB_CMD as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'3' as u16, cmd: IDM_NEW_TAB_AZURE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'4' as u16, cmd: IDM_NEW_TAB_UBUNTU as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'5' as u16, cmd: IDM_NEW_TAB_BASH as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'D' as u16, cmd: IDM_DUPLICATE_TAB as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'W' as u16, cmd: IDM_CLOSE_PANE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x09, cmd: IDM_NEXT_TAB as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: 0x09, cmd: IDM_PREV_TAB as u16 },
    RecompAccel { virt: FVIRTKEY | FALT | FSHIFT, key: b'D' as u16, cmd: IDM_SPLIT_AUTO as u16 },
    RecompAccel { virt: FVIRTKEY | FALT | FSHIFT, key: 0xBB, cmd: IDM_SPLIT_RIGHT as u16 },
    RecompAccel { virt: FVIRTKEY | FALT | FSHIFT, key: 0xBD, cmd: IDM_SPLIT_DOWN as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'Z' as u16, cmd: IDM_TOGGLE_PANE_ZOOM as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'C' as u16, cmd: IDM_COPY as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'V' as u16, cmd: IDM_PASTE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'F' as u16, cmd: IDM_FIND as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'P' as u16, cmd: IDM_COMMAND_PALETTE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0xBC, cmd: IDM_SETTINGS_UI as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: 0xBC, cmd: IDM_SETTINGS_JSON as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0xBB, cmd: IDM_ZOOM_IN as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0xBD, cmd: IDM_ZOOM_OUT as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'0' as u16, cmd: IDM_ZOOM_RESET as u16 },
    RecompAccel { virt: FVIRTKEY, key: 0x7A, cmd: IDM_TOGGLE_FULLSCREEN as u16 }, // F11
];

// ---------------------------------------------------------------------------
// Authentic RecompMenuItem Trees
// ---------------------------------------------------------------------------

pub const MENU_TAB_COLOR_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_TAB_COLOR_DEFAULT, flags: MF_STRING, text: "Default", children: &[] },
    RecompMenuItem { id: IDM_TAB_COLOR_RED, flags: MF_STRING, text: "Crimson Red", children: &[] },
    RecompMenuItem { id: IDM_TAB_COLOR_ORANGE, flags: MF_STRING, text: "Tangerine", children: &[] },
    RecompMenuItem { id: IDM_TAB_COLOR_YELLOW, flags: MF_STRING, text: "Amber", children: &[] },
    RecompMenuItem { id: IDM_TAB_COLOR_GREEN, flags: MF_STRING, text: "Emerald", children: &[] },
    RecompMenuItem { id: IDM_TAB_COLOR_BLUE, flags: MF_STRING, text: "Cobalt Blue", children: &[] },
    RecompMenuItem { id: IDM_TAB_COLOR_PURPLE, flags: MF_STRING, text: "Violet", children: &[] },
];

pub const MENU_SPLIT_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_SPLIT_AUTO, flags: MF_STRING, text: "Split Auto\tAlt+Shift+D", children: &[] },
    RecompMenuItem { id: IDM_SPLIT_RIGHT, flags: MF_STRING, text: "Split Right\tAlt+Shift++", children: &[] },
    RecompMenuItem { id: IDM_SPLIT_DOWN, flags: MF_STRING, text: "Split Down\tAlt+Shift+-", children: &[] },
];

pub const MENU_NEW_TAB_DROPDOWN: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_NEW_TAB_POWERSHELL, flags: MF_STRING, text: "Windows PowerShell\tCtrl+Shift+1", children: &[] },
    RecompMenuItem { id: IDM_NEW_TAB_CMD, flags: MF_STRING, text: "Command Prompt\tCtrl+Shift+2", children: &[] },
    RecompMenuItem { id: IDM_NEW_TAB_AZURE, flags: MF_STRING, text: "Azure Cloud Shell\tCtrl+Shift+3", children: &[] },
    RecompMenuItem { id: IDM_NEW_TAB_UBUNTU, flags: MF_STRING, text: "Ubuntu\tCtrl+Shift+4", children: &[] },
    RecompMenuItem { id: IDM_NEW_TAB_BASH, flags: MF_STRING, text: "Git Bash\tCtrl+Shift+5", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_SETTINGS_UI, flags: MF_STRING, text: "Settings\tCtrl+,", children: &[] },
    RecompMenuItem { id: IDM_SETTINGS_JSON, flags: MF_STRING, text: "Open JSON file\tCtrl+Shift+,", children: &[] },
    RecompMenuItem { id: IDM_COMMAND_PALETTE, flags: MF_STRING, text: "Command Palette\tCtrl+Shift+P", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_ABOUT, flags: MF_STRING, text: "About", children: &[] },
];

pub const MENU_TAB_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "Color...", children: MENU_TAB_COLOR_SUBMENU },
    RecompMenuItem { id: IDM_RENAME_TAB, flags: MF_STRING, text: "Rename Tab", children: &[] },
    RecompMenuItem { id: IDM_DUPLICATE_TAB, flags: MF_STRING, text: "Duplicate Tab\tCtrl+Shift+D", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "Split Tab", children: MENU_SPLIT_SUBMENU },
    RecompMenuItem { id: IDM_EXPORT_TEXT, flags: MF_STRING, text: "Export Text", children: &[] },
    RecompMenuItem { id: IDM_FIND, flags: MF_STRING, text: "Find...\tCtrl+Shift+F", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_CLOSE_TAB, flags: MF_STRING, text: "Close Tab", children: &[] },
    RecompMenuItem { id: IDM_CLOSE_OTHER_TABS, flags: MF_STRING, text: "Close Other Tabs", children: &[] },
    RecompMenuItem { id: IDM_CLOSE_TABS_RIGHT, flags: MF_STRING, text: "Close Tabs to the Right", children: &[] },
];

pub const MENU_PANE_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_COPY, flags: MF_STRING, text: "Copy\tCtrl+Shift+C", children: &[] },
    RecompMenuItem { id: IDM_PASTE, flags: MF_STRING, text: "Paste\tCtrl+Shift+V", children: &[] },
    RecompMenuItem { id: IDM_SELECT_ALL, flags: MF_STRING, text: "Select All", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_SPLIT_RIGHT, flags: MF_STRING, text: "Split Right", children: &[] },
    RecompMenuItem { id: IDM_SPLIT_DOWN, flags: MF_STRING, text: "Split Down", children: &[] },
    RecompMenuItem { id: IDM_TOGGLE_PANE_ZOOM, flags: MF_STRING, text: "Toggle Pane Zoom", children: &[] },
    RecompMenuItem { id: IDM_CLOSE_PANE, flags: MF_STRING, text: "Close Pane\tCtrl+Shift+W", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FIND, flags: MF_STRING, text: "Find...\tCtrl+Shift+F", children: &[] },
    RecompMenuItem { id: IDM_CLEAR_BUFFER, flags: MF_STRING, text: "Clear Buffer", children: &[] },
    RecompMenuItem { id: IDM_SETTINGS_UI, flags: MF_STRING, text: "Settings...", children: &[] },
];

pub const MENU_WINDOW_SYSTEM: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_TOGGLE_ALWAYS_ON_TOP, flags: MF_STRING, text: "Always on Top", children: &[] },
    RecompMenuItem { id: IDM_TOGGLE_FOCUS_MODE, flags: MF_STRING, text: "Focus Mode", children: &[] },
    RecompMenuItem { id: IDM_TOGGLE_FULLSCREEN, flags: MF_STRING, text: "Full Screen\tF11", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_BACKDROP_OPAQUE, flags: MF_STRING, text: "Backdrop: Opaque", children: &[] },
    RecompMenuItem { id: IDM_BACKDROP_ACRYLIC, flags: MF_STRING, text: "Backdrop: Acrylic", children: &[] },
    RecompMenuItem { id: IDM_BACKDROP_MICA, flags: MF_STRING, text: "Backdrop: Mica", children: &[] },
    RecompMenuItem { id: IDM_BACKDROP_MICA_ALT, flags: MF_STRING, text: "Backdrop: Mica Alt", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_SETTINGS_UI, flags: MF_STRING, text: "Settings\tCtrl+,", children: &[] },
    RecompMenuItem { id: IDM_EXIT, flags: MF_STRING, text: "Close\tAlt+F4", children: &[] },
];

pub const ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[
    ("NEW_TAB_DROPDOWN", MENU_NEW_TAB_DROPDOWN),
    ("TAB_CONTEXT", MENU_TAB_CONTEXT),
    ("PANE_CONTEXT", MENU_PANE_CONTEXT),
    ("WINDOW_SYSTEM", MENU_WINDOW_SYSTEM),
];

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec / RecompControlSpec Templates
// ---------------------------------------------------------------------------

pub const DLG_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 3090, class_name: "STATIC", text: "Default profile:", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 12, y: 12, cx: 90, cy: 10 },
    RecompControlSpec { id: IDC_SETTINGS_DEFAULT_PROFILE, class_name: "COMBOBOX", text: "Windows PowerShell", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST, ex_style: 0, x: 110, y: 10, cx: 196, cy: 14 },
    RecompControlSpec { id: 3091, class_name: "STATIC", text: "Application theme:", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 12, y: 32, cx: 90, cy: 10 },
    RecompControlSpec { id: IDC_SETTINGS_THEME, class_name: "COMBOBOX", text: "Dark", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST, ex_style: 0, x: 110, y: 30, cx: 196, cy: 14 },
    RecompControlSpec { id: 3092, class_name: "STATIC", text: "Window backdrop:", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 12, y: 52, cx: 90, cy: 10 },
    RecompControlSpec { id: IDC_SETTINGS_BACKDROP, class_name: "COMBOBOX", text: "Mica", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST, ex_style: 0, x: 110, y: 50, cx: 196, cy: 14 },
    RecompControlSpec { id: 3093, class_name: "STATIC", text: "Acrylic opacity (%):", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 12, y: 72, cx: 90, cy: 10 },
    RecompControlSpec { id: IDC_SETTINGS_OPACITY, class_name: "EDIT", text: "80", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER, ex_style: 0, x: 110, y: 70, cx: 60, cy: 14 },
    RecompControlSpec { id: 3094, class_name: "STATIC", text: "Font face:", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 12, y: 92, cx: 90, cy: 10 },
    RecompControlSpec { id: IDC_SETTINGS_FONT_FACE, class_name: "EDIT", text: "Cascadia Mono", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER, ex_style: 0, x: 110, y: 90, cx: 120, cy: 14 },
    RecompControlSpec { id: 3095, class_name: "STATIC", text: "Size:", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 236, y: 92, cx: 24, cy: 10 },
    RecompControlSpec { id: IDC_SETTINGS_FONT_SIZE, class_name: "EDIT", text: "12", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER, ex_style: 0, x: 264, y: 90, cx: 42, cy: 14 },
    RecompControlSpec { id: 3096, class_name: "STATIC", text: "Color scheme:", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 12, y: 112, cx: 90, cy: 10 },
    RecompControlSpec { id: IDC_SETTINGS_COLOR_SCHEME, class_name: "COMBOBOX", text: "Campbell", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST, ex_style: 0, x: 110, y: 110, cx: 196, cy: 14 },
    RecompControlSpec { id: IDC_SETTINGS_ALWAYS_TABS, class_name: "BUTTON", text: "Always show tabs", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 12, y: 134, cx: 140, cy: 12 },
    RecompControlSpec { id: IDC_SETTINGS_CONFIRM_CLOSE, class_name: "BUTTON", text: "Confirm closing all tabs", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 160, y: 134, cx: 146, cy: 12 },
    RecompControlSpec { id: IDC_SETTINGS_OPEN_JSON, class_name: "BUTTON", text: "Open JSON file", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP, ex_style: 0, x: 12, y: 162, cx: 88, cy: 16 },
    RecompControlSpec { id: IDOK, class_name: "BUTTON", text: "Save", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON, ex_style: 0, x: 196, y: 162, cx: 52, cy: 16 },
    RecompControlSpec { id: IDCANCEL, class_name: "BUTTON", text: "Cancel", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP, ex_style: 0, x: 254, y: 162, cx: 52, cy: 16 },
];

pub const DLG_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETTINGS,
    title: "Windows Terminal Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 320,
    cy: 190,
    controls: DLG_SETTINGS_CONTROLS,
};

pub const DLG_FIND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_FIND_EDIT, class_name: "EDIT", text: "", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER, ex_style: 0, x: 8, y: 8, cx: 118, cy: 14 },
    RecompControlSpec { id: IDC_FIND_PREV, class_name: "BUTTON", text: "Up", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP, ex_style: 0, x: 130, y: 8, cx: 24, cy: 14 },
    RecompControlSpec { id: IDC_FIND_NEXT, class_name: "BUTTON", text: "Dn", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON, ex_style: 0, x: 158, y: 8, cx: 24, cy: 14 },
    RecompControlSpec { id: IDCANCEL, class_name: "BUTTON", text: "X", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP, ex_style: 0, x: 186, y: 8, cx: 18, cy: 14 },
    RecompControlSpec { id: IDC_FIND_MATCH_CASE, class_name: "BUTTON", text: "Match case", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 8, y: 28, cx: 76, cy: 12 },
    RecompControlSpec { id: IDC_FIND_COUNT, class_name: "STATIC", text: "0/0", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 130, y: 29, cx: 74, cy: 10 },
];

pub const DLG_FIND: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FIND,
    title: "Find",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 212,
    cy: 48,
    controls: DLG_FIND_CONTROLS,
};

pub const DLG_COMMAND_PALETTE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_PALETTE_EDIT, class_name: "EDIT", text: "", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER, ex_style: 0, x: 8, y: 8, cx: 244, cy: 15 },
    RecompControlSpec { id: IDC_PALETTE_LIST, class_name: "LISTBOX", text: "", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LBS_NOTIFY, ex_style: 0, x: 8, y: 28, cx: 244, cy: 108 },
    RecompControlSpec { id: IDC_PALETTE_RUN, class_name: "BUTTON", text: "Run", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON, ex_style: 0, x: 148, y: 142, cx: 48, cy: 15 },
    RecompControlSpec { id: IDCANCEL, class_name: "BUTTON", text: "Close", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP, ex_style: 0, x: 202, y: 142, cx: 50, cy: 15 },
];

pub const DLG_COMMAND_PALETTE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_COMMAND_PALETTE,
    title: "Command Palette",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 260,
    cy: 166,
    controls: DLG_COMMAND_PALETTE_CONTROLS,
};

pub const DLG_RENAME_TAB_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 3400, class_name: "STATIC", text: "New tab title:", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 10, y: 10, cx: 170, cy: 10 },
    RecompControlSpec { id: IDC_RENAME_EDIT, class_name: "EDIT", text: "", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER, ex_style: 0, x: 10, y: 24, cx: 176, cy: 14 },
    RecompControlSpec { id: IDOK, class_name: "BUTTON", text: "OK", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON, ex_style: 0, x: 82, y: 48, cx: 48, cy: 15 },
    RecompControlSpec { id: IDCANCEL, class_name: "BUTTON", text: "Cancel", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP, ex_style: 0, x: 136, y: 48, cx: 50, cy: 15 },
];

pub const DLG_RENAME_TAB: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RENAME_TAB,
    title: "Rename Tab",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 196,
    cy: 72,
    controls: DLG_RENAME_TAB_CONTROLS,
};

pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 3500, class_name: "STATIC", text: "Windows Terminal", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 12, y: 10, cx: 190, cy: 12 },
    RecompControlSpec { id: IDC_ABOUT_VERSION, class_name: "STATIC", text: "Version: 1.21.2911.0", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 12, y: 26, cx: 190, cy: 10 },
    RecompControlSpec { id: IDC_ABOUT_PACKAGE, class_name: "STATIC", text: "Microsoft.WindowsTerminal_8wekyb3d8bbwe", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 12, y: 40, cx: 196, cy: 10 },
    RecompControlSpec { id: IDC_ABOUT_COPYRIGHT, class_name: "STATIC", text: "Copyright (C) Microsoft Corporation.", style: WS_CHILD | WS_VISIBLE, ex_style: 0, x: 12, y: 56, cx: 190, cy: 10 },
    RecompControlSpec { id: IDOK, class_name: "BUTTON", text: "OK", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON, ex_style: 0, x: 154, y: 78, cx: 50, cy: 15 },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About Windows Terminal",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 216,
    cy: 102,
    controls: DLG_ABOUT_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_SETTINGS,
    &DLG_FIND,
    &DLG_COMMAND_PALETTE,
    &DLG_RENAME_TAB,
    &DLG_ABOUT,
];

// ---------------------------------------------------------------------------
// Color Schemes, Themes, and Backdrop Materials (Acrylic / Mica)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppTheme {
    Dark,
    Light,
    System,
}

impl AppTheme {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Dark => "dark",
            Self::Light => "light",
            Self::System => "system",
        }
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Dark => "Dark",
            Self::Light => "Light",
            Self::System => "System",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "dark" => Some(Self::Dark),
            "light" => Some(Self::Light),
            "system" => Some(Self::System),
            _ => None,
        }
    }

    pub const fn is_dark(self) -> bool {
        !matches!(self, Self::Light)
    }

    pub const fn cycle(self) -> Self {
        match self {
            Self::Dark => Self::Light,
            Self::Light => Self::System,
            Self::System => Self::Dark,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BackdropMaterial {
    Opaque,
    Acrylic,
    Mica,
    MicaAlt,
}

impl BackdropMaterial {
    pub const ALL: [BackdropMaterial; 4] = [
        Self::Opaque,
        Self::Acrylic,
        Self::Mica,
        Self::MicaAlt,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Opaque => "opaque",
            Self::Acrylic => "acrylic",
            Self::Mica => "mica",
            Self::MicaAlt => "micaAlt",
        }
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Opaque => "Opaque",
            Self::Acrylic => "Acrylic",
            Self::Mica => "Mica",
            Self::MicaAlt => "Mica Alt",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "opaque" | "none" => Some(Self::Opaque),
            "acrylic" => Some(Self::Acrylic),
            "mica" => Some(Self::Mica),
            "micaalt" | "mica_alt" | "mica alt" => Some(Self::MicaAlt),
            _ => None,
        }
    }

    pub const fn cycle(self) -> Self {
        match self {
            Self::Opaque => Self::Acrylic,
            Self::Acrylic => Self::Mica,
            Self::Mica => Self::MicaAlt,
            Self::MicaAlt => Self::Opaque,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ColorScheme {
    pub name: &'static str,
    pub background: [u8; 4],
    pub foreground: [u8; 4],
    pub cursor_color: [u8; 4],
    pub selection_bg: [u8; 4],
    pub accent_prompt: [u8; 4],
    pub error_color: [u8; 4],
    pub info_color: [u8; 4],
}

pub const SCHEME_CAMPBELL: ColorScheme = ColorScheme {
    name: "Campbell",
    background: [0x0C, 0x0C, 0x0C, 0xFF],
    foreground: [0xCC, 0xCC, 0xCC, 0xFF],
    cursor_color: [0xFF, 0xFF, 0xFF, 0xFF],
    selection_bg: [0x26, 0x4F, 0x78, 0xFF],
    accent_prompt: [0x16, 0xC6, 0x0C, 0xFF],
    error_color: [0xE7, 0x48, 0x56, 0xFF],
    info_color: [0x3B, 0x78, 0xFF, 0xFF],
};

pub const SCHEME_CAMPBELL_POWERSHELL: ColorScheme = ColorScheme {
    name: "Campbell Powershell",
    background: [0x01, 0x24, 0x56, 0xFF],
    foreground: [0xCC, 0xCC, 0xCC, 0xFF],
    cursor_color: [0xFF, 0xFF, 0xFF, 0xFF],
    selection_bg: [0x2C, 0x5A, 0x99, 0xFF],
    accent_prompt: [0xF9, 0xF1, 0xA5, 0xFF],
    error_color: [0xE7, 0x48, 0x56, 0xFF],
    info_color: [0x61, 0xD6, 0xD6, 0xFF],
};

pub const SCHEME_ONE_HALF_DARK: ColorScheme = ColorScheme {
    name: "One Half Dark",
    background: [0x28, 0x2C, 0x34, 0xFF],
    foreground: [0xDC, 0xDF, 0xE4, 0xFF],
    cursor_color: [0xFF, 0xFF, 0xFF, 0xFF],
    selection_bg: [0x3E, 0x44, 0x51, 0xFF],
    accent_prompt: [0x98, 0xC3, 0x79, 0xFF],
    error_color: [0xE0, 0x6C, 0x75, 0xFF],
    info_color: [0x61, 0xAF, 0xEF, 0xFF],
};

pub const SCHEME_SOLARIZED_DARK: ColorScheme = ColorScheme {
    name: "Solarized Dark",
    background: [0x00, 0x2B, 0x36, 0xFF],
    foreground: [0x83, 0x94, 0x96, 0xFF],
    cursor_color: [0x93, 0xA1, 0xA1, 0xFF],
    selection_bg: [0x07, 0x36, 0x42, 0xFF],
    accent_prompt: [0x85, 0x99, 0x00, 0xFF],
    error_color: [0xDC, 0x32, 0x2F, 0xFF],
    info_color: [0x26, 0x8B, 0xD2, 0xFF],
};

pub const SCHEME_VINTAGE: ColorScheme = ColorScheme {
    name: "Vintage",
    background: [0x00, 0x00, 0x00, 0xFF],
    foreground: [0xC0, 0xC0, 0xC0, 0xFF],
    cursor_color: [0xFF, 0xFF, 0xFF, 0xFF],
    selection_bg: [0x00, 0x00, 0x80, 0xFF],
    accent_prompt: [0x00, 0xFF, 0x00, 0xFF],
    error_color: [0xFF, 0x00, 0x00, 0xFF],
    info_color: [0x00, 0xFF, 0xFF, 0xFF],
};

pub const SCHEME_ONE_HALF_LIGHT: ColorScheme = ColorScheme {
    name: "One Half Light",
    background: [0xFA, 0xFA, 0xFA, 0xFF],
    foreground: [0x38, 0x3A, 0x42, 0xFF],
    cursor_color: [0x4F, 0x52, 0x5E, 0xFF],
    selection_bg: [0xD0, 0xD4, 0xDC, 0xFF],
    accent_prompt: [0x50, 0xA1, 0x4F, 0xFF],
    error_color: [0xE4, 0x56, 0x49, 0xFF],
    info_color: [0x01, 0x84, 0xBC, 0xFF],
};

pub const BUILTIN_SCHEMES: &[ColorScheme] = &[
    SCHEME_CAMPBELL,
    SCHEME_CAMPBELL_POWERSHELL,
    SCHEME_ONE_HALF_DARK,
    SCHEME_SOLARIZED_DARK,
    SCHEME_VINTAGE,
    SCHEME_ONE_HALF_LIGHT,
];

pub fn lookup_scheme(name: &str) -> ColorScheme {
    for s in BUILTIN_SCHEMES {
        if s.name.eq_ignore_ascii_case(name) {
            return *s;
        }
    }
    SCHEME_CAMPBELL
}

// ---------------------------------------------------------------------------
// Shell Profiles & Terminal Panes
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProfileKind {
    PowerShell,
    Cmd,
    AzureCloudShell,
    Ubuntu,
    GitBash,
}

impl ProfileKind {
    pub const ALL: [ProfileKind; 5] = [
        Self::PowerShell,
        Self::Cmd,
        Self::AzureCloudShell,
        Self::Ubuntu,
        Self::GitBash,
    ];

    pub const fn guid(self) -> &'static str {
        match self {
            Self::PowerShell => GUID_POWERSHELL,
            Self::Cmd => GUID_CMD,
            Self::AzureCloudShell => GUID_AZURE_CLOUD,
            Self::Ubuntu => GUID_UBUNTU,
            Self::GitBash => GUID_GIT_BASH,
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::PowerShell => "Windows PowerShell",
            Self::Cmd => "Command Prompt",
            Self::AzureCloudShell => "Azure Cloud Shell",
            Self::Ubuntu => "Ubuntu",
            Self::GitBash => "Git Bash",
        }
    }

    pub const fn command_line(self) -> &'static str {
        match self {
            Self::PowerShell => "powershell.exe",
            Self::Cmd => "cmd.exe",
            Self::AzureCloudShell => "az.exe cloud-shell",
            Self::Ubuntu => "wsl.exe -d Ubuntu",
            Self::GitBash => r"C:\Program Files\Git\bin\bash.exe --login -i",
        }
    }

    pub const fn badge_text(self) -> &'static str {
        match self {
            Self::PowerShell => "PS",
            Self::Cmd => "C:",
            Self::AzureCloudShell => "Az",
            Self::Ubuntu => "Ub",
            Self::GitBash => "$_",
        }
    }

    pub const fn badge_color(self) -> [u8; 4] {
        match self {
            Self::PowerShell => [0x01, 0x78, 0xD4, 0xFF],
            Self::Cmd => [0x50, 0x50, 0x50, 0xFF],
            Self::AzureCloudShell => [0x00, 0x78, 0xD4, 0xFF],
            Self::Ubuntu => [0xE9, 0x54, 0x20, 0xFF],
            Self::GitBash => [0xF0, 0x50, 0x33, 0xFF],
        }
    }

    pub const fn default_cwd(self) -> &'static str {
        match self {
            Self::PowerShell | Self::Cmd => r"C:\Users\user",
            Self::AzureCloudShell | Self::Ubuntu => "/home/user",
            Self::GitBash => "~",
        }
    }

    pub fn from_guid(guid: &str) -> Option<Self> {
        let g = guid.trim();
        for p in Self::ALL {
            if p.guid().eq_ignore_ascii_case(g) {
                return Some(p);
            }
        }
        None
    }

    pub fn from_name(name: &str) -> Option<Self> {
        let n = name.trim();
        for p in Self::ALL {
            if p.name().eq_ignore_ascii_case(n) {
                return Some(p);
            }
        }
        None
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TerminalProfile {
    pub kind: ProfileKind,
    pub guid: String,
    pub name: String,
    pub command_line: String,
    pub starting_directory: String,
    pub color_scheme: Option<String>,
    pub use_acrylic: bool,
    pub opacity: u8,
}

impl TerminalProfile {
    pub fn default_for(kind: ProfileKind) -> Self {
        Self {
            kind,
            guid: kind.guid().to_string(),
            name: kind.name().to_string(),
            command_line: kind.command_line().to_string(),
            starting_directory: kind.default_cwd().to_string(),
            color_scheme: None,
            use_acrylic: false,
            opacity: 85,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineStyle {
    Normal,
    Prompt,
    Info,
    Error,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TerminalLine {
    pub text: String,
    pub style: LineStyle,
}

#[derive(Clone, Debug)]
pub struct TerminalPane {
    pub id: u32,
    pub profile: ProfileKind,
    pub title: String,
    pub cwd: String,
    pub lines: Vec<TerminalLine>,
    pub input_buf: String,
    pub history: Vec<String>,
    pub history_cursor: Option<usize>,
    pub scroll_offset: usize,
    pub exited: bool,
}

impl TerminalPane {
    pub fn new(id: u32, profile: ProfileKind) -> Self {
        let mut lines = Vec::new();
        match profile {
            ProfileKind::PowerShell => {
                lines.push(TerminalLine {
                    text: "Windows PowerShell".to_string(),
                    style: LineStyle::Normal,
                });
                lines.push(TerminalLine {
                    text: "Copyright (C) Microsoft Corporation. All rights reserved.".to_string(),
                    style: LineStyle::Normal,
                });
                lines.push(TerminalLine {
                    text: "Install the latest PowerShell for new features: https://aka.ms/PSWindows".to_string(),
                    style: LineStyle::Info,
                });
            }
            ProfileKind::Cmd => {
                lines.push(TerminalLine {
                    text: "Microsoft Windows [Version 10.0.22621.4317]".to_string(),
                    style: LineStyle::Normal,
                });
                lines.push(TerminalLine {
                    text: "(c) Microsoft Corporation. All rights reserved.".to_string(),
                    style: LineStyle::Normal,
                });
            }
            ProfileKind::AzureCloudShell => {
                lines.push(TerminalLine {
                    text: "Azure Cloud Shell (Darcy Reed)".to_string(),
                    style: LineStyle::Info,
                });
                lines.push(TerminalLine {
                    text: "Signed in as darcy.reed@vibeos.local".to_string(),
                    style: LineStyle::Normal,
                });
            }
            ProfileKind::Ubuntu => {
                lines.push(TerminalLine {
                    text: "Welcome to Ubuntu 24.04.1 LTS (GNU/Linux 5.15.153.1-microsoft-standard-WSL2 x86_64)".to_string(),
                    style: LineStyle::Info,
                });
                lines.push(TerminalLine {
                    text: "Type 'help' for built-in commands.".to_string(),
                    style: LineStyle::Normal,
                });
            }
            ProfileKind::GitBash => {
                lines.push(TerminalLine {
                    text: "Git for Windows (MINGW64) bash 5.2.26".to_string(),
                    style: LineStyle::Info,
                });
            }
        }
        Self {
            id,
            profile,
            title: profile.name().to_string(),
            cwd: profile.default_cwd().to_string(),
            lines,
            input_buf: String::new(),
            history: Vec::new(),
            history_cursor: None,
            scroll_offset: 0,
            exited: false,
        }
    }

    pub fn history_prev(&mut self) -> bool {
        if self.history.is_empty() {
            return false;
        }
        let next_idx = match self.history_cursor {
            None => self.history.len() - 1,
            Some(0) => 0,
            Some(i) => i - 1,
        };
        self.history_cursor = Some(next_idx);
        self.input_buf = self.history[next_idx].clone();
        true
    }

    pub fn history_next(&mut self) -> bool {
        let Some(cur) = self.history_cursor else {
            return false;
        };
        if cur + 1 < self.history.len() {
            let next_idx = cur + 1;
            self.history_cursor = Some(next_idx);
            self.input_buf = self.history[next_idx].clone();
        } else {
            self.history_cursor = None;
            self.input_buf.clear();
        }
        true
    }

    pub fn scroll_by(&mut self, delta_lines: i32) {
        let max_scroll = self.lines.len();
        if delta_lines > 0 {
            self.scroll_offset = (self.scroll_offset + delta_lines as usize).min(max_scroll);
        } else {
            self.scroll_offset = self.scroll_offset.saturating_sub(delta_lines.unsigned_abs() as usize);
        }
    }

    pub fn prompt(&self) -> String {
        match self.profile {
            ProfileKind::PowerShell => format!("PS {}> ", self.cwd),
            ProfileKind::Cmd => format!("{}>", self.cwd),
            ProfileKind::AzureCloudShell => format!("PS Azure:{}> ", self.cwd),
            ProfileKind::Ubuntu => {
                let display = if self.cwd == "/home/user" {
                    "~"
                } else {
                    self.cwd.as_str()
                };
                format!("user@vibeos-pc:{}$ ", display)
            }
            ProfileKind::GitBash => format!("user@vibeos-pc MINGW64 {} $ ", self.cwd),
        }
    }

    pub fn submit_command(&mut self) -> bool {
        let raw = self.input_buf.clone();
        self.input_buf.clear();
        let prompt_line = format!("{}{}", self.prompt(), raw);
        self.lines.push(TerminalLine {
            text: prompt_line,
            style: LineStyle::Prompt,
        });
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return false;
        }
        self.history.push(trimmed.to_string());
        self.history_cursor = None;
        self.scroll_offset = 0;

        let mut parts = trimmed.split_whitespace();
        let cmd = parts.next().unwrap_or("");
        let rest = trimmed[cmd.len()..].trim();
        let lower = cmd.to_ascii_lowercase();

        match lower.as_str() {
            "cls" | "clear" => {
                self.lines.clear();
                return false;
            }
            "exit" | "quit" => {
                self.exited = true;
                self.lines.push(TerminalLine {
                    text: "[process exited with code 0 (0x00000000)]".to_string(),
                    style: LineStyle::Info,
                });
                return true;
            }
            "echo" | "write-output" => {
                self.lines.push(TerminalLine {
                    text: rest.to_string(),
                    style: LineStyle::Normal,
                });
            }
            "pwd" | "get-location" => {
                self.lines.push(TerminalLine {
                    text: self.cwd.clone(),
                    style: LineStyle::Normal,
                });
            }
            "whoami" => {
                let who = match self.profile {
                    ProfileKind::PowerShell | ProfileKind::Cmd => r"vibeos-pc\darcy reed",
                    ProfileKind::AzureCloudShell => "darcy@Azure",
                    ProfileKind::Ubuntu | ProfileKind::GitBash => "darcy",
                };
                self.lines.push(TerminalLine {
                    text: who.to_string(),
                    style: LineStyle::Normal,
                });
            }
            "hostname" => {
                self.lines.push(TerminalLine {
                    text: "vibeos".to_string(),
                    style: LineStyle::Normal,
                });
            }
            "ver" => {
                self.lines.push(TerminalLine {
                    text: "Microsoft Windows [Version 10.0.22621.4317]".to_string(),
                    style: LineStyle::Normal,
                });
            }
            "uname" => {
                let out = match self.profile {
                    ProfileKind::Ubuntu => {
                        if rest.contains("-a") {
                            "Linux vibeos 5.15.153.1-microsoft-standard-WSL2 #1 SMP x86_64 GNU/Linux"
                        } else {
                            "Linux"
                        }
                    }
                    ProfileKind::GitBash => "MINGW64_NT-10.0-22621",
                    _ => "Windows_NT",
                };
                self.lines.push(TerminalLine {
                    text: out.to_string(),
                    style: LineStyle::Normal,
                });
            }
            "ls" | "dir" | "get-childitem" => {
                let listing = match self.profile {
                    ProfileKind::PowerShell | ProfileKind::Cmd => {
                        "Desktop   Documents   Downloads   Pictures   settings.json"
                    }
                    ProfileKind::AzureCloudShell => {
                        "clouddrive  .azure  scripts  README.md"
                    }
                    ProfileKind::Ubuntu | ProfileKind::GitBash => {
                        "Desktop  Documents  Downloads  src  .bashrc  .profile"
                    }
                };
                self.lines.push(TerminalLine {
                    text: listing.to_string(),
                    style: LineStyle::Normal,
                });
            }
            "cd" | "set-location" => {
                if rest.is_empty() || rest == "~" {
                    self.cwd = self.profile.default_cwd().to_string();
                } else if rest == ".." {
                    match self.profile {
                        ProfileKind::PowerShell | ProfileKind::Cmd => {
                            if let Some(pos) = self.cwd.rfind('\\') {
                                if pos <= 2 {
                                    self.cwd = format!("{}\\", &self.cwd[..2]);
                                } else {
                                    self.cwd.truncate(pos);
                                }
                            }
                        }
                        ProfileKind::AzureCloudShell | ProfileKind::Ubuntu | ProfileKind::GitBash => {
                            if let Some(pos) = self.cwd.rfind('/') {
                                if pos == 0 {
                                    self.cwd = "/".to_string();
                                } else {
                                    self.cwd.truncate(pos);
                                }
                            }
                        }
                    }
                } else {
                    self.cwd = rest.to_string();
                }
            }
            "title" => {
                if !rest.is_empty() {
                    self.title = rest.to_string();
                }
            }
            "history" => {
                for (idx, h) in self.history.iter().enumerate() {
                    self.lines.push(TerminalLine {
                        text: format!("{:4}  {}", idx + 1, h),
                        style: LineStyle::Normal,
                    });
                }
            }
            "env" | "set" => {
                let shell_var = match self.profile {
                    ProfileKind::PowerShell => "SHELL=powershell.exe",
                    ProfileKind::Cmd => r"COMSPEC=C:\Windows\System32\cmd.exe",
                    ProfileKind::AzureCloudShell => "AZURE_CLOUD_SHELL=1",
                    ProfileKind::Ubuntu => "SHELL=/bin/bash",
                    ProfileKind::GitBash => "SHELL=/usr/bin/bash",
                };
                self.lines.push(TerminalLine {
                    text: format!("WT_PROFILE_ID={}", self.profile.guid()),
                    style: LineStyle::Normal,
                });
                self.lines.push(TerminalLine {
                    text: "WT_SESSION=vibeos-wt-1".to_string(),
                    style: LineStyle::Normal,
                });
                self.lines.push(TerminalLine {
                    text: shell_var.to_string(),
                    style: LineStyle::Normal,
                });
            }
            "ps" | "tasklist" => {
                self.lines.push(TerminalLine {
                    text: "  PID  NAME".to_string(),
                    style: LineStyle::Info,
                });
                self.lines.push(TerminalLine {
                    text: " 1024  WindowsTerminal.exe".to_string(),
                    style: LineStyle::Normal,
                });
                self.lines.push(TerminalLine {
                    text: format!(" {:4}  {}", 2000 + self.id, self.profile.command_line()),
                    style: LineStyle::Normal,
                });
            }
            "git" => {
                if rest == "--version" {
                    self.lines.push(TerminalLine {
                        text: "git version 2.46.2.windows.1".to_string(),
                        style: LineStyle::Normal,
                    });
                } else {
                    self.lines.push(TerminalLine {
                        text: "On branch main (nothing to commit, working tree clean)".to_string(),
                        style: LineStyle::Normal,
                    });
                }
            }
            "$psversiontable" => {
                self.lines.push(TerminalLine {
                    text: "PSVersion                      5.1.22621.4317".to_string(),
                    style: LineStyle::Normal,
                });
                self.lines.push(TerminalLine {
                    text: "PSEdition                      Desktop".to_string(),
                    style: LineStyle::Normal,
                });
            }
            "help" => {
                self.lines.push(TerminalLine {
                    text: "Built-in commands: pwd, ls/dir, cd, echo, whoami, hostname, ver, uname, git, clear/cls, exit".to_string(),
                    style: LineStyle::Info,
                });
            }
            _ => {
                let msg = match self.profile {
                    ProfileKind::PowerShell => {
                        format!("{cmd} : The term '{cmd}' is not recognized as a cmdlet or executable.")
                    }
                    ProfileKind::Cmd => {
                        format!("'{cmd}' is not recognized as an internal or external command.")
                    }
                    ProfileKind::AzureCloudShell => {
                        format!("az: {cmd}: command not found")
                    }
                    ProfileKind::Ubuntu | ProfileKind::GitBash => {
                        format!("bash: {cmd}: command not found")
                    }
                };
                self.lines.push(TerminalLine {
                    text: msg,
                    style: LineStyle::Error,
                });
            }
        }
        false
    }

    pub fn export_text(&self) -> String {
        let mut out = String::new();
        for line in &self.lines {
            out.push_str(&line.text);
            out.push('\n');
        }
        out
    }
}

// ---------------------------------------------------------------------------
// Recursive Split Pane Tree
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SplitDirection {
    /// Side-by-side split (left | right).
    Vertical,
    /// Stacked split (top / bottom).
    Horizontal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FocusDirection {
    Left,
    Right,
    Up,
    Down,
}

#[derive(Clone, Debug)]
pub enum PaneNode {
    Leaf(TerminalPane),
    Split {
        direction: SplitDirection,
        /// Percentage (15..=85) allocated to `first`.
        ratio_pct: u8,
        first: Box<PaneNode>,
        second: Box<PaneNode>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PaneDivider {
    pub split_path: Vec<bool>,
    pub direction: SplitDirection,
    pub rect: PxRect,
    pub parent_rect: PxRect,
}

const PANE_DIVIDER_PX: i32 = 2;

impl PaneNode {
    pub fn pane_count(&self) -> usize {
        match self {
            Self::Leaf(_) => 1,
            Self::Split { first, second, .. } => first.pane_count() + second.pane_count(),
        }
    }

    pub fn find_pane(&self, id: u32) -> Option<&TerminalPane> {
        match self {
            Self::Leaf(p) => {
                if p.id == id {
                    Some(p)
                } else {
                    None
                }
            }
            Self::Split { first, second, .. } => {
                first.find_pane(id).or_else(|| second.find_pane(id))
            }
        }
    }

    pub fn find_pane_mut(&mut self, id: u32) -> Option<&mut TerminalPane> {
        match self {
            Self::Leaf(p) => {
                if p.id == id {
                    Some(p)
                } else {
                    None
                }
            }
            Self::Split { first, second, .. } => {
                first.find_pane_mut(id).or_else(|| second.find_pane_mut(id))
            }
        }
    }

    pub fn first_pane_id(&self) -> u32 {
        match self {
            Self::Leaf(p) => p.id,
            Self::Split { first, .. } => first.first_pane_id(),
        }
    }

    pub fn collect_layout(&self, rect: PxRect, out: &mut Vec<(u32, PxRect)>) {
        match self {
            Self::Leaf(p) => out.push((p.id, rect)),
            Self::Split {
                direction,
                ratio_pct,
                first,
                second,
            } => {
                let pct = (*ratio_pct).clamp(15, 85) as i32;
                match direction {
                    SplitDirection::Vertical => {
                        let usable = (rect.w - PANE_DIVIDER_PX).max(2);
                        let w1 = ((usable * pct) / 100).max(1);
                        let w2 = (usable - w1).max(1);
                        let r1 = PxRect {
                            x: rect.x,
                            y: rect.y,
                            w: w1,
                            h: rect.h,
                        };
                        let r2 = PxRect {
                            x: rect.x + w1 + PANE_DIVIDER_PX,
                            y: rect.y,
                            w: w2,
                            h: rect.h,
                        };
                        first.collect_layout(r1, out);
                        second.collect_layout(r2, out);
                    }
                    SplitDirection::Horizontal => {
                        let usable = (rect.h - PANE_DIVIDER_PX).max(2);
                        let h1 = ((usable * pct) / 100).max(1);
                        let h2 = (usable - h1).max(1);
                        let r1 = PxRect {
                            x: rect.x,
                            y: rect.y,
                            w: rect.w,
                            h: h1,
                        };
                        let r2 = PxRect {
                            x: rect.x,
                            y: rect.y + h1 + PANE_DIVIDER_PX,
                            w: rect.w,
                            h: h2,
                        };
                        first.collect_layout(r1, out);
                        second.collect_layout(r2, out);
                    }
                }
            }
        }
    }

    /// Splits the leaf pane matching `target_id` into a `Split` node with `new_pane` as `second`.
    pub fn split_pane(
        &mut self,
        target_id: u32,
        direction: SplitDirection,
        new_pane: TerminalPane,
    ) -> bool {
        match self {
            Self::Leaf(p) => {
                if p.id == target_id {
                    let existing = p.clone();
                    *self = Self::Split {
                        direction,
                        ratio_pct: 50,
                        first: Box::new(Self::Leaf(existing)),
                        second: Box::new(Self::Leaf(new_pane)),
                    };
                    true
                } else {
                    false
                }
            }
            Self::Split { first, second, .. } => {
                if first.find_pane(target_id).is_some() {
                    first.split_pane(target_id, direction, new_pane)
                } else {
                    second.split_pane(target_id, direction, new_pane)
                }
            }
        }
    }

    /// Removes `target_id` from the tree, returning `Some(replacement_focus_id)` if removed,
    /// or `None` if this node itself was the sole leaf (caller should close the tab).
    pub fn close_pane(&mut self, target_id: u32) -> Option<u32> {
        match self {
            Self::Leaf(_) => None,
            Self::Split { first, second, .. } => {
                if let Self::Leaf(p) = first.as_ref() {
                    if p.id == target_id {
                        let sibling = (**second).clone();
                        let next_id = sibling.first_pane_id();
                        *self = sibling;
                        return Some(next_id);
                    }
                }
                if let Self::Leaf(p) = second.as_ref() {
                    if p.id == target_id {
                        let sibling = (**first).clone();
                        let next_id = sibling.first_pane_id();
                        *self = sibling;
                        return Some(next_id);
                    }
                }
                if first.find_pane(target_id).is_some() {
                    first.close_pane(target_id)
                } else if second.find_pane(target_id).is_some() {
                    second.close_pane(target_id)
                } else {
                    None
                }
            }
        }
    }

    /// Adjusts the nearest enclosing split matching `direction` that contains `target_id`.
    pub fn resize_pane(&mut self, target_id: u32, direction: SplitDirection, delta_pct: i8) -> bool {
        match self {
            Self::Leaf(_) => false,
            Self::Split {
                direction: split_dir,
                ratio_pct,
                first,
                second,
            } => {
                let in_first = first.find_pane(target_id).is_some();
                let in_second = !in_first && second.find_pane(target_id).is_some();
                if !in_first && !in_second {
                    return false;
                }
                // Try deeper enclosing split first.
                let handled_deeper = if in_first {
                    first.resize_pane(target_id, direction, delta_pct)
                } else {
                    second.resize_pane(target_id, direction, delta_pct)
                };
                if handled_deeper {
                    return true;
                }
                if *split_dir == direction {
                    let next = (*ratio_pct as i16 + delta_pct as i16).clamp(15, 85) as u8;
                    *ratio_pct = next;
                    return true;
                }
                false
            }
        }
    }

    /// Collects interactive divider rectangles for every split node in this tree.
    pub fn collect_dividers(
        &self,
        rect: PxRect,
        path: &mut Vec<bool>,
        out: &mut Vec<PaneDivider>,
    ) {
        if let Self::Split {
            direction,
            ratio_pct,
            first,
            second,
        } = self
        {
            let pct = (*ratio_pct).clamp(15, 85) as i32;
            match direction {
                SplitDirection::Vertical => {
                    let usable = (rect.w - PANE_DIVIDER_PX).max(2);
                    let w1 = ((usable * pct) / 100).max(1);
                    let w2 = (usable - w1).max(1);
                    let div_rect = PxRect {
                        x: rect.x + w1 - 2,
                        y: rect.y,
                        w: PANE_DIVIDER_PX + 4,
                        h: rect.h,
                    };
                    out.push(PaneDivider {
                        split_path: path.clone(),
                        direction: *direction,
                        rect: div_rect,
                        parent_rect: rect,
                    });
                    let r1 = PxRect { x: rect.x, y: rect.y, w: w1, h: rect.h };
                    let r2 = PxRect { x: rect.x + w1 + PANE_DIVIDER_PX, y: rect.y, w: w2, h: rect.h };
                    path.push(false);
                    first.collect_dividers(r1, path, out);
                    path.pop();
                    path.push(true);
                    second.collect_dividers(r2, path, out);
                    path.pop();
                }
                SplitDirection::Horizontal => {
                    let usable = (rect.h - PANE_DIVIDER_PX).max(2);
                    let h1 = ((usable * pct) / 100).max(1);
                    let h2 = (usable - h1).max(1);
                    let div_rect = PxRect {
                        x: rect.x,
                        y: rect.y + h1 - 2,
                        w: rect.w,
                        h: PANE_DIVIDER_PX + 4,
                    };
                    out.push(PaneDivider {
                        split_path: path.clone(),
                        direction: *direction,
                        rect: div_rect,
                        parent_rect: rect,
                    });
                    let r1 = PxRect { x: rect.x, y: rect.y, w: rect.w, h: h1 };
                    let r2 = PxRect { x: rect.x, y: rect.y + h1 + PANE_DIVIDER_PX, w: rect.w, h: h2 };
                    path.push(false);
                    first.collect_dividers(r1, path, out);
                    path.pop();
                    path.push(true);
                    second.collect_dividers(r2, path, out);
                    path.pop();
                }
            }
        }
    }

    /// Sets the split ratio (clamped 15..=85) at the specified branch path.
    pub fn set_ratio_at_path(&mut self, path: &[bool], new_ratio_pct: u8) -> bool {
        match self {
            Self::Leaf(_) => false,
            Self::Split {
                ratio_pct,
                first,
                second,
                ..
            } => {
                if let Some((&go_second, rest)) = path.split_first() {
                    if go_second {
                        second.set_ratio_at_path(rest, new_ratio_pct)
                    } else {
                        first.set_ratio_at_path(rest, new_ratio_pct)
                    }
                } else {
                    *ratio_pct = new_ratio_pct.clamp(15, 85);
                    true
                }
            }
        }
    }

    /// Resets all split ratios in this subtree back to 50/50.
    pub fn equalize(&mut self) {
        if let Self::Split {
            ratio_pct,
            first,
            second,
            ..
        } = self
        {
            *ratio_pct = 50;
            first.equalize();
            second.equalize();
        }
    }

    /// Swaps the two branches of the innermost split containing `target_id`.
    pub fn swap_adjacent_pane(&mut self, target_id: u32) -> bool {
        match self {
            Self::Leaf(_) => false,
            Self::Split { first, second, .. } => {
                let in_first = first.find_pane(target_id).is_some();
                let in_second = !in_first && second.find_pane(target_id).is_some();
                if !in_first && !in_second {
                    return false;
                }
                let handled = if in_first {
                    first.swap_adjacent_pane(target_id)
                } else {
                    second.swap_adjacent_pane(target_id)
                };
                if handled {
                    return true;
                }
                std::mem::swap(first, second);
                true
            }
        }
    }
}

#[derive(Clone, Debug)]
pub struct TerminalTab {
    pub id: u32,
    pub custom_title: Option<String>,
    pub tab_color: Option<[u8; 4]>,
    pub root: PaneNode,
    pub active_pane_id: u32,
    pub zoomed: bool,
}

impl TerminalTab {
    pub fn new(id: u32, pane_id: u32, profile: ProfileKind) -> Self {
        Self {
            id,
            custom_title: None,
            tab_color: None,
            root: PaneNode::Leaf(TerminalPane::new(pane_id, profile)),
            active_pane_id: pane_id,
            zoomed: false,
        }
    }

    pub fn active_pane(&self) -> Option<&TerminalPane> {
        self.root.find_pane(self.active_pane_id)
    }

    pub fn active_pane_mut(&mut self) -> Option<&mut TerminalPane> {
        self.root.find_pane_mut(self.active_pane_id)
    }

    pub fn display_title(&self) -> String {
        if let Some(ref custom) = self.custom_title {
            if !custom.is_empty() {
                return custom.clone();
            }
        }
        self.active_pane()
            .map(|p| p.title.clone())
            .unwrap_or_else(|| "Windows Terminal".to_string())
    }

    pub fn active_profile(&self) -> ProfileKind {
        self.active_pane()
            .map(|p| p.profile)
            .unwrap_or(ProfileKind::PowerShell)
    }

    pub fn compute_pane_rects(&self, content_rect: PxRect) -> Vec<(u32, PxRect)> {
        if self.zoomed {
            return vec![(self.active_pane_id, content_rect)];
        }
        let mut out = Vec::new();
        self.root.collect_layout(content_rect, &mut out);
        out
    }

    pub fn compute_pane_dividers(&self, content_rect: PxRect) -> Vec<PaneDivider> {
        if self.zoomed {
            return Vec::new();
        }
        let mut path = Vec::new();
        let mut out = Vec::new();
        self.root.collect_dividers(content_rect, &mut path, &mut out);
        out
    }

    pub fn move_focus(&mut self, dir: FocusDirection, content_rect: PxRect) -> bool {
        let rects = self.compute_pane_rects(content_rect);
        let Some((_, cur)) = rects.iter().find(|(id, _)| *id == self.active_pane_id) else {
            return false;
        };
        let cx = cur.x + cur.w / 2;
        let cy = cur.y + cur.h / 2;
        let mut best: Option<(u32, i32)> = None;
        for (id, r) in &rects {
            if *id == self.active_pane_id {
                continue;
            }
            let rx = r.x + r.w / 2;
            let ry = r.y + r.h / 2;
            let valid = match dir {
                FocusDirection::Left => rx < cx,
                FocusDirection::Right => rx > cx,
                FocusDirection::Up => ry < cy,
                FocusDirection::Down => ry > cy,
            };
            if !valid {
                continue;
            }
            let dist = (rx - cx).abs() + (ry - cy).abs();
            if best.map_or(true, |(_, d)| dist < d) {
                best = Some((*id, dist));
            }
        }
        if let Some((next_id, _)) = best {
            self.active_pane_id = next_id;
            true
        } else {
            false
        }
    }
}

// ---------------------------------------------------------------------------
// Settings JSON Model & Parser
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TerminalSettings {
    pub default_profile_guid: String,
    pub theme: AppTheme,
    pub backdrop: BackdropMaterial,
    pub acrylic_opacity: u8,
    pub font_face: String,
    pub font_size: u16,
    pub color_scheme: String,
    pub always_show_tabs: bool,
    pub confirm_close_all_tabs: bool,
    pub copy_on_select: bool,
    pub tab_width_mode: String,
    pub profiles: Vec<TerminalProfile>,
}

impl Default for TerminalSettings {
    fn default() -> Self {
        Self {
            default_profile_guid: GUID_POWERSHELL.to_string(),
            theme: AppTheme::Dark,
            backdrop: BackdropMaterial::Mica,
            acrylic_opacity: 80,
            font_face: "Cascadia Mono".to_string(),
            font_size: 12,
            color_scheme: "Campbell".to_string(),
            always_show_tabs: true,
            confirm_close_all_tabs: true,
            copy_on_select: false,
            tab_width_mode: "equal".to_string(),
            profiles: vec![
                TerminalProfile::default_for(ProfileKind::PowerShell),
                TerminalProfile::default_for(ProfileKind::Cmd),
                TerminalProfile::default_for(ProfileKind::AzureCloudShell),
                TerminalProfile::default_for(ProfileKind::Ubuntu),
                TerminalProfile::default_for(ProfileKind::GitBash),
            ],
        }
    }
}

impl TerminalSettings {
    pub fn default_profile_kind(&self) -> ProfileKind {
        ProfileKind::from_guid(&self.default_profile_guid).unwrap_or(ProfileKind::PowerShell)
    }

    pub fn active_scheme(&self) -> ColorScheme {
        lookup_scheme(&self.color_scheme)
    }

    /// Serializes settings into authentic Windows Terminal `settings.json`.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(1536);
        out.push_str("{\n");
        out.push_str(&format!("  \"$schema\": \"{}\",\n", SETTINGS_SCHEMA_URI));
        out.push_str(&format!(
            "  \"defaultProfile\": \"{}\",\n",
            escape_json(&self.default_profile_guid)
        ));
        out.push_str(&format!("  \"theme\": \"{}\",\n", self.theme.as_str()));
        out.push_str(&format!(
            "  \"backdrop\": \"{}\",\n",
            self.backdrop.as_str()
        ));
        out.push_str(&format!(
            "  \"useAcrylicInTabRow\": {},\n",
            self.backdrop == BackdropMaterial::Acrylic
        ));
        out.push_str(&format!(
            "  \"alwaysShowTabs\": {},\n",
            self.always_show_tabs
        ));
        out.push_str(&format!(
            "  \"confirmCloseAllTabs\": {},\n",
            self.confirm_close_all_tabs
        ));
        out.push_str(&format!("  \"copyOnSelect\": {},\n", self.copy_on_select));
        out.push_str(&format!(
            "  \"tabWidthMode\": \"{}\",\n",
            escape_json(&self.tab_width_mode)
        ));
        out.push_str("  \"profiles\": {\n");
        out.push_str("    \"defaults\": {\n");
        out.push_str(&format!(
            "      \"colorScheme\": \"{}\",\n",
            escape_json(&self.color_scheme)
        ));
        out.push_str(&format!(
            "      \"font\": {{ \"face\": \"{}\", \"size\": {} }},\n",
            escape_json(&self.font_face),
            self.font_size
        ));
        out.push_str(&format!(
            "      \"useAcrylic\": {},\n",
            self.backdrop == BackdropMaterial::Acrylic
        ));
        out.push_str(&format!("      \"opacity\": {}\n", self.acrylic_opacity));
        out.push_str("    },\n");
        out.push_str("    \"list\": [\n");
        for (idx, p) in self.profiles.iter().enumerate() {
            let comma = if idx + 1 < self.profiles.len() {
                ","
            } else {
                ""
            };
            out.push_str(&format!(
                "      {{ \"guid\": \"{}\", \"name\": \"{}\", \"commandline\": \"{}\", \"startingDirectory\": \"{}\" }}{}\n",
                escape_json(&p.guid),
                escape_json(&p.name),
                escape_json(&p.command_line),
                escape_json(&p.starting_directory),
                comma
            ));
        }
        out.push_str("    ]\n");
        out.push_str("  }\n");
        out.push_str("}\n");
        out
    }

    /// Parses and applies supported keys from a Windows Terminal `settings.json` payload.
    /// Returns the count of updated fields, or an error message on malformed JSON.
    pub fn apply_json(&mut self, json: &str) -> Result<usize, String> {
        let trimmed = json.trim();
        if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
            return Err("settings.json must be a JSON object".to_string());
        }
        // Basic brace balance check (ignoring strings).
        let mut depth: i32 = 0;
        let mut in_str = false;
        let mut esc = false;
        for ch in trimmed.chars() {
            if in_str {
                if esc {
                    esc = false;
                } else if ch == '\\' {
                    esc = true;
                } else if ch == '"' {
                    in_str = false;
                }
            } else {
                match ch {
                    '"' => in_str = true,
                    '{' => depth += 1,
                    '}' => {
                        depth -= 1;
                        if depth < 0 {
                            return Err("unbalanced closing brace in settings.json".to_string());
                        }
                    }
                    _ => {}
                }
            }
        }
        if in_str || depth != 0 {
            return Err("unterminated string or unbalanced braces in settings.json".to_string());
        }

        let mut applied = 0usize;
        if let Some(v) = extract_json_string(trimmed, "defaultProfile") {
            if ProfileKind::from_guid(&v).is_some() {
                self.default_profile_guid = v;
                applied += 1;
            }
        }
        if let Some(v) = extract_json_string(trimmed, "theme") {
            if let Some(t) = AppTheme::parse(&v) {
                self.theme = t;
                applied += 1;
            }
        }
        if let Some(v) = extract_json_string(trimmed, "backdrop") {
            if let Some(b) = BackdropMaterial::parse(&v) {
                self.backdrop = b;
                applied += 1;
            }
        }
        if let Some(v) = extract_json_string(trimmed, "colorScheme") {
            self.color_scheme = lookup_scheme(&v).name.to_string();
            applied += 1;
        }
        if let Some(v) = extract_json_string(trimmed, "face") {
            if !v.is_empty() {
                self.font_face = v;
                applied += 1;
            }
        }
        if let Some(v) = extract_json_string(trimmed, "tabWidthMode") {
            if matches!(v.as_str(), "equal" | "titleLength" | "compact") {
                self.tab_width_mode = v;
                applied += 1;
            }
        }
        if let Some(n) = extract_json_u32(trimmed, "opacity") {
            self.acrylic_opacity = n.clamp(20, 100) as u8;
            applied += 1;
        }
        if let Some(n) = extract_json_u32(trimmed, "size") {
            self.font_size = n.clamp(6, 48) as u16;
            applied += 1;
        }
        if let Some(b) = extract_json_bool(trimmed, "alwaysShowTabs") {
            self.always_show_tabs = b;
            applied += 1;
        }
        if let Some(b) = extract_json_bool(trimmed, "confirmCloseAllTabs") {
            self.confirm_close_all_tabs = b;
            applied += 1;
        }
        if let Some(b) = extract_json_bool(trimmed, "copyOnSelect") {
            self.copy_on_select = b;
            applied += 1;
        }
        if let Some(true) = extract_json_bool(trimmed, "useAcrylic") {
            if self.backdrop == BackdropMaterial::Opaque {
                self.backdrop = BackdropMaterial::Acrylic;
                applied += 1;
            }
        }
        Ok(applied)
    }
}

fn escape_json(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out
}

fn find_json_value_start(json: &str, key: &str) -> Option<usize> {
    let needle = format!("\"{}\"", key);
    let mut search_from = 0usize;
    while let Some(pos) = json[search_from..].find(&needle) {
        let abs = search_from + pos + needle.len();
        let rest = &json[abs..];
        let trimmed_ws = rest.trim_start();
        if let Some(after_colon) = trimmed_ws.strip_prefix(':') {
            let ws_len = rest.len() - trimmed_ws.len();
            let after_ws = after_colon.trim_start();
            let colon_ws = after_colon.len() - after_ws.len();
            return Some(abs + ws_len + 1 + colon_ws);
        }
        search_from = abs;
    }
    None
}

fn extract_json_string(json: &str, key: &str) -> Option<String> {
    let start = find_json_value_start(json, key)?;
    let bytes = json.as_bytes();
    if bytes.get(start) != Some(&b'"') {
        return None;
    }
    let mut out = String::new();
    let mut chars = json[start + 1..].chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(next) = chars.next() {
                match next {
                    '\\' => out.push('\\'),
                    '"' => out.push('"'),
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    other => out.push(other),
                }
            }
        } else if c == '"' {
            return Some(out);
        } else {
            out.push(c);
        }
    }
    None
}

fn extract_json_u32(json: &str, key: &str) -> Option<u32> {
    let start = find_json_value_start(json, key)?;
    let slice = &json[start..];
    let end = slice
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(slice.len());
    if end == 0 {
        return None;
    }
    slice[..end].parse::<u32>().ok()
}

fn extract_json_bool(json: &str, key: &str) -> Option<bool> {
    let start = find_json_value_start(json, key)?;
    let slice = &json[start..];
    if slice.starts_with("true") {
        Some(true)
    } else if slice.starts_with("false") {
        Some(false)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Command Palette Entries
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PaletteAction {
    pub label: &'static str,
    pub shortcut: &'static str,
    pub cmd_id: u32,
}

pub const PALETTE_ACTIONS: &[PaletteAction] = &[
    PaletteAction { label: "New tab (Windows PowerShell)", shortcut: "Ctrl+Shift+1", cmd_id: IDM_NEW_TAB_POWERSHELL },
    PaletteAction { label: "New tab (Command Prompt)", shortcut: "Ctrl+Shift+2", cmd_id: IDM_NEW_TAB_CMD },
    PaletteAction { label: "New tab (Azure Cloud Shell)", shortcut: "Ctrl+Shift+3", cmd_id: IDM_NEW_TAB_AZURE },
    PaletteAction { label: "New tab (Ubuntu)", shortcut: "Ctrl+Shift+4", cmd_id: IDM_NEW_TAB_UBUNTU },
    PaletteAction { label: "New tab (Git Bash)", shortcut: "Ctrl+Shift+5", cmd_id: IDM_NEW_TAB_BASH },
    PaletteAction { label: "Split pane right", shortcut: "Alt+Shift++", cmd_id: IDM_SPLIT_RIGHT },
    PaletteAction { label: "Split pane down", shortcut: "Alt+Shift+-", cmd_id: IDM_SPLIT_DOWN },
    PaletteAction { label: "Toggle pane zoom", shortcut: "Ctrl+Shift+Z", cmd_id: IDM_TOGGLE_PANE_ZOOM },
    PaletteAction { label: "Equalize split panes", shortcut: "", cmd_id: IDM_EQUALIZE_SPLITS },
    PaletteAction { label: "Swap pane with sibling", shortcut: "", cmd_id: IDM_SWAP_PANE },
    PaletteAction { label: "Close pane", shortcut: "Ctrl+Shift+W", cmd_id: IDM_CLOSE_PANE },
    PaletteAction { label: "Reopen closed tab", shortcut: "", cmd_id: IDM_REOPEN_CLOSED_TAB },
    PaletteAction { label: "Move tab left", shortcut: "", cmd_id: IDM_MOVE_TAB_LEFT },
    PaletteAction { label: "Move tab right", shortcut: "", cmd_id: IDM_MOVE_TAB_RIGHT },
    PaletteAction { label: "Rename tab", shortcut: "", cmd_id: IDM_RENAME_TAB },
    PaletteAction { label: "Duplicate tab", shortcut: "Ctrl+Shift+D", cmd_id: IDM_DUPLICATE_TAB },
    PaletteAction { label: "Find in buffer", shortcut: "Ctrl+Shift+F", cmd_id: IDM_FIND },
    PaletteAction { label: "Clear buffer", shortcut: "", cmd_id: IDM_CLEAR_BUFFER },
    PaletteAction { label: "Toggle focus mode", shortcut: "", cmd_id: IDM_TOGGLE_FOCUS_MODE },
    PaletteAction { label: "Toggle full screen", shortcut: "F11", cmd_id: IDM_TOGGLE_FULLSCREEN },
    PaletteAction { label: "Backdrop: Acrylic", shortcut: "", cmd_id: IDM_BACKDROP_ACRYLIC },
    PaletteAction { label: "Backdrop: Mica", shortcut: "", cmd_id: IDM_BACKDROP_MICA },
    PaletteAction { label: "Backdrop: Mica Alt", shortcut: "", cmd_id: IDM_BACKDROP_MICA_ALT },
    PaletteAction { label: "Backdrop: Opaque", shortcut: "", cmd_id: IDM_BACKDROP_OPAQUE },
    PaletteAction { label: "Cycle color scheme", shortcut: "", cmd_id: IDM_CYCLE_COLOR_SCHEME },
    PaletteAction { label: "Open Settings UI", shortcut: "Ctrl+,", cmd_id: IDM_SETTINGS_UI },
    PaletteAction { label: "Open settings.json", shortcut: "Ctrl+Shift+,", cmd_id: IDM_SETTINGS_JSON },
    PaletteAction { label: "About Windows Terminal", shortcut: "", cmd_id: IDM_ABOUT },
];

// ---------------------------------------------------------------------------
// Active Dialogs, Layout Geometry, and Hit-Testing
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActiveDialogKind {
    Settings,
    Find,
    CommandPalette,
    RenameTab,
    About,
}

#[derive(Clone, Debug)]
pub struct ActiveDialog {
    pub kind: ActiveDialogKind,
    pub tree: RecompDialogTree,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TabLayoutItem {
    pub tab_index: usize,
    pub tab_rect: PxRect,
    pub close_rect: PxRect,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DropdownLayoutItem {
    pub cmd_id: u32,
    pub label: &'static str,
    pub rect: PxRect,
    pub is_separator: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContextMenuKind {
    Tab(usize),
    Pane(u32),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContextMenuState {
    pub kind: ContextMenuKind,
    pub x: i32,
    pub y: i32,
    pub selected: Option<usize>,
}

#[derive(Clone, Debug)]
pub struct TerminalLayout {
    pub width: u32,
    pub height: u32,
    pub tab_bar_rect: Option<PxRect>,
    pub tabs: Vec<TabLayoutItem>,
    pub new_tab_btn: Option<PxRect>,
    pub dropdown_btn: Option<PxRect>,
    pub caption_min: Option<PxRect>,
    pub caption_max: Option<PxRect>,
    pub caption_close: Option<PxRect>,
    pub content_rect: PxRect,
    pub pane_rects: Vec<(u32, PxRect)>,
    pub pane_dividers: Vec<PaneDivider>,
    pub dropdown_rect: Option<PxRect>,
    pub dropdown_items: Vec<DropdownLayoutItem>,
    pub context_menu_rect: Option<PxRect>,
    pub context_menu_items: Vec<DropdownLayoutItem>,
    pub dialog_rect: Option<PxRect>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HitTarget {
    None,
    TitleBarDrag,
    Tab(usize),
    TabClose(usize),
    NewTabButton,
    DropdownButton,
    DropdownItem(u32),
    ContextMenuItem(u32),
    CaptionMinimize,
    CaptionMaximize,
    CaptionClose,
    Pane(u32),
    PaneDivider(usize),
    DialogControl(u32),
}

// ---------------------------------------------------------------------------
// WindowsTerminalWin11Recomp State Machine
// ---------------------------------------------------------------------------

const TAB_BAR_HEIGHT: i32 = 40;
const CAPTION_BTN_WIDTH: i32 = 46;
const DIALOG_TITLEBAR_HEIGHT: i32 = 28;

#[derive(Clone, Debug)]
pub struct WindowsTerminalWin11Recomp {
    pub tabs: Vec<TerminalTab>,
    pub active_tab: usize,
    pub next_tab_id: u32,
    pub next_pane_id: u32,
    pub settings: TerminalSettings,
    pub settings_json_open: bool,
    pub settings_json_buffer: String,
    pub settings_json_status: Option<String>,
    pub focus_mode: bool,
    pub fullscreen: bool,
    pub always_on_top: bool,
    pub minimized: bool,
    pub maximized: bool,
    pub closed: bool,
    pub dropdown_open: bool,
    pub active_dialog: Option<ActiveDialog>,
    pub find_query: String,
    pub find_match_case: bool,
    pub find_matches: Vec<(usize, usize)>,
    pub find_cursor: usize,
    pub palette_query: String,
    pub palette_selected: usize,
    pub rename_buffer: String,
    pub clipboard: String,
    pub zoom_delta: i16,
    pub last_exported_text: Option<String>,
    pub closed_tabs: Vec<(ProfileKind, Option<String>)>,
    pub dropdown_selected: Option<usize>,
    pub context_menu: Option<ContextMenuState>,
    pub hovered_target: HitTarget,
    pub dragging_divider: Option<Vec<bool>>,
    pub settings_focus_control: u32,
}

impl Default for WindowsTerminalWin11Recomp {
    fn default() -> Self {
        Self::new()
    }
}

impl WindowsTerminalWin11Recomp {
    pub fn new() -> Self {
        let settings = TerminalSettings::default();
        let default_kind = settings.default_profile_kind();
        let tab = TerminalTab::new(1, 1, default_kind);
        let json_buf = settings.to_json();
        Self {
            tabs: vec![tab],
            active_tab: 0,
            next_tab_id: 2,
            next_pane_id: 2,
            settings,
            settings_json_open: false,
            settings_json_buffer: json_buf,
            settings_json_status: None,
            focus_mode: false,
            fullscreen: false,
            always_on_top: false,
            minimized: false,
            maximized: false,
            closed: false,
            dropdown_open: false,
            active_dialog: None,
            find_query: String::new(),
            find_match_case: false,
            find_matches: Vec::new(),
            find_cursor: 0,
            palette_query: String::new(),
            palette_selected: 0,
            rename_buffer: String::new(),
            clipboard: String::new(),
            zoom_delta: 0,
            last_exported_text: None,
            closed_tabs: Vec::new(),
            dropdown_selected: None,
            context_menu: None,
            hovered_target: HitTarget::None,
            dragging_divider: None,
            settings_focus_control: 0,
        }
    }

    pub fn effective_font_size(&self) -> f32 {
        let base = self.settings.font_size as i16 + self.zoom_delta;
        base.clamp(6, 48) as f32
    }

    pub fn current_tab(&self) -> Option<&TerminalTab> {
        self.tabs.get(self.active_tab)
    }

    pub fn current_tab_mut(&mut self) -> Option<&mut TerminalTab> {
        self.tabs.get_mut(self.active_tab)
    }

    pub fn active_pane(&self) -> Option<&TerminalPane> {
        self.current_tab().and_then(|t| t.active_pane())
    }

    pub fn active_pane_mut(&mut self) -> Option<&mut TerminalPane> {
        self.current_tab_mut().and_then(|t| t.active_pane_mut())
    }

    pub fn open_tab(&mut self, profile: ProfileKind) -> u32 {
        let tab_id = self.next_tab_id;
        self.next_tab_id += 1;
        let pane_id = self.next_pane_id;
        self.next_pane_id += 1;
        self.tabs.push(TerminalTab::new(tab_id, pane_id, profile));
        self.active_tab = self.tabs.len() - 1;
        self.settings_json_open = false;
        self.dropdown_open = false;
        tab_id
    }

    pub fn close_tab(&mut self, index: usize) -> bool {
        if index >= self.tabs.len() {
            return false;
        }
        let removed = self.tabs.remove(index);
        self.closed_tabs
            .push((removed.active_profile(), removed.custom_title));
        if self.closed_tabs.len() > 16 {
            self.closed_tabs.remove(0);
        }
        if self.tabs.is_empty() {
            self.closed = true;
            self.active_tab = 0;
        } else if index < self.active_tab {
            self.active_tab -= 1;
        } else if self.active_tab >= self.tabs.len() {
            self.active_tab = self.tabs.len() - 1;
        }
        true
    }

    pub fn reopen_closed_tab(&mut self) -> bool {
        let Some((profile, custom_title)) = self.closed_tabs.pop() else {
            return false;
        };
        self.open_tab(profile);
        if let Some(tab) = self.tabs.get_mut(self.active_tab) {
            tab.custom_title = custom_title;
        }
        self.closed = false;
        true
    }

    pub fn move_tab(&mut self, from: usize, to: usize) -> bool {
        if from >= self.tabs.len() || to >= self.tabs.len() || from == to {
            return false;
        }
        let tab = self.tabs.remove(from);
        self.tabs.insert(to, tab);
        if self.active_tab == from {
            self.active_tab = to;
        } else if from < self.active_tab && self.active_tab <= to {
            self.active_tab -= 1;
        } else if to <= self.active_tab && self.active_tab < from {
            self.active_tab += 1;
        }
        true
    }

    pub fn open_profile_in_split(&mut self, profile: ProfileKind) -> Option<u32> {
        let layout = self.compute_layout(960, 600);
        let active_id = self.current_tab().map(|t| t.active_pane_id).unwrap_or(0);
        let dir = layout
            .pane_rects
            .iter()
            .find(|(id, _)| *id == active_id)
            .map(|(_, r)| {
                if r.w >= r.h {
                    SplitDirection::Vertical
                } else {
                    SplitDirection::Horizontal
                }
            })
            .unwrap_or(SplitDirection::Vertical);
        self.dropdown_open = false;
        self.context_menu = None;
        self.split_active_pane(dir, Some(profile))
    }

    pub fn split_active_pane(&mut self, direction: SplitDirection, profile: Option<ProfileKind>) -> Option<u32> {
        let new_pane_id = self.next_pane_id;
        self.next_pane_id += 1;
        let tab = self.tabs.get_mut(self.active_tab)?;
        let prof = profile.unwrap_or_else(|| tab.active_profile());
        let target = tab.active_pane_id;
        let new_pane = TerminalPane::new(new_pane_id, prof);
        if tab.root.split_pane(target, direction, new_pane) {
            tab.active_pane_id = new_pane_id;
            tab.zoomed = false;
            Some(new_pane_id)
        } else {
            None
        }
    }

    pub fn close_active_pane(&mut self) -> bool {
        let Some(tab) = self.tabs.get_mut(self.active_tab) else {
            return false;
        };
        let target = tab.active_pane_id;
        if let Some(next_focus) = tab.root.close_pane(target) {
            tab.active_pane_id = next_focus;
            tab.zoomed = false;
            true
        } else {
            let idx = self.active_tab;
            self.close_tab(idx)
        }
    }

    pub fn open_dialog(&mut self, kind: ActiveDialogKind) {
        let (spec, base_hwnd) = match kind {
            ActiveDialogKind::Settings => (&DLG_SETTINGS, 0x7000_1000),
            ActiveDialogKind::Find => (&DLG_FIND, 0x7000_2000),
            ActiveDialogKind::CommandPalette => (&DLG_COMMAND_PALETTE, 0x7000_3000),
            ActiveDialogKind::RenameTab => (&DLG_RENAME_TAB, 0x7000_4000),
            ActiveDialogKind::About => (&DLG_ABOUT, 0x7000_5000),
        };
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::SEGOE_UI_9);
        match kind {
            ActiveDialogKind::Settings => {
                tree.set_dlg_item_text(
                    IDC_SETTINGS_DEFAULT_PROFILE,
                    self.settings.default_profile_kind().name(),
                );
                tree.set_dlg_item_text(IDC_SETTINGS_THEME, self.settings.theme.display_name());
                tree.set_dlg_item_text(
                    IDC_SETTINGS_BACKDROP,
                    self.settings.backdrop.display_name(),
                );
                tree.set_dlg_item_text(
                    IDC_SETTINGS_OPACITY,
                    self.settings.acrylic_opacity.to_string(),
                );
                tree.set_dlg_item_text(IDC_SETTINGS_FONT_FACE, self.settings.font_face.clone());
                tree.set_dlg_item_text(
                    IDC_SETTINGS_FONT_SIZE,
                    self.settings.font_size.to_string(),
                );
                tree.set_dlg_item_text(
                    IDC_SETTINGS_COLOR_SCHEME,
                    self.settings.color_scheme.clone(),
                );
                if let Some(c) = tree
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_SETTINGS_ALWAYS_TABS)
                {
                    c.checked = self.settings.always_show_tabs;
                }
                if let Some(c) = tree
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_SETTINGS_CONFIRM_CLOSE)
                {
                    c.checked = self.settings.confirm_close_all_tabs;
                }
            }
            ActiveDialogKind::Find => {
                tree.set_dlg_item_text(IDC_FIND_EDIT, self.find_query.clone());
                if let Some(c) = tree
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_FIND_MATCH_CASE)
                {
                    c.checked = self.find_match_case;
                }
                self.recompute_find_matches();
                tree.set_dlg_item_text(IDC_FIND_COUNT, self.find_status_label());
            }
            ActiveDialogKind::CommandPalette => {
                self.palette_query.clear();
                self.palette_selected = 0;
                tree.set_dlg_item_text(IDC_PALETTE_EDIT, "");
            }
            ActiveDialogKind::RenameTab => {
                self.rename_buffer = self
                    .current_tab()
                    .map(|t| t.display_title())
                    .unwrap_or_default();
                tree.set_dlg_item_text(IDC_RENAME_EDIT, self.rename_buffer.clone());
            }
            ActiveDialogKind::About => {
                tree.set_dlg_item_text(IDC_ABOUT_VERSION, format!("Version: {}", PE_FILE_VERSION));
                tree.set_dlg_item_text(IDC_ABOUT_PACKAGE, PE_PACKAGE_FAMILY);
                tree.set_dlg_item_text(IDC_ABOUT_COPYRIGHT, PE_LEGAL_COPYRIGHT);
            }
        }
        self.dropdown_open = false;
        self.dropdown_selected = None;
        self.context_menu = None;
        self.settings_focus_control = 0;
        self.active_dialog = Some(ActiveDialog { kind, tree });
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    pub fn filtered_palette_actions(&self) -> Vec<PaletteAction> {
        let q = self.palette_query.trim().to_ascii_lowercase();
        PALETTE_ACTIONS
            .iter()
            .copied()
            .filter(|a| q.is_empty() || a.label.to_ascii_lowercase().contains(&q))
            .collect()
    }

    pub fn recompute_find_matches(&mut self) {
        self.find_matches.clear();
        self.find_cursor = 0;
        if self.find_query.is_empty() {
            return;
        }
        let Some(pane) = self.active_pane() else {
            return;
        };
        let needle = if self.find_match_case {
            self.find_query.clone()
        } else {
            self.find_query.to_ascii_lowercase()
        };
        let mut found = Vec::new();
        for (line_idx, line) in pane.lines.iter().enumerate() {
            let hay = if self.find_match_case {
                line.text.clone()
            } else {
                line.text.to_ascii_lowercase()
            };
            let mut offset = 0;
            while let Some(pos) = hay[offset..].find(&needle) {
                found.push((line_idx, offset + pos));
                offset += pos + needle.len().max(1);
            }
        }
        self.find_matches = found;
    }

    pub fn find_status_label(&self) -> String {
        if self.find_matches.is_empty() {
            "0/0".to_string()
        } else {
            format!("{}/{}", self.find_cursor + 1, self.find_matches.len())
        }
    }

    pub fn handle_accel(&mut self, virt: u16, key: u16) -> bool {
        for acc in ACCEL_TABLE {
            if acc.virt == virt && acc.key == key {
                return self.handle_command(acc.cmd as u32);
            }
        }
        false
    }

    pub fn handle_command(&mut self, cmd_id: u32) -> bool {
        self.dropdown_open = false;
        self.dropdown_selected = None;
        self.context_menu = None;
        match cmd_id {
            IDM_NEW_TAB_DEFAULT => {
                let kind = self.settings.default_profile_kind();
                self.open_tab(kind);
                true
            }
            IDM_NEW_TAB_POWERSHELL => {
                self.open_tab(ProfileKind::PowerShell);
                true
            }
            IDM_NEW_TAB_CMD => {
                self.open_tab(ProfileKind::Cmd);
                true
            }
            IDM_NEW_TAB_AZURE => {
                self.open_tab(ProfileKind::AzureCloudShell);
                true
            }
            IDM_NEW_TAB_UBUNTU => {
                self.open_tab(ProfileKind::Ubuntu);
                true
            }
            IDM_NEW_TAB_BASH => {
                self.open_tab(ProfileKind::GitBash);
                true
            }
            IDM_DUPLICATE_TAB => {
                let prof = self
                    .current_tab()
                    .map(|t| t.active_profile())
                    .unwrap_or(ProfileKind::PowerShell);
                self.open_tab(prof);
                true
            }
            IDM_CLOSE_TAB => {
                let idx = self.active_tab;
                self.close_tab(idx)
            }
            IDM_CLOSE_OTHER_TABS => {
                if self.tabs.len() <= 1 {
                    return false;
                }
                let keep = self.tabs.remove(self.active_tab);
                self.tabs.clear();
                self.tabs.push(keep);
                self.active_tab = 0;
                true
            }
            IDM_CLOSE_TABS_RIGHT => {
                if self.active_tab + 1 >= self.tabs.len() {
                    return false;
                }
                self.tabs.truncate(self.active_tab + 1);
                true
            }
            IDM_NEXT_TAB => {
                if !self.tabs.is_empty() {
                    self.active_tab = (self.active_tab + 1) % self.tabs.len();
                    true
                } else {
                    false
                }
            }
            IDM_PREV_TAB => {
                if !self.tabs.is_empty() {
                    self.active_tab = (self.active_tab + self.tabs.len() - 1) % self.tabs.len();
                    true
                } else {
                    false
                }
            }
            IDM_RENAME_TAB => {
                self.open_dialog(ActiveDialogKind::RenameTab);
                true
            }
            IDM_REOPEN_CLOSED_TAB => self.reopen_closed_tab(),
            IDM_MOVE_TAB_LEFT => {
                if self.active_tab > 0 {
                    self.move_tab(self.active_tab, self.active_tab - 1)
                } else {
                    false
                }
            }
            IDM_MOVE_TAB_RIGHT => {
                if self.active_tab + 1 < self.tabs.len() {
                    self.move_tab(self.active_tab, self.active_tab + 1)
                } else {
                    false
                }
            }
            IDM_SPLIT_AUTO => {
                // Auto chooses vertical if active pane is wider than tall, else horizontal.
                let layout = self.compute_layout(960, 600);
                let active_id = self.current_tab().map(|t| t.active_pane_id).unwrap_or(0);
                let dir = layout
                    .pane_rects
                    .iter()
                    .find(|(id, _)| *id == active_id)
                    .map(|(_, r)| {
                        if r.w >= r.h {
                            SplitDirection::Vertical
                        } else {
                            SplitDirection::Horizontal
                        }
                    })
                    .unwrap_or(SplitDirection::Vertical);
                self.split_active_pane(dir, None).is_some()
            }
            IDM_SPLIT_RIGHT => self.split_active_pane(SplitDirection::Vertical, None).is_some(),
            IDM_SPLIT_DOWN => self.split_active_pane(SplitDirection::Horizontal, None).is_some(),
            IDM_CLOSE_PANE => self.close_active_pane(),
            IDM_FOCUS_LEFT | IDM_FOCUS_RIGHT | IDM_FOCUS_UP | IDM_FOCUS_DOWN => {
                let dir = match cmd_id {
                    IDM_FOCUS_LEFT => FocusDirection::Left,
                    IDM_FOCUS_RIGHT => FocusDirection::Right,
                    IDM_FOCUS_UP => FocusDirection::Up,
                    _ => FocusDirection::Down,
                };
                let layout = self.compute_layout(960, 600);
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    tab.move_focus(dir, layout.content_rect)
                } else {
                    false
                }
            }
            IDM_RESIZE_LEFT => self.resize_active_pane(SplitDirection::Vertical, -5),
            IDM_RESIZE_RIGHT => self.resize_active_pane(SplitDirection::Vertical, 5),
            IDM_RESIZE_UP => self.resize_active_pane(SplitDirection::Horizontal, -5),
            IDM_RESIZE_DOWN => self.resize_active_pane(SplitDirection::Horizontal, 5),
            IDM_TOGGLE_PANE_ZOOM => {
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    if tab.root.pane_count() > 1 {
                        tab.zoomed = !tab.zoomed;
                        return true;
                    }
                }
                false
            }
            IDM_EQUALIZE_SPLITS => {
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    if tab.root.pane_count() > 1 {
                        tab.root.equalize();
                        return true;
                    }
                }
                false
            }
            IDM_SWAP_PANE => {
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    let target = tab.active_pane_id;
                    return tab.root.swap_adjacent_pane(target);
                }
                false
            }
            IDM_COPY => {
                if let Some(pane) = self.active_pane() {
                    if !pane.input_buf.is_empty() {
                        self.clipboard = pane.input_buf.clone();
                    } else if let Some(last) = pane.lines.last() {
                        self.clipboard = last.text.clone();
                    }
                    true
                } else {
                    false
                }
            }
            IDM_PASTE => {
                let clip = self.clipboard.clone();
                if let Some(pane) = self.active_pane_mut() {
                    pane.input_buf.push_str(&clip);
                    true
                } else {
                    false
                }
            }
            IDM_SELECT_ALL => {
                if let Some(pane) = self.active_pane() {
                    self.clipboard = pane.export_text();
                    true
                } else {
                    false
                }
            }
            IDM_FIND => {
                self.open_dialog(ActiveDialogKind::Find);
                true
            }
            IDM_CLEAR_BUFFER => {
                if let Some(pane) = self.active_pane_mut() {
                    pane.lines.clear();
                    pane.scroll_offset = 0;
                    true
                } else {
                    false
                }
            }
            IDM_EXPORT_TEXT => {
                if let Some(pane) = self.active_pane() {
                    self.last_exported_text = Some(pane.export_text());
                    true
                } else {
                    false
                }
            }
            IDM_ZOOM_IN => {
                self.zoom_delta = (self.zoom_delta + 2).min(24);
                true
            }
            IDM_ZOOM_OUT => {
                self.zoom_delta = (self.zoom_delta - 2).max(-6);
                true
            }
            IDM_ZOOM_RESET => {
                self.zoom_delta = 0;
                true
            }
            IDM_TOGGLE_FOCUS_MODE => {
                self.focus_mode = !self.focus_mode;
                true
            }
            IDM_TOGGLE_FULLSCREEN => {
                self.fullscreen = !self.fullscreen;
                true
            }
            IDM_TOGGLE_ALWAYS_ON_TOP => {
                self.always_on_top = !self.always_on_top;
                true
            }
            IDM_COMMAND_PALETTE => {
                self.open_dialog(ActiveDialogKind::CommandPalette);
                true
            }
            IDM_SETTINGS_UI => {
                self.open_dialog(ActiveDialogKind::Settings);
                true
            }
            IDM_SETTINGS_JSON => {
                self.settings_json_buffer = self.settings.to_json();
                self.settings_json_open = !self.settings_json_open;
                self.active_dialog = None;
                true
            }
            IDM_RELOAD_SETTINGS => {
                let buf = self.settings_json_buffer.clone();
                match self.settings.apply_json(&buf) {
                    Ok(n) => {
                        self.settings_json_status = Some(format!("Reloaded {} settings", n));
                        true
                    }
                    Err(e) => {
                        self.settings_json_status = Some(e);
                        false
                    }
                }
            }
            IDM_ABOUT => {
                self.open_dialog(ActiveDialogKind::About);
                true
            }
            IDM_EXIT => {
                self.closed = true;
                true
            }
            IDM_BACKDROP_OPAQUE => {
                self.settings.backdrop = BackdropMaterial::Opaque;
                true
            }
            IDM_BACKDROP_ACRYLIC => {
                self.settings.backdrop = BackdropMaterial::Acrylic;
                true
            }
            IDM_BACKDROP_MICA => {
                self.settings.backdrop = BackdropMaterial::Mica;
                true
            }
            IDM_BACKDROP_MICA_ALT => {
                self.settings.backdrop = BackdropMaterial::MicaAlt;
                true
            }
            IDM_CYCLE_COLOR_SCHEME => {
                let idx = BUILTIN_SCHEMES
                    .iter()
                    .position(|s| s.name.eq_ignore_ascii_case(&self.settings.color_scheme))
                    .unwrap_or(0);
                let next = (idx + 1) % BUILTIN_SCHEMES.len();
                self.settings.color_scheme = BUILTIN_SCHEMES[next].name.to_string();
                true
            }
            IDM_TOGGLE_THEME => {
                self.settings.theme = self.settings.theme.cycle();
                true
            }
            IDM_TAB_COLOR_DEFAULT => self.set_active_tab_color(None),
            IDM_TAB_COLOR_RED => self.set_active_tab_color(Some([0xD1, 0x34, 0x38, 0xFF])),
            IDM_TAB_COLOR_ORANGE => self.set_active_tab_color(Some([0xDA, 0x6B, 0x00, 0xFF])),
            IDM_TAB_COLOR_YELLOW => self.set_active_tab_color(Some([0xC1, 0x9C, 0x00, 0xFF])),
            IDM_TAB_COLOR_GREEN => self.set_active_tab_color(Some([0x10, 0x7C, 0x10, 0xFF])),
            IDM_TAB_COLOR_BLUE => self.set_active_tab_color(Some([0x00, 0x78, 0xD4, 0xFF])),
            IDM_TAB_COLOR_PURPLE => self.set_active_tab_color(Some([0x88, 0x17, 0x98, 0xFF])),
            _ => false,
        }
    }

    fn set_active_tab_color(&mut self, color: Option<[u8; 4]>) -> bool {
        if let Some(tab) = self.tabs.get_mut(self.active_tab) {
            tab.tab_color = color;
            true
        } else {
            false
        }
    }

    fn resize_active_pane(&mut self, dir: SplitDirection, delta_pct: i8) -> bool {
        if let Some(tab) = self.tabs.get_mut(self.active_tab) {
            let id = tab.active_pane_id;
            tab.root.resize_pane(id, dir, delta_pct)
        } else {
            false
        }
    }

    pub fn handle_key_char(&mut self, ch: char) -> bool {
        if ch.is_control() {
            return false;
        }
        if let Some(ref mut dlg) = self.active_dialog {
            match dlg.kind {
                ActiveDialogKind::Find => {
                    self.find_query.push(ch);
                    dlg.tree.set_dlg_item_text(IDC_FIND_EDIT, self.find_query.clone());
                    self.recompute_find_matches();
                    let label = self.find_status_label();
                    if let Some(ref mut d) = self.active_dialog {
                        d.tree.set_dlg_item_text(IDC_FIND_COUNT, label);
                    }
                    return true;
                }
                ActiveDialogKind::CommandPalette => {
                    self.palette_query.push(ch);
                    self.palette_selected = 0;
                    dlg.tree.set_dlg_item_text(IDC_PALETTE_EDIT, self.palette_query.clone());
                    return true;
                }
                ActiveDialogKind::RenameTab => {
                    self.rename_buffer.push(ch);
                    dlg.tree.set_dlg_item_text(IDC_RENAME_EDIT, self.rename_buffer.clone());
                    return true;
                }
                ActiveDialogKind::Settings => {
                    let ctrl = self.settings_focus_control;
                    if matches!(
                        ctrl,
                        IDC_SETTINGS_OPACITY | IDC_SETTINGS_FONT_FACE | IDC_SETTINGS_FONT_SIZE
                    ) {
                        let allowed = match ctrl {
                            IDC_SETTINGS_OPACITY | IDC_SETTINGS_FONT_SIZE => ch.is_ascii_digit(),
                            _ => true,
                        };
                        if !allowed {
                            return false;
                        }
                        if let Some(child) = dlg.tree.children.iter_mut().find(|c| c.control_id == ctrl) {
                            let max_len = if ctrl == IDC_SETTINGS_FONT_FACE { 40 } else { 3 };
                            if child.text.len() < max_len {
                                child.text.push(ch);
                                return true;
                            }
                        }
                    }
                    return false;
                }
                _ => return false,
            }
        }
        if let Some(pane) = self.active_pane_mut() {
            pane.input_buf.push(ch);
            pane.history_cursor = None;
            true
        } else {
            false
        }
    }

    pub fn handle_backspace(&mut self) -> bool {
        if let Some(ref mut dlg) = self.active_dialog {
            match dlg.kind {
                ActiveDialogKind::Find => {
                    if self.find_query.pop().is_none() {
                        return false;
                    }
                    dlg.tree.set_dlg_item_text(IDC_FIND_EDIT, self.find_query.clone());
                    self.recompute_find_matches();
                    let label = self.find_status_label();
                    if let Some(ref mut d) = self.active_dialog {
                        d.tree.set_dlg_item_text(IDC_FIND_COUNT, label);
                    }
                    return true;
                }
                ActiveDialogKind::CommandPalette => {
                    if self.palette_query.pop().is_none() {
                        return false;
                    }
                    self.palette_selected = 0;
                    dlg.tree.set_dlg_item_text(IDC_PALETTE_EDIT, self.palette_query.clone());
                    return true;
                }
                ActiveDialogKind::RenameTab => {
                    if self.rename_buffer.pop().is_none() {
                        return false;
                    }
                    dlg.tree.set_dlg_item_text(IDC_RENAME_EDIT, self.rename_buffer.clone());
                    return true;
                }
                ActiveDialogKind::Settings => {
                    let ctrl = self.settings_focus_control;
                    if matches!(
                        ctrl,
                        IDC_SETTINGS_OPACITY | IDC_SETTINGS_FONT_FACE | IDC_SETTINGS_FONT_SIZE
                    ) {
                        if let Some(child) = dlg.tree.children.iter_mut().find(|c| c.control_id == ctrl) {
                            return child.text.pop().is_some();
                        }
                    }
                    return false;
                }
                _ => return false,
            }
        }
        if let Some(pane) = self.active_pane_mut() {
            pane.input_buf.pop().is_some()
        } else {
            false
        }
    }

    fn apply_settings_dialog_fields(&mut self) {
        if let Some(ref dlg) = self.active_dialog {
            if dlg.kind == ActiveDialogKind::Settings {
                if let Some(c) = dlg.tree.children.iter().find(|c| c.control_id == IDC_SETTINGS_OPACITY) {
                    if let Ok(v) = c.text.trim().parse::<u32>() {
                        self.settings.acrylic_opacity = v.clamp(20, 100) as u8;
                    }
                }
                if let Some(c) = dlg.tree.children.iter().find(|c| c.control_id == IDC_SETTINGS_FONT_FACE) {
                    let face = c.text.trim();
                    if !face.is_empty() {
                        self.settings.font_face = face.to_string();
                    }
                }
                if let Some(c) = dlg.tree.children.iter().find(|c| c.control_id == IDC_SETTINGS_FONT_SIZE) {
                    if let Ok(v) = c.text.trim().parse::<u32>() {
                        self.settings.font_size = v.clamp(6, 48) as u16;
                    }
                }
                self.settings_json_buffer = self.settings.to_json();
            }
        }
    }

    pub fn handle_key_up(&mut self) -> bool {
        if let Some(ref dlg) = self.active_dialog {
            if dlg.kind == ActiveDialogKind::CommandPalette {
                let count = self.filtered_palette_actions().len();
                if count > 0 {
                    self.palette_selected = (self.palette_selected + count - 1) % count;
                    return true;
                }
                return false;
            }
            return false;
        }
        if self.dropdown_open {
            let valid: Vec<usize> = MENU_NEW_TAB_DROPDOWN
                .iter()
                .enumerate()
                .filter(|(_, it)| (it.flags & MF_SEPARATOR) == 0)
                .map(|(i, _)| i)
                .collect();
            if valid.is_empty() {
                return false;
            }
            let pos = self
                .dropdown_selected
                .and_then(|s| valid.iter().position(|&v| v == s));
            let next_pos = match pos {
                Some(0) | None => valid.len() - 1,
                Some(p) => p - 1,
            };
            self.dropdown_selected = Some(valid[next_pos]);
            return true;
        }
        if let Some(ref mut cm) = self.context_menu {
            let items = context_menu_items_for(cm.kind);
            let valid: Vec<usize> = items
                .iter()
                .enumerate()
                .filter(|(_, it)| (it.flags & MF_SEPARATOR) == 0 && it.id != 0)
                .map(|(i, _)| i)
                .collect();
            if valid.is_empty() {
                return false;
            }
            let pos = cm.selected.and_then(|s| valid.iter().position(|&v| v == s));
            let next_pos = match pos {
                Some(0) | None => valid.len() - 1,
                Some(p) => p - 1,
            };
            cm.selected = Some(valid[next_pos]);
            return true;
        }
        if let Some(pane) = self.active_pane_mut() {
            pane.history_prev()
        } else {
            false
        }
    }

    pub fn handle_key_down(&mut self) -> bool {
        if let Some(ref dlg) = self.active_dialog {
            if dlg.kind == ActiveDialogKind::CommandPalette {
                let count = self.filtered_palette_actions().len();
                if count > 0 {
                    self.palette_selected = (self.palette_selected + 1) % count;
                    return true;
                }
                return false;
            }
            return false;
        }
        if self.dropdown_open {
            let valid: Vec<usize> = MENU_NEW_TAB_DROPDOWN
                .iter()
                .enumerate()
                .filter(|(_, it)| (it.flags & MF_SEPARATOR) == 0)
                .map(|(i, _)| i)
                .collect();
            if valid.is_empty() {
                return false;
            }
            let pos = self
                .dropdown_selected
                .and_then(|s| valid.iter().position(|&v| v == s));
            let next_pos = match pos {
                None => 0,
                Some(p) => (p + 1) % valid.len(),
            };
            self.dropdown_selected = Some(valid[next_pos]);
            return true;
        }
        if let Some(ref mut cm) = self.context_menu {
            let items = context_menu_items_for(cm.kind);
            let valid: Vec<usize> = items
                .iter()
                .enumerate()
                .filter(|(_, it)| (it.flags & MF_SEPARATOR) == 0 && it.id != 0)
                .map(|(i, _)| i)
                .collect();
            if valid.is_empty() {
                return false;
            }
            let pos = cm.selected.and_then(|s| valid.iter().position(|&v| v == s));
            let next_pos = match pos {
                None => 0,
                Some(p) => (p + 1) % valid.len(),
            };
            cm.selected = Some(valid[next_pos]);
            return true;
        }
        if let Some(pane) = self.active_pane_mut() {
            pane.history_next()
        } else {
            false
        }
    }

    pub fn handle_escape(&mut self) -> bool {
        if self.active_dialog.is_some() {
            self.active_dialog = None;
            self.settings_focus_control = 0;
            return true;
        }
        if self.context_menu.is_some() {
            self.context_menu = None;
            return true;
        }
        if self.dropdown_open {
            self.dropdown_open = false;
            self.dropdown_selected = None;
            return true;
        }
        if self.settings_json_open {
            self.settings_json_open = false;
            return true;
        }
        false
    }

    pub fn handle_scroll(&mut self, delta_lines: i32) -> bool {
        if delta_lines == 0 {
            return false;
        }
        if let Some(pane) = self.active_pane_mut() {
            pane.scroll_by(delta_lines);
            true
        } else {
            false
        }
    }

    pub fn handle_enter(&mut self) -> bool {
        if let Some(dlg) = self.active_dialog.as_ref().map(|d| d.kind) {
            match dlg {
                ActiveDialogKind::RenameTab => {
                    let title = self.rename_buffer.trim().to_string();
                    if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                        tab.custom_title = if title.is_empty() { None } else { Some(title) };
                    }
                    self.active_dialog = None;
                    return true;
                }
                ActiveDialogKind::CommandPalette => {
                    let actions = self.filtered_palette_actions();
                    let cmd = actions.get(self.palette_selected).map(|a| a.cmd_id);
                    self.active_dialog = None;
                    if let Some(c) = cmd {
                        return self.handle_command(c);
                    }
                    return false;
                }
                ActiveDialogKind::Find => {
                    if !self.find_matches.is_empty() {
                        self.find_cursor = (self.find_cursor + 1) % self.find_matches.len();
                        let label = self.find_status_label();
                        if let Some(ref mut d) = self.active_dialog {
                            d.tree.set_dlg_item_text(IDC_FIND_COUNT, label);
                        }
                        return true;
                    }
                    return false;
                }
                ActiveDialogKind::Settings => {
                    self.apply_settings_dialog_fields();
                    self.active_dialog = None;
                    self.settings_focus_control = 0;
                    return true;
                }
                ActiveDialogKind::About => {
                    self.active_dialog = None;
                    return true;
                }
            }
        }
        if self.dropdown_open {
            if let Some(sel) = self.dropdown_selected {
                if let Some(item) = MENU_NEW_TAB_DROPDOWN.get(sel) {
                    if item.id != 0 {
                        return self.handle_command(item.id);
                    }
                }
            }
        }
        if let Some(ref cm) = self.context_menu {
            if let Some(sel) = cm.selected {
                let items = context_menu_items_for(cm.kind);
                if let Some(item) = items.get(sel) {
                    let cmd = item.id;
                    if cmd != 0 {
                        return self.handle_command(cmd);
                    }
                }
            }
        }

        let exited = if let Some(pane) = self.active_pane_mut() {
            pane.submit_command()
        } else {
            false
        };
        if exited {
            self.close_active_pane();
        }
        true
    }

    // -----------------------------------------------------------------------
    // Layout & Hit-Testing
    // -----------------------------------------------------------------------

    pub fn compute_layout(&self, width: u32, height: u32) -> TerminalLayout {
        let w = width as i32;
        let h = height as i32;
        let show_tabs = !self.focus_mode
            && (self.settings.always_show_tabs || self.tabs.len() > 1);

        let mut tabs = Vec::new();
        let mut new_tab_btn = None;
        let mut dropdown_btn = None;
        let mut caption_min = None;
        let mut caption_max = None;
        let mut caption_close = None;
        let tab_bar_rect = if show_tabs {
            let bar = PxRect {
                x: 0,
                y: 0,
                w,
                h: TAB_BAR_HEIGHT,
            };
            let cap_total = CAPTION_BTN_WIDTH * 3;
            caption_min = Some(PxRect {
                x: (w - cap_total).max(0),
                y: 0,
                w: CAPTION_BTN_WIDTH,
                h: TAB_BAR_HEIGHT,
            });
            caption_max = Some(PxRect {
                x: (w - CAPTION_BTN_WIDTH * 2).max(0),
                y: 0,
                w: CAPTION_BTN_WIDTH,
                h: TAB_BAR_HEIGHT,
            });
            caption_close = Some(PxRect {
                x: (w - CAPTION_BTN_WIDTH).max(0),
                y: 0,
                w: CAPTION_BTN_WIDTH,
                h: TAB_BAR_HEIGHT,
            });

            let avail_tabs_w = (w - cap_total - 84).max(80);
            let count = self.tabs.len().max(1) as i32;
            let raw_widths: Vec<i32> = match self.settings.tab_width_mode.as_str() {
                "titleLength" => self
                    .tabs
                    .iter()
                    .map(|t| {
                        let tw = measure_text_px(&t.display_title(), TextStyle::regular(11.0));
                        (tw + 64).clamp(96, 240)
                    })
                    .collect(),
                "compact" => self
                    .tabs
                    .iter()
                    .enumerate()
                    .map(|(idx, _)| if idx == self.active_tab { 190 } else { 56 })
                    .collect(),
                _ => {
                    let eq_w = (avail_tabs_w / count).clamp(80, 210);
                    vec![eq_w; self.tabs.len()]
                }
            };
            let total_raw: i32 = raw_widths.iter().sum::<i32>() + (count - 1).max(0) * 2;
            let mut tx = 8;
            for (idx, rw) in raw_widths.into_iter().enumerate() {
                let tab_w = if total_raw > avail_tabs_w && total_raw > 0 {
                    ((rw * avail_tabs_w) / total_raw).max(48)
                } else {
                    rw
                };
                let tr = PxRect {
                    x: tx,
                    y: 6,
                    w: tab_w,
                    h: TAB_BAR_HEIGHT - 6,
                };
                let cr = PxRect {
                    x: tr.x + tr.w - 22,
                    y: tr.y + 8,
                    w: 16,
                    h: 16,
                };
                tabs.push(TabLayoutItem {
                    tab_index: idx,
                    tab_rect: tr,
                    close_rect: cr,
                });
                tx += tab_w + 2;
            }
            new_tab_btn = Some(PxRect {
                x: tx + 4,
                y: 8,
                w: 28,
                h: 26,
            });
            dropdown_btn = Some(PxRect {
                x: tx + 34,
                y: 8,
                w: 24,
                h: 26,
            });
            Some(bar)
        } else {
            None
        };

        let content_y = if show_tabs { TAB_BAR_HEIGHT } else { 0 };
        let content_rect = PxRect {
            x: 0,
            y: content_y,
            w,
            h: (h - content_y).max(1),
        };

        let pane_rects = self
            .current_tab()
            .map(|t| t.compute_pane_rects(content_rect))
            .unwrap_or_default();
        let pane_dividers = self
            .current_tab()
            .map(|t| t.compute_pane_dividers(content_rect))
            .unwrap_or_default();

        let mut dropdown_rect = None;
        let mut dropdown_items = Vec::new();
        if self.dropdown_open {
            if let Some(btn) = dropdown_btn {
                let menu_w = 248;
                let mut my = btn.y + btn.h + 4;
                let mx = btn.x.min((w - menu_w - 6).max(4));
                let start_y = my;
                for item in MENU_NEW_TAB_DROPDOWN {
                    let is_sep = (item.flags & MF_SEPARATOR) != 0;
                    let item_h = if is_sep { 7 } else { 26 };
                    dropdown_items.push(DropdownLayoutItem {
                        cmd_id: item.id,
                        label: item.text,
                        rect: PxRect {
                            x: mx + 4,
                            y: my,
                            w: menu_w - 8,
                            h: item_h,
                        },
                        is_separator: is_sep,
                    });
                    my += item_h;
                }
                dropdown_rect = Some(PxRect {
                    x: mx,
                    y: start_y - 4,
                    w: menu_w,
                    h: (my - start_y) + 8,
                });
            }
        }

        let mut context_menu_rect = None;
        let mut context_menu_items = Vec::new();
        if let Some(ref cm) = self.context_menu {
            let items = context_menu_items_for(cm.kind);
            let menu_w = 216;
            let total_h: i32 = items
                .iter()
                .map(|it| if (it.flags & MF_SEPARATOR) != 0 { 7 } else { 24 })
                .sum::<i32>()
                + 8;
            let mx = cm.x.clamp(4, (w - menu_w - 4).max(4));
            let my_start = cm.y.clamp(4, (h - total_h - 4).max(4));
            let mut my = my_start + 4;
            for item in items {
                let is_sep = (item.flags & MF_SEPARATOR) != 0;
                let item_h = if is_sep { 7 } else { 24 };
                context_menu_items.push(DropdownLayoutItem {
                    cmd_id: item.id,
                    label: item.text,
                    rect: PxRect {
                        x: mx + 4,
                        y: my,
                        w: menu_w - 8,
                        h: item_h,
                    },
                    is_separator: is_sep,
                });
                my += item_h;
            }
            context_menu_rect = Some(PxRect {
                x: mx,
                y: my_start,
                w: menu_w,
                h: total_h,
            });
        }

        let dialog_rect = self.active_dialog.as_ref().map(|dlg| {
            let dw = dlg.tree.client_size.w.max(180);
            let dh = dlg.tree.client_size.h.max(60) + DIALOG_TITLEBAR_HEIGHT;
            let dx = ((w - dw) / 2).max(4);
            let dy = match dlg.kind {
                ActiveDialogKind::Find => content_y + 8,
                ActiveDialogKind::CommandPalette => content_y + 24,
                _ => ((h - dh) / 2).max(4),
            };
            PxRect {
                x: dx,
                y: dy,
                w: dw,
                h: dh,
            }
        });

        TerminalLayout {
            width,
            height,
            tab_bar_rect,
            tabs,
            new_tab_btn,
            dropdown_btn,
            caption_min,
            caption_max,
            caption_close,
            content_rect,
            pane_rects,
            pane_dividers,
            dropdown_rect,
            dropdown_items,
            context_menu_rect,
            context_menu_items,
            dialog_rect,
        }
    }

    pub fn hit_test(&self, x: i32, y: i32, width: u32, height: u32) -> HitTarget {
        let layout = self.compute_layout(width, height);

        if let (Some(dlg), Some(drect)) = (&self.active_dialog, layout.dialog_rect) {
            if drect.contains(x, y) {
                let local_x = x - drect.x;
                let local_y = y - (drect.y + DIALOG_TITLEBAR_HEIGHT);
                if let Some(ctrl_id) = dlg.tree.hit_test_control(local_x, local_y) {
                    return HitTarget::DialogControl(ctrl_id);
                }
                return HitTarget::TitleBarDrag;
            }
        }

        if let Some(cm_rect) = layout.context_menu_rect {
            if cm_rect.contains(x, y) {
                for item in &layout.context_menu_items {
                    if !item.is_separator && item.cmd_id != 0 && item.rect.contains(x, y) {
                        return HitTarget::ContextMenuItem(item.cmd_id);
                    }
                }
                return HitTarget::None;
            }
        }

        if let Some(dd_rect) = layout.dropdown_rect {
            if dd_rect.contains(x, y) {
                for item in &layout.dropdown_items {
                    if !item.is_separator && item.rect.contains(x, y) {
                        return HitTarget::DropdownItem(item.cmd_id);
                    }
                }
                return HitTarget::None;
            }
        }

        if let Some(r) = layout.caption_close {
            if r.contains(x, y) {
                return HitTarget::CaptionClose;
            }
        }
        if let Some(r) = layout.caption_max {
            if r.contains(x, y) {
                return HitTarget::CaptionMaximize;
            }
        }
        if let Some(r) = layout.caption_min {
            if r.contains(x, y) {
                return HitTarget::CaptionMinimize;
            }
        }

        for t in &layout.tabs {
            if t.close_rect.contains(x, y) {
                return HitTarget::TabClose(t.tab_index);
            }
            if t.tab_rect.contains(x, y) {
                return HitTarget::Tab(t.tab_index);
            }
        }
        if let Some(r) = layout.new_tab_btn {
            if r.contains(x, y) {
                return HitTarget::NewTabButton;
            }
        }
        if let Some(r) = layout.dropdown_btn {
            if r.contains(x, y) {
                return HitTarget::DropdownButton;
            }
        }
        if let Some(bar) = layout.tab_bar_rect {
            if bar.contains(x, y) {
                return HitTarget::TitleBarDrag;
            }
        }

        for (idx, div) in layout.pane_dividers.iter().enumerate() {
            if div.rect.contains(x, y) {
                return HitTarget::PaneDivider(idx);
            }
        }

        for (pane_id, r) in &layout.pane_rects {
            if r.contains(x, y) {
                return HitTarget::Pane(*pane_id);
            }
        }

        HitTarget::None
    }

    pub fn handle_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        self.handle_click_with_modifiers(x, y, width, height, false)
    }

    pub fn handle_click_with_modifiers(
        &mut self,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        alt_held: bool,
    ) -> bool {
        let layout = self.compute_layout(width, height);
        let target = self.hit_test(x, y, width, height);
        match target {
            HitTarget::DialogControl(ctrl_id) => {
                if ctrl_id == IDC_PALETTE_LIST {
                    if let (Some(dlg), Some(drect)) = (&self.active_dialog, layout.dialog_rect) {
                        if dlg.kind == ActiveDialogKind::CommandPalette {
                            if let Some(list_ctrl) =
                                dlg.tree.children.iter().find(|c| c.control_id == IDC_PALETTE_LIST)
                            {
                                let list_top = drect.y + DIALOG_TITLEBAR_HEIGHT + list_ctrl.rect.y + 3;
                                let row = ((y - list_top) / 20).max(0) as usize;
                                let actions = self.filtered_palette_actions();
                                if row < actions.len() {
                                    self.palette_selected = row;
                                    return true;
                                }
                            }
                        }
                    }
                }
                self.handle_dialog_control_click(ctrl_id)
            }
            HitTarget::ContextMenuItem(cmd_id) => {
                if let Some(ref cm) = self.context_menu {
                    if let ContextMenuKind::Tab(tab_idx) = cm.kind {
                        if tab_idx < self.tabs.len() {
                            self.active_tab = tab_idx;
                        }
                    }
                }
                self.context_menu = None;
                self.handle_command(cmd_id)
            }
            HitTarget::DropdownItem(cmd_id) => {
                if alt_held {
                    if let Some(prof) = profile_for_new_tab_cmd(cmd_id) {
                        return self.open_profile_in_split(prof).is_some();
                    }
                }
                self.handle_command(cmd_id)
            }
            HitTarget::DropdownButton => {
                self.context_menu = None;
                self.dropdown_open = !self.dropdown_open;
                self.dropdown_selected = None;
                true
            }
            HitTarget::NewTabButton => {
                if alt_held {
                    let prof = self.settings.default_profile_kind();
                    self.open_profile_in_split(prof).is_some()
                } else {
                    self.handle_command(IDM_NEW_TAB_DEFAULT)
                }
            }
            HitTarget::Tab(idx) => {
                if idx < self.tabs.len() {
                    self.active_tab = idx;
                    self.settings_json_open = false;
                    self.dropdown_open = false;
                    self.dropdown_selected = None;
                    self.context_menu = None;
                    true
                } else {
                    false
                }
            }
            HitTarget::TabClose(idx) => {
                self.context_menu = None;
                self.close_tab(idx)
            }
            HitTarget::CaptionMinimize => {
                self.minimized = true;
                true
            }
            HitTarget::CaptionMaximize => {
                self.maximized = !self.maximized;
                true
            }
            HitTarget::CaptionClose => {
                self.closed = true;
                true
            }
            HitTarget::Pane(pane_id) => {
                self.dropdown_open = false;
                self.dropdown_selected = None;
                self.context_menu = None;
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    tab.active_pane_id = pane_id;
                    true
                } else {
                    false
                }
            }
            HitTarget::PaneDivider(div_idx) => {
                self.dropdown_open = false;
                self.context_menu = None;
                if let Some(div) = layout.pane_dividers.get(div_idx) {
                    self.dragging_divider = Some(div.split_path.clone());
                    true
                } else {
                    false
                }
            }
            HitTarget::TitleBarDrag | HitTarget::None => {
                let mut changed = false;
                if self.dropdown_open {
                    self.dropdown_open = false;
                    self.dropdown_selected = None;
                    changed = true;
                }
                if self.context_menu.is_some() {
                    self.context_menu = None;
                    changed = true;
                }
                changed
            }
        }
    }

    pub fn handle_right_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        if self.active_dialog.is_some() {
            return false;
        }
        self.dropdown_open = false;
        self.dropdown_selected = None;
        match self.hit_test(x, y, width, height) {
            HitTarget::Tab(idx) | HitTarget::TabClose(idx) => {
                if idx < self.tabs.len() {
                    self.context_menu = Some(ContextMenuState {
                        kind: ContextMenuKind::Tab(idx),
                        x,
                        y,
                        selected: None,
                    });
                    return true;
                }
                false
            }
            HitTarget::Pane(pane_id) => {
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    tab.active_pane_id = pane_id;
                }
                self.context_menu = Some(ContextMenuState {
                    kind: ContextMenuKind::Pane(pane_id),
                    x,
                    y,
                    selected: None,
                });
                true
            }
            _ => {
                if self.context_menu.is_some() {
                    self.context_menu = None;
                    true
                } else {
                    false
                }
            }
        }
    }

    pub fn handle_middle_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        match self.hit_test(x, y, width, height) {
            HitTarget::Tab(idx) | HitTarget::TabClose(idx) => self.close_tab(idx),
            HitTarget::NewTabButton => self.handle_command(IDM_DUPLICATE_TAB),
            _ => false,
        }
    }

    pub fn handle_mouse_down(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        self.handle_click(x, y, width, height)
    }

    pub fn handle_mouse_move(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        if let Some(path) = self.dragging_divider.clone() {
            let layout = self.compute_layout(width, height);
            if let Some(div) = layout.pane_dividers.iter().find(|d| d.split_path == path) {
                let pr = div.parent_rect;
                let new_pct = match div.direction {
                    SplitDirection::Vertical => {
                        let denom = (pr.w - PANE_DIVIDER_PX).max(1);
                        (((x - pr.x) * 100) / denom).clamp(15, 85) as u8
                    }
                    SplitDirection::Horizontal => {
                        let denom = (pr.h - PANE_DIVIDER_PX).max(1);
                        (((y - pr.y) * 100) / denom).clamp(15, 85) as u8
                    }
                };
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    return tab.root.set_ratio_at_path(&path, new_pct);
                }
            }
            return false;
        }

        let target = self.hit_test(x, y, width, height);
        let changed = self.hovered_target != target;
        self.hovered_target = target;
        if let HitTarget::DropdownItem(cmd_id) = target {
            if let Some(pos) = MENU_NEW_TAB_DROPDOWN.iter().position(|it| it.id == cmd_id) {
                self.dropdown_selected = Some(pos);
            }
        } else if let HitTarget::ContextMenuItem(cmd_id) = target {
            if let Some(ref mut cm) = self.context_menu {
                let items = context_menu_items_for(cm.kind);
                if let Some(pos) = items.iter().position(|it| it.id == cmd_id) {
                    cm.selected = Some(pos);
                }
            }
        }
        changed
    }

    pub fn handle_mouse_up(&mut self) -> bool {
        self.dragging_divider.take().is_some()
    }

    fn handle_dialog_control_click(&mut self, ctrl_id: u32) -> bool {
        let Some(kind) = self.active_dialog.as_ref().map(|d| d.kind) else {
            return false;
        };
        if ctrl_id == IDCANCEL {
            self.active_dialog = None;
            return true;
        }
        match kind {
            ActiveDialogKind::Settings => match ctrl_id {
                IDC_SETTINGS_DEFAULT_PROFILE => {
                    let cur = self.settings.default_profile_kind();
                    let pos = ProfileKind::ALL
                        .iter()
                        .position(|p| *p == cur)
                        .unwrap_or(0);
                    let next = ProfileKind::ALL[(pos + 1) % ProfileKind::ALL.len()];
                    self.settings.default_profile_guid = next.guid().to_string();
                    if let Some(ref mut d) = self.active_dialog {
                        d.tree
                            .set_dlg_item_text(IDC_SETTINGS_DEFAULT_PROFILE, next.name());
                    }
                    true
                }
                IDC_SETTINGS_THEME => {
                    self.settings.theme = self.settings.theme.cycle();
                    let label = self.settings.theme.display_name();
                    if let Some(ref mut d) = self.active_dialog {
                        d.tree.set_dlg_item_text(IDC_SETTINGS_THEME, label);
                    }
                    true
                }
                IDC_SETTINGS_BACKDROP => {
                    self.settings.backdrop = self.settings.backdrop.cycle();
                    let label = self.settings.backdrop.display_name();
                    if let Some(ref mut d) = self.active_dialog {
                        d.tree.set_dlg_item_text(IDC_SETTINGS_BACKDROP, label);
                    }
                    true
                }
                IDC_SETTINGS_COLOR_SCHEME => {
                    self.handle_command(IDM_CYCLE_COLOR_SCHEME);
                    let name = self.settings.color_scheme.clone();
                    if let Some(ref mut d) = self.active_dialog {
                        d.tree.set_dlg_item_text(IDC_SETTINGS_COLOR_SCHEME, name);
                    }
                    true
                }
                IDC_SETTINGS_ALWAYS_TABS => {
                    self.settings.always_show_tabs = !self.settings.always_show_tabs;
                    let checked = self.settings.always_show_tabs;
                    if let Some(ref mut d) = self.active_dialog {
                        if let Some(c) = d
                            .tree
                            .children
                            .iter_mut()
                            .find(|c| c.control_id == IDC_SETTINGS_ALWAYS_TABS)
                        {
                            c.checked = checked;
                        }
                    }
                    true
                }
                IDC_SETTINGS_CONFIRM_CLOSE => {
                    self.settings.confirm_close_all_tabs = !self.settings.confirm_close_all_tabs;
                    let checked = self.settings.confirm_close_all_tabs;
                    if let Some(ref mut d) = self.active_dialog {
                        if let Some(c) = d
                            .tree
                            .children
                            .iter_mut()
                            .find(|c| c.control_id == IDC_SETTINGS_CONFIRM_CLOSE)
                        {
                            c.checked = checked;
                        }
                    }
                    true
                }
                IDC_SETTINGS_OPACITY | IDC_SETTINGS_FONT_FACE | IDC_SETTINGS_FONT_SIZE => {
                    self.settings_focus_control = ctrl_id;
                    true
                }
                IDC_SETTINGS_OPEN_JSON => self.handle_command(IDM_SETTINGS_JSON),
                IDOK => {
                    self.apply_settings_dialog_fields();
                    self.active_dialog = None;
                    self.settings_focus_control = 0;
                    true
                }
                _ => false,
            },
            ActiveDialogKind::Find => match ctrl_id {
                IDC_FIND_MATCH_CASE => {
                    self.find_match_case = !self.find_match_case;
                    self.recompute_find_matches();
                    let checked = self.find_match_case;
                    let label = self.find_status_label();
                    if let Some(ref mut d) = self.active_dialog {
                        if let Some(c) = d
                            .tree
                            .children
                            .iter_mut()
                            .find(|c| c.control_id == IDC_FIND_MATCH_CASE)
                        {
                            c.checked = checked;
                        }
                        d.tree.set_dlg_item_text(IDC_FIND_COUNT, label);
                    }
                    true
                }
                IDC_FIND_NEXT => {
                    if !self.find_matches.is_empty() {
                        self.find_cursor = (self.find_cursor + 1) % self.find_matches.len();
                        let label = self.find_status_label();
                        if let Some(ref mut d) = self.active_dialog {
                            d.tree.set_dlg_item_text(IDC_FIND_COUNT, label);
                        }
                        true
                    } else {
                        false
                    }
                }
                IDC_FIND_PREV => {
                    if !self.find_matches.is_empty() {
                        self.find_cursor = (self.find_cursor + self.find_matches.len() - 1)
                            % self.find_matches.len();
                        let label = self.find_status_label();
                        if let Some(ref mut d) = self.active_dialog {
                            d.tree.set_dlg_item_text(IDC_FIND_COUNT, label);
                        }
                        true
                    } else {
                        false
                    }
                }
                _ => false,
            },
            ActiveDialogKind::CommandPalette => match ctrl_id {
                IDC_PALETTE_RUN => self.handle_enter(),
                _ => false,
            },
            ActiveDialogKind::RenameTab => match ctrl_id {
                IDOK => self.handle_enter(),
                _ => false,
            },
            ActiveDialogKind::About => match ctrl_id {
                IDOK => {
                    self.active_dialog = None;
                    true
                }
                _ => false,
            },
        }
    }

    // -----------------------------------------------------------------------
    // RGBA32 Rendering (WinUI 3 + Acrylic / Mica + Split Panes + Dialogs)
    // -----------------------------------------------------------------------

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 {
            return Vec::new();
        }
        let mut buf = vec![0u8; w * h * 4];
        let dark = self.settings.theme.is_dark();
        let layout = self.compute_layout(width, height);

        // 1. Render window backdrop (Opaque, Acrylic, Mica, or Mica Alt).
        render_backdrop(
            &mut buf,
            w,
            h,
            self.settings.backdrop,
            dark,
            self.settings.acrylic_opacity,
        );

        // 2. Render Windows 11 tab strip and caption controls.
        if let Some(bar) = layout.tab_bar_rect {
            self.render_tab_bar(&mut buf, w, h, bar, &layout, dark);
        }

        // 3. Render terminal panes or live settings.json viewer.
        if self.settings_json_open {
            self.render_settings_json_view(&mut buf, w, h, layout.content_rect, dark);
        } else {
            self.render_panes(&mut buf, w, h, &layout);
        }

        // 4. Render New Tab dropdown menu or right-click context menu if open.
        if let Some(dd_rect) = layout.dropdown_rect {
            self.render_dropdown(&mut buf, w, h, dd_rect, &layout.dropdown_items, dark);
        }
        if let Some(cm_rect) = layout.context_menu_rect {
            self.render_context_menu(&mut buf, w, h, cm_rect, &layout.context_menu_items, dark);
        }

        // 5. Render active modal/overlay dialog via RecompDialogTree + uxtheme.
        if let (Some(dlg), Some(drect)) = (&self.active_dialog, layout.dialog_rect) {
            self.render_dialog(&mut buf, w, h, dlg, drect, dark);
        }

        buf
    }

    fn render_tab_bar(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        bar: PxRect,
        layout: &TerminalLayout,
        dark: bool,
    ) {
        let strip_tint = match (self.settings.backdrop, dark) {
            (BackdropMaterial::Opaque, true) => [0x1F, 0x1F, 0x1F, 0xFF],
            (BackdropMaterial::Opaque, false) => [0xE8, 0xE8, 0xE8, 0xFF],
            (BackdropMaterial::Acrylic, true) => [0x20, 0x20, 0x24, 0xC8],
            (BackdropMaterial::Acrylic, false) => [0xF3, 0xF3, 0xF6, 0xC8],
            (BackdropMaterial::Mica, true) => [0x1E, 0x22, 0x2A, 0xB8],
            (BackdropMaterial::Mica, false) => [0xEB, 0xF0, 0xF7, 0xB8],
            (BackdropMaterial::MicaAlt, true) => [0x16, 0x1B, 0x26, 0xC4],
            (BackdropMaterial::MicaAlt, false) => [0xDF, 0xE7, 0xF4, 0xC4],
        };
        blend_rect(buf, w, h, bar, strip_tint);

        let scheme = self.settings.active_scheme();
        let text_col = if dark {
            [0xF3, 0xF3, 0xF3, 0xFF]
        } else {
            [0x1A, 0x1A, 0x1A, 0xFF]
        };
        let muted_col = if dark {
            [0xA6, 0xA6, 0xA6, 0xFF]
        } else {
            [0x5C, 0x5C, 0x5C, 0xFF]
        };

        for item in &layout.tabs {
            let Some(tab) = self.tabs.get(item.tab_index) else {
                continue;
            };
            let is_active = item.tab_index == self.active_tab;
            let is_hovered = self.hovered_target == HitTarget::Tab(item.tab_index)
                || self.hovered_target == HitTarget::TabClose(item.tab_index);
            let bg = if let Some(custom) = tab.tab_color {
                if is_active {
                    custom
                } else {
                    [custom[0] / 2, custom[1] / 2, custom[2] / 2, 0xD0]
                }
            } else if is_active {
                if self.settings_json_open {
                    if dark {
                        [0x28, 0x28, 0x28, 0xFF]
                    } else {
                        [0xF9, 0xF9, 0xF9, 0xFF]
                    }
                } else {
                    scheme.background
                }
            } else if is_hovered {
                if dark {
                    [0x3A, 0x3A, 0x3E, 0xB8]
                } else {
                    [0xE6, 0xE6, 0xEB, 0xC8]
                }
            } else if dark {
                [0x2C, 0x2C, 0x2C, 0x80]
            } else {
                [0xDC, 0xDC, 0xDC, 0x90]
            };

            let r = item.tab_rect;
            blend_rounded_top_rect(buf, w, h, r, bg);
            if is_active {
                // Top accent line for active Win11 tab.
                let accent = tab.tab_color.unwrap_or(if dark {
                    [0x60, 0xCD, 0xFF, 0xFF]
                } else {
                    [0x00, 0x5F, 0xB8, 0xFF]
                });
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: r.x + 3,
                        y: r.y,
                        w: (r.w - 6).max(1),
                        h: 2,
                    },
                    accent,
                );
            } else if item.tab_index + 1 < layout.tabs.len()
                && item.tab_index + 1 != self.active_tab
            {
                // Subtle vertical separator between inactive tabs.
                let sep_col = if dark {
                    [0xFF, 0xFF, 0xFF, 0x22]
                } else {
                    [0x00, 0x00, 0x00, 0x22]
                };
                blend_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: r.x + r.w,
                        y: r.y + 8,
                        w: 1,
                        h: (r.h - 14).max(4),
                    },
                    sep_col,
                );
            }

            // Shell profile badge.
            let prof = tab.active_profile();
            let badge_r = PxRect {
                x: r.x + 8,
                y: r.y + 8,
                w: 20,
                h: 16,
            };
            fill_rect(buf, w, h, badge_r, prof.badge_color());
            draw_text_rgba32(
                buf,
                w,
                badge_r.x + 3,
                badge_r.y + 2,
                prof.badge_text(),
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::bold(10.0),
                badge_r.x + badge_r.w,
            );

            // Tab title (with zoom indicator when pane is zoomed).
            let raw_title = tab.display_title();
            let title = if tab.zoomed && tab.root.pane_count() > 1 {
                format!("[Z] {}", raw_title)
            } else {
                raw_title
            };
            let title_col = if is_active { text_col } else { muted_col };
            if item.close_rect.x > r.x + 38 {
                draw_text_rgba32(
                    buf,
                    w,
                    r.x + 34,
                    r.y + 9,
                    &title,
                    title_col,
                    TextStyle::regular(11.0),
                    item.close_rect.x - 4,
                );
            }

            // Close 'x' glyph with hover pill.
            let close_hovered = self.hovered_target == HitTarget::TabClose(item.tab_index);
            if close_hovered {
                let pill = if dark {
                    [0xFF, 0xFF, 0xFF, 0x24]
                } else {
                    [0x00, 0x00, 0x00, 0x1A]
                };
                blend_rect(buf, w, h, item.close_rect, pill);
            }
            draw_text_rgba32(
                buf,
                w,
                item.close_rect.x + 4,
                item.close_rect.y + 2,
                "x",
                if close_hovered { text_col } else { muted_col },
                TextStyle::regular(11.0),
                item.close_rect.x + item.close_rect.w,
            );
        }

        if let Some(btn) = layout.new_tab_btn {
            let hovered = self.hovered_target == HitTarget::NewTabButton;
            let face = if hovered {
                if dark {
                    [0x46, 0x46, 0x4A, 0xDC]
                } else {
                    [0xD2, 0xD2, 0xD8, 0xE0]
                }
            } else if dark {
                [0x32, 0x32, 0x32, 0xC0]
            } else {
                [0xE2, 0xE2, 0xE2, 0xD0]
            };
            blend_rect(buf, w, h, btn, face);
            draw_text_rgba32(
                buf,
                w,
                btn.x + 10,
                btn.y + 6,
                "+",
                text_col,
                TextStyle::bold(12.0),
                btn.x + btn.w,
            );
        }

        if let Some(btn) = layout.dropdown_btn {
            let hovered = self.hovered_target == HitTarget::DropdownButton;
            let face = if self.dropdown_open {
                [0x00, 0x78, 0xD4, 0xE0]
            } else if hovered {
                if dark {
                    [0x46, 0x46, 0x4A, 0xDC]
                } else {
                    [0xD2, 0xD2, 0xD8, 0xE0]
                }
            } else if dark {
                [0x32, 0x32, 0x32, 0xC0]
            } else {
                [0xE2, 0xE2, 0xE2, 0xD0]
            };
            blend_rect(buf, w, h, btn, face);
            draw_text_rgba32(
                buf,
                w,
                btn.x + 8,
                btn.y + 7,
                "v",
                text_col,
                TextStyle::regular(11.0),
                btn.x + btn.w,
            );
        }

        // Caption buttons: crisp geometric Win11 minimize, maximize/restore, close.
        let cap_hover = if dark {
            [0xFF, 0xFF, 0xFF, 0x1C]
        } else {
            [0x00, 0x00, 0x00, 0x14]
        };
        if let Some(r) = layout.caption_min {
            if self.hovered_target == HitTarget::CaptionMinimize {
                blend_rect(buf, w, h, r, cap_hover);
            }
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: r.x + 18,
                    y: r.y + 20,
                    w: 10,
                    h: 1,
                },
                text_col,
            );
        }
        if let Some(r) = layout.caption_max {
            if self.hovered_target == HitTarget::CaptionMaximize {
                blend_rect(buf, w, h, r, cap_hover);
            }
            if self.maximized {
                // Restore icon: two overlapping 8x8 squares.
                draw_rect_outline(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: r.x + 20,
                        y: r.y + 14,
                        w: 8,
                        h: 8,
                    },
                    text_col,
                );
                draw_rect_outline(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: r.x + 18,
                        y: r.y + 16,
                        w: 8,
                        h: 8,
                    },
                    text_col,
                );
            } else {
                // Maximize icon: crisp 10x10 square.
                draw_rect_outline(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: r.x + 18,
                        y: r.y + 15,
                        w: 10,
                        h: 10,
                    },
                    text_col,
                );
            }
        }
        if let Some(r) = layout.caption_close {
            let close_hot = self.hovered_target == HitTarget::CaptionClose;
            let close_bg = if close_hot {
                [0xC4, 0x2B, 0x1C, 0xFF]
            } else {
                [0xC4, 0x2B, 0x1C, 0x28]
            };
            let glyph_col = if close_hot {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                text_col
            };
            blend_rect(buf, w, h, r, close_bg);
            for d in 0..9 {
                let px1 = r.x + 19 + d;
                let py1 = r.y + 15 + d;
                let px2 = r.x + 27 - d;
                fill_rect(buf, w, h, PxRect { x: px1, y: py1, w: 1, h: 1 }, glyph_col);
                fill_rect(buf, w, h, PxRect { x: px2, y: py1, w: 1, h: 1 }, glyph_col);
            }
        }
    }

    fn render_panes(&self, buf: &mut [u8], w: usize, h: usize, layout: &TerminalLayout) {
        let Some(tab) = self.current_tab() else {
            return;
        };
        let scheme = self.settings.active_scheme();
        let multi_pane = layout.pane_rects.len() > 1;
        let font_px = self.effective_font_size();
        let line_h = (font_px as i32 + 5).max(13);
        let style = TextStyle::mono(font_px);

        let pane_alpha = match self.settings.backdrop {
            BackdropMaterial::Opaque => 0xFF,
            BackdropMaterial::Acrylic => ((self.settings.acrylic_opacity as u16 * 255) / 100) as u8,
            BackdropMaterial::Mica => 0xE0,
            BackdropMaterial::MicaAlt => 0xD8,
        };

        for (pane_id, rect) in &layout.pane_rects {
            let Some(pane) = tab.root.find_pane(*pane_id) else {
                continue;
            };
            let is_active = *pane_id == tab.active_pane_id;
            let bg = [
                scheme.background[0],
                scheme.background[1],
                scheme.background[2],
                pane_alpha,
            ];
            blend_rect(buf, w, h, *rect, bg);

            if multi_pane {
                let dark = self.settings.theme.is_dark();
                if is_active {
                    let accent = if dark {
                        [0x60, 0xCD, 0xFF, 0xFF]
                    } else {
                        [0x00, 0x5F, 0xB8, 0xFF]
                    };
                    draw_rect_outline(buf, w, h, *rect, accent);
                    draw_rect_outline(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: rect.x + 1,
                            y: rect.y + 1,
                            w: (rect.w - 2).max(1),
                            h: (rect.h - 2).max(1),
                        },
                        accent,
                    );
                } else {
                    let veil = if dark {
                        [0x00, 0x00, 0x00, 0x24]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0x20]
                    };
                    blend_rect(buf, w, h, *rect, veil);
                    draw_rect_outline(buf, w, h, *rect, [0x45, 0x45, 0x4A, 0xFF]);
                }
            }

            let pad_x = rect.x + 8;
            let pad_y = rect.y + 6;
            let max_x = (rect.x + rect.w - 6).max(pad_x);
            let max_lines = ((rect.h - 12) / line_h).max(1) as usize;

            let total_lines = pane.lines.len() + 1; // +1 for live prompt line
            let start = total_lines
                .saturating_sub(max_lines + pane.scroll_offset);
            let mut cy = pad_y;

            for line_idx in start..pane.lines.len() {
                if cy + line_h > rect.y + rect.h {
                    break;
                }
                let line = &pane.lines[line_idx];
                let fg = match line.style {
                    LineStyle::Normal => scheme.foreground,
                    LineStyle::Prompt => scheme.accent_prompt,
                    LineStyle::Info => scheme.info_color,
                    LineStyle::Error => scheme.error_color,
                };
                // Highlight Find matches if active pane and query present.
                if is_active && !self.find_query.is_empty() {
                    let is_current_match = self
                        .find_matches
                        .get(self.find_cursor)
                        .is_some_and(|(li, _)| *li == line_idx);
                    let has_match =
                        is_current_match || self.find_matches.iter().any(|(li, _)| *li == line_idx);
                    if has_match {
                        let hl = if is_current_match {
                            [0xD1, 0x69, 0x00, 0xD0]
                        } else {
                            scheme.selection_bg
                        };
                        blend_rect(
                            buf,
                            w,
                            h,
                            PxRect {
                                x: pad_x - 2,
                                y: cy,
                                w: (rect.w - 16).max(1),
                                h: line_h,
                            },
                            hl,
                        );
                    }
                }
                draw_text_rgba32(buf, w, pad_x, cy, &line.text, fg, style, max_x);
                cy += line_h;
            }

            // Live prompt + input buffer + cursor block.
            if cy + line_h <= rect.y + rect.h && !pane.exited {
                let prompt_line = format!("{}{}", pane.prompt(), pane.input_buf);
                draw_text_rgba32(
                    buf,
                    w,
                    pad_x,
                    cy,
                    &prompt_line,
                    scheme.foreground,
                    style,
                    max_x,
                );
                if is_active {
                    let cursor_x = (pad_x + measure_text_px(&prompt_line, style))
                        .min(max_x - 2);
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: cursor_x,
                            y: cy + 1,
                            w: 2,
                            h: (line_h - 3).max(8),
                        },
                        scheme.cursor_color,
                    );
                }
            }

            // Sleek Win11 scrollbar thumb when scrollback exceeds visible rows.
            if total_lines > max_lines && rect.h > 24 {
                let track_h = rect.h - 12;
                let thumb_h = ((max_lines as i32 * track_h) / total_lines as i32).clamp(18, track_h);
                let max_off = total_lines.saturating_sub(max_lines).max(1);
                let scroll_ratio = 1.0 - (pane.scroll_offset.min(max_off) as f32 / max_off as f32);
                let thumb_y = rect.y + 6 + ((track_h - thumb_h) as f32 * scroll_ratio) as i32;
                let thumb_col = if is_active {
                    [0x9A, 0x9A, 0xA0, 0xB8]
                } else {
                    [0x70, 0x70, 0x76, 0x70]
                };
                blend_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: rect.x + rect.w - 6,
                        y: thumb_y,
                        w: 4,
                        h: thumb_h,
                    },
                    thumb_col,
                );
            }
        }

        // Render interactive split pane dividers.
        let dark = self.settings.theme.is_dark();
        for (idx, div) in layout.pane_dividers.iter().enumerate() {
            let is_dragged = self.dragging_divider.as_deref() == Some(div.split_path.as_slice());
            let is_hovered = self.hovered_target == HitTarget::PaneDivider(idx);
            let col = if is_dragged || is_hovered {
                if dark {
                    [0x60, 0xCD, 0xFF, 0xFF]
                } else {
                    [0x00, 0x5F, 0xB8, 0xFF]
                }
            } else if dark {
                [0x3E, 0x3E, 0x44, 0xFF]
            } else {
                [0xC8, 0xC8, 0xD0, 0xFF]
            };
            let draw_r = match div.direction {
                SplitDirection::Vertical => PxRect {
                    x: div.rect.x + 2,
                    y: div.rect.y,
                    w: PANE_DIVIDER_PX,
                    h: div.rect.h,
                },
                SplitDirection::Horizontal => PxRect {
                    x: div.rect.x,
                    y: div.rect.y + 2,
                    w: div.rect.w,
                    h: PANE_DIVIDER_PX,
                },
            };
            fill_rect(buf, w, h, draw_r, col);
        }
    }

    fn render_settings_json_view(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        rect: PxRect,
        dark: bool,
    ) {
        let bg = if dark {
            [0x1E, 0x1E, 0x1E, 0xF0]
        } else {
            [0xFA, 0xFA, 0xFA, 0xF5]
        };
        let fg = if dark {
            [0xD4, 0xD4, 0xD4, 0xFF]
        } else {
            [0x1F, 0x1F, 0x1F, 0xFF]
        };
        let header_bg = if dark {
            [0x25, 0x25, 0x26, 0xFF]
        } else {
            [0xEC, 0xEC, 0xEC, 0xFF]
        };
        blend_rect(buf, w, h, rect, bg);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: rect.x,
                y: rect.y,
                w: rect.w,
                h: 24,
            },
            header_bg,
        );
        draw_text_rgba32(
            buf,
            w,
            rect.x + 10,
            rect.y + 6,
            "settings.json (Windows Terminal)",
            fg,
            TextStyle::bold(11.0),
            rect.x + rect.w - 8,
        );
        let style = TextStyle::mono(11.0);
        let mut cy = rect.y + 30;
        for line in self.settings_json_buffer.lines() {
            if cy + 15 > rect.y + rect.h {
                break;
            }
            draw_text_rgba32(buf, w, rect.x + 10, cy, line, fg, style, rect.x + rect.w - 8);
            cy += 15;
        }
    }

    fn render_dropdown(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        dd_rect: PxRect,
        items: &[DropdownLayoutItem],
        dark: bool,
    ) {
        let bg = if dark {
            [0x2A, 0x2A, 0x2F, 0xF5]
        } else {
            [0xFA, 0xFA, 0xFC, 0xF6]
        };
        let border = if dark {
            [0x4C, 0x4C, 0x54, 0xFF]
        } else {
            [0xC6, 0xC6, 0xCE, 0xFF]
        };
        let fg = if dark {
            [0xF3, 0xF3, 0xF3, 0xFF]
        } else {
            [0x1A, 0x1A, 0x1A, 0xFF]
        };
        let muted = if dark {
            [0x9C, 0x9C, 0xA4, 0xFF]
        } else {
            [0x66, 0x66, 0x6E, 0xFF]
        };
        let hover_bg = if dark {
            [0x3E, 0x3E, 0x46, 0xE8]
        } else {
            [0xE6, 0xEA, 0xF2, 0xE8]
        };
        let default_kind = self.settings.default_profile_kind();

        // Subtle drop shadow under flyout.
        blend_rect(
            buf,
            w,
            h,
            PxRect {
                x: dd_rect.x + 2,
                y: dd_rect.y + 3,
                w: dd_rect.w,
                h: dd_rect.h,
            },
            [0x00, 0x00, 0x00, 0x48],
        );
        blend_rect(buf, w, h, dd_rect, bg);
        draw_rect_outline(buf, w, h, dd_rect, border);

        for (idx, item) in items.iter().enumerate() {
            if item.is_separator {
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: item.rect.x + 6,
                        y: item.rect.y + 3,
                        w: (item.rect.w - 12).max(1),
                        h: 1,
                    },
                    border,
                );
                continue;
            }
            let is_hot = self.dropdown_selected == Some(idx)
                || self.hovered_target == HitTarget::DropdownItem(item.cmd_id);
            if is_hot {
                blend_rect(buf, w, h, item.rect, hover_bg);
            }

            let (name_part, shortcut_part) = match item.label.split_once('\t') {
                Some((n, s)) => (n, Some(s)),
                None => (item.label, None),
            };

            let mut text_x = item.rect.x + 8;
            if let Some(prof) = profile_for_new_tab_cmd(item.cmd_id) {
                let badge_r = PxRect {
                    x: item.rect.x + 6,
                    y: item.rect.y + 5,
                    w: 20,
                    h: 16,
                };
                fill_rect(buf, w, h, badge_r, prof.badge_color());
                draw_text_rgba32(
                    buf,
                    w,
                    badge_r.x + 3,
                    badge_r.y + 2,
                    prof.badge_text(),
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::bold(10.0),
                    badge_r.x + badge_r.w,
                );
                if prof == default_kind {
                    let accent = if dark {
                        [0x60, 0xCD, 0xFF, 0xFF]
                    } else {
                        [0x00, 0x5F, 0xB8, 0xFF]
                    };
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: item.rect.x + 1,
                            y: item.rect.y + 6,
                            w: 2,
                            h: 14,
                        },
                        accent,
                    );
                }
                text_x = badge_r.x + badge_r.w + 8;
            }

            let shortcut_w = shortcut_part
                .map(|s| measure_text_px(s, TextStyle::regular(10.0)) + 10)
                .unwrap_or(0);
            let name_max_x = (item.rect.x + item.rect.w - shortcut_w - 4).max(text_x + 12);
            let is_default_prof = profile_for_new_tab_cmd(item.cmd_id) == Some(default_kind);
            let name_style = if is_default_prof {
                TextStyle::bold(11.0)
            } else {
                TextStyle::regular(11.0)
            };
            draw_text_rgba32(
                buf,
                w,
                text_x,
                item.rect.y + 6,
                name_part,
                fg,
                name_style,
                name_max_x,
            );
            if let Some(sc) = shortcut_part {
                let sc_x = (item.rect.x + item.rect.w - shortcut_w + 4).max(name_max_x + 2);
                draw_text_rgba32(
                    buf,
                    w,
                    sc_x,
                    item.rect.y + 7,
                    sc,
                    muted,
                    TextStyle::regular(10.0),
                    item.rect.x + item.rect.w - 4,
                );
            }
        }
    }

    fn render_context_menu(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        cm_rect: PxRect,
        items: &[DropdownLayoutItem],
        dark: bool,
    ) {
        let bg = if dark {
            [0x2A, 0x2A, 0x2F, 0xF5]
        } else {
            [0xFA, 0xFA, 0xFC, 0xF6]
        };
        let border = if dark {
            [0x4C, 0x4C, 0x54, 0xFF]
        } else {
            [0xC6, 0xC6, 0xCE, 0xFF]
        };
        let fg = if dark {
            [0xF3, 0xF3, 0xF3, 0xFF]
        } else {
            [0x1A, 0x1A, 0x1A, 0xFF]
        };
        let muted = if dark {
            [0x9C, 0x9C, 0xA4, 0xFF]
        } else {
            [0x66, 0x66, 0x6E, 0xFF]
        };
        let hover_bg = if dark {
            [0x3E, 0x3E, 0x46, 0xE8]
        } else {
            [0xE6, 0xEA, 0xF2, 0xE8]
        };
        let selected_idx = self.context_menu.as_ref().and_then(|c| c.selected);

        blend_rect(
            buf,
            w,
            h,
            PxRect {
                x: cm_rect.x + 2,
                y: cm_rect.y + 3,
                w: cm_rect.w,
                h: cm_rect.h,
            },
            [0x00, 0x00, 0x00, 0x48],
        );
        blend_rect(buf, w, h, cm_rect, bg);
        draw_rect_outline(buf, w, h, cm_rect, border);

        for (idx, item) in items.iter().enumerate() {
            if item.is_separator {
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: item.rect.x + 6,
                        y: item.rect.y + 3,
                        w: (item.rect.w - 12).max(1),
                        h: 1,
                    },
                    border,
                );
                continue;
            }
            let is_hot = selected_idx == Some(idx)
                || (item.cmd_id != 0
                    && self.hovered_target == HitTarget::ContextMenuItem(item.cmd_id));
            if is_hot {
                blend_rect(buf, w, h, item.rect, hover_bg);
            }
            let (name_part, shortcut_part) = match item.label.split_once('\t') {
                Some((n, s)) => (n, Some(s)),
                None => (item.label, None),
            };
            let shortcut_w = shortcut_part
                .map(|s| measure_text_px(s, TextStyle::regular(10.0)) + 10)
                .unwrap_or(0);
            let name_max_x = (item.rect.x + item.rect.w - shortcut_w - 4).max(item.rect.x + 16);
            draw_text_rgba32(
                buf,
                w,
                item.rect.x + 10,
                item.rect.y + 5,
                name_part,
                if item.cmd_id == 0 { muted } else { fg },
                TextStyle::regular(11.0),
                name_max_x,
            );
            if let Some(sc) = shortcut_part {
                let sc_x = (item.rect.x + item.rect.w - shortcut_w + 4).max(name_max_x + 2);
                draw_text_rgba32(
                    buf,
                    w,
                    sc_x,
                    item.rect.y + 6,
                    sc,
                    muted,
                    TextStyle::regular(10.0),
                    item.rect.x + item.rect.w - 4,
                );
            }
        }
    }

    fn render_dialog(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        dlg: &ActiveDialog,
        drect: PxRect,
        dark: bool,
    ) {
        let era = ThemeEra::Win11WinUi3;
        let bg = if dark {
            [0x26, 0x26, 0x2A, 0xFA]
        } else {
            era.palette().window_bg
        };
        let title_bg = if dark {
            [0x1D, 0x1D, 0x21, 0xFF]
        } else {
            [0xEB, 0xEB, 0xEF, 0xFF]
        };
        let border = if dark {
            [0x50, 0x50, 0x56, 0xFF]
        } else {
            era.palette().border
        };
        let text_col = if dark {
            [0xF3, 0xF3, 0xF3, 0xFF]
        } else {
            era.palette().control_text
        };

        blend_rect(buf, w, h, drect, bg);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: drect.x,
                y: drect.y,
                w: drect.w,
                h: DIALOG_TITLEBAR_HEIGHT,
            },
            title_bg,
        );
        draw_text_rgba32(
            buf,
            w,
            drect.x + 10,
            drect.y + 7,
            &dlg.tree.title,
            text_col,
            TextStyle::bold(12.0),
            drect.x + drect.w - 10,
        );
        draw_rect_outline(buf, w, h, drect, border);

        let origin_x = drect.x;
        let origin_y = drect.y + DIALOG_TITLEBAR_HEIGHT;

        for child in &dlg.tree.children {
            if !child.visible {
                continue;
            }
            let r = ThemeRect::new(
                origin_x + child.rect.x,
                origin_y + child.rect.y,
                child.rect.w,
                child.rect.h,
            );
            let state = if !child.enabled {
                ControlState::Disabled
            } else if child.checked {
                ControlState::Checked
            } else if (child.style & BS_DEFPUSHBUTTON) != 0 && child.class_name == "BUTTON" {
                ControlState::Defaulted
            } else {
                ControlState::Normal
            };

            match child.class_name {
                "BUTTON" => {
                    let part = if (child.style & 0x0F) == BS_AUTOCHECKBOX {
                        ThemePart::CheckBox
                    } else {
                        ThemePart::Button
                    };
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        era,
                        part,
                        state,
                        r,
                        Some(&child.text),
                        0,
                    );
                }
                "EDIT" => {
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        era,
                        ThemePart::Edit,
                        state,
                        r,
                        Some(&child.text),
                        0,
                    );
                }
                "COMBOBOX" => {
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        era,
                        ThemePart::ComboBox,
                        state,
                        r,
                        Some(&child.text),
                        0,
                    );
                }
                "LISTBOX" => {
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        era,
                        ThemePart::Edit,
                        ControlState::Normal,
                        r,
                        None,
                        0,
                    );
                    if dlg.kind == ActiveDialogKind::CommandPalette {
                        let actions = self.filtered_palette_actions();
                        let row_h = 20;
                        let mut ry = r.y + 3;
                        for (idx, act) in actions.iter().enumerate() {
                            if ry + row_h > r.y + r.h - 2 {
                                break;
                            }
                            let item_rect = ThemeRect::new(r.x + 2, ry, (r.w - 4).max(1), row_h);
                            let st = if idx == self.palette_selected {
                                ControlState::Hot
                            } else {
                                ControlState::Normal
                            };
                            draw_theme_background_rgba32(
                                buf,
                                w,
                                h,
                                era,
                                ThemePart::ListViewItem,
                                st,
                                item_rect,
                                Some(act.label),
                                0,
                            );
                            ry += row_h;
                        }
                    }
                }
                "STATIC" => {
                    draw_theme_text_rgba32(
                        buf,
                        w,
                        era,
                        state,
                        r.x,
                        r.y + 1,
                        &child.text,
                        Some(text_col),
                        r.x + r.w,
                    );
                }
                _ => {
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        era,
                        ThemePart::GroupBox,
                        state,
                        r,
                        Some(&child.text),
                        0,
                    );
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Menu Helpers & Software RGBA32 Compositing (Acrylic, Mica, Mica Alt, Opaque)
// ---------------------------------------------------------------------------

fn profile_for_new_tab_cmd(cmd_id: u32) -> Option<ProfileKind> {
    match cmd_id {
        IDM_NEW_TAB_POWERSHELL => Some(ProfileKind::PowerShell),
        IDM_NEW_TAB_CMD => Some(ProfileKind::Cmd),
        IDM_NEW_TAB_AZURE => Some(ProfileKind::AzureCloudShell),
        IDM_NEW_TAB_UBUNTU => Some(ProfileKind::Ubuntu),
        IDM_NEW_TAB_BASH => Some(ProfileKind::GitBash),
        _ => None,
    }
}

fn context_menu_items_for(kind: ContextMenuKind) -> &'static [RecompMenuItem] {
    match kind {
        ContextMenuKind::Tab(_) => MENU_TAB_CONTEXT,
        ContextMenuKind::Pane(_) => MENU_PANE_CONTEXT,
    }
}

fn blend_rounded_top_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 4 || r.h <= 4 {
        blend_rect(buf, w, h, r, col);
        return;
    }
    // Top 1px row inset by 2px on each side, second row inset by 1px, remainder full width.
    blend_rect(
        buf,
        w,
        h,
        PxRect { x: r.x + 2, y: r.y, w: r.w - 4, h: 1 },
        col,
    );
    blend_rect(
        buf,
        w,
        h,
        PxRect { x: r.x + 1, y: r.y + 1, w: r.w - 2, h: 1 },
        col,
    );
    blend_rect(
        buf,
        w,
        h,
        PxRect { x: r.x, y: r.y + 2, w: r.w, h: r.h - 2 },
        col,
    );
}

fn render_backdrop(
    buf: &mut [u8],
    w: usize,
    h: usize,
    material: BackdropMaterial,
    dark: bool,
    acrylic_opacity: u8,
) {
    match material {
        BackdropMaterial::Opaque => {
            let col = if dark {
                [0x18, 0x18, 0x18, 0xFF]
            } else {
                [0xF3, 0xF3, 0xF3, 0xFF]
            };
            for px in buf.chunks_exact_mut(4) {
                px.copy_from_slice(&col);
            }
        }
        BackdropMaterial::Mica | BackdropMaterial::MicaAlt => {
            // Windows 11 Bloom wallpaper luminosity tint blended into WinUI 3 Mica/MicaAlt base.
            let is_alt = material == BackdropMaterial::MicaAlt;
            let tint_strength = if is_alt { 36i32 } else { 22i32 };
            let (base_r, base_g, base_b) = match (is_alt, dark) {
                (false, true) => (28i32, 30i32, 36i32),
                (false, false) => (238i32, 242i32, 248i32),
                (true, true) => (20i32, 23i32, 30i32),
                (true, false) => (226i32, 233i32, 244i32),
            };
            let wf = w.max(1) as i32;
            let hf = h.max(1) as i32;
            for y in 0..h {
                let row = y * w * 4;
                let gy = (y as i32 * 255) / hf;
                for x in 0..w {
                    let gx = (x as i32 * 255) / wf;
                    let bloom_b = ((gx + 255 - gy) * tint_strength) / 510;
                    let bloom_g = (((gx * 2 + gy) * tint_strength) / 765) / 2;
                    let bloom_r = (((255 - gx) * tint_strength) / 510) / 4;
                    let edge_boost = if y == 0 {
                        if dark { 14 } else { -8 }
                    } else {
                        0
                    };
                    let r = (base_r + bloom_r + edge_boost).clamp(0, 255) as u8;
                    let g = (base_g + bloom_g + edge_boost).clamp(0, 255) as u8;
                    let b = (base_b + bloom_b + edge_boost).clamp(0, 255) as u8;
                    let i = row + x * 4;
                    buf[i] = r;
                    buf[i + 1] = g;
                    buf[i + 2] = b;
                    buf[i + 3] = 0xFF;
                }
            }
        }
        BackdropMaterial::Acrylic => {
            // Translucent Win11 acrylic blur + luminosity tint + fine deterministic grain.
            let alpha = acrylic_opacity.clamp(20, 100) as i32;
            let (tint_r, tint_g, tint_b) = if dark {
                (24i32, 26i32, 32i32)
            } else {
                (242i32, 244i32, 248i32)
            };
            let wf = w.max(1) as i32;
            let hf = h.max(1) as i32;
            for y in 0..h {
                let row = y * w * 4;
                let wy = (y as i32 * 96) / hf;
                for x in 0..w {
                    let wx = (x as i32 * 96) / wf;
                    // Multi-lobe blurred desktop wallpaper behind acrylic.
                    let bg_r = 26 + (wx / 3) + ((96 - wy) / 6);
                    let bg_g = 52 + ((wx + wy) / 3);
                    let bg_b = 114 + (wy / 2) + (wx / 5);
                    // Deterministic fine acrylic grain (-3..=+3).
                    let hash = ((x as u32).wrapping_mul(374_761_393)
                        ^ (y as u32).wrapping_mul(668_265_263))
                        .wrapping_mul(1_274_126_177);
                    let noise = ((hash >> 24) % 7) as i32 - 3;
                    let frost = if y == 0 || x == 0 {
                        if dark { 12 } else { 6 }
                    } else {
                        0
                    };
                    let r = ((tint_r * alpha + bg_r * (100 - alpha)) / 100 + noise + frost)
                        .clamp(0, 255) as u8;
                    let g = ((tint_g * alpha + bg_g * (100 - alpha)) / 100 + noise + frost)
                        .clamp(0, 255) as u8;
                    let b = ((tint_b * alpha + bg_b * (100 - alpha)) / 100 + noise + frost)
                        .clamp(0, 255) as u8;
                    let i = row + x * 4;
                    buf[i] = r;
                    buf[i + 1] = g;
                    buf[i + 2] = b;
                    buf[i + 3] = 0xFF;
                }
            }
        }
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn blend_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if col[3] == 0xFF {
        fill_rect(buf, w, h, r, col);
        return;
    }
    let a = col[3] as u16;
    let inv = 255 - a;
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i] = ((col[0] as u16 * a + buf[i] as u16 * inv) / 255) as u8;
            buf[i + 1] = ((col[1] as u16 * a + buf[i + 1] as u16 * inv) / 255) as u8;
            buf[i + 2] = ((col[2] as u16 * a + buf[i + 2] as u16 * inv) / 255) as u8;
            buf[i + 3] = 0xFF;
        }
    }
}

fn draw_rect_outline(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    fill_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, col);
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_metadata_and_resources_are_authentic() {
        assert_eq!(PE_FILE_NAME, "WindowsTerminal.exe");
        assert_eq!(PE_MACHINE, 0x8664);
        assert_eq!(ALL_DIALOGS.len(), 5);
        assert_eq!(ALL_MENUS.len(), 4);
        assert!(ACCEL_TABLE.len() >= 20);
        assert!(IMPORT_DLLS.contains(&"dwmapi.dll"));
        assert!(IMPORT_DLLS.contains(&"TerminalApp.dll"));
        for dlg in ALL_DIALOGS {
            let tree = RecompDialogTree::from_spec(dlg, 0x1000, DialogBaseUnits::SEGOE_UI_9);
            assert_eq!(tree.dialog_res_id, dlg.res_id);
            assert_eq!(tree.children.len(), dlg.controls.len());
            assert!(tree.client_size.w > 0 && tree.client_size.h > 0);
        }
    }

    #[test]
    fn multi_tab_profiles_and_tab_operations() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        assert_eq!(wt.tabs.len(), 1);
        assert_eq!(wt.tabs[0].active_profile(), ProfileKind::PowerShell);

        assert!(wt.handle_command(IDM_NEW_TAB_CMD));
        assert!(wt.handle_command(IDM_NEW_TAB_UBUNTU));
        assert!(wt.handle_command(IDM_NEW_TAB_BASH));
        assert_eq!(wt.tabs.len(), 4);
        assert_eq!(wt.active_tab, 3);
        assert_eq!(wt.current_tab().unwrap().active_profile(), ProfileKind::GitBash);

        assert!(wt.handle_command(IDM_NEXT_TAB));
        assert_eq!(wt.active_tab, 0);
        assert!(wt.handle_command(IDM_PREV_TAB));
        assert_eq!(wt.active_tab, 3);

        // Tab color and duplicate.
        assert!(wt.handle_command(IDM_TAB_COLOR_BLUE));
        assert_eq!(wt.tabs[3].tab_color, Some([0x00, 0x78, 0xD4, 0xFF]));
        assert!(wt.handle_command(IDM_DUPLICATE_TAB));
        assert_eq!(wt.tabs.len(), 5);

        // Close tabs to right from tab 1.
        wt.active_tab = 1;
        assert!(wt.handle_command(IDM_CLOSE_TABS_RIGHT));
        assert_eq!(wt.tabs.len(), 2);

        // Close other tabs.
        assert!(wt.handle_command(IDM_CLOSE_OTHER_TABS));
        assert_eq!(wt.tabs.len(), 1);
    }

    #[test]
    fn split_panes_layout_geometry_focus_resize_zoom_and_close() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        let p1 = wt.current_tab().unwrap().active_pane_id;
        let p2 = wt
            .split_active_pane(SplitDirection::Vertical, Some(ProfileKind::Ubuntu))
            .expect("vertical split");
        let p3 = wt
            .split_active_pane(SplitDirection::Horizontal, Some(ProfileKind::Cmd))
            .expect("horizontal split");
        assert_eq!(wt.current_tab().unwrap().root.pane_count(), 3);
        assert_eq!(wt.current_tab().unwrap().active_pane_id, p3);

        let layout = wt.compute_layout(960, 600);
        assert_eq!(layout.pane_rects.len(), 3);
        // Verify panes are non-overlapping and contained inside content_rect.
        for (i, (_, a)) in layout.pane_rects.iter().enumerate() {
            assert!(a.w > 0 && a.h > 0);
            assert!(a.x >= layout.content_rect.x);
            assert!(a.y >= layout.content_rect.y);
            assert!(a.x + a.w <= layout.content_rect.x + layout.content_rect.w);
            assert!(a.y + a.h <= layout.content_rect.y + layout.content_rect.h);
            for (_, b) in layout.pane_rects.iter().skip(i + 1) {
                let overlap_x = a.x < b.x + b.w && b.x < a.x + a.w;
                let overlap_y = a.y < b.y + b.h && b.y < a.y + a.h;
                assert!(!(overlap_x && overlap_y), "panes must not overlap");
            }
        }

        // Directional focus navigation: Up from p3 -> p2, Left from p2 -> p1.
        assert!(wt.handle_command(IDM_FOCUS_UP));
        assert_eq!(wt.current_tab().unwrap().active_pane_id, p2);
        assert!(wt.handle_command(IDM_FOCUS_LEFT));
        assert_eq!(wt.current_tab().unwrap().active_pane_id, p1);

        // Resize vertical split right.
        let before_w = wt
            .compute_layout(960, 600)
            .pane_rects
            .iter()
            .find(|(id, _)| *id == p1)
            .unwrap()
            .1
            .w;
        assert!(wt.handle_command(IDM_RESIZE_RIGHT));
        let after_w = wt
            .compute_layout(960, 600)
            .pane_rects
            .iter()
            .find(|(id, _)| *id == p1)
            .unwrap()
            .1
            .w;
        assert!(after_w > before_w);

        // Pane zoom shows only 1 full-size pane.
        assert!(wt.handle_command(IDM_TOGGLE_PANE_ZOOM));
        let zoomed = wt.compute_layout(960, 600);
        assert_eq!(zoomed.pane_rects.len(), 1);
        assert_eq!(zoomed.pane_rects[0].1, zoomed.content_rect);
        assert!(wt.handle_command(IDM_TOGGLE_PANE_ZOOM));

        // Closing active pane collapses split tree.
        assert!(wt.handle_command(IDM_CLOSE_PANE));
        assert_eq!(wt.current_tab().unwrap().root.pane_count(), 2);
        assert!(wt.handle_command(IDM_CLOSE_PANE));
        assert_eq!(wt.current_tab().unwrap().root.pane_count(), 1);
    }

    #[test]
    fn shell_execution_across_profiles() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        for ch in "echo hello terminal".chars() {
            wt.handle_key_char(ch);
        }
        assert!(wt.handle_enter());
        assert_eq!(wt.active_pane().unwrap().lines.last().unwrap().text, "hello terminal");

        // Ubuntu profile uname -a.
        wt.open_tab(ProfileKind::Ubuntu);
        for ch in "uname -a".chars() {
            wt.handle_key_char(ch);
        }
        wt.handle_enter();
        assert!(wt.active_pane().unwrap().lines.last().unwrap().text.contains("WSL2"));

        // Git Bash profile git --version.
        wt.open_tab(ProfileKind::GitBash);
        for ch in "git --version".chars() {
            wt.handle_key_char(ch);
        }
        wt.handle_enter();
        assert!(wt.active_pane().unwrap().lines.last().unwrap().text.contains("git version"));

        // Clear buffer.
        for ch in "clear".chars() {
            wt.handle_key_char(ch);
        }
        wt.handle_enter();
        assert!(wt.active_pane().unwrap().lines.is_empty());
    }

    #[test]
    fn settings_json_round_trip_and_validation() {
        let mut settings = TerminalSettings::default();
        settings.default_profile_guid = GUID_UBUNTU.to_string();
        settings.theme = AppTheme::Light;
        settings.backdrop = BackdropMaterial::Acrylic;
        settings.acrylic_opacity = 65;
        settings.font_face = "Consolas".to_string();
        settings.font_size = 14;
        settings.color_scheme = "Solarized Dark".to_string();
        settings.always_show_tabs = false;

        let json = settings.to_json();
        assert!(json.contains(SETTINGS_SCHEMA_URI));
        assert!(json.contains(GUID_UBUNTU));
        assert!(json.contains("\"backdrop\": \"acrylic\""));

        let mut loaded = TerminalSettings::default();
        let count = loaded.apply_json(&json).expect("valid settings.json");
        assert!(count >= 8);
        assert_eq!(loaded.default_profile_guid, GUID_UBUNTU);
        assert_eq!(loaded.theme, AppTheme::Light);
        assert_eq!(loaded.backdrop, BackdropMaterial::Acrylic);
        assert_eq!(loaded.acrylic_opacity, 65);
        assert_eq!(loaded.font_face, "Consolas");
        assert_eq!(loaded.font_size, 14);
        assert_eq!(loaded.color_scheme, "Solarized Dark");
        assert!(!loaded.always_show_tabs);

        assert!(loaded.apply_json("{ broken json").is_err());
        assert!(loaded.apply_json("[]").is_err());
    }

    #[test]
    fn dialogs_find_palette_rename_and_settings_interactions() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        for ch in "echo needle one".chars() {
            wt.handle_key_char(ch);
        }
        wt.handle_enter();
        for ch in "echo NEEDLE two".chars() {
            wt.handle_key_char(ch);
        }
        wt.handle_enter();

        // Find dialog: case-insensitive finds 4 occurrences (2 prompts + 2 outputs).
        assert!(wt.handle_command(IDM_FIND));
        for ch in "needle".chars() {
            wt.handle_key_char(ch);
        }
        assert_eq!(wt.find_matches.len(), 4);
        // Toggle Match Case -> only lowercase "needle" (2 matches).
        assert!(wt.handle_dialog_control_click(IDC_FIND_MATCH_CASE));
        assert_eq!(wt.find_matches.len(), 2);
        wt.close_dialog();

        // Rename Tab dialog.
        assert!(wt.handle_command(IDM_RENAME_TAB));
        while wt.handle_backspace() {}
        for ch in "Dev Shell".chars() {
            wt.handle_key_char(ch);
        }
        assert!(wt.handle_enter());
        assert_eq!(wt.current_tab().unwrap().display_title(), "Dev Shell");

        // Command Palette filtering and execution.
        assert!(wt.handle_command(IDM_COMMAND_PALETTE));
        for ch in "acrylic".chars() {
            wt.handle_key_char(ch);
        }
        assert_eq!(wt.filtered_palette_actions().len(), 1);
        assert!(wt.handle_enter());
        assert_eq!(wt.settings.backdrop, BackdropMaterial::Acrylic);

        // Settings dialog control clicks.
        assert!(wt.handle_command(IDM_SETTINGS_UI));
        assert!(wt.handle_dialog_control_click(IDC_SETTINGS_BACKDROP));
        assert_eq!(wt.settings.backdrop, BackdropMaterial::Mica);
        assert!(wt.handle_dialog_control_click(IDOK));
        assert!(wt.active_dialog.is_none());
    }

    #[test]
    fn hit_testing_covers_tabs_dropdown_panes_and_dialogs() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        wt.open_tab(ProfileKind::Cmd);
        let layout = wt.compute_layout(960, 600);

        // Click first tab.
        let t0 = layout.tabs[0].tab_rect;
        assert_eq!(
            wt.hit_test(t0.x + 12, t0.y + 12, 960, 600),
            HitTarget::Tab(0)
        );
        assert!(wt.handle_click(t0.x + 12, t0.y + 12, 960, 600));
        assert_eq!(wt.active_tab, 0);

        // Click '+' new tab button.
        let plus = layout.new_tab_btn.unwrap();
        assert_eq!(
            wt.hit_test(plus.x + 5, plus.y + 5, 960, 600),
            HitTarget::NewTabButton
        );
        assert!(wt.handle_click(plus.x + 5, plus.y + 5, 960, 600));
        assert_eq!(wt.tabs.len(), 3);

        // Click dropdown chevron and select Ubuntu item.
        let layout2 = wt.compute_layout(960, 600);
        let dd = layout2.dropdown_btn.unwrap();
        assert!(wt.handle_click(dd.x + 5, dd.y + 5, 960, 600));
        assert!(wt.dropdown_open);
        let layout3 = wt.compute_layout(960, 600);
        let ub_item = layout3
            .dropdown_items
            .iter()
            .find(|i| i.cmd_id == IDM_NEW_TAB_UBUNTU)
            .unwrap();
        assert!(wt.handle_click(ub_item.rect.x + 10, ub_item.rect.y + 8, 960, 600));
        assert!(!wt.dropdown_open);
        assert_eq!(wt.current_tab().unwrap().active_profile(), ProfileKind::Ubuntu);

        // Hit-test dialog control when About dialog is open.
        wt.open_dialog(ActiveDialogKind::About);
        let dlayout = wt.compute_layout(960, 600);
        let drect = dlayout.dialog_rect.unwrap();
        let ok_ctrl = wt
            .active_dialog
            .as_ref()
            .unwrap()
            .tree
            .children
            .iter()
            .find(|c| c.control_id == IDOK)
            .unwrap()
            .rect;
        let hit = wt.hit_test(
            drect.x + ok_ctrl.x + 5,
            drect.y + DIALOG_TITLEBAR_HEIGHT + ok_ctrl.y + 5,
            960,
            600,
        );
        assert_eq!(hit, HitTarget::DialogControl(IDOK));
    }

    #[test]
    fn rendering_produces_distinct_backdrops_splits_and_dialogs() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        let w = 640u32;
        let h = 400u32;

        wt.settings.backdrop = BackdropMaterial::Opaque;
        let fb_opaque = wt.render_rgba32(w, h);
        assert_eq!(fb_opaque.len(), (w * h * 4) as usize);

        wt.settings.backdrop = BackdropMaterial::Acrylic;
        let fb_acrylic = wt.render_rgba32(w, h);
        assert_ne!(fb_opaque, fb_acrylic);

        wt.settings.backdrop = BackdropMaterial::Mica;
        let fb_mica = wt.render_rgba32(w, h);
        assert_ne!(fb_acrylic, fb_mica);

        wt.settings.backdrop = BackdropMaterial::MicaAlt;
        let fb_mica_alt = wt.render_rgba32(w, h);
        assert_ne!(fb_mica, fb_mica_alt);

        // Split pane rendering differs from single pane.
        wt.split_active_pane(SplitDirection::Vertical, Some(ProfileKind::Ubuntu));
        let fb_split = wt.render_rgba32(w, h);
        assert_ne!(fb_mica_alt, fb_split);

        // Active Settings dialog renders over the framebuffer.
        wt.open_dialog(ActiveDialogKind::Settings);
        let fb_dialog = wt.render_rgba32(w, h);
        assert_ne!(fb_split, fb_dialog);

        // Settings JSON view renders cleanly.
        wt.handle_command(IDM_SETTINGS_JSON);
        let fb_json = wt.render_rgba32(w, h);
        assert_eq!(fb_json.len(), (w * h * 4) as usize);
        assert_ne!(fb_split, fb_json);
    }

    #[test]
    fn accelerator_table_dispatches_commands() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        assert!(wt.handle_accel(FVIRTKEY | FCONTROL | FSHIFT, b'2' as u16));
        assert_eq!(wt.tabs.len(), 2);
        assert_eq!(wt.current_tab().unwrap().active_profile(), ProfileKind::Cmd);

        assert!(wt.handle_accel(FVIRTKEY | FALT | FSHIFT, 0xBB));
        assert_eq!(wt.current_tab().unwrap().root.pane_count(), 2);

        assert!(wt.handle_accel(FVIRTKEY, 0x7A)); // F11 fullscreen
        assert!(wt.fullscreen);
    }

    #[test]
    fn tab_close_preserves_active_tab_reopen_reorder_and_middle_click() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        wt.open_tab(ProfileKind::Cmd);
        wt.open_tab(ProfileKind::Ubuntu);
        wt.open_tab(ProfileKind::GitBash);
        // Active tab is 3 (GitBash). Closing tab 0 (PowerShell) should keep GitBash active (now index 2).
        assert_eq!(wt.active_tab, 3);
        assert!(wt.close_tab(0));
        assert_eq!(wt.tabs.len(), 3);
        assert_eq!(wt.active_tab, 2);
        assert_eq!(wt.current_tab().unwrap().active_profile(), ProfileKind::GitBash);

        // Reopen closed tab restores PowerShell at the end and focuses it.
        assert!(wt.handle_command(IDM_REOPEN_CLOSED_TAB));
        assert_eq!(wt.tabs.len(), 4);
        assert_eq!(wt.current_tab().unwrap().active_profile(), ProfileKind::PowerShell);

        // Move tab left and right.
        let before_idx = wt.active_tab;
        assert!(wt.handle_command(IDM_MOVE_TAB_LEFT));
        assert_eq!(wt.active_tab, before_idx - 1);
        assert_eq!(wt.current_tab().unwrap().active_profile(), ProfileKind::PowerShell);
        assert!(wt.handle_command(IDM_MOVE_TAB_RIGHT));
        assert_eq!(wt.active_tab, before_idx);

        // Middle-click on tab 1 closes it.
        let layout = wt.compute_layout(960, 600);
        let t1 = layout.tabs[1].tab_rect;
        assert!(wt.handle_middle_click(t1.x + 10, t1.y + 10, 960, 600));
        assert_eq!(wt.tabs.len(), 3);
    }

    #[test]
    fn tab_width_modes_equal_title_length_and_compact() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        wt.open_tab(ProfileKind::Cmd);
        wt.tabs[0].custom_title = Some("Short".to_string());
        wt.tabs[1].custom_title = Some("Very Long PowerShell Development Shell".to_string());

        wt.settings.tab_width_mode = "equal".to_string();
        let eq = wt.compute_layout(960, 600);
        assert_eq!(eq.tabs[0].tab_rect.w, eq.tabs[1].tab_rect.w);

        wt.settings.tab_width_mode = "titleLength".to_string();
        let tl = wt.compute_layout(960, 600);
        assert!(tl.tabs[1].tab_rect.w > tl.tabs[0].tab_rect.w);

        wt.settings.tab_width_mode = "compact".to_string();
        wt.active_tab = 0;
        let cmp = wt.compute_layout(960, 600);
        assert!(cmp.tabs[0].tab_rect.w > cmp.tabs[1].tab_rect.w);
    }

    #[test]
    fn profile_dropdown_alt_split_keyboard_nav_and_context_menus() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        let layout = wt.compute_layout(960, 600);
        let dd = layout.dropdown_btn.unwrap();
        assert!(wt.handle_click(dd.x + 5, dd.y + 5, 960, 600));
        assert!(wt.dropdown_open);

        // Alt+click Ubuntu in dropdown opens it in a split pane instead of a new tab.
        let layout_open = wt.compute_layout(960, 600);
        let ub_item = layout_open
            .dropdown_items
            .iter()
            .find(|i| i.cmd_id == IDM_NEW_TAB_UBUNTU)
            .unwrap();
        assert!(wt.handle_click_with_modifiers(
            ub_item.rect.x + 12,
            ub_item.rect.y + 8,
            960,
            600,
            true
        ));
        assert_eq!(wt.tabs.len(), 1);
        assert_eq!(wt.current_tab().unwrap().root.pane_count(), 2);
        assert_eq!(wt.active_pane().unwrap().profile, ProfileKind::Ubuntu);

        // Keyboard navigation in dropdown (Down -> Enter opens PowerShell tab).
        assert!(wt.handle_click(dd.x + 5, dd.y + 5, 960, 600));
        assert!(wt.handle_key_down());
        assert_eq!(wt.dropdown_selected, Some(0));
        assert!(wt.handle_enter());
        assert_eq!(wt.tabs.len(), 2);
        assert!(!wt.dropdown_open);

        // Right-click tab opens tab context menu; Escape dismisses it.
        let l2 = wt.compute_layout(960, 600);
        let t0 = l2.tabs[0].tab_rect;
        assert!(wt.handle_right_click(t0.x + 12, t0.y + 12, 960, 600));
        assert!(matches!(
            wt.context_menu.as_ref().map(|c| c.kind),
            Some(ContextMenuKind::Tab(0))
        ));
        let l3 = wt.compute_layout(960, 600);
        assert!(l3.context_menu_rect.is_some());
        let dup_item = l3
            .context_menu_items
            .iter()
            .find(|i| i.cmd_id == IDM_DUPLICATE_TAB)
            .unwrap();
        assert!(wt.handle_click(dup_item.rect.x + 10, dup_item.rect.y + 8, 960, 600));
        assert_eq!(wt.tabs.len(), 3);
        assert!(wt.context_menu.is_none());

        // Right-click pane opens pane context menu; Escape closes it.
        let l4 = wt.compute_layout(960, 600);
        let pr = l4.pane_rects[0].1;
        assert!(wt.handle_right_click(pr.x + 30, pr.y + 30, 960, 600));
        assert!(matches!(
            wt.context_menu.as_ref().map(|c| c.kind),
            Some(ContextMenuKind::Pane(_))
        ));
        assert!(wt.handle_escape());
        assert!(wt.context_menu.is_none());
    }

    #[test]
    fn split_pane_divider_drag_resize_equalize_and_swap() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        let p1 = wt.current_tab().unwrap().active_pane_id;
        let p2 = wt
            .split_active_pane(SplitDirection::Vertical, Some(ProfileKind::GitBash))
            .unwrap();

        let layout = wt.compute_layout(960, 600);
        assert_eq!(layout.pane_dividers.len(), 1);
        let div = &layout.pane_dividers[0];
        let cx = div.rect.x + div.rect.w / 2;
        let cy = div.rect.y + div.rect.h / 2;
        assert_eq!(wt.hit_test(cx, cy, 960, 600), HitTarget::PaneDivider(0));

        // Drag divider to 70% of 960px (~672px).
        assert!(wt.handle_mouse_down(cx, cy, 960, 600));
        assert!(wt.dragging_divider.is_some());
        assert!(wt.handle_mouse_move(672, cy, 960, 600));
        assert!(wt.handle_mouse_up());
        assert!(wt.dragging_divider.is_none());

        let after_drag = wt.compute_layout(960, 600);
        let w1 = after_drag.pane_rects.iter().find(|(id, _)| *id == p1).unwrap().1.w;
        let w2 = after_drag.pane_rects.iter().find(|(id, _)| *id == p2).unwrap().1.w;
        assert!(w1 > w2 + 200);

        // Equalize restores 50/50 split.
        assert!(wt.handle_command(IDM_EQUALIZE_SPLITS));
        let after_eq = wt.compute_layout(960, 600);
        let eq_w1 = after_eq.pane_rects.iter().find(|(id, _)| *id == p1).unwrap().1.w;
        let eq_w2 = after_eq.pane_rects.iter().find(|(id, _)| *id == p2).unwrap().1.w;
        assert!((eq_w1 - eq_w2).abs() <= 2);

        // Swap pane exchanges left and right positions.
        let x1_before = after_eq.pane_rects.iter().find(|(id, _)| *id == p1).unwrap().1.x;
        let x2_before = after_eq.pane_rects.iter().find(|(id, _)| *id == p2).unwrap().1.x;
        assert!(x1_before < x2_before);
        assert!(wt.handle_command(IDM_SWAP_PANE));
        let after_swap = wt.compute_layout(960, 600);
        let x1_after = after_swap.pane_rects.iter().find(|(id, _)| *id == p1).unwrap().1.x;
        let x2_after = after_swap.pane_rects.iter().find(|(id, _)| *id == p2).unwrap().1.x;
        assert!(x1_after > x2_after);
    }

    #[test]
    fn shell_history_scrollback_and_extended_commands() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        for cmd in ["echo first", "title Build Shell", "cd ..", "env", "ps", "history"] {
            for ch in cmd.chars() {
                wt.handle_key_char(ch);
            }
            wt.handle_enter();
        }
        assert_eq!(wt.current_tab().unwrap().display_title(), "Build Shell");
        assert_eq!(wt.active_pane().unwrap().cwd, r"C:\Users");
        assert!(wt
            .active_pane()
            .unwrap()
            .lines
            .iter()
            .any(|l| l.text.contains("WT_PROFILE_ID=")));
        assert!(wt
            .active_pane()
            .unwrap()
            .lines
            .iter()
            .any(|l| l.text.contains("WindowsTerminal.exe")));

        // Up/Down arrow navigates command history.
        assert!(wt.handle_key_up());
        assert_eq!(wt.active_pane().unwrap().input_buf, "history");
        assert!(wt.handle_key_up());
        assert_eq!(wt.active_pane().unwrap().input_buf, "ps");
        assert!(wt.handle_key_down());
        assert_eq!(wt.active_pane().unwrap().input_buf, "history");
        assert!(wt.handle_key_down());
        assert!(wt.active_pane().unwrap().input_buf.is_empty());

        // Scrollback adjusts scroll_offset.
        assert!(wt.handle_scroll(3));
        assert_eq!(wt.active_pane().unwrap().scroll_offset, 3);
        assert!(wt.handle_scroll(-2));
        assert_eq!(wt.active_pane().unwrap().scroll_offset, 1);
    }

    #[test]
    fn settings_dialog_edit_fields_and_command_palette_navigation() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        assert!(wt.handle_command(IDM_SETTINGS_UI));

        // Focus opacity edit field, replace "80" with "65".
        assert!(wt.handle_dialog_control_click(IDC_SETTINGS_OPACITY));
        assert!(wt.handle_backspace());
        assert!(wt.handle_backspace());
        assert!(wt.handle_key_char('6'));
        assert!(wt.handle_key_char('5'));

        // Focus font size edit field, replace "12" with "16".
        assert!(wt.handle_dialog_control_click(IDC_SETTINGS_FONT_SIZE));
        assert!(wt.handle_backspace());
        assert!(wt.handle_backspace());
        assert!(wt.handle_key_char('1'));
        assert!(wt.handle_key_char('6'));

        // Save applies both edited fields to settings.
        assert!(wt.handle_dialog_control_click(IDOK));
        assert_eq!(wt.settings.acrylic_opacity, 65);
        assert_eq!(wt.settings.font_size, 16);

        // Command palette Up/Down navigation selects different actions.
        assert!(wt.handle_command(IDM_COMMAND_PALETTE));
        assert_eq!(wt.palette_selected, 0);
        assert!(wt.handle_key_down());
        assert_eq!(wt.palette_selected, 1);
        assert!(wt.handle_key_up());
        assert_eq!(wt.palette_selected, 0);
        assert!(wt.handle_escape());
        assert!(wt.active_dialog.is_none());
    }

    #[test]
    fn acrylic_mica_hover_and_caption_rendering_differences() {
        let mut wt = WindowsTerminalWin11Recomp::new();
        let w = 640u32;
        let h = 400u32;

        // Acrylic opacity changes rendered output.
        wt.settings.backdrop = BackdropMaterial::Acrylic;
        wt.settings.acrylic_opacity = 40;
        let fb_low = wt.render_rgba32(w, h);
        wt.settings.acrylic_opacity = 90;
        let fb_high = wt.render_rgba32(w, h);
        assert_ne!(fb_low, fb_high);

        // Maximized vs unmaximized caption icon renders differently.
        let fb_norm = wt.render_rgba32(w, h);
        wt.maximized = true;
        let fb_max = wt.render_rgba32(w, h);
        assert_ne!(fb_norm, fb_max);

        // Hovering close button produces distinct highlight frame.
        let layout = wt.compute_layout(w, h);
        let close_r = layout.caption_close.unwrap();
        assert!(wt.handle_mouse_move(close_r.x + 10, close_r.y + 10, w, h));
        let fb_hover = wt.render_rgba32(w, h);
        assert_ne!(fb_max, fb_hover);

        // Open profile dropdown and context menu render distinctly.
        let dd = layout.dropdown_btn.unwrap();
        assert!(wt.handle_click(dd.x + 5, dd.y + 5, w, h));
        let fb_dd = wt.render_rgba32(w, h);
        assert_ne!(fb_hover, fb_dd);
    }

    #[test]
    fn wt_tabs_profile_dropdown_commands_history_and_host_truetype_rendering() {
        use std::cell::RefCell;

        thread_local! {
            static DRAWN_WT_CALLS: RefCell<Vec<(String, bool)>> = const { RefCell::new(Vec::new()) };
        }
        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            style: TextStyle,
            max_x: i32,
        ) {
            DRAWN_WT_CALLS.with(|v| v.borrow_mut().push((text.to_string(), style.mono)));
            if x >= 0 && y >= 0 && x < max_x && (x as usize) < stride_px {
                let idx = (y as usize) * stride_px * 4 + (x as usize) * 4;
                if idx + 3 < buf.len() {
                    buf[idx..idx + 4].copy_from_slice(&rgba);
                }
            }
        }
        fn mock_measure(text: &str, style: TextStyle) -> i32 {
            ((text.chars().count() as f32) * style.size_px * 0.6) as i32
        }

        let mut wt = WindowsTerminalWin11Recomp::new();
        let w = 960u32;
        let h = 600u32;

        // Open profile chevron dropdown and verify Windows PowerShell, Command Prompt, Azure Cloud Shell.
        let lay0 = wt.compute_layout(w, h);
        let dd = lay0.dropdown_btn.expect("profile chevron dropdown button");
        assert!(wt.handle_click(dd.x + 5, dd.y + 5, w, h));
        assert!(wt.dropdown_open);

        let lay_dd = wt.compute_layout(w, h);
        assert!(lay_dd
            .dropdown_items
            .iter()
            .any(|i| i.cmd_id == IDM_NEW_TAB_POWERSHELL
                && i.label.starts_with("Windows PowerShell")));
        assert!(lay_dd
            .dropdown_items
            .iter()
            .any(|i| i.cmd_id == IDM_NEW_TAB_CMD && i.label.starts_with("Command Prompt")));
        let azure_item = lay_dd
            .dropdown_items
            .iter()
            .find(|i| i.cmd_id == IDM_NEW_TAB_AZURE && i.label.starts_with("Azure Cloud Shell"))
            .expect("Azure Cloud Shell in profile dropdown")
            .rect;

        // Click Azure Cloud Shell to open a new tab.
        assert!(wt.handle_click(azure_item.x + 10, azure_item.y + 8, w, h));
        assert_eq!(wt.tabs.len(), 2);
        assert_eq!(
            wt.current_tab().unwrap().active_profile(),
            ProfileKind::AzureCloudShell
        );

        // Ctrl+Shift+T opens default tab, Ctrl+Shift+W closes active tab/pane.
        assert!(wt.handle_accel(FVIRTKEY | FCONTROL | FSHIFT, b'T' as u16));
        assert_eq!(wt.tabs.len(), 3);
        assert!(wt.handle_accel(FVIRTKEY | FCONTROL | FSHIFT, b'W' as u16));
        assert_eq!(wt.tabs.len(), 2);

        // Middle-click tab 1 (Azure Cloud Shell) closes it; returns to tab 0 (PowerShell).
        let lay_tabs = wt.compute_layout(w, h);
        let tab1 = lay_tabs.tabs[1].tab_rect;
        assert!(wt.handle_middle_click(tab1.x + 12, tab1.y + 12, w, h));
        assert_eq!(wt.tabs.len(), 1);
        assert_eq!(
            wt.current_tab().unwrap().active_profile(),
            ProfileKind::PowerShell
        );

        // Interactive command typing + Enter execution + Up/Down history.
        let run_cmd = |wt: &mut WindowsTerminalWin11Recomp, cmd: &str| {
            for ch in cmd.chars() {
                assert!(wt.handle_key_char(ch));
            }
            assert!(wt.handle_enter());
        };
        run_cmd(&mut wt, "whoami");
        assert!(wt
            .active_pane()
            .unwrap()
            .lines
            .iter()
            .any(|l| l.text == r"vibeos-pc\darcy reed"));
        run_cmd(&mut wt, "ver");
        assert!(wt
            .active_pane()
            .unwrap()
            .lines
            .iter()
            .any(|l| l.text.contains("Microsoft Windows")));
        run_cmd(&mut wt, "dir");
        assert!(wt
            .active_pane()
            .unwrap()
            .lines
            .iter()
            .any(|l| l.text.contains("Desktop")));
        run_cmd(&mut wt, "echo hello vibeos");
        assert!(wt
            .active_pane()
            .unwrap()
            .lines
            .iter()
            .any(|l| l.text == "hello vibeos"));
        run_cmd(&mut wt, "help");
        assert!(wt
            .active_pane()
            .unwrap()
            .lines
            .iter()
            .any(|l| l.text.contains("Built-in commands")));

        // History navigation: Up recalls previous commands, Down steps forward.
        assert!(wt.handle_key_up());
        assert_eq!(wt.active_pane().unwrap().input_buf, "help");
        assert!(wt.handle_key_up());
        assert_eq!(wt.active_pane().unwrap().input_buf, "echo hello vibeos");
        assert!(wt.handle_key_down());
        assert_eq!(wt.active_pane().unwrap().input_buf, "help");
        assert!(wt.handle_key_down());
        assert_eq!(wt.active_pane().unwrap().input_buf, "");

        // Render under installed host TrueType renderer and verify monospace draws + output text.
        DRAWN_WT_CALLS.with(|v| v.borrow_mut().clear());
        let _guard = crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        assert!(crate::ported::text_render::has_host_text_renderer());
        let fb = wt.render_rgba32(w, h);
        assert_eq!(fb.len(), (w as usize) * (h as usize) * 4);

        DRAWN_WT_CALLS.with(|v| {
            let calls = v.borrow();
            assert!(
                calls
                    .iter()
                    .any(|(t, mono)| *mono && t == r"vibeos-pc\darcy reed"),
                "Terminal must render whoami output via host TrueType monospace renderer"
            );
            assert!(
                calls
                    .iter()
                    .any(|(t, mono)| *mono && t == "hello vibeos"),
                "Terminal must render echo output via host TrueType monospace renderer"
            );
        });

        // cls clears screen buffer.
        drop(_guard);
        run_cmd(&mut wt, "cls");
        assert!(wt.active_pane().unwrap().lines.is_empty());
    }
}
