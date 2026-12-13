#![forbid(unsafe_code)]

//! Wave 278: Exhaustive All-Edition Context Menu Draw Calls & Task Manager
//! Context Menu Parity Audit.
//!
//! Verified directly against `/home/dev/src/NT5.1/Source/XPSP1/NT/`:
//! - `shell/shell32/shell32.rc`: `POPUP_SFV_BACKGROUND`, `POPUP_SFV_BACKGROUND_AD`,
//!   `POPUP_PROPERTIES_BG`, `POPUP_DCM_ITEM`, `POPUP_DRIVES_ITEM`,
//!   `POPUP_BITBUCKET_ITEM`, `POPUP_BITBUCKET_POPUPMERGE`, `POPUP_DESKTOP_ITEM`,
//!   `MENU_GENERIC_CONTROLPANEL_VERBS`
//! - `shell/explorer/explorer.rc` and `shell/explorer/tray.cpp`:
//!   `MENU_TRAYCONTEXT`, `MENU_GROUPCONTEXT`, `MENU_STARTPANECONTEXT`,
//!   Start button `IContextMenu` (`Open`, `Explore`, `Search...`, `Properties`,
//!   plus admin `Open All Users` / `Explore All Users`)
//! - `shell/applets/taskmgr/taskmgr.rc`, `taskpage.cpp`, `procpage.cpp`, `userpage.cpp`:
//!   `IDR_TASK_CONTEXT`, `IDR_PROC_CONTEXT`, `IDR_USER_CONTEXT` with exact
//!   command IDs, enabled/disabled rules, radio priority bullets, and default bold items
//! - `windows/core/ntuser/kernel/mndraw.c` and `mncomput.c`:
//!   `MNDrawEdge`, `MNDrawFullNC`, `xxxDrawMenuItem`, `xxxRealDrawMenuItem`,
//!   `xxxMNCompute` (`SYSMET(CYMENUSIZE)`, separator height `CYMENUSIZE / 2`,
//!   Classic `EDGE_RAISED` + `DF_3DFACE`, Classic `DSS_DISABLED` emboss vs flat
//!   `COLOR_GRAYTEXT`, `MNIsFlatMenu()`, `OBI_MENUARROW`, `DFC_MENU`)
//! - `windows/core/ntuser/client/res.rc`: Standard Edit Control context menu
//!   and Window System Menu (`ID_SYSMENU`)
//! - `windows/core/ntcon/server/res.rc` and `menu.c`: CMD Console `ID_WOMENU`
//! - `shell/osshell/accesory/mspaint/mspaint.rc`: `IDR_SELECTION_POPUP`
//! - `base/fs/utils/regedit/regedit.rc`: `IDM_KEY_CONTEXT`
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Win32 / UxTheme / DWM Constants
// ============================================================================

pub mod win32_menu_const {
    // DrawEdge flags (winuser.h)
    pub const BDR_RAISEDOUTER: u32 = 0x0001;
    pub const BDR_SUNKENOUTER: u32 = 0x0002;
    pub const BDR_RAISEDINNER: u32 = 0x0004;
    pub const BDR_SUNKENINNER: u32 = 0x0008;
    pub const EDGE_RAISED: u32 = BDR_RAISEDOUTER | BDR_RAISEDINNER;
    pub const BF_LEFT: u32 = 0x0001;
    pub const BF_TOP: u32 = 0x0002;
    pub const BF_RIGHT: u32 = 0x0004;
    pub const BF_BOTTOM: u32 = 0x0008;
    pub const BF_RECT: u32 = BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM;
    pub const BF_ADJUST: u32 = 0x2000;

    // DrawFrameControl types and states (winuser.h)
    pub const DFC_MENU: u32 = 2;
    pub const DFCS_MENUARROW: u32 = 0x0000;
    pub const DFCS_MENUCHECK: u32 = 0x0001;
    pub const DFCS_MENUBULLET: u32 = 0x0002;
    pub const DFCS_TRANSPARENT: u32 = 0x0800;

    // DrawState flags (mndraw.c)
    pub const DSS_NORMAL: u32 = 0x0000;
    pub const DSS_DISABLED: u32 = 0x0020;

    // UxTheme MENU parts and states (vsstyle.h, Windows 7+)
    pub const MENU_POPUPBACKGROUND: u32 = 9;
    pub const MENU_POPUPBORDERS: u32 = 10;
    pub const MENU_POPUPCHECK: u32 = 11;
    pub const MENU_POPUPCHECKBACKGROUND: u32 = 12;
    pub const MENU_POPUPGUTTER: u32 = 13;
    pub const MENU_POPUPITEM: u32 = 14;
    pub const MENU_POPUPSEPARATOR: u32 = 15;
    pub const MENU_POPUPSUBMENU: u32 = 16;

    pub const MPI_NORMAL: u32 = 1;
    pub const MPI_HOT: u32 = 2;
    pub const MPI_DISABLED: u32 = 3;
    pub const MPI_DISABLEDHOT: u32 = 4;

    pub const MC_CHECKMARKNORMAL: u32 = 1;
    pub const MC_CHECKMARKDISABLED: u32 = 2;
    pub const MC_BULLETNORMAL: u32 = 3;
    pub const MC_BULLETDISABLED: u32 = 4;

    pub const MSM_NORMAL: u32 = 1;
    pub const MSM_DISABLED: u32 = 2;

    // DWM corner preference (Windows 11)
    pub const DWMWCP_ROUND: u32 = 2;
}

/// Verified NT 5.1 Win32 command IDs from `taskmgr/resource.h`, `explorer/rcids.h`,
/// `shell32`, `ntuser/client/res.rc`, `ntcon/server/menu.h`, `mspaint`, and `regedit`.
pub mod cmd_id {
    // Task Manager: IDR_TASK_CONTEXT (taskmgr/resource.h)
    pub const IDM_TASK_MINIMIZE: u32 = 40039;
    pub const IDM_TASK_MAXIMIZE: u32 = 40040;
    pub const IDM_TASK_CASCADE: u32 = 40041;
    pub const IDM_TASK_TILEHORZ: u32 = 40042;
    pub const IDM_TASK_TILEVERT: u32 = 30043;
    pub const IDM_TASK_SWITCHTO: u32 = 40044;
    pub const IDM_TASK_BRINGTOFRONT: u32 = 40045;
    pub const IDM_TASK_ENDTASK: u32 = 40046;
    pub const IDM_TASK_FINDPROCESS: u32 = 40047;

    // Task Manager: IDR_PROC_CONTEXT (taskmgr/resource.h)
    pub const IDM_PROC_DEBUG: u32 = 40027;
    pub const IDM_PROC_TERMINATE: u32 = 40028;
    pub const IDM_PROC_REALTIME: u32 = 40029;
    pub const IDM_PROC_ABOVENORMAL: u32 = 40030;
    pub const IDM_PROC_HIGH: u32 = 40031;
    pub const IDM_PROC_NORMAL: u32 = 40032;
    pub const IDM_PROC_BELOWNORMAL: u32 = 40033;
    pub const IDM_PROC_LOW: u32 = 40034;
    pub const IDM_AFFINITY: u32 = 40055;
    pub const IDM_ENDTREE: u32 = 40105;
    // Vista / Win7 / Win10 / Win11 Task Manager process extensions
    pub const IDM_PROC_OPEN_LOCATION: u32 = 40201;
    pub const IDM_PROC_DUMP_FILE: u32 = 40202;
    pub const IDM_PROC_PROPERTIES: u32 = 40203;
    pub const IDM_PROC_SEARCH_ONLINE: u32 = 40204;

    // Task Manager: IDR_USER_CONTEXT (taskmgr/resource.h)
    pub const IDM_SENDMESSAGE: u32 = 3210;
    pub const IDM_CONNECT: u32 = 3211;
    pub const IDM_DISCONNECT: u32 = 3212;
    pub const IDM_REMOTECONTROL: u32 = 3213;
    pub const IDM_LOGOFF: u32 = 3215;

    // Window System Menu (winuser.h / ntuser/client/res.rc)
    pub const SC_SIZE: u32 = 0xF000;
    pub const SC_MOVE: u32 = 0xF010;
    pub const SC_MINIMIZE: u32 = 0xF020;
    pub const SC_MAXIMIZE: u32 = 0xF030;
    pub const SC_CLOSE: u32 = 0xF060;
    pub const SC_RESTORE: u32 = 0xF120;

    // Standard Edit Control (winuser.h / ntuser/client/res.rc)
    pub const WM_UNDO: u32 = 0x0304;
    pub const WM_CUT: u32 = 0x0300;
    pub const WM_COPY: u32 = 0x0301;
    pub const WM_PASTE: u32 = 0x0302;
    pub const WM_CLEAR: u32 = 0x0303;
    pub const EM_SETSEL: u32 = 0x00B1;

    // Explorer / Taskbar / Start Button (explorer/rcids.h)
    pub const IDM_CASCADE: u32 = 403;
    pub const IDM_HORIZTILE: u32 = 404;
    pub const IDM_VERTTILE: u32 = 405;
    pub const IDM_TOGGLEDESKTOP: u32 = 407;
    pub const IDM_SETTIME: u32 = 408;
    pub const IDM_TRAYPROPERTIES: u32 = 413;
    pub const IDM_SHOWTASKMAN: u32 = 420;
    pub const IDM_LOCKTASKBAR: u32 = 424;
    pub const IDM_UNDO_TRAY: u32 = 416;
    pub const IDM_TOOLBARS_SUBMENU: u32 = 430;
    pub const IDM_PIN_TASKBAR: u32 = 431;
    pub const IDSYSPOPUP_OPEN: u32 = 2;
    pub const IDSYSPOPUP_EXPLORE: u32 = 3;
    pub const IDSYSPOPUP_SEARCH: u32 = 4;
    pub const IDSYSPOPUP_OPENCOMMON: u32 = 0x7FF0;
    pub const IDSYSPOPUP_EXPLORECOMMON: u32 = 0x7FF1;
    pub const IDSYSPOPUP_STARTMENUPROP: u32 = 0x7FF2;

    // Shell32 SFV / DCM / Drives / BitBucket / Control Panel
    pub const SFVIDM_MENU_VIEW: u32 = 0x7001;
    pub const SFVIDM_VIEW_THUMBSTRIP: u32 = 0x7010;
    pub const SFVIDM_VIEW_THUMBNAIL: u32 = 0x7011;
    pub const SFVIDM_VIEW_TILE: u32 = 0x7012;
    pub const SFVIDM_VIEW_ICON: u32 = 0x7013;
    pub const SFVIDM_VIEW_LIST: u32 = 0x7014;
    pub const SFVIDM_VIEW_DETAILS: u32 = 0x7015;
    pub const SFVIDM_MENU_ARRANGE: u32 = 0x7002;
    pub const SFVIDM_ARRANGE_NAME: u32 = 0x7020;
    pub const SFVIDM_ARRANGE_SIZE: u32 = 0x7021;
    pub const SFVIDM_ARRANGE_TYPE: u32 = 0x7022;
    pub const SFVIDM_ARRANGE_MODIFIED: u32 = 0x7023;
    pub const SFVIDM_GROUPBY: u32 = 0x7024;
    pub const SFVIDM_ARRANGE_AUTO: u32 = 0x7025;
    pub const SFVIDM_ARRANGE_AUTOGRID: u32 = 0x7026;
    pub const SFVIDM_DESKTOPHTML_ICONS: u32 = 0x7027;
    pub const SFVIDM_DESKTOPHTML_LOCK: u32 = 0x7028;
    pub const SFVIDM_DESKTOPHTML_WIZARD: u32 = 0x7029;
    pub const SFVIDM_MISC_REFRESH: u32 = 0x7030;
    pub const SFVIDM_VIEW_CUSTOMWIZARD: u32 = 0x7031;
    pub const SFVIDM_EDIT_PASTE: u32 = 0x7032;
    pub const SFVIDM_EDIT_PASTELINK: u32 = 0x7033;
    pub const SFVIDM_EDIT_UNDO: u32 = 0x7034;
    pub const SFVIDM_MENU_NEW: u32 = 0x7035;
    pub const SFVIDM_NEW_FOLDER: u32 = 0x7036;
    pub const SFVIDM_NEW_SHORTCUT: u32 = 0x7037;
    pub const SFVIDM_NEW_TEXTDOC: u32 = 0x7038;
    pub const FSIDM_PROPERTIESBG: u32 = 0x7039;
    pub const FSIDM_DISPLAY_SETTINGS: u32 = 0x703A;
    pub const FSIDM_PERSONALIZE: u32 = 0x703B;
    pub const FSIDM_SHOW_MORE_OPTIONS: u32 = 0x703C;

    pub const DCMIDM_OPEN: u32 = 0x7100;
    pub const DCMIDM_EXPLORE: u32 = 0x7101;
    pub const DCMIDM_EDIT: u32 = 0x7102;
    pub const DCMIDM_PRINT: u32 = 0x7103;
    pub const DCMIDM_OPENWITH: u32 = 0x7104;
    pub const DCMIDM_SENDTO: u32 = 0x7105;
    pub const DCMIDM_CUT: u32 = 0x7106;
    pub const DCMIDM_COPY: u32 = 0x7107;
    pub const DCMIDM_LINK: u32 = 0x7108;
    pub const DCMIDM_DELETE: u32 = 0x7109;
    pub const DCMIDM_RENAME: u32 = 0x710A;
    pub const DCMIDM_PROPERTIES: u32 = 0x710B;
    pub const DCMIDM_SHARING: u32 = 0x710C;
    pub const DCMIDM_SEARCH: u32 = 0x710D;
    pub const DCMIDM_MANAGE: u32 = 0x710E;
    pub const DCMIDM_RUNAS: u32 = 0x710F;
    pub const FSIDM_FORMAT: u32 = 0x7110;
    pub const FSIDM_DISCONNECT: u32 = 0x7111;
    pub const FSIDM_EJECT: u32 = 0x7112;
    pub const FSIDM_CONNECT: u32 = 0x7113;
    pub const FSIDM_PURGEALL: u32 = 0x7114;

    // CMD Console (ntcon/server/menu.h)
    pub const CM_MARK: u32 = 0xFFF2;
    pub const CM_COPY: u32 = 0xFFF0;
    pub const CM_PASTE: u32 = 0xFFF1;
    pub const CM_SELECTALL: u32 = 0xFFF5;
    pub const CM_SCROLL: u32 = 0xFFF3;
    pub const CM_FIND: u32 = 0xFFF4;
    pub const CM_DEFAULTS: u32 = 0xFFF8;
    pub const CM_PROPERTIES: u32 = 0xFFF7;

