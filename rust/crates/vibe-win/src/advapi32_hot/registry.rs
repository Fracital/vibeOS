//! Zero-dependency `#![forbid(unsafe_code)]` Win32 Registry implementation
//! covering `advapi32.dll` / `kernelbase.dll` registry hot paths, WOW64
//! redirection (`KEY_WOW64_32KEY` / `KEY_WOW64_64KEY`), and live
//! `RegNotifyChangeKeyValue` watcher callbacks.

#![allow(non_snake_case)]

use std::collections::BTreeMap;
use std::sync::Arc;

/// Win32 Registry key handle (`HKEY`).
pub type HKey = u64;

/// Win32 `LSTATUS` return code.
pub type LStatus = u32;

/// Unique identifier for a registered `RegNotifyChangeKeyValue` watcher.
pub type WatchId = u64;

// Predefined root HKEY constants.
pub const HKEY_CLASSES_ROOT: HKey = 0x8000_0000;
pub const HKEY_CURRENT_USER: HKey = 0x8000_0001;
pub const HKEY_LOCAL_MACHINE: HKey = 0x8000_0002;
pub const HKEY_USERS: HKey = 0x8000_0003;
pub const HKEY_CURRENT_CONFIG: HKey = 0x8000_0005;

// Registry value types.
pub const REG_NONE: u32 = 0;
pub const REG_SZ: u32 = 1;
pub const REG_EXPAND_SZ: u32 = 2;
pub const REG_BINARY: u32 = 3;
pub const REG_DWORD: u32 = 4;
pub const REG_DWORD_LITTLE_ENDIAN: u32 = 4;
pub const REG_DWORD_BIG_ENDIAN: u32 = 5;
pub const REG_LINK: u32 = 6;
pub const REG_MULTI_SZ: u32 = 7;
pub const REG_QWORD: u32 = 11;
pub const REG_QWORD_LITTLE_ENDIAN: u32 = 11;

// Registry key access rights.
pub const DELETE: u32 = 0x0001_0000;
pub const READ_CONTROL: u32 = 0x0002_0000;
pub const STANDARD_RIGHTS_READ: u32 = READ_CONTROL;
pub const STANDARD_RIGHTS_WRITE: u32 = READ_CONTROL;
pub const STANDARD_RIGHTS_ALL: u32 = 0x001F_0000;
pub const SYNCHRONIZE: u32 = 0x0010_0000;

pub const KEY_QUERY_VALUE: u32 = 0x0001;
pub const KEY_SET_VALUE: u32 = 0x0002;
pub const KEY_CREATE_SUB_KEY: u32 = 0x0004;
pub const KEY_ENUMERATE_SUB_KEYS: u32 = 0x0008;
pub const KEY_NOTIFY: u32 = 0x0010;
pub const KEY_CREATE_LINK: u32 = 0x0020;
pub const KEY_WOW64_64KEY: u32 = 0x0100;
pub const KEY_WOW64_32KEY: u32 = 0x0200;

pub const KEY_READ: u32 =
    (STANDARD_RIGHTS_READ | KEY_QUERY_VALUE | KEY_ENUMERATE_SUB_KEYS | KEY_NOTIFY) & !SYNCHRONIZE;
pub const KEY_WRITE: u32 =
    (STANDARD_RIGHTS_WRITE | KEY_SET_VALUE | KEY_CREATE_SUB_KEY) & !SYNCHRONIZE;
pub const KEY_EXECUTE: u32 = KEY_READ;
pub const KEY_ALL_ACCESS: u32 = (STANDARD_RIGHTS_ALL
    | KEY_QUERY_VALUE
    | KEY_SET_VALUE
    | KEY_CREATE_SUB_KEY
    | KEY_ENUMERATE_SUB_KEYS
    | KEY_NOTIFY
    | KEY_CREATE_LINK)
    & !SYNCHRONIZE;

// RegCreateKeyExW dispositions.
pub const REG_CREATED_NEW_KEY: u32 = 0x0000_0001;
pub const REG_OPENED_EXISTING_KEY: u32 = 0x0000_0002;

// RegCreateKeyExW options.
pub const REG_OPTION_NON_VOLATILE: u32 = 0x0000_0000;
pub const REG_OPTION_VOLATILE: u32 = 0x0000_0001;

