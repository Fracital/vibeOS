#![forbid(unsafe_code)]

//! Wave 300: 1:1 Windows `conhost.exe` / `cmd.exe` Properties Dialog, System Menu,
//! QuickEdit Mouse Selection, and Scrollback Find engine.
//!
//! Covers:
//! 1. `ConhostConfig` matching `HKEY_CURRENT_USER\Console` and `NT_CONSOLE_PROPS`:
//!    Options (cursor size, fullscreen, command history, QuickEdit, Insert Mode,
//!    Ctrl key shortcuts), Font (Raster Fonts / Lucida Console / Consolas, sizes
//!    8..24, bold), Layout (buffer size, window size, window position, auto
//!    position, wrap text on resize), and Colors (classic VGA 16-color palette,
//!    Windows 10 Campbell palette preset, screen/popup fg/bg indices, opacity
//!    30..=100%).
//! 2. Interactive 4-tab `ConhostPropertiesDialog` (`Options`, `Font`, `Layout`,
//!    `Colors`) with click and Ctrl+Tab navigation, live RGBA32 390x440 sheet
//!    renderer (`render_conhost_properties_rgba32`), exact control hit-testing
//!    (`hit_test_click`), and `OK` / `Cancel` / `Apply` snapshot semantics.
//! 3. Authentic `conhost.exe` System Menu (`conhost_system_menu`) with `Restore`,
//!    `Move`, `Size`, `Minimize`, `Maximize`, `Close (Alt+F4)`, separator,
//!    `Edit > (Mark, Copy, Paste, Select All, Scroll, Find...)`, `Defaults`,
//!    and `Properties`.
//! 4. QuickEdit Selection (`ConsoleSelectionState`) supporting rectangular and
//!    stream selection, `select_all`, and exact `conhost.exe` right-click
//!    copy-if-selected / paste-if-empty behavior, plus `Ctrl+F` scrollback
//!    search (`ConsoleFindState`, `find_in_lines`) with Up/Down direction and
//!    case sensitivity.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// 1. Palettes & ConhostConfig (HKCU\Console / NT_CONSOLE_PROPS)
// ============================================================================

/// Classic Windows `conhost.exe` 16-color VGA palette (`0x00RRGGBB`).
pub const CLASSIC_VGA_PALETTE: [u32; 16] = [
    0x0000_0000, // 0: Black
    0x0000_0080, // 1: Dark Blue
    0x0000_8000, // 2: Dark Green
    0x0000_8080, // 3: Dark Cyan
    0x0080_0000, // 4: Dark Red
    0x0080_0080, // 5: Dark Magenta
    0x0080_8000, // 6: Dark Yellow (Olive)
    0x00C0_C0C0, // 7: Gray (Silver)
    0x0080_8080, // 8: Dark Gray
    0x0000_00FF, // 9: Blue
    0x0000_FF00, // 10: Green
    0x0000_FFFF, // 11: Cyan
    0x00FF_0000, // 12: Red
    0x00FF_00FF, // 13: Magenta
    0x00FF_FF00, // 14: Yellow
    0x00FF_FFFF, // 15: White
];

/// Windows 10 (1709+) / Windows 11 Campbell 16-color palette (`0x00RRGGBB`).
pub const CAMPBELL_PALETTE: [u32; 16] = [
    0x000C_0C0C, // 0: Black
    0x0000_37DA, // 1: Dark Blue
    0x0013_A10E, // 2: Dark Green
    0x003A_96DD, // 3: Dark Cyan
    0x00C5_0F1F, // 4: Dark Red
    0x0088_1798, // 5: Dark Magenta
    0x00C1_9C00, // 6: Dark Yellow
    0x00CC_CCCC, // 7: Gray
    0x0076_7676, // 8: Dark Gray
    0x003B_78FF, // 9: Blue
    0x0016_C60C, // 10: Green
    0x0061_D6D6, // 11: Cyan
    0x00E7_4856, // 12: Red
    0x00B4_009E, // 13: Magenta
    0x00F9_F1A5, // 14: Yellow
    0x00F2_F2F2, // 15: White
];

/// Standard point/pixel sizes exposed by the `conhost.exe` Font tab.
pub const VALID_FONT_SIZES: [u8; 8] = [8, 10, 12, 14, 16, 18, 20, 24];

/// Built-in console palette presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ConsolePalettePreset {
    ClassicVga,
    Campbell,
}

/// Cursor height percentage (`HKCU\Console\CursorSize`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum CursorSize {
    Small = 25,
    Medium = 50,
    Large = 100,
}

impl CursorSize {
    pub const fn as_percent(self) -> u8 {
        self as u8
    }

    pub const fn from_percent(pct: u8) -> Self {
        if pct <= 33 {
            Self::Small
        } else if pct <= 66 {
            Self::Medium
        } else {
            Self::Large
        }
    }
}

/// Console font faces exposed by the `conhost.exe` Font tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ConsoleFontFace {
    RasterFonts,
    LucidaConsole,
    Consolas,
}

impl ConsoleFontFace {
    pub const ALL: [Self; 3] = [Self::RasterFonts, Self::LucidaConsole, Self::Consolas];

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::RasterFonts => "Raster Fonts",
            Self::LucidaConsole => "Lucida Console",
            Self::Consolas => "Consolas",
        }
    }

    /// Approximate character cell width and height in pixels for a given size.
    pub const fn cell_metrics(self, font_size: u8) -> (u16, u16) {
        let h = font_size as u16;
        let w = match self {
            Self::RasterFonts => {
                if font_size <= 8 {
                    8
                } else if font_size <= 12 {
                    8
                } else {
                    (h * 5) / 8
                }
            }
            Self::LucidaConsole => (h * 6) / 10,
            Self::Consolas => (h * 55) / 100,
        };
        let clamped_w = if w < 4 { 4 } else { w };
        let clamped_h = if h < 8 { 8 } else { h };
        (clamped_w, clamped_h)
    }
}

/// Complete Windows `conhost.exe` configuration matching `HKCU\Console` and
/// `NT_CONSOLE_PROPS`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConhostConfig {
    // Options tab
    pub cursor_size: CursorSize,
    pub fullscreen: bool,
    pub history_buffer_size: u16,
    pub history_num_buffers: u16,
    pub discard_old_duplicates: bool,
    pub quick_edit: bool,
    pub insert_mode: bool,
    pub ctrl_key_shortcuts: bool,

    // Font tab
    pub font_face: ConsoleFontFace,
    pub font_size: u8,
    pub font_bold: bool,

    // Layout tab
    pub buffer_cols: u16,
    pub buffer_rows: u16,
    pub window_cols: u16,
    pub window_rows: u16,
    pub window_left: i32,
    pub window_top: i32,
    pub auto_position: bool,
    pub wrap_text_on_resize: bool,

    // Colors tab
    pub palette: [u32; 16],
    pub screen_fg: u8,
    pub screen_bg: u8,
    pub popup_fg: u8,
    pub popup_bg: u8,
    pub opacity_pct: u8,
}

impl Default for ConhostConfig {
    fn default() -> Self {
        Self::classic_default()
    }
}

impl ConhostConfig {
    /// Classic Windows `conhost.exe` defaults with the classic VGA 16-color table.
    pub const fn classic_default() -> Self {
        Self {
            cursor_size: CursorSize::Small,
            fullscreen: false,
            history_buffer_size: 50,
            history_num_buffers: 4,
            discard_old_duplicates: false,
            quick_edit: true,
            insert_mode: true,
            ctrl_key_shortcuts: true,

            font_face: ConsoleFontFace::Consolas,
            font_size: 16,
            font_bold: false,

            buffer_cols: 80,
            buffer_rows: 300,
            window_cols: 80,
            window_rows: 25,
            window_left: 0,
            window_top: 0,
            auto_position: true,
            wrap_text_on_resize: true,

            palette: CLASSIC_VGA_PALETTE,
            screen_fg: 7,
            screen_bg: 0,
            popup_fg: 5,
            popup_bg: 15,
            opacity_pct: 100,
        }
    }

    /// Windows 10 (1709+) / Windows 11 defaults using the Campbell palette.
    pub const fn win10_campbell_default() -> Self {
        let mut cfg = Self::classic_default();
        cfg.palette = CAMPBELL_PALETTE;
        cfg.buffer_cols = 120;
        cfg.buffer_rows = 9001;
        cfg.window_cols = 120;
        cfg.window_rows = 30;
        cfg
    }

    /// Apply a built-in 16-color palette preset.
    pub fn apply_palette_preset(&mut self, preset: ConsolePalettePreset) {
        self.palette = match preset {
            ConsolePalettePreset::ClassicVga => CLASSIC_VGA_PALETTE,
            ConsolePalettePreset::Campbell => CAMPBELL_PALETTE,
        };
    }

    /// Extract `(r, g, b)` components of palette index `idx & 0x0F`.
    pub const fn palette_rgb(&self, idx: u8) -> (u8, u8, u8) {
        let c = self.palette[(idx & 0x0F) as usize];
        (((c >> 16) & 0xFF) as u8, ((c >> 8) & 0xFF) as u8, (c & 0xFF) as u8)
    }

    /// Update palette entry `idx & 0x0F` with `(r, g, b)`.
    pub fn set_palette_rgb(&mut self, idx: u8, r: u8, g: u8, b: u8) {
        self.palette[(idx & 0x0F) as usize] =
            ((r as u32) << 16) | ((g as u32) << 8) | (b as u32);
    }

    /// Convert a palette entry to a Win32 `COLORREF` (`0x00BBGGRR`) as stored
    /// in `HKCU\Console\ColorTable00..ColorTable15`.
    pub const fn palette_colorref(&self, idx: u8) -> u32 {
        let (r, g, b) = self.palette_rgb(idx);
        ((b as u32) << 16) | ((g as u32) << 8) | (r as u32)
    }

    /// Packed `ScreenColors` DWORD/WORD (`(bg << 4) | fg`).
    pub const fn screen_colors_word(&self) -> u16 {
        (((self.screen_bg & 0x0F) as u16) << 4) | ((self.screen_fg & 0x0F) as u16)
    }

    /// Packed `PopupColors` DWORD/WORD (`(bg << 4) | fg`).
    pub const fn popup_colors_word(&self) -> u16 {
        (((self.popup_bg & 0x0F) as u16) << 4) | ((self.popup_fg & 0x0F) as u16)
    }

    /// Clamp all fields to valid `conhost.exe` ranges.
    pub fn sanitize(&mut self) {
        self.history_buffer_size = self.history_buffer_size.clamp(1, 999);
        self.history_num_buffers = self.history_num_buffers.clamp(1, 999);
        if !VALID_FONT_SIZES.contains(&self.font_size) {
            self.font_size = nearest_valid_font_size(self.font_size);
        }
        self.buffer_cols = self.buffer_cols.clamp(1, 9999);
        self.buffer_rows = self.buffer_rows.clamp(1, 9999);
        self.window_cols = self.window_cols.clamp(1, self.buffer_cols);
        self.window_rows = self.window_rows.clamp(1, self.buffer_rows);
        self.screen_fg &= 0x0F;
        self.screen_bg &= 0x0F;
        self.popup_fg &= 0x0F;
        self.popup_bg &= 0x0F;
        self.opacity_pct = self.opacity_pct.clamp(30, 100);
        for c in &mut self.palette {
            *c &= 0x00FF_FFFF;
        }
    }

