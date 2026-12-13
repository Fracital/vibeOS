//! Authentic Shut Down Windows (`Alt+F4` on Desktop) and Windows XP Log Off
//! dialogs across Windows 3.1 through Windows 11.

use super::edition::{DialogButton, DialogButtonId, DialogLifecycle, WindowsEdition};

/// Era-specific visual layout of the Shut Down dialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShutdownDialogStyle {
    /// Windows 3.1 "Exit Windows" confirmation box.
    Win31ExitDialog,
    /// Windows 95 / 98 / Me / NT 4.0 radio-button dialog.
    Win9xRadioList,
    /// Windows 2000 classic dropdown dialog.
    Win2000Dropdown,
    /// Windows XP iconic 3-button "Turn off computer" dialog.
    WinXpTurnOffButtons,
    /// Windows Vista / 7 / 8 / 8.1 / 10 / 11 modern dropdown dialog.
    ModernDropdown,
}

/// Power or session action selectable in the Shut Down / Log Off dialogs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PowerAction {
    ExitWindows,
    SwitchUser,
    LogOff,
    SignOut,
    StandBy,
    Sleep,
    Hibernate,
    ShutDown,
    Restart,
    RestartMsDos,
}

/// A single selectable item in the Shut Down dialog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShutdownOption {
    pub action: PowerAction,
    pub label: &'static str,
    pub description: &'static str,
}

/// Interactive Shut Down Windows (`Alt+F4` on Desktop) dialog.
#[derive(Debug, Clone)]
pub struct ShutdownWindowsDialog {
    pub edition: WindowsEdition,
    pub style: ShutdownDialogStyle,
    pub options: Vec<ShutdownOption>,
    pub selected_index: usize,
    /// On Windows XP, holding Shift transforms the `Stand By` button into `Hibernate`.
    pub shift_held: bool,
    pub lifecycle: DialogLifecycle,
    pub chosen_action: Option<PowerAction>,
}

