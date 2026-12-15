#![forbid(unsafe_code)]

//! Win32 `comdlg32.dll` Find (`FindTextW`) and Replace (`ReplaceTextW`) common dialogs.
//!
//! PORT-REF: comdlg32.dll:find.c:FindTextW
//! PORT-REF: comdlg32.dll:find.c:ReplaceTextW

use super::{
    dlu_to_px_y, scale_px_for_dpi, Canvas, DialogEra, DialogTheme, PushButtonVisualState, Rect,
    Rgba, DIALOG_BUTTON_HEIGHT_DLU, IDCANCEL, IDOK,
};

pub const FIND_DLG_DEFAULT_WIDTH: u32 = 368;
pub const FIND_DLG_DEFAULT_HEIGHT: u32 = 134;

pub const REPLACE_DLG_DEFAULT_WIDTH: u32 = 368;
pub const REPLACE_DLG_DEFAULT_HEIGHT: u32 = 166;

/// Control identifiers in Find and Replace common dialogs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FindReplaceControlId {
    FindWhatEdit,
    ReplaceWithEdit,
    MatchWholeWord,
    MatchCase,
    DirectionUp,
    DirectionDown,
    FindNextButton,
    ReplaceButton,
    ReplaceAllButton,
    CancelButton,
}

/// Keyboard inputs dispatched to `FindDialogState` or `ReplaceDialogState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FindReplaceKey {
    Enter,
    Escape,
    Tab,
    ShiftTab,
    Space,
    Backspace,
    Char(char),
}

/// Input events for Find and Replace dialogs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FindReplaceEvent {
    KeyDown(FindReplaceKey),
    MouseMove { x: i32, y: i32 },
    MouseDown { x: i32, y: i32 },
    MouseUp { x: i32, y: i32 },
}

/// Action returned from handling an event in Find or Replace dialogs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FindReplaceOutcome {
    None,
    Redraw,
    FindNext {
        query: String,
        match_whole_word: bool,
        match_case: bool,
        search_up: bool,
    },
    Replace {
        query: String,
        replacement: String,
        match_whole_word: bool,
        match_case: bool,
    },
    ReplaceAll {
        query: String,
        replacement: String,
        match_whole_word: bool,
        match_case: bool,
    },
    Cancelled,
}

/// Computed client-space layout for the Find dialog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FindDialogLayout {
    pub client_rect: Rect,
    pub find_label_rect: Rect,
    pub find_edit_rect: Rect,
    pub whole_word_rect: Rect,
    pub match_case_rect: Rect,
    pub direction_group_rect: Rect,
    pub dir_up_rect: Rect,
    pub dir_down_rect: Rect,
    pub find_next_btn_rect: Rect,
    pub cancel_btn_rect: Rect,
}

/// Computed client-space layout for the Replace dialog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplaceDialogLayout {
    pub client_rect: Rect,
    pub find_label_rect: Rect,
    pub find_edit_rect: Rect,
    pub replace_label_rect: Rect,
    pub replace_edit_rect: Rect,
    pub whole_word_rect: Rect,
    pub match_case_rect: Rect,
    pub find_next_btn_rect: Rect,
    pub replace_btn_rect: Rect,
    pub replace_all_btn_rect: Rect,
    pub cancel_btn_rect: Rect,
}

/// State machine for Win32 `comdlg32.dll!FindTextW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FindDialogState {
    pub era: DialogEra,
    pub title: String,
    pub find_what: String,
    pub match_whole_word: bool,
    pub match_case: bool,
    pub search_up: bool,
    pub focused_control: FindReplaceControlId,
    pub hovered_control: Option<FindReplaceControlId>,
    pub pressed_control: Option<FindReplaceControlId>,
    pub last_result: Option<u16>,
}

impl FindDialogState {
    pub fn new(era: DialogEra) -> Self {
        Self {
            era,
            title: "Find".to_string(),
            find_what: String::new(),
            match_whole_word: false,
            match_case: false,
            search_up: false,
            focused_control: FindReplaceControlId::FindWhatEdit,
            hovered_control: None,
            pressed_control: None,
            last_result: None,
        }
    }

    pub fn with_query(mut self, query: impl Into<String>) -> Self {
        self.find_what = query.into();
        self
    }

    pub fn can_find(&self) -> bool {
        !self.find_what.is_empty()
    }

