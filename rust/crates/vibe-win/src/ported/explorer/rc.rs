//! Resource definitions, command IDs, menus, string tables, and column layouts
//! ported 1:1 from Microsoft NT 5.1 `explorer.exe`, `browseui.dll`, and `shell32.dll`.

// PORT-REF: explorer.exe:tray.cpp:c_szTrayClass
pub const CLASS_SHELL_TRAY_WND: &str = "Shell_TrayWnd";
// PORT-REF: explorer.exe:tray.cpp:CTray::_CreateStartButton
pub const CLASS_START_BUTTON: &str = "Button";
// PORT-REF: explorer.exe:tray.cpp:CTray::_CreateWindows
pub const CLASS_REBAR: &str = "ReBarWindow32";
// PORT-REF: explorer.exe:taskband.cpp:c_szTaskSwClass
pub const CLASS_TASK_SW: &str = "MSTaskSwWClass";
// PORT-REF: explorer.exe:traynot.cpp:c_szTrayNotify
pub const CLASS_TRAY_NOTIFY: &str = "TrayNotifyWnd";
// PORT-REF: explorer.exe:trayclok.cpp:WC_TRAYCLOCK
pub const CLASS_TRAY_CLOCK: &str = "TrayClockWClass";
// PORT-REF: browseui.dll:priv.h:c_szCabinetClass
pub const CLASS_CABINET: &str = "CabinetWClass";
// PORT-REF: browseui.dll:priv.h:c_szExploreClass
pub const CLASS_EXPLORE: &str = "ExploreWClass";

// ---------------------------------------------------------------------------
// Shell folder command ID ranges (shlobj.h / rcids.h)
// ---------------------------------------------------------------------------

// PORT-REF: explorer.exe:rcids.h:FCIDM_FIRST
pub const FCIDM_SHVIEWFIRST: u16 = 0x0000;
pub const FCIDM_SHVIEWLAST: u16 = 0x7FFF;
pub const FCIDM_GLOBALFIRST: u16 = 0x8000;
pub const FCIDM_GLOBALLAST: u16 = 0x9FFF;
pub const FCIDM_BROWSERFIRST: u16 = 0xA000;
pub const FCIDM_BROWSERLAST: u16 = 0xBF00;

pub const FCIDM_FIRST: u16 = FCIDM_GLOBALFIRST;
pub const FCIDM_LAST: u16 = FCIDM_BROWSERLAST;

// Global submenu IDs (shlobj.h)
// PORT-REF: shell32.dll:shlobj.h:FCIDM_MENU_FILE
pub const FCIDM_MENU_FILE: u16 = FCIDM_GLOBALFIRST + 0x0000;
pub const FCIDM_MENU_EDIT: u16 = FCIDM_GLOBALFIRST + 0x0040;
pub const FCIDM_MENU_VIEW: u16 = FCIDM_GLOBALFIRST + 0x0080;
pub const FCIDM_MENU_VIEW_SEP_OPTIONS: u16 = FCIDM_GLOBALFIRST + 0x0081;
pub const FCIDM_MENU_TOOLS: u16 = FCIDM_GLOBALFIRST + 0x00C0;
pub const FCIDM_MENU_TOOLS_SEP_GOTO: u16 = FCIDM_GLOBALFIRST + 0x00C1;
pub const FCIDM_MENU_HELP: u16 = FCIDM_GLOBALFIRST + 0x0100;
pub const FCIDM_MENU_FIND: u16 = FCIDM_GLOBALFIRST + 0x0140;
pub const FCIDM_MENU_EXPLORE: u16 = FCIDM_GLOBALFIRST + 0x0150;
pub const FCIDM_MENU_FAVORITES: u16 = FCIDM_GLOBALFIRST + 0x0170;

// Control IDs known to the view (rcids.h)
// PORT-REF: explorer.exe:rcids.h:FCIDM_TOOLBAR
pub const FCIDM_TOOLBAR: u16 = FCIDM_BROWSERFIRST + 0;
pub const FCIDM_STATUS: u16 = FCIDM_BROWSERFIRST + 1;
pub const FCIDM_DRIVELIST: u16 = FCIDM_BROWSERFIRST + 2;
pub const FCIDM_TREE: u16 = FCIDM_BROWSERFIRST + 3;
pub const FCIDM_TABS: u16 = FCIDM_BROWSERFIRST + 4;

