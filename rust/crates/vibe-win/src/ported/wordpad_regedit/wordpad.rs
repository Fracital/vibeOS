//! 1:1 port of Microsoft Windows NT 5.1 `wordpad.exe`
//! (`shell/osshell/accesory/wordpad/`) with Windows 95-XP 6-menu chrome and
//! Windows 7-11 Ribbon chrome.

#![forbid(unsafe_code)]

use crate::ported::text_render::{
    draw_text_rgba32, has_host_text_renderer, measure_text_px, TextStyle,
};

// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/resource.h:ID_FILE_NEW
pub const ID_FILE_NEW: u16 = 0xE100;
pub const ID_FILE_OPEN: u16 = 0xE101;
pub const ID_FILE_SAVE: u16 = 0xE103;
pub const ID_FILE_SAVE_AS: u16 = 0xE104;
pub const ID_FILE_PAGE_SETUP: u16 = 0xE105;
pub const ID_FILE_PRINT: u16 = 0xE107;
pub const ID_FILE_PRINT_PREVIEW: u16 = 0xE109;
pub const ID_APP_EXIT: u16 = 0xE141;

// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/resource.h:ID_EDIT_UNDO
pub const ID_EDIT_UNDO: u16 = 0xE12B;
pub const ID_EDIT_CUT: u16 = 0xE123;
pub const ID_EDIT_COPY: u16 = 0xE122;
pub const ID_EDIT_PASTE: u16 = 0xE125;
pub const ID_EDIT_PASTE_SPECIAL: u16 = 0xE127;
pub const ID_EDIT_CLEAR: u16 = 0xE120;
pub const ID_EDIT_SELECT_ALL: u16 = 0xE12A;
pub const ID_EDIT_FIND: u16 = 0xE124;
pub const ID_EDIT_REPEAT: u16 = 0xE128;
pub const ID_EDIT_REPLACE: u16 = 0xE129;

// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/resource.h:ID_VIEW_TOOLBAR
pub const ID_VIEW_TOOLBAR: u16 = 0xE800;
pub const ID_VIEW_FORMATBAR: u16 = 0x8001;
pub const ID_VIEW_RULER: u16 = 0x8002;
pub const ID_VIEW_STATUS_BAR: u16 = 0xE801;
pub const ID_VIEW_OPTIONS: u16 = 0x8003;

// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/resource.h:ID_INSERT_DATE_TIME
pub const ID_INSERT_DATE_TIME: u16 = 0x8010;
pub const ID_OLE_INSERT_NEW: u16 = 0xE200;

// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/resource.h:ID_FORMAT_FONT
pub const ID_FORMAT_FONT: u16 = 0x8020;
pub const ID_FORMAT_BULLET: u16 = 0x8021;
pub const ID_FORMAT_PARAGRAPH: u16 = 0x8022;
pub const ID_FORMAT_TABS: u16 = 0x8023;
pub const ID_CHAR_BOLD: u16 = 0x8024;
pub const ID_CHAR_ITALIC: u16 = 0x8025;
pub const ID_CHAR_UNDERLINE: u16 = 0x8026;
pub const ID_CHAR_COLOR: u16 = 0x8027;
pub const ID_PARA_LEFT: u16 = 0x8028;
pub const ID_PARA_CENTER: u16 = 0x8029;
pub const ID_PARA_RIGHT: u16 = 0x802A;
pub const ID_CHAR_STRIKETHROUGH: u16 = 0x802B;

// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/resource.h:ID_HELP_FINDER
pub const ID_HELP_FINDER: u16 = 0xE146;
pub const ID_APP_ABOUT: u16 = 0xE140;

pub const VK_F3: u16 = 0x72;
pub const VK_DELETE: u16 = 0x2E;

pub const TWIPS_PER_INCH: i32 = 1440;
pub const DEFAULT_RULER_INCHES: u8 = 6;
pub const DEFAULT_FONT_FAMILY: &str = "Times New Roman";
pub const DEFAULT_FONT_PT: u16 = 10;
pub const DEFAULT_TEXT_COLOR: u32 = 0x000000;

/// Axis-aligned rectangle in client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UiRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl UiRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        self.w > 0
            && self.h > 0
            && px >= self.x
            && px < self.x + self.w
            && py >= self.y
            && py < self.y + self.h
    }

    pub const fn inset(self, dx: i32, dy: i32) -> Self {
        let nw = self.w - dx * 2;
        let nh = self.h - dy * 2;
        Self {
            x: self.x + dx,
            y: self.y + dy,
            w: if nw > 0 { nw } else { 0 },
            h: if nh > 0 { nh } else { 0 },
        }
    }
}

/// Effective rendered glyph height in logical pixels for a `TextStyle`.
pub fn effective_glyph_height(style: TextStyle) -> i32 {
    if has_host_text_renderer() {
        (style.size_px.round() as i32).max(8)
    } else {
        let scale = if style.size_px <= 14.0 {
            1
        } else if style.size_px <= 22.0 {
            2
        } else {
            ((style.size_px / 9.0).round() as i32).max(1)
        };
        7 * scale
    }
}

/// Baseline distance from the top of a glyph cell (80% ascent, 20% descent).
pub fn font_baseline_offset(style: TextStyle) -> i32 {
    let h = effective_glyph_height(style);
    ((h * 4 + 2) / 5).max(1)
}

/// Exact top-of-text Y coordinate to vertically center single-line text inside `[box_y, box_y + box_h)`.
/// Never clips above `box_y`.
pub fn centered_text_y(box_y: i32, box_h: i32, style: TextStyle) -> i32 {
    let gh = effective_glyph_height(style);
    box_y + ((box_h - gh) / 2).max(0)
}

/// Exact left-edge X coordinate for horizontally aligning text inside `[box_x, box_x + box_w)`.
/// Never clips to the left of `box_x + pad_x`.
pub fn aligned_text_x(
    box_x: i32,
    box_w: i32,
    text_w: i32,
    align: ParagraphAlignment,
    pad_x: i32,
) -> i32 {
    let inner_x = box_x + pad_x;
    let inner_w = (box_w - pad_x * 2).max(0);
    match align {
        ParagraphAlignment::Left => inner_x,
        ParagraphAlignment::Center => inner_x + ((inner_w - text_w) / 2).max(0),
        ParagraphAlignment::Right => inner_x + (inner_w - text_w).max(0),
    }
}

/// Strip Win32 `&` mnemonic markers from menu titles (`"F&ormat"` -> `"Format"`, `"&&"` -> `"&"`).
pub fn strip_mnemonic_ampersands(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    let mut chars = label.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '&' {
            if let Some(&next) = chars.peek() {
                if next == '&' {
                    out.push('&');
                    chars.next();
                }
            }
        } else {
            out.push(ch);
        }
    }
    out
}

/// Convert WordPad character formatting into a `TextStyle` for measurement and rendering.
pub fn char_format_to_text_style(fmt: &CharFormat) -> TextStyle {
    let size_px = ((fmt.font_pt as f32) * 96.0 / 72.0).clamp(8.0, 96.0);
    let mono = fmt.font_family.eq_ignore_ascii_case("Courier New")
        || fmt.font_family.eq_ignore_ascii_case("Consolas")
        || fmt.font_family.eq_ignore_ascii_case("Lucida Console");
    TextStyle::new(size_px, fmt.bold, fmt.italic, mono)
}

/// Top-level chrome edition for WordPad.
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/mainfrm.cpp:CMainFrame::OnCreate
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WordPadChromeMode {
    /// Windows 95, 98, Me, 2000, XP, Vista: 6-menu bar + Standard + Formatting toolbars + Ruler.
    ClassicMenuBar,
    /// Windows 7, 8, 10, 11: 3-tab Ribbon (`File | Home | View`) + Quick Access + Ruler.
    Ribbon,
}

/// Single menu item inside a WordPad popup menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WordPadMenuItem {
    Command {
        id: u16,
        label: &'static str,
        accelerator: &'static str,
    },
    Separator,
}

/// Top-level popup menu specification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WordPadMenuPopup {
    pub title: &'static str,
    pub items: &'static [WordPadMenuItem],
}

const FILE_MENU_ITEMS: &[WordPadMenuItem] = &[
    WordPadMenuItem::Command { id: ID_FILE_NEW, label: "&New...", accelerator: "Ctrl+N" },
    WordPadMenuItem::Command { id: ID_FILE_OPEN, label: "&Open...", accelerator: "Ctrl+O" },
    WordPadMenuItem::Command { id: ID_FILE_SAVE, label: "&Save", accelerator: "Ctrl+S" },
    WordPadMenuItem::Command { id: ID_FILE_SAVE_AS, label: "Save &As...", accelerator: "" },
    WordPadMenuItem::Separator,
    WordPadMenuItem::Command { id: ID_FILE_PRINT, label: "&Print...", accelerator: "Ctrl+P" },
    WordPadMenuItem::Command { id: ID_FILE_PRINT_PREVIEW, label: "Print Pre&view", accelerator: "" },
    WordPadMenuItem::Command { id: ID_FILE_PAGE_SETUP, label: "Page Set&up...", accelerator: "" },
    WordPadMenuItem::Separator,
    WordPadMenuItem::Command { id: ID_APP_EXIT, label: "E&xit", accelerator: "" },
];

const EDIT_MENU_ITEMS: &[WordPadMenuItem] = &[
    WordPadMenuItem::Command { id: ID_EDIT_UNDO, label: "&Undo", accelerator: "Ctrl+Z" },
    WordPadMenuItem::Separator,
    WordPadMenuItem::Command { id: ID_EDIT_CUT, label: "Cu&t", accelerator: "Ctrl+X" },
    WordPadMenuItem::Command { id: ID_EDIT_COPY, label: "&Copy", accelerator: "Ctrl+C" },
    WordPadMenuItem::Command { id: ID_EDIT_PASTE, label: "&Paste", accelerator: "Ctrl+V" },
    WordPadMenuItem::Command { id: ID_EDIT_PASTE_SPECIAL, label: "Paste &Special...", accelerator: "" },
    WordPadMenuItem::Command { id: ID_EDIT_CLEAR, label: "Cle&ar", accelerator: "Del" },
    WordPadMenuItem::Command { id: ID_EDIT_SELECT_ALL, label: "Select A&ll", accelerator: "Ctrl+A" },
    WordPadMenuItem::Separator,
    WordPadMenuItem::Command { id: ID_EDIT_FIND, label: "&Find...", accelerator: "Ctrl+F" },
    WordPadMenuItem::Command { id: ID_EDIT_REPEAT, label: "Find &Next", accelerator: "F3" },
    WordPadMenuItem::Command { id: ID_EDIT_REPLACE, label: "R&eplace...", accelerator: "Ctrl+H" },
];

const VIEW_MENU_ITEMS: &[WordPadMenuItem] = &[
    WordPadMenuItem::Command { id: ID_VIEW_TOOLBAR, label: "&Toolbar", accelerator: "" },
    WordPadMenuItem::Command { id: ID_VIEW_FORMATBAR, label: "&Format Bar", accelerator: "" },
    WordPadMenuItem::Command { id: ID_VIEW_RULER, label: "&Ruler", accelerator: "" },
    WordPadMenuItem::Command { id: ID_VIEW_STATUS_BAR, label: "&Status Bar", accelerator: "" },
    WordPadMenuItem::Separator,
    WordPadMenuItem::Command { id: ID_VIEW_OPTIONS, label: "&Options...", accelerator: "" },
];

const INSERT_MENU_ITEMS: &[WordPadMenuItem] = &[
    WordPadMenuItem::Command { id: ID_INSERT_DATE_TIME, label: "&Date and Time...", accelerator: "" },
    WordPadMenuItem::Command { id: ID_OLE_INSERT_NEW, label: "&Object...", accelerator: "" },
];

const FORMAT_MENU_ITEMS: &[WordPadMenuItem] = &[
    WordPadMenuItem::Command { id: ID_FORMAT_FONT, label: "&Font...", accelerator: "" },
    WordPadMenuItem::Command { id: ID_FORMAT_BULLET, label: "&Bullet Style", accelerator: "" },
    WordPadMenuItem::Command { id: ID_FORMAT_PARAGRAPH, label: "&Paragraph...", accelerator: "" },
    WordPadMenuItem::Command { id: ID_FORMAT_TABS, label: "&Tabs...", accelerator: "" },
];

const HELP_MENU_ITEMS: &[WordPadMenuItem] = &[
    WordPadMenuItem::Command { id: ID_HELP_FINDER, label: "&Help Topics", accelerator: "" },
    WordPadMenuItem::Separator,
    WordPadMenuItem::Command { id: ID_APP_ABOUT, label: "&About WordPad", accelerator: "" },
];

/// Exact 6-menu bar for Windows 95-XP WordPad (`File | Edit | View | Insert | Format | Help`).
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/wordpad.rc:IDR_MAINFRAME
pub const WORDPAD_CLASSIC_MENUBAR: &[WordPadMenuPopup] = &[
    WordPadMenuPopup { title: "&File", items: FILE_MENU_ITEMS },
    WordPadMenuPopup { title: "&Edit", items: EDIT_MENU_ITEMS },
    WordPadMenuPopup { title: "&View", items: VIEW_MENU_ITEMS },
    WordPadMenuPopup { title: "&Insert", items: INSERT_MENU_ITEMS },
    WordPadMenuPopup { title: "F&ormat", items: FORMAT_MENU_ITEMS },
    WordPadMenuPopup { title: "&Help", items: HELP_MENU_ITEMS },
];

/// Exact 3-tab Ribbon bar for Windows 7-11 WordPad (`File | Home | View`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WordPadRibbonTab {
    File,
    Home,
    View,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WordPadRibbonTabSpec {
    pub tab: WordPadRibbonTab,
    pub label: &'static str,
    pub groups: &'static [&'static str],
}