    fn tab_order() -> &'static [FindReplaceControlId] {
        &[
            FindReplaceControlId::FindWhatEdit,
            FindReplaceControlId::MatchWholeWord,
            FindReplaceControlId::MatchCase,
            FindReplaceControlId::DirectionUp,
            FindReplaceControlId::DirectionDown,
            FindReplaceControlId::FindNextButton,
            FindReplaceControlId::CancelButton,
        ]
    }

    fn hit_test(layout: &FindDialogLayout, x: i32, y: i32) -> Option<FindReplaceControlId> {
        if layout.find_edit_rect.contains_point(x, y) {
            Some(FindReplaceControlId::FindWhatEdit)
        } else if layout.whole_word_rect.contains_point(x, y) {
            Some(FindReplaceControlId::MatchWholeWord)
        } else if layout.match_case_rect.contains_point(x, y) {
            Some(FindReplaceControlId::MatchCase)
        } else if layout.dir_up_rect.contains_point(x, y) {
            Some(FindReplaceControlId::DirectionUp)
        } else if layout.dir_down_rect.contains_point(x, y) {
            Some(FindReplaceControlId::DirectionDown)
        } else if layout.find_next_btn_rect.contains_point(x, y) {
            Some(FindReplaceControlId::FindNextButton)
        } else if layout.cancel_btn_rect.contains_point(x, y) {
            Some(FindReplaceControlId::CancelButton)
        } else {
            None
        }
    }

    pub fn handle_event(
        &mut self,
        event: FindReplaceEvent,
        width: u32,
        height: u32,
    ) -> FindReplaceOutcome {
        let layout = compute_find_dialog_layout(width, height);
        match event {
            FindReplaceEvent::KeyDown(key) => match key {
                FindReplaceKey::Escape => {
                    self.last_result = Some(IDCANCEL);
                    FindReplaceOutcome::Cancelled
                }
                FindReplaceKey::Enter => {
                    if self.focused_control == FindReplaceControlId::CancelButton {
                        self.last_result = Some(IDCANCEL);
                        FindReplaceOutcome::Cancelled
                    } else if self.can_find() {
                        self.last_result = Some(IDOK);
                        FindReplaceOutcome::FindNext {
                            query: self.find_what.clone(),
                            match_whole_word: self.match_whole_word,
                            match_case: self.match_case,
                            search_up: self.search_up,
                        }
                    } else {
                        FindReplaceOutcome::None
                    }
                }
                FindReplaceKey::Tab => {
                    let order = Self::tab_order();
                    let pos = order
                        .iter()
                        .position(|&c| c == self.focused_control)
                        .unwrap_or(0);
                    self.focused_control = order[(pos + 1) % order.len()];
                    FindReplaceOutcome::Redraw
                }
                FindReplaceKey::ShiftTab => {
                    let order = Self::tab_order();
                    let pos = order
                        .iter()
                        .position(|&c| c == self.focused_control)
                        .unwrap_or(0);
                    self.focused_control = order[(pos + order.len() - 1) % order.len()];
                    FindReplaceOutcome::Redraw
                }
                FindReplaceKey::Space => match self.focused_control {
                    FindReplaceControlId::FindWhatEdit => {
                        self.find_what.push(' ');
                        FindReplaceOutcome::Redraw
                    }
                    FindReplaceControlId::MatchWholeWord => {
                        self.match_whole_word = !self.match_whole_word;
                        FindReplaceOutcome::Redraw
                    }
                    FindReplaceControlId::MatchCase => {
                        self.match_case = !self.match_case;
                        FindReplaceOutcome::Redraw
                    }
                    FindReplaceControlId::DirectionUp => {
                        self.search_up = true;
                        FindReplaceOutcome::Redraw
                    }
                    FindReplaceControlId::DirectionDown => {
                        self.search_up = false;
                        FindReplaceOutcome::Redraw
                    }
                    FindReplaceControlId::FindNextButton if self.can_find() => {
                        self.last_result = Some(IDOK);
                        FindReplaceOutcome::FindNext {
                            query: self.find_what.clone(),
                            match_whole_word: self.match_whole_word,
                            match_case: self.match_case,
                            search_up: self.search_up,
                        }
                    }
                    FindReplaceControlId::CancelButton => {
                        self.last_result = Some(IDCANCEL);
                        FindReplaceOutcome::Cancelled
                    }
                    _ => FindReplaceOutcome::None,
                },
                FindReplaceKey::Backspace => {
                    if self.focused_control == FindReplaceControlId::FindWhatEdit
                        && self.find_what.pop().is_some()
                    {
                        FindReplaceOutcome::Redraw
                    } else {
                        FindReplaceOutcome::None
                    }
                }
                FindReplaceKey::Char(ch) => {
                    if self.focused_control == FindReplaceControlId::FindWhatEdit
                        && !ch.is_control()
                    {
                        self.find_what.push(ch);
                        FindReplaceOutcome::Redraw
                    } else {
                        FindReplaceOutcome::None
                    }
                }
            },
            FindReplaceEvent::MouseMove { x, y } => {
                let hit = Self::hit_test(&layout, x, y);
                if hit != self.hovered_control {
                    self.hovered_control = hit;
                    FindReplaceOutcome::Redraw
                } else {
                    FindReplaceOutcome::None
                }
            }
            FindReplaceEvent::MouseDown { x, y } => {
                let hit = Self::hit_test(&layout, x, y);
                if let Some(ctrl) = hit {
                    self.focused_control = ctrl;
                    self.pressed_control = Some(ctrl);
                    self.hovered_control = Some(ctrl);
                    FindReplaceOutcome::Redraw
                } else {
                    self.pressed_control = None;
                    FindReplaceOutcome::None
                }
            }
            FindReplaceEvent::MouseUp { x, y } => {
                let pressed = self.pressed_control.take();
                let hit = Self::hit_test(&layout, x, y);
                if let Some(ctrl) = pressed {
                    if hit == Some(ctrl) {
                        match ctrl {
                            FindReplaceControlId::MatchWholeWord => {
                                self.match_whole_word = !self.match_whole_word;
                                return FindReplaceOutcome::Redraw;
                            }
                            FindReplaceControlId::MatchCase => {
                                self.match_case = !self.match_case;
                                return FindReplaceOutcome::Redraw;
                            }
                            FindReplaceControlId::DirectionUp => {
                                self.search_up = true;
                                return FindReplaceOutcome::Redraw;
                            }
                            FindReplaceControlId::DirectionDown => {
                                self.search_up = false;
                                return FindReplaceOutcome::Redraw;
                            }
                            FindReplaceControlId::FindNextButton if self.can_find() => {
                                self.last_result = Some(IDOK);
                                return FindReplaceOutcome::FindNext {
                                    query: self.find_what.clone(),
                                    match_whole_word: self.match_whole_word,
                                    match_case: self.match_case,
                                    search_up: self.search_up,
                                };
                            }
                            FindReplaceControlId::CancelButton => {
                                self.last_result = Some(IDCANCEL);
                                return FindReplaceOutcome::Cancelled;
                            }
                            _ => return FindReplaceOutcome::Redraw,
                        }
                    }
                    return FindReplaceOutcome::Redraw;
                }
                FindReplaceOutcome::None
            }
        }
    }
}

