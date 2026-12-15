#![forbid(unsafe_code)]

//! Win32 Shut Down Windows dialog (`msgina.dll` / `shell32.dll:ExitWindowsDialog`).
//!
//! PORT-REF: shell32.dll:shutdown.cpp:ExitWindowsDialog

use super::{
    dialog_button_size_for_dpi, scale_px_for_dpi, Canvas, DialogEra, DialogTheme,
    PushButtonVisualState, Rect, Rgba, WindowsEdition, IDCANCEL, IDOK,
};

pub const SHUTDOWN_DLG_DEFAULT_WIDTH: u32 = 380;
pub const SHUTDOWN_DLG_DEFAULT_HEIGHT: u32 = 216;

/// Power / session action selectable in the Shut Down Windows dialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShutDownAction {
    SwitchUser,
    SignOut,
    Sleep,
    Hibernate,
    ShutDown,
    Restart,
}

impl ShutDownAction {
    pub fn label_for_era(self, era: DialogEra) -> &'static str {
        match (self, era) {
            (Self::SwitchUser, _) => "Switch user",
            (Self::SignOut, DialogEra::Classic | DialogEra::Xp | DialogEra::Win7) => "Log off",
            (Self::SignOut, DialogEra::Win10 | DialogEra::Win11) => "Sign out",
            (Self::Sleep, DialogEra::Classic | DialogEra::Xp) => "Stand by",
            (Self::Sleep, DialogEra::Win7 | DialogEra::Win10 | DialogEra::Win11) => "Sleep",
            (Self::Hibernate, _) => "Hibernate",
            (Self::ShutDown, _) => "Shut down",
            (Self::Restart, _) => "Restart",
        }
    }

    pub fn description_for_era(self, era: DialogEra) -> &'static str {
        match (self, era) {
            (Self::SwitchUser, _) => "Switches users without closing your applications.",
            (Self::SignOut, DialogEra::Classic | DialogEra::Xp | DialogEra::Win7) => {
                "Closes all programs and logs you off Windows."
            }
            (Self::SignOut, DialogEra::Win10 | DialogEra::Win11) => {
                "Closes all apps and signs you out."
            }
            (Self::Sleep, _) => "Keeps your session in memory and puts the computer in low power.",
            (Self::Hibernate, _) => {
                "Saves your session to disk and turns off the computer safely."
            }
            (Self::ShutDown, _) => "Closes all apps and turns off the PC.",
            (Self::Restart, _) => "Closes all apps, turns off the PC, and then turns it on again.",
        }
    }
}

/// Interactive controls inside the Shut Down Windows dialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShutDownControlId {
    ActionCombo,
    OkButton,
    CancelButton,
    HelpButton,
}

/// Keyboard events handled by `ShutDownDialogState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShutDownKey {
    Up,
    Down,
    Enter,
    Escape,
    Tab,
    ShiftTab,
    Space,
}

/// Input events dispatched to `ShutDownDialogState::handle_event`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShutDownEvent {
    KeyDown(ShutDownKey),
    MouseMove { x: i32, y: i32 },
    MouseDown { x: i32, y: i32 },
    MouseUp { x: i32, y: i32 },
}

/// Outcome returned from `ShutDownDialogState::handle_event`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShutDownDialogOutcome {
    None,
    Redraw,
    Confirm(ShutDownAction),
    HelpRequested,
    Cancelled,
}

/// Computed client-space geometry for the Shut Down Windows dialog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShutDownDialogLayout {
    pub client_rect: Rect,
    pub banner_rect: Rect,
    pub icon_rect: Rect,
    pub prompt_rect: Rect,
    pub combo_rect: Rect,
    pub combo_arrow_rect: Rect,
    pub dropdown_rect: Option<Rect>,
    pub description_rect: Rect,
    pub footer_rect: Rect,
    pub ok_btn_rect: Rect,
    pub cancel_btn_rect: Rect,
    pub help_btn_rect: Rect,
}

/// Complete state machine for the Windows Shut Down dialog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShutDownDialogState {
    pub edition: WindowsEdition,
    pub era: DialogEra,
    pub title: String,
    pub available_actions: Vec<ShutDownAction>,
    pub selected_index: usize,
    pub dropdown_open: bool,
    pub hovered_dropdown_index: Option<usize>,
    pub focused_control: ShutDownControlId,
    pub hovered_control: Option<ShutDownControlId>,
    pub pressed_control: Option<ShutDownControlId>,
    pub result: Option<u16>,
}

