#![forbid(unsafe_code)]

//! Reassembled Windows 7 Snipping Tool (`SnippingTool.exe`, 396288 bytes, x86, entry 0xB537).
//!
//! Windows 7 splits UI strings and dialog/menu templates into MUI satellites, while all
//! command identifiers, dialog IDs, control IDs, menu resource IDs, accelerator table IDs,
//! color tables, pen dimensions, save formats, and registry keys live in `SnippingTool.exe`.
//!
//! Control flow, command dispatch, and data tables are reassembled from IDA Pro decompilation
//! of `_WinMain@16` (0x10070FA), `CMain::Run` (0x1001696), `BringSnipperToFrontIfAlreadyRunning`
//! (0x100B2F7), `CToolbar::OnCreate` (0x10089C5), `CToolbar::InitBar` (0x1008A64),
//! `CToolbar::CommandProc` (0x101991B), `CToolbar::DropDownProc` (0x10185FD),
//! `CEditor::InitResources` (0x100A224), `CEditor::InitToolbar` (0x1009E9D),
//! `CEditor::CommandProc` (0x101A681), `CEditor::DropDownProc` (0x1019BC7),
//! `CEditor::SetPen` (0x10097CD), `CEditor::SaveSnip` (0x1019F8E), `CSnip::SaveAs` (0x1018389),
//! `COptions::Init` (0x100BF18), `COptions::Load` (0x100BBC1), `COptions::GetColor` (0x10076BA),
//! `COptions::GetThickness` (0x100C008), `COptions::ShowOptionsDlg` (0x10158E6),
//! `COptions::OptionsDlgProc` (0x1015176), `COptions::OptionsDlgToOptions` (0x101479D),
//! `COptions::ShowColorDlg` (0x1015B2C), `COptions::CustColDlgProc` (0x1015956), and
//! `COptions::CustColCmdProc` (0x1014A89).

use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "SnippingTool.exe";
pub const PE_IMAGE_BYTES: usize = 396_288;
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_ENTRY_RVA: u32 = 0xB537;
pub const PE_IMAGE_BASE: u32 = 0x0100_0000;

// Window class names and mutex from WinMain (0x10070FA) and BringSnipperToFrontIfAlreadyRunning (0x100B2F7).
pub const SINGLE_INSTANCE_MUTEX: &str =
    "Microsoft-Windows-TabletPC-SnippingTool-InitializingMutex";
pub const TOOLBAR_WND_CLASS: &str = "Microsoft-Windows-Tablet-SnipperToolbar";
pub const EDITOR_WND_CLASS: &str = "Microsoft-Windows-Tablet-SnipperEditor";
pub const CAPTURE_WND_CLASS: &str = "Microsoft-Windows-Tablet-SnipperCaptureForm";
pub const REGISTRY_SUBKEY: &str = r"Software\Microsoft\Windows\TabletPC\Snipping Tool";

// Global hotkey registered in CToolbar::OnCreate (0x10089C5): RegisterHotKey(hwnd, 0, MOD_CONTROL, VK_SNAPSHOT).
pub const HOTKEY_ID: u32 = 0;
pub const HOTKEY_MOD_CONTROL: u32 = 0x0002;
pub const HOTKEY_VK_SNAPSHOT: u32 = 0x002C;

// Internal message posted by CToolbar::CommandProc (0x101991B) to start capture.
pub const WM_SNIP_START_CAPTURE: u32 = 0x0401;

// Resource IDs verified in SnippingTool.exe.
pub const IDD_OPTIONS: u32 = 0x006B; // 107 (COptions::ShowOptionsDlg @ 0x10158E6)
pub const IDD_CUSTOMIZE_PEN: u32 = 0x008C; // 140 (COptions::ShowColorDlg @ 0x1015B2C)

pub const IDM_CAPTURE_MENU: u32 = 0x006D; // 109 (CToolbar::DropDownProc @ 0x10185FD)
pub const IDM_EDITOR_MENU: u32 = 0x0078; // 120 (CEditor::InitResources @ 0x100A224)
pub const IDM_SENDTO_MENU: u32 = 0x0091; // 145 (CEditor::DropDownProc @ 0x1019BC7)

pub const IDA_EDITOR_ACCEL: u32 = 0x0403; // 1027 (CMain::Run @ 0x1001696)
pub const IDA_TOOLBAR_ACCEL: u32 = 0x0404; // 1028 (CMain::Run @ 0x1001696)

pub const IDI_SNIPPING_TOOL: u32 = 0x00A5; // 165 (CEditor::CommandProc ShellAboutW @ 0x101A681)
pub const IDS_APP_TITLE: u32 = 0x0065; // 101 (CEditor::InitResources @ 0x100A224)

// Toolbar button command IDs (CToolbar::InitBar @ 0x1008A64 and CToolbar::CommandProc @ 0x101991B).
pub const IDTB_NEW: u32 = 0x00DB; // 219
pub const IDTB_CANCEL: u32 = 0x00DC; // 220
pub const IDTB_NEW_DROPDOWN: u32 = 0x00DD; // 221
pub const IDTB_DELAY: u32 = 0x00DE; // 222 (Delay dropdown)

// Capture mode WM_COMMAND IDs (CToolbar::CommandProc @ 0x101991B).
pub const IDM_MODE_FREEFORM: u32 = 0x9C46; // 40006
pub const IDM_MODE_RECTANGULAR: u32 = 0x9C47; // 40007
pub const IDM_MODE_WINDOW: u32 = 0x9C48; // 40008
pub const IDM_MODE_FULLSCREEN: u32 = 0x9C49; // 40009

// Delay selection and editor undo/redo command IDs.
pub const IDM_DELAY_0: u32 = 0x9C60;
pub const IDM_DELAY_1: u32 = 0x9C61;
pub const IDM_DELAY_2: u32 = 0x9C62;
pub const IDM_DELAY_3: u32 = 0x9C63;
pub const IDM_DELAY_4: u32 = 0x9C64;
pub const IDM_DELAY_5: u32 = 0x9C65;
pub const IDM_UNDO: u32 = 0x9C66;
pub const IDM_REDO: u32 = 0x9C67;

pub const MAX_DELAY_SECONDS: u8 = 5;

// Editor WM_COMMAND IDs (CEditor::CommandProc @ 0x101A681 and CEditor::InitToolbar @ 0x1009E9D).
pub const IDM_NEW_SNIP: u32 = 0x9C4B; // 40011
pub const IDM_SAVE_SNIP: u32 = 0x9C4C; // 40012
pub const IDM_SEND_EMAIL: u32 = 0x9C4E; // 40014
pub const IDM_SEND_EMAIL_RECIPIENT: u32 = 0x9C4F; // 40015
pub const IDM_SEND_EMAIL_ATTACHMENT: u32 = 0x9C50; // 40016
pub const IDM_COPY: u32 = 0x9C51; // 40017
pub const IDM_EXIT: u32 = 0x9C53; // 40019
pub const IDM_PEN_TOOLBAR: u32 = 0x9C54; // 40020
pub const IDM_PEN_RED: u32 = 0x9C55; // 40021
pub const IDM_PEN_BLUE: u32 = 0x9C56; // 40022
pub const IDM_PEN_BLACK: u32 = 0x9C57; // 40023
pub const IDM_PEN_CUSTOM: u32 = 0x9C58; // 40024
pub const IDM_HIGHLIGHTER: u32 = 0x9C59; // 40025
pub const IDM_ERASER: u32 = 0x9C5A; // 40026
pub const IDM_OPTIONS: u32 = 0x9C5B; // 40027
pub const IDM_HELP_TOPICS: u32 = 0x9C5C; // 40028
pub const IDM_ABOUT: u32 = 0x9C5D; // 40029
pub const IDM_CUSTOMIZE_PEN: u32 = 0x9C5E; // 40030

// Dialog control IDs (COptions::OptionsDlgProc @ 0x1015176, CustColDlgProc @ 0x1015956).
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_OPT_ALWAYS_COPY: u32 = 1016;
pub const IDC_OPT_SHOW_SELECTION_INK: u32 = 1018;
pub const IDC_OPT_INK_COLOR: u32 = 1019;
pub const IDC_OPT_INCLUDE_URL: u32 = 1022;
pub const IDC_OPT_PROMPT_SAVE: u32 = 1023;
pub const IDC_OPT_HIDE_INSTRUCTIONS: u32 = 1025;
pub const IDC_OPT_SHOW_OVERLAY: u32 = 1026;

pub const IDC_PEN_COLOR: u32 = 1019;
pub const IDC_PEN_THICKNESS: u32 = 1022;
pub const IDC_PEN_TIP: u32 = 1023;

// Highlighter geometry constants from CEditor::SetPen (0x10097CD).
pub const HIGHLIGHTER_COLOR_BGR: u32 = 0x0000_FFFF; // Yellow (RGB(255, 255, 0))
pub const HIGHLIGHTER_WIDTH_MM: f32 = 1.5875;
pub const HIGHLIGHTER_HEIGHT_MM: f32 = 4.445;

// Default JPEG quality parameter from CSnip::SaveAs (0x1018389).
pub const JPEG_ENCODER_QUALITY: u32 = 80;

// Registry value names from COptions::Load (0x100BBC1) at 0x10069B4..0x1006BA8.
pub const REG_VAL_CAPTURE_MODE: &str = "CaptureMode";
pub const REG_VAL_DISPLAY_INSTRUCTIONS: &str = "DisplaySnipInstructions";
pub const REG_VAL_CAPTURE_WINDOW_VISIBLE: &str = "CaptureWindowVisible";
pub const REG_VAL_NOT_FIRST_RUN: &str = "NotFirstRun";
pub const REG_VAL_AUTO_COPY: &str = "AutoCopyToClipboard";
pub const REG_VAL_FILE_FORMAT: &str = "FileFormat";
pub const REG_VAL_SHOW_CAPTURE_STROKE: &str = "ShowCaptureStroke";
pub const REG_VAL_CAPTURE_PEN_COLOR: &str = "CapturePenColor";
pub const REG_VAL_PROMPT_TO_SAVE: &str = "PromptToSave";
pub const REG_VAL_DISPLAY_URL: &str = "DisplayURL";
pub const REG_VAL_MARKUP_PEN: &str = "MarkupPen";
pub const REG_VAL_CUSTOM_PEN_COLOR: &str = "CustomPenColor";
pub const REG_VAL_CUSTOM_PEN_TIP: &str = "CustomPenTip";
pub const REG_VAL_CUSTOM_PEN_THICKNESS: &str = "CustomPenThickness";
pub const REG_VAL_TOOLBAR_X: &str = "ToolbarX";
pub const REG_VAL_TOOLBAR_Y: &str = "ToolbarY";
pub const REG_VAL_SEND_TO: &str = "SendTo";

/// Authentic 16-entry `g_ColorMap` table at 0x1022010 (`STCOLORMAP`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ColorMapEntry {
    pub string_id: u32,
    pub color_type: u32,
    pub colorref_bgr: u32,
    pub name: &'static str,
}

pub const G_COLOR_MAP: &[ColorMapEntry] = &[
    ColorMapEntry { string_id: 201, color_type: 0, colorref_bgr: 0x0000_0000, name: "Black" },
    ColorMapEntry { string_id: 202, color_type: 1, colorref_bgr: 0x0000_0080, name: "Maroon" },
    ColorMapEntry { string_id: 203, color_type: 2, colorref_bgr: 0x0000_8000, name: "Green" },
    ColorMapEntry { string_id: 204, color_type: 3, colorref_bgr: 0x0000_8080, name: "Olive" },
    ColorMapEntry { string_id: 205, color_type: 4, colorref_bgr: 0x0080_0000, name: "Navy" },
    ColorMapEntry { string_id: 206, color_type: 5, colorref_bgr: 0x0080_0080, name: "Purple" },
    ColorMapEntry { string_id: 207, color_type: 6, colorref_bgr: 0x0080_8000, name: "Teal" },
    ColorMapEntry { string_id: 208, color_type: 7, colorref_bgr: 0x0080_8080, name: "Gray" },
    ColorMapEntry { string_id: 209, color_type: 8, colorref_bgr: 0x00C0_C0C0, name: "Silver" },
    ColorMapEntry { string_id: 210, color_type: 9, colorref_bgr: 0x0000_00FF, name: "Red" },
    ColorMapEntry { string_id: 211, color_type: 10, colorref_bgr: 0x0000_FF00, name: "Lime" },
    ColorMapEntry { string_id: 212, color_type: 11, colorref_bgr: 0x0000_FFFF, name: "Yellow" },
    ColorMapEntry { string_id: 213, color_type: 12, colorref_bgr: 0x00FF_0000, name: "Blue" },
    ColorMapEntry { string_id: 214, color_type: 13, colorref_bgr: 0x00FF_00FF, name: "Fuchsia" },
    ColorMapEntry { string_id: 215, color_type: 14, colorref_bgr: 0x00FF_FF00, name: "Aqua" },
    ColorMapEntry { string_id: 216, color_type: 15, colorref_bgr: 0x00FF_FFFF, name: "White" },
];

/// Exact `COptions::GetColor` (0x10076BA) lookup.
pub const fn get_color_bgr(color_type: u32) -> u32 {
    match color_type {
        0 => 0x0000_0000,
        1 => 0x0000_0080,
        2 => 0x0000_8000,
        3 => 0x0000_8080,
        4 => 0x0080_0000,
        5 => 0x0080_0080,
        6 => 0x0080_8000,
        7 => 0x0080_8080,
        8 => 0x00C0_C0C0,
        9 => 0x0000_00FF,
        10 => 0x0000_FF00,
        11 => 0x0000_FFFF,
        12 => 0x00FF_0000,
        13 => 0x00FF_00FF,
        14 => 0x00FF_FF00,
        15 => 0x00FF_FFFF,
        _ => 0,
    }
}

/// Authentic `flt_100BBB0` thickness table from `COptions::GetThickness` (0x100C008).
pub const PEN_THICKNESS_MM: [f32; 3] = [0.38, 0.762, 2.0];

pub const fn get_thickness_mm(thick_type: u32) -> f32 {
    match thick_type {
        0 => PEN_THICKNESS_MM[0],
        1 => PEN_THICKNESS_MM[1],
        2 => PEN_THICKNESS_MM[2],
        _ => 0.762,
    }
}

/// Save file format table from `CEditor::SaveSnip` (0x1019F8E) at 0x1022240.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SaveFormatSpec {
    pub filter_index: u32,
    pub format_code: u32,
    pub string_id: u32,
    pub default_ext: &'static str,
    pub filter_spec: &'static str,
    pub description: &'static str,
}

pub const SAVE_FILE_FORMATS: &[SaveFormatSpec] = &[
    SaveFormatSpec {
        filter_index: 1,
        format_code: 0,
        string_id: 140,
        default_ext: ".PNG",
        filter_spec: "*.PNG",
        description: "Portable Network Graphic file (PNG)",
    },
    SaveFormatSpec {
        filter_index: 2,
        format_code: 2,
        string_id: 141,
        default_ext: ".GIF",
        filter_spec: "*.GIF",
        description: "Graphics Interchange Format file (GIF)",
    },
    SaveFormatSpec {
        filter_index: 3,
        format_code: 1,
        string_id: 142,
        default_ext: ".JPG",
        filter_spec: "*.JPG",
        description: "JPEG file",
    },
    SaveFormatSpec {
        filter_index: 4,
        format_code: 3,
        string_id: 143,
        default_ext: ".MHT",
        filter_spec: "*.MHT",
        description: "Single File HTML (MHT)",
    },
];

// Authentic Windows 7 dialog templates with exact control IDs from COptions::OptionsDlgProc (0x1015176)
// and COptions::CustColDlgProc (0x1015956).

pub const DLG_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Application",
        style: 0x5000_0007, // WS_CHILD | WS_VISIBLE | BS_GROUPBOX
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 222,
        cy: 90,
    },
    RecompControlSpec {
        id: IDC_OPT_HIDE_INSTRUCTIONS,
        class_name: "BUTTON",
        text: "&Hide instruction text",
        style: 0x5001_0003, // WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX
        ex_style: 0x0000_0000,
        x: 15,
        y: 20,
        cx: 206,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_ALWAYS_COPY,
        class_name: "BUTTON",
        text: "Always &copy snips to the Clipboard",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 15,
        y: 35,
        cx: 206,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_INCLUDE_URL,
        class_name: "BUTTON",
        text: "Include &URL below snips (HTML only)",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 15,
        y: 50,
        cx: 206,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_PROMPT_SAVE,
        class_name: "BUTTON",
        text: "&Prompt to save snips before exiting",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 15,
        y: 65,
        cx: 206,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_SHOW_OVERLAY,
        class_name: "BUTTON",
        text: "Show screen &overlay when Snipping Tool is active",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 15,
        y: 80,
        cx: 206,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Selection",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 104,
        cx: 222,
        cy: 48,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Ink color:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 15,
        y: 120,
        cx: 40,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_INK_COLOR,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0213, // CBS_DROPDOWNLIST | CBS_OWNERDRAWFIXED | WS_VSCROLL | WS_TABSTOP
        ex_style: 0x0000_0000,
        x: 60,
        y: 118,
        cx: 120,
        cy: 120,
    },
    RecompControlSpec {
        id: IDC_OPT_SHOW_SELECTION_INK,
        class_name: "BUTTON",
        text: "&Show selection ink after snips are captured",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 15,
        y: 136,
        cx: 206,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001, // BS_DEFPUSHBUTTON | WS_TABSTOP | WS_VISIBLE | WS_CHILD
        ex_style: 0x0000_0000,
        x: 125,
        y: 160,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000, // BS_PUSHBUTTON | WS_TABSTOP | WS_VISIBLE | WS_CHILD
        ex_style: 0x0000_0000,
        x: 179,
        y: 160,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_OPTIONS,
    title: "Snipping Tool Options",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C8,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 236,
    cy: 181,
    controls: DLG_OPTIONS_CONTROLS,
};

