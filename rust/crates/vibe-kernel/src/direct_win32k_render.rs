//! Direct Kernel-to-Framebuffer `win32k` Process Draw Engine.
//!
//! Eliminates intermediate display layers between the vibeDOS/NT kernel and
//! window rendering: each `KernelGuiProcess` holds direct `draw_fn` and
//! `wnd_proc_fn` function pointers that execute straight onto the live
//! `&mut [u32]` linear framebuffer via `DirectFramebuffer`.

#![forbid(unsafe_code)]

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

/// Axis-aligned rectangle in framebuffer pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KernelRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl KernelRect {
    #[inline]
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    #[inline]
    pub const fn right(self) -> i32 {
        self.x.saturating_add(self.w)
    }

    #[inline]
    pub const fn bottom(self) -> i32 {
        self.y.saturating_add(self.h)
    }

    #[inline]
    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    #[inline]
    pub const fn contains_point(self, px: i32, py: i32) -> bool {
        !self.is_empty()
            && px >= self.x
            && py >= self.y
            && px < self.right()
            && py < self.bottom()
    }

    #[inline]
    pub fn intersect(self, other: Self) -> Self {
        let x0 = self.x.max(other.x);
        let y0 = self.y.max(other.y);
        let x1 = self.right().min(other.right());
        let y1 = self.bottom().min(other.bottom());
        if x1 <= x0 || y1 <= y0 {
            Self::new(x0, y0, 0, 0)
        } else {
            Self::new(x0, y0, x1 - x0, y1 - y0)
        }
    }

    #[inline]
    pub const fn contains_rect(self, inner: Self) -> bool {
        !self.is_empty()
            && !inner.is_empty()
            && inner.x >= self.x
            && inner.y >= self.y
            && inner.right() <= self.right()
            && inner.bottom() <= self.bottom()
    }

    #[inline]
    pub const fn inset(self, dx: i32, dy: i32) -> Self {
        let nw = self.w.saturating_sub(dx.saturating_mul(2));
        let nh = self.h.saturating_sub(dy.saturating_mul(2));
        Self::new(
            self.x.saturating_add(dx),
            self.y.saturating_add(dy),
            if nw < 0 { 0 } else { nw },
            if nh < 0 { 0 } else { nh },
        )
    }
}

/// Supported Windows shell visual editions and metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsEdition {
    Classic,
    Xp,
    Win7,
    Win10,
    Win11,
}

/// Per-edition UI geometry and palette metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EditionMetrics {
    pub taskbar_height: i32,
    pub titlebar_height: i32,
    pub border_width: i32,
    pub caption_btn_w: i32,
    pub caption_btn_h: i32,
    pub desktop_top: u32,
    pub desktop_bottom: u32,
    pub taskbar_top: u32,
    pub taskbar_bottom: u32,
    pub active_title_top: u32,
    pub active_title_bottom: u32,
    pub inactive_title_top: u32,
    pub inactive_title_bottom: u32,
    pub active_title_text: u32,
    pub inactive_title_text: u32,
    pub window_bg: u32,
    pub frame_border: u32,
    pub glass_tint_argb: u32,
    pub centered_taskbar: bool,
    pub classic_3d_edges: bool,
}

impl WindowsEdition {
    pub const fn metrics(self) -> EditionMetrics {
        match self {
            Self::Classic => EditionMetrics {
                taskbar_height: 28,
                titlebar_height: 20,
                border_width: 3,
                caption_btn_w: 16,
                caption_btn_h: 14,
                desktop_top: 0xFF008080,
                desktop_bottom: 0xFF008080,
                taskbar_top: 0xFFC0C0C0,
                taskbar_bottom: 0xFFC0C0C0,
                active_title_top: 0xFF000080,
                active_title_bottom: 0xFF1084D0,
                inactive_title_top: 0xFF808080,
                inactive_title_bottom: 0xFFB5B5B5,
                active_title_text: 0xFFFFFFFF,
                inactive_title_text: 0xFFD4D0C8,
                window_bg: 0xFFD4D0C8,
                frame_border: 0xFF404040,
                glass_tint_argb: 0x00000000,
                centered_taskbar: false,
                classic_3d_edges: true,
            },
            Self::Xp => EditionMetrics {
                taskbar_height: 30,
                titlebar_height: 26,
                border_width: 3,
                caption_btn_w: 21,
                caption_btn_h: 21,
                desktop_top: 0xFF2B7CE9,
                desktop_bottom: 0xFF4BA83E,
                taskbar_top: 0xFF245EDC,
                taskbar_bottom: 0xFF1941A5,
                active_title_top: 0xFF0A246A,
                active_title_bottom: 0xFF2665E2,
                inactive_title_top: 0xFF7A96DF,
                inactive_title_bottom: 0xFF9DB9EB,
                active_title_text: 0xFFFFFFFF,
                inactive_title_text: 0xFFE6EEFA,
                window_bg: 0xFFECE9D8,
                frame_border: 0xFF003C9D,
                glass_tint_argb: 0x201E64D8,
                centered_taskbar: false,
                classic_3d_edges: true,
            },
            Self::Win7 => EditionMetrics {
                taskbar_height: 40,
                titlebar_height: 28,
                border_width: 4,
                caption_btn_w: 28,
                caption_btn_h: 19,
                desktop_top: 0xFF0E4B8A,
                desktop_bottom: 0xFF1E88C7,
                taskbar_top: 0xFF1B3A5C,
                taskbar_bottom: 0xFF0E233A,
                active_title_top: 0xFF5FA3D8,
                active_title_bottom: 0xFF3373AE,
                inactive_title_top: 0xFFA6C0D8,
                inactive_title_bottom: 0xFF88A5C2,
                active_title_text: 0xFF0A1420,
                inactive_title_text: 0xFF304050,
                window_bg: 0xFFF0F0F0,
                frame_border: 0xFF2D557A,
                glass_tint_argb: 0x6688C4F4,
                centered_taskbar: false,
                classic_3d_edges: false,
            },
            Self::Win10 => EditionMetrics {
                taskbar_height: 40,
                titlebar_height: 30,
                border_width: 1,
                caption_btn_w: 44,
                caption_btn_h: 29,
                desktop_top: 0xFF004E8C,
                desktop_bottom: 0xFF0078D7,
                taskbar_top: 0xFF1A1A1A,
                taskbar_bottom: 0xFF1A1A1A,
                active_title_top: 0xFFFFFFFF,
                active_title_bottom: 0xFFFFFFFF,
                inactive_title_top: 0xFFF2F2F2,
                inactive_title_bottom: 0xFFF2F2F2,
                active_title_text: 0xFF111111,
                inactive_title_text: 0xFF777777,
                window_bg: 0xFFF3F3F3,
                frame_border: 0xFF0078D7,
                glass_tint_argb: 0x18FFFFFF,
                centered_taskbar: false,
                classic_3d_edges: false,
            },
            Self::Win11 => EditionMetrics {
                taskbar_height: 48,
                titlebar_height: 32,
                border_width: 1,
                caption_btn_w: 46,
                caption_btn_h: 31,
                desktop_top: 0xFF0D2B52,
                desktop_bottom: 0xFF2C6EB5,
                taskbar_top: 0xFFE8EEF5,
                taskbar_bottom: 0xFFDCE4EE,
                active_title_top: 0xFFF3F6FA,
                active_title_bottom: 0xFFECEFF4,
                inactive_title_top: 0xFFF7F7F7,
                inactive_title_bottom: 0xFFF7F7F7,
                active_title_text: 0xFF191919,
                inactive_title_text: 0xFF6B6B6B,
                window_bg: 0xFFFAFAFA,
                frame_border: 0xFF9EAAB8,
                glass_tint_argb: 0x28E8F0FA,
                centered_taskbar: true,
                classic_3d_edges: false,
            },
        }
    }
}

/// Direct linear framebuffer wrapper with clip stack and zero intermediate copies.
pub struct DirectFramebuffer<'a> {
    pixels: &'a mut [u32],
    width: u32,
    height: u32,
    stride: u32,
    clip_stack: Vec<KernelRect>,
    draw_calls: u64,
}

impl<'a> DirectFramebuffer<'a> {
    /// Wraps a live `&'a mut [u32]` linear framebuffer directly.
    pub fn new(pixels: &'a mut [u32], width: u32, height: u32) -> Self {
        Self::with_stride(pixels, width, height, width)
    }

    /// Wraps a live `&'a mut [u32]` linear framebuffer with explicit pixel stride.
    pub fn with_stride(pixels: &'a mut [u32], width: u32, height: u32, stride: u32) -> Self {
        let full = KernelRect::new(0, 0, width as i32, height as i32);
        let mut clip_stack = Vec::with_capacity(8);
        clip_stack.push(full);
        Self {
            pixels,
            width,
            height,
            stride: stride.max(width),
            clip_stack,
            draw_calls: 0,
        }
    }

    #[inline]
    pub const fn width(&self) -> u32 {
        self.width
    }

    #[inline]
    pub const fn height(&self) -> u32 {
        self.height
    }

    #[inline]
    pub const fn draw_calls(&self) -> u64 {
        self.draw_calls
    }

    #[inline]
    pub fn clip_rect(&self) -> KernelRect {
        self.clip_stack
            .last()
            .copied()
            .unwrap_or_else(|| KernelRect::new(0, 0, self.width as i32, self.height as i32))
    }

