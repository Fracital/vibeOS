#![forbid(unsafe_code)]

//! Wave 294: Exact Windows 7 `aero.msstyles` and `ExplorerFrame.dll` hover,
//! pressed, selected, hot-selected, unfocused-selected, and animated
//! transition states.
//!
//! Covers:
//! 1. `HoverTransitionMap`: per-element (`u64`) smooth `0.0..=1.0` hover and
//!    press weight tracker using authentic Windows 7 `uxtheme` durations for
//!    Back/Forward navigation buttons, Desktop icons, Explorer sidebar
//!    (`Explorer::TreeView`) items, Explorer file (`Explorer::ListView`)
//!    items, Command Bar buttons, and Start Menu items.
//! 2. RGBA32 (`0xAARRGGBB`, `&mut [u32]`) visual state renderers:
//!    - `render_win7_nav_button_rgba32`: 24x24 circular Aero glass Back and
//!      Forward buttons with anti-aliased SDF, top specular glass dome,
//!      outer cyan hover halo, pressed `(+1, +1)` arrow shift, and muted
//!      disabled glass.
//!    - `render_win7_selection_pill_rgba32`: `Explorer::ListView`,
//!      `Explorer::TreeView`, and Desktop icon selection/hover glass pills
//!      (`Normal`, `Hot`, `SelectedFocused`, `SelectedHot`,
//!      `SelectedUnfocused`).
//!    - `render_win7_command_bar_pill_rgba32`: frosted pale-blue Command Bar
//!      hover/pressed bevel pill.
//!    - `render_win7_start_menu_item_pill_rgba32`: Start Menu left-pane Aero
//!      blue glass pill and right-pane translucent dark-glass highlight.
//! 3. Authentic Start Menu item lists (`authentic_xp_pinned_items`,
//!    `authentic_win7_start_items`, `authentic_win7_start_right_pane_items`)
//!    with zero invented descriptions or subtitles.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::collections::BTreeMap;

// ============================================================================
// Control Kinds & Authentic Windows 7 uxtheme Transition Timings
// ============================================================================

/// Windows 7 UI control classes with distinct `uxtheme` transition timings.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Win7ControlKind {
    /// Circular Aero glass Back / Forward navigation buttons (`ExplorerFrame`).
    NavButton,
    /// Desktop icon tile (`SysListView32` Desktop).
    DesktopIcon,
    /// Explorer navigation pane (`Explorer::TreeView`) item.
    ExplorerTreeItem,
    /// Explorer main file list (`Explorer::ListView`) item.
    ExplorerListItem,
    /// Explorer Command Bar (`Toolbar`) button.
    CommandBarButton,
    /// Windows 7 Start Menu left or right pane item.
    StartMenuItem,
}

/// Authentic Windows 7 `uxtheme` fade-in, fade-out, and press durations in ms.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TransitionTimings {
    pub fade_in_ms: f32,
    pub fade_out_ms: f32,
    pub press_in_ms: f32,
    pub press_out_ms: f32,
}

impl Win7ControlKind {
    /// Returns the authentic Windows 7 `aero.msstyles` transition durations
    /// for this control class.
    pub const fn timings(self) -> TransitionTimings {
        match self {
            Win7ControlKind::NavButton => TransitionTimings {
                fade_in_ms: 150.0,
                fade_out_ms: 200.0,
                press_in_ms: 0.0,
                press_out_ms: 0.0,
            },
            Win7ControlKind::DesktopIcon => TransitionTimings {
                fade_in_ms: 120.0,
                fade_out_ms: 180.0,
                press_in_ms: 0.0,
                press_out_ms: 0.0,
            },
            Win7ControlKind::ExplorerTreeItem => TransitionTimings {
                fade_in_ms: 100.0,
                fade_out_ms: 150.0,
                press_in_ms: 0.0,
                press_out_ms: 0.0,
            },
            Win7ControlKind::ExplorerListItem => TransitionTimings {
                fade_in_ms: 100.0,
                fade_out_ms: 150.0,
                press_in_ms: 0.0,
                press_out_ms: 0.0,
            },
            Win7ControlKind::CommandBarButton => TransitionTimings {
                fade_in_ms: 120.0,
                fade_out_ms: 160.0,
                press_in_ms: 0.0,
                press_out_ms: 0.0,
            },
            Win7ControlKind::StartMenuItem => TransitionTimings {
                fade_in_ms: 90.0,
                fade_out_ms: 140.0,
                press_in_ms: 0.0,
                press_out_ms: 0.0,
            },
        }
    }
}

// ============================================================================
// Per-Element Smooth Transition Tracker (HoverTransitionMap)
// ============================================================================

#[derive(Debug, Clone, Copy)]
struct HoverEntry {
    kind: Win7ControlKind,
    hover_weight: f32,
    hover_target: f32,
    press_weight: f32,
    press_target: f32,
}

impl HoverEntry {
    const fn new(kind: Win7ControlKind) -> Self {
        Self {
            kind,
            hover_weight: 0.0,
            hover_target: 0.0,
            press_weight: 0.0,
            press_target: 0.0,
        }
    }

    #[inline]
    fn is_at_rest(&self) -> bool {
        (self.hover_weight - self.hover_target).abs() <= 1e-6
            && (self.press_weight - self.press_target).abs() <= 1e-6
    }

    #[inline]
    fn is_removable(&self) -> bool {
        self.hover_target == 0.0
            && self.press_target == 0.0
            && self.hover_weight <= 1e-6
            && self.press_weight <= 1e-6
    }
}

/// Tracks smooth `0.0..=1.0` hover and press blend weights per element ID
/// (`u64`) with authentic Windows 7 `uxtheme` durations.
#[derive(Debug, Clone, Default)]
pub struct HoverTransitionMap {
    entries: BTreeMap<u64, HoverEntry>,
    hovered_id: Option<u64>,
    pressed_id: Option<u64>,
}

impl HoverTransitionMap {
    /// Creates an empty transition tracker.
    pub const fn new() -> Self {
        Self {
            entries: BTreeMap::new(),
            hovered_id: None,
            pressed_id: None,
        }
    }

