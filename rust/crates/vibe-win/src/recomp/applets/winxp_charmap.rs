//! Reassembled Windows XP Character Map (`charmap.exe`, 80384 bytes, x86, entry 0xAB2D).
//!
//! All 2 `RT_DIALOG` templates (`102`, `UCE`; 21 controls total), the `RT_ACCELERATOR`
//! table (`UCE`, 8 entries), and all 96 `RT_STRING` entries are embedded verbatim from
//! the authentic Windows XP PE `.rsrc` section. `charmap.exe` has 0 `RT_MENU` resources.
//!
//! Entry, window class, and dialog dispatch addresses verified via IDA Pro:
//! - `start` (`0x100AB2D`) -> `WinMain` (`sub_1006883`) -> `RegisterClasses` (`sub_1005520`)
//! - `InitApplication` (`sub_1006772`) -> `CreateDialogParamW(hInstance, "UCE", NULL, DialogFunc, 0)`
//! - `CharGridWClass` WndProc (`sub_1004362`), `MyDlgClass` (`DefDlgProcW`)
//! - Main `DialogFunc` (`0x10055D2`): `WM_INITDIALOG`, `WM_COMMAND`, `WM_VSCROLL`, `WM_SYSCOMMAND`,
//!   `WM_HELP`, `WM_CONTEXTMENU`, `WM_CLOSE`, `WM_DESTROY`
//! - Advanced view toggle (`sub_10030FF`) and layout (`sub_10024CF`)
//! - Copy (`sub_10025BD`), RichEdit font format (`sub_1002648`), Go to Unicode (`sub_1003D92` / `sub_1003C3E`)
//! - Vertical scrollbar handler (`sub_1005408`), HTML Help (`sub_1002449`, `charmap.chm`)

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "charmap.exe";
pub const PE_IMAGE_BYTES: usize = 80_384;
pub const PE_ENTRY_RVA: u32 = 0xAB2D;
pub const PE_IMAGE_BASE: u32 = 0x0100_0000;

// Dialog resource IDs (named dialog "UCE" uses numeric 0 alongside its name).
pub const IDD_FONT_WARNING: u32 = 102;
pub const IDD_UCE_NUMERIC: u32 = 0;
pub const IDD_UCE_NAME: &str = "UCE";

// Dialog 102 ("Message") control IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_STATIC: u32 = 65535;
pub const IDC_DONT_SHOW_AGAIN: u32 = 1001;

// Dialog "UCE" ("Character Map") control IDs (exact DLGTEMPLATE IDs).
pub const IDC_HELP: u32 = 100;
pub const IDC_CLOSE: u32 = 101;
pub const IDC_COPY: u32 = 102;
pub const IDC_SELECT: u32 = 103;
pub const IDC_STRING: u32 = 104;
pub const IDC_FONT: u32 = 105;
pub const IDC_STRING_LABEL: u32 = 107;
pub const IDC_CHARGRID: u32 = 108;
pub const IDC_ADVANCED: u32 = 119;
pub const IDC_CHARSET_LABEL: u32 = 129;
pub const IDC_CHARSET: u32 = 130;
pub const IDC_SEARCH_LABEL: u32 = 131;
pub const IDC_SEARCH_EDIT: u32 = 132;
pub const IDC_SEARCH: u32 = 133;
pub const IDC_FONT_LABEL: u32 = 141;
pub const IDC_GROUPBY_LABEL: u32 = 201;
pub const IDC_GROUPBY: u32 = 202;
pub const IDC_SCROLLBAR: u32 = 204;
pub const IDC_GOTOUNICODE_LABEL: u32 = 700;
pub const IDC_GOTOUNICODE: u32 = 701;

// Accelerator command IDs (RT_ACCELERATOR "UCE").
pub const IDM_GRID_HOME: u16 = 121;
pub const IDM_GRID_END: u16 = 122;
pub const IDM_GRID_LEFT: u16 = 123;
pub const IDM_GRID_RIGHT: u16 = 124;
pub const IDM_GRID_UP: u16 = 125;
pub const IDM_GRID_DOWN: u16 = 126;
pub const IDM_GRID_PAGEUP: u16 = 127;
pub const IDM_GRID_PAGEDOWN: u16 = 128;

// Common Win32 notification and system command constants used by DialogFunc (0x10055D2).
pub const BN_CLICKED: u16 = 0;
pub const CBN_SELCHANGE: u16 = 1;
pub const EN_CHANGE: u16 = 0x0300;
pub const SC_CLOSE: u32 = 0xF060;

// Win32 WM_VSCROLL scroll codes (sub_1005408).
pub const SB_LINEUP: u16 = 0;
pub const SB_LINEDOWN: u16 = 1;
pub const SB_PAGEUP: u16 = 2;
pub const SB_PAGEDOWN: u16 = 3;
pub const SB_THUMBPOSITION: u16 = 4;
pub const SB_THUMBTRACK: u16 = 5;

// String table IDs referenced in DialogFunc (0x10055D2).
pub const IDS_UNICODE: u32 = 300;
pub const IDS_SEARCH: u32 = 403;
pub const IDS_RESET: u32 = 405;
pub const IDS_ALL: u32 = 7001;

// Default CharGridWClass dimensions (20 columns x 10 visible rows in XP charmap.exe).
pub const GRID_COLS: usize = 20;
pub const GRID_VISIBLE_ROWS: usize = 10;

// Advanced-view child controls toggled by sub_10024CF.
pub const ADVANCED_CONTROL_IDS: &[u32] = &[
    IDC_CHARSET_LABEL,
    IDC_CHARSET,
    IDC_GROUPBY_LABEL,
    IDC_GROUPBY,
    IDC_SEARCH_LABEL,
    IDC_SEARCH_EDIT,
    IDC_SEARCH,
    IDC_GOTOUNICODE_LABEL,
    IDC_GOTOUNICODE,
];

pub const DLG_FONT_WARNING_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 1_342_242_817,
        ex_style: 0,
        x: 51,
        y: 52,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 1_342_242_816,
        ex_style: 0,
        x: 117,
        y: 52,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Previously selected characters may not be displayed correctly when font is changed. Do you want to change font?",
        style: 1_342_308_352,
        ex_style: 0,
        x: 9,
        y: 5,
        cx: 215,
        cy: 23,
    },
    RecompControlSpec {
        id: 1001,
        class_name: "BUTTON",
        text: "Do not display this message any more.",
        style: 1_342_242_819,
        ex_style: 0,
        x: 9,
        y: 32,
        cx: 150,
        cy: 10,
    },
];

pub const DLG_FONT_WARNING: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FONT_WARNING,
    title: "Message",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2_429_026_496,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 234,
    cy: 71,
    controls: DLG_FONT_WARNING_CONTROLS,
};

pub const DLG_UCE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 107,
        class_name: "STATIC",
        text: "Ch&aracters to copy :",
        style: 1_342_177_280,
        ex_style: 0,
        x: 7,
        y: 193,
        cx: 63,
        cy: 8,
    },
    RecompControlSpec {
        id: 104,
        class_name: "RICHEDIT20W",
        text: "",
        style: 1_350_631_552,
        ex_style: 0,
        x: 76,
        y: 190,
        cx: 103,
        cy: 16,
    },
    RecompControlSpec {
        id: 103,
        class_name: "BUTTON",
        text: "&Select",
        style: 1_342_242_817,
        ex_style: 0,
        x: 183,
        y: 190,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 102,
        class_name: "BUTTON",
        text: "&Copy",
        style: 1_342_242_816,
        ex_style: 0,
        x: 237,
        y: 190,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 119,
        class_name: "BUTTON",
        text: "Ad&vanced view",
        style: 1_342_242_818,
        ex_style: 0,
        x: 7,
        y: 207,
        cx: 64,
        cy: 12,
    },
    RecompControlSpec {
        id: 129,
        class_name: "STATIC",
        text: "Charac&ter set :",
        style: 1_342_177_280,
        ex_style: 0,
        x: 7,
        y: 228,
        cx: 63,
        cy: 8,
    },
    RecompControlSpec {
        id: 130,
        class_name: "COMBOBOX",
        text: "",
        style: 1_344_340_035,
        ex_style: 0,
        x: 76,
        y: 225,
        cx: 103,
        cy: 76,
    },
    RecompControlSpec {
        id: 700,
        class_name: "STATIC",
        text: "Go to &Unicode :",
        style: 1_342_308_352,
        ex_style: 0,
        x: 183,
        y: 229,
        cx: 50,
        cy: 8,
    },
    RecompControlSpec {
        id: 701,
        class_name: "EDIT",
        text: "",
        style: 1_350_631_552,
        ex_style: 0,
        x: 237,
        y: 225,
        cx: 25,
        cy: 14,
    },
    RecompControlSpec {
        id: 201,
        class_name: "STATIC",
        text: "&Group by :",
        style: 1_342_177_280,
        ex_style: 0,
        x: 7,
        y: 246,
        cx: 63,
        cy: 8,
    },
    RecompControlSpec {
        id: 202,
        class_name: "COMBOBOX",
        text: "",
        style: 1_344_340_035,
        ex_style: 0,
        x: 76,
        y: 243,
        cx: 103,
        cy: 76,
    },
    RecompControlSpec {
        id: 131,
        class_name: "STATIC",
        text: "S&earch for :",
        style: 1_342_177_280,
        ex_style: 0,
        x: 7,
        y: 265,
        cx: 63,
        cy: 8,
    },
    RecompControlSpec {
        id: 132,
        class_name: "EDIT",
        text: "",
        style: 1_350_635_652,
        ex_style: 0,
        x: 76,
        y: 261,
        cx: 103,
        cy: 14,
    },
    RecompControlSpec {
        id: 133,
        class_name: "BUTTON",
        text: "Sea&rch",
        style: 1_342_242_816,
        ex_style: 0,
        x: 183,
        y: 261,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 141,
        class_name: "STATIC",
        text: "&Font :",
        style: 1_342_177_280,
        ex_style: 0,
        x: 7,
        y: 9,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: 105,
        class_name: "COMBOBOX",
        text: "",
        style: 1_344_340_755,
        ex_style: 0,
        x: 31,
        y: 7,
        cx: 202,
        cy: 76,
    },
    RecompControlSpec {
        id: 100,
        class_name: "BUTTON",
        text: "&Help",
        style: 1_342_242_816,
        ex_style: 0,
        x: 237,
        y: 7,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_UCE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UCE_NUMERIC,
    title: "Character Map",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2_227_830_848,
    ex_style: 0,
    x: 10,
    y: 40,
    cx: 294,
    cy: 294,
    controls: DLG_UCE_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[&DLG_FONT_WARNING, &DLG_UCE];

// charmap.exe has 0 RT_MENU resources in its PE .rsrc section.
pub const ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[];

// Exact RT_ACCELERATOR table "UCE" (8 entries).
pub const ACCEL_UCE: &[RecompAccel] = &[
    RecompAccel { virt: 11, key: 36, cmd: 121 },
    RecompAccel { virt: 11, key: 35, cmd: 122 },
    RecompAccel { virt: 11, key: 37, cmd: 123 },
    RecompAccel { virt: 11, key: 39, cmd: 124 },
    RecompAccel { virt: 11, key: 38, cmd: 125 },
    RecompAccel { virt: 11, key: 40, cmd: 126 },
    RecompAccel { virt: 11, key: 33, cmd: 127 },
    RecompAccel { virt: 139, key: 34, cmd: 128 },
];

pub const ALL_ACCEL_TABLES: &[(&str, &[RecompAccel])] = &[("UCE", ACCEL_UCE)];

// Exact RT_STRING table (96 entries) from charmap.exe.
pub const STRING_TABLE: &[(u32, &str)] = &[
    (113, "Rich Text Format"),
    (114, "Group By"),
    (115, "Character Code"),
    (116, " (Private Characters)"),
    (117, "Keystroke"),
    (118, "All Fonts"),
    (300, "Unicode"),
    (400, "No Character Available"),
    (403, "Sea&rch"),
    (405, "&Reset"),
    (437, "DOS: United States"),
    (720, "DOS: Arabic"),
    (737, "DOS: Greek"),
    (775, "DOS: Baltic"),
    (850, "DOS: Western Europe"),
    (852, "DOS: Central Europe"),
    (855, "DOS: Cyrillic"),
    (857, "DOS: Turkish"),
    (862, "DOS: Hebrew"),
    (866, "DOS: Cyrillic II"),
    (874, "Windows: Thai"),
    (932, "Windows: Japanese"),
    (936, "Windows: Simplified Chinese"),
    (949, "Windows: Korean"),
    (950, "Windows: Traditional Chinese"),
    (1250, "Windows: Central Europe"),
    (1251, "Windows: Cyrillic"),
    (1252, "Windows: Western"),
    (1253, "Windows: Greek"),
    (1254, "Windows: Turkish"),
    (1255, "Windows: Hebrew"),
    (1256, "Windows: Arabic"),
    (1257, "Windows: Baltic"),
    (1258, "Windows: Viet Nam"),
    (7001, "All"),
    (10100, "Unicode Subrange"),
    (10101, "Latin"),
    (10102, "General Punctuation"),
    (10103, "Currency"),
    (10104, "Super/Subscript"),
    (10105, "Letterlike Symbols"),
    (10106, "Number Forms"),
    (10107, "Arrows"),
    (10108, "Mathematical Operators"),
    (10109, "Miscellaneous Technical"),
    (10110, "Control Pictures & OCR"),
    (10111, "Enclosed Alphanumerics"),
    (10112, "Box Drawings"),
    (10113, "Block Elements & Geometric Shapes"),
    (10114, "Symbols & Dingbats"),
    (10115, "Spacing Modifier Letters"),
    (10116, "Combining Diacritical Marks"),
    (10117, "Greek"),
    (10118, "Cyrillic"),
    (10119, "Armenian"),
    (10120, "Hebrew"),
    (10121, "Arabic"),
    (10122, "Devanagari"),
    (10123, "Bengali"),
    (10124, "Gurmukhi"),
    (10125, "Gujarati"),
    (10126, "Oriya"),
    (10127, "Tamil"),
    (10128, "Telugu"),
    (10129, "Kannada"),
    (10130, "Malayalam"),
    (10131, "Thai"),
    (10132, "Lao"),
    (10133, "Tibetan"),
    (10134, "Georgian"),
    (10135, "Korean Hangul"),
    (10136, "Japanese Hiragana/Katakana"),
    (10137, "Chinese Bopomofo"),
    (10138, "CJK Ideographs"),
    (10139, "CJK Symbols & Punctuation"),
    (10140, "Ideographic Symbols"),
    (10141, "CJK Compatibility Form"),
    (10142, "Small Form Variants"),
    (10143, "Fullwidth Forms"),
    (10144, "Halfwidth Forms"),
    (10145, "Private Use Characters"),
    (10200, "Ideographs by Radicals"),
    (10300, "Traditional Chinese By Bopomofo"),
    (10400, "Simplified Chinese by PinYin"),
    (10500, "Korean Hanja by Hangul"),
    (10600, "Japanese KanJi by Hiragana"),
    (10700, "Japanese KanJi by Radical"),
    (10800, "Japanese Shift-JIS Subrange"),
    (10801, "Halfwidth Character"),
    (10802, "Symbol, Digit & Latin"),
    (10803, "Hiragana & Katakana"),
    (10804, "Greek Letter"),
    (10805, "Cyrillic Letter"),
    (10806, "Special Character"),
    (10807, "Level One KanJi"),
    (10808, "Level Two KanJi"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRING_TABLE
        .iter()
        .find(|(sid, _)| *sid == id)
        .map(|(_, s)| *s)
}

// Win32 virtual key codes used by keyboard navigation and shortcuts.
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_SPACE: u16 = 0x20;
pub const VK_PRIOR: u16 = 0x21;
pub const VK_NEXT: u16 = 0x22;
pub const VK_END: u16 = 0x23;
pub const VK_HOME: u16 = 0x24;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_C: u16 = 0x43;

// Grid pixel geometry aligned to DialogBaseUnits::MS_SHELL_DLG_8 on DLG_UCE.
pub const GRID_X: i32 = 11;
pub const GRID_Y: i32 = 40;
pub const GRID_CELL_W: i32 = 20;
pub const GRID_CELL_H: i32 = 26;
pub const GRID_W: i32 = (GRID_COLS as i32) * GRID_CELL_W + 1;
pub const GRID_H: i32 = (GRID_VISIBLE_ROWS as i32) * GRID_CELL_H + 1;
pub const SCROLLBAR_W: i32 = 16;
pub const SCROLLBAR_ARROW_H: i32 = 16;
pub const FONT_DROPDOWN_ITEM_H: i32 = 16;
pub const FONT_DROPDOWN_VISIBLE_ITEMS: usize = 8;

/// Descriptor for an installed Windows XP font in the Character Map font selector.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FontEntry {
    pub face_name: &'static str,
    pub is_symbol: bool,
    pub is_truetype: bool,
    pub is_monospace: bool,
    pub unicode_ranges: &'static [(u16, u16)],
}

const RANGES_WIDE_UNICODE: &[(u16, u16)] = &[
    (0x0021, 0x00FF),
    (0x0391, 0x03A9),
    (0x03B1, 0x03C9),
    (0x0410, 0x044F),
    (0x2010, 0x2026),
    (0x20AC, 0x20AC),
    (0x2122, 0x2122),
    (0x2190, 0x2195),
    (0x2200, 0x221E),
    (0x2248, 0x2265),
    (0x2500, 0x251C),
    (0x2580, 0x2593),
    (0x25A0, 0x25CF),
    (0x2600, 0x266B),
];

const RANGES_LATIN_GREEK_CYRILLIC: &[(u16, u16)] = &[
    (0x0021, 0x00FF),
    (0x0391, 0x03A9),
    (0x03B1, 0x03C9),
    (0x0410, 0x044F),
    (0x20AC, 0x20AC),
    (0x2122, 0x2122),
];

const RANGES_LATIN_EXT: &[(u16, u16)] = &[
    (0x0021, 0x00FF),
    (0x2010, 0x2026),
    (0x20AC, 0x20AC),
    (0x2122, 0x2122),
];

const RANGES_CONSOLE_BOX: &[(u16, u16)] = &[
    (0x0021, 0x00FF),
    (0x0391, 0x03A9),
    (0x03B1, 0x03C9),
    (0x0410, 0x044F),
    (0x2500, 0x251C),
    (0x2580, 0x2593),
    (0x25A0, 0x25CF),
];

const RANGES_SYMBOL: &[(u16, u16)] = &[(0x0021, 0x00FF)];
const RANGES_MARLETT: &[(u16, u16)] = &[(0x0021, 0x007E)];

/// Authentic Windows XP font catalog shown in `IDC_FONT`.
pub const SYSTEM_FONTS: &[FontEntry] = &[
    FontEntry {
        face_name: "Arial",
        is_symbol: false,
        is_truetype: true,
        is_monospace: false,
        unicode_ranges: RANGES_WIDE_UNICODE,
    },
    FontEntry {
        face_name: "Courier New",
        is_symbol: false,
        is_truetype: true,
        is_monospace: true,
        unicode_ranges: RANGES_WIDE_UNICODE,
    },
    FontEntry {
        face_name: "Georgia",
        is_symbol: false,
        is_truetype: true,
        is_monospace: false,
        unicode_ranges: RANGES_LATIN_EXT,
    },
    FontEntry {
        face_name: "Lucida Console",
        is_symbol: false,
        is_truetype: true,
        is_monospace: true,
        unicode_ranges: RANGES_CONSOLE_BOX,
    },
    FontEntry {
        face_name: "Lucida Sans Unicode",
        is_symbol: false,
        is_truetype: true,
        is_monospace: false,
        unicode_ranges: RANGES_WIDE_UNICODE,
    },
    FontEntry {
        face_name: "Marlett",
        is_symbol: true,
        is_truetype: true,
        is_monospace: false,
        unicode_ranges: RANGES_MARLETT,
    },
    FontEntry {
        face_name: "Microsoft Sans Serif",
        is_symbol: false,
        is_truetype: true,
        is_monospace: false,
        unicode_ranges: RANGES_LATIN_GREEK_CYRILLIC,
    },
    FontEntry {
        face_name: "Symbol",
        is_symbol: true,
        is_truetype: true,
        is_monospace: false,
        unicode_ranges: RANGES_SYMBOL,
    },
    FontEntry {
        face_name: "Tahoma",
        is_symbol: false,
        is_truetype: true,
        is_monospace: false,
        unicode_ranges: RANGES_WIDE_UNICODE,
    },
    FontEntry {
        face_name: "Times New Roman",
        is_symbol: false,
        is_truetype: true,
        is_monospace: false,
        unicode_ranges: RANGES_WIDE_UNICODE,
    },
    FontEntry {
        face_name: "Trebuchet MS",
        is_symbol: false,
        is_truetype: true,
        is_monospace: false,
        unicode_ranges: RANGES_LATIN_EXT,
    },
    FontEntry {
        face_name: "Verdana",
        is_symbol: false,
        is_truetype: true,
        is_monospace: false,
        unicode_ranges: RANGES_LATIN_GREEK_CYRILLIC,
    },
    FontEntry {
        face_name: "Webdings",
        is_symbol: true,
        is_truetype: true,
        is_monospace: false,
        unicode_ranges: RANGES_SYMBOL,
    },
    FontEntry {
        face_name: "Wingdings",
        is_symbol: true,
        is_truetype: true,
        is_monospace: false,
        unicode_ranges: RANGES_SYMBOL,
    },
];

/// Unicode Subrange entry corresponding to `STRING_TABLE` IDs `10101..=10145`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UnicodeSubrange {
    pub string_id: u32,
    pub name: &'static str,
    pub ranges: &'static [(u16, u16)],
}

