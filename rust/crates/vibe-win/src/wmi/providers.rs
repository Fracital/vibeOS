//! `wmiprvse.exe` WMI Repository and Built-in CIMv2 Providers (`root\cimv2`).
//!
//! Provides live, queryable CIMv2 classes backed by [`WmiSystemState`] and executes
//! WQL queries via [`WmiService::exec_query`].

use std::collections::BTreeMap;

use super::wql::{eval_query, parse_wql};
use super::{CimInstance, CimValue, WmiError, WmiResult};

// ---------------------------------------------------------------------------
// Namespace normalization
// ---------------------------------------------------------------------------

/// Normalizes WMI namespace paths (for example `\\.\ROOT/CIMV2` -> `root\cimv2`).
pub fn normalize_namespace(ns: &str) -> String {
    let mut s = ns.trim().replace('/', "\\");
    if let Some(rest) = s.strip_prefix(r"\\.\") {
        s = rest.to_string();
    } else if let Some(rest) = s.strip_prefix(r"\\") {
        if let Some(idx) = rest.find('\\') {
            s = rest[idx + 1..].to_string();
        }
    }
    let s = s.trim_matches('\\');
    s.to_ascii_lowercase()
}

// ---------------------------------------------------------------------------
// Live system state backing built-in CIMv2 providers
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct OsInfo {
    pub caption: String,
    pub version: String,
    pub build_number: String,
    pub cs_name: String,
    pub os_architecture: String,
    pub system_directory: String,
    pub windows_directory: String,
    pub system_drive: String,
    pub total_visible_memory_kb: u64,
    pub free_physical_memory_kb: u64,
    pub total_virtual_memory_kb: u64,
    pub free_virtual_memory_kb: u64,
    pub serial_number: String,
    pub install_date: String,
    pub last_boot_up_time: String,
    pub service_pack_major: u16,
    pub service_pack_minor: u16,
    pub product_type: u32,
    pub locale: String,
}

#[derive(Debug, Clone)]
pub struct ProcessorInfo {
    pub device_id: String,
    pub name: String,
    pub manufacturer: String,
    pub description: String,
    pub architecture: u16,
    pub address_width: u16,
    pub data_width: u16,
    pub number_of_cores: u32,
    pub number_of_logical_processors: u32,
    pub max_clock_speed_mhz: u32,
    pub current_clock_speed_mhz: u32,
    pub load_percentage: u16,
    pub l2_cache_size_kb: u32,
    pub l3_cache_size_kb: u32,
    pub processor_id: String,
}

#[derive(Debug, Clone)]
pub struct ComputerSystemInfo {
    pub name: String,
    pub domain: String,
    pub workgroup: String,
    pub part_of_domain: bool,
    pub manufacturer: String,
    pub model: String,
    pub system_type: String,
    pub total_physical_memory_bytes: u64,
    pub number_of_processors: u32,
    pub number_of_logical_processors: u32,
    pub user_name: String,
}

#[derive(Debug, Clone)]
pub struct LogicalDiskInfo {
    pub device_id: String,
    pub volume_name: String,
    pub file_system: String,
    pub drive_type: u32,
    pub size_bytes: u64,
    pub free_space_bytes: u64,
    pub volume_serial_number: String,
    pub description: String,
}

#[derive(Debug, Clone)]
pub struct VideoControllerInfo {
    pub device_id: String,
    pub name: String,
    pub adapter_compatibility: String,
    pub adapter_ram_bytes: u64,
    pub current_horizontal_resolution: u32,
    pub current_vertical_resolution: u32,
    pub current_bits_per_pixel: u32,
    pub current_refresh_rate: u32,
    pub driver_version: String,
    pub video_processor: String,
    pub status: String,
}

#[derive(Debug, Clone)]
pub struct BiosInfo {
    pub name: String,
    pub manufacturer: String,
    pub version: String,
    pub smbios_bios_version: String,
    pub serial_number: String,
    pub release_date: String,
    pub primary_bios: bool,
}

#[derive(Debug, Clone)]
pub struct ProcessInfo {
    pub process_id: u32,
    pub parent_process_id: u32,
    pub name: String,
    pub executable_path: Option<String>,
    pub command_line: Option<String>,
    pub session_id: u32,
    pub thread_count: u32,
    pub handle_count: u32,
    pub working_set_size: u64,
    pub virtual_size: u64,
    pub priority: u32,
    pub creation_date: String,
    pub kernel_mode_time: u64,
    pub user_mode_time: u64,
}

#[derive(Debug, Clone)]
pub struct ServiceInfo {
    pub name: String,
    pub display_name: String,
    pub state: String,
    pub start_mode: String,
    pub service_type: String,
    pub process_id: u32,
    pub path_name: String,
    pub start_name: String,
    pub accept_stop: bool,
    pub accept_pause: bool,
    pub description: String,
}