    /// Intersects `rect` with the active clip rectangle and pushes it onto the stack.
    #[inline]
    pub fn push_clip(&mut self, rect: KernelRect) {
        let next = self.clip_rect().intersect(rect);
        self.clip_stack.push(next);
    }

    /// Pops the top clip rectangle, keeping at least the root framebuffer clip.
    #[inline]
    pub fn pop_clip(&mut self) {
        if self.clip_stack.len() > 1 {
            self.clip_stack.pop();
        }
    }

    #[inline]
    pub fn get_pixel(&self, x: i32, y: i32) -> Option<u32> {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return None;
        }
        let idx = (y as usize)
            .saturating_mul(self.stride as usize)
            .saturating_add(x as usize);
        self.pixels.get(idx).copied()
    }

    #[inline]
    pub fn put_pixel(&mut self, x: i32, y: i32, color: u32) {
        let clip = self.clip_rect();
        if !clip.contains_point(x, y) {
            return;
        }
        let idx = (y as usize)
            .saturating_mul(self.stride as usize)
            .saturating_add(x as usize);
        if let Some(slot) = self.pixels.get_mut(idx) {
            *slot = color;
        }
    }

    /// Fills a clipped axis-aligned rectangle with a solid `0xAARRGGBB` color.
    #[inline]
    pub fn fill_rect(&mut self, rect: KernelRect, color: u32) {
        self.draw_calls = self.draw_calls.saturating_add(1);
        let clipped = rect.intersect(self.clip_rect());
        if clipped.is_empty() {
            return;
        }
        let stride = self.stride as usize;
        let x0 = clipped.x as usize;
        let x1 = clipped.right() as usize;
        for y in clipped.y..clipped.bottom() {
            let row_start = (y as usize).saturating_mul(stride);
            let start = row_start.saturating_add(x0);
            let end = row_start.saturating_add(x1);
            if end <= self.pixels.len() {
                self.pixels[start..end].fill(color);
            }
        }
    }

    /// Fills a clipped rectangle with a vertical linear gradient from `top_color` to `bottom_color`.
    #[inline]
    pub fn vgrad_rect(&mut self, rect: KernelRect, top_color: u32, bottom_color: u32) {
        self.draw_calls = self.draw_calls.saturating_add(1);
        let clipped = rect.intersect(self.clip_rect());
        if clipped.is_empty() {
            return;
        }
        let total_h = (rect.h - 1).max(1) as u32;
        let stride = self.stride as usize;
        let x0 = clipped.x as usize;
        let x1 = clipped.right() as usize;

        for y in clipped.y..clipped.bottom() {
            let t = ((y - rect.y).max(0) as u32).min(total_h);
            let row_color = lerp_color(top_color, bottom_color, t, total_h);
            let row_start = (y as usize).saturating_mul(stride);
            let start = row_start.saturating_add(x0);
            let end = row_start.saturating_add(x1);
            if end <= self.pixels.len() {
                self.pixels[start..end].fill(row_color);
            }
        }
    }

    /// Draws a classic Win32 3D beveled edge (raised or sunken) around `rect`.
    #[inline]
    pub fn draw_edge_3d(
        &mut self,
        rect: KernelRect,
        raised: bool,
        light: u32,
        dark: u32,
        inner_light: u32,
        inner_dark: u32,
    ) {
        if rect.w < 2 || rect.h < 2 {
            return;
        }
        let (tl_outer, br_outer, tl_inner, br_inner) = if raised {
            (light, dark, inner_light, inner_dark)
        } else {
            (dark, light, inner_dark, inner_light)
        };

        // Outer border
        self.fill_rect(KernelRect::new(rect.x, rect.y, rect.w, 1), tl_outer);
        self.fill_rect(KernelRect::new(rect.x, rect.y, 1, rect.h), tl_outer);
        self.fill_rect(
            KernelRect::new(rect.x, rect.bottom() - 1, rect.w, 1),
            br_outer,
        );
        self.fill_rect(
            KernelRect::new(rect.right() - 1, rect.y, 1, rect.h),
            br_outer,
        );

        // Inner bevel if large enough
        if rect.w >= 4 && rect.h >= 4 {
            let inner = rect.inset(1, 1);
            self.fill_rect(KernelRect::new(inner.x, inner.y, inner.w, 1), tl_inner);
            self.fill_rect(KernelRect::new(inner.x, inner.y, 1, inner.h), tl_inner);
            self.fill_rect(
                KernelRect::new(inner.x, inner.bottom() - 1, inner.w, 1),
                br_inner,
            );
            self.fill_rect(
                KernelRect::new(inner.right() - 1, inner.y, 1, inner.h),
                br_inner,
            );
        }
    }

    /// Draws a clipped rectangular outline of `thickness` pixels.
    #[inline]
    pub fn draw_rect_outline(&mut self, rect: KernelRect, thickness: i32, color: u32) {
        if rect.is_empty() || thickness <= 0 {
            return;
        }
        let t = thickness.min(rect.w).min(rect.h);
        self.fill_rect(KernelRect::new(rect.x, rect.y, rect.w, t), color);
        self.fill_rect(
            KernelRect::new(rect.x, rect.bottom() - t, rect.w, t),
            color,
        );
        self.fill_rect(KernelRect::new(rect.x, rect.y, t, rect.h), color);
        self.fill_rect(
            KernelRect::new(rect.right() - t, rect.y, t, rect.h),
            color,
        );
    }

    /// Alpha-blends a solid `0xAARRGGBB` color directly over the framebuffer pixels in `rect`.
    #[inline]
    pub fn alpha_blend_rect(&mut self, rect: KernelRect, color_argb: u32) {
        self.draw_calls = self.draw_calls.saturating_add(1);
        let alpha = (color_argb >> 24) & 0xFF;
        if alpha == 0 {
            return;
        }
        if alpha == 255 {
            self.fill_rect(rect, color_argb);
            return;
        }
        let clipped = rect.intersect(self.clip_rect());
        if clipped.is_empty() {
            return;
        }
        let stride = self.stride as usize;
        let x0 = clipped.x as usize;
        let x1 = clipped.right() as usize;
        for y in clipped.y..clipped.bottom() {
            let row_start = (y as usize).saturating_mul(stride);
            let start = row_start.saturating_add(x0);
            let end = row_start.saturating_add(x1);
            if end <= self.pixels.len() {
                for px in &mut self.pixels[start..end] {
                    *px = alpha_blend_pixel(*px, color_argb);
                }
            }
        }
    }

    /// Blits a `src_w x src_h` slice of `0xAARRGGBB` pixels directly onto the framebuffer.
    #[inline]
    pub fn blit_rgba(&mut self, dst_x: i32, dst_y: i32, src_w: u32, src_h: u32, src_rgba: &[u32]) {
        self.draw_calls = self.draw_calls.saturating_add(1);
        if src_w == 0 || src_h == 0 {
            return;
        }
        let dst_rect = KernelRect::new(dst_x, dst_y, src_w as i32, src_h as i32);
        let clipped = dst_rect.intersect(self.clip_rect());
        if clipped.is_empty() {
            return;
        }
        let stride = self.stride as usize;
        let sw = src_w as usize;
        for y in clipped.y..clipped.bottom() {
            let sy = (y - dst_y) as usize;
            let src_row = sy.saturating_mul(sw);
            let dst_row = (y as usize).saturating_mul(stride);
            for x in clipped.x..clipped.right() {
                let sx = (x - dst_x) as usize;
                let Some(&src_px) = src_rgba.get(src_row.saturating_add(sx)) else {
                    continue;
                };
                let a = (src_px >> 24) & 0xFF;
                if a == 0 {
                    continue;
                }
                let dst_idx = dst_row.saturating_add(x as usize);
                if let Some(dst_px) = self.pixels.get_mut(dst_idx) {
                    *dst_px = if a == 255 {
                        src_px
                    } else {
                        alpha_blend_pixel(*dst_px, src_px)
                    };
                }
            }
        }
    }

    /// Draws ASCII text using the built-in 5x7 kernel bitmap font directly onto the framebuffer.
    pub fn draw_text_5x7(&mut self, x: i32, y: i32, text: &str, color: u32) {
        self.draw_calls = self.draw_calls.saturating_add(1);
        let clip = self.clip_rect();
        if clip.is_empty() {
            return;
        }
        let mut cursor_x = x;
        let mut cursor_y = y;
        let stride = self.stride as usize;

        for ch in text.chars() {
            if ch == '\n' {
                cursor_x = x;
                cursor_y = cursor_y.saturating_add(9);
                continue;
            }
            if cursor_x >= clip.right() {
                continue;
            }
            if cursor_x + 5 > clip.x && cursor_y < clip.bottom() && cursor_y + 7 > clip.y {
                let glyph = glyph_5x7(ch);
                for (row_idx, &row_bits) in glyph.iter().enumerate() {
                    let py = cursor_y.saturating_add(row_idx as i32);
                    if py < clip.y || py >= clip.bottom() {
                        continue;
                    }
                    let row_offset = (py as usize).saturating_mul(stride);
                    for col in 0..5 {
                        if (row_bits & (1 << (4 - col))) != 0 {
                            let px = cursor_x.saturating_add(col);
                            if px >= clip.x && px < clip.right() {
                                let idx = row_offset.saturating_add(px as usize);
                                if let Some(slot) = self.pixels.get_mut(idx) {
                                    *slot = color;
                                }
                            }
                        }
                    }
                }
            }
            cursor_x = cursor_x.saturating_add(6);
        }
    }
}

