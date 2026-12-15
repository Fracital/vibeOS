//! `regedit.exe`: Windows Registry Editor.
//!
//! Provides a 5-hive registry tree (`HKCR`, `HKCU`, `HKLM`, `HKU`, `HKCC`),
//! key and value CRUD for all standard value types (`REG_SZ`, `REG_DWORD`,
//! `REG_QWORD`, `REG_BINARY`, `REG_EXPAND_SZ`, `REG_MULTI_SZ`), recursive
//! search, `.reg` version 5.00 export and import, Favorites management,
//! interactive mouse/keyboard input, and RGBA32 rendering through
//! `crate::ported::text_render`.

use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};
use std::collections::{BTreeMap, BTreeSet};

/// Default profile identity displayed in Registry Editor.
pub const REGEDIT_OWNER_NAME: &str = "Darcy Reed";
pub const REGEDIT_OWNER_EMAIL: &str = "darcy.reed@vibeos.local";
pub const REGEDIT_USER_PROFILE: &str = r"C:\Users\user";

/// The five standard Windows registry root hives.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum RegistryHive {
    HkeyClassesRoot,
    HkeyCurrentUser,
    HkeyLocalMachine,
    HkeyUsers,
    HkeyCurrentConfig,
}

impl RegistryHive {
    pub const ALL: [RegistryHive; 5] = [
        RegistryHive::HkeyClassesRoot,
        RegistryHive::HkeyCurrentUser,
        RegistryHive::HkeyLocalMachine,
        RegistryHive::HkeyUsers,
        RegistryHive::HkeyCurrentConfig,
    ];

    pub fn full_name(self) -> &'static str {
        match self {
            RegistryHive::HkeyClassesRoot => "HKEY_CLASSES_ROOT",
            RegistryHive::HkeyCurrentUser => "HKEY_CURRENT_USER",
            RegistryHive::HkeyLocalMachine => "HKEY_LOCAL_MACHINE",
            RegistryHive::HkeyUsers => "HKEY_USERS",
            RegistryHive::HkeyCurrentConfig => "HKEY_CURRENT_CONFIG",
        }
    }

    pub fn short_name(self) -> &'static str {
        match self {
            RegistryHive::HkeyClassesRoot => "HKCR",
            RegistryHive::HkeyCurrentUser => "HKCU",
            RegistryHive::HkeyLocalMachine => "HKLM",
            RegistryHive::HkeyUsers => "HKU",
            RegistryHive::HkeyCurrentConfig => "HKCC",
        }
    }

    pub fn parse(input: &str) -> Option<Self> {
        match input.trim().to_ascii_uppercase().as_str() {
            "HKEY_CLASSES_ROOT" | "HKCR" => Some(RegistryHive::HkeyClassesRoot),
            "HKEY_CURRENT_USER" | "HKCU" => Some(RegistryHive::HkeyCurrentUser),
            "HKEY_LOCAL_MACHINE" | "HKLM" => Some(RegistryHive::HkeyLocalMachine),
            "HKEY_USERS" | "HKU" => Some(RegistryHive::HkeyUsers),
            "HKEY_CURRENT_CONFIG" | "HKCC" => Some(RegistryHive::HkeyCurrentConfig),
            _ => None,
        }
    }
}

/// Supported Windows registry value types.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegValue {
    Sz(String),
    ExpandSz(String),
    MultiSz(Vec<String>),
    Dword(u32),
    Qword(u64),
    Binary(Vec<u8>),
}

impl RegValue {
    pub fn type_name(&self) -> &'static str {
        match self {
            RegValue::Sz(_) => "REG_SZ",
            RegValue::ExpandSz(_) => "REG_EXPAND_SZ",
            RegValue::MultiSz(_) => "REG_MULTI_SZ",
            RegValue::Dword(_) => "REG_DWORD",
            RegValue::Qword(_) => "REG_QWORD",
            RegValue::Binary(_) => "REG_BINARY",
        }
    }

    pub fn display_data(&self) -> String {
        match self {
            RegValue::Sz(s) | RegValue::ExpandSz(s) => s.clone(),
            RegValue::MultiSz(items) => items.join(" "),
            RegValue::Dword(v) => format!("0x{:08x} ({})", v, v),
            RegValue::Qword(v) => format!("0x{:016x} ({})", v, v),
            RegValue::Binary(bytes) => {
                if bytes.is_empty() {
                    "(zero-length binary value)".to_string()
                } else {
                    bytes
                        .iter()
                        .map(|b| format!("{:02x}", b))
                        .collect::<Vec<_>>()
                        .join(" ")
                }
            }
        }
    }
}

/// A single node in the registry hierarchy.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RegKeyNode {
    pub subkeys: BTreeMap<String, RegKeyNode>,
    /// Empty string key `""` represents `(Default)`.
    pub values: BTreeMap<String, RegValue>,
}

/// Search options matching the Regedit Find dialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RegFindOptions {
    pub look_at_keys: bool,
    pub look_at_values: bool,
    pub look_at_data: bool,
    pub match_whole_string_only: bool,
    pub case_sensitive: bool,
}

impl Default for RegFindOptions {
    fn default() -> Self {
        Self {
            look_at_keys: true,
            look_at_values: true,
            look_at_data: true,
            match_whole_string_only: false,
            case_sensitive: false,
        }
    }
}

/// Kind of match returned by `RegeditApp::find`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegMatchKind {
    KeyName,
    ValueName(String),
    ValueData(String),
}

/// A single search hit in the registry tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegFindMatch {
    pub full_path: String,
    pub kind: RegMatchKind,
}

/// Registry Editor error type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegeditError {
    InvalidPath(String),
    KeyNotFound(String),
    ValueNotFound(String),
    InvalidRegFile(String),
}