#[derive(Debug, Clone)]
pub struct NetworkAdapterConfigInfo {
    pub index: u32,
    pub description: String,
    pub service_name: String,
    pub mac_address: String,
    pub ip_enabled: bool,
    pub dhcp_enabled: bool,
    pub ip_address: Vec<String>,
    pub ip_subnet: Vec<String>,
    pub default_ip_gateway: Vec<String>,
    pub dns_server_search_order: Vec<String>,
    pub dns_host_name: String,
}

/// Live machine state read by the built-in CIMv2 providers.
#[derive(Debug, Clone)]
pub struct WmiSystemState {
    pub os: OsInfo,
    pub processors: Vec<ProcessorInfo>,
    pub computer_system: ComputerSystemInfo,
    pub logical_disks: Vec<LogicalDiskInfo>,
    pub video_controllers: Vec<VideoControllerInfo>,
    pub bios: BiosInfo,
    pub processes: Vec<ProcessInfo>,
    pub services: Vec<ServiceInfo>,
    pub network_adapters: Vec<NetworkAdapterConfigInfo>,
}

impl Default for WmiSystemState {
    fn default() -> Self {
        let total_mem_bytes: u64 = 4 * 1024 * 1024 * 1024;
        let total_mem_kb = total_mem_bytes / 1024;
        let free_mem_kb = total_mem_kb * 3 / 4;
        let boot_dt = "20261212000000.000000+000".to_string();

        Self {
            os: OsInfo {
                caption: "Microsoft Windows 10 Pro (vibeOS)".to_string(),
                version: "10.0.19045".to_string(),
                build_number: "19045".to_string(),
                cs_name: "VIBEOS-PC".to_string(),
                os_architecture: "64-bit".to_string(),
                system_directory: r"C:\Windows\System32".to_string(),
                windows_directory: r"C:\Windows".to_string(),
                system_drive: "C:".to_string(),
                total_visible_memory_kb: total_mem_kb,
                free_physical_memory_kb: free_mem_kb,
                total_virtual_memory_kb: total_mem_kb * 2,
                free_virtual_memory_kb: free_mem_kb * 2,
                serial_number: "00330-80000-00000-AA001".to_string(),
                install_date: "20260101000000.000000+000".to_string(),
                last_boot_up_time: boot_dt.clone(),
                service_pack_major: 0,
                service_pack_minor: 0,
                product_type: 1,
                locale: "0409".to_string(),
            },
            processors: vec![ProcessorInfo {
                device_id: "CPU0".to_string(),
                name: "vibeCPU Virtual x86_64 Processor @ 3.20GHz".to_string(),
                manufacturer: "GenuineIntel".to_string(),
                description: "Intel64 Family 6 Model 142 Stepping 10".to_string(),
                architecture: 9,
                address_width: 64,
                data_width: 64,
                number_of_cores: 4,
                number_of_logical_processors: 4,
                max_clock_speed_mhz: 3200,
                current_clock_speed_mhz: 3200,
                load_percentage: 8,
                l2_cache_size_kb: 1024,
                l3_cache_size_kb: 8192,
                processor_id: "BFEBFBFF000806EA".to_string(),
            }],
            computer_system: ComputerSystemInfo {
                name: "VIBEOS-PC".to_string(),
                domain: "WORKGROUP".to_string(),
                workgroup: "WORKGROUP".to_string(),
                part_of_domain: false,
                manufacturer: "vibeOS".to_string(),
                model: "vibeBox Virtual Machine".to_string(),
                system_type: "x64-based PC".to_string(),
                total_physical_memory_bytes: total_mem_bytes,
                number_of_processors: 1,
                number_of_logical_processors: 4,
                user_name: r"VIBEOS-PC\User".to_string(),
            },
            logical_disks: vec![LogicalDiskInfo {
                device_id: "C:".to_string(),
                volume_name: "System".to_string(),
                file_system: "NTFS".to_string(),
                drive_type: 3,
                size_bytes: 64 * 1024 * 1024 * 1024,
                free_space_bytes: 48 * 1024 * 1024 * 1024,
                volume_serial_number: "A1B2C3D4".to_string(),
                description: "Local Fixed Disk".to_string(),
            }],
            video_controllers: vec![VideoControllerInfo {
                device_id: "VideoController1".to_string(),
                name: "vibeOS Display Adapter (WDDM)".to_string(),
                adapter_compatibility: "vibeOS".to_string(),
                adapter_ram_bytes: 256 * 1024 * 1024,
                current_horizontal_resolution: 1280,
                current_vertical_resolution: 720,
                current_bits_per_pixel: 32,
                current_refresh_rate: 60,
                driver_version: "10.0.19045.1".to_string(),
                video_processor: "vibeGPU".to_string(),
                status: "OK".to_string(),
            }],
            bios: BiosInfo {
                name: "vibeOS Virtual BIOS".to_string(),
                manufacturer: "vibeOS".to_string(),
                version: "VIBEOS - 1072009".to_string(),
                smbios_bios_version: "1.0.0".to_string(),
                serial_number: "VB-0000-0001".to_string(),
                release_date: "20260101000000.000000+000".to_string(),
                primary_bios: true,
            },
            processes: vec![
                ProcessInfo {
                    process_id: 4,
                    parent_process_id: 0,
                    name: "System".to_string(),
                    executable_path: None,
                    command_line: None,
                    session_id: 0,
                    thread_count: 64,
                    handle_count: 1024,
                    working_set_size: 262_144,
                    virtual_size: 4_194_304,
                    priority: 8,
                    creation_date: boot_dt.clone(),
                    kernel_mode_time: 12_500_000,
                    user_mode_time: 0,
                },
                ProcessInfo {
                    process_id: 340,
                    parent_process_id: 4,
                    name: "smss.exe".to_string(),
                    executable_path: Some(r"C:\Windows\System32\smss.exe".to_string()),
                    command_line: Some(r"\SystemRoot\System32\smss.exe".to_string()),
                    session_id: 0,
                    thread_count: 2,
                    handle_count: 48,
                    working_set_size: 1_048_576,
                    virtual_size: 8_388_608,
                    priority: 11,
                    creation_date: boot_dt.clone(),
                    kernel_mode_time: 100_000,
                    user_mode_time: 50_000,
                },
                ProcessInfo {
                    process_id: 512,
                    parent_process_id: 340,
                    name: "services.exe".to_string(),
                    executable_path: Some(r"C:\Windows\System32\services.exe".to_string()),
                    command_line: Some(r"C:\Windows\System32\services.exe".to_string()),
                    session_id: 0,
                    thread_count: 12,
                    handle_count: 320,
                    working_set_size: 8_388_608,
                    virtual_size: 33_554_432,
                    priority: 9,
                    creation_date: boot_dt.clone(),
                    kernel_mode_time: 500_000,
                    user_mode_time: 250_000,
                },
                ProcessInfo {
                    process_id: 680,
                    parent_process_id: 512,
                    name: "svchost.exe".to_string(),
                    executable_path: Some(r"C:\Windows\System32\svchost.exe".to_string()),
                    command_line: Some(r"C:\Windows\System32\svchost.exe -k netsvcs".to_string()),
                    session_id: 0,
                    thread_count: 24,
                    handle_count: 640,
                    working_set_size: 25_165_824,
                    virtual_size: 96_468_992,
                    priority: 8,
                    creation_date: boot_dt.clone(),
                    kernel_mode_time: 900_000,
                    user_mode_time: 600_000,
                },
                ProcessInfo {
                    process_id: 820,
                    parent_process_id: 512,
                    name: "wmiprvse.exe".to_string(),
                    executable_path: Some(r"C:\Windows\System32\wbem\wmiprvse.exe".to_string()),
                    command_line: Some(r"C:\Windows\System32\wbem\wmiprvse.exe".to_string()),
                    session_id: 0,
                    thread_count: 8,
                    handle_count: 210,
                    working_set_size: 12_582_912,
                    virtual_size: 48_234_496,
                    priority: 8,
                    creation_date: boot_dt.clone(),
                    kernel_mode_time: 180_000,
                    user_mode_time: 120_000,
                },
                ProcessInfo {
                    process_id: 1200,
                    parent_process_id: 340,
                    name: "explorer.exe".to_string(),
                    executable_path: Some(r"C:\Windows\explorer.exe".to_string()),
                    command_line: Some(r"C:\Windows\explorer.exe".to_string()),
                    session_id: 1,
                    thread_count: 32,
                    handle_count: 890,
                    working_set_size: 67_108_864,
                    virtual_size: 268_435_456,
                    priority: 8,
                    creation_date: boot_dt,
                    kernel_mode_time: 1_500_000,
                    user_mode_time: 2_800_000,
                },
            ],
            services: vec![
                ServiceInfo {
                    name: "Winmgmt".to_string(),
                    display_name: "Windows Management Instrumentation".to_string(),
                    state: "Running".to_string(),
                    start_mode: "Auto".to_string(),
                    service_type: "Share Process".to_string(),
                    process_id: 680,
                    path_name: r"C:\Windows\System32\svchost.exe -k netsvcs".to_string(),
                    start_name: "localSystem".to_string(),
                    accept_stop: true,
                    accept_pause: true,
                    description: "Provides a common interface and object model to access management information.".to_string(),
                },
                ServiceInfo {
                    name: "Schedule".to_string(),
                    display_name: "Task Scheduler".to_string(),
                    state: "Running".to_string(),
                    start_mode: "Auto".to_string(),
                    service_type: "Share Process".to_string(),
                    process_id: 680,
                    path_name: r"C:\Windows\System32\svchost.exe -k netsvcs".to_string(),
                    start_name: "localSystem".to_string(),
                    accept_stop: true,
                    accept_pause: false,
                    description: "Enables a user to configure and schedule automated tasks on this computer.".to_string(),
                },
                ServiceInfo {
                    name: "RpcSs".to_string(),
                    display_name: "Remote Procedure Call (RPC)".to_string(),
                    state: "Running".to_string(),
                    start_mode: "Auto".to_string(),
                    service_type: "Share Process".to_string(),
                    process_id: 680,
                    path_name: r"C:\Windows\System32\svchost.exe -k rpcss".to_string(),
                    start_name: r"NT AUTHORITY\NetworkService".to_string(),
                    accept_stop: false,
                    accept_pause: false,
                    description: "The RPCSS service is the Service Control Manager for COM and DCOM servers.".to_string(),
                },
                ServiceInfo {
                    name: "Spooler".to_string(),
                    display_name: "Print Spooler".to_string(),
                    state: "Stopped".to_string(),
                    start_mode: "Manual".to_string(),
                    service_type: "Own Process".to_string(),
                    process_id: 0,
                    path_name: r"C:\Windows\System32\spoolsv.exe".to_string(),
                    start_name: "localSystem".to_string(),
                    accept_stop: false,
                    accept_pause: false,
                    description: "This service spools print jobs and handles interaction with the printer.".to_string(),
                },
            ],
            network_adapters: vec![NetworkAdapterConfigInfo {
                index: 1,
                description: "vibeOS Virtual Ethernet Adapter".to_string(),
                service_name: "vibenet".to_string(),
                mac_address: "52:54:00:12:34:56".to_string(),
                ip_enabled: true,
                dhcp_enabled: true,
                ip_address: vec!["10.0.2.15".to_string()],
                ip_subnet: vec!["255.255.255.0".to_string()],
                default_ip_gateway: vec!["10.0.2.2".to_string()],
                dns_server_search_order: vec!["1.1.1.1".to_string(), "8.8.8.8".to_string()],
                dns_host_name: "vibeos-pc".to_string(),
            }],
        }
    }
}

