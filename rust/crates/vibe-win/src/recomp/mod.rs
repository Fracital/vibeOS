//! Real PE-to-Rust per-(app, edition) reassembly runtime (`#![forbid(unsafe_code)]`).
//!
//! Every module under `recomp::<app>::<edition>` is reassembled directly from the
//! authentic Windows PE binary's `.rsrc` section (`RT_DIALOG`, `RT_MENU`, `RT_STRING`,
//! `RT_ACCELERATOR`) and decompiled `WinMain`/`WndProc`/`DlgProc` routines, rather than
//! hand-invented approximations.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};

pub mod applets;
pub mod calc;
pub mod cmd;
pub mod cpl;
pub mod dwm;
pub mod emu_parity_oracle;
pub mod explorer;
pub mod gaps;
pub mod iexplore;
pub mod modern;
pub mod mspaint;
pub mod notepad;
pub mod powershell;
pub mod regedit;
pub mod runtime_guard;
pub mod shell32;
pub mod subsystems;
pub mod taskmgr;
pub mod thirdparty;
pub mod uxtheme;
pub mod wordpad;

/// Exact Win32 `MulDiv(nNumber, nNumerator, nDenominator)` with round-to-nearest.
pub const fn mul_div(n: i32, num: i32, den: i32) -> i32 {
    if den == 0 {
        return -1;
    }
    let prod = (n as i64) * (num as i64);
    let d = den as i64;
    let half = d / 2;
    let res = if (prod >= 0) == (d >= 0) {
        (prod + half) / d
    } else {
        (prod - half) / d
    };
    res as i32
}

/// Dialog base units for a Windows dialog font (e.g. MS Shell Dlg 8pt = (6, 13),
/// Tahoma 8pt = (6, 13), Segoe UI 9pt = (7, 15)).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DialogBaseUnits {
    pub x: i32,
    pub y: i32,
}

impl DialogBaseUnits {
    pub const MS_SHELL_DLG_8: Self = Self { x: 6, y: 13 };
    pub const TAHOMA_8: Self = Self { x: 6, y: 13 };
    pub const SEGOE_UI_9: Self = Self { x: 7, y: 15 };

    /// Exact Win32 `MapDialogRect` DLU -> pixel conversion.
    pub const fn map_rect(self, x: i16, y: i16, cx: i16, cy: i16) -> PxRect {
        PxRect {
            x: mul_div(x as i32, self.x, 4),
            y: mul_div(y as i32, self.y, 8),
            w: mul_div(cx as i32, self.x, 4),
            h: mul_div(cy as i32, self.y, 8),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PxRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl PxRect {
    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && py >= self.y && px < self.x + self.w && py < self.y + self.h
    }
}

/// Exact extracted PE `DLGITEMTEMPLATE` / `DLGITEMTEMPLATEEX` control descriptor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompControlSpec {
    pub id: u32,
    pub class_name: &'static str,
    pub text: &'static str,
    pub style: u32,
    pub ex_style: u32,
    pub x: i16,
    pub y: i16,
    pub cx: i16,
    pub cy: i16,
}

/// Exact extracted PE `DLGTEMPLATE` / `DLGTEMPLATEEX` descriptor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompDialogSpec {
    pub res_id: u32,
    pub title: &'static str,
    pub font_name: &'static str,
    pub font_size: u16,
    pub style: u32,
    pub ex_style: u32,
    pub x: i16,
    pub y: i16,
    pub cx: i16,
    pub cy: i16,
    pub controls: &'static [RecompControlSpec],
}

/// Exact extracted PE `RT_MENU` item.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompMenuItem {
    pub id: u32,
    pub flags: u32,
    pub text: &'static str,
    pub children: &'static [RecompMenuItem],
}

/// Exact extracted PE `RT_ACCELERATOR` entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompAccel {
    pub virt: u16,
    pub key: u16,
    pub cmd: u16,
}

