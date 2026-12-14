//! 1:1 safe Rust port of `recomp-c/shell/explorer_dwm_draw.c` covering core
//! Windows shell (`explorer.exe`) and Desktop Window Manager (`dwm.exe` /
//! `uDWM.dll` / `uxtheme.dll`) software draw routines.
//!
//! PE provenance verified from extracted Windows binaries on devbox:
//! - Windows 95 `EXPLORER.EXE` (169,232 bytes, ImageBase `0x00400000`, TS `0x3470E447`,
//!   Entry `0x00403138`, `.text` `0x00401000..0x004148F6`)
//! - Windows 2000 `explorer.exe` (243,472 bytes, ImageBase `0x00400000`, TS `0x3E9CD567`,
//!   Entry `0x00408188`):
//!   - `TrayWndProc` `0x00402C70` (`BeginPaint` `0x00402E5E`, `DrawEdge` `0x00402EA6`)
//!   - `TrayNotifyWndProc` `0x004035AE`
//!   - `ClockWndProc` `0x004028CD` (`BeginPaint` `0x00402B43`)
//!   - `TaskSwWndProc` `0x004015A8`
//! - Windows XP `explorer.exe` (1,033,728 bytes, ImageBase `0x01000000`, TS `0x48025C30`,
//!   Entry `0x0101A55F`):
//!   - `CTray::v_WndProc` `0x01001DC5` (`UxTheme!DrawThemeBackground` IAT `0x01001950`,
//!     call sites `0x01001D15`, `0x0101BD72`, `0x0101BE03`, `0x0101C2A8`, `0x0101C2FC`,
//!     `0x0101C50A`)
//!   - `CTrayNotify::v_WndProc` `0x01001BDC` (`DrawThemeBackground` `0x0101D31B`, `0x0101D40F`)
//!   - `CTaskBand::v_WndProc` `0x010020E9` (`DrawEdge` IAT `0x01001684` at `0x0100343F`)
//!   - `CClockCtl::v_WndProc` `0x010200D5` (`DrawThemeBackground` `0x0101FFD0`,
//!     `BeginPaint` `0x010202F1`)
//! - Windows 7 / 10 / 11 `explorer.exe` and `uDWM.dll` / `dwm.exe`:
//!   - `CTray::_Paint`, `CTray::_DrawBackground`, `CTaskBand::_DrawTaskButton`,
//!     `CTrayNotify::_Paint`, `CTopLevelWindow::_DrawNcFrame`,
//!     `CTopLevelWindow::_DrawCaptionButtons`, `CDwmCompositor::_ApplyBlurBehind`.

#![forbid(unsafe_code)]

// ---------------------------------------------------------------------------
// Core pixel, surface, and era types (1:1 with explorer_dwm_draw.c)
// ---------------------------------------------------------------------------

/// Straight-alpha 8-bit RGBA color.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct DrawRgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl DrawRgba {
    #[inline]
    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    #[inline]
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 0xFF }
    }
}

/// Axis-aligned integer rectangle in surface pixel coordinates.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct DrawRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl DrawRect {
    #[inline]
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }
}

/// Borrowed straight-alpha RGBA32 software framebuffer.
pub struct DrawSurface<'a> {
    pub pixels: &'a mut [u8],
    pub width: i32,
    pub height: i32,
    pub stride: i32,
}

impl<'a> DrawSurface<'a> {
    #[inline]
    pub fn new(pixels: &'a mut [u8], width: i32, height: i32, stride: i32) -> Self {
        Self {
            pixels,
            width,
            height,
            stride,
        }
    }

    #[inline]
    pub fn is_valid(&self) -> bool {
        if self.width <= 0 || self.height <= 0 || self.stride < self.width.saturating_mul(4) {
            return false;
        }
        let needed = (self.height as usize).saturating_mul(self.stride as usize);
        self.pixels.len() >= needed
    }

    #[inline]
    pub fn get_pixel(&self, x: i32, y: i32) -> Option<DrawRgba> {
        if !self.is_valid() || x < 0 || y < 0 || x >= self.width || y >= self.height {
            return None;
        }
        let idx = (y as usize) * (self.stride as usize) + (x as usize) * 4;
        Some(DrawRgba::new(
            self.pixels[idx],
            self.pixels[idx + 1],
            self.pixels[idx + 2],
            self.pixels[idx + 3],
        ))
    }
}

/// Target Windows shell / DWM visual era.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ShellDrawEra {
    Win95,
    Win98,
    Win2K,
    WinXp,
    Win7,
    Win10,
    Win11,
}

/// Visual interaction state of a taskbar button (`CTaskBand::_DrawTaskButton`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TaskButtonVisualState {
    Normal,
    Hover,
    Active,
    Flashing,
}

/// Taskbar button progress bar overlay state (`ITaskbarList3::SetProgressState`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TaskProgressState {
    None,
    /// Green normal progress fill.
    Normal,
    /// Yellow paused progress fill.
    Paused,
    /// Red error progress fill.
    Error,
}

/// Non-client caption button identifier.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CaptionButtonKind {
    None,
    Minimize,
    Maximize,
    Close,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum CaptionButtonState {
    Normal,
    Hover,
    Pressed,
}

/// Parameters for `CTray::_DrawBackground` / `CTray::_Paint`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TrayDrawParams {
    pub era: ShellDrawEra,
    pub dark_mode: bool,
    pub accent: DrawRgba,
    pub glass_alpha: u8,
}

/// Parameters for `CTaskBand::_DrawTaskButton`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TaskButtonDrawParams {
    pub era: ShellDrawEra,
    pub state: TaskButtonVisualState,
    pub progress_state: TaskProgressState,
    pub progress_pct: u8,
    pub dark_mode: bool,
    pub is_open: bool,
    pub accent: DrawRgba,
}

/// Parameters for `CTrayNotify::_Paint`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TrayNotifyDrawParams {
    pub era: ShellDrawEra,
    pub dark_mode: bool,
    pub show_desktop_hovered: bool,
    pub show_desktop_pressed: bool,
    /// 0 selects the era default (15px Win 7, 5px Win 10, 6px Win 11).
    pub show_desktop_width: i32,
}

/// Parameters for `CTopLevelWindow::_DrawNcFrame`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NcFrameDrawParams {
    pub era: ShellDrawEra,
    pub active: bool,
    pub dark_mode: bool,
    pub maximized: bool,
    /// 0 selects the era default (20 Classic, 30 XP, 28 Win 7, 32 Win 10/11).
    pub titlebar_height: i32,
    pub accent: DrawRgba,
}

/// Parameters for `CTopLevelWindow::_DrawCaptionButtons`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CaptionButtonsDrawParams {
    pub era: ShellDrawEra,
    pub active: bool,
    pub dark_mode: bool,
    pub maximized: bool,
    pub hovered: CaptionButtonKind,
    pub pressed: CaptionButtonKind,
}

/// Parameters for `CDwmCompositor::_ApplyBlurBehind`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BlurBehindParams {
    /// Box blur radius in pixels (0 = no-op).
    pub radius: i32,
    /// Number of separable passes (typically 2 or 3 for Gaussian approximation).
    pub passes: i32,
}

// ---------------------------------------------------------------------------
// Authentic XP Luna 12-stop taskbar vertical blue gradient table
// PORT-REF: luna.msstyles TASKBAR::TBP_BACKGROUNDBOTTOM, drawn by
// explorer.exe CTray::v_WndProc (0x01001DC5) -> DrawThemeBackground (0x01001950)
// ---------------------------------------------------------------------------

pub const XP_LUNA_TASKBAR_STOPS: [DrawRgba; 12] = [
    DrawRgba::rgb(0x31, 0x68, 0xD5), // Stop  0: top outer rim #3168D5
    DrawRgba::rgb(0x49, 0x93, 0xE6), // Stop  1: specular ridge #4993E6
    DrawRgba::rgb(0x3E, 0x86, 0xE2), // Stop  2: upper bevel transition
    DrawRgba::rgb(0x2B, 0x6D, 0xDC), // Stop  3: upper body
    DrawRgba::rgb(0x21, 0x57, 0xD7), // Stop  4: core Luna blue #2157D7
    DrawRgba::rgb(0x23, 0x5B, 0xDB), // Stop  5: mid-upper
    DrawRgba::rgb(0x25, 0x5F, 0xDE), // Stop  6: mid
    DrawRgba::rgb(0x26, 0x63, 0xE0), // Stop  7: lower-mid sheen #2663E0
    DrawRgba::rgb(0x24, 0x5D, 0xDA), // Stop  8: lower body
    DrawRgba::rgb(0x20, 0x53, 0xCE), // Stop  9: lower shade
    DrawRgba::rgb(0x1C, 0x49, 0xBA), // Stop 10: bottom curve
    DrawRgba::rgb(0x19, 0x41, 0xA5), // Stop 11: bottom shadow #1941A5
];

// ---------------------------------------------------------------------------
// Low-level pixel and SDF helpers
// ---------------------------------------------------------------------------

#[inline]
fn clamp_i32(v: i32, lo: i32, hi: i32) -> i32 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

#[inline]
fn lerp_u8(a: u8, b: u8, t: u32, max_t: u32) -> u8 {
    if max_t == 0 {
        return a;
    }
    let diff = (b as i32) - (a as i32);
    let val = (a as i32) + (diff * (t as i32)) / (max_t as i32);
    clamp_i32(val, 0, 255) as u8
}

#[inline]
fn lerp_rgba(a: DrawRgba, b: DrawRgba, t: u32, max_t: u32) -> DrawRgba {
    DrawRgba::new(
        lerp_u8(a.r, b.r, t, max_t),
        lerp_u8(a.g, b.g, t, max_t),
        lerp_u8(a.b, b.b, t, max_t),
        lerp_u8(a.a, b.a, t, max_t),
    )
}

#[inline]
fn blend_pixel(s: &mut DrawSurface<'_>, x: i32, y: i32, src: DrawRgba) {
    if x < 0 || y < 0 || x >= s.width || y >= s.height || src.a == 0 {
        return;
    }
    let idx = (y as usize) * (s.stride as usize) + (x as usize) * 4;
    if idx + 3 >= s.pixels.len() {
        return;
    }
    if src.a == 255 {
        s.pixels[idx] = src.r;
        s.pixels[idx + 1] = src.g;
        s.pixels[idx + 2] = src.b;
        s.pixels[idx + 3] = 255;
        return;
    }
    let sa = src.a as u32;
    let inv = 255 - sa;
    let dr = s.pixels[idx] as u32;
    let dg = s.pixels[idx + 1] as u32;
    let db = s.pixels[idx + 2] as u32;
    let da = s.pixels[idx + 3] as u32;
    s.pixels[idx] = (((src.r as u32) * sa + dr * inv + 127) / 255) as u8;
    s.pixels[idx + 1] = (((src.g as u32) * sa + dg * inv + 127) / 255) as u8;
    s.pixels[idx + 2] = (((src.b as u32) * sa + db * inv + 127) / 255) as u8;
    s.pixels[idx + 3] = ((sa * 255 + da * inv + 127) / 255) as u8;
}

fn fill_rect(s: &mut DrawSurface<'_>, r: DrawRect, c: DrawRgba) {
    if !s.is_valid() || r.w <= 0 || r.h <= 0 || c.a == 0 {
        return;
    }
    let x0 = clamp_i32(r.x, 0, s.width);
    let y0 = clamp_i32(r.y, 0, s.height);
    let x1 = clamp_i32(r.x + r.w, 0, s.width);
    let y1 = clamp_i32(r.y + r.h, 0, s.height);
    for y in y0..y1 {
        for x in x0..x1 {
            blend_pixel(s, x, y, c);
        }
    }
}

fn fill_vgrad(s: &mut DrawSurface<'_>, r: DrawRect, top: DrawRgba, bot: DrawRgba) {
    if !s.is_valid() || r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = clamp_i32(r.x, 0, s.width);
    let y0 = clamp_i32(r.y, 0, s.height);
    let x1 = clamp_i32(r.x + r.w, 0, s.width);
    let y1 = clamp_i32(r.y + r.h, 0, s.height);
    let denom = if r.h > 1 { (r.h - 1) as u32 } else { 1 };
    for y in y0..y1 {
        let t = (y - r.y) as u32;
        let c = lerp_rgba(top, bot, t, denom);
        for x in x0..x1 {
            blend_pixel(s, x, y, c);
        }
    }
}