#[inline]
const fn lerp_color(c0: u32, c1: u32, num: u32, den: u32) -> u32 {
    let r0 = (c0 >> 16) & 0xFF;
    let g0 = (c0 >> 8) & 0xFF;
    let b0 = c0 & 0xFF;
    let r1 = (c1 >> 16) & 0xFF;
    let g1 = (c1 >> 8) & 0xFF;
    let b1 = c1 & 0xFF;
    let inv = den.saturating_sub(num);
    let r = (r0 * inv + r1 * num) / den;
    let g = (g0 * inv + g1 * num) / den;
    let b = (b0 * inv + b1 * num) / den;
    0xFF00_0000 | (r << 16) | (g << 8) | b
}

#[inline]
const fn alpha_blend_pixel(dst: u32, src_argb: u32) -> u32 {
    let a = (src_argb >> 24) & 0xFF;
    let inv = 255 - a;
    let sr = (src_argb >> 16) & 0xFF;
    let sg = (src_argb >> 8) & 0xFF;
    let sb = src_argb & 0xFF;
    let dr = (dst >> 16) & 0xFF;
    let dg = (dst >> 8) & 0xFF;
    let db = dst & 0xFF;
    let r = (sr * a + dr * inv) / 255;
    let g = (sg * a + dg * inv) / 255;
    let b = (sb * a + db * inv) / 255;
    0xFF00_0000 | (r << 16) | (g << 8) | b
}

/// Direct kernel window messages dispatched to a process's `wnd_proc_fn`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KernelMsg {
    WmPaint,
    WmMouseMove { x: i32, y: i32, buttons: u32 },
    WmLButtonDown { x: i32, y: i32 },
    WmLButtonUp { x: i32, y: i32 },
    WmKeyDown { vk: u32, scancode: u32 },
    WmChar { ch: char },
    WmSize { w: i32, h: i32 },
    WmDisplayChange { w: u32, h: u32 },
    WmActivate { active: bool },
    WmClose,
}

/// Lightweight read-only process descriptor passed to draw functions (for taskbar & Task Manager).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessSummary {
    pub pid: u32,
    pub image_name: String,
    pub title: String,
    pub hwnd: u32,
    pub active: bool,
    pub minimized: bool,
    pub visible: bool,
    pub is_shell_background: bool,
}

/// Direct draw function pointer stored on each `KernelGuiProcess`.
pub type KernelDrawFn = fn(&KernelDrawCtx<'_>, &mut DirectFramebuffer<'_>);

/// Direct window procedure pointer stored on each `KernelGuiProcess`.
pub type KernelWndProcFn = fn(&mut KernelGuiProcess, KernelMsg) -> isize;

/// Context passed directly from the kernel compositor to each process's `draw_fn`.
pub struct KernelDrawCtx<'a> {
    pub process: &'a KernelGuiProcess,
    pub edition: WindowsEdition,
    pub metrics: EditionMetrics,
    pub screen_w: u32,
    pub screen_h: u32,
    pub frame_index: u64,
    pub cursor_x: i32,
    pub cursor_y: i32,
    pub process_list: &'a [ProcessSummary],
}

/// Kernel `EPROCESS` + `WND` entry with direct draw and message handlers.
pub struct KernelGuiProcess {
    pub pid: u32,
    pub image_name: String,
    pub title: String,
    pub hwnd: u32,
    pub hdc: u32,
    pub z_order: u32,
    pub bounds: KernelRect,
    pub restore_bounds: KernelRect,
    pub client_rect: KernelRect,
    pub visible: bool,
    pub active: bool,
    pub maximized: bool,
    pub minimized: bool,
    pub dirty: bool,
    pub opaque: bool,
    pub is_shell_background: bool,
    pub draw_fn: KernelDrawFn,
    pub wnd_proc_fn: KernelWndProcFn,
    pub text_buffer: String,
    pub last_mouse: (i32, i32),
    pub click_count: u32,
    pub key_count: u32,
    pub paint_count: u32,
    pub display_changes: u32,
    pub custom_tag: u32,
}

impl KernelGuiProcess {
    /// Recomputes `client_rect` from `bounds` and the active edition's chrome metrics.
    pub fn recompute_client_rect(&mut self, metrics: EditionMetrics) {
        if self.is_shell_background {
            self.client_rect = self.bounds;
            return;
        }
        let b = metrics.border_width;
        let top = metrics.titlebar_height + b;
        let w = (self.bounds.w - b * 2).max(0);
        let h = (self.bounds.h - top - b).max(0);
        self.client_rect = KernelRect::new(self.bounds.x + b, self.bounds.y + top, w, h);
    }
}

/// Per-frame telemetry returned by `DirectWin32kKernel::render_frame_direct`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KernelFrameStats {
    pub processes_drawn: usize,
    pub processes_occluded: usize,
    pub draw_calls: u64,
    pub dirty_processes: usize,
}

/// Default kernel `wnd_proc_fn` for standard application windows.
pub fn default_wnd_proc(proc: &mut KernelGuiProcess, msg: KernelMsg) -> isize {
    match msg {
        KernelMsg::WmPaint => {
            proc.paint_count = proc.paint_count.saturating_add(1);
            proc.dirty = false;
            0
        }
        KernelMsg::WmMouseMove { x, y, .. } => {
            proc.last_mouse = (x, y);
            0
        }
        KernelMsg::WmLButtonDown { x, y } => {
            proc.last_mouse = (x, y);
            proc.click_count = proc.click_count.saturating_add(1);
            proc.dirty = true;
            0
        }
        KernelMsg::WmLButtonUp { x, y } => {
            proc.last_mouse = (x, y);
            0
        }
        KernelMsg::WmKeyDown { vk, .. } => {
            proc.key_count = proc.key_count.saturating_add(1);
            if vk == 0x08 {
                proc.text_buffer.pop();
            } else if vk == 0x0D {
                proc.text_buffer.push('\n');
            }
            proc.dirty = true;
            0
        }
        KernelMsg::WmChar { ch } => {
            if !ch.is_control() {
                proc.text_buffer.push(ch);
                proc.dirty = true;
            }
            0
        }
        KernelMsg::WmSize { w, h } => {
            proc.bounds.w = w;
            proc.bounds.h = h;
            proc.dirty = true;
            0
        }
        KernelMsg::WmDisplayChange { .. } => {
            proc.display_changes = proc.display_changes.saturating_add(1);
            proc.dirty = true;
            0
        }
        KernelMsg::WmActivate { active } => {
            proc.active = active;
            proc.dirty = true;
            0
        }
        KernelMsg::WmClose => {
            proc.visible = false;
            proc.dirty = true;
            0
        }
    }
}

/// Default kernel `wnd_proc_fn` for `explorer.exe` desktop/taskbar surface.
pub fn desktop_wnd_proc(proc: &mut KernelGuiProcess, msg: KernelMsg) -> isize {
    match msg {
        KernelMsg::WmDisplayChange { w, h } => {
            proc.bounds = KernelRect::new(0, 0, w as i32, h as i32);
            proc.client_rect = proc.bounds;
            proc.display_changes = proc.display_changes.saturating_add(1);
            proc.dirty = true;
            0
        }
        _ => default_wnd_proc(proc, msg),
    }
}

/// Direct kernel DWM / window chrome renderer (per-edition title bar, border, caption buttons).
pub fn draw_dwm_glass_chrome(ctx: &KernelDrawCtx<'_>, fb: &mut DirectFramebuffer<'_>) {
    let r = ctx.process.bounds;
    let m = ctx.metrics;
    if r.is_empty() {
        return;
    }

    // Outer frame fill & border
    fb.fill_rect(r, m.window_bg);
    if m.classic_3d_edges {
        fb.draw_edge_3d(r, true, 0xFFFFFFFF, 0xFF404040, 0xFFDFDFDF, 0xFF808080);
    } else {
        fb.draw_rect_outline(r, m.border_width.max(1), m.frame_border);
    }

    // Title bar
    let tb = KernelRect::new(
        r.x + m.border_width,
        r.y + m.border_width,
        (r.w - m.border_width * 2).max(0),
        m.titlebar_height,
    );
    let (top_c, bot_c, txt_c) = if ctx.process.active {
        (m.active_title_top, m.active_title_bottom, m.active_title_text)
    } else {
        (
            m.inactive_title_top,
            m.inactive_title_bottom,
            m.inactive_title_text,
        )
    };
    fb.vgrad_rect(tb, top_c, bot_c);

    // Subtle glass / mica highlight strip on Aero/Win11
    if (m.glass_tint_argb >> 24) != 0 {
        let strip = KernelRect::new(tb.x, tb.y, tb.w, (tb.h / 2).max(1));
        fb.alpha_blend_rect(strip, m.glass_tint_argb);
    }

    // Title text
    let title_y = tb.y + (tb.h - 7).max(0) / 2;
    fb.draw_text_5x7(tb.x + 8, title_y, &ctx.process.title, txt_c);

    // Caption buttons: Close (X), Maximize ([]), Minimize (_)
    let btn_y = tb.y + (tb.h - m.caption_btn_h).max(0) / 2;
    let close_x = tb.right() - m.caption_btn_w - 2;
    let max_x = close_x - m.caption_btn_w - 2;
    let min_x = max_x - m.caption_btn_w - 2;

    let close_rect = KernelRect::new(close_x, btn_y, m.caption_btn_w, m.caption_btn_h);
    let max_rect = KernelRect::new(max_x, btn_y, m.caption_btn_w, m.caption_btn_h);
    let min_rect = KernelRect::new(min_x, btn_y, m.caption_btn_w, m.caption_btn_h);

    let (btn_bg, close_bg, glyph_c) = match ctx.edition {
        WindowsEdition::Classic => (0xFFC0C0C0, 0xFFC0C0C0, 0xFF000000),
        WindowsEdition::Xp => (0xFF2B6CE6, 0xFFD94A38, 0xFFFFFFFF),
        WindowsEdition::Win7 => (0xFF4C89C2, 0xFFC84A3A, 0xFFFFFFFF),
        WindowsEdition::Win10 | WindowsEdition::Win11 => (0xFFE5E5E5, 0xFFE81123, 0xFF111111),
    };

    for (rect, label, bg, fg) in [
        (min_rect, "_", btn_bg, glyph_c),
        (max_rect, "O", btn_bg, glyph_c),
        (
            close_rect,
            "X",
            close_bg,
            if matches!(ctx.edition, WindowsEdition::Classic) {
                0xFF000000
            } else {
                0xFFFFFFFF
            },
        ),
    ] {
        if rect.x > tb.x + 12 {
            fb.fill_rect(rect, bg);
            if m.classic_3d_edges {
                fb.draw_edge_3d(rect, true, 0xFFFFFFFF, 0xFF404040, 0xFFDFDFDF, 0xFF808080);
            }
            let gx = rect.x + (rect.w - 5).max(0) / 2;
            let gy = rect.y + (rect.h - 7).max(0) / 2;
            fb.draw_text_5x7(gx, gy, label, fg);
        }
    }
}

