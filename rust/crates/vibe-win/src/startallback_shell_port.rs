#![forbid(unsafe_code)]

//! Rust port of StartAllBack's Shell Composition,
//! Buffered Animation, Start Orb, Remastered 7 Start Menu, and TaskBand Engine.
//!
//! Architecture ported 1:1 from StartAllBack (StartIsBack / StartAllBack 3.x):
//! 1. `BufferedAnimation<T>`: UxTheme `BeginBufferedAnimation` /
//!    `BP_ANIMATIONSTYLE_LINEAR` crossfade state machine with smooth `alpha()`,
//!    reversal continuity, and zero-alloc `tick(dt_ms) -> bool`.
//! 2. `StartOrbController`: 3-state vertical orb strip slicing (`normal`, `hot`,
//!    `pressed` from `Windows 7.orb` / `start-orb-*.png`), 180 ms hover
//!    crossfade, instant press, and exact vertical protrusion above the taskbar
//!    (`orb_y = taskbar_y - protrude_px`).
//! 3. `Win7StartMenuEngine`: StartAllBack Remastered 7 layout with left white
//!    MFU pane (single-line regular Segoe UI items, Aero sky-blue hover glass
//!    pill with 90 ms fade-in / 140 ms fade-out, `All Programs` toggle, live
//!    Search box), right dark Aero glass Places pane (`Darcy Reed`, `Documents`,
//!    `Pictures`, `Music`, `Games`, `Computer`, `Control Panel`, `Devices and
//!    Printers`, `Default Programs`, `Help and Support`, `Shut down` split
//!    button), dynamic top-right 48x48 `UserPicture` glossy glass frame with
//!    200 ms crossfade on place hover, and flush drop shadow strictly above
//!    `taskbar_y`.
//! 4. `TaskbarCompositionEngine`: `ACCENT_ENABLE_BLURBEHIND` and
//!    `ACCENT_ENABLE_ACRYLICBLURBEHIND` ABGR color tinting, dynamic
//!    transparency, unboxed pinned icons, radial dominant-icon-color
//!    hot-tracking glow, and multi-window stack tabs.
//!
//! Pure Rust (`core` + `alloc` only, zero `std::` imports, `#![forbid(unsafe_code)]`).

extern crate alloc;

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Core Geometry & Color Primitives
// ============================================================================

/// Integer rectangle in desktop coordinates (origin top-left).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RectI32 {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl RectI32 {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub const fn right(self) -> i32 {
        self.x + self.width
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.height
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// 8-bit straight RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba8 {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba8 {
    pub const TRANSPARENT: Self = Self::new(0, 0, 0, 0);
    pub const WHITE: Self = Self::new(255, 255, 255, 255);
    pub const BLACK: Self = Self::new(0, 0, 0, 255);

    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    /// Decode Win32 `ACCENT_POLICY.GradientColor` (`0xAABBGGRR` ABGR layout).
    pub const fn from_win32_abgr(abgr: u32) -> Self {
        Self {
            r: (abgr & 0xFF) as u8,
            g: ((abgr >> 8) & 0xFF) as u8,
            b: ((abgr >> 16) & 0xFF) as u8,
            a: ((abgr >> 24) & 0xFF) as u8,
        }
    }

    /// Encode to Win32 `ACCENT_POLICY.GradientColor` (`0xAABBGGRR` ABGR layout).
    pub const fn to_win32_abgr(self) -> u32 {
        (self.r as u32)
            | ((self.g as u32) << 8)
            | ((self.b as u32) << 16)
            | ((self.a as u32) << 24)
    }

    /// Return a copy with its alpha scaled by `factor` in `0.0..=1.0`.
    pub fn scale_alpha(self, factor: f32) -> Self {
        let clamped = clamp_unit(factor);
        let a = ((self.a as f32) * clamped + 0.5) as u8;
        Self {
            r: self.r,
            g: self.g,
            b: self.b,
            a,
        }
    }

    /// Linearly interpolate between `self` and `other` at `t` in `0.0..=1.0`.
    pub fn lerp(self, other: Self, t: f32) -> Self {
        let u = clamp_unit(t);
        Self {
            r: lerp_u8(self.r, other.r, u),
            g: lerp_u8(self.g, other.g, u),
            b: lerp_u8(self.b, other.b, u),
            a: lerp_u8(self.a, other.a, u),
        }
    }
}

#[inline]
pub fn clamp_unit(v: f32) -> f32 {
    if v <= 0.0 {
        0.0
    } else if v >= 1.0 {
        1.0
    } else {
        v
    }
}

#[inline]
pub fn lerp_f32(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * clamp_unit(t)
}

#[inline]
pub fn lerp_u8(a: u8, b: u8, t: f32) -> u8 {
    let v = lerp_f32(a as f32, b as f32, t) + 0.5;
    if v <= 0.0 {
        0
    } else if v >= 255.0 {
        255
    } else {
        v as u8
    }
}

// ============================================================================
// 1. BufferedAnimation<T> (UxTheme BeginBufferedAnimation / BP_ANIMATIONSTYLE_LINEAR)
// ============================================================================

/// UxTheme `BP_ANIMATIONSTYLE` constants.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum BpAnimationStyle {
    /// `BPAS_NONE` (0): no interpolation; snaps directly to target state.
    None = 0,
    /// `BPAS_LINEAR` (1): linear alpha crossfade between source and target buffers.
    Linear = 1,
}

/// 1:1 port of UxTheme `BeginBufferedAnimation` / `BP_ANIMATIONSTYLE_LINEAR`.
///
/// Used across StartAllBack for Start Orb hover crossfades, Start Menu MFU and
/// Places hover glass pills, User Picture frame swaps, and TaskBand hot-tracking.
/// Holds no heap allocations and advances in place via `tick(dt_ms)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BufferedAnimation<T: Copy + PartialEq> {
    from_state: T,
    to_state: T,
    elapsed_ms: u32,
    duration_ms: u32,
    style: BpAnimationStyle,
    active: bool,
}

impl<T: Copy + PartialEq> BufferedAnimation<T> {
    /// Create a settled animation at `initial_state`.
    pub const fn new(initial_state: T) -> Self {
        Self {
            from_state: initial_state,
            to_state: initial_state,
            elapsed_ms: 0,
            duration_ms: 0,
            style: BpAnimationStyle::Linear,
            active: false,
        }
    }

    /// Create a settled animation with an explicit `BpAnimationStyle`.
    pub const fn with_style(initial_state: T, style: BpAnimationStyle) -> Self {
        Self {
            from_state: initial_state,
            to_state: initial_state,
            elapsed_ms: 0,
            duration_ms: 0,
            style,
            active: false,
        }
    }

    pub const fn from_state(&self) -> T {
        self.from_state
    }

    pub const fn to_state(&self) -> T {
        self.to_state
    }

    pub const fn elapsed_ms(&self) -> u32 {
        self.elapsed_ms
    }

    pub const fn duration_ms(&self) -> u32 {
        self.duration_ms
    }

    pub const fn style(&self) -> BpAnimationStyle {
        self.style
    }

    pub const fn is_active(&self) -> bool {
        self.active
    }

    /// Snap immediately to `state` with zero transition duration.
    pub fn snap(&mut self, state: T) {
        self.from_state = state;
        self.to_state = state;
        self.elapsed_ms = 0;
        self.duration_ms = 0;
        self.active = false;
    }

    /// Begin a buffered transition to `next_state` over `duration_ms`.
    ///
    /// If `next_state` reverses an in-flight transition back to `from_state`,
    /// elapsed time is mirrored from the current visual alpha so rapid pointer
    /// enter/leave events never snap or flicker.
    pub fn transition_to(&mut self, next_state: T, duration_ms: u32) {
        if next_state == self.to_state {
            return;
        }
        if duration_ms == 0 || matches!(self.style, BpAnimationStyle::None) {
            self.snap(next_state);
            return;
        }
        if self.active && next_state == self.from_state {
            // Preserve current blend fraction when reversing mid-flight.
            let current_alpha = self.alpha();
            let reversed_alpha = 1.0 - current_alpha;
            self.from_state = self.to_state;
            self.to_state = next_state;
            self.duration_ms = duration_ms;
            self.elapsed_ms = ((duration_ms as f32) * reversed_alpha + 0.5) as u32;
            if self.elapsed_ms >= self.duration_ms {
                self.snap(next_state);
            } else {
                self.active = true;
            }
            return;
        }

        // Start a new crossfade from the visually dominant current state.
        let origin = if self.active && self.alpha() < 0.5 {
            self.from_state
        } else {
            self.to_state
        };
        self.from_state = origin;
        self.to_state = next_state;
        self.elapsed_ms = 0;
        self.duration_ms = duration_ms;
        self.active = true;
    }

    /// Linear blend factor in `0.0..=1.0` for `to_state`.
    ///
    /// When settled (`!active` or `duration_ms == 0`), returns `1.0`.
    pub fn alpha(&self) -> f32 {
        if !self.active || self.duration_ms == 0 {
            return 1.0;
        }
        clamp_unit((self.elapsed_ms as f32) / (self.duration_ms as f32))
    }

    /// Complementary blend factor `1.0 - alpha()` for `from_state`.
    pub fn from_alpha(&self) -> f32 {
        1.0 - self.alpha()
    }

    /// Quantized 8-bit alpha (`0..=255`) for `to_state`.
    pub fn alpha_u8(&self) -> u8 {
        lerp_u8(0, 255, self.alpha())
    }

    /// Advance the animation by `dt_ms` milliseconds without heap allocation.
    ///
    /// Returns `true` if the animation advanced (including the final settling
    /// tick so the compositor paints the final frame), and `false` once idle.
    pub fn tick(&mut self, dt_ms: u32) -> bool {
        if !self.active {
            return false;
        }
        if dt_ms == 0 {
            return true;
        }
        self.elapsed_ms = self.elapsed_ms.saturating_add(dt_ms);
        if self.elapsed_ms >= self.duration_ms {
            self.from_state = self.to_state;
            self.elapsed_ms = self.duration_ms;
            self.active = false;
        }
        true
    }
}

/// Binary hover state used by Start Menu items and TaskBand pills.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HoverState {
    Idle,
    Hovered,
}

impl HoverState {
    /// Target glow/pill intensity (`0.0` for `Idle`, `1.0` for `Hovered`).
    pub const fn intensity(self) -> f32 {
        match self {
            Self::Idle => 0.0,
            Self::Hovered => 1.0,
        }
    }
}

/// Compute effective hover pill opacity in `0.0..=1.0` from a `BufferedAnimation<HoverState>`.
pub fn hover_intensity(anim: &BufferedAnimation<HoverState>) -> f32 {
    lerp_f32(
        anim.from_state().intensity(),
        anim.to_state().intensity(),
        anim.alpha(),
    )
}

// ============================================================================
// 2. StartOrbController (3-State Vertical Strip + 180 ms Fade + Protrusion)
// ============================================================================

/// StartAllBack Start Orb hover crossfade duration in milliseconds.
pub const ORB_HOVER_FADE_MS: u32 = 180;

/// Three-state vertical strip index matching `Windows 7.orb` and `start-orb-*.png`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum OrbState {
    /// Top frame (index 0): resting Start Orb.
    Normal = 0,
    /// Middle frame (index 1): pointer hover / hot glow.
    Hot = 1,
    /// Bottom frame (index 2): pressed or Start Menu open.
    Pressed = 2,
}

impl OrbState {
    pub const fn strip_index(self) -> i32 {
        self as i32
    }
}

/// Metadata for a 3-state vertical Start Orb sprite strip.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OrbStripSpec {
    pub asset_name: &'static str,
    pub frame_width: i32,
    pub frame_height: i32,
    /// Pixels the orb protrudes above `taskbar_y` (`orb_y = taskbar_y - protrude_px`).
    pub protrude_px: i32,
    /// Horizontal offset from the left edge of the taskbar.
    pub left_inset_px: i32,
}

impl OrbStripSpec {
    /// Classic Windows 7 / StartAllBack `Windows 7.orb` 54x54 vertical strip
    /// protruding 7 px above a 40 px taskbar.
    pub const WIN7_DEFAULT: Self = Self {
        asset_name: "Windows 7.orb",
        frame_width: 54,
        frame_height: 54,
        protrude_px: 7,
        left_inset_px: 0,
    };

    /// Total pixel height of the 3-frame vertical strip image.
    pub const fn total_strip_height(self) -> i32 {
        self.frame_height * 3
    }

    /// Source sub-rectangle inside the vertical strip for `state`.
    pub const fn frame_src_rect(self, state: OrbState) -> RectI32 {
        RectI32::new(
            0,
            state.strip_index() * self.frame_height,
            self.frame_width,
            self.frame_height,
        )
    }

