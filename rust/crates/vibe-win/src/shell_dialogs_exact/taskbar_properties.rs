//! Authentic Windows Taskbar and Start Menu Properties dialog across
//! Windows 3.1 through Windows 11.

use super::edition::{DialogButton, DialogButtonId, DialogLifecycle, WindowsEdition};

/// Tabs shown in Taskbar and Start Menu Properties.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TaskbarPropertiesTabId {
    Taskbar,
    StartMenu,
    Toolbars,
    Navigation,
}

impl TaskbarPropertiesTabId {
    pub const fn title(self) -> &'static str {
        match self {
            Self::Taskbar => "Taskbar",
            Self::StartMenu => "Start Menu",
            Self::Toolbars => "Toolbars",
            Self::Navigation => "Navigation",
        }
    }
}

/// Screen edge where the taskbar is docked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TaskbarLocation {
    Bottom,
    Left,
    Top,
    Right,
}

impl TaskbarLocation {
    pub const ALL: [Self; 4] = [Self::Bottom, Self::Left, Self::Top, Self::Right];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Bottom => "Bottom",
            Self::Left => "Left",
            Self::Top => "Top",
            Self::Right => "Right",
        }
    }
}

/// How taskbar window buttons are grouped and combined.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TaskbarButtonCombine {
    AlwaysCombineHideLabels,
    CombineWhenFull,
    NeverCombine,
}

impl TaskbarButtonCombine {
    pub const fn label(self) -> &'static str {
        match self {
            Self::AlwaysCombineHideLabels => "Always combine, hide labels",
            Self::CombineWhenFull => "Combine when taskbar is full",
            Self::NeverCombine => "Never combine",
        }
    }
}

/// Taskbar icon alignment (Windows 11).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskbarAlignment {
    Left,
    Center,
}

/// Notification area icon visibility behavior (from `Customize...`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotificationIconBehavior {
    ShowIconAndNotifications,
    HideIconAndNotifications,
    OnlyShowNotifications,
}

impl NotificationIconBehavior {
    pub const fn label(self) -> &'static str {
        match self {
            Self::ShowIconAndNotifications => "Show icon and notifications",
            Self::HideIconAndNotifications => "Hide icon and notifications",
            Self::OnlyShowNotifications => "Only show notifications",
        }
    }
}

/// A single tray icon entry in Notification Area Customize.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotificationIconEntry {
    pub id: String,
    pub name: String,
    pub behavior: NotificationIconBehavior,
}

/// Start Menu style option (Windows XP / Vista).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartMenuStyle {
    Modern,
    Classic,
}

/// Power button default action on the Start Menu (Vista / Win7).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartMenuPowerAction {
    ShutDown,
    SwitchUser,
    LogOff,
    Lock,
    Restart,
    Sleep,
    Hibernate,
}

/// Full Taskbar and Start Menu Properties state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarSettingsState {
    pub lock_taskbar: bool,
    pub auto_hide_taskbar: bool,
    pub use_small_taskbar_buttons: bool,
    pub keep_taskbar_on_top: bool,
    pub show_quick_launch: bool,
    pub show_clock: bool,
    pub taskbar_location: TaskbarLocation,
    pub taskbar_buttons: TaskbarButtonCombine,
    pub use_desktop_peek: bool,
    pub alignment: TaskbarAlignment,
    pub always_show_all_tray_icons: bool,
    pub notification_icons: Vec<NotificationIconEntry>,
    pub start_menu_style: StartMenuStyle,
    pub start_menu_power_action: StartMenuPowerAction,
    pub store_recent_programs: bool,
    pub store_recent_items: bool,
}

