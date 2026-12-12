//! NTLDR, `boot.ini`, `NTDETECT.COM`, and NT 3.1 to XP boot driver collection.
//!
//! Implements the pre-Vista Windows NT bootloader pipeline:
//! 1. Parse `boot.ini` (`[boot loader]` and `[operating systems]` with ARC paths and flags).
//! 2. Build the `NTDETECT.COM` ARC hardware configuration component tree.
//! 3. Collect and order `Start == 0` boot-start drivers from `SYSTEM\ControlSet001\Services`.

use std::collections::BTreeMap;
use std::fmt;

/// Adapter bus prefix in an ARC path.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ArcAdapterKind {
    /// BIOS INT 13h multi-function disk adapter: `multi(n)`.
    Multi(u32),
    /// SCSI host adapter without BIOS INT 13h: `scsi(n)`.
    Scsi(u32),
    /// Disk signature prefix used on Windows 2000/XP: `signature(xxxxxxxx)`.
    Signature(u32),
}

/// Parsed ARC boot path such as `multi(0)disk(0)rdisk(0)partition(1)\WINDOWS`.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ArcPath {
    pub adapter: ArcAdapterKind,
    pub disk: u32,
    pub rdisk: u32,
    pub partition: u32,
    pub directory: String,
}

impl ArcPath {
    /// Standard primary partition Windows XP ARC path.
    pub fn standard_xp() -> Self {
        Self {
            adapter: ArcAdapterKind::Multi(0),
            disk: 0,
            rdisk: 0,
            partition: 1,
            directory: "\\WINDOWS".to_string(),
        }
    }

    /// Standard primary partition Windows NT 4.0 / 2000 ARC path.
    pub fn standard_winnt() -> Self {
        Self {
            adapter: ArcAdapterKind::Multi(0),
            disk: 0,
            rdisk: 0,
            partition: 1,
            directory: "\\WINNT".to_string(),
        }
    }

    /// Parse an ARC path string such as `multi(0)disk(0)rdisk(0)partition(1)\WINDOWS`.
    pub fn parse(input: &str) -> Result<Self, BootIniError> {
        let trimmed = input.trim();
        if trimmed.is_empty() {
            return Err(BootIniError::InvalidArcPath(input.to_string()));
        }

        let (arc_part, dir_part) = match trimmed.find('\\') {
            Some(idx) => (&trimmed[..idx], &trimmed[idx..]),
            None => (trimmed, ""),
        };

        let mut rest = arc_part;
        let mut adapter: Option<ArcAdapterKind> = None;
        let mut disk: Option<u32> = None;
        let mut rdisk: Option<u32> = None;
        let mut partition: Option<u32> = None;

        while !rest.is_empty() {
            let open = rest
                .find('(')
                .ok_or_else(|| BootIniError::InvalidArcPath(input.to_string()))?;
            let close = rest[open + 1..]
                .find(')')
                .map(|i| open + 1 + i)
                .ok_or_else(|| BootIniError::InvalidArcPath(input.to_string()))?;

            let key = rest[..open].trim().to_ascii_lowercase();
            let val_str = rest[open + 1..close].trim();

            match key.as_str() {
                "multi" => {
                    let n = val_str
                        .parse::<u32>()
                        .map_err(|_| BootIniError::InvalidArcPath(input.to_string()))?;
                    adapter = Some(ArcAdapterKind::Multi(n));
                }
                "scsi" => {
                    let n = val_str
                        .parse::<u32>()
                        .map_err(|_| BootIniError::InvalidArcPath(input.to_string()))?;
                    adapter = Some(ArcAdapterKind::Scsi(n));
                }
                "signature" => {
                    let n = u32::from_str_radix(val_str, 16)
                        .map_err(|_| BootIniError::InvalidArcPath(input.to_string()))?;
                    adapter = Some(ArcAdapterKind::Signature(n));
                }
                "disk" => {
                    let n = val_str
                        .parse::<u32>()
                        .map_err(|_| BootIniError::InvalidArcPath(input.to_string()))?;
                    disk = Some(n);
                }
                "rdisk" => {
                    let n = val_str
                        .parse::<u32>()
                        .map_err(|_| BootIniError::InvalidArcPath(input.to_string()))?;
                    rdisk = Some(n);
                }
                "partition" => {
                    let n = val_str
                        .parse::<u32>()
                        .map_err(|_| BootIniError::InvalidArcPath(input.to_string()))?;
                    partition = Some(n);
                }
                _ => return Err(BootIniError::InvalidArcPath(input.to_string())),
            }

            rest = &rest[close + 1..];
        }

        let adapter = adapter.ok_or_else(|| BootIniError::InvalidArcPath(input.to_string()))?;
        let disk = disk.ok_or_else(|| BootIniError::InvalidArcPath(input.to_string()))?;
        let rdisk = rdisk.unwrap_or(0);
        let partition = partition.ok_or_else(|| BootIniError::InvalidArcPath(input.to_string()))?;

        Ok(Self {
            adapter,
            disk,
            rdisk,
            partition,
            directory: dir_part.to_string(),
        })
    }