    /// Destination rectangle in desktop coordinates, protruding above `taskbar_y`.
    pub const fn dest_rect(self, taskbar_x: i32, taskbar_y: i32) -> RectI32 {
        RectI32::new(
            taskbar_x + self.left_inset_px,
            taskbar_y - self.protrude_px,
            self.frame_width,
            self.frame_height,
        )
    }
}

/// Visual parameters for the Windows 7 Start Orb gloss crescent, subtle outer cyan glow,
/// and centered 4-color Windows flag emblem across Normal / Hot / Pressed states.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OrbGlossProfile {
    /// Upper elliptical gloss crescent peak opacity (`0.0..=1.0`).
    pub top_gloss_alpha: f32,
    /// Subtle outer radial cyan glow radius in pixels beyond the orb rim.
    pub outer_glow_radius_px: i32,
    /// Subtle outer radial cyan glow peak opacity (`0.0..=1.0`).
    pub outer_glow_alpha: f32,
    /// Outer glow tint color (`#48D0FF`).
    pub outer_glow_color: Rgba8,
    /// Centered 4-color Windows flag bounding box inside `dest_rect`.
    pub flag_rect: RectI32,
}

impl OrbState {
    /// Returns `(top_gloss_alpha, outer_glow_radius_px, outer_glow_alpha)` for this orb state.
    pub const fn gloss_metrics(self) -> (f32, i32, f32) {
        match self {
            Self::Normal => (0.52, 3, 0.24),
            Self::Hot => (0.68, 5, 0.54),
            Self::Pressed => (0.76, 6, 0.68),
        }
    }
}

/// Compositor snapshot for painting the Start Orb with buffered crossfade.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OrbRenderFrame {
    pub asset_name: &'static str,
    pub dest_rect: RectI32,
    pub from_state: OrbState,
    pub from_src_rect: RectI32,
    pub from_alpha: f32,
    pub to_state: OrbState,
    pub to_src_rect: RectI32,
    pub to_alpha: f32,
}

impl OrbRenderFrame {
    /// Computes blended gloss crescent, outer hover/open glow, and exact centered
    /// 4-color Windows flag rectangle for this crossfade frame.
    pub fn gloss_profile(&self) -> OrbGlossProfile {
        let (fg, fr, fa) = self.from_state.gloss_metrics();
        let (tg, tr, ta) = self.to_state.gloss_metrics();
        let w_from = clamp_unit(self.from_alpha);
        let w_to = clamp_unit(self.to_alpha);
        let denom = (w_from + w_to).max(0.0001);
        let top_gloss_alpha = clamp_unit((fg * w_from + tg * w_to) / denom);
        let outer_glow_radius_px =
            ((fr as f32 * w_from + tr as f32 * w_to) / denom).round() as i32;
        let outer_glow_alpha = clamp_unit((fa * w_from + ta * w_to) / denom);

        // Center the 4-color flag cleanly inside the orb circle (even symmetry around orb center).
        let flag_size = ((self.dest_rect.width.min(self.dest_rect.height) * 14) / 54).max(10);
        let flag_x = self.dest_rect.x + (self.dest_rect.width - flag_size) / 2;
        let flag_y = self.dest_rect.y + (self.dest_rect.height - flag_size) / 2;
        OrbGlossProfile {
            top_gloss_alpha,
            outer_glow_radius_px,
            outer_glow_alpha,
            outer_glow_color: Rgba8::new(0x48, 0xD0, 0xFF, (outer_glow_alpha * 255.0).round() as u8),
            flag_rect: RectI32::new(flag_x, flag_y, flag_size, flag_size),
        }
    }
}

/// Start Orb state machine with 180 ms hover crossfade, instant press,
/// and exact vertical protrusion above the taskbar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartOrbController {
    spec: OrbStripSpec,
    anim: BufferedAnimation<OrbState>,
    hovered: bool,
    pointer_down: bool,
    menu_open: bool,
}

impl StartOrbController {
    pub const fn new(spec: OrbStripSpec) -> Self {
        Self {
            spec,
            anim: BufferedAnimation::new(OrbState::Normal),
            hovered: false,
            pointer_down: false,
            menu_open: false,
        }
    }

    pub const fn win7_default() -> Self {
        Self::new(OrbStripSpec::WIN7_DEFAULT)
    }

    pub const fn spec(&self) -> OrbStripSpec {
        self.spec
    }

    pub const fn animation(&self) -> &BufferedAnimation<OrbState> {
        &self.anim
    }

    pub const fn is_hovered(&self) -> bool {
        self.hovered
    }

    pub const fn is_menu_open(&self) -> bool {
        self.menu_open
    }

    /// Exact destination rectangle with `orb_y = taskbar_y - protrude_px`.
    pub const fn dest_rect(&self, taskbar_x: i32, taskbar_y: i32) -> RectI32 {
        self.spec.dest_rect(taskbar_x, taskbar_y)
    }

    /// Hit-test desktop coordinates against the protruding orb bounds.
    pub const fn hit_test(&self, px: i32, py: i32, taskbar_x: i32, taskbar_y: i32) -> bool {
        self.dest_rect(taskbar_x, taskbar_y).contains(px, py)
    }

    fn desired_state(&self) -> OrbState {
        if self.menu_open || self.pointer_down {
            OrbState::Pressed
        } else if self.hovered {
            OrbState::Hot
        } else {
            OrbState::Normal
        }
    }

    fn sync_state(&mut self) {
        let target = self.desired_state();
        match target {
            // Press is always instant (0 ms) for crisp click feedback.
            OrbState::Pressed => self.anim.snap(OrbState::Pressed),
            // Hover enter/leave and menu-close release crossfade over 180 ms.
            OrbState::Hot | OrbState::Normal => {
                self.anim.transition_to(target, ORB_HOVER_FADE_MS);
            }
        }
    }

    pub fn on_pointer_enter(&mut self) {
        self.hovered = true;
        self.sync_state();
    }

    pub fn on_pointer_leave(&mut self) {
        self.hovered = false;
        self.pointer_down = false;
        self.sync_state();
    }

    pub fn on_pointer_down(&mut self) {
        self.pointer_down = true;
        self.sync_state();
    }

    pub fn on_pointer_up(&mut self, still_inside: bool) {
        self.pointer_down = false;
        self.hovered = still_inside;
        self.sync_state();
    }

    pub fn set_menu_open(&mut self, open: bool) {
        self.menu_open = open;
        self.sync_state();
    }

    pub fn tick(&mut self, dt_ms: u32) -> bool {
        self.anim.tick(dt_ms)
    }

    /// Build the compositor render frame for the orb at `(taskbar_x, taskbar_y)`.
    pub fn render_frame(&self, taskbar_x: i32, taskbar_y: i32) -> OrbRenderFrame {
        let from_state = self.anim.from_state();
        let to_state = self.anim.to_state();
        OrbRenderFrame {
            asset_name: self.spec.asset_name,
            dest_rect: self.spec.dest_rect(taskbar_x, taskbar_y),
            from_state,
            from_src_rect: self.spec.frame_src_rect(from_state),
            from_alpha: self.anim.from_alpha(),
            to_state,
            to_src_rect: self.spec.frame_src_rect(to_state),
            to_alpha: self.anim.alpha(),
        }
    }
}

// ============================================================================
// 3. Win7StartMenuEngine (StartAllBack Remastered 7 Model)
// ============================================================================

/// MFU / Places hover pill fade-in duration in milliseconds.
pub const START_MENU_HOVER_IN_MS: u32 = 90;
/// MFU / Places hover pill fade-out duration in milliseconds.
pub const START_MENU_HOVER_OUT_MS: u32 = 140;
/// Top-right 48x48 UserPicture frame crossfade duration in milliseconds.
pub const USER_PICTURE_FADE_MS: u32 = 200;
/// Start Menu open/close opacity transition durations in milliseconds.
pub const START_MENU_OPEN_FADE_MS: u32 = 150;
pub const START_MENU_CLOSE_FADE_MS: u32 = 120;

/// Left-pane typography specification (single-line regular Segoe UI).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartMenuFontSpec {
    pub family: &'static str,
    pub size_px: u16,
    pub weight: u16,
    pub single_line: bool,
}

impl StartMenuFontSpec {
    pub const SEGOE_UI_REGULAR: Self = Self {
        family: "Segoe UI",
        size_px: 12,
        weight: 400,
        single_line: true,
    };
}

/// Aero sky-blue glass pill colors modulated by the hover animation alpha.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AeroGlassPillVisual {
    pub border_outer: Rgba8,
    pub border_inner: Rgba8,
    pub fill_top: Rgba8,
    pub fill_bottom: Rgba8,
    pub corner_radius_px: u8,
}

impl AeroGlassPillVisual {
    /// Windows 7 Aero sky-blue hover glass pill for white MFU items.
    pub fn mfu_sky_blue(intensity: f32) -> Self {
        let t = clamp_unit(intensity);
        Self {
            border_outer: Rgba8::new(125, 162, 206, 235).scale_alpha(t),
            border_inner: Rgba8::new(235, 244, 253, 210).scale_alpha(t),
            fill_top: Rgba8::new(220, 236, 252, 220).scale_alpha(t),
            fill_bottom: Rgba8::new(193, 220, 252, 235).scale_alpha(t),
            corner_radius_px: 3,
        }
    }

    /// Windows 7 dark Aero glass hover pill for right-pane Places items.
    pub fn places_dark_glass(intensity: f32) -> Self {
        let t = clamp_unit(intensity);
        Self {
            border_outer: Rgba8::new(255, 255, 255, 130).scale_alpha(t),
            border_inner: Rgba8::new(255, 255, 255, 70).scale_alpha(t),
            fill_top: Rgba8::new(255, 255, 255, 85).scale_alpha(t),
            fill_bottom: Rgba8::new(180, 215, 255, 55).scale_alpha(t),
            corner_radius_px: 3,
        }
    }
}

/// Windows 7 Aero Glass window frame reflection bands and inner 1px white highlight border.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AeroGlassFrameSpec {
    pub outer_border: Rgba8,
    pub inner_white_highlight: Rgba8,
    pub primary_reflection_alpha: u8,
    pub secondary_reflection_alpha: u8,
    pub top_gloss_shelf_alpha: u8,
}

impl AeroGlassFrameSpec {
    /// Active Windows 7 Aero Glass frame: crisp inner 1px white highlight border
    /// and pronounced diagonal DWM reflection ribbons.
    pub const ACTIVE: Self = Self {
        outer_border: Rgba8::new(0x1D, 0x35, 0x4D, 0xE6),
        inner_white_highlight: Rgba8::new(0xFF, 0xFF, 0xFF, 0xC8),
        primary_reflection_alpha: 0x32,
        secondary_reflection_alpha: 0x1A,
        top_gloss_shelf_alpha: 0x22,
    };

    /// Inactive Windows 7 Aero Glass frame: softer inner rim and muted diagonal reflections.
    pub const INACTIVE: Self = Self {
        outer_border: Rgba8::new(0x4A, 0x60, 0x76, 0xB8),
        inner_white_highlight: Rgba8::new(0xFF, 0xFF, 0xFF, 0x70),
        primary_reflection_alpha: 0x18,
        secondary_reflection_alpha: 0x0C,
        top_gloss_shelf_alpha: 0x10,
    };
}

/// Left-pane MFU (Most Frequently Used), All Programs, or CPL entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MfuItem {
    pub id: String,
    pub label: String,
    pub icon_id: String,
    pub pinned: bool,
    pub pinned_to_taskbar: bool,
    pub is_cpl: bool,
    pub launch_target: String,
    pub has_jump_list: bool,
    pub hover_anim: BufferedAnimation<HoverState>,
}

impl MfuItem {
    pub fn new(id: &str, label: &str, icon_id: &str, pinned: bool, has_jump_list: bool) -> Self {
        Self {
            id: String::from(id),
            label: String::from(label),
            icon_id: String::from(icon_id),
            pinned,
            pinned_to_taskbar: pinned,
            is_cpl: false,
            launch_target: String::from(id),
            has_jump_list,
            hover_anim: BufferedAnimation::new(HoverState::Idle),
        }
    }

    /// Creates a Control Panel (`.cpl`) searchable entry.
    pub fn cpl(id: &str, label: &str, icon_id: &str, launch_target: &str) -> Self {
        Self {
            id: String::from(id),
            label: String::from(label),
            icon_id: String::from(icon_id),
            pinned: false,
            pinned_to_taskbar: false,
            is_cpl: true,
            launch_target: String::from(launch_target),
            has_jump_list: false,
            hover_anim: BufferedAnimation::new(HoverState::Idle),
        }
    }

