//! 1:1 port of the Windows NT 5.1 Run Dialog (`IDD_RUN`).
//!
//! PORT-REF: shell32.dll:shell32.rc:IDD_RUN
//! PORT-REF: shell32.dll:rundlg.cpp:RunFileDlg
//! PORT-REF: shell32.dll:rundlg.cpp:RunDlgProc
//! PORT-REF: shell32.dll:rundlg.cpp:InitRunDlg
//! PORT-REF: shell32.dll:rundlg.cpp:OKPushed
//! PORT-REF: shell32.dll:rundlg.cpp:BrowsePushed
//! PORT-REF: shell32.dll:rundlg.cpp:FillListWithMRUList
//! PORT-REF: shell32.dll:rundlg.cpp:AddPathToMRUList

use super::{
    dialog_button_size_for_dpi, measure_text_for_era, scale_px_for_dpi, Canvas, DialogEra,
    DialogTheme, Rect, Rgba,
};

// PORT-REF: shell32.dll:shell32.rc:IDD_RUN
pub const IDD_RUN: u16 = 1003;
pub const IDOK: u16 = 1;
pub const IDCANCEL: u16 = 2;
pub const IDD_BROWSE: u16 = 12288;
pub const IDD_PROMPT: u16 = 12289;
pub const IDD_ICON: u16 = 12297;
pub const IDD_COMMAND: u16 = 12298;

pub const RUN_DLG_TITLE: &str = "Run";
pub const RUN_DLG_PROMPT: &str = "Type the name of a program, folder, document, or Internet resource, and Windows will open it for you.";
pub const RUN_DLG_OPEN_LABEL: &str = "Open:";
pub const RUN_DLG_OK: &str = "OK";
pub const RUN_DLG_CANCEL: &str = "Cancel";
pub const RUN_DLG_BROWSE: &str = "Browse...";

/// Default client area dimensions matching NT 5.1 `IDD_RUN` (227x85 DLU at 96 DPI).
pub const RUN_DLG_DEFAULT_WIDTH: u32 = 346;
pub const RUN_DLG_DEFAULT_HEIGHT: u32 = 164;

/// NT 5.1 `RunMRU` registry key stores up to 26 slots ('a'..'z').
pub const MAX_RUN_MRU: usize = 26;

/// Default MRU command history populated into `IDD_COMMAND`.
pub const DEFAULT_RUN_MRU: [&str; 12] = [
    "cmd",
    "notepad",
    "explorer",
    "calc",
    "mspaint",
    "taskmgr",
    "regedit",
    "control",
    "winver",
    "powershell",
    "fastfetch",
    "btop",
];

/// Focused control within `IDD_RUN`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RunControlId {
    ComboBox,
    OkButton,
    CancelButton,
    BrowseButton,
}

/// Final dialog action emitted when `RunDlgProc` calls `EndDialog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunDialogAction {
    Execute(String),
    Cancel,
}

/// Immediate outcome returned by `RunDialogState::handle_event`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunDialogOutcome {
    None,
    Redraw,
    Execute(String),
    Cancelled,
}

/// Keyboard input events accepted by `RunDialogState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunKey {
    Char(char),
    Backspace,
    Delete,
    Left,
    Right,
    Home,
    End,
    Up,
    Down,
    Enter,
    Escape,
    Tab,
    AltDown,
    F4,
}

/// Input events dispatched to `RunDlgProc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunDialogEvent {
    KeyDown(RunKey),
    MouseMove { x: i32, y: i32 },
    MouseDown { x: i32, y: i32 },
}

/// File entry displayed inside the `Browse...` file picker (`GetOpenFileNameW`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrowseFileEntry {
    pub display_name: String,
    pub full_path: String,
}

/// Lightweight modal file picker opened by `BrowsePushed`.
// PORT-REF: shell32.dll:rundlg.cpp:BrowsePushed
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrowseFilePicker {
    pub directory: String,
    pub entries: Vec<BrowseFileEntry>,
    pub selected_index: usize,
}

impl BrowseFilePicker {
    pub fn default_system32() -> Self {
        let names = [
            "cmd.exe",
            "notepad.exe",
            "calc.exe",
            "mspaint.exe",
            "taskmgr.exe",
            "regedit.exe",
            "control.exe",
            "winver.exe",
            "explorer.exe",
            "powershell.exe",
        ];
        let entries = names
            .iter()
            .map(|name| BrowseFileEntry {
                display_name: (*name).to_string(),
                full_path: format!("C:\\WINDOWS\\system32\\{}", name),
            })
            .collect();
        Self {
            directory: "C:\\WINDOWS\\system32".to_string(),
            entries,
            selected_index: 0,
        }
    }

    pub fn selected_path(&self) -> Option<&str> {
        self.entries
            .get(self.selected_index)
            .map(|e| e.full_path.as_str())
    }
}

/// Computed client-space rectangles for `IDD_RUN` controls.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunDialogLayout {
    pub client_rect: Rect,
    pub icon_rect: Rect,
    pub prompt_rect: Rect,
    pub open_label_rect: Rect,
    pub combo_rect: Rect,
    pub combo_edit_rect: Rect,
    pub combo_arrow_rect: Rect,
    pub dropdown_rect: Option<Rect>,
    pub dropdown_item_rects: Vec<Rect>,
    pub ok_btn_rect: Rect,
    pub cancel_btn_rect: Rect,
    pub browse_btn_rect: Rect,
    pub footer_rect: Rect,
    pub browse_overlay_rect: Option<Rect>,
    pub browse_list_rect: Option<Rect>,
    pub browse_item_rects: Vec<Rect>,
    pub browse_open_btn_rect: Option<Rect>,
    pub browse_cancel_btn_rect: Option<Rect>,
}