impl ShutdownWindowsDialog {
    /// Open the edition-authentic Shut Down Windows dialog.
    pub fn new(edition: WindowsEdition) -> Self {
        let (style, options, default_action) = match edition {
            WindowsEdition::Win31 => (
                ShutdownDialogStyle::Win31ExitDialog,
                vec![ShutdownOption {
                    action: PowerAction::ExitWindows,
                    label: "Exit Windows",
                    description: "This will end your Windows session.",
                }],
                PowerAction::ExitWindows,
            ),
            WindowsEdition::Win95 => (
                ShutdownDialogStyle::Win9xRadioList,
                vec![
                    ShutdownOption {
                        action: PowerAction::ShutDown,
                        label: "Shut down the computer?",
                        description: "Closes all programs and shuts down Windows safely.",
                    },
                    ShutdownOption {
                        action: PowerAction::Restart,
                        label: "Restart the computer?",
                        description: "Closes all programs and restarts Windows.",
                    },
                    ShutdownOption {
                        action: PowerAction::RestartMsDos,
                        label: "Restart the computer in MS-DOS mode?",
                        description: "Exits Windows and starts a real-mode MS-DOS prompt.",
                    },
                    ShutdownOption {
                        action: PowerAction::LogOff,
                        label: "Close all programs and log on as a different user?",
                        description: "Ends your session so another user can log on.",
                    },
                ],
                PowerAction::ShutDown,
            ),
            WindowsEdition::Win98 => (
                ShutdownDialogStyle::Win9xRadioList,
                vec![
                    ShutdownOption {
                        action: PowerAction::StandBy,
                        label: "Stand by",
                        description: "Puts the computer in a low-power state.",
                    },
                    ShutdownOption {
                        action: PowerAction::ShutDown,
                        label: "Shut down",
                        description: "Shuts down Windows so you can safely turn off power.",
                    },
                    ShutdownOption {
                        action: PowerAction::Restart,
                        label: "Restart",
                        description: "Shuts down and restarts Windows.",
                    },
                    ShutdownOption {
                        action: PowerAction::RestartMsDos,
                        label: "Restart in MS-DOS mode",
                        description: "Exits Windows and restarts in MS-DOS mode.",
                    },
                ],
                PowerAction::ShutDown,
            ),
            WindowsEdition::WinMe => (
                ShutdownDialogStyle::Win9xRadioList,
                vec![
                    ShutdownOption {
                        action: PowerAction::StandBy,
                        label: "Stand by",
                        description: "Puts the computer in a low-power state.",
                    },
                    ShutdownOption {
                        action: PowerAction::ShutDown,
                        label: "Shut down",
                        description: "Shuts down Windows so you can safely turn off power.",
                    },
                    ShutdownOption {
                        action: PowerAction::Restart,
                        label: "Restart",
                        description: "Shuts down and restarts Windows.",
                    },
                ],
                PowerAction::ShutDown,
            ),
            WindowsEdition::WinNt4 => (
                ShutdownDialogStyle::Win9xRadioList,
                vec![
                    ShutdownOption {
                        action: PowerAction::ShutDown,
                        label: "Shut down the computer?",
                        description: "Ends your session and shuts down Windows NT.",
                    },
                    ShutdownOption {
                        action: PowerAction::Restart,
                        label: "Restart the computer?",
                        description: "Ends your session and restarts Windows NT.",
                    },
                    ShutdownOption {
                        action: PowerAction::LogOff,
                        label: "Close all programs and log on as a different user?",
                        description: "Logs off the current user.",
                    },
                ],
                PowerAction::ShutDown,
            ),
            WindowsEdition::Win2000 => (
                ShutdownDialogStyle::Win2000Dropdown,
                vec![
                    ShutdownOption {
                        action: PowerAction::LogOff,
                        label: "Log off User",
                        description: "Ends your session, leaving the computer running on full power.",
                    },
                    ShutdownOption {
                        action: PowerAction::ShutDown,
                        label: "Shut down",
                        description: "Ends your session and shuts down Windows so that you can safely turn off power.",
                    },
                    ShutdownOption {
                        action: PowerAction::Restart,
                        label: "Restart",
                        description: "Ends your session, shuts down Windows, and starts Windows again.",
                    },
                    ShutdownOption {
                        action: PowerAction::StandBy,
                        label: "Stand by",
                        description: "Maintains your session, keeping the computer running on low power with data still in memory.",
                    },
                ],
                PowerAction::ShutDown,
            ),
            WindowsEdition::WinXp => (
                ShutdownDialogStyle::WinXpTurnOffButtons,
                vec![
                    ShutdownOption {
                        action: PowerAction::StandBy,
                        label: "Stand By",
                        description: "Puts your computer in a low-power state so that you can quickly resume your Windows session.",
                    },
                    ShutdownOption {
                        action: PowerAction::ShutDown,
                        label: "Turn Off",
                        description: "Shuts down Windows so that you can safely turn off the computer.",
                    },
                    ShutdownOption {
                        action: PowerAction::Restart,
                        label: "Restart",
                        description: "Shuts down Windows and then starts Windows again.",
                    },
                ],
                PowerAction::ShutDown,
            ),
            WindowsEdition::WinVista | WindowsEdition::Win7 => (
                ShutdownDialogStyle::ModernDropdown,
                vec![
                    ShutdownOption {
                        action: PowerAction::SwitchUser,
                        label: "Switch user",
                        description: "Switches users without closing programs.",
                    },
                    ShutdownOption {
                        action: PowerAction::LogOff,
                        label: "Log off",
                        description: "Closes all programs and logs you off.",
                    },
                    ShutdownOption {
                        action: PowerAction::Sleep,
                        label: "Sleep",
                        description: "Keeps your session in memory and puts the computer in a low-power state so that you can quickly resume working.",
                    },
                    ShutdownOption {
                        action: PowerAction::ShutDown,
                        label: "Shut down",
                        description: "Closes all apps and turns off the PC.",
                    },
                    ShutdownOption {
                        action: PowerAction::Restart,
                        label: "Restart",
                        description: "Closes all apps and turns off the PC, and then turns it on again.",
                    },
                ],
                PowerAction::ShutDown,
            ),
            WindowsEdition::Win8
            | WindowsEdition::Win81
            | WindowsEdition::Win10
            | WindowsEdition::Win11 => (
                ShutdownDialogStyle::ModernDropdown,
                vec![
                    ShutdownOption {
                        action: PowerAction::SwitchUser,
                        label: "Switch user",
                        description: "Switches users without closing apps.",
                    },
                    ShutdownOption {
                        action: PowerAction::SignOut,
                        label: "Sign out",
                        description: "Closes all apps and signs you out.",
                    },
                    ShutdownOption {
                        action: PowerAction::Sleep,
                        label: "Sleep",
                        description: "The PC stays on but uses low power. Apps stay open so when the PC wakes up, you're instantly back to where you left off.",
                    },
                    ShutdownOption {
                        action: PowerAction::ShutDown,
                        label: "Shut down",
                        description: "Closes all apps and turns off the PC.",
                    },
                    ShutdownOption {
                        action: PowerAction::Restart,
                        label: "Restart",
                        description: "Closes all apps and turns off the PC, and then turns it on again.",
                    },
                ],
                PowerAction::ShutDown,
            ),
        };

        let selected_index = options
            .iter()
            .position(|o| o.action == default_action)
            .unwrap_or(0);

        Self {
            edition,
            style,
            options,
            selected_index,
            shift_held: false,
            lifecycle: DialogLifecycle::Open,
            chosen_action: None,
        }
    }