    pub fn with_launch_target(mut self, target: &str) -> Self {
        self.launch_target = String::from(target);
        self
    }

    pub fn hover_pill(&self) -> AeroGlassPillVisual {
        AeroGlassPillVisual::mfu_sky_blue(hover_intensity(&self.hover_anim))
    }
}

/// Cascading submenu folder inside All Programs (e.g. `Accessories`, `Games`,
/// `System Tools`, `Administrative Tools`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AllProgramsSubmenu {
    pub name: String,
    pub submenus: Vec<AllProgramsSubmenu>,
    pub items: Vec<MfuItem>,
}

impl AllProgramsSubmenu {
    pub fn new(name: &str, submenus: Vec<AllProgramsSubmenu>, items: Vec<MfuItem>) -> Self {
        Self {
            name: String::from(name),
            submenus,
            items,
        }
    }

    fn collect_items<'a>(&'a self, out: &mut Vec<&'a MfuItem>) {
        for item in &self.items {
            out.push(item);
        }
        for sub in &self.submenus {
            sub.collect_items(out);
        }
    }
}

fn default_win7_all_programs_submenus() -> Vec<AllProgramsSubmenu> {
    let make_system_tools = || {
        AllProgramsSubmenu::new(
            "System Tools",
            Vec::new(),
            vec![
                MfuItem::new("cleanmgr", "Disk Cleanup", "app-cleanmgr", false, false)
                    .with_launch_target("cleanmgr.exe"),
                MfuItem::new("dfrgui", "Disk Defragmenter", "app-defrag", false, false)
                    .with_launch_target("dfrgui.exe"),
                MfuItem::new("msinfo32", "System Information", "app-msinfo", false, false)
                    .with_launch_target("msinfo32.exe"),
                MfuItem::new("rstrui", "System Restore", "app-rstrui", false, false)
                    .with_launch_target("rstrui.exe"),
                MfuItem::new("charmap", "Character Map", "app-charmap", false, false)
                    .with_launch_target("charmap.exe"),
            ],
        )
    };

    vec![
        AllProgramsSubmenu::new(
            "Accessories",
            vec![make_system_tools()],
            vec![
                MfuItem::new("notepad", "Notepad", "app-notepad", false, true)
                    .with_launch_target("notepad.exe"),
                MfuItem::new("calc", "Calculator", "app-calc", false, false)
                    .with_launch_target("calc.exe"),
                MfuItem::new("paint", "Paint", "app-paint", false, true)
                    .with_launch_target("mspaint.exe"),
                MfuItem::new("wordpad", "WordPad", "app-wordpad", false, false)
                    .with_launch_target("wordpad.exe"),
                MfuItem::new("cmd", "Command Prompt", "app-cmd", false, false)
                    .with_launch_target("cmd.exe"),
                MfuItem::new("snip", "Snipping Tool", "app-snipping", false, false)
                    .with_launch_target("SnippingTool.exe"),
            ],
        ),
        AllProgramsSubmenu::new(
            "Games",
            Vec::new(),
            vec![
                MfuItem::new("sol", "Solitaire", "app-solitaire", false, false)
                    .with_launch_target("sol.exe"),
                MfuItem::new("winmine", "Minesweeper", "app-minesweeper", false, false)
                    .with_launch_target("winmine.exe"),
                MfuItem::new("freecell", "FreeCell", "app-freecell", false, false)
                    .with_launch_target("freecell.exe"),
                MfuItem::new("spider", "Spider Solitaire", "app-spider", false, false)
                    .with_launch_target("spider.exe"),
                MfuItem::new("hearts", "Hearts", "app-hearts", false, false)
                    .with_launch_target("mshearts.exe"),
            ],
        ),
        make_system_tools(),
        AllProgramsSubmenu::new(
            "Administrative Tools",
            Vec::new(),
            vec![
                MfuItem::new("compmgmt", "Computer Management", "app-compmgmt", false, false)
                    .with_launch_target("compmgmt.msc"),
                MfuItem::new("eventvwr", "Event Viewer", "app-eventvwr", false, false)
                    .with_launch_target("eventvwr.msc"),
                MfuItem::new("services", "Services", "app-services", false, false)
                    .with_launch_target("services.msc"),
                MfuItem::new("secpol", "Local Security Policy", "app-secpol", false, false)
                    .with_launch_target("secpol.msc"),
                MfuItem::new("perfmon", "Performance Monitor", "app-perfmon", false, false)
                    .with_launch_target("perfmon.msc"),
            ],
        ),
    ]
}

fn default_win7_cpl_items() -> Vec<MfuItem> {
    vec![
        MfuItem::cpl("desk.cpl", "Display", "cpl-display", "desk.cpl"),
        MfuItem::cpl("ncpa.cpl", "Network Connections", "cpl-network", "ncpa.cpl"),
        MfuItem::cpl("sysdm.cpl", "System Properties", "cpl-system", "sysdm.cpl"),
        MfuItem::cpl("appwiz.cpl", "Programs and Features", "cpl-programs", "appwiz.cpl"),
        MfuItem::cpl("mmsys.cpl", "Sound", "cpl-sound", "mmsys.cpl"),
        MfuItem::cpl("powercfg.cpl", "Power Options", "cpl-power", "powercfg.cpl"),
        MfuItem::cpl("timedate.cpl", "Date and Time", "cpl-datetime", "timedate.cpl"),
        MfuItem::cpl("nusrmgr.cpl", "User Accounts", "cpl-users", "nusrmgr.cpl"),
    ]
}

/// Left pane display mode (`MfuList`, `AllPrograms`, or live `SearchResults`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeftPaneMode {
    MfuList,
    AllPrograms,
    SearchResults,
}

/// Canonical right-pane Places items in StartAllBack Remastered 7 order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaceId {
    DarcyReed,
    Documents,
    Pictures,
    Music,
    Games,
    Computer,
    ControlPanel,
    DevicesAndPrinters,
    DefaultPrograms,
    HelpAndSupport,
}

impl PlaceId {
    pub const fn label(self) -> &'static str {
        match self {
            Self::DarcyReed => "Darcy Reed",
            Self::Documents => "Documents",
            Self::Pictures => "Pictures",
            Self::Music => "Music",
            Self::Games => "Games",
            Self::Computer => "Computer",
            Self::ControlPanel => "Control Panel",
            Self::DevicesAndPrinters => "Devices and Printers",
            Self::DefaultPrograms => "Default Programs",
            Self::HelpAndSupport => "Help and Support",
        }
    }

    pub const fn icon_id(self) -> &'static str {
        match self {
            Self::DarcyReed => "user-darcy-reed",
            Self::Documents => "place-documents",
            Self::Pictures => "place-pictures",
            Self::Music => "place-music",
            Self::Games => "place-games",
            Self::Computer => "place-computer",
            Self::ControlPanel => "place-control-panel",
            Self::DevicesAndPrinters => "place-devices-printers",
            Self::DefaultPrograms => "place-default-programs",
            Self::HelpAndSupport => "place-help-support",
        }
    }

    pub const fn has_separator_after(self) -> bool {
        matches!(self, Self::Games | Self::Computer)
    }

    /// Exact 10-item Remastered 7 right-pane Places list.
    pub const ALL: [PlaceId; 10] = [
        Self::DarcyReed,
        Self::Documents,
        Self::Pictures,
        Self::Music,
        Self::Games,
        Self::Computer,
        Self::ControlPanel,
        Self::DevicesAndPrinters,
        Self::DefaultPrograms,
        Self::HelpAndSupport,
    ];
}

/// Right-pane Places item with its own buffered hover pill animation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlaceItem {
    pub id: PlaceId,
    pub hover_anim: BufferedAnimation<HoverState>,
}

impl PlaceItem {
    pub const fn new(id: PlaceId) -> Self {
        Self {
            id,
            hover_anim: BufferedAnimation::new(HoverState::Idle),
        }
    }

    pub fn hover_pill(&self) -> AeroGlassPillVisual {
        AeroGlassPillVisual::places_dark_glass(hover_intensity(&self.hover_anim))
    }
}

/// Power action bound to the `Shut down` split button.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PowerAction {
    ShutDown,
    SwitchUser,
    LogOff,
    Lock,
    Restart,
    Sleep,
    Hibernate,
}

impl PowerAction {
    pub const fn label(self) -> &'static str {
        match self {
            Self::ShutDown => "Shut down",
            Self::SwitchUser => "Switch user",
            Self::LogOff => "Log off",
            Self::Lock => "Lock",
            Self::Restart => "Restart",
            Self::Sleep => "Sleep",
            Self::Hibernate => "Hibernate",
        }
    }
}

/// `Shut down` split button state (primary button + right chevron flyout).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShutdownSplitButton {
    pub default_action: PowerAction,
    pub primary_hover: BufferedAnimation<HoverState>,
    pub chevron_hover: BufferedAnimation<HoverState>,
    pub flyout_open: bool,
}

impl ShutdownSplitButton {
    pub const fn new() -> Self {
        Self {
            default_action: PowerAction::ShutDown,
            primary_hover: BufferedAnimation::new(HoverState::Idle),
            chevron_hover: BufferedAnimation::new(HoverState::Idle),
            flyout_open: false,
        }
    }

    pub fn set_primary_hovered(&mut self, hovered: bool) {
        let (target, ms) = if hovered {
            (HoverState::Hovered, START_MENU_HOVER_IN_MS)
        } else {
            (HoverState::Idle, START_MENU_HOVER_OUT_MS)
        };
        self.primary_hover.transition_to(target, ms);
    }

    pub fn set_chevron_hovered(&mut self, hovered: bool) {
        let (target, ms) = if hovered {
            (HoverState::Hovered, START_MENU_HOVER_IN_MS)
        } else {
            (HoverState::Idle, START_MENU_HOVER_OUT_MS)
        };
        self.chevron_hover.transition_to(target, ms);
    }

    pub fn toggle_flyout(&mut self) {
        self.flyout_open = !self.flyout_open;
    }

    pub fn tick(&mut self, dt_ms: u32) -> bool {
        let a = self.primary_hover.tick(dt_ms);
        let b = self.chevron_hover.tick(dt_ms);
        a || b
    }
}

impl Default for ShutdownSplitButton {
    fn default() -> Self {
        Self::new()
    }
}

/// Target displayed inside the glossy 48x48 top-right `UserPicture` glass frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UserPictureTarget {
    /// Default Darcy Reed user avatar.
    DarcyReedAvatar,
    /// Dynamic icon for the currently hovered right-pane Place item.
    PlaceIcon(PlaceId),
}

impl UserPictureTarget {
    pub const fn asset_id(self) -> &'static str {
        match self {
            Self::DarcyReedAvatar => "avatar-darcy-reed-48",
            Self::PlaceIcon(place) => place.icon_id(),
        }
    }
}

/// Render state for the glossy 48x48 top-right `UserPicture` glass frame.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct UserPictureRenderState {
    pub frame_rect: RectI32,
    pub inner_icon_rect: RectI32,
    pub from_target: UserPictureTarget,
    pub from_alpha: f32,
    pub to_target: UserPictureTarget,
    pub to_alpha: f32,
}

/// Start Menu visibility state for buffered open/close transitions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuOpenState {
    Closed,
    Open,
}

/// Geometry layout for the Remastered 7 Start Menu anchored above `taskbar_y`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartMenuLayout {
    pub outer_rect: RectI32,
    /// Flush drop shadow strictly above `taskbar_y` (`shadow_rect.bottom() == taskbar_y`).
    pub shadow_rect: RectI32,
    pub left_pane_rect: RectI32,
    pub right_pane_rect: RectI32,
    pub all_programs_rect: RectI32,
    pub search_box_rect: RectI32,
    pub user_picture_frame_rect: RectI32,
    pub user_picture_inner_rect: RectI32,
    pub shutdown_primary_rect: RectI32,
    pub shutdown_chevron_rect: RectI32,
}

/// Layout configuration for `Win7StartMenuEngine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartMenuMetrics {
    pub menu_width: i32,
    pub menu_height: i32,
    pub left_pane_width: i32,
    pub glass_border_px: i32,
    pub shadow_spread_px: i32,
    pub search_bar_height: i32,
    pub all_programs_height: i32,
    pub user_frame_size: i32,
    pub user_icon_size: i32,
    pub user_frame_protrude_px: i32,
    pub shutdown_button_width: i32,
    pub shutdown_chevron_width: i32,
    pub shutdown_button_height: i32,
}

impl StartMenuMetrics {
    pub const REMASTERED_7_DEFAULT: Self = Self {
        menu_width: 406,
        menu_height: 506,
        left_pane_width: 244,
        glass_border_px: 8,
        shadow_spread_px: 12,
        search_bar_height: 36,
        all_programs_height: 30,
        user_frame_size: 68,
        user_icon_size: 48,
        user_frame_protrude_px: 24,
        shutdown_button_width: 84,
        shutdown_chevron_width: 24,
        shutdown_button_height: 24,
    };
}

