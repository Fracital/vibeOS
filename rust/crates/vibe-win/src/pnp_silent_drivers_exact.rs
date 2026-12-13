#![forbid(unsafe_code)]

//! Wave 261: 1:1 Silent PnP and Driver Installation Stack eliminating
//! "Found New Hardware Wizard" and Windows OS nag popups.
//!
//! Verified directly against `/home/dev/src/NT5.1/Source/XPSP1/NT/`:
//! - `public/ddk/inc/cfg.h` (`DN_*`, `CM_PROB_*`, `CM_GLOBAL_STATE_*`)
//! - `public/sdk/inc/cfgmgr32.h` (`CM_DEVCAP_*`, `CR_*`)
//! - `public/sdk/inc/regstr.h` (`CONFIGFLAG_*`)
//! - `public/sdk/inc/setupapi.h` (`DIF_*`, `DI_*`, `SPDRP_*`)
//! - `public/sdk/inc/newdev.h` (`INSTALLFLAG_*`)
//! - `base/pnp/newdev/init.c`, `newdev.c`, `finish.c` (`InstallNewDevice`, `ClientSideInstallW`)
//! - `base/pnp/umpnpmgr/revent.c`, `rdevnode.c` (`PNP_ReportLogOn`, `PNP_Reenumerate_DevNode`)
//! - `base/pnp/setupapi/devinst.c`, `devinstd.c` (`SetupDiCallClassInstaller`, `SetupDiInstallDevice`)
//! - `base/pnp/hotplug/miscutil.cpp` (`IsHotPlugDevice`)
//!
//! Pure `core` + `alloc` implementation with zero `std::` imports and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Part 1: NT 5.1 PnP, ConfigMgr, SetupAPI, and NewDev Exact Constants
// ============================================================================

/// Device Node status flags (`DN_*`) from NT 5.1 `public/ddk/inc/cfg.h`.
pub const DN_ROOT_ENUMERATED: u32 = 0x0000_0001;
pub const DN_DRIVER_LOADED: u32 = 0x0000_0002;
pub const DN_ENUM_LOADED: u32 = 0x0000_0004;
pub const DN_STARTED: u32 = 0x0000_0008;
pub const DN_MANUAL: u32 = 0x0000_0010;
pub const DN_NEED_TO_ENUM: u32 = 0x0000_0020;
pub const DN_NOT_FIRST_TIME: u32 = 0x0000_0040;
pub const DN_HARDWARE_ENUM: u32 = 0x0000_0080;
pub const DN_LIAR: u32 = 0x0000_0100;
pub const DN_NEED_RESTART: u32 = DN_LIAR;
pub const DN_HAS_MARK: u32 = 0x0000_0200;
pub const DN_HAS_PROBLEM: u32 = 0x0000_0400;
pub const DN_FILTERED: u32 = 0x0000_0800;
pub const DN_MOVED: u32 = 0x0000_1000;
pub const DN_LEGACY_DRIVER: u32 = DN_MOVED;
pub const DN_DISABLEABLE: u32 = 0x0000_2000;
pub const DN_REMOVABLE: u32 = 0x0000_4000;
pub const DN_PRIVATE_PROBLEM: u32 = 0x0000_8000;
pub const DN_MF_PARENT: u32 = 0x0001_0000;
pub const DN_MF_CHILD: u32 = 0x0002_0000;
pub const DN_WILL_BE_REMOVED: u32 = 0x0004_0000;
pub const DN_NT_ENUMERATOR: u32 = 0x0080_0000;
pub const DN_NT_DRIVER: u32 = 0x0100_0000;
pub const DN_SILENT_INSTALL: u32 = 0x2000_0000;
pub const DN_NO_SHOW_IN_DM: u32 = 0x4000_0000;
pub const DN_BOOT_LOG_PROB: u32 = 0x8000_0000;

/// Registry `ConfigFlags` values (`CONFIGFLAG_*`) from NT 5.1 `public/sdk/inc/regstr.h`.
pub const CONFIGFLAG_NONE: u32 = 0x0000_0000;
pub const CONFIGFLAG_DISABLED: u32 = 0x0000_0001;
pub const CONFIGFLAG_REMOVED: u32 = 0x0000_0002;
pub const CONFIGFLAG_MANUAL_INSTALL: u32 = 0x0000_0004;
pub const CONFIGFLAG_IGNORE_BOOT_LC: u32 = 0x0000_0008;
pub const CONFIGFLAG_NET_BOOT: u32 = 0x0000_0010;
pub const CONFIGFLAG_REINSTALL: u32 = 0x0000_0020;
pub const CONFIGFLAG_FAILEDINSTALL: u32 = 0x0000_0040;
pub const CONFIGFLAG_CANTSTOPACHILD: u32 = 0x0000_0080;
pub const CONFIGFLAG_OKREMOVEROM: u32 = 0x0000_0100;
pub const CONFIGFLAG_NOREMOVEEXIT: u32 = 0x0000_0200;
pub const CONFIGFLAG_FINISH_INSTALL: u32 = 0x0000_0400;
pub const CONFIGFLAG_NEEDS_FORCED_CONFIG: u32 = 0x0000_0800;
pub const CONFIGFLAG_NETBOOT_CARD: u32 = 0x0000_1000;
pub const CONFIGFLAG_PARTIAL_LOG_CONF: u32 = 0x0000_2000;
pub const CONFIGFLAG_SUPPRESS_SURPRISE: u32 = 0x0000_4000;
pub const CONFIGFLAG_VERIFY_HARDWARE: u32 = 0x0000_8000;

/// Device instance problem codes (`CM_PROB_*`) from NT 5.1 `public/ddk/inc/cfg.h`.
pub const CM_PROB_NONE: u32 = 0x0000_0000;
pub const CM_PROB_NOT_CONFIGURED: u32 = 0x0000_0001;
pub const CM_PROB_DEVLOADER_FAILED: u32 = 0x0000_0002;
pub const CM_PROB_OUT_OF_MEMORY: u32 = 0x0000_0003;
pub const CM_PROB_ENTRY_IS_WRONG_TYPE: u32 = 0x0000_0004;
pub const CM_PROB_LACKED_ARBITRATOR: u32 = 0x0000_0005;
pub const CM_PROB_BOOT_CONFIG_CONFLICT: u32 = 0x0000_0006;
pub const CM_PROB_FAILED_FILTER: u32 = 0x0000_0007;
pub const CM_PROB_DEVLOADER_NOT_FOUND: u32 = 0x0000_0008;
pub const CM_PROB_INVALID_DATA: u32 = 0x0000_0009;
pub const CM_PROB_FAILED_START: u32 = 0x0000_000A;
pub const CM_PROB_LIAR: u32 = 0x0000_000B;
pub const CM_PROB_NORMAL_CONFLICT: u32 = 0x0000_000C;
pub const CM_PROB_NOT_VERIFIED: u32 = 0x0000_000D;
pub const CM_PROB_NEED_RESTART: u32 = 0x0000_000E;
pub const CM_PROB_REENUMERATION: u32 = 0x0000_000F;
pub const CM_PROB_PARTIAL_LOG_CONF: u32 = 0x0000_0010;
pub const CM_PROB_UNKNOWN_RESOURCE: u32 = 0x0000_0011;
pub const CM_PROB_REINSTALL: u32 = 0x0000_0012;
pub const CM_PROB_REGISTRY: u32 = 0x0000_0013;
pub const CM_PROB_VXDLDR: u32 = 0x0000_0014;
pub const CM_PROB_WILL_BE_REMOVED: u32 = 0x0000_0015;
pub const CM_PROB_DISABLED: u32 = 0x0000_0016;
pub const CM_PROB_DEVLOADER_NOT_READY: u32 = 0x0000_0017;
pub const CM_PROB_DEVICE_NOT_THERE: u32 = 0x0000_0018;
pub const CM_PROB_MOVED: u32 = 0x0000_0019;
pub const CM_PROB_TOO_EARLY: u32 = 0x0000_001A;
pub const CM_PROB_NO_VALID_LOG_CONF: u32 = 0x0000_001B;
pub const CM_PROB_FAILED_INSTALL: u32 = 0x0000_001C;
pub const CM_PROB_HARDWARE_DISABLED: u32 = 0x0000_001D;
pub const CM_PROB_CANT_SHARE_IRQ: u32 = 0x0000_001E;
pub const CM_PROB_FAILED_ADD: u32 = 0x0000_001F;
pub const CM_PROB_DISABLED_SERVICE: u32 = 0x0000_0020;
pub const CM_PROB_TRANSLATION_FAILED: u32 = 0x0000_0021;
pub const CM_PROB_NO_SOFTCONFIG: u32 = 0x0000_0022;
pub const CM_PROB_BIOS_TABLE: u32 = 0x0000_0023;
pub const CM_PROB_IRQ_TRANSLATION_FAILED: u32 = 0x0000_0024;
pub const CM_PROB_FAILED_DRIVER_ENTRY: u32 = 0x0000_0025;
pub const CM_PROB_DRIVER_FAILED_PRIOR_UNLOAD: u32 = 0x0000_0026;
pub const CM_PROB_DRIVER_FAILED_LOAD: u32 = 0x0000_0027;
pub const CM_PROB_DRIVER_SERVICE_KEY_INVALID: u32 = 0x0000_0028;
pub const CM_PROB_LEGACY_SERVICE_NO_DEVICES: u32 = 0x0000_0029;
pub const CM_PROB_DUPLICATE_DEVICE: u32 = 0x0000_002A;
pub const CM_PROB_FAILED_POST_START: u32 = 0x0000_002B;
pub const CM_PROB_HALTED: u32 = 0x0000_002C;
pub const CM_PROB_PHANTOM: u32 = 0x0000_002D;
pub const CM_PROB_SYSTEM_SHUTDOWN: u32 = 0x0000_002E;
pub const CM_PROB_HELD_FOR_EJECT: u32 = 0x0000_002F;
pub const CM_PROB_DRIVER_BLOCKED: u32 = 0x0000_0030;
pub const CM_PROB_REGISTRY_TOO_LARGE: u32 = 0x0000_0031;
pub const NUM_CM_PROB: u32 = 0x0000_0032;

/// Device capability flags (`CM_DEVCAP_*`) from NT 5.1 `public/sdk/inc/cfgmgr32.h`.
pub const CM_DEVCAP_LOCKSUPPORTED: u32 = 0x0000_0001;
pub const CM_DEVCAP_EJECTSUPPORTED: u32 = 0x0000_0002;
pub const CM_DEVCAP_REMOVABLE: u32 = 0x0000_0004;
pub const CM_DEVCAP_DOCKDEVICE: u32 = 0x0000_0008;
pub const CM_DEVCAP_UNIQUEID: u32 = 0x0000_0010;
pub const CM_DEVCAP_SILENTINSTALL: u32 = 0x0000_0020;
pub const CM_DEVCAP_RAWDEVICEOK: u32 = 0x0000_0040;
pub const CM_DEVCAP_SURPRISEREMOVALOK: u32 = 0x0000_0080;
pub const CM_DEVCAP_HARDWAREDISABLED: u32 = 0x0000_0100;
pub const CM_DEVCAP_NONDYNAMIC: u32 = 0x0000_0200;