    /// Format the ARC device prefix without the trailing directory.
    pub fn device_prefix(&self) -> String {
        let adapter = match self.adapter {
            ArcAdapterKind::Multi(n) => format!("multi({n})"),
            ArcAdapterKind::Scsi(n) => format!("scsi({n})"),
            ArcAdapterKind::Signature(sig) => format!("signature({sig:08x})"),
        };
        format!(
            "{adapter}disk({})rdisk({})partition({})",
            self.disk, self.rdisk, self.partition
        )
    }
}

impl fmt::Display for ArcPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}{}", self.device_prefix(), self.directory)
    }
}

/// Data Execution Prevention (DEP / NX) policy specified via `/noexecute=...`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NoExecutePolicy {
    OptIn,
    OptOut,
    AlwaysOff,
    AlwaysOn,
}

impl NoExecutePolicy {
    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "optin" => Some(Self::OptIn),
            "optout" => Some(Self::OptOut),
            "alwaysoff" => Some(Self::AlwaysOff),
            "alwayson" => Some(Self::AlwaysOn),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::OptIn => "optin",
            Self::OptOut => "optout",
            Self::AlwaysOff => "alwaysoff",
            Self::AlwaysOn => "alwayson",
        }
    }
}

/// Safe mode variant specified via `/safeboot:...`.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum SafeBootMode {
    Minimal,
    MinimalAlternateShell,
    Network,
    DsRepair,
    Custom(String),
}

impl SafeBootMode {
    pub fn parse(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "minimal" => Self::Minimal,
            "minimal(alternateshell)" => Self::MinimalAlternateShell,
            "network" => Self::Network,
            "dsrepair" => Self::DsRepair,
            other => Self::Custom(other.to_string()),
        }
    }

    pub fn as_flag_value(&self) -> &str {
        match self {
            Self::Minimal => "minimal",
            Self::MinimalAlternateShell => "minimal(alternateshell)",
            Self::Network => "network",
            Self::DsRepair => "dsrepair",
            Self::Custom(s) => s.as_str(),
        }
    }
}

/// Parsed boot flags from an `[operating systems]` line in `boot.ini`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BootIniFlags {
    pub fastdetect: bool,
    pub fastdetect_ports: Vec<String>,
    pub noexecute: Option<NoExecutePolicy>,
    pub numproc: Option<u32>,
    pub maxmem: Option<u32>,
    pub sos: bool,
    pub noguiboot: bool,
    pub safeboot: Option<SafeBootMode>,
    pub pae: bool,
    pub nopae: bool,
    pub three_gb: bool,
    pub basevideo: bool,
    pub bootlog: bool,
    pub debug: bool,
    pub debugport: Option<String>,
    pub baudrate: Option<u32>,
    pub hal: Option<String>,
    pub kernel: Option<String>,
    pub extra_flags: Vec<String>,
}

impl BootIniFlags {
    /// Parse a whitespace-delimited list of `/flag` tokens.
    pub fn parse(raw: &str) -> Self {
        let mut flags = Self::default();
        for token in raw.split_whitespace() {
            if !token.starts_with('/') {
                if !token.is_empty() {
                    flags.extra_flags.push(token.to_string());
                }
                continue;
            }
            let body = &token[1..];
            let lower = body.to_ascii_lowercase();

            if lower == "fastdetect" {
                flags.fastdetect = true;
            } else if let Some(ports) = lower.strip_prefix("fastdetect=") {
                flags.fastdetect = true;
                for port in ports.split(',').filter(|p| !p.is_empty()) {
                    flags.fastdetect_ports.push(port.to_string());
                }
            } else if let Some(val) = lower.strip_prefix("noexecute=") {
                if let Some(policy) = NoExecutePolicy::parse(val) {
                    flags.noexecute = Some(policy);
                } else {
                    flags.extra_flags.push(token.to_string());
                }
            } else if let Some(val) = lower.strip_prefix("numproc=") {
                if let Ok(n) = val.parse::<u32>() {
                    flags.numproc = Some(n);
                } else {
                    flags.extra_flags.push(token.to_string());
                }
            } else if let Some(val) = lower.strip_prefix("maxmem=") {
                if let Ok(n) = val.parse::<u32>() {
                    flags.maxmem = Some(n);
                } else {
                    flags.extra_flags.push(token.to_string());
                }
            } else if lower == "sos" {
                flags.sos = true;
            } else if lower == "noguiboot" {
                flags.noguiboot = true;
            } else if let Some(val) = lower.strip_prefix("safeboot:") {
                flags.safeboot = Some(SafeBootMode::parse(val));
            } else if lower == "pae" {
                flags.pae = true;
            } else if lower == "nopae" {
                flags.nopae = true;
            } else if lower == "3gb" {
                flags.three_gb = true;
            } else if lower == "basevideo" {
                flags.basevideo = true;
            } else if lower == "bootlog" {
                flags.bootlog = true;
            } else if lower == "debug" {
                flags.debug = true;
            } else if let Some(val) = body.strip_prefix("debugport=").or_else(|| {
                if lower.starts_with("debugport=") {
                    Some(&body["debugport=".len()..])
                } else {
                    None
                }
            }) {
                flags.debugport = Some(val.to_string());
            } else if let Some(val) = lower.strip_prefix("baudrate=") {
                if let Ok(rate) = val.parse::<u32>() {
                    flags.baudrate = Some(rate);
                } else {
                    flags.extra_flags.push(token.to_string());
                }
            } else if lower.starts_with("hal=") {
                flags.hal = Some(body[4..].to_string());
            } else if lower.starts_with("kernel=") {
                flags.kernel = Some(body[7..].to_string());
            } else {
                flags.extra_flags.push(token.to_string());
            }
        }
        flags
    }

