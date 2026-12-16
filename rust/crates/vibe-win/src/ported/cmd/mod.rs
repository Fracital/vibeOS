//! 1:1 port of Microsoft Windows NT 5.1 `cmd.exe`.
//!
//! Structured after `NT/base/cmd/`:
//! - [`parser`]: `clex.c` and `cparse.c` (variable expansion, lexer, recursive-descent AST)
//! - [`dispatch`]: `ctable.h`, `cmd.c`, and `cop.c` (`JumpTable`, `Dispatch`, redirection, pipes)
//! - [`builtins`]: `dir.c`, `display.c`, `cenv.c`, `cbatch.c`, `cfile.c`, `del.c`, `cpath.c`, `cother.c`

#![forbid(unsafe_code)]

pub mod builtins;
pub mod console;
pub mod dispatch;
pub mod parser;

pub use console::{
    console_color_rgba, CellPos, CmdConsole, ConsoleKey, ConsoleKeyOutcome, ConsoleMetrics,
    ConsoleMouseButton, ConsoleRect, SelectionMode, TextSelection, DEFAULT_CURSOR_BLINK_MS,
};

use std::collections::BTreeMap;

use dispatch::dispatch;
use parser::{CmdParser, EnvLookup, CMDEXTVERSION};

// PORT-REF: cmd.exe:cmd.h:FILE_ATTRIBUTE_DIRECTORY
pub const FILE_ATTRIBUTE_READONLY: u32 = 0x0000_0001;
pub const FILE_ATTRIBUTE_HIDDEN: u32 = 0x0000_0002;
pub const FILE_ATTRIBUTE_SYSTEM: u32 = 0x0000_0004;
pub const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x0000_0010;
pub const FILE_ATTRIBUTE_ARCHIVE: u32 = 0x0000_0020;

/// Metadata for a single directory entry returned by [`CmdFs::list_dir`].
// PORT-REF: cmd.exe:cmd.h:WIN32_FIND_DATA
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirEntry {
    pub name: String,
    pub size: u64,
    pub attributes: u32,
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
}

/// Filesystem backend trait so `cmd.exe` runs identically in `vibe-box`, `vibe-wasm`, and tests.
pub trait CmdFs {
    fn exists(&self, path: &str) -> bool;
    fn is_dir(&self, path: &str) -> bool;
    fn list_dir(&self, path: &str) -> Result<Vec<DirEntry>, String>;
    fn read_file(&self, path: &str) -> Result<Vec<u8>, String>;
    fn write_file(&mut self, path: &str, data: &[u8]) -> Result<(), String>;
    fn create_dir_all(&mut self, path: &str) -> Result<(), String>;
    fn remove_file(&mut self, path: &str) -> Result<(), String>;
    fn remove_dir(&mut self, path: &str, recursive: bool) -> Result<(), String>;
    fn rename(&mut self, src: &str, dst: &str) -> Result<(), String>;
    fn volume_info(&self, drive: char) -> (String, String);
    fn free_bytes(&self, drive: char) -> u64;
}

/// In-memory case-insensitive Windows filesystem for `CmdShell`.
#[derive(Debug, Clone)]
pub struct MemoryFs {
    dirs: BTreeMap<String, (String, u32)>,
    files: BTreeMap<String, MemFile>,
    volumes: BTreeMap<char, (String, String, u64)>,
}

#[derive(Debug, Clone)]
struct MemFile {
    display_name: String,
    data: Vec<u8>,
    attributes: u32,
    year: u16,
    month: u8,
    day: u8,
    hour: u8,
    minute: u8,
}

impl Default for MemoryFs {
    fn default() -> Self {
        Self::new()
    }
}

impl MemoryFs {
    pub fn new() -> Self {
        let mut fs = Self {
            dirs: BTreeMap::new(),
            files: BTreeMap::new(),
            volumes: BTreeMap::new(),
        };
        fs.volumes
            .insert('C', (String::new(), "1234-5678".to_string(), 10_737_418_240));
        let _ = fs.create_dir_all("C:\\");
        let _ = fs.create_dir_all("C:\\Program Files");
        let _ = fs.create_dir_all("C:\\WINDOWS\\system32");
        let _ = fs.create_dir_all("C:\\Documents and Settings\\user\\Desktop");
        let _ = fs.create_dir_all("C:\\Documents and Settings\\user\\My Documents");
        let _ = fs.create_dir_all("C:\\Documents and Settings\\user\\Downloads");
        fs
    }

    pub fn set_volume(&mut self, drive: char, label: &str, serial: &str, free: u64) {
        self.volumes.insert(
            drive.to_ascii_uppercase(),
            (label.to_string(), serial.to_string(), free),
        );
    }

    pub fn set_file_attrs(&mut self, path: &str, attrs: u32) {
        let key = normalize_key(path);
        if let Some(f) = self.files.get_mut(&key) {
            f.attributes = attrs;
        }
    }

    pub fn set_file_timestamp(
        &mut self,
        path: &str,
        year: u16,
        month: u8,
        day: u8,
        hour: u8,
        minute: u8,
    ) {
        let key = normalize_key(path);
        if let Some(f) = self.files.get_mut(&key) {
            f.year = year;
            f.month = month;
            f.day = day;
            f.hour = hour;
            f.minute = minute;
        }
    }
}

fn normalize_key(path: &str) -> String {
    let mut s = path.replace('/', "\\");
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    s.to_ascii_uppercase()
}

fn parent_key(key: &str) -> Option<String> {
    if key.len() <= 3 {
        return None;
    }
    let idx = key.rfind('\\')?;
    if idx <= 2 {
        Some(format!("{}\\", &key[..2]))
    } else {
        Some(key[..idx].to_string())
    }
}

fn leaf_name(path: &str) -> String {
    let trimmed = path.trim_end_matches('\\');
    match trimmed.rfind('\\') {
        Some(idx) => trimmed[idx + 1..].to_string(),
        None => trimmed.to_string(),
    }
}

