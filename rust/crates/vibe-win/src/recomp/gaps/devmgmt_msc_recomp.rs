//! Authentic `devmgmt.msc` Device Manager PE dialog specs, menu/accelerator tables,
//! and live MMC console plus PropertySheet `WndProc`/`DlgProc` reassembly.
//!
//! Grounded directly in Windows NT 5.1 `devmgr.dll` (`devmgr.rc`, `resource.h`),
//! `setupapi.dll` (`prompt.dlg`, `prompt.h`), and `mmc.exe` (`amc.rc`).
//! Uses `crate::recomp::*` dialog primitives and `crate::nt51_admin_tools_deep_parity::devmgr`
//! hardware state, plus edition icon paths under `public/icons/windows-real/cpl/`.

#![forbid(unsafe_code)]

use std::collections::BTreeSet;

use crate::nt51_admin_tools_deep_parity::devmgr::{
    DeviceClass, DeviceDriverTab, DeviceManager, DeviceNode, DeviceResourcesTab, DeviceStatus,
    DeviceUsage, DeviceViewMode, DriverFileEntry, ResourceEntry, ResourceKind, DEVMGR_TITLE,
    NO_CONFLICTS_TEXT,
};
use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// 1. PE Metadata, Edition Assets, and Launch Entrypoints
// ============================================================================

pub const DEVMGR_DLL_NAME: &str = "devmgr.dll";
pub const MMC_EXE_NAME: &str = "mmc.exe";
pub const DEVMGMT_MSC_NAME: &str = "devmgmt.msc";
pub const MMC_MAIN_WINDOW_CLASS: &str = "MMCMainFrame";
pub const MMC_CHILD_WINDOW_CLASS: &str = "MMCChildFrm";
pub const MMC_VIEW_WINDOW_CLASS: &str = "MMCViewWindow";

/// Control ID of the "Device Manager" button on `sysdm.cpl`'s Hardware tab.
pub const IDC_DEVMGR_START: u32 = 1004;

/// Windows edition selector for dialog base units and authentic icon paths.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowsEdition {
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    pub const fn dialog_base_units(self) -> DialogBaseUnits {
        match self {
            Self::WinXp => DialogBaseUnits::MS_SHELL_DLG_8,
            Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => DialogBaseUnits::SEGOE_UI_9,
        }
    }

    /// 16x16 Device Manager icon path in `public/icons/windows-real/cpl/`.
    pub const fn icon_path_16(self) -> &'static str {
        match self {
            Self::WinXp | Self::Win7 => "public/icons/windows-real/cpl/win7/device-manager-16.png",
            Self::Win81 => "public/icons/windows-real/cpl/win81/device-manager-16.png",
            Self::Win10 => "public/icons/windows-real/cpl/win10/device-manager-16.png",
            Self::Win11 => "public/icons/windows-real/cpl/win11/device-manager-16.png",
        }
    }

    /// 32x32 Device Manager icon path in `public/icons/windows-real/cpl/`.
    pub const fn icon_path_32(self) -> &'static str {
        match self {
            Self::WinXp | Self::Win7 => "public/icons/windows-real/cpl/win7/device-manager-32.png",
            Self::Win81 => "public/icons/windows-real/cpl/win81/device-manager-32.png",
            Self::Win10 => "public/icons/windows-real/cpl/win10/device-manager-32.png",
            Self::Win11 => "public/icons/windows-real/cpl/win11/device-manager-32.png",
        }
    }
}

/// Source that requested launching Device Manager.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DevMgmtLaunchSource {
    MmcSnapin,
    RunDialog,
    SysdmHardwareTab,
    Rundll32Execute,
}

/// Parsed launch parameters for `devmgmt.msc`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DevMgmtLaunchRequest {
    pub computer_name: String,
    pub source: DevMgmtLaunchSource,
    pub initial_view: DeviceViewMode,
    pub show_hidden_devices: bool,
}

impl DevMgmtLaunchRequest {
    /// Launch request produced when the user clicks `IDC_DEVMGR_START` in `sysdm.cpl`.
    pub fn from_sysdm_cpl(computer_name: &str) -> Self {
        Self {
            computer_name: computer_name.to_string(),
            source: DevMgmtLaunchSource::SysdmHardwareTab,
            initial_view: DeviceViewMode::DevicesByType,
            show_hidden_devices: false,
        }
    }
}

/// Parses Run dialog / shell command lines targeting `devmgmt.msc` or `devmgr.dll`.
pub fn parse_launch_command(cmd_line: &str, default_computer: &str) -> Option<DevMgmtLaunchRequest> {
    let trimmed = cmd_line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    if tokens.is_empty() {
        return None;
    }

    let first_lower = tokens[0].trim_matches('"').to_ascii_lowercase();
    let is_devmgmt_token = |tok: &str| {
        let clean = tok.trim_matches('"').to_ascii_lowercase();
        clean == "devmgmt.msc" || clean.ends_with("\\devmgmt.msc") || clean.ends_with("/devmgmt.msc")
    };

    let source = if is_devmgmt_token(tokens[0]) {
        DevMgmtLaunchSource::RunDialog
    } else if (first_lower == "mmc" || first_lower == "mmc.exe" || first_lower.ends_with("\\mmc.exe"))
        && tokens.iter().skip(1).any(|t| is_devmgmt_token(t))
    {
        DevMgmtLaunchSource::MmcSnapin
    } else if (first_lower == "rundll32"
        || first_lower == "rundll32.exe"
        || first_lower.ends_with("\\rundll32.exe"))
        && lower.contains("devmgr.dll")
        && lower.contains("devicemanager_execute")
    {
        DevMgmtLaunchSource::Rundll32Execute
    } else {
        return None;
    };

    let mut computer_name = default_computer.to_string();
    let mut show_hidden_devices = false;
    for tok in &tokens[1..] {
        let t_lower = tok.to_ascii_lowercase();
        if let Some(rest) = t_lower.strip_prefix("/computer=") {
            let raw = &tok[tok.len() - rest.len()..];
            let cleaned = raw.trim_matches('"').trim_start_matches('\\');
            if !cleaned.is_empty() {
                computer_name = cleaned.to_string();
            }
        } else if t_lower == "/showhidden" || t_lower == "/devmgr_show_nonpresent_devices" {
            show_hidden_devices = true;
        }
    }

    Some(DevMgmtLaunchRequest {
        computer_name,
        source,
        initial_view: DeviceViewMode::DevicesByType,
        show_hidden_devices,
    })
}

// ============================================================================
// 2. Win32 Messages, Notifications, Window Styles, and Resource Identifiers
// ============================================================================

// Win32 messages
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;

// Common control notification codes
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD; // -3
pub const NM_RCLICK: u32 = 0xFFFF_FFFB; // -5
pub const LVN_ITEMCHANGED: u32 = 0xFFFF_FF9B; // -101
pub const TVN_SELCHANGEDW: u32 = 0xFFFF_FE3E; // -450
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // -551
pub const CBN_SELCHANGE: u32 = 1;

// Standard button / dialog IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_APPLY: u32 = 0x3021;
pub const IDC_PROPSHEET_TAB: u32 = 0x3020;
pub const IDC_STATIC: u32 = 0xFFFF;

// Authentic RT_DIALOG resource IDs (devmgr/snapin/resource.h + setupapi/prompt.h)
pub const IDD_GENERAL_PAGE: u32 = 102;
pub const IDD_DEVGEN_PAGE: u32 = 103;
pub const IDD_DEVDRV_PAGE: u32 = 106;
pub const IDD_CLSGEN_PAGE: u32 = 108;
pub const IDD_DEVMGR: u32 = 109;
pub const IDD_DRIVERFILES: u32 = 110;
pub const IDD_REMOVE_DEVICE: u32 = 210;
pub const IDD_SCAN_PNP_HARDWARES: u32 = 328;
pub const IDD_DEVPOWER_PAGE: u32 = 330;
pub const IDD_DEVDETAILS_PAGE: u32 = 372;
pub const IDD_DEF_DEVRESOURCE_PROP: u32 = 2001;
pub const IDD_DEV_PROPSHEET_HOST: u32 = 1006;

// MMC host window child control IDs
pub const IDC_MMC_REBAR: u32 = 59419;
pub const IDC_MMC_TOOLBAR: u32 = 59392;
pub const IDC_MMC_TREEVIEW: u32 = 59648;
pub const IDC_MMC_STATUSBAR: u32 = 59393;

// General tab control IDs (IDD_DEVGEN_PAGE)
pub const IDC_DEVGEN_ICON: u32 = 218;
pub const IDC_DEVGEN_DESC: u32 = 219;
pub const IDC_DEVGEN_TYPE: u32 = 220;
pub const IDC_DEVGEN_MFG: u32 = 221;
pub const IDC_DEVGEN_STATUS: u32 = 223;
pub const IDC_DEVGEN_PROFILELIST: u32 = 225;
pub const IDC_DEVGEN_USAGETEXT: u32 = 246;
pub const IDC_DEVGEN_TROUBLESHOOTING: u32 = 309;
pub const IDC_DEVGEN_TITLE_TYPE: u32 = 349;
pub const IDC_DEVGEN_TITLE_MFG: u32 = 350;
pub const IDC_DEVGEN_STATUSGROUP: u32 = 352;
pub const IDC_DEVGEN_TITLE_LOCATION: u32 = 356;
pub const IDC_DEVGEN_LOCATION: u32 = 357;

// Driver tab control IDs (IDD_DEVDRV_PAGE)
pub const IDC_DEVDRV_ICON: u32 = 226;
pub const IDC_DEVDRV_DESC: u32 = 227;
pub const IDC_DEVDRV_CHANGEDRIVER: u32 = 380;
pub const IDC_DEVDRV_CHANGEDRIVER_TEXT: u32 = 381;
pub const IDC_DEVDRV_UNINSTALL: u32 = 382;
pub const IDC_DEVDRV_UNINSTALL_TEXT: u32 = 383;
pub const IDC_DEVDRV_TITLE_DRIVERPROVIDER: u32 = 384;
pub const IDC_DEVDRV_DRIVERPROVIDER: u32 = 385;
pub const IDC_DEVDRV_TITLE_DRIVERDATE: u32 = 386;
pub const IDC_DEVDRV_DRIVERDATE: u32 = 387;
pub const IDC_DEVDRV_TITLE_DRIVERVERSION: u32 = 388;
pub const IDC_DEVDRV_DRIVERVERSION: u32 = 389;
pub const IDC_DEVDRV_DETAILS: u32 = 390;
pub const IDC_DEVDRV_DETAILS_TEXT: u32 = 391;
pub const IDC_DEVDRV_TITLE_DRIVERSIGNER: u32 = 392;
pub const IDC_DEVDRV_DRIVERSIGNER: u32 = 393;
pub const IDC_DEVDRV_ROLLBACK: u32 = 394;
pub const IDC_DEVDRV_ROLLBACK_TEXT: u32 = 395;

// Driver File Details modal control IDs (IDD_DRIVERFILES)
pub const IDC_DRIVERFILES_FILELIST: u32 = 228;
pub const IDC_DRIVERFILES_PROVIDER: u32 = 229;
pub const IDC_DRIVERFILES_VERSION: u32 = 230;
pub const IDC_DRIVERFILES_COPYRIGHT: u32 = 231;
pub const IDC_DRIVERFILES_DIGITALSIGNER: u32 = 232;
pub const IDC_DRIVERFILES_ICON: u32 = 303;
pub const IDC_DRIVERFILES_DESC: u32 = 304;
pub const IDC_DRIVERFILES_FILES: u32 = 305;
pub const IDC_DRIVERFILES_TITLE_PROVIDER: u32 = 306;
pub const IDC_DRIVERFILES_TITLE_VERSION: u32 = 307;
pub const IDC_DRIVERFILES_TITLE_COPYRIGHT: u32 = 308;
pub const IDC_DRIVERFILES_TITLE_DIGITALSIGNER: u32 = 310;

// Details tab control IDs (IDD_DEVDETAILS_PAGE)
pub const IDC_DEVDETAILS_ICON: u32 = 373;
pub const IDC_DEVDETAILS_DESC: u32 = 374;
pub const IDC_DEVDETAILS_COMBO: u32 = 375;
pub const IDC_DEVDETAILS_LIST: u32 = 376;

// Resources tab control IDs (IDD_DEF_DEVRESOURCE_PROP, setupapi/prompt.h)
pub const IDC_DEVRES_ICON: u32 = 2002;
pub const IDC_DEVRES_DEVDESC: u32 = 2003;
pub const IDC_DEVRES_SETTINGSTATE: u32 = 2004;
pub const IDC_DEVRES_SETTINGSLIST: u32 = 2005;
pub const IDC_DEVRES_NOALLOCTEXT: u32 = 2006;
pub const IDC_DEVRES_NO_RESOURCES_TEXT: u32 = 2007;
pub const IDC_DEVRES_LCTEXT: u32 = 2008;
pub const IDC_DEVRES_LOGCONFIGLIST: u32 = 2009;
pub const IDC_DEVRES_CHANGE: u32 = 2010;
pub const IDC_DEVRES_USESYSSETTINGS: u32 = 2011;
pub const IDC_DEVRES_MFPARENT: u32 = 2012;
pub const IDC_DEVRES_MFPARENT_DESC: u32 = 2013;
pub const IDC_DEVRES_NO_CHANGE_TEXT: u32 = 2014;
pub const IDC_DEVRES_MAKEFORCED: u32 = 2015;
pub const IDC_DEVRES_CONFLICTDEVTEXT: u32 = 2017;
pub const IDC_DEVRES_CONFLICTINFOLIST: u32 = 2018;

// Confirm Device Removal modal control IDs (IDD_REMOVE_DEVICE)
pub const IDC_REMOVEDEV_ICON: u32 = 115;
pub const IDC_REMOVEDEV_DEVDESC: u32 = 116;
pub const IDC_REMOVEDEV_WARNING: u32 = 117;

// Menu & toolbar command IDs (devmgr/snapin/resource.h + mmc/amc.rc)
pub const IDM_REMOVE: u32 = 103;
pub const IDM_REFRESH: u32 = 104;
pub const IDM_PROPERTIES: u32 = 107;
pub const IDM_ENABLE: u32 = 111;
pub const IDM_DISABLE: u32 = 112;
pub const IDM_UPDATEDRIVER: u32 = 113;
pub const IDM_VIEW_DEVICESBYTYPE: u32 = 158;
pub const IDM_VIEW_DEVICESBYCONNECTION: u32 = 159;
pub const IDM_VIEW_RESOURCESBYTYPE: u32 = 160;
pub const IDM_VIEW_RESOURCESBYCONNECTION: u32 = 161;
pub const IDM_SHOW_ALL: u32 = 176;

pub const IDM_FILE_OPTIONS: u32 = 0xE108;
pub const IDM_FILE_EXIT: u32 = 0xE141;
pub const IDM_ACTION_ADD_LEGACY: u32 = 0x8020;
pub const IDM_ACTION_PRINT: u32 = 0xE107;
pub const IDM_VIEW_CUSTOMIZE: u32 = 0x8030;
pub const IDM_HELP_TOPICS: u32 = 0xE146;
pub const IDM_HELP_ABOUT_MMC: u32 = 0xE140;
pub const IDM_HELP_ABOUT_DEVMGR: u32 = 0x8040;

// Win32 window and control style flags
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_DISABLED: u32 = 0x0800_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_POPUP: u32 = 0x8000_0000;
const WS_OVERLAPPEDWINDOW: u32 = 0x00CF_0000;
const DS_3DLOOK: u32 = 0x0000_0004;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_CENTER: u32 = 0x0000_0800;

const SS_ICON: u32 = 0x0000_0003;
const SS_NOPREFIX: u32 = 0x0000_0080;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_GROUPBOX: u32 = 0x0000_0007;
const ES_MULTILINE: u32 = 0x0000_0004;
const ES_AUTOVSCROLL: u32 = 0x0000_0040;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const ES_READONLY: u32 = 0x0000_0800;
const CBS_DROPDOWNLIST: u32 = 0x0000_0003;
const LVS_REPORT: u32 = 0x0000_0001;
const LVS_SINGLESEL: u32 = 0x0000_0004;
const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;
const LVS_NOCOLUMNHEADER: u32 = 0x0000_4000;
const LVS_NOSORTHEADER: u32 = 0x0000_8000;
const TVS_HASBUTTONS: u32 = 0x0000_0001;
const TVS_HASLINES: u32 = 0x0000_0002;
const TVS_LINESATROOT: u32 = 0x0000_0004;
const TVS_SHOWSELALWAYS: u32 = 0x0000_0020;
const CCS_TOP: u32 = 0x0000_0001;
const CCS_BOTTOM: u32 = 0x0000_0003;
const TBSTYLE_FLAT: u32 = 0x0000_0800;
const SBARS_SIZEGRIP: u32 = 0x0000_0100;

