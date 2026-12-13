//! Authentic Windows Lock Screen & Logon UI across WinXP through Win11.
//!
//! Covers:
//! - WinXP Welcome screen (user tiles with avatar, unread mail count, running
//!   program count, inline password box, and Turn off computer dialog).
//! - Win7 / Win8.1 / Win10 / Win11 Lock Screen (large clock and date, quick
//!   status badges, slide-up / dismiss transition to Sign-In).
//! - Password / PIN Sign-In screen (multi-user switcher bottom-left, Network /
//!   Ease of Access / Power bottom-right, failed-password shake animation and hint).

use super::types::{OverlayLayoutBox, PowerMenuAction, Rect, SystemUtilityAction, WindowsEdition};

/// Credential entry mode on modern Sign-In screens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthCredentialKind {
    Password,
    Pin,
}

/// User account shown on the Welcome screen or bottom-left account switcher.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserAccount {
    pub id: u32,
    pub username: String,
    pub display_name: String,
    pub avatar_id: String,
    pub password: Option<String>,
    pub pin: Option<String>,
    pub password_hint: Option<String>,
    pub unread_mail_count: u32,
    pub running_programs_count: u32,
    pub is_admin: bool,
    pub is_signed_in: bool,
}

impl UserAccount {
    pub fn new(id: u32, username: impl Into<String>, display_name: impl Into<String>) -> Self {
        Self {
            id,
            username: username.into(),
            display_name: display_name.into(),
            avatar_id: "default_user".to_string(),
            password: None,
            pin: None,
            password_hint: None,
            unread_mail_count: 0,
            running_programs_count: 0,
            is_admin: true,
            is_signed_in: false,
        }
    }

    pub fn requires_credential(&self) -> bool {
        self.password.is_some() || self.pin.is_some()
    }
}

/// Quick status badge displayed on the Lock Screen (e.g., Mail, Calendar, Weather).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuickStatusBadge {
    pub app_id: String,
    pub label: String,
    pub count: u32,
    pub detail_text: Option<String>,
}

/// Current stage of the Logon UI state machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogonStage {
    /// WinXP Welcome screen with clickable user account tiles.
    XpWelcome,
    /// WinXP "Turn off computer" dialog (Stand By, Turn Off, Restart, Cancel).
    XpTurnOffDialog,
    /// Win7/8.1/10/11 Lock Screen with clock, date, and quick status badges.
    LockScreen,
    /// Password / PIN Sign-In screen.
    SignIn,
    /// Authenticated desktop session.
    SignedIn { user_id: u32 },
}

/// Outcome returned by submitting credentials or clicking a user tile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LogonResult {
    Authenticated { user_id: u32 },
    NeedsCredential { user_id: u32 },
    Failed {
        attempts: u32,
        error_message: String,
        hint: Option<String>,
    },
    NoUserSelected,
}

/// Complete state for the Windows Lock Screen and Logon UI.
#[derive(Debug, Clone)]
pub struct LogonUiState {
    pub edition: WindowsEdition,
    pub stage: LogonStage,
    pub users: Vec<UserAccount>,
    pub selected_user_id: Option<u32>,
    pub credential_kind: AuthCredentialKind,
    pub input_buffer: String,
    pub clock_time: String,
    pub clock_date: String,
    pub quick_status_badges: Vec<QuickStatusBadge>,
    /// Vertical slide-up progress during Lock Screen dismissal (0.0 = resting, 1.0 = dismissed).
    pub lock_slide_progress: f32,
    pub lock_sliding_out: bool,
    /// Failed-password shake animation state.
    pub shake_timer_ms: u32,
    pub shake_duration_ms: u32,
    pub failed_attempts: u32,
    pub show_password_hint: bool,
    pub last_error: Option<String>,
    pub power_menu_open: bool,
    pub network_connected: bool,
    pub ease_of_access_open: bool,
    pub last_utility_action: Option<SystemUtilityAction>,
}

impl LogonUiState {
    /// Creates a new Logon UI initialized to the edition's authentic initial screen.
    pub fn new(edition: WindowsEdition, users: Vec<UserAccount>) -> Self {
        let selected_user_id = users.first().map(|u| u.id);
        let stage = if edition.uses_xp_welcome() {
            LogonStage::XpWelcome
        } else if edition.has_lock_screen() {
            LogonStage::LockScreen
        } else {
            LogonStage::SignIn
        };
        let credential_kind = users
            .first()
            .and_then(|u| u.pin.as_ref().map(|_| AuthCredentialKind::Pin))
            .unwrap_or(AuthCredentialKind::Password);

        Self {
            edition,
            stage,
            users,
            selected_user_id,
            credential_kind,
            input_buffer: String::new(),
            clock_time: "12:00".to_string(),
            clock_date: "Saturday, December 12".to_string(),
            quick_status_badges: Vec::new(),
            lock_slide_progress: 0.0,
            lock_sliding_out: false,
            shake_timer_ms: 0,
            shake_duration_ms: 420,
            failed_attempts: 0,
            show_password_hint: false,
            last_error: None,
            power_menu_open: false,
            network_connected: true,
            ease_of_access_open: false,
            last_utility_action: None,
        }
    }

