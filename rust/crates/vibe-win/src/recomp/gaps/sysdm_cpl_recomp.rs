//! Reassembled Windows `sysdm.cpl` (System Properties) PE `RT_DIALOG` templates,
//! `RecompControlSpec` arrays, live `RecompDialogTree` + Win32 `DlgProc`/`PropSheetProc`
//! runtime, `CPlApplet` dispatcher, and 10-edition icon bindings.
//!
//! Dialog layouts, control IDs, styles, and string IDs are derived from the authentic
//! Windows NT 5.1 `shell/cpls/system/sysdm.rc`, `resource.h`, `sysdm.c`, and
//! `admin/netid/resource.rc` / `resource.h`, plus the `srrstr.dll` System Restore and
//! `remotepg.dll` Remote property sheet extensions.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
};

// ---------------------------------------------------------------------------
// PE module metadata
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "sysdm.cpl";
pub const PE_NETID_DLL: &str = "netid.dll";
pub const PE_SRRSTR_DLL: &str = "srrstr.dll";
pub const PE_REMOTEPG_DLL: &str = "remotepg.dll";

// ---------------------------------------------------------------------------
// Win32 window, dialog, and control style constants
// ---------------------------------------------------------------------------

pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_HSCROLL: u32 = 0x0010_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;
pub const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

pub const DS_FIXEDSYS: u32 = 0x0008;
pub const DS_SETFONT: u32 = 0x0040;
pub const DS_MODALFRAME: u32 = 0x0080;
pub const DS_CONTEXTHELP: u32 = 0x2000;

pub const BS_PUSHBUTTON: u32 = 0x0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0001;
pub const BS_CHECKBOX: u32 = 0x0002;
pub const BS_AUTOCHECKBOX: u32 = 0x0003;
pub const BS_GROUPBOX: u32 = 0x0007;
pub const BS_AUTORADIOBUTTON: u32 = 0x0009;
pub const BS_ICON: u32 = 0x0040;
pub const BS_CENTER: u32 = 0x0300;
pub const BS_VCENTER: u32 = 0x0C00;
pub const BS_MULTILINE: u32 = 0x2000;

pub const SS_LEFT: u32 = 0x0000;
pub const SS_CENTER: u32 = 0x0001;
pub const SS_ICON: u32 = 0x0003;
pub const SS_BITMAP: u32 = 0x000E;
pub const SS_REALSIZECONTROL: u32 = 0x0040;
pub const SS_CENTERIMAGE: u32 = 0x0200;

pub const ES_MULTILINE: u32 = 0x0004;
pub const ES_UPPERCASE: u32 = 0x0008;
pub const ES_AUTOHSCROLL: u32 = 0x0080;
pub const ES_OEMCONVERT: u32 = 0x0400;
pub const ES_READONLY: u32 = 0x0800;

pub const CBS_DROPDOWNLIST: u32 = 0x0003;
pub const CBS_SORT: u32 = 0x0100;

pub const LBS_NOTIFY: u32 = 0x0001;
pub const LBS_SORT: u32 = 0x0002;
pub const LBS_USETABSTOPS: u32 = 0x0080;

pub const LVS_REPORT: u32 = 0x0001;
pub const LVS_SINGLESEL: u32 = 0x0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0008;
pub const LVS_SORTASCENDING: u32 = 0x0010;
pub const LVS_NOSORTHEADER: u32 = 0x8000;

pub const TVS_LINESATROOT: u32 = 0x0004;
pub const TVS_DISABLEDRAGDROP: u32 = 0x0010;

pub const UDS_WRAP: u32 = 0x0001;
pub const UDS_SETBUDDYINT: u32 = 0x0002;
pub const UDS_ALIGNRIGHT: u32 = 0x0004;
pub const UDS_AUTOBUDDY: u32 = 0x0010;
pub const UDS_ARROWKEYS: u32 = 0x0020;
pub const UDS_NOTHOUSANDS: u32 = 0x0080;

// ---------------------------------------------------------------------------
// Win32 message, notification, PropertySheet, and CPlApplet constants
// ---------------------------------------------------------------------------

pub const WM_CLOSE: u32 = 0x0010;
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;

pub const BN_CLICKED: u16 = 0;
pub const LBN_SELCHANGE: u16 = 1;
pub const CBN_SELCHANGE: u16 = 1;
pub const EN_CHANGE: u16 = 0x0300;

pub const PSN_SETACTIVE: u32 = (-200_i32) as u32;
pub const PSN_KILLACTIVE: u32 = (-201_i32) as u32;
pub const PSN_APPLY: u32 = (-202_i32) as u32;
pub const PSN_RESET: u32 = (-203_i32) as u32;
pub const PSN_QUERYCANCEL: u32 = (-209_i32) as u32;

pub const PSNRET_NOERROR: i32 = 0;
pub const PSNRET_INVALID: i32 = 1;
pub const PSNRET_INVALID_NOCHANGEPAGE: i32 = 2;

pub const PSM_SETCURSEL: u32 = 0x0465;
pub const PSM_CHANGED: u32 = 0x0468;
pub const PSM_REBOOTSYSTEM: u32 = 0x046A;
pub const PSM_APPLY: u32 = 0x046E;
pub const ID_PSREBOOTSYSTEM: i32 = 3;

pub const CPL_INIT: u32 = 1;
pub const CPL_GETCOUNT: u32 = 2;
pub const CPL_INQUIRE: u32 = 3;
pub const CPL_SELECT: u32 = 4;
pub const CPL_DBLCLK: u32 = 5;
pub const CPL_STOP: u32 = 6;
pub const CPL_EXIT: u32 = 7;
pub const CPL_NEWINQUIRE: u32 = 8;
pub const CPL_STARTWPARMSW: u32 = 10;

// ---------------------------------------------------------------------------
// Authentic sysdm.cpl & extension dialog and resource IDs
// ---------------------------------------------------------------------------

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_STATIC: u32 = 65_535;

// Icons & string IDs (sysdm/resource.h)
pub const ID_ICON: u32 = 1;
pub const IDS_NAME: u32 = 1;
pub const IDS_INFO: u32 = 2;
pub const IDS_TITLE: u32 = 3;
pub const IDS_PERFOPTIONS: u32 = 35;
pub const IDS_SYSDM_TITLE: u32 = 101;
pub const IDS_NEW_SYSVAR_CAPTION: u32 = 200;
pub const IDS_EDIT_SYSVAR_CAPTION: u32 = 201;
pub const IDS_NEW_USERVAR_CAPTION: u32 = 202;
pub const IDS_EDIT_USERVAR_CAPTION: u32 = 203;
pub const IDS_PROPSHEET_TITLE_GENERAL: u32 = 10_000;
pub const IDS_PROPSHEET_TITLE_HARDWARE: u32 = 10_001;
pub const IDS_PROPSHEET_TITLE_ADVANCED: u32 = 10_002;

// Primary and nested sysdm.cpl dialog IDs (sysdm/resource.h)
pub const DLG_VIRTUALMEM: u32 = 41;
pub const IDD_ENVVAREDIT: u32 = 42;
pub const IDD_USERPROFILE: u32 = 100;
pub const IDD_GENERAL: u32 = 101;
pub const IDD_PHONESUP: u32 = 102;
pub const IDD_ADVANCEDPERF: u32 = 103;
pub const IDD_STARTUP: u32 = 104;
pub const IDD_ENVVARS: u32 = 105;
pub const DLG_HWPROFILES: u32 = 106;
pub const IDD_VISUALEFFECTS: u32 = 112;
pub const IDD_ADVANCED: u32 = 115;
pub const IDD_HARDWARE: u32 = 2000;

// Extension property sheet page IDs (netid.dll, srrstr.dll, remotepg.dll)
pub const NETID_IDD_NETID: u32 = 112;
pub const NETID_IDD_CHANGES: u32 = 103;
pub const IDD_SYSTEM_RESTORE: u32 = 3000;
pub const IDD_REMOTE: u32 = 3100;

// General page (IDD_GENERAL 101) control IDs
pub const IDC_TEXT_1: u32 = 10;
pub const IDC_TEXT_3: u32 = 12;
pub const IDC_GEN_WINDOWS_IMAGE: u32 = 51;
pub const IDC_GEN_VERSION_0: u32 = 52;
pub const IDC_GEN_VERSION_1: u32 = 53;
pub const IDC_GEN_VERSION_2: u32 = 54;
pub const IDC_GEN_SERVICE_PACK: u32 = 55;
pub const IDC_GEN_REGISTERED_0: u32 = 56;
pub const IDC_GEN_REGISTERED_1: u32 = 57;
pub const IDC_GEN_REGISTERED_2: u32 = 58;
pub const IDC_GEN_REGISTERED_3: u32 = 59;
pub const IDC_GEN_OEM_NUDGE: u32 = 60;
pub const IDC_GEN_MACHINE: u32 = 61;
pub const IDC_GEN_OEM_IMAGE: u32 = 62;
pub const IDC_GEN_MACHINE_0: u32 = 63;
pub const IDC_GEN_MACHINE_1: u32 = 64;
pub const IDC_GEN_MACHINE_2: u32 = 65;
pub const IDC_GEN_MACHINE_3: u32 = 66;
pub const IDC_GEN_MACHINE_4: u32 = 67;
pub const IDC_GEN_MACHINE_5: u32 = 68;
pub const IDC_GEN_OEM_SUPPORT: u32 = 69;

// Computer Name page (netid.dll IDD_NETID 112 & IDD_CHANGES 103) control IDs
pub const IDC_NETID_COMPUTER_ICON: u32 = 113;
pub const IDC_NETID_CHANGE: u32 = 115;
pub const IDC_NETID_DOMAIN: u32 = 116;
pub const IDC_NETID_MEMBER_OF: u32 = 117;
pub const IDC_NETID_ACCOUNT_WIZARD: u32 = 119;
pub const IDC_NETID_FULL_NAME_STATIC: u32 = 120;
pub const IDC_NETID_IDENTIFICATION_TEXT: u32 = 121;
pub const IDC_NETID_DESCRIPTION_EDIT: u32 = 122;
pub const IDC_NETID_FULL_NAME: u32 = 1001;
pub const IDC_NETID_NEW_NAME: u32 = 1002;
pub const IDC_NETID_MORE: u32 = 1003;
pub const IDC_NETID_WORKGROUP_BUTTON: u32 = 1004;
pub const IDC_NETID_WORKGROUP: u32 = 1007;
pub const IDC_NETID_DOMAIN_BUTTON: u32 = 1008;
pub const IDC_NETID_FULL_LABEL: u32 = 1016;
pub const IDC_NETID_MESSAGE: u32 = 1017;
pub const IDC_NETID_GROUP: u32 = 1018;
pub const IDC_NETID_REBOOT_MESSAGE: u32 = 1019;
pub const IDC_NETID_WARNING_ICON: u32 = 1026;
pub const IDC_NETID_CLICK_MESSAGE2: u32 = 1027;
pub const IDC_NETID_CLICK_MESSAGE1: u32 = 1028;

// Hardware page (IDD_HARDWARE 2000) control IDs
pub const IDC_WIZARD_ICON: u32 = 2001;
pub const IDC_WIZARD_TEXT: u32 = 2002;
pub const IDC_WIZARD_START: u32 = 2003;
pub const IDC_DEVMGR_ICON: u32 = 2004;
pub const IDC_DEVMGR_TEXT: u32 = 2005;
pub const IDC_DEVMGR_START: u32 = 2006;
pub const IDC_HWPROFILES_START: u32 = 2007;
pub const IDC_HWPROFILES_ICON: u32 = 2008;
pub const IDC_HWPROFILES_START_TEXT: u32 = 2009;
pub const IDC_DRIVER_SIGNING: u32 = 2010;

// Hardware Profiles sub-dialog (DLG_HWPROFILES 106) control IDs
pub const IDD_HWP_PROFILES: u32 = 300;
pub const IDD_HWP_PROPERTIES: u32 = 301;
pub const IDD_HWP_COPY: u32 = 302;
pub const IDD_HWP_RENAME: u32 = 303;
pub const IDD_HWP_DELETE: u32 = 304;
pub const IDD_HWP_ST_MULTIPLE: u32 = 305;
pub const IDD_HWP_WAITFOREVER: u32 = 307;
pub const IDD_HWP_WAITUSER: u32 = 308;
pub const IDD_HWP_SECONDS: u32 = 309;
pub const IDD_HWP_SECSCROLL: u32 = 310;
pub const IDD_HWP_ORDERUP: u32 = 323;
pub const IDD_HWP_ORDERDOWN: u32 = 324;
pub const IDD_HWP_WAITUSER_TEXT_1: u32 = 327;
pub const IDD_HWP_UNUSED_1: u32 = 340;
pub const IDD_HWP_UNUSED_2: u32 = 341;
pub const IDD_HWP_UNUSED_3: u32 = 342;

// Advanced page (IDD_ADVANCED 115) control IDs
pub const IDC_ADV_PERF_TEXT: u32 = 101;
pub const IDC_ADV_PERF_BTN: u32 = 110;
pub const IDC_ADV_ENV_TEXT: u32 = 121;
pub const IDC_ADV_ENV_BTN: u32 = 130;
pub const IDC_ADV_RECOVERY_TEXT: u32 = 141;
pub const IDC_ADV_RECOVERY_BTN: u32 = 150;
pub const IDC_ADV_PROF_TEXT: u32 = 201;
pub const IDC_ADV_PROF_BTN: u32 = 210;
pub const IDC_ADV_PFR_BTN: u32 = 4299;

// Visual Effects sub-dialog (IDD_VISUALEFFECTS 112) control IDs
pub const IDC_VFX_TREE: u32 = 2020;
pub const IDC_VFX_AUTO: u32 = 2021;
pub const IDC_VFX_BESTLOOKS: u32 = 2022;
pub const IDC_VFX_BESTPERF: u32 = 2023;
pub const IDC_VFX_CUSTOM: u32 = 2024;
pub const IDC_VFX_TITLE: u32 = 2030;

// Advanced Performance sub-dialog (IDD_ADVANCEDPERF 103) control IDs
pub const IDC_PERF_CHANGE: u32 = 201;
pub const IDC_PERF_VM_ALLOCD: u32 = 202;
pub const IDC_PERF_GROUP: u32 = 203;
pub const IDC_PERF_WORKSTATION: u32 = 204;
pub const IDC_PERF_SERVER: u32 = 205;
pub const IDC_PERF_VM_GROUP: u32 = 206;
pub const IDC_PERF_VM_ALLOCD_LABEL: u32 = 207;
pub const IDC_PERF_TEXT: u32 = 208;
pub const IDC_PERF_CACHE_GROUP: u32 = 209;
pub const IDC_PERF_CACHE_TEXT: u32 = 210;
pub const IDC_PERF_CACHE_APPLICATION: u32 = 211;
pub const IDC_PERF_CACHE_SYSTEM: u32 = 212;
pub const IDC_PERF_VM_ALLOCD_TEXT: u32 = 213;
pub const IDC_PERF_TEXT2: u32 = 214;
pub const IDC_PERF_CACHE_TEXT2: u32 = 215;

// Environment Variables sub-dialog (IDD_ENVVARS 105) control IDs
pub const IDC_ENVVAR_SYS_LB_SYSVARS: u32 = 400;
pub const IDC_ENVVAR_SYS_LB_USERVARS: u32 = 402;
pub const IDC_ENVVAR_SYS_NEWSV: u32 = 407;
pub const IDC_ENVVAR_SYS_EDITSV: u32 = 408;
pub const IDC_ENVVAR_SYS_DELSV: u32 = 409;
pub const IDC_ENVVAR_SYS_USERGROUP: u32 = 411;
pub const IDC_ENVVAR_SYS_NEWUV: u32 = 412;
pub const IDC_ENVVAR_SYS_EDITUV: u32 = 413;
pub const IDC_ENVVAR_SYS_NDELUV: u32 = 414;
pub const IDC_ENVVAR_SYS_SYSGROUP: u32 = 415;

// Environment Variable Editor modal (IDD_ENVVAREDIT 42) control IDs
pub const IDC_ENVVAR_EDIT_NAME_LABEL: u32 = 100;
pub const IDC_ENVVAR_EDIT_NAME: u32 = 101;
pub const IDC_ENVVAR_EDIT_VALUE_LABEL: u32 = 102;
pub const IDC_ENVVAR_EDIT_VALUE: u32 = 103;

// Startup and Recovery sub-dialog (IDD_STARTUP 104) control IDs
pub const IDC_STARTUP_SYS_OS: u32 = 300;
pub const IDC_STARTUP_SYS_SECONDS: u32 = 301;
pub const IDC_STARTUP_SYS_SECSCROLL: u32 = 302;
pub const IDC_STARTUP_SYS_ENABLECOUNTDOWN: u32 = 303;
pub const IDC_STARTUP_SYSTEM_GRP: u32 = 304;
pub const IDC_STARTUP_SYS_SECONDS_LABEL: u32 = 305;
pub const IDC_STARTUP_SYS_EDIT_LABEL: u32 = 306;
pub const IDC_SYS_EDIT_BUTTION: u32 = 307;
pub const IDC_STARTUP_SYS_OS_LABEL: u32 = 308;
pub const IDC_STARTUP_AUTOLKG: u32 = 309;
pub const IDC_STARTUP_AUTOLKG_SECONDS_LABEL: u32 = 310;
pub const IDC_STARTUP_AUTOLKG_SECONDS: u32 = 311;
pub const IDC_STARTUP_AUTOLKG_SECSCROLL: u32 = 312;
pub const IDC_STARTUP_CDMP_GRP: u32 = 601;
pub const IDC_STARTUP_CDMP_LOG: u32 = 603;
pub const IDC_STARTUP_CDMP_SEND: u32 = 604;
pub const IDC_STARTUP_CDMP_FILENAME: u32 = 606;
pub const IDC_STARTUP_CDMP_OVERWRITE: u32 = 607;
pub const IDC_STARTUP_CDMP_AUTOREBOOT: u32 = 608;
pub const IDC_STARTUP_CDMP_TYPE: u32 = 610;
pub const IDC_STARTUP_CDMP_FILE_LABEL: u32 = 611;
pub const IDC_STARTUP_CDMP_DEBUGINFO_GROUP: u32 = 612;

// Virtual Memory sub-dialog (DLG_VIRTUALMEM 41) control IDs
pub const IDD_VM_DRIVE_HDR: u32 = 1140;
pub const IDD_VM_PF_SIZE_LABEL: u32 = 1142;
pub const IDD_VM_DRIVE_LABEL: u32 = 1144;
pub const IDD_VM_SPACE_LABEL: u32 = 1146;
pub const IDD_VM_MIN_LABEL: u32 = 1148;
pub const IDD_VM_RECOMMEND_LABEL: u32 = 1150;
pub const IDD_VM_ALLOCD_LABEL: u32 = 1152;
pub const IDD_VM_VOLUMES: u32 = 1160;
pub const IDD_VM_SF_DRIVE: u32 = 1161;
pub const IDD_VM_SF_SPACE: u32 = 1162;
pub const IDD_VM_SF_SIZE: u32 = 1163;
pub const IDD_VM_SF_SIZEMAX: u32 = 1164;
pub const IDD_VM_SF_SET: u32 = 1165;
pub const IDD_VM_MIN: u32 = 1166;
pub const IDD_VM_RECOMMEND: u32 = 1167;
pub const IDD_VM_ALLOCD: u32 = 1168;
pub const IDD_VM_ST_INITSIZE: u32 = 1169;
pub const IDD_VM_ST_MAXSIZE: u32 = 1170;
pub const IDD_VM_CUSTOMSIZE_RADIO: u32 = 1176;
pub const IDD_VM_RAMBASED_RADIO: u32 = 1177;
pub const IDD_VM_NOPAGING_RADIO: u32 = 1178;

// User Profiles sub-dialog (IDD_USERPROFILE 100) control IDs
pub const IDC_UP_LISTVIEW: u32 = 1000;
pub const IDC_UP_DELETE: u32 = 1001;
pub const IDC_UP_TYPE: u32 = 1002;
pub const IDC_UP_COPY: u32 = 1003;
pub const IDC_UP_ICON: u32 = 1004;
pub const IDC_UP_TEXT: u32 = 1005;
pub const IDC_UP_UPLINK: u32 = 1006;

