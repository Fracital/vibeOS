//! `.reg` v4 (`REGEDIT4`) and v5 (`Windows Registry Editor Version 5.00`)
//! parser/serializer and `reg.exe` command-line interface.
//!
//! Supports `QUERY`, `ADD`, `DELETE`, `EXPORT`, and `IMPORT`, all standard
//! registry value types (`REG_SZ`, `REG_DWORD`, `REG_QWORD`, `REG_BINARY`,
//! `REG_EXPAND_SZ`, `REG_MULTI_SZ`, `REG_NONE`), key deletion (`[-HKEY_...]`),
//! and value deletion (`"Name"=-` / `@=-`).

use std::collections::BTreeMap;

/// `.reg` file format version.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegFileFormat {
    /// Windows 9x/NT4 ANSI format (`REGEDIT4`).
    V4Regedit4,
    /// Windows 2000+ UTF-16LE hex string format (`Windows Registry Editor Version 5.00`).
    V5WindowsRegistryEditor,
}

/// Typed Windows Registry value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegValue {
    Sz(String),
    ExpandSz(String),
    MultiSz(Vec<String>),
    Dword(u32),
    Qword(u64),
    Binary(Vec<u8>),
    None(Vec<u8>),
}

impl RegValue {
    /// Returns the Win32 `REG_*` type name string.
    pub const fn type_name(&self) -> &'static str {
        match self {
            RegValue::Sz(_) => "REG_SZ",
            RegValue::ExpandSz(_) => "REG_EXPAND_SZ",
            RegValue::MultiSz(_) => "REG_MULTI_SZ",
            RegValue::Dword(_) => "REG_DWORD",
            RegValue::Qword(_) => "REG_QWORD",
            RegValue::Binary(_) => "REG_BINARY",
            RegValue::None(_) => "REG_NONE",
        }
    }

    /// Formats the value for `REG QUERY` console output.
    pub fn format_for_query(&self) -> String {
        match self {
            RegValue::Sz(s) | RegValue::ExpandSz(s) => s.clone(),
            RegValue::MultiSz(items) => items.join("\\0"),
            RegValue::Dword(v) => format!("0x{:x}", v),
            RegValue::Qword(v) => format!("0x{:x}", v),
            RegValue::Binary(bytes) | RegValue::None(bytes) => {
                let mut out = String::with_capacity(bytes.len() * 2);
                for b in bytes {
                    out.push_str(&format!("{:02X}", b));
                }
                out
            }
        }
    }
}

/// Errors produced by `.reg` parsing or `reg.exe` CLI commands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegError {
    InvalidHeader(String),
    SyntaxError { line: usize, message: String },
    InvalidCommand(String),
    KeyNotFound(String),
    ValueNotFound(String),
    InvalidValueData(String),
}

/// A single mutation described by a `.reg` file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegOperation {
    EnsureKey(String),
    DeleteKey(String),
    SetValue {
        key: String,
        name: String,
        value: RegValue,
    },
    DeleteValue {
        key: String,
        name: String,
    },
}

/// Parsed `.reg` document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegDocument {
    pub format: RegFileFormat,
    pub operations: Vec<RegOperation>,
}

/// Normalizes root hive aliases (such as `HKLM` -> `HKEY_LOCAL_MACHINE`) and strips
/// duplicate or trailing backslashes.
pub fn normalize_key_path(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('\\');
    if trimmed.is_empty() {
        return String::new();
    }
    let mut parts = trimmed.split('\\').filter(|p| !p.is_empty());
    let Some(first) = parts.next() else {
        return String::new();
    };
    let hive = match first.to_ascii_uppercase().as_str() {
        "HKLM" | "HKEY_LOCAL_MACHINE" => "HKEY_LOCAL_MACHINE",
        "HKCU" | "HKEY_CURRENT_USER" => "HKEY_CURRENT_USER",
        "HKCR" | "HKEY_CLASSES_ROOT" => "HKEY_CLASSES_ROOT",
        "HKU" | "HKEY_USERS" => "HKEY_USERS",
        "HKCC" | "HKEY_CURRENT_CONFIG" => "HKEY_CURRENT_CONFIG",
        _ => first,
    };
    let mut out = String::from(hive);
    for seg in parts {
        out.push('\\');
        out.push_str(seg);
    }
    out
}

/// A single stored registry key with case-preserving value names.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RegKeyData {
    /// Original-case key path.
    pub path: String,
    /// Map from lowercase value name -> `(original_name, RegValue)`.
    /// Default value `(Default)` uses key `""`.
    values: BTreeMap<String, (String, RegValue)>,
}

impl RegKeyData {
    /// Returns all `(name, value)` pairs in sorted order.
    pub fn values(&self) -> Vec<(&str, &RegValue)> {
        self.values
            .values()
            .map(|(name, val)| (name.as_str(), val))
            .collect()
    }
}

/// In-memory case-insensitive Windows Registry hive store.
#[derive(Debug, Clone, Default)]
pub struct RegStore {
    /// Lowercase normalized path -> `RegKeyData`.
    keys: BTreeMap<String, RegKeyData>,
}

impl RegStore {
    /// Creates an empty registry store.
    pub fn new() -> Self {
        Self::default()
    }

    /// Creates a key and all of its ancestor keys if they do not exist.
    pub fn create_key(&mut self, path: &str) {
        let norm = normalize_key_path(path);
        if norm.is_empty() {
            return;
        }
        let mut current = String::new();
        for seg in norm.split('\\') {
            if !current.is_empty() {
                current.push('\\');
            }
            current.push_str(seg);
            let lower = current.to_ascii_lowercase();
            self.keys.entry(lower).or_insert_with(|| RegKeyData {
                path: current.clone(),
                values: BTreeMap::new(),
            });
        }
    }