/// In-memory `regedit.exe` application state.
#[derive(Debug, Clone)]
pub struct RegeditApp {
    hives: BTreeMap<RegistryHive, RegKeyNode>,
    pub selected_path: String,
    favorites: BTreeMap<String, String>,
    pub status_bar_visible: bool,
    pub owner_name: String,
    pub owner_email: String,
    pub user_profile: String,
    pub expanded_paths: BTreeSet<String>,
    pub selected_value_index: usize,
    pub search_query: String,
    pub last_find_hits: Vec<RegFindMatch>,
    pub last_find_index: usize,
    pub status_message: String,
    new_value_counter: u32,
}

impl Default for RegeditApp {
    fn default() -> Self {
        Self::new()
    }
}

impl RegeditApp {
    pub fn new() -> Self {
        let mut hives = BTreeMap::new();
        for hive in RegistryHive::ALL {
            hives.insert(hive, RegKeyNode::default());
        }
        let mut expanded_paths = BTreeSet::new();
        expanded_paths.insert("HKEY_LOCAL_MACHINE".to_string());
        expanded_paths.insert("HKEY_LOCAL_MACHINE\\SOFTWARE".to_string());
        expanded_paths.insert("HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft".to_string());
        expanded_paths.insert("HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT".to_string());

        let mut app = Self {
            hives,
            selected_path: "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"
                .to_string(),
            favorites: BTreeMap::new(),
            status_bar_visible: true,
            owner_name: REGEDIT_OWNER_NAME.to_string(),
            owner_email: REGEDIT_OWNER_EMAIL.to_string(),
            user_profile: REGEDIT_USER_PROFILE.to_string(),
            expanded_paths,
            selected_value_index: 0,
            search_query: String::new(),
            last_find_hits: Vec::new(),
            last_find_index: 0,
            status_message: "Ready".to_string(),
            new_value_counter: 1,
        };
        app.populate_default_keys();
        app
    }

    fn populate_default_keys(&mut self) {
        let _ = self.set_value(
            "HKEY_CLASSES_ROOT\\.txt",
            "",
            RegValue::Sz("txtfile".to_string()),
        );
        let _ = self.set_value(
            "HKEY_CLASSES_ROOT\\.txt",
            "Content Type",
            RegValue::Sz("text/plain".to_string()),
        );
        let _ = self.set_value(
            "HKEY_CURRENT_USER\\Control Panel\\Desktop",
            "Wallpaper",
            RegValue::Sz("C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg".to_string()),
        );
        let _ = self.set_value(
            "HKEY_CURRENT_USER\\Environment",
            "TEMP",
            RegValue::ExpandSz("%USERPROFILE%\\AppData\\Local\\Temp".to_string()),
        );
        let _ = self.set_value(
            "HKEY_CURRENT_USER\\Volatile Environment",
            "USERPROFILE",
            RegValue::Sz(REGEDIT_USER_PROFILE.to_string()),
        );
        let _ = self.set_value(
            "HKEY_CURRENT_USER\\Volatile Environment",
            "EMAIL",
            RegValue::Sz(REGEDIT_OWNER_EMAIL.to_string()),
        );
        let _ = self.set_value(
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
            "ProductName",
            RegValue::Sz("Windows 10 Pro".to_string()),
        );
        let _ = self.set_value(
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
            "CurrentBuild",
            RegValue::Sz("19045".to_string()),
        );
        let _ = self.set_value(
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
            "RegisteredOwner",
            RegValue::Sz("Darcy Reed".to_string()),
        );
        let _ = self.set_value(
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon",
            "DefaultUserName",
            RegValue::Sz("user".to_string()),
        );
        let _ = self.set_value(
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon",
            "DisplayName",
            RegValue::Sz("Darcy Reed".to_string()),
        );
        let _ = self.set_value(
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AccountPicture\\Users\\S-1-5-21-1001",
            "DisplayName",
            RegValue::Sz("Darcy Reed".to_string()),
        );
        let _ = self.set_value(
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AccountPicture\\Users\\S-1-5-21-1001",
            "Image96",
            RegValue::Sz("C:\\ProgramData\\Microsoft\\User Account Pictures\\user.png".to_string()),
        );
        let _ = self.set_value(
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AccountPicture\\Users\\S-1-5-21-1001",
            "SourceAssetUrl",
            RegValue::Sz("/electron-apps/claude/avatar.png".to_string()),
        );
        let _ = self.set_value(
            "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager",
            "BootExecute",
            RegValue::MultiSz(vec!["autocheck autochk *".to_string()]),
        );
        let _ = self.set_value(
            "HKEY_USERS\\.DEFAULT\\Control Panel\\Colors",
            "Background",
            RegValue::Sz("0 78 152".to_string()),
        );
        let _ = self.set_value(
            "HKEY_CURRENT_CONFIG\\System\\CurrentControlSet\\Control\\VIDEO",
            "DefaultSettings.BitsPerPel",
            RegValue::Dword(32),
        );
    }

    fn parse_path(full_path: &str) -> Result<(RegistryHive, Vec<String>), RegeditError> {
        let trimmed = full_path.trim().trim_matches('\\');
        if trimmed.is_empty() {
            return Err(RegeditError::InvalidPath(full_path.to_string()));
        }
        let mut parts = trimmed.split('\\').filter(|s| !s.is_empty());
        let hive_str = parts
            .next()
            .ok_or_else(|| RegeditError::InvalidPath(full_path.to_string()))?;
        let hive = RegistryHive::parse(hive_str)
            .ok_or_else(|| RegeditError::InvalidPath(full_path.to_string()))?;
        let subkeys: Vec<String> = parts.map(|s| s.to_string()).collect();
        Ok((hive, subkeys))
    }

    fn canonical_path(hive: RegistryHive, subkeys: &[String]) -> String {
        if subkeys.is_empty() {
            hive.full_name().to_string()
        } else {
            format!("{}\\{}", hive.full_name(), subkeys.join("\\"))
        }
    }

    /// Creates a key and any missing intermediate parent keys.
    pub fn create_key(&mut self, full_path: &str) -> Result<String, RegeditError> {
        let (hive, subkeys) = Self::parse_path(full_path)?;
        let mut node = self
            .hives
            .get_mut(&hive)
            .ok_or_else(|| RegeditError::KeyNotFound(full_path.to_string()))?;
        for part in &subkeys {
            node = node.subkeys.entry(part.clone()).or_default();
        }
        Ok(Self::canonical_path(hive, &subkeys))
    }

