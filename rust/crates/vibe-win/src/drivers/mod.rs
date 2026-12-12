//! 100% Rust Windows Boot Driver Stack for vibeOS.
//!
//! Modules:
//! - [`hal`]: `hal.dll` / `halmacpi.dll` / `halmps.dll` (IRQL state machine, spinlocks, calibration-free QPC/TSC, virtual timers).
//! - [`pnp`]: Kernel PnP Manager, `acpi.sys`, and `pci.sys` (pre-enumerated virtual hardware tree, `IRP_MJ_PNP`, `IRP_MJ_POWER`).
//! - [`storage`]: `partmgr.sys`, `volmgr.sys`, `mountmgr.sys`, and `fltmgr.sys` (instant volume mounting, DOS path resolution, minifilters).
//! - [`ci`]: `ci.dll` (Code Integrity fast path + catalog cache) and `ksecdd.sys` (kernel RNG and memory encryption).

pub mod ci;
pub mod hal;
pub mod pnp;
pub mod storage;

use std::collections::BTreeMap;

pub use ci::{
    CiImageHeaderInfo, CiPolicyMode, CiSignatureState, CiValidationResult, CodeIntegrity,
    IOCTL_KSEC_CONNECT_LSA, IOCTL_KSEC_DECRYPT_MEMORY, IOCTL_KSEC_DECRYPT_MEMORY_CROSS_PROC,
    IOCTL_KSEC_ENCRYPT_MEMORY, IOCTL_KSEC_ENCRYPT_MEMORY_CROSS_PROC, IOCTL_KSEC_RNG,
    IOCTL_KSEC_RNG_REKEY, KSEC_ENCRYPT_BLOCK_SIZE, KsecDriver, KsecEncryptScope, sha256,
};
pub use hal::{
    APC_LEVEL, BASE_FILETIME_100NS, CLOCK_LEVEL, CMCI_LEVEL, DEFAULT_QPC_FREQUENCY_HZ,
    DEFAULT_TSC_FREQUENCY_HZ, DIRQL, DIRQL_BASE, DIRQL_MAX, DISPATCH_LEVEL, HIGH_LEVEL,
    HalState, HalVariant, IPI_LEVEL, Irql, IrqlTransition, PASSIVE_LEVEL, POWER_LEVEL,
    PROFILE_LEVEL, SpinLock, TimerSource, VirtualTimer, is_dirql,
};
pub use pnp::{
    BusType, DevNode, DevNodeState, DeviceCapabilities, DevicePowerState, DeviceRelationType,
    IRP_MN_CANCEL_REMOVE_DEVICE, IRP_MN_CANCEL_STOP_DEVICE, IRP_MN_POWER_SEQUENCE,
    IRP_MN_QUERY_CAPABILITIES, IRP_MN_QUERY_DEVICE_RELATIONS, IRP_MN_QUERY_DEVICE_TEXT,
    IRP_MN_QUERY_ID, IRP_MN_QUERY_PNP_DEVICE_STATE, IRP_MN_QUERY_POWER,
    IRP_MN_QUERY_REMOVE_DEVICE, IRP_MN_QUERY_RESOURCE_REQUIREMENTS, IRP_MN_QUERY_RESOURCES,
    IRP_MN_QUERY_STOP_DEVICE, IRP_MN_REMOVE_DEVICE, IRP_MN_SET_POWER, IRP_MN_START_DEVICE,
    IRP_MN_STOP_DEVICE, IRP_MN_SURPRISE_REMOVAL, IRP_MN_WAIT_WAKE, PnpManager, QueryIdType,
    ResourceDescriptor, SystemPowerState,
};
pub use storage::{
    DiskInfo, FltCallbackData, FltCallbackFn, FltCallbackStatus, FltFilterRecord, FltMgr,
    FltOperation, IOCTL_MOUNTMGR_CREATE_POINT, IOCTL_MOUNTMGR_DELETE_POINTS,
    IOCTL_MOUNTMGR_QUERY_DOS_VOLUME_PATH, IOCTL_MOUNTMGR_QUERY_DOS_VOLUME_PATHS,
    IOCTL_MOUNTMGR_QUERY_POINTS, MountMgr, MountPoint, PartMgr, PartitionInfo, PartitionStyle,
    StorageStack, VolMgr, VolumeInfo, parse_altitude,
};

/// Windows NT kernel status code (`NTSTATUS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct NtStatus(pub u32);