// Menu item flags
pub const MF_STRING: u32 = 0x0000;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_SEPARATOR: u32 = 0x0800;

// Accelerator flags and virtual key codes
pub const FVIRTKEY: u16 = 0x01;
pub const FNOINVERT: u16 = 0x02;
pub const FSHIFT: u16 = 0x04;
pub const FCONTROL: u16 = 0x08;
pub const FALT: u16 = 0x10;

pub const VK_RETURN: u16 = 0x0D;
pub const VK_END: u16 = 0x23;
pub const VK_HOME: u16 = 0x24;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F1: u16 = 0x70;
pub const VK_F4: u16 = 0x73;
pub const VK_F5: u16 = 0x74;
pub const VK_P: u16 = 0x50;

// ============================================================================
// 3. Authentic Extracted PE RecompDialogSpec, RecompMenuItem, and RecompAccel
// ============================================================================

/// MMC Device Manager main console window layout (`IDD_DEVMGR`).
pub const MMC_DEVMGMT_FRAME_DIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DEVMGR,
    title: DEVMGR_TITLE,
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN | WS_VISIBLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 360,
    cy: 260,
    controls: &[
        RecompControlSpec {
            id: IDC_MMC_REBAR,
            class_name: "ReBarWindow32",
            text: "",
            style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN | CCS_TOP,
            ex_style: 0,
            x: 0,
            y: 0,
            cx: 360,
            cy: 18,
        },
        RecompControlSpec {
            id: IDC_MMC_TOOLBAR,
            class_name: "ToolbarWindow32",
            text: "Standard",
            style: WS_CHILD | WS_VISIBLE | TBSTYLE_FLAT | CCS_TOP,
            ex_style: 0,
            x: 2,
            y: 1,
            cx: 356,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_MMC_TREEVIEW,
            class_name: "SysTreeView32",
            text: "",
            style: WS_CHILD
                | WS_VISIBLE
                | WS_BORDER
                | WS_TABSTOP
                | TVS_HASBUTTONS
                | TVS_HASLINES
                | TVS_LINESATROOT
                | TVS_SHOWSELALWAYS,
            ex_style: 0x0000_0200,
            x: 2,
            y: 20,
            cx: 356,
            cy: 224,
        },
        RecompControlSpec {
            id: IDC_MMC_STATUSBAR,
            class_name: "msctls_statusbar32",
            text: "Ready",
            style: WS_CHILD | WS_VISIBLE | CCS_BOTTOM | SBARS_SIZEGRIP,
            ex_style: 0,
            x: 0,
            y: 246,
            cx: 360,
            cy: 14,
        },
    ],
};

/// PropertySheet host frame (`SysTabControl32` + OK/Cancel/Apply buttons).
pub const DEV_PROPSHEET_DIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DEV_PROPSHEET_HOST,
    title: "Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_3DLOOK | WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 266,
    cy: 256,
    controls: &[
        RecompControlSpec {
            id: IDC_PROPSHEET_TAB,
            class_name: "SysTabControl32",
            text: "General|Driver|Details|Resources",
            style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_TABSTOP,
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 252,
            cy: 224,
        },
        RecompControlSpec {
            id: IDOK,
            class_name: "BUTTON",
            text: "OK",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 101,
            y: 236,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "Cancel",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            ex_style: 0,
            x: 155,
            y: 236,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_APPLY,
            class_name: "BUTTON",
            text: "&Apply",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED,
            ex_style: 0,
            x: 209,
            y: 236,
            cx: 50,
            cy: 14,
        },
    ],
};

/// Authentic `IDD_DEVGEN_PAGE` (103) from `devmgr.rc`: General tab.
pub const DEVGEN_PAGE_DIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DEVGEN_PAGE,
    title: "General",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_DISABLED | WS_CAPTION,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: &[
        RecompControlSpec {
            id: IDC_DEVGEN_ICON,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE | SS_ICON,
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 20,
            cy: 20,
        },
        RecompControlSpec {
            id: IDC_DEVGEN_DESC,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 37,
            y: 9,
            cx: 174,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_DEVGEN_TITLE_TYPE,
            class_name: "STATIC",
            text: "Device type:",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 37,
            y: 39,
            cx: 60,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVGEN_TYPE,
            class_name: "EDIT",
            text: "",
            style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
            ex_style: 0,
            x: 100,
            y: 39,
            cx: 146,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_DEVGEN_TITLE_MFG,
            class_name: "STATIC",
            text: "Manufacturer:",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 37,
            y: 53,
            cx: 60,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVGEN_MFG,
            class_name: "EDIT",
            text: "",
            style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
            ex_style: 0,
            x: 100,
            y: 53,
            cx: 145,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_DEVGEN_TITLE_LOCATION,
            class_name: "STATIC",
            text: "Location:",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 37,
            y: 67,
            cx: 60,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVGEN_LOCATION,
            class_name: "EDIT",
            text: "",
            style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
            ex_style: 0,
            x: 100,
            y: 67,
            cx: 145,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_DEVGEN_STATUSGROUP,
            class_name: "BUTTON",
            text: "Device status",
            style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
            ex_style: 0,
            x: 7,
            y: 83,
            cx: 238,
            cy: 100,
        },
        RecompControlSpec {
            id: IDC_DEVGEN_STATUS,
            class_name: "EDIT",
            text: "",
            style: WS_CHILD | WS_VISIBLE | ES_MULTILINE | ES_AUTOVSCROLL | ES_READONLY | WS_VSCROLL,
            ex_style: 0,
            x: 14,
            y: 96,
            cx: 224,
            cy: 61,
        },
        RecompControlSpec {
            id: IDC_DEVGEN_TROUBLESHOOTING,
            class_name: "BUTTON",
            text: "&Troubleshoot...",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            ex_style: 0,
            x: 148,
            y: 163,
            cx: 90,
            cy: 15,
        },
        RecompControlSpec {
            id: IDC_DEVGEN_USAGETEXT,
            class_name: "STATIC",
            text: "&Device usage:",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 7,
            y: 188,
            cx: 222,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVGEN_PROFILELIST,
            class_name: "COMBOBOX",
            text: "",
            style: WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
            ex_style: 0,
            x: 7,
            y: 198,
            cx: 239,
            cy: 40,
        },
    ],
};

/// Authentic `IDD_DEVDRV_PAGE` (106) from `devmgr.rc`: Driver tab.
pub const DEVDRV_PAGE_DIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DEVDRV_PAGE,
    title: "Driver",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_DISABLED | WS_CAPTION,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: &[
        RecompControlSpec {
            id: IDC_DEVDRV_ICON,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE | SS_ICON,
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 21,
            cy: 20,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_DESC,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 37,
            y: 9,
            cx: 174,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_TITLE_DRIVERPROVIDER,
            class_name: "STATIC",
            text: "Driver Provider:",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 37,
            y: 39,
            cx: 55,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_DRIVERPROVIDER,
            class_name: "EDIT",
            text: "",
            style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
            ex_style: 0,
            x: 100,
            y: 39,
            cx: 150,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_TITLE_DRIVERDATE,
            class_name: "STATIC",
            text: "Driver Date:",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 37,
            y: 53,
            cx: 55,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_DRIVERDATE,
            class_name: "EDIT",
            text: "",
            style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
            ex_style: 0,
            x: 100,
            y: 53,
            cx: 150,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_TITLE_DRIVERVERSION,
            class_name: "STATIC",
            text: "Driver Version:",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 37,
            y: 67,
            cx: 55,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_DRIVERVERSION,
            class_name: "EDIT",
            text: "",
            style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
            ex_style: 0,
            x: 100,
            y: 67,
            cx: 150,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_TITLE_DRIVERSIGNER,
            class_name: "STATIC",
            text: "Digital Signer:",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 37,
            y: 81,
            cx: 55,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_DRIVERSIGNER,
            class_name: "EDIT",
            text: "",
            style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
            ex_style: 0,
            x: 100,
            y: 81,
            cx: 150,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_DETAILS,
            class_name: "BUTTON",
            text: "&Driver Details...",
            style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP,
            ex_style: 0,
            x: 7,
            y: 106,
            cx: 70,
            cy: 15,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_DETAILS_TEXT,
            class_name: "STATIC",
            text: "To view details about the driver files.",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 91,
            y: 110,
            cx: 154,
            cy: 17,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_CHANGEDRIVER,
            class_name: "BUTTON",
            text: "U&pdate Driver...",
            style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP,
            ex_style: 0,
            x: 7,
            y: 134,
            cx: 70,
            cy: 15,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_CHANGEDRIVER_TEXT,
            class_name: "STATIC",
            text: "To update the driver for this device.",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 91,
            y: 138,
            cx: 154,
            cy: 17,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_ROLLBACK,
            class_name: "BUTTON",
            text: "&Roll Back Driver",
            style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | WS_DISABLED,
            ex_style: 0,
            x: 7,
            y: 162,
            cx: 70,
            cy: 15,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_ROLLBACK_TEXT,
            class_name: "STATIC",
            text: "If the device fails after updating the driver, roll back to the previously installed driver.",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 91,
            y: 162,
            cx: 154,
            cy: 17,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_UNINSTALL,
            class_name: "BUTTON",
            text: "&Uninstall",
            style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP,
            ex_style: 0,
            x: 7,
            y: 190,
            cx: 70,
            cy: 15,
        },
        RecompControlSpec {
            id: IDC_DEVDRV_UNINSTALL_TEXT,
            class_name: "STATIC",
            text: "To uninstall the driver (Advanced).",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 91,
            y: 194,
            cx: 154,
            cy: 17,
        },
    ],
};

/// Authentic `IDD_DRIVERFILES` (110) from `devmgr.rc`: Driver File Details modal.
pub const DRIVERFILES_DIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DRIVERFILES,
    title: "Driver File Details",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_3DLOOK | WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 224,
    cy: 250,
    controls: &[
        RecompControlSpec {
            id: IDC_DRIVERFILES_ICON,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE | SS_ICON,
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 20,
            cy: 20,
        },
        RecompControlSpec {
            id: IDC_DRIVERFILES_DESC,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 37,
            y: 14,
            cx: 174,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_DRIVERFILES_FILES,
            class_name: "STATIC",
            text: "&Driver files:",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 7,
            y: 36,
            cx: 204,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DRIVERFILES_FILELIST,
            class_name: "SysListView32",
            text: "",
            style: WS_CHILD
                | WS_VISIBLE
                | LVS_REPORT
                | LVS_SINGLESEL
                | LVS_SHOWSELALWAYS
                | LVS_NOCOLUMNHEADER
                | LVS_NOSORTHEADER
                | WS_BORDER
                | WS_GROUP
                | WS_TABSTOP,
            ex_style: 0,
            x: 7,
            y: 46,
            cx: 209,
            cy: 80,
        },
        RecompControlSpec {
            id: IDC_DRIVERFILES_TITLE_PROVIDER,
            class_name: "STATIC",
            text: "Provider:",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 14,
            y: 134,
            cx: 50,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DRIVERFILES_PROVIDER,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 66,
            y: 134,
            cx: 155,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DRIVERFILES_TITLE_VERSION,
            class_name: "STATIC",
            text: "File version:",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 14,
            y: 150,
            cx: 50,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DRIVERFILES_VERSION,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 66,
            y: 150,
            cx: 155,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DRIVERFILES_TITLE_COPYRIGHT,
            class_name: "STATIC",
            text: "Copyright:",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 14,
            y: 166,
            cx: 50,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DRIVERFILES_COPYRIGHT,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 66,
            y: 166,
            cx: 155,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DRIVERFILES_TITLE_DIGITALSIGNER,
            class_name: "STATIC",
            text: "Digital Signer:",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 14,
            y: 182,
            cx: 50,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DRIVERFILES_DIGITALSIGNER,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 66,
            y: 182,
            cx: 155,
            cy: 8,
        },
        RecompControlSpec {
            id: IDOK,
            class_name: "BUTTON",
            text: "OK",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 167,
            y: 228,
            cx: 50,
            cy: 14,
        },
    ],
};

/// Authentic `IDD_DEVDETAILS_PAGE` (372) from `devmgr.rc`: Details tab.
pub const DEVDETAILS_PAGE_DIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DEVDETAILS_PAGE,
    title: "Details",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_DISABLED | WS_CAPTION,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: &[
        RecompControlSpec {
            id: IDC_DEVDETAILS_ICON,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE | SS_ICON,
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 21,
            cy: 20,
        },
        RecompControlSpec {
            id: IDC_DEVDETAILS_DESC,
            class_name: "STATIC",
            text: "Device description",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 37,
            y: 9,
            cx: 208,
            cy: 17,
        },
        RecompControlSpec {
            id: IDC_DEVDETAILS_COMBO,
            class_name: "COMBOBOX",
            text: "Device Instance Id",
            style: WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
            ex_style: 0,
            x: 7,
            y: 36,
            cx: 239,
            cy: 72,
        },
        RecompControlSpec {
            id: IDC_DEVDETAILS_LIST,
            class_name: "SysListView32",
            text: "",
            style: WS_CHILD
                | WS_VISIBLE
                | LVS_REPORT
                | LVS_NOCOLUMNHEADER
                | LVS_NOSORTHEADER
                | WS_BORDER
                | WS_TABSTOP,
            ex_style: 0,
            x: 7,
            y: 58,
            cx: 239,
            cy: 155,
        },
    ],
};

/// Authentic `IDD_DEF_DEVRESOURCE_PROP` (2001) from `setupapi/prompt.dlg`: Resources tab.
pub const DEVRES_PAGE_DIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DEF_DEVRESOURCE_PROP,
    title: "Resources",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_3DLOOK | WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: &[
        RecompControlSpec {
            id: IDC_DEVRES_ICON,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE | SS_ICON,
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 21,
            cy: 21,
        },
        RecompControlSpec {
            id: IDC_DEVRES_DEVDESC,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 37,
            y: 9,
            cx: 203,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_DEVRES_SETTINGSTATE,
            class_name: "STATIC",
            text: "&Resource settings:",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 7,
            y: 35,
            cx: 98,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVRES_SETTINGSLIST,
            class_name: "SysListView32",
            text: "",
            style: WS_CHILD
                | WS_VISIBLE
                | WS_BORDER
                | WS_TABSTOP
                | LVS_REPORT
                | LVS_SINGLESEL
                | LVS_SHOWSELALWAYS
                | LVS_NOSORTHEADER,
            ex_style: 0,
            x: 7,
            y: 46,
            cx: 238,
            cy: 48,
        },
        RecompControlSpec {
            id: IDC_DEVRES_LCTEXT,
            class_name: "STATIC",
            text: "Setting &based on:",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 7,
            y: 103,
            cx: 60,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVRES_LOGCONFIGLIST,
            class_name: "COMBOBOX",
            text: "Current configuration",
            style: WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP | WS_DISABLED,
            ex_style: 0,
            x: 68,
            y: 101,
            cx: 177,
            cy: 40,
        },
        RecompControlSpec {
            id: IDC_DEVRES_USESYSSETTINGS,
            class_name: "BUTTON",
            text: "&Use automatic settings",
            style: WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX | WS_TABSTOP,
            ex_style: 0,
            x: 68,
            y: 135,
            cx: 104,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_DEVRES_CHANGE,
            class_name: "BUTTON",
            text: "&Change Setting...",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED,
            ex_style: 0,
            x: 173,
            y: 133,
            cx: 72,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_DEVRES_CONFLICTDEVTEXT,
            class_name: "STATIC",
            text: "Conflicting device list:",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 7,
            y: 154,
            cx: 138,
            cy: 8,
        },
        RecompControlSpec {
            id: IDC_DEVRES_CONFLICTINFOLIST,
            class_name: "EDIT",
            text: NO_CONFLICTS_TEXT,
            style: WS_CHILD | WS_VISIBLE | ES_MULTILINE | ES_READONLY | WS_VSCROLL | WS_TABSTOP,
            ex_style: 0,
            x: 7,
            y: 165,
            cx: 238,
            cy: 46,
        },
    ],
};

