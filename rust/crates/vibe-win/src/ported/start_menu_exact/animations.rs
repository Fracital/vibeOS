//! Authentic per-edition Windows Start Menu animation state machines, easing
//! curves, and exact UI design metrics spanning Windows 95/98/2000, XP Luna,
//! Windows 7 Aero, Windows 8.1 Metro, Windows 10 Fluent, and Windows 11 Mica.
//!
//! PORT-REF: explorer.exe:startmnu.cpp:StartMenuHost_Animate
//! PORT-REF: user32.dll:mndstry.c:SPI_GETMENUANIMATION / SPI_GETMENUSHOWDELAY
//! PORT-REF: twinui.dll:StartView_FluentReveal / WinUI3_SpringEntrance

#![forbid(unsafe_code)]

use crate::ported::start_menu_exact::{Rect, Rgba};
use crate::ported::text_render::{draw_text_rgba32, TextStyle};

/// All 6 distinct Windows Start Menu design & animation eras.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StartMenuEra {
    /// Windows 95 / 98 / Me / 2000 Classic Start Menu.
    Win95_98_2k,
    /// Windows XP Luna two-column Start Menu.
    WinXpLuna,
    /// Windows 7 Aero Glass Start Menu.
    Win7Aero,
    /// Windows 8.1 Metro Start Screen / All Apps overlay.
    Win81Metro,
    /// Windows 10 Fluent 3-column Start Menu with Reveal Highlight.
    Win10Fluent,
    /// Windows 11 centered floating Mica Start Menu.
    Win11Mica,
}

impl StartMenuEra {
    pub const ALL: [StartMenuEra; 6] = [
        Self::Win95_98_2k,
        Self::WinXpLuna,
        Self::Win7Aero,
        Self::Win81Metro,
        Self::Win10Fluent,
        Self::Win11Mica,
    ];

    /// Exact Windows animation timing constants (milliseconds and pixel distances) for this era.
    pub const fn timings(self) -> StartMenuAnimTimings {
        match self {
            Self::Win95_98_2k => StartMenuAnimTimings {
                open_ms: 150.0,
                close_ms: 100.0,
                all_programs_ms: 150.0,
                submenu_delay_ms: 400.0, // SPI_GETMENUSHOWDELAY default
                orb_glow_ms: 0.0,
                user_tile_ms: 0.0,
                slide_distance_px: 18.0,
                zoom_start: 1.0,
            },
            Self::WinXpLuna => StartMenuAnimTimings {
                open_ms: 150.0,
                close_ms: 110.0,
                all_programs_ms: 180.0,
                submenu_delay_ms: 400.0,
                orb_glow_ms: 0.0,
                user_tile_ms: 0.0,
                slide_distance_px: 0.0,
                zoom_start: 1.0,
            },
            Self::Win7Aero => StartMenuAnimTimings {
                open_ms: 180.0,
                close_ms: 140.0,
                all_programs_ms: 220.0,
                submenu_delay_ms: 400.0,
                orb_glow_ms: 120.0,
                user_tile_ms: 150.0,
                slide_distance_px: 0.0,
                zoom_start: 1.0,
            },
            Self::Win81Metro => StartMenuAnimTimings {
                open_ms: 250.0,
                close_ms: 180.0,
                all_programs_ms: 240.0,
                submenu_delay_ms: 0.0,
                orb_glow_ms: 0.0,
                user_tile_ms: 0.0,
                slide_distance_px: 0.0,
                zoom_start: 0.94,
            },
            Self::Win10Fluent => StartMenuAnimTimings {
                open_ms: 167.0,
                close_ms: 120.0,
                all_programs_ms: 167.0,
                submenu_delay_ms: 0.0,
                orb_glow_ms: 0.0,
                user_tile_ms: 0.0,
                slide_distance_px: 24.0,
                zoom_start: 1.0,
            },
            Self::Win11Mica => StartMenuAnimTimings {
                open_ms: 250.0,
                close_ms: 167.0,
                all_programs_ms: 220.0,
                submenu_delay_ms: 0.0,
                orb_glow_ms: 0.0,
                user_tile_ms: 0.0,
                slide_distance_px: 36.0,
                zoom_start: 1.0,
            },
        }
    }