    /// Deletes a key and all of its subkeys. Root hives cannot be deleted.
    pub fn delete_key(&mut self, full_path: &str) -> Result<(), RegeditError> {
        let (hive, subkeys) = Self::parse_path(full_path)?;
        if subkeys.is_empty() {
            return Err(RegeditError::InvalidPath(
                "Cannot delete a root registry hive".to_string(),
            ));
        }
        let mut node = self
            .hives
            .get_mut(&hive)
            .ok_or_else(|| RegeditError::KeyNotFound(full_path.to_string()))?;
        for part in &subkeys[..subkeys.len() - 1] {
            node = node
                .subkeys
                .get_mut(part)
                .ok_or_else(|| RegeditError::KeyNotFound(full_path.to_string()))?;
        }
        let leaf = &subkeys[subkeys.len() - 1];
        if node.subkeys.remove(leaf).is_none() {
            return Err(RegeditError::KeyNotFound(full_path.to_string()));
        }
        Ok(())
    }

    /// Returns a reference to a key node if it exists.
    pub fn get_key(&self, full_path: &str) -> Result<&RegKeyNode, RegeditError> {
        let (hive, subkeys) = Self::parse_path(full_path)?;
        let mut node = self
            .hives
            .get(&hive)
            .ok_or_else(|| RegeditError::KeyNotFound(full_path.to_string()))?;
        for part in &subkeys {
            node = node
                .subkeys
                .get(part)
                .ok_or_else(|| RegeditError::KeyNotFound(full_path.to_string()))?;
        }
        Ok(node)
    }

    /// Lists direct subkey names under `full_path`.
    pub fn list_subkeys(&self, full_path: &str) -> Result<Vec<String>, RegeditError> {
        let node = self.get_key(full_path)?;
        Ok(node.subkeys.keys().cloned().collect())
    }

    /// Creates the key path if missing and sets the named value.
    pub fn set_value(
        &mut self,
        full_path: &str,
        value_name: &str,
        value: RegValue,
    ) -> Result<(), RegeditError> {
        let (hive, subkeys) = Self::parse_path(full_path)?;
        let mut node = self
            .hives
            .get_mut(&hive)
            .ok_or_else(|| RegeditError::KeyNotFound(full_path.to_string()))?;
        for part in &subkeys {
            node = node.subkeys.entry(part.clone()).or_default();
        }
        node.values.insert(value_name.to_string(), value);
        Ok(())
    }

    /// Reads a value by key path and value name (`""` for `(Default)`).
    pub fn get_value(&self, full_path: &str, value_name: &str) -> Result<&RegValue, RegeditError> {
        let node = self.get_key(full_path)?;
        node.values
            .get(value_name)
            .ok_or_else(|| RegeditError::ValueNotFound(value_name.to_string()))
    }

    /// Deletes a value from an existing key.
    pub fn delete_value(&mut self, full_path: &str, value_name: &str) -> Result<(), RegeditError> {
        let (hive, subkeys) = Self::parse_path(full_path)?;
        let mut node = self
            .hives
            .get_mut(&hive)
            .ok_or_else(|| RegeditError::KeyNotFound(full_path.to_string()))?;
        for part in &subkeys {
            node = node
                .subkeys
                .get_mut(part)
                .ok_or_else(|| RegeditError::KeyNotFound(full_path.to_string()))?;
        }
        if node.values.remove(value_name).is_none() {
            return Err(RegeditError::ValueNotFound(value_name.to_string()));
        }
        Ok(())
    }

    /// Adds or updates a favorite pointing to `full_path`.
    pub fn add_favorite(&mut self, name: &str, full_path: &str) -> Result<(), RegeditError> {
        let (hive, subkeys) = Self::parse_path(full_path)?;
        let canonical = Self::canonical_path(hive, &subkeys);
        self.favorites.insert(name.to_string(), canonical);
        Ok(())
    }

    /// Removes a favorite by name.
    pub fn remove_favorite(&mut self, name: &str) -> bool {
        self.favorites.remove(name).is_some()
    }

    /// Lists all favorites as `(name, full_path)` pairs.
    pub fn list_favorites(&self) -> Vec<(String, String)> {
        self.favorites
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect()
    }

    /// Jumps `selected_path` to a saved favorite if present and existing.
    pub fn jump_to_favorite(&mut self, name: &str) -> Result<String, RegeditError> {
        let target = self
            .favorites
            .get(name)
            .cloned()
            .ok_or_else(|| RegeditError::KeyNotFound(name.to_string()))?;
        let _ = self.get_key(&target)?;
        self.selected_path = target.clone();
        Ok(target)
    }

    /// Searches across all 5 hives using the given `RegFindOptions`.
    pub fn find(&self, query: &str, opts: RegFindOptions) -> Vec<RegFindMatch> {
        let mut matches = Vec::new();
        if query.is_empty() {
            return matches;
        }
        for (hive, node) in &self.hives {
            Self::find_recursive(hive.full_name(), hive.full_name(), node, query, opts, &mut matches);
        }
        matches
    }

    fn text_matches(haystack: &str, needle: &str, opts: RegFindOptions) -> bool {
        if opts.case_sensitive {
            if opts.match_whole_string_only {
                haystack == needle
            } else {
                haystack.contains(needle)
            }
        } else {
            let h = haystack.to_ascii_lowercase();
            let n = needle.to_ascii_lowercase();
            if opts.match_whole_string_only {
                h == n
            } else {
                h.contains(&n)
            }
        }
    }