impl TaskbarSettingsState {
    pub fn default_for(edition: WindowsEdition) -> Self {
        let taskbar_buttons = match edition {
            WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => TaskbarButtonCombine::NeverCombine,
            WindowsEdition::WinXp | WindowsEdition::WinVista => {
                TaskbarButtonCombine::CombineWhenFull
            }
            WindowsEdition::Win7
            | WindowsEdition::Win8
            | WindowsEdition::Win81
            | WindowsEdition::Win10
            | WindowsEdition::Win11 => TaskbarButtonCombine::AlwaysCombineHideLabels,
        };

        let notification_icons = vec![
            NotificationIconEntry {
                id: "volume".to_string(),
                name: "Volume".to_string(),
                behavior: NotificationIconBehavior::ShowIconAndNotifications,
            },
            NotificationIconEntry {
                id: "network".to_string(),
                name: "Network".to_string(),
                behavior: NotificationIconBehavior::ShowIconAndNotifications,
            },
            NotificationIconEntry {
                id: "power".to_string(),
                name: "Power".to_string(),
                behavior: NotificationIconBehavior::ShowIconAndNotifications,
            },
            NotificationIconEntry {
                id: "action_center".to_string(),
                name: "Action Center".to_string(),
                behavior: NotificationIconBehavior::ShowIconAndNotifications,
            },
            NotificationIconEntry {
                id: "safely_remove".to_string(),
                name: "Windows Explorer - Safely Remove Hardware".to_string(),
                behavior: NotificationIconBehavior::OnlyShowNotifications,
            },
        ];

        Self {
            lock_taskbar: edition >= WindowsEdition::WinXp,
            auto_hide_taskbar: false,
            use_small_taskbar_buttons: false,
            keep_taskbar_on_top: true,
            show_quick_launch: matches!(
                edition,
                WindowsEdition::Win98
                    | WindowsEdition::WinMe
                    | WindowsEdition::Win2000
                    | WindowsEdition::WinXp
                    | WindowsEdition::WinVista
            ),
            show_clock: true,
            taskbar_location: TaskbarLocation::Bottom,
            taskbar_buttons,
            use_desktop_peek: edition.supports_desktop_peek(),
            alignment: if edition == WindowsEdition::Win11 {
                TaskbarAlignment::Center
            } else {
                TaskbarAlignment::Left
            },
            always_show_all_tray_icons: false,
            notification_icons,
            start_menu_style: if edition >= WindowsEdition::WinXp {
                StartMenuStyle::Modern
            } else {
                StartMenuStyle::Classic
            },
            start_menu_power_action: StartMenuPowerAction::ShutDown,
            store_recent_programs: true,
            store_recent_items: true,
        }
    }
}

/// Interactive Taskbar and Start Menu Properties dialog.
#[derive(Debug, Clone)]
pub struct TaskbarPropertiesDialog {
    pub edition: WindowsEdition,
    pub tabs: Vec<TaskbarPropertiesTabId>,
    pub active_tab: TaskbarPropertiesTabId,
    pub settings: TaskbarSettingsState,
    pub notification_customize_open: bool,
    pub dirty: bool,
    pub lifecycle: DialogLifecycle,
    committed: TaskbarSettingsState,
}

impl TaskbarPropertiesDialog {
    /// Open Taskbar and Start Menu Properties for the given Windows edition.
    pub fn new(edition: WindowsEdition) -> Self {
        let tabs = match edition {
            WindowsEdition::Win31 => vec![TaskbarPropertiesTabId::Taskbar],
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp
            | WindowsEdition::WinVista => vec![
                TaskbarPropertiesTabId::Taskbar,
                TaskbarPropertiesTabId::StartMenu,
            ],
            WindowsEdition::Win7 => vec![
                TaskbarPropertiesTabId::Taskbar,
                TaskbarPropertiesTabId::StartMenu,
                TaskbarPropertiesTabId::Toolbars,
            ],
            WindowsEdition::Win8 | WindowsEdition::Win81 => vec![
                TaskbarPropertiesTabId::Taskbar,
                TaskbarPropertiesTabId::Navigation,
                TaskbarPropertiesTabId::Toolbars,
            ],
            WindowsEdition::Win10 | WindowsEdition::Win11 => vec![
                TaskbarPropertiesTabId::Taskbar,
                TaskbarPropertiesTabId::StartMenu,
            ],
        };

        let settings = TaskbarSettingsState::default_for(edition);
        Self {
            edition,
            tabs,
            active_tab: TaskbarPropertiesTabId::Taskbar,
            committed: settings.clone(),
            settings,
            notification_customize_open: false,
            dirty: false,
            lifecycle: DialogLifecycle::Open,
        }
    }

