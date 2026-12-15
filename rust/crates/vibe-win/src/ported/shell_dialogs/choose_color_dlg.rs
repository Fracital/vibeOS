#![forbid(unsafe_code)]

//! Win32 `comdlg32.dll!ChooseColorW` color picker common dialog.
//!
//! PORT-REF: comdlg32.dll:color.c:ChooseColorW

use super::{
    dialog_button_size_for_dpi, scale_px_for_dpi, Canvas, DialogEra, DialogTheme,
    PushButtonVisualState, Rect, Rgba, IDCANCEL, IDOK,
};

pub const CHOOSE_COLOR_DEFAULT_WIDTH: u32 = 452;
pub const CHOOSE_COLOR_DEFAULT_HEIGHT: u32 = 304;

/// Authentic 48-entry Win32 `comdlg32.dll` Basic Colors palette (6 rows x 8 columns).
pub const BASIC_COLORS_48: [Rgba; 48] = [
    // Row 0
    Rgba::rgb(0xFF, 0x80, 0x80),
    Rgba::rgb(0xFF, 0xFF, 0x80),
    Rgba::rgb(0x80, 0xFF, 0x80),
    Rgba::rgb(0x00, 0xFF, 0x80),
    Rgba::rgb(0x80, 0xFF, 0xFF),
    Rgba::rgb(0x00, 0x80, 0xFF),
    Rgba::rgb(0xFF, 0x80, 0xC0),
    Rgba::rgb(0xFF, 0x80, 0xFF),
    // Row 1
    Rgba::rgb(0xFF, 0x00, 0x00),
    Rgba::rgb(0xFF, 0xFF, 0x00),
    Rgba::rgb(0x80, 0xFF, 0x00),
    Rgba::rgb(0x00, 0xFF, 0x40),
    Rgba::rgb(0x00, 0xFF, 0xFF),
    Rgba::rgb(0x00, 0x80, 0xC0),
    Rgba::rgb(0x80, 0x80, 0xC0),
    Rgba::rgb(0xFF, 0x00, 0xFF),
    // Row 2
    Rgba::rgb(0x80, 0x40, 0x40),
    Rgba::rgb(0xFF, 0x80, 0x40),
    Rgba::rgb(0x00, 0xFF, 0x00),
    Rgba::rgb(0x00, 0x80, 0x80),
    Rgba::rgb(0x00, 0x40, 0x80),
    Rgba::rgb(0x80, 0x80, 0xFF),
    Rgba::rgb(0x80, 0x00, 0x40),
    Rgba::rgb(0xFF, 0x00, 0x80),
    // Row 3
    Rgba::rgb(0x80, 0x00, 0x00),
    Rgba::rgb(0xFF, 0x80, 0x00),
    Rgba::rgb(0x00, 0x80, 0x00),
    Rgba::rgb(0x00, 0x80, 0x40),
    Rgba::rgb(0x00, 0x00, 0xFF),
    Rgba::rgb(0x00, 0x00, 0xA0),
    Rgba::rgb(0x80, 0x00, 0x80),
    Rgba::rgb(0x80, 0x00, 0xFF),
    // Row 4
    Rgba::rgb(0x40, 0x00, 0x00),
    Rgba::rgb(0x80, 0x40, 0x00),
    Rgba::rgb(0x00, 0x40, 0x00),
    Rgba::rgb(0x00, 0x40, 0x40),
    Rgba::rgb(0x00, 0x00, 0x80),
    Rgba::rgb(0x00, 0x00, 0x40),
    Rgba::rgb(0x40, 0x00, 0x40),
    Rgba::rgb(0x40, 0x00, 0x80),
    // Row 5
    Rgba::rgb(0x00, 0x00, 0x00),
    Rgba::rgb(0x80, 0x80, 0x00),
    Rgba::rgb(0x80, 0x80, 0x40),
    Rgba::rgb(0x80, 0x80, 0x80),
    Rgba::rgb(0x40, 0x80, 0x80),
    Rgba::rgb(0xC0, 0xC0, 0xC0),
    Rgba::rgb(0x40, 0x00, 0x40),
    Rgba::rgb(0xFF, 0xFF, 0xFF),
];

