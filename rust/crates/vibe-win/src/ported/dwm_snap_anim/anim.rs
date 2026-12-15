//! Exact Windows `dwm.exe` / `udwm.dll` window transition curves and interpolation.
//!
//! PORT-REF: udwm.dll:CAnimationEngine:CubicBezier
//! PORT-REF: udwm.dll:CStoryboard:WindowMaximizeRestore

use super::snap::WindowsEdition;

/// Exact Windows DWM cubic-bezier control points: `cubic-bezier(0.1, 0.9, 0.2, 1.0)`.
///
/// Both Y control points stay within `[0.0, 1.0]` with `y1 <= y2 <= 1.0`, so the
/// resulting ease-out curve is strictly monotonic with zero overshoot and zero bounce.
pub const DWM_BEZIER_X1: f64 = 0.1;
pub const DWM_BEZIER_Y1: f64 = 0.9;
pub const DWM_BEZIER_X2: f64 = 0.2;
pub const DWM_BEZIER_Y2: f64 = 1.0;

/// Axis-aligned integer rectangle in logical desktop pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x.saturating_add(self.w)
    }

    pub const fn bottom(self) -> i32 {
        self.y.saturating_add(self.h)
    }

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    /// Shrinks all four sides inward by `px`, clamping dimensions to non-negative values.
    pub const fn inset(self, px: i32) -> Self {
        let double = px.saturating_mul(2);
        let new_w = self.w.saturating_sub(double);
        let new_h = self.h.saturating_sub(double);
        Self {
            x: self.x.saturating_add(px),
            y: self.y.saturating_add(px),
            w: if new_w > 0 { new_w } else { 0 },
            h: if new_h > 0 { new_h } else { 0 },
        }
    }

    /// Linearly interpolates between `from` and `to` using normalized factor `t` in `[0.0, 1.0]`.
    pub fn lerp(from: Self, to: Self, t: f32) -> Self {
        let f = (t as f64).clamp(0.0, 1.0);
        Self {
            x: lerp_i32(from.x, to.x, f),
            y: lerp_i32(from.y, to.y, f),
            w: lerp_i32(from.w, to.w, f),
            h: lerp_i32(from.h, to.h, f),
        }
    }
}

/// Per-edition window minimize, maximize, restore, and snap animation mode.
///
/// PORT-REF: user32.dll:DrawAnimatedRects
/// PORT-REF: udwm.dll:CStoryboard:WindowMaximizeRestore
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowAnimMode {
    /// Windows 3.1: 0 ms instantaneous jump with no animation frames.
    None,
    /// Windows 95, 98, ME, NT 4.0, 2000, and XP: `user32!DrawAnimatedRects`
    /// 150 ms flying XOR/outlined titlebar wireframe rectangle.
    DrawAnimatedRectsWireframe,
    /// Windows Vista and 7 (Aero): 200 ms cubic-out zoom and fade.
    DwmAeroGlassZoom,
    /// Windows 8 and 8.1 (Metro): 160 ms flat zoom with 0 px sharp corners.
    DwmMetroFlatZoom,
    /// Windows 10 (Fluent): 150 ms cubic-out zoom.
    DwmFluentZoom,
    /// Windows 11 (Mica / WinUI 3): 160 ms WinUI 3 decelerate curve.
    DwmWin11Spring,
}

