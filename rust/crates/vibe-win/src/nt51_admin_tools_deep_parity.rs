#![forbid(unsafe_code)]

//! Wave 323: 1-by-1 Program Parity Sweep for NT 5.1 Administrative Tools:
//! Registry Editor (`regedit.exe`), Device Manager (`devmgr.dll`),
//! Services (`services.msc` / `filemgmt.dll`), Event Viewer (`eventvwr.msc` / `els.dll`),
//! and Disk Management (`diskmgmt.msc` / `dmdskmgr.dll`).
//!
//! Grounded directly in `/home/dev/src/NT5.1/Source/XPSP1/NT/`:
//! - `base/fs/utils/regedit/regedit.rc`, `regresid.h`, `regporte.c`
//! - `shell/osshell/snapins/devmgr/snapin/devmgr.rc`
//! - `admin/snapin/filemgmt/filemgmt.rc`
//! - `admin/snapin/eventlog/src/els.rc`
//! - `admin/consoles/diskmgmt.msc`
//!
//! Pure `core` + `alloc` implementation with `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// 1. Registry Editor (`regedit.exe` / `regedit.rc` / `regresid.h`)
// ============================================================================

pub mod regedit {
    use super::*;

    /// Exact NT 5.1 `regedit.rc` / `regresid.h` menu and command identifiers.
    pub mod cmd {
        pub const IDM_REGEDIT: u16 = 103;
        pub const IDMP_REGISTRY: u16 = 0x0200;
        pub const IDMP_EDIT: u16 = 0x0201;
        pub const IDMP_VIEW: u16 = 0x0202;
        pub const IDMP_HELP: u16 = 0x0203;
        pub const IDMP_NEW: u16 = 0x0204;
        pub const IDMP_FAVORITES: u16 = 0x0205;

        pub const ID_CYCLEFOCUS: u16 = 0x0280;
        pub const ID_REFRESH: u16 = 0x0288;
        pub const ID_CONNECT: u16 = 0x0291;
        pub const ID_IMPORTREGFILE: u16 = 0x0292;
        pub const ID_EXPORTREGFILE: u16 = 0x0293;
        pub const ID_PRINT: u16 = 0x0294;
        pub const ID_EXIT: u16 = 0x0295;
        pub const ID_FIND: u16 = 0x0296;
        pub const ID_NEWKEY: u16 = 0x0297;
        pub const ID_NEWSTRINGVALUE: u16 = 0x0298;
        pub const ID_NEWBINARYVALUE: u16 = 0x0299;
        pub const ID_ABOUT: u16 = 0x029B;
        pub const ID_STATUSBAR: u16 = 0x029C;
        pub const ID_SPLIT: u16 = 0x029E;
        pub const ID_FINDNEXT: u16 = 0x029F;
        pub const ID_HELPTOPICS: u16 = 0x02A0;
        pub const ID_NEWDWORDVALUE: u16 = 0x02A2;
        pub const ID_COPYKEYNAME: u16 = 0x02A3;
        pub const ID_NEWMULTSZVALUE: u16 = 0x02A4;
        pub const ID_NEWEXPSZVALUE: u16 = 0x02A5;
        pub const ID_PERMISSIONS: u16 = 0x02A6;
        pub const ID_DISPLAYBINARY: u16 = 0x02A7;
        pub const ID_LOADHIVE: u16 = 0x02A8;
        pub const ID_UNLOADHIVE: u16 = 0x02A9;
        pub const ID_DISCONNECT: u16 = 0x0300;

        pub const ID_MODIFY: u16 = 0x0390;
        pub const ID_DELETE: u16 = 0x0391;
        pub const ID_RENAME: u16 = 0x0392;
        pub const ID_TOGGLE: u16 = 0x0393;
        pub const ID_MODIFYBINARY: u16 = 0x0395;

        pub const ID_REMOVEFAVORITE: u16 = 0x0500;
        pub const ID_ADDTOFAVORITES: u16 = 0x0501;
    }

    pub const REGEDIT_TITLE: &str = "Registry Editor";
    pub const COMPUTER_ROOT_LABEL: &str = "My Computer";
    pub const DEFAULT_VALUE_LABEL: &str = "(Default)";
    pub const VALUE_NOT_SET_LABEL: &str = "(value not set)";
    pub const REG5_HEADER: &str = "Windows Registry Editor Version 5.00";
    pub const REG4_HEADER: &str = "REGEDIT4";

    pub const VALUE_COLUMNS: [&str; 3] = ["Name", "Type", "Data"];

    /// Top-level menu bar specification from `IDM_REGEDIT` in `regedit.rc`.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct MenuItemSpec {
        pub id: u16,
        pub label: &'static str,
        pub shortcut: Option<&'static str>,
        pub separator: bool,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct TopMenuSpec {
        pub id: u16,
        pub title: &'static str,
        pub items: &'static [MenuItemSpec],
    }

