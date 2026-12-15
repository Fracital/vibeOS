#![forbid(unsafe_code)]

//! Interactive dialog layout, coordinate hit-testing, exact centered text
//! placement, and software RGBA32 renderer for ported Windows Calculator
//! (Standard, Scientific, and Programmer views).

use crate::ported::edition_app_variants::{
    calc_variants::{draw_history_icon_aa, draw_trash_icon_aa},
    Rect as VariantRect,
};
use crate::ported::text_render::{
    draw_text_rgba32, has_host_text_renderer, measure_text_px, TextStyle,
};

use super::engine::{AngleMode, CalcView, WordWidth};
use super::rc::*;
use super::wndproc::CalcWindow;

/// Classic Win32 96-DPI MS Shell Dlg (8pt) horizontal DLU base unit.
pub const DLU_BASE_X: i32 = 6;
/// Classic Win32 96-DPI MS Shell Dlg (8pt) vertical DLU base unit.
pub const DLU_BASE_Y: i32 = 13;

/// Integer rectangle in client pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalcRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl CalcRect {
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

    pub const fn center(self) -> (i32, i32) {
        (self.x + self.w / 2, self.y + self.h / 2)
    }
}

/// Horizontal text alignment inside a control's inner content rect.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

/// Exact computed pixel placement of a text label inside a clipping box.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextPlacement {
    pub x: i32,
    pub y: i32,
    pub text_w: i32,
    pub text_h: i32,
    pub clip_left: i32,
    pub clip_right: i32,
    pub clip_top: i32,
    pub clip_bottom: i32,
}

impl TextPlacement {
    /// Returns true if the text bounding box extends outside its clipping box.
    pub const fn is_clipped(self) -> bool {
        self.x < self.clip_left
            || self.x + self.text_w > self.clip_right
            || self.y < self.clip_top
            || self.y + self.text_h > self.clip_bottom
    }

    /// Returns the horizontal centering error in pixels (0 or 1 means exact
    /// pixel centering within integer rounding).
    pub const fn horizontal_center_error_px(self) -> i32 {
        let text_center_2x = 2 * self.x + self.text_w;
        let box_center_2x = self.clip_left + self.clip_right;
        (text_center_2x - box_center_2x).abs() / 2
    }

    /// Returns the vertical centering error in pixels (0 or 1 means exact
    /// pixel centering within integer rounding).
    pub const fn vertical_center_error_px(self) -> i32 {
        let text_center_2x = 2 * self.y + self.text_h;
        let box_center_2x = self.clip_top + self.clip_bottom;
        (text_center_2x - box_center_2x).abs() / 2
    }
}

/// Returns the rendered glyph height in pixels for `style` using the shared
/// `text_render` typography metrics.
pub fn text_height_px(style: TextStyle) -> i32 {
    if has_host_text_renderer() {
        (style.size_px.round() as i32).max(9)
    } else {
        let s = if style.size_px <= 14.0 {
            1
        } else if style.size_px <= 22.0 {
            2
        } else {
            ((style.size_px / 9.0).round() as i32).max(1)
        };
        7 * s
    }
}

/// Steps down `base_style.size_px` when `text` would overflow `max_w` under the
/// active text renderer so button labels remain centered and unclipped.
pub fn fit_button_style(text: &str, base_style: TextStyle, max_w: i32) -> TextStyle {
    if max_w <= 0 || text.is_empty() {
        return base_style;
    }
    let mut style = base_style;
    while style.size_px > 8.0 && measure_text_px(text, style) > max_w {
        style.size_px = (style.size_px - 0.5).max(8.0);
    }
    style
}

