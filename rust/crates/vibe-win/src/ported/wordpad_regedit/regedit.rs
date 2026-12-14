//! 1:1 port of Microsoft Windows NT 5.1 `regedit.exe`
//! (`base/fs/utils/regedit/`).

#![forbid(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};

use super::wordpad::UiRect;

// PORT-REF: regedit.exe:base/fs/utils/regedit/regedit.h:ID_IMPORTREGFILE
pub const ID_IMPORTREGFILE: u16 = 0x0101;
pub const ID_EXPORTREGFILE: u16 = 0x0102;
pub const ID_LOADHIVE: u16 = 0x0103;
pub const ID_UNLOADHIVE: u16 = 0x0104;
pub const ID_CONNECT: u16 = 0x0105;
pub const ID_DISCONNECT: u16 = 0x0106;
pub const ID_PRINT: u16 = 0x0107;
pub const ID_EXIT: u16 = 0x0108;

// PORT-REF: regedit.exe:base/fs/utils/regedit/regedit.h:ID_MODIFY
pub const ID_MODIFY: u16 = 0x0201;
pub const ID_MODIFYBINARY: u16 = 0x0202;
pub const ID_NEWKEY: u16 = 0x0203;
pub const ID_NEWSTRINGVALUE: u16 = 0x0204;
pub const ID_NEWBINARYVALUE: u16 = 0x0205;
pub const ID_NEWDWORDVALUE: u16 = 0x0206;
pub const ID_NEWMULTISTRINGVALUE: u16 = 0x0207;
pub const ID_NEWEXPANDSTRINGVALUE: u16 = 0x0208;
pub const ID_DELETE: u16 = 0x0209;
pub const ID_RENAME: u16 = 0x020A;
pub const ID_COPYKEYNAME: u16 = 0x020B;
pub const ID_FIND: u16 = 0x020C;
pub const ID_FINDNEXT: u16 = 0x020D;

// PORT-REF: regedit.exe:base/fs/utils/regedit/regedit.h:ID_STATUSBAR
pub const ID_STATUSBAR: u16 = 0x0301;
pub const ID_SPLIT: u16 = 0x0302;
pub const ID_DISPLAYBINARY: u16 = 0x0303;
pub const ID_REFRESH: u16 = 0x0304;

// PORT-REF: regedit.exe:base/fs/utils/regedit/regedit.h:ID_ADDTOFAVORITES
pub const ID_ADDTOFAVORITES: u16 = 0x0401;
pub const ID_REMOVEFAVORITE: u16 = 0x0402;

// PORT-REF: regedit.exe:base/fs/utils/regedit/regedit.h:ID_HELPTOPICS
pub const ID_HELPTOPICS: u16 = 0x0501;
pub const ID_ABOUT: u16 = 0x0502;

pub const VK_F2: u16 = 0x71;
pub const VK_F3: u16 = 0x72;
pub const VK_F5: u16 = 0x74;
pub const VK_DELETE: u16 = 0x2E;

pub const COMPUTER_ROOT: &str = "Computer";
pub const DEFAULT_VALUE_DISPLAY: &str = "(Default)";

/// Exact 5 root hives shown under `Computer` in `SysTreeView32`.
// PORT-REF: regedit.exe:base/fs/utils/regedit/regkey.c:RegKey_CreateRootKey
pub const ROOT_HIVES: &[&str] = &[
    "HKEY_CLASSES_ROOT",
    "HKEY_CURRENT_USER",
    "HKEY_LOCAL_MACHINE",
    "HKEY_USERS",
    "HKEY_CURRENT_CONFIG",
];

/// Exact 3 columns of the right-pane `SysListView32` `SysHeader32`.
// PORT-REF: regedit.exe:base/fs/utils/regedit/regmain.c:RegEdit_OnCreate
pub const REGEDIT_LIST_COLUMNS: &[(&str, i32)] = &[
    ("Name", 180),
    ("Type", 120),
    ("Data", 260),
];