impl NtStatus {
    pub const STATUS_SUCCESS: Self = Self(0x0000_0000);
    pub const STATUS_PENDING: Self = Self(0x0000_0103);
    pub const STATUS_BUFFER_OVERFLOW: Self = Self(0x8000_0005);
    pub const STATUS_UNSUCCESSFUL: Self = Self(0xC000_0001);
    pub const STATUS_NOT_IMPLEMENTED: Self = Self(0xC000_0002);
    pub const STATUS_INVALID_PARAMETER: Self = Self(0xC000_000D);
    pub const STATUS_NO_SUCH_DEVICE: Self = Self(0xC000_000E);
    pub const STATUS_INVALID_DEVICE_REQUEST: Self = Self(0xC000_0010);
    pub const STATUS_ACCESS_DENIED: Self = Self(0xC000_0022);
    pub const STATUS_BUFFER_TOO_SMALL: Self = Self(0xC000_0023);
    pub const STATUS_OBJECT_NAME_NOT_FOUND: Self = Self(0xC000_0034);
    pub const STATUS_OBJECT_NAME_COLLISION: Self = Self(0xC000_0035);
    pub const STATUS_INSUFFICIENT_RESOURCES: Self = Self(0xC000_009A);
    pub const STATUS_NOT_SUPPORTED: Self = Self(0xC000_00BB);
    pub const STATUS_INVALID_IMAGE_HASH: Self = Self(0xC000_0428);
    pub const STATUS_IMAGE_CERT_REVOKED: Self = Self(0xC000_0603);

    /// Returns true if severity bits `[31:30]` are `00` (Success) or `01` (Informational).
    pub const fn is_success(self) -> bool {
        (self.0 & 0x8000_0000) == 0
    }

    /// Returns true if severity bits `[31:30]` are `11` (Error).
    pub const fn is_error(self) -> bool {
        (self.0 & 0xC000_0000) == 0xC000_0000
    }

    pub const fn is_pending(self) -> bool {
        self.0 == Self::STATUS_PENDING.0
    }
}

/// WDM I/O Request Packet major function code (`IRP_MJ_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum IrpMajor {
    Create = 0x00,
    CreateNamedPipe = 0x01,
    Close = 0x02,
    Read = 0x03,
    Write = 0x04,
    QueryInformation = 0x05,
    SetInformation = 0x06,
    QueryEa = 0x07,
    SetEa = 0x08,
    FlushBuffers = 0x09,
    QueryVolumeInformation = 0x0A,
    SetVolumeInformation = 0x0B,
    DirectoryControl = 0x0C,
    FileSystemControl = 0x0D,
    DeviceControl = 0x0E,
    InternalDeviceControl = 0x0F,
    Shutdown = 0x10,
    LockControl = 0x11,
    Cleanup = 0x12,
    CreateMailslot = 0x13,
    QuerySecurity = 0x14,
    SetSecurity = 0x15,
    Power = 0x16,
    SystemControl = 0x17,
    DeviceChange = 0x18,
    QueryQuota = 0x19,
    SetQuota = 0x1A,
    Pnp = 0x1B,
}

impl IrpMajor {
    pub const fn as_u8(self) -> u8 {
        self as u8
    }

    pub const fn from_u8(value: u8) -> Option<Self> {
        match value {
            0x00 => Some(Self::Create),
            0x01 => Some(Self::CreateNamedPipe),
            0x02 => Some(Self::Close),
            0x03 => Some(Self::Read),
            0x04 => Some(Self::Write),
            0x05 => Some(Self::QueryInformation),
            0x06 => Some(Self::SetInformation),
            0x07 => Some(Self::QueryEa),
            0x08 => Some(Self::SetEa),
            0x09 => Some(Self::FlushBuffers),
            0x0A => Some(Self::QueryVolumeInformation),
            0x0B => Some(Self::SetVolumeInformation),
            0x0C => Some(Self::DirectoryControl),
            0x0D => Some(Self::FileSystemControl),
            0x0E => Some(Self::DeviceControl),
            0x0F => Some(Self::InternalDeviceControl),
            0x10 => Some(Self::Shutdown),
            0x11 => Some(Self::LockControl),
            0x12 => Some(Self::Cleanup),
            0x13 => Some(Self::CreateMailslot),
            0x14 => Some(Self::QuerySecurity),
            0x15 => Some(Self::SetSecurity),
            0x16 => Some(Self::Power),
            0x17 => Some(Self::SystemControl),
            0x18 => Some(Self::DeviceChange),
            0x19 => Some(Self::QueryQuota),
            0x1A => Some(Self::SetQuota),
            0x1B => Some(Self::Pnp),
            _ => None,
        }
    }
}