    /// Updates the displayed Lock Screen clock and date strings.
    pub fn set_clock(&mut self, time: impl Into<String>, date: impl Into<String>) {
        self.clock_time = time.into();
        self.clock_date = date.into();
    }

    /// Adds a quick status badge to the Lock Screen.
    pub fn add_quick_status_badge(&mut self, badge: QuickStatusBadge) {
        self.quick_status_badges.push(badge);
    }

    /// Returns the currently selected user account, if any.
    pub fn selected_user(&self) -> Option<&UserAccount> {
        let id = self.selected_user_id?;
        self.users.iter().find(|u| u.id == id)
    }

    /// Locks the current session back to the edition's lock or welcome screen.
    pub fn lock(&mut self) {
        self.input_buffer.clear();
        self.last_error = None;
        self.show_password_hint = false;
        self.shake_timer_ms = 0;
        self.lock_slide_progress = 0.0;
        self.lock_sliding_out = false;
        self.power_menu_open = false;
        self.stage = if self.edition.uses_xp_welcome() {
            LogonStage::XpWelcome
        } else if self.edition.has_lock_screen() {
            LogonStage::LockScreen
        } else {
            LogonStage::SignIn
        };
    }

    /// Begins dismissing the Lock Screen (Space, Enter, Esc, or click).
    pub fn dismiss_lock_screen(&mut self) -> bool {
        if self.stage != LogonStage::LockScreen {
            return false;
        }
        self.lock_sliding_out = true;
        true
    }

    /// Applies an upward drag gesture (positive `drag_px` = upward) on the Lock Screen.
    /// Crossing 35% of `viewport_height` completes the transition to Sign-In.
    pub fn drag_lock_screen(&mut self, drag_px: i32, viewport_height: i32) -> bool {
        if self.stage != LogonStage::LockScreen || viewport_height <= 0 {
            return false;
        }
        let progress = (drag_px.max(0) as f32 / viewport_height as f32).clamp(0.0, 1.0);
        self.lock_slide_progress = progress;
        if progress >= 0.35 {
            self.complete_lock_dismiss();
            return true;
        }
        false
    }

    /// Immediately transitions from LockScreen to SignIn.
    pub fn complete_lock_dismiss(&mut self) {
        if self.stage == LogonStage::LockScreen {
            self.lock_slide_progress = 1.0;
            self.lock_sliding_out = false;
            self.stage = LogonStage::SignIn;
        }
    }

    /// Selects a user account (either from WinXP Welcome tiles or bottom-left switcher).
    /// On WinXP, clicking a passwordless account signs in immediately.
    pub fn select_user(&mut self, user_id: u32) -> LogonResult {
        let Some(idx) = self.users.iter().position(|u| u.id == user_id) else {
            return LogonResult::NoUserSelected;
        };
        self.selected_user_id = Some(user_id);
        self.input_buffer.clear();
        self.last_error = None;
        self.show_password_hint = false;
        self.shake_timer_ms = 0;

        if self.users[idx].pin.is_some() && !self.edition.uses_xp_welcome() {
            self.credential_kind = AuthCredentialKind::Pin;
        } else {
            self.credential_kind = AuthCredentialKind::Password;
        }

        if self.stage == LogonStage::XpWelcome && !self.users[idx].requires_credential() {
            self.users[idx].is_signed_in = true;
            self.stage = LogonStage::SignedIn { user_id };
            return LogonResult::Authenticated { user_id };
        }

        LogonResult::NeedsCredential { user_id }
    }

    /// Switches between Password and PIN credential entry when supported by the account.
    pub fn set_credential_kind(&mut self, kind: AuthCredentialKind) {
        self.credential_kind = kind;
        self.input_buffer.clear();
        self.last_error = None;
    }

    /// Appends a character to the password or PIN buffer.
    pub fn type_char(&mut self, ch: char) {
        if !matches!(self.stage, LogonStage::SignIn | LogonStage::XpWelcome) {
            return;
        }
        if self.credential_kind == AuthCredentialKind::Pin && !ch.is_ascii_digit() {
            return;
        }
        self.input_buffer.push(ch);
    }

    /// Deletes the last character from the password or PIN buffer.
    pub fn backspace(&mut self) {
        self.input_buffer.pop();
    }