/// Converts Win32 HSL (`h: 0..=239`, `s: 0..=240`, `l: 0..=240`) to sRGB `(r, g, b)`.
pub fn hsl_to_rgb(h: u8, s: u8, l: u8) -> (u8, u8, u8) {
    let hf = (h as f32 / 240.0).clamp(0.0, 1.0);
    let sf = (s as f32 / 240.0).clamp(0.0, 1.0);
    let lf = (l as f32 / 240.0).clamp(0.0, 1.0);

    if sf <= 0.0001 {
        let v = (lf * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
        return (v, v, v);
    }

    let q = if lf < 0.5 {
        lf * (1.0 + sf)
    } else {
        lf + sf - lf * sf
    };
    let p = 2.0 * lf - q;

    fn hue_to_rgb(p: f32, q: f32, mut t: f32) -> f32 {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    }

    let r = (hue_to_rgb(p, q, hf + 1.0 / 3.0) * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
    let g = (hue_to_rgb(p, q, hf) * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
    let b = (hue_to_rgb(p, q, hf - 1.0 / 3.0) * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
    (r, g, b)
}

/// Converts sRGB `(r, g, b)` to Win32 HSL (`h: 0..=239`, `s: 0..=240`, `l: 0..=240`).
pub fn rgb_to_hsl(r: u8, g: u8, b: u8) -> (u8, u8, u8) {
    let rf = r as f32 / 255.0;
    let gf = g as f32 / 255.0;
    let bf = b as f32 / 255.0;
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let l = (max + min) * 0.5;

    if (max - min).abs() < 1e-6 {
        return (160, 0, (l * 240.0 + 0.5).clamp(0.0, 240.0) as u8);
    }

    let d = max - min;
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let mut h = if (max - rf).abs() < 1e-6 {
        (gf - bf) / d + if gf < bf { 6.0 } else { 0.0 }
    } else if (max - gf).abs() < 1e-6 {
        (bf - rf) / d + 2.0
    } else {
        (rf - gf) / d + 4.0
    };
    h /= 6.0;

    let h_u8 = ((h * 240.0 + 0.5) as i32).rem_euclid(240) as u8;
    let s_u8 = (s * 240.0 + 0.5).clamp(0.0, 240.0) as u8;
    let l_u8 = (l * 240.0 + 0.5).clamp(0.0, 240.0) as u8;
    (h_u8, s_u8, l_u8)
}

/// Interactive controls inside the ChooseColor common dialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ChooseColorControlId {
    BasicSwatch(usize),
    CustomSwatch(usize),
    Spectrum,
    LuminanceBar,
    AddCustomButton,
    OkButton,
    CancelButton,
}

/// Keyboard inputs for `ChooseColorDialogState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChooseColorKey {
    Left,
    Right,
    Up,
    Down,
    Enter,
    Escape,
    Tab,
}

/// Input events for `ChooseColorDialogState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChooseColorEvent {
    KeyDown(ChooseColorKey),
    MouseMove { x: i32, y: i32 },
    MouseDown { x: i32, y: i32 },
    MouseUp { x: i32, y: i32 },
}

/// Outcome returned by `ChooseColorDialogState::handle_event`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChooseColorOutcome {
    None,
    Redraw,
    Selected(Rgba),
    Cancelled,
}

/// Computed client-space geometry for `ChooseColorW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChooseColorLayout {
    pub client_rect: Rect,
    pub basic_swatches: [Rect; 48],
    pub custom_swatches: [Rect; 16],
    pub spectrum_rect: Rect,
    pub lum_bar_rect: Rect,
    pub preview_rect: Rect,
    pub add_custom_btn_rect: Rect,
    pub ok_btn_rect: Rect,
    pub cancel_btn_rect: Rect,
}