/// Direct kernel `explorer.exe` desktop wallpaper, icons, and taskbar renderer.
pub fn draw_explorer_desktop_taskbar(ctx: &KernelDrawCtx<'_>, fb: &mut DirectFramebuffer<'_>) {
    let m = ctx.metrics;
    let w = ctx.screen_w as i32;
    let h = ctx.screen_h as i32;
    let work_h = (h - m.taskbar_height).max(0);

    // Desktop wallpaper
    fb.vgrad_rect(
        KernelRect::new(0, 0, w, work_h),
        m.desktop_top,
        m.desktop_bottom,
    );

    // Standard desktop icons (Computer, Documents, Recycle Bin)
    let icons = [
        (16, 16, 0xFF5BA4E6, "Computer"),
        (16, 84, 0xFFF2C94C, "Documents"),
        (16, 152, 0xFF9EB4C8, "Recycle Bin"),
    ];
    for (ix, iy, color, label) in icons {
        if iy + 52 <= work_h {
            fb.fill_rect(KernelRect::new(ix + 10, iy, 28, 28), color);
            fb.draw_rect_outline(KernelRect::new(ix + 10, iy, 28, 28), 1, 0xFFFFFFFF);
            fb.draw_text_5x7(ix, iy + 34, label, 0xFFFFFFFF);
        }
    }

    // Taskbar
    let tb = KernelRect::new(0, work_h, w, m.taskbar_height);
    fb.vgrad_rect(tb, m.taskbar_top, m.taskbar_bottom);
    if m.classic_3d_edges {
        fb.fill_rect(KernelRect::new(0, work_h, w, 1), 0xFFFFFFFF);
    }

    // Start button
    let start_w = match ctx.edition {
        WindowsEdition::Classic => 58,
        WindowsEdition::Xp => 82,
        WindowsEdition::Win7 | WindowsEdition::Win10 | WindowsEdition::Win11 => 42,
    };
    let start_h = (m.taskbar_height - 6).max(16);
    let start_y = work_h + (m.taskbar_height - start_h) / 2;

    let app_windows: Vec<&ProcessSummary> = ctx
        .process_list
        .iter()
        .filter(|p| p.visible && !p.is_shell_background)
        .collect();

    let btn_w = if m.centered_taskbar { 38 } else { 112 };
    let total_group_w = start_w + 8 + (app_windows.len() as i32) * (btn_w + 4);
    let start_x = if m.centered_taskbar {
        ((w - total_group_w) / 2).max(8)
    } else {
        4
    };

    let start_rect = KernelRect::new(start_x, start_y, start_w, start_h);
    let (start_bg, start_fg, start_label) = match ctx.edition {
        WindowsEdition::Classic => (0xFFC0C0C0, 0xFF000000, "Start"),
        WindowsEdition::Xp => (0xFF3A9D23, 0xFFFFFFFF, "start"),
        WindowsEdition::Win7 => (0xFF1F6CC7, 0xFFFFFFFF, "Win"),
        WindowsEdition::Win10 => (0xFF2B2B2B, 0xFFFFFFFF, "Win"),
        WindowsEdition::Win11 => (0xFF0078D4, 0xFFFFFFFF, "Win"),
    };
    fb.fill_rect(start_rect, start_bg);
    if m.classic_3d_edges {
        fb.draw_edge_3d(
            start_rect,
            true,
            0xFFFFFFFF,
            0xFF404040,
            0xFFDFDFDF,
            0xFF808080,
        );
    }
    fb.draw_text_5x7(
        start_rect.x + 8,
        start_rect.y + (start_rect.h - 7).max(0) / 2,
        start_label,
        start_fg,
    );

    // Running window taskbar buttons
    let mut tx = start_rect.right() + 6;
    let tray_x = (w - 72).max(tx);
    for win in app_windows {
        if tx + btn_w > tray_x {
            break;
        }
        let b_rect = KernelRect::new(tx, start_y, btn_w, start_h);
        let b_bg = if win.active {
            match ctx.edition {
                WindowsEdition::Classic => 0xFFE0E0E0,
                WindowsEdition::Xp => 0xFF1B459D,
                WindowsEdition::Win7 => 0xFF3E78B5,
                WindowsEdition::Win10 => 0xFF3B3B3B,
                WindowsEdition::Win11 => 0xFFFFFFFF,
            }
        } else {
            match ctx.edition {
                WindowsEdition::Classic => 0xFFC0C0C0,
                WindowsEdition::Xp => 0xFF3C7CE6,
                WindowsEdition::Win7 => 0xFF284B70,
                WindowsEdition::Win10 => 0xFF242424,
                WindowsEdition::Win11 => 0xFFD5DFEA,
            }
        };
        let b_fg = if matches!(ctx.edition, WindowsEdition::Classic | WindowsEdition::Win11) {
            0xFF111111
        } else {
            0xFFFFFFFF
        };
        fb.fill_rect(b_rect, b_bg);
        if m.classic_3d_edges {
            fb.draw_edge_3d(
                b_rect,
                !win.active,
                0xFFFFFFFF,
                0xFF404040,
                0xFFDFDFDF,
                0xFF808080,
            );
        }
        let max_chars = ((btn_w - 8) / 6).max(1) as usize;
        let short_label: String = win.title.chars().take(max_chars).collect();
        fb.draw_text_5x7(
            b_rect.x + 4,
            b_rect.y + (b_rect.h - 7).max(0) / 2,
            &short_label,
            b_fg,
        );
        tx += btn_w + 4;
    }

    // System tray & clock
    let tray_rect = KernelRect::new(w - 66, start_y, 62, start_h);
    let tray_fg = if matches!(ctx.edition, WindowsEdition::Classic | WindowsEdition::Win11) {
        0xFF111111
    } else {
        0xFFFFFFFF
    };
    if m.classic_3d_edges {
        fb.draw_edge_3d(
            tray_rect,
            false,
            0xFFFFFFFF,
            0xFF808080,
            0xFFDFDFDF,
            0xFF808080,
        );
    }
    fb.draw_text_5x7(
        tray_rect.x + 12,
        tray_rect.y + (tray_rect.h - 7).max(0) / 2,
        "12:00",
        tray_fg,
    );
}

/// Direct kernel `explorer.exe` File Explorer window renderer.
pub fn draw_explorer_window(ctx: &KernelDrawCtx<'_>, fb: &mut DirectFramebuffer<'_>) {
    draw_dwm_glass_chrome(ctx, fb);
    let c = ctx.process.client_rect;
    if c.is_empty() {
        return;
    }
    fb.fill_rect(c, 0xFFFFFFFF);

    // Address bar
    let addr = KernelRect::new(c.x + 4, c.y + 4, (c.w - 8).max(0), 22);
    fb.fill_rect(addr, 0xFFF4F6F9);
    fb.draw_rect_outline(addr, 1, 0xFFB8C2CC);
    fb.draw_text_5x7(addr.x + 6, addr.y + 7, "C:\\Windows\\System32", 0xFF111111);

    // Navigation pane + file list
    let nav_w = (c.w / 4).clamp(80, 160);
    let body_y = addr.bottom() + 4;
    let body_h = (c.bottom() - body_y - 4).max(0);
    let nav = KernelRect::new(c.x + 4, body_y, nav_w, body_h);
    fb.fill_rect(nav, 0xFFF7F9FC);
    fb.draw_rect_outline(nav, 1, 0xFFD8DEE6);
    for (i, item) in ["Desktop", "Documents", "Local Disk (C:)", "Windows"]
        .iter()
        .enumerate()
    {
        fb.draw_text_5x7(nav.x + 8, nav.y + 8 + (i as i32) * 16, item, 0xFF202020);
    }

    let list_x = nav.right() + 8;
    for (i, entry) in [
        "ntoskrnl.exe",
        "win32k.sys",
        "kernel32.dll",
        "user32.dll",
        "gdi32.dll",
        "explorer.exe",
    ]
    .iter()
    .enumerate()
    {
        let row_y = body_y + 8 + (i as i32) * 16;
        if row_y + 8 < c.bottom() {
            fb.draw_text_5x7(list_x, row_y, entry, 0xFF101010);
        }
    }
}

