//! Shell Infrastructure Host (`sihost.exe`) and UWP Capability Broker (`RuntimeBroker.exe`).
//!
//! Provides:
//! - Toast notification queue with tags, groups, priorities, expiration, actions,
//!   Focus Assist (DND) suppression, Action Center history, and dismissal.
//! - Action Center / Quick Settings state (Wi-Fi, Bluetooth, Night Light, Volume,
//!   Brightness, Focus Assist, Airplane Mode, Battery Saver).
//! - `RuntimeBroker`: UWP/AppX capability grants and explicit privacy denials
//!   (`internetClient`, `documentsLibrary`, `picturesLibrary`, `microphone`,
//!   `broadFileSystemAccess`, and more) plus brokered file-picker handle leases.

use std::collections::{BTreeMap, BTreeSet};

// ---------------------------------------------------------------------------
// Toast notifications & Action Center (sihost.exe)
// ---------------------------------------------------------------------------

/// Delivery priority for a Windows toast notification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ToastPriority {
    Low,
    Normal,
    High,
    Alarm,
}

/// How activating a toast action button invokes the target app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ToastActivationType {
    Foreground,
    Background,
    Protocol,
}

/// Interactive button attached to a toast notification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToastAction {
    pub id: String,
    pub label: String,
    pub arguments: String,
    pub activation_type: ToastActivationType,
}

/// Reason a toast notification left the active queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ToastDismissReason {
    UserCanceled,
    ApplicationHidden,
    TimedOut,
    ActionActivated,
    Replaced,
}

/// Request payload used to post a new toast notification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToastRequest {
    pub app_id: String,
    pub title: String,
    pub body: String,
    pub tag: Option<String>,
    pub group: Option<String>,
    pub priority: ToastPriority,
    pub expiration_ms: Option<u64>,
    pub actions: Vec<ToastAction>,
}

impl ToastRequest {
    pub fn new(app_id: impl Into<String>, title: impl Into<String>, body: impl Into<String>) -> Self {
        Self {
            app_id: app_id.into(),
            title: title.into(),
            body: body.into(),
            tag: None,
            group: None,
            priority: ToastPriority::Normal,
            expiration_ms: None,
            actions: Vec::new(),
        }
    }

    pub fn with_tag(mut self, tag: impl Into<String>) -> Self {
        self.tag = Some(tag.into());
        self
    }

    pub fn with_group(mut self, group: impl Into<String>) -> Self {
        self.group = Some(group.into());
        self
    }

    pub fn with_priority(mut self, priority: ToastPriority) -> Self {
        self.priority = priority;
        self
    }

    pub fn with_expiration_ms(mut self, expiration_ms: u64) -> Self {
        self.expiration_ms = Some(expiration_ms);
        self
    }

    pub fn with_action(mut self, action: ToastAction) -> Self {
        self.actions.push(action);
        self
    }
}

/// Materialized toast notification stored in the active queue and Action Center history.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToastNotification {
    pub id: u64,
    pub app_id: String,
    pub title: String,
    pub body: String,
    pub tag: Option<String>,
    pub group: Option<String>,
    pub priority: ToastPriority,
    pub created_ms: u64,
    pub expiration_ms: Option<u64>,
    pub actions: Vec<ToastAction>,
    /// True if Focus Assist (DND) suppressed the popup banner.
    pub suppressed: bool,
    pub dismissed: bool,
    pub dismiss_reason: Option<ToastDismissReason>,
    pub read: bool,
}

/// Focus Assist (Do Not Disturb) mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FocusAssistMode {
    /// All notifications show normally.
    Off,
    /// Only alarms and apps on the priority list show banners.
    PriorityOnly,
    /// Only alarms show banners; all other toasts are suppressed into history.
    AlarmsOnly,
}

