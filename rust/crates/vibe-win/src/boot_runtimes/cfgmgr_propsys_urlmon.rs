//! Zero-dependency 1:1 Rust rewrite of `cfgmgr32.dll`, `propsys.dll`, and `urlmon.dll`.

use std::collections::BTreeMap;

use super::rpc_userenv_wts_power::Guid;

// ---------------------------------------------------------------------------
// 1. CfgMgr32Host (cfgmgr32.dll)
// ---------------------------------------------------------------------------

pub const CR_SUCCESS: u32 = 0x0000_0000;
pub const CR_OUT_OF_MEMORY: u32 = 0x0000_0002;
pub const CR_INVALID_POINTER: u32 = 0x0000_0003;
pub const CR_INVALID_FLAG: u32 = 0x0000_0004;
pub const CR_INVALID_DEVNODE: u32 = 0x0000_0005;
pub const CR_NO_SUCH_DEVNODE: u32 = 0x0000_000D;
pub const CR_BUFFER_SMALL: u32 = 0x0000_001A;
pub const CR_INVALID_DEVICE_ID: u32 = 0x0000_001E;
pub const CR_NO_SUCH_VALUE: u32 = 0x0000_0025;

pub const CM_LOCATE_DEVNODE_NORMAL: u32 = 0x0000_0000;
pub const CM_LOCATE_DEVNODE_PHANTOM: u32 = 0x0000_0001;
pub const CM_LOCATE_DEVNODE_CANCELREMOVE: u32 = 0x0000_0002;

pub const CM_GETIDLIST_FILTER_NONE: u32 = 0x0000_0000;
pub const CM_GETIDLIST_FILTER_ENUMERATOR: u32 = 0x0000_0001;
pub const CM_GETIDLIST_FILTER_PRESENT: u32 = 0x0000_0100;
pub const CM_GETIDLIST_FILTER_CLASS: u32 = 0x0000_0200;

pub const DN_ROOT_ENUMERATED: u32 = 0x0000_0001;
pub const DN_DRIVER_LOADED: u32 = 0x0000_0002;
pub const DN_ENUM_LOADED: u32 = 0x0000_0004;
pub const DN_STARTED: u32 = 0x0000_0008;
pub const DN_NT_ENUMERATOR: u32 = 0x0000_0020;
pub const DN_NT_DRIVER: u32 = 0x0000_0040;
pub const DN_HAS_PROBLEM: u32 = 0x0000_0400;
pub const DN_DISABLEABLE: u32 = 0x0000_2000;

/// Opaque Plug and Play device instance handle (`DEVINST`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DevInst(pub u32);

/// Windows Unified Device Property Key (`DEVPROPKEY`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DevPropKey {
    pub fmtid: Guid,
    pub pid: u32,
}

impl DevPropKey {
    pub const fn new(fmtid: Guid, pid: u32) -> Self {
        Self { fmtid, pid }
    }
}

const DEVPKEY_DEVICE_BASE: Guid = Guid::new(
    0xa45c_254e,
    0xdf1c,
    0x4efd,
    [0x80, 0x20, 0x67, 0xd1, 0x46, 0xa8, 0x50, 0xe0],
);
const DEVPKEY_INSTANCE_BASE: Guid = Guid::new(
    0x78c3_4fc8,
    0x104a,
    0x4aca,
    [0x9e, 0xa4, 0x52, 0x4d, 0x52, 0x99, 0x6e, 0x57],
);

pub const DEVPKEY_DEVICE_DEVICE_DESC: DevPropKey = DevPropKey::new(DEVPKEY_DEVICE_BASE, 2);
pub const DEVPKEY_DEVICE_HARDWARE_IDS: DevPropKey = DevPropKey::new(DEVPKEY_DEVICE_BASE, 3);
pub const DEVPKEY_DEVICE_COMPATIBLE_IDS: DevPropKey = DevPropKey::new(DEVPKEY_DEVICE_BASE, 4);
pub const DEVPKEY_DEVICE_SERVICE: DevPropKey = DevPropKey::new(DEVPKEY_DEVICE_BASE, 6);
pub const DEVPKEY_DEVICE_CLASS: DevPropKey = DevPropKey::new(DEVPKEY_DEVICE_BASE, 9);
pub const DEVPKEY_DEVICE_CLASS_GUID: DevPropKey = DevPropKey::new(DEVPKEY_DEVICE_BASE, 10);
pub const DEVPKEY_DEVICE_DRIVER: DevPropKey = DevPropKey::new(DEVPKEY_DEVICE_BASE, 11);
pub const DEVPKEY_DEVICE_MANUFACTURER: DevPropKey = DevPropKey::new(DEVPKEY_DEVICE_BASE, 13);
pub const DEVPKEY_DEVICE_FRIENDLY_NAME: DevPropKey = DevPropKey::new(DEVPKEY_DEVICE_BASE, 14);
pub const DEVPKEY_DEVICE_LOCATION_INFO: DevPropKey = DevPropKey::new(DEVPKEY_DEVICE_BASE, 15);
pub const DEVPKEY_DEVICE_INSTANCE_ID: DevPropKey = DevPropKey::new(DEVPKEY_INSTANCE_BASE, 256);

pub const GUID_DEVCLASS_SYSTEM: Guid = Guid::new(
    0x4d36_e97d,
    0xe325,
    0x11ce,
    [0xbf, 0xc1, 0x08, 0x00, 0x2b, 0xe1, 0x03, 0x18],
);
pub const GUID_DEVCLASS_DISPLAY: Guid = Guid::new(
    0x4d36_e968,
    0xe325,
    0x11ce,
    [0xbf, 0xc1, 0x08, 0x00, 0x2b, 0xe1, 0x03, 0x18],
);
pub const GUID_DEVCLASS_HDC: Guid = Guid::new(
    0x4d36_e96a,
    0xe325,
    0x11ce,
    [0xbf, 0xc1, 0x08, 0x00, 0x2b, 0xe1, 0x03, 0x18],
);
pub const GUID_DEVCLASS_HIDCLASS: Guid = Guid::new(
    0x745a_17a0,
    0x74d3,
    0x11d0,
    [0xb6, 0xfe, 0x00, 0xa0, 0xc9, 0x0f, 0x57, 0xda],
);
pub const GUID_DEVCLASS_KEYBOARD: Guid = Guid::new(
    0x4d36_e96b,
    0xe325,
    0x11ce,
    [0xbf, 0xc1, 0x08, 0x00, 0x2b, 0xe1, 0x03, 0x18],
);
pub const GUID_DEVCLASS_MOUSE: Guid = Guid::new(
    0x4d36_e96f,
    0xe325,
    0x11ce,
    [0xbf, 0xc1, 0x08, 0x00, 0x2b, 0xe1, 0x03, 0x18],
);