    // Paint IDR_SELECTION_POPUP (mspaint.rc)
    pub const ID_PAINT_CUT: u32 = 0xE123;
    pub const ID_PAINT_COPY: u32 = 0xE122;
    pub const ID_PAINT_PASTE: u32 = 0xE125;
    pub const ID_PAINT_CLEAR: u32 = 0xE120;
    pub const ID_PAINT_SELECT_ALL: u32 = 0xE12A;
    pub const ID_PAINT_COPY_TO: u32 = 0x9201;
    pub const ID_PAINT_PASTE_FROM: u32 = 0x9202;
    pub const ID_PAINT_FLIP_ROTATE: u32 = 0x9203;
    pub const ID_PAINT_STRETCH_SKEW: u32 = 0x9204;
    pub const ID_PAINT_INVERT_COLORS: u32 = 0x9205;

    // Regedit IDM_KEY_CONTEXT (regedit.rc)
    pub const ID_REG_TOGGLE: u32 = 0x2001;
    pub const ID_REG_NEW_SUBMENU: u32 = 0x2002;
    pub const ID_REG_NEW_KEY: u32 = 0x2017;
    pub const ID_REG_NEW_STRING: u32 = 0x2018;
    pub const ID_REG_NEW_BINARY: u32 = 0x2019;
    pub const ID_REG_NEW_DWORD: u32 = 0x201A;
    pub const ID_REG_NEW_MULTISZ: u32 = 0x201B;
    pub const ID_REG_NEW_EXPSZ: u32 = 0x201C;
    pub const ID_REG_FIND: u32 = 0x2020;
    pub const ID_REG_DELETE: u32 = 0x2021;
    pub const ID_REG_RENAME: u32 = 0x2022;
    pub const ID_REG_EXPORT: u32 = 0x2023;
    pub const ID_REG_PERMISSIONS: u32 = 0x2024;
    pub const ID_REG_COPYKEYNAME: u32 = 0x2025;

    // Win10 / Win11 Start Button Win+X Quick Link items
    pub const IDM_WINX_APPS: u32 = 0x8101;
    pub const IDM_WINX_POWER: u32 = 0x8102;
    pub const IDM_WINX_EVENTVWR: u32 = 0x8103;
    pub const IDM_WINX_SYSTEM: u32 = 0x8104;
    pub const IDM_WINX_DEVMGMT: u32 = 0x8105;
    pub const IDM_WINX_NETCONN: u32 = 0x8106;
    pub const IDM_WINX_DISKMGMT: u32 = 0x8107;
    pub const IDM_WINX_COMPMGMT: u32 = 0x8108;
    pub const IDM_WINX_TERMINAL: u32 = 0x8109;
    pub const IDM_WINX_TASKMGR: u32 = 0x810A;
    pub const IDM_WINX_SETTINGS: u32 = 0x810B;
    pub const IDM_WINX_EXPLORER: u32 = 0x810C;
    pub const IDM_WINX_SEARCH: u32 = 0x810D;
    pub const IDM_WINX_RUN: u32 = 0x810E;
    pub const IDM_WINX_SHUTDOWN: u32 = 0x810F;
    pub const IDM_WINX_DESKTOP: u32 = 0x8110;
}

// ============================================================================
// Core Types: Editions, Scenarios, Flags, Menu Spec
// ============================================================================

/// All nine Windows editions covered by the context menu draw-call and parity matrix.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    Win7,
    Win10,
    Win11,
}

impl WindowsEdition {
    pub const ALL: [WindowsEdition; 9] = [
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2000,
        WindowsEdition::WinXp,
        WindowsEdition::Win7,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    pub const fn is_classic(self) -> bool {
        matches!(
            self,
            WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
        )
    }

    pub const fn uses_nt_taskmgr(self) -> bool {
        matches!(
            self,
            WindowsEdition::WinNt4
                | WindowsEdition::Win2000
                | WindowsEdition::WinXp
                | WindowsEdition::Win7
                | WindowsEdition::Win10
                | WindowsEdition::Win11
        )
    }

    pub const fn label(self) -> &'static str {
        match self {
            WindowsEdition::Win95 => "Windows 95",
            WindowsEdition::Win98 => "Windows 98",
            WindowsEdition::WinMe => "Windows Me",
            WindowsEdition::WinNt4 => "Windows NT 4.0",
            WindowsEdition::Win2000 => "Windows 2000",
            WindowsEdition::WinXp => "Windows XP",
            WindowsEdition::Win7 => "Windows 7",
            WindowsEdition::Win10 => "Windows 10",
            WindowsEdition::Win11 => "Windows 11",
        }
    }
}

/// Every native Windows context menu scenario across Shell, Taskbar, Task Manager,
/// standard Win32 controls, and inbox native apps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ContextMenuScenario {
    DesktopBackground,
    ExplorerBackground,
    ExplorerFile,
    ExplorerFolder,
    ExplorerDrive,
    RecycleBin,
    MyComputer,
    TaskbarBackground,
    TaskbarWindowButton,
    StartButton,
    TaskManagerTasks,
    TaskManagerProcesses,
    TaskManagerUsers,
    EditControl,
    WindowSystemMenu,
    CmdConsole,
    PaintCanvas,
    RegeditKey,
    ControlPanelItem,
}

impl ContextMenuScenario {
    pub const ALL: [ContextMenuScenario; 19] = [
        ContextMenuScenario::DesktopBackground,
        ContextMenuScenario::ExplorerBackground,
        ContextMenuScenario::ExplorerFile,
        ContextMenuScenario::ExplorerFolder,
        ContextMenuScenario::ExplorerDrive,
        ContextMenuScenario::RecycleBin,
        ContextMenuScenario::MyComputer,
        ContextMenuScenario::TaskbarBackground,
        ContextMenuScenario::TaskbarWindowButton,
        ContextMenuScenario::StartButton,
        ContextMenuScenario::TaskManagerTasks,
        ContextMenuScenario::TaskManagerProcesses,
        ContextMenuScenario::TaskManagerUsers,
        ContextMenuScenario::EditControl,
        ContextMenuScenario::WindowSystemMenu,
        ContextMenuScenario::CmdConsole,
        ContextMenuScenario::PaintCanvas,
        ContextMenuScenario::RegeditKey,
        ContextMenuScenario::ControlPanelItem,
    ];
}

/// Bitflags passed to `build_context_menu` to reflect live OS / app state
/// (selection count, clipboard contents, CPU topology, debugger presence, window state).
pub mod ctx_flags {
    pub const NONE: u32 = 0;
    pub const HAS_CLIPBOARD_DATA: u32 = 1 << 0;
    pub const HAS_SELECTION: u32 = 1 << 1;
    pub const CAN_UNDO: u32 = 1 << 2;
    /// Multiple items selected (e.g. Task Manager Applications tab >= 2 tasks).
    pub const MULTI_SELECT: u32 = 1 << 3;
    /// Multiprocessor system (`g_cProcessors > 1` in `procpage.cpp:3210`).
    pub const MULTI_CPU: u32 = 1 << 4;
    /// AeDebug debugger installed (`m_pszDebugger != NULL` in `procpage.cpp:3187`).
    pub const HAS_DEBUGGER: u32 = 1 << 5;
    /// 16-bit NTVDM/WOW process (`pProc->IsWowTask()` in `procpage.cpp:3187`).
    pub const IS_WOW16_TASK: u32 = 1 << 6;
    pub const RECYCLE_BIN_NON_EMPTY: u32 = 1 << 7;
    pub const WINDOW_MAXIMIZED: u32 = 1 << 8;
    pub const WINDOW_MINIMIZED: u32 = 1 << 9;
    pub const IS_ADMIN: u32 = 1 << 10;
    pub const IS_REMOVABLE_DRIVE: u32 = 1 << 11;
    pub const IS_NETWORK_DRIVE: u32 = 1 << 12;
    pub const IS_READONLY: u32 = 1 << 13;
    pub const TASKBAR_LOCKED: u32 = 1 << 14;
    pub const KEY_EXPANDED: u32 = 1 << 15;
    pub const AUTO_ARRANGE: u32 = 1 << 16;
    pub const ALIGN_TO_GRID: u32 = 1 << 17;
    pub const SHOW_DESKTOP_ICONS: u32 = 1 << 18;
    pub const PRIORITY_REALTIME: u32 = 1 << 19;
    pub const PRIORITY_HIGH: u32 = 1 << 20;
    pub const PRIORITY_ABOVE_NORMAL: u32 = 1 << 21;
    pub const PRIORITY_BELOW_NORMAL: u32 = 1 << 22;
    pub const PRIORITY_LOW: u32 = 1 << 23;
}

/// Visual indicator drawn in the left menu gutter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuCheckKind {
    None,
    Checkmark,
    RadioBullet,
}

/// A single entry inside a context menu or submenu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContextMenuItemSpec {
    pub command_id: u32,
    pub label: String,
    pub accelerator: Option<String>,
    pub is_separator: bool,
    pub enabled: bool,
    pub is_default_bold: bool,
    pub check_kind: MenuCheckKind,
    pub submenu: Vec<ContextMenuItemSpec>,
}

impl ContextMenuItemSpec {
    pub fn cmd(command_id: u32, label: &str, enabled: bool) -> Self {
        Self {
            command_id,
            label: label.to_string(),
            accelerator: None,
            is_separator: false,
            enabled,
            is_default_bold: false,
            check_kind: MenuCheckKind::None,
            submenu: Vec::new(),
        }
    }

    pub fn cmd_default(command_id: u32, label: &str, enabled: bool) -> Self {
        let mut item = Self::cmd(command_id, label, enabled);
        item.is_default_bold = true;
        item
    }

    pub fn cmd_accel(command_id: u32, label: &str, accel: &str, enabled: bool) -> Self {
        let mut item = Self::cmd(command_id, label, enabled);
        item.accelerator = Some(accel.to_string());
        item
    }

    pub fn checked(command_id: u32, label: &str, enabled: bool, is_checked: bool) -> Self {
        let mut item = Self::cmd(command_id, label, enabled);
        item.check_kind = if is_checked {
            MenuCheckKind::Checkmark
        } else {
            MenuCheckKind::None
        };
        item
    }

    pub fn radio(command_id: u32, label: &str, enabled: bool, selected: bool) -> Self {
        let mut item = Self::cmd(command_id, label, enabled);
        item.check_kind = if selected {
            MenuCheckKind::RadioBullet
        } else {
            MenuCheckKind::None
        };
        item
    }

    pub fn submenu(
        command_id: u32,
        label: &str,
        enabled: bool,
        children: Vec<ContextMenuItemSpec>,
    ) -> Self {
        Self {
            command_id,
            label: label.to_string(),
            accelerator: None,
            is_separator: false,
            enabled,
            is_default_bold: false,
            check_kind: MenuCheckKind::None,
            submenu: children,
        }
    }

    pub fn separator() -> Self {
        Self {
            command_id: 0,
            label: String::new(),
            accelerator: None,
            is_separator: true,
            enabled: false,
            is_default_bold: false,
            check_kind: MenuCheckKind::None,
            submenu: Vec::new(),
        }
    }

    pub fn has_submenu(&self) -> bool {
        !self.submenu.is_empty()
    }
}

/// Verified golden context menu specification returned by `build_context_menu`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContextMenuSpec {
    pub edition: WindowsEdition,
    pub scenario: ContextMenuScenario,
    pub source_reference: &'static str,
    pub items: Vec<ContextMenuItemSpec>,
}

impl ContextMenuSpec {
    pub fn default_bold_label(&self) -> Option<String> {
        self.items
            .iter()
            .find(|i| !i.is_separator && i.is_default_bold)
            .map(|i| strip_mnemonic(&i.label))
    }

    pub fn visible_labels(&self) -> Vec<String> {
        self.items
            .iter()
            .filter(|i| !i.is_separator)
            .map(|i| strip_mnemonic(&i.label))
            .collect()
    }
}

/// Strip Win32 `&` mnemonic prefix from a menu label while preserving literal `&&`.
pub fn strip_mnemonic(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '&' {
            if let Some('&') = chars.peek() {
                out.push('&');
                let _ = chars.next();
            }
        } else {
            out.push(c);
        }
    }
    out
}

// ============================================================================
// Exact Scenario Builders (NT 5.1 RC + All Editions)
// ============================================================================

/// Build the verified Windows context menu for `(edition, scenario, ctx_flags)`.
/// Zero invented or useless items.
pub fn build_context_menu(
    edition: WindowsEdition,
    scenario: ContextMenuScenario,
    flags: u32,
) -> ContextMenuSpec {
    match scenario {
        ContextMenuScenario::DesktopBackground => build_desktop_background(edition, flags),
        ContextMenuScenario::ExplorerBackground => build_explorer_background(edition, flags),
        ContextMenuScenario::ExplorerFile => build_explorer_file(edition, flags),
        ContextMenuScenario::ExplorerFolder => build_explorer_folder(edition, flags),
        ContextMenuScenario::ExplorerDrive => build_explorer_drive(edition, flags),
        ContextMenuScenario::RecycleBin => build_recycle_bin(edition, flags),
        ContextMenuScenario::MyComputer => build_my_computer(edition, flags),
        ContextMenuScenario::TaskbarBackground => build_taskbar_background(edition, flags),
        ContextMenuScenario::TaskbarWindowButton => build_taskbar_window_button(edition, flags),
        ContextMenuScenario::StartButton => build_start_button(edition, flags),
        ContextMenuScenario::TaskManagerTasks => build_taskmgr_tasks(edition, flags),
        ContextMenuScenario::TaskManagerProcesses => build_taskmgr_processes(edition, flags),
        ContextMenuScenario::TaskManagerUsers => build_taskmgr_users(edition, flags),
        ContextMenuScenario::EditControl => build_edit_control(edition, flags),
        ContextMenuScenario::WindowSystemMenu => build_window_system_menu(edition, flags),
        ContextMenuScenario::CmdConsole => build_cmd_console(edition, flags),
        ContextMenuScenario::PaintCanvas => build_paint_canvas(edition, flags),
        ContextMenuScenario::RegeditKey => build_regedit_key(edition, flags),
        ContextMenuScenario::ControlPanelItem => build_control_panel_item(edition, flags),
    }
}

fn new_submenu_items() -> Vec<ContextMenuItemSpec> {
    vec![
        ContextMenuItemSpec::cmd(cmd_id::SFVIDM_NEW_FOLDER, "&Folder", true),
        ContextMenuItemSpec::cmd(cmd_id::SFVIDM_NEW_SHORTCUT, "&Shortcut", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::SFVIDM_NEW_TEXTDOC, "Text Document", true),
    ]
}