pub const WORDPAD_RIBBON_TABS: &[WordPadRibbonTabSpec] = &[
    WordPadRibbonTabSpec {
        tab: WordPadRibbonTab::File,
        label: "File",
        groups: &["New", "Open", "Save", "Save as", "Print", "Page setup", "Exit"],
    },
    WordPadRibbonTabSpec {
        tab: WordPadRibbonTab::Home,
        label: "Home",
        groups: &["Clipboard", "Font", "Paragraph", "Insert", "Editing"],
    },
    WordPadRibbonTabSpec {
        tab: WordPadRibbonTab::View,
        label: "View",
        groups: &["Zoom", "Show or hide", "Settings"],
    },
];

/// Standard Toolbar button identifier.
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/mainfrm.cpp:buttons
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StandardToolbarAction {
    New,
    Open,
    Save,
    Print,
    Find,
    Cut,
    Copy,
    Paste,
    Undo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StandardToolbarButton {
    pub action: StandardToolbarAction,
    pub command_id: u16,
    pub label: &'static str,
    pub separator_after: bool,
}

/// Exact Standard Toolbar buttons (`New`, `Open`, `Save`, `Print`, `Find`, `Cut`, `Copy`, `Paste`, `Undo`).
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/mainfrm.cpp:CMainFrame::CreateToolBar
pub const STANDARD_TOOLBAR_BUTTONS: &[StandardToolbarButton] = &[
    StandardToolbarButton { action: StandardToolbarAction::New, command_id: ID_FILE_NEW, label: "New", separator_after: false },
    StandardToolbarButton { action: StandardToolbarAction::Open, command_id: ID_FILE_OPEN, label: "Open", separator_after: false },
    StandardToolbarButton { action: StandardToolbarAction::Save, command_id: ID_FILE_SAVE, label: "Save", separator_after: true },
    StandardToolbarButton { action: StandardToolbarAction::Print, command_id: ID_FILE_PRINT, label: "Print", separator_after: true },
    StandardToolbarButton { action: StandardToolbarAction::Find, command_id: ID_EDIT_FIND, label: "Find", separator_after: true },
    StandardToolbarButton { action: StandardToolbarAction::Cut, command_id: ID_EDIT_CUT, label: "Cut", separator_after: false },
    StandardToolbarButton { action: StandardToolbarAction::Copy, command_id: ID_EDIT_COPY, label: "Copy", separator_after: false },
    StandardToolbarButton { action: StandardToolbarAction::Paste, command_id: ID_EDIT_PASTE, label: "Paste", separator_after: true },
    StandardToolbarButton { action: StandardToolbarAction::Undo, command_id: ID_EDIT_UNDO, label: "Undo", separator_after: false },
];

/// Formatting Toolbar control kind.
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/formatba.cpp:CFormatBar::OnCreate
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FormatToolbarControl {
    FontFamilyCombo,
    FontSizeCombo,
    Bold,
    Italic,
    Underline,
    Strikethrough,
    TextColor,
    AlignLeft,
    AlignCenter,
    AlignRight,
    Bullets,
}

pub const FORMAT_TOOLBAR_CONTROLS: &[FormatToolbarControl] = &[
    FormatToolbarControl::FontFamilyCombo,
    FormatToolbarControl::FontSizeCombo,
    FormatToolbarControl::Bold,
    FormatToolbarControl::Italic,
    FormatToolbarControl::Underline,
    FormatToolbarControl::Strikethrough,
    FormatToolbarControl::TextColor,
    FormatToolbarControl::AlignLeft,
    FormatToolbarControl::AlignCenter,
    FormatToolbarControl::AlignRight,
    FormatToolbarControl::Bullets,
];

/// Available font families in the Formatting Toolbar selector.
pub const WORDPAD_FONT_FAMILIES: &[&str] = &[
    "Times New Roman",
    "Arial",
    "Courier New",
    "Tahoma",
    "Segoe UI",
    "Calibri",
    "Verdana",
    "Georgia",
];

/// Standard point sizes in the Formatting Toolbar selector.
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/formatba.cpp:nFontSizes
pub const WORDPAD_FONT_SIZES: &[u16] = &[
    8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72,
];

/// Standard 16-color palette used by WordPad's text color dropdown.
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/colorlis.cpp:CColorMenu::GetColor
pub const WORDPAD_COLOR_PALETTE: &[(&str, u32)] = &[
    ("Black", 0x000000),
    ("Maroon", 0x800000),
    ("Green", 0x008000),
    ("Olive", 0x808000),
    ("Navy", 0x000080),
    ("Purple", 0x800080),
    ("Teal", 0x008080),
    ("Gray", 0x808080),
    ("Silver", 0xC0C0C0),
    ("Red", 0xFF0000),
    ("Lime", 0x00FF00),
    ("Yellow", 0xFFFF00),
    ("Blue", 0x0000FF),
    ("Fuchsia", 0xFF00FF),
    ("Aqua", 0x00FFFF),
    ("White", 0xFFFFFF),
];

/// Translate keyboard accelerator to WordPad command ID.
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/wordpad.rc:IDR_MAINFRAME
pub fn translate_wordpad_accelerator(vk: u16, ctrl: bool, shift: bool, alt: bool) -> Option<u16> {
    if alt {
        return None;
    }
    if ctrl && !shift {
        return match vk {
            0x4E => Some(ID_FILE_NEW),
            0x4F => Some(ID_FILE_OPEN),
            0x53 => Some(ID_FILE_SAVE),
            0x50 => Some(ID_FILE_PRINT),
            0x5A => Some(ID_EDIT_UNDO),
            0x58 => Some(ID_EDIT_CUT),
            0x43 => Some(ID_EDIT_COPY),
            0x56 => Some(ID_EDIT_PASTE),
            0x41 => Some(ID_EDIT_SELECT_ALL),
            0x46 => Some(ID_EDIT_FIND),
            0x48 => Some(ID_EDIT_REPLACE),
            0x42 => Some(ID_CHAR_BOLD),
            0x49 => Some(ID_CHAR_ITALIC),
            0x55 => Some(ID_CHAR_UNDERLINE),
            0x4C => Some(ID_PARA_LEFT),
            0x45 => Some(ID_PARA_CENTER),
            0x52 => Some(ID_PARA_RIGHT),
            _ => None,
        };
    }
    if !ctrl && !shift {
        return match vk {
            VK_F3 => Some(ID_EDIT_REPEAT),
            VK_DELETE => Some(ID_EDIT_CLEAR),
            _ => None,
        };
    }
    None
}

/// Inch ruler tick classification.
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/ruler.cpp:CRulerBar::DrawFace
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RulerTickKind {
    InchNumber(u8),
    HalfInch,
    QuarterInch,
    EighthInch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RulerTick {
    pub eighth_index: u16,
    pub twips: i32,
    pub kind: RulerTickKind,
}

/// WordPad horizontal inch ruler (`0..6 in` by default).
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/ruler.cpp:CRulerBar
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RulerState {
    pub width_inches: u8,
    pub first_line_indent_twips: i32,
    pub left_indent_twips: i32,
    pub right_indent_twips: i32,
    pub tab_stops_twips: Vec<i32>,
}

impl Default for RulerState {
    fn default() -> Self {
        Self::new(DEFAULT_RULER_INCHES)
    }
}

impl RulerState {
    pub fn new(width_inches: u8) -> Self {
        let clamped = width_inches.max(1);
        Self {
            width_inches: clamped,
            first_line_indent_twips: 0,
            left_indent_twips: 0,
            right_indent_twips: (clamped as i32) * TWIPS_PER_INCH,
            tab_stops_twips: Vec::new(),
        }
    }

    /// Generate all eighth-inch ticks from `0` through `width_inches` inclusive.
    pub fn ticks(&self) -> Vec<RulerTick> {
        let total_eighths = (self.width_inches as u16) * 8;
        let mut out = Vec::with_capacity(total_eighths as usize + 1);
        for i in 0..=total_eighths {
            let twips = (i as i32) * (TWIPS_PER_INCH / 8);
            let kind = if i % 8 == 0 {
                RulerTickKind::InchNumber((i / 8) as u8)
            } else if i % 4 == 0 {
                RulerTickKind::HalfInch
            } else if i % 2 == 0 {
                RulerTickKind::QuarterInch
            } else {
                RulerTickKind::EighthInch
            };
            out.push(RulerTick { eighth_index: i, twips, kind });
        }
        out
    }

    pub fn add_tab_stop(&mut self, twips: i32) {
        let max_twips = (self.width_inches as i32) * TWIPS_PER_INCH;
        let clamped = twips.clamp(0, max_twips);
        if !self.tab_stops_twips.contains(&clamped) {
            self.tab_stops_twips.push(clamped);
            self.tab_stops_twips.sort_unstable();
        }
    }

    pub fn clear_tab_stops(&mut self) {
        self.tab_stops_twips.clear();
    }
}

/// Paragraph horizontal alignment.
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/wordpvw.cpp:CWordPadView::OnParaAlign
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParagraphAlignment {
    Left,
    Center,
    Right,
}

/// Character formatting attributes applied to runs or the active caret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CharFormat {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strikethrough: bool,
    pub font_family: String,
    pub font_pt: u16,
    pub color: u32,
}

impl Default for CharFormat {
    fn default() -> Self {
        Self {
            bold: false,
            italic: false,
            underline: false,
            strikethrough: false,
            font_family: DEFAULT_FONT_FAMILY.to_string(),
            font_pt: DEFAULT_FONT_PT,
            color: DEFAULT_TEXT_COLOR,
        }
    }
}

/// A contiguous styled text span inside a WordPad paragraph.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StyledRun {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strikethrough: bool,
    pub font_family: String,
    pub font_pt: u16,
    pub color: u32,
}

impl StyledRun {
    pub fn new(text: impl Into<String>, fmt: &CharFormat) -> Self {
        Self {
            text: text.into(),
            bold: fmt.bold,
            italic: fmt.italic,
            underline: fmt.underline,
            strikethrough: fmt.strikethrough,
            font_family: fmt.font_family.clone(),
            font_pt: fmt.font_pt,
            color: fmt.color,
        }
    }

    pub fn format(&self) -> CharFormat {
        CharFormat {
            bold: self.bold,
            italic: self.italic,
            underline: self.underline,
            strikethrough: self.strikethrough,
            font_family: self.font_family.clone(),
            font_pt: self.font_pt,
            color: self.color,
        }
    }

    pub fn same_style(&self, other: &Self) -> bool {
        self.bold == other.bold
            && self.italic == other.italic
            && self.underline == other.underline
            && self.strikethrough == other.strikethrough
            && self.font_pt == other.font_pt
            && self.color == other.color
            && self.font_family == other.font_family
    }
}

/// A single paragraph in a WordPad document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paragraph {
    pub runs: Vec<StyledRun>,
    pub alignment: ParagraphAlignment,
    pub bulleted: bool,
    pub left_indent_twips: i32,
    pub first_line_indent_twips: i32,
}

impl Default for Paragraph {
    fn default() -> Self {
        Self {
            runs: Vec::new(),
            alignment: ParagraphAlignment::Left,
            bulleted: false,
            left_indent_twips: 0,
            first_line_indent_twips: 0,
        }
    }
}

impl Paragraph {
    pub fn plain_text(&self) -> String {
        let mut s = String::new();
        for run in &self.runs {
            s.push_str(&run.text);
        }
        s
    }

    pub fn char_len(&self) -> usize {
        self.runs.iter().map(|r| r.text.chars().count()).sum()
    }

    /// Merge adjacent runs with identical formatting and drop empty runs.
    pub fn normalize(&mut self) {
        let mut merged: Vec<StyledRun> = Vec::with_capacity(self.runs.len());
        for run in self.runs.drain(..) {
            if run.text.is_empty() {
                continue;
            }
            if let Some(last) = merged.last_mut() {
                if last.same_style(&run) {
                    last.text.push_str(&run.text);
                    continue;
                }
            }
            merged.push(run);
        }
        self.runs = merged;
    }
}

/// Flat character offset selection range (`start <= end` after normalization).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SelectionRange {
    pub start: usize,
    pub end: usize,
}

impl SelectionRange {
    pub const fn collapsed(pos: usize) -> Self {
        Self { start: pos, end: pos }
    }

    pub const fn normalized(self) -> Self {
        if self.start <= self.end {
            self
        } else {
            Self { start: self.end, end: self.start }
        }
    }

    pub const fn is_empty(self) -> bool {
        self.start == self.end
    }
}

/// Find/Replace query options matching `CFindReplaceDialog`.
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/wordpvw.cpp:CWordPadView::OnFindNext
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct WordPadFindOptions {
    pub query: String,
    pub replacement: String,
    pub match_case: bool,
    pub whole_word: bool,
}

/// Date/Time formats offered by WordPad's Insert Date and Time dialog.
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/datedial.cpp:CDateDialog::OnInitDialog
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DateTimeFormat {
    ShortDate,
    LongDate,
    MonthDayYear,
    Time12Hour,
    Time24Hour,
    IsoDate,
}