    /// Validates the entered credential for the selected user.
    pub fn submit_credential(&mut self) -> LogonResult {
        let Some(user_id) = self.selected_user_id else {
            return LogonResult::NoUserSelected;
        };
        let Some(idx) = self.users.iter().position(|u| u.id == user_id) else {
            return LogonResult::NoUserSelected;
        };

        let expected = match self.credential_kind {
            AuthCredentialKind::Password => self.users[idx].password.as_deref(),
            AuthCredentialKind::Pin => self.users[idx].pin.as_deref(),
        };

        let matched = match expected {
            None => true,
            Some(secret) => self.input_buffer == secret,
        };

        if matched {
            self.users[idx].is_signed_in = true;
            self.input_buffer.clear();
            self.failed_attempts = 0;
            self.show_password_hint = false;
            self.last_error = None;
            self.shake_timer_ms = 0;
            self.stage = LogonStage::SignedIn { user_id };
            LogonResult::Authenticated { user_id }
        } else {
            self.failed_attempts = self.failed_attempts.saturating_add(1);
            self.input_buffer.clear();
            self.shake_timer_ms = self.shake_duration_ms;
            self.show_password_hint = self.users[idx].password_hint.is_some();
            let error_message = match self.credential_kind {
                AuthCredentialKind::Pin => {
                    "The PIN is incorrect. Try again.".to_string()
                }
                AuthCredentialKind::Password => {
                    "The password is incorrect. Try again.".to_string()
                }
            };
            self.last_error = Some(error_message.clone());
            LogonResult::Failed {
                attempts: self.failed_attempts,
                error_message,
                hint: self.users[idx].password_hint.clone(),
            }
        }
    }

    /// Advances Lock Screen slide-up and failed-password shake animations by `dt_ms`.
    pub fn tick(&mut self, dt_ms: u32) {
        if self.stage == LogonStage::LockScreen && self.lock_sliding_out {
            let step = (dt_ms as f32) / 240.0;
            self.lock_slide_progress = (self.lock_slide_progress + step).min(1.0);
            if self.lock_slide_progress >= 1.0 {
                self.complete_lock_dismiss();
            }
        }
        if self.shake_timer_ms > 0 {
            self.shake_timer_ms = self.shake_timer_ms.saturating_sub(dt_ms);
        }
    }

    /// Computes horizontal pixel shake offset for the password box during a failed attempt.
    pub fn shake_offset_px(&self) -> i32 {
        if self.shake_timer_ms == 0 || self.shake_duration_ms == 0 {
            return 0;
        }
        let elapsed = self.shake_duration_ms.saturating_sub(self.shake_timer_ms);
        let phase = (elapsed / 35) % 4;
        let decay = (self.shake_timer_ms as f32) / (self.shake_duration_ms as f32);
        let amp = (12.0 * decay).round() as i32;
        match phase {
            0 => -amp,
            1 => amp,
            2 => -(amp / 2),
            _ => amp / 2,
        }
    }

    /// Opens the WinXP "Turn off computer" dialog from the Welcome screen.
    pub fn xp_open_turn_off(&mut self) -> bool {
        if self.stage != LogonStage::XpWelcome {
            return false;
        }
        self.stage = LogonStage::XpTurnOffDialog;
        true
    }

    /// Cancels the WinXP "Turn off computer" dialog back to the Welcome screen.
    pub fn xp_cancel_turn_off(&mut self) -> bool {
        if self.stage != LogonStage::XpTurnOffDialog {
            return false;
        }
        self.stage = LogonStage::XpWelcome;
        true
    }

    /// Invokes a bottom-right utility control (Network, Ease of Access, Power).
    pub fn trigger_utility(&mut self, action: SystemUtilityAction) {
        match action {
            SystemUtilityAction::EaseOfAccess => {
                self.ease_of_access_open = !self.ease_of_access_open;
            }
            SystemUtilityAction::Power(_) => {
                self.power_menu_open = false;
            }
            SystemUtilityAction::Network => {}
        }
        self.last_utility_action = Some(action);
    }