// ---------------------------------------------------------------------------
// Provider trait and built-in CIMv2 providers
// ---------------------------------------------------------------------------

/// Trait implemented by dynamic WMI class providers hosted by `wmiprvse.exe`.
pub trait WmiProvider: Send + Sync {
    fn class_name(&self) -> &str;
    fn enumerate(&self, state: &WmiSystemState) -> Vec<CimInstance>;
}

const CIMV2: &str = r"root\cimv2";

struct OperatingSystemProvider;
impl WmiProvider for OperatingSystemProvider {
    fn class_name(&self) -> &str {
        "Win32_OperatingSystem"
    }

    fn enumerate(&self, state: &WmiSystemState) -> Vec<CimInstance> {
        let os = &state.os;
        vec![
            CimInstance::new(self.class_name(), CIMV2)
                .with_prop("Caption", os.caption.clone())
                .with_prop("Name", format!("{}|{}|\\Device\\Harddisk0\\Partition1", os.caption, os.windows_directory))
                .with_prop("Version", os.version.clone())
                .with_prop("BuildNumber", os.build_number.clone())
                .with_prop("CSName", os.cs_name.clone())
                .with_prop("OSArchitecture", os.os_architecture.clone())
                .with_prop("SystemDirectory", os.system_directory.clone())
                .with_prop("WindowsDirectory", os.windows_directory.clone())
                .with_prop("SystemDrive", os.system_drive.clone())
                .with_prop("TotalVisibleMemorySize", os.total_visible_memory_kb)
                .with_prop("FreePhysicalMemory", os.free_physical_memory_kb)
                .with_prop("TotalVirtualMemorySize", os.total_virtual_memory_kb)
                .with_prop("FreeVirtualMemory", os.free_virtual_memory_kb)
                .with_prop("SerialNumber", os.serial_number.clone())
                .with_prop("InstallDate", CimValue::DateTime(os.install_date.clone()))
                .with_prop("LastBootUpTime", CimValue::DateTime(os.last_boot_up_time.clone()))
                .with_prop("ServicePackMajorVersion", os.service_pack_major)
                .with_prop("ServicePackMinorVersion", os.service_pack_minor)
                .with_prop("ProductType", os.product_type)
                .with_prop("Locale", os.locale.clone())
                .with_prop("Status", "OK"),
        ]
    }
}