/// Format a fixed wall-clock timestamp into a WordPad Date/Time string.
pub fn format_date_time(
    fmt: DateTimeFormat,
    year: u16,
    month: u8,
    day: u8,
    hour: u8,
    minute: u8,
    second: u8,
) -> String {
    const MONTHS: [&str; 12] = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    ];
    let month_name = MONTHS.get(month.saturating_sub(1) as usize).copied().unwrap_or("January");
    match fmt {
        DateTimeFormat::ShortDate => format!("{month}/{day}/{year}"),
        DateTimeFormat::LongDate => format!("{month_name} {day}, {year}"),
        DateTimeFormat::MonthDayYear => format!("{month:02}/{day:02}/{year}"),
        DateTimeFormat::Time12Hour => {
            let (h12, ampm) = if hour == 0 {
                (12, "AM")
            } else if hour < 12 {
                (hour, "AM")
            } else if hour == 12 {
                (12, "PM")
            } else {
                (hour - 12, "PM")
            };
            format!("{h12}:{minute:02}:{second:02} {ampm}")
        }
        DateTimeFormat::Time24Hour => format!("{hour:02}:{minute:02}:{second:02}"),
        DateTimeFormat::IsoDate => format!("{year:04}-{month:02}-{day:02}"),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct UndoSnapshot {
    paragraphs: Vec<Paragraph>,
    selection: SelectionRange,
    active_format: CharFormat,
}

/// Computed client layout for a WordPad window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WordPadLayout {
    pub menu_or_ribbon: UiRect,
    pub standard_toolbar: Option<UiRect>,
    pub format_toolbar: Option<UiRect>,
    pub ruler: Option<UiRect>,
    pub editor: UiRect,
    pub status_bar: Option<UiRect>,
}

/// Complete state machine for NT 5.1 / Win 7-11 WordPad.
// PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/wordpdoc.cpp:CWordPadDoc
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WordPadState {
    pub chrome_mode: WordPadChromeMode,
    pub active_ribbon_tab: WordPadRibbonTab,
    pub show_toolbar: bool,
    pub show_formatbar: bool,
    pub show_ruler: bool,
    pub show_status_bar: bool,
    pub document_name: String,
    pub dirty: bool,
    pub paragraphs: Vec<Paragraph>,
    pub selection: SelectionRange,
    pub active_format: CharFormat,
    pub ruler: RulerState,
    pub clipboard_runs: Vec<StyledRun>,
    pub find_options: WordPadFindOptions,
    pub status_text: String,
    undo_stack: Vec<UndoSnapshot>,
}

impl Default for WordPadState {
    fn default() -> Self {
        Self::new(WordPadChromeMode::ClassicMenuBar)
    }
}

impl WordPadState {
    pub fn new(chrome_mode: WordPadChromeMode) -> Self {
        Self {
            chrome_mode,
            active_ribbon_tab: WordPadRibbonTab::Home,
            show_toolbar: true,
            show_formatbar: true,
            show_ruler: true,
            show_status_bar: true,
            document_name: "Document".to_string(),
            dirty: false,
            paragraphs: vec![Paragraph::default()],
            selection: SelectionRange::collapsed(0),
            active_format: CharFormat::default(),
            ruler: RulerState::default(),
            clipboard_runs: Vec::new(),
            find_options: WordPadFindOptions::default(),
            status_text: "For Help, press F1".to_string(),
            undo_stack: Vec::new(),
        }
    }

    /// Window caption matching `wordpad.exe` (`Document - WordPad`).
    pub fn window_title(&self) -> String {
        format!("{} - WordPad", self.document_name)
    }