/// StartAllBack Remastered 7 Start Menu engine.
#[derive(Debug, Clone)]
pub struct Win7StartMenuEngine {
    metrics: StartMenuMetrics,
    font_spec: StartMenuFontSpec,
    open_anim: BufferedAnimation<MenuOpenState>,
    left_mode: LeftPaneMode,
    search_query: String,
    selected_search_index: Option<usize>,
    last_launched_id: Option<String>,
    mfu_items: Vec<MfuItem>,
    all_programs_items: Vec<MfuItem>,
    all_programs_submenus: Vec<AllProgramsSubmenu>,
    open_submenu_path: Vec<String>,
    cpl_items: Vec<MfuItem>,
    all_programs_hover: BufferedAnimation<HoverState>,
    places: [PlaceItem; 10],
    hovered_place: Option<PlaceId>,
    user_picture_anim: BufferedAnimation<UserPictureTarget>,
    profile_menu: crate::ported::start_menu_exact::profile_menu::ProfileMenuState,
    shutdown: ShutdownSplitButton,
}

impl Win7StartMenuEngine {
    /// Construct a Remastered 7 Start Menu with canonical right-pane Places
    /// and default left-pane MFU items.
    pub fn new(mfu_items: Vec<MfuItem>, all_programs_items: Vec<MfuItem>) -> Self {
        let places = [
            PlaceItem::new(PlaceId::DarcyReed),
            PlaceItem::new(PlaceId::Documents),
            PlaceItem::new(PlaceId::Pictures),
            PlaceItem::new(PlaceId::Music),
            PlaceItem::new(PlaceId::Games),
            PlaceItem::new(PlaceId::Computer),
            PlaceItem::new(PlaceId::ControlPanel),
            PlaceItem::new(PlaceId::DevicesAndPrinters),
            PlaceItem::new(PlaceId::DefaultPrograms),
            PlaceItem::new(PlaceId::HelpAndSupport),
        ];
        Self {
            metrics: StartMenuMetrics::REMASTERED_7_DEFAULT,
            font_spec: StartMenuFontSpec::SEGOE_UI_REGULAR,
            open_anim: BufferedAnimation::new(MenuOpenState::Closed),
            left_mode: LeftPaneMode::MfuList,
            search_query: String::new(),
            selected_search_index: None,
            last_launched_id: None,
            mfu_items,
            all_programs_items,
            all_programs_submenus: default_win7_all_programs_submenus(),
            open_submenu_path: Vec::new(),
            cpl_items: default_win7_cpl_items(),
            all_programs_hover: BufferedAnimation::new(HoverState::Idle),
            places,
            hovered_place: None,
            user_picture_anim: BufferedAnimation::new(UserPictureTarget::DarcyReedAvatar),
            profile_menu: crate::ported::start_menu_exact::profile_menu::ProfileMenuState::new(
                crate::ported::start_menu_exact::profile_menu::ProfileMenuEra::Win7Aero,
            ),
            shutdown: ShutdownSplitButton::new(),
        }
    }

    /// Create a default Remastered 7 Start Menu populated with representative inbox apps.
    pub fn with_default_items() -> Self {
        let mfu = vec![
            MfuItem::new("ie", "Internet Explorer", "app-ie", true, true)
                .with_launch_target("iexplore.exe"),
            MfuItem::new("explorer", "Windows Explorer", "app-explorer", true, true)
                .with_launch_target("explorer.exe"),
            MfuItem::new("notepad", "Notepad", "app-notepad", false, true)
                .with_launch_target("notepad.exe"),
            MfuItem::new("calc", "Calculator", "app-calc", false, false)
                .with_launch_target("calc.exe"),
            MfuItem::new("paint", "Paint", "app-paint", false, true)
                .with_launch_target("mspaint.exe"),
            MfuItem::new("cmd", "Command Prompt", "app-cmd", false, false)
                .with_launch_target("cmd.exe"),
            MfuItem::new("snip", "Snipping Tool", "app-snipping", false, false)
                .with_launch_target("SnippingTool.exe"),
        ];
        let all_programs = vec![
            MfuItem::new("accessories", "Accessories", "folder-group", false, false),
            MfuItem::new("games", "Games", "folder-games", false, false),
            MfuItem::new("system_tools", "System Tools", "folder-group", false, false),
            MfuItem::new(
                "administrative_tools",
                "Administrative Tools",
                "folder-group",
                false,
                false,
            ),
            MfuItem::new("maintenance", "Maintenance", "folder-group", false, false),
            MfuItem::new("startup", "Startup", "folder-group", false, false),
            MfuItem::new("wmp", "Windows Media Player", "app-wmp", false, false)
                .with_launch_target("wmplayer.exe"),
            MfuItem::new("wordpad", "WordPad", "app-wordpad", false, false)
                .with_launch_target("wordpad.exe"),
        ];
        Self::new(mfu, all_programs)
    }

    pub const fn metrics(&self) -> StartMenuMetrics {
        self.metrics
    }

    pub const fn font_spec(&self) -> StartMenuFontSpec {
        self.font_spec
    }

    pub const fn left_mode(&self) -> LeftPaneMode {
        self.left_mode
    }

    pub fn search_query(&self) -> &str {
        &self.search_query
    }

    pub fn mfu_items(&self) -> &[MfuItem] {
        &self.mfu_items
    }

    pub fn places(&self) -> &[PlaceItem; 10] {
        &self.places
    }

    pub const fn shutdown_button(&self) -> &ShutdownSplitButton {
        &self.shutdown
    }

    pub fn shutdown_button_mut(&mut self) -> &mut ShutdownSplitButton {
        &mut self.shutdown
    }

    pub const fn user_picture_anim(&self) -> &BufferedAnimation<UserPictureTarget> {
        &self.user_picture_anim
    }

    pub const fn is_open(&self) -> bool {
        matches!(self.open_anim.to_state(), MenuOpenState::Open)
    }

    pub fn open_opacity(&self) -> f32 {
        let from = if matches!(self.open_anim.from_state(), MenuOpenState::Open) {
            1.0
        } else {
            0.0
        };
        let to = if matches!(self.open_anim.to_state(), MenuOpenState::Open) {
            1.0
        } else {
            0.0
        };
        lerp_f32(from, to, self.open_anim.alpha())
    }

    pub fn open(&mut self) {
        self.open_anim
            .transition_to(MenuOpenState::Open, START_MENU_OPEN_FADE_MS);
    }

    pub fn close(&mut self) {
        self.open_anim
            .transition_to(MenuOpenState::Closed, START_MENU_CLOSE_FADE_MS);
        self.shutdown.flyout_open = false;
        self.profile_menu.close_menu();
        self.open_submenu_path.clear();
        self.leave_all_items();
    }

    /// Toggle between the default MFU list and the `All Programs` view.
    pub fn toggle_all_programs(&mut self) {
        self.search_query.clear();
        self.selected_search_index = None;
        self.open_submenu_path.clear();
        self.left_mode = match self.left_mode {
            LeftPaneMode::AllPrograms => LeftPaneMode::MfuList,
            LeftPaneMode::MfuList | LeftPaneMode::SearchResults => LeftPaneMode::AllPrograms,
        };
    }

    /// Update the live Search box query; non-empty queries switch the left pane
    /// to `LeftPaneMode::SearchResults` and highlight the top ranked match.
    pub fn set_search_query(&mut self, query: &str) {
        self.search_query.clear();
        self.search_query.push_str(query);
        self.open_submenu_path.clear();
        if self.search_query.trim().is_empty() {
            self.selected_search_index = None;
            if matches!(self.left_mode, LeftPaneMode::SearchResults) {
                self.left_mode = LeftPaneMode::MfuList;
            }
        } else {
            self.left_mode = LeftPaneMode::SearchResults;
            let count = self.visible_left_items().len();
            self.selected_search_index = if count > 0 { Some(0) } else { None };
        }
    }

    /// Return the currently visible left-pane items for the active mode or search query.
    ///
    /// In `SearchResults` mode, matches across MFU apps, All Programs, cascading
    /// submenu apps, and Control Panel applets (`.cpl`) are deduplicated by `id`
    /// and ranked with prefix matches strictly ahead of substring matches.
    pub fn visible_left_items(&self) -> Vec<&MfuItem> {
        match self.left_mode {
            LeftPaneMode::MfuList => {
                let mut pinned = Vec::new();
                let mut unpinned = Vec::new();
                for item in &self.mfu_items {
                    if item.pinned {
                        pinned.push(item);
                    } else {
                        unpinned.push(item);
                    }
                }
                pinned.extend(unpinned);
                pinned
            }
            LeftPaneMode::AllPrograms => self.all_programs_items.iter().collect(),
            LeftPaneMode::SearchResults => {
                let needle = self.search_query.trim().to_ascii_lowercase();
                if needle.is_empty() {
                    return Vec::new();
                }

                let mut candidates: Vec<&MfuItem> = Vec::new();
                let mut seen_ids: Vec<&str> = Vec::new();

                for item in self
                    .mfu_items
                    .iter()
                    .chain(self.all_programs_items.iter())
                    .chain(self.cpl_items.iter())
                {
                    if !seen_ids.iter().any(|id| id.eq_ignore_ascii_case(&item.id)) {
                        seen_ids.push(item.id.as_str());
                        candidates.push(item);
                    }
                }

                let mut submenu_items = Vec::new();
                for sub in &self.all_programs_submenus {
                    sub.collect_items(&mut submenu_items);
                }
                for item in submenu_items {
                    if !seen_ids.iter().any(|id| id.eq_ignore_ascii_case(&item.id)) {
                        seen_ids.push(item.id.as_str());
                        candidates.push(item);
                    }
                }

                let mut ranked: Vec<(
                    crate::ported::start_menu_exact::search::SearchMatchRank,
                    &MfuItem,
                )> = Vec::new();
                for item in candidates {
                    if let Some(rank) = crate::ported::start_menu_exact::search::rank_item_fields(
                        &item.id,
                        &item.label,
                        &item.launch_target,
                        &needle,
                    ) {
                        ranked.push((rank, item));
                    }
                }

                ranked.sort_by(|(ra, ia), (rb, ib)| {
                    ra.cmp(rb).then_with(|| {
                        ia.label
                            .to_ascii_lowercase()
                            .cmp(&ib.label.to_ascii_lowercase())
                    })
                });
                ranked.into_iter().map(|(_, item)| item).collect()
            }
        }
    }

    /// Returns the highlighted search result index (0 when live results exist).
    pub const fn selected_search_index(&self) -> Option<usize> {
        self.selected_search_index
    }

    /// Returns the currently highlighted search result item, if any.
    pub fn selected_search_item(&self) -> Option<&MfuItem> {
        if !matches!(self.left_mode, LeftPaneMode::SearchResults) {
            return None;
        }
        let idx = self.selected_search_index?;
        self.visible_left_items().get(idx).copied()
    }

    /// Moves live search highlight down by one row (Down arrow), wrapping cleanly.
    pub fn select_next_search_result(&mut self) -> Option<usize> {
        if !matches!(self.left_mode, LeftPaneMode::SearchResults) {
            return None;
        }
        let len = self.visible_left_items().len();
        if len == 0 {
            self.selected_search_index = None;
            return None;
        }
        let next = match self.selected_search_index {
            Some(i) => (i + 1) % len,
            None => 0,
        };
        self.selected_search_index = Some(next);
        self.selected_search_index
    }

    /// Moves live search highlight up by one row (Up arrow), wrapping cleanly.
    pub fn select_prev_search_result(&mut self) -> Option<usize> {
        if !matches!(self.left_mode, LeftPaneMode::SearchResults) {
            return None;
        }
        let len = self.visible_left_items().len();
        if len == 0 {
            self.selected_search_index = None;
            return None;
        }
        let prev = match self.selected_search_index {
            Some(0) | None => len - 1,
            Some(i) => i - 1,
        };
        self.selected_search_index = Some(prev);
        self.selected_search_index
    }

    /// Launches the highlighted live search result (Enter key) and closes the menu.
    pub fn launch_selected_search_result(&mut self) -> Option<String> {
        let target = self
            .selected_search_item()
            .map(|item| item.launch_target.clone())?;
        let id = self.selected_search_item().map(|item| item.id.clone());
        self.last_launched_id = id;
        self.close();
        Some(target)
    }

    /// Returns the ID of the most recently launched Start Menu item.
    pub fn last_launched_id(&self) -> Option<&str> {
        self.last_launched_id.as_deref()
    }