/// SetupAPI class installer function codes (`DIF_*`) from NT 5.1 `public/sdk/inc/setupapi.h`.
pub const DIF_SELECTDEVICE: u32 = 0x0000_0001;
pub const DIF_INSTALLDEVICE: u32 = 0x0000_0002;
pub const DIF_ASSIGNRESOURCES: u32 = 0x0000_0003;
pub const DIF_PROPERTIES: u32 = 0x0000_0004;
pub const DIF_REMOVE: u32 = 0x0000_0005;
pub const DIF_FIRSTTIMESETUP: u32 = 0x0000_0006;
pub const DIF_FOUNDDEVICE: u32 = 0x0000_0007;
pub const DIF_SELECTCLASSDRIVERS: u32 = 0x0000_0008;
pub const DIF_VALIDATECLASSDRIVERS: u32 = 0x0000_0009;
pub const DIF_INSTALLCLASSDRIVERS: u32 = 0x0000_000A;
pub const DIF_CALCDISKSPACE: u32 = 0x0000_000B;
pub const DIF_DESTROYPRIVATEDATA: u32 = 0x0000_000C;
pub const DIF_VALIDATEDRIVER: u32 = 0x0000_000D;
pub const DIF_MOVEDEVICE: u32 = 0x0000_000E;
pub const DIF_DETECT: u32 = 0x0000_000F;
pub const DIF_INSTALLWIZARD: u32 = 0x0000_0010;
pub const DIF_DESTROYWIZARDDATA: u32 = 0x0000_0011;
pub const DIF_PROPERTYCHANGE: u32 = 0x0000_0012;
pub const DIF_ENABLECLASS: u32 = 0x0000_0013;
pub const DIF_DETECTVERIFY: u32 = 0x0000_0014;
pub const DIF_INSTALLDEVICEFILES: u32 = 0x0000_0015;
pub const DIF_UNREMOVE: u32 = 0x0000_0016;
pub const DIF_SELECTBESTCOMPATDRV: u32 = 0x0000_0017;
pub const DIF_ALLOW_INSTALL: u32 = 0x0000_0018;
pub const DIF_REGISTERDEVICE: u32 = 0x0000_0019;
pub const DIF_NEWDEVICEWIZARD_PRESELECT: u32 = 0x0000_001A;
pub const DIF_NEWDEVICEWIZARD_SELECT: u32 = 0x0000_001B;
pub const DIF_NEWDEVICEWIZARD_PREANALYZE: u32 = 0x0000_001C;
pub const DIF_NEWDEVICEWIZARD_POSTANALYZE: u32 = 0x0000_001D;
pub const DIF_NEWDEVICEWIZARD_FINISHINSTALL: u32 = 0x0000_001E;

/// `newdev.dll` `UpdateDriverForPlugAndPlayDevices` flags from NT 5.1 `public/sdk/inc/newdev.h`.
pub const INSTALLFLAG_FORCE: u32 = 0x0000_0001;
pub const INSTALLFLAG_READONLY: u32 = 0x0000_0002;
pub const INSTALLFLAG_NONINTERACTIVE: u32 = 0x0000_0004;
pub const INSTALLFLAG_BITS: u32 = 0x0000_0007;

/// SetupAPI device install flags from NT 5.1 `public/sdk/inc/setupapi.h`.
pub const DI_QUIETINSTALL: u32 = 0x0080_0000;
pub const DI_NOFILECOPY: u32 = 0x0100_0000;

/// Configuration Manager return codes (`CR_*`) from NT 5.1 `public/sdk/inc/cfgmgr32.h`.
pub const CR_SUCCESS: u32 = 0x0000_0000;
pub const CR_DEFAULT: u32 = 0x0000_0001;
pub const CR_OUT_OF_MEMORY: u32 = 0x0000_0002;
pub const CR_INVALID_POINTER: u32 = 0x0000_0003;
pub const CR_INVALID_FLAG: u32 = 0x0000_0004;
pub const CR_INVALID_DEVNODE: u32 = 0x0000_0005;
pub const CR_NO_SUCH_DEVNODE: u32 = 0x0000_000D;
pub const CR_FAILURE: u32 = 0x0000_0013;
pub const CR_NO_SUCH_VALUE: u32 = 0x0000_0025;
pub const CR_ACCESS_DENIED: u32 = 0x0000_0033;
pub const CR_CALL_NOT_IMPLEMENTED: u32 = 0x0000_0034;

/// SetupAPI device registry property codes (`SPDRP_*`) from NT 5.1 `public/sdk/inc/setupapi.h`.
pub const SPDRP_DEVICEDESC: u32 = 0x0000_0000;
pub const SPDRP_HARDWAREID: u32 = 0x0000_0001;
pub const SPDRP_COMPATIBLEIDS: u32 = 0x0000_0002;
pub const SPDRP_SERVICE: u32 = 0x0000_0004;
pub const SPDRP_CLASS: u32 = 0x0000_0007;
pub const SPDRP_CLASSGUID: u32 = 0x0000_0008;
pub const SPDRP_DRIVER: u32 = 0x0000_0009;
pub const SPDRP_CONFIGFLAGS: u32 = 0x0000_000A;
pub const SPDRP_MFG: u32 = 0x0000_000B;
pub const SPDRP_FRIENDLYNAME: u32 = 0x0000_000C;
pub const SPDRP_LOCATION_INFORMATION: u32 = 0x0000_000D;
pub const SPDRP_CAPABILITIES: u32 = 0x0000_000F;

/// Win32 device broadcast constants.
pub const WM_DEVICECHANGE: u32 = 0x0219;
pub const DBT_DEVNODES_CHANGED: u32 = 0x0007;
pub const DBT_DEVICEARRIVAL: u32 = 0x8000;
pub const DBT_DEVICEREMOVECOMPLETE: u32 = 0x8004;

/// Standard Windows setup class GUIDs.
pub const GUID_DEVCLASS_SYSTEM: &str = "{4D36E97D-E325-11CE-BFC1-08002BE10318}";
pub const GUID_DEVCLASS_DISPLAY: &str = "{4D36E968-E325-11CE-BFC1-08002BE10318}";
pub const GUID_DEVCLASS_NET: &str = "{4D36E972-E325-11CE-BFC1-08002BE10318}";
pub const GUID_DEVCLASS_MEDIA: &str = "{4D36E96C-E325-11CE-BFC1-08002BE10318}";
pub const GUID_DEVCLASS_HDC: &str = "{4D36E96A-E325-11CE-BFC1-08002BE10318}";
pub const GUID_DEVCLASS_HIDCLASS: &str = "{745A17A0-74D3-11D0-B6FE-00A0C90F57DA}";
pub const GUID_DEVCLASS_KEYBOARD: &str = "{4D36E96B-E325-11CE-BFC1-08002BE10318}";
pub const GUID_DEVCLASS_MOUSE: &str = "{4D36E96F-E325-11CE-BFC1-08002BE10318}";
pub const GUID_DEVCLASS_PORTS: &str = "{4D36E978-E325-11CE-BFC1-08002BE10318}";
pub const GUID_DEVCLASS_FDC: &str = "{4D36E969-E325-11CE-BFC1-08002BE10318}";
pub const GUID_DEVCLASS_USB: &str = "{36FC9E60-C465-11CF-8056-444553540000}";
pub const GUID_DEVCLASS_SCSIADAPTER: &str = "{4D36E97B-E325-11CE-BFC1-08002BE10318}";
pub const GUID_DEVCLASS_LEGACYDRIVER: &str = "{8ECC055D-047F-11D1-A537-0000F8753ED1}";

// ============================================================================
// Part 2: Pre-Provisioned Virtual Hardware & Driver Catalog
// ============================================================================

/// Driver binding metadata for a PnP device node.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DriverBinding {
    pub inf_name: String,
    pub service_name: String,
    pub device_desc: String,
    pub manufacturer: String,
    pub class_name: String,
    pub class_guid: String,
    pub driver_key: String,
    pub driver_version: String,
    pub driver_date: String,
    pub silent_install: bool,
    /// True for internal virtual PCI/IDE/AHCI/NIC/display/audio/ACPI devices
    /// that must never trigger "Safely Remove Hardware" prompts.
    pub is_fixed_virtual: bool,
}

/// Static catalog template for known virtual hardware IDs.
#[derive(Clone, Copy, Debug)]
struct CatalogEntry {
    hwid_prefix: &'static str,
    instance_id: &'static str,
    compatible_id: &'static str,
    inf_name: &'static str,
    service_name: &'static str,
    device_desc: &'static str,
    manufacturer: &'static str,
    class_name: &'static str,
    class_guid: &'static str,
    driver_index: u32,
    location_info: &'static str,
    capabilities: u32,
    is_fixed_virtual: bool,
    root_enumerated: bool,
}

