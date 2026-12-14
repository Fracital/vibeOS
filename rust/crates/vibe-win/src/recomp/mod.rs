//! Real PE-to-Rust per-(app, edition) reassembly runtime (`#![forbid(unsafe_code)]`).
//!
//! Every module under `recomp::<app>::<edition>` is reassembled directly from the
//! authentic Windows PE binary's `.rsrc` section (`RT_DIALOG`, `RT_MENU`, `RT_STRING`,
//! `RT_ACCELERATOR`) and decompiled `WinMain`/`WndProc`/`DlgProc` routines, rather than
//! hand-invented approximations.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};

pub mod calc;
pub mod mspaint;
pub mod notepad;
pub mod taskmgr;
pub mod applets;
pub mod cmd;
pub mod dwm;
pub mod explorer;
pub mod gaps;
pub mod iexplore;
pub mod powershell;
pub mod regedit;
pub mod shell32;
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