impl CmdFs for MemoryFs {
    fn exists(&self, path: &str) -> bool {
        let key = normalize_key(path);
        self.dirs.contains_key(&key) || self.files.contains_key(&key)
    }

    fn is_dir(&self, path: &str) -> bool {
        let key = normalize_key(path);
        self.dirs.contains_key(&key)
    }

    fn list_dir(&self, path: &str) -> Result<Vec<DirEntry>, String> {
        let dir_key = normalize_key(path);
        if !self.dirs.contains_key(&dir_key) {
            return Err("Directory not found".to_string());
        }

        let mut out = Vec::new();
        if dir_key.len() > 3 {
            for dot in [".", ".."] {
                out.push(DirEntry {
                    name: dot.to_string(),
                    size: 0,
                    attributes: FILE_ATTRIBUTE_DIRECTORY,
                    year: 2001,
                    month: 8,
                    day: 23,
                    hour: 12,
                    minute: 0,
                });
            }
        }

        for (k, (disp, attrs)) in &self.dirs {
            if k == &dir_key {
                continue;
            }
            if parent_key(k).as_deref() == Some(dir_key.as_str()) {
                out.push(DirEntry {
                    name: disp.clone(),
                    size: 0,
                    attributes: *attrs,
                    year: 2001,
                    month: 8,
                    day: 23,
                    hour: 12,
                    minute: 0,
                });
            }
        }

        for (k, f) in &self.files {
            if parent_key(k).as_deref() == Some(dir_key.as_str()) {
                out.push(DirEntry {
                    name: f.display_name.clone(),
                    size: f.data.len() as u64,
                    attributes: f.attributes,
                    year: f.year,
                    month: f.month,
                    day: f.day,
                    hour: f.hour,
                    minute: f.minute,
                });
            }
        }

        Ok(out)
    }

    fn read_file(&self, path: &str) -> Result<Vec<u8>, String> {
        let key = normalize_key(path);
        self.files
            .get(&key)
            .map(|f| f.data.clone())
            .ok_or_else(|| "File not found".to_string())
    }

    fn write_file(&mut self, path: &str, data: &[u8]) -> Result<(), String> {
        let key = normalize_key(path);
        if let Some(parent) = parent_key(&key) {
            if !self.dirs.contains_key(&parent) {
                return Err("Parent directory does not exist".to_string());
            }
        }
        let disp = leaf_name(path);
        self.files.insert(
            key,
            MemFile {
                display_name: disp,
                data: data.to_vec(),
                attributes: FILE_ATTRIBUTE_ARCHIVE,
                year: 2001,
                month: 8,
                day: 23,
                hour: 12,
                minute: 0,
            },
        );
        Ok(())
    }

    fn create_dir_all(&mut self, path: &str) -> Result<(), String> {
        let norm = path.replace('/', "\\");
        let trimmed = norm.trim_end_matches('\\');
        if trimmed.len() < 2 || trimmed.as_bytes()[1] != b':' {
            return Err("Invalid path".to_string());
        }
        let drive = trimmed.as_bytes()[0].to_ascii_uppercase() as char;
        let root_key = format!("{drive}:\\");
        self.dirs
            .entry(root_key.clone())
            .or_insert_with(|| (root_key, FILE_ATTRIBUTE_DIRECTORY));

        if trimmed.len() <= 2 {
            return Ok(());
        }

        let mut cur_disp = format!("{drive}:");
        for part in trimmed[2..].split('\\').filter(|p| !p.is_empty()) {
            cur_disp.push('\\');
            cur_disp.push_str(part);
            let k = cur_disp.to_ascii_uppercase();
            self.dirs
                .entry(k)
                .or_insert_with(|| (part.to_string(), FILE_ATTRIBUTE_DIRECTORY));
        }
        Ok(())
    }

    fn remove_file(&mut self, path: &str) -> Result<(), String> {
        let key = normalize_key(path);
        self.files
            .remove(&key)
            .map(|_| ())
            .ok_or_else(|| "File not found".to_string())
    }

    fn remove_dir(&mut self, path: &str, recursive: bool) -> Result<(), String> {
        let key = normalize_key(path);
        if !self.dirs.contains_key(&key) || key.len() <= 3 {
            return Err("Directory not found".to_string());
        }
        let prefix = format!("{key}\\");
        let has_children = self.dirs.keys().any(|k| k.starts_with(&prefix))
            || self.files.keys().any(|k| k.starts_with(&prefix));
        if has_children && !recursive {
            return Err("Directory not empty".to_string());
        }
        self.dirs.retain(|k, _| k != &key && !k.starts_with(&prefix));
        self.files.retain(|k, _| !k.starts_with(&prefix));
        Ok(())
    }

    fn rename(&mut self, src: &str, dst: &str) -> Result<(), String> {
        let src_key = normalize_key(src);
        let dst_key = normalize_key(dst);
        if let Some(mut file) = self.files.remove(&src_key) {
            file.display_name = leaf_name(dst);
            self.files.insert(dst_key, file);
            return Ok(());
        }
        if let Some((_, attrs)) = self.dirs.remove(&src_key) {
            self.dirs.insert(dst_key.clone(), (leaf_name(dst), attrs));
            let old_prefix = format!("{src_key}\\");
            let new_prefix = format!("{dst_key}\\");
            let moved_dirs: Vec<(String, (String, u32))> = self
                .dirs
                .iter()
                .filter(|(k, _)| k.starts_with(&old_prefix))
                .map(|(k, v)| (format!("{new_prefix}{}", &k[old_prefix.len()..]), v.clone()))
                .collect();
            self.dirs.retain(|k, _| !k.starts_with(&old_prefix));
            for (k, v) in moved_dirs {
                self.dirs.insert(k, v);
            }
            let moved_files: Vec<(String, MemFile)> = self
                .files
                .iter()
                .filter(|(k, _)| k.starts_with(&old_prefix))
                .map(|(k, v)| (format!("{new_prefix}{}", &k[old_prefix.len()..]), v.clone()))
                .collect();
            self.files.retain(|k, _| !k.starts_with(&old_prefix));
            for (k, v) in moved_files {
                self.files.insert(k, v);
            }
            return Ok(());
        }
        Err("File not found".to_string())
    }