impl ShutDownDialogState {
    pub fn new(edition: WindowsEdition) -> Self {
        let era = edition.era();
        let available_actions = match edition {
            WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe => vec![
                ShutDownAction::ShutDown,
                ShutDownAction::Restart,
                ShutDownAction::Sleep,
                ShutDownAction::SignOut,
            ],
            WindowsEdition::WinNt4 | WindowsEdition::Win2000 => vec![
                ShutDownAction::SignOut,
                ShutDownAction::ShutDown,
                ShutDownAction::Restart,
                ShutDownAction::Sleep,
            ],
            _ => vec![
                ShutDownAction::SwitchUser,
                ShutDownAction::SignOut,
                ShutDownAction::Sleep,
                ShutDownAction::ShutDown,
                ShutDownAction::Restart,
            ],
        };
        let selected_index = available_actions
            .iter()
            .position(|&a| a == ShutDownAction::ShutDown)
            .unwrap_or(0);

        Self {
            edition,
            era,
            title: "Shut Down Windows".to_string(),
            available_actions,
            selected_index,
            dropdown_open: false,
            hovered_dropdown_index: None,
            focused_control: ShutDownControlId::ActionCombo,
            hovered_control: None,
            pressed_control: None,
            result: None,
        }
    }

    pub fn for_era(era: DialogEra) -> Self {
        let edition = match era {
            DialogEra::Classic => WindowsEdition::Win2000,
            DialogEra::Xp => WindowsEdition::WinXp,
            DialogEra::Win7 => WindowsEdition::Win7,
            DialogEra::Win10 => WindowsEdition::Win10,
            DialogEra::Win11 => WindowsEdition::Win11,
        };
        Self::new(edition)
    }

    pub fn selected_action(&self) -> ShutDownAction {
        self.available_actions
            .get(self.selected_index)
            .copied()
            .unwrap_or(ShutDownAction::ShutDown)
    }

    pub fn select_action(&mut self, action: ShutDownAction) {
        if let Some(idx) = self.available_actions.iter().position(|&a| a == action) {
            self.selected_index = idx;
        }
    }