// Browser File commands (rcids.h / browseui/resource.h)
// PORT-REF: explorer.exe:rcids.h:FCIDM_BROWSER_FILE
pub const FCIDM_BROWSER_FILE: u16 = FCIDM_BROWSERFIRST + 0x0020;
pub const FCIDM_FILECLOSE: u16 = FCIDM_BROWSER_FILE + 0x0001;
pub const FCIDM_PREVIOUSFOLDER: u16 = FCIDM_BROWSER_FILE + 0x0002;
pub const FCIDM_DELETE: u16 = FCIDM_BROWSER_FILE + 0x0003;
pub const FCIDM_RENAME: u16 = FCIDM_BROWSER_FILE + 0x0004;
pub const FCIDM_PROPERTIES: u16 = FCIDM_BROWSER_FILE + 0x0005;
pub const FCIDM_VIEWOFFLINE: u16 = FCIDM_BROWSER_FILE + 0x0006;
pub const FCIDM_NEXTCTL: u16 = FCIDM_BROWSER_FILE + 0x0010;
pub const FCIDM_DROPDRIVLIST: u16 = FCIDM_BROWSER_FILE + 0x0011;
pub const FCIDM_CONTEXTMENU: u16 = FCIDM_BROWSER_FILE + 0x0012;

// Browser Edit commands (rcids.h)
// PORT-REF: explorer.exe:rcids.h:FCIDM_BROWSER_EDIT
pub const FCIDM_BROWSER_EDIT: u16 = FCIDM_BROWSERFIRST + 0x0040;
pub const FCIDM_MOVE: u16 = FCIDM_BROWSER_EDIT + 0x0001;
pub const FCIDM_COPY: u16 = FCIDM_BROWSER_EDIT + 0x0002;
pub const FCIDM_LINK: u16 = FCIDM_BROWSER_EDIT + 0x0003;
pub const FCIDM_PASTE: u16 = FCIDM_BROWSER_EDIT + 0x0004;

// Browser View commands (rcids.h / browseui/resource.h)
// PORT-REF: explorer.exe:rcids.h:FCIDM_BROWSER_VIEW
pub const FCIDM_BROWSER_VIEW: u16 = FCIDM_BROWSERFIRST + 0x0060;
pub const FCIDM_VIEWMENU: u16 = FCIDM_BROWSER_VIEW + 0x0001;
pub const FCIDM_VIEWTOOLBAR: u16 = FCIDM_BROWSER_VIEW + 0x0002;
pub const FCIDM_VIEWSTATUSBAR: u16 = FCIDM_BROWSER_VIEW + 0x0003;
pub const FCIDM_OPTIONS: u16 = FCIDM_BROWSER_VIEW + 0x0004;
pub const FCIDM_REFRESH: u16 = FCIDM_BROWSER_VIEW + 0x0005;
pub const FCIDM_VIEWITBAR: u16 = FCIDM_BROWSER_VIEW + 0x0007;
pub const FCIDM_VIEWNEW: u16 = FCIDM_BROWSER_VIEW + 0x0012;
pub const FCIDM_VIEWBROWSERBARS: u16 = FCIDM_BROWSER_VIEW + 0x0030;
pub const FCIDM_VBBSEARCHBAND: u16 = FCIDM_VIEWBROWSERBARS + 0x0001;
pub const FCIDM_VBBFAVORITESBAND: u16 = FCIDM_VIEWBROWSERBARS + 0x0002;
pub const FCIDM_VBBHISTORYBAND: u16 = FCIDM_VIEWBROWSERBARS + 0x0003;
pub const FCIDM_VBBEXPLORERBAND: u16 = FCIDM_VIEWBROWSERBARS + 0x0005;
pub const FCIDM_VBBMEDIABAND: u16 = FCIDM_VIEWBROWSERBARS + 0x0007;

// Browser Tools commands (rcids.h)
// PORT-REF: explorer.exe:rcids.h:FCIDM_BROWSER_TOOLS
pub const FCIDM_BROWSER_TOOLS: u16 = FCIDM_BROWSERFIRST + 0x0080;
pub const FCIDM_CONNECT: u16 = FCIDM_BROWSER_TOOLS + 0x0001;
pub const FCIDM_DISCONNECT: u16 = FCIDM_BROWSER_TOOLS + 0x0002;
pub const FCIDM_CONNECT_SEP: u16 = FCIDM_BROWSER_TOOLS + 0x0003;
pub const FCIDM_GOTO: u16 = FCIDM_BROWSER_TOOLS + 0x0004;
pub const FCIDM_FINDFILES: u16 = FCIDM_BROWSER_TOOLS + 0x0005;
pub const FCIDM_FINDCOMPUTER: u16 = FCIDM_BROWSER_TOOLS + 0x0006;

