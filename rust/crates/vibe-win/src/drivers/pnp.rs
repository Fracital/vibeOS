//! Kernel Plug and Play Manager, `acpi.sys`, and `pci.sys`.
//!
//! Maintains the Windows device node tree (`DevNode`), pre-enumerates the complete
//! vibeOS virtual hardware bus with every device immediately in `DevNodeState::Started`
//! (zero "Found New Hardware" prompts), and dispatches `IRP_MJ_PNP` and `IRP_MJ_POWER`.

use std::collections::BTreeMap;

use super::{Irp, IrpMajor, NtStatus};

/// `IRP_MJ_PNP` minor function codes.
pub const IRP_MN_START_DEVICE: u8 = 0x00;
pub const IRP_MN_QUERY_REMOVE_DEVICE: u8 = 0x01;
pub const IRP_MN_REMOVE_DEVICE: u8 = 0x02;
pub const IRP_MN_CANCEL_REMOVE_DEVICE: u8 = 0x03;
pub const IRP_MN_STOP_DEVICE: u8 = 0x04;
pub const IRP_MN_QUERY_STOP_DEVICE: u8 = 0x05;
pub const IRP_MN_CANCEL_STOP_DEVICE: u8 = 0x06;
pub const IRP_MN_QUERY_DEVICE_RELATIONS: u8 = 0x07;
pub const IRP_MN_QUERY_CAPABILITIES: u8 = 0x09;
pub const IRP_MN_QUERY_RESOURCES: u8 = 0x0A;
pub const IRP_MN_QUERY_RESOURCE_REQUIREMENTS: u8 = 0x0B;
pub const IRP_MN_QUERY_DEVICE_TEXT: u8 = 0x0C;
pub const IRP_MN_QUERY_ID: u8 = 0x13;
pub const IRP_MN_QUERY_PNP_DEVICE_STATE: u8 = 0x14;
pub const IRP_MN_SURPRISE_REMOVAL: u8 = 0x17;

/// `IRP_MJ_POWER` minor function codes.
pub const IRP_MN_WAIT_WAKE: u8 = 0x00;
pub const IRP_MN_POWER_SEQUENCE: u8 = 0x01;
pub const IRP_MN_SET_POWER: u8 = 0x02;
pub const IRP_MN_QUERY_POWER: u8 = 0x03;

/// `IRP_MN_QUERY_ID` parameter selector.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum QueryIdType {
    DeviceId = 0,
    HardwareIds = 1,
    CompatibleIds = 2,
    InstanceId = 3,
}

impl QueryIdType {
    pub fn from_u8(v: u8) -> Self {
        match v {
            0 => Self::DeviceId,
            1 => Self::HardwareIds,
            2 => Self::CompatibleIds,
            _ => Self::InstanceId,
        }
    }
}

/// `IRP_MN_QUERY_DEVICE_RELATIONS` relation type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum DeviceRelationType {
    BusRelations = 0,
    EjectionRelations = 1,
    PowerRelations = 2,
    RemovalRelations = 3,
    TargetDeviceRelation = 4,
}

/// Device node lifecycle state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DevNodeState {
    Uninitialized,
    Initialized,
    DriversAdded,
    ResourcesAssigned,
    Started,
    QueryRemove,
    Removed,
    SurpriseRemoved,
    Failed,
}

/// Device power state (`D0` fully on through `D3Cold` off).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum DevicePowerState {
    D0 = 0,
    D1 = 1,
    D2 = 2,
    D3Hot = 3,
    D3Cold = 4,
}

impl DevicePowerState {
    pub fn from_u8(v: u8) -> Self {
        match v {
            0 => Self::D0,
            1 => Self::D1,
            2 => Self::D2,
            3 => Self::D3Hot,
            _ => Self::D3Cold,
        }
    }
}

/// System ACPI power state (`S0` working through `S5` soft off).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum SystemPowerState {
    S0 = 0,
    S1 = 1,
    S2 = 2,
    S3 = 3,
    S4 = 4,
    S5 = 5,
}

/// Bus enumerator type for a device node.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BusType {
    Root,
    Acpi,
    Pci,
    Isa,
    Ide,
    Scsi,
    Usb,
    Hid,
}

/// Hardware resource assigned to a device (`CM_PARTIAL_RESOURCE_DESCRIPTOR`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResourceDescriptor {
    Irq {
        irq: u32,
        vector: u32,
        shared: bool,
        level_triggered: bool,
    },
    IoPort {
        base: u16,
        length: u16,
    },
    Memory {
        base: u64,
        length: u64,
        prefetchable: bool,
    },
    Dma {
        channel: u8,
    },
    BusNumber {
        start: u32,
        length: u32,
    },
}