    /// Reconstruct the normalized load options string passed to `ntoskrnl.exe`.
    pub fn to_load_options(&self) -> String {
        let mut parts = Vec::new();
        if self.fastdetect {
            if self.fastdetect_ports.is_empty() {
                parts.push("/fastdetect".to_string());
            } else {
                parts.push(format!("/fastdetect={}", self.fastdetect_ports.join(",")));
            }
        }
        if let Some(nx) = self.noexecute {
            parts.push(format!("/noexecute={}", nx.as_str()));
        }
        if let Some(n) = self.numproc {
            parts.push(format!("/numproc={n}"));
        }
        if let Some(m) = self.maxmem {
            parts.push(format!("/maxmem={m}"));
        }
        if self.sos {
            parts.push("/sos".to_string());
        }
        if self.noguiboot {
            parts.push("/noguiboot".to_string());
        }
        if let Some(ref sb) = self.safeboot {
            parts.push(format!("/safeboot:{}", sb.as_flag_value()));
        }
        if self.pae {
            parts.push("/pae".to_string());
        }
        if self.nopae {
            parts.push("/nopae".to_string());
        }
        if self.three_gb {
            parts.push("/3gb".to_string());
        }
        if self.basevideo {
            parts.push("/basevideo".to_string());
        }
        if self.bootlog {
            parts.push("/bootlog".to_string());
        }
        if self.debug {
            parts.push("/debug".to_string());
        }
        if let Some(ref port) = self.debugport {
            parts.push(format!("/debugport={port}"));
        }
        if let Some(rate) = self.baudrate {
            parts.push(format!("/baudrate={rate}"));
        }
        if let Some(ref hal) = self.hal {
            parts.push(format!("/hal={hal}"));
        }
        if let Some(ref kernel) = self.kernel {
            parts.push(format!("/kernel={kernel}"));
        }
        parts.extend(self.extra_flags.iter().cloned());
        parts.join(" ")
    }
}

/// One OS entry under `[operating systems]` in `boot.ini`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootIniEntry {
    pub raw_path: String,
    pub arc_path: Option<ArcPath>,
    pub title: String,
    pub flags: BootIniFlags,
}

/// Errors encountered while parsing `boot.ini`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BootIniError {
    InvalidArcPath(String),
    InvalidTimeout(String),
    MalformedLine(usize, String),
}

impl fmt::Display for BootIniError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidArcPath(p) => write!(f, "invalid ARC path: {p}"),
            Self::InvalidTimeout(v) => write!(f, "invalid boot.ini timeout value: {v}"),
            Self::MalformedLine(line, text) => {
                write!(f, "malformed boot.ini line {line}: {text}")
            }
        }
    }
}

/// Parsed representation of `C:\boot.ini`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootIni {
    pub timeout: u32,
    pub default_path: String,
    pub entries: Vec<BootIniEntry>,
}

impl BootIni {
    /// Create a default Windows XP `boot.ini`.
    pub fn default_xp() -> Self {
        let arc = ArcPath::standard_xp();
        let default_path = arc.to_string();
        Self {
            timeout: 30,
            default_path: default_path.clone(),
            entries: vec![BootIniEntry {
                raw_path: default_path,
                arc_path: Some(arc),
                title: "Microsoft Windows XP Professional".to_string(),
                flags: BootIniFlags {
                    fastdetect: true,
                    noexecute: Some(NoExecutePolicy::OptIn),
                    ..BootIniFlags::default()
                },
            }],
        }
    }

    /// Parse `boot.ini` text.
    pub fn parse(text: &str) -> Result<Self, BootIniError> {
        let mut timeout: u32 = 30;
        let mut default_path = String::new();
        let mut entries = Vec::new();
        let mut section = String::new();

        for (idx, raw_line) in text.lines().enumerate() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                section = line[1..line.len() - 1].trim().to_ascii_lowercase();
                continue;
            }

            let eq = line
                .find('=')
                .ok_or_else(|| BootIniError::MalformedLine(idx + 1, raw_line.to_string()))?;
            let key = line[..eq].trim();
            let val = line[eq + 1..].trim();