/// Typed property value returned by `CM_Get_DevNode_PropertyW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DevPropValue {
    String(String),
    StringList(Vec<String>),
    U32(u32),
    Guid(Guid),
    Bool(bool),
    Binary(Vec<u8>),
}

#[derive(Debug, Clone)]
struct DevNode {
    instance_id: String,
    enumerator: String,
    class_guid: Guid,
    parent: Option<DevInst>,
    children: Vec<DevInst>,
    status: u32,
    problem_number: u32,
    present: bool,
    properties: BTreeMap<DevPropKey, DevPropValue>,
}

/// `cfgmgr32.dll` Plug and Play device tree manager host.
#[derive(Debug, Clone)]
pub struct CfgMgr32Host {
    nodes: BTreeMap<DevInst, DevNode>,
    id_index: BTreeMap<String, DevInst>,
    root: DevInst,
    next_dev_inst: u32,
}

impl Default for CfgMgr32Host {
    fn default() -> Self {
        Self::new()
    }
}

impl CfgMgr32Host {
    pub fn new() -> Self {
        let mut host = Self {
            nodes: BTreeMap::new(),
            id_index: BTreeMap::new(),
            root: DevInst(1),
            next_dev_inst: 1,
        };

        let root = host.insert_node(
            None,
            r"HTREE\ROOT\0",
            "HTREE",
            "Root Device",
            "System",
            GUID_DEVCLASS_SYSTEM,
            "",
            "Microsoft",
            vec![r"HTREE\ROOT\0".into()],
            DN_ROOT_ENUMERATED | DN_STARTED | DN_NT_ENUMERATOR,
        );
        host.root = root;

        let acpi_hal = host.insert_node(
            Some(root),
            r"ROOT\ACPI_HAL\0000",
            "ACPI_HAL",
            "ACPI x64-based PC",
            "Computer",
            GUID_DEVCLASS_SYSTEM,
            "acpi",
            "(Standard computers)",
            vec!["acpiapic".into(), r"ROOT\ACPI_HAL".into()],
            DN_ROOT_ENUMERATED | DN_DRIVER_LOADED | DN_ENUM_LOADED | DN_STARTED | DN_NT_DRIVER,
        );

        let started_flags =
            DN_DRIVER_LOADED | DN_STARTED | DN_NT_ENUMERATOR | DN_NT_DRIVER | DN_DISABLEABLE;

        // PCI\VEN_80EE&DEV_BEEF (VBoxSVGA)
        host.insert_node(
            Some(acpi_hal),
            r"PCI\VEN_80EE&DEV_BEEF\0",
            "PCI",
            "VirtualBox Graphics Adapter (WDDM)",
            "Display",
            GUID_DEVCLASS_DISPLAY,
            "VBoxWddm",
            "Oracle Corporation",
            vec![
                r"PCI\VEN_80EE&DEV_BEEF&SUBSYS_00000000&REV_00".into(),
                r"PCI\VEN_80EE&DEV_BEEF".into(),
            ],
            started_flags,
        );

        // PCI\VEN_80EE&DEV_CAFE (VMMDev)
        host.insert_node(
            Some(acpi_hal),
            r"PCI\VEN_80EE&DEV_CAFE\0",
            "PCI",
            "VirtualBox Device (VMMDev)",
            "System",
            GUID_DEVCLASS_SYSTEM,
            "VBoxGuest",
            "Oracle Corporation",
            vec![
                r"PCI\VEN_80EE&DEV_CAFE&SUBSYS_00000000&REV_00".into(),
                r"PCI\VEN_80EE&DEV_CAFE".into(),
            ],
            started_flags,
        );

        // PCI\VEN_8086&DEV_7111 (PIIX3 IDE)
        host.insert_node(
            Some(acpi_hal),
            r"PCI\VEN_8086&DEV_7111\0",
            "PCI",
            "Intel(R) 82371AB/EB PCI Bus Master IDE Controller",
            "hdc",
            GUID_DEVCLASS_HDC,
            "intelide",
            "Intel",
            vec![
                r"PCI\VEN_8086&DEV_7111&SUBSYS_00000000&REV_01".into(),
                r"PCI\VEN_8086&DEV_7111".into(),
            ],
            started_flags,
        );

        // USB\VID_0627&PID_0001 (USB Tablet)
        host.insert_node(
            Some(acpi_hal),
            r"USB\VID_0627&PID_0001\0",
            "USB",
            "USB Input Device (QEMU/vibeOS Tablet)",
            "HIDClass",
            GUID_DEVCLASS_HIDCLASS,
            "HidUsb",
            "(Standard system devices)",
            vec![
                r"USB\VID_0627&PID_0001&REV_0000".into(),
                r"USB\VID_0627&PID_0001".into(),
            ],
            started_flags,
        );

        // ACPI\PNP0303 (PS/2 Keyboard)
        host.insert_node(
            Some(acpi_hal),
            r"ACPI\PNP0303\0",
            "ACPI",
            "Standard PS/2 Keyboard",
            "Keyboard",
            GUID_DEVCLASS_KEYBOARD,
            "i8042prt",
            "(Standard keyboards)",
            vec![r"ACPI\PNP0303".into(), "*PNP0303".into()],
            started_flags,
        );

        // ACPI\PNP0F13 (PS/2 Mouse)
        host.insert_node(
            Some(acpi_hal),
            r"ACPI\PNP0F13\0",
            "ACPI",
            "PS/2 Compatible Mouse",
            "Mouse",
            GUID_DEVCLASS_MOUSE,
            "i8042prt",
            "Microsoft",
            vec![r"ACPI\PNP0F13".into(), "*PNP0F13".into()],
            started_flags,
        );

        host
    }

