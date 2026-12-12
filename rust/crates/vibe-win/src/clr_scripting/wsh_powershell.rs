//! Windows Script Host (`wscript.exe` / `cscript.exe`) and PowerShell
//! (`powershell.exe` / `pwsh`) mini-pipeline and cmdlet engine.
//!
//! Zero external dependencies, pure in-memory virtual state, safe on `x86_64`
//! and `wasm32-unknown-unknown`.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

// ============================================================================
// Shared Errors and Path / Registry Utilities
// ============================================================================

/// Error returned by Windows Script Host operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WshError {
    NotFound(String),
    RegistryError(String),
    FileSystemError(String),
    InvalidArgument(String),
    ProcessError(String),
    ScriptError(String),
}

impl fmt::Display for WshError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            WshError::NotFound(m) => write!(f, "not found: {m}"),
            WshError::RegistryError(m) => write!(f, "registry error: {m}"),
            WshError::FileSystemError(m) => write!(f, "filesystem error: {m}"),
            WshError::InvalidArgument(m) => write!(f, "invalid argument: {m}"),
            WshError::ProcessError(m) => write!(f, "process error: {m}"),
            WshError::ScriptError(m) => write!(f, "script error: {m}"),
        }
    }
}

impl std::error::Error for WshError {}

/// Normalize a Windows path to use backslashes and collapse redundant separators.
pub fn normalize_win_path(path: &str) -> String {
    let replaced = path.trim().replace('/', "\\");
    if replaced.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(replaced.len());
    let chars: Vec<char> = replaced.chars().collect();
    let mut i = 0;
    // Preserve leading UNC prefix `\\` if present.
    if chars.len() >= 2 && chars[0] == '\\' && chars[1] == '\\' {
        out.push_str("\\\\");
        i = 2;
    }
    let mut prev_slash = false;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '\\' {
            if !prev_slash {
                out.push('\\');
                prev_slash = true;
            }
        } else {
            out.push(ch);
            prev_slash = false;
        }
        i += 1;
    }
    // Strip trailing backslash unless it is a drive root like `C:\` or root `\`.
    if out.len() > 3 && out.ends_with('\\') {
        out.pop();
    } else if out.len() == 2 && out.as_bytes()[1] == b':' {
        out.push('\\');
    }
    out
}

fn path_key(path: &str) -> String {
    normalize_win_path(path).to_ascii_lowercase()
}

/// Normalize a registry path, expanding common WSH hive abbreviations (`HKLM`, `HKCU`, etc.)
/// and PowerShell drive prefixes (`HKLM:\`, `HKCU:\`).
pub fn normalize_reg_path(path: &str) -> String {
    let trimmed = path.trim().replace('/', "\\");
    // Strip PowerShell provider prefix if present (e.g. `HKLM:\Software` -> `HKLM\Software`).
    let cleaned = if let Some(idx) = trimmed.find(":\\") {
        let prefix = &trimmed[..idx];
        let rest = &trimmed[idx + 2..];
        format!("{prefix}\\{rest}")
    } else {
        trimmed
    };
    let (hive, rest) = match cleaned.find('\\') {
        Some(idx) => (&cleaned[..idx], &cleaned[idx + 1..]),
        None => (cleaned.as_str(), ""),
    };
    let full_hive = match hive.to_ascii_uppercase().as_str() {
        "HKLM" | "HKEY_LOCAL_MACHINE" => "HKEY_LOCAL_MACHINE",
        "HKCU" | "HKEY_CURRENT_USER" => "HKEY_CURRENT_USER",
        "HKCR" | "HKEY_CLASSES_ROOT" => "HKEY_CLASSES_ROOT",
        "HKU" | "HKEY_USERS" => "HKEY_USERS",
        "HKCC" | "HKEY_CURRENT_CONFIG" => "HKEY_CURRENT_CONFIG",
        _ => hive,
    };
    if rest.is_empty() {
        full_hive.to_string()
    } else {
        format!("{full_hive}\\{}", rest.trim_end_matches('\\'))
    }
}

fn reg_key_lower(path: &str) -> String {
    normalize_reg_path(path).to_ascii_lowercase()
}

/// Simple case-insensitive wildcard match supporting `*` and `?`.
pub fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let t: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None, 0usize);

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            pi += 1;
            star_t = ti;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

// ============================================================================
// Windows Script Host (wscript.exe / cscript.exe)
// ============================================================================

/// Execution mode for Windows Script Host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WshHostMode {
    /// `wscript.exe`: windowed host.
    WScript,
    /// `cscript.exe`: console host.
    CScript,
}

/// Registry value stored in `WshShell`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegValue {
    RegSz(String),
    RegExpandSz(String),
    RegDword(u32),
    RegBinary(Vec<u8>),
    RegMultiSz(Vec<String>),
}

impl RegValue {
    pub fn type_name(&self) -> &'static str {
        match self {
            RegValue::RegSz(_) => "REG_SZ",
            RegValue::RegExpandSz(_) => "REG_EXPAND_SZ",
            RegValue::RegDword(_) => "REG_DWORD",
            RegValue::RegBinary(_) => "REG_BINARY",
            RegValue::RegMultiSz(_) => "REG_MULTI_SZ",
        }
    }

    pub fn display_string(&self) -> String {
        match self {
            RegValue::RegSz(s) | RegValue::RegExpandSz(s) => s.clone(),
            RegValue::RegDword(v) => v.to_string(),
            RegValue::RegBinary(b) => {
                let mut s = String::with_capacity(b.len() * 2);
                for byte in b {
                    s.push_str(&format!("{byte:02X}"));
                }
                s
            }
            RegValue::RegMultiSz(v) => v.join("\n"),
        }
    }
}

/// Windows `.lnk` / `.url` shortcut created via `WScript.Shell.CreateShortcut`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WshShortcut {
    pub full_name: String,
    pub target_path: String,
    pub arguments: String,
    pub working_directory: String,
    pub description: String,
    pub icon_location: String,
    pub hotkey: String,
    pub window_style: u32,
}

impl WshShortcut {
    pub fn new(full_name: impl Into<String>) -> Self {
        Self {
            full_name: normalize_win_path(&full_name.into()),
            target_path: String::new(),
            arguments: String::new(),
            working_directory: String::new(),
            description: String::new(),
            icon_location: String::new(),
            hotkey: String::new(),
            window_style: 1,
        }
    }

    /// Serialize shortcut metadata into a compact text representation stored in the virtual FS.
    pub fn serialize_metadata(&self) -> String {
        format!(
            "[WshShortcut]\nTargetPath={}\nArguments={}\nWorkingDirectory={}\nDescription={}\nIconLocation={}\nHotkey={}\nWindowStyle={}\n",
            self.target_path,
            self.arguments,
            self.working_directory,
            self.description,
            self.icon_location,
            self.hotkey,
            self.window_style
        )
    }
}

/// Output captured by `WScript.Shell.Exec`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WshExecResult {
    pub process_id: u32,
    pub status: u32,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// Mode for `FileSystemObject::open_text_file`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextStreamMode {
    ForReading = 1,
    ForWriting = 2,
    ForAppending = 8,
}

/// In-memory text stream returned by `CreateTextFile` / `OpenTextFile`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextStream {
    pub path: String,
    pub mode: TextStreamMode,
    buffer: String,
    read_pos: usize,
    closed: bool,
}

impl TextStream {
    fn new(path: String, mode: TextStreamMode, initial: String) -> Self {
        Self {
            path,
            mode,
            buffer: initial,
            read_pos: 0,
            closed: false,
        }
    }

    pub fn at_end_of_stream(&self) -> bool {
        self.read_pos >= self.buffer.len()
    }

    pub fn read_all(&mut self) -> Result<String, WshError> {
        if self.closed {
            return Err(WshError::FileSystemError("stream is closed".to_string()));
        }
        if self.mode != TextStreamMode::ForReading {
            return Err(WshError::FileSystemError("stream is not open for reading".to_string()));
        }
        let rest = self.buffer[self.read_pos..].to_string();
        self.read_pos = self.buffer.len();
        Ok(rest)
    }

    pub fn read_line(&mut self) -> Result<String, WshError> {
        if self.closed {
            return Err(WshError::FileSystemError("stream is closed".to_string()));
        }
        if self.mode != TextStreamMode::ForReading {
            return Err(WshError::FileSystemError("stream is not open for reading".to_string()));
        }
        if self.at_end_of_stream() {
            return Err(WshError::FileSystemError("input past end of file".to_string()));
        }
        let rest = &self.buffer[self.read_pos..];
        if let Some(nl) = rest.find('\n') {
            let line = rest[..nl].trim_end_matches('\r').to_string();
            self.read_pos += nl + 1;
            Ok(line)
        } else {
            let line = rest.trim_end_matches('\r').to_string();
            self.read_pos = self.buffer.len();
            Ok(line)
        }
    }

    pub fn write(&mut self, text: &str) -> Result<(), WshError> {
        if self.closed {
            return Err(WshError::FileSystemError("stream is closed".to_string()));
        }
        if self.mode == TextStreamMode::ForReading {
            return Err(WshError::FileSystemError("stream is read-only".to_string()));
        }
        self.buffer.push_str(text);
        Ok(())
    }

    pub fn write_line(&mut self, text: &str) -> Result<(), WshError> {
        self.write(text)?;
        self.write("\r\n")
    }

    pub fn close(&mut self) {
        self.closed = true;
    }

    pub fn contents(&self) -> &str {
        &self.buffer
    }
}

/// Entry returned when enumerating a directory in `FileSystemObject`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FsEntry {
    pub full_name: String,
    pub name: String,
    pub is_directory: bool,
    pub length: usize,
}

/// Implementation of `Scripting.FileSystemObject`.
#[derive(Debug, Clone)]
pub struct FileSystemObject {
    /// Lowercase normalized path -> (canonical path, bytes).
    files: BTreeMap<String, (String, Vec<u8>)>,
    /// Lowercase normalized path -> canonical folder path.
    folders: BTreeMap<String, String>,
}

impl Default for FileSystemObject {
    fn default() -> Self {
        Self::new()
    }
}

impl FileSystemObject {
    pub fn new() -> Self {
        let mut fso = Self {
            files: BTreeMap::new(),
            folders: BTreeMap::new(),
        };
        for dir in [
            "C:\\",
            "C:\\Windows",
            "C:\\Windows\\System32",
            "C:\\Windows\\Temp",
            "C:\\Users",
            "C:\\Users\\Default",
            "C:\\Users\\vida",
            "C:\\Users\\vida\\Desktop",
            "C:\\Users\\vida\\Documents",
            "C:\\Users\\vida\\AppData",
            "C:\\Users\\vida\\AppData\\Roaming",
            "C:\\Users\\vida\\AppData\\Local",
            "C:\\Program Files",
        ] {
            let _ = fso.create_folder(dir);
        }
        fso
    }