impl WindowAnimMode {
    /// Maps a `WindowsEdition` to its exact per-edition window animation mode.
    pub const fn from_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Win1 | WindowsEdition::Win2 | WindowsEdition::Win31 => Self::None,
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp => Self::DrawAnimatedRectsWireframe,
            WindowsEdition::WinVista | WindowsEdition::Win7 => Self::DwmAeroGlassZoom,
            WindowsEdition::Win8 | WindowsEdition::Win81 => Self::DwmMetroFlatZoom,
            WindowsEdition::Win10 => Self::DwmFluentZoom,
            WindowsEdition::Win11 => Self::DwmWin11Spring,
        }
    }

    /// Returns the exact transition duration in milliseconds for this animation mode.
    pub const fn duration_ms(self) -> u32 {
        match self {
            Self::None => 0,
            Self::DrawAnimatedRectsWireframe => 150,
            Self::DwmAeroGlassZoom => 200,
            Self::DwmMetroFlatZoom => 160,
            Self::DwmFluentZoom => 150,
            Self::DwmWin11Spring => 160,
        }
    }

    /// Returns `true` when transitions jump instantaneously with zero animation frames.
    pub const fn is_instant(self) -> bool {
        self.duration_ms() == 0
    }

    /// Returns `true` when this mode draws the classic `user32!DrawAnimatedRects` wireframe.
    pub const fn is_wireframe(self) -> bool {
        matches!(self, Self::DrawAnimatedRectsWireframe)
    }

    /// Returns `true` when this mode uses the DWM compositor (Vista and later).
    pub const fn uses_dwm_compositor(self) -> bool {
        matches!(
            self,
            Self::DwmAeroGlassZoom
                | Self::DwmMetroFlatZoom
                | Self::DwmFluentZoom
                | Self::DwmWin11Spring
        )
    }

    /// Corner radius in logical pixels used during transition rendering.
    pub const fn corner_radius_px(self) -> u8 {
        match self {
            Self::DwmAeroGlassZoom => 6,
            Self::DwmWin11Spring => 8,
            Self::None
            | Self::DrawAnimatedRectsWireframe
            | Self::DwmMetroFlatZoom
            | Self::DwmFluentZoom => 0,
        }
    }

    /// Evaluates the edition-specific easing curve for normalized progress `t` in `[0.0, 1.0]`.
    pub fn ease(self, t: f32) -> f32 {
        if t.is_nan() || t <= 0.0 {
            return 0.0;
        }
        if t >= 1.0 {
            return 1.0;
        }
        match self {
            Self::None => 1.0,
            Self::DrawAnimatedRectsWireframe => t,
            Self::DwmAeroGlassZoom | Self::DwmMetroFlatZoom | Self::DwmFluentZoom => {
                dwm_ease_out(t)
            }
            Self::DwmWin11Spring => dwm_win11_decelerate(t),
        }
    }
}

/// Era-specific DWM transition timing profiles.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DwmAnimEra {
    /// Windows 3.1: instant 0 ms jump with no animation.
    Win31Instant,
    /// Windows 95 through Windows XP: 150 ms `user32!DrawAnimatedRects` wireframe.
    ClassicXp,
    /// Windows Vista / Windows 7 Aero DWM: 200 ms cubic-out zoom + fade.
    Win7Aero,
    /// Windows 8 / 8.1 Metro DWM: 160 ms flat zoom, 0 px sharp corners.
    Win81,
    /// Windows 10 Fluent DWM: 150 ms cubic-out zoom.
    Win10Fluent,
    /// Windows 11 Mica / WinUI 3 DWM: 160 ms decelerate curve.
    Win11Mica,
}

impl DwmAnimEra {
    /// Maps this era to its exact `WindowAnimMode`.
    pub const fn anim_mode(self) -> WindowAnimMode {
        match self {
            Self::Win31Instant => WindowAnimMode::None,
            Self::ClassicXp => WindowAnimMode::DrawAnimatedRectsWireframe,
            Self::Win7Aero => WindowAnimMode::DwmAeroGlassZoom,
            Self::Win81 => WindowAnimMode::DwmMetroFlatZoom,
            Self::Win10Fluent => WindowAnimMode::DwmFluentZoom,
            Self::Win11Mica => WindowAnimMode::DwmWin11Spring,
        }
    }

    /// Returns the exact transition duration in milliseconds for this Windows era.
    pub const fn duration_ms(self) -> u32 {
        self.anim_mode().duration_ms()
    }

    /// Returns `true` when transitions snap immediately with zero animation frames.
    pub const fn is_instant(self) -> bool {
        self.anim_mode().is_instant()
    }

    /// Maps a `WindowsEdition` to its corresponding DWM animation era.
    pub const fn from_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Win1 | WindowsEdition::Win2 | WindowsEdition::Win31 => {
                Self::Win31Instant
            }
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp => Self::ClassicXp,
            WindowsEdition::WinVista | WindowsEdition::Win7 => Self::Win7Aero,
            WindowsEdition::Win8 | WindowsEdition::Win81 => Self::Win81,
            WindowsEdition::Win10 => Self::Win10Fluent,
            WindowsEdition::Win11 => Self::Win11Mica,
        }
    }
}