// Browser Help commands (rcids.h / browseui/resource.h)
// PORT-REF: explorer.exe:rcids.h:FCIDM_BROWSER_HELP
pub const FCIDM_BROWSER_HELP: u16 = FCIDM_BROWSERFIRST + 0x0100;
pub const FCIDM_HELPSEARCH: u16 = FCIDM_BROWSER_HELP + 0x0001;
pub const FCIDM_HELPABOUT: u16 = FCIDM_BROWSER_HELP + 0x0002;
pub const FCIDM_HELPISLEGAL: u16 = FCIDM_BROWSER_HELP + 0x0004;

// Browser Explore & Favorites commands (rcids.h / browseui/resource.h)
// PORT-REF: explorer.exe:rcids.h:FCIDM_BROWSER_EXPLORE
pub const FCIDM_BROWSER_EXPLORE: u16 = FCIDM_BROWSERFIRST + 0x0110;
pub const FCIDM_NAVIGATEBACK: u16 = FCIDM_BROWSER_EXPLORE + 0x0001;
pub const FCIDM_NAVIGATEFORWARD: u16 = FCIDM_BROWSER_EXPLORE + 0x0002;
pub const FCIDM_BROWSEROPTIONS: u16 = FCIDM_BROWSER_EXPLORE + 0x0003;
pub const FCIDM_STARTPAGE: u16 = FCIDM_BROWSER_EXPLORE + 0x0005;
pub const FCIDM_FAVS_FIRST: u16 = FCIDM_BROWSER_EXPLORE + 0x0055;
pub const FCIDM_ORGANIZEFAVORITES: u16 = FCIDM_FAVS_FIRST + 0x0000;
pub const FCIDM_ADDTOFAVORITES: u16 = FCIDM_FAVS_FIRST + 0x0001;
pub const FCIDM_FAVS_MORE: u16 = FCIDM_FAVS_FIRST + 0x0002;
pub const FCIDM_UPDATESUBSCRIPTIONS: u16 = FCIDM_FAVS_FIRST + 0x0004;

// Shell Folder View IDM commands (shlobj.w / defview.cpp)
// PORT-REF: shell32.dll:shlobj.w:SFVIDM_FIRST
pub const SFVIDM_FIRST: u16 = FCIDM_SHVIEWLAST - 0x0FFF;
pub const SFVIDM_SELECT_FIRST: u16 = SFVIDM_FIRST + 0x0020;
pub const SFVIDM_SELECT_ALL: u16 = SFVIDM_SELECT_FIRST + 0x0001;
pub const SFVIDM_SELECT_INVERT: u16 = SFVIDM_SELECT_FIRST + 0x0002;
pub const SFVIDM_DESELECT_ALL: u16 = SFVIDM_SELECT_FIRST + 0x0003;

// PORT-REF: shell32.dll:shlobj.w:SFVIDM_VIEW_FIRST
pub const SFVIDM_VIEW_FIRST: u16 = SFVIDM_FIRST + 0x0028;
pub const SFVIDM_VIEW_ICON: u16 = SFVIDM_VIEW_FIRST + 1;
pub const SFVIDM_VIEW_SMALLICON: u16 = SFVIDM_VIEW_FIRST + 2;
pub const SFVIDM_VIEW_LIST: u16 = SFVIDM_VIEW_FIRST + 3;
pub const SFVIDM_VIEW_DETAILS: u16 = SFVIDM_VIEW_FIRST + 4;
pub const SFVIDM_VIEW_THUMBNAIL: u16 = SFVIDM_VIEW_FIRST + 5;
pub const SFVIDM_VIEW_TILE: u16 = SFVIDM_VIEW_FIRST + 6;
pub const SFVIDM_VIEW_THUMBSTRIP: u16 = SFVIDM_VIEW_FIRST + 7;

// FOLDERVIEWMODE enum values (shobjidl.idl)
// PORT-REF: shell32.dll:shobjidl.idl:FOLDERVIEWMODE
pub const FVM_FIRST: u32 = 1;
pub const FVM_ICON: u32 = 1;
pub const FVM_SMALLICON: u32 = 2;
pub const FVM_LIST: u32 = 3;
pub const FVM_DETAILS: u32 = 4;
pub const FVM_THUMBNAIL: u32 = 5;
pub const FVM_TILE: u32 = 6;
pub const FVM_THUMBSTRIP: u32 = 7;
pub const FVM_LAST: u32 = 7;

// ---------------------------------------------------------------------------
// Tray and Start Menu command IDs (rcids.h / startids.h)
// ---------------------------------------------------------------------------

