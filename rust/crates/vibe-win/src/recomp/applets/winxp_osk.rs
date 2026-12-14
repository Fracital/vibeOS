//! Reassembled Windows XP On-Screen Keyboard (`osk.exe`, 215552 bytes, x86, entry `0x1A9F1`).
//!
//! All 4 `RT_DIALOG` templates (31 child controls), the `RT_MENU` tree (`IDR_MENU`, 4 top-level
//! popups), the empty `RT_ACCELERATOR` table, and all 39 `RT_STRING` entries are embedded verbatim
//! from the authentic Windows XP PE `.rsrc` section.
//!
//! Window and dialog message dispatch follows the decompiled routines in `osk.exe`:
//! `_WinMain@16` (`0x1016A57`), `_kbMainWndProc@16` (`0x1016CE9`), `_BLDMenuCommand@16`
//! (`0x1018C32`), `_AboutDlgProc@16` (`0x1002083`), `_WarningMsgDlgProc@16` (`0x1002170`),
//! `_WarningMsgDlgDefault@16` (`0x1002015`), `_Type_ModeDlgProc@16` (`0x1013C5E`),
//! `_EnableDwellCtrls@8` (`0x100248A`), `_EnableScanCtrls@8` (`0x10024FB`), and
//! `_AdvScanDlgProc@16` (`0x101A4E2`).

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "osk.exe";
pub const PE_IMAGE_BYTES: usize = 215_552;
pub const PE_ENTRY_RVA: u32 = 0x1A9F1;
pub const PE_IMAGE_BASE: u32 = 0x0100_0000;
pub const MAIN_WINDOW_CLASS: &str = "OSKMainClass";
pub const SINGLE_INSTANCE_MUTEX: &str = "OSKRunning";

// Authentic Win32 window message constants handled by `_kbMainWndProc@16` and dialog procs.
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_HELP: u32 = 0x0053;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_INITMENUPOPUP: u32 = 0x0117;
pub const WM_USER_SCAN: u32 = 0x0401;
pub const WM_USER_UTILMAN_EXIT: u32 = 0x0402;

// Authentic `osk.exe` `WM_COMMAND` menu identifiers (`IDR_MENU`, `_BLDMenuCommand@16`).
pub const IDM_EXIT: u32 = 4005;
pub const IDM_ALWAYS_ON_TOP: u32 = 4019;
pub const IDM_ABOUT: u32 = 4027;
pub const IDM_HELP_CONTENTS: u32 = 4028;
pub const IDM_ENHANCED_KB: u32 = 40001;
pub const IDM_STANDARD_KB: u32 = 40002;
pub const IDM_CLICK_SOUND: u32 = 40003;
pub const IDM_REGULAR_LAYOUT: u32 = 40004;
pub const IDM_BLOCK_LAYOUT: u32 = 40005;
pub const IDM_TYPING_MODE: u32 = 40006;
pub const IDM_FONT: u32 = 40007;
pub const IDM_KEYS_101: u32 = 40008;
pub const IDM_KEYS_102: u32 = 40009;
pub const IDM_KEYS_106: u32 = 40010;

// Dialog resource IDs (`RT_DIALOG`).
pub const IDD_ABOUT: u32 = 148;
pub const IDD_TYPING_MODE: u32 = 184;
pub const IDD_SCANNING_OPTIONS: u32 = 185;
pub const IDD_WARNING_MSG: u32 = 266;

// Common dialog button IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// `IDD_ABOUT` (148) control IDs.
pub const IDC_ABOUT_COPYRIGHT: u32 = 1034;
pub const IDC_ABOUT_NOTICE: u32 = 1065;
pub const IDC_ABOUT_LINK: u32 = 1067;
pub const IDC_ABOUT_MADENTEC: u32 = 1087;

// `IDD_TYPING_MODE` (184) control IDs.
pub const IDC_HOVER_TO_SELECT: u32 = 14;
pub const IDC_SCAN_TO_SELECT: u32 = 15;
pub const IDC_CLICK_TO_SELECT: u32 = 1005;
pub const IDC_ADVANCED: u32 = 1040;
pub const IDC_HOVER_LABEL: u32 = 1062;
pub const IDC_SCAN_LABEL: u32 = 1063;
pub const IDC_HOVER_COMBO: u32 = 1068;
pub const IDC_SCAN_COMBO: u32 = 1069;

// `IDD_SCANNING_OPTIONS` (185) control IDs.
pub const IDC_SCAN_PORT: u32 = 1041;
pub const IDC_SCAN_KEY_CHECK: u32 = 1042;
pub const IDC_SCAN_KEY_COMBO: u32 = 1043;

// `IDD_WARNING_MSG` (266) control IDs.
pub const IDC_DONT_SHOW_AGAIN: u32 = 1058;
pub const IDC_WARNING_TEXT: u32 = 1064;
pub const IDC_WARNING_LINK: u32 = 1086;
pub const IDC_WARNING_SUBTEXT: u32 = 1087;
pub const IDC_WARNING_ICON: u32 = 32515;

// Authentic scan interval and hover dwell presets populated by `_FillAndSetCombo@24` (500..=3000 ms).
pub const TIMING_OPTIONS_MS: [u32; 6] = [500, 1000, 1500, 2000, 2500, 3000];

// Authentic virtual-key codes from `_AdvScanDlgProc@16` (`v28[0..11]`), paired with string IDs 29..=39.
pub const ADV_SCAN_KEY_VKS: [(u32, u16); 11] = [
    (29, 32),  // Space (VK_SPACE)
    (30, 13),  // Enter (VK_RETURN)
    (31, 113), // F2 (VK_F2)
    (32, 114), // F3 (VK_F3)
    (33, 115), // F4 (VK_F4)
    (34, 116), // F5 (VK_F5)
    (35, 117), // F6 (VK_F6)
    (36, 118), // F7 (VK_F7)
    (37, 119), // F8 (VK_F8)
    (38, 120), // F9 (VK_F9)
    (39, 123), // F12 (VK_F12)
];