    fn tab_order() -> &'static [ShutDownControlId] {
        &[
            ShutDownControlId::ActionCombo,
            ShutDownControlId::OkButton,
            ShutDownControlId::CancelButton,
            ShutDownControlId::HelpButton,
        ]
    }

    fn hit_test_control(layout: &ShutDownDialogLayout, x: i32, y: i32) -> Option<ShutDownControlId> {
        if layout.combo_rect.contains_point(x, y) {
            Some(ShutDownControlId::ActionCombo)
        } else if layout.ok_btn_rect.contains_point(x, y) {
            Some(ShutDownControlId::OkButton)
        } else if layout.cancel_btn_rect.contains_point(x, y) {
            Some(ShutDownControlId::CancelButton)
        } else if layout.help_btn_rect.contains_point(x, y) {
            Some(ShutDownControlId::HelpButton)
        } else {
            None
        }
    }

    fn hit_test_dropdown(&self, layout: &ShutDownDialogLayout, x: i32, y: i32) -> Option<usize> {
        let dr = layout.dropdown_rect?;
        if !dr.contains_point(x, y) {
            return None;
        }
        let idx = ((y - dr.y - 2) / 18).max(0) as usize;
        if idx < self.available_actions.len() {
            Some(idx)
        } else {
            None
        }
    }

    pub fn handle_event(
        &mut self,
        event: ShutDownEvent,
        width: u32,
        height: u32,
    ) -> ShutDownDialogOutcome {
        let layout = compute_shutdown_dialog_layout(width, height, self);
        match event {
            ShutDownEvent::KeyDown(key) => match key {
                ShutDownKey::Escape => {
                    if self.dropdown_open {
                        self.dropdown_open = false;
                        ShutDownDialogOutcome::Redraw
                    } else {
                        self.result = Some(IDCANCEL);
                        ShutDownDialogOutcome::Cancelled
                    }
                }
                ShutDownKey::Up => {
                    if self.selected_index > 0 {
                        self.selected_index -= 1;
                        ShutDownDialogOutcome::Redraw
                    } else {
                        ShutDownDialogOutcome::None
                    }
                }
                ShutDownKey::Down => {
                    if self.selected_index + 1 < self.available_actions.len() {
                        self.selected_index += 1;
                        ShutDownDialogOutcome::Redraw
                    } else {
                        ShutDownDialogOutcome::None
                    }
                }
                ShutDownKey::Tab => {
                    self.dropdown_open = false;
                    let order = Self::tab_order();
                    let pos = order
                        .iter()
                        .position(|&c| c == self.focused_control)
                        .unwrap_or(0);
                    self.focused_control = order[(pos + 1) % order.len()];
                    ShutDownDialogOutcome::Redraw
                }
                ShutDownKey::ShiftTab => {
                    self.dropdown_open = false;
                    let order = Self::tab_order();
                    let pos = order
                        .iter()
                        .position(|&c| c == self.focused_control)
                        .unwrap_or(0);
                    self.focused_control = order[(pos + order.len() - 1) % order.len()];
                    ShutDownDialogOutcome::Redraw
                }
                ShutDownKey::Space => match self.focused_control {
                    ShutDownControlId::ActionCombo => {
                        self.dropdown_open = !self.dropdown_open;
                        ShutDownDialogOutcome::Redraw
                    }
                    ShutDownControlId::OkButton => {
                        self.result = Some(IDOK);
                        ShutDownDialogOutcome::Confirm(self.selected_action())
                    }
                    ShutDownControlId::CancelButton => {
                        self.result = Some(IDCANCEL);
                        ShutDownDialogOutcome::Cancelled
                    }
                    ShutDownControlId::HelpButton => ShutDownDialogOutcome::HelpRequested,
                },
                ShutDownKey::Enter => {
                    if self.dropdown_open {
                        self.dropdown_open = false;
                        ShutDownDialogOutcome::Redraw
                    } else {
                        match self.focused_control {
                            ShutDownControlId::CancelButton => {
                                self.result = Some(IDCANCEL);
                                ShutDownDialogOutcome::Cancelled
                            }
                            ShutDownControlId::HelpButton => ShutDownDialogOutcome::HelpRequested,
                            ShutDownControlId::ActionCombo | ShutDownControlId::OkButton => {
                                self.result = Some(IDOK);
                                ShutDownDialogOutcome::Confirm(self.selected_action())
                            }
                        }
                    }
                }
            },
            ShutDownEvent::MouseMove { x, y } => {
                if self.dropdown_open {
                    let next_dd = self.hit_test_dropdown(&layout, x, y);
                    if next_dd != self.hovered_dropdown_index {
                        self.hovered_dropdown_index = next_dd;
                        return ShutDownDialogOutcome::Redraw;
                    }
                }
                let hit = Self::hit_test_control(&layout, x, y);
                if hit != self.hovered_control {
                    self.hovered_control = hit;
                    ShutDownDialogOutcome::Redraw
                } else {
                    ShutDownDialogOutcome::None
                }
            }
            ShutDownEvent::MouseDown { x, y } => {
                if self.dropdown_open {
                    if let Some(idx) = self.hit_test_dropdown(&layout, x, y) {
                        self.selected_index = idx;
                        self.dropdown_open = false;
                        return ShutDownDialogOutcome::Redraw;
                    }
                }
                if let Some(ctrl) = Self::hit_test_control(&layout, x, y) {
                    self.focused_control = ctrl;
                    if ctrl == ShutDownControlId::ActionCombo {
                        self.dropdown_open = !self.dropdown_open;
                    } else {
                        self.dropdown_open = false;
                        self.pressed_control = Some(ctrl);
                    }
                    self.hovered_control = Some(ctrl);
                    ShutDownDialogOutcome::Redraw
                } else {
                    self.dropdown_open = false;
                    self.pressed_control = None;
                    ShutDownDialogOutcome::Redraw
                }
            }
            ShutDownEvent::MouseUp { x, y } => {
                let pressed = self.pressed_control.take();
                let hit = Self::hit_test_control(&layout, x, y);
                if let Some(ctrl) = pressed {
                    if hit == Some(ctrl) {
                        match ctrl {
                            ShutDownControlId::OkButton => {
                                self.result = Some(IDOK);
                                return ShutDownDialogOutcome::Confirm(self.selected_action());
                            }
                            ShutDownControlId::CancelButton => {
                                self.result = Some(IDCANCEL);
                                return ShutDownDialogOutcome::Cancelled;
                            }
                            ShutDownControlId::HelpButton => {
                                return ShutDownDialogOutcome::HelpRequested;
                            }
                            ShutDownControlId::ActionCombo => {}
                        }
                    }
                    return ShutDownDialogOutcome::Redraw;
                }
                ShutDownDialogOutcome::None
            }
        }
    }
}