// PORT-REF: explorer.exe:rcids.h:IDM_CLOSE
pub const IDM_CLOSE: u16 = FCIDM_LAST + 0x0011;

// PORT-REF: explorer.exe:rcids.h:IDC_CLOCK
pub const IDC_CLOCK: u16 = 303;
pub const IDC_START: u16 = 304;
pub const IDC_KBSTART: u16 = 305;
pub const IDC_ASYNCSTART: u16 = 306;
pub const IDC_RAISEDESKTOP: u16 = 307;

// PORT-REF: explorer.exe:rcids.h:IDM_RESTORE
pub const IDM_RESTORE: u16 = 310;
pub const IDM_MINIMIZE: u16 = 311;
pub const IDM_MAXIMIZE: u16 = 312;

// PORT-REF: explorer.exe:rcids.h:IDM_TRAYCONTEXTFIRST
pub const IDM_TRAYCONTEXTFIRST: u16 = 400;
pub const IDM_FILERUN: u16 = 401;
pub const IDM_LOGOFF: u16 = 402;
pub const IDM_CASCADE: u16 = 403;
pub const IDM_HORIZTILE: u16 = 404;
pub const IDM_VERTTILE: u16 = 405;
pub const IDM_DESKTOPARRANGEGRID: u16 = 406;
pub const IDM_TOGGLEDESKTOP: u16 = 407;
pub const IDM_SETTIME: u16 = 408;
pub const IDM_SUSPEND: u16 = 409;
pub const IDM_EJECTPC: u16 = 410;
pub const IDM_SETTINGSASSIST: u16 = 411;
pub const IDM_TASKLIST: u16 = 412;
pub const IDM_TRAYPROPERTIES: u16 = 413;
pub const IDM_UPDATEWIZARD: u16 = 414;
pub const IDM_MINIMIZEALL: u16 = 415;
pub const IDM_UNDO: u16 = 416;
pub const IDM_RETURN: u16 = 417;
pub const IDM_PRINTNOTIFY_FOLDER: u16 = 418;
pub const IDM_MINIMIZEALLHOTKEY: u16 = 419;
pub const IDM_SHOWTASKMAN: u16 = 420;
pub const IDM_NOTIFYCUST: u16 = 421;
pub const IDM_UNGROUP: u16 = 422;
pub const IDM_LOCKTASKBAR: u16 = 424;
pub const IDM_SEP2: u16 = 450;

// Start Menu IDs (inc/startids.h)
// PORT-REF: explorer.exe:startids.h:IDM_RECENT
pub const IDM_RECENT: u16 = 501;
pub const IDM_FIND: u16 = 502;
pub const IDM_HELPSEARCH: u16 = 503;
pub const IDM_PROGRAMS: u16 = 504;
pub const IDM_CONTROLS: u16 = 505;
pub const IDM_EXITWIN: u16 = 506;
pub const IDM_FAVORITES: u16 = 507;
pub const IDM_SETTINGS: u16 = 508;
pub const IDM_PRINTERS: u16 = 510;
pub const IDM_STARTMENU: u16 = 511;
pub const IDM_MYCOMPUTER: u16 = 512;
pub const IDM_PROGRAMSINIT: u16 = 513;
pub const IDM_RECENTINIT: u16 = 514;
pub const IDM_MYDOCUMENTS: u16 = 516;
pub const IDM_MENU_FIND: u16 = 520;
pub const TRAY_IDM_FINDFIRST: u16 = 521;
pub const TRAY_IDM_FINDLAST: u16 = 550;
pub const IDM_CSC: u16 = 553;
pub const IDM_FOLDERPROPERTIES: u16 = 555;
pub const IDM_NETCONNECT: u16 = 557;
pub const IDM_MU_DISCONNECT: u16 = 5000;
pub const IDM_MU_SECURITY: u16 = 5001;

// SYSPOPUP menu IDs (rcids.h)
// PORT-REF: explorer.exe:rcids.h:IDSYSPOPUP_STARTMENUPROP
pub const IDSYSPOPUP_CLOSE: u16 = 1;
pub const IDSYSPOPUP_OPENCOMMON: u16 = 0x7FF0;
pub const IDSYSPOPUP_EXPLORECOMMON: u16 = 0x7FF1;
pub const IDSYSPOPUP_STARTMENUPROP: u16 = 0x7FF2;