/// State machine for Win32 `comdlg32.dll!ReplaceTextW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplaceDialogState {
    pub era: DialogEra,
    pub title: String,
    pub find_what: String,
    pub replace_with: String,
    pub match_whole_word: bool,
    pub match_case: bool,
    pub focused_control: FindReplaceControlId,
    pub hovered_control: Option<FindReplaceControlId>,
    pub pressed_control: Option<FindReplaceControlId>,
    pub last_result: Option<u16>,
}

impl ReplaceDialogState {
    pub fn new(era: DialogEra) -> Self {
        Self {
            era,
            title: "Replace".to_string(),
            find_what: String::new(),
            replace_with: String::new(),
            match_whole_word: false,
            match_case: false,
            focused_control: FindReplaceControlId::FindWhatEdit,
            hovered_control: None,
            pressed_control: None,
            last_result: None,
        }
    }

    pub fn with_terms(
        mut self,
        find_what: impl Into<String>,
        replace_with: impl Into<String>,
    ) -> Self {
        self.find_what = find_what.into();
        self.replace_with = replace_with.into();
        self
    }

    pub fn can_find(&self) -> bool {
        !self.find_what.is_empty()
    }

    fn tab_order() -> &'static [FindReplaceControlId] {
        &[
            FindReplaceControlId::FindWhatEdit,
            FindReplaceControlId::ReplaceWithEdit,
            FindReplaceControlId::MatchWholeWord,
            FindReplaceControlId::MatchCase,
            FindReplaceControlId::FindNextButton,
            FindReplaceControlId::ReplaceButton,
            FindReplaceControlId::ReplaceAllButton,
            FindReplaceControlId::CancelButton,
        ]
    }

    fn hit_test(layout: &ReplaceDialogLayout, x: i32, y: i32) -> Option<FindReplaceControlId> {
        if layout.find_edit_rect.contains_point(x, y) {
            Some(FindReplaceControlId::FindWhatEdit)
        } else if layout.replace_edit_rect.contains_point(x, y) {
            Some(FindReplaceControlId::ReplaceWithEdit)
        } else if layout.whole_word_rect.contains_point(x, y) {
            Some(FindReplaceControlId::MatchWholeWord)
        } else if layout.match_case_rect.contains_point(x, y) {
            Some(FindReplaceControlId::MatchCase)
        } else if layout.find_next_btn_rect.contains_point(x, y) {
            Some(FindReplaceControlId::FindNextButton)
        } else if layout.replace_btn_rect.contains_point(x, y) {
            Some(FindReplaceControlId::ReplaceButton)
        } else if layout.replace_all_btn_rect.contains_point(x, y) {
            Some(FindReplaceControlId::ReplaceAllButton)
        } else if layout.cancel_btn_rect.contains_point(x, y) {
            Some(FindReplaceControlId::CancelButton)
        } else {
            None
        }
    }

    pub fn handle_event(
        &mut self,
        event: FindReplaceEvent,
        width: u32,
        height: u32,
    ) -> FindReplaceOutcome {
        let layout = compute_replace_dialog_layout(width, height);
        match event {
            FindReplaceEvent::KeyDown(key) => match key {
                FindReplaceKey::Escape => {
                    self.last_result = Some(IDCANCEL);
                    FindReplaceOutcome::Cancelled
                }
                FindReplaceKey::Enter => match self.focused_control {
                    FindReplaceControlId::CancelButton => {
                        self.last_result = Some(IDCANCEL);
                        FindReplaceOutcome::Cancelled
                    }
                    FindReplaceControlId::ReplaceButton if self.can_find() => {
                        self.last_result = Some(IDOK);
                        FindReplaceOutcome::Replace {
                            query: self.find_what.clone(),
                            replacement: self.replace_with.clone(),
                            match_whole_word: self.match_whole_word,
                            match_case: self.match_case,
                        }
                    }
                    FindReplaceControlId::ReplaceAllButton if self.can_find() => {
                        self.last_result = Some(IDOK);
                        FindReplaceOutcome::ReplaceAll {
                            query: self.find_what.clone(),
                            replacement: self.replace_with.clone(),
                            match_whole_word: self.match_whole_word,
                            match_case: self.match_case,
                        }
                    }
                    _ if self.can_find() => {
                        self.last_result = Some(IDOK);
                        FindReplaceOutcome::FindNext {
                            query: self.find_what.clone(),
                            match_whole_word: self.match_whole_word,
                            match_case: self.match_case,
                            search_up: false,
                        }
                    }
                    _ => FindReplaceOutcome::None,
                },
                FindReplaceKey::Tab => {
                    let order = Self::tab_order();
                    let pos = order
                        .iter()
                        .position(|&c| c == self.focused_control)
                        .unwrap_or(0);
                    self.focused_control = order[(pos + 1) % order.len()];
                    FindReplaceOutcome::Redraw
                }
                FindReplaceKey::ShiftTab => {
                    let order = Self::tab_order();
                    let pos = order
                        .iter()
                        .position(|&c| c == self.focused_control)
                        .unwrap_or(0);
                    self.focused_control = order[(pos + order.len() - 1) % order.len()];
                    FindReplaceOutcome::Redraw
                }
                FindReplaceKey::Space => match self.focused_control {
                    FindReplaceControlId::FindWhatEdit => {
                        self.find_what.push(' ');
                        FindReplaceOutcome::Redraw
                    }
                    FindReplaceControlId::ReplaceWithEdit => {
                        self.replace_with.push(' ');
                        FindReplaceOutcome::Redraw
                    }
                    FindReplaceControlId::MatchWholeWord => {
                        self.match_whole_word = !self.match_whole_word;
                        FindReplaceOutcome::Redraw
                    }
                    FindReplaceControlId::MatchCase => {
                        self.match_case = !self.match_case;
                        FindReplaceOutcome::Redraw
                    }
                    FindReplaceControlId::CancelButton => {
                        self.last_result = Some(IDCANCEL);
                        FindReplaceOutcome::Cancelled
                    }
                    _ => FindReplaceOutcome::None,
                },
                FindReplaceKey::Backspace => match self.focused_control {
                    FindReplaceControlId::FindWhatEdit if self.find_what.pop().is_some() => {
                        FindReplaceOutcome::Redraw
                    }
                    FindReplaceControlId::ReplaceWithEdit if self.replace_with.pop().is_some() => {
                        FindReplaceOutcome::Redraw
                    }
                    _ => FindReplaceOutcome::None,
                },
                FindReplaceKey::Char(ch) if !ch.is_control() => match self.focused_control {
                    FindReplaceControlId::FindWhatEdit => {
                        self.find_what.push(ch);
                        FindReplaceOutcome::Redraw
                    }
                    FindReplaceControlId::ReplaceWithEdit => {
                        self.replace_with.push(ch);
                        FindReplaceOutcome::Redraw
                    }
                    _ => FindReplaceOutcome::None,
                },
                _ => FindReplaceOutcome::None,
            },
            FindReplaceEvent::MouseMove { x, y } => {
                let hit = Self::hit_test(&layout, x, y);
                if hit != self.hovered_control {
                    self.hovered_control = hit;
                    FindReplaceOutcome::Redraw
                } else {
                    FindReplaceOutcome::None
                }
            }
            FindReplaceEvent::MouseDown { x, y } => {
                let hit = Self::hit_test(&layout, x, y);
                if let Some(ctrl) = hit {
                    self.focused_control = ctrl;
                    self.pressed_control = Some(ctrl);
                    self.hovered_control = Some(ctrl);
                    FindReplaceOutcome::Redraw
                } else {
                    self.pressed_control = None;
                    FindReplaceOutcome::None
                }
            }
            FindReplaceEvent::MouseUp { x, y } => {
                let pressed = self.pressed_control.take();
                let hit = Self::hit_test(&layout, x, y);
                if let Some(ctrl) = pressed {
                    if hit == Some(ctrl) {
                        match ctrl {
                            FindReplaceControlId::MatchWholeWord => {
                                self.match_whole_word = !self.match_whole_word;
                                return FindReplaceOutcome::Redraw;
                            }
                            FindReplaceControlId::MatchCase => {
                                self.match_case = !self.match_case;
                                return FindReplaceOutcome::Redraw;
                            }
                            FindReplaceControlId::FindNextButton if self.can_find() => {
                                self.last_result = Some(IDOK);
                                return FindReplaceOutcome::FindNext {
                                    query: self.find_what.clone(),
                                    match_whole_word: self.match_whole_word,
                                    match_case: self.match_case,
                                    search_up: false,
                                };
                            }
                            FindReplaceControlId::ReplaceButton if self.can_find() => {
                                self.last_result = Some(IDOK);
                                return FindReplaceOutcome::Replace {
                                    query: self.find_what.clone(),
                                    replacement: self.replace_with.clone(),
                                    match_whole_word: self.match_whole_word,
                                    match_case: self.match_case,
                                };
                            }
                            FindReplaceControlId::ReplaceAllButton if self.can_find() => {
                                self.last_result = Some(IDOK);
                                return FindReplaceOutcome::ReplaceAll {
                                    query: self.find_what.clone(),
                                    replacement: self.replace_with.clone(),
                                    match_whole_word: self.match_whole_word,
                                    match_case: self.match_case,
                                };
                            }
                            FindReplaceControlId::CancelButton => {
                                self.last_result = Some(IDCANCEL);
                                return FindReplaceOutcome::Cancelled;
                            }
                            _ => return FindReplaceOutcome::Redraw,
                        }
                    }
                    return FindReplaceOutcome::Redraw;
                }
                FindReplaceOutcome::None
            }
        }
    }
}