            match section.as_str() {
                "boot loader" => match key.to_ascii_lowercase().as_str() {
                    "timeout" => {
                        timeout = val
                            .parse::<u32>()
                            .map_err(|_| BootIniError::InvalidTimeout(val.to_string()))?;
                    }
                    "default" => {
                        default_path = val.to_string();
                    }
                    _ => {}
                },
                "operating systems" => {
                    let (title, flags_raw) = parse_os_rhs(val);
                    let arc_path = ArcPath::parse(key).ok();
                    let flags = BootIniFlags::parse(flags_raw);
                    entries.push(BootIniEntry {
                        raw_path: key.to_string(),
                        arc_path,
                        title,
                        flags,
                    });
                }
                _ => {}
            }
        }

        Ok(Self {
            timeout,
            default_path,
            entries,
        })
    }

    /// Resolve the default boot entry matching `default_path` (case-insensitive),
    /// falling back to the first entry if no exact match exists.
    pub fn default_entry(&self) -> Option<&BootIniEntry> {
        self.entries
            .iter()
            .find(|e| e.raw_path.eq_ignore_ascii_case(&self.default_path))
            .or_else(|| self.entries.first())
    }

    /// Serialize back to `boot.ini` format.
    pub fn to_ini_string(&self) -> String {
        let mut out = String::new();
        out.push_str("[boot loader]\r\n");
        out.push_str(&format!("timeout={}\r\n", self.timeout));
        out.push_str(&format!("default={}\r\n", self.default_path));
        out.push_str("[operating systems]\r\n");
        for entry in &self.entries {
            let opts = entry.flags.to_load_options();
            if opts.is_empty() {
                out.push_str(&format!("{}=\"{}\"\r\n", entry.raw_path, entry.title));
            } else {
                out.push_str(&format!(
                    "{}=\"{}\" {}\r\n",
                    entry.raw_path, entry.title, opts
                ));
            }
        }
        out
    }
}

fn parse_os_rhs(rhs: &str) -> (String, &str) {
    let trimmed = rhs.trim();
    if let Some(after_open) = trimmed.strip_prefix('"') {
        if let Some(close) = after_open.find('"') {
            let title = after_open[..close].to_string();
            let rest = after_open[close + 1..].trim();
            return (title, rest);
        }
    }
    match trimmed.find('/') {
        Some(idx) => (trimmed[..idx].trim().to_string(), trimmed[idx..].trim()),
        None => (trimmed.to_string(), ""),
    }
}

/// ARC hardware configuration class (`CONFIGURATION_CLASS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HardwareClass {
    System,
    Processor,
    Cache,
    Adapter,
    Controller,
    Peripheral,
    Memory,
}

/// ARC hardware component type (`CONFIGURATION_TYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HardwareType {
    System,
    CentralProcessor,
    AcpiBios,
    PciBus,
    MultiFunctionAdapter,
    DisplayController,
    MonitorPeripheral,
    KeyboardController,
    KeyboardPeripheral,
    PointerController,
    PointerPeripheral,
    DiskController,
    DiskPeripheral,
    FloppyDiskPeripheral,
    SerialController,
    ParallelController,
}

/// Resource attached to a hardware component detected by `NTDETECT.COM`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DetectedResource {
    Irq {
        level: u32,
        vector: u32,
    },
    IoPort {
        start: u16,
        length: u16,
    },
    MemoryRange {
        base: u64,
        length: u64,
    },
    Dma {
        channel: u8,
    },
    DiskGeometry {
        bios_drive: u8,
        cylinders: u32,
        heads: u32,
        sectors_per_track: u32,
        bytes_per_sector: u32,
        mbr_signature: u32,
    },
    AcpiTable {
        rsdp_phys: u64,
        revision: u8,
    },
    PciBusInfo {
        bus_number: u8,
        mechanism: u8,
    },
    DisplayMode {
        width: u32,
        height: u32,
        bpp: u8,
    },
}

/// Node in the `NTDETECT.COM` ARC hardware configuration tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HardwareNode {
    pub class: HardwareClass,
    pub hw_type: HardwareType,
    pub identifier: String,
    pub key: u32,
    pub resources: Vec<DetectedResource>,
    pub children: Vec<HardwareNode>,
}

impl HardwareNode {
    pub fn new(
        class: HardwareClass,
        hw_type: HardwareType,
        identifier: impl Into<String>,
        key: u32,
    ) -> Self {
        Self {
            class,
            hw_type,
            identifier: identifier.into(),
            key,
            resources: Vec::new(),
            children: Vec::new(),
        }
    }

    pub fn with_resource(mut self, res: DetectedResource) -> Self {
        self.resources.push(res);
        self
    }

    pub fn add_child(&mut self, child: HardwareNode) {
        self.children.push(child);
    }

    /// Count this node plus all descendant nodes.
    pub fn total_nodes(&self) -> usize {
        1 + self.children.iter().map(Self::total_nodes).sum::<usize>()
    }

    /// Find all nodes matching a given `HardwareType`.
    pub fn find_by_type(&self, target: HardwareType) -> Vec<&HardwareNode> {
        let mut out = Vec::new();
        self.collect_by_type(target, &mut out);
        out
    }

    fn collect_by_type<'a>(&'a self, target: HardwareType, out: &mut Vec<&'a HardwareNode>) {
        if self.hw_type == target {
            out.push(self);
        }
        for child in &self.children {
            child.collect_by_type(target, out);
        }
    }
}

/// Configuration for building the `NTDETECT.COM` ARC hardware component tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtDetectHardware {
    pub machine_id: String,
    pub cpu_count: u32,
    pub memory_mb: u32,
    pub acpi_enabled: bool,
    pub acpi_rsdp_phys: u64,
    pub pci_bus_count: u8,
    pub display_width: u32,
    pub display_height: u32,
    pub display_bpp: u8,
    pub disks: Vec<DetectedDiskSpec>,
}

/// Disk specification passed into `NtDetectHardware`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedDiskSpec {
    pub bios_drive: u8,
    pub cylinders: u32,
    pub heads: u32,
    pub sectors_per_track: u32,
    pub bytes_per_sector: u32,
    pub mbr_signature: u32,
    pub identifier: String,
}