pub const UNICODE_SUBRANGES: &[UnicodeSubrange] = &[
    UnicodeSubrange {
        string_id: 10101,
        name: "Latin",
        ranges: &[(0x0021, 0x00FF)],
    },
    UnicodeSubrange {
        string_id: 10102,
        name: "General Punctuation",
        ranges: &[(0x2010, 0x2026)],
    },
    UnicodeSubrange {
        string_id: 10103,
        name: "Currency",
        ranges: &[(0x0024, 0x0024), (0x00A2, 0x00A5), (0x20AC, 0x20AC)],
    },
    UnicodeSubrange {
        string_id: 10105,
        name: "Letterlike Symbols",
        ranges: &[(0x2122, 0x2122)],
    },
    UnicodeSubrange {
        string_id: 10107,
        name: "Arrows",
        ranges: &[(0x2190, 0x2195)],
    },
    UnicodeSubrange {
        string_id: 10108,
        name: "Mathematical Operators",
        ranges: &[(0x2200, 0x221E), (0x2248, 0x2265)],
    },
    UnicodeSubrange {
        string_id: 10112,
        name: "Box Drawings",
        ranges: &[(0x2500, 0x251C)],
    },
    UnicodeSubrange {
        string_id: 10113,
        name: "Block Elements & Geometric Shapes",
        ranges: &[(0x2580, 0x2593), (0x25A0, 0x25CF)],
    },
    UnicodeSubrange {
        string_id: 10114,
        name: "Symbols & Dingbats",
        ranges: &[(0x2600, 0x266B)],
    },
    UnicodeSubrange {
        string_id: 10117,
        name: "Greek",
        ranges: &[(0x0391, 0x03A9), (0x03B1, 0x03C9)],
    },
    UnicodeSubrange {
        string_id: 10118,
        name: "Cyrillic",
        ranges: &[(0x0410, 0x044F)],
    },
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CharmapAction {
    OpenHelp(&'static str),
    CloseHelp,
    CopyToClipboard(String),
    FontChanged { face_name: String, is_symbol: bool },
    CharsetChanged(u32),
    GroupByChanged(usize),
    DestroyWindow,
    PostQuitMessage(i32),
}

/// Live reassembled Windows XP `charmap.exe` instance driving `RecompDialogTree`.
#[derive(Clone, Debug)]
pub struct WinXpCharmap {
    pub dialog_tree: RecompDialogTree,
    pub font_warning_dialog: Option<RecompDialogTree>,
    pub grid_hwnd: u32,
    pub scrollbar_hwnd: u32,
    pub font_name: String,
    pub is_symbol_font: bool,
    pub code_page: u32,
    pub group_by_index: usize,
    pub advanced_view: bool,
    pub search_active: bool,
    pub search_reset_pending: bool,
    pub suppress_font_warning: bool,
    pub chars: Vec<char>,
    pub selected_index: usize,
    pub scroll_row: usize,
    pub unicode_min: u16,
    pub unicode_max: u16,
    pub clipboard: String,
    pub status_text: String,
    pub closed: bool,
    pub pending_actions: Vec<CharmapAction>,
    pub keystroke_text: String,
    pub clipboard_rtf: String,
    pub zoom_popup_active: bool,
    pub zoom_locked_by_keyboard: bool,
    pub dragging_grid: bool,
    pub scrollbar_dragging: bool,
    pub font_dropdown_open: bool,
    pub font_dropdown_scroll: usize,
    pub font_dropdown_hover: Option<usize>,
    pub pending_font_change: Option<(String, bool)>,
    pub selected_subrange: Option<u32>,
}

impl Default for WinXpCharmap {
    fn default() -> Self {
        Self::new()
    }
}

impl WinXpCharmap {
    /// Creates and initializes the Character Map dialog (`sub_1006772` + `WM_INITDIALOG` at `0x10055D2`).
    pub fn new() -> Self {
        let dialog_tree =
            RecompDialogTree::from_spec(&DLG_UCE, 0x0001_0000, DialogBaseUnits::MS_SHELL_DLG_8);
        let base_dynamic = 0x0001_0000 + 1 + DLG_UCE.controls.len() as u32;
        let initial_chars = build_chars_for_font_and_codepage("Arial", false, 1200);
        let mut app = Self {
            dialog_tree,
            font_warning_dialog: None,
            scrollbar_hwnd: base_dynamic,
            grid_hwnd: base_dynamic + 1,
            font_name: "Arial".to_string(),
            is_symbol_font: false,
            code_page: 1200,
            group_by_index: 0,
            advanced_view: false,
            search_active: false,
            search_reset_pending: false,
            suppress_font_warning: false,
            chars: initial_chars,
            selected_index: 0,
            scroll_row: 0,
            unicode_min: 0x0021,
            unicode_max: 0xFFFD,
            clipboard: String::new(),
            status_text: String::new(),
            closed: false,
            pending_actions: Vec::new(),
            keystroke_text: String::new(),
            clipboard_rtf: String::new(),
            zoom_popup_active: false,
            zoom_locked_by_keyboard: false,
            dragging_grid: false,
            scrollbar_dragging: false,
            font_dropdown_open: false,
            font_dropdown_scroll: 0,
            font_dropdown_hover: None,
            pending_font_change: None,
            selected_subrange: None,
        };
        app.wm_init_dialog();
        app
    }

    /// Replicates `WM_INITDIALOG` (`0x1006324`..`0x1006602`) in `DialogFunc`.
    fn wm_init_dialog(&mut self) {
        self.set_control_enabled(IDC_COPY, false);
        self.set_control_enabled(IDC_SEARCH, false);
        self.set_control_checked(IDC_ADVANCED, self.advanced_view);
        self.apply_advanced_layout();

        self.dialog_tree
            .set_dlg_item_text(IDC_FONT, self.font_name.clone());
        self.dialog_tree
            .set_dlg_item_text(IDC_CHARSET, load_string(IDS_UNICODE).unwrap_or("Unicode"));
        self.dialog_tree
            .set_dlg_item_text(IDC_GROUPBY, load_string(IDS_ALL).unwrap_or("All"));
        self.update_goto_unicode_state(false);
        self.update_status_text();
    }

    /// Replicates `sub_10024CF`: shows/hides the 9 advanced controls based on `advanced_view`.
    fn apply_advanced_layout(&mut self) {
        let vis = self.advanced_view;
        for &id in ADVANCED_CONTROL_IDS {
            self.set_control_visible(id, vis);
        }
    }

    /// Replicates `sub_1002954`: enables `Go to Unicode` (`700`, `701`) only when
    /// `IDC_CHARSET` is enabled, code page is 1200 (Unicode), and `Group by` is 0 ("All").
    fn update_goto_unicode_state(&mut self, force_disable: bool) {
        let charset_enabled = self.is_control_enabled(IDC_CHARSET);
        let enable =
            !force_disable && charset_enabled && self.code_page == 1200 && self.group_by_index == 0;
        self.set_control_enabled(IDC_GOTOUNICODE_LABEL, enable);
        self.set_control_enabled(IDC_GOTOUNICODE, enable);
        self.dialog_tree.set_dlg_item_text(IDC_GOTOUNICODE, "");
        self.unicode_min = 0x0021;
        self.unicode_max = 0xFFFD;
    }

    pub fn set_control_visible(&mut self, control_id: u32, visible: bool) -> bool {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.visible = visible;
            return true;
        }
        false
    }

    pub fn set_control_enabled(&mut self, control_id: u32, enabled: bool) -> bool {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.enabled = enabled;
            return true;
        }
        false
    }

    pub fn is_control_enabled(&self, control_id: u32) -> bool {
        self.dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == control_id)
            .map(|c| c.enabled)
            .unwrap_or(false)
    }

    pub fn is_control_visible(&self, control_id: u32) -> bool {
        self.dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == control_id)
            .map(|c| c.visible)
            .unwrap_or(false)
    }

    pub fn set_control_checked(&mut self, control_id: u32, checked: bool) -> bool {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.checked = checked;
            return true;
        }
        false
    }

    pub fn selected_char(&self) -> Option<char> {
        self.chars.get(self.selected_index).copied()
    }

    /// Returns the catalog of installed Windows XP fonts for the font combobox.
    pub fn available_fonts(&self) -> &'static [FontEntry] {
        SYSTEM_FONTS
    }

    /// Returns the metadata entry for the currently selected font, if listed in `SYSTEM_FONTS`.
    pub fn active_font_entry(&self) -> Option<&'static FontEntry> {
        SYSTEM_FONTS
            .iter()
            .find(|f| f.face_name.eq_ignore_ascii_case(&self.font_name))
    }

    /// Returns the current text inside `Characters to copy` (`IDC_STRING`).
    pub fn characters_to_copy(&self) -> &str {
        self.dialog_tree.get_dlg_item_text(IDC_STRING).unwrap_or("")
    }

    /// Clears `Characters to copy` (`IDC_STRING`) and disables `IDC_COPY`.
    pub fn clear_characters_to_copy(&mut self) {
        self.set_characters_to_copy("");
    }

    /// Appends the currently selected grid character to `Characters to copy` (`IDC_SELECT`).
    pub fn select_current_char(&mut self) -> bool {
        self.wm_command(IDC_SELECT, BN_CLICKED)
    }

    /// Copies `Characters to copy` to the clipboard (`IDC_COPY`).
    pub fn copy_to_clipboard(&mut self) -> bool {
        self.wm_command(IDC_COPY, BN_CLICKED)
    }

    /// Returns the Rich Text Format (`CF_RTF`) payload corresponding to the last clipboard copy.
    pub fn clipboard_rtf(&self) -> &str {
        &self.clipboard_rtf
    }

    /// Returns the Windows-1252 `Alt+0NNN` keystroke hint for `ch`, if one exists.
    pub fn keystroke_hint(ch: char) -> Option<String> {
        win1252_keystroke_code(ch).map(|code| format!("Keystroke: Alt+0{:03}", code))
    }

    fn update_status_text(&mut self) {
        if let Some(ch) = self.selected_char() {
            let cp = ch as u32;
            self.status_text = format!("U+{:04X}: {}", cp, unicode_char_name(ch));
            self.keystroke_text = Self::keystroke_hint(ch).unwrap_or_default();
        } else {
            self.status_text = load_string(400)
                .unwrap_or("No Character Available")
                .to_string();
            self.keystroke_text.clear();
        }
    }

    fn ensure_selection_visible(&mut self) {
        if self.chars.is_empty() {
            self.scroll_row = 0;
            return;
        }
        let sel_row = self.selected_index / GRID_COLS;
        if sel_row < self.scroll_row {
            self.scroll_row = sel_row;
        } else if sel_row >= self.scroll_row + GRID_VISIBLE_ROWS {
            self.scroll_row = sel_row + 1 - GRID_VISIBLE_ROWS;
        }
    }

    fn rebuild_chars(&mut self) {
        if let Some(sub_id) = self.selected_subrange {
            if let Some(sub) = UNICODE_SUBRANGES.iter().find(|s| s.string_id == sub_id) {
                self.chars = build_chars_from_ranges(sub.ranges);
            } else {
                self.chars =
                    build_chars_for_font_and_codepage(&self.font_name, self.is_symbol_font, self.code_page);
            }
        } else {
            self.chars =
                build_chars_for_font_and_codepage(&self.font_name, self.is_symbol_font, self.code_page);
        }
        self.selected_index = 0;
        self.scroll_row = 0;
        self.zoom_popup_active = false;
        self.zoom_locked_by_keyboard = false;
    }

    /// Selects a font by name (then dispatches `IDC_FONT` / `CBN_SELCHANGE`).
    pub fn select_font(&mut self, face_name: &str, is_symbol: bool) -> bool {
        self.font_name = face_name.to_string();
        self.is_symbol_font = is_symbol;
        self.font_dropdown_open = false;
        self.font_dropdown_hover = None;
        self.dialog_tree.set_dlg_item_text(IDC_FONT, face_name);
        self.wm_command(IDC_FONT, CBN_SELCHANGE)
    }

    /// Requests a font change through the authentic XP flow: if `Characters to copy`
    /// is non-empty and `suppress_font_warning` is false, opens Dialog `102` ("Message")
    /// and waits for `IDOK` or `IDCANCEL`. Otherwise applies immediately.
    pub fn request_font_change(&mut self, face_name: &str, is_symbol: bool) -> bool {
        self.font_dropdown_open = false;
        self.font_dropdown_hover = None;
        if self.font_name.eq_ignore_ascii_case(face_name) && self.is_symbol_font == is_symbol {
            return true;
        }
        if !self.characters_to_copy().is_empty() && !self.suppress_font_warning {
            self.pending_font_change = Some((face_name.to_string(), is_symbol));
            self.open_font_warning_dialog();
            return true;
        }
        self.select_font(face_name, is_symbol)
    }

    /// Selects a font from `SYSTEM_FONTS` by index (respecting the font-change warning).
    pub fn select_font_by_index(&mut self, idx: usize) -> bool {
        if let Some(entry) = SYSTEM_FONTS.get(idx) {
            self.request_font_change(entry.face_name, entry.is_symbol)
        } else {
            false
        }
    }

    /// Cycles to the next font in `SYSTEM_FONTS` (wrapping around to index 0).
    pub fn cycle_font(&mut self) -> bool {
        if SYSTEM_FONTS.is_empty() {
            return false;
        }
        let current = SYSTEM_FONTS
            .iter()
            .position(|f| f.face_name.eq_ignore_ascii_case(&self.font_name))
            .unwrap_or(0);
        let next = (current + 1) % SYSTEM_FONTS.len();
        let entry = &SYSTEM_FONTS[next];
        self.select_font(entry.face_name, entry.is_symbol)
    }

    /// Opens the font combobox dropdown list.
    pub fn open_font_dropdown(&mut self) {
        self.font_dropdown_open = true;
        self.zoom_popup_active = false;
        self.zoom_locked_by_keyboard = false;
        let current_idx = SYSTEM_FONTS
            .iter()
            .position(|f| f.face_name.eq_ignore_ascii_case(&self.font_name))
            .unwrap_or(0);
        self.font_dropdown_hover = Some(current_idx);
        if current_idx < self.font_dropdown_scroll {
            self.font_dropdown_scroll = current_idx;
        } else if current_idx >= self.font_dropdown_scroll + FONT_DROPDOWN_VISIBLE_ITEMS {
            self.font_dropdown_scroll = current_idx + 1 - FONT_DROPDOWN_VISIBLE_ITEMS;
        }
    }

    /// Closes the font combobox dropdown list.
    pub fn close_font_dropdown(&mut self) {
        self.font_dropdown_open = false;
        self.font_dropdown_hover = None;
    }

    /// Toggles the font combobox dropdown list open or closed.
    pub fn toggle_font_dropdown(&mut self) {
        if self.font_dropdown_open {
            self.close_font_dropdown();
        } else {
            self.open_font_dropdown();
        }
    }

    /// Selects a character set code page (then dispatches `IDC_CHARSET` / `CBN_SELCHANGE`).
    pub fn select_charset(&mut self, code_page: u32) -> bool {
        self.code_page = code_page;
        let label = if code_page == 1200 {
            load_string(IDS_UNICODE).unwrap_or("Unicode")
        } else {
            load_string(code_page).unwrap_or("Unicode")
        };
        self.dialog_tree.set_dlg_item_text(IDC_CHARSET, label);
        self.wm_command(IDC_CHARSET, CBN_SELCHANGE)
    }

    /// Selects a "Group by" index (0 = All, 1 = Unicode Subrange, ...) and dispatches `IDC_GROUPBY`.
    pub fn select_group_by(&mut self, index: usize, label: &str) -> bool {
        self.group_by_index = index;
        if index == 0 {
            self.selected_subrange = None;
        }
        self.dialog_tree.set_dlg_item_text(IDC_GROUPBY, label);
        self.wm_command(IDC_GROUPBY, CBN_SELCHANGE)
    }

    /// Filters the character grid to a specific Unicode Subrange (`10101..=10118`).
    pub fn select_unicode_subrange(&mut self, string_id: u32) -> bool {
        let Some(sub) = UNICODE_SUBRANGES.iter().find(|s| s.string_id == string_id) else {
            return false;
        };
        self.selected_subrange = Some(sub.string_id);
        self.group_by_index = 1;
        self.dialog_tree.set_dlg_item_text(
            IDC_GROUPBY,
            load_string(10100).unwrap_or("Unicode Subrange"),
        );
        self.search_active = false;
        self.search_reset_pending = false;
        self.chars = build_chars_from_ranges(sub.ranges);
        self.selected_index = 0;
        self.scroll_row = 0;
        self.zoom_popup_active = false;
        self.zoom_locked_by_keyboard = false;
        self.update_goto_unicode_state(false);
        self.pending_actions
            .push(CharmapAction::GroupByChanged(self.group_by_index));
        self.update_status_text();
        true
    }

    /// Updates the `Characters to copy` edit box (`104`) and fires `EN_CHANGE`.
    pub fn set_characters_to_copy(&mut self, text: &str) -> bool {
        self.dialog_tree.set_dlg_item_text(IDC_STRING, text);
        self.wm_command(IDC_STRING, EN_CHANGE)
    }

    /// Updates the `Search for` edit box (`132`) and fires `EN_CHANGE`.
    pub fn set_search_query(&mut self, query: &str) -> bool {
        self.dialog_tree.set_dlg_item_text(IDC_SEARCH_EDIT, query);
        self.wm_command(IDC_SEARCH_EDIT, EN_CHANGE)
    }

    /// Updates the `Go to Unicode` edit box (`701`, capped to 4 chars per `EM_LIMITTEXT`) and fires `EN_CHANGE`.
    pub fn set_goto_unicode(&mut self, hex_str: &str) -> bool {
        let clamped: String = hex_str.chars().take(4).collect();
        self.dialog_tree
            .set_dlg_item_text(IDC_GOTOUNICODE, clamped);
        self.wm_command(IDC_GOTOUNICODE, EN_CHANGE)
    }

    /// Returns `(x, y, w, h)` of the 20x10 `CharGridWClass` client area in pixels.
    pub fn grid_rect(&self) -> (i32, i32, i32, i32) {
        (GRID_X, GRID_Y, GRID_W, GRID_H)
    }

    /// Returns `(x, y, w, h)` of the vertical scrollbar beside `CharGridWClass`.
    pub fn scrollbar_rect(&self) -> (i32, i32, i32, i32) {
        (GRID_X + GRID_W + 2, GRID_Y, SCROLLBAR_W, GRID_H)
    }

    /// Returns `(x, y, w, h)` of the visible grid cell at `(col, row)`.
    pub fn cell_rect(&self, col: usize, row: usize) -> Option<(i32, i32, i32, i32)> {
        if col >= GRID_COLS || row >= GRID_VISIBLE_ROWS {
            return None;
        }
        Some((
            GRID_X + (col as i32) * GRID_CELL_W + 1,
            GRID_Y + (row as i32) * GRID_CELL_H + 1,
            GRID_CELL_W - 1,
            GRID_CELL_H - 1,
        ))
    }

    /// Returns `(x, y, w, h)` of the magnified zoom popup if currently active.
    pub fn zoom_popup_rect(&self) -> Option<(i32, i32, i32, i32)> {
        if !self.zoom_popup_active || self.selected_index >= self.chars.len() {
            return None;
        }
        let abs_row = self.selected_index / GRID_COLS;
        if abs_row < self.scroll_row || abs_row >= self.scroll_row + GRID_VISIBLE_ROWS {
            return None;
        }
        let vis_row = abs_row - self.scroll_row;
        let col = self.selected_index % GRID_COLS;
        let (cx, cy, cw, ch) = self.cell_rect(col, vis_row)?;
        let zw = GRID_CELL_W * 2 + 4;
        let zh = GRID_CELL_H * 2 + 2;
        let zx = (cx + cw / 2 - zw / 2).max(2);
        let zy = (cy + ch / 2 - zh / 2).max(2);
        Some((zx, zy, zw, zh))
    }

    /// Returns `(x, y, w, h)` of the open font combobox dropdown menu.
    pub fn font_dropdown_rect(&self) -> (i32, i32, i32, i32) {
        let base = self
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_FONT)
            .map(|c| c.rect);
        let (x, y, w) = match base {
            Some(r) => (r.x, r.y + 21, r.w),
            None => (46, 32, 303),
        };
        let visible = SYSTEM_FONTS.len().min(FONT_DROPDOWN_VISIBLE_ITEMS) as i32;
        (x, y, w, visible * FONT_DROPDOWN_ITEM_H + 2)
    }

    /// Returns `(x, y, w, h)` of the bottom status bar for a surface of `(width, height)`.
    pub fn status_bar_rect(&self, width: u32, height: u32) -> (i32, i32, i32, i32) {
        let bar_h = 20;
        let y = (height as i32 - bar_h).max(0);
        (0, y, width as i32, bar_h)
    }

    /// Hit-tests `(x, y)` against the visible 20x10 character grid, returning the character index.
    pub fn hit_test_grid(&self, x: i32, y: i32) -> Option<usize> {
        let (gx, gy, gw, gh) = self.grid_rect();
        if x < gx || y < gy || x >= gx + gw || y >= gy + gh {
            return None;
        }
        let col = ((x - gx) / GRID_CELL_W) as usize;
        let vis_row = ((y - gy) / GRID_CELL_H) as usize;
        if col >= GRID_COLS || vis_row >= GRID_VISIBLE_ROWS {
            return None;
        }
        let idx = (self.scroll_row + vis_row) * GRID_COLS + col;
        if idx < self.chars.len() {
            Some(idx)
        } else {
            None
        }
    }

    /// Clicks a visible `(col, row)` cell in the grid, selecting it and opening the zoom popup.
    pub fn click_grid_cell(&mut self, col: usize, row: usize) -> bool {
        if col >= GRID_COLS || row >= GRID_VISIBLE_ROWS {
            return false;
        }
        let idx = (self.scroll_row + row) * GRID_COLS + col;
        if idx >= self.chars.len() {
            return false;
        }
        self.font_dropdown_open = false;
        self.selected_index = idx;
        self.zoom_popup_active = true;
        self.zoom_locked_by_keyboard = false;
        self.update_status_text();
        true
    }

    /// Double-clicks a visible `(col, row)` cell, appending its character to `Characters to copy`.
    pub fn double_click_grid_cell(&mut self, col: usize, row: usize) -> bool {
        if !self.click_grid_cell(col, row) {
            return false;
        }
        self.zoom_popup_active = false;
        self.wm_command(IDC_SELECT, BN_CLICKED)
    }

    /// Dismisses the magnified character zoom popup.
    pub fn dismiss_zoom(&mut self) {
        self.zoom_popup_active = false;
        self.zoom_locked_by_keyboard = false;
        self.dragging_grid = false;
    }

    /// Dispatches `WM_LBUTTONDOWN` at client pixel `(x, y)`.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32) -> bool {
        // 1. Modal font-change warning dialog takes priority when open.
        if let Some(dlg) = &self.font_warning_dialog {
            let mut hit_id = None;
            for child in &dlg.children {
                if child.visible && child.enabled && child.rect.contains(x, y) {
                    hit_id = Some(child.control_id);
                    break;
                }
            }
            if let Some(id) = hit_id {
                self.font_warning_command(id);
                return true;
            }
            return false;
        }

        // 2. Open font dropdown list captures clicks.
        if self.font_dropdown_open {
            let (dx, dy, dw, dh) = self.font_dropdown_rect();
            if x >= dx && y >= dy && x < dx + dw && y < dy + dh {
                let rel_y = (y - dy - 1).max(0) as usize;
                let item_idx = self.font_dropdown_scroll + rel_y / (FONT_DROPDOWN_ITEM_H as usize);
                if item_idx < SYSTEM_FONTS.len() {
                    return self.select_font_by_index(item_idx);
                }
            }
            self.close_font_dropdown();
            // Fall through if the user clicked directly on another control.
        }

        // 3. Character grid click -> select cell and show magnified zoom popup.
        if let Some(idx) = self.hit_test_grid(x, y) {
            self.selected_index = idx;
            self.zoom_popup_active = true;
            self.zoom_locked_by_keyboard = false;
            self.dragging_grid = true;
            self.update_status_text();
            return true;
        }

        // 4. Vertical scrollbar click.
        let (sx, sy, sw, sh) = self.scrollbar_rect();
        if x >= sx && y >= sy && x < sx + sw && y < sy + sh {
            self.zoom_popup_active = false;
            self.zoom_locked_by_keyboard = false;
            if y < sy + SCROLLBAR_ARROW_H {
                return self.wm_vscroll(SB_LINEUP, 0);
            }
            if y >= sy + sh - SCROLLBAR_ARROW_H {
                return self.wm_vscroll(SB_LINEDOWN, 0);
            }
            let (thumb_y, thumb_h) = self.scrollbar_thumb_span();
            if y < thumb_y {
                return self.wm_vscroll(SB_PAGEUP, 0);
            }
            if y >= thumb_y + thumb_h {
                return self.wm_vscroll(SB_PAGEDOWN, 0);
            }
            self.scrollbar_dragging = true;
            return true;
        }

        // 5. Dialog controls hit-testing.
        let mut hit_control = None;
        for child in &self.dialog_tree.children {
            if !child.visible || !child.enabled {
                continue;
            }
            let r = if child.class_name == "COMBOBOX" {
                // Combobox closed header is ~21px tall even though DLGTEMPLATE cy includes drop list.
                crate::recomp::PxRect {
                    x: child.rect.x,
                    y: child.rect.y,
                    w: child.rect.w,
                    h: 21,
                }
            } else if child.control_id == IDC_ADVANCED {
                crate::recomp::PxRect {
                    x: child.rect.x,
                    y: 329,
                    w: child.rect.w.max(112),
                    h: 16,
                }
            } else {
                child.rect
            };
            if r.contains(x, y) {
                hit_control = Some(child.control_id);
                break;
            }
        }

        if let Some(ctrl_id) = hit_control {
            self.zoom_popup_active = false;
            self.zoom_locked_by_keyboard = false;
            return match ctrl_id {
                IDC_FONT => {
                    self.toggle_font_dropdown();
                    true
                }
                IDC_SELECT | IDC_COPY | IDC_HELP | IDC_ADVANCED | IDC_SEARCH => {
                    self.wm_command(ctrl_id, BN_CLICKED)
                }
                IDC_CHARSET => {
                    let cycle = [1200u32, 1252, 1251, 1253, 437];
                    let pos = cycle.iter().position(|&cp| cp == self.code_page).unwrap_or(0);
                    let next_cp = cycle[(pos + 1) % cycle.len()];
                    self.select_charset(next_cp)
                }
                IDC_GROUPBY => {
                    if self.group_by_index == 0 {
                        self.select_unicode_subrange(10101)
                    } else {
                        self.select_group_by(0, load_string(IDS_ALL).unwrap_or("All"))
                    }
                }
                _ => false,
            };
        }

        self.dismiss_zoom();
        false
    }

    /// Dispatches `WM_MOUSEMOVE` at client pixel `(x, y)` for live drag-zoom and dropdown hover.
    pub fn wm_mousemove(&mut self, x: i32, y: i32) -> bool {
        if self.dragging_grid {
            if let Some(idx) = self.hit_test_grid(x, y) {
                if idx != self.selected_index || !self.zoom_popup_active {
                    self.selected_index = idx;
                    self.zoom_popup_active = true;
                    self.update_status_text();
                }
                return true;
            }
            return false;
        }
        if self.scrollbar_dragging {
            let (_, sy, _, sh) = self.scrollbar_rect();
            let track_top = sy + SCROLLBAR_ARROW_H;
            let track_h = (sh - SCROLLBAR_ARROW_H * 2).max(1);
            let max_row = self.max_scroll_row();
            let rel = (y - track_top).clamp(0, track_h);
            let target_row = ((rel as usize) * max_row) / (track_h as usize);
            return self.wm_vscroll(SB_THUMBTRACK, target_row as u16);
        }
        if self.font_dropdown_open {
            let (dx, dy, dw, dh) = self.font_dropdown_rect();
            if x >= dx && y >= dy && x < dx + dw && y < dy + dh {
                let rel_y = (y - dy - 1).max(0) as usize;
                let item_idx = self.font_dropdown_scroll + rel_y / (FONT_DROPDOWN_ITEM_H as usize);
                if item_idx < SYSTEM_FONTS.len() {
                    self.font_dropdown_hover = Some(item_idx);
                    return true;
                }
            }
        }
        false
    }

    /// Dispatches `WM_LBUTTONUP` at client pixel `(x, y)`.
    pub fn wm_lbuttonup(&mut self, _x: i32, _y: i32) -> bool {
        let mut handled = false;
        if self.dragging_grid {
            self.dragging_grid = false;
            if !self.zoom_locked_by_keyboard {
                self.zoom_popup_active = false;
            }
            handled = true;
        }
        if self.scrollbar_dragging {
            self.scrollbar_dragging = false;
            handled = true;
        }
        handled
    }

    /// Dispatches `WM_LBUTTONDBLCLK` at client pixel `(x, y)` (double-click grid cell to Select).
    pub fn wm_lbuttondblclk(&mut self, x: i32, y: i32) -> bool {
        if self.font_warning_dialog.is_some() || self.font_dropdown_open {
            return false;
        }
        if let Some(idx) = self.hit_test_grid(x, y) {
            self.selected_index = idx;
            self.zoom_popup_active = false;
            self.zoom_locked_by_keyboard = false;
            self.update_status_text();
            return self.wm_command(IDC_SELECT, BN_CLICKED);
        }
        false
    }

    /// Dispatches `WM_MOUSEWHEEL` (`delta > 0` scrolls up, `delta < 0` scrolls down).
    pub fn wm_mousewheel(&mut self, delta: i32) -> bool {
        if self.font_dropdown_open {
            let max_scroll = SYSTEM_FONTS
                .len()
                .saturating_sub(FONT_DROPDOWN_VISIBLE_ITEMS);
            if delta > 0 {
                self.font_dropdown_scroll = self.font_dropdown_scroll.saturating_sub(1);
            } else if delta < 0 {
                self.font_dropdown_scroll = (self.font_dropdown_scroll + 1).min(max_scroll);
            }
            return true;
        }
        if self.chars.is_empty() || delta == 0 {
            return false;
        }
        let steps = (delta.abs() / 120).max(1) as usize * 3;
        let max_row = self.max_scroll_row();
        if delta > 0 {
            self.scroll_row = self.scroll_row.saturating_sub(steps);
        } else {
            self.scroll_row = (self.scroll_row + steps).min(max_row);
        }
        let col = self.selected_index % GRID_COLS;
        self.selected_index = (self.scroll_row * GRID_COLS + col).min(self.chars.len() - 1);
        self.update_status_text();
        true
    }

    /// Dispatches `WM_KEYDOWN` for grid navigation, Space zoom toggle, Enter select, Esc dismiss, and Ctrl+C copy.
    pub fn wm_keydown(&mut self, vk: u16, ctrl: bool) -> bool {
        if self.font_warning_dialog.is_some() {
            return match vk {
                VK_RETURN => {
                    self.font_warning_command(IDOK);
                    true
                }
                VK_ESCAPE => {
                    self.font_warning_command(IDCANCEL);
                    true
                }
                _ => false,
            };
        }

        if self.font_dropdown_open {
            let cur = self.font_dropdown_hover.unwrap_or(0);
            match vk {
                VK_UP => {
                    let next = cur.saturating_sub(1);
                    self.font_dropdown_hover = Some(next);
                    if next < self.font_dropdown_scroll {
                        self.font_dropdown_scroll = next;
                    }
                    return true;
                }
                VK_DOWN => {
                    let next = (cur + 1).min(SYSTEM_FONTS.len().saturating_sub(1));
                    self.font_dropdown_hover = Some(next);
                    if next >= self.font_dropdown_scroll + FONT_DROPDOWN_VISIBLE_ITEMS {
                        self.font_dropdown_scroll = next + 1 - FONT_DROPDOWN_VISIBLE_ITEMS;
                    }
                    return true;
                }
                VK_RETURN => return self.select_font_by_index(cur),
                VK_ESCAPE => {
                    self.close_font_dropdown();
                    return true;
                }
                _ => {}
            }
        }

        if ctrl && vk == VK_C {
            if self.characters_to_copy().is_empty() {
                if let Some(ch) = self.selected_char() {
                    let s = ch.to_string();
                    self.clipboard_rtf = build_rtf_payload(&s, &self.font_name);
                    self.clipboard = s.clone();
                    self.pending_actions.push(CharmapAction::CopyToClipboard(s));
                    return true;
                }
                return false;
            }
            return self.wm_command(IDC_COPY, BN_CLICKED);
        }

        match vk {
            VK_HOME => self.wm_accel(IDM_GRID_HOME),
            VK_END => self.wm_accel(IDM_GRID_END),
            VK_LEFT => self.wm_accel(IDM_GRID_LEFT),
            VK_RIGHT => self.wm_accel(IDM_GRID_RIGHT),
            VK_UP => self.wm_accel(IDM_GRID_UP),
            VK_DOWN => self.wm_accel(IDM_GRID_DOWN),
            VK_PRIOR => self.wm_accel(IDM_GRID_PAGEUP),
            VK_NEXT => self.wm_accel(IDM_GRID_PAGEDOWN),
            VK_SPACE => {
                if !self.chars.is_empty() {
                    let next = !self.zoom_popup_active;
                    self.zoom_popup_active = next;
                    self.zoom_locked_by_keyboard = next;
                    true
                } else {
                    false
                }
            }
            VK_RETURN => self.wm_command(IDC_SELECT, BN_CLICKED),
            VK_ESCAPE => {
                if self.zoom_popup_active {
                    self.dismiss_zoom();
                    true
                } else {
                    false
                }
            }
            _ => false,
        }
    }

    fn max_scroll_row(&self) -> usize {
        let total_rows = self.chars.len().div_ceil(GRID_COLS);
        total_rows.saturating_sub(GRID_VISIBLE_ROWS).max(
            (self.chars.len().saturating_sub(1)) / GRID_COLS,
        )
    }

    fn scrollbar_thumb_span(&self) -> (i32, i32) {
        let (_, sy, _, sh) = self.scrollbar_rect();
        let track_top = sy + SCROLLBAR_ARROW_H;
        let track_h = (sh - SCROLLBAR_ARROW_H * 2).max(1);
        let total_rows = self.chars.len().div_ceil(GRID_COLS).max(1);
        let thumb_h = ((track_h as usize * GRID_VISIBLE_ROWS) / total_rows)
            .clamp(16, track_h as usize) as i32;
        let max_row = self.max_scroll_row();
        let travel = (track_h - thumb_h).max(0);
        let thumb_y = if max_row == 0 {
            track_top
        } else {
            track_top + ((self.scroll_row.min(max_row) * travel as usize) / max_row) as i32
        };
        (thumb_y, thumb_h)
    }

    /// Dispatches `WM_COMMAND` matching `DialogFunc` (`0x100595E`..`0x1006316`).
    pub fn wm_command(&mut self, control_id: u32, notify_code: u16) -> bool {
        match control_id {
            // 100 ('d'): Help button -> sub_1002449(hWnd, 1) -> charmap.chm
            IDC_HELP => {
                self.pending_actions
                    .push(CharmapAction::OpenHelp("charmap.chm"));
                true
            }
            // 101 ('e'): Close / Exit -> DestroyWindow
            IDC_CLOSE => {
                self.wm_close();
                true
            }
            // 102 ('f'): Copy button -> sub_10025BD
            IDC_COPY => {
                self.copy_edit_to_clipboard();
                true
            }
            // 103 ('g'): Select button -> append current grid char to IDC_STRING, copy (0x1005C9F)
            IDC_SELECT => {
                if let Some(ch) = self.selected_char() {
                    let mut text = self
                        .dialog_tree
                        .get_dlg_item_text(IDC_STRING)
                        .unwrap_or("")
                        .to_string();
                    text.push(ch);
                    self.dialog_tree.set_dlg_item_text(IDC_STRING, text);
                    self.set_control_enabled(IDC_COPY, true);
                    self.copy_edit_to_clipboard();
                }
                true
            }
            // 104 ('h'): RICHEDIT20W Characters to copy -> EN_CHANGE enables/disables Copy (0x1005C56)
            IDC_STRING => {
                if notify_code != EN_CHANGE {
                    return false;
                }
                let has_text = !self
                    .dialog_tree
                    .get_dlg_item_text(IDC_STRING)
                    .unwrap_or("")
                    .is_empty();
                self.set_control_enabled(IDC_COPY, has_text);
                true
            }
            // 105 ('i'): Font combobox -> CBN_SELCHANGE (0x10059C6..0x1005C4B)
            IDC_FONT => {
                if notify_code != CBN_SELCHANGE {
                    return false;
                }
                self.selected_subrange = None;
                if self.is_symbol_font {
                    if self.code_page != 1200 {
                        self.code_page = 1200;
                        self.dialog_tree.set_dlg_item_text(
                            IDC_CHARSET,
                            load_string(IDS_UNICODE).unwrap_or("Unicode"),
                        );
                    }
                    self.set_control_enabled(IDC_CHARSET, false);
                    self.set_control_enabled(IDC_GOTOUNICODE, false);
                    self.set_control_enabled(IDC_SEARCH_EDIT, false);
                    self.set_control_enabled(IDC_GROUPBY, false);
                } else {
                    self.set_control_enabled(IDC_CHARSET, true);
                    self.set_control_enabled(IDC_SEARCH_EDIT, true);
                    self.set_control_enabled(IDC_GROUPBY, true);
                    let goto_ok = self.code_page == 1200 && self.group_by_index == 0;
                    self.set_control_enabled(IDC_GOTOUNICODE, goto_ok);
                }
                self.rebuild_chars();
                self.pending_actions.push(CharmapAction::FontChanged {
                    face_name: self.font_name.clone(),
                    is_symbol: self.is_symbol_font,
                });
                self.update_status_text();
                true
            }
            // 119 ('w'): Advanced view checkbox -> sub_10030FF (0x1005D2E)
            IDC_ADVANCED => {
                if notify_code != BN_CLICKED {
                    return false;
                }
                self.advanced_view = !self.advanced_view;
                self.set_control_checked(IDC_ADVANCED, self.advanced_view);
                self.group_by_index = 0;
                self.selected_subrange = None;
                self.dialog_tree
                    .set_dlg_item_text(IDC_GROUPBY, load_string(IDS_ALL).unwrap_or("All"));
                if self.advanced_view {
                    self.search_active = false;
                    self.search_reset_pending = false;
                    self.dialog_tree.set_dlg_item_text(IDC_SEARCH_EDIT, "");
                    self.dialog_tree.set_dlg_item_text(
                        IDC_SEARCH,
                        load_string(IDS_SEARCH).unwrap_or("Sea&rch"),
                    );
                    self.set_control_enabled(IDC_SEARCH, false);
                    self.update_goto_unicode_state(false);
                } else if self.code_page != 1200 {
                    self.code_page = 1200;
                    self.dialog_tree.set_dlg_item_text(
                        IDC_CHARSET,
                        load_string(IDS_UNICODE).unwrap_or("Unicode"),
                    );
                    self.search_active = true;
                }
                self.apply_advanced_layout();
                if self.search_active || self.search_reset_pending {
                    self.search_active = false;
                    self.search_reset_pending = false;
                    self.rebuild_chars();
                }
                self.update_status_text();
                true
            }
            // 130 (0x82): Character set combobox -> CBN_SELCHANGE (0x100625A)
            IDC_CHARSET => {
                if notify_code != CBN_SELCHANGE {
                    return false;
                }
                self.selected_subrange = None;
                self.rebuild_chars();
                self.update_goto_unicode_state(false);
                self.pending_actions
                    .push(CharmapAction::CharsetChanged(self.code_page));
                self.update_status_text();
                true
            }
            // 132 (0x84): Search for edit box -> EN_CHANGE (0x100610D..0x100624E)
            IDC_SEARCH_EDIT => {
                if self.search_active {
                    self.search_reset_pending = true;
                }
                let query = self
                    .dialog_tree
                    .get_dlg_item_text(IDC_SEARCH_EDIT)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !query.is_empty() && !self.search_active {
                    self.dialog_tree.set_dlg_item_text(
                        IDC_SEARCH,
                        load_string(IDS_SEARCH).unwrap_or("Sea&rch"),
                    );
                    self.set_control_enabled(IDC_SEARCH, true);
                    self.update_goto_unicode_state(true);
                    return true;
                }
                if self.search_reset_pending {
                    self.dialog_tree.set_dlg_item_text(
                        IDC_SEARCH,
                        load_string(IDS_RESET).unwrap_or("&Reset"),
                    );
                    self.set_control_enabled(IDC_SEARCH, true);
                    self.search_reset_pending = false;
                    self.search_active = true;
                    return true;
                }
                self.dialog_tree.set_dlg_item_text(
                    IDC_SEARCH,
                    load_string(IDS_SEARCH).unwrap_or("Sea&rch"),
                );
                self.set_control_enabled(IDC_SEARCH, false);
                self.search_active = false;
                self.update_goto_unicode_state(false);
                true
            }
            // 133 (0x85): Search / Reset button (0x1005E6D..0x10060FF)
            IDC_SEARCH => {
                if !self.search_active {
                    let query = self
                        .dialog_tree
                        .get_dlg_item_text(IDC_SEARCH_EDIT)
                        .unwrap_or("")
                        .to_string();
                    let tokens = tokenize_search_query(&query);
                    let base = build_chars_for_font_and_codepage(
                        &self.font_name,
                        self.is_symbol_font,
                        self.code_page,
                    );
                    self.chars = base
                        .into_iter()
                        .filter(|&ch| matches_search_tokens(ch, &tokens))
                        .collect();
                    self.selected_index = 0;
                    self.scroll_row = 0;
                    self.zoom_popup_active = false;
                    self.zoom_locked_by_keyboard = false;
                    self.search_active = true;
                    self.search_reset_pending = true;
                    self.dialog_tree.set_dlg_item_text(
                        IDC_SEARCH,
                        load_string(IDS_RESET).unwrap_or("&Reset"),
                    );
                    self.set_control_enabled(IDC_SEARCH, true);
                    self.update_status_text();
                } else {
                    self.search_active = false;
                    self.search_reset_pending = false;
                    self.dialog_tree.set_dlg_item_text(IDC_SEARCH_EDIT, "");
                    self.dialog_tree.set_dlg_item_text(
                        IDC_SEARCH,
                        load_string(IDS_SEARCH).unwrap_or("Sea&rch"),
                    );
                    self.set_control_enabled(IDC_SEARCH, false);
                    self.wm_command(IDC_CHARSET, CBN_SELCHANGE);
                }
                true
            }
            // 202 (0xCA): Group by combobox -> CBN_SELCHANGE (0x1005DC0..0x1005E50)
            IDC_GROUPBY => {
                if notify_code != CBN_SELCHANGE {
                    return false;
                }
                self.search_active = false;
                self.search_reset_pending = false;
                self.dialog_tree.set_dlg_item_text(IDC_SEARCH_EDIT, "");
                self.dialog_tree.set_dlg_item_text(
                    IDC_SEARCH,
                    load_string(IDS_SEARCH).unwrap_or("Sea&rch"),
                );
                self.set_control_enabled(IDC_SEARCH, false);
                if self.group_by_index == 0 {
                    self.selected_subrange = None;
                }
                self.rebuild_chars();
                self.update_goto_unicode_state(false);
                self.pending_actions
                    .push(CharmapAction::GroupByChanged(self.group_by_index));
                self.update_status_text();
                true
            }
            // 701: Go to Unicode edit box -> EN_CHANGE when len == 4 (0x1005D79, sub_1003D92, sub_1003C3E)
            IDC_GOTOUNICODE => {
                if notify_code != EN_CHANGE {
                    return false;
                }
                let text = self
                    .dialog_tree
                    .get_dlg_item_text(IDC_GOTOUNICODE)
                    .unwrap_or("")
                    .to_string();
                if text.len() != 4 {
                    return true;
                }
                let parsed = u32::from_str_radix(&text, 16).unwrap_or(0x0021);
                let target = if !(0x0021..=0xFFFD).contains(&parsed) {
                    0x0021u16
                } else {
                    parsed as u16
                };
                if self.unicode_min != target || self.unicode_max != 0xFFFD {
                    self.unicode_min = target;
                    self.unicode_max = 0xFFFD;
                    let end = target.saturating_add(0x00DF).min(0xFFFD);
                    self.chars = build_default_charset(target, end);
                    self.selected_index = 0;
                    self.scroll_row = 0;
                    self.zoom_popup_active = false;
                    self.zoom_locked_by_keyboard = false;
                    self.dialog_tree.set_dlg_item_text(
                        IDC_SEARCH,
                        load_string(IDS_RESET).unwrap_or("&Reset"),
                    );
                    self.set_control_enabled(IDC_SEARCH, true);
                    self.search_reset_pending = false;
                    self.search_active = true;
                    let formatted = format!("{:04X}", target);
                    self.dialog_tree
                        .set_dlg_item_text(IDC_GOTOUNICODE, formatted);
                    self.update_status_text();
                }
                true
            }
            _ => false,
        }
    }

    /// Dispatches `RT_ACCELERATOR` ("UCE") commands `121..=128` for grid keyboard navigation.
    pub fn wm_accel(&mut self, cmd: u16) -> bool {
        if self.chars.is_empty() {
            return false;
        }
        let last = self.chars.len() - 1;
        match cmd {
            IDM_GRID_HOME => self.selected_index = 0,
            IDM_GRID_END => self.selected_index = last,
            IDM_GRID_LEFT => self.selected_index = self.selected_index.saturating_sub(1),
            IDM_GRID_RIGHT => self.selected_index = (self.selected_index + 1).min(last),
            IDM_GRID_UP => self.selected_index = self.selected_index.saturating_sub(GRID_COLS),
            IDM_GRID_DOWN => self.selected_index = (self.selected_index + GRID_COLS).min(last),
            IDM_GRID_PAGEUP => {
                self.selected_index = self
                    .selected_index
                    .saturating_sub(GRID_COLS * GRID_VISIBLE_ROWS);
            }
            IDM_GRID_PAGEDOWN => {
                self.selected_index =
                    (self.selected_index + GRID_COLS * GRID_VISIBLE_ROWS).min(last);
            }
            _ => return false,
        }
        self.ensure_selection_visible();
        self.update_status_text();
        true
    }

    /// Dispatches `WM_VSCROLL` matching `sub_1005408`.
    pub fn wm_vscroll(&mut self, scroll_code: u16, thumb_pos: u16) -> bool {
        if self.chars.is_empty() {
            return false;
        }
        let max_row = (self.chars.len().saturating_sub(1)) / GRID_COLS;
        match scroll_code {
            SB_LINEUP => self.scroll_row = self.scroll_row.saturating_sub(1),
            SB_LINEDOWN => self.scroll_row = (self.scroll_row + 1).min(max_row),
            SB_PAGEUP => self.scroll_row = self.scroll_row.saturating_sub(GRID_VISIBLE_ROWS),
            SB_PAGEDOWN => self.scroll_row = (self.scroll_row + GRID_VISIBLE_ROWS).min(max_row),
            SB_THUMBPOSITION | SB_THUMBTRACK => self.scroll_row = (thumb_pos as usize).min(max_row),
            _ => return false,
        }
        let col = self.selected_index % GRID_COLS;
        self.selected_index = (self.scroll_row * GRID_COLS + col).min(self.chars.len() - 1);
        self.update_status_text();
        true
    }

    /// Dispatches `WM_SYSCOMMAND` (`0x100596E`).
    pub fn wm_syscommand(&mut self, cmd: u32) -> bool {
        if (cmd & 0xFFF0) == SC_CLOSE {
            self.wm_close();
            return true;
        }
        false
    }

    /// Dispatches `WM_CLOSE` (`0x1005627`) and `WM_DESTROY` (`0x10057AB`).
    pub fn wm_close(&mut self) {
        self.closed = true;
        self.pending_actions.push(CharmapAction::DestroyWindow);
        self.pending_actions.push(CharmapAction::CloseHelp);
        self.pending_actions.push(CharmapAction::PostQuitMessage(0));
    }

    /// Opens Dialog `102` ("Message" font change warning) in exact `DLGTEMPLATE` HWND order.
    pub fn open_font_warning_dialog(&mut self) -> &RecompDialogTree {
        let tree = RecompDialogTree::from_spec(
            &DLG_FONT_WARNING,
            0x0002_0000,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        self.font_warning_dialog = Some(tree);
        self.font_warning_dialog.as_ref().expect("just inserted")
    }

    /// Dispatches `WM_COMMAND` inside Dialog `102` ("Message").
    pub fn font_warning_command(&mut self, control_id: u32) -> Option<u32> {
        let dlg = self.font_warning_dialog.as_mut()?;
        match control_id {
            IDC_DONT_SHOW_AGAIN => {
                if let Some(chk) = dlg
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_DONT_SHOW_AGAIN)
                {
                    chk.checked = !chk.checked;
                }
                None
            }
            IDOK => {
                if let Some(chk) = dlg
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_DONT_SHOW_AGAIN)
                {
                    if chk.checked {
                        self.suppress_font_warning = true;
                    }
                }
                self.font_warning_dialog = None;
                if let Some((face_name, is_symbol)) = self.pending_font_change.take() {
                    self.select_font(&face_name, is_symbol);
                }
                Some(IDOK)
            }
            IDCANCEL => {
                self.font_warning_dialog = None;
                self.pending_font_change = None;
                Some(IDCANCEL)
            }
            _ => None,
        }
    }

    fn copy_edit_to_clipboard(&mut self) {
        let text = self
            .dialog_tree
            .get_dlg_item_text(IDC_STRING)
            .unwrap_or("")
            .to_string();
        self.clipboard_rtf = build_rtf_payload(&text, &self.font_name);
        self.clipboard = text.clone();
        self.pending_actions
            .push(CharmapAction::CopyToClipboard(text));
    }

    /// Renders the live Character Map window to RGBA32, including the 20x10 `CharGridWClass`,
    /// vertical scrollbar, magnified click-zoom popup, open font dropdown, status bar, and
    /// modal font-change warning dialog when active.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = self
            .dialog_tree
            .render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        if width == 0 || height == 0 {
            return buf;
        }
        let mut canvas = CharmapCanvas::new(&mut buf, width as i32, height as i32);

        let c_face = [0xD4, 0xD0, 0xC8, 0xFF];
        let c_white = [0xFF, 0xFF, 0xFF, 0xFF];
        let c_black = [0x00, 0x00, 0x00, 0xFF];
        let c_grid = [0x80, 0x80, 0x80, 0xFF];
        let c_shadow = [0x40, 0x40, 0x40, 0xFF];
        let c_sel_bg = [0x0A, 0x24, 0x6A, 0xFF];
        let c_track = [0xEC, 0xE9, 0xD8, 0xFF];

        // 0. Top Font: label and active Font combobox with right-side dropdown chevron.
        let (gx, gy, gw, gh) = self.grid_rect();
        if let Some(font_lbl) = self
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_FONT_LABEL && c.visible)
        {
            let clear_w = (46 - font_lbl.rect.x).max(font_lbl.rect.w);
            canvas.fill_rect(font_lbl.rect.x, font_lbl.rect.y - 2, clear_w, 20, c_face);
            canvas.draw_text_clipped(font_lbl.rect.x, font_lbl.rect.y + 1, "Font:", clear_w, c_black);
        }
        if let Some(font_cb) = self
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_FONT && c.visible)
        {
            let r = font_cb.rect;
            // Clear the oversized DLGTEMPLATE dropdown bevel above the character grid.
            canvas.fill_rect(r.x, r.y, r.w, (gy - 2 - r.y).max(21), c_face);
            canvas.draw_combobox(r.x, r.y, r.w, 21, &self.font_name, font_cb.enabled);
        }

        // 1. Sunken 20x10 character grid (CharGridWClass).
        canvas.draw_sunken_frame(gx - 2, gy - 2, gw + 4, gh + 4);
        canvas.fill_rect(gx, gy, gw, gh, c_white);

        // Draw cells, gridlines, and crisp glyphs.
        for vis_row in 0..GRID_VISIBLE_ROWS {
            let cy = gy + (vis_row as i32) * GRID_CELL_H;
            canvas.hline(gx, cy, gw, c_grid);
            for col in 0..GRID_COLS {
                let cx = gx + (col as i32) * GRID_CELL_W;
                if vis_row == 0 {
                    canvas.vline(cx, gy, gh, c_grid);
                }
                let idx = (self.scroll_row + vis_row) * GRID_COLS + col;
                let Some(&ch) = self.chars.get(idx) else {
                    continue;
                };
                let is_selected = idx == self.selected_index;
                let cell_x = cx + 1;
                let cell_y = cy + 1;
                let cell_w = GRID_CELL_W - 1;
                let cell_h = GRID_CELL_H - 1;

                if is_selected {
                    canvas.fill_rect(cell_x, cell_y, cell_w, cell_h, c_sel_bg);
                    canvas.draw_dotted_rect(cell_x + 1, cell_y + 1, cell_w - 2, cell_h - 2, c_white);
                }

                let fg = if is_selected { c_white } else { c_black };
                canvas.draw_glyph_scaled(
                    ch,
                    cell_x + (cell_w - 10) / 2,
                    cell_y + (cell_h - 14) / 2,
                    2,
                    fg,
                    self.is_symbol_font,
                );
            }
        }
        canvas.hline(gx, gy + gh - 1, gw, c_grid);
        canvas.vline(gx + gw - 1, gy, gh, c_grid);

        // 2. Vertical scrollbar beside the character grid.
        let (sx, sy, sw, sh) = self.scrollbar_rect();
        canvas.fill_rect(sx, sy, sw, sh, c_track);
        // Up arrow button
        canvas.draw_raised_button(sx, sy, sw, SCROLLBAR_ARROW_H, c_face);
        canvas.draw_triangle_up(sx + sw / 2, sy + 6, c_black);
        // Down arrow button
        canvas.draw_raised_button(sx, sy + sh - SCROLLBAR_ARROW_H, sw, SCROLLBAR_ARROW_H, c_face);
        canvas.draw_triangle_down(sx + sw / 2, sy + sh - 10, c_black);
        // Thumb
        let (thumb_y, thumb_h) = self.scrollbar_thumb_span();
        canvas.draw_raised_button(sx, thumb_y, sw, thumb_h, c_face);

        // 2b. Bottom control rows: "Characters to copy:" + edit + Select/Copy, and "Advanced view" checkbox.
        let (bx, by, bw, bh) = self.status_bar_rect(width, height);
        let grid_bottom = gy + gh + 2;
        if by > grid_bottom + 24 {
            let clear_bottom = 358.min(by);
            if clear_bottom > grid_bottom + 1 {
                canvas.fill_rect(
                    0,
                    grid_bottom + 1,
                    width as i32,
                    clear_bottom - (grid_bottom + 1),
                    c_face,
                );
            }

            let avail = by - grid_bottom;
            let (row1_y, row1_h, row2_y) = if avail >= 43 {
                (grid_bottom + 3, 21, grid_bottom + 3 + 21 + 3)
            } else {
                let r1_y = grid_bottom + 2;
                let r1_h = 19;
                let r2_y = (by - 15).max(r1_y + r1_h + 2);
                (r1_y, r1_h, r2_y)
            };

            let select_rect = self
                .dialog_tree
                .children
                .iter()
                .find(|c| c.control_id == IDC_SELECT)
                .map(|c| c.rect);
            let copy_rect = self
                .dialog_tree
                .children
                .iter()
                .find(|c| c.control_id == IDC_COPY)
                .map(|c| c.rect);
            let (select_x, select_w) = select_rect.map(|r| (r.x, r.w)).unwrap_or((275, 75));
            let (copy_x, copy_w) = copy_rect.map(|r| (r.x, r.w)).unwrap_or((356, 75));

            let label_x = GRID_X;
            let label_text = "Characters to copy:";
            let label_w = canvas.measure_text(label_text);
            let edit_x = (label_x + label_w + 6).clamp(114, 150);
            let edit_w = (select_x - 6 - edit_x).max(60);
            let text_y = row1_y + (row1_h - 11) / 2;

            canvas.draw_text_clipped(label_x, text_y, label_text, (edit_x - label_x - 4).max(0), c_black);

            canvas.draw_sunken_frame(edit_x, row1_y, edit_w, row1_h);
            canvas.fill_rect(edit_x + 2, row1_y + 2, edit_w - 4, row1_h - 4, c_white);
            let copy_str = self.characters_to_copy();
            if !copy_str.is_empty() {
                canvas.draw_unicode_text_clipped(
                    edit_x + 5,
                    text_y,
                    copy_str,
                    (edit_w - 10).max(0),
                    c_black,
                    self.is_symbol_font,
                );
            }

            // Select button
            canvas.draw_raised_button(select_x, row1_y, select_w, row1_h, c_face);
            let sel_tw = canvas.measure_text("Select");
            let sel_tx = select_x + ((select_w - sel_tw) / 2).max(2);
            canvas.draw_text_clipped(sel_tx, text_y, "Select", (select_w - 4).max(0), c_black);

            // Copy button
            canvas.draw_raised_button(copy_x, row1_y, copy_w, row1_h, c_face);
            let copy_tw = canvas.measure_text("Copy");
            let copy_tx = copy_x + ((copy_w - copy_tw) / 2).max(2);
            let copy_fg = if self.is_control_enabled(IDC_COPY) {
                c_black
            } else {
                c_grid
            };
            canvas.draw_text_clipped(copy_tx, text_y, "Copy", (copy_w - 4).max(0), copy_fg);

            // Advanced view checkbox
            if row2_y + 13 <= by {
                canvas.draw_checkbox(GRID_X, row2_y, "Advanced view", self.advanced_view, true);
            }

            // Advanced view comboboxes (Character set, Group by) when expanded.
            if self.advanced_view {
                for &cb_id in &[IDC_CHARSET, IDC_GROUPBY] {
                    if let Some(cb) = self
                        .dialog_tree
                        .children
                        .iter()
                        .find(|c| c.control_id == cb_id && c.visible)
                    {
                        if cb.rect.y + 21 <= by {
                            canvas.draw_combobox(
                                cb.rect.x,
                                cb.rect.y,
                                cb.rect.w,
                                21,
                                &cb.text,
                                cb.enabled,
                            );
                        }
                    }
                }
            }
        }

        // 3. Magnified click-zoom popup centered over the active cell.
        if let Some((zx, zy, zw, zh)) = self.zoom_popup_rect() {
            if let Some(ch) = self.selected_char() {
                // Drop shadow
                canvas.fill_rect(zx + 2, zy + 2, zw, zh, c_shadow);
                // Crisp white popup box with 1px black frame
                canvas.fill_rect(zx, zy, zw, zh, c_white);
                canvas.stroke_rect(zx, zy, zw, zh, c_black);
                // Large 4x scaled glyph (20x28 px) centered inside popup
                canvas.draw_glyph_scaled(
                    ch,
                    zx + (zw - 20) / 2,
                    zy + (zh - 28) / 2,
                    4,
                    c_black,
                    self.is_symbol_font,
                );
            }
        }

        // 4. Open font combobox dropdown overlay.
        if self.font_dropdown_open {
            let (dx, dy, dw, dh) = self.font_dropdown_rect();
            canvas.fill_rect(dx + 2, dy + 2, dw, dh, c_shadow);
            canvas.fill_rect(dx, dy, dw, dh, c_white);
            canvas.stroke_rect(dx, dy, dw, dh, c_black);
            let visible = SYSTEM_FONTS.len().min(FONT_DROPDOWN_VISIBLE_ITEMS);
            for row in 0..visible {
                let idx = self.font_dropdown_scroll + row;
                let Some(entry) = SYSTEM_FONTS.get(idx) else {
                    break;
                };
                let iy = dy + 1 + (row as i32) * FONT_DROPDOWN_ITEM_H;
                let is_hi = self.font_dropdown_hover == Some(idx)
                    || (self.font_dropdown_hover.is_none()
                        && entry.face_name.eq_ignore_ascii_case(&self.font_name));
                if is_hi {
                    canvas.fill_rect(dx + 1, iy, dw - 2, FONT_DROPDOWN_ITEM_H, c_sel_bg);
                }
                let fg = if is_hi { c_white } else { c_black };
                if entry.is_truetype {
                    let tt_col = if is_hi { c_white } else { [0x00, 0x40, 0x80, 0xFF] };
                    canvas.draw_text(dx + 4, iy + 4, "TT", tt_col);
                }
                canvas.draw_text(dx + 22, iy + 4, entry.face_name, fg);
            }
        }

        // 5. Bottom Win32 status bar (left: U+XXXX name, right: Keystroke: Alt+0NNN).
        if by > 0 {
            canvas.fill_rect(bx, by, bw, bh, c_face);
            canvas.hline(bx, by, bw, c_white);
            let right_w = 148.min(bw / 2);
            let left_w = (bw - right_w - 6).max(16);
            canvas.draw_sunken_frame(bx + 2, by + 2, left_w, bh - 4);
            canvas.draw_text_clipped(bx + 6, by + 6, &self.status_text, left_w - 8, c_black);
            if right_w > 24 {
                let rx = bx + left_w + 4;
                canvas.draw_sunken_frame(rx, by + 2, right_w, bh - 4);
                canvas.draw_text_clipped(rx + 4, by + 6, &self.keystroke_text, right_w - 8, c_black);
            }
        }

        // 6. Modal font-change warning dialog overlay (Dialog 102 "Message").
        if let Some(dlg) = &self.font_warning_dialog {
            let dw = 360.min(width as i32 - 8).max(40);
            let dh = 132.min(height as i32 - 8).max(40);
            let dx = ((width as i32) - dw) / 2;
            let dy = ((height as i32) - dh) / 2;
            canvas.fill_rect(dx + 3, dy + 3, dw, dh, c_shadow);
            canvas.draw_raised_button(dx, dy, dw, dh, c_face);
            canvas.fill_rect(dx + 3, dy + 3, dw - 6, 18, c_sel_bg);
            canvas.draw_text(dx + 8, dy + 8, &dlg.title, c_white);
            let sub = dlg.render_rgba32((dw - 6) as u32, (dh - 24) as u32, c_face);
            canvas.blit_rgba32(dx + 3, dy + 21, dw - 6, dh - 24, &sub);
        }

        buf
    }
}