/// Computes client-space geometry for the Win32 Find dialog at 96 DPI.
pub fn compute_find_dialog_layout(width: u32, height: u32) -> FindDialogLayout {
    compute_find_dialog_layout_at_dpi(width, height, 96)
}

/// Computes client-space geometry for the Win32 Find dialog scaled to `dpi` (`96/120/144/192`).
pub fn compute_find_dialog_layout_at_dpi(width: u32, height: u32, dpi: u32) -> FindDialogLayout {
    let s = |v: i32| scale_px_for_dpi(v, dpi);
    let w = width as i32;
    let h = height as i32;
    let pad = s(12);
    let btn_w = s(82);
    let btn_h = dlu_to_px_y(DIALOG_BUTTON_HEIGHT_DLU, dpi);
    let btn_gap = s(7);
    let btn_x = (w - btn_w - pad).max(s(160));
    let edit_x = s(76);
    let edit_w = (btn_x - edit_x - s(10)).max(s(80));
    let edit_h = s(22);

    let dir_group_x = s(164);
    let dir_group_w = (btn_x - dir_group_x - s(8)).max(s(98));
    let dir_group_rect = Rect::new(dir_group_x, s(46), dir_group_w, s(54));
    let dir_up_w = s(38);
    let dir_down_w = (dir_group_rect.right() - (dir_group_x + s(6) + dir_up_w + s(2)) - s(4)).max(s(44));

    FindDialogLayout {
        client_rect: Rect::new(0, 0, w, h),
        find_label_rect: Rect::new(pad, s(16), s(60), s(16)),
        find_edit_rect: Rect::new(edit_x, pad, edit_w, edit_h),
        whole_word_rect: Rect::new(pad, s(54), s(148), s(18)),
        match_case_rect: Rect::new(pad, s(78), s(118), s(18)),
        direction_group_rect: dir_group_rect,
        dir_up_rect: Rect::new(dir_group_x + s(6), s(68), dir_up_w, s(18)),
        dir_down_rect: Rect::new(dir_group_x + s(6) + dir_up_w + s(2), s(68), dir_down_w, s(18)),
        find_next_btn_rect: Rect::new(btn_x, pad, btn_w, btn_h),
        cancel_btn_rect: Rect::new(btn_x, pad + btn_h + btn_gap, btn_w, btn_h),
    }
}

