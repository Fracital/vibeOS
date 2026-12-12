//! Windows 11 `profsvc` + `userenv.dll`, `NlaSvc` / `netprofm`
//! (`NetworkListManager`), `WpnService` (Windows Push Notifications), and
//! `BFE` (Base Filtering Engine / Windows Filtering Platform firewall).

use std::collections::{BTreeMap, HashMap};
use std::fmt;

// ============================================================================
// profsvc + userenv.dll (User Profile Service)
// ============================================================================

/// Opaque handle returned by `LoadUserProfile`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ProfileHandle(pub u64);

/// Loaded user profile record managed by `profsvc`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserProfileRecord {
    pub handle: ProfileHandle,
    pub sid: String,
    pub username: String,
    pub domain: String,
    pub profile_dir: String,
    pub ntuser_hive_path: String,
    pub registry_root: String,
    pub ref_count: u32,
    pub loaded: bool,
    pub env_vars: BTreeMap<String, String>,
}

/// Errors returned by `profsvc` / `userenv.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProfileError {
    ServiceStopped,
    InvalidHandle(ProfileHandle),
    InvalidParameter(String),
    ProfileNotLoaded(ProfileHandle),
}

impl fmt::Display for ProfileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ServiceStopped => write!(f, "profsvc is not running"),
            Self::InvalidHandle(h) => write!(f, "invalid profile handle: {}", h.0),
            Self::InvalidParameter(msg) => write!(f, "invalid profile parameter: {msg}"),
            Self::ProfileNotLoaded(h) => write!(f, "profile handle is not loaded: {}", h.0),
        }
    }
}

impl std::error::Error for ProfileError {}

/// User Profile Service (`profsvc`) and `userenv.dll` API surface.
#[derive(Debug, Clone)]
pub struct UserProfileService {
    running: bool,
    profiles_dir: String,
    next_handle: u64,
    system_env: BTreeMap<String, String>,
    profiles: BTreeMap<ProfileHandle, UserProfileRecord>,
    by_sid: HashMap<String, ProfileHandle>,
}

impl Default for UserProfileService {
    fn default() -> Self {
        Self::new()
    }
}

impl UserProfileService {
    pub fn new() -> Self {
        let mut system_env = BTreeMap::new();
        system_env.insert("ComSpec".to_string(), r"C:\Windows\system32\cmd.exe".to_string());
        system_env.insert("OS".to_string(), "Windows_NT".to_string());
        system_env.insert(
            "Path".to_string(),
            r"C:\Windows\system32;C:\Windows;C:\Windows\System32\Wbem".to_string(),
        );
        system_env.insert("PATHEXT".to_string(), ".COM;.EXE;.BAT;.CMD;.PS1".to_string());
        system_env.insert("ProgramData".to_string(), r"C:\ProgramData".to_string());
        system_env.insert("ProgramFiles".to_string(), r"C:\Program Files".to_string());
        system_env.insert("PUBLIC".to_string(), r"C:\Users\Public".to_string());
        system_env.insert("SystemDrive".to_string(), "C:".to_string());
        system_env.insert("SystemRoot".to_string(), r"C:\Windows".to_string());
        system_env.insert("TEMP".to_string(), r"C:\Windows\TEMP".to_string());
        system_env.insert("TMP".to_string(), r"C:\Windows\TEMP".to_string());
        system_env.insert("windir".to_string(), r"C:\Windows".to_string());

        Self {
            running: false,
            profiles_dir: r"C:\Users".to_string(),
            next_handle: 0x100,
            system_env,
            profiles: BTreeMap::new(),
            by_sid: HashMap::new(),
        }
    }

    pub fn start(&mut self) {
        self.running = true;
    }