    #[allow(clippy::too_many_arguments)]
    fn insert_node(
        &mut self,
        parent: Option<DevInst>,
        instance_id: &str,
        enumerator: &str,
        desc: &str,
        class_name: &str,
        class_guid: Guid,
        service: &str,
        manufacturer: &str,
        hardware_ids: Vec<String>,
        status: u32,
    ) -> DevInst {
        let dev_inst = DevInst(self.next_dev_inst);
        self.next_dev_inst += 1;

        let mut props = BTreeMap::new();
        props.insert(
            DEVPKEY_DEVICE_DEVICE_DESC,
            DevPropValue::String(desc.to_string()),
        );
        props.insert(
            DEVPKEY_DEVICE_FRIENDLY_NAME,
            DevPropValue::String(desc.to_string()),
        );
        props.insert(
            DEVPKEY_DEVICE_HARDWARE_IDS,
            DevPropValue::StringList(hardware_ids),
        );
        props.insert(
            DEVPKEY_DEVICE_CLASS,
            DevPropValue::String(class_name.to_string()),
        );
        props.insert(DEVPKEY_DEVICE_CLASS_GUID, DevPropValue::Guid(class_guid));
        if !service.is_empty() {
            props.insert(
                DEVPKEY_DEVICE_SERVICE,
                DevPropValue::String(service.to_string()),
            );
        }
        props.insert(
            DEVPKEY_DEVICE_MANUFACTURER,
            DevPropValue::String(manufacturer.to_string()),
        );
        props.insert(
            DEVPKEY_DEVICE_INSTANCE_ID,
            DevPropValue::String(instance_id.to_string()),
        );

        if let Some(p) = parent
            && let Some(pnode) = self.nodes.get_mut(&p)
        {
            pnode.children.push(dev_inst);
        }

        self.id_index
            .insert(instance_id.to_ascii_uppercase(), dev_inst);
        self.nodes.insert(
            dev_inst,
            DevNode {
                instance_id: instance_id.to_string(),
                enumerator: enumerator.to_ascii_uppercase(),
                class_guid,
                parent,
                children: Vec::new(),
                status,
                problem_number: 0,
                present: true,
                properties: props,
            },
        );
        dev_inst
    }