/// Computes exact horizontally and vertically aligned pixel coordinates for
/// `text` inside `inner_rect`, clamping so text stays within the content box.
pub fn compute_text_placement(
    inner_rect: CalcRect,
    text: &str,
    style: TextStyle,
    align: TextAlign,
    pressed_offset: i32,
) -> TextPlacement {
    let text_w = measure_text_px(text, style);
    let text_h = text_height_px(style);
    let clip_left = inner_rect.x;
    let clip_right = inner_rect.right();
    let clip_top = inner_rect.y;
    let clip_bottom = inner_rect.bottom();

    let base_x = match align {
        TextAlign::Left => clip_left,
        TextAlign::Center => clip_left + ((inner_rect.w - text_w) / 2).max(0),
        TextAlign::Right => (clip_right - text_w).max(clip_left),
    };
    let base_y = clip_top + ((inner_rect.h - text_h) / 2).max(0);

    let x = if pressed_offset > 0 && base_x + pressed_offset + text_w <= clip_right {
        base_x + pressed_offset
    } else {
        base_x
    };
    let y = if pressed_offset > 0 && base_y + pressed_offset + text_h <= clip_bottom {
        base_y + pressed_offset
    } else {
        base_y
    };

    TextPlacement {
        x,
        y,
        text_w,
        text_h,
        clip_left,
        clip_right,
        clip_top,
        clip_bottom,
    }
}

/// Laid-out calculator dialog control with pixel geometry and text placement.
#[derive(Debug, Clone, PartialEq)]
pub struct LaidOutControl {
    pub id: u16,
    pub kind: ControlKind,
    pub rect: CalcRect,
    pub label: String,
    pub visible: bool,
    pub enabled: bool,
    pub checked: bool,
    pub pressed: bool,
    pub hovered: bool,
    pub text_color: [u8; 4],
    pub style: TextStyle,
    pub text_placement: Option<TextPlacement>,
}

/// One interactive bit cell in the Programmer mode 64-bit binary panel.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BitCell {
    pub bit_index: u32,
    pub rect: CalcRect,
    pub is_one: bool,
    pub enabled: bool,
    pub pressed: bool,
    pub text_placement: TextPlacement,
}

/// Complete resolved pixel layout of a `CalcWindow` for a target viewport.
#[derive(Debug, Clone)]
pub struct CalcLayout {
    pub viewport_w: i32,
    pub viewport_h: i32,
    pub controls: Vec<LaidOutControl>,
    pub bit_panel_rect: Option<CalcRect>,
    pub bit_cells: Vec<BitCell>,
    pub history_btn_rect: CalcRect,
    pub history_panel_rect: Option<CalcRect>,
    pub history_entry_rects: Vec<(usize, CalcRect)>,
    pub history_clear_rect: Option<CalcRect>,
}

/// Converts a Win32 `COLORREF` (`0x00BBGGRR`) into straight RGBA `[R, G, B, 255]`.
pub const fn colorref_to_rgba(colorref: u32) -> [u8; 4] {
    let r = (colorref & 0xFF) as u8;
    let g = ((colorref >> 8) & 0xFF) as u8;
    let b = ((colorref >> 16) & 0xFF) as u8;
    [r, g, b, 255]
}

/// Returns the native 96-DPI pixel dimensions `(width, height)` for a calculator view.
pub fn native_pixel_size(view: CalcView) -> (i32, i32) {
    let dlg = match view {
        CalcView::Standard => &DIALOG_STANDARD,
        CalcView::Scientific => &DIALOG_SCIENTIFIC,
        CalcView::Programmer => &DIALOG_PROGRAMMER,
    };
    let w = ((dlg.width as i32) * DLU_BASE_X + 2) / 4;
    let h = ((dlg.height as i32) * DLU_BASE_Y + 4) / 8;
    (w, h)
}

fn map_dlu_rect(ctrl: &ControlTemplate, scale_x: f32, scale_y: f32) -> CalcRect {
    let left = ((ctrl.x as f32) * scale_x).round() as i32;
    let top = ((ctrl.y as f32) * scale_y).round() as i32;
    let right = (((ctrl.x + ctrl.w) as f32) * scale_x).round() as i32;
    let bottom = (((ctrl.y + ctrl.h) as f32) * scale_y).round() as i32;
    CalcRect::new(left, top, (right - left).max(1), (bottom - top).max(1))
}

