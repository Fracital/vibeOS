#![forbid(unsafe_code)]

//! Per-Edition Titlebar Button Hover/Press Transition Curves,
//! Maximized Titlebar Tear-Off Restore Drag & Exact Windows Scrollbar
//! Auto-Visibility/Chrome Engine.
//!
//! Subsystems:
//! 1. `CaptionButtonAnimator`: continuous `hover_t` / `press_t` transitions per
//!    caption button (`Minimize`, `Maximize`, `Close`) with authentic Windows
//!    edition timing curves (Classic 0ms step, XP Luna 80ms hover fade, Vista/7
//!    Aero 180ms in / 220ms out `uDWM` `CButton` cyan/crimson halo crossfade,
//!    Win 10/11 Fluent 150ms ease-out background and icon crossfade).
//! 2. `MaximizedTearOffDrag`: exact Windows 7/8/10/11 Aero Snap tear-off state
//!    machine (4px drag threshold before un-maximizing, proportional horizontal
//!    anchor preservation, top-edge `y <= 1` re-snap to maximized).
//! 3. `WinScrollbarState`, `ScrollbarLayout`, `compute_scrollbar_visibility`,
//!    and `render_scrollbar_rgba32`: exact `WS_VSCROLL`/`WS_HSCROLL` mutual
//!    overflow auto-visibility, `SIF_DISABLENOSCROLL` disabled-track mode,
//!    per-edition RGBA32 chrome rendering (Classic 16px dither + raised bevel,
//!    XP Luna 17px glossy blue + 3 grippers, Vista/7 Aero 17px beveled + blue
//!    hover, Win 10 17px flat, Win 11 6px->12px auto-expanding thin pill with
//!    hover-only arrows), and interactive hit-testing + proportional drag.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

// ============================================================================
// Shared Core Types
// ============================================================================

/// Windows editions supported by the chrome transition and scrollbar engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    WinVista,
    Win7,
    Win8,
    Win10,
    Win11,
}

impl WindowsEdition {
    pub const ALL: [WindowsEdition; 12] = [
        WindowsEdition::Win31,
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2000,
        WindowsEdition::WinXp,
        WindowsEdition::WinVista,
        WindowsEdition::Win7,
        WindowsEdition::Win8,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    pub const fn is_classic(self) -> bool {
        matches!(
            self,
            WindowsEdition::Win31
                | WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
        )
    }

    pub const fn is_aero(self) -> bool {
        matches!(self, WindowsEdition::WinVista | WindowsEdition::Win7)
    }

    pub const fn is_fluent(self) -> bool {
        matches!(self, WindowsEdition::Win10 | WindowsEdition::Win11)
    }

    pub const fn supports_aero_snap_tear_off(self) -> bool {
        matches!(
            self,
            WindowsEdition::Win7
                | WindowsEdition::Win8
                | WindowsEdition::Win10
                | WindowsEdition::Win11
        )
    }
}

/// Straight-alpha RGBA8888 color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const TRANSPARENT: Self = Self::new(0, 0, 0, 0);
    pub const BLACK: Self = Self::rgb(0, 0, 0);
    pub const WHITE: Self = Self::rgb(255, 255, 255);

    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn to_bytes(self) -> [u8; 4] {
        [self.r, self.g, self.b, self.a]
    }

    pub const fn with_alpha(self, a: u8) -> Self {
        Self {
            r: self.r,
            g: self.g,
            b: self.b,
            a,
        }
    }

    /// Linearly interpolate between `self` and `other` by `t` in `0.0..=1.0`.
    pub fn lerp(self, other: Self, t: f32) -> Self {
        let t = clamp01(t);
        let inv = 1.0 - t;
        Self {
            r: round_u8(self.r as f32 * inv + other.r as f32 * t),
            g: round_u8(self.g as f32 * inv + other.g as f32 * t),
            b: round_u8(self.b as f32 * inv + other.b as f32 * t),
            a: round_u8(self.a as f32 * inv + other.a as f32 * t),
        }
    }

    /// Porter-Duff source-over alpha blend of `src` over `dst`.
    pub fn blend_over(dst: Self, src: Self) -> Self {
        if src.a == 255 {
            return src;
        }
        if src.a == 0 {
            return dst;
        }
        let sa = src.a as u32;
        let inv = 255 - sa;
        let r = (src.r as u32 * sa + dst.r as u32 * inv + 127) / 255;
        let g = (src.g as u32 * sa + dst.g as u32 * inv + 127) / 255;
        let b = (src.b as u32 * sa + dst.b as u32 * inv + 127) / 255;
        let a = sa + (dst.a as u32 * inv + 127) / 255;
        Self {
            r: r.min(255) as u8,
            g: g.min(255) as u8,
            b: b.min(255) as u8,
            a: a.min(255) as u8,
        }
    }
}

/// Integer pixel rectangle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct RectI32 {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl RectI32 {
    pub const EMPTY: Self = Self {
        x: 0,
        y: 0,
        w: 0,
        h: 0,
    };

    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        !self.is_empty()
            && px >= self.x
            && px < self.x + self.w
            && py >= self.y
            && py < self.y + self.h
    }
}

#[inline]
fn clamp01(v: f32) -> f32 {
    if v < 0.0 {
        0.0
    } else if v > 1.0 {
        1.0
    } else {
        v
    }
}

#[inline]
fn round_u8(v: f32) -> u8 {
    if v <= 0.0 {
        0
    } else if v >= 255.0 {
        255
    } else {
        (v + 0.5) as u8
    }
}

#[inline]
fn round_i32(v: f32) -> i32 {
    if v >= 0.0 {
        (v + 0.5) as i32
    } else {
        (v - 0.5) as i32
    }
}

// ============================================================================
// 1. Per-Edition Titlebar Button Transition Animator
// ============================================================================

/// Standard titlebar caption buttons.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CaptionButton {
    Minimize = 0,
    Maximize = 1,
    Close = 2,
}

impl CaptionButton {
    pub const ALL: [CaptionButton; 3] = [
        CaptionButton::Minimize,
        CaptionButton::Maximize,
        CaptionButton::Close,
    ];

    pub const fn index(self) -> usize {
        self as usize
    }
}

/// Easing curve used to map normalized transition progress `t` in `0.0..=1.0`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TransitionCurve {
    /// Instant step (Classic Windows: no fade).
    Step,
    /// Linear interpolation.
    Linear,
    /// Quadratic ease-out (`1 - (1 - t)^2`, Win XP Luna hover highlight).
    QuadEaseOut,
    /// Cubic ease-out (`1 - (1 - t)^3`, Aero `uDWM` `CButton` and Fluent).
    CubicEaseOut,
}

impl TransitionCurve {
    pub fn evaluate(self, t: f32) -> f32 {
        let t = clamp01(t);
        match self {
            TransitionCurve::Step => {
                if t >= 1.0 {
                    1.0
                } else {
                    0.0
                }
            }
            TransitionCurve::Linear => t,
            TransitionCurve::QuadEaseOut => {
                let inv = 1.0 - t;
                1.0 - inv * inv
            }
            TransitionCurve::CubicEaseOut => {
                let inv = 1.0 - t;
                1.0 - inv * inv * inv
            }
        }
    }
}

/// Per-edition timing specification for caption button hover and press transitions.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CaptionTransitionSpec {
    pub hover_in_ms: f32,
    pub hover_out_ms: f32,
    pub press_in_ms: f32,
    pub press_out_ms: f32,
    pub curve: TransitionCurve,
}

impl CaptionTransitionSpec {
    /// Exact Windows edition caption button animation timings.
    pub const fn for_edition(edition: WindowsEdition) -> Self {
        match edition {
            // Classic Windows never fades caption buttons.
            WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => Self {
                hover_in_ms: 0.0,
                hover_out_ms: 0.0,
                press_in_ms: 0.0,
                press_out_ms: 0.0,
                curve: TransitionCurve::Step,
            },
            // Win XP Luna: 80 ms smooth hover highlight fade, instant press.
            WindowsEdition::WinXp => Self {
                hover_in_ms: 80.0,
                hover_out_ms: 80.0,
                press_in_ms: 0.0,
                press_out_ms: 0.0,
                curve: TransitionCurve::QuadEaseOut,
            },
            // Win Vista / Win 7 Aero uDWM CButton: 180 ms hover-in, 220 ms fade-out.
            WindowsEdition::WinVista | WindowsEdition::Win7 => Self {
                hover_in_ms: 180.0,
                hover_out_ms: 220.0,
                press_in_ms: 60.0,
                press_out_ms: 120.0,
                curve: TransitionCurve::CubicEaseOut,
            },
            // Win 8 Aero Lite / Metro: brisk 120 ms hover-in, 150 ms fade-out.
            WindowsEdition::Win8 => Self {
                hover_in_ms: 120.0,
                hover_out_ms: 150.0,
                press_in_ms: 40.0,
                press_out_ms: 80.0,
                curve: TransitionCurve::CubicEaseOut,
            },
            // Win 10 / Win 11 Fluent: 150 ms ease-out background & icon crossfade.
            WindowsEdition::Win10 | WindowsEdition::Win11 => Self {
                hover_in_ms: 150.0,
                hover_out_ms: 150.0,
                press_in_ms: 50.0,
                press_out_ms: 100.0,
                curve: TransitionCurve::CubicEaseOut,
            },
        }
    }
}

/// Continuous normalized animation state for a single caption button.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct CaptionButtonTrack {
    pub hover_t: f32,
    pub press_t: f32,
}

/// Resolved RGBA colors and glow intensity for a caption button on the current frame.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CaptionButtonColors {
    pub bg_rgba: Rgba,
    pub fg_rgba: Rgba,
    pub glow_rgba: Rgba,
    pub glow_alpha: f32,
}

/// Tracks continuous `hover_t` and `press_t` (`0.0..=1.0`) for Minimize, Maximize,
/// and Close buttons with exact per-edition Windows timing curves.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CaptionButtonAnimator {
    edition: WindowsEdition,
    tracks: [CaptionButtonTrack; 3],
    dark_mode: bool,
}