/// Authentic `IDD_REMOVE_DEVICE` (210) from `devmgr.rc`: Confirm Device Removal modal.
pub const REMOVE_DEVICE_DIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_REMOVE_DEVICE,
    title: "Confirm Device Removal",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_3DLOOK | DS_CENTER | WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 224,
    cy: 121,
    controls: &[
        RecompControlSpec {
            id: IDC_REMOVEDEV_ICON,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE | SS_ICON,
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 20,
            cy: 20,
        },
        RecompControlSpec {
            id: IDC_REMOVEDEV_DEVDESC,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE | SS_NOPREFIX,
            ex_style: 0,
            x: 40,
            y: 9,
            cx: 174,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_REMOVEDEV_WARNING,
            class_name: "STATIC",
            text: "Warning: You are about to uninstall this device from your system.",
            style: WS_CHILD | WS_VISIBLE,
            ex_style: 0,
            x: 7,
            y: 37,
            cx: 204,
            cy: 50,
        },
        RecompControlSpec {
            id: IDOK,
            class_name: "BUTTON",
            text: "OK",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 110,
            y: 100,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "Cancel",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            ex_style: 0,
            x: 166,
            y: 100,
            cx: 50,
            cy: 14,
        },
    ],
};

/// Registry of all extracted `RecompDialogSpec` templates for `devmgmt.msc`.
pub const ALL_DIALOG_SPECS: &[&RecompDialogSpec] = &[
    &MMC_DEVMGMT_FRAME_DIALOG,
    &DEV_PROPSHEET_DIALOG,
    &DEVGEN_PAGE_DIALOG,
    &DEVDRV_PAGE_DIALOG,
    &DRIVERFILES_DIALOG,
    &DEVDETAILS_PAGE_DIALOG,
    &DEVRES_PAGE_DIALOG,
    &REMOVE_DEVICE_DIALOG,
];

pub fn dialog_spec_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOG_SPECS
        .iter()
        .copied()
        .find(|spec| spec.res_id == res_id)
}

/// Authentic MMC + `devmgr.dll` main menu bar (`RecompMenuItem` tree).
pub const DEVMGMT_MAIN_MENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: IDM_FILE_OPTIONS,
                flags: MF_STRING,
                text: "O&ptions...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FILE_EXIT,
                flags: MF_STRING,
                text: "E&xit",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Action",
        children: &[
            RecompMenuItem {
                id: IDM_UPDATEDRIVER,
                flags: MF_STRING,
                text: "&Update Driver...",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_DISABLE,
                flags: MF_STRING,
                text: "&Disable",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_ENABLE,
                flags: MF_STRING,
                text: "&Enable",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_REMOVE,
                flags: MF_STRING,
                text: "&Uninstall",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_REFRESH,
                flags: MF_STRING,
                text: "Scan for &hardware changes",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_ACTION_ADD_LEGACY,
                flags: MF_STRING,
                text: "Add &legacy hardware",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PROPERTIES,
                flags: MF_STRING,
                text: "P&roperties",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_ACTION_PRINT,
                flags: MF_STRING,
                text: "&Print...\tCtrl+P",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: &[
            RecompMenuItem {
                id: IDM_VIEW_DEVICESBYTYPE,
                flags: MF_STRING,
                text: "Devices by &type",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_VIEW_DEVICESBYCONNECTION,
                flags: MF_STRING,
                text: "Devices by &connection",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_VIEW_RESOURCESBYTYPE,
                flags: MF_STRING,
                text: "Resources by t&ype",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_VIEW_RESOURCESBYCONNECTION,
                flags: MF_STRING,
                text: "Resources by co&nnection",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_SHOW_ALL,
                flags: MF_STRING,
                text: "Show &hidden devices",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_VIEW_CUSTOMIZE,
                flags: MF_STRING,
                text: "Customi&ze...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Help",
        children: &[
            RecompMenuItem {
                id: IDM_HELP_TOPICS,
                flags: MF_STRING,
                text: "&Help Topics",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_HELP_ABOUT_MMC,
                flags: MF_STRING,
                text: "&About Microsoft Management Console...",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_HELP_ABOUT_DEVMGR,
                flags: MF_STRING,
                text: "A&bout Device Manager...",
                children: &[],
            },
        ],
    },
];

/// Authentic device right-click context menu.
pub const DEVMGMT_DEVICE_CONTEXT_MENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_UPDATEDRIVER,
        flags: MF_STRING,
        text: "&Update Driver...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DISABLE,
        flags: MF_STRING,
        text: "&Disable",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ENABLE,
        flags: MF_STRING,
        text: "&Enable",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REMOVE,
        flags: MF_STRING,
        text: "&Uninstall",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REFRESH,
        flags: MF_STRING,
        text: "Scan for &hardware changes",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROPERTIES,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
];

/// Authentic MMC + Device Manager accelerator table (`RT_ACCELERATOR`).
pub const DEVMGMT_ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FNOINVERT,
        key: VK_F5,
        cmd: IDM_REFRESH as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT | FNOINVERT,
        key: VK_RETURN,
        cmd: IDM_PROPERTIES as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FNOINVERT,
        key: VK_DELETE,
        cmd: IDM_REMOVE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FNOINVERT,
        key: VK_P,
        cmd: IDM_ACTION_PRINT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FNOINVERT,
        key: VK_F1,
        cmd: IDM_HELP_TOPICS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT | FNOINVERT,
        key: VK_F4,
        cmd: IDM_FILE_EXIT as u16,
    },
];

/// Toolbar button metadata for `IDC_MMC_TOOLBAR` (`ToolbarWindow32`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ToolbarButtonSpec {
    pub cmd_id: u32,
    pub label: &'static str,
    pub tooltip: &'static str,
}

pub const MMC_TOOLBAR_BUTTONS: &[ToolbarButtonSpec] = &[
    ToolbarButtonSpec {
        cmd_id: IDM_PROPERTIES,
        label: "Properties",
        tooltip: "Properties",
    },
    ToolbarButtonSpec {
        cmd_id: IDM_REFRESH,
        label: "Scan",
        tooltip: "Scan for hardware changes",
    },
    ToolbarButtonSpec {
        cmd_id: IDM_UPDATEDRIVER,
        label: "Update",
        tooltip: "Update Driver",
    },
    ToolbarButtonSpec {
        cmd_id: IDM_DISABLE,
        label: "Disable",
        tooltip: "Disable device",
    },
    ToolbarButtonSpec {
        cmd_id: IDM_ENABLE,
        label: "Enable",
        tooltip: "Enable device",
    },
    ToolbarButtonSpec {
        cmd_id: IDM_REMOVE,
        label: "Uninstall",
        tooltip: "Uninstall device",
    },
    ToolbarButtonSpec {
        cmd_id: IDM_HELP_TOPICS,
        label: "Help",
        tooltip: "Help",
    },
];

/// Live state of an MMC toolbar button.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ToolbarButtonState {
    pub cmd_id: u32,
    pub label: &'static str,
    pub enabled: bool,
}

// ============================================================================
// 4. Device Details Property Selector (`IDS_DETAILS_*`)
// ============================================================================

/// Authentic Device Manager Details tab property selector (`IDC_DEVDETAILS_COMBO`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DetailPropertyKind {
    DeviceInstanceId,
    HardwareIds,
    CompatibleIds,
    MatchingDeviceId,
    Service,
    Enumerator,
    Capabilities,
    DevnodeFlags,
    ConfigFlags,
    CurrentPowerState,
}

impl DetailPropertyKind {
    pub const ALL: [Self; 10] = [
        Self::DeviceInstanceId,
        Self::HardwareIds,
        Self::CompatibleIds,
        Self::MatchingDeviceId,
        Self::Service,
        Self::Enumerator,
        Self::Capabilities,
        Self::DevnodeFlags,
        Self::ConfigFlags,
        Self::CurrentPowerState,
    ];

    pub const fn resource_id(self) -> u32 {
        match self {
            Self::DeviceInstanceId => 500,
            Self::HardwareIds => 501,
            Self::CompatibleIds => 502,
            Self::MatchingDeviceId => 503,
            Self::Service => 504,
            Self::Enumerator => 505,
            Self::Capabilities => 506,
            Self::DevnodeFlags => 507,
            Self::ConfigFlags => 508,
            Self::CurrentPowerState => 521,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::DeviceInstanceId => "Device Instance Id",
            Self::HardwareIds => "Hardware Ids",
            Self::CompatibleIds => "Compatible Ids",
            Self::MatchingDeviceId => "Matching Device Id",
            Self::Service => "Service",
            Self::Enumerator => "Enumerator",
            Self::Capabilities => "Capabilities",
            Self::DevnodeFlags => "Devnode Status",
            Self::ConfigFlags => "Config Flags",
            Self::CurrentPowerState => "Current Power State",
        }
    }

    pub fn from_index(index: usize) -> Option<Self> {
        Self::ALL.get(index).copied()
    }

    /// Computes authentic property values for the given `DeviceNode`.
    pub fn evaluate(self, dev: &DeviceNode) -> Vec<String> {
        let enumerator = dev
            .instance_id
            .split('\\')
            .next()
            .unwrap_or("ROOT")
            .to_string();
        let hw_prefix = {
            let parts: Vec<&str> = dev.instance_id.split('\\').collect();
            if parts.len() >= 2 {
                format!("{}\\{}", parts[0], parts[1])
            } else {
                dev.instance_id.clone()
            }
        };

        match self {
            Self::DeviceInstanceId => vec![dev.instance_id.clone()],
            Self::HardwareIds => {
                let mut ids = vec![hw_prefix.clone()];
                if let Some(base) = hw_prefix.split("&SUBSYS_").next() {
                    if base != hw_prefix {
                        ids.push(base.to_string());
                    }
                }
                ids
            }
            Self::CompatibleIds => {
                let class_compat = match dev.class {
                    DeviceClass::DisplayAdapters => "PCI\\CC_030000",
                    DeviceClass::NetworkAdapters => "PCI\\CC_020000",
                    DeviceClass::SoundVideoAndGameControllers => "PCI\\CC_040300",
                    DeviceClass::DiskDrives => "GenDisk",
                    DeviceClass::Keyboards => "*PNP0303",
                    DeviceClass::MiceAndOtherPointingDevices => "*PNP0F13",
                    DeviceClass::Processors => "ACPI\\Processor",
                    DeviceClass::Computer => "DETECTEDInternal\\acpi_hal",
                };
                vec![class_compat.to_string()]
            }
            Self::MatchingDeviceId => vec![hw_prefix.to_ascii_lowercase()],
            Self::Service => {
                let svc = dev
                    .driver
                    .files
                    .first()
                    .and_then(|f| f.path.rsplit('\\').next())
                    .map(|fname| {
                        fname
                            .strip_suffix(".sys")
                            .or_else(|| fname.strip_suffix(".dll"))
                            .unwrap_or(fname)
                            .to_string()
                    })
                    .unwrap_or_else(|| "none".to_string());
                vec![svc]
            }
            Self::Enumerator => vec![enumerator],
            Self::Capabilities => {
                let mut caps = vec!["CM_DEVCAP_UNIQUEID".to_string()];
                if dev.class == DeviceClass::NetworkAdapters
                    || dev.class == DeviceClass::SoundVideoAndGameControllers
                {
                    caps.push("CM_DEVCAP_SILENTINSTALL".to_string());
                }
                caps
            }
            Self::DevnodeFlags => match dev.status {
                DeviceStatus::WorkingProperly => vec![
                    "DN_DRIVER_LOADED".to_string(),
                    "DN_STARTED".to_string(),
                    "DN_DISABLEABLE".to_string(),
                    "DN_NT_ENUMERATOR".to_string(),
                    "DN_NT_DRIVER".to_string(),
                ],
                DeviceStatus::Disabled => vec![
                    "DN_HAS_PROBLEM".to_string(),
                    "DN_DISABLEABLE".to_string(),
                    "DN_NT_ENUMERATOR".to_string(),
                    "DN_NT_DRIVER".to_string(),
                ],
                DeviceStatus::Problem(_) => vec![
                    "DN_HAS_PROBLEM".to_string(),
                    "DN_NT_ENUMERATOR".to_string(),
                ],
            },
            Self::ConfigFlags => match dev.status {
                DeviceStatus::Disabled => vec!["CONFIGFLAG_DISABLED".to_string()],
                DeviceStatus::WorkingProperly => vec!["00000000".to_string()],
                DeviceStatus::Problem(_) => vec!["CONFIGFLAG_FAILEDINSTALL".to_string()],
            },
            Self::CurrentPowerState => match dev.status {
                DeviceStatus::WorkingProperly => vec!["PowerDeviceD0".to_string()],
                DeviceStatus::Disabled | DeviceStatus::Problem(_) => {
                    vec!["PowerDeviceD3".to_string()]
                }
            },
        }
    }
}

// ============================================================================
// 5. Device Properties PropertySheet (`DlgProc` + Modal Sub-dialogs)
// ============================================================================

/// Active tab of the Device Properties PropertySheet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PropertyTab {
    General,
    Driver,
    Details,
    Resources,
}

impl PropertyTab {
    pub const ALL: [Self; 4] = [Self::General, Self::Driver, Self::Details, Self::Resources];

    pub const fn index(self) -> usize {
        match self {
            Self::General => 0,
            Self::Driver => 1,
            Self::Details => 2,
            Self::Resources => 3,
        }
    }

    pub const fn from_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(Self::General),
            1 => Some(Self::Driver),
            2 => Some(Self::Details),
            3 => Some(Self::Resources),
            _ => None,
        }
    }

    pub const fn title(self) -> &'static str {
        match self {
            Self::General => "General",
            Self::Driver => "Driver",
            Self::Details => "Details",
            Self::Resources => "Resources",
        }
    }
}

/// Action returned by `DevicePropertiesSheet::dlg_proc`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PropertySheetAction {
    None,
    TabChanged(PropertyTab),
    Applied,
    ClosedOk,
    ClosedCancel,
    OpenedDriverFiles,
    ClosedDriverFiles,
    UpdatedDriver { new_version: String },
    RolledBackDriver { version: String },
    PromptedUninstall,
    UninstalledDevice { device_name: String },
    TroubleshooterLaunched { device_name: String },
}

/// Live `IDD_DRIVERFILES` modal dialog.
#[derive(Clone, Debug)]
pub struct DriverFilesModal {
    pub tree: RecompDialogTree,
    pub files: Vec<DriverFileEntry>,
    pub selected_index: usize,
}

impl DriverFilesModal {
    pub fn open(device: &DeviceNode, base_hwnd: u32, base_units: DialogBaseUnits) -> Self {
        let mut tree = RecompDialogTree::from_spec(&DRIVERFILES_DIALOG, base_hwnd, base_units);
        tree.set_dlg_item_text(IDC_DRIVERFILES_DESC, device.name.clone());
        let files = device.driver.files.clone();
        let mut modal = Self {
            tree,
            files,
            selected_index: 0,
        };
        modal.sync_selected_file();
        modal
    }

    pub fn select_file(&mut self, index: usize) -> bool {
        if index >= self.files.len() {
            return false;
        }
        self.selected_index = index;
        self.sync_selected_file();
        true
    }