/// RegEdit deliberately has NO toolbar strip (authentic NT 5.1 through Windows 11).
pub const REGEDIT_HAS_TOOLBAR: bool = false;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegEditMenuItem {
    Command {
        id: u16,
        label: &'static str,
        accelerator: &'static str,
    },
    Submenu {
        label: &'static str,
        items: &'static [RegEditMenuItem],
    },
    Separator,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RegEditMenuPopup {
    pub title: &'static str,
    pub items: &'static [RegEditMenuItem],
}

const EDIT_NEW_SUBMENU: &[RegEditMenuItem] = &[
    RegEditMenuItem::Command { id: ID_NEWKEY, label: "&Key", accelerator: "" },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Command { id: ID_NEWSTRINGVALUE, label: "&String Value", accelerator: "" },
    RegEditMenuItem::Command { id: ID_NEWBINARYVALUE, label: "&Binary Value", accelerator: "" },
    RegEditMenuItem::Command { id: ID_NEWDWORDVALUE, label: "&DWORD Value", accelerator: "" },
    RegEditMenuItem::Command { id: ID_NEWMULTISTRINGVALUE, label: "&Multi-String Value", accelerator: "" },
    RegEditMenuItem::Command { id: ID_NEWEXPANDSTRINGVALUE, label: "&Expandable String Value", accelerator: "" },
];

const REGEDIT_FILE_ITEMS: &[RegEditMenuItem] = &[
    RegEditMenuItem::Command { id: ID_IMPORTREGFILE, label: "&Import...", accelerator: "" },
    RegEditMenuItem::Command { id: ID_EXPORTREGFILE, label: "&Export...", accelerator: "" },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Command { id: ID_LOADHIVE, label: "&Load Hive...", accelerator: "" },
    RegEditMenuItem::Command { id: ID_UNLOADHIVE, label: "&Unload Hive...", accelerator: "" },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Command { id: ID_CONNECT, label: "&Connect Network Registry...", accelerator: "" },
    RegEditMenuItem::Command { id: ID_DISCONNECT, label: "&Disconnect Network Registry...", accelerator: "" },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Command { id: ID_PRINT, label: "&Print...", accelerator: "Ctrl+P" },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Command { id: ID_EXIT, label: "E&xit", accelerator: "" },
];

const REGEDIT_EDIT_ITEMS: &[RegEditMenuItem] = &[
    RegEditMenuItem::Command { id: ID_MODIFY, label: "&Modify", accelerator: "" },
    RegEditMenuItem::Command { id: ID_MODIFYBINARY, label: "Modify &Binary Data", accelerator: "" },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Submenu { label: "&New", items: EDIT_NEW_SUBMENU },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Command { id: ID_DELETE, label: "&Delete", accelerator: "Del" },
    RegEditMenuItem::Command { id: ID_RENAME, label: "&Rename", accelerator: "F2" },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Command { id: ID_COPYKEYNAME, label: "&Copy Key Name", accelerator: "" },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Command { id: ID_FIND, label: "&Find...", accelerator: "Ctrl+F" },
    RegEditMenuItem::Command { id: ID_FINDNEXT, label: "Find Ne&xt", accelerator: "F3" },
];

const REGEDIT_VIEW_ITEMS: &[RegEditMenuItem] = &[
    RegEditMenuItem::Command { id: ID_STATUSBAR, label: "Status &Bar", accelerator: "" },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Command { id: ID_SPLIT, label: "S&plit", accelerator: "" },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Command { id: ID_DISPLAYBINARY, label: "&Display Binary Data", accelerator: "" },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Command { id: ID_REFRESH, label: "&Refresh", accelerator: "F5" },
];

const REGEDIT_FAVORITES_ITEMS: &[RegEditMenuItem] = &[
    RegEditMenuItem::Command { id: ID_ADDTOFAVORITES, label: "&Add to Favorites...", accelerator: "" },
    RegEditMenuItem::Command { id: ID_REMOVEFAVORITE, label: "&Remove Favorite...", accelerator: "" },
];

const REGEDIT_HELP_ITEMS: &[RegEditMenuItem] = &[
    RegEditMenuItem::Command { id: ID_HELPTOPICS, label: "&Help Topics", accelerator: "" },
    RegEditMenuItem::Separator,
    RegEditMenuItem::Command { id: ID_ABOUT, label: "&About Registry Editor", accelerator: "" },
];

/// Exact 5-menu bar of `regedit.exe` (`File | Edit | View | Favorites | Help`).
// PORT-REF: regedit.exe:base/fs/utils/regedit/regedit.rc:IDM_REGEDIT
pub const REGEDIT_MENUBAR: &[RegEditMenuPopup] = &[
    RegEditMenuPopup { title: "&File", items: REGEDIT_FILE_ITEMS },
    RegEditMenuPopup { title: "&Edit", items: REGEDIT_EDIT_ITEMS },
    RegEditMenuPopup { title: "&View", items: REGEDIT_VIEW_ITEMS },
    RegEditMenuPopup { title: "F&avorites", items: REGEDIT_FAVORITES_ITEMS },
    RegEditMenuPopup { title: "&Help", items: REGEDIT_HELP_ITEMS },
];

/// Translate keyboard accelerator to RegEdit command ID.
// PORT-REF: regedit.exe:base/fs/utils/regedit/regedit.rc:IDACCEL_REGEDIT
pub fn translate_regedit_accelerator(vk: u16, ctrl: bool, shift: bool, alt: bool) -> Option<u16> {
    if alt || shift {
        return None;
    }
    if ctrl {
        return match vk {
            0x46 => Some(ID_FIND),
            0x50 => Some(ID_PRINT),
            _ => None,
        };
    }
    match vk {
        VK_F2 => Some(ID_RENAME),
        VK_F3 => Some(ID_FINDNEXT),
        VK_F5 => Some(ID_REFRESH),
        VK_DELETE => Some(ID_DELETE),
        _ => None,
    }
}

/// Registry value type matching Win32 `REG_*` constants.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegValueKind {
    Sz,
    Binary,
    Dword,
    MultiSz,
    ExpandSz,
}

impl RegValueKind {
    pub const fn type_name(self) -> &'static str {
        match self {
            Self::Sz => "REG_SZ",
            Self::Binary => "REG_BINARY",
            Self::Dword => "REG_DWORD",
            Self::MultiSz => "REG_MULTI_SZ",
            Self::ExpandSz => "REG_EXPAND_SZ",
        }
    }
}

/// Typed registry value payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegValueData {
    Sz(String),
    Binary(Vec<u8>),
    Dword(u32),
    MultiSz(Vec<String>),
    ExpandSz(String),
}

impl RegValueData {
    pub fn kind(&self) -> RegValueKind {
        match self {
            Self::Sz(_) => RegValueKind::Sz,
            Self::Binary(_) => RegValueKind::Binary,
            Self::Dword(_) => RegValueKind::Dword,
            Self::MultiSz(_) => RegValueKind::MultiSz,
            Self::ExpandSz(_) => RegValueKind::ExpandSz,
        }
    }

    /// Format value data for the right-pane `Data` column identically to `regvalue.c`.
    // PORT-REF: regedit.exe:base/fs/utils/regedit/regvalue.c:ValueList_SetItemDataText
    pub fn format_display(&self) -> String {
        match self {
            Self::Sz(s) | Self::ExpandSz(s) => s.clone(),
            Self::Dword(v) => format!("0x{v:08x} ({v})"),
            Self::Binary(bytes) => {
                if bytes.is_empty() {
                    "(zero-length binary value)".to_string()
                } else {
                    bytes
                        .iter()
                        .map(|b| format!("{b:02x}"))
                        .collect::<Vec<_>>()
                        .join(" ")
                }
            }
            Self::MultiSz(lines) => lines.join(" "),
        }
    }
}

/// A single registry key node storing its optional `(Default)` value, named values, and subkeys.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RegistryKeyNode {
    pub default_value: Option<String>,
    pub values: BTreeMap<String, RegValueData>,
    pub subkeys: BTreeMap<String, RegistryKeyNode>,
}

impl RegistryKeyNode {
    pub fn ensure_subkey(&mut self, name: &str) -> &mut RegistryKeyNode {
        self.subkeys.entry(name.to_string()).or_default()
    }

    pub fn set_default(&mut self, val: impl Into<String>) {
        self.default_value = Some(val.into());
    }

    pub fn set_value(&mut self, name: impl Into<String>, data: RegValueData) {
        self.values.insert(name.into(), data);
    }

    pub fn has_subkey_ci(&self, name: &str) -> bool {
        let lower = name.to_lowercase();
        self.subkeys.keys().any(|k| k.to_lowercase() == lower)
    }

    pub fn has_value_ci(&self, name: &str) -> bool {
        let lower = name.to_lowercase();
        self.values.keys().any(|k| k.to_lowercase() == lower)
    }
}

/// Flattened visible row in the left `SysTreeView32`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeVisibleRow {
    pub path: String,
    pub label: String,
    pub depth: usize,
    pub has_children: bool,
    pub expanded: bool,
    pub selected: bool,
}

/// Flattened row in the right 3-column `SysListView32` (`Name | Type | Data`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListValueRow {
    /// Raw key name (`""` for `(Default)`).
    pub raw_name: String,
    pub name_col: String,
    pub type_col: &'static str,
    pub data_col: String,
    pub selected: bool,
}

/// Active focus pane in RegEdit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegEditFocusPane {
    Tree,
    List,
}

/// Base radio button in `Edit DWORD (32-bit) Value` (`IDD_EDITDWORDVALUE`).
// PORT-REF: regedit.exe:base/fs/utils/regedit/regdwded.c:EditDwordValue_OnCommand
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DwordBase {
    Hexadecimal,
    Decimal,
}