/// Direct kernel `notepad.exe` renderer.
pub fn draw_notepad_window(ctx: &KernelDrawCtx<'_>, fb: &mut DirectFramebuffer<'_>) {
    draw_dwm_glass_chrome(ctx, fb);
    let c = ctx.process.client_rect;
    if c.is_empty() {
        return;
    }
    // Menu bar
    let menu = KernelRect::new(c.x, c.y, c.w, 20);
    fb.fill_rect(menu, 0xFFF0F0F0);
    fb.fill_rect(KernelRect::new(c.x, menu.bottom() - 1, c.w, 1), 0xFFD0D0D0);
    fb.draw_text_5x7(menu.x + 6, menu.y + 6, "File  Edit  Format  View  Help", 0xFF111111);

    // Editor canvas
    let editor = KernelRect::new(c.x, menu.bottom(), c.w, (c.h - menu.h).max(0));
    fb.fill_rect(editor, 0xFFFFFFFF);
    let body = if ctx.process.text_buffer.is_empty() {
        "Ready."
    } else {
        ctx.process.text_buffer.as_str()
    };
    fb.push_clip(editor.inset(4, 4));
    fb.draw_text_5x7(editor.x + 6, editor.y + 6, body, 0xFF000000);
    fb.pop_clip();
}

/// Direct kernel `taskmgr.exe` renderer displaying live processes from `KernelDrawCtx`.
pub fn draw_taskmgr_window(ctx: &KernelDrawCtx<'_>, fb: &mut DirectFramebuffer<'_>) {
    draw_dwm_glass_chrome(ctx, fb);
    let c = ctx.process.client_rect;
    if c.is_empty() {
        return;
    }
    fb.fill_rect(c, 0xFFFFFFFF);

    // Tab strip
    let tabs = KernelRect::new(c.x, c.y, c.w, 22);
    fb.fill_rect(tabs, 0xFFEFEFEF);
    fb.draw_text_5x7(tabs.x + 8, tabs.y + 7, "Processes   Performance   Services", 0xFF111111);

    // Column header
    let hdr = KernelRect::new(c.x, tabs.bottom(), c.w, 20);
    fb.fill_rect(hdr, 0xFFE2E8F0);
    fb.draw_text_5x7(hdr.x + 8, hdr.y + 6, "Image Name        PID    HWND    State", 0xFF111111);

    // Live process rows
    let mut row_y = hdr.bottom() + 4;
    for (idx, p) in ctx.process_list.iter().enumerate() {
        if row_y + 14 > c.bottom() {
            break;
        }
        if idx % 2 == 1 {
            fb.fill_rect(KernelRect::new(c.x, row_y - 2, c.w, 14), 0xFFF8FAFC);
        }
        let state = if p.active {
            "Active"
        } else if p.minimized {
            "Min"
        } else if p.visible {
            "Running"
        } else {
            "Hidden"
        };
        let line = format!("{:<16} {:>4}   0x{:04X}  {}", p.image_name, p.pid, p.hwnd, state);
        fb.draw_text_5x7(c.x + 8, row_y, &line, 0xFF111111);
        row_y += 14;
    }
}

/// Direct kernel `cmd.exe` console renderer.
pub fn draw_cmd_window(ctx: &KernelDrawCtx<'_>, fb: &mut DirectFramebuffer<'_>) {
    draw_dwm_glass_chrome(ctx, fb);
    let c = ctx.process.client_rect;
    if c.is_empty() {
        return;
    }
    fb.fill_rect(c, 0xFF0C0C0C);
    fb.push_clip(c.inset(4, 4));
    fb.draw_text_5x7(c.x + 6, c.y + 6, "Microsoft Windows [Version 10.0.26100]", 0xFFCCCCCC);
    let prompt = format!("C:\\Windows\\System32>{}", ctx.process.text_buffer);
    fb.draw_text_5x7(c.x + 6, c.y + 20, &prompt, 0xFFF2F2F2);
    fb.pop_clip();
}

/// Direct kernel `calc.exe` renderer.
pub fn draw_calc_window(ctx: &KernelDrawCtx<'_>, fb: &mut DirectFramebuffer<'_>) {
    draw_dwm_glass_chrome(ctx, fb);
    let c = ctx.process.client_rect;
    if c.is_empty() {
        return;
    }
    fb.fill_rect(c, 0xFFF3F3F3);

    // Numeric display
    let disp = KernelRect::new(c.x + 8, c.y + 8, (c.w - 16).max(0), 32);
    fb.fill_rect(disp, 0xFFFFFFFF);
    fb.draw_rect_outline(disp, 1, 0xFF999999);
    let val = if ctx.process.text_buffer.is_empty() {
        "0"
    } else {
        ctx.process.text_buffer.as_str()
    };
    fb.draw_text_5x7(disp.x + 8, disp.y + 12, val, 0xFF111111);

    // 4x4 keypad
    let keys = [
        ["7", "8", "9", "/"],
        ["4", "5", "6", "*"],
        ["1", "2", "3", "-"],
        ["0", "C", "=", "+"],
    ];
    let grid_y = disp.bottom() + 8;
    let avail_w = (c.w - 16).max(16);
    let avail_h = (c.bottom() - grid_y - 8).max(16);
    let cell_w = (avail_w - 12) / 4;
    let cell_h = (avail_h - 12) / 4;
    for (r, row) in keys.iter().enumerate() {
        for (col, key) in row.iter().enumerate() {
            let kx = c.x + 8 + (col as i32) * (cell_w + 4);
            let ky = grid_y + (r as i32) * (cell_h + 4);
            let kr = KernelRect::new(kx, ky, cell_w.max(12), cell_h.max(12));
            fb.fill_rect(kr, 0xFFE5E5E5);
            fb.draw_rect_outline(kr, 1, 0xFFB0B0B0);
            fb.draw_text_5x7(
                kr.x + (kr.w - 5).max(0) / 2,
                kr.y + (kr.h - 7).max(0) / 2,
                key,
                0xFF111111,
            );
        }
    }
}

/// Direct kernel `mspaint.exe` renderer.
pub fn draw_paint_window(ctx: &KernelDrawCtx<'_>, fb: &mut DirectFramebuffer<'_>) {
    draw_dwm_glass_chrome(ctx, fb);
    let c = ctx.process.client_rect;
    if c.is_empty() {
        return;
    }
    // Toolbar + palette
    let bar = KernelRect::new(c.x, c.y, c.w, 28);
    fb.fill_rect(bar, 0xFFECECEC);
    let palette = [
        0xFF000000, 0xFF808080, 0xFFC00000, 0xFFFF8000, 0xFFFFFF00, 0xFF008000, 0xFF0080FF,
        0xFF8000FF,
    ];
    for (i, &swatch) in palette.iter().enumerate() {
        let sx = bar.x + 8 + (i as i32) * 20;
        let sr = KernelRect::new(sx, bar.y + 6, 16, 16);
        fb.fill_rect(sr, swatch);
        fb.draw_rect_outline(sr, 1, 0xFF404040);
    }

    // White drawing canvas
    let canvas = KernelRect::new(c.x + 6, bar.bottom() + 6, (c.w - 12).max(0), (c.h - bar.h - 12).max(0));
    fb.fill_rect(canvas, 0xFFFFFFFF);
    fb.draw_rect_outline(canvas, 1, 0xFFAAAAAA);
}

/// Direct zero-layer `win32k` kernel compositor & process table.
pub struct DirectWin32kKernel {
    processes: Vec<KernelGuiProcess>,
    edition: WindowsEdition,
    screen_w: u32,
    screen_h: u32,
    next_pid: u32,
    next_hwnd: u32,
    next_hdc: u32,
    next_z: u32,
    frame_index: u64,
    cursor_x: i32,
    cursor_y: i32,
}

impl DirectWin32kKernel {
    /// Creates an empty `DirectWin32kKernel` for the given edition and display dimensions.
    pub fn new(edition: WindowsEdition, screen_w: u32, screen_h: u32) -> Self {
        Self {
            processes: Vec::new(),
            edition,
            screen_w,
            screen_h,
            next_pid: 4,
            next_hwnd: 0x0001_0000,
            next_hdc: 0x0101_0000,
            next_z: 1,
            frame_index: 0,
            cursor_x: (screen_w / 2) as i32,
            cursor_y: (screen_h / 2) as i32,
        }
    }

    /// Creates a `DirectWin32kKernel` with `explorer.exe` desktop/taskbar already spawned.
    pub fn with_default_shell(edition: WindowsEdition, screen_w: u32, screen_h: u32) -> Self {
        let mut kernel = Self::new(edition, screen_w, screen_h);
        kernel.spawn_shell_desktop();
        kernel
    }

    #[inline]
    pub const fn edition(&self) -> WindowsEdition {
        self.edition
    }