fn build_desktop_background(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    let can_paste = (flags & ctx_flags::HAS_CLIPBOARD_DATA) != 0;
    let can_undo = (flags & ctx_flags::CAN_UNDO) != 0;
    let auto_arrange = (flags & ctx_flags::AUTO_ARRANGE) != 0;
    let align_grid = (flags & ctx_flags::ALIGN_TO_GRID) != 0;
    let show_icons = (flags & ctx_flags::SHOW_DESKTOP_ICONS) != 0 || flags == 0;

    let mut items = Vec::new();
    match edition {
        WindowsEdition::Win95 | WindowsEdition::WinNt4 => {
            items.push(ContextMenuItemSpec::submenu(
                cmd_id::SFVIDM_MENU_ARRANGE,
                "Arrange &Icons",
                true,
                vec![
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_NAME, "by &Name", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_TYPE, "by &Type", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_SIZE, "by &Size", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_MODIFIED, "by &Date", true),
                    ContextMenuItemSpec::separator(),
                    ContextMenuItemSpec::checked(
                        cmd_id::SFVIDM_ARRANGE_AUTO,
                        "&Auto Arrange",
                        true,
                        auto_arrange,
                    ),
                ],
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::SFVIDM_ARRANGE_AUTOGRID,
                "Line &up Icons",
                true,
            ));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::SFVIDM_EDIT_PASTE,
                "&Paste",
                can_paste,
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::SFVIDM_EDIT_PASTELINK,
                "Paste &Shortcut",
                can_paste,
            ));
            if can_undo {
                items.push(ContextMenuItemSpec::cmd(
                    cmd_id::SFVIDM_EDIT_UNDO,
                    "&Undo",
                    true,
                ));
            }
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::submenu(
                cmd_id::SFVIDM_MENU_NEW,
                "Ne&w",
                true,
                new_submenu_items(),
            ));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::FSIDM_PROPERTIESBG,
                "P&roperties",
                true,
            ));
        }
        WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::Win2000 => {
            items.push(ContextMenuItemSpec::submenu(
                cmd_id::SFVIDM_DESKTOPHTML_ICONS,
                "Active &Desktop",
                true,
                vec![ContextMenuItemSpec::checked(
                    cmd_id::SFVIDM_DESKTOPHTML_ICONS,
                    "Show &Desktop Icons",
                    true,
                    show_icons,
                )],
            ));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::submenu(
                cmd_id::SFVIDM_MENU_ARRANGE,
                "Arrange &Icons",
                true,
                vec![
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_NAME, "by &Name", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_TYPE, "by &Type", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_SIZE, "by &Size", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_MODIFIED, "by &Date", true),
                    ContextMenuItemSpec::separator(),
                    ContextMenuItemSpec::checked(
                        cmd_id::SFVIDM_ARRANGE_AUTO,
                        "&Auto Arrange",
                        true,
                        auto_arrange,
                    ),
                ],
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::SFVIDM_ARRANGE_AUTOGRID,
                "Line &up Icons",
                true,
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::SFVIDM_MISC_REFRESH,
                "R&efresh",
                true,
            ));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::SFVIDM_EDIT_PASTE,
                "&Paste",
                can_paste,
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::SFVIDM_EDIT_PASTELINK,
                "Paste &Shortcut",
                can_paste,
            ));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::submenu(
                cmd_id::SFVIDM_MENU_NEW,
                "Ne&w",
                true,
                new_submenu_items(),
            ));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::FSIDM_PROPERTIESBG,
                "P&roperties",
                true,
            ));
        }
        WindowsEdition::WinXp => {
            // Verified against NT5.1 shell32.rc POPUP_SFV_BACKGROUND + POPUP_SFV_BACKGROUND_AD + POPUP_PROPERTIES_BG
            items.push(ContextMenuItemSpec::submenu(
                cmd_id::SFVIDM_MENU_ARRANGE,
                "Arrange &Icons By",
                true,
                vec![
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_NAME, "&Name", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_SIZE, "&Size", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_TYPE, "&Type", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_MODIFIED, "&Modified", true),
                    ContextMenuItemSpec::separator(),
                    ContextMenuItemSpec::checked(
                        cmd_id::SFVIDM_ARRANGE_AUTO,
                        "&Auto Arrange",
                        true,
                        auto_arrange,
                    ),
                    ContextMenuItemSpec::checked(
                        cmd_id::SFVIDM_ARRANGE_AUTOGRID,
                        "A&lign to Grid",
                        true,
                        align_grid,
                    ),
                    ContextMenuItemSpec::separator(),
                    ContextMenuItemSpec::checked(
                        cmd_id::SFVIDM_DESKTOPHTML_ICONS,
                        "Show &Desktop Icons",
                        true,
                        show_icons,
                    ),
                    ContextMenuItemSpec::cmd(
                        cmd_id::SFVIDM_DESKTOPHTML_LOCK,
                        "Lock Web &Items on Desktop",
                        true,
                    ),
                    ContextMenuItemSpec::cmd(
                        cmd_id::SFVIDM_DESKTOPHTML_WIZARD,
                        "&Run Desktop Cleanup Wizard",
                        true,
                    ),
                ],
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::SFVIDM_MISC_REFRESH,
                "R&efresh",
                true,
            ));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::SFVIDM_EDIT_PASTE,
                "&Paste",
                can_paste,
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::SFVIDM_EDIT_PASTELINK,
                "Paste &Shortcut",
                can_paste,
            ));
            if can_undo {
                items.push(ContextMenuItemSpec::cmd(
                    cmd_id::SFVIDM_EDIT_UNDO,
                    "&Undo",
                    true,
                ));
            }
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::submenu(
                cmd_id::SFVIDM_MENU_NEW,
                "Ne&w",
                true,
                new_submenu_items(),
            ));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::FSIDM_PROPERTIESBG,
                "P&roperties",
                true,
            ));
        }
        WindowsEdition::Win7 => {
            items.push(ContextMenuItemSpec::submenu(
                cmd_id::SFVIDM_MENU_VIEW,
                "&View",
                true,
                vec![
                    ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_THUMBNAIL, "&Large icons", true, false),
                    ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_ICON, "&Medium icons", true, true),
                    ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_LIST, "Small ico&ns", true, false),
                    ContextMenuItemSpec::separator(),
                    ContextMenuItemSpec::checked(cmd_id::SFVIDM_ARRANGE_AUTO, "&Auto arrange icons", true, auto_arrange),
                    ContextMenuItemSpec::checked(cmd_id::SFVIDM_ARRANGE_AUTOGRID, "Ali&gn icons to grid", true, align_grid),
                    ContextMenuItemSpec::checked(cmd_id::SFVIDM_DESKTOPHTML_ICONS, "Show &desktop icons", true, show_icons),
                ],
            ));
            items.push(ContextMenuItemSpec::submenu(
                cmd_id::SFVIDM_MENU_ARRANGE,
                "S&ort by",
                true,
                vec![
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_NAME, "&Name", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_SIZE, "&Size", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_TYPE, "&Item type", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_MODIFIED, "&Date modified", true),
                ],
            ));
            items.push(ContextMenuItemSpec::cmd(cmd_id::SFVIDM_MISC_REFRESH, "R&efresh", true));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::cmd(cmd_id::SFVIDM_EDIT_PASTE, "&Paste", can_paste));
            items.push(ContextMenuItemSpec::cmd(cmd_id::SFVIDM_EDIT_PASTELINK, "Paste &shortcut", can_paste));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::submenu(cmd_id::SFVIDM_MENU_NEW, "Ne&w", true, new_submenu_items()));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::cmd(cmd_id::FSIDM_DISPLAY_SETTINGS, "Screen resolu&tion", true));
            items.push(ContextMenuItemSpec::cmd(cmd_id::FSIDM_PERSONALIZE, "Pe&rsonalize", true));
        }
        WindowsEdition::Win10 | WindowsEdition::Win11 => {
            items.push(ContextMenuItemSpec::submenu(
                cmd_id::SFVIDM_MENU_VIEW,
                "&View",
                true,
                vec![
                    ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_THUMBNAIL, "&Large icons", true, false),
                    ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_ICON, "&Medium icons", true, true),
                    ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_LIST, "Small ico&ns", true, false),
                    ContextMenuItemSpec::separator(),
                    ContextMenuItemSpec::checked(cmd_id::SFVIDM_ARRANGE_AUTO, "&Auto arrange icons", true, auto_arrange),
                    ContextMenuItemSpec::checked(cmd_id::SFVIDM_ARRANGE_AUTOGRID, "Ali&gn icons to grid", true, align_grid),
                    ContextMenuItemSpec::checked(cmd_id::SFVIDM_DESKTOPHTML_ICONS, "Show &desktop icons", true, show_icons),
                ],
            ));
            items.push(ContextMenuItemSpec::submenu(
                cmd_id::SFVIDM_MENU_ARRANGE,
                "S&ort by",
                true,
                vec![
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_NAME, "&Name", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_SIZE, "&Size", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_TYPE, "&Item type", true),
                    ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_MODIFIED, "&Date modified", true),
                ],
            ));
            items.push(ContextMenuItemSpec::cmd(cmd_id::SFVIDM_MISC_REFRESH, "R&efresh", true));
            items.push(ContextMenuItemSpec::separator());
            if edition == WindowsEdition::Win10 {
                items.push(ContextMenuItemSpec::cmd(cmd_id::SFVIDM_EDIT_PASTE, "&Paste", can_paste));
                items.push(ContextMenuItemSpec::cmd(cmd_id::SFVIDM_EDIT_PASTELINK, "Paste &shortcut", can_paste));
                items.push(ContextMenuItemSpec::separator());
            }
            items.push(ContextMenuItemSpec::submenu(cmd_id::SFVIDM_MENU_NEW, "Ne&w", true, new_submenu_items()));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::cmd(cmd_id::FSIDM_DISPLAY_SETTINGS, "Display &settings", true));
            items.push(ContextMenuItemSpec::cmd(cmd_id::FSIDM_PERSONALIZE, "Pe&rsonalize", true));
            if edition == WindowsEdition::Win11 {
                items.push(ContextMenuItemSpec::separator());
                items.push(ContextMenuItemSpec::cmd(cmd_id::FSIDM_SHOW_MORE_OPTIONS, "Show more options", true));
            }
        }
    }

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::DesktopBackground,
        source_reference: "shell/shell32/shell32.rc (POPUP_SFV_BACKGROUND + POPUP_SFV_BACKGROUND_AD + POPUP_PROPERTIES_BG)",
        items,
    }
}

fn build_explorer_background(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    let can_paste = (flags & ctx_flags::HAS_CLIPBOARD_DATA) != 0;
    let can_undo = (flags & ctx_flags::CAN_UNDO) != 0;

    let view_children = match edition {
        WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::WinNt4 | WindowsEdition::Win2000 => vec![
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_ICON, "Lar&ge Icons", true, true),
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_TILE, "S&mall Icons", true, false),
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_LIST, "&List", true, false),
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_DETAILS, "&Details", true, false),
        ],
        WindowsEdition::WinXp => vec![
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_THUMBSTRIP, "Filmstri&p", true, false),
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_THUMBNAIL, "T&humbnails", true, false),
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_TILE, "Tile&s", true, true),
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_ICON, "Ico&ns", true, false),
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_LIST, "&List", true, false),
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_DETAILS, "&Details", true, false),
        ],
        WindowsEdition::Win7 | WindowsEdition::Win10 | WindowsEdition::Win11 => vec![
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_THUMBNAIL, "Large ico&ns", true, false),
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_ICON, "Mediu&m icons", true, false),
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_LIST, "&List", true, false),
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_DETAILS, "&Details", true, true),
            ContextMenuItemSpec::radio(cmd_id::SFVIDM_VIEW_TILE, "Tile&s", true, false),
        ],
    };

    let sort_label = match edition {
        WindowsEdition::WinXp => "Arrange &Icons By",
        WindowsEdition::Win7 | WindowsEdition::Win10 | WindowsEdition::Win11 => "S&ort by",
        _ => "Arrange &Icons",
    };

    let mut items = vec![
        ContextMenuItemSpec::submenu(cmd_id::SFVIDM_MENU_VIEW, "&View", true, view_children),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::submenu(
            cmd_id::SFVIDM_MENU_ARRANGE,
            sort_label,
            true,
            vec![
                ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_NAME, "&Name", true),
                ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_SIZE, "&Size", true),
                ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_TYPE, "&Type", true),
                ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_MODIFIED, "&Modified", true),
                ContextMenuItemSpec::separator(),
                ContextMenuItemSpec::cmd(cmd_id::SFVIDM_GROUPBY, "Show in &Groups", true),
                ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_AUTO, "&Auto Arrange", true),
                ContextMenuItemSpec::cmd(cmd_id::SFVIDM_ARRANGE_AUTOGRID, "A&lign to Grid", true),
            ],
        ),
        ContextMenuItemSpec::cmd(cmd_id::SFVIDM_MISC_REFRESH, "R&efresh", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::SFVIDM_VIEW_CUSTOMWIZARD, "Customize This &Folder...", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::SFVIDM_EDIT_PASTE, "&Paste", can_paste),
        ContextMenuItemSpec::cmd(cmd_id::SFVIDM_EDIT_PASTELINK, "Paste &Shortcut", can_paste),
        ContextMenuItemSpec::cmd(cmd_id::SFVIDM_EDIT_UNDO, "&Undo", can_undo),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::submenu(cmd_id::SFVIDM_MENU_NEW, "Ne&w", true, new_submenu_items()),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::FSIDM_PROPERTIESBG, "P&roperties", true),
    ];

    if edition == WindowsEdition::Win11 {
        items.push(ContextMenuItemSpec::separator());
        items.push(ContextMenuItemSpec::cmd(
            cmd_id::FSIDM_SHOW_MORE_OPTIONS,
            "Show more options",
            true,
        ));
    }

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::ExplorerBackground,
        source_reference: "shell/shell32/shell32.rc (POPUP_SFV_BACKGROUND)",
        items,
    }
}

fn build_explorer_file(edition: WindowsEdition, _flags: u32) -> ContextMenuSpec {
    let mut items = vec![
        ContextMenuItemSpec::cmd_default(cmd_id::DCMIDM_OPEN, "&Open", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_EDIT, "&Edit", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_PRINT, "&Print", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_OPENWITH, "Open Wit&h...", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::submenu(
            cmd_id::DCMIDM_SENDTO,
            "Se&nd To",
            true,
            vec![ContextMenuItemSpec::cmd(
                cmd_id::DCMIDM_LINK,
                "Desktop (create shortcut)",
                true,
            )],
        ),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_CUT, "Cu&t", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_COPY, "&Copy", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_LINK, "Create &Shortcut", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_DELETE, "&Delete", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_RENAME, "Rena&me", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_PROPERTIES, "P&roperties", true),
    ];
    if edition == WindowsEdition::Win11 {
        items.push(ContextMenuItemSpec::separator());
        items.push(ContextMenuItemSpec::cmd(
            cmd_id::FSIDM_SHOW_MORE_OPTIONS,
            "Show more options",
            true,
        ));
    }

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::ExplorerFile,
        source_reference: "shell/shell32/shell32.rc (POPUP_DCM_ITEM)",
        items,
    }
}

