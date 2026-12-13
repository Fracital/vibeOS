//! Aero Peek controller (Windows 7 through 11).
//! Hovering the taskbar Show Desktop sliver for 500ms fades all open windows
//! to translucent glass outlines (alpha 0.08 with a crisp 1px white/glass border),
//! letting the desktop shine through; leaving the sliver restores full opacity.

use super::types::{ManagedWindow, Rect, WinEdition, WindowId, WindowState};

/// Target fill opacity for peeked windows (8% translucent glass).
pub const AERO_PEEK_FILL_ALPHA: f32 = 0.08;

/// Target outline opacity for the 1px crisp white/glass border when peeking.
pub const AERO_PEEK_BORDER_ALPHA: f32 = 0.85;

/// Per-window render parameters produced by `AeroPeekController`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AeroPeekWindowRender {
    pub window_id: WindowId,
    pub bounds: Rect,
    /// Interpolated window body opacity (1.0 normal -> 0.08 full peek).
    pub fill_alpha: f32,
    /// Interpolated glass outline opacity (0.0 normal -> 0.85 full peek).
    pub glass_border_alpha: f32,
    /// Outline thickness in pixels (1px crisp white/glass border).
    pub border_thickness_px: u8,
}

/// Manages Show Desktop sliver hover timing and peek fade interpolation.
#[derive(Debug, Clone)]
pub struct AeroPeekController {
    pub edition: WinEdition,
    /// Hover delay over the Show Desktop sliver before peek activates (default 500ms).
    pub hover_delay_ms: u32,
    /// Fade-in / fade-out transition duration (default 200ms).
    pub fade_duration_ms: u32,
    hovering_sliver: bool,
    hover_elapsed_ms: u32,
    peek_active: bool,
    /// Current blend factor in `[0.0, 1.0]` (0.0 = normal, 1.0 = full peek).
    peek_amount: f32,
}

impl AeroPeekController {
    pub fn new(edition: WinEdition) -> Self {
        Self {
            edition,
            hover_delay_ms: 500,
            fade_duration_ms: 200,
            hovering_sliver: false,
            hover_elapsed_ms: 0,
            peek_active: false,
            peek_amount: 0.0,
        }
    }

    pub fn is_peeking(&self) -> bool {
        self.peek_active
    }

    pub fn peek_amount(&self) -> f32 {
        self.peek_amount
    }

    /// Notify whether the pointer is currently hovering the Show Desktop sliver.
    pub fn set_hovering_sliver(&mut self, hovering: bool) {
        if !self.edition.supports_aero_peek() {
            self.hovering_sliver = false;
            self.hover_elapsed_ms = 0;
            self.peek_active = false;
            return;
        }
        if hovering != self.hovering_sliver {
            self.hovering_sliver = hovering;
            if !hovering {
                self.hover_elapsed_ms = 0;
                self.peek_active = false;
            }
        }
    }

    /// Advance the hover timer and fade transition by `dt_ms`.
    pub fn tick(&mut self, dt_ms: u32) {
        if !self.edition.supports_aero_peek() {
            self.peek_active = false;
            self.peek_amount = 0.0;
            return;
        }

        if self.hovering_sliver && !self.peek_active {
            self.hover_elapsed_ms = self.hover_elapsed_ms.saturating_add(dt_ms);
            if self.hover_elapsed_ms >= self.hover_delay_ms {
                self.peek_active = true;
            }
        }

        let step = if self.fade_duration_ms == 0 {
            1.0
        } else {
            dt_ms as f32 / self.fade_duration_ms as f32
        };

        if self.peek_active {
            self.peek_amount = (self.peek_amount + step).min(1.0);
        } else {
            self.peek_amount = (self.peek_amount - step).max(0.0);
        }
    }

    /// Compute glass-outline render descriptors for all non-minimized visible windows.
    pub fn compute_window_renders(&self, windows: &[ManagedWindow]) -> Vec<AeroPeekWindowRender> {
        let t = self.peek_amount.clamp(0.0, 1.0);
        let fill_alpha = 1.0 + (AERO_PEEK_FILL_ALPHA - 1.0) * t;
        let glass_border_alpha = AERO_PEEK_BORDER_ALPHA * t;

        windows
            .iter()
            .filter(|w| w.visible && w.state != WindowState::Minimized)
            .map(|w| AeroPeekWindowRender {
                window_id: w.id,
                bounds: w.bounds,
                fill_alpha,
                glass_border_alpha,
                border_thickness_px: 1,
            })
            .collect()
    }
}