    pub fn stop(&mut self) {
        self.running = false;
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    /// `userenv.dll!LoadUserProfileW`: loads (or increments refcount on) a user profile.
    pub fn load_user_profile(
        &mut self,
        sid: &str,
        username: &str,
        domain: &str,
    ) -> Result<ProfileHandle, ProfileError> {
        if !self.running {
            return Err(ProfileError::ServiceStopped);
        }
        if sid.trim().is_empty() || username.trim().is_empty() {
            return Err(ProfileError::InvalidParameter(
                "sid and username must be non-empty".to_string(),
            ));
        }

        if let Some(&existing_handle) = self.by_sid.get(sid) {
            if let Some(rec) = self.profiles.get_mut(&existing_handle) {
                rec.ref_count += 1;
                rec.loaded = true;
                return Ok(existing_handle);
            }
        }

        let handle = ProfileHandle(self.next_handle);
        self.next_handle += 1;

        let profile_dir = format!(r"{}\{username}", self.profiles_dir);
        let ntuser_hive_path = format!(r"{profile_dir}\NTUSER.DAT");
        let registry_root = format!(r"HKEY_USERS\{sid}");

        let mut env_vars = BTreeMap::new();
        env_vars.insert("APPDATA".to_string(), format!(r"{profile_dir}\AppData\Roaming"));
        env_vars.insert("HOMEDRIVE".to_string(), "C:".to_string());
        env_vars.insert("HOMEPATH".to_string(), format!(r"\Users\{username}"));
        env_vars.insert(
            "LOCALAPPDATA".to_string(),
            format!(r"{profile_dir}\AppData\Local"),
        );
        env_vars.insert(
            "TEMP".to_string(),
            format!(r"{profile_dir}\AppData\Local\Temp"),
        );
        env_vars.insert(
            "TMP".to_string(),
            format!(r"{profile_dir}\AppData\Local\Temp"),
        );
        env_vars.insert("USERDOMAIN".to_string(), domain.to_string());
        env_vars.insert("USERNAME".to_string(), username.to_string());
        env_vars.insert("USERPROFILE".to_string(), profile_dir.clone());

        let record = UserProfileRecord {
            handle,
            sid: sid.to_string(),
            username: username.to_string(),
            domain: domain.to_string(),
            profile_dir,
            ntuser_hive_path,
            registry_root,
            ref_count: 1,
            loaded: true,
            env_vars,
        };
        self.profiles.insert(handle, record);
        self.by_sid.insert(sid.to_string(), handle);
        Ok(handle)
    }

    /// `userenv.dll!UnloadUserProfile`: decrements refcount and unloads when it reaches 0.
    pub fn unload_user_profile(&mut self, handle: ProfileHandle) -> Result<(), ProfileError> {
        if !self.running {
            return Err(ProfileError::ServiceStopped);
        }
        let rec = self
            .profiles
            .get_mut(&handle)
            .ok_or(ProfileError::InvalidHandle(handle))?;
        if !rec.loaded {
            return Err(ProfileError::ProfileNotLoaded(handle));
        }
        if rec.ref_count > 1 {
            rec.ref_count -= 1;
        } else {
            rec.ref_count = 0;
            rec.loaded = false;
        }
        Ok(())
    }

    /// `userenv.dll!CreateEnvironmentBlock`: merges system and optional user environment variables.
    pub fn create_environment_block(
        &self,
        handle: Option<ProfileHandle>,
        inherit_system: bool,
    ) -> Result<BTreeMap<String, String>, ProfileError> {
        if !self.running {
            return Err(ProfileError::ServiceStopped);
        }
        let mut block = if inherit_system {
            self.system_env.clone()
        } else {
            BTreeMap::new()
        };

        if let Some(h) = handle {
            let rec = self
                .profiles
                .get(&h)
                .ok_or(ProfileError::InvalidHandle(h))?;
            if !rec.loaded {
                return Err(ProfileError::ProfileNotLoaded(h));
            }
            for (k, v) in &rec.env_vars {
                block.insert(k.clone(), v.clone());
            }
        }
        Ok(block)
    }

    /// Encodes the environment block as a Win32 double-NUL-terminated UTF-16 sequence.
    pub fn create_environment_block_utf16(
        &self,
        handle: Option<ProfileHandle>,
        inherit_system: bool,
    ) -> Result<Vec<u16>, ProfileError> {
        let block = self.create_environment_block(handle, inherit_system)?;
        let mut out = Vec::new();
        for (k, v) in block {
            for unit in format!("{k}={v}").encode_utf16() {
                out.push(unit);
            }
            out.push(0);
        }
        out.push(0);
        Ok(out)
    }

    /// `userenv.dll!ExpandEnvironmentStringsForUserW`: expands `%VAR%` references case-insensitively.
    pub fn expand_environment_strings_for_user(
        &self,
        handle: Option<ProfileHandle>,
        input: &str,
    ) -> Result<String, ProfileError> {
        let env = self.create_environment_block(handle, true)?;
        let mut lookup = HashMap::with_capacity(env.len());
        for (k, v) in &env {
            lookup.insert(k.to_ascii_uppercase(), v.as_str());
        }

        let mut out = String::with_capacity(input.len());
        let bytes = input.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if let Some(rel_end) = input[i + 1..].find('%') {
                    let end = i + 1 + rel_end;
                    let var_name = &input[i + 1..end];
                    if !var_name.is_empty() {
                        if let Some(val) = lookup.get(&var_name.to_ascii_uppercase()) {
                            out.push_str(val);
                            i = end + 1;
                            continue;
                        }
                    }
                    // Unmatched variable or empty "%%": keep literal text.
                    out.push_str(&input[i..=end]);
                    i = end + 1;
                    continue;
                }
            }
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        Ok(out)
    }