// ---------------------------------------------------------------------------
// Exact extracted RT_DIALOG templates (`winxp-osk_winxp.rsrc.json`)
// ---------------------------------------------------------------------------

pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 231,
        y: 109,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "APP_OSK",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Microsoft On-Screen Keyboard ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 10,
        cx: 164,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Version 2.0",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 20,
        cx: 38,
        cy: 8,
    },
    RecompControlSpec {
        id: 1034,
        class_name: "STATIC",
        text: "Copyright \u{00A9} 1998-2001 Microsoft Corporation ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 30,
        cx: 239,
        cy: 8,
    },
    RecompControlSpec {
        id: 1065,
        class_name: "STATIC",
        text: "On-Screen Keyboard is intended to provide a minimum level of functionality for users with limited mobility. Users with limited mobility will need an on-screen keyboard with higher functionality for daily use.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 50,
        cx: 239,
        cy: 25,
    },
    RecompControlSpec {
        id: 1087,
        class_name: "STATIC",
        text: "On-Screen Keyboard was originally produced for Microsoft by Madentec Limited. For more information about Madentec and a list of Windows-based utilities, see the",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 78,
        cx: 207,
        cy: 25,
    },
    RecompControlSpec {
        id: 1067,
        class_name: "Link Window",
        text: "<A>Microsoft Web site</A>",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 102,
        cx: 190,
        cy: 12,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About On-Screen Keyboard",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 286,
    cy: 130,
    controls: DLG_ABOUT_CONTROLS,
};

pub const DLG_TYPING_MODE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 103,
        y: 108,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 165,
        y: 108,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1005,
        class_name: "BUTTON",
        text: "Clic&k to select",
        style: 0x5003_0009,
        ex_style: 0x0000_0000,
        x: 16,
        y: 8,
        cx: 84,
        cy: 10,
    },
    RecompControlSpec {
        id: 14,
        class_name: "BUTTON",
        text: "&Hover to select",
        style: 0x5001_0009,
        ex_style: 0x0000_0020,
        x: 16,
        y: 25,
        cx: 63,
        cy: 10,
    },
    RecompControlSpec {
        id: 15,
        class_name: "BUTTON",
        text: "&Joystick or key to select ",
        style: 0x5001_0009,
        ex_style: 0x0000_0020,
        x: 16,
        y: 63,
        cx: 90,
        cy: 10,
    },
    RecompControlSpec {
        id: 1063,
        class_name: "STATIC",
        text: "Scan interval:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 16,
        y: 78,
        cx: 46,
        cy: 8,
    },
    RecompControlSpec {
        id: 1069,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0002,
        ex_style: 0x0000_0000,
        x: 67,
        y: 76,
        cx: 77,
        cy: 53,
    },
    RecompControlSpec {
        id: 1062,
        class_name: "STATIC",
        text: "Minimum time to hover:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 16,
        y: 40,
        cx: 78,
        cy: 8,
    },
    RecompControlSpec {
        id: 1068,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0002,
        ex_style: 0x0000_0000,
        x: 95,
        y: 38,
        cx: 77,
        cy: 53,
    },
    RecompControlSpec {
        id: 1040,
        class_name: "BUTTON",
        text: "&Advanced...",
        style: 0x5801_0000,
        ex_style: 0x0000_0000,
        x: 159,
        y: 76,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 0xFFFF_FFFF,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 25,
        cx: 207,
        cy: 32,
    },
    RecompControlSpec {
        id: 0xFFFF_FFFF,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 63,
        cx: 207,
        cy: 32,
    },
];

pub const DLG_TYPING_MODE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TYPING_MODE,
    title: "Typing Mode",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 223,
    cy: 129,
    controls: DLG_TYPING_MODE_CONTROLS,
};

pub const DLG_SCANNING_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 88,
        y: 54,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 142,
        y: 54,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1042,
        class_name: "BUTTON",
        text: "&Keyboard key",
        style: 0x5001_2403,
        ex_style: 0x0000_0000,
        x: 7,
        y: 22,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: 1043,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0043,
        ex_style: 0x0000_0000,
        x: 83,
        y: 21,
        cx: 55,
        cy: 91,
    },
    RecompControlSpec {
        id: 1041,
        class_name: "BUTTON",
        text: "&Serial, parallel, or game port",
        style: 0x5001_2403,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 185,
        cy: 10,
    },
];

pub const DLG_SCANNING_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SCANNING_OPTIONS,
    title: "Scanning Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_20D0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 199,
    cy: 75,
    controls: DLG_SCANNING_OPTIONS_CONTROLS,
};

pub const DLG_WARNING_MSG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 192,
        y: 76,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1064,
        class_name: "STATIC",
        text: "On-Screen Keyboard provides a minimum level of functionality for mobility-impaired users. Mobility-impaired users will need a utility program with higher functionality for daily use.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 36,
        y: 9,
        cx: 207,
        cy: 34,
    },
    RecompControlSpec {
        id: 32515,
        class_name: "STATIC",
        text: "APP_OSK",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 8,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 1086,
        class_name: "Link Window",
        text: "<A HREF=\"http://www.microsoft.com/isapi/redir.dll?prd=accessibility&ar=enable\" TITLE=\"http://www.microsoft.com/\" TARGET=\"_new\">Microsoft Web site</A>",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 36,
        y: 53,
        cx: 207,
        cy: 12,
    },
    RecompControlSpec {
        id: 1087,
        class_name: "STATIC",
        text: "For a list of Windows-based accessibility utilities, see the",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 36,
        y: 43,
        cx: 207,
        cy: 9,
    },
    RecompControlSpec {
        id: 1058,
        class_name: "BUTTON",
        text: "&Do not show this message again",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 36,
        y: 78,
        cx: 148,
        cy: 13,
    },
];