struct ProcessorProvider;
impl WmiProvider for ProcessorProvider {
    fn class_name(&self) -> &str {
        "Win32_Processor"
    }

    fn enumerate(&self, state: &WmiSystemState) -> Vec<CimInstance> {
        state
            .processors
            .iter()
            .map(|p| {
                CimInstance::new(self.class_name(), CIMV2)
                    .with_prop("DeviceID", p.device_id.clone())
                    .with_prop("Name", p.name.clone())
                    .with_prop("Manufacturer", p.manufacturer.clone())
                    .with_prop("Description", p.description.clone())
                    .with_prop("Architecture", p.architecture)
                    .with_prop("AddressWidth", p.address_width)
                    .with_prop("DataWidth", p.data_width)
                    .with_prop("NumberOfCores", p.number_of_cores)
                    .with_prop("NumberOfLogicalProcessors", p.number_of_logical_processors)
                    .with_prop("MaxClockSpeed", p.max_clock_speed_mhz)
                    .with_prop("CurrentClockSpeed", p.current_clock_speed_mhz)
                    .with_prop("LoadPercentage", p.load_percentage)
                    .with_prop("L2CacheSize", p.l2_cache_size_kb)
                    .with_prop("L3CacheSize", p.l3_cache_size_kb)
                    .with_prop("ProcessorId", p.processor_id.clone())
                    .with_prop("Status", "OK")
            })
            .collect()
    }
}