    #[inline]
    pub const fn screen_size(&self) -> (u32, u32) {
        (self.screen_w, self.screen_h)
    }

    #[inline]
    pub fn processes(&self) -> &[KernelGuiProcess] {
        &self.processes
    }

    /// Switches the active Windows edition and recomputes every process's client geometry.
    pub fn set_edition(&mut self, edition: WindowsEdition) {
        self.edition = edition;
        let metrics = edition.metrics();
        for proc in &mut self.processes {
            proc.recompute_client_rect(metrics);
            proc.dirty = true;
        }
    }

    /// Spawns the `explorer.exe` shell desktop and taskbar surface at z-order 0.
    pub fn spawn_shell_desktop(&mut self) -> u32 {
        let pid = self.alloc_pid();
        let hwnd = self.alloc_hwnd();
        let hdc = self.alloc_hdc();
        let full = KernelRect::new(0, 0, self.screen_w as i32, self.screen_h as i32);
        self.processes.push(KernelGuiProcess {
            pid,
            image_name: "explorer.exe".to_string(),
            title: "Desktop".to_string(),
            hwnd,
            hdc,
            z_order: 0,
            bounds: full,
            restore_bounds: full,
            client_rect: full,
            visible: true,
            active: false,
            maximized: false,
            minimized: false,
            dirty: true,
            opaque: true,
            is_shell_background: true,
            draw_fn: draw_explorer_desktop_taskbar,
            wnd_proc_fn: desktop_wnd_proc,
            text_buffer: String::new(),
            last_mouse: (0, 0),
            click_count: 0,
            key_count: 0,
            paint_count: 0,
            display_changes: 0,
            custom_tag: 0,
        });
        pid
    }

    /// Registers a custom kernel GUI process with explicit `draw_fn` and `wnd_proc_fn`.
    pub fn spawn_process(
        &mut self,
        image_name: &str,
        title: &str,
        bounds: KernelRect,
        draw_fn: KernelDrawFn,
        wnd_proc_fn: KernelWndProcFn,
    ) -> u32 {
        let pid = self.alloc_pid();
        let hwnd = self.alloc_hwnd();
        let hdc = self.alloc_hdc();
        let z_order = self.alloc_z();
        let metrics = self.edition.metrics();

        for p in &mut self.processes {
            if p.active {
                p.active = false;
                (p.wnd_proc_fn)(p, KernelMsg::WmActivate { active: false });
            }
        }

        let mut proc = KernelGuiProcess {
            pid,
            image_name: image_name.to_string(),
            title: title.to_string(),
            hwnd,
            hdc,
            z_order,
            bounds,
            restore_bounds: bounds,
            client_rect: KernelRect::default(),
            visible: true,
            active: true,
            maximized: false,
            minimized: false,
            dirty: true,
            opaque: true,
            is_shell_background: false,
            draw_fn,
            wnd_proc_fn,
            text_buffer: String::new(),
            last_mouse: (0, 0),
            click_count: 0,
            key_count: 0,
            paint_count: 0,
            display_changes: 0,
            custom_tag: 0,
        };
        proc.recompute_client_rect(metrics);
        self.processes.push(proc);
        pid
    }

    /// Spawns a built-in Windows process by image name (`explorer.exe`, `dwm.exe`,
    /// `notepad.exe`, `taskmgr.exe`, `cmd.exe`, `calc.exe`, `mspaint.exe`, `regedit.exe`,
    /// `wordpad.exe`, `control.exe`).
    pub fn spawn_builtin(&mut self, image_name: &str, bounds: KernelRect) -> u32 {
        let lower = image_name.to_ascii_lowercase();
        let (title, draw_fn, opaque): (&str, KernelDrawFn, bool) = match lower.as_str() {
            "explorer.exe" => ("File Explorer", draw_explorer_window, true),
            "dwm.exe" => ("Desktop Window Manager", draw_dwm_glass_chrome, false),
            "notepad.exe" => ("Untitled - Notepad", draw_notepad_window, true),
            "taskmgr.exe" => ("Windows Task Manager", draw_taskmgr_window, true),
            "cmd.exe" => ("Command Prompt", draw_cmd_window, true),
            "calc.exe" => ("Calculator", draw_calc_window, true),
            "mspaint.exe" => ("untitled - Paint", draw_paint_window, true),
            "regedit.exe" => ("Registry Editor", draw_explorer_window, true),
            "wordpad.exe" => ("Document - WordPad", draw_notepad_window, true),
            "control.exe" => ("Control Panel", draw_explorer_window, true),
            _ => (image_name, draw_dwm_glass_chrome, true),
        };
        let pid = self.spawn_process(image_name, title, bounds, draw_fn, default_wnd_proc);
        if let Some(p) = self.get_process_mut(pid) {
            p.opaque = opaque;
        }
        pid
    }

    pub fn kill_process(&mut self, pid: u32) -> bool {
        let before = self.processes.len();
        self.processes.retain(|p| p.pid != pid);
        self.processes.len() != before
    }

    pub fn get_process(&self, pid: u32) -> Option<&KernelGuiProcess> {
        self.processes.iter().find(|p| p.pid == pid)
    }

    pub fn get_process_mut(&mut self, pid: u32) -> Option<&mut KernelGuiProcess> {
        self.processes.iter_mut().find(|p| p.pid == pid)
    }

    pub fn find_by_hwnd(&self, hwnd: u32) -> Option<&KernelGuiProcess> {
        self.processes.iter().find(|p| p.hwnd == hwnd)
    }

    /// Brings a process window to the front and activates it.
    pub fn bring_to_front(&mut self, pid: u32) -> bool {
        if !self.processes.iter().any(|p| p.pid == pid && !p.is_shell_background) {
            return false;
        }
        let top_z = self.alloc_z();
        for p in &mut self.processes {
            if p.pid == pid {
                p.z_order = top_z;
                p.minimized = false;
                if !p.active {
                    p.active = true;
                    (p.wnd_proc_fn)(p, KernelMsg::WmActivate { active: true });
                }
                p.dirty = true;
            } else if p.active {
                p.active = false;
                (p.wnd_proc_fn)(p, KernelMsg::WmActivate { active: false });
            }
        }
        true
    }

    /// Maximizes a process window to the current work area (excluding taskbar).
    pub fn maximize_process(&mut self, pid: u32) -> bool {
        let metrics = self.edition.metrics();
        let work_h = (self.screen_h as i32 - metrics.taskbar_height).max(0);
        let work = KernelRect::new(0, 0, self.screen_w as i32, work_h);
        if let Some(p) = self.get_process_mut(pid) {
            if !p.maximized {
                p.restore_bounds = p.bounds;
            }
            p.maximized = true;
            p.minimized = false;
            p.bounds = work;
            p.recompute_client_rect(metrics);
            (p.wnd_proc_fn)(p, KernelMsg::WmSize { w: work.w, h: work.h });
            p.dirty = true;
            true
        } else {
            false
        }
    }

    /// Minimizes a process window.
    pub fn minimize_process(&mut self, pid: u32) -> bool {
        if let Some(p) = self.get_process_mut(pid) {
            p.minimized = true;
            p.active = false;
            p.dirty = true;
            true
        } else {
            false
        }
    }

    /// Instant display resize: broadcasts `WM_DISPLAYCHANGE` directly to every process's
    /// `wnd_proc_fn` and re-clamps / re-maximizes windows in place.
    pub fn resize_display(&mut self, w: u32, h: u32) {
        self.screen_w = w;
        self.screen_h = h;
        let metrics = self.edition.metrics();
        let work_h = (h as i32 - metrics.taskbar_height).max(0);
        let screen_w_i = w as i32;

        for p in &mut self.processes {
            (p.wnd_proc_fn)(p, KernelMsg::WmDisplayChange { w, h });
            if p.is_shell_background {
                p.bounds = KernelRect::new(0, 0, screen_w_i, h as i32);
                p.client_rect = p.bounds;
            } else if p.maximized {
                p.bounds = KernelRect::new(0, 0, screen_w_i, work_h);
                p.recompute_client_rect(metrics);
                (p.wnd_proc_fn)(
                    p,
                    KernelMsg::WmSize {
                        w: p.bounds.w,
                        h: p.bounds.h,
                    },
                );
            } else {
                // Clamp window inside new display so title bar remains reachable.
                let max_x = (screen_w_i - 40).max(0);
                let max_y = (work_h - metrics.titlebar_height).max(0);
                p.bounds.x = p.bounds.x.clamp(0, max_x);
                p.bounds.y = p.bounds.y.clamp(0, max_y);
                if p.bounds.w > screen_w_i {
                    p.bounds.w = screen_w_i;
                }
                if p.bounds.h > work_h && work_h > 0 {
                    p.bounds.h = work_h;
                }
                p.recompute_client_rect(metrics);
            }
            p.dirty = true;
        }
    }

    /// Sends a `KernelMsg` directly to a process's `wnd_proc_fn`.
    pub fn dispatch_message(&mut self, pid: u32, msg: KernelMsg) -> Option<isize> {
        let p = self.get_process_mut(pid)?;
        Some((p.wnd_proc_fn)(p, msg))
    }

    /// Hit-tests topmost visible window at `(x, y)` and dispatches `WM_MOUSEMOVE` directly.
    pub fn route_mouse_move(&mut self, x: i32, y: i32, buttons: u32) -> Option<u32> {
        self.cursor_x = x;
        self.cursor_y = y;
        let pid = self.hit_test_pid(x, y)?;
        self.dispatch_message(pid, KernelMsg::WmMouseMove { x, y, buttons });
        Some(pid)
    }