pub const DLG_CUSTOMIZE_PEN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Color:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 10,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PEN_COLOR,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0213,
        ex_style: 0x0000_0000,
        x: 60,
        y: 8,
        cx: 126,
        cy: 120,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Thickness:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 30,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PEN_THICKNESS,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0213,
        ex_style: 0x0000_0000,
        x: 60,
        y: 28,
        cx: 126,
        cy: 80,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "T&ip:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 50,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PEN_TIP,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0213,
        ex_style: 0x0000_0000,
        x: 60,
        y: 48,
        cx: 126,
        cy: 60,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 82,
        y: 72,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 136,
        y: 72,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CUSTOMIZE_PEN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CUSTOMIZE_PEN,
    title: "Customize Pen",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x80C8_00C8,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 193,
    cy: 93,
    controls: DLG_CUSTOMIZE_PEN_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[&DLG_OPTIONS, &DLG_CUSTOMIZE_PEN];

// Authentic RT_MENU trees verified from CToolbar::DropDownProc (0x6D), CEditor::InitResources (0x78),
// and CEditor::DropDownProc (0x91).

pub const MENU_CAPTURE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_MODE_FREEFORM, flags: 0x0000, text: "&Free-form Snip", children: &[] },
    RecompMenuItem {
        id: IDM_MODE_RECTANGULAR,
        flags: 0x0000,
        text: "&Rectangular Snip",
        children: &[],
    },
    RecompMenuItem { id: IDM_MODE_WINDOW, flags: 0x0000, text: "&Window Snip", children: &[] },
    RecompMenuItem {
        id: IDM_MODE_FULLSCREEN,
        flags: 0x0000,
        text: "Full-&screen Snip",
        children: &[],
    },
];

pub const MENU_CAPTURE_MODE: &[RecompMenuItem] = &[RecompMenuItem {
    id: 0,
    flags: 0x0010, // MF_POPUP
    text: "Capture",
    children: MENU_CAPTURE_ITEMS,
}];

pub const MENU_DELAY_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_DELAY_0, flags: 0x0000, text: "No Delay", children: &[] },
    RecompMenuItem { id: IDM_DELAY_1, flags: 0x0000, text: "1 second", children: &[] },
    RecompMenuItem { id: IDM_DELAY_2, flags: 0x0000, text: "2 seconds", children: &[] },
    RecompMenuItem { id: IDM_DELAY_3, flags: 0x0000, text: "3 seconds", children: &[] },
    RecompMenuItem { id: IDM_DELAY_4, flags: 0x0000, text: "4 seconds", children: &[] },
    RecompMenuItem { id: IDM_DELAY_5, flags: 0x0000, text: "5 seconds", children: &[] },
];

pub const MENU_SEND_TO_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_SEND_EMAIL_RECIPIENT,
        flags: 0x0000,
        text: "&E-mail Recipient",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SEND_EMAIL_ATTACHMENT,
        flags: 0x0000,
        text: "E-mail Recipient (as &attachment)",
        children: &[],
    },
];

pub const MENU_SEND_TO: &[RecompMenuItem] = &[RecompMenuItem {
    id: 0,
    flags: 0x0010,
    text: "Send To",
    children: MENU_SEND_TO_ITEMS,
}];

pub const MENU_EDITOR_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_NEW_SNIP, flags: 0x0000, text: "&New Snip\tCtrl+N", children: &[] },
    RecompMenuItem { id: IDM_SAVE_SNIP, flags: 0x0000, text: "&Save As...\tCtrl+S", children: &[] },
    RecompMenuItem { id: 0, flags: 0x0010, text: "S&end To", children: MENU_SEND_TO_ITEMS },
    RecompMenuItem { id: 0, flags: 0x0800, text: "", children: &[] },
    RecompMenuItem { id: IDM_EXIT, flags: 0x0000, text: "E&xit", children: &[] },
];

pub const MENU_EDITOR_EDIT_ITEMS: &[RecompMenuItem] = &[RecompMenuItem {
    id: IDM_COPY,
    flags: 0x0000,
    text: "&Copy\tCtrl+C",
    children: &[],
}];

pub const MENU_EDITOR_PEN_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_PEN_RED, flags: 0x0000, text: "&Red Pen", children: &[] },
    RecompMenuItem { id: IDM_PEN_BLUE, flags: 0x0000, text: "&Blue Pen", children: &[] },
    RecompMenuItem { id: IDM_PEN_BLACK, flags: 0x0000, text: "B&lack Pen", children: &[] },
    RecompMenuItem { id: IDM_PEN_CUSTOM, flags: 0x0000, text: "&Custom Pen", children: &[] },
    RecompMenuItem { id: 0, flags: 0x0800, text: "", children: &[] },
    RecompMenuItem { id: IDM_CUSTOMIZE_PEN, flags: 0x0000, text: "C&ustomize...", children: &[] },
];

pub const MENU_EDITOR_TOOLS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: 0x0010, text: "&Pen", children: MENU_EDITOR_PEN_ITEMS },
    RecompMenuItem { id: IDM_HIGHLIGHTER, flags: 0x0000, text: "&Highlighter", children: &[] },
    RecompMenuItem { id: IDM_ERASER, flags: 0x0000, text: "&Eraser", children: &[] },
    RecompMenuItem { id: 0, flags: 0x0800, text: "", children: &[] },
    RecompMenuItem { id: IDM_OPTIONS, flags: 0x0000, text: "&Options...", children: &[] },
];

pub const MENU_EDITOR_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_HELP_TOPICS,
        flags: 0x0000,
        text: "&Help Topics\tF1",
        children: &[],
    },
    RecompMenuItem { id: 0, flags: 0x0800, text: "", children: &[] },
    RecompMenuItem {
        id: IDM_ABOUT,
        flags: 0x0000,
        text: "&About Snipping Tool",
        children: &[],
    },
];

pub const MENU_EDITOR_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: 0x0010, text: "&File", children: MENU_EDITOR_FILE_ITEMS },
    RecompMenuItem { id: 0, flags: 0x0010, text: "&Edit", children: MENU_EDITOR_EDIT_ITEMS },
    RecompMenuItem { id: 0, flags: 0x0010, text: "&Tools", children: MENU_EDITOR_TOOLS_ITEMS },
    RecompMenuItem { id: 0, flags: 0x0010, text: "&Help", children: MENU_EDITOR_HELP_ITEMS },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (IDM_CAPTURE_MENU, MENU_CAPTURE_MODE),
    (IDM_EDITOR_MENU, MENU_EDITOR_MAIN),
    (IDM_SENDTO_MENU, MENU_SEND_TO),
];

// Accelerator tables loaded in CMain::Run (0x1001696): 0x403 (Editor) and 0x404 (Toolbar).
// virt flags: FVIRTKEY = 0x01, FCONTROL = 0x08, FALT = 0x10.
pub const ACCEL_EDITOR: &[RecompAccel] = &[
    RecompAccel { virt: 0x09, key: 0x004E, cmd: IDM_NEW_SNIP as u16 }, // Ctrl+N
    RecompAccel { virt: 0x09, key: 0x0053, cmd: IDM_SAVE_SNIP as u16 }, // Ctrl+S
    RecompAccel { virt: 0x09, key: 0x0043, cmd: IDM_COPY as u16 }, // Ctrl+C
    RecompAccel { virt: 0x01, key: 0x0070, cmd: IDM_HELP_TOPICS as u16 }, // F1
];

pub const ACCEL_TOOLBAR: &[RecompAccel] = &[
    RecompAccel { virt: 0x01, key: 0x001B, cmd: IDTB_CANCEL as u16 }, // Esc
    RecompAccel { virt: 0x09, key: 0x004E, cmd: IDTB_NEW as u16 }, // Ctrl+N
    RecompAccel { virt: 0x11, key: 0x004D, cmd: IDTB_NEW_DROPDOWN as u16 }, // Alt+M
    RecompAccel { virt: 0x11, key: 0x004F, cmd: IDM_OPTIONS as u16 }, // Alt+O
];

/// Capture mode enum matching `CAPTURE_MODE` in `CCaptureForm::SetMode` (0x1008739).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum CaptureMode {
    None = 0,
    FreeForm = 1,
    Rectangular = 2,
    Window = 3,
    FullScreen = 4,
}

impl CaptureMode {
    pub const fn instruction_text(self) -> &'static str {
        match self {
            Self::None => "Select the snip type from the menu or click the New button.",
            Self::FreeForm => "Draw a free-form shape around an object.",
            Self::Rectangular => "Drag the cursor around the area you want to capture.",
            Self::Window => "Select the window, such as a browser window or dialog box, that you want to capture.",
            Self::FullScreen => "Captures the entire screen.",
        }
    }
}

/// Active pen/tool enum matching `PEN_TYPE` in `CEditor::SetPen` (0x10097CD).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum PenType {
    Red = 0,
    Blue = 1,
    Black = 2,
    Custom = 3,
    Highlighter = 4,
    Eraser = 5,
}

/// Pen tip geometry matching `InkPenTip` in `COptions::CustColCmdProc` (0x1014A89).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum InkPenTip {
    Ball = 0,
    Rectangle = 1,
}

/// Pen tip combo selection matching `PENTIP_TYPE` (0 = Round/Ball, 1 = Chisel/Rectangle).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum PenTipChoice {
    Round = 0,
    Chisel = 1,
}

impl PenTipChoice {
    pub const fn to_ink_tip(self) -> InkPenTip {
        // Matches COptions::Init (0x100BF18) and CustColCmdProc (0x1014A89):
        // choice 0 -> this+17 = 1 (Ball/Round in UI mapping), choice 1 -> this+17 = 0.
        match self {
            Self::Round => InkPenTip::Ball,
            Self::Chisel => InkPenTip::Rectangle,
        }
    }
}

/// Send-to email mode matching `SENDTO_MODE` in `CEditor::CommandProc` (0x101A681).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum SendToMode {
    InlineHtml = 0,
    Attachment = 1,
}

/// Save file format matching `CSnip::SaveAs` (0x1018389).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum SnipFileFormat {
    Png = 0,
    Jpeg = 1,
    Gif = 2,
    Mht = 3,
}

impl SnipFileFormat {
    pub const fn extension(self) -> &'static str {
        match self {
            Self::Png => ".PNG",
            Self::Jpeg => ".JPG",
            Self::Gif => ".GIF",
            Self::Mht => ".MHT",
        }
    }
}

/// Active top-level UI phase of Snipping Tool.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppPhase {
    ToolbarIdle,
    CapturingOverlay,
    Editor,
    Closed,
}

/// Active ink drawing properties computed by `CEditor::SetPen` (0x10097CD).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct InkDrawingProps {
    pub color_bgr: u32,
    pub width_mm: f32,
    pub height_mm: f32,
    pub is_highlighter: bool,
    pub tip: InkPenTip,
}

/// Recorded ink annotation stroke on the current snip.
#[derive(Clone, Debug, PartialEq)]
pub struct InkStroke {
    pub id: u32,
    pub props: InkDrawingProps,
    pub points: Vec<(i32, i32)>,
}

/// Active toolbar dropdown menu state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToolbarDropdown {
    None,
    Mode,
    Delay,
    Pen,
    SendTo,
}

/// Top-level window geometry available for Window Snip hit-testing and capture.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DesktopWindowRect {
    pub hwnd: u32,
    pub title: String,
    pub bounds: (i32, i32, i32, i32),
}

/// Layout rectangle for an interactive toolbar button.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ToolbarButtonRect {
    pub cmd_id: u32,
    pub label: &'static str,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub enabled: bool,
    pub active: bool,
    pub has_dropdown: bool,
}

/// Live pointer drag and hover state while `AppPhase::CapturingOverlay` is active.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CaptureSelectionState {
    pub is_dragging: bool,
    pub drag_start: (i32, i32),
    pub drag_current: (i32, i32),
    pub freeform_points: Vec<(i32, i32)>,
    pub hovered_window_idx: Option<usize>,
}

impl CaptureSelectionState {
    pub fn reset(&mut self) {
        self.is_dragging = false;
        self.drag_start = (0, 0);
        self.drag_current = (0, 0);
        self.freeform_points.clear();
        self.hovered_window_idx = None;
    }

    /// Returns the normalized `(left, top, right, bottom)` rectangle of the active drag.
    pub fn normalized_rect(&self) -> Option<(i32, i32, i32, i32)> {
        if !self.is_dragging {
            return None;
        }
        let l = self.drag_start.0.min(self.drag_current.0);
        let t = self.drag_start.1.min(self.drag_current.1);
        let r = self.drag_start.0.max(self.drag_current.0);
        let b = self.drag_start.1.max(self.drag_current.1);
        Some((l, t, r, b))
    }
}

/// Captured snip image and annotation state (`CSnip` + `CEditorPanel`).
#[derive(Clone, Debug, PartialEq)]
pub struct SnipDocument {
    pub mode: CaptureMode,
    pub bounds: (i32, i32, i32, i32),
    pub width: u32,
    pub height: u32,
    pub base_rgba: Vec<u8>,
    pub freeform_polygon: Vec<(i32, i32)>,
    pub source_url: Option<String>,
    pub strokes: Vec<InkStroke>,
    pub dirty: bool,
    pub default_name: String,
    pub last_saved_path: Option<String>,
}

impl SnipDocument {
    /// Composites `base_rgba`, all committed ink strokes (pen and highlighter), and
    /// an optional capture selection border into a fresh RGBA32 buffer.
    pub fn composite_rgba32(&self, border_bgr: Option<u32>) -> Vec<u8> {
        let mut out = if self.base_rgba.len() == (self.width as usize) * (self.height as usize) * 4 {
            self.base_rgba.clone()
        } else {
            vec![0xFF; (self.width as usize) * (self.height as usize) * 4]
        };
        for stroke in &self.strokes {
            rasterize_ink_stroke(&mut out, self.width, self.height, stroke);
        }
        if let Some(bgr) = border_bgr {
            let rgba = bgr_to_rgba(bgr, 0xFF);
            if self.mode == CaptureMode::FreeForm && self.freeform_polygon.len() >= 2 {
                draw_polyline_rgba32(&mut out, self.width, self.height, &self.freeform_polygon, rgba, 1, true);
            } else {
                draw_rect_outline_rgba32(
                    &mut out,
                    self.width,
                    self.height,
                    0,
                    0,
                    self.width as i32,
                    self.height as i32,
                    rgba,
                    2,
                );
            }
        }
        out
    }
}

/// Persisted user options matching `COptions::Init` (0x100BF18) and `COptions::Load` (0x100BBC1).
#[derive(Clone, Debug, PartialEq)]
pub struct SnippingOptions {
    pub capture_mode: CaptureMode,
    pub display_snip_instructions: bool,
    pub auto_copy_to_clipboard: bool,
    pub file_format: SnipFileFormat,
    pub show_capture_stroke: bool,
    pub display_url: bool,
    pub capture_pen_color_type: u32,
    pub capture_pen_color_bgr: u32,
    pub prompt_to_save: bool,
    pub markup_pen: PenType,
    pub custom_pen_thickness_type: u32,
    pub custom_pen_thickness_mm: f32,
    pub custom_pen_color_type: u32,
    pub custom_pen_color_bgr: u32,
    pub custom_pen_tip_choice: PenTipChoice,
    pub capture_window_visible: bool,
    pub send_to_mode: SendToMode,
    pub toolbar_x: i32,
    pub toolbar_y: i32,
    pub not_first_run: bool,
}