    fn find_recursive(
        key_name: &str,
        full_path: &str,
        node: &RegKeyNode,
        query: &str,
        opts: RegFindOptions,
        out: &mut Vec<RegFindMatch>,
    ) {
        if opts.look_at_keys && Self::text_matches(key_name, query, opts) {
            out.push(RegFindMatch {
                full_path: full_path.to_string(),
                kind: RegMatchKind::KeyName,
            });
        }
        for (vname, val) in &node.values {
            if opts.look_at_values && Self::text_matches(vname, query, opts) {
                out.push(RegFindMatch {
                    full_path: full_path.to_string(),
                    kind: RegMatchKind::ValueName(vname.clone()),
                });
            }
            if opts.look_at_data {
                let data_str = val.display_data();
                if Self::text_matches(&data_str, query, opts) {
                    out.push(RegFindMatch {
                        full_path: full_path.to_string(),
                        kind: RegMatchKind::ValueData(vname.clone()),
                    });
                }
            }
        }
        for (sub_name, sub_node) in &node.subkeys {
            let child_path = format!("{}\\{}", full_path, sub_name);
            Self::find_recursive(sub_name, &child_path, sub_node, query, opts, out);
        }
    }

    /// Exports a registry branch (or all hives if `root_path` is `None`) in `.reg` v5.00 format.
    pub fn export_reg_v5(&self, root_path: Option<&str>) -> Result<String, RegeditError> {
        let mut out = String::from("Windows Registry Editor Version 5.00\r\n");
        if let Some(path) = root_path {
            let (hive, subkeys) = Self::parse_path(path)?;
            let canonical = Self::canonical_path(hive, &subkeys);
            let node = self.get_key(&canonical)?;
            Self::export_node(&canonical, node, &mut out);
        } else {
            for (hive, node) in &self.hives {
                Self::export_node(hive.full_name(), node, &mut out);
            }
        }
        Ok(out)
    }

    fn export_node(full_path: &str, node: &RegKeyNode, out: &mut String) {
        out.push_str("\r\n[");
        out.push_str(full_path);
        out.push_str("]\r\n");
        for (name, val) in &node.values {
            if name.is_empty() {
                out.push('@');
            } else {
                out.push('"');
                out.push_str(&escape_reg_string(name));
                out.push('"');
            }
            out.push('=');
            out.push_str(&format_reg_v5_value(val));
            out.push_str("\r\n");
        }
        for (sub_name, sub_node) in &node.subkeys {
            let child_path = format!("{}\\{}", full_path, sub_name);
            Self::export_node(&child_path, sub_node, out);
        }
    }

    /// Imports a `.reg` v5.00 text document, returning the number of keys/values applied.
    pub fn import_reg_v5(&mut self, text: &str) -> Result<usize, RegeditError> {
        let joined = unfold_reg_continuations(text);
        let mut lines = joined.lines().map(|l| l.trim()).filter(|l| !l.is_empty() && !l.starts_with(';'));

        let header = lines
            .next()
            .ok_or_else(|| RegeditError::InvalidRegFile("Empty .reg file".to_string()))?;
        if !header.starts_with("Windows Registry Editor Version 5.00") && header != "REGEDIT4" {
            return Err(RegeditError::InvalidRegFile(format!(
                "Unsupported .reg header: {}",
                header
            )));
        }

        let mut current_key: Option<String> = None;
        let mut applied = 0usize;
        let mut seen_keys = BTreeSet::new();

        for line in lines {
            if line.starts_with('[') && line.ends_with(']') {
                let inner = &line[1..line.len() - 1];
                if let Some(del_path) = inner.strip_prefix('-') {
                    let _ = self.delete_key(del_path);
                    current_key = None;
                    applied += 1;
                } else {
                    let canonical = self.create_key(inner)?;
                    if seen_keys.insert(canonical.clone()) {
                        applied += 1;
                    }
                    current_key = Some(canonical);
                }
                continue;
            }

            let Some(ref key_path) = current_key else {
                return Err(RegeditError::InvalidRegFile(format!(
                    "Value encountered before any [Key] header: {}",
                    line
                )));
            };

            let (name, raw_val) = parse_reg_value_assignment(line)?;
            if raw_val == "-" {
                let _ = self.delete_value(key_path, &name);
                applied += 1;
            } else {
                let val = parse_reg_v5_value(raw_val)?;
                self.set_value(key_path, &name, val)?;
                applied += 1;
            }
        }
        Ok(applied)
    }

    /// Returns visible tree rows as `(full_path, label, depth, has_children, is_expanded)`.
    pub fn visible_tree_rows(&self) -> Vec<(String, String, usize, bool, bool)> {
        let mut rows = Vec::new();
        for hive in RegistryHive::ALL {
            if let Some(root) = self.hives.get(&hive) {
                let path = hive.full_name().to_string();
                let has_children = !root.subkeys.is_empty();
                let is_expanded = self.expanded_paths.contains(&path);
                rows.push((path.clone(), path.clone(), 0, has_children, is_expanded));
                if is_expanded {
                    self.collect_visible_subkeys(&path, root, 1, &mut rows);
                }
            }
        }
        rows
    }

    fn collect_visible_subkeys(
        &self,
        parent_path: &str,
        node: &RegKeyNode,
        depth: usize,
        out: &mut Vec<(String, String, usize, bool, bool)>,
    ) {
        for (name, child) in &node.subkeys {
            let full_path = format!("{}\\{}", parent_path, name);
            let has_children = !child.subkeys.is_empty();
            let is_expanded = self.expanded_paths.contains(&full_path);
            out.push((
                full_path.clone(),
                name.clone(),
                depth,
                has_children,
                is_expanded,
            ));
            if is_expanded {
                self.collect_visible_subkeys(&full_path, child, depth + 1, out);
            }
        }
    }

    fn expand_ancestors(&mut self, full_path: &str) {
        let parts: Vec<&str> = full_path.split('\\').collect();
        let mut cur = String::new();
        for (idx, part) in parts.iter().enumerate() {
            if idx == 0 {
                cur.push_str(part);
            } else {
                cur.push('\\');
                cur.push_str(part);
            }
            if idx + 1 < parts.len() {
                self.expanded_paths.insert(cur.clone());
            }
        }
    }