impl NtDetectHardware {
    /// Standard AT-compatible PC configuration with ACPI, PCI, PS/2 keyboard/mouse, VGA, and one disk.
    pub fn standard_pc() -> Self {
        Self {
            machine_id: "AT/AT COMPATIBLE".to_string(),
            cpu_count: 1,
            memory_mb: 512,
            acpi_enabled: true,
            acpi_rsdp_phys: 0x000E_0000,
            pci_bus_count: 1,
            display_width: 1024,
            display_height: 768,
            display_bpp: 32,
            disks: vec![DetectedDiskSpec {
                bios_drive: 0x80,
                cylinders: 1024,
                heads: 255,
                sectors_per_track: 63,
                bytes_per_sector: 512,
                mbr_signature: 0x5649_4245,
                identifier: "vibeOS-Disk0".to_string(),
            }],
        }
    }

    pub fn with_cpu_count(mut self, cpus: u32) -> Self {
        self.cpu_count = cpus.max(1);
        self
    }

    pub fn with_memory_mb(mut self, mb: u32) -> Self {
        self.memory_mb = mb.max(16);
        self
    }

    pub fn with_acpi(mut self, enabled: bool, rsdp_phys: u64) -> Self {
        self.acpi_enabled = enabled;
        self.acpi_rsdp_phys = rsdp_phys;
        self
    }

    pub fn with_disk(mut self, disk: DetectedDiskSpec) -> Self {
        self.disks.push(disk);
        self
    }

    /// Construct the root ARC `CONFIGURATION_COMPONENT_DATA` tree.
    pub fn build_tree(&self) -> HardwareNode {
        let mut root = HardwareNode::new(
            HardwareClass::System,
            HardwareType::System,
            &self.machine_id,
            0,
        );

        for cpu_idx in 0..self.cpu_count {
            root.add_child(HardwareNode::new(
                HardwareClass::Processor,
                HardwareType::CentralProcessor,
                format!("x86 Family 6 Model 15 Stepping 2 #{cpu_idx}"),
                cpu_idx,
            ));
        }

        let mut mf_adapter = HardwareNode::new(
            HardwareClass::Adapter,
            HardwareType::MultiFunctionAdapter,
            "ISA",
            0,
        );

        if self.acpi_enabled {
            let acpi = HardwareNode::new(
                HardwareClass::Adapter,
                HardwareType::AcpiBios,
                "ACPI BIOS",
                0,
            )
            .with_resource(DetectedResource::AcpiTable {
                rsdp_phys: self.acpi_rsdp_phys,
                revision: 2,
            });
            mf_adapter.add_child(acpi);
        }

        for bus in 0..self.pci_bus_count {
            let pci = HardwareNode::new(
                HardwareClass::Adapter,
                HardwareType::PciBus,
                format!("PCI Bus {bus}"),
                u32::from(bus),
            )
            .with_resource(DetectedResource::PciBusInfo {
                bus_number: bus,
                mechanism: 1,
            });
            mf_adapter.add_child(pci);
        }

        // Keyboard controller + peripheral
        let mut kbd_ctrl = HardwareNode::new(
            HardwareClass::Controller,
            HardwareType::KeyboardController,
            "i8042 Keyboard Controller",
            0,
        )
        .with_resource(DetectedResource::Irq {
            level: 1,
            vector: 1,
        })
        .with_resource(DetectedResource::IoPort {
            start: 0x0060,
            length: 1,
        })
        .with_resource(DetectedResource::IoPort {
            start: 0x0064,
            length: 1,
        });
        kbd_ctrl.add_child(HardwareNode::new(
            HardwareClass::Peripheral,
            HardwareType::KeyboardPeripheral,
            "PCAT_ENHANCED",
            0,
        ));
        mf_adapter.add_child(kbd_ctrl);

        // Pointer (mouse) controller + peripheral
        let mut ptr_ctrl = HardwareNode::new(
            HardwareClass::Controller,
            HardwareType::PointerController,
            "i8042 Pointer Controller",
            0,
        )
        .with_resource(DetectedResource::Irq {
            level: 12,
            vector: 12,
        });
        ptr_ctrl.add_child(HardwareNode::new(
            HardwareClass::Peripheral,
            HardwareType::PointerPeripheral,
            "MICROSOFT PS2 MOUSE",
            0,
        ));
        mf_adapter.add_child(ptr_ctrl);

        // Display controller + monitor
        let mut disp_ctrl = HardwareNode::new(
            HardwareClass::Controller,
            HardwareType::DisplayController,
            "VGA Compatible Display",
            0,
        )
        .with_resource(DetectedResource::MemoryRange {
            base: 0x000A_0000,
            length: 0x0002_0000,
        })
        .with_resource(DetectedResource::DisplayMode {
            width: self.display_width,
            height: self.display_height,
            bpp: self.display_bpp,
        });
        disp_ctrl.add_child(HardwareNode::new(
            HardwareClass::Peripheral,
            HardwareType::MonitorPeripheral,
            "Default Monitor",
            0,
        ));
        mf_adapter.add_child(disp_ctrl);

        // Disk controller + BIOS INT 13h disks
        let mut disk_ctrl = HardwareNode::new(
            HardwareClass::Controller,
            HardwareType::DiskController,
            "BIOS Disk Controller",
            0,
        );
        for (i, disk) in self.disks.iter().enumerate() {
            let node = HardwareNode::new(
                HardwareClass::Peripheral,
                HardwareType::DiskPeripheral,
                &disk.identifier,
                i as u32,
            )
            .with_resource(DetectedResource::DiskGeometry {
                bios_drive: disk.bios_drive,
                cylinders: disk.cylinders,
                heads: disk.heads,
                sectors_per_track: disk.sectors_per_track,
                bytes_per_sector: disk.bytes_per_sector,
                mbr_signature: disk.mbr_signature,
            });
            disk_ctrl.add_child(node);
        }
        mf_adapter.add_child(disk_ctrl);

        root.add_child(mf_adapter);
        root
    }
}