    fn sync_selected_file(&mut self) {
        let list_summary = self
            .files
            .iter()
            .map(|f| f.path.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        self.tree
            .set_dlg_item_text(IDC_DRIVERFILES_FILELIST, list_summary);

        if let Some(entry) = self.files.get(self.selected_index) {
            self.tree
                .set_dlg_item_text(IDC_DRIVERFILES_PROVIDER, entry.provider.clone());
            self.tree
                .set_dlg_item_text(IDC_DRIVERFILES_VERSION, entry.file_version.clone());
            self.tree
                .set_dlg_item_text(IDC_DRIVERFILES_COPYRIGHT, entry.copyright.clone());
            self.tree
                .set_dlg_item_text(IDC_DRIVERFILES_DIGITALSIGNER, entry.digital_signer.clone());
        } else {
            self.tree
                .set_dlg_item_text(IDC_DRIVERFILES_PROVIDER, "Not available");
            self.tree
                .set_dlg_item_text(IDC_DRIVERFILES_VERSION, "Not available");
            self.tree
                .set_dlg_item_text(IDC_DRIVERFILES_COPYRIGHT, "Not available");
            self.tree
                .set_dlg_item_text(IDC_DRIVERFILES_DIGITALSIGNER, "Not digitally signed");
        }
    }
}

/// Live `IDD_REMOVE_DEVICE` modal confirmation dialog.
#[derive(Clone, Debug)]
pub struct ConfirmRemoveModal {
    pub tree: RecompDialogTree,
    pub device_name: String,
}

impl ConfirmRemoveModal {
    pub fn open(device_name: &str, base_hwnd: u32, base_units: DialogBaseUnits) -> Self {
        let mut tree = RecompDialogTree::from_spec(&REMOVE_DEVICE_DIALOG, base_hwnd, base_units);
        tree.set_dlg_item_text(IDC_REMOVEDEV_DEVDESC, device_name);
        Self {
            tree,
            device_name: device_name.to_string(),
        }
    }
}

/// Live Device Properties PropertySheet with all 4 authentic `RecompDialogTree` tabs.
#[derive(Clone, Debug)]
pub struct DevicePropertiesSheet {
    pub device_name: String,
    pub active_tab: PropertyTab,
    pub base_units: DialogBaseUnits,
    pub sheet_tree: RecompDialogTree,
    pub general_tree: RecompDialogTree,
    pub driver_tree: RecompDialogTree,
    pub details_tree: RecompDialogTree,
    pub resources_tree: RecompDialogTree,
    pub pending_usage: DeviceUsage,
    pub dirty: bool,
    pub selected_detail_property: DetailPropertyKind,
    pub detail_values: Vec<String>,
    pub use_automatic_settings: bool,
    pub resource_rows: Vec<(String, String)>,
    pub selected_resource_index: Option<usize>,
    pub driver_files_modal: Option<DriverFilesModal>,
    pub confirm_remove_modal: Option<ConfirmRemoveModal>,
    pub driver_update_counter: u32,
}

impl DevicePropertiesSheet {
    pub fn open(device: &DeviceNode, base_hwnd: u32, base_units: DialogBaseUnits) -> Self {
        let mut sheet_tree =
            RecompDialogTree::from_spec(&DEV_PROPSHEET_DIALOG, base_hwnd, base_units);
        sheet_tree.title = format!("{} Properties", device.name);

        let general_tree =
            RecompDialogTree::from_spec(&DEVGEN_PAGE_DIALOG, base_hwnd + 0x100, base_units);
        let driver_tree =
            RecompDialogTree::from_spec(&DEVDRV_PAGE_DIALOG, base_hwnd + 0x200, base_units);
        let details_tree =
            RecompDialogTree::from_spec(&DEVDETAILS_PAGE_DIALOG, base_hwnd + 0x300, base_units);
        let resources_tree =
            RecompDialogTree::from_spec(&DEVRES_PAGE_DIALOG, base_hwnd + 0x400, base_units);

        let mut sheet = Self {
            device_name: device.name.clone(),
            active_tab: PropertyTab::General,
            base_units,
            sheet_tree,
            general_tree,
            driver_tree,
            details_tree,
            resources_tree,
            pending_usage: device.usage,
            dirty: false,
            selected_detail_property: DetailPropertyKind::DeviceInstanceId,
            detail_values: Vec::new(),
            use_automatic_settings: true,
            resource_rows: Vec::new(),
            selected_resource_index: None,
            driver_files_modal: None,
            confirm_remove_modal: None,
            driver_update_counter: 0,
        };
        sheet.sync_from_device(device);
        sheet
    }

    /// Synchronizes every control across all 4 tabs from the backing `DeviceNode`.
    pub fn sync_from_device(&mut self, device: &DeviceNode) {
        let gen_tab = device.general_tab();
        self.general_tree
            .set_dlg_item_text(IDC_DEVGEN_DESC, gen_tab.description);
        self.general_tree
            .set_dlg_item_text(IDC_DEVGEN_TYPE, gen_tab.device_type);
        self.general_tree
            .set_dlg_item_text(IDC_DEVGEN_MFG, gen_tab.manufacturer);
        self.general_tree
            .set_dlg_item_text(IDC_DEVGEN_LOCATION, gen_tab.location);
        self.general_tree
            .set_dlg_item_text(IDC_DEVGEN_STATUS, gen_tab.status_text);
        self.general_tree
            .set_dlg_item_text(IDC_DEVGEN_PROFILELIST, self.pending_usage.label());

        self.driver_tree
            .set_dlg_item_text(IDC_DEVDRV_DESC, device.name.clone());
        self.driver_tree
            .set_dlg_item_text(IDC_DEVDRV_DRIVERPROVIDER, device.driver.provider.clone());
        self.driver_tree
            .set_dlg_item_text(IDC_DEVDRV_DRIVERDATE, device.driver.date.clone());
        self.driver_tree
            .set_dlg_item_text(IDC_DEVDRV_DRIVERVERSION, device.driver.version.clone());
        self.driver_tree
            .set_dlg_item_text(IDC_DEVDRV_DRIVERSIGNER, device.driver.digital_signer.clone());
        set_control_enabled(
            &mut self.driver_tree,
            IDC_DEVDRV_ROLLBACK,
            device.driver.previous_version.is_some(),
        );

        self.details_tree
            .set_dlg_item_text(IDC_DEVDETAILS_DESC, device.name.clone());
        self.details_tree
            .set_dlg_item_text(IDC_DEVDETAILS_COMBO, self.selected_detail_property.label());
        self.detail_values = self.selected_detail_property.evaluate(device);
        self.details_tree
            .set_dlg_item_text(IDC_DEVDETAILS_LIST, self.detail_values.join("\n"));

        self.resources_tree
            .set_dlg_item_text(IDC_DEVRES_DEVDESC, device.name.clone());
        self.resource_rows = device
            .resources
            .entries
            .iter()
            .map(|r| (r.kind.label().to_string(), r.setting.clone()))
            .collect();
        if self.resource_rows.is_empty() {
            self.selected_resource_index = None;
            self.resources_tree.set_dlg_item_text(
                IDC_DEVRES_SETTINGSLIST,
                "This device isn't using any resources because it has no hardware allocation.",
            );
        } else {
            if self.selected_resource_index.is_none() {
                self.selected_resource_index = Some(0);
            }
            let formatted = self
                .resource_rows
                .iter()
                .map(|(k, v)| format!("{k}\t{v}"))
                .collect::<Vec<_>>()
                .join("\n");
            self.resources_tree
                .set_dlg_item_text(IDC_DEVRES_SETTINGSLIST, formatted);
        }
        self.resources_tree.set_dlg_item_text(
            IDC_DEVRES_CONFLICTINFOLIST,
            device.resources.conflict_summary(),
        );
        set_control_checked(
            &mut self.resources_tree,
            IDC_DEVRES_USESYSSETTINGS,
            self.use_automatic_settings,
        );
        set_control_enabled(
            &mut self.resources_tree,
            IDC_DEVRES_CHANGE,
            !self.use_automatic_settings && !self.resource_rows.is_empty(),
        );
        set_control_enabled(&mut self.sheet_tree, IDC_APPLY, self.dirty);
    }

    pub fn active_page_tree(&self) -> &RecompDialogTree {
        match self.active_tab {
            PropertyTab::General => &self.general_tree,
            PropertyTab::Driver => &self.driver_tree,
            PropertyTab::Details => &self.details_tree,
            PropertyTab::Resources => &self.resources_tree,
        }
    }

    /// Reassembled PropertySheet `DlgProc` handling all 4 tabs and modal sub-dialogs.
    pub fn dlg_proc(
        &mut self,
        msg: u32,
        wparam: u32,
        lparam: u32,
        manager: &mut DeviceManager,
    ) -> PropertySheetAction {
        // Route to active modal child first if one is open.
        if let Some(modal) = &mut self.driver_files_modal {
            match msg {
                WM_COMMAND if (wparam & 0xFFFF) == IDOK || (wparam & 0xFFFF) == IDCANCEL => {
                    self.driver_files_modal = None;
                    return PropertySheetAction::ClosedDriverFiles;
                }
                WM_NOTIFY if wparam == IDC_DRIVERFILES_FILELIST && (lparam >> 16) == 0 => {
                    modal.select_file(lparam as usize);
                    return PropertySheetAction::None;
                }
                _ => return PropertySheetAction::None,
            }
        }

        if let Some(confirm) = &self.confirm_remove_modal {
            let target_name = confirm.device_name.clone();
            match msg {
                WM_COMMAND if (wparam & 0xFFFF) == IDOK => {
                    self.confirm_remove_modal = None;
                    manager.devices.retain(|d| d.name != target_name);
                    return PropertySheetAction::UninstalledDevice {
                        device_name: target_name,
                    };
                }
                WM_COMMAND if (wparam & 0xFFFF) == IDCANCEL => {
                    self.confirm_remove_modal = None;
                    return PropertySheetAction::None;
                }
                _ => return PropertySheetAction::None,
            }
        }

        match msg {
            WM_INITDIALOG => {
                if let Some(dev) = manager.find_device(&self.device_name) {
                    let cloned = dev.clone();
                    self.sync_from_device(&cloned);
                }
                PropertySheetAction::None
            }
            WM_NOTIFY => {
                if wparam == IDC_PROPSHEET_TAB && lparam == TCN_SELCHANGE {
                    return PropertySheetAction::TabChanged(self.active_tab);
                }
                if wparam == IDC_PROPSHEET_TAB {
                    if let Some(tab) = PropertyTab::from_index(lparam as usize) {
                        self.active_tab = tab;
                        return PropertySheetAction::TabChanged(tab);
                    }
                }
                if wparam == IDC_DEVRES_SETTINGSLIST {
                    let idx = lparam as usize;
                    if idx < self.resource_rows.len() {
                        self.selected_resource_index = Some(idx);
                    }
                }
                PropertySheetAction::None
            }
            WM_COMMAND => {
                let ctrl_id = wparam & 0xFFFF;
                let notify_code = (wparam >> 16) & 0xFFFF;
                match ctrl_id {
                    IDOK => {
                        if self.dirty {
                            manager.set_device_usage(&self.device_name, self.pending_usage);
                            self.dirty = false;
                        }
                        if let Some(dev) = manager.find_device(&self.device_name) {
                            let cloned = dev.clone();
                            self.sync_from_device(&cloned);
                        }
                        PropertySheetAction::ClosedOk
                    }
                    IDCANCEL => {
                        self.dirty = false;
                        PropertySheetAction::ClosedCancel
                    }
                    IDC_APPLY => {
                        if self.dirty {
                            manager.set_device_usage(&self.device_name, self.pending_usage);
                            self.dirty = false;
                            if let Some(dev) = manager.find_device(&self.device_name) {
                                let cloned = dev.clone();
                                self.sync_from_device(&cloned);
                            }
                            return PropertySheetAction::Applied;
                        }
                        PropertySheetAction::None
                    }
                    IDC_DEVGEN_PROFILELIST if notify_code == CBN_SELCHANGE => {
                        let new_usage = match lparam {
                            0 => DeviceUsage::Enable,
                            _ => DeviceUsage::Disable,
                        };
                        if self.pending_usage != new_usage {
                            self.pending_usage = new_usage;
                            self.dirty = true;
                            self.general_tree.set_dlg_item_text(
                                IDC_DEVGEN_PROFILELIST,
                                self.pending_usage.label(),
                            );
                            set_control_enabled(&mut self.sheet_tree, IDC_APPLY, true);
                        }
                        PropertySheetAction::None
                    }
                    IDC_DEVGEN_TROUBLESHOOTING => PropertySheetAction::TroubleshooterLaunched {
                        device_name: self.device_name.clone(),
                    },
                    IDC_DEVDRV_DETAILS => {
                        if let Some(dev) = manager.find_device(&self.device_name) {
                            let modal = DriverFilesModal::open(
                                dev,
                                self.sheet_tree.root_hwnd + 0x500,
                                self.base_units,
                            );
                            self.driver_files_modal = Some(modal);
                            return PropertySheetAction::OpenedDriverFiles;
                        }
                        PropertySheetAction::None
                    }
                    IDC_DEVDRV_CHANGEDRIVER => {
                        self.driver_update_counter += 1;
                        let new_version = format!("5.1.2600.{}", 2000 + self.driver_update_counter);
                        if manager.update_driver(&self.device_name, &new_version, "12/14/2026") {
                            if let Some(dev) = manager.find_device(&self.device_name) {
                                let cloned = dev.clone();
                                self.sync_from_device(&cloned);
                            }
                            return PropertySheetAction::UpdatedDriver { new_version };
                        }
                        PropertySheetAction::None
                    }
                    IDC_DEVDRV_ROLLBACK => {
                        if manager.roll_back_driver(&self.device_name) {
                            if let Some(dev) = manager.find_device(&self.device_name) {
                                let cloned = dev.clone();
                                let version = cloned.driver.version.clone();
                                self.sync_from_device(&cloned);
                                return PropertySheetAction::RolledBackDriver { version };
                            }
                        }
                        PropertySheetAction::None
                    }
                    IDC_DEVDRV_UNINSTALL => {
                        self.confirm_remove_modal = Some(ConfirmRemoveModal::open(
                            &self.device_name,
                            self.sheet_tree.root_hwnd + 0x600,
                            self.base_units,
                        ));
                        PropertySheetAction::PromptedUninstall
                    }
                    IDC_DEVDETAILS_COMBO if notify_code == CBN_SELCHANGE => {
                        if let Some(prop) = DetailPropertyKind::from_index(lparam as usize) {
                            self.selected_detail_property = prop;
                            if let Some(dev) = manager.find_device(&self.device_name) {
                                let cloned = dev.clone();
                                self.sync_from_device(&cloned);
                            }
                        }
                        PropertySheetAction::None
                    }
                    IDC_DEVRES_USESYSSETTINGS => {
                        self.use_automatic_settings = !self.use_automatic_settings;
                        if let Some(dev) = manager.find_device(&self.device_name) {
                            let cloned = dev.clone();
                            self.sync_from_device(&cloned);
                        }
                        PropertySheetAction::None
                    }
                    _ => PropertySheetAction::None,
                }
            }
            _ => PropertySheetAction::None,
        }
    }
}

// ============================================================================
// 6. MMC SysTreeView32 Hierarchy and Live `DevMgmtConsole` (`WndProc`)
// ============================================================================

/// Kind of node in the Device Manager `SysTreeView32`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TreeNodeKind {
    ComputerRoot,
    DeviceClassGroup(DeviceClass),
    NonPnpGroup,
    BusNode(String),
    ResourceTypeGroup(ResourceKind),
    Device {
        instance_id: String,
        name: String,
        disabled: bool,
        problem_code: Option<u32>,
        hidden: bool,
    },
    ResourceAllocation {
        kind: ResourceKind,
        setting: String,
        device_name: String,
    },
}

/// Flattened `SysTreeView32` item in display order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeviceTreeItem {
    pub item_id: u32,
    pub key: String,
    pub parent_id: Option<u32>,
    pub depth: u8,
    pub label: String,
    pub kind: TreeNodeKind,
    pub expanded: bool,
    pub has_children: bool,
}

/// Result returned from `DevMgmtConsole::wnd_proc`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Unhandled,
    OpenedProperties(String),
    DeviceToggled { name: String, usage: DeviceUsage },
    DeviceUninstalled(String),
    DriverUpdated { name: String, version: String },
    HardwareScanned { device_count: usize },
    ViewModeChanged(DeviceViewMode),
    ShowHiddenToggled(bool),
    PrintReportGenerated(usize),
    Closed,
}

/// Authentic Non-Plug and Play Drivers shown when `View -> Show hidden devices` is checked.
fn default_hidden_devices() -> Vec<DeviceNode> {
    vec![
        DeviceNode {
            instance_id: "ROOT\\LEGACY_AFD\\0000".to_string(),
            class: DeviceClass::NetworkAdapters,
            name: "AFD Networking Support Environment".to_string(),
            manufacturer: "Microsoft".to_string(),
            location: "Non-Plug and Play Drivers".to_string(),
            status: DeviceStatus::WorkingProperly,
            usage: DeviceUsage::Enable,
            driver: DeviceDriverTab {
                provider: "Microsoft".to_string(),
                date: "7/1/2001".to_string(),
                version: "5.1.2600.1106".to_string(),
                digital_signer: "Microsoft Windows Publisher".to_string(),
                files: vec![DriverFileEntry {
                    path: "C:\\WINDOWS\\system32\\drivers\\afd.sys".to_string(),
                    provider: "Microsoft Corporation".to_string(),
                    file_version: "5.1.2600.1106".to_string(),
                    copyright: "Microsoft Corp.".to_string(),
                    digital_signer: "Microsoft Windows Publisher".to_string(),
                }],
                previous_version: None,
            },
            resources: DeviceResourcesTab {
                entries: Vec::new(),
                conflicts: Vec::new(),
            },
        },
        DeviceNode {
            instance_id: "ROOT\\LEGACY_BEEP\\0000".to_string(),
            class: DeviceClass::SoundVideoAndGameControllers,
            name: "Beep".to_string(),
            manufacturer: "Microsoft".to_string(),
            location: "Non-Plug and Play Drivers".to_string(),
            status: DeviceStatus::WorkingProperly,
            usage: DeviceUsage::Enable,
            driver: DeviceDriverTab {
                provider: "Microsoft".to_string(),
                date: "7/1/2001".to_string(),
                version: "5.1.2600.0".to_string(),
                digital_signer: "Microsoft Windows Publisher".to_string(),
                files: vec![DriverFileEntry {
                    path: "C:\\WINDOWS\\system32\\drivers\\beep.sys".to_string(),
                    provider: "Microsoft Corporation".to_string(),
                    file_version: "5.1.2600.0".to_string(),
                    copyright: "Microsoft Corp.".to_string(),
                    digital_signer: "Microsoft Windows Publisher".to_string(),
                }],
                previous_version: None,
            },
            resources: DeviceResourcesTab {
                entries: Vec::new(),
                conflicts: Vec::new(),
            },
        },
        DeviceNode {
            instance_id: "ROOT\\LEGACY_NULL\\0000".to_string(),
            class: DeviceClass::Computer,
            name: "Null".to_string(),
            manufacturer: "Microsoft".to_string(),
            location: "Non-Plug and Play Drivers".to_string(),
            status: DeviceStatus::WorkingProperly,
            usage: DeviceUsage::Enable,
            driver: DeviceDriverTab {
                provider: "Microsoft".to_string(),
                date: "7/1/2001".to_string(),
                version: "5.1.2600.0".to_string(),
                digital_signer: "Microsoft Windows Publisher".to_string(),
                files: vec![DriverFileEntry {
                    path: "C:\\WINDOWS\\system32\\drivers\\null.sys".to_string(),
                    provider: "Microsoft Corporation".to_string(),
                    file_version: "5.1.2600.0".to_string(),
                    copyright: "Microsoft Corp.".to_string(),
                    digital_signer: "Microsoft Windows Publisher".to_string(),
                }],
                previous_version: None,
            },
            resources: DeviceResourcesTab {
                entries: Vec::new(),
                conflicts: Vec::new(),
            },
        },
    ]
}