    /// Export `HKCU\Console` DWORD registry values matching `conhost.exe`.
    pub fn to_registry_dwords(&self) -> Vec<(String, u32)> {
        let mut out = Vec::with_capacity(32);
        out.push(("CursorSize".to_string(), self.cursor_size.as_percent() as u32));
        out.push(("FullScreen".to_string(), u32::from(self.fullscreen)));
        out.push(("HistoryBufferSize".to_string(), self.history_buffer_size as u32));
        out.push(("NumberOfHistoryBuffers".to_string(), self.history_num_buffers as u32));
        out.push(("HistoryNoDup".to_string(), u32::from(self.discard_old_duplicates)));
        out.push(("QuickEdit".to_string(), u32::from(self.quick_edit)));
        out.push(("InsertMode".to_string(), u32::from(self.insert_mode)));
        out.push(("CtrlKeyShortcutsDisabled".to_string(), u32::from(!self.ctrl_key_shortcuts)));
        out.push(("FontWeight".to_string(), if self.font_bold { 700 } else { 400 }));
        out.push(("FontSize".to_string(), (self.font_size as u32) << 16));
        out.push((
            "ScreenBufferSize".to_string(),
            ((self.buffer_rows as u32) << 16) | (self.buffer_cols as u32),
        ));
        out.push((
            "WindowSize".to_string(),
            ((self.window_rows as u32) << 16) | (self.window_cols as u32),
        ));
        out.push(("LineWrap".to_string(), u32::from(self.wrap_text_on_resize)));
        out.push(("ScreenColors".to_string(), self.screen_colors_word() as u32));
        out.push(("PopupColors".to_string(), self.popup_colors_word() as u32));
        out.push((
            "WindowAlpha".to_string(),
            ((self.opacity_pct as u32) * 255) / 100,
        ));
        for i in 0..16u8 {
            out.push((format!("ColorTable{i:02}"), self.palette_colorref(i)));
        }
        out
    }
}

fn nearest_valid_font_size(size: u8) -> u8 {
    let mut best = VALID_FONT_SIZES[0];
    let mut best_diff = size.abs_diff(best);
    for &candidate in &VALID_FONT_SIZES[1..] {
        let diff = size.abs_diff(candidate);
        if diff < best_diff {
            best = candidate;
            best_diff = diff;
        }
    }
    best
}

// ============================================================================
// 2. Interactive 4-Tab ConhostPropertiesDialog + RGBA32 Renderer
// ============================================================================

/// Fixed sheet width of the Windows `conhost.exe` Properties dialog in pixels.
pub const PROPERTIES_DIALOG_WIDTH: u32 = 390;
/// Fixed sheet height of the Windows `conhost.exe` Properties dialog in pixels.
pub const PROPERTIES_DIALOG_HEIGHT: u32 = 440;

/// Active tab of `ConhostPropertiesDialog`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PropertiesTab {
    Options,
    Font,
    Layout,
    Colors,
}

impl PropertiesTab {
    pub const ALL: [Self; 4] = [Self::Options, Self::Font, Self::Layout, Self::Colors];

    pub const fn index(self) -> usize {
        match self {
            Self::Options => 0,
            Self::Font => 1,
            Self::Layout => 2,
            Self::Colors => 3,
        }
    }

    pub const fn title(self) -> &'static str {
        match self {
            Self::Options => "Options",
            Self::Font => "Font",
            Self::Layout => "Layout",
            Self::Colors => "Colors",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Options => Self::Font,
            Self::Font => Self::Layout,
            Self::Layout => Self::Colors,
            Self::Colors => Self::Options,
        }
    }

    pub const fn prev(self) -> Self {
        match self {
            Self::Options => Self::Colors,
            Self::Font => Self::Options,
            Self::Layout => Self::Font,
            Self::Colors => Self::Layout,
        }
    }
}

/// Which color slot the Colors tab swatch bar currently edits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ColorTarget {
    ScreenText,
    ScreenBackground,
    PopupText,
    PopupBackground,
}

impl ColorTarget {
    pub const ALL: [Self; 4] = [
        Self::ScreenText,
        Self::ScreenBackground,
        Self::PopupText,
        Self::PopupBackground,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::ScreenText => "Screen Text",
            Self::ScreenBackground => "Screen Background",
            Self::PopupText => "Popup Text",
            Self::PopupBackground => "Popup Background",
        }
    }
}

/// Result returned by dialog input handlers (`hit_test_click`, keyboard shortcuts).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DialogAction {
    None,
    Redraw,
    Apply(ConhostConfig),
    Cancel,
}

/// Interactive 4-tab Windows `conhost.exe` Properties dialog state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConhostPropertiesDialog {
    pub title: String,
    pub is_defaults: bool,
    pub open: bool,
    pub active_tab: PropertiesTab,
    pub draft: ConhostConfig,
    pub snapshot: ConhostConfig,
    pub color_target: ColorTarget,
    pub selected_palette_index: u8,
    pub dirty: bool,
}

impl ConhostPropertiesDialog {
    /// Create a Properties dialog for a specific console window.
    pub fn new(mut initial: ConhostConfig) -> Self {
        initial.sanitize();
        let selected_palette_index = initial.screen_fg;
        Self {
            title: "\"Command Prompt\" Properties".to_string(),
            is_defaults: false,
            open: true,
            active_tab: PropertiesTab::Options,
            snapshot: initial.clone(),
            draft: initial,
            color_target: ColorTarget::ScreenText,
            selected_palette_index,
            dirty: false,
        }
    }

    /// Create a Console Defaults dialog (`System Menu -> Defaults`).
    pub fn for_defaults(initial: ConhostConfig) -> Self {
        let mut dlg = Self::new(initial);
        dlg.title = "Console Window Properties".to_string();
        dlg.is_defaults = true;
        dlg
    }

    /// Re-open the dialog with a fresh live configuration snapshot.
    pub fn open_with(&mut self, mut config: ConhostConfig) {
        config.sanitize();
        self.snapshot = config.clone();
        self.draft = config;
        self.open = true;
        self.dirty = false;
        self.sync_selected_palette_from_target();
    }

    /// Switch the active tab directly.
    pub fn switch_tab(&mut self, tab: PropertiesTab) {
        self.active_tab = tab;
        if tab == PropertiesTab::Colors {
            self.sync_selected_palette_from_target();
        }
    }

    /// Handle `Ctrl+Tab` (forward) or `Ctrl+Shift+Tab` (backward).
    pub fn handle_ctrl_tab(&mut self, shift: bool) -> DialogAction {
        if !self.open {
            return DialogAction::None;
        }
        self.active_tab = if shift {
            self.active_tab.prev()
        } else {
            self.active_tab.next()
        };
        if self.active_tab == PropertiesTab::Colors {
            self.sync_selected_palette_from_target();
        }
        DialogAction::Redraw
    }

    /// Handle `Escape`: revert edits to snapshot and close.
    pub fn handle_key_escape(&mut self) -> DialogAction {
        self.cancel()
    }

    /// Handle `Enter`: commit edits and close.
    pub fn handle_key_enter(&mut self) -> DialogAction {
        self.ok()
    }

    /// Commit `draft` as the new snapshot, keep dialog open, and return `Apply`.
    pub fn apply(&mut self) -> DialogAction {
        self.draft.sanitize();
        self.snapshot = self.draft.clone();
        self.dirty = false;
        DialogAction::Apply(self.draft.clone())
    }

    /// Commit `draft` as the new snapshot, close dialog, and return `Apply`.
    pub fn ok(&mut self) -> DialogAction {
        self.draft.sanitize();
        self.snapshot = self.draft.clone();
        self.dirty = false;
        self.open = false;
        DialogAction::Apply(self.draft.clone())
    }

    /// Discard edits by reverting `draft` to `snapshot`, close dialog, and return `Cancel`.
    pub fn cancel(&mut self) -> DialogAction {
        self.draft = self.snapshot.clone();
        self.dirty = false;
        self.open = false;
        self.sync_selected_palette_from_target();
        DialogAction::Cancel
    }

    fn mark_dirty(&mut self) {
        self.draft.sanitize();
        self.dirty = self.draft != self.snapshot;
    }

    fn sync_selected_palette_from_target(&mut self) {
        self.selected_palette_index = match self.color_target {
            ColorTarget::ScreenText => self.draft.screen_fg,
            ColorTarget::ScreenBackground => self.draft.screen_bg,
            ColorTarget::PopupText => self.draft.popup_fg,
            ColorTarget::PopupBackground => self.draft.popup_bg,
        } & 0x0F;
    }

    fn assign_palette_to_target(&mut self, idx: u8) {
        let idx = idx & 0x0F;
        self.selected_palette_index = idx;
        match self.color_target {
            ColorTarget::ScreenText => self.draft.screen_fg = idx,
            ColorTarget::ScreenBackground => self.draft.screen_bg = idx,
            ColorTarget::PopupText => self.draft.popup_fg = idx,
            ColorTarget::PopupBackground => self.draft.popup_bg = idx,
        }
        self.mark_dirty();
    }

    /// Hit-test a left mouse click in dialog-local coordinates `(x, y)` where
    /// `(0, 0)` is the top-left of the 390x440 dialog.
    pub fn hit_test_click(&mut self, x: i32, y: i32) -> DialogAction {
        if !self.open {
            return DialogAction::None;
        }
        if x < 0
            || y < 0
            || x >= PROPERTIES_DIALOG_WIDTH as i32
            || y >= PROPERTIES_DIALOG_HEIGHT as i32
        {
            return DialogAction::None;
        }

        // Title bar close 'X' button
        if Rect::TITLE_CLOSE.contains(x, y) {
            return self.cancel();
        }

        // Bottom OK / Cancel / Apply buttons
        if Rect::BTN_OK.contains(x, y) {
            return self.ok();
        }
        if Rect::BTN_CANCEL.contains(x, y) {
            return self.cancel();
        }
        if Rect::BTN_APPLY.contains(x, y) {
            return self.apply();
        }

        // Tab headers
        for tab in PropertiesTab::ALL {
            if tab_header_rect(tab).contains(x, y) {
                if self.active_tab != tab {
                    self.switch_tab(tab);
                    return DialogAction::Redraw;
                }
                return DialogAction::None;
            }
        }

        // Active tab body controls
        match self.active_tab {
            PropertiesTab::Options => self.hit_test_options(x, y),
            PropertiesTab::Font => self.hit_test_font(x, y),
            PropertiesTab::Layout => self.hit_test_layout(x, y),
            PropertiesTab::Colors => self.hit_test_colors(x, y),
        }
    }

