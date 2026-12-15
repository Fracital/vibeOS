//! Reassembled Windows `comdlg32.dll` `ChooseFontW` standard font picker dialog.
//!
//! Embeds the authentic PE `RT_DIALOG` template `FORMATDLGORD31` (resource ID 1543)
//! and `RecompControlSpec` layout from NT 5.1 `comdlg32` (`font.dlg` / `dlgs.h`),
//! full `CHOOSEFONTW` and `LOGFONTW` state management (`font.c` / `commdlg.h`),
//! exact `MulDiv` point-size-to-`lfHeight` conversion, interactive `FormatCharDlgProc`
//! message dispatch, and software RGBA32 rendering with live `AaBbYyZz` sample preview.

#![forbid(unsafe_code)]

use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};
use crate::recomp::uxtheme::{self, ControlState, ThemeEra, ThemePart, ThemeRect};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    dialog_bg_for_era, mul_div,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (comdlg32.dll / dlgs.h / commdlg.h)
// ============================================================================

pub const PE_FILE_NAME: &str = "comdlg32.dll";
pub const EXPORT_CHOOSE_FONT_W: &str = "ChooseFontW";
pub const EXPORT_CHOOSE_FONT_A: &str = "ChooseFontA";
pub const EXPORT_COMM_DLG_EXTENDED_ERROR: &str = "CommDlgExtendedError";

/// `RT_DIALOG` resource identifier for the standard Win32 font dialog (`dlgs.h`).
pub const FORMATDLGORD31: u32 = 1543;

/// Exact byte sizes of `CHOOSEFONTW` on 32-bit and 64-bit Windows ABIs.
pub const CHOOSEFONTW_SIZE_32: u32 = 60;
pub const CHOOSEFONTW_SIZE_64: u32 = 104;

/// Exact byte size of `LOGFONTW` (28 bytes fixed fields + 32 * 2 bytes `lfFaceName`).
pub const LOGFONTW_SIZE: usize = 92;
pub const LF_FACESIZE: usize = 32;

// Standard dialog button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// Standard comdlg32 control IDs (`dlgs.h`)
pub const PSH3: u32 = 0x0402; // 1026: Apply button
pub const PSH_HELP: u32 = 0x040E; // 1038: Help button
pub const CHX1: u32 = 0x0410; // 1040: Strikeout checkbox
pub const CHX2: u32 = 0x0411; // 1041: Underline checkbox
pub const GRP1: u32 = 0x0430; // 1072: Effects groupbox
pub const GRP2: u32 = 0x0431; // 1073: Sample groupbox
pub const STC1: u32 = 0x0440; // 1088: Font label
pub const STC2: u32 = 0x0441; // 1089: Font style label
pub const STC3: u32 = 0x0442; // 1090: Size label
pub const STC4: u32 = 0x0443; // 1091: Color label
pub const STC5: u32 = 0x0444; // 1092: Sample preview static
pub const STC6: u32 = 0x0445; // 1093: Font description static
pub const STC7: u32 = 0x0446; // 1094: Script label
pub const CMB1: u32 = 0x0470; // 1136: Font combo
pub const CMB2: u32 = 0x0471; // 1137: Font style combo
pub const CMB3: u32 = 0x0472; // 1138: Size combo
pub const CMB4: u32 = 0x0473; // 1139: Color combo
pub const CMB5: u32 = 0x0474; // 1140: Script/Charset combo

// Window & dialog styles
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;

pub const DS_3DLOOK: u32 = 0x0004;
pub const DS_MODALFRAME: u32 = 0x0080;
pub const DS_SETFONT: u32 = 0x0040;
pub const DS_CONTEXTHELP: u32 = 0x2000;

// Control class styles
pub const BS_PUSHBUTTON: u32 = 0x0000_0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
pub const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
pub const BS_GROUPBOX: u32 = 0x0000_0007;

pub const SS_LEFT: u32 = 0x0000_0000;
pub const SS_NOPREFIX: u32 = 0x0000_0080;

pub const CBS_SIMPLE: u32 = 0x0001;
pub const CBS_DROPDOWNLIST: u32 = 0x0003;
pub const CBS_OWNERDRAWFIXED: u32 = 0x0010;
pub const CBS_AUTOHSCROLL: u32 = 0x0040;
pub const CBS_SORT: u32 = 0x0100;
pub const CBS_HASSTRINGS: u32 = 0x0200;
pub const CBS_DISABLENOSCROLL: u32 = 0x0800;

// CHOOSEFONT flags (`commdlg.h`)
pub const CF_SCREENFONTS: u32 = 0x0000_0001;
pub const CF_PRINTERFONTS: u32 = 0x0000_0002;
pub const CF_BOTH: u32 = CF_SCREENFONTS | CF_PRINTERFONTS;
pub const CF_SHOWHELP: u32 = 0x0000_0004;
pub const CF_ENABLEHOOK: u32 = 0x0000_0008;
pub const CF_ENABLETEMPLATE: u32 = 0x0000_0010;
pub const CF_ENABLETEMPLATEHANDLE: u32 = 0x0000_0020;
pub const CF_INITTOLOGFONTSTRUCT: u32 = 0x0000_0040;
pub const CF_USESTYLE: u32 = 0x0000_0080;
pub const CF_EFFECTS: u32 = 0x0000_0100;
pub const CF_APPLY: u32 = 0x0000_0200;
pub const CF_ANSIONLY: u32 = 0x0000_0400;
pub const CF_SCRIPTSONLY: u32 = CF_ANSIONLY;
pub const CF_NOVECTORFONTS: u32 = 0x0000_0800;
pub const CF_NOOEMFONTS: u32 = CF_NOVECTORFONTS;
pub const CF_NOSIMULATIONS: u32 = 0x0000_1000;
pub const CF_LIMITSIZE: u32 = 0x0000_2000;
pub const CF_FIXEDPITCHONLY: u32 = 0x0000_4000;
pub const CF_WYSIWYG: u32 = 0x0000_8000;
pub const CF_FORCEFONTEXIST: u32 = 0x0001_0000;
pub const CF_SCALABLEONLY: u32 = 0x0002_0000;
pub const CF_TTONLY: u32 = 0x0004_0000;
pub const CF_NOFACESEL: u32 = 0x0008_0000;
pub const CF_NOSTYLESEL: u32 = 0x0010_0000;
pub const CF_NOSIZESEL: u32 = 0x0020_0000;
pub const CF_SELECTSCRIPT: u32 = 0x0040_0000;
pub const CF_NOSCRIPTSEL: u32 = 0x0080_0000;
pub const CF_NOVERTFONTS: u32 = 0x0100_0000;

// CHOOSEFONT.nFontType flags (`commdlg.h`)
pub const BOLD_FONTTYPE: u16 = 0x0100;
pub const ITALIC_FONTTYPE: u16 = 0x0200;
pub const REGULAR_FONTTYPE: u16 = 0x0400;
pub const SCREEN_FONTTYPE: u16 = 0x2000;
pub const PRINTER_FONTTYPE: u16 = 0x4000;
pub const SIMULATED_FONTTYPE: u16 = 0x8000;

// CommDlgExtendedError codes (`cderr.h`)
pub const CDERR_NONE: u32 = 0x0000;
pub const CDERR_STRUCTSIZE: u32 = 0x0001;
pub const CDERR_INITIALIZATION: u32 = 0x0002;
pub const CDERR_NOTEMPLATE: u32 = 0x0003;
pub const CDERR_NOHINSTANCE: u32 = 0x0004;
pub const CDERR_NOHOOK: u32 = 0x000B;
pub const CDERR_DIALOGFAILURE: u32 = 0xFFFF;
pub const CFERR_CHOOSEFONTCODES: u32 = 0x2000;
pub const CFERR_NOFONTS: u32 = 0x2001;
pub const CFERR_MAXLESSTHANMIN: u32 = 0x2002;

// Win32 messages & notifications
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
pub const WM_USER: u32 = 0x0400;
pub const WM_CHOOSEFONT_GETLOGFONT: u32 = WM_USER + 1;
pub const WM_CHOOSEFONT_SETLOGFONT: u32 = WM_USER + 101;
pub const WM_CHOOSEFONT_SETFLAGS: u32 = WM_USER + 102;

pub const BN_CLICKED: u16 = 0;
pub const CBN_SELCHANGE: u16 = 1;
pub const CBN_DBLCLK: u16 = 2;
pub const CBN_KILLFOCUS: u16 = 4;
pub const CBN_EDITCHANGE: u16 = 5;

// LOGFONT weight constants (`wingdi.h`)
pub const FW_DONTCARE: i32 = 0;
pub const FW_THIN: i32 = 100;
pub const FW_EXTRALIGHT: i32 = 200;
pub const FW_LIGHT: i32 = 300;
pub const FW_NORMAL: i32 = 400;
pub const FW_MEDIUM: i32 = 500;
pub const FW_SEMIBOLD: i32 = 600;
pub const FW_BOLD: i32 = 700;
pub const FW_EXTRABOLD: i32 = 800;
pub const FW_HEAVY: i32 = 900;

// LOGFONT charset constants (`wingdi.h`)
pub const ANSI_CHARSET: u8 = 0;
pub const DEFAULT_CHARSET: u8 = 1;
pub const SYMBOL_CHARSET: u8 = 2;
pub const SHIFTJIS_CHARSET: u8 = 128;
pub const HANGEUL_CHARSET: u8 = 129;
pub const JOHAB_CHARSET: u8 = 130;
pub const GB2312_CHARSET: u8 = 134;
pub const CHINESEBIG5_CHARSET: u8 = 136;
pub const GREEK_CHARSET: u8 = 161;
pub const TURKISH_CHARSET: u8 = 162;
pub const VIETNAMESE_CHARSET: u8 = 163;
pub const HEBREW_CHARSET: u8 = 177;
pub const ARABIC_CHARSET: u8 = 178;
pub const BALTIC_CHARSET: u8 = 186;
pub const RUSSIAN_CHARSET: u8 = 204;
pub const THAI_CHARSET: u8 = 222;
pub const EASTEUROPE_CHARSET: u8 = 238;
pub const OEM_CHARSET: u8 = 255;

// LOGFONT pitch and family (`wingdi.h`)
pub const DEFAULT_PITCH: u8 = 0x00;
pub const FIXED_PITCH: u8 = 0x01;
pub const VARIABLE_PITCH: u8 = 0x02;
pub const FF_DONTCARE: u8 = 0x00;
pub const FF_ROMAN: u8 = 0x10;
pub const FF_SWISS: u8 = 0x20;
pub const FF_MODERN: u8 = 0x30;
pub const FF_SCRIPT: u8 = 0x40;
pub const FF_DECORATIVE: u8 = 0x50;

pub const OUT_DEFAULT_PRECIS: u8 = 0;
pub const OUT_TT_PRECIS: u8 = 4;
pub const CLIP_DEFAULT_PRECIS: u8 = 0;
pub const DEFAULT_QUALITY: u8 = 0;

/// Helper to construct a Win32 `COLORREF` (`0x00BBGGRR`).
pub const fn rgb(r: u8, g: u8, b: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

/// Unpacks a Win32 `COLORREF` (`0x00BBGGRR`) into straight RGBA32 `[r, g, b, 255]`.
pub const fn colorref_to_rgba(color: u32) -> [u8; 4] {
    [
        (color & 0xFF) as u8,
        ((color >> 8) & 0xFF) as u8,
        ((color >> 16) & 0xFF) as u8,
        0xFF,
    ]
}

/// Packs `(notify_code, control_id)` into a `WM_COMMAND` `wParam`.
pub const fn make_wparam(control_id: u32, notify_code: u16) -> usize {
    ((notify_code as usize) << 16) | ((control_id as usize) & 0xFFFF)
}

/// Packs `(x, y)` coordinates into a `WM_LBUTTONDOWN` `lParam`.
pub const fn make_lparam_xy(x: i16, y: i16) -> isize {
    (((y as u16) as u32) << 16 | ((x as u16) as u32)) as isize
}

// ============================================================================
// Exact PE RT_DIALOG Template: FORMATDLGORD31 (ID 1543, font.dlg)
// ============================================================================

pub const FORMATDLGORD31_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: STC1,
        class_name: "STATIC",
        text: "&Font:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 40,
        cy: 9,
    },
    RecompControlSpec {
        id: CMB1,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_VSCROLL
            | WS_TABSTOP
            | CBS_SIMPLE
            | CBS_OWNERDRAWFIXED
            | CBS_AUTOHSCROLL
            | CBS_SORT
            | CBS_HASSTRINGS
            | CBS_DISABLENOSCROLL,
        ex_style: 0,
        x: 7,
        y: 16,
        cx: 98,
        cy: 76,
    },
    RecompControlSpec {
        id: STC2,
        class_name: "STATIC",
        text: "Font st&yle:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 110,
        y: 7,
        cx: 44,
        cy: 9,
    },
    RecompControlSpec {
        id: CMB2,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_VSCROLL
            | WS_TABSTOP
            | CBS_SIMPLE
            | CBS_DISABLENOSCROLL,
        ex_style: 0,
        x: 110,
        y: 16,
        cx: 62,
        cy: 76,
    },
    RecompControlSpec {
        id: STC3,
        class_name: "STATIC",
        text: "&Size:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 177,
        y: 7,
        cx: 30,
        cy: 9,
    },
    RecompControlSpec {
        id: CMB3,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_VSCROLL
            | WS_TABSTOP
            | CBS_SIMPLE
            | CBS_OWNERDRAWFIXED
            | CBS_SORT
            | CBS_HASSTRINGS
            | CBS_DISABLENOSCROLL,
        ex_style: 0,
        x: 177,
        y: 16,
        cx: 27,
        cy: 76,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 210,
        y: 16,
        cx: 45,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 210,
        y: 32,
        cx: 45,
        cy: 14,
    },
    RecompControlSpec {
        id: PSH3,
        class_name: "BUTTON",
        text: "&Apply",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 210,
        y: 48,
        cx: 45,
        cy: 14,
    },
    RecompControlSpec {
        id: PSH_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 210,
        y: 64,
        cx: 45,
        cy: 14,
    },
    RecompControlSpec {
        id: GRP1,
        class_name: "BUTTON",
        text: "Effects",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 97,
        cx: 98,
        cy: 72,
    },
    RecompControlSpec {
        id: CHX1,
        class_name: "BUTTON",
        text: "Stri&keout",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 13,
        y: 110,
        cx: 49,
        cy: 10,
    },
    RecompControlSpec {
        id: CHX2,
        class_name: "BUTTON",
        text: "&Underline",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 13,
        y: 123,
        cx: 51,
        cy: 10,
    },
    RecompControlSpec {
        id: STC4,
        class_name: "STATIC",
        text: "&Color:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 13,
        y: 136,
        cx: 30,
        cy: 9,
    },
    RecompControlSpec {
        id: CMB4,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_VSCROLL
            | WS_TABSTOP
            | CBS_DROPDOWNLIST
            | CBS_OWNERDRAWFIXED
            | CBS_AUTOHSCROLL
            | CBS_HASSTRINGS,
        ex_style: 0,
        x: 13,
        y: 146,
        cx: 82,
        cy: 100,
    },
    RecompControlSpec {
        id: GRP2,
        class_name: "BUTTON",
        text: "Sample",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX,
        ex_style: 0,
        x: 110,
        y: 97,
        cx: 94,
        cy: 43,
    },
    RecompControlSpec {
        id: STC5,
        class_name: "STATIC",
        text: "AaBbYyZz",
        style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
        ex_style: 0,
        x: 118,
        y: 111,
        cx: 77,
        cy: 23,
    },
    RecompControlSpec {
        id: STC6,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
        ex_style: 0,
        x: 7,
        y: 172,
        cx: 248,
        cy: 20,
    },
    RecompControlSpec {
        id: STC7,
        class_name: "STATIC",
        text: "Sc&ript:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 110,
        y: 147,
        cx: 30,
        cy: 9,
    },
    RecompControlSpec {
        id: CMB5,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_VSCROLL
            | WS_TABSTOP
            | CBS_DROPDOWNLIST
            | CBS_OWNERDRAWFIXED
            | CBS_AUTOHSCROLL
            | CBS_HASSTRINGS,
        ex_style: 0,
        x: 110,
        y: 157,
        cx: 94,
        cy: 30,
    },
];