    /// Exact visual design tokens and layout metrics for this era.
    pub const fn design_spec(self) -> StartMenuDesignSpec {
        match self {
            Self::Win95_98_2k => StartMenuDesignSpec {
                menu_width: 196,
                menu_height: 292,
                corner_radius: 0,
                centered_floating: false,
                header_grad_top: Rgba::from_hex(0x000080),
                header_grad_bottom: Rgba::from_hex(0x1084D0),
                body_bg: Rgba::from_hex(0xD4D0C8),
                secondary_bg: Rgba::from_hex(0xD4D0C8),
                outer_border: Rgba::from_hex(0x404040),
                inner_specular: Rgba::from_hex(0xFFFFFF),
                accent_color: Rgba::from_hex(0x0A246A),
                avatar_size: 0,
                rail_width: 0,
                apps_col_width: 175,
                tiles_col_width: 0,
                pinned_cols: 0,
                recommended_cols: 0,
                search_placeholder: None,
                logoff_icon_color: Rgba::from_hex(0xE8961C),
                power_icon_color: Rgba::from_hex(0xC03020),
                has_shut_down_split: false,
                reveal_radius_px: 0.0,
            },
            Self::WinXpLuna => StartMenuDesignSpec {
                menu_width: 380,
                menu_height: 468,
                corner_radius: 8,
                centered_floating: false,
                header_grad_top: Rgba::from_hex(0x1868CE),
                header_grad_bottom: Rgba::from_hex(0x4092E8),
                body_bg: Rgba::from_hex(0xFFFFFF),
                secondary_bg: Rgba::from_hex(0xD3E5FA),
                outer_border: Rgba::from_hex(0x0F4DA8),
                inner_specular: Rgba::from_hex(0x9BC7F6),
                accent_color: Rgba::from_hex(0x2F71CD),
                avatar_size: 48,
                rail_width: 0,
                apps_col_width: 190,
                tiles_col_width: 190,
                pinned_cols: 0,
                recommended_cols: 0,
                search_placeholder: None,
                logoff_icon_color: Rgba::from_hex(0xE8961C),
                power_icon_color: Rgba::from_hex(0xD94626),
                has_shut_down_split: false,
                reveal_radius_px: 0.0,
            },
            Self::Win7Aero => StartMenuDesignSpec {
                menu_width: 405,
                menu_height: 492,
                corner_radius: 7,
                centered_floating: false,
                header_grad_top: Rgba::new(0x28, 0x48, 0x70, 0xDC),
                header_grad_bottom: Rgba::new(0x1D, 0x35, 0x54, 0xE6),
                body_bg: Rgba::from_hex(0xFFFFFF),
                secondary_bg: Rgba::new(0x20, 0x3A, 0x5C, 0xDC),
                outer_border: Rgba::from_hex(0x1C2E45),
                inner_specular: Rgba::new(0xFF, 0xFF, 0xFF, 0x8C),
                accent_color: Rgba::from_hex(0x3399FF),
                avatar_size: 48,
                rail_width: 0,
                apps_col_width: 244,
                tiles_col_width: 145,
                pinned_cols: 0,
                recommended_cols: 0,
                search_placeholder: Some("Search programs and files"),
                logoff_icon_color: Rgba::from_hex(0x4C8EDA),
                power_icon_color: Rgba::from_hex(0x4C8EDA),
                has_shut_down_split: true,
                reveal_radius_px: 0.0,
            },
            Self::Win81Metro => StartMenuDesignSpec {
                menu_width: 640,
                menu_height: 440,
                corner_radius: 0,
                centered_floating: false,
                header_grad_top: Rgba::from_hex(0x180052),
                header_grad_bottom: Rgba::from_hex(0x2B0078),
                body_bg: Rgba::from_hex(0x180052),
                secondary_bg: Rgba::from_hex(0x2B0078),
                outer_border: Rgba::from_hex(0x180052),
                inner_specular: Rgba::new(0xFF, 0xFF, 0xFF, 0x24),
                accent_color: Rgba::from_hex(0x008A00),
                avatar_size: 40,
                rail_width: 0,
                apps_col_width: 220,
                tiles_col_width: 420,
                pinned_cols: 4,
                recommended_cols: 0,
                search_placeholder: None,
                logoff_icon_color: Rgba::from_hex(0xFFFFFF),
                power_icon_color: Rgba::from_hex(0xFFFFFF),
                has_shut_down_split: false,
                reveal_radius_px: 0.0,
            },
            Self::Win10Fluent => StartMenuDesignSpec {
                menu_width: 640,
                menu_height: 520,
                corner_radius: 0,
                centered_floating: false,
                header_grad_top: Rgba::new(0x1F, 0x1F, 0x1F, 0xEC),
                header_grad_bottom: Rgba::new(0x1F, 0x1F, 0x1F, 0xF2),
                body_bg: Rgba::new(0x1F, 0x1F, 0x1F, 0xEC),
                secondary_bg: Rgba::new(0x2B, 0x2B, 0x2B, 0xEC),
                outer_border: Rgba::from_hex(0x3D3D3D),
                inner_specular: Rgba::new(0xFF, 0xFF, 0xFF, 0x28),
                accent_color: Rgba::from_hex(0x0078D7),
                avatar_size: 24,
                rail_width: 48,
                apps_col_width: 256,
                tiles_col_width: 336,
                pinned_cols: 3,
                recommended_cols: 0,
                search_placeholder: None,
                logoff_icon_color: Rgba::from_hex(0xFFFFFF),
                power_icon_color: Rgba::from_hex(0xFFFFFF),
                has_shut_down_split: false,
                reveal_radius_px: 96.0,
            },
            Self::Win11Mica => StartMenuDesignSpec {
                menu_width: 640,
                menu_height: 680,
                corner_radius: 8,
                centered_floating: true,
                header_grad_top: Rgba::new(0xF3, 0xF3, 0xF3, 0xF0),
                header_grad_bottom: Rgba::new(0xEC, 0xEC, 0xEC, 0xF0),
                body_bg: Rgba::new(0xF3, 0xF3, 0xF3, 0xF2),
                secondary_bg: Rgba::new(0xE8, 0xE8, 0xE8, 0xF2),
                outer_border: Rgba::new(0x00, 0x00, 0x00, 0x1C),
                inner_specular: Rgba::new(0xFF, 0xFF, 0xFF, 0x99),
                accent_color: Rgba::from_hex(0x0067C0),
                avatar_size: 32,
                rail_width: 0,
                apps_col_width: 640,
                tiles_col_width: 0,
                pinned_cols: 6,
                recommended_cols: 2,
                search_placeholder: Some("Search for apps, settings, and documents"),
                logoff_icon_color: Rgba::from_hex(0x1A1A1A),
                power_icon_color: Rgba::from_hex(0x1A1A1A),
                has_shut_down_split: false,
                reveal_radius_px: 0.0,
            },
        }
    }
}

/// Per-era animation durations and motion distances.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StartMenuAnimTimings {
    pub open_ms: f32,
    pub close_ms: f32,
    pub all_programs_ms: f32,
    pub submenu_delay_ms: f32,
    pub orb_glow_ms: f32,
    pub user_tile_ms: f32,
    pub slide_distance_px: f32,
    pub zoom_start: f32,
}

/// Per-era Start Menu design metrics and color tokens.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StartMenuDesignSpec {
    pub menu_width: i32,
    pub menu_height: i32,
    pub corner_radius: i32,
    pub centered_floating: bool,
    pub header_grad_top: Rgba,
    pub header_grad_bottom: Rgba,
    pub body_bg: Rgba,
    pub secondary_bg: Rgba,
    pub outer_border: Rgba,
    pub inner_specular: Rgba,
    pub accent_color: Rgba,
    pub avatar_size: i32,
    pub rail_width: i32,
    pub apps_col_width: i32,
    pub tiles_col_width: i32,
    pub pinned_cols: u8,
    pub recommended_cols: u8,
    pub search_placeholder: Option<&'static str>,
    pub logoff_icon_color: Rgba,
    pub power_icon_color: Rgba,
    pub has_shut_down_split: bool,
    pub reveal_radius_px: f32,
}