    fn volume_info(&self, drive: char) -> (String, String) {
        self.volumes
            .get(&drive.to_ascii_uppercase())
            .map(|(l, s, _)| (l.clone(), s.clone()))
            .unwrap_or_else(|| (String::new(), "0000-0000".to_string()))
    }

    fn free_bytes(&self, drive: char) -> u64 {
        self.volumes
            .get(&drive.to_ascii_uppercase())
            .map(|(_, _, f)| *f)
            .unwrap_or(0)
    }
}

/// Snapshot pushed by `SETLOCAL` and popped by `ENDLOCAL`.
// PORT-REF: cmd.exe:cbatch.c:eSetlocal
#[derive(Debug, Clone)]
struct LocalSnapshot {
    env: BTreeMap<String, (String, String)>,
    cwd: String,
    drive_dirs: BTreeMap<char, String>,
    extensions: bool,
    delayed_expansion: bool,
}

/// Result returned by [`CmdShell::execute_line`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub cleared: bool,
    pub exited: bool,
}

/// External command callback type for integrating non-builtin executables.
pub type ExternalHandler<F> = fn(&mut CmdShell<F>, &str, &str) -> Option<i32>;

/// Single running process entry for `tasklist` and `taskkill`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessEntry {
    pub image_name: String,
    pub pid: u32,
    pub session_name: String,
    pub session_num: u32,
    pub mem_kb: u64,
}

fn default_xp_processes() -> Vec<ProcessEntry> {
    [
        ("System Idle Process", 0, "Console", 0, 16),
        ("System", 4, "Console", 0, 236),
        ("smss.exe", 368, "Console", 0, 384),
        ("csrss.exe", 424, "Console", 0, 3_412),
        ("winlogon.exe", 448, "Console", 0, 4_280),
        ("services.exe", 492, "Console", 0, 3_120),
        ("lsass.exe", 504, "Console", 0, 5_640),
        ("svchost.exe", 668, "Console", 0, 4_892),
        ("explorer.exe", 1024, "Console", 0, 18_432),
        ("cmd.exe", 1420, "Console", 0, 2_148),
        ("notepad.exe", 1844, "Console", 0, 3_216),
    ]
    .into_iter()
    .map(|(name, pid, sess, snum, mem_kb)| ProcessEntry {
        image_name: name.to_string(),
        pid,
        session_name: sess.to_string(),
        session_num: snum,
        mem_kb,
    })
    .collect()
}

/// Complete NT 5.1 `cmd.exe` interpreter state.
// PORT-REF: cmd.exe:cmd.c:main
pub struct CmdShell<F: CmdFs = MemoryFs> {
    pub fs: F,
    /// Uppercase-keyed map storing `(OriginalCaseName, Value)`.
    env: BTreeMap<String, (String, String)>,
    cwd: String,
    drive_dirs: BTreeMap<char, String>,
    pub dir_stack: Vec<String>,
    local_stack: Vec<LocalSnapshot>,
    pub assocs: BTreeMap<String, String>,
    pub ftypes: BTreeMap<String, String>,
    pub echo_on: bool,
    pub verify_on: bool,
    pub extensions: bool,
    pub delayed_expansion: bool,
    pub color: u8,
    pub title: String,
    pub cleared: bool,
    pub exited: bool,
    pub exit_code: i32,
    pub last_ret_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub stdin_buf: Option<String>,
    pub clock_date: String,
    pub clock_time: String,
    rng_state: u32,
    pub in_batch_file: bool,
    pub batch_args: Vec<String>,
    pub batch_lines: Vec<String>,
    pub goto_target: Option<String>,
    pub processes: Vec<ProcessEntry>,
    pub external_handler: Option<ExternalHandler<F>>,
}

impl Default for CmdShell<MemoryFs> {
    fn default() -> Self {
        Self::new(MemoryFs::new())
    }
}