/// Computes client-space geometry for the Win32 Replace dialog at 96 DPI.
pub fn compute_replace_dialog_layout(width: u32, height: u32) -> ReplaceDialogLayout {
    compute_replace_dialog_layout_at_dpi(width, height, 96)
}

/// Computes client-space geometry for the Win32 Replace dialog scaled to `dpi` (`96/120/144/192`).
pub fn compute_replace_dialog_layout_at_dpi(
    width: u32,
    height: u32,
    dpi: u32,
) -> ReplaceDialogLayout {
    let s = |v: i32| scale_px_for_dpi(v, dpi);
    let w = width as i32;
    let h = height as i32;
    let pad = s(12);
    let btn_w = s(82);
    let btn_h = dlu_to_px_y(DIALOG_BUTTON_HEIGHT_DLU, dpi);
    let btn_step = btn_h + s(6);
    let btn_x = (w - btn_w - pad).max(s(176));
    let label_w = s(78);
    let edit_x = pad + label_w + s(4);
    let edit_w = (btn_x - edit_x - s(10)).max(s(80));
    let edit_h = s(22);

    ReplaceDialogLayout {
        client_rect: Rect::new(0, 0, w, h),
        find_label_rect: Rect::new(pad, s(16), label_w, s(16)),
        find_edit_rect: Rect::new(edit_x, pad, edit_w, edit_h),
        replace_label_rect: Rect::new(pad, s(46), label_w, s(16)),
        replace_edit_rect: Rect::new(edit_x, s(42), edit_w, edit_h),
        whole_word_rect: Rect::new(pad, s(82), s(152), s(18)),
        match_case_rect: Rect::new(pad, s(106), s(120), s(18)),
        find_next_btn_rect: Rect::new(btn_x, pad, btn_w, btn_h),
        replace_btn_rect: Rect::new(btn_x, pad + btn_step, btn_w, btn_h),
        replace_all_btn_rect: Rect::new(btn_x, pad + btn_step * 2, btn_w, btn_h),
        cancel_btn_rect: Rect::new(btn_x, pad + btn_step * 3, btn_w, btn_h),
    }
}