/// Evaluated visual transform for the current animation frame.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StartMenuAnimFrame {
    pub visible: bool,
    /// Menu overall opacity in `0.0..=1.0`.
    pub alpha: f32,
    /// Vertical offset in logical pixels (`> 0` starts below final resting position and slides up to `0.0`).
    pub translate_y_px: f32,
    /// Uniform scale factor (`0.94 -> 1.0` on Win 8.1 Metro, `1.0` elsewhere).
    pub scale: f32,
    /// `0.0` = main view / pinned view, `1.0` = All Programs / All Apps view.
    pub all_programs_slide: f32,
    /// Win 7 Aero Start Orb glow intensity in `0.0..=1.0`.
    pub orb_glow: f32,
    /// Win 7 Aero right-pane user tile crossfade blend in `0.0..=1.0`.
    pub user_tile_blend: f32,
    /// Whether the hovered Classic/XP submenu is currently expanded.
    pub submenu_open: bool,
}

/// Standard cubic-out easing `1 - (1 - t)^3`.
pub fn ease_cubic_out(t: f32) -> f32 {
    let x = t.clamp(0.0, 1.0);
    let inv = 1.0 - x;
    1.0 - inv * inv * inv
}

/// Windows 10 Fluent decelerate curve: `cubic-bezier(0.1, 0.9, 0.2, 1.0)`.
pub fn ease_fluent_decelerate(t: f32) -> f32 {
    cubic_bezier(t.clamp(0.0, 1.0), 0.1, 0.9, 0.2, 1.0)
}

/// Windows 11 WinUI 3 spring-out entrance curve (fast launch, subtle damped settle).
pub fn ease_win11_spring_out(t: f32) -> f32 {
    let x = t.clamp(0.0, 1.0);
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    // Damped spring approximation matching WinUI 3 entrance (zeta ~ 0.85, omega ~ 10.5).
    let decay = (-7.5 * x).exp();
    let osc = (1.0 - decay * ((9.5 * x).cos() + 0.45 * (9.5 * x).sin())).clamp(0.0, 1.03);
    // Blend cleanly to 1.0 near end so there is no snap.
    let end_blend = ((x - 0.85) / 0.15).clamp(0.0, 1.0);
    osc * (1.0 - end_blend) + end_blend
}

fn cubic_bezier(x: f32, x1: f32, y1: f32, x2: f32, y2: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    let mut u = x;
    for _ in 0..6 {
        let inv = 1.0 - u;
        let bx = 3.0 * inv * inv * u * x1 + 3.0 * inv * u * u * x2 + u * u * u;
        let dx = 3.0 * inv * inv * x1 + 6.0 * inv * u * (x2 - x1) + 3.0 * u * u * (1.0 - x2);
        if dx.abs() < 1e-6 {
            break;
        }
        u = (u - (bx - x) / dx).clamp(0.0, 1.0);
    }
    let inv = 1.0 - u;
    3.0 * inv * inv * u * y1 + 3.0 * inv * u * u * y2 + u * u * u
}

/// Per-edition Start Menu animation state machine.
#[derive(Debug, Clone)]
pub struct StartMenuAnimState {
    pub era: StartMenuEra,
    pub target_open: bool,
    pub open_progress: f32,
    pub target_all_programs: bool,
    pub all_programs_progress: f32,
    pub orb_hovered: bool,
    pub orb_glow_progress: f32,
    pub hovered_submenu_id: Option<u32>,
    pub open_submenu_id: Option<u32>,
    pub submenu_hover_ms: f32,
    pub active_user_tile_icon: u32,
    pub previous_user_tile_icon: u32,
    pub user_tile_blend: f32,
    pub pointer_x: f32,
    pub pointer_y: f32,
    pub pointer_inside: bool,
}

impl StartMenuAnimState {
    pub fn new(era: StartMenuEra) -> Self {
        Self {
            era,
            target_open: false,
            open_progress: 0.0,
            target_all_programs: false,
            all_programs_progress: 0.0,
            orb_hovered: false,
            orb_glow_progress: 0.0,
            hovered_submenu_id: None,
            open_submenu_id: None,
            submenu_hover_ms: 0.0,
            active_user_tile_icon: 0,
            previous_user_tile_icon: 0,
            user_tile_blend: 1.0,
            pointer_x: 0.0,
            pointer_y: 0.0,
            pointer_inside: false,
        }
    }

    /// Triggers the era's authentic open animation.
    pub fn open(&mut self) {
        self.target_open = true;
    }

    /// Triggers the era's close animation and resets transient submenu state.
    pub fn close(&mut self) {
        self.target_open = false;
        self.hovered_submenu_id = None;
        self.open_submenu_id = None;
        self.submenu_hover_ms = 0.0;
    }

    /// Toggles All Programs / All Apps view transition.
    pub fn set_all_programs(&mut self, show: bool) {
        self.target_all_programs = show;
    }

    /// Sets Win 7 Aero Start Orb hover/active state (120ms crossfade).
    pub fn set_orb_hovered(&mut self, hovered: bool) {
        self.orb_hovered = hovered;
    }

    /// Updates hovered submenu item (triggers after 400ms `SPI_GETMENUSHOWDELAY`).
    pub fn hover_submenu(&mut self, submenu_id: Option<u32>) {
        if self.hovered_submenu_id != submenu_id {
            self.hovered_submenu_id = submenu_id;
            self.submenu_hover_ms = 0.0;
            if submenu_id.is_none() {
                self.open_submenu_id = None;
            }
        }
    }