/// Complete state machine for Win32 `comdlg32.dll!ChooseColorW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChooseColorDialogState {
    pub era: DialogEra,
    pub title: String,
    pub selected_color: Rgba,
    pub hue: u8,
    pub sat: u8,
    pub lum: u8,
    pub selected_basic_index: Option<usize>,
    pub selected_custom_index: usize,
    pub custom_colors: [Rgba; 16],
    pub focused_control: ChooseColorControlId,
    pub hovered_control: Option<ChooseColorControlId>,
    pub pressed_control: Option<ChooseColorControlId>,
    pub result: Option<u16>,
}

impl ChooseColorDialogState {
    pub fn new(era: DialogEra, initial_color: Rgba) -> Self {
        let (hue, sat, lum) = rgb_to_hsl(initial_color.r, initial_color.g, initial_color.b);
        let selected_basic_index = BASIC_COLORS_48
            .iter()
            .position(|c| c.r == initial_color.r && c.g == initial_color.g && c.b == initial_color.b);

        Self {
            era,
            title: "Color".to_string(),
            selected_color: Rgba::rgb(initial_color.r, initial_color.g, initial_color.b),
            hue,
            sat,
            lum,
            selected_basic_index,
            selected_custom_index: 0,
            custom_colors: [Rgba::WHITE; 16],
            focused_control: ChooseColorControlId::OkButton,
            hovered_control: None,
            pressed_control: None,
            result: None,
        }
    }

    pub fn set_rgb(&mut self, r: u8, g: u8, b: u8) {
        self.selected_color = Rgba::rgb(r, g, b);
        let (h, s, l) = rgb_to_hsl(r, g, b);
        self.hue = h;
        self.sat = s;
        self.lum = l;
        self.selected_basic_index = BASIC_COLORS_48
            .iter()
            .position(|c| c.r == r && c.g == g && c.b == b);
    }

    pub fn set_hsl(&mut self, h: u8, s: u8, l: u8) {
        self.hue = h.min(239);
        self.sat = s.min(240);
        self.lum = l.min(240);
        let (r, g, b) = hsl_to_rgb(self.hue, self.sat, self.lum);
        self.selected_color = Rgba::rgb(r, g, b);
        self.selected_basic_index = None;
    }

    pub fn add_current_to_custom(&mut self) {
        let idx = self.selected_custom_index.min(15);
        self.custom_colors[idx] = self.selected_color;
        self.selected_custom_index = (idx + 1) % 16;
    }

    fn hit_test(layout: &ChooseColorLayout, x: i32, y: i32) -> Option<ChooseColorControlId> {
        for (i, r) in layout.basic_swatches.iter().enumerate() {
            if r.contains_point(x, y) {
                return Some(ChooseColorControlId::BasicSwatch(i));
            }
        }
        for (i, r) in layout.custom_swatches.iter().enumerate() {
            if r.contains_point(x, y) {
                return Some(ChooseColorControlId::CustomSwatch(i));
            }
        }
        if layout.spectrum_rect.contains_point(x, y) {
            Some(ChooseColorControlId::Spectrum)
        } else if layout.lum_bar_rect.contains_point(x, y) {
            Some(ChooseColorControlId::LuminanceBar)
        } else if layout.add_custom_btn_rect.contains_point(x, y) {
            Some(ChooseColorControlId::AddCustomButton)
        } else if layout.ok_btn_rect.contains_point(x, y) {
            Some(ChooseColorControlId::OkButton)
        } else if layout.cancel_btn_rect.contains_point(x, y) {
            Some(ChooseColorControlId::CancelButton)
        } else {
            None
        }
    }

    fn apply_spectrum_point(&mut self, rect: Rect, x: i32, y: i32) {
        let tx = ((x - rect.x) as f32 / (rect.w - 1).max(1) as f32).clamp(0.0, 1.0);
        let ty = ((y - rect.y) as f32 / (rect.h - 1).max(1) as f32).clamp(0.0, 1.0);
        let h = (tx * 239.0 + 0.5) as u8;
        let s = ((1.0 - ty) * 240.0 + 0.5) as u8;
        self.set_hsl(h, s, self.lum);
    }