struct ComputerSystemProvider;
impl WmiProvider for ComputerSystemProvider {
    fn class_name(&self) -> &str {
        "Win32_ComputerSystem"
    }

    fn enumerate(&self, state: &WmiSystemState) -> Vec<CimInstance> {
        let cs = &state.computer_system;
        vec![
            CimInstance::new(self.class_name(), CIMV2)
                .with_prop("Name", cs.name.clone())
                .with_prop("DNSHostName", cs.name.to_ascii_lowercase())
                .with_prop("Domain", cs.domain.clone())
                .with_prop("Workgroup", cs.workgroup.clone())
                .with_prop("PartOfDomain", cs.part_of_domain)
                .with_prop("Manufacturer", cs.manufacturer.clone())
                .with_prop("Model", cs.model.clone())
                .with_prop("SystemType", cs.system_type.clone())
                .with_prop("TotalPhysicalMemory", cs.total_physical_memory_bytes)
                .with_prop("NumberOfProcessors", cs.number_of_processors)
                .with_prop("NumberOfLogicalProcessors", cs.number_of_logical_processors)
                .with_prop("UserName", cs.user_name.clone())
                .with_prop("Status", "OK"),
        ]
    }
}

struct LogicalDiskProvider;
impl WmiProvider for LogicalDiskProvider {
    fn class_name(&self) -> &str {
        "Win32_LogicalDisk"
    }

    fn enumerate(&self, state: &WmiSystemState) -> Vec<CimInstance> {
        state
            .logical_disks
            .iter()
            .map(|d| {
                CimInstance::new(self.class_name(), CIMV2)
                    .with_prop("DeviceID", d.device_id.clone())
                    .with_prop("Name", d.device_id.clone())
                    .with_prop("VolumeName", d.volume_name.clone())
                    .with_prop("FileSystem", d.file_system.clone())
                    .with_prop("DriveType", d.drive_type)
                    .with_prop("Size", d.size_bytes)
                    .with_prop("FreeSpace", d.free_space_bytes)
                    .with_prop("VolumeSerialNumber", d.volume_serial_number.clone())
                    .with_prop("Description", d.description.clone())
            })
            .collect()
    }
}

struct VideoControllerProvider;
impl WmiProvider for VideoControllerProvider {
    fn class_name(&self) -> &str {
        "Win32_VideoController"
    }

    fn enumerate(&self, state: &WmiSystemState) -> Vec<CimInstance> {
        state
            .video_controllers
            .iter()
            .map(|v| {
                CimInstance::new(self.class_name(), CIMV2)
                    .with_prop("DeviceID", v.device_id.clone())
                    .with_prop("Name", v.name.clone())
                    .with_prop("Caption", v.name.clone())
                    .with_prop("AdapterCompatibility", v.adapter_compatibility.clone())
                    .with_prop("AdapterRAM", v.adapter_ram_bytes)
                    .with_prop("CurrentHorizontalResolution", v.current_horizontal_resolution)
                    .with_prop("CurrentVerticalResolution", v.current_vertical_resolution)
                    .with_prop("CurrentBitsPerPixel", v.current_bits_per_pixel)
                    .with_prop("CurrentRefreshRate", v.current_refresh_rate)
                    .with_prop("DriverVersion", v.driver_version.clone())
                    .with_prop("VideoProcessor", v.video_processor.clone())
                    .with_prop("Status", v.status.clone())
            })
            .collect()
    }
}