    /// Triggers Win 7 Aero right-pane user-tile icon 150ms crossfade.
    pub fn hover_right_pane_item(&mut self, icon_id: u32) {
        if self.active_user_tile_icon != icon_id {
            self.previous_user_tile_icon = self.active_user_tile_icon;
            self.active_user_tile_icon = icon_id;
            self.user_tile_blend = 0.0;
        }
    }

    /// Updates pointer position in Start Menu local coordinates (used for Win 10 Fluent Reveal & Win 8.1 Metro tilt).
    pub fn set_pointer(&mut self, x: f32, y: f32, inside: bool) {
        self.pointer_x = x;
        self.pointer_y = y;
        self.pointer_inside = inside;
    }

    /// Advances all active transitions by `dt_ms` milliseconds and returns the evaluated frame.
    pub fn tick(&mut self, dt_ms: f32) -> StartMenuAnimFrame {
        let dt = dt_ms.max(0.0);
        let t = self.era.timings();

        // 1. Open / close progress.
        if self.target_open {
            if t.open_ms > 0.0 {
                self.open_progress = (self.open_progress + dt / t.open_ms).min(1.0);
            } else {
                self.open_progress = 1.0;
            }
        } else if t.close_ms > 0.0 {
            self.open_progress = (self.open_progress - dt / t.close_ms).max(0.0);
        } else {
            self.open_progress = 0.0;
        }

        // 2. All Programs / All Apps slide progress.
        if self.target_all_programs {
            if t.all_programs_ms > 0.0 {
                self.all_programs_progress =
                    (self.all_programs_progress + dt / t.all_programs_ms).min(1.0);
            } else {
                self.all_programs_progress = 1.0;
            }
        } else if t.all_programs_ms > 0.0 {
            self.all_programs_progress =
                (self.all_programs_progress - dt / t.all_programs_ms).max(0.0);
        } else {
            self.all_programs_progress = 0.0;
        }

        // 3. Win 7 Aero Start Orb 120ms glow crossfade.
        let orb_target = self.orb_hovered || self.target_open;
        if t.orb_glow_ms > 0.0 {
            if orb_target {
                self.orb_glow_progress = (self.orb_glow_progress + dt / t.orb_glow_ms).min(1.0);
            } else {
                self.orb_glow_progress = (self.orb_glow_progress - dt / t.orb_glow_ms).max(0.0);
            }
        } else {
            self.orb_glow_progress = if orb_target { 1.0 } else { 0.0 };
        }

        // 4. Win 7 Aero 150ms user-tile icon crossfade.
        if t.user_tile_ms > 0.0 && self.user_tile_blend < 1.0 {
            self.user_tile_blend = (self.user_tile_blend + dt / t.user_tile_ms).min(1.0);
        } else {
            self.user_tile_blend = 1.0;
        }

        // 5. Classic / XP / Win 7 400ms SPI_GETMENUSHOWDELAY submenu hover timer.
        if let Some(id) = self.hovered_submenu_id {
            if self.open_submenu_id != Some(id) {
                self.submenu_hover_ms += dt;
                if self.submenu_hover_ms >= t.submenu_delay_ms {
                    self.open_submenu_id = Some(id);
                }
            }
        }

        self.current_frame()
    }

    /// Evaluates the current animation frame without advancing time.
    pub fn current_frame(&self) -> StartMenuAnimFrame {
        let t = self.era.timings();
        let p = self.open_progress.clamp(0.0, 1.0);
        let eased_open = match self.era {
            StartMenuEra::Win95_98_2k | StartMenuEra::WinXpLuna => ease_cubic_out(p),
            StartMenuEra::Win7Aero | StartMenuEra::Win81Metro => ease_cubic_out(p),
            StartMenuEra::Win10Fluent => ease_fluent_decelerate(p),
            StartMenuEra::Win11Mica => ease_win11_spring_out(p),
        };

        let all_programs_slide = match self.era {
            StartMenuEra::Win10Fluent => ease_fluent_decelerate(self.all_programs_progress),
            _ => ease_cubic_out(self.all_programs_progress),
        };

        let translate_y_px = t.slide_distance_px * (1.0 - eased_open);
        let scale = t.zoom_start + (1.0 - t.zoom_start) * eased_open;
        let alpha = p.clamp(0.0, 1.0);

        StartMenuAnimFrame {
            visible: p > 0.001,
            alpha,
            translate_y_px,
            scale,
            all_programs_slide,
            orb_glow: ease_cubic_out(self.orb_glow_progress),
            user_tile_blend: ease_cubic_out(self.user_tile_blend),
            submenu_open: self.open_submenu_id.is_some(),
        }
    }

    /// Returns `true` if any transition timer is still in flight.
    pub fn is_animating(&self) -> bool {
        let open_moving = (self.target_open && self.open_progress < 1.0)
            || (!self.target_open && self.open_progress > 0.0);
        let all_moving = (self.target_all_programs && self.all_programs_progress < 1.0)
            || (!self.target_all_programs && self.all_programs_progress > 0.0);
        let orb_target = self.orb_hovered || self.target_open;
        let orb_moving = self.era.timings().orb_glow_ms > 0.0
            && ((orb_target && self.orb_glow_progress < 1.0)
                || (!orb_target && self.orb_glow_progress > 0.0));
        let tile_moving = self.user_tile_blend < 1.0;
        let submenu_waiting = self.hovered_submenu_id.is_some()
            && self.open_submenu_id != self.hovered_submenu_id;
        open_moving || all_moving || orb_moving || tile_moving || submenu_waiting
    }

    /// Computes Windows 10 Fluent Reveal pointer-proximity border highlight alpha (`0.0..=1.0`).
    pub fn reveal_border_alpha(&self, rect: Rect) -> f32 {
        let radius = self.era.design_spec().reveal_radius_px;
        if radius <= 0.0 || !self.pointer_inside {
            return 0.0;
        }
        let cx = self.pointer_x.clamp(rect.x as f32, rect.right() as f32);
        let cy = self.pointer_y.clamp(rect.y as f32, rect.bottom() as f32);
        let dx = self.pointer_x - cx;
        let dy = self.pointer_y - cy;
        let dist = (dx * dx + dy * dy).sqrt();
        (1.0 - dist / radius).clamp(0.0, 1.0)
    }