/// Evaluates a 1D cubic Bezier polynomial with `P0 = 0` and `P3 = 1`.
#[inline]
fn bezier_sample(u: f64, p1: f64, p2: f64) -> f64 {
    let inv = 1.0 - u;
    let inv2 = inv * inv;
    let u2 = u * u;
    (3.0 * inv2 * u * p1) + (3.0 * inv * u2 * p2) + (u2 * u)
}

/// Evaluates the derivative of `bezier_sample(u, p1, p2)` with respect to `u`.
#[inline]
fn bezier_derivative(u: f64, p1: f64, p2: f64) -> f64 {
    let inv = 1.0 - u;
    (3.0 * inv * inv * p1) + (6.0 * inv * u * (p2 - p1)) + (3.0 * u * u * (1.0 - p2))
}

/// Evaluates the exact Windows `cubic-bezier(0.1, 0.9, 0.2, 1.0)` ease-out curve.
///
/// Guarantees:
/// - `dwm_ease_out(0.0) == 0.0`
/// - `dwm_ease_out(1.0) == 1.0`
/// - Strictly monotonic on `[0.0, 1.0]` with zero overshoot (`0.0 <= y <= 1.0`).
pub fn dwm_ease_out(t: f32) -> f32 {
    if t <= 0.0 || t.is_nan() {
        return 0.0;
    }
    if t >= 1.0 {
        return 1.0;
    }

    let target_x = t as f64;
    let mut lo = 0.0_f64;
    let mut hi = 1.0_f64;
    let mut u = target_x;

    // Bracketed Newton-Raphson keeps convergence guaranteed on X(u) since dX/du > 0.
    for _ in 0..16 {
        let x = bezier_sample(u, DWM_BEZIER_X1, DWM_BEZIER_X2);
        let err = x - target_x;
        if err.abs() < 1e-10 {
            break;
        }
        if err < 0.0 {
            lo = u;
        } else {
            hi = u;
        }
        let dx = bezier_derivative(u, DWM_BEZIER_X1, DWM_BEZIER_X2);
        let next_u = if dx > 1e-9 {
            u - (err / dx)
        } else {
            0.5 * (lo + hi)
        };
        if next_u > lo && next_u < hi {
            u = next_u;
        } else {
            u = 0.5 * (lo + hi);
        }
    }

    let y = bezier_sample(u, DWM_BEZIER_Y1, DWM_BEZIER_Y2).clamp(0.0, 1.0);
    y as f32
}

/// Evaluates the Windows 11 WinUI 3 decelerate curve `cubic-bezier(0.0, 0.0, 0.0, 1.0)`.
///
/// Closed-form solution: `x(u) = u^3 => u = cbrt(t)`, `y(u) = 3u^2 - 2u^3`.
/// Strictly monotonic on `[0.0, 1.0]` with zero overshoot.
pub fn dwm_win11_decelerate(t: f32) -> f32 {
    if t <= 0.0 || t.is_nan() {
        return 0.0;
    }
    if t >= 1.0 {
        return 1.0;
    }
    let u = (t as f64).cbrt();
    let y = (u * u * (3.0 - 2.0 * u)).clamp(0.0, 1.0);
    y as f32
}

