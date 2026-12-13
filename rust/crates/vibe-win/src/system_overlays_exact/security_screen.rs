//! Authentic Windows Ctrl+Alt+Del Security Options Screen (SAS / Winlogon).
//!
//! Provides the exact Windows options (`Lock`, `Switch user`, `Sign out`,
//! `Change a password`, `Task Manager`, `Cancel`), keyboard and pointer
//! navigation, bottom-right Network / Ease of Access / Power controls, and the
//! inline Change a password form.

use super::types::{OverlayLayoutBox, Rect, SystemUtilityAction, WindowsEdition};

/// Exact actions presented on the Windows Ctrl+Alt+Del Security Screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecurityOption {
    Lock,
    SwitchUser,
    SignOut,
    ChangePassword,
    TaskManager,
    Cancel,
}

impl SecurityOption {
    /// Returns the authentic Windows label for each option.
    pub fn label(self, edition: WindowsEdition) -> &'static str {
        match self {
            Self::Lock => match edition {
                WindowsEdition::WinVista | WindowsEdition::Win7 => "Lock this computer",
                _ => "Lock",
            },
            Self::SwitchUser => "Switch user",
            Self::SignOut => match edition {
                WindowsEdition::WinXP | WindowsEdition::WinVista | WindowsEdition::Win7 => {
                    "Log off"
                }
                _ => "Sign out",
            },
            Self::ChangePassword => "Change a password",
            Self::TaskManager => match edition {
                WindowsEdition::WinVista | WindowsEdition::Win7 => "Start Task Manager",
                _ => "Task Manager",
            },
            Self::Cancel => "Cancel",
        }
    }

    /// Canonical order of options on the Security Screen.
    pub const ALL: [SecurityOption; 6] = [
        Self::Lock,
        Self::SwitchUser,
        Self::SignOut,
        Self::ChangePassword,
        Self::TaskManager,
        Self::Cancel,
    ];
}

/// Result returned when an item or utility control is activated on the Security Screen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecurityScreenOutcome {
    OptionSelected(SecurityOption),
    UtilityTriggered(SystemUtilityAction),
    PasswordChanged,
    PasswordChangeError(String),
}

/// Inline form state for `Change a password` on the Security Screen.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ChangePasswordForm {
    pub active: bool,
    pub old_password: String,
    pub new_password: String,
    pub confirm_password: String,
}

/// State for the Ctrl+Alt+Del Security Options Screen.
#[derive(Debug, Clone)]
pub struct SecurityOptionsScreen {
    pub edition: WindowsEdition,
    pub active: bool,
    pub fast_user_switching_enabled: bool,
    pub selected_index: usize,
    pub change_password: ChangePasswordForm,
    pub network_connected: bool,
    pub ease_of_access_open: bool,
    pub power_menu_open: bool,
    pub last_outcome: Option<SecurityScreenOutcome>,
}