    /// Computes Windows 8.1 Metro Live Tile hover `(scale, tilt_x_deg, tilt_y_deg)`.
    pub fn metro_tile_tilt(&self, tile: Rect) -> (f32, f32, f32) {
        if self.era != StartMenuEra::Win81Metro || !self.pointer_inside {
            return (1.0, 0.0, 0.0);
        }
        let inside = self.pointer_x >= tile.x as f32
            && self.pointer_x <= tile.right() as f32
            && self.pointer_y >= tile.y as f32
            && self.pointer_y <= tile.bottom() as f32;
        if !inside || tile.w <= 0 || tile.h <= 0 {
            return (1.0, 0.0, 0.0);
        }
        let nx = ((self.pointer_x - tile.x as f32) / tile.w as f32) * 2.0 - 1.0;
        let ny = ((self.pointer_y - tile.y as f32) / tile.h as f32) * 2.0 - 1.0;
        (1.04, -ny * 6.0, nx * 6.0)
    }
}

/// Renders the authentic per-edition Start Menu frame into a straight-alpha RGBA32 buffer,
/// applying the current animation transform (`alpha`, `translate_y_px`) and using
/// [`crate::ported::text_render`] for all text labels.
pub fn render_animated_start_menu_rgba32(
    state: &StartMenuAnimState,
    width: u32,
    height: u32,
) -> Vec<u8> {
    let w = width.max(1) as usize;
    let h = height.max(1) as usize;
    let mut buf = vec![0u8; w * h * 4];
    let frame = state.current_frame();
    if !frame.visible {
        return buf;
    }

    let spec = state.era.design_spec();
    let y_off = frame.translate_y_px.round() as i32;
    let menu_w = spec.menu_width.min(w as i32);
    let menu_h = spec.menu_height.min(h as i32);
    let menu_x = if spec.centered_floating {
        ((w as i32 - menu_w) / 2).max(0)
    } else {
        0
    };
    let menu_y = (h as i32 - menu_h + y_off).max(0);
    let card = Rect::new(menu_x, menu_y, menu_w, menu_h);

    match state.era {
        StartMenuEra::Win95_98_2k => render_classic_start(&mut buf, w, h, card, &spec, frame.alpha),
        StartMenuEra::WinXpLuna => render_xp_luna_start(&mut buf, w, h, card, &spec, frame.alpha),
        StartMenuEra::Win7Aero => render_win7_aero_start(&mut buf, w, h, card, &spec, frame.alpha),
        StartMenuEra::Win81Metro => render_win81_metro_start(&mut buf, w, h, card, &spec, frame.alpha),
        StartMenuEra::Win10Fluent => {
            render_win10_fluent_start(&mut buf, w, h, card, state, &spec, frame.alpha)
        }
        StartMenuEra::Win11Mica => render_win11_mica_start(&mut buf, w, h, card, &spec, frame.alpha),
    }

    buf
}

fn render_classic_start(
    buf: &mut [u8],
    w: usize,
    h: usize,
    card: Rect,
    spec: &StartMenuDesignSpec,
    alpha: f32,
) {
    fill_rect(buf, w, h, card, scale_alpha(spec.body_bg, alpha));
    stroke_rect(buf, w, h, card, scale_alpha(spec.outer_border, alpha));
    let sidebar = Rect::new(card.x + 2, card.y + 2, 21, card.h - 4);
    fill_vgrad(
        buf,
        w,
        h,
        sidebar,
        scale_alpha(spec.header_grad_top, alpha),
        scale_alpha(spec.header_grad_bottom, alpha),
    );
    let items = ["Programs", "Documents", "Settings", "Find", "Help", "Run...", "Shut Down..."];
    for (idx, label) in items.iter().enumerate() {
        let ry = card.y + 10 + (idx as i32) * 32;
        if ry + 16 < card.bottom() {
            draw_text_rgba32(
                buf,
                w,
                card.x + 32,
                ry,
                label,
                rgba_arr(scale_alpha(Rgba::BLACK, alpha)),
                TextStyle::regular(11.0),
                card.right() - 8,
            );
        }
    }
}

fn render_xp_luna_start(
    buf: &mut [u8],
    w: usize,
    h: usize,
    card: Rect,
    spec: &StartMenuDesignSpec,
    alpha: f32,
) {
    let header_h = 64;
    let footer_h = 44;
    fill_rect(buf, w, h, card, scale_alpha(spec.body_bg, alpha));
    let header = Rect::new(card.x, card.y, card.w, header_h);
    fill_vgrad(
        buf,
        w,
        h,
        header,
        scale_alpha(spec.header_grad_top, alpha),
        scale_alpha(spec.header_grad_bottom, alpha),
    );

    // 48x48 double-bevel white/blue avatar frame.
    let av = Rect::new(card.x + 8, card.y + 8, spec.avatar_size, spec.avatar_size);
    fill_rect(buf, w, h, av, scale_alpha(Rgba::WHITE, alpha));
    stroke_rect(buf, w, h, av, scale_alpha(Rgba::from_hex(0x3E75C6), alpha));
    draw_text_rgba32(
        buf,
        w,
        av.right() + 10,
        card.y + 26,
        "Administrator",
        rgba_arr(scale_alpha(Rgba::WHITE, alpha)),
        TextStyle::bold(13.0),
        card.right() - 10,
    );

    // Right column light-blue pane.
    let right_pane = Rect::new(
        card.x + spec.apps_col_width,
        card.y + header_h,
        card.w - spec.apps_col_width,
        card.h - header_h - footer_h,
    );
    fill_rect(buf, w, h, right_pane, scale_alpha(spec.secondary_bg, alpha));

    // Orange bottom-bar Log Off and Turn Off Computer buttons.
    let footer = Rect::new(card.x, card.bottom() - footer_h, card.w, footer_h);
    fill_vgrad(
        buf,
        w,
        h,
        footer,
        scale_alpha(spec.header_grad_bottom, alpha),
        scale_alpha(spec.header_grad_top, alpha),
    );
    let logoff_icon = Rect::new(footer.right() - 196, footer.y + 12, 20, 20);
    let power_icon = Rect::new(footer.right() - 116, footer.y + 12, 20, 20);
    fill_rect(buf, w, h, logoff_icon, scale_alpha(spec.logoff_icon_color, alpha));
    fill_rect(buf, w, h, power_icon, scale_alpha(spec.power_icon_color, alpha));
    draw_text_rgba32(
        buf,
        w,
        logoff_icon.right() + 6,
        footer.y + 17,
        "Log Off",
        rgba_arr(scale_alpha(Rgba::WHITE, alpha)),
        TextStyle::regular(11.0),
        power_icon.x - 4,
    );
    draw_text_rgba32(
        buf,
        w,
        power_icon.right() + 6,
        footer.y + 17,
        "Turn Off",
        rgba_arr(scale_alpha(Rgba::WHITE, alpha)),
        TextStyle::regular(11.0),
        footer.right() - 6,
    );
    stroke_rect(buf, w, h, card, scale_alpha(spec.outer_border, alpha));
}