pub(crate) fn draw_edit_box(
    canvas: &mut Canvas,
    rect: Rect,
    text: &str,
    focused: bool,
    era: DialogEra,
    theme: &DialogTheme,
) {
    let radius = if era == DialogEra::Win11 { 4 } else { 0 };
    if radius > 0 {
        canvas.fill_rounded_rect(rect, radius, theme.edit_bg);
        let border = if focused {
            theme.edit_focus_border
        } else {
            theme.edit_border
        };
        canvas.stroke_rounded_rect(rect, radius, border);
        if focused {
            canvas.draw_hline(
                rect.x + 2,
                rect.bottom() - 2,
                (rect.w - 4).max(0),
                theme.edit_focus_border,
            );
        }
    } else {
        canvas.fill_rect(rect, theme.edit_bg);
        if era == DialogEra::Classic {
            canvas.draw_bevel_sunken(
                rect,
                theme.bevel_light,
                theme.bevel_shadow,
                theme.bevel_dark,
            );
        } else {
            let border = if focused {
                theme.edit_focus_border
            } else {
                theme.edit_border
            };
            canvas.stroke_rect(rect, border);
        }
    }

    let text_rect = Rect::new(rect.x + 5, rect.y + 4, (rect.w - 10).max(0), rect.h - 6);
    canvas.draw_text_clipped_for_era(text_rect, text, theme.text_primary, era, false);

    if focused {
        let caret_offset = super::measure_text_for_era(text, era, false).min(text_rect.w - 2);
        canvas.draw_vline(
            text_rect.x + caret_offset.max(0),
            rect.y + 4,
            (rect.h - 8).max(4),
            theme.text_primary,
        );
    }
}

pub(crate) fn draw_checkbox(
    canvas: &mut Canvas,
    rect: Rect,
    label: &str,
    checked: bool,
    focused: bool,
    era: DialogEra,
    theme: &DialogTheme,
) {
    let box_rect = Rect::new(rect.x, rect.y + 2, 13, 13);
    let radius = if era == DialogEra::Win11 { 3 } else { 0 };
    if era == DialogEra::Win11 && checked {
        canvas.fill_rounded_rect(box_rect, radius, theme.edit_focus_border);
    } else if radius > 0 {
        canvas.fill_rounded_rect(box_rect, radius, theme.edit_bg);
        canvas.stroke_rounded_rect(box_rect, radius, theme.edit_border);
    } else {
        canvas.fill_rect(box_rect, theme.edit_bg);
        if era == DialogEra::Classic {
            canvas.draw_bevel_sunken(
                box_rect,
                theme.bevel_light,
                theme.bevel_shadow,
                theme.bevel_dark,
            );
        } else {
            canvas.stroke_rect(box_rect, theme.edit_border);
        }
    }

    if checked {
        let check_color = if era == DialogEra::Win11 {
            Rgba::WHITE
        } else if era == DialogEra::Xp {
            Rgba::rgb(0x21, 0xA1, 0x21)
        } else {
            theme.text_primary
        };
        canvas.draw_thick_line_aa(
            box_rect.x as f32 + 2.8,
            box_rect.y as f32 + 6.5,
            box_rect.x as f32 + 5.2,
            box_rect.y as f32 + 9.2,
            1.4,
            check_color,
        );
        canvas.draw_thick_line_aa(
            box_rect.x as f32 + 5.2,
            box_rect.y as f32 + 9.2,
            box_rect.x as f32 + 10.2,
            box_rect.y as f32 + 3.5,
            1.4,
            check_color,
        );
    }

    let label_rect = Rect::new(rect.x + 19, rect.y + 2, (rect.w - 19).max(0), rect.h);
    canvas.draw_text_clipped_for_era(label_rect, label, theme.text_primary, era, false);
    if focused {
        canvas.draw_dotted_rect(
            Rect::new(rect.x + 17, rect.y, (rect.w - 17).max(4), rect.h),
            theme.bevel_shadow,
        );
    }
}