    /// Returns the classic 6-menu titles or Ribbon 3-tab labels depending on chrome mode.
    pub fn top_bar_labels(&self) -> Vec<&'static str> {
        match self.chrome_mode {
            WordPadChromeMode::ClassicMenuBar => {
                WORDPAD_CLASSIC_MENUBAR.iter().map(|m| m.title).collect()
            }
            WordPadChromeMode::Ribbon => {
                WORDPAD_RIBBON_TABS.iter().map(|t| t.label).collect()
            }
        }
    }

    /// Compute client-space layout rectangles for the active chrome mode.
    pub fn compute_layout(&self, width: i32, height: i32) -> WordPadLayout {
        let mut y = 0;
        let menu_or_ribbon = match self.chrome_mode {
            WordPadChromeMode::ClassicMenuBar => {
                let r = UiRect::new(0, y, width, 20);
                y += 20;
                r
            }
            WordPadChromeMode::Ribbon => {
                let r = UiRect::new(0, y, width, 116);
                y += 116;
                r
            }
        };

        let standard_toolbar = if self.chrome_mode == WordPadChromeMode::ClassicMenuBar && self.show_toolbar {
            let r = UiRect::new(0, y, width, 26);
            y += 26;
            Some(r)
        } else {
            None
        };

        let format_toolbar = if self.chrome_mode == WordPadChromeMode::ClassicMenuBar && self.show_formatbar {
            let r = UiRect::new(0, y, width, 26);
            y += 26;
            Some(r)
        } else {
            None
        };

        let ruler = if self.show_ruler {
            let r = UiRect::new(0, y, width, 22);
            y += 22;
            Some(r)
        } else {
            None
        };

        let status_h = if self.show_status_bar { 20 } else { 0 };
        let editor_h = (height - y - status_h).max(0);
        let editor = UiRect::new(0, y, width, editor_h);
        let status_bar = if self.show_status_bar {
            Some(UiRect::new(0, y + editor_h, width, status_h))
        } else {
            None
        };

        WordPadLayout {
            menu_or_ribbon,
            standard_toolbar,
            format_toolbar,
            ruler,
            editor,
            status_bar,
        }
    }

    /// Total document length in Unicode scalar values (counting `\n` between paragraphs).
    pub fn total_char_len(&self) -> usize {
        if self.paragraphs.is_empty() {
            return 0;
        }
        let text_chars: usize = self.paragraphs.iter().map(Paragraph::char_len).sum();
        text_chars + (self.paragraphs.len() - 1)
    }

    /// Plain text view of the entire document (`\n` separates paragraphs).
    pub fn plain_text(&self) -> String {
        let mut out = String::new();
        for (idx, p) in self.paragraphs.iter().enumerate() {
            if idx > 0 {
                out.push('\n');
            }
            out.push_str(&p.plain_text());
        }
        out
    }

    fn push_undo(&mut self) {
        if self.undo_stack.len() >= 64 {
            self.undo_stack.remove(0);
        }
        self.undo_stack.push(UndoSnapshot {
            paragraphs: self.paragraphs.clone(),
            selection: self.selection,
            active_format: self.active_format.clone(),
        });
    }

    /// Undo the previous document mutation.
    pub fn undo(&mut self) -> bool {
        if let Some(snap) = self.undo_stack.pop() {
            self.paragraphs = snap.paragraphs;
            self.selection = snap.selection;
            self.active_format = snap.active_format;
            self.dirty = true;
            true
        } else {
            false
        }
    }

    /// Reset to a blank document (`File -> New`).
    pub fn file_new(&mut self) {
        self.paragraphs = vec![Paragraph::default()];
        self.selection = SelectionRange::collapsed(0);
        self.active_format = CharFormat::default();
        self.document_name = "Document".to_string();
        self.dirty = false;
        self.undo_stack.clear();
    }

    /// Select a character range clamped to document bounds.
    pub fn select(&mut self, start: usize, end: usize) {
        let max = self.total_char_len();
        self.selection = SelectionRange {
            start: start.min(max),
            end: end.min(max),
        }
        .normalized();
        self.sync_active_format_from_caret();
    }

    pub fn select_all(&mut self) {
        let max = self.total_char_len();
        self.selection = SelectionRange { start: 0, end: max };
        self.sync_active_format_from_caret();
    }

    /// Map a flat character offset to `(paragraph_index, offset_in_paragraph)`.
    fn locate_offset(&self, offset: usize) -> (usize, usize) {
        let mut rem = offset;
        for (idx, p) in self.paragraphs.iter().enumerate() {
            let len = p.char_len();
            if rem <= len {
                return (idx, rem);
            }
            rem -= len + 1;
        }
        let last = self.paragraphs.len().saturating_sub(1);
        let len = self.paragraphs.get(last).map_or(0, Paragraph::char_len);
        (last, len)
    }

    fn flat_offset_of(&self, para_index: usize, col: usize) -> usize {
        let mut acc = 0usize;
        for (idx, p) in self.paragraphs.iter().enumerate() {
            if idx == para_index {
                return acc + col.min(p.char_len());
            }
            acc += p.char_len() + 1;
        }
        self.total_char_len()
    }

    fn sync_active_format_from_caret(&mut self) {
        let sel = self.selection.normalized();
        let (p_idx, p_off) = self.locate_offset(sel.start);
        if let Some(p) = self.paragraphs.get(p_idx) {
            let mut acc = 0usize;
            for run in &p.runs {
                let rlen = run.text.chars().count();
                if rlen == 0 {
                    continue;
                }
                let matches = if sel.is_empty() {
                    if p_off == 0 {
                        true
                    } else {
                        p_off <= acc + rlen
                    }
                } else {
                    p_off < acc + rlen
                };
                if matches {
                    self.active_format = run.format();
                    return;
                }
                acc += rlen;
            }
        }
    }

    /// Insert text (supporting `\n` paragraph breaks) at the current selection.
    pub fn insert_text(&mut self, text: &str) {
        self.push_undo();
        if !self.selection.is_empty() {
            self.delete_selection_internal();
        }
        let fmt = self.active_format.clone();
        let normalized_text = text.replace("\r\n", "\n");
        let parts: Vec<&str> = normalized_text.split('\n').collect();
        let (p_idx, p_off) = self.locate_offset(self.selection.start);
        let (before, after) = split_paragraph_runs(&self.paragraphs[p_idx].runs, p_off);
        let base_align = self.paragraphs[p_idx].alignment;
        let base_bullet = self.paragraphs[p_idx].bulleted;
        let base_left = self.paragraphs[p_idx].left_indent_twips;
        let base_first = self.paragraphs[p_idx].first_line_indent_twips;

        if parts.len() == 1 {
            let mut new_runs = before;
            if !parts[0].is_empty() {
                new_runs.push(StyledRun::new(parts[0], &fmt));
            }
            new_runs.extend(after);
            self.paragraphs[p_idx].runs = new_runs;
            self.paragraphs[p_idx].normalize();
        } else {
            let mut first_runs = before;
            if !parts[0].is_empty() {
                first_runs.push(StyledRun::new(parts[0], &fmt));
            }
            self.paragraphs[p_idx].runs = first_runs;
            self.paragraphs[p_idx].normalize();

            let mut inserted = Vec::with_capacity(parts.len() - 1);
            for (i, part) in parts.iter().enumerate().skip(1) {
                let mut runs = Vec::new();
                if !part.is_empty() {
                    runs.push(StyledRun::new(*part, &fmt));
                }
                if i == parts.len() - 1 {
                    runs.extend(after.clone());
                }
                let mut para = Paragraph {
                    runs,
                    alignment: base_align,
                    bulleted: base_bullet,
                    left_indent_twips: base_left,
                    first_line_indent_twips: base_first,
                };
                para.normalize();
                inserted.push(para);
            }
            let insert_at = p_idx + 1;
            self.paragraphs.splice(insert_at..insert_at, inserted);
        }

        let added_chars = normalized_text.chars().count();
        let new_pos = self.selection.start + added_chars;
        self.selection = SelectionRange::collapsed(new_pos);
        self.dirty = true;
    }

    /// Delete the current selection (or one character forward if collapsed).
    pub fn delete_selection(&mut self) {
        let sel = self.selection.normalized();
        if sel.is_empty() {
            let max = self.total_char_len();
            if sel.start >= max {
                return;
            }
            self.selection = SelectionRange { start: sel.start, end: sel.start + 1 };
        }
        self.push_undo();
        self.delete_selection_internal();
        self.sync_active_format_from_caret();
        self.dirty = true;
    }

    /// Delete the current selection, or one character backward if collapsed (`Backspace`).
    pub fn backspace(&mut self) {
        let sel = self.selection.normalized();
        if sel.is_empty() {
            if sel.start == 0 {
                return;
            }
            self.selection = SelectionRange {
                start: sel.start - 1,
                end: sel.start,
            };
        }
        self.push_undo();
        self.delete_selection_internal();
        self.sync_active_format_from_caret();
        self.dirty = true;
    }

    fn delete_selection_internal(&mut self) {
        let sel = self.selection.normalized();
        if sel.is_empty() {
            return;
        }
        let (sp, so) = self.locate_offset(sel.start);
        let (ep, eo) = self.locate_offset(sel.end);
        if sp == ep {
            let (before, _) = split_paragraph_runs(&self.paragraphs[sp].runs, so);
            let (_, after) = split_paragraph_runs(&self.paragraphs[sp].runs, eo);
            let mut combined = before;
            combined.extend(after);
            self.paragraphs[sp].runs = combined;
            self.paragraphs[sp].normalize();
        } else {
            let (before, _) = split_paragraph_runs(&self.paragraphs[sp].runs, so);
            let (_, after) = split_paragraph_runs(&self.paragraphs[ep].runs, eo);
            let mut combined = before;
            combined.extend(after);
            self.paragraphs[sp].runs = combined;
            self.paragraphs[sp].normalize();
            self.paragraphs.drain((sp + 1)..=ep);
        }
        self.selection = SelectionRange::collapsed(sel.start);
    }

    /// Copy the selected styled runs into the internal clipboard.
    pub fn copy(&mut self) -> bool {
        let sel = self.selection.normalized();
        if sel.is_empty() {
            return false;
        }
        let (sp, so) = self.locate_offset(sel.start);
        let (ep, eo) = self.locate_offset(sel.end);
        let mut copied = Vec::new();
        for p_idx in sp..=ep {
            let p = &self.paragraphs[p_idx];
            let p_start = if p_idx == sp { so } else { 0 };
            let p_end = if p_idx == ep { eo } else { p.char_len() };
            let (_, tail) = split_paragraph_runs(&p.runs, p_start);
            let (mid, _) = split_paragraph_runs(&tail, p_end.saturating_sub(p_start));
            copied.extend(mid);
            if p_idx < ep {
                copied.push(StyledRun::new("\n", &self.active_format));
            }
        }
        self.clipboard_runs = copied;
        true
    }

    /// Cut the current selection to the clipboard.
    pub fn cut(&mut self) -> bool {
        if !self.copy() {
            return false;
        }
        self.push_undo();
        self.delete_selection_internal();
        self.dirty = true;
        true
    }

    /// Paste styled runs from the clipboard at the current selection.
    pub fn paste(&mut self) -> bool {
        if self.clipboard_runs.is_empty() {
            return false;
        }
        let runs = self.clipboard_runs.clone();
        self.push_undo();
        if !self.selection.is_empty() {
            self.delete_selection_internal();
        }
        for run in runs {
            self.active_format = run.format();
            // Insert without pushing extra undo snapshots per run.
            let saved_undo = self.undo_stack.len();
            self.insert_text(&run.text);
            self.undo_stack.truncate(saved_undo);
        }
        self.dirty = true;
        true
    }

    /// Apply a formatting mutation across the current selection (or active format if collapsed).
    fn apply_char_format<F>(&mut self, mut mutate: F)
    where
        F: FnMut(&mut CharFormat),
    {
        let sel = self.selection.normalized();
        if sel.is_empty() {
            mutate(&mut self.active_format);
            return;
        }
        self.push_undo();
        let (sp, so) = self.locate_offset(sel.start);
        let (ep, eo) = self.locate_offset(sel.end);
        for p_idx in sp..=ep {
            let p = &mut self.paragraphs[p_idx];
            let p_start = if p_idx == sp { so } else { 0 };
            let p_end = if p_idx == ep { eo } else { p.char_len() };
            if p_start >= p_end {
                continue;
            }
            let (before, rest) = split_paragraph_runs(&p.runs, p_start);
            let (mut mid, after) = split_paragraph_runs(&rest, p_end - p_start);
            for run in &mut mid {
                let mut f = run.format();
                mutate(&mut f);
                run.bold = f.bold;
                run.italic = f.italic;
                run.underline = f.underline;
                run.strikethrough = f.strikethrough;
                run.font_family = f.font_family;
                run.font_pt = f.font_pt;
                run.color = f.color;
            }
            let mut combined = before;
            combined.extend(mid);
            combined.extend(after);
            p.runs = combined;
            p.normalize();
        }
        mutate(&mut self.active_format);
        self.dirty = true;
    }

    fn selection_all_match<F>(&self, pred: F) -> bool
    where
        F: Fn(&StyledRun) -> bool,
    {
        let sel = self.selection.normalized();
        if sel.is_empty() {
            return false;
        }
        let (sp, so) = self.locate_offset(sel.start);
        let (ep, eo) = self.locate_offset(sel.end);
        let mut saw_any = false;
        for p_idx in sp..=ep {
            let p = &self.paragraphs[p_idx];
            let p_start = if p_idx == sp { so } else { 0 };
            let p_end = if p_idx == ep { eo } else { p.char_len() };
            if p_start >= p_end {
                continue;
            }
            let (_, rest) = split_paragraph_runs(&p.runs, p_start);
            let (mid, _) = split_paragraph_runs(&rest, p_end - p_start);
            for run in &mid {
                if !run.text.is_empty() {
                    saw_any = true;
                    if !pred(run) {
                        return false;
                    }
                }
            }
        }
        saw_any
    }

    pub fn toggle_bold(&mut self) {
        let target = if self.selection.is_empty() {
            !self.active_format.bold
        } else {
            !self.selection_all_match(|r| r.bold)
        };
        self.apply_char_format(|f| f.bold = target);
    }

    pub fn toggle_italic(&mut self) {
        let target = if self.selection.is_empty() {
            !self.active_format.italic
        } else {
            !self.selection_all_match(|r| r.italic)
        };
        self.apply_char_format(|f| f.italic = target);
    }

    pub fn toggle_underline(&mut self) {
        let target = if self.selection.is_empty() {
            !self.active_format.underline
        } else {
            !self.selection_all_match(|r| r.underline)
        };
        self.apply_char_format(|f| f.underline = target);
    }

    pub fn toggle_strikethrough(&mut self) {
        let target = if self.selection.is_empty() {
            !self.active_format.strikethrough
        } else {
            !self.selection_all_match(|r| r.strikethrough)
        };
        self.apply_char_format(|f| f.strikethrough = target);
    }

    pub fn set_font_family(&mut self, family: &str) {
        let fam = family.to_string();
        self.apply_char_format(|f| f.font_family = fam.clone());
    }

    pub fn set_font_size(&mut self, pt: u16) {
        let clamped = pt.clamp(6, 1638);
        self.apply_char_format(|f| f.font_pt = clamped);
    }

    pub fn set_text_color(&mut self, rgb: u32) {
        let masked = rgb & 0x00FF_FFFF;
        self.apply_char_format(|f| f.color = masked);
    }

    /// Set paragraph alignment across all paragraphs intersecting the selection.
    pub fn set_alignment(&mut self, alignment: ParagraphAlignment) {
        self.push_undo();
        let sel = self.selection.normalized();
        let (sp, _) = self.locate_offset(sel.start);
        let (ep, _) = self.locate_offset(sel.end);
        for p_idx in sp..=ep {
            self.paragraphs[p_idx].alignment = alignment;
        }
        self.dirty = true;
    }

    /// Toggle bulleted list style across all paragraphs intersecting the selection.
    pub fn toggle_bullets(&mut self) {
        self.push_undo();
        let sel = self.selection.normalized();
        let (sp, _) = self.locate_offset(sel.start);
        let (ep, _) = self.locate_offset(sel.end);
        let all_bulleted = (sp..=ep).all(|idx| self.paragraphs[idx].bulleted);
        let target = !all_bulleted;
        for p_idx in sp..=ep {
            self.paragraphs[p_idx].bulleted = target;
            self.paragraphs[p_idx].left_indent_twips = if target { 720 } else { 0 };
            self.paragraphs[p_idx].first_line_indent_twips = if target { -360 } else { 0 };
        }
        self.dirty = true;
    }

    /// Active paragraph alignment at selection start.
    pub fn current_alignment(&self) -> ParagraphAlignment {
        let (p_idx, _) = self.locate_offset(self.selection.normalized().start);
        self.paragraphs.get(p_idx).map_or(ParagraphAlignment::Left, |p| p.alignment)
    }

    /// Whether the paragraph at selection start is bulleted.
    pub fn current_bulleted(&self) -> bool {
        let (p_idx, _) = self.locate_offset(self.selection.normalized().start);
        self.paragraphs.get(p_idx).is_some_and(|p| p.bulleted)
    }

    /// Insert a formatted Date/Time string at the current caret (`Insert -> Date and Time...`).
    pub fn insert_date_time(
        &mut self,
        fmt: DateTimeFormat,
        year: u16,
        month: u8,
        day: u8,
        hour: u8,
        minute: u8,
        second: u8,
    ) {
        let s = format_date_time(fmt, year, month, day, hour, minute, second);
        self.insert_text(&s);
    }

    /// Find the next occurrence of `self.find_options.query` starting from `selection.end`.
    // PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/wordpvw.cpp:CWordPadView::FindTextSimple
    pub fn find_next(&mut self) -> Option<SelectionRange> {
        if self.find_options.query.is_empty() {
            return None;
        }
        let haystack = self.plain_text();
        let h_chars: Vec<char> = haystack.chars().collect();
        let q_chars: Vec<char> = self.find_options.query.chars().collect();
        if q_chars.is_empty() || q_chars.len() > h_chars.len() {
            return None;
        }
        let start_from = self.selection.normalized().end.min(h_chars.len());
        let found = search_chars(&h_chars, &q_chars, start_from, self.find_options.match_case, self.find_options.whole_word)
            .or_else(|| {
                search_chars(&h_chars, &q_chars, 0, self.find_options.match_case, self.find_options.whole_word)
            });
        if let Some(pos) = found {
            let range = SelectionRange { start: pos, end: pos + q_chars.len() };
            self.selection = range;
            self.sync_active_format_from_caret();
            Some(range)
        } else {
            None
        }
    }

    /// Replace the current selection if it matches the find query, then advance to the next match.
    pub fn replace_current(&mut self) -> bool {
        if self.find_options.query.is_empty() {
            return false;
        }
        let sel = self.selection.normalized();
        let plain = self.plain_text();
        let chars: Vec<char> = plain.chars().collect();
        let selected: String = chars[sel.start.min(chars.len())..sel.end.min(chars.len())]
            .iter()
            .collect();
        let matches = if self.find_options.match_case {
            selected == self.find_options.query
        } else {
            selected.to_lowercase() == self.find_options.query.to_lowercase()
        };
        if matches {
            let repl = self.find_options.replacement.clone();
            self.insert_text(&repl);
            let _ = self.find_next();
            true
        } else {
            self.find_next().is_some()
        }
    }

    /// Replace all occurrences of `find_options.query` with `find_options.replacement`.
    pub fn replace_all(&mut self) -> usize {
        if self.find_options.query.is_empty() {
            return 0;
        }
        let mut count = 0usize;
        let mut cursor = 0usize;
        let repl = self.find_options.replacement.clone();
        let repl_len = repl.chars().count();
        loop {
            let haystack = self.plain_text();
            let h_chars: Vec<char> = haystack.chars().collect();
            let q_chars: Vec<char> = self.find_options.query.chars().collect();
            let Some(pos) = search_chars(
                &h_chars,
                &q_chars,
                cursor,
                self.find_options.match_case,
                self.find_options.whole_word,
            ) else {
                break;
            };
            self.selection = SelectionRange { start: pos, end: pos + q_chars.len() };
            self.sync_active_format_from_caret();
            self.insert_text(&repl);
            cursor = pos + repl_len;
            count += 1;
        }
        count
    }

    /// Dispatch a WordPad command ID (`WM_COMMAND`).
    // PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/wordpvw.cpp:CWordPadView
    pub fn execute_command(&mut self, command_id: u16) -> bool {
        match command_id {
            ID_FILE_NEW => {
                self.file_new();
                true
            }
            ID_EDIT_UNDO => self.undo(),
            ID_EDIT_CUT => self.cut(),
            ID_EDIT_COPY => self.copy(),
            ID_EDIT_PASTE => self.paste(),
            ID_EDIT_CLEAR => {
                self.delete_selection();
                true
            }
            ID_EDIT_SELECT_ALL => {
                self.select_all();
                true
            }
            ID_EDIT_REPEAT => self.find_next().is_some(),
            ID_VIEW_TOOLBAR => {
                self.show_toolbar = !self.show_toolbar;
                true
            }
            ID_VIEW_FORMATBAR => {
                self.show_formatbar = !self.show_formatbar;
                true
            }
            ID_VIEW_RULER => {
                self.show_ruler = !self.show_ruler;
                true
            }
            ID_VIEW_STATUS_BAR => {
                self.show_status_bar = !self.show_status_bar;
                true
            }
            ID_CHAR_BOLD => {
                self.toggle_bold();
                true
            }
            ID_CHAR_ITALIC => {
                self.toggle_italic();
                true
            }
            ID_CHAR_UNDERLINE => {
                self.toggle_underline();
                true
            }
            ID_CHAR_STRIKETHROUGH => {
                self.toggle_strikethrough();
                true
            }
            ID_CHAR_COLOR => {
                self.cycle_text_color();
                true
            }
            ID_FORMAT_FONT => {
                self.cycle_font_family();
                true
            }
            ID_PARA_LEFT => {
                self.set_alignment(ParagraphAlignment::Left);
                true
            }
            ID_PARA_CENTER => {
                self.set_alignment(ParagraphAlignment::Center);
                true
            }
            ID_PARA_RIGHT => {
                self.set_alignment(ParagraphAlignment::Right);
                true
            }
            ID_FORMAT_BULLET => {
                self.toggle_bullets();
                true
            }
            _ => false,
        }
    }

    /// Export the rich-text document to RTF 1.0 (`{\rtf1\ansi...}`).
    // PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/wordpdoc.cpp:CWordPadDoc::Serialize
    pub fn export_rtf(&self) -> String {
        let mut fonts: Vec<String> = vec![DEFAULT_FONT_FAMILY.to_string()];
        let mut colors: Vec<u32> = vec![DEFAULT_TEXT_COLOR];

        for p in &self.paragraphs {
            for r in &p.runs {
                if !fonts.iter().any(|f| f == &r.font_family) {
                    fonts.push(r.font_family.clone());
                }
                if !colors.contains(&r.color) {
                    colors.push(r.color);
                }
            }
        }

        let mut out = String::from("{\\rtf1\\ansi\\deff0");
        out.push_str("{\\fonttbl");
        for (i, font) in fonts.iter().enumerate() {
            out.push_str(&format!("{{\\f{i}\\fnil {};}}", escape_rtf_text(font)));
        }
        out.push('}');

        out.push_str("{\\colortbl;");
        for c in &colors {
            let r = (c >> 16) & 0xFF;
            let g = (c >> 8) & 0xFF;
            let b = c & 0xFF;
            out.push_str(&format!("\\red{r}\\green{g}\\blue{b};"));
        }
        out.push('}');

        for (p_idx, para) in self.paragraphs.iter().enumerate() {
            out.push_str("\\pard");
            match para.alignment {
                ParagraphAlignment::Left => out.push_str("\\ql"),
                ParagraphAlignment::Center => out.push_str("\\qc"),
                ParagraphAlignment::Right => out.push_str("\\qr"),
            }
            if para.bulleted {
                out.push_str("{\\*\\pn\\pnlvlblt\\pnindent0{\\pntxtb\\'b7}}\\fi-360\\li720");
            } else {
                if para.left_indent_twips != 0 {
                    out.push_str(&format!("\\li{}", para.left_indent_twips));
                }
                if para.first_line_indent_twips != 0 {
                    out.push_str(&format!("\\fi{}", para.first_line_indent_twips));
                }
            }

            for run in &para.runs {
                let f_idx = fonts.iter().position(|f| f == &run.font_family).unwrap_or(0);
                // Color table index 0 is the auto entry before the first `;`, so colors start at 1.
                let c_idx = colors.iter().position(|c| *c == run.color).unwrap_or(0) + 1;
                let fs = run.font_pt * 2;
                out.push('{');
                out.push_str(&format!("\\f{f_idx}\\fs{fs}\\cf{c_idx}"));
                if run.bold {
                    out.push_str("\\b");
                }
                if run.italic {
                    out.push_str("\\i");
                }
                if run.underline {
                    out.push_str("\\ul");
                }
                out.push(' ');
                out.push_str(&escape_rtf_text(&run.text));
                out.push('}');
            }

            if p_idx + 1 < self.paragraphs.len() {
                out.push_str("\\par\n");
            }
        }
        out.push('}');
        out
    }

    /// Import an RTF 1.0 document (`{\rtf1...}`) into this WordPad instance.
    // PORT-REF: wordpad.exe:shell/osshell/accesory/wordpad/wordpdoc.cpp:CWordPadDoc::Serialize
    pub fn import_rtf(&mut self, rtf: &str) -> Result<(), &'static str> {
        let trimmed = rtf.trim();
        if !trimmed.starts_with("{\\rtf") {
            return Err("not an RTF document");
        }
        let parsed = parse_rtf_document(trimmed)?;
        self.paragraphs = if parsed.is_empty() {
            vec![Paragraph::default()]
        } else {
            parsed
        };
        self.selection = SelectionRange::collapsed(0);
        self.sync_active_format_from_caret();
        self.dirty = false;
        self.undo_stack.clear();
        Ok(())
    }

    /// Whether the Bold toolbar button should appear pressed for the current caret/selection.
    pub fn is_bold_active(&self) -> bool {
        if self.selection.is_empty() {
            self.active_format.bold
        } else {
            self.selection_all_match(|r| r.bold)
        }
    }

    /// Whether the Italic toolbar button should appear pressed for the current caret/selection.
    pub fn is_italic_active(&self) -> bool {
        if self.selection.is_empty() {
            self.active_format.italic
        } else {
            self.selection_all_match(|r| r.italic)
        }
    }

    /// Whether the Underline toolbar button should appear pressed for the current caret/selection.
    pub fn is_underline_active(&self) -> bool {
        if self.selection.is_empty() {
            self.active_format.underline
        } else {
            self.selection_all_match(|r| r.underline)
        }
    }

    /// Whether the Strikethrough toolbar button should appear pressed for the current caret/selection.
    pub fn is_strikethrough_active(&self) -> bool {
        if self.selection.is_empty() {
            self.active_format.strikethrough
        } else {
            self.selection_all_match(|r| r.strikethrough)
        }
    }

    /// Cycle the font family through `WORDPAD_FONT_FAMILIES` and apply to caret/selection.
    pub fn cycle_font_family(&mut self) -> &'static str {
        let idx = WORDPAD_FONT_FAMILIES
            .iter()
            .position(|f| f.eq_ignore_ascii_case(&self.active_format.font_family))
            .map_or(0, |i| (i + 1) % WORDPAD_FONT_FAMILIES.len());
        let next = WORDPAD_FONT_FAMILIES[idx];
        self.set_font_family(next);
        next
    }

    /// Cycle the font size through `WORDPAD_FONT_SIZES` and apply to caret/selection.
    pub fn cycle_font_size(&mut self) -> u16 {
        let idx = WORDPAD_FONT_SIZES
            .iter()
            .position(|&pt| pt == self.active_format.font_pt)
            .map_or(0, |i| (i + 1) % WORDPAD_FONT_SIZES.len());
        let next = WORDPAD_FONT_SIZES[idx];
        self.set_font_size(next);
        next
    }

    /// Step font size up (`delta > 0`) or down (`delta < 0`) along `WORDPAD_FONT_SIZES`.
    pub fn step_font_size(&mut self, delta: i32) -> u16 {
        let cur = self.active_format.font_pt;
        let next = if delta > 0 {
            WORDPAD_FONT_SIZES
                .iter()
                .copied()
                .find(|&pt| pt > cur)
                .unwrap_or(*WORDPAD_FONT_SIZES.last().unwrap_or(&72))
        } else if delta < 0 {
            WORDPAD_FONT_SIZES
                .iter()
                .rev()
                .copied()
                .find(|&pt| pt < cur)
                .unwrap_or(*WORDPAD_FONT_SIZES.first().unwrap_or(&8))
        } else {
            cur
        };
        self.set_font_size(next);
        next
    }

    /// Cycle text color through `WORDPAD_COLOR_PALETTE` and apply to caret/selection.
    pub fn cycle_text_color(&mut self) -> u32 {
        let idx = WORDPAD_COLOR_PALETTE
            .iter()
            .position(|(_, rgb)| *rgb == self.active_format.color)
            .map_or(0, |i| (i + 1) % WORDPAD_COLOR_PALETTE.len());
        let next = WORDPAD_COLOR_PALETTE[idx].1;
        self.set_text_color(next);
        next
    }

    /// Compute exact geometry and centered text placement for the classic menu bar items.
    pub fn menu_bar_item_layouts(&self, width: i32, height: i32) -> Vec<WordPadMenuItemLayout> {
        if self.chrome_mode != WordPadChromeMode::ClassicMenuBar {
            return Vec::new();
        }
        let layout = self.compute_layout(width, height);
        let bar = layout.menu_or_ribbon;
        let style = TextStyle::regular(11.0);
        let text_y = centered_text_y(bar.y, bar.h, style);
        let mut x = bar.x + 4;
        let mut out = Vec::with_capacity(WORDPAD_CLASSIC_MENUBAR.len());
        for (index, popup) in WORDPAD_CLASSIC_MENUBAR.iter().enumerate() {
            let label = strip_mnemonic_ampersands(popup.title);
            let tw = measure_text_px(&label, style);
            let bw = (tw + 12).max(28);
            let rect = UiRect::new(x, bar.y + 1, bw, (bar.h - 2).max(1));
            let text_x = aligned_text_x(rect.x, rect.w, tw, ParagraphAlignment::Center, 4);
            out.push(WordPadMenuItemLayout {
                index,
                label,
                rect,
                text_x,
                text_y,
            });
            x += bw + 2;
        }
        out
    }

    /// Compute exact geometry and centered text placement for Ribbon tabs (`File | Home | View`).
    pub fn ribbon_tab_layouts(&self, width: i32, height: i32) -> Vec<WordPadRibbonTabLayout> {
        if self.chrome_mode != WordPadChromeMode::Ribbon {
            return Vec::new();
        }
        let layout = self.compute_layout(width, height);
        let ribbon = layout.menu_or_ribbon;
        let tab_h = 24.min(ribbon.h);
        let style = TextStyle::regular(11.0);
        let mut x = ribbon.x + 8;
        let mut out = Vec::with_capacity(WORDPAD_RIBBON_TABS.len());
        for spec in WORDPAD_RIBBON_TABS {
            let tw = measure_text_px(spec.label, style);
            let bw = (tw + 24).max(56);
            let rect = UiRect::new(x, ribbon.y + 2, bw, (tab_h - 2).max(1));
            let text_x = aligned_text_x(rect.x, rect.w, tw, ParagraphAlignment::Center, 4);
            let text_y = centered_text_y(rect.y, rect.h, style);
            out.push(WordPadRibbonTabLayout {
                tab: spec.tab,
                label: spec.label,
                rect,
                text_x,
                text_y,
                active: self.active_ribbon_tab == spec.tab,
            });
            x += bw + 4;
        }
        out
    }

    /// Compute exact geometry and centered text placement for every Standard Toolbar button.
    pub fn standard_toolbar_layouts(&self, width: i32, height: i32) -> Vec<WordPadToolbarButtonLayout> {
        let layout = self.compute_layout(width, height);
        let Some(bar) = layout.standard_toolbar else {
            return Vec::new();
        };
        let style = TextStyle::regular(11.0);
        let btn_h = (bar.h - 6).max(16);
        let btn_y = bar.y + (bar.h - btn_h) / 2;
        let mut x = bar.x + 6;
        let mut out = Vec::with_capacity(STANDARD_TOOLBAR_BUTTONS.len());
        for btn in STANDARD_TOOLBAR_BUTTONS {
            let tw = measure_text_px(btn.label, style);
            let bw = (tw + 12).max(30);
            if x + bw > bar.right() - 4 {
                break;
            }
            let rect = UiRect::new(x, btn_y, bw, btn_h);
            let text_x = aligned_text_x(rect.x, rect.w, tw, ParagraphAlignment::Center, 4);
            let text_y = centered_text_y(rect.y, rect.h, style);
            out.push(WordPadToolbarButtonLayout {
                action: btn.action,
                command_id: btn.command_id,
                label: btn.label,
                rect,
                text_x,
                text_y,
            });
            x += bw + 3;
            if btn.separator_after {
                x += 6;
            }
        }
        out
    }

    /// Compute exact geometry and centered text placement for all 10 Formatting Toolbar controls.
    ///
    /// Works in both `ClassicMenuBar` (inside `layout.format_toolbar`) and `Ribbon`
    /// (inside the Home ribbon strip in `layout.menu_or_ribbon`).
    pub fn format_toolbar_layouts(&self, width: i32, height: i32) -> Vec<WordPadFormatControlLayout> {
        let layout = self.compute_layout(width, height);
        let strip = match self.chrome_mode {
            WordPadChromeMode::ClassicMenuBar => match layout.format_toolbar {
                Some(r) => r,
                None => return Vec::new(),
            },
            WordPadChromeMode::Ribbon => {
                if self.active_ribbon_tab != WordPadRibbonTab::Home {
                    return Vec::new();
                }
                let r = layout.menu_or_ribbon;
                UiRect::new(r.x, r.y + 28, r.w, 28.min((r.h - 28).max(0)))
            }
        };

        let btn_h = (strip.h - 6).max(16);
        let btn_y = strip.y + (strip.h - btn_h) / 2;
        let align = self.current_alignment();
        let bulleted = self.current_bulleted();
        let bold_on = self.is_bold_active();
        let italic_on = self.is_italic_active();
        let underline_on = self.is_underline_active();
        let strike_on = self.is_strikethrough_active();

        let mut x = strip.x + 6;
        let mut out = Vec::with_capacity(FORMAT_TOOLBAR_CONTROLS.len());

        for &control in FORMAT_TOOLBAR_CONTROLS {
            let (bw, label, style, halign, pressed, gap_after) = match control {
                FormatToolbarControl::FontFamilyCombo => (
                    132,
                    self.active_format.font_family.clone(),
                    TextStyle::regular(11.0),
                    ParagraphAlignment::Left,
                    false,
                    4,
                ),
                FormatToolbarControl::FontSizeCombo => (
                    42,
                    self.active_format.font_pt.to_string(),
                    TextStyle::regular(11.0),
                    ParagraphAlignment::Center,
                    false,
                    8,
                ),
                FormatToolbarControl::Bold => (
                    24,
                    "B".to_string(),
                    TextStyle::bold(11.0),
                    ParagraphAlignment::Center,
                    bold_on,
                    2,
                ),
                FormatToolbarControl::Italic => (
                    24,
                    "I".to_string(),
                    TextStyle::new(11.0, false, true, false),
                    ParagraphAlignment::Center,
                    italic_on,
                    2,
                ),
                FormatToolbarControl::Underline => (
                    24,
                    "U".to_string(),
                    TextStyle::regular(11.0),
                    ParagraphAlignment::Center,
                    underline_on,
                    2,
                ),
                FormatToolbarControl::Strikethrough => (
                    24,
                    "S".to_string(),
                    TextStyle::regular(11.0),
                    ParagraphAlignment::Center,
                    strike_on,
                    2,
                ),
                FormatToolbarControl::TextColor => (
                    26,
                    "A".to_string(),
                    TextStyle::bold(11.0),
                    ParagraphAlignment::Center,
                    false,
                    8,
                ),
                FormatToolbarControl::AlignLeft => (
                    24,
                    "L".to_string(),
                    TextStyle::regular(11.0),
                    ParagraphAlignment::Center,
                    align == ParagraphAlignment::Left,
                    2,
                ),
                FormatToolbarControl::AlignCenter => (
                    24,
                    "C".to_string(),
                    TextStyle::regular(11.0),
                    ParagraphAlignment::Center,
                    align == ParagraphAlignment::Center,
                    2,
                ),
                FormatToolbarControl::AlignRight => (
                    24,
                    "R".to_string(),
                    TextStyle::regular(11.0),
                    ParagraphAlignment::Center,
                    align == ParagraphAlignment::Right,
                    8,
                ),
                FormatToolbarControl::Bullets => (
                    26,
                    "*".to_string(),
                    TextStyle::bold(11.0),
                    ParagraphAlignment::Center,
                    bulleted,
                    2,
                ),
            };

            if x + bw > strip.right() - 4 {
                break;
            }
            let rect = UiRect::new(x, btn_y, bw, btn_h);
            let tw = measure_text_px(&label, style);
            let pad = if control == FormatToolbarControl::FontFamilyCombo { 6 } else { 2 };
            let text_x = aligned_text_x(rect.x, rect.w, tw, halign, pad);
            let text_y = centered_text_y(rect.y, rect.h, style);
            out.push(WordPadFormatControlLayout {
                control,
                rect,
                label,
                text_x,
                text_y,
                pressed,
            });
            x += bw + gap_after;
        }
        out
    }

    /// Execute the interactive action associated with a Formatting Toolbar control.
    pub fn activate_format_control(&mut self, control: FormatToolbarControl) -> bool {
        match control {
            FormatToolbarControl::FontFamilyCombo => {
                self.cycle_font_family();
                true
            }
            FormatToolbarControl::FontSizeCombo => {
                self.cycle_font_size();
                true
            }
            FormatToolbarControl::Bold => self.execute_command(ID_CHAR_BOLD),
            FormatToolbarControl::Italic => self.execute_command(ID_CHAR_ITALIC),
            FormatToolbarControl::Underline => self.execute_command(ID_CHAR_UNDERLINE),
            FormatToolbarControl::Strikethrough => self.execute_command(ID_CHAR_STRIKETHROUGH),
            FormatToolbarControl::TextColor => self.execute_command(ID_CHAR_COLOR),
            FormatToolbarControl::AlignLeft => self.execute_command(ID_PARA_LEFT),
            FormatToolbarControl::AlignCenter => self.execute_command(ID_PARA_CENTER),
            FormatToolbarControl::AlignRight => self.execute_command(ID_PARA_RIGHT),
            FormatToolbarControl::Bullets => self.execute_command(ID_FORMAT_BULLET),
        }
    }

    /// Compute exact per-paragraph line and run geometry with shared baselines and
    /// exact Left/Center/Right horizontal alignment inside `layout.editor`.
    pub fn layout_document_lines(&self, width: i32, height: i32) -> Vec<WordPadLineLayout> {
        let layout = self.compute_layout(width, height);
        let editor = layout.editor;
        let pad_x = 12;
        let pad_y = 8;
        let mut cur_y = editor.y + pad_y;
        let mut flat_cursor = 0usize;
        let mut lines = Vec::with_capacity(self.paragraphs.len());

        let default_style = char_format_to_text_style(&self.active_format);

        for (p_idx, para) in self.paragraphs.iter().enumerate() {
            let p_char_len = para.char_len();
            let indent_px = if para.bulleted {
                24
            } else {
                ((para.left_indent_twips.max(0) * 96) / TWIPS_PER_INCH).min((editor.w / 3).max(0))
            };

            let mut max_ascent = font_baseline_offset(default_style);
            let mut max_descent = (effective_glyph_height(default_style) - max_ascent).max(2);
            let mut total_w = 0i32;

            let mut measured_runs: Vec<(usize, usize, i32, i32, i32, TextStyle, bool, bool, u32, String)> =
                Vec::with_capacity(para.runs.len());
            let mut run_flat = flat_cursor;
            for run in &para.runs {
                let rlen = run.text.chars().count();
                let style = char_format_to_text_style(&run.format());
                let gh = effective_glyph_height(style);
                let asc = font_baseline_offset(style);
                let desc = (gh - asc).max(2);
                let rw = measure_text_px(&run.text, style);
                if asc > max_ascent {
                    max_ascent = asc;
                }
                if desc > max_descent {
                    max_descent = desc;
                }
                total_w += rw;
                measured_runs.push((
                    run_flat,
                    run_flat + rlen,
                    rw,
                    gh,
                    asc,
                    style,
                    run.underline,
                    run.strikethrough,
                    run.color,
                    run.text.clone(),
                ));
                run_flat += rlen;
            }

            let line_h = (max_ascent + max_descent + 4).max(16);
            let baseline_y = cur_y + 2 + max_ascent;
            let content_left = editor.x + pad_x + indent_px;
            let content_w = (editor.w - pad_x * 2 - indent_px).max(0);
            let text_x = match para.alignment {
                ParagraphAlignment::Left => content_left,
                ParagraphAlignment::Center => content_left + ((content_w - total_w) / 2).max(0),
                ParagraphAlignment::Right => content_left + (content_w - total_w).max(0),
            };

            let mut rx = text_x;
            let mut run_layouts = Vec::with_capacity(measured_runs.len());
            for (c_start, c_end, rw, gh, asc, style, underline, strikethrough, color, text) in measured_runs {
                let ry = (baseline_y - asc).max(cur_y);
                let ul_y = (baseline_y + 1).min(cur_y + line_h - 1);
                let strike_y = ry + (gh / 2).max(1);
                run_layouts.push(WordPadRunLayout {
                    para_index: p_idx,
                    char_start: c_start,
                    char_end: c_end,
                    x: rx,
                    y: ry,
                    w: rw,
                    h: gh,
                    baseline_y,
                    underline_y: ul_y,
                    strike_y,
                    style,
                    underline,
                    strikethrough,
                    color,
                    text,
                });
                rx += rw;
            }

            let bullet_pos = if para.bulleted {
                let bx = (text_x - 12).max(editor.x + 6);
                let by = baseline_y - (max_ascent / 2).max(3);
                Some((bx, by))
            } else {
                None
            };

            lines.push(WordPadLineLayout {
                para_index: p_idx,
                char_start: flat_cursor,
                char_end: flat_cursor + p_char_len,
                rect: UiRect::new(editor.x, cur_y, editor.w, line_h),
                text_x,
                text_w: total_w,
                baseline_y,
                ascent: max_ascent,
                descent: max_descent,
                bullet_pos,
                runs: run_layouts,
            });

            cur_y += line_h;
            flat_cursor += p_char_len + 1;
        }

        lines
    }

    /// Compute exact pixel rectangle and baseline metrics for the active editing caret.
    pub fn caret_metrics(&self, width: i32, height: i32) -> WordPadCaretMetrics {
        let max_off = self.total_char_len();
        let caret_off = self.selection.end.min(max_off);
        let (p_idx, col) = self.locate_offset(caret_off);
        let lines = self.layout_document_lines(width, height);
        let active_style = char_format_to_text_style(&self.active_format);
        let default_gh = effective_glyph_height(active_style);
        let default_asc = font_baseline_offset(active_style);

        let Some(line) = lines.get(p_idx) else {
            let layout = self.compute_layout(width, height);
            let x = layout.editor.x + 12;
            let y = layout.editor.y + 8;
            return WordPadCaretMetrics {
                rect: UiRect::new(x, y, 2, default_gh.max(12)),
                baseline_y: y + default_asc,
                para_index: 0,
                column: 0,
                char_offset: 0,
            };
        };

        let mut caret_x = line.text_x;
        let mut caret_style = active_style;
        let mut remaining = col;

        for run in &line.runs {
            let rlen = run.char_end.saturating_sub(run.char_start);
            if remaining == 0 {
                caret_x = run.x;
                break;
            }
            if remaining <= rlen {
                let prefix: String = run.text.chars().take(remaining).collect();
                caret_x = run.x + measure_text_px(&prefix, run.style);
                caret_style = run.style;
                remaining = 0;
                break;
            }
            caret_x = run.x + run.w;
            caret_style = run.style;
            remaining -= rlen;
        }

        let _ = remaining;
        let caret_h = effective_glyph_height(caret_style).max(12).min(line.rect.h);
        let caret_asc = font_baseline_offset(caret_style);
        let caret_y = (line.baseline_y - caret_asc)
            .clamp(line.rect.y, (line.rect.bottom() - caret_h).max(line.rect.y));

        WordPadCaretMetrics {
            rect: UiRect::new(caret_x, caret_y, 2, caret_h),
            baseline_y: line.baseline_y,
            para_index: p_idx,
            column: col,
            char_offset: caret_off,
        }
    }

    /// Map a client pixel coordinate `(px, py)` inside the editor to the nearest flat char offset.
    pub fn char_offset_from_point(&self, width: i32, height: i32, px: i32, py: i32) -> usize {
        let lines = self.layout_document_lines(width, height);
        if lines.is_empty() {
            return 0;
        }
        let line = if py < lines[0].rect.y {
            &lines[0]
        } else if let Some(found) = lines.iter().find(|l| py >= l.rect.y && py < l.rect.bottom()) {
            found
        } else {
            lines.last().unwrap()
        };

        if px <= line.text_x || line.runs.is_empty() {
            return line.char_start;
        }
        if px >= line.text_x + line.text_w {
            return line.char_end;
        }

        for run in &line.runs {
            if px <= run.x {
                return run.char_start;
            }
            if px < run.x + run.w {
                let mut prefix = String::new();
                let mut prev_x = run.x;
                for (i, ch) in run.text.chars().enumerate() {
                    prefix.push(ch);
                    let next_x = run.x + measure_text_px(&prefix, run.style);
                    let mid_x = prev_x + (next_x - prev_x) / 2;
                    if px < mid_x {
                        return run.char_start + i;
                    }
                    prev_x = next_x;
                }
                return run.char_end;
            }
        }
        line.char_end
    }

    /// Hit-test a client coordinate `(px, py)` against menus, ribbon, toolbars, ruler, editor, and status bar.
    pub fn hit_test(&self, width: i32, height: i32, px: i32, py: i32) -> WordPadHitTarget {
        for tab in self.ribbon_tab_layouts(width, height) {
            if tab.rect.contains(px, py) {
                return WordPadHitTarget::RibbonTab(tab.tab);
            }
        }
        for item in self.menu_bar_item_layouts(width, height) {
            if item.rect.contains(px, py) {
                return WordPadHitTarget::MenuItem(item.index);
            }
        }
        for btn in self.standard_toolbar_layouts(width, height) {
            if btn.rect.contains(px, py) {
                return WordPadHitTarget::StandardButton(btn.action, btn.command_id);
            }
        }
        for ctrl in self.format_toolbar_layouts(width, height) {
            if ctrl.rect.contains(px, py) {
                return WordPadHitTarget::FormatControl(ctrl.control);
            }
        }
        let layout = self.compute_layout(width, height);
        if let Some(ruler_r) = layout.ruler {
            if ruler_r.contains(px, py) {
                let track_x = ruler_r.x + 12;
                let track_w = (ruler_r.w - 24).clamp(120, 576);
                let max_twips = (self.ruler.width_inches as i32) * TWIPS_PER_INCH;
                let rel = (px - track_x).clamp(0, track_w);
                let twips = if track_w > 0 {
                    (rel * max_twips) / track_w
                } else {
                    0
                };
                return WordPadHitTarget::Ruler(twips);
            }
        }
        if layout.editor.contains(px, py) {
            let offset = self.char_offset_from_point(width, height, px, py);
            return WordPadHitTarget::Editor(offset);
        }
        if let Some(sb) = layout.status_bar {
            if sb.contains(px, py) {
                return WordPadHitTarget::StatusBar;
            }
        }
        WordPadHitTarget::None
    }

    /// Handle a primary mouse button press at `(px, py)` and apply the corresponding action.
    pub fn handle_mouse_down(
        &mut self,
        width: i32,
        height: i32,
        px: i32,
        py: i32,
        shift: bool,
    ) -> WordPadHitTarget {
        let hit = self.hit_test(width, height, px, py);
        match hit {
            WordPadHitTarget::RibbonTab(tab) => {
                self.active_ribbon_tab = tab;
            }
            WordPadHitTarget::StandardButton(_, cmd_id) => {
                let _ = self.execute_command(cmd_id);
            }
            WordPadHitTarget::FormatControl(control) => {
                let _ = self.activate_format_control(control);
            }
            WordPadHitTarget::Ruler(twips) => {
                let snapped = ((twips + 90) / 180) * 180;
                self.ruler.add_tab_stop(snapped);
            }
            WordPadHitTarget::Editor(offset) => {
                if shift {
                    let anchor = self.selection.start;
                    self.selection = SelectionRange {
                        start: anchor,
                        end: offset,
                    };
                    self.sync_active_format_from_caret();
                } else {
                    self.select(offset, offset);
                }
            }
            WordPadHitTarget::MenuItem(_) | WordPadHitTarget::StatusBar | WordPadHitTarget::None => {}
        }
        hit
    }

    /// Move the caret with arrow/Home/End keys, optionally extending the selection (`shift`).
    pub fn move_caret(&mut self, vk: u16, extend_selection: bool) -> bool {
        const VK_END: u16 = 0x23;
        const VK_HOME: u16 = 0x24;
        const VK_LEFT: u16 = 0x25;
        const VK_UP: u16 = 0x26;
        const VK_RIGHT: u16 = 0x27;
        const VK_DOWN: u16 = 0x28;

        let max_off = self.total_char_len();
        let cur = self.selection.end.min(max_off);
        let (p_idx, col) = self.locate_offset(cur);

        let next = match vk {
            VK_LEFT => cur.saturating_sub(1),
            VK_RIGHT => (cur + 1).min(max_off),
            VK_HOME => self.flat_offset_of(p_idx, 0),
            VK_END => {
                let len = self.paragraphs.get(p_idx).map_or(0, Paragraph::char_len);
                self.flat_offset_of(p_idx, len)
            }
            VK_UP => {
                if p_idx > 0 {
                    self.flat_offset_of(p_idx - 1, col)
                } else {
                    0
                }
            }
            VK_DOWN => {
                if p_idx + 1 < self.paragraphs.len() {
                    self.flat_offset_of(p_idx + 1, col)
                } else {
                    max_off
                }
            }
            _ => return false,
        };

        if extend_selection {
            self.selection.end = next;
        } else {
            self.selection = SelectionRange::collapsed(next);
        }
        self.sync_active_format_from_caret();
        true
    }

    /// Handle a key-down event (accelerators, Backspace, Enter, and caret navigation).
    pub fn handle_key_down(&mut self, vk: u16, ctrl: bool, shift: bool, alt: bool) -> bool {
        const VK_BACK: u16 = 0x08;
        const VK_RETURN: u16 = 0x0D;

        if let Some(cmd) = translate_wordpad_accelerator(vk, ctrl, shift, alt) {
            return self.execute_command(cmd);
        }
        if !ctrl && !alt {
            match vk {
                VK_BACK => {
                    self.backspace();
                    return true;
                }
                VK_RETURN => {
                    self.insert_text("\n");
                    return true;
                }
                0x23..=0x28 => return self.move_caret(vk, shift),
                _ => {}
            }
        }
        false
    }

    /// Render the full WordPad window into a straight-alpha RGBA32 framebuffer.
    pub fn render_rgba32(&self, buf: &mut [u8], width: usize, height: usize) {
        if width == 0 || height == 0 || buf.len() < width * height * 4 {
            return;
        }
        let w = width as i32;
        let h = height as i32;
        let layout = self.compute_layout(w, h);

        fill_rect_rgba32(buf, width, UiRect::new(0, 0, w, h), [0xFF, 0xFF, 0xFF, 0xFF]);

        let ui_style = TextStyle::regular(11.0);

        match self.chrome_mode {
            WordPadChromeMode::ClassicMenuBar => {
                fill_rect_rgba32(buf, width, layout.menu_or_ribbon, [0xEC, 0xE9, 0xD8, 0xFF]);
                fill_rect_rgba32(
                    buf,
                    width,
                    UiRect::new(0, layout.menu_or_ribbon.bottom() - 1, w, 1),
                    [0xC0, 0xBC, 0xAE, 0xFF],
                );
                for item in self.menu_bar_item_layouts(w, h) {
                    draw_text_rgba32(
                        buf,
                        width,
                        item.text_x,
                        item.text_y,
                        &item.label,
                        [0x10, 0x10, 0x10, 0xFF],
                        ui_style,
                        item.rect.right() - 2,
                    );
                }
            }
            WordPadChromeMode::Ribbon => {
                let r = layout.menu_or_ribbon;
                fill_rect_rgba32(buf, width, UiRect::new(r.x, r.y, r.w, 24), [0xE8, 0xEE, 0xF6, 0xFF]);
                fill_rect_rgba32(
                    buf,
                    width,
                    UiRect::new(r.x, r.y + 24, r.w, (r.h - 24).max(0)),
                    [0xF5, 0xF8, 0xFC, 0xFF],
                );
                fill_rect_rgba32(
                    buf,
                    width,
                    UiRect::new(r.x, r.bottom() - 1, r.w, 1),
                    [0xC4, 0xCE, 0xDC, 0xFF],
                );
                for tab in self.ribbon_tab_layouts(w, h) {
                    let is_file = tab.tab == WordPadRibbonTab::File;
                    let (bg, fg) = if is_file {
                        ([0x19, 0x67, 0xB8, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
                    } else if tab.active {
                        ([0xF5, 0xF8, 0xFC, 0xFF], [0x14, 0x24, 0x3C, 0xFF])
                    } else {
                        ([0xE8, 0xEE, 0xF6, 0xFF], [0x28, 0x34, 0x48, 0xFF])
                    };
                    fill_rect_rgba32(buf, width, tab.rect, bg);
                    if tab.active && !is_file {
                        stroke_rect_rgba32(buf, width, tab.rect, [0xB8, 0xC6, 0xD8, 0xFF]);
                    }
                    draw_text_rgba32(
                        buf,
                        width,
                        tab.text_x,
                        tab.text_y,
                        tab.label,
                        fg,
                        ui_style,
                        tab.rect.right() - 2,
                    );
                }
            }
        }

        if let Some(std_tb) = layout.standard_toolbar {
            fill_rect_rgba32(buf, width, std_tb, [0xEC, 0xE9, 0xD8, 0xFF]);
            fill_rect_rgba32(
                buf,
                width,
                UiRect::new(std_tb.x, std_tb.bottom() - 1, std_tb.w, 1),
                [0xC4, 0xC0, 0xB4, 0xFF],
            );
            for btn in self.standard_toolbar_layouts(w, h) {
                fill_rect_rgba32(buf, width, btn.rect, [0xF8, 0xF8, 0xF4, 0xFF]);
                stroke_rect_rgba32(buf, width, btn.rect, [0xAC, 0xA8, 0x99, 0xFF]);
                draw_text_rgba32(
                    buf,
                    width,
                    btn.text_x,
                    btn.text_y,
                    btn.label,
                    [0x18, 0x18, 0x18, 0xFF],
                    ui_style,
                    btn.rect.right() - 2,
                );
            }
        }

        if let Some(fmt_tb) = layout.format_toolbar {
            fill_rect_rgba32(buf, width, fmt_tb, [0xEC, 0xE9, 0xD8, 0xFF]);
            fill_rect_rgba32(
                buf,
                width,
                UiRect::new(fmt_tb.x, fmt_tb.bottom() - 1, fmt_tb.w, 1),
                [0xC4, 0xC0, 0xB4, 0xFF],
            );
        }

        for ctrl in self.format_toolbar_layouts(w, h) {
            let bg = if ctrl.pressed {
                [0xB8, 0xD4, 0xF4, 0xFF]
            } else if matches!(
                ctrl.control,
                FormatToolbarControl::FontFamilyCombo | FormatToolbarControl::FontSizeCombo
            ) {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0xF8, 0xFA, 0xFC, 0xFF]
            };
            fill_rect_rgba32(buf, width, ctrl.rect, bg);
            stroke_rect_rgba32(buf, width, ctrl.rect, [0x9C, 0xA8, 0xBC, 0xFF]);
            let style = match ctrl.control {
                FormatToolbarControl::Bold | FormatToolbarControl::TextColor | FormatToolbarControl::Bullets => {
                    TextStyle::bold(11.0)
                }
                FormatToolbarControl::Italic => TextStyle::new(11.0, false, true, false),
                _ => ui_style,
            };
            draw_text_rgba32(
                buf,
                width,
                ctrl.text_x,
                ctrl.text_y,
                &ctrl.label,
                [0x14, 0x20, 0x30, 0xFF],
                style,
                ctrl.rect.right() - 3,
            );
            if ctrl.control == FormatToolbarControl::TextColor {
                let c = self.active_format.color;
                let swatch = [
                    ((c >> 16) & 0xFF) as u8,
                    ((c >> 8) & 0xFF) as u8,
                    (c & 0xFF) as u8,
                    0xFF,
                ];
                fill_rect_rgba32(
                    buf,
                    width,
                    UiRect::new(ctrl.rect.x + 4, ctrl.rect.bottom() - 4, (ctrl.rect.w - 8).max(2), 2),
                    swatch,
                );
            }
        }

        if let Some(rr) = layout.ruler {
            fill_rect_rgba32(buf, width, rr, [0xE8, 0xE6, 0xDF, 0xFF]);
            let track_w = (rr.w - 24).clamp(120, 576);
            let track = UiRect::new(rr.x + 12, rr.y + 4, track_w, (rr.h - 8).max(12));
            fill_rect_rgba32(buf, width, track, [0xFF, 0xFF, 0xFF, 0xFF]);
            stroke_rect_rgba32(buf, width, track, [0xA8, 0xA8, 0xA0, 0xFF]);
            let ticks = self.ruler.ticks();
            let total = ticks.len().saturating_sub(1).max(1) as i32;
            let num_style = TextStyle::regular(9.0);
            let num_y = centered_text_y(track.y, track.h, num_style);
            for (ti, tick) in ticks.iter().enumerate() {
                let tx = track.x + (ti as i32) * (track.w - 1) / total;
                match tick.kind {
                    RulerTickKind::InchNumber(n) => {
                        let s = n.to_string();
                        let sw = measure_text_px(&s, num_style);
                        let nx = (tx - sw / 2).clamp(track.x + 1, (track.right() - sw - 1).max(track.x + 1));
                        draw_text_rgba32(buf, width, nx, num_y, &s, [0x28, 0x28, 0x28, 0xFF], num_style, track.right());
                    }
                    RulerTickKind::HalfInch => {
                        fill_rect_rgba32(buf, width, UiRect::new(tx, track.y + 3, 1, 7), [0x50, 0x50, 0x50, 0xFF]);
                    }
                    RulerTickKind::QuarterInch => {
                        fill_rect_rgba32(buf, width, UiRect::new(tx, track.y + 5, 1, 5), [0x70, 0x70, 0x70, 0xFF]);
                    }
                    RulerTickKind::EighthInch => {
                        fill_rect_rgba32(buf, width, UiRect::new(tx, track.y + 7, 1, 3), [0x90, 0x90, 0x90, 0xFF]);
                    }
                }
            }
            fill_rect_rgba32(buf, width, UiRect::new(rr.x, rr.bottom() - 1, rr.w, 1), [0xC0, 0xC0, 0xB8, 0xFF]);
        }

        // Document viewport with exact shared baselines, selection highlight, and aligned caret.
        let editor = layout.editor;
        fill_rect_rgba32(buf, width, editor, [0xFF, 0xFF, 0xFF, 0xFF]);
        let sel = self.selection.normalized();
        let lines = self.layout_document_lines(w, h);
        for line in &lines {
            if line.rect.y >= editor.bottom() {
                break;
            }
            if let Some((bx, by)) = line.bullet_pos {
                fill_rect_rgba32(buf, width, UiRect::new(bx, by - 2, 4, 4), [0x20, 0x20, 0x20, 0xFF]);
            }
            for run in &line.runs {
                let overlap_start = sel.start.max(run.char_start);
                let overlap_end = sel.end.min(run.char_end);
                let is_selected = overlap_start < overlap_end;
                let mut fg = [
                    ((run.color >> 16) & 0xFF) as u8,
                    ((run.color >> 8) & 0xFF) as u8,
                    (run.color & 0xFF) as u8,
                    0xFF,
                ];
                if is_selected {
                    let pre: String = run.text.chars().take(overlap_start - run.char_start).collect();
                    let mid: String = run
                        .text
                        .chars()
                        .skip(overlap_start - run.char_start)
                        .take(overlap_end - overlap_start)
                        .collect();
                    let sx = run.x + measure_text_px(&pre, run.style);
                    let sw = measure_text_px(&mid, run.style).max(2);
                    fill_rect_rgba32(
                        buf,
                        width,
                        UiRect::new(sx, line.rect.y, sw, line.rect.h),
                        [0x31, 0x6A, 0xC5, 0xFF],
                    );
                    if overlap_start == run.char_start && overlap_end == run.char_end {
                        fg = [0xFF, 0xFF, 0xFF, 0xFF];
                    }
                }
                draw_text_rgba32(
                    buf,
                    width,
                    run.x,
                    run.y,
                    &run.text,
                    fg,
                    run.style,
                    editor.right() - 4,
                );
                if run.underline && run.w > 0 {
                    fill_rect_rgba32(
                        buf,
                        width,
                        UiRect::new(run.x, run.underline_y, run.w.min((editor.right() - 4 - run.x).max(0)), 1),
                        fg,
                    );
                }
                if run.strikethrough && run.w > 0 {
                    fill_rect_rgba32(
                        buf,
                        width,
                        UiRect::new(run.x, run.strike_y, run.w.min((editor.right() - 4 - run.x).max(0)), 1),
                        fg,
                    );
                }
            }
        }

        // Draw active caret aligned to the exact line baseline and glyph advance.
        let caret = self.caret_metrics(w, h);
        if caret.rect.y < editor.bottom() {
            fill_rect_rgba32(buf, width, caret.rect, [0x00, 0x00, 0x00, 0xFF]);
        }

        if let Some(sb) = layout.status_bar {
            fill_rect_rgba32(buf, width, sb, [0xEC, 0xE9, 0xD8, 0xFF]);
            fill_rect_rgba32(buf, width, UiRect::new(sb.x, sb.y, sb.w, 1), [0xC0, 0xBC, 0xAE, 0xFF]);
            let sy = centered_text_y(sb.y, sb.h, ui_style);
            draw_text_rgba32(
                buf,
                width,
                sb.x + 8,
                sy,
                &self.status_text,
                [0x20, 0x20, 0x20, 0xFF],
                ui_style,
                sb.right() - 6,
            );
        }
    }
}