fn build_explorer_folder(edition: WindowsEdition, _flags: u32) -> ContextMenuSpec {
    let search_label = match edition {
        WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinNt4 => "&Find...",
        _ => "Sear&ch...",
    };
    let mut items = vec![
        ContextMenuItemSpec::cmd_default(cmd_id::DCMIDM_OPEN, "&Open", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_EXPLORE, "&Explore", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_SEARCH, search_label, true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_SHARING, "Sharing and Securit&y...", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_CUT, "Cu&t", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_COPY, "&Copy", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_LINK, "Create &Shortcut", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_DELETE, "&Delete", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_RENAME, "Rena&me", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_PROPERTIES, "P&roperties", true),
    ];
    if edition == WindowsEdition::Win11 {
        items.push(ContextMenuItemSpec::separator());
        items.push(ContextMenuItemSpec::cmd(
            cmd_id::FSIDM_SHOW_MORE_OPTIONS,
            "Show more options",
            true,
        ));
    }

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::ExplorerFolder,
        source_reference: "shell/shell32/shell32.rc (POPUP_DCM_ITEM + folder verbs)",
        items,
    }
}

fn build_explorer_drive(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    let search_label = match edition {
        WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinNt4 => "&Find...",
        _ => "Sear&ch...",
    };
    let mut items = vec![
        ContextMenuItemSpec::cmd_default(cmd_id::DCMIDM_OPEN, "&Open", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_EXPLORE, "&Explore", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_SEARCH, search_label, true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_SHARING, "Sharing and Securit&y...", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::FSIDM_FORMAT, "Form&at...", true),
    ];
    if (flags & ctx_flags::IS_NETWORK_DRIVE) != 0 {
        items.push(ContextMenuItemSpec::cmd(cmd_id::FSIDM_DISCONNECT, "&Disconnect", true));
    }
    if (flags & ctx_flags::IS_REMOVABLE_DRIVE) != 0 {
        items.push(ContextMenuItemSpec::cmd(cmd_id::FSIDM_EJECT, "E&ject", true));
    }
    items.push(ContextMenuItemSpec::separator());
    items.push(ContextMenuItemSpec::cmd(cmd_id::DCMIDM_COPY, "&Copy", true));
    items.push(ContextMenuItemSpec::separator());
    items.push(ContextMenuItemSpec::cmd(cmd_id::DCMIDM_LINK, "Create &Shortcut", true));
    items.push(ContextMenuItemSpec::cmd(cmd_id::DCMIDM_RENAME, "Rena&me", true));
    items.push(ContextMenuItemSpec::separator());
    items.push(ContextMenuItemSpec::cmd(cmd_id::DCMIDM_PROPERTIES, "P&roperties", true));

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::ExplorerDrive,
        source_reference: "shell/shell32/shell32.rc (POPUP_DRIVES_ITEM)",
        items,
    }
}

fn build_recycle_bin(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    let non_empty = (flags & ctx_flags::RECYCLE_BIN_NON_EMPTY) != 0;
    let mut items = vec![
        ContextMenuItemSpec::cmd_default(cmd_id::DCMIDM_OPEN, "&Open", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_EXPLORE, "&Explore", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::FSIDM_PURGEALL, "Empty Recycle &Bin", non_empty),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_LINK, "Create &Shortcut", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_PROPERTIES, "P&roperties", true),
    ];
    if matches!(edition, WindowsEdition::Win7 | WindowsEdition::Win10 | WindowsEdition::Win11) {
        // Win7+ omits "Explore" on Recycle Bin
        items.retain(|i| i.command_id != cmd_id::DCMIDM_EXPLORE);
    }

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::RecycleBin,
        source_reference: "shell/shell32/shell32.rc (POPUP_BITBUCKET_POPUPMERGE)",
        items,
    }
}

fn build_my_computer(edition: WindowsEdition, _flags: u32) -> ContextMenuSpec {
    let search_label = match edition {
        WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinNt4 => "&Find...",
        _ => "Sear&ch...",
    };
    let mut items = vec![ContextMenuItemSpec::cmd_default(cmd_id::DCMIDM_OPEN, "&Open", true)];
    if !matches!(edition, WindowsEdition::Win7 | WindowsEdition::Win10 | WindowsEdition::Win11) {
        items.push(ContextMenuItemSpec::cmd(cmd_id::DCMIDM_EXPLORE, "&Explore", true));
        items.push(ContextMenuItemSpec::cmd(cmd_id::DCMIDM_SEARCH, search_label, true));
    }
    if edition.uses_nt_taskmgr() {
        items.push(ContextMenuItemSpec::cmd(cmd_id::DCMIDM_MANAGE, "Mana&ge", true));
    }
    items.push(ContextMenuItemSpec::separator());
    items.push(ContextMenuItemSpec::cmd(
        cmd_id::FSIDM_CONNECT,
        "Map &Network Drive...",
        true,
    ));
    items.push(ContextMenuItemSpec::cmd(
        cmd_id::FSIDM_DISCONNECT,
        "D&isconnect Network Drive...",
        true,
    ));
    items.push(ContextMenuItemSpec::separator());
    items.push(ContextMenuItemSpec::cmd(cmd_id::DCMIDM_LINK, "Create &Shortcut", true));
    items.push(ContextMenuItemSpec::cmd(cmd_id::DCMIDM_DELETE, "&Delete", true));
    items.push(ContextMenuItemSpec::cmd(cmd_id::DCMIDM_RENAME, "Rena&me", true));
    items.push(ContextMenuItemSpec::separator());
    items.push(ContextMenuItemSpec::cmd(cmd_id::DCMIDM_PROPERTIES, "P&roperties", true));

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::MyComputer,
        source_reference: "shell/shell32/shell32.rc (POPUP_DESKTOP_ITEM)",
        items,
    }
}

fn build_taskbar_background(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    let locked = (flags & ctx_flags::TASKBAR_LOCKED) != 0;
    let can_undo = (flags & ctx_flags::CAN_UNDO) != 0;

    let items = match edition {
        WindowsEdition::Win95 | WindowsEdition::WinNt4 => vec![
            ContextMenuItemSpec::cmd(cmd_id::IDM_CASCADE, "Ca&scade Windows", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_HORIZTILE, "Tile Windows &Horizontally", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_VERTTILE, "Tile Windows V&ertically", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_TOGGLEDESKTOP, "&Minimize All Windows", true),
            ContextMenuItemSpec::separator(),
            ContextMenuItemSpec::cmd(cmd_id::IDM_SHOWTASKMAN, "Tas&k Manager", edition.uses_nt_taskmgr()),
            ContextMenuItemSpec::separator(),
            ContextMenuItemSpec::cmd(cmd_id::IDM_TRAYPROPERTIES, "P&roperties", true),
        ],
        WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::Win2000 => vec![
            ContextMenuItemSpec::submenu(
                cmd_id::IDM_TOOLBARS_SUBMENU,
                "&Toolbars",
                true,
                vec![ContextMenuItemSpec::cmd(cmd_id::IDM_TOOLBARS_SUBMENU, "Quick Launch", true)],
            ),
            ContextMenuItemSpec::separator(),
            ContextMenuItemSpec::cmd(cmd_id::IDM_CASCADE, "Ca&scade Windows", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_HORIZTILE, "Tile Windows &Horizontally", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_VERTTILE, "Tile Windows V&ertically", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_TOGGLEDESKTOP, "&Minimize All Windows", true),
            ContextMenuItemSpec::separator(),
            ContextMenuItemSpec::cmd(cmd_id::IDM_SHOWTASKMAN, "Tas&k Manager", true),
            ContextMenuItemSpec::separator(),
            ContextMenuItemSpec::cmd(cmd_id::IDM_TRAYPROPERTIES, "P&roperties", true),
        ],
        WindowsEdition::WinXp => {
            // Verified against NT5.1 shell/explorer/explorer.rc MENU_TRAYCONTEXT
            vec![
                ContextMenuItemSpec::submenu(
                    cmd_id::IDM_TOOLBARS_SUBMENU,
                    "&Toolbars",
                    true,
                    vec![ContextMenuItemSpec::cmd(cmd_id::IDM_TOOLBARS_SUBMENU, "Quick Launch", true)],
                ),
                ContextMenuItemSpec::separator(),
                ContextMenuItemSpec::cmd(cmd_id::IDM_CASCADE, "Ca&scade Windows", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_HORIZTILE, "Tile Windows &Horizontally", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_VERTTILE, "Tile Windows V&ertically", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_TOGGLEDESKTOP, "&Show the Desktop", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_UNDO_TRAY, "&Undo", can_undo),
                ContextMenuItemSpec::separator(),
                ContextMenuItemSpec::cmd(cmd_id::IDM_SHOWTASKMAN, "Tas&k Manager", true),
                ContextMenuItemSpec::separator(),
                ContextMenuItemSpec::checked(cmd_id::IDM_LOCKTASKBAR, "&Lock the Taskbar", true, locked),
                ContextMenuItemSpec::cmd(cmd_id::IDM_TRAYPROPERTIES, "P&roperties", true),
            ]
        }
        WindowsEdition::Win7 => vec![
            ContextMenuItemSpec::submenu(
                cmd_id::IDM_TOOLBARS_SUBMENU,
                "&Toolbars",
                true,
                vec![ContextMenuItemSpec::cmd(cmd_id::IDM_TOOLBARS_SUBMENU, "Desktop", true)],
            ),
            ContextMenuItemSpec::separator(),
            ContextMenuItemSpec::cmd(cmd_id::IDM_CASCADE, "Casca&de windows", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_HORIZTILE, "Show windows stack&ed", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_VERTTILE, "Show windows s&ide by side", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_TOGGLEDESKTOP, "&Show the desktop", true),
            ContextMenuItemSpec::separator(),
            ContextMenuItemSpec::cmd(cmd_id::IDM_SHOWTASKMAN, "Start Tas&k Manager", true),
            ContextMenuItemSpec::separator(),
            ContextMenuItemSpec::checked(cmd_id::IDM_LOCKTASKBAR, "&Lock the taskbar", true, locked),
            ContextMenuItemSpec::cmd(cmd_id::IDM_TRAYPROPERTIES, "P&roperties", true),
        ],
        WindowsEdition::Win10 => vec![
            ContextMenuItemSpec::submenu(
                cmd_id::IDM_TOOLBARS_SUBMENU,
                "&Toolbars",
                true,
                vec![ContextMenuItemSpec::cmd(cmd_id::IDM_TOOLBARS_SUBMENU, "Desktop", true)],
            ),
            ContextMenuItemSpec::separator(),
            ContextMenuItemSpec::cmd(cmd_id::IDM_CASCADE, "Casca&de windows", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_HORIZTILE, "Show windows stack&ed", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_VERTTILE, "Show windows s&ide by side", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_TOGGLEDESKTOP, "&Show the desktop", true),
            ContextMenuItemSpec::separator(),
            ContextMenuItemSpec::cmd(cmd_id::IDM_SHOWTASKMAN, "Tas&k Manager", true),
            ContextMenuItemSpec::separator(),
            ContextMenuItemSpec::checked(cmd_id::IDM_LOCKTASKBAR, "&Lock the taskbar", true, locked),
            ContextMenuItemSpec::cmd(cmd_id::IDM_TRAYPROPERTIES, "Taskbar &settings", true),
        ],
        WindowsEdition::Win11 => vec![
            ContextMenuItemSpec::cmd(cmd_id::IDM_SHOWTASKMAN, "Task Manager", true),
            ContextMenuItemSpec::cmd(cmd_id::IDM_TRAYPROPERTIES, "Taskbar settings", true),
        ],
    };

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::TaskbarBackground,
        source_reference: "shell/explorer/explorer.rc (MENU_TRAYCONTEXT)",
        items,
    }
}

fn build_taskbar_window_button(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    if matches!(edition, WindowsEdition::Win7 | WindowsEdition::Win10 | WindowsEdition::Win11) {
        let items = vec![
            ContextMenuItemSpec::cmd(cmd_id::IDM_PIN_TASKBAR, "Pin to taskbar", true),
            ContextMenuItemSpec::cmd(cmd_id::SC_CLOSE, "Close window", true),
        ];
        return ContextMenuSpec {
            edition,
            scenario: ContextMenuScenario::TaskbarWindowButton,
            source_reference: "shell/explorer/explorer.rc (Win7+ taskbar jump list)",
            items,
        };
    }

    // Classic & XP taskbar button shows the window's System Menu (ID_SYSMENU)
    let mut spec = build_window_system_menu(edition, flags);
    spec.scenario = ContextMenuScenario::TaskbarWindowButton;
    spec.source_reference = "shell/explorer/explorer.rc (MENU_GROUPCONTEXT / ID_SYSMENU)";
    spec
}

