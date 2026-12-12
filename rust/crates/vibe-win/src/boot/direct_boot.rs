//! NT Direct Boot (`boot.ini`, NTDETECT hardware tree, and `LOADER_PARAMETER_BLOCK`).
//!
//! Pure-Rust metadata layer for NTLDR / Direct Boot: parses `boot.ini` ARC paths
//! and kernel load switches (`/PAE`, `/KERNEL=`, `/HAL=`, `/3GB`, `/NUMPROC=`,
//! `/FASTDETECT`), constructs the `NtDetectHardwareTree` configuration hierarchy,
//! and builds a `LoaderParameterBlock` descriptor for `KiSystemStartup`.

use super::WindowsEra;

pub const KSEG0_BASE: u32 = 0x8000_0000;
pub const KIP0PCR_ADDRESS: u32 = 0xffdf_f000;
pub const KI_USER_SHARED_DATA: u32 = 0xffdf_0000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArcPath {
    pub raw: String,
    pub bus_type: String,
    pub bus_ordinal: u32,
    pub disk_ordinal: u32,
    pub rdisk_ordinal: Option<u32>,
    pub partition_ordinal: u32,
    pub system_path: String,
}

impl ArcPath {
    /// Parses an NT ARC path such as `multi(0)disk(0)rdisk(0)partition(1)\WINDOWS`.
    pub fn parse(input: &str) -> Result<Self, String> {
        let trimmed = input.trim();
        if trimmed.is_empty() {
            return Err("empty ARC path".to_string());
        }
        let (arc_part, system_path) = match trimmed.find('\\') {
            Some(idx) => (&trimmed[..idx], trimmed[idx..].to_string()),
            None => (trimmed, String::new()),
        };

        let mut bus_type = String::new();
        let mut bus_ordinal = 0u32;
        let mut disk_ordinal = 0u32;
        let mut rdisk_ordinal = None;
        let mut partition_ordinal = 0u32;
        let mut found_partition = false;

        let mut rest = arc_part;
        while !rest.is_empty() {
            let open = rest
                .find('(')
                .ok_or_else(|| format!("malformed ARC segment: {}", rest))?;
            let close = rest[open + 1..]
                .find(')')
                .map(|i| open + 1 + i)
                .ok_or_else(|| format!("unclosed parenthesis in ARC path: {}", rest))?;
            let key = rest[..open].trim().to_ascii_lowercase();
            let val_str = rest[open + 1..close].trim();
            let val: u32 = val_str
                .parse()
                .map_err(|_| format!("invalid ARC ordinal '{}' for {}", val_str, key))?;
            match key.as_str() {
                "multi" | "scsi" | "signature" => {
                    bus_type = key;
                    bus_ordinal = val;
                }
                "disk" => disk_ordinal = val,
                "rdisk" => rdisk_ordinal = Some(val),
                "partition" => {
                    partition_ordinal = val;
                    found_partition = true;
                }
                _ => return Err(format!("unknown ARC key '{}'", key)),
            }
            rest = &rest[close + 1..];
        }

        if bus_type.is_empty() || !found_partition {
            return Err(format!("incomplete ARC path '{}'", trimmed));
        }

        Ok(Self {
            raw: trimmed.to_string(),
            bus_type,
            bus_ordinal,
            disk_ordinal,
            rdisk_ordinal,
            partition_ordinal,
            system_path,
        })
    }