    /// `userenv.dll!GetUserProfileDirectoryW`: returns the user's profile directory path.
    pub fn get_user_profile_directory(&self, handle: ProfileHandle) -> Result<&str, ProfileError> {
        if !self.running {
            return Err(ProfileError::ServiceStopped);
        }
        let rec = self
            .profiles
            .get(&handle)
            .ok_or(ProfileError::InvalidHandle(handle))?;
        if !rec.loaded {
            return Err(ProfileError::ProfileNotLoaded(handle));
        }
        Ok(&rec.profile_dir)
    }

    /// `userenv.dll!GetProfilesDirectoryW`: returns the root profiles directory (default `C:\Users`).
    pub fn get_profiles_directory(&self) -> &str {
        &self.profiles_dir
    }

    pub fn get_profile(&self, handle: ProfileHandle) -> Option<&UserProfileRecord> {
        self.profiles.get(&handle)
    }
}

// ============================================================================
// NlaSvc / netprofm (Network List Manager)
// ============================================================================

/// Win32 `NLM_CONNECTIVITY` bitmask flags from `netlistmgr.h`.
pub const NLM_CONNECTIVITY_DISCONNECTED: u32 = 0x0000;
pub const NLM_CONNECTIVITY_IPV4_NOTRAFFIC: u32 = 0x0001;
pub const NLM_CONNECTIVITY_IPV6_NOTRAFFIC: u32 = 0x0002;
pub const NLM_CONNECTIVITY_IPV4_SUBNET: u32 = 0x0010;
pub const NLM_CONNECTIVITY_IPV4_LOCALNETWORK: u32 = 0x0020;
pub const NLM_CONNECTIVITY_IPV4_INTERNET: u32 = 0x0040;
pub const NLM_CONNECTIVITY_IPV6_SUBNET: u32 = 0x0100;
pub const NLM_CONNECTIVITY_IPV6_LOCALNETWORK: u32 = 0x0200;
pub const NLM_CONNECTIVITY_IPV6_INTERNET: u32 = 0x0400;

/// Network trust category (`NLM_NETWORK_CATEGORY`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetworkCategory {
    Public,
    Private,
    DomainAuthenticated,
}

/// Network profile tracked by `NlaSvc` / `netprofm`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkProfile {
    pub network_id: String,
    pub name: String,
    pub description: String,
    pub category: NetworkCategory,
    pub connectivity: u32,
    pub adapter_guid: String,
}

impl NetworkProfile {
    pub fn is_connected(&self) -> bool {
        self.connectivity != NLM_CONNECTIVITY_DISCONNECTED
    }

    pub fn is_connected_to_internet(&self) -> bool {
        (self.connectivity
            & (NLM_CONNECTIVITY_IPV4_INTERNET | NLM_CONNECTIVITY_IPV6_INTERNET))
            != 0
    }
}