/// Action Center / Quick Settings toggles and sliders.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuickSettings {
    pub wifi_enabled: bool,
    pub bluetooth_enabled: bool,
    pub night_light_enabled: bool,
    pub night_light_strength: u8,
    pub volume: u8,
    pub muted: bool,
    pub brightness: u8,
    pub focus_assist: FocusAssistMode,
    pub airplane_mode: bool,
    pub battery_saver: bool,
}

impl Default for QuickSettings {
    fn default() -> Self {
        Self {
            wifi_enabled: true,
            bluetooth_enabled: true,
            night_light_enabled: false,
            night_light_strength: 50,
            volume: 75,
            muted: false,
            brightness: 80,
            focus_assist: FocusAssistMode::Off,
            airplane_mode: false,
            battery_saver: false,
        }
    }
}

impl QuickSettings {
    pub fn set_volume(&mut self, volume: u8) {
        self.volume = volume.min(100);
        if self.volume > 0 {
            self.muted = false;
        }
    }

    pub fn set_muted(&mut self, muted: bool) {
        self.muted = muted;
    }

    pub fn set_brightness(&mut self, brightness: u8) {
        self.brightness = brightness.min(100);
    }

    pub fn set_night_light(&mut self, enabled: bool, strength: Option<u8>) {
        self.night_light_enabled = enabled;
        if let Some(s) = strength {
            self.night_light_strength = s.min(100);
        }
    }

    pub fn set_focus_assist(&mut self, mode: FocusAssistMode) {
        self.focus_assist = mode;
    }

    pub fn toggle_airplane_mode(&mut self) {
        self.airplane_mode = !self.airplane_mode;
        if self.airplane_mode {
            self.wifi_enabled = false;
            self.bluetooth_enabled = false;
        }
    }
}

/// Shell Infrastructure Host (`sihost.exe`) state.
#[derive(Debug, Clone)]
pub struct ShellInfraHost {
    quick_settings: QuickSettings,
    priority_apps: BTreeSet<String>,
    active_toasts: Vec<ToastNotification>,
    history: Vec<ToastNotification>,
    next_toast_id: u64,
    max_history: usize,
}

impl Default for ShellInfraHost {
    fn default() -> Self {
        Self::new()
    }
}

impl ShellInfraHost {
    pub fn new() -> Self {
        Self {
            quick_settings: QuickSettings::default(),
            priority_apps: BTreeSet::new(),
            active_toasts: Vec::new(),
            history: Vec::new(),
            next_toast_id: 1,
            max_history: 200,
        }
    }

    pub fn quick_settings(&self) -> &QuickSettings {
        &self.quick_settings
    }

    pub fn quick_settings_mut(&mut self) -> &mut QuickSettings {
        &mut self.quick_settings
    }

    pub fn add_priority_app(&mut self, app_id: &str) {
        self.priority_apps.insert(app_id.to_ascii_lowercase());
    }

    pub fn remove_priority_app(&mut self, app_id: &str) -> bool {
        self.priority_apps.remove(&app_id.to_ascii_lowercase())
    }

    pub fn is_priority_app(&self, app_id: &str) -> bool {
        self.priority_apps.contains(&app_id.to_ascii_lowercase())
    }

    /// Returns whether a toast from `app_id` with `priority` should be suppressed
    /// under the current Focus Assist setting.
    pub fn should_suppress(&self, app_id: &str, priority: ToastPriority) -> bool {
        match self.quick_settings.focus_assist {
            FocusAssistMode::Off => false,
            FocusAssistMode::PriorityOnly => {
                priority != ToastPriority::Alarm && !self.is_priority_app(app_id)
            }
            FocusAssistMode::AlarmsOnly => priority != ToastPriority::Alarm,
        }
    }