// RegNotifyChangeKeyValue filter flags.
pub const REG_NOTIFY_CHANGE_NAME: u32 = 0x0000_0001;
pub const REG_NOTIFY_CHANGE_ATTRIBUTES: u32 = 0x0000_0002;
pub const REG_NOTIFY_CHANGE_LAST_SET: u32 = 0x0000_0004;
pub const REG_NOTIFY_CHANGE_SECURITY: u32 = 0x0000_0008;

// Win32 LSTATUS error codes.
pub const ERROR_SUCCESS: LStatus = 0;
pub const ERROR_FILE_NOT_FOUND: LStatus = 2;
pub const ERROR_ACCESS_DENIED: LStatus = 5;
pub const ERROR_INVALID_HANDLE: LStatus = 6;
pub const ERROR_INVALID_PARAMETER: LStatus = 87;
pub const ERROR_MORE_DATA: LStatus = 234;
pub const ERROR_NO_MORE_ITEMS: LStatus = 259;
pub const ERROR_KEY_DELETED: LStatus = 1018;
pub const ERROR_CHILD_MUST_BE_VOLATILE: LStatus = 1021;

/// Raw registry value payload paired with its `REG_*` type code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegValueData {
    pub value_type: u32,
    pub data: Vec<u8>,
}

impl RegValueData {
    /// Encodes a `REG_SZ` UTF-16LE string with trailing NUL terminator.
    pub fn sz(s: &str) -> Self {
        Self {
            value_type: REG_SZ,
            data: encode_utf16le_nul(s),
        }
    }

    /// Encodes a `REG_EXPAND_SZ` UTF-16LE string with trailing NUL terminator.
    pub fn expand_sz(s: &str) -> Self {
        Self {
            value_type: REG_EXPAND_SZ,
            data: encode_utf16le_nul(s),
        }
    }

    /// Encodes a `REG_BINARY` byte blob.
    pub fn binary(bytes: impl Into<Vec<u8>>) -> Self {
        Self {
            value_type: REG_BINARY,
            data: bytes.into(),
        }
    }

    /// Encodes a `REG_DWORD` little-endian 32-bit unsigned integer.
    pub fn dword(v: u32) -> Self {
        Self {
            value_type: REG_DWORD,
            data: v.to_le_bytes().to_vec(),
        }
    }

    /// Encodes a `REG_QWORD` little-endian 64-bit unsigned integer.
    pub fn qword(v: u64) -> Self {
        Self {
            value_type: REG_QWORD,
            data: v.to_le_bytes().to_vec(),
        }
    }

    /// Encodes a `REG_MULTI_SZ` sequence of UTF-16LE NUL-terminated strings
    /// followed by a final NUL terminator.
    pub fn multi_sz(items: &[&str]) -> Self {
        let mut out = Vec::new();
        for item in items {
            for unit in item.encode_utf16() {
                out.extend_from_slice(&unit.to_le_bytes());
            }
            out.extend_from_slice(&0u16.to_le_bytes());
        }
        out.extend_from_slice(&0u16.to_le_bytes());
        Self {
            value_type: REG_MULTI_SZ,
            data: out,
        }
    }

    /// Decodes a `REG_SZ` or `REG_EXPAND_SZ` value into a Rust `String`.
    pub fn as_string(&self) -> Option<String> {
        if self.value_type != REG_SZ && self.value_type != REG_EXPAND_SZ {
            return None;
        }
        decode_utf16le_nul(&self.data)
    }

    /// Decodes a `REG_DWORD` value.
    pub fn as_dword(&self) -> Option<u32> {
        if self.value_type != REG_DWORD || self.data.len() < 4 {
            return None;
        }
        Some(u32::from_le_bytes([
            self.data[0],
            self.data[1],
            self.data[2],
            self.data[3],
        ]))
    }

    /// Decodes a `REG_QWORD` value.
    pub fn as_qword(&self) -> Option<u64> {
        if self.value_type != REG_QWORD || self.data.len() < 8 {
            return None;
        }
        Some(u64::from_le_bytes([
            self.data[0],
            self.data[1],
            self.data[2],
            self.data[3],
            self.data[4],
            self.data[5],
            self.data[6],
            self.data[7],
        ]))
    }