impl<F: CmdFs> CmdShell<F> {
    pub fn new(fs: F) -> Self {
        let mut shell = Self {
            fs,
            env: BTreeMap::new(),
            cwd: "C:\\Documents and Settings\\user".to_string(),
            drive_dirs: BTreeMap::new(),
            dir_stack: Vec::new(),
            local_stack: Vec::new(),
            assocs: BTreeMap::new(),
            ftypes: BTreeMap::new(),
            echo_on: true,
            verify_on: false,
            extensions: true,
            delayed_expansion: false,
            color: 0x07,
            title: "Command Prompt".to_string(),
            cleared: false,
            exited: false,
            exit_code: 0,
            last_ret_code: 0,
            stdout: String::new(),
            stderr: String::new(),
            stdin_buf: None,
            clock_date: "Thu 08/23/2001".to_string(),
            clock_time: "12:00:00.00".to_string(),
            rng_state: 0x5EED_CAFE,
            in_batch_file: false,
            batch_args: Vec::new(),
            batch_lines: Vec::new(),
            goto_target: None,
            processes: default_xp_processes(),
            external_handler: None,
        };

        shell.drive_dirs.insert('C', shell.cwd.clone());
        shell.set_env("COMSPEC", "C:\\WINDOWS\\system32\\cmd.exe");
        shell.set_env("OS", "Windows_NT");
        shell.set_env("PATH", "C:\\WINDOWS\\system32;C:\\WINDOWS;C:\\WINDOWS\\System32\\Wbem");
        shell.set_env("PATHEXT", ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH");
        shell.set_env("PROMPT", "$P$G");
        shell.set_env("SYSTEMDRIVE", "C:");
        shell.set_env("SYSTEMROOT", "C:\\WINDOWS");
        shell.set_env("WINDIR", "C:\\WINDOWS");
        shell.set_env("HOMEDRIVE", "C:");
        shell.set_env("HOMEPATH", "\\Documents and Settings\\user");
        shell.set_env("USERPROFILE", "C:\\Documents and Settings\\user");
        shell.set_env("USERNAME", "Administrator");
        shell.set_env("COMPUTERNAME", "VIBEOS-PC");
        shell.set_env("USERDOMAIN", "VIBEOS-PC");

        shell.assocs.insert(".txt".to_string(), "txtfile".to_string());
        shell.assocs.insert(".bat".to_string(), "batfile".to_string());
        shell.assocs.insert(".cmd".to_string(), "cmdfile".to_string());
        shell.ftypes.insert(
            "txtfile".to_string(),
            "%SystemRoot%\\system32\\NOTEPAD.EXE %1".to_string(),
        );
        shell.ftypes.insert("batfile".to_string(), "\"%1\" %*".to_string());
        shell.ftypes.insert("cmdfile".to_string(), "\"%1\" %*".to_string());
        shell
    }

    pub fn cwd(&self) -> &str {
        &self.cwd
    }

    pub fn current_drive(&self) -> char {
        self.cwd.chars().next().unwrap_or('C').to_ascii_uppercase()
    }

    pub fn set_cwd(&mut self, dir: String) {
        let drive = dir.chars().next().unwrap_or('C').to_ascii_uppercase();
        self.drive_dirs.insert(drive, dir.clone());
        self.cwd = dir;
    }

    pub fn set_drive_dir(&mut self, drive: char, dir: String) {
        self.drive_dirs.insert(drive.to_ascii_uppercase(), dir);
    }

    pub fn switch_drive(&mut self, drive: char) -> i32 {
        let d = drive.to_ascii_uppercase();
        let target = self
            .drive_dirs
            .get(&d)
            .cloned()
            .unwrap_or_else(|| format!("{d}:\\"));
        if self.fs.is_dir(&target) {
            self.cwd = target;
            0
        } else {
            self.write_stderr("The system cannot find the drive specified.\r\n");
            1
        }
    }

    pub fn set_env(&mut self, name: &str, value: &str) {
        self.env.insert(
            name.to_ascii_uppercase(),
            (name.to_string(), value.to_string()),
        );
    }

    pub fn remove_env(&mut self, name: &str) {
        self.env.remove(&name.to_ascii_uppercase());
    }

    pub fn get_env_raw(&self, name: &str) -> Option<String> {
        self.env
            .get(&name.to_ascii_uppercase())
            .map(|(_, v)| v.clone())
    }

    pub fn env_sorted(&self) -> Vec<(String, String)> {
        self.env.values().cloned().collect()
    }

    /// Resolve dynamic NT 5.1 pseudo-variables (`CD`, `ERRORLEVEL`, `DATE`, `TIME`, `RANDOM`, etc.).
    // PORT-REF: cmd.exe:cenv.c:GetEnvVar
    pub fn get_env_dynamic(&self, name: &str) -> Option<String> {
        if let Some(v) = self.get_env_raw(name) {
            return Some(v);
        }
        if !self.extensions {
            return None;
        }
        if name.eq_ignore_ascii_case("CD") {
            Some(self.cwd.clone())
        } else if name.eq_ignore_ascii_case("ERRORLEVEL") {
            Some(self.last_ret_code.to_string())
        } else if name.eq_ignore_ascii_case("CMDEXTVERSION") {
            Some(CMDEXTVERSION.to_string())
        } else if name.eq_ignore_ascii_case("CMDCMDLINE") {
            Some("C:\\WINDOWS\\system32\\cmd.exe".to_string())
        } else if name.eq_ignore_ascii_case("DATE") {
            Some(self.clock_date.clone())
        } else if name.eq_ignore_ascii_case("TIME") {
            Some(self.clock_time.clone())
        } else if name.eq_ignore_ascii_case("RANDOM") {
            // Deterministic LCG matching C `rand()` 0..=32767 range.
            let next = self.rng_state.wrapping_mul(214_013).wrapping_add(2_531_011);
            Some(((next >> 16) & 0x7FFF).to_string())
        } else {
            None
        }
    }

    pub fn date_string(&self) -> String {
        self.clock_date.clone()
    }

    pub fn time_string(&self) -> String {
        self.clock_time.clone()
    }

    pub fn time_string_short(&self) -> String {
        if self.clock_time.len() >= 5 {
            format!("{} PM", &self.clock_time[..5])
        } else {
            self.clock_time.clone()
        }
    }

    pub fn write_stdout(&mut self, s: &str) {
        self.stdout.push_str(s);
    }

    pub fn write_stderr(&mut self, s: &str) {
        self.stderr.push_str(s);
    }

    pub fn push_local_state(&mut self) {
        self.local_stack.push(LocalSnapshot {
            env: self.env.clone(),
            cwd: self.cwd.clone(),
            drive_dirs: self.drive_dirs.clone(),
            extensions: self.extensions,
            delayed_expansion: self.delayed_expansion,
        });
    }

    pub fn pop_local_state(&mut self) {
        if let Some(snap) = self.local_stack.pop() {
            self.env = snap.env;
            self.cwd = snap.cwd;
            self.drive_dirs = snap.drive_dirs;
            self.extensions = snap.extensions;
            self.delayed_expansion = snap.delayed_expansion;
        }
    }

    pub fn try_external(&mut self, cmd: &str, args: &str) -> Option<i32> {
        let handler = self.external_handler?;
        handler(self, cmd, args)
    }

    /// Resolve a relative or drive-relative Windows path against `cwd` and `drive_dirs`.
    // PORT-REF: cmd.exe:cpath.c:FullPath
    pub fn resolve_path(&self, raw: &str) -> String {
        let s = raw.trim().replace('/', "\\");
        if s.is_empty() {
            return self.cwd.clone();
        }

        let bytes = s.as_bytes();
        let (drive, rest) = if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            let d = bytes[0].to_ascii_uppercase() as char;
            if bytes.len() >= 3 && bytes[2] == b'\\' {
                (d, s[3..].to_string())
            } else {
                let base = self
                    .drive_dirs
                    .get(&d)
                    .cloned()
                    .unwrap_or_else(|| format!("{d}:\\"));
                let suffix = &s[2..];
                let combined = if base.ends_with('\\') {
                    format!("{base}{suffix}")
                } else {
                    format!("{base}\\{suffix}")
                };
                return collapse_dot_segments(d, &combined[3..]);
            }
        } else if s.starts_with('\\') {
            (self.current_drive(), s[1..].to_string())
        } else {
            let d = self.current_drive();
            let combined = if self.cwd.ends_with('\\') {
                format!("{}{s}", self.cwd)
            } else {
                format!("{}\\{s}", self.cwd)
            };
            return collapse_dot_segments(d, &combined[3..]);
        };

        collapse_dot_segments(drive, &rest)
    }