pub const FORMATDLGORD31_DIALOG_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: FORMATDLGORD31,
    title: "Font",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_3DLOOK | DS_SETFONT | DS_CONTEXTHELP | WS_POPUP | WS_CAPTION
        | WS_SYSMENU | WS_CLIPSIBLINGS,
    ex_style: 0,
    x: 13,
    y: 54,
    cx: 263,
    cy: 196,
    controls: FORMATDLGORD31_CONTROLS,
};

// ============================================================================
// Standard Windows Font Catalog, Colors, Sizes, and Scripts
// ============================================================================

/// Standard point sizes listed in `cmb3` for TrueType / scalable fonts (`comdlg32/font.c`).
pub const STANDARD_TT_POINT_SIZES: &[i32] = &[
    8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72,
];

/// Entry in the 16-color EGA palette used by `comdlg32` `cmb4`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FontColorEntry {
    pub name: &'static str,
    pub colorref: u32,
}

/// Exact 16 colors from NT 5.1 `comdlg32/font.c` (`dwColors`).
pub const STANDARD_FONT_COLORS: &[FontColorEntry] = &[
    FontColorEntry { name: "Black", colorref: rgb(0x00, 0x00, 0x00) },
    FontColorEntry { name: "Maroon", colorref: rgb(0x80, 0x00, 0x00) },
    FontColorEntry { name: "Green", colorref: rgb(0x00, 0x80, 0x00) },
    FontColorEntry { name: "Olive", colorref: rgb(0x80, 0x80, 0x00) },
    FontColorEntry { name: "Navy", colorref: rgb(0x00, 0x00, 0x80) },
    FontColorEntry { name: "Purple", colorref: rgb(0x80, 0x00, 0x80) },
    FontColorEntry { name: "Teal", colorref: rgb(0x00, 0x80, 0x80) },
    FontColorEntry { name: "Gray", colorref: rgb(0x80, 0x80, 0x80) },
    FontColorEntry { name: "Silver", colorref: rgb(0xC0, 0xC0, 0xC0) },
    FontColorEntry { name: "Red", colorref: rgb(0xFF, 0x00, 0x00) },
    FontColorEntry { name: "Lime", colorref: rgb(0x00, 0xFF, 0x00) },
    FontColorEntry { name: "Yellow", colorref: rgb(0xFF, 0xFF, 0x00) },
    FontColorEntry { name: "Blue", colorref: rgb(0x00, 0x00, 0xFF) },
    FontColorEntry { name: "Fuchsia", colorref: rgb(0xFF, 0x00, 0xFF) },
    FontColorEntry { name: "Aqua", colorref: rgb(0x00, 0xFF, 0xFF) },
    FontColorEntry { name: "White", colorref: rgb(0xFF, 0xFF, 0xFF) },
];

/// Style entry in `cmb2`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FontStyleEntry {
    pub name: &'static str,
    pub weight: i32,
    pub italic: bool,
    pub font_type_bits: u16,
}

pub const STYLE_REGULAR: FontStyleEntry = FontStyleEntry {
    name: "Regular",
    weight: FW_NORMAL,
    italic: false,
    font_type_bits: REGULAR_FONTTYPE,
};
pub const STYLE_ITALIC: FontStyleEntry = FontStyleEntry {
    name: "Italic",
    weight: FW_NORMAL,
    italic: true,
    font_type_bits: ITALIC_FONTTYPE,
};
pub const STYLE_BOLD: FontStyleEntry = FontStyleEntry {
    name: "Bold",
    weight: FW_BOLD,
    italic: false,
    font_type_bits: BOLD_FONTTYPE,
};
pub const STYLE_BOLD_ITALIC: FontStyleEntry = FontStyleEntry {
    name: "Bold Italic",
    weight: FW_BOLD,
    italic: true,
    font_type_bits: BOLD_FONTTYPE | ITALIC_FONTTYPE,
};

pub const ALL_FOUR_STYLES: &[FontStyleEntry] = &[
    STYLE_REGULAR,
    STYLE_ITALIC,
    STYLE_BOLD,
    STYLE_BOLD_ITALIC,
];

pub const REGULAR_ONLY_STYLE: &[FontStyleEntry] = &[STYLE_REGULAR];
pub const REGULAR_AND_BOLD_STYLES: &[FontStyleEntry] = &[STYLE_REGULAR, STYLE_BOLD];

/// Script / character set entry in `cmb5`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ScriptEntry {
    pub charset: u8,
    pub name: &'static str,
    pub sample_text: &'static str,
}

pub const STANDARD_SCRIPTS: &[ScriptEntry] = &[
    ScriptEntry { charset: ANSI_CHARSET, name: "Western", sample_text: "AaBbYyZz" },
    ScriptEntry { charset: EASTEUROPE_CHARSET, name: "Central European", sample_text: "AaBbYyZz" },
    ScriptEntry { charset: RUSSIAN_CHARSET, name: "Cyrillic", sample_text: "AaBbYyZz" },
    ScriptEntry { charset: GREEK_CHARSET, name: "Greek", sample_text: "AaBbYyZz" },
    ScriptEntry { charset: TURKISH_CHARSET, name: "Turkish", sample_text: "AaBbYyZz" },
    ScriptEntry { charset: BALTIC_CHARSET, name: "Baltic", sample_text: "AaBbYyZz" },
    ScriptEntry { charset: HEBREW_CHARSET, name: "Hebrew", sample_text: "AaBbYyZz" },
    ScriptEntry { charset: ARABIC_CHARSET, name: "Arabic", sample_text: "AaBbYyZz" },
    ScriptEntry { charset: VIETNAMESE_CHARSET, name: "Vietnamese", sample_text: "AaBbYyZz" },
    ScriptEntry { charset: SHIFTJIS_CHARSET, name: "Japanese", sample_text: "AaBbYyZz" },
    ScriptEntry { charset: SYMBOL_CHARSET, name: "Symbol", sample_text: "AaBbYyZz" },
    ScriptEntry { charset: OEM_CHARSET, name: "OEM/DOS", sample_text: "AaBbYyZz" },
];

pub fn script_entry_for_charset(charset: u8) -> ScriptEntry {
    for entry in STANDARD_SCRIPTS {
        if entry.charset == charset {
            return *entry;
        }
    }
    STANDARD_SCRIPTS[0]
}

const WESTERN_SCRIPTS: &[u8] = &[
    ANSI_CHARSET,
    EASTEUROPE_CHARSET,
    RUSSIAN_CHARSET,
    GREEK_CHARSET,
    TURKISH_CHARSET,
    BALTIC_CHARSET,
];

const FULL_CORE_SCRIPTS: &[u8] = &[
    ANSI_CHARSET,
    EASTEUROPE_CHARSET,
    RUSSIAN_CHARSET,
    GREEK_CHARSET,
    TURKISH_CHARSET,
    BALTIC_CHARSET,
    HEBREW_CHARSET,
    ARABIC_CHARSET,
    VIETNAMESE_CHARSET,
];

const ANSI_ONLY_SCRIPT: &[u8] = &[ANSI_CHARSET];
const SYMBOL_ONLY_SCRIPT: &[u8] = &[SYMBOL_CHARSET];
const OEM_ONLY_SCRIPT: &[u8] = &[OEM_CHARSET];

/// Authentic installed Windows font descriptor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FontCatalogEntry {
    pub face_name: &'static str,
    pub is_fixed_pitch: bool,
    pub is_truetype: bool,
    pub is_screen: bool,
    pub is_printer: bool,
    pub pitch_and_family: u8,
    pub styles: &'static [FontStyleEntry],
    pub charsets: &'static [u8],
    /// Non-empty only for non-scalable raster fonts.
    pub raster_sizes: &'static [i32],
}

/// Standard Windows font catalog (sorted alphabetically, matching `CBS_SORT` in `cmb1`).
pub const STANDARD_WINDOWS_FONTS: &[FontCatalogEntry] = &[
    FontCatalogEntry {
        face_name: "Arial",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_SWISS,
        styles: ALL_FOUR_STYLES,
        charsets: FULL_CORE_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Calibri",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_SWISS,
        styles: ALL_FOUR_STYLES,
        charsets: WESTERN_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Cambria",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_ROMAN,
        styles: ALL_FOUR_STYLES,
        charsets: WESTERN_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Comic Sans MS",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_SCRIPT,
        styles: REGULAR_AND_BOLD_STYLES,
        charsets: WESTERN_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Consolas",
        is_fixed_pitch: true,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: FIXED_PITCH | FF_MODERN,
        styles: ALL_FOUR_STYLES,
        charsets: WESTERN_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Courier New",
        is_fixed_pitch: true,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: FIXED_PITCH | FF_MODERN,
        styles: ALL_FOUR_STYLES,
        charsets: FULL_CORE_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Fixedsys",
        is_fixed_pitch: true,
        is_truetype: false,
        is_screen: true,
        is_printer: false,
        pitch_and_family: FIXED_PITCH | FF_MODERN,
        styles: REGULAR_ONLY_STYLE,
        charsets: ANSI_ONLY_SCRIPT,
        raster_sizes: &[9],
    },
    FontCatalogEntry {
        face_name: "Georgia",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_ROMAN,
        styles: ALL_FOUR_STYLES,
        charsets: WESTERN_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Impact",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_SWISS,
        styles: REGULAR_ONLY_STYLE,
        charsets: WESTERN_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Lucida Console",
        is_fixed_pitch: true,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: FIXED_PITCH | FF_MODERN,
        styles: REGULAR_ONLY_STYLE,
        charsets: WESTERN_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Microsoft Sans Serif",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_SWISS,
        styles: REGULAR_ONLY_STYLE,
        charsets: FULL_CORE_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "MS Sans Serif",
        is_fixed_pitch: false,
        is_truetype: false,
        is_screen: true,
        is_printer: false,
        pitch_and_family: VARIABLE_PITCH | FF_SWISS,
        styles: REGULAR_AND_BOLD_STYLES,
        charsets: ANSI_ONLY_SCRIPT,
        raster_sizes: &[8, 10, 12, 14, 18, 24],
    },
    FontCatalogEntry {
        face_name: "Palatino Linotype",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_ROMAN,
        styles: ALL_FOUR_STYLES,
        charsets: WESTERN_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Segoe UI",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_SWISS,
        styles: ALL_FOUR_STYLES,
        charsets: FULL_CORE_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Symbol",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_ROMAN,
        styles: REGULAR_ONLY_STYLE,
        charsets: SYMBOL_ONLY_SCRIPT,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "System",
        is_fixed_pitch: false,
        is_truetype: false,
        is_screen: true,
        is_printer: false,
        pitch_and_family: VARIABLE_PITCH | FF_SWISS,
        styles: REGULAR_AND_BOLD_STYLES,
        charsets: ANSI_ONLY_SCRIPT,
        raster_sizes: &[10],
    },
    FontCatalogEntry {
        face_name: "Tahoma",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_SWISS,
        styles: REGULAR_AND_BOLD_STYLES,
        charsets: FULL_CORE_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Terminal",
        is_fixed_pitch: true,
        is_truetype: false,
        is_screen: true,
        is_printer: false,
        pitch_and_family: FIXED_PITCH | FF_MODERN,
        styles: REGULAR_ONLY_STYLE,
        charsets: OEM_ONLY_SCRIPT,
        raster_sizes: &[6, 9, 12],
    },
    FontCatalogEntry {
        face_name: "Times New Roman",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_ROMAN,
        styles: ALL_FOUR_STYLES,
        charsets: FULL_CORE_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Trebuchet MS",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_SWISS,
        styles: ALL_FOUR_STYLES,
        charsets: WESTERN_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Verdana",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_SWISS,
        styles: ALL_FOUR_STYLES,
        charsets: WESTERN_SCRIPTS,
        raster_sizes: &[],
    },
    FontCatalogEntry {
        face_name: "Wingdings",
        is_fixed_pitch: false,
        is_truetype: true,
        is_screen: true,
        is_printer: true,
        pitch_and_family: VARIABLE_PITCH | FF_DECORATIVE,
        styles: REGULAR_ONLY_STYLE,
        charsets: SYMBOL_ONLY_SCRIPT,
        raster_sizes: &[],
    },
];

// ============================================================================
// Exact Win32 LOGFONTW and CHOOSEFONTW Data Structures
// ============================================================================