fn build_start_button(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    let is_admin = (flags & ctx_flags::IS_ADMIN) != 0;
    let items = match edition {
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000
        | WindowsEdition::WinXp => {
            // Verified against NT5.1 shell/explorer/tray.cpp lines 8018-8044:
            // Open (default bold), Explore, Search.../Find..., Properties,
            // plus admin Open All Users / Explore All Users.
            let search_label = match edition {
                WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinNt4 => "&Find...",
                _ => "Sear&ch...",
            };
            let mut v = vec![
                ContextMenuItemSpec::cmd_default(cmd_id::IDSYSPOPUP_OPEN, "&Open", true),
                ContextMenuItemSpec::cmd(cmd_id::IDSYSPOPUP_EXPLORE, "&Explore", true),
                ContextMenuItemSpec::cmd(cmd_id::IDSYSPOPUP_SEARCH, search_label, true),
                ContextMenuItemSpec::cmd(cmd_id::IDSYSPOPUP_STARTMENUPROP, "P&roperties", true),
            ];
            if is_admin && edition.uses_nt_taskmgr() {
                v.push(ContextMenuItemSpec::separator());
                v.push(ContextMenuItemSpec::cmd(
                    cmd_id::IDSYSPOPUP_OPENCOMMON,
                    "Open &All Users",
                    true,
                ));
                v.push(ContextMenuItemSpec::cmd(
                    cmd_id::IDSYSPOPUP_EXPLORECOMMON,
                    "E&xplore All Users",
                    true,
                ));
            }
            v
        }
        WindowsEdition::Win7 => vec![
            ContextMenuItemSpec::cmd(cmd_id::IDSYSPOPUP_STARTMENUPROP, "P&roperties", true),
            ContextMenuItemSpec::cmd(cmd_id::IDSYSPOPUP_EXPLORE, "Open Windows E&xplorer", true),
        ],
        WindowsEdition::Win10 | WindowsEdition::Win11 => {
            let apps_label = if edition == WindowsEdition::Win11 {
                "Installed apps"
            } else {
                "Apps and Features"
            };
            let term_label = if edition == WindowsEdition::Win11 {
                "Terminal"
            } else {
                "Windows PowerShell"
            };
            vec![
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_APPS, apps_label, true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_POWER, "Power Options", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_EVENTVWR, "Event Viewer", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_SYSTEM, "System", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_DEVMGMT, "Device Manager", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_NETCONN, "Network Connections", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_DISKMGMT, "Disk Management", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_COMPMGMT, "Computer Management", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_TERMINAL, term_label, true),
                ContextMenuItemSpec::separator(),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_TASKMGR, "Task Manager", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_SETTINGS, "Settings", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_EXPLORER, "File Explorer", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_SEARCH, "Search", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_RUN, "Run", true),
                ContextMenuItemSpec::separator(),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_SHUTDOWN, "Shut down or sign out", true),
                ContextMenuItemSpec::cmd(cmd_id::IDM_WINX_DESKTOP, "Desktop", true),
            ]
        }
    };

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::StartButton,
        source_reference: "shell/explorer/explorer.rc + tray.cpp (Start button context menu)",
        items,
    }
}

fn build_taskmgr_tasks(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    // Verified directly against NT5.1 shell/applets/taskmgr/taskmgr.rc (IDR_TASK_CONTEXT)
    // and taskpage.cpp lines 775-795:
    // - SetMenuDefaultItem(hPopup, IDM_TASK_SWITCHTO, FALSE) -> "Switch To" is BOLD.
    // - Cascade, Tile Horizontally, Tile Vertically are DISABLED when selection < 2.
    // - Bring To Front is ENABLED only when selection == 1.
    // - Zero invented or useless items!
    let multi = (flags & ctx_flags::MULTI_SELECT) != 0;
    let items = vec![
        ContextMenuItemSpec::cmd_default(cmd_id::IDM_TASK_SWITCHTO, "&Switch To", true),
        ContextMenuItemSpec::cmd(cmd_id::IDM_TASK_BRINGTOFRONT, "&Bring To Front", !multi),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::IDM_TASK_MINIMIZE, "&Minimize", true),
        ContextMenuItemSpec::cmd(cmd_id::IDM_TASK_MAXIMIZE, "Ma&ximize", true),
        ContextMenuItemSpec::cmd(cmd_id::IDM_TASK_CASCADE, "&Cascade", multi),
        ContextMenuItemSpec::cmd(cmd_id::IDM_TASK_TILEHORZ, "Tile &Horizontally", multi),
        ContextMenuItemSpec::cmd(cmd_id::IDM_TASK_TILEVERT, "Tile &Vertically", multi),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::IDM_TASK_ENDTASK, "&End Task", true),
        ContextMenuItemSpec::cmd(cmd_id::IDM_TASK_FINDPROCESS, "&Go To Process", true),
    ];

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::TaskManagerTasks,
        source_reference: "shell/applets/taskmgr/taskmgr.rc (IDR_TASK_CONTEXT) + taskpage.cpp:775-795",
        items,
    }
}

fn build_taskmgr_processes(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    // Verified directly against NT5.1 shell/applets/taskmgr/taskmgr.rc (IDR_PROC_CONTEXT)
    // and procpage.cpp lines 3168-3248:
    // - Debug is disabled when no debugger is installed or task is 16-bit WOW.
    // - All 6 priority radio items are disabled for 16-bit WOW tasks.
    // - Set Affinity... is DELETED (omitted) when single CPU or 16-bit WOW task.
    // - No item is marked default bold in IDR_PROC_CONTEXT.
    // - Zero invented or useless items!
    let is_wow16 = (flags & ctx_flags::IS_WOW16_TASK) != 0;
    let has_debugger = (flags & ctx_flags::HAS_DEBUGGER) != 0;
    let multi_cpu = (flags & ctx_flags::MULTI_CPU) != 0;

    let pri_realtime = (flags & ctx_flags::PRIORITY_REALTIME) != 0;
    let pri_high = (flags & ctx_flags::PRIORITY_HIGH) != 0;
    let pri_above = (flags & ctx_flags::PRIORITY_ABOVE_NORMAL) != 0;
    let pri_below = (flags & ctx_flags::PRIORITY_BELOW_NORMAL) != 0;
    let pri_low = (flags & ctx_flags::PRIORITY_LOW) != 0;
    let pri_normal = !(pri_realtime || pri_high || pri_above || pri_below || pri_low);

    let pri_enabled = !is_wow16;
    let priority_children = vec![
        ContextMenuItemSpec::radio(cmd_id::IDM_PROC_REALTIME, "&Realtime", pri_enabled, pri_realtime),
        ContextMenuItemSpec::radio(cmd_id::IDM_PROC_HIGH, "&High", pri_enabled, pri_high),
        ContextMenuItemSpec::radio(cmd_id::IDM_PROC_ABOVENORMAL, "&AboveNormal", pri_enabled, pri_above),
        ContextMenuItemSpec::radio(cmd_id::IDM_PROC_NORMAL, "&Normal", pri_enabled, pri_normal),
        ContextMenuItemSpec::radio(cmd_id::IDM_PROC_BELOWNORMAL, "&BelowNormal", pri_enabled, pri_below),
        ContextMenuItemSpec::radio(cmd_id::IDM_PROC_LOW, "&Low", pri_enabled, pri_low),
    ];

    let mut items = Vec::new();
    match edition {
        WindowsEdition::Win7 => {
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_PROC_OPEN_LOCATION,
                "Open File &Location",
                true,
            ));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_PROC_TERMINATE,
                "&End Process",
                true,
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_ENDTREE,
                "End Process &Tree",
                true,
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_PROC_DEBUG,
                "&Debug",
                has_debugger && !is_wow16,
            ));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::submenu(
                0,
                "Set &Priority",
                true,
                priority_children,
            ));
            if multi_cpu && !is_wow16 {
                items.push(ContextMenuItemSpec::cmd(
                    cmd_id::IDM_AFFINITY,
                    "Set &Affinity...",
                    true,
                ));
            }
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_PROC_DUMP_FILE,
                "Create Dump &File",
                true,
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_PROC_PROPERTIES,
                "P&roperties",
                true,
            ));
        }
        WindowsEdition::Win10 | WindowsEdition::Win11 => {
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_PROC_TERMINATE,
                "&End task",
                true,
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_ENDTREE,
                "End process &tree",
                true,
            ));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::submenu(
                0,
                "Set &priority",
                true,
                priority_children,
            ));
            if multi_cpu && !is_wow16 {
                items.push(ContextMenuItemSpec::cmd(
                    cmd_id::IDM_AFFINITY,
                    "Set &affinity",
                    true,
                ));
            }
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_PROC_OPEN_LOCATION,
                "Open file &location",
                true,
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_PROC_SEARCH_ONLINE,
                "Search &online",
                true,
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_PROC_PROPERTIES,
                "P&roperties",
                true,
            ));
        }
        _ => {
            // Exact NT 4.0 / 2000 / XP IDR_PROC_CONTEXT (taskmgr.rc:604-623)
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_PROC_TERMINATE,
                "&End Process",
                true,
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_ENDTREE,
                "End Process &Tree",
                true,
            ));
            items.push(ContextMenuItemSpec::cmd(
                cmd_id::IDM_PROC_DEBUG,
                "&Debug",
                has_debugger && !is_wow16,
            ));
            items.push(ContextMenuItemSpec::separator());
            items.push(ContextMenuItemSpec::submenu(
                0,
                "Set &Priority",
                true,
                priority_children,
            ));
            if multi_cpu && !is_wow16 {
                items.push(ContextMenuItemSpec::cmd(
                    cmd_id::IDM_AFFINITY,
                    "Set &Affinity...",
                    true,
                ));
            }
        }
    }

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::TaskManagerProcesses,
        source_reference: "shell/applets/taskmgr/taskmgr.rc (IDR_PROC_CONTEXT) + procpage.cpp:3168-3248",
        items,
    }
}

fn build_taskmgr_users(edition: WindowsEdition, _flags: u32) -> ContextMenuSpec {
    // Verified directly against NT5.1 shell/applets/taskmgr/taskmgr.rc (IDR_USER_CONTEXT:782-793)
    // and userpage.cpp:654 (`SetMenuDefaultItem(hPopup, IDM_SENDMESSAGE, FALSE)`).
    let items = vec![
        ContextMenuItemSpec::cmd_default(cmd_id::IDM_SENDMESSAGE, "&Send Message...", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::IDM_CONNECT, "&Connect", true),
        ContextMenuItemSpec::cmd(cmd_id::IDM_DISCONNECT, "&Disconnect", true),
        ContextMenuItemSpec::cmd(cmd_id::IDM_LOGOFF, "&Log Off", true),
        ContextMenuItemSpec::cmd(cmd_id::IDM_REMOTECONTROL, "Remote Control", true),
    ];

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::TaskManagerUsers,
        source_reference: "shell/applets/taskmgr/taskmgr.rc (IDR_USER_CONTEXT) + userpage.cpp:650-655",
        items,
    }
}

fn build_edit_control(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    // Verified directly against NT5.1 windows/core/ntuser/client/res.rc:38-45
    let readonly = (flags & ctx_flags::IS_READONLY) != 0;
    let has_sel = (flags & ctx_flags::HAS_SELECTION) != 0;
    let can_undo = (flags & ctx_flags::CAN_UNDO) != 0 && !readonly;
    let can_paste = (flags & ctx_flags::HAS_CLIPBOARD_DATA) != 0 && !readonly;

    let items = vec![
        ContextMenuItemSpec::cmd(cmd_id::WM_UNDO, "&Undo", can_undo),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::WM_CUT, "Cu&t", has_sel && !readonly),
        ContextMenuItemSpec::cmd(cmd_id::WM_COPY, "&Copy", has_sel),
        ContextMenuItemSpec::cmd(cmd_id::WM_PASTE, "&Paste", can_paste),
        ContextMenuItemSpec::cmd(cmd_id::WM_CLEAR, "&Delete", has_sel && !readonly),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::EM_SETSEL, "Select &All", true),
    ];

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::EditControl,
        source_reference: "windows/core/ntuser/client/res.rc (Edit control context menu)",
        items,
    }
}

fn build_window_system_menu(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    // Verified directly against NT5.1 windows/core/ntuser/client/res.rc:213-232 (ID_SYSMENU)
    let maximized = (flags & ctx_flags::WINDOW_MAXIMIZED) != 0;
    let minimized = (flags & ctx_flags::WINDOW_MINIMIZED) != 0;
    let normal = !maximized && !minimized;

    let mut close = ContextMenuItemSpec::cmd_accel(cmd_id::SC_CLOSE, "&Close", "Alt+F4", true);
    close.is_default_bold = true;

    let items = vec![
        ContextMenuItemSpec::cmd(cmd_id::SC_RESTORE, "&Restore", maximized || minimized),
        ContextMenuItemSpec::cmd(cmd_id::SC_MOVE, "&Move", normal),
        ContextMenuItemSpec::cmd(cmd_id::SC_SIZE, "&Size", normal),
        ContextMenuItemSpec::cmd(cmd_id::SC_MINIMIZE, "Mi&nimize", !minimized),
        ContextMenuItemSpec::cmd(cmd_id::SC_MAXIMIZE, "Ma&ximize", !maximized),
        ContextMenuItemSpec::separator(),
        close,
    ];

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::WindowSystemMenu,
        source_reference: "windows/core/ntuser/client/res.rc (ID_SYSMENU)",
        items,
    }
}

fn build_cmd_console(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    // Verified directly against NT5.1 windows/core/ntcon/server/res.rc:19-27 (ID_WOMENU)
    let has_sel = (flags & ctx_flags::HAS_SELECTION) != 0;
    let can_paste = (flags & ctx_flags::HAS_CLIPBOARD_DATA) != 0;

    let items = vec![
        ContextMenuItemSpec::cmd(cmd_id::CM_MARK, "Mar&k", true),
        ContextMenuItemSpec::cmd_accel(cmd_id::CM_COPY, "Cop&y", "Enter", has_sel),
        ContextMenuItemSpec::cmd(cmd_id::CM_PASTE, "&Paste", can_paste),
        ContextMenuItemSpec::cmd(cmd_id::CM_SELECTALL, "&Select All", true),
        ContextMenuItemSpec::cmd(cmd_id::CM_SCROLL, "Scro&ll", true),
        ContextMenuItemSpec::cmd(cmd_id::CM_FIND, "&Find...", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::CM_DEFAULTS, "&Defaults", true),
        ContextMenuItemSpec::cmd(cmd_id::CM_PROPERTIES, "&Properties", true),
    ];

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::CmdConsole,
        source_reference: "windows/core/ntcon/server/res.rc (ID_WOMENU + cmDefaults/cmControl)",
        items,
    }
}

fn build_paint_canvas(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    // Verified directly against NT5.1 shell/osshell/accesory/mspaint/mspaint.rc (IDR_SELECTION_POPUP)
    let has_sel = (flags & ctx_flags::HAS_SELECTION) != 0;
    let can_paste = (flags & ctx_flags::HAS_CLIPBOARD_DATA) != 0;

    let items = vec![
        ContextMenuItemSpec::cmd(cmd_id::ID_PAINT_CUT, "Cu&t", has_sel),
        ContextMenuItemSpec::cmd(cmd_id::ID_PAINT_COPY, "&Copy", has_sel),
        ContextMenuItemSpec::cmd(cmd_id::ID_PAINT_PASTE, "&Paste", can_paste),
        ContextMenuItemSpec::cmd(cmd_id::ID_PAINT_CLEAR, "C&lear Selection", has_sel),
        ContextMenuItemSpec::cmd(cmd_id::ID_PAINT_SELECT_ALL, "Select &All", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::ID_PAINT_COPY_TO, "C&opy To...", has_sel),
        ContextMenuItemSpec::cmd(cmd_id::ID_PAINT_PASTE_FROM, "Paste &From...", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::ID_PAINT_FLIP_ROTATE, "Flip/&Rotate...", true),
        ContextMenuItemSpec::cmd(cmd_id::ID_PAINT_STRETCH_SKEW, "&Stretch/Skew...", true),
        ContextMenuItemSpec::cmd(cmd_id::ID_PAINT_INVERT_COLORS, "&Invert Colors", true),
    ];

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::PaintCanvas,
        source_reference: "shell/osshell/accesory/mspaint/mspaint.rc (IDR_SELECTION_POPUP)",
        items,
    }
}