    /// Hit-tests topmost visible window at `(x, y)`, activates it, and dispatches `WM_LBUTTONDOWN`.
    pub fn route_mouse_down(&mut self, x: i32, y: i32) -> Option<u32> {
        self.cursor_x = x;
        self.cursor_y = y;
        let pid = self.hit_test_pid(x, y)?;
        let is_bg = self
            .get_process(pid)
            .map(|p| p.is_shell_background)
            .unwrap_or(false);
        if !is_bg {
            self.bring_to_front(pid);
        }
        self.dispatch_message(pid, KernelMsg::WmLButtonDown { x, y });
        Some(pid)
    }

    /// Dispatches `WM_KEYDOWN` directly to the currently active process's `wnd_proc_fn`.
    pub fn route_key_down(&mut self, vk: u32, scancode: u32) -> Option<u32> {
        let pid = self.active_pid()?;
        self.dispatch_message(pid, KernelMsg::WmKeyDown { vk, scancode });
        Some(pid)
    }

    /// Dispatches `WM_CHAR` directly to the currently active process's `wnd_proc_fn`.
    pub fn route_char(&mut self, ch: char) -> Option<u32> {
        let pid = self.active_pid()?;
        self.dispatch_message(pid, KernelMsg::WmChar { ch });
        Some(pid)
    }

    /// Direct zero-layer kernel frame compositor.
    ///
    /// Performs front-to-back opaque occlusion culling, sorts visible processes by `z_order`,
    /// and invokes `(proc.draw_fn)(&ctx, &mut direct_fb)` straight onto `fb`.
    pub fn render_frame_direct(&mut self, fb: &mut [u32], w: u32, h: u32) -> KernelFrameStats {
        if w != self.screen_w || h != self.screen_h {
            self.resize_display(w, h);
        }
        self.frame_index = self.frame_index.saturating_add(1);

        let screen_rect = KernelRect::new(0, 0, w as i32, h as i32);

        // Collect visible, non-minimized process indices sorted back-to-front by z_order.
        let mut order: Vec<usize> = self
            .processes
            .iter()
            .enumerate()
            .filter(|(_, p)| p.visible && !p.minimized && !p.bounds.intersect(screen_rect).is_empty())
            .map(|(i, _)| i)
            .collect();
        order.sort_by_key(|&i| (self.processes[i].z_order, self.processes[i].pid));

        let dirty_processes = order.iter().filter(|&&i| self.processes[i].dirty).count();

        // Front-to-back opaque occlusion culling.
        let mut occluders: Vec<KernelRect> = Vec::with_capacity(order.len());
        let mut occluded_flags = Vec::with_capacity(order.len());
        occluded_flags.resize(order.len(), false);

        for pos in (0..order.len()).rev() {
            let p = &self.processes[order[pos]];
            let visible_bounds = p.bounds.intersect(screen_rect);
            let is_occluded = occluders.iter().any(|occ| occ.contains_rect(visible_bounds));
            occluded_flags[pos] = is_occluded;
            if p.opaque && !visible_bounds.is_empty() {
                occluders.push(visible_bounds);
            }
        }

        // Snapshot process summaries for taskbar and Task Manager.
        let summaries: Vec<ProcessSummary> = self
            .processes
            .iter()
            .map(|p| ProcessSummary {
                pid: p.pid,
                image_name: p.image_name.clone(),
                title: p.title.clone(),
                hwnd: p.hwnd,
                active: p.active,
                minimized: p.minimized,
                visible: p.visible,
                is_shell_background: p.is_shell_background,
            })
            .collect();

        // Notify non-occluded processes via WM_PAINT before direct draw.
        let mut processes_drawn = 0usize;
        let mut processes_occluded = 0usize;
        for (pos, &idx) in order.iter().enumerate() {
            if occluded_flags[pos] {
                processes_occluded += 1;
            } else {
                let p = &mut self.processes[idx];
                (p.wnd_proc_fn)(p, KernelMsg::WmPaint);
                processes_drawn += 1;
            }
        }

        // Direct draw straight onto the caller's live framebuffer slice.
        let mut direct_fb = DirectFramebuffer::new(fb, w, h);
        let metrics = self.edition.metrics();
        for (pos, &idx) in order.iter().enumerate() {
            if occluded_flags[pos] {
                continue;
            }
            let proc_ref = &self.processes[idx];
            let ctx = KernelDrawCtx {
                process: proc_ref,
                edition: self.edition,
                metrics,
                screen_w: w,
                screen_h: h,
                frame_index: self.frame_index,
                cursor_x: self.cursor_x,
                cursor_y: self.cursor_y,
                process_list: &summaries,
            };
            direct_fb.push_clip(proc_ref.bounds);
            (proc_ref.draw_fn)(&ctx, &mut direct_fb);
            direct_fb.pop_clip();
        }

        KernelFrameStats {
            processes_drawn,
            processes_occluded,
            draw_calls: direct_fb.draw_calls(),
            dirty_processes,
        }
    }

    fn hit_test_pid(&self, x: i32, y: i32) -> Option<u32> {
        self.processes
            .iter()
            .filter(|p| p.visible && !p.minimized && p.bounds.contains_point(x, y))
            .max_by_key(|p| (p.z_order, p.pid))
            .map(|p| p.pid)
    }

    fn active_pid(&self) -> Option<u32> {
        self.processes
            .iter()
            .find(|p| p.active && p.visible && !p.minimized)
            .or_else(|| {
                self.processes
                    .iter()
                    .filter(|p| p.visible && !p.minimized)
                    .max_by_key(|p| p.z_order)
            })
            .map(|p| p.pid)
    }

    fn alloc_pid(&mut self) -> u32 {
        let pid = self.next_pid;
        self.next_pid = self.next_pid.saturating_add(4);
        pid
    }

    fn alloc_hwnd(&mut self) -> u32 {
        let hwnd = self.next_hwnd;
        self.next_hwnd = self.next_hwnd.saturating_add(4);
        hwnd
    }

    fn alloc_hdc(&mut self) -> u32 {
        let hdc = self.next_hdc;
        self.next_hdc = self.next_hdc.saturating_add(4);
        hdc
    }

    fn alloc_z(&mut self) -> u32 {
        let z = self.next_z;
        self.next_z = self.next_z.saturating_add(1);
        z
    }
}