    /// Format the interactive command prompt using `$P$G` etc.
    // PORT-REF: cmd.exe:cinit.c:PrintPrompt
    pub fn prompt_string(&self) -> String {
        let spec = self
            .get_env_raw("PROMPT")
            .unwrap_or_else(|| "$P$G".to_string());
        let mut out = String::new();
        let mut chars = spec.chars();
        while let Some(c) = chars.next() {
            if c != '$' {
                out.push(c);
                continue;
            }
            let Some(code) = chars.next() else {
                break;
            };
            match code.to_ascii_uppercase() {
                'P' => out.push_str(&self.cwd),
                'G' => out.push('>'),
                'L' => out.push('<'),
                'N' => out.push(self.current_drive()),
                'D' => out.push_str(&self.clock_date),
                'T' => out.push_str(&self.clock_time),
                'V' => out.push_str("Microsoft Windows XP [Version 5.1.2600]"),
                'A' => out.push('&'),
                'B' => out.push('|'),
                'C' => out.push('('),
                'F' => out.push(')'),
                'Q' => out.push('='),
                'S' => out.push(' '),
                '_' => out.push_str("\r\n"),
                '$' => out.push('$'),
                'E' => out.push('\x1b'),
                'H' => {
                    out.pop();
                }
                '+' => {
                    for _ in 0..self.dir_stack.len() {
                        out.push('+');
                    }
                }
                other => out.push(other),
            }
        }
        out
    }

    /// Execute a single command line and return captured `stdout`, `stderr`, and exit code.
    // PORT-REF: cmd.exe:cmd.c:main
    pub fn execute_line(&mut self, line: &str) -> ExecResult {
        self.stdout.clear();
        self.stderr.clear();
        self.cleared = false;
        self.goto_target = None;

        // Advance RNG each command so `%RANDOM%` changes across invocations.
        self.rng_state = self.rng_state.wrapping_mul(214_013).wrapping_add(2_531_011);

        let rc = self.execute_line_internal(line);
        ExecResult {
            exit_code: rc,
            stdout: std::mem::take(&mut self.stdout),
            stderr: std::mem::take(&mut self.stderr),
            cleared: self.cleared,
            exited: self.exited,
        }
    }

    pub(crate) fn execute_line_internal(&mut self, line: &str) -> i32 {
        match CmdParser::parse_line(line, self) {
            Ok(Some(node)) => dispatch(self, &node),
            Ok(None) => 0,
            Err(err) => {
                self.write_stderr(&format!("{}\r\n", err.message));
                self.last_ret_code = 1;
                1
            }
        }
    }

    pub(crate) fn exec_capture_stdout(&mut self, line: &str) -> String {
        let saved_out = std::mem::take(&mut self.stdout);
        let _ = self.execute_line_internal(line);
        let captured = std::mem::take(&mut self.stdout);
        self.stdout = saved_out;
        captured
    }

    /// Execute a multi-line batch script supporting `:label`, `GOTO`, `CALL :label`, `SHIFT`, `SETLOCAL`/`ENDLOCAL`.
    // PORT-REF: cmd.exe:cbatch.c:BatProc
    pub fn execute_batch(&mut self, script: &str, args: &[&str]) -> ExecResult {
        self.stdout.clear();
        self.stderr.clear();
        self.cleared = false;

        let prev_in_batch = self.in_batch_file;
        let prev_args = std::mem::take(&mut self.batch_args);
        let prev_lines = std::mem::take(&mut self.batch_lines);
        let local_depth = self.local_stack.len();

        self.in_batch_file = true;
        self.batch_args.push("batch.cmd".to_string());
        for a in args {
            self.batch_args.push((*a).to_string());
        }
        self.batch_lines = script.lines().map(|l| l.trim_end_matches('\r').to_string()).collect();

        let rc = self.run_batch_from(0);

        while self.local_stack.len() > local_depth {
            self.pop_local_state();
        }
        self.in_batch_file = prev_in_batch;
        self.batch_args = prev_args;
        self.batch_lines = prev_lines;

        ExecResult {
            exit_code: rc,
            stdout: std::mem::take(&mut self.stdout),
            stderr: std::mem::take(&mut self.stderr),
            cleared: self.cleared,
            exited: self.exited,
        }
    }

    fn run_batch_from(&mut self, start_ip: usize) -> i32 {
        let mut ip = start_ip;
        let mut rc = 0;
        let mut steps = 0usize;

        while ip < self.batch_lines.len() && !self.exited && steps < 100_000 {
            steps += 1;
            let line = self.batch_lines[ip].clone();
            ip += 1;

            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with(':') {
                continue;
            }

            rc = self.execute_line_internal(&line);

            if let Some(target) = self.goto_target.take() {
                if target.eq_ignore_ascii_case("EOF") {
                    break;
                }
                if let Some(pos) = self.find_label(&target) {
                    ip = pos + 1;
                } else {
                    self.write_stderr(&format!(
                        "The system cannot find the batch label specified - {target}\r\n"
                    ));
                    return 1;
                }
            }
        }

        rc
    }