    /// Marks `id` as the currently hovered element. Any previously hovered
    /// element with a different ID begins fading out over its `fade_out_ms`.
    pub fn set_hovered(&mut self, id: u64, kind: Win7ControlKind) {
        if let Some(prev) = self.hovered_id
            && prev != id
            && let Some(entry) = self.entries.get_mut(&prev)
        {
            entry.hover_target = 0.0;
        }
        self.hovered_id = Some(id);
        let entry = self.entries.entry(id).or_insert_with(|| HoverEntry::new(kind));
        entry.kind = kind;
        entry.hover_target = 1.0;
    }

    /// Clears the active hover target so any hovered element smoothly fades
    /// out over its control-specific `fade_out_ms`.
    pub fn clear_hover(&mut self) {
        if let Some(prev) = self.hovered_id.take()
            && let Some(entry) = self.entries.get_mut(&prev)
        {
            entry.hover_target = 0.0;
        }
        for entry in self.entries.values_mut() {
            entry.hover_target = 0.0;
        }
    }

    /// Marks `id` as pressed. Controls with `press_in_ms == 0.0` (including
    /// `NavButton`) snap their press weight to `1.0` immediately.
    pub fn set_pressed(&mut self, id: u64, kind: Win7ControlKind) {
        if let Some(prev) = self.pressed_id
            && prev != id
            && let Some(entry) = self.entries.get_mut(&prev)
        {
            entry.press_target = 0.0;
            if entry.kind.timings().press_out_ms <= 0.0 {
                entry.press_weight = 0.0;
            }
        }
        self.pressed_id = Some(id);
        let entry = self.entries.entry(id).or_insert_with(|| HoverEntry::new(kind));
        entry.kind = kind;
        entry.press_target = 1.0;
        if kind.timings().press_in_ms <= 0.0 {
            entry.press_weight = 1.0;
        }
    }

    /// Clears the pressed state on the currently pressed element.
    pub fn clear_pressed(&mut self) {
        if let Some(prev) = self.pressed_id.take()
            && let Some(entry) = self.entries.get_mut(&prev)
        {
            entry.press_target = 0.0;
            if entry.kind.timings().press_out_ms <= 0.0 {
                entry.press_weight = 0.0;
            }
        }
        self.entries.retain(|_, e| !e.is_removable());
    }

    /// Returns the current `0.0..=1.0` hover blend weight for `id`.
    pub fn weight(&self, id: u64) -> f32 {
        self.entries
            .get(&id)
            .map_or(0.0, |e| e.hover_weight.clamp(0.0, 1.0))
    }

    /// Returns the current `0.0..=1.0` press blend weight for `id`.
    pub fn press_weight(&self, id: u64) -> f32 {
        self.entries
            .get(&id)
            .map_or(0.0, |e| e.press_weight.clamp(0.0, 1.0))
    }

    /// Returns the currently hovered element ID, if any.
    pub const fn hovered_id(&self) -> Option<u64> {
        self.hovered_id
    }

    /// Returns the currently pressed element ID, if any.
    pub const fn pressed_id(&self) -> Option<u64> {
        self.pressed_id
    }

    /// Returns the number of tracked elements currently in the map.
    pub fn active_count(&self) -> usize {
        self.entries.len()
    }

    /// Returns `true` if any element has not yet reached its target weight.
    pub fn is_animating(&self) -> bool {
        self.entries.values().any(|e| !e.is_at_rest())
    }

    /// Advances all tracked transitions by `dt_ms` milliseconds.
    ///
    /// Returns `true` if any element changed during this step or is still
    /// mid-transition and requires a repaint. Returns `false` once all
    /// transitions are completely at rest.
    pub fn tick(&mut self, dt_ms: f32) -> bool {
        if dt_ms <= 0.0 {
            return self.is_animating();
        }

        let mut any_changed = false;
        let mut any_moving = false;

        for entry in self.entries.values_mut() {
            let timings = entry.kind.timings();

            let next_hover = step_weight(
                entry.hover_weight,
                entry.hover_target,
                dt_ms,
                timings.fade_in_ms,
                timings.fade_out_ms,
            );
            if (next_hover - entry.hover_weight).abs() > 1e-7 {
                entry.hover_weight = next_hover;
                any_changed = true;
            }

            let next_press = step_weight(
                entry.press_weight,
                entry.press_target,
                dt_ms,
                timings.press_in_ms,
                timings.press_out_ms,
            );
            if (next_press - entry.press_weight).abs() > 1e-7 {
                entry.press_weight = next_press;
                any_changed = true;
            }

            if !entry.is_at_rest() {
                any_moving = true;
            }
        }

        self.entries.retain(|_, e| !e.is_removable());

        any_changed || any_moving
    }
}

#[inline]
fn step_weight(current: f32, target: f32, dt_ms: f32, in_ms: f32, out_ms: f32) -> f32 {
    if (current - target).abs() <= 1e-6 {
        return target;
    }
    if target > current {
        if in_ms <= 0.0 {
            target
        } else {
            let next = current + dt_ms / in_ms;
            if next >= target { target } else { next }
        }
    } else if out_ms <= 0.0 {
        target
    } else {
        let next = current - dt_ms / out_ms;
        if next <= target { target } else { next }
    }
}

// ============================================================================
// Visual State Enums
// ============================================================================

/// Visual states for Windows 7 Back / Forward circular Aero glass buttons.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NavButtonVisualState {
    Normal,
    Hot,
    Pressed,
    Disabled,
}

/// Visual states for `Explorer::ListView`, `Explorer::TreeView`, and Desktop
/// icon selection/hover glass pills.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ItemVisualState {
    Normal,
    Hot,
    SelectedFocused,
    SelectedHot,
    SelectedUnfocused,
}

/// Which pane of the Windows 7 Start Menu owns an item pill.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StartMenuPane {
    /// White left program/pinned list pane (Aero blue glass pill).
    Left,
    /// Translucent dark-glass right places pane (white glass highlight).
    Right,
}

// ============================================================================
// Low-Level RGBA32 (0xAARRGGBB) Math & Blending Helpers (no_std, safe)
// ============================================================================

#[inline]
const fn argb(a: u8, r: u8, g: u8, b: u8) -> u32 {
    ((a as u32) << 24) | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
}

#[inline]
const fn rgb(r: u8, g: u8, b: u8) -> u32 {
    argb(0xFF, r, g, b)
}