/// Complete state machine for `shell32.dll:rundlg.cpp:RunDlgProc`.
// PORT-REF: shell32.dll:rundlg.cpp:RunFileDlg
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunDialogState {
    pub era: DialogEra,
    pub title: String,
    pub prompt: String,
    pub input: String,
    pub cursor_pos: usize,
    pub mru_list: Vec<String>,
    pub dropdown_open: bool,
    pub dropdown_hover_index: Option<usize>,
    pub mru_index: Option<usize>,
    pub focused_control: RunControlId,
    pub browse_picker: Option<BrowseFilePicker>,
    pub result: Option<RunDialogAction>,
}

impl RunDialogState {
    // PORT-REF: shell32.dll:rundlg.cpp:InitRunDlg
    pub fn new(era: DialogEra) -> Self {
        let mut state = Self {
            era,
            title: RUN_DLG_TITLE.to_string(),
            prompt: RUN_DLG_PROMPT.to_string(),
            input: String::new(),
            cursor_pos: 0,
            mru_list: Vec::new(),
            dropdown_open: false,
            dropdown_hover_index: None,
            mru_index: None,
            focused_control: RunControlId::ComboBox,
            browse_picker: None,
            result: None,
        };
        state.fill_list_with_default_mru();
        state
    }

    // PORT-REF: shell32.dll:rundlg.cpp:FillListWithMRUList
    pub fn fill_list_with_default_mru(&mut self) {
        self.mru_list = DEFAULT_RUN_MRU
            .iter()
            .map(|item| (*item).to_string())
            .collect();
    }

    // PORT-REF: shell32.dll:rundlg.cpp:AddPathToMRUList
    pub fn add_path_to_mru(&mut self, command: &str) {
        let trimmed = command.trim();
        if trimmed.is_empty() {
            return;
        }
        self.mru_list
            .retain(|existing| !existing.eq_ignore_ascii_case(trimmed));
        self.mru_list.insert(0, trimmed.to_string());
        if self.mru_list.len() > MAX_RUN_MRU {
            self.mru_list.truncate(MAX_RUN_MRU);
        }
    }

    /// NT 5.1 `RunDlgProc` disables `IDOK` whenever the edit field is empty.
    // PORT-REF: shell32.dll:rundlg.cpp:RunDlgProc
    pub fn is_ok_enabled(&self) -> bool {
        !self.input.trim().is_empty()
    }

    pub fn set_input(&mut self, text: impl Into<String>) {
        self.input = text.into();
        self.cursor_pos = self.input.chars().count();
        self.mru_index = self
            .mru_list
            .iter()
            .position(|entry| entry == &self.input);
    }

    pub fn open_browse_picker(&mut self) {
        self.dropdown_open = false;
        self.browse_picker = Some(BrowseFilePicker::default_system32());
    }

    /// Apply a path returned by the `Browse...` file picker into `Open:`.
    // PORT-REF: shell32.dll:rundlg.cpp:BrowsePushed
    pub fn apply_browse_selection(&mut self, path: &str) {
        let formatted = if path.contains(' ') && !path.starts_with('"') {
            format!("\"{}\"", path)
        } else {
            path.to_string()
        };
        self.set_input(formatted);
        self.browse_picker = None;
        self.focused_control = RunControlId::ComboBox;
    }

    // PORT-REF: shell32.dll:rundlg.cpp:OKPushed
    pub fn execute_current(&mut self) -> RunDialogOutcome {
        if !self.is_ok_enabled() {
            return RunDialogOutcome::None;
        }
        let cmd = self.input.trim().to_string();
        self.add_path_to_mru(&cmd);
        self.dropdown_open = false;
        self.result = Some(RunDialogAction::Execute(cmd.clone()));
        RunDialogOutcome::Execute(cmd)
    }

    pub fn cancel(&mut self) -> RunDialogOutcome {
        self.dropdown_open = false;
        self.browse_picker = None;
        self.result = Some(RunDialogAction::Cancel);
        RunDialogOutcome::Cancelled
    }

    // PORT-REF: shell32.dll:rundlg.cpp:RunDlgProc
    pub fn handle_event(
        &mut self,
        event: RunDialogEvent,
        width: u32,
        height: u32,
    ) -> RunDialogOutcome {
        match event {
            RunDialogEvent::KeyDown(key) => self.handle_key(key),
            RunDialogEvent::MouseMove { x, y } => self.handle_mouse_move(x, y, width, height),
            RunDialogEvent::MouseDown { x, y } => self.handle_mouse_down(x, y, width, height),
        }
    }