/// `NlaSvc` + `netprofm` (`INetworkListManager`): instant online state with zero boot stall.
#[derive(Debug, Clone)]
pub struct NetworkListManager {
    running: bool,
    networks: BTreeMap<String, NetworkProfile>,
}

impl Default for NetworkListManager {
    fn default() -> Self {
        Self::new_online()
    }
}

impl NetworkListManager {
    /// Creates a `NetworkListManager` pre-seeded with an immediately online vibeOS virtual Ethernet profile.
    pub fn new_online() -> Self {
        let mut networks = BTreeMap::new();
        let default_id = "{V1BE0500-0000-4000-8000-000000000001}".to_string();
        networks.insert(
            default_id.clone(),
            NetworkProfile {
                network_id: default_id,
                name: "vibeOS Virtual Ethernet".to_string(),
                description: "vibeOS Wisp Relay Network".to_string(),
                category: NetworkCategory::Private,
                connectivity: NLM_CONNECTIVITY_IPV4_INTERNET
                    | NLM_CONNECTIVITY_IPV4_LOCALNETWORK
                    | NLM_CONNECTIVITY_IPV4_SUBNET,
                adapter_guid: "{A0A0A0A0-1111-2222-3333-444444444444}".to_string(),
            },
        );
        Self {
            running: false,
            networks,
        }
    }

    pub fn start(&mut self) {
        self.running = true;
    }

    pub fn stop(&mut self) {
        self.running = false;
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    /// `INetworkListManager::GetConnectivity`: bitwise OR of all active network connectivity flags.
    pub fn get_connectivity(&self) -> u32 {
        if !self.running {
            return NLM_CONNECTIVITY_DISCONNECTED;
        }
        self.networks
            .values()
            .fold(NLM_CONNECTIVITY_DISCONNECTED, |acc, n| acc | n.connectivity)
    }

    /// `INetworkListManager::IsConnectedToInternet`.
    pub fn is_connected_to_internet(&self) -> bool {
        (self.get_connectivity()
            & (NLM_CONNECTIVITY_IPV4_INTERNET | NLM_CONNECTIVITY_IPV6_INTERNET))
            != 0
    }

    /// `INetworkListManager::IsConnected`.
    pub fn is_connected(&self) -> bool {
        self.get_connectivity() != NLM_CONNECTIVITY_DISCONNECTED
    }

    pub fn add_network(&mut self, profile: NetworkProfile) {
        self.networks.insert(profile.network_id.clone(), profile);
    }

    pub fn set_connectivity(&mut self, network_id: &str, flags: u32) -> bool {
        if let Some(net) = self.networks.get_mut(network_id) {
            net.connectivity = flags;
            true
        } else {
            false
        }
    }

    pub fn set_category(&mut self, network_id: &str, category: NetworkCategory) -> bool {
        if let Some(net) = self.networks.get_mut(network_id) {
            net.category = category;
            true
        } else {
            false
        }
    }

    pub fn get_networks(&self) -> Vec<&NetworkProfile> {
        self.networks.values().collect()
    }
}

// ============================================================================
// WpnService (Windows Push Notification System Service)
// ============================================================================

/// Push notification channel allocated for an AppUserModelId.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WpnChannel {
    pub channel_id: u64,
    pub aumid: String,
    pub uri: String,
    pub expiry_tick: u64,
    pub active: bool,
}

/// Toast notification delivered through `WpnService`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WpnToastNotification {
    pub notification_id: u64,
    pub aumid: String,
    pub tag: String,
    pub group: String,
    pub title: String,
    pub body: String,
    pub payload_xml: String,
    pub delivered_tick: u64,
    pub dismissed: bool,
}

/// Windows Push Notification System Service (`WpnService`).
#[derive(Debug, Clone)]
pub struct WpnService {
    running: bool,
    tick: u64,
    next_channel_id: u64,
    next_notification_id: u64,
    channels: BTreeMap<u64, WpnChannel>,
    toasts: BTreeMap<u64, WpnToastNotification>,
}