    /// Returns true if `path` exists in the store.
    pub fn key_exists(&self, path: &str) -> bool {
        let lower = normalize_key_path(path).to_ascii_lowercase();
        self.keys.contains_key(&lower)
    }

    /// Returns the stored key data for `path`, if present.
    pub fn get_key(&self, path: &str) -> Option<&RegKeyData> {
        let lower = normalize_key_path(path).to_ascii_lowercase();
        self.keys.get(&lower)
    }

    /// Deletes a key and all of its descendant subkeys. Returns true if anything was removed.
    pub fn delete_key(&mut self, path: &str) -> bool {
        let lower = normalize_key_path(path).to_ascii_lowercase();
        if lower.is_empty() {
            return false;
        }
        let prefix = format!("{}\\", lower);
        let to_remove: Vec<String> = self
            .keys
            .keys()
            .filter(|k| *k == &lower || k.starts_with(&prefix))
            .cloned()
            .collect();
        if to_remove.is_empty() {
            return false;
        }
        for k in to_remove {
            self.keys.remove(&k);
        }
        true
    }

    /// Sets a value on `path`, creating the key hierarchy if necessary.
    /// Pass `""` for the `(Default)` value.
    pub fn set_value(&mut self, path: &str, name: &str, value: RegValue) {
        self.create_key(path);
        let lower = normalize_key_path(path).to_ascii_lowercase();
        if let Some(entry) = self.keys.get_mut(&lower) {
            entry
                .values
                .insert(name.to_ascii_lowercase(), (name.to_string(), value));
        }
    }

    /// Gets a value from `path`. Pass `""` for the `(Default)` value.
    pub fn get_value(&self, path: &str, name: &str) -> Option<&RegValue> {
        let lower = normalize_key_path(path).to_ascii_lowercase();
        let entry = self.keys.get(&lower)?;
        entry
            .values
            .get(&name.to_ascii_lowercase())
            .map(|(_, val)| val)
    }

    /// Deletes a single value from `path`. Returns true if the value existed.
    pub fn delete_value(&mut self, path: &str, name: &str) -> bool {
        let lower = normalize_key_path(path).to_ascii_lowercase();
        if let Some(entry) = self.keys.get_mut(&lower) {
            entry.values.remove(&name.to_ascii_lowercase()).is_some()
        } else {
            false
        }
    }

    /// Deletes all values under `path` while keeping the key itself.
    pub fn delete_all_values(&mut self, path: &str) -> bool {
        let lower = normalize_key_path(path).to_ascii_lowercase();
        if let Some(entry) = self.keys.get_mut(&lower) {
            entry.values.clear();
            true
        } else {
            false
        }
    }

    /// Lists direct child subkey paths under `path`.
    pub fn direct_subkeys(&self, path: &str) -> Vec<&str> {
        let lower = normalize_key_path(path).to_ascii_lowercase();
        let prefix = format!("{}\\", lower);
        self.keys
            .iter()
            .filter_map(|(k, data)| {
                let rest = k.strip_prefix(&prefix)?;
                if !rest.contains('\\') {
                    Some(data.path.as_str())
                } else {
                    None
                }
            })
            .collect()
    }

    /// Lists `path` and all recursive descendant keys in sorted order.
    pub fn subtree_keys(&self, root: Option<&str>) -> Vec<&RegKeyData> {
        match root {
            None => self.keys.values().collect(),
            Some(r) => {
                let lower = normalize_key_path(r).to_ascii_lowercase();
                let prefix = format!("{}\\", lower);
                self.keys
                    .iter()
                    .filter(|(k, _)| *k == &lower || k.starts_with(&prefix))
                    .map(|(_, data)| data)
                    .collect()
            }
        }
    }

    /// Applies all operations from a parsed [`RegDocument`].
    pub fn apply_document(&mut self, doc: &RegDocument) {
        for op in &doc.operations {
            match op {
                RegOperation::EnsureKey(k) => self.create_key(k),
                RegOperation::DeleteKey(k) => {
                    self.delete_key(k);
                }
                RegOperation::SetValue { key, name, value } => {
                    self.set_value(key, name, value.clone());
                }
                RegOperation::DeleteValue { key, name } => {
                    self.delete_value(key, name);
                }
            }
        }
    }

    /// Parses and applies a `.reg` v4 or v5 text payload directly.
    pub fn import_reg_str(&mut self, content: &str) -> Result<RegDocument, RegError> {
        let doc = parse_reg_file(content)?;
        self.apply_document(&doc);
        Ok(doc)
    }

    /// Serializes the store (or a single subtree) to `.reg` v4 or v5 format.
    pub fn export_reg_str(&self, root_key: Option<&str>, format: RegFileFormat) -> String {
        serialize_reg_file(self, root_key, format)
    }
}