    pub fn device_prefix(&self) -> String {
        match self.rdisk_ordinal {
            Some(rdisk) => format!(
                "{}({})disk({})rdisk({})partition({})",
                self.bus_type, self.bus_ordinal, self.disk_ordinal, rdisk, self.partition_ordinal
            ),
            None => format!(
                "{}({})disk({})partition({})",
                self.bus_type, self.bus_ordinal, self.disk_ordinal, self.partition_ordinal
            ),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BootOptions {
    pub pae: bool,
    pub no_execute: Option<String>,
    pub kernel: Option<String>,
    pub hal: Option<String>,
    pub three_gb: bool,
    pub num_proc: Option<u32>,
    pub fast_detect: bool,
    pub safe_boot: Option<String>,
    pub sos: bool,
    pub debug: bool,
    pub raw_switches: Vec<String>,
}

impl BootOptions {
    pub fn parse(switches: &str) -> Self {
        let mut opts = Self::default();
        for token in switches.split_whitespace() {
            let trimmed = token.trim();
            if trimmed.is_empty() {
                continue;
            }
            opts.raw_switches.push(trimmed.to_string());
            let clean = trimmed.trim_start_matches('/');
            let (name, value) = match clean.find(|c| c == '=' || c == ':') {
                Some(idx) => (&clean[..idx], Some(&clean[idx + 1..])),
                None => (clean, None),
            };
            match name.to_ascii_uppercase().as_str() {
                "PAE" => opts.pae = true,
                "NOPAE" => opts.pae = false,
                "3GB" => opts.three_gb = true,
                "FASTDETECT" => opts.fast_detect = true,
                "SOS" => opts.sos = true,
                "DEBUG" => opts.debug = true,
                "KERNEL" => {
                    if let Some(v) = value {
                        if !v.is_empty() {
                            opts.kernel = Some(v.to_string());
                        }
                    }
                }
                "HAL" => {
                    if let Some(v) = value {
                        if !v.is_empty() {
                            opts.hal = Some(v.to_string());
                        }
                    }
                }
                "NUMPROC" => {
                    if let Some(v) = value {
                        if let Ok(n) = v.parse::<u32>() {
                            if n > 0 {
                                opts.num_proc = Some(n);
                            }
                        }
                    }
                }
                "NOEXECUTE" => {
                    let mode = value.unwrap_or("OptIn").to_string();
                    opts.no_execute = Some(mode);
                    opts.pae = true;
                }
                "SAFEBOOT" => {
                    opts.safe_boot = Some(value.unwrap_or("MINIMAL").to_string());
                }
                _ => {}
            }
        }
        opts
    }

    pub fn format_load_options(&self) -> String {
        self.raw_switches.join(" ")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootIniEntry {
    pub arc_path: ArcPath,
    pub description: String,
    pub options: BootOptions,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootIni {
    pub timeout_secs: u32,
    pub default_arc_path: String,
    pub entries: Vec<BootIniEntry>,
}

impl BootIni {
    pub fn parse(content: &str) -> Result<Self, String> {
        let mut section = String::new();
        let mut timeout_secs = 30u32;
        let mut default_arc_path = String::new();
        let mut entries = Vec::new();

        for raw_line in content.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                section = line[1..line.len() - 1].trim().to_ascii_lowercase();
                continue;
            }
            let Some((lhs, rhs)) = line.split_once('=') else {
                continue;
            };
            let key = lhs.trim();
            let val = rhs.trim();
            match section.as_str() {
                "boot loader" => {
                    if key.eq_ignore_ascii_case("timeout") {
                        if let Ok(t) = val.parse::<u32>() {
                            timeout_secs = t;
                        }
                    } else if key.eq_ignore_ascii_case("default") {
                        default_arc_path = val.to_string();
                    }
                }
                "operating systems" => {
                    let arc_path = ArcPath::parse(key)?;
                    let (description, switch_str) = if let Some(stripped) = val.strip_prefix('"') {
                        match stripped.find('"') {
                            Some(end_quote) => (
                                stripped[..end_quote].to_string(),
                                stripped[end_quote + 1..].trim(),
                            ),
                            None => (stripped.to_string(), ""),
                        }
                    } else {
                        match val.find('/') {
                            Some(idx) => (val[..idx].trim().to_string(), val[idx..].trim()),
                            None => (val.to_string(), ""),
                        }
                    };
                    entries.push(BootIniEntry {
                        arc_path,
                        description,
                        options: BootOptions::parse(switch_str),
                    });
                }
                _ => {}
            }
        }

        if entries.is_empty() {
            return Err("boot.ini has no [operating systems] entries".to_string());
        }
        if default_arc_path.is_empty() {
            default_arc_path = entries[0].arc_path.raw.clone();
        }

        Ok(Self {
            timeout_secs,
            default_arc_path,
            entries,
        })
    }

    pub fn default_entry(&self) -> Option<&BootIniEntry> {
        self.entries
            .iter()
            .find(|e| e.arc_path.raw.eq_ignore_ascii_case(&self.default_arc_path))
            .or_else(|| self.entries.first())
    }

    pub fn default_for_era(era: WindowsEra) -> Self {
        let sys_dir = match era {
            WindowsEra::WinNt351 | WindowsEra::WinNt4 | WindowsEra::Win2k => "\\WINNT",
            WindowsEra::ReactOs => "\\ReactOS",
            _ => "\\WINDOWS",
        };
        let switches = match era {
            WindowsEra::WinNt351 | WindowsEra::WinNt4 => "",
            WindowsEra::Win2k => "/fastdetect",
            _ => "/noexecute=optin /fastdetect",
        };
        let text = format!(
            "[boot loader]\ntimeout=5\ndefault=multi(0)disk(0)rdisk(0)partition(1){dir}\n[operating systems]\nmulti(0)disk(0)rdisk(0)partition(1){dir}=\"{name}\" {sw}\n",
            dir = sys_dir,
            name = era.display_name(),
            sw = switches,
        );
        Self::parse(&text).expect("generated default boot.ini is valid")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum ConfigurationClass {
    System = 0,
    Processor = 1,
    Cache = 2,
    Adapter = 3,
    Controller = 4,
    Peripheral = 5,
    Memory = 6,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum ConfigurationType {
    ArcSystem = 0,
    MultiFunctionAdapter = 12,
    DiskController = 13,
    DisplayController = 14,
    SerialController = 17,
    PointerController = 21,
    KeyboardController = 22,
    OtherController = 24,
    DiskPeripheral = 25,
    FloppyDiskPeripheral = 26,
    MonitorPeripheral = 30,
    PointerPeripheral = 31,
    KeyboardPeripheral = 32,
    RealModeIrqRoutingTable = 39,
}

pub const IDENT_FLAG_REMOVABLE: u32 = 0x04;
pub const IDENT_FLAG_CONSOLE_IN: u32 = 0x08;
pub const IDENT_FLAG_CONSOLE_OUT: u32 = 0x10;
pub const IDENT_FLAG_INPUT: u32 = 0x20;
pub const IDENT_FLAG_OUTPUT: u32 = 0x40;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HardwareResource {
    Port { start: u32, length: u32 },
    Interrupt { level: u32, vector: u32 },
    Dma { channel: u32 },
    Memory { base: u64, length: u64 },
    DeviceSpecific { label: String, data: Vec<u8> },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HardwareComponent {
    pub class: ConfigurationClass,
    pub component_type: ConfigurationType,
    pub flags: u32,
    pub key: u32,
    pub identifier: String,
    pub resources: Vec<HardwareResource>,
    pub children: Vec<HardwareComponent>,
}

impl HardwareComponent {
    pub fn node_count(&self) -> usize {
        1 + self.children.iter().map(Self::node_count).sum::<usize>()
    }

    pub fn find_by_type(&self, target: ConfigurationType, out: &mut Vec<String>) {
        if self.component_type == target {
            out.push(self.identifier.clone());
        }
        for child in &self.children {
            child.find_by_type(target, out);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BiosDiskDescriptor {
    pub drive: u8,
    pub arc_name: String,
    pub signature: u32,
    pub checksum: u32,
    pub valid_partition_table: bool,
    pub cylinders: u32,
    pub heads: u32,
    pub sectors_per_track: u32,
}

impl BiosDiskDescriptor {
    pub fn primary_default() -> Self {
        Self {
            drive: 0x80,
            arc_name: "multi(0)disk(0)rdisk(0)".to_string(),
            signature: 0x5649_4245,
            checksum: 0x1a2b_3c4d,
            valid_partition_table: true,
            cylinders: 1024,
            heads: 255,
            sectors_per_track: 63,
        }
    }

    pub fn nt_disk_identifier(&self) -> String {
        format!("{:08x}-{:08x}-A", self.checksum, self.signature)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtDetectHardwareTree {
    pub root: HardwareComponent,
    pub nt_major: u16,
    pub nt_minor: u16,
    pub fast_detect: bool,
    pub acpi_enabled: bool,
    pub pci_enabled: bool,
}

impl NtDetectHardwareTree {
    pub fn build_default(
        nt_major: u16,
        nt_minor: u16,
        fast_detect: bool,
        disks: &[BiosDiskDescriptor],
    ) -> Self {
        let nt5 = nt_major >= 5;

        let mut isa_children = Vec::new();

        // 8042 keyboard controller + PC/AT enhanced keyboard peripheral.
        isa_children.push(HardwareComponent {
            class: ConfigurationClass::Controller,
            component_type: ConfigurationType::KeyboardController,
            flags: IDENT_FLAG_CONSOLE_IN | IDENT_FLAG_INPUT,
            key: 0,
            identifier: "I8042_KEYBOARD".to_string(),
            resources: vec![
                HardwareResource::Port { start: 0x60, length: 1 },
                HardwareResource::Port { start: 0x64, length: 1 },
                HardwareResource::Interrupt { level: 1, vector: 1 },
            ],
            children: vec![HardwareComponent {
                class: ConfigurationClass::Peripheral,
                component_type: ConfigurationType::KeyboardPeripheral,
                flags: IDENT_FLAG_CONSOLE_IN | IDENT_FLAG_INPUT,
                key: 0,
                identifier: "PCAT_ENHANCED".to_string(),
                resources: Vec::new(),
                children: Vec::new(),
            }],
        });

        // PS/2 pointer controller + mouse peripheral.
        isa_children.push(HardwareComponent {
            class: ConfigurationClass::Controller,
            component_type: ConfigurationType::PointerController,
            flags: IDENT_FLAG_INPUT,
            key: 0,
            identifier: "PS2_POINTER".to_string(),
            resources: vec![HardwareResource::Interrupt { level: 12, vector: 12 }],
            children: vec![HardwareComponent {
                class: ConfigurationClass::Peripheral,
                component_type: ConfigurationType::PointerPeripheral,
                flags: IDENT_FLAG_INPUT,
                key: 0,
                identifier: "MICROSOFT PS2 MOUSE".to_string(),
                resources: Vec::new(),
                children: Vec::new(),
            }],
        });

        // COM1 serial controller (skips serial mouse probe when /FASTDETECT is set).
        let serial_children = if fast_detect {
            Vec::new()
        } else {
            vec![HardwareComponent {
                class: ConfigurationClass::Peripheral,
                component_type: ConfigurationType::PointerPeripheral,
                flags: IDENT_FLAG_INPUT,
                key: 0,
                identifier: "MICROSOFT SERIAL MOUSE".to_string(),
                resources: Vec::new(),
                children: Vec::new(),
            }]
        };
        isa_children.push(HardwareComponent {
            class: ConfigurationClass::Controller,
            component_type: ConfigurationType::SerialController,
            flags: IDENT_FLAG_CONSOLE_IN | IDENT_FLAG_CONSOLE_OUT | IDENT_FLAG_INPUT | IDENT_FLAG_OUTPUT,
            key: 0,
            identifier: "COM1".to_string(),
            resources: vec![
                HardwareResource::Port { start: 0x3f8, length: 7 },
                HardwareResource::Interrupt { level: 4, vector: 4 },
            ],
            children: serial_children,
        });

        // VGA display controller + monitor peripheral.
        isa_children.push(HardwareComponent {
            class: ConfigurationClass::Controller,
            component_type: ConfigurationType::DisplayController,
            flags: IDENT_FLAG_CONSOLE_OUT | IDENT_FLAG_OUTPUT,
            key: 0,
            identifier: "VGA".to_string(),
            resources: vec![
                HardwareResource::Port { start: 0x3b0, length: 0x30 },
                HardwareResource::Memory { base: 0xa0000, length: 0x20000 },
            ],
            children: vec![HardwareComponent {
                class: ConfigurationClass::Peripheral,
                component_type: ConfigurationType::MonitorPeripheral,
                flags: IDENT_FLAG_CONSOLE_OUT | IDENT_FLAG_OUTPUT,
                key: 0,
                identifier: "VIBEOS_VBE_MONITOR".to_string(),
                resources: Vec::new(),
                children: Vec::new(),
            }],
        });

        // Floppy disk controller + drive A:.
        isa_children.push(HardwareComponent {
            class: ConfigurationClass::Controller,
            component_type: ConfigurationType::DiskController,
            flags: IDENT_FLAG_INPUT | IDENT_FLAG_OUTPUT,
            key: 0,
            identifier: "FLOPPY_CONTROLLER".to_string(),
            resources: vec![
                HardwareResource::Port { start: 0x3f0, length: 8 },
                HardwareResource::Interrupt { level: 6, vector: 6 },
                HardwareResource::Dma { channel: 2 },
            ],
            children: vec![HardwareComponent {
                class: ConfigurationClass::Peripheral,
                component_type: ConfigurationType::FloppyDiskPeripheral,
                flags: IDENT_FLAG_REMOVABLE | IDENT_FLAG_INPUT | IDENT_FLAG_OUTPUT,
                key: 0,
                identifier: "FLOPPY1".to_string(),
                resources: Vec::new(),
                children: Vec::new(),
            }],
        });

        // IDE/BIOS hard disk controller + BIOS disk peripherals.
        let disk_peripherals: Vec<HardwareComponent> = disks
            .iter()
            .enumerate()
            .map(|(idx, d)| HardwareComponent {
                class: ConfigurationClass::Peripheral,
                component_type: ConfigurationType::DiskPeripheral,
                flags: IDENT_FLAG_INPUT | IDENT_FLAG_OUTPUT,
                key: idx as u32,
                identifier: d.nt_disk_identifier(),
                resources: Vec::new(),
                children: Vec::new(),
            })
            .collect();
        isa_children.push(HardwareComponent {
            class: ConfigurationClass::Controller,
            component_type: ConfigurationType::DiskController,
            flags: IDENT_FLAG_INPUT | IDENT_FLAG_OUTPUT,
            key: 1,
            identifier: "ATAPI_IDE".to_string(),
            resources: vec![
                HardwareResource::Port { start: 0x1f0, length: 8 },
                HardwareResource::Interrupt { level: 14, vector: 14 },
            ],
            children: disk_peripherals,
        });

        let mut system_children = Vec::new();

        // PCI bus adapter.
        let mut pci_children = Vec::new();
        if nt5 {
            pci_children.push(HardwareComponent {
                class: ConfigurationClass::Peripheral,
                component_type: ConfigurationType::RealModeIrqRoutingTable,
                flags: 0,
                key: 0,
                identifier: "PCI_IRQ_ROUTING_TABLE".to_string(),
                resources: vec![HardwareResource::DeviceSpecific {
                    label: "$PIR".to_string(),
                    data: b"$PIR".to_vec(),
                }],
                children: Vec::new(),
            });
        }
        system_children.push(HardwareComponent {
            class: ConfigurationClass::Adapter,
            component_type: ConfigurationType::MultiFunctionAdapter,
            flags: 0,
            key: 0,
            identifier: "PCI".to_string(),
            resources: Vec::new(),
            children: pci_children,
        });

        // ACPI BIOS adapter on NT 5.x+.
        if nt5 {
            system_children.push(HardwareComponent {
                class: ConfigurationClass::Adapter,
                component_type: ConfigurationType::MultiFunctionAdapter,
                flags: 0,
                key: 1,
                identifier: "ACPI BIOS".to_string(),
                resources: vec![HardwareResource::DeviceSpecific {
                    label: "RSDT+E820".to_string(),
                    data: b"RSDT".to_vec(),
                }],
                children: Vec::new(),
            });
        }

        // ISA bus adapter.
        system_children.push(HardwareComponent {
            class: ConfigurationClass::Adapter,
            component_type: ConfigurationType::MultiFunctionAdapter,
            flags: 0,
            key: if nt5 { 2 } else { 1 },
            identifier: "ISA".to_string(),
            resources: Vec::new(),
            children: isa_children,
        });

        let root = HardwareComponent {
            class: ConfigurationClass::System,
            component_type: ConfigurationType::ArcSystem,
            flags: 0,
            key: 0,
            identifier: "AT/AT COMPATIBLE".to_string(),
            resources: Vec::new(),
            children: system_children,
        };

        Self {
            root,
            nt_major,
            nt_minor,
            fast_detect,
            acpi_enabled: nt5,
            pci_enabled: true,
        }
    }

    pub fn node_count(&self) -> usize {
        self.root.node_count()
    }

    pub fn find_by_type(&self, target: ConfigurationType) -> Vec<String> {
        let mut out = Vec::new();
        self.root.find_by_type(target, &mut out);
        out
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum MemoryDescriptorType {
    LoaderFree = 2,
    LoaderFirmwareTemporary = 5,
    LoaderFirmwarePermanent = 6,
    LoaderOsloaderHeap = 7,
    LoaderSystemCode = 9,
    LoaderHalCode = 10,
    LoaderBootDriver = 11,
    LoaderStartupPcrPage = 17,
    LoaderRegistryData = 19,
    LoaderMemoryData = 20,
    LoaderNlsData = 21,
    LoaderSpecialMemory = 22,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryDescriptor {
    pub base_page: u32,
    pub page_count: u32,
    pub memory_type: MemoryDescriptorType,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootDriverDescriptor {
    pub service_name: String,
    pub image_path: String,
    pub group: String,
    pub tag: u32,
    pub error_control: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoaderParameterBlock {
    pub nt_major: u16,
    pub nt_minor: u16,
    pub arc_boot_device: String,
    pub arc_hal_device: String,
    pub nt_boot_path: String,
    pub nt_hal_path: String,
    pub load_options: String,
    pub kernel_image: String,
    pub hal_image: String,
    pub pae_enabled: bool,
    pub three_gb_enabled: bool,
    pub num_proc: u32,
    pub kseg0_base: u32,
    pub pcr_address: u32,
    pub user_shared_data: u32,
    pub memory_descriptors: Vec<MemoryDescriptor>,
    pub boot_drivers: Vec<BootDriverDescriptor>,
    pub hardware_tree: NtDetectHardwareTree,
    pub disks: Vec<BiosDiskDescriptor>,
    pub nls_ansi: String,
    pub nls_oem: String,
    pub nls_unicode: String,
}

impl LoaderParameterBlock {
    pub fn from_boot_ini(
        era: WindowsEra,
        boot_ini: &BootIni,
        ram_mb: u32,
        default_cpus: u32,
    ) -> Result<Self, String> {
        let entry = boot_ini
            .default_entry()
            .ok_or_else(|| "no boot entry found in boot.ini".to_string())?;
        let (nt_major, nt_minor) = era.nt_version();
        let pae_enabled = entry.options.pae;
        let kernel_image = entry.options.kernel.clone().unwrap_or_else(|| {
            if pae_enabled {
                "ntkrnlpa.exe".to_string()
            } else {
                "ntoskrnl.exe".to_string()
            }
        });
        let hal_image = entry.options.hal.clone().unwrap_or_else(|| {
            if nt_major >= 5 {
                "halacpi.dll".to_string()
            } else {
                "hal.dll".to_string()
            }
        });
        let num_proc = entry.options.num_proc.unwrap_or(default_cpus.max(1));

        let disks = vec![BiosDiskDescriptor::primary_default()];
        let hardware_tree =
            NtDetectHardwareTree::build_default(nt_major, nt_minor, entry.options.fast_detect, &disks);

        let total_pages = ram_mb.max(32).saturating_mul(256);
        let free_high_pages = total_pages.saturating_sub(0x400);
        let memory_descriptors = vec![
            MemoryDescriptor {
                base_page: 0x0,
                page_count: 1,
                memory_type: MemoryDescriptorType::LoaderFirmwarePermanent,
            },
            MemoryDescriptor {
                base_page: 0x1,
                page_count: 0x9e,
                memory_type: MemoryDescriptorType::LoaderFree,
            },
            MemoryDescriptor {
                base_page: 0x100,
                page_count: 0x200,
                memory_type: MemoryDescriptorType::LoaderSystemCode,
            },
            MemoryDescriptor {
                base_page: 0x300,
                page_count: 0x40,
                memory_type: MemoryDescriptorType::LoaderHalCode,
            },
            MemoryDescriptor {
                base_page: 0x340,
                page_count: 0x80,
                memory_type: MemoryDescriptorType::LoaderRegistryData,
            },
            MemoryDescriptor {
                base_page: 0x3c0,
                page_count: 0x40,
                memory_type: MemoryDescriptorType::LoaderNlsData,
            },
            MemoryDescriptor {
                base_page: 0x400,
                page_count: free_high_pages,
                memory_type: MemoryDescriptorType::LoaderFree,
            },
        ];

        let boot_drivers = vec![
            BootDriverDescriptor {
                service_name: "ACPI".to_string(),
                image_path: "System32\\Drivers\\acpi.sys".to_string(),
                group: "Boot Bus Extender".to_string(),
                tag: 1,
                error_control: 3,
            },
            BootDriverDescriptor {
                service_name: "pci".to_string(),
                image_path: "System32\\Drivers\\pci.sys".to_string(),
                group: "Boot Bus Extender".to_string(),
                tag: 2,
                error_control: 3,
            },
            BootDriverDescriptor {
                service_name: "atapi".to_string(),
                image_path: "System32\\Drivers\\atapi.sys".to_string(),
                group: "SCSI miniport".to_string(),
                tag: 1,
                error_control: 1,
            },
            BootDriverDescriptor {
                service_name: "Disk".to_string(),
                image_path: "System32\\Drivers\\disk.sys".to_string(),
                group: "SCSI Class".to_string(),
                tag: 1,
                error_control: 1,
            },
            BootDriverDescriptor {
                service_name: "Ntfs".to_string(),
                image_path: "System32\\Drivers\\ntfs.sys".to_string(),
                group: "Boot File System".to_string(),
                tag: 1,
                error_control: 1,
            },
        ];

        let mut nt_boot_path = entry.arc_path.system_path.clone();
        if !nt_boot_path.ends_with('\\') {
            nt_boot_path.push('\\');
        }

        Ok(Self {
            nt_major,
            nt_minor,
            arc_boot_device: entry.arc_path.device_prefix(),
            arc_hal_device: entry.arc_path.device_prefix(),
            nt_boot_path,
            nt_hal_path: "\\".to_string(),
            load_options: entry.options.format_load_options(),
            kernel_image,
            hal_image,
            pae_enabled,
            three_gb_enabled: entry.options.three_gb,
            num_proc,
            kseg0_base: KSEG0_BASE,
            pcr_address: KIP0PCR_ADDRESS,
            user_shared_data: KI_USER_SHARED_DATA,
            memory_descriptors,
            boot_drivers,
            hardware_tree,
            disks,
            nls_ansi: "c_1252.nls".to_string(),
            nls_oem: "c_437.nls".to_string(),
            nls_unicode: "l_intl.nls".to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boot_ini_parses_arc_path_and_all_switches() {
        let ini = r#"
[boot loader]
timeout=10
default=multi(0)disk(0)rdisk(0)partition(1)\WINDOWS
[operating systems]
multi(0)disk(0)rdisk(0)partition(1)\WINDOWS="Microsoft Windows XP Professional" /PAE /3GB /NUMPROC=4 /KERNEL=ntkrnlmp.exe /HAL=halmacpi.dll /FASTDETECT
"#;
        let parsed = BootIni::parse(ini).expect("parse boot.ini");
        assert_eq!(parsed.timeout_secs, 10);
        let entry = parsed.default_entry().expect("default entry");
        assert_eq!(entry.arc_path.bus_type, "multi");
        assert_eq!(entry.arc_path.rdisk_ordinal, Some(0));
        assert_eq!(entry.arc_path.partition_ordinal, 1);
        assert_eq!(entry.arc_path.system_path, "\\WINDOWS");
        assert_eq!(entry.description, "Microsoft Windows XP Professional");
        assert!(entry.options.pae);
        assert!(entry.options.three_gb);
        assert_eq!(entry.options.num_proc, Some(4));
        assert_eq!(entry.options.kernel.as_deref(), Some("ntkrnlmp.exe"));
        assert_eq!(entry.options.hal.as_deref(), Some("halmacpi.dll"));
        assert!(entry.options.fast_detect);
    }

    #[test]
    fn ntdetect_tree_contains_pci_isa_acpi_input_video_and_disks() {
        let disks = vec![BiosDiskDescriptor::primary_default()];
        let tree = NtDetectHardwareTree::build_default(5, 1, false, &disks);
        assert!(tree.acpi_enabled);
        assert!(tree.pci_enabled);
        assert!(tree.node_count() >= 14);
        assert!(tree
            .find_by_type(ConfigurationType::KeyboardPeripheral)
            .contains(&"PCAT_ENHANCED".to_string()));
        assert!(tree
            .find_by_type(ConfigurationType::PointerPeripheral)
            .contains(&"MICROSOFT SERIAL MOUSE".to_string()));
        assert!(tree
            .find_by_type(ConfigurationType::DisplayController)
            .contains(&"VGA".to_string()));
        assert_eq!(tree.find_by_type(ConfigurationType::DiskPeripheral).len(), 1);

        let fast_tree = NtDetectHardwareTree::build_default(5, 1, true, &disks);
        assert!(!fast_tree
            .find_by_type(ConfigurationType::PointerPeripheral)
            .contains(&"MICROSOFT SERIAL MOUSE".to_string()));
    }

    #[test]
    fn loader_parameter_block_builder_applies_boot_ini_options() {
        let ini = BootIni::default_for_era(WindowsEra::WinXp);
        let lpb = LoaderParameterBlock::from_boot_ini(WindowsEra::WinXp, &ini, 512, 2)
            .expect("build LPB");
        assert_eq!(lpb.nt_major, 5);
        assert_eq!(lpb.nt_minor, 1);
        assert!(lpb.pae_enabled);
        assert_eq!(lpb.kernel_image, "ntkrnlpa.exe");
        assert_eq!(lpb.hal_image, "halacpi.dll");
        assert_eq!(lpb.num_proc, 2);
        assert_eq!(lpb.kseg0_base, KSEG0_BASE);
        assert!(!lpb.memory_descriptors.is_empty());
        assert!(!lpb.boot_drivers.is_empty());
    }
}
