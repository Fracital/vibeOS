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
            chars: build_default_charset(0x0021, 0x00FF),
            selected_index: 0,
            scroll_row: 0,
            unicode_min: 0x0021,
            unicode_max: 0xFFFD,
            clipboard: String::new(),
            status_text: String::new(),
            closed: false,
            pending_actions: Vec::new(),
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

    fn update_status_text(&mut self) {
        if let Some(ch) = self.selected_char() {
            let cp = ch as u32;
            self.status_text = format!("U+{:04X}: {}", cp, unicode_char_name(ch));
        } else {
            self.status_text = load_string(400)
                .unwrap_or("No Character Available")
                .to_string();
        }
    }

    /// Selects a font by name (then dispatches `IDC_FONT` / `CBN_SELCHANGE`).
    pub fn select_font(&mut self, face_name: &str, is_symbol: bool) -> bool {
        self.font_name = face_name.to_string();
        self.is_symbol_font = is_symbol;
        self.dialog_tree.set_dlg_item_text(IDC_FONT, face_name);
        self.wm_command(IDC_FONT, CBN_SELCHANGE)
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
        self.dialog_tree.set_dlg_item_text(IDC_GROUPBY, label);
        self.wm_command(IDC_GROUPBY, CBN_SELCHANGE)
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
                self.selected_index = 0;
                self.scroll_row = 0;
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
                    self.chars = build_default_charset(0x0021, 0x00FF);
                    self.selected_index = 0;
                    self.scroll_row = 0;
                }
                self.update_status_text();
                true
            }
            // 130 (0x82): Character set combobox -> CBN_SELCHANGE (0x100625A)
            IDC_CHARSET => {
                if notify_code != CBN_SELCHANGE {
                    return false;
                }
                self.selected_index = 0;
                self.scroll_row = 0;
                self.chars = build_default_charset(0x0021, 0x00FF);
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
                    let base = build_default_charset(0x0021, 0x00FF);
                    self.chars = base
                        .into_iter()
                        .filter(|&ch| {
                            let name = unicode_char_name(ch).to_ascii_uppercase();
                            tokens.iter().all(|tok| name.contains(tok.as_str()))
                        })
                        .collect();
                    self.selected_index = 0;
                    self.scroll_row = 0;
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
                self.selected_index = 0;
                self.scroll_row = 0;
                self.search_active = false;
                self.search_reset_pending = false;
                self.dialog_tree.set_dlg_item_text(IDC_SEARCH_EDIT, "");
                self.dialog_tree.set_dlg_item_text(
                    IDC_SEARCH,
                    load_string(IDS_SEARCH).unwrap_or("Sea&rch"),
                );
                self.set_control_enabled(IDC_SEARCH, false);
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
        self.scroll_row = self.selected_index / GRID_COLS;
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
                Some(IDOK)
            }
            IDCANCEL => {
                self.font_warning_dialog = None;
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
        self.clipboard = text.clone();
        self.pending_actions
            .push(CharmapAction::CopyToClipboard(text));
    }

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        self.dialog_tree
            .render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF])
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

/// Lightweight ASCII/Latin-1 Unicode name table standing in for `GetUName.dll!GetUName`.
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
        'A'..='Z' => format!("LATIN CAPITAL LETTER {}", ch),
        'a'..='z' => format!("LATIN SMALL LETTER {}", ch.to_ascii_uppercase()),
        '\u{00A9}' => "COPYRIGHT SIGN".to_string(),
        '\u{00AE}' => "REGISTERED SIGN".to_string(),
        _ => format!("UNICODE CHARACTER {:04X}", ch as u32),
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
}