/// Exact Win32 `LOGFONTW` (`wingdi.h`, 92 bytes on wire).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LogFontW {
    pub lf_height: i32,
    pub lf_width: i32,
    pub lf_escapement: i32,
    pub lf_orientation: i32,
    pub lf_weight: i32,
    pub lf_italic: u8,
    pub lf_underline: u8,
    pub lf_strike_out: u8,
    pub lf_char_set: u8,
    pub lf_out_precision: u8,
    pub lf_clip_precision: u8,
    pub lf_quality: u8,
    pub lf_pitch_and_family: u8,
    pub lf_face_name: [u16; LF_FACESIZE],
}

impl Default for LogFontW {
    fn default() -> Self {
        let mut lf = Self {
            lf_height: point_tenths_to_lf_height(100, 96),
            lf_width: 0,
            lf_escapement: 0,
            lf_orientation: 0,
            lf_weight: FW_NORMAL,
            lf_italic: 0,
            lf_underline: 0,
            lf_strike_out: 0,
            lf_char_set: ANSI_CHARSET,
            lf_out_precision: OUT_TT_PRECIS,
            lf_clip_precision: CLIP_DEFAULT_PRECIS,
            lf_quality: DEFAULT_QUALITY,
            lf_pitch_and_family: VARIABLE_PITCH | FF_SWISS,
            lf_face_name: [0; LF_FACESIZE],
        };
        lf.set_face_name("Arial");
        lf
    }
}

impl LogFontW {
    /// Creates a `LOGFONTW` from face name, point size in tenths (e.g. 120 = 12pt), and DPI.
    pub fn from_point_tenths(face_name: &str, point_size_tenths: i32, dpi: i32) -> Self {
        let mut lf = Self {
            lf_height: point_tenths_to_lf_height(point_size_tenths, dpi),
            ..Self::default()
        };
        lf.set_face_name(face_name);
        lf
    }

    /// Reads the NUL-terminated UTF-16 `lfFaceName` into a `String`.
    pub fn face_name_str(&self) -> String {
        let len = self
            .lf_face_name
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(LF_FACESIZE);
        String::from_utf16_lossy(&self.lf_face_name[..len])
    }

    /// Writes a Rust string into `lfFaceName` as NUL-terminated UTF-16 (max 31 code units).
    pub fn set_face_name(&mut self, name: &str) {
        self.lf_face_name = [0; LF_FACESIZE];
        for (slot, unit) in self
            .lf_face_name
            .iter_mut()
            .take(LF_FACESIZE - 1)
            .zip(name.encode_utf16())
        {
            *slot = unit;
        }
    }

    /// Serializes `LOGFONTW` into the exact 92-byte little-endian Win32 ABI layout.
    pub fn to_bytes(&self) -> [u8; LOGFONTW_SIZE] {
        let mut out = [0u8; LOGFONTW_SIZE];
        out[0..4].copy_from_slice(&self.lf_height.to_le_bytes());
        out[4..8].copy_from_slice(&self.lf_width.to_le_bytes());
        out[8..12].copy_from_slice(&self.lf_escapement.to_le_bytes());
        out[12..16].copy_from_slice(&self.lf_orientation.to_le_bytes());
        out[16..20].copy_from_slice(&self.lf_weight.to_le_bytes());
        out[20] = self.lf_italic;
        out[21] = self.lf_underline;
        out[22] = self.lf_strike_out;
        out[23] = self.lf_char_set;
        out[24] = self.lf_out_precision;
        out[25] = self.lf_clip_precision;
        out[26] = self.lf_quality;
        out[27] = self.lf_pitch_and_family;
        for (i, &unit) in self.lf_face_name.iter().enumerate() {
            let off = 28 + i * 2;
            out[off..off + 2].copy_from_slice(&unit.to_le_bytes());
        }
        out
    }

    /// Deserializes a 92-byte little-endian Win32 `LOGFONTW`.
    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < LOGFONTW_SIZE {
            return None;
        }
        let read_i32 = |off: usize| -> i32 {
            i32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
        };
        let mut lf_face_name = [0u16; LF_FACESIZE];
        for (i, slot) in lf_face_name.iter_mut().enumerate() {
            let off = 28 + i * 2;
            *slot = u16::from_le_bytes([bytes[off], bytes[off + 1]]);
        }
        Some(Self {
            lf_height: read_i32(0),
            lf_width: read_i32(4),
            lf_escapement: read_i32(8),
            lf_orientation: read_i32(12),
            lf_weight: read_i32(16),
            lf_italic: bytes[20],
            lf_underline: bytes[21],
            lf_strike_out: bytes[22],
            lf_char_set: bytes[23],
            lf_out_precision: bytes[24],
            lf_clip_precision: bytes[25],
            lf_quality: bytes[26],
            lf_pitch_and_family: bytes[27],
            lf_face_name,
        })
    }
}

/// Exact Win32 `MulDiv` conversion from `iPointSize` (tenths of a point) to negative `lfHeight`.
///
/// Formula from `comdlg32/font.c`: `lfHeight = -MulDiv(iPointSize, logPixelsY, 720)`.
pub const fn point_tenths_to_lf_height(point_size_tenths: i32, dpi: i32) -> i32 {
    let safe_dpi = if dpi <= 0 { 96 } else { dpi };
    -mul_div(point_size_tenths, safe_dpi, 720)
}

/// Exact Win32 `MulDiv` conversion from `lfHeight` to `iPointSize` in tenths of a point.
pub const fn lf_height_to_point_tenths(lf_height: i32, dpi: i32) -> i32 {
    let safe_dpi = if dpi <= 0 { 96 } else { dpi };
    mul_div(lf_height.abs(), 720, safe_dpi)
}

/// Converts `lfHeight` to whole-point `iPointSize` in tenths (matching `cmb3` initialization
/// in `comdlg32/font.c`: `MulDiv(abs(lfHeight), 72, dpi) * 10`).
pub const fn lf_height_to_whole_point_tenths(lf_height: i32, dpi: i32) -> i32 {
    let safe_dpi = if dpi <= 0 { 96 } else { dpi };
    mul_div(lf_height.abs(), 72, safe_dpi) * 10
}

/// Exact Win32 `CHOOSEFONTW` parameter block (`commdlg.h`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChooseFontW {
    pub l_struct_size: u32,
    pub hwnd_owner: u32,
    pub hdc: u32,
    pub log_font: LogFontW,
    /// Selected point size in tenths of a point (for example `100` = 10 pt, `120` = 12 pt).
    pub i_point_size: i32,
    pub flags: u32,
    /// Win32 `COLORREF` (`0x00BBGGRR`).
    pub rgb_colors: u32,
    pub l_cust_data: usize,
    pub lpsz_style: String,
    pub n_font_type: u16,
    /// Minimum allowed point size (in whole points) when `CF_LIMITSIZE` is set.
    pub n_size_min: i32,
    /// Maximum allowed point size (in whole points) when `CF_LIMITSIZE` is set.
    pub n_size_max: i32,
    /// Logical vertical DPI (`GetDeviceCaps(hdc, LOGPIXELSY)`), default 96.
    pub dpi: i32,
}

impl Default for ChooseFontW {
    fn default() -> Self {
        Self {
            l_struct_size: CHOOSEFONTW_SIZE_32,
            hwnd_owner: 0,
            hdc: 0,
            log_font: LogFontW::default(),
            i_point_size: 100,
            flags: CF_SCREENFONTS | CF_EFFECTS,
            rgb_colors: rgb(0, 0, 0),
            l_cust_data: 0,
            lpsz_style: String::from("Regular"),
            n_font_type: SCREEN_FONTTYPE | REGULAR_FONTTYPE,
            n_size_min: 8,
            n_size_max: 72,
            dpi: 96,
        }
    }
}

// ============================================================================
// Dialog State Machine & FormatCharDlgProc Implementation
// ============================================================================

/// Outcome of the modal `ChooseFontW` dialog.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChooseFontOutcome {
    Running,
    Ok,
    Cancel,
}

/// Return value from `ChooseFontDialog::handle_message`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DlgProcResult {
    pub handled: bool,
    pub outcome: ChooseFontOutcome,
    pub applied_log_font: Option<LogFontW>,
    pub help_requested: bool,
    pub validation_error: Option<String>,
}

impl DlgProcResult {
    fn handled(outcome: ChooseFontOutcome) -> Self {
        Self {
            handled: true,
            outcome,
            applied_log_font: None,
            help_requested: false,
            validation_error: None,
        }
    }

    fn unhandled(outcome: ChooseFontOutcome) -> Self {
        Self {
            handled: false,
            outcome,
            applied_log_font: None,
            help_requested: false,
            validation_error: None,
        }
    }
}

/// Live reassembled `comdlg32!FormatCharDlgProc` dialog instance.
#[derive(Clone, Debug)]
pub struct ChooseFontDialog {
    pub cf: ChooseFontW,
    pub tree: RecompDialogTree,
    pub outcome: ChooseFontOutcome,
    pub last_error: u32,
    /// Filtered font list currently populated in `cmb1`.
    pub fonts: Vec<FontCatalogEntry>,
    pub selected_font_idx: Option<usize>,
    pub font_edit_text: String,
    pub font_scroll_top: usize,
    /// Styles currently populated in `cmb2` for the selected font.
    pub styles: Vec<FontStyleEntry>,
    pub selected_style_idx: Option<usize>,
    pub style_edit_text: String,
    /// Point sizes currently populated in `cmb3`.
    pub sizes: Vec<i32>,
    pub selected_size_idx: Option<usize>,
    pub size_edit_text: String,
    pub size_scroll_top: usize,
    /// Color index in `STANDARD_FONT_COLORS` for `cmb4`.
    pub selected_color_idx: usize,
    /// Scripts currently populated in `cmb5`.
    pub scripts: Vec<ScriptEntry>,
    pub selected_script_idx: usize,
    /// Active working `LOGFONTW` before OK/Apply commits to `cf.log_font`.
    pub working_log_font: LogFontW,
    pub working_point_size_tenths: i32,
    pub working_rgb_colors: u32,
    pub working_font_type: u16,
    pub apply_count: u32,
    pub help_count: u32,
    pub last_validation_error: Option<String>,
}

impl ChooseFontDialog {
    /// Validates `CHOOSEFONTW` flags/sizes and constructs the live dialog with `FORMATDLGORD31`.
    ///
    /// Returns `Err(cderr_code)` matching `comdlg32!CommDlgExtendedError` on invalid input
    /// (such as `CDERR_STRUCTSIZE`, `CFERR_NOFONTS`, or `CFERR_MAXLESSTHANMIN`).
    pub fn new(
        cf: ChooseFontW,
        base_hwnd: u32,
        base_units: DialogBaseUnits,
    ) -> Result<Self, u32> {
        Self::new_with_catalog(cf, STANDARD_WINDOWS_FONTS, base_hwnd, base_units)
    }

    /// Same as [`Self::new`], but accepts a custom font catalog (useful for testing `CFERR_NOFONTS`).
    pub fn new_with_catalog(
        cf: ChooseFontW,
        catalog: &[FontCatalogEntry],
        base_hwnd: u32,
        base_units: DialogBaseUnits,
    ) -> Result<Self, u32> {
        if cf.l_struct_size != CHOOSEFONTW_SIZE_32 && cf.l_struct_size != CHOOSEFONTW_SIZE_64 {
            return Err(CDERR_STRUCTSIZE);
        }
        if (cf.flags & CF_BOTH) == 0 {
            return Err(CFERR_NOFONTS);
        }
        if (cf.flags & CF_LIMITSIZE) != 0 && cf.n_size_max < cf.n_size_min {
            return Err(CFERR_MAXLESSTHANMIN);
        }

        let fonts = filter_font_catalog(catalog, cf.flags, cf.log_font.lf_char_set);
        if fonts.is_empty() {
            return Err(CFERR_NOFONTS);
        }

        let tree = RecompDialogTree::from_spec(&FORMATDLGORD31_DIALOG_SPEC, base_hwnd, base_units);
        let working_log_font = cf.log_font.clone();
        let working_point_size_tenths = if cf.i_point_size > 0 {
            cf.i_point_size
        } else {
            100
        };
        let working_rgb_colors = cf.rgb_colors;
        let working_font_type = cf.n_font_type;

        let mut dlg = Self {
            cf,
            tree,
            outcome: ChooseFontOutcome::Running,
            last_error: CDERR_NONE,
            fonts,
            selected_font_idx: None,
            font_edit_text: String::new(),
            font_scroll_top: 0,
            styles: Vec::new(),
            selected_style_idx: None,
            style_edit_text: String::new(),
            sizes: Vec::new(),
            selected_size_idx: None,
            size_edit_text: String::new(),
            size_scroll_top: 0,
            selected_color_idx: 0,
            scripts: Vec::new(),
            selected_script_idx: 0,
            working_log_font,
            working_point_size_tenths,
            working_rgb_colors,
            working_font_type,
            apply_count: 0,
            help_count: 0,
            last_validation_error: None,
        };
        dlg.init_dialog();
        Ok(dlg)
    }