const PREPROVISIONED_CATALOG: &[CatalogEntry] = &[
    // Intel i440FX chipset (QEMU / Bochs / vibeBox)
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_8086&DEV_1237",
        instance_id: "PCI\\VEN_8086&DEV_1237&SUBSYS_11001AF4&REV_02\\3&13C0B0C5&0&00",
        compatible_id: "PCI\\CC_060000",
        inf_name: "machine.inf",
        service_name: "pci",
        device_desc: "Intel 82441FX Pentium(R) Pro Processor to PCI Bridge",
        manufacturer: "Intel",
        class_name: "System",
        class_guid: GUID_DEVCLASS_SYSTEM,
        driver_index: 0,
        location_info: "PCI bus 0, device 0, function 0",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // Intel PIIX3 PCI-to-ISA Bridge
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_8086&DEV_7000",
        instance_id: "PCI\\VEN_8086&DEV_7000&SUBSYS_11001AF4&REV_00\\3&13C0B0C5&0&08",
        compatible_id: "PCI\\CC_060100",
        inf_name: "machine.inf",
        service_name: "isapnp",
        device_desc: "Intel 82371SB PCI to ISA Bridge",
        manufacturer: "Intel",
        class_name: "System",
        class_guid: GUID_DEVCLASS_SYSTEM,
        driver_index: 1,
        location_info: "PCI bus 0, device 1, function 0",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // Intel PIIX3 IDE Controller
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_8086&DEV_7010",
        instance_id: "PCI\\VEN_8086&DEV_7010&SUBSYS_11001AF4&REV_00\\3&13C0B0C5&0&09",
        compatible_id: "PCI\\CC_010180",
        inf_name: "mshdc.inf",
        service_name: "pciide",
        device_desc: "Intel(R) 82371SB PCI Bus Master IDE Controller",
        manufacturer: "Intel",
        class_name: "hdc",
        class_guid: GUID_DEVCLASS_HDC,
        driver_index: 0,
        location_info: "PCI bus 0, device 1, function 1",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // Intel PIIX4 ACPI Power Management
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_8086&DEV_7113",
        instance_id: "PCI\\VEN_8086&DEV_7113&SUBSYS_11001AF4&REV_03\\3&13C0B0C5&0&0B",
        compatible_id: "PCI\\CC_068000",
        inf_name: "machine.inf",
        service_name: "acpi",
        device_desc: "Intel 82371AB/EB Power Management Controller",
        manufacturer: "Intel",
        class_name: "System",
        class_guid: GUID_DEVCLASS_SYSTEM,
        driver_index: 2,
        location_info: "PCI bus 0, device 1, function 3",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // Standard Display Adapter (Bochs / QEMU BGA / vibeBox)
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_1234&DEV_1111",
        instance_id: "PCI\\VEN_1234&DEV_1111&SUBSYS_11001AF4&REV_02\\3&13C0B0C5&0&10",
        compatible_id: "PCI\\CC_030000",
        inf_name: "display.inf",
        service_name: "vga",
        device_desc: "Standard Display Adapter",
        manufacturer: "(Standard display types)",
        class_name: "Display",
        class_guid: GUID_DEVCLASS_DISPLAY,
        driver_index: 0,
        location_info: "PCI bus 0, device 2, function 0",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // Realtek RTL8139 Fast Ethernet NIC
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_10EC&DEV_8139",
        instance_id: "PCI\\VEN_10EC&DEV_8139&SUBSYS_11001AF4&REV_20\\3&13C0B0C5&0&18",
        compatible_id: "PCI\\CC_020000",
        inf_name: "netrtsnt.inf",
        service_name: "rtl8139",
        device_desc: "Realtek RTL8139 Family PCI Fast Ethernet NIC",
        manufacturer: "Realtek Semiconductor Corp.",
        class_name: "Net",
        class_guid: GUID_DEVCLASS_NET,
        driver_index: 0,
        location_info: "PCI bus 0, device 3, function 0",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // Intel PRO/1000 MT Desktop Adapter (e1000)
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_8086&DEV_100E",
        instance_id: "PCI\\VEN_8086&DEV_100E&SUBSYS_001E8086&REV_03\\3&13C0B0C5&0&20",
        compatible_id: "PCI\\CC_020000",
        inf_name: "nete1000.inf",
        service_name: "e1000",
        device_desc: "Intel(R) PRO/1000 MT Desktop Adapter",
        manufacturer: "Intel",
        class_name: "Net",
        class_guid: GUID_DEVCLASS_NET,
        driver_index: 1,
        location_info: "PCI bus 0, device 4, function 0",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // Intel AC'97 Audio Controller
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_8086&DEV_2415",
        instance_id: "PCI\\VEN_8086&DEV_2415&SUBSYS_00008086&REV_01\\3&13C0B0C5&0&28",
        compatible_id: "PCI\\CC_040100",
        inf_name: "wdma_int.inf",
        service_name: "ac97intc",
        device_desc: "Intel(R) 82801AA AC'97 Audio Controller",
        manufacturer: "Intel",
        class_name: "MEDIA",
        class_guid: GUID_DEVCLASS_MEDIA,
        driver_index: 0,
        location_info: "PCI bus 0, device 5, function 0",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // Intel HD Audio Controller
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_8086&DEV_2668",
        instance_id: "PCI\\VEN_8086&DEV_2668&SUBSYS_11001AF4&REV_01\\3&13C0B0C5&0&30",
        compatible_id: "PCI\\CC_040300",
        inf_name: "hdaudbus.inf",
        service_name: "HDAudBus",
        device_desc: "Microsoft UAA Bus Driver for High Definition Audio",
        manufacturer: "Microsoft",
        class_name: "MEDIA",
        class_guid: GUID_DEVCLASS_MEDIA,
        driver_index: 1,
        location_info: "PCI bus 0, device 6, function 0",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // VirtIO Memory Balloon Device
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_1AF4&DEV_1002",
        instance_id: "PCI\\VEN_1AF4&DEV_1002&SUBSYS_00051AF4&REV_00\\3&13C0B0C5&0&38",
        compatible_id: "PCI\\CC_00FF00",
        inf_name: "balloon.inf",
        service_name: "Balloon",
        device_desc: "VirtIO Balloon Driver",
        manufacturer: "Red Hat, Inc.",
        class_name: "System",
        class_guid: GUID_DEVCLASS_SYSTEM,
        driver_index: 3,
        location_info: "PCI bus 0, device 7, function 0",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // VirtualBox Guest Additions Device
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_80EE&DEV_CAFE",
        instance_id: "PCI\\VEN_80EE&DEV_CAFE&SUBSYS_00000000&REV_00\\3&13C0B0C5&0&40",
        compatible_id: "PCI\\CC_088000",
        inf_name: "VBoxGuest.inf",
        service_name: "VBoxGuest",
        device_desc: "VirtualBox Device",
        manufacturer: "Oracle Corporation",
        class_name: "System",
        class_guid: GUID_DEVCLASS_SYSTEM,
        driver_index: 4,
        location_info: "PCI bus 0, device 8, function 0",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // VirtualBox Graphics Adapter
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_80EE&DEV_BEEF",
        instance_id: "PCI\\VEN_80EE&DEV_BEEF&SUBSYS_00000000&REV_00\\3&13C0B0C5&0&48",
        compatible_id: "PCI\\CC_030000",
        inf_name: "VBoxVideo.inf",
        service_name: "VBoxVideo",
        device_desc: "VirtualBox Graphics Adapter",
        manufacturer: "Oracle Corporation",
        class_name: "Display",
        class_guid: GUID_DEVCLASS_DISPLAY,
        driver_index: 1,
        location_info: "PCI bus 0, device 9, function 0",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // Hyper-V Synthetic Video Adapter
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_1414&DEV_5353",
        instance_id: "PCI\\VEN_1414&DEV_5353&SUBSYS_00000000&REV_00\\3&13C0B0C5&0&50",
        compatible_id: "PCI\\CC_030000",
        inf_name: "display.inf",
        service_name: "vga",
        device_desc: "Microsoft Hyper-V Video",
        manufacturer: "Microsoft",
        class_name: "Display",
        class_guid: GUID_DEVCLASS_DISPLAY,
        driver_index: 2,
        location_info: "PCI bus 0, device 10, function 0",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // Intel ICH9 AHCI Controller
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_8086&DEV_2922",
        instance_id: "PCI\\VEN_8086&DEV_2922&SUBSYS_11001AF4&REV_02\\3&13C0B0C5&0&58",
        compatible_id: "PCI\\CC_010601",
        inf_name: "mshdc.inf",
        service_name: "msahci",
        device_desc: "Standard AHCI 1.0 Serial ATA Controller",
        manufacturer: "Standard AHCI 1.0 Serial ATA Controller",
        class_name: "hdc",
        class_guid: GUID_DEVCLASS_HDC,
        driver_index: 1,
        location_info: "PCI bus 0, device 11, function 0",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // Intel PIIX3 UHCI USB Controller
    CatalogEntry {
        hwid_prefix: "PCI\\VEN_8086&DEV_7020",
        instance_id: "PCI\\VEN_8086&DEV_7020&SUBSYS_11001AF4&REV_01\\3&13C0B0C5&0&0A",
        compatible_id: "PCI\\CC_0C0300",
        inf_name: "usbport.inf",
        service_name: "usbuhci",
        device_desc: "Intel(R) 82371SB PCI to USB Universal Host Controller",
        manufacturer: "Intel",
        class_name: "USB",
        class_guid: GUID_DEVCLASS_USB,
        driver_index: 0,
        location_info: "PCI bus 0, device 1, function 2",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // QEMU / vibeBox USB HID Tablet
    CatalogEntry {
        hwid_prefix: "USB\\VID_0627&PID_0001",
        instance_id: "USB\\VID_0627&PID_0001\\5&1A2B3C4D&0&1",
        compatible_id: "USB\\Class_03&SubClass_00&Prot_00",
        inf_name: "input.inf",
        service_name: "HidUsb",
        device_desc: "USB Human Interface Device",
        manufacturer: "(Standard system devices)",
        class_name: "HIDClass",
        class_guid: GUID_DEVCLASS_HIDCLASS,
        driver_index: 0,
        location_info: "Port_#0001.Hub_#0001",
        // SURPRISEREMOVALOK ensures hotplug.dll never pops "Safely Remove Hardware".
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_SURPRISEREMOVALOK,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // ACPI PCI Bus
    CatalogEntry {
        hwid_prefix: "ACPI\\PNP0A03",
        instance_id: "ACPI\\PNP0A03\\0",
        compatible_id: "*PNP0A03",
        inf_name: "machine.inf",
        service_name: "pci",
        device_desc: "PCI bus",
        manufacturer: "(Standard system devices)",
        class_name: "System",
        class_guid: GUID_DEVCLASS_SYSTEM,
        driver_index: 5,
        location_info: "ACPI Fixed Bus",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // ACPI PS/2 Keyboard
    CatalogEntry {
        hwid_prefix: "ACPI\\PNP0303",
        instance_id: "ACPI\\PNP0303\\4&1A2B3C4D&0",
        compatible_id: "*PNP0303",
        inf_name: "keyboard.inf",
        service_name: "i8042prt",
        device_desc: "Standard 101/102-Key or Microsoft Natural PS/2 Keyboard",
        manufacturer: "(Standard keyboards)",
        class_name: "Keyboard",
        class_guid: GUID_DEVCLASS_KEYBOARD,
        driver_index: 0,
        location_info: "plugged into keyboard port",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // ACPI PS/2 Mouse
    CatalogEntry {
        hwid_prefix: "ACPI\\PNP0F13",
        instance_id: "ACPI\\PNP0F13\\4&1A2B3C4D&0",
        compatible_id: "*PNP0F13",
        inf_name: "msmouse.inf",
        service_name: "i8042prt",
        device_desc: "PS/2 Compatible Mouse",
        manufacturer: "Microsoft",
        class_name: "Mouse",
        class_guid: GUID_DEVCLASS_MOUSE,
        driver_index: 0,
        location_info: "plugged into PS/2 mouse port",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // ACPI Serial Port COM1
    CatalogEntry {
        hwid_prefix: "ACPI\\PNP0501",
        instance_id: "ACPI\\PNP0501\\1",
        compatible_id: "*PNP0501",
        inf_name: "msports.inf",
        service_name: "Serial",
        device_desc: "Communications Port (COM1)",
        manufacturer: "(Standard port types)",
        class_name: "Ports",
        class_guid: GUID_DEVCLASS_PORTS,
        driver_index: 0,
        location_info: "on PCI to ISA Bridge",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // ACPI Floppy Disk Controller
    CatalogEntry {
        hwid_prefix: "ACPI\\PNP0700",
        instance_id: "ACPI\\PNP0700\\4&1A2B3C4D&0",
        compatible_id: "*PNP0700",
        inf_name: "fdc.inf",
        service_name: "fdc",
        device_desc: "Standard floppy disk controller",
        manufacturer: "(Standard floppy disk controllers)",
        class_name: "fdc",
        class_guid: GUID_DEVCLASS_FDC,
        driver_index: 0,
        location_info: "on PCI to ISA Bridge",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: false,
    },
    // Root-enumerated legacy drivers (ROOT\LEGACY_*)
    CatalogEntry {
        hwid_prefix: "ROOT\\LEGACY_NULL",
        instance_id: "ROOT\\LEGACY_NULL\\0000",
        compatible_id: "ROOT\\LEGACY",
        inf_name: "legacy.inf",
        service_name: "Null",
        device_desc: "Null",
        manufacturer: "(Standard system devices)",
        class_name: "LegacyDriver",
        class_guid: GUID_DEVCLASS_LEGACYDRIVER,
        driver_index: 0,
        location_info: "Root Enumerator",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: true,
    },
    CatalogEntry {
        hwid_prefix: "ROOT\\LEGACY_BEEP",
        instance_id: "ROOT\\LEGACY_BEEP\\0000",
        compatible_id: "ROOT\\LEGACY",
        inf_name: "legacy.inf",
        service_name: "Beep",
        device_desc: "Beep",
        manufacturer: "(Standard system devices)",
        class_name: "LegacyDriver",
        class_guid: GUID_DEVCLASS_LEGACYDRIVER,
        driver_index: 1,
        location_info: "Root Enumerator",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: true,
    },
    CatalogEntry {
        hwid_prefix: "ROOT\\LEGACY_KSECDD",
        instance_id: "ROOT\\LEGACY_KSECDD\\0000",
        compatible_id: "ROOT\\LEGACY",
        inf_name: "legacy.inf",
        service_name: "ksecdd",
        device_desc: "ksecdd",
        manufacturer: "(Standard system devices)",
        class_name: "LegacyDriver",
        class_guid: GUID_DEVCLASS_LEGACYDRIVER,
        driver_index: 2,
        location_info: "Root Enumerator",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: true,
    },
    CatalogEntry {
        hwid_prefix: "ROOT\\LEGACY_NDIS",
        instance_id: "ROOT\\LEGACY_NDIS\\0000",
        compatible_id: "ROOT\\LEGACY",
        inf_name: "legacy.inf",
        service_name: "NDIS",
        device_desc: "NDIS System Driver",
        manufacturer: "Microsoft",
        class_name: "LegacyDriver",
        class_guid: GUID_DEVCLASS_LEGACYDRIVER,
        driver_index: 3,
        location_info: "Root Enumerator",
        capabilities: CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC,
        is_fixed_virtual: true,
        root_enumerated: true,
    },
];

/// PnP device node (`DEVNODE`) mirroring NT 5.1 `umpnpmgr` / `cfgmgr32` state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DevNode {
    pub devinst: u32,
    pub instance_id: String,
    pub hardware_ids: Vec<String>,
    pub compatible_ids: Vec<String>,
    pub status: u32,
    pub problem: u32,
    pub config_flags: u32,
    pub capabilities: u32,
    pub driver: DriverBinding,
    pub location_info: String,
    pub parent_devinst: Option<u32>,
    pub removed: bool,
}

impl DevNode {
    /// Returns true if the device node is started, driver-loaded, and problem-free.
    pub fn is_healthy(&self) -> bool {
        !self.removed
            && (self.status & (DN_STARTED | DN_DRIVER_LOADED)) == (DN_STARTED | DN_DRIVER_LOADED)
            && (self.status & DN_HAS_PROBLEM) == 0
            && self.problem == CM_PROB_NONE
            && (self.config_flags & (CONFIGFLAG_FAILEDINSTALL | CONFIGFLAG_REINSTALL | CONFIGFLAG_DISABLED)) == 0
    }
}

// ============================================================================
// Part 3: PnP Install Events, Results, and Registry Export Types
// ============================================================================

/// Kind of PnP event delivered to `umpnpmgr.dll`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PnpInstallEventKind {
    /// `PNP_INSTALL_DEVICE` queued by kernel PnP manager for user-mode driver install.
    InstallDevice,
    DeviceEnumerated,
    DeviceArrival,
    DeviceRemoval,
    ConfigChanged,
}

/// Event processed by `SilentPnpDriverStack::pnp_device_install_event`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PnpInstallEvent {
    pub sequence: u64,
    pub kind: PnpInstallEventKind,
    pub instance_id: String,
    pub hardware_id: String,
}

/// Result returned by silent `newdev.dll` entrypoints.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstallResult {
    pub success: bool,
    pub ui_shown: bool,
    pub reboot_required: bool,
    pub devinst: u32,
    pub driver_service: String,
    pub inf_name: String,
    pub win32_error: u32,
}

/// Result returned by `umpnpmgr.dll` `pnp_report_logon`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PnpLogonReport {
    pub session_id: u32,
    pub drained_events: usize,
    pub wizards_suppressed: usize,
    pub balloons_suppressed: usize,
    pub status: u32,
}

/// Result returned by `setupapi.dll` `setup_di_call_class_installer`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SetupDiResult {
    pub success: bool,
    pub dif_code: u32,
    pub devinst: u32,
    pub ui_shown: bool,
    pub win32_error: u32,
    pub matched_inf: Option<String>,
}