fn render_win7_aero_start(
    buf: &mut [u8],
    w: usize,
    h: usize,
    card: Rect,
    spec: &StartMenuDesignSpec,
    alpha: f32,
) {
    fill_vgrad(
        buf,
        w,
        h,
        card,
        scale_alpha(spec.header_grad_top, alpha),
        scale_alpha(spec.header_grad_bottom, alpha),
    );
    let inner = Rect::new(card.x + 1, card.y + 1, card.w - 2, card.h - 2);
    stroke_rect(buf, w, h, inner, scale_alpha(spec.inner_specular, alpha));
    stroke_rect(buf, w, h, card, scale_alpha(spec.outer_border, alpha));

    // Left white programs pane.
    let left_pane = Rect::new(card.x + 8, card.y + 8, spec.apps_col_width - 8, card.h - 52);
    fill_rect(buf, w, h, left_pane, scale_alpha(spec.body_bg, alpha));
    stroke_rect(buf, w, h, left_pane, scale_alpha(Rgba::from_hex(0x6D86A3), alpha));

    // Recessed Search programs and files box.
    let search = Rect::new(card.x + 8, card.bottom() - 36, spec.apps_col_width - 8, 24);
    fill_rect(buf, w, h, search, scale_alpha(Rgba::WHITE, alpha));
    stroke_rect(buf, w, h, search, scale_alpha(Rgba::from_hex(0x4A6382), alpha));
    if let Some(ph) = spec.search_placeholder {
        draw_text_rgba32(
            buf,
            w,
            search.x + 8,
            search.y + 8,
            ph,
            rgba_arr(scale_alpha(Rgba::from_hex(0x666666), alpha)),
            TextStyle::new(11.0, false, true, false),
            search.right() - 6,
        );
    }

    // Shut down split button on right pane bottom.
    let sd_x = card.x + spec.apps_col_width + 10;
    let sd_btn = Rect::new(sd_x, card.bottom() - 36, 92, 24);
    let sd_arrow = Rect::new(sd_btn.right(), card.bottom() - 36, 20, 24);
    fill_rect(buf, w, h, sd_btn, scale_alpha(Rgba::from_hex(0x365B88), alpha));
    fill_rect(buf, w, h, sd_arrow, scale_alpha(Rgba::from_hex(0x2A4A70), alpha));
    stroke_rect(buf, w, h, sd_btn, scale_alpha(spec.inner_specular, alpha));
    stroke_rect(buf, w, h, sd_arrow, scale_alpha(spec.inner_specular, alpha));
    draw_text_rgba32(
        buf,
        w,
        sd_btn.x + 12,
        sd_btn.y + 8,
        "Shut down",
        rgba_arr(scale_alpha(Rgba::WHITE, alpha)),
        TextStyle::regular(11.0),
        sd_btn.right() - 4,
    );
}

fn render_win81_metro_start(
    buf: &mut [u8],
    w: usize,
    h: usize,
    card: Rect,
    spec: &StartMenuDesignSpec,
    alpha: f32,
) {
    fill_vgrad(
        buf,
        w,
        h,
        card,
        scale_alpha(spec.header_grad_top, alpha),
        scale_alpha(spec.header_grad_bottom, alpha),
    );
    draw_text_rgba32(
        buf,
        w,
        card.x + 28,
        card.y + 22,
        "Start",
        rgba_arr(scale_alpha(Rgba::WHITE, alpha)),
        TextStyle::regular(20.0),
        card.right() - 20,
    );
    let tile_colors = [
        Rgba::from_hex(0x008299),
        Rgba::from_hex(0x2672EC),
        Rgba::from_hex(0xD24726),
        Rgba::from_hex(0x008A00),
    ];
    for i in 0..4 {
        let tx = card.x + 28 + (i as i32) * 110;
        let tile = Rect::new(tx, card.y + 72, 100, 100);
        fill_rect(buf, w, h, tile, scale_alpha(tile_colors[i], alpha));
    }
}