    /// Computes interactive layout boxes for the active stage within `viewport`.
    pub fn layout_boxes(&self, viewport: Rect) -> Vec<OverlayLayoutBox> {
        let mut boxes = Vec::new();
        match self.stage {
            LogonStage::XpWelcome => {
                let start_x = viewport.x + (viewport.width / 2) + 24;
                let mut y = viewport.y + 120;
                for user in &self.users {
                    let focused = self.selected_user_id == Some(user.id);
                    let mut label = user.display_name.clone();
                    if user.unread_mail_count > 0 {
                        label.push_str(&format!(" ({} unread mail)", user.unread_mail_count));
                    }
                    boxes.push(OverlayLayoutBox::new(
                        format!("xp_user_{}", user.id),
                        label,
                        Rect::new(start_x, y, 280, 64),
                        true,
                        focused,
                    ));
                    y += 76;
                }
                boxes.push(OverlayLayoutBox::new(
                    "xp_turn_off",
                    "Turn off computer",
                    Rect::new(viewport.x + 24, viewport.bottom() - 48, 170, 32),
                    true,
                    false,
                ));
            }
            LogonStage::XpTurnOffDialog => {
                let cx = viewport.x + viewport.width / 2;
                let cy = viewport.y + viewport.height / 2;
                boxes.push(OverlayLayoutBox::new(
                    "xp_standby",
                    "Stand By",
                    Rect::new(cx - 120, cy - 16, 72, 48),
                    true,
                    false,
                ));
                boxes.push(OverlayLayoutBox::new(
                    "xp_turn_off_confirm",
                    "Turn Off",
                    Rect::new(cx - 36, cy - 16, 72, 48),
                    true,
                    true,
                ));
                boxes.push(OverlayLayoutBox::new(
                    "xp_restart",
                    "Restart",
                    Rect::new(cx + 48, cy - 16, 72, 48),
                    true,
                    false,
                ));
                boxes.push(OverlayLayoutBox::new(
                    "xp_cancel",
                    "Cancel",
                    Rect::new(cx + 56, cy + 56, 72, 24),
                    true,
                    false,
                ));
            }
            LogonStage::LockScreen => {
                let slide_y = (self.lock_slide_progress * viewport.height as f32).round() as i32;
                let clock_rect = if self.edition == WindowsEdition::Win11 {
                    Rect::new(
                        viewport.x + (viewport.width - 320) / 2,
                        viewport.y + 84 - slide_y,
                        320,
                        120,
                    )
                } else {
                    Rect::new(viewport.x + 48, viewport.bottom() - 220 - slide_y, 320, 120)
                };
                boxes.push(OverlayLayoutBox::new(
                    "lock_clock",
                    format!("{} - {}", self.clock_time, self.clock_date),
                    clock_rect,
                    true,
                    false,
                ));
                for (i, badge) in self.quick_status_badges.iter().enumerate() {
                    boxes.push(OverlayLayoutBox::new(
                        format!("lock_badge_{}", badge.app_id),
                        format!("{}: {}", badge.label, badge.count),
                        Rect::new(
                            clock_rect.x + (i as i32) * 84,
                            clock_rect.bottom() + 12,
                            76,
                            28,
                        ),
                        true,
                        false,
                    ));
                }
            }
            LogonStage::SignIn => {
                let cx = viewport.x + viewport.width / 2;
                let cy = viewport.y + viewport.height / 2;
                let shake = self.shake_offset_px();
                let cred_label = match self.credential_kind {
                    AuthCredentialKind::Password => "Password",
                    AuthCredentialKind::Pin => "PIN",
                };
                boxes.push(OverlayLayoutBox::new(
                    "signin_input",
                    cred_label,
                    Rect::new(cx - 140 + shake, cy + 16, 280, 34),
                    true,
                    true,
                ));
                // Bottom-left multi-user switcher.
                let mut uy = viewport.bottom() - 32 - (self.users.len() as i32 * 44);
                for user in &self.users {
                    boxes.push(OverlayLayoutBox::new(
                        format!("switcher_user_{}", user.id),
                        user.display_name.clone(),
                        Rect::new(viewport.x + 24, uy, 200, 38),
                        true,
                        self.selected_user_id == Some(user.id),
                    ));
                    uy += 44;
                }
                // Bottom-right Network, Ease of Access, Power controls.
                let by = viewport.bottom() - 56;
                boxes.push(OverlayLayoutBox::new(
                    "utility_network",
                    if self.network_connected {
                        "Network (Connected)"
                    } else {
                        "Network (Offline)"
                    },
                    Rect::new(viewport.right() - 168, by, 44, 36),
                    true,
                    false,
                ));
                boxes.push(OverlayLayoutBox::new(
                    "utility_ease_of_access",
                    "Ease of Access",
                    Rect::new(viewport.right() - 116, by, 44, 36),
                    true,
                    self.ease_of_access_open,
                ));
                boxes.push(OverlayLayoutBox::new(
                    "utility_power",
                    "Power",
                    Rect::new(viewport.right() - 64, by, 44, 36),
                    true,
                    self.power_menu_open,
                ));
            }
            LogonStage::SignedIn { .. } => {}
        }
        boxes
    }

    /// Helper for invoking power actions from the WinXP Turn off computer dialog.
    pub fn xp_select_power(&mut self, action: PowerMenuAction) {
        if self.stage == LogonStage::XpTurnOffDialog {
            self.last_utility_action = Some(SystemUtilityAction::Power(action));
        }
    }
}