    /// Decodes a `REG_MULTI_SZ` value into individual strings.
    pub fn as_multi_sz(&self) -> Option<Vec<String>> {
        if self.value_type != REG_MULTI_SZ || self.data.len() % 2 != 0 {
            return None;
        }
        let units: Vec<u16> = self
            .data
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let mut items = Vec::new();
        let mut cur = Vec::new();
        for u in units {
            if u == 0 {
                if cur.is_empty() {
                    break;
                }
                items.push(String::from_utf16_lossy(&cur));
                cur.clear();
            } else {
                cur.push(u);
            }
        }
        Some(items)
    }
}

/// Information returned by `RegEnumKeyExW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegEnumKeyInfo {
    pub name: String,
    pub class: String,
    pub last_write_time: u64,
}

/// Information returned by `RegEnumValueW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegEnumValueInfo {
    pub name: String,
    pub value_type: u32,
    pub data: Vec<u8>,
}

/// Metadata returned by `RegQueryInfoKeyW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegKeyInfo {
    pub class: String,
    pub subkey_count: u32,
    pub max_subkey_len: u32,
    pub max_class_len: u32,
    pub value_count: u32,
    pub max_value_name_len: u32,
    pub max_value_len: u32,
    pub last_write_time: u64,
}

/// Event delivered to live `RegNotifyChangeKeyValue` watcher callbacks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegChangeEvent {
    pub watch_id: WatchId,
    pub watched_path: String,
    pub changed_path: String,
    pub value_name: Option<String>,
    pub notify_filter: u32,
}

/// Callback type for live registry change notifications.
pub type RegNotifyCallback = Arc<dyn Fn(&RegChangeEvent) + Send + Sync>;

#[derive(Clone)]
struct RegWatcher {
    id: WatchId,
    hkey: HKey,
    watched_key_lower: String,
    watched_path_display: String,
    watch_subtree: bool,
    notify_filter: u32,
    callback: RegNotifyCallback,
}

impl std::fmt::Debug for RegWatcher {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RegWatcher")
            .field("id", &self.id)
            .field("hkey", &self.hkey)
            .field("watched_path", &self.watched_path_display)
            .field("watch_subtree", &self.watch_subtree)
            .field("notify_filter", &self.notify_filter)
            .finish()
    }
}

#[derive(Debug, Clone)]
struct RegValueEntry {
    name: String,
    value: RegValueData,
}

#[derive(Debug, Clone)]
struct RegKeyNode {
    name: String,
    class: String,
    volatile: bool,
    last_write_time: u64,
    values: BTreeMap<String, RegValueEntry>,
    subkeys: BTreeMap<String, RegKeyNode>,
}

impl RegKeyNode {
    fn new(name: impl Into<String>, class: impl Into<String>, volatile: bool, now: u64) -> Self {
        Self {
            name: name.into(),
            class: class.into(),
            volatile,
            last_write_time: now,
            values: BTreeMap::new(),
            subkeys: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone)]
struct OpenKeyHandle {
    root: HKey,
    segments: Vec<String>,
    sam_desired: u32,
}

/// In-memory Win32 Registry hive tree with handle table, WOW64 view redirection,
/// and live `RegNotifyChangeKeyValue` watcher callbacks.
#[derive(Debug, Clone)]
pub struct RegistryStore {
    roots: BTreeMap<HKey, RegKeyNode>,
    handles: BTreeMap<HKey, OpenKeyHandle>,
    watchers: Vec<RegWatcher>,
    next_handle: HKey,
    next_watch_id: WatchId,
    clock_ticks: u64,
    default_wow64_32bit: bool,
}

impl Default for RegistryStore {
    fn default() -> Self {
        Self::new()
    }
}

impl RegistryStore {
    /// Creates a new registry store seeded with the five standard root hives.
    pub fn new() -> Self {
        let mut roots = BTreeMap::new();
        let initial_ts = 133_500_000_000_000_000u64;
        for &(hkey, name) in &[
            (HKEY_CLASSES_ROOT, "HKEY_CLASSES_ROOT"),
            (HKEY_CURRENT_USER, "HKEY_CURRENT_USER"),
            (HKEY_LOCAL_MACHINE, "HKEY_LOCAL_MACHINE"),
            (HKEY_USERS, "HKEY_USERS"),
            (HKEY_CURRENT_CONFIG, "HKEY_CURRENT_CONFIG"),
        ] {
            roots.insert(hkey, RegKeyNode::new(name, "", false, initial_ts));
        }

        let mut store = Self {
            roots,
            handles: BTreeMap::new(),
            watchers: Vec::new(),
            next_handle: 0x0000_0100,
            next_watch_id: 1,
            clock_ticks: initial_ts,
            default_wow64_32bit: false,
        };

        // Pre-populate standard HKLM\SOFTWARE and HKLM\SOFTWARE\WOW6432Node roots.
        let _ = store.RegCreateKeyExW(
            HKEY_LOCAL_MACHINE,
            "SOFTWARE\\WOW6432Node",
            0,
            "",
            REG_OPTION_NON_VOLATILE,
            KEY_ALL_ACCESS,
        );
        let _ = store.RegCreateKeyExW(
            HKEY_CURRENT_USER,
            "Software",
            0,
            "",
            REG_OPTION_NON_VOLATILE,
            KEY_ALL_ACCESS,
        );
        store
    }