/// Live instantiated Win32 child `HWND` created in exact `DLGTEMPLATE` order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecompHwnd {
    pub hwnd: u32,
    pub control_id: u32,
    pub class_name: &'static str,
    pub text: String,
    pub style: u32,
    pub ex_style: u32,
    pub rect: PxRect,
    pub visible: bool,
    pub enabled: bool,
    pub checked: bool,
}

/// Win32 dialog/window tree instantiated from a real PE `RecompDialogSpec`.
#[derive(Clone, Debug)]
pub struct RecompDialogTree {
    pub dialog_res_id: u32,
    pub root_hwnd: u32,
    pub title: String,
    pub client_size: PxRect,
    pub base_units: DialogBaseUnits,
    pub children: Vec<RecompHwnd>,
}

impl RecompDialogTree {
    /// Instantiates a dialog and all child `HWND`s in exact PE `DLGTEMPLATE` order.
    pub fn from_spec(spec: &RecompDialogSpec, base_hwnd: u32, base_units: DialogBaseUnits) -> Self {
        let client_size = base_units.map_rect(0, 0, spec.cx, spec.cy);
        let mut children = Vec::with_capacity(spec.controls.len());
        let mut next_hwnd = base_hwnd + 1;
        for ctrl in spec.controls {
            let rect = base_units.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy);
            let visible = (ctrl.style & 0x1000_0000) != 0; // WS_VISIBLE
            let disabled = (ctrl.style & 0x0800_0000) != 0; // WS_DISABLED
            children.push(RecompHwnd {
                hwnd: next_hwnd,
                control_id: ctrl.id,
                class_name: ctrl.class_name,
                text: ctrl.text.to_string(),
                style: ctrl.style,
                ex_style: ctrl.ex_style,
                rect,
                visible,
                enabled: !disabled,
                checked: false,
            });
            next_hwnd += 1;
        }
        Self {
            dialog_res_id: spec.res_id,
            root_hwnd: base_hwnd,
            title: spec.title.to_string(),
            client_size,
            base_units,
            children,
        }
    }

    pub fn set_dlg_item_text(&mut self, control_id: u32, text: impl Into<String>) -> bool {
        if let Some(c) = self.children.iter_mut().find(|c| c.control_id == control_id) {
            c.text = text.into();
            return true;
        }
        false
    }

    pub fn get_dlg_item_text(&self, control_id: u32) -> Option<&str> {
        self.children
            .iter()
            .find(|c| c.control_id == control_id)
            .map(|c| c.text.as_str())
    }

    pub fn hit_test_control(&self, x: i32, y: i32) -> Option<u32> {
        for c in self.children.iter().rev() {
            if c.visible && c.enabled && c.rect.contains(x, y) {
                return Some(c.control_id);
            }
        }
        None
    }

    /// Renders every visible Win32 child `HWND` in exact Z-order using `ported::text_render` AA text.
    pub fn render_rgba32(&self, width: u32, height: u32, bg: [u8; 4]) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }
        for c in &self.children {
            if !c.visible {
                continue;
            }
            let r = c.rect;
            match c.class_name {
                "BUTTON" => {
                    fill_rect(&mut buf, w, h, r, [0xD4, 0xD0, 0xC8, 0xFF]);
                    draw_bevel_3d(&mut buf, w, h, r, true);
                    let clean = c.text.replace('&', "");
                    let tx = r.x + ((r.w - (clean.len() as i32 * 6)) / 2).max(2);
                    let ty = r.y + ((r.h - 11) / 2).max(1);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        tx,
                        ty,
                        &clean,
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        r.x + r.w - 2,
                    );
                }
                "EDIT" | "LISTBOX" | "SysListView32" | "SysTreeView32" => {
                    fill_rect(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    draw_bevel_3d(&mut buf, w, h, r, false);
                    if !c.text.is_empty() {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 4,
                            r.y + 3,
                            &c.text,
                            [0x00, 0x00, 0x00, 0xFF],
                            TextStyle::regular(11.0),
                            r.x + r.w - 4,
                        );
                    }
                }
                "STATIC" => {
                    if !c.text.is_empty() {
                        let clean = c.text.replace('&', "");
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x,
                            r.y + 1,
                            &clean,
                            [0x00, 0x00, 0x00, 0xFF],
                            TextStyle::regular(11.0),
                            r.x + r.w,
                        );
                    }
                }
                _ => {
                    draw_bevel_3d(&mut buf, w, h, r, false);
                }
            }
        }
        buf
    }

    /// Renders every visible Win32 child `HWND` in exact Z-order using per-edition
    /// `uxtheme::draw_theme_background_rgba32` and `uxtheme::draw_theme_text_rgba32`
    /// across all 7 Windows visual eras (Windows 3.1 to Windows 11).
    pub fn render_rgba32_themed(
        &self,
        width: u32,
        height: u32,
        era: uxtheme::ThemeEra,
    ) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        let pal = era.palette();
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&pal.window_bg);
        }

        for c in &self.children {
            if !c.visible {
                continue;
            }
            let r = uxtheme::ThemeRect::new(c.rect.x, c.rect.y, c.rect.w, c.rect.h);
            if r.is_empty() {
                continue;
            }
            let base_state = if !c.enabled {
                uxtheme::ControlState::Disabled
            } else if c.checked {
                uxtheme::ControlState::Checked
            } else {
                uxtheme::ControlState::Normal
            };
            let label = if c.text.is_empty() {
                None
            } else {
                Some(c.text.as_str())
            };

            if c.class_name.eq_ignore_ascii_case("BUTTON") {
                let bs_type = c.style & 0x0000_000F;
                let (part, state) = match bs_type {
                    0x01 => {
                        let st = if !c.enabled {
                            uxtheme::ControlState::Disabled
                        } else if c.checked {
                            uxtheme::ControlState::Checked
                        } else {
                            uxtheme::ControlState::Defaulted
                        };
                        (uxtheme::ThemePart::Button, st)
                    }
                    0x02 | 0x03 | 0x05 | 0x06 => (uxtheme::ThemePart::CheckBox, base_state),
                    0x04 | 0x09 => (uxtheme::ThemePart::RadioButton, base_state),
                    0x07 => (uxtheme::ThemePart::GroupBox, base_state),
                    _ => (uxtheme::ThemePart::Button, base_state),
                };
                uxtheme::draw_theme_background_rgba32(
                    &mut buf, w, h, era, part, state, r, label, 0,
                );
            } else if c.class_name.eq_ignore_ascii_case("EDIT") {
                uxtheme::draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    uxtheme::ThemePart::Edit,
                    base_state,
                    r,
                    label,
                    0,
                );
            } else if c.class_name.eq_ignore_ascii_case("COMBOBOX") {
                uxtheme::draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    uxtheme::ThemePart::ComboBox,
                    base_state,
                    r,
                    label,
                    0,
                );
            } else if c.class_name.eq_ignore_ascii_case("SysTabControl32") {
                let tab_state = if !c.enabled {
                    uxtheme::ControlState::Disabled
                } else {
                    uxtheme::ControlState::Checked
                };
                if r.h > 28 {
                    let tab_h = 22.min(r.h);
                    let pane_r = PxRect {
                        x: r.x,
                        y: r.y + tab_h - 1,
                        w: r.w,
                        h: (r.h - tab_h + 1).max(1),
                    };
                    fill_rect(&mut buf, w, h, pane_r, pal.window_bg);
                    draw_rect_border(&mut buf, w, h, pane_r, pal.border);
                    let tab_w = (r.w / 3).clamp(48, 120).min(r.w);
                    let tab_r = uxtheme::ThemeRect::new(r.x, r.y, tab_w, tab_h);
                    uxtheme::draw_theme_background_rgba32(
                        &mut buf,
                        w,
                        h,
                        era,
                        uxtheme::ThemePart::TabItem,
                        tab_state,
                        tab_r,
                        label,
                        0,
                    );
                } else {
                    uxtheme::draw_theme_background_rgba32(
                        &mut buf,
                        w,
                        h,
                        era,
                        uxtheme::ThemePart::TabItem,
                        tab_state,
                        r,
                        label,
                        0,
                    );
                }
            } else if c.class_name.eq_ignore_ascii_case("SysListView32") {
                uxtheme::draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    uxtheme::ThemePart::Edit,
                    base_state,
                    r,
                    None,
                    0,
                );
                if r.w > 4 && r.h >= 22 {
                    let hdr_h = 18.min(r.h - 2);
                    let hdr_r = uxtheme::ThemeRect::new(r.x + 1, r.y + 1, r.w - 2, hdr_h);
                    let hdr_state = if c.enabled {
                        uxtheme::ControlState::Normal
                    } else {
                        uxtheme::ControlState::Disabled
                    };
                    let hdr_label = if r.h < 40 { label } else { None };
                    uxtheme::draw_theme_background_rgba32(
                        &mut buf,
                        w,
                        h,
                        era,
                        uxtheme::ThemePart::ListViewHeader,
                        hdr_state,
                        hdr_r,
                        hdr_label,
                        0,
                    );
                    if r.h >= 40 {
                        let item_h = 18.min(r.h - hdr_h - 2);
                        if item_h > 0 && label.is_some() {
                            let item_r = uxtheme::ThemeRect::new(
                                r.x + 1,
                                r.y + 1 + hdr_h,
                                r.w - 2,
                                item_h,
                            );
                            uxtheme::draw_theme_background_rgba32(
                                &mut buf,
                                w,
                                h,
                                era,
                                uxtheme::ThemePart::ListViewItem,
                                base_state,
                                item_r,
                                label,
                                0,
                            );
                        }
                    }
                }
            } else if c.class_name.eq_ignore_ascii_case("SysTreeView32")
                || c.class_name.eq_ignore_ascii_case("LISTBOX")
            {
                uxtheme::draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    uxtheme::ThemePart::Edit,
                    base_state,
                    r,
                    None,
                    0,
                );
                if label.is_some() && r.w > 4 && r.h >= 16 {
                    let item_h = 18.min(r.h - 4).max(1);
                    let item_r = uxtheme::ThemeRect::new(r.x + 2, r.y + 2, r.w - 4, item_h);
                    uxtheme::draw_theme_background_rgba32(
                        &mut buf,
                        w,
                        h,
                        era,
                        uxtheme::ThemePart::ListViewItem,
                        base_state,
                        item_r,
                        label,
                        0,
                    );
                }
            } else if c.class_name.eq_ignore_ascii_case("STATIC") {
                if !c.text.is_empty() {
                    uxtheme::draw_theme_text_rgba32(
                        &mut buf,
                        w,
                        era,
                        base_state,
                        r.x,
                        r.y + 1,
                        &c.text,
                        None,
                        r.right(),
                    );
                } else {
                    let ss_type = c.style & 0x0000_001F;
                    if matches!(ss_type, 0x07 | 0x08 | 0x09 | 0x10 | 0x11 | 0x12) {
                        draw_rect_border(&mut buf, w, h, c.rect, pal.border);
                    }
                }
            } else if c.class_name.eq_ignore_ascii_case("SCROLLBAR") {
                uxtheme::draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    uxtheme::ThemePart::ScrollBar,
                    base_state,
                    r,
                    None,
                    30,
                );
            } else if c.class_name.eq_ignore_ascii_case("msctls_progress32") {
                let pct = c
                    .text
                    .trim()
                    .trim_end_matches('%')
                    .parse::<u8>()
                    .map(|v| v.min(100))
                    .unwrap_or(if c.checked { 100 } else { 50 });
                uxtheme::draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    uxtheme::ThemePart::ProgressBar,
                    base_state,
                    r,
                    label,
                    pct,
                );
            } else {
                draw_rect_border(&mut buf, w, h, c.rect, pal.border);
                if !c.text.is_empty() {
                    uxtheme::draw_theme_text_rgba32(
                        &mut buf,
                        w,
                        era,
                        base_state,
                        r.x + 2,
                        r.y + 1,
                        &c.text,
                        None,
                        r.right() - 2,
                    );
                }
            }
        }

        buf
    }
}