/// Computed layout for a classic WordPad menu bar item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WordPadMenuItemLayout {
    pub index: usize,
    pub label: String,
    pub rect: UiRect,
    pub text_x: i32,
    pub text_y: i32,
}

/// Computed layout for a WordPad Ribbon tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WordPadRibbonTabLayout {
    pub tab: WordPadRibbonTab,
    pub label: &'static str,
    pub rect: UiRect,
    pub text_x: i32,
    pub text_y: i32,
    pub active: bool,
}

/// Computed layout for a WordPad Standard Toolbar button.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WordPadToolbarButtonLayout {
    pub action: StandardToolbarAction,
    pub command_id: u16,
    pub label: &'static str,
    pub rect: UiRect,
    pub text_x: i32,
    pub text_y: i32,
}

/// Computed layout for a WordPad Formatting Toolbar control.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WordPadFormatControlLayout {
    pub control: FormatToolbarControl,
    pub rect: UiRect,
    pub label: String,
    pub text_x: i32,
    pub text_y: i32,
    pub pressed: bool,
}

/// Computed layout for a single styled run with shared baseline alignment.
#[derive(Debug, Clone, PartialEq)]
pub struct WordPadRunLayout {
    pub para_index: usize,
    pub char_start: usize,
    pub char_end: usize,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub baseline_y: i32,
    pub underline_y: i32,
    pub strike_y: i32,
    pub style: TextStyle,
    pub underline: bool,
    pub strikethrough: bool,
    pub color: u32,
    pub text: String,
}