/// Interactive modal value editor state (`regstred.c`, `regdwded.c`, `regbined.c`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ValueEditorModal {
    EditString {
        key_path: String,
        value_name: String,
        is_expand_sz: bool,
        text: String,
    },
    EditDword {
        key_path: String,
        value_name: String,
        base: DwordBase,
        text: String,
    },
    EditBinary {
        key_path: String,
        value_name: String,
        hex_text: String,
    },
    EditMultiString {
        key_path: String,
        value_name: String,
        lines_text: String,
    },
}

impl ValueEditorModal {
    pub fn dialog_title(&self) -> &'static str {
        match self {
            Self::EditString { .. } => "Edit String",
            Self::EditDword { .. } => "Edit DWORD (32-bit) Value",
            Self::EditBinary { .. } => "Edit Binary Value",
            Self::EditMultiString { .. } => "Edit Multi-String",
        }
    }

    pub fn display_value_name(&self) -> &str {
        let raw = match self {
            Self::EditString { value_name, .. }
            | Self::EditDword { value_name, .. }
            | Self::EditBinary { value_name, .. }
            | Self::EditMultiString { value_name, .. } => value_name.as_str(),
        };
        if raw.is_empty() {
            DEFAULT_VALUE_DISPLAY
        } else {
            raw
        }
    }

    /// Switch the DWORD editor base radio button and convert the displayed numeric text.
    // PORT-REF: regedit.exe:base/fs/utils/regedit/regdwded.c:EditDwordValue_OnCommand
    pub fn set_dword_base(&mut self, new_base: DwordBase) -> bool {
        let Self::EditDword { base, text, .. } = self else {
            return false;
        };
        if *base == new_base {
            return true;
        }
        let parsed = parse_dword_text(text, *base).unwrap_or(0);
        *base = new_base;
        *text = match new_base {
            DwordBase::Hexadecimal => format!("{parsed:x}"),
            DwordBase::Decimal => format!("{parsed}"),
        };
        true
    }
}

/// Active inline rename target (`F2`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InlineRenameTarget {
    Key { path: String, draft: String },
    Value { key_path: String, old_name: String, draft: String },
}

/// Search configuration matching RegEdit's `Find` dialog (`IDD_REGFIND`).
// PORT-REF: regedit.exe:base/fs/utils/regedit/regfind.c:RegFind_OnCommand
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegFindQuery {
    pub text: String,
    pub look_at_keys: bool,
    pub look_at_values: bool,
    pub look_at_data: bool,
    pub match_whole_string_only: bool,
}

impl Default for RegFindQuery {
    fn default() -> Self {
        Self {
            text: String::new(),
            look_at_keys: true,
            look_at_values: true,
            look_at_data: true,
            match_whole_string_only: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegFindMatch {
    pub key_path: String,
    pub value_name: Option<String>,
}

/// Saved entry under the `Favorites` menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegFavorite {
    pub name: String,
    pub key_path: String,
}

/// Computed client layout for RegEdit (menu bar, 2-pane split, optional status bar; NO toolbar).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RegEditLayout {
    pub menu_bar: UiRect,
    pub tree_pane: UiRect,
    pub splitter: UiRect,
    pub list_header: UiRect,
    pub list_pane: UiRect,
    pub status_bar: Option<UiRect>,
}

/// Complete state machine for NT 5.1 `regedit.exe`.
// PORT-REF: regedit.exe:base/fs/utils/regedit/regmain.c:REGEDITDATA
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegEditState {
    pub hives: BTreeMap<String, RegistryKeyNode>,
    pub expanded_paths: BTreeSet<String>,
    pub selected_key_path: String,
    pub selected_value_name: Option<String>,
    pub focus_pane: RegEditFocusPane,
    pub show_status_bar: bool,
    pub split_x: i32,
    pub active_modal: Option<ValueEditorModal>,
    pub inline_rename: Option<InlineRenameTarget>,
    pub favorites: Vec<RegFavorite>,
    pub find_query: RegFindQuery,
    pub last_copied_key_name: Option<String>,
    last_find_index: Option<usize>,
}

impl Default for RegEditState {
    fn default() -> Self {
        Self::new()
    }
}

impl RegEditState {
    /// Construct a RegEdit state pre-populated with realistic Windows NT 5.1 hives and keys.
    pub fn new() -> Self {
        let mut hives = BTreeMap::new();
        for &hive in ROOT_HIVES {
            hives.insert(hive.to_string(), RegistryKeyNode::default());
        }

        // HKEY_CLASSES_ROOT
        if let Some(hkcr) = hives.get_mut("HKEY_CLASSES_ROOT") {
            let txt = hkcr.ensure_subkey(".txt");
            txt.set_default("txtfile");
            txt.set_value("Content Type", RegValueData::Sz("text/plain".to_string()));
            txt.set_value("PerceivedType", RegValueData::Sz("text".to_string()));

            let rtf = hkcr.ensure_subkey(".rtf");
            rtf.set_default("rtffile");
            rtf.set_value("Content Type", RegValueData::Sz("application/msword".to_string()));
        }

        // HKEY_CURRENT_USER
        if let Some(hkcu) = hives.get_mut("HKEY_CURRENT_USER") {
            let desktop = hkcu.ensure_subkey("Control Panel").ensure_subkey("Desktop");
            desktop.set_value("Wallpaper", RegValueData::Sz("C:\\WINDOWS\\Web\\Wallpaper\\Bliss.bmp".to_string()));
            desktop.set_value("ScreenSaveActive", RegValueData::Sz("1".to_string()));

            let env = hkcu.ensure_subkey("Environment");
            env.set_value("TEMP", RegValueData::ExpandSz("%USERPROFILE%\\Local Settings\\Temp".to_string()));
            env.set_value("TMP", RegValueData::ExpandSz("%USERPROFILE%\\Local Settings\\Temp".to_string()));

            let adv = hkcu
                .ensure_subkey("Software")
                .ensure_subkey("Microsoft")
                .ensure_subkey("Windows")
                .ensure_subkey("CurrentVersion")
                .ensure_subkey("Explorer")
                .ensure_subkey("Advanced");
            adv.set_value("Hidden", RegValueData::Dword(2));
            adv.set_value("HideFileExt", RegValueData::Dword(1));
            adv.set_value("ShowSuperHidden", RegValueData::Dword(0));

            let np = hkcu
                .ensure_subkey("Software")
                .ensure_subkey("Microsoft")
                .ensure_subkey("Notepad");
            np.set_value("lfFaceName", RegValueData::Sz("Lucida Console".to_string()));
            np.set_value("iPointSize", RegValueData::Dword(100));
            np.set_value("fWrap", RegValueData::Dword(0));
        }

        // HKEY_LOCAL_MACHINE
        if let Some(hklm) = hives.get_mut("HKEY_LOCAL_MACHINE") {
            let cpu0 = hklm
                .ensure_subkey("HARDWARE")
                .ensure_subkey("DESCRIPTION")
                .ensure_subkey("System")
                .ensure_subkey("CentralProcessor")
                .ensure_subkey("0");
            cpu0.set_value("ProcessorNameString", RegValueData::Sz("vibeOS x86 CPU".to_string()));
            cpu0.set_value("~MHz", RegValueData::Dword(2400));

            let cv = hklm
                .ensure_subkey("SOFTWARE")
                .ensure_subkey("Microsoft")
                .ensure_subkey("Windows NT")
                .ensure_subkey("CurrentVersion");
            cv.set_value("ProductName", RegValueData::Sz("Microsoft Windows XP".to_string()));
            cv.set_value("CurrentVersion", RegValueData::Sz("5.1".to_string()));
            cv.set_value("CurrentBuildNumber", RegValueData::Sz("2600".to_string()));
            cv.set_value("CSDVersion", RegValueData::Sz("Service Pack 3".to_string()));
            cv.set_value("SystemRoot", RegValueData::Sz("C:\\WINDOWS".to_string()));
            cv.set_value("RegisteredOwner", RegValueData::Sz("Administrator".to_string()));
            cv.set_value("InstallDate", RegValueData::Dword(0x4800_0001));
            cv.set_value("DigitalProductId", RegValueData::Binary(vec![0xA4, 0x00, 0x00, 0x00, 0x03, 0x00]));

            let run = hklm
                .ensure_subkey("SOFTWARE")
                .ensure_subkey("Microsoft")
                .ensure_subkey("Windows")
                .ensure_subkey("CurrentVersion")
                .ensure_subkey("Run");
            run.set_value("vibeShell", RegValueData::Sz("C:\\WINDOWS\\explorer.exe".to_string()));

            let comp_name = hklm
                .ensure_subkey("SYSTEM")
                .ensure_subkey("CurrentControlSet")
                .ensure_subkey("Control")
                .ensure_subkey("ComputerName")
                .ensure_subkey("ComputerName");
            comp_name.set_value("ComputerName", RegValueData::Sz("VIBEOS-XP".to_string()));

            let services = hklm
                .ensure_subkey("SYSTEM")
                .ensure_subkey("CurrentControlSet")
                .ensure_subkey("Services");
            let tcpip = services.ensure_subkey("Tcpip");
            tcpip.set_value("Start", RegValueData::Dword(1));
            tcpip.set_value(
                "DependOnService",
                RegValueData::MultiSz(vec!["IPSec".to_string(), "Afd".to_string()]),
            );
        }

        // HKEY_USERS
        if let Some(hku) = hives.get_mut("HKEY_USERS") {
            let def_desk = hku
                .ensure_subkey(".DEFAULT")
                .ensure_subkey("Control Panel")
                .ensure_subkey("Desktop");
            def_desk.set_value("Wallpaper", RegValueData::Sz(String::new()));
        }

        // HKEY_CURRENT_CONFIG
        if let Some(hkcc) = hives.get_mut("HKEY_CURRENT_CONFIG") {
            let video = hkcc
                .ensure_subkey("System")
                .ensure_subkey("CurrentControlSet")
                .ensure_subkey("Control")
                .ensure_subkey("VIDEO");
            video.set_value("DefaultSettings.XResolution", RegValueData::Dword(1024));
            video.set_value("DefaultSettings.YResolution", RegValueData::Dword(768));
        }

        let mut expanded_paths = BTreeSet::new();
        expanded_paths.insert(COMPUTER_ROOT.to_string());

        Self {
            hives,
            expanded_paths,
            selected_key_path: COMPUTER_ROOT.to_string(),
            selected_value_name: None,
            focus_pane: RegEditFocusPane::Tree,
            show_status_bar: true,
            split_x: 240,
            active_modal: None,
            inline_rename: None,
            favorites: Vec::new(),
            find_query: RegFindQuery::default(),
            last_copied_key_name: None,
            last_find_index: None,
        }
    }

