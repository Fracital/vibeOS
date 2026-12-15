#![forbid(unsafe_code)]

//! Clean, independent 1:1 Rust implementation of Windows XP (NT 5.1)
//! `taskmgr.exe`, `notepad.exe`, and `calc.exe`, `#![no_std]` + `alloc`
//! compatible with `#![forbid(unsafe_code)]`.
//!
//! Reference directories studied under `/home/dev/src/NT5.1/Source/XPSP1/NT/`:
//! - `shell/applets/taskmgr/` (`main.cpp`, `taskmgr.h`, `taskmgr.rc`, `perfpage.cpp`, `procpage.cpp`, `taskpage.cpp`, `netpage.cpp`)
//! - `shell/osshell/accesory/notepad/` (`notepad.c`, `notepad.h`, `notepad.rc`, `npdate.c`, `npfile.c`)
//! - `shell/osshell/accesory/calc/` (`calc.c`, `calc.rc`, `resource.h`, `scicalc.h`, `scicomm.c`, `scikeys.c`)

extern crate alloc;

pub mod calc;
pub mod notepad;
pub mod taskmgr;

pub use calc::{
    render_calc_rgba32, AngleUnit, CalcButton, CalcError, CalcKeyColor, CalcMode, CalcRadix,
    CalcState, WordWidth,
};
pub use notepad::{
    render_notepad_rgba32, DirtyPromptChoice, DirtyPromptState, FindReplaceState,
    NotepadEncoding, NotepadError, NotepadMenu, NotepadPendingAction, NotepadState,
};
pub use taskmgr::{
    render_taskmgr_rgba32, AppTask, AppTaskStatus, CpuHistoryMode, NetworkAdapter,
    PerformanceCounters, ProcessColumn, ProcessPriority, ProcessRow, TaskManagerState,
    TaskMgrTab, UpdateSpeed, TASKMGR_GRAPH_BG, TASKMGR_GRAPH_CPU, TASKMGR_GRAPH_GRID,
    TASKMGR_GRAPH_GRID_SIZE, TASKMGR_GRAPH_KERNEL, TASKMGR_GRAPH_PF,
};

/// Minimal `#![no_std]` + `alloc` RGBA32 software rasterizer for classic NT 5.1 UI chrome.
pub(crate) mod gfx {
    use alloc::vec;
    use alloc::vec::Vec;

    /// Pack RGB channels with full alpha into `0xAARRGGBB`.
    #[inline]
    pub const fn rgb(r: u8, g: u8, b: u8) -> u32 {
        0xFF00_0000 | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
    }

    // Classic NT 5.1 / Windows 2000/XP system palette colors.
    pub const COLOR_3DFACE: u32 = rgb(0xD4, 0xD0, 0xC8);
    pub const COLOR_3DHIGHLIGHT: u32 = rgb(0xFF, 0xFF, 0xFF);
    pub const COLOR_3DLIGHT: u32 = rgb(0xDF, 0xDF, 0xDF);
    pub const COLOR_3DSHADOW: u32 = rgb(0x80, 0x80, 0x80);
    pub const COLOR_3DDKSHADOW: u32 = rgb(0x40, 0x40, 0x40);
    pub const COLOR_WINDOW: u32 = rgb(0xFF, 0xFF, 0xFF);
    pub const COLOR_WINDOWTEXT: u32 = rgb(0x00, 0x00, 0x00);
    pub const COLOR_GRAYTEXT: u32 = rgb(0x80, 0x80, 0x80);
    pub const COLOR_HIGHLIGHT: u32 = rgb(0x0A, 0x24, 0x6A);
    pub const COLOR_HIGHLIGHTTEXT: u32 = rgb(0xFF, 0xFF, 0xFF);
    pub const COLOR_ACTIVECAPTION: u32 = rgb(0x0A, 0x24, 0x6A);

    pub struct RgbaCanvas {
        pub width: u32,
        pub height: u32,
        pub pixels: Vec<u8>,
    }

    impl RgbaCanvas {
        pub fn new(width: u32, height: u32, bg: u32) -> Self {
            let len = (width as usize)
                .saturating_mul(height as usize)
                .saturating_mul(4);
            let mut pixels = vec![0u8; len];
            let r = ((bg >> 16) & 0xFF) as u8;
            let g = ((bg >> 8) & 0xFF) as u8;
            let b = (bg & 0xFF) as u8;
            let a = ((bg >> 24) & 0xFF) as u8;
            for chunk in pixels.chunks_exact_mut(4) {
                chunk[0] = r;
                chunk[1] = g;
                chunk[2] = b;
                chunk[3] = a;
            }
            Self {
                width,
                height,
                pixels,
            }
        }