    /// Configures whether opens without an explicit `KEY_WOW64_64KEY` / `KEY_WOW64_32KEY`
    /// flag default to the 32-bit WOW64 view (emulating a 32-bit process on Win64).
    pub fn set_default_wow64_32bit(&mut self, enabled: bool) {
        self.default_wow64_32bit = enabled;
    }

    fn next_timestamp(&mut self) -> u64 {
        self.clock_ticks = self.clock_ticks.wrapping_add(10_000);
        self.clock_ticks
    }

    fn alloc_handle(&mut self, root: HKey, segments: Vec<String>, sam_desired: u32) -> HKey {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(4);
        self.handles.insert(
            h,
            OpenKeyHandle {
                root,
                segments,
                sam_desired,
            },
        );
        h
    }

    fn resolve_base(&self, hkey: HKey) -> Result<(HKey, Vec<String>, u32), LStatus> {
        if self.roots.contains_key(&hkey) {
            return Ok((hkey, Vec::new(), KEY_ALL_ACCESS));
        }
        match self.handles.get(&hkey) {
            Some(open) => Ok((open.root, open.segments.clone(), open.sam_desired)),
            None => Err(ERROR_INVALID_HANDLE),
        }
    }

    fn resolve_target_path(
        &self,
        hkey: HKey,
        subkey: &str,
        sam_desired: u32,
    ) -> Result<(HKey, Vec<String>), LStatus> {
        let (root, mut base_segments, _) = self.resolve_base(hkey)?;
        for part in subkey.split('\\') {
            if !part.is_empty() {
                base_segments.push(part.to_string());
            }
        }
        let redirected = self.apply_wow64_redirection(root, base_segments, sam_desired);
        Ok((root, redirected))
    }

    fn apply_wow64_redirection(
        &self,
        root: HKey,
        segments: Vec<String>,
        sam_desired: u32,
    ) -> Vec<String> {
        let use_32 = if (sam_desired & KEY_WOW64_64KEY) != 0 {
            false
        } else if (sam_desired & KEY_WOW64_32KEY) != 0 {
            true
        } else {
            self.default_wow64_32bit
        };

        if !use_32 {
            return segments;
        }

        // Standard Win64 WOW64 redirector:
        // HKLM\SOFTWARE\<rest> -> HKLM\SOFTWARE\WOW6432Node\<rest>
        if root == HKEY_LOCAL_MACHINE
            && !segments.is_empty()
            && segments[0].eq_ignore_ascii_case("SOFTWARE")
        {
            let already_redirected = segments
                .get(1)
                .is_some_and(|s| s.eq_ignore_ascii_case("WOW6432Node"));
            if !already_redirected {
                let mut out = Vec::with_capacity(segments.len() + 1);
                out.push(segments[0].clone());
                out.push("WOW6432Node".to_string());
                out.extend_from_slice(&segments[1..]);
                return out;
            }
        }

        // HKCR\CLSID\<rest> or HKCR\Interface\<rest> -> HKCR\WOW6432Node\<same>
        if root == HKEY_CLASSES_ROOT
            && !segments.is_empty()
            && (segments[0].eq_ignore_ascii_case("CLSID")
                || segments[0].eq_ignore_ascii_case("Interface"))
        {
            let mut out = Vec::with_capacity(segments.len() + 1);
            out.push("WOW6432Node".to_string());
            out.extend_from_slice(&segments);
            return out;
        }

        segments
    }

    fn get_node(&self, root: HKey, segments: &[String]) -> Option<&RegKeyNode> {
        let mut node = self.roots.get(&root)?;
        for seg in segments {
            node = node.subkeys.get(&seg.to_ascii_lowercase())?;
        }
        Some(node)
    }