// System Restore page (IDD_SYSTEM_RESTORE 3000) control IDs
pub const IDC_SR_TURN_OFF_ALL: u32 = 3001;
pub const IDC_SR_DRIVES_GROUP: u32 = 3002;
pub const IDC_SR_DRIVES_LIST: u32 = 3003;
pub const IDC_SR_SETTINGS_BTN: u32 = 3004;
pub const IDC_SR_STATUS_TEXT: u32 = 3005;
pub const IDC_SR_USAGE_SLIDER: u32 = 3006;
pub const IDC_SR_USAGE_VALUE: u32 = 3007;

// Remote page (IDD_REMOTE 3100) control IDs
pub const IDC_REMOTE_ASSIST_GROUP: u32 = 3101;
pub const IDC_REMOTE_ASSIST_ENABLE: u32 = 3102;
pub const IDC_REMOTE_ASSIST_ADV: u32 = 3103;
pub const IDC_REMOTE_DESKTOP_GROUP: u32 = 3104;
pub const IDC_REMOTE_DESKTOP_ENABLE: u32 = 3105;
pub const IDC_REMOTE_DESKTOP_USERS: u32 = 3106;
pub const IDC_REMOTE_DESKTOP_NAME: u32 = 3107;

// ---------------------------------------------------------------------------
// Edition icon & metadata table across all 10 Windows editions
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SysdmEdition {
    Win95,
    WinNt4,
    Win98,
    WinMe,
    Win2k,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SysdmEditionSpec {
    pub edition: SysdmEdition,
    pub slug: &'static str,
    pub icon_16: &'static str,
    pub icon_32: &'static str,
    pub public_icon_16: &'static str,
    pub public_icon_32: &'static str,
    pub os_name: &'static str,
    pub os_edition_line: &'static str,
    pub os_version_line: &'static str,
    pub service_pack_line: &'static str,
    pub base_units: DialogBaseUnits,
    pub has_computer_name_tab: bool,
    pub has_system_restore_tab: bool,
    pub has_remote_tab: bool,
}

pub const SYSDM_EDITION_SPECS: &[SysdmEditionSpec] = &[
    SysdmEditionSpec {
        edition: SysdmEdition::Win95,
        slug: "win95",
        icon_16: "/icons/windows-real/cpl/win95/system-16.png",
        icon_32: "/icons/windows-real/cpl/win95/system-32.png",
        public_icon_16: "public/icons/windows-real/cpl/win95/system-16.png",
        public_icon_32: "public/icons/windows-real/cpl/win95/system-32.png",
        os_name: "Microsoft Windows 95",
        os_edition_line: "4.00.950 B",
        os_version_line: "OSR2",
        service_pack_line: "",
        base_units: DialogBaseUnits::MS_SHELL_DLG_8,
        has_computer_name_tab: false,
        has_system_restore_tab: false,
        has_remote_tab: false,
    },
    SysdmEditionSpec {
        edition: SysdmEdition::WinNt4,
        slug: "winnt4",
        icon_16: "/icons/windows-real/cpl/winnt4/system-16.png",
        icon_32: "/icons/windows-real/cpl/winnt4/system-32.png",
        public_icon_16: "public/icons/windows-real/cpl/winnt4/system-16.png",
        public_icon_32: "public/icons/windows-real/cpl/winnt4/system-32.png",
        os_name: "Microsoft Windows NT",
        os_edition_line: "4.00.1381",
        os_version_line: "Workstation",
        service_pack_line: "Service Pack 6a",
        base_units: DialogBaseUnits::MS_SHELL_DLG_8,
        has_computer_name_tab: false,
        has_system_restore_tab: false,
        has_remote_tab: false,
    },
    SysdmEditionSpec {
        edition: SysdmEdition::Win98,
        slug: "win98",
        icon_16: "/icons/windows-real/cpl/win98/system-16.png",
        icon_32: "/icons/windows-real/cpl/win98/system-32.png",
        public_icon_16: "public/icons/windows-real/cpl/win98/system-16.png",
        public_icon_32: "public/icons/windows-real/cpl/win98/system-32.png",
        os_name: "Microsoft Windows 98",
        os_edition_line: "Second Edition",
        os_version_line: "4.10.2222 A",
        service_pack_line: "",
        base_units: DialogBaseUnits::MS_SHELL_DLG_8,
        has_computer_name_tab: false,
        has_system_restore_tab: false,
        has_remote_tab: false,
    },
    SysdmEditionSpec {
        edition: SysdmEdition::WinMe,
        slug: "winme",
        icon_16: "/icons/windows-real/cpl/winme/system-16.png",
        icon_32: "/icons/windows-real/cpl/winme/system-32.png",
        public_icon_16: "public/icons/windows-real/cpl/winme/system-16.png",
        public_icon_32: "public/icons/windows-real/cpl/winme/system-32.png",
        os_name: "Microsoft Windows Millennium Edition",
        os_edition_line: "4.90.3000",
        os_version_line: "",
        service_pack_line: "",
        base_units: DialogBaseUnits::MS_SHELL_DLG_8,
        has_computer_name_tab: false,
        has_system_restore_tab: true,
        has_remote_tab: false,
    },
    SysdmEditionSpec {
        edition: SysdmEdition::Win2k,
        slug: "win2k",
        icon_16: "/icons/windows-real/cpl/win2k/system-16.png",
        icon_32: "/icons/windows-real/cpl/win2k/system-32.png",
        public_icon_16: "public/icons/windows-real/cpl/win2k/system-16.png",
        public_icon_32: "public/icons/windows-real/cpl/win2k/system-32.png",
        os_name: "Microsoft Windows 2000",
        os_edition_line: "5.00.2195",
        os_version_line: "Professional",
        service_pack_line: "Service Pack 4",
        base_units: DialogBaseUnits::TAHOMA_8,
        has_computer_name_tab: true,
        has_system_restore_tab: false,
        has_remote_tab: false,
    },
    SysdmEditionSpec {
        edition: SysdmEdition::WinXp,
        slug: "winxp",
        icon_16: "/icons/windows-real/cpl/winxp/system-16.png",
        icon_32: "/icons/windows-real/cpl/winxp/system-32.png",
        public_icon_16: "public/icons/windows-real/cpl/winxp/system-16.png",
        public_icon_32: "public/icons/windows-real/cpl/winxp/system-32.png",
        os_name: "Microsoft Windows XP",
        os_edition_line: "Professional",
        os_version_line: "Version 2002",
        service_pack_line: "Service Pack 3",
        base_units: DialogBaseUnits::TAHOMA_8,
        has_computer_name_tab: true,
        has_system_restore_tab: true,
        has_remote_tab: true,
    },
    SysdmEditionSpec {
        edition: SysdmEdition::Win7,
        slug: "win7",
        icon_16: "/icons/windows-real/cpl/win7/system-16.png",
        icon_32: "/icons/windows-real/cpl/win7/system-32.png",
        public_icon_16: "public/icons/windows-real/cpl/win7/system-16.png",
        public_icon_32: "public/icons/windows-real/cpl/win7/system-32.png",
        os_name: "Windows 7",
        os_edition_line: "Professional",
        os_version_line: "Build 7601",
        service_pack_line: "Service Pack 1",
        base_units: DialogBaseUnits::SEGOE_UI_9,
        has_computer_name_tab: true,
        has_system_restore_tab: true,
        has_remote_tab: true,
    },
    SysdmEditionSpec {
        edition: SysdmEdition::Win81,
        slug: "win81",
        icon_16: "/icons/windows-real/cpl/win81/system-16.png",
        icon_32: "/icons/windows-real/cpl/win81/system-32.png",
        public_icon_16: "public/icons/windows-real/cpl/win81/system-16.png",
        public_icon_32: "public/icons/windows-real/cpl/win81/system-32.png",
        os_name: "Windows 8.1",
        os_edition_line: "Pro",
        os_version_line: "Build 9600",
        service_pack_line: "",
        base_units: DialogBaseUnits::SEGOE_UI_9,
        has_computer_name_tab: true,
        has_system_restore_tab: true,
        has_remote_tab: true,
    },
    SysdmEditionSpec {
        edition: SysdmEdition::Win10,
        slug: "win10",
        icon_16: "/icons/windows-real/cpl/win10/system-16.png",
        icon_32: "/icons/windows-real/cpl/win10/system-32.png",
        public_icon_16: "public/icons/windows-real/cpl/win10/system-16.png",
        public_icon_32: "public/icons/windows-real/cpl/win10/system-32.png",
        os_name: "Windows 10",
        os_edition_line: "Pro",
        os_version_line: "Version 22H2",
        service_pack_line: "OS Build 19045",
        base_units: DialogBaseUnits::SEGOE_UI_9,
        has_computer_name_tab: true,
        has_system_restore_tab: true,
        has_remote_tab: true,
    },
    SysdmEditionSpec {
        edition: SysdmEdition::Win11,
        slug: "win11",
        icon_16: "/icons/windows-real/cpl/win11/system-16.png",
        icon_32: "/icons/windows-real/cpl/win11/system-32.png",
        public_icon_16: "public/icons/windows-real/cpl/win11/system-16.png",
        public_icon_32: "public/icons/windows-real/cpl/win11/system-32.png",
        os_name: "Windows 11",
        os_edition_line: "Pro",
        os_version_line: "Version 23H2",
        service_pack_line: "OS Build 22631",
        base_units: DialogBaseUnits::SEGOE_UI_9,
        has_computer_name_tab: true,
        has_system_restore_tab: true,
        has_remote_tab: true,
    },
];

pub fn edition_spec(edition: SysdmEdition) -> &'static SysdmEditionSpec {
    SYSDM_EDITION_SPECS
        .iter()
        .find(|s| s.edition == edition)
        .unwrap_or(&SYSDM_EDITION_SPECS[5])
}

pub fn edition_from_slug(slug: &str) -> Option<SysdmEdition> {
    SYSDM_EDITION_SPECS
        .iter()
        .find(|s| s.slug.eq_ignore_ascii_case(slug))
        .map(|s| s.edition)
}

// ---------------------------------------------------------------------------
// String table (authentic sysdm.rc RT_STRING entries)
// ---------------------------------------------------------------------------

pub const SYSDM_STRING_TABLE: &[(u32, &'static str)] = &[
    (IDS_NAME, "System"),
    (
        IDS_INFO,
        "See information about your computer system, and change settings for hardware, performance, and automatic updates.",
    ),
    (IDS_TITLE, "System Properties"),
    (IDS_PERFOPTIONS, "Performance Options"),
    (IDS_SYSDM_TITLE, "System Control Panel Applet"),
    (IDS_NEW_SYSVAR_CAPTION, "New System Variable"),
    (IDS_EDIT_SYSVAR_CAPTION, "Edit System Variable"),
    (IDS_NEW_USERVAR_CAPTION, "New User Variable"),
    (IDS_EDIT_USERVAR_CAPTION, "Edit User Variable"),
    (IDS_PROPSHEET_TITLE_GENERAL, "General"),
    (IDS_PROPSHEET_TITLE_HARDWARE, "Hardware"),
    (IDS_PROPSHEET_TITLE_ADVANCED, "Advanced"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    SYSDM_STRING_TABLE
        .iter()
        .find(|(sid, _)| *sid == id)
        .map(|(_, s)| *s)
}

// ---------------------------------------------------------------------------
// Authentic PE RT_DIALOG RecompControlSpec & RecompDialogSpec templates
// ---------------------------------------------------------------------------

pub const DLG_GENERAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_GEN_WINDOWS_IMAGE,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_BITMAP | SS_CENTERIMAGE | SS_REALSIZECONTROL,
        ex_style: 0,
        x: 7,
        y: 11,
        cx: 120,
        cy: 98,
    },
    RecompControlSpec {
        id: IDC_TEXT_1,
        class_name: "STATIC",
        text: "System:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 129,
        y: 11,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_VERSION_0,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 141,
        y: 22,
        cx: 100,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_VERSION_1,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 141,
        y: 33,
        cx: 100,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_VERSION_2,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 141,
        y: 44,
        cx: 100,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_SERVICE_PACK,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 141,
        y: 55,
        cx: 100,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_TEXT_3,
        class_name: "STATIC",
        text: "Registered to:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 129,
        y: 71,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_REGISTERED_0,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
        ex_style: 0,
        x: 141,
        y: 82,
        cx: 100,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_REGISTERED_1,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
        ex_style: 0,
        x: 141,
        y: 93,
        cx: 100,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_REGISTERED_2,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
        ex_style: 0,
        x: 141,
        y: 104,
        cx: 100,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_REGISTERED_3,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
        ex_style: 0,
        x: 141,
        y: 115,
        cx: 100,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_OEM_NUDGE,
        class_name: "STATIC",
        text: "Manufactured and supported by:",
        style: WS_CHILD | SS_CENTER,
        ex_style: 0,
        x: 7,
        y: 134,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_MACHINE,
        class_name: "STATIC",
        text: "Computer:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 129,
        y: 126,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_OEM_IMAGE,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_BITMAP | SS_CENTERIMAGE | SS_REALSIZECONTROL,
        ex_style: 0,
        x: 7,
        y: 144,
        cx: 120,
        cy: 70,
    },
    RecompControlSpec {
        id: IDC_GEN_MACHINE_0,
        class_name: "Link Window",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_MAXIMIZEBOX,
        ex_style: 0,
        x: 141,
        y: 137,
        cx: 110,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_MACHINE_1,
        class_name: "Link Window",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_MAXIMIZEBOX,
        ex_style: 0,
        x: 141,
        y: 148,
        cx: 110,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_MACHINE_2,
        class_name: "Link Window",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_MAXIMIZEBOX,
        ex_style: 0,
        x: 141,
        y: 159,
        cx: 110,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_MACHINE_3,
        class_name: "Link Window",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_MAXIMIZEBOX,
        ex_style: 0,
        x: 141,
        y: 170,
        cx: 110,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_MACHINE_4,
        class_name: "Link Window",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_MAXIMIZEBOX,
        ex_style: 0,
        x: 141,
        y: 181,
        cx: 110,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_MACHINE_5,
        class_name: "Link Window",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_MAXIMIZEBOX,
        ex_style: 0,
        x: 141,
        y: 192,
        cx: 110,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GEN_OEM_SUPPORT,
        class_name: "BUTTON",
        text: "&Support Information",
        style: WS_CHILD | WS_DISABLED | BS_PUSHBUTTON,
        ex_style: 0,
        x: 141,
        y: 206,
        cx: 80,
        cy: 14,
    },
];

pub const DLG_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_GENERAL,
    title: "General",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS | WS_POPUP | WS_VISIBLE,
    ex_style: 0,
    x: 32,
    y: 10,
    cx: 256,
    cy: 218,
    controls: DLG_GENERAL_CONTROLS,
};

pub const DLG_NETID_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NETID_COMPUTER_ICON,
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
        id: IDC_NETID_IDENTIFICATION_TEXT,
        class_name: "STATIC",
        text: "Windows uses the following information to identify your computer on the network.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 40,
        y: 9,
        cx: 205,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Computer &description:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 35,
        cx: 77,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_NETID_DESCRIPTION_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 90,
        y: 33,
        cx: 155,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_NETID_FULL_NAME_STATIC,
        class_name: "STATIC",
        text: "Full computer name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 70,
        cx: 77,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_NETID_FULL_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
        ex_style: 0,
        x: 90,
        y: 70,
        cx: 155,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_NETID_MEMBER_OF,
        class_name: "STATIC",
        text: "Workgroup:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 85,
        cx: 77,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_NETID_DOMAIN,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
        ex_style: 0,
        x: 90,
        y: 85,
        cx: 155,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_NETID_CLICK_MESSAGE1,
        class_name: "STATIC",
        text: "To use the Network Identification Wizard to join a domain and create a local user account, click Network ID.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 106,
        cx: 178,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_NETID_ACCOUNT_WIZARD,
        class_name: "BUTTON",
        text: "&Network ID",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 106,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NETID_CLICK_MESSAGE2,
        class_name: "STATIC",
        text: "To rename this computer or join a domain, click Change.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 137,
        cx: 178,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_NETID_CHANGE,
        class_name: "BUTTON",
        text: "&Change...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 137,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NETID_WARNING_ICON,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | SS_ICON,
        ex_style: 0,
        x: 7,
        y: 194,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_NETID_REBOOT_MESSAGE,
        class_name: "STATIC",
        text: "Changes will take effect after you restart this computer.",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 25,
        y: 196,
        cx: 209,
        cy: 16,
    },
];

pub const DLG_NETID: RecompDialogSpec = RecompDialogSpec {
    res_id: NETID_IDD_NETID,
    title: "Computer Name",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | WS_POPUP | WS_VISIBLE | WS_CAPTION,
    ex_style: 0,
    x: 6,
    y: 18,
    cx: 252,
    cy: 218,
    controls: DLG_NETID_CONTROLS,
};

pub const DLG_NETID_CHANGES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NETID_MESSAGE,
        class_name: "STATIC",
        text: "You can change the name and the membership of this computer. Changes may affect access to network resources.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 200,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Computer name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 43,
        cx: 52,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_NETID_NEW_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL | ES_OEMCONVERT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 53,
        cx: 200,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NETID_FULL_LABEL,
        class_name: "STATIC",
        text: "Full computer name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 72,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NETID_FULL_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_READONLY,
        ex_style: 0,
        x: 7,
        y: 82,
        cx: 200,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NETID_MORE,
        class_name: "BUTTON",
        text: "&More...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 157,
        y: 102,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NETID_GROUP,
        class_name: "BUTTON",
        text: "Member of",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 121,
        cx: 200,
        cy: 73,
    },
    RecompControlSpec {
        id: IDC_NETID_DOMAIN_BUTTON,
        class_name: "BUTTON",
        text: "&Domain:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 17,
        y: 132,
        cx: 119,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NETID_DOMAIN,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_GROUP | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 28,
        y: 142,
        cx: 169,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NETID_WORKGROUP_BUTTON,
        class_name: "BUTTON",
        text: "&Workgroup:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 17,
        y: 161,
        cx: 119,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NETID_WORKGROUP,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | ES_UPPERCASE
            | ES_AUTOHSCROLL
            | ES_OEMCONVERT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 28,
        y: 172,
        cx: 169,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 103,
        y: 200,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 157,
        y: 200,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_NETID_CHANGES: RecompDialogSpec = RecompDialogSpec {
    res_id: NETID_IDD_CHANGES,
    title: "Computer Name Changes",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_CONTEXTHELP | WS_POPUP | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 214,
    cy: 221,
    controls: DLG_NETID_CHANGES_CONTROLS,
};

// Hardware tab (IDD_HARDWARE 2000): exact offsets from sysdm.rc
// HW_GROUP1_OFFSET = 12, HW_GROUP2_OFFSET = 79, HW_GROUP3_OFFSET = 149
pub const DLG_HARDWARE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Add Hardware Wizard",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 12,
        cx: 242,
        cy: 62,
    },
    RecompControlSpec {
        id: IDC_WIZARD_ICON,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ICON | SS_REALSIZECONTROL,
        ex_style: 0,
        x: 14,
        y: 24,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_WIZARD_TEXT,
        class_name: "STATIC",
        text: "The Add Hardware Wizard helps you install hardware.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 45,
        y: 24,
        cx: 195,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_WIZARD_START,
        class_name: "BUTTON",
        text: "Add &Hardware Wizard",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 144,
        y: 53,
        cx: 98,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Device Manager",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 79,
        cx: 242,
        cy: 65,
    },
    RecompControlSpec {
        id: IDC_DEVMGR_ICON,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ICON | SS_REALSIZECONTROL,
        ex_style: 0,
        x: 14,
        y: 91,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_DEVMGR_TEXT,
        class_name: "STATIC",
        text: "The Device Manager lists all the hardware devices installed on your computer. Use the Device Manager to change the properties of any device.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 45,
        y: 91,
        cx: 195,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_DRIVER_SIGNING,
        class_name: "BUTTON",
        text: "Driver &Signing",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 41,
        y: 123,
        cx: 98,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DEVMGR_START,
        class_name: "BUTTON",
        text: "&Device Manager",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 143,
        y: 123,
        cx: 98,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Hardware Profiles",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 149,
        cx: 242,
        cy: 62,
    },
    RecompControlSpec {
        id: IDC_HWPROFILES_ICON,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ICON | SS_REALSIZECONTROL,
        ex_style: 0,
        x: 14,
        y: 161,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_HWPROFILES_START_TEXT,
        class_name: "STATIC",
        text: "Hardware profiles provide a way for you to set up and store different hardware configurations.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 45,
        y: 161,
        cx: 195,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_HWPROFILES_START,
        class_name: "BUTTON",
        text: "Hardware &Profiles",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 144,
        y: 190,
        cx: 98,
        cy: 14,
    },
];