        #[inline]
        pub fn put_pixel(&mut self, x: i32, y: i32, color: u32) {
            if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
                return;
            }
            let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
            self.pixels[idx] = ((color >> 16) & 0xFF) as u8;
            self.pixels[idx + 1] = ((color >> 8) & 0xFF) as u8;
            self.pixels[idx + 2] = (color & 0xFF) as u8;
            self.pixels[idx + 3] = ((color >> 24) & 0xFF) as u8;
        }

        pub fn fill_rect(&mut self, x: i32, y: i32, w: i32, h: i32, color: u32) {
            if w <= 0 || h <= 0 {
                return;
            }
            let x0 = x.max(0).min(self.width as i32);
            let y0 = y.max(0).min(self.height as i32);
            let x1 = x.saturating_add(w).max(0).min(self.width as i32);
            let y1 = y.saturating_add(h).max(0).min(self.height as i32);
            if x0 >= x1 || y0 >= y1 {
                return;
            }
            let r = ((color >> 16) & 0xFF) as u8;
            let g = ((color >> 8) & 0xFF) as u8;
            let b = (color & 0xFF) as u8;
            let a = ((color >> 24) & 0xFF) as u8;
            for py in y0..y1 {
                let row_start = (py as usize) * (self.width as usize) * 4;
                for px in x0..x1 {
                    let idx = row_start + (px as usize) * 4;
                    self.pixels[idx] = r;
                    self.pixels[idx + 1] = g;
                    self.pixels[idx + 2] = b;
                    self.pixels[idx + 3] = a;
                }
            }
        }

        pub fn draw_hline(&mut self, x: i32, y: i32, w: i32, color: u32) {
            self.fill_rect(x, y, w, 1, color);
        }

        pub fn draw_vline(&mut self, x: i32, y: i32, h: i32, color: u32) {
            self.fill_rect(x, y, 1, h, color);
        }

        pub fn draw_rect_outline(&mut self, x: i32, y: i32, w: i32, h: i32, color: u32) {
            if w <= 0 || h <= 0 {
                return;
            }
            self.draw_hline(x, y, w, color);
            self.draw_hline(x, y + h - 1, w, color);
            self.draw_vline(x, y, h, color);
            self.draw_vline(x + w - 1, y, h, color);
        }

        /// Classic NT 5.1 2px raised 3D border (`EDGE_RAISED`).
        pub fn draw_bevel_raised(&mut self, x: i32, y: i32, w: i32, h: i32) {
            if w < 2 || h < 2 {
                return;
            }
            self.draw_hline(x, y, w, COLOR_3DHIGHLIGHT);
            self.draw_vline(x, y, h, COLOR_3DHIGHLIGHT);
            self.draw_hline(x, y + h - 1, w, COLOR_3DDKSHADOW);
            self.draw_vline(x + w - 1, y, h, COLOR_3DDKSHADOW);
            if w >= 4 && h >= 4 {
                self.draw_hline(x + 1, y + 1, w - 2, COLOR_3DLIGHT);
                self.draw_vline(x + 1, y + 1, h - 2, COLOR_3DLIGHT);
                self.draw_hline(x + 1, y + h - 2, w - 2, COLOR_3DSHADOW);
                self.draw_vline(x + w - 2, y + 1, h - 2, COLOR_3DSHADOW);
            }
        }

        /// Classic NT 5.1 2px sunken 3D border (`WS_EX_CLIENTEDGE` / `EDGE_SUNKEN`).
        pub fn draw_bevel_sunken(&mut self, x: i32, y: i32, w: i32, h: i32) {
            if w < 2 || h < 2 {
                return;
            }
            self.draw_hline(x, y, w, COLOR_3DSHADOW);
            self.draw_vline(x, y, h, COLOR_3DSHADOW);
            self.draw_hline(x, y + h - 1, w, COLOR_3DHIGHLIGHT);
            self.draw_vline(x + w - 1, y, h, COLOR_3DHIGHLIGHT);
            if w >= 4 && h >= 4 {
                self.draw_hline(x + 1, y + 1, w - 2, COLOR_3DDKSHADOW);
                self.draw_vline(x + 1, y + 1, h - 2, COLOR_3DDKSHADOW);
                self.draw_hline(x + 1, y + h - 2, w - 2, COLOR_3DLIGHT);
                self.draw_vline(x + w - 2, y + 1, h - 2, COLOR_3DLIGHT);
            }
        }

        /// Single-pixel etched 3D border used by status bar panes and group boxes.
        pub fn draw_bevel_sunken_thin(&mut self, x: i32, y: i32, w: i32, h: i32) {
            if w < 2 || h < 2 {
                return;
            }
            self.draw_hline(x, y, w, COLOR_3DSHADOW);
            self.draw_vline(x, y, h, COLOR_3DSHADOW);
            self.draw_hline(x, y + h - 1, w, COLOR_3DHIGHLIGHT);
            self.draw_vline(x + w - 1, y, h, COLOR_3DHIGHLIGHT);
        }