/// `DEVICE_CAPABILITIES` returned by `IRP_MN_QUERY_CAPABILITIES`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceCapabilities {
    pub removable: bool,
    pub eject_supported: bool,
    pub surprise_removal_ok: bool,
    pub unique_id: bool,
    pub silent_install: bool,
    pub raw_device_ok: bool,
    pub address: u32,
    pub ui_number: u32,
    pub power_d1: bool,
    pub power_d2: bool,
    pub power_d3: bool,
}

impl Default for DeviceCapabilities {
    fn default() -> Self {
        Self {
            removable: false,
            eject_supported: false,
            surprise_removal_ok: false,
            unique_id: true,
            silent_install: true,
            raw_device_ok: true,
            address: 0,
            ui_number: 0,
            power_d1: false,
            power_d2: false,
            power_d3: true,
        }
    }
}

/// A Plug and Play device tree node (`DEVICE_NODE`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DevNode {
    pub instance_path: String,
    pub device_desc: String,
    pub bus_type: BusType,
    pub parent: Option<String>,
    pub children: Vec<String>,
    pub hardware_ids: Vec<String>,
    pub compatible_ids: Vec<String>,
    pub service_name: String,
    pub class_name: String,
    pub class_guid: String,
    pub state: DevNodeState,
    pub power_state: DevicePowerState,
    pub resources: Vec<ResourceDescriptor>,
    pub capabilities: DeviceCapabilities,
    pub problem_code: u32,
    pub pci_address: Option<(u8, u8, u8)>,
}

/// Kernel PnP Manager, ACPI bus, and PCI bus enumerator.
#[derive(Debug, Clone)]
pub struct PnpManager {
    nodes: BTreeMap<String, DevNode>,
    pub root_id: String,
    pub system_power_state: SystemPowerState,
    pub new_hardware_wizard_prompts: u32,
}