/// Computes client-space geometry for the Shut Down Windows dialog at 96 DPI.
pub fn compute_shutdown_dialog_layout(
    width: u32,
    height: u32,
    state: &ShutDownDialogState,
) -> ShutDownDialogLayout {
    compute_shutdown_dialog_layout_at_dpi(width, height, state, 96)
}

/// Computes client-space geometry for the Shut Down Windows dialog scaled to `dpi` (`96/120/144/192`).
pub fn compute_shutdown_dialog_layout_at_dpi(
    width: u32,
    height: u32,
    state: &ShutDownDialogState,
    dpi: u32,
) -> ShutDownDialogLayout {
    let s = |v: i32| scale_px_for_dpi(v, dpi);
    let w = width as i32;
    let h = height as i32;
    let banner_h = s(54);
    let (btn_w, btn_h) = dialog_button_size_for_dpi(dpi);
    let footer_h = s(42).max(btn_h + s(12));
    let footer_y = (h - footer_h).max(banner_h + s(60));

    let icon_rect = Rect::new(s(16), banner_h + s(14), s(32), s(32));
    let content_x = s(60);
    let content_w = (w - content_x - s(16)).max(s(120));
    let prompt_rect = Rect::new(content_x, banner_h + s(14), content_w, s(16));
    let combo_h = btn_h;
    let combo_rect = Rect::new(content_x, banner_h + s(34), content_w, combo_h);
    let arrow_w = s(17);
    let combo_arrow_rect = Rect::new(
        combo_rect.right() - arrow_w - 1,
        combo_rect.y + 1,
        arrow_w,
        (combo_h - 2).max(12),
    );

    let dropdown_rect = if state.dropdown_open {
        let dd_h = (state.available_actions.len() as i32) * s(18) + 4;
        Some(Rect::new(combo_rect.x, combo_rect.bottom(), combo_rect.w, dd_h))
    } else {
        None
    };

    let description_rect = Rect::new(
        content_x,
        combo_rect.bottom() + s(8),
        content_w,
        (footer_y - combo_rect.bottom() - s(14)).max(s(18)),
    );

    let gap = s(8);
    let help_x = w - s(14) - btn_w;
    let cancel_x = help_x - gap - btn_w;
    let ok_x = cancel_x - gap - btn_w;
    let btn_y = footer_y + (footer_h - btn_h) / 2;

    ShutDownDialogLayout {
        client_rect: Rect::new(0, 0, w, h),
        banner_rect: Rect::new(0, 0, w, banner_h),
        icon_rect,
        prompt_rect,
        combo_rect,
        combo_arrow_rect,
        dropdown_rect,
        description_rect,
        footer_rect: Rect::new(0, footer_y, w, h - footer_y),
        ok_btn_rect: Rect::new(ok_x, btn_y, btn_w, btn_h),
        cancel_btn_rect: Rect::new(cancel_x, btn_y, btn_w, btn_h),
        help_btn_rect: Rect::new(help_x, btn_y, btn_w, btn_h),
    }
}

fn edition_banner_label(edition: WindowsEdition) -> &'static str {
    match edition {
        WindowsEdition::Win95 => "Windows 95",
        WindowsEdition::Win98 => "Windows 98",
        WindowsEdition::WinMe => "Windows Me",
        WindowsEdition::WinNt4 => "Windows NT 4.0",
        WindowsEdition::Win2000 => "Windows 2000",
        WindowsEdition::WinXp => "Windows XP",
        WindowsEdition::Win7 => "Windows 7",
        WindowsEdition::Win81 => "Windows 8.1",
        WindowsEdition::Win10 => "Windows 10",
        WindowsEdition::Win11 => "Windows 11",
    }
}