    /// `CM_Locate_DevNodeW`: locates a device node by Device Instance ID (or root if `None`/empty).
    pub fn cm_locate_devnode_w(
        &self,
        device_id: Option<&str>,
        flags: u32,
    ) -> Result<DevInst, u32> {
        let valid_mask =
            CM_LOCATE_DEVNODE_NORMAL | CM_LOCATE_DEVNODE_PHANTOM | CM_LOCATE_DEVNODE_CANCELREMOVE;
        if flags & !valid_mask != 0 {
            return Err(CR_INVALID_FLAG);
        }
        let Some(raw_id) = device_id else {
            return Ok(self.root);
        };
        let trimmed = raw_id.trim();
        if trimmed.is_empty() {
            return Ok(self.root);
        }
        let upper = trimmed.to_ascii_uppercase();
        let dev = if let Some(&exact) = self.id_index.get(&upper) {
            exact
        } else {
            // Also allow matching a canonical prefix like `PCI\VEN_80EE&DEV_BEEF` or `ACPI_HAL`.
            let prefix_slash = format!(r"{}\", upper);
            self.nodes
                .iter()
                .find(|(_, node)| {
                    let nid = node.instance_id.to_ascii_uppercase();
                    nid.starts_with(&prefix_slash) || node.enumerator == upper
                })
                .map(|(&di, _)| di)
                .ok_or(CR_NO_SUCH_DEVNODE)?
        };
        let node = self.nodes.get(&dev).ok_or(CR_NO_SUCH_DEVNODE)?;
        if !node.present && (flags & CM_LOCATE_DEVNODE_PHANTOM) == 0 {
            return Err(CR_NO_SUCH_DEVNODE);
        }
        Ok(dev)
    }

    /// `CM_Get_Child`: returns the first child of `dev_inst`.
    pub fn cm_get_child(&self, dev_inst: DevInst) -> Result<DevInst, u32> {
        let node = self.nodes.get(&dev_inst).ok_or(CR_INVALID_DEVNODE)?;
        node.children.first().copied().ok_or(CR_NO_SUCH_DEVNODE)
    }

    /// `CM_Get_Sibling`: returns the next sibling of `dev_inst`.
    pub fn cm_get_sibling(&self, dev_inst: DevInst) -> Result<DevInst, u32> {
        let node = self.nodes.get(&dev_inst).ok_or(CR_INVALID_DEVNODE)?;
        let parent_id = node.parent.ok_or(CR_NO_SUCH_DEVNODE)?;
        let parent = self.nodes.get(&parent_id).ok_or(CR_INVALID_DEVNODE)?;
        let pos = parent
            .children
            .iter()
            .position(|&c| c == dev_inst)
            .ok_or(CR_NO_SUCH_DEVNODE)?;
        parent
            .children
            .get(pos + 1)
            .copied()
            .ok_or(CR_NO_SUCH_DEVNODE)
    }

    /// `CM_Get_Parent`: returns the parent of `dev_inst`.
    pub fn cm_get_parent(&self, dev_inst: DevInst) -> Result<DevInst, u32> {
        let node = self.nodes.get(&dev_inst).ok_or(CR_INVALID_DEVNODE)?;
        node.parent.ok_or(CR_NO_SUCH_DEVNODE)
    }

    /// `CM_Get_Device_IDW`: returns the Device Instance ID string for `dev_inst`.
    pub fn cm_get_device_id_w(&self, dev_inst: DevInst) -> Result<String, u32> {
        let node = self.nodes.get(&dev_inst).ok_or(CR_INVALID_DEVNODE)?;
        Ok(node.instance_id.clone())
    }

    /// `CM_Get_Device_ID_ListW`: enumerates Device Instance IDs with optional filter flags.
    pub fn cm_get_device_id_list_w(
        &self,
        filter: Option<&str>,
        flags: u32,
    ) -> Result<Vec<String>, u32> {
        let present_only = (flags & CM_GETIDLIST_FILTER_PRESENT) != 0;
        let by_enum = (flags & CM_GETIDLIST_FILTER_ENUMERATOR) != 0;
        let by_class = (flags & CM_GETIDLIST_FILTER_CLASS) != 0;

        let filter_upper = filter.map(|f| f.trim().to_ascii_uppercase());
        let filter_guid = if by_class {
            let f = filter.ok_or(CR_INVALID_POINTER)?;
            Some(Guid::parse(f).map_err(|_| CR_INVALID_DEVICE_ID)?)
        } else {
            None
        };

        let mut out = Vec::new();
        for node in self.nodes.values() {
            if present_only && !node.present {
                continue;
            }
            if by_enum {
                let want = filter_upper.as_deref().unwrap_or("");
                if !want.is_empty() && node.enumerator != want {
                    continue;
                }
            }
            if let Some(want_guid) = filter_guid
                && node.class_guid != want_guid
            {
                continue;
            }
            out.push(node.instance_id.clone());
        }
        Ok(out)
    }

    /// `CM_Get_DevNode_Status`: returns `(status_flags, problem_number)`.
    pub fn cm_get_devnode_status(&self, dev_inst: DevInst) -> Result<(u32, u32), u32> {
        let node = self.nodes.get(&dev_inst).ok_or(CR_INVALID_DEVNODE)?;
        Ok((node.status, node.problem_number))
    }

    /// `CM_Get_DevNode_PropertyW`: reads a unified device property.
    pub fn cm_get_devnode_property_w(
        &self,
        dev_inst: DevInst,
        key: &DevPropKey,
    ) -> Result<DevPropValue, u32> {
        let node = self.nodes.get(&dev_inst).ok_or(CR_INVALID_DEVNODE)?;
        node.properties
            .get(key)
            .cloned()
            .ok_or(CR_NO_SUCH_VALUE)
    }

    /// `CM_Set_DevNode_PropertyW`: writes a unified device property.
    pub fn cm_set_devnode_property_w(
        &mut self,
        dev_inst: DevInst,
        key: DevPropKey,
        value: DevPropValue,
    ) -> Result<(), u32> {
        let node = self.nodes.get_mut(&dev_inst).ok_or(CR_INVALID_DEVNODE)?;
        node.properties.insert(key, value);
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// 2. PropSysHost (propsys.dll)
// ---------------------------------------------------------------------------

pub const S_OK: u32 = 0x0000_0000;
pub const E_INVALIDARG: u32 = 0x8007_0057;
pub const STG_E_ACCESSDENIED: u32 = 0x8003_0005;
pub const TYPE_E_ELEMENTNOTFOUND: u32 = 0x8002_802B;

/// Windows Shell `PROPERTYKEY` (`fmtid` + `pid`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PropertyKey {
    pub fmtid: Guid,
    pub pid: u32,
}

impl PropertyKey {
    pub const fn new(fmtid: Guid, pid: u32) -> Self {
        Self { fmtid, pid }
    }
}

const FMTID_STORAGE: Guid = Guid::new(
    0xb725_f130,
    0x47ef,
    0x101a,
    [0xa5, 0xf1, 0x02, 0x60, 0x8c, 0x9e, 0xeb, 0xac],
);
const FMTID_SHELL_DETAILS: Guid = Guid::new(
    0x2863_6aa6,
    0x953d,
    0x11d2,
    [0xb5, 0xd6, 0x00, 0xc0, 0x4f, 0xd9, 0x18, 0xd0],
);
const FMTID_APP_USER_MODEL: Guid = Guid::new(
    0x9f4c_2855,
    0x9f79,
    0x4b39,
    [0xa8, 0xd0, 0xe1, 0xd4, 0x2d, 0xe1, 0xd5, 0xf3],
);
const FMTID_SUMMARY_INFO: Guid = Guid::new(
    0xf29f_85e0,
    0x4ff9,
    0x1068,
    [0xab, 0x91, 0x08, 0x00, 0x2b, 0x27, 0xb3, 0xd9],
);
const FMTID_ITEM_PATH_DISPLAY: Guid = Guid::new(
    0xe3e0_584c,
    0xb788,
    0x4a5a,
    [0xbb, 0x20, 0x7f, 0x5a, 0x44, 0xc9, 0xac, 0xdd],
);
const FMTID_KIND: Guid = Guid::new(
    0x1e3e_e840,
    0xbc2b,
    0x476c,
    [0x82, 0x37, 0x2a, 0xcd, 0x1a, 0x83, 0x9b, 0x22],
);

pub const PKEY_ITEM_TYPE_TEXT: PropertyKey = PropertyKey::new(FMTID_STORAGE, 4);
pub const PKEY_ITEM_NAME_DISPLAY: PropertyKey = PropertyKey::new(FMTID_STORAGE, 10);
pub const PKEY_SIZE: PropertyKey = PropertyKey::new(FMTID_STORAGE, 12);
pub const PKEY_DATE_MODIFIED: PropertyKey = PropertyKey::new(FMTID_STORAGE, 14);
pub const PKEY_DATE_CREATED: PropertyKey = PropertyKey::new(FMTID_STORAGE, 15);
pub const PKEY_ITEM_TYPE: PropertyKey = PropertyKey::new(FMTID_SHELL_DETAILS, 11);
pub const PKEY_ITEM_PATH_DISPLAY: PropertyKey = PropertyKey::new(FMTID_ITEM_PATH_DISPLAY, 7);
pub const PKEY_APP_USER_MODEL_RELAUNCH_COMMAND: PropertyKey =
    PropertyKey::new(FMTID_APP_USER_MODEL, 2);
pub const PKEY_APP_USER_MODEL_RELAUNCH_DISPLAY_NAME: PropertyKey =
    PropertyKey::new(FMTID_APP_USER_MODEL, 4);
pub const PKEY_APP_USER_MODEL_ID: PropertyKey = PropertyKey::new(FMTID_APP_USER_MODEL, 5);
pub const PKEY_TITLE: PropertyKey = PropertyKey::new(FMTID_SUMMARY_INFO, 2);
pub const PKEY_AUTHOR: PropertyKey = PropertyKey::new(FMTID_SUMMARY_INFO, 4);
pub const PKEY_KIND: PropertyKey = PropertyKey::new(FMTID_KIND, 3);

/// Value stored in an `IPropertyStore` (`PROPVARIANT` subset).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PropValue {
    Empty,
    String(String),
    StringVec(Vec<String>),
    U32(u32),
    U64(u64),
    I64(i64),
    Bool(bool),
    FileTime(u64),
    Blob(Vec<u8>),
    Guid(Guid),
}

/// Handle to a property store managed by `PropSysHost`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PropertyStoreId(pub u64);

/// `IPropertyStore` implementation (`GetCount`, `GetAt`, `GetValue`, `SetValue`, `Commit`).
#[derive(Debug, Clone, Default)]
pub struct PropertyStore {
    committed: BTreeMap<PropertyKey, PropValue>,
    pending: BTreeMap<PropertyKey, Option<PropValue>>,
    read_only: bool,
    commit_count: u64,
}

impl PropertyStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn new_read_only(initial: BTreeMap<PropertyKey, PropValue>) -> Self {
        Self {
            committed: initial,
            pending: BTreeMap::new(),
            read_only: true,
            commit_count: 0,
        }
    }