    fn selected_values_list(&self) -> Vec<(String, String, String)> {
        let mut items = Vec::new();
        if let Ok(node) = self.get_key(&self.selected_path) {
            if !node.values.contains_key("") {
                items.push((
                    "(Default)".to_string(),
                    "REG_SZ".to_string(),
                    "(value not set)".to_string(),
                ));
            }
            for (name, val) in &node.values {
                let disp_name = if name.is_empty() {
                    "(Default)".to_string()
                } else {
                    name.clone()
                };
                items.push((
                    disp_name,
                    val.type_name().to_string(),
                    val.display_data(),
                ));
            }
        }
        items
    }

    /// Runs `find` with the current `search_query` and jumps to the first match if found.
    pub fn run_search(&mut self) -> bool {
        if self.search_query.is_empty() {
            self.status_message = "Enter a search query first.".to_string();
            return false;
        }
        let hits = self.find(&self.search_query, RegFindOptions::default());
        self.last_find_hits = hits;
        self.last_find_index = 0;
        if let Some(first) = self.last_find_hits.first().cloned() {
            self.expand_ancestors(&first.full_path);
            self.selected_path = first.full_path;
            self.selected_value_index = 0;
            self.status_message = format!(
                "Found {} match(es) for '{}'.",
                self.last_find_hits.len(),
                self.search_query
            );
            true
        } else {
            self.status_message = format!("No matches for '{}'.", self.search_query);
            true
        }
    }

    /// Handles a mouse click at `(x, y)` inside a `width x height` viewport.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let w = width.max(620) as i32;
        let h = height.max(400) as i32;

        // Toolbar / search row at y = 40..66
        if (40..66).contains(&y) {
            let status_btn_x = w - 82;
            let dword_btn_x = status_btn_x - 86;
            let find_btn_x = dword_btn_x - 62;
            if (find_btn_x..find_btn_x + 56).contains(&x) {
                return self.run_search();
            }
            if (dword_btn_x..dword_btn_x + 80).contains(&x) {
                let val_name = format!("New Value #{}", self.new_value_counter);
                self.new_value_counter += 1;
                let path = self.selected_path.clone();
                if self.set_value(&path, &val_name, RegValue::Dword(0)).is_ok() {
                    self.status_message = format!("Created REG_DWORD '{}'.", val_name);
                    return true;
                }
            }
            if (status_btn_x..status_btn_x + 70).contains(&x) {
                self.status_bar_visible = !self.status_bar_visible;
                self.status_message = if self.status_bar_visible {
                    "Status bar shown".to_string()
                } else {
                    "Status bar hidden".to_string()
                };
                return true;
            }
        }

        let pane_y = 74;
        let bottom_reserved = if self.status_bar_visible { 22 } else { 4 };
        let pane_h = (h - pane_y - bottom_reserved).max(160);
        let split_x = (w * 42) / 100;

        // Left tree pane
        if (8..split_x - 2).contains(&x) && (pane_y..pane_y + pane_h).contains(&y) {
            let row_h = 22;
            let row_idx = ((y - (pane_y + 4)) / row_h) as usize;
            let rows = self.visible_tree_rows();
            if let Some((path, _label, depth, has_children, is_expanded)) = rows.get(row_idx) {
                let indent_x = 12 + (*depth as i32) * 14;
                if *has_children && (indent_x..indent_x + 18).contains(&x) {
                    if *is_expanded {
                        self.expanded_paths.remove(path);
                        self.status_message = format!("Collapsed {}", path);
                    } else {
                        self.expanded_paths.insert(path.clone());
                        self.status_message = format!("Expanded {}", path);
                    }
                    return true;
                }
                self.selected_path = path.clone();
                self.selected_value_index = 0;
                self.status_message = format!("Selected {}", path);
                return true;
            }
        }

        // Right values pane
        if (split_x + 4..w - 8).contains(&x) && (pane_y + 24..pane_y + pane_h).contains(&y) {
            let row_h = 22;
            let idx = ((y - (pane_y + 24)) / row_h) as usize;
            let values = self.selected_values_list();
            if idx < values.len() {
                self.selected_value_index = idx;
                self.status_message = format!("Value: {} ({})", values[idx].0, values[idx].1);
                return true;
            }
        }