pub(crate) fn draw_radio_button(
    canvas: &mut Canvas,
    rect: Rect,
    label: &str,
    selected: bool,
    focused: bool,
    era: DialogEra,
    theme: &DialogTheme,
) {
    let cx = rect.x as f32 + 6.5;
    let cy = rect.y as f32 + 8.5;
    if era == DialogEra::Win11 && selected {
        canvas.draw_circle_aa(cx, cy, 6.0, theme.edit_focus_border);
        canvas.draw_circle_aa(cx, cy, 2.5, Rgba::WHITE);
    } else {
        canvas.draw_circle_aa(cx, cy, 6.0, theme.edit_bg);
        canvas.stroke_circle_aa(cx, cy, 5.5, 1.0, theme.edit_border);
        if selected {
            let dot = if era == DialogEra::Xp {
                Rgba::rgb(0x21, 0xA1, 0x21)
            } else {
                theme.text_primary
            };
            canvas.draw_circle_aa(cx, cy, 2.4, dot);
        }
    }

    let label_rect = Rect::new(rect.x + 17, rect.y + 2, (rect.w - 17).max(0), rect.h);
    canvas.draw_text_clipped_for_era(label_rect, label, theme.text_primary, era, false);
    if focused {
        canvas.draw_dotted_rect(
            Rect::new(rect.x + 15, rect.y, (rect.w - 15).max(4), rect.h),
            theme.bevel_shadow,
        );
    }
}

fn draw_group_box(
    canvas: &mut Canvas,
    rect: Rect,
    title: &str,
    era: DialogEra,
    theme: &DialogTheme,
) {
    let border_rect = Rect::new(rect.x, rect.y + 6, rect.w, (rect.h - 6).max(8));
    let radius = if era == DialogEra::Win11 { 4 } else { 0 };
    if radius > 0 {
        canvas.stroke_rounded_rect(border_rect, radius, theme.divider);
    } else {
        canvas.stroke_rect(border_rect, theme.divider);
    }
    let title_w = super::measure_text_for_era(title, era, false) + 6;
    canvas.fill_rect(Rect::new(rect.x + 8, rect.y, title_w, 14), theme.dialog_bg);
    canvas.draw_text_for_era(rect.x + 11, rect.y, title, theme.text_primary, era, false);
}

fn button_visual(
    ctrl: FindReplaceControlId,
    enabled: bool,
    hovered: Option<FindReplaceControlId>,
    pressed: Option<FindReplaceControlId>,
) -> PushButtonVisualState {
    if !enabled {
        PushButtonVisualState::Disabled
    } else if pressed == Some(ctrl) {
        PushButtonVisualState::Pressed
    } else if hovered == Some(ctrl) {
        PushButtonVisualState::Hover
    } else {
        PushButtonVisualState::Normal
    }
}