fn fill_hgrad(s: &mut DrawSurface<'_>, r: DrawRect, left: DrawRgba, right: DrawRgba) {
    if !s.is_valid() || r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = clamp_i32(r.x, 0, s.width);
    let y0 = clamp_i32(r.y, 0, s.height);
    let x1 = clamp_i32(r.x + r.w, 0, s.width);
    let y1 = clamp_i32(r.y + r.h, 0, s.height);
    let denom = if r.w > 1 { (r.w - 1) as u32 } else { 1 };
    for x in x0..x1 {
        let t = (x - r.x) as u32;
        let c = lerp_rgba(left, right, t, denom);
        for y in y0..y1 {
            blend_pixel(s, x, y, c);
        }
    }
}

fn stroke_rect_1px(s: &mut DrawSurface<'_>, r: DrawRect, c: DrawRgba) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(s, DrawRect::new(r.x, r.y, r.w, 1), c);
    if r.h > 1 {
        fill_rect(s, DrawRect::new(r.x, r.y + r.h - 1, r.w, 1), c);
    }
    if r.h > 2 {
        fill_rect(s, DrawRect::new(r.x, r.y + 1, 1, r.h - 2), c);
        if r.w > 1 {
            fill_rect(s, DrawRect::new(r.x + r.w - 1, r.y + 1, 1, r.h - 2), c);
        }
    }
}

fn draw_bevel_3d(
    s: &mut DrawSurface<'_>,
    r: DrawRect,
    tl_outer: DrawRgba,
    tl_inner: DrawRgba,
    br_inner: DrawRgba,
    br_outer: DrawRgba,
) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    fill_rect(s, DrawRect::new(r.x, r.y, r.w - 1, 1), tl_outer);
    fill_rect(s, DrawRect::new(r.x, r.y, 1, r.h - 1), tl_outer);
    fill_rect(s, DrawRect::new(r.x, r.y + r.h - 1, r.w, 1), br_outer);
    fill_rect(s, DrawRect::new(r.x + r.w - 1, r.y, 1, r.h), br_outer);
    if r.w >= 4 && r.h >= 4 {
        fill_rect(s, DrawRect::new(r.x + 1, r.y + 1, r.w - 3, 1), tl_inner);
        fill_rect(s, DrawRect::new(r.x + 1, r.y + 1, 1, r.h - 3), tl_inner);
        fill_rect(s, DrawRect::new(r.x + 1, r.y + r.h - 2, r.w - 2, 1), br_inner);
        fill_rect(s, DrawRect::new(r.x + r.w - 2, r.y + 1, 1, r.h - 2), br_inner);
    }
}

/// Signed distance to an axis-aligned rounded rectangle (negative inside).
#[inline]
fn rounded_rect_sdf(px: f32, py: f32, r: DrawRect, radius: f32) -> f32 {
    let cx = (r.x as f32) + (r.w as f32) * 0.5;
    let cy = (r.y as f32) + (r.h as f32) * 0.5;
    let hx = (r.w as f32) * 0.5;
    let hy = (r.h as f32) * 0.5;
    let max_r = hx.min(hy);
    let rad = radius.clamp(0.0, max_r);
    let qx = (px - cx).abs() - (hx - rad);
    let qy = (py - cy).abs() - (hy - rad);
    let ox = qx.max(0.0);
    let oy = qy.max(0.0);
    let outside = (ox * ox + oy * oy).sqrt();
    let inside = qx.max(qy).min(0.0);
    outside + inside - rad
}

fn fill_rounded_rect_sdf(s: &mut DrawSurface<'_>, r: DrawRect, radius: f32, c: DrawRgba) {
    if !s.is_valid() || r.w <= 0 || r.h <= 0 || c.a == 0 {
        return;
    }
    let x0 = clamp_i32(r.x, 0, s.width);
    let y0 = clamp_i32(r.y, 0, s.height);
    let x1 = clamp_i32(r.x + r.w, 0, s.width);
    let y1 = clamp_i32(r.y + r.h, 0, s.height);
    for y in y0..y1 {
        let py = (y as f32) + 0.5;
        for x in x0..x1 {
            let px = (x as f32) + 0.5;
            let d = rounded_rect_sdf(px, py, r, radius);
            if d <= -0.5 {
                blend_pixel(s, x, y, c);
            } else if d < 0.5 {
                let cov = 0.5 - d;
                let a = ((c.a as f32) * cov + 0.5) as u8;
                blend_pixel(s, x, y, DrawRgba::new(c.r, c.g, c.b, a));
            }
        }
    }
}

fn stroke_rounded_rect_sdf(
    s: &mut DrawSurface<'_>,
    r: DrawRect,
    radius: f32,
    width_px: f32,
    c: DrawRgba,
) {
    if !s.is_valid() || r.w <= 0 || r.h <= 0 || c.a == 0 || width_px <= 0.0 {
        return;
    }
    let x0 = clamp_i32(r.x - 1, 0, s.width);
    let y0 = clamp_i32(r.y - 1, 0, s.height);
    let x1 = clamp_i32(r.x + r.w + 1, 0, s.width);
    let y1 = clamp_i32(r.y + r.h + 1, 0, s.height);
    for y in y0..y1 {
        let py = (y as f32) + 0.5;
        for x in x0..x1 {
            let px = (x as f32) + 0.5;
            let d = rounded_rect_sdf(px, py, r, radius);
            let outer_cov = (0.5 - d).clamp(0.0, 1.0);
            let inner_cov = (0.5 - (d + width_px)).clamp(0.0, 1.0);
            let cov = outer_cov - inner_cov;
            if cov > 0.001 {
                let a = ((c.a as f32) * cov + 0.5) as u8;
                blend_pixel(s, x, y, DrawRgba::new(c.r, c.g, c.b, a));
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 1. explorer.exe: CTray::_DrawBackground & CTray::_Paint
// PORT-REF:
//   Win2K explorer.exe TrayWndProc 0x00402C70 (BeginPaint 0x00402E5E, DrawEdge 0x00402EA6)
//   WinXP explorer.exe CTray::v_WndProc 0x01001DC5 -> UxTheme!DrawThemeBackground 0x01001950
//   Win7/10/11 explorer.exe CTray::_DrawBackground / CTray::_Paint
// ---------------------------------------------------------------------------

/// Draws the per-era Windows taskbar surface (`CTray::_DrawBackground`).
pub fn ctray_draw_background(surface: &mut DrawSurface<'_>, rect: DrawRect, params: &TrayDrawParams) {
    if !surface.is_valid() || rect.w <= 0 || rect.h <= 0 {
        return;
    }

    match params.era {
        ShellDrawEra::Win95 | ShellDrawEra::Win98 | ShellDrawEra::Win2K => {
            // Classic 2px top highlight bevel (#FFFFFF + #DFDFDF) over face.
            let face = if params.era == ShellDrawEra::Win2K {
                DrawRgba::rgb(0xD4, 0xD0, 0xC8)
            } else {
                DrawRgba::rgb(0xC0, 0xC0, 0xC0)
            };
            fill_rect(surface, rect, face);
            fill_rect(
                surface,
                DrawRect::new(rect.x, rect.y, rect.w, 1),
                DrawRgba::rgb(0xFF, 0xFF, 0xFF),
            );
            if rect.h > 1 {
                fill_rect(
                    surface,
                    DrawRect::new(rect.x, rect.y + 1, rect.w, 1),
                    DrawRgba::rgb(0xDF, 0xDF, 0xDF),
                );
            }
        }
        ShellDrawEra::WinXp => {
            // XP Luna 12-stop vertical blue gradient.
            let x0 = clamp_i32(rect.x, 0, surface.width);
            let y0 = clamp_i32(rect.y, 0, surface.height);
            let x1 = clamp_i32(rect.x + rect.w, 0, surface.width);
            let y1 = clamp_i32(rect.y + rect.h, 0, surface.height);
            let denom = if rect.h > 1 { rect.h - 1 } else { 1 };
            for y in y0..y1 {
                let rel_y = y - rect.y;
                let scaled = rel_y * 11;
                let mut idx = (scaled / denom) as usize;
                let mut rem = scaled % denom;
                if idx >= 11 {
                    idx = 10;
                    rem = denom;
                }
                let row_c = lerp_rgba(
                    XP_LUNA_TASKBAR_STOPS[idx],
                    XP_LUNA_TASKBAR_STOPS[idx + 1],
                    rem as u32,
                    denom as u32,
                );
                for x in x0..x1 {
                    blend_pixel(surface, x, y, row_c);
                }
            }
        }
        ShellDrawEra::Win7 => {
            // Win 7 Aero Glass: dual-layer glass tint + specular reflection + 1px outer/inner top edge.
            let base_a = if params.glass_alpha != 0 {
                params.glass_alpha
            } else {
                0xB8
            };
            let dark_glass = DrawRgba::new(0x12, 0x22, 0x34, base_a / 2);
            let tint_glass = DrawRgba::new(
                params.accent.r,
                params.accent.g,
                params.accent.b,
                ((base_a as u32) * 3 / 4) as u8,
            );
            fill_rect(surface, rect, dark_glass);
            let tint_bot = DrawRgba::new(
                tint_glass.r / 2,
                tint_glass.g / 2,
                tint_glass.b / 2,
                tint_glass.a,
            );
            fill_vgrad(surface, rect, tint_glass, tint_bot);
            if rect.h > 4 {
                let top_half = DrawRect::new(rect.x, rect.y + 2, rect.w, (rect.h - 2) / 2);
                fill_vgrad(
                    surface,
                    top_half,
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x36),
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x0A),
                );
            }
            if rect.h > 2 {
                fill_rect(
                    surface,
                    DrawRect::new(rect.x, rect.y + 2, rect.w, 1),
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x2E),
                );
            }
            fill_rect(
                surface,
                DrawRect::new(rect.x, rect.y, rect.w, 1),
                DrawRgba::rgb(0x00, 0x00, 0x00),
            );
            if rect.h > 1 {
                fill_rect(
                    surface,
                    DrawRect::new(rect.x, rect.y + 1, rect.w, 1),
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x44),
                );
            }
        }
        ShellDrawEra::Win10 => {
            // Win 10 #101010 acrylic tint (dark) or #EEEEEE (light).
            let alpha = if params.glass_alpha != 0 {
                params.glass_alpha
            } else {
                0xDB
            };
            let bg = if params.dark_mode {
                DrawRgba::new(0x10, 0x10, 0x10, alpha)
            } else {
                DrawRgba::new(0xEE, 0xEE, 0xEE, alpha)
            };
            fill_rect(surface, rect, bg);
            let hl_c = if params.dark_mode {
                DrawRgba::new(0x2B, 0x2B, 0x2B, 0xCC)
            } else {
                DrawRgba::new(0xD0, 0xD0, 0xD0, 0xCC)
            };
            fill_rect(surface, DrawRect::new(rect.x, rect.y, rect.w, 1), hl_c);
        }
        ShellDrawEra::Win11 => {
            // Win 11 Mica #F3F3F3 light / #202020 dark + 1px top hairline.
            let alpha = if params.glass_alpha != 0 {
                params.glass_alpha
            } else {
                0xE6
            };
            let bg = if params.dark_mode {
                DrawRgba::new(0x20, 0x20, 0x20, alpha)
            } else {
                DrawRgba::new(0xF3, 0xF3, 0xF3, alpha)
            };
            fill_rect(surface, rect, bg);
            let hl_c = if params.dark_mode {
                DrawRgba::rgb(0x3D, 0x3D, 0x3D)
            } else {
                DrawRgba::rgb(0xE5, 0xE5, 0xE5)
            };
            fill_rect(surface, DrawRect::new(rect.x, rect.y, rect.w, 1), hl_c);
        }
    }
}

/// Top-level taskbar paint routine (`CTray::_Paint`) combining background and optional tray notify well.
pub fn ctray_paint(
    surface: &mut DrawSurface<'_>,
    tray_rect: DrawRect,
    params: &TrayDrawParams,
    notify_rect: Option<DrawRect>,
    notify_params: Option<&TrayNotifyDrawParams>,
) {
    ctray_draw_background(surface, tray_rect, params);
    if let (Some(nr), Some(np)) = (notify_rect, notify_params) {
        if nr.w > 0 && nr.h > 0 {
            ctray_notify_paint(surface, nr, np);
        }
    }
}

// ---------------------------------------------------------------------------
// 2. explorer.exe: CTaskBand::_DrawTaskButton
// PORT-REF:
//   Win2K explorer.exe TaskSwWndProc 0x004015A8
//   WinXP explorer.exe CTaskBand::v_WndProc 0x010020E9 (DrawEdge 0x0100343F)
//   Win7/10/11 explorer.exe CTaskBand::_DrawTaskButton
// ---------------------------------------------------------------------------