fn build_default_charset(start: u16, end: u16) -> Vec<char> {
    let mut out = Vec::new();
    for cp in start..=end {
        if (0x007F..=0x009F).contains(&cp) {
            continue;
        }
        if let Some(ch) = char::from_u32(cp as u32) {
            out.push(ch);
        }
    }
    out
}

fn build_chars_from_ranges(ranges: &[(u16, u16)]) -> Vec<char> {
    let mut out = Vec::new();
    for &(start, end) in ranges {
        for cp in start..=end {
            if (0x007F..=0x009F).contains(&cp) {
                continue;
            }
            if let Some(ch) = char::from_u32(cp as u32) {
                if !out.contains(&ch) {
                    out.push(ch);
                }
            }
        }
    }
    out
}

fn build_chars_for_font_and_codepage(face_name: &str, is_symbol: bool, code_page: u32) -> Vec<char> {
    if is_symbol {
        if face_name.eq_ignore_ascii_case("Marlett") {
            return build_default_charset(0x0021, 0x007E);
        }
        return build_default_charset(0x0021, 0x00FF);
    }
    match code_page {
        1200 => {
            if let Some(entry) = SYSTEM_FONTS
                .iter()
                .find(|f| f.face_name.eq_ignore_ascii_case(face_name))
            {
                build_chars_from_ranges(entry.unicode_ranges)
            } else {
                build_default_charset(0x0021, 0x00FF)
            }
        }
        1252 => {
            let mut out = build_default_charset(0x0021, 0x007E);
            for ch in [
                '\u{20AC}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}',
                '\u{2021}', '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}',
                '\u{017D}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}',
                '\u{2013}', '\u{2014}', '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}',
                '\u{0153}', '\u{017E}', '\u{0178}',
            ] {
                out.push(ch);
            }
            out.extend(build_default_charset(0x00A0, 0x00FF));
            out
        }
        1251 => build_chars_from_ranges(&[(0x0021, 0x007E), (0x0410, 0x044F)]),
        1253 => build_chars_from_ranges(&[(0x0021, 0x007E), (0x0391, 0x03A9), (0x03B1, 0x03C9)]),
        437 => build_chars_from_ranges(&[(0x0021, 0x007E), (0x2500, 0x251C), (0x2580, 0x2593)]),
        _ => build_default_charset(0x0021, 0x00FF),
    }
}