    /// Toggles Pin/Unpin to Start for `item_id` in the MFU list.
    pub fn toggle_pin_to_start(&mut self, item_id: &str) -> Option<bool> {
        let item = self
            .mfu_items
            .iter_mut()
            .find(|i| i.id.eq_ignore_ascii_case(item_id))?;
        item.pinned = !item.pinned;
        Some(item.pinned)
    }

    /// Toggles Pin/Unpin to Taskbar for `item_id` in the MFU list.
    pub fn toggle_pin_to_taskbar(&mut self, item_id: &str) -> Option<bool> {
        let item = self
            .mfu_items
            .iter_mut()
            .find(|i| i.id.eq_ignore_ascii_case(item_id))?;
        item.pinned_to_taskbar = !item.pinned_to_taskbar;
        Some(item.pinned_to_taskbar)
    }

    /// Toggles Pin/Unpin to Taskbar for `item_id` and synchronizes `taskbar`.
    pub fn toggle_pin_to_taskbar_with_bar(
        &mut self,
        item_id: &str,
        taskbar: &mut TaskbarCompositionEngine,
    ) -> Option<bool> {
        let (pinned, id, label) = {
            let item = self
                .mfu_items
                .iter_mut()
                .find(|i| i.id.eq_ignore_ascii_case(item_id))?;
            item.pinned_to_taskbar = !item.pinned_to_taskbar;
            (item.pinned_to_taskbar, item.id.clone(), item.label.clone())
        };
        if pinned {
            taskbar.pin_app(&id, &label, Rgba8::new(0x4A, 0x90, 0xE2, 0xFF));
        } else {
            taskbar.unpin_app(&id);
        }
        Some(pinned)
    }

    /// Returns the currently open All Programs cascading submenu path.
    pub fn open_submenu_path(&self) -> &[String] {
        &self.open_submenu_path
    }

    fn resolve_submenu(&self, path: &[String]) -> Option<&AllProgramsSubmenu> {
        let first = path.first()?;
        let mut current = self
            .all_programs_submenus
            .iter()
            .find(|s| s.name.eq_ignore_ascii_case(first))?;
        for seg in path.iter().skip(1) {
            current = current
                .submenus
                .iter()
                .find(|s| s.name.eq_ignore_ascii_case(seg))?;
        }
        Some(current)
    }

    /// Opens a cascading All Programs submenu (`Accessories`, `Games`,
    /// `System Tools`, `Administrative Tools`, or nested `Accessories` -> `System Tools`).
    pub fn open_submenu(&mut self, folder_name: &str) -> bool {
        self.left_mode = LeftPaneMode::AllPrograms;
        if self.open_submenu_path.is_empty() {
            if let Some(root) = self
                .all_programs_submenus
                .iter()
                .find(|s| s.name.eq_ignore_ascii_case(folder_name))
            {
                self.open_submenu_path.push(root.name.clone());
                return true;
            }
            return false;
        }

        if let Some(active) = self.resolve_submenu(&self.open_submenu_path) {
            if let Some(child) = active
                .submenus
                .iter()
                .find(|s| s.name.eq_ignore_ascii_case(folder_name))
            {
                let name = child.name.clone();
                self.open_submenu_path.push(name);
                return true;
            }
        }

        if let Some(root) = self
            .all_programs_submenus
            .iter()
            .find(|s| s.name.eq_ignore_ascii_case(folder_name))
        {
            self.open_submenu_path.clear();
            self.open_submenu_path.push(root.name.clone());
            return true;
        }

        false
    }

    /// Closes the innermost open cascading submenu.
    pub fn close_top_submenu(&mut self) -> Option<String> {
        self.open_submenu_path.pop()
    }

    /// Closes all open cascading submenus.
    pub fn close_all_submenus(&mut self) {
        self.open_submenu_path.clear();
    }

    /// Returns the items inside the currently active cascading submenu.
    pub fn active_submenu_items(&self) -> Vec<&MfuItem> {
        self.resolve_submenu(&self.open_submenu_path)
            .map(|sub| sub.items.iter().collect())
            .unwrap_or_default()
    }

    /// Returns the Darcy Reed user profile flyout state.
    pub const fn profile_menu(
        &self,
    ) -> &crate::ported::start_menu_exact::profile_menu::ProfileMenuState {
        &self.profile_menu
    }

    /// Toggles the Darcy Reed user profile flyout open or closed.
    pub fn toggle_profile_menu(&mut self) {
        self.profile_menu.toggle();
    }

    /// Triggers a Darcy Reed profile flyout action (`Change account settings`, `Lock`, `Sign out`).
    pub fn activate_profile_action(
        &mut self,
        action: crate::ported::start_menu_exact::profile_menu::ProfileMenuAction,
    ) -> crate::ported::start_menu_exact::profile_menu::ProfileMenuAction {
        let triggered = self.profile_menu.activate_action(action);
        self.close();
        triggered
    }

    /// Returns the most recently activated Darcy Reed profile flyout action.
    pub const fn last_profile_action(
        &self,
    ) -> Option<crate::ported::start_menu_exact::profile_menu::ProfileMenuAction> {
        self.profile_menu.last_action
    }

    /// Hover a specific left-pane MFU item by index (90 ms fade-in, others 140 ms fade-out).
    pub fn hover_mfu_index(&mut self, index: Option<usize>) {
        for (i, item) in self.mfu_items.iter_mut().enumerate() {
            if index == Some(i) {
                item.hover_anim
                    .transition_to(HoverState::Hovered, START_MENU_HOVER_IN_MS);
            } else {
                item.hover_anim
                    .transition_to(HoverState::Idle, START_MENU_HOVER_OUT_MS);
            }
        }
        if index.is_some() {
            self.all_programs_hover
                .transition_to(HoverState::Idle, START_MENU_HOVER_OUT_MS);
            self.hover_place(None);
        }
    }

    /// Hover the `All Programs` toggle row (90 ms fade-in / 140 ms fade-out).
    pub fn set_all_programs_hovered(&mut self, hovered: bool) {
        if hovered {
            self.all_programs_hover
                .transition_to(HoverState::Hovered, START_MENU_HOVER_IN_MS);
            for item in &mut self.mfu_items {
                item.hover_anim
                    .transition_to(HoverState::Idle, START_MENU_HOVER_OUT_MS);
            }
            self.hover_place(None);
        } else {
            self.all_programs_hover
                .transition_to(HoverState::Idle, START_MENU_HOVER_OUT_MS);
        }
    }

    pub fn all_programs_hover_pill(&self) -> AeroGlassPillVisual {
        AeroGlassPillVisual::mfu_sky_blue(hover_intensity(&self.all_programs_hover))
    }

    /// Hover a right-pane Place item (or `None` on pointer leave).
    ///
    /// Hovering any right-pane item crossfades the top-right 48x48 glossy
    /// `UserPicture` frame over 200 ms from Darcy Reed's avatar to that item's
    /// icon (or back to Darcy Reed's avatar when hovering `DarcyReed` or leaving).
    pub fn hover_place(&mut self, place: Option<PlaceId>) {
        self.hovered_place = place;
        for entry in &mut self.places {
            if place == Some(entry.id) {
                entry
                    .hover_anim
                    .transition_to(HoverState::Hovered, START_MENU_HOVER_IN_MS);
            } else {
                entry
                    .hover_anim
                    .transition_to(HoverState::Idle, START_MENU_HOVER_OUT_MS);
            }
        }
        if place.is_some() {
            for item in &mut self.mfu_items {
                item.hover_anim
                    .transition_to(HoverState::Idle, START_MENU_HOVER_OUT_MS);
            }
            self.all_programs_hover
                .transition_to(HoverState::Idle, START_MENU_HOVER_OUT_MS);
        }

        let target = match place {
            None | Some(PlaceId::DarcyReed) => UserPictureTarget::DarcyReedAvatar,
            Some(other) => UserPictureTarget::PlaceIcon(other),
        };
        self.user_picture_anim
            .transition_to(target, USER_PICTURE_FADE_MS);
    }

    pub fn leave_all_items(&mut self) {
        self.hover_mfu_index(None);
        self.set_all_programs_hovered(false);
        self.hover_place(None);
        self.shutdown.set_primary_hovered(false);
        self.shutdown.set_chevron_hovered(false);
    }

    /// Advance all buffered animations in the Start Menu by `dt_ms`.
    pub fn tick(&mut self, dt_ms: u32) -> bool {
        let mut dirty = self.open_anim.tick(dt_ms);
        dirty |= self.all_programs_hover.tick(dt_ms);
        for item in &mut self.mfu_items {
            dirty |= item.hover_anim.tick(dt_ms);
        }
        for item in &mut self.all_programs_items {
            dirty |= item.hover_anim.tick(dt_ms);
        }
        for place in &mut self.places {
            dirty |= place.hover_anim.tick(dt_ms);
        }
        dirty |= self.user_picture_anim.tick(dt_ms);
        dirty |= self.shutdown.tick(dt_ms);
        dirty
    }

    /// Compute exact layout rectangles anchored flush above `taskbar_y`.
    ///
    /// Both `outer_rect.bottom()` and `shadow_rect.bottom()` equal `taskbar_y`
    /// exactly so there is zero overlap with the taskbar and zero detached shadow.
    pub fn layout(&self, taskbar_x: i32, taskbar_y: i32) -> StartMenuLayout {
        let m = self.metrics;
        let outer_rect = RectI32::new(
            taskbar_x,
            taskbar_y - m.menu_height,
            m.menu_width,
            m.menu_height,
        );

        // Drop shadow expands left, top, and right, but clamps flush at taskbar_y.
        let shadow_x = (outer_rect.x - m.shadow_spread_px).max(taskbar_x);
        let shadow_right = outer_rect.right() + m.shadow_spread_px;
        let shadow_top = outer_rect.y - m.shadow_spread_px;
        let shadow_rect = RectI32::new(
            shadow_x,
            shadow_top,
            shadow_right - shadow_x,
            taskbar_y - shadow_top,
        );

        let left_x = outer_rect.x + m.glass_border_px;
        let left_y = outer_rect.y + m.glass_border_px;
        let left_inner_h = m.menu_height - (m.glass_border_px * 2) - m.search_bar_height;
        let left_pane_rect = RectI32::new(
            left_x,
            left_y,
            m.left_pane_width,
            left_inner_h - m.all_programs_height,
        );
        let all_programs_rect = RectI32::new(
            left_x,
            left_pane_rect.bottom(),
            m.left_pane_width,
            m.all_programs_height,
        );
        let search_box_rect = RectI32::new(
            left_x,
            all_programs_rect.bottom() + 4,
            m.left_pane_width,
            m.search_bar_height - 8,
        );

        let right_x = left_pane_rect.right() + m.glass_border_px;
        let right_w = outer_rect.right() - m.glass_border_px - right_x;
        let right_pane_rect = RectI32::new(
            right_x,
            outer_rect.y + m.glass_border_px + (m.user_frame_size - m.user_frame_protrude_px),
            right_w,
            m.menu_height
                - (m.glass_border_px * 2)
                - (m.user_frame_size - m.user_frame_protrude_px)
                - m.search_bar_height,
        );

        let frame_x = right_x + (right_w - m.user_frame_size) / 2;
        let frame_y = outer_rect.y - m.user_frame_protrude_px;
        let user_picture_frame_rect =
            RectI32::new(frame_x, frame_y, m.user_frame_size, m.user_frame_size);
        let inset = (m.user_frame_size - m.user_icon_size) / 2;
        let user_picture_inner_rect = RectI32::new(
            frame_x + inset,
            frame_y + inset,
            m.user_icon_size,
            m.user_icon_size,
        );

        let shutdown_y = outer_rect.bottom() - m.glass_border_px - m.shutdown_button_height - 4;
        let shutdown_total_w = m.shutdown_button_width + m.shutdown_chevron_width;
        let shutdown_x = right_x + (right_w - shutdown_total_w) / 2;
        let shutdown_primary_rect = RectI32::new(
            shutdown_x,
            shutdown_y,
            m.shutdown_button_width,
            m.shutdown_button_height,
        );
        let shutdown_chevron_rect = RectI32::new(
            shutdown_primary_rect.right(),
            shutdown_y,
            m.shutdown_chevron_width,
            m.shutdown_button_height,
        );

        StartMenuLayout {
            outer_rect,
            shadow_rect,
            left_pane_rect,
            right_pane_rect,
            all_programs_rect,
            search_box_rect,
            user_picture_frame_rect,
            user_picture_inner_rect,
            shutdown_primary_rect,
            shutdown_chevron_rect,
        }
    }

