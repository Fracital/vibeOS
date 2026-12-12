//! Windows Boot Manager (`bootmgr`), Boot Configuration Data (`BCD`),
//! `winload.exe` / `winload.efi`, and `winresume.exe` (Vista through Windows 11).
//!
//! Constructs a complete `LoaderParameterBlock` directly from a BCD store and
//! E820 memory map for instant zero-guest-bytecode handoff into NT Phase 0.

use std::collections::BTreeMap;
use std::fmt;

use super::OsBootTarget;

/// Well-known BCD object GUID for Windows Boot Manager (`{bootmgr}`).
pub const GUID_BOOTMGR: &str = "{9dea862c-5cdd-4e70-acc1-f32b344d4795}";
/// Well-known BCD object GUID for the current OS loader (`{current}`).
pub const GUID_CURRENT: &str = "{fa926493-6f1c-4193-a414-58f0b2456d1e}";
/// Well-known BCD object GUID for Windows Memory Diagnostic (`{memdiag}`).
pub const GUID_MEMDIAG: &str = "{b2721d73-1db4-4c62-bf78-c548a880142d}";
/// Well-known BCD object GUID for the hibernation resume loader (`{resume}`).
pub const GUID_RESUME: &str = "{1afa9c49-16ab-4a5c-901b-212802da9460}";
/// Well-known BCD object GUID for legacy NTLDR chainload (`{ntldr}`).
pub const GUID_NTLDR: &str = "{466f5a88-0af2-4f76-9038-095b170dc21c}";

/// Standard 4 KiB x86/x64 page size in bytes.
pub const PAGE_SIZE: u64 = 4096;

/// Type classification of a BCD object.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BcdObjectType {
    BootManager,
    OsLoader,
    ResumeLoader,
    MemDiag,
    Ntldr,
    Inherit,
    DeviceOptions,
}

/// BCD `nx` (No-Execute / DEP) policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BcdNxPolicy {
    OptIn = 0,
    OptOut = 1,
    AlwaysOff = 2,
    AlwaysOn = 3,
}

/// BCD `pae` (Physical Address Extension) policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BcdPaePolicy {
    Default = 0,
    ForceEnable = 1,
    ForceDisable = 2,
}

/// BCD `bootstatuspolicy` setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BcdBootStatusPolicy {
    DisplayAllFailures = 0,
    IgnoreAllFailures = 1,
    IgnoreShutdownFailures = 2,
    IgnoreBootFailures = 3,
    IgnoreCheckpointFailures = 4,
    DisplayShutdownFailures = 5,
    DisplayBootFailures = 6,
    DisplayCheckpointFailures = 7,
}

/// BCD `hypervisorlaunchtype` setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HypervisorLaunchType {
    Off = 0,
    Auto = 1,
}

/// BCD device locator descriptor (partition, VHD, ramdisk, or boot device).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BcdDeviceLocator {
    Boot,
    Partition(String),
    Ramdisk {
        image_path: String,
        sdi_path: String,
    },
    Vhd {
        parent_partition: String,
        vhd_path: String,
    },
}

impl fmt::Display for BcdDeviceLocator {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Boot => write!(f, "boot"),
            Self::Partition(p) => write!(f, "partition={p}"),
            Self::Ramdisk {
                image_path,
                sdi_path,
            } => write!(f, "ramdisk=[boot]{image_path},{sdi_path}"),
            Self::Vhd {
                parent_partition,
                vhd_path,
            } => write!(f, "vhd=[{parent_partition}]{vhd_path}"),
        }
    }
}

/// BCD element identifier keys.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum BcdElementType {
    Device,
    ApplicationPath,
    Description,
    Locale,
    SystemRoot,
    OsLoaderOptions,
    NxPolicy,
    PaePolicy,
    QuietBoot,
    NoGuiBoot,
    TestSigning,
    BootStatusPolicy,
    HypervisorLaunchType,
    Timeout,
    DefaultObject,
    DisplayOrder,
    ResumeObject,
    IntegrityChecks,
    DebugEnabled,
    KernelPath,
    HalPath,
    Custom(u32),
}

/// Typed value stored in a BCD element.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BcdElementValue {
    Device(BcdDeviceLocator),
    String(String),
    StringList(Vec<String>),
    Integer(u64),
    Boolean(bool),
    NxPolicy(BcdNxPolicy),
    PaePolicy(BcdPaePolicy),
    BootStatusPolicy(BcdBootStatusPolicy),
    HypervisorLaunchType(HypervisorLaunchType),
}