fn is_control_visible(win: &CalcWindow, ctrl: &ControlTemplate) -> bool {
    if ctrl.id == IDC_SIZERCONTROL {
        return false;
    }
    match win.engine.n_calc {
        CalcView::Standard => true,
        CalcView::Scientific => {
            if (IDC_DEG..=IDC_GRAD).contains(&ctrl.id) {
                win.engine.n_radix == 10
            } else if (IDC_QWORD..=IDC_BYTE).contains(&ctrl.id) {
                win.engine.n_radix != 10
            } else {
                true
            }
        }
        CalcView::Programmer => !(IDC_DEG..=IDC_GRAD).contains(&ctrl.id),
    }
}

fn is_control_checked(win: &CalcWindow, id: u16) -> bool {
    match id {
        IDC_INV => win.engine.b_inv,
        IDC_HYP => win.engine.b_hyp,
        IDC_HEX => win.engine.n_radix == 16,
        IDC_DEC => win.engine.n_radix == 10,
        IDC_OCT => win.engine.n_radix == 8,
        IDC_BIN => win.engine.n_radix == 2,
        IDC_DEG => win.engine.n_dec_mode == AngleMode::Degrees,
        IDC_RAD => win.engine.n_dec_mode == AngleMode::Radians,
        IDC_GRAD => win.engine.n_dec_mode == AngleMode::Grads,
        IDC_QWORD => win.engine.n_hex_mode == WordWidth::Qword,
        IDC_DWORD => win.engine.n_hex_mode == WordWidth::Dword,
        IDC_WORD => win.engine.n_hex_mode == WordWidth::Word,
        IDC_BYTE => win.engine.n_hex_mode == WordWidth::Byte,
        _ => false,
    }
}

fn is_interactive_kind(kind: ControlKind) -> bool {
    matches!(
        kind,
        ControlKind::Button | ControlKind::CheckBox | ControlKind::RadioButton
    )
}

