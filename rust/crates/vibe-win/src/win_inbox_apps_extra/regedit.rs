//! `regedit.exe`: Windows Registry Editor.
//!
//! Provides a 5-hive registry tree (`HKCR`, `HKCU`, `HKLM`, `HKU`, `HKCC`),
//! key and value CRUD for all standard value types (`REG_SZ`, `REG_DWORD`,
//! `REG_QWORD`, `REG_BINARY`, `REG_EXPAND_SZ`, `REG_MULTI_SZ`), recursive
//! search, `.reg` version 5.00 export and import, and Favorites management.

use std::collections::{BTreeMap, BTreeSet};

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
        let mut app = Self {
            hives,
            selected_path: "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"
                .to_string(),
            favorites: BTreeMap::new(),
            status_bar_visible: true,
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