    fn handle_key(&mut self, key: RunKey) -> RunDialogOutcome {
        if self.browse_picker.is_some() {
            return self.handle_browse_key(key);
        }

        match key {
            RunKey::Escape => {
                if self.dropdown_open {
                    self.dropdown_open = false;
                    self.dropdown_hover_index = None;
                    RunDialogOutcome::Redraw
                } else {
                    self.cancel()
                }
            }
            RunKey::Enter => {
                if self.focused_control == RunControlId::CancelButton && !self.dropdown_open {
                    return self.cancel();
                }
                if self.focused_control == RunControlId::BrowseButton && !self.dropdown_open {
                    self.open_browse_picker();
                    return RunDialogOutcome::Redraw;
                }
                if self.dropdown_open {
                    if let Some(idx) = self.dropdown_hover_index.or(self.mru_index) {
                        if let Some(item) = self.mru_list.get(idx).cloned() {
                            self.set_input(item);
                            self.mru_index = Some(idx);
                        }
                    }
                    self.dropdown_open = false;
                }
                self.execute_current()
            }
            RunKey::Up => self.step_mru(-1),
            RunKey::Down => self.step_mru(1),
            RunKey::AltDown | RunKey::F4 => {
                self.dropdown_open = !self.dropdown_open;
                if self.dropdown_open {
                    self.dropdown_hover_index = self.mru_index.or(Some(0));
                }
                RunDialogOutcome::Redraw
            }
            RunKey::Tab => {
                self.dropdown_open = false;
                self.focused_control = match self.focused_control {
                    RunControlId::ComboBox => {
                        if self.is_ok_enabled() {
                            RunControlId::OkButton
                        } else {
                            RunControlId::CancelButton
                        }
                    }
                    RunControlId::OkButton => RunControlId::CancelButton,
                    RunControlId::CancelButton => RunControlId::BrowseButton,
                    RunControlId::BrowseButton => RunControlId::ComboBox,
                };
                RunDialogOutcome::Redraw
            }
            RunKey::Left => {
                self.focused_control = RunControlId::ComboBox;
                self.cursor_pos = self.cursor_pos.saturating_sub(1);
                RunDialogOutcome::Redraw
            }
            RunKey::Right => {
                self.focused_control = RunControlId::ComboBox;
                let len = self.input.chars().count();
                if self.cursor_pos < len {
                    self.cursor_pos += 1;
                }
                RunDialogOutcome::Redraw
            }
            RunKey::Home => {
                self.focused_control = RunControlId::ComboBox;
                self.cursor_pos = 0;
                RunDialogOutcome::Redraw
            }
            RunKey::End => {
                self.focused_control = RunControlId::ComboBox;
                self.cursor_pos = self.input.chars().count();
                RunDialogOutcome::Redraw
            }
            RunKey::Backspace => {
                self.focused_control = RunControlId::ComboBox;
                if self.cursor_pos > 0 {
                    let mut chars: Vec<char> = self.input.chars().collect();
                    chars.remove(self.cursor_pos - 1);
                    self.input = chars.into_iter().collect();
                    self.cursor_pos -= 1;
                    self.mru_index = None;
                }
                RunDialogOutcome::Redraw
            }
            RunKey::Delete => {
                self.focused_control = RunControlId::ComboBox;
                let mut chars: Vec<char> = self.input.chars().collect();
                if self.cursor_pos < chars.len() {
                    chars.remove(self.cursor_pos);
                    self.input = chars.into_iter().collect();
                    self.mru_index = None;
                }
                RunDialogOutcome::Redraw
            }
            RunKey::Char(ch) => {
                if !ch.is_control() {
                    self.focused_control = RunControlId::ComboBox;
                    let mut chars: Vec<char> = self.input.chars().collect();
                    let pos = self.cursor_pos.min(chars.len());
                    chars.insert(pos, ch);
                    self.input = chars.into_iter().collect();
                    self.cursor_pos = pos + 1;
                    self.mru_index = None;
                    return RunDialogOutcome::Redraw;
                }
                RunDialogOutcome::None
            }
        }
    }

    fn handle_browse_key(&mut self, key: RunKey) -> RunDialogOutcome {
        let Some(picker) = self.browse_picker.as_mut() else {
            return RunDialogOutcome::None;
        };
        match key {
            RunKey::Escape => {
                self.browse_picker = None;
                RunDialogOutcome::Redraw
            }
            RunKey::Up => {
                if picker.selected_index > 0 {
                    picker.selected_index -= 1;
                }
                RunDialogOutcome::Redraw
            }
            RunKey::Down => {
                if picker.selected_index + 1 < picker.entries.len() {
                    picker.selected_index += 1;
                }
                RunDialogOutcome::Redraw
            }
            RunKey::Enter => {
                if let Some(path) = picker.selected_path().map(str::to_string) {
                    self.apply_browse_selection(&path);
                } else {
                    self.browse_picker = None;
                }
                RunDialogOutcome::Redraw
            }
            _ => RunDialogOutcome::None,
        }
    }

    fn step_mru(&mut self, delta: i32) -> RunDialogOutcome {
        if self.mru_list.is_empty() {
            return RunDialogOutcome::None;
        }
        let len = self.mru_list.len();
        let next = match self.mru_index {
            None => {
                if delta >= 0 {
                    0
                } else {
                    len - 1
                }
            }
            Some(curr) => {
                if delta >= 0 {
                    (curr + 1).min(len - 1)
                } else {
                    curr.saturating_sub(1)
                }
            }
        };
        self.mru_index = Some(next);
        self.dropdown_hover_index = Some(next);
        self.input = self.mru_list[next].clone();
        self.cursor_pos = self.input.chars().count();
        self.focused_control = RunControlId::ComboBox;
        RunDialogOutcome::Redraw
    }

    fn handle_mouse_move(&mut self, x: i32, y: i32, width: u32, height: u32) -> RunDialogOutcome {
        if !self.dropdown_open {
            return RunDialogOutcome::None;
        }
        let layout = compute_run_dialog_layout(width, height, self);
        let hovered = layout
            .dropdown_item_rects
            .iter()
            .position(|r| r.contains_point(x, y));
        if hovered != self.dropdown_hover_index {
            self.dropdown_hover_index = hovered;
            RunDialogOutcome::Redraw
        } else {
            RunDialogOutcome::None
        }
    }