    /// Post a toast notification. If a tag is provided and an existing toast has the
    /// same `(app_id, tag, group)`, the previous entry is replaced.
    pub fn post_toast(&mut self, req: ToastRequest, now_ms: u64) -> ToastNotification {
        if let Some(ref tag) = req.tag {
            self.replace_matching(&req.app_id, tag, req.group.as_deref());
        }

        let id = self.next_toast_id;
        self.next_toast_id += 1;

        let suppressed = self.should_suppress(&req.app_id, req.priority);
        let toast = ToastNotification {
            id,
            app_id: req.app_id,
            title: req.title,
            body: req.body,
            tag: req.tag,
            group: req.group,
            priority: req.priority,
            created_ms: now_ms,
            expiration_ms: req.expiration_ms,
            actions: req.actions,
            suppressed,
            dismissed: false,
            dismiss_reason: None,
            read: false,
        };

        if !suppressed {
            self.active_toasts.push(toast.clone());
        }
        self.history.push(toast.clone());
        if self.history.len() > self.max_history {
            let overflow = self.history.len() - self.max_history;
            self.history.drain(0..overflow);
        }

        toast
    }

    fn replace_matching(&mut self, app_id: &str, tag: &str, group: Option<&str>) {
        self.active_toasts.retain(|t| {
            !(t.app_id.eq_ignore_ascii_case(app_id)
                && t.tag.as_deref() == Some(tag)
                && t.group.as_deref() == group)
        });
        for t in &mut self.history {
            if !t.dismissed
                && t.app_id.eq_ignore_ascii_case(app_id)
                && t.tag.as_deref() == Some(tag)
                && t.group.as_deref() == group
            {
                t.dismissed = true;
                t.dismiss_reason = Some(ToastDismissReason::Replaced);
            }
        }
    }

    /// Advance the clock and expire any active or historical toasts whose
    /// `expiration_ms` has elapsed. Returns the list of newly expired toast IDs.
    pub fn tick(&mut self, now_ms: u64) -> Vec<u64> {
        let mut expired = Vec::new();
        self.active_toasts.retain(|t| {
            if let Some(exp) = t.expiration_ms {
                if now_ms >= exp {
                    expired.push(t.id);
                    return false;
                }
            }
            true
        });

        for t in &mut self.history {
            if !t.dismissed {
                if let Some(exp) = t.expiration_ms {
                    if now_ms >= exp {
                        t.dismissed = true;
                        t.dismiss_reason = Some(ToastDismissReason::TimedOut);
                        if !expired.contains(&t.id) {
                            expired.push(t.id);
                        }
                    }
                }
            }
        }
        expired
    }

    /// Dismiss a toast by ID from the active queue and mark it dismissed in history.
    pub fn dismiss(&mut self, id: u64, reason: ToastDismissReason) -> bool {
        let mut found = false;
        let prev_len = self.active_toasts.len();
        self.active_toasts.retain(|t| t.id != id);
        if self.active_toasts.len() != prev_len {
            found = true;
        }
        for t in &mut self.history {
            if t.id == id && !t.dismissed {
                t.dismissed = true;
                t.dismiss_reason = Some(reason);
                t.read = true;
                found = true;
            }
        }
        found
    }

    /// Dismiss toasts matching `(app_id, tag, group)`.
    pub fn dismiss_by_tag(&mut self, app_id: &str, tag: &str, group: Option<&str>) -> usize {
        let mut count = 0usize;
        self.active_toasts.retain(|t| {
            !(t.app_id.eq_ignore_ascii_case(app_id)
                && t.tag.as_deref() == Some(tag)
                && t.group.as_deref() == group)
        });
        for t in &mut self.history {
            if !t.dismissed
                && t.app_id.eq_ignore_ascii_case(app_id)
                && t.tag.as_deref() == Some(tag)
                && t.group.as_deref() == group
            {
                t.dismissed = true;
                t.dismiss_reason = Some(ToastDismissReason::ApplicationHidden);
                count += 1;
            }
        }
        count
    }