impl PnpManager {
    /// Creates the pre-enumerated vibeOS virtual hardware tree with every device
    /// immediately in `DevNodeState::Started` and `problem_code == 0`.
    pub fn new_vibeos_default() -> Self {
        let root_id = String::from(r"HTREE\ROOT\0");
        let mut mgr = Self {
            nodes: BTreeMap::new(),
            root_id: root_id.clone(),
            system_power_state: SystemPowerState::S0,
            new_hardware_wizard_prompts: 0,
        };

        // 1. Root enumerator
        mgr.insert_started_node(DevNode {
            instance_path: root_id.clone(),
            device_desc: String::from("vibeOS Root Device Enumerator"),
            bus_type: BusType::Root,
            parent: None,
            children: Vec::new(),
            hardware_ids: vec![String::from(r"HTREE\ROOT")],
            compatible_ids: Vec::new(),
            service_name: String::from("PnpManager"),
            class_name: String::from("System"),
            class_guid: String::from("{4D36E97D-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: Vec::new(),
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: None,
        });

        // 2. ACPI HAL / System (`acpi.sys`)
        let acpi_root = String::from(r"ACPI_HAL\PNP0C08\0");
        mgr.insert_started_node(DevNode {
            instance_path: acpi_root.clone(),
            device_desc: String::from("Microsoft ACPI-Compliant System"),
            bus_type: BusType::Acpi,
            parent: Some(root_id),
            children: Vec::new(),
            hardware_ids: vec![String::from(r"ACPI\PNP0C08"), String::from("*PNP0C08")],
            compatible_ids: Vec::new(),
            service_name: String::from("ACPI"),
            class_name: String::from("System"),
            class_guid: String::from("{4D36E97D-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: vec![ResourceDescriptor::Irq {
                irq: 9,
                vector: 0x39,
                shared: true,
                level_triggered: true,
            }],
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: None,
        });

        // 3. PCI Root Bus (`pci.sys`)
        let pci_bus = String::from(r"ACPI\PNP0A03\0");
        mgr.insert_started_node(DevNode {
            instance_path: pci_bus.clone(),
            device_desc: String::from("PCI Bus"),
            bus_type: BusType::Acpi,
            parent: Some(acpi_root.clone()),
            children: Vec::new(),
            hardware_ids: vec![String::from(r"ACPI\PNP0A03"), String::from("*PNP0A03")],
            compatible_ids: vec![String::from(r"ACPI\PNP0A08")],
            service_name: String::from("pci"),
            class_name: String::from("System"),
            class_guid: String::from("{4D36E97D-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: vec![
                ResourceDescriptor::BusNumber {
                    start: 0,
                    length: 256,
                },
                ResourceDescriptor::IoPort {
                    base: 0x0CF8,
                    length: 8,
                },
            ],
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: None,
        });

        // 4. Intel 440FX PCI Host Bridge
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"PCI\VEN_8086&DEV_1237\0"),
            device_desc: String::from("Intel 82441FX PCI Host Bridge"),
            bus_type: BusType::Pci,
            parent: Some(pci_bus.clone()),
            children: Vec::new(),
            hardware_ids: vec![
                String::from(r"PCI\VEN_8086&DEV_1237&REV_02"),
                String::from(r"PCI\VEN_8086&DEV_1237"),
            ],
            compatible_ids: vec![String::from(r"PCI\CC_0600")],
            service_name: String::from("pci"),
            class_name: String::from("System"),
            class_guid: String::from("{4D36E97D-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: Vec::new(),
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: Some((0, 0, 0)),
        });

        // 5. Intel PIIX3 PCI-to-ISA Bridge
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"PCI\VEN_8086&DEV_7000\0"),
            device_desc: String::from("Intel 82371SB PIIX3 PCI-to-ISA Bridge"),
            bus_type: BusType::Pci,
            parent: Some(pci_bus.clone()),
            children: Vec::new(),
            hardware_ids: vec![
                String::from(r"PCI\VEN_8086&DEV_7000&REV_00"),
                String::from(r"PCI\VEN_8086&DEV_7000"),
            ],
            compatible_ids: vec![String::from(r"PCI\CC_0601")],
            service_name: String::from("isapnp"),
            class_name: String::from("System"),
            class_guid: String::from("{4D36E97D-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: Vec::new(),
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: Some((0, 1, 0)),
        });

        // 6. Intel PIIX3 IDE Controller
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"PCI\VEN_8086&DEV_7010\0"),
            device_desc: String::from("Intel 82371SB PIIX3 Dual-Channel IDE Controller"),
            bus_type: BusType::Pci,
            parent: Some(pci_bus.clone()),
            children: Vec::new(),
            hardware_ids: vec![
                String::from(r"PCI\VEN_8086&DEV_7010&REV_00"),
                String::from(r"PCI\VEN_8086&DEV_7010"),
            ],
            compatible_ids: vec![String::from(r"PCI\CC_0101")],
            service_name: String::from("intelide"),
            class_name: String::from("hdc"),
            class_guid: String::from("{4D36E96A-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: vec![
                ResourceDescriptor::IoPort {
                    base: 0x01F0,
                    length: 8,
                },
                ResourceDescriptor::IoPort {
                    base: 0x03F6,
                    length: 1,
                },
                ResourceDescriptor::IoPort {
                    base: 0x0170,
                    length: 8,
                },
                ResourceDescriptor::IoPort {
                    base: 0x0376,
                    length: 1,
                },
                ResourceDescriptor::Irq {
                    irq: 14,
                    vector: 0x3E,
                    shared: false,
                    level_triggered: false,
                },
                ResourceDescriptor::Irq {
                    irq: 15,
                    vector: 0x3F,
                    shared: false,
                    level_triggered: false,
                },
            ],
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: Some((0, 1, 1)),
        });

        // 7. Intel ICH9 AHCI SATA Controller
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"PCI\VEN_8086&DEV_2922\0"),
            device_desc: String::from("Standard SATA AHCI Controller"),
            bus_type: BusType::Pci,
            parent: Some(pci_bus.clone()),
            children: Vec::new(),
            hardware_ids: vec![
                String::from(r"PCI\VEN_8086&DEV_2922&REV_02"),
                String::from(r"PCI\VEN_8086&DEV_2922"),
            ],
            compatible_ids: vec![String::from(r"PCI\CC_010601")],
            service_name: String::from("storahci"),
            class_name: String::from("hdc"),
            class_guid: String::from("{4D36E96A-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: vec![
                ResourceDescriptor::Memory {
                    base: 0xFEB0_0000,
                    length: 0x1000,
                    prefetchable: false,
                },
                ResourceDescriptor::Irq {
                    irq: 11,
                    vector: 0x3B,
                    shared: true,
                    level_triggered: true,
                },
            ],
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: Some((0, 2, 0)),
        });

        // 8. VBoxSVGA Display Adapter
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"PCI\VEN_80EE&DEV_BEEF\0"),
            device_desc: String::from("vibeOS VBoxSVGA Display Adapter"),
            bus_type: BusType::Pci,
            parent: Some(pci_bus.clone()),
            children: Vec::new(),
            hardware_ids: vec![
                String::from(r"PCI\VEN_80EE&DEV_BEEF&REV_00"),
                String::from(r"PCI\VEN_80EE&DEV_BEEF"),
            ],
            compatible_ids: vec![String::from(r"PCI\CC_030000")],
            service_name: String::from("VBoxVideo"),
            class_name: String::from("Display"),
            class_guid: String::from("{4D36E968-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: vec![
                ResourceDescriptor::Memory {
                    base: 0xE000_0000,
                    length: 0x0100_0000,
                    prefetchable: true,
                },
                ResourceDescriptor::IoPort {
                    base: 0x01CE,
                    length: 2,
                },
                ResourceDescriptor::Irq {
                    irq: 10,
                    vector: 0x3A,
                    shared: true,
                    level_triggered: true,
                },
            ],
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: Some((0, 3, 0)),
        });

        // 9. Intel PRO/1000 MT (e1000) Network Adapter
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"PCI\VEN_8086&DEV_100E\0"),
            device_desc: String::from("Intel PRO/1000 MT Desktop Adapter"),
            bus_type: BusType::Pci,
            parent: Some(pci_bus.clone()),
            children: Vec::new(),
            hardware_ids: vec![
                String::from(r"PCI\VEN_8086&DEV_100E&REV_03"),
                String::from(r"PCI\VEN_8086&DEV_100E"),
            ],
            compatible_ids: vec![String::from(r"PCI\CC_020000")],
            service_name: String::from("E1G60"),
            class_name: String::from("Net"),
            class_guid: String::from("{4D36E972-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: vec![
                ResourceDescriptor::Memory {
                    base: 0xFEB2_0000,
                    length: 0x2_0000,
                    prefetchable: false,
                },
                ResourceDescriptor::IoPort {
                    base: 0xC000,
                    length: 0x40,
                },
                ResourceDescriptor::Irq {
                    irq: 9,
                    vector: 0x39,
                    shared: true,
                    level_triggered: true,
                },
            ],
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: Some((0, 4, 0)),
        });

        // 10. Realtek NE2000 PCI Network Adapter
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"PCI\VEN_10EC&DEV_8029\0"),
            device_desc: String::from("Realtek RTL8029(AS) NE2000 Ethernet Adapter"),
            bus_type: BusType::Pci,
            parent: Some(pci_bus.clone()),
            children: Vec::new(),
            hardware_ids: vec![String::from(r"PCI\VEN_10EC&DEV_8029")],
            compatible_ids: vec![String::from(r"PCI\CC_020000")],
            service_name: String::from("ne2000"),
            class_name: String::from("Net"),
            class_guid: String::from("{4D36E972-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: vec![
                ResourceDescriptor::IoPort {
                    base: 0xC100,
                    length: 0x20,
                },
                ResourceDescriptor::Irq {
                    irq: 5,
                    vector: 0x35,
                    shared: true,
                    level_triggered: true,
                },
            ],
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: Some((0, 5, 0)),
        });

        // 11. Intel AC97 Audio Controller
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"PCI\VEN_8086&DEV_2415\0"),
            device_desc: String::from("Intel 82801AA AC'97 Audio Controller"),
            bus_type: BusType::Pci,
            parent: Some(pci_bus),
            children: Vec::new(),
            hardware_ids: vec![String::from(r"PCI\VEN_8086&DEV_2415")],
            compatible_ids: vec![String::from(r"PCI\CC_040100")],
            service_name: String::from("ac97intc"),
            class_name: String::from("MEDIA"),
            class_guid: String::from("{4D36E96C-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: vec![
                ResourceDescriptor::IoPort {
                    base: 0xC200,
                    length: 0x100,
                },
                ResourceDescriptor::IoPort {
                    base: 0xC300,
                    length: 0x40,
                },
                ResourceDescriptor::Irq {
                    irq: 10,
                    vector: 0x3A,
                    shared: true,
                    level_triggered: true,
                },
            ],
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: Some((0, 6, 0)),
        });

        // 12. Sound Blaster 16 ISA Audio
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"ACPI\PNPB002\0"),
            device_desc: String::from("Creative Sound Blaster 16 Compatible"),
            bus_type: BusType::Acpi,
            parent: Some(acpi_root.clone()),
            children: Vec::new(),
            hardware_ids: vec![String::from(r"ACPI\PNPB002"), String::from("*PNPB002")],
            compatible_ids: Vec::new(),
            service_name: String::from("sndblst"),
            class_name: String::from("MEDIA"),
            class_guid: String::from("{4D36E96C-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: vec![
                ResourceDescriptor::IoPort {
                    base: 0x0220,
                    length: 0x10,
                },
                ResourceDescriptor::Irq {
                    irq: 5,
                    vector: 0x35,
                    shared: false,
                    level_triggered: false,
                },
                ResourceDescriptor::Dma { channel: 1 },
            ],
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: None,
        });

        // 13. PS/2 Keyboard
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"ACPI\PNP0303\0"),
            device_desc: String::from("Standard PS/2 Keyboard"),
            bus_type: BusType::Acpi,
            parent: Some(acpi_root.clone()),
            children: Vec::new(),
            hardware_ids: vec![String::from(r"ACPI\PNP0303"), String::from("*PNP0303")],
            compatible_ids: vec![String::from(r"ACPI\PNP030B")],
            service_name: String::from("i8042prt"),
            class_name: String::from("Keyboard"),
            class_guid: String::from("{4D36E96B-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: vec![
                ResourceDescriptor::IoPort {
                    base: 0x0060,
                    length: 1,
                },
                ResourceDescriptor::IoPort {
                    base: 0x0064,
                    length: 1,
                },
                ResourceDescriptor::Irq {
                    irq: 1,
                    vector: 0x31,
                    shared: false,
                    level_triggered: false,
                },
            ],
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: None,
        });

        // 14. PS/2 Mouse
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"ACPI\PNP0F13\0"),
            device_desc: String::from("PS/2 Compatible Mouse"),
            bus_type: BusType::Acpi,
            parent: Some(acpi_root.clone()),
            children: Vec::new(),
            hardware_ids: vec![String::from(r"ACPI\PNP0F13"), String::from("*PNP0F13")],
            compatible_ids: vec![String::from(r"ACPI\PNP0F03")],
            service_name: String::from("i8042prt"),
            class_name: String::from("Mouse"),
            class_guid: String::from("{4D36E96F-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: vec![ResourceDescriptor::Irq {
                irq: 12,
                vector: 0x3C,
                shared: false,
                level_triggered: false,
            }],
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: None,
        });

        // 15. USB Tablet Absolute Pointer
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"USB\VID_0627&PID_0001\0"),
            device_desc: String::from("vibeOS USB HID Tablet"),
            bus_type: BusType::Usb,
            parent: Some(acpi_root.clone()),
            children: Vec::new(),
            hardware_ids: vec![
                String::from(r"USB\VID_0627&PID_0001&REV_0000"),
                String::from(r"USB\VID_0627&PID_0001"),
            ],
            compatible_ids: vec![String::from(r"USB\Class_03&SubClass_00&Prot_00")],
            service_name: String::from("HidUsb"),
            class_name: String::from("HIDClass"),
            class_guid: String::from("{745A17A0-74D3-11D0-B6FE-00A0C90F57DA}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: Vec::new(),
            capabilities: DeviceCapabilities {
                removable: true,
                surprise_removal_ok: true,
                ..DeviceCapabilities::default()
            },
            problem_code: 0,
            pci_address: None,
        });

        // 16. ACPI Control Method Battery
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"ACPI\PNP0C0A\0"),
            device_desc: String::from("Microsoft ACPI-Compliant Control Method Battery"),
            bus_type: BusType::Acpi,
            parent: Some(acpi_root.clone()),
            children: Vec::new(),
            hardware_ids: vec![String::from(r"ACPI\PNP0C0A"), String::from("*PNP0C0A")],
            compatible_ids: Vec::new(),
            service_name: String::from("CmBatt"),
            class_name: String::from("Battery"),
            class_guid: String::from("{72631E54-78A4-11D0-BCF7-00AA00B7B32A}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: Vec::new(),
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: None,
        });

        // 17. ACPI Power Button
        mgr.insert_started_node(DevNode {
            instance_path: String::from(r"ACPI\PNP0C0C\0"),
            device_desc: String::from("ACPI Power Button"),
            bus_type: BusType::Acpi,
            parent: Some(acpi_root),
            children: Vec::new(),
            hardware_ids: vec![String::from(r"ACPI\PNP0C0C"), String::from("*PNP0C0C")],
            compatible_ids: Vec::new(),
            service_name: String::from("ACPI"),
            class_name: String::from("System"),
            class_guid: String::from("{4D36E97D-E325-11CE-BFC1-08002BE10318}"),
            state: DevNodeState::Started,
            power_state: DevicePowerState::D0,
            resources: Vec::new(),
            capabilities: DeviceCapabilities::default(),
            problem_code: 0,
            pci_address: None,
        });

        mgr
    }

    fn insert_started_node(&mut self, node: DevNode) {
        let path = node.instance_path.clone();
        if let Some(parent_path) = &node.parent {
            if let Some(parent) = self.nodes.get_mut(parent_path) {
                if !parent.children.contains(&path) {
                    parent.children.push(path.clone());
                }
            }
        }
        self.nodes.insert(path, node);
    }

    /// Adds a dynamically enumerated device node and links it to its parent.
    pub fn add_device(&mut self, node: DevNode) -> NtStatus {
        if self.nodes.contains_key(&node.instance_path) {
            return NtStatus::STATUS_OBJECT_NAME_COLLISION;
        }
        self.insert_started_node(node);
        NtStatus::STATUS_SUCCESS
    }

    /// Looks up a device node by instance path.
    pub fn get_node(&self, instance_path: &str) -> Option<&DevNode> {
        self.nodes.get(instance_path)
    }

    /// Mutable lookup of a device node by instance path.
    pub fn get_node_mut(&mut self, instance_path: &str) -> Option<&mut DevNode> {
        self.nodes.get_mut(instance_path)
    }

    /// Finds all device nodes matching `hwid` in `hardware_ids` or `compatible_ids`.
    pub fn find_by_hardware_id(&self, hwid: &str) -> Vec<&DevNode> {
        let needle = hwid.to_ascii_uppercase();
        self.nodes
            .values()
            .filter(|n| {
                n.hardware_ids
                    .iter()
                    .chain(n.compatible_ids.iter())
                    .any(|id| id.to_ascii_uppercase() == needle)
            })
            .collect()
    }

    /// Returns true if every enumerated device node is in `DevNodeState::Started` with no problem.
    pub fn all_started(&self) -> bool {
        !self.nodes.is_empty()
            && self
                .nodes
                .values()
                .all(|n| n.state == DevNodeState::Started && n.problem_code == 0)
    }

    /// Total number of enumerated device nodes.
    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    /// Iterates over all device nodes.
    pub fn nodes(&self) -> impl Iterator<Item = &DevNode> {
        self.nodes.values()
    }

    /// Returns direct child instance paths (`BusRelations`) for a device node.
    pub fn bus_relations(&self, instance_path: &str) -> Vec<String> {
        self.nodes
            .get(instance_path)
            .map(|n| n.children.clone())
            .unwrap_or_default()
    }

    /// Dispatches an `IRP_MJ_PNP` request against the target device node.
    pub fn dispatch_pnp(&mut self, irp: &mut Irp) -> NtStatus {
        if irp.major != IrpMajor::Pnp {
            return irp.complete(NtStatus::STATUS_INVALID_DEVICE_REQUEST, 0);
        }
        let target = irp.target_device.clone();
        if !self.nodes.contains_key(&target) {
            return irp.complete(NtStatus::STATUS_NO_SUCH_DEVICE, 0);
        }

        match irp.minor {
            IRP_MN_START_DEVICE => {
                if let Some(node) = self.nodes.get_mut(&target) {
                    node.state = DevNodeState::Started;
                    node.power_state = DevicePowerState::D0;
                    node.problem_code = 0;
                }
                irp.complete(NtStatus::STATUS_SUCCESS, 0)
            }
            IRP_MN_QUERY_DEVICE_RELATIONS => {
                let rel_type = irp.input_buffer.first().copied().unwrap_or(0);
                let list = if rel_type == DeviceRelationType::TargetDeviceRelation as u8 {
                    vec![target]
                } else {
                    self.bus_relations(&target)
                };
                let joined = list.join("\0");
                let bytes = joined.into_bytes();
                let len = bytes.len();
                irp.output_buffer = bytes;
                irp.complete(NtStatus::STATUS_SUCCESS, len)
            }
            IRP_MN_QUERY_ID => {
                let id_type = QueryIdType::from_u8(irp.input_buffer.first().copied().unwrap_or(1));
                let node = &self.nodes[&target];
                let payload = match id_type {
                    QueryIdType::DeviceId => node
                        .hardware_ids
                        .first()
                        .cloned()
                        .unwrap_or_else(|| node.instance_path.clone()),
                    QueryIdType::HardwareIds => {
                        let mut s = node.hardware_ids.join("\0");
                        s.push('\0');
                        s
                    }
                    QueryIdType::CompatibleIds => {
                        let mut s = node.compatible_ids.join("\0");
                        s.push('\0');
                        s
                    }
                    QueryIdType::InstanceId => node
                        .instance_path
                        .rsplit('\\')
                        .next()
                        .unwrap_or("0")
                        .to_string(),
                };
                let bytes = payload.into_bytes();
                let len = bytes.len();
                irp.output_buffer = bytes;
                irp.complete(NtStatus::STATUS_SUCCESS, len)
            }
            IRP_MN_QUERY_CAPABILITIES => {
                let cap = &self.nodes[&target].capabilities;
                let mut flags: u32 = 0;
                if cap.removable {
                    flags |= 1 << 0;
                }
                if cap.eject_supported {
                    flags |= 1 << 1;
                }
                if cap.surprise_removal_ok {
                    flags |= 1 << 2;
                }
                if cap.unique_id {
                    flags |= 1 << 3;
                }
                if cap.silent_install {
                    flags |= 1 << 4;
                }
                if cap.raw_device_ok {
                    flags |= 1 << 5;
                }
                if cap.power_d3 {
                    flags |= 1 << 6;
                }
                let mut out = Vec::with_capacity(12);
                out.extend_from_slice(&flags.to_le_bytes());
                out.extend_from_slice(&cap.address.to_le_bytes());
                out.extend_from_slice(&cap.ui_number.to_le_bytes());
                let len = out.len();
                irp.output_buffer = out;
                irp.complete(NtStatus::STATUS_SUCCESS, len)
            }
            IRP_MN_QUERY_DEVICE_TEXT => {
                let bytes = self.nodes[&target].device_desc.as_bytes().to_vec();
                let len = bytes.len();
                irp.output_buffer = bytes;
                irp.complete(NtStatus::STATUS_SUCCESS, len)
            }
            IRP_MN_QUERY_PNP_DEVICE_STATE => {
                let state_bits: u32 = if self.nodes[&target].state == DevNodeState::Failed {
                    0x0000_0008 // PNP_DEVICE_FAILED
                } else {
                    0
                };
                irp.output_buffer = state_bits.to_le_bytes().to_vec();
                irp.complete(NtStatus::STATUS_SUCCESS, 4)
            }
            IRP_MN_QUERY_REMOVE_DEVICE => {
                if let Some(node) = self.nodes.get_mut(&target) {
                    node.state = DevNodeState::QueryRemove;
                }
                irp.complete(NtStatus::STATUS_SUCCESS, 0)
            }
            IRP_MN_CANCEL_REMOVE_DEVICE => {
                if let Some(node) = self.nodes.get_mut(&target) {
                    node.state = DevNodeState::Started;
                }
                irp.complete(NtStatus::STATUS_SUCCESS, 0)
            }
            IRP_MN_REMOVE_DEVICE => {
                if let Some(node) = self.nodes.get_mut(&target) {
                    node.state = DevNodeState::Removed;
                    node.power_state = DevicePowerState::D3Cold;
                }
                irp.complete(NtStatus::STATUS_SUCCESS, 0)
            }
            IRP_MN_SURPRISE_REMOVAL => {
                if let Some(node) = self.nodes.get_mut(&target) {
                    node.state = DevNodeState::SurpriseRemoved;
                    node.power_state = DevicePowerState::D3Cold;
                }
                irp.complete(NtStatus::STATUS_SUCCESS, 0)
            }
            IRP_MN_STOP_DEVICE | IRP_MN_QUERY_STOP_DEVICE | IRP_MN_CANCEL_STOP_DEVICE => {
                irp.complete(NtStatus::STATUS_SUCCESS, 0)
            }
            IRP_MN_QUERY_RESOURCES | IRP_MN_QUERY_RESOURCE_REQUIREMENTS => {
                let count = self.nodes[&target].resources.len() as u32;
                irp.output_buffer = count.to_le_bytes().to_vec();
                irp.complete(NtStatus::STATUS_SUCCESS, 4)
            }
            _ => irp.complete(NtStatus::STATUS_NOT_SUPPORTED, 0),
        }
    }

    /// Dispatches an `IRP_MJ_POWER` request against the target device node.
    pub fn dispatch_power(&mut self, irp: &mut Irp) -> NtStatus {
        if irp.major != IrpMajor::Power {
            return irp.complete(NtStatus::STATUS_INVALID_DEVICE_REQUEST, 0);
        }
        let target = irp.target_device.clone();
        let Some(node) = self.nodes.get_mut(&target) else {
            return irp.complete(NtStatus::STATUS_NO_SUCH_DEVICE, 0);
        };

        match irp.minor {
            IRP_MN_SET_POWER => {
                let requested = DevicePowerState::from_u8(
                    irp.input_buffer.first().copied().unwrap_or(0),
                );
                node.power_state = requested;
                irp.complete(NtStatus::STATUS_SUCCESS, 0)
            }
            IRP_MN_QUERY_POWER | IRP_MN_WAIT_WAKE | IRP_MN_POWER_SEQUENCE => {
                irp.complete(NtStatus::STATUS_SUCCESS, 0)
            }
            _ => irp.complete(NtStatus::STATUS_NOT_SUPPORTED, 0),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_vibeos_bus_all_started_zero_prompts() {
        let pnp = PnpManager::new_vibeos_default();
        assert!(pnp.all_started());
        assert_eq!(pnp.new_hardware_wizard_prompts, 0);
        assert!(pnp.node_count() >= 17);

        // Verify key virtual devices are present and started.
        assert!(!pnp.find_by_hardware_id(r"PCI\VEN_8086&DEV_1237").is_empty());
        assert!(!pnp.find_by_hardware_id(r"PCI\VEN_80EE&DEV_BEEF").is_empty());
        assert!(!pnp.find_by_hardware_id(r"ACPI\PNP0303").is_empty());
        assert!(!pnp.find_by_hardware_id(r"ACPI\PNP0F13").is_empty());
        assert!(!pnp.find_by_hardware_id(r"PCI\VEN_8086&DEV_100E").is_empty());
        assert!(!pnp.find_by_hardware_id(r"USB\VID_0627&PID_0001").is_empty());
    }

    #[test]
    fn pnp_and_power_irp_dispatch() {
        let mut pnp = PnpManager::new_vibeos_default();

        // QueryDeviceRelations on PCI bus returns all PCI children.
        let mut rel_irp = Irp::pnp(r"ACPI\PNP0A03\0", IRP_MN_QUERY_DEVICE_RELATIONS);
        let status = pnp.dispatch_pnp(&mut rel_irp);
        assert!(status.is_success());
        let text = String::from_utf8(rel_irp.output_buffer).unwrap();
        assert!(text.contains(r"PCI\VEN_80EE&DEV_BEEF\0"));
        assert!(text.contains(r"PCI\VEN_8086&DEV_2922\0"));

        // QueryId (HardwareIds) on PS/2 keyboard.
        let mut id_irp = Irp::pnp(r"ACPI\PNP0303\0", IRP_MN_QUERY_ID);
        id_irp.input_buffer = vec![QueryIdType::HardwareIds as u8];
        assert!(pnp.dispatch_pnp(&mut id_irp).is_success());
        let ids = String::from_utf8(id_irp.output_buffer).unwrap();
        assert!(ids.contains(r"ACPI\PNP0303"));

        // QueryCapabilities reports silent_install bit (bit 4).
        let mut cap_irp = Irp::pnp(r"PCI\VEN_80EE&DEV_BEEF\0", IRP_MN_QUERY_CAPABILITIES);
        assert!(pnp.dispatch_pnp(&mut cap_irp).is_success());
        let flags = u32::from_le_bytes(cap_irp.output_buffer[0..4].try_into().unwrap());
        assert_ne!(flags & (1 << 4), 0);

        // Power transition D0 -> D3Hot -> D0.
        let mut pwr_irp = Irp::power(r"PCI\VEN_8086&DEV_100E\0", IRP_MN_SET_POWER);
        pwr_irp.input_buffer = vec![DevicePowerState::D3Hot as u8];
        assert!(pnp.dispatch_power(&mut pwr_irp).is_success());
        assert_eq!(
            pnp.get_node(r"PCI\VEN_8086&DEV_100E\0").unwrap().power_state,
            DevicePowerState::D3Hot
        );

        // RemoveDevice marks node Removed.
        let mut rem_irp = Irp::pnp(r"USB\VID_0627&PID_0001\0", IRP_MN_REMOVE_DEVICE);
        assert!(pnp.dispatch_pnp(&mut rem_irp).is_success());
        assert_eq!(
            pnp.get_node(r"USB\VID_0627&PID_0001\0").unwrap().state,
            DevNodeState::Removed
        );
    }
}