/// Renders the Win32 Find common dialog into an RGBA32 buffer.
pub fn render_find_dialog_rgba32(state: &FindDialogState, width: u32, height: u32) -> Vec<u8> {
    let theme = DialogTheme::for_era(state.era);
    let layout = compute_find_dialog_layout(width, height);
    let mut canvas = Canvas::new(width, height, theme.dialog_bg);

    canvas.draw_text_for_era(
        layout.find_label_rect.x,
        layout.find_label_rect.y,
        "Find what:",
        theme.text_primary,
        state.era,
        false,
    );
    draw_edit_box(
        &mut canvas,
        layout.find_edit_rect,
        &state.find_what,
        state.focused_control == FindReplaceControlId::FindWhatEdit,
        state.era,
        &theme,
    );

    draw_checkbox(
        &mut canvas,
        layout.whole_word_rect,
        "Match whole word only",
        state.match_whole_word,
        state.focused_control == FindReplaceControlId::MatchWholeWord,
        state.era,
        &theme,
    );
    draw_checkbox(
        &mut canvas,
        layout.match_case_rect,
        "Match case",
        state.match_case,
        state.focused_control == FindReplaceControlId::MatchCase,
        state.era,
        &theme,
    );

    draw_group_box(
        &mut canvas,
        layout.direction_group_rect,
        "Direction",
        state.era,
        &theme,
    );
    draw_radio_button(
        &mut canvas,
        layout.dir_up_rect,
        "Up",
        state.search_up,
        state.focused_control == FindReplaceControlId::DirectionUp,
        state.era,
        &theme,
    );
    draw_radio_button(
        &mut canvas,
        layout.dir_down_rect,
        "Down",
        !state.search_up,
        state.focused_control == FindReplaceControlId::DirectionDown,
        state.era,
        &theme,
    );

    canvas.draw_push_button_ex(
        layout.find_next_btn_rect,
        "Find Next",
        state.era,
        button_visual(
            FindReplaceControlId::FindNextButton,
            state.can_find(),
            state.hovered_control,
            state.pressed_control,
        ),
        true,
        state.focused_control == FindReplaceControlId::FindNextButton,
    );
    canvas.draw_push_button_ex(
        layout.cancel_btn_rect,
        "Cancel",
        state.era,
        button_visual(
            FindReplaceControlId::CancelButton,
            true,
            state.hovered_control,
            state.pressed_control,
        ),
        false,
        state.focused_control == FindReplaceControlId::CancelButton,
    );

    canvas.into_pixels()
}

/// Renders the Win32 Replace common dialog into an RGBA32 buffer.
pub fn render_replace_dialog_rgba32(
    state: &ReplaceDialogState,
    width: u32,
    height: u32,
) -> Vec<u8> {
    let theme = DialogTheme::for_era(state.era);
    let layout = compute_replace_dialog_layout(width, height);
    let mut canvas = Canvas::new(width, height, theme.dialog_bg);

    canvas.draw_text_for_era(
        layout.find_label_rect.x,
        layout.find_label_rect.y,
        "Find what:",
        theme.text_primary,
        state.era,
        false,
    );
    draw_edit_box(
        &mut canvas,
        layout.find_edit_rect,
        &state.find_what,
        state.focused_control == FindReplaceControlId::FindWhatEdit,
        state.era,
        &theme,
    );

    canvas.draw_text_for_era(
        layout.replace_label_rect.x,
        layout.replace_label_rect.y,
        "Replace with:",
        theme.text_primary,
        state.era,
        false,
    );
    draw_edit_box(
        &mut canvas,
        layout.replace_edit_rect,
        &state.replace_with,
        state.focused_control == FindReplaceControlId::ReplaceWithEdit,
        state.era,
        &theme,
    );

    draw_checkbox(
        &mut canvas,
        layout.whole_word_rect,
        "Match whole word only",
        state.match_whole_word,
        state.focused_control == FindReplaceControlId::MatchWholeWord,
        state.era,
        &theme,
    );
    draw_checkbox(
        &mut canvas,
        layout.match_case_rect,
        "Match case",
        state.match_case,
        state.focused_control == FindReplaceControlId::MatchCase,
        state.era,
        &theme,
    );

    let enabled = state.can_find();
    canvas.draw_push_button_ex(
        layout.find_next_btn_rect,
        "Find Next",
        state.era,
        button_visual(
            FindReplaceControlId::FindNextButton,
            enabled,
            state.hovered_control,
            state.pressed_control,
        ),
        true,
        state.focused_control == FindReplaceControlId::FindNextButton,
    );
    canvas.draw_push_button_ex(
        layout.replace_btn_rect,
        "Replace",
        state.era,
        button_visual(
            FindReplaceControlId::ReplaceButton,
            enabled,
            state.hovered_control,
            state.pressed_control,
        ),
        false,
        state.focused_control == FindReplaceControlId::ReplaceButton,
    );
    canvas.draw_push_button_ex(
        layout.replace_all_btn_rect,
        "Replace All",
        state.era,
        button_visual(
            FindReplaceControlId::ReplaceAllButton,
            enabled,
            state.hovered_control,
            state.pressed_control,
        ),
        false,
        state.focused_control == FindReplaceControlId::ReplaceAllButton,
    );
    canvas.draw_push_button_ex(
        layout.cancel_btn_rect,
        "Cancel",
        state.era,
        button_visual(
            FindReplaceControlId::CancelButton,
            true,
            state.hovered_control,
            state.pressed_control,
        ),
        false,
        state.focused_control == FindReplaceControlId::CancelButton,
    );

    canvas.into_pixels()
}