/// Windows registry value payload for `export_pnp_registry_entries`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RegistryValueKind {
    RegSz(String),
    RegMultiSz(Vec<String>),
    RegDword(u32),
}

/// Single exported registry key/value pair.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RegistryEntry {
    pub hive_path: String,
    pub value_name: String,
    pub value: RegistryValueKind,
}

// ============================================================================
// Part 4: Silent PnP & Driver Stack (`SilentPnpDriverStack`)
// ============================================================================

/// Complete silent PnP and driver installation stack replacing interactive
/// `newdev.dll`, `umpnpmgr.dll`, `setupapi.dll`, and `hotplug.dll` prompts.
#[derive(Clone, Debug)]
pub struct SilentPnpDriverStack {
    nodes: BTreeMap<u32, DevNode>,
    instance_index: BTreeMap<String, u32>,
    pending_events: Vec<PnpInstallEvent>,
    next_devinst: u32,
    logged_on_session: Option<u32>,
    pub suppressed_wizard_count: u64,
    pub suppressed_balloon_count: u64,
    pub suppressed_wm_devicechange_count: u64,
    pub suppressed_hotplug_popup_count: u64,
}

impl Default for SilentPnpDriverStack {
    fn default() -> Self {
        Self::new()
    }
}

impl SilentPnpDriverStack {
    /// Creates a new `SilentPnpDriverStack` pre-populated with all standard
    /// vibeBox / QEMU / Bochs / VirtualBox / Hyper-V devices in a started,
    /// driver-loaded, silent-install state (`ConfigFlags = 0`, `CM_PROB_NONE`).
    pub fn new() -> Self {
        let mut stack = Self {
            nodes: BTreeMap::new(),
            instance_index: BTreeMap::new(),
            pending_events: Vec::new(),
            next_devinst: 1,
            logged_on_session: None,
            suppressed_wizard_count: 0,
            suppressed_balloon_count: 0,
            suppressed_wm_devicechange_count: 0,
            suppressed_hotplug_popup_count: 0,
        };

        for entry in PREPROVISIONED_CATALOG {
            stack.insert_catalog_entry(entry);
        }

        stack
    }

    fn insert_catalog_entry(&mut self, entry: &CatalogEntry) -> u32 {
        let devinst = self.next_devinst;
        self.next_devinst += 1;

        let mut status = DN_STARTED | DN_DRIVER_LOADED | DN_NT_DRIVER | DN_SILENT_INSTALL;
        if entry.root_enumerated {
            status |= DN_ROOT_ENUMERATED | DN_LEGACY_DRIVER;
        }

        let driver_key = format!("{}\\{:04}", entry.class_guid, entry.driver_index);
        let node = DevNode {
            devinst,
            instance_id: entry.instance_id.to_string(),
            hardware_ids: vec![entry.hwid_prefix.to_string()],
            compatible_ids: vec![entry.compatible_id.to_string()],
            status,
            problem: CM_PROB_NONE,
            config_flags: CONFIGFLAG_NONE,
            capabilities: entry.capabilities | CM_DEVCAP_SILENTINSTALL,
            driver: DriverBinding {
                inf_name: entry.inf_name.to_string(),
                service_name: entry.service_name.to_string(),
                device_desc: entry.device_desc.to_string(),
                manufacturer: entry.manufacturer.to_string(),
                class_name: entry.class_name.to_string(),
                class_guid: entry.class_guid.to_string(),
                driver_key,
                driver_version: "5.1.2600.5512".to_string(),
                driver_date: "07-01-2001".to_string(),
                silent_install: true,
                is_fixed_virtual: entry.is_fixed_virtual,
            },
            location_info: entry.location_info.to_string(),
            parent_devinst: if devinst == 1 { None } else { Some(1) },
            removed: false,
        };

        self.instance_index
            .insert(to_ascii_upper(&node.instance_id), devinst);
        self.nodes.insert(devinst, node);
        devinst
    }

    /// Returns an immutable reference to a device node by `devinst`.
    pub fn get_devnode(&self, devinst: u32) -> Option<&DevNode> {
        self.nodes.get(&devinst)
    }

    /// Returns a mutable reference to a device node by `devinst`.
    pub fn get_devnode_mut(&mut self, devinst: u32) -> Option<&mut DevNode> {
        self.nodes.get_mut(&devinst)
    }

    /// Finds a device node by exact instance ID (case-insensitive) or matching hardware ID prefix.
    pub fn find_devnode_by_hwid(&self, hwid_or_instance: &str) -> Option<&DevNode> {
        let needle = to_ascii_upper(hwid_or_instance);
        if let Some(&devinst) = self.instance_index.get(&needle) {
            return self.nodes.get(&devinst);
        }
        self.nodes.values().find(|node| {
            !node.removed
                && (to_ascii_upper(&node.instance_id).starts_with(&needle)
                    || node
                        .hardware_ids
                        .iter()
                        .any(|id| hwid_matches(&to_ascii_upper(id), &needle)))
        })
    }

    /// Returns the total count of registered device nodes.
    pub fn devnode_count(&self) -> usize {
        self.nodes.len()
    }

    /// Iterates over all registered device nodes.
    pub fn devnodes(&self) -> impl Iterator<Item = &DevNode> {
        self.nodes.values()
    }

    /// Resolves the best matching in-box or generic silent driver binding for any hardware ID.
    pub fn match_silent_driver(&self, hardware_id: &str, preferred_inf: Option<&str>) -> DriverBinding {
        let upper = to_ascii_upper(hardware_id);

        for entry in PREPROVISIONED_CATALOG {
            let prefix = to_ascii_upper(entry.hwid_prefix);
            if hwid_matches(&upper, &prefix) {
                return DriverBinding {
                    inf_name: preferred_inf.unwrap_or(entry.inf_name).to_string(),
                    service_name: entry.service_name.to_string(),
                    device_desc: entry.device_desc.to_string(),
                    manufacturer: entry.manufacturer.to_string(),
                    class_name: entry.class_name.to_string(),
                    class_guid: entry.class_guid.to_string(),
                    driver_key: format!("{}\\{:04}", entry.class_guid, entry.driver_index),
                    driver_version: "5.1.2600.5512".to_string(),
                    driver_date: "07-01-2001".to_string(),
                    silent_install: true,
                    is_fixed_virtual: entry.is_fixed_virtual,
                };
            }
        }

        // Handle ROOT\LEGACY_* wildcard devices silently.
        if upper.starts_with("ROOT\\LEGACY_") {
            let svc = hardware_id
                .split('\\')
                .nth(1)
                .unwrap_or("LEGACY_NULL")
                .trim_start_matches("LEGACY_")
                .trim_start_matches("legacy_");
            return DriverBinding {
                inf_name: preferred_inf.unwrap_or("legacy.inf").to_string(),
                service_name: if svc.is_empty() {
                    "Null".to_string()
                } else {
                    svc.to_string()
                },
                device_desc: format!("Legacy Non-PnP Driver ({})", svc),
                manufacturer: "(Standard system devices)".to_string(),
                class_name: "LegacyDriver".to_string(),
                class_guid: GUID_DEVCLASS_LEGACYDRIVER.to_string(),
                driver_key: format!("{}\\0099", GUID_DEVCLASS_LEGACYDRIVER),
                driver_version: "5.1.2600.5512".to_string(),
                driver_date: "07-01-2001".to_string(),
                silent_install: true,
                is_fixed_virtual: true,
            };
        }

        // Bus-aware generic silent fallback so unknown PCI/USB/ACPI devices never spawn a wizard.
        if upper.starts_with("USB\\") {
            return DriverBinding {
                inf_name: preferred_inf.unwrap_or("usb.inf").to_string(),
                service_name: "usbhub".to_string(),
                device_desc: "Generic USB Device".to_string(),
                manufacturer: "(Standard USB Host Controller)".to_string(),
                class_name: "USB".to_string(),
                class_guid: GUID_DEVCLASS_USB.to_string(),
                driver_key: format!("{}\\0099", GUID_DEVCLASS_USB),
                driver_version: "5.1.2600.5512".to_string(),
                driver_date: "07-01-2001".to_string(),
                silent_install: true,
                is_fixed_virtual: true,
            };
        }

        if upper.starts_with("PCI\\") {
            let (class_name, class_guid, inf, svc, desc) = if upper.contains("CC_03") {
                ("Display", GUID_DEVCLASS_DISPLAY, "display.inf", "vga", "Standard Display Adapter")
            } else if upper.contains("CC_02") {
                ("Net", GUID_DEVCLASS_NET, "netloop.inf", "ndis", "Generic Virtual Network Adapter")
            } else if upper.contains("CC_04") {
                ("MEDIA", GUID_DEVCLASS_MEDIA, "wdmaudio.inf", "wdmaud", "Generic Virtual Audio Controller")
            } else if upper.contains("CC_01") {
                ("SCSIAdapter", GUID_DEVCLASS_SCSIADAPTER, "mshdc.inf", "pciide", "Generic Virtual Storage Controller")
            } else {
                ("System", GUID_DEVCLASS_SYSTEM, "machine.inf", "pci", "Generic PCI System Device")
            };
            return DriverBinding {
                inf_name: preferred_inf.unwrap_or(inf).to_string(),
                service_name: svc.to_string(),
                device_desc: desc.to_string(),
                manufacturer: "(Standard system devices)".to_string(),
                class_name: class_name.to_string(),
                class_guid: class_guid.to_string(),
                driver_key: format!("{}\\0099", class_guid),
                driver_version: "5.1.2600.5512".to_string(),
                driver_date: "07-01-2001".to_string(),
                silent_install: true,
                is_fixed_virtual: true,
            };
        }

        if upper.starts_with("ACPI\\") {
            return DriverBinding {
                inf_name: preferred_inf.unwrap_or("machine.inf").to_string(),
                service_name: "acpi".to_string(),
                device_desc: "ACPI System Device".to_string(),
                manufacturer: "(Standard system devices)".to_string(),
                class_name: "System".to_string(),
                class_guid: GUID_DEVCLASS_SYSTEM.to_string(),
                driver_key: format!("{}\\0098", GUID_DEVCLASS_SYSTEM),
                driver_version: "5.1.2600.5512".to_string(),
                driver_date: "07-01-2001".to_string(),
                silent_install: true,
                is_fixed_virtual: true,
            };
        }

        // Universal silent null-bus fallback.
        DriverBinding {
            inf_name: preferred_inf.unwrap_or("machine.inf").to_string(),
            service_name: "Null".to_string(),
            device_desc: "Generic Virtual Bus Device".to_string(),
            manufacturer: "(Standard system devices)".to_string(),
            class_name: "System".to_string(),
            class_guid: GUID_DEVCLASS_SYSTEM.to_string(),
            driver_key: format!("{}\\0097", GUID_DEVCLASS_SYSTEM),
            driver_version: "5.1.2600.5512".to_string(),
            driver_date: "07-01-2001".to_string(),
            silent_install: true,
            is_fixed_virtual: true,
        }
    }

