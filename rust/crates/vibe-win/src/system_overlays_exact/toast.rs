//! Authentic Windows Toast Notification Manager (Win 8.1 / Win 10 / Win 11).
//!
//! Features a bottom-right slide-in toast stack (max 3 visible simultaneously,
//! FIFO overflow queue), action buttons, auto-timeout and manual dismiss,
//! Focus Assist / Quiet Hours (`Off`, `PriorityOnly`, `AlarmsOnly`) suppression,
//! and an Action Center / Notification Center history archive.

use std::collections::VecDeque;

use super::types::{Rect, WindowsEdition};

/// Maximum simultaneously visible bottom-right toast banners on Windows.
pub const MAX_VISIBLE_TOASTS: usize = 3;

/// Focus Assist / Quiet Hours mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FocusAssistMode {
    /// All notifications appear as banners.
    Off,
    /// Only Priority notifications, Priority-list apps, and Alarms appear as banners.
    PriorityOnly,
    /// Only Alarm notifications appear as banners; everything else goes to history.
    AlarmsOnly,
}

/// Priority classification of an incoming toast notification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToastPriority {
    Normal,
    Priority,
    Alarm,
}

/// Interactive button on a toast banner (e.g., "Reply", "Open", "Dismiss").
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToastAction {
    pub id: String,
    pub label: String,
}

impl ToastAction {
    pub fn new(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
        }
    }
}

/// Payload for creating a new toast notification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToastInput {
    pub app_id: String,
    pub app_name: String,
    pub app_icon_id: String,
    pub title: String,
    pub body_lines: Vec<String>,
    pub actions: Vec<ToastAction>,
    pub priority: ToastPriority,
    pub duration_ms: u32,
}

impl ToastInput {
    pub fn new(
        app_id: impl Into<String>,
        app_name: impl Into<String>,
        title: impl Into<String>,
    ) -> Self {
        Self {
            app_id: app_id.into(),
            app_name: app_name.into(),
            app_icon_id: "default_app".to_string(),
            title: title.into(),
            body_lines: Vec::new(),
            actions: Vec::new(),
            priority: ToastPriority::Normal,
            duration_ms: 5_000,
        }
    }
}

/// Active or archived toast notification instance.
#[derive(Debug, Clone, PartialEq)]
pub struct ToastNotification {
    pub id: u64,
    pub app_id: String,
    pub app_name: String,
    pub app_icon_id: String,
    pub title: String,
    pub body_lines: Vec<String>,
    pub actions: Vec<ToastAction>,
    pub priority: ToastPriority,
    pub duration_ms: u32,
    pub elapsed_ms: u32,
    /// Horizontal slide-in progress from 0.0 (offscreen right) to 1.0 (resting).
    pub slide_in_progress: f32,
    pub suppressed_by_focus_assist: bool,
    pub created_at_ms: u64,
}

/// Events emitted by `ToastNotificationManager`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToastEvent {
    ActionInvoked { toast_id: u64, action_id: String },
    Dismissed { toast_id: u64 },
    TimedOut { toast_id: u64 },
    SuppressedByFocusAssist { toast_id: u64 },
}

/// Manages visible toasts, overflow queue, Focus Assist suppression, and history archive.
#[derive(Debug, Clone)]
pub struct ToastNotificationManager {
    pub edition: WindowsEdition,
    pub focus_assist: FocusAssistMode,
    pub priority_app_ids: Vec<String>,
    pub visible: Vec<ToastNotification>,
    pub pending_queue: VecDeque<ToastNotification>,
    pub history_archive: Vec<ToastNotification>,
    pub suppressed_count: usize,
    pub events: Vec<ToastEvent>,
    next_id: u64,
}