/// Compact built-in 5x7 ASCII bitmap font (each byte stores 5 pixels in bits 4..=0).
const fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        ' ' => [0, 0, 0, 0, 0, 0, 0],
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '"' => [0x0A, 0x0A, 0x00, 0x00, 0x00, 0x00, 0x00],
        '#' => [0x0A, 0x1F, 0x0A, 0x0A, 0x1F, 0x0A, 0x00],
        '$' => [0x04, 0x0F, 0x14, 0x0E, 0x05, 0x1E, 0x04],
        '%' => [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
        '&' => [0x08, 0x14, 0x14, 0x08, 0x15, 0x12, 0x0D],
        '\'' => [0x04, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '*' => [0x00, 0x04, 0x15, 0x0E, 0x15, 0x04, 0x00],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x04],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        ':' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
        ';' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x08],
        '<' => [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
        '=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
        '>' => [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
        '?' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
        '@' => [0x0E, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0E],
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '[' => [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E],
        '\\' => [0x10, 0x08, 0x08, 0x04, 0x02, 0x02, 0x01],
        ']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
        '^' => [0x04, 0x0A, 0x11, 0x00, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        'a' => [0x00, 0x00, 0x0E, 0x01, 0x0F, 0x11, 0x0F],
        'b' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x1E],
        'c' => [0x00, 0x00, 0x0E, 0x10, 0x10, 0x11, 0x0E],
        'd' => [0x01, 0x01, 0x0F, 0x11, 0x11, 0x11, 0x0F],
        'e' => [0x00, 0x00, 0x0E, 0x11, 0x1F, 0x10, 0x0E],
        'f' => [0x06, 0x08, 0x1C, 0x08, 0x08, 0x08, 0x08],
        'g' => [0x00, 0x0F, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        'h' => [0x10, 0x10, 0x16, 0x19, 0x11, 0x11, 0x11],
        'i' => [0x04, 0x00, 0x0C, 0x04, 0x04, 0x04, 0x0E],
        'j' => [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0C],
        'k' => [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
        'l' => [0x0C, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'm' => [0x00, 0x00, 0x1A, 0x15, 0x15, 0x15, 0x15],
        'n' => [0x00, 0x00, 0x16, 0x19, 0x11, 0x11, 0x11],
        'o' => [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        'p' => [0x00, 0x00, 0x1E, 0x11, 0x1E, 0x10, 0x10],
        'q' => [0x00, 0x00, 0x0F, 0x11, 0x0F, 0x01, 0x01],
        'r' => [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
        's' => [0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E],
        't' => [0x08, 0x08, 0x1C, 0x08, 0x08, 0x09, 0x06],
        'u' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0D],
        'v' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'w' => [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0A],
        'x' => [0x00, 0x00, 0x11, 0x0A, 0x04, 0x0A, 0x11],
        'y' => [0x00, 0x00, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        'z' => [0x00, 0x00, 0x1F, 0x02, 0x04, 0x08, 0x1F],
        _ => [0x1F, 0x11, 0x15, 0x15, 0x15, 0x11, 0x1F],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    #[test]
    fn direct_draw_fn_renders_straight_onto_1024x768_framebuffer() {
        let mut kernel = DirectWin32kKernel::with_default_shell(WindowsEdition::Win10, 1024, 768);
        let notepad_pid = kernel.spawn_builtin("notepad.exe", KernelRect::new(100, 80, 420, 300));
        let cmd_pid = kernel.spawn_builtin("cmd.exe", KernelRect::new(560, 120, 400, 260));
        let _calc_pid = kernel.spawn_builtin("calc.exe", KernelRect::new(120, 420, 260, 280));
        let _taskmgr_pid = kernel.spawn_builtin("taskmgr.exe", KernelRect::new(440, 400, 460, 300));
        let _paint_pid = kernel.spawn_builtin("mspaint.exe", KernelRect::new(20, 360, 160, 160));

        let mut fb = vec![0u32; 1024 * 768];
        let stats = kernel.render_frame_direct(&mut fb, 1024, 768);

        assert_eq!(stats.processes_drawn, 6);
        assert_eq!(stats.processes_occluded, 0);
        assert!(stats.draw_calls > 30);
        assert_eq!(stats.dirty_processes, 6);

        // Verify pixels were written directly into the live framebuffer slice.
        // Empty Win10 taskbar area at x=800 is dark taskbar color 0xFF1A1A1A.
        assert_eq!(fb[(768 - 10) * 1024 + 800], 0xFF1A1A1A);
        // Notepad client editor area is white.
        let np = kernel.get_process(notepad_pid).unwrap();
        let np_px = fb[(np.client_rect.y as usize + 40) * 1024 + (np.client_rect.x as usize + 60)];
        assert_eq!(np_px, 0xFFFFFFFF);
        // Command Prompt client area is dark console background.
        let cmd = kernel.get_process(cmd_pid).unwrap();
        let cmd_px = fb[(cmd.client_rect.y as usize + 60) * 1024 + (cmd.client_rect.x as usize + 60)];
        assert_eq!(cmd_px, 0xFF0C0C0C);
        // WM_PAINT ran and cleared dirty flag.
        assert_eq!(np.paint_count, 1);
        assert!(!np.dirty);
    }

    #[test]
    fn front_to_back_occlusion_culling_skips_fully_covered_lower_processes() {
        let mut kernel = DirectWin32kKernel::with_default_shell(WindowsEdition::Win7, 1024, 768);
        let lower_pid = kernel.spawn_builtin("notepad.exe", KernelRect::new(150, 150, 300, 200));
        let upper_pid = kernel.spawn_builtin("explorer.exe", KernelRect::new(100, 100, 500, 400));

        let mut fb = vec![0u32; 1024 * 768];
        let stats = kernel.render_frame_direct(&mut fb, 1024, 768);

        // Desktop + upper Explorer draw; lower Notepad is fully occluded by upper Explorer.
        assert_eq!(stats.processes_drawn, 2);
        assert_eq!(stats.processes_occluded, 1);
        assert_eq!(kernel.get_process(lower_pid).unwrap().paint_count, 0);
        assert_eq!(kernel.get_process(upper_pid).unwrap().paint_count, 1);

        // Bringing lower process to front makes both visible again.
        assert!(kernel.bring_to_front(lower_pid));
        let stats2 = kernel.render_frame_direct(&mut fb, 1024, 768);
        assert_eq!(stats2.processes_drawn, 3);
        assert_eq!(stats2.processes_occluded, 0);
        assert_eq!(kernel.get_process(lower_pid).unwrap().paint_count, 1);
    }

    #[test]
    fn resize_display_broadcasts_wm_displaychange_and_reclamps_windows() {
        let mut kernel = DirectWin32kKernel::with_default_shell(WindowsEdition::Win11, 1280, 800);
        let max_pid = kernel.spawn_builtin("notepad.exe", KernelRect::new(100, 100, 400, 300));
        let float_pid = kernel.spawn_builtin("calc.exe", KernelRect::new(1000, 600, 260, 220));
        assert!(kernel.maximize_process(max_pid));

        kernel.resize_display(800, 600);

        let metrics = WindowsEdition::Win11.metrics();
        let max_p = kernel.get_process(max_pid).unwrap();
        assert_eq!(max_p.display_changes, 1);
        assert_eq!(
            max_p.bounds,
            KernelRect::new(0, 0, 800, 600 - metrics.taskbar_height)
        );

        let float_p = kernel.get_process(float_pid).unwrap();
        assert_eq!(float_p.display_changes, 1);
        assert!(float_p.bounds.x <= 800 - 40);
        assert!(float_p.bounds.y <= 600 - metrics.taskbar_height - metrics.titlebar_height);

        // Desktop resized to exact 800x600.
        let desktop = &kernel.processes()[0];
        assert_eq!(desktop.bounds, KernelRect::new(0, 0, 800, 600));
        assert_eq!(desktop.display_changes, 1);
    }

    #[test]
    fn direct_mouse_and_keyboard_routing_invokes_wnd_proc_fn() {
        let mut kernel = DirectWin32kKernel::with_default_shell(WindowsEdition::Xp, 1024, 768);
        let back_pid = kernel.spawn_builtin("notepad.exe", KernelRect::new(50, 50, 300, 250));
        let front_pid = kernel.spawn_builtin("cmd.exe", KernelRect::new(400, 50, 300, 250));

        // Initially front_pid (cmd.exe) is active; typing goes directly to it.
        assert_eq!(kernel.route_char('d'), Some(front_pid));
        assert_eq!(kernel.route_char('i'), Some(front_pid));
        assert_eq!(kernel.route_char('r'), Some(front_pid));
        assert_eq!(kernel.route_key_down(0x0D, 0x1C), Some(front_pid));
        assert_eq!(kernel.get_process(front_pid).unwrap().text_buffer, "dir\n");
        assert_eq!(kernel.get_process(front_pid).unwrap().key_count, 1);

        // Clicking inside back_pid (notepad.exe) brings it to front and routes click + subsequent keys.
        assert_eq!(kernel.route_mouse_move(100, 100, 0), Some(back_pid));
        assert_eq!(kernel.route_mouse_down(100, 100), Some(back_pid));
        assert!(kernel.get_process(back_pid).unwrap().active);
        assert!(!kernel.get_process(front_pid).unwrap().active);
        assert_eq!(kernel.get_process(back_pid).unwrap().click_count, 1);

        assert_eq!(kernel.route_char('H'), Some(back_pid));
        assert_eq!(kernel.route_char('i'), Some(back_pid));
        assert_eq!(kernel.get_process(back_pid).unwrap().text_buffer, "Hi");
    }

    #[test]
    fn framebuffer_clip_stack_alpha_blend_and_blit_rgba() {
        let mut buf = vec![0xFF00_0000u32; 64 * 64];
        let mut fb = DirectFramebuffer::new(&mut buf, 64, 64);

        fb.push_clip(KernelRect::new(10, 10, 20, 20));
        fb.fill_rect(KernelRect::new(0, 0, 64, 64), 0xFF00_00FF);
        fb.alpha_blend_rect(KernelRect::new(10, 10, 10, 10), 0x80FF_0000);

        let sprite = [0xFFFF_FFFF, 0x0000_0000, 0x8000_FF00, 0xFFFF_00FF];
        fb.blit_rgba(20, 20, 2, 2, &sprite);
        fb.pop_clip();

        // Outside clip remains black.
        assert_eq!(fb.get_pixel(5, 5), Some(0xFF00_0000));
        // Inside clip but outside blend is pure blue.
        assert_eq!(fb.get_pixel(25, 15), Some(0xFF00_00FF));
        // Inside alpha blend has both red and blue channels.
        let blended = fb.get_pixel(12, 12).unwrap();
        assert!(((blended >> 16) & 0xFF) > 100);
        assert!((blended & 0xFF) > 100);
        // Blit opaque white pixel and transparent skip pixel.
        assert_eq!(fb.get_pixel(20, 20), Some(0xFFFF_FFFF));
        assert_eq!(fb.get_pixel(21, 20), Some(0xFF00_00FF));
    }

    #[test]
    fn custom_process_draw_fn_executes_directly_across_all_editions() {
        fn custom_draw(ctx: &KernelDrawCtx<'_>, fb: &mut DirectFramebuffer<'_>) {
            fb.fill_rect(ctx.process.bounds, 0xFF12_3456);
            fb.draw_text_5x7(ctx.process.bounds.x + 4, ctx.process.bounds.y + 4, "DIRECT", 0xFFFF_FFFF);
        }

        for edition in [
            WindowsEdition::Classic,
            WindowsEdition::Xp,
            WindowsEdition::Win7,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ] {
            let mut kernel = DirectWin32kKernel::with_default_shell(edition, 320, 240);
            let pid = kernel.spawn_process(
                "custom.exe",
                "Custom",
                KernelRect::new(20, 20, 100, 60),
                custom_draw,
                default_wnd_proc,
            );
            let mut fb = vec![0u32; 320 * 240];
            let stats = kernel.render_frame_direct(&mut fb, 320, 240);
            assert_eq!(stats.processes_drawn, 2);
            assert_eq!(fb[21 * 320 + 21], 0xFF12_3456);
            assert!(kernel.get_process(pid).is_some());
        }
    }
}