fn render_win10_fluent_start(
    buf: &mut [u8],
    w: usize,
    h: usize,
    card: Rect,
    state: &StartMenuAnimState,
    spec: &StartMenuDesignSpec,
    alpha: f32,
) {
    fill_rect(buf, w, h, card, scale_alpha(spec.body_bg, alpha));
    // Column 1: 48px left icon rail.
    let rail = Rect::new(card.x, card.y, spec.rail_width, card.h);
    fill_rect(buf, w, h, rail, scale_alpha(Rgba::new(0x18, 0x18, 0x18, 0xF0), alpha));

    // Column 2: Alphabetical apps list.
    let apps = Rect::new(card.x + spec.rail_width, card.y, spec.apps_col_width, card.h);
    draw_text_rgba32(
        buf,
        w,
        apps.x + 12,
        apps.y + 14,
        "A",
        rgba_arr(scale_alpha(Rgba::WHITE, alpha)),
        TextStyle::bold(12.0),
        apps.right() - 8,
    );
    let sample_apps = ["Alarms & Clock", "Calculator", "Calendar", "Edge", "File Explorer"];
    for (i, app) in sample_apps.iter().enumerate() {
        draw_text_rgba32(
            buf,
            w,
            apps.x + 16,
            apps.y + 38 + (i as i32) * 28,
            app,
            rgba_arr(scale_alpha(Rgba::WHITE, alpha)),
            TextStyle::regular(11.0),
            apps.right() - 8,
        );
    }

    // Column 3: Live Tile grid with Fluent Reveal border highlight.
    let tiles_x = apps.right() + 8;
    for row in 0..2 {
        for col in 0..3 {
            let tile = Rect::new(tiles_x + col * 98, card.y + 36 + row * 98, 90, 90);
            fill_rect(buf, w, h, tile, scale_alpha(spec.accent_color, alpha));
            let reveal = state.reveal_border_alpha(tile);
            if reveal > 0.05 {
                let border_a = (reveal * 220.0 * alpha).round() as u8;
                stroke_rect(buf, w, h, tile, Rgba::new(255, 255, 255, border_a));
            }
        }
    }
    stroke_rect(buf, w, h, card, scale_alpha(spec.outer_border, alpha));
}

fn render_win11_mica_start(
    buf: &mut [u8],
    w: usize,
    h: usize,
    card: Rect,
    spec: &StartMenuDesignSpec,
    alpha: f32,
) {
    fill_rect(buf, w, h, card, scale_alpha(spec.body_bg, alpha));
    stroke_rect(buf, w, h, card, scale_alpha(spec.outer_border, alpha));

    // Top rounded search pill.
    let pill = Rect::new(card.x + 32, card.y + 24, card.w - 64, 34);
    fill_rect(buf, w, h, pill, scale_alpha(Rgba::WHITE, alpha));
    stroke_rect(buf, w, h, pill, scale_alpha(Rgba::from_hex(0xD1D1D1), alpha));
    if let Some(ph) = spec.search_placeholder {
        draw_text_rgba32(
            buf,
            w,
            pill.x + 16,
            pill.y + 12,
            ph,
            rgba_arr(scale_alpha(Rgba::from_hex(0x5F5F5F), alpha)),
            TextStyle::regular(11.0),
            pill.right() - 12,
        );
    }

    // Pinned 6-col header + All apps > button.
    draw_text_rgba32(
        buf,
        w,
        card.x + 36,
        pill.bottom() + 20,
        "Pinned",
        rgba_arr(scale_alpha(Rgba::from_hex(0x1A1A1A), alpha)),
        TextStyle::bold(12.0),
        card.x + 160,
    );
    let all_apps_btn = Rect::new(card.right() - 116, pill.bottom() + 14, 84, 24);
    fill_rect(buf, w, h, all_apps_btn, scale_alpha(Rgba::WHITE, alpha));
    stroke_rect(buf, w, h, all_apps_btn, scale_alpha(Rgba::from_hex(0xD8D8D8), alpha));
    draw_text_rgba32(
        buf,
        w,
        all_apps_btn.x + 10,
        all_apps_btn.y + 8,
        "All apps >",
        rgba_arr(scale_alpha(Rgba::from_hex(0x1A1A1A), alpha)),
        TextStyle::regular(11.0),
        all_apps_btn.right() - 4,
    );

    // Pinned 6-column icon slots.
    let col_w = (card.w - 72) / (spec.pinned_cols as i32).max(1);
    for row in 0..3 {
        for col in 0..(spec.pinned_cols as i32) {
            let icon = Rect::new(
                card.x + 36 + col * col_w + (col_w - 32) / 2,
                pill.bottom() + 54 + row * 68,
                32,
                32,
            );
            fill_rect(buf, w, h, icon, scale_alpha(spec.accent_color, alpha));
        }
    }

    // Bottom user & power bar.
    let footer = Rect::new(card.x, card.bottom() - 56, card.w, 56);
    fill_rect(buf, w, h, footer, scale_alpha(spec.secondary_bg, alpha));
    draw_text_rgba32(
        buf,
        w,
        footer.x + 48,
        footer.y + 22,
        "vida",
        rgba_arr(scale_alpha(Rgba::from_hex(0x1A1A1A), alpha)),
        TextStyle::regular(11.0),
        footer.x + 200,
    );
}

#[inline]
fn scale_alpha(c: Rgba, alpha: f32) -> Rgba {
    Rgba::new(c.r, c.g, c.b, ((c.a as f32) * alpha.clamp(0.0, 1.0)).round() as u8)
}

#[inline]
fn rgba_arr(c: Rgba) -> [u8; 4] {
    [c.r, c.g, c.b, c.a]
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: Rect, c: Rgba) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = r.right().min(w as i32).max(0) as usize;
    let y1 = r.bottom().min(h as i32).max(0) as usize;
    for y in y0..y1 {
        for x in x0..x1 {
            blend_px(buf, w, x, y, c);
        }
    }
}

fn fill_vgrad(buf: &mut [u8], w: usize, h: usize, r: Rect, top: Rgba, bot: Rgba) {
    if r.h <= 0 || r.w <= 0 {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = r.right().min(w as i32).max(0) as usize;
    let y1 = r.bottom().min(h as i32).max(0) as usize;
    let denom = (r.h - 1).max(1) as f32;
    for y in y0..y1 {
        let t = ((y as i32 - r.y) as f32 / denom).clamp(0.0, 1.0);
        let c = Rgba::new(
            (top.r as f32 + (bot.r as f32 - top.r as f32) * t).round() as u8,
            (top.g as f32 + (bot.g as f32 - top.g as f32) * t).round() as u8,
            (top.b as f32 + (bot.b as f32 - top.b as f32) * t).round() as u8,
            (top.a as f32 + (bot.a as f32 - top.a as f32) * t).round() as u8,
        );
        for x in x0..x1 {
            blend_px(buf, w, x, y, c);
        }
    }
}

fn stroke_rect(buf: &mut [u8], w: usize, h: usize, r: Rect, c: Rgba) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, Rect::new(r.x, r.y, r.w, 1), c);
    fill_rect(buf, w, h, Rect::new(r.x, r.bottom() - 1, r.w, 1), c);
    fill_rect(buf, w, h, Rect::new(r.x, r.y, 1, r.h), c);
    fill_rect(buf, w, h, Rect::new(r.right() - 1, r.y, 1, r.h), c);
}