pub const DLG_WARNING_MSG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WARNING_MSG,
    title: "On-Screen Keyboard",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 250,
    cy: 97,
    controls: DLG_WARNING_MSG_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_ABOUT,
    &DLG_TYPING_MODE,
    &DLG_SCANNING_OPTIONS,
    &DLG_WARNING_MSG,
];

// ---------------------------------------------------------------------------
// Exact extracted RT_MENU tree (`IDR_MENU`)
// ---------------------------------------------------------------------------

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[RecompMenuItem {
    id: IDM_EXIT,
    flags: 128,
    text: "E&xit",
    children: &[],
}];

pub const MENU_KEYBOARD_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_ENHANCED_KB,
        flags: 0,
        text: "&Enhanced Keyboard",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_STANDARD_KB,
        flags: 0,
        text: "&Standard Keyboard",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REGULAR_LAYOUT,
        flags: 0,
        text: "&Regular Layout",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_BLOCK_LAYOUT,
        flags: 0,
        text: "&Block Layout",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_KEYS_101,
        flags: 0,
        text: "10&1 keys",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_KEYS_102,
        flags: 0,
        text: "10&2 keys",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_KEYS_106,
        flags: 128,
        text: "10&6 keys",
        children: &[],
    },
];

pub const MENU_SETTINGS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_ALWAYS_ON_TOP,
        flags: 0,
        text: "&Always on Top",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLICK_SOUND,
        flags: 0,
        text: "&Use Click Sound",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TYPING_MODE,
        flags: 0,
        text: "&Typing Mode ...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FONT,
        flags: 128,
        text: "&Font ...",
        children: &[],
    },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_HELP_CONTENTS,
        flags: 0,
        text: "&Contents",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ABOUT,
        flags: 128,
        text: "&About On-Screen Keyboard...",
        children: &[],
    },
];

pub const MENU_IDR_MENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 16,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: 16,
        text: "&Keyboard",
        children: MENU_KEYBOARD_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: 16,
        text: "&Settings",
        children: MENU_SETTINGS_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: 144,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub const ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[("IDR_MENU", MENU_IDR_MENU)];

// ---------------------------------------------------------------------------
// Exact extracted RT_ACCELERATOR table (empty in `osk.exe`)
// ---------------------------------------------------------------------------

pub const ACCELERATORS: &[RecompAccel] = &[];

// ---------------------------------------------------------------------------
// Exact extracted RT_STRING table (39 strings)
// ---------------------------------------------------------------------------

pub const STRINGS: &[(u32, &str)] = &[
    (1, "On-Screen Keyboard"),
    (4, "Cannot create dialog"),
    (5, "Registry damaged."),
    (6, "Registry access error"),
    (7, "Memory limited."),
    (8, "Security failure."),
    (9, "Cannot register keyboard class."),
    (
        11,
        "Cannot switch to the language. You can switch manually by the indicator in the taskbar.",
    ),
    (12, "Cannot create Keyboard Window."),
    (13, "Error in create key."),
    (14, "Cannot load icon."),
    (16, "mailto:sales@madenta.com"),
    (17, "Cannot open switch port. Scanning will not be available."),
    (
        18,
        "The setting in registry is damaged.\nPlease reinstall On-Screen Keyboard.",
    ),
    (19, "Cannot install mouse hook."),
    (20, "Cannot install journal hook."),
    (21, "About box"),
    (22, "Credits box"),
    (23, "Thank you"),
    (24, "Cannot uninstall mouse hook."),
    (25, "Cannot uninstall journal hook."),
    (26, "&Add to Utility Manager"),
    (27, "&Remove from Utility Manager"),
    (28, "Warning message"),
    (29, "Space"),
    (30, "Enter"),
    (31, "F2"),
    (32, "F3"),
    (33, "F4"),
    (34, "F5"),
    (35, "F6"),
    (36, "F7"),
    (37, "F8"),
    (38, "F9"),
    (39, "F12"),
    (40, "http://go.microsoft.com/fwlink/?LinkId=806"),
    (41, "On-Screen Keyboard does not work in remote sessions."),
    (
        42,
        "Set focus to the application window into which you want to type.",
    ),
    (43, "seconds"),
];

/// Looks up an authentic `RT_STRING` resource by ID (`LoadStringW`).
pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS
        .iter()
        .find_map(|(sid, s)| (*sid == id).then_some(*s))
}

/// Looks up a dialog template by resource ID.
pub fn find_dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Reassembled `osk.exe` state and message dispatch
// ---------------------------------------------------------------------------

/// Active keyboard layout variant (`kbPref[9]` and `kbPref[124]`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyboardVariant {
    Actual101,
    Block101,
    European102,
    Japanese106,
}

/// Active typing mode (`PrefDwellinkey` / `PrefScanning`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TypingMode {
    Click,
    Hover,
    Scan,
}

/// Menu item check and enable state computed by `_kbMainWndProc@16` on `WM_INITMENUPOPUP` (279).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OskMenuState {
    pub always_on_top_checked: bool,
    pub click_sound_checked: bool,
    pub kb_size_radio: u32,
    pub layout_radio: u32,
    pub key_count_radio: u32,
    pub keys_102_106_enabled: bool,
    pub regular_block_enabled: bool,
    pub about_enabled: bool,
    pub help_contents_enabled: bool,
}

/// Pending state edited inside `IDD_TYPING_MODE` (`_Type_ModeDlgProc@16`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TypingModeDraft {
    pub dwell_sel: bool,
    pub scan_sel: bool,
    pub dwell_time_ms: u32,
    pub scan_time_ms: u32,
}

/// Pending state edited inside `IDD_SCANNING_OPTIONS` (`_AdvScanDlgProc@16`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AdvScanDraft {
    pub use_port: bool,
    pub use_key: bool,
    pub scan_key_vk: u16,
}