    fn get_node_mut(&mut self, root: HKey, segments: &[String]) -> Option<&mut RegKeyNode> {
        let mut node = self.roots.get_mut(&root)?;
        for seg in segments {
            node = node.subkeys.get_mut(&seg.to_ascii_lowercase())?;
        }
        Some(node)
    }

    fn format_path(root: HKey, segments: &[String]) -> String {
        let root_name = match root {
            HKEY_CLASSES_ROOT => "HKEY_CLASSES_ROOT",
            HKEY_CURRENT_USER => "HKEY_CURRENT_USER",
            HKEY_LOCAL_MACHINE => "HKEY_LOCAL_MACHINE",
            HKEY_USERS => "HKEY_USERS",
            HKEY_CURRENT_CONFIG => "HKEY_CURRENT_CONFIG",
            _ => "HKEY_UNKNOWN",
        };
        if segments.is_empty() {
            root_name.to_string()
        } else {
            format!("{}\\{}", root_name, segments.join("\\"))
        }
    }

    fn notify_change(
        &self,
        root: HKey,
        segments: &[String],
        value_name: Option<String>,
        filter_bit: u32,
    ) {
        let changed_display = Self::format_path(root, segments);
        let changed_lower = changed_display.to_ascii_lowercase();
        let watchers_snapshot = self.watchers.clone();
        for w in &watchers_snapshot {
            if (w.notify_filter & filter_bit) == 0 {
                continue;
            }
            let matches = if changed_lower == w.watched_key_lower {
                true
            } else if w.watch_subtree {
                changed_lower
                    .strip_prefix(&w.watched_key_lower)
                    .is_some_and(|rest| rest.starts_with('\\'))
            } else {
                false
            };
            if matches {
                let event = RegChangeEvent {
                    watch_id: w.id,
                    watched_path: w.watched_path_display.clone(),
                    changed_path: changed_display.clone(),
                    value_name: value_name.clone(),
                    notify_filter: filter_bit,
                };
                (w.callback)(&event);
            }
        }
    }

    /// `RegOpenKeyExW`: opens an existing registry key and returns its handle.
    pub fn RegOpenKeyExW(
        &mut self,
        hkey: HKey,
        subkey: &str,
        _options: u32,
        sam_desired: u32,
    ) -> Result<HKey, LStatus> {
        let (root, segments) = self.resolve_target_path(hkey, subkey, sam_desired)?;
        if self.get_node(root, &segments).is_none() {
            return Err(ERROR_FILE_NOT_FOUND);
        }
        let effective_sam = if sam_desired == 0 {
            KEY_READ
        } else {
            sam_desired
        };
        Ok(self.alloc_handle(root, segments, effective_sam))
    }

    /// `RegCreateKeyExW`: creates a key (and any missing intermediate keys) or
    /// opens it if it already exists, returning `(handle, disposition)`.
    pub fn RegCreateKeyExW(
        &mut self,
        hkey: HKey,
        subkey: &str,
        reserved: u32,
        class: &str,
        options: u32,
        sam_desired: u32,
    ) -> Result<(HKey, u32), LStatus> {
        if reserved != 0 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let (root, segments) = self.resolve_target_path(hkey, subkey, sam_desired)?;
        let now = self.next_timestamp();
        let volatile = (options & REG_OPTION_VOLATILE) != 0;

        let mut created_any = false;
        let mut node = self.roots.get_mut(&root).ok_or(ERROR_INVALID_HANDLE)?;
        for (idx, seg) in segments.iter().enumerate() {
            let key_lower = seg.to_ascii_lowercase();
            let is_leaf = idx + 1 == segments.len();
            if !node.subkeys.contains_key(&key_lower) {
                if node.volatile && !volatile {
                    return Err(ERROR_CHILD_MUST_BE_VOLATILE);
                }
                let leaf_class = if is_leaf { class } else { "" };
                node.subkeys.insert(
                    key_lower.clone(),
                    RegKeyNode::new(seg.clone(), leaf_class, volatile, now),
                );
                node.last_write_time = now;
                created_any = true;
            }
            node = node
                .subkeys
                .get_mut(&key_lower)
                .ok_or(ERROR_FILE_NOT_FOUND)?;
        }

        let effective_sam = if sam_desired == 0 {
            KEY_ALL_ACCESS
        } else {
            sam_desired
        };
        let handle = self.alloc_handle(root, segments.clone(), effective_sam);
        let disposition = if created_any {
            if !segments.is_empty() {
                let parent = &segments[..segments.len() - 1];
                self.notify_change(root, parent, None, REG_NOTIFY_CHANGE_NAME);
            }
            self.notify_change(root, &segments, None, REG_NOTIFY_CHANGE_NAME);
            REG_CREATED_NEW_KEY
        } else {
            REG_OPENED_EXISTING_KEY
        };
        Ok((handle, disposition))
    }