impl Default for WpnService {
    fn default() -> Self {
        Self::new()
    }
}

impl WpnService {
    pub fn new() -> Self {
        Self {
            running: false,
            tick: 1,
            next_channel_id: 1,
            next_notification_id: 1,
            channels: BTreeMap::new(),
            toasts: BTreeMap::new(),
        }
    }

    pub fn start(&mut self) {
        self.running = true;
    }

    pub fn stop(&mut self) {
        self.running = false;
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    /// Creates a push notification channel URI for an application AUMID.
    pub fn create_channel(&mut self, aumid: &str) -> Option<WpnChannel> {
        if !self.running {
            return None;
        }
        let id = self.next_channel_id;
        self.next_channel_id += 1;
        let now = self.tick;
        self.tick += 1;
        let ch = WpnChannel {
            channel_id: id,
            aumid: aumid.to_string(),
            uri: format!("https://vibeos.notify.local/wpn/ch/{id:08x}"),
            expiry_tick: now + 86_400,
            active: true,
        };
        self.channels.insert(id, ch.clone());
        Some(ch)
    }

    pub fn revoke_channel(&mut self, channel_id: u64) -> bool {
        if let Some(ch) = self.channels.get_mut(&channel_id) {
            ch.active = false;
            true
        } else {
            false
        }
    }

    /// Delivers a toast notification (replacing any existing toast with matching AUMID, tag, and group).
    pub fn deliver_toast(
        &mut self,
        aumid: &str,
        tag: &str,
        group: &str,
        title: &str,
        body: &str,
    ) -> Option<u64> {
        if !self.running {
            return None;
        }
        if !tag.is_empty() {
            for toast in self.toasts.values_mut() {
                if !toast.dismissed
                    && toast.aumid.eq_ignore_ascii_case(aumid)
                    && toast.tag == tag
                    && toast.group == group
                {
                    toast.dismissed = true;
                }
            }
        }

        let id = self.next_notification_id;
        self.next_notification_id += 1;
        let now = self.tick;
        self.tick += 1;
        let payload_xml = format!(
            "<toast><visual><binding template=\"ToastGeneric\"><text>{title}</text><text>{body}</text></binding></visual></toast>"
        );
        self.toasts.insert(
            id,
            WpnToastNotification {
                notification_id: id,
                aumid: aumid.to_string(),
                tag: tag.to_string(),
                group: group.to_string(),
                title: title.to_string(),
                body: body.to_string(),
                payload_xml,
                delivered_tick: now,
                dismissed: false,
            },
        );
        Some(id)
    }

    /// Returns all active (non-dismissed) toasts, optionally filtered by AUMID.
    pub fn get_active_toasts(&self, aumid: Option<&str>) -> Vec<&WpnToastNotification> {
        self.toasts
            .values()
            .filter(|t| {
                !t.dismissed
                    && match aumid {
                        Some(a) => t.aumid.eq_ignore_ascii_case(a),
                        None => true,
                    }
            })
            .collect()
    }

    pub fn dismiss_toast(&mut self, notification_id: u64) -> bool {
        if let Some(t) = self.toasts.get_mut(&notification_id) {
            t.dismissed = true;
            true
        } else {
            false
        }
    }

    pub fn clear_group(&mut self, aumid: &str, group: &str) -> usize {
        let mut count = 0;
        for t in self.toasts.values_mut() {
            if !t.dismissed && t.aumid.eq_ignore_ascii_case(aumid) && t.group == group {
                t.dismissed = true;
                count += 1;
            }
        }
        count
    }

    pub fn channel_count(&self) -> usize {
        self.channels.values().filter(|c| c.active).count()
    }
}

// ============================================================================
// BFE (Base Filtering Engine / Windows Filtering Platform Firewall)
// ============================================================================

/// Traffic direction for a WFP filter rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WfpDirection {
    Inbound,
    Outbound,
    Both,
}

/// Transport protocol matched by a WFP filter rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WfpProtocol {
    Any,
    Tcp,
    Udp,
    Icmp,
}