#[inline]
const fn unpack_argb(c: u32) -> (u8, u8, u8, u8) {
    (
        ((c >> 24) & 0xFF) as u8,
        ((c >> 16) & 0xFF) as u8,
        ((c >> 8) & 0xFF) as u8,
        (c & 0xFF) as u8,
    )
}

#[inline]
fn lerp_u8(a: u8, b: u8, t: f32) -> u8 {
    let t = t.clamp(0.0, 1.0);
    let v = a as f32 + (b as f32 - a as f32) * t + 0.5;
    v.clamp(0.0, 255.0) as u8
}

#[inline]
fn lerp_argb(c0: u32, c1: u32, t: f32) -> u32 {
    let (a0, r0, g0, b0) = unpack_argb(c0);
    let (a1, r1, g1, b1) = unpack_argb(c1);
    argb(
        lerp_u8(a0, a1, t),
        lerp_u8(r0, r1, t),
        lerp_u8(g0, g1, t),
        lerp_u8(b0, b1, t),
    )
}

#[inline]
fn scale_alpha(color: u32, factor: f32) -> u32 {
    let (a, r, g, b) = unpack_argb(color);
    let na = ((a as f32) * factor.clamp(0.0, 1.0) + 0.5).clamp(0.0, 255.0) as u8;
    argb(na, r, g, b)
}

#[inline]
fn blend_over(dst: u32, src: u32) -> u32 {
    let (sa, sr, sg, sb) = unpack_argb(src);
    if sa == 0 {
        return dst;
    }
    if sa == 255 {
        return src;
    }
    let (da, dr, dg, db) = unpack_argb(dst);
    let sa_u = sa as u32;
    let inv = 255 - sa_u;
    let out_r = (sr as u32 * sa_u + dr as u32 * inv + 127) / 255;
    let out_g = (sg as u32 * sa_u + dg as u32 * inv + 127) / 255;
    let out_b = (sb as u32 * sa_u + db as u32 * inv + 127) / 255;
    let out_a = sa_u + (da as u32 * inv + 127) / 255;
    argb(
        out_a.min(255) as u8,
        out_r.min(255) as u8,
        out_g.min(255) as u8,
        out_b.min(255) as u8,
    )
}

#[inline]
fn put_pixel_blend(fb: &mut [u32], fb_w: u32, fb_h: u32, x: i32, y: i32, color: u32) {
    if x < 0 || y < 0 || x >= fb_w as i32 || y >= fb_h as i32 {
        return;
    }
    let idx = (y as u32 * fb_w + x as u32) as usize;
    if idx < fb.len() {
        fb[idx] = blend_over(fb[idx], color);
    }
}

/// Pure `core` `f32` square root using IEEE-754 initial guess + Newton-Raphson.
#[inline]
fn sqrt_f32(x: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    let bits = x.to_bits();
    let mut g = f32::from_bits((bits >> 1) + 0x1FC0_0000);
    g = 0.5 * (g + x / g);
    g = 0.5 * (g + x / g);
    g = 0.5 * (g + x / g);
    g = 0.5 * (g + x / g);
    g
}

/// Signed distance to an axis-aligned rounded rectangle centered at `(cx, cy)`
/// with half-extents `(hx, hy)` and corner radius `r`.
/// Negative inside, zero on the boundary, positive outside.
#[inline]
fn rounded_rect_sdf(px: f32, py: f32, cx: f32, cy: f32, hx: f32, hy: f32, r: f32) -> f32 {
    let qx = (px - cx).abs() - (hx - r).max(0.0);
    let qy = (py - cy).abs() - (hy - r).max(0.0);
    let out_x = qx.max(0.0);
    let out_y = qy.max(0.0);
    let outside = sqrt_f32(out_x * out_x + out_y * out_y);
    let inside = qx.max(qy).min(0.0);
    outside + inside - r
}

// ============================================================================
// 1. Windows 7 Circular 24x24 Aero Glass Back / Forward Button Renderer
// ============================================================================

/// Diameter in pixels of an authentic Windows 7 Explorer Back/Forward button.
pub const WIN7_NAV_BUTTON_SIZE: u32 = 24;