/// Computed layout for a single WordPad paragraph line.
#[derive(Debug, Clone, PartialEq)]
pub struct WordPadLineLayout {
    pub para_index: usize,
    pub char_start: usize,
    pub char_end: usize,
    pub rect: UiRect,
    pub text_x: i32,
    pub text_w: i32,
    pub baseline_y: i32,
    pub ascent: i32,
    pub descent: i32,
    pub bullet_pos: Option<(i32, i32)>,
    pub runs: Vec<WordPadRunLayout>,
}

/// Exact pixel metrics of the active WordPad caret.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WordPadCaretMetrics {
    pub rect: UiRect,
    pub baseline_y: i32,
    pub para_index: usize,
    pub column: usize,
    pub char_offset: usize,
}

/// Hit-test target returned by `WordPadState::hit_test` and `handle_mouse_down`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WordPadHitTarget {
    MenuItem(usize),
    RibbonTab(WordPadRibbonTab),
    StandardButton(StandardToolbarAction, u16),
    FormatControl(FormatToolbarControl),
    Ruler(i32),
    Editor(usize),
    StatusBar,
    None,
}

pub(crate) fn fill_rect_rgba32(buf: &mut [u8], stride_px: usize, rect: UiRect, rgba: [u8; 4]) {
    if stride_px == 0 || rect.w <= 0 || rect.h <= 0 || rgba[3] == 0 {
        return;
    }
    let fb_h = (buf.len() / (stride_px * 4)) as i32;
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(stride_px as i32);
    let y1 = rect.bottom().min(fb_h);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for y in y0..y1 {
        let row = (y as usize) * stride_px;
        for x in x0..x1 {
            let idx = (row + x as usize) * 4;
            if idx + 3 < buf.len() {
                buf[idx..idx + 4].copy_from_slice(&rgba);
            }
        }
    }
}