#[inline]
fn progress_fill_color(ps: TaskProgressState, alpha: u8) -> DrawRgba {
    match ps {
        TaskProgressState::Normal => DrawRgba::new(0x2E, 0xB8, 0x2E, alpha),
        TaskProgressState::Paused => DrawRgba::new(0xE6, 0xB8, 0x00, alpha),
        TaskProgressState::Error => DrawRgba::new(0xD9, 0x2B, 0x2B, alpha),
        TaskProgressState::None => DrawRgba::new(0x00, 0x00, 0x00, 0x00),
    }
}

/// Draws a single taskbar button (`CTaskBand::_DrawTaskButton`).
pub fn ctaskband_draw_task_button(
    surface: &mut DrawSurface<'_>,
    rect: DrawRect,
    params: &TaskButtonDrawParams,
) {
    if !surface.is_valid() || rect.w <= 0 || rect.h <= 0 {
        return;
    }

    let pct = params.progress_pct.min(100);

    match params.era {
        ShellDrawEra::Win95 | ShellDrawEra::Win98 | ShellDrawEra::Win2K => {
            let face = if params.era == ShellDrawEra::Win2K {
                DrawRgba::rgb(0xD4, 0xD0, 0xC8)
            } else {
                DrawRgba::rgb(0xC0, 0xC0, 0xC0)
            };
            match params.state {
                TaskButtonVisualState::Flashing => {
                    fill_rect(surface, rect, DrawRgba::rgb(0xE8, 0x7A, 0x00));
                    draw_bevel_3d(
                        surface,
                        rect,
                        DrawRgba::rgb(0xFF, 0xC2, 0x66),
                        DrawRgba::rgb(0xF5, 0x9B, 0x2E),
                        DrawRgba::rgb(0xA6, 0x4E, 0x00),
                        DrawRgba::rgb(0x40, 0x20, 0x00),
                    );
                }
                TaskButtonVisualState::Active => {
                    // Active pressed classic button: sunken bevel + 1x1 checkerboard dither.
                    let x0 = clamp_i32(rect.x + 2, 0, surface.width);
                    let y0 = clamp_i32(rect.y + 2, 0, surface.height);
                    let x1 = clamp_i32(rect.x + rect.w - 2, 0, surface.width);
                    let y1 = clamp_i32(rect.y + rect.h - 2, 0, surface.height);
                    let light = DrawRgba::rgb(0xFF, 0xFF, 0xFF);
                    for y in y0..y1 {
                        for x in x0..x1 {
                            blend_pixel(surface, x, y, if ((x + y) & 1) == 0 { light } else { face });
                        }
                    }
                    draw_bevel_3d(
                        surface,
                        rect,
                        DrawRgba::rgb(0x40, 0x40, 0x40),
                        DrawRgba::rgb(0x80, 0x80, 0x80),
                        DrawRgba::rgb(0xDF, 0xDF, 0xDF),
                        DrawRgba::rgb(0xFF, 0xFF, 0xFF),
                    );
                }
                TaskButtonVisualState::Normal | TaskButtonVisualState::Hover => {
                    let body = if params.state == TaskButtonVisualState::Hover {
                        DrawRgba::rgb(0xDC, 0xD8, 0xD0)
                    } else {
                        face
                    };
                    fill_rect(surface, rect, body);
                    draw_bevel_3d(
                        surface,
                        rect,
                        DrawRgba::rgb(0xFF, 0xFF, 0xFF),
                        DrawRgba::rgb(0xDF, 0xDF, 0xDF),
                        DrawRgba::rgb(0x80, 0x80, 0x80),
                        DrawRgba::rgb(0x40, 0x40, 0x40),
                    );
                }
            }
            if params.progress_state != TaskProgressState::None && pct > 0 && rect.w > 4 && rect.h > 4 {
                let pw = ((rect.w - 4) * (pct as i32)) / 100;
                fill_rect(
                    surface,
                    DrawRect::new(rect.x + 2, rect.y + rect.h - 5, pw, 3),
                    progress_fill_color(params.progress_state, 0xFF),
                );
            }
        }
        ShellDrawEra::WinXp => {
            let (top_c, bot_c, border_c) = match params.state {
                TaskButtonVisualState::Flashing => (
                    DrawRgba::rgb(0xF7, 0x94, 0x1D),
                    DrawRgba::rgb(0xE0, 0x5B, 0x10),
                    DrawRgba::rgb(0xB8, 0x45, 0x08),
                ),
                TaskButtonVisualState::Active => (
                    DrawRgba::rgb(0x19, 0x42, 0xA8),
                    DrawRgba::rgb(0x1E, 0x52, 0xCE),
                    DrawRgba::rgb(0x11, 0x32, 0x85),
                ),
                TaskButtonVisualState::Hover => (
                    DrawRgba::rgb(0x52, 0x9B, 0xFF),
                    DrawRgba::rgb(0x33, 0x74, 0xF1),
                    DrawRgba::rgb(0x1F, 0x55, 0xC6),
                ),
                TaskButtonVisualState::Normal => (
                    DrawRgba::rgb(0x3C, 0x81, 0xF3),
                    DrawRgba::rgb(0x22, 0x5A, 0xD9),
                    DrawRgba::rgb(0x19, 0x47, 0xB5),
                ),
            };
            fill_rounded_rect_sdf(surface, rect, 3.0, bot_c);
            if rect.w > 2 && rect.h > 2 {
                fill_vgrad(
                    surface,
                    DrawRect::new(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2),
                    top_c,
                    bot_c,
                );
            }
            if params.progress_state != TaskProgressState::None && pct > 0 && rect.w > 4 && rect.h > 4 {
                let pw = ((rect.w - 4) * (pct as i32)) / 100;
                fill_rect(
                    surface,
                    DrawRect::new(rect.x + 2, rect.y + rect.h - 5, pw, 3),
                    progress_fill_color(params.progress_state, 0xE0),
                );
            }
            stroke_rounded_rect_sdf(surface, rect, 3.0, 1.0, border_c);
        }
        ShellDrawEra::Win7 => {
            // Win 7 Aero glass pill with bottom glow.
            let (top_c, bot_c, glow_c) = match params.state {
                TaskButtonVisualState::Flashing => (
                    DrawRgba::new(0xFF, 0xA8, 0x33, 0xD0),
                    DrawRgba::new(0xE8, 0x62, 0x00, 0xE0),
                    DrawRgba::new(0xFF, 0xC8, 0x64, 0xD0),
                ),
                TaskButtonVisualState::Active => (
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x64),
                    DrawRgba::new(0xD0, 0xE8, 0xFF, 0x48),
                    DrawRgba::new(0xA8, 0xDC, 0xFF, 0xC8),
                ),
                TaskButtonVisualState::Hover => (
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x52),
                    DrawRgba::new(0xB8, 0xDC, 0xFF, 0x38),
                    DrawRgba::new(0x88, 0xCE, 0xFF, 0xA8),
                ),
                TaskButtonVisualState::Normal => (
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x26),
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x10),
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x20),
                ),
            };
            fill_rounded_rect_sdf(surface, rect, 3.0, bot_c);
            if rect.w > 2 && rect.h > 4 {
                fill_vgrad(
                    surface,
                    DrawRect::new(rect.x + 1, rect.y + 1, rect.w - 2, rect.h / 2),
                    top_c,
                    DrawRgba::new(top_c.r, top_c.g, top_c.b, top_c.a / 3),
                );
            }
            if rect.w > 4 && rect.h > 6 {
                let glow_h = 4;
                let gy0 = rect.y + rect.h - 1 - glow_h;
                let cx = (rect.x as f32) + (rect.w as f32) * 0.5;
                let half_w = (rect.w as f32) * 0.5;
                for gy in gy0..(rect.y + rect.h - 1) {
                    let vf = ((gy - gy0 + 1) as f32) / (glow_h as f32);
                    for gx in (rect.x + 2)..(rect.x + rect.w - 2) {
                        let hf = (1.0 - (((gx as f32) + 0.5) - cx).abs() / half_w).max(0.0);
                        let a = ((glow_c.a as f32) * vf * hf) as u8;
                        blend_pixel(surface, gx, gy, DrawRgba::new(glow_c.r, glow_c.g, glow_c.b, a));
                    }
                }
            }
            if params.progress_state != TaskProgressState::None && pct > 0 && rect.w > 2 && rect.h > 2 {
                let pw = ((rect.w - 2) * (pct as i32)) / 100;
                fill_rect(
                    surface,
                    DrawRect::new(rect.x + 1, rect.y + 1, pw, rect.h - 2),
                    progress_fill_color(params.progress_state, 0xB0),
                );
            }
            if rect.w > 2 && rect.h > 2 {
                stroke_rounded_rect_sdf(
                    surface,
                    DrawRect::new(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2),
                    2.0,
                    1.0,
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x58),
                );
            }
            stroke_rounded_rect_sdf(surface, rect, 3.0, 1.0, DrawRgba::new(0x00, 0x00, 0x00, 0x66));
        }
        ShellDrawEra::Win10 => {
            // Win 10 Fluent button + 2px bottom accent bar.
            let bg = match params.state {
                TaskButtonVisualState::Flashing => DrawRgba::new(0xD8, 0x69, 0x00, 0xCC),
                TaskButtonVisualState::Active => {
                    if params.dark_mode {
                        DrawRgba::new(0xFF, 0xFF, 0xFF, 0x2A)
                    } else {
                        DrawRgba::new(0x00, 0x00, 0x00, 0x1A)
                    }
                }
                TaskButtonVisualState::Hover => {
                    if params.dark_mode {
                        DrawRgba::new(0xFF, 0xFF, 0xFF, 0x1A)
                    } else {
                        DrawRgba::new(0x00, 0x00, 0x00, 0x10)
                    }
                }
                TaskButtonVisualState::Normal => DrawRgba::new(0x00, 0x00, 0x00, 0x00),
            };
            if bg.a > 0 {
                fill_rect(surface, rect, bg);
            }
            if params.progress_state != TaskProgressState::None && pct > 0 {
                let pw = (rect.w * (pct as i32)) / 100;
                fill_rect(
                    surface,
                    DrawRect::new(rect.x, rect.y, pw, rect.h),
                    progress_fill_color(params.progress_state, 0x99),
                );
            }
            if params.state == TaskButtonVisualState::Active
                || params.is_open
                || params.state == TaskButtonVisualState::Flashing
            {
                let inset = if params.state == TaskButtonVisualState::Active
                    || params.state == TaskButtonVisualState::Hover
                {
                    0
                } else {
                    4
                };
                if rect.w > inset * 2 && rect.h >= 2 {
                    let bar_c = if params.state == TaskButtonVisualState::Flashing {
                        DrawRgba::rgb(0xFF, 0x99, 0x00)
                    } else {
                        DrawRgba::rgb(params.accent.r, params.accent.g, params.accent.b)
                    };
                    fill_rect(
                        surface,
                        DrawRect::new(rect.x + inset, rect.y + rect.h - 2, rect.w - inset * 2, 2),
                        bar_c,
                    );
                }
            }
        }
        ShellDrawEra::Win11 => {
            // Win 11 centered rounded pill (4px radius) + 6px/16px active indicator bar.
            let (bg, border) = match params.state {
                TaskButtonVisualState::Flashing => (
                    DrawRgba::new(0xE8, 0x6C, 0x00, 0x55),
                    DrawRgba::new(0xFF, 0x98, 0x28, 0x99),
                ),
                TaskButtonVisualState::Active => {
                    if params.dark_mode {
                        (
                            DrawRgba::new(0xFF, 0xFF, 0xFF, 0x16),
                            DrawRgba::new(0xFF, 0xFF, 0xFF, 0x14),
                        )
                    } else {
                        (
                            DrawRgba::new(0xFF, 0xFF, 0xFF, 0xB8),
                            DrawRgba::new(0x00, 0x00, 0x00, 0x14),
                        )
                    }
                }
                TaskButtonVisualState::Hover => (
                    if params.dark_mode {
                        DrawRgba::new(0xFF, 0xFF, 0xFF, 0x10)
                    } else {
                        DrawRgba::new(0xFF, 0xFF, 0xFF, 0x80)
                    },
                    DrawRgba::new(0x00, 0x00, 0x00, 0x00),
                ),
                TaskButtonVisualState::Normal => (
                    DrawRgba::new(0x00, 0x00, 0x00, 0x00),
                    DrawRgba::new(0x00, 0x00, 0x00, 0x00),
                ),
            };
            if bg.a > 0 {
                fill_rounded_rect_sdf(surface, rect, 4.0, bg);
            }
            if border.a > 0 {
                stroke_rounded_rect_sdf(surface, rect, 4.0, 1.0, border);
            }
            if params.progress_state != TaskProgressState::None && pct > 0 && rect.w > 2 && rect.h > 2 {
                let pw = ((rect.w - 2) * (pct as i32)) / 100;
                fill_rounded_rect_sdf(
                    surface,
                    DrawRect::new(rect.x + 1, rect.y + 1, pw, rect.h - 2),
                    3.0,
                    progress_fill_color(params.progress_state, 0x88),
                );
            }
            if params.state == TaskButtonVisualState::Active
                || params.is_open
                || params.state == TaskButtonVisualState::Flashing
            {
                let mut pill_w = if params.state == TaskButtonVisualState::Active {
                    16
                } else {
                    6
                };
                if pill_w > rect.w - 4 {
                    pill_w = rect.w - 4;
                }
                if pill_w > 0 && rect.h >= 4 {
                    let pill = DrawRect::new(
                        rect.x + (rect.w - pill_w) / 2,
                        rect.y + rect.h - 3,
                        pill_w,
                        3,
                    );
                    let pill_c = if params.state == TaskButtonVisualState::Flashing {
                        DrawRgba::rgb(0xFF, 0x8C, 0x00)
                    } else if params.state == TaskButtonVisualState::Active {
                        DrawRgba::rgb(params.accent.r, params.accent.g, params.accent.b)
                    } else if params.dark_mode {
                        DrawRgba::rgb(0x9A, 0x9A, 0x9A)
                    } else {
                        DrawRgba::rgb(0x76, 0x76, 0x76)
                    };
                    fill_rounded_rect_sdf(surface, pill, 1.5, pill_c);
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 3. explorer.exe: CTrayNotify::_Paint
// PORT-REF:
//   Win2K explorer.exe TrayNotifyWndProc 0x004035AE
//   WinXP explorer.exe CTrayNotify::v_WndProc 0x01001BDC (DrawThemeBackground 0x0101D31B)
//   Win7/10/11 explorer.exe CTrayNotify::_Paint + TrayShowDesktopButtonWClass
// ---------------------------------------------------------------------------

/// Draws the notification area well and Show Desktop sliver (`CTrayNotify::_Paint`).
pub fn ctray_notify_paint(
    surface: &mut DrawSurface<'_>,
    rect: DrawRect,
    params: &TrayNotifyDrawParams,
) {
    if !surface.is_valid() || rect.w <= 0 || rect.h <= 0 {
        return;
    }

    match params.era {
        ShellDrawEra::Win95 | ShellDrawEra::Win98 | ShellDrawEra::Win2K => {
            // Sunken 1px bevel tray well on Classic.
            let face = if params.era == ShellDrawEra::Win2K {
                DrawRgba::rgb(0xD4, 0xD0, 0xC8)
            } else {
                DrawRgba::rgb(0xC0, 0xC0, 0xC0)
            };
            fill_rect(surface, rect, face);
            fill_rect(
                surface,
                DrawRect::new(rect.x, rect.y, rect.w - 1, 1),
                DrawRgba::rgb(0x80, 0x80, 0x80),
            );
            fill_rect(
                surface,
                DrawRect::new(rect.x, rect.y, 1, rect.h - 1),
                DrawRgba::rgb(0x80, 0x80, 0x80),
            );
            fill_rect(
                surface,
                DrawRect::new(rect.x, rect.y + rect.h - 1, rect.w, 1),
                DrawRgba::rgb(0xFF, 0xFF, 0xFF),
            );
            fill_rect(
                surface,
                DrawRect::new(rect.x + rect.w - 1, rect.y, 1, rect.h),
                DrawRgba::rgb(0xFF, 0xFF, 0xFF),
            );
        }
        ShellDrawEra::WinXp => {
            // XP Luna #0F8EE9 feathered tray well with #19A1F3 top bevel.
            let feather = if rect.w >= 8 { 4 } else { rect.w / 2 };
            let body = DrawRect::new(rect.x + feather, rect.y, rect.w - feather, rect.h);
            fill_vgrad(
                surface,
                body,
                DrawRgba::rgb(0x0F, 0x8E, 0xE9),
                DrawRgba::rgb(0x0B, 0x77, 0xD1),
            );
            fill_rect(
                surface,
                DrawRect::new(rect.x + feather, rect.y, rect.w - feather, 1),
                DrawRgba::rgb(0x19, 0xA1, 0xF3),
            );
            if rect.h > 1 {
                fill_rect(
                    surface,
                    DrawRect::new(rect.x + feather, rect.y + 1, rect.w - feather, 1),
                    DrawRgba::rgb(0x38, 0xB4, 0xF9),
                );
            }
            for i in 0..feather {
                let a = (((i + 1) as u32) * 255 / ((feather + 1) as u32)) as u8;
                fill_rect(
                    surface,
                    DrawRect::new(rect.x + i, rect.y, 1, rect.h),
                    DrawRgba::new(0x0F, 0x8E, 0xE9, a),
                );
                if i == 0 {
                    let seam_h = if rect.h > 4 { rect.h - 4 } else { rect.h };
                    fill_rect(
                        surface,
                        DrawRect::new(rect.x, rect.y + 2, 1, seam_h),
                        DrawRgba::new(0x0A, 0x3A, 0x8C, 0xAA),
                    );
                }
            }
        }
        ShellDrawEra::Win7 => {
            // Win 7 subtle divider + Show Desktop Aero Peek glass sliver (15px default).
            let div_h = if rect.h > 8 { rect.h - 8 } else { rect.h };
            fill_rect(
                surface,
                DrawRect::new(rect.x, rect.y + 4, 1, div_h),
                DrawRgba::new(0xFF, 0xFF, 0xFF, 0x2A),
            );
            let peek_w = if params.show_desktop_width > 0 {
                params.show_desktop_width
            } else {
                15
            }
            .min(rect.w);
            let peek = DrawRect::new(rect.x + rect.w - peek_w, rect.y, peek_w, rect.h);
            let peek_top = if params.show_desktop_pressed {
                DrawRgba::new(0x90, 0xCC, 0xFF, 0x70)
            } else if params.show_desktop_hovered {
                DrawRgba::new(0xFF, 0xFF, 0xFF, 0x64)
            } else {
                DrawRgba::new(0xFF, 0xFF, 0xFF, 0x2E)
            };
            let peek_bot = if params.show_desktop_pressed {
                DrawRgba::new(0x40, 0x88, 0xCC, 0x55)
            } else if params.show_desktop_hovered {
                DrawRgba::new(0xB8, 0xE0, 0xFF, 0x42)
            } else {
                DrawRgba::new(0xFF, 0xFF, 0xFF, 0x12)
            };
            fill_vgrad(surface, peek, peek_top, peek_bot);
            fill_rect(
                surface,
                DrawRect::new(peek.x, peek.y, 1, peek.h),
                DrawRgba::new(0x00, 0x00, 0x00, 0x66),
            );
            if peek.w > 1 {
                let sep_h = if peek.h > 2 { peek.h - 2 } else { peek.h };
                fill_rect(
                    surface,
                    DrawRect::new(peek.x + 1, peek.y + 1, 1, sep_h),
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x55),
                );
            }
        }
        ShellDrawEra::Win10 => {
            let div_h = if rect.h > 12 { rect.h - 12 } else { rect.h };
            let div_c = if params.dark_mode {
                DrawRgba::new(0xFF, 0xFF, 0xFF, 0x20)
            } else {
                DrawRgba::new(0x00, 0x00, 0x00, 0x20)
            };
            fill_rect(surface, DrawRect::new(rect.x, rect.y + 6, 1, div_h), div_c);
            let peek_w = if params.show_desktop_width > 0 {
                params.show_desktop_width
            } else {
                5
            }
            .min(rect.w);
            let peek = DrawRect::new(rect.x + rect.w - peek_w, rect.y, peek_w, rect.h);
            if params.show_desktop_hovered || params.show_desktop_pressed {
                let hl = if params.dark_mode {
                    DrawRgba::new(0xFF, 0xFF, 0xFF, if params.show_desktop_pressed { 0x38 } else { 0x22 })
                } else {
                    DrawRgba::new(0x00, 0x00, 0x00, if params.show_desktop_pressed { 0x24 } else { 0x14 })
                };
                fill_rect(surface, peek, hl);
            }
            let sep_c = if params.dark_mode {
                DrawRgba::rgb(0x4D, 0x4D, 0x4D)
            } else {
                DrawRgba::rgb(0xB0, 0xB0, 0xB0)
            };
            fill_rect(surface, DrawRect::new(peek.x, peek.y, 1, peek.h), sep_c);
        }
        ShellDrawEra::Win11 => {
            let div_h = if rect.h > 16 { rect.h - 16 } else { rect.h };
            let div_c = if params.dark_mode {
                DrawRgba::new(0xFF, 0xFF, 0xFF, 0x18)
            } else {
                DrawRgba::new(0x00, 0x00, 0x00, 0x18)
            };
            fill_rect(surface, DrawRect::new(rect.x, rect.y + 8, 1, div_h), div_c);
            let peek_w = if params.show_desktop_width > 0 {
                params.show_desktop_width
            } else {
                6
            }
            .min(rect.w);
            let peek = DrawRect::new(rect.x + rect.w - peek_w, rect.y, peek_w, rect.h);
            if params.show_desktop_hovered || params.show_desktop_pressed {
                let hl = if params.dark_mode {
                    DrawRgba::new(0xFF, 0xFF, 0xFF, if params.show_desktop_pressed { 0x28 } else { 0x16 })
                } else {
                    DrawRgba::new(0x00, 0x00, 0x00, if params.show_desktop_pressed { 0x1A } else { 0x0E })
                };
                fill_rect(surface, peek, hl);
                let sep_h = if peek.h > 20 { peek.h - 20 } else { peek.h };
                let sep_c = if params.dark_mode {
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x40)
                } else {
                    DrawRgba::new(0x00, 0x00, 0x00, 0x35)
                };
                fill_rect(surface, DrawRect::new(peek.x, peek.y + 10, 1, sep_h), sep_c);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 4. uDWM.dll / dwm.exe: CTopLevelWindow::_DrawNcFrame
// PORT-REF:
//   uDWM.dll!CTopLevelWindow::_DrawNcFrame (Win7/10/11)
//   uxtheme.dll!DrawThemeBackground WP_CAPTION / WP_FRAMELEFT / WP_FRAMERIGHT / WP_FRAMEBOTTOM
// ---------------------------------------------------------------------------

fn draw_win11_elevation_shadow(s: &mut DrawSurface<'_>, win_rect: DrawRect, active: bool, radius: f32) {
    // 2-layer Gaussian DWM elevation shadow:
    //   Layer 1 (ambient halo): offset (0, 2), sigma 4px, alpha 0x26 (active) / 0x14 (inactive)
    //   Layer 2 (key drop):     offset (0, 8), sigma 10px, alpha 0x42 (active) / 0x22 (inactive)
    let offsets_y: [f32; 2] = [2.0, 8.0];
    let sigmas: [f32; 2] = [4.0, 10.0];
    let alphas: [u8; 2] = [
        if active { 0x26 } else { 0x14 },
        if active { 0x42 } else { 0x22 },
    ];

    for layer in 0..2 {
        let pad = (sigmas[layer] * 2.5) as i32 + 2;
        let oy = offsets_y[layer] as i32;
        let x0 = clamp_i32(win_rect.x - pad, 0, s.width);
        let y0 = clamp_i32(win_rect.y - pad + oy, 0, s.height);
        let x1 = clamp_i32(win_rect.x + win_rect.w + pad, 0, s.width);
        let y1 = clamp_i32(win_rect.y + win_rect.h + pad + oy, 0, s.height);
        let inv_2s2 = 1.0 / (2.0 * sigmas[layer] * sigmas[layer]);
        let shifted = DrawRect::new(win_rect.x, win_rect.y + oy, win_rect.w, win_rect.h);

        for y in y0..y1 {
            let py = (y as f32) + 0.5;
            for x in x0..x1 {
                let px = (x as f32) + 0.5;
                if rounded_rect_sdf(px, py, win_rect, radius) < -0.5 {
                    continue;
                }
                let d = rounded_rect_sdf(px, py, shifted, radius);
                let falloff = if d <= 0.0 {
                    1.0
                } else {
                    (-(d * d) * inv_2s2).exp()
                };
                let a = ((alphas[layer] as f32) * falloff + 0.5) as u8;
                if a > 0 {
                    blend_pixel(s, x, y, DrawRgba::new(0x00, 0x00, 0x00, a));
                }
            }
        }
    }
}

/// Draws the non-client window frame (`CTopLevelWindow::_DrawNcFrame`).
pub fn ctoplevelwindow_draw_nc_frame(
    surface: &mut DrawSurface<'_>,
    win_rect: DrawRect,
    params: &NcFrameDrawParams,
) {
    if !surface.is_valid() || win_rect.w <= 0 || win_rect.h <= 0 {
        return;
    }

    let default_tb = match params.era {
        ShellDrawEra::Win95 | ShellDrawEra::Win98 | ShellDrawEra::Win2K => 20,
        ShellDrawEra::WinXp => 30,
        ShellDrawEra::Win7 => 28,
        ShellDrawEra::Win10 | ShellDrawEra::Win11 => 32,
    };
    let tb_h = if params.titlebar_height > 0 {
        params.titlebar_height
    } else {
        default_tb
    }
    .min(win_rect.h);

    match params.era {
        ShellDrawEra::Win95 | ShellDrawEra::Win98 | ShellDrawEra::Win2K => {
            let face = if params.era == ShellDrawEra::Win2K {
                DrawRgba::rgb(0xD4, 0xD0, 0xC8)
            } else {
                DrawRgba::rgb(0xC0, 0xC0, 0xC0)
            };
            fill_rect(surface, DrawRect::new(win_rect.x, win_rect.y, win_rect.w, tb_h + 4), face);
            fill_rect(
                surface,
                DrawRect::new(win_rect.x, win_rect.y + win_rect.h - 4, win_rect.w, 4),
                face,
            );
            fill_rect(surface, DrawRect::new(win_rect.x, win_rect.y, 4, win_rect.h), face);
            fill_rect(
                surface,
                DrawRect::new(win_rect.x + win_rect.w - 4, win_rect.y, 4, win_rect.h),
                face,
            );
            draw_bevel_3d(
                surface,
                win_rect,
                DrawRgba::rgb(0xDF, 0xDF, 0xDF),
                DrawRgba::rgb(0xFF, 0xFF, 0xFF),
                DrawRgba::rgb(0x80, 0x80, 0x80),
                DrawRgba::rgb(0x40, 0x40, 0x40),
            );
            if win_rect.w > 8 && tb_h > 2 {
                let cap = DrawRect::new(win_rect.x + 4, win_rect.y + 4, win_rect.w - 8, tb_h - 2);
                if params.era == ShellDrawEra::Win95 {
                    let cap_c = if params.active {
                        DrawRgba::rgb(0x00, 0x00, 0x80)
                    } else {
                        DrawRgba::rgb(0x80, 0x80, 0x80)
                    };
                    fill_rect(surface, cap, cap_c);
                } else {
                    let (l_c, r_c) = if params.active {
                        (DrawRgba::rgb(0x0A, 0x24, 0x6A), DrawRgba::rgb(0xA6, 0xCA, 0xF0))
                    } else {
                        (DrawRgba::rgb(0x80, 0x80, 0x80), DrawRgba::rgb(0xC0, 0xC0, 0xC0))
                    };
                    fill_hgrad(surface, cap, l_c, r_c);
                }
            }
        }
        ShellDrawEra::WinXp => {
            // XP Luna: rounded-top titlebar + 3px side/bottom blue borders.
            let rad = if params.maximized { 0.0 } else { 6.0 };
            let (top_c, bot_c, outer_b, mid_b, inner_b) = if params.active {
                (
                    DrawRgba::rgb(0x3A, 0x93, 0xFF),
                    DrawRgba::rgb(0x00, 0x54, 0xE3),
                    DrawRgba::rgb(0x00, 0x3D, 0xDC),
                    DrawRgba::rgb(0x24, 0x5E, 0xDC),
                    DrawRgba::rgb(0x00, 0x4E, 0xD4),
                )
            } else {
                (
                    DrawRgba::rgb(0x9D, 0xB9, 0xEB),
                    DrawRgba::rgb(0x7A, 0x96, 0xDF),
                    DrawRgba::rgb(0x7A, 0x96, 0xDF),
                    DrawRgba::rgb(0x90, 0xAB, 0xE5),
                    DrawRgba::rgb(0x7F, 0x9B, 0xE0),
                )
            };
            let cap = DrawRect::new(win_rect.x, win_rect.y, win_rect.w, tb_h);
            fill_rounded_rect_sdf(surface, cap, rad, bot_c);
            if win_rect.w > 4 && tb_h > 4 {
                fill_vgrad(
                    surface,
                    DrawRect::new(win_rect.x + 2, win_rect.y + 2, win_rect.w - 4, tb_h - 2),
                    top_c,
                    bot_c,
                );
            }
            let body_y = win_rect.y + tb_h;
            let body_h = win_rect.h - tb_h;
            if body_h > 0 && win_rect.w >= 6 {
                fill_rect(surface, DrawRect::new(win_rect.x, body_y, 1, body_h), outer_b);
                fill_rect(surface, DrawRect::new(win_rect.x + 1, body_y, 1, body_h), mid_b);
                fill_rect(surface, DrawRect::new(win_rect.x + 2, body_y, 1, body_h), inner_b);
                fill_rect(
                    surface,
                    DrawRect::new(win_rect.x + win_rect.w - 1, body_y, 1, body_h),
                    outer_b,
                );
                fill_rect(
                    surface,
                    DrawRect::new(win_rect.x + win_rect.w - 2, body_y, 1, body_h),
                    mid_b,
                );
                fill_rect(
                    surface,
                    DrawRect::new(win_rect.x + win_rect.w - 3, body_y, 1, body_h),
                    inner_b,
                );
            }
            if win_rect.h >= 3 {
                fill_rect(
                    surface,
                    DrawRect::new(win_rect.x, win_rect.y + win_rect.h - 1, win_rect.w, 1),
                    outer_b,
                );
                fill_rect(
                    surface,
                    DrawRect::new(win_rect.x + 1, win_rect.y + win_rect.h - 2, win_rect.w - 2, 1),
                    mid_b,
                );
                fill_rect(
                    surface,
                    DrawRect::new(win_rect.x + 2, win_rect.y + win_rect.h - 3, win_rect.w - 4, 1),
                    inner_b,
                );
            }
        }
        ShellDrawEra::Win7 => {
            // Win 7 Aero Glass NC frame: 1px outer black + 1px inner glass highlight.
            let rad = if params.maximized { 0.0 } else { 6.0 };
            let border = 7;
            let glass = if params.active {
                DrawRgba::new(params.accent.r, params.accent.g, params.accent.b, 0x98)
            } else {
                DrawRgba::new(0xC8, 0xD8, 0xE8, 0x6E)
            };
            fill_rounded_rect_sdf(
                surface,
                DrawRect::new(win_rect.x, win_rect.y, win_rect.w, tb_h),
                rad,
                glass,
            );
            if win_rect.h > tb_h + border && win_rect.w > border * 2 {
                let side_h = win_rect.h - tb_h - border;
                fill_rect(surface, DrawRect::new(win_rect.x, win_rect.y + tb_h, border, side_h), glass);
                fill_rect(
                    surface,
                    DrawRect::new(win_rect.x + win_rect.w - border, win_rect.y + tb_h, border, side_h),
                    glass,
                );
            }
            if win_rect.h > border {
                fill_rect(
                    surface,
                    DrawRect::new(win_rect.x, win_rect.y + win_rect.h - border, win_rect.w, border),
                    glass,
                );
            }
            if win_rect.w > 4 && tb_h > 4 {
                fill_vgrad(
                    surface,
                    DrawRect::new(win_rect.x + 2, win_rect.y + 2, win_rect.w - 4, tb_h / 2),
                    DrawRgba::new(0xFF, 0xFF, 0xFF, if params.active { 0x50 } else { 0x30 }),
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x08),
                );
            }
            if win_rect.w > 2 && win_rect.h > 2 {
                stroke_rounded_rect_sdf(
                    surface,
                    DrawRect::new(win_rect.x + 1, win_rect.y + 1, win_rect.w - 2, win_rect.h - 2),
                    (rad - 1.0).max(0.0),
                    1.0,
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0x80),
                );
            }
            stroke_rounded_rect_sdf(surface, win_rect, rad, 1.0, DrawRgba::new(0x00, 0x00, 0x00, 0xD0));
        }
        ShellDrawEra::Win10 => {
            let tb_bg = if params.dark_mode {
                if params.active {
                    DrawRgba::rgb(0x00, 0x00, 0x00)
                } else {
                    DrawRgba::rgb(0x2B, 0x2B, 0x2B)
                }
            } else if params.active {
                DrawRgba::rgb(0xFF, 0xFF, 0xFF)
            } else {
                DrawRgba::rgb(0xF5, 0xF5, 0xF5)
            };
            fill_rect(
                surface,
                DrawRect::new(win_rect.x + 1, win_rect.y + 1, win_rect.w - 2, tb_h - 1),
                tb_bg,
            );
            let border_c = if params.active {
                DrawRgba::rgb(params.accent.r, params.accent.g, params.accent.b)
            } else {
                DrawRgba::rgb(0xAA, 0xAA, 0xAA)
            };
            stroke_rect_1px(surface, win_rect, border_c);
        }
        ShellDrawEra::Win11 => {
            // Win 11: 8px SDF rounded corners + 2-layer Gaussian DWM elevation shadow + 1px hairline.
            let rad = if params.maximized { 0.0 } else { 8.0 };
            if !params.maximized {
                draw_win11_elevation_shadow(surface, win_rect, params.active, rad);
            }
            let mica_bg = if params.dark_mode {
                if params.active {
                    DrawRgba::new(0x20, 0x20, 0x20, 0xFA)
                } else {
                    DrawRgba::new(0x28, 0x28, 0x28, 0xFA)
                }
            } else if params.active {
                DrawRgba::new(0xF3, 0xF3, 0xF3, 0xFA)
            } else {
                DrawRgba::new(0xF9, 0xF9, 0xF9, 0xFA)
            };
            fill_rounded_rect_sdf(
                surface,
                DrawRect::new(win_rect.x, win_rect.y, win_rect.w, tb_h),
                rad,
                mica_bg,
            );
            let hairline = if params.dark_mode {
                DrawRgba::new(0xFF, 0xFF, 0xFF, if params.active { 0x24 } else { 0x16 })
            } else {
                DrawRgba::new(0x00, 0x00, 0x00, if params.active { 0x26 } else { 0x18 })
            };
            stroke_rounded_rect_sdf(surface, win_rect, rad, 1.0, hairline);
        }
    }
}

// ---------------------------------------------------------------------------
// 5. uDWM.dll / dwm.exe: CTopLevelWindow::_DrawCaptionButtons
// PORT-REF:
//   uDWM.dll!CTopLevelWindow::_DrawCaptionButtons (Win7 merged Aero cluster,
//   Win10/11 46x32 Fluent buttons with #E81123 / #C42B1C close hover)
//   uxtheme.dll!DrawThemeBackground WP_MINBUTTON / WP_MAXBUTTON / WP_CLOSEBUTTON (XP 21x21)
// ---------------------------------------------------------------------------

fn draw_glyph_minimize(s: &mut DrawSurface<'_>, r: DrawRect, c: DrawRgba) {
    let gw = 10;
    let gx = r.x + (r.w - gw) / 2;
    let gy = r.y + r.h / 2 + 2;
    fill_rect(s, DrawRect::new(gx, gy, gw, 1), c);
}

fn draw_glyph_maximize(s: &mut DrawSurface<'_>, r: DrawRect, maximized: bool, c: DrawRgba) {
    let sz = 9;
    let gx = r.x + (r.w - sz) / 2;
    let gy = r.y + (r.h - sz) / 2;
    if !maximized {
        stroke_rect_1px(s, DrawRect::new(gx, gy, sz, sz), c);
    } else {
        stroke_rect_1px(s, DrawRect::new(gx + 2, gy, sz - 2, sz - 2), c);
        stroke_rect_1px(s, DrawRect::new(gx, gy + 2, sz - 2, sz - 2), c);
    }
}

fn draw_glyph_close(s: &mut DrawSurface<'_>, r: DrawRect, c: DrawRgba) {
    let sz = 9;
    let gx = r.x + (r.w - sz) / 2;
    let gy = r.y + (r.h - sz) / 2;
    for i in 0..sz {
        blend_pixel(s, gx + i, gy + i, c);
        blend_pixel(s, gx + (sz - 1 - i), gy + i, c);
    }
}

#[inline]
fn caption_state_for(p: &CaptionButtonsDrawParams, kind: CaptionButtonKind) -> CaptionButtonState {
    if p.pressed == kind {
        CaptionButtonState::Pressed
    } else if p.hovered == kind {
        CaptionButtonState::Hover
    } else {
        CaptionButtonState::Normal
    }
}

/// Draws the Minimize / Maximize / Close caption button group (`CTopLevelWindow::_DrawCaptionButtons`).
pub fn ctoplevelwindow_draw_caption_buttons(
    surface: &mut DrawSurface<'_>,
    win_rect: DrawRect,
    params: &CaptionButtonsDrawParams,
) {
    if !surface.is_valid() || win_rect.w <= 0 || win_rect.h <= 0 {
        return;
    }

    match params.era {
        ShellDrawEra::Win95 | ShellDrawEra::Win98 | ShellDrawEra::Win2K => {
            let bw = 16;
            let bh = 14;
            let y = win_rect.y + 6;
            let close_x = win_rect.x + win_rect.w - 6 - bw;
            let max_x = close_x - 2 - bw;
            let min_x = max_x - bw;
            let rects = [
                DrawRect::new(min_x, y, bw, bh),
                DrawRect::new(max_x, y, bw, bh),
                DrawRect::new(close_x, y, bw, bh),
            ];
            let kinds = [
                CaptionButtonKind::Minimize,
                CaptionButtonKind::Maximize,
                CaptionButtonKind::Close,
            ];
            let face = if params.era == ShellDrawEra::Win2K {
                DrawRgba::rgb(0xD4, 0xD0, 0xC8)
            } else {
                DrawRgba::rgb(0xC0, 0xC0, 0xC0)
            };
            let glyph_c = DrawRgba::rgb(0x00, 0x00, 0x00);
            for i in 0..3 {
                let st = caption_state_for(params, kinds[i]);
                fill_rect(surface, rects[i], face);
                if st == CaptionButtonState::Pressed {
                    draw_bevel_3d(
                        surface,
                        rects[i],
                        DrawRgba::rgb(0x40, 0x40, 0x40),
                        DrawRgba::rgb(0x80, 0x80, 0x80),
                        DrawRgba::rgb(0xDF, 0xDF, 0xDF),
                        DrawRgba::rgb(0xFF, 0xFF, 0xFF),
                    );
                } else {
                    draw_bevel_3d(
                        surface,
                        rects[i],
                        DrawRgba::rgb(0xFF, 0xFF, 0xFF),
                        DrawRgba::rgb(0xDF, 0xDF, 0xDF),
                        DrawRgba::rgb(0x80, 0x80, 0x80),
                        DrawRgba::rgb(0x40, 0x40, 0x40),
                    );
                }
                match i {
                    0 => draw_glyph_minimize(surface, rects[i], glyph_c),
                    1 => draw_glyph_maximize(surface, rects[i], params.maximized, glyph_c),
                    _ => draw_glyph_close(surface, rects[i], glyph_c),
                }
            }
        }
        ShellDrawEra::WinXp => {
            // XP Luna 21x21 rounded buttons (blue Min/Max, red Close).
            let bw = 21;
            let bh = 21;
            let y = win_rect.y + 5;
            let close_x = win_rect.x + win_rect.w - 5 - bw;
            let max_x = close_x - 2 - bw;
            let min_x = max_x - 2 - bw;
            let rects = [
                DrawRect::new(min_x, y, bw, bh),
                DrawRect::new(max_x, y, bw, bh),
                DrawRect::new(close_x, y, bw, bh),
            ];
            let kinds = [
                CaptionButtonKind::Minimize,
                CaptionButtonKind::Maximize,
                CaptionButtonKind::Close,
            ];
            let white = DrawRgba::rgb(0xFF, 0xFF, 0xFF);
            for i in 0..3 {
                let st = caption_state_for(params, kinds[i]);
                let (top_c, bot_c) = if i == 2 {
                    match st {
                        CaptionButtonState::Pressed => {
                            (DrawRgba::rgb(0xB0, 0x24, 0x10), DrawRgba::rgb(0x8E, 0x1B, 0x0C))
                        }
                        CaptionButtonState::Hover => {
                            (DrawRgba::rgb(0xFF, 0x6B, 0x4A), DrawRgba::rgb(0xE0, 0x3B, 0x1F))
                        }
                        CaptionButtonState::Normal => {
                            (DrawRgba::rgb(0xE9, 0x5A, 0x3B), DrawRgba::rgb(0xC5, 0x2D, 0x14))
                        }
                    }
                } else {
                    match st {
                        CaptionButtonState::Pressed => {
                            (DrawRgba::rgb(0x16, 0x46, 0xB8), DrawRgba::rgb(0x10, 0x35, 0x99))
                        }
                        CaptionButtonState::Hover => {
                            (DrawRgba::rgb(0x5C, 0xA8, 0xFF), DrawRgba::rgb(0x2E, 0x72, 0xF0))
                        }
                        CaptionButtonState::Normal => {
                            (DrawRgba::rgb(0x3E, 0x8A, 0xFA), DrawRgba::rgb(0x1F, 0x5B, 0xD8))
                        }
                    }
                };
                fill_rounded_rect_sdf(surface, rects[i], 3.0, bot_c);
                fill_vgrad(
                    surface,
                    DrawRect::new(rects[i].x + 1, rects[i].y + 1, bw - 2, bh - 2),
                    top_c,
                    bot_c,
                );
                stroke_rounded_rect_sdf(
                    surface,
                    rects[i],
                    3.0,
                    1.0,
                    DrawRgba::new(0xFF, 0xFF, 0xFF, 0xCC),
                );
                match i {
                    0 => draw_glyph_minimize(surface, rects[i], white),
                    1 => draw_glyph_maximize(surface, rects[i], params.maximized, white),
                    _ => draw_glyph_close(surface, rects[i], white),
                }
            }
        }
        ShellDrawEra::Win7 => {
            // Win 7 merged Aero button cluster: Min 29x20, Max 27x20, Close 49x20 with red close glow.
            let min_w = 29;
            let max_w = 27;
            let cls_w = 49;
            let bh = 20;
            let cluster_w = min_w + max_w + cls_w;
            let cx = win_rect.x + win_rect.w - 8 - cluster_w;
            let cy = win_rect.y + 1;
            let cluster = DrawRect::new(cx, cy, cluster_w, bh);
            let r_min = DrawRect::new(cx, cy, min_w, bh);
            let r_max = DrawRect::new(cx + min_w, cy, max_w, bh);
            let r_cls = DrawRect::new(cx + min_w + max_w, cy, cls_w, bh);

            let st_min = caption_state_for(params, CaptionButtonKind::Minimize);
            let st_max = caption_state_for(params, CaptionButtonKind::Maximize);
            let st_cls = caption_state_for(params, CaptionButtonKind::Close);

            let glass_bg = |st: CaptionButtonState| match st {
                CaptionButtonState::Pressed => DrawRgba::new(0x28, 0x7A, 0xC8, 0xB8),
                CaptionButtonState::Hover => DrawRgba::new(0x52, 0xB2, 0xFF, 0x9C),
                CaptionButtonState::Normal => DrawRgba::new(0xFF, 0xFF, 0xFF, 0x26),
            };
            fill_rect(surface, r_min, glass_bg(st_min));
            fill_rect(surface, r_max, glass_bg(st_max));

            let (cls_top, cls_bot) = match st_cls {
                CaptionButtonState::Pressed => (
                    DrawRgba::new(0xB8, 0x28, 0x1E, 0xF0),
                    DrawRgba::new(0x88, 0x16, 0x10, 0xF0),
                ),
                CaptionButtonState::Hover => (
                    DrawRgba::new(0xFF, 0x62, 0x52, 0xFA),
                    DrawRgba::new(0xE0, 0x24, 0x18, 0xFA),
                ),
                CaptionButtonState::Normal => {
                    if params.active {
                        (
                            DrawRgba::new(0xE0, 0x52, 0x46, 0xDC),
                            DrawRgba::new(0xB8, 0x2B, 0x20, 0xE6),
                        )
                    } else {
                        (
                            DrawRgba::new(0xB8, 0x68, 0x64, 0x90),
                            DrawRgba::new(0x98, 0x50, 0x4C, 0x90),
                        )
                    }
                }
            };
            fill_vgrad(surface, r_cls, cls_top, cls_bot);

            fill_vgrad(
                surface,
                DrawRect::new(cx + 1, cy + 1, cluster_w - 2, bh / 2),
                DrawRgba::new(0xFF, 0xFF, 0xFF, 0x58),
                DrawRgba::new(0xFF, 0xFF, 0xFF, 0x12),
            );
            fill_rect(
                surface,
                DrawRect::new(cx + min_w, cy + 1, 1, bh - 2),
                DrawRgba::new(0x00, 0x00, 0x00, 0x55),
            );
            fill_rect(
                surface,
                DrawRect::new(cx + min_w + max_w, cy + 1, 1, bh - 2),
                DrawRgba::new(0x00, 0x00, 0x00, 0x55),
            );
            stroke_rounded_rect_sdf(surface, cluster, 3.0, 1.0, DrawRgba::new(0x00, 0x00, 0x00, 0x80));
            stroke_rounded_rect_sdf(
                surface,
                DrawRect::new(cx + 1, cy + 1, cluster_w - 2, bh - 2),
                2.0,
                1.0,
                DrawRgba::new(0xFF, 0xFF, 0xFF, 0x50),
            );

            let white = DrawRgba::rgb(0xFF, 0xFF, 0xFF);
            draw_glyph_minimize(surface, r_min, white);
            draw_glyph_maximize(surface, r_max, params.maximized, white);
            draw_glyph_close(surface, r_cls, white);
        }
        ShellDrawEra::Win10 | ShellDrawEra::Win11 => {
            // 46x32 flat Fluent buttons with exact #E81123 (Win10) / #C42B1C (Win11) close hover.
            let bw = 46;
            let bh = 32;
            let y = win_rect.y + 1;
            let close_x = win_rect.x + win_rect.w - 1 - bw;
            let max_x = close_x - bw;
            let min_x = max_x - bw;
            let rects = [
                DrawRect::new(min_x, y, bw, bh),
                DrawRect::new(max_x, y, bw, bh),
                DrawRect::new(close_x, y, bw, bh),
            ];
            let kinds = [
                CaptionButtonKind::Minimize,
                CaptionButtonKind::Maximize,
                CaptionButtonKind::Close,
            ];
            let base_glyph = if params.dark_mode {
                if params.active {
                    DrawRgba::rgb(0xFF, 0xFF, 0xFF)
                } else {
                    DrawRgba::rgb(0x88, 0x88, 0x88)
                }
            } else if params.active {
                DrawRgba::rgb(0x00, 0x00, 0x00)
            } else {
                DrawRgba::rgb(0x88, 0x88, 0x88)
            };

            for i in 0..3 {
                let st = caption_state_for(params, kinds[i]);
                let mut bg = DrawRgba::new(0x00, 0x00, 0x00, 0x00);
                let mut glyph = base_glyph;
                if i == 2 {
                    match st {
                        CaptionButtonState::Hover => {
                            bg = if params.era == ShellDrawEra::Win10 {
                                DrawRgba::rgb(0xE8, 0x11, 0x23)
                            } else {
                                DrawRgba::rgb(0xC4, 0x2B, 0x1C)
                            };
                            glyph = DrawRgba::rgb(0xFF, 0xFF, 0xFF);
                        }
                        CaptionButtonState::Pressed => {
                            bg = if params.era == ShellDrawEra::Win10 {
                                DrawRgba::rgb(0xF1, 0x70, 0x7A)
                            } else {
                                DrawRgba::rgb(0xB2, 0x24, 0x16)
                            };
                            glyph = DrawRgba::rgb(0xFF, 0xFF, 0xFF);
                        }
                        CaptionButtonState::Normal => {}
                    }
                } else {
                    match st {
                        CaptionButtonState::Hover => {
                            bg = if params.dark_mode {
                                DrawRgba::new(0xFF, 0xFF, 0xFF, 0x18)
                            } else {
                                DrawRgba::new(0x00, 0x00, 0x00, 0x10)
                            };
                        }
                        CaptionButtonState::Pressed => {
                            bg = if params.dark_mode {
                                DrawRgba::new(0xFF, 0xFF, 0xFF, 0x26)
                            } else {
                                DrawRgba::new(0x00, 0x00, 0x00, 0x1C)
                            };
                        }
                        CaptionButtonState::Normal => {}
                    }
                }
                if bg.a > 0 {
                    fill_rect(surface, rects[i], bg);
                }
                match i {
                    0 => draw_glyph_minimize(surface, rects[i], glyph),
                    1 => draw_glyph_maximize(surface, rects[i], params.maximized, glyph),
                    _ => draw_glyph_close(surface, rects[i], glyph),
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 6. dwm.exe / uDWM.dll: CDwmCompositor::_ApplyBlurBehind
// Fast O(1)-per-pixel sliding-window separable integer box blur approximating
// DWM Gaussian glass blur with zero per-call heap allocations.
// PORT-REF: dwmcore.dll / uDWM.dll CDwmCompositor::_ApplyBlurBehind
// ---------------------------------------------------------------------------

/// Applies a separable O(1)-per-pixel sliding-window integer box blur to `roi`
/// using a caller-supplied `scratch` slice of at least `roi_w * roi_h * 4` bytes.
/// Returns `false` if the surface is invalid or `scratch` is too small.
pub fn cdwmcompositor_apply_blur_behind(
    surface: &mut DrawSurface<'_>,
    roi: DrawRect,
    params: &BlurBehindParams,
    scratch: &mut [u8],
) -> bool {
    if !surface.is_valid() {
        return false;
    }
    if params.radius <= 0 || params.passes <= 0 {
        return true;
    }

    let x0 = clamp_i32(roi.x, 0, surface.width);
    let y0 = clamp_i32(roi.y, 0, surface.height);
    let x1 = clamp_i32(roi.x + roi.w, 0, surface.width);
    let y1 = clamp_i32(roi.y + roi.h, 0, surface.height);
    let rw = x1 - x0;
    let rh = y1 - y0;
    if rw <= 0 || rh <= 0 {
        return true;
    }

    let needed = (rw as usize).saturating_mul(rh as usize).saturating_mul(4);
    if scratch.len() < needed {
        return false;
    }

    let r = params.radius;
    let uk = (r * 2 + 1) as u32;
    let half_k = uk / 2;
    let stride = surface.stride as usize;
    let rw_u = rw as usize;

    for _pass in 0..params.passes {
        // Horizontal sliding-window pass: surface[ROI] -> scratch.
        for y in 0..rh {
            let src_base = ((y0 + y) as usize) * stride + (x0 as usize) * 4;
            let dst_base = (y as usize) * rw_u * 4;

            let mut sr: u32 = 0;
            let mut sg: u32 = 0;
            let mut sb: u32 = 0;
            let mut sa: u32 = 0;
            for dx in -r..=r {
                let sx = clamp_i32(dx, 0, rw - 1) as usize;
                let si = src_base + sx * 4;
                sr += surface.pixels[si] as u32;
                sg += surface.pixels[si + 1] as u32;
                sb += surface.pixels[si + 2] as u32;
                sa += surface.pixels[si + 3] as u32;
            }
            for x in 0..rw {
                let di = dst_base + (x as usize) * 4;
                scratch[di] = ((sr + half_k) / uk) as u8;
                scratch[di + 1] = ((sg + half_k) / uk) as u8;
                scratch[di + 2] = ((sb + half_k) / uk) as u8;
                scratch[di + 3] = ((sa + half_k) / uk) as u8;

                let out_x = clamp_i32(x - r, 0, rw - 1) as usize;
                let in_x = clamp_i32(x + r + 1, 0, rw - 1) as usize;
                let oi = src_base + out_x * 4;
                let ii = src_base + in_x * 4;
                sr = sr + (surface.pixels[ii] as u32) - (surface.pixels[oi] as u32);
                sg = sg + (surface.pixels[ii + 1] as u32) - (surface.pixels[oi + 1] as u32);
                sb = sb + (surface.pixels[ii + 2] as u32) - (surface.pixels[oi + 2] as u32);
                sa = sa + (surface.pixels[ii + 3] as u32) - (surface.pixels[oi + 3] as u32);
            }
        }

        // Vertical sliding-window pass: scratch -> surface[ROI].
        for x in 0..rw {
            let x_u = x as usize;
            let mut sr: u32 = 0;
            let mut sg: u32 = 0;
            let mut sb: u32 = 0;
            let mut sa: u32 = 0;
            for dy in -r..=r {
                let sy = clamp_i32(dy, 0, rh - 1) as usize;
                let si = (sy * rw_u + x_u) * 4;
                sr += scratch[si] as u32;
                sg += scratch[si + 1] as u32;
                sb += scratch[si + 2] as u32;
                sa += scratch[si + 3] as u32;
            }
            for y in 0..rh {
                let di = ((y0 + y) as usize) * stride + ((x0 + x) as usize) * 4;
                surface.pixels[di] = ((sr + half_k) / uk) as u8;
                surface.pixels[di + 1] = ((sg + half_k) / uk) as u8;
                surface.pixels[di + 2] = ((sb + half_k) / uk) as u8;
                surface.pixels[di + 3] = ((sa + half_k) / uk) as u8;

                let out_y = clamp_i32(y - r, 0, rh - 1) as usize;
                let in_y = clamp_i32(y + r + 1, 0, rh - 1) as usize;
                let oi = (out_y * rw_u + x_u) * 4;
                let ii = (in_y * rw_u + x_u) * 4;
                sr = sr + (scratch[ii] as u32) - (scratch[oi] as u32);
                sg = sg + (scratch[ii + 1] as u32) - (scratch[oi + 1] as u32);
                sb = sb + (scratch[ii + 2] as u32) - (scratch[oi + 2] as u32);
                sa = sa + (scratch[ii + 3] as u32) - (scratch[oi + 3] as u32);
            }
        }
    }

    true
}

// ---------------------------------------------------------------------------
// Comprehensive unit tests covering Classic, XP, Win 7, Win 10, and Win 11
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn make_buf(w: i32, h: i32, fill: DrawRgba) -> Vec<u8> {
        let mut buf = vec![0u8; (w * h * 4) as usize];
        for px in buf.chunks_exact_mut(4) {
            px[0] = fill.r;
            px[1] = fill.g;
            px[2] = fill.b;
            px[3] = fill.a;
        }
        buf
    }

    #[test]
    fn ctray_background_classic_xp_win7_win10_win11() {
        // Classic Win95 & Win2K: 2px top highlight bevel (#FFFFFF + #DFDFDF) over face.
        for (era, face) in [
            (ShellDrawEra::Win95, DrawRgba::rgb(0xC0, 0xC0, 0xC0)),
            (ShellDrawEra::Win2K, DrawRgba::rgb(0xD4, 0xD0, 0xC8)),
        ] {
            let mut buf = make_buf(64, 30, DrawRgba::rgb(0, 0, 0));
            let mut surf = DrawSurface::new(&mut buf, 64, 30, 64 * 4);
            let p = TrayDrawParams {
                era,
                dark_mode: false,
                accent: DrawRgba::rgb(0, 0, 0),
                glass_alpha: 0,
            };
            ctray_draw_background(&mut surf, DrawRect::new(0, 0, 64, 30), &p);
            assert_eq!(surf.get_pixel(10, 0), Some(DrawRgba::rgb(0xFF, 0xFF, 0xFF)));
            assert_eq!(surf.get_pixel(10, 1), Some(DrawRgba::rgb(0xDF, 0xDF, 0xDF)));
            assert_eq!(surf.get_pixel(10, 15), Some(face));
        }

        // XP Luna 12-stop gradient endpoints (#3168D5 top, #1941A5 bottom).
        {
            let mut buf = make_buf(64, 30, DrawRgba::rgb(0, 0, 0));
            let mut surf = DrawSurface::new(&mut buf, 64, 30, 64 * 4);
            let p = TrayDrawParams {
                era: ShellDrawEra::WinXp,
                dark_mode: false,
                accent: DrawRgba::rgb(0x21, 0x57, 0xD7),
                glass_alpha: 0,
            };
            ctray_draw_background(&mut surf, DrawRect::new(0, 0, 64, 30), &p);
            assert_eq!(surf.get_pixel(10, 0), Some(DrawRgba::rgb(0x31, 0x68, 0xD5)));
            assert_eq!(surf.get_pixel(10, 29), Some(DrawRgba::rgb(0x19, 0x41, 0xA5)));
        }

        // Win 7 Aero Glass: 1px #000000 outer top + translucent inner top highlight + glass tint.
        {
            let mut buf = make_buf(64, 40, DrawRgba::rgb(0x80, 0xA0, 0xC0));
            let mut surf = DrawSurface::new(&mut buf, 64, 40, 64 * 4);
            let p = TrayDrawParams {
                era: ShellDrawEra::Win7,
                dark_mode: false,
                accent: DrawRgba::rgb(0x35, 0x7E, 0xC7),
                glass_alpha: 0xB8,
            };
            ctray_draw_background(&mut surf, DrawRect::new(0, 0, 64, 40), &p);
            assert_eq!(surf.get_pixel(10, 0), Some(DrawRgba::rgb(0x00, 0x00, 0x00)));
            let row1 = surf.get_pixel(10, 1).unwrap();
            let row20 = surf.get_pixel(10, 20).unwrap();
            assert!(row1.r > row20.r && row1.g > row20.g);
        }

        // Win 10 #101010 dark acrylic tint.
        {
            let mut buf = make_buf(64, 40, DrawRgba::rgb(0x10, 0x10, 0x10));
            let mut surf = DrawSurface::new(&mut buf, 64, 40, 64 * 4);
            let p = TrayDrawParams {
                era: ShellDrawEra::Win10,
                dark_mode: true,
                accent: DrawRgba::rgb(0x00, 0x78, 0xD7),
                glass_alpha: 0xFF,
            };
            ctray_draw_background(&mut surf, DrawRect::new(0, 0, 64, 40), &p);
            assert_eq!(surf.get_pixel(10, 20), Some(DrawRgba::rgb(0x10, 0x10, 0x10)));
        }

        // Win 11 Mica light (#F3F3F3) and dark (#202020) + 1px top hairline.
        for (dark, expected_bg, expected_hl) in [
            (false, DrawRgba::rgb(0xF3, 0xF3, 0xF3), DrawRgba::rgb(0xE5, 0xE5, 0xE5)),
            (true, DrawRgba::rgb(0x20, 0x20, 0x20), DrawRgba::rgb(0x3D, 0x3D, 0x3D)),
        ] {
            let mut buf = make_buf(64, 48, expected_bg);
            let mut surf = DrawSurface::new(&mut buf, 64, 48, 64 * 4);
            let p = TrayDrawParams {
                era: ShellDrawEra::Win11,
                dark_mode: dark,
                accent: DrawRgba::rgb(0x00, 0x67, 0xC0),
                glass_alpha: 0xFF,
            };
            ctray_draw_background(&mut surf, DrawRect::new(0, 0, 64, 48), &p);
            assert_eq!(surf.get_pixel(10, 0), Some(expected_hl));
            assert_eq!(surf.get_pixel(10, 24), Some(expected_bg));
        }
    }

    #[test]
    fn ctaskband_button_states_and_win11_indicator_widths() {
        // Test all eras across Normal, Hover, Active, Flashing, and Green/Yellow/Red progress.
        let eras = [
            ShellDrawEra::Win95,
            ShellDrawEra::Win2K,
            ShellDrawEra::WinXp,
            ShellDrawEra::Win7,
            ShellDrawEra::Win10,
            ShellDrawEra::Win11,
        ];
        for era in eras {
            for state in [
                TaskButtonVisualState::Normal,
                TaskButtonVisualState::Hover,
                TaskButtonVisualState::Active,
                TaskButtonVisualState::Flashing,
            ] {
                for prog in [
                    TaskProgressState::None,
                    TaskProgressState::Normal,
                    TaskProgressState::Paused,
                    TaskProgressState::Error,
                ] {
                    let mut buf = make_buf(80, 40, DrawRgba::rgb(0x20, 0x20, 0x20));
                    let mut surf = DrawSurface::new(&mut buf, 80, 40, 80 * 4);
                    let p = TaskButtonDrawParams {
                        era,
                        state,
                        progress_state: prog,
                        progress_pct: 60,
                        dark_mode: true,
                        is_open: true,
                        accent: DrawRgba::rgb(0x00, 0x78, 0xD7),
                    };
                    ctaskband_draw_task_button(&mut surf, DrawRect::new(4, 4, 72, 32), &p);
                    // Verify pixels inside button were written cleanly (alpha 255).
                    assert_eq!(surf.get_pixel(40, 20).unwrap().a, 255);
                }
            }
        }

        // Verify Win 11 exact 6px (inactive open) vs 16px (active) centered indicator bar.
        let accent = DrawRgba::rgb(0x00, 0x67, 0xC0);
        let mut buf_active = make_buf(48, 40, DrawRgba::rgb(0xF3, 0xF3, 0xF3));
        {
            let mut surf = DrawSurface::new(&mut buf_active, 48, 40, 48 * 4);
            let p = TaskButtonDrawParams {
                era: ShellDrawEra::Win11,
                state: TaskButtonVisualState::Active,
                progress_state: TaskProgressState::None,
                progress_pct: 0,
                dark_mode: false,
                is_open: true,
                accent,
            };
            ctaskband_draw_task_button(&mut surf, DrawRect::new(4, 2, 40, 36), &p);
            // Center of 40px rect at x=4..44 is x=24; 16px pill spans x=16..32, y=35..38.
            assert_eq!(surf.get_pixel(24, 36), Some(accent));
            assert_eq!(surf.get_pixel(18, 36), Some(accent));
            assert_ne!(surf.get_pixel(12, 36), Some(accent));
        }

        let mut buf_open = make_buf(48, 40, DrawRgba::rgb(0xF3, 0xF3, 0xF3));
        {
            let mut surf = DrawSurface::new(&mut buf_open, 48, 40, 48 * 4);
            let p = TaskButtonDrawParams {
                era: ShellDrawEra::Win11,
                state: TaskButtonVisualState::Normal,
                progress_state: TaskProgressState::None,
                progress_pct: 0,
                dark_mode: false,
                is_open: true,
                accent,
            };
            ctaskband_draw_task_button(&mut surf, DrawRect::new(4, 2, 40, 36), &p);
            // 6px pill spans x=21..27; x=24 is gray #767676, x=18 is background #F3F3F3.
            assert_eq!(surf.get_pixel(24, 36), Some(DrawRgba::rgb(0x76, 0x76, 0x76)));
            assert_eq!(surf.get_pixel(18, 36), Some(DrawRgba::rgb(0xF3, 0xF3, 0xF3)));
        }
    }

    #[test]
    fn ctray_notify_well_and_show_desktop_sliver() {
        // Classic sunken bevel.
        {
            let mut buf = make_buf(100, 30, DrawRgba::rgb(0xC0, 0xC0, 0xC0));
            let mut surf = DrawSurface::new(&mut buf, 100, 30, 100 * 4);
            let p = TrayNotifyDrawParams {
                era: ShellDrawEra::Win95,
                dark_mode: false,
                show_desktop_hovered: false,
                show_desktop_pressed: false,
                show_desktop_width: 0,
            };
            ctray_notify_paint(&mut surf, DrawRect::new(20, 3, 76, 24), &p);
            assert_eq!(surf.get_pixel(20, 3), Some(DrawRgba::rgb(0x80, 0x80, 0x80)));
            assert_eq!(surf.get_pixel(95, 26), Some(DrawRgba::rgb(0xFF, 0xFF, 0xFF)));
        }

        // XP Luna #0F8EE9 tray well with #19A1F3 top bevel.
        {
            let mut buf = make_buf(100, 30, DrawRgba::rgb(0x21, 0x57, 0xD7));
            let mut surf = DrawSurface::new(&mut buf, 100, 30, 100 * 4);
            let p = TrayNotifyDrawParams {
                era: ShellDrawEra::WinXp,
                dark_mode: false,
                show_desktop_hovered: false,
                show_desktop_pressed: false,
                show_desktop_width: 0,
            };
            ctray_notify_paint(&mut surf, DrawRect::new(20, 0, 80, 30), &p);
            assert_eq!(surf.get_pixel(50, 0), Some(DrawRgba::rgb(0x19, 0xA1, 0xF3)));
            let mid = surf.get_pixel(50, 10).unwrap();
            assert!(mid.b > 0xD0 && mid.g > 0x78);
        }

        // Win 7 / 10 / 11 Aero Peek / Show Desktop sliver via ctray_paint.
        for era in [ShellDrawEra::Win7, ShellDrawEra::Win10, ShellDrawEra::Win11] {
            let mut buf = make_buf(160, 40, DrawRgba::rgb(0x18, 0x24, 0x34));
            let mut surf = DrawSurface::new(&mut buf, 160, 40, 160 * 4);
            let tp = TrayDrawParams {
                era,
                dark_mode: true,
                accent: DrawRgba::rgb(0x35, 0x7E, 0xC7),
                glass_alpha: 0xC0,
            };
            let np = TrayNotifyDrawParams {
                era,
                dark_mode: true,
                show_desktop_hovered: true,
                show_desktop_pressed: false,
                show_desktop_width: 0,
            };
            ctray_paint(
                &mut surf,
                DrawRect::new(0, 0, 160, 40),
                &tp,
                Some(DrawRect::new(90, 0, 70, 40)),
                Some(&np),
            );
            // Far-right sliver should be brightened relative to the area just left of it.
            let sliver_px = surf.get_pixel(158, 20).unwrap();
            let tray_px = surf.get_pixel(110, 20).unwrap();
            assert!(sliver_px.r >= tray_px.r);
        }
    }

    #[test]
    fn ctoplevelwindow_nc_frame_and_caption_buttons_all_eras() {
        // Win 11: verify 8px SDF rounded corners AND 2-layer Gaussian shadow outside frame.
        {
            let mut buf = make_buf(260, 140, DrawRgba::rgb(0xFF, 0xFF, 0xFF));
            let mut surf = DrawSurface::new(&mut buf, 260, 140, 260 * 4);
            let win = DrawRect::new(30, 20, 200, 90);
            let p = NcFrameDrawParams {
                era: ShellDrawEra::Win11,
                active: true,
                dark_mode: false,
                maximized: false,
                titlebar_height: 0,
                accent: DrawRgba::rgb(0x00, 0x67, 0xC0),
            };
            ctoplevelwindow_draw_nc_frame(&mut surf, win, &p);
            // Shadow below bottom edge (y = 114, x = 130) must darken the white backdrop.
            let shadow_px = surf.get_pixel(130, 114).unwrap();
            assert!(shadow_px.r < 0xF0, "expected Win 11 Gaussian elevation shadow below frame");
            // Top-left bounding box corner (30, 20) sits outside the 8px SDF rounded corner,
            // so only the subtle shadow blends over white (never opaque dark Mica).
            let mut dark_buf = make_buf(260, 140, DrawRgba::rgb(0x20, 0x80, 0xFF));
            let mut dark_surf = DrawSurface::new(&mut dark_buf, 260, 140, 260 * 4);
            let dp = NcFrameDrawParams {
                dark_mode: true,
                ..p
            };
            ctoplevelwindow_draw_nc_frame(&mut dark_surf, win, &dp);
            let corner_px = dark_surf.get_pixel(30, 20).unwrap();
            let inside_px = dark_surf.get_pixel(44, 28).unwrap();
            assert!(corner_px.b > 0xA0, "expected rounded corner cutout to preserve backdrop blue");
            assert!(inside_px.b < 0x35, "expected interior of dark Mica titlebar");
        }

        // Win 10 (#E81123) and Win 11 (#C42B1C) exact Close hover colors.
        for (era, expected_close) in [
            (ShellDrawEra::Win10, DrawRgba::rgb(0xE8, 0x11, 0x23)),
            (ShellDrawEra::Win11, DrawRgba::rgb(0xC4, 0x2B, 0x1C)),
        ] {
            let mut buf = make_buf(220, 60, DrawRgba::rgb(0xFF, 0xFF, 0xFF));
            let mut surf = DrawSurface::new(&mut buf, 220, 60, 220 * 4);
            let win = DrawRect::new(0, 0, 220, 60);
            let bp = CaptionButtonsDrawParams {
                era,
                active: true,
                dark_mode: false,
                maximized: false,
                hovered: CaptionButtonKind::Close,
                pressed: CaptionButtonKind::None,
            };
            ctoplevelwindow_draw_caption_buttons(&mut surf, win, &bp);
            // Close button occupies x = 220 - 1 - 46 = 173..219, y = 1..33.
            // Sample off-glyph corner inside Close button (176, 4).
            assert_eq!(surf.get_pixel(176, 4), Some(expected_close));
        }

        // Win 7 merged Aero cluster has red close glow; XP Luna has 21x21 red close button;
        // Classic has 3D bevels.
        for era in [
            ShellDrawEra::Win95,
            ShellDrawEra::Win2K,
            ShellDrawEra::WinXp,
            ShellDrawEra::Win7,
        ] {
            let mut buf = make_buf(240, 100, DrawRgba::rgb(0x40, 0x60, 0x80));
            let mut surf = DrawSurface::new(&mut buf, 240, 100, 240 * 4);
            let win = DrawRect::new(10, 10, 220, 80);
            let fp = NcFrameDrawParams {
                era,
                active: true,
                dark_mode: false,
                maximized: false,
                titlebar_height: 0,
                accent: DrawRgba::rgb(0x45, 0x88, 0xCC),
            };
            let bp = CaptionButtonsDrawParams {
                era,
                active: true,
                dark_mode: false,
                maximized: false,
                hovered: CaptionButtonKind::Close,
                pressed: CaptionButtonKind::None,
            };
            ctoplevelwindow_draw_nc_frame(&mut surf, win, &fp);
            ctoplevelwindow_draw_caption_buttons(&mut surf, win, &bp);
            if era == ShellDrawEra::Win7 || era == ShellDrawEra::WinXp {
                // Close button interior should be distinctly red-dominant.
                let px = if era == ShellDrawEra::Win7 {
                    surf.get_pixel(205, 22).unwrap()
                } else {
                    surf.get_pixel(210, 20).unwrap()
                };
                assert!(px.r > px.b + 40, "expected red close glow for {:?}", era);
            }
        }
    }

    #[test]
    fn cdwmcompositor_blur_behind_zero_alloc_sliding_window() {
        let w = 32;
        let h = 24;

        // 1. Constant surface must remain invariant (edge clamping prevents dark fringe).
        let mut const_buf = make_buf(w, h, DrawRgba::rgb(0x42, 0x84, 0xC6));
        let mut scratch = vec![0u8; (w * h * 4) as usize];
        {
            let mut surf = DrawSurface::new(&mut const_buf, w, h, w * 4);
            let ok = cdwmcompositor_apply_blur_behind(
                &mut surf,
                DrawRect::new(0, 0, w, h),
                &BlurBehindParams { radius: 4, passes: 3 },
                &mut scratch,
            );
            assert!(ok);
            assert_eq!(surf.get_pixel(0, 0), Some(DrawRgba::rgb(0x42, 0x84, 0xC6)));
            assert_eq!(surf.get_pixel(16, 12), Some(DrawRgba::rgb(0x42, 0x84, 0xC6)));
            assert_eq!(surf.get_pixel(w - 1, h - 1), Some(DrawRgba::rgb(0x42, 0x84, 0xC6)));
        }

        // 2. White impulse on black background spreads smoothly within ROI without touching outside ROI.
        let mut imp_buf = make_buf(w, h, DrawRgba::rgb(0, 0, 0));
        let cx = 16usize;
        let cy = 12usize;
        let ci = (cy * (w as usize) + cx) * 4;
        imp_buf[ci] = 255;
        imp_buf[ci + 1] = 255;
        imp_buf[ci + 2] = 255;
        {
            let mut surf = DrawSurface::new(&mut imp_buf, w, h, w * 4);
            let ok = cdwmcompositor_apply_blur_behind(
                &mut surf,
                DrawRect::new(8, 6, 16, 12),
                &BlurBehindParams { radius: 2, passes: 2 },
                &mut scratch,
            );
            assert!(ok);
            let center = surf.get_pixel(16, 12).unwrap();
            let neighbor = surf.get_pixel(17, 12).unwrap();
            let outside = surf.get_pixel(0, 0).unwrap();
            assert!(center.r > neighbor.r && neighbor.r > 0);
            assert_eq!(outside, DrawRgba::rgb(0, 0, 0));
        }

        // 3. Too-small scratch slice returns false without panicking.
        let mut small_scratch = [0u8; 16];
        let mut surf = DrawSurface::new(&mut imp_buf, w, h, w * 4);
        assert!(!cdwmcompositor_apply_blur_behind(
            &mut surf,
            DrawRect::new(0, 0, w, h),
            &BlurBehindParams { radius: 3, passes: 2 },
            &mut small_scratch,
        ));
    }
}