    fn ensure_parent_folders(&mut self, path: &str) {
        let norm = normalize_win_path(path);
        let mut parts: Vec<&str> = norm.split('\\').filter(|p| !p.is_empty()).collect();
        if parts.len() <= 1 {
            return;
        }
        parts.pop();
        let mut accum = String::new();
        for (idx, part) in parts.iter().enumerate() {
            if idx == 0 {
                accum.push_str(part);
                if accum.ends_with(':') {
                    accum.push('\\');
                }
            } else {
                if !accum.ends_with('\\') {
                    accum.push('\\');
                }
                accum.push_str(part);
            }
            let key = path_key(&accum);
            self.folders.entry(key).or_insert_with(|| accum.clone());
        }
    }

    pub fn file_exists(&self, path: &str) -> bool {
        self.files.contains_key(&path_key(path))
    }

    pub fn folder_exists(&self, path: &str) -> bool {
        self.folders.contains_key(&path_key(path))
    }

    pub fn build_path(&self, base: &str, name: &str) -> String {
        let b = base.trim_end_matches(['\\', '/']);
        let n = name.trim_start_matches(['\\', '/']);
        if b.is_empty() {
            return normalize_win_path(n);
        }
        if n.is_empty() {
            return normalize_win_path(b);
        }
        normalize_win_path(&format!("{b}\\{n}"))
    }

    pub fn get_file_name(&self, path: &str) -> String {
        let norm = normalize_win_path(path);
        let trimmed = norm.trim_end_matches('\\');
        if trimmed.len() == 2 && trimmed.ends_with(':') {
            return String::new();
        }
        match trimmed.rfind('\\') {
            Some(idx) => trimmed[idx + 1..].to_string(),
            None => trimmed.to_string(),
        }
    }

    pub fn get_base_name(&self, path: &str) -> String {
        let file_name = self.get_file_name(path);
        match file_name.rfind('.') {
            Some(idx) if idx > 0 => file_name[..idx].to_string(),
            _ => file_name,
        }
    }

    pub fn get_extension_name(&self, path: &str) -> String {
        let file_name = self.get_file_name(path);
        match file_name.rfind('.') {
            Some(idx) if idx + 1 < file_name.len() => file_name[idx + 1..].to_string(),
            _ => String::new(),
        }
    }

    pub fn get_parent_folder_name(&self, path: &str) -> String {
        let norm = normalize_win_path(path);
        let trimmed = norm.trim_end_matches('\\');
        match trimmed.rfind('\\') {
            Some(idx) => {
                let parent = &trimmed[..idx];
                if parent.len() == 2 && parent.ends_with(':') {
                    format!("{parent}\\")
                } else {
                    parent.to_string()
                }
            }
            None => String::new(),
        }
    }

    pub fn create_folder(&mut self, path: &str) -> Result<(), WshError> {
        let norm = normalize_win_path(path);
        if norm.is_empty() {
            return Err(WshError::InvalidArgument("empty folder path".to_string()));
        }
        self.ensure_parent_folders(&norm);
        self.folders.insert(path_key(&norm), norm);
        Ok(())
    }

    pub fn write_file_bytes(&mut self, path: &str, bytes: Vec<u8>) -> Result<(), WshError> {
        let norm = normalize_win_path(path);
        if norm.is_empty() {
            return Err(WshError::InvalidArgument("empty file path".to_string()));
        }
        self.ensure_parent_folders(&norm);
        self.files.insert(path_key(&norm), (norm, bytes));
        Ok(())
    }

    pub fn write_file_text(&mut self, path: &str, text: &str) -> Result<(), WshError> {
        self.write_file_bytes(path, text.as_bytes().to_vec())
    }

    pub fn read_file_text(&self, path: &str) -> Result<String, WshError> {
        let key = path_key(path);
        let (_, bytes) = self
            .files
            .get(&key)
            .ok_or_else(|| WshError::NotFound(format!("file not found: {path}")))?;
        Ok(String::from_utf8_lossy(bytes).into_owned())
    }

    pub fn delete_file(&mut self, path: &str) -> Result<(), WshError> {
        let key = path_key(path);
        if self.files.remove(&key).is_none() {
            return Err(WshError::NotFound(format!("file not found: {path}")));
        }
        Ok(())
    }

    pub fn copy_file(&mut self, src: &str, dst: &str, overwrite: bool) -> Result<(), WshError> {
        let src_key = path_key(src);
        let (_, bytes) = self
            .files
            .get(&src_key)
            .ok_or_else(|| WshError::NotFound(format!("source file not found: {src}")))?
            .clone();
        if !overwrite && self.file_exists(dst) {
            return Err(WshError::FileSystemError(format!(
                "destination already exists: {dst}"
            )));
        }
        self.write_file_bytes(dst, bytes)
    }

    pub fn create_text_file(&mut self, path: &str, overwrite: bool) -> Result<TextStream, WshError> {
        if !overwrite && self.file_exists(path) {
            return Err(WshError::FileSystemError(format!(
                "file already exists: {path}"
            )));
        }
        let norm = normalize_win_path(path);
        self.write_file_bytes(&norm, Vec::new())?;
        Ok(TextStream::new(norm, TextStreamMode::ForWriting, String::new()))
    }

    pub fn open_text_file(
        &mut self,
        path: &str,
        mode: TextStreamMode,
        create: bool,
    ) -> Result<TextStream, WshError> {
        let norm = normalize_win_path(path);
        let exists = self.file_exists(&norm);
        if !exists {
            if create && mode != TextStreamMode::ForReading {
                self.write_file_bytes(&norm, Vec::new())?;
            } else {
                return Err(WshError::NotFound(format!("file not found: {path}")));
            }
        }
        let initial = match mode {
            TextStreamMode::ForReading | TextStreamMode::ForAppending => {
                self.read_file_text(&norm).unwrap_or_default()
            }
            TextStreamMode::ForWriting => String::new(),
        };
        Ok(TextStream::new(norm, mode, initial))
    }

    /// Flush a `TextStream` back into the virtual filesystem.
    pub fn commit_text_stream(&mut self, stream: &TextStream) -> Result<(), WshError> {
        if stream.mode == TextStreamMode::ForReading {
            return Ok(());
        }
        self.write_file_text(&stream.path, stream.contents())
    }

    /// Enumerate direct children (or recursive children) of a folder.
    pub fn list_children(&self, folder: &str, recurse: bool) -> Vec<FsEntry> {
        let norm = normalize_win_path(folder);
        let prefix_lower = {
            let mut k = path_key(&norm);
            if !k.ends_with('\\') {
                k.push('\\');
            }
            k
        };
        let mut entries = Vec::new();
        let mut seen = BTreeSet::new();

        for (k, canon) in &self.folders {
            if let Some(rel) = k.strip_prefix(&prefix_lower) {
                if rel.is_empty() {
                    continue;
                }
                if !recurse && rel.contains('\\') {
                    continue;
                }
                if seen.insert(k.clone()) {
                    entries.push(FsEntry {
                        full_name: canon.clone(),
                        name: self.get_file_name(canon),
                        is_directory: true,
                        length: 0,
                    });
                }
            }
        }

        for (k, (canon, bytes)) in &self.files {
            if let Some(rel) = k.strip_prefix(&prefix_lower) {
                if rel.is_empty() {
                    continue;
                }
                if !recurse && rel.contains('\\') {
                    continue;
                }
                if seen.insert(k.clone()) {
                    entries.push(FsEntry {
                        full_name: canon.clone(),
                        name: self.get_file_name(canon),
                        is_directory: false,
                        length: bytes.len(),
                    });
                }
            }
        }

        entries
    }
}

/// Implementation of `WScript.Network`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WshNetwork {
    pub computer_name: String,
    pub user_name: String,
    pub user_domain: String,
    mapped_drives: BTreeMap<String, String>,
}

impl Default for WshNetwork {
    fn default() -> Self {
        Self::new("VIBEOS-PC", "vida", "WORKGROUP")
    }
}

impl WshNetwork {
    pub fn new(
        computer_name: impl Into<String>,
        user_name: impl Into<String>,
        user_domain: impl Into<String>,
    ) -> Self {
        Self {
            computer_name: computer_name.into(),
            user_name: user_name.into(),
            user_domain: user_domain.into(),
            mapped_drives: BTreeMap::new(),
        }
    }

    pub fn computer_name(&self) -> &str {
        &self.computer_name
    }

    pub fn user_name(&self) -> &str {
        &self.user_name
    }

    pub fn user_domain(&self) -> &str {
        &self.user_domain
    }

    pub fn map_network_drive(&mut self, local_name: &str, remote_name: &str) -> Result<(), WshError> {
        let drive = local_name.trim().to_ascii_uppercase();
        if drive.len() != 2 || !drive.ends_with(':') {
            return Err(WshError::InvalidArgument(format!(
                "invalid drive letter: {local_name}"
            )));
        }
        self.mapped_drives.insert(drive, remote_name.to_string());
        Ok(())
    }

    pub fn remove_network_drive(&mut self, local_name: &str) -> Result<(), WshError> {
        let drive = local_name.trim().to_ascii_uppercase();
        if self.mapped_drives.remove(&drive).is_none() {
            return Err(WshError::NotFound(format!("mapped drive not found: {drive}")));
        }
        Ok(())
    }

    pub fn enum_network_drives(&self) -> Vec<(String, String)> {
        self.mapped_drives
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect()
    }
}

/// Implementation of `WScript.Shell`.
#[derive(Debug, Clone)]
pub struct WshShell {
    /// Lowercase env key -> (canonical key, value).
    env: BTreeMap<String, (String, String)>,
    /// Lowercase normalized registry path -> (canonical path, RegValue).
    registry: BTreeMap<String, (String, RegValue)>,
    /// Lowercase special folder name -> path.
    special_folders: BTreeMap<String, String>,
    /// Lowercase shortcut path -> WshShortcut.
    shortcuts: BTreeMap<String, WshShortcut>,
    /// Current working directory.
    current_directory: String,
    /// Log of commands invoked via `Run` and `Exec`.
    pub command_log: Vec<String>,
    next_pid: u32,
}

impl Default for WshShell {
    fn default() -> Self {
        Self::new()
    }
}