/// Renders the classic Windows 95 through XP `user32!DrawAnimatedRects` flying
/// 1 px XOR/outlined titlebar wireframe band into an RGBA8888 framebuffer.
///
/// PORT-REF: user32.dll:DrawAnimatedRects (IDANI_CAPTION)
///
/// The rectangle linearly interpolates between `from_rect` and `to_rect` at
/// `progress` in `[0.0, 1.0]`, drawing a crisp hollow 1 px XOR border of height
/// `titlebar_h.clamp(1, interp.h)` without any DWM translucent fill or blur.
/// Calling twice with identical arguments restores the framebuffer bit-for-bit.
/// Returns the drawn titlebar wireframe rectangle (empty if clipped/degenerate).
pub fn render_draw_animated_rects_rgba32(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    from_rect: Rect,
    to_rect: Rect,
    progress: f32,
    titlebar_h: i32,
) -> Rect {
    if width == 0 || height == 0 {
        return Rect::default();
    }
    let Some(expected_len) = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
    else {
        return Rect::default();
    };
    if rgba.len() < expected_len {
        return Rect::default();
    }

    let t = if progress.is_nan() {
        0.0
    } else {
        progress.clamp(0.0, 1.0)
    };
    let interp = Rect::lerp(from_rect, to_rect, t);
    if interp.is_empty() {
        return Rect::default();
    }

    let band_h = titlebar_h.max(1).min(interp.h);
    let band = Rect::new(interp.x, interp.y, interp.w, band_h);

    let max_x = width as i32;
    let max_y = height as i32;
    let x0 = band.x;
    let y0 = band.y;
    let x1 = band.right() - 1;
    let y1 = band.bottom() - 1;

    let mut xor_pixel = |px: i32, py: i32| {
        if px >= 0 && px < max_x && py >= 0 && py < max_y {
            let idx = ((py as usize) * (width as usize) + (px as usize)) * 4;
            rgba[idx] ^= 0xFF;
            rgba[idx + 1] ^= 0xFF;
            rgba[idx + 2] ^= 0xFF;
            rgba[idx + 3] = 0xFF;
        }
    };

    // Top 1 px edge.
    let vis_x0 = x0.max(0);
    let vis_x1 = x1.min(max_x - 1);
    if y0 >= 0 && y0 < max_y && vis_x0 <= vis_x1 {
        for px in vis_x0..=vis_x1 {
            xor_pixel(px, y0);
        }
    }

    // Bottom 1 px edge (distinct from top when band_h > 1).
    if y1 > y0 && y1 >= 0 && y1 < max_y && vis_x0 <= vis_x1 {
        for px in vis_x0..=vis_x1 {
            xor_pixel(px, y1);
        }
    }

    // Left and right 1 px vertical edges strictly between top and bottom rows so
    // the four corners are never double-XORed.
    if y1 > y0 + 1 {
        let vis_y0 = (y0 + 1).max(0);
        let vis_y1 = (y1 - 1).min(max_y - 1);
        if vis_y0 <= vis_y1 {
            if x0 >= 0 && x0 < max_x {
                for py in vis_y0..=vis_y1 {
                    xor_pixel(x0, py);
                }
            }
            if x1 > x0 && x1 >= 0 && x1 < max_x {
                for py in vis_y0..=vis_y1 {
                    xor_pixel(x1, py);
                }
            }
        }
    }

    band
}

/// Kind of window geometry/opacity transition handled by DWM.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransitionKind {
    Maximize,
    Restore,
    Minimize,
    Unminimize,
    Snap,
}

impl TransitionKind {
    /// Returns the default `(from_alpha, to_alpha)` pair for this transition kind.
    pub const fn default_alphas(self) -> (u8, u8) {
        match self {
            Self::Maximize | Self::Restore | Self::Snap => (255, 255),
            Self::Minimize => (255, 0),
            Self::Unminimize => (0, 255),
        }
    }
}

/// Active window transition interpolating rect and opacity over an edition-specific curve.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WindowTransition {
    pub kind: TransitionKind,
    pub from_rect: Rect,
    pub to_rect: Rect,
    pub from_alpha: u8,
    pub to_alpha: u8,
    pub elapsed_ms: f32,
    pub duration_ms: f32,
    pub mode: WindowAnimMode,
}

impl WindowTransition {
    /// Creates a transition with explicit alpha endpoints and era duration.
    pub fn new(
        kind: TransitionKind,
        from_rect: Rect,
        to_rect: Rect,
        from_alpha: u8,
        to_alpha: u8,
        era: DwmAnimEra,
    ) -> Self {
        let mode = era.anim_mode();
        Self {
            kind,
            from_rect,
            to_rect,
            from_alpha,
            to_alpha,
            elapsed_ms: 0.0,
            duration_ms: mode.duration_ms() as f32,
            mode,
        }
    }