/// Reassembled Windows XP `osk.exe` runtime state.
#[derive(Clone, Debug)]
pub struct WinXpOskRecomp {
    pub root_hwnd: u32,
    pub title: String,
    pub window_rect: PxRect,
    pub small_kb: bool,
    pub actual_layout: bool,
    pub kb_layout: u32,
    pub variant: KeyboardVariant,
    pub always_on_top: bool,
    pub use_click_sound: bool,
    pub hilite_key: bool,
    pub dwell_enabled: bool,
    pub dwell_time_ms: u32,
    pub scanning_enabled: bool,
    pub scan_time_ms: u32,
    pub scan_use_port: bool,
    pub scan_use_key: bool,
    pub scan_key_vk: u16,
    pub show_warning_again: bool,
    pub run_secure: bool,
    pub started_by_utilman: bool,
    pub exit_requested: bool,
    pub settings_saved: bool,
    pub font_dialog_requested: bool,
    pub help_opened: bool,
    pub last_launched_url: Option<String>,
    pub last_command: Option<u32>,
    pub active_dialog: Option<RecompDialogTree>,
    pub child_dialog: Option<RecompDialogTree>,
    pub typing_draft: Option<TypingModeDraft>,
    pub adv_scan_draft: Option<AdvScanDraft>,
    next_dialog_hwnd: u32,
}

impl Default for WinXpOskRecomp {
    fn default() -> Self {
        Self::new(0x0001_0000)
    }
}

impl WinXpOskRecomp {
    /// Initializes `osk.exe` state matching `_WinMain@16` and `_GetPreferences@0`.
    pub fn new(root_hwnd: u32) -> Self {
        Self {
            root_hwnd,
            title: load_string(1).unwrap_or("On-Screen Keyboard").to_string(),
            window_rect: PxRect {
                x: 5,
                y: 480,
                w: 808,
                h: 248,
            },
            small_kb: false,
            actual_layout: true,
            kb_layout: 101,
            variant: KeyboardVariant::Actual101,
            always_on_top: true,
            use_click_sound: false,
            hilite_key: true,
            dwell_enabled: false,
            dwell_time_ms: 1000,
            scanning_enabled: false,
            scan_time_ms: 1000,
            scan_use_port: false,
            scan_use_key: true,
            scan_key_vk: 32, // VK_SPACE
            show_warning_again: true,
            run_secure: false,
            started_by_utilman: false,
            exit_requested: false,
            settings_saved: false,
            font_dialog_requested: false,
            help_opened: false,
            last_launched_url: None,
            last_command: None,
            active_dialog: None,
            child_dialog: None,
            typing_draft: None,
            adv_scan_draft: None,
            next_dialog_hwnd: root_hwnd + 0x1000,
        }
    }

    /// Runs `_WinMain@16` startup warning logic: opens `IDD_WARNING_MSG` when
    /// `g_fShowWarningAgain != 0 && OSKRunSecure() == 0`.
    pub fn startup(&mut self, cmd_line: &str) {
        self.started_by_utilman = cmd_line.trim().eq_ignore_ascii_case("/UM");
        if self.show_warning_again && !self.run_secure {
            let _ = self.open_dialog(IDD_WARNING_MSG);
        }
    }

    /// Returns the active typing mode derived from `dwell_enabled` and `scanning_enabled`.
    pub fn typing_mode(&self) -> TypingMode {
        if self.dwell_enabled {
            TypingMode::Hover
        } else if self.scanning_enabled {
            TypingMode::Scan
        } else {
            TypingMode::Click
        }
    }

