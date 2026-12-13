//! Aero Shake gesture detector (Windows 7 through 11).
//! Rapid horizontal drag reversals (3+ direction flips within 650ms, >=24px excursion)
//! minimize all other open windows while preserving their pre-shake states;
//! shaking a second time restores them.

use super::types::{ManagedWindow, WinEdition, WindowId, WindowState};

/// Result of feeding a drag sample to `AeroShakeDetector`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AeroShakeEvent {
    None,
    MinimizedOthers(Vec<WindowId>),
    RestoredOthers(Vec<WindowId>),
}

/// Detects horizontal shake gestures while dragging a window's title bar.
#[derive(Debug, Clone)]
pub struct AeroShakeDetector {
    pub edition: WinEdition,
    /// Minimum direction reversals within `window_ms` to trigger a shake (default 3).
    pub min_reversals: usize,
    /// Rolling time window in milliseconds (default 650ms).
    pub window_ms: u64,
    /// Minimum horizontal travel in pixels before a direction flip counts (default 24px).
    pub min_excursion_px: i32,
    /// Cooldown in milliseconds after a trigger to prevent instant double-toggle.
    pub cooldown_ms: u64,

    active_window: Option<WindowId>,
    last_x: i32,
    direction: i8,
    segment_start_x: i32,
    reversal_timestamps: Vec<u64>,
    last_trigger_ms: Option<u64>,

    shaken_owner: Option<WindowId>,
    shaken_windows: Vec<(WindowId, WindowState)>,
}

impl AeroShakeDetector {
    pub fn new(edition: WinEdition) -> Self {
        Self {
            edition,
            min_reversals: 3,
            window_ms: 650,
            min_excursion_px: 24,
            cooldown_ms: 400,
            active_window: None,
            last_x: 0,
            direction: 0,
            segment_start_x: 0,
            reversal_timestamps: Vec::new(),
            last_trigger_ms: None,
            shaken_owner: None,
            shaken_windows: Vec::new(),
        }
    }

    /// Returns true if other windows are currently minimized due to Aero Shake.
    pub fn is_shaken(&self) -> bool {
        !self.shaken_windows.is_empty()
    }

    /// Begin tracking a title-bar drag on `window_id`.
    pub fn begin_drag(&mut self, window_id: WindowId, start_x: i32) {
        self.active_window = Some(window_id);
        self.last_x = start_x;
        self.segment_start_x = start_x;
        self.direction = 0;
        self.reversal_timestamps.clear();
    }

    /// End the current drag session (preserves `shaken_windows` so a subsequent shake
    /// or `Win+Home` can still restore them).
    pub fn end_drag(&mut self) {
        self.active_window = None;
        self.direction = 0;
        self.reversal_timestamps.clear();
    }

    /// Process a horizontal cursor movement during drag.
    pub fn on_drag_move(
        &mut self,
        x: i32,
        now_ms: u64,
        windows: &mut [ManagedWindow],
    ) -> AeroShakeEvent {
        if !self.edition.supports_aero_shake() {
            return AeroShakeEvent::None;
        }
        let Some(owner_id) = self.active_window else {
            return AeroShakeEvent::None;
        };

        let dx = x - self.last_x;
        self.last_x = x;
        if dx == 0 {
            return AeroShakeEvent::None;
        }

        let new_dir: i8 = if dx > 0 { 1 } else { -1 };

        if self.direction == 0 {
            self.direction = new_dir;
            return AeroShakeEvent::None;
        }

        if new_dir != self.direction {
            let excursion = (self.last_x - dx - self.segment_start_x).abs();
            if excursion >= self.min_excursion_px {
                self.reversal_timestamps.push(now_ms);
                self.segment_start_x = self.last_x - dx;
                self.direction = new_dir;

                let cutoff = now_ms.saturating_sub(self.window_ms);
                self.reversal_timestamps.retain(|&ts| ts >= cutoff);

                let in_cooldown = self
                    .last_trigger_ms
                    .map(|last| now_ms.saturating_sub(last) < self.cooldown_ms)
                    .unwrap_or(false);

                if !in_cooldown && self.reversal_timestamps.len() >= self.min_reversals {
                    self.reversal_timestamps.clear();
                    self.last_trigger_ms = Some(now_ms);
                    return self.toggle_shake(owner_id, windows);
                }
            }
        }

        AeroShakeEvent::None
    }

    /// Directly trigger Aero Shake toggle (used by both shake detection and `Win+Home`).
    pub fn toggle_shake(
        &mut self,
        owner_id: WindowId,
        windows: &mut [ManagedWindow],
    ) -> AeroShakeEvent {
        if !self.edition.supports_aero_shake() {
            return AeroShakeEvent::None;
        }

        if self.shaken_owner == Some(owner_id) && !self.shaken_windows.is_empty() {
            let mut restored = Vec::new();
            for (wid, prev_state) in self.shaken_windows.drain(..) {
                if let Some(w) = windows.iter_mut().find(|w| w.id == wid) {
                    w.state = prev_state;
                    w.visible = true;
                    restored.push(wid);
                }
            }
            self.shaken_owner = None;
            return AeroShakeEvent::RestoredOthers(restored);
        }

        self.shaken_windows.clear();
        let mut minimized = Vec::new();
        for w in windows.iter_mut() {
            if w.id != owner_id && w.visible && w.state != WindowState::Minimized {
                self.shaken_windows.push((w.id, w.state));
                w.state = WindowState::Minimized;
                minimized.push(w.id);
            }
        }

        if minimized.is_empty() {
            self.shaken_owner = None;
            AeroShakeEvent::None
        } else {
            self.shaken_owner = Some(owner_id);
            AeroShakeEvent::MinimizedOthers(minimized)
        }
    }
}