impl WshShell {
    pub fn new() -> Self {
        let mut shell = Self {
            env: BTreeMap::new(),
            registry: BTreeMap::new(),
            special_folders: BTreeMap::new(),
            shortcuts: BTreeMap::new(),
            current_directory: "C:\\Users\\vida".to_string(),
            command_log: Vec::new(),
            next_pid: 4100,
        };

        // Standard Windows environment variables.
        for (k, v) in [
            ("SystemRoot", "C:\\Windows"),
            ("windir", "C:\\Windows"),
            ("SystemDrive", "C:"),
            ("ComSpec", "C:\\Windows\\System32\\cmd.exe"),
            ("PATH", "C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\WindowsPowerShell\\v1.0"),
            ("TEMP", "C:\\Windows\\Temp"),
            ("TMP", "C:\\Windows\\Temp"),
            ("USERPROFILE", "C:\\Users\\vida"),
            ("USERNAME", "vida"),
            ("USERDOMAIN", "WORKGROUP"),
            ("COMPUTERNAME", "VIBEOS-PC"),
            ("APPDATA", "C:\\Users\\vida\\AppData\\Roaming"),
            ("LOCALAPPDATA", "C:\\Users\\vida\\AppData\\Local"),
            ("ProgramFiles", "C:\\Program Files"),
            ("OS", "Windows_NT"),
        ] {
            shell.set_env(k, v);
        }

        // Standard WScript.Shell.SpecialFolders entries.
        for (name, path) in [
            ("Desktop", "C:\\Users\\vida\\Desktop"),
            ("MyDocuments", "C:\\Users\\vida\\Documents"),
            ("Programs", "C:\\Users\\vida\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs"),
            ("StartMenu", "C:\\Users\\vida\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu"),
            ("Startup", "C:\\Users\\vida\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"),
            ("Favorites", "C:\\Users\\vida\\Favorites"),
            ("Fonts", "C:\\Windows\\Fonts"),
            ("AppData", "C:\\Users\\vida\\AppData\\Roaming"),
            ("AllUsersDesktop", "C:\\Users\\Public\\Desktop"),
            ("AllUsersPrograms", "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs"),
            ("AllUsersStartMenu", "C:\\ProgramData\\Microsoft\\Windows\\Start Menu"),
            ("AllUsersStartup", "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"),
            ("Templates", "C:\\Users\\vida\\AppData\\Roaming\\Microsoft\\Windows\\Templates"),
            ("Recent", "C:\\Users\\vida\\AppData\\Roaming\\Microsoft\\Windows\\Recent"),
            ("SendTo", "C:\\Users\\vida\\AppData\\Roaming\\Microsoft\\Windows\\SendTo"),
        ] {
            shell
                .special_folders
                .insert(name.to_ascii_lowercase(), path.to_string());
        }

        // Seed default Windows NT CurrentVersion registry values.
        let _ = shell.reg_write(
            "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProductName",
            RegValue::RegSz("Windows 11 Pro".to_string()),
        );
        let _ = shell.reg_write(
            "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\CurrentBuild",
            RegValue::RegSz("22621".to_string()),
        );

        shell
    }

    pub fn set_env(&mut self, name: &str, value: &str) {
        self.env.insert(
            name.to_ascii_lowercase(),
            (name.to_string(), value.to_string()),
        );
    }

    pub fn get_env(&self, name: &str) -> Option<&str> {
        self.env
            .get(&name.to_ascii_lowercase())
            .map(|(_, v)| v.as_str())
    }

    pub fn all_env(&self) -> Vec<(String, String)> {
        self.env.values().cloned().collect()
    }

    pub fn current_directory(&self) -> &str {
        &self.current_directory
    }

    pub fn set_current_directory(&mut self, dir: &str) {
        self.current_directory = normalize_win_path(dir);
    }

    /// Expand `%VAR%` environment references case-insensitively.
    /// Unknown `%VAR%` references are left untouched, matching Windows behavior.
    pub fn expand_environment_strings(&self, input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        let bytes = input.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if let Some(rel_end) = input[i + 1..].find('%') {
                    let var_name = &input[i + 1..i + 1 + rel_end];
                    if !var_name.is_empty() {
                        if let Some(val) = self.get_env(var_name) {
                            out.push_str(val);
                            i += rel_end + 2;
                            continue;
                        }
                    }
                    out.push('%');
                    out.push_str(var_name);
                    out.push('%');
                    i += rel_end + 2;
                    continue;
                }
            }
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        out
    }

    /// Read a registry value by path (e.g. `HKLM\SOFTWARE\...\ValueName`).
    pub fn reg_read(&self, key_path: &str) -> Result<&RegValue, WshError> {
        let k = reg_key_lower(key_path);
        self.registry
            .get(&k)
            .map(|(_, v)| v)
            .ok_or_else(|| WshError::RegistryError(format!("unable to open registry key: {key_path}")))
    }

    /// Write a registry value at `key_path`.
    pub fn reg_write(&mut self, key_path: &str, value: RegValue) -> Result<(), WshError> {
        let norm = normalize_reg_path(key_path);
        if norm.is_empty() {
            return Err(WshError::InvalidArgument("empty registry path".to_string()));
        }
        self.registry.insert(norm.to_ascii_lowercase(), (norm, value));
        Ok(())
    }

    /// Delete a registry value or key prefix.
    pub fn reg_delete(&mut self, key_path: &str) -> Result<(), WshError> {
        let k = reg_key_lower(key_path);
        if self.registry.remove(&k).is_some() {
            return Ok(());
        }
        // If `key_path` refers to a key prefix (ending with `\` or having child values), remove children.
        let prefix = format!("{k}\\");
        let to_remove: Vec<String> = self
            .registry
            .keys()
            .filter(|entry| entry.starts_with(&prefix))
            .cloned()
            .collect();
        if to_remove.is_empty() {
            return Err(WshError::RegistryError(format!(
                "unable to remove registry key: {key_path}"
            )));
        }
        for rk in to_remove {
            self.registry.remove(&rk);
        }
        Ok(())
    }

    /// Return all direct values stored under a registry key path (used by PowerShell `Get-ItemProperty`).
    pub fn reg_list_values(&self, key_path: &str) -> Vec<(String, RegValue)> {
        let prefix = format!("{}\\", reg_key_lower(key_path));
        let mut out = Vec::new();
        for (k, (canon, val)) in &self.registry {
            if let Some(rel) = k.strip_prefix(&prefix) {
                if !rel.contains('\\') {
                    let value_name = canon
                        .rsplit('\\')
                        .next()
                        .unwrap_or(rel)
                        .to_string();
                    out.push((value_name, val.clone()));
                }
            }
        }
        out
    }

    /// Check whether a registry key or value exists.
    pub fn reg_exists(&self, key_path: &str) -> bool {
        let k = reg_key_lower(key_path);
        if self.registry.contains_key(&k) {
            return true;
        }
        let prefix = format!("{k}\\");
        self.registry.keys().any(|entry| entry.starts_with(&prefix))
    }

    /// Create a new `WshShortcut` descriptor (`.lnk` or `.url`).
    pub fn create_shortcut(&self, path: &str) -> Result<WshShortcut, WshError> {
        let norm = normalize_win_path(path);
        let lower = norm.to_ascii_lowercase();
        if !lower.ends_with(".lnk") && !lower.ends_with(".url") {
            return Err(WshError::InvalidArgument(format!(
                "shortcut path must end with .lnk or .url: {path}"
            )));
        }
        Ok(WshShortcut::new(norm))
    }

    /// Persist a `WshShortcut` into `WshShell` and the virtual `FileSystemObject`.
    pub fn save_shortcut(
        &mut self,
        shortcut: WshShortcut,
        fso: &mut FileSystemObject,
    ) -> Result<(), WshError> {
        let content = shortcut.serialize_metadata();
        fso.write_file_text(&shortcut.full_name, &content)?;
        self.shortcuts
            .insert(path_key(&shortcut.full_name), shortcut);
        Ok(())
    }

    pub fn get_shortcut(&self, path: &str) -> Option<&WshShortcut> {
        self.shortcuts.get(&path_key(path))
    }

    /// Resolve a WSH `SpecialFolders` name (case-insensitive).
    pub fn special_folders(&self, name: &str) -> Option<&str> {
        self.special_folders
            .get(&name.to_ascii_lowercase())
            .map(|s| s.as_str())
    }

    /// Execute a command via `WScript.Shell.Run`.
    pub fn run(
        &mut self,
        command: &str,
        _window_style: u32,
        _wait_on_return: bool,
    ) -> Result<i32, WshError> {
        let expanded = self.expand_environment_strings(command);
        if expanded.trim().is_empty() {
            return Err(WshError::InvalidArgument("empty command".to_string()));
        }
        self.command_log.push(expanded);
        Ok(0)
    }

    /// Execute a command via `WScript.Shell.Exec` and capture simulated output.
    pub fn exec(&mut self, command: &str) -> Result<WshExecResult, WshError> {
        let expanded = self.expand_environment_strings(command);
        let trimmed = expanded.trim();
        if trimmed.is_empty() {
            return Err(WshError::InvalidArgument("empty command".to_string()));
        }
        self.command_log.push(trimmed.to_string());
        let pid = self.next_pid;
        self.next_pid += 4;

        let lower = trimmed.to_ascii_lowercase();
        let (exit_code, stdout, stderr) = if lower.starts_with("cmd /c echo ")
            || lower.starts_with("cmd.exe /c echo ")
        {
            let idx = lower.find("echo ").unwrap() + 5;
            (0, format!("{}\r\n", &trimmed[idx..]), String::new())
        } else if lower == "hostname" {
            let host = self.get_env("COMPUTERNAME").unwrap_or("VIBEOS-PC");
            (0, format!("{host}\r\n"), String::new())
        } else if lower == "whoami" {
            let dom = self.get_env("USERDOMAIN").unwrap_or("WORKGROUP");
            let user = self.get_env("USERNAME").unwrap_or("vida");
            (
                0,
                format!("{}\\{}\r\n", dom.to_ascii_lowercase(), user),
                String::new(),
            )
        } else {
            (0, String::new(), String::new())
        };

        Ok(WshExecResult {
            process_id: pid,
            status: 1,
            exit_code,
            stdout,
            stderr,
        })
    }
}

/// Windows Script Host runtime (`wscript.exe` / `cscript.exe`).
#[derive(Debug, Clone)]
pub struct WshRuntime {
    pub mode: WshHostMode,
    pub version: String,
    pub script_name: String,
    pub arguments: Vec<String>,
    pub stdout: Vec<String>,
    pub shell: WshShell,
    pub fso: FileSystemObject,
    pub network: WshNetwork,
}

impl Default for WshRuntime {
    fn default() -> Self {
        Self::new(WshHostMode::CScript)
    }
}

impl WshRuntime {
    pub fn new(mode: WshHostMode) -> Self {
        Self {
            mode,
            version: "5.812".to_string(),
            script_name: String::new(),
            arguments: Vec::new(),
            stdout: Vec::new(),
            shell: WshShell::new(),
            fso: FileSystemObject::new(),
            network: WshNetwork::default(),
        }
    }