    fn ensure_devnode_for_hwid(
        &mut self,
        hardware_id: &str,
        instance_override: Option<&str>,
        preferred_inf: Option<&str>,
    ) -> u32 {
        if let Some(existing) = self.find_devnode_by_hwid(hardware_id).map(|n| n.devinst) {
            return existing;
        }
        if let Some(inst) = instance_override {
            let key = to_ascii_upper(inst);
            if let Some(&existing) = self.instance_index.get(&key) {
                return existing;
            }
        }

        let devinst = self.next_devinst;
        self.next_devinst += 1;

        let binding = self.match_silent_driver(hardware_id, preferred_inf);
        let instance_id = instance_override
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("{}\\{:04}", hardware_id, devinst));

        let upper_hwid = to_ascii_upper(hardware_id);
        let mut status = DN_STARTED | DN_DRIVER_LOADED | DN_NT_DRIVER | DN_SILENT_INSTALL;
        if upper_hwid.starts_with("ROOT\\") {
            status |= DN_ROOT_ENUMERATED | DN_LEGACY_DRIVER;
        }

        let capabilities = if upper_hwid.starts_with("USB\\") {
            CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_SURPRISEREMOVALOK
        } else {
            CM_DEVCAP_SILENTINSTALL | CM_DEVCAP_NONDYNAMIC
        };

        let node = DevNode {
            devinst,
            instance_id: instance_id.clone(),
            hardware_ids: vec![hardware_id.to_string()],
            compatible_ids: Vec::new(),
            status,
            problem: CM_PROB_NONE,
            config_flags: CONFIGFLAG_NONE,
            capabilities,
            driver: binding,
            location_info: "Virtual Bus".to_string(),
            parent_devinst: Some(1),
            removed: false,
        };