    /// `RegCloseKey`: closes an open handle and detaches any watchers bound to it.
    pub fn RegCloseKey(&mut self, hkey: HKey) -> LStatus {
        if self.roots.contains_key(&hkey) {
            return ERROR_SUCCESS;
        }
        if self.handles.remove(&hkey).is_some() {
            self.watchers.retain(|w| w.hkey != hkey);
            ERROR_SUCCESS
        } else {
            ERROR_INVALID_HANDLE
        }
    }

    /// `RegQueryValueExW`: retrieves a named value (empty string for default value).
    pub fn RegQueryValueExW(
        &self,
        hkey: HKey,
        value_name: &str,
    ) -> Result<RegValueData, LStatus> {
        let (root, segments, sam) = self.resolve_base(hkey)?;
        if (sam & KEY_QUERY_VALUE) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        let node = self.get_node(root, &segments).ok_or(ERROR_KEY_DELETED)?;
        let key_lower = value_name.to_ascii_lowercase();
        node.values
            .get(&key_lower)
            .map(|entry| entry.value.clone())
            .ok_or(ERROR_FILE_NOT_FOUND)
    }

    /// `RegSetValueExW`: creates or replaces a named value and triggers
    /// `REG_NOTIFY_CHANGE_LAST_SET` watchers.
    pub fn RegSetValueExW(
        &mut self,
        hkey: HKey,
        value_name: &str,
        value_type: u32,
        data: &[u8],
    ) -> LStatus {
        let (root, segments, sam) = match self.resolve_base(hkey) {
            Ok(v) => v,
            Err(e) => return e,
        };
        if (sam & KEY_SET_VALUE) == 0 {
            return ERROR_ACCESS_DENIED;
        }
        let now = self.next_timestamp();
        let Some(node) = self.get_node_mut(root, &segments) else {
            return ERROR_KEY_DELETED;
        };
        let key_lower = value_name.to_ascii_lowercase();
        node.values.insert(
            key_lower,
            RegValueEntry {
                name: value_name.to_string(),
                value: RegValueData {
                    value_type,
                    data: data.to_vec(),
                },
            },
        );
        node.last_write_time = now;
        self.notify_change(
            root,
            &segments,
            Some(value_name.to_string()),
            REG_NOTIFY_CHANGE_LAST_SET,
        );
        ERROR_SUCCESS
    }

    /// Convenience helper to write a typed `RegValueData`.
    pub fn set_value_data(&mut self, hkey: HKey, value_name: &str, value: &RegValueData) -> LStatus {
        self.RegSetValueExW(hkey, value_name, value.value_type, &value.data)
    }

    /// `RegDeleteValueW`: removes a named value from the specified key.
    pub fn RegDeleteValueW(&mut self, hkey: HKey, value_name: &str) -> LStatus {
        let (root, segments, sam) = match self.resolve_base(hkey) {
            Ok(v) => v,
            Err(e) => return e,
        };
        if (sam & KEY_SET_VALUE) == 0 {
            return ERROR_ACCESS_DENIED;
        }
        let now = self.next_timestamp();
        let Some(node) = self.get_node_mut(root, &segments) else {
            return ERROR_KEY_DELETED;
        };
        let key_lower = value_name.to_ascii_lowercase();
        if node.values.remove(&key_lower).is_none() {
            return ERROR_FILE_NOT_FOUND;
        }
        node.last_write_time = now;
        self.notify_change(
            root,
            &segments,
            Some(value_name.to_string()),
            REG_NOTIFY_CHANGE_LAST_SET,
        );
        ERROR_SUCCESS
    }