    pub(crate) fn call_batch_label(&mut self, label: &str, raw_args: &str) -> i32 {
        let Some(pos) = self.find_label(label) else {
            self.write_stderr(&format!(
                "The system cannot find the batch label specified - {label}\r\n"
            ));
            return 1;
        };

        let saved_args = std::mem::take(&mut self.batch_args);
        self.batch_args.push(format!(":{label}"));
        for tok in builtins::split_cmd_tokens(raw_args) {
            self.batch_args.push(tok);
        }
        let local_depth = self.local_stack.len();

        let rc = self.run_batch_from(pos + 1);

        while self.local_stack.len() > local_depth {
            self.pop_local_state();
        }
        self.batch_args = saved_args;
        rc
    }

    fn find_label(&self, label: &str) -> Option<usize> {
        for (i, line) in self.batch_lines.iter().enumerate() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix(':') {
                let name = rest.split_whitespace().next().unwrap_or("");
                if name.eq_ignore_ascii_case(label) {
                    return Some(i);
                }
            }
        }
        None
    }
}

impl<F: CmdFs> EnvLookup for CmdShell<F> {
    fn get_env(&self, name: &str) -> Option<String> {
        self.get_env_dynamic(name)
    }

    fn extensions_enabled(&self) -> bool {
        self.extensions
    }

    fn in_batch(&self) -> bool {
        self.in_batch_file
    }

    fn batch_arg(&self, idx: usize) -> Option<String> {
        self.batch_args.get(idx).cloned()
    }

    fn batch_all_args(&self) -> Option<String> {
        if self.batch_args.len() <= 1 {
            Some(String::new())
        } else {
            Some(self.batch_args[1..].join(" "))
        }
    }
}

fn collapse_dot_segments(drive: char, rel: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for seg in rel.split('\\') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            parts.pop();
        } else {
            parts.push(seg);
        }
    }
    if parts.is_empty() {
        format!("{drive}:\\")
    } else {
        format!("{drive}:\\{}", parts.join("\\"))
    }
}

/// Case-insensitive Windows wildcard matcher supporting `*` and `?`.
// PORT-REF: cmd.exe:ffirst.c:MatchPattern
pub fn wildcard_match(pattern: &str, text: &str) -> bool {
    if pattern == "*.*" || pattern == "*" {
        return true;
    }
    let p: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let t: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None::<usize>, 0usize);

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