impl CalcLayout {
    /// Computes the exact pixel layout and text placements for `win` at `(width, height)`.
    pub fn compute(win: &CalcWindow, width: i32, height: i32) -> Self {
        let (nat_w, nat_h) = native_pixel_size(win.engine.n_calc);
        let vw = if width > 0 { width } else { nat_w };
        let vh = if height > 0 { height } else { nat_h };

        let dlg = win.active_dialog();
        let scale_x = vw as f32 / (dlg.width.max(1) as f32);
        let scale_y = vh as f32 / (dlg.height.max(1) as f32);

        let is_std = win.engine.n_calc == CalcView::Standard;
        let btn_style = TextStyle::regular(11.0);
        let disp_style = TextStyle::regular(12.0);
        let disabled_rgba = [128, 128, 128, 255];

        let mut controls = Vec::with_capacity(dlg.controls.len());
        for ctrl in dlg.controls {
            let visible = is_control_visible(win, ctrl);
            let rect = map_dlu_rect(ctrl, scale_x, scale_y);
            let enabled = if is_interactive_kind(ctrl.kind) {
                win.engine.is_button_enabled(ctrl.id)
            } else {
                true
            };
            let checked = is_control_checked(win, ctrl.id);
            let pressed = visible && enabled && win.pressed_control == Some(ctrl.id);
            let hovered = visible && enabled && win.hovered_control == Some(ctrl.id);

            let label = match ctrl.id {
                IDC_DISPLAY => win.engine.display_trimmed().to_string(),
                IDC_MEMTEXT => win.engine.mem_text.trim().to_string(),
                IDC_PARTEXT => win.engine.par_text.clone(),
                _ => ctrl.text.to_string(),
            };

            let text_color = if !enabled {
                disabled_rgba
            } else if ctrl.kind == ControlKind::Button && is_valid_id(ctrl.id) {
                colorref_to_rgba(get_key_color(ctrl.id, is_std, win.high_contrast))
            } else {
                [0, 0, 0, 255]
            };

            let style = if ctrl.id == IDC_DISPLAY {
                disp_style
            } else if ctrl.kind == ControlKind::Button {
                let inner_w = rect.inset(2, 2).w;
                fit_button_style(&label, btn_style, inner_w)
            } else {
                btn_style
            };

            let text_placement = if !visible || label.is_empty() {
                None
            } else {
                match ctrl.kind {
                    ControlKind::Button => {
                        let inner = rect.inset(2, 2);
                        let offset = if pressed { 1 } else { 0 };
                        Some(compute_text_placement(
                            inner,
                            &label,
                            style,
                            TextAlign::Center,
                            offset,
                        ))
                    }
                    ControlKind::Edit => {
                        let inner = rect.inset(4, 2);
                        Some(compute_text_placement(
                            inner,
                            &label,
                            style,
                            TextAlign::Right,
                            0,
                        ))
                    }
                    ControlKind::CText => {
                        let inner = rect.inset(2, 2);
                        Some(compute_text_placement(
                            inner,
                            &label,
                            style,
                            TextAlign::Center,
                            0,
                        ))
                    }
                    ControlKind::CheckBox | ControlKind::RadioButton => {
                        // 12px indicator box/circle + 3px gap on left.
                        let indicator_pad = 15.min(rect.w / 3);
                        let inner = CalcRect::new(
                            rect.x + indicator_pad,
                            rect.y,
                            (rect.w - indicator_pad).max(0),
                            rect.h,
                        );
                        Some(compute_text_placement(
                            inner,
                            &label,
                            style,
                            TextAlign::Left,
                            0,
                        ))
                    }
                    ControlKind::GroupBox | ControlKind::LText => None,
                }
            };

            controls.push(LaidOutControl {
                id: ctrl.id,
                kind: ctrl.kind,
                rect,
                label,
                visible,
                enabled,
                checked,
                pressed,
                hovered,
                text_color,
                style,
                text_placement,
            });
        }

        let (bit_panel_rect, bit_cells) = if win.engine.n_calc == CalcView::Programmer {
            let panel = CalcRect::new(
                (5.0 * scale_x).round() as i32,
                (19.0 * scale_y).round() as i32,
                (306.0 * scale_x).round() as i32,
                (31.0 * scale_y).round() as i32,
            );
            let cells = compute_programmer_bit_cells(win, panel);
            (Some(panel), cells)
        } else {
            (None, Vec::new())
        };

        let disp_rect = controls
            .iter()
            .find(|c| c.visible && c.id == IDC_DISPLAY)
            .map(|c| c.rect)
            .unwrap_or_else(|| CalcRect::new(6, 4, (vw - 12).max(40), 22));
        let hb_size = (disp_rect.h - 2).clamp(14, 22);
        let history_btn_rect = CalcRect::new(
            disp_rect.x + 2,
            disp_rect.y + ((disp_rect.h - hb_size) / 2).max(0),
            hb_size,
            hb_size,
        );

        let (history_panel_rect, history_entry_rects, history_clear_rect) = if win.history_open {
            let top = disp_rect.bottom() + 2;
            let panel = CalcRect::new(4, top, (vw - 8).max(40), (vh - top - 4).max(48));
            let header_h = 20;
            let footer_h = 26;
            let row_h = 30;
            let mut entries = Vec::new();
            let mut y = panel.y + header_h + 2;
            let list_bottom = panel.bottom() - footer_h - 2;
            for idx in 0..win.history.entries().len().min(20) {
                if y + row_h > list_bottom {
                    break;
                }
                entries.push((idx, CalcRect::new(panel.x + 4, y, (panel.w - 8).max(20), row_h)));
                y += row_h + 2;
            }
            let clear_rect = if !win.history.entries().is_empty() {
                Some(CalcRect::new(
                    panel.right() - 28,
                    panel.bottom() - footer_h + 2,
                    24,
                    22,
                ))
            } else {
                None
            };
            (Some(panel), entries, clear_rect)
        } else {
            (None, Vec::new(), None)
        };

        Self {
            viewport_w: vw,
            viewport_h: vh,
            controls,
            bit_panel_rect,
            bit_cells,
            history_btn_rect,
            history_panel_rect,
            history_entry_rects,
            history_clear_rect,
        }
    }