struct BiosProvider;
impl WmiProvider for BiosProvider {
    fn class_name(&self) -> &str {
        "Win32_BIOS"
    }

    fn enumerate(&self, state: &WmiSystemState) -> Vec<CimInstance> {
        let b = &state.bios;
        vec![
            CimInstance::new(self.class_name(), CIMV2)
                .with_prop("Name", b.name.clone())
                .with_prop("Manufacturer", b.manufacturer.clone())
                .with_prop("Version", b.version.clone())
                .with_prop("SMBIOSBIOSVersion", b.smbios_bios_version.clone())
                .with_prop("SerialNumber", b.serial_number.clone())
                .with_prop("ReleaseDate", CimValue::DateTime(b.release_date.clone()))
                .with_prop("PrimaryBIOS", b.primary_bios)
                .with_prop("Status", "OK"),
        ]
    }
}

struct ProcessProvider;
impl WmiProvider for ProcessProvider {
    fn class_name(&self) -> &str {
        "Win32_Process"
    }

    fn enumerate(&self, state: &WmiSystemState) -> Vec<CimInstance> {
        state
            .processes
            .iter()
            .map(|p| {
                let mut inst = CimInstance::new(self.class_name(), CIMV2)
                    .with_prop("ProcessId", p.process_id)
                    .with_prop("ParentProcessId", p.parent_process_id)
                    .with_prop("Name", p.name.clone())
                    .with_prop("Caption", p.name.clone())
                    .with_prop("SessionId", p.session_id)
                    .with_prop("ThreadCount", p.thread_count)
                    .with_prop("HandleCount", p.handle_count)
                    .with_prop("WorkingSetSize", p.working_set_size)
                    .with_prop("VirtualSize", p.virtual_size)
                    .with_prop("Priority", p.priority)
                    .with_prop("CreationDate", CimValue::DateTime(p.creation_date.clone()))
                    .with_prop("KernelModeTime", p.kernel_mode_time)
                    .with_prop("UserModeTime", p.user_mode_time);
                inst.set(
                    "ExecutablePath",
                    p.executable_path
                        .clone()
                        .map(CimValue::String)
                        .unwrap_or(CimValue::Null),
                );
                inst.set(
                    "CommandLine",
                    p.command_line
                        .clone()
                        .map(CimValue::String)
                        .unwrap_or(CimValue::Null),
                );
                inst
            })
            .collect()
    }
}

struct ServiceProvider;
impl WmiProvider for ServiceProvider {
    fn class_name(&self) -> &str {
        "Win32_Service"
    }

    fn enumerate(&self, state: &WmiSystemState) -> Vec<CimInstance> {
        state
            .services
            .iter()
            .map(|s| {
                CimInstance::new(self.class_name(), CIMV2)
                    .with_prop("Name", s.name.clone())
                    .with_prop("DisplayName", s.display_name.clone())
                    .with_prop("State", s.state.clone())
                    .with_prop("Started", s.state.eq_ignore_ascii_case("Running"))
                    .with_prop("StartMode", s.start_mode.clone())
                    .with_prop("ServiceType", s.service_type.clone())
                    .with_prop("ProcessId", s.process_id)
                    .with_prop("PathName", s.path_name.clone())
                    .with_prop("StartName", s.start_name.clone())
                    .with_prop("AcceptStop", s.accept_stop)
                    .with_prop("AcceptPause", s.accept_pause)
                    .with_prop("Description", s.description.clone())
                    .with_prop("Status", "OK")
            })
            .collect()
    }
}

struct NetworkAdapterConfigProvider;
impl WmiProvider for NetworkAdapterConfigProvider {
    fn class_name(&self) -> &str {
        "Win32_NetworkAdapterConfiguration"
    }

    fn enumerate(&self, state: &WmiSystemState) -> Vec<CimInstance> {
        state
            .network_adapters
            .iter()
            .map(|n| {
                CimInstance::new(self.class_name(), CIMV2)
                    .with_prop("Index", n.index)
                    .with_prop("Description", n.description.clone())
                    .with_prop("ServiceName", n.service_name.clone())
                    .with_prop("MACAddress", n.mac_address.clone())
                    .with_prop("IPEnabled", n.ip_enabled)
                    .with_prop("DHCPEnabled", n.dhcp_enabled)
                    .with_prop("IPAddress", n.ip_address.clone())
                    .with_prop("IPSubnet", n.ip_subnet.clone())
                    .with_prop("DefaultIPGateway", n.default_ip_gateway.clone())
                    .with_prop("DNSServerSearchOrder", n.dns_server_search_order.clone())
                    .with_prop("DNSHostName", n.dns_host_name.clone())
            })
            .collect()
    }
}

// ---------------------------------------------------------------------------
// WMI Repository & Service (`wmiprvse.exe`)
// ---------------------------------------------------------------------------