    fn handle_mouse_down(&mut self, x: i32, y: i32, width: u32, height: u32) -> RunDialogOutcome {
        let layout = compute_run_dialog_layout(width, height, self);

        if self.browse_picker.is_some() {
            if let Some(open_r) = layout.browse_open_btn_rect {
                if open_r.contains_point(x, y) {
                    if let Some(path) = self
                        .browse_picker
                        .as_ref()
                        .and_then(|p| p.selected_path())
                        .map(str::to_string)
                    {
                        self.apply_browse_selection(&path);
                    }
                    return RunDialogOutcome::Redraw;
                }
            }
            if let Some(cancel_r) = layout.browse_cancel_btn_rect {
                if cancel_r.contains_point(x, y) {
                    self.browse_picker = None;
                    return RunDialogOutcome::Redraw;
                }
            }
            for (idx, item_r) in layout.browse_item_rects.iter().enumerate() {
                if item_r.contains_point(x, y) {
                    if let Some(picker) = self.browse_picker.as_mut() {
                        picker.selected_index = idx;
                    }
                    return RunDialogOutcome::Redraw;
                }
            }
            return RunDialogOutcome::None;
        }

        if self.dropdown_open {
            for (idx, item_r) in layout.dropdown_item_rects.iter().enumerate() {
                if item_r.contains_point(x, y) {
                    if let Some(entry) = self.mru_list.get(idx).cloned() {
                        self.set_input(entry);
                        self.mru_index = Some(idx);
                    }
                    self.dropdown_open = false;
                    self.dropdown_hover_index = None;
                    return RunDialogOutcome::Redraw;
                }
            }
            if !layout.combo_arrow_rect.contains_point(x, y) {
                self.dropdown_open = false;
                self.dropdown_hover_index = None;
            }
        }

        if layout.combo_arrow_rect.contains_point(x, y) {
            self.dropdown_open = !self.dropdown_open;
            if self.dropdown_open {
                self.dropdown_hover_index = self.mru_index.or(Some(0));
            }
            self.focused_control = RunControlId::ComboBox;
            return RunDialogOutcome::Redraw;
        }

        if layout.combo_edit_rect.contains_point(x, y) {
            self.focused_control = RunControlId::ComboBox;
            self.cursor_pos = self.input.chars().count();
            return RunDialogOutcome::Redraw;
        }

        if layout.ok_btn_rect.contains_point(x, y) {
            if self.is_ok_enabled() {
                return self.execute_current();
            }
            return RunDialogOutcome::None;
        }

        if layout.cancel_btn_rect.contains_point(x, y) {
            return self.cancel();
        }

        if layout.browse_btn_rect.contains_point(x, y) {
            self.open_browse_picker();
            return RunDialogOutcome::Redraw;
        }

        RunDialogOutcome::Redraw
    }
}

/// Compute client-space geometry for `IDD_RUN` controls at 96 DPI.
// PORT-REF: shell32.dll:shell32.rc:IDD_RUN
pub fn compute_run_dialog_layout(
    width: u32,
    height: u32,
    state: &RunDialogState,
) -> RunDialogLayout {
    compute_run_dialog_layout_at_dpi(width, height, state, 96)
}