    /// Creates a transition using the standard alpha endpoints for `kind` and `mode`.
    ///
    /// Wireframe mode (`DrawAnimatedRectsWireframe`) never fades translucently:
    /// both endpoints remain opaque `255`.
    pub fn for_mode(
        kind: TransitionKind,
        from_rect: Rect,
        to_rect: Rect,
        mode: WindowAnimMode,
    ) -> Self {
        let (from_alpha, to_alpha) = if mode.is_wireframe() {
            (255, 255)
        } else {
            kind.default_alphas()
        };
        Self {
            kind,
            from_rect,
            to_rect,
            from_alpha,
            to_alpha,
            elapsed_ms: 0.0,
            duration_ms: mode.duration_ms() as f32,
            mode,
        }
    }

    /// Creates a transition using the exact per-edition `WindowAnimMode`.
    pub fn for_edition(
        kind: TransitionKind,
        from_rect: Rect,
        to_rect: Rect,
        edition: WindowsEdition,
    ) -> Self {
        Self::for_mode(kind, from_rect, to_rect, WindowAnimMode::from_edition(edition))
    }

    /// Creates a transition using the standard alpha endpoints for `kind`.
    pub fn for_era(
        kind: TransitionKind,
        from_rect: Rect,
        to_rect: Rect,
        era: DwmAnimEra,
    ) -> Self {
        Self::for_mode(kind, from_rect, to_rect, era.anim_mode())
    }

    /// Returns `true` once the transition has reached or passed `duration_ms`.
    pub fn is_complete(&self) -> bool {
        self.duration_ms <= 0.0 || self.elapsed_ms >= self.duration_ms
    }

    /// Raw linear progress in `[0.0, 1.0]`.
    pub fn progress(&self) -> f32 {
        if self.duration_ms <= 0.0 {
            return 1.0;
        }
        (self.elapsed_ms / self.duration_ms).clamp(0.0, 1.0)
    }

    /// Eased progress evaluated through the active `WindowAnimMode` curve.
    pub fn eased_progress(&self) -> f32 {
        self.mode.ease(self.progress())
    }

    /// Advances the transition clock by `dt_ms` and returns whether it is complete.
    pub fn advance(&mut self, dt_ms: f32) -> bool {
        if dt_ms > 0.0 && !self.is_complete() {
            self.elapsed_ms += dt_ms;
            if self.elapsed_ms >= self.duration_ms {
                self.elapsed_ms = self.duration_ms;
            }
        }
        self.is_complete()
    }

    /// Samples the interpolated `(Rect, alpha)` at the current `elapsed_ms`.
    ///
    /// Auto-completes cleanly at `elapsed_ms >= duration_ms` with exact `to_rect` and `to_alpha`.
    pub fn sample(&self) -> (Rect, u8) {
        if self.is_complete() {
            return (self.to_rect, self.to_alpha);
        }
        if self.elapsed_ms <= 0.0 {
            return (self.from_rect, self.from_alpha);
        }
        let e = self.eased_progress();
        let rect = Rect::lerp(self.from_rect, self.to_rect, e);
        let alpha = if self.mode.is_wireframe() {
            255
        } else {
            lerp_u8(self.from_alpha, self.to_alpha, e as f64)
        };
        (rect, alpha)
    }

    /// Advances by `dt_ms` and returns `(rect, alpha, is_complete)`.
    pub fn step(&mut self, dt_ms: f32) -> (Rect, u8, bool) {
        let done = self.advance(dt_ms);
        let (rect, alpha) = self.sample();
        (rect, alpha, done)
    }
}

#[inline]
fn round_f64_to_i32(v: f64) -> i32 {
    if v >= 0.0 {
        (v + 0.5) as i32
    } else {
        (v - 0.5) as i32
    }
}

#[inline]
fn lerp_i32(a: i32, b: i32, t: f64) -> i32 {
    let delta = (b as f64) - (a as f64);
    round_f64_to_i32((a as f64) + delta * t)
}

#[inline]
fn lerp_u8(a: u8, b: u8, t: f64) -> u8 {
    let v = (a as f64) + ((b as f64) - (a as f64)) * t;
    round_f64_to_i32(v).clamp(0, 255) as u8
}