    /// Dismiss all toasts belonging to a group for `app_id`.
    pub fn dismiss_group(&mut self, app_id: &str, group: &str) -> usize {
        let mut count = 0usize;
        self.active_toasts.retain(|t| {
            !(t.app_id.eq_ignore_ascii_case(app_id) && t.group.as_deref() == Some(group))
        });
        for t in &mut self.history {
            if !t.dismissed
                && t.app_id.eq_ignore_ascii_case(app_id)
                && t.group.as_deref() == Some(group)
            {
                t.dismissed = true;
                t.dismiss_reason = Some(ToastDismissReason::ApplicationHidden);
                count += 1;
            }
        }
        count
    }

    /// Activate an action button on a toast, dismissing the toast and returning the action.
    pub fn activate_action(&mut self, id: u64, action_id: &str) -> Option<ToastAction> {
        let action = self
            .history
            .iter()
            .find(|t| t.id == id && !t.dismissed)
            .and_then(|t| t.actions.iter().find(|a| a.id == action_id))
            .cloned()?;
        self.dismiss(id, ToastDismissReason::ActionActivated);
        Some(action)
    }

    pub fn active_toasts(&self) -> &[ToastNotification] {
        &self.active_toasts
    }

    pub fn history(&self) -> &[ToastNotification] {
        &self.history
    }

    pub fn unread_count(&self) -> usize {
        self.history.iter().filter(|t| !t.read && !t.dismissed).count()
    }

    pub fn mark_all_read(&mut self) {
        for t in &mut self.history {
            t.read = true;
        }
    }

    pub fn clear_app_history(&mut self, app_id: &str) -> usize {
        self.active_toasts
            .retain(|t| !t.app_id.eq_ignore_ascii_case(app_id));
        let before = self.history.len();
        self.history
            .retain(|t| !t.app_id.eq_ignore_ascii_case(app_id));
        before - self.history.len()
    }

    pub fn clear_all_history(&mut self) -> usize {
        self.active_toasts.clear();
        let count = self.history.len();
        self.history.clear();
        count
    }
}

// ---------------------------------------------------------------------------
// UWP Capability Broker (RuntimeBroker.exe)
// ---------------------------------------------------------------------------

/// Standard UWP/AppX capabilities enforced by `RuntimeBroker.exe`.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum UwpCapability {
    InternetClient,
    InternetClientServer,
    PrivateNetworkClientServer,
    DocumentsLibrary,
    PicturesLibrary,
    VideosLibrary,
    MusicLibrary,
    Microphone,
    Webcam,
    Location,
    BroadFileSystemAccess,
    Custom(String),
}

impl UwpCapability {
    pub fn from_name(name: &str) -> Self {
        match name.trim() {
            "internetClient" => Self::InternetClient,
            "internetClientServer" => Self::InternetClientServer,
            "privateNetworkClientServer" => Self::PrivateNetworkClientServer,
            "documentsLibrary" => Self::DocumentsLibrary,
            "picturesLibrary" => Self::PicturesLibrary,
            "videosLibrary" => Self::VideosLibrary,
            "musicLibrary" => Self::MusicLibrary,
            "microphone" => Self::Microphone,
            "webcam" => Self::Webcam,
            "location" => Self::Location,
            "broadFileSystemAccess" => Self::BroadFileSystemAccess,
            other => Self::Custom(other.to_string()),
        }
    }

    pub fn as_str(&self) -> &str {
        match self {
            Self::InternetClient => "internetClient",
            Self::InternetClientServer => "internetClientServer",
            Self::PrivateNetworkClientServer => "privateNetworkClientServer",
            Self::DocumentsLibrary => "documentsLibrary",
            Self::PicturesLibrary => "picturesLibrary",
            Self::VideosLibrary => "videosLibrary",
            Self::MusicLibrary => "musicLibrary",
            Self::Microphone => "microphone",
            Self::Webcam => "webcam",
            Self::Location => "location",
            Self::BroadFileSystemAccess => "broadFileSystemAccess",
            Self::Custom(s) => s.as_str(),
        }
    }
}

/// Access mode for a brokered file-picker handle lease.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FileLeaseAccess {
    ReadOnly,
    ReadWrite,
}