    /// Build the render snapshot for the top-right 48x48 `UserPicture` frame.
    pub fn user_picture_render_state(
        &self,
        taskbar_x: i32,
        taskbar_y: i32,
    ) -> UserPictureRenderState {
        let layout = self.layout(taskbar_x, taskbar_y);
        UserPictureRenderState {
            frame_rect: layout.user_picture_frame_rect,
            inner_icon_rect: layout.user_picture_inner_rect,
            from_target: self.user_picture_anim.from_state(),
            from_alpha: self.user_picture_anim.from_alpha(),
            to_target: self.user_picture_anim.to_state(),
            to_alpha: self.user_picture_anim.alpha(),
        }
    }
}

// ============================================================================
// 4. TaskbarCompositionEngine (ACCENT_POLICY, Dynamic Transparency, TaskBand)
// ============================================================================

/// TaskBand hot-tracking radial glow fade-in / fade-out durations.
pub const TASKBAND_HOVER_IN_MS: u32 = 120;
pub const TASKBAND_HOVER_OUT_MS: u32 = 180;
/// Dynamic transparency transition duration when a window maximizes/restores.
pub const TASKBAR_DYNAMIC_ALPHA_MS: u32 = 220;

/// Win32 `ACCENT_STATE` enum passed to `SetWindowCompositionAttribute`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum AccentState {
    Disabled = 0,
    EnableGradient = 1,
    EnableTransparentGradient = 2,
    /// `ACCENT_ENABLE_BLURBEHIND` (3): classic Windows 7/10 frosted blur.
    EnableBlurBehind = 3,
    /// `ACCENT_ENABLE_ACRYLICBLURBEHIND` (4): acrylic blur with tint + grain noise.
    EnableAcrylicBlurBehind = 4,
    EnableHostBackdrop = 5,
}

/// Win32 `ACCENT_POLICY` structure (exact 4-DWORD layout).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccentPolicy {
    pub accent_state: AccentState,
    pub accent_flags: u32,
    /// `0xAABBGGRR` color tint.
    pub gradient_color_abgr: u32,
    pub animation_id: u32,
}

impl AccentPolicy {
    /// StartAllBack Windows 7 glass blur-behind policy.
    pub const fn blur_behind(tint: Rgba8) -> Self {
        Self {
            accent_state: AccentState::EnableBlurBehind,
            accent_flags: 2,
            gradient_color_abgr: tint.to_win32_abgr(),
            animation_id: 0,
        }
    }

    /// StartAllBack Acrylic blur-behind policy.
    pub const fn acrylic_blur_behind(tint: Rgba8) -> Self {
        Self {
            accent_state: AccentState::EnableAcrylicBlurBehind,
            accent_flags: 2,
            gradient_color_abgr: tint.to_win32_abgr(),
            animation_id: 0,
        }
    }

    pub const fn tint_rgba(self) -> Rgba8 {
        Rgba8::from_win32_abgr(self.gradient_color_abgr)
    }
}

/// Dynamic transparency target state (clear desktop vs maximized window).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransparencyContext {
    DesktopClear,
    WindowMaximized,
}

/// Resolved backdrop composition parameters for the taskbar compositor.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TaskbarSurfaceComposition {
    pub accent_state: AccentState,
    pub blur_radius_px: u8,
    pub acrylic_noise_opacity: f32,
    pub tint_color: Rgba8,
    pub top_border_color: Rgba8,
    pub top_highlight_color: Rgba8,
}

/// Extract a saturated dominant color from an icon's RGBA pixel buffer for
/// Windows 7 / StartAllBack TaskBand radial hot-tracking glow.
///
/// Ignores transparent pixels (`a < 96`) and low-saturation grayscale pixels;
/// falls back to Aero sky-blue `Rgba8::new(100, 176, 255, 255)` if the icon is
/// monochrome or empty.
pub fn extract_dominant_icon_color(pixels: &[Rgba8]) -> Rgba8 {
    let mut sum_r: u64 = 0;
    let mut sum_g: u64 = 0;
    let mut sum_b: u64 = 0;
    let mut weight_sum: u64 = 0;

    for px in pixels {
        if px.a < 96 {
            continue;
        }
        let max_c = px.r.max(px.g).max(px.b);
        let min_c = px.r.min(px.g).min(px.b);
        let chroma = max_c - min_c;
        if chroma < 24 {
            continue;
        }
        let w = (chroma as u64) * (px.a as u64);
        sum_r += (px.r as u64) * w;
        sum_g += (px.g as u64) * w;
        sum_b += (px.b as u64) * w;
        weight_sum += w;
    }

    if weight_sum == 0 {
        return Rgba8::new(100, 176, 255, 255);
    }

    Rgba8::new(
        (sum_r / weight_sum) as u8,
        (sum_g / weight_sum) as u8,
        (sum_b / weight_sum) as u8,
        255,
    )
}

/// Visual framing mode for a TaskBand button.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskButtonFraming {
    /// Pinned icon with zero open windows: rendered unboxed (no chrome border).
    UnboxedPinned,
    /// Single open window: standard glossy Aero glass button.
    SingleWindow,
    /// Two or more grouped windows: stepped right-edge stack tabs (max 3 visible).
    StackedTabs { visible_tabs: u8, overflow: bool },
}

/// A pinned or running TaskBand item.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskBandItem {
    pub app_id: String,
    pub label: String,
    pub pinned: bool,
    pub window_count: u16,
    pub active: bool,
    pub dominant_color: Rgba8,
    pub hover_anim: BufferedAnimation<HoverState>,
    /// Normalized cursor X (`0.0..=1.0`) across the button for radial hot-tracking.
    pub pointer_x_norm: f32,
}

impl TaskBandItem {
    pub fn pinned_unboxed(app_id: &str, label: &str, dominant_color: Rgba8) -> Self {
        Self {
            app_id: String::from(app_id),
            label: String::from(label),
            pinned: true,
            window_count: 0,
            active: false,
            dominant_color,
            hover_anim: BufferedAnimation::new(HoverState::Idle),
            pointer_x_norm: 0.5,
        }
    }

    pub fn running(
        app_id: &str,
        label: &str,
        window_count: u16,
        active: bool,
        dominant_color: Rgba8,
    ) -> Self {
        Self {
            app_id: String::from(app_id),
            label: String::from(label),
            pinned: false,
            window_count,
            active,
            dominant_color,
            hover_anim: BufferedAnimation::new(HoverState::Idle),
            pointer_x_norm: 0.5,
        }
    }

    pub const fn framing(&self) -> TaskButtonFraming {
        match self.window_count {
            0 => TaskButtonFraming::UnboxedPinned,
            1 => TaskButtonFraming::SingleWindow,
            2 => TaskButtonFraming::StackedTabs {
                visible_tabs: 2,
                overflow: false,
            },
            n => TaskButtonFraming::StackedTabs {
                visible_tabs: 3,
                overflow: n > 3,
            },
        }
    }
}

/// Radial dominant-icon-color hot-tracking glow parameters.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RadialHotTrackGlow {
    pub center_x: f32,
    pub center_y: f32,
    pub radius_px: f32,
    pub color: Rgba8,
    pub intensity: f32,
}

/// Resolved render state for a single TaskBand button.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskBandButtonRender {
    pub app_id: String,
    pub bounds: RectI32,
    pub framing: TaskButtonFraming,
    pub has_box: bool,
    pub active: bool,
    /// Stepped right-edge stack tab rects (0 for unboxed/single, 1 for 2-stack, 2 for 3+-stack).
    pub stack_tab_rects: Vec<RectI32>,
    pub radial_glow: RadialHotTrackGlow,
}

/// StartAllBack Taskbar composition and TaskBand rendering engine.
#[derive(Debug, Clone)]
pub struct TaskbarCompositionEngine {
    policy: AccentPolicy,
    dynamic_transparency: bool,
    desktop_alpha: u8,
    maximized_alpha: u8,
    transparency_anim: BufferedAnimation<TransparencyContext>,
    taskbar_height: i32,
    button_width: i32,
    button_gap: i32,
    stack_tab_width: i32,
    items: Vec<TaskBandItem>,
}

impl TaskbarCompositionEngine {
    /// Create a Taskbar composition engine with StartAllBack's default Win7 glass tint.
    pub fn new(policy: AccentPolicy) -> Self {
        let base_alpha = policy.tint_rgba().a;
        let maximized_alpha = base_alpha.saturating_add(72).min(235);
        Self {
            policy,
            dynamic_transparency: true,
            desktop_alpha: base_alpha,
            maximized_alpha,
            transparency_anim: BufferedAnimation::new(TransparencyContext::DesktopClear),
            taskbar_height: 40,
            button_width: 60,
            button_gap: 2,
            stack_tab_width: 4,
            items: Vec::new(),
        }
    }

    pub const fn policy(&self) -> AccentPolicy {
        self.policy
    }

    pub fn set_policy(&mut self, policy: AccentPolicy) {
        self.policy = policy;
        self.desktop_alpha = policy.tint_rgba().a;
        self.maximized_alpha = self.desktop_alpha.saturating_add(72).min(235);
    }

    pub fn set_dynamic_transparency(
        &mut self,
        enabled: bool,
        desktop_alpha: u8,
        maximized_alpha: u8,
    ) {
        self.dynamic_transparency = enabled;
        self.desktop_alpha = desktop_alpha;
        self.maximized_alpha = maximized_alpha;
    }

    /// Notify the engine whether any window is currently maximized on this monitor.
    pub fn set_maximized_window_present(&mut self, maximized: bool) {
        let target = if maximized {
            TransparencyContext::WindowMaximized
        } else {
            TransparencyContext::DesktopClear
        };
        if self.dynamic_transparency {
            self.transparency_anim
                .transition_to(target, TASKBAR_DYNAMIC_ALPHA_MS);
        } else {
            self.transparency_anim.snap(target);
        }
    }

    pub fn push_item(&mut self, item: TaskBandItem) {
        self.items.push(item);
    }

    pub fn items(&self) -> &[TaskBandItem] {
        &self.items
    }

    /// Pins an application to the Taskbar (marks an existing item pinned or appends a new slot).
    pub fn pin_app(&mut self, app_id: &str, label: &str, dominant_color: Rgba8) -> bool {
        if let Some(existing) = self
            .items
            .iter_mut()
            .find(|i| i.app_id.eq_ignore_ascii_case(app_id))
        {
            let changed = !existing.pinned;
            existing.pinned = true;
            return changed;
        }
        self.items
            .push(TaskBandItem::pinned_unboxed(app_id, label, dominant_color));
        true
    }

    /// Unpins an application from the Taskbar (removes it if not currently running).
    pub fn unpin_app(&mut self, app_id: &str) -> bool {
        let Some(pos) = self
            .items
            .iter()
            .position(|i| i.app_id.eq_ignore_ascii_case(app_id))
        else {
            return false;
        };
        if !self.items[pos].pinned {
            return false;
        }
        self.items[pos].pinned = false;
        if self.items[pos].window_count == 0 {
            self.items.remove(pos);
        }
        true
    }

    /// Returns true if `app_id` is currently pinned to the Taskbar.
    pub fn is_pinned(&self, app_id: &str) -> bool {
        self.items
            .iter()
            .any(|i| i.app_id.eq_ignore_ascii_case(app_id) && i.pinned)
    }

    /// Update pointer hover state and horizontal hot-tracking position for item `index`.
    pub fn set_item_hover(&mut self, index: Option<usize>, pointer_x_norm: f32) {
        let norm = clamp_unit(pointer_x_norm);
        for (i, item) in self.items.iter_mut().enumerate() {
            if index == Some(i) {
                item.pointer_x_norm = norm;
                item.hover_anim
                    .transition_to(HoverState::Hovered, TASKBAND_HOVER_IN_MS);
            } else {
                item.hover_anim
                    .transition_to(HoverState::Idle, TASKBAND_HOVER_OUT_MS);
            }
        }
    }

    pub fn tick(&mut self, dt_ms: u32) -> bool {
        let mut dirty = self.transparency_anim.tick(dt_ms);
        for item in &mut self.items {
            dirty |= item.hover_anim.tick(dt_ms);
        }
        dirty
    }