/// Maps a numeric Windows edition ID (0 = Win 3.1, 1..=5 = Classic 9x/NT4/2000,
/// 6 = Win XP, 7..=8 = Vista/Win 7, 9 = Win 8.1, 10 = Win 10, 11+ = Win 11)
/// to its corresponding [`uxtheme::ThemeEra`].
pub const fn era_from_edition_id(edition_id: u32) -> uxtheme::ThemeEra {
    match edition_id {
        0 | 31 => uxtheme::ThemeEra::Win31,
        1..=5 | 95 | 98 | 2000 => uxtheme::ThemeEra::Classic9x2k,
        6 => uxtheme::ThemeEra::WinXpLuna,
        7 | 8 => uxtheme::ThemeEra::Win7Aero,
        9 | 81 => uxtheme::ThemeEra::Win81Metro,
        10 => uxtheme::ThemeEra::Win10Fluent,
        _ => uxtheme::ThemeEra::Win11WinUi3,
    }
}

fn draw_rect_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, col);
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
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

fn draw_bevel_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect, raised: bool) {
    let (tl, br) = if raised {
        ([0xFF, 0xFF, 0xFF, 0xFF], [0x40, 0x40, 0x40, 0xFF])
    } else {
        ([0x80, 0x80, 0x80, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
    };
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, tl);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, tl);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, br);
    fill_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, br);
}