    /// Compute the 2-pane split layout (menu bar, left tree, splitter, right 3-column list, status bar).
    pub fn compute_layout(&self, width: i32, height: i32) -> RegEditLayout {
        let menu_h = 20;
        let status_h = if self.show_status_bar { 20 } else { 0 };
        let body_y = menu_h;
        let body_h = (height - menu_h - status_h).max(0);
        let splitter_w = 4;
        let left_w = self.split_x.clamp(100, (width - 120).max(100));
        let right_x = left_w + splitter_w;
        let right_w = (width - right_x).max(0);
        let header_h = 22;

        RegEditLayout {
            menu_bar: UiRect::new(0, 0, width, menu_h),
            tree_pane: UiRect::new(0, body_y, left_w, body_h),
            splitter: UiRect::new(left_w, body_y, splitter_w, body_h),
            list_header: UiRect::new(right_x, body_y, right_w, header_h.min(body_h)),
            list_pane: UiRect::new(
                right_x,
                body_y + header_h.min(body_h),
                right_w,
                (body_h - header_h).max(0),
            ),
            status_bar: if self.show_status_bar {
                Some(UiRect::new(0, body_y + body_h, width, status_h))
            } else {
                None
            },
        }
    }

    /// Bottom status bar text: full selected key path (e.g. `Computer\HKEY_LOCAL_MACHINE\...`).
    pub fn status_bar_text(&self) -> String {
        self.selected_key_path.clone()
    }

    /// Parse a full path (`Computer\HKEY_LOCAL_MACHINE\...` or `HKEY_LOCAL_MACHINE\...`) into components.
    fn split_path(path: &str) -> Vec<&str> {
        let trimmed = path.trim().trim_matches('\\');
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case(COMPUTER_ROOT) {
            return Vec::new();
        }
        let mut parts: Vec<&str> = trimmed.split('\\').filter(|s| !s.is_empty()).collect();
        if let Some(first) = parts.first() {
            if first.eq_ignore_ascii_case(COMPUTER_ROOT) {
                parts.remove(0);
            }
        }
        parts
    }

    /// Canonicalize any path string to `Computer\...`.
    pub fn canonical_path(path: &str) -> String {
        let parts = Self::split_path(path);
        if parts.is_empty() {
            COMPUTER_ROOT.to_string()
        } else {
            format!("{COMPUTER_ROOT}\\{}", parts.join("\\"))
        }
    }

    /// Path without the `Computer\` prefix (used for `Copy Key Name` and `.reg` export).
    pub fn key_path_without_computer(path: &str) -> String {
        Self::split_path(path).join("\\")
    }

    /// Resolve a read-only reference to a registry key by path.
    pub fn get_key(&self, path: &str) -> Option<&RegistryKeyNode> {
        let parts = Self::split_path(path);
        let (&hive_name, rest) = parts.split_first()?;
        let mut cur = self.hives.get(hive_name)?;
        for &seg in rest {
            cur = cur.subkeys.get(seg)?;
        }
        Some(cur)
    }