impl CaptionButtonAnimator {
    pub const fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            tracks: [CaptionButtonTrack {
                hover_t: 0.0,
                press_t: 0.0,
            }; 3],
            dark_mode: false,
        }
    }

    pub const fn with_dark_mode(edition: WindowsEdition, dark_mode: bool) -> Self {
        Self {
            edition,
            tracks: [CaptionButtonTrack {
                hover_t: 0.0,
                press_t: 0.0,
            }; 3],
            dark_mode,
        }
    }

    pub const fn edition(&self) -> WindowsEdition {
        self.edition
    }

    pub fn set_edition(&mut self, edition: WindowsEdition) {
        self.edition = edition;
    }

    pub fn set_dark_mode(&mut self, dark_mode: bool) {
        self.dark_mode = dark_mode;
    }

    pub const fn track(&self, btn: CaptionButton) -> CaptionButtonTrack {
        self.tracks[btn.index()]
    }

    pub fn reset(&mut self) {
        for tr in &mut self.tracks {
            tr.hover_t = 0.0;
            tr.press_t = 0.0;
        }
    }

    /// Advance all three button animation channels by `dt_ms` milliseconds.
    ///
    /// Returns `true` if any button is still animating or changed state on this
    /// tick (telling the frame loop to schedule another repaint), and `false`
    /// once all buttons have settled at their target states.
    pub fn tick(
        &mut self,
        dt_ms: f32,
        hovered_btn: Option<CaptionButton>,
        pressed_btn: Option<CaptionButton>,
    ) -> bool {
        let spec = CaptionTransitionSpec::for_edition(self.edition);
        let dt = if dt_ms.is_finite() && dt_ms > 0.0 {
            dt_ms
        } else {
            0.0
        };

        let mut any_changed = false;
        let mut any_in_flight = false;

        for btn in CaptionButton::ALL {
            let idx = btn.index();
            let tr = &mut self.tracks[idx];

            let hover_target = if hovered_btn == Some(btn) { 1.0 } else { 0.0 };
            let press_target = if pressed_btn == Some(btn) { 1.0 } else { 0.0 };

            let hover_dur = if hover_target > tr.hover_t {
                spec.hover_in_ms
            } else {
                spec.hover_out_ms
            };
            let press_dur = if press_target > tr.press_t {
                spec.press_in_ms
            } else {
                spec.press_out_ms
            };

            let (next_hover, h_changed, h_active) =
                step_channel(tr.hover_t, hover_target, dt, hover_dur);
            let (next_press, p_changed, p_active) =
                step_channel(tr.press_t, press_target, dt, press_dur);

            tr.hover_t = next_hover;
            tr.press_t = next_press;

            if h_changed || p_changed {
                any_changed = true;
            }
            if h_active || p_active {
                any_in_flight = true;
            }
        }

        any_changed || any_in_flight
    }

    /// Compute blended background, foreground, and glow colors for `btn` under
    /// the given `edition` and window `active` state.
    pub fn blended_button_colors(
        &self,
        edition: WindowsEdition,
        btn: CaptionButton,
        active: bool,
    ) -> CaptionButtonColors {
        let spec = CaptionTransitionSpec::for_edition(edition);
        let tr = self.tracks[btn.index()];
        let h = spec.curve.evaluate(tr.hover_t);
        let p = spec.curve.evaluate(tr.press_t);

        match edition {
            WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => {
                // Classic Windows: static 3D face button, no hover highlight,
                // instant sunken bevel on press.
                let face = if matches!(edition, WindowsEdition::Win2000 | WindowsEdition::WinMe) {
                    Rgba::rgb(212, 208, 200)
                } else {
                    Rgba::rgb(192, 192, 192)
                };
                let fg = if active {
                    Rgba::BLACK
                } else {
                    Rgba::rgb(64, 64, 64)
                };
                CaptionButtonColors {
                    bg_rgba: face,
                    fg_rgba: fg,
                    glow_rgba: Rgba::TRANSPARENT,
                    glow_alpha: 0.0,
                }
            }
            WindowsEdition::WinXp => {
                // Luna blue glossy caption buttons (Close is terracotta red).
                let (base_bg, hover_bg, press_bg, glow_col) = match btn {
                    CaptionButton::Close => (
                        if active {
                            Rgba::rgb(223, 78, 42)
                        } else {
                            Rgba::rgb(206, 122, 102)
                        },
                        Rgba::rgb(250, 110, 74),
                        Rgba::rgb(180, 52, 22),
                        Rgba::rgb(255, 160, 128),
                    ),
                    CaptionButton::Minimize | CaptionButton::Maximize => (
                        if active {
                            Rgba::rgb(59, 119, 236)
                        } else {
                            Rgba::rgb(123, 158, 214)
                        },
                        Rgba::rgb(108, 160, 255),
                        Rgba::rgb(33, 83, 184),
                        Rgba::rgb(160, 205, 255),
                    ),
                };
                let bg = base_bg.lerp(hover_bg, h).lerp(press_bg, p);
                let fg = if active {
                    Rgba::WHITE
                } else {
                    Rgba::rgb(235, 240, 250)
                };
                CaptionButtonColors {
                    bg_rgba: bg,
                    fg_rgba: fg,
                    glow_rgba: glow_col,
                    glow_alpha: h * (1.0 - p * 0.6) * 0.35,
                }
            }
            WindowsEdition::WinVista | WindowsEdition::Win7 => {
                // Aero uDWM CButton: cyan halo Part 16 on Min/Max, crimson halo Part 11 on Close.
                let (base_bg, hover_bg, press_bg, halo_col, max_glow) = match btn {
                    CaptionButton::Close => (
                        if active {
                            Rgba::new(202, 74, 62, 184)
                        } else {
                            Rgba::new(180, 110, 105, 92)
                        },
                        Rgba::new(241, 78, 50, 236),
                        Rgba::new(176, 36, 22, 245),
                        Rgba::rgb(255, 84, 56), // Part 11 crimson halo
                        0.95,
                    ),
                    CaptionButton::Minimize | CaptionButton::Maximize => (
                        if active {
                            Rgba::new(210, 228, 248, 56)
                        } else {
                            Rgba::new(210, 228, 248, 28)
                        },
                        Rgba::new(78, 198, 255, 168),
                        Rgba::new(42, 138, 204, 204),
                        Rgba::rgb(78, 208, 255), // Part 16 cyan halo
                        0.90,
                    ),
                };
                let bg = base_bg.lerp(hover_bg, h).lerp(press_bg, p);
                let fg = if active {
                    Rgba::WHITE
                } else {
                    Rgba::rgb(216, 228, 240)
                };
                CaptionButtonColors {
                    bg_rgba: bg,
                    fg_rgba: fg,
                    glow_rgba: halo_col,
                    glow_alpha: clamp01(h * max_glow * (1.0 - p * 0.35)),
                }
            }
            WindowsEdition::Win8 => {
                let (base_bg, hover_bg, press_bg, base_fg, hover_fg) = match btn {
                    CaptionButton::Close => (
                        if active {
                            Rgba::rgb(199, 80, 80)
                        } else {
                            Rgba::rgb(188, 188, 188)
                        },
                        Rgba::rgb(224, 67, 67),
                        Rgba::rgb(153, 61, 61),
                        Rgba::WHITE,
                        Rgba::WHITE,
                    ),
                    CaptionButton::Minimize | CaptionButton::Maximize => (
                        Rgba::TRANSPARENT,
                        Rgba::rgb(54, 101, 179),
                        Rgba::rgb(36, 72, 133),
                        if active {
                            Rgba::BLACK
                        } else {
                            Rgba::rgb(120, 120, 120)
                        },
                        Rgba::WHITE,
                    ),
                };
                let bg = base_bg.lerp(hover_bg, h).lerp(press_bg, p);
                let fg = base_fg.lerp(hover_fg, h.max(p));
                CaptionButtonColors {
                    bg_rgba: bg,
                    fg_rgba: fg,
                    glow_rgba: Rgba::TRANSPARENT,
                    glow_alpha: 0.0,
                }
            }
            WindowsEdition::Win10 | WindowsEdition::Win11 => {
                // Fluent caption buttons: 150ms ease-out bg + fg crossfade.
                let base_fg = if self.dark_mode {
                    if active {
                        Rgba::WHITE
                    } else {
                        Rgba::rgb(153, 153, 153)
                    }
                } else if active {
                    Rgba::BLACK
                } else {
                    Rgba::rgb(153, 153, 153)
                };

                match btn {
                    CaptionButton::Close => {
                        let hover_bg = Rgba::rgb(232, 17, 35); // #E81123
                        let press_bg = Rgba::rgb(241, 112, 122); // #F1707A
                        let bg = Rgba::TRANSPARENT.lerp(hover_bg, h).lerp(press_bg, p);
                        let fg = base_fg.lerp(Rgba::WHITE, h.max(p));
                        CaptionButtonColors {
                            bg_rgba: bg,
                            fg_rgba: fg,
                            glow_rgba: Rgba::TRANSPARENT,
                            glow_alpha: 0.0,
                        }
                    }
                    CaptionButton::Minimize | CaptionButton::Maximize => {
                        let (hover_bg, press_bg) = if self.dark_mode {
                            (Rgba::new(255, 255, 255, 26), Rgba::new(255, 255, 255, 51))
                        } else {
                            (Rgba::rgb(229, 229, 229), Rgba::rgb(202, 202, 202)) // #E5E5E5 / #CACACA
                        };
                        let bg = Rgba::TRANSPARENT.lerp(hover_bg, h).lerp(press_bg, p);
                        CaptionButtonColors {
                            bg_rgba: bg,
                            fg_rgba: base_fg,
                            glow_rgba: Rgba::TRANSPARENT,
                            glow_alpha: 0.0,
                        }
                    }
                }
            }
        }
    }
}

fn step_channel(current: f32, target: f32, dt_ms: f32, duration_ms: f32) -> (f32, bool, bool) {
    let diff = target - current;
    if diff.abs() <= 1e-5 {
        return (target, false, false);
    }
    if duration_ms <= 0.0 {
        return (target, true, false);
    }
    if dt_ms <= 0.0 {
        return (current, false, true);
    }
    let step = dt_ms / duration_ms;
    let next = if diff > 0.0 {
        (current + step).min(target)
    } else {
        (current - step).max(target)
    };
    let still_active = (target - next).abs() > 1e-5;
    (next, (next - current).abs() > 1e-6, still_active)
}

// ============================================================================
// 2. Maximized Titlebar Tear-Off Restore Drag State Machine
// ============================================================================

/// Minimum pointer movement in pixels before a maximized titlebar drag tears off.
pub const TEAR_OFF_THRESHOLD_PX: i32 = 4;

/// Top-edge Y offset (relative to work area top) that triggers re-snap to maximized.
pub const RESNAP_TOP_EDGE_Y: i32 = 1;

/// Minimum restored window dimensions during tear-off.
const MIN_RESTORE_W: i32 = 160;
const MIN_RESTORE_H: i32 = 100;

/// Internal phase of `MaximizedTearOffDrag`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TearOffPhase {
    Idle,
    Armed,
    DraggingRestored,
}

/// Outcome returned by `MaximizedTearOffDrag` pointer handlers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TearOffOutcome {
    /// No transition occurred (idle, or still below the 4px tear-off threshold).
    NoChange,
    /// Threshold crossed: window un-maximized and placed under the cursor with
    /// proportional horizontal anchoring so the drag continues smoothly.
    RestoredAndDragging {
        new_bounds: RectI32,
        drag_offset: (i32, i32),
    },
    /// Ongoing drag of the restored window.
    Dragging { new_bounds: RectI32 },
    /// Ongoing drag has reached the top edge (`y <= work_area.y + 1`); show Aero
    /// maximize snap preview and re-maximize if released here.
    ResnapPreview {
        snap_bounds: RectI32,
        current_bounds: RectI32,
    },
    /// Released at the top edge: window re-snapped back to maximized bounds.
    ResnappedMaximized { max_bounds: RectI32 },
    /// Released away from the top edge: window remains restored at `final_bounds`.
    CompletedRestored { final_bounds: RectI32 },
    /// Released before crossing the 4px threshold: single click stays maximized.
    CancelledRemainedMaximized,
}

/// Windows 7/8/10/11 Aero Snap maximized-titlebar tear-off state machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MaximizedTearOffDrag {
    phase: TearOffPhase,
    start_x: i32,
    start_y: i32,
    max_bounds: RectI32,
    restore_bounds: RectI32,
    work_area: RectI32,
    current_bounds: RectI32,
    drag_offset_x: i32,
    drag_offset_y: i32,
}