/// Temporary file access lease granted by `RuntimeBroker.exe` after a user
/// picks a file in `FileOpenPicker` or `FileSavePicker`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokeredFileLease {
    pub handle: u64,
    pub package_family: String,
    pub path: String,
    pub access: FileLeaseAccess,
    pub granted_ms: u64,
    pub expires_ms: Option<u64>,
    pub revoked: bool,
}

impl BrokeredFileLease {
    pub fn is_valid_at(&self, now_ms: u64) -> bool {
        if self.revoked {
            return false;
        }
        match self.expires_ms {
            Some(exp) => now_ms < exp,
            None => true,
        }
    }
}

/// `RuntimeBroker.exe` UWP capability and brokered file-picker lease manager.
#[derive(Debug, Clone)]
pub struct RuntimeBroker {
    grants: BTreeMap<String, BTreeSet<UwpCapability>>,
    denied: BTreeMap<String, BTreeSet<UwpCapability>>,
    leases: BTreeMap<u64, BrokeredFileLease>,
    next_lease_handle: u64,
}

impl Default for RuntimeBroker {
    fn default() -> Self {
        Self::new()
    }
}

impl RuntimeBroker {
    pub fn new() -> Self {
        Self {
            grants: BTreeMap::new(),
            denied: BTreeMap::new(),
            leases: BTreeMap::new(),
            next_lease_handle: 0x1000,
        }
    }

    fn norm_pkg(package_family: &str) -> String {
        package_family.trim().to_ascii_lowercase()
    }

    /// Register a UWP package family with its manifest-declared capabilities.
    pub fn register_package<I>(&mut self, package_family: &str, capabilities: I)
    where
        I: IntoIterator<Item = UwpCapability>,
    {
        let key = Self::norm_pkg(package_family);
        let entry = self.grants.entry(key).or_default();
        for cap in capabilities {
            entry.insert(cap);
        }
    }

    pub fn grant_capability(&mut self, package_family: &str, cap: UwpCapability) {
        let key = Self::norm_pkg(package_family);
        self.grants.entry(key).or_default().insert(cap);
    }

    pub fn revoke_capability(&mut self, package_family: &str, cap: &UwpCapability) -> bool {
        let key = Self::norm_pkg(package_family);
        if let Some(set) = self.grants.get_mut(&key) {
            set.remove(cap)
        } else {
            false
        }
    }

    /// Explicitly deny a capability in user privacy settings, overriding manifest grants.
    pub fn deny_capability(&mut self, package_family: &str, cap: UwpCapability) {
        let key = Self::norm_pkg(package_family);
        self.denied.entry(key).or_default().insert(cap);
    }

    pub fn clear_deny(&mut self, package_family: &str, cap: &UwpCapability) -> bool {
        let key = Self::norm_pkg(package_family);
        if let Some(set) = self.denied.get_mut(&key) {
            set.remove(cap)
        } else {
            false
        }
    }

    /// Check whether `package_family` currently holds `cap`.
    pub fn check_capability(&self, package_family: &str, cap: &UwpCapability) -> bool {
        let key = Self::norm_pkg(package_family);
        if let Some(denied_set) = self.denied.get(&key) {
            if denied_set.contains(cap) {
                return false;
            }
        }
        self.grants
            .get(&key)
            .map(|set| set.contains(cap))
            .unwrap_or(false)
    }

    /// Convenience wrapper accepting the capability string name (e.g. `"documentsLibrary"`).
    pub fn check_capability_name(&self, package_family: &str, cap_name: &str) -> bool {
        self.check_capability(package_family, &UwpCapability::from_name(cap_name))
    }