/// Parses a `.reg` v4 (`REGEDIT4`) or v5 (`Windows Registry Editor Version 5.00`) file.
pub fn parse_reg_file(content: &str) -> Result<RegDocument, RegError> {
    let text = content.strip_prefix('\u{FEFF}').unwrap_or(content);
    let raw_lines: Vec<&str> = text.lines().collect();

    // Locate first non-empty line for header detection.
    let mut idx = 0;
    while idx < raw_lines.len() && raw_lines[idx].trim().is_empty() {
        idx += 1;
    }
    if idx >= raw_lines.len() {
        return Err(RegError::InvalidHeader("empty .reg file".to_string()));
    }

    let header = raw_lines[idx].trim();
    let format = if header.eq_ignore_ascii_case("REGEDIT4") {
        RegFileFormat::V4Regedit4
    } else if header == "Windows Registry Editor Version 5.00" {
        RegFileFormat::V5WindowsRegistryEditor
    } else {
        return Err(RegError::InvalidHeader(format!(
            "unsupported .reg header: {}",
            header
        )));
    };
    idx += 1;

    let mut operations = Vec::new();
    let mut current_key: Option<String> = None;

    while idx < raw_lines.len() {
        let line_no = idx + 1;
        let line = raw_lines[idx].trim();
        idx += 1;

        if line.is_empty() || line.starts_with(';') {
            continue;
        }

        // Join backslash line continuations (used by multi-line hex values).
        let mut logical = line.to_string();
        while logical.ends_with('\\') && idx < raw_lines.len() {
            // Only treat trailing '\' as continuation outside a closed string literal,
            // or for hex(...) values where it follows a comma.
            if logical.contains("=hex") || logical.contains("=HEX") {
                logical.pop();
                let next_part = raw_lines[idx].trim();
                logical.push_str(next_part);
                idx += 1;
            } else {
                break;
            }
        }

        if logical.starts_with('[') && logical.ends_with(']') {
            let inner = &logical[1..logical.len() - 1];
            if let Some(del_path) = inner.strip_prefix('-') {
                let norm = normalize_key_path(del_path);
                operations.push(RegOperation::DeleteKey(norm));
                current_key = None;
            } else {
                let norm = normalize_key_path(inner);
                operations.push(RegOperation::EnsureKey(norm.clone()));
                current_key = Some(norm);
            }
            continue;
        }

        let Some(ref active_key) = current_key else {
            return Err(RegError::SyntaxError {
                line: line_no,
                message: "value entry appeared before any [Key] header".to_string(),
            });
        };

        let (val_name, rhs) = parse_value_assignment(&logical, line_no)?;
        let rhs_trimmed = rhs.trim();

        if rhs_trimmed == "-" {
            operations.push(RegOperation::DeleteValue {
                key: active_key.clone(),
                name: val_name,
            });
            continue;
        }

        let value = parse_reg_rhs(rhs_trimmed, format, line_no)?;
        operations.push(RegOperation::SetValue {
            key: active_key.clone(),
            name: val_name,
            value,
        });
    }

    Ok(RegDocument { format, operations })
}

fn parse_value_assignment(line: &str, line_no: usize) -> Result<(String, String), RegError> {
    if let Some(rest) = line.strip_prefix('@') {
        let rest = rest.trim_start();
        let rhs = rest.strip_prefix('=').ok_or_else(|| RegError::SyntaxError {
            line: line_no,
            message: "expected '=' after '@'".to_string(),
        })?;
        return Ok((String::new(), rhs.to_string()));
    }

    if !line.starts_with('"') {
        return Err(RegError::SyntaxError {
            line: line_no,
            message: format!("expected quoted value name or '@', got: {}", line),
        });
    }

    let (name, after_quote) = parse_quoted_string(line, line_no)?;
    let rest = after_quote.trim_start();
    let rhs = rest.strip_prefix('=').ok_or_else(|| RegError::SyntaxError {
        line: line_no,
        message: "expected '=' after value name".to_string(),
    })?;
    Ok((name, rhs.to_string()))
}