/// One object in a BCD store, keyed by GUID and optionally an alias like `{bootmgr}`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BcdObject {
    pub guid: String,
    pub alias: Option<String>,
    pub object_type: BcdObjectType,
    pub elements: BTreeMap<BcdElementType, BcdElementValue>,
}

impl BcdObject {
    pub fn new(guid: impl Into<String>, alias: Option<&str>, object_type: BcdObjectType) -> Self {
        Self {
            guid: normalize_guid(&guid.into()),
            alias: alias.map(|a| a.to_ascii_lowercase()),
            object_type,
            elements: BTreeMap::new(),
        }
    }

    pub fn set(&mut self, key: BcdElementType, value: BcdElementValue) -> &mut Self {
        self.elements.insert(key, value);
        self
    }

    pub fn get(&self, key: BcdElementType) -> Option<&BcdElementValue> {
        self.elements.get(&key)
    }

    pub fn get_string(&self, key: BcdElementType) -> Option<&str> {
        match self.elements.get(&key) {
            Some(BcdElementValue::String(s)) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn get_bool(&self, key: BcdElementType) -> Option<bool> {
        match self.elements.get(&key) {
            Some(BcdElementValue::Boolean(b)) => Some(*b),
            _ => None,
        }
    }

    pub fn get_u64(&self, key: BcdElementType) -> Option<u64> {
        match self.elements.get(&key) {
            Some(BcdElementValue::Integer(v)) => Some(*v),
            _ => None,
        }
    }
}

/// In-memory Boot Configuration Data (`BCD`) hive store.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BcdStore {
    pub objects: BTreeMap<String, BcdObject>,
    pub is_uefi: bool,
}

impl BcdStore {
    pub fn new(is_uefi: bool) -> Self {
        Self {
            objects: BTreeMap::new(),
            is_uefi,
        }
    }

    /// Insert or replace a `BcdObject` by its normalized GUID.
    pub fn insert(&mut self, obj: BcdObject) {
        self.objects.insert(obj.guid.clone(), obj);
    }

    /// Look up a BCD object by GUID or well-known alias (`{bootmgr}`, `{current}`,
    /// `{default}`, `{memdiag}`, `{resume}`, `{ntldr}`).
    pub fn resolve(&self, id_or_alias: &str) -> Option<&BcdObject> {
        let key = normalize_guid(id_or_alias);
        match key.as_str() {
            "{bootmgr}" => self.objects.get(GUID_BOOTMGR),
            "{current}" => self.objects.get(GUID_CURRENT),
            "{memdiag}" => self.objects.get(GUID_MEMDIAG),
            "{resume}" => self.objects.get(GUID_RESUME),
            "{ntldr}" => self.objects.get(GUID_NTLDR),
            "{default}" => {
                let mgr = self.objects.get(GUID_BOOTMGR)?;
                let default_guid = mgr.get_string(BcdElementType::DefaultObject)?;
                self.resolve(default_guid)
            }
            _ => self.objects.get(&key).or_else(|| {
                self.objects
                    .values()
                    .find(|o| o.alias.as_deref() == Some(key.as_str()))
            }),
        }
    }

    /// Look up a mutable BCD object by GUID or alias.
    pub fn resolve_mut(&mut self, id_or_alias: &str) -> Option<&mut BcdObject> {
        let resolved_guid = self.resolve(id_or_alias)?.guid.clone();
        self.objects.get_mut(&resolved_guid)
    }

    /// Select the default OS loader object via `{bootmgr}` -> `DefaultObject`.
    pub fn select_default_os_loader(&self) -> Option<&BcdObject> {
        self.resolve("{default}")
            .or_else(|| self.resolve("{current}"))
    }