#[cfg(test)]
mod tests {
    use super::*;

    const WS_VISIBLE: u32 = 0x1000_0000;
    const WS_DISABLED: u32 = 0x0800_0000;

    fn sample_all_controls_spec() -> RecompDialogSpec {
        static CONTROLS: [RecompControlSpec; 13] = [
            RecompControlSpec {
                id: 1,
                class_name: "SysTabControl32",
                text: "General",
                style: WS_VISIBLE,
                ex_style: 0,
                x: 4,
                y: 4,
                cx: 220,
                cy: 140,
            },
            RecompControlSpec {
                id: 2,
                class_name: "BUTTON",
                text: "Options",
                style: WS_VISIBLE | 0x07, // BS_GROUPBOX
                ex_style: 0,
                x: 10,
                y: 22,
                cx: 100,
                cy: 46,
            },
            RecompControlSpec {
                id: 3,
                class_name: "BUTTON",
                text: "&Enable",
                style: WS_VISIBLE | 0x03, // BS_AUTOCHECKBOX
                ex_style: 0,
                x: 16,
                y: 34,
                cx: 60,
                cy: 12,
            },
            RecompControlSpec {
                id: 4,
                class_name: "BUTTON",
                text: "&Auto",
                style: WS_VISIBLE | 0x09, // BS_AUTORADIOBUTTON
                ex_style: 0,
                x: 16,
                y: 48,
                cx: 60,
                cy: 12,
            },
            RecompControlSpec {
                id: 5,
                class_name: "STATIC",
                text: "&Name:",
                style: WS_VISIBLE,
                ex_style: 0,
                x: 118,
                y: 24,
                cx: 40,
                cy: 10,
            },
            RecompControlSpec {
                id: 6,
                class_name: "EDIT",
                text: "vibeOS",
                style: WS_VISIBLE,
                ex_style: 0,
                x: 118,
                y: 36,
                cx: 96,
                cy: 14,
            },
            RecompControlSpec {
                id: 7,
                class_name: "COMBOBOX",
                text: "Default",
                style: WS_VISIBLE,
                ex_style: 0,
                x: 118,
                y: 54,
                cx: 96,
                cy: 14,
            },
            RecompControlSpec {
                id: 8,
                class_name: "SysListView32",
                text: "Item 1",
                style: WS_VISIBLE,
                ex_style: 0,
                x: 10,
                y: 74,
                cx: 96,
                cy: 40,
            },
            RecompControlSpec {
                id: 9,
                class_name: "SysTreeView32",
                text: "Root Node",
                style: WS_VISIBLE,
                ex_style: 0,
                x: 112,
                y: 74,
                cx: 86,
                cy: 40,
            },
            RecompControlSpec {
                id: 10,
                class_name: "SCROLLBAR",
                text: "",
                style: WS_VISIBLE,
                ex_style: 0,
                x: 202,
                y: 74,
                cx: 12,
                cy: 40,
            },
            RecompControlSpec {
                id: 11,
                class_name: "msctls_progress32",
                text: "75",
                style: WS_VISIBLE,
                ex_style: 0,
                x: 10,
                y: 120,
                cx: 130,
                cy: 12,
            },
            RecompControlSpec {
                id: 12,
                class_name: "BUTTON",
                text: "OK",
                style: WS_VISIBLE | 0x01, // BS_DEFPUSHBUTTON
                ex_style: 0,
                x: 146,
                y: 118,
                cx: 34,
                cy: 14,
            },
            RecompControlSpec {
                id: 13,
                class_name: "BUTTON",
                text: "Cancel",
                style: WS_VISIBLE | WS_DISABLED,
                ex_style: 0,
                x: 184,
                y: 118,
                cx: 34,
                cy: 14,
            },
        ];

        RecompDialogSpec {
            res_id: 100,
            title: "Themed Dialog",
            font_name: "MS Shell Dlg",
            font_size: 8,
            style: WS_VISIBLE,
            ex_style: 0,
            x: 0,
            y: 0,
            cx: 228,
            cy: 148,
            controls: &CONTROLS,
        }
    }