pub const DLG_HARDWARE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_HARDWARE,
    title: "Hardware",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_DISABLED | WS_CAPTION,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 256,
    cy: 226,
    controls: DLG_HARDWARE_CONTROLS,
};

pub const DLG_HWPROFILES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDD_HWP_UNUSED_1,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ICON | SS_REALSIZECONTROL,
        ex_style: 0,
        x: 8,
        y: 11,
        cx: 18,
        cy: 20,
    },
    RecompControlSpec {
        id: IDD_HWP_UNUSED_2,
        class_name: "STATIC",
        text: "You can set up hardware profiles for different hardware configurations. At startup, you can choose the profile you want to use.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 46,
        y: 11,
        cx: 188,
        cy: 25,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Available hardware profiles:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 41,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_HWP_PROFILES,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | LBS_NOTIFY | WS_VSCROLL | WS_TABSTOP | WS_GROUP,
        ex_style: WS_EX_CLIENTEDGE,
        x: 8,
        y: 52,
        cx: 215,
        cy: 54,
    },
    RecompControlSpec {
        id: IDD_HWP_ORDERUP,
        class_name: "BUTTON",
        text: "Up",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_ICON | BS_CENTER | BS_VCENTER,
        ex_style: 0,
        x: 232,
        y: 59,
        cx: 15,
        cy: 15,
    },
    RecompControlSpec {
        id: IDD_HWP_ORDERDOWN,
        class_name: "BUTTON",
        text: "Down",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_ICON | BS_CENTER | BS_VCENTER,
        ex_style: 0,
        x: 232,
        y: 79,
        cx: 15,
        cy: 15,
    },
    RecompControlSpec {
        id: IDD_HWP_PROPERTIES,
        class_name: "BUTTON",
        text: "&Properties",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 106,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HWP_COPY,
        class_name: "BUTTON",
        text: "&Copy",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 63,
        y: 106,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HWP_RENAME,
        class_name: "BUTTON",
        text: "&Rename",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 106,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HWP_DELETE,
        class_name: "BUTTON",
        text: "&Delete",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 173,
        y: 106,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_HWP_ST_MULTIPLE,
        class_name: "BUTTON",
        text: "Hardware profiles selection",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 130,
        cx: 240,
        cy: 75,
    },
    RecompControlSpec {
        id: IDD_HWP_UNUSED_3,
        class_name: "STATIC",
        text: "When Windows starts:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 142,
        cx: 210,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_HWP_WAITFOREVER,
        class_name: "BUTTON",
        text: "&Wait until I select a hardware profile",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 158,
        cx: 133,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_HWP_WAITUSER,
        class_name: "BUTTON",
        text: "&Select the first profile listed if I don't select a profile in",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 173,
        cx: 190,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_HWP_SECONDS,
        class_name: "EDIT",
        text: "30",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP,
        ex_style: WS_EX_CLIENTEDGE,
        x: 25,
        y: 185,
        cx: 35,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_HWP_SECSCROLL,
        class_name: "msctls_updown32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | UDS_AUTOBUDDY
            | UDS_ALIGNRIGHT
            | UDS_ARROWKEYS
            | UDS_NOTHOUSANDS
            | UDS_SETBUDDYINT,
        ex_style: 0,
        x: 25,
        y: 185,
        cx: 7,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_HWP_WAITUSER_TEXT_1,
        class_name: "STATIC",
        text: "seconds",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 65,
        y: 187,
        cx: 35,
        cy: 8,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 143,
        y: 213,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 197,
        y: 213,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_HWPROFILES_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: DLG_HWPROFILES,
    title: "Hardware Profiles",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS | WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_CONTEXTHELP,
    ex_style: 0,
    x: 6,
    y: 18,
    cx: 254,
    cy: 234,
    controls: DLG_HWPROFILES_CONTROLS,
};

// Advanced tab (IDD_ADVANCED 115): exact macro-expanded offsets from sysdm.rc
// GROUPBOXHEIGHT = 53, FIRST = 22, SECOND = 79, THIRD = 136, OTHERBUTTONS = 196
pub const DLG_ADVANCED_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "You must be logged on as an Administrator to make most of these changes.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 246,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Performance",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 22,
        cx: 242,
        cy: 53,
    },
    RecompControlSpec {
        id: IDC_ADV_PERF_TEXT,
        class_name: "STATIC",
        text: "Visual effects, processor scheduling, memory usage, and virtual memory",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 34,
        cx: 226,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_ADV_PERF_BTN,
        class_name: "BUTTON",
        text: "&Settings",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 193,
        y: 54,
        cx: 49,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "User Profiles",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 79,
        cx: 242,
        cy: 53,
    },
    RecompControlSpec {
        id: IDC_ADV_PROF_TEXT,
        class_name: "STATIC",
        text: "Desktop settings related to your logon",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 91,
        cx: 226,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_ADV_PROF_BTN,
        class_name: "BUTTON",
        text: "S&ettings",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 193,
        y: 111,
        cx: 49,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Startup and Recovery",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 136,
        cx: 242,
        cy: 53,
    },
    RecompControlSpec {
        id: IDC_ADV_RECOVERY_TEXT,
        class_name: "STATIC",
        text: "System startup, system failure, and debugging information",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 148,
        cx: 226,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_ADV_RECOVERY_BTN,
        class_name: "BUTTON",
        text: "Se&ttings",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 193,
        y: 168,
        cx: 49,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ADV_ENV_BTN,
        class_name: "BUTTON",
        text: "Enviro&nment Variables",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 75,
        y: 196,
        cx: 85,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ADV_PFR_BTN,
        class_name: "BUTTON",
        text: "E&rror Reporting",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 164,
        y: 196,
        cx: 85,
        cy: 14,
    },
];

pub const DLG_ADVANCED: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ADVANCED,
    title: "Advanced",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_DISABLED | WS_CAPTION,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 256,
    cy: 226,
    controls: DLG_ADVANCED_CONTROLS,
};

// Visual Effects page (IDD_VISUALEFFECTS 112)
pub const DLG_VISUALEFFECTS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_VFX_TITLE,
        class_name: "STATIC",
        text: "Select the settings you want to use for the appearance and performance of Windows on this computer.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 6,
        cx: 208,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_VFX_AUTO,
        class_name: "BUTTON",
        text: "&Let Windows choose what's best for my computer",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 7,
        y: 32,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_VFX_BESTLOOKS,
        class_name: "BUTTON",
        text: "Adjust for &best appearance",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 7,
        y: 44,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_VFX_BESTPERF,
        class_name: "BUTTON",
        text: "Adjust for best &performance",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 7,
        y: 56,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_VFX_CUSTOM,
        class_name: "BUTTON",
        text: "&Custom:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 7,
        y: 68,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_VFX_TREE,
        class_name: "SysTreeView32",
        text: "Tree1",
        style: WS_CHILD | WS_VISIBLE | TVS_LINESATROOT | TVS_DISABLEDRAGDROP | WS_BORDER | WS_TABSTOP,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 80,
        cx: 213,
        cy: 109,
    },
];

pub const DLG_VISUALEFFECTS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_VISUALEFFECTS,
    title: "Visual Effects",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS | WS_SYSMENU | WS_POPUP | WS_VISIBLE | DS_CONTEXTHELP,
    ex_style: 0,
    x: 6,
    y: 18,
    cx: 227,
    cy: 191,
    controls: DLG_VISUALEFFECTS_CONTROLS,
};

// Performance Options -> Advanced page (IDD_ADVANCEDPERF 103)
pub const DLG_ADVANCEDPERF_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PERF_GROUP,
        class_name: "BUTTON",
        text: "Processor scheduling",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 8,
        cx: 213,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_PERF_TEXT,
        class_name: "STATIC",
        text: "By default, the computer is set to use a greater share of processor time to run your programs.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 20,
        cx: 199,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_PERF_TEXT2,
        class_name: "STATIC",
        text: "Adjust for best performance of:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 40,
        cx: 199,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_PERF_WORKSTATION,
        class_name: "BUTTON",
        text: "&Programs",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 52,
        cx: 75,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PERF_SERVER,
        class_name: "BUTTON",
        text: "Background &services",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 96,
        y: 52,
        cx: 85,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PERF_CACHE_GROUP,
        class_name: "BUTTON",
        text: "Memory usage",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 79,
        cx: 213,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_PERF_CACHE_TEXT,
        class_name: "STATIC",
        text: "By default, the computer is set to use a greater share of memory to run your programs.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 91,
        cx: 199,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_PERF_CACHE_TEXT2,
        class_name: "STATIC",
        text: "Adjust for best performance of:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 111,
        cx: 199,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_PERF_CACHE_APPLICATION,
        class_name: "BUTTON",
        text: "P&rograms",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 123,
        cx: 75,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PERF_CACHE_SYSTEM,
        class_name: "BUTTON",
        text: "Sys&tem cache",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 96,
        y: 123,
        cx: 85,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PERF_VM_GROUP,
        class_name: "BUTTON",
        text: "Virtual memory",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 150,
        cx: 213,
        cy: 66,
    },
    RecompControlSpec {
        id: IDC_PERF_VM_ALLOCD_TEXT,
        class_name: "STATIC",
        text: "A paging file is an area on the hard disk that Windows uses as if it were RAM.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 162,
        cx: 199,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_PERF_VM_ALLOCD_LABEL,
        class_name: "STATIC",
        text: "Total paging file size for all drives:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 182,
        cx: 125,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_PERF_VM_ALLOCD,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 147,
        y: 182,
        cx: 50,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_PERF_CHANGE,
        class_name: "BUTTON",
        text: "&Change",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 163,
        y: 195,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ADVANCEDPERF: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ADVANCEDPERF,
    title: "Advanced",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS | WS_SYSMENU | WS_POPUP | WS_VISIBLE | DS_CONTEXTHELP,
    ex_style: 0,
    x: 6,
    y: 18,
    cx: 227,
    cy: 223,
    controls: DLG_ADVANCEDPERF_CONTROLS,
};

// Environment Variables sub-dialog (IDD_ENVVARS 105)
pub const DLG_ENVVARS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ENVVAR_SYS_USERGROUP,
        class_name: "BUTTON",
        text: "&User variables",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 12,
        cx: 238,
        cy: 100,
    },
    RecompControlSpec {
        id: IDC_ENVVAR_SYS_LB_USERVARS,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS
            | LVS_SORTASCENDING
            | LVS_NOSORTHEADER
            | WS_VSCROLL
            | WS_HSCROLL
            | WS_TABSTOP,
        ex_style: WS_EX_CLIENTEDGE,
        x: 14,
        y: 25,
        cx: 224,
        cy: 58,
    },
    RecompControlSpec {
        id: IDC_ENVVAR_SYS_NEWUV,
        class_name: "BUTTON",
        text: "&New",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 80,
        y: 90,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ENVVAR_SYS_EDITUV,
        class_name: "BUTTON",
        text: "&Edit",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 134,
        y: 90,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ENVVAR_SYS_NDELUV,
        class_name: "BUTTON",
        text: "&Delete",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 188,
        y: 90,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ENVVAR_SYS_SYSGROUP,
        class_name: "BUTTON",
        text: "&System variables",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 116,
        cx: 238,
        cy: 100,
    },
    RecompControlSpec {
        id: IDC_ENVVAR_SYS_LB_SYSVARS,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS
            | LVS_SORTASCENDING
            | LVS_NOSORTHEADER
            | WS_VSCROLL
            | WS_HSCROLL
            | WS_TABSTOP,
        ex_style: WS_EX_CLIENTEDGE,
        x: 14,
        y: 129,
        cx: 224,
        cy: 58,
    },
    RecompControlSpec {
        id: IDC_ENVVAR_SYS_NEWSV,
        class_name: "BUTTON",
        text: "Ne&w",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 80,
        y: 194,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ENVVAR_SYS_EDITSV,
        class_name: "BUTTON",
        text: "Ed&it",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 134,
        y: 194,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ENVVAR_SYS_DELSV,
        class_name: "BUTTON",
        text: "De&lete",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 188,
        y: 194,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 141,
        y: 224,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 224,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ENVVARS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ENVVARS,
    title: "Environment Variables",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS | WS_POPUP | WS_VISIBLE | WS_SYSMENU | DS_CONTEXTHELP,
    ex_style: 0,
    x: 6,
    y: 18,
    cx: 252,
    cy: 245,
    controls: DLG_ENVVARS_CONTROLS,
};

// Environment Variable Editor modal (IDD_ENVVAREDIT 42)
pub const DLG_ENVVAREDIT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ENVVAR_EDIT_NAME_LABEL,
        class_name: "STATIC",
        text: "Variable &name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 14,
        cx: 50,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_ENVVAR_EDIT_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 75,
        y: 12,
        cx: 145,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ENVVAR_EDIT_VALUE_LABEL,
        class_name: "STATIC",
        text: "Variable &value:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 32,
        cx: 50,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_ENVVAR_EDIT_VALUE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 75,
        y: 30,
        cx: 145,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 116,
        y: 50,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 170,
        y: 50,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ENVVAREDIT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ENVVAREDIT,
    title: "Edit Environment Variable",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS | WS_POPUP | WS_VISIBLE | WS_SYSMENU | DS_CONTEXTHELP,
    ex_style: 0,
    x: 10,
    y: 15,
    cx: 227,
    cy: 71,
    controls: DLG_ENVVAREDIT_CONTROLS,
};

// Startup and Recovery sub-dialog (IDD_STARTUP 104)
pub const DLG_STARTUP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STARTUP_SYSTEM_GRP,
        class_name: "BUTTON",
        text: "System startup",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 12,
        cx: 238,
        cy: 95,
    },
    RecompControlSpec {
        id: IDC_STARTUP_SYS_OS_LABEL,
        class_name: "STATIC",
        text: "Default operating &system:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 26,
        cx: 100,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STARTUP_SYS_OS,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
        ex_style: 0,
        x: 14,
        y: 37,
        cx: 224,
        cy: 46,
    },
    RecompControlSpec {
        id: IDC_STARTUP_SYS_ENABLECOUNTDOWN,
        class_name: "BUTTON",
        text: "&Time to display list of operating systems:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_CHECKBOX,
        ex_style: 0,
        x: 14,
        y: 56,
        cx: 150,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STARTUP_SYS_SECONDS,
        class_name: "EDIT",
        text: "30",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 179,
        y: 54,
        cx: 30,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STARTUP_SYS_SECSCROLL,
        class_name: "msctls_updown32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | UDS_WRAP
            | UDS_AUTOBUDDY
            | UDS_ALIGNRIGHT
            | UDS_ARROWKEYS
            | UDS_NOTHOUSANDS
            | UDS_SETBUDDYINT,
        ex_style: 0,
        x: 209,
        y: 54,
        cx: 8,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_STARTUP_SYS_SECONDS_LABEL,
        class_name: "STATIC",
        text: "seconds",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 215,
        y: 56,
        cx: 25,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STARTUP_AUTOLKG,
        class_name: "BUTTON",
        text: "Time to &display recovery options when needed:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_CHECKBOX,
        ex_style: 0,
        x: 14,
        y: 70,
        cx: 163,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STARTUP_AUTOLKG_SECONDS,
        class_name: "EDIT",
        text: "30",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 179,
        y: 68,
        cx: 30,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STARTUP_AUTOLKG_SECSCROLL,
        class_name: "msctls_updown32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | UDS_WRAP
            | UDS_AUTOBUDDY
            | UDS_ALIGNRIGHT
            | UDS_ARROWKEYS
            | UDS_NOTHOUSANDS
            | UDS_SETBUDDYINT,
        ex_style: 0,
        x: 209,
        y: 68,
        cx: 8,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_STARTUP_AUTOLKG_SECONDS_LABEL,
        class_name: "STATIC",
        text: "seconds",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 215,
        y: 70,
        cx: 25,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STARTUP_SYS_EDIT_LABEL,
        class_name: "STATIC",
        text: "To edit the startup options file manually, click Edit.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 89,
        cx: 187,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_SYS_EDIT_BUTTION,
        class_name: "BUTTON",
        text: "&Edit",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 188,
        y: 87,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STARTUP_CDMP_GRP,
        class_name: "BUTTON",
        text: "System failure",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 111,
        cx: 238,
        cy: 140,
    },
    RecompControlSpec {
        id: IDC_STARTUP_CDMP_LOG,
        class_name: "BUTTON",
        text: "&Write an event to the system log",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 124,
        cx: 148,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STARTUP_CDMP_SEND,
        class_name: "BUTTON",
        text: "Se&nd an administrative alert",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 138,
        cx: 148,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STARTUP_CDMP_AUTOREBOOT,
        class_name: "BUTTON",
        text: "Automatically &restart",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 152,
        cx: 145,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STARTUP_CDMP_DEBUGINFO_GROUP,
        class_name: "BUTTON",
        text: "Write debugging information",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 12,
        y: 167,
        cx: 227,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_STARTUP_CDMP_TYPE,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | CBS_SORT | WS_VSCROLL | WS_TABSTOP,
        ex_style: 0,
        x: 17,
        y: 182,
        cx: 151,
        cy: 49,
    },
    RecompControlSpec {
        id: IDC_STARTUP_CDMP_FILE_LABEL,
        class_name: "STATIC",
        text: "Dump &file:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 17,
        y: 202,
        cx: 150,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STARTUP_CDMP_FILENAME,
        class_name: "EDIT",
        text: "%SystemRoot%\\MEMORY.DMP",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 17,
        y: 210,
        cx: 153,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STARTUP_CDMP_OVERWRITE,
        class_name: "BUTTON",
        text: "&Overwrite any existing file",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 17,
        y: 228,
        cx: 125,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 141,
        y: 259,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 259,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_STARTUP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STARTUP,
    title: "Startup and Recovery",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS | WS_POPUP | WS_VISIBLE | WS_SYSMENU | DS_CONTEXTHELP,
    ex_style: 0,
    x: 6,
    y: 18,
    cx: 252,
    cy: 280,
    controls: DLG_STARTUP_CONTROLS,
};

// Virtual Memory sub-dialog (DLG_VIRTUALMEM 41)
pub const DLG_VIRTUALMEM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDD_VM_DRIVE_HDR,
        class_name: "STATIC",
        text: "&Drive  [Volume Label]",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 71,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_PF_SIZE_LABEL,
        class_name: "STATIC",
        text: "Paging File Size (MB)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 111,
        y: 8,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_VOLUMES,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | LBS_SORT | LBS_USETABSTOPS | WS_VSCROLL | WS_HSCROLL | WS_TABSTOP,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 18,
        cx: 211,
        cy: 52,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Paging file size for selected drive",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 68,
        cx: 211,
        cy: 103,
    },
    RecompControlSpec {
        id: IDD_VM_DRIVE_LABEL,
        class_name: "STATIC",
        text: "Drive:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 80,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_SF_DRIVE,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 87,
        y: 80,
        cx: 90,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_SPACE_LABEL,
        class_name: "STATIC",
        text: "Space available:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 89,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_SF_SPACE,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 87,
        y: 89,
        cx: 52,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_CUSTOMSIZE_RADIO,
        class_name: "BUTTON",
        text: "&Custom size:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 101,
        cx: 53,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_VM_ST_INITSIZE,
        class_name: "STATIC",
        text: "&Initial size (MB):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 113,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_SF_SIZE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 87,
        y: 110,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_VM_ST_MAXSIZE,
        class_name: "STATIC",
        text: "Ma&ximum size (MB):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 129,
        cx: 66,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_SF_SIZEMAX,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 87,
        y: 126,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDD_VM_RAMBASED_RADIO,
        class_name: "BUTTON",
        text: "S&ystem managed size",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 143,
        cx: 84,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_VM_NOPAGING_RADIO,
        class_name: "BUTTON",
        text: "&No paging file",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 155,
        cx: 59,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_VM_SF_SET,
        class_name: "BUTTON",
        text: "&Set",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 163,
        y: 153,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Total paging file size for all drives",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 174,
        cx: 211,
        cy: 50,
    },
    RecompControlSpec {
        id: IDD_VM_MIN_LABEL,
        class_name: "STATIC",
        text: "Minimum allowed:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 186,
        cx: 58,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_MIN,
        class_name: "STATIC",
        text: "2 MB",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 88,
        y: 186,
        cx: 52,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_RECOMMEND_LABEL,
        class_name: "STATIC",
        text: "Recommended:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 197,
        cx: 51,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_RECOMMEND,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 88,
        y: 197,
        cx: 52,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_ALLOCD_LABEL,
        class_name: "STATIC",
        text: "Currently allocated:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 208,
        cx: 65,
        cy: 8,
    },
    RecompControlSpec {
        id: IDD_VM_ALLOCD,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 88,
        y: 208,
        cx: 82,
        cy: 8,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 116,
        y: 230,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 170,
        y: 230,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_VIRTUALMEM_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: DLG_VIRTUALMEM,
    title: "Virtual Memory",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS | WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_CONTEXTHELP,
    ex_style: 0,
    x: 8,
    y: 10,
    cx: 225,
    cy: 250,
    controls: DLG_VIRTUALMEM_CONTROLS,
};