    /// Build a standard BCD store for a Vista/7/8.1/10/11 target.
    pub fn standard_windows(target: OsBootTarget, is_uefi: bool) -> Self {
        let mut store = Self::new(is_uefi);

        let loader_path = if is_uefi {
            "\\Windows\\system32\\winload.efi"
        } else {
            "\\Windows\\system32\\winload.exe"
        };
        let resume_path = if is_uefi {
            "\\Windows\\system32\\winresume.efi"
        } else {
            "\\Windows\\system32\\winresume.exe"
        };
        let memdiag_path = if is_uefi {
            "\\EFI\\Microsoft\\Boot\\memtest.efi"
        } else {
            "\\boot\\memtest.exe"
        };
        let hv_launch = match target {
            OsBootTarget::Win10 | OsBootTarget::Win11 => HypervisorLaunchType::Auto,
            _ => HypervisorLaunchType::Off,
        };

        let mut bootmgr = BcdObject::new(GUID_BOOTMGR, Some("{bootmgr}"), BcdObjectType::BootManager);
        bootmgr
            .set(
                BcdElementType::Device,
                BcdElementValue::Device(BcdDeviceLocator::Partition("C:".to_string())),
            )
            .set(
                BcdElementType::Description,
                BcdElementValue::String("Windows Boot Manager".to_string()),
            )
            .set(
                BcdElementType::Locale,
                BcdElementValue::String("en-US".to_string()),
            )
            .set(
                BcdElementType::DefaultObject,
                BcdElementValue::String(GUID_CURRENT.to_string()),
            )
            .set(
                BcdElementType::DisplayOrder,
                BcdElementValue::StringList(vec![GUID_CURRENT.to_string()]),
            )
            .set(BcdElementType::Timeout, BcdElementValue::Integer(30));
        store.insert(bootmgr);

        let mut current = BcdObject::new(GUID_CURRENT, Some("{current}"), BcdObjectType::OsLoader);
        current
            .set(
                BcdElementType::Device,
                BcdElementValue::Device(BcdDeviceLocator::Partition("C:".to_string())),
            )
            .set(
                BcdElementType::ApplicationPath,
                BcdElementValue::String(loader_path.to_string()),
            )
            .set(
                BcdElementType::Description,
                BcdElementValue::String(target.display_name().to_string()),
            )
            .set(
                BcdElementType::Locale,
                BcdElementValue::String("en-US".to_string()),
            )
            .set(
                BcdElementType::SystemRoot,
                BcdElementValue::String("\\Windows".to_string()),
            )
            .set(
                BcdElementType::OsLoaderOptions,
                BcdElementValue::String(String::new()),
            )
            .set(
                BcdElementType::NxPolicy,
                BcdElementValue::NxPolicy(BcdNxPolicy::OptIn),
            )
            .set(
                BcdElementType::PaePolicy,
                BcdElementValue::PaePolicy(BcdPaePolicy::Default),
            )
            .set(BcdElementType::QuietBoot, BcdElementValue::Boolean(false))
            .set(BcdElementType::NoGuiBoot, BcdElementValue::Boolean(false))
            .set(BcdElementType::TestSigning, BcdElementValue::Boolean(false))
            .set(
                BcdElementType::BootStatusPolicy,
                BcdElementValue::BootStatusPolicy(BcdBootStatusPolicy::DisplayAllFailures),
            )
            .set(
                BcdElementType::HypervisorLaunchType,
                BcdElementValue::HypervisorLaunchType(hv_launch),
            )
            .set(
                BcdElementType::ResumeObject,
                BcdElementValue::String(GUID_RESUME.to_string()),
            );
        store.insert(current);

        let mut resume = BcdObject::new(GUID_RESUME, Some("{resume}"), BcdObjectType::ResumeLoader);
        resume
            .set(
                BcdElementType::Device,
                BcdElementValue::Device(BcdDeviceLocator::Partition("C:".to_string())),
            )
            .set(
                BcdElementType::ApplicationPath,
                BcdElementValue::String(resume_path.to_string()),
            )
            .set(
                BcdElementType::Description,
                BcdElementValue::String("Windows Resume Application".to_string()),
            );
        store.insert(resume);

        let mut memdiag = BcdObject::new(GUID_MEMDIAG, Some("{memdiag}"), BcdObjectType::MemDiag);
        memdiag
            .set(
                BcdElementType::Device,
                BcdElementValue::Device(BcdDeviceLocator::Boot),
            )
            .set(
                BcdElementType::ApplicationPath,
                BcdElementValue::String(memdiag_path.to_string()),
            )
            .set(
                BcdElementType::Description,
                BcdElementValue::String("Windows Memory Diagnostic".to_string()),
            );
        store.insert(memdiag);

        store
    }
}

fn normalize_guid(s: &str) -> String {
    s.trim().to_ascii_lowercase()
}

/// BIOS/UEFI E820 physical memory region type.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u32)]
pub enum E820Type {
    Usable = 1,
    Reserved = 2,
    AcpiReclaimable = 3,
    AcpiNvs = 4,
    BadMemory = 5,
}

/// Physical memory range reported by firmware E820 or UEFI memory map.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct E820Entry {
    pub base_addr: u64,
    pub length: u64,
    pub region_type: E820Type,
}