    /// `RegDeleteKeyExW`: deletes a leaf subkey (fails with `ERROR_ACCESS_DENIED`
    /// if the subkey still has children, matching Win32 semantics).
    pub fn RegDeleteKeyExW(
        &mut self,
        hkey: HKey,
        subkey: &str,
        sam_desired: u32,
        reserved: u32,
    ) -> LStatus {
        if reserved != 0 || subkey.is_empty() {
            return ERROR_INVALID_PARAMETER;
        }
        let (root, segments) = match self.resolve_target_path(hkey, subkey, sam_desired) {
            Ok(v) => v,
            Err(e) => return e,
        };
        if segments.is_empty() {
            return ERROR_ACCESS_DENIED;
        }
        let parent_segments = &segments[..segments.len() - 1];
        let leaf_lower = segments[segments.len() - 1].to_ascii_lowercase();
        let now = self.next_timestamp();

        let Some(parent) = self.get_node_mut(root, parent_segments) else {
            return ERROR_FILE_NOT_FOUND;
        };
        let Some(target) = parent.subkeys.get(&leaf_lower) else {
            return ERROR_FILE_NOT_FOUND;
        };
        if !target.subkeys.is_empty() {
            return ERROR_ACCESS_DENIED;
        }
        parent.subkeys.remove(&leaf_lower);
        parent.last_write_time = now;
        self.notify_change(root, parent_segments, None, REG_NOTIFY_CHANGE_NAME);
        ERROR_SUCCESS
    }

    /// `RegDeleteTreeW`: recursively deletes a subkey and all of its descendants.
    /// If `subkey` is `None` or `Some("")`, clears all subkeys and values under `hkey`.
    pub fn RegDeleteTreeW(&mut self, hkey: HKey, subkey: Option<&str>) -> LStatus {
        let (root, base_segments, sam) = match self.resolve_base(hkey) {
            Ok(v) => v,
            Err(e) => return e,
        };
        if (sam & (DELETE | KEY_SET_VALUE | KEY_CREATE_SUB_KEY)) == 0 {
            return ERROR_ACCESS_DENIED;
        }
        let now = self.next_timestamp();
        match subkey {
            None | Some("") => {
                let Some(node) = self.get_node_mut(root, &base_segments) else {
                    return ERROR_KEY_DELETED;
                };
                node.subkeys.clear();
                node.values.clear();
                node.last_write_time = now;
                self.notify_change(
                    root,
                    &base_segments,
                    None,
                    REG_NOTIFY_CHANGE_NAME | REG_NOTIFY_CHANGE_LAST_SET,
                );
                ERROR_SUCCESS
            }
            Some(sub) => {
                let (target_root, segments) = match self.resolve_target_path(hkey, sub, sam) {
                    Ok(v) => v,
                    Err(e) => return e,
                };
                if segments.is_empty() {
                    return ERROR_ACCESS_DENIED;
                }
                let parent_segments = &segments[..segments.len() - 1];
                let leaf_lower = segments[segments.len() - 1].to_ascii_lowercase();
                let Some(parent) = self.get_node_mut(target_root, parent_segments) else {
                    return ERROR_FILE_NOT_FOUND;
                };
                if parent.subkeys.remove(&leaf_lower).is_none() {
                    return ERROR_FILE_NOT_FOUND;
                }
                parent.last_write_time = now;
                self.notify_change(target_root, parent_segments, None, REG_NOTIFY_CHANGE_NAME);
                ERROR_SUCCESS
            }
        }
    }

    /// `RegEnumKeyExW`: enumerates the subkey at zero-based `index`.
    pub fn RegEnumKeyExW(&self, hkey: HKey, index: u32) -> Result<RegEnumKeyInfo, LStatus> {
        let (root, segments, sam) = self.resolve_base(hkey)?;
        if (sam & KEY_ENUMERATE_SUB_KEYS) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        let node = self.get_node(root, &segments).ok_or(ERROR_KEY_DELETED)?;
        let Some((_, child)) = node.subkeys.iter().nth(index as usize) else {
            return Err(ERROR_NO_MORE_ITEMS);
        };
        Ok(RegEnumKeyInfo {
            name: child.name.clone(),
            class: child.class.clone(),
            last_write_time: child.last_write_time,
        })
    }