fn draw_banner(canvas: &mut Canvas, rect: Rect, edition: WindowsEdition, era: DialogEra) {
    match era {
        DialogEra::Classic => {
            canvas.fill_hgradient(rect, Rgba::rgb(0x00, 0x00, 0x80), Rgba::rgb(0x10, 0x84, 0xD0));
        }
        DialogEra::Xp => {
            canvas.fill_vgradient(rect, Rgba::rgb(0x0A, 0x4E, 0xC6), Rgba::rgb(0x52, 0x87, 0xE6));
        }
        DialogEra::Win7 => {
            canvas.fill_vgradient(rect, Rgba::rgb(0xE8, 0xF3, 0xFC), Rgba::rgb(0xC2, 0xDE, 0xF5));
        }
        DialogEra::Win10 | DialogEra::Win11 => {
            canvas.fill_rect(rect, Rgba::WHITE);
        }
    }

    // 4-pane Windows logo emblem in banner.
    let lx = 20;
    let ly = rect.y + (rect.h - 24) / 2;
    let (c1, c2, c3, c4) = match era {
        DialogEra::Win10 | DialogEra::Win11 => {
            let blue = Rgba::rgb(0x00, 0x78, 0xD4);
            (blue, blue, blue, blue)
        }
        _ => (
            Rgba::rgb(0xF2, 0x50, 0x22),
            Rgba::rgb(0x7F, 0xBA, 0x00),
            Rgba::rgb(0x00, 0xA4, 0xEF),
            Rgba::rgb(0xFF, 0xB9, 0x00),
        ),
    };
    canvas.fill_rect(Rect::new(lx, ly, 10, 10), c1);
    canvas.fill_rect(Rect::new(lx + 12, ly, 10, 10), c2);
    canvas.fill_rect(Rect::new(lx, ly + 12, 10, 10), c3);
    canvas.fill_rect(Rect::new(lx + 12, ly + 12, 10, 10), c4);

    let title_color = match era {
        DialogEra::Classic | DialogEra::Xp => Rgba::WHITE,
        DialogEra::Win7 | DialogEra::Win10 | DialogEra::Win11 => Rgba::rgb(0x00, 0x5A, 0x9E),
    };
    canvas.draw_text_for_era(
        lx + 32,
        rect.y + (rect.h - 14) / 2,
        edition_banner_label(edition),
        title_color,
        era,
        true,
    );
    canvas.draw_hline(0, rect.bottom() - 1, rect.w, Rgba::rgb(0xC8, 0xC8, 0xC8));
}

fn draw_power_icon_32x32(canvas: &mut Canvas, rect: Rect, era: DialogEra) {
    let cx = rect.x as f32 + 16.0;
    let cy = rect.y as f32 + 16.0;
    let (bg_top, bg_bot) = match era {
        DialogEra::Classic => (Rgba::rgb(0xC0, 0x39, 0x2B), Rgba::rgb(0x80, 0x10, 0x10)),
        DialogEra::Xp => (Rgba::rgb(0xE8, 0x5A, 0x3C), Rgba::rgb(0xB8, 0x25, 0x15)),
        _ => (Rgba::rgb(0x00, 0x78, 0xD4), Rgba::rgb(0x00, 0x54, 0x99)),
    };
    canvas.draw_circle_gradient_aa(cx, cy, 14.0, bg_top, bg_bot);
    canvas.stroke_circle_aa(cx, cy, 7.2, 2.0, Rgba::WHITE);
    // Break top of circle and draw vertical power stem.
    canvas.fill_rect(Rect::new(rect.x + 13, rect.y + 6, 6, 6), bg_top);
    canvas.draw_thick_line_aa(cx, cy - 9.0, cx, cy - 1.5, 2.2, Rgba::WHITE);
}

fn button_visual(
    ctrl: ShutDownControlId,
    hovered: Option<ShutDownControlId>,
    pressed: Option<ShutDownControlId>,
) -> PushButtonVisualState {
    if pressed == Some(ctrl) {
        PushButtonVisualState::Pressed
    } else if hovered == Some(ctrl) {
        PushButtonVisualState::Hover
    } else {
        PushButtonVisualState::Normal
    }
}