/// NT `TYPE_OF_MEMORY` enum used in `MEMORY_ALLOCATION_DESCRIPTOR`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MemoryDescriptorType {
    LoaderFree,
    LoaderBad,
    LoaderLoadedProgram,
    LoaderFirmwareTemporary,
    LoaderFirmwarePermanent,
    LoaderOsloaderHeap,
    LoaderSystemCode,
    LoaderHalCode,
    LoaderBootDriver,
    LoaderRegistryData,
    LoaderNlsData,
    LoaderSpecialMemory,
}

/// Page-aligned NT `MEMORY_ALLOCATION_DESCRIPTOR` converted from E820.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MemoryDescriptor {
    pub memory_type: MemoryDescriptorType,
    pub base_page: u64,
    pub page_count: u64,
}

impl MemoryDescriptor {
    pub const fn base_address(&self) -> u64 {
        self.base_page * PAGE_SIZE
    }

    pub const fn byte_length(&self) -> u64 {
        self.page_count * PAGE_SIZE
    }
}

/// Convert firmware E820 entries into page-aligned NT `MemoryDescriptor` records.
pub fn e820_to_memory_descriptors(entries: &[E820Entry]) -> Vec<MemoryDescriptor> {
    let mut out = Vec::with_capacity(entries.len());
    for entry in entries {
        if entry.length == 0 {
            continue;
        }
        let memory_type = match entry.region_type {
            E820Type::Usable => MemoryDescriptorType::LoaderFree,
            E820Type::Reserved => MemoryDescriptorType::LoaderFirmwarePermanent,
            E820Type::AcpiReclaimable => MemoryDescriptorType::LoaderFirmwareTemporary,
            E820Type::AcpiNvs => MemoryDescriptorType::LoaderSpecialMemory,
            E820Type::BadMemory => MemoryDescriptorType::LoaderBad,
        };

        // For usable RAM, align inward so we never hand out partial non-RAM pages.
        // For reserved/ACPI/bad regions, align outward so the kernel never allocates them.
        let (start_page, end_page) = if entry.region_type == E820Type::Usable {
            let start = entry.base_addr.div_ceil(PAGE_SIZE);
            let end = entry.base_addr.saturating_add(entry.length) / PAGE_SIZE;
            (start, end)
        } else {
            let start = entry.base_addr / PAGE_SIZE;
            let end = entry
                .base_addr
                .saturating_add(entry.length)
                .div_ceil(PAGE_SIZE);
            (start, end)
        };

        if end_page > start_page {
            out.push(MemoryDescriptor {
                memory_type,
                base_page: start_page,
                page_count: end_page - start_page,
            });
        }
    }
    out.sort_by_key(|d| d.base_page);
    out
}

/// One loaded PE image entry in `LOADER_PARAMETER_BLOCK.LoadOrderListHead` (`KLDR_DATA_TABLE_ENTRY`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedModuleEntry {
    pub base_va: u64,
    pub entry_point_va: u64,
    pub size_of_image: u32,
    pub full_dll_name: String,
    pub base_dll_name: String,
    pub flags: u32,
}

/// NLS codepage and Unicode case tables mapped by `winload.exe` (`NLS_DATA_BLOCK`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NlsDataBlock {
    pub ansi_codepage_file: String,
    pub oem_codepage_file: String,
    pub unicode_case_file: String,
    pub ansi_table_va: u64,
    pub oem_table_va: u64,
    pub unicode_case_va: u64,
}

impl NlsDataBlock {
    /// Standard Western (CP-1252 / CP-437 / `l_intl.nls`) NLS block.
    pub fn standard_en_us(base_va: u64) -> Self {
        Self {
            ansi_codepage_file: "c_1252.nls".to_string(),
            oem_codepage_file: "c_437.nls".to_string(),
            unicode_case_file: "l_intl.nls".to_string(),
            ansi_table_va: base_va,
            oem_table_va: base_va + 0x0001_0000,
            unicode_case_va: base_va + 0x0002_0000,
        }
    }
}

