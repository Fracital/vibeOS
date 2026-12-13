//! `ShellExperienceHost.exe` and `StartMenuExperienceHost.exe` - Win10/11 XAML Shell Hosts.
//!
//! Models Start menu, Clock/Calendar flyout, Action Center, and Jump List
//! lifecycle with UWP Process Lifecycle Management (PLM) suspend/resume states.

use std::collections::BTreeMap;

/// UWP Process Lifecycle Management (PLM) execution state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlmState {
    Running,
    Suspending,
    Suspended,
    Terminated,
}

/// Shell XAML flyout surfaces hosted by `ShellExperienceHost.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellFlyout {
    ClockCalendar,
    ActionCenter,
    JumpList,
    Network,
    Volume,
}

/// Entry in an application's taskbar Jump List.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JumpListEntry {
    pub title: String,
    pub target_path: String,
    pub arguments: String,
    pub category: String,
}

/// Toast/Action Center notification item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActionCenterItem {
    pub id: u64,
    pub app_id: String,
    pub title: String,
    pub body: String,
    pub read: bool,
}

/// `StartMenuExperienceHost.exe` - dedicated Start menu XAML host.
#[derive(Debug, Clone)]
pub struct StartMenuExperienceHost {
    pub plm_state: PlmState,
    pub is_open: bool,
    pub pinned_apps: Vec<String>,
    pub search_query: String,
    pub suspend_count: u32,
    pub resume_count: u32,
}

impl Default for StartMenuExperienceHost {
    fn default() -> Self {
        Self::new()
    }
}

impl StartMenuExperienceHost {
    pub fn new() -> Self {
        Self {
            plm_state: PlmState::Suspended,
            is_open: false,
            pinned_apps: vec![
                "Microsoft.Windows.Explorer".to_string(),
                "Microsoft.WindowsTerminal".to_string(),
                "Microsoft.WindowsNotepad".to_string(),
            ],
            search_query: String::new(),
            suspend_count: 0,
            resume_count: 0,
        }
    }

    pub fn open_start(&mut self) {
        if self.plm_state != PlmState::Running {
            self.plm_state = PlmState::Running;
            self.resume_count += 1;
        }
        self.is_open = true;
    }

    pub fn close_and_suspend(&mut self) {
        self.is_open = false;
        self.search_query.clear();
        if self.plm_state == PlmState::Running {
            self.plm_state = PlmState::Suspending;
            self.plm_state = PlmState::Suspended;
            self.suspend_count += 1;
        }
    }

    pub fn pin_app(&mut self, aumid: impl Into<String>) {
        let aumid = aumid.into();
        if !self.pinned_apps.contains(&aumid) {
            self.pinned_apps.push(aumid);
        }
    }
}

/// `ShellExperienceHost.exe` - Clock, Action Center, and Jump List XAML host.
#[derive(Debug, Clone)]
pub struct ShellExperienceHost {
    pub plm_state: PlmState,
    pub active_flyout: Option<ShellFlyout>,
    pub active_jump_list_app: Option<String>,
    pub jump_lists: BTreeMap<String, Vec<JumpListEntry>>,
    pub notifications: Vec<ActionCenterItem>,
    pub do_not_disturb: bool,
    pub suspend_count: u32,
    pub resume_count: u32,
    next_notif_id: u64,
}

impl Default for ShellExperienceHost {
    fn default() -> Self {
        Self::new()
    }
}

impl ShellExperienceHost {
    pub fn new() -> Self {
        Self {
            plm_state: PlmState::Suspended,
            active_flyout: None,
            active_jump_list_app: None,
            jump_lists: BTreeMap::new(),
            notifications: Vec::new(),
            do_not_disturb: false,
            suspend_count: 0,
            resume_count: 0,
            next_notif_id: 1,
        }
    }

    fn ensure_running(&mut self) {
        if self.plm_state != PlmState::Running {
            self.plm_state = PlmState::Running;
            self.resume_count += 1;
        }
    }

    pub fn open_flyout(&mut self, flyout: ShellFlyout) {
        self.ensure_running();
        self.active_flyout = Some(flyout);
        if flyout != ShellFlyout::JumpList {
            self.active_jump_list_app = None;
        }
    }

    pub fn open_jump_list(&mut self, aumid: impl Into<String>) {
        self.ensure_running();
        self.active_flyout = Some(ShellFlyout::JumpList);
        self.active_jump_list_app = Some(aumid.into());
    }

    pub fn register_jump_list_item(&mut self, aumid: impl Into<String>, entry: JumpListEntry) {
        self.jump_lists.entry(aumid.into()).or_default().push(entry);
    }

    pub fn push_notification(
        &mut self,
        app_id: impl Into<String>,
        title: impl Into<String>,
        body: impl Into<String>,
    ) -> u64 {
        let id = self.next_notif_id;
        self.next_notif_id += 1;
        self.notifications.push(ActionCenterItem {
            id,
            app_id: app_id.into(),
            title: title.into(),
            body: body.into(),
            read: false,
        });
        id
    }

    pub fn dismiss_flyout_and_suspend(&mut self) {
        self.active_flyout = None;
        self.active_jump_list_app = None;
        if self.plm_state == PlmState::Running {
            self.plm_state = PlmState::Suspending;
            self.plm_state = PlmState::Suspended;
            self.suspend_count += 1;
        }
    }
}