    /// Authentic window title bar caption.
    pub const fn title(&self) -> &'static str {
        match self.style {
            ShutdownDialogStyle::Win31ExitDialog => "Exit Windows",
            ShutdownDialogStyle::WinXpTurnOffButtons => "Turn off computer",
            _ => "Shut Down Windows",
        }
    }

    /// Authentic prompt question shown above the controls.
    pub const fn prompt_text(&self) -> &'static str {
        match self.style {
            ShutdownDialogStyle::Win31ExitDialog => "This will end your Windows session.",
            ShutdownDialogStyle::WinXpTurnOffButtons => "Turn off computer",
            ShutdownDialogStyle::Win9xRadioList => {
                if matches!(self.edition, WindowsEdition::Win95 | WindowsEdition::WinNt4) {
                    "Are you sure you want to:"
                } else {
                    "What do you want the computer to do?"
                }
            }
            ShutdownDialogStyle::Win2000Dropdown | ShutdownDialogStyle::ModernDropdown => {
                "What do you want the computer to do?"
            }
        }
    }

    /// Effective label for the XP Stand By button (turns into `Hibernate` while Shift is held).
    pub fn xp_standby_label(&self) -> &'static str {
        if self.edition == WindowsEdition::WinXp && self.shift_held {
            "Hibernate"
        } else {
            "Stand By"
        }
    }

    /// Currently highlighted option.
    pub fn selected_option(&self) -> Option<&ShutdownOption> {
        self.options.get(self.selected_index)
    }

    /// Select an option by `PowerAction`.
    pub fn select_action(&mut self, action: PowerAction) -> bool {
        if let Some(idx) = self.options.iter().position(|o| o.action == action) {
            self.selected_index = idx;
            true
        } else {
            false
        }
    }

    /// Footer buttons for the current era.
    pub fn buttons(&self) -> Vec<DialogButton> {
        match self.style {
            ShutdownDialogStyle::Win31ExitDialog => vec![
                DialogButton::new(DialogButtonId::Ok, "OK", true, true),
                DialogButton::new(DialogButtonId::Cancel, "Cancel", true, false),
            ],
            ShutdownDialogStyle::Win9xRadioList
                if matches!(self.edition, WindowsEdition::Win95 | WindowsEdition::WinNt4) =>
            {
                vec![
                    DialogButton::new(DialogButtonId::Yes, "Yes", true, true),
                    DialogButton::new(DialogButtonId::No, "No", true, false),
                    DialogButton::new(DialogButtonId::Help, "Help", true, false),
                ]
            }
            ShutdownDialogStyle::Win9xRadioList | ShutdownDialogStyle::Win2000Dropdown => vec![
                DialogButton::new(DialogButtonId::Ok, "OK", true, true),
                DialogButton::new(DialogButtonId::Cancel, "Cancel", true, false),
                DialogButton::new(DialogButtonId::Help, "Help", true, false),
            ],
            ShutdownDialogStyle::WinXpTurnOffButtons => vec![DialogButton::new(
                DialogButtonId::Cancel,
                "Cancel",
                true,
                false,
            )],
            ShutdownDialogStyle::ModernDropdown => {
                let mut btns = vec![
                    DialogButton::new(DialogButtonId::Ok, "OK", true, true),
                    DialogButton::new(DialogButtonId::Cancel, "Cancel", true, false),
                ];
                if matches!(self.edition, WindowsEdition::WinVista | WindowsEdition::Win7) {
                    btns.push(DialogButton::new(DialogButtonId::Help, "Help", true, false));
                }
                btns
            }
        }
    }

    /// Confirm the selected action (or click one of the XP buttons).
    pub fn confirm(&mut self) -> Option<PowerAction> {
        let mut action = self.selected_option().map(|o| o.action)?;
        if self.edition == WindowsEdition::WinXp
            && self.shift_held
            && action == PowerAction::StandBy
        {
            action = PowerAction::Hibernate;
        }
        self.chosen_action = Some(action);
        self.lifecycle = DialogLifecycle::Accepted;
        Some(action)
    }

    /// Dismiss without performing a power action.
    pub fn cancel(&mut self) {
        self.chosen_action = None;
        self.lifecycle = DialogLifecycle::Cancelled;
    }
}