    /// Issue a brokered file-picker handle lease for `package_family`.
    pub fn lease_picked_file(
        &mut self,
        package_family: &str,
        path: impl Into<String>,
        access: FileLeaseAccess,
        now_ms: u64,
        ttl_ms: Option<u64>,
    ) -> u64 {
        let handle = self.next_lease_handle;
        self.next_lease_handle += 1;

        let lease = BrokeredFileLease {
            handle,
            package_family: Self::norm_pkg(package_family),
            path: path.into(),
            access,
            granted_ms: now_ms,
            expires_ms: ttl_ms.map(|ttl| now_ms.saturating_add(ttl)),
            revoked: false,
        };
        self.leases.insert(handle, lease);
        handle
    }

    /// Validate that `handle` is an active lease owned by `package_family` with
    /// sufficient access rights at `now_ms`.
    pub fn validate_lease(
        &self,
        handle: u64,
        package_family: &str,
        write_required: bool,
        now_ms: u64,
    ) -> Option<&BrokeredFileLease> {
        let lease = self.leases.get(&handle)?;
        if lease.package_family != Self::norm_pkg(package_family) {
            return None;
        }
        if !lease.is_valid_at(now_ms) {
            return None;
        }
        if write_required && lease.access != FileLeaseAccess::ReadWrite {
            return None;
        }
        Some(lease)
    }

    pub fn revoke_lease(&mut self, handle: u64) -> bool {
        if let Some(lease) = self.leases.get_mut(&handle) {
            if !lease.revoked {
                lease.revoked = true;
                return true;
            }
        }
        false
    }

    pub fn purge_expired_leases(&mut self, now_ms: u64) -> usize {
        let before = self.leases.len();
        self.leases.retain(|_, l| l.is_valid_at(now_ms));
        before - self.leases.len()
    }