    /// Resolve a mutable reference to a registry key by path.
    pub fn get_key_mut(&mut self, path: &str) -> Option<&mut RegistryKeyNode> {
        let parts: Vec<String> = Self::split_path(path).into_iter().map(String::from).collect();
        let (hive_name, rest) = parts.split_first()?;
        let mut cur = self.hives.get_mut(hive_name)?;
        for seg in rest {
            cur = cur.subkeys.get_mut(seg)?;
        }
        Some(cur)
    }

    /// Expand a tree node by path.
    pub fn expand_path(&mut self, path: &str) -> bool {
        let canon = Self::canonical_path(path);
        if canon == COMPUTER_ROOT || self.get_key(&canon).is_some() {
            self.expanded_paths.insert(canon);
            true
        } else {
            false
        }
    }

    /// Collapse a tree node by path.
    pub fn collapse_path(&mut self, path: &str) {
        let canon = Self::canonical_path(path);
        self.expanded_paths.remove(&canon);
    }

    /// Toggle expansion of a tree node by path.
    pub fn toggle_expand(&mut self, path: &str) {
        let canon = Self::canonical_path(path);
        if self.expanded_paths.contains(&canon) {
            self.expanded_paths.remove(&canon);
        } else {
            self.expand_path(&canon);
        }
    }

    /// Select a key by path, automatically expanding all of its ancestors so it is visible.
    pub fn select_key(&mut self, path: &str) -> bool {
        let canon = Self::canonical_path(path);
        if canon != COMPUTER_ROOT && self.get_key(&canon).is_none() {
            return false;
        }
        let parts: Vec<String> = Self::split_path(&canon).into_iter().map(String::from).collect();
        self.expanded_paths.insert(COMPUTER_ROOT.to_string());
        let mut acc = COMPUTER_ROOT.to_string();
        for seg in parts.iter().take(parts.len().saturating_sub(1)) {
            acc.push('\\');
            acc.push_str(seg);
            self.expanded_paths.insert(acc.clone());
        }
        self.selected_key_path = canon;
        self.selected_value_name = None;
        self.focus_pane = RegEditFocusPane::Tree;
        true
    }

    /// Select a value row in the right-pane `SysListView32` (`""` selects `(Default)`).
    pub fn select_value(&mut self, raw_name: &str) -> bool {
        let Some(key) = self.get_key(&self.selected_key_path) else {
            return false;
        };
        if raw_name.is_empty() || key.values.contains_key(raw_name) {
            self.selected_value_name = Some(raw_name.to_string());
            self.focus_pane = RegEditFocusPane::List;
            true
        } else {
            false
        }
    }

    /// Build the visible left-pane `SysTreeView32` rows in display order.
    pub fn visible_tree_rows(&self) -> Vec<TreeVisibleRow> {
        let mut rows = Vec::new();
        let root_expanded = self.expanded_paths.contains(COMPUTER_ROOT);
        rows.push(TreeVisibleRow {
            path: COMPUTER_ROOT.to_string(),
            label: COMPUTER_ROOT.to_string(),
            depth: 0,
            has_children: true,
            expanded: root_expanded,
            selected: self.selected_key_path == COMPUTER_ROOT,
        });
        if root_expanded {
            for &hive_name in ROOT_HIVES {
                if let Some(node) = self.hives.get(hive_name) {
                    let path = format!("{COMPUTER_ROOT}\\{hive_name}");
                    self.collect_tree_rows(&path, hive_name, 1, node, &mut rows);
                }
            }
        }
        rows
    }

    fn collect_tree_rows(
        &self,
        path: &str,
        label: &str,
        depth: usize,
        node: &RegistryKeyNode,
        out: &mut Vec<TreeVisibleRow>,
    ) {
        let has_children = !node.subkeys.is_empty();
        let expanded = has_children && self.expanded_paths.contains(path);
        out.push(TreeVisibleRow {
            path: path.to_string(),
            label: label.to_string(),
            depth,
            has_children,
            expanded,
            selected: self.selected_key_path == path,
        });
        if expanded {
            for (sub_name, sub_node) in &node.subkeys {
                let child_path = format!("{path}\\{sub_name}");
                self.collect_tree_rows(&child_path, sub_name, depth + 1, sub_node, out);
            }
        }
    }

    /// Build the right-pane 3-column `SysListView32` rows (`Name | Type | Data`) for the selected key.
    // PORT-REF: regedit.exe:base/fs/utils/regedit/regvalue.c:RegEdit_OnKeyTreeSelChanged
    pub fn visible_list_rows(&self) -> Vec<ListValueRow> {
        let Some(key) = self.get_key(&self.selected_key_path) else {
            return Vec::new();
        };
        let mut rows = Vec::with_capacity(key.values.len() + 1);
        let default_data = match &key.default_value {
            Some(s) => s.clone(),
            None => "(value not set)".to_string(),
        };
        rows.push(ListValueRow {
            raw_name: String::new(),
            name_col: DEFAULT_VALUE_DISPLAY.to_string(),
            type_col: RegValueKind::Sz.type_name(),
            data_col: default_data,
            selected: self.selected_value_name.as_deref() == Some(""),
        });
        for (name, data) in &key.values {
            rows.push(ListValueRow {
                raw_name: name.clone(),
                name_col: name.clone(),
                type_col: data.kind().type_name(),
                data_col: data.format_display(),
                selected: self.selected_value_name.as_deref() == Some(name.as_str()),
            });
        }
        rows
    }

    /// Create a new subkey under the currently selected key (`Edit -> New -> Key`).
    // PORT-REF: regedit.exe:base/fs/utils/regedit/regkey.c:RegEdit_OnNewKey
    pub fn create_new_key(&mut self) -> Option<String> {
        if self.selected_key_path == COMPUTER_ROOT {
            return None;
        }
        let parent_path = self.selected_key_path.clone();
        let parent = self.get_key_mut(&parent_path)?;
        let mut idx = 1usize;
        let name = loop {
            let candidate = format!("New Key #{idx}");
            if !parent.has_subkey_ci(&candidate) {
                break candidate;
            }
            idx += 1;
        };
        parent.subkeys.insert(name.clone(), RegistryKeyNode::default());
        self.expanded_paths.insert(parent_path.clone());
        let child_path = format!("{parent_path}\\{name}");
        self.selected_key_path = child_path.clone();
        self.selected_value_name = None;
        self.focus_pane = RegEditFocusPane::Tree;
        self.inline_rename = Some(InlineRenameTarget::Key {
            path: child_path.clone(),
            draft: name,
        });
        Some(child_path)
    }