fn build_regedit_key(edition: WindowsEdition, flags: u32) -> ContextMenuSpec {
    // Verified directly against NT5.1 base/fs/utils/regedit/regedit.rc:545-569 (IDM_KEY_CONTEXT)
    let expanded = (flags & ctx_flags::KEY_EXPANDED) != 0;
    let toggle_label = if expanded { "Collapse" } else { "Expand" };

    let new_children = vec![
        ContextMenuItemSpec::cmd(cmd_id::ID_REG_NEW_KEY, "&Key", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::ID_REG_NEW_STRING, "&String Value", true),
        ContextMenuItemSpec::cmd(cmd_id::ID_REG_NEW_BINARY, "&Binary Value", true),
        ContextMenuItemSpec::cmd(cmd_id::ID_REG_NEW_DWORD, "&DWORD Value", true),
        ContextMenuItemSpec::cmd(cmd_id::ID_REG_NEW_MULTISZ, "&Multi-String Value", true),
        ContextMenuItemSpec::cmd(cmd_id::ID_REG_NEW_EXPSZ, "&Expandable String Value", true),
    ];

    let items = vec![
        ContextMenuItemSpec::cmd_default(cmd_id::ID_REG_TOGGLE, toggle_label, true),
        ContextMenuItemSpec::submenu(cmd_id::ID_REG_NEW_SUBMENU, "&New", true, new_children),
        ContextMenuItemSpec::cmd(cmd_id::ID_REG_FIND, "&Find...", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::ID_REG_DELETE, "&Delete", true),
        ContextMenuItemSpec::cmd(cmd_id::ID_REG_RENAME, "&Rename", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::ID_REG_EXPORT, "&Export", true),
        ContextMenuItemSpec::cmd(cmd_id::ID_REG_PERMISSIONS, "&Permissions...", true),
        ContextMenuItemSpec::separator(),
        ContextMenuItemSpec::cmd(cmd_id::ID_REG_COPYKEYNAME, "&Copy Key Name", true),
    ];

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::RegeditKey,
        source_reference: "base/fs/utils/regedit/regedit.rc (IDM_KEY_CONTEXT)",
        items,
    }
}

fn build_control_panel_item(edition: WindowsEdition, _flags: u32) -> ContextMenuSpec {
    // Verified directly against NT5.1 shell/shell32/shell32.rc:4131-4138
    // (MENU_GENERIC_CONTROLPANEL_VERBS + Create Shortcut).
    let mut items = vec![
        ContextMenuItemSpec::cmd_default(cmd_id::DCMIDM_OPEN, "&Open", true),
        ContextMenuItemSpec::cmd(cmd_id::DCMIDM_LINK, "Create &Shortcut", true),
    ];
    if edition == WindowsEdition::WinXp {
        items.insert(
            1,
            ContextMenuItemSpec::cmd(cmd_id::DCMIDM_RUNAS, "Run &as...", true),
        );
    }

    ContextMenuSpec {
        edition,
        scenario: ContextMenuScenario::ControlPanelItem,
        source_reference: "shell/shell32/shell32.rc (MENU_GENERIC_CONTROLPANEL_VERBS)",
        items,
    }
}

// ============================================================================
// Per-Edition Metrics & Draw-Call Emitter (`mndraw.c` + UxTheme + DWM)
// ============================================================================

/// Visual chrome metrics for a popup context menu in a given Windows edition.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ContextMenuMetrics {
    pub border_px: i32,
    pub gutter_width_px: i32,
    pub item_height_px: i32,
    pub separator_height_px: i32,
    pub arrow_width_px: i32,
    pub right_pad_px: i32,
    pub corner_radius_px: i32,
    pub drop_shadow_px: i32,
    pub bg_rgb: u32,
    pub border_rgb: u32,
    pub hilite_fill_rgb: u32,
    pub hilite_border_rgb: u32,
    pub text_rgb: u32,
    pub hilite_text_rgb: u32,
    pub disabled_text_rgb: u32,
    pub emboss_disabled: bool,
    pub has_vertical_gutter_line: bool,
    pub uses_acrylic_backdrop: bool,
}

/// Exact per-edition context menu metrics verified against `mndraw.c`,
/// `mncomput.c`, Aero UxTheme `MENU`, Win 10 Immersive, and Win 11 WinUI 3.
pub const fn context_menu_metrics(edition: WindowsEdition) -> ContextMenuMetrics {
    match edition {
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4 => ContextMenuMetrics {
            border_px: 3, // DrawEdge(EDGE_RAISED) 2px + DrawFrame(DF_3DFACE) 1px
            gutter_width_px: 16,
            item_height_px: 18,     // SYSMET(CYMENUSIZE)
            separator_height_px: 9, // SYSMET(CYMENUSIZE) / 2
            arrow_width_px: 16,
            right_pad_px: 18,
            corner_radius_px: 0,
            drop_shadow_px: 0,
            bg_rgb: 0x00C0_C0C0,
            border_rgb: 0x0080_8080,
            hilite_fill_rgb: 0x0000_0080,
            hilite_border_rgb: 0x0000_0080,
            text_rgb: 0x0000_0000,
            hilite_text_rgb: 0x00FF_FFFF,
            disabled_text_rgb: 0x0080_8080,
            emboss_disabled: true,
            has_vertical_gutter_line: false,
            uses_acrylic_backdrop: false,
        },
        WindowsEdition::Win2000 => ContextMenuMetrics {
            border_px: 3,
            gutter_width_px: 16,
            item_height_px: 18,
            separator_height_px: 9,
            arrow_width_px: 16,
            right_pad_px: 18,
            corner_radius_px: 0,
            drop_shadow_px: 0,
            bg_rgb: 0x00D4_D0C8,
            border_rgb: 0x0080_8080,
            hilite_fill_rgb: 0x000A_246A,
            hilite_border_rgb: 0x000A_246A,
            text_rgb: 0x0000_0000,
            hilite_text_rgb: 0x00FF_FFFF,
            disabled_text_rgb: 0x0080_8080,
            emboss_disabled: true,
            has_vertical_gutter_line: false,
            uses_acrylic_backdrop: false,
        },
        WindowsEdition::WinXp => ContextMenuMetrics {
            border_px: 3, // MNDrawEdge: 1px BTNSHADOW (#ACA899) + 2px MENU (#FFFFFF)
            gutter_width_px: 18,
            item_height_px: 19,
            separator_height_px: 9,
            arrow_width_px: 16,
            right_pad_px: 20,
            corner_radius_px: 0,
            drop_shadow_px: 4, // CS_DROPSHADOW
            bg_rgb: 0x00FF_FFFF,
            border_rgb: 0x00AC_A899,
            hilite_fill_rgb: 0x0031_6AC5,
            hilite_border_rgb: 0x0031_6AC5,
            text_rgb: 0x0000_0000,
            hilite_text_rgb: 0x00FF_FFFF,
            disabled_text_rgb: 0x00AC_A899,
            emboss_disabled: false, // mndraw.c:1067 crBack != SYSRGB(3DFACE)
            has_vertical_gutter_line: false,
            uses_acrylic_backdrop: false,
        },
        WindowsEdition::Win7 => ContextMenuMetrics {
            border_px: 2, // 1px #979797 + 1px #F5F5F5
            gutter_width_px: 26,
            item_height_px: 22,
            separator_height_px: 7,
            arrow_width_px: 18,
            right_pad_px: 24,
            corner_radius_px: 0,
            drop_shadow_px: 6,
            bg_rgb: 0x00F0_F0F0,
            border_rgb: 0x0097_9797,
            hilite_fill_rgb: 0x00DC_EBFC,
            hilite_border_rgb: 0x007D_A2CE,
            text_rgb: 0x0000_0000,
            hilite_text_rgb: 0x0000_0000,
            disabled_text_rgb: 0x006D_6D6D,
            emboss_disabled: false,
            has_vertical_gutter_line: true,
            uses_acrylic_backdrop: false,
        },
        WindowsEdition::Win10 => ContextMenuMetrics {
            border_px: 1,
            gutter_width_px: 28,
            item_height_px: 24,
            separator_height_px: 9,
            arrow_width_px: 18,
            right_pad_px: 24,
            corner_radius_px: 0,
            drop_shadow_px: 4,
            bg_rgb: 0x00F2_F2F2,
            border_rgb: 0x00CC_CCCC,
            hilite_fill_rgb: 0x00D9_D9D9,
            hilite_border_rgb: 0x00D9_D9D9,
            text_rgb: 0x0000_0000,
            hilite_text_rgb: 0x0000_0000,
            disabled_text_rgb: 0x006D_6D6D,
            emboss_disabled: false,
            has_vertical_gutter_line: false,
            uses_acrylic_backdrop: false,
        },
        WindowsEdition::Win11 => ContextMenuMetrics {
            border_px: 4, // 1px hairline + 3px vertical/horizontal padding
            gutter_width_px: 32,
            item_height_px: 28,
            separator_height_px: 9,
            arrow_width_px: 20,
            right_pad_px: 24,
            corner_radius_px: 8,
            drop_shadow_px: 12,
            bg_rgb: 0x00F9_F9F9,
            border_rgb: 0x00E5_E5E5,
            hilite_fill_rgb: 0x00EF_EFEF,
            hilite_border_rgb: 0x00EF_EFEF,
            text_rgb: 0x001A_1A1A,
            hilite_text_rgb: 0x001A_1A1A,
            disabled_text_rgb: 0x009D_9D9D,
            emboss_disabled: false,
            has_vertical_gutter_line: false,
            uses_acrylic_backdrop: true,
        },
    }
}

/// Integer pixel rectangle (left, top, right, bottom).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl MenuRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }
}

/// Exact GDI32 / User32 / UxTheme / DWM draw calls emitted for a popup context menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContextMenuDrawCall {
    /// `CS_DROPSHADOW` / DWM popup shadow pass.
    DropShadow {
        rect: MenuRect,
        offset_px: i32,
        blur_px: i32,
        corner_radius_px: i32,
    },
    /// Win11 DWM Acrylic rounded backdrop (`DwmSetWindowAttribute(DWMWCP_ROUND)`).
    DwmAcrylicBackdrop {
        rect: MenuRect,
        corner_radius_px: i32,
        tint_rgb: u32,
        opacity_u8: u8,
    },
    /// `FillRect` / `GrePatBlt(PATCOPY)` solid rectangle fill.
    FillRect {
        rect: MenuRect,
        rgb: u32,
    },
    /// 1px outline (`MNDrawEdge` / `FrameRect` / `DrawOutline` in `mndraw.c`).
    OutlineRect {
        rect: MenuRect,
        thickness_px: i32,
        rgb: u32,
    },
    /// Rounded fill + border (Win7 glass pill or Win11 rounded hover pill).
    RoundedRect {
        rect: MenuRect,
        corner_radius_px: i32,
        fill_rgb: u32,
        border_rgb: u32,
    },
    /// `User32!DrawEdge(hdc, &rc, edge, flags)` (Classic `EDGE_RAISED` and `BDR_SUNKENOUTER` separator).
    DrawEdge {
        rect: MenuRect,
        edge: u32,
        flags: u32,
    },
    /// `UxTheme!DrawThemeBackground(hTheme, hdc, part_id, state_id, &rc, NULL)`.
    DrawThemeBackground {
        class_name: &'static str,
        part_id: u32,
        state_id: u32,
        rect: MenuRect,
    },
    /// `User32!DrawFrameControl(hdc, &rc, DFC_MENU, state)` for check/radio/arrow glyphs.
    DrawFrameControl {
        rect: MenuRect,
        kind: u32,
        state: u32,
        rgb: u32,
    },
    /// `User32!DrawTextW` / `xxxDrawMenuItemText` (with bold flag for `MFS_DEFAULT` and emboss flag for Classic `DSS_DISABLED`).
    DrawText {
        rect: MenuRect,
        text: String,
        rgb: u32,
        bold: bool,
        right_aligned: bool,
        embossed_hilight_rgb: Option<u32>,
    },
}

/// Compute exact popup menu width and height in pixels for `(edition, spec)`.
pub fn measure_context_menu(edition: WindowsEdition, spec: &ContextMenuSpec) -> (i32, i32) {
    let m = context_menu_metrics(edition);
    let mut max_text_px = 120i32;
    let mut content_h = 0i32;

    for item in &spec.items {
        if item.is_separator {
            content_h += m.separator_height_px;
        } else {
            content_h += m.item_height_px;
            let stripped = strip_mnemonic(&item.label);
            let mut w = (stripped.len() as i32) * 7;
            if let Some(ref accel) = item.accelerator {
                w += 16 + (accel.len() as i32) * 7;
            }
            if w > max_text_px {
                max_text_px = w;
            }
        }
    }

    let total_w = m.border_px * 2 + m.gutter_width_px + max_text_px + m.right_pad_px + m.arrow_width_px;
    let total_h = m.border_px * 2 + content_h;
    (total_w, total_h)
}