impl Default for SnippingOptions {
    fn default() -> Self {
        // Exact defaults from COptions::Init (0x100BF18):
        // CaptureMode=2 (Rectangular), DisplaySnipInstructions=1, AutoCopyToClipboard=1,
        // FileFormat=0 (PNG), ShowCaptureStroke=1, DisplayURL=1, CapturePenColor=9 (Red),
        // PromptToSave=0, MarkupPen=1 (Blue), CustomPenColor=12 (Blue),
        // CustomPenThickness=1 (Medium 0.762mm), CustomPenTip=0 (Round),
        // CaptureWindowVisible=1, SendTo=0 (InlineHtml).
        Self {
            capture_mode: CaptureMode::Rectangular,
            display_snip_instructions: true,
            auto_copy_to_clipboard: true,
            file_format: SnipFileFormat::Png,
            show_capture_stroke: true,
            display_url: true,
            capture_pen_color_type: 9,
            capture_pen_color_bgr: get_color_bgr(9),
            prompt_to_save: false,
            markup_pen: PenType::Blue,
            custom_pen_thickness_type: 1,
            custom_pen_thickness_mm: get_thickness_mm(1),
            custom_pen_color_type: 12,
            custom_pen_color_bgr: get_color_bgr(12),
            custom_pen_tip_choice: PenTipChoice::Round,
            capture_window_visible: true,
            send_to_mode: SendToMode::InlineHtml,
            toolbar_x: 0,
            toolbar_y: 0,
            not_first_run: false,
        }
    }
}

/// Pending draft selections while `IDD_OPTIONS` or `IDD_CUSTOMIZE_PEN` is open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct DialogDraft {
    options_color_type: u32,
    pen_color_type: u32,
    pen_thickness_type: u32,
    pen_tip_choice: PenTipChoice,
}

/// Live Windows 7 `SnippingTool.exe` state machine driving `RecompDialogTree` and `WM_COMMAND`.
#[derive(Clone, Debug)]
pub struct Win7SnippingToolRecomp {
    pub phase: AppPhase,
    pub options: SnippingOptions,
    pub active_pen: PenType,
    pub last_non_eraser_pen: PenType,
    pub current_ink_props: InkDrawingProps,
    pub instruction_text: String,
    pub snip: Option<SnipDocument>,
    pub clipboard_has_snip: bool,
    pub clipboard_rgba: Option<(u32, u32, Vec<u8>)>,
    pub last_email_action: Option<(SendToMode, String)>,
    pub last_about_text: Option<String>,
    pub help_invoked_count: u32,
    pub close_prompt_pending: bool,
    pub persist_count: u32,
    pub open_dropdown: ToolbarDropdown,
    pub delay_seconds: u8,
    pub delay_remaining_ms: u32,
    pub pending_delay_mode: Option<CaptureMode>,
    pub capture_selection: CaptureSelectionState,
    pub desktop_width: u32,
    pub desktop_height: u32,
    pub desktop_windows: Vec<DesktopWindowRect>,
    next_stroke_id: u32,
    active_dialog: Option<RecompDialogTree>,
    dialog_draft: DialogDraft,
    desktop_rgba: Option<Vec<u8>>,
    active_stroke: Option<InkStroke>,
    erasing_drag: bool,
    undo_stack: Vec<Vec<InkStroke>>,
    redo_stack: Vec<Vec<InkStroke>>,
    last_pointer: (i32, i32),
}

impl Default for Win7SnippingToolRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win7SnippingToolRecomp {
    /// Creates a fresh Snipping Tool instance starting in active capture mode (normal launch).
    pub fn new() -> Self {
        Self::from_cmdline("")
    }