impl ToastNotificationManager {
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            focus_assist: FocusAssistMode::Off,
            priority_app_ids: Vec::new(),
            visible: Vec::new(),
            pending_queue: VecDeque::new(),
            history_archive: Vec::new(),
            suppressed_count: 0,
            events: Vec::new(),
            next_id: 1,
        }
    }

    pub fn set_focus_assist(&mut self, mode: FocusAssistMode) {
        self.focus_assist = mode;
    }

    pub fn add_priority_app(&mut self, app_id: impl Into<String>) {
        let app_id = app_id.into();
        if !self.priority_app_ids.contains(&app_id) {
            self.priority_app_ids.push(app_id);
        }
    }

    fn should_suppress(&self, input: &ToastInput) -> bool {
        match self.focus_assist {
            FocusAssistMode::Off => false,
            FocusAssistMode::PriorityOnly => {
                input.priority == ToastPriority::Normal
                    && !self.priority_app_ids.iter().any(|id| id == &input.app_id)
            }
            FocusAssistMode::AlarmsOnly => input.priority != ToastPriority::Alarm,
        }
    }

    /// Enqueues a toast notification and returns its assigned ID.
    pub fn enqueue(&mut self, input: ToastInput, now_ms: u64) -> u64 {
        let id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);

        let suppressed = self.should_suppress(&input);
        let toast = ToastNotification {
            id,
            app_id: input.app_id,
            app_name: input.app_name,
            app_icon_id: input.app_icon_id,
            title: input.title,
            body_lines: input.body_lines,
            actions: input.actions,
            priority: input.priority,
            duration_ms: input.duration_ms.max(500),
            elapsed_ms: 0,
            slide_in_progress: 0.0,
            suppressed_by_focus_assist: suppressed,
            created_at_ms: now_ms,
        };

        if suppressed || !self.edition.has_toast_notifications() {
            self.suppressed_count = self.suppressed_count.saturating_add(1);
            self.history_archive.push(toast);
            self.events.push(ToastEvent::SuppressedByFocusAssist { toast_id: id });
            return id;
        }

        if self.visible.len() < MAX_VISIBLE_TOASTS {
            self.visible.push(toast);
        } else {
            self.pending_queue.push_back(toast);
        }
        id
    }

    /// Promotes queued toasts into visible slots until `MAX_VISIBLE_TOASTS` are showing.
    fn promote_queued(&mut self) {
        while self.visible.len() < MAX_VISIBLE_TOASTS {
            if let Some(next) = self.pending_queue.pop_front() {
                self.visible.push(next);
            } else {
                break;
            }
        }
    }

    /// Advances slide-in animations and timeout timers for visible toasts.
    pub fn tick(&mut self, dt_ms: u32) {
        let mut timed_out_indices = Vec::new();
        for (idx, toast) in self.visible.iter_mut().enumerate() {
            let slide_step = (dt_ms as f32) / 180.0;
            toast.slide_in_progress = (toast.slide_in_progress + slide_step).min(1.0);
            toast.elapsed_ms = toast.elapsed_ms.saturating_add(dt_ms);
            if toast.elapsed_ms >= toast.duration_ms {
                timed_out_indices.push(idx);
            }
        }

        for idx in timed_out_indices.into_iter().rev() {
            let expired = self.visible.remove(idx);
            let toast_id = expired.id;
            self.history_archive.push(expired);
            self.events.push(ToastEvent::TimedOut { toast_id });
        }

        self.promote_queued();
    }

    /// Dismisses a visible or queued toast and moves it to history archive.
    pub fn dismiss(&mut self, toast_id: u64) -> bool {
        if let Some(idx) = self.visible.iter().position(|t| t.id == toast_id) {
            let removed = self.visible.remove(idx);
            self.history_archive.push(removed);
            self.events.push(ToastEvent::Dismissed { toast_id });
            self.promote_queued();
            return true;
        }
        if let Some(idx) = self.pending_queue.iter().position(|t| t.id == toast_id) {
            if let Some(removed) = self.pending_queue.remove(idx) {
                self.history_archive.push(removed);
                self.events.push(ToastEvent::Dismissed { toast_id });
                return true;
            }
        }
        false
    }

    /// Invokes a toast action button by `action_id`, archiving the toast and promoting queued ones.
    pub fn invoke_action(&mut self, toast_id: u64, action_id: &str) -> bool {
        let Some(idx) = self.visible.iter().position(|t| t.id == toast_id) else {
            return false;
        };
        let has_action = self.visible[idx].actions.iter().any(|a| a.id == action_id);
        if !has_action {
            return false;
        }
        let toast = self.visible.remove(idx);
        self.history_archive.push(toast);
        self.events.push(ToastEvent::ActionInvoked {
            toast_id,
            action_id: action_id.to_string(),
        });
        self.promote_queued();
        true
    }

    /// Clears all archived notifications in Action Center / Notification Center.
    pub fn clear_history(&mut self) {
        self.history_archive.clear();
        self.suppressed_count = 0;
    }

    /// Computes bottom-right stacked rectangles (with slide-in X offset) for all visible toasts.
    pub fn layout_rects(&self, viewport: Rect) -> Vec<(u64, Rect)> {
        let toast_w = 364;
        let margin_right = 16;
        let margin_bottom = self.edition.taskbar_height() + 12;
        let gap = 12;

        let mut cursor_bottom = viewport.bottom() - margin_bottom;
        let mut out = Vec::with_capacity(self.visible.len());

        for toast in &self.visible {
            let extra_lines = (toast.body_lines.len() as i32) * 18;
            let action_h = if toast.actions.is_empty() { 0 } else { 36 };
            let toast_h = 68 + extra_lines + action_h;
            let slide_offset = ((1.0 - toast.slide_in_progress) * (toast_w + margin_right) as f32)
                .round() as i32;
            let x = viewport.right() - margin_right - toast_w + slide_offset;
            let y = cursor_bottom - toast_h;
            out.push((toast.id, Rect::new(x, y, toast_w, toast_h)));
            cursor_bottom = y - gap;
        }
        out
    }
}