        false
    }

    /// Handles a Win32 virtual key press (`VK_*`).
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        let rows = self.visible_tree_rows();
        let cur_pos = rows
            .iter()
            .position(|(p, _, _, _, _)| p == &self.selected_path);
        match vk {
            // VK_UP
            0x26 => {
                if let Some(pos) = cur_pos {
                    if pos > 0 {
                        self.selected_path = rows[pos - 1].0.clone();
                        self.selected_value_index = 0;
                        self.status_message = format!("Selected {}", self.selected_path);
                        return true;
                    }
                }
                false
            }
            // VK_DOWN
            0x28 => {
                if let Some(pos) = cur_pos {
                    if pos + 1 < rows.len() {
                        self.selected_path = rows[pos + 1].0.clone();
                        self.selected_value_index = 0;
                        self.status_message = format!("Selected {}", self.selected_path);
                        return true;
                    }
                }
                false
            }
            // VK_RIGHT: expand current node
            0x27 => {
                if let Some(pos) = cur_pos {
                    let (ref path, _, _, has_children, is_expanded) = rows[pos];
                    if has_children && !is_expanded {
                        self.expanded_paths.insert(path.clone());
                        self.status_message = format!("Expanded {}", path);
                        return true;
                    }
                }
                false
            }
            // VK_LEFT: collapse current node or move to parent
            0x25 => {
                if let Some(pos) = cur_pos {
                    let (ref path, _, _, _, is_expanded) = rows[pos];
                    if is_expanded {
                        self.expanded_paths.remove(path);
                        self.status_message = format!("Collapsed {}", path);
                        return true;
                    }
                }
                if let Some(slash) = self.selected_path.rfind('\\') {
                    self.selected_path.truncate(slash);
                    self.selected_value_index = 0;
                    self.status_message = format!("Selected {}", self.selected_path);
                    return true;
                }
                false
            }
            // VK_TAB: cycle selected value row
            0x09 => {
                let values = self.selected_values_list();
                if values.is_empty() {
                    return false;
                }
                self.selected_value_index = (self.selected_value_index + 1) % values.len();
                self.status_message = format!(
                    "Value: {} ({})",
                    values[self.selected_value_index].0, values[self.selected_value_index].1
                );
                true
            }
            // VK_BACK: delete char from search query
            0x08 => {
                if self.search_query.pop().is_some() {
                    self.status_message = format!("Search: {}", self.search_query);
                    true
                } else {
                    false
                }
            }
            // VK_RETURN: run search if query non-empty, else toggle expand
            0x0D => {
                if !self.search_query.is_empty() {
                    self.run_search()
                } else if let Some(pos) = cur_pos {
                    let (ref path, _, _, has_children, is_expanded) = rows[pos];
                    if has_children {
                        if is_expanded {
                            self.expanded_paths.remove(path);
                        } else {
                            self.expanded_paths.insert(path.clone());
                        }
                        return true;
                    }
                    false
                } else {
                    false
                }
            }
            // VK_F3: jump to next search hit
            0x72 => {
                if self.last_find_hits.is_empty() {
                    return false;
                }
                self.last_find_index = (self.last_find_index + 1) % self.last_find_hits.len();
                let hit = self.last_find_hits[self.last_find_index].clone();
                self.expand_ancestors(&hit.full_path);
                self.selected_path = hit.full_path;
                self.selected_value_index = 0;
                self.status_message = format!(
                    "Match {}/{}",
                    self.last_find_index + 1,
                    self.last_find_hits.len()
                );
                true
            }
            _ => false,
        }
    }

    /// Handles a printable Unicode character input (`WM_CHAR`) for the search bar.
    pub fn handle_char(&mut self, ch: char) -> bool {
        if ch.is_control() {
            return false;
        }
        self.search_query.push(ch);
        self.status_message = format!("Search: {}", self.search_query);
        true
    }

    /// Renders Registry Editor (`regedit.exe`) to RGBA32 using host TrueType text rendering.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(620) as usize;
        let h = height.max(400) as usize;
        let mut buf = vec![0u8; w * h * 4];
        let wi = w as i32;
        let hi = h as i32;

        let bg = [0xF0, 0xF0, 0xF0, 0xFF];
        let surface = [0xFF, 0xFF, 0xFF, 0xFF];
        let border = [0xB4, 0xB4, 0xB4, 0xFF];
        let accent = [0x00, 0x67, 0xC0, 0xFF];
        let select_bg = [0xD6, 0xEA, 0xFA, 0xFF];
        let fg = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted = [0x58, 0x58, 0x58, 0xFF];

        fill_rect(&mut buf, w, 0, 0, wi, hi, bg);

        // Header banner
        fill_rect(&mut buf, w, 0, 0, wi, 36, surface);
        fill_rect(&mut buf, w, 0, 35, wi, 1, border);
        draw_text_rgba32(
            &mut buf,
            w,
            14,
            9,
            "Registry Editor",
            fg,
            TextStyle::bold(13.0),
            180,
        );
        let identity = format!(
            "{} | {} | {}",
            self.owner_name, self.owner_email, self.user_profile
        );
        draw_text_rgba32(
            &mut buf,
            w,
            175,
            11,
            &identity,
            muted,
            TextStyle::regular(10.0),
            wi - 12,
        );

        // Address + Search + action buttons bar (y = 40..66)
        let status_btn_x = wi - 82;
        let dword_btn_x = status_btn_x - 86;
        let find_btn_x = dword_btn_x - 62;
        let search_w = 110;
        let search_x = find_btn_x - search_w - 6;
        let addr_w = (search_x - 16).max(120);

        fill_rect(&mut buf, w, 8, 40, addr_w, 26, surface);
        stroke_rect(&mut buf, w, 8, 40, addr_w, 26, border);
        let addr_text = format!("Computer\\{}", self.selected_path);
        draw_text_rgba32(
            &mut buf,
            w,
            14,
            46,
            &addr_text,
            fg,
            TextStyle::regular(10.0),
            8 + addr_w - 4,
        );

        fill_rect(&mut buf, w, search_x, 40, search_w, 26, surface);
        stroke_rect(&mut buf, w, search_x, 40, search_w, 26, border);
        let search_disp = if self.search_query.is_empty() {
            "Find..."
        } else {
            &self.search_query
        };
        let search_fg = if self.search_query.is_empty() {
            muted
        } else {
            fg
        };
        draw_text_rgba32(
            &mut buf,
            w,
            search_x + 6,
            46,
            search_disp,
            search_fg,
            TextStyle::regular(10.0),
            search_x + search_w - 4,
        );

        draw_button(&mut buf, w, find_btn_x, 40, 56, 26, "Find", fg);
        draw_button(&mut buf, w, dword_btn_x, 40, 80, 26, "New DWORD", fg);
        draw_button(&mut buf, w, status_btn_x, 40, 70, 26, "Status", fg);

        // Split pane geometry
        let pane_y = 74;
        let bottom_reserved = if self.status_bar_visible { 22 } else { 4 };
        let pane_h = (hi - pane_y - bottom_reserved).max(160);
        let split_x = (wi * 42) / 100;

        // Left tree pane
        fill_rect(&mut buf, w, 8, pane_y, split_x - 10, pane_h, surface);
        stroke_rect(&mut buf, w, 8, pane_y, split_x - 10, pane_h, border);
        let rows = self.visible_tree_rows();
        let row_h = 22;
        for (idx, (path, label, depth, has_children, is_expanded)) in rows.iter().enumerate() {
            let ry = pane_y + 4 + (idx as i32) * row_h;
            if ry + row_h > pane_y + pane_h - 2 {
                break;
            }
            let selected = path == &self.selected_path;
            if selected {
                fill_rect(&mut buf, w, 9, ry, split_x - 12, row_h, select_bg);
            }
            let indent_x = 12 + (*depth as i32) * 14;
            if *has_children {
                let glyph = if *is_expanded { "[-]" } else { "[+]" };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    indent_x,
                    ry + 4,
                    glyph,
                    accent,
                    TextStyle::bold(9.5),
                    indent_x + 22,
                );
            }
            let text_style = if selected {
                TextStyle::bold(10.5)
            } else {
                TextStyle::regular(10.5)
            };
            draw_text_rgba32(
                &mut buf,
                w,
                indent_x + 22,
                ry + 4,
                label,
                fg,
                text_style,
                split_x - 6,
            );
        }

        // Right values pane
        let right_x = split_x + 4;
        let right_w = (wi - right_x - 8).max(160);
        fill_rect(&mut buf, w, right_x, pane_y, right_w, pane_h, surface);
        stroke_rect(&mut buf, w, right_x, pane_y, right_w, pane_h, border);

        // Column headers
        fill_rect(&mut buf, w, right_x + 1, pane_y + 1, right_w - 2, 22, [0xF3, 0xF3, 0xF3, 0xFF]);
        fill_rect(&mut buf, w, right_x + 1, pane_y + 22, right_w - 2, 1, border);
        let col_name = right_x + 8;
        let col_type = right_x + (right_w * 36) / 100;
        let col_data = right_x + (right_w * 60) / 100;
        draw_text_rgba32(&mut buf, w, col_name, pane_y + 5, "Name", fg, TextStyle::bold(10.0), col_type - 4);
        draw_text_rgba32(&mut buf, w, col_type, pane_y + 5, "Type", fg, TextStyle::bold(10.0), col_data - 4);
        draw_text_rgba32(&mut buf, w, col_data, pane_y + 5, "Data", fg, TextStyle::bold(10.0), right_x + right_w - 6);

        let values = self.selected_values_list();
        for (idx, (vname, vtype, vdata)) in values.iter().enumerate() {
            let ry = pane_y + 24 + (idx as i32) * row_h;
            if ry + row_h > pane_y + pane_h - 2 {
                break;
            }
            if idx == self.selected_value_index {
                fill_rect(&mut buf, w, right_x + 1, ry, right_w - 2, row_h, select_bg);
            }
            draw_text_rgba32(&mut buf, w, col_name, ry + 4, vname, fg, TextStyle::regular(10.0), col_type - 4);
            draw_text_rgba32(&mut buf, w, col_type, ry + 4, vtype, muted, TextStyle::regular(10.0), col_data - 4);
            draw_text_rgba32(&mut buf, w, col_data, ry + 4, vdata, fg, TextStyle::regular(10.0), right_x + right_w - 6);
        }

        // Optional status bar
        if self.status_bar_visible {
            fill_rect(&mut buf, w, 0, hi - 20, wi, 20, [0xE4, 0xE4, 0xE4, 0xFF]);
            let status_line = format!("Computer\\{} | {}", self.selected_path, self.status_message);
            draw_text_rgba32(
                &mut buf,
                w,
                10,
                hi - 16,
                &status_line,
                muted,
                TextStyle::regular(10.0),
                wi - 10,
            );
        }

        buf
    }
}