pub(crate) fn stroke_rect_rgba32(buf: &mut [u8], stride_px: usize, rect: UiRect, rgba: [u8; 4]) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    fill_rect_rgba32(buf, stride_px, UiRect::new(rect.x, rect.y, rect.w, 1), rgba);
    fill_rect_rgba32(buf, stride_px, UiRect::new(rect.x, rect.bottom() - 1, rect.w, 1), rgba);
    fill_rect_rgba32(buf, stride_px, UiRect::new(rect.x, rect.y, 1, rect.h), rgba);
    fill_rect_rgba32(buf, stride_px, UiRect::new(rect.right() - 1, rect.y, 1, rect.h), rgba);
}

fn split_paragraph_runs(runs: &[StyledRun], char_offset: usize) -> (Vec<StyledRun>, Vec<StyledRun>) {
    let mut before = Vec::new();
    let mut after = Vec::new();
    let mut acc = 0usize;
    for run in runs {
        let rlen = run.text.chars().count();
        if acc + rlen <= char_offset {
            before.push(run.clone());
        } else if acc >= char_offset {
            after.push(run.clone());
        } else {
            let split_at = char_offset - acc;
            let byte_idx = run
                .text
                .char_indices()
                .nth(split_at)
                .map_or(run.text.len(), |(i, _)| i);
            let left_str = &run.text[..byte_idx];
            let right_str = &run.text[byte_idx..];
            if !left_str.is_empty() {
                let mut l = run.clone();
                l.text = left_str.to_string();
                before.push(l);
            }
            if !right_str.is_empty() {
                let mut r = run.clone();
                r.text = right_str.to_string();
                after.push(r);
            }
        }
        acc += rlen;
    }
    (before, after)
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn search_chars(
    haystack: &[char],
    needle: &[char],
    start: usize,
    match_case: bool,
    whole_word: bool,
) -> Option<usize> {
    if needle.is_empty() || start + needle.len() > haystack.len() {
        return None;
    }
    for i in start..=(haystack.len() - needle.len()) {
        let mut ok = true;
        for j in 0..needle.len() {
            let hc = haystack[i + j];
            let nc = needle[j];
            let eq = if match_case {
                hc == nc
            } else {
                hc.to_lowercase().eq(nc.to_lowercase())
            };
            if !eq {
                ok = false;
                break;
            }
        }
        if !ok {
            continue;
        }
        if whole_word {
            let left_ok = i == 0 || !is_word_char(haystack[i - 1]);
            let right_ok = i + needle.len() == haystack.len() || !is_word_char(haystack[i + needle.len()]);
            if !left_ok || !right_ok {
                continue;
            }
        }
        return Some(i);
    }
    None
}

fn escape_rtf_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '\t' => out.push_str("\\tab "),
            c if (c as u32) < 0x80 => out.push(c),
            c => {
                let code = c as i32;
                let signed = if code > 32767 { code - 65536 } else { code };
                out.push_str(&format!("\\u{signed}?"));
            }
        }
    }
    out
}