fn parse_quoted_string(input: &str, line_no: usize) -> Result<(String, &str), RegError> {
    let mut chars = input.char_indices();
    match chars.next() {
        Some((_, '"')) => {}
        _ => {
            return Err(RegError::SyntaxError {
                line: line_no,
                message: "expected opening quote".to_string(),
            });
        }
    }
    let mut out = String::new();
    let mut escaped = false;
    for (idx, ch) in chars {
        if escaped {
            out.push(ch);
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == '"' {
            return Ok((out, &input[idx + 1..]));
        } else {
            out.push(ch);
        }
    }
    Err(RegError::SyntaxError {
        line: line_no,
        message: "unterminated quoted string".to_string(),
    })
}

fn parse_reg_rhs(rhs: &str, format: RegFileFormat, line_no: usize) -> Result<RegValue, RegError> {
    if rhs.starts_with('"') {
        let (s, rest) = parse_quoted_string(rhs, line_no)?;
        if !rest.trim().is_empty() {
            return Err(RegError::SyntaxError {
                line: line_no,
                message: format!("unexpected trailing characters after string: {}", rest),
            });
        }
        return Ok(RegValue::Sz(s));
    }

    let lower = rhs.to_ascii_lowercase();
    if let Some(hex_str) = lower.strip_prefix("dword:") {
        let val = u32::from_str_radix(hex_str.trim(), 16).map_err(|_| RegError::SyntaxError {
            line: line_no,
            message: format!("invalid dword hex: {}", hex_str),
        })?;
        return Ok(RegValue::Dword(val));
    }

    if let Some(hex_data) = lower.strip_prefix("hex:") {
        let bytes = parse_comma_hex_bytes(hex_data, line_no)?;
        return Ok(RegValue::Binary(bytes));
    }

    if let Some(rest) = lower.strip_prefix("hex(") {
        let Some((type_hex, hex_data)) = rest.split_once("):") else {
            return Err(RegError::SyntaxError {
                line: line_no,
                message: format!("malformed hex(type) prefix: {}", rhs),
            });
        };
        let reg_type =
            u32::from_str_radix(type_hex.trim(), 16).map_err(|_| RegError::SyntaxError {
                line: line_no,
                message: format!("invalid hex type id: {}", type_hex),
            })?;
        let bytes = parse_comma_hex_bytes(hex_data, line_no)?;
        return match reg_type {
            0 => Ok(RegValue::None(bytes)),
            1 => Ok(RegValue::Sz(decode_reg_string_bytes(&bytes, format))),
            2 => Ok(RegValue::ExpandSz(decode_reg_string_bytes(&bytes, format))),
            3 => Ok(RegValue::Binary(bytes)),
            7 => Ok(RegValue::MultiSz(decode_reg_multi_sz_bytes(&bytes, format))),
            11 => {
                // REG_QWORD (0x0b), 8-byte little-endian.
                let mut arr = [0u8; 8];
                for (i, &b) in bytes.iter().take(8).enumerate() {
                    arr[i] = b;
                }
                Ok(RegValue::Qword(u64::from_le_bytes(arr)))
            }
            _ => Ok(RegValue::Binary(bytes)),
        };
    }

    Err(RegError::SyntaxError {
        line: line_no,
        message: format!("unrecognized registry value syntax: {}", rhs),
    })
}

fn parse_comma_hex_bytes(data: &str, line_no: usize) -> Result<Vec<u8>, RegError> {
    let trimmed = data.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for part in trimmed.split(',') {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        let b = u8::from_str_radix(p, 16).map_err(|_| RegError::SyntaxError {
            line: line_no,
            message: format!("invalid hex byte: {}", p),
        })?;
        out.push(b);
    }
    Ok(out)
}

fn decode_reg_string_bytes(bytes: &[u8], format: RegFileFormat) -> String {
    match format {
        RegFileFormat::V5WindowsRegistryEditor => {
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
        RegFileFormat::V4Regedit4 => {
            let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
            String::from_utf8_lossy(&bytes[..end]).into_owned()
        }
    }
}

fn decode_reg_multi_sz_bytes(bytes: &[u8], format: RegFileFormat) -> Vec<String> {
    match format {
        RegFileFormat::V5WindowsRegistryEditor => {
            let mut result = Vec::new();
            let mut current = Vec::new();
            for chunk in bytes.chunks_exact(2) {
                let u = u16::from_le_bytes([chunk[0], chunk[1]]);
                if u == 0 {
                    if current.is_empty() {
                        break;
                    }
                    result.push(String::from_utf16_lossy(&current));
                    current.clear();
                } else {
                    current.push(u);
                }
            }
            if !current.is_empty() {
                result.push(String::from_utf16_lossy(&current));
            }
            result
        }
        RegFileFormat::V4Regedit4 => {
            let mut result = Vec::new();
            let mut current = Vec::new();
            for &b in bytes {
                if b == 0 {
                    if current.is_empty() {
                        break;
                    }
                    result.push(String::from_utf8_lossy(&current).into_owned());
                    current.clear();
                } else {
                    current.push(b);
                }
            }
            if !current.is_empty() {
                result.push(String::from_utf8_lossy(&current).into_owned());
            }
            result
        }
    }
}

fn encode_reg_string_bytes(s: &str, format: RegFileFormat) -> Vec<u8> {
    match format {
        RegFileFormat::V5WindowsRegistryEditor => {
            let mut out = Vec::with_capacity((s.len() + 1) * 2);
            for u in s.encode_utf16() {
                out.extend_from_slice(&u.to_le_bytes());
            }
            out.extend_from_slice(&0u16.to_le_bytes());
            out
        }
        RegFileFormat::V4Regedit4 => {
            let mut out = s.as_bytes().to_vec();
            out.push(0);
            out
        }
    }
}

fn encode_reg_multi_sz_bytes(items: &[String], format: RegFileFormat) -> Vec<u8> {
    let mut out = Vec::new();
    match format {
        RegFileFormat::V5WindowsRegistryEditor => {
            for item in items {
                for u in item.encode_utf16() {
                    out.extend_from_slice(&u.to_le_bytes());
                }
                out.extend_from_slice(&0u16.to_le_bytes());
            }
            out.extend_from_slice(&0u16.to_le_bytes());
        }
        RegFileFormat::V4Regedit4 => {
            for item in items {
                out.extend_from_slice(item.as_bytes());
                out.push(0);
            }
            out.push(0);
        }
    }
    out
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

fn format_hex_wrapped(prefix: &str, bytes: &[u8]) -> String {
    let mut out = String::from(prefix);
    let mut line_len = prefix.len();
    for (i, b) in bytes.iter().enumerate() {
        let token = if i + 1 < bytes.len() {
            format!("{:02x},", b)
        } else {
            format!("{:02x}", b)
        };
        if line_len + token.len() > 78 && i > 0 {
            out.push_str("\\\r\n  ");
            line_len = 2;
        }
        out.push_str(&token);
        line_len += token.len();
    }
    out
}

/// Serializes `store` (or the subtree under `root_key`) to `.reg` v4 or v5 text.
pub fn serialize_reg_file(
    store: &RegStore,
    root_key: Option<&str>,
    format: RegFileFormat,
) -> String {
    let mut out = String::new();
    match format {
        RegFileFormat::V4Regedit4 => out.push_str("REGEDIT4\r\n"),
        RegFileFormat::V5WindowsRegistryEditor => {
            out.push_str("Windows Registry Editor Version 5.00\r\n")
        }
    }

    for key_data in store.subtree_keys(root_key) {
        out.push_str("\r\n[");
        out.push_str(&key_data.path);
        out.push_str("]\r\n");

        for (name, val) in key_data.values() {
            let lhs = if name.is_empty() {
                "@=".to_string()
            } else {
                format!("\"{}\"=", escape_reg_string(name))
            };
            let line = match val {
                RegValue::Sz(s) => format!("{}\"{}\"", lhs, escape_reg_string(s)),
                RegValue::Dword(v) => format!("{}dword:{:08x}", lhs, v),
                RegValue::Qword(v) => {
                    format_hex_wrapped(&format!("{}hex(b):", lhs), &v.to_le_bytes())
                }
                RegValue::Binary(b) => format_hex_wrapped(&format!("{}hex:", lhs), b),
                RegValue::None(b) => format_hex_wrapped(&format!("{}hex(0):", lhs), b),
                RegValue::ExpandSz(s) => {
                    let bytes = encode_reg_string_bytes(s, format);
                    format_hex_wrapped(&format!("{}hex(2):", lhs), &bytes)
                }
                RegValue::MultiSz(items) => {
                    let bytes = encode_reg_multi_sz_bytes(items, format);
                    format_hex_wrapped(&format!("{}hex(7):", lhs), &bytes)
                }
            };
            out.push_str(&line);
            out.push_str("\r\n");
        }
    }

    out
}

/// Result returned by executing a `reg.exe` CLI command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegCliResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    /// Populated by `REG EXPORT` with the serialized `.reg` content.
    pub exported_content: Option<String>,
}

/// Tokenizes a Windows command line string respecting double quotes.
pub fn split_windows_args(cmdline: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut has_token = false;
    let mut chars = cmdline.chars().peekable();

    while let Some(ch) = chars.next() {
        match ch {
            '"' => {
                in_quotes = !in_quotes;
                has_token = true;
            }
            '\\' => {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    current.push('"');
                } else {
                    current.push('\\');
                }
                has_token = true;
            }
            c if c.is_ascii_whitespace() && !in_quotes => {
                if has_token {
                    args.push(std::mem::take(&mut current));
                    has_token = false;
                }
            }
            c => {
                current.push(c);
                has_token = true;
            }
        }
    }
    if has_token {
        args.push(current);
    }
    args
}

/// Executes a full `reg.exe` command line string (with or without leading `reg` / `reg.exe`).
pub fn execute_reg_cmdline(
    store: &mut RegStore,
    cmdline: &str,
    import_payload: Option<&str>,
) -> Result<RegCliResult, RegError> {
    let tokens = split_windows_args(cmdline);
    let refs: Vec<&str> = tokens.iter().map(|s| s.as_str()).collect();
    let slice = match refs.first().copied() {
        Some(first)
            if first.eq_ignore_ascii_case("reg")
                || first.eq_ignore_ascii_case("reg.exe")
                || first.to_ascii_lowercase().ends_with("\\reg.exe") =>
        {
            &refs[1..]
        }
        _ => &refs[..],
    };
    execute_reg_cli(store, slice, import_payload)
}

/// Executes a `reg.exe` subcommand (`QUERY`, `ADD`, `DELETE`, `EXPORT`, `IMPORT`).
///
/// For `IMPORT`, pass the `.reg` file text in `import_payload` so this works identically
/// in `wasm32-unknown-unknown` without OS filesystem access.
pub fn execute_reg_cli(
    store: &mut RegStore,
    args: &[&str],
    import_payload: Option<&str>,
) -> Result<RegCliResult, RegError> {
    let Some(&subcmd) = args.first() else {
        return Err(RegError::InvalidCommand("missing reg subcommand".to_string()));
    };
    let rest = &args[1..];
    match subcmd.to_ascii_uppercase().as_str() {
        "QUERY" => cmd_query(store, rest),
        "ADD" => cmd_add(store, rest),
        "DELETE" => cmd_delete(store, rest),
        "EXPORT" => cmd_export(store, rest),
        "IMPORT" => cmd_import(store, rest, import_payload),
        other => Err(RegError::InvalidCommand(format!(
            "unsupported reg subcommand: {}",
            other
        ))),
    }
}

fn cmd_query(store: &RegStore, args: &[&str]) -> Result<RegCliResult, RegError> {
    let Some(&raw_key) = args.first() else {
        return Err(RegError::InvalidCommand("REG QUERY requires a key name".to_string()));
    };
    let key_path = normalize_key_path(raw_key);
    let mut filter_value: Option<String> = None;
    let mut recursive = false;
    let mut filter_type: Option<String> = None;

    let mut i = 1;
    while i < args.len() {
        let flag = args[i].to_ascii_lowercase();
        match flag.as_str() {
            "/v" | "-v" => {
                i += 1;
                let Some(&vname) = args.get(i) else {
                    return Err(RegError::InvalidCommand("/v requires a value name".to_string()));
                };
                filter_value = Some(vname.to_string());
            }
            "/ve" | "-ve" => {
                filter_value = Some(String::new());
            }
            "/s" | "-s" => {
                recursive = true;
            }
            "/t" | "-t" => {
                i += 1;
                let Some(&tname) = args.get(i) else {
                    return Err(RegError::InvalidCommand("/t requires a type name".to_string()));
                };
                filter_type = Some(tname.to_ascii_uppercase());
            }
            _ => {}
        }
        i += 1;
    }

    if !store.key_exists(&key_path) {
        return Ok(RegCliResult {
            exit_code: 1,
            stdout: String::new(),
            stderr: format!("ERROR: The system was unable to find the specified registry key or value: {}\n", key_path),
            exported_content: None,
        });
    }

    let keys_to_visit: Vec<&RegKeyData> = if recursive {
        store.subtree_keys(Some(&key_path))
    } else {
        store.get_key(&key_path).into_iter().collect()
    };

    let mut stdout = String::new();
    let mut found_any = false;

    for key in keys_to_visit {
        let mut key_lines = String::new();
        for (name, val) in key.values() {
            if let Some(ref want_name) = filter_value {
                if !name.eq_ignore_ascii_case(want_name) {
                    continue;
                }
            }
            if let Some(ref want_type) = filter_type {
                if val.type_name() != want_type.as_str() {
                    continue;
                }
            }
            let display_name = if name.is_empty() { "(Default)" } else { name };
            key_lines.push_str(&format!(
                "    {}    {}    {}\n",
                display_name,
                val.type_name(),
                val.format_for_query()
            ));
            found_any = true;
        }

        if !key_lines.is_empty() || filter_value.is_none() {
            stdout.push_str(&key.path);
            stdout.push('\n');
            stdout.push_str(&key_lines);
            if !recursive && filter_value.is_none() {
                for sub in store.direct_subkeys(&key.path) {
                    stdout.push_str(sub);
                    stdout.push('\n');
                }
            }
            stdout.push('\n');
        }
    }

    if filter_value.is_some() && !found_any {
        return Ok(RegCliResult {
            exit_code: 1,
            stdout: String::new(),
            stderr: "ERROR: The system was unable to find the specified registry key or value.\n"
                .to_string(),
            exported_content: None,
        });
    }

    Ok(RegCliResult {
        exit_code: 0,
        stdout,
        stderr: String::new(),
        exported_content: None,
    })
}

fn cmd_add(store: &mut RegStore, args: &[&str]) -> Result<RegCliResult, RegError> {
    let Some(&raw_key) = args.first() else {
        return Err(RegError::InvalidCommand("REG ADD requires a key name".to_string()));
    };
    let key_path = normalize_key_path(raw_key);
    let mut value_name: Option<String> = None;
    let mut reg_type = "REG_SZ".to_string();
    let mut data: Option<String> = None;
    let mut separator = "\\0".to_string();

    let mut i = 1;
    while i < args.len() {
        let flag = args[i].to_ascii_lowercase();
        match flag.as_str() {
            "/v" | "-v" => {
                i += 1;
                let Some(&vname) = args.get(i) else {
                    return Err(RegError::InvalidCommand("/v requires a value name".to_string()));
                };
                value_name = Some(vname.to_string());
            }
            "/ve" | "-ve" => {
                value_name = Some(String::new());
            }
            "/t" | "-t" => {
                i += 1;
                let Some(&tname) = args.get(i) else {
                    return Err(RegError::InvalidCommand("/t requires a type".to_string()));
                };
                reg_type = tname.to_ascii_uppercase();
            }
            "/d" | "-d" => {
                i += 1;
                let Some(&val) = args.get(i) else {
                    return Err(RegError::InvalidCommand("/d requires data".to_string()));
                };
                data = Some(val.to_string());
            }
            "/s" | "-s" => {
                i += 1;
                let Some(&sep) = args.get(i) else {
                    return Err(RegError::InvalidCommand("/s requires a separator".to_string()));
                };
                separator = sep.to_string();
            }
            "/f" | "-f" => {}
            _ => {}
        }
        i += 1;
    }

    store.create_key(&key_path);
    if let Some(name) = value_name {
        let raw_data = data.unwrap_or_default();
        let val = parse_cli_value(&reg_type, &raw_data, &separator)?;
        store.set_value(&key_path, &name, val);
    }

    Ok(RegCliResult {
        exit_code: 0,
        stdout: "The operation completed successfully.\n".to_string(),
        stderr: String::new(),
        exported_content: None,
    })
}

fn parse_cli_value(reg_type: &str, raw: &str, separator: &str) -> Result<RegValue, RegError> {
    match reg_type {
        "REG_SZ" => Ok(RegValue::Sz(raw.to_string())),
        "REG_EXPAND_SZ" => Ok(RegValue::ExpandSz(raw.to_string())),
        "REG_MULTI_SZ" => {
            if raw.is_empty() {
                Ok(RegValue::MultiSz(Vec::new()))
            } else {
                let items = raw
                    .split(separator)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
                    .collect();
                Ok(RegValue::MultiSz(items))
            }
        }
        "REG_DWORD" => {
            let parsed = if let Some(hex) = raw.strip_prefix("0x").or_else(|| raw.strip_prefix("0X")) {
                u32::from_str_radix(hex, 16)
            } else {
                raw.parse::<u32>()
            };
            parsed
                .map(RegValue::Dword)
                .map_err(|_| RegError::InvalidValueData(format!("invalid REG_DWORD: {}", raw)))
        }
        "REG_QWORD" => {
            let parsed = if let Some(hex) = raw.strip_prefix("0x").or_else(|| raw.strip_prefix("0X")) {
                u64::from_str_radix(hex, 16)
            } else {
                raw.parse::<u64>()
            };
            parsed
                .map(RegValue::Qword)
                .map_err(|_| RegError::InvalidValueData(format!("invalid REG_QWORD: {}", raw)))
        }
        "REG_BINARY" | "REG_NONE" => {
            let cleaned: String = raw.chars().filter(|c| !c.is_ascii_whitespace()).collect();
            if cleaned.len() % 2 != 0 {
                return Err(RegError::InvalidValueData(format!(
                    "hex binary data must have even length: {}",
                    raw
                )));
            }
            let mut bytes = Vec::with_capacity(cleaned.len() / 2);
            for i in (0..cleaned.len()).step_by(2) {
                let b = u8::from_str_radix(&cleaned[i..i + 2], 16).map_err(|_| {
                    RegError::InvalidValueData(format!("invalid hex byte in {}", raw))
                })?;
                bytes.push(b);
            }
            if reg_type == "REG_NONE" {
                Ok(RegValue::None(bytes))
            } else {
                Ok(RegValue::Binary(bytes))
            }
        }
        other => Err(RegError::InvalidValueData(format!(
            "unsupported registry value type: {}",
            other
        ))),
    }
}

fn cmd_delete(store: &mut RegStore, args: &[&str]) -> Result<RegCliResult, RegError> {
    let Some(&raw_key) = args.first() else {
        return Err(RegError::InvalidCommand("REG DELETE requires a key name".to_string()));
    };
    let key_path = normalize_key_path(raw_key);
    let mut target_value: Option<String> = None;
    let mut delete_all_values = false;

    let mut i = 1;
    while i < args.len() {
        let flag = args[i].to_ascii_lowercase();
        match flag.as_str() {
            "/v" | "-v" => {
                i += 1;
                let Some(&vname) = args.get(i) else {
                    return Err(RegError::InvalidCommand("/v requires a value name".to_string()));
                };
                target_value = Some(vname.to_string());
            }
            "/ve" | "-ve" => {
                target_value = Some(String::new());
            }
            "/va" | "-va" => {
                delete_all_values = true;
            }
            "/f" | "-f" => {}
            _ => {}
        }
        i += 1;
    }

    let ok = if delete_all_values {
        store.delete_all_values(&key_path)
    } else if let Some(vname) = target_value {
        store.delete_value(&key_path, &vname)
    } else {
        store.delete_key(&key_path)
    };

    if !ok {
        return Ok(RegCliResult {
            exit_code: 1,
            stdout: String::new(),
            stderr: "ERROR: The system was unable to find the specified registry key or value.\n"
                .to_string(),
            exported_content: None,
        });
    }

    Ok(RegCliResult {
        exit_code: 0,
        stdout: "The operation completed successfully.\n".to_string(),
        stderr: String::new(),
        exported_content: None,
    })
}

fn cmd_export(store: &RegStore, args: &[&str]) -> Result<RegCliResult, RegError> {
    let Some(&raw_key) = args.first() else {
        return Err(RegError::InvalidCommand(
            "REG EXPORT requires <KeyName> <FileName>".to_string(),
        ));
    };
    let Some(&_file_name) = args.get(1) else {
        return Err(RegError::InvalidCommand(
            "REG EXPORT requires a destination file name".to_string(),
        ));
    };
    let key_path = normalize_key_path(raw_key);
    if !store.key_exists(&key_path) {
        return Ok(RegCliResult {
            exit_code: 1,
            stdout: String::new(),
            stderr: format!("ERROR: The system was unable to find the specified registry key: {}\n", key_path),
            exported_content: None,
        });
    }

    let mut format = RegFileFormat::V5WindowsRegistryEditor;
    for &arg in &args[2..] {
        if arg.eq_ignore_ascii_case("/reg:4") || arg.eq_ignore_ascii_case("/v4") {
            format = RegFileFormat::V4Regedit4;
        }
    }

    let exported = serialize_reg_file(store, Some(&key_path), format);
    Ok(RegCliResult {
        exit_code: 0,
        stdout: "The operation completed successfully.\n".to_string(),
        stderr: String::new(),
        exported_content: Some(exported),
    })
}

fn cmd_import(
    store: &mut RegStore,
    args: &[&str],
    import_payload: Option<&str>,
) -> Result<RegCliResult, RegError> {
    let Some(&file_name) = args.first() else {
        return Err(RegError::InvalidCommand(
            "REG IMPORT requires a file name".to_string(),
        ));
    };
    let Some(content) = import_payload else {
        return Ok(RegCliResult {
            exit_code: 1,
            stdout: String::new(),
            stderr: format!("ERROR: Error opening the file: {}\n", file_name),
            exported_content: None,
        });
    };
    store.import_reg_str(content)?;
    Ok(RegCliResult {
        exit_code: 0,
        stdout: "The operation completed successfully.\n".to_string(),
        stderr: String::new(),
        exported_content: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_and_roundtrip_v5_all_value_types_and_deletions() {
        let mut store = RegStore::new();
        store.set_value(
            "HKLM\\Software\\VibeTest",
            "",
            RegValue::Sz("Default Value".to_string()),
        );
        store.set_value(
            "HKLM\\Software\\VibeTest",
            "Path",
            RegValue::ExpandSz("%SystemRoot%\\System32".to_string()),
        );
        store.set_value(
            "HKLM\\Software\\VibeTest",
            "Items",
            RegValue::MultiSz(vec!["Alpha".to_string(), "Beta".to_string()]),
        );
        store.set_value("HKLM\\Software\\VibeTest", "Count", RegValue::Dword(0x1234abcd));
        store.set_value(
            "HKLM\\Software\\VibeTest",
            "BigNum",
            RegValue::Qword(0x0102_0304_0506_0708),
        );
        store.set_value(
            "HKLM\\Software\\VibeTest",
            "Raw",
            RegValue::Binary(vec![0xDE, 0xAD, 0xBE, 0xEF]),
        );

        let reg_text = serialize_reg_file(
            &store,
            Some("HKLM\\Software\\VibeTest"),
            RegFileFormat::V5WindowsRegistryEditor,
        );
        assert!(reg_text.starts_with("Windows Registry Editor Version 5.00"));

        let mut restored = RegStore::new();
        restored.import_reg_str(&reg_text).unwrap();
        assert_eq!(
            restored.get_value("HKEY_LOCAL_MACHINE\\Software\\VibeTest", ""),
            Some(&RegValue::Sz("Default Value".to_string()))
        );
        assert_eq!(
            restored.get_value("HKLM\\Software\\VibeTest", "Path"),
            Some(&RegValue::ExpandSz("%SystemRoot%\\System32".to_string()))
        );
        assert_eq!(
            restored.get_value("HKLM\\Software\\VibeTest", "Items"),
            Some(&RegValue::MultiSz(vec!["Alpha".to_string(), "Beta".to_string()]))
        );
        assert_eq!(
            restored.get_value("HKLM\\Software\\VibeTest", "Count"),
            Some(&RegValue::Dword(0x1234abcd))
        );
        assert_eq!(
            restored.get_value("HKLM\\Software\\VibeTest", "BigNum"),
            Some(&RegValue::Qword(0x0102_0304_0506_0708))
        );
        assert_eq!(
            restored.get_value("HKLM\\Software\\VibeTest", "Raw"),
            Some(&RegValue::Binary(vec![0xDE, 0xAD, 0xBE, 0xEF]))
        );

        // Now test value deletion and key deletion in .reg v5.
        let delete_patch = "\
Windows Registry Editor Version 5.00

[HKEY_LOCAL_MACHINE\\Software\\VibeTest]
\"Count\"=-
@=-

[-HKEY_LOCAL_MACHINE\\Software\\NonExistent]
";
        restored.import_reg_str(delete_patch).unwrap();
        assert_eq!(restored.get_value("HKLM\\Software\\VibeTest", "Count"), None);
        assert_eq!(restored.get_value("HKLM\\Software\\VibeTest", ""), None);

        let delete_key_patch = "\
Windows Registry Editor Version 5.00

[-HKEY_LOCAL_MACHINE\\Software\\VibeTest]
";
        restored.import_reg_str(delete_key_patch).unwrap();
        assert!(!restored.key_exists("HKLM\\Software\\VibeTest"));
    }

    #[test]
    fn parse_regedit4_ansi_format_and_line_continuations() {
        let v4 = "\
REGEDIT4

; Comment line
[HKEY_CURRENT_USER\\Software\\LegacyApp]
\"Title\"=\"Hello \\\"World\\\"\"
\"Expand\"=hex(2):25,57,49,4e,44,49,52,25,00
\"Multi\"=hex(7):6f,6e,65,00,\\
  74,77,6f,00,00
\"Flag\"=dword:0000002a
";
        let mut store = RegStore::new();
        let doc = store.import_reg_str(v4).unwrap();
        assert_eq!(doc.format, RegFileFormat::V4Regedit4);
        assert_eq!(
            store.get_value("HKCU\\Software\\LegacyApp", "Title"),
            Some(&RegValue::Sz("Hello \"World\"".to_string()))
        );
        assert_eq!(
            store.get_value("HKCU\\Software\\LegacyApp", "Expand"),
            Some(&RegValue::ExpandSz("%WINDIR%".to_string()))
        );
        assert_eq!(
            store.get_value("HKCU\\Software\\LegacyApp", "Multi"),
            Some(&RegValue::MultiSz(vec!["one".to_string(), "two".to_string()]))
        );
        assert_eq!(
            store.get_value("HKCU\\Software\\LegacyApp", "Flag"),
            Some(&RegValue::Dword(42))
        );
    }

    #[test]
    fn reg_exe_cli_add_query_export_import_delete() {
        let mut store = RegStore::new();

        // ADD
        let r1 = execute_reg_cmdline(
            &mut store,
            r#"reg add "HKLM\Software\Demo" /v Version /t REG_DWORD /d 0x10 /f"#,
            None,
        )
        .unwrap();
        assert_eq!(r1.exit_code, 0);

        let r2 = execute_reg_cmdline(
            &mut store,
            r#"reg add "HKLM\Software\Demo" /v Tags /t REG_MULTI_SZ /d "a\0b\0c" /f"#,
            None,
        )
        .unwrap();
        assert_eq!(r2.exit_code, 0);

        // QUERY
        let q = execute_reg_cmdline(&mut store, r#"reg query "HKLM\Software\Demo" /v Version"#, None)
            .unwrap();
        assert_eq!(q.exit_code, 0);
        assert!(q.stdout.contains("Version"));
        assert!(q.stdout.contains("REG_DWORD"));
        assert!(q.stdout.contains("0x10"));

        // EXPORT
        let exp = execute_reg_cmdline(
            &mut store,
            r#"reg export "HKLM\Software\Demo" demo.reg /y"#,
            None,
        )
        .unwrap();
        assert_eq!(exp.exit_code, 0);
        let exported = exp.exported_content.expect("exported .reg text");

        // IMPORT into fresh store
        let mut store2 = RegStore::new();
        let imp = execute_reg_cmdline(&mut store2, r#"reg import demo.reg"#, Some(&exported)).unwrap();
        assert_eq!(imp.exit_code, 0);
        assert_eq!(
            store2.get_value("HKLM\\Software\\Demo", "Version"),
            Some(&RegValue::Dword(0x10))
        );

        // DELETE value, then DELETE key
        let del_val = execute_reg_cmdline(
            &mut store2,
            r#"reg delete "HKLM\Software\Demo" /v Version /f"#,
            None,
        )
        .unwrap();
        assert_eq!(del_val.exit_code, 0);
        assert_eq!(store2.get_value("HKLM\\Software\\Demo", "Version"), None);

        let del_key = execute_reg_cmdline(
            &mut store2,
            r#"reg delete "HKLM\Software\Demo" /f"#,
            None,
        )
        .unwrap();
        assert_eq!(del_key.exit_code, 0);
        assert!(!store2.key_exists("HKLM\\Software\\Demo"));
    }
}
