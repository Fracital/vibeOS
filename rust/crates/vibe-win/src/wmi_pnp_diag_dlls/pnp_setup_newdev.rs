#![forbid(unsafe_code)]

//! Plug-and-Play, Device Object, SetupAPI, Device Runtime Log, and Silent Driver
//! Installer stack: `cfgmgr32.dll`, `devobj.dll`, `devrtl.dll`, `setupapi.dll`,
//! and `newdev.dll`.

use std::collections::{BTreeMap, VecDeque};

// ---------------------------------------------------------------------------
// Authentic Configuration Manager (cfgmgr32.dll) return codes & flags
// ---------------------------------------------------------------------------

pub const CR_SUCCESS: u32 = 0x0000_0000;
pub const CR_DEFAULT: u32 = 0x0000_0001;
pub const CR_OUT_OF_MEMORY: u32 = 0x0000_0002;
pub const CR_INVALID_POINTER: u32 = 0x0000_0003;
pub const CR_INVALID_FLAG: u32 = 0x0000_0004;
pub const CR_INVALID_DEVNODE: u32 = 0x0000_0005;
pub const CR_NO_SUCH_DEVNODE: u32 = 0x0000_000D;
pub const CR_NO_MORE_SUBKEYS: u32 = 0x0000_0016;
pub const CR_BUFFER_SMALL: u32 = 0x0000_001A;
pub const CR_INVALID_DATA: u32 = 0x0000_001F;
pub const CR_NO_SUCH_VALUE: u32 = 0x0000_0025;
pub const CR_FAILURE: u32 = 0x0000_0013;

// DevNode status flags (DN_*)
pub const DN_ROOT_ENUMERATED: u32 = 0x0000_0001;
pub const DN_DRIVER_LOADED: u32 = 0x0000_0002;
pub const DN_ENUM_LOADED: u32 = 0x0000_0004;
pub const DN_STARTED: u32 = 0x0000_0008;
pub const DN_MANUAL: u32 = 0x0000_0010;
pub const DN_HAS_PROBLEM: u32 = 0x0000_0400;
pub const DN_DISABLEABLE: u32 = 0x0000_2000;
pub const DN_REMOVABLE: u32 = 0x0000_4000;
pub const DN_NT_ENUMERATOR: u32 = 0x0100_0000;
pub const DN_NT_DRIVER: u32 = 0x0200_0000;

// CM_DRP_* registry property IDs (matches SPDRP_* + 1 in Windows SDK)
pub const CM_DRP_DEVICEDESC: u32 = 0x0000_0001;
pub const CM_DRP_HARDWAREID: u32 = 0x0000_0002;
pub const CM_DRP_COMPATIBLEIDS: u32 = 0x0000_0003;
pub const CM_DRP_SERVICE: u32 = 0x0000_0005;
pub const CM_DRP_CLASS: u32 = 0x0000_0008;
pub const CM_DRP_CLASSGUID: u32 = 0x0000_0009;
pub const CM_DRP_DRIVER: u32 = 0x0000_000A;
pub const CM_DRP_MFG: u32 = 0x0000_000C;
pub const CM_DRP_FRIENDLYNAME: u32 = 0x0000_000D;
pub const CM_DRP_LOCATION_INFORMATION: u32 = 0x0000_000E;
pub const CM_DRP_ENUMERATOR_NAME: u32 = 0x0000_0017;

// SPDRP_* registry property IDs (setupapi.dll: SPDRP_X = CM_DRP_X - 1)
pub const SPDRP_DEVICEDESC: u32 = 0x0000_0000;
pub const SPDRP_HARDWAREID: u32 = 0x0000_0001;
pub const SPDRP_COMPATIBLEIDS: u32 = 0x0000_0002;
pub const SPDRP_SERVICE: u32 = 0x0000_0004;
pub const SPDRP_CLASS: u32 = 0x0000_0007;
pub const SPDRP_CLASSGUID: u32 = 0x0000_0008;
pub const SPDRP_DRIVER: u32 = 0x0000_0009;
pub const SPDRP_MFG: u32 = 0x0000_000B;
pub const SPDRP_FRIENDLYNAME: u32 = 0x0000_000C;
pub const SPDRP_LOCATION_INFORMATION: u32 = 0x0000_000D;
pub const SPDRP_ENUMERATOR_NAME: u32 = 0x0000_0016;

// SetupDiGetClassDevsW flags
pub const DIGCF_DEFAULT: u32 = 0x0000_0001;
pub const DIGCF_PRESENT: u32 = 0x0000_0002;
pub const DIGCF_ALLCLASSES: u32 = 0x0000_0004;
pub const DIGCF_PROFILE: u32 = 0x0000_0008;
pub const DIGCF_DEVICEINTERFACE: u32 = 0x0000_0010;

// Well-known device class & interface GUIDs
pub const GUID_DEVCLASS_SYSTEM: &str = "{4d36e97d-e325-11ce-bfc1-08002be10318}";
pub const GUID_DEVCLASS_DISPLAY: &str = "{4d36e968-e325-11ce-bfc1-08002be10318}";
pub const GUID_DEVCLASS_DISKDRIVE: &str = "{4d36e967-e325-11ce-bfc1-08002be10318}";
pub const GUID_DEVCLASS_NET: &str = "{4d36e972-e325-11ce-bfc1-08002be10318}";
pub const GUID_DEVCLASS_HIDCLASS: &str = "{745a17a0-74d3-11d0-b6fe-00a0c90f57da}";

pub const GUID_DEVINTERFACE_DISPLAY_ADAPTER: &str = "{5b45201d-f2f2-4f3b-85bb-30ff1f953599}";
pub const GUID_DEVINTERFACE_DISK: &str = "{53f56307-b6bf-11d0-94f2-00a0c91efb8b}";
pub const GUID_DEVINTERFACE_NET: &str = "{cac88484-7515-4c03-82e6-71a87abac361}";
pub const GUID_DEVINTERFACE_HID: &str = "{4d1e55b2-f16f-11cf-88cb-001111000030}";