    /// Performs `WM_INITDIALOG` setup matching NT 5.1 `FormatCharDlgProc`.
    fn init_dialog(&mut self) {
        self.apply_flag_visibility();

        // Determine initial font face selection.
        let init_from_lf = (self.cf.flags & CF_INITTOLOGFONTSTRUCT) != 0;
        let no_face_sel = (self.cf.flags & CF_NOFACESEL) != 0;
        let no_style_sel = (self.cf.flags & CF_NOSTYLESEL) != 0;
        let no_size_sel = (self.cf.flags & CF_NOSIZESEL) != 0;

        if no_face_sel {
            self.selected_font_idx = None;
            self.font_edit_text.clear();
        } else if init_from_lf {
            let wanted = self.cf.log_font.face_name_str();
            if let Some(idx) = self
                .fonts
                .iter()
                .position(|f| f.face_name.eq_ignore_ascii_case(&wanted))
            {
                self.selected_font_idx = Some(idx);
                self.font_edit_text = self.fonts[idx].face_name.to_string();
            } else {
                self.selected_font_idx = Some(0);
                self.font_edit_text = self.fonts[0].face_name.to_string();
            }
        } else {
            self.selected_font_idx = Some(0);
            self.font_edit_text = self.fonts[0].face_name.to_string();
        }

        // Populate styles, sizes, and scripts for the active font.
        self.rebuild_styles_for_current_font();
        self.rebuild_sizes_for_current_font();
        self.rebuild_scripts_for_current_font();

        // Style selection.
        if no_style_sel {
            self.selected_style_idx = None;
            self.style_edit_text.clear();
        } else if (self.cf.flags & CF_USESTYLE) != 0 && !self.cf.lpsz_style.is_empty() {
            if let Some(idx) = self
                .styles
                .iter()
                .position(|s| s.name.eq_ignore_ascii_case(&self.cf.lpsz_style))
            {
                self.selected_style_idx = Some(idx);
                self.style_edit_text = self.styles[idx].name.to_string();
            } else {
                self.select_default_style();
            }
        } else if init_from_lf {
            let want_bold = self.cf.log_font.lf_weight >= FW_BOLD;
            let want_italic = self.cf.log_font.lf_italic != 0;
            if let Some(idx) = self
                .styles
                .iter()
                .position(|s| (s.weight >= FW_BOLD) == want_bold && s.italic == want_italic)
            {
                self.selected_style_idx = Some(idx);
                self.style_edit_text = self.styles[idx].name.to_string();
            } else {
                self.select_default_style();
            }
        } else {
            self.select_default_style();
        }

        // Size selection.
        if no_size_sel {
            self.selected_size_idx = None;
            self.size_edit_text.clear();
        } else {
            let target_tenths = if init_from_lf && self.cf.log_font.lf_height != 0 {
                lf_height_to_whole_point_tenths(self.cf.log_font.lf_height, self.cf.dpi)
            } else if self.cf.i_point_size > 0 {
                self.cf.i_point_size
            } else {
                100
            };
            let target_pt = (target_tenths / 10).max(1);
            let clamped_pt = if (self.cf.flags & CF_LIMITSIZE) != 0 {
                target_pt.clamp(self.cf.n_size_min, self.cf.n_size_max)
            } else {
                target_pt
            };
            self.working_point_size_tenths = clamped_pt * 10;
            self.size_edit_text = clamped_pt.to_string();
            self.selected_size_idx = self.sizes.iter().position(|&sz| sz == clamped_pt);
        }

        // Effects (Strikeout, Underline, Color).
        if init_from_lf && (self.cf.flags & CF_EFFECTS) != 0 {
            self.working_log_font.lf_strike_out = u8::from(self.cf.log_font.lf_strike_out != 0);
            self.working_log_font.lf_underline = u8::from(self.cf.log_font.lf_underline != 0);
        } else {
            self.working_log_font.lf_strike_out = 0;
            self.working_log_font.lf_underline = 0;
        }
        self.set_child_checked(CHX1, self.working_log_font.lf_strike_out != 0);
        self.set_child_checked(CHX2, self.working_log_font.lf_underline != 0);

        self.selected_color_idx = STANDARD_FONT_COLORS
            .iter()
            .position(|c| c.colorref == self.cf.rgb_colors)
            .unwrap_or(0);
        self.working_rgb_colors = STANDARD_FONT_COLORS[self.selected_color_idx].colorref;

        // Script / charset selection.
        if init_from_lf {
            if let Some(idx) = self
                .scripts
                .iter()
                .position(|s| s.charset == self.cf.log_font.lf_char_set)
            {
                self.selected_script_idx = idx;
            } else {
                self.selected_script_idx = 0;
            }
        } else {
            self.selected_script_idx = 0;
        }

        self.sync_working_log_font();
        self.sync_tree_texts();
    }

    fn apply_flag_visibility(&mut self) {
        let show_effects = (self.cf.flags & CF_EFFECTS) != 0;
        for id in [GRP1, CHX1, CHX2, STC4, CMB4] {
            self.set_child_vis_enabled(id, show_effects, show_effects);
        }
        let show_apply = (self.cf.flags & CF_APPLY) != 0;
        self.set_child_vis_enabled(PSH3, show_apply, show_apply);

        let show_help = (self.cf.flags & CF_SHOWHELP) != 0;
        self.set_child_vis_enabled(PSH_HELP, show_help, show_help);

        let allow_script = (self.cf.flags & CF_NOSCRIPTSEL) == 0;
        self.set_child_vis_enabled(CMB5, true, allow_script);
    }