/// Renders a Windows 7 `ExplorerFrame.dll` circular `24x24` Aero glass Back
/// (`is_back = true`) or Forward (`is_back = false`) navigation button into
/// `fb` (`0xAARRGGBB`).
///
/// - `Normal` (`#2868B8` -> `#1B5298`) smoothly interpolates toward `Hot`
///   (`#40A8F0` -> `#1870C8` + outer cyan halo) according to `hover_t`.
/// - `Pressed` renders the sunken deep-blue orb (`#104080`) with the white
///   arrow shifted by `(+1, +1)`.
/// - `Disabled` renders muted translucent gray-blue glass with a muted arrow.
#[allow(clippy::too_many_arguments)]
pub fn render_win7_nav_button_rgba32(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    is_back: bool,
    state: NavButtonVisualState,
    hover_t: f32,
) {
    if fb_w == 0 || fb_h == 0 || fb.is_empty() {
        return;
    }

    let t = match state {
        NavButtonVisualState::Normal => hover_t.clamp(0.0, 1.0),
        NavButtonVisualState::Hot => {
            if hover_t > 0.0 {
                hover_t.clamp(0.0, 1.0)
            } else {
                1.0
            }
        }
        NavButtonVisualState::Pressed | NavButtonVisualState::Disabled => 0.0,
    };

    // Normal: #2868B8 -> #1B5298, Hot: #40A8F0 -> #1870C8
    let normal_top = rgb(0x28, 0x68, 0xB8);
    let normal_bot = rgb(0x1B, 0x52, 0x98);
    let hot_top = rgb(0x40, 0xA8, 0xF0);
    let hot_bot = rgb(0x18, 0x70, 0xC8);

    let (fill_top, fill_bot, border_col, inner_rim_col, dome_alpha, halo_strength) = match state {
        NavButtonVisualState::Normal | NavButtonVisualState::Hot => (
            lerp_argb(normal_top, hot_top, t),
            lerp_argb(normal_bot, hot_bot, t),
            lerp_argb(rgb(0x15, 0x3F, 0x76), rgb(0x1D, 0x69, 0xB4), t),
            lerp_argb(argb(0x78, 0xB6, 0xDC, 0xFF), argb(0xB8, 0xD8, 0xF5, 0xFF), t),
            0.38 + 0.14 * t,
            t,
        ),
        NavButtonVisualState::Pressed => (
            rgb(0x0D, 0x34, 0x6B),
            rgb(0x10, 0x40, 0x80),
            rgb(0x0A, 0x26, 0x4E),
            argb(0x48, 0x5A, 0x96, 0xD2),
            0.18,
            0.0,
        ),
        NavButtonVisualState::Disabled => (
            argb(0x8C, 0x9E, 0xB0, 0xC4),
            argb(0x8C, 0x7E, 0x91, 0xA6),
            argb(0x98, 0x6E, 0x80, 0x94),
            argb(0x52, 0xE6, 0xEE, 0xF6),
            0.20,
            0.0,
        ),
    };

    let cx = x as f32 + 11.5;
    let cy = y as f32 + 11.5;
    let main_r = 10.5_f32;
    let halo_outer_r = 12.2_f32;

    // Include a 1px margin around the 24x24 box for the outer cyan halo.
    let min_px = x - 1;
    let max_px = x + WIN7_NAV_BUTTON_SIZE as i32;
    let min_py = y - 1;
    let max_py = y + WIN7_NAV_BUTTON_SIZE as i32;

    for py in min_py..=max_py {
        for px in min_px..=max_px {
            let dx = px as f32 - cx;
            let dy = py as f32 - cy;
            let dist = sqrt_f32(dx * dx + dy * dy);

            // Outer cyan halo on Hot / mid-hover transition.
            if halo_strength > 0.001 && dist >= main_r - 0.5 && dist <= halo_outer_r {
                let falloff = 1.0 - ((dist - main_r).max(0.0) / (halo_outer_r - main_r));
                let halo_a = (falloff * falloff * halo_strength * 0.72).clamp(0.0, 1.0);
                if halo_a > 0.004 {
                    let halo = scale_alpha(rgb(0x64, 0xD8, 0xFF), halo_a);
                    put_pixel_blend(fb, fb_w, fb_h, px, py, halo);
                }
            }

            // Anti-aliased circle coverage.
            let cov = (main_r + 0.5 - dist).clamp(0.0, 1.0);
            if cov <= 0.0 {
                continue;
            }

            // Vertical gradient across the orb.
            let gy = ((dy + main_r) / (2.0 * main_r)).clamp(0.0, 1.0);
            let mut body = lerp_argb(fill_top, fill_bot, gy);

            // Subtle lower cyan bounce light in the bottom crescent for Aero depth.
            if state != NavButtonVisualState::Disabled && gy > 0.62 {
                let bounce = ((gy - 0.62) / 0.38) * (1.0 - (dx.abs() / main_r)).max(0.0);
                let bounce_alpha = match state {
                    NavButtonVisualState::Pressed => bounce * 0.14,
                    _ => bounce * (0.24 + 0.22 * t),
                };
                body = blend_over(body, scale_alpha(rgb(0x62, 0xC6, 0xFF), bounce_alpha));
            }

            // Top specular glass dome highlight.
            if dy < 0.8 && dist < main_r - 1.2 {
                let norm_x = dx / (main_r - 1.5);
                let dome_curve = (1.0 - norm_x * norm_x).max(0.0);
                let dome_y = ((0.8 - dy) / (main_r + 0.8)).clamp(0.0, 1.0);
                let spec = dome_curve * dome_y * dome_alpha;
                if spec > 0.004 {
                    body = blend_over(body, scale_alpha(rgb(0xFF, 0xFF, 0xFF), spec));
                }
            }

            // 1px inner bright glass rim just inside the border.
            if dist >= main_r - 2.0 && dist < main_r - 1.0 {
                let rim_factor = 1.0 - (dist - (main_r - 1.5)).abs().min(0.5) * 2.0;
                body = blend_over(body, scale_alpha(inner_rim_col, rim_factor.max(0.25)));
            }

            // 1px outer border ring.
            if dist >= main_r - 1.0 {
                let border_mix = (dist - (main_r - 1.0)).clamp(0.0, 1.0);
                body = lerp_argb(body, border_col, border_mix);
            }

            let final_col = scale_alpha(body, cov);
            put_pixel_blend(fb, fb_w, fb_h, px, py, final_col);
        }
    }

    // Crisp white arrow, shifted (+1, +1) when Pressed.
    let (shift_x, shift_y) = if state == NavButtonVisualState::Pressed {
        (1, 1)
    } else {
        (0, 0)
    };
    let arrow_col = match state {
        NavButtonVisualState::Disabled => argb(0x9E, 0xE4, 0xEC, 0xF5),
        _ => argb(0xFF, 0xFF, 0xFF, 0xFF),
    };
    let shadow_col = match state {
        NavButtonVisualState::Disabled => argb(0x28, 0x30, 0x40, 0x52),
        _ => argb(0x66, 0x0A, 0x26, 0x4E),
    };

    draw_nav_arrow(
        fb,
        fb_w,
        fb_h,
        x + shift_x,
        y + shift_y + 1,
        is_back,
        shadow_col,
    );
    draw_nav_arrow(
        fb,
        fb_w,
        fb_h,
        x + shift_x,
        y + shift_y,
        is_back,
        arrow_col,
    );
}

/// Draws a crisp 11x9 Windows 7 Explorer navigation arrow centered inside the
/// 24x24 button rect `(bx, by)`.
fn draw_nav_arrow(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    bx: i32,
    by: i32,
    is_back: bool,
    color: u32,
) {
    // 11-wide x 9-tall bitmap for left-pointing arrow, centered at local
    // x in 6..=16, y in 7..=15.
    const ARROW_LEFT: [&[u8; 11]; 9] = [
        b"....XX.....",
        b"...XXX.....",
        b"..XXX......",
        b".XXXXXXXXXX",
        b"XXXXXXXXXXX",
        b".XXXXXXXXXX",
        b"..XXX......",
        b"...XXX.....",
        b"....XX.....",
    ];

    let ox = bx + 6;
    let oy = by + 7;
    for (row_idx, row) in ARROW_LEFT.iter().enumerate() {
        for (col_idx, &ch) in row.iter().enumerate() {
            if ch == b'X' {
                let lx = if is_back {
                    col_idx as i32
                } else {
                    10 - col_idx as i32
                };
                put_pixel_blend(fb, fb_w, fb_h, ox + lx, oy + row_idx as i32, color);
            }
        }
    }
}