    /// Authentic dialog window title for this edition.
    pub const fn title(&self) -> &'static str {
        match self.edition {
            WindowsEdition::Win31 => "Desktop",
            WindowsEdition::Win95 | WindowsEdition::WinNt4 => "Taskbar Properties",
            WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp
            | WindowsEdition::WinVista
            | WindowsEdition::Win7 => "Taskbar and Start Menu Properties",
            WindowsEdition::Win8 | WindowsEdition::Win81 => "Taskbar and Navigation properties",
            WindowsEdition::Win10 | WindowsEdition::Win11 => "Taskbar Settings",
        }
    }

    /// Whether the Show Desktop Peek checkbox is shown on this edition.
    pub const fn supports_desktop_peek(&self) -> bool {
        self.edition.supports_desktop_peek()
    }

    /// Label for the Desktop Peek option.
    pub const fn desktop_peek_label(&self) -> &'static str {
        if matches!(self.edition, WindowsEdition::Win7) {
            "Use Aero Peek to preview the desktop"
        } else {
            "Use Peek to preview the desktop when you move your mouse to the Show desktop button at the end of the taskbar"
        }
    }

    /// Allowed docking locations for the taskbar on this edition.
    pub fn available_locations(&self) -> Vec<TaskbarLocation> {
        if self.edition == WindowsEdition::Win11 {
            vec![TaskbarLocation::Bottom]
        } else {
            TaskbarLocation::ALL.to_vec()
        }
    }

    /// Switch active tab if present.
    pub fn select_tab(&mut self, tab: TaskbarPropertiesTabId) -> bool {
        if self.tabs.contains(&tab) {
            self.active_tab = tab;
            true
        } else {
            false
        }
    }

    /// Footer buttons (`OK`, `Cancel`, `Apply`).
    pub fn buttons(&self) -> Vec<DialogButton> {
        vec![
            DialogButton::new(DialogButtonId::Ok, "OK", true, true),
            DialogButton::new(DialogButtonId::Cancel, "Cancel", true, false),
            DialogButton::new(DialogButtonId::Apply, "Apply", self.dirty, false),
        ]
    }

    pub fn set_lock_taskbar(&mut self, value: bool) {
        self.settings.lock_taskbar = value;
        self.dirty = true;
    }

    pub fn set_auto_hide(&mut self, value: bool) {
        self.settings.auto_hide_taskbar = value;
        self.dirty = true;
    }

    pub fn set_use_small_buttons(&mut self, value: bool) {
        self.settings.use_small_taskbar_buttons = value;
        self.dirty = true;
    }

    pub fn set_taskbar_location(&mut self, location: TaskbarLocation) -> bool {
        if self.available_locations().contains(&location) {
            self.settings.taskbar_location = location;
            self.dirty = true;
            true
        } else {
            false
        }
    }

    pub fn set_taskbar_buttons(&mut self, combine: TaskbarButtonCombine) {
        self.settings.taskbar_buttons = combine;
        self.dirty = true;
    }

    pub fn set_use_desktop_peek(&mut self, value: bool) {
        self.settings.use_desktop_peek = value;
        self.dirty = true;
    }

    /// Open the Notification Area `Customize...` subdialog.
    pub fn open_notification_customize(&mut self) {
        self.notification_customize_open = true;
    }

    /// Close the Notification Area `Customize...` subdialog.
    pub fn close_notification_customize(&mut self) {
        self.notification_customize_open = false;
    }

    /// Update the behavior of a specific tray icon by `id`.
    pub fn set_notification_icon_behavior(
        &mut self,
        icon_id: &str,
        behavior: NotificationIconBehavior,
    ) -> bool {
        if let Some(entry) = self
            .settings
            .notification_icons
            .iter_mut()
            .find(|e| e.id == icon_id)
        {
            entry.behavior = behavior;
            self.dirty = true;
            true
        } else {
            false
        }
    }

    pub fn apply(&mut self) {
        self.committed = self.settings.clone();
        self.dirty = false;
    }

    pub fn accept(&mut self) {
        self.apply();
        self.notification_customize_open = false;
        self.lifecycle = DialogLifecycle::Accepted;
    }

    pub fn cancel(&mut self) {
        self.settings = self.committed.clone();
        self.dirty = false;
        self.notification_customize_open = false;
        self.lifecycle = DialogLifecycle::Cancelled;
    }
}