/// Compute client-space geometry for `IDD_RUN` controls scaled to `dpi` (`96/120/144/192`).
pub fn compute_run_dialog_layout_at_dpi(
    width: u32,
    height: u32,
    state: &RunDialogState,
    dpi: u32,
) -> RunDialogLayout {
    let s = |v: i32| scale_px_for_dpi(v, dpi);
    let w = width as i32;
    let h = height as i32;
    let client_rect = Rect::new(0, 0, w, h);

    let icon_rect = Rect::new(s(11), s(14), s(32), s(32));
    let prompt_x = icon_rect.right() + s(12);
    let prompt_rect = Rect::new(prompt_x, s(14), (w - prompt_x - s(12)).max(s(40)), s(38));

    let combo_y = s(66);
    let combo_h = match state.era {
        DialogEra::Win10 | DialogEra::Win11 => s(24),
        _ => s(21),
    };
    let open_label_rect = Rect::new(s(11), combo_y + (combo_h - s(11)) / 2, s(40), s(14));
    let combo_x = s(55);
    let combo_w = (w - combo_x - s(12)).max(s(80));
    let combo_rect = Rect::new(combo_x, combo_y, combo_w, combo_h);
    let arrow_w = s(18);
    let combo_arrow_rect = Rect::new(combo_rect.right() - arrow_w, combo_rect.y, arrow_w, combo_h);
    let combo_edit_rect = Rect::new(
        combo_rect.x + 2,
        combo_rect.y + 2,
        (combo_w - arrow_w - 4).max(16),
        (combo_h - 4).max(8),
    );

    let (base_btn_w, base_btn_h) = dialog_button_size_for_dpi(dpi);
    let (btn_w, btn_h, btn_gap) = match state.era {
        DialogEra::Win10 | DialogEra::Win11 => (s(78), s(25), s(8)),
        _ => (base_btn_w, base_btn_h, s(6)),
    };
    let footer_h = btn_h + s(22);
    let footer_rect = Rect::new(0, h - footer_h, w, footer_h);
    let btn_y = h - btn_h - s(12);
    let browse_btn_rect = Rect::new(w - s(12) - btn_w, btn_y, btn_w, btn_h);
    let cancel_btn_rect = Rect::new(browse_btn_rect.x - btn_gap - btn_w, btn_y, btn_w, btn_h);
    let ok_btn_rect = Rect::new(cancel_btn_rect.x - btn_gap - btn_w, btn_y, btn_w, btn_h);

    let (dropdown_rect, dropdown_item_rects) = if state.dropdown_open && !state.mru_list.is_empty()
    {
        let row_h = s(15);
        let max_visible = ((h - combo_rect.bottom() - 4) / row_h).clamp(1, 8) as usize;
        let visible = state.mru_list.len().min(max_visible);
        let drop_h = (visible as i32) * row_h + 2;
        let drop_r = Rect::new(combo_rect.x, combo_rect.bottom(), combo_rect.w, drop_h);
        let mut items = Vec::with_capacity(visible);
        for i in 0..visible {
            items.push(Rect::new(
                drop_r.x + 1,
                drop_r.y + 1 + (i as i32) * row_h,
                drop_r.w - 2,
                row_h,
            ));
        }
        (Some(drop_r), items)
    } else {
        (None, Vec::new())
    };

    let (
        browse_overlay_rect,
        browse_list_rect,
        browse_item_rects,
        browse_open_btn_rect,
        browse_cancel_btn_rect,
    ) = if let Some(picker) = &state.browse_picker {
        let ov = Rect::new(s(16), s(10), (w - s(32)).max(s(160)), (h - s(20)).max(s(100)));
        let list_r = Rect::new(
            ov.x + s(8),
            ov.y + s(22),
            ov.w - s(16),
            (ov.h - s(56)).max(s(32)),
        );
        let row_h = s(14);
        let max_rows = (list_r.h / row_h).max(1) as usize;
        let visible = picker.entries.len().min(max_rows);
        let mut rects = Vec::with_capacity(visible);
        for i in 0..visible {
            rects.push(Rect::new(
                list_r.x + 1,
                list_r.y + 1 + (i as i32) * row_h,
                list_r.w - 2,
                row_h,
            ));
        }
        let b_w = s(68);
        let b_h = s(21);
        let b_y = ov.bottom() - s(28);
        let cancel_b = Rect::new(ov.right() - s(8) - b_w, b_y, b_w, b_h);
        let open_b = Rect::new(cancel_b.x - s(6) - b_w, b_y, b_w, b_h);
        (Some(ov), Some(list_r), rects, Some(open_b), Some(cancel_b))
    } else {
        (None, None, Vec::new(), None, None)
    };

    RunDialogLayout {
        client_rect,
        icon_rect,
        prompt_rect,
        open_label_rect,
        combo_rect,
        combo_edit_rect,
        combo_arrow_rect,
        dropdown_rect,
        dropdown_item_rects,
        ok_btn_rect,
        cancel_btn_rect,
        browse_btn_rect,
        footer_rect,
        browse_overlay_rect,
        browse_list_rect,
        browse_item_rects,
        browse_open_btn_rect,
        browse_cancel_btn_rect,
    }
}

/// Render `IDD_RUN` into an RGBA32 pixel buffer with per-era styling.
// PORT-REF: shell32.dll:rundlg.cpp:RunDlgProc
pub fn render_run_dialog_rgba32(state: &RunDialogState, width: u32, height: u32) -> Vec<u8> {
    let theme = DialogTheme::for_era(state.era);
    let layout = compute_run_dialog_layout(width, height, state);
    let mut canvas = Canvas::new(width, height, theme.dialog_bg);

    if matches!(state.era, DialogEra::Win11) {
        canvas.fill_rect(layout.footer_rect, theme.footer_bg);
        canvas.draw_hline(0, layout.footer_rect.y, width as i32, theme.divider);
    }

    draw_run_icon_32x32(&mut canvas, layout.icon_rect.x, layout.icon_rect.y, state.era);

    canvas.draw_text_wrapped_for_era(
        layout.prompt_rect,
        &state.prompt,
        theme.text_primary,
        state.era,
        13,
    );
    canvas.draw_text_for_era(
        layout.open_label_rect.x,
        layout.open_label_rect.y,
        RUN_DLG_OPEN_LABEL,
        theme.text_primary,
        state.era,
        false,
    );

    draw_combobox(&mut canvas, state, &layout, &theme);

    let ok_enabled = state.is_ok_enabled();
    canvas.draw_push_button(
        layout.ok_btn_rect,
        RUN_DLG_OK,
        state.era,
        ok_enabled,
        true,
        state.focused_control == RunControlId::OkButton,
    );
    canvas.draw_push_button(
        layout.cancel_btn_rect,
        RUN_DLG_CANCEL,
        state.era,
        true,
        false,
        state.focused_control == RunControlId::CancelButton,
    );
    canvas.draw_push_button(
        layout.browse_btn_rect,
        RUN_DLG_BROWSE,
        state.era,
        true,
        false,
        state.focused_control == RunControlId::BrowseButton,
    );

    if let Some(drop_r) = layout.dropdown_rect {
        draw_mru_dropdown(&mut canvas, state, drop_r, &layout.dropdown_item_rects, &theme);
    }

    if let (Some(picker), Some(ov), Some(list_r), Some(open_r), Some(cancel_r)) = (
        &state.browse_picker,
        layout.browse_overlay_rect,
        layout.browse_list_rect,
        layout.browse_open_btn_rect,
        layout.browse_cancel_btn_rect,
    ) {
        draw_browse_overlay(
            &mut canvas,
            picker,
            ov,
            list_r,
            &layout.browse_item_rects,
            open_r,
            cancel_r,
            state.era,
            &theme,
        );
    }

    canvas.into_pixels()
}