        /// Classic etched group box with caption text.
        pub fn draw_group_box(&mut self, x: i32, y: i32, w: i32, h: i32, title: &str) {
            if w < 8 || h < 12 {
                return;
            }
            let top = y + 4;
            let gh = h - 4;
            self.draw_rect_outline(x + 1, top + 1, w - 1, gh - 1, COLOR_3DHIGHLIGHT);
            self.draw_rect_outline(x, top, w - 1, gh - 1, COLOR_3DSHADOW);
            if !title.is_empty() {
                let tw = (title.len() as i32) * 6 + 6;
                self.fill_rect(x + 7, y, tw, 9, COLOR_3DFACE);
                self.draw_text(x + 10, y + 1, title, COLOR_WINDOWTEXT);
            }
        }

        /// Classic 3D pushbutton with centered colored caption.
        pub fn draw_button(&mut self, x: i32, y: i32, w: i32, h: i32, label: &str, text_color: u32) {
            self.fill_rect(x, y, w, h, COLOR_3DFACE);
            self.draw_bevel_raised(x, y, w, h);
            let tw = (label.len() as i32) * 6;
            let tx = x + ((w - tw) / 2).max(2);
            let ty = y + ((h - 7) / 2).max(2);
            self.draw_text(tx, ty, label, text_color);
        }

        /// Bresenham line clipped to an optional rectangle `[cx, cy, cx+cw, cy+ch)`.
        pub fn draw_line_clipped(
            &mut self,
            mut x0: i32,
            mut y0: i32,
            x1: i32,
            y1: i32,
            color: u32,
            clip: (i32, i32, i32, i32),
        ) {
            let (cx0, cy0, cw, ch) = clip;
            let cx1 = cx0 + cw;
            let cy1 = cy0 + ch;
            let dx = (x1 - x0).abs();
            let sx = if x0 < x1 { 1 } else { -1 };
            let dy = -(y1 - y0).abs();
            let sy = if y0 < y1 { 1 } else { -1 };
            let mut err = dx + dy;
            loop {
                if x0 >= cx0 && x0 < cx1 && y0 >= cy0 && y0 < cy1 {
                    self.put_pixel(x0, y0, color);
                }
                if x0 == x1 && y0 == y1 {
                    break;
                }
                let e2 = 2 * err;
                if e2 >= dy {
                    err += dy;
                    x0 += sx;
                }
                if e2 <= dx {
                    err += dx;
                    y0 += sy;
                }
            }
        }

        /// Render text via the shared host TrueType text bridge.
        pub fn draw_text(&mut self, x: i32, y: i32, text: &str, color: u32) {
            let rgba = [
                ((color >> 16) & 0xFF) as u8,
                ((color >> 8) & 0xFF) as u8,
                (color & 0xFF) as u8,
                ((color >> 24) & 0xFF) as u8,
            ];
            crate::ported::text_render::draw_text_rgba32(
                &mut self.pixels,
                self.width as usize,
                x,
                y,
                text,
                rgba,
                crate::ported::text_render::TextStyle::regular(11.0),
                self.width as i32,
            );
        }

        /// Render text clipped to a max pixel width via the shared host TrueType text bridge.
        pub fn draw_text_clipped(
            &mut self,
            x: i32,
            y: i32,
            max_w: i32,
            text: &str,
            color: u32,
        ) {
            if max_w < 5 {
                return;
            }
            let rgba = [
                ((color >> 16) & 0xFF) as u8,
                ((color >> 8) & 0xFF) as u8,
                (color & 0xFF) as u8,
                ((color >> 24) & 0xFF) as u8,
            ];
            crate::ported::text_render::draw_text_rgba32(
                &mut self.pixels,
                self.width as usize,
                x,
                y,
                text,
                rgba,
                crate::ported::text_render::TextStyle::regular(11.0),
                x.saturating_add(max_w).min(self.width as i32),
            );
        }
    }
}

#[cfg(test)]
mod text_bridge_tests {
    use super::gfx::{RgbaCanvas, rgb};

    #[test]
    fn rgba_canvas_text_routes_through_host_truetype_bridge() {
        use std::cell::Cell;
        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
            (text.chars().count() as i32) * 7
        }

        DRAW_CALLS.with(|c| c.set(0));
        let _guard = crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        let mut canvas = RgbaCanvas::new(160, 40, rgb(255, 255, 255));
        canvas.draw_text(4, 4, "Task Manager", rgb(0, 0, 0));
        canvas.draw_text_clipped(4, 18, 80, "Notepad", rgb(0, 0, 0));
        assert_eq!(
            DRAW_CALLS.with(|c| c.get()),
            2,
            "nt51_taskmgr_notepad RgbaCanvas must invoke host TrueType renderer"
        );
    }
}