    fn apply_lum_point(&mut self, rect: Rect, y: i32) {
        let ty = ((y - rect.y) as f32 / (rect.h - 1).max(1) as f32).clamp(0.0, 1.0);
        let l = ((1.0 - ty) * 240.0 + 0.5) as u8;
        self.set_hsl(self.hue, self.sat, l);
    }

    pub fn handle_event(
        &mut self,
        event: ChooseColorEvent,
        width: u32,
        height: u32,
    ) -> ChooseColorOutcome {
        let layout = compute_choose_color_layout(width, height);
        match event {
            ChooseColorEvent::KeyDown(key) => match key {
                ChooseColorKey::Escape => {
                    self.result = Some(IDCANCEL);
                    ChooseColorOutcome::Cancelled
                }
                ChooseColorKey::Enter => {
                    if self.focused_control == ChooseColorControlId::CancelButton {
                        self.result = Some(IDCANCEL);
                        ChooseColorOutcome::Cancelled
                    } else {
                        self.result = Some(IDOK);
                        ChooseColorOutcome::Selected(self.selected_color)
                    }
                }
                ChooseColorKey::Left => {
                    let next = self.selected_basic_index.unwrap_or(0).saturating_sub(1);
                    let c = BASIC_COLORS_48[next];
                    self.set_rgb(c.r, c.g, c.b);
                    self.selected_basic_index = Some(next);
                    ChooseColorOutcome::Redraw
                }
                ChooseColorKey::Right => {
                    let next = (self.selected_basic_index.unwrap_or(0) + 1).min(47);
                    let c = BASIC_COLORS_48[next];
                    self.set_rgb(c.r, c.g, c.b);
                    self.selected_basic_index = Some(next);
                    ChooseColorOutcome::Redraw
                }
                ChooseColorKey::Up => {
                    let cur = self.selected_basic_index.unwrap_or(0);
                    let next = cur.saturating_sub(8);
                    let c = BASIC_COLORS_48[next];
                    self.set_rgb(c.r, c.g, c.b);
                    self.selected_basic_index = Some(next);
                    ChooseColorOutcome::Redraw
                }
                ChooseColorKey::Down => {
                    let cur = self.selected_basic_index.unwrap_or(0);
                    let next = (cur + 8).min(47);
                    let c = BASIC_COLORS_48[next];
                    self.set_rgb(c.r, c.g, c.b);
                    self.selected_basic_index = Some(next);
                    ChooseColorOutcome::Redraw
                }
                ChooseColorKey::Tab => {
                    self.focused_control = match self.focused_control {
                        ChooseColorControlId::OkButton => ChooseColorControlId::CancelButton,
                        ChooseColorControlId::CancelButton => ChooseColorControlId::AddCustomButton,
                        _ => ChooseColorControlId::OkButton,
                    };
                    ChooseColorOutcome::Redraw
                }
            },
            ChooseColorEvent::MouseMove { x, y } => {
                if self.pressed_control == Some(ChooseColorControlId::Spectrum) {
                    self.apply_spectrum_point(layout.spectrum_rect, x, y);
                    return ChooseColorOutcome::Redraw;
                }
                if self.pressed_control == Some(ChooseColorControlId::LuminanceBar) {
                    self.apply_lum_point(layout.lum_bar_rect, y);
                    return ChooseColorOutcome::Redraw;
                }
                let hit = Self::hit_test(&layout, x, y);
                if hit != self.hovered_control {
                    self.hovered_control = hit;
                    ChooseColorOutcome::Redraw
                } else {
                    ChooseColorOutcome::None
                }
            }
            ChooseColorEvent::MouseDown { x, y } => {
                let hit = Self::hit_test(&layout, x, y);
                if let Some(ctrl) = hit {
                    self.focused_control = ctrl;
                    self.pressed_control = Some(ctrl);
                    self.hovered_control = Some(ctrl);
                    match ctrl {
                        ChooseColorControlId::BasicSwatch(idx) => {
                            let c = BASIC_COLORS_48[idx];
                            self.set_rgb(c.r, c.g, c.b);
                            self.selected_basic_index = Some(idx);
                        }
                        ChooseColorControlId::CustomSwatch(idx) => {
                            self.selected_custom_index = idx;
                            let c = self.custom_colors[idx];
                            self.set_rgb(c.r, c.g, c.b);
                        }
                        ChooseColorControlId::Spectrum => {
                            self.apply_spectrum_point(layout.spectrum_rect, x, y);
                        }
                        ChooseColorControlId::LuminanceBar => {
                            self.apply_lum_point(layout.lum_bar_rect, y);
                        }
                        _ => {}
                    }
                    ChooseColorOutcome::Redraw
                } else {
                    self.pressed_control = None;
                    ChooseColorOutcome::None
                }
            }
            ChooseColorEvent::MouseUp { x, y } => {
                let pressed = self.pressed_control.take();
                let hit = Self::hit_test(&layout, x, y);
                if let Some(ctrl) = pressed {
                    if hit == Some(ctrl) {
                        match ctrl {
                            ChooseColorControlId::AddCustomButton => {
                                self.add_current_to_custom();
                                return ChooseColorOutcome::Redraw;
                            }
                            ChooseColorControlId::OkButton => {
                                self.result = Some(IDOK);
                                return ChooseColorOutcome::Selected(self.selected_color);
                            }
                            ChooseColorControlId::CancelButton => {
                                self.result = Some(IDCANCEL);
                                return ChooseColorOutcome::Cancelled;
                            }
                            _ => return ChooseColorOutcome::Redraw,
                        }
                    }
                    return ChooseColorOutcome::Redraw;
                }
                ChooseColorOutcome::None
            }
        }
    }
}

