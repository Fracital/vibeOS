//! Window open, close, minimize, maximize, restore, and snap animations.
//! Uses cubic ease-out curves at 60fps and respects `SPI_SETCLIENTAREAANIMATION`
//! as well as the reduced-motion accessibility toggle.

use super::types::{ManagedWindow, Rect, WinEdition, WindowId};

/// Authentic Windows DWM cubic-bezier(0.1, 0.9, 0.2, 1.0) ease-out curve:
/// fast initial velocity, smooth deceleration to 1.0 with zero overshoot.
pub fn cubic_ease_out(t: f32) -> f32 {
    crate::ported::dwm_snap_anim::dwm_ease_out(t)
}

/// Kind of window transition being animated.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AnimationKind {
    Open,
    Close,
    Minimize,
    Restore,
    Maximize,
    Snap,
}

/// Active per-window animation track.
#[derive(Debug, Clone, PartialEq)]
pub struct WindowAnimation {
    pub window_id: WindowId,
    pub kind: AnimationKind,
    pub start_rect: Rect,
    pub end_rect: Rect,
    pub start_opacity: f32,
    pub end_opacity: f32,
    pub elapsed_ms: u32,
    pub duration_ms: u32,
}

impl WindowAnimation {
    /// Progress in `[0.0, 1.0]`.
    pub fn progress(&self) -> f32 {
        if self.duration_ms == 0 {
            1.0
        } else {
            (self.elapsed_ms as f32 / self.duration_ms as f32).clamp(0.0, 1.0)
        }
    }

    /// Eased progress using cubic ease-out.
    pub fn eased_progress(&self) -> f32 {
        cubic_ease_out(self.progress())
    }

    /// Current interpolated bounds, clamping cleanly to exact endpoints.
    pub fn current_rect(&self) -> Rect {
        if self.is_finished() {
            return self.end_rect;
        }
        if self.elapsed_ms == 0 {
            return self.start_rect;
        }
        self.start_rect.lerp(self.end_rect, self.eased_progress())
    }

    /// Current interpolated opacity, clamping cleanly to exact endpoints.
    pub fn current_opacity(&self) -> f32 {
        if self.is_finished() {
            return self.end_opacity.clamp(0.0, 1.0);
        }
        if self.elapsed_ms == 0 {
            return self.start_opacity.clamp(0.0, 1.0);
        }
        let e = self.eased_progress();
        (self.start_opacity + (self.end_opacity - self.start_opacity) * e).clamp(0.0, 1.0)
    }

    pub fn is_finished(&self) -> bool {
        self.elapsed_ms >= self.duration_ms
    }
}

/// Notification emitted when an animation reaches its final frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AnimationCompleted {
    pub window_id: WindowId,
    pub kind: AnimationKind,
}

/// Manages active 60fps window animations across the desktop.
#[derive(Debug, Clone)]
pub struct WindowAnimator {
    pub edition: WinEdition,
    /// Mirrors Win32 `SPI_SETCLIENTAREAANIMATION` (true by default).
    pub client_area_animation_enabled: bool,
    /// Accessibility reduced-motion override (false by default).
    pub reduced_motion: bool,
    active: Vec<WindowAnimation>,
}

impl WindowAnimator {
    pub fn new(edition: WinEdition) -> Self {
        Self {
            edition,
            client_area_animation_enabled: true,
            reduced_motion: false,
            active: Vec::new(),
        }
    }

    /// Returns true when modern DWM animations should interpolate rather than snap instantly.
    /// Windows 1.0 through XP always return `false` (zero DWM zoom/fade animations).
    pub fn animations_enabled(&self) -> bool {
        self.edition.supports_dwm_animations()
            && self.client_area_animation_enabled
            && !self.reduced_motion
    }

    /// Update the `SPI_SETCLIENTAREAANIMATION` setting.
    pub fn set_client_area_animation(&mut self, enabled: bool) {
        self.client_area_animation_enabled = enabled;
    }

    /// Update the reduced-motion accessibility setting.
    pub fn set_reduced_motion(&mut self, reduced: bool) {
        self.reduced_motion = reduced;
    }

    /// Currently active animations.
    pub fn active(&self) -> &[WindowAnimation] {
        &self.active
    }