// ============================================================================
// 2. Shared Rounded Glass Pill Helper
// ============================================================================

struct GlassPillStyle {
    top_fill: u32,
    bot_fill: u32,
    outer_border: u32,
    inner_top_highlight: u32,
    inner_side_highlight: u32,
    radius: f32,
    alpha_scale: f32,
}

#[allow(clippy::too_many_arguments)]
fn render_rounded_glass_pill(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    style: GlassPillStyle,
) {
    if w < 2 || h < 2 || fb_w == 0 || fb_h == 0 || fb.is_empty() || style.alpha_scale <= 0.001 {
        return;
    }

    let wf = w as f32;
    let hf = h as f32;
    let cx = x as f32 + wf * 0.5;
    let cy = y as f32 + hf * 0.5;
    let hx = wf * 0.5;
    let hy = hf * 0.5;
    let r = style.radius.min(hx).min(hy);
    let denom_y = (hf - 1.0).max(1.0);

    for ry in 0..h as i32 {
        let py = y + ry;
        let gy = (ry as f32 / denom_y).clamp(0.0, 1.0);
        let row_fill = lerp_argb(style.top_fill, style.bot_fill, gy);

        for rx in 0..w as i32 {
            let px = x + rx;
            let sdf = rounded_rect_sdf(px as f32 + 0.5, py as f32 + 0.5, cx, cy, hx, hy, r);
            let cov = (0.5 - sdf).clamp(0.0, 1.0);
            if cov <= 0.0 {
                continue;
            }

            let pixel_col = if sdf >= -1.0 {
                // 1px outer border.
                style.outer_border
            } else if sdf >= -2.0 {
                // 1px inner highlight (brightest along the top edge).
                if ry == 1 {
                    blend_over(row_fill, style.inner_top_highlight)
                } else {
                    blend_over(row_fill, style.inner_side_highlight)
                }
            } else {
                row_fill
            };

            let final_col = scale_alpha(pixel_col, cov * style.alpha_scale);
            put_pixel_blend(fb, fb_w, fb_h, px, py, final_col);
        }
    }
}

// ============================================================================
// 3. Explorer ListView / TreeView / DesktopIcon Selection Pill Renderer
// ============================================================================

/// Renders an authentic Windows 7 `Explorer::ListView`, `Explorer::TreeView`,
/// or Desktop icon glass selection/hover pill into `fb` (`0xAARRGGBB`).
///
/// - `Normal`: no-op at `hover_t == 0.0`; smoothly fades the `Hot` pill during
///   fade-out when `hover_t > 0.0`.
/// - `Hot`: sky-blue glass gradient (`#EBF5FF` -> `#CEE4FE`) scaled by
///   `hover_t`, 1px rounded (`2px`) `#7DA2CE` outer border + 1px `#F4F9FF`
///   inner top highlight.
/// - `SelectedFocused`: `#DCEBFC` -> `#C1DCFC`, 1px `#7DA2CE` outer + 1px
///   `#EBF4FE` inner. Smoothly blends toward `SelectedHot` as `hover_t` rises.
/// - `SelectedHot`: `#D8E9FC` -> `#B4D4FA`, 1px `#6898CE` outer + 1px
///   `#F0F7FF` inner.
/// - `SelectedUnfocused`: `#F5F5F5` -> `#E6E6E6`, 1px `#D9D9D9` outer.
#[allow(clippy::too_many_arguments)]
pub fn render_win7_selection_pill_rgba32(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    state: ItemVisualState,
    hover_t: f32,
) {
    let clamped_t = hover_t.clamp(0.0, 1.0);

    let style = match state {
        ItemVisualState::Normal => {
            if clamped_t <= 0.001 {
                return;
            }
            GlassPillStyle {
                top_fill: rgb(0xEB, 0xF5, 0xFF),
                bot_fill: rgb(0xCE, 0xE4, 0xFE),
                outer_border: rgb(0x7D, 0xA2, 0xCE),
                inner_top_highlight: rgb(0xF4, 0xF9, 0xFF),
                inner_side_highlight: argb(0xB8, 0xF4, 0xF9, 0xFF),
                radius: 2.0,
                alpha_scale: clamped_t,
            }
        }
        ItemVisualState::Hot => {
            let scale = if clamped_t > 0.0 { clamped_t } else { 1.0 };
            GlassPillStyle {
                top_fill: rgb(0xEB, 0xF5, 0xFF),
                bot_fill: rgb(0xCE, 0xE4, 0xFE),
                outer_border: rgb(0x7D, 0xA2, 0xCE),
                inner_top_highlight: rgb(0xF4, 0xF9, 0xFF),
                inner_side_highlight: argb(0xB8, 0xF4, 0xF9, 0xFF),
                radius: 2.0,
                alpha_scale: scale,
            }
        }
        ItemVisualState::SelectedFocused => {
            // Smoothly interpolate toward SelectedHot when hover_t > 0.
            let top = lerp_argb(rgb(0xDC, 0xEB, 0xFC), rgb(0xD8, 0xE9, 0xFC), clamped_t);
            let bot = lerp_argb(rgb(0xC1, 0xDC, 0xFC), rgb(0xB4, 0xD4, 0xFA), clamped_t);
            let border = lerp_argb(rgb(0x7D, 0xA2, 0xCE), rgb(0x68, 0x98, 0xCE), clamped_t);
            let inner = lerp_argb(rgb(0xEB, 0xF4, 0xFE), rgb(0xF0, 0xF7, 0xFF), clamped_t);
            GlassPillStyle {
                top_fill: top,
                bot_fill: bot,
                outer_border: border,
                inner_top_highlight: inner,
                inner_side_highlight: scale_alpha(inner, 0.72),
                radius: 2.0,
                alpha_scale: 1.0,
            }
        }
        ItemVisualState::SelectedHot => GlassPillStyle {
            top_fill: rgb(0xD8, 0xE9, 0xFC),
            bot_fill: rgb(0xB4, 0xD4, 0xFA),
            outer_border: rgb(0x68, 0x98, 0xCE),
            inner_top_highlight: rgb(0xF0, 0xF7, 0xFF),
            inner_side_highlight: argb(0xC8, 0xF0, 0xF7, 0xFF),
            radius: 2.0,
            alpha_scale: 1.0,
        },
        ItemVisualState::SelectedUnfocused => GlassPillStyle {
            top_fill: rgb(0xF5, 0xF5, 0xF5),
            bot_fill: rgb(0xE6, 0xE6, 0xE6),
            outer_border: rgb(0xD9, 0xD9, 0xD9),
            inner_top_highlight: rgb(0xFA, 0xFA, 0xFA),
            inner_side_highlight: argb(0x80, 0xF8, 0xF8, 0xF8),
            radius: 2.0,
            alpha_scale: 1.0,
        },
    };

    render_rounded_glass_pill(fb, fb_w, fb_h, x, y, w, h, style);
}