/// Live MMC `devmgmt.msc` console window with `ReBarWindow32`, `ToolbarWindow32`,
/// `SysTreeView32`, `msctls_statusbar32`, and child Device Properties PropertySheet.
#[derive(Clone, Debug)]
pub struct DevMgmtConsole {
    pub edition: WindowsEdition,
    pub manager: DeviceManager,
    pub hidden_devices: Vec<DeviceNode>,
    pub show_hidden_devices: bool,
    pub console_tree: RecompDialogTree,
    pub tree_items: Vec<DeviceTreeItem>,
    pub selected_item_id: Option<u32>,
    pub collapsed_keys: BTreeSet<String>,
    pub status_text: String,
    pub open_properties: Option<DevicePropertiesSheet>,
    pub scan_count: u32,
    pub last_print_report: Option<String>,
    pub closed: bool,
}

impl DevMgmtConsole {
    /// Instantiates a live Device Manager MMC window for the given computer and edition.
    pub fn new(computer_name: &str, edition: WindowsEdition, base_hwnd: u32) -> Self {
        let base_units = edition.dialog_base_units();
        let console_tree =
            RecompDialogTree::from_spec(&MMC_DEVMGMT_FRAME_DIALOG, base_hwnd, base_units);
        let manager = DeviceManager::new_vibeos_hardware(computer_name);
        let mut console = Self {
            edition,
            manager,
            hidden_devices: default_hidden_devices(),
            show_hidden_devices: false,
            console_tree,
            tree_items: Vec::new(),
            selected_item_id: None,
            collapsed_keys: BTreeSet::new(),
            status_text: String::new(),
            open_properties: None,
            scan_count: 0,
            last_print_report: None,
            closed: false,
        };
        console.rebuild_tree();
        console
    }

    /// Instantiates a live Device Manager window from a parsed launch request.
    pub fn from_launch_request(
        req: &DevMgmtLaunchRequest,
        edition: WindowsEdition,
        base_hwnd: u32,
    ) -> Self {
        let mut console = Self::new(&req.computer_name, edition, base_hwnd);
        console.manager.view_mode = req.initial_view;
        console.show_hidden_devices = req.show_hidden_devices;
        console.rebuild_tree();
        console
    }