struct WmiNamespaceRepo {
    /// Dynamic providers keyed by lowercase class name.
    providers: BTreeMap<String, Box<dyn WmiProvider>>,
    /// Static/user-registered instances keyed by lowercase class name.
    static_instances: BTreeMap<String, Vec<CimInstance>>,
}

impl WmiNamespaceRepo {
    fn new() -> Self {
        Self {
            providers: BTreeMap::new(),
            static_instances: BTreeMap::new(),
        }
    }
}

/// WMI service and CIM repository (`wmiprvse.exe` / `Winmgmt`).
pub struct WmiService {
    state: WmiSystemState,
    namespaces: BTreeMap<String, WmiNamespaceRepo>,
}

impl Default for WmiService {
    fn default() -> Self {
        Self::new()
    }
}

impl WmiService {
    /// Creates a new `WmiService` with default [`WmiSystemState`] and all built-in
    /// `root\cimv2` providers registered.
    pub fn new() -> Self {
        Self::with_state(WmiSystemState::default())
    }

    /// Creates a new `WmiService` with a custom [`WmiSystemState`] and all built-in
    /// `root\cimv2` providers registered.
    pub fn with_state(state: WmiSystemState) -> Self {
        let mut svc = Self {
            state,
            namespaces: BTreeMap::new(),
        };
        svc.register_namespace(r"root\cimv2");
        svc.register_namespace(r"root\default");
        svc.register_provider(r"root\cimv2", Box::new(OperatingSystemProvider));
        svc.register_provider(r"root\cimv2", Box::new(ProcessorProvider));
        svc.register_provider(r"root\cimv2", Box::new(ComputerSystemProvider));
        svc.register_provider(r"root\cimv2", Box::new(LogicalDiskProvider));
        svc.register_provider(r"root\cimv2", Box::new(VideoControllerProvider));
        svc.register_provider(r"root\cimv2", Box::new(BiosProvider));
        svc.register_provider(r"root\cimv2", Box::new(ProcessProvider));
        svc.register_provider(r"root\cimv2", Box::new(ServiceProvider));
        svc.register_provider(r"root\cimv2", Box::new(NetworkAdapterConfigProvider));
        svc
    }

    pub fn state(&self) -> &WmiSystemState {
        &self.state
    }

    pub fn state_mut(&mut self) -> &mut WmiSystemState {
        &mut self.state
    }

    /// Registers a namespace (no-op if it already exists).
    pub fn register_namespace(&mut self, namespace: &str) {
        let key = normalize_namespace(namespace);
        self.namespaces
            .entry(key)
            .or_insert_with(WmiNamespaceRepo::new);
    }

    /// Registers a dynamic [`WmiProvider`] in the given namespace (creating the namespace if needed).
    pub fn register_provider(&mut self, namespace: &str, provider: Box<dyn WmiProvider>) {
        let ns_key = normalize_namespace(namespace);
        let cls_key = provider.class_name().to_ascii_lowercase();
        let repo = self
            .namespaces
            .entry(ns_key)
            .or_insert_with(WmiNamespaceRepo::new);
        repo.providers.insert(cls_key, provider);
    }

    /// Inserts a static [`CimInstance`] into the repository under its namespace and class.
    pub fn put_instance(&mut self, instance: CimInstance) {
        let ns_key = normalize_namespace(&instance.namespace);
        let cls_key = instance.class_name.to_ascii_lowercase();
        let repo = self
            .namespaces
            .entry(ns_key)
            .or_insert_with(WmiNamespaceRepo::new);
        repo.static_instances
            .entry(cls_key)
            .or_default()
            .push(instance);
    }

    /// Lists all registered namespaces.
    pub fn list_namespaces(&self) -> Vec<String> {
        self.namespaces.keys().cloned().collect()
    }

    /// Lists all registered classes in a namespace.
    pub fn list_classes(&self, namespace: &str) -> WmiResult<Vec<String>> {
        let ns_key = normalize_namespace(namespace);
        let repo = self
            .namespaces
            .get(&ns_key)
            .ok_or_else(|| WmiError::InvalidNamespace(namespace.to_string()))?;
        let mut names: Vec<String> = repo
            .providers
            .values()
            .map(|p| p.class_name().to_string())
            .collect();
        for (cls_key, insts) in &repo.static_instances {
            let name = insts
                .first()
                .map(|i| i.class_name.clone())
                .unwrap_or_else(|| cls_key.clone());
            if !names.iter().any(|n| n.eq_ignore_ascii_case(&name)) {
                names.push(name);
            }
        }
        names.sort();
        Ok(names)
    }