    /// Look up the first visible laid-out control with the given `id`.
    pub fn control_by_id(&self, id: u16) -> Option<&LaidOutControl> {
        self.controls.iter().find(|c| c.visible && c.id == id)
    }

    /// Hit-test a client coordinate `(x, y)` against visible, enabled interactive controls,
    /// including the History toggle button and open History flyout entries/Clear button.
    pub fn hit_test(&self, x: i32, y: i32) -> Option<u16> {
        if self.history_btn_rect.contains(x, y) {
            return Some(IDC_HISTORY_TOGGLE);
        }
        if let Some(panel) = self.history_panel_rect {
            if let Some(clear_r) = self.history_clear_rect {
                if clear_r.contains(x, y) {
                    return Some(IDC_HISTORY_CLEAR);
                }
            }
            for &(idx, r) in &self.history_entry_rects {
                if r.contains(x, y) {
                    return Some(IDC_HISTORY_ENTRY_BASE + idx as u16);
                }
            }
            if panel.contains(x, y) {
                return None;
            }
        }
        for ctrl in self.controls.iter().rev() {
            if !ctrl.visible || !ctrl.enabled || !is_interactive_kind(ctrl.kind) {
                continue;
            }
            if ctrl.rect.contains(x, y) {
                return Some(ctrl.id);
            }
        }
        None
    }

    /// Hit-test a client coordinate `(x, y)` against enabled Programmer bit cells.
    pub fn hit_test_bit(&self, x: i32, y: i32) -> Option<u32> {
        for cell in &self.bit_cells {
            if cell.enabled && cell.rect.contains(x, y) {
                return Some(cell.bit_index);
            }
        }
        None
    }
}

fn compute_programmer_bit_cells(win: &CalcWindow, panel: CalcRect) -> Vec<BitCell> {
    let inner = panel.inset(4, 3);
    if inner.w < 64 || inner.h < 18 {
        return Vec::new();
    }
    let val = win.engine.ghno_num.to_masked_u64(win.engine.n_hex_mode.mask());
    let active_bits = win.engine.dw_word_bit_width.max(0) as u32;
    let style = TextStyle::regular(11.0);

    // Two rows of 32 bits (8 nibbles per row, 4 bits per nibble).
    let row_gap = 4;
    let row_h = ((inner.h - row_gap) / 2).max(9);
    let nibble_gap = (inner.w / 80).clamp(4, 8);
    let total_gaps = nibble_gap * 7;
    let cell_w = ((inner.w - total_gaps) / 32).max(7);
    let row_w = cell_w * 32 + total_gaps;
    let start_x = inner.x + ((inner.w - row_w) / 2).max(0);

    let mut cells = Vec::with_capacity(64);
    for row in 0..2u32 {
        let row_y = inner.y + (row as i32) * (row_h + row_gap);
        for nibble in 0..8u32 {
            let nibble_x = start_x + (nibble as i32) * (cell_w * 4 + nibble_gap);
            for bit_in_nibble in 0..4u32 {
                // MSB on left: row 0 = bits 63..=32, row 1 = bits 31..=0.
                let bit_index = 63 - (row * 32 + nibble * 4 + bit_in_nibble);
                let cx = nibble_x + (bit_in_nibble as i32) * cell_w;
                let rect = CalcRect::new(cx, row_y, cell_w, row_h);
                let enabled = bit_index < active_bits;
                let is_one = enabled && ((val >> bit_index) & 1) != 0;
                let pressed = enabled && win.pressed_bit == Some(bit_index);
                let ch = if is_one { "1" } else { "0" };
                let text_placement =
                    compute_text_placement(rect, ch, style, TextAlign::Center, 0);
                cells.push(BitCell {
                    bit_index,
                    rect,
                    is_one,
                    enabled,
                    pressed,
                    text_placement,
                });
            }
        }
    }
    cells
}