    pub const FILE_MENU_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec { id: cmd::ID_IMPORTREGFILE, label: "&Import...", shortcut: None, separator: false },
        MenuItemSpec { id: cmd::ID_EXPORTREGFILE, label: "&Export...", shortcut: None, separator: false },
        MenuItemSpec { id: 0, label: "", shortcut: None, separator: true },
        MenuItemSpec { id: cmd::ID_LOADHIVE, label: "&Load Hive...", shortcut: None, separator: false },
        MenuItemSpec { id: cmd::ID_UNLOADHIVE, label: "&Unload Hive...", shortcut: None, separator: false },
        MenuItemSpec { id: 0, label: "", shortcut: None, separator: true },
        MenuItemSpec { id: cmd::ID_CONNECT, label: "&Connect Network Registry...", shortcut: None, separator: false },
        MenuItemSpec { id: cmd::ID_DISCONNECT, label: "&Disconnect Network Registry...", shortcut: None, separator: false },
        MenuItemSpec { id: 0, label: "", shortcut: None, separator: true },
        MenuItemSpec { id: cmd::ID_PRINT, label: "&Print...", shortcut: Some("Ctrl+P"), separator: false },
        MenuItemSpec { id: 0, label: "", shortcut: None, separator: true },
        MenuItemSpec { id: cmd::ID_EXIT, label: "E&xit", shortcut: None, separator: false },
    ];

    pub const EDIT_MENU_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec { id: cmd::ID_NEWKEY, label: "&New -> &Key", shortcut: None, separator: false },
        MenuItemSpec { id: cmd::ID_NEWSTRINGVALUE, label: "&New -> &String Value", shortcut: None, separator: false },
        MenuItemSpec { id: cmd::ID_NEWBINARYVALUE, label: "&New -> &Binary Value", shortcut: None, separator: false },
        MenuItemSpec { id: cmd::ID_NEWDWORDVALUE, label: "&New -> &DWORD Value", shortcut: None, separator: false },
        MenuItemSpec { id: cmd::ID_NEWMULTSZVALUE, label: "&New -> &Multi-String Value", shortcut: None, separator: false },
        MenuItemSpec { id: cmd::ID_NEWEXPSZVALUE, label: "&New -> &Expandable String Value", shortcut: None, separator: false },
        MenuItemSpec { id: 0, label: "", shortcut: None, separator: true },
        MenuItemSpec { id: cmd::ID_PERMISSIONS, label: "&Permissions...", shortcut: None, separator: false },
        MenuItemSpec { id: 0, label: "", shortcut: None, separator: true },
        MenuItemSpec { id: cmd::ID_DELETE, label: "&Delete", shortcut: Some("Del"), separator: false },
        MenuItemSpec { id: cmd::ID_RENAME, label: "&Rename", shortcut: Some("F2"), separator: false },
        MenuItemSpec { id: 0, label: "", shortcut: None, separator: true },
        MenuItemSpec { id: cmd::ID_COPYKEYNAME, label: "&Copy Key Name", shortcut: None, separator: false },
        MenuItemSpec { id: 0, label: "", shortcut: None, separator: true },
        MenuItemSpec { id: cmd::ID_FIND, label: "&Find...", shortcut: Some("Ctrl+F"), separator: false },
        MenuItemSpec { id: cmd::ID_FINDNEXT, label: "Find Ne&xt", shortcut: Some("F3"), separator: false },
    ];

    pub const VIEW_MENU_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec { id: cmd::ID_STATUSBAR, label: "Status &Bar", shortcut: None, separator: false },
        MenuItemSpec { id: 0, label: "", shortcut: None, separator: true },
        MenuItemSpec { id: cmd::ID_SPLIT, label: "Sp&lit", shortcut: None, separator: false },
        MenuItemSpec { id: 0, label: "", shortcut: None, separator: true },
        MenuItemSpec { id: cmd::ID_DISPLAYBINARY, label: "&Display Binary Data", shortcut: None, separator: false },
        MenuItemSpec { id: 0, label: "", shortcut: None, separator: true },
        MenuItemSpec { id: cmd::ID_REFRESH, label: "&Refresh", shortcut: Some("F5"), separator: false },
    ];

    pub const FAVORITES_MENU_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec { id: cmd::ID_ADDTOFAVORITES, label: "&Add to Favorites", shortcut: None, separator: false },
        MenuItemSpec { id: cmd::ID_REMOVEFAVORITE, label: "&Remove Favorite", shortcut: None, separator: false },
    ];

    pub const HELP_MENU_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec { id: cmd::ID_HELPTOPICS, label: "&Help Topics", shortcut: Some("F1"), separator: false },
        MenuItemSpec { id: 0, label: "", shortcut: None, separator: true },
        MenuItemSpec { id: cmd::ID_ABOUT, label: "&About Registry Editor", shortcut: None, separator: false },
    ];

    pub const MAIN_MENUS: &[TopMenuSpec] = &[
        TopMenuSpec { id: cmd::IDMP_REGISTRY, title: "&File", items: FILE_MENU_ITEMS },
        TopMenuSpec { id: cmd::IDMP_EDIT, title: "&Edit", items: EDIT_MENU_ITEMS },
        TopMenuSpec { id: cmd::IDMP_VIEW, title: "&View", items: VIEW_MENU_ITEMS },
        TopMenuSpec { id: cmd::IDMP_FAVORITES, title: "F&avorites", items: FAVORITES_MENU_ITEMS },
        TopMenuSpec { id: cmd::IDMP_HELP, title: "&Help", items: HELP_MENU_ITEMS },
    ];

    /// Exact 5 root hives in NT 5.1 Registry Editor order.
    #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
    pub enum RootHive {
        ClassesRoot,
        CurrentUser,
        LocalMachine,
        Users,
        CurrentConfig,
    }

    pub const ROOT_HIVES: [RootHive; 5] = [
        RootHive::ClassesRoot,
        RootHive::CurrentUser,
        RootHive::LocalMachine,
        RootHive::Users,
        RootHive::CurrentConfig,
    ];

    impl RootHive {
        pub const fn full_name(self) -> &'static str {
            match self {
                Self::ClassesRoot => "HKEY_CLASSES_ROOT",
                Self::CurrentUser => "HKEY_CURRENT_USER",
                Self::LocalMachine => "HKEY_LOCAL_MACHINE",
                Self::Users => "HKEY_USERS",
                Self::CurrentConfig => "HKEY_CURRENT_CONFIG",
            }
        }

        pub const fn short_name(self) -> &'static str {
            match self {
                Self::ClassesRoot => "HKCR",
                Self::CurrentUser => "HKCU",
                Self::LocalMachine => "HKLM",
                Self::Users => "HKU",
                Self::CurrentConfig => "HKCC",
            }
        }

        pub fn parse(name: &str) -> Option<Self> {
            match name.to_ascii_uppercase().as_str() {
                "HKEY_CLASSES_ROOT" | "HKCR" => Some(Self::ClassesRoot),
                "HKEY_CURRENT_USER" | "HKCU" => Some(Self::CurrentUser),
                "HKEY_LOCAL_MACHINE" | "HKLM" => Some(Self::LocalMachine),
                "HKEY_USERS" | "HKU" => Some(Self::Users),
                "HKEY_CURRENT_CONFIG" | "HKCC" => Some(Self::CurrentConfig),
                _ => None,
            }
        }
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum RegValue {
        Sz(String),
        ExpandSz(String),
        Binary(Vec<u8>),
        Dword(u32),
        MultiSz(Vec<String>),
        Qword(u64),
    }

    impl RegValue {
        pub const fn reg_type_name(&self) -> &'static str {
            match self {
                Self::Sz(_) => "REG_SZ",
                Self::ExpandSz(_) => "REG_EXPAND_SZ",
                Self::Binary(_) => "REG_BINARY",
                Self::Dword(_) => "REG_DWORD",
                Self::MultiSz(_) => "REG_MULTI_SZ",
                Self::Qword(_) => "REG_QWORD",
            }
        }

        pub fn display_data(&self) -> String {
            match self {
                Self::Sz(s) | Self::ExpandSz(s) => s.clone(),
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
                Self::Dword(v) => format!("0x{v:08x} ({v})"),
                Self::MultiSz(items) => items.join(" "),
                Self::Qword(v) => format!("0x{v:016x} ({v})"),
            }
        }

        pub fn to_reg5_rhs(&self) -> String {
            match self {
                Self::Sz(s) => format!("\"{}\"", escape_reg_str(s)),
                Self::Dword(v) => format!("dword:{v:08x}"),
                Self::Binary(bytes) => format!("hex:{}", format_hex_bytes(bytes)),
                Self::ExpandSz(s) => {
                    let bytes = encode_utf16le_nul(s);
                    format!("hex(2):{}", format_hex_bytes(&bytes))
                }
                Self::MultiSz(items) => {
                    let mut bytes = Vec::new();
                    for item in items {
                        for unit in item.encode_utf16() {
                            bytes.extend_from_slice(&unit.to_le_bytes());
                        }
                        bytes.extend_from_slice(&0u16.to_le_bytes());
                    }
                    bytes.extend_from_slice(&0u16.to_le_bytes());
                    format!("hex(7):{}", format_hex_bytes(&bytes))
                }
                Self::Qword(v) => format!("hex(b):{}", format_hex_bytes(&v.to_le_bytes())),
            }
        }
    }

    #[derive(Debug, Clone, Default, PartialEq, Eq)]
    pub struct RegKeyNode {
        pub values: BTreeMap<String, RegValue>,
        pub subkeys: BTreeMap<String, RegKeyNode>,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct FindOptions {
        pub query: String,
        pub look_at_keys: bool,
        pub look_at_values: bool,
        pub look_at_data: bool,
        pub match_whole_string_only: bool,
    }

    impl FindOptions {
        pub fn new(query: &str) -> Self {
            Self {
                query: query.to_string(),
                look_at_keys: true,
                look_at_values: true,
                look_at_data: true,
                match_whole_string_only: false,
            }
        }
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum FindHitKind {
        Key,
        ValueName(String),
        ValueData(String),
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct FindMatch {
        pub key_path: String,
        pub kind: FindHitKind,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct ImportSummary {
        pub keys_created: usize,
        pub keys_deleted: usize,
        pub values_set: usize,
        pub values_deleted: usize,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum RegImportError {
        InvalidHeader,
        MalformedSection(usize),
        UnknownRootHive(String),
        MalformedValueLine(usize),
        InvalidHexData(usize),
    }

    #[derive(Debug, Clone)]
    pub struct RegeditApp {
        pub hives: BTreeMap<RootHive, RegKeyNode>,
        pub selected_key: String,
        pub selected_value: Option<String>,
        pub status_bar_visible: bool,
        pub clipboard_text: Option<String>,
        pub favorites: BTreeMap<String, String>,
        pub active_find: Option<FindOptions>,
        pub find_results: Vec<FindMatch>,
        pub find_cursor: Option<usize>,
        pub exit_requested: bool,
    }

    impl RegeditApp {
        pub fn new() -> Self {
            let mut app = Self {
                hives: BTreeMap::new(),
                selected_key: COMPUTER_ROOT_LABEL.to_string(),
                selected_value: None,
                status_bar_visible: true,
                clipboard_text: None,
                favorites: BTreeMap::new(),
                active_find: None,
                find_results: Vec::new(),
                find_cursor: None,
                exit_requested: false,
            };
            for hive in ROOT_HIVES {
                app.hives.insert(hive, RegKeyNode::default());
            }
            app.seed_nt51_defaults();
            app
        }

        fn seed_nt51_defaults(&mut self) {
            self.set_value(
                "HKEY_CLASSES_ROOT\\.txt",
                "",
                RegValue::Sz("txtfile".to_string()),
            );
            self.set_value(
                "HKEY_CLASSES_ROOT\\txtfile",
                "",
                RegValue::Sz("Text Document".to_string()),
            );
            self.set_value(
                "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer",
                "ShellState",
                RegValue::Binary(vec![0x24, 0x00, 0x00, 0x00]),
            );
            self.set_value(
                "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
                "ProductName",
                RegValue::Sz("Microsoft Windows XP".to_string()),
            );
            self.set_value(
                "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
                "CurrentVersion",
                RegValue::Sz("5.1".to_string()),
            );
            self.set_value(
                "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
                "CurrentBuildNumber",
                RegValue::Sz("2600".to_string()),
            );
            self.set_value(
                "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
                "CSDVersion",
                RegValue::Sz("Service Pack 1".to_string()),
            );
            self.set_value(
                "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
                "ComSpec",
                RegValue::ExpandSz("%SystemRoot%\\system32\\cmd.exe".to_string()),
            );
            self.set_value(
                "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\Eventlog",
                "Start",
                RegValue::Dword(2),
            );
            self.set_value(
                "HKEY_USERS\\.DEFAULT\\Control Panel\\Desktop",
                "Wallpaper",
                RegValue::Sz(String::new()),
            );
            self.set_value(
                "HKEY_CURRENT_CONFIG\\System\\CurrentControlSet\\Control\\VIDEO",
                "Attach.ToDesktop",
                RegValue::Dword(1),
            );
            self.selected_key =
                "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion".to_string();
        }

        pub fn root_hives(&self) -> [RootHive; 5] {
            ROOT_HIVES
        }

        pub fn select_key(&mut self, full_path: &str) -> bool {
            let trimmed = strip_computer_prefix(full_path);
            if trimmed == COMPUTER_ROOT_LABEL || trimmed.is_empty() {
                self.selected_key = COMPUTER_ROOT_LABEL.to_string();
                self.selected_value = None;
                return true;
            }
            if self.get_key(trimmed).is_some() {
                self.selected_key = normalize_key_path(trimmed);
                self.selected_value = None;
                true
            } else {
                false
            }
        }

        /// Bottom status bar text matches NT 5.1 (`My Computer\HKEY_...`).
        pub fn status_bar_text(&self) -> Option<String> {
            if !self.status_bar_visible {
                return None;
            }
            if self.selected_key == COMPUTER_ROOT_LABEL {
                Some(COMPUTER_ROOT_LABEL.to_string())
            } else {
                Some(format!("{COMPUTER_ROOT_LABEL}\\{}", self.selected_key))
            }
        }

        /// `Edit -> Copy Key Name` copies the full key path without `My Computer\`.
        pub fn copy_key_name(&mut self) -> Option<String> {
            if self.selected_key == COMPUTER_ROOT_LABEL {
                return None;
            }
            self.clipboard_text = Some(self.selected_key.clone());
            self.clipboard_text.clone()
        }

        pub fn create_key(&mut self, full_path: &str) -> bool {
            let Some((hive, parts)) = split_hive_path(full_path) else {
                return false;
            };
            let Some(mut node) = self.hives.get_mut(&hive) else {
                return false;
            };
            for part in parts {
                node = node.subkeys.entry(part.to_string()).or_default();
            }
            true
        }

        pub fn delete_key(&mut self, full_path: &str) -> bool {
            let Some((hive, parts)) = split_hive_path(full_path) else {
                return false;
            };
            if parts.is_empty() {
                return false;
            }
            let Some(mut node) = self.hives.get_mut(&hive) else {
                return false;
            };
            for part in &parts[..parts.len() - 1] {
                let Some(next) = node.subkeys.get_mut(*part) else {
                    return false;
                };
                node = next;
            }
            node.subkeys.remove(parts[parts.len() - 1]).is_some()
        }

        pub fn get_key(&self, full_path: &str) -> Option<&RegKeyNode> {
            let (hive, parts) = split_hive_path(full_path)?;
            let mut node = self.hives.get(&hive)?;
            for part in parts {
                node = node.subkeys.get(part)?;
            }
            Some(node)
        }

        pub fn set_value(&mut self, full_path: &str, name: &str, value: RegValue) -> bool {
            let Some((hive, parts)) = split_hive_path(full_path) else {
                return false;
            };
            let Some(mut node) = self.hives.get_mut(&hive) else {
                return false;
            };
            for part in parts {
                node = node.subkeys.entry(part.to_string()).or_default();
            }
            node.values.insert(name.to_string(), value);
            true
        }

        pub fn delete_value(&mut self, full_path: &str, name: &str) -> bool {
            let Some((hive, parts)) = split_hive_path(full_path) else {
                return false;
            };
            let Some(mut node) = self.hives.get_mut(&hive) else {
                return false;
            };
            for part in parts {
                let Some(next) = node.subkeys.get_mut(part) else {
                    return false;
                };
                node = next;
            }
            node.values.remove(name).is_some()
        }

        pub fn add_favorite(&mut self, name: &str) -> bool {
            if name.trim().is_empty() || self.selected_key == COMPUTER_ROOT_LABEL {
                return false;
            }
            self.favorites
                .insert(name.to_string(), self.selected_key.clone());
            true
        }

        pub fn remove_favorite(&mut self, name: &str) -> bool {
            self.favorites.remove(name).is_some()
        }

        pub fn jump_to_favorite(&mut self, name: &str) -> bool {
            let Some(target) = self.favorites.get(name).cloned() else {
                return false;
            };
            self.select_key(&target)
        }

        /// Export entire registry (`None`) or a selected branch (`Some("HKEY_...")`)
        /// in `Windows Registry Editor Version 5.00` format.
        pub fn export_reg5(&self, branch: Option<&str>) -> String {
            let mut out = String::new();
            out.push_str(REG5_HEADER);
            out.push_str("\r\n\r\n");

            match branch {
                Some(path) => {
                    let clean = normalize_key_path(strip_computer_prefix(path));
                    if let Some(node) = self.get_key(&clean) {
                        write_reg5_subtree(&clean, node, &mut out);
                    }
                }
                None => {
                    for hive in ROOT_HIVES {
                        if let Some(node) = self.hives.get(&hive) {
                            write_reg5_subtree(hive.full_name(), node, &mut out);
                        }
                    }
                }
            }
            out
        }

        /// Import a `.reg` file (`Windows Registry Editor Version 5.00` or `REGEDIT4`).
        pub fn import_reg5(&mut self, input: &str) -> Result<ImportSummary, RegImportError> {
            let lines = unfold_reg_lines(input);
            let mut header_seen = false;
            let mut current_key: Option<String> = None;
            let mut summary = ImportSummary {
                keys_created: 0,
                keys_deleted: 0,
                values_set: 0,
                values_deleted: 0,
            };

            for (idx, raw_line) in lines.iter().enumerate() {
                let line_no = idx + 1;
                let trimmed = raw_line.trim();
                if trimmed.is_empty() || trimmed.starts_with(';') {
                    continue;
                }
                if !header_seen {
                    let stripped = trimmed.trim_start_matches('\u{feff}');
                    if stripped == REG5_HEADER || stripped == REG4_HEADER {
                        header_seen = true;
                        continue;
                    }
                    return Err(RegImportError::InvalidHeader);
                }

                if trimmed.starts_with('[') {
                    if !trimmed.ends_with(']') {
                        return Err(RegImportError::MalformedSection(line_no));
                    }
                    let inner = &trimmed[1..trimmed.len() - 1];
                    if let Some(del_path) = inner.strip_prefix('-') {
                        if split_hive_path(del_path).is_none() {
                            return Err(RegImportError::UnknownRootHive(del_path.to_string()));
                        }
                        if self.delete_key(del_path) {
                            summary.keys_deleted += 1;
                        }
                        current_key = None;
                    } else {
                        if split_hive_path(inner).is_none() {
                            return Err(RegImportError::UnknownRootHive(inner.to_string()));
                        }
                        if self.get_key(inner).is_none() {
                            summary.keys_created += 1;
                        }
                        self.create_key(inner);
                        current_key = Some(normalize_key_path(inner));
                    }
                    continue;
                }

                let Some(ref key_path) = current_key else {
                    return Err(RegImportError::MalformedValueLine(line_no));
                };

                let (val_name, rhs) =
                    parse_reg_assignment(trimmed).ok_or(RegImportError::MalformedValueLine(line_no))?;

                if rhs == "-" {
                    if self.delete_value(key_path, &val_name) {
                        summary.values_deleted += 1;
                    }
                    continue;
                }

                let value = parse_reg_rhs(rhs, line_no)?;
                self.set_value(key_path, &val_name, value);
                summary.values_set += 1;
            }

            if !header_seen {
                return Err(RegImportError::InvalidHeader);
            }
            Ok(summary)
        }

        /// `Edit -> Find...` (`Ctrl+F`): compute all matches and select the first one.
        pub fn find(&mut self, options: FindOptions) -> Option<FindMatch> {
            let mut results = Vec::new();
            if !options.query.is_empty() {
                let needle = options.query.to_ascii_lowercase();
                for hive in ROOT_HIVES {
                    if let Some(node) = self.hives.get(&hive) {
                        collect_find_matches(
                            hive.full_name(),
                            hive.full_name(),
                            node,
                            &options,
                            &needle,
                            &mut results,
                        );
                    }
                }
            }
            self.active_find = Some(options);
            self.find_results = results;
            if self.find_results.is_empty() {
                self.find_cursor = None;
                return None;
            }
            self.find_cursor = Some(0);
            let first = self.find_results[0].clone();
            self.apply_find_match(&first);
            Some(first)
        }

        /// `Edit -> Find Next` (`F3`): advance to the next match.
        pub fn find_next(&mut self) -> Option<FindMatch> {
            let cur = self.find_cursor?;
            let next = cur + 1;
            if next >= self.find_results.len() {
                self.find_cursor = None;
                return None;
            }
            self.find_cursor = Some(next);
            let hit = self.find_results[next].clone();
            self.apply_find_match(&hit);
            Some(hit)
        }

        fn apply_find_match(&mut self, hit: &FindMatch) {
            self.selected_key = hit.key_path.clone();
            self.selected_value = match &hit.kind {
                FindHitKind::Key => None,
                FindHitKind::ValueName(n) | FindHitKind::ValueData(n) => Some(n.clone()),
            };
        }

        /// Dispatch a Win32 `WM_COMMAND` ID from `IDM_REGEDIT` or `IDACCEL_REGEDIT`.
        pub fn dispatch_command(&mut self, id: u16) -> bool {
            match id {
                cmd::ID_COPYKEYNAME => self.copy_key_name().is_some(),
                cmd::ID_STATUSBAR => {
                    self.status_bar_visible = !self.status_bar_visible;
                    true
                }
                cmd::ID_FINDNEXT => self.find_next().is_some(),
                cmd::ID_REFRESH => true,
                cmd::ID_EXIT => {
                    self.exit_requested = true;
                    true
                }
                _ => false,
            }
        }
    }

    impl Default for RegeditApp {
        fn default() -> Self {
            Self::new()
        }
    }

    fn strip_computer_prefix(path: &str) -> &str {
        path.strip_prefix("My Computer\\").unwrap_or(path)
    }

    fn split_hive_path(path: &str) -> Option<(RootHive, Vec<&str>)> {
        let trimmed = strip_computer_prefix(path).trim_matches('\\');
        if trimmed.is_empty() {
            return None;
        }
        let mut iter = trimmed.split('\\').filter(|s| !s.is_empty());
        let first = iter.next()?;
        let hive = RootHive::parse(first)?;
        let parts: Vec<&str> = iter.collect();
        Some((hive, parts))
    }

    fn normalize_key_path(path: &str) -> String {
        match split_hive_path(path) {
            Some((hive, parts)) if parts.is_empty() => hive.full_name().to_string(),
            Some((hive, parts)) => format!("{}\\{}", hive.full_name(), parts.join("\\")),
            None => path.to_string(),
        }
    }

    fn escape_reg_str(s: &str) -> String {
        let mut out = String::with_capacity(s.len());
        for ch in s.chars() {
            match ch {
                '\\' => out.push_str("\\\\"),
                '"' => out.push_str("\\\""),
                _ => out.push(ch),
            }
        }
        out
    }

    fn unescape_reg_str(s: &str) -> String {
        let mut out = String::with_capacity(s.len());
        let mut chars = s.chars();
        while let Some(ch) = chars.next() {
            if ch == '\\' {
                if let Some(next) = chars.next() {
                    out.push(next);
                }
            } else {
                out.push(ch);
            }
        }
        out
    }

    fn encode_utf16le_nul(s: &str) -> Vec<u8> {
        let mut bytes = Vec::with_capacity((s.len() + 1) * 2);
        for unit in s.encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        bytes.extend_from_slice(&0u16.to_le_bytes());
        bytes
    }

    fn decode_utf16le_string(bytes: &[u8]) -> String {
        let mut units = Vec::with_capacity(bytes.len() / 2);
        for chunk in bytes.chunks_exact(2) {
            let u = u16::from_le_bytes([chunk[0], chunk[1]]);
            if u == 0 {
                break;
            }
            units.push(u);
        }
        String::from_utf16_lossy(&units)
    }

    fn decode_utf16le_multi_sz(bytes: &[u8]) -> Vec<String> {
        let mut out = Vec::new();
        let mut cur = Vec::new();
        for chunk in bytes.chunks_exact(2) {
            let u = u16::from_le_bytes([chunk[0], chunk[1]]);
            if u == 0 {
                if cur.is_empty() {
                    break;
                }
                out.push(String::from_utf16_lossy(&cur));
                cur.clear();
            } else {
                cur.push(u);
            }
        }
        if !cur.is_empty() {
            out.push(String::from_utf16_lossy(&cur));
        }
        out
    }

    fn format_hex_bytes(bytes: &[u8]) -> String {
        bytes
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<Vec<_>>()
            .join(",")
    }

    fn parse_hex_bytes(s: &str, line_no: usize) -> Result<Vec<u8>, RegImportError> {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        for tok in trimmed.split(',') {
            let t = tok.trim();
            if t.is_empty() {
                continue;
            }
            let b = u8::from_str_radix(t, 16).map_err(|_| RegImportError::InvalidHexData(line_no))?;
            out.push(b);
        }
        Ok(out)
    }

    fn write_reg5_subtree(path: &str, node: &RegKeyNode, out: &mut String) {
        if !node.values.is_empty() || node.subkeys.is_empty() {
            out.push('[');
            out.push_str(path);
            out.push_str("]\r\n");
            for (name, val) in &node.values {
                if name.is_empty() {
                    out.push_str("@=");
                } else {
                    out.push('"');
                    out.push_str(&escape_reg_str(name));
                    out.push_str("\"=");
                }
                out.push_str(&val.to_reg5_rhs());
                out.push_str("\r\n");
            }
            out.push_str("\r\n");
        }
        for (sub_name, sub_node) in &node.subkeys {
            let sub_path = format!("{path}\\{sub_name}");
            write_reg5_subtree(&sub_path, sub_node, out);
        }
    }

    fn unfold_reg_lines(input: &str) -> Vec<String> {
        let mut out = Vec::new();
        let mut acc = String::new();
        let mut continuing = false;

        for raw in input.lines() {
            let line = raw.trim_end_matches('\r');
            if continuing {
                let piece = line.trim_start();
                if let Some(stripped) = piece.strip_suffix('\\') {
                    acc.push_str(stripped);
                } else {
                    acc.push_str(piece);
                    out.push(core::mem::take(&mut acc));
                    continuing = false;
                }
            } else if let Some(stripped) = line.strip_suffix('\\') {
                acc.push_str(stripped);
                continuing = true;
            } else {
                out.push(line.to_string());
            }
        }
        if continuing {
            out.push(acc);
        }
        out
    }

    fn parse_reg_assignment(line: &str) -> Option<(String, &str)> {
        if let Some(rest) = line.strip_prefix("@=") {
            return Some((String::new(), rest.trim()));
        }
        if !line.starts_with('"') {
            return None;
        }
        let bytes = line.as_bytes();
        let mut i = 1;
        let mut escaped = false;
        while i < bytes.len() {
            let b = bytes[i];
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                let raw_name = &line[1..i];
                let after = line[i + 1..].trim_start();
                let rhs = after.strip_prefix('=')?;
                return Some((unescape_reg_str(raw_name), rhs.trim()));
            }
            i += 1;
        }
        None
    }

    fn parse_reg_rhs(rhs: &str, line_no: usize) -> Result<RegValue, RegImportError> {
        if rhs.starts_with('"') && rhs.ends_with('"') && rhs.len() >= 2 {
            return Ok(RegValue::Sz(unescape_reg_str(&rhs[1..rhs.len() - 1])));
        }
        if let Some(hex_val) = rhs.strip_prefix("dword:") {
            let v = u32::from_str_radix(hex_val.trim(), 16)
                .map_err(|_| RegImportError::InvalidHexData(line_no))?;
            return Ok(RegValue::Dword(v));
        }
        if let Some(hex_val) = rhs.strip_prefix("hex:") {
            return Ok(RegValue::Binary(parse_hex_bytes(hex_val, line_no)?));
        }
        if let Some(hex_val) = rhs.strip_prefix("hex(2):") {
            let bytes = parse_hex_bytes(hex_val, line_no)?;
            return Ok(RegValue::ExpandSz(decode_utf16le_string(&bytes)));
        }
        if let Some(hex_val) = rhs.strip_prefix("hex(7):") {
            let bytes = parse_hex_bytes(hex_val, line_no)?;
            return Ok(RegValue::MultiSz(decode_utf16le_multi_sz(&bytes)));
        }
        if let Some(hex_val) = rhs.strip_prefix("hex(b):") {
            let bytes = parse_hex_bytes(hex_val, line_no)?;
            if bytes.len() != 8 {
                return Err(RegImportError::InvalidHexData(line_no));
            }
            let arr: [u8; 8] = bytes.try_into().map_err(|_| RegImportError::InvalidHexData(line_no))?;
            return Ok(RegValue::Qword(u64::from_le_bytes(arr)));
        }
        Err(RegImportError::MalformedValueLine(line_no))
    }

    fn text_matches(haystack: &str, needle_lower: &str, whole_only: bool) -> bool {
        let lower = haystack.to_ascii_lowercase();
        if whole_only {
            lower == needle_lower
        } else {
            lower.contains(needle_lower)
        }
    }

    fn collect_find_matches(
        full_path: &str,
        leaf_name: &str,
        node: &RegKeyNode,
        opts: &FindOptions,
        needle_lower: &str,
        out: &mut Vec<FindMatch>,
    ) {
        if opts.look_at_keys && text_matches(leaf_name, needle_lower, opts.match_whole_string_only) {
            out.push(FindMatch {
                key_path: full_path.to_string(),
                kind: FindHitKind::Key,
            });
        }
        for (val_name, val) in &node.values {
            if opts.look_at_values
                && text_matches(val_name, needle_lower, opts.match_whole_string_only)
            {
                out.push(FindMatch {
                    key_path: full_path.to_string(),
                    kind: FindHitKind::ValueName(val_name.clone()),
                });
            }
            if opts.look_at_data
                && text_matches(&val.display_data(), needle_lower, opts.match_whole_string_only)
            {
                out.push(FindMatch {
                    key_path: full_path.to_string(),
                    kind: FindHitKind::ValueData(val_name.clone()),
                });
            }
        }
        for (sub_name, sub_node) in &node.subkeys {
            let child_path = format!("{full_path}\\{sub_name}");
            collect_find_matches(&child_path, sub_name, sub_node, opts, needle_lower, out);
        }
    }
}

// ============================================================================
// 2. Device Manager (`devmgr.dll` / `devmgr.rc`)
// ============================================================================

pub mod devmgr {
    use super::*;

    pub const DEVMGR_TITLE: &str = "Device Manager";
    pub const PROPERTY_TABS: [&str; 3] = ["General", "Driver", "Resources"];
    pub const WORKING_PROPERLY_TEXT: &str = "This device is working properly.";
    pub const DISABLED_STATUS_TEXT: &str = "This device is disabled. (Code 22)";
    pub const NO_CONFLICTS_TEXT: &str = "No conflicts.";

    #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
    pub enum DeviceClass {
        Computer,
        DiskDrives,
        DisplayAdapters,
        Keyboards,
        MiceAndOtherPointingDevices,
        NetworkAdapters,
        Processors,
        SoundVideoAndGameControllers,
    }

    impl DeviceClass {
        pub const fn display_name(self) -> &'static str {
            match self {
                Self::Computer => "Computer",
                Self::DiskDrives => "Disk drives",
                Self::DisplayAdapters => "Display adapters",
                Self::Keyboards => "Keyboards",
                Self::MiceAndOtherPointingDevices => "Mice and other pointing devices",
                Self::NetworkAdapters => "Network adapters",
                Self::Processors => "Processors",
                Self::SoundVideoAndGameControllers => "Sound, video and game controllers",
            }
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum DeviceStatus {
        WorkingProperly,
        Disabled,
        Problem(u32),
    }

    impl DeviceStatus {
        pub fn description(self) -> String {
            match self {
                Self::WorkingProperly => WORKING_PROPERLY_TEXT.to_string(),
                Self::Disabled => DISABLED_STATUS_TEXT.to_string(),
                Self::Problem(code) => format!("This device cannot start. (Code {code})"),
            }
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum DeviceUsage {
        Enable,
        Disable,
    }

    impl DeviceUsage {
        pub const fn label(self) -> &'static str {
            match self {
                Self::Enable => "Use this device (enable)",
                Self::Disable => "Do not use this device (disable)",
            }
        }
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct DriverFileEntry {
        pub path: String,
        pub provider: String,
        pub file_version: String,
        pub copyright: String,
        pub digital_signer: String,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct DeviceDriverTab {
        pub provider: String,
        pub date: String,
        pub version: String,
        pub digital_signer: String,
        pub files: Vec<DriverFileEntry>,
        pub previous_version: Option<String>,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum ResourceKind {
        IoRange,
        MemoryRange,
        Irq,
        Dma,
    }

    impl ResourceKind {
        pub const fn label(self) -> &'static str {
            match self {
                Self::IoRange => "I/O Range",
                Self::MemoryRange => "Memory Range",
                Self::Irq => "IRQ",
                Self::Dma => "DMA",
            }
        }
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct ResourceEntry {
        pub kind: ResourceKind,
        pub setting: String,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct DeviceResourcesTab {
        pub entries: Vec<ResourceEntry>,
        pub conflicts: Vec<String>,
    }

    impl DeviceResourcesTab {
        pub fn conflict_summary(&self) -> String {
            if self.conflicts.is_empty() {
                NO_CONFLICTS_TEXT.to_string()
            } else {
                self.conflicts.join("\n")
            }
        }
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct DeviceNode {
        pub instance_id: String,
        pub class: DeviceClass,
        pub name: String,
        pub manufacturer: String,
        pub location: String,
        pub status: DeviceStatus,
        pub usage: DeviceUsage,
        pub driver: DeviceDriverTab,
        pub resources: DeviceResourcesTab,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct DeviceGeneralTab {
        pub description: String,
        pub device_type: &'static str,
        pub manufacturer: String,
        pub location: String,
        pub status_text: String,
        pub usage: DeviceUsage,
    }

    impl DeviceNode {
        pub fn general_tab(&self) -> DeviceGeneralTab {
            DeviceGeneralTab {
                description: self.name.clone(),
                device_type: self.class.display_name(),
                manufacturer: self.manufacturer.clone(),
                location: self.location.clone(),
                status_text: self.status.description(),
                usage: self.usage,
            }
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum DeviceViewMode {
        DevicesByType,
        DevicesByConnection,
        ResourcesByType,
        ResourcesByConnection,
    }

    #[derive(Debug, Clone)]
    pub struct DeviceManager {
        pub computer_name: String,
        pub view_mode: DeviceViewMode,
        pub devices: Vec<DeviceNode>,
    }

    impl DeviceManager {
        /// Build the real vibeOS/vibeDOS hardware tree (zero fake Wi-Fi).
        pub fn new_vibeos_hardware(computer_name: &str) -> Self {
            let devices = vec![
                DeviceNode {
                    instance_id: "ROOT\\ACPI_HAL\\0000".to_string(),
                    class: DeviceClass::Computer,
                    name: "ACPI x64-based PC".to_string(),
                    manufacturer: "(Standard computers)".to_string(),
                    location: "on ACPI Fixed Feature Button".to_string(),
                    status: DeviceStatus::WorkingProperly,
                    usage: DeviceUsage::Enable,
                    driver: DeviceDriverTab {
                        provider: "Microsoft".to_string(),
                        date: "7/1/2001".to_string(),
                        version: "5.1.2600.1106".to_string(),
                        digital_signer: "Microsoft Windows Publisher".to_string(),
                        files: vec![DriverFileEntry {
                            path: "C:\\WINDOWS\\system32\\hal.dll".to_string(),
                            provider: "Microsoft Corporation".to_string(),
                            file_version: "5.1.2600.1106".to_string(),
                            copyright: "Microsoft Corp.".to_string(),
                            digital_signer: "Microsoft Windows Publisher".to_string(),
                        }],
                        previous_version: None,
                    },
                    resources: DeviceResourcesTab {
                        entries: vec![ResourceEntry {
                            kind: ResourceKind::Irq,
                            setting: "0x00000009 (09)".to_string(),
                        }],
                        conflicts: Vec::new(),
                    },
                },
                DeviceNode {
                    instance_id: "PCI\\VEN_15AD&DEV_0405&SUBSYS_040515AD\\3&61AAA01&0&10".to_string(),
                    class: DeviceClass::DisplayAdapters,
                    name: "vibeDOS SVGA II".to_string(),
                    manufacturer: "vibeOS Virtual Hardware".to_string(),
                    location: "PCI bus 0, device 2, function 0".to_string(),
                    status: DeviceStatus::WorkingProperly,
                    usage: DeviceUsage::Enable,
                    driver: DeviceDriverTab {
                        provider: "vibeOS".to_string(),
                        date: "12/13/2026".to_string(),
                        version: "5.1.2600.1".to_string(),
                        digital_signer: "vibeOS Hardware Compatibility Publisher".to_string(),
                        files: vec![
                            DriverFileEntry {
                                path: "C:\\WINDOWS\\system32\\drivers\\vibesvga.sys".to_string(),
                                provider: "vibeOS".to_string(),
                                file_version: "5.1.2600.1".to_string(),
                                copyright: "vibeOS Project".to_string(),
                                digital_signer: "vibeOS Hardware Compatibility Publisher".to_string(),
                            },
                            DriverFileEntry {
                                path: "C:\\WINDOWS\\system32\\vibesvga.dll".to_string(),
                                provider: "vibeOS".to_string(),
                                file_version: "5.1.2600.1".to_string(),
                                copyright: "vibeOS Project".to_string(),
                                digital_signer: "vibeOS Hardware Compatibility Publisher".to_string(),
                            },
                        ],
                        previous_version: None,
                    },
                    resources: DeviceResourcesTab {
                        entries: vec![
                            ResourceEntry {
                                kind: ResourceKind::IoRange,
                                setting: "03B0 - 03BB".to_string(),
                            },
                            ResourceEntry {
                                kind: ResourceKind::IoRange,
                                setting: "03C0 - 03DF".to_string(),
                            },
                            ResourceEntry {
                                kind: ResourceKind::MemoryRange,
                                setting: "E0000000 - E0FFFFFF".to_string(),
                            },
                        ],
                        conflicts: Vec::new(),
                    },
                },
                DeviceNode {
                    instance_id: "PCI\\VEN_10EC&DEV_8139&SUBSYS_813910EC\\3&61AAA01&0&18".to_string(),
                    class: DeviceClass::NetworkAdapters,
                    name: "vibeDOS Virtual Ethernet Adapter".to_string(),
                    manufacturer: "vibeOS Virtual Hardware".to_string(),
                    location: "PCI bus 0, device 3, function 0".to_string(),
                    status: DeviceStatus::WorkingProperly,
                    usage: DeviceUsage::Enable,
                    driver: DeviceDriverTab {
                        provider: "vibeOS".to_string(),
                        date: "12/13/2026".to_string(),
                        version: "5.1.2600.1".to_string(),
                        digital_signer: "vibeOS Hardware Compatibility Publisher".to_string(),
                        files: vec![DriverFileEntry {
                            path: "C:\\WINDOWS\\system32\\drivers\\vibenet.sys".to_string(),
                            provider: "vibeOS".to_string(),
                            file_version: "5.1.2600.1".to_string(),
                            copyright: "vibeOS Project".to_string(),
                            digital_signer: "vibeOS Hardware Compatibility Publisher".to_string(),
                        }],
                        previous_version: None,
                    },
                    resources: DeviceResourcesTab {
                        entries: vec![
                            ResourceEntry {
                                kind: ResourceKind::IoRange,
                                setting: "C000 - C0FF".to_string(),
                            },
                            ResourceEntry {
                                kind: ResourceKind::Irq,
                                setting: "0x0000000B (11)".to_string(),
                            },
                        ],
                        conflicts: Vec::new(),
                    },
                },
                DeviceNode {
                    instance_id: "IDE\\DISKVIBEDOS_VIRTUAL_IDE_DISK___________1.0_____\\4&1A2B3C&0&0.0.0".to_string(),
                    class: DeviceClass::DiskDrives,
                    name: "vibeDOS Virtual IDE Disk".to_string(),
                    manufacturer: "(Standard disk drives)".to_string(),
                    location: "Location 0 (0)".to_string(),
                    status: DeviceStatus::WorkingProperly,
                    usage: DeviceUsage::Enable,
                    driver: DeviceDriverTab {
                        provider: "Microsoft".to_string(),
                        date: "7/1/2001".to_string(),
                        version: "5.1.2535.0".to_string(),
                        digital_signer: "Microsoft Windows Publisher".to_string(),
                        files: vec![DriverFileEntry {
                            path: "C:\\WINDOWS\\system32\\drivers\\disk.sys".to_string(),
                            provider: "Microsoft Corporation".to_string(),
                            file_version: "5.1.2600.1106".to_string(),
                            copyright: "Microsoft Corp.".to_string(),
                            digital_signer: "Microsoft Windows Publisher".to_string(),
                        }],
                        previous_version: None,
                    },
                    resources: DeviceResourcesTab {
                        entries: vec![
                            ResourceEntry {
                                kind: ResourceKind::IoRange,
                                setting: "01F0 - 01F7".to_string(),
                            },
                            ResourceEntry {
                                kind: ResourceKind::Irq,
                                setting: "0x0000000E (14)".to_string(),
                            },
                        ],
                        conflicts: Vec::new(),
                    },
                },
                DeviceNode {
                    instance_id: "ACPI\\GENUINEINTEL_-_X86_FAMILY_6_MODEL_15\\_0".to_string(),
                    class: DeviceClass::Processors,
                    name: "vibeCPU Virtual x86_64 Processor".to_string(),
                    manufacturer: "vibeOS Virtual Hardware".to_string(),
                    location: "0".to_string(),
                    status: DeviceStatus::WorkingProperly,
                    usage: DeviceUsage::Enable,
                    driver: DeviceDriverTab {
                        provider: "Microsoft".to_string(),
                        date: "7/1/2001".to_string(),
                        version: "5.1.2600.0".to_string(),
                        digital_signer: "Microsoft Windows Publisher".to_string(),
                        files: vec![DriverFileEntry {
                            path: "C:\\WINDOWS\\system32\\drivers\\processr.sys".to_string(),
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
                    instance_id: "PCI\\VEN_8086&DEV_2668&SUBSYS_26688086\\3&61AAA01&0&20".to_string(),
                    class: DeviceClass::SoundVideoAndGameControllers,
                    name: "vibeDOS High Definition Audio".to_string(),
                    manufacturer: "vibeOS Virtual Hardware".to_string(),
                    location: "PCI bus 0, device 4, function 0".to_string(),
                    status: DeviceStatus::WorkingProperly,
                    usage: DeviceUsage::Enable,
                    driver: DeviceDriverTab {
                        provider: "vibeOS".to_string(),
                        date: "12/13/2026".to_string(),
                        version: "5.1.2600.1".to_string(),
                        digital_signer: "vibeOS Hardware Compatibility Publisher".to_string(),
                        files: vec![DriverFileEntry {
                            path: "C:\\WINDOWS\\system32\\drivers\\vibehda.sys".to_string(),
                            provider: "vibeOS".to_string(),
                            file_version: "5.1.2600.1".to_string(),
                            copyright: "vibeOS Project".to_string(),
                            digital_signer: "vibeOS Hardware Compatibility Publisher".to_string(),
                        }],
                        previous_version: None,
                    },
                    resources: DeviceResourcesTab {
                        entries: vec![
                            ResourceEntry {
                                kind: ResourceKind::MemoryRange,
                                setting: "FEBFC000 - FEBFFFFF".to_string(),
                            },
                            ResourceEntry {
                                kind: ResourceKind::Irq,
                                setting: "0x0000000A (10)".to_string(),
                            },
                        ],
                        conflicts: Vec::new(),
                    },
                },
                DeviceNode {
                    instance_id: "ACPI\\PNP0303\\4&2B4F5A6&0".to_string(),
                    class: DeviceClass::Keyboards,
                    name: "Standard 101/102-Key or Microsoft Natural PS/2 Keyboard".to_string(),
                    manufacturer: "(Standard keyboards)".to_string(),
                    location: "plugged into keyboard port".to_string(),
                    status: DeviceStatus::WorkingProperly,
                    usage: DeviceUsage::Enable,
                    driver: DeviceDriverTab {
                        provider: "Microsoft".to_string(),
                        date: "7/1/2001".to_string(),
                        version: "5.1.2600.1106".to_string(),
                        digital_signer: "Microsoft Windows Publisher".to_string(),
                        files: vec![DriverFileEntry {
                            path: "C:\\WINDOWS\\system32\\drivers\\i8042prt.sys".to_string(),
                            provider: "Microsoft Corporation".to_string(),
                            file_version: "5.1.2600.1106".to_string(),
                            copyright: "Microsoft Corp.".to_string(),
                            digital_signer: "Microsoft Windows Publisher".to_string(),
                        }],
                        previous_version: None,
                    },
                    resources: DeviceResourcesTab {
                        entries: vec![
                            ResourceEntry {
                                kind: ResourceKind::IoRange,
                                setting: "0060 - 0060".to_string(),
                            },
                            ResourceEntry {
                                kind: ResourceKind::IoRange,
                                setting: "0064 - 0064".to_string(),
                            },
                            ResourceEntry {
                                kind: ResourceKind::Irq,
                                setting: "0x00000001 (01)".to_string(),
                            },
                        ],
                        conflicts: Vec::new(),
                    },
                },
                DeviceNode {
                    instance_id: "ACPI\\PNP0F13\\4&2B4F5A6&0".to_string(),
                    class: DeviceClass::MiceAndOtherPointingDevices,
                    name: "PS/2 Compatible Mouse".to_string(),
                    manufacturer: "Microsoft".to_string(),
                    location: "plugged into PS/2 mouse port".to_string(),
                    status: DeviceStatus::WorkingProperly,
                    usage: DeviceUsage::Enable,
                    driver: DeviceDriverTab {
                        provider: "Microsoft".to_string(),
                        date: "7/1/2001".to_string(),
                        version: "5.1.2600.0".to_string(),
                        digital_signer: "Microsoft Windows Publisher".to_string(),
                        files: vec![DriverFileEntry {
                            path: "C:\\WINDOWS\\system32\\drivers\\mouclass.sys".to_string(),
                            provider: "Microsoft Corporation".to_string(),
                            file_version: "5.1.2600.0".to_string(),
                            copyright: "Microsoft Corp.".to_string(),
                            digital_signer: "Microsoft Windows Publisher".to_string(),
                        }],
                        previous_version: None,
                    },
                    resources: DeviceResourcesTab {
                        entries: vec![ResourceEntry {
                            kind: ResourceKind::Irq,
                            setting: "0x0000000C (12)".to_string(),
                        }],
                        conflicts: Vec::new(),
                    },
                },
            ];

            Self {
                computer_name: computer_name.to_string(),
                view_mode: DeviceViewMode::DevicesByType,
                devices,
            }
        }

        pub fn devices_by_class(&self) -> BTreeMap<DeviceClass, Vec<&DeviceNode>> {
            let mut tree: BTreeMap<DeviceClass, Vec<&DeviceNode>> = BTreeMap::new();
            for dev in &self.devices {
                tree.entry(dev.class).or_default().push(dev);
            }
            tree
        }

        pub fn find_device(&self, name: &str) -> Option<&DeviceNode> {
            self.devices.iter().find(|d| d.name == name)
        }

        pub fn find_device_mut(&mut self, name: &str) -> Option<&mut DeviceNode> {
            self.devices.iter_mut().find(|d| d.name == name)
        }

        pub fn set_device_usage(&mut self, name: &str, usage: DeviceUsage) -> bool {
            let Some(dev) = self.find_device_mut(name) else {
                return false;
            };
            dev.usage = usage;
            dev.status = match usage {
                DeviceUsage::Enable => DeviceStatus::WorkingProperly,
                DeviceUsage::Disable => DeviceStatus::Disabled,
            };
            true
        }

        pub fn update_driver(&mut self, name: &str, new_version: &str, new_date: &str) -> bool {
            let Some(dev) = self.find_device_mut(name) else {
                return false;
            };
            dev.driver.previous_version = Some(dev.driver.version.clone());
            dev.driver.version = new_version.to_string();
            dev.driver.date = new_date.to_string();
            true
        }

        pub fn roll_back_driver(&mut self, name: &str) -> bool {
            let Some(dev) = self.find_device_mut(name) else {
                return false;
            };
            let Some(prev) = dev.driver.previous_version.take() else {
                return false;
            };
            dev.driver.version = prev;
            true
        }

        pub fn has_wireless_adapter(&self) -> bool {
            self.devices.iter().any(|d| {
                let lower = d.name.to_ascii_lowercase();
                lower.contains("wi-fi") || lower.contains("wifi") || lower.contains("wireless")
            })
        }
    }
}

// ============================================================================
// 3. Services (`services.msc` / `filemgmt.rc`)
// ============================================================================

pub mod services {
    use super::*;

    pub const SERVICES_TITLE: &str = "Services";
    pub const SERVICE_COLUMNS: [&str; 5] = [
        "Name",
        "Description",
        "Status",
        "Startup Type",
        "Log On As",
    ];

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum ServiceStatus {
        Started,
        Stopped,
        Paused,
    }

    impl ServiceStatus {
        pub const fn label(self) -> &'static str {
            match self {
                Self::Started => "Started",
                Self::Stopped => "",
                Self::Paused => "Paused",
            }
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum StartupType {
        Automatic,
        Manual,
        Disabled,
    }

    impl StartupType {
        pub const fn label(self) -> &'static str {
            match self {
                Self::Automatic => "Automatic",
                Self::Manual => "Manual",
                Self::Disabled => "Disabled",
            }
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum ServiceAction {
        Start,
        Stop,
        Pause,
        Resume,
        Restart,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum ServiceError {
        NotFound(String),
        Disabled(String),
        AlreadyRunning(String),
        NotRunning(String),
        NotPaused(String),
        CannotStop(String),
        CannotPause(String),
        DependencyNotRunning { service: String, dependency: String },
        HasRunningDependents { service: String, dependents: Vec<String> },
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct ServiceEntry {
        pub service_name: String,
        pub display_name: String,
        pub description: String,
        pub status: ServiceStatus,
        pub startup_type: StartupType,
        pub log_on_as: String,
        pub binary_path: String,
        pub can_stop: bool,
        pub can_pause: bool,
        pub dependencies: Vec<String>,
    }

    #[derive(Debug, Clone)]
    pub struct ServicesSnapin {
        pub services: Vec<ServiceEntry>,
    }

    impl ServicesSnapin {
        pub fn new_nt51_defaults() -> Self {
            let services = vec![
                ServiceEntry {
                    service_name: "Eventlog".to_string(),
                    display_name: "Event Log".to_string(),
                    description: "Enables event log messages issued by Windows-based programs and components to be viewed in Event Viewer. This service cannot be stopped.".to_string(),
                    status: ServiceStatus::Started,
                    startup_type: StartupType::Automatic,
                    log_on_as: "LocalSystem".to_string(),
                    binary_path: "C:\\WINDOWS\\system32\\services.exe".to_string(),
                    can_stop: false,
                    can_pause: false,
                    dependencies: Vec::new(),
                },
                ServiceEntry {
                    service_name: "PlugPlay".to_string(),
                    display_name: "Plug and Play".to_string(),
                    description: "Enables a computer to recognize and adapt to hardware changes with little or no user input. Stopping or disabling this service will result in system instability.".to_string(),
                    status: ServiceStatus::Started,
                    startup_type: StartupType::Automatic,
                    log_on_as: "LocalSystem".to_string(),
                    binary_path: "C:\\WINDOWS\\system32\\services.exe".to_string(),
                    can_stop: false,
                    can_pause: false,
                    dependencies: Vec::new(),
                },
                ServiceEntry {
                    service_name: "RpcSs".to_string(),
                    display_name: "Remote Procedure Call (RPC)".to_string(),
                    description: "Provides the endpoint mapper and other miscellaneous RPC services.".to_string(),
                    status: ServiceStatus::Started,
                    startup_type: StartupType::Automatic,
                    log_on_as: "NT AUTHORITY\\NetworkService".to_string(),
                    binary_path: "C:\\WINDOWS\\system32\\svchost.exe -k rpcss".to_string(),
                    can_stop: false,
                    can_pause: false,
                    dependencies: Vec::new(),
                },
                ServiceEntry {
                    service_name: "Themes".to_string(),
                    display_name: "Themes".to_string(),
                    description: "Provides user experience theme management.".to_string(),
                    status: ServiceStatus::Started,
                    startup_type: StartupType::Automatic,
                    log_on_as: "LocalSystem".to_string(),
                    binary_path: "C:\\WINDOWS\\System32\\svchost.exe -k netsvcs".to_string(),
                    can_stop: true,
                    can_pause: false,
                    dependencies: Vec::new(),
                },
                ServiceEntry {
                    service_name: "AudioSrv".to_string(),
                    display_name: "Windows Audio".to_string(),
                    description: "Manages audio devices for Windows-based programs. If this service is stopped, audio devices and effects will not function properly.".to_string(),
                    status: ServiceStatus::Started,
                    startup_type: StartupType::Automatic,
                    log_on_as: "LocalSystem".to_string(),
                    binary_path: "C:\\WINDOWS\\System32\\svchost.exe -k netsvcs".to_string(),
                    can_stop: true,
                    can_pause: false,
                    dependencies: vec!["PlugPlay".to_string(), "RpcSs".to_string()],
                },
                ServiceEntry {
                    service_name: "Dhcp".to_string(),
                    display_name: "DHCP Client".to_string(),
                    description: "Manages network configuration by registering and updating IP addresses and DNS names.".to_string(),
                    status: ServiceStatus::Started,
                    startup_type: StartupType::Automatic,
                    log_on_as: "LocalSystem".to_string(),
                    binary_path: "C:\\WINDOWS\\System32\\svchost.exe -k netsvcs".to_string(),
                    can_stop: true,
                    can_pause: false,
                    dependencies: Vec::new(),
                },
                ServiceEntry {
                    service_name: "Dnscache".to_string(),
                    display_name: "DNS Client".to_string(),
                    description: "Resolves and caches Domain Name System (DNS) names for this computer.".to_string(),
                    status: ServiceStatus::Started,
                    startup_type: StartupType::Automatic,
                    log_on_as: "NT AUTHORITY\\NetworkService".to_string(),
                    binary_path: "C:\\WINDOWS\\System32\\svchost.exe -k NetworkService".to_string(),
                    can_stop: true,
                    can_pause: false,
                    dependencies: Vec::new(),
                },
                ServiceEntry {
                    service_name: "LanmanWorkstation".to_string(),
                    display_name: "Workstation".to_string(),
                    description: "Creates and maintains client network connections to remote servers.".to_string(),
                    status: ServiceStatus::Started,
                    startup_type: StartupType::Automatic,
                    log_on_as: "LocalSystem".to_string(),
                    binary_path: "C:\\WINDOWS\\System32\\svchost.exe -k netsvcs".to_string(),
                    can_stop: true,
                    can_pause: true,
                    dependencies: Vec::new(),
                },
                ServiceEntry {
                    service_name: "Schedule".to_string(),
                    display_name: "Task Scheduler".to_string(),
                    description: "Enables a user to configure and schedule automated tasks on this computer.".to_string(),
                    status: ServiceStatus::Started,
                    startup_type: StartupType::Automatic,
                    log_on_as: "LocalSystem".to_string(),
                    binary_path: "C:\\WINDOWS\\System32\\svchost.exe -k netsvcs".to_string(),
                    can_stop: true,
                    can_pause: true,
                    dependencies: vec!["RpcSs".to_string()],
                },
                ServiceEntry {
                    service_name: "Spooler".to_string(),
                    display_name: "Print Spooler".to_string(),
                    description: "Loads files to memory for later printing.".to_string(),
                    status: ServiceStatus::Started,
                    startup_type: StartupType::Automatic,
                    log_on_as: "LocalSystem".to_string(),
                    binary_path: "C:\\WINDOWS\\system32\\spoolsv.exe".to_string(),
                    can_stop: true,
                    can_pause: false,
                    dependencies: vec!["RpcSs".to_string()],
                },
                ServiceEntry {
                    service_name: "Winmgmt".to_string(),
                    display_name: "Windows Management Instrumentation".to_string(),
                    description: "Provides a common interface and object model to access management information about operating system, devices, applications and services.".to_string(),
                    status: ServiceStatus::Started,
                    startup_type: StartupType::Automatic,
                    log_on_as: "LocalSystem".to_string(),
                    binary_path: "C:\\WINDOWS\\system32\\svchost.exe -k netsvcs".to_string(),
                    can_stop: true,
                    can_pause: true,
                    dependencies: vec!["RpcSs".to_string(), "Eventlog".to_string()],
                },
            ];
            Self { services }
        }

        pub fn find(&self, service_name: &str) -> Option<&ServiceEntry> {
            self.services
                .iter()
                .find(|s| s.service_name.eq_ignore_ascii_case(service_name))
        }

        fn find_index(&self, service_name: &str) -> Option<usize> {
            self.services
                .iter()
                .position(|s| s.service_name.eq_ignore_ascii_case(service_name))
        }

        pub fn set_startup_type(
            &mut self,
            service_name: &str,
            startup_type: StartupType,
        ) -> Result<(), ServiceError> {
            let idx = self
                .find_index(service_name)
                .ok_or_else(|| ServiceError::NotFound(service_name.to_string()))?;
            self.services[idx].startup_type = startup_type;
            Ok(())
        }

        pub fn perform_action(
            &mut self,
            service_name: &str,
            action: ServiceAction,
        ) -> Result<ServiceStatus, ServiceError> {
            let idx = self
                .find_index(service_name)
                .ok_or_else(|| ServiceError::NotFound(service_name.to_string()))?;

            match action {
                ServiceAction::Start => {
                    let entry = &self.services[idx];
                    if entry.startup_type == StartupType::Disabled {
                        return Err(ServiceError::Disabled(entry.service_name.clone()));
                    }
                    if entry.status == ServiceStatus::Started {
                        return Err(ServiceError::AlreadyRunning(entry.service_name.clone()));
                    }
                    for dep in &entry.dependencies {
                        let dep_running = self
                            .find(dep)
                            .is_some_and(|d| d.status == ServiceStatus::Started);
                        if !dep_running {
                            return Err(ServiceError::DependencyNotRunning {
                                service: entry.service_name.clone(),
                                dependency: dep.clone(),
                            });
                        }
                    }
                    self.services[idx].status = ServiceStatus::Started;
                    Ok(ServiceStatus::Started)
                }
                ServiceAction::Stop => {
                    let entry = &self.services[idx];
                    if entry.status == ServiceStatus::Stopped {
                        return Err(ServiceError::NotRunning(entry.service_name.clone()));
                    }
                    if !entry.can_stop {
                        return Err(ServiceError::CannotStop(entry.service_name.clone()));
                    }
                    let running_deps: Vec<String> = self
                        .services
                        .iter()
                        .filter(|other| {
                            other.status != ServiceStatus::Stopped
                                && other
                                    .dependencies
                                    .iter()
                                    .any(|d| d.eq_ignore_ascii_case(&entry.service_name))
                        })
                        .map(|other| other.service_name.clone())
                        .collect();
                    if !running_deps.is_empty() {
                        return Err(ServiceError::HasRunningDependents {
                            service: entry.service_name.clone(),
                            dependents: running_deps,
                        });
                    }
                    self.services[idx].status = ServiceStatus::Stopped;
                    Ok(ServiceStatus::Stopped)
                }
                ServiceAction::Pause => {
                    let entry = &self.services[idx];
                    if entry.status != ServiceStatus::Started {
                        return Err(ServiceError::NotRunning(entry.service_name.clone()));
                    }
                    if !entry.can_pause {
                        return Err(ServiceError::CannotPause(entry.service_name.clone()));
                    }
                    self.services[idx].status = ServiceStatus::Paused;
                    Ok(ServiceStatus::Paused)
                }
                ServiceAction::Resume => {
                    let entry = &self.services[idx];
                    if entry.status != ServiceStatus::Paused {
                        return Err(ServiceError::NotPaused(entry.service_name.clone()));
                    }
                    self.services[idx].status = ServiceStatus::Started;
                    Ok(ServiceStatus::Started)
                }
                ServiceAction::Restart => {
                    self.perform_action(service_name, ServiceAction::Stop)?;
                    self.perform_action(service_name, ServiceAction::Start)
                }
            }
        }

        pub fn table_row(&self, service_name: &str) -> Option<[String; 5]> {
            let s = self.find(service_name)?;
            Some([
                s.display_name.clone(),
                s.description.clone(),
                s.status.label().to_string(),
                s.startup_type.label().to_string(),
                s.log_on_as.clone(),
            ])
        }
    }
}

// ============================================================================
// 4. Event Viewer (`eventvwr.msc` / `els.rc`)
// ============================================================================

pub mod eventvwr {
    use super::*;

    pub const EVENT_VIEWER_TITLE: &str = "Event Viewer";
    pub const RECORD_COLUMNS: [&str; 8] = [
        "Type", "Date", "Time", "Source", "Category", "Event", "User", "Computer",
    ];

    #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
    pub enum EventLogKind {
        Application,
        Security,
        System,
    }

    pub const CORE_LOGS: [EventLogKind; 3] = [
        EventLogKind::Application,
        EventLogKind::Security,
        EventLogKind::System,
    ];

    impl EventLogKind {
        pub const fn name(self) -> &'static str {
            match self {
                Self::Application => "Application",
                Self::Security => "Security",
                Self::System => "System",
            }
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum EventType {
        Information,
        Warning,
        Error,
        SuccessAudit,
        FailureAudit,
    }

    impl EventType {
        pub const fn label(self) -> &'static str {
            match self {
                Self::Information => "Information",
                Self::Warning => "Warning",
                Self::Error => "Error",
                Self::SuccessAudit => "Success Audit",
                Self::FailureAudit => "Failure Audit",
            }
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
    pub struct EventTimestamp {
        pub year: u16,
        pub month: u8,
        pub day: u8,
        pub hour: u8,
        pub minute: u8,
        pub second: u8,
    }

    impl EventTimestamp {
        pub fn date_str(self) -> String {
            format!("{}/{}/{}", self.month, self.day, self.year)
        }

        pub fn time_str(self) -> String {
            let (hour12, suffix) = match self.hour {
                0 => (12, "AM"),
                1..=11 => (self.hour, "AM"),
                12 => (12, "PM"),
                13..=23 => (self.hour - 12, "PM"),
                _ => (12, "AM"),
            };
            format!("{}:{:02}:{:02} {}", hour12, self.minute, self.second, suffix)
        }
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct EventRecord {
        pub record_number: u32,
        pub log: EventLogKind,
        pub event_type: EventType,
        pub timestamp: EventTimestamp,
        pub source: String,
        pub category: String,
        pub event_id: u32,
        pub user: String,
        pub computer: String,
        pub description: String,
        pub data: Vec<u8>,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum DataDisplayMode {
        Bytes,
        Words,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct EventFilter {
        pub information: bool,
        pub warning: bool,
        pub error: bool,
        pub success_audit: bool,
        pub failure_audit: bool,
        pub source: Option<String>,
        pub event_id: Option<u32>,
    }

    impl Default for EventFilter {
        fn default() -> Self {
            Self {
                information: true,
                warning: true,
                error: true,
                success_audit: true,
                failure_audit: true,
                source: None,
                event_id: None,
            }
        }
    }

    impl EventFilter {
        pub fn matches(&self, rec: &EventRecord) -> bool {
            let type_ok = match rec.event_type {
                EventType::Information => self.information,
                EventType::Warning => self.warning,
                EventType::Error => self.error,
                EventType::SuccessAudit => self.success_audit,
                EventType::FailureAudit => self.failure_audit,
            };
            if !type_ok {
                return false;
            }
            if let Some(ref src) = self.source
                && !rec.source.eq_ignore_ascii_case(src)
            {
                return false;
            }
            if let Some(id) = self.event_id
                && rec.event_id != id
            {
                return false;
            }
            true
        }
    }

    #[derive(Debug, Clone)]
    pub struct EventViewer {
        pub active_log: EventLogKind,
        pub logs: BTreeMap<EventLogKind, Vec<EventRecord>>,
        pub selected_index: Option<usize>,
        pub data_mode: DataDisplayMode,
        pub newest_first: bool,
        pub filter: EventFilter,
        next_record_number: u32,
    }

    impl EventViewer {
        pub fn new_nt51_defaults(computer: &str) -> Self {
            let mut viewer = Self {
                active_log: EventLogKind::System,
                logs: BTreeMap::new(),
                selected_index: None,
                data_mode: DataDisplayMode::Bytes,
                newest_first: true,
                filter: EventFilter::default(),
                next_record_number: 1,
            };
            for log in CORE_LOGS {
                viewer.logs.insert(log, Vec::new());
            }

            let base_ts = EventTimestamp {
                year: 2026,
                month: 12,
                day: 13,
                hour: 9,
                minute: 0,
                second: 1,
            };

            viewer.append(
                EventLogKind::System,
                EventType::Information,
                base_ts,
                "EventLog",
                "None",
                6009,
                "N/A",
                computer,
                "Microsoft (R) Windows (R) 5.01. 2600 Service Pack 1 Uniprocessor Free.",
                Vec::new(),
            );
            viewer.append(
                EventLogKind::System,
                EventType::Information,
                EventTimestamp { second: 2, ..base_ts },
                "EventLog",
                "None",
                6005,
                "N/A",
                computer,
                "The Event log service was started.",
                Vec::new(),
            );
            viewer.append(
                EventLogKind::System,
                EventType::Information,
                EventTimestamp { second: 5, ..base_ts },
                "Service Control Manager",
                "None",
                7036,
                "N/A",
                computer,
                "The Windows Audio service entered the running state.",
                Vec::new(),
            );
            viewer.append(
                EventLogKind::System,
                EventType::Warning,
                EventTimestamp { second: 9, ..base_ts },
                "Dhcp",
                "None",
                1003,
                "N/A",
                computer,
                "Your computer was not able to renew its address from the network (from the DHCP Server) for the Network Card with network address 525400123456.",
                vec![0x79, 0x00, 0x00, 0x00],
            );

            viewer.append(
                EventLogKind::Application,
                EventType::Information,
                EventTimestamp { second: 12, ..base_ts },
                "Winlogon",
                "None",
                1001,
                "N/A",
                computer,
                "Windows XP desktop shell initialized.",
                Vec::new(),
            );
            viewer.append(
                EventLogKind::Application,
                EventType::Error,
                EventTimestamp { second: 18, ..base_ts },
                "Application Error",
                "(100)",
                1000,
                "N/A",
                computer,
                "Faulting application sample.exe, version 1.0.0.0, faulting module ntdll.dll, version 5.1.2600.1106, fault address 0x00012345.",
                vec![0x41, 0x00, 0x70, 0x00, 0x70, 0x00, 0x00, 0x00],
            );

            viewer.append(
                EventLogKind::Security,
                EventType::SuccessAudit,
                EventTimestamp { second: 10, ..base_ts },
                "Security",
                "Logon/Logoff",
                528,
                "Administrator",
                computer,
                "Successful Logon: User Name: Administrator, Logon Type: 2.",
                Vec::new(),
            );

            viewer.selected_index = Some(0);
            viewer
        }

        #[allow(clippy::too_many_arguments)]
        pub fn append(
            &mut self,
            log: EventLogKind,
            event_type: EventType,
            timestamp: EventTimestamp,
            source: &str,
            category: &str,
            event_id: u32,
            user: &str,
            computer: &str,
            description: &str,
            data: Vec<u8>,
        ) -> u32 {
            let record_number = self.next_record_number;
            self.next_record_number += 1;
            let rec = EventRecord {
                record_number,
                log,
                event_type,
                timestamp,
                source: source.to_string(),
                category: category.to_string(),
                event_id,
                user: user.to_string(),
                computer: computer.to_string(),
                description: description.to_string(),
                data,
            };
            self.logs.entry(log).or_default().push(rec);
            record_number
        }

        pub fn select_log(&mut self, log: EventLogKind) {
            self.active_log = log;
            self.selected_index = if self.visible_records().is_empty() {
                None
            } else {
                Some(0)
            };
        }

        pub fn visible_records(&self) -> Vec<&EventRecord> {
            let Some(records) = self.logs.get(&self.active_log) else {
                return Vec::new();
            };
            let mut filtered: Vec<&EventRecord> =
                records.iter().filter(|r| self.filter.matches(r)).collect();
            if self.newest_first {
                filtered.reverse();
            }
            filtered
        }

        pub fn selected_record(&self) -> Option<&EventRecord> {
            let idx = self.selected_index?;
            let list = self.visible_records();
            list.get(idx).copied()
        }

        pub fn select_next_record(&mut self) -> Option<&EventRecord> {
            let len = self.visible_records().len();
            if len == 0 {
                self.selected_index = None;
                return None;
            }
            let next = match self.selected_index {
                Some(i) if i + 1 < len => i + 1,
                _ => 0,
            };
            self.selected_index = Some(next);
            self.selected_record()
        }

        pub fn select_previous_record(&mut self) -> Option<&EventRecord> {
            let len = self.visible_records().len();
            if len == 0 {
                self.selected_index = None;
                return None;
            }
            let prev = match self.selected_index {
                Some(0) | None => len - 1,
                Some(i) => i - 1,
            };
            self.selected_index = Some(prev);
            self.selected_record()
        }

        /// Format event details for clipboard (`IDS_CLP_*` in `els.rc`).
        pub fn format_selected_detail_text(&self) -> Option<String> {
            let rec = self.selected_record()?;
            let mut out = String::new();
            out.push_str(&format!("Event Type:\t{}\r\n", rec.event_type.label()));
            out.push_str(&format!("Event Source:\t{}\r\n", rec.source));
            out.push_str(&format!("Event Category:\t{}\r\n", rec.category));
            out.push_str(&format!("Event ID:\t{}\r\n", rec.event_id));
            out.push_str(&format!("Date:\t\t{}\r\n", rec.timestamp.date_str()));
            out.push_str(&format!("Time:\t\t{}\r\n", rec.timestamp.time_str()));
            out.push_str(&format!("User:\t\t{}\r\n", rec.user));
            out.push_str(&format!("Computer:\t{}\r\n", rec.computer));
            out.push_str("Description:\r\n");
            out.push_str(&rec.description);
            out.push_str("\r\n");
            if !rec.data.is_empty() {
                out.push_str("Data:\r\n");
                out.push_str(&format_event_data(&rec.data, self.data_mode));
                out.push_str("\r\n");
            }
            Some(out)
        }

        pub fn clear_active_log(&mut self) {
            if let Some(list) = self.logs.get_mut(&self.active_log) {
                list.clear();
            }
            self.selected_index = None;
        }
    }

    pub fn format_event_data(bytes: &[u8], mode: DataDisplayMode) -> String {
        let mut lines = Vec::new();
        for (row, chunk) in bytes.chunks(8).enumerate() {
            let offset = row * 8;
            match mode {
                DataDisplayMode::Bytes => {
                    let hex = chunk
                        .iter()
                        .map(|b| format!("{b:02x}"))
                        .collect::<Vec<_>>()
                        .join(" ");
                    lines.push(format!("{offset:04x}: {hex}"));
                }
                DataDisplayMode::Words => {
                    let words = chunk
                        .chunks(4)
                        .map(|w| {
                            let mut buf = [0u8; 4];
                            buf[..w.len()].copy_from_slice(w);
                            format!("{:08x}", u32::from_le_bytes(buf))
                        })
                        .collect::<Vec<_>>()
                        .join(" ");
                    lines.push(format!("{offset:04x}: {words}"));
                }
            }
        }
        lines.join("\r\n")
    }
}

// ============================================================================
// 5. Disk Management (`diskmgmt.msc`)
// ============================================================================

pub mod diskmgmt {
    use super::*;

    pub const DISKMGMT_TITLE: &str = "Disk Management";
    pub const VOLUME_COLUMNS: [&str; 10] = [
        "Volume",
        "Layout",
        "Type",
        "File System",
        "Status",
        "Capacity",
        "Free Space",
        "% Free",
        "Fault Tolerance",
        "Overhead",
    ];

    /// NT 5.1 Disk Management legend bar colors (`RGB`).
    pub const COLOR_PRIMARY_PARTITION_RGB: u32 = 0x000080;
    pub const COLOR_UNALLOCATED_RGB: u32 = 0x000000;
    pub const COLOR_LOGICAL_DRIVE_RGB: u32 = 0x0080FF;
    pub const COLOR_CDROM_RGB: u32 = 0x808080;

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum DiskType {
        Basic,
        Dynamic,
        CdRom,
    }

    impl DiskType {
        pub const fn label(self) -> &'static str {
            match self {
                Self::Basic => "Basic",
                Self::Dynamic => "Dynamic",
                Self::CdRom => "CD-ROM",
            }
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum DiskOnlineState {
        Online,
        Offline,
        NoMedia,
    }

    impl DiskOnlineState {
        pub const fn label(self) -> &'static str {
            match self {
                Self::Online => "Online",
                Self::Offline => "Offline",
                Self::NoMedia => "No Media",
            }
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum PartitionStyle {
        Mbr,
        Gpt,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum FileSystemKind {
        Ntfs,
        Fat32,
        Cdfs,
        Raw,
    }

    impl FileSystemKind {
        pub const fn label(self) -> &'static str {
            match self {
                Self::Ntfs => "NTFS",
                Self::Fat32 => "FAT32",
                Self::Cdfs => "CDFS",
                Self::Raw => "RAW",
            }
        }
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct PartitionVolume {
        pub id: u32,
        pub label: String,
        pub drive_letter: Option<char>,
        pub file_system: FileSystemKind,
        pub is_primary: bool,
        pub is_active: bool,
        pub is_system: bool,
        pub healthy: bool,
        pub capacity_bytes: u64,
        pub free_bytes: u64,
    }

    impl PartitionVolume {
        pub fn status_text(&self) -> String {
            if !self.healthy {
                return "At Risk".to_string();
            }
            if self.is_system {
                "Healthy (System)".to_string()
            } else {
                "Healthy".to_string()
            }
        }

        pub fn used_bytes(&self) -> u64 {
            self.capacity_bytes.saturating_sub(self.free_bytes)
        }

        pub fn free_percent(&self) -> u8 {
            if self.capacity_bytes == 0 {
                return 0;
            }
            ((self.free_bytes as u128 * 100) / self.capacity_bytes as u128) as u8
        }

        pub fn display_name(&self) -> String {
            match self.drive_letter {
                Some(ch) if !self.label.is_empty() => format!("{} ({ch}:)", self.label),
                Some(ch) => format!("({ch}:)"),
                None => self.label.clone(),
            }
        }
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct DiskDevice {
        pub disk_label: String,
        pub disk_type: DiskType,
        pub online_state: DiskOnlineState,
        pub partition_style: PartitionStyle,
        pub total_bytes: u64,
        pub partitions: Vec<PartitionVolume>,
    }

    impl DiskDevice {
        pub fn summary_header(&self) -> String {
            if self.disk_type == DiskType::CdRom {
                format!(
                    "{} ({} {})",
                    self.disk_label,
                    self.disk_type.label(),
                    self.online_state.label()
                )
            } else {
                format!(
                    "{} ({} {} {})",
                    self.disk_label,
                    self.disk_type.label(),
                    format_gib(self.total_bytes),
                    self.online_state.label()
                )
            }
        }

        pub fn allocated_bytes(&self) -> u64 {
            self.partitions.iter().map(|p| p.capacity_bytes).sum()
        }

        pub fn unallocated_bytes(&self) -> u64 {
            self.total_bytes.saturating_sub(self.allocated_bytes())
        }
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct PartitionBarSegment {
        pub title: String,
        pub subtitle: String,
        pub width_px: u32,
        pub color_rgb: u32,
        pub is_unallocated: bool,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct VolumeProperties {
        pub label: String,
        pub drive_letter: Option<char>,
        pub file_system: &'static str,
        pub used_bytes: u64,
        pub free_bytes: u64,
        pub capacity_bytes: u64,
        pub status: String,
        pub cluster_size_bytes: u32,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum DiskMgmtError {
        VolumeNotFound(u32),
        InvalidDriveLetter(char),
        DriveLetterInUse(char),
        CannotChangeSystemVolumeLetter,
    }

    #[derive(Debug, Clone)]
    pub struct DiskManagement {
        pub disks: Vec<DiskDevice>,
    }

    impl DiskManagement {
        /// Default vibeOS/vibeDOS disk topology:
        /// - `Disk 0 (Basic 64.00 GB Online)` -> `C: (NTFS Healthy System)`
        /// - `CD-ROM 0 (D:)`
        pub fn new_vibeos_defaults() -> Self {
            const GIB: u64 = 1024 * 1024 * 1024;
            let disk0_bytes = 64 * GIB;
            let free_bytes = 56 * GIB;
            let cdrom_bytes = 650 * 1024 * 1024;

            let disks = vec![
                DiskDevice {
                    disk_label: "Disk 0".to_string(),
                    disk_type: DiskType::Basic,
                    online_state: DiskOnlineState::Online,
                    partition_style: PartitionStyle::Mbr,
                    total_bytes: disk0_bytes,
                    partitions: vec![PartitionVolume {
                        id: 1,
                        label: "Local Disk".to_string(),
                        drive_letter: Some('C'),
                        file_system: FileSystemKind::Ntfs,
                        is_primary: true,
                        is_active: true,
                        is_system: true,
                        healthy: true,
                        capacity_bytes: disk0_bytes,
                        free_bytes,
                    }],
                },
                DiskDevice {
                    disk_label: "CD-ROM 0".to_string(),
                    disk_type: DiskType::CdRom,
                    online_state: DiskOnlineState::Online,
                    partition_style: PartitionStyle::Mbr,
                    total_bytes: cdrom_bytes,
                    partitions: vec![PartitionVolume {
                        id: 2,
                        label: "VIBEOS_XP".to_string(),
                        drive_letter: Some('D'),
                        file_system: FileSystemKind::Cdfs,
                        is_primary: true,
                        is_active: false,
                        is_system: false,
                        healthy: true,
                        capacity_bytes: cdrom_bytes,
                        free_bytes: 0,
                    }],
                },
            ];

            Self { disks }
        }

        pub fn find_volume(&self, volume_id: u32) -> Option<&PartitionVolume> {
            self.disks
                .iter()
                .flat_map(|d| d.partitions.iter())
                .find(|v| v.id == volume_id)
        }

        fn find_volume_mut(&mut self, volume_id: u32) -> Option<&mut PartitionVolume> {
            self.disks
                .iter_mut()
                .flat_map(|d| d.partitions.iter_mut())
                .find(|v| v.id == volume_id)
        }

        pub fn is_letter_in_use(&self, letter: char) -> bool {
            let upper = letter.to_ascii_uppercase();
            self.disks
                .iter()
                .flat_map(|d| d.partitions.iter())
                .any(|v| v.drive_letter == Some(upper))
        }

        pub fn change_drive_letter(
            &mut self,
            volume_id: u32,
            new_letter: char,
        ) -> Result<(), DiskMgmtError> {
            let upper = new_letter.to_ascii_uppercase();
            if !upper.is_ascii_uppercase() {
                return Err(DiskMgmtError::InvalidDriveLetter(new_letter));
            }
            let Some(vol) = self.find_volume(volume_id) else {
                return Err(DiskMgmtError::VolumeNotFound(volume_id));
            };
            if vol.is_system {
                return Err(DiskMgmtError::CannotChangeSystemVolumeLetter);
            }
            if vol.drive_letter == Some(upper) {
                return Ok(());
            }
            if self.is_letter_in_use(upper) {
                return Err(DiskMgmtError::DriveLetterInUse(upper));
            }
            if let Some(vol_mut) = self.find_volume_mut(volume_id) {
                vol_mut.drive_letter = Some(upper);
            }
            Ok(())
        }

        pub fn rename_volume(&mut self, volume_id: u32, new_label: &str) -> Result<(), DiskMgmtError> {
            let Some(vol) = self.find_volume_mut(volume_id) else {
                return Err(DiskMgmtError::VolumeNotFound(volume_id));
            };
            vol.label = new_label.to_string();
            Ok(())
        }

        pub fn volume_properties(&self, volume_id: u32) -> Option<VolumeProperties> {
            let vol = self.find_volume(volume_id)?;
            let cluster_size_bytes = match vol.file_system {
                FileSystemKind::Ntfs => 4096,
                FileSystemKind::Fat32 => 4096,
                FileSystemKind::Cdfs => 2048,
                FileSystemKind::Raw => 512,
            };
            Some(VolumeProperties {
                label: vol.label.clone(),
                drive_letter: vol.drive_letter,
                file_system: vol.file_system.label(),
                used_bytes: vol.used_bytes(),
                free_bytes: vol.free_bytes,
                capacity_bytes: vol.capacity_bytes,
                status: vol.status_text(),
                cluster_size_bytes,
            })
        }

        /// Compute proportional partition bar graphic segments for a disk row.
        pub fn partition_bar_segments(&self, disk_index: usize, total_width_px: u32) -> Vec<PartitionBarSegment> {
            let Some(disk) = self.disks.get(disk_index) else {
                return Vec::new();
            };
            if disk.total_bytes == 0 || total_width_px == 0 {
                return Vec::new();
            }

            let mut segments = Vec::new();
            let mut used_px = 0u32;

            for part in &disk.partitions {
                let w = ((part.capacity_bytes as u128 * total_width_px as u128)
                    / disk.total_bytes as u128) as u32;
                let w = w.max(1).min(total_width_px.saturating_sub(used_px));
                used_px = used_px.saturating_add(w);
                let color_rgb = if disk.disk_type == DiskType::CdRom {
                    COLOR_CDROM_RGB
                } else if part.is_primary {
                    COLOR_PRIMARY_PARTITION_RGB
                } else {
                    COLOR_LOGICAL_DRIVE_RGB
                };
                segments.push(PartitionBarSegment {
                    title: part.display_name(),
                    subtitle: format!(
                        "{} {} {}",
                        format_gib(part.capacity_bytes),
                        part.file_system.label(),
                        part.status_text()
                    ),
                    width_px: w,
                    color_rgb,
                    is_unallocated: false,
                });
            }

            let unalloc = disk.unallocated_bytes();
            if unalloc > 0 && used_px < total_width_px {
                segments.push(PartitionBarSegment {
                    title: format_gib(unalloc),
                    subtitle: "Unallocated".to_string(),
                    width_px: total_width_px - used_px,
                    color_rgb: COLOR_UNALLOCATED_RGB,
                    is_unallocated: true,
                });
            }

            segments
        }
    }

    pub fn format_gib(bytes: u64) -> String {
        const GIB: u64 = 1024 * 1024 * 1024;
        const MIB: u64 = 1024 * 1024;
        if bytes >= GIB {
            let hundredths = (bytes as u128 * 100) / GIB as u128;
            format!("{}.{:02} GB", hundredths / 100, hundredths % 100)
        } else {
            let mib = bytes / MIB;
            format!("{mib} MB")
        }
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn regedit_hives_menus_status_bar_and_copy_key_name() {
        let mut reg = regedit::RegeditApp::new();
        assert_eq!(reg.root_hives().len(), 5);
        assert_eq!(reg.root_hives()[0].short_name(), "HKCR");
        assert_eq!(reg.root_hives()[1].short_name(), "HKCU");
        assert_eq!(reg.root_hives()[2].short_name(), "HKLM");
        assert_eq!(reg.root_hives()[3].short_name(), "HKU");
        assert_eq!(reg.root_hives()[4].short_name(), "HKCC");

        let menu_titles: Vec<&str> = regedit::MAIN_MENUS.iter().map(|m| m.title).collect();
        assert_eq!(menu_titles, vec!["&File", "&Edit", "&View", "F&avorites", "&Help"]);

        assert_eq!(
            reg.status_bar_text().as_deref(),
            Some("My Computer\\HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion")
        );
        assert!(reg.dispatch_command(regedit::cmd::ID_COPYKEYNAME));
        assert_eq!(
            reg.clipboard_text.as_deref(),
            Some("HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion")
        );

        assert!(reg.add_favorite("WinNT"));
        assert!(reg.select_key("HKEY_CLASSES_ROOT\\.txt"));
        assert!(reg.jump_to_favorite("WinNT"));
        assert_eq!(
            reg.selected_key,
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"
        );
    }

    #[test]
    fn regedit_export_import_reg5_and_find_next() {
        let mut reg = regedit::RegeditApp::new();
        let exported = reg.export_reg5(Some(
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
        ));
        assert!(exported.starts_with("Windows Registry Editor Version 5.00\r\n"));
        assert!(exported.contains("\"ProductName\"=\"Microsoft Windows XP\""));

        let import_payload = concat!(
            "Windows Registry Editor Version 5.00\r\n\r\n",
            "[HKEY_CURRENT_USER\\Software\\VibeTest]\r\n",
            "@=\"DefaultVal\"\r\n",
            "\"Greeting\"=\"Hello \\\"vibeOS\\\"\"\r\n",
            "\"Enabled\"=dword:00000001\r\n",
            "\"Raw\"=hex:de,ad,be,ef\r\n",
            "\"Path\"=hex(2):25,00,54,00,45,00,4d,00,50,00,25,00,00,00\r\n",
        );
        let summary = reg.import_reg5(import_payload).expect("reg5 import");
        assert_eq!(summary.keys_created, 1);
        assert_eq!(summary.values_set, 5);

        let key = reg.get_key("HKEY_CURRENT_USER\\Software\\VibeTest").unwrap();
        assert_eq!(
            key.values.get("Greeting"),
            Some(&regedit::RegValue::Sz("Hello \"vibeOS\"".to_string()))
        );
        assert_eq!(key.values.get("Enabled"), Some(&regedit::RegValue::Dword(1)));
        assert_eq!(
            key.values.get("Path"),
            Some(&regedit::RegValue::ExpandSz("%TEMP%".to_string()))
        );

        // Find (Ctrl+F) and Find Next (F3)
        let first = reg.find(regedit::FindOptions::new("Windows")).unwrap();
        assert!(first.key_path.contains("Windows"));
        let second = reg.find_next().unwrap();
        assert_ne!(first, second);
    }

    #[test]
    fn devmgr_vibeos_hardware_tree_and_property_tabs() {
        let mut dm = devmgr::DeviceManager::new_vibeos_hardware("VIBEOS-PC");
        assert!(!dm.has_wireless_adapter(), "must have zero fake Wi-Fi adapters");

        let by_class = dm.devices_by_class();
        assert_eq!(by_class.len(), 8);
        assert!(dm.find_device("ACPI x64-based PC").is_some());
        assert!(dm.find_device("vibeDOS SVGA II").is_some());
        assert!(dm.find_device("vibeDOS Virtual Ethernet Adapter").is_some());
        assert!(dm.find_device("vibeDOS Virtual IDE Disk").is_some());
        assert!(dm.find_device("vibeDOS High Definition Audio").is_some());

        let svga = dm.find_device("vibeDOS SVGA II").unwrap();
        assert_eq!(svga.general_tab().status_text, devmgr::WORKING_PROPERLY_TEXT);
        assert!(!svga.driver.files.is_empty());
        assert_eq!(svga.resources.conflict_summary(), devmgr::NO_CONFLICTS_TEXT);
        assert!(!svga.resources.entries.is_empty());

        assert!(dm.update_driver("vibeDOS SVGA II", "5.1.2600.2", "12/14/2026"));
        assert_eq!(dm.find_device("vibeDOS SVGA II").unwrap().driver.version, "5.1.2600.2");
        assert!(dm.roll_back_driver("vibeDOS SVGA II"));
        assert_eq!(dm.find_device("vibeDOS SVGA II").unwrap().driver.version, "5.1.2600.1");

        assert!(dm.set_device_usage("vibeDOS High Definition Audio", devmgr::DeviceUsage::Disable));
        assert_eq!(
            dm.find_device("vibeDOS High Definition Audio").unwrap().status,
            devmgr::DeviceStatus::Disabled
        );
    }

    #[test]
    fn services_nt51_table_and_lifecycle_actions() {
        let mut svc = services::ServicesSnapin::new_nt51_defaults();
        assert_eq!(
            services::SERVICE_COLUMNS,
            ["Name", "Description", "Status", "Startup Type", "Log On As"]
        );
        for name in [
            "Eventlog",
            "PlugPlay",
            "RpcSs",
            "Themes",
            "AudioSrv",
            "Dhcp",
            "Dnscache",
            "LanmanWorkstation",
            "Schedule",
            "Spooler",
            "Winmgmt",
        ] {
            assert!(svc.find(name).is_some(), "missing service {name}");
        }

        // Non-stoppable core services reject Stop
        assert!(matches!(
            svc.perform_action("Eventlog", services::ServiceAction::Stop),
            Err(services::ServiceError::CannotStop(_))
        ));

        // Stop, Start, Restart on Spooler
        assert_eq!(
            svc.perform_action("Spooler", services::ServiceAction::Stop),
            Ok(services::ServiceStatus::Stopped)
        );
        assert_eq!(
            svc.perform_action("Spooler", services::ServiceAction::Start),
            Ok(services::ServiceStatus::Started)
        );
        assert_eq!(
            svc.perform_action("Spooler", services::ServiceAction::Restart),
            Ok(services::ServiceStatus::Started)
        );

        // Pause and Resume on LanmanWorkstation
        assert_eq!(
            svc.perform_action("LanmanWorkstation", services::ServiceAction::Pause),
            Ok(services::ServiceStatus::Paused)
        );
        assert_eq!(
            svc.perform_action("LanmanWorkstation", services::ServiceAction::Resume),
            Ok(services::ServiceStatus::Started)
        );

        // Disabled service refuses Start
        svc.perform_action("Themes", services::ServiceAction::Stop).unwrap();
        svc.set_startup_type("Themes", services::StartupType::Disabled).unwrap();
        assert!(matches!(
            svc.perform_action("Themes", services::ServiceAction::Start),
            Err(services::ServiceError::Disabled(_))
        ));
    }

    #[test]
    fn eventvwr_logs_filtering_and_detail_viewer() {
        let mut ev = eventvwr::EventViewer::new_nt51_defaults("VIBEOS-PC");
        assert_eq!(ev.visible_records().len(), 4);

        let detail = ev.format_selected_detail_text().unwrap();
        assert!(detail.contains("Event Type:\tWarning"));
        assert!(detail.contains("Event Source:\tDhcp"));
        assert!(detail.contains("Event ID:\t1003"));
        assert!(detail.contains("0000: 79 00 00 00"));

        ev.data_mode = eventvwr::DataDisplayMode::Words;
        let detail_words = ev.format_selected_detail_text().unwrap();
        assert!(detail_words.contains("0000: 00000079"));

        ev.select_log(eventvwr::EventLogKind::Application);
        assert_eq!(ev.visible_records().len(), 2);
        assert_eq!(ev.selected_record().unwrap().event_type, eventvwr::EventType::Error);

        ev.select_log(eventvwr::EventLogKind::Security);
        assert_eq!(ev.visible_records().len(), 1);
        assert_eq!(ev.selected_record().unwrap().event_id, 528);
    }

    #[test]
    fn diskmgmt_topology_partition_bar_and_drive_letter_changes() {
        let mut dm = diskmgmt::DiskManagement::new_vibeos_defaults();
        assert_eq!(dm.disks[0].summary_header(), "Disk 0 (Basic 64.00 GB Online)");
        assert_eq!(dm.disks[1].summary_header(), "CD-ROM 0 (CD-ROM Online)");

        let props_c = dm.volume_properties(1).unwrap();
        assert_eq!(props_c.drive_letter, Some('C'));
        assert_eq!(props_c.file_system, "NTFS");
        assert_eq!(props_c.status, "Healthy (System)");

        // Cannot change System volume drive letter
        assert_eq!(
            dm.change_drive_letter(1, 'Z'),
            Err(diskmgmt::DiskMgmtError::CannotChangeSystemVolumeLetter)
        );

        // Cannot assign an in-use letter to CD-ROM 0
        assert_eq!(
            dm.change_drive_letter(2, 'C'),
            Err(diskmgmt::DiskMgmtError::DriveLetterInUse('C'))
        );

        // Changing CD-ROM 0 from D: to E: succeeds
        assert_eq!(dm.change_drive_letter(2, 'E'), Ok(()));
        assert_eq!(dm.volume_properties(2).unwrap().drive_letter, Some('E'));

        let bar = dm.partition_bar_segments(0, 600);
        assert_eq!(bar.len(), 1);
        assert_eq!(bar[0].width_px, 600);
        assert_eq!(bar[0].color_rgb, diskmgmt::COLOR_PRIMARY_PARTITION_RGB);
        assert!(bar[0].subtitle.contains("64.00 GB NTFS Healthy (System)"));
    }
}