    /// Create a new value under the currently selected key (`Edit -> New -> * Value`).
    // PORT-REF: regedit.exe:base/fs/utils/regedit/regvalue.c:RegEdit_OnNewValue
    pub fn create_new_value(&mut self, kind: RegValueKind) -> Option<String> {
        if self.selected_key_path == COMPUTER_ROOT {
            return None;
        }
        let key_path = self.selected_key_path.clone();
        let key = self.get_key_mut(&key_path)?;
        let mut idx = 1usize;
        let name = loop {
            let candidate = format!("New Value #{idx}");
            if !key.has_value_ci(&candidate) {
                break candidate;
            }
            idx += 1;
        };
        let initial = match kind {
            RegValueKind::Sz => RegValueData::Sz(String::new()),
            RegValueKind::Binary => RegValueData::Binary(Vec::new()),
            RegValueKind::Dword => RegValueData::Dword(0),
            RegValueKind::MultiSz => RegValueData::MultiSz(Vec::new()),
            RegValueKind::ExpandSz => RegValueData::ExpandSz(String::new()),
        };
        key.values.insert(name.clone(), initial);
        self.selected_value_name = Some(name.clone());
        self.focus_pane = RegEditFocusPane::List;
        self.inline_rename = Some(InlineRenameTarget::Value {
            key_path,
            old_name: name.clone(),
            draft: name.clone(),
        });
        Some(name)
    }

    /// Begin inline rename (`F2`) for the focused key or value.
    pub fn begin_rename(&mut self) -> bool {
        match self.focus_pane {
            RegEditFocusPane::Tree => {
                let parts = Self::split_path(&self.selected_key_path);
                if parts.len() <= 1 {
                    return false;
                }
                let leaf = parts.last().copied().unwrap_or_default().to_string();
                self.inline_rename = Some(InlineRenameTarget::Key {
                    path: self.selected_key_path.clone(),
                    draft: leaf,
                });
                true
            }
            RegEditFocusPane::List => {
                let Some(val_name) = self.selected_value_name.clone() else {
                    return false;
                };
                if val_name.is_empty() {
                    // `(Default)` cannot be renamed in Windows RegEdit.
                    return false;
                }
                self.inline_rename = Some(InlineRenameTarget::Value {
                    key_path: self.selected_key_path.clone(),
                    old_name: val_name.clone(),
                    draft: val_name,
                });
                true
            }
        }
    }

    /// Commit an active inline rename (`Enter`).
    pub fn commit_rename(&mut self, new_name: &str) -> Result<(), &'static str> {
        let trimmed = new_name.trim();
        if trimmed.is_empty() || trimmed.contains('\\') {
            return Err("invalid registry name");
        }
        let Some(target) = self.inline_rename.take() else {
            return Err("no active inline rename");
        };
        match target {
            InlineRenameTarget::Key { path, .. } => {
                let parts: Vec<String> = Self::split_path(&path).into_iter().map(String::from).collect();
                if parts.len() <= 1 {
                    return Err("cannot rename root hive");
                }
                let old_leaf = parts.last().unwrap().clone();
                if old_leaf == trimmed {
                    return Ok(());
                }
                let parent_path = format!("{COMPUTER_ROOT}\\{}", parts[..parts.len() - 1].join("\\"));
                let Some(parent) = self.get_key_mut(&parent_path) else {
                    return Err("parent key not found");
                };
                if !old_leaf.eq_ignore_ascii_case(trimmed) && parent.has_subkey_ci(trimmed) {
                    return Err("a key with that name already exists");
                }
                let Some(node) = parent.subkeys.remove(&old_leaf) else {
                    return Err("key not found");
                };
                parent.subkeys.insert(trimmed.to_string(), node);
                let new_path = format!("{parent_path}\\{trimmed}");
                let old_prefix = format!("{path}\\");
                let updated_expanded: BTreeSet<String> = self
                    .expanded_paths
                    .iter()
                    .map(|p| {
                        if p == &path {
                            new_path.clone()
                        } else if let Some(rest) = p.strip_prefix(&old_prefix) {
                            format!("{new_path}\\{rest}")
                        } else {
                            p.clone()
                        }
                    })
                    .collect();
                self.expanded_paths = updated_expanded;
                if self.selected_key_path == path {
                    self.selected_key_path = new_path;
                }
                Ok(())
            }
            InlineRenameTarget::Value { key_path, old_name, .. } => {
                if old_name.is_empty() {
                    return Err("cannot rename (Default)");
                }
                if old_name == trimmed {
                    return Ok(());
                }
                let Some(key) = self.get_key_mut(&key_path) else {
                    return Err("key not found");
                };
                if !old_name.eq_ignore_ascii_case(trimmed) && key.has_value_ci(trimmed) {
                    return Err("a value with that name already exists");
                }
                let Some(val) = key.values.remove(&old_name) else {
                    return Err("value not found");
                };
                key.values.insert(trimmed.to_string(), val);
                self.selected_value_name = Some(trimmed.to_string());
                Ok(())
            }
        }
    }

    /// Delete the focused key or value (`Del`).
    // PORT-REF: regedit.exe:base/fs/utils/regedit/regkey.c:KeyTree_OnDelete
    pub fn delete_selected(&mut self) -> bool {
        match self.focus_pane {
            RegEditFocusPane::Tree => {
                let parts: Vec<String> = Self::split_path(&self.selected_key_path)
                    .into_iter()
                    .map(String::from)
                    .collect();
                if parts.len() <= 1 {
                    return false;
                }
                let leaf = parts.last().unwrap().clone();
                let parent_path = format!("{COMPUTER_ROOT}\\{}", parts[..parts.len() - 1].join("\\"));
                let Some(parent) = self.get_key_mut(&parent_path) else {
                    return false;
                };
                if parent.subkeys.remove(&leaf).is_none() {
                    return false;
                }
                let removed = self.selected_key_path.clone();
                let removed_prefix = format!("{removed}\\");
                self.expanded_paths
                    .retain(|p| p != &removed && !p.starts_with(&removed_prefix));
                self.selected_key_path = parent_path;
                self.selected_value_name = None;
                true
            }
            RegEditFocusPane::List => {
                let Some(val_name) = self.selected_value_name.clone() else {
                    return false;
                };
                let key_path = self.selected_key_path.clone();
                let Some(key) = self.get_key_mut(&key_path) else {
                    return false;
                };
                if val_name.is_empty() {
                    // Deleting `(Default)` resets it to `(value not set)`.
                    key.default_value = None;
                    true
                } else {
                    let removed = key.values.remove(&val_name).is_some();
                    if removed {
                        self.selected_value_name = None;
                    }
                    removed
                }
            }
        }
    }