#[inline]
fn blend_px(buf: &mut [u8], w: usize, x: usize, y: usize, c: Rgba) {
    let idx = (y * w + x) * 4;
    if idx + 3 >= buf.len() || c.a == 0 {
        return;
    }
    if c.a == 255 {
        buf[idx] = c.r;
        buf[idx + 1] = c.g;
        buf[idx + 2] = c.b;
        buf[idx + 3] = 255;
    } else {
        let sa = c.a as u32;
        let inv = 255 - sa;
        buf[idx] = ((c.r as u32 * sa + buf[idx] as u32 * inv + 127) / 255) as u8;
        buf[idx + 1] = ((c.g as u32 * sa + buf[idx + 1] as u32 * inv + 127) / 255) as u8;
        buf[idx + 2] = ((c.b as u32 * sa + buf[idx + 2] as u32 * inv + 127) / 255) as u8;
        buf[idx + 3] = (sa + ((buf[idx + 3] as u32 * inv + 127) / 255)).min(255) as u8;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classic_submenu_delay_is_400ms_and_open_is_150ms() {
        let mut st = StartMenuAnimState::new(StartMenuEra::Win95_98_2k);
        st.open();
        let mid = st.tick(75.0);
        assert!(mid.visible);
        assert!((mid.alpha - 0.5).abs() < 0.01);
        assert!(mid.translate_y_px > 0.0);

        let done = st.tick(75.0);
        assert!((done.alpha - 1.0).abs() < 0.001);
        assert!(done.translate_y_px.abs() < 0.01);

        st.hover_submenu(Some(42));
        let before = st.tick(390.0);
        assert!(!before.submenu_open);
        let after = st.tick(20.0);
        assert!(after.submenu_open);
    }

    #[test]
    fn win7_aero_orb_glow_all_programs_and_user_tile_crossfade() {
        let mut st = StartMenuAnimState::new(StartMenuEra::Win7Aero);
        st.set_orb_hovered(true);
        let f1 = st.tick(60.0);
        assert!(f1.orb_glow > 0.5 && f1.orb_glow < 1.0);
        let f2 = st.tick(60.0);
        assert!((f2.orb_glow - 1.0).abs() < 0.001);

        st.open();
        st.tick(180.0);
        st.set_all_programs(true);
        let ap_mid = st.tick(110.0);
        assert!(ap_mid.all_programs_slide > 0.5 && ap_mid.all_programs_slide < 1.0);
        let ap_done = st.tick(110.0);
        assert!((ap_done.all_programs_slide - 1.0).abs() < 0.001);

        st.hover_right_pane_item(7);
        let ut_mid = st.tick(75.0);
        assert!(ut_mid.user_tile_blend > 0.5 && ut_mid.user_tile_blend < 1.0);
        let ut_done = st.tick(75.0);
        assert!((ut_done.user_tile_blend - 1.0).abs() < 0.001);
    }

    #[test]
    fn win81_metro_zoom_tilt_and_win10_fluent_reveal_and_win11_mica_render() {
        // Win 8.1 Metro zoom-in 0.94 -> 1.0 + tile tilt.
        let mut m = StartMenuAnimState::new(StartMenuEra::Win81Metro);
        m.open();
        let f0 = m.tick(0.0);
        assert!((f0.scale - 0.94).abs() < 0.001);
        let f1 = m.tick(250.0);
        assert!((f1.scale - 1.0).abs() < 0.001);
        m.set_pointer(120.0, 120.0, true);
        let (sc, tx, ty) = m.metro_tile_tilt(Rect::new(28, 72, 100, 100));
        assert!(sc > 1.0);
        assert!(tx != 0.0 || ty != 0.0);

        // Win 10 Fluent 167ms 24px slide + Reveal border highlight.
        let mut w10 = StartMenuAnimState::new(StartMenuEra::Win10Fluent);
        w10.open();
        let mid10 = w10.tick(83.5);
        assert!(mid10.translate_y_px > 0.0 && mid10.translate_y_px < 10.0);
        w10.tick(100.0);
        w10.set_pointer(350.0, 80.0, true);
        let rev_near = w10.reveal_border_alpha(Rect::new(312, 36, 90, 90));
        let rev_far = w10.reveal_border_alpha(Rect::new(500, 300, 90, 90));
        assert!(rev_near > 0.9);
        assert_eq!(rev_far, 0.0);

        // Win 11 Mica 250ms spring-out 36px slide + centered floating card + all eras render.
        let mut w11 = StartMenuAnimState::new(StartMenuEra::Win11Mica);
        let spec11 = StartMenuEra::Win11Mica.design_spec();
        assert!(spec11.centered_floating);
        assert_eq!(spec11.corner_radius, 8);
        assert_eq!(spec11.pinned_cols, 6);
        assert_eq!(spec11.recommended_cols, 2);
        w11.open();
        w11.tick(250.0);
        assert!(!w11.is_animating());

        for era in StartMenuEra::ALL {
            let mut s = StartMenuAnimState::new(era);
            s.open();
            s.tick(300.0);
            let px = render_animated_start_menu_rgba32(&s, 720, 720);
            assert_eq!(px.len(), 720 * 720 * 4);
            let lit = px.chunks_exact(4).filter(|p| p[3] > 0).count();
            assert!(lit > 1000, "rendered Start Menu for {:?} should have visible pixels", era);
        }
    }
}