fn fill_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    if w <= 0 || h <= 0 || stride_px == 0 {
        return;
    }
    let height_px = buf.len() / (stride_px * 4);
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + w).min(stride_px as i32).max(0) as usize;
    let y1 = (y + h).min(height_px as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * stride_px * 4;
        for px in x0..x1 {
            let off = row + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn stroke_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    fill_rect(buf, stride_px, x, y, w, 1, rgba);
    fill_rect(buf, stride_px, x, y + h - 1, w, 1, rgba);
    fill_rect(buf, stride_px, x, y, 1, h, rgba);
    fill_rect(buf, stride_px, x + w - 1, y, 1, h, rgba);
}

fn draw_button(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    fg: [u8; 4],
) {
    fill_rect(buf, stride_px, x, y, w, h, [0xE1, 0xE1, 0xE1, 0xFF]);
    stroke_rect(buf, stride_px, x, y, w, h, [0xAD, 0xAD, 0xAD, 0xFF]);
    let tw = measure_text_px(label, TextStyle::regular(10.0));
    let tx = x + ((w - tw) / 2).max(3);
    draw_text_rgba32(
        buf,
        stride_px,
        tx,
        y + 6,
        label,
        fg,
        TextStyle::regular(10.0),
        x + w - 3,
    );
}

fn escape_reg_string(s: &str) -> String {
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

fn unescape_reg_string(s: &str) -> String {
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

fn utf16le_bytes(s: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    for unit in s.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    bytes
}

fn format_hex_bytes(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect::<Vec<_>>()
        .join(",")
}

fn format_reg_v5_value(val: &RegValue) -> String {
    match val {
        RegValue::Sz(s) => format!("\"{}\"", escape_reg_string(s)),
        RegValue::Dword(v) => format!("dword:{:08x}", v),
        RegValue::Qword(v) => format!("hex(b):{}", format_hex_bytes(&v.to_le_bytes())),
        RegValue::Binary(bytes) => format!("hex:{}", format_hex_bytes(bytes)),
        RegValue::ExpandSz(s) => {
            let mut bytes = utf16le_bytes(s);
            bytes.extend_from_slice(&[0, 0]);
            format!("hex(2):{}", format_hex_bytes(&bytes))
        }
        RegValue::MultiSz(items) => {
            let mut bytes = Vec::new();
            for item in items {
                bytes.extend_from_slice(&utf16le_bytes(item));
                bytes.extend_from_slice(&[0, 0]);
            }
            bytes.extend_from_slice(&[0, 0]);
            format!("hex(7):{}", format_hex_bytes(&bytes))
        }
    }
}

fn unfold_reg_continuations(text: &str) -> String {
    let mut out = String::new();
    let mut current = String::new();
    for raw_line in text.lines() {
        let trimmed = raw_line.trim_end_matches('\r');
        if let Some(prefix) = trimmed.strip_suffix('\\') {
            current.push_str(prefix.trim());
        } else if !current.is_empty() {
            current.push_str(trimmed.trim());
            out.push_str(&current);
            out.push('\n');
            current.clear();
        } else {
            out.push_str(trimmed);
            out.push('\n');
        }
    }
    if !current.is_empty() {
        out.push_str(&current);
        out.push('\n');
    }
    out
}

fn parse_reg_value_assignment(line: &str) -> Result<(String, &str), RegeditError> {
    if let Some(rest) = line.strip_prefix("@=") {
        return Ok((String::new(), rest.trim()));
    }
    if let Some(rest) = line.strip_prefix('"') {
        let mut escaped = false;
        for (idx, ch) in rest.char_indices() {
            if escaped {
                escaped = false;
                continue;
            }
            if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                let raw_name = &rest[..idx];
                let after = rest[idx + 1..].trim_start();
                if let Some(val_part) = after.strip_prefix('=') {
                    return Ok((unescape_reg_string(raw_name), val_part.trim()));
                }
                break;
            }
        }
    }
    Err(RegeditError::InvalidRegFile(format!(
        "Malformed value line: {}",
        line
    )))
}

fn parse_hex_list(hex_str: &str) -> Result<Vec<u8>, RegeditError> {
    let trimmed = hex_str.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for part in trimmed.split(',') {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        let byte = u8::from_str_radix(token, 16)
            .map_err(|_| RegeditError::InvalidRegFile(format!("Invalid hex byte: {}", token)))?;
        out.push(byte);
    }
    Ok(out)
}

fn decode_utf16le_units(bytes: &[u8]) -> Vec<u16> {
    bytes
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect()
}

fn parse_reg_v5_value(raw: &str) -> Result<RegValue, RegeditError> {
    if raw.starts_with('"') && raw.ends_with('"') && raw.len() >= 2 {
        return Ok(RegValue::Sz(unescape_reg_string(&raw[1..raw.len() - 1])));
    }
    if let Some(hex) = raw.strip_prefix("dword:") {
        let val = u32::from_str_radix(hex.trim(), 16)
            .map_err(|_| RegeditError::InvalidRegFile(format!("Invalid dword: {}", raw)))?;
        return Ok(RegValue::Dword(val));
    }
    if let Some(hex) = raw.strip_prefix("hex(b):") {
        let bytes = parse_hex_list(hex)?;
        if bytes.len() != 8 {
            return Err(RegeditError::InvalidRegFile(format!(
                "Expected 8 bytes for QWORD, got {}",
                bytes.len()
            )));
        }
        let mut arr = [0u8; 8];
        arr.copy_from_slice(&bytes);
        return Ok(RegValue::Qword(u64::from_le_bytes(arr)));
    }
    if let Some(hex) = raw.strip_prefix("hex(2):") {
        let bytes = parse_hex_list(hex)?;
        let mut units = decode_utf16le_units(&bytes);
        while units.last() == Some(&0) {
            units.pop();
        }
        return Ok(RegValue::ExpandSz(String::from_utf16_lossy(&units)));
    }
    if let Some(hex) = raw.strip_prefix("hex(7):") {
        let bytes = parse_hex_list(hex)?;
        let units = decode_utf16le_units(&bytes);
        let mut items = Vec::new();
        for slice in units.split(|&u| u == 0) {
            if !slice.is_empty() {
                items.push(String::from_utf16_lossy(slice));
            }
        }
        return Ok(RegValue::MultiSz(items));
    }
    if let Some(hex) = raw.strip_prefix("hex:") {
        return Ok(RegValue::Binary(parse_hex_list(hex)?));
    }
    Err(RegeditError::InvalidRegFile(format!(
        "Unsupported value encoding: {}",
        raw
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn regedit_interactive_mouse_keyboard_identity_and_host_text_renderer() {
        use crate::ported::text_render::install_host_text_renderer;
        use std::cell::Cell;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = RegeditApp::new();
        assert_eq!(app.owner_name, "Darcy Reed");
        assert_eq!(app.owner_email, "darcy.reed@vibeos.local");
        assert_eq!(app.user_profile, r"C:\Users\user");

        let w = 680u32;
        let h = 420u32;
        let fb_initial = app.render_rgba32(w, h);

        // Expand HKEY_CURRENT_USER (row 1) by clicking its [+] glyph at x = 16
        assert!(app.handle_mouse_click(16, 74 + 4 + 22 + 8, w, h));
        assert!(app.expanded_paths.contains("HKEY_CURRENT_USER"));
        let fb_expanded = app.render_rgba32(w, h);
        assert_ne!(fb_initial, fb_expanded);

        // Click New DWORD button to add a value under selected_path
        let status_btn_x = (w as i32) - 82;
        let dword_btn_x = status_btn_x - 86;
        assert!(app.handle_mouse_click(dword_btn_x + 12, 50, w, h));
        let path = app.selected_path.clone();
        assert!(app.get_value(&path, "New Value #1").is_ok());
        let fb_dword = app.render_rgba32(w, h);
        assert_ne!(fb_expanded, fb_dword);

        // Type search query via handle_char and press Enter to jump to match
        for ch in "Wallpaper".chars() {
            assert!(app.handle_char(ch));
        }
        assert!(app.handle_keydown(0x0D));
        assert!(app.selected_path.contains("Desktop"));
        let fb_found = app.render_rgba32(w, h);
        assert_ne!(fb_dword, fb_found);

        // Toggle Status bar off via mouse button
        assert!(app.status_bar_visible);
        assert!(app.handle_mouse_click(status_btn_x + 12, 50, w, h));
        assert!(!app.status_bar_visible);
        let fb_no_status = app.render_rgba32(w, h);
        assert_ne!(fb_found, fb_no_status);

        // Keyboard Tab cycles value row selection
        assert!(app.handle_keydown(0x09));

        // Verify host TrueType text renderer callbacks fire
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