fn build_rtf_payload(text: &str, font_name: &str) -> String {
    let mut rtf = format!(
        "{{\\rtf1\\ansi\\deff0{{\\fonttbl{{\\f0 {};}}}}\\f0\\fs24 ",
        font_name
    );
    for ch in text.chars() {
        match ch {
            '\\' => rtf.push_str("\\\\"),
            '{' => rtf.push_str("\\{"),
            '}' => rtf.push_str("\\}"),
            c if (c as u32) < 0x80 => rtf.push(c),
            c => {
                let code = c as u32;
                let signed = if code <= 0x7FFF {
                    code as i32
                } else {
                    (code as i32) - 0x10000
                };
                rtf.push_str(&format!("\\u{}?", signed));
            }
        }
    }
    rtf.push('}');
    rtf
}

fn win1252_keystroke_code(ch: char) -> Option<u16> {
    let cp = ch as u32;
    if (0x00A0..=0x00FF).contains(&cp) {
        return Some(cp as u16);
    }
    match ch {
        '\u{20AC}' => Some(128),
        '\u{201A}' => Some(130),
        '\u{0192}' => Some(131),
        '\u{201E}' => Some(132),
        '\u{2026}' => Some(133),
        '\u{2020}' => Some(134),
        '\u{2021}' => Some(135),
        '\u{02C6}' => Some(136),
        '\u{2030}' => Some(137),
        '\u{0160}' => Some(138),
        '\u{2039}' => Some(139),
        '\u{0152}' => Some(140),
        '\u{017D}' => Some(142),
        '\u{2018}' => Some(145),
        '\u{2019}' => Some(146),
        '\u{201C}' => Some(147),
        '\u{201D}' => Some(148),
        '\u{2022}' => Some(149),
        '\u{2013}' => Some(150),
        '\u{2014}' => Some(151),
        '\u{02DC}' => Some(152),
        '\u{2122}' => Some(153),
        '\u{0161}' => Some(154),
        '\u{203A}' => Some(155),
        '\u{0153}' => Some(156),
        '\u{017E}' => Some(158),
        '\u{0178}' => Some(159),
        _ => None,
    }
}

fn matches_search_tokens(ch: char, tokens: &[String]) -> bool {
    if tokens.is_empty() {
        return true;
    }
    let name = unicode_char_name(ch).to_ascii_uppercase();
    let hex4 = format!("{:04X}", ch as u32);
    let u_hex4 = format!("U+{:04X}", ch as u32);
    tokens.iter().all(|tok| {
        let t = tok.as_str();
        name.contains(t) || hex4 == t || u_hex4 == t
    })
}

/// Tokenizes the `Search for` query matching `0x1005F1A`..`0x1005FA4` (quoted phrases + words, uppercased).
fn tokenize_search_query(query: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = query.chars().collect();
    let mut i = 0;
    while i < chars.len() && tokens.len() < 7 {
        while i < chars.len() && chars[i] == ' ' {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }
        let mut tok = String::new();
        if chars[i] == '"' {
            i += 1;
            while i < chars.len() && chars[i] != '"' {
                tok.push(chars[i].to_ascii_uppercase());
                i += 1;
            }
            if i < chars.len() && chars[i] == '"' {
                i += 1;
            }
        } else {
            while i < chars.len() && chars[i] != ' ' {
                tok.push(chars[i].to_ascii_uppercase());
                i += 1;
            }
        }
        if !tok.is_empty() {
            tokens.push(tok);
        }
    }
    tokens
}

/// Public lookup for the Unicode character name used by Character Map (`GetUName.dll!GetUName`).
pub fn lookup_unicode_name(ch: char) -> String {
    unicode_char_name(ch)
}