impl Default for MaximizedTearOffDrag {
    fn default() -> Self {
        Self::new()
    }
}

impl MaximizedTearOffDrag {
    pub const fn new() -> Self {
        Self {
            phase: TearOffPhase::Idle,
            start_x: 0,
            start_y: 0,
            max_bounds: RectI32::EMPTY,
            restore_bounds: RectI32::EMPTY,
            work_area: RectI32::EMPTY,
            current_bounds: RectI32::EMPTY,
            drag_offset_x: 0,
            drag_offset_y: 0,
        }
    }

    pub const fn phase(&self) -> TearOffPhase {
        self.phase
    }

    pub const fn is_active(&self) -> bool {
        !matches!(self.phase, TearOffPhase::Idle)
    }

    /// Arm a potential tear-off on `mousedown` on a maximized window's titlebar.
    /// Does NOT un-maximize immediately so a single click does not jump.
    pub fn on_mouse_down(
        &mut self,
        start_x: i32,
        start_y: i32,
        max_bounds: RectI32,
        restore_bounds: RectI32,
        work_area: RectI32,
    ) {
        self.phase = TearOffPhase::Armed;
        self.start_x = start_x;
        self.start_y = start_y;
        self.max_bounds = max_bounds;
        self.restore_bounds = restore_bounds;
        self.work_area = if work_area.is_empty() {
            max_bounds
        } else {
            work_area
        };
        self.current_bounds = max_bounds;
        self.drag_offset_x = 0;
        self.drag_offset_y = 0;
    }

    /// Handle pointer movement while the titlebar mouse button is held.
    pub fn on_mouse_move(&mut self, cur_x: i32, cur_y: i32) -> TearOffOutcome {
        match self.phase {
            TearOffPhase::Idle => TearOffOutcome::NoChange,
            TearOffPhase::Armed => {
                let dx = (cur_x - self.start_x).abs();
                let dy = (cur_y - self.start_y).abs();
                if dx < TEAR_OFF_THRESHOLD_PX && dy < TEAR_OFF_THRESHOLD_PX {
                    return TearOffOutcome::NoChange;
                }

                let max_w = self.max_bounds.w.max(1) as f32;
                let frac_x = (((self.start_x - self.max_bounds.x) as f32) / max_w).clamp(0.05, 0.95);

                let restore_w = self.restore_bounds.w.max(MIN_RESTORE_W);
                let restore_h = self.restore_bounds.h.max(MIN_RESTORE_H);

                let raw_x = cur_x - round_i32(frac_x * restore_w as f32);
                let min_x = self.work_area.x;
                let max_x = (self.work_area.x + self.work_area.w - restore_w).max(min_x);
                let new_x = raw_x.clamp(min_x, max_x);

                let grab_y = (self.start_y - self.max_bounds.y).clamp(4, 24);
                let new_y = (cur_y - grab_y).max(self.work_area.y);

                let new_bounds = RectI32::new(new_x, new_y, restore_w, restore_h);
                let drag_offset_x = cur_x - new_x;
                let drag_offset_y = cur_y - new_y;

                self.phase = TearOffPhase::DraggingRestored;
                self.current_bounds = new_bounds;
                self.drag_offset_x = drag_offset_x;
                self.drag_offset_y = drag_offset_y;

                TearOffOutcome::RestoredAndDragging {
                    new_bounds,
                    drag_offset: (drag_offset_x, drag_offset_y),
                }
            }
            TearOffPhase::DraggingRestored => {
                let new_x = cur_x - self.drag_offset_x;
                let new_y = (cur_y - self.drag_offset_y).max(self.work_area.y);
                let new_bounds = RectI32::new(
                    new_x,
                    new_y,
                    self.current_bounds.w,
                    self.current_bounds.h,
                );
                self.current_bounds = new_bounds;

                if cur_y <= self.work_area.y + RESNAP_TOP_EDGE_Y {
                    TearOffOutcome::ResnapPreview {
                        snap_bounds: self.max_bounds,
                        current_bounds: new_bounds,
                    }
                } else {
                    TearOffOutcome::Dragging { new_bounds }
                }
            }
        }
    }

    /// Handle pointer release.
    pub fn on_mouse_up(&mut self, cur_x: i32, cur_y: i32) -> TearOffOutcome {
        let outcome = match self.phase {
            TearOffPhase::Idle => TearOffOutcome::NoChange,
            TearOffPhase::Armed => TearOffOutcome::CancelledRemainedMaximized,
            TearOffPhase::DraggingRestored => {
                let final_x = cur_x - self.drag_offset_x;
                let final_y = (cur_y - self.drag_offset_y).max(self.work_area.y);
                let final_bounds = RectI32::new(
                    final_x,
                    final_y,
                    self.current_bounds.w,
                    self.current_bounds.h,
                );
                if cur_y <= self.work_area.y + RESNAP_TOP_EDGE_Y {
                    TearOffOutcome::ResnappedMaximized {
                        max_bounds: self.max_bounds,
                    }
                } else {
                    TearOffOutcome::CompletedRestored { final_bounds }
                }
            }
        };
        self.phase = TearOffPhase::Idle;
        outcome
    }

    /// Abort the drag (for example on Escape key or window capture loss).
    pub fn cancel(&mut self) {
        self.phase = TearOffPhase::Idle;
    }
}

// ============================================================================
// 3. Exact Windows Scrollbar Auto-Visibility & Era Chrome Engine
// ============================================================================

/// Scrollbar axis orientation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScrollbarOrientation {
    Vertical,
    Horizontal,
}

/// Windows scrollbar visibility policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScrollbarPolicy {
    /// Explorer, Task Manager, Regedit, ListView, TreeView, Control Panel:
    /// only shown when content overflows the viewport (with mutual-overflow check).
    AutoHide,
    /// Notepad (`ES_AUTOVSCROLL` / `SIF_DISABLENOSCROLL`): track and disabled
    /// arrow buttons are always drawn, but the thumb is omitted when `content <= viewport`.
    DisableNoScroll,
    /// Always visible regardless of overflow.
    AlwaysShow,
    /// Never displayed.
    Never,
}

/// Interactive hit-test regions of a Windows scrollbar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScrollbarHit {
    ArrowDec,
    PageDec,
    Thumb,
    PageInc,
    ArrowInc,
}

/// Per-edition scrollbar geometry constants.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScrollbarMetrics {
    /// Full (expanded) bar thickness in pixels.
    pub thickness: i32,
    /// Idle bar thickness in pixels (`6px` for Win 11 thin pill, equal to `thickness` otherwise).
    pub idle_thickness: i32,
    /// Arrow button length along the scroll axis.
    pub arrow_len: i32,
    /// Minimum thumb length along the scroll axis.
    pub min_thumb: i32,
    /// True on Win 11 where arrow buttons only appear when hovered/expanded.
    pub hover_only_arrows: bool,
}

impl ScrollbarMetrics {
    pub const fn for_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => Self {
                thickness: 16,
                idle_thickness: 16,
                arrow_len: 16,
                min_thumb: 16,
                hover_only_arrows: false,
            },
            WindowsEdition::WinXp
            | WindowsEdition::WinVista
            | WindowsEdition::Win7
            | WindowsEdition::Win8
            | WindowsEdition::Win10 => Self {
                thickness: 17,
                idle_thickness: 17,
                arrow_len: 17,
                min_thumb: 17,
                hover_only_arrows: false,
            },
            WindowsEdition::Win11 => Self {
                thickness: 12,
                idle_thickness: 6,
                arrow_len: 12,
                min_thumb: 24,
                hover_only_arrows: true,
            },
        }
    }
}

/// Result of `compute_scrollbar_visibility`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScrollbarVisibility {
    pub show_v: bool,
    pub show_h: bool,
    pub v_enabled: bool,
    pub h_enabled: bool,
    pub v_show_thumb: bool,
    pub h_show_thumb: bool,
    pub show_corner: bool,
    pub effective_viewport_w: i32,
    pub effective_viewport_h: i32,
    pub v_max_scroll: i32,
    pub h_max_scroll: i32,
}

/// Exact Windows `WS_VSCROLL` / `WS_HSCROLL` mutual-overflow visibility solver.
///
/// When one scrollbar appears under `ScrollbarPolicy::AutoHide`, it reduces the
/// perpendicular viewport dimension by `bar_thickness`, which can cause the
/// other axis to overflow and require its scrollbar too.
pub fn compute_scrollbar_visibility(
    viewport_w: i32,
    viewport_h: i32,
    content_w: i32,
    content_h: i32,
    v_policy: ScrollbarPolicy,
    h_policy: ScrollbarPolicy,
    bar_thickness: i32,
) -> ScrollbarVisibility {
    let vp_w = viewport_w.max(0);
    let vp_h = viewport_h.max(0);
    let c_w = content_w.max(0);
    let c_h = content_h.max(0);
    let thick = bar_thickness.max(0);

    // Pass 1: initial visibility against full viewport.
    let mut show_v = match v_policy {
        ScrollbarPolicy::AutoHide => c_h > vp_h,
        ScrollbarPolicy::DisableNoScroll | ScrollbarPolicy::AlwaysShow => true,
        ScrollbarPolicy::Never => false,
    };
    let mut show_h = match h_policy {
        ScrollbarPolicy::AutoHide => c_w > vp_w,
        ScrollbarPolicy::DisableNoScroll | ScrollbarPolicy::AlwaysShow => true,
        ScrollbarPolicy::Never => false,
    };

    // Pass 2: account for viewport shrinkage caused by the perpendicular bar.
    let mut eff_w = if show_v { (vp_w - thick).max(0) } else { vp_w };
    let mut eff_h = if show_h { (vp_h - thick).max(0) } else { vp_h };

    if v_policy == ScrollbarPolicy::AutoHide && !show_v && c_h > eff_h {
        show_v = true;
        eff_w = (vp_w - thick).max(0);
    }
    if h_policy == ScrollbarPolicy::AutoHide && !show_h && c_w > eff_w {
        show_h = true;
        eff_h = (vp_h - thick).max(0);
    }
    // Re-check vertical once more in case horizontal just appeared on the line above.
    if v_policy == ScrollbarPolicy::AutoHide && !show_v && c_h > eff_h {
        show_v = true;
        eff_w = (vp_w - thick).max(0);
    }

    let v_enabled = c_h > eff_h;
    let h_enabled = c_w > eff_w;

    // Under SIF_DISABLENOSCROLL, track & disabled arrows show, but NO thumb when content <= viewport.
    let v_show_thumb = show_v && v_enabled;
    let h_show_thumb = show_h && h_enabled;

    ScrollbarVisibility {
        show_v,
        show_h,
        v_enabled,
        h_enabled,
        v_show_thumb,
        h_show_thumb,
        show_corner: show_v && show_h,
        effective_viewport_w: eff_w,
        effective_viewport_h: eff_h,
        v_max_scroll: (c_h - eff_h).max(0),
        h_max_scroll: (c_w - eff_w).max(0),
    }
}

/// Computed pixel rectangles for every part of a scrollbar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScrollbarLayout {
    pub track_rect: RectI32,
    pub arrow_dec_rect: RectI32,
    pub page_dec_rect: RectI32,
    pub thumb_rect: RectI32,
    pub page_inc_rect: RectI32,
    pub arrow_inc_rect: RectI32,
    pub visible_thickness: i32,
    pub enabled: bool,
    pub show_thumb: bool,
    pub show_arrows: bool,
}