    pub fn host_executable(&self) -> &'static str {
        match self.mode {
            WshHostMode::WScript => "wscript.exe",
            WshHostMode::CScript => "cscript.exe",
        }
    }

    pub fn echo(&mut self, message: impl Into<String>) {
        self.stdout.push(message.into());
    }

    /// Resolve a WSH ProgID passed to `WScript.CreateObject`.
    pub fn resolve_prog_id(&self, prog_id: &str) -> Result<&'static str, WshError> {
        match prog_id.trim().to_ascii_lowercase().as_str() {
            "wscript.shell" => Ok("WScript.Shell"),
            "scripting.filesystemobject" => Ok("Scripting.FileSystemObject"),
            "wscript.network" => Ok("WScript.Network"),
            _ => Err(WshError::NotFound(format!("unknown ProgID: {prog_id}"))),
        }
    }
}

// ============================================================================
// PowerShell Mini-Pipeline and Cmdlet Engine (powershell.exe / pwsh)
// ============================================================================

/// Error returned by the PowerShell parser or pipeline evaluator.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PsError {
    ParseError(String),
    UnknownCmdlet(String),
    ParameterError(String),
    RuntimeError(String),
}

impl fmt::Display for PsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PsError::ParseError(m) => write!(f, "parse error: {m}"),
            PsError::UnknownCmdlet(m) => write!(f, "unknown cmdlet: {m}"),
            PsError::ParameterError(m) => write!(f, "parameter error: {m}"),
            PsError::RuntimeError(m) => write!(f, "runtime error: {m}"),
        }
    }
}

impl std::error::Error for PsError {}

/// Ordered property bag representing a PowerShell object.
#[derive(Debug, Clone, PartialEq)]
pub struct PsObject {
    pub type_name: String,
    pub properties: Vec<(String, PsValue)>,
}

impl PsObject {
    pub fn new(type_name: impl Into<String>) -> Self {
        Self {
            type_name: type_name.into(),
            properties: Vec::new(),
        }
    }

    pub fn set(&mut self, name: impl Into<String>, value: PsValue) {
        let name = name.into();
        for (k, v) in &mut self.properties {
            if k.eq_ignore_ascii_case(&name) {
                *v = value;
                return;
            }
        }
        self.properties.push((name, value));
    }

    pub fn get(&self, name: &str) -> Option<&PsValue> {
        self.properties
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v)
    }
}

/// Dynamic value flowing through the PowerShell object pipeline.
#[derive(Debug, Clone, PartialEq)]
pub enum PsValue {
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    String(String),
    Array(Vec<PsValue>),
    Object(PsObject),
}

impl PsValue {
    pub fn as_str_lossy(&self) -> String {
        match self {
            PsValue::Null => String::new(),
            PsValue::Bool(b) => if *b { "True" } else { "False" }.to_string(),
            PsValue::Int(i) => i.to_string(),
            PsValue::Float(f) => format!("{f}"),
            PsValue::String(s) => s.clone(),
            PsValue::Array(items) => items
                .iter()
                .map(|v| v.as_str_lossy())
                .collect::<Vec<_>>()
                .join(" "),
            PsValue::Object(obj) => {
                let pairs: Vec<String> = obj
                    .properties
                    .iter()
                    .map(|(k, v)| format!("{k}={}", v.as_str_lossy()))
                    .collect();
                format!("@{{{}}}", pairs.join("; "))
            }
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            PsValue::Int(i) => Some(*i as f64),
            PsValue::Float(f) => Some(*f),
            PsValue::String(s) => s.trim().parse::<f64>().ok(),
            PsValue::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
            _ => None,
        }
    }

    pub fn as_i64(&self) -> Option<i64> {
        match self {
            PsValue::Int(i) => Some(*i),
            PsValue::Float(f) => Some(*f as i64),
            PsValue::String(s) => s.trim().parse::<i64>().ok(),
            PsValue::Bool(b) => Some(if *b { 1 } else { 0 }),
            _ => None,
        }
    }

    pub fn is_truthy(&self) -> bool {
        match self {
            PsValue::Null => false,
            PsValue::Bool(b) => *b,
            PsValue::Int(i) => *i != 0,
            PsValue::Float(f) => *f != 0.0 && !f.is_nan(),
            PsValue::String(s) => !s.is_empty(),
            PsValue::Array(a) => !a.is_empty(),
            PsValue::Object(_) => true,
        }
    }

    pub fn get_property(&self, name: &str) -> Option<PsValue> {
        match self {
            PsValue::Object(obj) => obj.get(name).cloned(),
            PsValue::String(s) if name.eq_ignore_ascii_case("Length") => {
                Some(PsValue::Int(s.len() as i64))
            }
            PsValue::Array(a)
                if name.eq_ignore_ascii_case("Count") || name.eq_ignore_ascii_case("Length") =>
            {
                Some(PsValue::Int(a.len() as i64))
            }
            _ => None,
        }
    }
}

/// Simulated process entry for `Get-Process`.
#[derive(Debug, Clone, PartialEq)]
pub struct PsProcess {
    pub id: u32,
    pub name: String,
    pub cpu: f64,
    pub working_set: u64,
    pub responding: bool,
}

impl PsProcess {
    pub fn to_ps_object(&self) -> PsObject {
        let mut obj = PsObject::new("System.Diagnostics.Process");
        obj.set("Id", PsValue::Int(self.id as i64));
        obj.set("Name", PsValue::String(self.name.clone()));
        obj.set("CPU", PsValue::Float(self.cpu));
        obj.set("WorkingSet", PsValue::Int(self.working_set as i64));
        obj.set("Responding", PsValue::Bool(self.responding));
        obj
    }
}

/// Simulated service entry for `Get-Service`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PsService {
    pub name: String,
    pub display_name: String,
    pub status: String,
    pub start_type: String,
}

impl PsService {
    pub fn to_ps_object(&self) -> PsObject {
        let mut obj = PsObject::new("System.ServiceProcess.ServiceController");
        obj.set("Name", PsValue::String(self.name.clone()));
        obj.set("DisplayName", PsValue::String(self.display_name.clone()));
        obj.set("Status", PsValue::String(self.status.clone()));
        obj.set("StartType", PsValue::String(self.start_type.clone()));
        obj
    }
}

/// Token produced by the PowerShell lexer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PsToken {
    Word(String),
    SingleQuoted(String),
    DoubleQuoted(String),
    Parameter(String),
    Variable(String),
    ScriptBlock(String),
    Pipe,
    Comma,
    Semicolon,
    Assign,
}

/// Tokenize a PowerShell command line into `PsToken`s.
pub fn tokenize_powershell(input: &str) -> Result<Vec<PsToken>, PsError> {
    let chars: Vec<char> = input.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        match ch {
            '|' => {
                tokens.push(PsToken::Pipe);
                i += 1;
            }
            ',' => {
                tokens.push(PsToken::Comma);
                i += 1;
            }
            ';' => {
                tokens.push(PsToken::Semicolon);
                i += 1;
            }
            '=' => {
                tokens.push(PsToken::Assign);
                i += 1;
            }
            '\'' => {
                i += 1;
                let mut s = String::new();
                let mut closed = false;
                while i < chars.len() {
                    if chars[i] == '\'' {
                        if i + 1 < chars.len() && chars[i + 1] == '\'' {
                            s.push('\'');
                            i += 2;
                        } else {
                            i += 1;
                            closed = true;
                            break;
                        }
                    } else {
                        s.push(chars[i]);
                        i += 1;
                    }
                }
                if !closed {
                    return Err(PsError::ParseError("unterminated single-quoted string".to_string()));
                }
                tokens.push(PsToken::SingleQuoted(s));
            }
            '"' => {
                i += 1;
                let mut s = String::new();
                let mut closed = false;
                while i < chars.len() {
                    if chars[i] == '`' && i + 1 < chars.len() {
                        i += 1;
                        match chars[i] {
                            'n' => s.push('\n'),
                            'r' => s.push('\r'),
                            't' => s.push('\t'),
                            other => s.push(other),
                        }
                        i += 1;
                    } else if chars[i] == '"' {
                        i += 1;
                        closed = true;
                        break;
                    } else {
                        s.push(chars[i]);
                        i += 1;
                    }
                }
                if !closed {
                    return Err(PsError::ParseError("unterminated double-quoted string".to_string()));
                }
                tokens.push(PsToken::DoubleQuoted(s));
            }
            '{' => {
                i += 1;
                let mut depth = 1usize;
                let mut block = String::new();
                while i < chars.len() && depth > 0 {
                    if chars[i] == '{' {
                        depth += 1;
                        block.push('{');
                    } else if chars[i] == '}' {
                        depth -= 1;
                        if depth > 0 {
                            block.push('}');
                        }
                    } else {
                        block.push(chars[i]);
                    }
                    i += 1;
                }
                if depth != 0 {
                    return Err(PsError::ParseError("unterminated script block".to_string()));
                }
                tokens.push(PsToken::ScriptBlock(block.trim().to_string()));
            }
            '$' => {
                i += 1;
                let mut name = String::new();
                while i < chars.len()
                    && (chars[i].is_ascii_alphanumeric()
                        || matches!(chars[i], '_' | ':' | '.'))
                {
                    name.push(chars[i]);
                    i += 1;
                }
                if name.is_empty() {
                    return Err(PsError::ParseError("expected variable name after '$'".to_string()));
                }
                tokens.push(PsToken::Variable(name));
            }
            '-' => {
                // Distinguish negative number (`-5`) from parameter (`-Name`).
                if i + 1 < chars.len() && chars[i + 1].is_ascii_digit() {
                    let mut word = String::from("-");
                    i += 1;
                    while i < chars.len()
                        && !chars[i].is_whitespace()
                        && !matches!(chars[i], '|' | ',' | ';')
                    {
                        word.push(chars[i]);
                        i += 1;
                    }
                    tokens.push(PsToken::Word(word));
                } else {
                    i += 1;
                    let mut param = String::new();
                    while i < chars.len()
                        && (chars[i].is_ascii_alphanumeric() || matches!(chars[i], '_' | '-'))
                    {
                        param.push(chars[i]);
                        i += 1;
                    }
                    if param.is_empty() {
                        tokens.push(PsToken::Word("-".to_string()));
                    } else {
                        tokens.push(PsToken::Parameter(param));
                    }
                }
            }
            _ => {
                let mut word = String::new();
                while i < chars.len()
                    && !chars[i].is_whitespace()
                    && !matches!(chars[i], '|' | ',' | ';' | '=' | '{' | '}')
                {
                    word.push(chars[i]);
                    i += 1;
                }
                tokens.push(PsToken::Word(word));
            }
        }
    }

    Ok(tokens)
}

/// Parsed argument in a PowerShell pipeline stage.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PsArg {
    Word(String),
    SingleQuoted(String),
    DoubleQuoted(String),
    Variable(String),
    ScriptBlock(String),
    List(Vec<PsArg>),
}

/// One cmdlet invocation in a pipeline (`Cmdlet -Param Val ...`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PsPipelineStage {
    pub cmdlet: String,
    pub named: Vec<(String, Option<PsArg>)>,
    pub positional: Vec<PsArg>,
}

/// Parsed PowerShell pipeline.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PsPipeline {
    pub stages: Vec<PsPipelineStage>,
}