    fn effective_keys(&self) -> Vec<PropertyKey> {
        let mut merged = self.committed.clone();
        for (&k, v) in &self.pending {
            match v {
                Some(val) if *val != PropValue::Empty => {
                    merged.insert(k, val.clone());
                }
                _ => {
                    merged.remove(&k);
                }
            }
        }
        merged.keys().copied().collect()
    }

    /// `IPropertyStore::GetCount`.
    pub fn get_count(&self) -> u32 {
        self.effective_keys().len() as u32
    }

    /// `IPropertyStore::GetAt`.
    pub fn get_at(&self, index: u32) -> Result<PropertyKey, u32> {
        self.effective_keys()
            .get(index as usize)
            .copied()
            .ok_or(E_INVALIDARG)
    }

    /// `IPropertyStore::GetValue`: returns `PropValue::Empty` if the key is absent.
    pub fn get_value(&self, key: &PropertyKey) -> PropValue {
        if let Some(pending_opt) = self.pending.get(key) {
            return pending_opt.clone().unwrap_or(PropValue::Empty);
        }
        self.committed.get(key).cloned().unwrap_or(PropValue::Empty)
    }

    /// `IPropertyStore::SetValue`: stages a value change until `Commit`.
    pub fn set_value(&mut self, key: PropertyKey, value: PropValue) -> Result<(), u32> {
        if self.read_only {
            return Err(STG_E_ACCESSDENIED);
        }
        if value == PropValue::Empty {
            self.pending.insert(key, None);
        } else {
            self.pending.insert(key, Some(value));
        }
        Ok(())
    }

    /// `IPropertyStore::Commit`: applies all pending writes to committed storage.
    pub fn commit(&mut self) -> Result<(), u32> {
        if self.read_only {
            return Err(STG_E_ACCESSDENIED);
        }
        let pending = std::mem::take(&mut self.pending);
        for (k, v) in pending {
            match v {
                Some(val) if val != PropValue::Empty => {
                    self.committed.insert(k, val);
                }
                _ => {
                    self.committed.remove(&k);
                }
            }
        }
        self.commit_count += 1;
        Ok(())
    }

    pub fn is_dirty(&self) -> bool {
        !self.pending.is_empty()
    }

    pub fn commit_count(&self) -> u64 {
        self.commit_count
    }

    /// Reads the last committed value directly (ignoring uncommitted staged writes).
    pub fn get_committed_value(&self, key: &PropertyKey) -> PropValue {
        self.committed.get(key).cloned().unwrap_or(PropValue::Empty)
    }
}

/// `propsys.dll` canonical property schema and `IPropertyStore` host.
#[derive(Debug, Clone)]
pub struct PropSysHost {
    name_to_key: BTreeMap<String, PropertyKey>,
    key_to_name: BTreeMap<PropertyKey, String>,
    stores: BTreeMap<PropertyStoreId, PropertyStore>,
    next_store_id: u64,
}

impl Default for PropSysHost {
    fn default() -> Self {
        Self::new()
    }
}

impl PropSysHost {
    pub fn new() -> Self {
        let mut host = Self {
            name_to_key: BTreeMap::new(),
            key_to_name: BTreeMap::new(),
            stores: BTreeMap::new(),
            next_store_id: 0x5000_0001,
        };
        let builtins = [
            ("System.ItemNameDisplay", PKEY_ITEM_NAME_DISPLAY),
            ("System.Size", PKEY_SIZE),
            ("System.DateModified", PKEY_DATE_MODIFIED),
            ("System.DateCreated", PKEY_DATE_CREATED),
            ("System.ItemTypeText", PKEY_ITEM_TYPE_TEXT),
            ("System.ItemType", PKEY_ITEM_TYPE),
            ("System.ItemPathDisplay", PKEY_ITEM_PATH_DISPLAY),
            ("System.AppUserModel.ID", PKEY_APP_USER_MODEL_ID),
            (
                "System.AppUserModel.RelaunchCommand",
                PKEY_APP_USER_MODEL_RELAUNCH_COMMAND,
            ),
            (
                "System.AppUserModel.RelaunchDisplayNameResource",
                PKEY_APP_USER_MODEL_RELAUNCH_DISPLAY_NAME,
            ),
            ("System.Title", PKEY_TITLE),
            ("System.Author", PKEY_AUTHOR),
            ("System.Kind", PKEY_KIND),
        ];
        for (name, key) in builtins {
            host.register_canonical_property(name, key);
        }
        host
    }

    pub fn register_canonical_property(&mut self, canonical_name: &str, key: PropertyKey) {
        self.name_to_key
            .insert(canonical_name.to_ascii_lowercase(), key);
        self.key_to_name.insert(key, canonical_name.to_string());
    }

    /// `PSGetPropertyKeyFromName`: maps a canonical property name (e.g. `System.ItemNameDisplay`)
    /// to its `PROPERTYKEY`.
    pub fn ps_get_property_key_from_name(&self, canonical_name: &str) -> Result<PropertyKey, u32> {
        self.name_to_key
            .get(&canonical_name.trim().to_ascii_lowercase())
            .copied()
            .ok_or(TYPE_E_ELEMENTNOTFOUND)
    }

    /// `PSGetNameFromPropertyKey`: maps a `PROPERTYKEY` back to its canonical name.
    pub fn ps_get_name_from_property_key(&self, key: &PropertyKey) -> Result<String, u32> {
        self.key_to_name
            .get(key)
            .cloned()
            .ok_or(TYPE_E_ELEMENTNOTFOUND)
    }