// User Profiles sub-dialog (IDD_USERPROFILE 100)
pub const DLG_USERPROFILE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_UP_ICON,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ICON | SS_REALSIZECONTROL,
        ex_style: 0,
        x: 8,
        y: 11,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_UP_TEXT,
        class_name: "STATIC",
        text: "User profiles store settings for your desktop and other information related to your user account.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 37,
        y: 9,
        cx: 210,
        cy: 40,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Profiles stored on this computer:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 55,
        cx: 210,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_UP_LISTVIEW,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | LVS_REPORT
            | LVS_SORTASCENDING
            | LVS_SINGLESEL
            | LVS_NOSORTHEADER
            | LVS_SHOWSELALWAYS
            | WS_BORDER
            | WS_TABSTOP,
        ex_style: WS_EX_CLIENTEDGE,
        x: 8,
        y: 66,
        cx: 240,
        cy: 87,
    },
    RecompControlSpec {
        id: IDC_UP_TYPE,
        class_name: "BUTTON",
        text: "&Change Type",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 81,
        y: 160,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_UP_DELETE,
        class_name: "BUTTON",
        text: "&Delete",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 145,
        y: 160,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_UP_COPY,
        class_name: "BUTTON",
        text: "Copy &To",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 199,
        y: 160,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_UP_UPLINK,
        class_name: "Link Window",
        text: "To create new user accounts, open User Accounts in Control Panel.",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 8,
        y: 185,
        cx: 230,
        cy: 19,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 145,
        y: 214,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 199,
        y: 214,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_USERPROFILE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_USERPROFILE,
    title: "User Profiles",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS | WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_CONTEXTHELP,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 256,
    cy: 235,
    controls: DLG_USERPROFILE_CONTROLS,
};

// System Restore tab (srrstr.dll extension page)
pub const DLG_SYSTEM_RESTORE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "You can use System Restore to undo harmful changes to your computer and restore its settings and performance.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 10,
        cx: 242,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_SR_TURN_OFF_ALL,
        class_name: "BUTTON",
        text: "&Turn off System Restore on all drives",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 38,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SR_DRIVES_GROUP,
        class_name: "BUTTON",
        text: "Drive Settings",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 54,
        cx: 242,
        cy: 158,
    },
    RecompControlSpec {
        id: IDC_SR_DRIVES_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | LVS_REPORT | LVS_SINGLESEL | LVS_SHOWSELALWAYS | WS_BORDER | WS_TABSTOP,
        ex_style: WS_EX_CLIENTEDGE,
        x: 14,
        y: 68,
        cx: 228,
        cy: 86,
    },
    RecompControlSpec {
        id: IDC_SR_STATUS_TEXT,
        class_name: "STATIC",
        text: "Status: Monitoring",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 162,
        cx: 160,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SR_USAGE_VALUE,
        class_name: "STATIC",
        text: "Disk space to use: 12%",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 176,
        cx: 160,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SR_SETTINGS_BTN,
        class_name: "BUTTON",
        text: "&Settings...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 192,
        y: 190,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_SYSTEM_RESTORE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SYSTEM_RESTORE,
    title: "System Restore",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_DISABLED | WS_CAPTION,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 256,
    cy: 226,
    controls: DLG_SYSTEM_RESTORE_CONTROLS,
};

// Remote tab (remotepg.dll extension page)
pub const DLG_REMOTE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_REMOTE_ASSIST_GROUP,
        class_name: "BUTTON",
        text: "Remote Assistance",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 12,
        cx: 242,
        cy: 86,
    },
    RecompControlSpec {
        id: IDC_REMOTE_ASSIST_ENABLE,
        class_name: "BUTTON",
        text: "&Allow Remote Assistance invitations to be sent from this computer",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX | BS_MULTILINE,
        ex_style: 0,
        x: 14,
        y: 28,
        cx: 226,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_REMOTE_ASSIST_ADV,
        class_name: "BUTTON",
        text: "A&dvanced...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 178,
        y: 76,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_REMOTE_DESKTOP_GROUP,
        class_name: "BUTTON",
        text: "Remote Desktop",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 106,
        cx: 242,
        cy: 106,
    },
    RecompControlSpec {
        id: IDC_REMOTE_DESKTOP_ENABLE,
        class_name: "BUTTON",
        text: "Allo&w users to connect remotely to this computer",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 122,
        cx: 226,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_REMOTE_DESKTOP_NAME,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 142,
        cx: 226,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_REMOTE_DESKTOP_USERS,
        class_name: "BUTTON",
        text: "&Select Remote Users...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 150,
        y: 190,
        cx: 90,
        cy: 14,
    },
];

pub const DLG_REMOTE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_REMOTE,
    title: "Remote",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_DISABLED | WS_CAPTION,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 256,
    cy: 226,
    controls: DLG_REMOTE_CONTROLS,
};

pub const ALL_SYSDM_DIALOG_SPECS: &[&RecompDialogSpec] = &[
    &DLG_GENERAL,
    &DLG_NETID,
    &DLG_NETID_CHANGES,
    &DLG_HARDWARE,
    &DLG_HWPROFILES_SPEC,
    &DLG_ADVANCED,
    &DLG_SYSTEM_RESTORE,
    &DLG_REMOTE,
    &DLG_VISUALEFFECTS,
    &DLG_ADVANCEDPERF,
    &DLG_ENVVARS,
    &DLG_ENVVAREDIT,
    &DLG_STARTUP,
    &DLG_VIRTUALMEM_SPEC,
    &DLG_USERPROFILE,
];