// newdev.dll flags
pub const DIIRFLAG_FORCE_INF: u32 = 0x0000_0002;
pub const DIIRFLAG_PRE_INSTALL: u32 = 0x0000_0004;
pub const INSTALLFLAG_FORCE: u32 = 0x0000_0001;
pub const INSTALLFLAG_READONLY: u32 = 0x0000_0002;
pub const INSTALLFLAG_NONINTERACTIVE: u32 = 0x0000_0004;
pub const ROLLBACK_FLAG_NO_UI: u32 = 0x0000_0001;

// Win32 error codes
pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_FILE_NOT_FOUND: u32 = 2;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_NO_MORE_ITEMS: u32 = 259;
pub const ERROR_NO_SUCH_DEVINST: u32 = 0xE000_020B;
pub const ERROR_NO_BACKUP: u32 = 0xE000_023A;

// ===========================================================================
// 1. devrtl.dll: Device Runtime Library (setupapi/PnP diagnostic log ring)
// ===========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum TextLogLevel {
    Error = 1,
    Warning = 2,
    Info = 3,
    Verbose = 4,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextLogEntry {
    pub seq: u64,
    pub thread_token: u64,
    pub level: TextLogLevel,
    pub category: String,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct DevRtlLog {
    capacity: usize,
    next_seq: u64,
    thread_tokens: BTreeMap<u32, u64>,
    entries: VecDeque<TextLogEntry>,
}

impl Default for DevRtlLog {
    fn default() -> Self {
        Self::new(256)
    }
}

impl DevRtlLog {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(16),
            next_seq: 1,
            thread_tokens: BTreeMap::new(),
            entries: VecDeque::new(),
        }
    }

    /// `DevRtlGetThreadLogToken`
    pub fn dev_rtl_get_thread_log_token(&self, thread_id: u32) -> u64 {
        *self.thread_tokens.get(&thread_id).unwrap_or(&0)
    }

    /// `DevRtlSetThreadLogToken`
    pub fn dev_rtl_set_thread_log_token(&mut self, thread_id: u32, token: u64) {
        self.thread_tokens.insert(thread_id, token);
    }

    /// `DevRtlWriteTextLog`
    pub fn dev_rtl_write_text_log(
        &mut self,
        thread_token: u64,
        level: TextLogLevel,
        category: &str,
        message: &str,
    ) -> u64 {
        let seq = self.next_seq;
        self.next_seq += 1;
        if self.entries.len() >= self.capacity {
            self.entries.pop_front();
        }
        self.entries.push_back(TextLogEntry {
            seq,
            thread_token,
            level,
            category: category.to_string(),
            message: message.to_string(),
        });
        seq
    }

    pub fn entries(&self) -> &VecDeque<TextLogEntry> {
        &self.entries
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn format_log(&self) -> String {
        let mut out = String::new();
        for e in &self.entries {
            let tag = match e.level {
                TextLogLevel::Error => "!!!",
                TextLogLevel::Warning => "!",
                TextLogLevel::Info => "   ",
                TextLogLevel::Verbose => "...",
            };
            out.push_str(&format!(
                "{tag} [{:04}] [tok={}] {}: {}\n",
                e.seq, e.thread_token, e.category, e.message
            ));
        }
        out
    }
}