    /// `PSCreateMemoryPropertyStore`: allocates a new in-memory `IPropertyStore`.
    pub fn ps_create_memory_property_store(&mut self) -> PropertyStoreId {
        let id = PropertyStoreId(self.next_store_id);
        self.next_store_id += 1;
        self.stores.insert(id, PropertyStore::new());
        id
    }

    pub fn store(&self, id: PropertyStoreId) -> Option<&PropertyStore> {
        self.stores.get(&id)
    }

    pub fn store_mut(&mut self, id: PropertyStoreId) -> Option<&mut PropertyStore> {
        self.stores.get_mut(&id)
    }
}

// ---------------------------------------------------------------------------
// 3. UrlMonHost (urlmon.dll)
// ---------------------------------------------------------------------------

pub const FMFD_DEFAULT: u32 = 0x0000_0000;
pub const FMFD_URLASFILENAME: u32 = 0x0000_0001;
pub const FMFD_ENABLEMIMESNIFFING: u32 = 0x0000_0002;
pub const FMFD_IGNOREMIMETEXTPLAIN: u32 = 0x0000_0004;
pub const FMFD_RESPECTTEXTPLAIN: u32 = 0x0000_0010;
pub const FMFD_RETURNUPDATEDIMGMIMES: u32 = 0x0000_0020;

pub const URL_MK_LEGACY: u32 = 0x0000_0000;
pub const URL_MK_UNIFORM: u32 = 0x0000_0001;
pub const URL_MK_NO_CANONICALIZE: u32 = 0x0000_0002;

pub const URLPOLICY_ALLOW: u32 = 0x00;
pub const URLPOLICY_QUERY: u32 = 0x01;
pub const URLPOLICY_DISALLOW: u32 = 0x03;

pub const URLACTION_DOWNLOAD_SIGNED_ACTIVEX: u32 = 0x1001;
pub const URLACTION_DOWNLOAD_UNSIGNED_ACTIVEX: u32 = 0x1004;
pub const URLACTION_SCRIPT_RUN: u32 = 0x1400;
pub const URLACTION_SHELL_EXECUTE_HIGHRISK: u32 = 0x1806;
pub const URLACTION_COOKIES: u32 = 0x1A10;

pub const INET_E_INVALID_URL: u32 = 0x800C_0002;
pub const MK_E_SYNTAX: u32 = 0x8004_01E4;

/// Internet Explorer / Windows URL Security Zones (`URLZONE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u32)]
pub enum UrlZone {
    LocalMachine = 0,
    Intranet = 1,
    Trusted = 2,
    Internet = 3,
    Restricted = 4,
}

/// `IInternetSecurityManager` instance returned by `CoInternetCreateSecurityManager`.
#[derive(Debug, Clone)]
pub struct InternetSecurityManager {
    zone_mappings: BTreeMap<String, UrlZone>,
}

impl Default for InternetSecurityManager {
    fn default() -> Self {
        Self::new()
    }
}

impl InternetSecurityManager {
    pub fn new() -> Self {
        Self {
            zone_mappings: BTreeMap::new(),
        }
    }

    /// `IInternetSecurityManager::SetZoneMapping`: maps a host or wildcard pattern to a zone.
    pub fn set_zone_mapping(&mut self, zone: UrlZone, pattern: &str) -> Result<(), u32> {
        let cleaned = pattern.trim().to_ascii_lowercase();
        if cleaned.is_empty() {
            return Err(E_INVALIDARG);
        }
        self.zone_mappings.insert(cleaned, zone);
        Ok(())
    }

    fn extract_host(url: &str) -> Option<String> {
        let lower = url.trim().to_ascii_lowercase();
        let after_scheme = if let Some(idx) = lower.find("://") {
            &lower[idx + 3..]
        } else {
            return None;
        };
        let authority = after_scheme.split('/').next().unwrap_or("");
        let host_port = authority.rsplit('@').next().unwrap_or(authority);
        if host_port.starts_with('[') {
            // IPv6 literal
            let end = host_port.find(']')?;
            return Some(host_port[..=end].to_string());
        }
        let host = host_port.split(':').next().unwrap_or("");
        if host.is_empty() {
            None
        } else {
            Some(host.to_string())
        }
    }

    fn matches_pattern(host: &str, pattern: &str) -> bool {
        if let Some(suffix) = pattern.strip_prefix("*.") {
            host == suffix || host.ends_with(&format!(".{}", suffix))
        } else {
            host == pattern
        }
    }

    /// `IInternetSecurityManager::MapUrlToZone`: classifies a URL into one of the 5 Windows zones.
    pub fn map_url_to_zone(&self, url: &str) -> Result<UrlZone, u32> {
        let trimmed = url.trim();
        if trimmed.is_empty() {
            return Err(INET_E_INVALID_URL);
        }
        let lower = trimmed.to_ascii_lowercase();

        // Local file paths (e.g. C:\Windows\... or file:///C:/...)
        if lower.starts_with("file:///")
            || lower.starts_with("file://localhost/")
            || (trimmed.len() >= 3
                && trimmed.as_bytes()[0].is_ascii_alphabetic()
                && trimmed.as_bytes()[1] == b':'
                && (trimmed.as_bytes()[2] == b'\\' || trimmed.as_bytes()[2] == b'/'))
        {
            return Ok(UrlZone::LocalMachine);
        }

        // UNC paths (\\server\share) -> Local Intranet
        if trimmed.starts_with(r"\\") || lower.starts_with("file://") {
            return Ok(UrlZone::Intranet);
        }

        let host = Self::extract_host(trimmed).ok_or(INET_E_INVALID_URL)?;

        // Check explicit zone mappings (exact match first, then wildcard).
        if let Some(&zone) = self.zone_mappings.get(&host) {
            return Ok(zone);
        }
        for (pat, &zone) in &self.zone_mappings {
            if Self::matches_pattern(&host, pat) {
                return Ok(zone);
            }
        }

        // Loopback or dotless intranet hostname.
        if host == "localhost"
            || host == "127.0.0.1"
            || host == "[::1]"
            || !host.contains('.')
        {
            return Ok(UrlZone::Intranet);
        }

        Ok(UrlZone::Internet)
    }