/// Format an integer with comma thousand separators matching NT 5.1 `DIR`.
// PORT-REF: cmd.exe:display.c:FormatFileSize
pub fn format_thousands(n: u64) -> String {
    let s = n.to_string();
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, &b) in bytes.iter().enumerate() {
        if i > 0 && (bytes.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(b as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parser_precedence_and_chaining() {
        let mut sh = CmdShell::default();
        // Authentic NT 5.1 ECHO preserves trailing space before `&` / `&&`.
        let res = sh.execute_line("echo one& echo two&& echo three");
        assert_eq!(res.exit_code, 0);
        assert_eq!(res.stdout, "one\r\ntwo\r\nthree\r\n");

        // `||` runs rhs only on failure; `&&` skips rhs on failure.
        let res2 = sh.execute_line("cd C:\\NoSuchDir || echo recovered");
        assert_eq!(res2.exit_code, 0);
        assert!(res2.stdout.contains("recovered"));

        let res3 = sh.execute_line("cd C:\\NoSuchDir && echo should_not_run");
        assert_ne!(res3.exit_code, 0);
        assert!(!res3.stdout.contains("should_not_run"));
    }

    #[test]
    fn test_caret_escape_and_quotes() {
        let mut sh = CmdShell::default();
        let res = sh.execute_line("echo hello^&world");
        assert_eq!(res.stdout, "hello&world\r\n");

        let res2 = sh.execute_line("echo \"a & b | c\"");
        assert_eq!(res2.stdout, "\"a & b | c\"\r\n");
    }

    #[test]
    fn test_var_expansion_substring_and_replace() {
        let mut sh = CmdShell::default();
        sh.execute_line("set GREET=Hello_World_XP");
        assert_eq!(sh.execute_line("echo %GREET%").stdout, "Hello_World_XP\r\n");
        assert_eq!(sh.execute_line("echo %GREET:~6,5%").stdout, "World\r\n");
        assert_eq!(sh.execute_line("echo %GREET:~-2%").stdout, "XP\r\n");
        assert_eq!(sh.execute_line("echo %GREET:~0,-3%").stdout, "Hello_World\r\n");
        assert_eq!(
            sh.execute_line("echo %GREET:World=NT51%").stdout,
            "Hello_NT51_XP\r\n"
        );
        assert_eq!(
            sh.execute_line("echo %GREET:*_=after_%").stdout,
            "after_World_XP\r\n"
        );

        // Dynamic variables
        assert_eq!(
            sh.execute_line("echo %CD%").stdout,
            "C:\\Documents and Settings\\user\r\n"
        );
        assert_eq!(sh.execute_line("echo %ERRORLEVEL%").stdout, "0\r\n");
        assert_eq!(sh.execute_line("echo %CMDEXTVERSION%").stdout, "2\r\n");
        assert_eq!(sh.execute_line("echo %DATE%").stdout, "Thu 08/23/2001\r\n");
        assert_eq!(sh.execute_line("echo %TIME%").stdout, "12:00:00.00\r\n");
        let rnd = sh.execute_line("echo %RANDOM%").stdout;
        assert!(rnd.trim().parse::<u32>().is_ok());
    }

    #[test]
    fn test_redirection_and_pipes() {
        let mut sh = CmdShell::default();
        sh.execute_line("echo first>C:\\test.txt");
        sh.execute_line("echo second>>C:\\test.txt");
        let res = sh.execute_line("type C:\\test.txt");
        assert_eq!(res.stdout, "first\r\nsecond\r\n");

        // 2>&1 merges stderr into stdout redirection
        sh.execute_line("cd C:\\Missing > C:\\err.txt 2>&1");
        let err_contents = sh.execute_line("type C:\\err.txt").stdout;
        assert!(err_contents.contains("cannot find the path"));

        // Pipe into SET /P
        let r = sh.execute_line("echo piped_val| set /p MYVAR= & echo %MYVAR%");
        assert!(r.exit_code == 0);
        assert_eq!(sh.get_env_raw("MYVAR").as_deref(), Some("piped_val"));
    }

    #[test]
    fn test_set_arithmetic_evaluator() {
        let mut sh = CmdShell::default();
        let r1 = sh.execute_line("set /a x=2+3*4");
        assert_eq!(r1.exit_code, 0);
        assert_eq!(r1.stdout, "14");
        assert_eq!(sh.get_env_raw("x").as_deref(), Some("14"));

        let r2 = sh.execute_line("set /a \"x+=6, y=(x<<1) | 0x05\"");
        assert_eq!(r2.exit_code, 0);
        assert_eq!(sh.get_env_raw("x").as_deref(), Some("20"));
        assert_eq!(sh.get_env_raw("y").as_deref(), Some("45"));

        // Octal, unary, and divide by zero
        let r3 = sh.execute_line("set /a z=021 + !0 + ~0");
        assert_eq!(r3.exit_code, 0);
        assert_eq!(sh.get_env_raw("z").as_deref(), Some("17"));

        let r4 = sh.execute_line("set /a bad=10/0");
        assert_ne!(r4.exit_code, 0);
        assert!(r4.stderr.contains("Divide by zero"));
    }

    #[test]
    fn test_dir_formats_and_switches() {
        let mut sh = CmdShell::default();
        sh.execute_line("md C:\\work");
        sh.execute_line("md C:\\work\\sub");
        sh.execute_line("echo hello > C:\\work\\b.txt");
        sh.execute_line("echo longer content > C:\\work\\a.log");
        sh.execute_line("echo deep > C:\\work\\sub\\c.txt");
        sh.fs.set_file_attrs("C:\\work\\a.log", FILE_ATTRIBUTE_HIDDEN);

        // Default DIR hides hidden files
        let d_default = sh.execute_line("dir C:\\work").stdout;
        assert!(d_default.contains("Directory of C:\\work"));
        assert!(d_default.contains("b.txt"));
        assert!(!d_default.contains("a.log"));
        assert!(d_default.contains("<DIR>"));

        // /A shows hidden files too
        let d_all = sh.execute_line("dir /a C:\\work").stdout;
        assert!(d_all.contains("a.log"));

        // /B /S bare recursive listing
        let d_bs = sh.execute_line("dir /b /s C:\\work\\*.txt").stdout;
        assert!(d_bs.contains("C:\\work\\b.txt"));
        assert!(d_bs.contains("C:\\work\\sub\\c.txt"));

        // /W wide listing puts dirs in brackets
        let d_w = sh.execute_line("dir /w C:\\work").stdout;
        assert!(d_w.contains("[sub]"));

        // /O-N reverse name sort
        let d_on = sh.execute_line("dir /b /a-d /o-n C:\\work").stdout;
        let lines: Vec<&str> = d_on.lines().collect();
        assert_eq!(lines, vec!["b.txt", "a.log"]);
    }

    #[test]
    fn test_fs_builtins_and_pushd_popd() {
        let mut sh = CmdShell::default();
        assert_eq!(sh.execute_line("md C:\\alpha\\beta").exit_code, 0);
        assert_eq!(sh.execute_line("pushd C:\\alpha\\beta").exit_code, 0);
        assert_eq!(sh.cwd(), "C:\\alpha\\beta");
        assert_eq!(sh.execute_line("echo hi>one.txt").exit_code, 0);
        assert_eq!(sh.execute_line("copy one.txt two.txt").exit_code, 0);
        assert_eq!(sh.execute_line("ren two.txt three.txt").exit_code, 0);
        assert_eq!(sh.execute_line("type three.txt").stdout, "hi\r\n");
        assert_eq!(sh.execute_line("del one.txt").exit_code, 0);
        assert_eq!(sh.execute_line("popd").exit_code, 0);
        assert_eq!(sh.cwd(), "C:\\Documents and Settings\\user");
        assert_eq!(sh.execute_line("rd /s /q C:\\alpha").exit_code, 0);
        assert!(!sh.fs.exists("C:\\alpha"));
    }

    #[test]
    fn test_if_and_for_and_batch_flow() {
        let mut sh = CmdShell::default();
        assert_eq!(
            sh.execute_line("if /i foo==FOO (echo yes) else echo no").stdout,
            "yes\r\n"
        );
        assert_eq!(
            sh.execute_line("if 10 GTR 2 (echo big) else echo small").stdout,
            "big\r\n"
        );
        assert_eq!(
            sh.execute_line("if not exist C:\\nope.txt echo missing").stdout,
            "missing\r\n"
        );

        let for_l = sh.execute_line("for /l %i in (1,2,5) do echo %i");
        assert_eq!(for_l.stdout, "1\r\n3\r\n5\r\n");

        let for_f = sh.execute_line("for /f \"delims=,\" %a in (\"red,green\") do echo %a");
        assert_eq!(for_f.stdout, "red\r\n");

        // Batch with SETLOCAL, delayed expansion, CALL :label, SHIFT, GOTO
        let script = "\
@echo off
setlocal enabledelayedexpansion
set X=1
set X=2& echo !X!
call :sub first second
goto :done
:sub
echo %1
shift
echo %1
exit /b 0
:done
endlocal
echo after=%X%
";
        let bres = sh.execute_batch(script, &[]);
        assert_eq!(bres.exit_code, 0);
        assert_eq!(bres.stdout, "2\r\nfirst\r\nsecond\r\nafter=\r\n");
    }

    #[test]
    fn test_misc_builtins() {
        let mut sh = CmdShell::default();
        assert!(sh.execute_line("ver").stdout.contains("5.1.2600"));
        assert!(sh.execute_line("vol").stdout.contains("Volume Serial Number"));
        assert_eq!(sh.execute_line("color 1F").exit_code, 0);
        assert_eq!(sh.color, 0x1F);
        assert_eq!(sh.execute_line("color 55").exit_code, 1);
        assert_eq!(sh.execute_line("title My Shell").exit_code, 0);
        assert_eq!(sh.title, "My Shell");
        assert_eq!(sh.execute_line("prompt $N$G ").exit_code, 0);
        assert_eq!(sh.prompt_string(), "C>");
        assert_eq!(sh.execute_line("assoc .rs=rustfile").exit_code, 0);
        assert_eq!(sh.execute_line("ftype rustfile=rustc %1").exit_code, 0);
        assert!(sh.execute_line("help dir").stdout.contains("Displays a list"));
        let ex = sh.execute_line("exit 42");
        assert!(ex.exited);
        assert_eq!(ex.exit_code, 42);
    }

    #[test]
    fn test_system_and_fs_builtins_end_to_end() {
        let mut sh = CmdShell::default();

        // mkdir, cd, echo >, dir, type, del, cls, ver
        assert_eq!(sh.execute_line("mkdir demo").exit_code, 0);
        assert_eq!(sh.execute_line("cd demo").exit_code, 0);
        assert!(sh.cwd().ends_with("\\demo"));
        assert_eq!(sh.execute_line("echo hello world > note.txt").exit_code, 0);
        assert!(sh.execute_line("dir").stdout.contains("note.txt"));
        assert!(sh.execute_line("type note.txt").stdout.contains("hello world"));
        assert_eq!(sh.execute_line("del note.txt").exit_code, 0);
        assert_eq!(sh.execute_line("type note.txt").exit_code, 1);

        let cls = sh.execute_line("cls");
        assert_eq!(cls.exit_code, 0);
        assert!(cls.cleared);
        assert!(sh.execute_line("ver").stdout.contains("Windows XP"));

        // ipconfig, tasklist, whoami, hostname
        let ip = sh.execute_line("ipconfig");
        assert_eq!(ip.exit_code, 0);
        assert!(ip.stdout.contains("10.0.2.15"));
        let ip_all = sh.execute_line("ipconfig /all");
        assert_eq!(ip_all.exit_code, 0);
        assert!(ip_all.stdout.contains("VIBEOS-PC"));
        assert!(ip_all.stdout.contains("00-15-5D-01-02-03"));

        let tl = sh.execute_line("tasklist");
        assert_eq!(tl.exit_code, 0);
        assert!(tl.stdout.contains("explorer.exe"));
        assert!(tl.stdout.contains("cmd.exe"));
        let tl_csv = sh.execute_line("tasklist /FO CSV /NH");
        assert_eq!(tl_csv.exit_code, 0);
        assert!(tl_csv.stdout.contains("\"cmd.exe\""));

        let who = sh.execute_line("whoami");
        assert_eq!(who.exit_code, 0);
        assert_eq!(who.stdout, "vibeos-pc\\administrator\r\n");
        assert!(sh.execute_line("whoami /user").stdout.contains("S-1-5-21-"));

        let hn = sh.execute_line("hostname");
        assert_eq!(hn.exit_code, 0);
        assert_eq!(hn.stdout, "VIBEOS-PC\r\n");

        // Authentic WinXP prompt path and USERPROFILE
        assert_eq!(sh.prompt_string(), "C:\\Documents and Settings\\user\\demo>");
        assert_eq!(
            sh.get_env_raw("USERPROFILE").as_deref(),
            Some("C:\\Documents and Settings\\user")
        );

        // taskkill terminates notepad.exe and removes it from subsequent tasklist
        let tk = sh.execute_line("taskkill /IM notepad.exe /F");
        assert_eq!(tk.exit_code, 0);
        assert!(tk.stdout.contains("SUCCESS: Terminated process \"notepad.exe\""));
        let tl_after = sh.execute_line("tasklist /FI \"IMAGENAME eq notepad.exe\"");
        assert!(tl_after.stdout.contains("No tasks are running"));
        // System PID 4 cannot be killed
        let tk_sys = sh.execute_line("taskkill /PID 4");
        assert_eq!(tk_sys.exit_code, 1);
        assert!(tk_sys.stderr.contains("Access is denied"));
    }

    #[test]
    fn test_cd_relative_parent_root_tilde_quoted_and_invalid_path() {
        let mut sh = CmdShell::default();
        assert_eq!(sh.execute_line("cd Desktop").exit_code, 0);
        assert_eq!(sh.cwd(), "C:\\Documents and Settings\\user\\Desktop");
        assert_eq!(sh.execute_line("cd ..").exit_code, 0);
        assert_eq!(sh.cwd(), "C:\\Documents and Settings\\user");
        assert_eq!(sh.execute_line("cd \\").exit_code, 0);
        assert_eq!(sh.cwd(), "C:\\");
        assert_eq!(sh.execute_line("cd \"Program Files\"").exit_code, 0);
        assert_eq!(sh.cwd(), "C:\\Program Files");
        assert_eq!(sh.execute_line("cd ~").exit_code, 0);
        assert_eq!(sh.cwd(), "C:\\Documents and Settings\\user");
        let bad = sh.execute_line("cd NoSuchFolderXYZ");
        assert_eq!(bad.exit_code, 1);
        assert!(bad.stderr.contains("cannot find the path"));
        assert_eq!(sh.cwd(), "C:\\Documents and Settings\\user");
    }
}