/// `IO_STATUS_BLOCK` attached to every IRP.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct IoStatusBlock {
    pub status: NtStatus,
    pub information: usize,
}

/// WDM I/O Request Packet (`IRP`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Irp {
    pub id: u64,
    pub major: IrpMajor,
    pub minor: u8,
    pub ioctl_code: u32,
    pub target_device: String,
    pub file_path: Option<String>,
    pub input_buffer: Vec<u8>,
    pub output_buffer: Vec<u8>,
    pub output_capacity: usize,
    pub io_status: IoStatusBlock,
    pub cancel: bool,
    pub completed: bool,
}

impl Irp {
    pub fn new(major: IrpMajor, minor: u8, target_device: impl Into<String>) -> Self {
        Self {
            id: 0,
            major,
            minor,
            ioctl_code: 0,
            target_device: target_device.into(),
            file_path: None,
            input_buffer: Vec::new(),
            output_buffer: Vec::new(),
            output_capacity: 0,
            io_status: IoStatusBlock::default(),
            cancel: false,
            completed: false,
        }
    }

    pub fn ioctl(
        target_device: impl Into<String>,
        ioctl_code: u32,
        input_buffer: Vec<u8>,
        output_capacity: usize,
    ) -> Self {
        Self {
            id: 0,
            major: IrpMajor::DeviceControl,
            minor: 0,
            ioctl_code,
            target_device: target_device.into(),
            file_path: None,
            input_buffer,
            output_buffer: Vec::new(),
            output_capacity,
            io_status: IoStatusBlock::default(),
            cancel: false,
            completed: false,
        }
    }

    pub fn pnp(target_device: impl Into<String>, minor: u8) -> Self {
        Self::new(IrpMajor::Pnp, minor, target_device)
    }

    pub fn power(target_device: impl Into<String>, minor: u8) -> Self {
        Self::new(IrpMajor::Power, minor, target_device)
    }

    /// Marks the IRP complete (`IoCompleteRequest`) and returns `status`.
    pub fn complete(&mut self, status: NtStatus, information: usize) -> NtStatus {
        self.io_status = IoStatusBlock {
            status,
            information,
        };
        self.completed = true;
        status
    }
}

/// Device category (`FILE_DEVICE_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DeviceType {
    Disk,
    CdRom,
    FileSystem,
    Keyboard,
    Mouse,
    Network,
    Video,
    BusExtender,
    Ksec,
    MountMgr,
    PartMgr,
    VolMgr,
    FltMgr,
    Unknown,
}

/// Kernel device object (`DEVICE_OBJECT`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceObject {
    pub name: String,
    pub symlink: Option<String>,
    pub driver_name: String,
    pub device_type: DeviceType,
    pub characteristics: u32,
    pub flags: u32,
    pub attached_device: Option<String>,
    pub stack_size: u8,
    pub extension: BTreeMap<String, String>,
}

impl DeviceObject {
    pub fn new(
        name: impl Into<String>,
        driver_name: impl Into<String>,
        device_type: DeviceType,
    ) -> Self {
        Self {
            name: name.into(),
            symlink: None,
            driver_name: driver_name.into(),
            device_type,
            characteristics: 0,
            flags: 0,
            attached_device: None,
            stack_size: 1,
            extension: BTreeMap::new(),
        }
    }
}

/// Kernel driver object (`DRIVER_OBJECT`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriverObject {
    pub name: String,
    pub image_path: String,
    pub devices: Vec<String>,
    pub supported_majors: Vec<IrpMajor>,
    pub load_order_group: String,
    pub initialized: bool,
    pub unloadable: bool,
}

impl DriverObject {
    pub fn new(
        name: impl Into<String>,
        image_path: impl Into<String>,
        load_order_group: impl Into<String>,
        supported_majors: Vec<IrpMajor>,
    ) -> Self {
        Self {
            name: name.into(),
            image_path: image_path.into(),
            devices: Vec::new(),
            supported_majors,
            load_order_group: load_order_group.into(),
            initialized: true,
            unloadable: false,
        }
    }
}

/// Unified 100% Rust Windows boot driver stack.
#[derive(Debug, Clone)]
pub struct DriverStack {
    pub hal: HalState,
    pub pnp: PnpManager,
    pub storage: StorageStack,
    pub ci: CodeIntegrity,
    pub ksec: KsecDriver,
    pub drivers: BTreeMap<String, DriverObject>,
    pub devices: BTreeMap<String, DeviceObject>,
    next_irp_id: u64,
}