fn fill_rect(buf: &mut [u8], stride_px: usize, height: usize, rect: CalcRect, rgba: [u8; 4]) {
    if rect.w <= 0 || rect.h <= 0 || stride_px == 0 || height == 0 {
        return;
    }
    let x0 = rect.x.max(0) as usize;
    let y0 = rect.y.max(0) as usize;
    let x1 = rect.right().min(stride_px as i32).max(0) as usize;
    let y1 = rect.bottom().min(height as i32).max(0) as usize;
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for y in y0..y1 {
        let row_off = y * stride_px * 4;
        for x in x0..x1 {
            let idx = row_off + x * 4;
            if idx + 3 < buf.len() {
                buf[idx..idx + 4].copy_from_slice(&rgba);
            }
        }
    }
}

fn draw_bevel(
    buf: &mut [u8],
    stride_px: usize,
    height: usize,
    rect: CalcRect,
    top_left: [u8; 4],
    bottom_right: [u8; 4],
) {
    if rect.w < 2 || rect.h < 2 {
        return;
    }
    fill_rect(buf, stride_px, height, CalcRect::new(rect.x, rect.y, rect.w, 1), top_left);
    fill_rect(buf, stride_px, height, CalcRect::new(rect.x, rect.y, 1, rect.h), top_left);
    fill_rect(
        buf,
        stride_px,
        height,
        CalcRect::new(rect.x, rect.bottom() - 1, rect.w, 1),
        bottom_right,
    );
    fill_rect(
        buf,
        stride_px,
        height,
        CalcRect::new(rect.right() - 1, rect.y, 1, rect.h),
        bottom_right,
    );
}

fn draw_sunken_box(buf: &mut [u8], stride_px: usize, height: usize, rect: CalcRect, bg: [u8; 4]) {
    fill_rect(buf, stride_px, height, rect, bg);
    draw_bevel(buf, stride_px, height, rect, [128, 128, 128, 255], [255, 255, 255, 255]);
    let inner = rect.inset(1, 1);
    draw_bevel(buf, stride_px, height, inner, [64, 64, 64, 255], [212, 208, 200, 255]);
}