    fn set_child_vis_enabled(&mut self, control_id: u32, visible: bool, enabled: bool) {
        if let Some(c) = self
            .tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.visible = visible;
            c.enabled = enabled;
        }
    }

    fn set_child_checked(&mut self, control_id: u32, checked: bool) {
        if let Some(c) = self
            .tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.checked = checked;
        }
    }

    fn select_default_style(&mut self) {
        if !self.styles.is_empty() {
            self.selected_style_idx = Some(0);
            self.style_edit_text = self.styles[0].name.to_string();
        } else {
            self.selected_style_idx = None;
            self.style_edit_text.clear();
        }
    }

    fn current_font_entry(&self) -> Option<&FontCatalogEntry> {
        self.selected_font_idx.and_then(|idx| self.fonts.get(idx))
    }

    fn rebuild_styles_for_current_font(&mut self) {
        let prev_name = self.style_edit_text.clone();
        if let Some(entry) = self.current_font_entry() {
            self.styles = entry.styles.to_vec();
        } else {
            self.styles = ALL_FOUR_STYLES.to_vec();
        }
        if !prev_name.is_empty() {
            if let Some(idx) = self
                .styles
                .iter()
                .position(|s| s.name.eq_ignore_ascii_case(&prev_name))
            {
                self.selected_style_idx = Some(idx);
                self.style_edit_text = self.styles[idx].name.to_string();
            } else {
                self.select_default_style();
            }
        }
    }

    fn rebuild_sizes_for_current_font(&mut self) {
        let raw_sizes: &[i32] = match self.current_font_entry() {
            Some(entry) if !entry.raster_sizes.is_empty() => entry.raster_sizes,
            _ => STANDARD_TT_POINT_SIZES,
        };
        if (self.cf.flags & CF_LIMITSIZE) != 0 {
            self.sizes = raw_sizes
                .iter()
                .copied()
                .filter(|&pt| pt >= self.cf.n_size_min && pt <= self.cf.n_size_max)
                .collect();
        } else {
            self.sizes = raw_sizes.to_vec();
        }
        let cur_pt = self.working_point_size_tenths / 10;
        self.selected_size_idx = self.sizes.iter().position(|&pt| pt == cur_pt);
    }

    fn rebuild_scripts_for_current_font(&mut self) {
        let prev_charset = self
            .scripts
            .get(self.selected_script_idx)
            .map(|s| s.charset)
            .unwrap_or(self.working_log_font.lf_char_set);
        let charsets: &[u8] = match self.current_font_entry() {
            Some(entry) => entry.charsets,
            None => ANSI_ONLY_SCRIPT,
        };
        self.scripts = charsets
            .iter()
            .copied()
            .map(script_entry_for_charset)
            .collect();
        if self.scripts.is_empty() {
            self.scripts.push(STANDARD_SCRIPTS[0]);
        }
        self.selected_script_idx = self
            .scripts
            .iter()
            .position(|s| s.charset == prev_charset)
            .unwrap_or(0);
    }

    fn sync_working_log_font(&mut self) {
        self.working_log_font.set_face_name(&self.font_edit_text);
        self.working_log_font.lf_height =
            point_tenths_to_lf_height(self.working_point_size_tenths, self.cf.dpi);

        let mut font_type: u16 = 0;
        if let Some(entry) = self.current_font_entry().copied() {
            self.working_log_font.lf_pitch_and_family = entry.pitch_and_family;
            self.working_log_font.lf_out_precision = if entry.is_truetype {
                OUT_TT_PRECIS
            } else {
                OUT_DEFAULT_PRECIS
            };
            if entry.is_screen {
                font_type |= SCREEN_FONTTYPE;
            }
            if entry.is_printer {
                font_type |= PRINTER_FONTTYPE;
            }
        } else {
            font_type |= SCREEN_FONTTYPE;
        }

        if let Some(style) = self
            .selected_style_idx
            .and_then(|idx| self.styles.get(idx))
            .copied()
        {
            self.working_log_font.lf_weight = style.weight;
            self.working_log_font.lf_italic = u8::from(style.italic);
            font_type |= style.font_type_bits;
        } else {
            self.working_log_font.lf_weight = FW_NORMAL;
            self.working_log_font.lf_italic = 0;
            font_type |= REGULAR_FONTTYPE;
        }

        if let Some(script) = self.scripts.get(self.selected_script_idx) {
            self.working_log_font.lf_char_set = script.charset;
        }

        self.working_font_type = font_type;
    }

    fn sync_tree_texts(&mut self) {
        self.tree.set_dlg_item_text(CMB1, self.font_edit_text.clone());
        self.tree.set_dlg_item_text(CMB2, self.style_edit_text.clone());
        self.tree.set_dlg_item_text(CMB3, self.size_edit_text.clone());
        self.tree.set_dlg_item_text(
            CMB4,
            STANDARD_FONT_COLORS[self.selected_color_idx].name,
        );
        let script_name = self
            .scripts
            .get(self.selected_script_idx)
            .map(|s| s.name)
            .unwrap_or("Western");
        self.tree.set_dlg_item_text(CMB5, script_name);

        let sample_text = self
            .scripts
            .get(self.selected_script_idx)
            .map(|s| s.sample_text)
            .unwrap_or("AaBbYyZz");
        self.tree.set_dlg_item_text(STC5, sample_text);

        let desc = match self.current_font_entry() {
            Some(entry) if entry.is_truetype => {
                "This is a TrueType font. This same font will be used on both your printer and your screen."
            }
            Some(entry) if entry.is_screen => {
                "This is a screen font. The closest matching printer font will be used for printing."
            }
            Some(_) => {
                "This is a printer font. The closest matching screen font will be used for display."
            }
            None => "There is no font with that name. Choose a font from the list of fonts.",
        };
        self.tree.set_dlg_item_text(STC6, desc);
    }

    /// Commits current working selections back into `self.cf`.
    fn commit_to_choose_font(&mut self) {
        self.sync_working_log_font();
        self.cf.log_font = self.working_log_font.clone();
        self.cf.i_point_size = self.working_point_size_tenths;
        self.cf.rgb_colors = self.working_rgb_colors;
        self.cf.n_font_type = self.working_font_type;
        self.cf.lpsz_style = self.style_edit_text.clone();
    }

    /// Validates current selections against `CF_FORCEFONTEXIST` and `CF_LIMITSIZE`.
    fn validate_before_commit(&self) -> Result<(), String> {
        if (self.cf.flags & CF_FORCEFONTEXIST) != 0 {
            let exists = self
                .fonts
                .iter()
                .any(|f| f.face_name.eq_ignore_ascii_case(&self.font_edit_text));
            if !exists {
                return Err(format!(
                    "There is no font with the name '{}'. Choose a font from the list of fonts.",
                    self.font_edit_text
                ));
            }
        }
        if (self.cf.flags & CF_LIMITSIZE) != 0 {
            let pt = self.working_point_size_tenths / 10;
            if pt < self.cf.n_size_min || pt > self.cf.n_size_max {
                return Err(format!(
                    "Size must be between {} and {} points.",
                    self.cf.n_size_min, self.cf.n_size_max
                ));
            }
        }
        Ok(())
    }

    // ------------------------------------------------------------------------
    // Interactive Selection Helpers (used by DlgProc and callers)
    // ------------------------------------------------------------------------

    /// Selects a font by index in `cmb1`.
    pub fn select_font_index(&mut self, index: usize) -> bool {
        if index >= self.fonts.len() {
            return false;
        }
        self.selected_font_idx = Some(index);
        self.font_edit_text = self.fonts[index].face_name.to_string();
        self.rebuild_styles_for_current_font();
        self.rebuild_sizes_for_current_font();
        self.rebuild_scripts_for_current_font();
        self.sync_working_log_font();
        self.sync_tree_texts();
        true
    }

    /// Selects a font by face name (case-insensitive) in `cmb1`.
    pub fn select_font_name(&mut self, name: &str) -> bool {
        if let Some(idx) = self
            .fonts
            .iter()
            .position(|f| f.face_name.eq_ignore_ascii_case(name))
        {
            self.select_font_index(idx)
        } else {
            self.selected_font_idx = None;
            self.font_edit_text = name.to_string();
            self.sync_working_log_font();
            self.sync_tree_texts();
            false
        }
    }

    /// Selects a font style by index in `cmb2`.
    pub fn select_style_index(&mut self, index: usize) -> bool {
        if index >= self.styles.len() {
            return false;
        }
        self.selected_style_idx = Some(index);
        self.style_edit_text = self.styles[index].name.to_string();
        self.sync_working_log_font();
        self.sync_tree_texts();
        true
    }

    /// Selects a point size by index in `cmb3`.
    pub fn select_size_index(&mut self, index: usize) -> bool {
        if index >= self.sizes.len() {
            return false;
        }
        let pt = self.sizes[index];
        self.selected_size_idx = Some(index);
        self.working_point_size_tenths = pt * 10;
        self.size_edit_text = pt.to_string();
        self.sync_working_log_font();
        self.sync_tree_texts();
        true
    }

    /// Sets the size edit box text (for example `"14"` or `"10.5"`), updating `iPointSize` and `lfHeight`.
    pub fn set_size_text(&mut self, text: &str) -> bool {
        self.size_edit_text = text.to_string();
        if let Some(tenths) = parse_point_size_tenths(text) {
            self.working_point_size_tenths = tenths;
            let whole = if tenths % 10 == 0 {
                Some(tenths / 10)
            } else {
                None
            };
            self.selected_size_idx = whole.and_then(|pt| self.sizes.iter().position(|&s| s == pt));
            self.sync_working_log_font();
            self.sync_tree_texts();
            true
        } else {
            self.selected_size_idx = None;
            self.sync_tree_texts();
            false
        }
    }

    /// Selects a color by index in `cmb4`.
    pub fn select_color_index(&mut self, index: usize) -> bool {
        if index >= STANDARD_FONT_COLORS.len() {
            return false;
        }
        self.selected_color_idx = index;
        self.working_rgb_colors = STANDARD_FONT_COLORS[index].colorref;
        self.sync_tree_texts();
        true
    }

    /// Selects a script by index in `cmb5`.
    pub fn select_script_index(&mut self, index: usize) -> bool {
        if (self.cf.flags & CF_NOSCRIPTSEL) != 0 || index >= self.scripts.len() {
            return false;
        }
        self.selected_script_idx = index;
        self.sync_working_log_font();
        self.sync_tree_texts();
        true
    }

    /// Toggles `chx1` (Strikeout) when `CF_EFFECTS` is active.
    pub fn toggle_strikeout(&mut self) -> bool {
        if (self.cf.flags & CF_EFFECTS) == 0 {
            return false;
        }
        let next = self.working_log_font.lf_strike_out == 0;
        self.working_log_font.lf_strike_out = u8::from(next);
        self.set_child_checked(CHX1, next);
        true
    }

    /// Toggles `chx2` (Underline) when `CF_EFFECTS` is active.
    pub fn toggle_underline(&mut self) -> bool {
        if (self.cf.flags & CF_EFFECTS) == 0 {
            return false;
        }
        let next = self.working_log_font.lf_underline == 0;
        self.working_log_font.lf_underline = u8::from(next);
        self.set_child_checked(CHX2, next);
        true
    }

    // ------------------------------------------------------------------------
    // Win32 FormatCharDlgProc Message Dispatch
    // ------------------------------------------------------------------------

    /// Dispatches a Win32 dialog message to `FormatCharDlgProc`.
    ///
    /// For `WM_COMMAND`, `wparam = make_wparam(control_id, notify_code)` and `lparam`
    /// carries the selected list index for `CBN_SELCHANGE` notifications.
    pub fn handle_message(&mut self, msg: u32, wparam: usize, lparam: isize) -> DlgProcResult {
        match msg {
            WM_INITDIALOG => {
                self.init_dialog();
                DlgProcResult::handled(self.outcome)
            }
            WM_CLOSE => {
                self.outcome = ChooseFontOutcome::Cancel;
                DlgProcResult::handled(self.outcome)
            }
            WM_COMMAND => {
                let control_id = (wparam & 0xFFFF) as u32;
                let notify = ((wparam >> 16) & 0xFFFF) as u16;
                self.handle_wm_command(control_id, notify, lparam)
            }
            WM_CHOOSEFONT_SETFLAGS => {
                self.cf.flags = lparam as u32;
                self.apply_flag_visibility();
                self.rebuild_sizes_for_current_font();
                self.sync_tree_texts();
                DlgProcResult::handled(self.outcome)
            }
            WM_LBUTTONDOWN => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.handle_lbutton(x, y, false)
            }
            WM_LBUTTONDBLCLK => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.handle_lbutton(x, y, true)
            }
            WM_PAINT => DlgProcResult::handled(self.outcome),
            _ => DlgProcResult::unhandled(self.outcome),
        }
    }

    /// Handles `WM_CHOOSEFONT_GETLOGFONT` by returning the current live `LOGFONTW`.
    pub fn handle_get_logfont(&mut self) -> LogFontW {
        self.sync_working_log_font();
        self.working_log_font.clone()
    }

    /// Handles `WM_CHOOSEFONT_SETLOGFONT` by updating the dialog from a new `LOGFONTW`.
    pub fn handle_set_logfont(&mut self, lf: &LogFontW) {
        self.cf.log_font = lf.clone();
        self.cf.flags |= CF_INITTOLOGFONTSTRUCT;
        self.init_dialog();
    }

    fn handle_wm_command(&mut self, control_id: u32, notify: u16, lparam: isize) -> DlgProcResult {
        match control_id {
            CMB1 if notify == CBN_SELCHANGE => {
                if lparam >= 0 {
                    self.select_font_index(lparam as usize);
                }
                DlgProcResult::handled(self.outcome)
            }
            CMB1 if notify == CBN_DBLCLK => {
                if lparam >= 0 {
                    self.select_font_index(lparam as usize);
                }
                self.handle_ok_command()
            }
            CMB2 if notify == CBN_SELCHANGE => {
                if lparam >= 0 {
                    self.select_style_index(lparam as usize);
                }
                DlgProcResult::handled(self.outcome)
            }
            CMB2 if notify == CBN_DBLCLK => {
                if lparam >= 0 {
                    self.select_style_index(lparam as usize);
                }
                self.handle_ok_command()
            }
            CMB3 if notify == CBN_SELCHANGE => {
                if lparam >= 0 {
                    self.select_size_index(lparam as usize);
                }
                DlgProcResult::handled(self.outcome)
            }
            CMB3 if notify == CBN_DBLCLK => {
                if lparam >= 0 {
                    self.select_size_index(lparam as usize);
                }
                self.handle_ok_command()
            }
            CMB4 if notify == CBN_SELCHANGE => {
                if lparam >= 0 {
                    self.select_color_index(lparam as usize);
                }
                DlgProcResult::handled(self.outcome)
            }
            CMB5 if notify == CBN_SELCHANGE => {
                if lparam >= 0 {
                    self.select_script_index(lparam as usize);
                }
                DlgProcResult::handled(self.outcome)
            }
            CHX1 if notify == BN_CLICKED => {
                self.toggle_strikeout();
                DlgProcResult::handled(self.outcome)
            }
            CHX2 if notify == BN_CLICKED => {
                self.toggle_underline();
                DlgProcResult::handled(self.outcome)
            }
            IDOK if notify == BN_CLICKED => self.handle_ok_command(),
            IDCANCEL if notify == BN_CLICKED => {
                self.outcome = ChooseFontOutcome::Cancel;
                DlgProcResult::handled(self.outcome)
            }
            PSH3 if notify == BN_CLICKED && (self.cf.flags & CF_APPLY) != 0 => {
                if let Err(err) = self.validate_before_commit() {
                    self.last_validation_error = Some(err.clone());
                    let mut res = DlgProcResult::handled(self.outcome);
                    res.validation_error = Some(err);
                    return res;
                }
                self.last_validation_error = None;
                self.commit_to_choose_font();
                self.apply_count += 1;
                let mut res = DlgProcResult::handled(self.outcome);
                res.applied_log_font = Some(self.cf.log_font.clone());
                res
            }
            PSH_HELP if notify == BN_CLICKED && (self.cf.flags & CF_SHOWHELP) != 0 => {
                self.help_count += 1;
                let mut res = DlgProcResult::handled(self.outcome);
                res.help_requested = true;
                res
            }
            _ => DlgProcResult::unhandled(self.outcome),
        }
    }

    fn handle_ok_command(&mut self) -> DlgProcResult {
        if let Err(err) = self.validate_before_commit() {
            self.last_validation_error = Some(err.clone());
            let mut res = DlgProcResult::handled(self.outcome);
            res.validation_error = Some(err);
            return res;
        }
        self.last_validation_error = None;
        self.commit_to_choose_font();
        self.outcome = ChooseFontOutcome::Ok;
        DlgProcResult::handled(self.outcome)
    }

    fn handle_lbutton(&mut self, x: i32, y: i32, double_click: bool) -> DlgProcResult {
        // Hit-test controls in reverse Z-order, skipping groupboxes so inner controls receive clicks.
        let hit = self
            .tree
            .children
            .iter()
            .rev()
            .find(|c| {
                if !c.visible || !c.enabled {
                    return false;
                }
                if c.control_id == GRP1 || c.control_id == GRP2 {
                    return false;
                }
                let hit_rect = match c.control_id {
                    CMB4 | CMB5 => PxRect {
                        x: c.rect.x,
                        y: c.rect.y,
                        w: c.rect.w,
                        h: DROPDOWN_CLOSED_H,
                    },
                    _ => c.rect,
                };
                hit_rect.contains(x, y)
            })
            .map(|c| (c.control_id, c.rect));

        let Some((control_id, rect)) = hit else {
            return DlgProcResult::unhandled(self.outcome);
        };

        let list_notify = if double_click { CBN_DBLCLK } else { CBN_SELCHANGE };

        match control_id {
            IDOK | IDCANCEL | PSH3 | PSH_HELP | CHX1 | CHX2 => {
                self.handle_wm_command(control_id, BN_CLICKED, 0)
            }
            CMB1 => {
                let list_top = rect.y + SIMPLE_COMBO_EDIT_H + 2;
                if y >= list_top {
                    let sb_x = rect.x + rect.w - SCROLLBAR_W - 2;
                    if x >= sb_x && rect.w > SCROLLBAR_W + 4 {
                        let mid_y = list_top + (rect.y + rect.h - list_top) / 2;
                        if y < mid_y {
                            self.font_scroll_top = self.font_scroll_top.saturating_sub(1);
                        } else if self.font_scroll_top + 1 < self.fonts.len() {
                            self.font_scroll_top += 1;
                        }
                        return DlgProcResult::handled(self.outcome);
                    }
                    let row = ((y - list_top) / LIST_ROW_H) as usize;
                    let idx = self.font_scroll_top + row;
                    if idx < self.fonts.len() {
                        return self.handle_wm_command(CMB1, list_notify, idx as isize);
                    }
                }
                DlgProcResult::handled(self.outcome)
            }
            CMB2 => {
                let list_top = rect.y + SIMPLE_COMBO_EDIT_H + 2;
                if y >= list_top {
                    let row = ((y - list_top) / LIST_ROW_H) as usize;
                    if row < self.styles.len() {
                        return self.handle_wm_command(CMB2, list_notify, row as isize);
                    }
                }
                DlgProcResult::handled(self.outcome)
            }
            CMB3 => {
                let list_top = rect.y + SIMPLE_COMBO_EDIT_H + 2;
                if y >= list_top {
                    let sb_x = rect.x + rect.w - SCROLLBAR_W - 2;
                    if x >= sb_x && rect.w > SCROLLBAR_W + 4 {
                        let mid_y = list_top + (rect.y + rect.h - list_top) / 2;
                        if y < mid_y {
                            self.size_scroll_top = self.size_scroll_top.saturating_sub(1);
                        } else if self.size_scroll_top + 1 < self.sizes.len() {
                            self.size_scroll_top += 1;
                        }
                        return DlgProcResult::handled(self.outcome);
                    }
                    let row = ((y - list_top) / LIST_ROW_H) as usize;
                    let idx = self.size_scroll_top + row;
                    if idx < self.sizes.len() {
                        return self.handle_wm_command(CMB3, list_notify, idx as isize);
                    }
                }
                DlgProcResult::handled(self.outcome)
            }
            CMB4 => {
                let next = (self.selected_color_idx + 1) % STANDARD_FONT_COLORS.len();
                self.handle_wm_command(CMB4, CBN_SELCHANGE, next as isize)
            }
            CMB5 => {
                if !self.scripts.is_empty() {
                    let next = (self.selected_script_idx + 1) % self.scripts.len();
                    return self.handle_wm_command(CMB5, CBN_SELCHANGE, next as isize);
                }
                DlgProcResult::handled(self.outcome)
            }
            _ => DlgProcResult::unhandled(self.outcome),
        }
    }

    // ------------------------------------------------------------------------
    // Authentic Classic Win32 RGBA32 Rendering + Live AaBbYyZz Sample Preview
    // ------------------------------------------------------------------------

    /// Returns the dialog client dimensions `(width, height)` in pixels.
    pub fn client_dimensions(&self) -> (u32, u32) {
        (
            self.tree.client_size.w.max(1) as u32,
            self.tree.client_size.h.max(1) as u32,
        )
    }

    /// Renders the complete `FORMATDLGORD31` dialog into a straight-alpha RGBA32 framebuffer,
    /// delegating to [`Self::render_rgba32_themed`] with [`ThemeEra::Classic9x2k`].
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = vec![0u8; (width as usize).saturating_mul(height as usize).saturating_mul(4)];
        self.render_rgba32_themed(&mut buf, width, height, ThemeEra::Classic9x2k);
        buf
    }

    /// Renders the complete `FORMATDLGORD31` dialog into `buf` (`width * height * 4` RGBA32 bytes)
    /// using `RecompDialogTree::render_rgba32_themed_into` for authentic per-era controls, plus
    /// crisp themed Font/Style/Size simple combobox lists, Color swatch dropdown, Script dropdown,
    /// and a live clipped `AaBbYyZz` Sample preview box.
    pub fn render_rgba32_themed(&self, buf: &mut [u8], width: u32, height: u32, era: ThemeEra) {
        let w = width as usize;
        let h = height as usize;
        let needed = w.saturating_mul(h).saturating_mul(4);
        if needed == 0 || buf.len() < needed {
            return;
        }

        // 1. Base dialog background, groupboxes, pushbuttons, checkboxes, and static labels.
        self.tree.render_rgba32_themed_into(buf, width, height, era);
        let bg = dialog_bg_for_era(era);

        // 2. Specialized comdlg32 Font controls + live Sample preview in exact DLGTEMPLATE order.
        for c in &self.tree.children {
            if !c.visible {
                continue;
            }
            match c.control_id {
                CMB1 => self.draw_font_combo_themed(buf, w, h, c.rect, era),
                CMB2 => self.draw_style_combo_themed(buf, w, h, c.rect, era),
                CMB3 => self.draw_size_combo_themed(buf, w, h, c.rect, era),
                CMB4 => self.draw_color_dropdown_themed(buf, w, h, c.rect, c.enabled, era),
                CMB5 => self.draw_script_dropdown_themed(buf, w, h, c.rect, c.enabled, era),
                STC5 => self.draw_sample_preview_themed(buf, w, h, c.rect, era),
                STC6 => {
                    fill_rect(buf, w, h, c.rect, bg);
                    draw_wrapped_static(buf, w, h, c.rect, &c.text, era.palette().control_text);
                }
                _ => {}
            }
        }
    }

    fn draw_simple_combo_chrome(
        buf: &mut [u8],
        w: usize,
        h: usize,
        r: PxRect,
        edit_text: &str,
        era: ThemeEra,
    ) -> PxRect {
        let edit_r = ThemeRect::new(r.x, r.y, r.w, SIMPLE_COMBO_EDIT_H);
        let list_r = PxRect {
            x: r.x,
            y: r.y + SIMPLE_COMBO_EDIT_H + 1,
            w: r.w,
            h: (r.h - SIMPLE_COMBO_EDIT_H - 1).max(16),
        };
        uxtheme::draw_theme_background_rgba32(
            buf,
            w,
            h,
            era,
            ThemePart::Edit,
            ControlState::Normal,
            edit_r,
            Some(edit_text),
            0,
        );
        let list_tr = ThemeRect::new(list_r.x, list_r.y, list_r.w, list_r.h);
        uxtheme::draw_theme_background_rgba32(
            buf,
            w,
            h,
            era,
            ThemePart::Edit,
            ControlState::Normal,
            list_tr,
            None,
            0,
        );
        let inset = if era == ThemeEra::Classic9x2k { 2 } else { 1 };
        if list_r.w > SCROLLBAR_W + inset * 2 && list_r.h > inset * 2 + 4 {
            let sb_tr = ThemeRect::new(
                list_r.x + list_r.w - SCROLLBAR_W - inset,
                list_r.y + inset,
                SCROLLBAR_W,
                list_r.h - inset * 2,
            );
            uxtheme::draw_theme_background_rgba32(
                buf,
                w,
                h,
                era,
                ThemePart::ScrollBar,
                ControlState::Normal,
                sb_tr,
                None,
                20,
            );
        }
        list_r
    }

    fn draw_font_combo_themed(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect, era: ThemeEra) {
        let list_r = Self::draw_simple_combo_chrome(buf, w, h, r, &self.font_edit_text, era);
        let inset = if era == ThemeEra::Classic9x2k { 2 } else { 1 };
        let (sel_bg, sel_fg) = selection_colors_for_era(era);
        let pal = era.palette();

        let inner_w = (list_r.w - SCROLLBAR_W - inset * 2 - 1).max(8);
        let max_rows = ((list_r.h - inset * 2) / LIST_ROW_H).max(1) as usize;
        for row in 0..max_rows {
            let idx = self.font_scroll_top + row;
            let Some(entry) = self.fonts.get(idx) else {
                break;
            };
            let row_r = PxRect {
                x: list_r.x + inset,
                y: list_r.y + inset + (row as i32) * LIST_ROW_H,
                w: inner_w,
                h: LIST_ROW_H,
            };
            let selected = self.selected_font_idx == Some(idx);
            if selected {
                fill_rect(buf, w, h, row_r, sel_bg);
            }
            let fg = if selected { sel_fg } else { pal.control_text };
            let text_x = if entry.is_truetype {
                let tt_col = if selected {
                    sel_fg
                } else {
                    [0x00, 0x40, 0x80, 0xFF]
                };
                draw_text_rgba32(
                    buf,
                    w,
                    row_r.x + 2,
                    row_r.y + 2,
                    "TT",
                    tt_col,
                    TextStyle::bold(9.0),
                    row_r.x + 16,
                );
                row_r.x + 17
            } else {
                row_r.x + 4
            };
            draw_text_rgba32(
                buf,
                w,
                text_x,
                row_r.y + 1,
                entry.face_name,
                fg,
                TextStyle::regular(11.0),
                row_r.x + row_r.w - 2,
            );
        }
    }

    fn draw_style_combo_themed(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        r: PxRect,
        era: ThemeEra,
    ) {
        let list_r = Self::draw_simple_combo_chrome(buf, w, h, r, &self.style_edit_text, era);
        let inset = if era == ThemeEra::Classic9x2k { 2 } else { 1 };
        let (sel_bg, sel_fg) = selection_colors_for_era(era);
        let pal = era.palette();

        let inner_w = (list_r.w - SCROLLBAR_W - inset * 2 - 1).max(8);
        let max_rows = ((list_r.h - inset * 2) / LIST_ROW_H).max(1) as usize;
        for (row, style) in self.styles.iter().take(max_rows).enumerate() {
            let row_r = PxRect {
                x: list_r.x + inset,
                y: list_r.y + inset + (row as i32) * LIST_ROW_H,
                w: inner_w,
                h: LIST_ROW_H,
            };
            let selected = self.selected_style_idx == Some(row);
            if selected {
                fill_rect(buf, w, h, row_r, sel_bg);
            }
            let fg = if selected { sel_fg } else { pal.control_text };
            draw_text_rgba32(
                buf,
                w,
                row_r.x + 3,
                row_r.y + 1,
                style.name,
                fg,
                TextStyle::regular(11.0),
                row_r.x + row_r.w - 2,
            );
        }
    }

    fn draw_size_combo_themed(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect, era: ThemeEra) {
        let list_r = Self::draw_simple_combo_chrome(buf, w, h, r, &self.size_edit_text, era);
        let inset = if era == ThemeEra::Classic9x2k { 2 } else { 1 };
        let (sel_bg, sel_fg) = selection_colors_for_era(era);
        let pal = era.palette();

        let inner_w = (list_r.w - SCROLLBAR_W - inset * 2 - 1).max(8);
        let max_rows = ((list_r.h - inset * 2) / LIST_ROW_H).max(1) as usize;
        for row in 0..max_rows {
            let idx = self.size_scroll_top + row;
            let Some(&pt) = self.sizes.get(idx) else {
                break;
            };
            let row_r = PxRect {
                x: list_r.x + inset,
                y: list_r.y + inset + (row as i32) * LIST_ROW_H,
                w: inner_w,
                h: LIST_ROW_H,
            };
            let selected = self.selected_size_idx == Some(idx);
            if selected {
                fill_rect(buf, w, h, row_r, sel_bg);
            }
            let fg = if selected { sel_fg } else { pal.control_text };
            let label = pt.to_string();
            draw_text_rgba32(
                buf,
                w,
                row_r.x + 3,
                row_r.y + 1,
                &label,
                fg,
                TextStyle::regular(11.0),
                row_r.x + row_r.w - 2,
            );
        }
    }

    fn draw_color_dropdown_themed(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        r: PxRect,
        enabled: bool,
        era: ThemeEra,
    ) {
        let box_r = PxRect {
            x: r.x,
            y: r.y,
            w: r.w,
            h: DROPDOWN_CLOSED_H,
        };
        let st = if enabled {
            ControlState::Normal
        } else {
            ControlState::Disabled
        };
        uxtheme::draw_theme_background_rgba32(
            buf,
            w,
            h,
            era,
            ThemePart::ComboBox,
            st,
            ThemeRect::new(box_r.x, box_r.y, box_r.w, box_r.h),
            None,
            0,
        );

        let entry = STANDARD_FONT_COLORS[self.selected_color_idx];
        let swatch_r = PxRect {
            x: box_r.x + 4,
            y: box_r.y + 4,
            w: 14,
            h: (box_r.h - 8).max(4),
        };
        fill_rect(buf, w, h, swatch_r, colorref_to_rgba(entry.colorref));
        draw_rect_outline(buf, w, h, swatch_r, [0x00, 0x00, 0x00, 0xFF]);

        let pal = era.palette();
        let fg = if enabled {
            pal.control_text
        } else {
            pal.disabled_text
        };
        draw_text_rgba32(
            buf,
            w,
            swatch_r.x + swatch_r.w + 4,
            box_r.y + 4,
            entry.name,
            fg,
            TextStyle::regular(11.0),
            box_r.x + box_r.w - SCROLLBAR_W - 2,
        );
    }

    fn draw_script_dropdown_themed(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        r: PxRect,
        enabled: bool,
        era: ThemeEra,
    ) {
        let box_r = PxRect {
            x: r.x,
            y: r.y,
            w: r.w,
            h: DROPDOWN_CLOSED_H,
        };
        let st = if enabled {
            ControlState::Normal
        } else {
            ControlState::Disabled
        };
        let name = self
            .scripts
            .get(self.selected_script_idx)
            .map(|s| s.name)
            .unwrap_or("Western");
        uxtheme::draw_theme_background_rgba32(
            buf,
            w,
            h,
            era,
            ThemePart::ComboBox,
            st,
            ThemeRect::new(box_r.x, box_r.y, box_r.w, box_r.h),
            Some(name),
            0,
        );
    }

    /// Renders the live `AaBbYyZz` preview inside `stc5`, clipped strictly to `stc5` bounds,
    /// with active weight, italic, monospace, point size, color, underline, and strikeout.
    fn draw_sample_preview_themed(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        r: PxRect,
        era: ThemeEra,
    ) {
        if r.w <= 2 || r.h <= 2 {
            return;
        }
        let sample_text = self
            .scripts
            .get(self.selected_script_idx)
            .map(|s| s.sample_text)
            .unwrap_or("AaBbYyZz");

        let pt_px = (self.working_point_size_tenths as f32 / 10.0) * (self.cf.dpi.max(1) as f32 / 72.0);
        let size_px = pt_px.clamp(8.0, (r.h - 2).max(8) as f32);
        let bold = self.working_log_font.lf_weight >= FW_BOLD;
        let italic = self.working_log_font.lf_italic != 0;
        let mono = (self.working_log_font.lf_pitch_and_family & 0x03) == FIXED_PITCH;
        let style = TextStyle::new(size_px, bold, italic, mono);
        let fg = colorref_to_rgba(self.working_rgb_colors);

        // Render into a clipped scratch surface sized to `stc5` so large fonts never bleed
        // outside the Sample groupbox, then blit into the dialog buffer.
        let sw = r.w as usize;
        let sh = r.h as usize;
        let mut scratch = vec![0u8; sw * sh * 4];
        let bg = dialog_bg_for_era(era);
        for px in scratch.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }

        let text_w = measure_text_px(sample_text, style).max(1);
        let text_h = (size_px.round() as i32).max(7);
        let tx = ((r.w - text_w) / 2).max(2);
        let ty = ((r.h - text_h) / 2).max(1);

        draw_text_rgba32(
            &mut scratch,
            sw,
            tx,
            ty,
            sample_text,
            fg,
            style,
            r.w - 2,
        );

        let line_x0 = tx.max(0);
        let line_w = text_w.min((r.w - line_x0 - 1).max(0));
        if self.working_log_font.lf_underline != 0 && line_w > 0 {
            let uy = (ty + text_h).min(r.h - 2).max(0);
            fill_rect(
                &mut scratch,
                sw,
                sh,
                PxRect {
                    x: line_x0,
                    y: uy,
                    w: line_w,
                    h: 1,
                },
                fg,
            );
        }
        if self.working_log_font.lf_strike_out != 0 && line_w > 0 {
            let sy = (ty + text_h / 2).min(r.h - 2).max(0);
            fill_rect(
                &mut scratch,
                sw,
                sh,
                PxRect {
                    x: line_x0,
                    y: sy,
                    w: line_w,
                    h: 1,
                },
                fg,
            );
        }

        // Blit clipped scratch buffer into main RGBA32 buffer.
        for sy in 0..sh {
            let dy = r.y + sy as i32;
            if dy < 0 || dy >= h as i32 {
                continue;
            }
            for sx in 0..sw {
                let dx = r.x + sx as i32;
                if dx < 0 || dx >= w as i32 {
                    continue;
                }
                let src = (sy * sw + sx) * 4;
                let dst = ((dy as usize) * w + (dx as usize)) * 4;
                buf[dst..dst + 4].copy_from_slice(&scratch[src..src + 4]);
            }
        }
    }
}

