#![forbid(unsafe_code)]

use std::collections::BTreeMap;

pub mod crypto_cert;
pub mod disk_boot;
pub mod files_security;
pub mod powershell;
pub mod system_admin;

pub use crypto_cert::{
    base64_decode, base64_encode, md5_bytes, md5_hex, run_certutil, sha1_bytes, sha1_hex,
    sha256_bytes, sha256_hex,
};
pub use disk_boot::{run_bcdedit, run_chkdsk, run_diskpart, run_format};
pub use files_security::{run_attrib, run_icacls, run_robocopy, run_takeown, wildcard_match};
pub use powershell::{PsValue, run_powershell};
pub use system_admin::{
    run_dism, run_gpresult, run_gpupdate, run_netsh, run_schtasks, run_sfc, run_wmic,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl CliOutput {
    pub fn ok(stdout: String) -> Self {
        Self {
            exit_code: 0,
            stdout,
            stderr: String::new(),
        }
    }

    pub fn err(exit_code: i32, stderr: String) -> Self {
        Self {
            exit_code,
            stdout: String::new(),
            stderr,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileAttrs {
    pub read_only: bool,
    pub hidden: bool,
    pub system: bool,
    pub archive: bool,
}

impl Default for FileAttrs {
    fn default() -> Self {
        Self {
            read_only: false,
            hidden: false,
            system: false,
            archive: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AclEntry {
    pub sid: String,
    pub perm: String,
    pub allow: bool,
    pub inherited: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AclState {
    pub inheritance_enabled: bool,
    pub entries: Vec<AclEntry>,
}

impl Default for AclState {
    fn default() -> Self {
        Self {
            inheritance_enabled: true,
            entries: vec![
                AclEntry {
                    sid: "NT AUTHORITY\\SYSTEM".to_string(),
                    perm: "F".to_string(),
                    allow: true,
                    inherited: true,
                },
                AclEntry {
                    sid: "BUILTIN\\Administrators".to_string(),
                    perm: "F".to_string(),
                    allow: true,
                    inherited: true,
                },
                AclEntry {
                    sid: "BUILTIN\\Users".to_string(),
                    perm: "RX".to_string(),
                    allow: true,
                    inherited: true,
                },
            ],
        }
    }
}

#[derive(Debug, Clone)]
enum VfsKind {
    Dir,
    File(Vec<u8>),
}

#[derive(Debug, Clone)]
struct VfsNode {
    display_path: String,
    kind: VfsKind,
    attrs: FileAttrs,
    acl: AclState,
    owner: String,
}

#[derive(Debug, Clone, Default)]
pub struct Vfs {
    nodes: BTreeMap<String, VfsNode>,
}

impl Vfs {
    pub fn normalize_path(path: &str) -> String {
        let mut s = path.trim().trim_matches('"').replace('/', "\\");
        while s.contains("\\\\") {
            s = s.replace("\\\\", "\\");
        }
        if s.len() > 3 && s.ends_with('\\') {
            s.pop();
        }
        if s.len() == 2 && s.ends_with(':') {
            s.push('\\');
        }
        s
    }

    fn key(path: &str) -> String {
        Self::normalize_path(path).to_ascii_lowercase()
    }

    pub fn join_path(base: &str, rel: &str) -> String {
        let b = Self::normalize_path(base);
        let r = rel.trim_start_matches(['\\', '/']);
        if b.ends_with('\\') {
            Self::normalize_path(&format!("{}{}", b, r))
        } else {
            Self::normalize_path(&format!("{}\\{}", b, r))
        }
    }

    pub fn ensure_dir(&mut self, path: &str) {
        let norm = Self::normalize_path(path);
        // Ensure parent chain exists
        let parts: Vec<&str> = norm.split('\\').filter(|p| !p.is_empty()).collect();
        if parts.is_empty() {
            return;
        }
        let mut acc = String::new();
        for (idx, part) in parts.iter().enumerate() {
            if idx == 0 {
                acc.push_str(part);
                if acc.ends_with(':') {
                    acc.push('\\');
                }
            } else {
                if !acc.ends_with('\\') {
                    acc.push('\\');
                }
                acc.push_str(part);
            }
            let k = Self::key(&acc);
            self.nodes.entry(k).or_insert_with(|| VfsNode {
                display_path: acc.clone(),
                kind: VfsKind::Dir,
                attrs: FileAttrs {
                    archive: false,
                    ..FileAttrs::default()
                },
                acl: AclState::default(),
                owner: "NT AUTHORITY\\SYSTEM".to_string(),
            });
        }
    }

    pub fn write_file(&mut self, path: &str, data: &[u8]) {
        let norm = Self::normalize_path(path);
        if let Some((parent, _)) = norm.rsplit_once('\\') {
            if !parent.is_empty() {
                self.ensure_dir(parent);
            }
        }
        let k = Self::key(&norm);
        if let Some(existing) = self.nodes.get_mut(&k) {
            existing.kind = VfsKind::File(data.to_vec());
            existing.display_path = norm;
        } else {
            self.nodes.insert(
                k,
                VfsNode {
                    display_path: norm,
                    kind: VfsKind::File(data.to_vec()),
                    attrs: FileAttrs::default(),
                    acl: AclState::default(),
                    owner: "BUILTIN\\Administrators".to_string(),
                },
            );
        }
    }

    pub fn read_file(&self, path: &str) -> Option<&[u8]> {
        match &self.nodes.get(&Self::key(path))?.kind {
            VfsKind::File(b) => Some(b.as_slice()),
            VfsKind::Dir => None,
        }
    }

    pub fn exists(&self, path: &str) -> bool {
        self.nodes.contains_key(&Self::key(path))
    }

    pub fn is_dir(&self, path: &str) -> bool {
        matches!(
            self.nodes.get(&Self::key(path)).map(|n| &n.kind),
            Some(VfsKind::Dir)
        )
    }

    pub fn remove_path(&mut self, path: &str) -> bool {
        self.nodes.remove(&Self::key(path)).is_some()
    }

    pub fn file_count(&self) -> usize {
        self.nodes
            .values()
            .filter(|n| matches!(n.kind, VfsKind::File(_)))
            .count()
    }

    pub fn get_attrs(&self, path: &str) -> Option<&FileAttrs> {
        self.nodes.get(&Self::key(path)).map(|n| &n.attrs)
    }

    pub fn get_attrs_mut(&mut self, path: &str) -> Option<&mut FileAttrs> {
        self.nodes.get_mut(&Self::key(path)).map(|n| &mut n.attrs)
    }

    pub fn get_acl(&self, path: &str) -> Option<&AclState> {
        self.nodes.get(&Self::key(path)).map(|n| &n.acl)
    }

    pub fn get_acl_mut(&mut self, path: &str) -> Option<&mut AclState> {
        self.nodes.get_mut(&Self::key(path)).map(|n| &mut n.acl)
    }

    pub fn get_owner(&self, path: &str) -> Option<&str> {
        self.nodes.get(&Self::key(path)).map(|n| n.owner.as_str())
    }

    pub fn set_owner(&mut self, path: &str, owner: &str) {
        if let Some(node) = self.nodes.get_mut(&Self::key(path)) {
            node.owner = owner.to_string();
        }
    }

    pub fn list_children(&self, dir: &str) -> Vec<(String, bool, usize)> {
        let dir_key = Self::key(dir);
        let prefix = if dir_key.ends_with('\\') {
            dir_key.clone()
        } else {
            format!("{}\\", dir_key)
        };
        let mut out = Vec::new();
        for (k, node) in &self.nodes {
            if let Some(rest) = k.strip_prefix(&prefix) {
                if !rest.is_empty() && !rest.contains('\\') {
                    let (is_dir, size) = match &node.kind {
                        VfsKind::Dir => (true, 0),
                        VfsKind::File(b) => (false, b.len()),
                    };
                    out.push((node.display_path.clone(), is_dir, size));
                }
            }
        }
        out
    }

    pub fn list_subtree(&self, root: &str) -> Vec<String> {
        let root_key = Self::key(root);
        let prefix = if root_key.ends_with('\\') {
            root_key.clone()
        } else {
            format!("{}\\", root_key)
        };
        let mut out = Vec::new();
        for (k, node) in &self.nodes {
            if k == &root_key || k.starts_with(&prefix) {
                out.push(node.display_path.clone());
            }
        }
        out
    }

    pub fn has_files_under(&self, dir: &str) -> bool {
        let dir_key = Self::key(dir);
        let prefix = if dir_key.ends_with('\\') {
            dir_key
        } else {
            format!("{}\\", dir_key)
        };
        self.nodes
            .iter()
            .any(|(k, n)| k.starts_with(&prefix) && matches!(n.kind, VfsKind::File(_)))
    }

    pub fn find_matching(
        &self,
        dir: &str,
        pattern: &str,
        recurse: bool,
        include_dirs: bool,
    ) -> Vec<String> {
        let dir_key = Self::key(dir);
        let prefix = if dir_key.ends_with('\\') {
            dir_key
        } else {
            format!("{}\\", dir_key)
        };
        let mut out = Vec::new();
        for (k, node) in &self.nodes {
            if let Some(rest) = k.strip_prefix(&prefix) {
                if rest.is_empty() {
                    continue;
                }
                if !recurse && rest.contains('\\') {
                    continue;
                }
                if matches!(node.kind, VfsKind::Dir) && !include_dirs {
                    continue;
                }
                let name = rest.rsplit('\\').next().unwrap_or(rest);
                if wildcard_match(pattern, name) {
                    out.push(node.display_path.clone());
                }
            }
        }
        out
    }
}

#[derive(Debug, Clone, Default)]
pub struct RegistryStore {
    keys: BTreeMap<String, BTreeMap<String, String>>,
}

impl RegistryStore {
    fn normalize_key(path: &str) -> String {
        path.trim()
            .trim_matches('"')
            .replace("HKLM:\\", "HKEY_LOCAL_MACHINE\\")
            .replace("HKCU:\\", "HKEY_CURRENT_USER\\")
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_ascii_uppercase()
    }

    pub fn set_value(&mut self, key_path: &str, name: &str, value: &str) {
        let k = Self::normalize_key(key_path);
        self.keys
            .entry(k)
            .or_default()
            .insert(name.to_string(), value.to_string());
    }

    pub fn get_key(&self, key_path: &str) -> Option<&BTreeMap<String, String>> {
        self.keys.get(&Self::normalize_key(key_path))
    }
}

#[derive(Debug, Clone)]
pub struct ProcessInfo {
    pub pid: u32,
    pub name: String,
    pub cpu_secs: f64,
    pub working_set_kb: u64,
    pub handles: u32,
    pub threads: u32,
}

#[derive(Debug, Clone)]
pub struct ServiceInfo {
    pub name: String,
    pub display_name: String,
    pub status: String,
    pub start_type: String,
}

#[derive(Debug, Clone)]
pub struct DiskInfo {
    pub number: u32,
    pub model: String,
    pub disk_id: String,
    pub bus_type: String,
    pub status: String,
    pub size_mb: u64,
    pub free_mb: u64,
    pub gpt: bool,
}

#[derive(Debug, Clone)]
pub struct PartitionInfo {
    pub disk: u32,
    pub number: u32,
    pub part_type: String,
    pub size_mb: u64,
    pub offset_mb: u64,
    pub active: bool,
}

#[derive(Debug, Clone)]
pub struct VolumeInfo {
    pub number: u32,
    pub disk: u32,
    pub letter: Option<char>,
    pub label: String,
    pub fs: String,
    pub vol_type: String,
    pub size_mb: u64,
    pub status: String,
    pub info: String,
    pub serial: String,
}

#[derive(Debug, Clone)]
pub struct DiskSubsystem {
    pub disks: Vec<DiskInfo>,
    pub partitions: Vec<PartitionInfo>,
    pub volumes: Vec<VolumeInfo>,
    pub selected_disk: Option<u32>,
    pub selected_partition: Option<u32>,
    pub selected_volume: Option<u32>,
    pub format_counter: u64,
}

#[derive(Debug, Clone)]
pub struct BcdEntry {
    pub identifier: String,
    pub title: String,
    pub values: BTreeMap<String, String>,
}

#[derive(Debug, Clone)]
pub struct BcdStore {
    pub entries: Vec<BcdEntry>,
    pub next_guid_seq: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskState {
    Ready,
    Running,
    Disabled,
}

impl TaskState {
    pub fn as_str(&self) -> &'static str {
        match self {
            TaskState::Ready => "Ready",
            TaskState::Running => "Running",
            TaskState::Disabled => "Disabled",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ScheduledTask {
    pub name: String,
    pub command: String,
    pub schedule: String,
    pub start_time: String,
    pub run_as: String,
    pub state: TaskState,
    pub last_result: i32,
    pub run_count: u32,
}

#[derive(Debug, Clone)]
pub struct NetInterface {
    pub name: String,
    pub dhcp: bool,
    pub ip_address: String,
    pub prefix_length: u8,
    pub subnet_mask: String,
    pub gateway: String,
    pub dns: String,
    pub metric: u32,
}

#[derive(Debug, Clone)]
pub struct WlanInterface {
    pub name: String,
    pub description: String,
    pub state: String,
    pub ssid: String,
    pub signal_pct: u8,
}

#[derive(Debug, Clone)]
pub struct FirewallProfile {
    pub name: String,
    pub enabled: bool,
    pub inbound_default: String,
    pub outbound_default: String,
}

#[derive(Debug, Clone)]
pub struct FirewallRule {
    pub name: String,
    pub direction: String,
    pub action: String,
    pub protocol: String,
    pub local_port: String,
    pub enabled: bool,
}

#[derive(Debug, Clone)]
pub struct HttpUrlAcl {
    pub url: String,
    pub user: String,
}

#[derive(Debug, Clone)]
pub struct NetSubsystem {
    pub interfaces: Vec<NetInterface>,
    pub wlan_profiles: Vec<String>,
    pub wlan_interface: WlanInterface,
    pub firewall_profiles: Vec<FirewallProfile>,
    pub firewall_rules: Vec<FirewallRule>,
    pub http_urlacls: Vec<HttpUrlAcl>,
}

#[derive(Debug, Clone)]
pub struct DismState {
    pub features: BTreeMap<String, bool>,
    pub component_store_corrupt: bool,
}

#[derive(Debug, Clone)]
pub struct GpState {
    pub update_count: u32,
    pub last_force: bool,
    pub computer_gpos: Vec<String>,
    pub user_gpos: Vec<String>,
    pub security_groups: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct CertEntry {
    pub store: String,
    pub serial: String,
    pub issuer: String,
    pub not_before: String,
    pub not_after: String,
    pub subject: String,
    pub thumbprint_sha1: String,
}

#[derive(Debug, Clone)]
pub struct SystemInfo {
    pub os_name: String,
    pub os_version: String,
    pub os_build: String,
    pub architecture: String,
    pub cpu_name: String,
    pub cpu_cores: u32,
    pub cpu_threads: u32,
    pub cpu_mhz: u32,
    pub ram_mb: u64,
    pub manufacturer: String,
    pub model: String,
    pub bios_vendor: String,
    pub bios_version: String,
    pub bios_serial: String,
}

#[derive(Debug, Clone)]
pub struct AdminEnv {
    pub computer_name: String,
    pub domain: String,
    pub current_user: String,
    pub cwd: String,
    pub vfs: Vfs,
    pub registry: RegistryStore,
    pub processes: Vec<ProcessInfo>,
    pub services: Vec<ServiceInfo>,
    pub disks: DiskSubsystem,
    pub bcd: BcdStore,
    pub tasks: Vec<ScheduledTask>,
    pub net: NetSubsystem,
    pub dism: DismState,
    pub sfc_protected: Vec<(String, Vec<u8>)>,
    pub gp: GpState,
    pub cert_store: Vec<CertEntry>,
    pub sys_info: SystemInfo,
}

impl Default for AdminEnv {
    fn default() -> Self {
        Self::new()
    }
}

impl AdminEnv {
    pub fn new() -> Self {
        let mut vfs = Vfs::default();
        vfs.ensure_dir("C:\\Windows\\System32");
        vfs.ensure_dir("C:\\Users\\Administrator\\Documents");
        vfs.ensure_dir("C:\\Temp");

        let kernel32_bytes = b"MZ\x90\x00VIBEOS_KERNEL32_CLEAN_IMAGE".to_vec();
        let ntdll_bytes = b"MZ\x90\x00VIBEOS_NTDLL_CLEAN_IMAGE".to_vec();
        vfs.write_file("C:\\Windows\\System32\\kernel32.dll", &kernel32_bytes);
        vfs.write_file("C:\\Windows\\System32\\ntdll.dll", &ntdll_bytes);
        vfs.write_file(
            "C:\\Windows\\System32\\drivers\\etc\\hosts",
            b"127.0.0.1 localhost\n::1 localhost\n",
        );
        vfs.write_file("C:\\Users\\Administrator\\Documents\\notes.txt", b"vibeOS Admin Notes\n");

        let mut registry = RegistryStore::default();
        registry.set_value(
            "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
            "ProductName",
            "Windows 10 Pro",
        );
        registry.set_value(
            "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
            "CurrentBuild",
            "19045",
        );
        registry.set_value(
            "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
            "ReleaseId",
            "22H2",
        );

        let processes = vec![
            ProcessInfo {
                pid: 4,
                name: "System".to_string(),
                cpu_secs: 42.5,
                working_set_kb: 16384,
                handles: 1420,
                threads: 140,
            },
            ProcessInfo {
                pid: 512,
                name: "svchost".to_string(),
                cpu_secs: 15.2,
                working_set_kb: 48120,
                handles: 620,
                threads: 28,
            },
            ProcessInfo {
                pid: 1024,
                name: "explorer".to_string(),
                cpu_secs: 28.4,
                working_set_kb: 94200,
                handles: 1180,
                threads: 44,
            },
            ProcessInfo {
                pid: 2048,
                name: "powershell".to_string(),
                cpu_secs: 3.1,
                working_set_kb: 65536,
                handles: 480,
                threads: 14,
            },
        ];

        let services = vec![
            ServiceInfo {
                name: "wuauserv".to_string(),
                display_name: "Windows Update".to_string(),
                status: "Running".to_string(),
                start_type: "Manual".to_string(),
            },
            ServiceInfo {
                name: "Spooler".to_string(),
                display_name: "Print Spooler".to_string(),
                status: "Stopped".to_string(),
                start_type: "Automatic".to_string(),
            },
            ServiceInfo {
                name: "WinRM".to_string(),
                display_name: "Windows Remote Management".to_string(),
                status: "Running".to_string(),
                start_type: "Automatic".to_string(),
            },
            ServiceInfo {
                name: "Dhcp".to_string(),
                display_name: "DHCP Client".to_string(),
                status: "Running".to_string(),
                start_type: "Automatic".to_string(),
            },
        ];

        let disks = DiskSubsystem {
            disks: vec![
                DiskInfo {
                    number: 0,
                    model: "VIBEOS NVMe SSD 256GB".to_string(),
                    disk_id: "A1B2C3D4-0000-1111-2222-333344445555".to_string(),
                    bus_type: "NVMe".to_string(),
                    status: "Online".to_string(),
                    size_mb: 256 * 1024,
                    free_mb: 0,
                    gpt: true,
                },
                DiskInfo {
                    number: 1,
                    model: "VIBEOS Virtual Disk 100GB".to_string(),
                    disk_id: "E5F60718-AAAA-BBBB-CCCC-DDDDEEEEFFFF".to_string(),
                    bus_type: "SATA".to_string(),
                    status: "Online".to_string(),
                    size_mb: 100 * 1024,
                    free_mb: 100 * 1024,
                    gpt: true,
                },
            ],
            partitions: vec![
                PartitionInfo {
                    disk: 0,
                    number: 1,
                    part_type: "System".to_string(),
                    size_mb: 260,
                    offset_mb: 1,
                    active: true,
                },
                PartitionInfo {
                    disk: 0,
                    number: 2,
                    part_type: "Primary".to_string(),
                    size_mb: 255 * 1024,
                    offset_mb: 261,
                    active: false,
                },
            ],
            volumes: vec![
                VolumeInfo {
                    number: 0,
                    disk: 0,
                    letter: Some('C'),
                    label: "Windows".to_string(),
                    fs: "NTFS".to_string(),
                    vol_type: "Partition".to_string(),
                    size_mb: 255 * 1024,
                    status: "Healthy".to_string(),
                    info: "Boot".to_string(),
                    serial: "A4F1-8C22".to_string(),
                },
                VolumeInfo {
                    number: 1,
                    disk: 0,
                    letter: None,
                    label: "SYSTEM".to_string(),
                    fs: "FAT32".to_string(),
                    vol_type: "Partition".to_string(),
                    size_mb: 260,
                    status: "Healthy".to_string(),
                    info: "System".to_string(),
                    serial: "9012-34AB".to_string(),
                },
            ],
            selected_disk: None,
            selected_partition: None,
            selected_volume: None,
            format_counter: 1,
        };

        let mut bootmgr_vals = BTreeMap::new();
        bootmgr_vals.insert("device".to_string(), "partition=\\Device\\HarddiskVolume1".to_string());
        bootmgr_vals.insert("description".to_string(), "Windows Boot Manager".to_string());
        bootmgr_vals.insert("default".to_string(), "{current}".to_string());
        bootmgr_vals.insert("timeout".to_string(), "30".to_string());

        let mut current_vals = BTreeMap::new();
        current_vals.insert("device".to_string(), "partition=C:".to_string());
        current_vals.insert("path".to_string(), "\\Windows\\system32\\winload.efi".to_string());
        current_vals.insert("description".to_string(), "Windows 10".to_string());
        current_vals.insert("osdevice".to_string(), "partition=C:".to_string());
        current_vals.insert("systemroot".to_string(), "\\Windows".to_string());

        let bcd = BcdStore {
            entries: vec![
                BcdEntry {
                    identifier: "{bootmgr}".to_string(),
                    title: "Windows Boot Manager".to_string(),
                    values: bootmgr_vals,
                },
                BcdEntry {
                    identifier: "{current}".to_string(),
                    title: "Windows Boot Loader".to_string(),
                    values: current_vals,
                },
            ],
            next_guid_seq: 1,
        };

        let tasks = vec![ScheduledTask {
            name: "\\SystemMaintenance".to_string(),
            command: "C:\\Windows\\System32\\cleanmgr.exe /autoclean".to_string(),
            schedule: "DAILY".to_string(),
            start_time: "03:00".to_string(),
            run_as: "NT AUTHORITY\\SYSTEM".to_string(),
            state: TaskState::Ready,
            last_result: 0,
            run_count: 1,
        }];

        let net = NetSubsystem {
            interfaces: vec![
                NetInterface {
                    name: "Ethernet0".to_string(),
                    dhcp: true,
                    ip_address: "192.168.1.42".to_string(),
                    prefix_length: 24,
                    subnet_mask: "255.255.255.0".to_string(),
                    gateway: "192.168.1.1".to_string(),
                    dns: "1.1.1.1".to_string(),
                    metric: 25,
                },
                NetInterface {
                    name: "Loopback Pseudo-Interface 1".to_string(),
                    dhcp: false,
                    ip_address: "127.0.0.1".to_string(),
                    prefix_length: 8,
                    subnet_mask: "255.0.0.0".to_string(),
                    gateway: String::new(),
                    dns: String::new(),
                    metric: 75,
                },
            ],
            wlan_profiles: vec!["VibeNet-5G".to_string(), "OfficeCorp".to_string()],
            wlan_interface: WlanInterface {
                name: "Wi-Fi".to_string(),
                description: "Intel(R) Wi-Fi 6E AX210 160MHz".to_string(),
                state: "connected".to_string(),
                ssid: "VibeNet-5G".to_string(),
                signal_pct: 92,
            },
            firewall_profiles: vec![
                FirewallProfile {
                    name: "Domain".to_string(),
                    enabled: true,
                    inbound_default: "BlockInbound".to_string(),
                    outbound_default: "AllowOutbound".to_string(),
                },
                FirewallProfile {
                    name: "Private".to_string(),
                    enabled: true,
                    inbound_default: "BlockInbound".to_string(),
                    outbound_default: "AllowOutbound".to_string(),
                },
                FirewallProfile {
                    name: "Public".to_string(),
                    enabled: true,
                    inbound_default: "BlockInbound".to_string(),
                    outbound_default: "AllowOutbound".to_string(),
                },
            ],
            firewall_rules: vec![FirewallRule {
                name: "Windows Remote Management (HTTP-In)".to_string(),
                direction: "In".to_string(),
                action: "Allow".to_string(),
                protocol: "TCP".to_string(),
                local_port: "5985".to_string(),
                enabled: true,
            }],
            http_urlacls: vec![HttpUrlAcl {
                url: "http://+:5985/wsman/".to_string(),
                user: "NT SERVICE\\WinRM".to_string(),
            }],
        };

        let mut features = BTreeMap::new();
        features.insert("Microsoft-Windows-Subsystem-Linux".to_string(), false);
        features.insert("VirtualMachinePlatform".to_string(), false);
        features.insert("TelnetClient".to_string(), false);
        features.insert("NetFx4-AdvSrvs".to_string(), true);
        let dism = DismState {
            features,
            component_store_corrupt: false,
        };

        let sfc_protected = vec![
            ("C:\\Windows\\System32\\kernel32.dll".to_string(), kernel32_bytes),
            ("C:\\Windows\\System32\\ntdll.dll".to_string(), ntdll_bytes),
        ];

        let gp = GpState {
            update_count: 1,
            last_force: false,
            computer_gpos: vec!["Local Group Policy".to_string()],
            user_gpos: vec!["Local Group Policy".to_string()],
            security_groups: vec![
                "BUILTIN\\Administrators".to_string(),
                "Everyone".to_string(),
                "NT AUTHORITY\\Authenticated Users".to_string(),
            ],
        };

        let cert_store = vec![
            CertEntry {
                store: "My".to_string(),
                serial: "01a2b3c4d5e6f708".to_string(),
                issuer: "CN=VibeOS Local Root CA".to_string(),
                not_before: "2026-01-01 00:00".to_string(),
                not_after: "2036-01-01 00:00".to_string(),
                subject: "CN=VIBEOS-PC".to_string(),
                thumbprint_sha1: "2fd4e1c67a2d28fced849ee1bb76e7391b93eb12".to_string(),
            },
            CertEntry {
                store: "Root".to_string(),
                serial: "00ff112233445566".to_string(),
                issuer: "CN=VibeOS Local Root CA".to_string(),
                not_before: "2026-01-01 00:00".to_string(),
                not_after: "2046-01-01 00:00".to_string(),
                subject: "CN=VibeOS Local Root CA".to_string(),
                thumbprint_sha1: "a94a8fe5ccb19ba61c4c0873d391e987982fbbd3".to_string(),
            },
        ];

        let sys_info = SystemInfo {
            os_name: "Microsoft Windows 10 Pro".to_string(),
            os_version: "10.0.19045".to_string(),
            os_build: "19045".to_string(),
            architecture: "64-bit".to_string(),
            cpu_name: "AMD Ryzen 9 7950X 16-Core Processor".to_string(),
            cpu_cores: 16,
            cpu_threads: 32,
            cpu_mhz: 4500,
            ram_mb: 32768,
            manufacturer: "vibeOS Virtual Systems".to_string(),
            model: "vibeBox Workstation".to_string(),
            bios_vendor: "vibeOS UEFI Firmware".to_string(),
            bios_version: "VIBE-UEFI-2.40".to_string(),
            bios_serial: "VIBE-2026-0001".to_string(),
        };

        Self {
            computer_name: "VIBEOS-PC".to_string(),
            domain: "WORKGROUP".to_string(),
            current_user: "Administrator".to_string(),
            cwd: "C:\\Users\\Administrator".to_string(),
            vfs,
            registry,
            processes,
            services,
            disks,
            bcd,
            tasks,
            net,
            dism,
            sfc_protected,
            gp,
            cert_store,
            sys_info,
        }
    }

    pub fn resolve_path(&self, raw: &str) -> String {
        let trimmed = raw.trim().trim_matches('"');
        if trimmed.len() >= 2 && trimmed.as_bytes()[1] == b':' {
            Vfs::normalize_path(trimmed)
        } else if trimmed.starts_with('\\') || trimmed.starts_with('/') {
            Vfs::normalize_path(&format!("C:{}", trimmed))
        } else {
            Vfs::join_path(&self.cwd, trimmed)
        }
    }

    pub fn dispatch(&mut self, program: &str, args: &[&str]) -> CliOutput {
        let bin = program
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(program)
            .to_ascii_lowercase();
        let stem = bin
            .strip_suffix(".exe")
            .or_else(|| bin.strip_suffix(".com"))
            .unwrap_or(&bin);

        match stem {
            "powershell" | "pwsh" => run_powershell(self, args),
            "diskpart" => run_diskpart(self, args),
            "bcdedit" => run_bcdedit(self, args),
            "schtasks" => run_schtasks(self, args),
            "icacls" => run_icacls(self, args),
            "robocopy" => run_robocopy(self, args),
            "certutil" => run_certutil(self, args),
            "netsh" => run_netsh(self, args),
            "wmic" => run_wmic(self, args),
            "dism" => run_dism(self, args),
            "sfc" => run_sfc(self, args),
            "gpupdate" => run_gpupdate(self, args),
            "gpresult" => run_gpresult(self, args),
            "chkdsk" => run_chkdsk(self, args),
            "format" => run_format(self, args),
            "attrib" => run_attrib(self, args),
            "takeown" => run_takeown(self, args),
            other => CliOutput::err(
                9009,
                format!(
                    "'{}' is not recognized as an internal or external command.\n",
                    other
                ),
            ),
        }
    }

    pub fn exec_command_line(&mut self, cmdline: &str) -> CliOutput {
        let tokens = split_cmdline(cmdline);
        if tokens.is_empty() {
            return CliOutput::ok(String::new());
        }
        let arg_refs: Vec<&str> = tokens[1..].iter().map(|s| s.as_str()).collect();
        self.dispatch(&tokens[0], &arg_refs)
    }
}

fn split_cmdline(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    for ch in line.chars() {
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if ch.is_ascii_whitespace() && !in_quotes {
            if !cur.is_empty() {
                out.push(cur.clone());
                cur.clear();
            }
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_powershell_pipeline_where_sort_select_format() {
        let mut env = AdminEnv::new();
        let res = env.dispatch(
            "powershell.exe",
            &[
                "-NoProfile",
                "-Command",
                "Get-Process | Where-Object { $_.CPU -gt 10 } | Sort-Object CPU -Descending | Select-Object Name,CPU | Format-Table -AutoSize",
            ],
        );
        assert_eq!(res.exit_code, 0, "stderr: {}", res.stderr);
        let lines: Vec<&str> = res.stdout.lines().collect();
        assert!(lines.len() >= 5);
        assert!(lines[2].contains("System"));
        assert!(lines[3].contains("explorer"));
        assert!(lines[4].contains("svchost"));
        assert!(!res.stdout.contains("powershell"));
    }

    #[test]
    fn test_powershell_variables_expressions_and_measure() {
        let mut env = AdminEnv::new();
        let res = env.dispatch(
            "powershell.exe",
            &[
                "-Command",
                "$a = 15; $b = $a * 2 + 12; Write-Output \"Total is $b\"; Get-Service | Where-Object Status -eq Running | Measure-Object",
            ],
        );
        assert_eq!(res.exit_code, 0);
        assert!(res.stdout.contains("Total is 42"));
        assert!(res.stdout.contains("Count"));
        assert!(res.stdout.contains("3"));
    }

    #[test]
    fn test_powershell_files_registry_computer_net() {
        let mut env = AdminEnv::new();
        let res = env.dispatch(
            "powershell.exe",
            &[
                "-Command",
                "Set-Content C:\\Temp\\hello.txt 'LineOne'; Get-Content C:\\Temp\\hello.txt; Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' | Select-Object ProductName; Get-ComputerInfo | Select-Object CsName; Get-NetIPAddress | Where-Object { $_.IPAddress -like '192.*' } | Select-Object IPAddress; ls C:\\Temp",
            ],
        );
        assert_eq!(res.exit_code, 0, "stderr: {}", res.stderr);
        assert!(res.stdout.contains("LineOne"));
        assert!(res.stdout.contains("Windows 10 Pro"));
        assert!(res.stdout.contains("VIBEOS-PC"));
        assert!(res.stdout.contains("192.168.1.42"));
        assert!(res.stdout.contains("hello.txt"));
    }

    #[test]
    fn test_diskpart_full_script_workflow() {
        let mut env = AdminEnv::new();
        let script = "list disk\nselect disk 1\ncreate partition primary size=51200\nformat fs=ntfs label=Data quick\nassign letter=E\ndetail disk\nlist partition\nlist volume";
        let res = env.dispatch("diskpart.exe", &[script]);
        assert_eq!(res.exit_code, 0);
        assert!(res.stdout.contains("Disk 1 is now the selected disk."));
        assert!(res.stdout.contains("DiskPart succeeded in creating the specified partition."));
        assert!(res.stdout.contains("DiskPart successfully formatted the volume (quick)."));
        assert!(res.stdout.contains("E:"));
        assert!(res.stdout.contains("VIBEOS Virtual Disk 100GB"));
        assert!(env.disks.volumes.iter().any(|v| v.letter == Some('E') && v.fs == "NTFS"));
    }

    #[test]
    fn test_bcdedit_enum_create_set_default_timeout_delete() {
        let mut env = AdminEnv::new();
        let enum_res = env.dispatch("bcdedit.exe", &["/enum"]);
        assert_eq!(enum_res.exit_code, 0);
        assert!(enum_res.stdout.contains("{bootmgr}"));
        assert!(enum_res.stdout.contains("{current}"));

        let create = env.dispatch("bcdedit.exe", &["/create", "/d", "vibeOS Debug", "/application", "osloader"]);
        assert_eq!(create.exit_code, 0);
        let guid = create
            .stdout
            .split_whitespace()
            .find(|w| w.starts_with('{'))
            .unwrap()
            .to_string();

        assert_eq!(env.dispatch("bcdedit.exe", &["/set", &guid, "debug", "on"]).exit_code, 0);
        assert_eq!(env.dispatch("bcdedit.exe", &["/default", &guid]).exit_code, 0);
        assert_eq!(env.dispatch("bcdedit.exe", &["/timeout", "10"]).exit_code, 0);

        let after = env.dispatch("bcdedit.exe", &["/enum", "all"]);
        assert!(after.stdout.contains("vibeOS Debug"));
        assert!(after.stdout.contains("10"));

        assert_eq!(env.dispatch("bcdedit.exe", &["/delete", &guid]).exit_code, 0);
    }

    #[test]
    fn test_schtasks_lifecycle() {
        let mut env = AdminEnv::new();
        let c = env.dispatch(
            "schtasks.exe",
            &["/create", "/tn", "BackupJob", "/tr", "C:\\backup.bat", "/sc", "DAILY", "/st", "02:30"],
        );
        assert_eq!(c.exit_code, 0);
        assert_eq!(env.dispatch("schtasks.exe", &["/run", "/tn", "BackupJob"]).exit_code, 0);
        let q1 = env.dispatch("schtasks.exe", &["/query", "/tn", "BackupJob", "/fo", "LIST"]);
        assert!(q1.stdout.contains("Running"));

        assert_eq!(env.dispatch("schtasks.exe", &["/end", "/tn", "BackupJob"]).exit_code, 0);
        assert_eq!(env.dispatch("schtasks.exe", &["/change", "/tn", "BackupJob", "/disable"]).exit_code, 0);
        assert_ne!(env.dispatch("schtasks.exe", &["/run", "/tn", "BackupJob"]).exit_code, 0);
        assert_eq!(env.dispatch("schtasks.exe", &["/delete", "/tn", "BackupJob", "/f"]).exit_code, 0);
    }

    #[test]
    fn test_icacls_grant_deny_remove_inheritance_save_restore() {
        let mut env = AdminEnv::new();
        env.vfs.write_file("C:\\Temp\\secret.txt", b"classified");

        let g = env.dispatch("icacls.exe", &["C:\\Temp\\secret.txt", "/grant", "Alice:(M)"]);
        assert_eq!(g.exit_code, 0);
        let d = env.dispatch("icacls.exe", &["C:\\Temp\\secret.txt", "/deny", "Guest:(R)"]);
        assert_eq!(d.exit_code, 0);
        let show = env.dispatch("icacls.exe", &["C:\\Temp\\secret.txt"]);
        assert!(show.stdout.contains("Alice:(M)"));
        assert!(show.stdout.contains("Guest:(DENY)(R)"));

        assert_eq!(env.dispatch("icacls.exe", &["C:\\Temp\\secret.txt", "/save", "C:\\Temp\\acl.bak"]).exit_code, 0);
        assert_eq!(env.dispatch("icacls.exe", &["C:\\Temp\\secret.txt", "/inheritance:r"]).exit_code, 0);
        assert_eq!(env.dispatch("icacls.exe", &["C:\\Temp\\secret.txt", "/remove", "Alice"]).exit_code, 0);
        let cleared = env.dispatch("icacls.exe", &["C:\\Temp\\secret.txt"]);
        assert!(!cleared.stdout.contains("Alice"));

        assert_eq!(env.dispatch("icacls.exe", &["C:\\Temp", "/restore", "C:\\Temp\\acl.bak"]).exit_code, 0);
        let restored = env.dispatch("icacls.exe", &["C:\\Temp\\secret.txt"]);
        assert!(restored.stdout.contains("Alice:(M)"));
    }

    #[test]
    fn test_robocopy_copy_mir_list_exclusions_and_exit_codes() {
        let mut env = AdminEnv::new();
        env.vfs.write_file("C:\\Src\\a.txt", b"alpha");
        env.vfs.write_file("C:\\Src\\skip.tmp", b"temp");
        env.vfs.write_file("C:\\Src\\Sub\\b.txt", b"beta");
        env.vfs.write_file("C:\\Src\\Logs\\x.log", b"log");
        env.vfs.write_file("C:\\Dst\\extra.old", b"old");

        // Dry run /L does not modify destination
        let dry = env.dispatch("robocopy.exe", &["C:\\Src", "C:\\Dst", "/E", "/L"]);
        assert_eq!(dry.exit_code, 3); // 1 (copied) | 2 (extras)
        assert!(!env.vfs.exists("C:\\Dst\\a.txt"));

        // Real /MIR with /XF and /XD
        let mir = env.dispatch(
            "robocopy.exe",
            &["C:\\Src", "C:\\Dst", "/MIR", "/XF", "*.tmp", "/XD", "Logs"],
        );
        assert_eq!(mir.exit_code, 3);
        assert!(env.vfs.exists("C:\\Dst\\a.txt"));
        assert!(env.vfs.exists("C:\\Dst\\Sub\\b.txt"));
        assert!(!env.vfs.exists("C:\\Dst\\skip.tmp"));
        assert!(!env.vfs.exists("C:\\Dst\\Logs\\x.log"));
        assert!(!env.vfs.exists("C:\\Dst\\extra.old"));

        // Second run with no changes returns 0
        let noop = env.dispatch(
            "robocopy.exe",
            &["C:\\Src", "C:\\Dst", "/MIR", "/XF", "*.tmp", "/XD", "Logs"],
        );
        assert_eq!(noop.exit_code, 0);

        // Missing source returns 16
        let bad = env.dispatch("robocopy.exe", &["C:\\NoSuchDir", "C:\\Dst"]);
        assert_eq!(bad.exit_code, 16);
    }

    #[test]
    fn test_certutil_real_sha256_sha1_md5_base64_and_store() {
        let mut env = AdminEnv::new();
        env.vfs.write_file("C:\\Temp\\abc.txt", b"abc");

        // Known NIST / RFC test vectors for "abc"
        let sha256 = env.dispatch("certutil.exe", &["-hashfile", "C:\\Temp\\abc.txt", "SHA256"]);
        assert_eq!(sha256.exit_code, 0);
        assert!(sha256.stdout.contains("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));

        let sha1 = env.dispatch("certutil.exe", &["-hashfile", "C:\\Temp\\abc.txt", "SHA1"]);
        assert!(sha1.stdout.contains("a9993e364706816aba3e25717850c26c9cd0d89d"));

        let md5 = env.dispatch("certutil.exe", &["-hashfile", "C:\\Temp\\abc.txt", "MD5"]);
        assert!(md5.stdout.contains("900150983cd24fb0d6963f7d28e17f72"));

        // Base64 encode/decode round-trip
        assert_eq!(
            env.dispatch("certutil.exe", &["-encode", "C:\\Temp\\abc.txt", "C:\\Temp\\abc.b64"]).exit_code,
            0
        );
        let pem = String::from_utf8_lossy(env.vfs.read_file("C:\\Temp\\abc.b64").unwrap()).to_string();
        assert!(pem.contains("-----BEGIN CERTIFICATE-----"));
        assert!(pem.contains("YWJj"));
        assert_eq!(
            env.dispatch("certutil.exe", &["-decode", "C:\\Temp\\abc.b64", "C:\\Temp\\abc.out"]).exit_code,
            0
        );
        assert_eq!(env.vfs.read_file("C:\\Temp\\abc.out"), Some(&b"abc"[..]));

        // Store dump
        let store = env.dispatch("certutil.exe", &["-store", "My"]);
        assert_eq!(store.exit_code, 0);
        assert!(store.stdout.contains("CN=VIBEOS-PC"));
    }

    #[test]
    fn test_netsh_interface_wlan_firewall_http() {
        let mut env = AdminEnv::new();
        let ip = env.dispatch("netsh.exe", &["interface", "ipv4", "show", "config"]);
        assert_eq!(ip.exit_code, 0);
        assert!(ip.stdout.contains("192.168.1.42"));
        assert!(ip.stdout.contains("1.1.1.1"));

        let wlan_p = env.dispatch("netsh.exe", &["wlan", "show", "profiles"]);
        assert!(wlan_p.stdout.contains("VibeNet-5G"));
        let wlan_i = env.dispatch("netsh.exe", &["wlan", "show", "interfaces"]);
        assert!(wlan_i.stdout.contains("802.11ax"));

        let fw_prof = env.dispatch("netsh.exe", &["advfirewall", "show", "allprofiles"]);
        assert!(fw_prof.stdout.contains("Domain Profile Settings:"));

        let fw_add = env.dispatch(
            "netsh.exe",
            &[
                "advfirewall", "firewall", "add", "rule", "name=AllowHTTP", "dir=in", "action=allow",
                "protocol=TCP", "localport=8080",
            ],
        );
        assert_eq!(fw_add.exit_code, 0);
        let fw_show = env.dispatch("netsh.exe", &["advfirewall", "firewall", "show", "rule", "name=AllowHTTP"]);
        assert!(fw_show.stdout.contains("8080"));

        let http = env.dispatch("netsh.exe", &["http", "show", "urlacl"]);
        assert!(http.stdout.contains("http://+:5985/wsman/"));
    }

    #[test]
    fn test_wmic_all_aliases() {
        let mut env = AdminEnv::new();
        assert!(env.dispatch("wmic.exe", &["os", "get", "Caption,BuildNumber"]).stdout.contains("19045"));
        assert!(env.dispatch("wmic.exe", &["cpu", "get", "Name,NumberOfCores"]).stdout.contains("7950X"));
        assert!(env.dispatch("wmic.exe", &["process", "list", "brief"]).stdout.contains("explorer.exe"));
        assert!(env.dispatch("wmic.exe", &["logicaldisk", "get", "DeviceID,FileSystem"]).stdout.contains("NTFS"));
        assert!(env.dispatch("wmic.exe", &["bios", "get", "SMBIOSBIOSVersion"]).stdout.contains("VIBE-UEFI"));
        assert!(env.dispatch("wmic.exe", &["computersystem", "get", "Model,Name"]).stdout.contains("vibeBox"));
    }

    #[test]
    fn test_dism_features_and_cleanup_image() {
        let mut env = AdminEnv::new();
        let list = env.dispatch("dism.exe", &["/Online", "/Get-Features"]);
        assert!(list.stdout.contains("Microsoft-Windows-Subsystem-Linux"));

        let en = env.dispatch(
            "dism.exe",
            &["/Online", "/Enable-Feature", "/FeatureName:Microsoft-Windows-Subsystem-Linux"],
        );
        assert_eq!(en.exit_code, 0);
        assert_eq!(env.dism.features.get("Microsoft-Windows-Subsystem-Linux"), Some(&true));

        let dis = env.dispatch(
            "dism.exe",
            &["/Online", "/Disable-Feature", "/FeatureName:Microsoft-Windows-Subsystem-Linux"],
        );
        assert_eq!(dis.exit_code, 0);
        assert_eq!(env.dism.features.get("Microsoft-Windows-Subsystem-Linux"), Some(&false));

        env.dism.component_store_corrupt = true;
        assert!(env.dispatch("dism.exe", &["/Online", "/Cleanup-Image", "/CheckHealth"]).stdout.contains("repairable"));
        assert!(env.dispatch("dism.exe", &["/Online", "/Cleanup-Image", "/ScanHealth"]).stdout.contains("repairable"));
        assert!(env.dispatch("dism.exe", &["/Online", "/Cleanup-Image", "/RestoreHealth"]).stdout.contains("restore operation completed"));
        assert!(env.dispatch("dism.exe", &["/Online", "/Cleanup-Image", "/CheckHealth"]).stdout.contains("No component store corruption"));
    }

    #[test]
    fn test_sfc_verify_and_repair() {
        let mut env = AdminEnv::new();
        let clean = env.dispatch("sfc.exe", &["/verifyonly"]);
        assert!(clean.stdout.contains("did not find any integrity violations"));

        // Corrupt a protected system file
        env.vfs.write_file("C:\\Windows\\System32\\kernel32.dll", b"CORRUPTED");
        let vf = env.dispatch("sfc.exe", &["/verifyfile=C:\\Windows\\System32\\kernel32.dll"]);
        assert!(vf.stdout.contains("found integrity violations"));

        let repair = env.dispatch("sfc.exe", &["/scannow"]);
        assert!(repair.stdout.contains("successfully repaired them"));
        let after = env.dispatch("sfc.exe", &["/verifyonly"]);
        assert!(after.stdout.contains("did not find any integrity violations"));
    }

    #[test]
    fn test_gpupdate_and_gpresult() {
        let mut env = AdminEnv::new();
        let up = env.dispatch("gpupdate.exe", &["/force"]);
        assert_eq!(up.exit_code, 0);
        assert!(up.stdout.contains("Computer Policy update has completed successfully."));
        assert!(up.stdout.contains("User Policy update has completed successfully."));
        assert_eq!(env.gp.update_count, 2);

        let res_c = env.dispatch("gpresult.exe", &["/R", "/Scope", "Computer"]);
        assert!(res_c.stdout.contains("COMPUTER SETTINGS"));
        assert!(!res_c.stdout.contains("USER SETTINGS"));

        let res_u = env.dispatch("gpresult.exe", &["/R", "/Scope", "User"]);
        assert!(res_u.stdout.contains("USER SETTINGS"));
        assert!(res_u.stdout.contains("BUILTIN\\Administrators"));
    }

    #[test]
    fn test_chkdsk_three_stage_ntfs_and_scan() {
        let mut env = AdminEnv::new();
        let chk = env.dispatch("chkdsk.exe", &["C:", "/F", "/R"]);
        assert_eq!(chk.exit_code, 0);
        assert!(chk.stdout.contains("Stage 1: Examining basic file system structure"));
        assert!(chk.stdout.contains("Stage 2: Examining file name linkage"));
        assert!(chk.stdout.contains("Stage 3: Examining security descriptors"));
        assert!(chk.stdout.contains("Stage 4:"));
        assert!(chk.stdout.contains("found no problems"));
    }

    #[test]
    fn test_format_ntfs_fat32_exfat_and_serial() {
        let mut env = AdminEnv::new();
        // Create volume E: via diskpart first
        env.dispatch(
            "diskpart.exe",
            &["select disk 1; create partition primary; assign letter=E"],
        );
        let f1 = env.dispatch("format.com", &["E:", "/FS:exFAT", "/V:Backup", "/Q"]);
        assert_eq!(f1.exit_code, 0);
        assert!(f1.stdout.contains("The type of the file system is exFAT."));
        assert!(f1.stdout.contains("Volume label: Backup"));
        assert!(f1.stdout.contains("Volume Serial Number is "));

        let vol = env.disks.volumes.iter().find(|v| v.letter == Some('E')).unwrap();
        assert_eq!(vol.fs, "exFAT");
        assert_eq!(vol.label, "Backup");
        assert_eq!(vol.serial.len(), 9);
    }

    #[test]
    fn test_attrib_flags_and_recursive() {
        let mut env = AdminEnv::new();
        env.vfs.write_file("C:\\Temp\\Sub\\test.ini", b"k=v");
        assert_eq!(
            env.dispatch("attrib.exe", &["+R", "+H", "+S", "-A", "C:\\Temp\\*.ini", "/S"]).exit_code,
            0
        );
        let attrs = env.vfs.get_attrs("C:\\Temp\\Sub\\test.ini").unwrap();
        assert!(attrs.read_only && attrs.hidden && attrs.system && !attrs.archive);

        let disp = env.dispatch("attrib.exe", &["C:\\Temp\\Sub\\test.ini"]);
        assert!(disp.stdout.contains("SHR"));
    }

    #[test]
    fn test_takeown_file_and_recursive_admins() {
        let mut env = AdminEnv::new();
        env.vfs.write_file("C:\\Temp\\Owned\\a.txt", b"1");
        env.vfs.write_file("C:\\Temp\\Owned\\b.txt", b"2");

        let res = env.dispatch("takeown.exe", &["/F", "C:\\Temp\\Owned", "/R", "/A", "/D", "Y"]);
        assert_eq!(res.exit_code, 0);
        assert!(res.stdout.contains("BUILTIN\\Administrators"));
        assert_eq!(env.vfs.get_owner("C:\\Temp\\Owned\\a.txt"), Some("BUILTIN\\Administrators"));
        assert_eq!(env.vfs.get_owner("C:\\Temp\\Owned\\b.txt"), Some("BUILTIN\\Administrators"));
    }

    #[test]
    fn test_exec_command_line_dispatcher() {
        let mut env = AdminEnv::new();
        let out = env.exec_command_line("powershell -c \"Write-Output (6 * 7)\"");
        assert_eq!(out.exit_code, 0);
        assert!(out.stdout.contains("42"));
    }
}