    pub fn icon_path_16(&self) -> &'static str {
        self.edition.icon_path_16()
    }

    pub fn icon_path_32(&self) -> &'static str {
        self.edition.icon_path_32()
    }

    /// Returns the currently selected `SysTreeView32` item, if any.
    pub fn selected_item(&self) -> Option<&DeviceTreeItem> {
        let id = self.selected_item_id?;
        self.tree_items.iter().find(|item| item.item_id == id)
    }

    /// Returns the currently selected device name if a device node is selected.
    pub fn selected_device_name(&self) -> Option<&str> {
        match &self.selected_item()?.kind {
            TreeNodeKind::Device { name, .. } => Some(name.as_str()),
            _ => None,
        }
    }

    /// Finds a device across active and (when enabled) hidden devices.
    pub fn find_any_device(&self, name: &str) -> Option<&DeviceNode> {
        self.manager.find_device(name).or_else(|| {
            if self.show_hidden_devices {
                self.hidden_devices.iter().find(|d| d.name == name)
            } else {
                None
            }
        })
    }

    /// Computes live enabled states for every button on `IDC_MMC_TOOLBAR`.
    pub fn toolbar_button_states(&self) -> Vec<ToolbarButtonState> {
        let sel_dev = self
            .selected_device_name()
            .and_then(|name| self.find_any_device(name));
        MMC_TOOLBAR_BUTTONS
            .iter()
            .map(|btn| {
                let enabled = match btn.cmd_id {
                    IDM_REFRESH | IDM_HELP_TOPICS => true,
                    IDM_PROPERTIES | IDM_UPDATEDRIVER | IDM_REMOVE => sel_dev.is_some(),
                    IDM_DISABLE => sel_dev.is_some_and(|d| d.usage == DeviceUsage::Enable),
                    IDM_ENABLE => sel_dev.is_some_and(|d| d.usage == DeviceUsage::Disable),
                    _ => false,
                };
                ToolbarButtonState {
                    cmd_id: btn.cmd_id,
                    label: btn.label,
                    enabled,
                }
            })
            .collect()
    }

    /// Translates a keyboard shortcut through `DEVMGMT_ACCEL_TABLE` into `WM_COMMAND`.
    pub fn translate_accelerator(&mut self, vk: u16, ctrl: bool, alt: bool, shift: bool) -> bool {
        for accel in DEVMGMT_ACCEL_TABLE {
            let want_ctrl = (accel.virt & FCONTROL) != 0;
            let want_alt = (accel.virt & FALT) != 0;
            let want_shift = (accel.virt & FSHIFT) != 0;
            if accel.key == vk && want_ctrl == ctrl && want_alt == alt && want_shift == shift {
                self.wnd_proc(WM_COMMAND, accel.cmd as u32, 0);
                return true;
            }
        }
        false
    }

    /// Rebuilds the `SysTreeView32` hierarchy according to `view_mode` and `show_hidden_devices`.
    pub fn rebuild_tree(&mut self) {
        let prev_key = self.selected_item().map(|i| i.key.clone());
        let mut items: Vec<DeviceTreeItem> = Vec::new();
        let mut next_id: u32 = 1;

        let root_key = format!("root:{}", self.manager.computer_name);
        let root_expanded = !self.collapsed_keys.contains(&root_key);
        let root_id = next_id;
        next_id += 1;
        items.push(DeviceTreeItem {
            item_id: root_id,
            key: root_key,
            parent_id: None,
            depth: 0,
            label: self.manager.computer_name.clone(),
            kind: TreeNodeKind::ComputerRoot,
            expanded: root_expanded,
            has_children: true,
        });

        if root_expanded {
            match self.manager.view_mode {
                DeviceViewMode::DevicesByType => {
                    self.build_devices_by_type(&mut items, &mut next_id, root_id);
                }
                DeviceViewMode::DevicesByConnection => {
                    self.build_devices_by_connection(&mut items, &mut next_id, root_id);
                }
                DeviceViewMode::ResourcesByType => {
                    self.build_resources_by_type(&mut items, &mut next_id, root_id);
                }
                DeviceViewMode::ResourcesByConnection => {
                    self.build_resources_by_connection(&mut items, &mut next_id, root_id);
                }
            }
        }

        self.tree_items = items;
        self.selected_item_id = prev_key
            .and_then(|k| self.tree_items.iter().find(|i| i.key == k).map(|i| i.item_id))
            .or_else(|| self.tree_items.first().map(|i| i.item_id));

        self.sync_console_controls();
    }

    fn build_devices_by_type(
        &self,
        items: &mut Vec<DeviceTreeItem>,
        next_id: &mut u32,
        root_id: u32,
    ) {
        let by_class = self.manager.devices_by_class();
        for (class, devs) in by_class {
            let grp_key = format!("class:{}", class.display_name());
            let expanded = !self.collapsed_keys.contains(&grp_key);
            let grp_id = *next_id;
            *next_id += 1;
            items.push(DeviceTreeItem {
                item_id: grp_id,
                key: grp_key,
                parent_id: Some(root_id),
                depth: 1,
                label: class.display_name().to_string(),
                kind: TreeNodeKind::DeviceClassGroup(class),
                expanded,
                has_children: !devs.is_empty(),
            });

            if expanded {
                for dev in devs {
                    let dev_id = *next_id;
                    *next_id += 1;
                    items.push(make_device_tree_item(dev_id, grp_id, 2, dev, false));
                }
            }
        }

        if self.show_hidden_devices && !self.hidden_devices.is_empty() {
            let grp_key = "group:nonpnp".to_string();
            let expanded = !self.collapsed_keys.contains(&grp_key);
            let grp_id = *next_id;
            *next_id += 1;
            items.push(DeviceTreeItem {
                item_id: grp_id,
                key: grp_key,
                parent_id: Some(root_id),
                depth: 1,
                label: "Non-Plug and Play Drivers".to_string(),
                kind: TreeNodeKind::NonPnpGroup,
                expanded,
                has_children: true,
            });
            if expanded {
                for dev in &self.hidden_devices {
                    let dev_id = *next_id;
                    *next_id += 1;
                    items.push(make_device_tree_item(dev_id, grp_id, 2, dev, true));
                }
            }
        }
    }

    fn build_devices_by_connection(
        &self,
        items: &mut Vec<DeviceTreeItem>,
        next_id: &mut u32,
        root_id: u32,
    ) {
        let buses = ["PCI bus", "ACPI Bus", "IDE Channel", "Root Enumerator"];
        for bus_name in buses {
            let matching: Vec<&DeviceNode> = self
                .manager
                .devices
                .iter()
                .filter(|d| device_bus_group(d) == bus_name)
                .collect();
            if matching.is_empty() {
                continue;
            }
            let bus_key = format!("bus:{bus_name}");
            let expanded = !self.collapsed_keys.contains(&bus_key);
            let bus_id = *next_id;
            *next_id += 1;
            items.push(DeviceTreeItem {
                item_id: bus_id,
                key: bus_key,
                parent_id: Some(root_id),
                depth: 1,
                label: bus_name.to_string(),
                kind: TreeNodeKind::BusNode(bus_name.to_string()),
                expanded,
                has_children: true,
            });
            if expanded {
                for dev in matching {
                    let dev_id = *next_id;
                    *next_id += 1;
                    items.push(make_device_tree_item(dev_id, bus_id, 2, dev, false));
                }
            }
        }
    }

    fn build_resources_by_type(
        &self,
        items: &mut Vec<DeviceTreeItem>,
        next_id: &mut u32,
        root_id: u32,
    ) {
        let kinds = [
            (ResourceKind::Dma, "Direct memory access (DMA)"),
            (ResourceKind::IoRange, "Input/output (IO)"),
            (ResourceKind::Irq, "Interrupt request (IRQ)"),
            (ResourceKind::MemoryRange, "Memory"),
        ];
        for (kind, heading) in kinds {
            let mut entries: Vec<(&ResourceEntry, &DeviceNode)> = Vec::new();
            for dev in &self.manager.devices {
                for r in &dev.resources.entries {
                    if r.kind == kind {
                        entries.push((r, dev));
                    }
                }
            }
            entries.sort_by(|a, b| a.0.setting.cmp(&b.0.setting));

            let grp_key = format!("reskind:{heading}");
            let expanded = !self.collapsed_keys.contains(&grp_key);
            let grp_id = *next_id;
            *next_id += 1;
            items.push(DeviceTreeItem {
                item_id: grp_id,
                key: grp_key,
                parent_id: Some(root_id),
                depth: 1,
                label: heading.to_string(),
                kind: TreeNodeKind::ResourceTypeGroup(kind),
                expanded,
                has_children: !entries.is_empty(),
            });
            if expanded {
                for (res, dev) in entries {
                    let item_id = *next_id;
                    *next_id += 1;
                    items.push(DeviceTreeItem {
                        item_id,
                        key: format!("res:{}:{}:{}", kind.label(), res.setting, dev.instance_id),
                        parent_id: Some(grp_id),
                        depth: 2,
                        label: format!("[{}] {}", res.setting, dev.name),
                        kind: TreeNodeKind::ResourceAllocation {
                            kind,
                            setting: res.setting.clone(),
                            device_name: dev.name.clone(),
                        },
                        expanded: false,
                        has_children: false,
                    });
                }
            }
        }
    }

    fn build_resources_by_connection(
        &self,
        items: &mut Vec<DeviceTreeItem>,
        next_id: &mut u32,
        root_id: u32,
    ) {
        for dev in &self.manager.devices {
            if dev.resources.entries.is_empty() {
                continue;
            }
            let dev_key = format!("resdev:{}", dev.instance_id);
            let expanded = !self.collapsed_keys.contains(&dev_key);
            let dev_id = *next_id;
            *next_id += 1;
            items.push(DeviceTreeItem {
                item_id: dev_id,
                key: dev_key,
                parent_id: Some(root_id),
                depth: 1,
                label: dev.name.clone(),
                kind: TreeNodeKind::Device {
                    instance_id: dev.instance_id.clone(),
                    name: dev.name.clone(),
                    disabled: dev.status == DeviceStatus::Disabled,
                    problem_code: match dev.status {
                        DeviceStatus::Problem(c) => Some(c),
                        _ => None,
                    },
                    hidden: false,
                },
                expanded,
                has_children: true,
            });
            if expanded {
                for res in &dev.resources.entries {
                    let res_id = *next_id;
                    *next_id += 1;
                    items.push(DeviceTreeItem {
                        item_id: res_id,
                        key: format!("resconn:{}:{}:{}", dev.instance_id, res.kind.label(), res.setting),
                        parent_id: Some(dev_id),
                        depth: 2,
                        label: format!("{}: {}", res.kind.label(), res.setting),
                        kind: TreeNodeKind::ResourceAllocation {
                            kind: res.kind,
                            setting: res.setting.clone(),
                            device_name: dev.name.clone(),
                        },
                        expanded: false,
                        has_children: false,
                    });
                }
            }
        }
    }

    fn sync_console_controls(&mut self) {
        let tree_preview = self
            .tree_items
            .iter()
            .map(|item| {
                let indent = "  ".repeat(item.depth as usize);
                let marker = if item.has_children {
                    if item.expanded {
                        "-"
                    } else {
                        "+"
                    }
                } else {
                    " "
                };
                format!("{indent}{marker} {}", item.label)
            })
            .collect::<Vec<_>>()
            .join("\n");
        self.console_tree
            .set_dlg_item_text(IDC_MMC_TREEVIEW, tree_preview);

        let status = match self.selected_item() {
            Some(item) => match &item.kind {
                TreeNodeKind::ComputerRoot => format!(
                    "{} - {} devices ({})",
                    self.manager.computer_name,
                    self.manager.devices.len(),
                    view_mode_label(self.manager.view_mode)
                ),
                TreeNodeKind::Device { name, disabled, .. } => {
                    if *disabled {
                        format!("{name} (Disabled)")
                    } else {
                        format!("{name} - Working properly")
                    }
                }
                _ => item.label.clone(),
            },
            None => "Ready".to_string(),
        };
        self.status_text = status.clone();
        self.console_tree
            .set_dlg_item_text(IDC_MMC_STATUSBAR, status);
    }

    /// Generates an authentic System Summary report for `IDM_ACTION_PRINT`.
    pub fn generate_system_summary_report(&self) -> String {
        let mut out = String::new();
        out.push_str(&format!(
            "Device Manager System Summary - {}\n",
            self.manager.computer_name
        ));
        out.push_str(&format!(
            "View: {}\n",
            view_mode_label(self.manager.view_mode)
        ));
        for (class, devs) in self.manager.devices_by_class() {
            out.push_str(&format!("\n[{}]\n", class.display_name()));
            for dev in devs {
                out.push_str(&format!(
                    "  {} | Driver {} ({}) | {}\n",
                    dev.name,
                    dev.driver.version,
                    dev.driver.date,
                    dev.status.description()
                ));
            }
        }
        out
    }

    /// Reassembled MMC Device Manager `WndProc`.
    pub fn wnd_proc(&mut self, msg: u32, wparam: u32, lparam: u32) -> WndProcResult {
        match msg {
            WM_CREATE | WM_INITDIALOG => {
                self.rebuild_tree();
                WndProcResult::Handled
            }
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i32;
                if width > 0 && height > 0 {
                    self.console_tree.client_size = PxRect {
                        x: 0,
                        y: 0,
                        w: width,
                        h: height,
                    };
                    let rebar_h = 28;
                    let status_h = 22;
                    let tree_h = (height - rebar_h - status_h).max(20);
                    for child in &mut self.console_tree.children {
                        match child.control_id {
                            IDC_MMC_REBAR => {
                                child.rect = PxRect {
                                    x: 0,
                                    y: 0,
                                    w: width,
                                    h: rebar_h,
                                };
                            }
                            IDC_MMC_TOOLBAR => {
                                child.rect = PxRect {
                                    x: 2,
                                    y: 2,
                                    w: (width - 4).max(1),
                                    h: rebar_h - 4,
                                };
                            }
                            IDC_MMC_TREEVIEW => {
                                child.rect = PxRect {
                                    x: 2,
                                    y: rebar_h + 2,
                                    w: (width - 4).max(1),
                                    h: (tree_h - 4).max(16),
                                };
                            }
                            IDC_MMC_STATUSBAR => {
                                child.rect = PxRect {
                                    x: 0,
                                    y: height - status_h,
                                    w: width,
                                    h: status_h,
                                };
                            }
                            _ => {}
                        }
                    }
                }
                WndProcResult::Handled
            }
            WM_NOTIFY => {
                if wparam == IDC_MMC_TREEVIEW {
                    let code = lparam >> 16;
                    let target_id = lparam & 0xFFFF;
                    if code == (TVN_SELCHANGEDW & 0xFFFF) || code == 0 {
                        if self.tree_items.iter().any(|i| i.item_id == target_id) {
                            self.selected_item_id = Some(target_id);
                            self.sync_console_controls();
                            return WndProcResult::Handled;
                        }
                    } else if code == (NM_DBLCLK & 0xFFFF) {
                        if let Some(item) =
                            self.tree_items.iter().find(|i| i.item_id == target_id).cloned()
                        {
                            self.selected_item_id = Some(target_id);
                            if item.has_children {
                                if self.collapsed_keys.contains(&item.key) {
                                    self.collapsed_keys.remove(&item.key);
                                } else {
                                    self.collapsed_keys.insert(item.key.clone());
                                }
                                self.rebuild_tree();
                                return WndProcResult::Handled;
                            }
                            if let TreeNodeKind::Device { name, .. } = item.kind {
                                return self.open_device_properties(&name);
                            }
                        }
                    }
                }
                WndProcResult::Unhandled
            }
            WM_LBUTTONDOWN => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.wm_lbuttondown(x, y)
            }
            WM_LBUTTONDBLCLK => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.wm_lbuttondblclk(x, y)
            }
            WM_KEYDOWN => self.wm_keydown((wparam & 0xFFFF) as u16),
            WM_COMMAND => {
                let cmd_id = wparam & 0xFFFF;
                match cmd_id {
                    IDM_HELP_TOPICS => {
                        self.status_text =
                            "Device Manager Help - Use Action menu or toolbar to manage devices."
                                .to_string();
                        self.console_tree
                            .set_dlg_item_text(IDC_MMC_STATUSBAR, self.status_text.clone());
                        WndProcResult::Handled
                    }
                    IDM_VIEW_DEVICESBYTYPE => {
                        self.manager.view_mode = DeviceViewMode::DevicesByType;
                        self.rebuild_tree();
                        WndProcResult::ViewModeChanged(DeviceViewMode::DevicesByType)
                    }
                    IDM_VIEW_DEVICESBYCONNECTION => {
                        self.manager.view_mode = DeviceViewMode::DevicesByConnection;
                        self.rebuild_tree();
                        WndProcResult::ViewModeChanged(DeviceViewMode::DevicesByConnection)
                    }
                    IDM_VIEW_RESOURCESBYTYPE => {
                        self.manager.view_mode = DeviceViewMode::ResourcesByType;
                        self.rebuild_tree();
                        WndProcResult::ViewModeChanged(DeviceViewMode::ResourcesByType)
                    }
                    IDM_VIEW_RESOURCESBYCONNECTION => {
                        self.manager.view_mode = DeviceViewMode::ResourcesByConnection;
                        self.rebuild_tree();
                        WndProcResult::ViewModeChanged(DeviceViewMode::ResourcesByConnection)
                    }
                    IDM_SHOW_ALL => {
                        self.show_hidden_devices = !self.show_hidden_devices;
                        self.rebuild_tree();
                        WndProcResult::ShowHiddenToggled(self.show_hidden_devices)
                    }
                    IDM_REFRESH => {
                        self.scan_count += 1;
                        self.rebuild_tree();
                        WndProcResult::HardwareScanned {
                            device_count: self.manager.devices.len(),
                        }
                    }
                    IDM_PROPERTIES => {
                        if let Some(name) = self.selected_device_name().map(str::to_string) {
                            self.open_device_properties(&name)
                        } else {
                            WndProcResult::Unhandled
                        }
                    }
                    IDM_DISABLE => {
                        if let Some(name) = self.selected_device_name().map(str::to_string) {
                            if self.manager.set_device_usage(&name, DeviceUsage::Disable) {
                                self.rebuild_tree();
                                return WndProcResult::DeviceToggled {
                                    name,
                                    usage: DeviceUsage::Disable,
                                };
                            }
                        }
                        WndProcResult::Unhandled
                    }
                    IDM_ENABLE => {
                        if let Some(name) = self.selected_device_name().map(str::to_string) {
                            if self.manager.set_device_usage(&name, DeviceUsage::Enable) {
                                self.rebuild_tree();
                                return WndProcResult::DeviceToggled {
                                    name,
                                    usage: DeviceUsage::Enable,
                                };
                            }
                        }
                        WndProcResult::Unhandled
                    }
                    IDM_UPDATEDRIVER => {
                        if let Some(name) = self.selected_device_name().map(str::to_string) {
                            let new_version = format!("5.1.2600.{}", 3000 + self.scan_count + 1);
                            if self
                                .manager
                                .update_driver(&name, &new_version, "12/14/2026")
                            {
                                self.rebuild_tree();
                                return WndProcResult::DriverUpdated {
                                    name,
                                    version: new_version,
                                };
                            }
                        }
                        WndProcResult::Unhandled
                    }
                    IDM_REMOVE => {
                        if let Some(name) = self.selected_device_name().map(str::to_string) {
                            let before = self.manager.devices.len();
                            self.manager.devices.retain(|d| d.name != name);
                            if self.manager.devices.len() < before {
                                if self
                                    .open_properties
                                    .as_ref()
                                    .is_some_and(|p| p.device_name == name)
                                {
                                    self.open_properties = None;
                                }
                                self.rebuild_tree();
                                return WndProcResult::DeviceUninstalled(name);
                            }
                        }
                        WndProcResult::Unhandled
                    }
                    IDM_ACTION_PRINT => {
                        let report = self.generate_system_summary_report();
                        let len = report.len();
                        self.last_print_report = Some(report);
                        WndProcResult::PrintReportGenerated(len)
                    }
                    IDM_FILE_EXIT => {
                        self.closed = true;
                        WndProcResult::Closed
                    }
                    _ => WndProcResult::Unhandled,
                }
            }
            WM_CLOSE | WM_DESTROY => {
                self.closed = true;
                WndProcResult::Closed
            }
            _ => WndProcResult::Unhandled,
        }
    }

    /// Dispatches a message to the currently open Device Properties PropertySheet.
    pub fn dispatch_properties_dlg(
        &mut self,
        msg: u32,
        wparam: u32,
        lparam: u32,
    ) -> Option<PropertySheetAction> {
        let mut sheet = self.open_properties.take()?;
        let action = sheet.dlg_proc(msg, wparam, lparam, &mut self.manager);
        let close_sheet = matches!(
            action,
            PropertySheetAction::ClosedOk
                | PropertySheetAction::ClosedCancel
                | PropertySheetAction::UninstalledDevice { .. }
        );
        if !close_sheet {
            self.open_properties = Some(sheet);
        }
        if matches!(
            action,
            PropertySheetAction::Applied
                | PropertySheetAction::ClosedOk
                | PropertySheetAction::UpdatedDriver { .. }
                | PropertySheetAction::RolledBackDriver { .. }
                | PropertySheetAction::UninstalledDevice { .. }
        ) {
            self.rebuild_tree();
        }
        Some(action)
    }

    /// Selects a tree item by device name and sends `TVN_SELCHANGEDW`.
    pub fn select_device_by_name(&mut self, name: &str) -> bool {
        let found = self.tree_items.iter().find_map(|item| match &item.kind {
            TreeNodeKind::Device { name: n, .. } if n == name => Some(item.item_id),
            _ => None,
        });
        if let Some(id) = found {
            self.wnd_proc(WM_NOTIFY, IDC_MMC_TREEVIEW, id);
            true
        } else {
            false
        }
    }

    /// Computes the pixel rectangles for each toolbar button on `IDC_MMC_TOOLBAR`.
    pub fn toolbar_button_rects(&self) -> Vec<(ToolbarButtonState, PxRect)> {
        let Some(tb) = self
            .console_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_MMC_TOOLBAR)
        else {
            return Vec::new();
        };
        let states = self.toolbar_button_states();
        let mut out = Vec::with_capacity(states.len());
        let mut cursor_x = tb.rect.x + 3;
        let btn_y = tb.rect.y + 2;
        let btn_h = (tb.rect.h - 4).max(16);
        let max_x = tb.rect.x + tb.rect.w - 2;
        for st in states {
            let btn_w = ((st.label.len() as i32) * 6 + 12).clamp(38, 72);
            if cursor_x + btn_w > max_x {
                break;
            }
            out.push((
                st,
                PxRect {
                    x: cursor_x,
                    y: btn_y,
                    w: btn_w,
                    h: btn_h,
                },
            ));
            cursor_x += btn_w + 3;
        }
        out
    }

    /// Computes `(item_id, row_rect, toggle_box_rect)` for every visible row in `IDC_MMC_TREEVIEW`.
    pub fn tree_row_rects(&self) -> Vec<(u32, PxRect, PxRect)> {
        let Some(tv) = self
            .console_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_MMC_TREEVIEW)
        else {
            return Vec::new();
        };
        let row_h = 18;
        let mut out = Vec::with_capacity(self.tree_items.len());
        for (idx, item) in self.tree_items.iter().enumerate() {
            let ry = tv.rect.y + 3 + (idx as i32) * row_h;
            if ry + row_h > tv.rect.y + tv.rect.h - 2 {
                break;
            }
            let indent = (item.depth as i32) * 16;
            let row_rect = PxRect {
                x: tv.rect.x + 2,
                y: ry,
                w: (tv.rect.w - 4).max(1),
                h: row_h,
            };
            let toggle_rect = PxRect {
                x: tv.rect.x + 6 + indent,
                y: ry + 4,
                w: 9,
                h: 9,
            };
            out.push((item.item_id, row_rect, toggle_rect));
        }
        out
    }

    /// Handles left mouse click on toolbar buttons, tree +/- toggle boxes, and tree rows.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32) -> WndProcResult {
        for (btn, rect) in self.toolbar_button_rects() {
            if rect.contains(x, y) {
                if btn.enabled {
                    return self.wnd_proc(WM_COMMAND, btn.cmd_id, 0);
                }
                return WndProcResult::Handled;
            }
        }

        for (item_id, row_rect, toggle_rect) in self.tree_row_rects() {
            if row_rect.contains(x, y) {
                let item = self
                    .tree_items
                    .iter()
                    .find(|i| i.item_id == item_id)
                    .cloned();
                if let Some(item) = item {
                    self.selected_item_id = Some(item_id);
                    let expanded_hit = PxRect {
                        x: toggle_rect.x - 2,
                        y: toggle_rect.y - 2,
                        w: toggle_rect.w + 4,
                        h: toggle_rect.h + 4,
                    };
                    if item.has_children && expanded_hit.contains(x, y) {
                        if self.collapsed_keys.contains(&item.key) {
                            self.collapsed_keys.remove(&item.key);
                        } else {
                            self.collapsed_keys.insert(item.key);
                        }
                        self.rebuild_tree();
                    } else {
                        self.sync_console_controls();
                    }
                    return WndProcResult::Handled;
                }
            }
        }

        WndProcResult::Unhandled
    }

    /// Handles double-click on a tree row (toggles group expand/collapse or opens device Properties).
    pub fn wm_lbuttondblclk(&mut self, x: i32, y: i32) -> WndProcResult {
        for (item_id, row_rect, _) in self.tree_row_rects() {
            if row_rect.contains(x, y) {
                let lparam = ((NM_DBLCLK & 0xFFFF) << 16) | (item_id & 0xFFFF);
                return self.wnd_proc(WM_NOTIFY, IDC_MMC_TREEVIEW, lparam);
            }
        }
        self.wm_lbuttondown(x, y)
    }

    /// Handles keyboard navigation and actions in `SysTreeView32`.
    pub fn wm_keydown(&mut self, vk: u16) -> WndProcResult {
        let cur_idx = self
            .selected_item_id
            .and_then(|id| self.tree_items.iter().position(|i| i.item_id == id));

        match vk {
            VK_UP => {
                if let Some(idx) = cur_idx {
                    if idx > 0 {
                        self.selected_item_id = Some(self.tree_items[idx - 1].item_id);
                        self.sync_console_controls();
                    }
                }
                WndProcResult::Handled
            }
            VK_DOWN => {
                if let Some(idx) = cur_idx {
                    if idx + 1 < self.tree_items.len() {
                        self.selected_item_id = Some(self.tree_items[idx + 1].item_id);
                        self.sync_console_controls();
                    }
                }
                WndProcResult::Handled
            }
            VK_HOME => {
                if let Some(first) = self.tree_items.first() {
                    self.selected_item_id = Some(first.item_id);
                    self.sync_console_controls();
                }
                WndProcResult::Handled
            }
            VK_END => {
                if let Some(last) = self.tree_items.last() {
                    self.selected_item_id = Some(last.item_id);
                    self.sync_console_controls();
                }
                WndProcResult::Handled
            }
            VK_LEFT => {
                if let Some(item) = self.selected_item().cloned() {
                    if item.has_children && item.expanded {
                        self.collapsed_keys.insert(item.key);
                        self.rebuild_tree();
                    } else if let Some(pid) = item.parent_id {
                        self.selected_item_id = Some(pid);
                        self.sync_console_controls();
                    }
                }
                WndProcResult::Handled
            }
            VK_RIGHT => {
                if let Some(idx) = cur_idx {
                    let item = self.tree_items[idx].clone();
                    if item.has_children {
                        if !item.expanded {
                            self.collapsed_keys.remove(&item.key);
                            self.rebuild_tree();
                        } else if idx + 1 < self.tree_items.len() {
                            self.selected_item_id = Some(self.tree_items[idx + 1].item_id);
                            self.sync_console_controls();
                        }
                    }
                }
                WndProcResult::Handled
            }
            VK_RETURN => {
                if let Some(item) = self.selected_item().cloned() {
                    if item.has_children {
                        if self.collapsed_keys.contains(&item.key) {
                            self.collapsed_keys.remove(&item.key);
                        } else {
                            self.collapsed_keys.insert(item.key);
                        }
                        self.rebuild_tree();
                        return WndProcResult::Handled;
                    }
                    if let TreeNodeKind::Device { name, .. } = item.kind {
                        return self.open_device_properties(&name);
                    }
                }
                WndProcResult::Handled
            }
            VK_F5 => self.wnd_proc(WM_COMMAND, IDM_REFRESH, 0),
            VK_DELETE => self.wnd_proc(WM_COMMAND, IDM_REMOVE, 0),
            VK_F1 => self.wnd_proc(WM_COMMAND, IDM_HELP_TOPICS, 0),
            _ => WndProcResult::Unhandled,
        }
    }

    /// Renders the live MMC console window with toolbar buttons, `SysTreeView32` hierarchy,
    /// and status bar via `draw_text_rgba32`.
    pub fn render_console_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = self
            .console_tree
            .render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        let w = width as usize;
        let h = height as usize;

        // 1. Rebar / Toolbar strip and live action buttons
        if let Some(tb) = self
            .console_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_MMC_TOOLBAR)
        {
            devmgmt_fill_rect(&mut buf, w, h, tb.rect, [0xEC, 0xE9, 0xD8, 0xFF]);
            devmgmt_stroke_rect(&mut buf, w, h, tb.rect, [0xAC, 0xA8, 0x99, 0xFF]);
            for (btn, rect) in self.toolbar_button_rects() {
                let bg = if btn.enabled {
                    [0xF4, 0xF2, 0xE8, 0xFF]
                } else {
                    [0xE4, 0xE0, 0xD4, 0xFF]
                };
                let border = if btn.enabled {
                    [0x7F, 0x9D, 0xB9, 0xFF]
                } else {
                    [0xB8, 0xB4, 0xA8, 0xFF]
                };
                let fg = if btn.enabled {
                    [0x00, 0x00, 0x00, 0xFF]
                } else {
                    [0x80, 0x80, 0x80, 0xFF]
                };
                devmgmt_fill_rect(&mut buf, w, h, rect, bg);
                devmgmt_stroke_rect(&mut buf, w, h, rect, border);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    rect.x + 5,
                    rect.y + 4,
                    btn.label,
                    fg,
                    TextStyle::regular(10.0),
                    rect.x + rect.w - 3,
                );
            }
        }

        // 2. SysTreeView32 hierarchy
        if let Some(tv) = self
            .console_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_MMC_TREEVIEW)
        {
            devmgmt_fill_rect(&mut buf, w, h, tv.rect, [0xFF, 0xFF, 0xFF, 0xFF]);
            devmgmt_stroke_rect(&mut buf, w, h, tv.rect, [0x7F, 0x9D, 0xB9, 0xFF]);

            for (item_id, row_rect, toggle_rect) in self.tree_row_rects() {
                let Some(item) = self.tree_items.iter().find(|i| i.item_id == item_id) else {
                    continue;
                };
                let selected = self.selected_item_id == Some(item_id);
                if selected {
                    devmgmt_fill_rect(&mut buf, w, h, row_rect, [0x0A, 0x24, 0x6A, 0xFF]);
                }

                // Expand/collapse [+] or [-] box
                if item.has_children {
                    devmgmt_fill_rect(&mut buf, w, h, toggle_rect, [0xFF, 0xFF, 0xFF, 0xFF]);
                    devmgmt_stroke_rect(&mut buf, w, h, toggle_rect, [0x80, 0x80, 0x80, 0xFF]);
                    // Horizontal minus bar
                    devmgmt_fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: toggle_rect.x + 2,
                            y: toggle_rect.y + 4,
                            w: 5,
                            h: 1,
                        },
                        [0x00, 0x00, 0x00, 0xFF],
                    );
                    if !item.expanded {
                        // Vertical plus bar
                        devmgmt_fill_rect(
                            &mut buf,
                            w,
                            h,
                            PxRect {
                                x: toggle_rect.x + 4,
                                y: toggle_rect.y + 2,
                                w: 1,
                                h: 5,
                            },
                            [0x00, 0x00, 0x00, 0xFF],
                        );
                    }
                }

                // Node icon / status badge
                let icon_rect = PxRect {
                    x: toggle_rect.x + 13,
                    y: row_rect.y + 4,
                    w: 10,
                    h: 10,
                };
                let (icon_color, suffix) = match &item.kind {
                    TreeNodeKind::ComputerRoot => ([0x2B, 0x66, 0xA8, 0xFF], String::new()),
                    TreeNodeKind::DeviceClassGroup(_)
                    | TreeNodeKind::NonPnpGroup
                    | TreeNodeKind::BusNode(_) => ([0xD4, 0xA0, 0x24, 0xFF], String::new()),
                    TreeNodeKind::ResourceTypeGroup(_)
                    | TreeNodeKind::ResourceAllocation { .. } => {
                        ([0x4C, 0x7A, 0xB8, 0xFF], String::new())
                    }
                    TreeNodeKind::Device {
                        disabled,
                        problem_code,
                        hidden,
                        ..
                    } => {
                        if *disabled {
                            ([0xCC, 0x22, 0x22, 0xFF], " [Disabled]".to_string())
                        } else if let Some(code) = problem_code {
                            ([0xE0, 0xA8, 0x00, 0xFF], format!(" [Code {}]", code))
                        } else if *hidden {
                            ([0x9A, 0xA0, 0xA8, 0xFF], " [Hidden]".to_string())
                        } else {
                            ([0x2E, 0x8B, 0x57, 0xFF], String::new())
                        }
                    }
                };
                devmgmt_fill_rect(&mut buf, w, h, icon_rect, icon_color);
                devmgmt_stroke_rect(&mut buf, w, h, icon_rect, [0x40, 0x40, 0x40, 0xFF]);

                let fg = if selected {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0x00, 0x00, 0x00, 0xFF]
                };
                let display = if suffix.is_empty() {
                    item.label.clone()
                } else {
                    format!("{}{}", item.label, suffix)
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    icon_rect.x + 14,
                    row_rect.y + 3,
                    &display,
                    fg,
                    TextStyle::regular(11.0),
                    row_rect.x + row_rect.w - 4,
                );
            }
        }

        // 3. Status bar
        if let Some(sb) = self
            .console_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_MMC_STATUSBAR)
        {
            devmgmt_fill_rect(&mut buf, w, h, sb.rect, [0xEC, 0xE9, 0xD8, 0xFF]);
            devmgmt_stroke_rect(&mut buf, w, h, sb.rect, [0xAC, 0xA8, 0x99, 0xFF]);
            draw_text_rgba32(
                &mut buf,
                w,
                sb.rect.x + 6,
                sb.rect.y + 5,
                &self.status_text,
                [0x1A, 0x1A, 0x1A, 0xFF],
                TextStyle::regular(10.0),
                sb.rect.x + sb.rect.w - 6,
            );
        }

        buf
    }

    /// Renders the currently active PropertySheet page via `RecompDialogTree::render_rgba32`.
    pub fn render_properties_rgba32(&self, width: u32, height: u32) -> Option<Vec<u8>> {
        let sheet = self.open_properties.as_ref()?;
        Some(
            sheet
                .active_page_tree()
                .render_rgba32(width, height, [0xEC, 0xE9, 0xD8, 0xFF]),
        )
    }

    fn open_device_properties(&mut self, name: &str) -> WndProcResult {
        if let Some(dev) = self.find_any_device(name).cloned() {
            let sheet = DevicePropertiesSheet::open(
                &dev,
                self.console_tree.root_hwnd + 0x1000,
                self.edition.dialog_base_units(),
            );
            self.open_properties = Some(sheet);
            WndProcResult::OpenedProperties(name.to_string())
        } else {
            WndProcResult::Unhandled
        }
    }
}