    /// `RegEnumValueW`: enumerates the value at zero-based `index`.
    pub fn RegEnumValueW(&self, hkey: HKey, index: u32) -> Result<RegEnumValueInfo, LStatus> {
        let (root, segments, sam) = self.resolve_base(hkey)?;
        if (sam & KEY_QUERY_VALUE) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        let node = self.get_node(root, &segments).ok_or(ERROR_KEY_DELETED)?;
        let Some((_, entry)) = node.values.iter().nth(index as usize) else {
            return Err(ERROR_NO_MORE_ITEMS);
        };
        Ok(RegEnumValueInfo {
            name: entry.name.clone(),
            value_type: entry.value.value_type,
            data: entry.value.data.clone(),
        })
    }

    /// `RegQueryInfoKeyW`: returns subkey/value counts, max lengths, class, and last write time.
    pub fn RegQueryInfoKeyW(&self, hkey: HKey) -> Result<RegKeyInfo, LStatus> {
        let (root, segments, sam) = self.resolve_base(hkey)?;
        if (sam & KEY_QUERY_VALUE) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        let node = self.get_node(root, &segments).ok_or(ERROR_KEY_DELETED)?;
        let max_subkey_len = node
            .subkeys
            .values()
            .map(|c| c.name.encode_utf16().count() as u32)
            .max()
            .unwrap_or(0);
        let max_class_len = node
            .subkeys
            .values()
            .map(|c| c.class.encode_utf16().count() as u32)
            .max()
            .unwrap_or(0);
        let max_value_name_len = node
            .values
            .values()
            .map(|v| v.name.encode_utf16().count() as u32)
            .max()
            .unwrap_or(0);
        let max_value_len = node
            .values
            .values()
            .map(|v| v.value.data.len() as u32)
            .max()
            .unwrap_or(0);

        Ok(RegKeyInfo {
            class: node.class.clone(),
            subkey_count: node.subkeys.len() as u32,
            max_subkey_len,
            max_class_len,
            value_count: node.values.len() as u32,
            max_value_name_len,
            max_value_len,
            last_write_time: node.last_write_time,
        })
    }

    /// `RegNotifyChangeKeyValue`: registers a live callback invoked whenever matching
    /// changes happen on `hkey` (or its subtree when `watch_subtree` is true).
    pub fn RegNotifyChangeKeyValue<F>(
        &mut self,
        hkey: HKey,
        watch_subtree: bool,
        notify_filter: u32,
        callback: F,
    ) -> Result<WatchId, LStatus>
    where
        F: Fn(&RegChangeEvent) + Send + Sync + 'static,
    {
        let valid_mask = REG_NOTIFY_CHANGE_NAME
            | REG_NOTIFY_CHANGE_ATTRIBUTES
            | REG_NOTIFY_CHANGE_LAST_SET
            | REG_NOTIFY_CHANGE_SECURITY;
        if notify_filter == 0 || (notify_filter & !valid_mask) != 0 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let (root, segments, sam) = self.resolve_base(hkey)?;
        if (sam & KEY_NOTIFY) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        if self.get_node(root, &segments).is_none() {
            return Err(ERROR_KEY_DELETED);
        }
        let display = Self::format_path(root, &segments);
        let id = self.next_watch_id;
        self.next_watch_id = self.next_watch_id.wrapping_add(1);
        self.watchers.push(RegWatcher {
            id,
            hkey,
            watched_key_lower: display.to_ascii_lowercase(),
            watched_path_display: display,
            watch_subtree,
            notify_filter,
            callback: Arc::new(callback),
        });
        Ok(id)
    }

    /// Detaches a previously registered `RegNotifyChangeKeyValue` watcher by ID.
    pub fn unregister_watch(&mut self, watch_id: WatchId) -> bool {
        let before = self.watchers.len();
        self.watchers.retain(|w| w.id != watch_id);
        self.watchers.len() != before
    }

    /// Returns the resolved canonical path for an open handle (useful for diagnostics).
    pub fn handle_path(&self, hkey: HKey) -> Option<String> {
        let (root, segments, _) = self.resolve_base(hkey).ok()?;
        Some(Self::format_path(root, &segments))
    }
}

fn encode_utf16le_nul(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity((s.len() + 1) * 2);
    for unit in s.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn decode_utf16le_nul(bytes: &[u8]) -> Option<String> {
    if bytes.len() % 2 != 0 {
        return None;
    }
    let mut units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    if let Some(pos) = units.iter().position(|&u| u == 0) {
        units.truncate(pos);
    }
    Some(String::from_utf16_lossy(&units))
}