fn draw_combobox(
    canvas: &mut Canvas,
    state: &RunDialogState,
    layout: &RunDialogLayout,
    theme: &DialogTheme,
) {
    let r = layout.combo_rect;
    let focused = state.focused_control == RunControlId::ComboBox;
    match state.era {
        DialogEra::Classic => {
            canvas.fill_rect(r, theme.edit_bg);
            canvas.draw_bevel_sunken(r, theme.bevel_light, theme.bevel_shadow, theme.bevel_dark);
        }
        DialogEra::Win11 => {
            canvas.fill_rounded_rect(r, 3, theme.edit_bg);
            let border = if focused {
                theme.edit_focus_border
            } else {
                theme.edit_border
            };
            canvas.stroke_rounded_rect(r, 3, border);
            if focused {
                canvas.draw_hline(r.x + 2, r.bottom() - 2, r.w - 4, theme.edit_focus_border);
            }
        }
        _ => {
            canvas.fill_rect(r, theme.edit_bg);
            let border = if focused {
                theme.edit_focus_border
            } else {
                theme.edit_border
            };
            canvas.stroke_rect(r, border);
        }
    }

    let text_rect = Rect::new(
        layout.combo_edit_rect.x + 3,
        layout.combo_edit_rect.y,
        (layout.combo_edit_rect.w - 6).max(8),
        layout.combo_edit_rect.h,
    );
    canvas.draw_text_clipped_for_era(text_rect, &state.input, theme.text_primary, state.era, false);

    if focused && !state.dropdown_open && state.browse_picker.is_none() {
        let prefix: String = state.input.chars().take(state.cursor_pos).collect();
        let caret_x = text_rect.x + measure_text_for_era(&prefix, state.era, false);
        if caret_x < text_rect.right() {
            canvas.draw_vline(caret_x, text_rect.y + 2, text_rect.h - 4, theme.text_primary);
        }
    }

    let arrow = layout.combo_arrow_rect;
    match state.era {
        DialogEra::Classic => {
            let inner = arrow.inset(2, 2);
            canvas.fill_rect(inner, theme.button_bg_top);
            canvas.draw_bevel_raised(inner, theme.bevel_light, theme.bevel_shadow, theme.bevel_dark);
        }
        DialogEra::Xp => {
            let inner = arrow.inset(1, 1);
            canvas.fill_vgradient(inner, Rgba::from_hex(0xDCE7FD), Rgba::from_hex(0xB6C9F7));
            canvas.stroke_rect(inner, Rgba::from_hex(0x7F9DB9));
        }
        DialogEra::Win7 => {
            let inner = arrow.inset(1, 1);
            canvas.fill_vgradient(inner, Rgba::from_hex(0xF6F6F6), Rgba::from_hex(0xE0E0E0));
            canvas.draw_vline(inner.x, inner.y, inner.h, theme.edit_border);
        }
        DialogEra::Win10 | DialogEra::Win11 => {
            let inner = arrow.inset(1, 1);
            canvas.fill_rect(inner, theme.edit_bg);
        }
    }

    let cx = arrow.x + arrow.w / 2;
    let cy = arrow.y + arrow.h / 2 - 1;
    let tri_color = theme.text_primary;
    for row in 0..4 {
        let half = 3 - row;
        canvas.draw_hline(cx - half, cy + row, half * 2 + 1, tri_color);
    }
}