    /// Compute the effective taskbar backdrop composition for the current frame.
    pub fn surface_composition(&self) -> TaskbarSurfaceComposition {
        let base_tint = self.policy.tint_rgba();
        let effective_alpha = if self.dynamic_transparency {
            let from_a = match self.transparency_anim.from_state() {
                TransparencyContext::DesktopClear => self.desktop_alpha,
                TransparencyContext::WindowMaximized => self.maximized_alpha,
            };
            let to_a = match self.transparency_anim.to_state() {
                TransparencyContext::DesktopClear => self.desktop_alpha,
                TransparencyContext::WindowMaximized => self.maximized_alpha,
            };
            lerp_u8(from_a, to_a, self.transparency_anim.alpha())
        } else {
            base_tint.a
        };

        let tint_color = Rgba8::new(base_tint.r, base_tint.g, base_tint.b, effective_alpha);
        let (blur_radius_px, acrylic_noise_opacity) = match self.policy.accent_state {
            AccentState::EnableBlurBehind => (16, 0.0),
            AccentState::EnableAcrylicBlurBehind => (24, 0.03),
            AccentState::EnableHostBackdrop => (20, 0.02),
            AccentState::Disabled
            | AccentState::EnableGradient
            | AccentState::EnableTransparentGradient => (0, 0.0),
        };

        TaskbarSurfaceComposition {
            accent_state: self.policy.accent_state,
            blur_radius_px,
            acrylic_noise_opacity,
            tint_color,
            top_border_color: Rgba8::new(0, 0, 0, 140),
            top_highlight_color: Rgba8::new(255, 255, 255, 92),
        }
    }