/// Hyper-V / virtualizer enlightenments passed to `ntoskrnl.exe` by `winload.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HypervisorEnlightenments {
    pub launch_type: HypervisorLaunchType,
    pub apic_assist: bool,
    pub relaxed_timing: bool,
    pub msr_apic_access: bool,
    pub synic_enabled: bool,
    pub remote_tlb_flush: bool,
    pub apic_frequency_hz: u64,
}

impl HypervisorEnlightenments {
    pub const fn for_launch_type(launch_type: HypervisorLaunchType) -> Self {
        match launch_type {
            HypervisorLaunchType::Off => Self {
                launch_type,
                apic_assist: false,
                relaxed_timing: false,
                msr_apic_access: false,
                synic_enabled: false,
                remote_tlb_flush: false,
                apic_frequency_hz: 0,
            },
            HypervisorLaunchType::Auto => Self {
                launch_type,
                apic_assist: true,
                relaxed_timing: true,
                msr_apic_access: true,
                synic_enabled: true,
                remote_tlb_flush: true,
                apic_frequency_hz: 1_000_000_000,
            },
        }
    }
}

/// NT `LOADER_PARAMETER_BLOCK` handed off by `winload.exe` straight into `KiSystemStartup` (Phase 0).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoaderParameterBlock {
    pub os_major_version: u32,
    pub os_minor_version: u32,
    pub build_number: u32,
    pub is_64bit: bool,
    pub is_uefi: bool,
    pub system_root: String,
    pub kernel_path: String,
    pub hal_path: String,
    pub load_options: String,
    pub memory_descriptors: Vec<MemoryDescriptor>,
    pub loaded_modules: Vec<LoadedModuleEntry>,
    pub nls_data: NlsDataBlock,
    pub acpi_rsdp_phys: u64,
    pub hypervisor: HypervisorEnlightenments,
    pub registry_base_va: u64,
    pub registry_length: u32,
    pub nx_policy: BcdNxPolicy,
    pub pae_policy: BcdPaePolicy,
    pub quiet_boot: bool,
    pub no_gui_boot: bool,
    pub test_signing: bool,
    pub boot_status_policy: BcdBootStatusPolicy,
}

impl LoaderParameterBlock {
    /// Total usable `LoaderFree` RAM in bytes.
    pub fn usable_memory_bytes(&self) -> u64 {
        self.memory_descriptors
            .iter()
            .filter(|d| d.memory_type == MemoryDescriptorType::LoaderFree)
            .map(MemoryDescriptor::byte_length)
            .sum()
    }
}

/// Context for `winresume.exe` / `winresume.efi` hibernation resume.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinresumeContext {
    pub resume_object_guid: String,
    pub application_path: String,
    pub hiberfil_path: String,
    pub image_pages: u64,
    pub integrity_verified: bool,
}

impl WinresumeContext {
    pub fn from_bcd(store: &BcdStore, image_pages: u64) -> Option<Self> {
        let resume = store.resolve("{resume}")?;
        let application_path = resume
            .get_string(BcdElementType::ApplicationPath)
            .unwrap_or("\\Windows\\system32\\winresume.exe")
            .to_string();
        Some(Self {
            resume_object_guid: resume.guid.clone(),
            application_path,
            hiberfil_path: "\\hiberfil.sys".to_string(),
            image_pages,
            integrity_verified: true,
        })
    }
}

/// Errors produced by `WinloadContext` while building the Phase 0 handoff.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WinloadError {
    MissingDefaultEntry,
    EmptyMemoryMap,
}

impl fmt::Display for WinloadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingDefaultEntry => write!(f, "BCD store has no default OS loader entry"),
            Self::EmptyMemoryMap => write!(f, "firmware E820 memory map is empty"),
        }
    }
}

/// `winload.exe` / `winload.efi` boot context that builds `LOADER_PARAMETER_BLOCK`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinloadContext {
    pub target: OsBootTarget,
    pub bcd_entry_guid: String,
    pub application_path: String,
    pub loader_block: LoaderParameterBlock,
    pub resume_context: Option<WinresumeContext>,
}