    /// Instantiates a dialog by resource ID in exact PE `DLGTEMPLATE` HWND order and runs
    /// its `WM_INITDIALOG` handler.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = find_dialog_spec(res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(0x0100);
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);

        match res_id {
            IDD_ABOUT => {
                // `_AboutDlgProc@16` WM_INITDIALOG: enable IDC_ABOUT_LINK iff !OSKRunSecure().
                set_ctrl_enabled(&mut tree, IDC_ABOUT_LINK, !self.run_secure);
            }
            IDD_WARNING_MSG => {
                // `_WarningMsgDlgProc@16` WM_INITDIALOG: enable IDC_WARNING_LINK iff !OSKRunSecure().
                set_ctrl_enabled(&mut tree, IDC_WARNING_LINK, !self.run_secure);
                set_ctrl_checked(&mut tree, IDC_DONT_SHOW_AGAIN, !self.show_warning_again);
            }
            IDD_TYPING_MODE => {
                // `_Type_ModeDlgProc@16` WM_INITDIALOG.
                let draft = TypingModeDraft {
                    dwell_sel: self.dwell_enabled,
                    scan_sel: self.scanning_enabled,
                    dwell_time_ms: self.dwell_time_ms,
                    scan_time_ms: self.scan_time_ms,
                };
                self.typing_draft = Some(draft);
                sync_typing_mode_dialog(&mut tree, draft);
            }
            IDD_SCANNING_OPTIONS => {
                // `_AdvScanDlgProc@16` WM_INITDIALOG.
                let draft = AdvScanDraft {
                    use_port: self.scan_use_port,
                    use_key: self.scan_use_key,
                    scan_key_vk: self.scan_key_vk,
                };
                self.adv_scan_draft = Some(draft);
                sync_adv_scan_dialog(&mut tree, draft);
            }
            _ => {}
        }

        if res_id == IDD_SCANNING_OPTIONS
            && self
                .active_dialog
                .as_ref()
                .is_some_and(|d| d.dialog_res_id == IDD_TYPING_MODE)
        {
            self.child_dialog = Some(tree);
            return self.child_dialog.as_ref();
        }

        self.child_dialog = None;
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.child_dialog.as_ref().or(self.active_dialog.as_ref())
    }

    /// Computes authentic `WM_INITMENUPOPUP` (279) menu check/radio/enable flags from
    /// `_kbMainWndProc@16`.
    pub fn init_menu_popup(&self) -> OskMenuState {
        let kb_size_radio = if self.small_kb {
            IDM_STANDARD_KB
        } else {
            IDM_ENHANCED_KB
        };
        let layout_radio = if self.actual_layout {
            IDM_REGULAR_LAYOUT
        } else {
            IDM_BLOCK_LAYOUT
        };
        let (key_count_radio, regular_block_enabled) = match self.kb_layout {
            101 => (IDM_KEYS_101, true),
            102 => (IDM_KEYS_102, false),
            106 => (IDM_KEYS_106, false),
            _ => (IDM_KEYS_101, true),
        };
        OskMenuState {
            always_on_top_checked: self.always_on_top,
            click_sound_checked: self.use_click_sound,
            kb_size_radio,
            layout_radio,
            key_count_radio,
            keys_102_106_enabled: self.actual_layout,
            regular_block_enabled,
            about_enabled: !self.run_secure,
            help_contents_enabled: !self.run_secure,
        }
    }

    /// Dispatches a top-level window message matching `_kbMainWndProc@16`.
    pub fn wnd_proc(&mut self, msg: u32, wparam: u32, _lparam: u32) -> bool {
        match msg {
            WM_COMMAND => self.wm_command(wparam & 0xFFFF),
            WM_CLOSE => self.bld_exit_application(),
            WM_HELP => {
                if !self.run_secure {
                    self.help_opened = true;
                }
                true
            }
            WM_USER_SCAN => true,
            WM_USER_UTILMAN_EXIT => {
                if self.started_by_utilman {
                    self.bld_exit_application();
                }
                true
            }
            _ => false,
        }
    }

    /// Implements `_BLDExitApplication@4` (`0x10189BA`): saves user settings and posts exit.
    pub fn bld_exit_application(&mut self) -> bool {
        self.settings_saved = true;
        self.exit_requested = true;
        true
    }

    /// Dispatches an authentic `osk.exe` `WM_COMMAND` identifier (`_BLDMenuCommand@16`).
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        match cmd_id {
            IDM_EXIT => self.bld_exit_application(),
            IDM_ALWAYS_ON_TOP => {
                self.always_on_top = !self.always_on_top;
                true
            }
            IDM_ABOUT => {
                let already_open = self
                    .active_dialog
                    .as_ref()
                    .is_some_and(|d| d.dialog_res_id == IDD_ABOUT);
                if !already_open {
                    let _ = self.open_dialog(IDD_ABOUT);
                }
                true
            }
            IDM_HELP_CONTENTS => {
                if !self.run_secure {
                    self.help_opened = true;
                }
                true
            }
            IDM_ENHANCED_KB => {
                if self.small_kb {
                    self.small_kb = false;
                    self.window_rect.w = (self.window_rect.w * 3) / 2;
                }
                true
            }
            IDM_STANDARD_KB => {
                if !self.small_kb {
                    self.small_kb = true;
                    self.window_rect.w = (self.window_rect.w * 2) / 3;
                }
                true
            }
            IDM_CLICK_SOUND => {
                self.use_click_sound = !self.use_click_sound;
                true
            }
            IDM_REGULAR_LAYOUT => {
                self.actual_layout = true;
                self.kb_layout = 101;
                self.variant = KeyboardVariant::Actual101;
                true
            }
            IDM_BLOCK_LAYOUT => {
                self.actual_layout = false;
                self.kb_layout = 101;
                self.variant = KeyboardVariant::Block101;
                true
            }
            IDM_TYPING_MODE => {
                let already_open = self
                    .active_dialog
                    .as_ref()
                    .is_some_and(|d| d.dialog_res_id == IDD_TYPING_MODE);
                if !already_open {
                    let _ = self.open_dialog(IDD_TYPING_MODE);
                }
                true
            }
            IDM_FONT => {
                if self.run_secure {
                    return false;
                }
                self.font_dialog_requested = true;
                true
            }
            IDM_KEYS_101 => {
                self.kb_layout = 101;
                self.variant = if self.actual_layout {
                    KeyboardVariant::Actual101
                } else {
                    KeyboardVariant::Block101
                };
                true
            }
            IDM_KEYS_102 => {
                self.kb_layout = 102;
                self.variant = KeyboardVariant::European102;
                true
            }
            IDM_KEYS_106 => {
                self.kb_layout = 106;
                self.variant = KeyboardVariant::Japanese106;
                true
            }
            _ => false,
        }
    }

    /// Dispatches a `WM_COMMAND` (control click or selection) to the currently active dialog.
    pub fn dialog_command(&mut self, control_id: u32, param: u32) -> bool {
        if let Some(child_res_id) = self.child_dialog.as_ref().map(|d| d.dialog_res_id) {
            if child_res_id == IDD_SCANNING_OPTIONS {
                return self.adv_scan_dlg_command(control_id, param);
            }
        }

        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };

        match res_id {
            IDD_ABOUT => self.about_dlg_command(control_id),
            IDD_WARNING_MSG => self.warning_dlg_command(control_id),
            IDD_TYPING_MODE => self.typing_mode_dlg_command(control_id, param),
            IDD_SCANNING_OPTIONS => self.adv_scan_dlg_command(control_id, param),
            _ => false,
        }
    }

    fn about_dlg_command(&mut self, control_id: u32) -> bool {
        match control_id {
            IDOK | IDCANCEL => {
                self.active_dialog = None;
                true
            }
            IDC_ABOUT_LINK => {
                if !self.run_secure {
                    self.last_launched_url = load_string(40).map(str::to_string);
                }
                true
            }
            _ => false,
        }
    }

    fn warning_dlg_command(&mut self, control_id: u32) -> bool {
        match control_id {
            IDC_DONT_SHOW_AGAIN => {
                if let Some(dlg) = self.active_dialog.as_mut() {
                    let cur = get_ctrl_checked(dlg, IDC_DONT_SHOW_AGAIN);
                    set_ctrl_checked(dlg, IDC_DONT_SHOW_AGAIN, !cur);
                }
                true
            }
            IDC_WARNING_LINK => {
                if !self.run_secure {
                    self.last_launched_url = load_string(40).map(str::to_string);
                }
                true
            }
            IDOK => {
                if let Some(dlg) = self.active_dialog.as_ref() {
                    let checked = get_ctrl_checked(dlg, IDC_DONT_SHOW_AGAIN);
                    self.show_warning_again = !checked;
                }
                self.active_dialog = None;
                true
            }
            IDCANCEL => {
                self.active_dialog = None;
                true
            }
            _ => false,
        }
    }

    fn typing_mode_dlg_command(&mut self, control_id: u32, param: u32) -> bool {
        let Some(mut draft) = self.typing_draft else {
            return false;
        };

        match control_id {
            IDC_CLICK_TO_SELECT => {
                draft.dwell_sel = false;
                draft.scan_sel = false;
                self.typing_draft = Some(draft);
                if let Some(dlg) = self.active_dialog.as_mut() {
                    sync_typing_mode_dialog(dlg, draft);
                }
                true
            }
            IDC_HOVER_TO_SELECT => {
                draft.dwell_sel = !draft.dwell_sel;
                if draft.dwell_sel {
                    draft.scan_sel = false;
                }
                self.typing_draft = Some(draft);
                if let Some(dlg) = self.active_dialog.as_mut() {
                    sync_typing_mode_dialog(dlg, draft);
                }
                true
            }
            IDC_SCAN_TO_SELECT => {
                draft.scan_sel = !draft.scan_sel;
                if draft.scan_sel {
                    draft.dwell_sel = false;
                }
                self.typing_draft = Some(draft);
                if let Some(dlg) = self.active_dialog.as_mut() {
                    sync_typing_mode_dialog(dlg, draft);
                }
                true
            }
            IDC_HOVER_COMBO => {
                let idx = (param as usize).min(TIMING_OPTIONS_MS.len() - 1);
                draft.dwell_time_ms = TIMING_OPTIONS_MS[idx];
                self.typing_draft = Some(draft);
                if let Some(dlg) = self.active_dialog.as_mut() {
                    sync_typing_mode_dialog(dlg, draft);
                }
                true
            }
            IDC_SCAN_COMBO => {
                let idx = (param as usize).min(TIMING_OPTIONS_MS.len() - 1);
                draft.scan_time_ms = TIMING_OPTIONS_MS[idx];
                self.typing_draft = Some(draft);
                if let Some(dlg) = self.active_dialog.as_mut() {
                    sync_typing_mode_dialog(dlg, draft);
                }
                true
            }
            IDC_ADVANCED => {
                let _ = self.open_dialog(IDD_SCANNING_OPTIONS);
                true
            }
            IDOK => {
                self.dwell_enabled = draft.dwell_sel;
                self.scanning_enabled = draft.scan_sel;
                if draft.dwell_sel {
                    self.dwell_time_ms = draft.dwell_time_ms;
                }
                if draft.scan_sel {
                    self.scan_time_ms = draft.scan_time_ms;
                    self.hilite_key = false;
                } else {
                    self.hilite_key = true;
                }
                self.typing_draft = None;
                self.child_dialog = None;
                self.active_dialog = None;
                true
            }
            IDCANCEL => {
                self.typing_draft = None;
                self.child_dialog = None;
                self.active_dialog = None;
                true
            }
            _ => false,
        }
    }

    fn adv_scan_dlg_command(&mut self, control_id: u32, param: u32) -> bool {
        let Some(mut draft) = self.adv_scan_draft else {
            return false;
        };

        let is_child = self.child_dialog.is_some();

        match control_id {
            IDC_SCAN_PORT => {
                draft.use_port = !draft.use_port;
                self.adv_scan_draft = Some(draft);
                if let Some(dlg) = self.adv_scan_tree_mut(is_child) {
                    sync_adv_scan_dialog(dlg, draft);
                }
                true
            }
            IDC_SCAN_KEY_CHECK => {
                draft.use_key = !draft.use_key;
                self.adv_scan_draft = Some(draft);
                if let Some(dlg) = self.adv_scan_tree_mut(is_child) {
                    sync_adv_scan_dialog(dlg, draft);
                }
                true
            }
            IDC_SCAN_KEY_COMBO => {
                let idx = (param as usize).min(ADV_SCAN_KEY_VKS.len() - 1);
                draft.scan_key_vk = ADV_SCAN_KEY_VKS[idx].1;
                self.adv_scan_draft = Some(draft);
                if let Some(dlg) = self.adv_scan_tree_mut(is_child) {
                    sync_adv_scan_dialog(dlg, draft);
                }
                true
            }
            IDOK => {
                self.scan_use_port = draft.use_port;
                self.scan_use_key = draft.use_key;
                self.scan_key_vk = draft.scan_key_vk;
                self.adv_scan_draft = None;
                if is_child {
                    self.child_dialog = None;
                } else {
                    self.active_dialog = None;
                }
                true
            }
            IDCANCEL => {
                self.adv_scan_draft = None;
                if is_child {
                    self.child_dialog = None;
                } else {
                    self.active_dialog = None;
                }
                true
            }
            _ => false,
        }
    }

    fn adv_scan_tree_mut(&mut self, is_child: bool) -> Option<&mut RecompDialogTree> {
        if is_child {
            self.child_dialog.as_mut()
        } else {
            self.active_dialog.as_mut()
        }
    }

    /// Renders the active dialog (or an empty Win32 client surface) to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = self.active_dialog() {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        let tree = RecompDialogTree {
            dialog_res_id: 0,
            root_hwnd: self.root_hwnd,
            title: self.title.clone(),
            client_size: PxRect {
                x: 0,
                y: 0,
                w: width as i32,
                h: height as i32,
            },
            base_units: DialogBaseUnits::MS_SHELL_DLG_8,
            children: Vec::new(),
        };
        tree.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF])
    }
}