/// Computes client-space geometry for the Win32 ChooseColor dialog at 96 DPI.
pub fn compute_choose_color_layout(width: u32, height: u32) -> ChooseColorLayout {
    compute_choose_color_layout_at_dpi(width, height, 96)
}

/// Computes client-space geometry for the Win32 ChooseColor dialog scaled to `dpi` (`96/120/144/192`).
pub fn compute_choose_color_layout_at_dpi(
    width: u32,
    height: u32,
    dpi: u32,
) -> ChooseColorLayout {
    let s = |v: i32| scale_px_for_dpi(v, dpi);
    let w = width as i32;
    let h = height as i32;

    let pad = s(12);
    let mut basic_swatches = [Rect::ZERO; 48];
    let sw_w = s(21);
    let sw_h = s(17);
    let sw_gx = s(25);
    let sw_gy = s(21);
    let basic_y = s(28);
    for row in 0..6 {
        for col in 0..8 {
            basic_swatches[row * 8 + col] =
                Rect::new(pad + (col as i32) * sw_gx, basic_y + (row as i32) * sw_gy, sw_w, sw_h);
        }
    }

    let mut custom_swatches = [Rect::ZERO; 16];
    let custom_y = s(178);
    for row in 0..2 {
        for col in 0..8 {
            custom_swatches[row * 8 + col] =
                Rect::new(pad + (col as i32) * sw_gx, custom_y + (row as i32) * sw_gy, sw_w, sw_h);
        }
    }

    let right_x = s(224);
    let spectrum_w = (w - right_x - s(36)).clamp(s(120), s(184));
    let spectrum_h = s(168);
    let spectrum_rect = Rect::new(right_x, pad, spectrum_w, spectrum_h);
    let lum_bar_rect = Rect::new(spectrum_rect.right() + s(10), pad, s(14), spectrum_h);
    let preview_rect = Rect::new(right_x, s(192), s(62), s(42));

    let (btn_w, btn_h) = dialog_button_size_for_dpi(dpi);
    let btn_gap = s(8);
    let btn_y = (h - btn_h - s(11)).max(preview_rect.bottom() + s(12));
    let ok_btn_rect = Rect::new(pad, btn_y, btn_w, btn_h);
    let cancel_btn_rect = Rect::new(ok_btn_rect.right() + btn_gap, btn_y, btn_w, btn_h);
    let add_custom_btn_rect = Rect::new(right_x, btn_y, (w - right_x - pad).max(s(120)), btn_h);

    ChooseColorLayout {
        client_rect: Rect::new(0, 0, w, h),
        basic_swatches,
        custom_swatches,
        spectrum_rect,
        lum_bar_rect,
        preview_rect,
        add_custom_btn_rect,
        ok_btn_rect,
        cancel_btn_rect,
    }
}