/// Comprehensive Unicode character name table standing in for `GetUName.dll!GetUName`.
fn unicode_char_name(ch: char) -> String {
    match ch {
        '!' => "EXCLAMATION MARK".to_string(),
        '"' => "QUOTATION MARK".to_string(),
        '#' => "NUMBER SIGN".to_string(),
        '$' => "DOLLAR SIGN".to_string(),
        '%' => "PERCENT SIGN".to_string(),
        '&' => "AMPERSAND".to_string(),
        '\'' => "APOSTROPHE".to_string(),
        '(' => "LEFT PARENTHESIS".to_string(),
        ')' => "RIGHT PARENTHESIS".to_string(),
        '*' => "ASTERISK".to_string(),
        '+' => "PLUS SIGN".to_string(),
        ',' => "COMMA".to_string(),
        '-' => "HYPHEN-MINUS".to_string(),
        '.' => "FULL STOP".to_string(),
        '/' => "SOLIDUS".to_string(),
        '0'..='9' => format!("DIGIT {}", ch),
        ':' => "COLON".to_string(),
        ';' => "SEMICOLON".to_string(),
        '<' => "LESS-THAN SIGN".to_string(),
        '=' => "EQUALS SIGN".to_string(),
        '>' => "GREATER-THAN SIGN".to_string(),
        '?' => "QUESTION MARK".to_string(),
        '@' => "COMMERCIAL AT".to_string(),
        'A'..='Z' => format!("LATIN CAPITAL LETTER {}", ch),
        '[' => "LEFT SQUARE BRACKET".to_string(),
        '\\' => "REVERSE SOLIDUS".to_string(),
        ']' => "RIGHT SQUARE BRACKET".to_string(),
        '^' => "CIRCUMFLEX ACCENT".to_string(),
        '_' => "LOW LINE".to_string(),
        '`' => "GRAVE ACCENT".to_string(),
        'a'..='z' => format!("LATIN SMALL LETTER {}", ch.to_ascii_uppercase()),
        '{' => "LEFT CURLY BRACKET".to_string(),
        '|' => "VERTICAL LINE".to_string(),
        '}' => "RIGHT CURLY BRACKET".to_string(),
        '~' => "TILDE".to_string(),
        // Latin-1 Supplement
        '\u{00A0}' => "NO-BREAK SPACE".to_string(),
        '\u{00A1}' => "INVERTED EXCLAMATION MARK".to_string(),
        '\u{00A2}' => "CENT SIGN".to_string(),
        '\u{00A3}' => "POUND SIGN".to_string(),
        '\u{00A4}' => "CURRENCY SIGN".to_string(),
        '\u{00A5}' => "YEN SIGN".to_string(),
        '\u{00A6}' => "BROKEN BAR".to_string(),
        '\u{00A7}' => "SECTION SIGN".to_string(),
        '\u{00A8}' => "DIAERESIS".to_string(),
        '\u{00A9}' => "COPYRIGHT SIGN".to_string(),
        '\u{00AA}' => "FEMININE ORDINAL INDICATOR".to_string(),
        '\u{00AB}' => "LEFT-POINTING DOUBLE ANGLE QUOTATION MARK".to_string(),
        '\u{00AC}' => "NOT SIGN".to_string(),
        '\u{00AD}' => "SOFT HYPHEN".to_string(),
        '\u{00AE}' => "REGISTERED SIGN".to_string(),
        '\u{00AF}' => "MACRON".to_string(),
        '\u{00B0}' => "DEGREE SIGN".to_string(),
        '\u{00B1}' => "PLUS-MINUS SIGN".to_string(),
        '\u{00B2}' => "SUPERSCRIPT TWO".to_string(),
        '\u{00B3}' => "SUPERSCRIPT THREE".to_string(),
        '\u{00B4}' => "ACUTE ACCENT".to_string(),
        '\u{00B5}' => "MICRO SIGN".to_string(),
        '\u{00B6}' => "PILCROW SIGN".to_string(),
        '\u{00B7}' => "MIDDLE DOT".to_string(),
        '\u{00B8}' => "CEDILLA".to_string(),
        '\u{00B9}' => "SUPERSCRIPT ONE".to_string(),
        '\u{00BA}' => "MASCULINE ORDINAL INDICATOR".to_string(),
        '\u{00BB}' => "RIGHT-POINTING DOUBLE ANGLE QUOTATION MARK".to_string(),
        '\u{00BC}' => "VULGAR FRACTION ONE QUARTER".to_string(),
        '\u{00BD}' => "VULGAR FRACTION ONE HALF".to_string(),
        '\u{00BE}' => "VULGAR FRACTION THREE QUARTERS".to_string(),
        '\u{00BF}' => "INVERTED QUESTION MARK".to_string(),
        '\u{00C0}' => "LATIN CAPITAL LETTER A WITH GRAVE".to_string(),
        '\u{00C1}' => "LATIN CAPITAL LETTER A WITH ACUTE".to_string(),
        '\u{00C2}' => "LATIN CAPITAL LETTER A WITH CIRCUMFLEX".to_string(),
        '\u{00C3}' => "LATIN CAPITAL LETTER A WITH TILDE".to_string(),
        '\u{00C4}' => "LATIN CAPITAL LETTER A WITH DIAERESIS".to_string(),
        '\u{00C5}' => "LATIN CAPITAL LETTER A WITH RING ABOVE".to_string(),
        '\u{00C6}' => "LATIN CAPITAL LETTER AE".to_string(),
        '\u{00C7}' => "LATIN CAPITAL LETTER C WITH CEDILLA".to_string(),
        '\u{00C8}' => "LATIN CAPITAL LETTER E WITH GRAVE".to_string(),
        '\u{00C9}' => "LATIN CAPITAL LETTER E WITH ACUTE".to_string(),
        '\u{00CA}' => "LATIN CAPITAL LETTER E WITH CIRCUMFLEX".to_string(),
        '\u{00CB}' => "LATIN CAPITAL LETTER E WITH DIAERESIS".to_string(),
        '\u{00CC}' => "LATIN CAPITAL LETTER I WITH GRAVE".to_string(),
        '\u{00CD}' => "LATIN CAPITAL LETTER I WITH ACUTE".to_string(),
        '\u{00CE}' => "LATIN CAPITAL LETTER I WITH CIRCUMFLEX".to_string(),
        '\u{00CF}' => "LATIN CAPITAL LETTER I WITH DIAERESIS".to_string(),
        '\u{00D0}' => "LATIN CAPITAL LETTER ETH".to_string(),
        '\u{00D1}' => "LATIN CAPITAL LETTER N WITH TILDE".to_string(),
        '\u{00D2}' => "LATIN CAPITAL LETTER O WITH GRAVE".to_string(),
        '\u{00D3}' => "LATIN CAPITAL LETTER O WITH ACUTE".to_string(),
        '\u{00D4}' => "LATIN CAPITAL LETTER O WITH CIRCUMFLEX".to_string(),
        '\u{00D5}' => "LATIN CAPITAL LETTER O WITH TILDE".to_string(),
        '\u{00D6}' => "LATIN CAPITAL LETTER O WITH DIAERESIS".to_string(),
        '\u{00D7}' => "MULTIPLICATION SIGN".to_string(),
        '\u{00D8}' => "LATIN CAPITAL LETTER O WITH STROKE".to_string(),
        '\u{00D9}' => "LATIN CAPITAL LETTER U WITH GRAVE".to_string(),
        '\u{00DA}' => "LATIN CAPITAL LETTER U WITH ACUTE".to_string(),
        '\u{00DB}' => "LATIN CAPITAL LETTER U WITH CIRCUMFLEX".to_string(),
        '\u{00DC}' => "LATIN CAPITAL LETTER U WITH DIAERESIS".to_string(),
        '\u{00DD}' => "LATIN CAPITAL LETTER Y WITH ACUTE".to_string(),
        '\u{00DE}' => "LATIN CAPITAL LETTER THORN".to_string(),
        '\u{00DF}' => "LATIN SMALL LETTER SHARP S".to_string(),
        '\u{00E0}' => "LATIN SMALL LETTER A WITH GRAVE".to_string(),
        '\u{00E1}' => "LATIN SMALL LETTER A WITH ACUTE".to_string(),
        '\u{00E2}' => "LATIN SMALL LETTER A WITH CIRCUMFLEX".to_string(),
        '\u{00E3}' => "LATIN SMALL LETTER A WITH TILDE".to_string(),
        '\u{00E4}' => "LATIN SMALL LETTER A WITH DIAERESIS".to_string(),
        '\u{00E5}' => "LATIN SMALL LETTER A WITH RING ABOVE".to_string(),
        '\u{00E6}' => "LATIN SMALL LETTER AE".to_string(),
        '\u{00E7}' => "LATIN SMALL LETTER C WITH CEDILLA".to_string(),
        '\u{00E8}' => "LATIN SMALL LETTER E WITH GRAVE".to_string(),
        '\u{00E9}' => "LATIN SMALL LETTER E WITH ACUTE".to_string(),
        '\u{00EA}' => "LATIN SMALL LETTER E WITH CIRCUMFLEX".to_string(),
        '\u{00EB}' => "LATIN SMALL LETTER E WITH DIAERESIS".to_string(),
        '\u{00EC}' => "LATIN SMALL LETTER I WITH GRAVE".to_string(),
        '\u{00ED}' => "LATIN SMALL LETTER I WITH ACUTE".to_string(),
        '\u{00EE}' => "LATIN SMALL LETTER I WITH CIRCUMFLEX".to_string(),
        '\u{00EF}' => "LATIN SMALL LETTER I WITH DIAERESIS".to_string(),
        '\u{00F0}' => "LATIN SMALL LETTER ETH".to_string(),
        '\u{00F1}' => "LATIN SMALL LETTER N WITH TILDE".to_string(),
        '\u{00F2}' => "LATIN SMALL LETTER O WITH GRAVE".to_string(),
        '\u{00F3}' => "LATIN SMALL LETTER O WITH ACUTE".to_string(),
        '\u{00F4}' => "LATIN SMALL LETTER O WITH CIRCUMFLEX".to_string(),
        '\u{00F5}' => "LATIN SMALL LETTER O WITH TILDE".to_string(),
        '\u{00F6}' => "LATIN SMALL LETTER O WITH DIAERESIS".to_string(),
        '\u{00F7}' => "DIVISION SIGN".to_string(),
        '\u{00F8}' => "LATIN SMALL LETTER O WITH STROKE".to_string(),
        '\u{00F9}' => "LATIN SMALL LETTER U WITH GRAVE".to_string(),
        '\u{00FA}' => "LATIN SMALL LETTER U WITH ACUTE".to_string(),
        '\u{00FB}' => "LATIN SMALL LETTER U WITH CIRCUMFLEX".to_string(),
        '\u{00FC}' => "LATIN SMALL LETTER U WITH DIAERESIS".to_string(),
        '\u{00FD}' => "LATIN SMALL LETTER Y WITH ACUTE".to_string(),
        '\u{00FE}' => "LATIN SMALL LETTER THORN".to_string(),
        '\u{00FF}' => "LATIN SMALL LETTER Y WITH DIAERESIS".to_string(),
        // Greek
        '\u{0391}' => "GREEK CAPITAL LETTER ALPHA".to_string(),
        '\u{0392}' => "GREEK CAPITAL LETTER BETA".to_string(),
        '\u{0393}' => "GREEK CAPITAL LETTER GAMMA".to_string(),
        '\u{0394}' => "GREEK CAPITAL LETTER DELTA".to_string(),
        '\u{0395}' => "GREEK CAPITAL LETTER EPSILON".to_string(),
        '\u{0396}' => "GREEK CAPITAL LETTER ZETA".to_string(),
        '\u{0397}' => "GREEK CAPITAL LETTER ETA".to_string(),
        '\u{0398}' => "GREEK CAPITAL LETTER THETA".to_string(),
        '\u{0399}' => "GREEK CAPITAL LETTER IOTA".to_string(),
        '\u{039A}' => "GREEK CAPITAL LETTER KAPPA".to_string(),
        '\u{039B}' => "GREEK CAPITAL LETTER LAMDA".to_string(),
        '\u{039C}' => "GREEK CAPITAL LETTER MU".to_string(),
        '\u{039D}' => "GREEK CAPITAL LETTER NU".to_string(),
        '\u{039E}' => "GREEK CAPITAL LETTER XI".to_string(),
        '\u{039F}' => "GREEK CAPITAL LETTER OMICRON".to_string(),
        '\u{03A0}' => "GREEK CAPITAL LETTER PI".to_string(),
        '\u{03A1}' => "GREEK CAPITAL LETTER RHO".to_string(),
        '\u{03A3}' => "GREEK CAPITAL LETTER SIGMA".to_string(),
        '\u{03A4}' => "GREEK CAPITAL LETTER TAU".to_string(),
        '\u{03A5}' => "GREEK CAPITAL LETTER UPSILON".to_string(),
        '\u{03A6}' => "GREEK CAPITAL LETTER PHI".to_string(),
        '\u{03A7}' => "GREEK CAPITAL LETTER CHI".to_string(),
        '\u{03A8}' => "GREEK CAPITAL LETTER PSI".to_string(),
        '\u{03A9}' => "GREEK CAPITAL LETTER OMEGA".to_string(),
        '\u{03B1}' => "GREEK SMALL LETTER ALPHA".to_string(),
        '\u{03B2}' => "GREEK SMALL LETTER BETA".to_string(),
        '\u{03B3}' => "GREEK SMALL LETTER GAMMA".to_string(),
        '\u{03B4}' => "GREEK SMALL LETTER DELTA".to_string(),
        '\u{03B5}' => "GREEK SMALL LETTER EPSILON".to_string(),
        '\u{03B6}' => "GREEK SMALL LETTER ZETA".to_string(),
        '\u{03B7}' => "GREEK SMALL LETTER ETA".to_string(),
        '\u{03B8}' => "GREEK SMALL LETTER THETA".to_string(),
        '\u{03B9}' => "GREEK SMALL LETTER IOTA".to_string(),
        '\u{03BA}' => "GREEK SMALL LETTER KAPPA".to_string(),
        '\u{03BB}' => "GREEK SMALL LETTER LAMDA".to_string(),
        '\u{03BC}' => "GREEK SMALL LETTER MU".to_string(),
        '\u{03BD}' => "GREEK SMALL LETTER NU".to_string(),
        '\u{03BE}' => "GREEK SMALL LETTER XI".to_string(),
        '\u{03BF}' => "GREEK SMALL LETTER OMICRON".to_string(),
        '\u{03C0}' => "GREEK SMALL LETTER PI".to_string(),
        '\u{03C1}' => "GREEK SMALL LETTER RHO".to_string(),
        '\u{03C2}' => "GREEK SMALL LETTER FINAL SIGMA".to_string(),
        '\u{03C3}' => "GREEK SMALL LETTER SIGMA".to_string(),
        '\u{03C4}' => "GREEK SMALL LETTER TAU".to_string(),
        '\u{03C5}' => "GREEK SMALL LETTER UPSILON".to_string(),
        '\u{03C6}' => "GREEK SMALL LETTER PHI".to_string(),
        '\u{03C7}' => "GREEK SMALL LETTER CHI".to_string(),
        '\u{03C8}' => "GREEK SMALL LETTER PSI".to_string(),
        '\u{03C9}' => "GREEK SMALL LETTER OMEGA".to_string(),
        // Cyrillic
        '\u{0410}'..='\u{042F}' => {
            const NAMES: [&str; 32] = [
                "A", "BE", "VE", "GHE", "DE", "IE", "ZHE", "ZE", "I", "SHORT I", "KA", "EL", "EM",
                "EN", "O", "PE", "ER", "ES", "TE", "U", "EF", "HA", "TSE", "CHE", "SHA", "SHCHA",
                "HARD SIGN", "YERU", "SOFT SIGN", "E", "YU", "YA",
            ];
            format!("CYRILLIC CAPITAL LETTER {}", NAMES[(ch as usize) - 0x0410])
        }
        '\u{0430}'..='\u{044F}' => {
            const NAMES: [&str; 32] = [
                "A", "BE", "VE", "GHE", "DE", "IE", "ZHE", "ZE", "I", "SHORT I", "KA", "EL", "EM",
                "EN", "O", "PE", "ER", "ES", "TE", "U", "EF", "HA", "TSE", "CHE", "SHA", "SHCHA",
                "HARD SIGN", "YERU", "SOFT SIGN", "E", "YU", "YA",
            ];
            format!("CYRILLIC SMALL LETTER {}", NAMES[(ch as usize) - 0x0430])
        }
        // Punctuation, Currency, Letterlike
        '\u{2013}' => "EN DASH".to_string(),
        '\u{2014}' => "EM DASH".to_string(),
        '\u{2018}' => "LEFT SINGLE QUOTATION MARK".to_string(),
        '\u{2019}' => "RIGHT SINGLE QUOTATION MARK".to_string(),
        '\u{201C}' => "LEFT DOUBLE QUOTATION MARK".to_string(),
        '\u{201D}' => "RIGHT DOUBLE QUOTATION MARK".to_string(),
        '\u{2020}' => "DAGGER".to_string(),
        '\u{2021}' => "DOUBLE DAGGER".to_string(),
        '\u{2022}' => "BULLET".to_string(),
        '\u{2026}' => "HORIZONTAL ELLIPSIS".to_string(),
        '\u{2030}' => "PER MILLE SIGN".to_string(),
        '\u{20AC}' => "EURO SIGN".to_string(),
        '\u{2122}' => "TRADE MARK SIGN".to_string(),
        // Arrows
        '\u{2190}' => "LEFTWARDS ARROW".to_string(),
        '\u{2191}' => "UPWARDS ARROW".to_string(),
        '\u{2192}' => "RIGHTWARDS ARROW".to_string(),
        '\u{2193}' => "DOWNWARDS ARROW".to_string(),
        '\u{2194}' => "LEFT RIGHT ARROW".to_string(),
        '\u{2195}' => "UP DOWN ARROW".to_string(),
        // Mathematical Operators
        '\u{2200}' => "FOR ALL".to_string(),
        '\u{2202}' => "PARTIAL DIFFERENTIAL".to_string(),
        '\u{2203}' => "THERE EXISTS".to_string(),
        '\u{2205}' => "EMPTY SET".to_string(),
        '\u{2208}' => "ELEMENT OF".to_string(),
        '\u{220F}' => "N-ARY PRODUCT".to_string(),
        '\u{2211}' => "N-ARY SUMMATION".to_string(),
        '\u{2212}' => "MINUS SIGN".to_string(),
        '\u{221A}' => "SQUARE ROOT".to_string(),
        '\u{221E}' => "INFINITY".to_string(),
        '\u{2248}' => "ALMOST EQUAL TO".to_string(),
        '\u{2260}' => "NOT EQUAL TO".to_string(),
        '\u{2261}' => "IDENTICAL TO".to_string(),
        '\u{2264}' => "LESS-THAN OR EQUAL TO".to_string(),
        '\u{2265}' => "GREATER-THAN OR EQUAL TO".to_string(),
        // Box Drawings & Block Elements
        '\u{2500}' => "BOX DRAWINGS LIGHT HORIZONTAL".to_string(),
        '\u{2502}' => "BOX DRAWINGS LIGHT VERTICAL".to_string(),
        '\u{250C}' => "BOX DRAWINGS LIGHT DOWN AND RIGHT".to_string(),
        '\u{2510}' => "BOX DRAWINGS LIGHT DOWN AND LEFT".to_string(),
        '\u{2514}' => "BOX DRAWINGS LIGHT UP AND RIGHT".to_string(),
        '\u{2518}' => "BOX DRAWINGS LIGHT UP AND LEFT".to_string(),
        '\u{2580}' => "UPPER HALF BLOCK".to_string(),
        '\u{2584}' => "LOWER HALF BLOCK".to_string(),
        '\u{2588}' => "FULL BLOCK".to_string(),
        '\u{2591}' => "LIGHT SHADE".to_string(),
        '\u{2592}' => "MEDIUM SHADE".to_string(),
        '\u{2593}' => "DARK SHADE".to_string(),
        // Geometric Shapes & Miscellaneous Symbols
        '\u{25A0}' => "BLACK SQUARE".to_string(),
        '\u{25A1}' => "WHITE SQUARE".to_string(),
        '\u{25B2}' => "BLACK UP-POINTING TRIANGLE".to_string(),
        '\u{25BC}' => "BLACK DOWN-POINTING TRIANGLE".to_string(),
        '\u{25C6}' => "BLACK DIAMOND".to_string(),
        '\u{25CB}' => "WHITE CIRCLE".to_string(),
        '\u{25CF}' => "BLACK CIRCLE".to_string(),
        '\u{2600}' => "BLACK SUN WITH RAYS".to_string(),
        '\u{2605}' => "BLACK STAR".to_string(),
        '\u{2606}' => "WHITE STAR".to_string(),
        '\u{263A}' => "WHITE SMILING FACE".to_string(),
        '\u{263B}' => "BLACK SMILING FACE".to_string(),
        '\u{2660}' => "BLACK SPADE SUIT".to_string(),
        '\u{2663}' => "BLACK CLUB SUIT".to_string(),
        '\u{2665}' => "BLACK HEART SUIT".to_string(),
        '\u{2666}' => "BLACK DIAMOND SUIT".to_string(),
        '\u{266A}' => "EIGHTH NOTE".to_string(),
        '\u{266B}' => "BEAMED EIGHTH NOTES".to_string(),
        _ => format!("UNICODE CHARACTER {:04X}", ch as u32),
    }
}

/// Safe RGBA32 pixel canvas used to render `CharGridWClass`, scrollbar, zoom popup, dropdown, and status bar.
struct CharmapCanvas<'a> {
    buf: &'a mut [u8],
    w: i32,
    h: i32,
}

impl<'a> CharmapCanvas<'a> {
    fn new(buf: &'a mut [u8], w: i32, h: i32) -> Self {
        Self { buf, w, h }
    }

    fn put_px(&mut self, x: i32, y: i32, rgba: [u8; 4]) {
        if x < 0 || y < 0 || x >= self.w || y >= self.h {
            return;
        }
        let off = ((y as usize) * (self.w as usize) + (x as usize)) * 4;
        if off + 4 <= self.buf.len() {
            self.buf[off..off + 4].copy_from_slice(&rgba);
        }
    }

    fn fill_rect(&mut self, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
        if w <= 0 || h <= 0 {
            return;
        }
        let x0 = x.max(0);
        let y0 = y.max(0);
        let x1 = (x + w).min(self.w);
        let y1 = (y + h).min(self.h);
        for py in y0..y1 {
            for px in x0..x1 {
                self.put_px(px, py, rgba);
            }
        }
    }

    fn hline(&mut self, x: i32, y: i32, len: i32, rgba: [u8; 4]) {
        self.fill_rect(x, y, len, 1, rgba);
    }

    fn vline(&mut self, x: i32, y: i32, len: i32, rgba: [u8; 4]) {
        self.fill_rect(x, y, 1, len, rgba);
    }

    fn stroke_rect(&mut self, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
        if w <= 0 || h <= 0 {
            return;
        }
        self.hline(x, y, w, rgba);
        self.hline(x, y + h - 1, w, rgba);
        self.vline(x, y, h, rgba);
        self.vline(x + w - 1, y, h, rgba);
    }

    fn draw_dotted_rect(&mut self, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
        if w <= 1 || h <= 1 {
            return;
        }
        for i in (0..w).step_by(2) {
            self.put_px(x + i, y, rgba);
            self.put_px(x + i, y + h - 1, rgba);
        }
        for i in (0..h).step_by(2) {
            self.put_px(x, y + i, rgba);
            self.put_px(x + w - 1, y + i, rgba);
        }
    }

    fn draw_sunken_frame(&mut self, x: i32, y: i32, w: i32, h: i32) {
        let dark = [0x80, 0x80, 0x80, 0xFF];
        let darker = [0x40, 0x40, 0x40, 0xFF];
        let light = [0xFF, 0xFF, 0xFF, 0xFF];
        let mid = [0xD4, 0xD0, 0xC8, 0xFF];
        self.hline(x, y, w, dark);
        self.vline(x, y, h, dark);
        self.hline(x, y + h - 1, w, light);
        self.vline(x + w - 1, y, h, light);
        if w > 2 && h > 2 {
            self.hline(x + 1, y + 1, w - 2, darker);
            self.vline(x + 1, y + 1, h - 2, darker);
            self.hline(x + 1, y + h - 2, w - 2, mid);
            self.vline(x + w - 2, y + 1, h - 2, mid);
        }
    }

    fn draw_raised_button(&mut self, x: i32, y: i32, w: i32, h: i32, face: [u8; 4]) {
        let light = [0xFF, 0xFF, 0xFF, 0xFF];
        let dark = [0x80, 0x80, 0x80, 0xFF];
        let darker = [0x40, 0x40, 0x40, 0xFF];
        self.fill_rect(x, y, w, h, face);
        self.hline(x, y, w, light);
        self.vline(x, y, h, light);
        self.hline(x, y + h - 1, w, darker);
        self.vline(x + w - 1, y, h, darker);
        if w > 2 && h > 2 {
            self.hline(x + 1, y + h - 2, w - 2, dark);
            self.vline(x + w - 2, y + 1, h - 2, dark);
        }
    }

    fn draw_triangle_up(&mut self, cx: i32, top_y: i32, rgba: [u8; 4]) {
        for r in 0..4 {
            self.hline(cx - r, top_y + r, r * 2 + 1, rgba);
        }
    }

    fn draw_triangle_down(&mut self, cx: i32, top_y: i32, rgba: [u8; 4]) {
        for r in 0..4 {
            let span = 3 - r;
            self.hline(cx - span, top_y + r, span * 2 + 1, rgba);
        }
    }

    fn blit_rgba32(&mut self, dx: i32, dy: i32, sw: i32, sh: i32, src: &[u8]) {
        for sy in 0..sh {
            for sx in 0..sw {
                let off = ((sy as usize) * (sw as usize) + (sx as usize)) * 4;
                if off + 4 <= src.len() {
                    let px = [src[off], src[off + 1], src[off + 2], src[off + 3]];
                    self.put_px(dx + sx, dy + sy, px);
                }
            }
        }
    }