/// Renders the Windows Shut Down dialog into an RGBA32 buffer.
pub fn render_shutdown_dialog_rgba32(
    state: &ShutDownDialogState,
    width: u32,
    height: u32,
) -> Vec<u8> {
    let theme = DialogTheme::for_era(state.era);
    let layout = compute_shutdown_dialog_layout(width, height, state);
    let mut canvas = Canvas::new(width, height, theme.dialog_bg);

    draw_banner(&mut canvas, layout.banner_rect, state.edition, state.era);
    draw_power_icon_32x32(&mut canvas, layout.icon_rect, state.era);

    canvas.draw_text_for_era(
        layout.prompt_rect.x,
        layout.prompt_rect.y,
        "What do you want the computer to do?",
        theme.text_primary,
        state.era,
        false,
    );

    // Combobox control.
    let combo_focused = state.focused_control == ShutDownControlId::ActionCombo;
    let radius = if state.era == DialogEra::Win11 { 4 } else { 0 };
    if radius > 0 {
        canvas.fill_rounded_rect(layout.combo_rect, radius, theme.edit_bg);
        canvas.stroke_rounded_rect(
            layout.combo_rect,
            radius,
            if combo_focused {
                theme.edit_focus_border
            } else {
                theme.edit_border
            },
        );
    } else {
        canvas.fill_rect(layout.combo_rect, theme.edit_bg);
        if state.era == DialogEra::Classic {
            canvas.draw_bevel_sunken(
                layout.combo_rect,
                theme.bevel_light,
                theme.bevel_shadow,
                theme.bevel_dark,
            );
        } else {
            canvas.stroke_rect(
                layout.combo_rect,
                if combo_focused {
                    theme.edit_focus_border
                } else {
                    theme.edit_border
                },
            );
        }
    }

    let action = state.selected_action();
    let combo_text_rect = Rect::new(
        layout.combo_rect.x + 6,
        layout.combo_rect.y + 4,
        (layout.combo_rect.w - 24).max(16),
        layout.combo_rect.h - 6,
    );
    canvas.draw_text_clipped_for_era(
        combo_text_rect,
        action.label_for_era(state.era),
        theme.text_primary,
        state.era,
        false,
    );

    if combo_focused && !state.dropdown_open {
        let focus_r = Rect::new(
            layout.combo_rect.x + 3,
            layout.combo_rect.y + 3,
            (layout.combo_rect.w - layout.combo_arrow_rect.w - 6).max(8),
            (layout.combo_rect.h - 6).max(6),
        );
        canvas.draw_dotted_rect(focus_r, theme.text_primary);
    }

    // Dropdown arrow button on right side of combobox.
    let ar = layout.combo_arrow_rect;
    if state.era == DialogEra::Classic {
        canvas.fill_rect(ar, theme.dialog_bg);
        canvas.draw_bevel_raised(ar, theme.bevel_light, theme.bevel_shadow, theme.bevel_dark);
    }
    let ax = ar.x as f32 + ar.w as f32 * 0.5;
    let ay = ar.y as f32 + ar.h as f32 * 0.5;
    canvas.draw_triangle_aa(
        (ax - 3.5, ay - 2.0),
        (ax + 3.5, ay - 2.0),
        (ax, ay + 2.5),
        theme.text_primary,
        theme.text_primary,
        theme.text_primary,
    );

    // Description text.
    canvas.draw_text_wrapped_for_era(
        layout.description_rect,
        action.description_for_era(state.era),
        theme.text_primary,
        state.era,
        14,
    );

    // Footer + buttons.
    canvas.fill_rect(layout.footer_rect, theme.footer_bg);
    canvas.draw_hline(0, layout.footer_rect.y, width as i32, theme.divider);

    canvas.draw_push_button_ex(
        layout.ok_btn_rect,
        "OK",
        state.era,
        button_visual(
            ShutDownControlId::OkButton,
            state.hovered_control,
            state.pressed_control,
        ),
        true,
        state.focused_control == ShutDownControlId::OkButton,
    );
    canvas.draw_push_button_ex(
        layout.cancel_btn_rect,
        "Cancel",
        state.era,
        button_visual(
            ShutDownControlId::CancelButton,
            state.hovered_control,
            state.pressed_control,
        ),
        false,
        state.focused_control == ShutDownControlId::CancelButton,
    );
    canvas.draw_push_button_ex(
        layout.help_btn_rect,
        "Help",
        state.era,
        button_visual(
            ShutDownControlId::HelpButton,
            state.hovered_control,
            state.pressed_control,
        ),
        false,
        state.focused_control == ShutDownControlId::HelpButton,
    );

    // Open dropdown overlay drawn on top of body and footer.
    if let Some(dr) = layout.dropdown_rect {
        canvas.fill_rect(dr, theme.edit_bg);
        canvas.stroke_rect(dr, theme.edit_border);
        for (idx, &act) in state.available_actions.iter().enumerate() {
            let row_rect = Rect::new(dr.x + 2, dr.y + 2 + (idx as i32) * 18, dr.w - 4, 18);
            let is_hl = state.hovered_dropdown_index == Some(idx)
                || (state.hovered_dropdown_index.is_none() && idx == state.selected_index);
            if is_hl {
                canvas.fill_rect(row_rect, theme.highlight_bg);
            }
            let fg = if is_hl {
                theme.highlight_text
            } else {
                theme.text_primary
            };
            canvas.draw_text_clipped_for_era(
                Rect::new(row_rect.x + 4, row_rect.y + 2, row_rect.w - 8, 14),
                act.label_for_era(state.era),
                fg,
                state.era,
                false,
            );
        }
    }

    canvas.into_pixels()
}