fn parse_arg_list(tokens: &[PsToken], idx: &mut usize) -> Result<PsArg, PsError> {
    let first = parse_single_arg(tokens, idx)?;
    if *idx < tokens.len() && tokens[*idx] == PsToken::Comma {
        let mut items = vec![first];
        while *idx < tokens.len() && tokens[*idx] == PsToken::Comma {
            *idx += 1;
            items.push(parse_single_arg(tokens, idx)?);
        }
        Ok(PsArg::List(items))
    } else {
        Ok(first)
    }
}

fn parse_single_arg(tokens: &[PsToken], idx: &mut usize) -> Result<PsArg, PsError> {
    if *idx >= tokens.len() {
        return Err(PsError::ParseError("unexpected end of argument".to_string()));
    }
    let arg = match &tokens[*idx] {
        PsToken::Word(w) => PsArg::Word(w.clone()),
        PsToken::SingleQuoted(s) => PsArg::SingleQuoted(s.clone()),
        PsToken::DoubleQuoted(s) => PsArg::DoubleQuoted(s.clone()),
        PsToken::Variable(v) => PsArg::Variable(v.clone()),
        PsToken::ScriptBlock(b) => PsArg::ScriptBlock(b.clone()),
        other => {
            return Err(PsError::ParseError(format!(
                "unexpected token in argument position: {other:?}"
            )));
        }
    };
    *idx += 1;
    Ok(arg)
}

/// Parse a token slice representing a single pipeline (separated by `|`).
pub fn parse_pipeline(tokens: &[PsToken]) -> Result<PsPipeline, PsError> {
    if tokens.is_empty() {
        return Ok(PsPipeline { stages: Vec::new() });
    }
    let mut stages = Vec::new();
    let mut i = 0;
    while i < tokens.len() {
        if tokens[i] == PsToken::Pipe {
            return Err(PsError::ParseError("empty pipeline stage".to_string()));
        }
        let cmdlet = match &tokens[i] {
            PsToken::Word(w) => {
                i += 1;
                w.clone()
            }
            PsToken::Variable(v) => {
                // Standalone variable evaluation (e.g. `$env:PATH` or `$PSVersionTable`).
                i += 1;
                format!("${v}")
            }
            other => {
                return Err(PsError::ParseError(format!(
                    "expected cmdlet name, found {other:?}"
                )));
            }
        };

        let mut named = Vec::new();
        let mut positional = Vec::new();

        while i < tokens.len() && tokens[i] != PsToken::Pipe {
            match &tokens[i] {
                PsToken::Parameter(p) => {
                    let pname = p.clone();
                    i += 1;
                    // Consume an argument if the next token is not another parameter or pipe.
                    if i < tokens.len()
                        && !matches!(tokens[i], PsToken::Parameter(_) | PsToken::Pipe)
                    {
                        let val = parse_arg_list(tokens, &mut i)?;
                        named.push((pname, Some(val)));
                    } else {
                        named.push((pname, None));
                    }
                }
                PsToken::Comma => {
                    i += 1;
                }
                _ => {
                    let val = parse_arg_list(tokens, &mut i)?;
                    positional.push(val);
                }
            }
        }

        stages.push(PsPipelineStage {
            cmdlet,
            named,
            positional,
        });

        if i < tokens.len() && tokens[i] == PsToken::Pipe {
            i += 1;
            if i >= tokens.len() {
                return Err(PsError::ParseError("trailing pipe '|'".to_string()));
            }
        }
    }

    Ok(PsPipeline { stages })
}

/// PowerShell mini-pipeline and cmdlet engine.
#[derive(Debug, Clone)]
pub struct PowerShellEngine {
    pub wsh: WshRuntime,
    pub processes: Vec<PsProcess>,
    pub services: Vec<PsService>,
    variables: BTreeMap<String, PsValue>,
}

impl Default for PowerShellEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl PowerShellEngine {
    pub fn new() -> Self {
        Self::from_wsh(WshRuntime::new(WshHostMode::CScript))
    }

    pub fn from_wsh(wsh: WshRuntime) -> Self {
        let mut engine = Self {
            wsh,
            processes: vec![
                PsProcess {
                    id: 4,
                    name: "System".to_string(),
                    cpu: 12.5,
                    working_set: 262_144,
                    responding: true,
                },
                PsProcess {
                    id: 612,
                    name: "svchost".to_string(),
                    cpu: 4.2,
                    working_set: 33_554_432,
                    responding: true,
                },
                PsProcess {
                    id: 1420,
                    name: "explorer".to_string(),
                    cpu: 18.7,
                    working_set: 89_128_960,
                    responding: true,
                },
                PsProcess {
                    id: 2048,
                    name: "powershell".to_string(),
                    cpu: 2.1,
                    working_set: 67_108_864,
                    responding: true,
                },
            ],
            services: vec![
                PsService {
                    name: "EventLog".to_string(),
                    display_name: "Windows Event Log".to_string(),
                    status: "Running".to_string(),
                    start_type: "Automatic".to_string(),
                },
                PsService {
                    name: "LanmanWorkstation".to_string(),
                    display_name: "Workstation".to_string(),
                    status: "Running".to_string(),
                    start_type: "Automatic".to_string(),
                },
                PsService {
                    name: "Spooler".to_string(),
                    display_name: "Print Spooler".to_string(),
                    status: "Stopped".to_string(),
                    start_type: "Manual".to_string(),
                },
                PsService {
                    name: "WinRM".to_string(),
                    display_name: "Windows Remote Management".to_string(),
                    status: "Stopped".to_string(),
                    start_type: "Manual".to_string(),
                },
            ],
            variables: BTreeMap::new(),
        };

        let mut ps_ver = PsObject::new("System.Management.Automation.PSVersionHashTable");
        ps_ver.set("PSVersion", PsValue::String("5.1.22621.2506".to_string()));
        ps_ver.set("PSEdition", PsValue::String("Desktop".to_string()));
        ps_ver.set("BuildVersion", PsValue::String("10.0.22621.2506".to_string()));
        ps_ver.set("CLRVersion", PsValue::String("4.0.30319.42000".to_string()));
        ps_ver.set("Platform", PsValue::String("Win32NT".to_string()));
        engine.set_variable("PSVersionTable", PsValue::Object(ps_ver));
        engine.set_variable("true", PsValue::Bool(true));
        engine.set_variable("false", PsValue::Bool(false));
        engine.set_variable("null", PsValue::Null);

        engine
    }

    pub fn set_variable(&mut self, name: &str, value: PsValue) {
        if let Some(env_name) = name.strip_prefix("env:").or_else(|| name.strip_prefix("ENV:")) {
            self.wsh.shell.set_env(env_name, &value.as_str_lossy());
            return;
        }
        self.variables.insert(name.to_ascii_lowercase(), value);
    }

    pub fn get_variable(&self, name: &str, current_item: Option<&PsValue>) -> PsValue {
        // `$env:NAME`
        if let Some(rest) = name.get(..4) {
            if rest.eq_ignore_ascii_case("env:") {
                let env_key = &name[4..];
                return self
                    .wsh
                    .shell
                    .get_env(env_key)
                    .map(|s| PsValue::String(s.to_string()))
                    .unwrap_or(PsValue::Null);
            }
        }

        // Handle member access like `$_.Name` or `$PSVersionTable.PSVersion`.
        let mut parts = name.split('.');
        let root_name = parts.next().unwrap_or("");
        let mut current = if root_name == "_" || root_name.eq_ignore_ascii_case("PSItem") {
            current_item.cloned().unwrap_or(PsValue::Null)
        } else {
            self.variables
                .get(&root_name.to_ascii_lowercase())
                .cloned()
                .unwrap_or(PsValue::Null)
        };

        for prop in parts {
            current = current.get_property(prop).unwrap_or(PsValue::Null);
        }
        current
    }

    fn expand_double_quoted(&self, text: &str, current_item: Option<&PsValue>) -> String {
        let chars: Vec<char> = text.chars().collect();
        let mut out = String::with_capacity(text.len());
        let mut i = 0;
        while i < chars.len() {
            if chars[i] == '$' && i + 1 < chars.len() {
                let mut j = i + 1;
                let mut vname = String::new();
                while j < chars.len()
                    && (chars[j].is_ascii_alphanumeric() || matches!(chars[j], '_' | ':' | '.'))
                {
                    vname.push(chars[j]);
                    j += 1;
                }
                if !vname.is_empty() {
                    let val = self.get_variable(&vname, current_item);
                    out.push_str(&val.as_str_lossy());
                    i = j;
                    continue;
                }
            }
            out.push(chars[i]);
            i += 1;
        }
        out
    }

    fn eval_arg(&self, arg: &PsArg, current_item: Option<&PsValue>) -> PsValue {
        match arg {
            PsArg::SingleQuoted(s) => PsValue::String(s.clone()),
            PsArg::DoubleQuoted(s) => PsValue::String(self.expand_double_quoted(s, current_item)),
            PsArg::Variable(v) => self.get_variable(v, current_item),
            PsArg::ScriptBlock(b) => PsValue::String(b.clone()),
            PsArg::List(items) => PsValue::Array(
                items
                    .iter()
                    .map(|it| self.eval_arg(it, current_item))
                    .collect(),
            ),
            PsArg::Word(w) => {
                if let Ok(i) = w.parse::<i64>() {
                    PsValue::Int(i)
                } else if let Ok(f) = w.parse::<f64>() {
                    PsValue::Float(f)
                } else if w.eq_ignore_ascii_case("true") {
                    PsValue::Bool(true)
                } else if w.eq_ignore_ascii_case("false") {
                    PsValue::Bool(false)
                } else {
                    PsValue::String(w.clone())
                }
            }
        }
    }

    /// Execute one or more semicolon-separated PowerShell pipelines.
    pub fn execute(&mut self, script: &str) -> Result<Vec<PsValue>, PsError> {
        let tokens = tokenize_powershell(script)?;
        if tokens.is_empty() {
            return Ok(Vec::new());
        }

        // Split on top-level semicolons.
        let mut statements: Vec<&[PsToken]> = Vec::new();
        let mut start = 0;
        for (idx, tok) in tokens.iter().enumerate() {
            if *tok == PsToken::Semicolon {
                if idx > start {
                    statements.push(&tokens[start..idx]);
                }
                start = idx + 1;
            }
        }
        if start < tokens.len() {
            statements.push(&tokens[start..]);
        }

        let mut last_output = Vec::new();
        for stmt in statements {
            if stmt.len() >= 3 {
                if let (PsToken::Variable(var_name), PsToken::Assign) = (&stmt[0], &stmt[1]) {
                    let rhs_pipeline = parse_pipeline(&stmt[2..])?;
                    let vals = self.eval_pipeline(&rhs_pipeline)?;
                    let bound = match vals.len() {
                        0 => PsValue::Null,
                        1 => vals.into_iter().next().unwrap(),
                        _ => PsValue::Array(vals),
                    };
                    self.set_variable(var_name, bound);
                    last_output.clear();
                    continue;
                }
            }
            let pipeline = parse_pipeline(stmt)?;
            last_output = self.eval_pipeline(&pipeline)?;
        }
        Ok(last_output)
    }