/// Registry `Start` type under `SYSTEM\ControlSet001\Services\<Name>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u32)]
pub enum ServiceStartType {
    Boot = 0,
    System = 1,
    Auto = 2,
    Manual = 3,
    Disabled = 4,
}

impl ServiceStartType {
    pub const fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::Boot),
            1 => Some(Self::System),
            2 => Some(Self::Auto),
            3 => Some(Self::Manual),
            4 => Some(Self::Disabled),
            _ => None,
        }
    }
}

/// Service definition read from `SYSTEM\ControlSet001\Services\<name>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegistryServiceRecord {
    pub name: String,
    pub start: u32,
    pub service_type: u32,
    pub error_control: u32,
    pub group: String,
    pub tag: Option<u32>,
    pub image_path: Option<String>,
}

/// Resolved boot-start driver ready for `NTLDR` to load into memory before Phase 0.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootDriverEntry {
    pub service_name: String,
    pub image_path: String,
    pub group: String,
    pub tag: u32,
    pub error_control: u32,
    pub load_order_index: usize,
}

/// Collects and orders `Start == 0` boot drivers from `SYSTEM\ControlSet001\Services`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BootDriverList {
    pub drivers: Vec<BootDriverEntry>,
}

/// Standard NT `ServiceGroupOrder` list for boot-start drivers.
pub const DEFAULT_SERVICE_GROUP_ORDER: &[&str] = &[
    "System Reserved",
    "Boot Bus Extender",
    "System Bus Extender",
    "SCSI miniport",
    "Port",
    "Primary Disk",
    "SCSI Class",
    "SCSI CDROM Class",
    "FSFilter Infrastructure",
    "FSFilter System",
    "FSFilter Bottom",
    "FSFilter Copy Protection",
    "FSFilter Security Enhancer",
    "Boot File System",
    "Base",
    "Pointer Port",
    "Keyboard Port",
    "Pointer Class",
    "Keyboard Class",
    "Filter",
    "File System",
];

impl BootDriverList {
    /// Collect all services with `start == 0` (`ServiceStartType::Boot`), ordered by
    /// `group_order` (defaulting to `DEFAULT_SERVICE_GROUP_ORDER`) and per-group `tag_orders`.
    pub fn collect(
        services: &[RegistryServiceRecord],
        group_order: Option<&[&str]>,
        tag_orders: &BTreeMap<String, Vec<u32>>,
    ) -> Self {
        let order = group_order.unwrap_or(DEFAULT_SERVICE_GROUP_ORDER);

        let mut boot_services: Vec<&RegistryServiceRecord> = services
            .iter()
            .filter(|s| s.start == ServiceStartType::Boot as u32)
            .collect();

        boot_services.sort_by(|a, b| {
            let ga = group_rank(order, &a.group);
            let gb = group_rank(order, &b.group);
            let ta = tag_rank(tag_orders, &a.group, a.tag);
            let tb = tag_rank(tag_orders, &b.group, b.tag);
            (ga, ta, a.name.to_ascii_lowercase()).cmp(&(gb, tb, b.name.to_ascii_lowercase()))
        });

        let drivers = boot_services
            .into_iter()
            .enumerate()
            .map(|(idx, svc)| {
                let image_path = svc
                    .image_path
                    .clone()
                    .unwrap_or_else(|| format!("System32\\Drivers\\{}.sys", svc.name));
                BootDriverEntry {
                    service_name: svc.name.clone(),
                    image_path,
                    group: svc.group.clone(),
                    tag: svc.tag.unwrap_or(u32::MAX),
                    error_control: svc.error_control,
                    load_order_index: idx,
                }
            })
            .collect();

        Self { drivers }
    }