/// Decision produced by evaluating a packet against WFP rules.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WfpAction {
    Allow,
    Block,
}

/// IPv4 CIDR prefix for WFP address matching.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ipv4Cidr {
    pub network: [u8; 4],
    pub prefix_len: u8,
}

impl Ipv4Cidr {
    pub const fn new(network: [u8; 4], prefix_len: u8) -> Self {
        Self {
            network,
            prefix_len,
        }
    }

    pub fn matches(&self, ip: [u8; 4]) -> bool {
        if self.prefix_len == 0 {
            return true;
        }
        let mask = if self.prefix_len >= 32 {
            u32::MAX
        } else {
            !0u32 << (32 - self.prefix_len)
        };
        let net = u32::from_be_bytes(self.network) & mask;
        let addr = u32::from_be_bytes(ip) & mask;
        net == addr
    }
}

/// One Windows Filtering Platform (WFP) firewall rule.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WfpRule {
    pub rule_id: u64,
    pub name: String,
    pub direction: WfpDirection,
    pub protocol: WfpProtocol,
    pub remote_cidr: Option<Ipv4Cidr>,
    pub remote_port_range: Option<(u16, u16)>,
    pub app_path: Option<String>,
    pub action: WfpAction,
    pub weight: u32,
    pub enabled: bool,
}

/// Packet metadata evaluated against `BfeFirewall`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WfpPacketMeta {
    pub direction: WfpDirection,
    pub protocol: WfpProtocol,
    pub local_ip: [u8; 4],
    pub remote_ip: [u8; 4],
    pub local_port: u16,
    pub remote_port: u16,
    pub app_path: Option<String>,
}

/// Base Filtering Engine (`BFE`) managing the WFP rule table.
#[derive(Debug, Clone)]
pub struct BfeFirewall {
    running: bool,
    next_rule_id: u64,
    default_inbound: WfpAction,
    default_outbound: WfpAction,
    rules: BTreeMap<u64, WfpRule>,
}

impl Default for BfeFirewall {
    fn default() -> Self {
        Self::with_vibeos_defaults()
    }
}

impl BfeFirewall {
    /// Creates a `BfeFirewall` pre-seeded with default allow rules for loopback,
    /// private LAN, and vibeOS wisp relay traffic.
    pub fn with_vibeos_defaults() -> Self {
        let mut fw = Self {
            running: false,
            next_rule_id: 1,
            default_inbound: WfpAction::Block,
            default_outbound: WfpAction::Allow,
            rules: BTreeMap::new(),
        };

        // Highest-priority allow for loopback traffic (127.0.0.0/8).
        fw.add_rule_internal(
            "Allow Loopback",
            WfpDirection::Both,
            WfpProtocol::Any,
            Some(Ipv4Cidr::new([127, 0, 0, 0], 8)),
            None,
            None,
            WfpAction::Allow,
            1000,
        );
        // Allow private LAN / vibeOS virtual subnet (10.0.0.0/8 and 192.168.0.0/16).
        fw.add_rule_internal(
            "Allow vibeOS Virtual Subnet 10/8",
            WfpDirection::Both,
            WfpProtocol::Any,
            Some(Ipv4Cidr::new([10, 0, 0, 0], 8)),
            None,
            None,
            WfpAction::Allow,
            900,
        );
        fw.add_rule_internal(
            "Allow Private LAN 192.168/16",
            WfpDirection::Both,
            WfpProtocol::Any,
            Some(Ipv4Cidr::new([192, 168, 0, 0], 16)),
            None,
            None,
            WfpAction::Allow,
            850,
        );
        // Allow outbound DNS (UDP/TCP 53) and HTTPS/Wisp relay (TCP 443).
        fw.add_rule_internal(
            "Allow Outbound Wisp Relay HTTPS",
            WfpDirection::Outbound,
            WfpProtocol::Tcp,
            None,
            Some((443, 443)),
            None,
            WfpAction::Allow,
            800,
        );
        fw.add_rule_internal(
            "Allow Outbound DNS",
            WfpDirection::Outbound,
            WfpProtocol::Udp,
            None,
            Some((53, 53)),
            None,
            WfpAction::Allow,
            800,
        );
        fw
    }