impl DriverStack {
    /// Boots the complete vibeOS Rust driver stack with zero hardware wizard prompts,
    /// zero calibration stalls, and pre-mounted `C:` / `D:` volumes.
    pub fn boot_vibeos(variant: HalVariant, cpu_count: u32) -> Self {
        let mut stack = Self {
            hal: HalState::new(variant, cpu_count),
            pnp: PnpManager::new_vibeos_default(),
            storage: StorageStack::new_vibeos_default(),
            ci: CodeIntegrity::new(),
            ksec: KsecDriver::default(),
            drivers: BTreeMap::new(),
            devices: BTreeMap::new(),
            next_irp_id: 1,
        };

        let boot_drivers = [
            (
                r"\Driver\ACPI",
                r"\SystemRoot\System32\drivers\acpi.sys",
                "Boot Bus Extender",
                vec![IrpMajor::Pnp, IrpMajor::Power, IrpMajor::SystemControl],
            ),
            (
                r"\Driver\pci",
                r"\SystemRoot\System32\drivers\pci.sys",
                "Boot Bus Extender",
                vec![IrpMajor::Pnp, IrpMajor::Power],
            ),
            (
                r"\Driver\partmgr",
                r"\SystemRoot\System32\drivers\partmgr.sys",
                "Boot Bus Extender",
                vec![IrpMajor::DeviceControl, IrpMajor::Pnp, IrpMajor::Power],
            ),
            (
                r"\Driver\volmgr",
                r"\SystemRoot\System32\drivers\volmgr.sys",
                "System Bus Extender",
                vec![IrpMajor::DeviceControl, IrpMajor::Pnp, IrpMajor::Power],
            ),
            (
                r"\Driver\MountMgr",
                r"\SystemRoot\System32\drivers\mountmgr.sys",
                "System Bus Extender",
                vec![IrpMajor::Create, IrpMajor::Close, IrpMajor::DeviceControl],
            ),
            (
                r"\FileSystem\FltMgr",
                r"\SystemRoot\System32\drivers\fltmgr.sys",
                "FSFilter Infrastructure",
                vec![
                    IrpMajor::Create,
                    IrpMajor::Read,
                    IrpMajor::Write,
                    IrpMajor::Cleanup,
                    IrpMajor::Close,
                ],
            ),
            (
                r"\Driver\KsecDD",
                r"\SystemRoot\System32\drivers\ksecdd.sys",
                "Boot Bus Extender",
                vec![IrpMajor::Create, IrpMajor::Close, IrpMajor::DeviceControl],
            ),
        ];

        for (name, image, group, majors) in boot_drivers {
            stack.register_driver(DriverObject::new(name, image, group, majors));
        }

        let mut mount_dev = DeviceObject::new(
            r"\Device\MountPointManager",
            r"\Driver\MountMgr",
            DeviceType::MountMgr,
        );
        mount_dev.symlink = Some(r"\DosDevices\MountPointManager".to_string());
        stack.register_device(mount_dev);

        let mut ksec_dev =
            DeviceObject::new(r"\Device\KsecDD", r"\Driver\KsecDD", DeviceType::Ksec);
        ksec_dev.symlink = Some(r"\DosDevices\KsecDD".to_string());
        stack.register_device(ksec_dev);

        stack.register_device(DeviceObject::new(
            r"\Device\HarddiskVolume1",
            r"\Driver\volmgr",
            DeviceType::VolMgr,
        ));
        stack.register_device(DeviceObject::new(
            r"\Device\Harddisk0\Partition1",
            r"\Driver\partmgr",
            DeviceType::PartMgr,
        ));

        stack
    }

    pub fn register_driver(&mut self, driver: DriverObject) {
        self.drivers.insert(driver.name.clone(), driver);
    }

    pub fn register_device(&mut self, device: DeviceObject) {
        if let Some(drv) = self.drivers.get_mut(&device.driver_name) {
            if !drv.devices.contains(&device.name) {
                drv.devices.push(device.name.clone());
            }
        }
        self.devices.insert(device.name.clone(), device);
    }