    /// Standard Windows XP boot-start services from `SYSTEM\ControlSet001\Services`.
    pub fn standard_xp_services() -> Vec<RegistryServiceRecord> {
        vec![
            RegistryServiceRecord {
                name: "ACPI".to_string(),
                start: 0,
                service_type: 1,
                error_control: 1,
                group: "Boot Bus Extender".to_string(),
                tag: Some(1),
                image_path: Some("System32\\Drivers\\ACPI.sys".to_string()),
            },
            RegistryServiceRecord {
                name: "PCI".to_string(),
                start: 0,
                service_type: 1,
                error_control: 3,
                group: "Boot Bus Extender".to_string(),
                tag: Some(2),
                image_path: Some("System32\\Drivers\\pci.sys".to_string()),
            },
            RegistryServiceRecord {
                name: "isapnp".to_string(),
                start: 0,
                service_type: 1,
                error_control: 3,
                group: "Boot Bus Extender".to_string(),
                tag: Some(3),
                image_path: Some("System32\\Drivers\\isapnp.sys".to_string()),
            },
            RegistryServiceRecord {
                name: "atapi".to_string(),
                start: 0,
                service_type: 1,
                error_control: 1,
                group: "SCSI miniport".to_string(),
                tag: Some(1),
                image_path: Some("System32\\Drivers\\atapi.sys".to_string()),
            },
            RegistryServiceRecord {
                name: "Disk".to_string(),
                start: 0,
                service_type: 1,
                error_control: 1,
                group: "SCSI Class".to_string(),
                tag: Some(1),
                image_path: Some("System32\\Drivers\\disk.sys".to_string()),
            },
            RegistryServiceRecord {
                name: "MountMgr".to_string(),
                start: 0,
                service_type: 1,
                error_control: 1,
                group: "System Bus Extender".to_string(),
                tag: Some(1),
                image_path: Some("System32\\Drivers\\MountMgr.sys".to_string()),
            },
            RegistryServiceRecord {
                name: "Ntfs".to_string(),
                start: 0,
                service_type: 2,
                error_control: 1,
                group: "Boot File System".to_string(),
                tag: Some(1),
                image_path: None,
            },
            RegistryServiceRecord {
                name: "KSecDD".to_string(),
                start: 0,
                service_type: 1,
                error_control: 1,
                group: "Base".to_string(),
                tag: Some(1),
                image_path: Some("System32\\Drivers\\KSecDD.sys".to_string()),
            },
            RegistryServiceRecord {
                name: "Beep".to_string(),
                start: 1,
                service_type: 1,
                error_control: 1,
                group: "Base".to_string(),
                tag: Some(2),
                image_path: Some("System32\\Drivers\\beep.sys".to_string()),
            },
            RegistryServiceRecord {
                name: "Spooler".to_string(),
                start: 2,
                service_type: 16,
                error_control: 1,
                group: "SpoolerGroup".to_string(),
                tag: None,
                image_path: Some("%SystemRoot%\\system32\\spoolsv.exe".to_string()),
            },
        ]
    }
}

fn group_rank(order: &[&str], group: &str) -> usize {
    order
        .iter()
        .position(|g| g.eq_ignore_ascii_case(group))
        .unwrap_or(order.len())
}

fn tag_rank(tag_orders: &BTreeMap<String, Vec<u32>>, group: &str, tag: Option<u32>) -> (usize, u32) {
    let raw_tag = tag.unwrap_or(u32::MAX);
    if let Some(list) = tag_orders.get(group) {
        let pos = list
            .iter()
            .position(|&t| t == raw_tag)
            .unwrap_or(list.len());
        (pos, raw_tag)
    } else {
        (0, raw_tag)
    }
}

/// Complete NTLDR boot plan combining `boot.ini`, `NTDETECT.COM`, and boot-start drivers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtldrBootPlan {
    pub boot_ini: BootIni,
    pub selected_entry: BootIniEntry,
    pub kernel_image: String,
    pub hal_image: String,
    pub hardware_tree: HardwareNode,
    pub boot_drivers: BootDriverList,
}