    /// `IInternetSecurityManager::ProcessUrlAction`: returns `URLPOLICY_ALLOW`/`QUERY`/`DISALLOW`.
    pub fn process_url_action(&self, url: &str, action: u32) -> Result<u32, u32> {
        let zone = self.map_url_to_zone(url)?;
        let policy = match (zone, action) {
            (UrlZone::LocalMachine, _) => URLPOLICY_ALLOW,
            (UrlZone::Restricted, _) => URLPOLICY_DISALLOW,
            (UrlZone::Trusted, URLACTION_SCRIPT_RUN | URLACTION_COOKIES) => URLPOLICY_ALLOW,
            (UrlZone::Trusted, URLACTION_DOWNLOAD_SIGNED_ACTIVEX) => URLPOLICY_QUERY,
            (UrlZone::Intranet, URLACTION_SCRIPT_RUN | URLACTION_COOKIES) => URLPOLICY_ALLOW,
            (UrlZone::Intranet, URLACTION_SHELL_EXECUTE_HIGHRISK) => URLPOLICY_QUERY,
            (UrlZone::Internet, URLACTION_SCRIPT_RUN | URLACTION_COOKIES) => URLPOLICY_ALLOW,
            (UrlZone::Internet, URLACTION_DOWNLOAD_UNSIGNED_ACTIVEX) => URLPOLICY_DISALLOW,
            (UrlZone::Internet, URLACTION_SHELL_EXECUTE_HIGHRISK) => URLPOLICY_QUERY,
            _ => URLPOLICY_QUERY,
        };
        Ok(policy)
    }
}

/// Handle to a URL moniker created by `CreateURLMonikerEx`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct UrlMonikerId(pub u64);

/// Parsed URL moniker (`IMoniker`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UrlMoniker {
    pub id: UrlMonikerId,
    pub display_name: String,
    pub scheme: String,
    pub host: String,
    pub path: String,
    pub flags: u32,
}

/// `urlmon.dll` MIME sniffer, security zone manager, User-Agent, and URL moniker host.
#[derive(Debug, Clone)]
pub struct UrlMonHost {
    user_agent: String,
    security_manager: InternetSecurityManager,
    monikers: BTreeMap<UrlMonikerId, UrlMoniker>,
    next_moniker_id: u64,
}

impl Default for UrlMonHost {
    fn default() -> Self {
        Self::new()
    }
}

impl UrlMonHost {
    pub fn new() -> Self {
        Self {
            user_agent:
                "Mozilla/4.0 (compatible; MSIE 7.0; Windows NT 10.0; Win64; x64; Trident/7.0)"
                    .to_string(),
            security_manager: InternetSecurityManager::new(),
            monikers: BTreeMap::new(),
            next_moniker_id: 0x6000_0001,
        }
    }

    /// `FindMimeFromData`: IE/Windows magic-byte MIME sniffing for PNG, JPEG, GIF,
    /// BMP, WebP, HTML, XML, PDF, ZIP, and PE executables, with proposed-MIME and
    /// URL extension fallback.
    pub fn find_mime_from_data(
        &self,
        url: Option<&str>,
        buffer: Option<&[u8]>,
        proposed_mime: Option<&str>,
        flags: u32,
    ) -> Result<String, u32> {
        let proposed = proposed_mime.map(|m| m.trim().to_ascii_lowercase());
        let respect_text_plain = (flags & FMFD_RESPECTTEXTPLAIN) != 0;

        if respect_text_plain && proposed.as_deref() == Some("text/plain") {
            return Ok("text/plain".to_string());
        }

        if let Some(data) = buffer
            && !data.is_empty()
        {
            if let Some(sniffed) = Self::sniff_magic_bytes(data) {
                return Ok(sniffed.to_string());
            }
        }

        if let Some(ref prop) = proposed
            && !prop.is_empty()
            && prop != "application/octet-stream"
            && (prop != "text/plain" || (flags & FMFD_IGNOREMIMETEXTPLAIN) == 0)
        {
            return Ok(prop.clone());
        }

        if let Some(u) = url
            && let Some(ext_mime) = Self::mime_from_url_extension(u)
        {
            return Ok(ext_mime.to_string());
        }

        if let Some(data) = buffer {
            if data.is_empty() || Self::looks_like_text(data) {
                return Ok("text/plain".to_string());
            }
            return Ok("application/octet-stream".to_string());
        }

        Err(E_INVALIDARG)
    }

    fn sniff_magic_bytes(data: &[u8]) -> Option<&'static str> {
        // PNG: 89 50 4E 47 0D 0A 1A 0A
        if data.len() >= 8 && data[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] {
            return Some("image/png");
        }
        // JPEG: FF D8 FF
        if data.len() >= 3 && data[..3] == [0xFF, 0xD8, 0xFF] {
            return Some("image/jpeg");
        }
        // GIF: GIF87a or GIF89a
        if data.len() >= 6 && (&data[..6] == b"GIF87a" || &data[..6] == b"GIF89a") {
            return Some("image/gif");
        }
        // WebP: RIFF....WEBP
        if data.len() >= 12 && &data[..4] == b"RIFF" && &data[8..12] == b"WEBP" {
            return Some("image/webp");
        }
        // BMP: BM (with at least header prefix)
        if data.len() >= 6 && &data[..2] == b"BM" {
            return Some("image/bmp");
        }
        // PDF: %PDF-
        if data.len() >= 5 && &data[..5] == b"%PDF-" {
            return Some("application/pdf");
        }
        // ZIP: PK\x03\x04, PK\x05\x06, or PK\x07\x08
        if data.len() >= 4
            && data[0] == b'P'
            && data[1] == b'K'
            && matches!(
                (data[2], data[3]),
                (0x03, 0x04) | (0x05, 0x06) | (0x07, 0x08)
            )
        {
            return Some("application/x-zip-compressed");
        }
        // PE / MZ executable
        if data.len() >= 2 && &data[..2] == b"MZ" {
            // Confirm either valid PE signature at e_lfanew or standard DOS/PE stub.
            if data.len() >= 64 {
                let pe_off = u32::from_le_bytes([data[60], data[61], data[62], data[63]]) as usize;
                if pe_off + 4 <= data.len() && &data[pe_off..pe_off + 4] == b"PE\0\0" {
                    return Some("application/x-msdownload");
                }
            }
            return Some("application/x-msdownload");
        }