    fn draw_text(&mut self, x: i32, y: i32, text: &str, rgba: [u8; 4]) {
        if crate::ported::text_render::has_host_text_renderer() {
            crate::ported::text_render::draw_text_rgba32(
                self.buf,
                self.w as usize,
                x,
                y,
                text,
                rgba,
                crate::ported::text_render::TextStyle::regular(11.0),
                self.w,
            );
            return;
        }
        let mut cx = x;
        for ch in text.chars() {
            self.draw_glyph_scaled(ch, cx, y, 1, rgba, false);
            cx += 6;
        }
    }

    fn draw_text_clipped(&mut self, x: i32, y: i32, text: &str, max_w: i32, rgba: [u8; 4]) {
        if crate::ported::text_render::has_host_text_renderer() {
            crate::ported::text_render::draw_text_rgba32(
                self.buf,
                self.w as usize,
                x,
                y,
                text,
                rgba,
                crate::ported::text_render::TextStyle::regular(11.0),
                (x + max_w.max(0)).min(self.w),
            );
            return;
        }
        let mut cx = x;
        for ch in text.chars() {
            if cx + 5 > x + max_w {
                break;
            }
            self.draw_glyph_scaled(ch, cx, y, 1, rgba, false);
            cx += 6;
        }
    }

    fn measure_text(&self, text: &str) -> i32 {
        if crate::ported::text_render::has_host_text_renderer() {
            crate::ported::text_render::measure_text_px(
                text,
                crate::ported::text_render::TextStyle::regular(11.0),
            )
        } else {
            (text.chars().count() as i32) * 6
        }
    }

    fn draw_unicode_text_clipped(
        &mut self,
        x: i32,
        y: i32,
        text: &str,
        max_w: i32,
        rgba: [u8; 4],
        is_symbol: bool,
    ) {
        if !is_symbol && text.is_ascii() {
            self.draw_text_clipped(x, y, text, max_w, rgba);
            return;
        }
        let mut cx = x;
        for ch in text.chars() {
            if cx + 6 > x + max_w {
                break;
            }
            self.draw_glyph_scaled(ch, cx, y + 2, 1, rgba, is_symbol);
            cx += 7;
        }
    }

    fn draw_combobox(&mut self, x: i32, y: i32, w: i32, h: i32, text: &str, enabled: bool) {
        let c_face = [0xD4, 0xD0, 0xC8, 0xFF];
        let c_white = [0xFF, 0xFF, 0xFF, 0xFF];
        let c_black = [0x00, 0x00, 0x00, 0xFF];
        let c_disabled = [0x80, 0x80, 0x80, 0xFF];

        self.draw_sunken_frame(x, y, w, h);
        let bg = if enabled { c_white } else { c_face };
        self.fill_rect(x + 2, y + 2, (w - 4).max(0), (h - 4).max(0), bg);

        let btn_w = 17.min((w - 4).max(0));
        let btn_h = (h - 4).max(0);
        let btn_x = x + w - 2 - btn_w;
        let btn_y = y + 2;
        if btn_w >= 8 && btn_h >= 8 {
            self.draw_raised_button(btn_x, btn_y, btn_w, btn_h, c_face);
            let arrow_col = if enabled { c_black } else { c_disabled };
            self.draw_triangle_down(btn_x + btn_w / 2, btn_y + (btn_h - 4) / 2, arrow_col);
        }

        let fg = if enabled { c_black } else { c_disabled };
        let text_w = (btn_x - (x + 6) - 2).max(0);
        self.draw_text_clipped(x + 6, y + (h - 11) / 2, text, text_w, fg);
    }

    fn draw_checkbox(&mut self, x: i32, y: i32, label: &str, checked: bool, enabled: bool) {
        let c_face = [0xD4, 0xD0, 0xC8, 0xFF];
        let c_white = [0xFF, 0xFF, 0xFF, 0xFF];
        let c_black = [0x00, 0x00, 0x00, 0xFF];
        let c_disabled = [0x80, 0x80, 0x80, 0xFF];

        let box_size = 13;
        self.draw_sunken_frame(x, y, box_size, box_size);
        let bg = if enabled { c_white } else { c_face };
        self.fill_rect(x + 2, y + 2, box_size - 4, box_size - 4, bg);

        let fg = if enabled { c_black } else { c_disabled };
        if checked {
            // Crisp 7x7 Win32 checkmark inside the 9x9 checkbox interior.
            let pts = [
                (0, 3),
                (1, 4),
                (2, 5),
                (3, 4),
                (4, 3),
                (5, 2),
                (6, 1),
            ];
            for (dx, dy) in pts {
                self.put_px(x + 3 + dx, y + 3 + dy, fg);
                self.put_px(x + 3 + dx, y + 4 + dy, fg);
            }
        }

        self.draw_text(x + box_size + 5, y + 1, label, fg);
    }

    fn draw_line(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, thickness: i32, rgba: [u8; 4]) {
        let t = thickness.max(1);
        let dx = (x1 - x0).abs();
        let dy = (y1 - y0).abs();
        let steps = dx.max(dy).max(1);
        for i in 0..=steps {
            let px = x0 + ((x1 - x0) * i + steps / 2) / steps;
            let py = y0 + ((y1 - y0) * i + steps / 2) / steps;
            self.fill_rect(px, py, t, t, rgba);
        }
    }

    fn draw_host_ascii_centered(
        &mut self,
        text: &str,
        center_x: i32,
        y: i32,
        size_px: f32,
        rgba: [u8; 4],
    ) {
        let style = crate::ported::text_render::TextStyle::regular(size_px);
        let tw = crate::ported::text_render::measure_text_px(text, style);
        crate::ported::text_render::draw_text_rgba32(
            self.buf,
            self.w as usize,
            center_x - tw / 2,
            y,
            text,
            rgba,
            style,
            self.w,
        );
    }

    fn draw_bitmap_9x13(&mut self, rows: &[u16; 13], x: i32, y: i32, scale: i32, rgba: [u8; 4]) {
        let s = scale.max(1);
        let px = (s / 2).max(1);
        let ox = x + (5 * s - 9 * px) / 2;
        let oy = y + (7 * s - 13 * px) / 2;
        for (ry, &bits) in rows.iter().enumerate() {
            if bits == 0 {
                continue;
            }
            for rx in 0..9 {
                if (bits & (1u16 << (8 - rx))) != 0 {
                    self.fill_rect(ox + rx * px, oy + (ry as i32) * px, px, px, rgba);
                }
            }
        }
    }

    fn draw_diacritic(
        &mut self,
        kind: LatinDiacritic,
        cx: i32,
        top_y: i32,
        u: i32,
        rgba: [u8; 4],
    ) {
        match kind {
            LatinDiacritic::Grave => {
                self.fill_rect(cx - u, top_y, u, u, rgba);
                self.fill_rect(cx, top_y + u, u, u, rgba);
                self.fill_rect(cx + u, top_y + 2 * u, u, u, rgba);
            }
            LatinDiacritic::Acute => {
                self.fill_rect(cx + u, top_y, u, u, rgba);
                self.fill_rect(cx, top_y + u, u, u, rgba);
                self.fill_rect(cx - u, top_y + 2 * u, u, u, rgba);
            }
            LatinDiacritic::Circumflex => {
                self.fill_rect(cx, top_y, u, u, rgba);
                self.fill_rect(cx - u, top_y + u, u, u, rgba);
                self.fill_rect(cx + u, top_y + u, u, u, rgba);
                self.fill_rect(cx - 2 * u, top_y + 2 * u, u, u, rgba);
                self.fill_rect(cx + 2 * u, top_y + 2 * u, u, u, rgba);
            }
            LatinDiacritic::Tilde => {
                self.fill_rect(cx - 2 * u, top_y + u, u, u, rgba);
                self.fill_rect(cx - u, top_y, u, u, rgba);
                self.fill_rect(cx, top_y + u, u, u, rgba);
                self.fill_rect(cx + u, top_y + u, u, u, rgba);
                self.fill_rect(cx + 2 * u, top_y, u, u, rgba);
            }
            LatinDiacritic::Diaeresis => {
                self.fill_rect(cx - 2 * u, top_y + u, u, u, rgba);
                self.fill_rect(cx + 2 * u, top_y + u, u, u, rgba);
            }
            LatinDiacritic::Ring => {
                self.fill_rect(cx, top_y, u, u, rgba);
                self.fill_rect(cx - u, top_y + u, u, u, rgba);
                self.fill_rect(cx + u, top_y + u, u, u, rgba);
                self.fill_rect(cx, top_y + 2 * u, u, u, rgba);
            }
            LatinDiacritic::Cedilla => {
                self.fill_rect(cx, top_y, u, u, rgba);
                self.fill_rect(cx + u, top_y + u, u, u, rgba);
                self.fill_rect(cx, top_y + 2 * u, u, u, rgba);
                self.fill_rect(cx - u, top_y + 2 * u, u, u, rgba);
            }
            LatinDiacritic::Stroke => {}
        }
    }

    fn draw_composed_latin1(
        &mut self,
        ch: char,
        x: i32,
        y: i32,
        scale: i32,
        rgba: [u8; 4],
        use_host: bool,
    ) -> bool {
        let s = scale.max(1);
        let u = (s / 2).max(1);
        let cx = x + (5 * s) / 2;

        // No-break space renders blank (matching Win32 charmap.exe).
        if ch == '\u{00A0}' {
            return true;
        }

        // Accented Latin-1 letters (0xC0..=0xFF): compose base letter + crisp diacritic.
        if let Some((base, diacritic)) = decompose_latin1_accent(ch) {
            let is_upper = base.is_ascii_uppercase();
            if use_host {
                let mut b = [0u8; 4];
                let base_str = base.encode_utf8(&mut b);
                match diacritic {
                    LatinDiacritic::Cedilla => {
                        let size = if is_upper {
                            (10.0 * s as f32).clamp(10.0, 44.0)
                        } else {
                            (11.0 * s as f32).clamp(11.0, 48.0)
                        };
                        let by = if is_upper { y - u } else { y };
                        self.draw_host_ascii_centered(base_str, cx, by, size, rgba);
                        self.draw_diacritic(LatinDiacritic::Cedilla, cx, y + 13 * u, u, rgba);
                    }
                    LatinDiacritic::Stroke => {
                        let size = if is_upper {
                            (10.5 * s as f32).clamp(10.5, 46.0)
                        } else {
                            (11.0 * s as f32).clamp(11.0, 48.0)
                        };
                        self.draw_host_ascii_centered(base_str, cx, y, size, rgba);
                        let (sx0, sy0, sx1, sy1) = if is_upper {
                            (cx - 4 * u, y + 13 * u, cx + 4 * u, y + u)
                        } else {
                            (cx - 3 * u, y + 13 * u, cx + 3 * u, y + 4 * u)
                        };
                        self.draw_line(sx0, sy0, sx1, sy1, u, rgba);
                    }
                    _ => {
                        if base == 'i' {
                            // Dotless lowercase 'i' stem so diacritic sits cleanly above.
                            self.fill_rect(cx - u / 2, y + 5 * u, (u + 1).min(2 * u), 8 * u, rgba);
                            self.draw_diacritic(diacritic, cx, y + u, u, rgba);
                        } else if is_upper {
                            let size = (9.5 * s as f32).clamp(9.5, 42.0);
                            self.draw_host_ascii_centered(base_str, cx, y + u, size, rgba);
                            self.draw_diacritic(diacritic, cx, y - 2 * u, u, rgba);
                        } else {
                            let size = (11.0 * s as f32).clamp(11.0, 48.0);
                            self.draw_host_ascii_centered(base_str, cx, y, size, rgba);
                            self.draw_diacritic(diacritic, cx, y + u, u, rgba);
                        }
                    }
                }
                return true;
            }

            // Headless bitmap fallback for accented Latin-1 letters.
            if base == 'i' {
                self.fill_rect(cx - u / 2, y + 5 * u, (u + 1).min(2 * u), 8 * u, rgba);
                self.draw_diacritic(diacritic, cx, y + u, u, rgba);
                return true;
            }
            let base_y = if is_upper && diacritic != LatinDiacritic::Cedilla && diacritic != LatinDiacritic::Stroke {
                y + 2 * u
            } else {
                y
            };
            let rows = glyph_5x7(base, false);
            for (ry, &bits) in rows.iter().enumerate() {
                for rx in 0..5 {
                    if (bits & (1 << (4 - rx))) != 0 {
                        self.fill_rect(x + rx * s, base_y + (ry as i32) * s, s, s, rgba);
                    }
                }
            }
            match diacritic {
                LatinDiacritic::Cedilla => {
                    self.draw_diacritic(LatinDiacritic::Cedilla, cx, y + 14 * u, u, rgba);
                }
                LatinDiacritic::Stroke => {
                    self.draw_line(cx - 4 * u, y + 13 * u, cx + 4 * u, y + u, u, rgba);
                }
                _ => {
                    let ay = if is_upper { y - u } else { y + u };
                    self.draw_diacritic(diacritic, cx, ay, u, rgba);
                }
            }
            return true;
        }

        // Composed TrueType Latin-1 symbols, ligatures, superscripts, and fractions.
        if use_host {
            match ch {
                '\u{00A2}' => {
                    // Cent sign: c + vertical bar
                    self.draw_host_ascii_centered("c", cx, y, (11.0 * s as f32).clamp(11.0, 48.0), rgba);
                    self.fill_rect(cx, y + 3 * u, u, 12 * u, rgba);
                    return true;
                }
                '\u{00A5}' => {
                    // Yen sign: Y + double horizontal bar
                    self.draw_host_ascii_centered("Y", cx, y, (10.5 * s as f32).clamp(10.5, 46.0), rgba);
                    self.fill_rect(cx - 3 * u, y + 8 * u, 7 * u, u, rgba);
                    self.fill_rect(cx - 3 * u, y + 11 * u, 7 * u, u, rgba);
                    return true;
                }
                '\u{00AA}' => {
                    // Feminine ordinal indicator
                    self.draw_host_ascii_centered("a", cx, y - u, (7.0 * s as f32).clamp(7.0, 30.0), rgba);
                    self.fill_rect(cx - 2 * u, y + 8 * u, 5 * u, u, rgba);
                    return true;
                }
                '\u{00BA}' => {
                    // Masculine ordinal indicator
                    self.draw_host_ascii_centered("o", cx, y - u, (7.0 * s as f32).clamp(7.0, 30.0), rgba);
                    self.fill_rect(cx - 2 * u, y + 8 * u, 5 * u, u, rgba);
                    return true;
                }
                '\u{00B9}' => {
                    self.draw_host_ascii_centered("1", cx, y - u, (7.5 * s as f32).clamp(7.5, 32.0), rgba);
                    return true;
                }
                '\u{00B2}' => {
                    self.draw_host_ascii_centered("2", cx, y - u, (7.5 * s as f32).clamp(7.5, 32.0), rgba);
                    return true;
                }
                '\u{00B3}' => {
                    self.draw_host_ascii_centered("3", cx, y - u, (7.5 * s as f32).clamp(7.5, 32.0), rgba);
                    return true;
                }
                '\u{00BC}' | '\u{00BD}' | '\u{00BE}' => {
                    let (num, den) = match ch {
                        '\u{00BC}' => ("1", "4"),
                        '\u{00BD}' => ("1", "2"),
                        _ => ("3", "4"),
                    };
                    let fsz = (6.5 * s as f32).clamp(6.5, 28.0);
                    self.draw_host_ascii_centered(num, cx - 3 * u, y - u, fsz, rgba);
                    self.draw_line(cx - 3 * u, y + 12 * u, cx + 3 * u, y + 2 * u, u, rgba);
                    self.draw_host_ascii_centered(den, cx + 3 * u, y + 5 * u, fsz, rgba);
                    return true;
                }
                '\u{00C6}' => {
                    let lsz = (9.0 * s as f32).clamp(9.0, 40.0);
                    self.draw_host_ascii_centered("A", cx - 3 * u, y + u, lsz, rgba);
                    self.draw_host_ascii_centered("E", cx + 3 * u, y + u, lsz, rgba);
                    return true;
                }
                '\u{00D0}' => {
                    self.draw_host_ascii_centered("D", cx, y, (10.5 * s as f32).clamp(10.5, 46.0), rgba);
                    self.fill_rect(cx - 5 * u, y + 7 * u, 5 * u, u, rgba);
                    return true;
                }
                '\u{00E6}' => {
                    let lsz = (9.5 * s as f32).clamp(9.5, 42.0);
                    self.draw_host_ascii_centered("a", cx - 3 * u, y + u, lsz, rgba);
                    self.draw_host_ascii_centered("e", cx + 3 * u, y + u, lsz, rgba);
                    return true;
                }
                _ => {}
            }
            if let Some(latin_eq) = greek_capital_latin_equivalent(ch) {
                let mut b = [0u8; 4];
                let s_eq = latin_eq.encode_utf8(&mut b);
                let size_px = (11.0 * s as f32).clamp(11.0, 48.0);
                self.draw_host_ascii_centered(s_eq, cx, y, size_px, rgba);
                return true;
            }
        } else if let Some(latin_eq) = greek_capital_latin_equivalent(ch) {
            let rows = glyph_5x7(latin_eq, false);
            for (ry, &bits) in rows.iter().enumerate() {
                for rx in 0..5 {
                    if (bits & (1 << (4 - rx))) != 0 {
                        self.fill_rect(x + rx * s, y + (ry as i32) * s, s, s, rgba);
                    }
                }
            }
            return true;
        }

        // High-resolution 9x13 bitmap glyphs for Latin-1 symbols and distinct Greek capitals.
        if s >= 2 {
            if let Some(rows) = glyph_9x13(ch) {
                self.draw_bitmap_9x13(&rows, x, y, s, rgba);
                return true;
            }
        }

        false
    }

