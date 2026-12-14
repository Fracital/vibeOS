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

/// Era-specific DWM transition timing profiles.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DwmAnimEra {
    /// Windows 95 through Windows XP: instant 0 ms transitions.
    ClassicXp,
    /// Windows Vista / Windows 7 Aero DWM: 200 ms.
    Win7Aero,
    /// Windows 8.1 DWM: 180 ms.
    Win81,
    /// Windows 10 Fluent DWM: 180 ms.
    Win10Fluent,
    /// Windows 11 Mica DWM: 167 ms (10 frames at 60 Hz).
    Win11Mica,
}

impl DwmAnimEra {
    /// Returns the exact transition duration in milliseconds for this Windows era.
    pub const fn duration_ms(self) -> u32 {
        match self {
            Self::ClassicXp => 0,
            Self::Win7Aero => 200,
            Self::Win81 => 180,
            Self::Win10Fluent => 180,
            Self::Win11Mica => 167,
        }
    }

    /// Returns `true` when transitions snap immediately with zero animation frames.
    pub const fn is_instant(self) -> bool {
        self.duration_ms() == 0
    }

    /// Maps a `WindowsEdition` to its corresponding DWM animation era.
    pub const fn from_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp => Self::ClassicXp,
            WindowsEdition::WinVista | WindowsEdition::Win7 => Self::Win7Aero,
            WindowsEdition::Win81 => Self::Win81,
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

/// Active DWM window transition interpolating rect and opacity over an era duration.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WindowTransition {
    pub kind: TransitionKind,
    pub from_rect: Rect,
    pub to_rect: Rect,
    pub from_alpha: u8,
    pub to_alpha: u8,
    pub elapsed_ms: f32,
    pub duration_ms: f32,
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
        Self {
            kind,
            from_rect,
            to_rect,
            from_alpha,
            to_alpha,
            elapsed_ms: 0.0,
            duration_ms: era.duration_ms() as f32,
        }
    }

    /// Creates a transition using the standard alpha endpoints for `kind`.
    pub fn for_era(
        kind: TransitionKind,
        from_rect: Rect,
        to_rect: Rect,
        era: DwmAnimEra,
    ) -> Self {
        let (from_alpha, to_alpha) = kind.default_alphas();
        Self::new(kind, from_rect, to_rect, from_alpha, to_alpha, era)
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

    /// Eased progress evaluated through `dwm_ease_out`.
    pub fn eased_progress(&self) -> f32 {
        dwm_ease_out(self.progress())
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
        let alpha = lerp_u8(self.from_alpha, self.to_alpha, e as f64);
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