// Menu resource IDs (rcids.h)
// PORT-REF: explorer.exe:rcids.h:MENU_CABINET
pub const MENU_CABINET: u16 = 200;
pub const MENU_TRAY: u16 = 203;
pub const MENU_START: u16 = 204;
pub const MENU_TRAYCONTEXT: u16 = 205;
pub const MENU_COMBINEDTASKS: u16 = 209;
pub const MENU_GROUPCONTEXT: u16 = 210;
pub const MENU_STARTPANECONTEXT: u16 = 211;

// CSIDL values dispatched by CTray::_Command
// PORT-REF: shell32.dll:shlobj.h:CSIDL_CONTROLS
pub const CSIDL_DESKTOP: u32 = 0x0000;
pub const CSIDL_CONTROLS: u32 = 0x0003;
pub const CSIDL_PRINTERS: u32 = 0x0004;
pub const CSIDL_PERSONAL: u32 = 0x0005;
pub const CSIDL_DRIVES: u32 = 0x0011;
pub const CSIDL_CONNECTIONS: u32 = 0x0031;

// Tray window messages (inc/trayp.h / shlobj.w)
// PORT-REF: explorer.exe:trayp.h:WMTRAY_REGISTERHOTKEY
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_ENDSESSION: u32 = 0x0016;
pub const WM_COPYDATA: u32 = 0x004A;
pub const WM_NCLBUTTONDBLCLK: u32 = 0x00A3;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_USER: u32 = 0x0400;

pub const WMTRAY_REGISTERHOTKEY: u32 = WM_USER + 230;
pub const WMTRAY_UNREGISTERHOTKEY: u32 = WM_USER + 231;
pub const WMTRAY_SETHOTKEYENABLE: u32 = WM_USER + 232;
pub const WMTRAY_SCREGISTERHOTKEY: u32 = WM_USER + 233;
pub const WMTRAY_SCUNREGISTERHOTKEY: u32 = WM_USER + 234;
pub const WMTRAY_QUERY_MENU: u32 = WM_USER + 235;
pub const WMTRAY_QUERY_VIEW: u32 = WM_USER + 236;
pub const WMTRAY_TOGGLEQL: u32 = WM_USER + 237;

// PORT-REF: shell32.dll:shlobj.w:TCDM_APPBAR
pub const TCDM_APPBAR: u32 = 0x0000_0000;
pub const TCDM_NOTIFY: u32 = 0x0000_0001;
pub const TCDM_LOADINPROC: u32 = 0x0000_0002;

// String table IDs (rcids.h / explorer.rc)
// PORT-REF: explorer.exe:rcids.h:IDS_CABINET
pub const IDS_CABINET: u16 = 509;
pub const IDS_STARTMENU: u16 = 510;
pub const IDS_WINDOWS: u16 = 513;
pub const IDS_CLOSE: u16 = 514;
pub const IDS_TASKBAR: u16 = 518;
pub const IDS_DESKTOP: u16 = 524;
pub const IDS_STARTBUTTONTIP: u16 = 533;
pub const IDS_UNDOTEMPLATE: u16 = 534;
pub const IDS_CASCADE: u16 = 535;
pub const IDS_TILE: u16 = 536;
pub const IDS_MINIMIZEALL: u16 = 537;
pub const IDS_HIDEDEMOTEDTIP: u16 = 542;
pub const IDS_SHOWDEMOTEDTIP: u16 = 543;
pub const IDS_START: u16 = 578;
pub const IDS_TRAYNOTIFYTITLE: u16 = 593;
pub const IDS_TASKBANDTITLE: u16 = 594;
pub const IDS_STARTCLASSIC: u16 = 595;
pub const IDS_RUNDLGTITLE: u16 = 722;
pub const IDS_LOGOFFNOUSER: u16 = 730;
pub const IDS_TURNOFFCOMPUTER: u16 = 731;
pub const IDS_HELP_CMD: u16 = 732;
pub const IDS_STARTMENUANDTASKBAR: u16 = 810;
pub const IDS_HIDEDESKTOP: u16 = 850;