/// Complete interactive state of a single Windows scrollbar.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WinScrollbarState {
    pub orientation: ScrollbarOrientation,
    pub policy: ScrollbarPolicy,
    pub content_size: i32,
    pub viewport_size: i32,
    pub scroll_offset: i32,
    pub hovered_part: Option<ScrollbarHit>,
    pub pressed_part: Option<ScrollbarHit>,
    pub bar_hovered: bool,
    /// Win 11 pill expansion factor (`0.0` = 6px idle, `1.0` = 12px expanded).
    pub expand_t: f32,
    pub dragging: bool,
    pub drag_start_coord: i32,
    pub drag_start_offset: i32,
}

impl WinScrollbarState {
    pub const fn new(
        orientation: ScrollbarOrientation,
        policy: ScrollbarPolicy,
        content_size: i32,
        viewport_size: i32,
    ) -> Self {
        Self {
            orientation,
            policy,
            content_size,
            viewport_size,
            scroll_offset: 0,
            hovered_part: None,
            pressed_part: None,
            bar_hovered: false,
            expand_t: 0.0,
            dragging: false,
            drag_start_coord: 0,
            drag_start_offset: 0,
        }
    }

    pub fn max_scroll(&self) -> i32 {
        (self.content_size - self.viewport_size).max(0)
    }

    pub fn is_enabled(&self) -> bool {
        self.content_size > self.viewport_size && self.viewport_size > 0
    }

    pub fn is_visible(&self) -> bool {
        match self.policy {
            ScrollbarPolicy::AutoHide => self.is_enabled(),
            ScrollbarPolicy::DisableNoScroll | ScrollbarPolicy::AlwaysShow => true,
            ScrollbarPolicy::Never => false,
        }
    }

    pub fn clamp_offset(&mut self) {
        self.scroll_offset = self.scroll_offset.clamp(0, self.max_scroll());
    }

    pub fn set_scroll_offset(&mut self, offset: i32) {
        self.scroll_offset = offset.clamp(0, self.max_scroll());
    }

    /// Animate Win 11 thin-pill expansion (`6px` idle -> `12px` hovered/dragging).
    /// Returns `true` while animating.
    pub fn tick(&mut self, edition: WindowsEdition, dt_ms: f32) -> bool {
        if edition != WindowsEdition::Win11 {
            self.expand_t = 1.0;
            return false;
        }
        let target = if self.bar_hovered || self.dragging || self.pressed_part.is_some() {
            1.0
        } else {
            0.0
        };
        let dur = if target > self.expand_t { 120.0 } else { 180.0 };
        let (next, changed, active) = step_channel(self.expand_t, target, dt_ms.max(0.0), dur);
        self.expand_t = next;
        changed || active
    }

    /// Compute exact part rectangles for `edition` within `bar_rect`.
    pub fn compute_layout(&self, edition: WindowsEdition, bar_rect: RectI32) -> ScrollbarLayout {
        let metrics = ScrollbarMetrics::for_edition(edition);
        let enabled = self.is_enabled();
        let show_thumb = enabled;

        // Win 11 expands from 6px idle to 12px hovered, anchored to the outer edge.
        let visible_thickness = if edition == WindowsEdition::Win11 {
            let t = TransitionCurve::CubicEaseOut.evaluate(self.expand_t);
            let span = (metrics.thickness - metrics.idle_thickness) as f32;
            metrics.idle_thickness + round_i32(span * t)
        } else {
            match self.orientation {
                ScrollbarOrientation::Vertical => bar_rect.w.max(0),
                ScrollbarOrientation::Horizontal => bar_rect.h.max(0),
            }
        };

        let active_bar = match self.orientation {
            ScrollbarOrientation::Vertical => {
                let w = visible_thickness.min(bar_rect.w).max(0);
                RectI32::new(bar_rect.x + (bar_rect.w - w), bar_rect.y, w, bar_rect.h)
            }
            ScrollbarOrientation::Horizontal => {
                let h = visible_thickness.min(bar_rect.h).max(0);
                RectI32::new(bar_rect.x, bar_rect.y + (bar_rect.h - h), bar_rect.w, h)
            }
        };

        let show_arrows = if metrics.hover_only_arrows {
            self.bar_hovered || self.dragging || self.expand_t > 0.35
        } else {
            true
        };

        let axis_len = match self.orientation {
            ScrollbarOrientation::Vertical => active_bar.h,
            ScrollbarOrientation::Horizontal => active_bar.w,
        };

        let arrow_len = if show_arrows {
            metrics.arrow_len.min(axis_len / 2).max(0)
        } else {
            0
        };

        let track_start = arrow_len;
        let track_len = (axis_len - arrow_len * 2).max(0);

        let (arrow_dec_rect, arrow_inc_rect) = match self.orientation {
            ScrollbarOrientation::Vertical => (
                RectI32::new(active_bar.x, active_bar.y, active_bar.w, arrow_len),
                RectI32::new(
                    active_bar.x,
                    active_bar.y + axis_len - arrow_len,
                    active_bar.w,
                    arrow_len,
                ),
            ),
            ScrollbarOrientation::Horizontal => (
                RectI32::new(active_bar.x, active_bar.y, arrow_len, active_bar.h),
                RectI32::new(
                    active_bar.x + axis_len - arrow_len,
                    active_bar.y,
                    arrow_len,
                    active_bar.h,
                ),
            ),
        };

        if !show_thumb || track_len <= 0 {
            return ScrollbarLayout {
                track_rect: active_bar,
                arrow_dec_rect,
                page_dec_rect: RectI32::EMPTY,
                thumb_rect: RectI32::EMPTY,
                page_inc_rect: RectI32::EMPTY,
                arrow_inc_rect,
                visible_thickness,
                enabled,
                show_thumb: false,
                show_arrows,
            };
        }

        let max_scroll = self.max_scroll().max(1);
        let clamped_offset = self.scroll_offset.clamp(0, max_scroll);

        let ratio = (self.viewport_size as f32 / self.content_size.max(1) as f32).clamp(0.0, 1.0);
        let thumb_len = round_i32(track_len as f32 * ratio)
            .max(metrics.min_thumb)
            .min(track_len);

        let travel = (track_len - thumb_len).max(0);
        let thumb_rel = if travel == 0 {
            0
        } else {
            round_i32((clamped_offset as f32 / max_scroll as f32) * travel as f32).clamp(0, travel)
        };

        let thumb_start = track_start + thumb_rel;
        let thumb_end = thumb_start + thumb_len;
        let track_end = track_start + track_len;

        let (page_dec_rect, thumb_rect, page_inc_rect) = match self.orientation {
            ScrollbarOrientation::Vertical => (
                RectI32::new(
                    active_bar.x,
                    active_bar.y + track_start,
                    active_bar.w,
                    (thumb_start - track_start).max(0),
                ),
                RectI32::new(
                    active_bar.x,
                    active_bar.y + thumb_start,
                    active_bar.w,
                    thumb_len,
                ),
                RectI32::new(
                    active_bar.x,
                    active_bar.y + thumb_end,
                    active_bar.w,
                    (track_end - thumb_end).max(0),
                ),
            ),
            ScrollbarOrientation::Horizontal => (
                RectI32::new(
                    active_bar.x + track_start,
                    active_bar.y,
                    (thumb_start - track_start).max(0),
                    active_bar.h,
                ),
                RectI32::new(
                    active_bar.x + thumb_start,
                    active_bar.y,
                    thumb_len,
                    active_bar.h,
                ),
                RectI32::new(
                    active_bar.x + thumb_end,
                    active_bar.y,
                    (track_end - thumb_end).max(0),
                    active_bar.h,
                ),
            ),
        };

        ScrollbarLayout {
            track_rect: active_bar,
            arrow_dec_rect,
            page_dec_rect,
            thumb_rect,
            page_inc_rect,
            arrow_inc_rect,
            visible_thickness,
            enabled,
            show_thumb: true,
            show_arrows,
        }
    }

    /// Hit-test a pointer coordinate `(x, y)` against the scrollbar parts.
    pub fn hit_test(
        &self,
        edition: WindowsEdition,
        bar_rect: RectI32,
        x: i32,
        y: i32,
    ) -> Option<ScrollbarHit> {
        if !self.is_visible() || !bar_rect.contains(x, y) {
            return None;
        }
        let layout = self.compute_layout(edition, bar_rect);
        if layout.show_arrows && layout.arrow_dec_rect.contains(x, y) {
            return Some(ScrollbarHit::ArrowDec);
        }
        if layout.show_arrows && layout.arrow_inc_rect.contains(x, y) {
            return Some(ScrollbarHit::ArrowInc);
        }
        if layout.show_thumb && layout.thumb_rect.contains(x, y) {
            return Some(ScrollbarHit::Thumb);
        }
        if layout.show_thumb && layout.page_dec_rect.contains(x, y) {
            return Some(ScrollbarHit::PageDec);
        }
        if layout.show_thumb && layout.page_inc_rect.contains(x, y) {
            return Some(ScrollbarHit::PageInc);
        }
        None
    }

    /// Map a thumb track delta in pixels to a proportional `scroll_offset`.
    pub fn scroll_offset_for_drag_delta(
        &self,
        layout: &ScrollbarLayout,
        start_offset: i32,
        delta_px: i32,
    ) -> i32 {
        let max_scroll = self.max_scroll();
        if max_scroll <= 0 || !layout.show_thumb {
            return 0;
        }
        let (track_len, thumb_len) = match self.orientation {
            ScrollbarOrientation::Vertical => (
                layout.track_rect.h - layout.arrow_dec_rect.h - layout.arrow_inc_rect.h,
                layout.thumb_rect.h,
            ),
            ScrollbarOrientation::Horizontal => (
                layout.track_rect.w - layout.arrow_dec_rect.w - layout.arrow_inc_rect.w,
                layout.thumb_rect.w,
            ),
        };
        let travel = (track_len - thumb_len).max(0);
        if travel <= 0 {
            return 0;
        }
        let delta_scroll = round_i32((delta_px as f32 / travel as f32) * max_scroll as f32);
        (start_offset + delta_scroll).clamp(0, max_scroll)
    }

    /// Handle pointer down on the scrollbar. Applies line/page scroll or starts thumb drag.
    pub fn on_mouse_down(
        &mut self,
        edition: WindowsEdition,
        bar_rect: RectI32,
        x: i32,
        y: i32,
        line_step: i32,
    ) -> Option<ScrollbarHit> {
        let hit = self.hit_test(edition, bar_rect, x, y)?;
        self.bar_hovered = true;
        self.hovered_part = Some(hit);

        if !self.is_enabled() {
            return Some(hit);
        }

        self.pressed_part = Some(hit);
        let step = line_step.max(1);
        let page = (self.viewport_size - step).max(step);

        match hit {
            ScrollbarHit::ArrowDec => {
                self.set_scroll_offset(self.scroll_offset - step);
            }
            ScrollbarHit::ArrowInc => {
                self.set_scroll_offset(self.scroll_offset + step);
            }
            ScrollbarHit::PageDec => {
                self.set_scroll_offset(self.scroll_offset - page);
            }
            ScrollbarHit::PageInc => {
                self.set_scroll_offset(self.scroll_offset + page);
            }
            ScrollbarHit::Thumb => {
                self.dragging = true;
                self.drag_start_coord = match self.orientation {
                    ScrollbarOrientation::Vertical => y,
                    ScrollbarOrientation::Horizontal => x,
                };
                self.drag_start_offset = self.scroll_offset;
            }
        }
        Some(hit)
    }