// ============================================================================
// 4. Explorer Command Bar Button Pill Renderer
// ============================================================================

/// Renders a Windows 7 Explorer Command Bar frosted pale-blue bevel pill
/// (`#EEF5FC` -> `#D2E5F8`, 1px `#9BC0E6` border) scaled by `hover_t` or
/// depressed when `pressed` is `true`.
#[allow(clippy::too_many_arguments)]
pub fn render_win7_command_bar_pill_rgba32(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    hover_t: f32,
    pressed: bool,
) {
    let t = hover_t.clamp(0.0, 1.0);
    if !pressed && t <= 0.001 {
        return;
    }

    let style = if pressed {
        GlassPillStyle {
            top_fill: rgb(0xC6, 0xDE, 0xF5),
            bot_fill: rgb(0xDA, 0xEA, 0xFA),
            outer_border: rgb(0x74, 0xA2, 0xD2),
            inner_top_highlight: rgb(0xB2, 0xCF, 0xEE),
            inner_side_highlight: argb(0x88, 0xC0, 0xD8, 0xF2),
            radius: 2.0,
            alpha_scale: 1.0,
        }
    } else {
        GlassPillStyle {
            top_fill: rgb(0xEE, 0xF5, 0xFC),
            bot_fill: rgb(0xD2, 0xE5, 0xF8),
            outer_border: rgb(0x9B, 0xC0, 0xE6),
            inner_top_highlight: rgb(0xF8, 0xFC, 0xFF),
            inner_side_highlight: argb(0xA8, 0xF5, 0xFA, 0xFF),
            radius: 2.0,
            alpha_scale: t,
        }
    };

    render_rounded_glass_pill(fb, fb_w, fb_h, x, y, w, h, style);
}

// ============================================================================
// 5. Windows 7 Start Menu Item Pill Renderer (Left vs Right Pane)
// ============================================================================

/// Renders a Windows 7 Start Menu item highlight pill:
/// - `StartMenuPane::Left`: Aero blue glass pill (`#EEF5FC` -> `#D2E5F8`,
///   1px `#84B3E2` border).
/// - `StartMenuPane::Right`: translucent dark-glass highlight
///   (`rgba(255,255,255,0.18)` top -> `rgba(255,255,255,0.08)` bottom,
///   1px `rgba(255,255,255,0.36)` border).
#[allow(clippy::too_many_arguments)]
pub fn render_win7_start_menu_item_pill_rgba32(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    pane: StartMenuPane,
    hover_t: f32,
    pressed: bool,
) {
    let t = hover_t.clamp(0.0, 1.0);
    if !pressed && t <= 0.001 {
        return;
    }

    let style = match (pane, pressed) {
        (StartMenuPane::Left, false) => GlassPillStyle {
            top_fill: rgb(0xEE, 0xF5, 0xFC),
            bot_fill: rgb(0xD2, 0xE5, 0xF8),
            outer_border: rgb(0x84, 0xB3, 0xE2),
            inner_top_highlight: rgb(0xF9, 0xFC, 0xFF),
            inner_side_highlight: argb(0xB0, 0xF4, 0xF9, 0xFF),
            radius: 2.0,
            alpha_scale: t,
        },
        (StartMenuPane::Left, true) => GlassPillStyle {
            top_fill: rgb(0xC8, 0xDF, 0xF6),
            bot_fill: rgb(0xDA, 0xEA, 0xFA),
            outer_border: rgb(0x6B, 0x9C, 0xCE),
            inner_top_highlight: rgb(0xB8, 0xD4, 0xF0),
            inner_side_highlight: argb(0x88, 0xC6, 0xDC, 0xF2),
            radius: 2.0,
            alpha_scale: 1.0,
        },
        (StartMenuPane::Right, false) => GlassPillStyle {
            // rgba(255,255,255,0.18) -> 46, rgba(255,255,255,0.08) -> 20,
            // border rgba(255,255,255,0.36) -> 92.
            top_fill: argb(46, 0xFF, 0xFF, 0xFF),
            bot_fill: argb(20, 0xFF, 0xFF, 0xFF),
            outer_border: argb(92, 0xFF, 0xFF, 0xFF),
            inner_top_highlight: argb(64, 0xFF, 0xFF, 0xFF),
            inner_side_highlight: argb(24, 0xFF, 0xFF, 0xFF),
            radius: 2.0,
            alpha_scale: t,
        },
        (StartMenuPane::Right, true) => GlassPillStyle {
            top_fill: argb(62, 0xFF, 0xFF, 0xFF),
            bot_fill: argb(30, 0xFF, 0xFF, 0xFF),
            outer_border: argb(112, 0xFF, 0xFF, 0xFF),
            inner_top_highlight: argb(40, 0xFF, 0xFF, 0xFF),
            inner_side_highlight: argb(20, 0xFF, 0xFF, 0xFF),
            radius: 2.0,
            alpha_scale: 1.0,
        },
    };

    render_rounded_glass_pill(fb, fb_w, fb_h, x, y, w, h, style);
}

// ============================================================================
// 6. Authentic Start Menu Item Lists (ZERO Invented Descriptions)
// ============================================================================