    fn draw_glyph_scaled(
        &mut self,
        ch: char,
        x: i32,
        y: i32,
        scale: i32,
        rgba: [u8; 4],
        is_symbol: bool,
    ) {
        if !is_symbol {
            let use_host = crate::ported::text_render::has_host_text_renderer();
            let cp = ch as u32;
            if use_host && (0x20..=0x7E).contains(&cp) {
                let mut utf8 = [0u8; 4];
                let s = ch.encode_utf8(&mut utf8);
                let size_px = (11.0 * (scale.max(1) as f32)).clamp(11.0, 48.0);
                crate::ported::text_render::draw_text_rgba32(
                    self.buf,
                    self.w as usize,
                    x,
                    y,
                    s,
                    rgba,
                    crate::ported::text_render::TextStyle::regular(size_px),
                    self.w,
                );
                return;
            }
            if cp >= 0x80 && self.draw_composed_latin1(ch, x, y, scale, rgba, use_host) {
                return;
            }
        }
        let rows = glyph_5x7(ch, is_symbol);
        for (ry, &bits) in rows.iter().enumerate() {
            for rx in 0..5 {
                if (bits & (1 << (4 - rx))) != 0 {
                    self.fill_rect(x + rx * scale, y + (ry as i32) * scale, scale, scale, rgba);
                }
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LatinDiacritic {
    Grave,
    Acute,
    Circumflex,
    Tilde,
    Diaeresis,
    Ring,
    Cedilla,
    Stroke,
}

fn decompose_latin1_accent(ch: char) -> Option<(char, LatinDiacritic)> {
    match ch {
        '\u{00C0}' => Some(('A', LatinDiacritic::Grave)),
        '\u{00C1}' => Some(('A', LatinDiacritic::Acute)),
        '\u{00C2}' => Some(('A', LatinDiacritic::Circumflex)),
        '\u{00C3}' => Some(('A', LatinDiacritic::Tilde)),
        '\u{00C4}' => Some(('A', LatinDiacritic::Diaeresis)),
        '\u{00C5}' => Some(('A', LatinDiacritic::Ring)),
        '\u{00C7}' => Some(('C', LatinDiacritic::Cedilla)),
        '\u{00C8}' => Some(('E', LatinDiacritic::Grave)),
        '\u{00C9}' => Some(('E', LatinDiacritic::Acute)),
        '\u{00CA}' => Some(('E', LatinDiacritic::Circumflex)),
        '\u{00CB}' => Some(('E', LatinDiacritic::Diaeresis)),
        '\u{00CC}' => Some(('I', LatinDiacritic::Grave)),
        '\u{00CD}' => Some(('I', LatinDiacritic::Acute)),
        '\u{00CE}' => Some(('I', LatinDiacritic::Circumflex)),
        '\u{00CF}' => Some(('I', LatinDiacritic::Diaeresis)),
        '\u{00D1}' => Some(('N', LatinDiacritic::Tilde)),
        '\u{00D2}' => Some(('O', LatinDiacritic::Grave)),
        '\u{00D3}' => Some(('O', LatinDiacritic::Acute)),
        '\u{00D4}' => Some(('O', LatinDiacritic::Circumflex)),
        '\u{00D5}' => Some(('O', LatinDiacritic::Tilde)),
        '\u{00D6}' => Some(('O', LatinDiacritic::Diaeresis)),
        '\u{00D8}' => Some(('O', LatinDiacritic::Stroke)),
        '\u{00D9}' => Some(('U', LatinDiacritic::Grave)),
        '\u{00DA}' => Some(('U', LatinDiacritic::Acute)),
        '\u{00DB}' => Some(('U', LatinDiacritic::Circumflex)),
        '\u{00DC}' => Some(('U', LatinDiacritic::Diaeresis)),
        '\u{00DD}' => Some(('Y', LatinDiacritic::Acute)),
        '\u{00E0}' => Some(('a', LatinDiacritic::Grave)),
        '\u{00E1}' => Some(('a', LatinDiacritic::Acute)),
        '\u{00E2}' => Some(('a', LatinDiacritic::Circumflex)),
        '\u{00E3}' => Some(('a', LatinDiacritic::Tilde)),
        '\u{00E4}' => Some(('a', LatinDiacritic::Diaeresis)),
        '\u{00E5}' => Some(('a', LatinDiacritic::Ring)),
        '\u{00E7}' => Some(('c', LatinDiacritic::Cedilla)),
        '\u{00E8}' => Some(('e', LatinDiacritic::Grave)),
        '\u{00E9}' => Some(('e', LatinDiacritic::Acute)),
        '\u{00EA}' => Some(('e', LatinDiacritic::Circumflex)),
        '\u{00EB}' => Some(('e', LatinDiacritic::Diaeresis)),
        '\u{00EC}' => Some(('i', LatinDiacritic::Grave)),
        '\u{00ED}' => Some(('i', LatinDiacritic::Acute)),
        '\u{00EE}' => Some(('i', LatinDiacritic::Circumflex)),
        '\u{00EF}' => Some(('i', LatinDiacritic::Diaeresis)),
        '\u{00F1}' => Some(('n', LatinDiacritic::Tilde)),
        '\u{00F2}' => Some(('o', LatinDiacritic::Grave)),
        '\u{00F3}' => Some(('o', LatinDiacritic::Acute)),
        '\u{00F4}' => Some(('o', LatinDiacritic::Circumflex)),
        '\u{00F5}' => Some(('o', LatinDiacritic::Tilde)),
        '\u{00F6}' => Some(('o', LatinDiacritic::Diaeresis)),
        '\u{00F8}' => Some(('o', LatinDiacritic::Stroke)),
        '\u{00F9}' => Some(('u', LatinDiacritic::Grave)),
        '\u{00FA}' => Some(('u', LatinDiacritic::Acute)),
        '\u{00FB}' => Some(('u', LatinDiacritic::Circumflex)),
        '\u{00FC}' => Some(('u', LatinDiacritic::Diaeresis)),
        '\u{00FD}' => Some(('y', LatinDiacritic::Acute)),
        '\u{00FF}' => Some(('y', LatinDiacritic::Diaeresis)),
        _ => None,
    }
}

fn greek_capital_latin_equivalent(ch: char) -> Option<char> {
    match ch {
        '\u{0391}' => Some('A'),
        '\u{0392}' => Some('B'),
        '\u{0395}' => Some('E'),
        '\u{0396}' => Some('Z'),
        '\u{0397}' => Some('H'),
        '\u{0399}' => Some('I'),
        '\u{039A}' => Some('K'),
        '\u{039C}' => Some('M'),
        '\u{039D}' => Some('N'),
        '\u{039F}' => Some('O'),
        '\u{03A1}' => Some('P'),
        '\u{03A4}' => Some('T'),
        '\u{03A5}' => Some('Y'),
        '\u{03A7}' => Some('X'),
        _ => None,
    }
}

/// Crisp 9x13 pixel glyphs for Latin-1 Supplement symbols/letters and distinct Greek capitals.
fn glyph_9x13(ch: char) -> Option<[u16; 13]> {
    let rows = match ch {
        // Inverted exclamation mark
        '\u{00A1}' => [
            0x000, 0x010, 0x010, 0x000, 0x010, 0x010, 0x010, 0x010, 0x010, 0x010, 0x010, 0x010,
            0x000,
        ],
        // Cent sign (fallback when host text renderer is unavailable)
        '\u{00A2}' => [
            0x000, 0x010, 0x010, 0x07C, 0x092, 0x090, 0x090, 0x090, 0x092, 0x07C, 0x010, 0x010,
            0x000,
        ],
        // Pound sign
        '\u{00A3}' => [
            0x000, 0x038, 0x044, 0x040, 0x040, 0x0F8, 0x040, 0x040, 0x040, 0x080, 0x1FC, 0x000,
            0x000,
        ],
        // Currency sign
        '\u{00A4}' => [
            0x000, 0x000, 0x082, 0x07C, 0x044, 0x044, 0x044, 0x07C, 0x082, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Yen sign (fallback)
        '\u{00A5}' => [
            0x000, 0x082, 0x082, 0x044, 0x028, 0x010, 0x0FE, 0x010, 0x0FE, 0x010, 0x010, 0x000,
            0x000,
        ],
        // Broken bar
        '\u{00A6}' => [
            0x000, 0x010, 0x010, 0x010, 0x010, 0x010, 0x000, 0x010, 0x010, 0x010, 0x010, 0x010,
            0x000,
        ],
        // Section sign
        '\u{00A7}' => [
            0x000, 0x078, 0x084, 0x080, 0x070, 0x088, 0x084, 0x044, 0x038, 0x004, 0x084, 0x078,
            0x000,
        ],
        // Diaeresis
        '\u{00A8}' => [
            0x000, 0x000, 0x044, 0x044, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Copyright sign
        '\u{00A9}' => [
            0x000, 0x07C, 0x082, 0x139, 0x141, 0x141, 0x141, 0x139, 0x082, 0x07C, 0x000, 0x000,
            0x000,
        ],
        // Feminine ordinal indicator (fallback)
        '\u{00AA}' => [
            0x000, 0x038, 0x004, 0x03C, 0x044, 0x03C, 0x000, 0x07C, 0x000, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Left double angle quotation mark
        '\u{00AB}' => [
            0x000, 0x000, 0x000, 0x000, 0x022, 0x044, 0x088, 0x044, 0x022, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Not sign
        '\u{00AC}' => [
            0x000, 0x000, 0x000, 0x000, 0x000, 0x0FE, 0x002, 0x002, 0x002, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Soft hyphen
        '\u{00AD}' => [
            0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x07C, 0x000, 0x000, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Registered sign
        '\u{00AE}' => [
            0x000, 0x07C, 0x082, 0x171, 0x149, 0x171, 0x151, 0x149, 0x082, 0x07C, 0x000, 0x000,
            0x000,
        ],
        // Macron
        '\u{00AF}' => [
            0x000, 0x0FE, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Degree sign
        '\u{00B0}' => [
            0x000, 0x038, 0x044, 0x044, 0x038, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Plus-minus sign
        '\u{00B1}' => [
            0x000, 0x000, 0x010, 0x010, 0x010, 0x0FE, 0x010, 0x010, 0x010, 0x000, 0x0FE, 0x000,
            0x000,
        ],
        // Superscript two (fallback)
        '\u{00B2}' => [
            0x000, 0x038, 0x044, 0x008, 0x010, 0x020, 0x07C, 0x000, 0x000, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Superscript three (fallback)
        '\u{00B3}' => [
            0x000, 0x078, 0x004, 0x038, 0x004, 0x004, 0x078, 0x000, 0x000, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Acute accent
        '\u{00B4}' => [
            0x000, 0x00C, 0x010, 0x020, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Micro sign
        '\u{00B5}' => [
            0x000, 0x000, 0x000, 0x000, 0x044, 0x044, 0x044, 0x044, 0x04C, 0x074, 0x040, 0x040,
            0x040,
        ],
        // Pilcrow sign
        '\u{00B6}' => [
            0x000, 0x07E, 0x0F4, 0x0F4, 0x0F4, 0x074, 0x014, 0x014, 0x014, 0x014, 0x014, 0x000,
            0x000,
        ],
        // Middle dot
        '\u{00B7}' => [
            0x000, 0x000, 0x000, 0x000, 0x000, 0x030, 0x030, 0x000, 0x000, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Cedilla
        '\u{00B8}' => [
            0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x010, 0x008, 0x030,
            0x000,
        ],
        // Superscript one (fallback)
        '\u{00B9}' => [
            0x000, 0x010, 0x030, 0x010, 0x010, 0x010, 0x038, 0x000, 0x000, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Masculine ordinal indicator (fallback)
        '\u{00BA}' => [
            0x000, 0x038, 0x044, 0x044, 0x044, 0x038, 0x000, 0x07C, 0x000, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Right double angle quotation mark
        '\u{00BB}' => [
            0x000, 0x000, 0x000, 0x000, 0x088, 0x044, 0x022, 0x044, 0x088, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Vulgar fraction 1/4 (fallback)
        '\u{00BC}' => [
            0x080, 0x180, 0x082, 0x084, 0x088, 0x010, 0x024, 0x04C, 0x094, 0x11F, 0x004, 0x004,
            0x000,
        ],
        // Vulgar fraction 1/2 (fallback)
        '\u{00BD}' => [
            0x080, 0x180, 0x082, 0x084, 0x088, 0x010, 0x02E, 0x051, 0x082, 0x104, 0x008, 0x01F,
            0x000,
        ],
        // Vulgar fraction 3/4 (fallback)
        '\u{00BE}' => [
            0x1C0, 0x040, 0x1C2, 0x044, 0x1C8, 0x010, 0x024, 0x04C, 0x094, 0x11F, 0x004, 0x004,
            0x000,
        ],
        // Inverted question mark
        '\u{00BF}' => [
            0x000, 0x010, 0x000, 0x010, 0x010, 0x020, 0x040, 0x040, 0x044, 0x038, 0x000, 0x000,
            0x000,
        ],
        // Capital AE (fallback)
        '\u{00C6}' => [
            0x000, 0x03F, 0x050, 0x090, 0x090, 0x1FE, 0x110, 0x110, 0x110, 0x110, 0x11F, 0x000,
            0x000,
        ],
        // Capital Eth (fallback)
        '\u{00D0}' => [
            0x000, 0x0F8, 0x044, 0x042, 0x042, 0x1E2, 0x042, 0x042, 0x042, 0x044, 0x0F8, 0x000,
            0x000,
        ],
        // Multiplication sign
        '\u{00D7}' => [
            0x000, 0x000, 0x000, 0x082, 0x044, 0x028, 0x010, 0x028, 0x044, 0x082, 0x000, 0x000,
            0x000,
        ],
        // Capital Thorn
        '\u{00DE}' => [
            0x000, 0x040, 0x040, 0x078, 0x044, 0x044, 0x044, 0x078, 0x040, 0x040, 0x040, 0x000,
            0x000,
        ],
        // Small sharp s (eszett)
        '\u{00DF}' => [
            0x000, 0x038, 0x044, 0x044, 0x048, 0x050, 0x048, 0x044, 0x044, 0x044, 0x058, 0x000,
            0x000,
        ],
        // Small ae (fallback)
        '\u{00E6}' => [
            0x000, 0x000, 0x000, 0x000, 0x0EE, 0x011, 0x0FF, 0x110, 0x111, 0x0EE, 0x000, 0x000,
            0x000,
        ],
        // Small eth
        '\u{00F0}' => [
            0x000, 0x040, 0x028, 0x010, 0x028, 0x038, 0x044, 0x044, 0x044, 0x044, 0x038, 0x000,
            0x000,
        ],
        // Division sign
        '\u{00F7}' => [
            0x000, 0x000, 0x010, 0x010, 0x000, 0x0FE, 0x000, 0x010, 0x010, 0x000, 0x000, 0x000,
            0x000,
        ],
        // Small thorn
        '\u{00FE}' => [
            0x000, 0x040, 0x040, 0x040, 0x078, 0x044, 0x044, 0x044, 0x078, 0x040, 0x040, 0x040,
            0x000,
        ],
        // Distinct Greek capital letters (0x0391..=0x03A9)
        '\u{0393}' => [
            // Gamma
            0x000, 0x0FE, 0x080, 0x080, 0x080, 0x080, 0x080, 0x080, 0x080, 0x080, 0x080, 0x000,
            0x000,
        ],
        '\u{0394}' => [
            // Delta
            0x000, 0x010, 0x010, 0x028, 0x028, 0x044, 0x044, 0x082, 0x082, 0x101, 0x1FF, 0x000,
            0x000,
        ],
        '\u{0398}' => [
            // Theta
            0x000, 0x07C, 0x082, 0x101, 0x101, 0x17D, 0x101, 0x101, 0x082, 0x07C, 0x000, 0x000,
            0x000,
        ],
        '\u{039B}' => [
            // Lamda
            0x000, 0x010, 0x010, 0x028, 0x028, 0x044, 0x044, 0x082, 0x082, 0x101, 0x101, 0x000,
            0x000,
        ],
        '\u{039E}' => [
            // Xi
            0x000, 0x1FF, 0x000, 0x000, 0x000, 0x0FE, 0x000, 0x000, 0x000, 0x000, 0x1FF, 0x000,
            0x000,
        ],
        '\u{03A0}' => [
            // Pi
            0x000, 0x1FF, 0x101, 0x101, 0x101, 0x101, 0x101, 0x101, 0x101, 0x101, 0x101, 0x000,
            0x000,
        ],
        '\u{03A3}' => [
            // Sigma
            0x000, 0x1FF, 0x080, 0x040, 0x020, 0x010, 0x020, 0x040, 0x080, 0x100, 0x1FF, 0x000,
            0x000,
        ],
        '\u{03A6}' => [
            // Phi
            0x000, 0x010, 0x07C, 0x092, 0x111, 0x111, 0x111, 0x092, 0x07C, 0x010, 0x010, 0x000,
            0x000,
        ],
        '\u{03A8}' => [
            // Psi
            0x000, 0x111, 0x111, 0x111, 0x111, 0x092, 0x07C, 0x010, 0x010, 0x010, 0x010, 0x000,
            0x000,
        ],
        '\u{03A9}' => [
            // Omega
            0x000, 0x07C, 0x082, 0x101, 0x101, 0x101, 0x082, 0x044, 0x044, 0x1C7, 0x000, 0x000,
            0x000,
        ],
        _ => return None,
    };
    Some(rows)
}

/// Crisp 5x7 bitmap glyph lookup supporting ASCII, Latin-1, Greek, Arrows, Math, Box/Block, and Symbols.
fn glyph_5x7(ch: char, is_symbol: bool) -> [u8; 7] {
    if is_symbol {
        // Distinct geometric/symbolic glyph pattern for Symbol / Wingdings / Webdings fonts.
        let code = ch as u32;
        return match code % 8 {
            0 => [0x0E, 0x1F, 0x1F, 0x1F, 0x1F, 0x0E, 0x00], // filled circle
            1 => [0x04, 0x0E, 0x1F, 0x0E, 0x04, 0x00, 0x00], // diamond
            2 => [0x04, 0x04, 0x1F, 0x04, 0x04, 0x00, 0x00], // cross
            3 => [0x04, 0x0E, 0x1F, 0x04, 0x04, 0x04, 0x00], // up arrow
            4 => [0x1F, 0x11, 0x11, 0x11, 0x1F, 0x00, 0x00], // box
            5 => [0x0A, 0x1F, 0x1F, 0x0E, 0x04, 0x00, 0x00], // heart
            6 => [0x04, 0x15, 0x0E, 0x1F, 0x0E, 0x15, 0x04], // star
            _ => [0x11, 0x0A, 0x04, 0x0A, 0x11, 0x00, 0x00], // saltire
        };
    }
    match ch {
        ' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '"' => [0x0A, 0x0A, 0x0A, 0x00, 0x00, 0x00, 0x00],
        '#' => [0x0A, 0x1F, 0x0A, 0x0A, 0x1F, 0x0A, 0x00],
        '$' => [0x04, 0x0F, 0x14, 0x0E, 0x05, 0x1E, 0x04],
        '%' => [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        '\'' => [0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '*' => [0x00, 0x0A, 0x04, 0x1F, 0x04, 0x0A, 0x00],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        '3' => [0x1F, 0x02, 0x04, 0x06, 0x01, 0x11, 0x0E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        ';' => [0x00, 0x0C, 0x0C, 0x00, 0x04, 0x04, 0x08],
        '<' => [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
        '=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
        '>' => [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
        '?' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
        '@' => [0x0E, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0E],
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '[' => [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E],
        '\\' => [0x10, 0x08, 0x08, 0x04, 0x02, 0x02, 0x01],
        ']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
        '^' => [0x04, 0x0A, 0x11, 0x00, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '`' => [0x08, 0x04, 0x02, 0x00, 0x00, 0x00, 0x00],
        'a' => [0x00, 0x00, 0x0E, 0x01, 0x0F, 0x11, 0x0F],
        'b' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x1E],
        'c' => [0x00, 0x00, 0x0E, 0x10, 0x10, 0x11, 0x0E],
        'd' => [0x01, 0x01, 0x0F, 0x11, 0x11, 0x11, 0x0F],
        'e' => [0x00, 0x00, 0x0E, 0x11, 0x1F, 0x10, 0x0E],
        'f' => [0x06, 0x08, 0x1E, 0x08, 0x08, 0x08, 0x08],
        'g' => [0x00, 0x0F, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        'h' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'i' => [0x04, 0x00, 0x0C, 0x04, 0x04, 0x04, 0x0E],
        'j' => [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0C],
        'k' => [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
        'l' => [0x0C, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'm' => [0x00, 0x00, 0x1A, 0x15, 0x15, 0x15, 0x15],
        'n' => [0x00, 0x00, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'o' => [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        'p' => [0x00, 0x00, 0x1E, 0x11, 0x1E, 0x10, 0x10],
        'q' => [0x00, 0x00, 0x0F, 0x11, 0x0F, 0x01, 0x01],
        'r' => [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
        's' => [0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E],
        't' => [0x08, 0x08, 0x1E, 0x08, 0x08, 0x09, 0x06],
        'u' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0D],
        'v' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'w' => [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0A],
        'x' => [0x00, 0x00, 0x11, 0x0A, 0x04, 0x0A, 0x11],
        'y' => [0x00, 0x00, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        'z' => [0x00, 0x00, 0x1F, 0x02, 0x04, 0x08, 0x1F],
        '{' => [0x02, 0x04, 0x04, 0x08, 0x04, 0x04, 0x02],
        '|' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        '}' => [0x08, 0x04, 0x04, 0x02, 0x04, 0x04, 0x08],
        '~' => [0x00, 0x00, 0x08, 0x15, 0x02, 0x00, 0x00],
        // Notable Unicode glyphs
        '\u{00A9}' => [0x0E, 0x11, 0x16, 0x14, 0x16, 0x11, 0x0E], // copyright
        '\u{00AE}' => [0x0E, 0x11, 0x16, 0x15, 0x16, 0x11, 0x0E], // registered
        '\u{00B0}' => [0x06, 0x09, 0x09, 0x06, 0x00, 0x00, 0x00], // degree
        '\u{00B1}' => [0x04, 0x04, 0x1F, 0x04, 0x04, 0x00, 0x1F], // plus-minus
        '\u{00D7}' => [0x00, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x00], // multiply
        '\u{00F7}' => [0x00, 0x04, 0x00, 0x1F, 0x00, 0x04, 0x00], // divide
        '\u{20AC}' => [0x06, 0x09, 0x1E, 0x08, 0x1E, 0x09, 0x06], // euro
        '\u{2190}' => [0x00, 0x04, 0x08, 0x1F, 0x08, 0x04, 0x00], // left arrow
        '\u{2191}' => [0x04, 0x0E, 0x15, 0x04, 0x04, 0x04, 0x00], // up arrow
        '\u{2192}' => [0x00, 0x04, 0x02, 0x1F, 0x02, 0x04, 0x00], // right arrow
        '\u{2193}' => [0x04, 0x04, 0x04, 0x15, 0x0E, 0x04, 0x00], // down arrow
        '\u{221E}' => [0x00, 0x00, 0x0A, 0x15, 0x0A, 0x00, 0x00], // infinity
        '\u{2588}' => [0x1F, 0x1F, 0x1F, 0x1F, 0x1F, 0x1F, 0x1F], // full block
        '\u{25A0}' => [0x00, 0x1F, 0x1F, 0x1F, 0x1F, 0x1F, 0x00], // black square
        '\u{25CF}' => [0x00, 0x0E, 0x1F, 0x1F, 0x1F, 0x0E, 0x00], // black circle
        '\u{2605}' => [0x04, 0x04, 0x1F, 0x0E, 0x0E, 0x1B, 0x11], // black star
        '\u{2665}' => [0x00, 0x0A, 0x1F, 0x1F, 0x0E, 0x04, 0x00], // heart
        _ => {
            // Deterministic crisp mini-glyph fallback for extended Unicode codepoints.
            let cp = ch as u32;
            let b0 = ((cp >> 8) as u8 & 0x0E) | 0x11;
            let b1 = ((cp >> 4) as u8 & 0x0E) | 0x11;
            let b2 = ((cp) as u8 & 0x0E) | 0x11;
            [0x1F, b0, b1, b2, b0, 0x11, 0x1F]
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_rsrc_counts_match_pe() {
        assert_eq!(ALL_DIALOGS.len(), 2);
        assert_eq!(DLG_FONT_WARNING.controls.len(), 4);
        assert_eq!(DLG_UCE.controls.len(), 17);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 21);

        assert_eq!(ALL_MENUS.len(), 0);
        assert_eq!(ALL_ACCEL_TABLES.len(), 1);
        assert_eq!(ACCEL_UCE.len(), 8);
        assert_eq!(STRING_TABLE.len(), 96);

        assert_eq!(load_string(300), Some("Unicode"));
        assert_eq!(load_string(403), Some("Sea&rch"));
        assert_eq!(load_string(405), Some("&Reset"));
        assert_eq!(load_string(7001), Some("All"));
        assert_eq!(load_string(10808), Some("Level Two KanJi"));
    }

    #[test]
    fn exact_dlgtemplate_hwnd_order_and_dlu_mapping() {
        let app = WinXpCharmap::new();
        let expected_uce_ids: &[u32] = &[
            107, 104, 103, 102, 119, 129, 130, 700, 701, 201, 202, 131, 132, 133, 141, 105, 100,
        ];
        let actual_ids: Vec<u32> = app
            .dialog_tree
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(actual_ids, expected_uce_ids);

        // Verify strictly increasing sequential HWNDs starting at root_hwnd + 1.
        for (idx, child) in app.dialog_tree.children.iter().enumerate() {
            assert_eq!(child.hwnd, app.dialog_tree.root_hwnd + 1 + idx as u32);
        }

        // Verify exact DLU -> pixel conversion for IDC_SELECT (x=183, y=190, cx=50, cy=14).
        let select_btn = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_SELECT)
            .expect("IDC_SELECT present");
        assert_eq!(
            select_btn.rect,
            DialogBaseUnits::MS_SHELL_DLG_8.map_rect(183, 190, 50, 14)
        );
        assert_eq!(select_btn.class_name, "BUTTON");
        assert_eq!(select_btn.text, "&Select");

        // Verify Dialog 102 ("Message") exact DLGTEMPLATE HWND order.
        let mut app2 = WinXpCharmap::new();
        let warn = app2.open_font_warning_dialog();
        let warn_ids: Vec<u32> = warn.children.iter().map(|c| c.control_id).collect();
        assert_eq!(warn_ids, vec![1, 2, 65535, 1001]);
        assert_eq!(warn.title, "Message");
    }

    #[test]
    fn wm_initdialog_initial_control_states() {
        let app = WinXpCharmap::new();
        assert!(!app.is_control_enabled(IDC_COPY));
        assert!(!app.is_control_enabled(IDC_SEARCH));
        assert!(!app.advanced_view);
        for &id in ADVANCED_CONTROL_IDS {
            assert!(
                !app.is_control_visible(id),
                "advanced control {id} should be hidden initially"
            );
        }
        assert_eq!(app.dialog_tree.get_dlg_item_text(IDC_FONT), Some("Arial"));
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDC_CHARSET),
            Some("Unicode")
        );
        assert_eq!(app.dialog_tree.get_dlg_item_text(IDC_GROUPBY), Some("All"));
    }

    #[test]
    fn wm_command_select_copy_and_advanced_view() {
        let mut app = WinXpCharmap::new();
        // Default selected char is '!' (0x0021).
        assert_eq!(app.selected_char(), Some('!'));
        assert!(app.wm_command(IDC_SELECT, BN_CLICKED));
        assert_eq!(app.dialog_tree.get_dlg_item_text(IDC_STRING), Some("!"));
        assert!(app.is_control_enabled(IDC_COPY));
        assert_eq!(app.clipboard, "!");

        // Move right to '"' (0x0022) and select again.
        assert!(app.wm_accel(IDM_GRID_RIGHT));
        assert_eq!(app.selected_char(), Some('"'));
        assert!(app.wm_command(IDC_SELECT, BN_CLICKED));
        assert_eq!(app.dialog_tree.get_dlg_item_text(IDC_STRING), Some("!\""));
        assert_eq!(app.clipboard, "!\"");

        // Clearing Characters to copy disables Copy button via EN_CHANGE.
        assert!(app.set_characters_to_copy(""));
        assert!(!app.is_control_enabled(IDC_COPY));

        // Toggle Advanced view on: all 9 advanced controls become visible.
        assert!(app.wm_command(IDC_ADVANCED, BN_CLICKED));
        assert!(app.advanced_view);
        for &id in ADVANCED_CONTROL_IDS {
            assert!(app.is_control_visible(id));
        }

        // Toggle Advanced view off: all 9 advanced controls hide again.
        assert!(app.wm_command(IDC_ADVANCED, BN_CLICKED));
        assert!(!app.advanced_view);
        for &id in ADVANCED_CONTROL_IDS {
            assert!(!app.is_control_visible(id));
        }
    }

    #[test]
    fn wm_command_search_goto_unicode_and_symbol_font() {
        let mut app = WinXpCharmap::new();
        assert!(app.wm_command(IDC_ADVANCED, BN_CLICKED));

        // Search for "COPYRIGHT" filters the grid and flips button to "&Reset".
        assert!(app.set_search_query("copyright"));
        assert!(app.is_control_enabled(IDC_SEARCH));
        assert!(app.wm_command(IDC_SEARCH, BN_CLICKED));
        assert!(app.search_active);
        assert_eq!(app.chars, vec!['\u{00A9}']);
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDC_SEARCH),
            Some("&Reset")
        );

        // Clicking Reset restores full charset and disables IDC_SEARCH.
        assert!(app.wm_command(IDC_SEARCH, BN_CLICKED));
        assert!(!app.search_active);
        assert!(!app.is_control_enabled(IDC_SEARCH));
        assert!(app.chars.len() > 100);

        // Go to Unicode "0041" jumps to 'A'.
        assert!(app.set_goto_unicode("0041"));
        assert_eq!(app.selected_char(), Some('A'));
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDC_GOTOUNICODE),
            Some("0041")
        );
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDC_SEARCH),
            Some("&Reset")
        );

        // Selecting a symbol font disables charset, goto unicode, search edit, and group by.
        assert!(app.select_font("Symbol", true));
        assert!(!app.is_control_enabled(IDC_CHARSET));
        assert!(!app.is_control_enabled(IDC_GOTOUNICODE));
        assert!(!app.is_control_enabled(IDC_SEARCH_EDIT));
        assert!(!app.is_control_enabled(IDC_GROUPBY));

        // Selecting a normal font re-enables them.
        assert!(app.select_font("Tahoma", false));
        assert!(app.is_control_enabled(IDC_CHARSET));
        assert!(app.is_control_enabled(IDC_GOTOUNICODE));
        assert!(app.is_control_enabled(IDC_SEARCH_EDIT));
        assert!(app.is_control_enabled(IDC_GROUPBY));
    }

    #[test]
    fn wm_vscroll_help_close_and_font_warning_dialog() {
        let mut app = WinXpCharmap::new();
        assert!(app.wm_vscroll(SB_LINEDOWN, 0));
        assert_eq!(app.scroll_row, 1);
        assert_eq!(app.selected_index, GRID_COLS);

        assert!(app.wm_command(IDC_HELP, BN_CLICKED));
        assert!(app
            .pending_actions
            .contains(&CharmapAction::OpenHelp("charmap.chm")));

        // Font warning dialog (102): check "Do not display this message any more." and click OK.
        app.open_font_warning_dialog();
        assert_eq!(app.font_warning_command(IDC_DONT_SHOW_AGAIN), None);
        assert_eq!(app.font_warning_command(IDOK), Some(IDOK));
        assert!(app.suppress_font_warning);
        assert!(app.font_warning_dialog.is_none());

        // SC_CLOSE closes the dialog and posts quit.
        assert!(app.wm_syscommand(SC_CLOSE));
        assert!(app.closed);
        assert!(app.pending_actions.contains(&CharmapAction::DestroyWindow));
        assert!(app
            .pending_actions
            .contains(&CharmapAction::PostQuitMessage(0)));
    }

    #[test]
    fn font_selector_dropdown_and_warning_dialog_flow() {
        let mut app = WinXpCharmap::new();
        assert!(app.available_fonts().len() >= 10);
        assert_eq!(app.active_font_entry().map(|f| f.face_name), Some("Arial"));

        // Click on IDC_FONT header opens the font dropdown.
        let font_ctrl = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_FONT)
            .expect("IDC_FONT present")
            .rect;
        assert!(app.wm_lbuttondown(font_ctrl.x + 8, font_ctrl.y + 6));
        assert!(app.font_dropdown_open);

        // Navigate down in dropdown with keyboard and confirm with Enter.
        assert!(app.wm_keydown(VK_DOWN, false));
        assert!(app.wm_keydown(VK_RETURN, false));
        assert!(!app.font_dropdown_open);
        assert_eq!(app.font_name, "Courier New");

        // Add a character to Characters to copy, then request font change -> opens warning dialog.
        assert!(app.select_current_char());
        assert!(!app.characters_to_copy().is_empty());
        assert!(app.request_font_change("Tahoma", false));
        assert!(app.font_warning_dialog.is_some());
        assert_eq!(app.font_name, "Courier New");

        // Cancel keeps the previous font.
        assert_eq!(app.font_warning_command(IDCANCEL), Some(IDCANCEL));
        assert!(app.font_warning_dialog.is_none());
        assert_eq!(app.font_name, "Courier New");

        // Request again, check "Do not display this message any more." and click OK -> applies font.
        assert!(app.request_font_change("Tahoma", false));
        assert!(app.font_warning_dialog.is_some());
        assert_eq!(app.font_warning_command(IDC_DONT_SHOW_AGAIN), None);
        assert_eq!(app.font_warning_command(IDOK), Some(IDOK));
        assert!(app.suppress_font_warning);
        assert_eq!(app.font_name, "Tahoma");

        // Subsequent font change applies immediately without opening warning dialog.
        assert!(app.request_font_change("Verdana", false));
        assert!(app.font_warning_dialog.is_none());
        assert_eq!(app.font_name, "Verdana");
    }

    #[test]
    fn unicode_grid_click_zoom_drag_and_double_click() {
        let mut app = WinXpCharmap::new();
        let (c2x, c2y, _, _) = app.cell_rect(2, 0).expect("cell (2,0)");
        let (c5x, c5y, _, _) = app.cell_rect(5, 1).expect("cell (5,1)");

        // Mouse down on cell (2, 0) selects '#' (0x0023) and opens magnified zoom popup.
        assert!(app.wm_lbuttondown(c2x + 4, c2y + 4));
        assert_eq!(app.selected_index, 2);
        assert_eq!(app.selected_char(), Some('#'));
        assert!(app.zoom_popup_active);
        assert!(app.zoom_popup_rect().is_some());
        assert!(app.status_text.contains("U+0023"));
        assert!(app.status_text.contains("NUMBER SIGN"));

        // Dragging to cell (5, 1) smoothly moves selection and keeps zoom active.
        assert!(app.wm_mousemove(c5x + 4, c5y + 4));
        assert_eq!(app.selected_index, GRID_COLS + 5);
        assert!(app.zoom_popup_active);

        // Mouse up dismisses pointer zoom popup.
        assert!(app.wm_lbuttonup(c5x + 4, c5y + 4));
        assert!(!app.zoom_popup_active);
        assert!(app.zoom_popup_rect().is_none());

        // Space toggles keyboard sticky zoom; Escape dismisses it.
        assert!(app.wm_keydown(VK_SPACE, false));
        assert!(app.zoom_popup_active);
        assert!(app.zoom_locked_by_keyboard);
        assert!(app.wm_keydown(VK_ESCAPE, false));
        assert!(!app.zoom_popup_active);

        // Double-clicking cell (2, 0) appends '#' to Characters to copy and copies to clipboard.
        assert!(app.wm_lbuttondblclk(c2x + 4, c2y + 4));
        assert_eq!(app.characters_to_copy(), "#");
        assert_eq!(app.clipboard, "#");
        assert!(app.is_control_enabled(IDC_COPY));
    }

    #[test]
    fn select_copy_clipboard_rtf_and_ctrl_c() {
        let mut app = WinXpCharmap::new();
        // Select '!' then jump to Euro sign and select it too.
        assert!(app.select_current_char());
        let euro_idx = app
            .chars
            .iter()
            .position(|&c| c == '\u{20AC}')
            .expect("Arial includes Euro sign");
        app.selected_index = euro_idx;
        app.update_status_text();
        assert_eq!(app.keystroke_text, "Keystroke: Alt+0128");
        assert!(app.select_current_char());

        assert_eq!(app.characters_to_copy(), "!\u{20AC}");
        assert_eq!(app.clipboard, "!\u{20AC}");
        assert!(app.clipboard_rtf().contains("Arial"));
        assert!(app.clipboard_rtf().contains("\\u8364?"));

        // Clearing disables Copy; Ctrl+C copies currently selected char directly.
        app.clear_characters_to_copy();
        assert!(!app.is_control_enabled(IDC_COPY));
        assert!(app.wm_keydown(VK_C, true));
        assert_eq!(app.clipboard, "\u{20AC}");
    }

    #[test]
    fn search_by_character_name_codepoint_and_subranges() {
        let mut app = WinXpCharmap::new();
        assert!(app.wm_command(IDC_ADVANCED, BN_CLICKED));

        // Search by Unicode character name across extended repertoire.
        assert!(app.set_search_query("euro"));
        assert!(app.wm_command(IDC_SEARCH, BN_CLICKED));
        assert_eq!(app.chars, vec!['\u{20AC}']);

        // Reset and search multi-word query ("greek omega").
        assert!(app.wm_command(IDC_SEARCH, BN_CLICKED));
        assert!(app.set_search_query("greek omega"));
        assert!(app.wm_command(IDC_SEARCH, BN_CLICKED));
        assert_eq!(app.chars, vec!['\u{03A9}', '\u{03C9}']);

        // Reset and search by 4-digit hex codepoint ("221E" -> infinity).
        assert!(app.wm_command(IDC_SEARCH, BN_CLICKED));
        assert!(app.set_search_query("221E"));
        assert!(app.wm_command(IDC_SEARCH, BN_CLICKED));
        assert_eq!(app.chars, vec!['\u{221E}']);
        assert_eq!(lookup_unicode_name('\u{221E}'), "INFINITY");

        // Reset and filter by Unicode Subrange (Greek = 10117).
        assert!(app.wm_command(IDC_SEARCH, BN_CLICKED));
        assert!(app.select_unicode_subrange(10117));
        assert_eq!(app.selected_char(), Some('\u{0391}'));
        assert!(app.chars.contains(&'\u{03C0}'));

        // Switch charset to Windows-1252 and verify Euro and Latin-1 keystrokes.
        assert!(app.select_charset(1252));
        assert!(app.chars.contains(&'\u{20AC}'));
        assert_eq!(
            WinXpCharmap::keystroke_hint('\u{00A9}'),
            Some("Keystroke: Alt+0169".to_string())
        );
    }

    #[test]
    fn scrollbar_and_mousewheel_navigation() {
        let mut app = WinXpCharmap::new();
        assert_eq!(app.scroll_row, 0);
        assert!(app.wm_mousewheel(-120));
        assert_eq!(app.scroll_row, 3);
        assert!(app.wm_mousewheel(120));
        assert_eq!(app.scroll_row, 0);

        let (sx, sy, _, sh) = app.scrollbar_rect();
        // Click down arrow on scrollbar.
        assert!(app.wm_lbuttondown(sx + 4, sy + sh - 4));
        assert_eq!(app.scroll_row, 1);
        // Click up arrow on scrollbar.
        assert!(app.wm_lbuttondown(sx + 4, sy + 4));
        assert_eq!(app.scroll_row, 0);
    }

    #[test]
    fn render_rgba32_grid_zoom_dropdown_and_status_bar() {
        let mut app = WinXpCharmap::new();
        let (w, h) = (460u32, 480u32);
        let base = app.render_rgba32(w, h);
        assert_eq!(base.len(), (w * h * 4) as usize);

        // Selected cell (0,0) has white dotted focus pixel at (+1,+1) and Win32 selection blue (#0A246A) at (+2,+2).
        let (cx, cy, _, _) = app.cell_rect(0, 0).expect("cell (0,0)");
        let focus_off = (((cy + 1) as usize) * (w as usize) + ((cx + 1) as usize)) * 4;
        assert_eq!(&base[focus_off..focus_off + 4], &[0xFF, 0xFF, 0xFF, 0xFF]);
        let off = (((cy + 2) as usize) * (w as usize) + ((cx + 2) as usize)) * 4;
        assert_eq!(&base[off..off + 4], &[0x0A, 0x24, 0x6A, 0xFF]);

        // Activating click-zoom renders white popup with black border over the selected cell.
        assert!(app.click_grid_cell(3, 2));
        let zoomed = app.render_rgba32(w, h);
        assert_ne!(base, zoomed);
        let (zx, zy, _, _) = app.zoom_popup_rect().expect("zoom rect");
        let zoff = ((zy as usize) * (w as usize) + (zx as usize)) * 4;
        assert_eq!(&zoomed[zoff..zoff + 4], &[0x00, 0x00, 0x00, 0xFF]);

        // Opening font dropdown renders dropdown overlay.
        app.open_font_dropdown();
        let with_dd = app.render_rgba32(w, h);
        assert_ne!(zoomed, with_dd);

        // Small and zero viewports never panic.
        assert!(app.render_rgba32(0, 0).is_empty());
        assert_eq!(app.render_rgba32(64, 64).len(), 64 * 64 * 4);
    }

    #[test]
    fn interactive_font_cycle_glyph_zoom_select_copy_and_host_text() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static CALLS: AtomicUsize = AtomicUsize::new(0);
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            text: &str,
            _rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _clip: i32,
        ) {
            if !text.is_empty() {
                CALLS.fetch_add(1, Ordering::SeqCst);
            }
        }
        fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
            (text.len() as i32) * 7
        }

        let mut app = WinXpCharmap::new();
        let (w, h) = (460u32, 480u32);
        let initial_font = app.font_name.clone();
        let frame0 = app.render_rgba32(w, h);

        // 1. Font dropdown open + click item + cycle_font().
        app.toggle_font_dropdown();
        assert!(app.font_dropdown_open);
        let frame_dd = app.render_rgba32(w, h);
        assert_ne!(frame0, frame_dd, "Opening font dropdown must change RGBA32 frame");

        let (dx, dy, _, _) = app.font_dropdown_rect();
        assert!(app.wm_lbuttondown(dx + 20, dy + 1 + FONT_DROPDOWN_ITEM_H + 4));
        assert!(!app.font_dropdown_open);
        assert_ne!(app.font_name, initial_font);
        let font_after_click = app.font_name.clone();
        assert!(app.cycle_font());
        assert_ne!(app.font_name, font_after_click);
        let frame_cycled = app.render_rgba32(w, h);
        assert_ne!(frame0, frame_cycled, "Cycling font must change RGBA32 frame");

        // 2. Click a glyph cell -> selects and displays zoomed preview.
        let (cx, cy, cw, ch) = app.cell_rect(4, 1).expect("cell (4,1)");
        assert!(app.wm_lbuttondown(cx + cw / 2, cy + ch / 2));
        let picked = app.selected_char().expect("selected glyph");
        assert!(app.zoom_popup_active);
        assert!(app.zoom_popup_rect().is_some());
        let frame_zoom = app.render_rgba32(w, h);
        assert_ne!(frame_cycled, frame_zoom, "Glyph zoom popup must change RGBA32 frame");

        // 3. Click Select button -> appends glyph to Characters to copy.
        let sel_rect = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_SELECT)
            .expect("Select button")
            .rect;
        assert!(app.wm_lbuttondown(sel_rect.x + 6, sel_rect.y + 6));
        assert_eq!(app.characters_to_copy(), picked.to_string());
        let frame_selected = app.render_rgba32(w, h);
        assert_ne!(frame_zoom, frame_selected);

        // Pick a second glyph and Select it too.
        assert!(app.click_grid_cell(5, 1));
        let picked2 = app.selected_char().expect("second glyph");
        assert!(app.select_current_char());
        let expected = format!("{picked}{picked2}");
        assert_eq!(app.characters_to_copy(), expected);

        // 4. Click Copy button -> updates clipboard_text and clipboard_rtf.
        let copy_rect = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_COPY)
            .expect("Copy button")
            .rect;
        assert!(app.wm_lbuttondown(copy_rect.x + 6, copy_rect.y + 6));
        assert_eq!(app.clipboard, expected);
        assert!(!app.clipboard_rtf().is_empty());

        // 5. Verify host TrueType text renderer is invoked.
        CALLS.store(0, Ordering::SeqCst);
        let _guard = crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        drop(_guard);
        assert!(
            CALLS.load(Ordering::SeqCst) > 0,
            "winxp_charmap must invoke host text renderer via draw_text_rgba32"
        );
    }

    #[test]
    fn latin1_supplement_and_greek_cells_never_pass_non_ascii_to_host_atlas() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static NON_ASCII_CALLS: AtomicUsize = AtomicUsize::new(0);
        static ASCII_CALLS: AtomicUsize = AtomicUsize::new(0);

        fn strict_ascii_draw(
            buf: &mut [u8],
            stride: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _clip: i32,
        ) {
            if text.chars().any(|c| !(0x20..=0x7E).contains(&(c as u32))) {
                NON_ASCII_CALLS.fetch_add(1, Ordering::SeqCst);
            } else if !text.is_empty() {
                ASCII_CALLS.fetch_add(1, Ordering::SeqCst);
                // Paint a marker pixel so we can verify composed glyphs draw pixels.
                if x >= 0 && y >= 0 && (x as usize) < stride {
                    let off = ((y as usize) * stride + (x as usize)) * 4;
                    if off + 4 <= buf.len() {
                        buf[off..off + 4].copy_from_slice(&rgba);
                    }
                }
            }
        }
        fn strict_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
            (text.chars().count() as i32) * 7
        }

        let app = WinXpCharmap::new();
        let (w, h) = (460u32, 480u32);

        // 1. With host text renderer installed, zero non-ASCII strings reach draw_text_rgba32.
        NON_ASCII_CALLS.store(0, Ordering::SeqCst);
        ASCII_CALLS.store(0, Ordering::SeqCst);
        let _guard =
            crate::ported::text_render::install_host_text_renderer(strict_ascii_draw, strict_measure);
        let host_frame = app.render_rgba32(w, h);
        drop(_guard);

        assert_eq!(
            NON_ASCII_CALLS.load(Ordering::SeqCst),
            0,
            "Character Map must never pass non-ASCII glyphs to the ASCII-only host font atlas"
        );
        assert!(
            ASCII_CALLS.load(Ordering::SeqCst) > 140,
            "ASCII cells and composed Latin-1 base letters must use the host TrueType renderer"
        );

        // 2. Every visible Latin-1 (0xA1..=0xFF) and Greek capital cell must draw foreground pixels.
        let headless_frame = app.render_rgba32(w, h);
        for vis_row in 0..GRID_VISIBLE_ROWS {
            for col in 0..GRID_COLS {
                let idx = vis_row * GRID_COLS + col;
                let Some(&ch) = app.chars.get(idx) else {
                    continue;
                };
                if ch == '\u{00A0}' {
                    continue;
                }
                let (cx, cy, cw, ch_h) = app.cell_rect(col, vis_row).expect("cell rect");
                let has_ink = |frame: &[u8]| -> bool {
                    for py in (cy + 1)..(cy + ch_h - 1) {
                        for px in (cx + 1)..(cx + cw - 1) {
                            let off = ((py as usize) * (w as usize) + (px as usize)) * 4;
                            let px_rgba = &frame[off..off + 4];
                            if px_rgba == [0x00, 0x00, 0x00, 0xFF]
                                || (idx == app.selected_index && px_rgba == [0xFF, 0xFF, 0xFF, 0xFF])
                            {
                                return true;
                            }
                        }
                    }
                    false
                };
                assert!(
                    has_ink(&host_frame),
                    "Cell ({col},{vis_row}) U+{:04X} must draw visible glyph pixels in host mode",
                    ch as u32
                );
                assert!(
                    has_ink(&headless_frame),
                    "Cell ({col},{vis_row}) U+{:04X} must draw visible glyph pixels in headless mode",
                    ch as u32
                );
            }
        }
    }

    #[test]
    fn polish_font_combobox_and_bottom_controls_unclipped() {
        let app = WinXpCharmap::new();
        let (w, h) = (518u32, 366u32);
        let frame = app.render_rgba32(w, h);
        let px_at = |x: i32, y: i32| -> [u8; 4] {
            let off = ((y as usize) * (w as usize) + (x as usize)) * 4;
            [frame[off], frame[off + 1], frame[off + 2], frame[off + 3]]
        };

        // 1. Font combobox has white interior, black font name ink, and right-side dropdown chevron.
        let font_rect = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_FONT)
            .expect("IDC_FONT present")
            .rect;
        assert_eq!(px_at(font_rect.x + 3, font_rect.y + 3), [0xFF, 0xFF, 0xFF, 0xFF]);
        let mut text_ink = 0usize;
        for py in (font_rect.y + 3)..(font_rect.y + 18) {
            for px in (font_rect.x + 5)..(font_rect.x + 60) {
                if px_at(px, py) == [0x00, 0x00, 0x00, 0xFF] {
                    text_ink += 1;
                }
            }
        }
        assert!(text_ink > 10, "Font combobox must draw active font name text");

        let btn_x = font_rect.x + font_rect.w - 2 - 17;
        let btn_y = font_rect.y + 2;
        // Raised button face on dropdown button + black chevron pixel at center.
        assert_eq!(px_at(btn_x + 2, btn_y + 2), [0xD4, 0xD0, 0xC8, 0xFF]);
        assert_eq!(
            px_at(btn_x + 17 / 2, btn_y + (17 - 4) / 2),
            [0x00, 0x00, 0x00, 0xFF]
        );

        // 2. "Characters to copy:" renders unclipped to the left of the white copy edit box.
        let (_, by, _, _) = app.status_bar_rect(w, h);
        assert_eq!(by, 346);
        // Edit box starts at x = 11 + 19*6 + 6 = 131 in headless mode; interior is white.
        assert_eq!(px_at(134, 309), [0xFF, 0xFF, 0xFF, 0xFF]);
        // Colon at the end of "Characters to copy:" (char 18 -> x = 11 + 18*6 = 119..124) has black ink.
        let mut colon_ink = 0usize;
        for py in 308..324 {
            for px in 118..126 {
                if px_at(px, py) == [0x00, 0x00, 0x00, 0xFF] {
                    colon_ink += 1;
                }
            }
        }
        assert!(colon_ink > 0, "Characters to copy: colon must be unclipped");

        // 3. "Advanced view" checkbox (y=330..343) sits completely above status bar (by=346).
        assert_eq!(px_at(GRID_X + 3, 333), [0xFF, 0xFF, 0xFF, 0xFF]);
        let mut adv_ink = 0usize;
        for py in 330..343 {
            for px in (GRID_X + 18)..(GRID_X + 100) {
                if px_at(px, py) == [0x00, 0x00, 0x00, 0xFF] {
                    adv_ink += 1;
                }
            }
        }
        assert!(adv_ink > 20, "Advanced view checkbox label must render unclipped above status bar");
        // Clean face-color margin row at y=344 between checkbox and status bar.
        assert_eq!(px_at(GRID_X + 3, 344), [0xD4, 0xD0, 0xC8, 0xFF]);
    }
}