#[derive(Debug, Clone)]
struct RtfGroupState {
    fmt: CharFormat,
    skip_destination: bool,
    in_fonttbl: bool,
    in_colortbl: bool,
    in_pn: bool,
}

fn parse_rtf_document(rtf: &str) -> Result<Vec<Paragraph>, &'static str> {
    let bytes = rtf.as_bytes();
    let mut i = 0usize;

    let mut font_table: Vec<(usize, String)> = Vec::new();
    let mut color_table: Vec<u32> = Vec::new();

    let mut stack: Vec<RtfGroupState> = Vec::new();
    let mut cur = RtfGroupState {
        fmt: CharFormat::default(),
        skip_destination: false,
        in_fonttbl: false,
        in_colortbl: false,
        in_pn: false,
    };

    let mut paragraphs: Vec<Paragraph> = vec![Paragraph::default()];
    let mut current_font_id: Option<usize> = None;
    let mut current_font_name = String::new();
    let mut col_r: u32 = 0;
    let mut col_g: u32 = 0;
    let mut col_b: u32 = 0;
    let mut col_has_value = false;

    while i < bytes.len() {
        let b = bytes[i];
        match b {
            b'{' => {
                stack.push(cur.clone());
                i += 1;
            }
            b'}' => {
                if cur.in_fonttbl {
                    if let Some(fid) = current_font_id.take() {
                        let clean = current_font_name.trim().trim_end_matches(';').trim();
                        if !clean.is_empty() {
                            font_table.push((fid, clean.to_string()));
                        }
                        current_font_name.clear();
                    }
                }
                if let Some(prev) = stack.pop() {
                    cur = prev;
                } else {
                    return Err("unbalanced closing brace in RTF");
                }
                i += 1;
            }
            b'\r' | b'\n' => {
                i += 1;
            }
            b'\\' => {
                i += 1;
                if i >= bytes.len() {
                    break;
                }
                let next = bytes[i];
                match next {
                    b'\\' | b'{' | b'}' => {
                        if !cur.skip_destination && !cur.in_fonttbl && !cur.in_colortbl && !cur.in_pn {
                            append_char_to_paragraph(paragraphs.last_mut().unwrap(), next as char, &cur.fmt);
                        }
                        i += 1;
                    }
                    b'*' => {
                        // Look ahead for `\pn` so we still detect WordPad bullet lists.
                        if rtf[i + 1..].starts_with("\\pn") {
                            cur.in_pn = true;
                        } else {
                            cur.skip_destination = true;
                        }
                        i += 1;
                    }
                    b'\'' => {
                        if i + 2 < bytes.len() {
                            let hex = &rtf[i + 1..i + 3];
                            if let Ok(val) = u8::from_str_radix(hex, 16) {
                                if !cur.skip_destination && !cur.in_fonttbl && !cur.in_colortbl && !cur.in_pn {
                                    append_char_to_paragraph(paragraphs.last_mut().unwrap(), val as char, &cur.fmt);
                                }
                            }
                            i += 3;
                        } else {
                            i += 1;
                        }
                    }
                    b'~' => {
                        if !cur.skip_destination && !cur.in_fonttbl && !cur.in_colortbl && !cur.in_pn {
                            append_char_to_paragraph(paragraphs.last_mut().unwrap(), ' ', &cur.fmt);
                        }
                        i += 1;
                    }
                    c if c.is_ascii_alphabetic() => {
                        let word_start = i;
                        while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                            i += 1;
                        }
                        let word = &rtf[word_start..i];
                        let num_start = i;
                        if i < bytes.len() && (bytes[i] == b'-' || bytes[i].is_ascii_digit()) {
                            i += 1;
                            while i < bytes.len() && bytes[i].is_ascii_digit() {
                                i += 1;
                            }
                        }
                        let param: Option<i32> = if i > num_start {
                            rtf[num_start..i].parse::<i32>().ok()
                        } else {
                            None
                        };
                        if i < bytes.len() && bytes[i] == b' ' {
                            i += 1;
                        }

                        match word {
                            "fonttbl" => cur.in_fonttbl = true,
                            "colortbl" => {
                                cur.in_colortbl = true;
                                col_r = 0;
                                col_g = 0;
                                col_b = 0;
                                col_has_value = false;
                            }
                            "pn" => cur.in_pn = true,
                            "pnlvlblt" => {
                                if let Some(p) = paragraphs.last_mut() {
                                    p.bulleted = true;
                                }
                            }
                            "red" if cur.in_colortbl => {
                                col_r = param.unwrap_or(0).clamp(0, 255) as u32;
                                col_has_value = true;
                            }
                            "green" if cur.in_colortbl => {
                                col_g = param.unwrap_or(0).clamp(0, 255) as u32;
                                col_has_value = true;
                            }
                            "blue" if cur.in_colortbl => {
                                col_b = param.unwrap_or(0).clamp(0, 255) as u32;
                                col_has_value = true;
                            }
                            "f" => {
                                let fid = param.unwrap_or(0).max(0) as usize;
                                if cur.in_fonttbl {
                                    current_font_id = Some(fid);
                                    current_font_name.clear();
                                } else if let Some((_, name)) = font_table.iter().find(|(id, _)| *id == fid) {
                                    cur.fmt.font_family = name.clone();
                                }
                            }
                            "b" if !cur.skip_destination && !cur.in_pn => {
                                cur.fmt.bold = param != Some(0);
                            }
                            "i" if !cur.skip_destination && !cur.in_pn => {
                                cur.fmt.italic = param != Some(0);
                            }
                            "ul" if !cur.skip_destination && !cur.in_pn => {
                                cur.fmt.underline = param != Some(0);
                            }
                            "ulnone" if !cur.skip_destination && !cur.in_pn => {
                                cur.fmt.underline = false;
                            }
                            "fs" if !cur.skip_destination && !cur.in_pn => {
                                if let Some(half_pts) = param {
                                    cur.fmt.font_pt = (half_pts.max(2) / 2) as u16;
                                }
                            }
                            "cf" if !cur.skip_destination && !cur.in_pn => {
                                let cidx = param.unwrap_or(0).max(0) as usize;
                                if let Some(&rgb) = color_table.get(cidx) {
                                    cur.fmt.color = rgb;
                                }
                            }
                            "pard" if !cur.skip_destination => {
                                if let Some(p) = paragraphs.last_mut() {
                                    p.alignment = ParagraphAlignment::Left;
                                    p.bulleted = false;
                                    p.left_indent_twips = 0;
                                    p.first_line_indent_twips = 0;
                                }
                            }
                            "ql" if !cur.skip_destination => {
                                if let Some(p) = paragraphs.last_mut() {
                                    p.alignment = ParagraphAlignment::Left;
                                }
                            }
                            "qc" if !cur.skip_destination => {
                                if let Some(p) = paragraphs.last_mut() {
                                    p.alignment = ParagraphAlignment::Center;
                                }
                            }
                            "qr" if !cur.skip_destination => {
                                if let Some(p) = paragraphs.last_mut() {
                                    p.alignment = ParagraphAlignment::Right;
                                }
                            }
                            "li" if !cur.skip_destination => {
                                if let Some(p) = paragraphs.last_mut() {
                                    p.left_indent_twips = param.unwrap_or(0);
                                }
                            }
                            "fi" if !cur.skip_destination => {
                                if let Some(p) = paragraphs.last_mut() {
                                    p.first_line_indent_twips = param.unwrap_or(0);
                                }
                            }
                            "par" | "line" if !cur.skip_destination && !cur.in_fonttbl && !cur.in_colortbl => {
                                if let Some(p) = paragraphs.last_mut() {
                                    p.normalize();
                                }
                                paragraphs.push(Paragraph::default());
                            }
                            "tab" if !cur.skip_destination && !cur.in_fonttbl && !cur.in_colortbl && !cur.in_pn => {
                                append_char_to_paragraph(paragraphs.last_mut().unwrap(), '\t', &cur.fmt);
                            }
                            "u" if !cur.skip_destination && !cur.in_fonttbl && !cur.in_colortbl && !cur.in_pn => {
                                if let Some(code) = param {
                                    let u = if code < 0 { (code + 65536) as u32 } else { code as u32 };
                                    if let Some(ch) = char::from_u32(u) {
                                        append_char_to_paragraph(paragraphs.last_mut().unwrap(), ch, &cur.fmt);
                                    }
                                    // Skip the single ASCII fallback character following `\uN`.
                                    if i < bytes.len() && bytes[i] == b'?' {
                                        i += 1;
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                    _ => {
                        i += 1;
                    }
                }
            }
            _ => {
                let ch = rtf[i..].chars().next().unwrap_or(' ');
                i += ch.len_utf8();
                if cur.in_colortbl {
                    if ch == ';' {
                        if col_has_value {
                            color_table.push((col_r << 16) | (col_g << 8) | col_b);
                        } else {
                            color_table.push(DEFAULT_TEXT_COLOR);
                        }
                        col_r = 0;
                        col_g = 0;
                        col_b = 0;
                        col_has_value = false;
                    }
                } else if cur.in_fonttbl {
                    if ch == ';' {
                        if let Some(fid) = current_font_id.take() {
                            let clean = current_font_name.trim();
                            if !clean.is_empty() {
                                font_table.push((fid, clean.to_string()));
                            }
                            current_font_name.clear();
                        }
                    } else {
                        current_font_name.push(ch);
                    }
                } else if !cur.skip_destination && !cur.in_pn {
                    append_char_to_paragraph(paragraphs.last_mut().unwrap(), ch, &cur.fmt);
                }
            }
        }
    }

    for p in &mut paragraphs {
        p.normalize();
    }
    Ok(paragraphs)
}

fn append_char_to_paragraph(para: &mut Paragraph, ch: char, fmt: &CharFormat) {
    if let Some(last) = para.runs.last_mut() {
        if last.format() == *fmt {
            last.text.push(ch);
            return;
        }
    }
    let mut s = String::new();
    s.push(ch);
    para.runs.push(StyledRun::new(s, fmt));
}