// ============================================================================
// High-level comdlg32!ChooseFontW Entry Point
// ============================================================================

/// Executes the `comdlg32!ChooseFontW` modal dialog workflow.
///
/// The `driver` closure receives the live [`ChooseFontDialog`] after `WM_INITDIALOG`
/// and drives user interaction via `handle_message` or selection helpers until
/// `outcome` becomes `Ok` or `Cancel`.
///
/// Returns `Ok(true)` if the user confirmed (`IDOK`), `Ok(false)` if cancelled
/// (`IDCANCEL`), or `Err(cderr_code)` matching `CommDlgExtendedError`.
pub fn choose_font_w<F>(cf: &mut ChooseFontW, driver: F) -> Result<bool, u32>
where
    F: FnOnce(&mut ChooseFontDialog),
{
    let mut dlg = ChooseFontDialog::new(cf.clone(), 0x4000, DialogBaseUnits::MS_SHELL_DLG_8)?;
    driver(&mut dlg);
    match dlg.outcome {
        ChooseFontOutcome::Ok => {
            *cf = dlg.cf;
            Ok(true)
        }
        ChooseFontOutcome::Cancel | ChooseFontOutcome::Running => Ok(false),
    }
}

// ============================================================================
// Filtering & Parsing Helpers
// ============================================================================

fn filter_font_catalog(
    catalog: &[FontCatalogEntry],
    flags: u32,
    init_charset: u8,
) -> Vec<FontCatalogEntry> {
    let want_screen = (flags & CF_SCREENFONTS) != 0;
    let want_printer = (flags & CF_PRINTERFONTS) != 0;
    let fixed_only = (flags & CF_FIXEDPITCHONLY) != 0;
    let tt_only = (flags & CF_TTONLY) != 0 || (flags & CF_SCALABLEONLY) != 0;
    let ansi_only = (flags & CF_ANSIONLY) != 0;
    let select_script = (flags & CF_SELECTSCRIPT) != 0;

    catalog
        .iter()
        .copied()
        .filter(|entry| {
            let device_ok =
                (want_screen && entry.is_screen) || (want_printer && entry.is_printer);
            if !device_ok {
                return false;
            }
            if fixed_only && !entry.is_fixed_pitch {
                return false;
            }
            if tt_only && !entry.is_truetype {
                return false;
            }
            if ansi_only && !entry.charsets.contains(&ANSI_CHARSET) {
                return false;
            }
            if select_script && !entry.charsets.contains(&init_charset) {
                return false;
            }
            true
        })
        .collect()
}

/// Parses a point size string such as `"12"` -> `Some(120)` or `"10.5"` -> `Some(105)`.
pub fn parse_point_size_tenths(s: &str) -> Option<i32> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some((whole_s, frac_s)) = trimmed.split_once('.') {
        let whole: i32 = whole_s.parse().ok()?;
        if whole < 0 || whole > 1638 {
            return None;
        }
        let frac_digit = frac_s.chars().next()?.to_digit(10)? as i32;
        let tenths = whole * 10 + frac_digit;
        if tenths > 0 { Some(tenths) } else { None }
    } else {
        let whole: i32 = trimmed.parse().ok()?;
        if whole > 0 && whole <= 1638 {
            Some(whole * 10)
        } else {
            None
        }
    }
}

// ============================================================================
// Classic Win32 Software Drawing Primitives
// ============================================================================

const SIMPLE_COMBO_EDIT_H: i32 = 20;
const DROPDOWN_CLOSED_H: i32 = 21;
const LIST_ROW_H: i32 = 14;
const SCROLLBAR_W: i32 = 15;

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0).min(w as i32) as usize;
    let y0 = r.y.max(0).min(h as i32) as usize;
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

fn draw_rect_outline(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    fill_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, col);
}