fn button_visual(
    ctrl: ChooseColorControlId,
    hovered: Option<ChooseColorControlId>,
    pressed: Option<ChooseColorControlId>,
) -> PushButtonVisualState {
    if pressed == Some(ctrl) {
        PushButtonVisualState::Pressed
    } else if hovered == Some(ctrl) {
        PushButtonVisualState::Hover
    } else {
        PushButtonVisualState::Normal
    }
}

fn draw_swatch(
    canvas: &mut Canvas,
    rect: Rect,
    color: Rgba,
    selected: bool,
    focused: bool,
    era: DialogEra,
    theme: &DialogTheme,
) {
    canvas.fill_rect(rect, color);
    if era == DialogEra::Classic {
        canvas.draw_bevel_sunken(rect, theme.bevel_light, theme.bevel_shadow, theme.bevel_dark);
    } else {
        canvas.stroke_rect(rect, theme.edit_border);
    }
    if selected {
        let outer = Rect::new(rect.x - 2, rect.y - 2, rect.w + 4, rect.h + 4);
        canvas.stroke_rect(outer, theme.text_primary);
    }
    if focused {
        let focus_r = Rect::new(rect.x - 2, rect.y - 2, rect.w + 4, rect.h + 4);
        canvas.draw_dotted_rect(focus_r, theme.text_primary);
    }
}