impl NtldrBootPlan {
    /// Build an NTLDR boot plan from `boot.ini`, hardware config, and `SYSTEM` services.
    pub fn build(
        boot_ini: BootIni,
        hardware: &NtDetectHardware,
        services: &[RegistryServiceRecord],
    ) -> Option<Self> {
        let selected_entry = boot_ini.default_entry()?.clone();
        let kernel_image = selected_entry
            .flags
            .kernel
            .clone()
            .unwrap_or_else(|| "ntoskrnl.exe".to_string());
        let hal_image = selected_entry.flags.hal.clone().unwrap_or_else(|| {
            if hardware.acpi_enabled {
                if hardware.cpu_count > 1 {
                    "halmacpi.dll".to_string()
                } else {
                    "halaacpi.dll".to_string()
                }
            } else {
                "hal.dll".to_string()
            }
        });
        let hardware_tree = hardware.build_tree();
        let boot_drivers = BootDriverList::collect(services, None, &BTreeMap::new());

        Some(Self {
            boot_ini,
            selected_entry,
            kernel_image,
            hal_image,
            hardware_tree,
            boot_drivers,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_arc_path_multi_scsi_and_signature() {
        let multi = ArcPath::parse("multi(0)disk(0)rdisk(0)partition(1)\\WINDOWS").unwrap();
        assert_eq!(multi.adapter, ArcAdapterKind::Multi(0));
        assert_eq!(multi.disk, 0);
        assert_eq!(multi.rdisk, 0);
        assert_eq!(multi.partition, 1);
        assert_eq!(multi.directory, "\\WINDOWS");
        assert_eq!(
            multi.to_string(),
            "multi(0)disk(0)rdisk(0)partition(1)\\WINDOWS"
        );

        let scsi = ArcPath::parse("scsi(1)disk(2)rdisk(0)partition(3)\\WINNT").unwrap();
        assert_eq!(scsi.adapter, ArcAdapterKind::Scsi(1));
        assert_eq!(scsi.disk, 2);
        assert_eq!(scsi.partition, 3);

        let sig = ArcPath::parse("signature(deadbeef)disk(0)rdisk(1)partition(2)\\XP").unwrap();
        assert_eq!(sig.adapter, ArcAdapterKind::Signature(0xdead_beef));
        assert_eq!(sig.rdisk, 1);
        assert_eq!(
            sig.to_string(),
            "signature(deadbeef)disk(0)rdisk(1)partition(2)\\XP"
        );
    }

    #[test]
    fn parse_full_boot_ini_with_all_flags() {
        let sample = "\
; Windows XP boot configuration
[boot loader]
timeout=15
default=multi(0)disk(0)rdisk(0)partition(1)\\WINDOWS
[operating systems]
multi(0)disk(0)rdisk(0)partition(1)\\WINDOWS=\"Microsoft Windows XP Professional\" /fastdetect /noexecute=optin /numproc=2 /maxmem=1024 /sos /noguiboot /safeboot:minimal
multi(0)disk(0)rdisk(0)partition(2)\\WINNT=\"Windows 2000 Server\" /fastdetect /safeboot:network /hal=halacpi.dll /kernel=ntkrnlmp.exe
";
        let ini = BootIni::parse(sample).unwrap();
        assert_eq!(ini.timeout, 15);
        assert_eq!(
            ini.default_path,
            "multi(0)disk(0)rdisk(0)partition(1)\\WINDOWS"
        );
        assert_eq!(ini.entries.len(), 2);

        let xp = ini.default_entry().unwrap();
        assert_eq!(xp.title, "Microsoft Windows XP Professional");
        assert!(xp.flags.fastdetect);
        assert_eq!(xp.flags.noexecute, Some(NoExecutePolicy::OptIn));
        assert_eq!(xp.flags.numproc, Some(2));
        assert_eq!(xp.flags.maxmem, Some(1024));
        assert!(xp.flags.sos);
        assert!(xp.flags.noguiboot);
        assert_eq!(xp.flags.safeboot, Some(SafeBootMode::Minimal));

        let w2k = &ini.entries[1];
        assert_eq!(w2k.flags.safeboot, Some(SafeBootMode::Network));
        assert_eq!(w2k.flags.hal.as_deref(), Some("halacpi.dll"));
        assert_eq!(w2k.flags.kernel.as_deref(), Some("ntkrnlmp.exe"));

        // Round-trip serialization
        let serialized = ini.to_ini_string();
        let reparsed = BootIni::parse(&serialized).unwrap();
        assert_eq!(reparsed, ini);
    }

    #[test]
    fn ntdetect_hardware_tree_contains_expected_devices() {
        let hw = NtDetectHardware::standard_pc()
            .with_cpu_count(2)
            .with_memory_mb(1024);
        let tree = hw.build_tree();

        assert_eq!(tree.find_by_type(HardwareType::CentralProcessor).len(), 2);
        assert_eq!(tree.find_by_type(HardwareType::AcpiBios).len(), 1);
        assert_eq!(tree.find_by_type(HardwareType::PciBus).len(), 1);
        assert_eq!(tree.find_by_type(HardwareType::KeyboardPeripheral).len(), 1);
        assert_eq!(tree.find_by_type(HardwareType::PointerPeripheral).len(), 1);
        assert_eq!(tree.find_by_type(HardwareType::DisplayController).len(), 1);
        assert_eq!(tree.find_by_type(HardwareType::DiskPeripheral).len(), 1);
        assert!(tree.total_nodes() >= 12);
    }

    #[test]
    fn boot_driver_list_filters_start_zero_and_sorts_by_group_and_tag() {
        let services = BootDriverList::standard_xp_services();
        let collected = BootDriverList::collect(&services, None, &BTreeMap::new());

        // Beep (Start=1) and Spooler (Start=2) must be excluded.
        assert_eq!(collected.drivers.len(), 8);
        assert!(collected.drivers.iter().all(|d| d.service_name != "Beep"));
        assert!(collected.drivers.iter().all(|d| d.service_name != "Spooler"));

        // Boot Bus Extender (ACPI, PCI, isapnp) must precede System Bus Extender (MountMgr),
        // SCSI miniport (atapi), SCSI Class (Disk), Boot File System (Ntfs), and Base (KSecDD).
        let names: Vec<&str> = collected
            .drivers
            .iter()
            .map(|d| d.service_name.as_str())
            .collect();
        assert_eq!(
            names,
            vec![
                "ACPI", "PCI", "isapnp", "MountMgr", "atapi", "Disk", "Ntfs", "KSecDD"
            ]
        );

        // Ntfs had no explicit ImagePath so it gets System32\Drivers\Ntfs.sys.
        let ntfs = collected
            .drivers
            .iter()
            .find(|d| d.service_name == "Ntfs")
            .unwrap();
        assert_eq!(ntfs.image_path, "System32\\Drivers\\Ntfs.sys");
    }

    #[test]
    fn ntldr_boot_plan_selects_smp_acpi_hal() {
        let ini = BootIni::default_xp();
        let hw = NtDetectHardware::standard_pc().with_cpu_count(4);
        let services = BootDriverList::standard_xp_services();
        let plan = NtldrBootPlan::build(ini, &hw, &services).unwrap();

        assert_eq!(plan.kernel_image, "ntoskrnl.exe");
        assert_eq!(plan.hal_image, "halmacpi.dll");
        assert_eq!(plan.boot_drivers.drivers.len(), 8);
    }
}