    /// Open the modal value editor (`Edit String`, `Edit DWORD (32-bit) Value`, etc.) for the selected value.
    // PORT-REF: regedit.exe:base/fs/utils/regedit/regvalue.c:RegEdit_OnModify
    pub fn open_value_editor(&mut self, force_binary: bool) -> bool {
        let Some(val_name) = self.selected_value_name.clone() else {
            return false;
        };
        let key_path = self.selected_key_path.clone();
        let Some(key) = self.get_key(&key_path) else {
            return false;
        };

        if val_name.is_empty() {
            let text = key.default_value.clone().unwrap_or_default();
            if force_binary {
                let hex = text.as_bytes().iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(" ");
                self.active_modal = Some(ValueEditorModal::EditBinary {
                    key_path,
                    value_name: val_name,
                    hex_text: hex,
                });
            } else {
                self.active_modal = Some(ValueEditorModal::EditString {
                    key_path,
                    value_name: val_name,
                    is_expand_sz: false,
                    text,
                });
            }
            return true;
        }

        let Some(data) = key.values.get(&val_name) else {
            return false;
        };
        if force_binary {
            let bytes = match data {
                RegValueData::Binary(b) => b.clone(),
                RegValueData::Dword(v) => v.to_le_bytes().to_vec(),
                RegValueData::Sz(s) | RegValueData::ExpandSz(s) => s.as_bytes().to_vec(),
                RegValueData::MultiSz(lines) => lines.join("\0").into_bytes(),
            };
            let hex = bytes.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(" ");
            self.active_modal = Some(ValueEditorModal::EditBinary {
                key_path,
                value_name: val_name,
                hex_text: hex,
            });
            return true;
        }

        self.active_modal = Some(match data {
            RegValueData::Sz(s) => ValueEditorModal::EditString {
                key_path,
                value_name: val_name,
                is_expand_sz: false,
                text: s.clone(),
            },
            RegValueData::ExpandSz(s) => ValueEditorModal::EditString {
                key_path,
                value_name: val_name,
                is_expand_sz: true,
                text: s.clone(),
            },
            RegValueData::Dword(v) => ValueEditorModal::EditDword {
                key_path,
                value_name: val_name,
                base: DwordBase::Hexadecimal,
                text: format!("{v:x}"),
            },
            RegValueData::Binary(bytes) => ValueEditorModal::EditBinary {
                key_path,
                value_name: val_name,
                hex_text: bytes.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(" "),
            },
            RegValueData::MultiSz(lines) => ValueEditorModal::EditMultiString {
                key_path,
                value_name: val_name,
                lines_text: lines.join("\n"),
            },
        });
        true
    }

    /// Commit the open modal value editor (`OK` button).
    pub fn commit_value_editor(&mut self) -> Result<(), &'static str> {
        let Some(modal) = self.active_modal.clone() else {
            return Err("no active value editor");
        };
        match modal {
            ValueEditorModal::EditString { key_path, value_name, is_expand_sz, text } => {
                let key = self.get_key_mut(&key_path).ok_or("key not found")?;
                if value_name.is_empty() {
                    key.default_value = Some(text);
                } else if is_expand_sz {
                    key.values.insert(value_name, RegValueData::ExpandSz(text));
                } else {
                    key.values.insert(value_name, RegValueData::Sz(text));
                }
            }
            ValueEditorModal::EditDword { key_path, value_name, base, text } => {
                let value = parse_dword_text(&text, base)?;
                let key = self.get_key_mut(&key_path).ok_or("key not found")?;
                key.values.insert(value_name, RegValueData::Dword(value));
            }
            ValueEditorModal::EditBinary { key_path, value_name, hex_text } => {
                let bytes = parse_hex_bytes(&hex_text)?;
                let key = self.get_key_mut(&key_path).ok_or("key not found")?;
                key.values.insert(value_name, RegValueData::Binary(bytes));
            }
            ValueEditorModal::EditMultiString { key_path, value_name, lines_text } => {
                let lines: Vec<String> = lines_text
                    .lines()
                    .filter(|l| !l.is_empty())
                    .map(String::from)
                    .collect();
                let key = self.get_key_mut(&key_path).ok_or("key not found")?;
                key.values.insert(value_name, RegValueData::MultiSz(lines));
            }
        }
        self.active_modal = None;
        Ok(())
    }

    pub fn cancel_value_editor(&mut self) {
        self.active_modal = None;
    }

    /// Add the currently selected key to `Favorites` (`Favorites -> Add to Favorites...`).
    pub fn add_favorite(&mut self, name: impl Into<String>) -> bool {
        if self.selected_key_path == COMPUTER_ROOT {
            return false;
        }
        let fav_name = name.into();
        if fav_name.trim().is_empty() {
            return false;
        }
        self.favorites.retain(|f| !f.name.eq_ignore_ascii_case(&fav_name));
        self.favorites.push(RegFavorite {
            name: fav_name,
            key_path: self.selected_key_path.clone(),
        });
        true
    }

    pub fn remove_favorite(&mut self, name: &str) -> bool {
        let before = self.favorites.len();
        self.favorites.retain(|f| !f.name.eq_ignore_ascii_case(name));
        self.favorites.len() != before
    }

    pub fn jump_to_favorite(&mut self, name: &str) -> bool {
        let Some(path) = self
            .favorites
            .iter()
            .find(|f| f.name.eq_ignore_ascii_case(name))
            .map(|f| f.key_path.clone())
        else {
            return false;
        };
        self.select_key(&path)
    }

    /// Refresh the tree and value list (`View -> Refresh` / `F5`) and fall back to the nearest valid ancestor if needed.
    pub fn refresh(&mut self) {
        while self.selected_key_path != COMPUTER_ROOT && self.get_key(&self.selected_key_path).is_none() {
            if let Some(pos) = self.selected_key_path.rfind('\\') {
                self.selected_key_path.truncate(pos);
            } else {
                self.selected_key_path = COMPUTER_ROOT.to_string();
            }
        }
        if let Some(val) = &self.selected_value_name {
            if !val.is_empty() {
                let exists = self
                    .get_key(&self.selected_key_path)
                    .is_some_and(|k| k.values.contains_key(val));
                if !exists {
                    self.selected_value_name = None;
                }
            }
        }
    }

    /// Collect all search matches across the registry in deterministic depth-first order.
    fn collect_all_matches(&self, query: &RegFindQuery) -> Vec<RegFindMatch> {
        let mut out = Vec::new();
        if query.text.is_empty() {
            return out;
        }
        for &hive_name in ROOT_HIVES {
            if let Some(node) = self.hives.get(hive_name) {
                let path = format!("{COMPUTER_ROOT}\\{hive_name}");
                collect_matches_recursive(&path, hive_name, node, query, &mut out);
            }
        }
        out
    }

    /// Execute `Edit -> Find...` (`Ctrl+F`) with a new query.
    // PORT-REF: regedit.exe:base/fs/utils/regedit/regfind.c:RegFind_FindNext
    pub fn find_first(&mut self, query: RegFindQuery) -> Option<RegFindMatch> {
        self.find_query = query;
        self.last_find_index = None;
        self.find_next()
    }

    /// Advance to the next match (`Edit -> Find Next` / `F3`).
    pub fn find_next(&mut self) -> Option<RegFindMatch> {
        let matches = self.collect_all_matches(&self.find_query);
        if matches.is_empty() {
            return None;
        }
        let next_idx = match self.last_find_index {
            Some(prev) if prev + 1 < matches.len() => prev + 1,
            Some(_) => return None,
            None => 0,
        };
        self.last_find_index = Some(next_idx);
        let m = matches[next_idx].clone();
        self.select_key(&m.key_path);
        if let Some(ref vname) = m.value_name {
            self.select_value(vname);
        }
        Some(m)
    }

    /// Export a branch (or the entire registry if `branch_path` is `Computer`) to `.reg` format.
    // PORT-REF: regedit.exe:base/fs/utils/regedit/regporte.c:ExportWin40RegFile
    pub fn export_reg_text(&self, branch_path: &str) -> String {
        let mut out = String::from("Windows Registry Editor Version 5.00\r\n");
        let canon = Self::canonical_path(branch_path);
        if canon == COMPUTER_ROOT {
            for &hive_name in ROOT_HIVES {
                if let Some(node) = self.hives.get(hive_name) {
                    export_key_recursive(hive_name, node, &mut out);
                }
            }
        } else if let Some(node) = self.get_key(&canon) {
            let rel = Self::key_path_without_computer(&canon);
            export_key_recursive(&rel, node, &mut out);
        }
        out
    }

    /// Dispatch a RegEdit command ID (`WM_COMMAND`).
    pub fn execute_command(&mut self, command_id: u16) -> bool {
        match command_id {
            ID_MODIFY => self.open_value_editor(false),
            ID_MODIFYBINARY => self.open_value_editor(true),
            ID_NEWKEY => self.create_new_key().is_some(),
            ID_NEWSTRINGVALUE => self.create_new_value(RegValueKind::Sz).is_some(),
            ID_NEWBINARYVALUE => self.create_new_value(RegValueKind::Binary).is_some(),
            ID_NEWDWORDVALUE => self.create_new_value(RegValueKind::Dword).is_some(),
            ID_NEWMULTISTRINGVALUE => self.create_new_value(RegValueKind::MultiSz).is_some(),
            ID_NEWEXPANDSTRINGVALUE => self.create_new_value(RegValueKind::ExpandSz).is_some(),
            ID_DELETE => self.delete_selected(),
            ID_RENAME => self.begin_rename(),
            ID_COPYKEYNAME => {
                if self.selected_key_path == COMPUTER_ROOT {
                    false
                } else {
                    self.last_copied_key_name = Some(Self::key_path_without_computer(&self.selected_key_path));
                    true
                }
            }
            ID_FINDNEXT => self.find_next().is_some(),
            ID_STATUSBAR => {
                self.show_status_bar = !self.show_status_bar;
                true
            }
            ID_REFRESH => {
                self.refresh();
                true
            }
            _ => false,
        }
    }
}