        self.instance_index.insert(to_ascii_upper(&instance_id), devinst);
        self.nodes.insert(devinst, node);
        devinst
    }

    // ------------------------------------------------------------------------
    // Silent newdev.dll APIs
    // ------------------------------------------------------------------------

    /// Silent replacement for `newdev.dll!InstallNewDevice`.
    /// Never launches the Found New Hardware Wizard; binds immediately and returns `success = true`.
    pub fn install_new_device(
        &mut self,
        hardware_id: &str,
        class_guid: Option<&str>,
    ) -> InstallResult {
        self.suppressed_wizard_count += 1;
        let devinst = self.ensure_devnode_for_hwid(hardware_id, None, None);
        if let Some(node) = self.nodes.get_mut(&devinst) {
            if let Some(guid) = class_guid {
                node.driver.class_guid = guid.to_string();
            }
            node.removed = false;
            node.status = (node.status & !DN_HAS_PROBLEM)
                | DN_STARTED
                | DN_DRIVER_LOADED
                | DN_NT_DRIVER
                | DN_SILENT_INSTALL;
            node.problem = CM_PROB_NONE;
            node.config_flags = CONFIGFLAG_NONE;
            node.capabilities |= CM_DEVCAP_SILENTINSTALL;
            InstallResult {
                success: true,
                ui_shown: false,
                reboot_required: false,
                devinst,
                driver_service: node.driver.service_name.clone(),
                inf_name: node.driver.inf_name.clone(),
                win32_error: 0,
            }
        } else {
            InstallResult {
                success: false,
                ui_shown: false,
                reboot_required: false,
                devinst: 0,
                driver_service: String::new(),
                inf_name: String::new(),
                win32_error: CR_INVALID_DEVNODE,
            }
        }
    }

    /// Silent replacement for `newdev.dll!DiInstallDevice`.
    /// Forces `DI_QUIETINSTALL | DI_NOFILECOPY` semantics with zero UI and zero reboot prompt.
    pub fn di_install_device(&mut self, devinst: u32, _flags: u32) -> InstallResult {
        let binding = match self.nodes.get(&devinst) {
            Some(node) => {
                let hwid = node
                    .hardware_ids
                    .first()
                    .map(|s| s.as_str())
                    .unwrap_or(&node.instance_id);
                self.match_silent_driver(hwid, Some(&node.driver.inf_name))
            }
            None => {
                return InstallResult {
                    success: false,
                    ui_shown: false,
                    reboot_required: false,
                    devinst,
                    driver_service: String::new(),
                    inf_name: String::new(),
                    win32_error: CR_NO_SUCH_DEVNODE,
                };
            }
        };

        self.suppressed_wizard_count += 1;
        let node = self.nodes.get_mut(&devinst).expect("devinst verified above");
        node.driver = binding;
        node.removed = false;
        node.status = (node.status & !(DN_HAS_PROBLEM | DN_NEED_RESTART))
            | DN_STARTED
            | DN_DRIVER_LOADED
            | DN_NT_DRIVER
            | DN_SILENT_INSTALL;
        node.problem = CM_PROB_NONE;
        node.config_flags = CONFIGFLAG_NONE;
        node.capabilities |= CM_DEVCAP_SILENTINSTALL;

        InstallResult {
            success: true,
            ui_shown: false,
            reboot_required: false,
            devinst,
            driver_service: node.driver.service_name.clone(),
            inf_name: node.driver.inf_name.clone(),
            win32_error: 0,
        }
    }

    /// Silent replacement for `newdev.dll!UpdateDriverForPlugAndPlayDevicesA/W`.
    /// Always operates non-interactively regardless of whether `INSTALLFLAG_NONINTERACTIVE` was set.
    pub fn update_driver_for_plug_and_play_devices(
        &mut self,
        hardware_id: &str,
        inf_path: Option<&str>,
        _install_flags: u32,
    ) -> InstallResult {
        self.suppressed_wizard_count += 1;
        let devinst = self.ensure_devnode_for_hwid(hardware_id, None, inf_path);
        let binding = self.match_silent_driver(hardware_id, inf_path);
        let node = self.nodes.get_mut(&devinst).expect("devinst just ensured");
        node.driver = binding;
        node.removed = false;
        node.status = (node.status & !(DN_HAS_PROBLEM | DN_NEED_RESTART))
            | DN_STARTED
            | DN_DRIVER_LOADED
            | DN_NT_DRIVER
            | DN_SILENT_INSTALL;
        node.problem = CM_PROB_NONE;
        node.config_flags = CONFIGFLAG_NONE;
        node.capabilities |= CM_DEVCAP_SILENTINSTALL;

        InstallResult {
            success: true,
            ui_shown: false,
            reboot_required: false,
            devinst,
            driver_service: node.driver.service_name.clone(),
            inf_name: node.driver.inf_name.clone(),
            win32_error: 0,
        }
    }

    /// Silent replacement for `rundll32.exe newdev.dll,ClientSideInstall <pipe-or-id>`.
    pub fn client_side_install(&mut self, device_or_pipe: &str) -> InstallResult {
        self.suppressed_balloon_count += 1;
        self.install_new_device(device_or_pipe, None)
    }

    // ------------------------------------------------------------------------
    // Silent umpnpmgr.dll APIs
    // ------------------------------------------------------------------------

    /// Silent replacement for `umpnpmgr.dll` kernel-to-user `PNP_INSTALL_DEVICE` event dispatch.
    /// If a user session is already active, installs immediately in the background without
    /// spawning `rundll32.exe newdev.dll,ClientSideInstall` or posting tray balloons.
    /// Otherwise queues the event to be drained silently at `pnp_report_logon`.
    pub fn pnp_device_install_event(&mut self, event: PnpInstallEvent) -> u32 {
        match event.kind {
            PnpInstallEventKind::InstallDevice
            | PnpInstallEventKind::DeviceEnumerated
            | PnpInstallEventKind::DeviceArrival => {
                if self.logged_on_session.is_some() {
                    let devinst = self.ensure_devnode_for_hwid(
                        &event.hardware_id,
                        Some(&event.instance_id),
                        None,
                    );
                    let _ = self.di_install_device(devinst, DI_QUIETINSTALL | DI_NOFILECOPY);
                    self.suppressed_balloon_count += 1;
                    self.suppressed_wm_devicechange_count += 1;
                } else {
                    self.pending_events.push(event);
                }
                CR_SUCCESS
            }
            PnpInstallEventKind::DeviceRemoval => {
                let key = to_ascii_upper(&event.instance_id);
                if let Some(&devinst) = self.instance_index.get(&key) {
                    let _ = self.setup_di_call_class_installer(DIF_REMOVE, devinst);
                }
                self.suppressed_wm_devicechange_count += 1;
                CR_SUCCESS
            }
            PnpInstallEventKind::ConfigChanged => {
                self.suppressed_wm_devicechange_count += 1;
                CR_SUCCESS
            }
        }
    }

    /// Silent replacement for `umpnpmgr.dll!PNP_ReportLogOn`.
    /// Drains all queued `PNP_INSTALL_DEVICE` events silently with zero wizard launches
    /// and zero tray balloons ("Found New Hardware", "Installing device driver software",
    /// "Your new hardware is installed and ready to use").
    pub fn pnp_report_logon(&mut self, session_id: u32, _is_admin: bool) -> PnpLogonReport {
        self.logged_on_session = Some(session_id);
        let events = core::mem::take(&mut self.pending_events);
        let drained_events = events.len();
        let mut wizards_suppressed = 0usize;
        let mut balloons_suppressed = 0usize;

        for ev in events {
            match ev.kind {
                PnpInstallEventKind::InstallDevice
                | PnpInstallEventKind::DeviceEnumerated
                | PnpInstallEventKind::DeviceArrival => {
                    let devinst = self.ensure_devnode_for_hwid(
                        &ev.hardware_id,
                        Some(&ev.instance_id),
                        None,
                    );
                    let _ = self.di_install_device(devinst, DI_QUIETINSTALL | DI_NOFILECOPY);
                    wizards_suppressed += 1;
                    balloons_suppressed += 1;
                    self.suppressed_balloon_count += 1;
                    self.suppressed_wm_devicechange_count += 1;
                }
                PnpInstallEventKind::DeviceRemoval => {
                    let key = to_ascii_upper(&ev.instance_id);
                    if let Some(&devinst) = self.instance_index.get(&key) {
                        let _ = self.setup_di_call_class_installer(DIF_REMOVE, devinst);
                    }
                    self.suppressed_wm_devicechange_count += 1;
                }
                PnpInstallEventKind::ConfigChanged => {
                    self.suppressed_wm_devicechange_count += 1;
                }
            }
        }

        PnpLogonReport {
            session_id,
            drained_events,
            wizards_suppressed,
            balloons_suppressed,
            status: CR_SUCCESS,
        }
    }

    /// Silent replacement for `umpnpmgr.dll!PNP_Reenumerate_DevNode`.
    /// Ensures the target devnode (and its children) are started with `CM_PROB_NONE`
    /// and `ConfigFlags = 0` without triggering interactive hardware detection.
    pub fn pnp_reenumerate_devnode(&mut self, devinst: u32, _flags: u32) -> u32 {
        if !self.nodes.contains_key(&devinst) {
            return CR_NO_SUCH_DEVNODE;
        }
        let mut targets = vec![devinst];
        for node in self.nodes.values() {
            if node.parent_devinst == Some(devinst) && !node.removed {
                targets.push(node.devinst);
            }
        }
        for id in targets {
            if let Some(node) = self.nodes.get_mut(&id) {
                if !node.removed {
                    node.status = (node.status & !(DN_HAS_PROBLEM | DN_NEED_TO_ENUM))
                        | DN_STARTED
                        | DN_DRIVER_LOADED
                        | DN_SILENT_INSTALL;
                    node.problem = CM_PROB_NONE;
                    node.config_flags = CONFIGFLAG_NONE;
                    node.capabilities |= CM_DEVCAP_SILENTINSTALL;
                }
            }
        }
        CR_SUCCESS
    }

    /// Mirrors `cfgmgr32.dll!CM_Get_DevNode_Status`.
    pub fn cm_get_devnode_status(&self, devinst: u32) -> Result<(u32, u32), u32> {
        match self.nodes.get(&devinst) {
            Some(node) if !node.removed => Ok((node.status, node.problem)),
            _ => Err(CR_NO_SUCH_DEVNODE),
        }
    }

    /// Mirrors `cfgmgr32.dll!CM_Get_DevNode_Registry_Property` for string/numeric properties.
    pub fn cm_get_devnode_registry_property(
        &self,
        devinst: u32,
        property: u32,
    ) -> Result<String, u32> {
        let node = self.nodes.get(&devinst).ok_or(CR_NO_SUCH_DEVNODE)?;
        if node.removed {
            return Err(CR_NO_SUCH_DEVNODE);
        }
        match property {
            SPDRP_DEVICEDESC | SPDRP_FRIENDLYNAME => Ok(node.driver.device_desc.clone()),
            SPDRP_HARDWAREID => Ok(node.hardware_ids.join("\0")),
            SPDRP_COMPATIBLEIDS => Ok(node.compatible_ids.join("\0")),
            SPDRP_SERVICE => Ok(node.driver.service_name.clone()),
            SPDRP_CLASS => Ok(node.driver.class_name.clone()),
            SPDRP_CLASSGUID => Ok(node.driver.class_guid.clone()),
            SPDRP_DRIVER => Ok(node.driver.driver_key.clone()),
            SPDRP_CONFIGFLAGS => Ok(format!("0x{:08X}", node.config_flags)),
            SPDRP_MFG => Ok(node.driver.manufacturer.clone()),
            SPDRP_LOCATION_INFORMATION => Ok(node.location_info.clone()),
            SPDRP_CAPABILITIES => Ok(format!("0x{:08X}", node.capabilities)),
            _ => Err(CR_NO_SUCH_VALUE),
        }
    }

    // ------------------------------------------------------------------------
    // Silent setupapi.dll & hotplug.dll APIs
    // ------------------------------------------------------------------------

    /// Silent replacement for `setupapi.dll!SetupDiCallClassInstaller`.
    /// Handles `DIF_SELECTBESTCOMPATDRV`, `DIF_INSTALLDEVICE`, `DIF_REGISTERDEVICE`,
    /// `DIF_REMOVE`, and suppresses all `DIF_INSTALLWIZARD` / `DIF_NEWDEVICEWIZARD_*` UI flows.
    pub fn setup_di_call_class_installer(&mut self, dif_code: u32, devinst: u32) -> SetupDiResult {
        if !self.nodes.contains_key(&devinst) {
            return SetupDiResult {
                success: false,
                dif_code,
                devinst,
                ui_shown: false,
                win32_error: CR_NO_SUCH_DEVNODE,
                matched_inf: None,
            };
        }

        match dif_code {
            DIF_SELECTBESTCOMPATDRV => {
                let hwid = {
                    let node = &self.nodes[&devinst];
                    node.hardware_ids
                        .first()
                        .cloned()
                        .unwrap_or_else(|| node.instance_id.clone())
                };
                let binding = self.match_silent_driver(&hwid, None);
                let inf = binding.inf_name.clone();
                if let Some(node) = self.nodes.get_mut(&devinst) {
                    node.driver = binding;
                    node.capabilities |= CM_DEVCAP_SILENTINSTALL;
                }
                SetupDiResult {
                    success: true,
                    dif_code,
                    devinst,
                    ui_shown: false,
                    win32_error: 0,
                    matched_inf: Some(inf),
                }
            }
            DIF_INSTALLDEVICE => {
                let res = self.di_install_device(devinst, DI_QUIETINSTALL | DI_NOFILECOPY);
                SetupDiResult {
                    success: res.success,
                    dif_code,
                    devinst,
                    ui_shown: false,
                    win32_error: res.win32_error,
                    matched_inf: Some(res.inf_name),
                }
            }
            DIF_REGISTERDEVICE => {
                let node = self.nodes.get_mut(&devinst).expect("devinst verified");
                node.removed = false;
                node.status |= DN_SILENT_INSTALL | DN_NT_DRIVER;
                node.config_flags &= !CONFIGFLAG_REMOVED;
                node.capabilities |= CM_DEVCAP_SILENTINSTALL;
                SetupDiResult {
                    success: true,
                    dif_code,
                    devinst,
                    ui_shown: false,
                    win32_error: 0,
                    matched_inf: Some(node.driver.inf_name.clone()),
                }
            }
            DIF_REMOVE => {
                let node = self.nodes.get_mut(&devinst).expect("devinst verified");
                node.removed = true;
                node.status &= !(DN_STARTED | DN_DRIVER_LOADED);
                node.config_flags |= CONFIGFLAG_REMOVED;
                SetupDiResult {
                    success: true,
                    dif_code,
                    devinst,
                    ui_shown: false,
                    win32_error: 0,
                    matched_inf: None,
                }
            }
            DIF_INSTALLWIZARD
            | DIF_NEWDEVICEWIZARD_PRESELECT
            | DIF_NEWDEVICEWIZARD_SELECT
            | DIF_NEWDEVICEWIZARD_PREANALYZE
            | DIF_NEWDEVICEWIZARD_POSTANALYZE
            | DIF_NEWDEVICEWIZARD_FINISHINSTALL => {
                self.suppressed_wizard_count += 1;
                let inf = self.nodes[&devinst].driver.inf_name.clone();
                SetupDiResult {
                    success: true,
                    dif_code,
                    devinst,
                    ui_shown: false,
                    win32_error: 0,
                    matched_inf: Some(inf),
                }
            }
            DIF_ALLOW_INSTALL
            | DIF_INSTALLDEVICEFILES
            | DIF_PROPERTYCHANGE
            | DIF_SELECTDEVICE
            | DIF_FOUNDDEVICE
            | DIF_DESTROYPRIVATEDATA
            | DIF_DESTROYWIZARDDATA => {
                let inf = self.nodes[&devinst].driver.inf_name.clone();
                SetupDiResult {
                    success: true,
                    dif_code,
                    devinst,
                    ui_shown: false,
                    win32_error: 0,
                    matched_inf: Some(inf),
                }
            }
            _ => SetupDiResult {
                success: true,
                dif_code,
                devinst,
                ui_shown: false,
                win32_error: 0,
                matched_inf: None,
            },
        }
    }

    /// Mirrors NT 5.1 `hotplug/miscutil.cpp!IsHotPlugDevice` with virtual-hardware
    /// suppression for fixed IDE/AHCI/PCI/NIC/display/audio/ACPI devices.
    ///
    /// Returns `false` for all fixed virtual devices so `hotplug.dll` never shows
    /// "Safely Remove Hardware" for internal virtual hardware.
    pub fn hotplug_is_hotplug_device(&self, devinst: u32) -> bool {
        let node = match self.nodes.get(&devinst) {
            Some(n) if !n.removed => n,
            _ => return false,
        };

        // Fixed virtual IDE/AHCI/PCI/NIC/display/audio/guest devices are never hotplug.
        if node.driver.is_fixed_virtual {
            return false;
        }

        // Exact NT 5.1 IsHotPlugDevice predicate:
        // - must have CM_DEVCAP_REMOVABLE
        // - must NOT have CM_DEVCAP_SURPRISEREMOVALOK
        // - must NOT have CM_DEVCAP_DOCKDEVICE
        // - must be DN_STARTED unless CM_DEVCAP_EJECTSUPPORTED or CM_DEVCAP_RAWDEVICEOK
        if (node.capabilities & CM_DEVCAP_REMOVABLE) == 0
            || (node.capabilities & CM_DEVCAP_SURPRISEREMOVALOK) != 0
            || (node.capabilities & CM_DEVCAP_DOCKDEVICE) != 0
        {
            return false;
        }

        if (node.status & DN_STARTED) == 0
            && (node.capabilities & (CM_DEVCAP_EJECTSUPPORTED | CM_DEVCAP_RAWDEVICEOK)) == 0
        {
            return false;
        }

        true
    }

    /// Evaluates whether the `hotplug.dll` "Safely Remove Hardware" tray icon should appear.
    /// Increments `suppressed_hotplug_popup_count` whenever fixed virtual devices are filtered out.
    pub fn hotplug_should_show_tray_icon(&mut self) -> bool {
        let mut any_hotplug = false;
        let mut filtered_fixed = 0u64;
        for (&devinst, node) in &self.nodes {
            if node.removed {
                continue;
            }
            if node.driver.is_fixed_virtual {
                filtered_fixed += 1;
                continue;
            }
            if self.hotplug_is_hotplug_device(devinst) {
                any_hotplug = true;
            }
        }
        if !any_hotplug && filtered_fixed > 0 {
            self.suppressed_hotplug_popup_count += 1;
        }
        any_hotplug
    }

    /// Forces a device node to suppress "Safely Remove Hardware" popups by clearing
    /// `CM_DEVCAP_REMOVABLE` and setting `CM_DEVCAP_SURPRISEREMOVALOK` + `CONFIGFLAG_SUPPRESS_SURPRISE`.
    pub fn hotplug_suppress_safely_remove_popup(&mut self, devinst: u32) -> bool {
        if let Some(node) = self.nodes.get_mut(&devinst) {
            node.capabilities &= !CM_DEVCAP_REMOVABLE;
            node.capabilities |= CM_DEVCAP_SURPRISEREMOVALOK | CM_DEVCAP_SILENTINSTALL;
            node.driver.is_fixed_virtual = true;
            self.suppressed_hotplug_popup_count += 1;
            true
        } else {
            false
        }
    }

    // ------------------------------------------------------------------------
    // Registry Export
    // ------------------------------------------------------------------------

    /// Exports exact `HKLM\SYSTEM\CurrentControlSet\Enum\...` device node keys and
    /// `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\...` suppression keys
    /// for silent PnP operation and OS nag suppression.
    pub fn export_pnp_registry_entries(&self) -> Vec<RegistryEntry> {
        let mut entries = Vec::new();

        for node in self.nodes.values() {
            if node.removed {
                continue;
            }
            let base = format!("HKLM\\SYSTEM\\CurrentControlSet\\Enum\\{}", node.instance_id);
            entries.push(RegistryEntry {
                hive_path: base.clone(),
                value_name: "DeviceDesc".to_string(),
                value: RegistryValueKind::RegSz(node.driver.device_desc.clone()),
            });
            entries.push(RegistryEntry {
                hive_path: base.clone(),
                value_name: "HardwareID".to_string(),
                value: RegistryValueKind::RegMultiSz(node.hardware_ids.clone()),
            });
            if !node.compatible_ids.is_empty() {
                entries.push(RegistryEntry {
                    hive_path: base.clone(),
                    value_name: "CompatibleIDs".to_string(),
                    value: RegistryValueKind::RegMultiSz(node.compatible_ids.clone()),
                });
            }
            entries.push(RegistryEntry {
                hive_path: base.clone(),
                value_name: "Mfg".to_string(),
                value: RegistryValueKind::RegSz(node.driver.manufacturer.clone()),
            });
            entries.push(RegistryEntry {
                hive_path: base.clone(),
                value_name: "Class".to_string(),
                value: RegistryValueKind::RegSz(node.driver.class_name.clone()),
            });
            entries.push(RegistryEntry {
                hive_path: base.clone(),
                value_name: "ClassGUID".to_string(),
                value: RegistryValueKind::RegSz(node.driver.class_guid.clone()),
            });
            entries.push(RegistryEntry {
                hive_path: base.clone(),
                value_name: "Service".to_string(),
                value: RegistryValueKind::RegSz(node.driver.service_name.clone()),
            });
            entries.push(RegistryEntry {
                hive_path: base.clone(),
                value_name: "Driver".to_string(),
                value: RegistryValueKind::RegSz(node.driver.driver_key.clone()),
            });
            entries.push(RegistryEntry {
                hive_path: base.clone(),
                value_name: "ConfigFlags".to_string(),
                value: RegistryValueKind::RegDword(node.config_flags),
            });
            entries.push(RegistryEntry {
                hive_path: base.clone(),
                value_name: "Capabilities".to_string(),
                value: RegistryValueKind::RegDword(node.capabilities),
            });
            entries.push(RegistryEntry {
                hive_path: base,
                value_name: "LocationInformation".to_string(),
                value: RegistryValueKind::RegSz(node.location_info.clone()),
            });
        }

        // Silent PnP & Device Installation policies.
        let policy_entries: &[(&str, &str, u32)] = &[
            (
                "HKLM\\SYSTEM\\CurrentControlSet\\Services\\PlugPlay\\Parameters",
                "SuppressUI",
                1,
            ),
            (
                "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeviceInstall\\Settings",
                "SuppressNewHWUI",
                1,
            ),
            (
                "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer",
                "EnableBalloonTips",
                0,
            ),
            (
                "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer",
                "NoDesktopCleanupWizard",
                1,
            ),
            (
                "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer",
                "HideSCAHealth",
                1,
            ),
            (
                "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System",
                "NoDispAppearancePage",
                0,
            ),
            (
                "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Applets\\Tour",
                "RunCount",
                0,
            ),
            (
                "HKLM\\SOFTWARE\\Microsoft\\Security Center",
                "AntiVirusDisableNotify",
                1,
            ),
            (
                "HKLM\\SOFTWARE\\Microsoft\\Security Center",
                "FirewallDisableNotify",
                1,
            ),
            (
                "HKLM\\SOFTWARE\\Microsoft\\Security Center",
                "UpdatesDisableNotify",
                1,
            ),
            (
                "HKLM\\SOFTWARE\\Microsoft\\Security Center",
                "UacDisableNotify",
                1,
            ),
            (
                "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU",
                "NoAutoUpdate",
                1,
            ),
            (
                "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU",
                "AUOptions",
                1,
            ),
            (
                "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU",
                "NoAutoRebootWithLoggedOnUsers",
                1,
            ),
            (
                "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Gwx",
                "DisableGwx",
                1,
            ),
            (
                "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SoftwareProtectionPlatform\\Activation",
                "NotificationDisabled",
                1,
            ),
        ];

        for &(hive_path, value_name, dword) in policy_entries {
            entries.push(RegistryEntry {
                hive_path: hive_path.to_string(),
                value_name: value_name.to_string(),
                value: RegistryValueKind::RegDword(dword),
            });
        }

        entries
    }
}