/// Companion Windows XP "Log Off Windows" dialog (`Switch User` / `Log Off`).
#[derive(Debug, Clone)]
pub struct XpLogOffDialog {
    pub fast_user_switching_enabled: bool,
    pub lifecycle: DialogLifecycle,
    pub chosen_action: Option<PowerAction>,
}

impl XpLogOffDialog {
    pub const fn new(fast_user_switching_enabled: bool) -> Self {
        Self {
            fast_user_switching_enabled,
            lifecycle: DialogLifecycle::Open,
            chosen_action: None,
        }
    }

    pub const fn title(&self) -> &'static str {
        "Log Off Windows"
    }

    /// Available action buttons (`Switch User` + `Log Off`, or just `Log Off` if FUS is off).
    pub fn actions(&self) -> Vec<ShutdownOption> {
        let mut list = Vec::new();
        if self.fast_user_switching_enabled {
            list.push(ShutdownOption {
                action: PowerAction::SwitchUser,
                label: "Switch User",
                description: "Lets another user log on while your programs and files remain open.",
            });
        }
        list.push(ShutdownOption {
            action: PowerAction::LogOff,
            label: "Log Off",
            description: "Closes your programs and ends your Windows session.",
        });
        list
    }

    pub fn choose(&mut self, action: PowerAction) -> bool {
        let valid = match action {
            PowerAction::SwitchUser => self.fast_user_switching_enabled,
            PowerAction::LogOff => true,
            _ => false,
        };
        if valid {
            self.chosen_action = Some(action);
            self.lifecycle = DialogLifecycle::Accepted;
            true
        } else {
            false
        }
    }

    pub fn cancel(&mut self) {
        self.chosen_action = None;
        self.lifecycle = DialogLifecycle::Cancelled;
    }
}