impl WinloadContext {
    /// Standard E820 map for a virtualized PC with `ram_mb` MiB of memory.
    pub fn standard_e820(ram_mb: u64) -> Vec<E820Entry> {
        let total_bytes = ram_mb.max(64) * 1024 * 1024;
        let low_usable = 0x0009_FC00u64;
        let high_start = 0x0010_0000u64;
        let high_len = total_bytes.saturating_sub(high_start + 0x0010_0000);
        let acpi_reclaim_base = high_start + high_len;
        let acpi_nvs_base = acpi_reclaim_base + 0x0008_0000;

        vec![
            E820Entry {
                base_addr: 0x0000_0000,
                length: low_usable,
                region_type: E820Type::Usable,
            },
            E820Entry {
                base_addr: 0x0009_FC00,
                length: 0x0006_0400,
                region_type: E820Type::Reserved,
            },
            E820Entry {
                base_addr: high_start,
                length: high_len,
                region_type: E820Type::Usable,
            },
            E820Entry {
                base_addr: acpi_reclaim_base,
                length: 0x0008_0000,
                region_type: E820Type::AcpiReclaimable,
            },
            E820Entry {
                base_addr: acpi_nvs_base,
                length: 0x0008_0000,
                region_type: E820Type::AcpiNvs,
            },
        ]
    }

    /// Build a `WinloadContext` and `LOADER_PARAMETER_BLOCK` from a `BcdStore`,
    /// firmware E820 map, ACPI RSDP physical address, and optional extra boot driver names.
    pub fn from_bcd(
        target: OsBootTarget,
        store: &BcdStore,
        e820: &[E820Entry],
        acpi_rsdp_phys: u64,
        boot_drivers: &[&str],
    ) -> Result<Self, WinloadError> {
        let entry = store
            .select_default_os_loader()
            .ok_or(WinloadError::MissingDefaultEntry)?;
        if e820.is_empty() {
            return Err(WinloadError::EmptyMemoryMap);
        }

        let (os_major, os_minor, build_number) = target_nt_version(target);
        let is_64bit = target.is_64bit_capable();
        let system_root = entry
            .get_string(BcdElementType::SystemRoot)
            .unwrap_or("\\Windows")
            .to_string();
        let application_path = entry
            .get_string(BcdElementType::ApplicationPath)
            .unwrap_or(if store.is_uefi {
                "\\Windows\\system32\\winload.efi"
            } else {
                "\\Windows\\system32\\winload.exe"
            })
            .to_string();
        let kernel_name = entry
            .get_string(BcdElementType::KernelPath)
            .unwrap_or("ntoskrnl.exe");
        let hal_name = entry.get_string(BcdElementType::HalPath).unwrap_or("hal.dll");
        let kernel_path = format!("{system_root}\\system32\\{kernel_name}");
        let hal_path = format!("{system_root}\\system32\\{hal_name}");

        let nx_policy = match entry.get(BcdElementType::NxPolicy) {
            Some(BcdElementValue::NxPolicy(p)) => *p,
            _ => BcdNxPolicy::OptIn,
        };
        let pae_policy = match entry.get(BcdElementType::PaePolicy) {
            Some(BcdElementValue::PaePolicy(p)) => *p,
            _ => BcdPaePolicy::Default,
        };
        let quiet_boot = entry.get_bool(BcdElementType::QuietBoot).unwrap_or(false);
        let no_gui_boot = entry.get_bool(BcdElementType::NoGuiBoot).unwrap_or(false);
        let test_signing = entry.get_bool(BcdElementType::TestSigning).unwrap_or(false);
        let boot_status_policy = match entry.get(BcdElementType::BootStatusPolicy) {
            Some(BcdElementValue::BootStatusPolicy(p)) => *p,
            _ => BcdBootStatusPolicy::DisplayAllFailures,
        };
        let hv_launch = match entry.get(BcdElementType::HypervisorLaunchType) {
            Some(BcdElementValue::HypervisorLaunchType(h)) => *h,
            _ => HypervisorLaunchType::Off,
        };

        let mut load_options = entry
            .get_string(BcdElementType::OsLoaderOptions)
            .unwrap_or("")
            .to_string();
        if no_gui_boot && !load_options.to_ascii_uppercase().contains("NOGUIBOOT") {
            if !load_options.is_empty() {
                load_options.push(' ');
            }
            load_options.push_str("/NOGUIBOOT");
        }
        if test_signing && !load_options.to_ascii_uppercase().contains("TESTSIGNING") {
            if !load_options.is_empty() {
                load_options.push(' ');
            }
            load_options.push_str("/TESTSIGNING");
        }

        let memory_descriptors = e820_to_memory_descriptors(e820);

        // Place kernel, HAL, KDCOM, CI, and boot drivers into canonical kernel VA space.
        let kernel_base: u64 = if is_64bit {
            0xFFFF_F800_0200_0000
        } else {
            0x804D_7000
        };
        let mut next_va = kernel_base;
        let mut loaded_modules = Vec::new();

        let core_modules: &[(&str, &str, u32)] = &[
            (&kernel_path, kernel_name, 0x00A0_0000),
            (&hal_path, hal_name, 0x0008_0000),
            (
                "\\Windows\\system32\\kdcom.dll",
                "kdcom.dll",
                0x0001_0000,
            ),
            ("\\Windows\\system32\\CI.dll", "CI.dll", 0x000C_0000),
            (
                "\\Windows\\system32\\CLFS.SYS",
                "CLFS.SYS",
                0x0006_0000,
            ),
        ];

        for &(full_name, base_name, size) in core_modules {
            loaded_modules.push(LoadedModuleEntry {
                base_va: next_va,
                entry_point_va: next_va + 0x1000,
                size_of_image: size,
                full_dll_name: full_name.to_string(),
                base_dll_name: base_name.to_string(),
                flags: 0x0000_0004,
            });
            next_va += u64::from(size);
        }

        for drv in boot_drivers {
            let full_name = format!("{system_root}\\system32\\drivers\\{drv}");
            let size = 0x0004_0000u32;
            loaded_modules.push(LoadedModuleEntry {
                base_va: next_va,
                entry_point_va: next_va + 0x1000,
                size_of_image: size,
                full_dll_name: full_name,
                base_dll_name: (*drv).to_string(),
                flags: 0x0000_0004,
            });
            next_va += u64::from(size);
        }

        let nls_va = next_va;
        let nls_data = NlsDataBlock::standard_en_us(nls_va);
        let registry_base_va = nls_va + 0x0010_0000;
        let registry_length = 0x0080_0000;

        let loader_block = LoaderParameterBlock {
            os_major_version: os_major,
            os_minor_version: os_minor,
            build_number,
            is_64bit,
            is_uefi: store.is_uefi,
            system_root,
            kernel_path,
            hal_path,
            load_options,
            memory_descriptors,
            loaded_modules,
            nls_data,
            acpi_rsdp_phys,
            hypervisor: HypervisorEnlightenments::for_launch_type(hv_launch),
            registry_base_va,
            registry_length,
            nx_policy,
            pae_policy,
            quiet_boot,
            no_gui_boot,
            test_signing,
            boot_status_policy,
        };

        let resume_context = WinresumeContext::from_bcd(store, 0);

        Ok(Self {
            target,
            bcd_entry_guid: entry.guid.clone(),
            application_path,
            loader_block,
            resume_context,
        })
    }
}