    /// Handle pointer move: updates hover state and drags the thumb proportionally.
    /// Returns `true` if `scroll_offset` changed.
    pub fn on_mouse_move(
        &mut self,
        edition: WindowsEdition,
        bar_rect: RectI32,
        x: i32,
        y: i32,
    ) -> bool {
        self.bar_hovered = bar_rect.contains(x, y);
        self.hovered_part = self.hit_test(edition, bar_rect, x, y);

        if !self.dragging {
            return false;
        }
        let layout = self.compute_layout(edition, bar_rect);
        let coord = match self.orientation {
            ScrollbarOrientation::Vertical => y,
            ScrollbarOrientation::Horizontal => x,
        };
        let delta = coord - self.drag_start_coord;
        let next = self.scroll_offset_for_drag_delta(&layout, self.drag_start_offset, delta);
        let changed = next != self.scroll_offset;
        self.scroll_offset = next;
        changed
    }

    /// Handle pointer release.
    pub fn on_mouse_up(&mut self) {
        self.dragging = false;
        self.pressed_part = None;
    }
}

// ============================================================================
// RGBA32 Scrollbar Renderer
// ============================================================================

/// Render a Windows scrollbar into an RGBA32 framebuffer (`fb.len() >= fb_w * fb_h * 4`).
pub fn render_scrollbar_rgba32(
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    edition: WindowsEdition,
    state: &WinScrollbarState,
    bar_rect: RectI32,
) {
    if !state.is_visible() || bar_rect.is_empty() || fb_w == 0 || fb_h == 0 {
        return;
    }

    let layout = state.compute_layout(edition, bar_rect);
    if layout.track_rect.is_empty() {
        return;
    }

    match edition {
        WindowsEdition::Win31
        | WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000 => {
            render_classic_scrollbar(fb, fb_w, fb_h, state, &layout);
        }
        WindowsEdition::WinXp => {
            render_xp_luna_scrollbar(fb, fb_w, fb_h, state, &layout);
        }
        WindowsEdition::WinVista | WindowsEdition::Win7 => {
            render_aero_scrollbar(fb, fb_w, fb_h, state, &layout);
        }
        WindowsEdition::Win8 | WindowsEdition::Win10 => {
            render_win10_scrollbar(fb, fb_w, fb_h, state, &layout);
        }
        WindowsEdition::Win11 => {
            render_win11_scrollbar(fb, fb_w, fb_h, state, &layout);
        }
    }
}

/// Render the bottom-right corner square where vertical and horizontal scrollbars meet.
pub fn render_scrollbar_corner_rgba32(
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    edition: WindowsEdition,
    corner_rect: RectI32,
) {
    if corner_rect.is_empty() {
        return;
    }
    let color = match edition {
        WindowsEdition::Win31
        | WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000 => Rgba::rgb(212, 208, 200),
        WindowsEdition::WinXp => Rgba::rgb(243, 241, 236),
        WindowsEdition::WinVista
        | WindowsEdition::Win7
        | WindowsEdition::Win8
        | WindowsEdition::Win10 => Rgba::rgb(240, 240, 240),
        WindowsEdition::Win11 => Rgba::rgb(249, 249, 249),
    };
    fill_rect_rgba(fb, fb_w, fb_h, corner_rect, color);
}

// --- Classic (Win 3.1 / 95 / 98 / Me / NT 4 / 2000) ---

fn render_classic_scrollbar(
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    state: &WinScrollbarState,
    layout: &ScrollbarLayout,
) {
    let face = Rgba::rgb(212, 208, 200); // #D4D0C8
    let white = Rgba::WHITE;

    // 1px checkerboard dither track (#D4D0C8 / #FFFFFF).
    fill_checkerboard_rgba(fb, fb_w, fb_h, layout.track_rect, face, white);

    // Arrow buttons (16x16 EDGE_RAISED + Marlett triangles).
    if layout.show_arrows {
        let dec_pressed = state.pressed_part == Some(ScrollbarHit::ArrowDec) && layout.enabled;
        let inc_pressed = state.pressed_part == Some(ScrollbarHit::ArrowInc) && layout.enabled;

        draw_classic_button(fb, fb_w, fb_h, layout.arrow_dec_rect, face, dec_pressed);
        draw_classic_button(fb, fb_w, fb_h, layout.arrow_inc_rect, face, inc_pressed);

        let (dec_dir, inc_dir) = arrow_dirs(state.orientation);
        draw_classic_arrow_glyph(
            fb,
            fb_w,
            fb_h,
            layout.arrow_dec_rect,
            dec_dir,
            layout.enabled,
            dec_pressed,
        );
        draw_classic_arrow_glyph(
            fb,
            fb_w,
            fb_h,
            layout.arrow_inc_rect,
            inc_dir,
            layout.enabled,
            inc_pressed,
        );
    }

    // Proportional EDGE_RAISED thumb (omitted when !layout.show_thumb).
    if layout.show_thumb && !layout.thumb_rect.is_empty() {
        draw_classic_button(fb, fb_w, fb_h, layout.thumb_rect, face, false);
    }
}