/// Renders the Win32 ChooseColor common dialog into an RGBA32 buffer.
pub fn render_choose_color_dialog_rgba32(
    state: &ChooseColorDialogState,
    width: u32,
    height: u32,
) -> Vec<u8> {
    let theme = DialogTheme::for_era(state.era);
    let layout = compute_choose_color_layout(width, height);
    let mut canvas = Canvas::new(width, height, theme.dialog_bg);

    // Basic colors grid.
    canvas.draw_text_for_era(12, 10, "Basic colors:", theme.text_primary, state.era, false);
    for (i, &rect) in layout.basic_swatches.iter().enumerate() {
        draw_swatch(
            &mut canvas,
            rect,
            BASIC_COLORS_48[i],
            state.selected_basic_index == Some(i),
            state.focused_control == ChooseColorControlId::BasicSwatch(i),
            state.era,
            &theme,
        );
    }

    // Custom colors grid.
    canvas.draw_text_for_era(12, 160, "Custom colors:", theme.text_primary, state.era, false);
    for (i, &rect) in layout.custom_swatches.iter().enumerate() {
        draw_swatch(
            &mut canvas,
            rect,
            state.custom_colors[i],
            state.selected_basic_index.is_none() && state.selected_custom_index == i,
            state.focused_control == ChooseColorControlId::CustomSwatch(i),
            state.era,
            &theme,
        );
    }

    // Hue x Saturation rainbow spectrum box.
    let sr = layout.spectrum_rect;
    for py in 0..sr.h {
        let sat = (((sr.h - 1 - py) as f32 / (sr.h - 1).max(1) as f32) * 240.0 + 0.5) as u8;
        for px in 0..sr.w {
            let hue = ((px as f32 / (sr.w - 1).max(1) as f32) * 239.0 + 0.5) as u8;
            let (r, g, b) = hsl_to_rgb(hue, sat, 120);
            canvas.set_pixel(sr.x + px, sr.y + py, Rgba::rgb(r, g, b));
        }
    }
    canvas.stroke_rect(sr, theme.edit_border);

    // Crosshair reticle on spectrum.
    let cx = sr.x + ((state.hue as i32) * (sr.w - 1) / 239).clamp(0, sr.w - 1);
    let cy = sr.y + (((240 - state.sat as i32) * (sr.h - 1)) / 240).clamp(0, sr.h - 1);
    canvas.draw_hline(cx - 5, cy, 3, Rgba::BLACK);
    canvas.draw_hline(cx + 3, cy, 3, Rgba::BLACK);
    canvas.draw_vline(cx, cy - 5, 3, Rgba::BLACK);
    canvas.draw_vline(cx, cy + 3, 3, Rgba::BLACK);

    // Vertical luminance gradient bar.
    let lr = layout.lum_bar_rect;
    for py in 0..lr.h {
        let lum = (((lr.h - 1 - py) as f32 / (lr.h - 1).max(1) as f32) * 240.0 + 0.5) as u8;
        let (r, g, b) = hsl_to_rgb(state.hue, state.sat, lum);
        canvas.draw_hline(lr.x, lr.y + py, lr.w, Rgba::rgb(r, g, b));
    }
    canvas.stroke_rect(lr, theme.edit_border);

    // Luminance pointer triangle.
    let ly = lr.y as f32 + ((240 - state.lum as i32) as f32 / 240.0) * (lr.h - 1) as f32;
    let lx = lr.right() as f32 + 2.0;
    canvas.draw_triangle_aa(
        (lx, ly),
        (lx + 6.0, ly - 4.0),
        (lx + 6.0, ly + 4.0),
        theme.text_primary,
        theme.text_primary,
        theme.text_primary,
    );

    // Color | Solid preview swatch + label.
    canvas.fill_rect(layout.preview_rect, state.selected_color);
    canvas.stroke_rect(layout.preview_rect, theme.edit_border);
    canvas.draw_text_for_era(
        layout.preview_rect.x + 2,
        layout.preview_rect.bottom() + 4,
        "Color|Solid",
        theme.text_primary,
        state.era,
        false,
    );

    // Numeric HSL / RGB readouts.
    let info_x = layout.preview_rect.right() + 10;
    let rgb = state.selected_color;
    let rows = [
        ("Hue:", state.hue, "Red:", rgb.r),
        ("Sat:", state.sat, "Green:", rgb.g),
        ("Lum:", state.lum, "Blue:", rgb.b),
    ];
    for (idx, (l1, v1, l2, v2)) in rows.iter().enumerate() {
        let ry = layout.preview_rect.y + (idx as i32) * 18;
        let line = format!("{l1} {v1:3}  {l2} {v2:3}");
        canvas.draw_text_for_era(info_x, ry, &line, theme.text_primary, state.era, false);
    }

    // Buttons.
    canvas.draw_push_button_ex(
        layout.ok_btn_rect,
        "OK",
        state.era,
        button_visual(
            ChooseColorControlId::OkButton,
            state.hovered_control,
            state.pressed_control,
        ),
        true,
        state.focused_control == ChooseColorControlId::OkButton,
    );
    canvas.draw_push_button_ex(
        layout.cancel_btn_rect,
        "Cancel",
        state.era,
        button_visual(
            ChooseColorControlId::CancelButton,
            state.hovered_control,
            state.pressed_control,
        ),
        false,
        state.focused_control == ChooseColorControlId::CancelButton,
    );
    canvas.draw_push_button_ex(
        layout.add_custom_btn_rect,
        "Add to Custom Colors",
        state.era,
        button_visual(
            ChooseColorControlId::AddCustomButton,
            state.hovered_control,
            state.pressed_control,
        ),
        false,
        state.focused_control == ChooseColorControlId::AddCustomButton,
    );

    canvas.into_pixels()
}