fn format_seconds_label(ms: u32) -> String {
    let unit = load_string(43).unwrap_or("seconds");
    format!("{:.2} {unit}", (ms as f64) / 1000.0)
}

fn scan_key_label(vk: u16) -> &'static str {
    for &(str_id, code) in &ADV_SCAN_KEY_VKS {
        if code == vk {
            if let Some(s) = load_string(str_id) {
                return s;
            }
        }
    }
    load_string(29).unwrap_or("Space")
}

fn set_ctrl_enabled(tree: &mut RecompDialogTree, control_id: u32, enabled: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.enabled = enabled;
    }
}

fn set_ctrl_checked(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = checked;
    }
}

fn get_ctrl_checked(tree: &RecompDialogTree, control_id: u32) -> bool {
    tree.children
        .iter()
        .find(|c| c.control_id == control_id)
        .is_some_and(|c| c.checked)
}

/// Applies `_EnableDwellCtrls@8` and `_EnableScanCtrls@8` state to `IDD_TYPING_MODE`.
fn sync_typing_mode_dialog(tree: &mut RecompDialogTree, draft: TypingModeDraft) {
    let click_checked = !draft.dwell_sel && !draft.scan_sel;
    set_ctrl_checked(tree, IDC_CLICK_TO_SELECT, click_checked);

    // `_EnableDwellCtrls@8` (0x100248A)
    set_ctrl_checked(tree, IDC_HOVER_TO_SELECT, draft.dwell_sel);
    set_ctrl_enabled(tree, IDC_HOVER_LABEL, draft.dwell_sel);
    set_ctrl_enabled(tree, IDC_HOVER_COMBO, draft.dwell_sel);
    if draft.dwell_sel {
        tree.set_dlg_item_text(IDC_HOVER_COMBO, format_seconds_label(draft.dwell_time_ms));
    } else {
        tree.set_dlg_item_text(IDC_HOVER_COMBO, "");
    }

    // `_EnableScanCtrls@8` (0x10024FB)
    set_ctrl_checked(tree, IDC_SCAN_TO_SELECT, draft.scan_sel);
    set_ctrl_enabled(tree, IDC_SCAN_LABEL, draft.scan_sel);
    set_ctrl_enabled(tree, IDC_SCAN_COMBO, draft.scan_sel);
    set_ctrl_enabled(tree, IDC_ADVANCED, draft.scan_sel);
    if draft.scan_sel {
        tree.set_dlg_item_text(IDC_SCAN_COMBO, format_seconds_label(draft.scan_time_ms));
    } else {
        tree.set_dlg_item_text(IDC_SCAN_COMBO, "");
    }
}