fn selection_colors_for_era(era: ThemeEra) -> ([u8; 4], [u8; 4]) {
    match era {
        ThemeEra::Win31 => ([0x00, 0x00, 0x80, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF]),
        ThemeEra::Classic9x2k => ([0x0A, 0x24, 0x6A, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF]),
        ThemeEra::WinXpLuna => ([0x31, 0x6A, 0xC5, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF]),
        ThemeEra::Win7Aero => ([0xCB, 0xE8, 0xF6, 0xFF], [0x00, 0x00, 0x00, 0xFF]),
        ThemeEra::Win81Metro | ThemeEra::Win10Fluent | ThemeEra::Win11WinUi3 => {
            ([0xCC, 0xE8, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF])
        }
    }
}

fn draw_wrapped_static(buf: &mut [u8], w: usize, h: usize, r: PxRect, text: &str, fg: [u8; 4]) {
    if text.is_empty() || r.w <= 4 {
        return;
    }
    let style = TextStyle::regular(11.0);
    let mut line = String::new();
    let mut y = r.y + 1;
    let max_y = (r.y + r.h).min(h as i32);
    for word in text.split_whitespace() {
        let candidate = if line.is_empty() {
            word.to_string()
        } else {
            format!("{line} {word}")
        };
        if measure_text_px(&candidate, style) > r.w && !line.is_empty() {
            draw_text_rgba32(
                buf,
                w,
                r.x,
                y,
                &line,
                fg,
                style,
                r.x + r.w,
            );
            y += 12;
            if y >= max_y {
                return;
            }
            line = word.to_string();
        } else {
            line = candidate;
        }
    }
    if !line.is_empty() && y < max_y {
        draw_text_rgba32(
            buf,
            w,
            r.x,
            y,
            &line,
            fg,
            style,
            r.x + r.w,
        );
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formatdlgord31_spec_has_all_authentic_controls() {
        assert_eq!(FORMATDLGORD31_DIALOG_SPEC.res_id, 1543);
        assert_eq!(FORMATDLGORD31_DIALOG_SPEC.title, "Font");
        assert_eq!(FORMATDLGORD31_DIALOG_SPEC.font_name, "MS Shell Dlg");
        assert_eq!(FORMATDLGORD31_DIALOG_SPEC.font_size, 8);
        assert_eq!(FORMATDLGORD31_DIALOG_SPEC.controls.len(), 20);

        let required_ids = [
            STC1, CMB1, STC2, CMB2, STC3, CMB3, IDOK, IDCANCEL, PSH3, PSH_HELP, GRP1, CHX1, CHX2,
            STC4, CMB4, GRP2, STC5, STC6, STC7, CMB5,
        ];
        for id in required_ids {
            assert!(
                FORMATDLGORD31_DIALOG_SPEC
                    .controls
                    .iter()
                    .any(|c| c.id == id),
                "missing control id 0x{:04X}",
                id
            );
        }
    }

    #[test]
    fn mul_div_point_tenths_and_lf_height_conversions() {
        // 96 DPI: 10pt (100 tenths) -> -13, 12pt (120) -> -16, 24pt (240) -> -32, 72pt (720) -> -96
        assert_eq!(point_tenths_to_lf_height(100, 96), -13);
        assert_eq!(point_tenths_to_lf_height(120, 96), -16);
        assert_eq!(point_tenths_to_lf_height(240, 96), -32);
        assert_eq!(point_tenths_to_lf_height(720, 96), -96);

        assert_eq!(lf_height_to_point_tenths(-16, 96), 120);
        assert_eq!(lf_height_to_point_tenths(-32, 96), 240);
        assert_eq!(lf_height_to_whole_point_tenths(-13, 96), 100);
        assert_eq!(lf_height_to_whole_point_tenths(-16, 96), 120);

        // 120 DPI (125% scaling): 12pt (120 tenths) -> -20
        assert_eq!(point_tenths_to_lf_height(120, 120), -20);
        assert_eq!(lf_height_to_point_tenths(-20, 120), 120);
    }

    #[test]
    fn logfontw_binary_roundtrip_is_92_bytes() {
        let mut lf = LogFontW::from_point_tenths("Courier New", 120, 96);
        lf.lf_weight = FW_BOLD;
        lf.lf_italic = 1;
        lf.lf_underline = 1;
        lf.lf_strike_out = 1;
        lf.lf_char_set = RUSSIAN_CHARSET;
        lf.lf_pitch_and_family = FIXED_PITCH | FF_MODERN;

        let bytes = lf.to_bytes();
        assert_eq!(bytes.len(), LOGFONTW_SIZE);
        let decoded = LogFontW::from_bytes(&bytes).expect("decode LOGFONTW");
        assert_eq!(decoded, lf);
        assert_eq!(decoded.face_name_str(), "Courier New");
    }

    #[test]
    fn validation_errors_match_cderr_and_cferr() {
        // Invalid struct size -> CDERR_STRUCTSIZE
        let mut bad_size = ChooseFontW::default();
        bad_size.l_struct_size = 12;
        assert_eq!(
            ChooseFontDialog::new(bad_size, 0x1000, DialogBaseUnits::MS_SHELL_DLG_8).unwrap_err(),
            CDERR_STRUCTSIZE
        );

        // Neither CF_SCREENFONTS nor CF_PRINTERFONTS -> CFERR_NOFONTS
        let mut no_dev = ChooseFontW::default();
        no_dev.flags = CF_EFFECTS;
        assert_eq!(
            ChooseFontDialog::new(no_dev, 0x1000, DialogBaseUnits::MS_SHELL_DLG_8).unwrap_err(),
            CFERR_NOFONTS
        );

        // CF_LIMITSIZE with max < min -> CFERR_MAXLESSTHANMIN
        let mut bad_limits = ChooseFontW::default();
        bad_limits.flags = CF_SCREENFONTS | CF_LIMITSIZE;
        bad_limits.n_size_min = 24;
        bad_limits.n_size_max = 12;
        assert_eq!(
            ChooseFontDialog::new(bad_limits, 0x1000, DialogBaseUnits::MS_SHELL_DLG_8).unwrap_err(),
            CFERR_MAXLESSTHANMIN
        );

        // Empty catalog -> CFERR_NOFONTS
        let valid = ChooseFontW::default();
        assert_eq!(
            ChooseFontDialog::new_with_catalog(valid, &[], 0x1000, DialogBaseUnits::MS_SHELL_DLG_8)
                .unwrap_err(),
            CFERR_NOFONTS
        );
    }

    #[test]
    fn init_to_logfont_struct_populates_controls() {
        let mut cf = ChooseFontW::default();
        cf.flags = CF_SCREENFONTS | CF_INITTOLOGFONTSTRUCT | CF_EFFECTS | CF_APPLY | CF_SHOWHELP;
        cf.log_font = LogFontW::from_point_tenths("Consolas", 140, 96);
        cf.log_font.lf_weight = FW_BOLD;
        cf.log_font.lf_italic = 1;
        cf.log_font.lf_underline = 1;
        cf.log_font.lf_strike_out = 1;
        cf.log_font.lf_char_set = EASTEUROPE_CHARSET;
        cf.rgb_colors = rgb(0xFF, 0x00, 0x00); // Red

        let dlg = ChooseFontDialog::new(cf, 0x2000, DialogBaseUnits::MS_SHELL_DLG_8).unwrap();
        assert_eq!(dlg.font_edit_text, "Consolas");
        assert_eq!(dlg.style_edit_text, "Bold Italic");
        assert_eq!(dlg.size_edit_text, "14");
        assert_eq!(dlg.working_point_size_tenths, 140);
        assert_eq!(dlg.working_log_font.lf_underline, 1);
        assert_eq!(dlg.working_log_font.lf_strike_out, 1);
        assert_eq!(dlg.working_log_font.lf_char_set, EASTEUROPE_CHARSET);
        assert_eq!(dlg.working_rgb_colors, rgb(0xFF, 0x00, 0x00));
        assert_eq!(dlg.tree.get_dlg_item_text(CMB4), Some("Red"));
        assert_eq!(dlg.tree.get_dlg_item_text(CMB5), Some("Central European"));
    }

    #[test]
    fn fixed_pitch_and_limit_size_filtering() {
        let mut cf = ChooseFontW::default();
        cf.flags = CF_SCREENFONTS | CF_FIXEDPITCHONLY | CF_LIMITSIZE;
        cf.n_size_min = 10;
        cf.n_size_max = 18;

        let dlg = ChooseFontDialog::new(cf, 0x2000, DialogBaseUnits::MS_SHELL_DLG_8).unwrap();
        assert!(!dlg.fonts.is_empty());
        assert!(dlg.fonts.iter().all(|f| f.is_fixed_pitch));
        assert!(dlg.fonts.iter().any(|f| f.face_name == "Consolas"));
        assert!(!dlg.fonts.iter().any(|f| f.face_name == "Arial"));
        assert_eq!(dlg.sizes, vec![10, 11, 12, 14, 16, 18]);

        // Effects controls should be hidden when CF_EFFECTS is absent.
        for id in [GRP1, CHX1, CHX2, STC4, CMB4] {
            let child = dlg.tree.children.iter().find(|c| c.control_id == id).unwrap();
            assert!(!child.visible, "control 0x{:04X} should be hidden", id);
        }
    }

    #[test]
    fn dlgproc_interactive_selection_apply_and_ok() {
        let mut cf = ChooseFontW::default();
        cf.flags = CF_SCREENFONTS | CF_EFFECTS | CF_APPLY | CF_SHOWHELP;

        let confirmed = choose_font_w(&mut cf, |dlg| {
            // Select "Courier New" in cmb1
            let courier_idx = dlg
                .fonts
                .iter()
                .position(|f| f.face_name == "Courier New")
                .unwrap();
            dlg.handle_message(
                WM_COMMAND,
                make_wparam(CMB1, CBN_SELCHANGE),
                courier_idx as isize,
            );

            // Select "Bold" in cmb2
            let bold_idx = dlg.styles.iter().position(|s| s.name == "Bold").unwrap();
            dlg.handle_message(
                WM_COMMAND,
                make_wparam(CMB2, CBN_SELCHANGE),
                bold_idx as isize,
            );

            // Select 18pt in cmb3
            let sz_idx = dlg.sizes.iter().position(|&pt| pt == 18).unwrap();
            dlg.handle_message(
                WM_COMMAND,
                make_wparam(CMB3, CBN_SELCHANGE),
                sz_idx as isize,
            );

            // Toggle Strikeout and Underline
            dlg.handle_message(WM_COMMAND, make_wparam(CHX1, BN_CLICKED), 0);
            dlg.handle_message(WM_COMMAND, make_wparam(CHX2, BN_CLICKED), 0);

            // Select Blue in cmb4
            let blue_idx = STANDARD_FONT_COLORS
                .iter()
                .position(|c| c.name == "Blue")
                .unwrap();
            dlg.handle_message(
                WM_COMMAND,
                make_wparam(CMB4, CBN_SELCHANGE),
                blue_idx as isize,
            );

            // Click Apply (psh3) -> stays running and emits applied_log_font
            let apply_res = dlg.handle_message(WM_COMMAND, make_wparam(PSH3, BN_CLICKED), 0);
            assert_eq!(apply_res.outcome, ChooseFontOutcome::Running);
            assert_eq!(dlg.apply_count, 1);
            assert_eq!(
                apply_res.applied_log_font.unwrap().face_name_str(),
                "Courier New"
            );

            // Click Help (pshHelp)
            let help_res = dlg.handle_message(WM_COMMAND, make_wparam(PSH_HELP, BN_CLICKED), 0);
            assert!(help_res.help_requested);
            assert_eq!(dlg.help_count, 1);

            // Click OK
            let ok_res = dlg.handle_message(WM_COMMAND, make_wparam(IDOK, BN_CLICKED), 0);
            assert_eq!(ok_res.outcome, ChooseFontOutcome::Ok);
        })
        .unwrap();

        assert!(confirmed);
        assert_eq!(cf.log_font.face_name_str(), "Courier New");
        assert_eq!(cf.log_font.lf_weight, FW_BOLD);
        assert_eq!(cf.log_font.lf_italic, 0);
        assert_eq!(cf.log_font.lf_strike_out, 1);
        assert_eq!(cf.log_font.lf_underline, 1);
        assert_eq!(cf.i_point_size, 180);
        assert_eq!(cf.log_font.lf_height, point_tenths_to_lf_height(180, 96));
        assert_eq!(cf.rgb_colors, rgb(0x00, 0x00, 0xFF));
        assert_ne!(cf.n_font_type & BOLD_FONTTYPE, 0);
        assert_eq!(cf.lpsz_style, "Bold");
    }

    #[test]
    fn cancel_preserves_caller_choosefontw() {
        let mut cf = ChooseFontW::default();
        cf.log_font.set_face_name("Tahoma");
        cf.i_point_size = 110;
        let snapshot = cf.clone();

        let confirmed = choose_font_w(&mut cf, |dlg| {
            dlg.select_font_name("Verdana");
            dlg.set_size_text("24");
            dlg.handle_message(WM_COMMAND, make_wparam(IDCANCEL, BN_CLICKED), 0);
        })
        .unwrap();

        assert!(!confirmed);
        assert_eq!(cf, snapshot);
    }

    #[test]
    fn force_font_exist_and_limit_size_block_invalid_ok() {
        let mut cf = ChooseFontW::default();
        cf.flags = CF_SCREENFONTS | CF_FORCEFONTEXIST | CF_LIMITSIZE;
        cf.n_size_min = 8;
        cf.n_size_max = 24;

        let mut dlg = ChooseFontDialog::new(cf, 0x3000, DialogBaseUnits::MS_SHELL_DLG_8).unwrap();
        assert!(!dlg.select_font_name("NonExistentFont99"));
        let res = dlg.handle_message(WM_COMMAND, make_wparam(IDOK, BN_CLICKED), 0);
        assert_eq!(res.outcome, ChooseFontOutcome::Running);
        assert!(res.validation_error.is_some());

        assert!(dlg.select_font_name("Arial"));
        assert!(dlg.set_size_text("48"));
        let res2 = dlg.handle_message(WM_COMMAND, make_wparam(IDOK, BN_CLICKED), 0);
        assert_eq!(res2.outcome, ChooseFontOutcome::Running);
        assert!(res2.validation_error.is_some());

        assert!(dlg.set_size_text("16"));
        let res3 = dlg.handle_message(WM_COMMAND, make_wparam(IDOK, BN_CLICKED), 0);
        assert_eq!(res3.outcome, ChooseFontOutcome::Ok);
        assert_eq!(dlg.cf.i_point_size, 160);
    }

    #[test]
    fn wm_choosefont_get_and_set_logfont_messages() {
        let cf = ChooseFontW::default();
        let mut dlg = ChooseFontDialog::new(cf, 0x3000, DialogBaseUnits::MS_SHELL_DLG_8).unwrap();

        let mut incoming = LogFontW::from_point_tenths("Times New Roman", 200, 96);
        incoming.lf_weight = FW_BOLD;
        incoming.lf_italic = 1;
        dlg.handle_set_logfont(&incoming);

        let queried = dlg.handle_get_logfont();
        assert_eq!(queried.face_name_str(), "Times New Roman");
        assert_eq!(queried.lf_weight, FW_BOLD);
        assert_eq!(queried.lf_italic, 1);
        assert_eq!(queried.lf_height, point_tenths_to_lf_height(200, 96));
    }

    #[test]
    fn mouse_click_interacts_with_checkbox_and_ok_button() {
        let cf = ChooseFontW::default();
        let mut dlg = ChooseFontDialog::new(cf, 0x3000, DialogBaseUnits::MS_SHELL_DLG_8).unwrap();

        let chx1_rect = dlg
            .tree
            .children
            .iter()
            .find(|c| c.control_id == CHX1)
            .unwrap()
            .rect;
        dlg.handle_message(
            WM_LBUTTONDOWN,
            0,
            make_lparam_xy((chx1_rect.x + 4) as i16, (chx1_rect.y + 4) as i16),
        );
        assert_eq!(dlg.working_log_font.lf_strike_out, 1);

        let ok_rect = dlg
            .tree
            .children
            .iter()
            .find(|c| c.control_id == IDOK)
            .unwrap()
            .rect;
        let res = dlg.handle_message(
            WM_LBUTTONDOWN,
            0,
            make_lparam_xy((ok_rect.x + 10) as i16, (ok_rect.y + 6) as i16),
        );
        assert_eq!(res.outcome, ChooseFontOutcome::Ok);
        assert_eq!(dlg.cf.log_font.lf_strike_out, 1);
    }

    #[test]
    fn render_rgba32_draws_live_sample_with_color_underline_and_strikeout() {
        let mut cf = ChooseFontW::default();
        cf.flags = CF_SCREENFONTS | CF_EFFECTS | CF_APPLY | CF_SHOWHELP;
        let mut dlg = ChooseFontDialog::new(cf, 0x3000, DialogBaseUnits::MS_SHELL_DLG_8).unwrap();
        let (w, h) = dlg.client_dimensions();

        let base_img = dlg.render_rgba32(w, h);
        assert_eq!(base_img.len(), (w * h * 4) as usize);

        // Locate stc5 sample box and verify foreground pixels are drawn inside it.
        let stc5_rect = dlg
            .tree
            .children
            .iter()
            .find(|c| c.control_id == STC5)
            .unwrap()
            .rect;
        let count_color_in_stc5 = |img: &[u8], target: [u8; 4]| -> usize {
            let mut n = 0usize;
            for y in stc5_rect.y..(stc5_rect.y + stc5_rect.h) {
                for x in stc5_rect.x..(stc5_rect.x + stc5_rect.w) {
                    let i = ((y as usize) * (w as usize) + (x as usize)) * 4;
                    if img[i..i + 4] == target {
                        n += 1;
                    }
                }
            }
            n
        };

        assert!(
            count_color_in_stc5(&base_img, [0x00, 0x00, 0x00, 0xFF]) > 0,
            "black AaBbYyZz sample pixels should be rendered in stc5"
        );

        // Switch sample to Red + Underline + Strikeout and verify red pixels appear and image changes.
        let red_idx = STANDARD_FONT_COLORS
            .iter()
            .position(|c| c.name == "Red")
            .unwrap();
        dlg.select_color_index(red_idx);
        dlg.toggle_underline();
        dlg.toggle_strikeout();
        let styled_img = dlg.render_rgba32(w, h);

        assert_ne!(base_img, styled_img);
        assert!(
            count_color_in_stc5(&styled_img, [0xFF, 0x00, 0x00, 0xFF]) > 20,
            "red AaBbYyZz sample with underline and strikeout should render red pixels in stc5"
        );
    }

    #[test]
    fn render_rgba32_themed_renders_distinct_frames_across_all_eras() {
        let cf = ChooseFontW::default();
        let dlg = ChooseFontDialog::new(cf, 0x9100, DialogBaseUnits::TAHOMA_8).unwrap();
        let (w, h) = dlg.client_dimensions();
        let mut frames = Vec::new();
        for era in ThemeEra::ALL {
            let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
            dlg.render_rgba32_themed(&mut buf, w, h, era);
            let bg = dialog_bg_for_era(era);
            let non_bg = buf.chunks_exact(4).filter(|px| *px != bg).count();
            assert!(non_bg > 2000, "era {:?} should render ChooseFont controls", era);
            frames.push((era, buf));
        }
        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                assert_ne!(
                    frames[i].1, frames[j].1,
                    "eras {:?} and {:?} should render distinct ChooseFont dialogs",
                    frames[i].0, frames[j].0
                );
            }
        }
    }

    #[test]
    fn interactive_mouse_font_style_size_effects_live_sample_and_ok_commit() {
        use crate::ported::text_render::install_host_text_renderer;

        fn mock_host_measure(text: &str, style: TextStyle) -> i32 {
            let base = (style.size_px * 0.55).round().max(4.0) as i32;
            let pitch = if style.mono { base + 2 } else { base };
            (text.chars().count() as i32) * pitch
        }

        fn mock_host_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            style: TextStyle,
            max_x: i32,
        ) {
            let h = buf.len() / (stride_px.max(1) * 4);
            let glyph_h = (style.size_px.round() as i32).clamp(6, 28);
            let adv = if style.mono {
                (style.size_px * 0.55).round().max(4.0) as i32 + 2
            } else {
                (style.size_px * 0.55).round().max(4.0) as i32
            };
            let stroke = if style.bold { 2 } else { 1 };
            let mut cx = x;
            for ch in text.chars() {
                if cx >= max_x {
                    break;
                }
                if !ch.is_whitespace() {
                    let slant_max = if style.italic { 2 } else { 0 };
                    for dy in 0..glyph_h {
                        let slant = if slant_max > 0 {
                            (glyph_h - 1 - dy) * slant_max / glyph_h.max(1)
                        } else {
                            0
                        };
                        let py = y + dy;
                        if py < 0 || py >= h as i32 {
                            continue;
                        }
                        for dx in 0..stroke {
                            let px = cx + slant + dx;
                            if px >= 0 && px < max_x && px < stride_px as i32 {
                                let off = (py as usize * stride_px + px as usize) * 4;
                                if off + 4 <= buf.len() {
                                    buf[off..off + 4].copy_from_slice(&rgba);
                                }
                            }
                        }
                    }
                }
                cx += adv;
            }
        }

        let _host_guard = install_host_text_renderer(mock_host_draw, mock_host_measure);

        let cf = ChooseFontW {
            flags: CF_SCREENFONTS | CF_EFFECTS,
            ..ChooseFontW::default()
        };
        let mut dlg = ChooseFontDialog::new(cf, 0x9200, DialogBaseUnits::TAHOMA_8).unwrap();
        let (w, h) = dlg.client_dimensions();
        let stc5_rect = dlg
            .tree
            .children
            .iter()
            .find(|c| c.control_id == STC5)
            .unwrap()
            .rect;

        let click_lparam = |x: i32, y: i32| -> isize {
            (((y as u32) << 16) | (x as u32 & 0xFFFF)) as isize
        };
        let sample_crop = |frame: &[u8]| -> Vec<u8> {
            let mut out = Vec::new();
            for y in stc5_rect.y..(stc5_rect.y + stc5_rect.h) {
                for x in stc5_rect.x..(stc5_rect.x + stc5_rect.w) {
                    let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
                    out.extend_from_slice(&frame[idx..idx + 4]);
                }
            }
            out
        };
        let diff_px = |a: &[u8], b: &[u8]| -> usize {
            a.chunks_exact(4)
                .zip(b.chunks_exact(4))
                .filter(|(p, q)| p != q)
                .count()
        };

        let sample_initial = sample_crop(&dlg.render_rgba32(w, h));

        // 1. Click a fixed-pitch font family in CMB1 (Courier New) -> live AaBbYyZz sample updates.
        let cmb1_rect = dlg
            .tree
            .children
            .iter()
            .find(|c| c.control_id == CMB1)
            .unwrap()
            .rect;
        let courier_idx = dlg
            .fonts
            .iter()
            .position(|f| f.face_name.eq_ignore_ascii_case("Courier New"))
            .expect("Courier New should be in default catalog");
        dlg.font_scroll_top = courier_idx.saturating_sub(1);
        let courier_row = courier_idx - dlg.font_scroll_top;
        let cmb1_y = cmb1_rect.y + SIMPLE_COMBO_EDIT_H + 2 + (courier_row as i32) * LIST_ROW_H + 4;
        assert!(
            dlg.handle_message(WM_LBUTTONDOWN, 0, click_lparam(cmb1_rect.x + 12, cmb1_y))
                .handled
        );
        assert_eq!(dlg.working_log_font.face_name_str(), "Courier New");
        let sample_after_font = sample_crop(&dlg.render_rgba32(w, h));
        assert!(
            diff_px(&sample_initial, &sample_after_font) > 10,
            "selecting Courier New should visibly change AaBbYyZz sample preview"
        );

        // 2. Click Italic, Bold, Bold Italic in CMB2 -> live AaBbYyZz sample updates on each.
        let cmb2_rect = dlg
            .tree
            .children
            .iter()
            .find(|c| c.control_id == CMB2)
            .unwrap()
            .rect;
        let mut prev_sample = sample_after_font;
        for (style_name, expect_weight, expect_italic) in [
            ("Italic", FW_NORMAL, 1u8),
            ("Bold", FW_BOLD, 0u8),
            ("Bold Italic", FW_BOLD, 1u8),
        ] {
            let row = dlg
                .styles
                .iter()
                .position(|s| s.name.eq_ignore_ascii_case(style_name))
                .expect("standard style should exist");
            let sy = cmb2_rect.y + SIMPLE_COMBO_EDIT_H + 2 + (row as i32) * LIST_ROW_H + 4;
            assert!(
                dlg.handle_message(WM_LBUTTONDOWN, 0, click_lparam(cmb2_rect.x + 12, sy))
                    .handled
            );
            assert_eq!(dlg.working_log_font.lf_weight, expect_weight);
            assert_eq!(dlg.working_log_font.lf_italic, expect_italic);
            let cur_sample = sample_crop(&dlg.render_rgba32(w, h));
            assert!(
                diff_px(&prev_sample, &cur_sample) > 5,
                "selecting style {style_name} should visibly change AaBbYyZz sample preview"
            );
            prev_sample = cur_sample;
        }

        // 3. Click a larger size (16 pt) in CMB3 -> live AaBbYyZz sample updates.
        let cmb3_rect = dlg
            .tree
            .children
            .iter()
            .find(|c| c.control_id == CMB3)
            .unwrap()
            .rect;
        let size16_idx = dlg.sizes.iter().position(|&pt| pt == 16).unwrap();
        dlg.size_scroll_top = size16_idx.saturating_sub(2);
        let size_row = size16_idx - dlg.size_scroll_top;
        let cmb3_y = cmb3_rect.y + SIMPLE_COMBO_EDIT_H + 2 + (size_row as i32) * LIST_ROW_H + 4;
        assert!(
            dlg.handle_message(WM_LBUTTONDOWN, 0, click_lparam(cmb3_rect.x + 8, cmb3_y))
                .handled
        );
        assert_eq!(dlg.working_point_size_tenths, 160);
        let sample_after_size = sample_crop(&dlg.render_rgba32(w, h));
        assert!(
            diff_px(&prev_sample, &sample_after_size) > 10,
            "selecting 16pt size should visibly change AaBbYyZz sample preview"
        );

        // 4. Click Strikeout (CHX1) and Underline (CHX2) checkboxes -> live toggle + sample diff.
        let chx1_rect = dlg
            .tree
            .children
            .iter()
            .find(|c| c.control_id == CHX1)
            .unwrap()
            .rect;
        assert!(
            dlg.handle_message(
                WM_LBUTTONDOWN,
                0,
                click_lparam(chx1_rect.x + 6, chx1_rect.y + 4),
            )
            .handled
        );
        assert_eq!(dlg.working_log_font.lf_strike_out, 1);
        let sample_after_strike = sample_crop(&dlg.render_rgba32(w, h));
        assert!(
            diff_px(&sample_after_size, &sample_after_strike) > 10,
            "toggling Strikeout should visibly draw strikeout line in AaBbYyZz sample"
        );

        let chx2_rect = dlg
            .tree
            .children
            .iter()
            .find(|c| c.control_id == CHX2)
            .unwrap()
            .rect;
        assert!(
            dlg.handle_message(
                WM_LBUTTONDOWN,
                0,
                click_lparam(chx2_rect.x + 6, chx2_rect.y + 4),
            )
            .handled
        );
        assert_eq!(dlg.working_log_font.lf_underline, 1);
        let sample_after_underline = sample_crop(&dlg.render_rgba32(w, h));
        assert!(
            diff_px(&sample_after_strike, &sample_after_underline) > 10,
            "toggling Underline should visibly draw underline in AaBbYyZz sample"
        );

        // 5. Click OK (IDOK) -> commits full selected LOGFONTW.
        let ok_rect = dlg
            .tree
            .children
            .iter()
            .find(|c| c.control_id == IDOK)
            .unwrap()
            .rect;
        let ok_res = dlg.handle_message(
            WM_LBUTTONDOWN,
            0,
            click_lparam(ok_rect.x + ok_rect.w / 2, ok_rect.y + ok_rect.h / 2),
        );
        assert_eq!(ok_res.outcome, ChooseFontOutcome::Ok);
        assert_eq!(dlg.cf.log_font.face_name_str(), "Courier New");
        assert_eq!(dlg.cf.log_font.lf_weight, FW_BOLD);
        assert_eq!(dlg.cf.log_font.lf_italic, 1);
        assert_eq!(dlg.cf.log_font.lf_strike_out, 1);
        assert_eq!(dlg.cf.log_font.lf_underline, 1);
        assert_eq!(dlg.cf.i_point_size, 160);
    }
}