    #[test]
    fn era_from_edition_id_maps_all_editions() {
        assert_eq!(era_from_edition_id(0), uxtheme::ThemeEra::Win31);
        for id in 1..=5 {
            assert_eq!(era_from_edition_id(id), uxtheme::ThemeEra::Classic9x2k);
        }
        assert_eq!(era_from_edition_id(6), uxtheme::ThemeEra::WinXpLuna);
        assert_eq!(era_from_edition_id(7), uxtheme::ThemeEra::Win7Aero);
        assert_eq!(era_from_edition_id(8), uxtheme::ThemeEra::Win7Aero);
        assert_eq!(era_from_edition_id(9), uxtheme::ThemeEra::Win81Metro);
        assert_eq!(era_from_edition_id(10), uxtheme::ThemeEra::Win10Fluent);
        assert_eq!(era_from_edition_id(11), uxtheme::ThemeEra::Win11WinUi3);
        assert_eq!(era_from_edition_id(999), uxtheme::ThemeEra::Win11WinUi3);
    }

    #[test]
    fn render_rgba32_themed_renders_distinct_frames_across_all_seven_eras() {
        let spec = sample_all_controls_spec();
        let mut tree = RecompDialogTree::from_spec(&spec, 0x1000, DialogBaseUnits::TAHOMA_8);
        tree.children[2].checked = true; // checkbox checked
        tree.children[3].checked = true; // radio checked

        let w = 360u32;
        let h = 250u32;
        let mut frames: Vec<(uxtheme::ThemeEra, Vec<u8>)> = Vec::new();

        for era in uxtheme::ThemeEra::ALL {
            let buf = tree.render_rgba32_themed(w, h, era);
            assert_eq!(buf.len(), (w as usize) * (h as usize) * 4);
            let bg = era.palette().window_bg;
            let non_bg = buf.chunks_exact(4).filter(|px| *px != bg).count();
            assert!(
                non_bg > 500,
                "expected themed controls to paint visible pixels for {:?}, got {}",
                era,
                non_bg
            );
            frames.push((era, buf));
        }

        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                assert_ne!(
                    frames[i].1, frames[j].1,
                    "eras {:?} and {:?} produced identical dialog renders",
                    frames[i].0, frames[j].0
                );
            }
        }
    }

    #[test]
    fn legacy_render_rgba32_remains_intact() {
        let spec = sample_all_controls_spec();
        let tree = RecompDialogTree::from_spec(&spec, 0x2000, DialogBaseUnits::MS_SHELL_DLG_8);
        let bg = [0xD4, 0xD0, 0xC8, 0xFF];
        let buf = tree.render_rgba32(360, 250, bg);
        assert_eq!(buf.len(), 360 * 250 * 4);
        assert!(buf.chunks_exact(4).any(|px| *px != bg));
    }
}