/// Applies `_AdvScanDlgProc@16` state to `IDD_SCANNING_OPTIONS`.
fn sync_adv_scan_dialog(tree: &mut RecompDialogTree, draft: AdvScanDraft) {
    set_ctrl_checked(tree, IDC_SCAN_PORT, draft.use_port);
    set_ctrl_checked(tree, IDC_SCAN_KEY_CHECK, draft.use_key);
    set_ctrl_enabled(tree, IDC_SCAN_KEY_COMBO, draft.use_key);
    tree.set_dlg_item_text(IDC_SCAN_KEY_COMBO, scan_key_label(draft.scan_key_vk));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_osk_exe() {
        assert_eq!(ALL_DIALOGS.len(), 4);
        assert_eq!(DLG_ABOUT.controls.len(), 8);
        assert_eq!(DLG_TYPING_MODE.controls.len(), 12);
        assert_eq!(DLG_SCANNING_OPTIONS.controls.len(), 5);
        assert_eq!(DLG_WARNING_MSG.controls.len(), 6);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 31);

        assert_eq!(ALL_MENUS.len(), 1);
        assert_eq!(MENU_IDR_MENU.len(), 4);
        assert_eq!(MENU_IDR_MENU[0].text, "&File");
        assert_eq!(MENU_IDR_MENU[0].children.len(), 1);
        assert_eq!(MENU_IDR_MENU[1].text, "&Keyboard");
        assert_eq!(MENU_IDR_MENU[1].children.len(), 9);
        assert_eq!(MENU_IDR_MENU[2].text, "&Settings");
        assert_eq!(MENU_IDR_MENU[2].children.len(), 7);
        assert_eq!(MENU_IDR_MENU[3].text, "&Help");
        assert_eq!(MENU_IDR_MENU[3].children.len(), 3);

        assert_eq!(ACCELERATORS.len(), 0);
        assert_eq!(STRINGS.len(), 39);
        assert_eq!(load_string(1), Some("On-Screen Keyboard"));
        assert_eq!(
            load_string(40),
            Some("http://go.microsoft.com/fwlink/?LinkId=806")
        );
        assert_eq!(load_string(43), Some("seconds"));
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut osk = WinXpOskRecomp::default();

        for spec in ALL_DIALOGS {
            let tree = osk.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.title, spec.title);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(hwnd.style, ctrl.style);
                assert_eq!(hwnd.ex_style, ctrl.ex_style);
                assert_eq!(
                    hwnd.rect,
                    DialogBaseUnits::MS_SHELL_DLG_8.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy)
                );
            }
        }
    }

    #[test]
    fn wm_command_keyboard_layout_and_settings_dispatch() {
        let mut osk = WinXpOskRecomp::default();
        let initial_w = osk.window_rect.w;

        // Standard vs Enhanced keyboard width scaling (2/3 and 3/2).
        assert!(osk.wm_command(IDM_STANDARD_KB));
        assert!(osk.small_kb);
        assert_eq!(osk.window_rect.w, (initial_w * 2) / 3);
        assert!(osk.wm_command(IDM_ENHANCED_KB));
        assert!(!osk.small_kb);

        // Block vs Regular layout and 101/102/106 key layouts.
        assert!(osk.wm_command(IDM_BLOCK_LAYOUT));
        assert!(!osk.actual_layout);
        assert_eq!(osk.variant, KeyboardVariant::Block101);
        let menu = osk.init_menu_popup();
        assert_eq!(menu.layout_radio, IDM_BLOCK_LAYOUT);
        assert!(!menu.keys_102_106_enabled);
        assert!(menu.regular_block_enabled);

        assert!(osk.wm_command(IDM_REGULAR_LAYOUT));
        assert!(osk.actual_layout);
        assert_eq!(osk.variant, KeyboardVariant::Actual101);

        assert!(osk.wm_command(IDM_KEYS_102));
        assert_eq!(osk.kb_layout, 102);
        assert_eq!(osk.variant, KeyboardVariant::European102);
        assert!(!osk.init_menu_popup().regular_block_enabled);

        assert!(osk.wm_command(IDM_KEYS_106));
        assert_eq!(osk.kb_layout, 106);
        assert_eq!(osk.variant, KeyboardVariant::Japanese106);

        assert!(osk.wm_command(IDM_KEYS_101));
        assert_eq!(osk.kb_layout, 101);
        assert_eq!(osk.variant, KeyboardVariant::Actual101);

        // Settings toggles and secure-mode restrictions.
        assert!(osk.always_on_top);
        assert!(osk.wm_command(IDM_ALWAYS_ON_TOP));
        assert!(!osk.always_on_top);
        assert!(!osk.use_click_sound);
        assert!(osk.wm_command(IDM_CLICK_SOUND));
        assert!(osk.use_click_sound);

        assert!(osk.wm_command(IDM_FONT));
        assert!(osk.font_dialog_requested);
        assert!(osk.wm_command(IDM_HELP_CONTENTS));
        assert!(osk.help_opened);

        osk.run_secure = true;
        assert!(!osk.wm_command(IDM_FONT));
        let secure_menu = osk.init_menu_popup();
        assert!(!secure_menu.about_enabled);
        assert!(!secure_menu.help_contents_enabled);

        // Exit command saves settings and marks exit_requested.
        assert!(osk.wm_command(IDM_EXIT));
        assert!(osk.settings_saved);
        assert!(osk.exit_requested);
    }

    #[test]
    fn typing_mode_and_advanced_scanning_dialogs_commit_preferences() {
        let mut osk = WinXpOskRecomp::default();
        assert_eq!(osk.typing_mode(), TypingMode::Click);

        // Open Typing Mode via WM_COMMAND (IDM_TYPING_MODE = 40006).
        assert!(osk.wm_command(IDM_TYPING_MODE));
        assert_eq!(osk.active_dialog().unwrap().dialog_res_id, IDD_TYPING_MODE);

        // Switch to Scanning mode (IDC_SCAN_TO_SELECT = 15), set scan interval index 3 (2000 ms).
        assert!(osk.dialog_command(IDC_SCAN_TO_SELECT, 0));
        assert!(osk.dialog_command(IDC_SCAN_COMBO, 3));
        {
            let dlg = osk.active_dialog().unwrap();
            assert!(dlg
                .children
                .iter()
                .find(|c| c.control_id == IDC_ADVANCED)
                .unwrap()
                .enabled);
            assert_eq!(dlg.get_dlg_item_text(IDC_SCAN_COMBO), Some("2.00 seconds"));
        }

        // Open child Scanning Options dialog (IDC_ADVANCED = 1040 -> IDD_SCANNING_OPTIONS = 185).
        assert!(osk.dialog_command(IDC_ADVANCED, 0));
        assert_eq!(
            osk.active_dialog().unwrap().dialog_res_id,
            IDD_SCANNING_OPTIONS
        );
        assert!(osk.dialog_command(IDC_SCAN_PORT, 0));
        assert!(osk.dialog_command(IDC_SCAN_KEY_COMBO, 10)); // F12 = VK 123
        assert!(osk.dialog_command(IDOK, 0));
        assert!(osk.scan_use_port);
        assert_eq!(osk.scan_key_vk, 123);

        // Back in Typing Mode dialog; confirm with IDOK.
        assert_eq!(osk.active_dialog().unwrap().dialog_res_id, IDD_TYPING_MODE);
        assert!(osk.dialog_command(IDOK, 0));
        assert!(osk.active_dialog().is_none());
        assert_eq!(osk.typing_mode(), TypingMode::Scan);
        assert_eq!(osk.scan_time_ms, 2000);
        assert!(!osk.hilite_key);
    }

    #[test]
    fn startup_warning_and_about_dialogs_handle_checkbox_and_links() {
        let mut osk = WinXpOskRecomp::default();
        osk.startup("");
        assert_eq!(osk.active_dialog().unwrap().dialog_res_id, IDD_WARNING_MSG);
        assert!(osk.dialog_command(IDC_WARNING_LINK, 0));
        assert_eq!(
            osk.last_launched_url.as_deref(),
            Some("http://go.microsoft.com/fwlink/?LinkId=806")
        );
        assert!(osk.dialog_command(IDC_DONT_SHOW_AGAIN, 0));
        assert!(osk.dialog_command(IDOK, 0));
        assert!(!osk.show_warning_again);
        assert!(osk.active_dialog().is_none());

        assert!(osk.wm_command(IDM_ABOUT));
        assert_eq!(osk.active_dialog().unwrap().dialog_res_id, IDD_ABOUT);
        assert!(osk.dialog_command(IDOK, 0));
        assert!(osk.active_dialog().is_none());
    }
}