    /// Start a custom window animation. Replaces any existing animation on the same window.
    /// If animations are disabled (`SPI_SETCLIENTAREAANIMATION = false` or reduced motion),
    /// applies the final rect and opacity immediately and does not enqueue an active track.
    pub fn start(
        &mut self,
        win: &mut ManagedWindow,
        kind: AnimationKind,
        start_rect: Rect,
        end_rect: Rect,
        start_opacity: f32,
        end_opacity: f32,
        duration_override_ms: Option<u32>,
    ) -> bool {
        self.active.retain(|a| a.window_id != win.id);

        if !self.animations_enabled() {
            win.bounds = end_rect;
            win.opacity = end_opacity.clamp(0.0, 1.0);
            return false;
        }

        let duration_ms = duration_override_ms
            .unwrap_or_else(|| self.edition.default_animation_duration_ms())
            .max(1);

        win.bounds = start_rect;
        win.opacity = start_opacity.clamp(0.0, 1.0);

        self.active.push(WindowAnimation {
            window_id: win.id,
            kind,
            start_rect,
            end_rect,
            start_opacity: start_opacity.clamp(0.0, 1.0),
            end_opacity: end_opacity.clamp(0.0, 1.0),
            elapsed_ms: 0,
            duration_ms,
        });
        true
    }

    /// Start a standard window open animation (94% scale + fade in).
    pub fn start_open(&mut self, win: &mut ManagedWindow, target_rect: Rect) -> bool {
        let inset_x = (target_rect.width as f32 * 0.03).round() as i32;
        let inset_y = (target_rect.height as f32 * 0.03).round() as i32;
        let start_rect = Rect::new(
            target_rect.x + inset_x,
            target_rect.y + inset_y,
            (target_rect.width - inset_x * 2).max(1),
            (target_rect.height - inset_y * 2).max(1),
        );
        self.start(win, AnimationKind::Open, start_rect, target_rect, 0.0, 1.0, None)
    }

    /// Start a standard window close animation (slight shrink + fade out).
    pub fn start_close(&mut self, win: &mut ManagedWindow) -> bool {
        let start_rect = win.bounds;
        let inset_x = (start_rect.width as f32 * 0.03).round() as i32;
        let inset_y = (start_rect.height as f32 * 0.03).round() as i32;
        let end_rect = Rect::new(
            start_rect.x + inset_x,
            start_rect.y + inset_y,
            (start_rect.width - inset_x * 2).max(1),
            (start_rect.height - inset_y * 2).max(1),
        );
        self.start(
            win,
            AnimationKind::Close,
            start_rect,
            end_rect,
            win.opacity,
            0.0,
            None,
        )
    }

    /// Start a minimize animation toward a taskbar button rectangle.
    pub fn start_minimize(&mut self, win: &mut ManagedWindow, taskbar_rect: Rect) -> bool {
        let start_rect = win.bounds;
        self.start(
            win,
            AnimationKind::Minimize,
            start_rect,
            taskbar_rect,
            win.opacity,
            0.0,
            None,
        )
    }

    /// Start a maximize animation to `work_area`.
    pub fn start_maximize(&mut self, win: &mut ManagedWindow, work_area: Rect) -> bool {
        let start_rect = win.bounds;
        self.start(
            win,
            AnimationKind::Maximize,
            start_rect,
            work_area,
            win.opacity,
            1.0,
            None,
        )
    }

    /// Start a restore animation from current bounds (or taskbar rect) back to `restore_rect`.
    pub fn start_restore(
        &mut self,
        win: &mut ManagedWindow,
        from_rect: Rect,
        restore_rect: Rect,
    ) -> bool {
        self.start(
            win,
            AnimationKind::Restore,
            from_rect,
            restore_rect,
            0.0,
            1.0,
            None,
        )
    }

    /// Start a snap transition animation from current bounds to `target_rect`.
    pub fn start_snap(&mut self, win: &mut ManagedWindow, target_rect: Rect) -> bool {
        let start_rect = win.bounds;
        self.start(
            win,
            AnimationKind::Snap,
            start_rect,
            target_rect,
            win.opacity,
            1.0,
            None,
        )
    }

    /// Advance all active animations by `dt_ms` (e.g., 16 or 17 ms for 60fps),
    /// updating matching windows and returning any completed animations.
    pub fn tick(&mut self, dt_ms: u32, windows: &mut [ManagedWindow]) -> Vec<AnimationCompleted> {
        let mut completed = Vec::new();
        let mut i = 0;

        while i < self.active.len() {
            let anim = &mut self.active[i];
            anim.elapsed_ms = anim.elapsed_ms.saturating_add(dt_ms);
            let rect = anim.current_rect();
            let opacity = anim.current_opacity();
            let window_id = anim.window_id;
            let kind = anim.kind;
            let done = anim.is_finished();

            if let Some(win) = windows.iter_mut().find(|w| w.id == window_id) {
                win.bounds = rect;
                win.opacity = opacity;
            }

            if done {
                completed.push(AnimationCompleted { window_id, kind });
                self.active.swap_remove(i);
            } else {
                i += 1;
            }
        }

        completed
    }
}