    pub fn active_leases_for(&self, package_family: &str, now_ms: u64) -> Vec<&BrokeredFileLease> {
        let key = Self::norm_pkg(package_family);
        self.leases
            .values()
            .filter(|l| l.package_family == key && l.is_valid_at(now_ms))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toast_queue_and_focus_assist_suppression() {
        let mut host = ShellInfraHost::new();
        host.add_priority_app("Microsoft.Windows.Mail");

        // Normal mode: toast appears in both active and history.
        let t1 = host.post_toast(
            ToastRequest::new("Contoso.Chat", "New message", "Hello!")
                .with_tag("msg-1")
                .with_group("dm")
                .with_expiration_ms(5_000),
            1_000,
        );
        assert!(!t1.suppressed);
        assert_eq!(host.active_toasts().len(), 1);
        assert_eq!(host.history().len(), 1);
        assert_eq!(host.unread_count(), 1);

        // PriorityOnly: non-priority app is suppressed into history, priority app passes.
        host.quick_settings_mut()
            .set_focus_assist(FocusAssistMode::PriorityOnly);
        let t2 = host.post_toast(
            ToastRequest::new("Contoso.Chat", "Suppressed", "Quiet"),
            1_500,
        );
        assert!(t2.suppressed);
        assert_eq!(host.active_toasts().len(), 1);
        assert_eq!(host.history().len(), 2);

        let t3 = host.post_toast(
            ToastRequest::new("Microsoft.Windows.Mail", "VIP", "Important"),
            1_600,
        );
        assert!(!t3.suppressed);
        assert_eq!(host.active_toasts().len(), 2);

        // AlarmsOnly: only Alarm priority passes.
        host.quick_settings_mut()
            .set_focus_assist(FocusAssistMode::AlarmsOnly);
        let t4 = host.post_toast(
            ToastRequest::new("Microsoft.Windows.Mail", "Muted in alarms", "Nope"),
            1_700,
        );
        assert!(t4.suppressed);

        let t5 = host.post_toast(
            ToastRequest::new("Microsoft.WindowsAlarms", "Wake up", "07:00")
                .with_priority(ToastPriority::Alarm),
            1_800,
        );
        assert!(!t5.suppressed);
        assert_eq!(host.active_toasts().len(), 3);

        // Expiration tick expires t1 at 5_000 ms.
        let expired = host.tick(5_000);
        assert_eq!(expired, vec![t1.id]);
        assert_eq!(host.active_toasts().len(), 2);
    }

    #[test]
    fn toast_tag_replacement_and_actions() {
        let mut host = ShellInfraHost::new();
        let first = host.post_toast(
            ToastRequest::new("App.Downloads", "Downloading", "10%")
                .with_tag("dl-1")
                .with_group("downloads"),
            100,
        );
        let second = host.post_toast(
            ToastRequest::new("App.Downloads", "Downloading", "100%")
                .with_tag("dl-1")
                .with_group("downloads")
                .with_action(ToastAction {
                    id: "open".to_string(),
                    label: "Open file".to_string(),
                    arguments: "file=report.pdf".to_string(),
                    activation_type: ToastActivationType::Foreground,
                }),
            200,
        );
        assert_ne!(first.id, second.id);
        assert_eq!(host.active_toasts().len(), 1);
        assert_eq!(host.active_toasts()[0].body, "100%");

        let act = host.activate_action(second.id, "open").expect("action");
        assert_eq!(act.label, "Open file");
        assert!(host.active_toasts().is_empty());
    }

    #[test]
    fn quick_settings_clamping_and_airplane_mode() {
        let mut qs = QuickSettings::default();
        qs.set_volume(150);
        assert_eq!(qs.volume, 100);
        qs.set_brightness(250);
        assert_eq!(qs.brightness, 100);
        qs.set_night_light(true, Some(120));
        assert!(qs.night_light_enabled);
        assert_eq!(qs.night_light_strength, 100);

        qs.toggle_airplane_mode();
        assert!(qs.airplane_mode);
        assert!(!qs.wifi_enabled);
        assert!(!qs.bluetooth_enabled);
    }

    #[test]
    fn runtime_broker_capabilities_and_file_leases() {
        let mut broker = RuntimeBroker::new();
        let pkg = "Microsoft.WindowsNotepad_8wekyb3d8bbwe";
        broker.register_package(
            pkg,
            [
                UwpCapability::InternetClient,
                UwpCapability::DocumentsLibrary,
                UwpCapability::BroadFileSystemAccess,
            ],
        );

        assert!(broker.check_capability_name(pkg, "internetClient"));
        assert!(broker.check_capability_name(pkg, "documentsLibrary"));
        assert!(broker.check_capability_name(pkg, "broadFileSystemAccess"));
        assert!(!broker.check_capability_name(pkg, "microphone"));

        // Privacy deny overrides manifest grant.
        broker.deny_capability(pkg, UwpCapability::DocumentsLibrary);
        assert!(!broker.check_capability(pkg, &UwpCapability::DocumentsLibrary));
        broker.clear_deny(pkg, &UwpCapability::DocumentsLibrary);
        assert!(broker.check_capability(pkg, &UwpCapability::DocumentsLibrary));

        // Brokered file-picker lease validation.
        let h_ro = broker.lease_picked_file(
            pkg,
            r"C:\Users\vida\Documents\notes.txt",
            FileLeaseAccess::ReadOnly,
            1_000,
            Some(5_000),
        );
        assert!(broker.validate_lease(h_ro, pkg, false, 2_000).is_some());
        assert!(broker.validate_lease(h_ro, pkg, true, 2_000).is_none());
        assert!(broker
            .validate_lease(h_ro, "Other.App_1234", false, 2_000)
            .is_none());
        // Expired at 6_000.
        assert!(broker.validate_lease(h_ro, pkg, false, 6_000).is_none());
        assert_eq!(broker.purge_expired_leases(6_000), 1);

        let h_rw = broker.lease_picked_file(
            pkg,
            r"C:\Users\vida\Pictures\shot.png",
            FileLeaseAccess::ReadWrite,
            6_000,
            None,
        );
        assert!(broker.validate_lease(h_rw, pkg, true, 99_999).is_some());
        assert!(broker.revoke_lease(h_rw));
        assert!(broker.validate_lease(h_rw, pkg, false, 99_999).is_none());
    }
}