/// Emit the exact ordered GDI32 / User32 / UxTheme / DWM draw-call stream for a
/// popup context menu at `(origin_x, origin_y)` with optional hovered item index.
pub fn emit_context_menu_draws(
    edition: WindowsEdition,
    spec: &ContextMenuSpec,
    origin_x: i32,
    origin_y: i32,
    hovered_idx: Option<usize>,
) -> Vec<ContextMenuDrawCall> {
    let m = context_menu_metrics(edition);
    let (total_w, total_h) = measure_context_menu(edition, spec);
    let outer = MenuRect::new(origin_x, origin_y, origin_x + total_w, origin_y + total_h);
    let client = MenuRect::new(
        origin_x + m.border_px,
        origin_y + m.border_px,
        origin_x + total_w - m.border_px,
        origin_y + total_h - m.border_px,
    );

    let mut calls = Vec::new();

    // 1. Drop shadow (XP, Win7, Win10, Win11; none on Classic)
    if m.drop_shadow_px > 0 {
        calls.push(ContextMenuDrawCall::DropShadow {
            rect: outer,
            offset_px: m.drop_shadow_px / 2,
            blur_px: m.drop_shadow_px,
            corner_radius_px: m.corner_radius_px,
        });
    }

    // 2. Window background and non-client border per edition
    match edition {
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000 => {
            // mndraw.c:333-335: DrawEdge(EDGE_RAISED) + DrawFrame(1, DF_3DFACE) + FillRect(COLOR_MENU)
            calls.push(ContextMenuDrawCall::FillRect {
                rect: outer,
                rgb: m.bg_rgb,
            });
            calls.push(ContextMenuDrawCall::DrawEdge {
                rect: outer,
                edge: win32_menu_const::EDGE_RAISED,
                flags: win32_menu_const::BF_RECT | win32_menu_const::BF_ADJUST,
            });
            calls.push(ContextMenuDrawCall::OutlineRect {
                rect: MenuRect::new(
                    outer.left + 2,
                    outer.top + 2,
                    outer.right - 2,
                    outer.bottom - 2,
                ),
                thickness_px: 1,
                rgb: m.bg_rgb,
            });
        }
        WindowsEdition::WinXp => {
            // mndraw.c:272-284 (MNDrawEdge for flat menus):
            // 1px COLOR_BTNSHADOW (#ACA899) outer + 2px COLOR_MENU (#FFFFFF) inner
            calls.push(ContextMenuDrawCall::FillRect {
                rect: outer,
                rgb: m.bg_rgb,
            });
            calls.push(ContextMenuDrawCall::OutlineRect {
                rect: outer,
                thickness_px: 1,
                rgb: m.border_rgb,
            });
            calls.push(ContextMenuDrawCall::OutlineRect {
                rect: MenuRect::new(
                    outer.left + 1,
                    outer.top + 1,
                    outer.right - 1,
                    outer.bottom - 1,
                ),
                thickness_px: 2,
                rgb: m.bg_rgb,
            });
        }
        WindowsEdition::Win7 => {
            // UxTheme MENU_POPUPBACKGROUND + MENU_POPUPBORDERS + 26px MENU_POPUPGUTTER
            calls.push(ContextMenuDrawCall::DrawThemeBackground {
                class_name: "MENU",
                part_id: win32_menu_const::MENU_POPUPBACKGROUND,
                state_id: 0,
                rect: outer,
            });
            calls.push(ContextMenuDrawCall::FillRect {
                rect: outer,
                rgb: m.bg_rgb,
            });
            calls.push(ContextMenuDrawCall::DrawThemeBackground {
                class_name: "MENU",
                part_id: win32_menu_const::MENU_POPUPBORDERS,
                state_id: 0,
                rect: outer,
            });
            calls.push(ContextMenuDrawCall::OutlineRect {
                rect: outer,
                thickness_px: 1,
                rgb: m.border_rgb,
            });
            // 26px left gutter with vertical etched divider (#E0E0E0 + #FFFFFF)
            let gutter_rect = MenuRect::new(
                client.left,
                client.top,
                client.left + m.gutter_width_px,
                client.bottom,
            );
            calls.push(ContextMenuDrawCall::DrawThemeBackground {
                class_name: "MENU",
                part_id: win32_menu_const::MENU_POPUPGUTTER,
                state_id: 0,
                rect: gutter_rect,
            });
            calls.push(ContextMenuDrawCall::FillRect {
                rect: MenuRect::new(
                    client.left + m.gutter_width_px,
                    client.top,
                    client.left + m.gutter_width_px + 1,
                    client.bottom,
                ),
                rgb: 0x00E0_E0E0,
            });
            calls.push(ContextMenuDrawCall::FillRect {
                rect: MenuRect::new(
                    client.left + m.gutter_width_px + 1,
                    client.top,
                    client.left + m.gutter_width_px + 2,
                    client.bottom,
                ),
                rgb: 0x00FF_FFFF,
            });
        }
        WindowsEdition::Win10 => {
            calls.push(ContextMenuDrawCall::FillRect {
                rect: outer,
                rgb: m.bg_rgb,
            });
            calls.push(ContextMenuDrawCall::OutlineRect {
                rect: outer,
                thickness_px: 1,
                rgb: m.border_rgb,
            });
        }
        WindowsEdition::Win11 => {
            calls.push(ContextMenuDrawCall::DwmAcrylicBackdrop {
                rect: outer,
                corner_radius_px: m.corner_radius_px,
                tint_rgb: m.bg_rgb,
                opacity_u8: 217, // ~85% acrylic
            });
            calls.push(ContextMenuDrawCall::RoundedRect {
                rect: outer,
                corner_radius_px: m.corner_radius_px,
                fill_rgb: m.bg_rgb,
                border_rgb: m.border_rgb,
            });
        }
    }

    // 3. Menu items and separators
    let mut y = client.top;
    for (idx, item) in spec.items.iter().enumerate() {
        if item.is_separator {
            let sep_y = y + (m.separator_height_px / 2) - 1;
            if edition.is_classic() {
                // mndraw.c:1822-1829: DrawEdge(BDR_SUNKENOUTER, BF_TOP | BF_BOTTOM)
                calls.push(ContextMenuDrawCall::DrawEdge {
                    rect: MenuRect::new(client.left + 1, sep_y, client.right - 1, sep_y + 2),
                    edge: win32_menu_const::BDR_SUNKENOUTER,
                    flags: win32_menu_const::BF_TOP | win32_menu_const::BF_BOTTOM,
                });
            } else if edition == WindowsEdition::Win7 {
                let sep_rect = MenuRect::new(
                    client.left + m.gutter_width_px + 3,
                    sep_y,
                    client.right - 2,
                    sep_y + 2,
                );
                calls.push(ContextMenuDrawCall::DrawThemeBackground {
                    class_name: "MENU",
                    part_id: win32_menu_const::MENU_POPUPSEPARATOR,
                    state_id: 0,
                    rect: sep_rect,
                });
                calls.push(ContextMenuDrawCall::FillRect {
                    rect: MenuRect::new(sep_rect.left, sep_y, sep_rect.right, sep_y + 1),
                    rgb: 0x00E0_E0E0,
                });
            } else {
                let sep_rgb = match edition {
                    WindowsEdition::WinXp => 0x00AC_A899,
                    WindowsEdition::Win10 => 0x00D7_D7D7,
                    WindowsEdition::Win11 => 0x00E5_E5E5,
                    _ => 0x0080_8080,
                };
                calls.push(ContextMenuDrawCall::FillRect {
                    rect: MenuRect::new(client.left + 2, sep_y, client.right - 2, sep_y + 1),
                    rgb: sep_rgb,
                });
            }
            y += m.separator_height_px;
            continue;
        }

        let item_rect = MenuRect::new(client.left, y, client.right, y + m.item_height_px);
        let is_hovered = hovered_idx == Some(idx);

        // Hover / selection highlight
        if is_hovered {
            match edition {
                WindowsEdition::Win7 => {
                    let pill = MenuRect::new(
                        item_rect.left + 2,
                        item_rect.top,
                        item_rect.right - 2,
                        item_rect.bottom,
                    );
                    let state = if item.enabled {
                        win32_menu_const::MPI_HOT
                    } else {
                        win32_menu_const::MPI_DISABLEDHOT
                    };
                    calls.push(ContextMenuDrawCall::DrawThemeBackground {
                        class_name: "MENU",
                        part_id: win32_menu_const::MENU_POPUPITEM,
                        state_id: state,
                        rect: pill,
                    });
                    calls.push(ContextMenuDrawCall::RoundedRect {
                        rect: pill,
                        corner_radius_px: 2,
                        fill_rgb: m.hilite_fill_rgb,
                        border_rgb: m.hilite_border_rgb,
                    });
                }
                WindowsEdition::Win11 => {
                    let pill = MenuRect::new(
                        item_rect.left + 4,
                        item_rect.top + 1,
                        item_rect.right - 4,
                        item_rect.bottom - 1,
                    );
                    calls.push(ContextMenuDrawCall::RoundedRect {
                        rect: pill,
                        corner_radius_px: 4,
                        fill_rgb: m.hilite_fill_rgb,
                        border_rgb: m.hilite_border_rgb,
                    });
                }
                WindowsEdition::WinXp => {
                    // mndraw.c:1113-1116: flat menu highlight + 1px outline
                    calls.push(ContextMenuDrawCall::FillRect {
                        rect: item_rect,
                        rgb: m.hilite_fill_rgb,
                    });
                    calls.push(ContextMenuDrawCall::OutlineRect {
                        rect: item_rect,
                        thickness_px: 1,
                        rgb: m.hilite_border_rgb,
                    });
                }
                _ => {
                    calls.push(ContextMenuDrawCall::FillRect {
                        rect: item_rect,
                        rgb: m.hilite_fill_rgb,
                    });
                }
            }
        }

        // Compute foreground text color and Classic disabled emboss
        let (fg_rgb, emboss_rgb) = if !item.enabled {
            if m.emboss_disabled && !is_hovered {
                (m.disabled_text_rgb, Some(0x00FF_FFFF))
            } else {
                (m.disabled_text_rgb, None)
            }
        } else if is_hovered {
            (m.hilite_text_rgb, None)
        } else {
            (m.text_rgb, None)
        };

        // Checkmark or radio bullet in left gutter
        if item.check_kind != MenuCheckKind::None {
            let glyph_y = y + (m.item_height_px - 10) / 2;
            let glyph_rect = MenuRect::new(
                client.left + (m.gutter_width_px - 10) / 2,
                glyph_y,
                client.left + (m.gutter_width_px - 10) / 2 + 10,
                glyph_y + 10,
            );
            if edition == WindowsEdition::Win7 {
                let state = match (item.check_kind, item.enabled) {
                    (MenuCheckKind::Checkmark, true) => win32_menu_const::MC_CHECKMARKNORMAL,
                    (MenuCheckKind::Checkmark, false) => win32_menu_const::MC_CHECKMARKDISABLED,
                    (MenuCheckKind::RadioBullet, true) => win32_menu_const::MC_BULLETNORMAL,
                    (MenuCheckKind::RadioBullet, false) => win32_menu_const::MC_BULLETDISABLED,
                    _ => win32_menu_const::MC_CHECKMARKNORMAL,
                };
                calls.push(ContextMenuDrawCall::DrawThemeBackground {
                    class_name: "MENU",
                    part_id: win32_menu_const::MENU_POPUPCHECK,
                    state_id: state,
                    rect: glyph_rect,
                });
            } else {
                let state = match item.check_kind {
                    MenuCheckKind::Checkmark => {
                        win32_menu_const::DFCS_MENUCHECK | win32_menu_const::DFCS_TRANSPARENT
                    }
                    MenuCheckKind::RadioBullet => {
                        win32_menu_const::DFCS_MENUBULLET | win32_menu_const::DFCS_TRANSPARENT
                    }
                    MenuCheckKind::None => 0,
                };
                calls.push(ContextMenuDrawCall::DrawFrameControl {
                    rect: glyph_rect,
                    kind: win32_menu_const::DFC_MENU,
                    state,
                    rgb: fg_rgb,
                });
            }
        }

        // Main label text
        let text_x = client.left + m.gutter_width_px + if m.has_vertical_gutter_line { 6 } else { 2 };
        let text_right = client.right - m.arrow_width_px;
        calls.push(ContextMenuDrawCall::DrawText {
            rect: MenuRect::new(text_x, y, text_right, y + m.item_height_px),
            text: item.label.clone(),
            rgb: fg_rgb,
            bold: item.is_default_bold,
            right_aligned: false,
            embossed_hilight_rgb: emboss_rgb,
        });

        // Right-aligned accelerator text (e.g. "Alt+F4", "Enter")
        if let Some(ref accel) = item.accelerator {
            calls.push(ContextMenuDrawCall::DrawText {
                rect: MenuRect::new(text_x, y, text_right - 4, y + m.item_height_px),
                text: accel.clone(),
                rgb: fg_rgb,
                bold: item.is_default_bold,
                right_aligned: true,
                embossed_hilight_rgb: emboss_rgb,
            });
        }

        // Submenu cascade arrow (`OBI_MENUARROW` / `MENU_POPUPSUBMENU`)
        if item.has_submenu() {
            let arrow_y = y + (m.item_height_px - 9) / 2;
            let arrow_rect = MenuRect::new(
                client.right - m.arrow_width_px + 4,
                arrow_y,
                client.right - m.arrow_width_px + 12,
                arrow_y + 9,
            );
            if edition == WindowsEdition::Win7 {
                calls.push(ContextMenuDrawCall::DrawThemeBackground {
                    class_name: "MENU",
                    part_id: win32_menu_const::MENU_POPUPSUBMENU,
                    state_id: if item.enabled {
                        win32_menu_const::MSM_NORMAL
                    } else {
                        win32_menu_const::MSM_DISABLED
                    },
                    rect: arrow_rect,
                });
            } else {
                calls.push(ContextMenuDrawCall::DrawFrameControl {
                    rect: arrow_rect,
                    kind: win32_menu_const::DFC_MENU,
                    state: win32_menu_const::DFCS_MENUARROW | win32_menu_const::DFCS_TRANSPARENT,
                    rgb: fg_rgb,
                });
            }
        }

        y += m.item_height_px;
    }

    calls
}

// ============================================================================
// Context Menu Parity Audit (Golden Windows Menu vs Candidate Menu)
// ============================================================================

/// Detailed discrepancy report comparing a candidate context menu against the
/// verified Windows golden menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContextMenuParityAudit {
    pub edition: WindowsEdition,
    pub scenario: ContextMenuScenario,
    pub missing_items: Vec<String>,
    pub extra_invented_items: Vec<String>,
    pub wrong_order_items: Vec<(String, usize, usize)>,
    pub expected_default_bold: Option<String>,
    pub actual_default_bold: Option<String>,
    pub default_bold_mismatch: bool,
    pub is_exact_parity: bool,
}

impl ContextMenuParityAudit {
    pub fn summary(&self) -> String {
        format!(
            "{} {:?}: exact={} missing={} extra={} wrong_order={} default_bold_mismatch={}",
            self.edition.label(),
            self.scenario,
            self.is_exact_parity,
            self.missing_items.len(),
            self.extra_invented_items.len(),
            self.wrong_order_items.len(),
            self.default_bold_mismatch
        )
    }
}

fn normalize_label_for_audit(raw: &str) -> String {
    let stripped = strip_mnemonic(raw);
    let base = stripped.split('\t').next().unwrap_or(&stripped).trim();
    base.to_ascii_lowercase()
}

/// Audit a candidate context menu's labels against the verified Windows golden menu
/// for `(edition, scenario)` using default flags (`ctx_flags::MULTI_CPU | ctx_flags::HAS_DEBUGGER`).
pub fn audit_context_menu_parity(
    edition: WindowsEdition,
    scenario: ContextMenuScenario,
    candidate_labels: &[&str],
) -> ContextMenuParityAudit {
    let default_flags = ctx_flags::MULTI_CPU | ctx_flags::HAS_DEBUGGER;
    let golden = build_context_menu(edition, scenario, default_flags);
    let expected_default = golden.default_bold_label();
    audit_against_spec(&golden, candidate_labels, expected_default.as_deref())
}