    /// Routes an IRP to the appropriate Rust boot driver (`IoCallDriver`).
    pub fn dispatch_irp(&mut self, irp: &mut Irp) -> NtStatus {
        if irp.id == 0 {
            irp.id = self.next_irp_id;
            self.next_irp_id = self.next_irp_id.saturating_add(1);
        }

        match irp.major {
            IrpMajor::Pnp => self.pnp.dispatch_pnp(irp),
            IrpMajor::Power => self.pnp.dispatch_power(irp),
            IrpMajor::DeviceControl => {
                if irp.target_device.eq_ignore_ascii_case(r"\Device\MountPointManager")
                    || irp.target_device.eq_ignore_ascii_case(r"\DosDevices\MountPointManager")
                {
                    self.storage.mountmgr.dispatch_ioctl(irp)
                } else if irp.target_device.eq_ignore_ascii_case(r"\Device\KsecDD")
                    || irp.target_device.eq_ignore_ascii_case(r"\DosDevices\KsecDD")
                {
                    self.ksec.dispatch_ioctl(irp)
                } else {
                    irp.complete(NtStatus::STATUS_NO_SUCH_DEVICE, 0)
                }
            }
            IrpMajor::Create => {
                let path = irp.file_path.clone().unwrap_or_default();
                let mut cb = FltCallbackData::new_create(irp.target_device.clone(), path);
                let st = self.storage.fltmgr.run_create_chain(&mut cb);
                irp.complete(st, 0)
            }
            _ => irp.complete(NtStatus::STATUS_NOT_SUPPORTED, 0),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_boot_driver_stack_initializes_and_dispatches_irps() {
        let mut stack = DriverStack::boot_vibeos(HalVariant::HalMacpi, 4);

        // All core boot drivers and device objects are registered.
        assert!(stack.drivers.contains_key(r"\Driver\ACPI"));
        assert!(stack.drivers.contains_key(r"\Driver\pci"));
        assert!(stack.drivers.contains_key(r"\Driver\MountMgr"));
        assert!(stack.drivers.contains_key(r"\Driver\KsecDD"));
        assert!(stack.devices.contains_key(r"\Device\MountPointManager"));
        assert!(stack.devices.contains_key(r"\Device\KsecDD"));
        assert!(stack.pnp.all_started());

        // Dispatch PnP IRP through unified stack.
        let mut pnp_irp = Irp::pnp(r"PCI\VEN_80EE&DEV_BEEF\0", IRP_MN_QUERY_DEVICE_TEXT);
        assert!(stack.dispatch_irp(&mut pnp_irp).is_success());
        assert!(pnp_irp.completed);
        assert_eq!(pnp_irp.id, 1);
        assert!(String::from_utf8(pnp_irp.output_buffer)
            .unwrap()
            .contains("VBoxSVGA"));

        // Dispatch MountMgr IOCTL through unified stack.
        let mut mount_irp = Irp::ioctl(
            r"\Device\MountPointManager",
            IOCTL_MOUNTMGR_QUERY_POINTS,
            Vec::new(),
            4096,
        );
        assert!(stack.dispatch_irp(&mut mount_irp).is_success());
        assert!(String::from_utf8(mount_irp.output_buffer)
            .unwrap()
            .contains(r"\DosDevices\C:"));

        // Dispatch KsecDD RNG IOCTL through unified stack.
        let mut ksec_irp = Irp::ioctl(r"\Device\KsecDD", IOCTL_KSEC_RNG, Vec::new(), 32);
        assert!(stack.dispatch_irp(&mut ksec_irp).is_success());
        assert_eq!(ksec_irp.output_buffer.len(), 32);

        // Dispatch Create IRP through FltMgr chain.
        let mut create_irp = Irp::new(IrpMajor::Create, 0, r"\Device\HarddiskVolume1");
        create_irp.file_path = Some(r"\Windows\System32\ntoskrnl.exe".to_string());
        assert!(stack.dispatch_irp(&mut create_irp).is_success());

        // Validate a boot driver with ci.dll fast path.
        let ci_res = stack.ci.ci_check_signed_file(
            "acpi.sys",
            b"MZ\x90\x00acpi-driver",
            Some("Microsoft Windows"),
            true,
        );
        assert!(ci_res.status.is_success());
    }

    #[test]
    fn irp_major_roundtrip_and_ntstatus_helpers() {
        assert_eq!(IrpMajor::from_u8(IrpMajor::Pnp.as_u8()), Some(IrpMajor::Pnp));
        assert_eq!(IrpMajor::from_u8(IrpMajor::Power.as_u8()), Some(IrpMajor::Power));
        assert_eq!(IrpMajor::from_u8(0xFF), None);

        assert!(NtStatus::STATUS_SUCCESS.is_success());
        assert!(!NtStatus::STATUS_SUCCESS.is_error());
        assert!(NtStatus::STATUS_PENDING.is_pending());
        assert!(NtStatus::STATUS_ACCESS_DENIED.is_error());
        assert!(!NtStatus::STATUS_ACCESS_DENIED.is_success());
    }
}