    fn hit_test_options(&mut self, x: i32, y: i32) -> DialogAction {
        if Rect::OPT_CURSOR_SMALL.contains(x, y) {
            self.draft.cursor_size = CursorSize::Small;
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::OPT_CURSOR_MEDIUM.contains(x, y) {
            self.draft.cursor_size = CursorSize::Medium;
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::OPT_CURSOR_LARGE.contains(x, y) {
            self.draft.cursor_size = CursorSize::Large;
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::OPT_DISPLAY_WINDOW.contains(x, y) {
            self.draft.fullscreen = false;
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::OPT_DISPLAY_FULLSCREEN.contains(x, y) {
            self.draft.fullscreen = true;
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::OPT_HIST_SIZE_DEC.contains(x, y) {
            self.draft.history_buffer_size = self.draft.history_buffer_size.saturating_sub(5).max(1);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::OPT_HIST_SIZE_INC.contains(x, y) {
            self.draft.history_buffer_size = (self.draft.history_buffer_size + 5).min(999);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::OPT_HIST_NUM_DEC.contains(x, y) {
            self.draft.history_num_buffers = self.draft.history_num_buffers.saturating_sub(1).max(1);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::OPT_HIST_NUM_INC.contains(x, y) {
            self.draft.history_num_buffers = (self.draft.history_num_buffers + 1).min(999);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::OPT_DISCARD_DUP.contains(x, y) {
            self.draft.discard_old_duplicates = !self.draft.discard_old_duplicates;
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::OPT_QUICK_EDIT.contains(x, y) {
            self.draft.quick_edit = !self.draft.quick_edit;
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::OPT_INSERT_MODE.contains(x, y) {
            self.draft.insert_mode = !self.draft.insert_mode;
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::OPT_CTRL_SHORTCUTS.contains(x, y) {
            self.draft.ctrl_key_shortcuts = !self.draft.ctrl_key_shortcuts;
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        DialogAction::None
    }

    fn hit_test_font(&mut self, x: i32, y: i32) -> DialogAction {
        for (i, &sz) in VALID_FONT_SIZES.iter().enumerate() {
            if font_size_row_rect(i).contains(x, y) {
                self.draft.font_size = sz;
                self.mark_dirty();
                return DialogAction::Redraw;
            }
        }
        for (i, &face) in ConsoleFontFace::ALL.iter().enumerate() {
            if font_face_row_rect(i).contains(x, y) {
                self.draft.font_face = face;
                self.mark_dirty();
                return DialogAction::Redraw;
            }
        }
        if Rect::FONT_BOLD_CHK.contains(x, y) {
            self.draft.font_bold = !self.draft.font_bold;
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        DialogAction::None
    }

    fn hit_test_layout(&mut self, x: i32, y: i32) -> DialogAction {
        if Rect::LAY_BUF_W_DEC.contains(x, y) {
            self.draft.buffer_cols = self.draft.buffer_cols.saturating_sub(10).max(20);
            if self.draft.window_cols > self.draft.buffer_cols {
                self.draft.window_cols = self.draft.buffer_cols;
            }
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_BUF_W_INC.contains(x, y) {
            self.draft.buffer_cols = (self.draft.buffer_cols + 10).min(9999);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_BUF_H_DEC.contains(x, y) {
            self.draft.buffer_rows = self.draft.buffer_rows.saturating_sub(25).max(10);
            if self.draft.window_rows > self.draft.buffer_rows {
                self.draft.window_rows = self.draft.buffer_rows;
            }
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_BUF_H_INC.contains(x, y) {
            self.draft.buffer_rows = (self.draft.buffer_rows + 25).min(9999);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_WRAP_CHK.contains(x, y) {
            self.draft.wrap_text_on_resize = !self.draft.wrap_text_on_resize;
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_WIN_W_DEC.contains(x, y) {
            self.draft.window_cols = self.draft.window_cols.saturating_sub(5).max(20);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_WIN_W_INC.contains(x, y) {
            let next = (self.draft.window_cols + 5).min(9999);
            self.draft.window_cols = next;
            if self.draft.buffer_cols < next {
                self.draft.buffer_cols = next;
            }
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_WIN_H_DEC.contains(x, y) {
            self.draft.window_rows = self.draft.window_rows.saturating_sub(5).max(10);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_WIN_H_INC.contains(x, y) {
            let next = (self.draft.window_rows + 5).min(9999);
            self.draft.window_rows = next;
            if self.draft.buffer_rows < next {
                self.draft.buffer_rows = next;
            }
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_POS_L_DEC.contains(x, y) {
            self.draft.auto_position = false;
            self.draft.window_left = self.draft.window_left.saturating_sub(16);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_POS_L_INC.contains(x, y) {
            self.draft.auto_position = false;
            self.draft.window_left = self.draft.window_left.saturating_add(16);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_POS_T_DEC.contains(x, y) {
            self.draft.auto_position = false;
            self.draft.window_top = self.draft.window_top.saturating_sub(16);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_POS_T_INC.contains(x, y) {
            self.draft.auto_position = false;
            self.draft.window_top = self.draft.window_top.saturating_add(16);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::LAY_AUTO_POS_CHK.contains(x, y) {
            self.draft.auto_position = !self.draft.auto_position;
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        DialogAction::None
    }

    fn hit_test_colors(&mut self, x: i32, y: i32) -> DialogAction {
        for (i, &target) in ColorTarget::ALL.iter().enumerate() {
            if color_target_radio_rect(i).contains(x, y) {
                self.color_target = target;
                self.sync_selected_palette_from_target();
                return DialogAction::Redraw;
            }
        }
        for i in 0..16u8 {
            if color_swatch_rect(i).contains(x, y) {
                self.assign_palette_to_target(i);
                return DialogAction::Redraw;
            }
        }
        if Rect::COL_PRESET_VGA.contains(x, y) {
            self.draft.apply_palette_preset(ConsolePalettePreset::ClassicVga);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::COL_PRESET_CAMPBELL.contains(x, y) {
            self.draft.apply_palette_preset(ConsolePalettePreset::Campbell);
            self.mark_dirty();
            return DialogAction::Redraw;
        }

        // RGB sliders (click anywhere on slider track to set 0..255)
        let idx = self.selected_palette_index;
        let (mut r, mut g, mut b) = self.draft.palette_rgb(idx);
        if Rect::COL_SLIDER_R.contains(x, y) {
            r = slider_value_from_x(Rect::COL_SLIDER_R, x, 0, 255) as u8;
            self.draft.set_palette_rgb(idx, r, g, b);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::COL_SLIDER_G.contains(x, y) {
            g = slider_value_from_x(Rect::COL_SLIDER_G, x, 0, 255) as u8;
            self.draft.set_palette_rgb(idx, r, g, b);
            self.mark_dirty();
            return DialogAction::Redraw;
        }
        if Rect::COL_SLIDER_B.contains(x, y) {
            b = slider_value_from_x(Rect::COL_SLIDER_B, x, 0, 255) as u8;
            self.draft.set_palette_rgb(idx, r, g, b);
            self.mark_dirty();
            return DialogAction::Redraw;
        }

        // Opacity slider (30..=100)
        if Rect::COL_SLIDER_OPACITY.contains(x, y) {
            self.draft.opacity_pct =
                slider_value_from_x(Rect::COL_SLIDER_OPACITY, x, 30, 100) as u8;
            self.mark_dirty();
            return DialogAction::Redraw;
        }

        DialogAction::None
    }
}

// ============================================================================
// Dialog Geometry & Layout Constants (Shared Between Renderer and Hit-Testing)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Rect {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

impl Rect {
    const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && py >= self.y && px < self.x + self.w && py < self.y + self.h
    }

    // Frame & Chrome
    const TITLE_CLOSE: Self = Self::new(367, 5, 17, 15);
    const TAB_PAGE: Self = Self::new(10, 54, 370, 340);
    const BTN_OK: Self = Self::new(146, 404, 74, 24);
    const BTN_CANCEL: Self = Self::new(226, 404, 74, 24);
    const BTN_APPLY: Self = Self::new(306, 404, 74, 24);

    // Options Tab
    const OPT_CURSOR_SMALL: Self = Self::new(28, 86, 120, 18);
    const OPT_CURSOR_MEDIUM: Self = Self::new(28, 108, 120, 18);
    const OPT_CURSOR_LARGE: Self = Self::new(28, 130, 120, 18);

    const OPT_DISPLAY_WINDOW: Self = Self::new(212, 86, 140, 18);
    const OPT_DISPLAY_FULLSCREEN: Self = Self::new(212, 108, 140, 18);

    const OPT_HIST_SIZE_DEC: Self = Self::new(138, 194, 16, 18);
    const OPT_HIST_SIZE_INC: Self = Self::new(156, 194, 16, 18);
    const OPT_HIST_NUM_DEC: Self = Self::new(138, 222, 16, 18);
    const OPT_HIST_NUM_INC: Self = Self::new(156, 222, 16, 18);
    const OPT_DISCARD_DUP: Self = Self::new(28, 250, 150, 18);

    const OPT_QUICK_EDIT: Self = Self::new(212, 194, 150, 18);
    const OPT_INSERT_MODE: Self = Self::new(212, 220, 150, 18);
    const OPT_CTRL_SHORTCUTS: Self = Self::new(28, 304, 320, 18);

    // Font Tab
    const FONT_SIZE_LIST: Self = Self::new(22, 82, 82, 136);
    const FONT_FACE_LIST: Self = Self::new(120, 82, 246, 86);
    const FONT_BOLD_CHK: Self = Self::new(120, 180, 140, 18);
    const FONT_WIN_PREVIEW: Self = Self::new(22, 244, 156, 134);
    const FONT_TEXT_PREVIEW: Self = Self::new(190, 244, 176, 134);

    // Layout Tab
    const LAY_WIN_PREVIEW: Self = Self::new(22, 82, 148, 136);
    const LAY_BUF_W_DEC: Self = Self::new(324, 86, 16, 18);
    const LAY_BUF_W_INC: Self = Self::new(342, 86, 16, 18);
    const LAY_BUF_H_DEC: Self = Self::new(324, 112, 16, 18);
    const LAY_BUF_H_INC: Self = Self::new(342, 112, 16, 18);
    const LAY_WRAP_CHK: Self = Self::new(192, 138, 174, 18);

    const LAY_WIN_W_DEC: Self = Self::new(324, 192, 16, 18);
    const LAY_WIN_W_INC: Self = Self::new(342, 192, 16, 18);
    const LAY_WIN_H_DEC: Self = Self::new(324, 218, 16, 18);
    const LAY_WIN_H_INC: Self = Self::new(342, 218, 16, 18);

    const LAY_POS_L_DEC: Self = Self::new(324, 282, 16, 18);
    const LAY_POS_L_INC: Self = Self::new(342, 282, 16, 18);
    const LAY_POS_T_DEC: Self = Self::new(324, 308, 16, 18);
    const LAY_POS_T_INC: Self = Self::new(342, 308, 16, 18);
    const LAY_AUTO_POS_CHK: Self = Self::new(192, 336, 174, 18);

    // Colors Tab
    const COL_SLIDER_R: Self = Self::new(242, 82, 92, 16);
    const COL_SLIDER_G: Self = Self::new(242, 106, 92, 16);
    const COL_SLIDER_B: Self = Self::new(242, 130, 92, 16);
    const COL_PRESET_VGA: Self = Self::new(22, 198, 106, 20);
    const COL_PRESET_CAMPBELL: Self = Self::new(136, 198, 126, 20);
    const COL_SLIDER_OPACITY: Self = Self::new(82, 232, 224, 16);
    const COL_PREVIEW_SCREEN: Self = Self::new(22, 274, 346, 48);
    const COL_PREVIEW_POPUP: Self = Self::new(22, 336, 346, 48);
}

const fn tab_header_rect(tab: PropertiesTab) -> Rect {
    let idx = tab.index() as i32;
    Rect::new(12 + idx * 78, 32, 76, 22)
}

const fn font_size_row_rect(idx: usize) -> Rect {
    Rect::new(
        Rect::FONT_SIZE_LIST.x + 2,
        Rect::FONT_SIZE_LIST.y + 2 + (idx as i32) * 16,
        Rect::FONT_SIZE_LIST.w - 4,
        16,
    )
}

const fn font_face_row_rect(idx: usize) -> Rect {
    Rect::new(
        Rect::FONT_FACE_LIST.x + 2,
        Rect::FONT_FACE_LIST.y + 2 + (idx as i32) * 20,
        Rect::FONT_FACE_LIST.w - 4,
        20,
    )
}

const fn color_target_radio_rect(idx: usize) -> Rect {
    Rect::new(24, 72 + (idx as i32) * 22, 152, 18)
}

const fn color_swatch_rect(idx: u8) -> Rect {
    Rect::new(22 + (idx as i32) * 21, 166, 20, 22)
}

fn slider_value_from_x(track: Rect, x: i32, min_val: i32, max_val: i32) -> i32 {
    let span = (track.w - 1).max(1);
    let rel = (x - track.x).clamp(0, span);
    min_val + (rel * (max_val - min_val) + span / 2) / span
}

// ============================================================================
// RGBA32 Rendering Engine (390x440 Authentic Windows Properties Sheet)
// ============================================================================

/// Render the `ConhostPropertiesDialog` into a caller-provided RGBA32 framebuffer
/// (`[R, G, B, A]` bytes, `fb.len() >= fb_w * fb_h * 4`) at `(origin_x, origin_y)`.
pub fn render_conhost_properties_rgba32(
    dialog: &ConhostPropertiesDialog,
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    origin_x: i32,
    origin_y: i32,
) {
    if !dialog.open || fb_w == 0 || fb_h == 0 || fb.len() < fb_w * fb_h * 4 {
        return;
    }

    let mut c = Canvas {
        fb,
        fb_w,
        fb_h,
        ox: origin_x,
        oy: origin_y,
    };

    let w = PROPERTIES_DIALOG_WIDTH as i32;
    let h = PROPERTIES_DIALOG_HEIGHT as i32;

    // Dialog outer window face and raised 3D border
    c.fill_rect(0, 0, w, h, 0x00F0_F0F0, 255);
    c.draw_bevel_raised(0, 0, w, h);

    // Classic Windows horizontal gradient title bar (#0A246A -> #A6CAF0)
    for px in 3..(w - 3) {
        let t = ((px - 3) * 255) / (w - 6).max(1);
        let r = (0x0A + ((0xA6 - 0x0A) * t) / 255) as u8;
        let g = (0x24 + ((0xCA - 0x24) * t) / 255) as u8;
        let b = (0x6A + ((0xF0 - 0x6A) * t) / 255) as u8;
        let col = ((r as u32) << 16) | ((g as u32) << 8) | (b as u32);
        c.fill_rect(px, 3, 1, 20, col, 255);
    }

    // Miniature C:\_ console icon in title bar
    c.fill_rect(7, 6, 14, 13, 0x0000_0000, 255);
    c.draw_rect_outline(7, 6, 14, 13, 0x00C0_C0C0);
    c.fill_rect(8, 7, 12, 2, 0x0000_0080, 255);
    c.draw_text(9, 10, "C:", 0x00FF_FFFF, false);

    // Title bar text
    c.draw_text(26, 9, &dialog.title, 0x00FF_FFFF, true);

    // Title bar close 'X' button
    let cb = Rect::TITLE_CLOSE;
    c.fill_rect(cb.x, cb.y, cb.w, cb.h, 0x00D4_D0C8, 255);
    c.draw_bevel_raised(cb.x, cb.y, cb.w, cb.h);
    for i in 0..7 {
        c.set_px(cb.x + 5 + i, cb.y + 4 + i, 0x0000_0000, 255);
        c.set_px(cb.x + 6 + i, cb.y + 4 + i, 0x0000_0000, 255);
        c.set_px(cb.x + 11 - i, cb.y + 4 + i, 0x0000_0000, 255);
        c.set_px(cb.x + 10 - i, cb.y + 4 + i, 0x0000_0000, 255);
    }

    // Tab page body panel
    let tp = Rect::TAB_PAGE;
    c.fill_rect(tp.x, tp.y, tp.w, tp.h, 0x00F4_F4F4, 255);
    c.draw_bevel_raised(tp.x, tp.y, tp.w, tp.h);

    // Tab headers (inactive first, active tab drawn elevated over top border)
    for tab in PropertiesTab::ALL {
        let r = tab_header_rect(tab);
        let active = tab == dialog.active_tab;
        let top_y = if active { r.y - 2 } else { r.y };
        let tab_h = if active { r.h + 3 } else { r.h };
        let bg = if active { 0x00F4_F4F4 } else { 0x00E1_E1E1 };
        c.fill_rect(r.x, top_y, r.w, tab_h, bg, 255);
        // Top & left highlight
        c.fill_rect(r.x, top_y, r.w, 1, 0x00FF_FFFF, 255);
        c.fill_rect(r.x, top_y, 1, tab_h, 0x00FF_FFFF, 255);
        // Right shadow
        c.fill_rect(r.x + r.w - 1, top_y + 1, 1, tab_h - 1, 0x0080_8080, 255);
        if active {
            // Erase seam into tab page
            c.fill_rect(r.x + 1, tp.y, r.w - 2, 2, 0x00F4_F4F4, 255);
        }
        let label = tab.title();
        let text_w = (label.len() as i32) * 6;
        let tx = r.x + (r.w - text_w) / 2;
        c.draw_text(tx, top_y + 7, label, 0x0000_0000, active);
    }

    // Render active tab body
    match dialog.active_tab {
        PropertiesTab::Options => render_options_tab(&mut c, &dialog.draft),
        PropertiesTab::Font => render_font_tab(&mut c, &dialog.draft),
        PropertiesTab::Layout => render_layout_tab(&mut c, &dialog.draft),
        PropertiesTab::Colors => render_colors_tab(&mut c, dialog),
    }

    // Bottom buttons: OK, Cancel, Apply
    c.draw_button(Rect::BTN_OK, "OK", true, true);
    c.draw_button(Rect::BTN_CANCEL, "Cancel", true, false);
    c.draw_button(Rect::BTN_APPLY, "Apply", dialog.dirty, false);
}

/// Convenience helper that allocates a fresh `390 * 440 * 4` RGBA32 buffer and
/// renders `dialog` at `(0, 0)`.
pub fn render_conhost_properties_to_vec(dialog: &ConhostPropertiesDialog) -> Vec<u8> {
    let w = PROPERTIES_DIALOG_WIDTH as usize;
    let h = PROPERTIES_DIALOG_HEIGHT as usize;
    let mut fb = vec![0u8; w * h * 4];
    render_conhost_properties_rgba32(dialog, &mut fb, w, h, 0, 0);
    fb
}

fn render_options_tab(c: &mut Canvas<'_>, cfg: &ConhostConfig) {
    // Cursor Size group box
    c.draw_group_box(20, 68, 170, 90, "Cursor Size");
    c.draw_radio(
        Rect::OPT_CURSOR_SMALL.x,
        Rect::OPT_CURSOR_SMALL.y,
        "Small",
        cfg.cursor_size == CursorSize::Small,
    );
    c.draw_radio(
        Rect::OPT_CURSOR_MEDIUM.x,
        Rect::OPT_CURSOR_MEDIUM.y,
        "Medium",
        cfg.cursor_size == CursorSize::Medium,
    );
    c.draw_radio(
        Rect::OPT_CURSOR_LARGE.x,
        Rect::OPT_CURSOR_LARGE.y,
        "Large",
        cfg.cursor_size == CursorSize::Large,
    );

    // Display Options group box
    c.draw_group_box(200, 68, 170, 90, "Display Options");
    c.draw_radio(
        Rect::OPT_DISPLAY_WINDOW.x,
        Rect::OPT_DISPLAY_WINDOW.y,
        "Window",
        !cfg.fullscreen,
    );
    c.draw_radio(
        Rect::OPT_DISPLAY_FULLSCREEN.x,
        Rect::OPT_DISPLAY_FULLSCREEN.y,
        "Full Screen",
        cfg.fullscreen,
    );

    // Command History group box
    c.draw_group_box(20, 172, 170, 110, "Command History");
    c.draw_text(28, 199, "Buffer Size:", 0x0000_0000, false);
    c.draw_spin_value(
        102,
        194,
        34,
        &format!("{}", cfg.history_buffer_size),
        Rect::OPT_HIST_SIZE_DEC,
        Rect::OPT_HIST_SIZE_INC,
    );
    c.draw_text(28, 227, "Num Buffers:", 0x0000_0000, false);
    c.draw_spin_value(
        102,
        222,
        34,
        &format!("{}", cfg.history_num_buffers),
        Rect::OPT_HIST_NUM_DEC,
        Rect::OPT_HIST_NUM_INC,
    );
    c.draw_checkbox(
        Rect::OPT_DISCARD_DUP.x,
        Rect::OPT_DISCARD_DUP.y,
        "Discard Old Dups",
        cfg.discard_old_duplicates,
    );

    // Edit Options group box
    c.draw_group_box(200, 172, 170, 110, "Edit Options");
    c.draw_checkbox(
        Rect::OPT_QUICK_EDIT.x,
        Rect::OPT_QUICK_EDIT.y,
        "QuickEdit Mode",
        cfg.quick_edit,
    );
    c.draw_checkbox(
        Rect::OPT_INSERT_MODE.x,
        Rect::OPT_INSERT_MODE.y,
        "Insert Mode",
        cfg.insert_mode,
    );

    // Win10/11 Ctrl shortcuts group box
    c.draw_group_box(20, 290, 350, 92, "Text Selection & Shortcuts");
    c.draw_checkbox(
        Rect::OPT_CTRL_SHORTCUTS.x,
        Rect::OPT_CTRL_SHORTCUTS.y,
        "Enable Ctrl key shortcuts",
        cfg.ctrl_key_shortcuts,
    );
    c.draw_text(
        28,
        336,
        "Current Code Page: 437 (OEM - United States)",
        0x0040_4040,
        false,
    );
}

fn render_font_tab(c: &mut Canvas<'_>, cfg: &ConhostConfig) {
    c.draw_text(22, 68, "Size:", 0x0000_0000, false);
    c.fill_rect(
        Rect::FONT_SIZE_LIST.x,
        Rect::FONT_SIZE_LIST.y,
        Rect::FONT_SIZE_LIST.w,
        Rect::FONT_SIZE_LIST.h,
        0x00FF_FFFF,
        255,
    );
    c.draw_bevel_sunken(
        Rect::FONT_SIZE_LIST.x,
        Rect::FONT_SIZE_LIST.y,
        Rect::FONT_SIZE_LIST.w,
        Rect::FONT_SIZE_LIST.h,
    );
    for (i, &sz) in VALID_FONT_SIZES.iter().enumerate() {
        let r = font_size_row_rect(i);
        let selected = cfg.font_size == sz;
        if selected {
            c.fill_rect(r.x, r.y, r.w, r.h, 0x000A_246A, 255);
        }
        let fg = if selected { 0x00FF_FFFF } else { 0x0000_0000 };
        c.draw_text(r.x + 6, r.y + 4, &format!("{sz}"), fg, selected);
    }

    c.draw_text(120, 68, "Font:", 0x0000_0000, false);
    c.fill_rect(
        Rect::FONT_FACE_LIST.x,
        Rect::FONT_FACE_LIST.y,
        Rect::FONT_FACE_LIST.w,
        Rect::FONT_FACE_LIST.h,
        0x00FF_FFFF,
        255,
    );
    c.draw_bevel_sunken(
        Rect::FONT_FACE_LIST.x,
        Rect::FONT_FACE_LIST.y,
        Rect::FONT_FACE_LIST.w,
        Rect::FONT_FACE_LIST.h,
    );
    for (i, &face) in ConsoleFontFace::ALL.iter().enumerate() {
        let r = font_face_row_rect(i);
        let selected = cfg.font_face == face;
        if selected {
            c.fill_rect(r.x, r.y, r.w, r.h, 0x000A_246A, 255);
        }
        let fg = if selected { 0x00FF_FFFF } else { 0x0000_0000 };
        c.draw_text(r.x + 6, r.y + 6, face.display_name(), fg, selected);
    }

    c.draw_checkbox(
        Rect::FONT_BOLD_CHK.x,
        Rect::FONT_BOLD_CHK.y,
        "Bold fonts",
        cfg.font_bold,
    );

    let (cw, ch) = cfg.font_face.cell_metrics(cfg.font_size);
    c.draw_text(
        120,
        204,
        &format!("Cell: {cw}x{ch} px  Face: {}", cfg.font_face.display_name()),
        0x0040_4040,
        false,
    );

    // Window Preview box
    c.draw_group_box(
        Rect::FONT_WIN_PREVIEW.x,
        Rect::FONT_WIN_PREVIEW.y - 12,
        Rect::FONT_WIN_PREVIEW.w,
        Rect::FONT_WIN_PREVIEW.h + 12,
        "Window Preview",
    );
    render_mini_desktop_preview(c, Rect::FONT_WIN_PREVIEW, cfg);

    // Selected Font Preview box
    let tp = Rect::FONT_TEXT_PREVIEW;
    c.draw_group_box(
        tp.x,
        tp.y - 12,
        tp.w,
        tp.h + 12,
        &format!("Selected Font: {}", cfg.font_face.display_name()),
    );
    let bg = cfg.palette[(cfg.screen_bg & 0x0F) as usize];
    let fg = cfg.palette[(cfg.screen_fg & 0x0F) as usize];
    c.fill_rect(tp.x + 8, tp.y + 8, tp.w - 16, tp.h - 20, bg, 255);
    c.draw_bevel_sunken(tp.x + 8, tp.y + 8, tp.w - 16, tp.h - 20);
    c.draw_text(tp.x + 14, tp.y + 18, "C:\\WINDOWS> dir", fg, cfg.font_bold);
    c.draw_text(tp.x + 14, tp.y + 34, "Volume in drive C", fg, cfg.font_bold);
    c.draw_text(tp.x + 14, tp.y + 50, "0123456789 ABCDEF", fg, cfg.font_bold);
    c.draw_text(
        tp.x + 14,
        tp.y + 66,
        &format!("Size {}pt{}", cfg.font_size, if cfg.font_bold { " Bold" } else { "" }),
        fg,
        cfg.font_bold,
    );
}

fn render_layout_tab(c: &mut Canvas<'_>, cfg: &ConhostConfig) {
    // Window Preview on left
    c.draw_group_box(
        Rect::LAY_WIN_PREVIEW.x,
        Rect::LAY_WIN_PREVIEW.y - 14,
        Rect::LAY_WIN_PREVIEW.w,
        Rect::LAY_WIN_PREVIEW.h + 14,
        "Window Preview",
    );
    render_mini_desktop_preview(c, Rect::LAY_WIN_PREVIEW, cfg);

    // Screen Buffer Size group box
    c.draw_group_box(182, 68, 188, 96, "Screen Buffer Size");
    c.draw_text(192, 91, "Width:", 0x0000_0000, false);
    c.draw_spin_value(
        276,
        86,
        46,
        &format!("{}", cfg.buffer_cols),
        Rect::LAY_BUF_W_DEC,
        Rect::LAY_BUF_W_INC,
    );
    c.draw_text(192, 117, "Height:", 0x0000_0000, false);
    c.draw_spin_value(
        276,
        112,
        46,
        &format!("{}", cfg.buffer_rows),
        Rect::LAY_BUF_H_DEC,
        Rect::LAY_BUF_H_INC,
    );
    c.draw_checkbox(
        Rect::LAY_WRAP_CHK.x,
        Rect::LAY_WRAP_CHK.y,
        "Wrap text on resize",
        cfg.wrap_text_on_resize,
    );

    // Window Size group box
    c.draw_group_box(182, 174, 188, 76, "Window Size");
    c.draw_text(192, 197, "Width:", 0x0000_0000, false);
    c.draw_spin_value(
        276,
        192,
        46,
        &format!("{}", cfg.window_cols),
        Rect::LAY_WIN_W_DEC,
        Rect::LAY_WIN_W_INC,
    );
    c.draw_text(192, 223, "Height:", 0x0000_0000, false);
    c.draw_spin_value(
        276,
        218,
        46,
        &format!("{}", cfg.window_rows),
        Rect::LAY_WIN_H_DEC,
        Rect::LAY_WIN_H_INC,
    );

    // Window Position group box
    c.draw_group_box(182, 264, 188, 98, "Window Position");
    c.draw_text(192, 287, "Left:", 0x0000_0000, false);
    c.draw_spin_value(
        276,
        282,
        46,
        &format!("{}", cfg.window_left),
        Rect::LAY_POS_L_DEC,
        Rect::LAY_POS_L_INC,
    );
    c.draw_text(192, 313, "Top:", 0x0000_0000, false);
    c.draw_spin_value(
        276,
        308,
        46,
        &format!("{}", cfg.window_top),
        Rect::LAY_POS_T_DEC,
        Rect::LAY_POS_T_INC,
    );
    c.draw_checkbox(
        Rect::LAY_AUTO_POS_CHK.x,
        Rect::LAY_AUTO_POS_CHK.y,
        "Let system position",
        cfg.auto_position,
    );
}

fn render_colors_tab(c: &mut Canvas<'_>, dlg: &ConhostPropertiesDialog) {
    let cfg = &dlg.draft;

    // 4 Color Target radios on left
    for (i, &target) in ColorTarget::ALL.iter().enumerate() {
        let r = color_target_radio_rect(i);
        c.draw_radio(r.x, r.y, target.label(), dlg.color_target == target);
    }

    // Selected Color Values (R, G, B sliders + numeric readouts)
    c.draw_group_box(188, 66, 182, 90, "Selected Color Values");
    let (r, g, b) = cfg.palette_rgb(dlg.selected_palette_index);
    c.draw_text(196, 86, "Red:", 0x0000_0000, false);
    c.draw_slider(Rect::COL_SLIDER_R, r as i32, 0, 255, 0x00CC_2222);
    c.draw_text(340, 86, &format!("{r:3}"), 0x0000_0000, false);

    c.draw_text(196, 110, "Grn:", 0x0000_0000, false);
    c.draw_slider(Rect::COL_SLIDER_G, g as i32, 0, 255, 0x0022_9922);
    c.draw_text(340, 110, &format!("{g:3}"), 0x0000_0000, false);

    c.draw_text(196, 134, "Blu:", 0x0000_0000, false);
    c.draw_slider(Rect::COL_SLIDER_B, b as i32, 0, 255, 0x0022_44CC);
    c.draw_text(340, 134, &format!("{b:3}"), 0x0000_0000, false);

    // 16-color swatch bar
    for i in 0..16u8 {
        let sr = color_swatch_rect(i);
        let col = cfg.palette[i as usize];
        c.fill_rect(sr.x + 1, sr.y + 1, sr.w - 2, sr.h - 2, col, 255);
        if i == dlg.selected_palette_index {
            c.draw_rect_outline(sr.x, sr.y, sr.w, sr.h, 0x0000_0000);
            c.draw_rect_outline(sr.x + 1, sr.y + 1, sr.w - 2, sr.h - 2, 0x00FF_FFFF);
        } else {
            c.draw_bevel_sunken(sr.x, sr.y, sr.w, sr.h);
        }
    }

    // Palette preset buttons
    c.draw_button(Rect::COL_PRESET_VGA, "Classic VGA", true, false);
    c.draw_button(Rect::COL_PRESET_CAMPBELL, "Campbell (Win10)", true, false);

    // Opacity slider
    c.draw_text(22, 236, "Opacity:", 0x0000_0000, false);
    c.draw_slider(
        Rect::COL_SLIDER_OPACITY,
        cfg.opacity_pct as i32,
        30,
        100,
        0x000A_246A,
    );
    c.draw_text(314, 236, &format!("{}%", cfg.opacity_pct), 0x0000_0000, false);

    // Live Selected Screen Colors preview
    let ps = Rect::COL_PREVIEW_SCREEN;
    c.draw_text(ps.x, ps.y - 12, "Selected Screen Colors", 0x0000_0000, false);
    let s_bg = cfg.palette[(cfg.screen_bg & 0x0F) as usize];
    let s_fg = cfg.palette[(cfg.screen_fg & 0x0F) as usize];
    c.fill_rect(ps.x, ps.y, ps.w, ps.h, s_bg, 255);
    c.draw_bevel_sunken(ps.x, ps.y, ps.w, ps.h);
    c.draw_text(ps.x + 8, ps.y + 10, "C:\\WINDOWS> dir", s_fg, false);
    c.draw_text(
        ps.x + 8,
        ps.y + 26,
        "The quick brown fox jumps over the lazy dog.",
        s_fg,
        false,
    );

    // Live Selected Popup Colors preview
    let pp = Rect::COL_PREVIEW_POPUP;
    c.draw_text(pp.x, pp.y - 12, "Selected Popup Colors", 0x0000_0000, false);
    let p_bg = cfg.palette[(cfg.popup_bg & 0x0F) as usize];
    let p_fg = cfg.palette[(cfg.popup_fg & 0x0F) as usize];
    c.fill_rect(pp.x, pp.y, pp.w, pp.h, p_bg, 255);
    c.draw_bevel_sunken(pp.x, pp.y, pp.w, pp.h);
    c.draw_text(pp.x + 8, pp.y + 10, "Command History (F7)", p_fg, false);
    c.draw_text(pp.x + 8, pp.y + 26, "1: dir   2: cls   3: ipconfig", p_fg, false);
}

fn render_mini_desktop_preview(c: &mut Canvas<'_>, box_rect: Rect, cfg: &ConhostConfig) {
    // Teal Windows desktop monitor backdrop inside preview box
    let dx = box_rect.x + 12;
    let dy = box_rect.y + 12;
    let dw = box_rect.w - 24;
    let dh = box_rect.h - 26;
    c.fill_rect(dx, dy, dw, dh, 0x003A_6EA5, 255);
    c.draw_bevel_sunken(dx, dy, dw, dh);

    // Miniature console window scaled proportionally to window_cols / window_rows
    let win_w = ((cfg.window_cols as i32 * dw) / 160).clamp(24, dw - 8);
    let win_h = ((cfg.window_rows as i32 * dh) / 60).clamp(18, dh - 8);
    let wx = if cfg.auto_position {
        dx + 10
    } else {
        dx + ((cfg.window_left / 16).clamp(2, (dw - win_w - 2).max(2)))
    };
    let wy = if cfg.auto_position {
        dy + 10
    } else {
        dy + ((cfg.window_top / 16).clamp(2, (dh - win_h - 2).max(2)))
    };

    let bg = cfg.palette[(cfg.screen_bg & 0x0F) as usize];
    c.fill_rect(wx, wy, win_w, win_h, bg, 255);
    c.fill_rect(wx, wy, win_w, 5, 0x000A_246A, 255);
    c.draw_rect_outline(wx, wy, win_w, win_h, 0x00C0_C0C0);
}

// ============================================================================
// Low-Level RGBA32 Canvas & 5x7 Bitmap Font
// ============================================================================

struct Canvas<'a> {
    fb: &'a mut [u8],
    fb_w: usize,
    fb_h: usize,
    ox: i32,
    oy: i32,
}

impl<'a> Canvas<'a> {
    #[inline]
    fn set_px(&mut self, x: i32, y: i32, rgb: u32, alpha: u8) {
        let px = self.ox + x;
        let py = self.oy + y;
        if px < 0 || py < 0 {
            return;
        }
        let ux = px as usize;
        let uy = py as usize;
        if ux >= self.fb_w || uy >= self.fb_h {
            return;
        }
        let off = (uy * self.fb_w + ux) * 4;
        let sr = ((rgb >> 16) & 0xFF) as u8;
        let sg = ((rgb >> 8) & 0xFF) as u8;
        let sb = (rgb & 0xFF) as u8;
        if alpha == 255 {
            self.fb[off] = sr;
            self.fb[off + 1] = sg;
            self.fb[off + 2] = sb;
            self.fb[off + 3] = 255;
        } else if alpha > 0 {
            let a = alpha as u16;
            let inv = 255 - a;
            self.fb[off] = ((sr as u16 * a + self.fb[off] as u16 * inv) / 255) as u8;
            self.fb[off + 1] = ((sg as u16 * a + self.fb[off + 1] as u16 * inv) / 255) as u8;
            self.fb[off + 2] = ((sb as u16 * a + self.fb[off + 2] as u16 * inv) / 255) as u8;
            self.fb[off + 3] = 255;
        }
    }

    fn fill_rect(&mut self, x: i32, y: i32, w: i32, h: i32, rgb: u32, alpha: u8) {
        for dy in 0..h {
            for dx in 0..w {
                self.set_px(x + dx, y + dy, rgb, alpha);
            }
        }
    }

    fn draw_rect_outline(&mut self, x: i32, y: i32, w: i32, h: i32, rgb: u32) {
        if w <= 0 || h <= 0 {
            return;
        }
        self.fill_rect(x, y, w, 1, rgb, 255);
        self.fill_rect(x, y + h - 1, w, 1, rgb, 255);
        self.fill_rect(x, y, 1, h, rgb, 255);
        self.fill_rect(x + w - 1, y, 1, h, rgb, 255);
    }

    fn draw_bevel_raised(&mut self, x: i32, y: i32, w: i32, h: i32) {
        if w < 2 || h < 2 {
            return;
        }
        self.fill_rect(x, y, w, 1, 0x00FF_FFFF, 255);
        self.fill_rect(x, y, 1, h, 0x00FF_FFFF, 255);
        self.fill_rect(x, y + h - 1, w, 1, 0x0040_4040, 255);
        self.fill_rect(x + w - 1, y, 1, h, 0x0040_4040, 255);
        self.fill_rect(x + 1, y + h - 2, w - 2, 1, 0x0080_8080, 255);
        self.fill_rect(x + w - 2, y + 1, 1, h - 2, 0x0080_8080, 255);
    }

    fn draw_bevel_sunken(&mut self, x: i32, y: i32, w: i32, h: i32) {
        if w < 2 || h < 2 {
            return;
        }
        self.fill_rect(x, y, w, 1, 0x0080_8080, 255);
        self.fill_rect(x, y, 1, h, 0x0080_8080, 255);
        self.fill_rect(x, y + h - 1, w, 1, 0x00FF_FFFF, 255);
        self.fill_rect(x + w - 1, y, 1, h, 0x00FF_FFFF, 255);
    }

    fn draw_group_box(&mut self, x: i32, y: i32, w: i32, h: i32, title: &str) {
        self.draw_rect_outline(x, y + 4, w, h - 4, 0x00B0_B0B0);
        let tw = (title.len() as i32) * 6 + 6;
        self.fill_rect(x + 8, y, tw, 10, 0x00F4_F4F4, 255);
        self.draw_text(x + 11, y + 1, title, 0x0000_3399, false);
    }

    fn draw_button(&mut self, r: Rect, label: &str, enabled: bool, is_default: bool) {
        self.fill_rect(r.x, r.y, r.w, r.h, 0x00E1_E1E1, 255);
        self.draw_bevel_raised(r.x, r.y, r.w, r.h);
        if is_default {
            self.draw_rect_outline(r.x, r.y, r.w, r.h, 0x0000_0000);
        }
        let tw = (label.len() as i32) * 6;
        let tx = r.x + (r.w - tw) / 2;
        let ty = r.y + (r.h - 7) / 2;
        let fg = if enabled { 0x0000_0000 } else { 0x0080_8080 };
        self.draw_text(tx, ty, label, fg, false);
    }

    fn draw_checkbox(&mut self, x: i32, y: i32, label: &str, checked: bool) {
        self.fill_rect(x, y + 2, 13, 13, 0x00FF_FFFF, 255);
        self.draw_bevel_sunken(x, y + 2, 13, 13);
        if checked {
            // Crisp 7px checkmark
            for i in 0..3 {
                self.set_px(x + 3 + i, y + 8 + i, 0x0000_0000, 255);
                self.set_px(x + 3 + i, y + 9 + i, 0x0000_0000, 255);
            }
            for i in 0..5 {
                self.set_px(x + 5 + i, y + 10 - i, 0x0000_0000, 255);
                self.set_px(x + 5 + i, y + 11 - i, 0x0000_0000, 255);
            }
        }
        self.draw_text(x + 18, y + 5, label, 0x0000_0000, false);
    }

    fn draw_radio(&mut self, x: i32, y: i32, label: &str, selected: bool) {
        let cx = x + 6;
        let cy = y + 8;
        for dy in -6..=6 {
            for dx in -6..=6 {
                let d2 = dx * dx + dy * dy;
                if d2 <= 36 && d2 >= 24 {
                    self.set_px(cx + dx, cy + dy, 0x0070_7070, 255);
                } else if d2 < 24 {
                    self.set_px(cx + dx, cy + dy, 0x00FF_FFFF, 255);
                }
            }
        }
        if selected {
            for dy in -2..=2 {
                for dx in -2..=2 {
                    if dx * dx + dy * dy <= 5 {
                        self.set_px(cx + dx, cy + dy, 0x0000_0000, 255);
                    }
                }
            }
        }
        self.draw_text(x + 18, y + 5, label, 0x0000_0000, false);
    }

    fn draw_spin_value(
        &mut self,
        box_x: i32,
        box_y: i32,
        box_w: i32,
        value: &str,
        dec: Rect,
        inc: Rect,
    ) {
        self.fill_rect(box_x, box_y, box_w, 18, 0x00FF_FFFF, 255);
        self.draw_bevel_sunken(box_x, box_y, box_w, 18);
        self.draw_text(box_x + 4, box_y + 5, value, 0x0000_0000, false);
        self.draw_button(dec, "-", true, false);
        self.draw_button(inc, "+", true, false);
    }

    fn draw_slider(&mut self, r: Rect, val: i32, min_val: i32, max_val: i32, fill_rgb: u32) {
        let track_y = r.y + r.h / 2 - 2;
        self.fill_rect(r.x, track_y, r.w, 4, 0x00D0_D0D0, 255);
        self.draw_bevel_sunken(r.x, track_y, r.w, 4);
        let span = (max_val - min_val).max(1);
        let frac_w = (((val - min_val).clamp(0, span)) * (r.w - 6)) / span;
        self.fill_rect(r.x + 1, track_y + 1, frac_w + 2, 2, fill_rgb, 255);
        let thumb_x = r.x + frac_w;
        self.fill_rect(thumb_x, r.y + 1, 7, r.h - 2, 0x00E1_E1E1, 255);
        self.draw_bevel_raised(thumb_x, r.y + 1, 7, r.h - 2);
    }

    fn draw_text(&mut self, x: i32, y: i32, text: &str, rgb: u32, bold: bool) {
        let mut cx = x;
        for b in text.bytes() {
            let glyph = glyph_5x7(b);
            for (row, &bits) in glyph.iter().enumerate() {
                for col in 0..5 {
                    if (bits & (1 << (4 - col))) != 0 {
                        self.set_px(cx + col, y + row as i32, rgb, 255);
                        if bold {
                            self.set_px(cx + col + 1, y + row as i32, rgb, 255);
                        }
                    }
                }
            }
            cx += 6;
        }
    }
}

/// Compact 5x7 ASCII bitmap font for UI labels and previews.
fn glyph_5x7(ch: u8) -> [u8; 7] {
    match ch {
        b' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        b'!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        b'"' => [0x0A, 0x0A, 0x0A, 0x00, 0x00, 0x00, 0x00],
        b'%' => [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
        b'&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        b'(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        b')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        b'+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        b'-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        b'.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        b'/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        b'0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        b'1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        b'2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        b'3' => [0x1F, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0E],
        b'4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        b'5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        b'6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        b'7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        b'8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        b'9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        b':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        b'>' => [0x10, 0x08, 0x04, 0x02, 0x04, 0x08, 0x10],
        b'\\' => [0x10, 0x08, 0x08, 0x04, 0x02, 0x02, 0x01],
        b'_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        b'A' | b'a' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        b'B' | b'b' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        b'C' | b'c' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        b'D' | b'd' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        b'E' | b'e' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        b'F' | b'f' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        b'G' | b'g' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        b'H' | b'h' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        b'I' | b'i' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        b'J' | b'j' => [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C],
        b'K' | b'k' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        b'L' | b'l' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        b'M' | b'm' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        b'N' | b'n' => [0x11, 0x11, 0x19, 0x15, 0x13, 0x11, 0x11],
        b'O' | b'o' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        b'P' | b'p' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        b'Q' | b'q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        b'R' | b'r' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        b'S' | b's' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        b'T' | b't' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        b'U' | b'u' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        b'V' | b'v' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        b'W' | b'w' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        b'X' | b'x' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        b'Y' | b'y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        b'Z' | b'z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        _ => [0x00, 0x0E, 0x0A, 0x0A, 0x0E, 0x00, 0x00],
    }
}

// ============================================================================
// 3. Authentic conhost.exe System Menu
// ============================================================================

/// Authentic Windows `conhost.exe` `WM_SYSCOMMAND` / `CM_*` command IDs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u16)]
pub enum SystemMenuCommand {
    Restore = 0xF120,
    Move = 0xF010,
    Size = 0xF000,
    Minimize = 0xF020,
    Maximize = 0xF030,
    Close = 0xF060,
    EditCopy = 0xFFF0,
    EditPaste = 0xFFF1,
    EditMark = 0xFFF2,
    EditScroll = 0xFFF3,
    EditFind = 0xFFF4,
    EditSelectAll = 0xFFF5,
    Properties = 0xFFF7,
    Defaults = 0xFFF8,
}

impl SystemMenuCommand {
    pub const fn wm_syscommand_id(self) -> u16 {
        self as u16
    }
}

/// Live window state used to compute enabled/disabled states in the System Menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ConhostWindowMenuState {
    pub is_maximized: bool,
    pub is_minimized: bool,
    pub has_selection: bool,
    pub has_clipboard_text: bool,
}

/// Single entry (command, separator, or submenu) in the `conhost.exe` System Menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemMenuItem {
    pub command: Option<SystemMenuCommand>,
    pub label: &'static str,
    pub shortcut: Option<&'static str>,
    pub enabled: bool,
    pub is_separator: bool,
    pub submenu: Vec<SystemMenuItem>,
}

impl SystemMenuItem {
    fn item(
        command: SystemMenuCommand,
        label: &'static str,
        shortcut: Option<&'static str>,
        enabled: bool,
    ) -> Self {
        Self {
            command: Some(command),
            label,
            shortcut,
            enabled,
            is_separator: false,
            submenu: Vec::new(),
        }
    }

    fn separator() -> Self {
        Self {
            command: None,
            label: "",
            shortcut: None,
            enabled: false,
            is_separator: true,
            submenu: Vec::new(),
        }
    }

    fn submenu(label: &'static str, children: Vec<SystemMenuItem>) -> Self {
        Self {
            command: None,
            label,
            shortcut: None,
            enabled: true,
            is_separator: false,
            submenu: children,
        }
    }
}

/// Build the authentic Windows `conhost.exe` System Menu:
/// `Restore`, `Move`, `Size`, `Minimize`, `Maximize`, `Close (Alt+F4)`,
/// separator, `Edit > (Mark, Copy, Paste, Select All, Scroll, Find...)`,
/// `Defaults`, `Properties`.
pub fn conhost_system_menu(state: ConhostWindowMenuState) -> Vec<SystemMenuItem> {
    let normal = !state.is_maximized && !state.is_minimized;
    let edit_submenu = vec![
        SystemMenuItem::item(SystemMenuCommand::EditMark, "Mark", None, true),
        SystemMenuItem::item(
            SystemMenuCommand::EditCopy,
            "Copy",
            Some("Enter"),
            state.has_selection,
        ),
        SystemMenuItem::item(
            SystemMenuCommand::EditPaste,
            "Paste",
            None,
            state.has_clipboard_text,
        ),
        SystemMenuItem::item(SystemMenuCommand::EditSelectAll, "Select All", None, true),
        SystemMenuItem::item(SystemMenuCommand::EditScroll, "Scroll", None, true),
        SystemMenuItem::item(SystemMenuCommand::EditFind, "Find...", None, true),
    ];

    vec![
        SystemMenuItem::item(
            SystemMenuCommand::Restore,
            "Restore",
            None,
            state.is_maximized || state.is_minimized,
        ),
        SystemMenuItem::item(SystemMenuCommand::Move, "Move", None, normal),
        SystemMenuItem::item(SystemMenuCommand::Size, "Size", None, normal),
        SystemMenuItem::item(
            SystemMenuCommand::Minimize,
            "Minimize",
            None,
            !state.is_minimized,
        ),
        SystemMenuItem::item(
            SystemMenuCommand::Maximize,
            "Maximize",
            None,
            !state.is_maximized,
        ),
        SystemMenuItem::item(SystemMenuCommand::Close, "Close", Some("Alt+F4"), true),
        SystemMenuItem::separator(),
        SystemMenuItem::submenu("Edit", edit_submenu),
        SystemMenuItem::item(SystemMenuCommand::Defaults, "Defaults", None, true),
        SystemMenuItem::item(SystemMenuCommand::Properties, "Properties", None, true),
    ]
}

// ============================================================================
// 4. QuickEdit Selection & Ctrl+F Scrollback Find
// ============================================================================

/// Selection geometry mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SelectionMode {
    /// Classic `conhost.exe` rectangular block selection.
    Rectangular,
    /// Line-wrapped stream selection (Windows 10+ / Select All).
    Stream,
}

/// 0-based console cell coordinate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CellCoord {
    pub row: usize,
    pub col: usize,
}

/// Normalized selection bounds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NormalizedSelection {
    pub start_row: usize,
    pub start_col: usize,
    pub end_row: usize,
    pub end_col: usize,
    pub mode: SelectionMode,
}

/// Action triggered by right-clicking in a `conhost.exe` console window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RightClickAction {
    /// Active selection was copied and cleared.
    Copy(String),
    /// No active selection: caller should paste clipboard text into console input.
    Paste,
    /// QuickEdit mode is disabled: right-click performs no action.
    None,
}

/// QuickEdit / Mark mouse selection state for `conhost.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConsoleSelectionState {
    pub active: bool,
    pub marking: bool,
    pub mode: SelectionMode,
    pub anchor: CellCoord,
    pub cursor: CellCoord,
}

impl Default for ConsoleSelectionState {
    fn default() -> Self {
        Self::new()
    }
}

impl ConsoleSelectionState {
    pub const fn new() -> Self {
        Self {
            active: false,
            marking: false,
            mode: SelectionMode::Rectangular,
            anchor: CellCoord { row: 0, col: 0 },
            cursor: CellCoord { row: 0, col: 0 },
        }
    }

    /// Begin marking a selection at `(row, col)`.
    pub fn begin_mark(&mut self, row: usize, col: usize, mode: SelectionMode) {
        self.active = true;
        self.marking = true;
        self.mode = mode;
        self.anchor = CellCoord { row, col };
        self.cursor = CellCoord { row, col };
    }

    /// Extend the current selection to `(row, col)` while dragging.
    pub fn drag_mark(&mut self, row: usize, col: usize) {
        if self.active {
            self.cursor = CellCoord { row, col };
        }
    }

    /// Finish dragging while keeping the selection highlighted.
    pub fn end_mark(&mut self) {
        self.marking = false;
    }

    /// Clear any active selection.
    pub fn clear(&mut self) {
        self.active = false;
        self.marking = false;
    }

    /// Select all text across `lines` (`Edit -> Select All` / `Ctrl+A`).
    pub fn select_all(&mut self, lines: &[&str]) {
        if lines.is_empty() {
            self.clear();
            return;
        }
        let last_row = lines.len() - 1;
        let last_col = lines[last_row].chars().count().saturating_sub(1);
        self.active = true;
        self.marking = false;
        self.mode = SelectionMode::Stream;
        self.anchor = CellCoord { row: 0, col: 0 };
        self.cursor = CellCoord {
            row: last_row,
            col: last_col,
        };
    }

    /// Return ordered selection endpoints when active.
    pub fn normalized(&self) -> Option<NormalizedSelection> {
        if !self.active {
            return None;
        }
        match self.mode {
            SelectionMode::Rectangular => Some(NormalizedSelection {
                start_row: self.anchor.row.min(self.cursor.row),
                start_col: self.anchor.col.min(self.cursor.col),
                end_row: self.anchor.row.max(self.cursor.row),
                end_col: self.anchor.col.max(self.cursor.col),
                mode: SelectionMode::Rectangular,
            }),
            SelectionMode::Stream => {
                let (a, b) = if (self.anchor.row, self.anchor.col)
                    <= (self.cursor.row, self.cursor.col)
                {
                    (self.anchor, self.cursor)
                } else {
                    (self.cursor, self.anchor)
                };
                Some(NormalizedSelection {
                    start_row: a.row,
                    start_col: a.col,
                    end_row: b.row,
                    end_col: b.col,
                    mode: SelectionMode::Stream,
                })
            }
        }
    }

    /// Return `true` if cell `(row, col)` is highlighted by the active selection.
    pub fn contains_cell(&self, row: usize, col: usize) -> bool {
        let Some(sel) = self.normalized() else {
            return false;
        };
        if row < sel.start_row || row > sel.end_row {
            return false;
        }
        match sel.mode {
            SelectionMode::Rectangular => col >= sel.start_col && col <= sel.end_col,
            SelectionMode::Stream => {
                if sel.start_row == sel.end_row {
                    col >= sel.start_col && col <= sel.end_col
                } else if row == sel.start_row {
                    col >= sel.start_col
                } else if row == sel.end_row {
                    col <= sel.end_col
                } else {
                    true
                }
            }
        }
    }

    /// Extract selected text from console buffer lines, trimming trailing spaces
    /// per line and joining rows with `\r\n` (exact `conhost.exe` behavior).
    pub fn extract_selected_text(&self, lines: &[&str]) -> String {
        let Some(sel) = self.normalized() else {
            return String::new();
        };
        if lines.is_empty() || sel.start_row >= lines.len() {
            return String::new();
        }
        let end_row = sel.end_row.min(lines.len() - 1);
        let mut out_lines: Vec<String> = Vec::with_capacity(end_row - sel.start_row + 1);

        for (offset, &line) in lines[sel.start_row..=end_row].iter().enumerate() {
            let row = sel.start_row + offset;
            let chars: Vec<char> = line.chars().collect();
            let slice: String = match sel.mode {
                SelectionMode::Rectangular => {
                    if sel.start_col >= chars.len() {
                        String::new()
                    } else {
                        let hi = sel.end_col.min(chars.len() - 1);
                        chars[sel.start_col..=hi].iter().collect()
                    }
                }
                SelectionMode::Stream => {
                    if chars.is_empty() {
                        String::new()
                    } else if sel.start_row == sel.end_row {
                        if sel.start_col >= chars.len() {
                            String::new()
                        } else {
                            let hi = sel.end_col.min(chars.len() - 1);
                            chars[sel.start_col..=hi].iter().collect()
                        }
                    } else if row == sel.start_row {
                        if sel.start_col >= chars.len() {
                            String::new()
                        } else {
                            chars[sel.start_col..].iter().collect()
                        }
                    } else if row == sel.end_row {
                        let hi = sel.end_col.min(chars.len() - 1);
                        chars[..=hi].iter().collect()
                    } else {
                        line.to_string()
                    }
                }
            };
            out_lines.push(slice.trim_end_matches(' ').to_string());
        }

        out_lines.join("\r\n")
    }

    /// Exact Windows `conhost.exe` QuickEdit right-click behavior:
    /// - When QuickEdit is enabled and a selection is active: copies selection,
    ///   clears the selection, and returns `RightClickAction::Copy(text)`.
    /// - When QuickEdit is enabled and no selection is active: returns
    ///   `RightClickAction::Paste`.
    /// - When QuickEdit is disabled: returns `RightClickAction::None`.
    pub fn handle_right_click(&mut self, quick_edit: bool, lines: &[&str]) -> RightClickAction {
        if !quick_edit {
            return RightClickAction::None;
        }
        if self.active {
            let text = self.extract_selected_text(lines);
            self.clear();
            RightClickAction::Copy(text)
        } else {
            RightClickAction::Paste
        }
    }
}

/// Direction for `conhost.exe` `Ctrl+F` Find dialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FindDirection {
    Up,
    Down,
}

/// State for the `conhost.exe` `Ctrl+F` Scrollback Find dialog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConsoleFindState {
    pub open: bool,
    pub query: String,
    pub match_case: bool,
    pub direction: FindDirection,
    pub last_match: Option<(usize, usize, usize)>,
}

impl Default for ConsoleFindState {
    fn default() -> Self {
        Self::new()
    }
}

impl ConsoleFindState {
    /// Windows `conhost.exe` Find defaults to `Up` (searching upward through
    /// scrollback) and case-insensitive.
    pub const fn new() -> Self {
        Self {
            open: false,
            query: String::new(),
            match_case: false,
            direction: FindDirection::Up,
            last_match: None,
        }
    }

    pub fn open_dialog(&mut self) {
        self.open = true;
    }

    pub fn close_dialog(&mut self) {
        self.open = false;
    }

    pub fn set_query(&mut self, query: &str) {
        self.query.clear();
        self.query.push_str(query);
        self.last_match = None;
    }

    /// Find the next occurrence according to `self.direction` and `self.match_case`,
    /// advancing from `self.last_match` if present.
    pub fn find_next(&mut self, lines: &[&str]) -> Option<(usize, usize, usize)> {
        let found = match self.last_match {
            None => find_in_lines(lines, &self.query, self.match_case, self.direction),
            Some((line_idx, col_start, _col_end)) => find_in_lines_from(
                lines,
                &self.query,
                self.match_case,
                self.direction,
                line_idx,
                col_start,
                true,
            ),
        };
        self.last_match = found;
        found
    }

    /// Return all matches across `lines` in top-to-bottom, left-to-right order.
    pub fn find_all(&self, lines: &[&str]) -> Vec<(usize, usize, usize)> {
        collect_all_matches(lines, &self.query, self.match_case)
    }
}

/// Search `lines` for `query` with optional case sensitivity and Up/Down
/// direction, returning `(line_idx, col_start, col_end)` in character columns.
pub fn find_in_lines(
    lines: &[&str],
    query: &str,
    match_case: bool,
    direction: FindDirection,
) -> Option<(usize, usize, usize)> {
    let matches = collect_all_matches(lines, query, match_case);
    match direction {
        FindDirection::Down => matches.first().copied(),
        FindDirection::Up => matches.last().copied(),
    }
}

/// Search `lines` strictly after (Down) or before (Up) `(from_line, from_col)`,
/// optionally wrapping around the ends of scrollback.
pub fn find_in_lines_from(
    lines: &[&str],
    query: &str,
    match_case: bool,
    direction: FindDirection,
    from_line: usize,
    from_col: usize,
    wrap: bool,
) -> Option<(usize, usize, usize)> {
    let matches = collect_all_matches(lines, query, match_case);
    if matches.is_empty() {
        return None;
    }
    match direction {
        FindDirection::Down => {
            for &m in &matches {
                if (m.0, m.1) > (from_line, from_col) {
                    return Some(m);
                }
            }
            if wrap {
                matches.first().copied()
            } else {
                None
            }
        }
        FindDirection::Up => {
            for &m in matches.iter().rev() {
                if (m.0, m.1) < (from_line, from_col) {
                    return Some(m);
                }
            }
            if wrap {
                matches.last().copied()
            } else {
                None
            }
        }
    }
}

fn collect_all_matches(
    lines: &[&str],
    query: &str,
    match_case: bool,
) -> Vec<(usize, usize, usize)> {
    let mut out = Vec::new();
    if query.is_empty() || lines.is_empty() {
        return out;
    }
    let needle: Vec<char> = if match_case {
        query.chars().collect()
    } else {
        query.chars().map(fold_char_lower).collect()
    };
    let nlen = needle.len();
    if nlen == 0 {
        return out;
    }

    for (line_idx, &line) in lines.iter().enumerate() {
        let hay: Vec<char> = if match_case {
            line.chars().collect()
        } else {
            line.chars().map(fold_char_lower).collect()
        };
        if hay.len() < nlen {
            continue;
        }
        let mut col = 0;
        while col + nlen <= hay.len() {
            if hay[col..col + nlen] == needle[..] {
                out.push((line_idx, col, col + nlen));
                col += nlen;
            } else {
                col += 1;
            }
        }
    }
    out
}

#[inline]
fn fold_char_lower(c: char) -> char {
    if c.is_ascii() {
        c.to_ascii_lowercase()
    } else {
        c.to_lowercase().next().unwrap_or(c)
    }
}

// ============================================================================
// 5. Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_classic_vga_vs_campbell_palettes_and_defaults() {
        let vga = ConhostConfig::default();
        assert_eq!(vga.cursor_size, CursorSize::Small);
        assert_eq!(vga.cursor_size.as_percent(), 25);
        assert_eq!(vga.history_buffer_size, 50);
        assert_eq!(vga.history_num_buffers, 4);
        assert!(vga.quick_edit);
        assert!(vga.insert_mode);
        assert_eq!(vga.buffer_cols, 80);
        assert_eq!(vga.buffer_rows, 300);
        assert_eq!(vga.window_cols, 80);
        assert_eq!(vga.window_rows, 25);
        assert_eq!(vga.screen_fg, 7);
        assert_eq!(vga.screen_bg, 0);
        assert_eq!(vga.popup_fg, 5);
        assert_eq!(vga.popup_bg, 15);
        assert_eq!(vga.opacity_pct, 100);
        assert_eq!(vga.palette, CLASSIC_VGA_PALETTE);
        assert_eq!(vga.palette[0], 0x0000_0000);
        assert_eq!(vga.palette[7], 0x00C0_C0C0);
        assert_eq!(vga.palette[12], 0x00FF_0000);
        assert_eq!(vga.screen_colors_word(), 0x0007);
        assert_eq!(vga.popup_colors_word(), 0x00F5);

        let campbell = ConhostConfig::win10_campbell_default();
        assert_eq!(campbell.palette, CAMPBELL_PALETTE);
        assert_ne!(vga.palette, campbell.palette);
        assert_eq!(campbell.palette[0], 0x000C_0C0C);
        assert_eq!(campbell.palette[1], 0x0000_37DA);
        assert_eq!(campbell.palette[4], 0x00C5_0F1F);
        assert_eq!(campbell.palette[15], 0x00F2_F2F2);
        // Win32 COLORREF is 0x00BBGGRR
        assert_eq!(campbell.palette_colorref(4), 0x001F_0FC5);

        let dwords = vga.to_registry_dwords();
        assert!(dwords.iter().any(|(k, v)| k == "CursorSize" && *v == 25));
        assert!(dwords.iter().any(|(k, v)| k == "ColorTable07" && *v == 0x00C0_C0C0));
    }

    #[test]
    fn test_all_four_tabs_render_and_respond_to_clicks() {
        let mut dlg = ConhostPropertiesDialog::new(ConhostConfig::default());

        // 1. Options tab: render + click Large cursor + toggle QuickEdit
        let fb_options = render_conhost_properties_to_vec(&dlg);
        assert_eq!(
            fb_options.len(),
            (PROPERTIES_DIALOG_WIDTH * PROPERTIES_DIALOG_HEIGHT * 4) as usize
        );
        assert_eq!(
            dlg.hit_test_click(Rect::OPT_CURSOR_LARGE.x + 6, Rect::OPT_CURSOR_LARGE.y + 6),
            DialogAction::Redraw
        );
        assert_eq!(dlg.draft.cursor_size, CursorSize::Large);
        assert_eq!(
            dlg.hit_test_click(Rect::OPT_QUICK_EDIT.x + 6, Rect::OPT_QUICK_EDIT.y + 6),
            DialogAction::Redraw
        );
        assert!(!dlg.draft.quick_edit);
        assert!(dlg.dirty);

        // 2. Switch to Font tab via click + pick Lucida Console, size 20, Bold
        let font_tab = tab_header_rect(PropertiesTab::Font);
        assert_eq!(
            dlg.hit_test_click(font_tab.x + 10, font_tab.y + 10),
            DialogAction::Redraw
        );
        assert_eq!(dlg.active_tab, PropertiesTab::Font);
        let fb_font = render_conhost_properties_to_vec(&dlg);
        assert_ne!(fb_options, fb_font);

        let sz_20_rect = font_size_row_rect(6); // VALID_FONT_SIZES[6] == 20
        assert_eq!(
            dlg.hit_test_click(sz_20_rect.x + 4, sz_20_rect.y + 4),
            DialogAction::Redraw
        );
        assert_eq!(dlg.draft.font_size, 20);
        let lucida_rect = font_face_row_rect(1);
        assert_eq!(
            dlg.hit_test_click(lucida_rect.x + 4, lucida_rect.y + 4),
            DialogAction::Redraw
        );
        assert_eq!(dlg.draft.font_face, ConsoleFontFace::LucidaConsole);
        assert_eq!(
            dlg.hit_test_click(Rect::FONT_BOLD_CHK.x + 4, Rect::FONT_BOLD_CHK.y + 4),
            DialogAction::Redraw
        );
        assert!(dlg.draft.font_bold);

        // 3. Switch to Layout tab via Ctrl+Tab + change buffer/window dimensions
        assert_eq!(dlg.handle_ctrl_tab(false), DialogAction::Redraw);
        assert_eq!(dlg.active_tab, PropertiesTab::Layout);
        let fb_layout = render_conhost_properties_to_vec(&dlg);
        assert_ne!(fb_font, fb_layout);

        assert_eq!(
            dlg.hit_test_click(Rect::LAY_BUF_W_INC.x + 4, Rect::LAY_BUF_W_INC.y + 4),
            DialogAction::Redraw
        );
        assert_eq!(dlg.draft.buffer_cols, 90);
        assert_eq!(
            dlg.hit_test_click(Rect::LAY_AUTO_POS_CHK.x + 4, Rect::LAY_AUTO_POS_CHK.y + 4),
            DialogAction::Redraw
        );
        assert!(!dlg.draft.auto_position);

        // 4. Switch to Colors tab via Ctrl+Tab + apply Campbell + pick swatch + opacity
        assert_eq!(dlg.handle_ctrl_tab(false), DialogAction::Redraw);
        assert_eq!(dlg.active_tab, PropertiesTab::Colors);
        let fb_colors = render_conhost_properties_to_vec(&dlg);
        assert_ne!(fb_layout, fb_colors);

        assert_eq!(
            dlg.hit_test_click(
                Rect::COL_PRESET_CAMPBELL.x + 10,
                Rect::COL_PRESET_CAMPBELL.y + 8
            ),
            DialogAction::Redraw
        );
        assert_eq!(dlg.draft.palette, CAMPBELL_PALETTE);

        let swatch_10 = color_swatch_rect(10); // Green
        assert_eq!(
            dlg.hit_test_click(swatch_10.x + 5, swatch_10.y + 5),
            DialogAction::Redraw
        );
        assert_eq!(dlg.draft.screen_fg, 10);

        // Click midpoint of opacity slider (~65%)
        assert_eq!(
            dlg.hit_test_click(
                Rect::COL_SLIDER_OPACITY.x + Rect::COL_SLIDER_OPACITY.w / 2,
                Rect::COL_SLIDER_OPACITY.y + 4
            ),
            DialogAction::Redraw
        );
        assert!((60..=70).contains(&dlg.draft.opacity_pct));
    }

    #[test]
    fn test_ok_applies_and_cancel_reverts_conhost_config() {
        let initial = ConhostConfig::default();
        let mut dlg = ConhostPropertiesDialog::new(initial.clone());

        // Edit and hit Cancel -> reverts to snapshot
        dlg.hit_test_click(Rect::OPT_CURSOR_LARGE.x + 4, Rect::OPT_CURSOR_LARGE.y + 4);
        assert_eq!(dlg.draft.cursor_size, CursorSize::Large);
        let act = dlg.hit_test_click(Rect::BTN_CANCEL.x + 10, Rect::BTN_CANCEL.y + 10);
        assert_eq!(act, DialogAction::Cancel);
        assert!(!dlg.open);
        assert_eq!(dlg.draft, initial);

        // Re-open, edit, hit Apply (stays open), edit again, hit Cancel -> reverts to Applied state
        dlg.open_with(initial);
        dlg.hit_test_click(Rect::OPT_CURSOR_MEDIUM.x + 4, Rect::OPT_CURSOR_MEDIUM.y + 4);
        let applied = dlg.hit_test_click(Rect::BTN_APPLY.x + 10, Rect::BTN_APPLY.y + 10);
        match applied {
            DialogAction::Apply(cfg) => assert_eq!(cfg.cursor_size, CursorSize::Medium),
            other => panic!("expected Apply, got {other:?}"),
        }
        assert!(dlg.open);
        assert!(!dlg.dirty);

        // Edit to Large then Cancel -> reverts to Medium (last Apply snapshot)
        dlg.hit_test_click(Rect::OPT_CURSOR_LARGE.x + 4, Rect::OPT_CURSOR_LARGE.y + 4);
        assert_eq!(dlg.draft.cursor_size, CursorSize::Large);
        assert_eq!(dlg.cancel(), DialogAction::Cancel);
        assert_eq!(dlg.draft.cursor_size, CursorSize::Medium);

        // Re-open, edit to Large, click OK -> applies and closes
        dlg.open_with(dlg.draft.clone());
        dlg.hit_test_click(Rect::OPT_CURSOR_LARGE.x + 4, Rect::OPT_CURSOR_LARGE.y + 4);
        match dlg.hit_test_click(Rect::BTN_OK.x + 10, Rect::BTN_OK.y + 10) {
            DialogAction::Apply(cfg) => assert_eq!(cfg.cursor_size, CursorSize::Large),
            other => panic!("expected Apply on OK, got {other:?}"),
        }
        assert!(!dlg.open);
    }

    #[test]
    fn test_conhost_system_menu_structure_and_states() {
        let menu = conhost_system_menu(ConhostWindowMenuState {
            is_maximized: false,
            is_minimized: false,
            has_selection: true,
            has_clipboard_text: false,
        });
        assert_eq!(menu.len(), 10);
        assert_eq!(menu[0].label, "Restore");
        assert!(!menu[0].enabled);
        assert_eq!(menu[1].label, "Move");
        assert!(menu[1].enabled);
        assert_eq!(menu[2].label, "Size");
        assert!(menu[2].enabled);
        assert_eq!(menu[3].label, "Minimize");
        assert!(menu[3].enabled);
        assert_eq!(menu[4].label, "Maximize");
        assert!(menu[4].enabled);
        assert_eq!(menu[5].label, "Close");
        assert_eq!(menu[5].shortcut, Some("Alt+F4"));
        assert!(menu[6].is_separator);
        assert_eq!(menu[7].label, "Edit");
        let edit_labels: Vec<&str> = menu[7].submenu.iter().map(|i| i.label).collect();
        assert_eq!(
            edit_labels,
            vec!["Mark", "Copy", "Paste", "Select All", "Scroll", "Find..."]
        );
        assert!(menu[7].submenu[1].enabled); // Copy enabled (has_selection = true)
        assert!(!menu[7].submenu[2].enabled); // Paste disabled (has_clipboard_text = false)
        assert_eq!(menu[8].label, "Defaults");
        assert_eq!(menu[9].label, "Properties");
    }

    #[test]
    fn test_quickedit_rectangular_selection_and_right_click_rule() {
        let lines = [
            "0123456789ABCDEF",
            "Hello World!    ",
            "foo   bar   baz ",
        ];
        let mut sel = ConsoleSelectionState::new();

        // No selection + QuickEdit enabled -> Right-click pastes
        assert_eq!(sel.handle_right_click(true, &lines), RightClickAction::Paste);
        // QuickEdit disabled -> Right-click does nothing
        assert_eq!(sel.handle_right_click(false, &lines), RightClickAction::None);

        // Drag rectangular block from (0, 2) to (2, 7) in reverse order (bottom-right to top-left)
        sel.begin_mark(2, 7, SelectionMode::Rectangular);
        sel.drag_mark(0, 2);
        sel.end_mark();
        assert!(sel.contains_cell(1, 4));
        assert!(!sel.contains_cell(1, 1));
        assert_eq!(sel.extract_selected_text(&lines), "234567\r\nllo Wo\r\no   ba");

        // Right-click with active selection -> copies text and clears selection
        assert_eq!(
            sel.handle_right_click(true, &lines),
            RightClickAction::Copy("234567\r\nllo Wo\r\no   ba".to_string())
        );
        assert!(!sel.active);

        // Next right-click now pastes
        assert_eq!(sel.handle_right_click(true, &lines), RightClickAction::Paste);

        // Select All extracts full lines in stream mode
        sel.select_all(&lines);
        assert_eq!(
            sel.extract_selected_text(&lines),
            "0123456789ABCDEF\r\nHello World!\r\nfoo   bar   baz"
        );
    }

    #[test]
    fn test_find_in_lines_up_down_and_case_sensitivity() {
        let lines = [
            "C:\\Users\\Dev> echo Hello world",
            "hello again, HELLO!",
            "Nothing here",
            "Final Hello line",
        ];

        // Down + case-insensitive -> first match on line 0
        assert_eq!(
            find_in_lines(&lines, "hello", false, FindDirection::Down),
            Some((0, 19, 24))
        );
        // Up + case-insensitive -> last match on line 3
        assert_eq!(
            find_in_lines(&lines, "hello", false, FindDirection::Up),
            Some((3, 6, 11))
        );
        // Down + match_case ("HELLO") -> only line 1 col 13..18
        assert_eq!(
            find_in_lines(&lines, "HELLO", true, FindDirection::Down),
            Some((1, 13, 18))
        );
        assert_eq!(
            find_in_lines(&lines, "HELLO", true, FindDirection::Up),
            Some((1, 13, 18))
        );
        // Missing query returns None
        assert_eq!(
            find_in_lines(&lines, "missing", false, FindDirection::Down),
            None
        );

        // ConsoleFindState stepping Up through scrollback (default direction)
        let mut find = ConsoleFindState::new();
        assert_eq!(find.direction, FindDirection::Up);
        find.set_query("hello");
        assert_eq!(find.find_next(&lines), Some((3, 6, 11)));
        assert_eq!(find.find_next(&lines), Some((1, 13, 18)));
        assert_eq!(find.find_next(&lines), Some((1, 0, 5)));
        assert_eq!(find.find_next(&lines), Some((0, 19, 24)));
        // Wraps back to bottom
        assert_eq!(find.find_next(&lines), Some((3, 6, 11)));
    }
}