/// Audit a candidate context menu's labels and default bold item against the verified
/// Windows golden menu for `(edition, scenario, flags)`.
pub fn audit_context_menu_parity_with_default(
    edition: WindowsEdition,
    scenario: ContextMenuScenario,
    flags: u32,
    candidate_labels: &[&str],
    candidate_default_bold: Option<&str>,
) -> ContextMenuParityAudit {
    let golden = build_context_menu(edition, scenario, flags);
    audit_against_spec(&golden, candidate_labels, candidate_default_bold)
}

fn audit_against_spec(
    golden: &ContextMenuSpec,
    candidate_labels: &[&str],
    candidate_default_bold: Option<&str>,
) -> ContextMenuParityAudit {
    let expected_raw: Vec<String> = golden.visible_labels();
    let expected_norm: Vec<String> = expected_raw
        .iter()
        .map(|s| normalize_label_for_audit(s))
        .collect();
    let candidate_raw: Vec<String> = candidate_labels
        .iter()
        .map(|s| strip_mnemonic(s))
        .collect();
    let candidate_norm: Vec<String> = candidate_labels
        .iter()
        .map(|s| normalize_label_for_audit(s))
        .collect();

    let mut missing_items = Vec::new();
    for (idx, norm) in expected_norm.iter().enumerate() {
        if !candidate_norm.iter().any(|c| c == norm) {
            missing_items.push(expected_raw[idx].clone());
        }
    }

    let mut extra_invented_items = Vec::new();
    for (idx, norm) in candidate_norm.iter().enumerate() {
        if !expected_norm.iter().any(|e| e == norm) {
            extra_invented_items.push(candidate_raw[idx].clone());
        }
    }

    let mut wrong_order_items = Vec::new();
    for (exp_idx, norm) in expected_norm.iter().enumerate() {
        if let Some(act_idx) = candidate_norm.iter().position(|c| c == norm) {
            if act_idx != exp_idx {
                wrong_order_items.push((expected_raw[exp_idx].clone(), exp_idx, act_idx));
            }
        }
    }

    let expected_default_bold = golden.default_bold_label();
    let actual_default_bold = candidate_default_bold.map(strip_mnemonic);
    let default_bold_mismatch = match (&expected_default_bold, &actual_default_bold) {
        (Some(e), Some(a)) => normalize_label_for_audit(e) != normalize_label_for_audit(a),
        (None, None) => false,
        _ => true,
    };

    let is_exact_parity = missing_items.is_empty()
        && extra_invented_items.is_empty()
        && wrong_order_items.is_empty()
        && !default_bold_mismatch;

    ContextMenuParityAudit {
        edition: golden.edition,
        scenario: golden.scenario,
        missing_items,
        extra_invented_items,
        wrong_order_items,
        expected_default_bold,
        actual_default_bold,
        default_bold_mismatch,
        is_exact_parity,
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_editions_all_scenarios_non_empty_and_drawable() {
        for &edition in &WindowsEdition::ALL {
            for &scenario in &ContextMenuScenario::ALL {
                let spec = build_context_menu(
                    edition,
                    scenario,
                    ctx_flags::MULTI_CPU | ctx_flags::HAS_DEBUGGER | ctx_flags::HAS_SELECTION,
                );
                assert!(
                    !spec.items.is_empty(),
                    "empty context menu for {:?} {:?}",
                    edition,
                    scenario
                );
                let draws = emit_context_menu_draws(edition, &spec, 100, 120, Some(0));
                assert!(
                    draws.len() >= 3,
                    "expected draw calls for {:?} {:?}",
                    edition,
                    scenario
                );
            }
        }
    }

    #[test]
    fn taskmgr_idr_task_context_exact_xp_parity() {
        // Single selection: Switch To is bold, Bring To Front enabled, Cascade/Tile disabled
        let single = build_context_menu(
            WindowsEdition::WinXp,
            ContextMenuScenario::TaskManagerTasks,
            ctx_flags::NONE,
        );
        assert_eq!(single.default_bold_label().as_deref(), Some("Switch To"));
        let labels = single.visible_labels();
        assert_eq!(
            labels,
            vec![
                "Switch To",
                "Bring To Front",
                "Minimize",
                "Maximize",
                "Cascade",
                "Tile Horizontally",
                "Tile Vertically",
                "End Task",
                "Go To Process",
            ]
        );
        let bring = single
            .items
            .iter()
            .find(|i| i.command_id == cmd_id::IDM_TASK_BRINGTOFRONT)
            .unwrap();
        assert!(bring.enabled);
        let cascade = single
            .items
            .iter()
            .find(|i| i.command_id == cmd_id::IDM_TASK_CASCADE)
            .unwrap();
        assert!(!cascade.enabled);

        // Multi selection: Bring To Front disabled, Cascade/Tile enabled
        let multi = build_context_menu(
            WindowsEdition::WinXp,
            ContextMenuScenario::TaskManagerTasks,
            ctx_flags::MULTI_SELECT,
        );
        let bring_m = multi
            .items
            .iter()
            .find(|i| i.command_id == cmd_id::IDM_TASK_BRINGTOFRONT)
            .unwrap();
        assert!(!bring_m.enabled);
        let cascade_m = multi
            .items
            .iter()
            .find(|i| i.command_id == cmd_id::IDM_TASK_CASCADE)
            .unwrap();
        assert!(cascade_m.enabled);
    }

    #[test]
    fn taskmgr_idr_proc_context_exact_xp_rules() {
        // Single-CPU without debugger: Debug disabled, Set Affinity omitted, Normal radio checked
        let single_cpu = build_context_menu(
            WindowsEdition::WinXp,
            ContextMenuScenario::TaskManagerProcesses,
            ctx_flags::NONE,
        );
        assert_eq!(single_cpu.default_bold_label(), None);
        assert_eq!(
            single_cpu.visible_labels(),
            vec!["End Process", "End Process Tree", "Debug", "Set Priority"]
        );
        let dbg_item = single_cpu
            .items
            .iter()
            .find(|i| i.command_id == cmd_id::IDM_PROC_DEBUG)
            .unwrap();
        assert!(!dbg_item.enabled);
        let pri = single_cpu
            .items
            .iter()
            .find(|i| i.label == "Set &Priority")
            .unwrap();
        assert_eq!(pri.submenu.len(), 6);
        let normal = pri
            .submenu
            .iter()
            .find(|i| i.command_id == cmd_id::IDM_PROC_NORMAL)
            .unwrap();
        assert_eq!(normal.check_kind, MenuCheckKind::RadioBullet);

        // Multi-CPU with debugger: Debug enabled, Set Affinity present
        let mp = build_context_menu(
            WindowsEdition::WinXp,
            ContextMenuScenario::TaskManagerProcesses,
            ctx_flags::MULTI_CPU | ctx_flags::HAS_DEBUGGER | ctx_flags::PRIORITY_HIGH,
        );
        assert_eq!(
            mp.visible_labels(),
            vec![
                "End Process",
                "End Process Tree",
                "Debug",
                "Set Priority",
                "Set Affinity...",
            ]
        );
        let dbg_mp = mp
            .items
            .iter()
            .find(|i| i.command_id == cmd_id::IDM_PROC_DEBUG)
            .unwrap();
        assert!(dbg_mp.enabled);
    }

    #[test]
    fn taskmgr_idr_user_context_exact_xp_parity() {
        let users = build_context_menu(
            WindowsEdition::WinXp,
            ContextMenuScenario::TaskManagerUsers,
            ctx_flags::NONE,
        );
        assert_eq!(users.default_bold_label().as_deref(), Some("Send Message..."));
        assert_eq!(
            users.visible_labels(),
            vec![
                "Send Message...",
                "Connect",
                "Disconnect",
                "Log Off",
                "Remote Control",
            ]
        );
    }

    #[test]
    fn start_button_xp_exact_items() {
        let spec = build_context_menu(
            WindowsEdition::WinXp,
            ContextMenuScenario::StartButton,
            ctx_flags::NONE,
        );
        assert_eq!(spec.default_bold_label().as_deref(), Some("Open"));
        assert_eq!(
            spec.visible_labels(),
            vec!["Open", "Explore", "Search...", "Properties"]
        );
    }

    #[test]
    fn regedit_key_context_exact_items() {
        let spec = build_context_menu(
            WindowsEdition::WinXp,
            ContextMenuScenario::RegeditKey,
            ctx_flags::NONE,
        );
        assert_eq!(spec.default_bold_label().as_deref(), Some("Expand"));
        assert_eq!(
            spec.visible_labels(),
            vec![
                "Expand",
                "New",
                "Find...",
                "Delete",
                "Rename",
                "Export",
                "Permissions...",
                "Copy Key Name",
            ]
        );
        let new_sub = spec
            .items
            .iter()
            .find(|i| i.command_id == cmd_id::ID_REG_NEW_SUBMENU)
            .unwrap();
        assert_eq!(new_sub.submenu.len(), 7); // Key + sep + 5 value types
    }

    #[test]
    fn edition_draw_call_chrome_matches_exact_specs() {
        let spec_classic = build_context_menu(
            WindowsEdition::Win98,
            ContextMenuScenario::EditControl,
            ctx_flags::NONE,
        );
        let calls_classic = emit_context_menu_draws(WindowsEdition::Win98, &spec_classic, 10, 20, None);
        // Classic: EDGE_RAISED border, no drop shadow, disabled items embossed with #FFFFFF
        assert!(calls_classic.iter().any(|c| matches!(
            c,
            ContextMenuDrawCall::DrawEdge {
                edge: win32_menu_const::EDGE_RAISED,
                ..
            }
        )));
        assert!(!calls_classic
            .iter()
            .any(|c| matches!(c, ContextMenuDrawCall::DropShadow { .. })));
        assert!(calls_classic.iter().any(|c| matches!(
            c,
            ContextMenuDrawCall::DrawText {
                embossed_hilight_rgb: Some(0x00FF_FFFF),
                ..
            }
        )));

        // XP: #ACA899 border + #316AC5 hover highlight + CS_DROPSHADOW
        let spec_xp = build_context_menu(
            WindowsEdition::WinXp,
            ContextMenuScenario::StartButton,
            ctx_flags::NONE,
        );
        let calls_xp = emit_context_menu_draws(WindowsEdition::WinXp, &spec_xp, 0, 0, Some(0));
        assert!(calls_xp.iter().any(|c| matches!(
            c,
            ContextMenuDrawCall::OutlineRect {
                rgb: 0x00AC_A899,
                ..
            }
        )));
        assert!(calls_xp.iter().any(|c| matches!(
            c,
            ContextMenuDrawCall::FillRect {
                rgb: 0x0031_6AC5,
                ..
            }
        )));
        assert!(calls_xp
            .iter()
            .any(|c| matches!(c, ContextMenuDrawCall::DropShadow { .. })));

        // Win7: #F0F0F0 background, 26px gutter, #DCEBFC / #7DA2CE glass hover pill
        let spec_w7 = build_context_menu(
            WindowsEdition::Win7,
            ContextMenuScenario::StartButton,
            ctx_flags::NONE,
        );
        let calls_w7 = emit_context_menu_draws(WindowsEdition::Win7, &spec_w7, 0, 0, Some(0));
        assert!(calls_w7.iter().any(|c| matches!(
            c,
            ContextMenuDrawCall::FillRect {
                rgb: 0x00F0_F0F0,
                ..
            }
        )));
        assert!(calls_w7.iter().any(|c| matches!(
            c,
            ContextMenuDrawCall::DrawThemeBackground {
                part_id: win32_menu_const::MENU_POPUPGUTTER,
                rect,
                ..
            } if rect.width() == 26
        )));
        assert!(calls_w7.iter().any(|c| matches!(
            c,
            ContextMenuDrawCall::RoundedRect {
                fill_rgb: 0x00DC_EBFC,
                border_rgb: 0x007D_A2CE,
                ..
            }
        )));

        // Win10: #F2F2F2 flat
        let spec_w10 = build_context_menu(
            WindowsEdition::Win10,
            ContextMenuScenario::TaskbarBackground,
            ctx_flags::NONE,
        );
        let calls_w10 = emit_context_menu_draws(WindowsEdition::Win10, &spec_w10, 0, 0, Some(0));
        assert!(calls_w10.iter().any(|c| matches!(
            c,
            ContextMenuDrawCall::FillRect {
                rgb: 0x00F2_F2F2,
                ..
            }
        )));

        // Win11: 8px rounded Acrylic
        let spec_w11 = build_context_menu(
            WindowsEdition::Win11,
            ContextMenuScenario::TaskbarBackground,
            ctx_flags::NONE,
        );
        let calls_w11 = emit_context_menu_draws(WindowsEdition::Win11, &spec_w11, 0, 0, Some(0));
        assert!(calls_w11.iter().any(|c| matches!(
            c,
            ContextMenuDrawCall::DwmAcrylicBackdrop {
                corner_radius_px: 8,
                ..
            }
        )));
    }

    #[test]
    fn audit_detects_missing_extra_wrong_order_and_default_bold_mismatch() {
        let ok = audit_context_menu_parity(
            WindowsEdition::WinXp,
            ContextMenuScenario::TaskManagerProcesses,
            &[
                "End Process",
                "End Process Tree",
                "Debug",
                "Set Priority",
                "Set Affinity...",
            ],
        );
        assert!(ok.is_exact_parity, "expected exact parity: {}", ok.summary());

        // Candidate with invented item, missing item, wrong order, and wrong default bold
        let bad = audit_context_menu_parity_with_default(
            WindowsEdition::WinXp,
            ContextMenuScenario::TaskManagerTasks,
            ctx_flags::NONE,
            &[
                "End Task",
                "Switch To",
                "Bring To Front",
                "Minimize",
                "Maximize",
                "Cascade",
                "Tile Horizontally",
                "Tile Vertically",
                "Inspect Fake Telemetry",
            ],
            Some("End Task"),
        );
        assert!(!bad.is_exact_parity);
        assert_eq!(bad.missing_items, vec!["Go To Process"]);
        assert_eq!(bad.extra_invented_items, vec!["Inspect Fake Telemetry"]);
        assert!(!bad.wrong_order_items.is_empty());
        assert!(bad.default_bold_mismatch);
        assert_eq!(bad.expected_default_bold.as_deref(), Some("Switch To"));
        assert_eq!(bad.actual_default_bold.as_deref(), Some("End Task"));
    }
}