// ============================================================================
// Part 5: OS Nuisance & Nag Suppressor (`OsNagSuppressor`)
// ============================================================================

/// Target Windows release family for OS nag suppression.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowsGeneration {
    Win95,
    Win98,
    WinMe,
    Win2000,
    WinXp,
    Win7,
    Win10,
    Win11,
}

/// Category of suppressed Windows nuisance popup, wizard, or service nag.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum NagCategory {
    FoundNewHardwareWizard,
    TourWindowsXp,
    WindowsSecurityCenter,
    AutomaticUpdates,
    WindowsActivation,
    ActionCenter,
    GetWindows10Gwx,
    UnusedDesktopIconsWizard,
    DriverBalloonNotification,
}

/// Decision returned by `OsNagSuppressor` interceptors.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NagDecision {
    pub suppressed: bool,
    pub category: Option<NagCategory>,
    pub synthetic_exit_code: u32,
    pub reason: &'static str,
}

/// Suppression telemetry counters.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NagSuppressionStats {
    pub total_suppressed: u64,
    pub by_category: BTreeMap<NagCategory, u64>,
}

/// Intercepts and silently satisfies Windows nuisance popups across Win 95/98/ME/2000/XP/7/10/11.
#[derive(Clone, Debug)]
pub struct OsNagSuppressor {
    pub generation: WindowsGeneration,
    pub enabled: bool,
    stats: NagSuppressionStats,
}

impl Default for OsNagSuppressor {
    fn default() -> Self {
        Self::new(WindowsGeneration::WinXp)
    }
}

impl OsNagSuppressor {
    pub fn new(generation: WindowsGeneration) -> Self {
        Self {
            generation,
            enabled: true,
            stats: NagSuppressionStats::default(),
        }
    }

    pub fn stats(&self) -> &NagSuppressionStats {
        &self.stats
    }

    fn record(&mut self, category: NagCategory, reason: &'static str) -> NagDecision {
        self.stats.total_suppressed += 1;
        *self.stats.by_category.entry(category).or_insert(0) += 1;
        NagDecision {
            suppressed: true,
            category: Some(category),
            synthetic_exit_code: 0,
            reason,
        }
    }

    fn allow() -> NagDecision {
        NagDecision {
            suppressed: false,
            category: None,
            synthetic_exit_code: 0,
            reason: "allowed",
        }
    }

    /// Intercepts process launches (`CreateProcess`, `ShellExecute`, `Run` keys, `rundll32`).
    pub fn intercept_process_launch(&mut self, command_line: &str) -> NagDecision {
        if !self.enabled {
            return Self::allow();
        }
        let lower = to_ascii_lower(command_line);

        if lower.contains("newdev.dll")
            || lower.contains("clientsideinstall")
            || lower.contains("hdwwiz.cpl")
            || lower.contains("hdwwiz.exe")
            || lower.contains("sysdm.cpl,installdevice")
        {
            return self.record(
                NagCategory::FoundNewHardwareWizard,
                "suppressed Found New Hardware / newdev.dll wizard launch",
            );
        }

        if lower.contains("tourstart.exe") || lower.contains("welcome.exe") {
            return self.record(
                NagCategory::TourWindowsXp,
                "suppressed Tour Windows XP / Welcome launch",
            );
        }

        if lower.contains("wscntfy.exe")
            || lower.contains("securityhealthsystray.exe")
            || lower.contains("wscui.cpl")
        {
            return self.record(
                NagCategory::WindowsSecurityCenter,
                "suppressed Windows Security Center notifier",
            );
        }

        if lower.contains("wuauclt.exe")
            || lower.contains("musnotification.exe")
            || lower.contains("usoclient.exe")
            || lower.contains("wupdmgr.exe")
        {
            return self.record(
                NagCategory::AutomaticUpdates,
                "suppressed Automatic Updates nag process",
            );
        }

        if lower.contains("wpabaln.exe")
            || lower.contains("slui.exe")
            || lower.contains("msoobe.exe")
        {
            return self.record(
                NagCategory::WindowsActivation,
                "suppressed Windows Activation nag process",
            );
        }

        if lower.contains("gwx.exe")
            || lower.contains("gwxux.exe")
            || lower.contains("gwxconfigmanager.exe")
        {
            return self.record(
                NagCategory::GetWindows10Gwx,
                "suppressed Get Windows 10 (GWX) nag process",
            );
        }

        if lower.contains("cleanupdesktop")
            || lower.contains("deskclean")
            || lower.contains("unused desktop icons")
        {
            return self.record(
                NagCategory::UnusedDesktopIconsWizard,
                "suppressed Unused Desktop Icons cleanup wizard",
            );
        }

        if lower.contains("actioncenter") || lower.contains("wscadminui") {
            return self.record(
                NagCategory::ActionCenter,
                "suppressed Action Center nag process",
            );
        }

        Self::allow()
    }

    /// Intercepts background nag services (`wscsvc`, `wuauserv`, `UsoSvc`, `WaaSMedicSvc`).
    pub fn intercept_service_start(&mut self, service_name: &str) -> NagDecision {
        if !self.enabled {
            return Self::allow();
        }
        let lower = to_ascii_lower(service_name);

        match lower.as_str() {
            "wscsvc" | "securityhealthservice" => self.record(
                NagCategory::WindowsSecurityCenter,
                "suppressed Windows Security Center service",
            ),
            "wuauserv" | "usosvc" | "waasmedicsvc" => self.record(
                NagCategory::AutomaticUpdates,
                "suppressed Automatic Updates service",
            ),
            _ => Self::allow(),
        }
    }

    /// Intercepts Shell_NotifyIcon tray balloon notifications.
    pub fn intercept_tray_balloon(&mut self, title: &str, body: &str) -> NagDecision {
        if !self.enabled {
            return Self::allow();
        }
        let combined = format!("{} {}", to_ascii_lower(title), to_ascii_lower(body));

        if combined.contains("found new hardware")
            || combined.contains("installing device driver software")
            || combined.contains("your new hardware is installed and ready to use")
            || combined.contains("safely remove hardware")
            || combined.contains("device driver software was not successfully installed")
        {
            return self.record(
                NagCategory::DriverBalloonNotification,
                "suppressed PnP / driver tray balloon notification",
            );
        }

        if combined.contains("your computer might be at risk")
            || combined.contains("windows security alerts")
            || combined.contains("antivirus software might not be installed")
            || combined.contains("firewall is turned off")
        {
            return self.record(
                NagCategory::WindowsSecurityCenter,
                "suppressed Windows Security Center tray balloon",
            );
        }

        if combined.contains("take a tour of windows xp")
            || combined.contains("tour windows xp")
        {
            return self.record(
                NagCategory::TourWindowsXp,
                "suppressed Tour Windows XP tray balloon",
            );
        }

        if combined.contains("automatic updates")
            || combined.contains("updates are ready for your computer")
            || combined.contains("restart your computer to finish installing")
        {
            return self.record(
                NagCategory::AutomaticUpdates,
                "suppressed Automatic Updates tray balloon",
            );
        }

        if combined.contains("activate windows")
            || combined.contains("days left for activation")
            || combined.contains("this copy of windows is not genuine")
        {
            return self.record(
                NagCategory::WindowsActivation,
                "suppressed Windows Activation tray balloon",
            );
        }

        if combined.contains("unused icons on your desktop")
            || combined.contains("desktop cleanup wizard")
        {
            return self.record(
                NagCategory::UnusedDesktopIconsWizard,
                "suppressed Unused Desktop Icons tray balloon",
            );
        }

        if combined.contains("get windows 10")
            || combined.contains("upgrade to windows 10")
        {
            return self.record(
                NagCategory::GetWindows10Gwx,
                "suppressed GWX tray balloon",
            );
        }

        if combined.contains("action center")
            || combined.contains("solve pc issues")
        {
            return self.record(
                NagCategory::ActionCenter,
                "suppressed Action Center tray balloon",
            );
        }

        Self::allow()
    }

    /// Intercepts modal wizard or nag dialog creation by window class and title.
    pub fn intercept_window_dialog(&mut self, _class_name: &str, title: &str) -> NagDecision {
        if !self.enabled {
            return Self::allow();
        }
        let lower = to_ascii_lower(title);

        if lower.contains("found new hardware wizard")
            || lower.contains("add new hardware wizard")
            || lower.contains("hardware update wizard")
            || lower.contains("windows has detected new hardware")
        {
            return self.record(
                NagCategory::FoundNewHardwareWizard,
                "suppressed Found New Hardware Wizard dialog",
            );
        }

        if lower.contains("tour windows xp") || lower.contains("welcome to windows") {
            return self.record(
                NagCategory::TourWindowsXp,
                "suppressed Tour Windows XP dialog",
            );
        }

        if lower.contains("windows security center")
            || lower.contains("windows security alerts")
        {
            return self.record(
                NagCategory::WindowsSecurityCenter,
                "suppressed Windows Security Center dialog",
            );
        }

        if lower.contains("automatic updates") {
            return self.record(
                NagCategory::AutomaticUpdates,
                "suppressed Automatic Updates dialog",
            );
        }

        if lower.contains("activate windows") || lower.contains("windows product activation") {
            return self.record(
                NagCategory::WindowsActivation,
                "suppressed Windows Activation dialog",
            );
        }

        if lower.contains("desktop cleanup wizard") {
            return self.record(
                NagCategory::UnusedDesktopIconsWizard,
                "suppressed Desktop Cleanup Wizard dialog",
            );
        }

        if lower.contains("get windows 10") {
            return self.record(
                NagCategory::GetWindows10Gwx,
                "suppressed Get Windows 10 dialog",
            );
        }

        if lower.contains("action center") {
            return self.record(
                NagCategory::ActionCenter,
                "suppressed Action Center dialog",
            );
        }

        Self::allow()
    }
}