// ============================================================================
// 7. Internal Helpers
// ============================================================================

fn make_device_tree_item(
    item_id: u32,
    parent_id: u32,
    depth: u8,
    dev: &DeviceNode,
    hidden: bool,
) -> DeviceTreeItem {
    let disabled = dev.status == DeviceStatus::Disabled;
    let problem_code = match dev.status {
        DeviceStatus::Problem(code) => Some(code),
        _ => None,
    };
    DeviceTreeItem {
        item_id,
        key: format!("dev:{}", dev.instance_id),
        parent_id: Some(parent_id),
        depth,
        label: dev.name.clone(),
        kind: TreeNodeKind::Device {
            instance_id: dev.instance_id.clone(),
            name: dev.name.clone(),
            disabled,
            problem_code,
            hidden,
        },
        expanded: false,
        has_children: false,
    }
}

fn device_bus_group(dev: &DeviceNode) -> &'static str {
    if dev.instance_id.starts_with("PCI\\") {
        "PCI bus"
    } else if dev.instance_id.starts_with("ACPI\\") {
        "ACPI Bus"
    } else if dev.instance_id.starts_with("IDE\\") {
        "IDE Channel"
    } else {
        "Root Enumerator"
    }
}

fn view_mode_label(mode: DeviceViewMode) -> &'static str {
    match mode {
        DeviceViewMode::DevicesByType => "Devices by type",
        DeviceViewMode::DevicesByConnection => "Devices by connection",
        DeviceViewMode::ResourcesByType => "Resources by type",
        DeviceViewMode::ResourcesByConnection => "Resources by connection",
    }
}

fn devmgmt_fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        for x in x0..x1 {
            let idx = (y * w + x) * 4;
            buf[idx..idx + 4].copy_from_slice(&color);
        }
    }
}

fn devmgmt_stroke_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    devmgmt_fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, color);
    devmgmt_fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y + r.h - 1,
            w: r.w,
            h: 1,
        },
        color,
    );
    devmgmt_fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, color);
    devmgmt_fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x + r.w - 1,
            y: r.y,
            w: 1,
            h: r.h,
        },
        color,
    );
}

fn set_control_enabled(tree: &mut RecompDialogTree, control_id: u32, enabled: bool) {
    if let Some(ctrl) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        ctrl.enabled = enabled;
    }
}

fn set_control_checked(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(ctrl) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        ctrl.checked = checked;
    }
}