/// Authentic Windows XP pinned Start Menu header items `(bold_title, subtitle)`.
pub fn authentic_xp_pinned_items() -> &'static [(&'static str, &'static str)] {
    &[
        ("Internet", "Internet Explorer"),
        ("E-mail", "Outlook Express"),
    ]
}

/// Authentic Windows 7 Start Menu left-pane program items.
/// Strictly single-line names with zero subtitles or invented descriptions.
pub fn authentic_win7_start_items() -> &'static [&'static str] {
    &[
        "Getting Started",
        "Windows Media Center",
        "Calculator",
        "Sticky Notes",
        "Snipping Tool",
        "Paint",
        "Remote Desktop Connection",
        "Magnifier",
        "Solitaire",
    ]
}

/// Authentic Windows 7 Start Menu right-pane places list.
/// Strictly single-line labels with zero subtitles.
pub fn authentic_win7_start_right_pane_items() -> &'static [&'static str] {
    &[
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
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;
    use alloc::vec::Vec;

    fn count_diff_pixels(a: &[u32], b: &[u32]) -> usize {
        a.iter().zip(b.iter()).filter(|(x, y)| x != y).count()
    }

    #[test]
    fn transition_timings_match_authentic_win7_uxtheme() {
        let cases = [
            (Win7ControlKind::NavButton, 150.0, 200.0),
            (Win7ControlKind::DesktopIcon, 120.0, 180.0),
            (Win7ControlKind::ExplorerTreeItem, 100.0, 150.0),
            (Win7ControlKind::ExplorerListItem, 100.0, 150.0),
            (Win7ControlKind::CommandBarButton, 120.0, 160.0),
            (Win7ControlKind::StartMenuItem, 90.0, 140.0),
        ];

        for (kind, fade_in, fade_out) in cases {
            let mut map = HoverTransitionMap::new();
            assert!(!map.tick(16.0), "empty map must be at rest");

            map.set_hovered(42, kind);
            assert!(map.is_animating());

            // Halfway through fade-in.
            assert!(map.tick(fade_in * 0.5));
            let mid_in = map.weight(42);
            assert!(
                (mid_in - 0.5).abs() < 1e-4,
                "{kind:?} expected 0.5 at half fade-in, got {mid_in}"
            );

            // Finish fade-in.
            assert!(map.tick(fade_in * 0.5));
            assert!((map.weight(42) - 1.0).abs() < 1e-5);
            assert!(!map.is_animating());
            assert!(
                !map.tick(16.0),
                "{kind:?} tick() must stop returning true at rest"
            );

            // Begin fade-out.
            map.clear_hover();
            assert!(map.is_animating());
            assert!(map.tick(fade_out * 0.5));
            let mid_out = map.weight(42);
            assert!(
                (mid_out - 0.5).abs() < 1e-4,
                "{kind:?} expected 0.5 at half fade-out, got {mid_out}"
            );

            // Finish fade-out and prune.
            assert!(map.tick(fade_out * 0.5));
            assert_eq!(map.weight(42), 0.0);
            assert_eq!(map.active_count(), 0);
            assert!(
                !map.tick(16.0),
                "{kind:?} tick() must return false once faded out"
            );
        }
    }

    #[test]
    fn nav_button_press_is_instant_and_crossfade_works() {
        let mut map = HoverTransitionMap::new();
        map.set_hovered(1, Win7ControlKind::NavButton);
        assert!(map.tick(150.0));
        assert!((map.weight(1) - 1.0).abs() < 1e-5);

        // Instant press (0ms).
        map.set_pressed(1, Win7ControlKind::NavButton);
        assert_eq!(map.press_weight(1), 1.0);
        map.clear_pressed();
        assert_eq!(map.press_weight(1), 0.0);

        // Switch hover to element 2: element 1 fades out (200ms) while element 2 fades in (150ms).
        map.set_hovered(2, Win7ControlKind::NavButton);
        assert!(map.tick(100.0));
        assert!((map.weight(1) - 0.5).abs() < 1e-4);
        assert!((map.weight(2) - (100.0 / 150.0)).abs() < 1e-4);

        // After another 100ms, both reach rest.
        assert!(map.tick(100.0));
        assert_eq!(map.weight(1), 0.0);
        assert_eq!(map.weight(2), 1.0);
        assert!(!map.tick(16.0));
    }

    #[test]
    fn nav_button_states_and_back_forward_orientation_differ() {
        let w = 32_u32;
        let h = 32_u32;
        let bg = rgb(0xE8, 0xEF, 0xF7);

        let render_state = |is_back: bool, state: NavButtonVisualState, hover_t: f32| -> Vec<u32> {
            let mut fb = vec![bg; (w * h) as usize];
            render_win7_nav_button_rgba32(&mut fb, w, h, 4, 4, is_back, state, hover_t);
            fb
        };

        let normal = render_state(true, NavButtonVisualState::Normal, 0.0);
        let mid_hover = render_state(true, NavButtonVisualState::Normal, 0.5);
        let hot = render_state(true, NavButtonVisualState::Hot, 1.0);
        let pressed = render_state(true, NavButtonVisualState::Pressed, 0.0);
        let disabled = render_state(true, NavButtonVisualState::Disabled, 0.0);
        let forward = render_state(false, NavButtonVisualState::Normal, 0.0);

        assert!(count_diff_pixels(&normal, &hot) > 200);
        assert!(count_diff_pixels(&normal, &mid_hover) > 100);
        assert!(count_diff_pixels(&mid_hover, &hot) > 100);
        assert!(count_diff_pixels(&normal, &pressed) > 200);
        assert!(count_diff_pixels(&normal, &disabled) > 200);
        assert!(count_diff_pixels(&normal, &forward) > 20);

        // Hot must add outer cyan halo pixels right outside the orb edge (dist ~ 11.5).
        // Button is at (4, 4), center is (15.5, 15.5), pixel (15, 4) is at dist 11.5.
        let halo_idx = (4 * w + 15) as usize;
        assert_eq!(normal[halo_idx], bg);
        assert_ne!(hot[halo_idx], bg, "Hot button must render outer cyan halo");

        // Pressed shifts the white arrow tip (+1, +1) relative to Normal.
        // Back arrow tip is at local (6, 11) -> fb (10, 15).
        let normal_tip = normal[(15 * w + 10) as usize];
        let pressed_shifted_tip = pressed[(16 * w + 11) as usize];
        assert_eq!(normal_tip, rgb(0xFF, 0xFF, 0xFF));
        assert_eq!(pressed_shifted_tip, rgb(0xFF, 0xFF, 0xFF));
        assert_ne!(pressed[(15 * w + 10) as usize], rgb(0xFF, 0xFF, 0xFF));
    }

    #[test]
    fn selection_pills_distinguish_all_visual_states() {
        let w = 120_u32;
        let h = 28_u32;
        let bg = rgb(0xFF, 0xFF, 0xFF);

        let render_pill = |state: ItemVisualState, hover_t: f32| -> Vec<u32> {
            let mut fb = vec![bg; (w * h) as usize];
            render_win7_selection_pill_rgba32(&mut fb, w, h, 4, 2, 112, 24, state, hover_t);
            fb
        };

        let normal_rest = render_pill(ItemVisualState::Normal, 0.0);
        assert!(normal_rest.iter().all(|&p| p == bg));

        let hot_half = render_pill(ItemVisualState::Hot, 0.5);
        let hot_full = render_pill(ItemVisualState::Hot, 1.0);
        let sel_focused = render_pill(ItemVisualState::SelectedFocused, 0.0);
        let sel_hot = render_pill(ItemVisualState::SelectedHot, 1.0);
        let sel_unfocused = render_pill(ItemVisualState::SelectedUnfocused, 0.0);

        assert!(count_diff_pixels(&normal_rest, &hot_half) > 500);
        assert!(count_diff_pixels(&hot_half, &hot_full) > 500);
        assert!(count_diff_pixels(&hot_full, &sel_focused) > 500);
        assert!(count_diff_pixels(&sel_focused, &sel_hot) > 500);
        assert!(count_diff_pixels(&sel_focused, &sel_unfocused) > 500);

        // Center pixel checks:
        // SelectedUnfocused is neutral gray (r == g == b), while Hot/SelectedFocused are blue-tinted.
        let center_idx = (14 * w + 60) as usize;
        let (_, ur, ug, ub) = unpack_argb(sel_unfocused[center_idx]);
        assert_eq!(ur, ug);
        assert_eq!(ug, ub);
        assert!((0xE6..=0xF5).contains(&ur));

        let (_, hr, _, hb) = unpack_argb(hot_full[center_idx]);
        assert!(hb > hr, "Hot pill must be sky-blue tinted");

        let (_, fr, _, fb_ch) = unpack_argb(sel_focused[center_idx]);
        assert!(fb_ch > fr, "SelectedFocused pill must be blue tinted");
    }

    #[test]
    fn command_bar_and_start_menu_pills_render_distinct_panes() {
        let w = 140_u32;
        let h = 30_u32;

        // Command Bar: borderless at rest, frosted pale-blue on hover, deeper when pressed.
        let mut cb_rest = vec![rgb(0xF1, 0xF5, 0xFB); (w * h) as usize];
        let cb_orig = cb_rest.clone();
        render_win7_command_bar_pill_rgba32(&mut cb_rest, w, h, 4, 3, 120, 24, 0.0, false);
        assert_eq!(cb_rest, cb_orig);

        let mut cb_hot = cb_orig.clone();
        render_win7_command_bar_pill_rgba32(&mut cb_hot, w, h, 4, 3, 120, 24, 1.0, false);
        let mut cb_pressed = cb_orig.clone();
        render_win7_command_bar_pill_rgba32(&mut cb_pressed, w, h, 4, 3, 120, 24, 1.0, true);
        assert!(count_diff_pixels(&cb_orig, &cb_hot) > 500);
        assert!(count_diff_pixels(&cb_hot, &cb_pressed) > 500);

        // Start Menu Left Pane (Aero blue glass over white) vs Right Pane (white translucent over dark glass).
        let mut sm_left = vec![rgb(0xFF, 0xFF, 0xFF); (w * h) as usize];
        render_win7_start_menu_item_pill_rgba32(
            &mut sm_left,
            w,
            h,
            4,
            3,
            120,
            24,
            StartMenuPane::Left,
            1.0,
            false,
        );
        let (_, lr, _, lb) = unpack_argb(sm_left[(15 * w + 64) as usize]);
        assert!(lb > lr, "Start Menu left pane pill must be Aero blue");

        let dark_glass = rgb(0x1E, 0x2E, 0x42);
        let mut sm_right = vec![dark_glass; (w * h) as usize];
        render_win7_start_menu_item_pill_rgba32(
            &mut sm_right,
            w,
            h,
            4,
            3,
            120,
            24,
            StartMenuPane::Right,
            1.0,
            false,
        );
        // Top of right-pane pill must be brighter than bottom (0.18 vs 0.08 white overlay)
        // and brighter than the dark glass background.
        let (_, top_r, _, _) = unpack_argb(sm_right[(7 * w + 64) as usize]);
        let (_, bot_r, _, _) = unpack_argb(sm_right[(23 * w + 64) as usize]);
        let (_, bg_r, _, _) = unpack_argb(dark_glass);
        assert!(top_r > bot_r, "Right pane top must be brighter than bottom");
        assert!(bot_r > bg_r, "Right pane bottom must lift dark glass");
    }

    #[test]
    fn authentic_start_menu_items_have_zero_invented_subtitles() {
        assert_eq!(
            authentic_xp_pinned_items(),
            &[
                ("Internet", "Internet Explorer"),
                ("E-mail", "Outlook Express"),
            ]
        );

        let win7_left = authentic_win7_start_items();
        assert!(!win7_left.is_empty());
        for item in win7_left {
            assert!(!item.is_empty());
            assert!(
                !item.contains('\n') && !item.contains('\t'),
                "Win 7 Start item must be single-line: {item:?}"
            );
            assert!(
                !item.contains(" - ") && !item.contains(':'),
                "Win 7 Start item must have zero subtitles/descriptions: {item:?}"
            );
        }

        let win7_right = authentic_win7_start_right_pane_items();
        assert!(!win7_right.is_empty());
        for item in win7_right {
            assert!(!item.contains('\n') && !item.contains(" - "));
        }
    }
}