    fn eval_pipeline(&mut self, pipeline: &PsPipeline) -> Result<Vec<PsValue>, PsError> {
        let mut stream: Vec<PsValue> = Vec::new();
        for stage in &pipeline.stages {
            stream = self.eval_stage(stage, stream)?;
        }
        Ok(stream)
    }

    fn resolve_cmdlet_alias(name: &str) -> String {
        match name.to_ascii_lowercase().as_str() {
            "gps" | "ps" => "get-process".to_string(),
            "gsv" => "get-service".to_string(),
            "gci" | "ls" | "dir" => "get-childitem".to_string(),
            "gp" => "get-itemproperty".to_string(),
            "sp" => "set-itemproperty".to_string(),
            "gc" | "cat" | "type" => "get-content".to_string(),
            "sc" => "set-content".to_string(),
            "echo" | "write" => "write-output".to_string(),
            "where" | "?" => "where-object".to_string(),
            "select" => "select-object".to_string(),
            "sort" => "sort-object".to_string(),
            "measure" => "measure-object".to_string(),
            other => other.to_string(),
        }
    }

    fn get_named_param<'a>(stage: &'a PsPipelineStage, names: &[&str]) -> Option<&'a Option<PsArg>> {
        stage
            .named
            .iter()
            .find(|(k, _)| names.iter().any(|n| k.eq_ignore_ascii_case(n)))
            .map(|(_, v)| v)
    }

    fn has_switch(stage: &PsPipelineStage, names: &[&str]) -> bool {
        stage
            .named
            .iter()
            .any(|(k, _)| names.iter().any(|n| k.eq_ignore_ascii_case(n)))
    }

    fn eval_stage(
        &mut self,
        stage: &PsPipelineStage,
        input: Vec<PsValue>,
    ) -> Result<Vec<PsValue>, PsError> {
        // Standalone variable expression like `$env:PATH` or `$PSVersionTable`.
        if let Some(var_name) = stage.cmdlet.strip_prefix('$') {
            return Ok(vec![self.get_variable(var_name, None)]);
        }

        let canonical = Self::resolve_cmdlet_alias(&stage.cmdlet);
        match canonical.as_str() {
            "get-process" => self.cmd_get_process(stage),
            "get-service" => self.cmd_get_service(stage),
            "get-childitem" => self.cmd_get_child_item(stage),
            "get-itemproperty" => self.cmd_get_item_property(stage),
            "set-itemproperty" => self.cmd_set_item_property(stage),
            "get-content" => self.cmd_get_content(stage),
            "set-content" => self.cmd_set_content(stage, input),
            "write-output" => self.cmd_write_output(stage, input),
            "test-path" => self.cmd_test_path(stage),
            "where-object" => self.cmd_where_object(stage, input),
            "select-object" => self.cmd_select_object(stage, input),
            "sort-object" => self.cmd_sort_object(stage, input),
            "measure-object" => self.cmd_measure_object(stage, input),
            _ => Err(PsError::UnknownCmdlet(stage.cmdlet.clone())),
        }
    }

    fn cmd_get_process(&self, stage: &PsPipelineStage) -> Result<Vec<PsValue>, PsError> {
        let name_filter = Self::get_named_param(stage, &["Name"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first())
            .map(|a| self.eval_arg(a, None).as_str_lossy());
        let id_filter = Self::get_named_param(stage, &["Id"])
            .and_then(|o| o.as_ref())
            .and_then(|a| self.eval_arg(a, None).as_i64());

        let mut out = Vec::new();
        for p in &self.processes {
            if let Some(ref pat) = name_filter {
                if !wildcard_match(pat, &p.name) {
                    continue;
                }
            }
            if let Some(id) = id_filter {
                if p.id as i64 != id {
                    continue;
                }
            }
            out.push(PsValue::Object(p.to_ps_object()));
        }
        Ok(out)
    }

    fn cmd_get_service(&self, stage: &PsPipelineStage) -> Result<Vec<PsValue>, PsError> {
        let name_filter = Self::get_named_param(stage, &["Name"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first())
            .map(|a| self.eval_arg(a, None).as_str_lossy());

        let mut out = Vec::new();
        for svc in &self.services {
            if let Some(ref pat) = name_filter {
                if !wildcard_match(pat, &svc.name) {
                    continue;
                }
            }
            out.push(PsValue::Object(svc.to_ps_object()));
        }
        Ok(out)
    }

    fn cmd_get_child_item(&self, stage: &PsPipelineStage) -> Result<Vec<PsValue>, PsError> {
        let path = Self::get_named_param(stage, &["Path", "LiteralPath"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first())
            .map(|a| self.eval_arg(a, None).as_str_lossy())
            .unwrap_or_else(|| self.wsh.shell.current_directory().to_string());
        let filter = Self::get_named_param(stage, &["Filter"])
            .and_then(|o| o.as_ref())
            .map(|a| self.eval_arg(a, None).as_str_lossy());
        let recurse = Self::has_switch(stage, &["Recurse"]);
        let only_files = Self::has_switch(stage, &["File"]);
        let only_dirs = Self::has_switch(stage, &["Directory"]);

        let entries = self.wsh.fso.list_children(&path, recurse);
        let mut out = Vec::new();
        for entry in entries {
            if only_files && entry.is_directory {
                continue;
            }
            if only_dirs && !entry.is_directory {
                continue;
            }
            if let Some(ref pat) = filter {
                if !wildcard_match(pat, &entry.name) {
                    continue;
                }
            }
            let type_name = if entry.is_directory {
                "System.IO.DirectoryInfo"
            } else {
                "System.IO.FileInfo"
            };
            let mut obj = PsObject::new(type_name);
            obj.set("Name", PsValue::String(entry.name));
            obj.set("FullName", PsValue::String(entry.full_name));
            obj.set("Length", PsValue::Int(entry.length as i64));
            obj.set("PSIsContainer", PsValue::Bool(entry.is_directory));
            out.push(PsValue::Object(obj));
        }
        Ok(out)
    }

    fn cmd_get_item_property(&self, stage: &PsPipelineStage) -> Result<Vec<PsValue>, PsError> {
        let path = Self::get_named_param(stage, &["Path", "LiteralPath"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first())
            .map(|a| self.eval_arg(a, None).as_str_lossy())
            .ok_or_else(|| PsError::ParameterError("Get-ItemProperty requires -Path".to_string()))?;
        let name = Self::get_named_param(stage, &["Name"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.get(1))
            .map(|a| self.eval_arg(a, None).as_str_lossy());

        let mut obj = PsObject::new("PSCustomObject");
        obj.set("PSPath", PsValue::String(normalize_reg_path(&path)));
        if let Some(ref prop_name) = name {
            let full = format!("{}\\{}", normalize_reg_path(&path), prop_name);
            let val = self
                .wsh
                .shell
                .reg_read(&full)
                .map_err(|e| PsError::RuntimeError(e.to_string()))?;
            obj.set(prop_name.clone(), reg_value_to_ps(val));
        } else {
            let values = self.wsh.shell.reg_list_values(&path);
            if values.is_empty() && !self.wsh.shell.reg_exists(&path) {
                return Err(PsError::RuntimeError(format!(
                    "registry path not found: {path}"
                )));
            }
            for (k, v) in values {
                obj.set(k, reg_value_to_ps(&v));
            }
        }
        Ok(vec![PsValue::Object(obj)])
    }

    fn cmd_set_item_property(&mut self, stage: &PsPipelineStage) -> Result<Vec<PsValue>, PsError> {
        let path = Self::get_named_param(stage, &["Path", "LiteralPath"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first())
            .map(|a| self.eval_arg(a, None).as_str_lossy())
            .ok_or_else(|| PsError::ParameterError("Set-ItemProperty requires -Path".to_string()))?;
        let name = Self::get_named_param(stage, &["Name"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.get(1))
            .map(|a| self.eval_arg(a, None).as_str_lossy())
            .ok_or_else(|| PsError::ParameterError("Set-ItemProperty requires -Name".to_string()))?;
        let value = Self::get_named_param(stage, &["Value"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.get(2))
            .map(|a| self.eval_arg(a, None))
            .ok_or_else(|| PsError::ParameterError("Set-ItemProperty requires -Value".to_string()))?;

        let reg_val = match value {
            PsValue::Int(i) if i >= 0 && i <= u32::MAX as i64 => RegValue::RegDword(i as u32),
            other => RegValue::RegSz(other.as_str_lossy()),
        };
        let full = format!("{}\\{}", normalize_reg_path(&path), name);
        self.wsh
            .shell
            .reg_write(&full, reg_val)
            .map_err(|e| PsError::RuntimeError(e.to_string()))?;
        Ok(Vec::new())
    }

    fn cmd_get_content(&self, stage: &PsPipelineStage) -> Result<Vec<PsValue>, PsError> {
        let path = Self::get_named_param(stage, &["Path", "LiteralPath"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first())
            .map(|a| self.eval_arg(a, None).as_str_lossy())
            .ok_or_else(|| PsError::ParameterError("Get-Content requires -Path".to_string()))?;
        let raw = Self::has_switch(stage, &["Raw"]);
        let total = Self::get_named_param(stage, &["TotalCount", "First", "Head"])
            .and_then(|o| o.as_ref())
            .and_then(|a| self.eval_arg(a, None).as_i64())
            .map(|n| n.max(0) as usize);

        let text = self
            .wsh
            .fso
            .read_file_text(&path)
            .map_err(|e| PsError::RuntimeError(e.to_string()))?;
        if raw {
            return Ok(vec![PsValue::String(text)]);
        }
        let mut lines: Vec<PsValue> = text
            .lines()
            .map(|l| PsValue::String(l.to_string()))
            .collect();
        if let Some(n) = total {
            lines.truncate(n);
        }
        Ok(lines)
    }

    fn cmd_set_content(
        &mut self,
        stage: &PsPipelineStage,
        input: Vec<PsValue>,
    ) -> Result<Vec<PsValue>, PsError> {
        let path = Self::get_named_param(stage, &["Path", "LiteralPath"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first())
            .map(|a| self.eval_arg(a, None).as_str_lossy())
            .ok_or_else(|| PsError::ParameterError("Set-Content requires -Path".to_string()))?;

        let value_arg = Self::get_named_param(stage, &["Value"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.get(1));

        let lines: Vec<String> = if let Some(arg) = value_arg {
            match self.eval_arg(arg, None) {
                PsValue::Array(items) => items.iter().map(|v| v.as_str_lossy()).collect(),
                other => vec![other.as_str_lossy()],
            }
        } else {
            input.iter().map(|v| v.as_str_lossy()).collect()
        };

        self.wsh
            .fso
            .write_file_text(&path, &lines.join("\r\n"))
            .map_err(|e| PsError::RuntimeError(e.to_string()))?;
        Ok(Vec::new())
    }

    fn cmd_write_output(
        &self,
        stage: &PsPipelineStage,
        input: Vec<PsValue>,
    ) -> Result<Vec<PsValue>, PsError> {
        let mut out = Vec::new();
        if let Some(Some(arg)) = Self::get_named_param(stage, &["InputObject"]) {
            match self.eval_arg(arg, None) {
                PsValue::Array(items) => out.extend(items),
                v => out.push(v),
            }
        } else if !stage.positional.is_empty() {
            for arg in &stage.positional {
                match self.eval_arg(arg, None) {
                    PsValue::Array(items) => out.extend(items),
                    v => out.push(v),
                }
            }
        } else {
            out.extend(input);
        }
        Ok(out)
    }

    fn cmd_test_path(&self, stage: &PsPipelineStage) -> Result<Vec<PsValue>, PsError> {
        let path = Self::get_named_param(stage, &["Path", "LiteralPath"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first())
            .map(|a| self.eval_arg(a, None).as_str_lossy())
            .ok_or_else(|| PsError::ParameterError("Test-Path requires -Path".to_string()))?;
        let path_type = Self::get_named_param(stage, &["PathType"])
            .and_then(|o| o.as_ref())
            .map(|a| self.eval_arg(a, None).as_str_lossy().to_ascii_lowercase())
            .unwrap_or_else(|| "any".to_string());

        let upper = path.trim().to_ascii_uppercase();
        let is_reg = upper.starts_with("HKLM:")
            || upper.starts_with("HKCU:")
            || upper.starts_with("HKCR:")
            || upper.starts_with("HKEY_");

        let exists = if is_reg {
            self.wsh.shell.reg_exists(&path)
        } else {
            match path_type.as_str() {
                "leaf" => self.wsh.fso.file_exists(&path),
                "container" => self.wsh.fso.folder_exists(&path),
                _ => self.wsh.fso.file_exists(&path) || self.wsh.fso.folder_exists(&path),
            }
        };
        Ok(vec![PsValue::Bool(exists)])
    }

    fn cmd_where_object(
        &self,
        stage: &PsPipelineStage,
        input: Vec<PsValue>,
    ) -> Result<Vec<PsValue>, PsError> {
        // Script block form: `Where-Object { $_.CPU -gt 5 }`
        let script_block = Self::get_named_param(stage, &["FilterScript"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first())
            .and_then(|arg| match arg {
                PsArg::ScriptBlock(b) => Some(b.as_str()),
                _ => None,
            });

        if let Some(block) = script_block {
            let block_tokens = tokenize_powershell(block)?;
            let mut out = Vec::new();
            for item in input {
                if self.eval_filter_expr(&block_tokens, &item)? {
                    out.push(item);
                }
            }
            return Ok(out);
        }

        // Simplified syntax: `Where-Object Status -eq Running`
        let prop = Self::get_named_param(stage, &["Property"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first())
            .map(|a| self.eval_arg(a, None).as_str_lossy())
            .ok_or_else(|| {
                PsError::ParameterError("Where-Object requires a script block or property".to_string())
            })?;

        let (op, rhs_val) = stage
            .named
            .iter()
            .find(|(k, _)| {
                matches!(
                    k.to_ascii_lowercase().as_str(),
                    "eq" | "ne" | "gt" | "ge" | "lt" | "le" | "like" | "notlike"
                )
            })
            .map(|(k, v)| {
                let rhs = v
                    .as_ref()
                    .map(|a| self.eval_arg(a, None))
                    .unwrap_or(PsValue::Null);
                (k.to_ascii_lowercase(), rhs)
            })
            .unwrap_or_else(|| ("truthy".to_string(), PsValue::Null));

        let mut out = Vec::new();
        for item in input {
            let lhs = item.get_property(&prop).unwrap_or(PsValue::Null);
            let keep = if op == "truthy" {
                lhs.is_truthy()
            } else {
                compare_ps_values(&lhs, &op, &rhs_val)
            };
            if keep {
                out.push(item);
            }
        }
        Ok(out)
    }

    fn eval_filter_expr(&self, tokens: &[PsToken], item: &PsValue) -> Result<bool, PsError> {
        if tokens.is_empty() {
            return Ok(false);
        }
        // Handle `-or` (lowest precedence).
        for (idx, tok) in tokens.iter().enumerate() {
            if let PsToken::Parameter(p) = tok {
                if p.eq_ignore_ascii_case("or") {
                    let left = self.eval_filter_expr(&tokens[..idx], item)?;
                    let right = self.eval_filter_expr(&tokens[idx + 1..], item)?;
                    return Ok(left || right);
                }
            }
        }
        // Handle `-and`.
        for (idx, tok) in tokens.iter().enumerate() {
            if let PsToken::Parameter(p) = tok {
                if p.eq_ignore_ascii_case("and") {
                    let left = self.eval_filter_expr(&tokens[..idx], item)?;
                    let right = self.eval_filter_expr(&tokens[idx + 1..], item)?;
                    return Ok(left && right);
                }
            }
        }
        // Handle unary `-not`.
        if let Some(PsToken::Parameter(p)) = tokens.first() {
            if p.eq_ignore_ascii_case("not") {
                return Ok(!self.eval_filter_expr(&tokens[1..], item)?);
            }
        }
        // Single expression truthiness.
        if tokens.len() == 1 {
            let mut idx = 0;
            let arg = parse_single_arg(tokens, &mut idx)?;
            return Ok(self.eval_arg(&arg, Some(item)).is_truthy());
        }
        // Binary comparison: `<lhs> -op <rhs>`.
        if tokens.len() >= 3 {
            let mut idx = 0;
            let lhs_arg = parse_single_arg(tokens, &mut idx)?;
            let op = match &tokens[idx] {
                PsToken::Parameter(p) => {
                    idx += 1;
                    p.to_ascii_lowercase()
                }
                other => {
                    return Err(PsError::ParseError(format!(
                        "expected comparison operator in Where-Object, found {other:?}"
                    )));
                }
            };
            let rhs_arg = parse_single_arg(tokens, &mut idx)?;
            let lhs = self.eval_arg(&lhs_arg, Some(item));
            let rhs = self.eval_arg(&rhs_arg, Some(item));
            return Ok(compare_ps_values(&lhs, &op, &rhs));
        }

        Err(PsError::ParseError("invalid Where-Object expression".to_string()))
    }

    fn cmd_select_object(
        &self,
        stage: &PsPipelineStage,
        mut input: Vec<PsValue>,
    ) -> Result<Vec<PsValue>, PsError> {
        let skip = Self::get_named_param(stage, &["Skip"])
            .and_then(|o| o.as_ref())
            .and_then(|a| self.eval_arg(a, None).as_i64())
            .map(|n| n.max(0) as usize);
        let first = Self::get_named_param(stage, &["First"])
            .and_then(|o| o.as_ref())
            .and_then(|a| self.eval_arg(a, None).as_i64())
            .map(|n| n.max(0) as usize);
        let last = Self::get_named_param(stage, &["Last"])
            .and_then(|o| o.as_ref())
            .and_then(|a| self.eval_arg(a, None).as_i64())
            .map(|n| n.max(0) as usize);
        let unique = Self::has_switch(stage, &["Unique"]);
        let expand = Self::get_named_param(stage, &["ExpandProperty"])
            .and_then(|o| o.as_ref())
            .map(|a| self.eval_arg(a, None).as_str_lossy());

        let prop_arg = Self::get_named_param(stage, &["Property"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first());
        let prop_names: Option<Vec<String>> = prop_arg.map(|a| match self.eval_arg(a, None) {
            PsValue::Array(items) => items.iter().map(|v| v.as_str_lossy()).collect(),
            other => vec![other.as_str_lossy()],
        });

        if let Some(s) = skip {
            if s < input.len() {
                input.drain(0..s);
            } else {
                input.clear();
            }
        }
        if let Some(f) = first {
            input.truncate(f);
        }
        if let Some(l) = last {
            if l < input.len() {
                let drop_count = input.len() - l;
                input.drain(0..drop_count);
            }
        }

        let mut projected = Vec::with_capacity(input.len());
        for item in input {
            if let Some(ref exp_prop) = expand {
                projected.push(item.get_property(exp_prop).unwrap_or(PsValue::Null));
            } else if let Some(ref props) = prop_names {
                let mut obj = PsObject::new("Selected.PSCustomObject");
                for p in props {
                    let val = item.get_property(p).unwrap_or(PsValue::Null);
                    obj.set(p.clone(), val);
                }
                projected.push(PsValue::Object(obj));
            } else {
                projected.push(item);
            }
        }

        if unique {
            let mut seen = BTreeSet::new();
            projected.retain(|v| seen.insert(v.as_str_lossy().to_ascii_lowercase()));
        }

        Ok(projected)
    }

    fn cmd_sort_object(
        &self,
        stage: &PsPipelineStage,
        mut input: Vec<PsValue>,
    ) -> Result<Vec<PsValue>, PsError> {
        let prop = Self::get_named_param(stage, &["Property"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first())
            .map(|a| self.eval_arg(a, None).as_str_lossy());
        let descending = Self::has_switch(stage, &["Descending"]);
        let unique = Self::has_switch(stage, &["Unique"]);

        input.sort_by(|a, b| {
            let va = match &prop {
                Some(p) => a.get_property(p).unwrap_or(PsValue::Null),
                None => a.clone(),
            };
            let vb = match &prop {
                Some(p) => b.get_property(p).unwrap_or(PsValue::Null),
                None => b.clone(),
            };
            let ord = compare_ordering(&va, &vb);
            if descending { ord.reverse() } else { ord }
        });

        if unique {
            let mut seen = BTreeSet::new();
            input.retain(|v| seen.insert(v.as_str_lossy().to_ascii_lowercase()));
        }

        Ok(input)
    }

    fn cmd_measure_object(
        &self,
        stage: &PsPipelineStage,
        input: Vec<PsValue>,
    ) -> Result<Vec<PsValue>, PsError> {
        let prop = Self::get_named_param(stage, &["Property"])
            .and_then(|o| o.as_ref())
            .or_else(|| stage.positional.first())
            .map(|a| self.eval_arg(a, None).as_str_lossy());
        let want_sum = Self::has_switch(stage, &["Sum"]);
        let want_avg = Self::has_switch(stage, &["Average"]);
        let want_min = Self::has_switch(stage, &["Minimum"]);
        let want_max = Self::has_switch(stage, &["Maximum"]);
        let want_line = Self::has_switch(stage, &["Line"]);
        let want_word = Self::has_switch(stage, &["Word"]);
        let want_char = Self::has_switch(stage, &["Character"]);

        if want_line || want_word || want_char {
            let mut obj = PsObject::new("Microsoft.PowerShell.Commands.TextMeasureInfo");
            let mut lines = 0i64;
            let mut words = 0i64;
            let mut chars = 0i64;
            for item in &input {
                let s = item.as_str_lossy();
                lines += s.lines().count().max(1) as i64;
                words += s.split_whitespace().count() as i64;
                chars += s.chars().count() as i64;
            }
            if want_line {
                obj.set("Lines", PsValue::Int(lines));
            }
            if want_word {
                obj.set("Words", PsValue::Int(words));
            }
            if want_char {
                obj.set("Characters", PsValue::Int(chars));
            }
            return Ok(vec![PsValue::Object(obj)]);
        }

        let mut obj = PsObject::new("Microsoft.PowerShell.Commands.GenericMeasureInfo");
        obj.set("Count", PsValue::Int(input.len() as i64));

        if want_sum || want_avg || want_min || want_max {
            let nums: Vec<f64> = input
                .iter()
                .filter_map(|item| {
                    let v = match &prop {
                        Some(p) => item.get_property(p).unwrap_or(PsValue::Null),
                        None => item.clone(),
                    };
                    v.as_f64()
                })
                .collect();
            let sum: f64 = nums.iter().sum();
            let avg = if nums.is_empty() {
                0.0
            } else {
                sum / (nums.len() as f64)
            };
            let min = nums.iter().copied().reduce(f64::min).unwrap_or(0.0);
            let max = nums.iter().copied().reduce(f64::max).unwrap_or(0.0);

            if want_sum {
                obj.set("Sum", PsValue::Float(sum));
            }
            if want_avg {
                obj.set("Average", PsValue::Float(avg));
            }
            if want_min {
                obj.set("Minimum", PsValue::Float(min));
            }
            if want_max {
                obj.set("Maximum", PsValue::Float(max));
            }
        }
        if let Some(p) = prop {
            obj.set("Property", PsValue::String(p));
        }

        Ok(vec![PsValue::Object(obj)])
    }
}

fn reg_value_to_ps(v: &RegValue) -> PsValue {
    match v {
        RegValue::RegSz(s) | RegValue::RegExpandSz(s) => PsValue::String(s.clone()),
        RegValue::RegDword(d) => PsValue::Int(*d as i64),
        RegValue::RegBinary(b) => PsValue::Array(b.iter().map(|x| PsValue::Int(*x as i64)).collect()),
        RegValue::RegMultiSz(list) => {
            PsValue::Array(list.iter().map(|s| PsValue::String(s.clone())).collect())
        }
    }
}

fn compare_ordering(a: &PsValue, b: &PsValue) -> std::cmp::Ordering {
    if let (Some(fa), Some(fb)) = (a.as_f64(), b.as_f64()) {
        return fa.partial_cmp(&fb).unwrap_or(std::cmp::Ordering::Equal);
    }
    a.as_str_lossy()
        .to_ascii_lowercase()
        .cmp(&b.as_str_lossy().to_ascii_lowercase())
}

fn compare_ps_values(lhs: &PsValue, op: &str, rhs: &PsValue) -> bool {
    match op {
        "eq" => {
            if let (Some(a), Some(b)) = (lhs.as_f64(), rhs.as_f64()) {
                (a - b).abs() < f64::EPSILON
            } else {
                lhs.as_str_lossy().eq_ignore_ascii_case(&rhs.as_str_lossy())
            }
        }
        "ne" => !compare_ps_values(lhs, "eq", rhs),
        "gt" => compare_ordering(lhs, rhs) == std::cmp::Ordering::Greater,
        "ge" => matches!(
            compare_ordering(lhs, rhs),
            std::cmp::Ordering::Greater | std::cmp::Ordering::Equal
        ),
        "lt" => compare_ordering(lhs, rhs) == std::cmp::Ordering::Less,
        "le" => matches!(
            compare_ordering(lhs, rhs),
            std::cmp::Ordering::Less | std::cmp::Ordering::Equal
        ),
        "like" => wildcard_match(&rhs.as_str_lossy(), &lhs.as_str_lossy()),
        "notlike" => !wildcard_match(&rhs.as_str_lossy(), &lhs.as_str_lossy()),
        "match" => lhs
            .as_str_lossy()
            .to_ascii_lowercase()
            .contains(&rhs.as_str_lossy().to_ascii_lowercase()),
        "notmatch" => !lhs
            .as_str_lossy()
            .to_ascii_lowercase()
            .contains(&rhs.as_str_lossy().to_ascii_lowercase()),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wsh_shell_env_reg_shortcut_special_folders_and_exec() {
        let mut wsh = WshRuntime::new(WshHostMode::CScript);
        assert_eq!(wsh.host_executable(), "cscript.exe");
        assert_eq!(
            wsh.resolve_prog_id("wscript.shell").unwrap(),
            "WScript.Shell"
        );

        let expanded = wsh
            .shell
            .expand_environment_strings("%SystemRoot%\\System32\\%UNKNOWN_VAR%");
        assert_eq!(expanded, "C:\\Windows\\System32\\%UNKNOWN_VAR%");

        wsh.shell
            .reg_write("HKCU\\Software\\VibeApp\\Theme", RegValue::RegSz("Dark".into()))
            .unwrap();
        assert_eq!(
            wsh.shell.reg_read("HKEY_CURRENT_USER\\Software\\VibeApp\\Theme").unwrap(),
            &RegValue::RegSz("Dark".into())
        );
        wsh.shell.reg_delete("HKCU\\Software\\VibeApp\\Theme").unwrap();
        assert!(wsh.shell.reg_read("HKCU\\Software\\VibeApp\\Theme").is_err());

        assert_eq!(
            wsh.shell.special_folders("Desktop"),
            Some("C:\\Users\\vida\\Desktop")
        );

        let mut lnk = wsh
            .shell
            .create_shortcut("C:\\Users\\vida\\Desktop\\Notepad.lnk")
            .unwrap();
        lnk.target_path = "C:\\Windows\\System32\\notepad.exe".to_string();
        lnk.description = "Text Editor".to_string();
        wsh.shell.save_shortcut(lnk, &mut wsh.fso).unwrap();
        assert!(wsh.fso.file_exists("C:\\Users\\vida\\Desktop\\Notepad.lnk"));

        assert_eq!(wsh.shell.run("notepad.exe", 1, false).unwrap(), 0);
        let exec = wsh.shell.exec("cmd /c echo hello-wsh").unwrap();
        assert_eq!(exec.exit_code, 0);
        assert_eq!(exec.stdout, "hello-wsh\r\n");
    }

    #[test]
    fn wsh_fso_and_network() {
        let mut wsh = WshRuntime::new(WshHostMode::WScript);
        let joined = wsh.fso.build_path("C:\\Users\\vida", "notes.txt");
        assert_eq!(joined, "C:\\Users\\vida\\notes.txt");
        assert_eq!(wsh.fso.get_file_name(&joined), "notes.txt");
        assert_eq!(wsh.fso.get_extension_name(&joined), "txt");

        let mut stream = wsh.fso.create_text_file(&joined, true).unwrap();
        stream.write_line("line1").unwrap();
        stream.write_line("line2").unwrap();
        stream.close();
        wsh.fso.commit_text_stream(&stream).unwrap();
        assert!(wsh.fso.file_exists(&joined));
        assert!(wsh.fso.folder_exists("C:\\Users\\vida"));

        let mut reader = wsh
            .fso
            .open_text_file(&joined, TextStreamMode::ForReading, false)
            .unwrap();
        assert_eq!(reader.read_line().unwrap(), "line1");
        assert_eq!(reader.read_line().unwrap(), "line2");
        assert!(reader.at_end_of_stream());

        assert_eq!(wsh.network.computer_name(), "VIBEOS-PC");
        assert_eq!(wsh.network.user_name(), "vida");
        assert_eq!(wsh.network.user_domain(), "WORKGROUP");
    }

    #[test]
    fn powershell_pipeline_where_select_sort_measure() {
        let mut ps = PowerShellEngine::new();

        // Pipeline: Get-Process | Where-Object { $_.CPU -gt 5 } | Sort-Object -Property CPU -Descending | Select-Object -Property Name,CPU
        let res = ps
            .execute("Get-Process | Where-Object { $_.CPU -gt 5 } | Sort-Object -Property CPU -Descending | Select-Object -Property Name,CPU")
            .unwrap();
        assert_eq!(res.len(), 2);
        assert_eq!(
            res[0].get_property("Name"),
            Some(PsValue::String("explorer".to_string()))
        );
        assert_eq!(
            res[1].get_property("Name"),
            Some(PsValue::String("System".to_string()))
        );

        // Measure-Object
        let measured = ps
            .execute("Get-Process | Measure-Object -Property CPU -Sum -Average -Maximum")
            .unwrap();
        assert_eq!(measured.len(), 1);
        assert_eq!(measured[0].get_property("Count"), Some(PsValue::Int(4)));
        let sum = measured[0].get_property("Sum").unwrap().as_f64().unwrap();
        assert!((sum - 37.5).abs() < 0.01);

        // Variables: $env:PATH and $PSVersionTable
        let path_val = ps.execute("$env:PATH").unwrap();
        assert!(path_val[0].as_str_lossy().contains("System32"));
        let ver_val = ps.execute("$PSVersionTable.PSVersion").unwrap();
        assert_eq!(ver_val[0].as_str_lossy(), "5.1.22621.2506");
    }

    #[test]
    fn powershell_fs_and_registry_cmdlets() {
        let mut ps = PowerShellEngine::new();

        ps.execute("Write-Output 'alpha','beta','gamma' | Set-Content -Path C:\\Users\\vida\\list.txt")
            .unwrap();
        let exists = ps.execute("Test-Path -Path C:\\Users\\vida\\list.txt").unwrap();
        assert_eq!(exists, vec![PsValue::Bool(true)]);

        let lines = ps
            .execute("Get-Content -Path C:\\Users\\vida\\list.txt | Select-Object -First 2")
            .unwrap();
        assert_eq!(
            lines,
            vec![
                PsValue::String("alpha".to_string()),
                PsValue::String("beta".to_string())
            ]
        );

        let items = ps
            .execute("Get-ChildItem -Path C:\\Users\\vida -Filter *.txt")
            .unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(
            items[0].get_property("Name"),
            Some(PsValue::String("list.txt".to_string()))
        );

        ps.execute("Set-ItemProperty -Path HKCU:\\Software\\VibePS -Name Build -Value 42")
            .unwrap();
        let prop = ps
            .execute("Get-ItemProperty -Path HKCU:\\Software\\VibePS -Name Build")
            .unwrap();
        assert_eq!(prop[0].get_property("Build"), Some(PsValue::Int(42)));
    }
}