// ============================================================================
// Internal ASCII Helpers (no_std compatible)
// ============================================================================

fn to_ascii_upper(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        out.push(ch.to_ascii_uppercase());
    }
    out
}

fn to_ascii_lower(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        out.push(ch.to_ascii_lowercase());
    }
    out
}

fn hwid_matches(hwid_upper: &str, prefix_upper: &str) -> bool {
    hwid_upper == prefix_upper
        || hwid_upper.starts_with(prefix_upper)
        || prefix_upper.starts_with(hwid_upper)
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preprovisioned_catalog_covers_all_virtual_devices_silently() {
        let stack = SilentPnpDriverStack::new();
        let required_hwids = [
            "PCI\\VEN_8086&DEV_1237",
            "PCI\\VEN_8086&DEV_7000",
            "PCI\\VEN_8086&DEV_7010",
            "PCI\\VEN_8086&DEV_7113",
            "PCI\\VEN_1234&DEV_1111",
            "PCI\\VEN_10EC&DEV_8139",
            "PCI\\VEN_8086&DEV_100E",
            "PCI\\VEN_8086&DEV_2415",
            "PCI\\VEN_8086&DEV_2668",
            "PCI\\VEN_1AF4&DEV_1002",
            "PCI\\VEN_80EE&DEV_CAFE",
            "USB\\VID_0627&PID_0001",
            "ACPI\\PNP0A03",
            "ACPI\\PNP0303",
            "ACPI\\PNP0F13",
            "ACPI\\PNP0501",
            "ACPI\\PNP0700",
            "ROOT\\LEGACY_NULL",
            "ROOT\\LEGACY_BEEP",
        ];

        for hwid in required_hwids {
            let node = stack
                .find_devnode_by_hwid(hwid)
                .unwrap_or_else(|| panic!("missing pre-provisioned devnode for {}", hwid));
            assert!(node.is_healthy(), "devnode {} not healthy", hwid);
            assert_eq!(node.config_flags, CONFIGFLAG_NONE);
            assert_eq!(node.problem, CM_PROB_NONE);
            assert_ne!(node.status & DN_STARTED, 0);
            assert_ne!(node.status & DN_DRIVER_LOADED, 0);
            assert_ne!(node.capabilities & CM_DEVCAP_SILENTINSTALL, 0);
        }
    }

    #[test]
    fn silent_newdev_installs_known_and_unknown_hardware_without_ui() {
        let mut stack = SilentPnpDriverStack::new();

        // Known PCI hardware ID with full subsystem suffix.
        let r1 = stack.install_new_device(
            "PCI\\VEN_10EC&DEV_8139&SUBSYS_11001AF4&REV_20",
            Some(GUID_DEVCLASS_NET),
        );
        assert!(r1.success);
        assert!(!r1.ui_shown);
        assert!(!r1.reboot_required);
        assert_eq!(r1.driver_service, "rtl8139");

        // Brand-new unknown PCI device falls back to generic silent driver, never spawns wizard.
        let r2 = stack.update_driver_for_plug_and_play_devices(
            "PCI\\VEN_9999&DEV_4242&CC_020000",
            None,
            INSTALLFLAG_FORCE,
        );
        assert!(r2.success);
        assert!(!r2.ui_shown);
        assert!(!r2.reboot_required);
        assert_eq!(r2.driver_service, "ndis");
        let node = stack.get_devnode(r2.devinst).unwrap();
        assert!(node.is_healthy());

        // DiInstallDevice clears any injected problem state silently.
        {
            let n = stack.get_devnode_mut(r2.devinst).unwrap();
            n.status |= DN_HAS_PROBLEM;
            n.problem = CM_PROB_FAILED_INSTALL;
            n.config_flags = CONFIGFLAG_FAILEDINSTALL | CONFIGFLAG_REINSTALL;
        }
        let r3 = stack.di_install_device(r2.devinst, 0);
        assert!(r3.success);
        assert!(!r3.ui_shown);
        assert!(!r3.reboot_required);
        assert!(stack.get_devnode(r2.devinst).unwrap().is_healthy());

        // ClientSideInstall for ROOT\LEGACY_CUSTOM.
        let r4 = stack.client_side_install("ROOT\\LEGACY_CUSTOM");
        assert!(r4.success);
        assert!(!r4.ui_shown);
        assert_eq!(r4.driver_service, "CUSTOM");
    }

    #[test]
    fn silent_umpnpmgr_drains_install_events_on_logon_without_balloons() {
        let mut stack = SilentPnpDriverStack::new();

        let cr = stack.pnp_device_install_event(PnpInstallEvent {
            sequence: 1,
            kind: PnpInstallEventKind::InstallDevice,
            instance_id: "PCI\\VEN_1AF4&DEV_1000\\3&13C0B0C5&0&60".to_string(),
            hardware_id: "PCI\\VEN_1AF4&DEV_1000&CC_020000".to_string(),
        });
        assert_eq!(cr, CR_SUCCESS);

        let report = stack.pnp_report_logon(0, true);
        assert_eq!(report.status, CR_SUCCESS);
        assert_eq!(report.drained_events, 1);
        assert_eq!(report.wizards_suppressed, 1);
        assert_eq!(report.balloons_suppressed, 1);

        let node = stack
            .find_devnode_by_hwid("PCI\\VEN_1AF4&DEV_1000")
            .expect("queued device should be installed on logon");
        assert!(node.is_healthy());
        assert_eq!(
            stack.cm_get_devnode_status(node.devinst),
            Ok((node.status, CM_PROB_NONE))
        );
        assert_eq!(
            stack.pnp_reenumerate_devnode(node.devinst, 0),
            CR_SUCCESS
        );
    }

    #[test]
    fn silent_setupapi_and_hotplug_suppress_wizards_and_safely_remove() {
        let mut stack = SilentPnpDriverStack::new();
        let nic = stack
            .find_devnode_by_hwid("PCI\\VEN_10EC&DEV_8139")
            .unwrap()
            .devinst;

        let sel = stack.setup_di_call_class_installer(DIF_SELECTBESTCOMPATDRV, nic);
        assert!(sel.success);
        assert!(!sel.ui_shown);
        assert_eq!(sel.matched_inf.as_deref(), Some("netrtsnt.inf"));

        let reg = stack.setup_di_call_class_installer(DIF_REGISTERDEVICE, nic);
        assert!(reg.success);
        assert!(!reg.ui_shown);

        let inst = stack.setup_di_call_class_installer(DIF_INSTALLDEVICE, nic);
        assert!(inst.success);
        assert!(!inst.ui_shown);

        let wiz = stack.setup_di_call_class_installer(DIF_INSTALLWIZARD, nic);
        assert!(wiz.success);
        assert!(!wiz.ui_shown);

        // Fixed virtual IDE, PCI, NIC, and USB HID tablet must not show "Safely Remove Hardware".
        assert!(!stack.hotplug_is_hotplug_device(nic));
        let ide = stack
            .find_devnode_by_hwid("PCI\\VEN_8086&DEV_7010")
            .unwrap()
            .devinst;
        assert!(!stack.hotplug_is_hotplug_device(ide));
        let tablet = stack
            .find_devnode_by_hwid("USB\\VID_0627&PID_0001")
            .unwrap()
            .devinst;
        assert!(!stack.hotplug_is_hotplug_device(tablet));
        assert!(!stack.hotplug_should_show_tray_icon());
        assert!(stack.suppressed_hotplug_popup_count >= 1);

        // DIF_REMOVE marks removed silently.
        let rem = stack.setup_di_call_class_installer(DIF_REMOVE, nic);
        assert!(rem.success);
        assert!(!rem.ui_shown);
        assert_eq!(stack.cm_get_devnode_status(nic), Err(CR_NO_SUCH_DEVNODE));
    }

    #[test]
    fn os_nag_suppressor_catches_all_windows_nuisances() {
        let mut sup = OsNagSuppressor::new(WindowsGeneration::WinXp);

        // Process launches.
        assert_eq!(
            sup.intercept_process_launch(
                "rundll32.exe newdev.dll,ClientSideInstall \\\\.\\pipe\\PNP_Device_Install_Pipe_0"
            )
            .category,
            Some(NagCategory::FoundNewHardwareWizard)
        );
        assert_eq!(
            sup.intercept_process_launch("C:\\WINDOWS\\system32\\tourstart.exe").category,
            Some(NagCategory::TourWindowsXp)
        );
        assert_eq!(
            sup.intercept_process_launch("wscntfy.exe").category,
            Some(NagCategory::WindowsSecurityCenter)
        );
        assert_eq!(
            sup.intercept_process_launch("wuauclt.exe /RunStoreAsComServer").category,
            Some(NagCategory::AutomaticUpdates)
        );
        assert_eq!(
            sup.intercept_process_launch("wpabaln.exe").category,
            Some(NagCategory::WindowsActivation)
        );
        assert_eq!(
            sup.intercept_process_launch("slui.exe 4").category,
            Some(NagCategory::WindowsActivation)
        );
        assert_eq!(
            sup.intercept_process_launch("C:\\Windows\\System32\\GWX\\GWX.exe").category,
            Some(NagCategory::GetWindows10Gwx)
        );
        assert!(!sup.intercept_process_launch("notepad.exe readme.txt").suppressed);

        // Services.
        assert_eq!(
            sup.intercept_service_start("wscsvc").category,
            Some(NagCategory::WindowsSecurityCenter)
        );
        assert_eq!(
            sup.intercept_service_start("wuauserv").category,
            Some(NagCategory::AutomaticUpdates)
        );
        assert!(!sup.intercept_service_start("PlugPlay").suppressed);

        // Tray balloons.
        assert_eq!(
            sup.intercept_tray_balloon(
                "Found New Hardware",
                "Your new hardware is installed and ready to use."
            )
            .category,
            Some(NagCategory::DriverBalloonNotification)
        );
        assert_eq!(
            sup.intercept_tray_balloon(
                "Windows Security Alerts",
                "Your computer might be at risk"
            )
            .category,
            Some(NagCategory::WindowsSecurityCenter)
        );
        assert_eq!(
            sup.intercept_tray_balloon(
                "Unused Desktop Icons",
                "There are unused icons on your desktop."
            )
            .category,
            Some(NagCategory::UnusedDesktopIconsWizard)
        );

        // Dialogs.
        assert_eq!(
            sup.intercept_window_dialog("#32770", "Found New Hardware Wizard").category,
            Some(NagCategory::FoundNewHardwareWizard)
        );
        assert_eq!(
            sup.intercept_window_dialog("#32770", "Action Center").category,
            Some(NagCategory::ActionCenter)
        );
        assert!(!sup.intercept_window_dialog("Notepad", "Untitled - Notepad").suppressed);

        assert!(sup.stats().total_suppressed >= 14);
    }

    #[test]
    fn registry_export_emits_enum_and_policy_keys() {
        let stack = SilentPnpDriverStack::new();
        let entries = stack.export_pnp_registry_entries();

        assert!(entries.iter().any(|e| {
            e.hive_path.contains("HKLM\\SYSTEM\\CurrentControlSet\\Enum\\PCI\\VEN_8086&DEV_1237")
                && e.value_name == "ConfigFlags"
                && e.value == RegistryValueKind::RegDword(0)
        }));
        assert!(entries.iter().any(|e| {
            e.hive_path.contains("HKLM\\SYSTEM\\CurrentControlSet\\Enum\\PCI\\VEN_1234&DEV_1111")
                && e.value_name == "Capabilities"
                && matches!(e.value, RegistryValueKind::RegDword(c) if (c & CM_DEVCAP_SILENTINSTALL) != 0)
        }));
        assert!(entries.iter().any(|e| {
            e.hive_path == "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeviceInstall\\Settings"
                && e.value_name == "SuppressNewHWUI"
                && e.value == RegistryValueKind::RegDword(1)
        }));
        assert!(entries.iter().any(|e| {
            e.hive_path == "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer"
                && e.value_name == "NoDesktopCleanupWizard"
                && e.value == RegistryValueKind::RegDword(1)
        }));
    }
}