// ============================================================================
// 8. Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracted_dialog_specs_and_lookup_are_authentic() {
        assert_eq!(ALL_DIALOG_SPECS.len(), 8);
        assert_eq!(dialog_spec_by_id(IDD_DEVMGR).unwrap().title, "Device Manager");
        assert_eq!(dialog_spec_by_id(IDD_DEVGEN_PAGE).unwrap().cx, 252);
        assert_eq!(dialog_spec_by_id(IDD_DEVGEN_PAGE).unwrap().cy, 218);
        assert_eq!(dialog_spec_by_id(IDD_DEVDRV_PAGE).unwrap().title, "Driver");
        assert_eq!(dialog_spec_by_id(IDD_DEVDETAILS_PAGE).unwrap().title, "Details");
        assert_eq!(
            dialog_spec_by_id(IDD_DEF_DEVRESOURCE_PROP).unwrap().title,
            "Resources"
        );
        assert_eq!(
            dialog_spec_by_id(IDD_DRIVERFILES).unwrap().title,
            "Driver File Details"
        );
        assert_eq!(
            dialog_spec_by_id(IDD_REMOVE_DEVICE).unwrap().title,
            "Confirm Device Removal"
        );
        assert!(dialog_spec_by_id(99999).is_none());
    }

    #[test]
    fn menu_and_accelerator_tables_cover_mmc_and_devmgr_commands() {
        assert_eq!(DEVMGMT_MAIN_MENU.len(), 4);
        assert_eq!(DEVMGMT_MAIN_MENU[0].text, "&File");
        assert_eq!(DEVMGMT_MAIN_MENU[1].text, "&Action");
        assert_eq!(DEVMGMT_MAIN_MENU[2].text, "&View");
        assert_eq!(DEVMGMT_MAIN_MENU[3].text, "&Help");
        assert!(DEVMGMT_MAIN_MENU[2]
            .children
            .iter()
            .any(|m| m.id == IDM_SHOW_ALL));
        assert!(DEVMGMT_DEVICE_CONTEXT_MENU
            .iter()
            .any(|m| m.id == IDM_PROPERTIES));
        assert!(DEVMGMT_ACCEL_TABLE
            .iter()
            .any(|a| a.key == VK_F5 && a.cmd == IDM_REFRESH as u16));
        assert!(DEVMGMT_ACCEL_TABLE
            .iter()
            .any(|a| a.key == VK_RETURN && (a.virt & FALT) != 0 && a.cmd == IDM_PROPERTIES as u16));
    }

    #[test]
    fn edition_icons_and_launch_command_parsing() {
        assert_eq!(
            WindowsEdition::Win7.icon_path_16(),
            "public/icons/windows-real/cpl/win7/device-manager-16.png"
        );
        assert_eq!(
            WindowsEdition::Win81.icon_path_32(),
            "public/icons/windows-real/cpl/win81/device-manager-32.png"
        );
        assert_eq!(
            WindowsEdition::Win10.icon_path_16(),
            "public/icons/windows-real/cpl/win10/device-manager-16.png"
        );
        assert_eq!(
            WindowsEdition::Win11.icon_path_32(),
            "public/icons/windows-real/cpl/win11/device-manager-32.png"
        );

        let r1 = parse_launch_command("devmgmt.msc", "VIBEBOX").unwrap();
        assert_eq!(r1.source, DevMgmtLaunchSource::RunDialog);
        assert_eq!(r1.computer_name, "VIBEBOX");

        let r2 = parse_launch_command(
            "mmc.exe C:\\Windows\\System32\\devmgmt.msc /computer=\\\\SERVER01 /showhidden",
            "VIBEBOX",
        )
        .unwrap();
        assert_eq!(r2.source, DevMgmtLaunchSource::MmcSnapin);
        assert_eq!(r2.computer_name, "SERVER01");
        assert!(r2.show_hidden_devices);

        let r3 = parse_launch_command("rundll32.exe devmgr.dll,DeviceManager_Execute", "VIBEBOX")
            .unwrap();
        assert_eq!(r3.source, DevMgmtLaunchSource::Rundll32Execute);

        assert!(parse_launch_command("notepad.exe", "VIBEBOX").is_none());

        let sysdm_req = DevMgmtLaunchRequest::from_sysdm_cpl("VIBEBOX");
        assert_eq!(sysdm_req.source, DevMgmtLaunchSource::SysdmHardwareTab);
    }

    #[test]
    fn mmc_console_view_modes_and_show_hidden_devices() {
        let mut console = DevMgmtConsole::new("VIBEBOX", WindowsEdition::Win10, 0x1000);
        assert_eq!(console.manager.view_mode, DeviceViewMode::DevicesByType);
        assert!(!console.show_hidden_devices);
        assert!(!console.manager.has_wireless_adapter());
        assert!(!console
            .tree_items
            .iter()
            .any(|i| matches!(i.kind, TreeNodeKind::NonPnpGroup)));

        // Toggle Show hidden devices
        let res = console.wnd_proc(WM_COMMAND, IDM_SHOW_ALL, 0);
        assert_eq!(res, WndProcResult::ShowHiddenToggled(true));
        assert!(console
            .tree_items
            .iter()
            .any(|i| matches!(i.kind, TreeNodeKind::NonPnpGroup)));
        assert!(console
            .tree_items
            .iter()
            .any(|i| i.label == "AFD Networking Support Environment"));

        // Switch to Devices by connection
        assert_eq!(
            console.wnd_proc(WM_COMMAND, IDM_VIEW_DEVICESBYCONNECTION, 0),
            WndProcResult::ViewModeChanged(DeviceViewMode::DevicesByConnection)
        );
        assert!(console
            .tree_items
            .iter()
            .any(|i| matches!(&i.kind, TreeNodeKind::BusNode(b) if b == "PCI bus")));

        // Switch to Resources by type
        assert_eq!(
            console.wnd_proc(WM_COMMAND, IDM_VIEW_RESOURCESBYTYPE, 0),
            WndProcResult::ViewModeChanged(DeviceViewMode::ResourcesByType)
        );
        assert!(console
            .tree_items
            .iter()
            .any(|i| matches!(i.kind, TreeNodeKind::ResourceTypeGroup(ResourceKind::Irq))));
        assert!(console
            .tree_items
            .iter()
            .any(|i| matches!(i.kind, TreeNodeKind::ResourceAllocation { .. })));

        // Switch to Resources by connection
        assert_eq!(
            console.wnd_proc(WM_COMMAND, IDM_VIEW_RESOURCESBYCONNECTION, 0),
            WndProcResult::ViewModeChanged(DeviceViewMode::ResourcesByConnection)
        );
        assert!(console
            .tree_items
            .iter()
            .any(|i| i.label.contains("Memory Range: E0000000 - E0FFFFFF")));
    }

    #[test]
    fn mmc_console_selection_toolbar_accelerators_and_resize() {
        let mut console = DevMgmtConsole::new("VIBEBOX", WindowsEdition::WinXp, 0x2000);
        assert!(console.select_device_by_name("vibeDOS SVGA II"));
        assert_eq!(console.selected_device_name(), Some("vibeDOS SVGA II"));

        let states = console.toolbar_button_states();
        let disable_btn = states.iter().find(|b| b.cmd_id == IDM_DISABLE).unwrap();
        let enable_btn = states.iter().find(|b| b.cmd_id == IDM_ENABLE).unwrap();
        assert!(disable_btn.enabled);
        assert!(!enable_btn.enabled);

        // Disable device via WM_COMMAND
        let res = console.wnd_proc(WM_COMMAND, IDM_DISABLE, 0);
        assert_eq!(
            res,
            WndProcResult::DeviceToggled {
                name: "vibeDOS SVGA II".to_string(),
                usage: DeviceUsage::Disable,
            }
        );
        assert!(console.status_text.contains("Disabled"));

        // Now Enable is enabled and Disable is disabled
        let states_after = console.toolbar_button_states();
        assert!(!states_after.iter().find(|b| b.cmd_id == IDM_DISABLE).unwrap().enabled);
        assert!(states_after.iter().find(|b| b.cmd_id == IDM_ENABLE).unwrap().enabled);

        // F5 accelerator triggers hardware scan
        assert!(console.translate_accelerator(VK_F5, false, false, false));
        assert_eq!(console.scan_count, 1);

        // Ctrl+P generates summary report
        assert!(console.translate_accelerator(VK_P, true, false, false));
        assert!(console
            .last_print_report
            .as_deref()
            .unwrap()
            .contains("vibeDOS SVGA II"));

        // WM_SIZE updates child HWNDs cleanly
        let lparam = (480u32 << 16) | 640u32;
        assert_eq!(console.wnd_proc(WM_SIZE, 0, lparam), WndProcResult::Handled);
        let tree_ctrl = console
            .console_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_MMC_TREEVIEW)
            .unwrap();
        assert_eq!(tree_ctrl.rect.w, 636);
        assert!(tree_ctrl.rect.h > 400);

        // Render RGBA32 produces non-empty frame
        let rgba = console.render_console_rgba32(320, 240);
        assert_eq!(rgba.len(), 320 * 240 * 4);
    }

    #[test]
    fn properties_sheet_general_driver_details_and_resources_tabs() {
        let mut console = DevMgmtConsole::new("VIBEBOX", WindowsEdition::Win11, 0x3000);
        assert!(console.select_device_by_name("vibeDOS Virtual Ethernet Adapter"));

        // Open Properties via Alt+Enter accelerator
        assert!(console.translate_accelerator(VK_RETURN, false, true, false));
        let sheet = console.open_properties.as_ref().unwrap();
        assert_eq!(sheet.active_tab, PropertyTab::General);
        assert_eq!(
            sheet.general_tree.get_dlg_item_text(IDC_DEVGEN_DESC),
            Some("vibeDOS Virtual Ethernet Adapter")
        );
        assert_eq!(
            sheet.general_tree.get_dlg_item_text(IDC_DEVGEN_TYPE),
            Some("Network adapters")
        );

        // Change usage combo to Disable and click Apply
        let wparam_combo = (CBN_SELCHANGE << 16) | IDC_DEVGEN_PROFILELIST;
        console.dispatch_properties_dlg(WM_COMMAND, wparam_combo, 1);
        assert!(console.open_properties.as_ref().unwrap().dirty);
        let applied = console.dispatch_properties_dlg(WM_COMMAND, IDC_APPLY, 0);
        assert_eq!(applied, Some(PropertySheetAction::Applied));
        assert_eq!(
            console
                .manager
                .find_device("vibeDOS Virtual Ethernet Adapter")
                .unwrap()
                .status,
            DeviceStatus::Disabled
        );

        // Switch to Driver tab, open Driver File Details modal, inspect file, close modal
        let tab_drv = console.dispatch_properties_dlg(
            WM_NOTIFY,
            IDC_PROPSHEET_TAB,
            PropertyTab::Driver.index() as u32,
        );
        assert_eq!(tab_drv, Some(PropertySheetAction::TabChanged(PropertyTab::Driver)));
        let opened_files = console.dispatch_properties_dlg(WM_COMMAND, IDC_DEVDRV_DETAILS, 0);
        assert_eq!(opened_files, Some(PropertySheetAction::OpenedDriverFiles));
        {
            let modal = console
                .open_properties
                .as_ref()
                .unwrap()
                .driver_files_modal
                .as_ref()
                .unwrap();
            assert_eq!(modal.files.len(), 1);
            assert!(modal
                .tree
                .get_dlg_item_text(IDC_DRIVERFILES_FILELIST)
                .unwrap()
                .contains("vibenet.sys"));
        }
        assert_eq!(
            console.dispatch_properties_dlg(WM_COMMAND, IDOK, 0),
            Some(PropertySheetAction::ClosedDriverFiles)
        );

        // Update Driver enables Roll Back Driver, then Roll Back restores previous version
        let updated = console.dispatch_properties_dlg(WM_COMMAND, IDC_DEVDRV_CHANGEDRIVER, 0);
        assert!(matches!(updated, Some(PropertySheetAction::UpdatedDriver { .. })));
        let rollback_ctrl = console
            .open_properties
            .as_ref()
            .unwrap()
            .driver_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_DEVDRV_ROLLBACK)
            .unwrap();
        assert!(rollback_ctrl.enabled);

        let rolled = console.dispatch_properties_dlg(WM_COMMAND, IDC_DEVDRV_ROLLBACK, 0);
        assert_eq!(
            rolled,
            Some(PropertySheetAction::RolledBackDriver {
                version: "5.1.2600.1".to_string(),
            })
        );

        // Switch to Details tab and select Service property
        console.dispatch_properties_dlg(
            WM_NOTIFY,
            IDC_PROPSHEET_TAB,
            PropertyTab::Details.index() as u32,
        );
        let service_idx = DetailPropertyKind::ALL
            .iter()
            .position(|p| *p == DetailPropertyKind::Service)
            .unwrap();
        console.dispatch_properties_dlg(
            WM_COMMAND,
            (CBN_SELCHANGE << 16) | IDC_DEVDETAILS_COMBO,
            service_idx as u32,
        );
        assert_eq!(
            console.open_properties.as_ref().unwrap().detail_values,
            vec!["vibenet".to_string()]
        );

        // Switch to Resources tab and verify IRQ + I/O range rows and conflict box
        console.dispatch_properties_dlg(
            WM_NOTIFY,
            IDC_PROPSHEET_TAB,
            PropertyTab::Resources.index() as u32,
        );
        {
            let sheet = console.open_properties.as_ref().unwrap();
            assert_eq!(sheet.resource_rows.len(), 2);
            assert_eq!(
                sheet
                    .resources_tree
                    .get_dlg_item_text(IDC_DEVRES_CONFLICTINFOLIST),
                Some(NO_CONFLICTS_TEXT)
            );
            assert!(sheet.use_automatic_settings);
        }
        // Uncheck "Use automatic settings" enables "Change Setting..."
        console.dispatch_properties_dlg(WM_COMMAND, IDC_DEVRES_USESYSSETTINGS, 0);
        let change_btn = console
            .open_properties
            .as_ref()
            .unwrap()
            .resources_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_DEVRES_CHANGE)
            .unwrap();
        assert!(change_btn.enabled);

        // Render active PropertySheet page
        let sheet_rgba = console.render_properties_rgba32(420, 360).unwrap();
        assert_eq!(sheet_rgba.len(), 420 * 360 * 4);

        // Uninstall via Driver tab -> Confirm Device Removal modal -> OK removes device
        let prompt = console.dispatch_properties_dlg(WM_COMMAND, IDC_DEVDRV_UNINSTALL, 0);
        assert_eq!(prompt, Some(PropertySheetAction::PromptedUninstall));
        let uninstalled = console.dispatch_properties_dlg(WM_COMMAND, IDOK, 0);
        assert_eq!(
            uninstalled,
            Some(PropertySheetAction::UninstalledDevice {
                device_name: "vibeDOS Virtual Ethernet Adapter".to_string(),
            })
        );
        assert!(console.open_properties.is_none());
        assert!(console
            .manager
            .find_device("vibeDOS Virtual Ethernet Adapter")
            .is_none());
    }

    #[test]
    fn tree_double_click_collapses_group_and_opens_device_properties() {
        let mut console = DevMgmtConsole::new("VIBEBOX", WindowsEdition::Win7, 0x4000);
        let initial_len = console.tree_items.len();

        // Double-click Display adapters class group collapses it
        let display_grp_id = console
            .tree_items
            .iter()
            .find(|i| i.label == "Display adapters")
            .unwrap()
            .item_id;
        let dblclk_lparam = ((NM_DBLCLK & 0xFFFF) << 16) | display_grp_id;
        console.wnd_proc(WM_NOTIFY, IDC_MMC_TREEVIEW, dblclk_lparam);
        assert!(console.tree_items.len() < initial_len);

        // Double-click again expands it back
        let display_grp_id2 = console
            .tree_items
            .iter()
            .find(|i| i.label == "Display adapters")
            .unwrap()
            .item_id;
        console.wnd_proc(
            WM_NOTIFY,
            IDC_MMC_TREEVIEW,
            ((NM_DBLCLK & 0xFFFF) << 16) | display_grp_id2,
        );
        assert_eq!(console.tree_items.len(), initial_len);

        // Double-click device opens its Properties sheet
        let svga_id = console
            .tree_items
            .iter()
            .find(|i| i.label == "vibeDOS SVGA II")
            .unwrap()
            .item_id;
        let res = console.wnd_proc(
            WM_NOTIFY,
            IDC_MMC_TREEVIEW,
            ((NM_DBLCLK & 0xFFFF) << 16) | svga_id,
        );
        assert_eq!(
            res,
            WndProcResult::OpenedProperties("vibeDOS SVGA II".to_string())
        );
    }

    #[test]
    fn properties_cancel_discards_usage_and_confirm_cancel_keeps_device() {
        let mut console = DevMgmtConsole::new("VIBEBOX", WindowsEdition::Win10, 0x5000);
        assert!(console.select_device_by_name("PS/2 Compatible Mouse"));
        console.wnd_proc(WM_COMMAND, IDM_PROPERTIES, 0);

        // Select Disable in combo box, then click Cancel
        let wparam_combo = (CBN_SELCHANGE << 16) | IDC_DEVGEN_PROFILELIST;
        console.dispatch_properties_dlg(WM_COMMAND, wparam_combo, 1);
        assert!(console.open_properties.as_ref().unwrap().dirty);
        assert_eq!(
            console.dispatch_properties_dlg(WM_COMMAND, IDCANCEL, 0),
            Some(PropertySheetAction::ClosedCancel)
        );
        assert!(console.open_properties.is_none());
        assert_eq!(
            console
                .manager
                .find_device("PS/2 Compatible Mouse")
                .unwrap()
                .usage,
            DeviceUsage::Enable
        );

        // Re-open, click Uninstall, then Cancel confirmation modal
        console.wnd_proc(WM_COMMAND, IDM_PROPERTIES, 0);
        assert_eq!(
            console.dispatch_properties_dlg(WM_COMMAND, IDC_DEVDRV_UNINSTALL, 0),
            Some(PropertySheetAction::PromptedUninstall)
        );
        assert_eq!(
            console.dispatch_properties_dlg(WM_COMMAND, IDCANCEL, 0),
            Some(PropertySheetAction::None)
        );
        assert!(console
            .manager
            .find_device("PS/2 Compatible Mouse")
            .is_some());
    }

    #[test]
    fn processor_without_resources_and_all_detail_properties_evaluate() {
        let mut console = DevMgmtConsole::new("VIBEBOX", WindowsEdition::Win81, 0x6000);
        assert!(console.select_device_by_name("vibeCPU Virtual x86_64 Processor"));
        console.wnd_proc(WM_COMMAND, IDM_PROPERTIES, 0);

        let sheet = console.open_properties.as_ref().unwrap();
        assert!(sheet.resource_rows.is_empty());
        assert!(sheet
            .resources_tree
            .get_dlg_item_text(IDC_DEVRES_SETTINGSLIST)
            .unwrap()
            .contains("isn't using any resources"));

        let dev = console
            .manager
            .find_device("vibeCPU Virtual x86_64 Processor")
            .unwrap();
        for prop in DetailPropertyKind::ALL {
            let vals = prop.evaluate(dev);
            assert!(!vals.is_empty(), "empty values for {:?}", prop);
        }

        // Alt+F4 closes the MMC console cleanly
        assert!(console.translate_accelerator(VK_F4, false, true, false));
        assert!(console.closed);
    }

    #[test]
    fn interactive_tree_clicks_toolbar_actions_keyboard_and_rgba32_diffs() {
        let mut console = DevMgmtConsole::new("VIBEBOX", WindowsEdition::WinXp, 0x7000);
        let width = 560u32;
        let height = 420u32;
        assert_eq!(
            console.wnd_proc(WM_SIZE, 0, (height << 16) | width),
            WndProcResult::Handled
        );

        let frame_initial = console.render_console_rgba32(width, height);
        assert_eq!(frame_initial.len(), (width * height * 4) as usize);

        // 1. Click a class group's [-] toggle box to collapse it and verify RGBA32 frame diff
        let rows = console.tree_row_rects();
        let (group_id, _, toggle_rect) = rows
            .iter()
            .find(|(id, _, _)| {
                console
                    .tree_items
                    .iter()
                    .any(|it| {
                        it.item_id == *id && matches!(it.kind, TreeNodeKind::DeviceClassGroup(_))
                    })
            })
            .copied()
            .expect("expected visible class group row");
        let count_before_collapse = console.tree_items.len();
        let tx = (toggle_rect.x + 4) as u32;
        let ty = (toggle_rect.y + 4) as u32;
        assert_eq!(
            console.wnd_proc(WM_LBUTTONDOWN, 1, (ty << 16) | tx),
            WndProcResult::Handled
        );
        assert_eq!(console.selected_item_id, Some(group_id));
        assert!(console.tree_items.len() < count_before_collapse);
        let frame_collapsed = console.render_console_rgba32(width, height);
        assert_ne!(frame_collapsed, frame_initial);

        // Expand back via keyboard VK_RIGHT
        assert_eq!(
            console.wnd_proc(WM_KEYDOWN, VK_RIGHT as u32, 0),
            WndProcResult::Handled
        );
        assert_eq!(console.tree_items.len(), count_before_collapse);
        let frame_expanded = console.render_console_rgba32(width, height);
        assert_ne!(frame_expanded, frame_collapsed);

        // 2. Click a device row and verify selection, status bar, toolbar enablement, and RGBA32 diff
        let (dev_id, dev_row, _) = console
            .tree_row_rects()
            .into_iter()
            .find(|(id, _, _)| {
                console
                    .tree_items
                    .iter()
                    .any(|it| it.item_id == *id && matches!(it.kind, TreeNodeKind::Device { .. }))
            })
            .expect("expected visible device row");
        let dx = (dev_row.x + 48) as u32;
        let dy = (dev_row.y + 8) as u32;
        assert_eq!(
            console.wnd_proc(WM_LBUTTONDOWN, 1, (dy << 16) | dx),
            WndProcResult::Handled
        );
        assert_eq!(console.selected_item_id, Some(dev_id));
        let dev_name = console.selected_device_name().unwrap().to_string();
        assert!(console.status_text.contains(&dev_name));
        let frame_dev_selected = console.render_console_rgba32(width, height);
        assert_ne!(frame_dev_selected, frame_expanded);

        // 3. Click Disable toolbar button -> transitions live device status + RGBA32 diff
        let disable_rect = console
            .toolbar_button_rects()
            .into_iter()
            .find(|(b, _)| b.cmd_id == IDM_DISABLE)
            .expect("expected Disable toolbar button")
            .1;
        let bx = (disable_rect.x + disable_rect.w / 2) as u32;
        let by = (disable_rect.y + disable_rect.h / 2) as u32;
        assert_eq!(
            console.wnd_proc(WM_LBUTTONDOWN, 1, (by << 16) | bx),
            WndProcResult::DeviceToggled {
                name: dev_name.clone(),
                usage: DeviceUsage::Disable,
            }
        );
        assert!(console.status_text.contains("(Disabled)"));
        let frame_disabled = console.render_console_rgba32(width, height);
        assert_ne!(frame_disabled, frame_dev_selected);

        // 4. Click Enable toolbar button -> transitions back to Enabled + RGBA32 diff
        let enable_rect = console
            .toolbar_button_rects()
            .into_iter()
            .find(|(b, _)| b.cmd_id == IDM_ENABLE)
            .expect("expected Enable toolbar button")
            .1;
        let ex = (enable_rect.x + enable_rect.w / 2) as u32;
        let ey = (enable_rect.y + enable_rect.h / 2) as u32;
        assert_eq!(
            console.wnd_proc(WM_LBUTTONDOWN, 1, (ey << 16) | ex),
            WndProcResult::DeviceToggled {
                name: dev_name.clone(),
                usage: DeviceUsage::Enable,
            }
        );
        assert!(console.status_text.contains("Working properly"));
        let frame_reenabled = console.render_console_rgba32(width, height);
        assert_ne!(frame_reenabled, frame_disabled);

        // 5. Keyboard VK_DOWN navigates to next item and updates RGBA32 frame
        let prev_sel = console.selected_item_id;
        assert_eq!(
            console.wnd_proc(WM_KEYDOWN, VK_DOWN as u32, 0),
            WndProcResult::Handled
        );
        assert_ne!(console.selected_item_id, prev_sel);
        let frame_after_down = console.render_console_rgba32(width, height);
        assert_ne!(frame_after_down, frame_reenabled);

        // 6. Double-click the device row opens Device Properties
        assert_eq!(
            console.wnd_proc(WM_LBUTTONDBLCLK, 1, (dy << 16) | dx),
            WndProcResult::OpenedProperties(dev_name)
        );
        assert!(console.open_properties.is_some());
    }
}