    pub fn start(&mut self) {
        self.running = true;
    }

    pub fn stop(&mut self) {
        self.running = false;
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    #[allow(clippy::too_many_arguments)]
    fn add_rule_internal(
        &mut self,
        name: &str,
        direction: WfpDirection,
        protocol: WfpProtocol,
        remote_cidr: Option<Ipv4Cidr>,
        remote_port_range: Option<(u16, u16)>,
        app_path: Option<String>,
        action: WfpAction,
        weight: u32,
    ) -> u64 {
        let rule_id = self.next_rule_id;
        self.next_rule_id += 1;
        self.rules.insert(
            rule_id,
            WfpRule {
                rule_id,
                name: name.to_string(),
                direction,
                protocol,
                remote_cidr,
                remote_port_range,
                app_path,
                action,
                weight,
                enabled: true,
            },
        );
        rule_id
    }

    /// Adds a custom WFP filter rule and returns its assigned `rule_id`.
    pub fn add_rule(&mut self, mut rule: WfpRule) -> u64 {
        let rule_id = self.next_rule_id;
        self.next_rule_id += 1;
        rule.rule_id = rule_id;
        self.rules.insert(rule_id, rule);
        rule_id
    }

    pub fn remove_rule(&mut self, rule_id: u64) -> bool {
        self.rules.remove(&rule_id).is_some()
    }

    pub fn set_rule_enabled(&mut self, rule_id: u64, enabled: bool) -> bool {
        if let Some(r) = self.rules.get_mut(&rule_id) {
            r.enabled = enabled;
            true
        } else {
            false
        }
    }

    /// Evaluates a packet against all enabled rules, selecting the highest-weight match.
    ///
    /// Returns `(action, matched_rule_id)`. If no rule matches, falls back to the
    /// direction's default policy (`Allow` outbound, `Block` inbound).
    pub fn evaluate(&self, packet: &WfpPacketMeta) -> (WfpAction, Option<u64>) {
        let mut best: Option<&WfpRule> = None;

        for rule in self.rules.values() {
            if !rule.enabled {
                continue;
            }
            if rule.direction != WfpDirection::Both && rule.direction != packet.direction {
                continue;
            }
            if rule.protocol != WfpProtocol::Any && rule.protocol != packet.protocol {
                continue;
            }
            if let Some(cidr) = rule.remote_cidr {
                if !cidr.matches(packet.remote_ip) {
                    continue;
                }
            }
            if let Some((lo, hi)) = rule.remote_port_range {
                if packet.remote_port < lo || packet.remote_port > hi {
                    continue;
                }
            }
            if let Some(ref rule_app) = rule.app_path {
                match &packet.app_path {
                    Some(pkt_app) if pkt_app.eq_ignore_ascii_case(rule_app) => {}
                    _ => continue,
                }
            }

            let replace = match best {
                None => true,
                Some(prev) => {
                    rule.weight > prev.weight
                        || (rule.weight == prev.weight && rule.rule_id < prev.rule_id)
                }
            };
            if replace {
                best = Some(rule);
            }
        }

        if let Some(rule) = best {
            (rule.action, Some(rule.rule_id))
        } else {
            let fallback = match packet.direction {
                WfpDirection::Inbound => self.default_inbound,
                WfpDirection::Outbound | WfpDirection::Both => self.default_outbound,
            };
            (fallback, None)
        }
    }

    pub fn list_rules(&self) -> Vec<&WfpRule> {
        self.rules.values().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profsvc_load_env_expand_and_unload() {
        let mut prof = UserProfileService::new();
        prof.start();

        assert_eq!(prof.get_profiles_directory(), r"C:\Users");
        let h = prof
            .load_user_profile("S-1-5-21-1001", "vida", "VIBEOS")
            .unwrap();
        assert_eq!(
            prof.get_user_profile_directory(h).unwrap(),
            r"C:\Users\vida"
        );

        let expanded = prof
            .expand_environment_strings_for_user(
                Some(h),
                r"%USERPROFILE%\Documents;%LOCALAPPDATA%\Packages;%UNKNOWN%",
            )
            .unwrap();
        assert_eq!(
            expanded,
            r"C:\Users\vida\Documents;C:\Users\vida\AppData\Local\Packages;%UNKNOWN%"
        );

        let utf16 = prof.create_environment_block_utf16(Some(h), true).unwrap();
        assert!(utf16.len() >= 2);
        assert_eq!(utf16[utf16.len() - 1], 0);
        assert_eq!(utf16[utf16.len() - 2], 0);

        prof.unload_user_profile(h).unwrap();
        assert_eq!(
            prof.get_user_profile_directory(h),
            Err(ProfileError::ProfileNotLoaded(h))
        );
    }

    #[test]
    fn nlasvc_instant_online_and_wpn_toasts() {
        let mut nla = NetworkListManager::new_online();
        assert_eq!(nla.get_connectivity(), NLM_CONNECTIVITY_DISCONNECTED);

        nla.start();
        assert_ne!(nla.get_connectivity() & NLM_CONNECTIVITY_IPV4_INTERNET, 0);
        assert!(nla.is_connected());
        assert!(nla.is_connected_to_internet());

        let mut wpn = WpnService::new();
        wpn.start();
        let ch = wpn
            .create_channel("Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy!App")
            .unwrap();
        assert!(ch.uri.starts_with("https://"));

        let id1 = wpn
            .deliver_toast(
                "Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy!App",
                "t1",
                "system",
                "Network",
                "Connected to vibeOS Virtual Ethernet",
            )
            .unwrap();
        assert_eq!(wpn.get_active_toasts(None).len(), 1);
        assert!(wpn.dismiss_toast(id1));
        assert!(wpn.get_active_toasts(None).is_empty());
    }

    #[test]
    fn bfe_firewall_default_allow_and_custom_block() {
        let mut bfe = BfeFirewall::with_vibeos_defaults();
        bfe.start();

        let loopback = WfpPacketMeta {
            direction: WfpDirection::Inbound,
            protocol: WfpProtocol::Tcp,
            local_ip: [127, 0, 0, 1],
            remote_ip: [127, 0, 0, 1],
            local_port: 8080,
            remote_port: 54321,
            app_path: None,
        };
        assert_eq!(bfe.evaluate(&loopback).0, WfpAction::Allow);

        let wisp_out = WfpPacketMeta {
            direction: WfpDirection::Outbound,
            protocol: WfpProtocol::Tcp,
            local_ip: [10, 0, 2, 15],
            remote_ip: [1, 1, 1, 1],
            local_port: 50000,
            remote_port: 443,
            app_path: None,
        };
        assert_eq!(bfe.evaluate(&wisp_out).0, WfpAction::Allow);

        let unsolicited_in = WfpPacketMeta {
            direction: WfpDirection::Inbound,
            protocol: WfpProtocol::Tcp,
            local_ip: [10, 0, 2, 15],
            remote_ip: [203, 0, 113, 5],
            local_port: 445,
            remote_port: 40000,
            app_path: None,
        };
        assert_eq!(bfe.evaluate(&unsolicited_in).0, WfpAction::Block);

        // Higher-weight explicit block overrides outbound allow.
        let block_id = bfe.add_rule(WfpRule {
            rule_id: 0,
            name: "Block Example Port 6667".to_string(),
            direction: WfpDirection::Outbound,
            protocol: WfpProtocol::Tcp,
            remote_cidr: None,
            remote_port_range: Some((6667, 6667)),
            app_path: None,
            action: WfpAction::Block,
            weight: 2000,
            enabled: true,
        });
        let irc = WfpPacketMeta {
            direction: WfpDirection::Outbound,
            protocol: WfpProtocol::Tcp,
            local_ip: [10, 0, 2, 15],
            remote_ip: [198, 51, 100, 10],
            local_port: 50001,
            remote_port: 6667,
            app_path: None,
        };
        assert_eq!(bfe.evaluate(&irc), (WfpAction::Block, Some(block_id)));
    }
}