fn draw_classic_button(
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    r: RectI32,
    face: Rgba,
    pressed: bool,
) {
    if r.is_empty() {
        return;
    }
    fill_rect_rgba(fb, fb_w, fb_h, r, face);
    if pressed {
        // Sunken flat 1px shadow border.
        draw_rect_border_rgba(fb, fb_w, fb_h, r, Rgba::rgb(128, 128, 128));
    } else {
        // Authentic EDGE_RAISED 2px 3D bevel.
        let hi_outer = Rgba::rgb(212, 208, 200);
        let hi_inner = Rgba::WHITE;
        let sh_inner = Rgba::rgb(128, 128, 128);
        let sh_outer = Rgba::rgb(64, 64, 64);
        draw_bevel_1px(fb, fb_w, fb_h, r, hi_outer, sh_outer);
        if r.w >= 4 && r.h >= 4 {
            let inner = RectI32::new(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
            draw_bevel_1px(fb, fb_w, fb_h, inner, hi_inner, sh_inner);
        }
    }
}

fn draw_classic_arrow_glyph(
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    r: RectI32,
    dir: ArrowDir,
    enabled: bool,
    pressed: bool,
) {
    let shift = if pressed { 1 } else { 0 };
    let cx = r.x + r.w / 2 + shift;
    let cy = r.y + r.h / 2 + shift;
    if enabled {
        draw_triangle_rgba(fb, fb_w, fb_h, cx, cy, 4, dir, Rgba::BLACK);
    } else {
        // Classic disabled emboss: white (+1,+1) shadow under #808080 foreground.
        draw_triangle_rgba(fb, fb_w, fb_h, cx + 1, cy + 1, 4, dir, Rgba::WHITE);
        draw_triangle_rgba(fb, fb_w, fb_h, cx, cy, 4, dir, Rgba::rgb(128, 128, 128));
    }
}

// --- Win XP (Luna) ---

fn render_xp_luna_scrollbar(
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    state: &WinScrollbarState,
    layout: &ScrollbarLayout,
) {
    // Track: #F3F1EC with subtle #E3DFD6 gradient edge.
    fill_rect_rgba(fb, fb_w, fb_h, layout.track_rect, Rgba::rgb(243, 241, 236));
    draw_rect_border_rgba(fb, fb_w, fb_h, layout.track_rect, Rgba::rgb(227, 223, 214));

    let border_col = Rgba::rgb(125, 158, 214);
    let glyph_enabled = Rgba::rgb(77, 97, 133);
    let glyph_disabled = Rgba::rgb(172, 168, 153);

    if layout.show_arrows {
        let (dec_dir, inc_dir) = arrow_dirs(state.orientation);
        for (hit, rect, dir) in [
            (ScrollbarHit::ArrowDec, layout.arrow_dec_rect, dec_dir),
            (ScrollbarHit::ArrowInc, layout.arrow_inc_rect, inc_dir),
        ] {
            let (top_c, bot_c) = xp_part_gradient(
                layout.enabled,
                state.hovered_part == Some(hit),
                state.pressed_part == Some(hit),
            );
            fill_gradient_rgba(
                fb,
                fb_w,
                fb_h,
                rect,
                top_c,
                bot_c,
                state.orientation == ScrollbarOrientation::Horizontal,
            );
            draw_rounded_border_rgba(fb, fb_w, fb_h, rect, border_col);
            let cx = rect.x + rect.w / 2;
            let cy = rect.y + rect.h / 2;
            draw_triangle_rgba(
                fb,
                fb_w,
                fb_h,
                cx,
                cy,
                4,
                dir,
                if layout.enabled {
                    glyph_enabled
                } else {
                    glyph_disabled
                },
            );
        }
    }

    // Glossy pale-blue #C5D6F7 -> #A2BEED rounded thumb with 3 gripper lines.
    if layout.show_thumb && !layout.thumb_rect.is_empty() {
        let (top_c, bot_c) = xp_part_gradient(
            true,
            state.hovered_part == Some(ScrollbarHit::Thumb),
            state.pressed_part == Some(ScrollbarHit::Thumb) || state.dragging,
        );
        fill_gradient_rgba(
            fb,
            fb_w,
            fb_h,
            layout.thumb_rect,
            top_c,
            bot_c,
            state.orientation == ScrollbarOrientation::Horizontal,
        );
        draw_rounded_border_rgba(fb, fb_w, fb_h, layout.thumb_rect, border_col);

        // 3 centered gripper lines (white highlight + pale-blue shadow).
        draw_xp_grippers(fb, fb_w, fb_h, layout.thumb_rect, state.orientation);
    }
}

fn xp_part_gradient(enabled: bool, hovered: bool, pressed: bool) -> (Rgba, Rgba) {
    if !enabled {
        return (Rgba::rgb(236, 234, 228), Rgba::rgb(225, 222, 214));
    }
    if pressed {
        (Rgba::rgb(155, 184, 232), Rgba::rgb(126, 161, 222))
    } else if hovered {
        (Rgba::rgb(214, 229, 255), Rgba::rgb(180, 206, 250))
    } else {
        (Rgba::rgb(197, 214, 247), Rgba::rgb(162, 190, 237)) // #C5D6F7 -> #A2BEED
    }
}

fn draw_xp_grippers(
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    r: RectI32,
    orientation: ScrollbarOrientation,
) {
    let hi = Rgba::WHITE;
    let sh = Rgba::rgb(112, 146, 204);
    match orientation {
        ScrollbarOrientation::Vertical => {
            if r.h < 14 || r.w < 10 {
                return;
            }
            let cy = r.y + r.h / 2;
            let x0 = r.x + 4;
            let x1 = r.x + r.w - 4;
            for offset in [-3, 0, 3] {
                draw_hline_rgba(fb, fb_w, fb_h, x0, x1, cy + offset, hi);
                draw_hline_rgba(fb, fb_w, fb_h, x0, x1, cy + offset + 1, sh);
            }
        }
        ScrollbarOrientation::Horizontal => {
            if r.w < 14 || r.h < 10 {
                return;
            }
            let cx = r.x + r.w / 2;
            let y0 = r.y + 4;
            let y1 = r.y + r.h - 4;
            for offset in [-3, 0, 3] {
                draw_vline_rgba(fb, fb_w, fb_h, cx + offset, y0, y1, hi);
                draw_vline_rgba(fb, fb_w, fb_h, cx + offset + 1, y0, y1, sh);
            }
        }
    }
}

// --- Win Vista / Win 7 (Aero) ---

fn render_aero_scrollbar(
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    state: &WinScrollbarState,
    layout: &ScrollbarLayout,
) {
    fill_rect_rgba(fb, fb_w, fb_h, layout.track_rect, Rgba::rgb(240, 240, 240));

    if layout.show_arrows {
        let (dec_dir, inc_dir) = arrow_dirs(state.orientation);
        for (hit, rect, dir) in [
            (ScrollbarHit::ArrowDec, layout.arrow_dec_rect, dec_dir),
            (ScrollbarHit::ArrowInc, layout.arrow_inc_rect, inc_dir),
        ] {
            let hovered = state.hovered_part == Some(hit) && layout.enabled;
            let pressed = state.pressed_part == Some(hit) && layout.enabled;
            let (bg, border, glyph) = if pressed {
                (
                    Rgba::rgb(110, 181, 232),
                    Rgba::rgb(44, 98, 139),
                    Rgba::rgb(20, 48, 72),
                )
            } else if hovered {
                (
                    Rgba::rgb(166, 212, 244), // #A6D4F4 Aero blue hover
                    Rgba::rgb(60, 127, 177),
                    Rgba::rgb(30, 86, 128),
                )
            } else {
                (
                    Rgba::rgb(240, 240, 240),
                    Rgba::rgb(220, 220, 220),
                    if layout.enabled {
                        Rgba::rgb(96, 96, 96)
                    } else {
                        Rgba::rgb(176, 176, 176)
                    },
                )
            };
            fill_rect_rgba(fb, fb_w, fb_h, rect, bg);
            if hovered || pressed {
                draw_rect_border_rgba(fb, fb_w, fb_h, rect, border);
            }
            draw_triangle_rgba(
                fb,
                fb_w,
                fb_h,
                rect.x + rect.w / 2,
                rect.y + rect.h / 2,
                4,
                dir,
                glyph,
            );
        }
    }

    if layout.show_thumb && !layout.thumb_rect.is_empty() {
        let hovered = state.hovered_part == Some(ScrollbarHit::Thumb);
        let pressed = state.pressed_part == Some(ScrollbarHit::Thumb) || state.dragging;
        let (fill, border) = if pressed {
            (Rgba::rgb(110, 181, 232), Rgba::rgb(44, 98, 139))
        } else if hovered {
            (Rgba::rgb(166, 212, 244), Rgba::rgb(60, 127, 177)) // #A6D4F4
        } else {
            (Rgba::rgb(205, 205, 205), Rgba::rgb(156, 156, 156)) // #CDCDCD
        };
        let inset = inset_thumb_rect(layout.thumb_rect, state.orientation, 1);
        fill_rect_rgba(fb, fb_w, fb_h, inset, fill);
        draw_rect_border_rgba(fb, fb_w, fb_h, inset, border);
    }
}

// --- Win 8 / Win 10 (Flat) ---

fn render_win10_scrollbar(
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    state: &WinScrollbarState,
    layout: &ScrollbarLayout,
) {
    // Flat #F0F0F0 track.
    fill_rect_rgba(fb, fb_w, fb_h, layout.track_rect, Rgba::rgb(240, 240, 240));

    if layout.show_arrows {
        let (dec_dir, inc_dir) = arrow_dirs(state.orientation);
        for (hit, rect, dir) in [
            (ScrollbarHit::ArrowDec, layout.arrow_dec_rect, dec_dir),
            (ScrollbarHit::ArrowInc, layout.arrow_inc_rect, inc_dir),
        ] {
            let hovered = state.hovered_part == Some(hit) && layout.enabled;
            let pressed = state.pressed_part == Some(hit) && layout.enabled;
            let (bg, glyph) = if pressed {
                (Rgba::rgb(96, 96, 96), Rgba::WHITE) // #606060
            } else if hovered {
                (Rgba::rgb(218, 218, 218), Rgba::rgb(0, 0, 0))
            } else {
                (
                    Rgba::rgb(240, 240, 240),
                    if layout.enabled {
                        Rgba::rgb(96, 96, 96)
                    } else {
                        Rgba::rgb(184, 184, 184)
                    },
                )
            };
            fill_rect_rgba(fb, fb_w, fb_h, rect, bg);
            draw_triangle_rgba(
                fb,
                fb_w,
                fb_h,
                rect.x + rect.w / 2,
                rect.y + rect.h / 2,
                3,
                dir,
                glyph,
            );
        }
    }

    // Flat thumb: #CDCDCD normal, #A6A6A6 hover, #606060 pressed.
    if layout.show_thumb && !layout.thumb_rect.is_empty() {
        let hovered = state.hovered_part == Some(ScrollbarHit::Thumb);
        let pressed = state.pressed_part == Some(ScrollbarHit::Thumb) || state.dragging;
        let fill = if pressed {
            Rgba::rgb(96, 96, 96) // #606060
        } else if hovered {
            Rgba::rgb(166, 166, 166) // #A6A6A6
        } else {
            Rgba::rgb(205, 205, 205) // #CDCDCD
        };
        let inset = inset_thumb_rect(layout.thumb_rect, state.orientation, 2);
        fill_rect_rgba(fb, fb_w, fb_h, inset, fill);
    }
}

// --- Win 11 (Auto-Expanding Thin Pill 6px -> 12px) ---

fn render_win11_scrollbar(
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    state: &WinScrollbarState,
    layout: &ScrollbarLayout,
) {
    let expanded = layout.show_arrows;

    // Expanded track gets a subtle light surface; idle pill floats cleanly.
    if expanded {
        fill_rect_rgba(fb, fb_w, fb_h, layout.track_rect, Rgba::rgb(249, 249, 249));
    }

    // Hover-only arrows.
    if layout.show_arrows {
        let (dec_dir, inc_dir) = arrow_dirs(state.orientation);
        for (hit, rect, dir) in [
            (ScrollbarHit::ArrowDec, layout.arrow_dec_rect, dec_dir),
            (ScrollbarHit::ArrowInc, layout.arrow_inc_rect, inc_dir),
        ] {
            let hovered = state.hovered_part == Some(hit) && layout.enabled;
            let pressed = state.pressed_part == Some(hit) && layout.enabled;
            let glyph = if !layout.enabled {
                Rgba::rgb(190, 190, 190)
            } else if pressed {
                Rgba::rgb(64, 64, 64)
            } else if hovered {
                Rgba::rgb(82, 82, 82)
            } else {
                Rgba::rgb(112, 112, 112)
            };
            draw_triangle_rgba(
                fb,
                fb_w,
                fb_h,
                rect.x + rect.w / 2,
                rect.y + rect.h / 2,
                3,
                dir,
                glyph,
            );
        }
    }

    // Rounded #8A8A8A pill thumb (narrow when idle, fuller when hovered).
    if layout.show_thumb && !layout.thumb_rect.is_empty() {
        let hovered = state.hovered_part == Some(ScrollbarHit::Thumb);
        let pressed = state.pressed_part == Some(ScrollbarHit::Thumb) || state.dragging;
        let fill = if pressed {
            Rgba::rgb(85, 85, 85)
        } else if hovered {
            Rgba::rgb(112, 112, 112)
        } else {
            Rgba::rgb(138, 138, 138) // #8A8A8A
        };
        let pad = if expanded { 2 } else { 1 };
        let pill = inset_thumb_rect(layout.thumb_rect, state.orientation, pad);
        fill_pill_rgba(fb, fb_w, fb_h, pill, fill);
    }
}

// ============================================================================
// Low-Level RGBA32 Software Rasterizer Helpers (no_std, safe)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ArrowDir {
    Up,
    Down,
    Left,
    Right,
}

const fn arrow_dirs(orientation: ScrollbarOrientation) -> (ArrowDir, ArrowDir) {
    match orientation {
        ScrollbarOrientation::Vertical => (ArrowDir::Up, ArrowDir::Down),
        ScrollbarOrientation::Horizontal => (ArrowDir::Left, ArrowDir::Right),
    }
}

fn inset_thumb_rect(r: RectI32, orientation: ScrollbarOrientation, pad: i32) -> RectI32 {
    match orientation {
        ScrollbarOrientation::Vertical => {
            if r.w > pad * 2 {
                RectI32::new(r.x + pad, r.y, r.w - pad * 2, r.h)
            } else {
                r
            }
        }
        ScrollbarOrientation::Horizontal => {
            if r.h > pad * 2 {
                RectI32::new(r.x, r.y + pad, r.w, r.h - pad * 2)
            } else {
                r
            }
        }
    }
}

#[inline]
fn put_pixel_rgba(fb: &mut [u8], fb_w: usize, fb_h: usize, x: i32, y: i32, c: Rgba) {
    if x < 0 || y < 0 {
        return;
    }
    let ux = x as usize;
    let uy = y as usize;
    if ux >= fb_w || uy >= fb_h {
        return;
    }
    let idx = (uy * fb_w + ux) * 4;
    if idx + 3 >= fb.len() {
        return;
    }
    if c.a == 255 {
        fb[idx] = c.r;
        fb[idx + 1] = c.g;
        fb[idx + 2] = c.b;
        fb[idx + 3] = 255;
    } else if c.a > 0 {
        let dst = Rgba::new(fb[idx], fb[idx + 1], fb[idx + 2], fb[idx + 3]);
        let out = Rgba::blend_over(dst, c);
        fb[idx] = out.r;
        fb[idx + 1] = out.g;
        fb[idx + 2] = out.b;
        fb[idx + 3] = out.a;
    }
}

fn fill_rect_rgba(fb: &mut [u8], fb_w: usize, fb_h: usize, r: RectI32, c: Rgba) {
    if r.is_empty() {
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = r.right().min(fb_w as i32);
    let y1 = r.bottom().min(fb_h as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            put_pixel_rgba(fb, fb_w, fb_h, x, y, c);
        }
    }
}

fn fill_checkerboard_rgba(fb: &mut [u8], fb_w: usize, fb_h: usize, r: RectI32, c0: Rgba, c1: Rgba) {
    if r.is_empty() {
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = r.right().min(fb_w as i32);
    let y1 = r.bottom().min(fb_h as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            let col = if ((x + y) & 1) == 0 { c0 } else { c1 };
            put_pixel_rgba(fb, fb_w, fb_h, x, y, col);
        }
    }
}

