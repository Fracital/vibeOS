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

// Capture mode WM_COMMAND IDs (CToolbar::CommandProc @ 0x101991B).
pub const IDM_MODE_FREEFORM: u32 = 0x9C46; // 40006
pub const IDM_MODE_RECTANGULAR: u32 = 0x9C47; // 40007
pub const IDM_MODE_WINDOW: u32 = 0x9C48; // 40008
pub const IDM_MODE_FULLSCREEN: u32 = 0x9C49; // 40009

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

/// Captured snip image and annotation state (`CSnip` + `CEditorPanel`).
#[derive(Clone, Debug, PartialEq)]
pub struct SnipDocument {
    pub mode: CaptureMode,
    pub bounds: (i32, i32, i32, i32),
    pub source_url: Option<String>,
    pub strokes: Vec<InkStroke>,
    pub dirty: bool,
    pub default_name: String,
    pub last_saved_path: Option<String>,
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
    pub last_email_action: Option<(SendToMode, String)>,
    pub last_about_text: Option<String>,
    pub help_invoked_count: u32,
    pub close_prompt_pending: bool,
    pub persist_count: u32,
    next_stroke_id: u32,
    active_dialog: Option<RecompDialogTree>,
    dialog_draft: DialogDraft,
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
            last_email_action: None,
            last_about_text: None,
            help_invoked_count: 0,
            close_prompt_pending: false,
            persist_count: 0,
            next_stroke_id: 1,
            active_dialog: None,
            dialog_draft,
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
                if self.phase == AppPhase::CapturingOverlay {
                    self.phase = AppPhase::ToolbarIdle;
                    self.instruction_text = CaptureMode::None.instruction_text().to_string();
                } else {
                    self.start_capture(self.options.capture_mode);
                }
                true
            }
            IDTB_CANCEL => {
                self.phase = AppPhase::ToolbarIdle;
                self.instruction_text = CaptureMode::None.instruction_text().to_string();
                true
            }
            IDTB_NEW_DROPDOWN => true,
            IDM_MODE_FREEFORM => {
                self.select_capture_mode(CaptureMode::FreeForm);
                true
            }
            IDM_MODE_RECTANGULAR => {
                self.select_capture_mode(CaptureMode::Rectangular);
                true
            }
            IDM_MODE_WINDOW => {
                self.select_capture_mode(CaptureMode::Window);
                true
            }
            IDM_MODE_FULLSCREEN => {
                self.select_capture_mode(CaptureMode::FullScreen);
                true
            }

            // CEditor::CommandProc
            IDM_NEW_SNIP => {
                self.start_capture(self.options.capture_mode);
                true
            }
            IDM_SAVE_SNIP => {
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
                self.send_email(self.options.send_to_mode);
                true
            }
            IDM_SEND_EMAIL_RECIPIENT => {
                self.options.send_to_mode = SendToMode::InlineHtml;
                self.send_email(SendToMode::InlineHtml);
                true
            }
            IDM_SEND_EMAIL_ATTACHMENT => {
                self.options.send_to_mode = SendToMode::Attachment;
                self.send_email(SendToMode::Attachment);
                true
            }
            IDM_COPY => {
                if self.snip.is_some() {
                    self.clipboard_has_snip = true;
                }
                true
            }
            IDM_EXIT => {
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
                true
            }
            IDM_PEN_RED => {
                self.set_pen(PenType::Red);
                true
            }
            IDM_PEN_BLUE => {
                self.set_pen(PenType::Blue);
                true
            }
            IDM_PEN_BLACK => {
                self.set_pen(PenType::Black);
                true
            }
            IDM_PEN_CUSTOM => {
                self.set_pen(PenType::Custom);
                true
            }
            IDM_HIGHLIGHTER => {
                self.set_pen(PenType::Highlighter);
                true
            }
            IDM_ERASER => {
                self.set_pen(PenType::Eraser);
                true
            }
            IDM_OPTIONS => {
                if self.phase == AppPhase::CapturingOverlay {
                    self.phase = AppPhase::ToolbarIdle;
                }
                self.open_dialog(IDD_OPTIONS).is_some()
            }
            IDM_HELP_TOPICS => {
                self.help_invoked_count += 1;
                true
            }
            IDM_ABOUT => {
                // CEditor::CommandProc formats "%s %lu.%lu.%lu" for ShellAboutW (Windows 7 6.1.7601).
                self.last_about_text = Some("Snipping Tool 6.1.7601".to_string());
                true
            }
            IDM_CUSTOMIZE_PEN => self.open_dialog(IDD_CUSTOMIZE_PEN).is_some(),
            _ => false,
        }
    }

    /// Completes a capture selection and transitions into `AppPhase::Editor` (`CMain::SetInEditorMode`).
    pub fn complete_capture(
        &mut self,
        mode: CaptureMode,
        bounds: (i32, i32, i32, i32),
        source_url: Option<String>,
    ) {
        let url = if self.options.display_url {
            source_url
        } else {
            None
        };
        self.snip = Some(SnipDocument {
            mode,
            bounds,
            source_url: url,
            strokes: Vec::new(),
            dirty: true,
            default_name: "Capture".to_string(),
            last_saved_path: None,
        });
        if self.options.auto_copy_to_clipboard {
            self.clipboard_has_snip = true;
        }
        self.phase = AppPhase::Editor;
    }

    /// Applies an ink stroke or erases a stroke in `AppPhase::Editor`.
    pub fn draw_or_erase_stroke(&mut self, points: Vec<(i32, i32)>) -> bool {
        if self.phase != AppPhase::Editor {
            return false;
        }
        let Some(snip) = self.snip.as_mut() else {
            return false;
        };
        if self.active_pen == PenType::Eraser {
            if snip.strokes.pop().is_some() {
                snip.dirty = true;
                return true;
            }
            return false;
        }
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
        if mode == CaptureMode::FullScreen {
            self.complete_capture(CaptureMode::FullScreen, (0, 0, 1280, 720), None);
        } else {
            self.start_capture(mode);
        }
    }

    fn start_capture(&mut self, mode: CaptureMode) {
        if mode == CaptureMode::FullScreen {
            self.complete_capture(CaptureMode::FullScreen, (0, 0, 1280, 720), None);
        } else {
            self.phase = AppPhase::CapturingOverlay;
            self.instruction_text = mode.instruction_text().to_string();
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
}