/// Renders the complete interactive Calculator client area into an RGBA32 framebuffer.
pub fn render_calc_rgba32(win: &CalcWindow, buf: &mut [u8], stride_px: usize, height: usize) {
    if stride_px == 0 || height == 0 || buf.len() < stride_px * height * 4 {
        return;
    }
    let layout = CalcLayout::compute(win, stride_px as i32, height as i32);

    // Classic Win32 COLOR_3DFACE background.
    let face = [212, 208, 200, 255];
    let face_hover = [224, 220, 212, 255];
    let face_pressed = [196, 192, 184, 255];
    let hi = [255, 255, 255, 255];
    let shadow = [128, 128, 128, 255];
    let dk_shadow = [64, 64, 64, 255];

    fill_rect(
        buf,
        stride_px,
        height,
        CalcRect::new(0, 0, stride_px as i32, height as i32),
        face,
    );

    // Draw GroupBoxes first so controls sit cleanly on top.
    for ctrl in &layout.controls {
        if ctrl.visible && ctrl.kind == ControlKind::GroupBox {
            draw_bevel(buf, stride_px, height, ctrl.rect, shadow, hi);
            draw_bevel(buf, stride_px, height, ctrl.rect.inset(1, 1), hi, shadow);
        }
    }

    // Draw Programmer 64-bit panel if active.
    if let Some(panel) = layout.bit_panel_rect {
        draw_sunken_box(buf, stride_px, height, panel, [245, 245, 245, 255]);
        let style = TextStyle::regular(11.0);
        for cell in &layout.bit_cells {
            if cell.pressed {
                fill_rect(buf, stride_px, height, cell.rect, [200, 220, 245, 255]);
            }
            let color = if !cell.enabled {
                [170, 170, 170, 255]
            } else if cell.is_one {
                [0, 0, 200, 255]
            } else {
                [32, 32, 32, 255]
            };
            let ch = if cell.is_one { "1" } else { "0" };
            draw_text_rgba32(
                buf,
                stride_px,
                cell.text_placement.x,
                cell.text_placement.y,
                ch,
                color,
                style,
                cell.text_placement.clip_right,
            );
        }
    }

    // Draw all remaining visible controls.
    for ctrl in &layout.controls {
        if !ctrl.visible || ctrl.kind == ControlKind::GroupBox {
            continue;
        }
        match ctrl.kind {
            ControlKind::Edit => {
                draw_sunken_box(buf, stride_px, height, ctrl.rect, [255, 255, 255, 255]);
                if let Some(tp) = ctrl.text_placement {
                    draw_text_rgba32(
                        buf,
                        stride_px,
                        tp.x,
                        tp.y,
                        &ctrl.label,
                        ctrl.text_color,
                        ctrl.style,
                        tp.clip_right,
                    );
                }
            }
            ControlKind::CText => {
                draw_sunken_box(buf, stride_px, height, ctrl.rect, face);
                if let Some(tp) = ctrl.text_placement {
                    draw_text_rgba32(
                        buf,
                        stride_px,
                        tp.x,
                        tp.y,
                        &ctrl.label,
                        ctrl.text_color,
                        ctrl.style,
                        tp.clip_right,
                    );
                }
            }
            ControlKind::Button => {
                let bg = if ctrl.pressed {
                    face_pressed
                } else if ctrl.hovered {
                    face_hover
                } else {
                    face
                };
                fill_rect(buf, stride_px, height, ctrl.rect, bg);
                if ctrl.pressed {
                    draw_bevel(buf, stride_px, height, ctrl.rect, dk_shadow, hi);
                    draw_bevel(buf, stride_px, height, ctrl.rect.inset(1, 1), shadow, face);
                } else {
                    draw_bevel(buf, stride_px, height, ctrl.rect, hi, dk_shadow);
                    draw_bevel(buf, stride_px, height, ctrl.rect.inset(1, 1), face, shadow);
                }
                if let Some(tp) = ctrl.text_placement {
                    draw_text_rgba32(
                        buf,
                        stride_px,
                        tp.x,
                        tp.y,
                        &ctrl.label,
                        ctrl.text_color,
                        ctrl.style,
                        tp.clip_right,
                    );
                }
            }
            ControlKind::CheckBox => {
                let box_sz = 11.min(ctrl.rect.h.max(6));
                let box_y = ctrl.rect.y + ((ctrl.rect.h - box_sz) / 2).max(0);
                let box_rect = CalcRect::new(ctrl.rect.x, box_y, box_sz, box_sz);
                draw_sunken_box(buf, stride_px, height, box_rect, [255, 255, 255, 255]);
                if ctrl.checked {
                    fill_rect(buf, stride_px, height, box_rect.inset(3, 3), [0, 0, 0, 255]);
                }
                if let Some(tp) = ctrl.text_placement {
                    draw_text_rgba32(
                        buf,
                        stride_px,
                        tp.x,
                        tp.y,
                        &ctrl.label,
                        ctrl.text_color,
                        ctrl.style,
                        tp.clip_right,
                    );
                }
            }
            ControlKind::RadioButton => {
                let box_sz = 11.min(ctrl.rect.h.max(6));
                let box_y = ctrl.rect.y + ((ctrl.rect.h - box_sz) / 2).max(0);
                let box_rect = CalcRect::new(ctrl.rect.x, box_y, box_sz, box_sz);
                draw_sunken_box(buf, stride_px, height, box_rect, [255, 255, 255, 255]);
                if ctrl.checked {
                    fill_rect(buf, stride_px, height, box_rect.inset(3, 3), [0, 0, 0, 255]);
                }
                if let Some(tp) = ctrl.text_placement {
                    draw_text_rgba32(
                        buf,
                        stride_px,
                        tp.x,
                        tp.y,
                        &ctrl.label,
                        ctrl.text_color,
                        ctrl.style,
                        tp.clip_right,
                    );
                }
            }
            ControlKind::GroupBox | ControlKind::LText => {}
        }
    }

    // Crisp antialiased History toggle button inside the left edge of the display bar.
    let hb = layout.history_btn_rect;
    if win.history_open || win.pressed_control == Some(IDC_HISTORY_TOGGLE) {
        fill_rect(buf, stride_px, height, hb, [222, 232, 245, 255]);
    } else if win.hovered_control == Some(IDC_HISTORY_TOGGLE) {
        fill_rect(buf, stride_px, height, hb, [238, 240, 244, 255]);
    }
    draw_history_icon_aa(
        buf,
        stride_px as i32,
        height as i32,
        VariantRect::new(hb.x, hb.y, hb.w, hb.h),
        [32, 32, 32, 255],
    );

    // Interactive History flyout panel when toggled open.
    if let Some(panel) = layout.history_panel_rect {
        fill_rect(buf, stride_px, height, panel, [249, 249, 249, 255]);
        draw_bevel(buf, stride_px, height, panel, [160, 160, 160, 255], [96, 96, 96, 255]);
        let hdr_style = TextStyle::bold(11.0);
        draw_text_rgba32(
            buf,
            stride_px,
            panel.x + 8,
            panel.y + 4,
            "History",
            [24, 24, 24, 255],
            hdr_style,
            panel.right() - 8,
        );
        if win.history.entries().is_empty() {
            draw_text_rgba32(
                buf,
                stride_px,
                panel.x + 8,
                panel.y + 28,
                "There's no history yet",
                [102, 102, 102, 255],
                TextStyle::regular(11.0),
                panel.right() - 8,
            );
        } else {
            let expr_style = TextStyle::regular(10.0);
            let res_style = TextStyle::bold(12.0);
            for &(idx, r) in &layout.history_entry_rects {
                let entry_id = IDC_HISTORY_ENTRY_BASE + idx as u16;
                if win.hovered_control == Some(entry_id) || win.pressed_control == Some(entry_id) {
                    fill_rect(buf, stride_px, height, r, [230, 238, 248, 255]);
                }
                if let Some(entry) = win.history.entries().get(idx) {
                    let ew = measure_text_px(&entry.expression, expr_style);
                    let ex = (r.right() - ew - 4).max(r.x + 4);
                    draw_text_rgba32(
                        buf,
                        stride_px,
                        ex,
                        r.y + 2,
                        &entry.expression,
                        [96, 96, 96, 255],
                        expr_style,
                        r.right() - 2,
                    );
                    let rw = measure_text_px(&entry.result_text, res_style);
                    let rx = (r.right() - rw - 4).max(r.x + 4);
                    draw_text_rgba32(
                        buf,
                        stride_px,
                        rx,
                        r.y + 14,
                        &entry.result_text,
                        [16, 16, 16, 255],
                        res_style,
                        r.right() - 2,
                    );
                }
            }
        }
        if let Some(clear_r) = layout.history_clear_rect {
            if win.hovered_control == Some(IDC_HISTORY_CLEAR)
                || win.pressed_control == Some(IDC_HISTORY_CLEAR)
            {
                fill_rect(buf, stride_px, height, clear_r, [232, 232, 232, 255]);
            }
            draw_trash_icon_aa(
                buf,
                stride_px as i32,
                height as i32,
                VariantRect::new(clear_r.x, clear_r.y, clear_r.w, clear_r.h),
                [32, 32, 32, 255],
            );
        }
    }
}