// PORT-REF: explorer.exe:explorer.rc:STRINGTABLE
pub fn load_string(id: u16) -> Option<&'static str> {
    match id {
        IDS_CABINET => Some("Windows Explorer"),
        IDS_STARTMENU => Some("Start Menu"),
        IDS_WINDOWS => Some("Windows"),
        IDS_TASKBAR => Some("Taskbar"),
        IDS_DESKTOP => Some("Desktop"),
        IDS_STARTBUTTONTIP => Some("Click here to begin"),
        IDS_UNDOTEMPLATE => Some("&Undo %s"),
        IDS_CASCADE => Some("Cascade"),
        IDS_TILE => Some("Tile"),
        IDS_MINIMIZEALL => Some("Minimize All"),
        IDS_SHOWDEMOTEDTIP => Some("Show hidden icons"),
        IDS_HIDEDEMOTEDTIP => Some("Hide"),
        IDS_START => Some("start"),
        IDS_TRAYNOTIFYTITLE => Some("Notification Area"),
        IDS_TASKBANDTITLE => Some("Running Applications"),
        IDS_STARTCLASSIC => Some("Start"),
        IDS_RUNDLGTITLE => Some("Run"),
        IDS_LOGOFFNOUSER => Some("&Log Off..."),
        IDS_TURNOFFCOMPUTER => Some("T&urn Off Computer..."),
        IDS_HELP_CMD => Some("helpctr.exe>-FromStartHelp"),
        IDS_STARTMENUANDTASKBAR => Some("Taskbar and Start Menu Properties"),
        IDS_HIDEDESKTOP => Some("&Show Open Windows"),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Menu hierarchy representation (explorer.rc / browselc.rc)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MenuItemKind {
    Command {
        id: u16,
        text: String,
        enabled: bool,
        checked: bool,
    },
    Popup {
        id: u16,
        text: String,
        children: Vec<MenuItemDef>,
    },
    Separator {
        id: u16,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuItemDef {
    pub kind: MenuItemKind,
}

impl MenuItemDef {
    pub fn command(id: u16, text: &str) -> Self {
        Self {
            kind: MenuItemKind::Command {
                id,
                text: text.to_string(),
                enabled: true,
                checked: false,
            },
        }
    }

    pub fn command_disabled(id: u16, text: &str) -> Self {
        Self {
            kind: MenuItemKind::Command {
                id,
                text: text.to_string(),
                enabled: false,
                checked: false,
            },
        }
    }

    pub fn popup(id: u16, text: &str, children: Vec<MenuItemDef>) -> Self {
        Self {
            kind: MenuItemKind::Popup {
                id,
                text: text.to_string(),
                children,
            },
        }
    }

    pub fn separator(id: u16) -> Self {
        Self {
            kind: MenuItemKind::Separator { id },
        }
    }

    pub fn id(&self) -> u16 {
        match &self.kind {
            MenuItemKind::Command { id, .. }
            | MenuItemKind::Popup { id, .. }
            | MenuItemKind::Separator { id } => *id,
        }
    }
}

/// Top-level `CabinetWClass` menu bar (`File`, `Edit`, `View`, `Favorites`, `Tools`, `Help`).
// PORT-REF: browseui.dll:browselc.rc:MENU_FULL
pub fn explorer_menubar() -> Vec<MenuItemDef> {
    vec![
        MenuItemDef::popup(
            FCIDM_MENU_FILE,
            "&File",
            vec![
                MenuItemDef::command_disabled(FCIDM_LINK, "Create &Shortcut"),
                MenuItemDef::command(FCIDM_DELETE, "&Delete"),
                MenuItemDef::command(FCIDM_RENAME, "Rena&me"),
                MenuItemDef::command(FCIDM_PROPERTIES, "P&roperties"),
                MenuItemDef::separator(0),
                MenuItemDef::command(FCIDM_VIEWOFFLINE, "&Work Offline"),
                MenuItemDef::command(FCIDM_FILECLOSE, "&Close"),
            ],
        ),
        MenuItemDef::popup(
            FCIDM_MENU_EDIT,
            "&Edit",
            vec![
                MenuItemDef::command(FCIDM_MOVE, "Cu&t\tCtrl+X"),
                MenuItemDef::command(FCIDM_COPY, "&Copy\tCtrl+C"),
                MenuItemDef::command(FCIDM_PASTE, "&Paste\tCtrl+V"),
                MenuItemDef::separator(0),
                MenuItemDef::command(SFVIDM_SELECT_ALL, "Select &All\tCtrl+A"),
                MenuItemDef::command(SFVIDM_SELECT_INVERT, "&Invert Selection"),
            ],
        ),
        MenuItemDef::popup(
            FCIDM_MENU_VIEW,
            "&View",
            vec![
                MenuItemDef::command(FCIDM_VIEWTOOLBAR, "&Toolbars"),
                MenuItemDef::command(FCIDM_VIEWSTATUSBAR, "Status &Bar"),
                MenuItemDef::popup(
                    FCIDM_VIEWBROWSERBARS,
                    "&Explorer Bar",
                    vec![
                        MenuItemDef::command(FCIDM_VBBSEARCHBAND, "&Search\tCtrl+E"),
                        MenuItemDef::command(FCIDM_VBBFAVORITESBAND, "&Favorites\tCtrl+I"),
                        MenuItemDef::command(FCIDM_VBBHISTORYBAND, "&History\tCtrl+H"),
                        MenuItemDef::command(FCIDM_VBBEXPLORERBAND, "F&olders"),
                    ],
                ),
                MenuItemDef::separator(FCIDM_MENU_VIEW_SEP_OPTIONS),
                MenuItemDef::command(SFVIDM_VIEW_THUMBNAIL, "T&humbnails"),
                MenuItemDef::command(SFVIDM_VIEW_TILE, "Tile&s"),
                MenuItemDef::command(SFVIDM_VIEW_ICON, "Lar&ge Icons"),
                MenuItemDef::command(SFVIDM_VIEW_SMALLICON, "S&mall Icons"),
                MenuItemDef::command(SFVIDM_VIEW_LIST, "&List"),
                MenuItemDef::command(SFVIDM_VIEW_DETAILS, "&Details"),
                MenuItemDef::separator(0),
                MenuItemDef::popup(
                    FCIDM_MENU_EXPLORE,
                    "G&o To",
                    vec![
                        MenuItemDef::command(FCIDM_NAVIGATEBACK, "&Back\tAlt+Left Arrow"),
                        MenuItemDef::command(FCIDM_NAVIGATEFORWARD, "&Forward\tAlt+Right Arrow"),
                        MenuItemDef::command(FCIDM_PREVIOUSFOLDER, "&Up One Level"),
                    ],
                ),
                MenuItemDef::command(FCIDM_REFRESH, "&Refresh"),
            ],
        ),
        MenuItemDef::popup(
            FCIDM_MENU_FAVORITES,
            "F&avorites",
            vec![
                MenuItemDef::command(FCIDM_ADDTOFAVORITES, "&Add to Favorites..."),
                MenuItemDef::command(FCIDM_ORGANIZEFAVORITES, "&Organize Favorites..."),
                MenuItemDef::separator(0),
            ],
        ),
        MenuItemDef::popup(
            FCIDM_MENU_TOOLS,
            "&Tools",
            vec![
                MenuItemDef::command(FCIDM_CONNECT, "Map &Network Drive..."),
                MenuItemDef::command(FCIDM_DISCONNECT, "&Disconnect Network Drive..."),
                MenuItemDef::command(FCIDM_UPDATESUBSCRIPTIONS, "&Synchronize..."),
                MenuItemDef::separator(0),
                MenuItemDef::command(FCIDM_BROWSEROPTIONS, "Folder &Options..."),
            ],
        ),
        MenuItemDef::popup(
            FCIDM_MENU_HELP,
            "&Help",
            vec![
                MenuItemDef::command(FCIDM_HELPSEARCH, "&Help and Support Center"),
                MenuItemDef::command(FCIDM_HELPISLEGAL, "Is this copy of Windows &legal?"),
                MenuItemDef::command(FCIDM_HELPABOUT, "&About Windows"),
            ],
        ),
    ]
}

/// Static Start Menu resource template (`MENU_START`).
// PORT-REF: explorer.exe:explorer.rc:MENU_START
pub fn start_menu_template() -> Vec<MenuItemDef> {
    vec![
        MenuItemDef::separator(0),
        MenuItemDef::popup(
            IDM_PROGRAMS,
            "&Programs",
            vec![MenuItemDef::command_disabled(
                IDM_PROGRAMSINIT,
                "(Empty)    ",
            )],
        ),
        MenuItemDef::popup(
            IDM_FAVORITES,
            "F&avorites",
            vec![MenuItemDef::command_disabled(0, "(Empty)    ")],
        ),
        MenuItemDef::popup(
            IDM_RECENT,
            "&Documents",
            vec![MenuItemDef::command_disabled(IDM_RECENTINIT, "(Empty)    ")],
        ),
        MenuItemDef::popup(
            IDM_SETTINGS,
            "&Settings",
            vec![
                MenuItemDef::command(IDM_CONTROLS, "&Control Panel"),
                MenuItemDef::separator(0),
                MenuItemDef::command(IDM_MU_SECURITY, "&Windows Security..."),
                MenuItemDef::command(IDM_NETCONNECT, "&Network Connections"),
                MenuItemDef::command(IDM_PRINTERS, "&Printers and Faxes"),
                MenuItemDef::command(IDM_TRAYPROPERTIES, "&Taskbar and Start Menu"),
            ],
        ),
        MenuItemDef::popup(IDM_MENU_FIND, "Sear&ch", vec![MenuItemDef::separator(0)]),
        MenuItemDef::command(IDM_HELPSEARCH, "&Help and Support"),
        MenuItemDef::command(IDM_FILERUN, "&Run..."),
        MenuItemDef::separator(IDM_SEP2),
        MenuItemDef::command(IDM_CSC, "S&ynchronize"),
        MenuItemDef::command(IDM_LOGOFF, "&Log Off %s..."),
        MenuItemDef::command(IDM_MU_DISCONNECT, "D&isconnect..."),
        MenuItemDef::command(IDM_EJECTPC, "Undock Comput&er"),
        MenuItemDef::command(IDM_EXITWIN, "Sh&ut Down..."),
    ]
}

/// Taskbar context menu resource template (`MENU_TRAYCONTEXT`).
// PORT-REF: explorer.exe:explorer.rc:MENU_TRAYCONTEXT
pub fn tray_context_menu_template() -> Vec<MenuItemDef> {
    vec![
        // CTray::BuildContextMenu relies on positions 0..=2 for clock/notify items.
        MenuItemDef::command(IDM_SETTIME, "&Adjust Date/Time"),
        MenuItemDef::command(IDM_NOTIFYCUST, "&Customize Notifications..."),
        MenuItemDef::separator(0),
        MenuItemDef::command(IDM_CASCADE, "Ca&scade Windows"),
        MenuItemDef::command(IDM_HORIZTILE, "Tile Windows &Horizontally"),
        MenuItemDef::command(IDM_VERTTILE, "Tile Windows V&ertically"),
        MenuItemDef::command(IDM_TOGGLEDESKTOP, "&Show the Desktop"),
        MenuItemDef::command(IDM_UNDO, "&Undo"),
        MenuItemDef::separator(0),
        MenuItemDef::command(IDM_SHOWTASKMAN, "Tas&k Manager"),
        MenuItemDef::separator(0),
        MenuItemDef::command(IDM_LOCKTASKBAR, "&Lock the Taskbar"),
        MenuItemDef::command(IDM_TRAYPROPERTIES, "P&roperties"),
    ]
}

// ---------------------------------------------------------------------------
// Details-view column definitions (shell32/filefldr.cpp & drivfldr.cpp)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ColumnAlign {
    Left,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ColumnDef {
    pub id: u16,
    pub title: &'static str,
    pub default_width_px: u32,
    pub align: ColumnAlign,
}

// Column string IDs from shell32/ids.h
pub const IDS_NAME_COL: u16 = 0x2310;
pub const IDS_SIZE_COL: u16 = 0x2312;
pub const IDS_TYPE_COL: u16 = 0x2313;
pub const IDS_MODIFIED_COL: u16 = 0x2314;
pub const IDS_DRIVES_CAPACITY: u16 = 0x2316;
pub const IDS_DRIVES_FREE: u16 = 0x2317;

/// File-system folder Details columns: `Name | Size | Type | Date Modified`.
// PORT-REF: shell32.dll:filefldr.cpp:c_fs_cols
pub const FILE_FOLDER_COLUMNS: [ColumnDef; 4] = [
    ColumnDef {
        id: IDS_NAME_COL,
        title: "Name",
        default_width_px: 220,
        align: ColumnAlign::Left,
    },
    ColumnDef {
        id: IDS_SIZE_COL,
        title: "Size",
        default_width_px: 85,
        align: ColumnAlign::Right,
    },
    ColumnDef {
        id: IDS_TYPE_COL,
        title: "Type",
        default_width_px: 140,
        align: ColumnAlign::Left,
    },
    ColumnDef {
        id: IDS_MODIFIED_COL,
        title: "Date Modified",
        default_width_px: 135,
        align: ColumnAlign::Left,
    },
];

/// My Computer / This PC Details columns: `Name | Type | Total Size | Free Space`.
// PORT-REF: shell32.dll:drivfldr.cpp:c_drives_cols
pub const MY_COMPUTER_COLUMNS: [ColumnDef; 4] = [
    ColumnDef {
        id: IDS_NAME_COL,
        title: "Name",
        default_width_px: 200,
        align: ColumnAlign::Left,
    },
    ColumnDef {
        id: IDS_TYPE_COL,
        title: "Type",
        default_width_px: 150,
        align: ColumnAlign::Left,
    },
    ColumnDef {
        id: IDS_DRIVES_CAPACITY,
        title: "Total Size",
        default_width_px: 100,
        align: ColumnAlign::Right,
    },
    ColumnDef {
        id: IDS_DRIVES_FREE,
        title: "Free Space",
        default_width_px: 100,
        align: ColumnAlign::Right,
    },
];