    /// Enumerates all instances of `class_name` in `namespace`.
    pub fn get_instances(&self, namespace: &str, class_name: &str) -> WmiResult<Vec<CimInstance>> {
        let ns_key = normalize_namespace(namespace);
        let repo = self
            .namespaces
            .get(&ns_key)
            .ok_or_else(|| WmiError::InvalidNamespace(namespace.to_string()))?;
        let cls_key = class_name.to_ascii_lowercase();

        let mut results = Vec::new();
        let mut found = false;

        if let Some(provider) = repo.providers.get(&cls_key) {
            found = true;
            results.extend(provider.enumerate(&self.state));
        }
        if let Some(static_list) = repo.static_instances.get(&cls_key) {
            found = true;
            results.extend(static_list.iter().cloned());
        }

        if !found {
            return Err(WmiError::InvalidClass(class_name.to_string()));
        }

        Ok(results)
    }

    /// Parses and executes a WQL query against `namespace`.
    pub fn exec_query(&self, namespace: &str, wql: &str) -> WmiResult<Vec<CimInstance>> {
        let query = parse_wql(wql)?;
        let instances = self.get_instances(namespace, &query.class_name)?;
        eval_query(&query, &instances)
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn namespace_normalization() {
        assert_eq!(normalize_namespace(r"ROOT\CIMV2"), r"root\cimv2");
        assert_eq!(normalize_namespace(r"\\.\root/cimv2"), r"root\cimv2");
        assert_eq!(normalize_namespace(r"\\VIBEOS-PC\ROOT\CIMV2"), r"root\cimv2");
    }

    #[test]
    fn all_nine_builtin_cimv2_classes_are_queryable() {
        let wmi = WmiService::new();
        let classes = [
            "Win32_OperatingSystem",
            "Win32_Processor",
            "Win32_ComputerSystem",
            "Win32_LogicalDisk",
            "Win32_VideoController",
            "Win32_BIOS",
            "Win32_Process",
            "Win32_Service",
            "Win32_NetworkAdapterConfiguration",
        ];
        for cls in classes {
            let rows = wmi
                .exec_query(r"root\cimv2", &format!("SELECT * FROM {cls}"))
                .unwrap_or_else(|e| panic!("query failed for {cls}: {e}"));
            assert!(!rows.is_empty(), "{cls} should return at least one instance");
        }
    }

    #[test]
    fn live_state_mutation_reflects_immediately_in_queries() {
        let mut wmi = WmiService::new();
        wmi.state_mut().processes.push(ProcessInfo {
            process_id: 4242,
            parent_process_id: 1200,
            name: "notepad.exe".to_string(),
            executable_path: Some(r"C:\Windows\System32\notepad.exe".to_string()),
            command_line: Some("notepad.exe readme.txt".to_string()),
            session_id: 1,
            thread_count: 3,
            handle_count: 95,
            working_set_size: 14_000_000,
            virtual_size: 45_000_000,
            priority: 8,
            creation_date: "20261212010000.000000+000".to_string(),
            kernel_mode_time: 10_000,
            user_mode_time: 20_000,
        });

        let rows = wmi
            .exec_query(
                r"\\.\ROOT/CIMV2",
                "SELECT ProcessId, Name FROM win32_process WHERE Name = 'NOTEPAD.EXE'",
            )
            .expect("query");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].get_u64("ProcessId"), Some(4242));
        assert_eq!(rows[0].get_str("Name"), Some("notepad.exe"));
    }

    #[test]
    fn service_and_network_queries_work_with_filters() {
        let wmi = WmiService::new();

        let running_svcs = wmi
            .exec_query(
                r"root\cimv2",
                "SELECT Name, StartMode FROM Win32_Service WHERE State = 'Running' AND StartMode = 'Auto'",
            )
            .expect("services query");
        assert_eq!(running_svcs.len(), 3);

        let nics = wmi
            .exec_query(
                r"root\cimv2",
                "SELECT Description, IPAddress FROM Win32_NetworkAdapterConfiguration WHERE IPEnabled = TRUE",
            )
            .expect("nic query");
        assert_eq!(nics.len(), 1);
        let ips = nics[0]
            .get_ref("IPAddress")
            .and_then(CimValue::as_string_array)
            .expect("IPAddress array");
        assert_eq!(ips, &["10.0.2.15".to_string()]);
    }

    #[test]
    fn invalid_namespace_or_class_returns_wbem_error() {
        let wmi = WmiService::new();
        let err_ns = wmi
            .exec_query(r"root\nonexistent", "SELECT * FROM Win32_BIOS")
            .unwrap_err();
        assert_eq!(err_ns.status_code(), super::super::WBEM_E_INVALID_NAMESPACE);

        let err_cls = wmi
            .exec_query(r"root\cimv2", "SELECT * FROM Win32_DoesNotExist")
            .unwrap_err();
        assert_eq!(err_cls.status_code(), super::super::WBEM_E_INVALID_CLASS);
    }
}