fn fill_gradient_rgba(
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    r: RectI32,
    c0: Rgba,
    c1: Rgba,
    vertical_grad: bool,
) {
    if r.is_empty() {
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = r.right().min(fb_w as i32);
    let y1 = r.bottom().min(fb_h as i32);
    let denom = if vertical_grad {
        (r.h - 1).max(1) as f32
    } else {
        (r.w - 1).max(1) as f32
    };
    for y in y0..y1 {
        for x in x0..x1 {
            let t = if vertical_grad {
                (y - r.y) as f32 / denom
            } else {
                (x - r.x) as f32 / denom
            };
            put_pixel_rgba(fb, fb_w, fb_h, x, y, c0.lerp(c1, t));
        }
    }
}

fn draw_hline_rgba(fb: &mut [u8], fb_w: usize, fb_h: usize, x0: i32, x1: i32, y: i32, c: Rgba) {
    for x in x0..x1 {
        put_pixel_rgba(fb, fb_w, fb_h, x, y, c);
    }
}

fn draw_vline_rgba(fb: &mut [u8], fb_w: usize, fb_h: usize, x: i32, y0: i32, y1: i32, c: Rgba) {
    for y in y0..y1 {
        put_pixel_rgba(fb, fb_w, fb_h, x, y, c);
    }
}

fn draw_rect_border_rgba(fb: &mut [u8], fb_w: usize, fb_h: usize, r: RectI32, c: Rgba) {
    if r.is_empty() {
        return;
    }
    draw_hline_rgba(fb, fb_w, fb_h, r.x, r.right(), r.y, c);
    draw_hline_rgba(fb, fb_w, fb_h, r.x, r.right(), r.bottom() - 1, c);
    draw_vline_rgba(fb, fb_w, fb_h, r.x, r.y, r.bottom(), c);
    draw_vline_rgba(fb, fb_w, fb_h, r.right() - 1, r.y, r.bottom(), c);
}

fn draw_rounded_border_rgba(fb: &mut [u8], fb_w: usize, fb_h: usize, r: RectI32, c: Rgba) {
    if r.w < 3 || r.h < 3 {
        draw_rect_border_rgba(fb, fb_w, fb_h, r, c);
        return;
    }
    draw_hline_rgba(fb, fb_w, fb_h, r.x + 1, r.right() - 1, r.y, c);
    draw_hline_rgba(fb, fb_w, fb_h, r.x + 1, r.right() - 1, r.bottom() - 1, c);
    draw_vline_rgba(fb, fb_w, fb_h, r.x, r.y + 1, r.bottom() - 1, c);
    draw_vline_rgba(fb, fb_w, fb_h, r.right() - 1, r.y + 1, r.bottom() - 1, c);
}

fn draw_bevel_1px(fb: &mut [u8], fb_w: usize, fb_h: usize, r: RectI32, hi: Rgba, sh: Rgba) {
    if r.is_empty() {
        return;
    }
    draw_hline_rgba(fb, fb_w, fb_h, r.x, r.right() - 1, r.y, hi);
    draw_vline_rgba(fb, fb_w, fb_h, r.x, r.y, r.bottom() - 1, hi);
    draw_hline_rgba(fb, fb_w, fb_h, r.x, r.right(), r.bottom() - 1, sh);
    draw_vline_rgba(fb, fb_w, fb_h, r.right() - 1, r.y, r.bottom(), sh);
}

fn fill_pill_rgba(fb: &mut [u8], fb_w: usize, fb_h: usize, r: RectI32, c: Rgba) {
    if r.is_empty() {
        return;
    }
    let radius = (r.w.min(r.h) / 2).max(1);
    let r2 = radius * radius;
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = r.right().min(fb_w as i32);
    let y1 = r.bottom().min(fb_h as i32);

    let left_cx = r.x + radius;
    let right_cx = r.right() - 1 - radius;
    let top_cy = r.y + radius;
    let bot_cy = r.bottom() - 1 - radius;

    for y in y0..y1 {
        for x in x0..x1 {
            let dx = if x < left_cx {
                left_cx - x
            } else if x > right_cx {
                x - right_cx
            } else {
                0
            };
            let dy = if y < top_cy {
                top_cy - y
            } else if y > bot_cy {
                y - bot_cy
            } else {
                0
            };
            if dx * dx + dy * dy <= r2 {
                put_pixel_rgba(fb, fb_w, fb_h, x, y, c);
            }
        }
    }
}

fn draw_triangle_rgba(
    fb: &mut [u8],
    fb_w: usize,
    fb_h: usize,
    cx: i32,
    cy: i32,
    height: i32,
    dir: ArrowDir,
    c: Rgba,
) {
    let h = height.max(2);
    let half = h / 2;
    match dir {
        ArrowDir::Up => {
            for row in 0..h {
                let y = cy - half + row;
                for dx in -row..=row {
                    put_pixel_rgba(fb, fb_w, fb_h, cx + dx, y, c);
                }
            }
        }
        ArrowDir::Down => {
            for row in 0..h {
                let y = cy - half + row;
                let span = h - 1 - row;
                for dx in -span..=span {
                    put_pixel_rgba(fb, fb_w, fb_h, cx + dx, y, c);
                }
            }
        }
        ArrowDir::Left => {
            for col in 0..h {
                let x = cx - half + col;
                for dy in -col..=col {
                    put_pixel_rgba(fb, fb_w, fb_h, x, cy + dy, c);
                }
            }
        }
        ArrowDir::Right => {
            for col in 0..h {
                let x = cx - half + col;
                let span = h - 1 - col;
                for dy in -span..=span {
                    put_pixel_rgba(fb, fb_w, fb_h, x, cy + dy, c);
                }
            }
        }
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    #[test]
    fn classic_caption_buttons_are_instant_step_no_fade() {
        for edition in [
            WindowsEdition::Win31,
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2000,
        ] {
            let mut anim = CaptionButtonAnimator::new(edition);
            // First tick with hover snaps instantly (0 ms) and signals one repaint.
            let repaint1 = anim.tick(16.0, Some(CaptionButton::Close), None);
            assert!(repaint1);
            assert_eq!(anim.track(CaptionButton::Close).hover_t, 1.0);
            // Second tick with same hover state is settled -> no repaint needed.
            let repaint2 = anim.tick(16.0, Some(CaptionButton::Close), None);
            assert!(!repaint2);
            // Classic buttons have zero glow alpha.
            let colors = anim.blended_button_colors(edition, CaptionButton::Close, true);
            assert_eq!(colors.glow_alpha, 0.0);
        }
    }

    #[test]
    fn winxp_luna_hover_fades_over_80ms_and_press_is_instant() {
        let mut anim = CaptionButtonAnimator::new(WindowsEdition::WinXp);
        // 40 ms is halfway through 80 ms hover fade.
        assert!(anim.tick(40.0, Some(CaptionButton::Maximize), None));
        let mid = anim.track(CaptionButton::Maximize).hover_t;
        assert!((mid - 0.5).abs() < 1e-4);

        // Press is instant (0 ms).
        assert!(anim.tick(0.0, Some(CaptionButton::Maximize), Some(CaptionButton::Maximize)));
        assert_eq!(anim.track(CaptionButton::Maximize).press_t, 1.0);

        // Another 40 ms completes hover.
        assert!(anim.tick(40.0, Some(CaptionButton::Maximize), Some(CaptionButton::Maximize)));
        assert_eq!(anim.track(CaptionButton::Maximize).hover_t, 1.0);
        assert!(!anim.tick(16.0, Some(CaptionButton::Maximize), Some(CaptionButton::Maximize)));
    }

    #[test]
    fn aero_udwm_cbutton_has_180ms_in_220ms_out_and_cyan_crimson_halos() {
        let mut anim = CaptionButtonAnimator::new(WindowsEdition::Win7);
        // 90 ms is halfway into 180 ms hover-in.
        assert!(anim.tick(90.0, Some(CaptionButton::Minimize), None));
        assert!((anim.track(CaptionButton::Minimize).hover_t - 0.5).abs() < 1e-4);

        // Complete hover-in.
        assert!(anim.tick(90.0, Some(CaptionButton::Minimize), None));
        assert_eq!(anim.track(CaptionButton::Minimize).hover_t, 1.0);
        let min_colors = anim.blended_button_colors(WindowsEdition::Win7, CaptionButton::Minimize, true);
        assert!(min_colors.glow_alpha > 0.85);
        assert!(min_colors.glow_rgba.b > min_colors.glow_rgba.r); // cyan Part 16

        // Leave hover: 110 ms is halfway through 220 ms fade-out.
        assert!(anim.tick(110.0, None, None));
        assert!((anim.track(CaptionButton::Minimize).hover_t - 0.5).abs() < 1e-4);
        assert!(anim.tick(110.0, None, None));
        assert_eq!(anim.track(CaptionButton::Minimize).hover_t, 0.0);

        // Close button gets crimson Part 11 halo.
        assert!(anim.tick(180.0, Some(CaptionButton::Close), None));
        let close_colors = anim.blended_button_colors(WindowsEdition::Win7, CaptionButton::Close, true);
        assert!(close_colors.glow_alpha > 0.90);
        assert!(close_colors.glow_rgba.r > close_colors.glow_rgba.b);
    }

    #[test]
    fn win10_fluent_crossfades_close_red_white_and_minmax_gray() {
        let mut anim = CaptionButtonAnimator::new(WindowsEdition::Win10);
        // Idle Close is transparent with black glyph.
        let idle = anim.blended_button_colors(WindowsEdition::Win10, CaptionButton::Close, true);
        assert_eq!(idle.bg_rgba, Rgba::TRANSPARENT);
        assert_eq!(idle.fg_rgba, Rgba::BLACK);

        // Mid-transition at 75 ms (half of 150 ms) is still animating.
        assert!(anim.tick(75.0, Some(CaptionButton::Close), None));
        let mid = anim.blended_button_colors(WindowsEdition::Win10, CaptionButton::Close, true);
        assert!(mid.bg_rgba.a > 128);
        assert!(mid.fg_rgba.r > 128);

        // Settled hover at 150 ms: exact #E81123 bg and #FFFFFF glyph.
        assert!(anim.tick(75.0, Some(CaptionButton::Close), None));
        let hovered = anim.blended_button_colors(WindowsEdition::Win10, CaptionButton::Close, true);
        assert_eq!(hovered.bg_rgba, Rgba::rgb(232, 17, 35));
        assert_eq!(hovered.fg_rgba, Rgba::WHITE);
        assert_eq!(hovered.glow_alpha, 0.0);

        // Pressed Close: #F1707A.
        assert!(anim.tick(50.0, Some(CaptionButton::Close), Some(CaptionButton::Close)));
        let pressed = anim.blended_button_colors(WindowsEdition::Win10, CaptionButton::Close, true);
        assert_eq!(pressed.bg_rgba, Rgba::rgb(241, 112, 122));

        // Min/Max hover -> #E5E5E5, press -> #CACACA.
        let mut anim2 = CaptionButtonAnimator::new(WindowsEdition::Win10);
        anim2.tick(150.0, Some(CaptionButton::Minimize), None);
        assert_eq!(
            anim2.blended_button_colors(WindowsEdition::Win10, CaptionButton::Minimize, true).bg_rgba,
            Rgba::rgb(229, 229, 229)
        );
        anim2.tick(50.0, Some(CaptionButton::Minimize), Some(CaptionButton::Minimize));
        assert_eq!(
            anim2.blended_button_colors(WindowsEdition::Win10, CaptionButton::Minimize, true).bg_rgba,
            Rgba::rgb(202, 202, 202)
        );
    }

    #[test]
    fn all_eras_caption_button_hover_and_pressed_colors() {
        // Win 3.1 / 95 / 98 / ME / 2000: static classic faces.
        for ed in [
            WindowsEdition::Win31,
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::Win2000,
        ] {
            let mut a = CaptionButtonAnimator::new(ed);
            a.tick(16.0, Some(CaptionButton::Close), None);
            let hov = a.blended_button_colors(ed, CaptionButton::Close, true);
            assert_eq!(hov.glow_alpha, 0.0);
            if matches!(ed, WindowsEdition::WinMe | WindowsEdition::Win2000) {
                assert_eq!(hov.bg_rgba, Rgba::rgb(212, 208, 200));
            } else {
                assert_eq!(hov.bg_rgba, Rgba::rgb(192, 192, 192));
            }
        }

        // Win XP Luna: glossy terracotta Close hover/press, blue Min/Max hover/press.
        let mut xp = CaptionButtonAnimator::new(WindowsEdition::WinXp);
        xp.tick(100.0, Some(CaptionButton::Close), None);
        let xp_close_hov = xp.blended_button_colors(WindowsEdition::WinXp, CaptionButton::Close, true);
        assert_eq!(xp_close_hov.bg_rgba, Rgba::rgb(250, 110, 74));
        xp.tick(16.0, Some(CaptionButton::Close), Some(CaptionButton::Close));
        let xp_close_prs = xp.blended_button_colors(WindowsEdition::WinXp, CaptionButton::Close, true);
        assert_eq!(xp_close_prs.bg_rgba, Rgba::rgb(180, 52, 22));

        // Win 7 Aero: red Close glow and blue/cyan Min/Max glow.
        let mut w7 = CaptionButtonAnimator::new(WindowsEdition::Win7);
        w7.tick(200.0, Some(CaptionButton::Close), None);
        let w7_close = w7.blended_button_colors(WindowsEdition::Win7, CaptionButton::Close, true);
        assert!(w7_close.glow_rgba.r > 240 && w7_close.glow_rgba.b < 80 && w7_close.glow_alpha > 0.9);
        w7.tick(200.0, Some(CaptionButton::Maximize), None);
        let w7_max = w7.blended_button_colors(WindowsEdition::Win7, CaptionButton::Maximize, true);
        assert!(w7_max.glow_rgba.b > 240 && w7_max.glow_rgba.r < 100 && w7_max.glow_alpha > 0.85);

        // Win 8 / 8.1: flat crimson Close hover (#E04343) and pressed (#993D3D), blue Min/Max hover.
        let mut w8 = CaptionButtonAnimator::new(WindowsEdition::Win8);
        w8.tick(150.0, Some(CaptionButton::Close), None);
        assert_eq!(
            w8.blended_button_colors(WindowsEdition::Win8, CaptionButton::Close, true).bg_rgba,
            Rgba::rgb(224, 67, 67)
        );
        w8.tick(50.0, Some(CaptionButton::Close), Some(CaptionButton::Close));
        assert_eq!(
            w8.blended_button_colors(WindowsEdition::Win8, CaptionButton::Close, true).bg_rgba,
            Rgba::rgb(153, 61, 61)
        );
        w8.tick(150.0, Some(CaptionButton::Minimize), None);
        assert_eq!(
            w8.blended_button_colors(WindowsEdition::Win8, CaptionButton::Minimize, true).bg_rgba,
            Rgba::rgb(54, 101, 179)
        );

        // Win 10 & Win 11 Fluent: exact #E81123 Close hover and #F1707A Close pressed.
        for ed in [WindowsEdition::Win10, WindowsEdition::Win11] {
            let mut fl = CaptionButtonAnimator::new(ed);
            fl.tick(160.0, Some(CaptionButton::Close), None);
            let hov = fl.blended_button_colors(ed, CaptionButton::Close, true);
            assert_eq!(hov.bg_rgba, Rgba::rgb(0xE8, 0x11, 0x23));
            assert_eq!(hov.fg_rgba, Rgba::WHITE);
            fl.tick(60.0, Some(CaptionButton::Close), Some(CaptionButton::Close));
            let prs = fl.blended_button_colors(ed, CaptionButton::Close, true);
            assert_eq!(prs.bg_rgba, Rgba::rgb(0xF1, 0x70, 0x7A));
        }
    }

    #[test]
    fn maximized_tear_off_ignores_small_clicks_and_restores_proportionally() {
        let mut drag = MaximizedTearOffDrag::new();
        let max_b = RectI32::new(0, 0, 1920, 1040);
        let res_b = RectI32::new(100, 100, 800, 600);
        let work = RectI32::new(0, 0, 1920, 1040);

        // Single click with 2px jitter must NOT un-maximize.
        drag.on_mouse_down(960, 12, max_b, res_b, work);
        assert_eq!(drag.on_mouse_move(962, 13), TearOffOutcome::NoChange);
        assert_eq!(drag.on_mouse_up(962, 13), TearOffOutcome::CancelledRemainedMaximized);
        assert_eq!(drag.phase(), TearOffPhase::Idle);

        // Grab at 50% width (x=960), drag down 10px -> tear off centered under cursor.
        drag.on_mouse_down(960, 12, max_b, res_b, work);
        let outcome = drag.on_mouse_move(960, 22);
        match outcome {
            TearOffOutcome::RestoredAndDragging {
                new_bounds,
                drag_offset,
            } => {
                assert_eq!(new_bounds.w, 800);
                assert_eq!(new_bounds.h, 600);
                assert_eq!(new_bounds.x, 960 - 400);
                assert_eq!(new_bounds.y, 10);
                assert_eq!(drag_offset, (400, 12));
            }
            other => panic!("expected RestoredAndDragging, got {:?}", other),
        }

        // Dragging back to top edge y <= 1 shows resnap preview, and mouseup re-maximizes.
        let preview = drag.on_mouse_move(960, 1);
        assert!(matches!(
            preview,
            TearOffOutcome::ResnapPreview { snap_bounds, .. } if snap_bounds == max_b
        ));
        assert_eq!(
            drag.on_mouse_up(960, 0),
            TearOffOutcome::ResnappedMaximized { max_bounds: max_b }
        );
    }

    #[test]
    fn scrollbar_auto_visibility_mutual_overflow_and_disablenoscroll() {
        // Neither axis overflows -> both hidden under AutoHide.
        let vis_none = compute_scrollbar_visibility(
            400,
            300,
            400,
            300,
            ScrollbarPolicy::AutoHide,
            ScrollbarPolicy::AutoHide,
            17,
        );
        assert!(!vis_none.show_v);
        assert!(!vis_none.show_h);
        assert!(!vis_none.show_corner);

        // Content width is 390 (fits in 400), but content height is 500 -> V bar appears,
        // shrinking effective viewport width to 383 -> now 390 > 383 so H bar ALSO appears!
        let vis_mutual = compute_scrollbar_visibility(
            400,
            300,
            390,
            500,
            ScrollbarPolicy::AutoHide,
            ScrollbarPolicy::AutoHide,
            17,
        );
        assert!(vis_mutual.show_v);
        assert!(vis_mutual.show_h);
        assert!(vis_mutual.show_corner);
        assert_eq!(vis_mutual.effective_viewport_w, 383);
        assert_eq!(vis_mutual.effective_viewport_h, 283);

        // Notepad SIF_DISABLENOSCROLL: bar visible, disabled, NO thumb when content <= viewport.
        let vis_notepad = compute_scrollbar_visibility(
            400,
            300,
            200,
            100,
            ScrollbarPolicy::DisableNoScroll,
            ScrollbarPolicy::DisableNoScroll,
            17,
        );
        assert!(vis_notepad.show_v);
        assert!(vis_notepad.show_h);
        assert!(!vis_notepad.v_enabled);
        assert!(!vis_notepad.h_enabled);
        assert!(!vis_notepad.v_show_thumb);
        assert!(!vis_notepad.h_show_thumb);
    }

    #[test]
    fn scrollbar_hit_test_proportional_drag_and_win11_expand() {
        let bar = RectI32::new(383, 0, 17, 300);
        let mut sb = WinScrollbarState::new(
            ScrollbarOrientation::Vertical,
            ScrollbarPolicy::AutoHide,
            1200,
            300,
        );
        let layout = sb.compute_layout(WindowsEdition::Win10, bar);
        assert!(layout.show_thumb);
        assert_eq!(layout.arrow_dec_rect.h, 17);
        assert_eq!(layout.arrow_inc_rect.h, 17);

        // Click down arrow scrolls by line_step.
        let hit = sb.on_mouse_down(WindowsEdition::Win10, bar, 390, 290, 20);
        assert_eq!(hit, Some(ScrollbarHit::ArrowInc));
        assert_eq!(sb.scroll_offset, 20);
        sb.on_mouse_up();

        // Drag thumb down to bottom -> reaches max_scroll (900).
        let layout2 = sb.compute_layout(WindowsEdition::Win10, bar);
        let thumb_mid_y = layout2.thumb_rect.y + layout2.thumb_rect.h / 2;
        assert_eq!(
            sb.on_mouse_down(WindowsEdition::Win10, bar, 390, thumb_mid_y, 20),
            Some(ScrollbarHit::Thumb)
        );
        assert!(sb.on_mouse_move(WindowsEdition::Win10, bar, 390, thumb_mid_y + 500));
        assert_eq!(sb.scroll_offset, 900);
        sb.on_mouse_up();

        // Win 11 thin pill starts at 6px idle (no arrows) and expands to 12px on hover.
        let bar11 = RectI32::new(388, 0, 12, 300);
        let mut sb11 = WinScrollbarState::new(
            ScrollbarOrientation::Vertical,
            ScrollbarPolicy::AutoHide,
            1000,
            300,
        );
        let idle_l = sb11.compute_layout(WindowsEdition::Win11, bar11);
        assert_eq!(idle_l.visible_thickness, 6);
        assert!(!idle_l.show_arrows);

        sb11.bar_hovered = true;
        sb11.tick(WindowsEdition::Win11, 150.0);
        let exp_l = sb11.compute_layout(WindowsEdition::Win11, bar11);
        assert_eq!(exp_l.visible_thickness, 12);
        assert!(exp_l.show_arrows);
    }

    #[test]
    fn render_scrollbar_rgba32_all_editions_writes_pixels_safely() {
        let w = 64usize;
        let h = 200usize;
        let bar_v = RectI32::new(46, 0, 17, 180);
        let bar_h = RectI32::new(0, 180, 46, 17);
        let corner = RectI32::new(46, 180, 17, 17);

        for edition in WindowsEdition::ALL {
            let mut fb = vec![0u8; w * h * 4];
            let mut sv = WinScrollbarState::new(
                ScrollbarOrientation::Vertical,
                ScrollbarPolicy::AutoHide,
                600,
                180,
            );
            sv.bar_hovered = true;
            sv.expand_t = 1.0;
            let sh = WinScrollbarState::new(
                ScrollbarOrientation::Horizontal,
                ScrollbarPolicy::DisableNoScroll,
                40,
                46,
            );
            render_scrollbar_rgba32(&mut fb, w, h, edition, &sv, bar_v);
            render_scrollbar_rgba32(&mut fb, w, h, edition, &sh, bar_h);
            render_scrollbar_corner_rgba32(&mut fb, w, h, edition, corner);

            // Verify non-zero alpha pixels were rasterized.
            let lit_pixels = fb.chunks_exact(4).filter(|px| px[3] > 0).count();
            assert!(lit_pixels > 500, "edition {:?} drew too few pixels", edition);
        }
    }
}