        // Skip optional UTF-8 BOM and leading ASCII whitespace for HTML/XML sniffing.
        let mut slice = data;
        if slice.len() >= 3 && slice[..3] == [0xEF, 0xBB, 0xBF] {
            slice = &slice[3..];
        }
        while let Some(&b) = slice.first() {
            if matches!(b, b' ' | b'\t' | b'\r' | b'\n' | 0x0C) {
                slice = &slice[1..];
            } else {
                break;
            }
        }

        if Self::starts_with_ascii_ci(slice, b"<?xml") {
            return Some("text/xml");
        }

        const HTML_TOKENS: &[&[u8]] = &[
            b"<!doctype html",
            b"<html",
            b"<head",
            b"<script",
            b"<iframe",
            b"<h1",
            b"<div",
            b"<font",
            b"<table",
            b"<style",
            b"<title",
            b"<body",
            b"<br",
            b"<p>",
            b"<p ",
            b"<!--",
        ];
        for tok in HTML_TOKENS {
            if Self::starts_with_ascii_ci(slice, tok) {
                return Some("text/html");
            }
        }

        None
    }

    fn starts_with_ascii_ci(haystack: &[u8], needle: &[u8]) -> bool {
        if haystack.len() < needle.len() {
            return false;
        }
        haystack[..needle.len()]
            .iter()
            .zip(needle.iter())
            .all(|(&a, &b)| a.to_ascii_lowercase() == b.to_ascii_lowercase())
    }

    fn looks_like_text(data: &[u8]) -> bool {
        let sample = &data[..data.len().min(256)];
        !sample
            .iter()
            .any(|&b| b == 0 || (b < 0x20 && !matches!(b, b'\t' | b'\r' | b'\n' | 0x0C)))
    }

    fn mime_from_url_extension(url: &str) -> Option<&'static str> {
        let without_query = url.split(['?', '#']).next().unwrap_or(url);
        let dot = without_query.rfind('.')?;
        let ext = without_query[dot + 1..].to_ascii_lowercase();
        match ext.as_str() {
            "htm" | "html" => Some("text/html"),
            "xml" => Some("text/xml"),
            "css" => Some("text/css"),
            "js" | "mjs" => Some("application/javascript"),
            "json" => Some("application/json"),
            "png" => Some("image/png"),
            "jpg" | "jpeg" => Some("image/jpeg"),
            "gif" => Some("image/gif"),
            "bmp" => Some("image/bmp"),
            "webp" => Some("image/webp"),
            "svg" => Some("image/svg+xml"),
            "ico" => Some("image/x-icon"),
            "pdf" => Some("application/pdf"),
            "zip" => Some("application/x-zip-compressed"),
            "exe" | "dll" => Some("application/x-msdownload"),
            "txt" => Some("text/plain"),
            _ => None,
        }
    }

    /// `CoInternetCreateSecurityManager`: returns a reference to the URL security manager.
    pub fn co_internet_create_security_manager(&self) -> &InternetSecurityManager {
        &self.security_manager
    }

    /// Mutable access to configure zone mappings on the security manager.
    pub fn security_manager_mut(&mut self) -> &mut InternetSecurityManager {
        &mut self.security_manager
    }

    /// `ObtainUserAgentString`: returns the configured User-Agent string (optionally truncated to `max_len`).
    pub fn obtain_user_agent_string(&self, max_len: Option<usize>) -> String {
        match max_len {
            Some(0) => String::new(),
            Some(limit) if self.user_agent.len() > limit => self.user_agent[..limit].to_string(),
            _ => self.user_agent.clone(),
        }
    }

    pub fn set_user_agent_string(&mut self, ua: impl Into<String>) {
        self.user_agent = ua.into();
    }

    /// `CreateURLMonikerEx`: parses and canonicalizes a URL (resolving relative URLs against
    /// an optional base moniker) and returns its `UrlMonikerId`.
    pub fn create_url_moniker_ex(
        &mut self,
        base_context: Option<UrlMonikerId>,
        url: &str,
        flags: u32,
    ) -> Result<UrlMonikerId, u32> {
        let trimmed = url.trim();
        if trimmed.is_empty() {
            return Err(MK_E_SYNTAX);
        }

        let resolved = if trimmed.contains("://") {
            trimmed.to_string()
        } else if let Some(base_id) = base_context {
            let base = self.monikers.get(&base_id).ok_or(E_INVALIDARG)?;
            if trimmed.starts_with('/') {
                format!("{}://{}{}", base.scheme, base.host, trimmed)
            } else {
                let dir = match base.path.rfind('/') {
                    Some(idx) => &base.path[..=idx],
                    None => "/",
                };
                format!("{}://{}{}{}", base.scheme, base.host, dir, trimmed)
            }
        } else {
            return Err(MK_E_SYNTAX);
        };

        let scheme_end = resolved.find("://").ok_or(MK_E_SYNTAX)?;
        let scheme = resolved[..scheme_end].to_ascii_lowercase();
        let rest = &resolved[scheme_end + 3..];
        let (host, raw_path) = match rest.find('/') {
            Some(idx) => (rest[..idx].to_string(), rest[idx..].to_string()),
            None => (rest.to_string(), "/".to_string()),
        };

        let path = if (flags & URL_MK_NO_CANONICALIZE) != 0 {
            raw_path
        } else {
            Self::canonicalize_path(&raw_path)
        };
        let display_name = format!("{}://{}{}", scheme, host, path);

        let id = UrlMonikerId(self.next_moniker_id);
        self.next_moniker_id += 1;
        self.monikers.insert(
            id,
            UrlMoniker {
                id,
                display_name,
                scheme,
                host,
                path,
                flags,
            },
        );
        Ok(id)
    }

    fn canonicalize_path(path: &str) -> String {
        let (path_part, suffix) = match path.find(['?', '#']) {
            Some(idx) => (&path[..idx], &path[idx..]),
            None => (path, ""),
        };
        let trailing_slash = path_part.ends_with('/') && path_part.len() > 1;
        let mut stack: Vec<&str> = Vec::new();
        for seg in path_part.split('/') {
            match seg {
                "" | "." => {}
                ".." => {
                    stack.pop();
                }
                other => stack.push(other),
            }
        }
        let mut out = format!("/{}", stack.join("/"));
        if trailing_slash && !out.ends_with('/') {
            out.push('/');
        }
        out.push_str(suffix);
        out
    }

    pub fn moniker(&self, id: UrlMonikerId) -> Option<&UrlMoniker> {
        self.monikers.get(&id)
    }
}