fn parse_dword_text(text: &str, base: DwordBase) -> Result<u32, &'static str> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(0);
    }
    match base {
        DwordBase::Hexadecimal => {
            let stripped = trimmed
                .strip_prefix("0x")
                .or_else(|| trimmed.strip_prefix("0X"))
                .unwrap_or(trimmed);
            u32::from_str_radix(stripped, 16).map_err(|_| "invalid hexadecimal DWORD")
        }
        DwordBase::Decimal => trimmed
            .parse::<u32>()
            .map_err(|_| "invalid decimal DWORD"),
    }
}

fn parse_hex_bytes(hex_text: &str) -> Result<Vec<u8>, &'static str> {
    let mut out = Vec::new();
    for tok in hex_text.split(|c: char| c.is_whitespace() || c == ',') {
        let t = tok.trim();
        if t.is_empty() {
            continue;
        }
        let b = u8::from_str_radix(t, 16).map_err(|_| "invalid hex byte")?;
        out.push(b);
    }
    Ok(out)
}

fn matches_query(candidate: &str, needle: &str, whole_string: bool) -> bool {
    let c_low = candidate.to_lowercase();
    let n_low = needle.to_lowercase();
    if whole_string {
        c_low == n_low
    } else {
        c_low.contains(&n_low)
    }
}

fn collect_matches_recursive(
    path: &str,
    key_name: &str,
    node: &RegistryKeyNode,
    query: &RegFindQuery,
    out: &mut Vec<RegFindMatch>,
) {
    if query.look_at_keys && matches_query(key_name, &query.text, query.match_whole_string_only) {
        out.push(RegFindMatch {
            key_path: path.to_string(),
            value_name: None,
        });
    }
    if let Some(def) = &node.default_value {
        if query.look_at_data && matches_query(def, &query.text, query.match_whole_string_only) {
            out.push(RegFindMatch {
                key_path: path.to_string(),
                value_name: Some(String::new()),
            });
        }
    }
    for (vname, vdata) in &node.values {
        let name_hit = query.look_at_values && matches_query(vname, &query.text, query.match_whole_string_only);
        let data_hit = query.look_at_data
            && matches_query(&vdata.format_display(), &query.text, query.match_whole_string_only);
        if name_hit || data_hit {
            out.push(RegFindMatch {
                key_path: path.to_string(),
                value_name: Some(vname.clone()),
            });
        }
    }
    for (sub_name, sub_node) in &node.subkeys {
        let child_path = format!("{path}\\{sub_name}");
        collect_matches_recursive(&child_path, sub_name, sub_node, query, out);
    }
}

fn escape_reg_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            c => out.push(c),
        }
    }
    out
}

fn encode_utf16le_hex(s: &str) -> String {
    let mut bytes = Vec::with_capacity((s.len() + 1) * 2);
    for u in s.encode_utf16() {
        let [lo, hi] = u.to_le_bytes();
        bytes.push(lo);
        bytes.push(hi);
    }
    bytes.push(0);
    bytes.push(0);
    bytes.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(",")
}

fn export_key_recursive(reg_path: &str, node: &RegistryKeyNode, out: &mut String) {
    out.push_str(&format!("\r\n[{reg_path}]\r\n"));
    if let Some(def) = &node.default_value {
        out.push_str(&format!("@=\"{}\"\r\n", escape_reg_string(def)));
    }
    for (name, data) in &node.values {
        let escaped_name = escape_reg_string(name);
        match data {
            RegValueData::Sz(s) => {
                out.push_str(&format!("\"{escaped_name}\"=\"{}\"\r\n", escape_reg_string(s)));
            }
            RegValueData::Dword(v) => {
                out.push_str(&format!("\"{escaped_name}\"=dword:{v:08x}\r\n"));
            }
            RegValueData::Binary(bytes) => {
                let hex = bytes.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(",");
                out.push_str(&format!("\"{escaped_name}\"=hex:{hex}\r\n"));
            }
            RegValueData::ExpandSz(s) => {
                out.push_str(&format!("\"{escaped_name}\"=hex(2):{}\r\n", encode_utf16le_hex(s)));
            }
            RegValueData::MultiSz(lines) => {
                let mut joined = lines.join("\0");
                joined.push('\0');
                out.push_str(&format!("\"{escaped_name}\"=hex(7):{}\r\n", encode_utf16le_hex(&joined)));
            }
        }
    }
    for (sub_name, sub_node) in &node.subkeys {
        let child = format!("{reg_path}\\{sub_name}");
        export_key_recursive(&child, sub_node, out);
    }
}