pub fn find_dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_SYSDM_DIALOG_SPECS
        .iter()
        .copied()
        .find(|spec| spec.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Authentic Windows XP 16 Visual Effects tree items (IDC_VFX_TREE 2020)
// ---------------------------------------------------------------------------

pub const VISUAL_EFFECT_LABELS: [&str; 16] = [
    "Animate windows when minimizing and maximizing",
    "Fade or slide menus into view",
    "Fade or slide ToolTips into view",
    "Fade out menu items after clicking",
    "Show shadows under menus",
    "Show shadows under mouse pointer",
    "Show translucent selection rectangle",
    "Show window contents while dragging",
    "Slide open combo boxes",
    "Slide taskbar buttons",
    "Smooth edges of screen fonts",
    "Smooth-scroll list boxes",
    "Use a background image for each folder type",
    "Use common tasks in folders",
    "Use drop shadows for icon labels on the desktop",
    "Use visual styles on windows and buttons",
];

// ---------------------------------------------------------------------------
// Domain models & configuration state
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SysdmTab {
    General,
    ComputerName,
    Hardware,
    Advanced,
    SystemRestore,
    Remote,
}

impl SysdmTab {
    pub const fn title(self) -> &'static str {
        match self {
            Self::General => "General",
            Self::ComputerName => "Computer Name",
            Self::Hardware => "Hardware",
            Self::Advanced => "Advanced",
            Self::SystemRestore => "System Restore",
            Self::Remote => "Remote",
        }
    }

    pub const fn dialog_spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::General => &DLG_GENERAL,
            Self::ComputerName => &DLG_NETID,
            Self::Hardware => &DLG_HARDWARE,
            Self::Advanced => &DLG_ADVANCED,
            Self::SystemRestore => &DLG_SYSTEM_RESTORE,
            Self::Remote => &DLG_REMOTE,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PerfSubTab {
    VisualEffects,
    Advanced,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VisualEffectsPreset {
    LetWindowsChoose,
    BestAppearance,
    BestPerformance,
    Custom,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProcessorScheduling {
    Programs,
    BackgroundServices,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MemoryUsage {
    Programs,
    SystemCache,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EnvVarScope {
    User,
    System,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EnvVarRecord {
    pub name: String,
    pub value: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CrashDumpType {
    None,
    SmallMemoryDump,
    KernelMemoryDump,
    CompleteMemoryDump,
}

impl CrashDumpType {
    pub const fn label(self) -> &'static str {
        match self {
            Self::None => "(none)",
            Self::SmallMemoryDump => "Small memory dump (64 KB)",
            Self::KernelMemoryDump => "Kernel memory dump",
            Self::CompleteMemoryDump => "Complete memory dump",
        }
    }

    pub const fn default_path(self) -> &'static str {
        match self {
            Self::None => "",
            Self::SmallMemoryDump => "%SystemRoot%\\Minidump",
            Self::KernelMemoryDump | Self::CompleteMemoryDump => "%SystemRoot%\\MEMORY.DMP",
        }
    }

    pub const fn min_pagefile_mb(self, ram_mb: u32) -> u32 {
        match self {
            Self::None => 0,
            Self::SmallMemoryDump => 2,
            Self::KernelMemoryDump => 50,
            Self::CompleteMemoryDump => ram_mb.saturating_add(1),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PagingMode {
    Custom { initial_mb: u32, max_mb: u32 },
    SystemManaged,
    NoPagingFile,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VolumePagingEntry {
    pub drive_letter: char,
    pub volume_label: String,
    pub free_space_mb: u32,
    pub mode: PagingMode,
}

impl VolumePagingEntry {
    pub fn allocated_mb(&self, ram_mb: u32) -> u32 {
        match self.mode {
            PagingMode::Custom { initial_mb, .. } => initial_mb,
            PagingMode::SystemManaged => (ram_mb * 3) / 2,
            PagingMode::NoPagingFile => 0,
        }
    }

    pub fn format_row(&self) -> String {
        let size_str = match self.mode {
            PagingMode::Custom { initial_mb, max_mb } => {
                format!("{}-{}", initial_mb, max_mb)
            }
            PagingMode::SystemManaged => "System managed".to_string(),
            PagingMode::NoPagingFile => "None".to_string(),
        };
        format!(
            "{}: [{}]\t{}",
            self.drive_letter, self.volume_label, size_str
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DockState {
    Unknown,
    Docked,
    Undocked,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HardwareProfileEntry {
    pub name: String,
    pub is_current: bool,
    pub dock_state: DockState,
    pub is_portable: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UserProfileType {
    Local,
    Roaming,
    Mandatory,
}

impl UserProfileType {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Local => "Local",
            Self::Roaming => "Roaming",
            Self::Mandatory => "Mandatory",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UserProfileEntry {
    pub account_name: String,
    pub size_kb: u64,
    pub profile_type: UserProfileType,
    pub status: UserProfileType,
    pub modified: String,
    pub is_current_user: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SystemRestoreDrive {
    pub drive_letter: char,
    pub label: String,
    pub monitoring: bool,
    pub disk_usage_percent: u8,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SysdmConfig {
    // General info (read-only display fields)
    pub registered_owner: String,
    pub registered_org: String,
    pub product_id: String,
    pub cpu_brand: String,
    pub cpu_speed_text: String,
    pub ram_mb: u32,
    pub pae_enabled: bool,
    pub oem_manufacturer: Option<String>,
    // Computer Name
    pub computer_description: String,
    pub computer_name: String,
    pub membership_name: String,
    pub is_domain: bool,
    // Performance -> Visual Effects & Advanced
    pub vfx_preset: VisualEffectsPreset,
    pub vfx_flags: [bool; 16],
    pub processor_scheduling: ProcessorScheduling,
    pub memory_usage: MemoryUsage,
    // Virtual Memory
    pub volumes: Vec<VolumePagingEntry>,
    // Environment Variables
    pub user_name: String,
    pub user_vars: Vec<EnvVarRecord>,
    pub system_vars: Vec<EnvVarRecord>,
    // Startup and Recovery
    pub boot_entries: Vec<String>,
    pub default_os_index: usize,
    pub display_os_list: bool,
    pub display_os_seconds: u16,
    pub display_recovery_options: bool,
    pub display_recovery_seconds: u16,
    pub write_system_log: bool,
    pub send_admin_alert: bool,
    pub auto_reboot: bool,
    pub crash_dump_type: CrashDumpType,
    pub crash_dump_file: String,
    pub crash_dump_overwrite: bool,
    // Hardware Profiles
    pub hw_profiles: Vec<HardwareProfileEntry>,
    pub hw_profile_wait_forever: bool,
    pub hw_profile_wait_seconds: u16,
    // User Profiles
    pub user_profiles: Vec<UserProfileEntry>,
    // System Restore
    pub turn_off_system_restore: bool,
    pub sr_drives: Vec<SystemRestoreDrive>,
    // Remote
    pub allow_remote_assistance: bool,
    pub allow_remote_desktop: bool,
}

impl Default for SysdmConfig {
    fn default() -> Self {
        Self {
            registered_owner: "Darcy Reed".to_string(),
            registered_org: "vibeOS".to_string(),
            product_id: "55274-640-2673064-23950".to_string(),
            cpu_brand: "Intel(R) Pentium(R) 4 CPU".to_string(),
            cpu_speed_text: "2.40 GHz".to_string(),
            ram_mb: 512,
            pae_enabled: true,
            oem_manufacturer: None,
            computer_description: "Workstation".to_string(),
            computer_name: "VIBEOS-PC".to_string(),
            membership_name: "WORKGROUP".to_string(),
            is_domain: false,
            vfx_preset: VisualEffectsPreset::LetWindowsChoose,
            vfx_flags: [true; 16],
            processor_scheduling: ProcessorScheduling::Programs,
            memory_usage: MemoryUsage::Programs,
            volumes: vec![VolumePagingEntry {
                drive_letter: 'C',
                volume_label: "Local Disk".to_string(),
                free_space_mb: 18_432,
                mode: PagingMode::Custom {
                    initial_mb: 768,
                    max_mb: 1536,
                },
            }],
            user_name: "Darcy Reed".to_string(),
            user_vars: vec![
                EnvVarRecord {
                    name: "USERPROFILE".to_string(),
                    value: "C:\\Users\\user".to_string(),
                },
                EnvVarRecord {
                    name: "TEMP".to_string(),
                    value: "%USERPROFILE%\\Local Settings\\Temp".to_string(),
                },
                EnvVarRecord {
                    name: "TMP".to_string(),
                    value: "%USERPROFILE%\\Local Settings\\Temp".to_string(),
                },
            ],
            system_vars: vec![
                EnvVarRecord {
                    name: "ComSpec".to_string(),
                    value: "%SystemRoot%\\system32\\cmd.exe".to_string(),
                },
                EnvVarRecord {
                    name: "NUMBER_OF_PROCESSORS".to_string(),
                    value: "1".to_string(),
                },
                EnvVarRecord {
                    name: "OS".to_string(),
                    value: "Windows_NT".to_string(),
                },
                EnvVarRecord {
                    name: "Path".to_string(),
                    value: "%SystemRoot%\\system32;%SystemRoot%;%SystemRoot%\\System32\\Wbem"
                        .to_string(),
                },
                EnvVarRecord {
                    name: "PATHEXT".to_string(),
                    value: ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH".to_string(),
                },
                EnvVarRecord {
                    name: "PROCESSOR_ARCHITECTURE".to_string(),
                    value: "x86".to_string(),
                },
                EnvVarRecord {
                    name: "windir".to_string(),
                    value: "%SystemRoot%".to_string(),
                },
            ],
            boot_entries: vec![
                "\"Microsoft Windows XP Professional\" /noexecute=optin /fastdetect".to_string(),
            ],
            default_os_index: 0,
            display_os_list: true,
            display_os_seconds: 30,
            display_recovery_options: true,
            display_recovery_seconds: 30,
            write_system_log: true,
            send_admin_alert: false,
            auto_reboot: true,
            crash_dump_type: CrashDumpType::SmallMemoryDump,
            crash_dump_file: "%SystemRoot%\\Minidump".to_string(),
            crash_dump_overwrite: true,
            hw_profiles: vec![HardwareProfileEntry {
                name: "Profile 1".to_string(),
                is_current: true,
                dock_state: DockState::Unknown,
                is_portable: false,
            }],
            hw_profile_wait_forever: false,
            hw_profile_wait_seconds: 30,
            user_profiles: vec![UserProfileEntry {
                account_name: "VIBEOS-PC\\Darcy Reed (C:\\Users\\user)".to_string(),
                size_kb: 24_576,
                profile_type: UserProfileType::Local,
                status: UserProfileType::Local,
                modified: "12/14/2026".to_string(),
                is_current_user: true,
            }],
            turn_off_system_restore: false,
            sr_drives: vec![SystemRestoreDrive {
                drive_letter: 'C',
                label: "Local Disk".to_string(),
                monitoring: true,
                disk_usage_percent: 12,
            }],
            allow_remote_assistance: true,
            allow_remote_desktop: false,
        }
    }
}

impl SysdmConfig {
    pub fn total_pagefile_allocated_mb(&self) -> u32 {
        self.volumes.iter().map(|v| v.allocated_mb(self.ram_mb)).sum()
    }

    pub fn recommended_pagefile_mb(&self) -> u32 {
        (self.ram_mb * 3) / 2
    }
}

// ---------------------------------------------------------------------------
// Side-effect actions emitted by Win32 DlgProc handlers
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SysdmLaunchAction {
    LaunchDeviceManager,
    LaunchAddHardwareWizard,
    LaunchDriverSigning,
    LaunchNetworkIdWizard,
    LaunchErrorReporting,
    OpenBootIniEditor,
    OpenRemoteAssistanceAdvanced,
    OpenSelectRemoteUsers,
    OpenSystemRestoreSettings { drive: char },
    BroadcastSettingChangeEnvironment,
    RequestSystemReboot,
}

// ---------------------------------------------------------------------------
// Active nested modal sub-dialog state
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SubDialogKind {
    PerformanceOptions { active_tab: PerfSubTab },
    EnvironmentVariables,
    EnvVarEditor {
        scope: EnvVarScope,
        editing_original_name: Option<String>,
    },
    StartupAndRecovery,
    VirtualMemory,
    HardwareProfiles,
    UserProfiles,
    ComputerNameChanges,
}

#[derive(Clone, Debug)]
pub struct ActiveSubDialog {
    pub kind: SubDialogKind,
    pub tree: RecompDialogTree,
    pub backup_config: SysdmConfig,
}

// ---------------------------------------------------------------------------
// Helper: validate NetBIOS computer name (netid.dll rules)
// ---------------------------------------------------------------------------

pub fn validate_computer_name(name: &str) -> Result<(), &'static str> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Computer name cannot be empty.");
    }
    if trimmed.len() > 15 {
        return Err("Computer name cannot exceed 15 characters.");
    }
    if trimmed.chars().all(|c| c.is_ascii_digit()) {
        return Err("Computer name cannot consist solely of digits.");
    }
    const FORBIDDEN: &[char] = &[
        '\\', '/', ':', '*', '?', '"', '<', '>', '|', '.', ' ', ',', '~', '!', '@', '#', '$', '%',
        '^', '&', '\'', '(', ')', '{', '}', '_',
    ];
    if trimmed.chars().any(|c| !c.is_ascii() || FORBIDDEN.contains(&c)) {
        return Err("Computer name contains invalid characters.");
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Live PropertySheet + RecompDialogTree + Win32 DlgProc reassembly
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct SysdmPropSheet {
    pub edition: SysdmEdition,
    pub tabs: Vec<SysdmTab>,
    pub active_tab_index: usize,
    pub page_trees: Vec<RecompDialogTree>,
    pub modal_stack: Vec<ActiveSubDialog>,
    pub committed: SysdmConfig,
    pub pending: SysdmConfig,
    pub dirty: bool,
    pub reboot_required: bool,
    pub closed: bool,
    pub close_result: i32,
    pub actions: Vec<SysdmLaunchAction>,
    pub last_error: Option<String>,
    // List/selection indices for interactive controls
    pub selected_user_var: Option<usize>,
    pub selected_sys_var: Option<usize>,
    pub selected_vm_volume: usize,
    pub selected_hw_profile: usize,
    pub selected_user_profile: usize,
    pub selected_sr_drive: usize,
    next_hwnd_base: u32,
}

impl SysdmPropSheet {
    pub fn new(edition: SysdmEdition, config: SysdmConfig) -> Self {
        let spec = edition_spec(edition);
        let mut tabs = vec![SysdmTab::General];
        if spec.has_computer_name_tab {
            tabs.push(SysdmTab::ComputerName);
        }
        tabs.push(SysdmTab::Hardware);
        tabs.push(SysdmTab::Advanced);
        if spec.has_system_restore_tab {
            tabs.push(SysdmTab::SystemRestore);
        }
        if spec.has_remote_tab {
            tabs.push(SysdmTab::Remote);
        }

        let mut next_hwnd_base = 0x0001_0000_u32;
        let mut page_trees = Vec::with_capacity(tabs.len());
        for tab in &tabs {
            let tree = RecompDialogTree::from_spec(
                tab.dialog_spec(),
                next_hwnd_base,
                spec.base_units,
            );
            next_hwnd_base = next_hwnd_base.wrapping_add(0x0100);
            page_trees.push(tree);
        }

        let mut sheet = Self {
            edition,
            tabs,
            active_tab_index: 0,
            page_trees,
            modal_stack: Vec::new(),
            committed: config.clone(),
            pending: config,
            dirty: false,
            reboot_required: false,
            closed: false,
            close_result: 0,
            actions: Vec::new(),
            last_error: None,
            selected_user_var: Some(0),
            selected_sys_var: Some(0),
            selected_vm_volume: 0,
            selected_hw_profile: 0,
            selected_user_profile: 0,
            selected_sr_drive: 0,
            next_hwnd_base,
        };

        for idx in 0..sheet.tabs.len() {
            sheet.sync_page_tree(idx);
        }
        sheet
    }

    pub fn edition_spec(&self) -> &'static SysdmEditionSpec {
        edition_spec(self.edition)
    }

    pub fn active_tab(&self) -> SysdmTab {
        self.tabs[self.active_tab_index]
    }

    pub fn active_page_tree(&self) -> &RecompDialogTree {
        &self.page_trees[self.active_tab_index]
    }

    pub fn top_dialog_tree(&self) -> &RecompDialogTree {
        self.modal_stack
            .last()
            .map(|m| &m.tree)
            .unwrap_or_else(|| self.active_page_tree())
    }

    pub fn select_tab_index(&mut self, index: usize) -> bool {
        if index >= self.tabs.len() {
            return false;
        }
        self.active_tab_index = index;
        self.sync_page_tree(index);
        true
    }

    pub fn select_tab(&mut self, tab: SysdmTab) -> bool {
        if let Some(pos) = self.tabs.iter().position(|t| *t == tab) {
            self.select_tab_index(pos)
        } else {
            false
        }
    }

    pub fn select_tab_by_title(&mut self, title: &str) -> bool {
        let needle = title.trim();
        if let Some(pos) = self
            .tabs
            .iter()
            .position(|t| t.title().eq_ignore_ascii_case(needle))
        {
            self.select_tab_index(pos)
        } else {
            false
        }
    }

    fn alloc_hwnd_base(&mut self) -> u32 {
        let base = self.next_hwnd_base;
        self.next_hwnd_base = self.next_hwnd_base.wrapping_add(0x0100);
        base
    }

    /// Opens Performance Options (`DoPerformancePS`), matching `sysdm.cpl,-1` or
    /// clicking Settings under Performance on the Advanced tab.
    pub fn open_performance_options(&mut self, initial_tab: PerfSubTab) {
        let spec = match initial_tab {
            PerfSubTab::VisualEffects => &DLG_VISUALEFFECTS,
            PerfSubTab::Advanced => &DLG_ADVANCEDPERF,
        };
        let base = self.alloc_hwnd_base();
        let tree = RecompDialogTree::from_spec(spec, base, self.edition_spec().base_units);
        self.modal_stack.push(ActiveSubDialog {
            kind: SubDialogKind::PerformanceOptions {
                active_tab: initial_tab,
            },
            tree,
            backup_config: self.pending.clone(),
        });
        self.sync_top_modal();
    }

    pub fn switch_performance_tab(&mut self, tab: PerfSubTab) -> bool {
        let Some(top) = self.modal_stack.last_mut() else {
            return false;
        };
        if !matches!(top.kind, SubDialogKind::PerformanceOptions { .. }) {
            return false;
        }
        let spec = match tab {
            PerfSubTab::VisualEffects => &DLG_VISUALEFFECTS,
            PerfSubTab::Advanced => &DLG_ADVANCEDPERF,
        };
        let base = top.tree.root_hwnd;
        let units = edition_spec(self.edition).base_units;
        top.kind = SubDialogKind::PerformanceOptions { active_tab: tab };
        top.tree = RecompDialogTree::from_spec(spec, base, units);
        self.sync_top_modal();
        true
    }

    pub fn open_sub_dialog(&mut self, kind: SubDialogKind) {
        let spec = match &kind {
            SubDialogKind::PerformanceOptions {
                active_tab: PerfSubTab::VisualEffects,
            } => &DLG_VISUALEFFECTS,
            SubDialogKind::PerformanceOptions {
                active_tab: PerfSubTab::Advanced,
            } => &DLG_ADVANCEDPERF,
            SubDialogKind::EnvironmentVariables => &DLG_ENVVARS,
            SubDialogKind::EnvVarEditor { .. } => &DLG_ENVVAREDIT,
            SubDialogKind::StartupAndRecovery => &DLG_STARTUP,
            SubDialogKind::VirtualMemory => &DLG_VIRTUALMEM_SPEC,
            SubDialogKind::HardwareProfiles => &DLG_HWPROFILES_SPEC,
            SubDialogKind::UserProfiles => &DLG_USERPROFILE,
            SubDialogKind::ComputerNameChanges => &DLG_NETID_CHANGES,
        };
        let base = self.alloc_hwnd_base();
        let mut tree = RecompDialogTree::from_spec(spec, base, self.edition_spec().base_units);
        if let SubDialogKind::EnvVarEditor {
            scope,
            editing_original_name,
        } = &kind
        {
            tree.title = match (scope, editing_original_name.is_some()) {
                (EnvVarScope::System, false) => "New System Variable".to_string(),
                (EnvVarScope::System, true) => "Edit System Variable".to_string(),
                (EnvVarScope::User, false) => "New User Variable".to_string(),
                (EnvVarScope::User, true) => "Edit User Variable".to_string(),
            };
        }
        self.modal_stack.push(ActiveSubDialog {
            kind,
            tree,
            backup_config: self.pending.clone(),
        });
        self.sync_top_modal();
    }

    // -----------------------------------------------------------------------
    // PropertySheet & Dialog message dispatch (Win32 PropSheetProc / DlgProc)
    // -----------------------------------------------------------------------

    /// Dispatches a Win32 message (`WM_INITDIALOG`, `WM_COMMAND`, `WM_NOTIFY`,
    /// `PSM_SETCURSEL`, `PSM_APPLY`, `PSM_CHANGED`, `PSM_REBOOTSYSTEM`, `WM_CLOSE`)
    /// to either the top modal sub-dialog or the active PropertySheet page.
    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> i32 {
        self.last_error = None;

        // PropertySheet-level messages
        match msg {
            PSM_SETCURSEL => {
                return if self.select_tab_index(wparam as usize) {
                    1
                } else {
                    0
                };
            }
            PSM_CHANGED => {
                self.dirty = true;
                return 1;
            }
            PSM_REBOOTSYSTEM => {
                self.reboot_required = true;
                return 1;
            }
            PSM_APPLY => {
                return self.apply_changes();
            }
            WM_CLOSE => {
                if !self.modal_stack.is_empty() {
                    return self.close_top_modal(false);
                }
                self.pending = self.committed.clone();
                self.dirty = false;
                self.closed = true;
                self.close_result = IDCANCEL as i32;
                return 1;
            }
            WM_NOTIFY => {
                return self.handle_psn_notify(lparam);
            }
            _ => {}
        }

        // Route to top modal sub-dialog if one is open
        if !self.modal_stack.is_empty() {
            return self.dispatch_modal_message(msg, wparam, lparam);
        }

        // Route to active primary PropertySheet page DlgProc
        match msg {
            WM_INITDIALOG => {
                self.sync_page_tree(self.active_tab_index);
                1
            }
            WM_COMMAND => {
                let ctrl_id = wparam & 0xFFFF;
                let notify_code = ((wparam >> 16) & 0xFFFF) as u16;
                self.handle_page_command(ctrl_id, notify_code, lparam)
            }
            _ => 0,
        }
    }

    fn handle_psn_notify(&mut self, code: u32) -> i32 {
        match code {
            PSN_SETACTIVE => {
                self.sync_page_tree(self.active_tab_index);
                PSNRET_NOERROR
            }
            PSN_KILLACTIVE => PSNRET_NOERROR,
            PSN_APPLY => self.apply_changes(),
            PSN_RESET => {
                self.pending = self.committed.clone();
                self.dirty = false;
                self.closed = true;
                self.close_result = IDCANCEL as i32;
                PSNRET_NOERROR
            }
            PSN_QUERYCANCEL => PSNRET_NOERROR,
            _ => PSNRET_NOERROR,
        }
    }

    fn apply_changes(&mut self) -> i32 {
        let env_changed = self.pending.user_vars != self.committed.user_vars
            || self.pending.system_vars != self.committed.system_vars;
        let name_or_membership_changed = self.pending.computer_name != self.committed.computer_name
            || self.pending.membership_name != self.committed.membership_name
            || self.pending.is_domain != self.committed.is_domain;
        let vm_changed = self.pending.volumes != self.committed.volumes;

        if name_or_membership_changed || vm_changed {
            self.reboot_required = true;
        }
        self.committed = self.pending.clone();
        self.dirty = false;

        if env_changed {
            self.actions
                .push(SysdmLaunchAction::BroadcastSettingChangeEnvironment);
        }
        if self.reboot_required {
            self.actions.push(SysdmLaunchAction::RequestSystemReboot);
        }
        self.sync_page_tree(self.active_tab_index);
        PSNRET_NOERROR
    }

    /// Commits pending changes and closes the PropertySheet (OK button).
    pub fn press_ok(&mut self) -> i32 {
        if !self.modal_stack.is_empty() {
            return self.close_top_modal(true);
        }
        let ret = self.apply_changes();
        if ret == PSNRET_NOERROR {
            self.closed = true;
            self.close_result = if self.reboot_required {
                ID_PSREBOOTSYSTEM
            } else {
                IDOK as i32
            };
        }
        self.close_result
    }

    /// Discards pending changes and closes the PropertySheet (Cancel button).
    pub fn press_cancel(&mut self) -> i32 {
        if !self.modal_stack.is_empty() {
            return self.close_top_modal(false);
        }
        self.pending = self.committed.clone();
        self.dirty = false;
        self.closed = true;
        self.close_result = IDCANCEL as i32;
        self.close_result
    }

    fn handle_page_command(&mut self, ctrl_id: u32, notify_code: u16, _lparam: u32) -> i32 {
        match self.active_tab() {
            SysdmTab::General => {
                if ctrl_id == IDC_GEN_OEM_SUPPORT && notify_code == BN_CLICKED {
                    return 1;
                }
                0
            }
            SysdmTab::ComputerName => match (ctrl_id, notify_code) {
                (IDC_NETID_DESCRIPTION_EDIT, EN_CHANGE) => {
                    if let Some(txt) = self
                        .page_trees[self.active_tab_index]
                        .get_dlg_item_text(IDC_NETID_DESCRIPTION_EDIT)
                    {
                        self.pending.computer_description = txt.to_string();
                        self.dirty = true;
                    }
                    1
                }
                (IDC_NETID_ACCOUNT_WIZARD, BN_CLICKED) => {
                    self.actions.push(SysdmLaunchAction::LaunchNetworkIdWizard);
                    1
                }
                (IDC_NETID_CHANGE, BN_CLICKED) => {
                    self.open_sub_dialog(SubDialogKind::ComputerNameChanges);
                    1
                }
                _ => 0,
            },
            SysdmTab::Hardware => match (ctrl_id, notify_code) {
                (IDC_WIZARD_START, BN_CLICKED) => {
                    self.actions
                        .push(SysdmLaunchAction::LaunchAddHardwareWizard);
                    1
                }
                (IDC_DRIVER_SIGNING, BN_CLICKED) => {
                    self.actions.push(SysdmLaunchAction::LaunchDriverSigning);
                    1
                }
                (IDC_DEVMGR_START, BN_CLICKED) => {
                    self.actions.push(SysdmLaunchAction::LaunchDeviceManager);
                    1
                }
                (IDC_HWPROFILES_START, BN_CLICKED) => {
                    self.open_sub_dialog(SubDialogKind::HardwareProfiles);
                    1
                }
                _ => 0,
            },
            SysdmTab::Advanced => match (ctrl_id, notify_code) {
                (IDC_ADV_PERF_BTN, BN_CLICKED) => {
                    self.open_performance_options(PerfSubTab::VisualEffects);
                    1
                }
                (IDC_ADV_PROF_BTN, BN_CLICKED) => {
                    self.open_sub_dialog(SubDialogKind::UserProfiles);
                    1
                }
                (IDC_ADV_RECOVERY_BTN, BN_CLICKED) => {
                    self.open_sub_dialog(SubDialogKind::StartupAndRecovery);
                    1
                }
                (IDC_ADV_ENV_BTN, BN_CLICKED) => {
                    self.open_sub_dialog(SubDialogKind::EnvironmentVariables);
                    1
                }
                (IDC_ADV_PFR_BTN, BN_CLICKED) => {
                    self.actions.push(SysdmLaunchAction::LaunchErrorReporting);
                    1
                }
                _ => 0,
            },
            SysdmTab::SystemRestore => match (ctrl_id, notify_code) {
                (IDC_SR_TURN_OFF_ALL, BN_CLICKED) => {
                    self.pending.turn_off_system_restore = !self.pending.turn_off_system_restore;
                    for d in &mut self.pending.sr_drives {
                        d.monitoring = !self.pending.turn_off_system_restore;
                    }
                    self.dirty = true;
                    self.sync_page_tree(self.active_tab_index);
                    1
                }
                (IDC_SR_SETTINGS_BTN, BN_CLICKED) => {
                    if let Some(d) = self.pending.sr_drives.get(self.selected_sr_drive) {
                        self.actions.push(SysdmLaunchAction::OpenSystemRestoreSettings {
                            drive: d.drive_letter,
                        });
                    }
                    1
                }
                _ => 0,
            },
            SysdmTab::Remote => match (ctrl_id, notify_code) {
                (IDC_REMOTE_ASSIST_ENABLE, BN_CLICKED) => {
                    self.pending.allow_remote_assistance = !self.pending.allow_remote_assistance;
                    self.dirty = true;
                    self.sync_page_tree(self.active_tab_index);
                    1
                }
                (IDC_REMOTE_ASSIST_ADV, BN_CLICKED) => {
                    self.actions
                        .push(SysdmLaunchAction::OpenRemoteAssistanceAdvanced);
                    1
                }
                (IDC_REMOTE_DESKTOP_ENABLE, BN_CLICKED) => {
                    self.pending.allow_remote_desktop = !self.pending.allow_remote_desktop;
                    self.dirty = true;
                    self.sync_page_tree(self.active_tab_index);
                    1
                }
                (IDC_REMOTE_DESKTOP_USERS, BN_CLICKED) => {
                    self.actions.push(SysdmLaunchAction::OpenSelectRemoteUsers);
                    1
                }
                _ => 0,
            },
        }
    }

    // -----------------------------------------------------------------------
    // Modal sub-dialog DlgProcs
    // -----------------------------------------------------------------------

    fn dispatch_modal_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> i32 {
        if msg == WM_INITDIALOG {
            self.sync_top_modal();
            return 1;
        }
        if msg != WM_COMMAND {
            return 0;
        }
        let ctrl_id = wparam & 0xFFFF;
        let notify_code = ((wparam >> 16) & 0xFFFF) as u16;
        let kind = match self.modal_stack.last() {
            Some(top) => top.kind.clone(),
            None => return 0,
        };

        if ctrl_id == IDCANCEL && notify_code == BN_CLICKED {
            return self.close_top_modal(false);
        }

        match kind {
            SubDialogKind::PerformanceOptions { active_tab } => {
                self.handle_perf_modal_command(active_tab, ctrl_id, notify_code)
            }
            SubDialogKind::EnvironmentVariables => {
                self.handle_envvars_modal_command(ctrl_id, notify_code)
            }
            SubDialogKind::EnvVarEditor {
                scope,
                editing_original_name,
            } => self.handle_envvar_editor_command(
                scope,
                editing_original_name.as_deref(),
                ctrl_id,
                notify_code,
            ),
            SubDialogKind::StartupAndRecovery => {
                self.handle_startup_modal_command(ctrl_id, notify_code, lparam)
            }
            SubDialogKind::VirtualMemory => {
                self.handle_virtual_mem_modal_command(ctrl_id, notify_code, lparam)
            }
            SubDialogKind::HardwareProfiles => {
                self.handle_hwprofiles_modal_command(ctrl_id, notify_code, lparam)
            }
            SubDialogKind::UserProfiles => {
                self.handle_userprofiles_modal_command(ctrl_id, notify_code, lparam)
            }
            SubDialogKind::ComputerNameChanges => {
                self.handle_netid_changes_command(ctrl_id, notify_code)
            }
        }
    }

    fn close_top_modal(&mut self, accept: bool) -> i32 {
        let Some(top) = self.modal_stack.pop() else {
            return 0;
        };
        if !accept {
            self.pending = top.backup_config;
        } else {
            self.dirty = true;
        }
        if self.modal_stack.is_empty() {
            self.sync_page_tree(self.active_tab_index);
        } else {
            self.sync_top_modal();
        }
        1
    }

    fn handle_perf_modal_command(
        &mut self,
        active_tab: PerfSubTab,
        ctrl_id: u32,
        notify_code: u16,
    ) -> i32 {
        if ctrl_id == IDOK && notify_code == BN_CLICKED {
            return self.close_top_modal(true);
        }
        match active_tab {
            PerfSubTab::VisualEffects => match (ctrl_id, notify_code) {
                (IDC_VFX_AUTO, BN_CLICKED) => {
                    self.pending.vfx_preset = VisualEffectsPreset::LetWindowsChoose;
                    self.pending.vfx_flags = [true; 16];
                    self.sync_top_modal();
                    1
                }
                (IDC_VFX_BESTLOOKS, BN_CLICKED) => {
                    self.pending.vfx_preset = VisualEffectsPreset::BestAppearance;
                    self.pending.vfx_flags = [true; 16];
                    self.sync_top_modal();
                    1
                }
                (IDC_VFX_BESTPERF, BN_CLICKED) => {
                    self.pending.vfx_preset = VisualEffectsPreset::BestPerformance;
                    self.pending.vfx_flags = [false; 16];
                    self.sync_top_modal();
                    1
                }
                (IDC_VFX_CUSTOM, BN_CLICKED) => {
                    self.pending.vfx_preset = VisualEffectsPreset::Custom;
                    self.sync_top_modal();
                    1
                }
                _ => 0,
            },
            PerfSubTab::Advanced => match (ctrl_id, notify_code) {
                (IDC_PERF_WORKSTATION, BN_CLICKED) => {
                    self.pending.processor_scheduling = ProcessorScheduling::Programs;
                    self.sync_top_modal();
                    1
                }
                (IDC_PERF_SERVER, BN_CLICKED) => {
                    self.pending.processor_scheduling = ProcessorScheduling::BackgroundServices;
                    self.sync_top_modal();
                    1
                }
                (IDC_PERF_CACHE_APPLICATION, BN_CLICKED) => {
                    self.pending.memory_usage = MemoryUsage::Programs;
                    self.sync_top_modal();
                    1
                }
                (IDC_PERF_CACHE_SYSTEM, BN_CLICKED) => {
                    self.pending.memory_usage = MemoryUsage::SystemCache;
                    self.sync_top_modal();
                    1
                }
                (IDC_PERF_CHANGE, BN_CLICKED) => {
                    self.open_sub_dialog(SubDialogKind::VirtualMemory);
                    1
                }
                _ => 0,
            },
        }
    }

    /// Toggles an individual visual effect item in `IDC_VFX_TREE` (0..16),
    /// automatically switching the radio preset to `Custom`.
    pub fn toggle_visual_effect(&mut self, index: usize) -> bool {
        if index >= 16 {
            return false;
        }
        self.pending.vfx_flags[index] = !self.pending.vfx_flags[index];
        self.pending.vfx_preset = VisualEffectsPreset::Custom;
        self.dirty = true;
        self.sync_top_modal();
        true
    }

    fn handle_envvars_modal_command(&mut self, ctrl_id: u32, notify_code: u16) -> i32 {
        if notify_code != BN_CLICKED {
            return 0;
        }
        match ctrl_id {
            IDOK => self.close_top_modal(true),
            IDC_ENVVAR_SYS_NEWUV => {
                self.open_sub_dialog(SubDialogKind::EnvVarEditor {
                    scope: EnvVarScope::User,
                    editing_original_name: None,
                });
                1
            }
            IDC_ENVVAR_SYS_EDITUV => {
                let existing = self
                    .selected_user_var
                    .and_then(|i| self.pending.user_vars.get(i))
                    .cloned();
                if let Some(rec) = existing {
                    self.open_sub_dialog(SubDialogKind::EnvVarEditor {
                        scope: EnvVarScope::User,
                        editing_original_name: Some(rec.name.clone()),
                    });
                    if let Some(top) = self.modal_stack.last_mut() {
                        top.tree.set_dlg_item_text(IDC_ENVVAR_EDIT_NAME, rec.name);
                        top.tree.set_dlg_item_text(IDC_ENVVAR_EDIT_VALUE, rec.value);
                    }
                    1
                } else {
                    0
                }
            }
            IDC_ENVVAR_SYS_NDELUV => {
                if let Some(idx) = self.selected_user_var {
                    if idx < self.pending.user_vars.len() {
                        self.pending.user_vars.remove(idx);
                        self.selected_user_var = if self.pending.user_vars.is_empty() {
                            None
                        } else {
                            Some(idx.min(self.pending.user_vars.len() - 1))
                        };
                        self.sync_top_modal();
                        return 1;
                    }
                }
                0
            }
            IDC_ENVVAR_SYS_NEWSV => {
                self.open_sub_dialog(SubDialogKind::EnvVarEditor {
                    scope: EnvVarScope::System,
                    editing_original_name: None,
                });
                1
            }
            IDC_ENVVAR_SYS_EDITSV => {
                let existing = self
                    .selected_sys_var
                    .and_then(|i| self.pending.system_vars.get(i))
                    .cloned();
                if let Some(rec) = existing {
                    self.open_sub_dialog(SubDialogKind::EnvVarEditor {
                        scope: EnvVarScope::System,
                        editing_original_name: Some(rec.name.clone()),
                    });
                    if let Some(top) = self.modal_stack.last_mut() {
                        top.tree.set_dlg_item_text(IDC_ENVVAR_EDIT_NAME, rec.name);
                        top.tree.set_dlg_item_text(IDC_ENVVAR_EDIT_VALUE, rec.value);
                    }
                    1
                } else {
                    0
                }
            }
            IDC_ENVVAR_SYS_DELSV => {
                if let Some(idx) = self.selected_sys_var {
                    if idx < self.pending.system_vars.len() {
                        self.pending.system_vars.remove(idx);
                        self.selected_sys_var = if self.pending.system_vars.is_empty() {
                            None
                        } else {
                            Some(idx.min(self.pending.system_vars.len() - 1))
                        };
                        self.sync_top_modal();
                        return 1;
                    }
                }
                0
            }
            _ => 0,
        }
    }

    fn handle_envvar_editor_command(
        &mut self,
        scope: EnvVarScope,
        editing_original_name: Option<&str>,
        ctrl_id: u32,
        notify_code: u16,
    ) -> i32 {
        if ctrl_id != IDOK || notify_code != BN_CLICKED {
            return 0;
        }
        let (name, value) = match self.modal_stack.last() {
            Some(top) => (
                top.tree
                    .get_dlg_item_text(IDC_ENVVAR_EDIT_NAME)
                    .unwrap_or("")
                    .trim()
                    .to_string(),
                top.tree
                    .get_dlg_item_text(IDC_ENVVAR_EDIT_VALUE)
                    .unwrap_or("")
                    .to_string(),
            ),
            None => return 0,
        };
        if name.is_empty() || name.contains('=') {
            self.last_error = Some("Environment variable name must be non-empty and cannot contain '='.".to_string());
            return 0;
        }

        let target = match scope {
            EnvVarScope::User => &mut self.pending.user_vars,
            EnvVarScope::System => &mut self.pending.system_vars,
        };

        // Remove original if renamed, or overwrite case-insensitive match
        if let Some(orig) = editing_original_name {
            target.retain(|e| !e.name.eq_ignore_ascii_case(orig));
        }
        if let Some(existing) = target.iter_mut().find(|e| e.name.eq_ignore_ascii_case(&name)) {
            existing.name = name;
            existing.value = value;
        } else {
            target.push(EnvVarRecord { name, value });
            target.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));
        }

        self.modal_stack.pop();
        self.sync_top_modal();
        1
    }

    fn handle_startup_modal_command(&mut self, ctrl_id: u32, notify_code: u16, lparam: u32) -> i32 {
        match (ctrl_id, notify_code) {
            (IDOK, BN_CLICKED) => {
                // Validate crash dump filename when dump enabled
                if self.pending.crash_dump_type != CrashDumpType::None {
                    let path = self.pending.crash_dump_file.trim();
                    if path.is_empty() {
                        self.last_error = Some(
                            "If you want to write debugging information to a file, you must enter a filename."
                                .to_string(),
                        );
                        return 0;
                    }
                }
                self.close_top_modal(true)
            }
            (IDC_STARTUP_SYS_OS, CBN_SELCHANGE) => {
                let idx = lparam as usize;
                if idx < self.pending.boot_entries.len() {
                    self.pending.default_os_index = idx;
                    self.sync_top_modal();
                    return 1;
                }
                0
            }
            (IDC_STARTUP_SYS_ENABLECOUNTDOWN, BN_CLICKED) => {
                self.pending.display_os_list = !self.pending.display_os_list;
                self.sync_top_modal();
                1
            }
            (IDC_STARTUP_SYS_SECONDS, EN_CHANGE) => {
                if let Some(top) = self.modal_stack.last() {
                    if let Some(txt) = top.tree.get_dlg_item_text(IDC_STARTUP_SYS_SECONDS) {
                        if let Ok(secs) = txt.trim().parse::<u16>() {
                            self.pending.display_os_seconds = secs.min(999);
                        }
                    }
                }
                1
            }
            (IDC_STARTUP_AUTOLKG, BN_CLICKED) => {
                self.pending.display_recovery_options = !self.pending.display_recovery_options;
                self.sync_top_modal();
                1
            }
            (IDC_STARTUP_AUTOLKG_SECONDS, EN_CHANGE) => {
                if let Some(top) = self.modal_stack.last() {
                    if let Some(txt) = top.tree.get_dlg_item_text(IDC_STARTUP_AUTOLKG_SECONDS) {
                        if let Ok(secs) = txt.trim().parse::<u16>() {
                            self.pending.display_recovery_seconds = secs.min(999);
                        }
                    }
                }
                1
            }
            (IDC_SYS_EDIT_BUTTION, BN_CLICKED) => {
                self.actions.push(SysdmLaunchAction::OpenBootIniEditor);
                1
            }
            (IDC_STARTUP_CDMP_LOG, BN_CLICKED) => {
                self.pending.write_system_log = !self.pending.write_system_log;
                self.sync_top_modal();
                1
            }
            (IDC_STARTUP_CDMP_SEND, BN_CLICKED) => {
                self.pending.send_admin_alert = !self.pending.send_admin_alert;
                self.sync_top_modal();
                1
            }
            (IDC_STARTUP_CDMP_AUTOREBOOT, BN_CLICKED) => {
                self.pending.auto_reboot = !self.pending.auto_reboot;
                self.sync_top_modal();
                1
            }
            (IDC_STARTUP_CDMP_TYPE, CBN_SELCHANGE) => {
                let dump_type = match lparam {
                    0 => CrashDumpType::None,
                    1 => CrashDumpType::SmallMemoryDump,
                    2 => CrashDumpType::KernelMemoryDump,
                    _ => CrashDumpType::CompleteMemoryDump,
                };
                self.pending.crash_dump_type = dump_type;
                if dump_type != CrashDumpType::None {
                    self.pending.crash_dump_file = dump_type.default_path().to_string();
                }
                self.sync_top_modal();
                1
            }
            (IDC_STARTUP_CDMP_FILENAME, EN_CHANGE) => {
                if let Some(top) = self.modal_stack.last() {
                    if let Some(txt) = top.tree.get_dlg_item_text(IDC_STARTUP_CDMP_FILENAME) {
                        self.pending.crash_dump_file = txt.to_string();
                    }
                }
                1
            }
            (IDC_STARTUP_CDMP_OVERWRITE, BN_CLICKED) => {
                self.pending.crash_dump_overwrite = !self.pending.crash_dump_overwrite;
                self.sync_top_modal();
                1
            }
            _ => 0,
        }
    }

    fn handle_virtual_mem_modal_command(
        &mut self,
        ctrl_id: u32,
        notify_code: u16,
        lparam: u32,
    ) -> i32 {
        match (ctrl_id, notify_code) {
            (IDOK, BN_CLICKED) => self.close_top_modal(true),
            (IDD_VM_VOLUMES, LBN_SELCHANGE) => {
                let idx = lparam as usize;
                if idx < self.pending.volumes.len() {
                    self.selected_vm_volume = idx;
                    self.sync_top_modal();
                    return 1;
                }
                0
            }
            (IDD_VM_CUSTOMSIZE_RADIO, BN_CLICKED) => {
                if let Some(top) = self.modal_stack.last_mut() {
                    set_child_checked(&mut top.tree, IDD_VM_CUSTOMSIZE_RADIO, true);
                    set_child_checked(&mut top.tree, IDD_VM_RAMBASED_RADIO, false);
                    set_child_checked(&mut top.tree, IDD_VM_NOPAGING_RADIO, false);
                    set_child_enabled(&mut top.tree, IDD_VM_SF_SIZE, true);
                    set_child_enabled(&mut top.tree, IDD_VM_SF_SIZEMAX, true);
                }
                1
            }
            (IDD_VM_RAMBASED_RADIO, BN_CLICKED) => {
                if let Some(top) = self.modal_stack.last_mut() {
                    set_child_checked(&mut top.tree, IDD_VM_CUSTOMSIZE_RADIO, false);
                    set_child_checked(&mut top.tree, IDD_VM_RAMBASED_RADIO, true);
                    set_child_checked(&mut top.tree, IDD_VM_NOPAGING_RADIO, false);
                    set_child_enabled(&mut top.tree, IDD_VM_SF_SIZE, false);
                    set_child_enabled(&mut top.tree, IDD_VM_SF_SIZEMAX, false);
                }
                1
            }
            (IDD_VM_NOPAGING_RADIO, BN_CLICKED) => {
                if let Some(top) = self.modal_stack.last_mut() {
                    set_child_checked(&mut top.tree, IDD_VM_CUSTOMSIZE_RADIO, false);
                    set_child_checked(&mut top.tree, IDD_VM_RAMBASED_RADIO, false);
                    set_child_checked(&mut top.tree, IDD_VM_NOPAGING_RADIO, true);
                    set_child_enabled(&mut top.tree, IDD_VM_SF_SIZE, false);
                    set_child_enabled(&mut top.tree, IDD_VM_SF_SIZEMAX, false);
                }
                1
            }
            (IDD_VM_SF_SET, BN_CLICKED) => {
                let Some(top) = self.modal_stack.last() else {
                    return 0;
                };
                let is_custom = get_child_checked(&top.tree, IDD_VM_CUSTOMSIZE_RADIO);
                let is_system = get_child_checked(&top.tree, IDD_VM_RAMBASED_RADIO);
                let init_str = top
                    .tree
                    .get_dlg_item_text(IDD_VM_SF_SIZE)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let max_str = top
                    .tree
                    .get_dlg_item_text(IDD_VM_SF_SIZEMAX)
                    .unwrap_or("")
                    .trim()
                    .to_string();

                let Some(vol) = self.pending.volumes.get_mut(self.selected_vm_volume) else {
                    return 0;
                };
                if is_custom {
                    let Ok(initial_mb) = init_str.parse::<u32>() else {
                        self.last_error = Some(
                            "Enter a numeric value for the initial page file size.".to_string(),
                        );
                        return 0;
                    };
                    let Ok(max_mb) = max_str.parse::<u32>() else {
                        self.last_error = Some(
                            "Enter a numeric value for the maximum page file size.".to_string(),
                        );
                        return 0;
                    };
                    if initial_mb < 2 || initial_mb > 4096 {
                        self.last_error = Some(
                            "The initial paging file size must be between 2 MB and 4096 MB."
                                .to_string(),
                        );
                        return 0;
                    }
                    if max_mb < initial_mb || max_mb > 4096 {
                        self.last_error = Some(
                            "Enter a maximum page file size that is greater than or equal to the initial size and at most 4096 MB."
                                .to_string(),
                        );
                        return 0;
                    }
                    if initial_mb > vol.free_space_mb {
                        self.last_error = Some(
                            "There is not enough space on this drive for the paging file size specified."
                                .to_string(),
                        );
                        return 0;
                    }
                    vol.mode = PagingMode::Custom { initial_mb, max_mb };
                } else if is_system {
                    vol.mode = PagingMode::SystemManaged;
                } else {
                    vol.mode = PagingMode::NoPagingFile;
                }
                self.reboot_required = true;
                self.sync_top_modal();
                1
            }
            _ => 0,
        }
    }

    fn handle_hwprofiles_modal_command(
        &mut self,
        ctrl_id: u32,
        notify_code: u16,
        lparam: u32,
    ) -> i32 {
        match (ctrl_id, notify_code) {
            (IDOK, BN_CLICKED) => self.close_top_modal(true),
            (IDD_HWP_PROFILES, LBN_SELCHANGE) => {
                let idx = lparam as usize;
                if idx < self.pending.hw_profiles.len() {
                    self.selected_hw_profile = idx;
                    self.sync_top_modal();
                    return 1;
                }
                0
            }
            (IDD_HWP_ORDERUP, BN_CLICKED) => {
                if self.selected_hw_profile > 0
                    && self.selected_hw_profile < self.pending.hw_profiles.len()
                {
                    self.pending
                        .hw_profiles
                        .swap(self.selected_hw_profile, self.selected_hw_profile - 1);
                    self.selected_hw_profile -= 1;
                    self.sync_top_modal();
                    return 1;
                }
                0
            }
            (IDD_HWP_ORDERDOWN, BN_CLICKED) => {
                if self.selected_hw_profile + 1 < self.pending.hw_profiles.len() {
                    self.pending
                        .hw_profiles
                        .swap(self.selected_hw_profile, self.selected_hw_profile + 1);
                    self.selected_hw_profile += 1;
                    self.sync_top_modal();
                    return 1;
                }
                0
            }
            (IDD_HWP_COPY, BN_CLICKED) => {
                if let Some(src) = self.pending.hw_profiles.get(self.selected_hw_profile).cloned() {
                    let copy_idx = self.pending.hw_profiles.len() + 1;
                    self.pending.hw_profiles.push(HardwareProfileEntry {
                        name: format!("{} (Copy {})", src.name, copy_idx),
                        is_current: false,
                        dock_state: src.dock_state,
                        is_portable: src.is_portable,
                    });
                    self.sync_top_modal();
                    return 1;
                }
                0
            }
            (IDD_HWP_DELETE, BN_CLICKED) => {
                if let Some(entry) = self.pending.hw_profiles.get(self.selected_hw_profile) {
                    if entry.is_current {
                        self.last_error =
                            Some("Cannot delete the currently active hardware profile.".to_string());
                        return 0;
                    }
                    self.pending.hw_profiles.remove(self.selected_hw_profile);
                    if self.selected_hw_profile >= self.pending.hw_profiles.len() {
                        self.selected_hw_profile = self.pending.hw_profiles.len().saturating_sub(1);
                    }
                    self.sync_top_modal();
                    return 1;
                }
                0
            }
            (IDD_HWP_WAITFOREVER, BN_CLICKED) => {
                self.pending.hw_profile_wait_forever = true;
                self.sync_top_modal();
                1
            }
            (IDD_HWP_WAITUSER, BN_CLICKED) => {
                self.pending.hw_profile_wait_forever = false;
                self.sync_top_modal();
                1
            }
            (IDD_HWP_SECONDS, EN_CHANGE) => {
                if let Some(top) = self.modal_stack.last() {
                    if let Some(txt) = top.tree.get_dlg_item_text(IDD_HWP_SECONDS) {
                        if let Ok(v) = txt.trim().parse::<u16>() {
                            self.pending.hw_profile_wait_seconds = v.min(500);
                        }
                    }
                }
                1
            }
            _ => 0,
        }
    }

    fn handle_userprofiles_modal_command(
        &mut self,
        ctrl_id: u32,
        notify_code: u16,
        lparam: u32,
    ) -> i32 {
        match (ctrl_id, notify_code) {
            (IDOK, BN_CLICKED) => self.close_top_modal(true),
            (IDC_UP_LISTVIEW, LBN_SELCHANGE) => {
                let idx = lparam as usize;
                if idx < self.pending.user_profiles.len() {
                    self.selected_user_profile = idx;
                    self.sync_top_modal();
                    return 1;
                }
                0
            }
            (IDC_UP_TYPE, BN_CLICKED) => {
                if let Some(prof) = self.pending.user_profiles.get_mut(self.selected_user_profile) {
                    prof.profile_type = match prof.profile_type {
                        UserProfileType::Local => UserProfileType::Roaming,
                        UserProfileType::Roaming | UserProfileType::Mandatory => {
                            UserProfileType::Local
                        }
                    };
                    self.sync_top_modal();
                    return 1;
                }
                0
            }
            (IDC_UP_DELETE, BN_CLICKED) => {
                if let Some(prof) = self.pending.user_profiles.get(self.selected_user_profile) {
                    if prof.is_current_user {
                        self.last_error =
                            Some("Cannot delete the currently logged-on user profile.".to_string());
                        return 0;
                    }
                    self.pending.user_profiles.remove(self.selected_user_profile);
                    if self.selected_user_profile >= self.pending.user_profiles.len() {
                        self.selected_user_profile =
                            self.pending.user_profiles.len().saturating_sub(1);
                    }
                    self.sync_top_modal();
                    return 1;
                }
                0
            }
            _ => 0,
        }
    }

    fn handle_netid_changes_command(&mut self, ctrl_id: u32, notify_code: u16) -> i32 {
        match (ctrl_id, notify_code) {
            (IDC_NETID_DOMAIN_BUTTON, BN_CLICKED) => {
                if let Some(top) = self.modal_stack.last_mut() {
                    set_child_checked(&mut top.tree, IDC_NETID_DOMAIN_BUTTON, true);
                    set_child_checked(&mut top.tree, IDC_NETID_WORKGROUP_BUTTON, false);
                    set_child_enabled(&mut top.tree, IDC_NETID_DOMAIN, true);
                    set_child_enabled(&mut top.tree, IDC_NETID_WORKGROUP, false);
                }
                1
            }
            (IDC_NETID_WORKGROUP_BUTTON, BN_CLICKED) => {
                if let Some(top) = self.modal_stack.last_mut() {
                    set_child_checked(&mut top.tree, IDC_NETID_DOMAIN_BUTTON, false);
                    set_child_checked(&mut top.tree, IDC_NETID_WORKGROUP_BUTTON, true);
                    set_child_enabled(&mut top.tree, IDC_NETID_DOMAIN, false);
                    set_child_enabled(&mut top.tree, IDC_NETID_WORKGROUP, true);
                }
                1
            }
            (IDOK, BN_CLICKED) => {
                let Some(top) = self.modal_stack.last() else {
                    return 0;
                };
                let new_name = top
                    .tree
                    .get_dlg_item_text(IDC_NETID_NEW_NAME)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if let Err(err) = validate_computer_name(&new_name) {
                    self.last_error = Some(err.to_string());
                    return 0;
                }
                let is_domain = get_child_checked(&top.tree, IDC_NETID_DOMAIN_BUTTON);
                let membership = if is_domain {
                    top.tree
                        .get_dlg_item_text(IDC_NETID_DOMAIN)
                        .unwrap_or("")
                        .trim()
                        .to_string()
                } else {
                    top.tree
                        .get_dlg_item_text(IDC_NETID_WORKGROUP)
                        .unwrap_or("")
                        .trim()
                        .to_ascii_uppercase()
                };
                if membership.is_empty() {
                    self.last_error = Some("Domain or workgroup name cannot be empty.".to_string());
                    return 0;
                }
                let changed = !new_name.eq_ignore_ascii_case(&self.pending.computer_name)
                    || is_domain != self.pending.is_domain
                    || !membership.eq_ignore_ascii_case(&self.pending.membership_name);
                self.pending.computer_name = new_name;
                self.pending.is_domain = is_domain;
                self.pending.membership_name = membership;
                if changed {
                    self.reboot_required = true;
                }
                self.close_top_modal(true)
            }
            _ => 0,
        }
    }

    // -----------------------------------------------------------------------
    // Live RecompDialogTree control synchronization
    // -----------------------------------------------------------------------

    /// Updates a text control in the active dialog (top modal or current page).
    pub fn set_active_control_text(&mut self, control_id: u32, text: impl Into<String>) -> bool {
        let tree = self
            .modal_stack
            .last_mut()
            .map(|m| &mut m.tree)
            .unwrap_or_else(|| &mut self.page_trees[self.active_tab_index]);
        tree.set_dlg_item_text(control_id, text)
    }

    pub fn hit_test_active(&self, x: i32, y: i32) -> Option<u32> {
        self.top_dialog_tree().hit_test_control(x, y)
    }

    pub fn click_active_at(&mut self, x: i32, y: i32) -> Option<u32> {
        let id = self.hit_test_active(x, y)?;
        let wparam = id | ((BN_CLICKED as u32) << 16);
        self.dispatch_message(WM_COMMAND, wparam, 0);
        Some(id)
    }

    pub fn render_active_rgba32(&self, bg: [u8; 4]) -> (PxRect, Vec<u8>) {
        let tree = self.top_dialog_tree();
        let size = tree.client_size;
        let pixels = tree.render_rgba32(size.w.max(1) as u32, size.h.max(1) as u32, bg);
        (size, pixels)
    }

    fn sync_page_tree(&mut self, page_index: usize) {
        let tab = self.tabs[page_index];
        let ed = edition_spec(self.edition);
        let cfg = &self.pending;
        let tree = &mut self.page_trees[page_index];

        match tab {
            SysdmTab::General => {
                tree.set_dlg_item_text(IDC_GEN_VERSION_0, ed.os_name);
                tree.set_dlg_item_text(IDC_GEN_VERSION_1, ed.os_edition_line);
                tree.set_dlg_item_text(IDC_GEN_VERSION_2, ed.os_version_line);
                tree.set_dlg_item_text(IDC_GEN_SERVICE_PACK, ed.service_pack_line);
                tree.set_dlg_item_text(IDC_GEN_REGISTERED_0, cfg.registered_owner.clone());
                tree.set_dlg_item_text(IDC_GEN_REGISTERED_1, cfg.registered_org.clone());
                tree.set_dlg_item_text(IDC_GEN_REGISTERED_2, cfg.product_id.clone());
                tree.set_dlg_item_text(IDC_GEN_MACHINE_0, cfg.cpu_brand.clone());
                tree.set_dlg_item_text(
                    IDC_GEN_MACHINE_1,
                    format!("{}, {} MB of RAM", cfg.cpu_speed_text, cfg.ram_mb),
                );
                tree.set_dlg_item_text(
                    IDC_GEN_MACHINE_2,
                    if cfg.pae_enabled {
                        "Physical Address Extension"
                    } else {
                        ""
                    },
                );
                let has_oem = cfg.oem_manufacturer.is_some();
                set_child_visible(tree, IDC_GEN_OEM_NUDGE, has_oem);
                set_child_visible(tree, IDC_GEN_OEM_SUPPORT, has_oem);
                set_child_enabled(tree, IDC_GEN_OEM_SUPPORT, has_oem);
            }
            SysdmTab::ComputerName => {
                tree.set_dlg_item_text(IDC_NETID_DESCRIPTION_EDIT, cfg.computer_description.clone());
                tree.set_dlg_item_text(IDC_NETID_FULL_NAME, cfg.computer_name.clone());
                tree.set_dlg_item_text(
                    IDC_NETID_MEMBER_OF,
                    if cfg.is_domain { "Domain:" } else { "Workgroup:" },
                );
                tree.set_dlg_item_text(IDC_NETID_DOMAIN, cfg.membership_name.clone());
                set_child_visible(tree, IDC_NETID_WARNING_ICON, self.reboot_required);
                set_child_visible(tree, IDC_NETID_REBOOT_MESSAGE, self.reboot_required);
            }
            SysdmTab::Hardware | SysdmTab::Advanced => {}
            SysdmTab::SystemRestore => {
                set_child_checked(tree, IDC_SR_TURN_OFF_ALL, cfg.turn_off_system_restore);
                set_child_enabled(tree, IDC_SR_DRIVES_LIST, !cfg.turn_off_system_restore);
                set_child_enabled(tree, IDC_SR_SETTINGS_BTN, !cfg.turn_off_system_restore);
                if let Some(d) = cfg.sr_drives.get(self.selected_sr_drive) {
                    tree.set_dlg_item_text(
                        IDC_SR_DRIVES_LIST,
                        format!(
                            "{}: ({}) - {}",
                            d.drive_letter,
                            d.label,
                            if d.monitoring { "Monitoring" } else { "Turned off" }
                        ),
                    );
                    tree.set_dlg_item_text(
                        IDC_SR_STATUS_TEXT,
                        if d.monitoring {
                            "Status: Monitoring"
                        } else {
                            "Status: Turned off"
                        },
                    );
                    tree.set_dlg_item_text(
                        IDC_SR_USAGE_VALUE,
                        format!("Disk space to use: {}%", d.disk_usage_percent),
                    );
                }
            }
            SysdmTab::Remote => {
                set_child_checked(tree, IDC_REMOTE_ASSIST_ENABLE, cfg.allow_remote_assistance);
                set_child_enabled(tree, IDC_REMOTE_ASSIST_ADV, cfg.allow_remote_assistance);
                set_child_checked(tree, IDC_REMOTE_DESKTOP_ENABLE, cfg.allow_remote_desktop);
                set_child_enabled(tree, IDC_REMOTE_DESKTOP_USERS, cfg.allow_remote_desktop);
                tree.set_dlg_item_text(
                    IDC_REMOTE_DESKTOP_NAME,
                    format!(
                        "Full computer name: {}",
                        cfg.computer_name
                    ),
                );
            }
        }
    }

    fn sync_top_modal(&mut self) {
        let Some(top) = self.modal_stack.last_mut() else {
            return;
        };
        let cfg = &self.pending;
        let tree = &mut top.tree;

        match &top.kind {
            SubDialogKind::PerformanceOptions {
                active_tab: PerfSubTab::VisualEffects,
            } => {
                set_child_checked(
                    tree,
                    IDC_VFX_AUTO,
                    cfg.vfx_preset == VisualEffectsPreset::LetWindowsChoose,
                );
                set_child_checked(
                    tree,
                    IDC_VFX_BESTLOOKS,
                    cfg.vfx_preset == VisualEffectsPreset::BestAppearance,
                );
                set_child_checked(
                    tree,
                    IDC_VFX_BESTPERF,
                    cfg.vfx_preset == VisualEffectsPreset::BestPerformance,
                );
                set_child_checked(
                    tree,
                    IDC_VFX_CUSTOM,
                    cfg.vfx_preset == VisualEffectsPreset::Custom,
                );
                let enabled_count = cfg.vfx_flags.iter().filter(|f| **f).count();
                tree.set_dlg_item_text(
                    IDC_VFX_TREE,
                    format!("{}/16 visual effects enabled", enabled_count),
                );
            }
            SubDialogKind::PerformanceOptions {
                active_tab: PerfSubTab::Advanced,
            } => {
                set_child_checked(
                    tree,
                    IDC_PERF_WORKSTATION,
                    cfg.processor_scheduling == ProcessorScheduling::Programs,
                );
                set_child_checked(
                    tree,
                    IDC_PERF_SERVER,
                    cfg.processor_scheduling == ProcessorScheduling::BackgroundServices,
                );
                set_child_checked(
                    tree,
                    IDC_PERF_CACHE_APPLICATION,
                    cfg.memory_usage == MemoryUsage::Programs,
                );
                set_child_checked(
                    tree,
                    IDC_PERF_CACHE_SYSTEM,
                    cfg.memory_usage == MemoryUsage::SystemCache,
                );
                tree.set_dlg_item_text(
                    IDC_PERF_VM_ALLOCD,
                    format!("{} MB", cfg.total_pagefile_allocated_mb()),
                );
            }
            SubDialogKind::EnvironmentVariables => {
                tree.set_dlg_item_text(
                    IDC_ENVVAR_SYS_USERGROUP,
                    format!("&User variables for {}", cfg.user_name),
                );
                let user_summary = self
                    .selected_user_var
                    .and_then(|i| cfg.user_vars.get(i))
                    .map(|r| format!("{}={}", r.name, r.value))
                    .unwrap_or_default();
                let sys_summary = self
                    .selected_sys_var
                    .and_then(|i| cfg.system_vars.get(i))
                    .map(|r| format!("{}={}", r.name, r.value))
                    .unwrap_or_default();
                tree.set_dlg_item_text(IDC_ENVVAR_SYS_LB_USERVARS, user_summary);
                tree.set_dlg_item_text(IDC_ENVVAR_SYS_LB_SYSVARS, sys_summary);
                let has_user = !cfg.user_vars.is_empty();
                let has_sys = !cfg.system_vars.is_empty();
                set_child_enabled(tree, IDC_ENVVAR_SYS_EDITUV, has_user);
                set_child_enabled(tree, IDC_ENVVAR_SYS_NDELUV, has_user);
                set_child_enabled(tree, IDC_ENVVAR_SYS_EDITSV, has_sys);
                set_child_enabled(tree, IDC_ENVVAR_SYS_DELSV, has_sys);
            }
            SubDialogKind::EnvVarEditor { .. } => {}
            SubDialogKind::StartupAndRecovery => {
                let default_os = cfg
                    .boot_entries
                    .get(cfg.default_os_index)
                    .cloned()
                    .unwrap_or_default();
                tree.set_dlg_item_text(IDC_STARTUP_SYS_OS, default_os);
                set_child_checked(tree, IDC_STARTUP_SYS_ENABLECOUNTDOWN, cfg.display_os_list);
                set_child_enabled(tree, IDC_STARTUP_SYS_SECONDS, cfg.display_os_list);
                tree.set_dlg_item_text(
                    IDC_STARTUP_SYS_SECONDS,
                    cfg.display_os_seconds.to_string(),
                );
                set_child_checked(tree, IDC_STARTUP_AUTOLKG, cfg.display_recovery_options);
                set_child_enabled(
                    tree,
                    IDC_STARTUP_AUTOLKG_SECONDS,
                    cfg.display_recovery_options,
                );
                tree.set_dlg_item_text(
                    IDC_STARTUP_AUTOLKG_SECONDS,
                    cfg.display_recovery_seconds.to_string(),
                );
                set_child_checked(tree, IDC_STARTUP_CDMP_LOG, cfg.write_system_log);
                set_child_checked(tree, IDC_STARTUP_CDMP_SEND, cfg.send_admin_alert);
                set_child_checked(tree, IDC_STARTUP_CDMP_AUTOREBOOT, cfg.auto_reboot);
                tree.set_dlg_item_text(IDC_STARTUP_CDMP_TYPE, cfg.crash_dump_type.label());
                let dump_enabled = cfg.crash_dump_type != CrashDumpType::None;
                set_child_enabled(tree, IDC_STARTUP_CDMP_FILENAME, dump_enabled);
                set_child_enabled(
                    tree,
                    IDC_STARTUP_CDMP_OVERWRITE,
                    matches!(
                        cfg.crash_dump_type,
                        CrashDumpType::KernelMemoryDump | CrashDumpType::CompleteMemoryDump
                    ),
                );
                tree.set_dlg_item_text(
                    IDC_STARTUP_CDMP_FILE_LABEL,
                    if cfg.crash_dump_type == CrashDumpType::SmallMemoryDump {
                        "Small dump directory:"
                    } else {
                        "Dump &file:"
                    },
                );
                tree.set_dlg_item_text(IDC_STARTUP_CDMP_FILENAME, cfg.crash_dump_file.clone());
                set_child_checked(tree, IDC_STARTUP_CDMP_OVERWRITE, cfg.crash_dump_overwrite);
            }
            SubDialogKind::VirtualMemory => {
                if let Some(vol) = cfg.volumes.get(self.selected_vm_volume) {
                    tree.set_dlg_item_text(IDD_VM_VOLUMES, vol.format_row());
                    tree.set_dlg_item_text(
                        IDD_VM_SF_DRIVE,
                        format!("{}: [{}]", vol.drive_letter, vol.volume_label),
                    );
                    tree.set_dlg_item_text(IDD_VM_SF_SPACE, format!("{} MB", vol.free_space_mb));
                    match vol.mode {
                        PagingMode::Custom { initial_mb, max_mb } => {
                            set_child_checked(tree, IDD_VM_CUSTOMSIZE_RADIO, true);
                            set_child_checked(tree, IDD_VM_RAMBASED_RADIO, false);
                            set_child_checked(tree, IDD_VM_NOPAGING_RADIO, false);
                            set_child_enabled(tree, IDD_VM_SF_SIZE, true);
                            set_child_enabled(tree, IDD_VM_SF_SIZEMAX, true);
                            tree.set_dlg_item_text(IDD_VM_SF_SIZE, initial_mb.to_string());
                            tree.set_dlg_item_text(IDD_VM_SF_SIZEMAX, max_mb.to_string());
                        }
                        PagingMode::SystemManaged => {
                            set_child_checked(tree, IDD_VM_CUSTOMSIZE_RADIO, false);
                            set_child_checked(tree, IDD_VM_RAMBASED_RADIO, true);
                            set_child_checked(tree, IDD_VM_NOPAGING_RADIO, false);
                            set_child_enabled(tree, IDD_VM_SF_SIZE, false);
                            set_child_enabled(tree, IDD_VM_SF_SIZEMAX, false);
                        }
                        PagingMode::NoPagingFile => {
                            set_child_checked(tree, IDD_VM_CUSTOMSIZE_RADIO, false);
                            set_child_checked(tree, IDD_VM_RAMBASED_RADIO, false);
                            set_child_checked(tree, IDD_VM_NOPAGING_RADIO, true);
                            set_child_enabled(tree, IDD_VM_SF_SIZE, false);
                            set_child_enabled(tree, IDD_VM_SF_SIZEMAX, false);
                        }
                    }
                }
                tree.set_dlg_item_text(IDD_VM_MIN, "2 MB");
                tree.set_dlg_item_text(
                    IDD_VM_RECOMMEND,
                    format!("{} MB", cfg.recommended_pagefile_mb()),
                );
                tree.set_dlg_item_text(
                    IDD_VM_ALLOCD,
                    format!("{} MB", cfg.total_pagefile_allocated_mb()),
                );
            }
            SubDialogKind::HardwareProfiles => {
                if let Some(p) = cfg.hw_profiles.get(self.selected_hw_profile) {
                    let label = if p.is_current {
                        format!("{} (Current)", p.name)
                    } else {
                        p.name.clone()
                    };
                    tree.set_dlg_item_text(IDD_HWP_PROFILES, label);
                    set_child_enabled(tree, IDD_HWP_DELETE, !p.is_current);
                }
                set_child_checked(tree, IDD_HWP_WAITFOREVER, cfg.hw_profile_wait_forever);
                set_child_checked(tree, IDD_HWP_WAITUSER, !cfg.hw_profile_wait_forever);
                set_child_enabled(tree, IDD_HWP_SECONDS, !cfg.hw_profile_wait_forever);
                tree.set_dlg_item_text(IDD_HWP_SECONDS, cfg.hw_profile_wait_seconds.to_string());
            }
            SubDialogKind::UserProfiles => {
                if let Some(p) = cfg.user_profiles.get(self.selected_user_profile) {
                    tree.set_dlg_item_text(
                        IDC_UP_LISTVIEW,
                        format!(
                            "{}\t{} KB\t{}",
                            p.account_name,
                            p.size_kb,
                            p.profile_type.label()
                        ),
                    );
                    set_child_enabled(tree, IDC_UP_DELETE, !p.is_current_user);
                }
            }
            SubDialogKind::ComputerNameChanges => {
                tree.set_dlg_item_text(IDC_NETID_NEW_NAME, cfg.computer_name.clone());
                tree.set_dlg_item_text(IDC_NETID_FULL_NAME, cfg.computer_name.clone());
                set_child_checked(tree, IDC_NETID_DOMAIN_BUTTON, cfg.is_domain);
                set_child_checked(tree, IDC_NETID_WORKGROUP_BUTTON, !cfg.is_domain);
                set_child_enabled(tree, IDC_NETID_DOMAIN, cfg.is_domain);
                set_child_enabled(tree, IDC_NETID_WORKGROUP, !cfg.is_domain);
                if cfg.is_domain {
                    tree.set_dlg_item_text(IDC_NETID_DOMAIN, cfg.membership_name.clone());
                } else {
                    tree.set_dlg_item_text(IDC_NETID_WORKGROUP, cfg.membership_name.clone());
                }
            }
        }
    }
}

fn set_child_checked(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = checked;
    }
}

fn get_child_checked(tree: &RecompDialogTree, control_id: u32) -> bool {
    tree.children
        .iter()
        .find(|c| c.control_id == control_id)
        .map(|c| c.checked)
        .unwrap_or(false)
}

fn set_child_enabled(tree: &mut RecompDialogTree, control_id: u32, enabled: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.enabled = enabled;
    }
}

fn set_child_visible(tree: &mut RecompDialogTree, control_id: u32, visible: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.visible = visible;
    }
}

// ---------------------------------------------------------------------------
// CPlApplet entry point & command-line parser (sysdm.c!CPlApplet / RunApplet)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CplInfo {
    pub id_icon: u32,
    pub id_name: u32,
    pub id_info: u32,
    pub ldata: isize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CplStartTarget {
    /// Open System Properties on the given 0-based tab index.
    TabIndex(usize),
    /// Open System Properties on the tab matching a resource title string.
    TabTitle(String),
    /// `sysdm.cpl,-1` opens Performance Options directly (`DoPerformancePS`).
    PerformanceOptions,
}

/// Parses `rundll32 shell32.dll,Control_RunDLL sysdm.cpl,...` and `CPL_STARTWPARMSW`
/// arguments such as `"sysdm.cpl,@0,3"`, `"sysdm.cpl,,3"`, `"3"`, `"-1"`,
/// `"@sysdm.cpl,10002"`, or `"Advanced"`.
pub fn parse_cpl_start_args(cmdline: &str) -> CplStartTarget {
    let trimmed = cmdline.trim();
    if trimmed.is_empty() {
        return CplStartTarget::TabIndex(0);
    }

    // Strip leading "sysdm.cpl," prefix if caller passed full Control_RunDLL tail.
    let remainder = if trimmed.len() >= 10
        && trimmed[..10].eq_ignore_ascii_case("sysdm.cpl,")
    {
        &trimmed[10..]
    } else {
        trimmed
    };

    // Handle "@0,3" or ",3" (applet index + tab index)
    let tab_token = if let Some(rest) = remainder.strip_prefix('@') {
        if let Some((before_comma, after_comma)) = rest.split_once(',') {
            // "@sysdm.cpl,10002" resource string lookup (sysdm.c!_GetStartingPage)
            if before_comma.eq_ignore_ascii_case("sysdm.cpl") {
                if let Ok(res_id) = after_comma.trim().parse::<u32>() {
                    if let Some(title) = load_string(res_id) {
                        return CplStartTarget::TabTitle(title.to_string());
                    }
                }
            }
            after_comma.trim()
        } else {
            rest.trim()
        }
    } else if let Some(after_comma) = remainder.strip_prefix(',') {
        after_comma.trim()
    } else {
        remainder.trim()
    };

    if tab_token == "-1" {
        return CplStartTarget::PerformanceOptions;
    }
    if let Ok(idx) = tab_token.parse::<usize>() {
        return CplStartTarget::TabIndex(idx);
    }
    if !tab_token.is_empty() {
        return CplStartTarget::TabTitle(tab_token.to_string());
    }
    CplStartTarget::TabIndex(0)
}

#[derive(Clone, Debug)]
pub struct SysdmCplApplet {
    pub edition: SysdmEdition,
    pub initialized: bool,
    pub info: CplInfo,
    pub config: SysdmConfig,
    pub active_sheet: Option<SysdmPropSheet>,
}

impl SysdmCplApplet {
    pub fn new(edition: SysdmEdition) -> Self {
        Self {
            edition,
            initialized: false,
            info: CplInfo {
                id_icon: ID_ICON,
                id_name: IDS_NAME,
                id_info: IDS_INFO,
                ldata: 0,
            },
            config: SysdmConfig::default(),
            active_sheet: None,
        }
    }

    pub fn edition_spec(&self) -> &'static SysdmEditionSpec {
        edition_spec(self.edition)
    }

    /// Reassembled Win32 `CPlApplet(hwnd, wMsg, lParam1, lParam2)` entry point.
    pub fn cpl_applet(
        &mut self,
        _hwnd: u32,
        msg: u32,
        _lparam1: usize,
        lparam2_args: &str,
    ) -> i32 {
        match msg {
            CPL_INIT => {
                self.initialized = true;
                1
            }
            CPL_GETCOUNT => 1,
            CPL_INQUIRE | CPL_NEWINQUIRE => {
                self.info = CplInfo {
                    id_icon: ID_ICON,
                    id_name: IDS_NAME,
                    id_info: IDS_INFO,
                    ldata: 0,
                };
                0
            }
            CPL_SELECT => 0,
            CPL_DBLCLK => {
                self.run_applet("");
                0
            }
            CPL_STARTWPARMSW => {
                self.run_applet(lparam2_args);
                1
            }
            CPL_STOP | CPL_EXIT => {
                if let Some(sheet) = self.active_sheet.take() {
                    self.config = sheet.committed;
                }
                if msg == CPL_EXIT {
                    self.initialized = false;
                }
                0
            }
            _ => 0,
        }
    }

    fn run_applet(&mut self, cmdline: &str) {
        let mut sheet = SysdmPropSheet::new(self.edition, self.config.clone());
        match parse_cpl_start_args(cmdline) {
            CplStartTarget::TabIndex(idx) => {
                let clamped = idx.min(sheet.tabs.len().saturating_sub(1));
                sheet.select_tab_index(clamped);
            }
            CplStartTarget::TabTitle(title) => {
                if !sheet.select_tab_by_title(&title) {
                    sheet.select_tab_index(0);
                }
            }
            CplStartTarget::PerformanceOptions => {
                sheet.select_tab(SysdmTab::Advanced);
                sheet.open_performance_options(PerfSubTab::VisualEffects);
            }
        }
        self.active_sheet = Some(sheet);
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_ten_editions_have_valid_icon_paths() {
        assert_eq!(SYSDM_EDITION_SPECS.len(), 10);
        let expected_slugs = [
            "win95", "winnt4", "win98", "winme", "win2k", "winxp", "win7", "win81", "win10",
            "win11",
        ];
        for (spec, slug) in SYSDM_EDITION_SPECS.iter().zip(expected_slugs.iter()) {
            assert_eq!(spec.slug, *slug);
            assert_eq!(
                spec.icon_16,
                format!("/icons/windows-real/cpl/{}/system-16.png", slug)
            );
            assert_eq!(
                spec.icon_32,
                format!("/icons/windows-real/cpl/{}/system-32.png", slug)
            );
            assert_eq!(
                spec.public_icon_16,
                format!("public/icons/windows-real/cpl/{}/system-16.png", slug)
            );
            assert_eq!(
                spec.public_icon_32,
                format!("public/icons/windows-real/cpl/{}/system-32.png", slug)
            );
            assert_eq!(edition_from_slug(slug), Some(spec.edition));
        }
    }

    #[test]
    fn dialog_specs_match_authentic_nt51_ids_and_controls() {
        assert_eq!(DLG_GENERAL.res_id, 101);
        assert_eq!(DLG_HARDWARE.res_id, 2000);
        assert_eq!(DLG_ADVANCED.res_id, 115);
        assert_eq!(DLG_ADVANCEDPERF.res_id, 103);
        assert_eq!(DLG_VISUALEFFECTS.res_id, 112);
        assert_eq!(DLG_ENVVARS.res_id, 105);
        assert_eq!(DLG_STARTUP.res_id, 104);
        assert_eq!(DLG_VIRTUALMEM_SPEC.res_id, 41);
        assert_eq!(DLG_ENVVAREDIT.res_id, 42);

        // Hardware tab contains IDC_DEVMGR_START (2006)
        assert!(DLG_HARDWARE
            .controls
            .iter()
            .any(|c| c.id == IDC_DEVMGR_START && c.class_name == "BUTTON"));

        // Visual Effects contains IDC_VFX_TREE (2020) and radio buttons 2021..2024
        assert!(DLG_VISUALEFFECTS
            .controls
            .iter()
            .any(|c| c.id == IDC_VFX_TREE && c.class_name == "SysTreeView32"));
        for radio_id in IDC_VFX_AUTO..=IDC_VFX_CUSTOM {
            assert!(DLG_VISUALEFFECTS.controls.iter().any(|c| c.id == radio_id));
        }

        // Environment Variables contains 400, 402 and New/Edit/Delete 407..409, 412..414
        for env_id in [
            IDC_ENVVAR_SYS_LB_SYSVARS,
            IDC_ENVVAR_SYS_LB_USERVARS,
            IDC_ENVVAR_SYS_NEWSV,
            IDC_ENVVAR_SYS_EDITSV,
            IDC_ENVVAR_SYS_DELSV,
            IDC_ENVVAR_SYS_NEWUV,
            IDC_ENVVAR_SYS_EDITUV,
            IDC_ENVVAR_SYS_NDELUV,
        ] {
            assert!(DLG_ENVVARS.controls.iter().any(|c| c.id == env_id));
        }

        assert!(find_dialog_spec(IDD_GENERAL).is_some());
        assert!(find_dialog_spec(IDD_HARDWARE).is_some());
        assert!(find_dialog_spec(IDD_ENVVARS).is_some());
    }

    #[test]
    fn cpl_applet_lifecycle_and_start_args() {
        assert_eq!(
            parse_cpl_start_args("sysdm.cpl,@0,3"),
            CplStartTarget::TabIndex(3)
        );
        assert_eq!(
            parse_cpl_start_args("sysdm.cpl,,2"),
            CplStartTarget::TabIndex(2)
        );
        assert_eq!(parse_cpl_start_args("3"), CplStartTarget::TabIndex(3));
        assert_eq!(
            parse_cpl_start_args("-1"),
            CplStartTarget::PerformanceOptions
        );
        assert_eq!(
            parse_cpl_start_args("sysdm.cpl,-1"),
            CplStartTarget::PerformanceOptions
        );
        assert_eq!(
            parse_cpl_start_args("@sysdm.cpl,10002"),
            CplStartTarget::TabTitle("Advanced".to_string())
        );

        let mut applet = SysdmCplApplet::new(SysdmEdition::WinXp);
        assert_eq!(applet.cpl_applet(0, CPL_INIT, 0, ""), 1);
        assert!(applet.initialized);
        assert_eq!(applet.cpl_applet(0, CPL_GETCOUNT, 0, ""), 1);
        assert_eq!(applet.cpl_applet(0, CPL_INQUIRE, 0, ""), 0);
        assert_eq!(applet.info.id_name, IDS_NAME);

        // Launch directly to tab index 3 (Advanced on WinXP: General=0, ComputerName=1, Hardware=2, Advanced=3)
        assert_eq!(
            applet.cpl_applet(0, CPL_STARTWPARMSW, 0, "sysdm.cpl,@0,3"),
            1
        );
        let sheet = applet.active_sheet.as_ref().expect("sheet should open");
        assert_eq!(sheet.active_tab(), SysdmTab::Advanced);

        // Launch directly to Performance Options (-1)
        assert_eq!(applet.cpl_applet(0, CPL_STARTWPARMSW, 0, "-1"), 1);
        let sheet = applet.active_sheet.as_ref().expect("sheet should open");
        assert!(matches!(
            sheet.modal_stack.last().map(|m| &m.kind),
            Some(SubDialogKind::PerformanceOptions {
                active_tab: PerfSubTab::VisualEffects
            })
        ));

        assert_eq!(applet.cpl_applet(0, CPL_EXIT, 0, ""), 0);
        assert!(!applet.initialized);
        assert!(applet.active_sheet.is_none());
    }

    #[test]
    fn hardware_tab_launches_device_manager_and_hw_profiles() {
        let mut sheet = SysdmPropSheet::new(SysdmEdition::WinXp, SysdmConfig::default());
        assert!(sheet.select_tab(SysdmTab::Hardware));

        // Click Device Manager (IDC_DEVMGR_START 2006)
        assert_eq!(
            sheet.dispatch_message(WM_COMMAND, IDC_DEVMGR_START, 0),
            1
        );
        assert!(sheet
            .actions
            .contains(&SysdmLaunchAction::LaunchDeviceManager));

        // Open Hardware Profiles modal, copy profile, reorder, and delete copy
        assert_eq!(
            sheet.dispatch_message(WM_COMMAND, IDC_HWPROFILES_START, 0),
            1
        );
        assert_eq!(sheet.modal_stack.len(), 1);
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDD_HWP_COPY, 0), 1);
        assert_eq!(sheet.pending.hw_profiles.len(), 2);

        // Trying to delete current profile (index 0) fails with error
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDD_HWP_DELETE, 0), 0);
        assert!(sheet.last_error.is_some());

        // Select second profile and move it up, then delete it
        let sel_wparam = IDD_HWP_PROFILES | ((LBN_SELCHANGE as u32) << 16);
        assert_eq!(sheet.dispatch_message(WM_COMMAND, sel_wparam, 1), 1);
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDD_HWP_ORDERUP, 0), 1);
        assert_eq!(sheet.selected_hw_profile, 0);
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDD_HWP_DELETE, 0), 1);
        assert_eq!(sheet.pending.hw_profiles.len(), 1);

        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDOK, 0), 1);
        assert!(sheet.modal_stack.is_empty());
    }

    #[test]
    fn env_vars_new_edit_delete_and_setting_change_broadcast() {
        let mut sheet = SysdmPropSheet::new(SysdmEdition::WinXp, SysdmConfig::default());
        assert!(sheet.select_tab(SysdmTab::Advanced));
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDC_ADV_ENV_BTN, 0), 1);
        assert_eq!(sheet.modal_stack.len(), 1);

        // Add new user variable RUST_LOG=debug
        assert_eq!(
            sheet.dispatch_message(WM_COMMAND, IDC_ENVVAR_SYS_NEWUV, 0),
            1
        );
        assert_eq!(sheet.modal_stack.len(), 2);
        assert!(sheet.set_active_control_text(IDC_ENVVAR_EDIT_NAME, "RUST_LOG"));
        assert!(sheet.set_active_control_text(IDC_ENVVAR_EDIT_VALUE, "debug"));
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDOK, 0), 1);
        assert_eq!(sheet.modal_stack.len(), 1);
        assert!(sheet
            .pending
            .user_vars
            .iter()
            .any(|v| v.name == "RUST_LOG" && v.value == "debug"));

        // Reject invalid variable name containing '='
        assert_eq!(
            sheet.dispatch_message(WM_COMMAND, IDC_ENVVAR_SYS_NEWSV, 0),
            1
        );
        assert!(sheet.set_active_control_text(IDC_ENVVAR_EDIT_NAME, "BAD=NAME"));
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDOK, 0), 0);
        assert!(sheet.last_error.is_some());
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDCANCEL, 0), 1);

        // Edit RUST_LOG (index 0 after alphabetical sort) to value "trace"
        sheet.selected_user_var = Some(0);
        assert_eq!(
            sheet.dispatch_message(WM_COMMAND, IDC_ENVVAR_SYS_EDITUV, 0),
            1
        );
        assert!(sheet.set_active_control_text(IDC_ENVVAR_EDIT_VALUE, "trace"));
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDOK, 0), 1);
        assert!(sheet
            .pending
            .user_vars
            .iter()
            .any(|v| v.name == "RUST_LOG" && v.value == "trace"));

        // Delete TEMP (index 1), keeping RUST_LOG=trace
        let before = sheet.pending.user_vars.len();
        sheet.selected_user_var = Some(1);
        assert_eq!(
            sheet.dispatch_message(WM_COMMAND, IDC_ENVVAR_SYS_NDELUV, 0),
            1
        );
        assert_eq!(sheet.pending.user_vars.len(), before - 1);

        // Close Environment Variables with OK and apply PropertySheet
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDOK, 0), 1);
        assert!(sheet.modal_stack.is_empty());
        assert_eq!(sheet.press_ok(), IDOK as i32);
        assert!(sheet
            .actions
            .contains(&SysdmLaunchAction::BroadcastSettingChangeEnvironment));
    }

    #[test]
    fn visual_effects_and_virtual_memory_validation() {
        let mut sheet = SysdmPropSheet::new(SysdmEdition::WinXp, SysdmConfig::default());
        sheet.open_performance_options(PerfSubTab::VisualEffects);

        // Best performance clears all 16 flags
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDC_VFX_BESTPERF, 0), 1);
        assert_eq!(sheet.pending.vfx_preset, VisualEffectsPreset::BestPerformance);
        assert!(sheet.pending.vfx_flags.iter().all(|f| !*f));

        // Toggling one effect switches to Custom
        assert!(sheet.toggle_visual_effect(15));
        assert_eq!(sheet.pending.vfx_preset, VisualEffectsPreset::Custom);
        assert!(sheet.pending.vfx_flags[15]);

        // Switch to Performance -> Advanced tab and open Virtual Memory
        assert!(sheet.switch_performance_tab(PerfSubTab::Advanced));
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDC_PERF_SERVER, 0), 1);
        assert_eq!(
            sheet.pending.processor_scheduling,
            ProcessorScheduling::BackgroundServices
        );
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDC_PERF_CHANGE, 0), 1);
        assert_eq!(sheet.modal_stack.len(), 2);

        // Reject invalid initial size (< 2 MB)
        assert!(sheet.set_active_control_text(IDD_VM_SF_SIZE, "1"));
        assert!(sheet.set_active_control_text(IDD_VM_SF_SIZEMAX, "1024"));
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDD_VM_SF_SET, 0), 0);
        assert!(sheet.last_error.is_some());

        // Accept valid custom size (1024..2048 MB) and verify reboot flag
        assert!(sheet.set_active_control_text(IDD_VM_SF_SIZE, "1024"));
        assert!(sheet.set_active_control_text(IDD_VM_SF_SIZEMAX, "2048"));
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDD_VM_SF_SET, 0), 1);
        assert_eq!(sheet.pending.total_pagefile_allocated_mb(), 1024);
        assert!(sheet.reboot_required);

        // Close Virtual Memory + Performance Options + OK PropertySheet -> ID_PSREBOOTSYSTEM
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDOK, 0), 1);
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDOK, 0), 1);
        assert_eq!(sheet.press_ok(), ID_PSREBOOTSYSTEM);
        assert!(sheet
            .actions
            .contains(&SysdmLaunchAction::RequestSystemReboot));
    }

    #[test]
    fn startup_and_recovery_and_cancel_rollback() {
        let mut sheet = SysdmPropSheet::new(SysdmEdition::WinXp, SysdmConfig::default());
        assert!(sheet.select_tab(SysdmTab::Advanced));
        assert_eq!(
            sheet.dispatch_message(WM_COMMAND, IDC_ADV_RECOVERY_BTN, 0),
            1
        );

        // Change crash dump type to Kernel memory dump (index 2)
        let cb_wparam = IDC_STARTUP_CDMP_TYPE | ((CBN_SELCHANGE as u32) << 16);
        assert_eq!(sheet.dispatch_message(WM_COMMAND, cb_wparam, 2), 1);
        assert_eq!(sheet.pending.crash_dump_type, CrashDumpType::KernelMemoryDump);
        assert_eq!(sheet.pending.crash_dump_file, "%SystemRoot%\\MEMORY.DMP");

        // Clear dump filename -> OK must reject
        assert!(sheet.set_active_control_text(IDC_STARTUP_CDMP_FILENAME, ""));
        let en_wparam = IDC_STARTUP_CDMP_FILENAME | ((EN_CHANGE as u32) << 16);
        assert_eq!(sheet.dispatch_message(WM_COMMAND, en_wparam, 0), 1);
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDOK, 0), 0);
        assert!(sheet.last_error.is_some());

        // Cancel rolls back Startup & Recovery changes
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDCANCEL, 0), 1);
        assert_eq!(sheet.pending.crash_dump_type, CrashDumpType::SmallMemoryDump);
        assert_eq!(sheet.pending.crash_dump_file, "%SystemRoot%\\Minidump");
    }

    #[test]
    fn computer_name_validation_and_system_restore_remote_tabs() {
        assert!(validate_computer_name("VIBE-XP01").is_ok());
        assert!(validate_computer_name("").is_err());
        assert!(validate_computer_name("123456").is_err());
        assert!(validate_computer_name("TOO_LONG_COMPUTER_NAME").is_err());
        assert!(validate_computer_name("BAD.NAME").is_err());

        let mut sheet = SysdmPropSheet::new(SysdmEdition::WinXp, SysdmConfig::default());
        assert!(sheet.select_tab(SysdmTab::ComputerName));
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDC_NETID_CHANGE, 0), 1);
        assert!(sheet.set_active_control_text(IDC_NETID_NEW_NAME, "LAB-NODE1"));
        assert_eq!(sheet.dispatch_message(WM_COMMAND, IDOK, 0), 1);
        assert_eq!(sheet.pending.computer_name, "LAB-NODE1");
        assert!(sheet.reboot_required);

        // System Restore toggle
        assert!(sheet.select_tab(SysdmTab::SystemRestore));
        assert_eq!(
            sheet.dispatch_message(WM_COMMAND, IDC_SR_TURN_OFF_ALL, 0),
            1
        );
        assert!(sheet.pending.turn_off_system_restore);
        assert!(!sheet.pending.sr_drives[0].monitoring);

        // Remote Desktop toggle
        assert!(sheet.select_tab(SysdmTab::Remote));
        assert_eq!(
            sheet.dispatch_message(WM_COMMAND, IDC_REMOTE_DESKTOP_ENABLE, 0),
            1
        );
        assert!(sheet.pending.allow_remote_desktop);
    }

    #[test]
    fn live_dialog_tree_hit_test_and_rgba32_render() {
        let mut sheet = SysdmPropSheet::new(SysdmEdition::WinXp, SysdmConfig::default());
        assert!(sheet.select_tab(SysdmTab::Hardware));

        // Find Device Manager button rect in live RecompDialogTree and click its center
        let devmgr_rect = sheet
            .top_dialog_tree()
            .children
            .iter()
            .find(|c| c.control_id == IDC_DEVMGR_START)
            .expect("IDC_DEVMGR_START child must exist")
            .rect;
        let hit = sheet.click_active_at(
            devmgr_rect.x + devmgr_rect.w / 2,
            devmgr_rect.y + devmgr_rect.h / 2,
        );
        assert_eq!(hit, Some(IDC_DEVMGR_START));
        assert!(sheet
            .actions
            .contains(&SysdmLaunchAction::LaunchDeviceManager));

        let (size, rgba) = sheet.render_active_rgba32([0xD4, 0xD0, 0xC8, 0xFF]);
        assert!(size.w > 0 && size.h > 0);
        assert_eq!(rgba.len(), (size.w as usize) * (size.h as usize) * 4);
    }

    #[test]
    fn sysdm_default_identity_reports_darcy_reed_and_user_profile_path() {
        let cfg = SysdmConfig::default();
        assert_eq!(cfg.registered_owner, "Darcy Reed");
        assert_eq!(cfg.user_name, "Darcy Reed");
        assert!(cfg
            .user_vars
            .iter()
            .any(|v| v.name == "USERPROFILE" && v.value == "C:\\Users\\user"));
        assert!(cfg.user_profiles[0].account_name.contains("Darcy Reed"));
        assert!(cfg.user_profiles[0].account_name.contains("C:\\Users\\user"));
    }
}