const fn target_nt_version(target: OsBootTarget) -> (u32, u32, u32) {
    match target {
        OsBootTarget::Vista => (6, 0, 6002),
        OsBootTarget::Win7 => (6, 1, 7601),
        OsBootTarget::Win81 => (6, 3, 9600),
        OsBootTarget::Win10 => (10, 0, 19045),
        OsBootTarget::Win11 => (10, 0, 22631),
        OsBootTarget::WinXp => (5, 1, 2600),
        OsBootTarget::Win2k => (5, 0, 2195),
        OsBootTarget::Nt4 => (4, 0, 1381),
        OsBootTarget::Nt3x => (3, 51, 1057),
        _ => (6, 1, 7601),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bcd_store_resolves_all_well_known_aliases() {
        let store = BcdStore::standard_windows(OsBootTarget::Win10, true);

        let bootmgr = store.resolve("{bootmgr}").unwrap();
        assert_eq!(bootmgr.guid, GUID_BOOTMGR);
        assert_eq!(bootmgr.get_u64(BcdElementType::Timeout), Some(30));

        let current = store.resolve("{current}").unwrap();
        let default = store.resolve("{default}").unwrap();
        assert_eq!(current.guid, default.guid);
        assert_eq!(
            current.get_string(BcdElementType::ApplicationPath),
            Some("\\Windows\\system32\\winload.efi")
        );
        assert_eq!(
            current.get_string(BcdElementType::SystemRoot),
            Some("\\Windows")
        );

        let memdiag = store.resolve("{memdiag}").unwrap();
        assert_eq!(memdiag.guid, GUID_MEMDIAG);

        let resume = store.resolve("{resume}").unwrap();
        assert_eq!(resume.guid, GUID_RESUME);
    }

    #[test]
    fn e820_conversion_aligns_pages_safely() {
        let e820 = vec![
            E820Entry {
                base_addr: 0x0000_0000,
                length: 0x0009_FC00, // not page aligned at end -> rounds down to 0x9F pages
                region_type: E820Type::Usable,
            },
            E820Entry {
                base_addr: 0x0009_FC00, // reserved -> rounds outward
                length: 0x0000_0400,
                region_type: E820Type::Reserved,
            },
            E820Entry {
                base_addr: 0x0010_0000,
                length: 0x0400_0000,
                region_type: E820Type::Usable,
            },
        ];

        let descs = e820_to_memory_descriptors(&e820);
        assert_eq!(descs.len(), 3);
        assert_eq!(descs[0].memory_type, MemoryDescriptorType::LoaderFree);
        assert_eq!(descs[0].base_page, 0);
        assert_eq!(descs[0].page_count, 0x9F);

        assert_eq!(
            descs[1].memory_type,
            MemoryDescriptorType::LoaderFirmwarePermanent
        );
        assert_eq!(descs[1].base_page, 0x9F);
        assert_eq!(descs[1].page_count, 1);

        assert_eq!(descs[2].memory_type, MemoryDescriptorType::LoaderFree);
        assert_eq!(descs[2].base_page, 0x100);
        assert_eq!(descs[2].page_count, 0x4000);
    }

    #[test]
    fn winload_builds_phase0_loader_parameter_block() {
        let mut store = BcdStore::standard_windows(OsBootTarget::Win11, true);
        let cur = store.resolve_mut("{current}").unwrap();
        cur.set(BcdElementType::TestSigning, BcdElementValue::Boolean(true))
            .set(BcdElementType::NoGuiBoot, BcdElementValue::Boolean(true))
            .set(
                BcdElementType::BootStatusPolicy,
                BcdElementValue::BootStatusPolicy(BcdBootStatusPolicy::IgnoreAllFailures),
            );

        let e820 = WinloadContext::standard_e820(2048);
        let ctx = WinloadContext::from_bcd(
            OsBootTarget::Win11,
            &store,
            &e820,
            0x000E_0020,
            &["acpi.sys", "pci.sys", "storahci.sys", "ntfs.sys"],
        )
        .unwrap();

        let lpb = &ctx.loader_block;
        assert_eq!((lpb.os_major_version, lpb.os_minor_version), (10, 0));
        assert!(lpb.is_64bit);
        assert!(lpb.is_uefi);
        assert_eq!(lpb.kernel_path, "\\Windows\\system32\\ntoskrnl.exe");
        assert_eq!(lpb.hal_path, "\\Windows\\system32\\hal.dll");
        assert_eq!(lpb.nls_data.ansi_codepage_file, "c_1252.nls");
        assert_eq!(lpb.nls_data.unicode_case_file, "l_intl.nls");
        assert_eq!(lpb.acpi_rsdp_phys, 0x000E_0020);
        assert!(lpb.hypervisor.apic_assist);
        assert!(lpb.test_signing);
        assert!(lpb.no_gui_boot);
        assert!(lpb.load_options.contains("/TESTSIGNING"));
        assert!(lpb.load_options.contains("/NOGUIBOOT"));
        assert_eq!(
            lpb.boot_status_policy,
            BcdBootStatusPolicy::IgnoreAllFailures
        );
        // 5 core modules + 4 boot drivers
        assert_eq!(lpb.loaded_modules.len(), 9);
        assert!(lpb.usable_memory_bytes() > 1024 * 1024 * 1024);
        assert!(ctx.resume_context.is_some());
    }

    #[test]
    fn win7_bios_boot_disables_hypervisor_by_default() {
        let store = BcdStore::standard_windows(OsBootTarget::Win7, false);
        let e820 = WinloadContext::standard_e820(1024);
        let ctx = WinloadContext::from_bcd(OsBootTarget::Win7, &store, &e820, 0x000E_0000, &[])
            .unwrap();

        assert_eq!(ctx.application_path, "\\Windows\\system32\\winload.exe");
        assert!(!ctx.loader_block.is_uefi);
        assert_eq!(
            ctx.loader_block.hypervisor.launch_type,
            HypervisorLaunchType::Off
        );
        assert!(!ctx.loader_block.hypervisor.apic_assist);
    }
}