// ===========================================================================
// 2. cfgmgr32.dll: Configuration Manager PnP Tree & Notifications
// ===========================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriverRevision {
    pub inf_path: String,
    pub driver_version: String,
    pub service_name: String,
    pub provider: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceInterfaceEntry {
    pub interface_class_guid: String,
    pub symbolic_link: String,
    pub devinst: u32,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DevNode {
    pub devinst: u32,
    pub instance_id: String,
    pub parent: Option<u32>,
    pub children: Vec<u32>,
    pub status: u32,
    pub problem_number: u32,
    pub present: bool,
    pub properties: BTreeMap<u32, String>,
    pub custom_properties: BTreeMap<String, String>,
    pub active_driver: Option<DriverRevision>,
    pub driver_history: Vec<DriverRevision>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmNotifyFilterType {
    DeviceInterface,
    DeviceInstance,
    All,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CmNotificationRegistration {
    pub handle: u64,
    pub filter_type: CmNotifyFilterType,
    pub filter_target: String,
    pub received_events: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct CfgMgr32State {
    next_devinst: u32,
    next_notify_handle: u64,
    nodes: BTreeMap<u32, DevNode>,
    interfaces: Vec<DeviceInterfaceEntry>,
    notifications: BTreeMap<u64, CmNotificationRegistration>,
}

impl Default for CfgMgr32State {
    fn default() -> Self {
        Self::new()
    }
}

impl CfgMgr32State {
    pub fn new() -> Self {
        let mut mgr = Self {
            next_devinst: 1,
            next_notify_handle: 1,
            nodes: BTreeMap::new(),
            interfaces: Vec::new(),
            notifications: BTreeMap::new(),
        };

        // Root node: HTREE\ROOT\0
        let root = mgr.add_devnode(
            None,
            "HTREE\\ROOT\\0",
            "Root Device",
            GUID_DEVCLASS_SYSTEM,
            "System",
            "Microsoft",
            "",
            "HTREE",
            "HTREE\\ROOT\\0",
        );

        let pci = mgr.add_devnode(
            Some(root),
            "ACPI\\PNP0A03\\0",
            "PCI Express Root Complex",
            GUID_DEVCLASS_SYSTEM,
            "System",
            "Standard system devices",
            "pci",
            "ACPI",
            "ACPI\\PNP0A03",
        );

        let gpu = mgr.add_devnode(
            Some(pci),
            "PCI\\VEN_1234&DEV_1111&SUBSYS_11001AF4&REV_02\\3&13C0B0C5&0&10",
            "vibeOS WDDM Display Adapter",
            GUID_DEVCLASS_DISPLAY,
            "Display",
            "vibeOS",
            "vibedisp",
            "PCI",
            "PCI\\VEN_1234&DEV_1111",
        );
        mgr.add_interface(
            gpu,
            GUID_DEVINTERFACE_DISPLAY_ADAPTER,
            "\\\\?\\PCI#VEN_1234&DEV_1111#3&13c0b0c5&0&10#{5b45201d-f2f2-4f3b-85bb-30ff1f953599}",
        );

        let disk = mgr.add_devnode(
            Some(pci),
            "IDE\\DISK_VIBE_VIRTUAL_DISK\\4&1A2B3C4D&0&0.0.0",
            "vibeOS Virtual NVMe Disk",
            GUID_DEVCLASS_DISKDRIVE,
            "DiskDrive",
            "(Standard disk drives)",
            "disk",
            "IDE",
            "IDE\\Disk_vibe_Virtual_Disk",
        );
        mgr.add_interface(
            disk,
            GUID_DEVINTERFACE_DISK,
            "\\\\?\\IDE#Disk_vibe_Virtual_Disk#4&1a2b3c4d&0&0.0.0#{53f56307-b6bf-11d0-94f2-00a0c91efb8b}",
        );

        let nic = mgr.add_devnode(
            Some(pci),
            "PCI\\VEN_8086&DEV_100E&SUBSYS_001E8086&REV_03\\3&13C0B0C5&0&18",
            "vibeOS VirtIO Ethernet Adapter",
            GUID_DEVCLASS_NET,
            "Net",
            "vibeOS",
            "e1000e",
            "PCI",
            "PCI\\VEN_8086&DEV_100E",
        );
        mgr.add_interface(
            nic,
            GUID_DEVINTERFACE_NET,
            "\\\\?\\PCI#VEN_8086&DEV_100E#3&13c0b0c5&0&18#{cac88484-7515-4c03-82e6-71a87abac361}",
        );

        let hid = mgr.add_devnode(
            Some(root),
            "HID\\VID_0627&PID_0001\\6&2C1D3E4F&0&0000",
            "HID-compliant mouse",
            GUID_DEVCLASS_HIDCLASS,
            "HIDClass",
            "Microsoft",
            "mouhid",
            "HID",
            "HID\\VID_0627&PID_0001",
        );
        mgr.add_interface(
            hid,
            GUID_DEVINTERFACE_HID,
            "\\\\?\\HID#VID_0627&PID_0001#6&2c1d3e4f&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}",
        );

        mgr
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_devnode(
        &mut self,
        parent: Option<u32>,
        instance_id: &str,
        desc: &str,
        class_guid: &str,
        class_name: &str,
        mfg: &str,
        service: &str,
        enumerator: &str,
        hardware_id: &str,
    ) -> u32 {
        let devinst = self.next_devinst;
        self.next_devinst += 1;

        let mut props = BTreeMap::new();
        props.insert(CM_DRP_DEVICEDESC, desc.to_string());
        props.insert(CM_DRP_HARDWAREID, hardware_id.to_string());
        props.insert(CM_DRP_SERVICE, service.to_string());
        props.insert(CM_DRP_CLASS, class_name.to_string());
        props.insert(CM_DRP_CLASSGUID, class_guid.to_ascii_lowercase());
        props.insert(CM_DRP_MFG, mfg.to_string());
        props.insert(CM_DRP_FRIENDLYNAME, desc.to_string());
        props.insert(CM_DRP_ENUMERATOR_NAME, enumerator.to_string());
        props.insert(CM_DRP_DRIVER, format!("{class_guid}\\000{devinst}"));

        let node = DevNode {
            devinst,
            instance_id: instance_id.to_string(),
            parent,
            children: Vec::new(),
            status: DN_DRIVER_LOADED | DN_STARTED | DN_NT_ENUMERATOR | DN_NT_DRIVER,
            problem_number: 0,
            present: true,
            properties: props,
            custom_properties: BTreeMap::new(),
            active_driver: Some(DriverRevision {
                inf_path: format!("C:\\Windows\\INF\\{service}.inf"),
                driver_version: "10.0.22631.1".to_string(),
                service_name: service.to_string(),
                provider: mfg.to_string(),
            }),
            driver_history: Vec::new(),
        };
        self.nodes.insert(devinst, node);
        if let Some(pid) = parent {
            if let Some(pnode) = self.nodes.get_mut(&pid) {
                pnode.children.push(devinst);
            }
        }
        self.dispatch_notification(
            CmNotifyFilterType::DeviceInstance,
            instance_id,
            format!("ARRIVAL:{instance_id}"),
        );
        devinst
    }

    pub fn add_interface(&mut self, devinst: u32, interface_guid: &str, symbolic_link: &str) {
        let norm_guid = interface_guid.to_ascii_lowercase();
        self.interfaces.push(DeviceInterfaceEntry {
            interface_class_guid: norm_guid.clone(),
            symbolic_link: symbolic_link.to_string(),
            devinst,
            enabled: true,
        });
        self.dispatch_notification(
            CmNotifyFilterType::DeviceInterface,
            &norm_guid,
            format!("INTERFACE_ARRIVAL:{symbolic_link}"),
        );
    }

    /// `CM_Locate_DevNodeW`
    pub fn cm_locate_devnode_w(&self, device_id: Option<&str>) -> Result<u32, u32> {
        let target = device_id.unwrap_or("HTREE\\ROOT\\0");
        self.nodes
            .values()
            .find(|n| n.instance_id.eq_ignore_ascii_case(target))
            .map(|n| n.devinst)
            .ok_or(CR_NO_SUCH_DEVNODE)
    }

    /// `CM_Get_DevNode_Status`
    pub fn cm_get_devnode_status(&self, devinst: u32) -> Result<(u32, u32), u32> {
        let node = self.nodes.get(&devinst).ok_or(CR_NO_SUCH_DEVNODE)?;
        Ok((node.status, node.problem_number))
    }

    /// `CM_Get_DevNode_Registry_PropertyW`
    pub fn cm_get_devnode_registry_property_w(
        &self,
        devinst: u32,
        property: u32,
    ) -> Result<String, u32> {
        let node = self.nodes.get(&devinst).ok_or(CR_NO_SUCH_DEVNODE)?;
        node.properties
            .get(&property)
            .cloned()
            .ok_or(CR_NO_SUCH_VALUE)
    }

    /// `CM_Get_Child`
    pub fn cm_get_child(&self, devinst: u32) -> Result<u32, u32> {
        let node = self.nodes.get(&devinst).ok_or(CR_NO_SUCH_DEVNODE)?;
        node.children.first().copied().ok_or(CR_NO_SUCH_DEVNODE)
    }

    /// `CM_Get_Sibling`
    pub fn cm_get_sibling(&self, devinst: u32) -> Result<u32, u32> {
        let node = self.nodes.get(&devinst).ok_or(CR_NO_SUCH_DEVNODE)?;
        let parent_id = node.parent.ok_or(CR_NO_SUCH_DEVNODE)?;
        let parent = self.nodes.get(&parent_id).ok_or(CR_NO_SUCH_DEVNODE)?;
        let idx = parent
            .children
            .iter()
            .position(|&c| c == devinst)
            .ok_or(CR_NO_SUCH_DEVNODE)?;
        parent
            .children
            .get(idx + 1)
            .copied()
            .ok_or(CR_NO_SUCH_DEVNODE)
    }

    /// `CM_Get_Parent`
    pub fn cm_get_parent(&self, devinst: u32) -> Result<u32, u32> {
        let node = self.nodes.get(&devinst).ok_or(CR_NO_SUCH_DEVNODE)?;
        node.parent.ok_or(CR_NO_SUCH_DEVNODE)
    }

    /// `CM_Get_Device_IDW`
    pub fn cm_get_device_id_w(&self, devinst: u32) -> Result<String, u32> {
        let node = self.nodes.get(&devinst).ok_or(CR_NO_SUCH_DEVNODE)?;
        Ok(node.instance_id.clone())
    }

    /// `CM_Get_Device_Interface_ListW`
    pub fn cm_get_device_interface_list_w(
        &self,
        interface_class_guid: &str,
        device_id_filter: Option<&str>,
        present_only: bool,
    ) -> Result<Vec<String>, u32> {
        let norm_guid = interface_class_guid.to_ascii_lowercase();
        let mut out = Vec::new();
        for entry in &self.interfaces {
            if entry.interface_class_guid != norm_guid {
                continue;
            }
            if present_only && !entry.enabled {
                continue;
            }
            if let Some(filter_id) = device_id_filter {
                let Some(node) = self.nodes.get(&entry.devinst) else {
                    continue;
                };
                if !node.instance_id.eq_ignore_ascii_case(filter_id) {
                    continue;
                }
            }
            out.push(entry.symbolic_link.clone());
        }
        Ok(out)
    }

    /// `CM_Register_Notification`
    pub fn cm_register_notification(
        &mut self,
        filter_type: CmNotifyFilterType,
        filter_target: &str,
    ) -> Result<u64, u32> {
        let handle = self.next_notify_handle;
        self.next_notify_handle += 1;
        self.notifications.insert(
            handle,
            CmNotificationRegistration {
                handle,
                filter_type,
                filter_target: filter_target.to_ascii_lowercase(),
                received_events: Vec::new(),
            },
        );
        Ok(handle)
    }

    /// `CM_Unregister_Notification`
    pub fn cm_unregister_notification(&mut self, handle: u64) -> u32 {
        if self.notifications.remove(&handle).is_some() {
            CR_SUCCESS
        } else {
            CR_INVALID_DATA
        }
    }

    pub fn notification_events(&self, handle: u64) -> Option<&[String]> {
        self.notifications
            .get(&handle)
            .map(|n| n.received_events.as_slice())
    }

    fn dispatch_notification(
        &mut self,
        event_kind: CmNotifyFilterType,
        target: &str,
        event: String,
    ) {
        let target_lc = target.to_ascii_lowercase();
        for reg in self.notifications.values_mut() {
            let matches_type =
                reg.filter_type == CmNotifyFilterType::All || reg.filter_type == event_kind;
            let matches_target = reg.filter_target.is_empty() || reg.filter_target == target_lc;
            if matches_type && matches_target {
                reg.received_events.push(event.clone());
            }
        }
    }

    pub fn get_node(&self, devinst: u32) -> Option<&DevNode> {
        self.nodes.get(&devinst)
    }

    pub fn get_node_mut(&mut self, devinst: u32) -> Option<&mut DevNode> {
        self.nodes.get_mut(&devinst)
    }

    pub fn all_nodes(&self) -> impl Iterator<Item = &DevNode> {
        self.nodes.values()
    }

    pub fn all_interfaces(&self) -> &[DeviceInterfaceEntry] {
        &self.interfaces
    }
}

// ===========================================================================
// 3. devobj.dll: Device Object Information Lists
// ===========================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DevObjInfoData {
    pub devinst: u32,
    pub class_guid: String,
}

#[derive(Debug, Clone)]
struct DevObjList {
    devices: Vec<DevObjInfoData>,
}

#[derive(Debug, Clone, Default)]
pub struct DevObjState {
    next_handle: u64,
    lists: BTreeMap<u64, DevObjList>,
}

impl DevObjState {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            lists: BTreeMap::new(),
        }
    }

    /// `DevObjCreateDeviceInfoList`
    pub fn dev_obj_create_device_info_list(
        &mut self,
        cfg: &CfgMgr32State,
        class_guid: Option<&str>,
    ) -> u64 {
        let filter = class_guid.map(|g| g.to_ascii_lowercase());
        let mut devices = Vec::new();
        for node in cfg.all_nodes() {
            let node_class = node
                .properties
                .get(&CM_DRP_CLASSGUID)
                .cloned()
                .unwrap_or_default();
            if let Some(ref f) = filter {
                if &node_class != f {
                    continue;
                }
            }
            devices.push(DevObjInfoData {
                devinst: node.devinst,
                class_guid: node_class,
            });
        }
        let handle = self.next_handle;
        self.next_handle += 1;
        self.lists.insert(handle, DevObjList { devices });
        handle
    }

    /// `DevObjEnumDeviceInfo`
    pub fn dev_obj_enum_device_info(
        &self,
        list_handle: u64,
        member_index: usize,
    ) -> Result<DevObjInfoData, u32> {
        let list = self.lists.get(&list_handle).ok_or(ERROR_INVALID_HANDLE)?;
        list.devices
            .get(member_index)
            .cloned()
            .ok_or(ERROR_NO_MORE_ITEMS)
    }

    /// `DevObjGetDeviceProperty`
    pub fn dev_obj_get_device_property(
        &self,
        cfg: &CfgMgr32State,
        list_handle: u64,
        devinst: u32,
        property_key: &str,
    ) -> Result<String, u32> {
        if !self.lists.contains_key(&list_handle) {
            return Err(ERROR_INVALID_HANDLE);
        }
        let node = cfg.get_node(devinst).ok_or(ERROR_NO_SUCH_DEVINST)?;
        if let Some(custom) = node.custom_properties.get(&property_key.to_ascii_lowercase()) {
            return Ok(custom.clone());
        }
        match property_key.to_ascii_uppercase().as_str() {
            "DEVPKEY_DEVICE_DEVICEDESC" => node
                .properties
                .get(&CM_DRP_DEVICEDESC)
                .cloned()
                .ok_or(ERROR_FILE_NOT_FOUND),
            "DEVPKEY_DEVICE_HARDWAREIDS" => node
                .properties
                .get(&CM_DRP_HARDWAREID)
                .cloned()
                .ok_or(ERROR_FILE_NOT_FOUND),
            "DEVPKEY_DEVICE_SERVICE" => node
                .properties
                .get(&CM_DRP_SERVICE)
                .cloned()
                .ok_or(ERROR_FILE_NOT_FOUND),
            "DEVPKEY_DEVICE_CLASS" => node
                .properties
                .get(&CM_DRP_CLASS)
                .cloned()
                .ok_or(ERROR_FILE_NOT_FOUND),
            "DEVPKEY_DEVICE_MANUFACTURER" => node
                .properties
                .get(&CM_DRP_MFG)
                .cloned()
                .ok_or(ERROR_FILE_NOT_FOUND),
            "DEVPKEY_DEVICE_INSTANCEID" => Ok(node.instance_id.clone()),
            _ => Err(ERROR_FILE_NOT_FOUND),
        }
    }

    /// `DevObjSetDeviceProperty`
    pub fn dev_obj_set_device_property(
        &self,
        cfg: &mut CfgMgr32State,
        list_handle: u64,
        devinst: u32,
        property_key: &str,
        value: &str,
    ) -> u32 {
        if !self.lists.contains_key(&list_handle) {
            return ERROR_INVALID_HANDLE;
        }
        let Some(node) = cfg.get_node_mut(devinst) else {
            return ERROR_NO_SUCH_DEVINST;
        };
        node.custom_properties
            .insert(property_key.to_ascii_lowercase(), value.to_string());
        ERROR_SUCCESS
    }

    /// `DevObjDestroyDeviceInfoList`
    pub fn dev_obj_destroy_device_info_list(&mut self, list_handle: u64) -> bool {
        self.lists.remove(&list_handle).is_some()
    }
}

// ===========================================================================
// 4. setupapi.dll: SetupDi* device enumeration & INF file parser
// ===========================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpDevInfoData {
    pub class_guid: String,
    pub devinst: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpDeviceInterfaceData {
    pub interface_class_guid: String,
    pub flags: u32,
    pub devinst: u32,
    pub device_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpDeviceInterfaceDetailData {
    pub device_path: String,
    pub devinfo: SpDevInfoData,
}

#[derive(Debug, Clone)]
struct SetupDevInfoSet {
    devices: Vec<SpDevInfoData>,
    interfaces: Vec<SpDeviceInterfaceData>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InfLine {
    pub key: Option<String>,
    pub fields: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InfContext {
    pub inf_handle: u64,
    pub section: String,
    pub line_index: usize,
}

#[derive(Debug, Clone)]
struct ParsedInf {
    sections: BTreeMap<String, Vec<InfLine>>,
}

#[derive(Debug, Clone, Default)]
pub struct SetupApiState {
    next_hdevinfo: u64,
    next_hinf: u64,
    sets: BTreeMap<u64, SetupDevInfoSet>,
    infs: BTreeMap<u64, ParsedInf>,
}

impl SetupApiState {
    pub fn new() -> Self {
        Self {
            next_hdevinfo: 1,
            next_hinf: 1,
            sets: BTreeMap::new(),
            infs: BTreeMap::new(),
        }
    }

    /// `SetupDiGetClassDevsW`
    pub fn setup_di_get_class_devs_w(
        &mut self,
        cfg: &CfgMgr32State,
        class_guid: Option<&str>,
        enumerator: Option<&str>,
        flags: u32,
    ) -> u64 {
        let present_only = (flags & DIGCF_PRESENT) != 0;
        let all_classes = (flags & DIGCF_ALLCLASSES) != 0;
        let by_interface = (flags & DIGCF_DEVICEINTERFACE) != 0;
        let guid_filter = class_guid.map(|g| g.to_ascii_lowercase());

        let mut devices = Vec::new();
        let mut interfaces = Vec::new();

        if by_interface {
            for entry in cfg.all_interfaces() {
                if present_only && !entry.enabled {
                    continue;
                }
                if !all_classes {
                    if let Some(ref g) = guid_filter {
                        if &entry.interface_class_guid != g {
                            continue;
                        }
                    }
                }
                if let Some(node) = cfg.get_node(entry.devinst) {
                    let node_class = node
                        .properties
                        .get(&CM_DRP_CLASSGUID)
                        .cloned()
                        .unwrap_or_default();
                    if !devices.iter().any(|d: &SpDevInfoData| d.devinst == node.devinst) {
                        devices.push(SpDevInfoData {
                            class_guid: node_class,
                            devinst: node.devinst,
                        });
                    }
                    interfaces.push(SpDeviceInterfaceData {
                        interface_class_guid: entry.interface_class_guid.clone(),
                        flags: if entry.enabled { 1 } else { 0 },
                        devinst: entry.devinst,
                        device_path: entry.symbolic_link.clone(),
                    });
                }
            }
        } else {
            for node in cfg.all_nodes() {
                if present_only && !node.present {
                    continue;
                }
                if let Some(enum_filter) = enumerator {
                    let node_enum = node
                        .properties
                        .get(&CM_DRP_ENUMERATOR_NAME)
                        .map(|s| s.as_str())
                        .unwrap_or("");
                    if !node_enum.eq_ignore_ascii_case(enum_filter) {
                        continue;
                    }
                }
                let node_class = node
                    .properties
                    .get(&CM_DRP_CLASSGUID)
                    .cloned()
                    .unwrap_or_default();
                if !all_classes {
                    if let Some(ref g) = guid_filter {
                        if &node_class != g {
                            continue;
                        }
                    }
                }
                devices.push(SpDevInfoData {
                    class_guid: node_class,
                    devinst: node.devinst,
                });
            }
        }

        let handle = self.next_hdevinfo;
        self.next_hdevinfo += 1;
        self.sets.insert(handle, SetupDevInfoSet { devices, interfaces });
        handle
    }

    /// `SetupDiEnumDeviceInfo`
    pub fn setup_di_enum_device_info(
        &self,
        hdevinfo: u64,
        member_index: usize,
    ) -> Result<SpDevInfoData, u32> {
        let set = self.sets.get(&hdevinfo).ok_or(ERROR_INVALID_HANDLE)?;
        set.devices
            .get(member_index)
            .cloned()
            .ok_or(ERROR_NO_MORE_ITEMS)
    }

    /// `SetupDiEnumDeviceInterfaces`
    pub fn setup_di_enum_device_interfaces(
        &self,
        hdevinfo: u64,
        interface_class_guid: &str,
        member_index: usize,
    ) -> Result<SpDeviceInterfaceData, u32> {
        let set = self.sets.get(&hdevinfo).ok_or(ERROR_INVALID_HANDLE)?;
        let norm = interface_class_guid.to_ascii_lowercase();
        let filtered: Vec<&SpDeviceInterfaceData> = set
            .interfaces
            .iter()
            .filter(|i| i.interface_class_guid == norm)
            .collect();
        filtered
            .get(member_index)
            .copied()
            .cloned()
            .ok_or(ERROR_NO_MORE_ITEMS)
    }

    /// `SetupDiGetDeviceInterfaceDetailW`
    pub fn setup_di_get_device_interface_detail_w(
        &self,
        cfg: &CfgMgr32State,
        hdevinfo: u64,
        iface: &SpDeviceInterfaceData,
    ) -> Result<SpDeviceInterfaceDetailData, u32> {
        if !self.sets.contains_key(&hdevinfo) {
            return Err(ERROR_INVALID_HANDLE);
        }
        let node = cfg.get_node(iface.devinst).ok_or(ERROR_NO_SUCH_DEVINST)?;
        let class_guid = node
            .properties
            .get(&CM_DRP_CLASSGUID)
            .cloned()
            .unwrap_or_default();
        Ok(SpDeviceInterfaceDetailData {
            device_path: iface.device_path.clone(),
            devinfo: SpDevInfoData {
                class_guid,
                devinst: iface.devinst,
            },
        })
    }

    /// `SetupDiGetDeviceRegistryPropertyW`
    pub fn setup_di_get_device_registry_property_w(
        &self,
        cfg: &CfgMgr32State,
        hdevinfo: u64,
        devinfo: &SpDevInfoData,
        spdrp_property: u32,
    ) -> Result<String, u32> {
        if !self.sets.contains_key(&hdevinfo) {
            return Err(ERROR_INVALID_HANDLE);
        }
        // SPDRP_* maps to CM_DRP_* by adding 1.
        cfg.cm_get_devnode_registry_property_w(devinfo.devinst, spdrp_property + 1)
    }

    /// `SetupDiDestroyDeviceInfoList`
    pub fn setup_di_destroy_device_info_list(&mut self, hdevinfo: u64) -> bool {
        self.sets.remove(&hdevinfo).is_some()
    }

    /// `SetupOpenInfFileW` (parses INF text with `[Sections]`, `key = v1, v2`, and `%Strings%`)
    pub fn setup_open_inf_file_w(&mut self, inf_content: &str) -> Result<u64, u32> {
        let mut sections: BTreeMap<String, Vec<InfLine>> = BTreeMap::new();
        let mut strings: BTreeMap<String, String> = BTreeMap::new();
        let mut current_section = String::new();

        for raw_line in inf_content.lines() {
            let line = strip_inf_comment(raw_line).trim();
            if line.is_empty() {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                current_section = line[1..line.len() - 1].trim().to_ascii_lowercase();
                sections.entry(current_section.clone()).or_default();
                continue;
            }
            if current_section.is_empty() {
                continue;
            }
            let (key, rhs) = if let Some(eq) = find_unquoted_char(line, '=') {
                (Some(line[..eq].trim().to_string()), line[eq + 1..].trim())
            } else {
                (None, line)
            };
            let fields = split_inf_fields(rhs);
            if current_section == "strings" {
                if let (Some(k), Some(v)) = (&key, fields.first()) {
                    strings.insert(k.to_ascii_lowercase(), v.clone());
                }
            }
            sections
                .entry(current_section.clone())
                .or_default()
                .push(InfLine { key, fields });
        }

        // Expand %StringKey% tokens across all non-Strings sections.
        for (sec_name, lines) in &mut sections {
            if sec_name == "strings" {
                continue;
            }
            for line in lines.iter_mut() {
                for field in &mut line.fields {
                    *field = expand_inf_strings(field, &strings);
                }
            }
        }

        let handle = self.next_hinf;
        self.next_hinf += 1;
        self.infs.insert(handle, ParsedInf { sections });
        Ok(handle)
    }

    /// `SetupFindFirstLineW`
    pub fn setup_find_first_line_w(
        &self,
        hinf: u64,
        section: &str,
        key: Option<&str>,
    ) -> Result<InfContext, u32> {
        let inf = self.infs.get(&hinf).ok_or(ERROR_INVALID_HANDLE)?;
        let sec_lc = section.to_ascii_lowercase();
        let lines = inf.sections.get(&sec_lc).ok_or(ERROR_FILE_NOT_FOUND)?;
        for (idx, line) in lines.iter().enumerate() {
            match key {
                None => {
                    return Ok(InfContext {
                        inf_handle: hinf,
                        section: sec_lc,
                        line_index: idx,
                    });
                }
                Some(k) => {
                    if line
                        .key
                        .as_deref()
                        .map(|lk| lk.eq_ignore_ascii_case(k))
                        .unwrap_or(false)
                    {
                        return Ok(InfContext {
                            inf_handle: hinf,
                            section: sec_lc,
                            line_index: idx,
                        });
                    }
                }
            }
        }
        Err(ERROR_FILE_NOT_FOUND)
    }

    /// `SetupFindNextLine`
    pub fn setup_find_next_line(&self, ctx: &InfContext) -> Result<InfContext, u32> {
        let inf = self.infs.get(&ctx.inf_handle).ok_or(ERROR_INVALID_HANDLE)?;
        let lines = inf.sections.get(&ctx.section).ok_or(ERROR_FILE_NOT_FOUND)?;
        let next = ctx.line_index + 1;
        if next < lines.len() {
            Ok(InfContext {
                inf_handle: ctx.inf_handle,
                section: ctx.section.clone(),
                line_index: next,
            })
        } else {
            Err(ERROR_NO_MORE_ITEMS)
        }
    }

    /// `SetupGetStringFieldW` (field_index 0 = key, 1.. = value fields)
    pub fn setup_get_string_field_w(
        &self,
        ctx: &InfContext,
        field_index: usize,
    ) -> Result<String, u32> {
        let inf = self.infs.get(&ctx.inf_handle).ok_or(ERROR_INVALID_HANDLE)?;
        let lines = inf.sections.get(&ctx.section).ok_or(ERROR_FILE_NOT_FOUND)?;
        let line = lines.get(ctx.line_index).ok_or(ERROR_INVALID_PARAMETER)?;
        if field_index == 0 {
            return line
                .key
                .clone()
                .or_else(|| line.fields.first().cloned())
                .ok_or(ERROR_INVALID_PARAMETER);
        }
        line.fields
            .get(field_index - 1)
            .cloned()
            .ok_or(ERROR_INVALID_PARAMETER)
    }

    /// `SetupCloseInfFile`
    pub fn setup_close_inf_file(&mut self, hinf: u64) -> bool {
        self.infs.remove(&hinf).is_some()
    }
}

fn strip_inf_comment(line: &str) -> &str {
    let mut in_quotes = false;
    for (idx, ch) in line.char_indices() {
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if ch == ';' && !in_quotes {
            return &line[..idx];
        }
    }
    line
}

fn find_unquoted_char(s: &str, target: char) -> Option<usize> {
    let mut in_quotes = false;
    for (idx, ch) in s.char_indices() {
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if ch == target && !in_quotes {
            return Some(idx);
        }
    }
    None
}

fn split_inf_fields(rhs: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    for ch in rhs.chars() {
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if ch == ',' && !in_quotes {
            fields.push(current.trim().to_string());
            current.clear();
        } else {
            current.push(ch);
        }
    }
    if !current.trim().is_empty() || !fields.is_empty() {
        fields.push(current.trim().to_string());
    }
    fields
}

fn expand_inf_strings(input: &str, strings: &BTreeMap<String, String>) -> String {
    let mut out = String::new();
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '%' {
            if let Some(end) = chars[i + 1..].iter().position(|&c| c == '%') {
                let key: String = chars[i + 1..i + 1 + end].iter().collect();
                if let Some(val) = strings.get(&key.to_ascii_lowercase()) {
                    out.push_str(val);
                    i += end + 2;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

// ===========================================================================
// 5. newdev.dll: Silent zero-popup hardware driver installation & rollback
// ===========================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriverInstallOutcome {
    pub installed: bool,
    pub reboot_required: bool,
    pub silent: bool,
    pub wizard_popups_shown: u32,
    pub affected_devinsts: Vec<u32>,
}

#[derive(Debug, Clone, Default)]
pub struct NewDevState {
    pub total_installs: u32,
    pub total_rollbacks: u32,
    /// Invariant: always 0 (never spawns Found New Hardware wizard).
    pub wizard_popups_shown: u32,
    pub installed_infs: Vec<String>,
}

impl NewDevState {
    pub fn new() -> Self {
        Self::default()
    }

    /// `DiInstallDriverW`: silently stages and installs an INF driver package.
    pub fn di_install_driver_w(
        &mut self,
        cfg: &mut CfgMgr32State,
        log: &mut DevRtlLog,
        inf_path: &str,
        driver_version: &str,
        service_name: &str,
        provider: &str,
        flags: u32,
    ) -> Result<DriverInstallOutcome, u32> {
        if inf_path.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        self.total_installs += 1;
        self.installed_infs.push(inf_path.to_string());

        let mut affected = Vec::new();
        let matching: Vec<u32> = cfg
            .all_nodes()
            .filter(|n| {
                n.properties
                    .get(&CM_DRP_SERVICE)
                    .map(|s| s.eq_ignore_ascii_case(service_name))
                    .unwrap_or(false)
            })
            .map(|n| n.devinst)
            .collect();

        for devinst in matching {
            if let Some(node) = cfg.get_node_mut(devinst) {
                if let Some(prev) = node.active_driver.take() {
                    node.driver_history.push(prev);
                }
                node.active_driver = Some(DriverRevision {
                    inf_path: inf_path.to_string(),
                    driver_version: driver_version.to_string(),
                    service_name: service_name.to_string(),
                    provider: provider.to_string(),
                });
                node.status |= DN_DRIVER_LOADED | DN_STARTED;
                node.problem_number = 0;
                affected.push(devinst);
            }
        }

        log.dev_rtl_write_text_log(
            0,
            TextLogLevel::Info,
            "newdev",
            &format!(
                "DiInstallDriverW silent install inf={inf_path} ver={driver_version} flags=0x{flags:x} affected={}",
                affected.len()
            ),
        );

        Ok(DriverInstallOutcome {
            installed: true,
            reboot_required: false,
            silent: true,
            wizard_popups_shown: 0,
            affected_devinsts: affected,
        })
    }

    /// `DiInstallDevice`: silently installs a driver onto a specific devnode.
    pub fn di_install_device(
        &mut self,
        cfg: &mut CfgMgr32State,
        log: &mut DevRtlLog,
        devinst: u32,
        driver: DriverRevision,
    ) -> Result<DriverInstallOutcome, u32> {
        let node = cfg.get_node_mut(devinst).ok_or(ERROR_NO_SUCH_DEVINST)?;
        if let Some(prev) = node.active_driver.take() {
            node.driver_history.push(prev);
        }
        node.properties
            .insert(CM_DRP_SERVICE, driver.service_name.clone());
        node.properties
            .insert(CM_DRP_MFG, driver.provider.clone());
        node.active_driver = Some(driver.clone());
        node.status |= DN_DRIVER_LOADED | DN_STARTED;
        node.status &= !DN_HAS_PROBLEM;
        node.problem_number = 0;
        self.total_installs += 1;

        log.dev_rtl_write_text_log(
            0,
            TextLogLevel::Info,
            "newdev",
            &format!(
                "DiInstallDevice silent devinst={devinst} inf={} ver={}",
                driver.inf_path, driver.driver_version
            ),
        );

        Ok(DriverInstallOutcome {
            installed: true,
            reboot_required: false,
            silent: true,
            wizard_popups_shown: 0,
            affected_devinsts: vec![devinst],
        })
    }

    /// `UpdateDriverForPlugAndPlayDevicesW`: silently updates all devices matching `hardware_id`.
    pub fn update_driver_for_plug_and_play_devices_w(
        &mut self,
        cfg: &mut CfgMgr32State,
        log: &mut DevRtlLog,
        hardware_id: &str,
        full_inf_path: &str,
        driver_version: &str,
        install_flags: u32,
    ) -> Result<DriverInstallOutcome, u32> {
        let matching: Vec<u32> = cfg
            .all_nodes()
            .filter(|n| {
                n.properties
                    .get(&CM_DRP_HARDWAREID)
                    .map(|h| h.eq_ignore_ascii_case(hardware_id))
                    .unwrap_or(false)
            })
            .map(|n| n.devinst)
            .collect();

        if matching.is_empty() {
            return Err(ERROR_NO_SUCH_DEVINST);
        }

        let mut affected = Vec::new();
        for devinst in matching {
            if let Some(node) = cfg.get_node_mut(devinst) {
                let svc = node
                    .properties
                    .get(&CM_DRP_SERVICE)
                    .cloned()
                    .unwrap_or_default();
                let mfg = node
                    .properties
                    .get(&CM_DRP_MFG)
                    .cloned()
                    .unwrap_or_default();
                if let Some(prev) = node.active_driver.take() {
                    node.driver_history.push(prev);
                }
                node.active_driver = Some(DriverRevision {
                    inf_path: full_inf_path.to_string(),
                    driver_version: driver_version.to_string(),
                    service_name: svc,
                    provider: mfg,
                });
                node.status |= DN_DRIVER_LOADED | DN_STARTED;
                affected.push(devinst);
            }
        }
        self.total_installs += 1;

        log.dev_rtl_write_text_log(
            0,
            TextLogLevel::Info,
            "newdev",
            &format!(
                "UpdateDriverForPlugAndPlayDevicesW silent hwid={hardware_id} inf={full_inf_path} flags=0x{install_flags:x}"
            ),
        );

        Ok(DriverInstallOutcome {
            installed: true,
            reboot_required: false,
            silent: true,
            wizard_popups_shown: 0,
            affected_devinsts: affected,
        })
    }

    /// `DiRollbackDriver`: silently restores the previous driver revision for a devnode.
    pub fn di_rollback_driver(
        &mut self,
        cfg: &mut CfgMgr32State,
        log: &mut DevRtlLog,
        devinst: u32,
        flags: u32,
    ) -> Result<DriverInstallOutcome, u32> {
        let node = cfg.get_node_mut(devinst).ok_or(ERROR_NO_SUCH_DEVINST)?;
        let prev = node.driver_history.pop().ok_or(ERROR_NO_BACKUP)?;
        node.properties
            .insert(CM_DRP_SERVICE, prev.service_name.clone());
        node.active_driver = Some(prev.clone());
        self.total_rollbacks += 1;

        log.dev_rtl_write_text_log(
            0,
            TextLogLevel::Info,
            "newdev",
            &format!(
                "DiRollbackDriver silent devinst={devinst} restored_ver={} flags=0x{flags:x}",
                prev.driver_version
            ),
        );

        Ok(DriverInstallOutcome {
            installed: true,
            reboot_required: false,
            silent: true,
            wizard_popups_shown: 0,
            affected_devinsts: vec![devinst],
        })
    }
}