impl SecurityOptionsScreen {
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            active: false,
            fast_user_switching_enabled: true,
            selected_index: 0,
            change_password: ChangePasswordForm::default(),
            network_connected: true,
            ease_of_access_open: false,
            power_menu_open: false,
            last_outcome: None,
        }
    }

    /// Opens the Secure Attention Sequence (`Ctrl+Alt+Del`) screen.
    pub fn open(&mut self) {
        self.active = true;
        self.selected_index = 0;
        self.change_password = ChangePasswordForm::default();
        self.power_menu_open = false;
        self.ease_of_access_open = false;
        self.last_outcome = None;
    }

    /// Closes the Security Screen.
    pub fn close(&mut self) {
        self.active = false;
        self.change_password.active = false;
        self.power_menu_open = false;
    }

    /// Returns the list of currently available options in canonical order.
    pub fn available_options(&self) -> Vec<SecurityOption> {
        SecurityOption::ALL
            .iter()
            .copied()
            .filter(|opt| {
                *opt != SecurityOption::SwitchUser || self.fast_user_switching_enabled
            })
            .collect()
    }

    /// Moves keyboard focus up one option (wrapping).
    pub fn move_up(&mut self) {
        let len = self.available_options().len();
        if len == 0 {
            return;
        }
        self.selected_index = if self.selected_index == 0 {
            len - 1
        } else {
            self.selected_index - 1
        };
    }

    /// Moves keyboard focus down one option (wrapping).
    pub fn move_down(&mut self) {
        let len = self.available_options().len();
        if len == 0 {
            return;
        }
        self.selected_index = (self.selected_index + 1) % len;
    }

    /// Activates the currently focused option (Enter key).
    pub fn activate_selected(&mut self) -> Option<SecurityScreenOutcome> {
        if !self.active {
            return None;
        }
        let options = self.available_options();
        let opt = *options.get(self.selected_index)?;
        self.select_option(opt)
    }

    /// Explicitly selects a Security Screen option.
    pub fn select_option(&mut self, option: SecurityOption) -> Option<SecurityScreenOutcome> {
        if !self.active {
            return None;
        }
        if !self.available_options().contains(&option) {
            return None;
        }
        match option {
            SecurityOption::ChangePassword => {
                self.change_password = ChangePasswordForm {
                    active: true,
                    old_password: String::new(),
                    new_password: String::new(),
                    confirm_password: String::new(),
                };
                let outcome = SecurityScreenOutcome::OptionSelected(option);
                self.last_outcome = Some(outcome.clone());
                Some(outcome)
            }
            SecurityOption::Cancel => {
                self.close();
                let outcome = SecurityScreenOutcome::OptionSelected(SecurityOption::Cancel);
                self.last_outcome = Some(outcome.clone());
                Some(outcome)
            }
            other => {
                self.close();
                let outcome = SecurityScreenOutcome::OptionSelected(other);
                self.last_outcome = Some(outcome.clone());
                Some(outcome)
            }
        }
    }

    /// Validates and submits the inline Change a password form against `current_password`.
    pub fn submit_password_change(&mut self, current_password: &str) -> SecurityScreenOutcome {
        let outcome = if self.change_password.old_password != current_password {
            SecurityScreenOutcome::PasswordChangeError(
                "The old password is incorrect.".to_string(),
            )
        } else if self.change_password.new_password.is_empty() {
            SecurityScreenOutcome::PasswordChangeError(
                "The new password cannot be empty.".to_string(),
            )
        } else if self.change_password.new_password != self.change_password.confirm_password {
            SecurityScreenOutcome::PasswordChangeError(
                "The passwords you typed do not match.".to_string(),
            )
        } else {
            self.change_password.active = false;
            SecurityScreenOutcome::PasswordChanged
        };
        self.last_outcome = Some(outcome.clone());
        outcome
    }

    /// Invokes a bottom-right utility control (Network, Ease of Access, Power).
    pub fn trigger_utility(&mut self, action: SystemUtilityAction) -> Option<SecurityScreenOutcome> {
        if !self.active {
            return None;
        }
        match action {
            SystemUtilityAction::EaseOfAccess => {
                self.ease_of_access_open = !self.ease_of_access_open;
            }
            SystemUtilityAction::Power(_) => {
                self.power_menu_open = false;
            }
            SystemUtilityAction::Network => {}
        }
        let outcome = SecurityScreenOutcome::UtilityTriggered(action);
        self.last_outcome = Some(outcome.clone());
        Some(outcome)
    }

    /// Computes layout boxes for the centered option list and bottom-right utility buttons.
    pub fn layout_boxes(&self, viewport: Rect) -> Vec<OverlayLayoutBox> {
        if !self.active {
            return Vec::new();
        }
        let mut boxes = Vec::new();
        let options = self.available_options();
        let item_w = 280;
        let item_h = 44;
        let gap = 8;
        let total_h = (options.len() as i32) * item_h + ((options.len() as i32 - 1) * gap);
        let x = viewport.x + (viewport.width - item_w) / 2;
        let mut y = viewport.y + (viewport.height - total_h) / 2;

        for (i, opt) in options.iter().enumerate() {
            boxes.push(OverlayLayoutBox::new(
                format!("sec_opt_{}", i),
                opt.label(self.edition),
                Rect::new(x, y, item_w, item_h),
                true,
                i == self.selected_index,
            ));
            y += item_h + gap;
        }

        // Bottom-right Network, Ease of Access, Power controls.
        let by = viewport.bottom() - 56;
        boxes.push(OverlayLayoutBox::new(
            "sec_utility_network",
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
            "sec_utility_ease_of_access",
            "Ease of Access",
            Rect::new(viewport.right() - 116, by, 44, 36),
            true,
            self.ease_of_access_open,
        ));
        boxes.push(OverlayLayoutBox::new(
            "sec_utility_power",
            "Power",
            Rect::new(viewport.right() - 64, by, 44, 36),
            true,
            self.power_menu_open,
        ));
        boxes
    }
}