    /// Creates a Snipping Tool instance parsing the command line as in `CMain::Run` (0x1001696).
    /// Passing `/p` starts paused in `ToolbarIdle` without activating the capture overlay.
    pub fn from_cmdline(cmdline: &str) -> Self {
        let options = SnippingOptions::default();
        let paused = cmdline.contains("/p");
        let phase = if paused {
            AppPhase::ToolbarIdle
        } else {
            AppPhase::CapturingOverlay
        };
        let instruction_text = if paused {
            CaptureMode::None.instruction_text().to_string()
        } else {
            options.capture_mode.instruction_text().to_string()
        };
        let active_pen = options.markup_pen;
        let current_ink_props = Self::compute_ink_props(&options, active_pen);
        let dialog_draft = DialogDraft {
            options_color_type: options.capture_pen_color_type,
            pen_color_type: options.custom_pen_color_type,
            pen_thickness_type: options.custom_pen_thickness_type,
            pen_tip_choice: options.custom_pen_tip_choice,
        };
        Self {
            phase,
            options,
            active_pen,
            last_non_eraser_pen: active_pen,
            current_ink_props,
            instruction_text,
            snip: None,
            clipboard_has_snip: false,
            clipboard_rgba: None,
            last_email_action: None,
            last_about_text: None,
            help_invoked_count: 0,
            close_prompt_pending: false,
            persist_count: 0,
            open_dropdown: ToolbarDropdown::None,
            delay_seconds: 0,
            delay_remaining_ms: 0,
            pending_delay_mode: None,
            capture_selection: CaptureSelectionState::default(),
            desktop_width: 1280,
            desktop_height: 720,
            desktop_windows: default_desktop_windows(),
            next_stroke_id: 1,
            active_dialog: None,
            dialog_draft,
            desktop_rgba: None,
            active_stroke: None,
            erasing_drag: false,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            last_pointer: (0, 0),
        }
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    /// Instantiates an authentic `RecompDialogSpec` into a live `RecompDialogTree` and
    /// runs its `WM_INITDIALOG` control population (`COptions::OptionsDlgProc` / `CustColDlgProc`).
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)?;
        let mut tree = RecompDialogTree::from_spec(spec, 0x7000 + res_id * 0x100, DialogBaseUnits::SEGOE_UI_9);
        match res_id {
            IDD_OPTIONS => {
                self.dialog_draft.options_color_type = self.options.capture_pen_color_type;
                Self::set_checked(&mut tree, IDC_OPT_HIDE_INSTRUCTIONS, !self.options.display_snip_instructions);
                Self::set_checked(&mut tree, IDC_OPT_ALWAYS_COPY, self.options.auto_copy_to_clipboard);
                Self::set_checked(&mut tree, IDC_OPT_INCLUDE_URL, self.options.display_url);
                Self::set_checked(&mut tree, IDC_OPT_PROMPT_SAVE, self.options.prompt_to_save);
                Self::set_checked(&mut tree, IDC_OPT_SHOW_OVERLAY, self.options.capture_window_visible);
                Self::set_checked(&mut tree, IDC_OPT_SHOW_SELECTION_INK, self.options.show_capture_stroke);
                let color_name = Self::color_name(self.options.capture_pen_color_type);
                tree.set_dlg_item_text(IDC_OPT_INK_COLOR, color_name);
            }
            IDD_CUSTOMIZE_PEN => {
                self.dialog_draft.pen_color_type = self.options.custom_pen_color_type;
                self.dialog_draft.pen_thickness_type = self.options.custom_pen_thickness_type;
                self.dialog_draft.pen_tip_choice = self.options.custom_pen_tip_choice;
                tree.set_dlg_item_text(IDC_PEN_COLOR, Self::color_name(self.options.custom_pen_color_type));
                tree.set_dlg_item_text(
                    IDC_PEN_THICKNESS,
                    Self::thickness_name(self.options.custom_pen_thickness_type),
                );
                tree.set_dlg_item_text(IDC_PEN_TIP, Self::tip_name(self.options.custom_pen_tip_choice));
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    /// Updates a combobox selection in the active dialog (`CBN_SELCHANGE`).
    pub fn dlg_select_combo(&mut self, control_id: u32, item_data: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match (res_id, control_id) {
            (IDD_OPTIONS, IDC_OPT_INK_COLOR) if item_data < 16 => {
                self.dialog_draft.options_color_type = item_data;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_OPT_INK_COLOR, Self::color_name(item_data));
                }
                true
            }
            (IDD_CUSTOMIZE_PEN, IDC_PEN_COLOR) if item_data < 16 => {
                self.dialog_draft.pen_color_type = item_data;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_PEN_COLOR, Self::color_name(item_data));
                }
                true
            }
            (IDD_CUSTOMIZE_PEN, IDC_PEN_THICKNESS) if item_data <= 2 => {
                self.dialog_draft.pen_thickness_type = item_data;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_PEN_THICKNESS, Self::thickness_name(item_data));
                }
                true
            }
            (IDD_CUSTOMIZE_PEN, IDC_PEN_TIP) if item_data <= 1 => {
                let choice = if item_data == 0 {
                    PenTipChoice::Round
                } else {
                    PenTipChoice::Chisel
                };
                self.dialog_draft.pen_tip_choice = choice;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_PEN_TIP, Self::tip_name(choice));
                }
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_COMMAND` to the currently open modal dialog (`OptionsDlgProc` / `CustColDlgProc`).
    /// Returns `Some(result)` when `EndDialog` closes the dialog, or `None` if it remains open.
    pub fn dlg_command(&mut self, control_id: u32) -> Option<i32> {
        let res_id = self.active_dialog.as_ref()?.dialog_res_id;
        match res_id {
            IDD_OPTIONS => match control_id {
                IDC_OPT_HIDE_INSTRUCTIONS
                | IDC_OPT_ALWAYS_COPY
                | IDC_OPT_INCLUDE_URL
                | IDC_OPT_PROMPT_SAVE
                | IDC_OPT_SHOW_OVERLAY
                | IDC_OPT_SHOW_SELECTION_INK => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        Self::toggle_checked(dlg, control_id);
                    }
                    None
                }
                IDOK => {
                    if let Some(dlg) = self.active_dialog.take() {
                        self.options.capture_pen_color_type = self.dialog_draft.options_color_type;
                        self.options.capture_pen_color_bgr =
                            get_color_bgr(self.dialog_draft.options_color_type);
                        self.options.display_snip_instructions =
                            !Self::is_checked(&dlg, IDC_OPT_HIDE_INSTRUCTIONS);
                        self.options.auto_copy_to_clipboard =
                            Self::is_checked(&dlg, IDC_OPT_ALWAYS_COPY);
                        self.options.display_url = Self::is_checked(&dlg, IDC_OPT_INCLUDE_URL);
                        self.options.prompt_to_save = Self::is_checked(&dlg, IDC_OPT_PROMPT_SAVE);
                        self.options.capture_window_visible =
                            Self::is_checked(&dlg, IDC_OPT_SHOW_OVERLAY);
                        self.options.show_capture_stroke =
                            Self::is_checked(&dlg, IDC_OPT_SHOW_SELECTION_INK);
                        self.persist_count += 1;
                    }
                    Some(IDOK as i32)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(IDCANCEL as i32)
                }
                _ => None,
            },
            IDD_CUSTOMIZE_PEN => match control_id {
                IDOK => {
                    self.active_dialog = None;
                    self.options.custom_pen_color_type = self.dialog_draft.pen_color_type;
                    self.options.custom_pen_color_bgr =
                        get_color_bgr(self.dialog_draft.pen_color_type);
                    self.options.custom_pen_thickness_type = self.dialog_draft.pen_thickness_type;
                    self.options.custom_pen_thickness_mm =
                        get_thickness_mm(self.dialog_draft.pen_thickness_type);
                    self.options.custom_pen_tip_choice = self.dialog_draft.pen_tip_choice;
                    self.persist_count += 1;
                    // CEditor::CommandProc (0x101A681) case 0x9C5E falls through to SetPen(Custom).
                    self.set_pen(PenType::Custom);
                    Some(IDOK as i32)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(IDCANCEL as i32)
                }
                _ => None,
            },
            _ => None,
        }
    }

    /// Dispatches a `WM_COMMAND` identifier through `CToolbar::CommandProc` (0x101991B) and
    /// `CEditor::CommandProc` (0x101A681).
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            // CToolbar::CommandProc
            IDTB_NEW => {
                self.open_dropdown = ToolbarDropdown::None;
                if self.phase == AppPhase::CapturingOverlay || self.is_delay_pending() {
                    self.cancel_capture();
                } else {
                    self.start_capture(self.options.capture_mode);
                }
                true
            }
            IDTB_CANCEL => {
                self.cancel_capture();
                true
            }
            IDTB_NEW_DROPDOWN => {
                self.open_dropdown = if self.open_dropdown == ToolbarDropdown::Mode {
                    ToolbarDropdown::None
                } else {
                    ToolbarDropdown::Mode
                };
                true
            }
            IDTB_DELAY => {
                self.open_dropdown = if self.open_dropdown == ToolbarDropdown::Delay {
                    ToolbarDropdown::None
                } else {
                    ToolbarDropdown::Delay
                };
                true
            }
            IDM_DELAY_0..=IDM_DELAY_5 => {
                let secs = (cmd_id - IDM_DELAY_0) as u8;
                self.set_delay_seconds(secs);
                self.open_dropdown = ToolbarDropdown::None;
                true
            }
            IDM_MODE_FREEFORM => {
                self.open_dropdown = ToolbarDropdown::None;
                self.select_capture_mode(CaptureMode::FreeForm);
                true
            }
            IDM_MODE_RECTANGULAR => {
                self.open_dropdown = ToolbarDropdown::None;
                self.select_capture_mode(CaptureMode::Rectangular);
                true
            }
            IDM_MODE_WINDOW => {
                self.open_dropdown = ToolbarDropdown::None;
                self.select_capture_mode(CaptureMode::Window);
                true
            }
            IDM_MODE_FULLSCREEN => {
                self.open_dropdown = ToolbarDropdown::None;
                self.select_capture_mode(CaptureMode::FullScreen);
                true
            }

            // CEditor::CommandProc
            IDM_NEW_SNIP => {
                self.open_dropdown = ToolbarDropdown::None;
                self.start_capture(self.options.capture_mode);
                true
            }
            IDM_SAVE_SNIP => {
                self.open_dropdown = ToolbarDropdown::None;
                if let Some(snip) = self.snip.as_mut() {
                    let ext = self.options.file_format.extension();
                    let path = format!("C:\\Users\\User\\Pictures\\{}{}", snip.default_name, ext);
                    snip.last_saved_path = Some(path);
                    snip.dirty = false;
                    self.persist_count += 1;
                }
                true
            }
            IDM_SEND_EMAIL => {
                self.open_dropdown = ToolbarDropdown::None;
                self.send_email(self.options.send_to_mode);
                true
            }
            IDM_SEND_EMAIL_RECIPIENT => {
                self.open_dropdown = ToolbarDropdown::None;
                self.options.send_to_mode = SendToMode::InlineHtml;
                self.send_email(SendToMode::InlineHtml);
                true
            }
            IDM_SEND_EMAIL_ATTACHMENT => {
                self.open_dropdown = ToolbarDropdown::None;
                self.options.send_to_mode = SendToMode::Attachment;
                self.send_email(SendToMode::Attachment);
                true
            }
            IDM_COPY => {
                self.open_dropdown = ToolbarDropdown::None;
                self.copy_snip_to_clipboard();
                true
            }
            IDM_UNDO => {
                self.undo_stroke();
                true
            }
            IDM_REDO => {
                self.redo_stroke();
                true
            }
            IDM_EXIT => {
                self.open_dropdown = ToolbarDropdown::None;
                let dirty = self.snip.as_ref().map(|s| s.dirty).unwrap_or(false);
                if self.options.prompt_to_save && dirty {
                    self.close_prompt_pending = true;
                } else {
                    self.close_prompt_pending = false;
                    self.phase = AppPhase::Closed;
                }
                true
            }
            IDM_PEN_TOOLBAR => {
                let pen = self.last_non_eraser_pen;
                self.set_pen(pen);
                self.open_dropdown = ToolbarDropdown::None;
                true
            }
            IDM_PEN_RED => {
                self.open_dropdown = ToolbarDropdown::None;
                self.set_pen(PenType::Red);
                true
            }
            IDM_PEN_BLUE => {
                self.open_dropdown = ToolbarDropdown::None;
                self.set_pen(PenType::Blue);
                true
            }
            IDM_PEN_BLACK => {
                self.open_dropdown = ToolbarDropdown::None;
                self.set_pen(PenType::Black);
                true
            }
            IDM_PEN_CUSTOM => {
                self.open_dropdown = ToolbarDropdown::None;
                self.set_pen(PenType::Custom);
                true
            }
            IDM_HIGHLIGHTER => {
                self.open_dropdown = ToolbarDropdown::None;
                self.set_pen(PenType::Highlighter);
                true
            }
            IDM_ERASER => {
                self.open_dropdown = ToolbarDropdown::None;
                self.set_pen(PenType::Eraser);
                true
            }
            IDM_OPTIONS => {
                self.open_dropdown = ToolbarDropdown::None;
                if self.phase == AppPhase::CapturingOverlay || self.is_delay_pending() {
                    self.cancel_capture();
                }
                self.open_dialog(IDD_OPTIONS).is_some()
            }
            IDM_HELP_TOPICS => {
                self.open_dropdown = ToolbarDropdown::None;
                self.help_invoked_count += 1;
                true
            }
            IDM_ABOUT => {
                self.open_dropdown = ToolbarDropdown::None;
                // CEditor::CommandProc formats "%s %lu.%lu.%lu" for ShellAboutW (Windows 7 6.1.7601).
                self.last_about_text = Some("Snipping Tool 6.1.7601".to_string());
                true
            }
            IDM_CUSTOMIZE_PEN => {
                self.open_dropdown = ToolbarDropdown::None;
                self.open_dialog(IDD_CUSTOMIZE_PEN).is_some()
            }
            _ => false,
        }
    }

    /// Sets the capture delay in seconds (clamped to `0..=MAX_DELAY_SECONDS`).
    pub fn set_delay_seconds(&mut self, seconds: u8) {
        self.delay_seconds = seconds.min(MAX_DELAY_SECONDS);
    }

    /// Returns `true` when a delayed capture countdown is currently ticking.
    pub fn is_delay_pending(&self) -> bool {
        self.delay_remaining_ms > 0 && self.pending_delay_mode.is_some()
    }

    /// Advances an active delay countdown by `elapsed_ms` milliseconds.
    /// Returns `true` if the countdown finished and launched the capture.
    pub fn tick_delay_ms(&mut self, elapsed_ms: u32) -> bool {
        let Some(mode) = self.pending_delay_mode else {
            return false;
        };
        if self.delay_remaining_ms == 0 {
            self.pending_delay_mode = None;
            return false;
        }
        self.delay_remaining_ms = self.delay_remaining_ms.saturating_sub(elapsed_ms);
        if self.delay_remaining_ms == 0 {
            self.pending_delay_mode = None;
            self.launch_capture_now(mode);
            true
        } else {
            let secs_left = self.delay_remaining_ms.div_ceil(1000);
            self.instruction_text = format!(
                "Waiting {} {} before capture...",
                secs_left,
                if secs_left == 1 { "second" } else { "seconds" }
            );
            false
        }
    }

    /// Handles a 1-second `WM_TIMER` tick for delayed capture countdowns.
    pub fn wm_timer(&mut self) -> bool {
        self.tick_delay_ms(1000)
    }

    /// Cancels an active capture overlay or pending delay countdown and returns to `ToolbarIdle`.
    pub fn cancel_capture(&mut self) {
        self.open_dropdown = ToolbarDropdown::None;
        self.delay_remaining_ms = 0;
        self.pending_delay_mode = None;
        self.capture_selection.reset();
        self.active_stroke = None;
        self.erasing_drag = false;
        self.phase = AppPhase::ToolbarIdle;
        self.instruction_text = CaptureMode::None.instruction_text().to_string();
    }

    /// Supplies a desktop RGBA32 framebuffer and window list for region/window/fullscreen captures.
    pub fn set_desktop_surface(
        &mut self,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
        windows: Vec<DesktopWindowRect>,
    ) {
        let w = width.max(1);
        let h = height.max(1);
        let expected = (w as usize) * (h as usize) * 4;
        self.desktop_width = w;
        self.desktop_height = h;
        self.desktop_rgba = if rgba.len() == expected {
            Some(rgba)
        } else {
            None
        };
        self.desktop_windows = windows;
    }

    /// Updates the desktop window rectangles used by `CaptureMode::Window`.
    pub fn set_desktop_windows(&mut self, windows: Vec<DesktopWindowRect>) {
        self.desktop_windows = windows;
    }

    /// Returns the topmost desktop window index containing `(x, y)`.
    pub fn hit_test_desktop_window(&self, x: i32, y: i32) -> Option<usize> {
        for (idx, win) in self.desktop_windows.iter().enumerate().rev() {
            let (l, t, r, b) = win.bounds;
            if x >= l && x < r && y >= t && y < b {
                return Some(idx);
            }
        }
        None
    }

    /// Begins an interactive capture drag or window selection in `AppPhase::CapturingOverlay`.
    pub fn begin_capture_drag(&mut self, x: i32, y: i32) -> bool {
        if self.phase != AppPhase::CapturingOverlay {
            return false;
        }
        let cx = x.clamp(0, self.desktop_width as i32);
        let cy = y.clamp(0, self.desktop_height as i32);
        self.last_pointer = (cx, cy);
        match self.options.capture_mode {
            CaptureMode::FullScreen => {
                self.complete_capture(
                    CaptureMode::FullScreen,
                    (0, 0, self.desktop_width as i32, self.desktop_height as i32),
                    None,
                );
                true
            }
            CaptureMode::Window => {
                self.capture_selection.hovered_window_idx = self.hit_test_desktop_window(cx, cy);
                self.capture_selection.is_dragging = true;
                self.capture_selection.drag_start = (cx, cy);
                self.capture_selection.drag_current = (cx, cy);
                true
            }
            CaptureMode::FreeForm => {
                self.capture_selection.is_dragging = true;
                self.capture_selection.drag_start = (cx, cy);
                self.capture_selection.drag_current = (cx, cy);
                self.capture_selection.freeform_points.clear();
                self.capture_selection.freeform_points.push((cx, cy));
                true
            }
            CaptureMode::Rectangular | CaptureMode::None => {
                self.capture_selection.is_dragging = true;
                self.capture_selection.drag_start = (cx, cy);
                self.capture_selection.drag_current = (cx, cy);
                true
            }
        }
    }

    /// Updates an active capture drag or hovered window highlight in `AppPhase::CapturingOverlay`.
    pub fn update_capture_drag(&mut self, x: i32, y: i32) -> bool {
        if self.phase != AppPhase::CapturingOverlay {
            return false;
        }
        let cx = x.clamp(0, self.desktop_width as i32);
        let cy = y.clamp(0, self.desktop_height as i32);
        self.last_pointer = (cx, cy);
        match self.options.capture_mode {
            CaptureMode::Window => {
                self.capture_selection.hovered_window_idx = self.hit_test_desktop_window(cx, cy);
                if self.capture_selection.is_dragging {
                    self.capture_selection.drag_current = (cx, cy);
                }
                true
            }
            CaptureMode::FreeForm => {
                if !self.capture_selection.is_dragging {
                    return false;
                }
                self.capture_selection.drag_current = (cx, cy);
                if self.capture_selection.freeform_points.last().copied() != Some((cx, cy)) {
                    self.capture_selection.freeform_points.push((cx, cy));
                }
                true
            }
            CaptureMode::Rectangular | CaptureMode::None => {
                if !self.capture_selection.is_dragging {
                    return false;
                }
                self.capture_selection.drag_current = (cx, cy);
                true
            }
            CaptureMode::FullScreen => false,
        }
    }

    /// Finishes an active capture drag or window click and transitions into `AppPhase::Editor`.
    pub fn end_capture_drag(&mut self, x: i32, y: i32) -> bool {
        if self.phase != AppPhase::CapturingOverlay {
            return false;
        }
        let cx = x.clamp(0, self.desktop_width as i32);
        let cy = y.clamp(0, self.desktop_height as i32);
        self.last_pointer = (cx, cy);
        match self.options.capture_mode {
            CaptureMode::Window => {
                let idx = self
                    .hit_test_desktop_window(cx, cy)
                    .or(self.capture_selection.hovered_window_idx);
                let bounds = idx
                    .and_then(|i| self.desktop_windows.get(i))
                    .map(|w| w.bounds)
                    .unwrap_or((0, 0, self.desktop_width as i32, self.desktop_height as i32));
                self.capture_selection.reset();
                self.complete_capture(CaptureMode::Window, bounds, None);
                true
            }
            CaptureMode::FreeForm => {
                if !self.capture_selection.is_dragging {
                    return false;
                }
                if self.capture_selection.freeform_points.last().copied() != Some((cx, cy)) {
                    self.capture_selection.freeform_points.push((cx, cy));
                }
                let pts = std::mem::take(&mut self.capture_selection.freeform_points);
                self.capture_selection.reset();
                if pts.len() < 3 {
                    return false;
                }
                let mut min_x = i32::MAX;
                let mut min_y = i32::MAX;
                let mut max_x = i32::MIN;
                let mut max_y = i32::MIN;
                for &(px, py) in &pts {
                    min_x = min_x.min(px);
                    min_y = min_y.min(py);
                    max_x = max_x.max(px);
                    max_y = max_y.max(py);
                }
                if max_x - min_x < 2 || max_y - min_y < 2 {
                    return false;
                }
                let bounds = (min_x, min_y, max_x, max_y);
                let local_poly: Vec<(i32, i32)> =
                    pts.into_iter().map(|(px, py)| (px - min_x, py - min_y)).collect();
                self.complete_capture_with_polygon(CaptureMode::FreeForm, bounds, local_poly, None);
                true
            }
            CaptureMode::Rectangular | CaptureMode::None => {
                if !self.capture_selection.is_dragging {
                    return false;
                }
                self.capture_selection.drag_current = (cx, cy);
                let Some((l, t, r, b)) = self.capture_selection.normalized_rect() else {
                    self.capture_selection.reset();
                    return false;
                };
                self.capture_selection.reset();
                if r - l < 2 || b - t < 2 {
                    return false;
                }
                self.complete_capture(CaptureMode::Rectangular, (l, t, r, b), None);
                true
            }
            CaptureMode::FullScreen => {
                self.capture_selection.reset();
                self.complete_capture(
                    CaptureMode::FullScreen,
                    (0, 0, self.desktop_width as i32, self.desktop_height as i32),
                    None,
                );
                true
            }
        }
    }

    /// Completes a capture selection and transitions into `AppPhase::Editor` (`CMain::SetInEditorMode`).
    pub fn complete_capture(
        &mut self,
        mode: CaptureMode,
        bounds: (i32, i32, i32, i32),
        source_url: Option<String>,
    ) {
        self.complete_capture_with_polygon(mode, bounds, Vec::new(), source_url);
    }

    fn complete_capture_with_polygon(
        &mut self,
        mode: CaptureMode,
        bounds: (i32, i32, i32, i32),
        freeform_polygon: Vec<(i32, i32)>,
        source_url: Option<String>,
    ) {
        let l = bounds.0.min(bounds.2);
        let t = bounds.1.min(bounds.3);
        let r = bounds.0.max(bounds.2);
        let b = bounds.1.max(bounds.3);
        let width = ((r - l).max(1)) as u32;
        let height = ((b - t).max(1)) as u32;
        let mut base_rgba = self.crop_desktop_rgba(l, t, width, height);
        if mode == CaptureMode::FreeForm && freeform_polygon.len() >= 3 {
            mask_outside_polygon(&mut base_rgba, width, height, &freeform_polygon);
        }
        let url = if self.options.display_url {
            source_url
        } else {
            None
        };
        self.snip = Some(SnipDocument {
            mode,
            bounds: (l, t, r, b),
            width,
            height,
            base_rgba,
            freeform_polygon,
            source_url: url,
            strokes: Vec::new(),
            dirty: true,
            default_name: "Capture".to_string(),
            last_saved_path: None,
        });
        self.undo_stack.clear();
        self.redo_stack.clear();
        self.active_stroke = None;
        self.erasing_drag = false;
        self.capture_selection.reset();
        self.delay_remaining_ms = 0;
        self.pending_delay_mode = None;
        self.open_dropdown = ToolbarDropdown::None;
        if self.options.auto_copy_to_clipboard {
            self.copy_snip_to_clipboard();
        }
        self.phase = AppPhase::Editor;
    }

    /// Copies the current snip (including annotations and optional selection border) to the clipboard.
    pub fn copy_snip_to_clipboard(&mut self) -> bool {
        let Some(snip) = self.snip.as_ref() else {
            return false;
        };
        let border = if self.options.show_capture_stroke {
            Some(self.options.capture_pen_color_bgr)
        } else {
            None
        };
        let rgba = snip.composite_rgba32(border);
        self.clipboard_rgba = Some((snip.width, snip.height, rgba));
        self.clipboard_has_snip = true;
        true
    }

    /// Applies an ink stroke or spatially erases intersecting strokes in `AppPhase::Editor`.
    pub fn draw_or_erase_stroke(&mut self, points: Vec<(i32, i32)>) -> bool {
        if self.phase != AppPhase::Editor || points.is_empty() {
            return false;
        }
        let Some(snip) = self.snip.as_mut() else {
            return false;
        };
        if self.active_pen == PenType::Eraser {
            let before = snip.strokes.len();
            if before == 0 {
                return false;
            }
            let snapshot = snip.strokes.clone();
            snip.strokes
                .retain(|stroke| !stroke_hit_by_eraser(stroke, &points, ERASER_HIT_RADIUS_PX));
            if snip.strokes.len() < before {
                self.undo_stack.push(snapshot);
                self.redo_stack.clear();
                snip.dirty = true;
                return true;
            }
            return false;
        }
        let snapshot = snip.strokes.clone();
        self.undo_stack.push(snapshot);
        self.redo_stack.clear();
        let id = self.next_stroke_id;
        self.next_stroke_id += 1;
        snip.strokes.push(InkStroke {
            id,
            props: self.current_ink_props,
            points,
        });
        snip.dirty = true;
        true
    }

    /// Undoes the most recent annotation draw or erase operation.
    pub fn undo_stroke(&mut self) -> bool {
        let Some(prev) = self.undo_stack.pop() else {
            return false;
        };
        let Some(snip) = self.snip.as_mut() else {
            return false;
        };
        self.redo_stack.push(std::mem::replace(&mut snip.strokes, prev));
        snip.dirty = true;
        true
    }

    /// Redoes the most recently undone annotation operation.
    pub fn redo_stroke(&mut self) -> bool {
        let Some(next) = self.redo_stack.pop() else {
            return false;
        };
        let Some(snip) = self.snip.as_mut() else {
            return false;
        };
        self.undo_stack.push(std::mem::replace(&mut snip.strokes, next));
        snip.dirty = true;
        true
    }

    /// Computes interactive toolbar button layout rectangles for the current phase and width.
    pub fn toolbar_buttons(&self, width: u32) -> Vec<ToolbarButtonRect> {
        let mut buttons = Vec::new();
        let w = width as i32;
        match self.phase {
            AppPhase::ToolbarIdle | AppPhase::CapturingOverlay => {
                let y = 6;
                let h = 24;
                let mut x = 8;
                let specs: &[(u32, &'static str, i32, bool, bool, bool)] = &[
                    (
                        IDTB_NEW,
                        "New",
                        50,
                        true,
                        self.phase == AppPhase::CapturingOverlay || self.is_delay_pending(),
                        false,
                    ),
                    (
                        IDTB_NEW_DROPDOWN,
                        "Mode",
                        58,
                        true,
                        self.open_dropdown == ToolbarDropdown::Mode,
                        true,
                    ),
                    (
                        IDTB_DELAY,
                        "Delay",
                        62,
                        true,
                        self.open_dropdown == ToolbarDropdown::Delay || self.delay_seconds > 0,
                        true,
                    ),
                    (
                        IDTB_CANCEL,
                        "Cancel",
                        58,
                        self.phase == AppPhase::CapturingOverlay || self.is_delay_pending(),
                        false,
                        false,
                    ),
                    (IDM_OPTIONS, "Options", 64, true, false, false),
                ];
                for &(cmd_id, label, bw, enabled, active, has_dropdown) in specs {
                    if x + bw <= w.max(bw + 8) {
                        buttons.push(ToolbarButtonRect {
                            cmd_id,
                            label,
                            x,
                            y,
                            w: bw,
                            h,
                            enabled,
                            active,
                            has_dropdown,
                        });
                    }
                    x += bw + 4;
                }
            }
            AppPhase::Editor => {
                let y = EDITOR_MENU_BAR_H + 4;
                let h = 24;
                let mut x = 8;
                let is_pen = matches!(
                    self.active_pen,
                    PenType::Red | PenType::Blue | PenType::Black | PenType::Custom
                );
                let specs: &[(u32, &'static str, i32, bool, bool, bool)] = &[
                    (IDM_NEW_SNIP, "New", 44, true, false, false),
                    (
                        IDTB_NEW_DROPDOWN,
                        "Mode",
                        52,
                        true,
                        self.open_dropdown == ToolbarDropdown::Mode,
                        true,
                    ),
                    (
                        IDTB_DELAY,
                        "Delay",
                        56,
                        true,
                        self.open_dropdown == ToolbarDropdown::Delay || self.delay_seconds > 0,
                        true,
                    ),
                    (IDM_SAVE_SNIP, "Save", 46, self.snip.is_some(), false, false),
                    (IDM_COPY, "Copy", 46, self.snip.is_some(), false, false),
                    (IDM_PEN_TOOLBAR, "Pen", 46, self.snip.is_some(), is_pen, true),
                    (
                        IDM_HIGHLIGHTER,
                        "Hilite",
                        54,
                        self.snip.is_some(),
                        self.active_pen == PenType::Highlighter,
                        false,
                    ),
                    (
                        IDM_ERASER,
                        "Eraser",
                        56,
                        self.snip.is_some(),
                        self.active_pen == PenType::Eraser,
                        false,
                    ),
                    (IDM_OPTIONS, "Opts", 46, true, false, false),
                ];
                for &(cmd_id, label, bw, enabled, active, has_dropdown) in specs {
                    if x + bw <= w.max(bw + 8) {
                        buttons.push(ToolbarButtonRect {
                            cmd_id,
                            label,
                            x,
                            y,
                            w: bw,
                            h,
                            enabled,
                            active,
                            has_dropdown,
                        });
                    }
                    x += bw + 4;
                }
            }
            AppPhase::Closed => {}
        }
        buttons
    }

    /// Computes popup dropdown item rectangles when a toolbar dropdown is open.
    pub fn dropdown_items(&self, width: u32) -> Vec<(u32, &'static str, i32, i32, i32, i32, bool)> {
        if self.open_dropdown == ToolbarDropdown::None {
            return Vec::new();
        }
        let buttons = self.toolbar_buttons(width);
        let anchor_cmd = match self.open_dropdown {
            ToolbarDropdown::Mode => IDTB_NEW_DROPDOWN,
            ToolbarDropdown::Delay => IDTB_DELAY,
            ToolbarDropdown::Pen => IDM_PEN_TOOLBAR,
            ToolbarDropdown::SendTo => IDM_SEND_EMAIL,
            ToolbarDropdown::None => return Vec::new(),
        };
        let (ax, ay) = buttons
            .iter()
            .find(|b| b.cmd_id == anchor_cmd)
            .map(|b| (b.x, b.y + b.h))
            .unwrap_or((8, 32));
        let item_w = 148;
        let item_h = 20;
        let mut out = Vec::new();
        match self.open_dropdown {
            ToolbarDropdown::Mode => {
                let entries = [
                    (IDM_MODE_FREEFORM, "Free-form Snip", self.options.capture_mode == CaptureMode::FreeForm),
                    (IDM_MODE_RECTANGULAR, "Rectangular Snip", self.options.capture_mode == CaptureMode::Rectangular),
                    (IDM_MODE_WINDOW, "Window Snip", self.options.capture_mode == CaptureMode::Window),
                    (IDM_MODE_FULLSCREEN, "Full-screen Snip", self.options.capture_mode == CaptureMode::FullScreen),
                ];
                for (i, &(id, lbl, checked)) in entries.iter().enumerate() {
                    out.push((id, lbl, ax, ay + (i as i32) * item_h, item_w, item_h, checked));
                }
            }
            ToolbarDropdown::Delay => {
                for (i, item) in MENU_DELAY_ITEMS.iter().enumerate() {
                    let checked = self.delay_seconds == i as u8;
                    out.push((
                        item.id,
                        item.text,
                        ax,
                        ay + (i as i32) * item_h,
                        110,
                        item_h,
                        checked,
                    ));
                }
            }
            ToolbarDropdown::Pen => {
                let entries = [
                    (IDM_PEN_RED, "Red Pen", self.active_pen == PenType::Red),
                    (IDM_PEN_BLUE, "Blue Pen", self.active_pen == PenType::Blue),
                    (IDM_PEN_BLACK, "Black Pen", self.active_pen == PenType::Black),
                    (IDM_PEN_CUSTOM, "Custom Pen", self.active_pen == PenType::Custom),
                    (IDM_CUSTOMIZE_PEN, "Customize...", false),
                ];
                for (i, &(id, lbl, checked)) in entries.iter().enumerate() {
                    out.push((id, lbl, ax, ay + (i as i32) * item_h, 124, item_h, checked));
                }
            }
            ToolbarDropdown::SendTo => {
                let entries = [
                    (IDM_SEND_EMAIL_RECIPIENT, "E-mail Recipient", self.options.send_to_mode == SendToMode::InlineHtml),
                    (IDM_SEND_EMAIL_ATTACHMENT, "E-mail Attachment", self.options.send_to_mode == SendToMode::Attachment),
                ];
                for (i, &(id, lbl, checked)) in entries.iter().enumerate() {
                    out.push((id, lbl, ax, ay + (i as i32) * item_h, 152, item_h, checked));
                }
            }
            ToolbarDropdown::None => {}
        }
        out
    }

    /// Computes the `(x, y, w, h)` destination rectangle where the current snip is displayed in Editor mode.
    pub fn editor_canvas_rect(&self, viewport_w: u32, viewport_h: u32) -> (i32, i32, i32, i32) {
        let top = EDITOR_MENU_BAR_H + EDITOR_TOOLBAR_H + 8;
        let footer = if self
            .snip
            .as_ref()
            .and_then(|s| s.source_url.as_ref())
            .is_some()
        {
            24
        } else {
            8
        };
        let avail_w = (viewport_w as i32 - 16).max(1);
        let avail_h = (viewport_h as i32 - top - footer).max(1);
        let Some(snip) = self.snip.as_ref() else {
            return (8, top, avail_w, avail_h);
        };
        let sw = snip.width.max(1) as i32;
        let sh = snip.height.max(1) as i32;
        let (dw, dh) = if sw <= avail_w && sh <= avail_h {
            (sw, sh)
        } else {
            let scale_w = avail_w as f32 / sw as f32;
            let scale_h = avail_h as f32 / sh as f32;
            let scale = scale_w.min(scale_h);
            (((sw as f32 * scale).round() as i32).max(1), ((sh as f32 * scale).round() as i32).max(1))
        };
        let dx = 8 + (avail_w - dw) / 2;
        let dy = top + (avail_h - dh) / 2;
        (dx, dy, dw, dh)
    }

    /// Dispatches a left mouse button press (`WM_LBUTTONDOWN`) in viewport coordinates.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32, viewport_w: u32, viewport_h: u32) -> bool {
        self.last_pointer = (x, y);
        if self.phase == AppPhase::Closed {
            return false;
        }
        // Check open dropdown popup first.
        if self.open_dropdown != ToolbarDropdown::None {
            let items = self.dropdown_items(viewport_w);
            for (cmd_id, _, ix, iy, iw, ih, _) in items {
                if x >= ix && x < ix + iw && y >= iy && y < iy + ih {
                    self.open_dropdown = ToolbarDropdown::None;
                    return self.wm_command(cmd_id);
                }
            }
            self.open_dropdown = ToolbarDropdown::None;
        }

        // Check toolbar buttons.
        let buttons = self.toolbar_buttons(viewport_w);
        for btn in buttons {
            if btn.enabled && x >= btn.x && x < btn.x + btn.w && y >= btn.y && y < btn.y + btn.h {
                return self.wm_command(btn.cmd_id);
            }
        }

        match self.phase {
            AppPhase::CapturingOverlay => self.begin_capture_drag(x, y),
            AppPhase::Editor => {
                if let Some((sx, sy)) = self.viewport_to_snip_coords(x, y, viewport_w, viewport_h) {
                    if self.active_pen == PenType::Eraser {
                        self.erasing_drag = true;
                        let _ = self.draw_or_erase_stroke(vec![(sx, sy)]);
                        return true;
                    }
                    let id = self.next_stroke_id;
                    self.next_stroke_id += 1;
                    self.active_stroke = Some(InkStroke {
                        id,
                        props: self.current_ink_props,
                        points: vec![(sx, sy)],
                    });
                    return true;
                }
                false
            }
            AppPhase::ToolbarIdle | AppPhase::Closed => false,
        }
    }

    /// Dispatches a mouse move (`WM_MOUSEMOVE`) in viewport coordinates.
    pub fn wm_mousemove(&mut self, x: i32, y: i32, viewport_w: u32, viewport_h: u32) -> bool {
        self.last_pointer = (x, y);
        match self.phase {
            AppPhase::CapturingOverlay => self.update_capture_drag(x, y),
            AppPhase::Editor => {
                if self.erasing_drag {
                    if let Some((sx, sy)) = self.viewport_to_snip_coords(x, y, viewport_w, viewport_h)
                    {
                        return self.draw_or_erase_stroke(vec![(sx, sy)]);
                    }
                    return false;
                }
                if self.active_stroke.is_some() {
                    if let Some((sx, sy)) = self.viewport_to_snip_coords(x, y, viewport_w, viewport_h)
                    {
                        if let Some(stroke) = self.active_stroke.as_mut() {
                            if stroke.points.last().copied() != Some((sx, sy)) {
                                stroke.points.push((sx, sy));
                            }
                            return true;
                        }
                    }
                }
                false
            }
            AppPhase::ToolbarIdle | AppPhase::Closed => false,
        }
    }

    /// Dispatches a left mouse button release (`WM_LBUTTONUP`) in viewport coordinates.
    pub fn wm_lbuttonup(&mut self, x: i32, y: i32, viewport_w: u32, viewport_h: u32) -> bool {
        self.last_pointer = (x, y);
        match self.phase {
            AppPhase::CapturingOverlay => self.end_capture_drag(x, y),
            AppPhase::Editor => {
                if self.erasing_drag {
                    self.erasing_drag = false;
                    return true;
                }
                if let Some(mut stroke) = self.active_stroke.take() {
                    if let Some((sx, sy)) = self.viewport_to_snip_coords(x, y, viewport_w, viewport_h)
                    {
                        if stroke.points.last().copied() != Some((sx, sy)) {
                            stroke.points.push((sx, sy));
                        }
                    }
                    if let Some(snip) = self.snip.as_mut() {
                        self.undo_stack.push(snip.strokes.clone());
                        self.redo_stack.clear();
                        snip.strokes.push(stroke);
                        snip.dirty = true;
                        return true;
                    }
                }
                false
            }
            AppPhase::ToolbarIdle | AppPhase::Closed => false,
        }
    }

    /// Dispatches a keyboard press (`WM_KEYDOWN`) using authentic accelerator tables and shortcuts.
    pub fn wm_keydown(&mut self, vk: u16, ctrl: bool, alt: bool) -> bool {
        if vk == 0x1B {
            if self.active_dialog.is_some() {
                self.active_dialog = None;
                return true;
            }
            if self.open_dropdown != ToolbarDropdown::None {
                self.open_dropdown = ToolbarDropdown::None;
                return true;
            }
            if self.phase == AppPhase::CapturingOverlay || self.is_delay_pending() {
                self.cancel_capture();
                return true;
            }
        }
        if ctrl && !alt && self.phase == AppPhase::Editor {
            if vk == 0x5A {
                return self.undo_stroke();
            }
            if vk == 0x59 {
                return self.redo_stroke();
            }
        }
        let mut virt: u16 = 0x01; // FVIRTKEY
        if ctrl {
            virt |= 0x08; // FCONTROL
        }
        if alt {
            virt |= 0x10; // FALT
        }
        if let Some(cmd) = self.translate_accelerator(virt, vk) {
            return self.wm_command(cmd as u32);
        }
        false
    }

    /// Renders the complete Snipping Tool UI (toolbar, capture overlay, or annotated editor)
    /// into a fresh RGBA32 buffer of `width * height * 4` bytes.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = vec![0u8; (width as usize) * (height as usize) * 4];
        self.render_rgba32_into(&mut buf, width, height);
        buf
    }

    /// Renders the complete Snipping Tool UI into an existing RGBA32 buffer.
    pub fn render_rgba32_into(&self, buf: &mut [u8], width: u32, height: u32) {
        let expected = (width as usize) * (height as usize) * 4;
        if width == 0 || height == 0 || buf.len() < expected {
            return;
        }
        match self.phase {
            AppPhase::Closed => {
                fill_rect_rgba32(buf, width, height, 0, 0, width as i32, height as i32, [0xF0, 0xF0, 0xF0, 0xFF]);
            }
            AppPhase::ToolbarIdle => {
                self.render_toolbar_idle(buf, width, height);
            }
            AppPhase::CapturingOverlay => {
                self.render_capture_overlay(buf, width, height);
            }
            AppPhase::Editor => {
                self.render_editor(buf, width, height);
            }
        }
        if self.open_dropdown != ToolbarDropdown::None && self.phase != AppPhase::Closed {
            self.render_dropdown(buf, width, height);
        }
        if let Some(dlg) = self.active_dialog.as_ref() {
            let dw = (dlg.client_size.w.max(1) as u32).min(width);
            let dh = (dlg.client_size.h.max(1) as u32).min(height);
            let dlg_px = dlg.render_rgba32(dw, dh, [0xF0, 0xF0, 0xF0, 0xFF]);
            let ox = ((width as i32) - (dw as i32)) / 2;
            let oy = ((height as i32) - (dh as i32)) / 2;
            blit_rgba32(buf, width, height, ox, oy, &dlg_px, dw, dh);
            draw_rect_outline_rgba32(buf, width, height, ox, oy, dw as i32, dh as i32, [0x3C, 0x7F, 0xB1, 0xFF], 2);
        }
    }

    /// Translates an accelerator key against `ACCEL_EDITOR` (0x403) or `ACCEL_TOOLBAR` (0x404)
    /// matching `CMain::Run` (0x1001696).
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let table = match self.phase {
            AppPhase::Editor => ACCEL_EDITOR,
            AppPhase::ToolbarIdle | AppPhase::CapturingOverlay => ACCEL_TOOLBAR,
            AppPhase::Closed => return None,
        };
        table
            .iter()
            .find(|a| a.virt == virt && a.key == key)
            .map(|a| a.cmd)
    }

    fn select_capture_mode(&mut self, mode: CaptureMode) {
        self.options.capture_mode = mode;
        self.start_capture(mode);
    }

    fn start_capture(&mut self, mode: CaptureMode) {
        if self.delay_seconds > 0 {
            self.delay_remaining_ms = (self.delay_seconds as u32) * 1000;
            self.pending_delay_mode = Some(mode);
            self.phase = AppPhase::ToolbarIdle;
            self.instruction_text = format!(
                "Waiting {} {} before capture...",
                self.delay_seconds,
                if self.delay_seconds == 1 { "second" } else { "seconds" }
            );
            return;
        }
        self.launch_capture_now(mode);
    }

    fn launch_capture_now(&mut self, mode: CaptureMode) {
        self.capture_selection.reset();
        if mode == CaptureMode::FullScreen {
            self.complete_capture(
                CaptureMode::FullScreen,
                (0, 0, self.desktop_width as i32, self.desktop_height as i32),
                None,
            );
        } else {
            self.phase = AppPhase::CapturingOverlay;
            self.instruction_text = mode.instruction_text().to_string();
        }
    }

    fn viewport_to_snip_coords(
        &self,
        vx: i32,
        vy: i32,
        viewport_w: u32,
        viewport_h: u32,
    ) -> Option<(i32, i32)> {
        let snip = self.snip.as_ref()?;
        let (cx, cy, cw, ch) = self.editor_canvas_rect(viewport_w, viewport_h);
        if vx < cx || vx >= cx + cw || vy < cy || vy >= cy + ch {
            return None;
        }
        let sx = ((vx - cx) as i64 * snip.width as i64 / cw.max(1) as i64) as i32;
        let sy = ((vy - cy) as i64 * snip.height as i64 / ch.max(1) as i64) as i32;
        Some((
            sx.clamp(0, (snip.width as i32 - 1).max(0)),
            sy.clamp(0, (snip.height as i32 - 1).max(0)),
        ))
    }

    fn sample_desktop_pixel(&self, x: i32, y: i32) -> [u8; 4] {
        let cx = x.clamp(0, (self.desktop_width as i32 - 1).max(0)) as u32;
        let cy = y.clamp(0, (self.desktop_height as i32 - 1).max(0)) as u32;
        if let Some(rgba) = self.desktop_rgba.as_ref() {
            let idx = ((cy as usize) * (self.desktop_width as usize) + (cx as usize)) * 4;
            if idx + 3 < rgba.len() {
                return [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]];
            }
        }
        // Procedural Windows 7 Aero desktop + sample windows.
        for win in self.desktop_windows.iter().rev() {
            let (l, t, r, b) = win.bounds;
            if x >= l && x < r && y >= t && y < b {
                if y < t + 26 {
                    // Aero title bar gradient.
                    return [0xB9, 0xD1, 0xEA, 0xFF];
                }
                if x == l || x == r - 1 || y == b - 1 {
                    return [0x64, 0x87, 0xA8, 0xFF];
                }
                return [0xFF, 0xFF, 0xFF, 0xFF];
            }
        }
        // Subtle blue Aero wallpaper gradient.
        let gy = ((cy * 100) / self.desktop_height.max(1)) as u8;
        [
            0x28u8.saturating_add(gy / 3),
            0x6Cu8.saturating_add(gy / 2),
            0xB2u8.saturating_add(gy / 4),
            0xFF,
        ]
    }

    fn crop_desktop_rgba(&self, left: i32, top: i32, width: u32, height: u32) -> Vec<u8> {
        let mut out = vec![0u8; (width as usize) * (height as usize) * 4];
        for row in 0..height {
            let sy = top + row as i32;
            for col in 0..width {
                let sx = left + col as i32;
                let px = self.sample_desktop_pixel(sx, sy);
                let idx = ((row as usize) * (width as usize) + (col as usize)) * 4;
                out[idx..idx + 4].copy_from_slice(&px);
            }
        }
        out
    }

    fn render_toolbar_idle(&self, buf: &mut [u8], width: u32, height: u32) {
        fill_rect_rgba32(buf, width, height, 0, 0, width as i32, height as i32, [0xF0, 0xF0, 0xF0, 0xFF]);
        // Top toolbar band.
        fill_rect_rgba32(buf, width, height, 0, 0, width as i32, 36, [0xE6, 0xEC, 0xF5, 0xFF]);
        fill_rect_rgba32(buf, width, height, 0, 35, width as i32, 1, [0xB8, 0xC6, 0xD9, 0xFF]);
        self.render_toolbar_buttons(buf, width, height);

        if self.options.display_snip_instructions || self.is_delay_pending() {
            let box_x = 8;
            let box_y = 42;
            let box_w = (width as i32 - 16).max(16);
            let box_h = (height as i32 - 50).max(20);
            let box_bg = if self.is_delay_pending() {
                [0xFF, 0xFB, 0xE6, 0xFF]
            } else {
                [0xFF, 0xFF, 0xFF, 0xFF]
            };
            fill_rect_rgba32(buf, width, height, box_x, box_y, box_w, box_h, box_bg);
            draw_rect_outline_rgba32(buf, width, height, box_x, box_y, box_w, box_h, [0xAB, 0xAD, 0xB3, 0xFF], 1);
            draw_text_5x7(
                buf,
                width,
                height,
                box_x + 8,
                box_y + 10,
                &self.instruction_text,
                [0x1E, 0x1E, 0x1E, 0xFF],
                box_w - 16,
            );
            let mode_label = match self.options.capture_mode {
                CaptureMode::FreeForm => "Mode: Free-form",
                CaptureMode::Rectangular => "Mode: Rectangular",
                CaptureMode::Window => "Mode: Window",
                CaptureMode::FullScreen => "Mode: Full-screen",
                CaptureMode::None => "Mode: None",
            };
            let delay_label = if self.delay_seconds == 0 {
                "Delay: None".to_string()
            } else {
                format!("Delay: {}s", self.delay_seconds)
            };
            let status_line = format!("{} | {}", mode_label, delay_label);
            draw_text_5x7(
                buf,
                width,
                height,
                box_x + 8,
                box_y + 26,
                &status_line,
                [0x4A, 0x5B, 0x70, 0xFF],
                box_w - 16,
            );
        }
    }

    fn render_capture_overlay(&self, buf: &mut [u8], width: u32, height: u32) {
        let veil = self.options.capture_window_visible;
        let sel_rect = match self.options.capture_mode {
            CaptureMode::Window => self
                .capture_selection
                .hovered_window_idx
                .and_then(|i| self.desktop_windows.get(i))
                .map(|w| w.bounds),
            CaptureMode::Rectangular | CaptureMode::None => self.capture_selection.normalized_rect(),
            _ => None,
        };
        let freeform_pts = if self.options.capture_mode == CaptureMode::FreeForm
            && self.capture_selection.freeform_points.len() >= 3
        {
            Some(self.capture_selection.freeform_points.as_slice())
        } else {
            None
        };

        for y in 0..height {
            let iy = y as i32;
            for x in 0..width {
                let ix = x as i32;
                let mut px = self.sample_desktop_pixel(ix, iy);
                let inside = if let Some((l, t, r, b)) = sel_rect {
                    ix >= l && ix < r && iy >= t && iy < b
                } else if let Some(poly) = freeform_pts {
                    point_in_polygon(ix, iy, poly)
                } else {
                    false
                };
                if veil && !inside {
                    // Authentic Windows 7 Snipping Tool frosty white overlay veil.
                    px[0] = ((px[0] as u16 + 0xFF) / 2) as u8;
                    px[1] = ((px[1] as u16 + 0xFF) / 2) as u8;
                    px[2] = ((px[2] as u16 + 0xFF) / 2) as u8;
                    px[3] = 0xFF;
                }
                let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
                buf[idx..idx + 4].copy_from_slice(&px);
            }
        }

        let ink_rgba = bgr_to_rgba(self.options.capture_pen_color_bgr, 0xFF);
        if let Some((l, t, r, b)) = sel_rect {
            draw_rect_outline_rgba32(buf, width, height, l, t, r - l, b - t, ink_rgba, 2);
        } else if self.options.capture_mode == CaptureMode::FreeForm
            && self.capture_selection.freeform_points.len() >= 2
        {
            draw_polyline_rgba32(
                buf,
                width,
                height,
                &self.capture_selection.freeform_points,
                ink_rgba,
                2,
                false,
            );
        }

        // Crosshair cursor indicator at last pointer.
        let (px, py) = self.last_pointer;
        fill_rect_rgba32(buf, width, height, px - 6, py, 13, 1, [0x00, 0x00, 0x00, 0xFF]);
        fill_rect_rgba32(buf, width, height, px, py - 6, 1, 13, [0x00, 0x00, 0x00, 0xFF]);

        // Floating toolbar pill at top.
        fill_rect_rgba32(buf, width, height, 0, 0, width as i32, 36, [0xE6, 0xEC, 0xF5, 0xFF]);
        fill_rect_rgba32(buf, width, height, 0, 35, width as i32, 1, [0x99, 0xB4, 0xD1, 0xFF]);
        self.render_toolbar_buttons(buf, width, height);
    }

    fn render_editor(&self, buf: &mut [u8], width: u32, height: u32) {
        // Menu bar.
        fill_rect_rgba32(buf, width, height, 0, 0, width as i32, EDITOR_MENU_BAR_H, [0xF5, 0xF6, 0xF7, 0xFF]);
        fill_rect_rgba32(buf, width, height, 0, EDITOR_MENU_BAR_H - 1, width as i32, 1, [0xD9, 0xD9, 0xD9, 0xFF]);
        draw_text_5x7(
            buf,
            width,
            height,
            8,
            6,
            "File   Edit   Tools   Help",
            [0x1E, 0x1E, 0x1E, 0xFF],
            width as i32 - 16,
        );

        // Editor toolbar strip.
        fill_rect_rgba32(
            buf,
            width,
            height,
            0,
            EDITOR_MENU_BAR_H,
            width as i32,
            EDITOR_TOOLBAR_H,
            [0xE6, 0xEC, 0xF5, 0xFF],
        );
        fill_rect_rgba32(
            buf,
            width,
            height,
            0,
            EDITOR_MENU_BAR_H + EDITOR_TOOLBAR_H - 1,
            width as i32,
            1,
            [0xB8, 0xC6, 0xD9, 0xFF],
        );
        self.render_toolbar_buttons(buf, width, height);

        // Workspace backdrop.
        let ws_top = EDITOR_MENU_BAR_H + EDITOR_TOOLBAR_H;
        fill_rect_rgba32(
            buf,
            width,
            height,
            0,
            ws_top,
            width as i32,
            (height as i32 - ws_top).max(0),
            [0xE9, 0xEC, 0xF1, 0xFF],
        );

        if let Some(snip) = self.snip.as_ref() {
            let border = if self.options.show_capture_stroke {
                Some(self.options.capture_pen_color_bgr)
            } else {
                None
            };
            let mut composited = snip.composite_rgba32(border);
            if let Some(live) = self.active_stroke.as_ref() {
                rasterize_ink_stroke(&mut composited, snip.width, snip.height, live);
            }
            let (cx, cy, cw, ch) = self.editor_canvas_rect(width, height);
            // Subtle drop shadow around snip canvas.
            fill_rect_rgba32(buf, width, height, cx + 2, cy + 2, cw, ch, [0xB0, 0xB8, 0xC4, 0xFF]);
            blit_scaled_rgba32(
                buf,
                width,
                height,
                cx,
                cy,
                cw as u32,
                ch as u32,
                &composited,
                snip.width,
                snip.height,
            );
            if let Some(url) = snip.source_url.as_ref() {
                draw_text_5x7(
                    buf,
                    width,
                    height,
                    cx,
                    cy + ch + 6,
                    url,
                    [0x00, 0x66, 0xCC, 0xFF],
                    cw.max(120),
                );
            }
        }
    }

    fn render_toolbar_buttons(&self, buf: &mut [u8], width: u32, height: u32) {
        let buttons = self.toolbar_buttons(width);
        for btn in buttons {
            let bg = if !btn.enabled {
                [0xE4, 0xE7, 0xEC, 0xFF]
            } else if btn.active {
                [0xC2, 0xDC, 0xF7, 0xFF]
            } else {
                [0xF4, 0xF7, 0xFC, 0xFF]
            };
            let border = if btn.active {
                [0x33, 0x99, 0xFF, 0xFF]
            } else if btn.enabled {
                [0x8C, 0xA4, 0xC2, 0xFF]
            } else {
                [0xC0, 0xC6, 0xCE, 0xFF]
            };
            let text_col = if btn.enabled {
                [0x1A, 0x1A, 0x1A, 0xFF]
            } else {
                [0x88, 0x88, 0x88, 0xFF]
            };
            fill_rect_rgba32(buf, width, height, btn.x, btn.y, btn.w, btn.h, bg);
            draw_rect_outline_rgba32(buf, width, height, btn.x, btn.y, btn.w, btn.h, border, 1);

            // Show active ink color swatch bar under Pen or Highlighter button.
            if btn.cmd_id == IDM_PEN_TOOLBAR {
                let pen_props = Self::compute_ink_props(&self.options, self.last_non_eraser_pen);
                let swatch = bgr_to_rgba(pen_props.color_bgr, 0xFF);
                fill_rect_rgba32(buf, width, height, btn.x + 4, btn.y + btn.h - 4, btn.w - 8, 2, swatch);
            } else if btn.cmd_id == IDM_HIGHLIGHTER {
                let swatch = bgr_to_rgba(HIGHLIGHTER_COLOR_BGR, 0xFF);
                fill_rect_rgba32(buf, width, height, btn.x + 4, btn.y + btn.h - 4, btn.w - 8, 2, swatch);
            }

            draw_text_5x7(
                buf,
                width,
                height,
                btn.x + 5,
                btn.y + 8,
                btn.label,
                text_col,
                btn.w - 10,
            );
            if btn.has_dropdown {
                // Crisp down-arrow indicator on right edge.
                let ax = btn.x + btn.w - 9;
                let ay = btn.y + 10;
                fill_rect_rgba32(buf, width, height, ax, ay, 5, 1, text_col);
                fill_rect_rgba32(buf, width, height, ax + 1, ay + 1, 3, 1, text_col);
                fill_rect_rgba32(buf, width, height, ax + 2, ay + 2, 1, 1, text_col);
            }
        }
    }

    fn render_dropdown(&self, buf: &mut [u8], width: u32, height: u32) {
        let items = self.dropdown_items(width);
        if items.is_empty() {
            return;
        }
        let (_, _, x0, y0, iw, ih, _) = items[0];
        let total_h = ih * (items.len() as i32);
        fill_rect_rgba32(buf, width, height, x0 + 2, y0 + 2, iw, total_h, [0x90, 0x98, 0xA4, 0xFF]);
        fill_rect_rgba32(buf, width, height, x0, y0, iw, total_h, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_rect_outline_rgba32(buf, width, height, x0, y0, iw, total_h, [0x82, 0x87, 0x90, 0xFF], 1);
        for (_, label, ix, iy, w, h, checked) in items {
            if checked {
                fill_rect_rgba32(buf, width, height, ix + 2, iy + 2, w - 4, h - 4, [0xD9, 0xEC, 0xFF, 0xFF]);
                fill_rect_rgba32(buf, width, height, ix + 6, iy + 8, 4, 4, [0x00, 0x5A, 0x9E, 0xFF]);
            }
            draw_text_5x7(
                buf,
                width,
                height,
                ix + 16,
                iy + 6,
                label,
                [0x1E, 0x1E, 0x1E, 0xFF],
                w - 20,
            );
        }
    }

    fn set_pen(&mut self, pen: PenType) {
        self.active_pen = pen;
        if pen != PenType::Eraser && pen != PenType::Highlighter {
            self.last_non_eraser_pen = pen;
            self.options.markup_pen = pen;
        }
        if pen != PenType::Eraser {
            self.current_ink_props = Self::compute_ink_props(&self.options, pen);
        }
    }

    fn compute_ink_props(options: &SnippingOptions, pen: PenType) -> InkDrawingProps {
        // Exact property mapping from CEditor::SetPen (0x10097CD).
        let default_width = 0.5_f32;
        match pen {
            PenType::Red => InkDrawingProps {
                color_bgr: get_color_bgr(9),
                width_mm: default_width,
                height_mm: default_width,
                is_highlighter: false,
                tip: InkPenTip::Ball,
            },
            PenType::Blue => InkDrawingProps {
                color_bgr: get_color_bgr(12),
                width_mm: default_width,
                height_mm: default_width,
                is_highlighter: false,
                tip: InkPenTip::Ball,
            },
            PenType::Black => InkDrawingProps {
                color_bgr: get_color_bgr(0),
                width_mm: default_width,
                height_mm: default_width,
                is_highlighter: false,
                tip: InkPenTip::Ball,
            },
            PenType::Custom => InkDrawingProps {
                color_bgr: options.custom_pen_color_bgr,
                width_mm: options.custom_pen_thickness_mm,
                height_mm: options.custom_pen_thickness_mm,
                is_highlighter: false,
                tip: options.custom_pen_tip_choice.to_ink_tip(),
            },
            PenType::Highlighter => InkDrawingProps {
                color_bgr: HIGHLIGHTER_COLOR_BGR,
                width_mm: HIGHLIGHTER_WIDTH_MM,
                height_mm: HIGHLIGHTER_HEIGHT_MM,
                is_highlighter: true,
                tip: InkPenTip::Rectangle,
            },
            PenType::Eraser => InkDrawingProps {
                color_bgr: 0,
                width_mm: default_width,
                height_mm: default_width,
                is_highlighter: false,
                tip: InkPenTip::Ball,
            },
        }
    }

    fn send_email(&mut self, mode: SendToMode) {
        if let Some(snip) = self.snip.as_ref() {
            self.last_email_action = Some((mode, snip.default_name.clone()));
        }
    }

    fn color_name(color_type: u32) -> &'static str {
        G_COLOR_MAP
            .iter()
            .find(|c| c.color_type == color_type)
            .map(|c| c.name)
            .unwrap_or("Black")
    }

    fn thickness_name(thickness_type: u32) -> &'static str {
        match thickness_type {
            0 => "Fine tip",
            1 => "Medium tip",
            2 => "Thick tip",
            _ => "Medium tip",
        }
    }

    fn tip_name(tip: PenTipChoice) -> &'static str {
        match tip {
            PenTipChoice::Round => "Round tip",
            PenTipChoice::Chisel => "Chisel tip",
        }
    }

    fn set_checked(tree: &mut RecompDialogTree, id: u32, checked: bool) {
        if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == id) {
            c.checked = checked;
        }
    }

    fn toggle_checked(tree: &mut RecompDialogTree, id: u32) {
        if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == id) {
            c.checked = !c.checked;
        }
    }

    fn is_checked(tree: &RecompDialogTree, id: u32) -> bool {
        tree.children
            .iter()
            .find(|c| c.control_id == id)
            .map(|c| c.checked)
            .unwrap_or(false)
    }
}

const EDITOR_MENU_BAR_H: i32 = 20;
const EDITOR_TOOLBAR_H: i32 = 32;
const ERASER_HIT_RADIUS_PX: f32 = 8.0;

fn default_desktop_windows() -> Vec<DesktopWindowRect> {
    vec![
        DesktopWindowRect {
            hwnd: 0x0001_0100,
            title: "Untitled - Notepad".to_string(),
            bounds: (80, 70, 560, 420),
        },
        DesktopWindowRect {
            hwnd: 0x0001_0200,
            title: "Calculator".to_string(),
            bounds: (620, 120, 880, 440),
        },
        DesktopWindowRect {
            hwnd: 0x0001_0300,
            title: "Libraries".to_string(),
            bounds: (300, 200, 1020, 620),
        },
    ]
}

fn bgr_to_rgba(bgr: u32, alpha: u8) -> [u8; 4] {
    let r = (bgr & 0xFF) as u8;
    let g = ((bgr >> 8) & 0xFF) as u8;
    let b = ((bgr >> 16) & 0xFF) as u8;
    [r, g, b, alpha]
}

fn point_in_polygon(x: i32, y: i32, poly: &[(i32, i32)]) -> bool {
    if poly.len() < 3 {
        return false;
    }
    let mut inside = false;
    let px = x as f32 + 0.5;
    let py = y as f32 + 0.5;
    let mut j = poly.len() - 1;
    for i in 0..poly.len() {
        let (xi, yi) = (poly[i].0 as f32, poly[i].1 as f32);
        let (xj, yj) = (poly[j].0 as f32, poly[j].1 as f32);
        let intersects = ((yi > py) != (yj > py))
            && (px < (xj - xi) * (py - yi) / ((yj - yi) + 1e-6) + xi);
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn mask_outside_polygon(rgba: &mut [u8], width: u32, height: u32, poly: &[(i32, i32)]) {
    for y in 0..height {
        for x in 0..width {
            if !point_in_polygon(x as i32, y as i32, poly) {
                let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
                if idx + 3 < rgba.len() {
                    rgba[idx..idx + 4].copy_from_slice(&[0xFF, 0xFF, 0xFF, 0xFF]);
                }
            }
        }
    }
}

fn point_to_segment_dist_sq(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let dx = bx - ax;
    let dy = by - ay;
    let len_sq = dx * dx + dy * dy;
    if len_sq <= 1e-6 {
        let ex = px - ax;
        let ey = py - ay;
        return ex * ex + ey * ey;
    }
    let t = (((px - ax) * dx + (py - ay) * dy) / len_sq).clamp(0.0, 1.0);
    let proj_x = ax + t * dx;
    let proj_y = ay + t * dy;
    let ex = px - proj_x;
    let ey = py - proj_y;
    ex * ex + ey * ey
}

fn stroke_hit_by_eraser(stroke: &InkStroke, eraser_pts: &[(i32, i32)], base_radius: f32) -> bool {
    if stroke.points.is_empty() || eraser_pts.is_empty() {
        return false;
    }
    let stroke_half_px = (stroke.props.width_mm.max(stroke.props.height_mm) * 96.0 / 25.4) * 0.5;
    let thresh = base_radius + stroke_half_px;
    let thresh_sq = thresh * thresh;

    for &(ex, ey) in eraser_pts {
        let efx = ex as f32;
        let efy = ey as f32;
        if stroke.points.len() == 1 {
            let (sx, sy) = stroke.points[0];
            let dx = efx - sx as f32;
            let dy = efy - sy as f32;
            if dx * dx + dy * dy <= thresh_sq {
                return true;
            }
        } else {
            for seg in stroke.points.windows(2) {
                let (ax, ay) = seg[0];
                let (bx, by) = seg[1];
                if point_to_segment_dist_sq(efx, efy, ax as f32, ay as f32, bx as f32, by as f32)
                    <= thresh_sq
                {
                    return true;
                }
            }
        }
    }
    false
}

fn stamp_brush(
    buf: &mut [u8],
    width: u32,
    height: u32,
    cx: i32,
    cy: i32,
    rx: i32,
    ry: i32,
    color: [u8; 4],
    tip: InkPenTip,
    is_highlighter: bool,
) {
    let min_x = (cx - rx).max(0);
    let max_x = (cx + rx).min(width as i32 - 1);
    let min_y = (cy - ry).max(0);
    let max_y = (cy + ry).min(height as i32 - 1);
    let rx_f = rx.max(1) as f32;
    let ry_f = ry.max(1) as f32;
    for y in min_y..=max_y {
        for x in min_x..=max_x {
            if tip == InkPenTip::Ball {
                let dx = (x - cx) as f32 / rx_f;
                let dy = (y - cy) as f32 / ry_f;
                if dx * dx + dy * dy > 1.0 {
                    continue;
                }
            }
            let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
            if idx + 3 >= buf.len() {
                continue;
            }
            if is_highlighter {
                // Multiply blend preserves dark text while tinting light areas yellow.
                buf[idx] = ((buf[idx] as u16 * color[0] as u16) / 255) as u8;
                buf[idx + 1] = ((buf[idx + 1] as u16 * color[1] as u16) / 255) as u8;
                buf[idx + 2] = ((buf[idx + 2] as u16 * color[2] as u16) / 255) as u8;
                buf[idx + 3] = 0xFF;
            } else {
                buf[idx..idx + 4].copy_from_slice(&color);
            }
        }
    }
}

fn rasterize_ink_stroke(buf: &mut [u8], width: u32, height: u32, stroke: &InkStroke) {
    if stroke.points.is_empty() || width == 0 || height == 0 {
        return;
    }
    let color = bgr_to_rgba(stroke.props.color_bgr, 0xFF);
    let rx = ((stroke.props.width_mm * 96.0 / 25.4) * 0.5).round().max(1.0) as i32;
    let ry = ((stroke.props.height_mm * 96.0 / 25.4) * 0.5).round().max(1.0) as i32;

    if stroke.points.len() == 1 {
        let (x, y) = stroke.points[0];
        stamp_brush(
            buf,
            width,
            height,
            x,
            y,
            rx,
            ry,
            color,
            stroke.props.tip,
            stroke.props.is_highlighter,
        );
        return;
    }

    for seg in stroke.points.windows(2) {
        let (x0, y0) = seg[0];
        let (x1, y1) = seg[1];
        let steps = (x1 - x0).abs().max((y1 - y0).abs()).max(1);
        for s in 0..=steps {
            let x = x0 + ((x1 - x0) * s) / steps;
            let y = y0 + ((y1 - y0) * s) / steps;
            stamp_brush(
                buf,
                width,
                height,
                x,
                y,
                rx,
                ry,
                color,
                stroke.props.tip,
                stroke.props.is_highlighter,
            );
        }
    }
}

fn fill_rect_rgba32(
    buf: &mut [u8],
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    color: [u8; 4],
) {
    if w <= 0 || h <= 0 {
        return;
    }
    let x0 = x.max(0).min(width as i32);
    let y0 = y.max(0).min(height as i32);
    let x1 = (x + w).max(0).min(width as i32);
    let y1 = (y + h).max(0).min(height as i32);
    for py in y0..y1 {
        let row_base = (py as usize) * (width as usize) * 4;
        for px in x0..x1 {
            let idx = row_base + (px as usize) * 4;
            if idx + 3 < buf.len() {
                buf[idx..idx + 4].copy_from_slice(&color);
            }
        }
    }
}

fn draw_rect_outline_rgba32(
    buf: &mut [u8],
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    color: [u8; 4],
    thickness: i32,
) {
    if w <= 0 || h <= 0 || thickness <= 0 {
        return;
    }
    let t = thickness.min(w).min(h);
    fill_rect_rgba32(buf, width, height, x, y, w, t, color);
    fill_rect_rgba32(buf, width, height, x, y + h - t, w, t, color);
    fill_rect_rgba32(buf, width, height, x, y, t, h, color);
    fill_rect_rgba32(buf, width, height, x + w - t, y, t, h, color);
}

fn draw_polyline_rgba32(
    buf: &mut [u8],
    width: u32,
    height: u32,
    points: &[(i32, i32)],
    color: [u8; 4],
    radius: i32,
    closed: bool,
) {
    if points.len() < 2 {
        return;
    }
    let count = if closed { points.len() } else { points.len() - 1 };
    for i in 0..count {
        let (x0, y0) = points[i];
        let (x1, y1) = points[(i + 1) % points.len()];
        let steps = (x1 - x0).abs().max((y1 - y0).abs()).max(1);
        for s in 0..=steps {
            let x = x0 + ((x1 - x0) * s) / steps;
            let y = y0 + ((y1 - y0) * s) / steps;
            fill_rect_rgba32(
                buf,
                width,
                height,
                x - radius / 2,
                y - radius / 2,
                radius.max(1),
                radius.max(1),
                color,
            );
        }
    }
}

fn blit_rgba32(
    dst: &mut [u8],
    dst_w: u32,
    dst_h: u32,
    dx: i32,
    dy: i32,
    src: &[u8],
    src_w: u32,
    src_h: u32,
) {
    for sy in 0..src_h {
        let ty = dy + sy as i32;
        if ty < 0 || ty >= dst_h as i32 {
            continue;
        }
        for sx in 0..src_w {
            let tx = dx + sx as i32;
            if tx < 0 || tx >= dst_w as i32 {
                continue;
            }
            let s_idx = ((sy as usize) * (src_w as usize) + (sx as usize)) * 4;
            let d_idx = ((ty as usize) * (dst_w as usize) + (tx as usize)) * 4;
            if s_idx + 3 < src.len() && d_idx + 3 < dst.len() {
                dst[d_idx..d_idx + 4].copy_from_slice(&src[s_idx..s_idx + 4]);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn blit_scaled_rgba32(
    dst: &mut [u8],
    dst_w: u32,
    dst_h: u32,
    dx: i32,
    dy: i32,
    dw: u32,
    dh: u32,
    src: &[u8],
    src_w: u32,
    src_h: u32,
) {
    if dw == 0 || dh == 0 || src_w == 0 || src_h == 0 {
        return;
    }
    for row in 0..dh {
        let ty = dy + row as i32;
        if ty < 0 || ty >= dst_h as i32 {
            continue;
        }
        let sy = ((row as u64 * src_h as u64) / dh as u64).min(src_h as u64 - 1) as usize;
        for col in 0..dw {
            let tx = dx + col as i32;
            if tx < 0 || tx >= dst_w as i32 {
                continue;
            }
            let sx = ((col as u64 * src_w as u64) / dw as u64).min(src_w as u64 - 1) as usize;
            let s_idx = (sy * (src_w as usize) + sx) * 4;
            let d_idx = ((ty as usize) * (dst_w as usize) + (tx as usize)) * 4;
            if s_idx + 3 < src.len() && d_idx + 3 < dst.len() {
                dst[d_idx..d_idx + 4].copy_from_slice(&src[s_idx..s_idx + 4]);
            }
        }
    }
}

fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        'A' => [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
        'B' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
        'C' => [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
        'D' => [0b11100, 0b10010, 0b10001, 0b10001, 0b10001, 0b10010, 0b11100],
        'E' => [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
        'F' => [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
        'G' => [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01110],
        'H' => [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
        'I' => [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        'J' => [0b00111, 0b00010, 0b00010, 0b00010, 0b10010, 0b10010, 0b01100],
        'K' => [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
        'L' => [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
        'M' => [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001],
        'N' => [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
        'O' => [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
        'P' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
        'Q' => [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101],
        'R' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
        'S' => [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
        'T' => [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
        'U' => [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
        'V' => [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100],
        'W' => [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001],
        'X' => [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
        'Y' => [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
        'Z' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
        '0' => [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
        '1' => [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        '2' => [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
        '3' => [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
        '4' => [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
        '5' => [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
        '6' => [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110],
        '7' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
        '8' => [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
        '9' => [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b01110],
        '.' => [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00100, 0b00100],
        ':' => [0b00000, 0b00100, 0b00100, 0b00000, 0b00100, 0b00100, 0b00000],
        '-' => [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000],
        '/' => [0b00001, 0b00010, 0b00010, 0b00100, 0b01000, 0b01000, 0b10000],
        '|' => [0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
        ',' => [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00100, 0b01000],
        _ => [0; 7],
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_text_5x7(
    buf: &mut [u8],
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    text: &str,
    color: [u8; 4],
    max_width: i32,
) {
    if crate::ported::text_render::has_host_text_renderer() {
        crate::ported::text_render::draw_text_rgba32(
            buf,
            width as usize,
            x,
            y,
            text,
            color,
            crate::ported::text_render::TextStyle::regular(11.0),
            (x + max_width.max(0)).min(width as i32),
        );
        return;
    }
    let mut cx = x;
    let limit = x + max_width.max(0);
    for ch in text.chars() {
        if cx + 5 > limit {
            break;
        }
        let rows = glyph_5x7(ch);
        for (ry, &bits) in rows.iter().enumerate() {
            let py = y + ry as i32;
            if py < 0 || py >= height as i32 {
                continue;
            }
            for rx in 0..5 {
                if (bits & (1 << (4 - rx))) != 0 {
                    let px = cx + rx;
                    if px >= 0 && px < width as i32 {
                        let idx = ((py as usize) * (width as usize) + (px as usize)) * 4;
                        if idx + 3 < buf.len() {
                            buf[idx..idx + 4].copy_from_slice(&color);
                        }
                    }
                }
            }
        }
        cx += 6;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_metadata_color_map_and_save_formats_match_binary() {
        assert_eq!(PE_FILE_NAME, "SnippingTool.exe");
        assert_eq!(PE_IMAGE_BYTES, 396_288);
        assert_eq!(PE_ENTRY_RVA, 0xB537);
        assert_eq!(G_COLOR_MAP.len(), 16);
        assert_eq!(get_color_bgr(0), 0x0000_0000);
        assert_eq!(get_color_bgr(9), 0x0000_00FF); // Red
        assert_eq!(get_color_bgr(12), 0x00FF_0000); // Blue
        assert_eq!(get_color_bgr(15), 0x00FF_FFFF); // White
        assert_eq!(get_thickness_mm(0), 0.38);
        assert_eq!(get_thickness_mm(1), 0.762);
        assert_eq!(get_thickness_mm(2), 2.0);
        assert_eq!(SAVE_FILE_FORMATS.len(), 4);
        assert_eq!(SAVE_FILE_FORMATS[0].default_ext, ".PNG");
        assert_eq!(SAVE_FILE_FORMATS[1].default_ext, ".GIF");
        assert_eq!(SAVE_FILE_FORMATS[2].default_ext, ".JPG");
        assert_eq!(SAVE_FILE_FORMATS[3].default_ext, ".MHT");
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut app = Win7SnippingToolRecomp::new();
        for spec in ALL_DIALOGS {
            let tree = app.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.title, spec.title);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(hwnd.style, ctrl.style);
            }
            let px = tree.render_rgba32(
                tree.client_size.w.max(1) as u32,
                tree.client_size.h.max(1) as u32,
                [0xF0, 0xF0, 0xF0, 0xFF],
            );
            assert!(!px.is_empty());
        }
    }

    #[test]
    fn menus_and_accelerators_match_binary_ids() {
        assert_eq!(ALL_MENUS.len(), 3);
        assert_eq!(ALL_MENUS[0].0, IDM_CAPTURE_MENU);
        assert_eq!(ALL_MENUS[1].0, IDM_EDITOR_MENU);
        assert_eq!(ALL_MENUS[2].0, IDM_SENDTO_MENU);
        assert_eq!(MENU_CAPTURE_ITEMS.len(), 4);
        assert_eq!(MENU_EDITOR_MAIN.len(), 4);

        let mut app = Win7SnippingToolRecomp::from_cmdline("/p");
        assert_eq!(app.phase, AppPhase::ToolbarIdle);
        assert_eq!(app.translate_accelerator(0x01, 0x001B), Some(IDTB_CANCEL as u16));
        assert_eq!(app.translate_accelerator(0x09, 0x004E), Some(IDTB_NEW as u16));

        app.complete_capture(CaptureMode::Rectangular, (10, 10, 210, 160), None);
        assert_eq!(app.phase, AppPhase::Editor);
        assert_eq!(app.translate_accelerator(0x09, 0x004E), Some(IDM_NEW_SNIP as u16));
        assert_eq!(app.translate_accelerator(0x09, 0x0053), Some(IDM_SAVE_SNIP as u16));
        assert_eq!(app.translate_accelerator(0x09, 0x0043), Some(IDM_COPY as u16));
        assert_eq!(app.translate_accelerator(0x01, 0x0070), Some(IDM_HELP_TOPICS as u16));
    }

    #[test]
    fn capture_modes_and_editor_workflow() {
        let mut app = Win7SnippingToolRecomp::new();
        assert_eq!(app.phase, AppPhase::CapturingOverlay);
        assert_eq!(app.options.capture_mode, CaptureMode::Rectangular);

        // Cancel returns to ToolbarIdle.
        assert!(app.wm_command(IDTB_CANCEL));
        assert_eq!(app.phase, AppPhase::ToolbarIdle);

        // Selecting Free-form enters overlay with free-form instructions.
        assert!(app.wm_command(IDM_MODE_FREEFORM));
        assert_eq!(app.phase, AppPhase::CapturingOverlay);
        assert_eq!(app.options.capture_mode, CaptureMode::FreeForm);
        assert!(app.instruction_text.contains("free-form"));

        // Selecting Full-screen immediately captures and opens Editor.
        assert!(app.wm_command(IDM_MODE_FULLSCREEN));
        assert_eq!(app.phase, AppPhase::Editor);
        assert!(app.snip.is_some());
        assert!(app.clipboard_has_snip);

        // Save, Email, Help, About.
        assert!(app.wm_command(IDM_SAVE_SNIP));
        assert_eq!(
            app.snip.as_ref().unwrap().last_saved_path.as_deref(),
            Some("C:\\Users\\User\\Pictures\\Capture.PNG")
        );
        assert!(!app.snip.as_ref().unwrap().dirty);

        assert!(app.wm_command(IDM_SEND_EMAIL_ATTACHMENT));
        assert_eq!(app.options.send_to_mode, SendToMode::Attachment);
        assert_eq!(
            app.last_email_action,
            Some((SendToMode::Attachment, "Capture".to_string()))
        );

        assert!(app.wm_command(IDM_HELP_TOPICS));
        assert_eq!(app.help_invoked_count, 1);
        assert!(app.wm_command(IDM_ABOUT));
        assert_eq!(app.last_about_text.as_deref(), Some("Snipping Tool 6.1.7601"));
    }

    #[test]
    fn pen_highlighter_eraser_and_customize_pen_dialog() {
        let mut app = Win7SnippingToolRecomp::new();
        app.complete_capture(CaptureMode::Window, (0, 0, 640, 480), Some("https://example.com".into()));
        assert_eq!(app.active_pen, PenType::Blue);

        // Switch to Highlighter and verify exact CEditor::SetPen geometry.
        assert!(app.wm_command(IDM_HIGHLIGHTER));
        assert_eq!(app.active_pen, PenType::Highlighter);
        assert!(app.current_ink_props.is_highlighter);
        assert_eq!(app.current_ink_props.color_bgr, HIGHLIGHTER_COLOR_BGR);
        assert_eq!(app.current_ink_props.width_mm, HIGHLIGHTER_WIDTH_MM);
        assert_eq!(app.current_ink_props.height_mm, HIGHLIGHTER_HEIGHT_MM);
        assert_eq!(app.current_ink_props.tip, InkPenTip::Rectangle);

        // Draw a stroke, then erase it.
        assert!(app.draw_or_erase_stroke(vec![(10, 10), (50, 50)]));
        assert_eq!(app.snip.as_ref().unwrap().strokes.len(), 1);
        assert!(app.wm_command(IDM_ERASER));
        assert!(app.draw_or_erase_stroke(vec![(30, 30)]));
        assert!(app.snip.as_ref().unwrap().strokes.is_empty());

        // Customize Pen dialog (IDD_CUSTOMIZE_PEN = 140) sets Custom pen on IDOK.
        assert!(app.wm_command(IDM_CUSTOMIZE_PEN));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_CUSTOMIZE_PEN);
        assert!(app.dlg_select_combo(IDC_PEN_COLOR, 5)); // Purple
        assert!(app.dlg_select_combo(IDC_PEN_THICKNESS, 2)); // Thick 2.0mm
        assert!(app.dlg_select_combo(IDC_PEN_TIP, 1)); // Chisel
        assert_eq!(app.dlg_command(IDOK), Some(IDOK as i32));
        assert!(app.active_dialog().is_none());
        assert_eq!(app.active_pen, PenType::Custom);
        assert_eq!(app.current_ink_props.color_bgr, 0x0080_0080);
        assert_eq!(app.current_ink_props.width_mm, 2.0);
        assert_eq!(app.current_ink_props.tip, InkPenTip::Rectangle);
    }

    #[test]
    fn options_dialog_round_trip_and_exit_prompt() {
        let mut app = Win7SnippingToolRecomp::new();
        app.complete_capture(CaptureMode::Rectangular, (0, 0, 100, 100), None);

        // Open Options dialog (IDD_OPTIONS = 107).
        assert!(app.wm_command(IDM_OPTIONS));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_OPTIONS);

        // Toggle Hide instruction text (1025, inverted) and Prompt to save (1023), change color to Green (2).
        assert_eq!(app.dlg_command(IDC_OPT_HIDE_INSTRUCTIONS), None);
        assert_eq!(app.dlg_command(IDC_OPT_PROMPT_SAVE), None);
        assert!(app.dlg_select_combo(IDC_OPT_INK_COLOR, 2));
        assert_eq!(app.dlg_command(IDOK), Some(IDOK as i32));

        assert!(!app.options.display_snip_instructions);
        assert!(app.options.prompt_to_save);
        assert_eq!(app.options.capture_pen_color_type, 2);
        assert_eq!(app.options.capture_pen_color_bgr, 0x0000_8000);

        // Dirty snip with prompt_to_save=true holds close pending instead of closing immediately.
        assert!(app.wm_command(IDM_EXIT));
        assert!(app.close_prompt_pending);
        assert_eq!(app.phase, AppPhase::Editor);

        // Saving clears dirty so IDM_EXIT closes cleanly.
        assert!(app.wm_command(IDM_SAVE_SNIP));
        assert!(app.wm_command(IDM_EXIT));
        assert!(!app.close_prompt_pending);
        assert_eq!(app.phase, AppPhase::Closed);
    }

    #[test]
    fn toolbar_new_mode_delay_cancel_dropdowns_and_countdown() {
        let mut app = Win7SnippingToolRecomp::from_cmdline("/p");
        assert_eq!(app.phase, AppPhase::ToolbarIdle);
        assert_eq!(app.open_dropdown, ToolbarDropdown::None);

        // Open Mode dropdown via IDTB_NEW_DROPDOWN and verify items.
        assert!(app.wm_command(IDTB_NEW_DROPDOWN));
        assert_eq!(app.open_dropdown, ToolbarDropdown::Mode);
        assert_eq!(app.dropdown_items(400).len(), 4);

        // Open Delay dropdown and select 3 seconds.
        assert!(app.wm_command(IDTB_DELAY));
        assert_eq!(app.open_dropdown, ToolbarDropdown::Delay);
        assert_eq!(app.dropdown_items(400).len(), 6);
        assert!(app.wm_command(IDM_DELAY_3));
        assert_eq!(app.delay_seconds, 3);
        assert_eq!(app.open_dropdown, ToolbarDropdown::None);

        // Clicking New with 3s delay arms countdown in ToolbarIdle instead of immediate overlay.
        assert!(app.wm_command(IDTB_NEW));
        assert_eq!(app.phase, AppPhase::ToolbarIdle);
        assert!(app.is_delay_pending());
        assert_eq!(app.delay_remaining_ms, 3000);
        assert!(app.instruction_text.contains("3 seconds"));

        // Tick 1s twice -> still waiting; 3rd tick enters CapturingOverlay.
        assert!(!app.wm_timer());
        assert_eq!(app.delay_remaining_ms, 2000);
        assert!(!app.wm_timer());
        assert_eq!(app.delay_remaining_ms, 1000);
        assert!(app.wm_timer());
        assert!(!app.is_delay_pending());
        assert_eq!(app.phase, AppPhase::CapturingOverlay);

        // Cancel returns cleanly to ToolbarIdle.
        assert!(app.wm_command(IDTB_CANCEL));
        assert_eq!(app.phase, AppPhase::ToolbarIdle);

        // Arm delayed FullScreen capture, then cancel mid-countdown with Escape key.
        assert!(app.wm_command(IDM_MODE_FULLSCREEN));
        assert!(app.is_delay_pending());
        assert_eq!(app.phase, AppPhase::ToolbarIdle);
        assert!(app.wm_keydown(0x1B, false, false));
        assert!(!app.is_delay_pending());
        assert_eq!(app.phase, AppPhase::ToolbarIdle);
    }

    #[test]
    fn rectangular_window_fullscreen_and_freeform_region_capture_pixels() {
        let mut app = Win7SnippingToolRecomp::from_cmdline("/p");
        // Construct a 100x80 desktop surface with distinct quadrant colors.
        let (dw, dh) = (100u32, 80u32);
        let mut desktop = vec![0u8; (dw * dh * 4) as usize];
        for y in 0..dh {
            for x in 0..dw {
                let col = match (x >= 50, y >= 40) {
                    (false, false) => [200, 10, 10, 255], // Top-left red
                    (true, false) => [10, 200, 10, 255],  // Top-right green
                    (false, true) => [10, 10, 200, 255],  // Bottom-left blue
                    (true, true) => [220, 220, 20, 255],  // Bottom-right yellow
                };
                let idx = ((y * dw + x) * 4) as usize;
                desktop[idx..idx + 4].copy_from_slice(&col);
            }
        }
        let windows = vec![DesktopWindowRect {
            hwnd: 0x5555,
            title: "GreenWin".to_string(),
            bounds: (55, 5, 95, 35),
        }];
        app.set_desktop_surface(dw, dh, desktop, windows);

        // 1. Rectangular drag in top-left quadrant (10,10)..(30,25) -> 20x15 red pixels.
        assert!(app.wm_command(IDM_MODE_RECTANGULAR));
        assert_eq!(app.phase, AppPhase::CapturingOverlay);
        assert!(app.begin_capture_drag(10, 10));
        assert!(app.update_capture_drag(30, 25));
        assert!(app.end_capture_drag(30, 25));
        assert_eq!(app.phase, AppPhase::Editor);
        let snip = app.snip.as_ref().expect("rect snip");
        assert_eq!(snip.mode, CaptureMode::Rectangular);
        assert_eq!((snip.width, snip.height), (20, 15));
        assert_eq!(&snip.base_rgba[0..4], &[200, 10, 10, 255]);

        // 2. Window snip hover + click inside GreenWin (55,5,95,35) -> 40x30 green pixels.
        assert!(app.wm_command(IDM_MODE_WINDOW));
        assert_eq!(app.phase, AppPhase::CapturingOverlay);
        assert!(app.update_capture_drag(70, 20));
        assert_eq!(app.capture_selection.hovered_window_idx, Some(0));
        assert!(app.end_capture_drag(70, 20));
        let snip = app.snip.as_ref().expect("window snip");
        assert_eq!(snip.mode, CaptureMode::Window);
        assert_eq!(snip.bounds, (55, 5, 95, 35));
        assert_eq!((snip.width, snip.height), (40, 30));
        assert_eq!(&snip.base_rgba[0..4], &[10, 200, 10, 255]);

        // 3. Fullscreen snip captures entire 100x80 desktop.
        assert!(app.wm_command(IDM_MODE_FULLSCREEN));
        let snip = app.snip.as_ref().expect("fullscreen snip");
        assert_eq!(snip.mode, CaptureMode::FullScreen);
        assert_eq!((snip.width, snip.height), (100, 80));
        // Pixel (75, 60) should be bottom-right yellow.
        let idx = ((60 * 100 + 75) * 4) as usize;
        assert_eq!(&snip.base_rgba[idx..idx + 4], &[220, 220, 20, 255]);

        // 4. Free-form triangular capture masks pixels outside the triangle to white.
        assert!(app.wm_command(IDM_MODE_FREEFORM));
        assert!(app.begin_capture_drag(10, 50));
        assert!(app.update_capture_drag(40, 50));
        assert!(app.update_capture_drag(25, 75));
        assert!(app.end_capture_drag(10, 50));
        let snip = app.snip.as_ref().expect("freeform snip");
        assert_eq!(snip.mode, CaptureMode::FreeForm);
        assert_eq!((snip.width, snip.height), (30, 25));
        // Top-center inside triangle (15, 2) should be blue from bottom-left quadrant.
        let inside_idx = ((2 * 30 + 15) * 4) as usize;
        assert_eq!(&snip.base_rgba[inside_idx..inside_idx + 4], &[10, 10, 200, 255]);
        // Bottom-left corner (0, 24) outside triangle should be masked white.
        let outside_idx = ((24 * 30) * 4) as usize;
        assert_eq!(&snip.base_rgba[outside_idx..outside_idx + 4], &[255, 255, 255, 255]);
    }

    #[test]
    fn pen_highlighter_multiply_spatial_eraser_and_undo_redo() {
        let mut app = Win7SnippingToolRecomp::from_cmdline("/p");
        // White 80x60 surface with a black pixel at (20, 40) to verify highlighter preserves text.
        let mut desktop = vec![0xFFu8; 80 * 60 * 4];
        let black_idx = (40 * 80 + 20) * 4;
        desktop[black_idx..black_idx + 4].copy_from_slice(&[0, 0, 0, 255]);
        app.set_desktop_surface(80, 60, desktop, Vec::new());
        app.options.show_capture_stroke = false;
        app.complete_capture(CaptureMode::FullScreen, (0, 0, 80, 60), None);

        // Draw a Red pen stroke along y=10 (x=5..35).
        assert!(app.wm_command(IDM_PEN_RED));
        assert!(app.draw_or_erase_stroke(vec![(5, 10), (35, 10)]));

        // Draw a Yellow Highlighter stroke across (10, 40)..(30, 40) covering white and black.
        assert!(app.wm_command(IDM_HIGHLIGHTER));
        assert!(app.draw_or_erase_stroke(vec![(10, 40), (30, 40)]));

        let composited = app.snip.as_ref().unwrap().composite_rgba32(None);
        // Red pen pixel at (20, 10) is solid red [255, 0, 0, 255].
        let pen_idx = (10 * 80 + 20) * 4;
        assert_eq!(&composited[pen_idx..pen_idx + 4], &[255, 0, 0, 255]);
        // Highlighter over white at (15, 40) tints white to yellow [255, 255, 0, 255].
        let hi_white = (40 * 80 + 15) * 4;
        assert_eq!(&composited[hi_white..hi_white + 4], &[255, 255, 0, 255]);
        // Highlighter over black at (20, 40) keeps black [0, 0, 0, 255].
        assert_eq!(&composited[black_idx..black_idx + 4], &[0, 0, 0, 255]);

        // Spatial eraser: clicking far away (70, 50) erases nothing.
        assert!(app.wm_command(IDM_ERASER));
        assert!(!app.draw_or_erase_stroke(vec![(70, 50)]));
        assert_eq!(app.snip.as_ref().unwrap().strokes.len(), 2);

        // Clicking on the Red pen stroke at (20, 10) erases ONLY the Red pen stroke.
        assert!(app.draw_or_erase_stroke(vec![(20, 10)]));
        assert_eq!(app.snip.as_ref().unwrap().strokes.len(), 1);
        assert!(app.snip.as_ref().unwrap().strokes[0].props.is_highlighter);

        // Ctrl+Z restores the erased Red pen stroke; Ctrl+Y erases it again.
        assert!(app.wm_keydown(0x5A, true, false));
        assert_eq!(app.snip.as_ref().unwrap().strokes.len(), 2);
        assert!(app.wm_keydown(0x59, true, false));
        assert_eq!(app.snip.as_ref().unwrap().strokes.len(), 1);

        // Copy places the composited RGBA32 buffer onto clipboard_rgba.
        assert!(app.wm_command(IDM_COPY));
        let (cw, ch, cbuf) = app.clipboard_rgba.as_ref().expect("clipboard pixels");
        assert_eq!((*cw, *ch), (80, 60));
        assert_eq!(cbuf.len(), 80 * 60 * 4);
    }

    #[test]
    fn interactive_pointer_ui_and_rgba32_rendering_across_phases() {
        let mut app = Win7SnippingToolRecomp::from_cmdline("/p");
        let (vw, vh) = (520u32, 340u32);

        // Render ToolbarIdle.
        let idle_px = app.render_rgba32(vw, vh);
        assert_eq!(idle_px.len(), (vw * vh * 4) as usize);

        // Click the Mode toolbar button via wm_lbuttondown.
        let mode_btn = app
            .toolbar_buttons(vw)
            .into_iter()
            .find(|b| b.cmd_id == IDTB_NEW_DROPDOWN)
            .expect("Mode button");
        assert!(app.wm_lbuttondown(mode_btn.x + 5, mode_btn.y + 5, vw, vh));
        assert_eq!(app.open_dropdown, ToolbarDropdown::Mode);
        let dropdown_px = app.render_rgba32(vw, vh);
        assert_ne!(idle_px, dropdown_px);

        // Click "Rectangular Snip" inside the open Mode dropdown.
        let rect_item = app
            .dropdown_items(vw)
            .into_iter()
            .find(|i| i.0 == IDM_MODE_RECTANGULAR)
            .expect("Rectangular item");
        assert!(app.wm_lbuttondown(rect_item.2 + 8, rect_item.3 + 8, vw, vh));
        assert_eq!(app.phase, AppPhase::CapturingOverlay);

        // Drag a rectangular region directly via pointer events and render overlay mid-drag.
        assert!(app.wm_lbuttondown(60, 80, vw, vh));
        assert!(app.wm_mousemove(260, 220, vw, vh));
        let overlay_px = app.render_rgba32(vw, vh);
        assert_ne!(overlay_px, idle_px);
        assert!(app.wm_lbuttonup(260, 220, vw, vh));
        assert_eq!(app.phase, AppPhase::Editor);

        // Draw a stroke in the editor via pointer drag inside the snip canvas.
        let (cx, cy, cw, ch) = app.editor_canvas_rect(vw, vh);
        let editor_before = app.render_rgba32(vw, vh);
        assert!(app.wm_lbuttondown(cx + cw / 4, cy + ch / 2, vw, vh));
        assert!(app.wm_mousemove(cx + cw / 2, cy + ch / 2, vw, vh));
        assert!(app.wm_lbuttonup(cx + (cw * 3) / 4, cy + ch / 2, vw, vh));
        assert_eq!(app.snip.as_ref().unwrap().strokes.len(), 1);
        let editor_after = app.render_rgba32(vw, vh);
        assert_ne!(editor_before, editor_after);
    }
}