fn draw_mru_dropdown(
    canvas: &mut Canvas,
    state: &RunDialogState,
    drop_r: Rect,
    item_rects: &[Rect],
    theme: &DialogTheme,
) {
    canvas.fill_rect(drop_r, theme.edit_bg);
    canvas.stroke_rect(drop_r, theme.edit_border);
    let active = state.dropdown_hover_index.or(state.mru_index);
    for (idx, r) in item_rects.iter().enumerate() {
        let Some(entry) = state.mru_list.get(idx) else {
            break;
        };
        let selected = active == Some(idx);
        if selected {
            canvas.fill_rect(*r, theme.highlight_bg);
        }
        let fg = if selected {
            theme.highlight_text
        } else {
            theme.text_primary
        };
        let text_r = Rect::new(r.x + 4, r.y, (r.w - 8).max(8), r.h);
        canvas.draw_text_clipped_for_era(text_r, entry, fg, state.era, false);
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_browse_overlay(
    canvas: &mut Canvas,
    picker: &BrowseFilePicker,
    ov: Rect,
    list_r: Rect,
    item_rects: &[Rect],
    open_r: Rect,
    cancel_r: Rect,
    era: DialogEra,
    theme: &DialogTheme,
) {
    canvas.fill_rect(ov, theme.dialog_bg);
    canvas.stroke_rect(ov, theme.bevel_dark);
    let title_bar = Rect::new(ov.x + 1, ov.y + 1, ov.w - 2, 16);
    canvas.fill_rect(title_bar, theme.highlight_bg);
    canvas.draw_text_clipped_for_era(
        Rect::new(title_bar.x + 4, title_bar.y, title_bar.w - 8, title_bar.h),
        &format!("Browse - {}", picker.directory),
        theme.highlight_text,
        era,
        true,
    );

    canvas.fill_rect(list_r, theme.edit_bg);
    canvas.stroke_rect(list_r, theme.edit_border);
    for (idx, r) in item_rects.iter().enumerate() {
        let Some(entry) = picker.entries.get(idx) else {
            break;
        };
        let selected = idx == picker.selected_index;
        if selected {
            canvas.fill_rect(*r, theme.highlight_bg);
        }
        let fg = if selected {
            theme.highlight_text
        } else {
            theme.text_primary
        };
        canvas.draw_text_clipped_for_era(
            Rect::new(r.x + 4, r.y, (r.w - 8).max(8), r.h),
            &entry.display_name,
            fg,
            era,
            false,
        );
    }

    canvas.draw_push_button(open_r, "Open", era, true, true, false);
    canvas.draw_push_button(cancel_r, "Cancel", era, true, false, false);
}

/// Draw the 32x32 `IDI_RUNDLG` shell32 Run icon (window + launch motion streaks).
// PORT-REF: shell32.dll:shell32.rc:IDI_RUNDLG
fn draw_run_icon_32x32(canvas: &mut Canvas, ox: i32, oy: i32, era: DialogEra) {
    let (title_l, title_r, frame, streak_hi, streak_lo) = match era {
        DialogEra::Classic => (
            Rgba::from_hex(0x000080),
            Rgba::from_hex(0x1084D0),
            Rgba::from_hex(0x404040),
            Rgba::from_hex(0x008080),
            Rgba::from_hex(0x00C0C0),
        ),
        DialogEra::Xp => (
            Rgba::from_hex(0x0054E3),
            Rgba::from_hex(0x3D95FF),
            Rgba::from_hex(0x003C74),
            Rgba::from_hex(0xFF9900),
            Rgba::from_hex(0xFFD24D),
        ),
        DialogEra::Win7 => (
            Rgba::from_hex(0x1E6BB8),
            Rgba::from_hex(0x63B3ED),
            Rgba::from_hex(0x3B5978),
            Rgba::from_hex(0x3399FF),
            Rgba::from_hex(0x99D6FF),
        ),
        DialogEra::Win10 | DialogEra::Win11 => (
            Rgba::from_hex(0x0078D7),
            Rgba::from_hex(0x2899F5),
            Rgba::from_hex(0x005A9E),
            Rgba::from_hex(0x0078D7),
            Rgba::from_hex(0x76B9ED),
        ),
    };

    // Motion streaks on the left of the flying application window.
    canvas.fill_rect(Rect::new(ox + 1, oy + 9, 8, 2), streak_hi);
    canvas.fill_rect(Rect::new(ox + 3, oy + 14, 7, 2), streak_lo);
    canvas.fill_rect(Rect::new(ox + 1, oy + 19, 9, 2), streak_hi);
    canvas.fill_rect(Rect::new(ox + 4, oy + 24, 6, 2), streak_lo);

    // Application window body.
    let win = Rect::new(ox + 9, oy + 4, 22, 22);
    canvas.fill_rect(win, Rgba::from_hex(0xFFFFFF));
    canvas.stroke_rect(win, frame);

    // Mini title bar with gradient.
    let tb = Rect::new(win.x + 1, win.y + 1, win.w - 2, 5);
    canvas.fill_hgradient(tb, title_l, title_r);
    canvas.fill_rect(Rect::new(tb.right() - 4, tb.y + 1, 3, 3), Rgba::from_hex(0xE04343));

    // Mini client lines inside the window.
    canvas.fill_rect(Rect::new(win.x + 3, win.y + 9, 10, 2), Rgba::from_hex(0x7090B0));
    canvas.fill_rect(Rect::new(win.x + 3, win.y + 13, 15, 2), Rgba::from_hex(0xA0B4C8));
    canvas.fill_rect(Rect::new(win.x + 3, win.y + 17, 12, 2), Rgba::from_hex(0xA0B4C8));

    // Small green launch arrow badge at bottom-right.
    let badge = Rect::new(ox + 21, oy + 20, 10, 10);
    canvas.fill_rounded_rect(badge, 2, Rgba::from_hex(0x2E9E36));
    canvas.stroke_rounded_rect(badge, 2, Rgba::from_hex(0x1B6B22));
    canvas.draw_hline(badge.x + 2, badge.y + 4, 5, Rgba::from_hex(0xFFFFFF));
    canvas.draw_hline(badge.x + 2, badge.y + 5, 5, Rgba::from_hex(0xFFFFFF));
    canvas.set_pixel(badge.x + 6, badge.y + 3, Rgba::from_hex(0xFFFFFF));
    canvas.set_pixel(badge.x + 7, badge.y + 4, Rgba::from_hex(0xFFFFFF));
    canvas.set_pixel(badge.x + 7, badge.y + 5, Rgba::from_hex(0xFFFFFF));
    canvas.set_pixel(badge.x + 6, badge.y + 6, Rgba::from_hex(0xFFFFFF));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ok_button_disabled_when_empty_and_enabled_when_non_empty() {
        let mut state = RunDialogState::new(DialogEra::Xp);
        assert!(!state.is_ok_enabled());
        assert_eq!(
            state.handle_event(
                RunDialogEvent::KeyDown(RunKey::Enter),
                RUN_DLG_DEFAULT_WIDTH,
                RUN_DLG_DEFAULT_HEIGHT
            ),
            RunDialogOutcome::None
        );

        state.set_input("   ");
        assert!(!state.is_ok_enabled());

        state.set_input("notepad");
        assert!(state.is_ok_enabled());
    }

    #[test]
    fn default_mru_contains_all_twelve_expected_commands() {
        let state = RunDialogState::new(DialogEra::Xp);
        assert_eq!(state.mru_list.len(), 12);
        for cmd in DEFAULT_RUN_MRU {
            assert!(state.mru_list.iter().any(|item| item == cmd));
        }
    }

    #[test]
    fn keyboard_up_down_mru_recall_and_enter_executes() {
        let mut state = RunDialogState::new(DialogEra::Xp);
        let w = RUN_DLG_DEFAULT_WIDTH;
        let h = RUN_DLG_DEFAULT_HEIGHT;

        state.handle_event(RunDialogEvent::KeyDown(RunKey::Down), w, h);
        assert_eq!(state.input, "cmd");
        assert!(state.is_ok_enabled());

        state.handle_event(RunDialogEvent::KeyDown(RunKey::Down), w, h);
        assert_eq!(state.input, "notepad");

        state.handle_event(RunDialogEvent::KeyDown(RunKey::Up), w, h);
        assert_eq!(state.input, "cmd");

        let outcome = state.handle_event(RunDialogEvent::KeyDown(RunKey::Enter), w, h);
        assert_eq!(outcome, RunDialogOutcome::Execute("cmd".to_string()));
        assert_eq!(state.result, Some(RunDialogAction::Execute("cmd".to_string())));
    }

    #[test]
    fn escape_closes_dropdown_first_then_cancels_dialog() {
        let mut state = RunDialogState::new(DialogEra::Win7);
        let w = RUN_DLG_DEFAULT_WIDTH;
        let h = RUN_DLG_DEFAULT_HEIGHT;
        let layout = compute_run_dialog_layout(w, h, &state);

        // Click dropdown arrow to open MRU list.
        state.handle_event(
            RunDialogEvent::MouseDown {
                x: layout.combo_arrow_rect.x + 4,
                y: layout.combo_arrow_rect.y + 4,
            },
            w,
            h,
        );
        assert!(state.dropdown_open);

        // First Esc closes the dropdown.
        let out1 = state.handle_event(RunDialogEvent::KeyDown(RunKey::Escape), w, h);
        assert_eq!(out1, RunDialogOutcome::Redraw);
        assert!(!state.dropdown_open);
        assert!(state.result.is_none());

        // Second Esc cancels the dialog.
        let out2 = state.handle_event(RunDialogEvent::KeyDown(RunKey::Escape), w, h);
        assert_eq!(out2, RunDialogOutcome::Cancelled);
        assert_eq!(state.result, Some(RunDialogAction::Cancel));
    }

    #[test]
    fn browse_button_opens_picker_and_fills_selected_path() {
        let mut state = RunDialogState::new(DialogEra::Win10);
        let w = RUN_DLG_DEFAULT_WIDTH;
        let h = RUN_DLG_DEFAULT_HEIGHT;
        let layout = compute_run_dialog_layout(w, h, &state);

        state.handle_event(
            RunDialogEvent::MouseDown {
                x: layout.browse_btn_rect.x + 10,
                y: layout.browse_btn_rect.y + 10,
            },
            w,
            h,
        );
        assert!(state.browse_picker.is_some());

        // Select second entry (notepad.exe) and press Enter.
        state.handle_event(RunDialogEvent::KeyDown(RunKey::Down), w, h);
        state.handle_event(RunDialogEvent::KeyDown(RunKey::Enter), w, h);
        assert!(state.browse_picker.is_none());
        assert_eq!(state.input, "C:\\WINDOWS\\system32\\notepad.exe");
        assert!(state.is_ok_enabled());
    }

    #[test]
    fn renders_distinct_rgba32_frames_for_all_five_eras() {
        let mut frames = Vec::new();
        for era in DialogEra::ALL {
            let mut state = RunDialogState::new(era);
            state.set_input("winver");
            let buf = render_run_dialog_rgba32(
                &state,
                RUN_DLG_DEFAULT_WIDTH,
                RUN_DLG_DEFAULT_HEIGHT,
            );
            assert_eq!(
                buf.len(),
                (RUN_DLG_DEFAULT_WIDTH * RUN_DLG_DEFAULT_HEIGHT * 4) as usize
            );
            frames.push((era, buf));
        }

        // Classic, XP, Win7, Win10, and Win11 must each produce a distinct image.
        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                assert_ne!(
                    frames[i].1, frames[j].1,
                    "eras {:?} and {:?} rendered identically",
                    frames[i].0, frames[j].0
                );
            }
        }
    }

    #[test]
    fn dropdown_and_browse_overlays_render_cleanly() {
        let mut state = RunDialogState::new(DialogEra::Win11);
        state.dropdown_open = true;
        state.dropdown_hover_index = Some(2);
        let with_drop = render_run_dialog_rgba32(
            &state,
            RUN_DLG_DEFAULT_WIDTH,
            RUN_DLG_DEFAULT_HEIGHT,
        );
        state.dropdown_open = false;
        let without_drop = render_run_dialog_rgba32(
            &state,
            RUN_DLG_DEFAULT_WIDTH,
            RUN_DLG_DEFAULT_HEIGHT,
        );
        assert_ne!(with_drop, without_drop);

        state.open_browse_picker();
        let with_browse = render_run_dialog_rgba32(
            &state,
            RUN_DLG_DEFAULT_WIDTH,
            RUN_DLG_DEFAULT_HEIGHT,
        );
        assert_ne!(with_browse, without_drop);
    }
}