    /// Layout and produce render states for all TaskBand buttons starting at `band_x`.
    pub fn render_buttons(&self, band_x: i32, taskbar_y: i32) -> Vec<TaskBandButtonRender> {
        let mut out = Vec::with_capacity(self.items.len());
        let mut cursor_x = band_x;

        for item in &self.items {
            let framing = item.framing();
            let extra_tabs: i32 = match framing {
                TaskButtonFraming::UnboxedPinned | TaskButtonFraming::SingleWindow => 0,
                TaskButtonFraming::StackedTabs { visible_tabs, .. } => {
                    (visible_tabs.saturating_sub(1)) as i32
                }
            };
            let main_bounds = RectI32::new(
                cursor_x,
                taskbar_y + 1,
                self.button_width,
                self.taskbar_height - 2,
            );

            let mut stack_tab_rects = Vec::with_capacity(extra_tabs as usize);
            for tab_idx in 0..extra_tabs {
                let tab_x = main_bounds.right() + tab_idx * self.stack_tab_width;
                stack_tab_rects.push(RectI32::new(
                    tab_x,
                    main_bounds.y + 1,
                    self.stack_tab_width,
                    main_bounds.height - 2,
                ));
            }

            let intensity = hover_intensity(&item.hover_anim);
            let glow_center_x =
                (main_bounds.x as f32) + (main_bounds.width as f32) * item.pointer_x_norm;
            let glow_center_y = (main_bounds.y as f32) + (main_bounds.height as f32) * 0.85;
            let radial_glow = RadialHotTrackGlow {
                center_x: glow_center_x,
                center_y: glow_center_y,
                radius_px: (main_bounds.width as f32) * 0.72,
                color: item.dominant_color.scale_alpha(intensity),
                intensity,
            };

            let has_box = !matches!(framing, TaskButtonFraming::UnboxedPinned);
            out.push(TaskBandButtonRender {
                app_id: item.app_id.clone(),
                bounds: main_bounds,
                framing,
                has_box,
                active: item.active,
                stack_tab_rects,
                radial_glow,
            });

            cursor_x += self.button_width + extra_tabs * self.stack_tab_width + self.button_gap;
        }

        out
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn approx_eq(a: f32, b: f32, eps: f32) -> bool {
        (a - b).abs() <= eps
    }

    #[test]
    fn buffered_animation_linear_crossfade_and_zero_alloc_tick() {
        let mut anim = BufferedAnimation::new(HoverState::Idle);
        assert!(!anim.is_active());
        assert!(approx_eq(anim.alpha(), 1.0, 1e-6));
        assert!(!anim.tick(16));

        anim.transition_to(HoverState::Hovered, 100);
        assert!(anim.is_active());
        assert_eq!(anim.from_state(), HoverState::Idle);
        assert_eq!(anim.to_state(), HoverState::Hovered);
        assert!(approx_eq(anim.alpha(), 0.0, 1e-6));

        assert!(anim.tick(25));
        assert!(approx_eq(anim.alpha(), 0.25, 1e-5));
        assert!(approx_eq(anim.from_alpha(), 0.75, 1e-5));

        assert!(anim.tick(50));
        assert!(approx_eq(anim.alpha(), 0.75, 1e-5));

        // Final tick settles and still returns true so compositor paints final frame.
        assert!(anim.tick(25));
        assert!(!anim.is_active());
        assert_eq!(anim.from_state(), HoverState::Hovered);
        assert_eq!(anim.to_state(), HoverState::Hovered);
        assert!(approx_eq(anim.alpha(), 1.0, 1e-6));

        // Subsequent ticks are idle.
        assert!(!anim.tick(16));
    }

    #[test]
    fn buffered_animation_reversal_preserves_continuity() {
        let mut anim = BufferedAnimation::new(HoverState::Idle);
        anim.transition_to(HoverState::Hovered, 100);
        anim.tick(40);
        assert!(approx_eq(hover_intensity(&anim), 0.40, 1e-4));

        // Reverse back to Idle over 200 ms: visual intensity must stay at 0.40.
        anim.transition_to(HoverState::Idle, 200);
        assert!(anim.is_active());
        assert_eq!(anim.from_state(), HoverState::Hovered);
        assert_eq!(anim.to_state(), HoverState::Idle);
        assert!(approx_eq(hover_intensity(&anim), 0.40, 0.01));

        // Advancing 80 ms completes the remaining 40% of 200 ms.
        anim.tick(80);
        assert!(!anim.is_active());
        assert!(approx_eq(hover_intensity(&anim), 0.0, 1e-6));
    }

    #[test]
    fn start_orb_180ms_crossfade_instant_press_and_protrusion() {
        let mut orb = StartOrbController::win7_default();
        let taskbar_x = 0;
        let taskbar_y = 1040;

        // Exact vertical protrusion above taskbar_y.
        let rect = orb.dest_rect(taskbar_x, taskbar_y);
        assert_eq!(rect.y, taskbar_y - orb.spec().protrude_px);
        assert_eq!(rect.y, 1033);
        assert_eq!(rect.width, 54);
        assert_eq!(rect.height, 54);
        assert_eq!(orb.spec().total_strip_height(), 162);

        // 3-state vertical strip slicing.
        assert_eq!(
            orb.spec().frame_src_rect(OrbState::Normal),
            RectI32::new(0, 0, 54, 54)
        );
        assert_eq!(
            orb.spec().frame_src_rect(OrbState::Hot),
            RectI32::new(0, 54, 54, 54)
        );
        assert_eq!(
            orb.spec().frame_src_rect(OrbState::Pressed),
            RectI32::new(0, 108, 54, 54)
        );

        // 180 ms hover crossfade.
        orb.on_pointer_enter();
        assert!(orb.animation().is_active());
        assert_eq!(orb.animation().duration_ms(), ORB_HOVER_FADE_MS);
        orb.tick(90);
        let mid = orb.render_frame(taskbar_x, taskbar_y);
        assert_eq!(mid.from_state, OrbState::Normal);
        assert_eq!(mid.to_state, OrbState::Hot);
        assert!(approx_eq(mid.from_alpha, 0.5, 1e-5));
        assert!(approx_eq(mid.to_alpha, 0.5, 1e-5));

        orb.tick(90);
        assert!(!orb.animation().is_active());
        assert_eq!(orb.animation().to_state(), OrbState::Hot);

        // Instant press (0 ms).
        orb.on_pointer_down();
        assert!(!orb.animation().is_active());
        assert_eq!(orb.animation().to_state(), OrbState::Pressed);
        let pressed = orb.render_frame(taskbar_x, taskbar_y);
        assert_eq!(pressed.to_src_rect, RectI32::new(0, 108, 54, 54));

        // Opening Start Menu keeps orb pressed even when pointer leaves.
        orb.set_menu_open(true);
        orb.on_pointer_leave();
        assert_eq!(orb.animation().to_state(), OrbState::Pressed);

        // Closing Start Menu fades back to Normal over 180 ms.
        orb.set_menu_open(false);
        assert!(orb.animation().is_active());
        assert_eq!(orb.animation().duration_ms(), 180);
        assert_eq!(orb.animation().to_state(), OrbState::Normal);
    }

    #[test]
    fn win7_start_menu_panes_hover_pills_search_and_zero_taskbar_overlap() {
        let mut menu = Win7StartMenuEngine::with_default_items();
        let taskbar_y = 1040;

        // Typography: single-line regular Segoe UI.
        assert_eq!(menu.font_spec().family, "Segoe UI");
        assert_eq!(menu.font_spec().weight, 400);
        assert!(menu.font_spec().single_line);

        // Canonical 10 right-pane Places items in exact Remastered 7 order.
        let place_labels: Vec<&str> = menu.places().iter().map(|p| p.id.label()).collect();
        assert_eq!(
            place_labels,
            vec![
                "Darcy Reed",
                "Documents",
                "Pictures",
                "Music",
                "Games",
                "Computer",
                "Control Panel",
                "Devices and Printers",
                "Default Programs",
                "Help and Support",
            ]
        );
        assert_eq!(menu.shutdown_button().default_action.label(), "Shut down");

        // Flush drop shadow strictly above taskbar_y (zero overlap, zero gap).
        let layout = menu.layout(0, taskbar_y);
        assert_eq!(layout.outer_rect.bottom(), taskbar_y);
        assert_eq!(layout.shadow_rect.bottom(), taskbar_y);
        assert!(layout.shadow_rect.y < layout.outer_rect.y);
        assert!(layout.shadow_rect.right() > layout.outer_rect.right());

        // MFU hover glass pill: 90 ms fade-in, 140 ms fade-out.
        menu.hover_mfu_index(Some(0));
        assert_eq!(menu.mfu_items()[0].hover_anim.duration_ms(), 90);
        menu.tick(45);
        assert!(approx_eq(
            hover_intensity(&menu.mfu_items()[0].hover_anim),
            0.5,
            1e-4
        ));
        let pill = menu.mfu_items()[0].hover_pill();
        assert!(pill.fill_top.a > 0 && pill.border_outer.a > 0);
        menu.tick(45);
        assert!(approx_eq(
            hover_intensity(&menu.mfu_items()[0].hover_anim),
            1.0,
            1e-5
        ));

        menu.hover_mfu_index(None);
        assert_eq!(menu.mfu_items()[0].hover_anim.duration_ms(), 140);
        menu.tick(70);
        assert!(approx_eq(
            hover_intensity(&menu.mfu_items()[0].hover_anim),
            0.5,
            1e-4
        ));

        // All Programs toggle and live Search box filtering.
        assert_eq!(menu.left_mode(), LeftPaneMode::MfuList);
        menu.toggle_all_programs();
        assert_eq!(menu.left_mode(), LeftPaneMode::AllPrograms);
        menu.set_search_query("note");
        assert_eq!(menu.left_mode(), LeftPaneMode::SearchResults);
        let results = menu.visible_left_items();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].label, "Notepad");
        menu.set_search_query("");
        assert_eq!(menu.left_mode(), LeftPaneMode::MfuList);
    }

    #[test]
    fn win7_start_menu_user_picture_200ms_avatar_swap_crossfade() {
        let mut menu = Win7StartMenuEngine::with_default_items();
        let taskbar_y = 1040;

        let initial = menu.user_picture_render_state(0, taskbar_y);
        assert_eq!(initial.inner_icon_rect.width, 48);
        assert_eq!(initial.inner_icon_rect.height, 48);
        assert_eq!(initial.frame_rect.width, 68);
        assert_eq!(initial.frame_rect.height, 68);
        assert_eq!(initial.to_target, UserPictureTarget::DarcyReedAvatar);
        assert!(approx_eq(initial.to_alpha, 1.0, 1e-6));

        // Hover Computer: 200 ms crossfade from Darcy Reed avatar to Computer icon.
        menu.hover_place(Some(PlaceId::Computer));
        assert_eq!(menu.user_picture_anim().duration_ms(), USER_PICTURE_FADE_MS);
        menu.tick(100);
        let mid = menu.user_picture_render_state(0, taskbar_y);
        assert_eq!(mid.from_target, UserPictureTarget::DarcyReedAvatar);
        assert_eq!(mid.to_target, UserPictureTarget::PlaceIcon(PlaceId::Computer));
        assert!(approx_eq(mid.from_alpha, 0.5, 1e-5));
        assert!(approx_eq(mid.to_alpha, 0.5, 1e-5));

        menu.tick(100);
        let settled = menu.user_picture_render_state(0, taskbar_y);
        assert_eq!(
            settled.to_target,
            UserPictureTarget::PlaceIcon(PlaceId::Computer)
        );
        assert!(approx_eq(settled.to_alpha, 1.0, 1e-6));

        // Pointer leaves right pane: smooth 200 ms crossfade back to Darcy Reed avatar.
        menu.hover_place(None);
        assert_eq!(menu.user_picture_anim().duration_ms(), 200);
        menu.tick(50);
        let returning = menu.user_picture_render_state(0, taskbar_y);
        assert_eq!(
            returning.from_target,
            UserPictureTarget::PlaceIcon(PlaceId::Computer)
        );
        assert_eq!(returning.to_target, UserPictureTarget::DarcyReedAvatar);
        assert!(approx_eq(returning.to_alpha, 0.25, 1e-5));
        assert!(approx_eq(returning.from_alpha, 0.75, 1e-5));

        menu.tick(150);
        let back = menu.user_picture_render_state(0, taskbar_y);
        assert_eq!(back.to_target, UserPictureTarget::DarcyReedAvatar);
        assert!(approx_eq(back.to_alpha, 1.0, 1e-6));
    }

    #[test]
    fn taskbar_composition_accent_modes_dynamic_transparency_and_stack_tabs() {
        let glass_tint = Rgba8::new(26, 54, 92, 140);
        let blur_policy = AccentPolicy::blur_behind(glass_tint);
        assert_eq!(blur_policy.accent_state, AccentState::EnableBlurBehind);
        assert_eq!(blur_policy.tint_rgba(), glass_tint);

        let mut engine = TaskbarCompositionEngine::new(blur_policy);
        engine.set_dynamic_transparency(true, 120, 220);

        let clear_surface = engine.surface_composition();
        assert_eq!(clear_surface.blur_radius_px, 16);
        assert!(approx_eq(clear_surface.acrylic_noise_opacity, 0.0, 1e-6));
        assert_eq!(clear_surface.tint_color.a, 120);

        // Dynamic transparency increases opacity smoothly when a window maximizes.
        engine.set_maximized_window_present(true);
        engine.tick(TASKBAR_DYNAMIC_ALPHA_MS / 2);
        let mid_surface = engine.surface_composition();
        assert_eq!(mid_surface.tint_color.a, 170);
        engine.tick(TASKBAR_DYNAMIC_ALPHA_MS / 2);
        assert_eq!(engine.surface_composition().tint_color.a, 220);

        // Switch to ACCENT_ENABLE_ACRYLICBLURBEHIND.
        engine.set_policy(AccentPolicy::acrylic_blur_behind(Rgba8::new(
            18, 32, 54, 150,
        )));
        let acrylic = engine.surface_composition();
        assert_eq!(acrylic.accent_state, AccentState::EnableAcrylicBlurBehind);
        assert_eq!(acrylic.blur_radius_px, 24);
        assert!(acrylic.acrylic_noise_opacity > 0.0);

        // Dominant icon color extraction ignores transparent/gray pixels.
        let icon_pixels = [
            Rgba8::new(255, 255, 255, 255),
            Rgba8::new(0, 0, 0, 0),
            Rgba8::new(240, 110, 20, 255),
            Rgba8::new(250, 130, 30, 255),
        ];
        let dominant = extract_dominant_icon_color(&icon_pixels);
        assert!(dominant.r > 235 && dominant.g > 110 && dominant.b < 40);

        // Unboxed pinned icon, single window, 2-window stack, and 4-window overflow stack.
        engine.push_item(TaskBandItem::pinned_unboxed("pinned-ie", "IE", dominant));
        engine.push_item(TaskBandItem::running(
            "notepad",
            "Notepad",
            1,
            true,
            Rgba8::new(80, 170, 240, 255),
        ));
        engine.push_item(TaskBandItem::running(
            "explorer",
            "Explorer",
            2,
            false,
            Rgba8::new(235, 190, 60, 255),
        ));
        engine.push_item(TaskBandItem::running(
            "cmd",
            "Command Prompt",
            4,
            false,
            Rgba8::new(40, 200, 120, 255),
        ));

        // Hover item 0 at x_norm = 0.75 and advance half of fade-in.
        engine.set_item_hover(Some(0), 0.75);
        engine.tick(TASKBAND_HOVER_IN_MS / 2);

        let buttons = engine.render_buttons(58, 1040);
        assert_eq!(buttons.len(), 4);

        // Item 0: unboxed pinned with radial hot-tracking glow following cursor.
        assert!(!buttons[0].has_box);
        assert_eq!(buttons[0].framing, TaskButtonFraming::UnboxedPinned);
        assert!(buttons[0].stack_tab_rects.is_empty());
        assert!(approx_eq(buttons[0].radial_glow.intensity, 0.5, 1e-4));
        let expected_cx = (buttons[0].bounds.x as f32) + (buttons[0].bounds.width as f32) * 0.75;
        assert!(approx_eq(buttons[0].radial_glow.center_x, expected_cx, 1e-4));

        // Item 1: single window boxed button.
        assert!(buttons[1].has_box);
        assert!(buttons[1].active);
        assert_eq!(buttons[1].framing, TaskButtonFraming::SingleWindow);
        assert!(buttons[1].stack_tab_rects.is_empty());

        // Item 2: 2-window stack (1 stepped right-edge tab).
        assert_eq!(
            buttons[2].framing,
            TaskButtonFraming::StackedTabs {
                visible_tabs: 2,
                overflow: false,
            }
        );
        assert_eq!(buttons[2].stack_tab_rects.len(), 1);
        assert_eq!(buttons[2].stack_tab_rects[0].x, buttons[2].bounds.right());

        // Item 3: 4-window stack (2 stepped right-edge tabs + overflow flag).
        assert_eq!(
            buttons[3].framing,
            TaskButtonFraming::StackedTabs {
                visible_tabs: 3,
                overflow: true,
            }
        );
        assert_eq!(buttons[3].stack_tab_rects.len(), 2);
        assert_eq!(
            buttons[3].stack_tab_rects[1].x,
            buttons[3].stack_tab_rects[0].right()
        );
    }

    #[test]
    fn start_orb_gloss_profile_and_aero_frame_spec() {
        let mut orb = StartOrbController::win7_default();
        let idle = orb.render_frame(0, 1040).gloss_profile();

        // Flag is centered inside the 54x54 orb dest rect.
        let dest = orb.dest_rect(0, 1040);
        let orb_cx = dest.x + dest.width / 2;
        let orb_cy = dest.y + dest.height / 2;
        let flag_cx = idle.flag_rect.x + idle.flag_rect.width / 2;
        let flag_cy = idle.flag_rect.y + idle.flag_rect.height / 2;
        assert!((orb_cx - flag_cx).abs() <= 1);
        assert!((orb_cy - flag_cy).abs() <= 1);

        // Hovering increases outer glow radius, outer glow alpha, and top gloss highlight.
        orb.on_pointer_enter();
        orb.tick(ORB_HOVER_FADE_MS);
        let hot = orb.render_frame(0, 1040).gloss_profile();
        assert!(hot.outer_glow_alpha > idle.outer_glow_alpha);
        assert!(hot.outer_glow_radius_px > idle.outer_glow_radius_px);
        assert!(hot.top_gloss_alpha > idle.top_gloss_alpha);

        // Opening Start Menu snaps to Pressed with strongest glow and gloss.
        orb.set_menu_open(true);
        let open = orb.render_frame(0, 1040).gloss_profile();
        assert!(open.outer_glow_alpha > hot.outer_glow_alpha);
        assert!(open.top_gloss_alpha > hot.top_gloss_alpha);

        // Active Aero Glass frame has brighter 1px white inner highlight and stronger diagonal reflections.
        assert_eq!(AeroGlassFrameSpec::ACTIVE.inner_white_highlight.r, 0xFF);
        assert_eq!(AeroGlassFrameSpec::ACTIVE.inner_white_highlight.g, 0xFF);
        assert_eq!(AeroGlassFrameSpec::ACTIVE.inner_white_highlight.b, 0xFF);
        assert!(
            AeroGlassFrameSpec::ACTIVE.inner_white_highlight.a
                > AeroGlassFrameSpec::INACTIVE.inner_white_highlight.a
        );
        assert!(
            AeroGlassFrameSpec::ACTIVE.primary_reflection_alpha
                > AeroGlassFrameSpec::INACTIVE.primary_reflection_alpha
        );
    }

    #[test]
    fn win7_live_search_ranks_prefix_ahead_of_substring_with_up_down_and_enter_launch() {
        let mut menu = Win7StartMenuEngine::with_default_items();
        menu.open();

        // "sys" prefix-matches System Tools / System Information / System Properties (sysdm.cpl) /
        // System Restore ahead of substring match Sound (mmsys.cpl).
        menu.set_search_query("sys");
        assert_eq!(menu.left_mode(), LeftPaneMode::SearchResults);
        assert_eq!(menu.selected_search_index(), Some(0));

        let results = menu.visible_left_items();
        assert!(results.len() >= 4);
        assert!(results.iter().any(|i| i.is_cpl && i.id == "sysdm.cpl"));
        assert!(results.iter().any(|i| i.is_cpl && i.id == "mmsys.cpl"));

        // Prefix matches appear strictly before substring-only matches like mmsys.cpl.
        let sysdm_pos = results.iter().position(|i| i.id == "sysdm.cpl").unwrap();
        let mmsys_pos = results.iter().position(|i| i.id == "mmsys.cpl").unwrap();
        assert!(sysdm_pos < mmsys_pos);

        // Down/Up keyboard selection cycles through ranked results.
        let second_target = results[1].launch_target.clone();
        assert_eq!(menu.select_next_search_result(), Some(1));
        assert_eq!(
            menu.selected_search_item().map(|i| i.launch_target.as_str()),
            Some(second_target.as_str())
        );
        assert_eq!(menu.select_prev_search_result(), Some(0));
        assert_eq!(menu.select_next_search_result(), Some(1));

        // Enter launches the selected item and closes the menu.
        let launched = menu
            .launch_selected_search_result()
            .expect("Enter launches selected search item");
        assert_eq!(launched, second_target);
        assert!(!menu.is_open());
        assert!(menu.last_launched_id().is_some());
    }

    #[test]
    fn win7_pin_unpin_start_and_taskbar_and_all_programs_submenus_and_profile_actions() {
        use crate::ported::start_menu_exact::profile_menu::ProfileMenuAction;

        let mut menu = Win7StartMenuEngine::with_default_items();
        let mut taskbar = TaskbarCompositionEngine::new(AccentPolicy::blur_behind(Rgba8::new(
            26, 54, 92, 140,
        )));

        // Pin Notepad to Start and Taskbar, then unpin both.
        assert_eq!(menu.toggle_pin_to_start("notepad"), Some(true));
        let pinned_first = menu.visible_left_items();
        assert!(pinned_first.iter().take(3).any(|i| i.id == "notepad"));
        assert_eq!(menu.toggle_pin_to_start("notepad"), Some(false));

        assert_eq!(
            menu.toggle_pin_to_taskbar_with_bar("notepad", &mut taskbar),
            Some(true)
        );
        assert!(taskbar.is_pinned("notepad"));
        assert_eq!(
            menu.toggle_pin_to_taskbar_with_bar("notepad", &mut taskbar),
            Some(false)
        );
        assert!(!taskbar.is_pinned("notepad"));

        // All Programs cascading submenu navigation across canonical folders.
        assert!(menu.open_submenu("Accessories"));
        assert_eq!(menu.open_submenu_path(), &["Accessories"]);
        assert!(menu.active_submenu_items().iter().any(|i| i.id == "notepad"));

        assert!(menu.open_submenu("System Tools"));
        assert_eq!(menu.open_submenu_path(), &["Accessories", "System Tools"]);
        assert!(menu
            .active_submenu_items()
            .iter()
            .any(|i| i.id == "cleanmgr"));

        assert_eq!(menu.close_top_submenu().as_deref(), Some("System Tools"));
        assert!(menu.open_submenu("Games"));
        assert!(menu.active_submenu_items().iter().any(|i| i.id == "sol"));
        assert!(menu.open_submenu("Administrative Tools"));
        assert!(menu
            .active_submenu_items()
            .iter()
            .any(|i| i.id == "eventvwr"));
        menu.close_all_submenus();
        assert!(menu.open_submenu_path().is_empty());

        // Darcy Reed profile header & flyout actions.
        assert_eq!(menu.profile_menu().user_name, "Darcy Reed");
        for action in [
            ProfileMenuAction::ChangeAccountSettings,
            ProfileMenuAction::Lock,
            ProfileMenuAction::SignOut,
        ] {
            menu.open();
            menu.toggle_profile_menu();
            assert!(menu.profile_menu().open);
            assert_eq!(menu.activate_profile_action(action), action);
            assert_eq!(menu.last_profile_action(), Some(action));
            assert!(!menu.profile_menu().open);
            assert!(!menu.is_open());
        }
    }
}
