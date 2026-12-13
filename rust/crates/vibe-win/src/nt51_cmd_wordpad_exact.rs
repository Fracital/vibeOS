#![forbid(unsafe_code)]

//! Wave 241: 1:1 NT 5.1 parity sweep of `cmd.exe` (full batch, expression,
//! redirection, and built-in command engine) and `wordpad` (RTF 1.5 parser,
//! serializer, paragraph/ruler formatting, find/replace, undo/redo, and
//! command dispatch).
//!
//! Verified directly against `/home/dev/src/NT5.1/Source/XPSP1/NT/`:
//! - `base/cmd/cparse.c`, `cbatch.c`, `cenv.c`, `cinfo.c`, `clex.c`, `cother.c`, `cmd.h`
//! - `shell/osshell/accesory/wordpad/resource.h`, `wordpad.rc`, `colorlis.cpp`, `mainfrm.cpp`
//! - `public/sdk/inc/mfc42/afxres.h`
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Part 1: NT 5.1 cmd.exe Engine
// ============================================================================

/// Command Processor Extensions version from NT 5.1 `base/cmd/cmd.h`.
pub const CMDEXTVERSION: i32 = 2;

/// Default Windows XP console attribute (light gray on black).
pub const DEFAULT_CONSOLE_ATTR: u8 = 0x07;

/// File attribute bitmask matching Win32 `FILE_ATTRIBUTE_*` flags used by `DIR`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct CmdFileAttrs(pub u8);

impl CmdFileAttrs {
    pub const READONLY: u8 = 0x01;
    pub const HIDDEN: u8 = 0x02;
    pub const SYSTEM: u8 = 0x04;
    pub const DIRECTORY: u8 = 0x10;
    pub const ARCHIVE: u8 = 0x20;

    pub fn is_dir(self) -> bool {
        (self.0 & Self::DIRECTORY) != 0
    }
    pub fn is_hidden(self) -> bool {
        (self.0 & Self::HIDDEN) != 0
    }
    pub fn is_system(self) -> bool {
        (self.0 & Self::SYSTEM) != 0
    }
    pub fn is_readonly(self) -> bool {
        (self.0 & Self::READONLY) != 0
    }
    pub fn is_archive(self) -> bool {
        (self.0 & Self::ARCHIVE) != 0
    }
}

/// Entry stored in the in-memory `cmd.exe` virtual filesystem.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CmdVfsEntry {
    pub name: String,
    pub attrs: CmdFileAttrs,
    pub content: Vec<u8>,
    pub timestamp: String,
}

/// In-memory Windows filesystem for deterministic `cmd.exe` execution.
#[derive(Clone, Debug)]
pub struct CmdVfs {
    /// Uppercase normalized full path -> entry.
    entries: BTreeMap<String, CmdVfsEntry>,
    /// Drive letter (uppercase ASCII) -> `(label, serial)`.
    volumes: BTreeMap<char, (String, u32)>,
}

impl Default for CmdVfs {
    fn default() -> Self {
        Self::new()
    }
}

impl CmdVfs {
    pub fn new() -> Self {
        let mut vfs = Self {
            entries: BTreeMap::new(),
            volumes: BTreeMap::new(),
        };
        vfs.volumes.insert('C', (String::from("LOCAL DISK"), 0x51A2_2600));
        vfs.insert_dir("C:\\");
        vfs.insert_dir("C:\\WINDOWS");
        vfs.insert_dir("C:\\WINDOWS\\SYSTEM32");
        vfs.insert_dir("C:\\DOCUMENTS AND SETTINGS");
        vfs
    }

    pub fn set_volume(&mut self, drive: char, label: &str, serial: u32) {
        self.volumes
            .insert(drive.to_ascii_uppercase(), (String::from(label), serial));
    }

    pub fn volume_info(&self, drive: char) -> Option<(&str, u32)> {
        self.volumes
            .get(&drive.to_ascii_uppercase())
            .map(|(l, s)| (l.as_str(), *s))
    }

    pub fn insert_dir(&mut self, abs_path: &str) {
        let norm = normalize_win_path("C:\\", abs_path);
        let key = norm.to_ascii_uppercase();
        let name = path_basename(&norm).to_string();
        self.entries.entry(key).or_insert(CmdVfsEntry {
            name,
            attrs: CmdFileAttrs(CmdFileAttrs::DIRECTORY),
            content: Vec::new(),
            timestamp: String::from("08/23/2001  12:00 PM"),
        });
    }

    pub fn write_file(&mut self, abs_path: &str, data: &[u8]) {
        let norm = normalize_win_path("C:\\", abs_path);
        let key = norm.to_ascii_uppercase();
        let name = path_basename(&norm).to_string();
        if let Some(parent) = path_parent(&norm) {
            self.ensure_dir_chain(&parent);
        }
        self.entries.insert(
            key,
            CmdVfsEntry {
                name,
                attrs: CmdFileAttrs(CmdFileAttrs::ARCHIVE),
                content: data.to_vec(),
                timestamp: String::from("08/23/2001  12:00 PM"),
            },
        );
    }

    pub fn append_file(&mut self, abs_path: &str, data: &[u8]) {
        let norm = normalize_win_path("C:\\", abs_path);
        let key = norm.to_ascii_uppercase();
        if let Some(entry) = self.entries.get_mut(&key) {
            if !entry.attrs.is_dir() {
                entry.content.extend_from_slice(data);
                return;
            }
        }
        self.write_file(&norm, data);
    }

    pub fn read_file(&self, abs_path: &str) -> Option<&[u8]> {
        let norm = normalize_win_path("C:\\", abs_path);
        let key = norm.to_ascii_uppercase();
        self.entries
            .get(&key)
            .filter(|e| !e.attrs.is_dir())
            .map(|e| e.content.as_slice())
    }

    pub fn set_attrs(&mut self, abs_path: &str, attrs: CmdFileAttrs) -> bool {
        let norm = normalize_win_path("C:\\", abs_path);
        let key = norm.to_ascii_uppercase();
        if let Some(entry) = self.entries.get_mut(&key) {
            entry.attrs = attrs;
            true
        } else {
            false
        }
    }

    pub fn exists(&self, abs_path: &str) -> bool {
        let norm = normalize_win_path("C:\\", abs_path);
        self.entries.contains_key(&norm.to_ascii_uppercase())
    }

    pub fn is_dir(&self, abs_path: &str) -> bool {
        let norm = normalize_win_path("C:\\", abs_path);
        self.entries
            .get(&norm.to_ascii_uppercase())
            .map(|e| e.attrs.is_dir())
            .unwrap_or(false)
    }

    pub fn ensure_dir_chain(&mut self, abs_path: &str) {
        let norm = normalize_win_path("C:\\", abs_path);
        if norm.len() < 3 {
            return;
        }
        let drive_root = &norm[..3];
        self.insert_dir(drive_root);
        let rest = &norm[3..];
        let mut cur = String::from(drive_root);
        for part in rest.split('\\') {
            if part.is_empty() {
                continue;
            }
            if !cur.ends_with('\\') {
                cur.push('\\');
            }
            cur.push_str(part);
            self.insert_dir(&cur);
        }
    }

    pub fn remove_file(&mut self, abs_path: &str) -> bool {
        let norm = normalize_win_path("C:\\", abs_path);
        let key = norm.to_ascii_uppercase();
        if let Some(entry) = self.entries.get(&key) {
            if entry.attrs.is_dir() {
                return false;
            }
        }
        self.entries.remove(&key).is_some()
    }

    pub fn remove_dir(&mut self, abs_path: &str, recursive: bool) -> bool {
        let norm = normalize_win_path("C:\\", abs_path);
        let key = norm.to_ascii_uppercase();
        if !self.is_dir(&norm) || key.len() <= 3 {
            return false;
        }
        let prefix = format!("{}\\", key);
        let children: Vec<String> = self
            .entries
            .keys()
            .filter(|k| k.starts_with(&prefix))
            .cloned()
            .collect();
        if !children.is_empty() && !recursive {
            return false;
        }
        for child in children {
            self.entries.remove(&child);
        }
        self.entries.remove(&key);
        true
    }

    pub fn rename(&mut self, src_abs: &str, new_name: &str) -> bool {
        let src_norm = normalize_win_path("C:\\", src_abs);
        let src_key = src_norm.to_ascii_uppercase();
        let parent = match path_parent(&src_norm) {
            Some(p) => p,
            None => return false,
        };
        let dst_norm = if parent.ends_with('\\') {
            format!("{}{}", parent, new_name)
        } else {
            format!("{}\\{}", parent, new_name)
        };
        let dst_key = dst_norm.to_ascii_uppercase();
        if self.entries.contains_key(&dst_key) {
            return false;
        }
        let mut entry = match self.entries.remove(&src_key) {
            Some(e) => e,
            None => return false,
        };
        let was_dir = entry.attrs.is_dir();
        entry.name = String::from(new_name);
        self.entries.insert(dst_key.clone(), entry);
        if was_dir {
            let old_prefix = format!("{}\\", src_key);
            let moved: Vec<(String, CmdVfsEntry)> = self
                .entries
                .keys()
                .filter(|k| k.starts_with(&old_prefix))
                .cloned()
                .collect::<Vec<_>>()
                .into_iter()
                .filter_map(|k| self.entries.remove(&k).map(|v| (k, v)))
                .collect();
            for (old_k, v) in moved {
                let suffix = &old_k[old_prefix.len()..];
                let new_k = format!("{}\\{}", dst_key, suffix);
                self.entries.insert(new_k, v);
            }
        }
        true
    }

    /// Lists direct children of `dir_abs` matching `pattern` (case-insensitive `*`/`?`).
    pub fn list_dir(&self, dir_abs: &str, pattern: &str) -> Vec<(String, CmdVfsEntry)> {
        let norm = normalize_win_path("C:\\", dir_abs);
        let key = norm.to_ascii_uppercase();
        let prefix = if key.ends_with('\\') {
            key.clone()
        } else {
            format!("{}\\", key)
        };
        let mut out = Vec::new();
        for (k, entry) in &self.entries {
            if !k.starts_with(&prefix) || k.len() == prefix.len() {
                continue;
            }
            let tail = &k[prefix.len()..];
            if tail.contains('\\') {
                continue;
            }
            if wildcard_match_ci(pattern, &entry.name) {
                let full = if norm.ends_with('\\') {
                    format!("{}{}", norm, entry.name)
                } else {
                    format!("{}\\{}", norm, entry.name)
                };
                out.push((full, entry.clone()));
            }
        }
        out
    }

    pub fn exists_wildcard(&self, cwd: &str, spec: &str) -> bool {
        let norm = normalize_win_path(cwd, spec);
        if !spec.contains('*') && !spec.contains('?') {
            return self.exists(&norm);
        }
        let (dir, pat) = split_dir_pattern(&norm);
        !self.list_dir(&dir, &pat).is_empty()
    }
}

/// Normalizes a Windows path against `cwd`.
pub fn normalize_win_path(cwd: &str, raw: &str) -> String {
    let s = raw.trim().trim_matches('"').replace('/', "\\");
    if s.is_empty() {
        return normalize_win_path("C:\\", cwd);
    }
    let bytes = s.as_bytes();
    let (drive, rest) = if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let d = (bytes[0] as char).to_ascii_uppercase();
        let after = &s[2..];
        if after.starts_with('\\') {
            (d, String::from(after))
        } else {
            let cwd_drive = cwd.chars().next().unwrap_or('C').to_ascii_uppercase();
            if d == cwd_drive {
                let base = if cwd.len() >= 2 { &cwd[2..] } else { "\\" };
                (d, format!("{}\\{}", base, after))
            } else {
                (d, format!("\\{}", after))
            }
        }
    } else if s.starts_with('\\') {
        let d = cwd.chars().next().unwrap_or('C').to_ascii_uppercase();
        (d, s)
    } else {
        let d = cwd.chars().next().unwrap_or('C').to_ascii_uppercase();
        let base = if cwd.len() >= 2 { &cwd[2..] } else { "\\" };
        (d, format!("{}\\{}", base, s))
    };

    let mut stack: Vec<&str> = Vec::new();
    for seg in rest.split('\\') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            stack.pop();
        } else {
            stack.push(seg);
        }
    }
    if stack.is_empty() {
        format!("{}:\\", drive)
    } else {
        format!("{}:\\{}", drive, stack.join("\\"))
    }
}

fn path_basename(norm: &str) -> &str {
    if norm.len() <= 3 {
        return norm;
    }
    match norm.rfind('\\') {
        Some(idx) => &norm[idx + 1..],
        None => norm,
    }
}

fn path_parent(norm: &str) -> Option<String> {
    if norm.len() <= 3 {
        return None;
    }
    let idx = norm.rfind('\\')?;
    if idx <= 2 {
        Some(String::from(&norm[..3]))
    } else {
        Some(String::from(&norm[..idx]))
    }
}

fn split_dir_pattern(norm: &str) -> (String, String) {
    match norm.rfind('\\') {
        Some(idx) => {
            let dir = if idx <= 2 {
                String::from(&norm[..3])
            } else {
                String::from(&norm[..idx])
            };
            let pat = String::from(&norm[idx + 1..]);
            (dir, if pat.is_empty() { String::from("*") } else { pat })
        }
        None => (String::from("C:\\"), String::from(norm)),
    }
}

/// Case-insensitive Windows wildcard match (`*` and `?`).
pub fn wildcard_match_ci(pattern: &str, text: &str) -> bool {
    let p: Vec<u8> = pattern.bytes().map(|b| b.to_ascii_uppercase()).collect();
    let t: Vec<u8> = text.bytes().map(|b| b.to_ascii_uppercase()).collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == b'?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_p = Some(pi);
            star_t = ti;
            pi += 1;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

/// Exact NT 5.1 `SET /A` arithmetic errors (matching `base/cmd/cenv.c`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetArithError {
    BadSyntax,
    MissingOperand,
    MissingOperator,
    MismatchedParens,
    InvalidNumber,
    NumberTooLarge,
    DivideByZero,
}

impl SetArithError {
    pub fn message(self) -> &'static str {
        match self {
            Self::BadSyntax => "The syntax of the command is incorrect.",
            Self::MissingOperand => "Missing operand.",
            Self::MissingOperator => "Missing operator.",
            Self::MismatchedParens => "Unbalanced parenthesis.",
            Self::InvalidNumber => {
                "Invalid number.  Numeric constants are either decimal (17), hexadecimal (0x11), or octal (021)."
            }
            Self::NumberTooLarge => "Invalid number.  Numbers are limited to 32-bits of precision.",
            Self::DivideByZero => "Divide by zero error.",
        }
    }
}

#[derive(Clone, Debug)]
struct LocalFrame {
    env: BTreeMap<String, (String, String)>,
    cwd: String,
    extensions_enabled: bool,
    delayed_expansion: bool,
}

#[derive(Clone, Debug)]
struct BatchFrame {
    args: Vec<String>,
}

/// Result of executing one or more commands in `Nt51CmdEngine`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CmdExecResult {
    pub stdout: String,
    pub stderr: String,
    pub errorlevel: i32,
}

/// 1:1 NT 5.1 `cmd.exe` command processor engine.
#[derive(Clone, Debug)]
pub struct Nt51CmdEngine {
    pub vfs: CmdVfs,
    /// Uppercase key -> (display name, value).
    env: BTreeMap<String, (String, String)>,
    pub cwd: String,
    pub dir_stack: Vec<String>,
    pub echo_on: bool,
    pub extensions_enabled: bool,
    pub delayed_expansion: bool,
    pub last_errorlevel: i32,
    pub color_attr: u8,
    pub default_color: u8,
    pub title: String,
    pub version_string: String,
    pub cmd_cmdline: String,
    pub current_date: String,
    pub current_time: String,
    pub screen_cleared_count: u32,
    pub exit_requested: bool,
    pub exit_code: i32,
    pub assoc: BTreeMap<String, String>,
    pub ftype: BTreeMap<String, String>,
    local_stack: Vec<LocalFrame>,
    batch_stack: Vec<BatchFrame>,
    for_vars: BTreeMap<char, String>,
    rng_state: u32,
    in_batch: bool,
    batch_return: bool,
}

impl Default for Nt51CmdEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl Nt51CmdEngine {
    pub fn new() -> Self {
        let mut engine = Self {
            vfs: CmdVfs::new(),
            env: BTreeMap::new(),
            cwd: String::from("C:\\"),
            dir_stack: Vec::new(),
            echo_on: true,
            extensions_enabled: true,
            delayed_expansion: false,
            last_errorlevel: 0,
            color_attr: DEFAULT_CONSOLE_ATTR,
            default_color: DEFAULT_CONSOLE_ATTR,
            title: String::from("Command Prompt"),
            version_string: String::from("Microsoft Windows XP [Version 5.1.2600]"),
            cmd_cmdline: String::from("C:\\WINDOWS\\system32\\cmd.exe"),
            current_date: String::from("Thu 08/23/2001"),
            current_time: String::from("12:00:00.00"),
            screen_cleared_count: 0,
            exit_requested: false,
            exit_code: 0,
            assoc: BTreeMap::new(),
            ftype: BTreeMap::new(),
            local_stack: Vec::new(),
            batch_stack: Vec::new(),
            for_vars: BTreeMap::new(),
            rng_state: 0x1234_5678,
            in_batch: false,
            batch_return: false,
        };
        engine.set_env("PROMPT", "$P$G");
        engine.set_env("PATH", "C:\\WINDOWS\\system32;C:\\WINDOWS");
        engine.set_env("COMSPEC", "C:\\WINDOWS\\system32\\cmd.exe");
        engine.set_env("OS", "Windows_NT");
        engine.set_env("SystemRoot", "C:\\WINDOWS");
        engine.assoc.insert(String::from(".txt"), String::from("txtfile"));
        engine.assoc.insert(String::from(".bat"), String::from("batfile"));
        engine.assoc.insert(String::from(".cmd"), String::from("cmdfile"));
        engine.ftype.insert(
            String::from("txtfile"),
            String::from("%SystemRoot%\\system32\\NOTEPAD.EXE %1"),
        );
        engine
            .ftype
            .insert(String::from("batfile"), String::from("\"%1\" %*"));
        engine
    }

    pub fn set_env(&mut self, name: &str, value: &str) {
        let key = name.to_ascii_uppercase();
        if value.is_empty() {
            self.env.remove(&key);
        } else {
            self.env
                .insert(key, (String::from(name), String::from(value)));
        }
    }

    pub fn get_env_raw(&self, name: &str) -> Option<&str> {
        self.env
            .get(&name.to_ascii_uppercase())
            .map(|(_, v)| v.as_str())
    }

    /// Exact NT 5.1 `GetEnvVar` (`base/cmd/cenv.c` lines 755-798):
    /// explicit environment variable first, then dynamic variables if extensions enabled.
    pub fn get_env_dynamic(&mut self, name: &str) -> Option<String> {
        let key = name.to_ascii_uppercase();
        if let Some((_, val)) = self.env.get(&key) {
            return Some(val.clone());
        }
        if !self.extensions_enabled {
            return None;
        }
        match key.as_str() {
            "CD" => Some(self.cwd.clone()),
            "ERRORLEVEL" => Some(format!("{}", self.last_errorlevel)),
            "CMDEXTVERSION" => Some(format!("{}", CMDEXTVERSION)),
            "CMDCMDLINE" => Some(self.cmd_cmdline.clone()),
            "DATE" => Some(self.current_date.clone()),
            "TIME" => Some(self.current_time.clone()),
            "RANDOM" => {
                // MSVCRT LCG: state = state * 214013 + 2531011; (state >> 16) & 0x7FFF
                self.rng_state = self
                    .rng_state
                    .wrapping_mul(214_013)
                    .wrapping_add(2_531_011);
                let r = (self.rng_state >> 16) & 0x7FFF;
                Some(format!("{}", r))
            }
            _ => None,
        }
    }

    /// Formats the `PROMPT` string using exact NT 5.1 `PromptTable` (`base/cmd/clex.c`).
    pub fn format_prompt(&self) -> String {
        let raw = self.get_env_raw("PROMPT").unwrap_or("$P$G");
        let mut out = String::new();
        let chars: Vec<char> = raw.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            if chars[i] == '$' && i + 1 < chars.len() {
                i += 1;
                let code = chars[i].to_ascii_uppercase();
                match code {
                    'P' => out.push_str(&self.cwd),
                    'G' => out.push('>'),
                    'L' => out.push('<'),
                    'B' => out.push('|'),
                    'Q' => out.push('='),
                    'S' => out.push(' '),
                    'E' => out.push('\x1B'),
                    'H' => {
                        out.pop();
                    }
                    'T' => out.push_str(&self.current_time),
                    'D' => out.push_str(&self.current_date),
                    'N' => {
                        if let Some(d) = self.cwd.chars().next() {
                            out.push(d);
                        }
                    }
                    'V' => out.push_str(&self.version_string),
                    '_' => out.push('\n'),
                    '$' => out.push('$'),
                    'A' => out.push('&'),
                    'C' => out.push('('),
                    'F' => out.push(')'),
                    '+' => {
                        for _ in 0..self.dir_stack.len() {
                            out.push('+');
                        }
                    }
                    'M' => {} // Network drive remote name (none for local drive)
                    _ => {}
                }
            } else {
                out.push(chars[i]);
            }
            i += 1;
        }
        out
    }

    /// Expands `%VAR%`, `%VAR:old=new%`, `%VAR:~start,len%`, batch `%0..%9`/`%*`, and `%%`.
    pub fn expand_percent(&mut self, input: &str) -> String {
        let chars: Vec<char> = input.chars().collect();
        let mut out = String::with_capacity(input.len());
        let mut i = 0;
        while i < chars.len() {
            if chars[i] != '%' {
                out.push(chars[i]);
                i += 1;
                continue;
            }
            if i + 1 < chars.len() && chars[i + 1] == '%' {
                // In batch mode, `%%a` is kept as `%a` for FOR expansion if it's a FOR var or single letter,
                // otherwise `%%` collapses to `%`.
                out.push('%');
                i += 2;
                continue;
            }
            // Batch arguments %0..%9 and %*
            if self.in_batch && i + 1 < chars.len() {
                let next = chars[i + 1];
                if next == '*' {
                    if let Some(frame) = self.batch_stack.last() {
                        if frame.args.len() > 1 {
                            out.push_str(&frame.args[1..].join(" "));
                        }
                    }
                    i += 2;
                    continue;
                }
                if next.is_ascii_digit() {
                    let idx = (next as u8 - b'0') as usize;
                    if let Some(frame) = self.batch_stack.last() {
                        if let Some(arg) = frame.args.get(idx) {
                            out.push_str(arg);
                        }
                    }
                    i += 2;
                    continue;
                }
            }
            // Look for closing '%'
            if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == '%') {
                let end = i + 1 + rel_end;
                let inner: String = chars[i + 1..end].iter().collect();
                if let Some(val) = self.eval_var_expr(&inner) {
                    out.push_str(&val);
                    i = end + 1;
                    continue;
                } else if self.in_batch {
                    // Undefined %VAR% in batch scripts expands to empty string
                    i = end + 1;
                    continue;
                } else {
                    // Interactive mode leaves literal %VAR% untouched
                    out.push('%');
                    out.push_str(&inner);
                    out.push('%');
                    i = end + 1;
                    continue;
                }
            }
            out.push('%');
            i += 1;
        }
        out
    }

    /// Expands `!VAR!`, `!VAR:old=new!`, `!VAR:~start,len!` when delayed expansion is active.
    pub fn expand_delayed(&mut self, input: &str) -> String {
        if !self.delayed_expansion {
            return String::from(input);
        }
        let chars: Vec<char> = input.chars().collect();
        let mut out = String::with_capacity(input.len());
        let mut i = 0;
        while i < chars.len() {
            if chars[i] == '^' && i + 1 < chars.len() && chars[i + 1] == '!' {
                out.push('!');
                i += 2;
                continue;
            }
            if chars[i] != '!' {
                out.push(chars[i]);
                i += 1;
                continue;
            }
            if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == '!') {
                let end = i + 1 + rel_end;
                let inner: String = chars[i + 1..end].iter().collect();
                if let Some(val) = self.eval_var_expr(&inner) {
                    out.push_str(&val);
                }
                i = end + 1;
            } else {
                // Lone '!' is stripped in delayed expansion mode
                i += 1;
            }
        }
        out
    }

    /// Expands active `FOR` loop variables (`%i` or `%%i`).
    fn expand_for_vars(&self, input: &str) -> String {
        if self.for_vars.is_empty() {
            return String::from(input);
        }
        let chars: Vec<char> = input.chars().collect();
        let mut out = String::with_capacity(input.len());
        let mut i = 0;
        while i < chars.len() {
            if chars[i] == '%' && i + 1 < chars.len() {
                if let Some(val) = self.for_vars.get(&chars[i + 1]) {
                    out.push_str(val);
                    i += 2;
                    continue;
                }
            }
            out.push(chars[i]);
            i += 1;
        }
        out
    }

    /// Evaluates `VAR`, `VAR:old=new`, `VAR:*old=new`, or `VAR:~start[,len]`.
    fn eval_var_expr(&mut self, inner: &str) -> Option<String> {
        if inner.is_empty() {
            return None;
        }
        if let Some(colon) = inner.find(':') {
            let name = &inner[..colon];
            let mod_str = &inner[colon + 1..];
            let base = self.get_env_dynamic(name)?;
            if !self.extensions_enabled {
                return Some(base);
            }
            if let Some(slice_spec) = mod_str.strip_prefix('~') {
                return Some(apply_var_slice(&base, slice_spec));
            }
            if let Some(eq_idx) = mod_str.find('=') {
                let old = &mod_str[..eq_idx];
                let new = &mod_str[eq_idx + 1..];
                return Some(apply_var_replace(&base, old, new));
            }
            return Some(base);
        }
        self.get_env_dynamic(inner)
    }

    /// Exact NT 5.1 `SET /A` 32-bit signed integer arithmetic evaluator
    /// (`base/cmd/cenv.c` `SetArithWork` and `AParseExpr`..`AParseUnaryExpr`).
    pub fn eval_set_a(&mut self, expr: &str) -> Result<i32, SetArithError> {
        let stripped = strip_quotes(expr);
        if stripped.trim().is_empty() {
            self.last_errorlevel = 1;
            return Err(SetArithError::BadSyntax);
        }
        let mut parser = ArithParser {
            bytes: stripped.as_bytes(),
            pos: 0,
            engine: self,
        };
        let val = parser.parse_expr()?;
        parser.skip_ws();
        if parser.pos < parser.bytes.len() {
            parser.engine.last_errorlevel = 1;
            return Err(SetArithError::MissingOperator);
        }
        parser.engine.last_errorlevel = 0;
        Ok(val)
    }

    /// Executes a single interactive command line (supports `&`, `&&`, `||`, `|`, redirections).
    pub fn exec_line(&mut self, line: &str) -> CmdExecResult {
        let mut stdout = String::new();
        let mut stderr = String::new();
        let expanded = self.expand_percent(line);
        self.exec_expanded_line(&expanded, "", &mut stdout, &mut stderr);
        CmdExecResult {
            stdout,
            stderr,
            errorlevel: self.last_errorlevel,
        }
    }

    /// Executes a multi-line batch script with arguments (`args[0]` is script name).
    pub fn run_batch(&mut self, script: &str, args: &[&str]) -> CmdExecResult {
        let prev_in_batch = self.in_batch;
        let prev_batch_return = self.batch_return;
        let local_depth_before = self.local_stack.len();
        self.in_batch = true;
        self.batch_return = false;
        self.batch_stack.push(BatchFrame {
            args: args.iter().map(|s| String::from(*s)).collect(),
        });

        let lines: Vec<String> = script
            .lines()
            .map(|l| l.trim_end_matches('\r').to_string())
            .collect();

        // Index labels (`:LABEL` case-insensitive)
        let mut labels: BTreeMap<String, usize> = BTreeMap::new();
        for (idx, line) in lines.iter().enumerate() {
            let trimmed = line.trim_start();
            if let Some(rest) = trimmed.strip_prefix(':') {
                if !rest.starts_with(':') {
                    let lbl = rest
                        .split(|c: char| c.is_ascii_whitespace() || c == ':')
                        .next()
                        .unwrap_or("")
                        .to_ascii_uppercase();
                    if !lbl.is_empty() {
                        labels.entry(lbl).or_insert(idx);
                    }
                }
            }
        }

        let mut stdout = String::new();
        let mut stderr = String::new();
        let mut pc = 0usize;
        let mut steps = 0usize;
        const MAX_BATCH_STEPS: usize = 50_000;

        while pc < lines.len() && !self.exit_requested && !self.batch_return {
            steps += 1;
            if steps > MAX_BATCH_STEPS {
                stderr.push_str("Batch execution limit exceeded.\n");
                self.last_errorlevel = 1;
                break;
            }
            let raw = lines[pc].trim();
            if raw.is_empty() || raw.starts_with(':') {
                pc += 1;
                continue;
            }
            let (silent, body) = if let Some(rest) = raw.strip_prefix('@') {
                (true, rest.trim_start())
            } else {
                (false, raw)
            };
            let expanded = self.expand_percent(body);
            if self.echo_on && !silent {
                stdout.push_str(&self.format_prompt());
                stdout.push_str(&expanded);
                stdout.push('\n');
            }

            // Handle GOTO directly in batch loop
            if let Some(target) = parse_goto_target(&expanded) {
                let key = target.to_ascii_uppercase();
                if key == "EOF" {
                    break;
                }
                if let Some(&target_pc) = labels.get(&key) {
                    pc = target_pc + 1;
                    continue;
                } else {
                    stderr.push_str(&format!("The system cannot find the batch label specified - {}\n", target));
                    self.last_errorlevel = 1;
                    break;
                }
            }

            // Handle CALL :label [args...]
            if let Some((lbl, call_args)) = parse_call_label(&expanded) {
                let key = lbl.to_ascii_uppercase();
                if let Some(&target_pc) = labels.get(&key) {
                    let sub_script = lines[target_pc + 1..].join("\n");
                    let mut sub_args_owned: Vec<String> = vec![format!(":{}", lbl)];
                    sub_args_owned.extend(call_args);
                    let sub_arg_refs: Vec<&str> = sub_args_owned.iter().map(|s| s.as_str()).collect();
                    let sub_res = self.run_batch(&sub_script, &sub_arg_refs);
                    stdout.push_str(&sub_res.stdout);
                    stderr.push_str(&sub_res.stderr);
                    pc += 1;
                    continue;
                } else {
                    stderr.push_str(&format!("The system cannot find the batch label specified - {}\n", lbl));
                    self.last_errorlevel = 1;
                    pc += 1;
                    continue;
                }
            }

            // Handle SHIFT [/n]
            if let Some(shift_start) = parse_shift(&expanded) {
                if let Some(frame) = self.batch_stack.last_mut() {
                    if shift_start < frame.args.len() {
                        frame.args.remove(shift_start);
                    }
                }
                self.last_errorlevel = 0;
                pc += 1;
                continue;
            }

            self.exec_expanded_line(&expanded, "", &mut stdout, &mut stderr);
            pc += 1;
        }

        // Implicit ENDLOCAL for any unclosed SETLOCAL in this batch frame
        while self.local_stack.len() > local_depth_before {
            self.exec_endlocal();
        }
        self.batch_stack.pop();
        self.in_batch = prev_in_batch;
        self.batch_return = prev_batch_return;

        CmdExecResult {
            stdout,
            stderr,
            errorlevel: self.last_errorlevel,
        }
    }

    fn exec_expanded_line(
        &mut self,
        line: &str,
        stdin: &str,
        stdout: &mut String,
        stderr: &mut String,
    ) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return;
        }
        let trimmed = trimmed.strip_prefix('@').unwrap_or(trimmed).trim();
        if trimmed.is_empty() {
            return;
        }
        // Unwrap enclosing parentheses `( ... )`
        if let Some(inner) = strip_outer_parens(trimmed) {
            self.exec_expanded_line(inner, stdin, stdout, stderr);
            return;
        }
        // Check IF / FOR before splitting top-level chains so `IF cond cmd1 & cmd2`
        // or `FOR ... DO (a & b)` keeps its body intact.
        let first_word = first_token_upper(trimmed);
        if first_word == "IF" {
            self.exec_if(trimmed, stdin, stdout, stderr);
            return;
        }
        if first_word == "FOR" {
            self.exec_for(trimmed, stdin, stdout, stderr);
            return;
        }

        // Split on top-level `&`, `&&`, `||`
        if let Some((lhs, op, rhs)) = split_top_level_chain(trimmed) {
            self.exec_expanded_line(lhs, stdin, stdout, stderr);
            if self.exit_requested || self.batch_return {
                return;
            }
            let run_rhs = match op {
                ChainOp::Always => true,
                ChainOp::And => self.last_errorlevel == 0,
                ChainOp::Or => self.last_errorlevel != 0,
            };
            if run_rhs {
                self.exec_expanded_line(rhs, stdin, stdout, stderr);
            }
            return;
        }

        // Split on top-level pipe `|`
        let pipe_parts = split_top_level_pipes(trimmed);
        if pipe_parts.len() > 1 {
            let mut cur_in = String::from(stdin);
            for (idx, part) in pipe_parts.iter().enumerate() {
                let mut part_out = String::new();
                self.exec_single_command(part, &cur_in, &mut part_out, stderr);
                if idx + 1 == pipe_parts.len() {
                    stdout.push_str(&part_out);
                } else {
                    cur_in = part_out;
                }
            }
            return;
        }

        self.exec_single_command(trimmed, stdin, stdout, stderr);
    }

    fn exec_single_command(
        &mut self,
        raw_cmd: &str,
        stdin: &str,
        stdout: &mut String,
        stderr: &mut String,
    ) {
        let with_for = self.expand_for_vars(raw_cmd);
        let with_delayed = self.expand_delayed(&with_for);
        let parsed = parse_redirections(&with_delayed);
        let cmd_text = unescape_carets(parsed.command.trim());
        if cmd_text.is_empty() {
            return;
        }

        let effective_stdin = if let Some(ref in_file) = parsed.stdin_file {
            if in_file.eq_ignore_ascii_case("NUL") {
                String::new()
            } else {
                let p = normalize_win_path(&self.cwd, in_file);
                match self.vfs.read_file(&p) {
                    Some(b) => String::from_utf8_lossy(b).into_owned(),
                    None => {
                        stderr.push_str("The system cannot find the file specified.\n");
                        self.last_errorlevel = 1;
                        return;
                    }
                }
            }
        } else {
            String::from(stdin)
        };

        let mut local_out = String::new();
        let mut local_err = String::new();
        self.dispatch_builtin(&cmd_text, &effective_stdin, &mut local_out, &mut local_err);

        // Apply `2>&1` / `1>&2`
        if parsed.stderr_to_stdout {
            local_out.push_str(&local_err);
            local_err.clear();
        } else if parsed.stdout_to_stderr {
            local_err.push_str(&local_out);
            local_out.clear();
        }

        // Apply stdout redirection
        if let Some((ref target, append)) = parsed.stdout_file {
            if !target.eq_ignore_ascii_case("NUL") {
                let p = normalize_win_path(&self.cwd, target);
                if append {
                    self.vfs.append_file(&p, local_out.as_bytes());
                } else {
                    self.vfs.write_file(&p, local_out.as_bytes());
                }
            }
        } else {
            stdout.push_str(&local_out);
        }

        // Apply stderr redirection
        if let Some((ref target, append)) = parsed.stderr_file {
            if !target.eq_ignore_ascii_case("NUL") {
                let p = normalize_win_path(&self.cwd, target);
                if append {
                    self.vfs.append_file(&p, local_err.as_bytes());
                } else {
                    self.vfs.write_file(&p, local_err.as_bytes());
                }
            }
        } else {
            stderr.push_str(&local_err);
        }
    }

    fn dispatch_builtin(
        &mut self,
        cmd_line: &str,
        stdin: &str,
        stdout: &mut String,
        stderr: &mut String,
    ) {
        let trimmed = cmd_line.trim();
        if trimmed.is_empty() {
            return;
        }
        // Drive letter switch e.g. `D:`
        if trimmed.len() == 2 && trimmed.as_bytes()[0].is_ascii_alphabetic() && trimmed.as_bytes()[1] == b':' {
            let d = (trimmed.as_bytes()[0] as char).to_ascii_uppercase();
            self.cwd = format!("{}:\\", d);
            self.last_errorlevel = 0;
            return;
        }

        let (cmd_raw, arg_str) = split_command_and_args(trimmed);
        let cmd = cmd_raw.to_ascii_uppercase();

        match cmd.as_str() {
            "REM" => {
                self.last_errorlevel = 0;
            }
            "ECHO" | "ECHO." | "ECHO:" | "ECHO/" | "ECHO\\" => {
                self.cmd_echo(&cmd, arg_str, stdout);
            }
            "CLS" => {
                self.screen_cleared_count += 1;
                self.last_errorlevel = 0;
            }
            "VER" => {
                stdout.push('\n');
                stdout.push_str(&self.version_string);
                stdout.push_str("\n\n");
                self.last_errorlevel = 0;
            }
            "TITLE" => {
                self.title = String::from(arg_str.trim());
                self.last_errorlevel = 0;
            }
            "PROMPT" => {
                if arg_str.trim().is_empty() {
                    self.set_env("PROMPT", "$P$G");
                } else {
                    self.set_env("PROMPT", arg_str.trim());
                }
                self.last_errorlevel = 0;
            }
            "COLOR" => {
                self.cmd_color(arg_str, stdout);
            }
            "SET" => {
                self.cmd_set(arg_str, stdout, stderr);
            }
            "SETLOCAL" => {
                self.cmd_setlocal(arg_str);
            }
            "ENDLOCAL" => {
                self.exec_endlocal();
                self.last_errorlevel = 0;
            }
            "CD" | "CHDIR" => {
                self.cmd_cd(arg_str, stdout, stderr);
            }
            "MD" | "MKDIR" => {
                self.cmd_md(arg_str, stderr);
            }
            "RD" | "RMDIR" => {
                self.cmd_rd(arg_str, stderr);
            }
            "DIR" => {
                self.cmd_dir(arg_str, stdout, stderr);
            }
            "COPY" => {
                self.cmd_copy(arg_str, stdout, stderr);
            }
            "DEL" | "ERASE" => {
                self.cmd_del(arg_str, stderr);
            }
            "REN" | "RENAME" => {
                self.cmd_ren(arg_str, stderr);
            }
            "TYPE" => {
                self.cmd_type(arg_str, stdout, stderr);
            }
            "MORE" => {
                self.cmd_more(arg_str, stdin, stdout, stderr);
            }
            "FIND" => {
                self.cmd_find(arg_str, stdin, stdout, stderr);
            }
            "TREE" => {
                self.cmd_tree(arg_str, stdout, stderr);
            }
            "ASSOC" => {
                self.cmd_assoc(arg_str, stdout, stderr);
            }
            "FTYPE" => {
                self.cmd_ftype(arg_str, stdout, stderr);
            }
            "PATH" => {
                self.cmd_path(arg_str, stdout);
            }
            "PUSHD" => {
                self.cmd_pushd(arg_str, stdout, stderr);
            }
            "POPD" => {
                if let Some(prev) = self.dir_stack.pop() {
                    self.cwd = prev;
                }
                self.last_errorlevel = 0;
            }
            "VOL" => {
                self.cmd_vol(arg_str, stdout);
            }
            "EXIT" => {
                self.cmd_exit(arg_str);
            }
            "CALL" => {
                self.cmd_call(arg_str, stdin, stdout, stderr);
            }
            _ => {
                stderr.push_str(&format!(
                    "'{}' is not recognized as an internal or external command,\noperable program or batch file.\n",
                    cmd_raw
                ));
                self.last_errorlevel = 9009;
            }
        }
    }

    fn cmd_echo(&mut self, cmd: &str, args: &str, stdout: &mut String) {
        if cmd.len() > 4 {
            // ECHO., ECHO:, ECHO/, ECHO\
            stdout.push_str(args);
            stdout.push('\n');
            return;
        }
        let trimmed = args.trim();
        if trimmed.is_empty() {
            if self.echo_on {
                stdout.push_str("ECHO is on.\n");
            } else {
                stdout.push_str("ECHO is off.\n");
            }
            return;
        }
        if trimmed.eq_ignore_ascii_case("ON") {
            self.echo_on = true;
            return;
        }
        if trimmed.eq_ignore_ascii_case("OFF") {
            self.echo_on = false;
            return;
        }
        // Preserve leading spaces after the single separator space
        let text = args.strip_prefix(' ').unwrap_or(args);
        stdout.push_str(text);
        stdout.push('\n');
    }

    /// Exact NT 5.1 `eColor` + `SetColor` (`base/cmd/cother.c` lines 260-336).
    fn cmd_color(&mut self, args: &str, stdout: &mut String) {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            self.color_attr = self.default_color;
            self.last_errorlevel = 0;
            return;
        }
        let mut w_color: u32 = 0;
        let mut valid = true;
        for ch in trimmed.chars() {
            if let Some(d) = ch.to_digit(16) {
                w_color = (w_color << 4) + d;
                if w_color >= 0x100 {
                    valid = false;
                    break;
                }
            } else {
                valid = false;
                break;
            }
        }
        if !valid {
            stdout.push_str("Sets the default console foreground and background colors.\n\nCOLOR [attr]\n");
            self.last_errorlevel = 0;
            return;
        }
        let attr = w_color as u8;
        // Exact NT 5.1 rule: fail if foreground and background nibbles are identical.
        if (attr & 0x0F) == ((attr >> 4) & 0x0F) {
            self.last_errorlevel = 1;
            return;
        }
        self.color_attr = attr;
        self.last_errorlevel = 0;
    }

    fn cmd_set(&mut self, args: &str, stdout: &mut String, stderr: &mut String) {
        let trimmed = args.trim_start();
        if trimmed.is_empty() {
            for (display, val) in self.env.values() {
                stdout.push_str(&format!("{}={}\n", display, val));
            }
            self.last_errorlevel = 0;
            return;
        }
        if trimmed.len() >= 2 && trimmed[..2].eq_ignore_ascii_case("/A") {
            let expr = trimmed[2..].trim_start();
            match self.eval_set_a(expr) {
                Ok(val) => {
                    if !self.in_batch {
                        stdout.push_str(&format!("{}", val));
                    }
                }
                Err(e) => {
                    stderr.push_str(e.message());
                    stderr.push('\n');
                }
            }
            return;
        }
        // Strip outer quotes around `SET "VAR=VAL"`
        let assign_str = if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
            &trimmed[1..trimmed.len() - 1]
        } else {
            trimmed
        };
        if let Some(eq) = assign_str.find('=') {
            let name = assign_str[..eq].trim();
            let val = &assign_str[eq + 1..];
            self.set_env(name, val);
            self.last_errorlevel = 0;
        } else {
            // Prefix match listing
            let prefix = assign_str.to_ascii_uppercase();
            let mut found = false;
            for (k, (display, val)) in &self.env {
                if k.starts_with(&prefix) {
                    stdout.push_str(&format!("{}={}\n", display, val));
                    found = true;
                }
            }
            if found {
                self.last_errorlevel = 0;
            } else {
                stderr.push_str(&format!("Environment variable {} not defined\n", assign_str));
                self.last_errorlevel = 1;
            }
        }
    }

    fn cmd_setlocal(&mut self, args: &str) {
        self.local_stack.push(LocalFrame {
            env: self.env.clone(),
            cwd: self.cwd.clone(),
            extensions_enabled: self.extensions_enabled,
            delayed_expansion: self.delayed_expansion,
        });
        for tok in args.split_ascii_whitespace() {
            match tok.to_ascii_uppercase().as_str() {
                "ENABLEEXTENSIONS" => self.extensions_enabled = true,
                "DISABLEEXTENSIONS" => self.extensions_enabled = false,
                "ENABLEDELAYEDEXPANSION" => self.delayed_expansion = true,
                "DISABLEDELAYEDEXPANSION" => self.delayed_expansion = false,
                _ => {}
            }
        }
        self.last_errorlevel = 0;
    }

    fn exec_endlocal(&mut self) {
        if let Some(frame) = self.local_stack.pop() {
            self.env = frame.env;
            self.cwd = frame.cwd;
            self.extensions_enabled = frame.extensions_enabled;
            self.delayed_expansion = frame.delayed_expansion;
        }
    }

    fn cmd_cd(&mut self, args: &str, stdout: &mut String, stderr: &mut String) {
        let mut s = args.trim();
        if s.is_empty() {
            stdout.push_str(&self.cwd);
            stdout.push('\n');
            self.last_errorlevel = 0;
            return;
        }
        if s.len() >= 2 && s[..2].eq_ignore_ascii_case("/D") {
            s = s[2..].trim_start();
        }
        let target = normalize_win_path(&self.cwd, s);
        if self.vfs.is_dir(&target) {
            self.cwd = target;
            self.last_errorlevel = 0;
        } else {
            stderr.push_str("The system cannot find the path specified.\n");
            self.last_errorlevel = 1;
        }
    }

    fn cmd_md(&mut self, args: &str, stderr: &mut String) {
        let tokens = tokenize_args(args);
        if tokens.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\n");
            self.last_errorlevel = 1;
            return;
        }
        for tok in tokens {
            let p = normalize_win_path(&self.cwd, &tok);
            self.vfs.ensure_dir_chain(&p);
        }
        self.last_errorlevel = 0;
    }

    fn cmd_rd(&mut self, args: &str, stderr: &mut String) {
        let tokens = tokenize_args(args);
        let mut recursive = false;
        let mut targets = Vec::new();
        for tok in tokens {
            if tok.eq_ignore_ascii_case("/S") {
                recursive = true;
            } else if tok.eq_ignore_ascii_case("/Q") {
                // quiet
            } else {
                targets.push(tok);
            }
        }
        if targets.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\n");
            self.last_errorlevel = 1;
            return;
        }
        let mut err = 0;
        for t in targets {
            let p = normalize_win_path(&self.cwd, &t);
            if !self.vfs.remove_dir(&p, recursive) {
                stderr.push_str("The directory is not empty.\n");
                err = 1;
            }
        }
        self.last_errorlevel = err;
    }

    fn cmd_dir(&mut self, args: &str, stdout: &mut String, stderr: &mut String) {
        let tokens = tokenize_args(args);
        let mut bare = false;
        let mut wide = false;
        let mut subdirs = false;
        let mut attr_filter: Option<String> = None;
        let mut sort_order: Option<String> = None;
        let mut spec: Option<String> = None;

        for tok in tokens {
            let up = tok.to_ascii_uppercase();
            if up == "/B" {
                bare = true;
            } else if up == "/W" {
                wide = true;
            } else if up == "/S" {
                subdirs = true;
            } else if let Some(rest) = up.strip_prefix("/A") {
                attr_filter = Some(rest.trim_start_matches(':').to_string());
            } else if let Some(rest) = up.strip_prefix("/O") {
                sort_order = Some(rest.trim_start_matches(':').to_string());
            } else if !up.starts_with('/') {
                spec = Some(tok);
            }
        }

        let (dir_path, pat) = match spec {
            None => (self.cwd.clone(), String::from("*")),
            Some(s) => {
                let norm = normalize_win_path(&self.cwd, &s);
                if self.vfs.is_dir(&norm) {
                    (norm, String::from("*"))
                } else {
                    split_dir_pattern(&norm)
                }
            }
        };

        if !self.vfs.is_dir(&dir_path) {
            stderr.push_str("File Not Found\n");
            self.last_errorlevel = 1;
            return;
        }

        let mut dirs_to_visit = vec![dir_path];
        let mut any_found = false;
        while let Some(cur_dir) = dirs_to_visit.first().cloned() {
            dirs_to_visit.remove(0);
            let mut entries = self.vfs.list_dir(&cur_dir, &pat);
            entries.retain(|(_, e)| matches_attr_filter(e.attrs, attr_filter.as_deref()));

            if let Some(ref ord) = sort_order {
                sort_dir_entries(&mut entries, ord);
            }

            if !entries.is_empty() {
                any_found = true;
            }

            if !bare {
                stdout.push_str(&format!("\n Directory of {}\n\n", cur_dir));
            }
            if wide && !bare {
                for (idx, (_, e)) in entries.iter().enumerate() {
                    if e.attrs.is_dir() {
                        stdout.push_str(&format!("[{}]  ", e.name));
                    } else {
                        stdout.push_str(&format!("{}  ", e.name));
                    }
                    if (idx + 1) % 5 == 0 {
                        stdout.push('\n');
                    }
                }
                if entries.len() % 5 != 0 {
                    stdout.push('\n');
                }
            } else {
                let mut file_count = 0usize;
                let mut total_bytes = 0usize;
                let mut dir_count = 0usize;
                for (full, e) in &entries {
                    if bare {
                        if subdirs {
                            stdout.push_str(full);
                        } else {
                            stdout.push_str(&e.name);
                        }
                        stdout.push('\n');
                    } else if e.attrs.is_dir() {
                        dir_count += 1;
                        stdout.push_str(&format!("{}    <DIR>          {}\n", e.timestamp, e.name));
                    } else {
                        file_count += 1;
                        total_bytes += e.content.len();
                        stdout.push_str(&format!(
                            "{}    {:>14} {}\n",
                            e.timestamp,
                            e.content.len(),
                            e.name
                        ));
                    }
                }
                if !bare {
                    stdout.push_str(&format!(
                        "               {} File(s)    {} bytes\n               {} Dir(s)\n",
                        file_count, total_bytes, dir_count
                    ));
                }
            }

            if subdirs {
                let mut sub: Vec<String> = self
                    .vfs
                    .list_dir(&cur_dir, "*")
                    .into_iter()
                    .filter(|(_, e)| e.attrs.is_dir())
                    .map(|(p, _)| p)
                    .collect();
                sub.sort();
                dirs_to_visit.extend(sub);
            }
        }

        if !any_found && pat != "*" {
            stderr.push_str("File Not Found\n");
            self.last_errorlevel = 1;
        } else {
            self.last_errorlevel = 0;
        }
    }

    fn cmd_copy(&mut self, args: &str, stdout: &mut String, stderr: &mut String) {
        let tokens: Vec<String> = tokenize_args(args)
            .into_iter()
            .filter(|t| !t.starts_with('/'))
            .collect();
        if tokens.len() < 2 {
            stderr.push_str("The syntax of the command is incorrect.\n");
            self.last_errorlevel = 1;
            return;
        }
        let src = normalize_win_path(&self.cwd, &tokens[0]);
        let mut dst = normalize_win_path(&self.cwd, &tokens[1]);
        if self.vfs.is_dir(&dst) {
            let base = path_basename(&src);
            dst = if dst.ends_with('\\') {
                format!("{}{}", dst, base)
            } else {
                format!("{}\\{}", dst, base)
            };
        }
        match self.vfs.read_file(&src) {
            Some(data) => {
                let copy = data.to_vec();
                self.vfs.write_file(&dst, &copy);
                stdout.push_str("        1 file(s) copied.\n");
                self.last_errorlevel = 0;
            }
            None => {
                stderr.push_str("The system cannot find the file specified.\n");
                self.last_errorlevel = 1;
            }
        }
    }

    fn cmd_del(&mut self, args: &str, stderr: &mut String) {
        let tokens = tokenize_args(args);
        let mut targets = Vec::new();
        for tok in tokens {
            if !tok.starts_with('/') {
                targets.push(tok);
            }
        }
        if targets.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\n");
            self.last_errorlevel = 1;
            return;
        }
        let mut found_any = false;
        for t in targets {
            let norm = normalize_win_path(&self.cwd, &t);
            let (dir, pat) = split_dir_pattern(&norm);
            let matches: Vec<String> = self
                .vfs
                .list_dir(&dir, &pat)
                .into_iter()
                .filter(|(_, e)| !e.attrs.is_dir())
                .map(|(p, _)| p)
                .collect();
            for m in matches {
                if self.vfs.remove_file(&m) {
                    found_any = true;
                }
            }
        }
        if !found_any {
            stderr.push_str("Could Not Find file.\n");
        }
        self.last_errorlevel = 0;
    }

    fn cmd_ren(&mut self, args: &str, stderr: &mut String) {
        let tokens = tokenize_args(args);
        if tokens.len() < 2 {
            stderr.push_str("The syntax of the command is incorrect.\n");
            self.last_errorlevel = 1;
            return;
        }
        let src = normalize_win_path(&self.cwd, &tokens[0]);
        if self.vfs.rename(&src, &tokens[1]) {
            self.last_errorlevel = 0;
        } else {
            stderr.push_str("The system cannot find the file specified.\n");
            self.last_errorlevel = 1;
        }
    }

    fn cmd_type(&mut self, args: &str, stdout: &mut String, stderr: &mut String) {
        let tokens = tokenize_args(args);
        if tokens.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\n");
            self.last_errorlevel = 1;
            return;
        }
        let mut err = 0;
        for t in tokens {
            let p = normalize_win_path(&self.cwd, &t);
            match self.vfs.read_file(&p) {
                Some(b) => stdout.push_str(&String::from_utf8_lossy(b)),
                None => {
                    stderr.push_str("The system cannot find the file specified.\n");
                    err = 1;
                }
            }
        }
        self.last_errorlevel = err;
    }

    fn cmd_more(&mut self, args: &str, stdin: &str, stdout: &mut String, stderr: &mut String) {
        let tokens: Vec<String> = tokenize_args(args)
            .into_iter()
            .filter(|t| !t.starts_with('/'))
            .collect();
        if tokens.is_empty() {
            stdout.push_str(stdin);
            self.last_errorlevel = 0;
            return;
        }
        for t in tokens {
            let p = normalize_win_path(&self.cwd, &t);
            match self.vfs.read_file(&p) {
                Some(b) => stdout.push_str(&String::from_utf8_lossy(b)),
                None => {
                    stderr.push_str(&format!("Cannot access file {}\n", t));
                    self.last_errorlevel = 1;
                    return;
                }
            }
        }
        self.last_errorlevel = 0;
    }

    fn cmd_find(&mut self, args: &str, stdin: &str, stdout: &mut String, stderr: &mut String) {
        let mut invert = false;
        let mut count_only = false;
        let mut line_nums = false;
        let mut ignore_case = false;
        let mut needle: Option<String> = None;
        let mut files: Vec<String> = Vec::new();

        for tok in tokenize_args_preserve_quotes(args) {
            if tok.starts_with('"') && tok.ends_with('"') && tok.len() >= 2 && needle.is_none() {
                needle = Some(tok[1..tok.len() - 1].to_string());
            } else if tok.starts_with('/') && needle.is_none() {
                match tok.to_ascii_uppercase().as_str() {
                    "/V" => invert = true,
                    "/C" => count_only = true,
                    "/N" => line_nums = true,
                    "/I" => ignore_case = true,
                    _ => {}
                }
            } else {
                files.push(tok.trim_matches('"').to_string());
            }
        }

        let needle = match needle {
            Some(n) => n,
            None => {
                stderr.push_str("FIND: Parameter format not correct\n");
                self.last_errorlevel = 2;
                return;
            }
        };

        let mut any_match = false;
        let mut search_text = |header: Option<&str>, text: &str| {
            let mut count = 0usize;
            if let Some(h) = header {
                stdout.push_str(&format!("\n---------- {}", h));
                if !count_only {
                    stdout.push('\n');
                }
            }
            let needle_cmp = if ignore_case {
                needle.to_ascii_uppercase()
            } else {
                needle.clone()
            };
            for (idx, line) in text.lines().enumerate() {
                let hay = if ignore_case {
                    line.to_ascii_uppercase()
                } else {
                    String::from(line)
                };
                let matched = hay.contains(&needle_cmp) ^ invert;
                if matched {
                    count += 1;
                    any_match = true;
                    if !count_only {
                        if line_nums {
                            stdout.push_str(&format!("[{}]{}\n", idx + 1, line));
                        } else {
                            stdout.push_str(line);
                            stdout.push('\n');
                        }
                    }
                }
            }
            if count_only {
                if header.is_some() {
                    stdout.push_str(&format!(": {}\n", count));
                } else {
                    stdout.push_str(&format!("{}\n", count));
                }
            }
        };

        if files.is_empty() {
            search_text(None, stdin);
        } else {
            for f in files {
                let p = normalize_win_path(&self.cwd, &f);
                match self.vfs.read_file(&p) {
                    Some(b) => {
                        let s = String::from_utf8_lossy(b).into_owned();
                        search_text(Some(&f.to_ascii_uppercase()), &s);
                    }
                    None => {
                        stderr.push_str(&format!("File not found - {}\n", f.to_ascii_uppercase()));
                    }
                }
            }
        }
        self.last_errorlevel = if any_match { 0 } else { 1 };
    }

    fn cmd_tree(&mut self, args: &str, stdout: &mut String, stderr: &mut String) {
        let mut show_files = false;
        let mut ascii = false;
        let mut root_arg: Option<String> = None;
        for tok in tokenize_args(args) {
            match tok.to_ascii_uppercase().as_str() {
                "/F" => show_files = true,
                "/A" => ascii = true,
                _ => root_arg = Some(tok),
            }
        }
        let root = match root_arg {
            Some(r) => normalize_win_path(&self.cwd, &r),
            None => self.cwd.clone(),
        };
        if !self.vfs.is_dir(&root) {
            stderr.push_str("Invalid path\n");
            self.last_errorlevel = 1;
            return;
        }
        stdout.push_str(&format!("Folder PATH listing\n{}\n", root));
        self.render_tree_dir(&root, "", show_files, ascii, stdout);
        self.last_errorlevel = 0;
    }

    fn render_tree_dir(
        &self,
        dir: &str,
        prefix: &str,
        show_files: bool,
        ascii: bool,
        out: &mut String,
    ) {
        let children = self.vfs.list_dir(dir, "*");
        let mut dirs: Vec<(String, String)> = Vec::new();
        let mut files: Vec<String> = Vec::new();
        for (full, entry) in children {
            if entry.attrs.is_dir() {
                dirs.push((full, entry.name));
            } else {
                files.push(entry.name);
            }
        }
        if show_files {
            let file_bar = if dirs.is_empty() {
                "    "
            } else if ascii {
                "|   "
            } else {
                "│   "
            };
            for f in files {
                out.push_str(prefix);
                out.push_str(file_bar);
                out.push_str(&f);
                out.push('\n');
            }
        }
        for (idx, (full, name)) in dirs.iter().enumerate() {
            let is_last = idx + 1 == dirs.len();
            let branch = match (ascii, is_last) {
                (true, true) => "\\---",
                (true, false) => "+---",
                (false, true) => "└───",
                (false, false) => "├───",
            };
            out.push_str(prefix);
            out.push_str(branch);
            out.push_str(name);
            out.push('\n');
            let next_prefix = format!(
                "{}{}",
                prefix,
                if is_last {
                    "    "
                } else if ascii {
                    "|   "
                } else {
                    "│   "
                }
            );
            self.render_tree_dir(full, &next_prefix, show_files, ascii, out);
        }
    }

    fn cmd_assoc(&mut self, args: &str, stdout: &mut String, stderr: &mut String) {
        let s = args.trim();
        if s.is_empty() {
            for (k, v) in &self.assoc {
                stdout.push_str(&format!("{}={}\n", k, v));
            }
            self.last_errorlevel = 0;
            return;
        }
        if let Some(eq) = s.find('=') {
            let ext = s[..eq].trim().to_ascii_lowercase();
            let ftype = s[eq + 1..].trim();
            if ftype.is_empty() {
                self.assoc.remove(&ext);
            } else {
                self.assoc.insert(ext.clone(), String::from(ftype));
                stdout.push_str(&format!("{}={}\n", ext, ftype));
            }
            self.last_errorlevel = 0;
        } else {
            let ext = s.to_ascii_lowercase();
            if let Some(v) = self.assoc.get(&ext) {
                stdout.push_str(&format!("{}={}\n", ext, v));
                self.last_errorlevel = 0;
            } else {
                stderr.push_str(&format!("File association not found for extension {}\n", s));
                self.last_errorlevel = 1;
            }
        }
    }

    fn cmd_ftype(&mut self, args: &str, stdout: &mut String, stderr: &mut String) {
        let s = args.trim();
        if s.is_empty() {
            for (k, v) in &self.ftype {
                stdout.push_str(&format!("{}={}\n", k, v));
            }
            self.last_errorlevel = 0;
            return;
        }
        if let Some(eq) = s.find('=') {
            let ft = s[..eq].trim().to_string();
            let cmd = s[eq + 1..].trim();
            if cmd.is_empty() {
                self.ftype.remove(&ft);
            } else {
                self.ftype.insert(ft.clone(), String::from(cmd));
                stdout.push_str(&format!("{}={}\n", ft, cmd));
            }
            self.last_errorlevel = 0;
        } else if let Some(v) = self.ftype.get(s) {
            stdout.push_str(&format!("{}={}\n", s, v));
            self.last_errorlevel = 0;
        } else {
            stderr.push_str(&format!("File type '{}' not found or no open command associated with it.\n", s));
            self.last_errorlevel = 1;
        }
    }

    fn cmd_path(&mut self, args: &str, stdout: &mut String) {
        let s = args.trim();
        if s.is_empty() {
            match self.get_env_raw("PATH") {
                Some(p) => stdout.push_str(&format!("PATH={}\n", p)),
                None => stdout.push_str("PATH=(null)\n"),
            }
        } else if s == ";" {
            self.set_env("PATH", "");
        } else {
            let val = s.strip_prefix('=').unwrap_or(s);
            self.set_env("PATH", val);
        }
        self.last_errorlevel = 0;
    }

    fn cmd_pushd(&mut self, args: &str, stdout: &mut String, stderr: &mut String) {
        let s = args.trim();
        if s.is_empty() {
            for d in self.dir_stack.iter().rev() {
                stdout.push_str(d);
                stdout.push('\n');
            }
            self.last_errorlevel = 0;
            return;
        }
        let target = normalize_win_path(&self.cwd, s);
        if self.vfs.is_dir(&target) {
            self.dir_stack.push(self.cwd.clone());
            self.cwd = target;
            self.last_errorlevel = 0;
        } else {
            stderr.push_str("The system cannot find the path specified.\n");
            self.last_errorlevel = 1;
        }
    }

    fn cmd_vol(&mut self, args: &str, stdout: &mut String) {
        let drive = args
            .trim()
            .chars()
            .next()
            .filter(|c| c.is_ascii_alphabetic())
            .unwrap_or_else(|| self.cwd.chars().next().unwrap_or('C'))
            .to_ascii_uppercase();
        let (label, serial) = self
            .vfs
            .volume_info(drive)
            .unwrap_or(("LOCAL DISK", 0x51A2_2600));
        if label.is_empty() {
            stdout.push_str(&format!(" Volume in drive {} has no label.\n", drive));
        } else {
            stdout.push_str(&format!(" Volume in drive {} is {}\n", drive, label));
        }
        stdout.push_str(&format!(
            " Volume Serial Number is {:04X}-{:04X}\n",
            (serial >> 16) & 0xFFFF,
            serial & 0xFFFF
        ));
        self.last_errorlevel = 0;
    }

    fn cmd_exit(&mut self, args: &str) {
        let mut s = args.trim();
        let mut batch_only = false;
        if s.len() >= 2 && s[..2].eq_ignore_ascii_case("/B") {
            batch_only = true;
            s = s[2..].trim_start();
        }
        if !s.is_empty() {
            if let Ok(code) = s.parse::<i32>() {
                self.last_errorlevel = code;
                self.exit_code = code;
            }
        }
        if batch_only && self.in_batch {
            self.batch_return = true;
        } else {
            self.exit_requested = true;
        }
    }

    fn cmd_call(&mut self, args: &str, stdin: &str, stdout: &mut String, stderr: &mut String) {
        let s = args.trim();
        if s.is_empty() {
            self.last_errorlevel = 0;
            return;
        }
        let tokens = tokenize_args(s);
        let first = normalize_win_path(&self.cwd, &tokens[0]);
        if let Some(bytes) = self.vfs.read_file(&first) {
            let script = String::from_utf8_lossy(bytes).into_owned();
            let arg_refs: Vec<&str> = tokens.iter().map(|t| t.as_str()).collect();
            let res = self.run_batch(&script, &arg_refs);
            stdout.push_str(&res.stdout);
            stderr.push_str(&res.stderr);
            return;
        }
        // CALL on an internal command performs a second round of expansion
        let expanded = self.expand_percent(s);
        self.exec_expanded_line(&expanded, stdin, stdout, stderr);
    }

    /// Exact NT 5.1 `IF [/I] [NOT] <condition> <cmd> [ELSE <cmd>]`.
    fn exec_if(&mut self, line: &str, stdin: &str, stdout: &mut String, stderr: &mut String) {
        let mut rest = line[2..].trim_start();
        let mut ignore_case = false;
        let mut negate = false;

        if rest.len() >= 2
            && rest[..2].eq_ignore_ascii_case("/I")
            && (rest.len() == 2 || rest.as_bytes()[2].is_ascii_whitespace())
        {
            ignore_case = true;
            rest = rest[2..].trim_start();
        }
        if rest.len() >= 3
            && rest[..3].eq_ignore_ascii_case("NOT")
            && (rest.len() == 3 || rest.as_bytes()[3].is_ascii_whitespace())
        {
            negate = true;
            rest = rest[3..].trim_start();
        }

        let (cond_result, after_cond) = if let Some(after) = strip_keyword_ci(rest, "EXIST") {
            let (path_tok, tail) = take_one_token(after);
            let expanded_path = self.expand_delayed(&self.expand_for_vars(&path_tok));
            (self.vfs.exists_wildcard(&self.cwd, &expanded_path), tail)
        } else if let Some(after) = strip_keyword_ci(rest, "DEFINED") {
            let (var_tok, tail) = take_one_token(after);
            let exists = self.get_env_dynamic(&var_tok).is_some();
            (exists, tail)
        } else if let Some(after) = strip_keyword_ci(rest, "ERRORLEVEL") {
            let (num_tok, tail) = take_one_token(after);
            let n = num_tok.parse::<i32>().unwrap_or(0);
            (self.last_errorlevel >= n, tail)
        } else if let Some(after) = strip_keyword_ci(rest, "CMDEXTVERSION") {
            let (num_tok, tail) = take_one_token(after);
            let n = num_tok.parse::<i32>().unwrap_or(0);
            (self.extensions_enabled && CMDEXTVERSION >= n, tail)
        } else {
            // Comparison: `lhs==rhs` or `lhs OP rhs`
            let (lhs_raw, after_lhs) = take_cmp_lhs(rest);
            let lhs = self.expand_delayed(&self.expand_for_vars(&lhs_raw));
            let after_lhs_trim = after_lhs.trim_start();
            if let Some(after_eq) = after_lhs_trim.strip_prefix("==") {
                let (rhs_raw, tail) = take_one_token(after_eq.trim_start());
                let rhs = self.expand_delayed(&self.expand_for_vars(&rhs_raw));
                let eq = if ignore_case {
                    lhs.eq_ignore_ascii_case(&rhs)
                } else {
                    lhs == rhs
                };
                (eq, tail)
            } else {
                let (op_tok, after_op) = take_one_token(after_lhs_trim);
                let (rhs_raw, tail) = take_one_token(after_op);
                let rhs = self.expand_delayed(&self.expand_for_vars(&rhs_raw));
                let res = eval_if_relop(&lhs, &op_tok, &rhs, ignore_case);
                (res, tail)
            }
        };

        let passed = cond_result ^ negate;
        let (then_branch, else_branch) = split_if_else(after_cond.trim_start());
        if passed {
            self.exec_expanded_line(then_branch, stdin, stdout, stderr);
        } else if let Some(eb) = else_branch {
            self.exec_expanded_line(eb, stdin, stdout, stderr);
        }
    }

    /// Exact NT 5.1 `FOR`, `FOR /L`, and `FOR /F`.
    fn exec_for(&mut self, line: &str, stdin: &str, stdout: &mut String, stderr: &mut String) {
        let mut rest = line[3..].trim_start();
        let mut mode = ForMode::Basic;
        let mut f_opts = ForFOptions::default();

        if let Some(after) = strip_switch_ci(rest, "/L") {
            mode = ForMode::Numeric;
            rest = after;
        } else if let Some(after) = strip_switch_ci(rest, "/F") {
            mode = ForMode::Parse;
            rest = after;
            if rest.starts_with('"') {
                if let Some(end_q) = rest[1..].find('"') {
                    let opt_str = &rest[1..1 + end_q];
                    f_opts = parse_for_f_options(opt_str);
                    rest = rest[2 + end_q..].trim_start();
                }
            }
        }

        // Parse loop variable `%i` (or `%%i`)
        let rest_strip = rest.strip_prefix('%').unwrap_or(rest);
        let rest_strip = rest_strip.strip_prefix('%').unwrap_or(rest_strip);
        let var_char = match rest_strip.chars().next() {
            Some(c) if c.is_ascii_alphabetic() => c,
            _ => {
                stderr.push_str("The syntax of the command is incorrect.\n");
                self.last_errorlevel = 1;
                return;
            }
        };
        rest = rest_strip[1..].trim_start();

        // Expect `IN (set) DO body`
        let after_in = match strip_keyword_ci(rest, "IN") {
            Some(a) => a.trim_start(),
            None => {
                stderr.push_str("The syntax of the command is incorrect.\n");
                self.last_errorlevel = 1;
                return;
            }
        };
        if !after_in.starts_with('(') {
            stderr.push_str("The syntax of the command is incorrect.\n");
            self.last_errorlevel = 1;
            return;
        }
        let close_paren = match find_matching_paren(after_in) {
            Some(idx) => idx,
            None => {
                stderr.push_str("The syntax of the command is incorrect.\n");
                self.last_errorlevel = 1;
                return;
            }
        };
        let set_spec = &after_in[1..close_paren];
        let after_set = after_in[close_paren + 1..].trim_start();
        let body = match strip_keyword_ci(after_set, "DO") {
            Some(b) => b.trim_start(),
            None => {
                stderr.push_str("The syntax of the command is incorrect.\n");
                self.last_errorlevel = 1;
                return;
            }
        };

        let prev_val = self.for_vars.get(&var_char).cloned();
        match mode {
            ForMode::Basic => {
                let items = split_for_set(set_spec);
                for item in items {
                    if item.contains('*') || item.contains('?') {
                        let norm = normalize_win_path(&self.cwd, &item);
                        let (dir, pat) = split_dir_pattern(&norm);
                        for (_, entry) in self.vfs.list_dir(&dir, &pat) {
                            if !entry.attrs.is_dir() {
                                self.for_vars.insert(var_char, entry.name);
                                self.exec_expanded_line(body, stdin, stdout, stderr);
                            }
                        }
                    } else {
                        self.for_vars.insert(var_char, item);
                        self.exec_expanded_line(body, stdin, stdout, stderr);
                    }
                    if self.exit_requested || self.batch_return {
                        break;
                    }
                }
            }
            ForMode::Numeric => {
                let nums: Vec<i32> = set_spec
                    .split(|c: char| c == ',' || c == ';' || c.is_ascii_whitespace())
                    .filter(|s| !s.is_empty())
                    .filter_map(|s| s.parse::<i32>().ok())
                    .collect();
                if nums.len() >= 3 {
                    let (start, step, end) = (nums[0], nums[1], nums[2]);
                    if step != 0 {
                        let mut cur = start;
                        let mut guard = 0usize;
                        while ((step > 0 && cur <= end) || (step < 0 && cur >= end))
                            && guard < 100_000
                        {
                            self.for_vars.insert(var_char, format!("{}", cur));
                            self.exec_expanded_line(body, stdin, stdout, stderr);
                            if self.exit_requested || self.batch_return {
                                break;
                            }
                            cur = cur.wrapping_add(step);
                            guard += 1;
                        }
                    }
                }
            }
            ForMode::Parse => {
                let text = self.resolve_for_f_source(set_spec, &f_opts);
                let mut saved_extra: Vec<(char, Option<String>)> = Vec::new();
                for (line_idx, raw_line) in text.lines().enumerate() {
                    if line_idx < f_opts.skip {
                        continue;
                    }
                    let trimmed = raw_line.trim_end_matches('\r');
                    if trimmed.is_empty() {
                        continue;
                    }
                    if let Some(eol) = f_opts.eol {
                        if trimmed.starts_with(eol) {
                            continue;
                        }
                    }
                    let assigned = extract_for_f_tokens(trimmed, &f_opts);
                    if assigned.is_empty() {
                        continue;
                    }
                    saved_extra.clear();
                    for (k, tok_val) in assigned.into_iter().enumerate() {
                        let target_c = ((var_char as u8).wrapping_add(k as u8)) as char;
                        saved_extra.push((target_c, self.for_vars.get(&target_c).cloned()));
                        self.for_vars.insert(target_c, tok_val);
                    }
                    self.exec_expanded_line(body, stdin, stdout, stderr);
                    for (c, old) in saved_extra.drain(..) {
                        match old {
                            Some(v) => {
                                self.for_vars.insert(c, v);
                            }
                            None => {
                                self.for_vars.remove(&c);
                            }
                        }
                    }
                    if self.exit_requested || self.batch_return {
                        break;
                    }
                }
            }
        }

        match prev_val {
            Some(v) => {
                self.for_vars.insert(var_char, v);
            }
            None => {
                self.for_vars.remove(&var_char);
            }
        }
    }

    fn resolve_for_f_source(&mut self, set_spec: &str, opts: &ForFOptions) -> String {
        let s = set_spec.trim();
        if opts.usebackq {
            if s.starts_with('`') && s.ends_with('`') && s.len() >= 2 {
                let cmd = &s[1..s.len() - 1];
                let mut out = String::new();
                let mut err = String::new();
                self.exec_expanded_line(cmd, "", &mut out, &mut err);
                return out;
            }
            if s.starts_with('\'') && s.ends_with('\'') && s.len() >= 2 {
                return String::from(&s[1..s.len() - 1]);
            }
        } else {
            if s.starts_with('\'') && s.ends_with('\'') && s.len() >= 2 {
                let cmd = &s[1..s.len() - 1];
                let mut out = String::new();
                let mut err = String::new();
                self.exec_expanded_line(cmd, "", &mut out, &mut err);
                return out;
            }
            if s.starts_with('"') && s.ends_with('"') && s.len() >= 2 {
                return String::from(&s[1..s.len() - 1]);
            }
        }
        // File path
        let path = normalize_win_path(&self.cwd, s.trim_matches('"'));
        match self.vfs.read_file(&path) {
            Some(b) => String::from_utf8_lossy(b).into_owned(),
            None => String::new(),
        }
    }
}

// --- Arithmetic expression parser (exact port of NT 5.1 base/cmd/cenv.c) ---

struct ArithParser<'a> {
    bytes: &'a [u8],
    pos: usize,
    engine: &'a mut Nt51CmdEngine,
}

impl<'a> ArithParser<'a> {
    const OPS: &'static [u8] = b"<>+-*/%()|^&=,";
    const UNARY_OPS: &'static [u8] = b"+-~!";

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() && self.bytes[self.pos] <= b' ' {
            self.pos += 1;
        }
    }

    fn peek(&mut self) -> Option<u8> {
        self.skip_ws();
        self.bytes.get(self.pos).copied()
    }

    fn parse_variable(&mut self) -> Option<String> {
        let c = self.peek()?;
        if c.is_ascii_digit() || Self::OPS.contains(&c) || Self::UNARY_OPS.contains(&c) {
            return None;
        }
        let start = self.pos;
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b <= b' ' || Self::OPS.contains(&b) || Self::UNARY_OPS.contains(&b) {
                break;
            }
            self.pos += 1;
        }
        Some(String::from_utf8_lossy(&self.bytes[start..self.pos]).into_owned())
    }

    fn get_var_i32(&mut self, name: &str) -> i32 {
        match self.engine.get_env_dynamic(name) {
            Some(val) => parse_c_int_auto(val.trim()).unwrap_or(0),
            None => 0,
        }
    }

    fn parse_expr(&mut self) -> Result<i32, SetArithError> {
        let mut val = self.parse_assign()?;
        while self.peek() == Some(b',') {
            self.pos += 1;
            val = self.parse_assign()?;
        }
        Ok(val)
    }

    fn parse_assign(&mut self) -> Result<i32, SetArithError> {
        let saved_pos = self.pos;
        if self.peek().is_none() {
            return Err(SetArithError::MissingOperand);
        }
        if let Some(var_name) = self.parse_variable() {
            if let Some(op_char) = self.peek() {
                let mut is_assign = false;
                let mut compound_op = b'=';
                if op_char == b'=' {
                    self.pos += 1;
                    is_assign = true;
                } else if Self::OPS.contains(&op_char)
                    && op_char != b'('
                    && op_char != b')'
                    && op_char != b','
                {
                    let op_pos = self.pos;
                    self.pos += 1;
                    let mut ok = true;
                    if op_char == b'<' || op_char == b'>' {
                        if self.peek() == Some(op_char) {
                            self.pos += 1;
                        } else {
                            ok = false;
                        }
                    }
                    if ok && self.peek() == Some(b'=') {
                        self.pos += 1;
                        compound_op = op_char;
                        is_assign = true;
                    } else {
                        self.pos = op_pos;
                    }
                }
                if is_assign {
                    let rhs = self.parse_assign()?;
                    let old = self.get_var_i32(&var_name);
                    let res = apply_arith_op(compound_op, old, rhs)?;
                    self.engine.set_env(&var_name, &format!("{}", res));
                    return Ok(res);
                }
            }
        }
        self.pos = saved_pos;
        self.parse_or()
    }

    fn parse_or(&mut self) -> Result<i32, SetArithError> {
        let mut left = self.parse_xor()?;
        while self.peek() == Some(b'|') {
            self.pos += 1;
            let right = self.parse_xor()?;
            left = apply_arith_op(b'|', left, right)?;
        }
        Ok(left)
    }

    fn parse_xor(&mut self) -> Result<i32, SetArithError> {
        let mut left = self.parse_and()?;
        while self.peek() == Some(b'^') {
            self.pos += 1;
            let right = self.parse_and()?;
            left = apply_arith_op(b'^', left, right)?;
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> Result<i32, SetArithError> {
        let mut left = self.parse_shift()?;
        while self.peek() == Some(b'&') {
            self.pos += 1;
            let right = self.parse_shift()?;
            left = apply_arith_op(b'&', left, right)?;
        }
        Ok(left)
    }

    fn parse_shift(&mut self) -> Result<i32, SetArithError> {
        let mut left = self.parse_add()?;
        while let Some(op) = self.peek() {
            if op != b'<' && op != b'>' {
                break;
            }
            self.pos += 1;
            if self.peek() != Some(op) {
                return Err(SetArithError::MissingOperator);
            }
            self.pos += 1;
            let right = self.parse_add()?;
            left = apply_arith_op(op, left, right)?;
        }
        Ok(left)
    }

    fn parse_add(&mut self) -> Result<i32, SetArithError> {
        let mut left = self.parse_mult()?;
        while let Some(op) = self.peek() {
            if op != b'+' && op != b'-' {
                break;
            }
            self.pos += 1;
            let right = self.parse_mult()?;
            left = apply_arith_op(op, left, right)?;
        }
        Ok(left)
    }

    fn parse_mult(&mut self) -> Result<i32, SetArithError> {
        let mut left = self.parse_unary()?;
        while let Some(op) = self.peek() {
            if op != b'*' && op != b'/' && op != b'%' {
                break;
            }
            self.pos += 1;
            let right = self.parse_unary()?;
            left = apply_arith_op(op, left, right)?;
        }
        Ok(left)
    }

    fn parse_unary(&mut self) -> Result<i32, SetArithError> {
        let c = match self.peek() {
            Some(ch) => ch,
            None => return Err(SetArithError::MissingOperand),
        };
        if c == b'(' {
            self.pos += 1;
            let val = self.parse_expr()?;
            if self.peek() != Some(b')') {
                return Err(SetArithError::MismatchedParens);
            }
            self.pos += 1;
            return Ok(val);
        }
        if Self::UNARY_OPS.contains(&c) {
            self.pos += 1;
            let val = self.parse_unary()?;
            return Ok(match c {
                b'+' => val,
                b'-' => val.wrapping_neg(),
                b'~' => !val,
                b'!' => i32::from(val == 0),
                _ => val,
            });
        }
        if c.is_ascii_digit() {
            return self.parse_number();
        }
        if let Some(var_name) = self.parse_variable() {
            return Ok(self.get_var_i32(&var_name));
        }
        Err(SetArithError::MissingOperand)
    }

    fn parse_number(&mut self) -> Result<i32, SetArithError> {
        let start = self.pos;
        let radix: u32 = if self.bytes[self.pos] == b'0' {
            if self.pos + 1 < self.bytes.len()
                && (self.bytes[self.pos + 1] == b'x' || self.bytes[self.pos + 1] == b'X')
            {
                self.pos += 2;
                16
            } else {
                8
            }
        } else {
            10
        };

        let digits_start = self.pos;
        let mut acc: u64 = 0;
        let mut overflow = false;
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            let d = (b as char).to_digit(radix);
            match d {
                Some(digit) => {
                    acc = acc.saturating_mul(radix as u64).saturating_add(digit as u64);
                    if acc > u32::MAX as u64 {
                        overflow = true;
                    }
                    self.pos += 1;
                }
                None => break,
            }
        }
        if radix == 16 && self.pos == digits_start {
            return Err(SetArithError::InvalidNumber);
        }
        if overflow {
            return Err(SetArithError::NumberTooLarge);
        }
        // Trailing alphanumeric (e.g. `08` or `09` in octal, or `12abc`) -> InvalidNumber
        if self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_alphanumeric() {
            return Err(SetArithError::InvalidNumber);
        }
        if self.pos == start {
            return Err(SetArithError::InvalidNumber);
        }
        Ok((acc as u32) as i32)
    }
}

fn apply_arith_op(op: u8, left: i32, right: i32) -> Result<i32, SetArithError> {
    match op {
        b'<' => {
            if right >= 32 {
                Ok(0)
            } else {
                Ok(left.wrapping_shl(right as u32))
            }
        }
        b'>' => {
            if right >= 32 {
                Ok(if left < 0 { -1 } else { 0 })
            } else {
                Ok(left.wrapping_shr(right as u32))
            }
        }
        b'+' => Ok(left.wrapping_add(right)),
        b'-' => Ok(left.wrapping_sub(right)),
        b'*' => Ok(left.wrapping_mul(right)),
        b'/' => {
            if right == 0 {
                Err(SetArithError::DivideByZero)
            } else {
                Ok(left.wrapping_div(right))
            }
        }
        b'%' => {
            if right == 0 {
                Err(SetArithError::DivideByZero)
            } else {
                Ok(left.wrapping_rem(right))
            }
        }
        b'|' => Ok(left | right),
        b'^' => Ok(left ^ right),
        b'&' => Ok(left & right),
        b'=' => Ok(right),
        _ => Err(SetArithError::MissingOperator),
    }
}

fn parse_c_int_auto(s: &str) -> Option<i32> {
    let s = s.trim();
    if s.is_empty() {
        return None;
    }
    let (neg, rest) = if let Some(r) = s.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = s.strip_prefix('+') {
        (false, r)
    } else {
        (false, s)
    };
    let val = if let Some(hex) = rest.strip_prefix("0x").or_else(|| rest.strip_prefix("0X")) {
        u32::from_str_radix(hex, 16).ok()? as i32
    } else if rest.starts_with('0') && rest.len() > 1 {
        u32::from_str_radix(&rest[1..], 8).ok()? as i32
    } else {
        rest.parse::<i32>().ok()?
    };
    Some(if neg { val.wrapping_neg() } else { val })
}

// --- cmd.exe helper functions ---

fn strip_quotes(s: &str) -> String {
    s.chars().filter(|&c| c != '"').collect()
}

fn apply_var_slice(base: &str, spec: &str) -> String {
    let chars: Vec<char> = base.chars().collect();
    let total = chars.len() as isize;
    let mut parts = spec.splitn(2, ',');
    let start_raw = parts.next().unwrap_or("0").trim().parse::<isize>().unwrap_or(0);
    let start = if start_raw < 0 {
        (total + start_raw).max(0) as usize
    } else {
        start_raw.min(total) as usize
    };
    if let Some(len_str) = parts.next() {
        let len_raw = len_str.trim().parse::<isize>().unwrap_or(0);
        let end = if len_raw < 0 {
            (total + len_raw).max(start as isize) as usize
        } else {
            (start + len_raw as usize).min(chars.len())
        };
        chars[start..end].iter().collect()
    } else {
        chars[start..].iter().collect()
    }
}

fn apply_var_replace(base: &str, old: &str, new: &str) -> String {
    if old.is_empty() {
        return String::from(base);
    }
    if let Some(prefix_pat) = old.strip_prefix('*') {
        let base_up = base.to_ascii_uppercase();
        let pat_up = prefix_pat.to_ascii_uppercase();
        if let Some(idx) = base_up.find(&pat_up) {
            return format!("{}{}", new, &base[idx + prefix_pat.len()..]);
        }
        return String::from(base);
    }
    let base_up = base.to_ascii_uppercase();
    let old_up = old.to_ascii_uppercase();
    let mut out = String::new();
    let mut i = 0;
    while i < base.len() {
        if base_up[i..].starts_with(&old_up) {
            out.push_str(new);
            i += old.len();
        } else {
            let ch = base[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ChainOp {
    Always,
    And,
    Or,
}

fn split_top_level_chain(s: &str) -> Option<(&str, ChainOp, &str)> {
    let bytes = s.as_bytes();
    let mut in_quotes = false;
    let mut paren_depth = 0usize;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if !in_quotes && b == b'^' {
            i += 2;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if b == b'(' {
                paren_depth += 1;
            } else if b == b')' && paren_depth > 0 {
                paren_depth -= 1;
            } else if paren_depth == 0 {
                if b == b'&' {
                    // Ignore `2>&1` or `1>&2`
                    if i > 0 && bytes[i - 1] == b'>' {
                        i += 1;
                        continue;
                    }
                    if i + 1 < bytes.len() && bytes[i + 1] == b'&' {
                        return Some((&s[..i], ChainOp::And, &s[i + 2..]));
                    }
                    return Some((&s[..i], ChainOp::Always, &s[i + 1..]));
                } else if b == b'|' && i + 1 < bytes.len() && bytes[i + 1] == b'|' {
                    return Some((&s[..i], ChainOp::Or, &s[i + 2..]));
                }
            }
        }
        i += 1;
    }
    None
}

fn split_top_level_pipes(s: &str) -> Vec<&str> {
    let bytes = s.as_bytes();
    let mut out = Vec::new();
    let mut in_quotes = false;
    let mut paren_depth = 0usize;
    let mut start = 0usize;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if !in_quotes && b == b'^' {
            i += 2;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if b == b'(' {
                paren_depth += 1;
            } else if b == b')' && paren_depth > 0 {
                paren_depth -= 1;
            } else if paren_depth == 0 && b == b'|' {
                out.push(&s[start..i]);
                start = i + 1;
            }
        }
        i += 1;
    }
    out.push(&s[start..]);
    out
}

struct ParsedRedirs {
    command: String,
    stdout_file: Option<(String, bool)>,
    stderr_file: Option<(String, bool)>,
    stdin_file: Option<String>,
    stderr_to_stdout: bool,
    stdout_to_stderr: bool,
}

fn parse_redirections(s: &str) -> ParsedRedirs {
    let bytes = s.as_bytes();
    let mut cmd = String::new();
    let mut stdout_file = None;
    let mut stderr_file = None;
    let mut stdin_file = None;
    let mut stderr_to_stdout = false;
    let mut stdout_to_stderr = false;
    let mut in_quotes = false;
    let mut i = 0;

    while i < bytes.len() {
        let b = bytes[i];
        if !in_quotes && b == b'^' && i + 1 < bytes.len() {
            cmd.push('^');
            cmd.push(bytes[i + 1] as char);
            i += 2;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
            cmd.push('"');
            i += 1;
            continue;
        }
        if !in_quotes {
            // Check `2>&1`, `1>&2`, `2>>`, `2>`, `1>>`, `1>`
            if (b == b'1' || b == b'2')
                && i + 1 < bytes.len()
                && bytes[i + 1] == b'>'
                && (i == 0 || bytes[i - 1].is_ascii_whitespace())
            {
                let fd = b;
                i += 2;
                if i + 1 < bytes.len() && bytes[i] == b'&' && (bytes[i + 1] == b'1' || bytes[i + 1] == b'2') {
                    if fd == b'2' && bytes[i + 1] == b'1' {
                        stderr_to_stdout = true;
                    } else if fd == b'1' && bytes[i + 1] == b'2' {
                        stdout_to_stderr = true;
                    }
                    i += 2;
                    continue;
                }
                let append = if i < bytes.len() && bytes[i] == b'>' {
                    i += 1;
                    true
                } else {
                    false
                };
                let (tok, next_i) = read_redir_target(s, i);
                i = next_i;
                if fd == b'2' {
                    stderr_file = Some((tok, append));
                } else {
                    stdout_file = Some((tok, append));
                }
                continue;
            }
            if b == b'>' {
                i += 1;
                let append = if i < bytes.len() && bytes[i] == b'>' {
                    i += 1;
                    true
                } else {
                    false
                };
                let (tok, next_i) = read_redir_target(s, i);
                i = next_i;
                stdout_file = Some((tok, append));
                continue;
            }
            if b == b'<' {
                i += 1;
                let (tok, next_i) = read_redir_target(s, i);
                i = next_i;
                stdin_file = Some(tok);
                continue;
            }
        }
        let ch = s[i..].chars().next().unwrap();
        cmd.push(ch);
        i += ch.len_utf8();
    }

    ParsedRedirs {
        command: cmd,
        stdout_file,
        stderr_file,
        stdin_file,
        stderr_to_stdout,
        stdout_to_stderr,
    }
}

fn read_redir_target(s: &str, mut i: usize) -> (String, usize) {
    let bytes = s.as_bytes();
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let mut out = String::new();
    let mut in_q = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            in_q = !in_q;
            i += 1;
            continue;
        }
        if !in_q && (b.is_ascii_whitespace() || b == b'>' || b == b'<' || b == b'&' || b == b'|') {
            break;
        }
        out.push(b as char);
        i += 1;
    }
    (out, i)
}

fn unescape_carets(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    let mut in_q = false;
    while let Some(c) = chars.next() {
        if c == '"' {
            in_q = !in_q;
            out.push(c);
        } else if !in_q && c == '^' {
            if let Some(next) = chars.next() {
                out.push(next);
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn strip_outer_parens(s: &str) -> Option<&str> {
    if !s.starts_with('(') || !s.ends_with(')') {
        return None;
    }
    let m = find_matching_paren(s)?;
    if m == s.len() - 1 {
        Some(s[1..m].trim())
    } else {
        None
    }
}

fn find_matching_paren(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut depth = 0usize;
    let mut in_q = false;
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'"' {
            in_q = !in_q;
        } else if !in_q {
            if b == b'(' {
                depth += 1;
            } else if b == b')' {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
        }
    }
    None
}

fn first_token_upper(s: &str) -> String {
    s.split(|c: char| c.is_ascii_whitespace() || c == '(')
        .next()
        .unwrap_or("")
        .to_ascii_uppercase()
}

fn split_command_and_args(s: &str) -> (&str, &str) {
    let bytes = s.as_bytes();
    // Handle `ECHO.`, `ECHO:`, `ECHO/`, `ECHO\`
    if s.len() >= 5 && s[..4].eq_ignore_ascii_case("ECHO") {
        let fifth = bytes[4];
        if fifth == b'.' || fifth == b':' || fifth == b'/' || fifth == b'\\' {
            return (&s[..5], &s[5..]);
        }
    }
    let mut i = 0;
    while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    (&s[..i], &s[i..])
}

fn tokenize_args(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_q = false;
    for c in s.chars() {
        if c == '"' {
            in_q = !in_q;
        } else if !in_q && c.is_ascii_whitespace() {
            if !cur.is_empty() {
                out.push(core::mem::take(&mut cur));
            }
        } else {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn tokenize_args_preserve_quotes(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_q = false;
    for c in s.chars() {
        if c == '"' {
            in_q = !in_q;
            cur.push(c);
        } else if !in_q && c.is_ascii_whitespace() {
            if !cur.is_empty() {
                out.push(core::mem::take(&mut cur));
            }
        } else {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn strip_keyword_ci<'a>(s: &'a str, kw: &str) -> Option<&'a str> {
    if s.len() < kw.len() || !s[..kw.len()].eq_ignore_ascii_case(kw) {
        return None;
    }
    if s.len() == kw.len() || s.as_bytes()[kw.len()].is_ascii_whitespace() {
        Some(s[kw.len()..].trim_start())
    } else {
        None
    }
}

fn strip_switch_ci<'a>(s: &'a str, sw: &str) -> Option<&'a str> {
    strip_keyword_ci(s, sw)
}

fn take_one_token(s: &str) -> (String, &str) {
    let s = s.trim_start();
    let bytes = s.as_bytes();
    let mut in_q = false;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            in_q = !in_q;
        } else if !in_q && bytes[i].is_ascii_whitespace() {
            break;
        }
        i += 1;
    }
    (String::from(&s[..i]), s[i..].trim_start())
}

fn take_cmp_lhs(s: &str) -> (String, &str) {
    let s = s.trim_start();
    let bytes = s.as_bytes();
    let mut in_q = false;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            in_q = !in_q;
        } else if !in_q {
            if bytes[i].is_ascii_whitespace() {
                break;
            }
            if bytes[i] == b'=' && i + 1 < bytes.len() && bytes[i + 1] == b'=' {
                break;
            }
        }
        i += 1;
    }
    (String::from(&s[..i]), &s[i..])
}

fn eval_if_relop(lhs: &str, op: &str, rhs: &str, ignore_case: bool) -> bool {
    let ord = match (parse_c_int_auto(lhs), parse_c_int_auto(rhs)) {
        (Some(a), Some(b)) => a.cmp(&b),
        _ => {
            if ignore_case {
                lhs.to_ascii_uppercase().cmp(&rhs.to_ascii_uppercase())
            } else {
                lhs.cmp(rhs)
            }
        }
    };
    match op.to_ascii_uppercase().as_str() {
        "EQU" => ord == core::cmp::Ordering::Equal,
        "NEQ" => ord != core::cmp::Ordering::Equal,
        "LSS" => ord == core::cmp::Ordering::Less,
        "LEQ" => ord != core::cmp::Ordering::Greater,
        "GTR" => ord == core::cmp::Ordering::Greater,
        "GEQ" => ord != core::cmp::Ordering::Less,
        _ => false,
    }
}

fn split_if_else(s: &str) -> (&str, Option<&str>) {
    let bytes = s.as_bytes();
    let mut in_q = false;
    let mut depth = 0usize;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            in_q = !in_q;
        } else if !in_q {
            if bytes[i] == b'(' {
                depth += 1;
            } else if bytes[i] == b')' && depth > 0 {
                depth -= 1;
            } else if depth == 0
                && i + 4 <= bytes.len()
                && s[i..i + 4].eq_ignore_ascii_case("ELSE")
                && (i == 0 || bytes[i - 1].is_ascii_whitespace() || bytes[i - 1] == b')')
                && (i + 4 == bytes.len() || bytes[i + 4].is_ascii_whitespace() || bytes[i + 4] == b'(')
            {
                return (s[..i].trim(), Some(s[i + 4..].trim()));
            }
        }
        i += 1;
    }
    (s.trim(), None)
}

fn parse_goto_target(line: &str) -> Option<String> {
    let rest = strip_keyword_ci(line.trim(), "GOTO")?;
    let tok = rest.split_ascii_whitespace().next()?;
    Some(tok.trim_start_matches(':').to_string())
}

fn parse_call_label(line: &str) -> Option<(String, Vec<String>)> {
    let rest = strip_keyword_ci(line.trim(), "CALL")?;
    let tokens = tokenize_args(rest);
    let first = tokens.first()?;
    let lbl = first.strip_prefix(':')?;
    if lbl.is_empty() {
        return None;
    }
    Some((String::from(lbl), tokens[1..].to_vec()))
}

fn parse_shift(line: &str) -> Option<usize> {
    let rest = strip_keyword_ci(line.trim(), "SHIFT")?;
    let t = rest.trim();
    if t.is_empty() {
        return Some(0);
    }
    if let Some(num) = t.strip_prefix('/') {
        if let Ok(n) = num.parse::<usize>() {
            if n <= 8 {
                return Some(n);
            }
        }
    }
    Some(0)
}

#[derive(Clone, Copy)]
enum ForMode {
    Basic,
    Numeric,
    Parse,
}

#[derive(Clone, Debug)]
struct ForFOptions {
    eol: Option<char>,
    skip: usize,
    delims: String,
    tokens: Vec<ForTokenSpec>,
    usebackq: bool,
}

#[derive(Clone, Copy, Debug)]
enum ForTokenSpec {
    Single(usize),
    Range(usize, usize),
    Rest,
}

impl Default for ForFOptions {
    fn default() -> Self {
        Self {
            eol: Some(';'),
            skip: 0,
            delims: String::from(" \t"),
            tokens: vec![ForTokenSpec::Single(1)],
            usebackq: false,
        }
    }
}

fn parse_for_f_options(opt_str: &str) -> ForFOptions {
    let mut opts = ForFOptions::default();
    let mut rest = opt_str.trim();
    while !rest.is_empty() {
        if let Some(after) = strip_prefix_ci(rest, "delims=") {
            // delims= runs until next space unless space is the last char
            if let Some(sp) = after.find(' ') {
                let d = &after[..sp];
                opts.delims = String::from(d);
                rest = after[sp + 1..].trim_start();
            } else {
                opts.delims = String::from(after);
                break;
            }
            continue;
        }
        let (tok, next) = take_one_token(rest);
        rest = next;
        if let Some(v) = strip_prefix_ci(&tok, "eol=") {
            opts.eol = v.chars().next();
        } else if let Some(v) = strip_prefix_ci(&tok, "skip=") {
            opts.skip = v.parse::<usize>().unwrap_or(0);
        } else if let Some(v) = strip_prefix_ci(&tok, "tokens=") {
            opts.tokens = parse_tokens_spec(v);
        } else if tok.eq_ignore_ascii_case("usebackq") {
            opts.usebackq = true;
        }
    }
    opts
}

fn strip_prefix_ci<'a>(s: &'a str, p: &str) -> Option<&'a str> {
    if s.len() >= p.len() && s[..p.len()].eq_ignore_ascii_case(p) {
        Some(&s[p.len()..])
    } else {
        None
    }
}

fn parse_tokens_spec(spec: &str) -> Vec<ForTokenSpec> {
    let mut out = Vec::new();
    for part in spec.split(',') {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        if p == "*" {
            out.push(ForTokenSpec::Rest);
            continue;
        }
        let has_star = p.ends_with('*');
        let core_p = p.trim_end_matches('*');
        if let Some(dash) = core_p.find('-') {
            let a = core_p[..dash].parse::<usize>().unwrap_or(1);
            let b = core_p[dash + 1..].parse::<usize>().unwrap_or(a);
            out.push(ForTokenSpec::Range(a, b));
        } else if let Ok(n) = core_p.parse::<usize>() {
            out.push(ForTokenSpec::Single(n));
        }
        if has_star {
            out.push(ForTokenSpec::Rest);
        }
    }
    if out.is_empty() {
        out.push(ForTokenSpec::Single(1));
    }
    out
}

fn extract_for_f_tokens(line: &str, opts: &ForFOptions) -> Vec<String> {
    if opts.delims.is_empty() {
        return vec![String::from(line)];
    }
    // Split into (start_byte, end_byte) of each non-delimiter token
    let mut spans: Vec<(usize, usize)> = Vec::new();
    let mut cur_start: Option<usize> = None;
    for (idx, ch) in line.char_indices() {
        if opts.delims.contains(ch) {
            if let Some(st) = cur_start.take() {
                spans.push((st, idx));
            }
        } else if cur_start.is_none() {
            cur_start = Some(idx);
        }
    }
    if let Some(st) = cur_start {
        spans.push((st, line.len()));
    }
    if spans.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::new();
    let mut highest_used = 0usize;
    for spec in &opts.tokens {
        match *spec {
            ForTokenSpec::Single(n) => {
                if n >= 1 && n <= spans.len() {
                    let (a, b) = spans[n - 1];
                    out.push(String::from(&line[a..b]));
                    if n > highest_used {
                        highest_used = n;
                    }
                } else {
                    out.push(String::new());
                }
            }
            ForTokenSpec::Range(a, b) => {
                for n in a..=b {
                    if n >= 1 && n <= spans.len() {
                        let (s, e) = spans[n - 1];
                        out.push(String::from(&line[s..e]));
                        if n > highest_used {
                            highest_used = n;
                        }
                    } else {
                        out.push(String::new());
                    }
                }
            }
            ForTokenSpec::Rest => {
                if highest_used < spans.len() {
                    let (s, _) = spans[highest_used];
                    out.push(String::from(&line[s..]));
                } else {
                    out.push(String::new());
                }
            }
        }
    }
    out
}

fn split_for_set(set_spec: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_q = false;
    for c in set_spec.chars() {
        if c == '"' {
            in_q = !in_q;
            cur.push(c);
        } else if !in_q && (c.is_ascii_whitespace() || c == ',' || c == ';' || c == '=') {
            if !cur.is_empty() {
                out.push(core::mem::take(&mut cur));
            }
        } else {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn matches_attr_filter(attrs: CmdFileAttrs, filter: Option<&str>) -> bool {
    let f = match filter {
        None => return !attrs.is_hidden() && !attrs.is_system(),
        Some("") => return true,
        Some(s) => s,
    };
    let chars: Vec<char> = f.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let neg = if chars[i] == '-' {
            i += 1;
            true
        } else {
            false
        };
        if i >= chars.len() {
            break;
        }
        let has = match chars[i] {
            'D' => attrs.is_dir(),
            'R' => attrs.is_readonly(),
            'H' => attrs.is_hidden(),
            'A' => attrs.is_archive(),
            'S' => attrs.is_system(),
            _ => true,
        };
        if neg {
            if has {
                return false;
            }
        } else if !has {
            return false;
        }
        i += 1;
    }
    true
}

fn sort_dir_entries(entries: &mut [(String, CmdVfsEntry)], order: &str) {
    let mut keys: Vec<(char, bool)> = Vec::new();
    let chars: Vec<char> = order.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let rev = if chars[i] == '-' {
            i += 1;
            true
        } else {
            false
        };
        if i < chars.len() {
            keys.push((chars[i], rev));
            i += 1;
        }
    }
    entries.sort_by(|a, b| {
        for &(k, rev) in &keys {
            let ord = match k {
                'N' => a.1.name.to_ascii_uppercase().cmp(&b.1.name.to_ascii_uppercase()),
                'S' => a.1.content.len().cmp(&b.1.content.len()),
                'G' => b.1.attrs.is_dir().cmp(&a.1.attrs.is_dir()),
                'E' => {
                    let ext_a = a.1.name.rsplit('.').next().unwrap_or("").to_ascii_uppercase();
                    let ext_b = b.1.name.rsplit('.').next().unwrap_or("").to_ascii_uppercase();
                    ext_a.cmp(&ext_b)
                }
                'D' => a.1.timestamp.cmp(&b.1.timestamp),
                _ => core::cmp::Ordering::Equal,
            };
            let ord = if rev { ord.reverse() } else { ord };
            if ord != core::cmp::Ordering::Equal {
                return ord;
            }
        }
        core::cmp::Ordering::Equal
    });
}

// ============================================================================
// Part 2: NT 5.1 WordPad Document, Ruler & RTF 1.5 Engine
// ============================================================================

/// Exact NT 5.1 WordPad menu, toolbar, and color command IDs
/// verified from `shell/osshell/accesory/wordpad/resource.h` and `mfc42/afxres.h`.
pub mod wordpad_ids {
    pub const ID_SEPARATOR: u16 = 0;

    // Standard MFC File commands (afxres.h)
    pub const ID_FILE_NEW: u16 = 0xE100;
    pub const ID_FILE_OPEN: u16 = 0xE101;
    pub const ID_FILE_SAVE: u16 = 0xE103;
    pub const ID_FILE_SAVE_AS: u16 = 0xE104;
    pub const ID_FILE_PRINT: u16 = 0xE107;
    pub const ID_FILE_PRINT_DIRECT: u16 = 0xE108;
    pub const ID_FILE_PRINT_PREVIEW: u16 = 0xE109;
    pub const ID_FILE_SEND_MAIL: u16 = 0xE10C;

    // Standard MFC Edit commands (afxres.h)
    pub const ID_EDIT_CLEAR: u16 = 0xE120;
    pub const ID_EDIT_COPY: u16 = 0xE122;
    pub const ID_EDIT_CUT: u16 = 0xE123;
    pub const ID_EDIT_FIND: u16 = 0xE124;
    pub const ID_EDIT_PASTE: u16 = 0xE125;
    pub const ID_EDIT_PASTE_SPECIAL: u16 = 0xE127;
    pub const ID_EDIT_REPEAT: u16 = 0xE128;
    pub const ID_EDIT_REPLACE: u16 = 0xE129;
    pub const ID_EDIT_SELECT_ALL: u16 = 0xE12A;
    pub const ID_EDIT_UNDO: u16 = 0xE12B;
    pub const ID_EDIT_REDO: u16 = 0xE12C;

    // Standard MFC App / Format / View / OLE commands (afxres.h)
    pub const ID_APP_ABOUT: u16 = 0xE140;
    pub const ID_APP_EXIT: u16 = 0xE141;
    pub const ID_FORMAT_FONT: u16 = 0xE160;
    pub const ID_OLE_INSERT_NEW: u16 = 0xE200;
    pub const ID_OLE_EDIT_LINKS: u16 = 0xE201;
    pub const ID_OLE_EDIT_PROPERTIES: u16 = 0xE204;
    pub const ID_VIEW_TOOLBAR: u16 = 0xE800;
    pub const ID_VIEW_STATUS_BAR: u16 = 0xE801;

    // WordPad-specific command IDs (wordpad/resource.h)
    pub const ID_PAGE_SETUP: u16 = 32771;
    pub const ID_VIEW_OPTIONS: u16 = 32776;
    pub const ID_INSERT_BULLET: u16 = 32777;
    pub const ID_INSERT_DATE_TIME: u16 = 32778;
    pub const ID_FORMAT_PARAGRAPH: u16 = 32780;
    pub const ID_FORMAT_TABS: u16 = 32781;

    pub const ID_COLOR0: u16 = 32782;
    pub const ID_COLOR1: u16 = 32783;
    pub const ID_COLOR2: u16 = 32784;
    pub const ID_COLOR3: u16 = 32785;
    pub const ID_COLOR4: u16 = 32786;
    pub const ID_COLOR5: u16 = 32787;
    pub const ID_COLOR6: u16 = 32788;
    pub const ID_COLOR7: u16 = 32789;
    pub const ID_COLOR8: u16 = 32790;
    pub const ID_COLOR9: u16 = 32791;
    pub const ID_COLOR10: u16 = 32792;
    pub const ID_COLOR11: u16 = 32793;
    pub const ID_COLOR12: u16 = 32794;
    pub const ID_COLOR13: u16 = 32795;
    pub const ID_COLOR14: u16 = 32796;
    pub const ID_COLOR15: u16 = 32797;
    pub const ID_COLOR16: u16 = 32798; // Automatic

    pub const ID_CHAR_BOLD: u16 = 32799;
    pub const ID_CHAR_ITALIC: u16 = 32800;
    pub const ID_CHAR_COLOR: u16 = 32801;
    pub const ID_CHAR_UNDERLINE: u16 = 32802;
    pub const ID_PARA_LEFT: u16 = 32803;
    pub const ID_PARA_CENTER: u16 = 32804;
    pub const ID_PARA_RIGHT: u16 = 32805;

    pub const ID_VIEW_FORMATBAR: u16 = 59396;
    pub const ID_VIEW_RULER: u16 = 59397;

    /// Standard WordPad toolbar button layout (`wordpad/mainfrm.cpp`).
    pub const WORDPAD_TOOLBAR_BUTTONS: &[u16] = &[
        ID_FILE_NEW,
        ID_FILE_OPEN,
        ID_FILE_SAVE,
        ID_SEPARATOR,
        ID_FILE_PRINT_DIRECT,
        ID_FILE_PRINT_PREVIEW,
        ID_SEPARATOR,
        ID_EDIT_FIND,
        ID_SEPARATOR,
        ID_EDIT_CUT,
        ID_EDIT_COPY,
        ID_EDIT_PASTE,
        ID_EDIT_UNDO,
        ID_SEPARATOR,
        ID_INSERT_DATE_TIME,
    ];

    /// Format Bar button layout (`wordpad/mainfrm.cpp`).
    pub const WORDPAD_FORMATBAR_BUTTONS: &[u16] = &[
        ID_CHAR_BOLD,
        ID_CHAR_ITALIC,
        ID_CHAR_UNDERLINE,
        ID_CHAR_COLOR,
        ID_SEPARATOR,
        ID_PARA_LEFT,
        ID_PARA_CENTER,
        ID_PARA_RIGHT,
        ID_SEPARATOR,
        ID_INSERT_BULLET,
    ];

    /// Exact 16-color palette for `ID_COLOR0..ID_COLOR15` (`wordpad/colorlis.cpp`
    /// mapped against Win32 `DEFAULT_PALETTE`).
    pub const WORDPAD_COLOR_PALETTE: [(u8, u8, u8); 16] = [
        (0x00, 0x00, 0x00), // 0: Black
        (0x80, 0x00, 0x00), // 1: Maroon / Dark Red
        (0x00, 0x80, 0x00), // 2: Dark Green
        (0x80, 0x80, 0x00), // 3: Olive / Light Brown
        (0x00, 0x00, 0x80), // 4: Navy / Dark Blue
        (0x80, 0x00, 0x80), // 5: Purple
        (0x00, 0x80, 0x80), // 6: Teal / Dark Cyan
        (0x80, 0x80, 0x80), // 7: Gray
        (0xC0, 0xC0, 0xC0), // 8: Silver / Light Gray
        (0xFF, 0x00, 0x00), // 9: Red
        (0x00, 0xFF, 0x00), // 10: Lime / Green
        (0xFF, 0xFF, 0x00), // 11: Yellow
        (0x00, 0x00, 0xFF), // 12: Blue
        (0xFF, 0x00, 0xFF), // 13: Fuchsia / Magenta
        (0x00, 0xFF, 0xFF), // 14: Aqua / Cyan
        (0xFF, 0xFF, 0xFF), // 15: White
    ];

    pub const TWIPS_PER_INCH: i32 = 1440;
    pub const TWIPS_PER_PT: i32 = 20;
    pub const MAX_TAB_STOPS: usize = 32;
}

/// RTF font family classification (`\fnil`, `\froman`, `\fswiss`, etc.).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RtfFontFamily {
    Nil,
    Roman,
    Swiss,
    Modern,
    Script,
    Decor,
    Tech,
    Bidi,
}

impl RtfFontFamily {
    pub fn rtf_tag(self) -> &'static str {
        match self {
            Self::Nil => "\\fnil",
            Self::Roman => "\\froman",
            Self::Swiss => "\\fswiss",
            Self::Modern => "\\fmodern",
            Self::Script => "\\fscript",
            Self::Decor => "\\fdecor",
            Self::Tech => "\\ftech",
            Self::Bidi => "\\fbidi",
        }
    }
}

/// Entry in an RTF 1.5 `{\fonttbl ...}` table.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RtfFont {
    pub id: u16,
    pub family: RtfFontFamily,
    pub charset: u8,
    pub name: String,
}

/// RGB entry in an RTF 1.5 `{\colortbl ...}` table (index 0 is automatic color).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RtfColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

/// Character formatting attributes for a WordPad text run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CharFormat {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    /// Font size in half-points (`\fsN`, default 20 = 10 pt).
    pub font_size_half_pts: u16,
    /// Font index in `font_table` (`\fN`).
    pub font_index: u16,
    /// Color index in `color_table` (`\cfN`, 0 = auto).
    pub color_index: u16,
}

impl Default for CharFormat {
    fn default() -> Self {
        Self {
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            font_size_half_pts: 20,
            font_index: 0,
            color_index: 0,
        }
    }
}

/// Paragraph horizontal alignment (`\ql`, `\qc`, `\qr`, `\qj`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ParaAlignment {
    #[default]
    Left,
    Center,
    Right,
    Justify,
}

/// Paragraph formatting and ruler state (all measurements in twips; 1440 twips = 1 inch).
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct ParaFormat {
    pub alignment: ParaAlignment,
    pub left_indent_twips: i32,
    pub right_indent_twips: i32,
    pub first_line_indent_twips: i32,
    pub tab_stops_twips: Vec<i32>,
    pub bullet: bool,
}

/// Contiguous text run sharing a single `CharFormat`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TextRun {
    pub text: String,
    pub format: CharFormat,
}

/// A single WordPad paragraph.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Paragraph {
    pub format: ParaFormat,
    pub runs: Vec<TextRun>,
}

impl Paragraph {
    pub fn plain_text(&self) -> String {
        let mut out = String::new();
        for r in &self.runs {
            out.push_str(&r.text);
        }
        out
    }

    pub fn char_len(&self) -> usize {
        self.runs.iter().map(|r| r.text.chars().count()).sum()
    }

    /// Merges adjacent runs with identical formatting and drops empty runs.
    pub fn normalize_runs(&mut self) {
        let mut merged: Vec<TextRun> = Vec::new();
        for run in self.runs.drain(..) {
            if run.text.is_empty() {
                continue;
            }
            if let Some(last) = merged.last_mut() {
                if last.format == run.format {
                    last.text.push_str(&run.text);
                    continue;
                }
            }
            merged.push(run);
        }
        self.runs = merged;
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct DocSnapshot {
    paragraphs: Vec<Paragraph>,
    sel_start: usize,
    sel_end: usize,
}

/// 1:1 NT 5.1 WordPad document, ruler, and RTF 1.5 engine.
#[derive(Clone, Debug)]
pub struct Nt51WordPadDoc {
    pub font_table: Vec<RtfFont>,
    pub color_table: Vec<Option<RtfColor>>,
    pub paragraphs: Vec<Paragraph>,
    pub sel_start: usize,
    pub sel_end: usize,
    pub page_width_twips: i32,
    pub left_margin_twips: i32,
    pub right_margin_twips: i32,
    pub modified: bool,
    undo_stack: Vec<DocSnapshot>,
    redo_stack: Vec<DocSnapshot>,
}

impl Default for Nt51WordPadDoc {
    fn default() -> Self {
        Self::new()
    }
}

impl Nt51WordPadDoc {
    pub fn new() -> Self {
        Self {
            font_table: vec![RtfFont {
                id: 0,
                family: RtfFontFamily::Swiss,
                charset: 0,
                name: String::from("Arial"),
            }],
            color_table: vec![None], // index 0 = auto
            paragraphs: vec![Paragraph::default()],
            sel_start: 0,
            sel_end: 0,
            page_width_twips: 12_240,  // 8.5 in
            left_margin_twips: 1_800,  // 1.25 in
            right_margin_twips: 1_800, // 1.25 in
            modified: false,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
        }
    }

    pub fn ruler_content_width_twips(&self) -> i32 {
        (self.page_width_twips - self.left_margin_twips - self.right_margin_twips).max(0)
    }

    pub fn ensure_font(&mut self, name: &str, family: RtfFontFamily) -> u16 {
        if let Some(f) = self
            .font_table
            .iter()
            .find(|f| f.name.eq_ignore_ascii_case(name))
        {
            return f.id;
        }
        let next_id = self
            .font_table
            .iter()
            .map(|f| f.id)
            .max()
            .map(|m| m + 1)
            .unwrap_or(0);
        self.font_table.push(RtfFont {
            id: next_id,
            family,
            charset: 0,
            name: String::from(name),
        });
        next_id
    }

    pub fn ensure_color(&mut self, color: RtfColor) -> u16 {
        for (idx, entry) in self.color_table.iter().enumerate() {
            if *entry == Some(color) {
                return idx as u16;
            }
        }
        let idx = self.color_table.len() as u16;
        self.color_table.push(Some(color));
        idx
    }

    pub fn plain_text(&self) -> String {
        let mut out = String::new();
        for (idx, p) in self.paragraphs.iter().enumerate() {
            if idx > 0 {
                out.push('\n');
            }
            out.push_str(&p.plain_text());
        }
        out
    }

    pub fn total_chars(&self) -> usize {
        if self.paragraphs.is_empty() {
            return 0;
        }
        let text_chars: usize = self.paragraphs.iter().map(|p| p.char_len()).sum();
        text_chars + (self.paragraphs.len() - 1)
    }

    fn push_undo(&mut self) {
        const MAX_UNDO: usize = 128;
        if self.undo_stack.len() >= MAX_UNDO {
            self.undo_stack.remove(0);
        }
        self.undo_stack.push(DocSnapshot {
            paragraphs: self.paragraphs.clone(),
            sel_start: self.sel_start,
            sel_end: self.sel_end,
        });
        self.redo_stack.clear();
        self.modified = true;
    }

    pub fn undo(&mut self) -> bool {
        if let Some(snap) = self.undo_stack.pop() {
            self.redo_stack.push(DocSnapshot {
                paragraphs: self.paragraphs.clone(),
                sel_start: self.sel_start,
                sel_end: self.sel_end,
            });
            self.paragraphs = snap.paragraphs;
            self.sel_start = snap.sel_start;
            self.sel_end = snap.sel_end;
            true
        } else {
            false
        }
    }

    pub fn redo(&mut self) -> bool {
        if let Some(snap) = self.redo_stack.pop() {
            self.undo_stack.push(DocSnapshot {
                paragraphs: self.paragraphs.clone(),
                sel_start: self.sel_start,
                sel_end: self.sel_end,
            });
            self.paragraphs = snap.paragraphs;
            self.sel_start = snap.sel_start;
            self.sel_end = snap.sel_end;
            true
        } else {
            false
        }
    }

    /// Maps a flat document character offset to `(para_index, char_offset_within_para)`.
    fn locate_char(&self, pos: usize) -> (usize, usize) {
        let mut remaining = pos;
        for (idx, p) in self.paragraphs.iter().enumerate() {
            let len = p.char_len();
            if remaining <= len {
                return (idx, remaining);
            }
            remaining = remaining.saturating_sub(len + 1);
        }
        let last = self.paragraphs.len().saturating_sub(1);
        (last, self.paragraphs[last].char_len())
    }

    /// Inserts `text` with `fmt` at flat character offset `pos` (splitting paragraphs on `\n`).
    pub fn insert_text(&mut self, pos: usize, text: &str, fmt: CharFormat) {
        if text.is_empty() {
            return;
        }
        self.push_undo();
        self.insert_text_raw(pos, text, fmt);
    }

    fn insert_text_raw(&mut self, pos: usize, text: &str, fmt: CharFormat) {
        let pos = pos.min(self.total_chars());
        let (p_idx, c_off) = self.locate_char(pos);
        let (before_runs, after_runs) = split_para_runs(&self.paragraphs[p_idx].runs, c_off);
        let para_fmt = self.paragraphs[p_idx].format.clone();

        let lines: Vec<&str> = text.split('\n').collect();
        if lines.len() == 1 {
            let mut runs = before_runs;
            runs.push(TextRun {
                text: String::from(lines[0]),
                format: fmt,
            });
            runs.extend(after_runs);
            self.paragraphs[p_idx].runs = runs;
            self.paragraphs[p_idx].normalize_runs();
        } else {
            let mut first_runs = before_runs;
            first_runs.push(TextRun {
                text: String::from(lines[0]),
                format: fmt,
            });
            self.paragraphs[p_idx].runs = first_runs;
            self.paragraphs[p_idx].normalize_runs();

            let mut new_paras = Vec::new();
            for (li, line) in lines[1..].iter().enumerate() {
                let mut p = Paragraph {
                    format: para_fmt.clone(),
                    runs: Vec::new(),
                };
                if !line.is_empty() {
                    p.runs.push(TextRun {
                        text: String::from(*line),
                        format: fmt,
                    });
                }
                if li + 1 == lines.len() - 1 {
                    p.runs.extend(after_runs.clone());
                }
                p.normalize_runs();
                new_paras.push(p);
            }
            for (offset, p) in new_paras.into_iter().enumerate() {
                self.paragraphs.insert(p_idx + 1 + offset, p);
            }
        }
        let new_pos = pos + text.chars().count();
        self.sel_start = new_pos;
        self.sel_end = new_pos;
    }

    /// Deletes flat character range `[start, end)`.
    pub fn delete_range(&mut self, start: usize, end: usize) {
        let total = self.total_chars();
        let start = start.min(total);
        let end = end.min(total);
        if start >= end {
            return;
        }
        self.push_undo();
        self.delete_range_raw(start, end);
    }

    fn delete_range_raw(&mut self, start: usize, end: usize) {
        let (sp, sc) = self.locate_char(start);
        let (ep, ec) = self.locate_char(end);
        let (left_runs, _) = split_para_runs(&self.paragraphs[sp].runs, sc);
        let (_, right_runs) = split_para_runs(&self.paragraphs[ep].runs, ec);
        let mut combined = left_runs;
        combined.extend(right_runs);
        self.paragraphs[sp].runs = combined;
        self.paragraphs[sp].normalize_runs();
        if ep > sp {
            self.paragraphs.drain(sp + 1..=ep);
        }
        self.sel_start = start;
        self.sel_end = start;
    }

    /// Applies a character-format mutation to flat range `[start, end)`.
    pub fn apply_char_format<F: FnMut(&mut CharFormat)>(&mut self, start: usize, end: usize, mut f: F) {
        let total = self.total_chars();
        let start = start.min(total);
        let end = end.min(total);
        if start >= end {
            return;
        }
        self.push_undo();
        let mut cur_offset = 0usize;
        for para in &mut self.paragraphs {
            let plen = para.char_len();
            let p_start = cur_offset;
            let p_end = cur_offset + plen;
            if end > p_start && start < p_end {
                let local_s = start.saturating_sub(p_start);
                let local_e = (end - p_start).min(plen);
                let (left, rest) = split_para_runs(&para.runs, local_s);
                let (mut mid, right) = split_para_runs(&rest, local_e - local_s);
                for run in &mut mid {
                    f(&mut run.format);
                }
                let mut rebuilt = left;
                rebuilt.extend(mid);
                rebuilt.extend(right);
                para.runs = rebuilt;
                para.normalize_runs();
            }
            cur_offset = p_end + 1;
        }
    }

    pub fn set_para_format(&mut self, para_idx: usize, fmt: ParaFormat) -> bool {
        if para_idx >= self.paragraphs.len() {
            return false;
        }
        self.push_undo();
        self.paragraphs[para_idx].format = fmt;
        true
    }

    pub fn add_tab_stop(&mut self, para_idx: usize, twips: i32) -> bool {
        if para_idx >= self.paragraphs.len() || twips < 0 {
            return false;
        }
        let tabs = &self.paragraphs[para_idx].format.tab_stops_twips;
        if tabs.contains(&twips) {
            return true;
        }
        if tabs.len() >= wordpad_ids::MAX_TAB_STOPS {
            return false;
        }
        self.push_undo();
        let tabs = &mut self.paragraphs[para_idx].format.tab_stops_twips;
        tabs.push(twips);
        tabs.sort_unstable();
        true
    }

    pub fn clear_tab_stop(&mut self, para_idx: usize, twips: i32) -> bool {
        if para_idx >= self.paragraphs.len() {
            return false;
        }
        if let Some(pos) = self.paragraphs[para_idx]
            .format
            .tab_stops_twips
            .iter()
            .position(|&t| t == twips)
        {
            self.push_undo();
            self.paragraphs[para_idx].format.tab_stops_twips.remove(pos);
            true
        } else {
            false
        }
    }

    pub fn clear_all_tab_stops(&mut self, para_idx: usize) {
        if para_idx < self.paragraphs.len()
            && !self.paragraphs[para_idx].format.tab_stops_twips.is_empty()
        {
            self.push_undo();
            self.paragraphs[para_idx].format.tab_stops_twips.clear();
        }
    }

    /// Searches for `needle` starting at flat character offset `from_pos`.
    pub fn find(
        &self,
        needle: &str,
        from_pos: usize,
        match_case: bool,
        whole_word: bool,
    ) -> Option<(usize, usize)> {
        if needle.is_empty() {
            return None;
        }
        let text = self.plain_text();
        let hay_chars: Vec<char> = text.chars().collect();
        let ndl_chars: Vec<char> = needle.chars().collect();
        if ndl_chars.len() > hay_chars.len() || from_pos > hay_chars.len() {
            return None;
        }
        let max_start = hay_chars.len() - ndl_chars.len();
        for start in from_pos..=max_start {
            let matched = (0..ndl_chars.len()).all(|k| {
                let a = hay_chars[start + k];
                let b = ndl_chars[k];
                if match_case {
                    a == b
                } else {
                    a.to_ascii_lowercase() == b.to_ascii_lowercase()
                }
            });
            if !matched {
                continue;
            }
            if whole_word {
                let left_ok = start == 0 || !is_word_char(hay_chars[start - 1]);
                let end = start + ndl_chars.len();
                let right_ok = end == hay_chars.len() || !is_word_char(hay_chars[end]);
                if !left_ok || !right_ok {
                    continue;
                }
            }
            return Some((start, start + ndl_chars.len()));
        }
        None
    }

    pub fn replace_next(
        &mut self,
        needle: &str,
        replacement: &str,
        from_pos: usize,
        match_case: bool,
        whole_word: bool,
    ) -> Option<(usize, usize)> {
        let (s, e) = self.find(needle, from_pos, match_case, whole_word)?;
        let fmt = self.char_format_at(s);
        self.push_undo();
        self.delete_range_raw(s, e);
        if !replacement.is_empty() {
            self.insert_text_raw(s, replacement, fmt);
        }
        Some((s, s + replacement.chars().count()))
    }

    pub fn replace_all(
        &mut self,
        needle: &str,
        replacement: &str,
        match_case: bool,
        whole_word: bool,
    ) -> usize {
        let mut count = 0usize;
        let mut cursor = 0usize;
        while let Some((s, e)) = self.find(needle, cursor, match_case, whole_word) {
            if count == 0 {
                self.push_undo();
            }
            let fmt = self.char_format_at(s);
            self.delete_range_raw(s, e);
            if !replacement.is_empty() {
                self.insert_text_raw(s, replacement, fmt);
            }
            cursor = s + replacement.chars().count();
            count += 1;
        }
        count
    }

    pub fn char_format_at(&self, pos: usize) -> CharFormat {
        let (p_idx, c_off) = self.locate_char(pos);
        let mut acc = 0usize;
        for run in &self.paragraphs[p_idx].runs {
            let len = run.text.chars().count();
            if c_off < acc + len || (c_off == acc + len && len > 0) {
                return run.format;
            }
            acc += len;
        }
        CharFormat::default()
    }

    /// Dispatches an exact NT 5.1 WordPad menu/toolbar command ID.
    pub fn dispatch_command(&mut self, cmd_id: u16) -> bool {
        use wordpad_ids::*;
        let (s, e) = (self.sel_start.min(self.sel_end), self.sel_start.max(self.sel_end));
        match cmd_id {
            ID_EDIT_UNDO => self.undo(),
            ID_EDIT_REDO => self.redo(),
            ID_EDIT_SELECT_ALL => {
                self.sel_start = 0;
                self.sel_end = self.total_chars();
                true
            }
            ID_EDIT_CLEAR => {
                if s < e {
                    self.delete_range(s, e);
                    true
                } else {
                    false
                }
            }
            ID_CHAR_BOLD => {
                let target = !self.char_format_at(s).bold;
                self.apply_char_format(s, e, |cf| cf.bold = target);
                true
            }
            ID_CHAR_ITALIC => {
                let target = !self.char_format_at(s).italic;
                self.apply_char_format(s, e, |cf| cf.italic = target);
                true
            }
            ID_CHAR_UNDERLINE => {
                let target = !self.char_format_at(s).underline;
                self.apply_char_format(s, e, |cf| cf.underline = target);
                true
            }
            ID_COLOR0..=ID_COLOR15 => {
                let pal = WORDPAD_COLOR_PALETTE[(cmd_id - ID_COLOR0) as usize];
                let idx = self.ensure_color(RtfColor {
                    r: pal.0,
                    g: pal.1,
                    b: pal.2,
                });
                self.apply_char_format(s, e, |cf| cf.color_index = idx);
                true
            }
            ID_COLOR16 => {
                self.apply_char_format(s, e, |cf| cf.color_index = 0);
                true
            }
            ID_PARA_LEFT | ID_PARA_CENTER | ID_PARA_RIGHT => {
                let align = match cmd_id {
                    ID_PARA_CENTER => ParaAlignment::Center,
                    ID_PARA_RIGHT => ParaAlignment::Right,
                    _ => ParaAlignment::Left,
                };
                let (sp, _) = self.locate_char(s);
                let (ep, _) = self.locate_char(e);
                self.push_undo();
                for p in &mut self.paragraphs[sp..=ep] {
                    p.format.alignment = align;
                }
                true
            }
            ID_INSERT_BULLET => {
                let (sp, _) = self.locate_char(s);
                let (ep, _) = self.locate_char(e);
                let new_bullet = !self.paragraphs[sp].format.bullet;
                self.push_undo();
                for p in &mut self.paragraphs[sp..=ep] {
                    p.format.bullet = new_bullet;
                }
                true
            }
            _ => false,
        }
    }

    /// Serializes the document to RTF 1.5 (`{\rtf1\ansi\ansicpg1252\deff0 ...}`).
    pub fn to_rtf(&self) -> String {
        let mut out = String::from("{\\rtf1\\ansi\\ansicpg1252\\deff0");

        // Font table
        out.push_str("{\\fonttbl");
        for f in &self.font_table {
            out.push_str(&format!(
                "{{\\f{}{}\\fcharset{} {};}}",
                f.id,
                f.family.rtf_tag(),
                f.charset,
                f.name
            ));
        }
        out.push('}');

        // Color table
        if self.color_table.len() > 1 {
            out.push_str("{\\colortbl ");
            for entry in &self.color_table {
                if let Some(c) = entry {
                    out.push_str(&format!("\\red{}\\green{}\\blue{};", c.r, c.g, c.b));
                } else {
                    out.push(';');
                }
            }
            out.push('}');
        }

        // Body paragraphs
        for (p_idx, para) in self.paragraphs.iter().enumerate() {
            out.push_str("\\pard");
            if para.format.bullet {
                out.push_str("{\\*\\pn\\pnlvlblt\\pnindent0{\\pntxtb\\'b7}}");
            }
            match para.format.alignment {
                ParaAlignment::Left => out.push_str("\\ql"),
                ParaAlignment::Center => out.push_str("\\qc"),
                ParaAlignment::Right => out.push_str("\\qr"),
                ParaAlignment::Justify => out.push_str("\\qj"),
            }
            if para.format.left_indent_twips != 0 {
                out.push_str(&format!("\\li{}", para.format.left_indent_twips));
            }
            if para.format.right_indent_twips != 0 {
                out.push_str(&format!("\\ri{}", para.format.right_indent_twips));
            }
            if para.format.first_line_indent_twips != 0 {
                out.push_str(&format!("\\fi{}", para.format.first_line_indent_twips));
            }
            for &tx in &para.format.tab_stops_twips {
                out.push_str(&format!("\\tx{}", tx));
            }

            for run in &para.runs {
                out.push_str("\\plain");
                out.push_str(&format!(
                    "\\f{}\\fs{}",
                    run.format.font_index, run.format.font_size_half_pts
                ));
                if run.format.color_index != 0 {
                    out.push_str(&format!("\\cf{}", run.format.color_index));
                }
                if run.format.bold {
                    out.push_str("\\b");
                }
                if run.format.italic {
                    out.push_str("\\i");
                }
                if run.format.underline {
                    out.push_str("\\ul");
                }
                if run.format.strike {
                    out.push_str("\\strike");
                }
                out.push(' ');
                write_rtf_escaped(&run.text, &mut out);
            }

            if p_idx + 1 < self.paragraphs.len() {
                out.push_str("\\par\n");
            } else {
                out.push_str("\\par");
            }
        }
        out.push('}');
        out
    }

    /// Parses an RTF 1.5 document into `Nt51WordPadDoc`.
    pub fn from_rtf(rtf: &str) -> Result<Self, &'static str> {
        let bytes = rtf.as_bytes();
        let mut i = 0;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'{' {
            return Err("RTF document must begin with '{'");
        }

        let mut doc = Self::new();
        doc.font_table.clear();
        doc.color_table.clear();
        doc.paragraphs.clear();
        doc.paragraphs.push(Paragraph::default());

        #[derive(Clone)]
        struct RtfState {
            char_fmt: CharFormat,
            uc_skip: usize,
            dest: RtfDest,
        }

        #[derive(Clone, Copy, PartialEq, Eq)]
        enum RtfDest {
            Body,
            FontTbl,
            FontEntry,
            ColorTbl,
            Pn,
            Skip,
        }

        let mut stack: Vec<RtfState> = Vec::new();
        let mut state = RtfState {
            char_fmt: CharFormat::default(),
            uc_skip: 1,
            dest: RtfDest::Body,
        };

        // Font table entry accumulator
        let mut cur_font_id: u16 = 0;
        let mut cur_font_family = RtfFontFamily::Nil;
        let mut cur_font_charset: u8 = 0;
        let mut cur_font_name = String::new();

        // Color table accumulator
        let mut cur_r: Option<u8> = None;
        let mut cur_g: Option<u8> = None;
        let mut cur_b: Option<u8> = None;

        let mut seen_rtf = false;
        let mut pending_skip_chars = 0usize;

        while i < bytes.len() {
            let b = bytes[i];
            match b {
                b'{' => {
                    stack.push(state.clone());
                    if state.dest == RtfDest::FontTbl {
                        state.dest = RtfDest::FontEntry;
                        cur_font_id = 0;
                        cur_font_family = RtfFontFamily::Nil;
                        cur_font_charset = 0;
                        cur_font_name.clear();
                    }
                    i += 1;
                }
                b'}' => {
                    if state.dest == RtfDest::FontEntry {
                        let name = cur_font_name.trim().trim_end_matches(';').trim().to_string();
                        if !name.is_empty() {
                            doc.font_table.push(RtfFont {
                                id: cur_font_id,
                                family: cur_font_family,
                                charset: cur_font_charset,
                                name,
                            });
                        }
                        cur_font_name.clear();
                    }
                    if let Some(prev) = stack.pop() {
                        state = prev;
                    }
                    i += 1;
                }
                b'\r' | b'\n' => {
                    i += 1;
                }
                b'\\' => {
                    i += 1;
                    if i >= bytes.len() {
                        break;
                    }
                    let next = bytes[i];
                    // Control symbols
                    if !next.is_ascii_alphabetic() {
                        i += 1;
                        match next {
                            b'\\' | b'{' | b'}' => {
                                if state.dest == RtfDest::Body && pending_skip_chars == 0 {
                                    push_body_char(&mut doc, state.char_fmt, next as char);
                                } else if pending_skip_chars > 0 {
                                    pending_skip_chars -= 1;
                                }
                            }
                            b'~' => {
                                if state.dest == RtfDest::Body {
                                    push_body_char(&mut doc, state.char_fmt, '\u{00A0}');
                                }
                            }
                            b'*' => {
                                // Ignorable destination unless next control word is `\pn`
                                if !rtf[i..].starts_with("\\pn") {
                                    state.dest = RtfDest::Skip;
                                }
                            }
                            b'\'' => {
                                if i + 2 <= bytes.len() {
                                    let hex = &rtf[i..i + 2];
                                    i += 2;
                                    if pending_skip_chars > 0 {
                                        pending_skip_chars -= 1;
                                    } else if state.dest == RtfDest::Body {
                                        if let Ok(byte_val) = u8::from_str_radix(hex, 16) {
                                            push_body_char(
                                                &mut doc,
                                                state.char_fmt,
                                                decode_cp1252(byte_val),
                                            );
                                        }
                                    }
                                }
                            }
                            _ => {}
                        }
                        continue;
                    }

                    // Control word
                    let word_start = i;
                    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                        i += 1;
                    }
                    let word = &rtf[word_start..i];
                    let mut param: Option<i32> = None;
                    if i < bytes.len() && (bytes[i] == b'-' || bytes[i].is_ascii_digit()) {
                        let p_start = i;
                        if bytes[i] == b'-' {
                            i += 1;
                        }
                        while i < bytes.len() && bytes[i].is_ascii_digit() {
                            i += 1;
                        }
                        param = rtf[p_start..i].parse::<i32>().ok();
                    }
                    // Consume single optional space delimiter after control word
                    if i < bytes.len() && bytes[i] == b' ' {
                        i += 1;
                    }

                    if word == "rtf" {
                        seen_rtf = true;
                        continue;
                    }
                    if word == "fonttbl" {
                        state.dest = RtfDest::FontTbl;
                        continue;
                    }
                    if word == "colortbl" {
                        state.dest = RtfDest::ColorTbl;
                        cur_r = None;
                        cur_g = None;
                        cur_b = None;
                        continue;
                    }
                    if word == "pn" {
                        state.dest = RtfDest::Pn;
                        continue;
                    }
                    if matches!(
                        word,
                        "stylesheet" | "info" | "pict" | "object" | "header" | "footer" | "generator"
                    ) {
                        state.dest = RtfDest::Skip;
                        continue;
                    }

                    match state.dest {
                        RtfDest::Skip => {}
                        RtfDest::Pn => {
                            if word == "pnlvlblt" {
                                if let Some(p) = doc.paragraphs.last_mut() {
                                    p.format.bullet = true;
                                }
                            }
                        }
                        RtfDest::FontTbl | RtfDest::FontEntry => match word {
                            "f" => cur_font_id = param.unwrap_or(0) as u16,
                            "fnil" => cur_font_family = RtfFontFamily::Nil,
                            "froman" => cur_font_family = RtfFontFamily::Roman,
                            "fswiss" => cur_font_family = RtfFontFamily::Swiss,
                            "fmodern" => cur_font_family = RtfFontFamily::Modern,
                            "fscript" => cur_font_family = RtfFontFamily::Script,
                            "fdecor" => cur_font_family = RtfFontFamily::Decor,
                            "ftech" => cur_font_family = RtfFontFamily::Tech,
                            "fbidi" => cur_font_family = RtfFontFamily::Bidi,
                            "fcharset" => cur_font_charset = param.unwrap_or(0) as u8,
                            _ => {}
                        },
                        RtfDest::ColorTbl => match word {
                            "red" => cur_r = Some(param.unwrap_or(0).clamp(0, 255) as u8),
                            "green" => cur_g = Some(param.unwrap_or(0).clamp(0, 255) as u8),
                            "blue" => cur_b = Some(param.unwrap_or(0).clamp(0, 255) as u8),
                            _ => {}
                        },
                        RtfDest::Body => match word {
                            "plain" => state.char_fmt = CharFormat::default(),
                            "pard" => {
                                if let Some(p) = doc.paragraphs.last_mut() {
                                    p.format = ParaFormat::default();
                                }
                            }
                            "b" => state.char_fmt.bold = param.unwrap_or(1) != 0,
                            "i" => state.char_fmt.italic = param.unwrap_or(1) != 0,
                            "ul" => state.char_fmt.underline = param.unwrap_or(1) != 0,
                            "ulnone" => state.char_fmt.underline = false,
                            "strike" => state.char_fmt.strike = param.unwrap_or(1) != 0,
                            "fs" => state.char_fmt.font_size_half_pts = param.unwrap_or(20).max(2) as u16,
                            "f" => state.char_fmt.font_index = param.unwrap_or(0).max(0) as u16,
                            "cf" => state.char_fmt.color_index = param.unwrap_or(0).max(0) as u16,
                            "ql" => {
                                if let Some(p) = doc.paragraphs.last_mut() {
                                    p.format.alignment = ParaAlignment::Left;
                                }
                            }
                            "qc" => {
                                if let Some(p) = doc.paragraphs.last_mut() {
                                    p.format.alignment = ParaAlignment::Center;
                                }
                            }
                            "qr" => {
                                if let Some(p) = doc.paragraphs.last_mut() {
                                    p.format.alignment = ParaAlignment::Right;
                                }
                            }
                            "qj" => {
                                if let Some(p) = doc.paragraphs.last_mut() {
                                    p.format.alignment = ParaAlignment::Justify;
                                }
                            }
                            "li" => {
                                if let Some(p) = doc.paragraphs.last_mut() {
                                    p.format.left_indent_twips = param.unwrap_or(0);
                                }
                            }
                            "ri" => {
                                if let Some(p) = doc.paragraphs.last_mut() {
                                    p.format.right_indent_twips = param.unwrap_or(0);
                                }
                            }
                            "fi" => {
                                if let Some(p) = doc.paragraphs.last_mut() {
                                    p.format.first_line_indent_twips = param.unwrap_or(0);
                                }
                            }
                            "tx" => {
                                if let Some(p) = doc.paragraphs.last_mut() {
                                    let tx = param.unwrap_or(0);
                                    if p.format.tab_stops_twips.len() < wordpad_ids::MAX_TAB_STOPS
                                        && !p.format.tab_stops_twips.contains(&tx)
                                    {
                                        p.format.tab_stops_twips.push(tx);
                                        p.format.tab_stops_twips.sort_unstable();
                                    }
                                }
                            }
                            "par" | "line" => {
                                if let Some(p) = doc.paragraphs.last_mut() {
                                    p.normalize_runs();
                                }
                                let next_fmt = doc
                                    .paragraphs
                                    .last()
                                    .map(|p| p.format.clone())
                                    .unwrap_or_default();
                                doc.paragraphs.push(Paragraph {
                                    format: next_fmt,
                                    runs: Vec::new(),
                                });
                            }
                            "tab" => push_body_char(&mut doc, state.char_fmt, '\t'),
                            "uc" => state.uc_skip = param.unwrap_or(1).max(0) as usize,
                            "u" => {
                                let code = param.unwrap_or(0);
                                let u16_val = if code < 0 {
                                    (code + 65536) as u32
                                } else {
                                    code as u32
                                };
                                if let Some(ch) = char::from_u32(u16_val) {
                                    push_body_char(&mut doc, state.char_fmt, ch);
                                }
                                pending_skip_chars = state.uc_skip;
                            }
                            _ => {}
                        },
                    }
                }
                _ => {
                    let ch = rtf[i..].chars().next().unwrap();
                    i += ch.len_utf8();
                    match state.dest {
                        RtfDest::Body => {
                            if pending_skip_chars > 0 {
                                pending_skip_chars -= 1;
                            } else {
                                push_body_char(&mut doc, state.char_fmt, ch);
                            }
                        }
                        RtfDest::FontEntry => cur_font_name.push(ch),
                        RtfDest::FontTbl => {
                            if ch == ';' {
                                let name = cur_font_name.trim().to_string();
                                if !name.is_empty() {
                                    doc.font_table.push(RtfFont {
                                        id: cur_font_id,
                                        family: cur_font_family,
                                        charset: cur_font_charset,
                                        name,
                                    });
                                }
                                cur_font_name.clear();
                            } else {
                                cur_font_name.push(ch);
                            }
                        }
                        RtfDest::ColorTbl => {
                            if ch == ';' {
                                if let (Some(r), Some(g), Some(b)) = (cur_r, cur_g, cur_b) {
                                    doc.color_table.push(Some(RtfColor { r, g, b }));
                                } else {
                                    doc.color_table.push(None);
                                }
                                cur_r = None;
                                cur_g = None;
                                cur_b = None;
                            }
                        }
                        RtfDest::Pn | RtfDest::Skip => {}
                    }
                }
            }
        }

        if !seen_rtf {
            return Err("Missing \\rtf header");
        }
        if doc.font_table.is_empty() {
            doc.font_table.push(RtfFont {
                id: 0,
                family: RtfFontFamily::Swiss,
                charset: 0,
                name: String::from("Arial"),
            });
        }
        if doc.color_table.is_empty() {
            doc.color_table.push(None);
        }
        // Drop trailing empty paragraph created by a terminating `\par}`
        if doc.paragraphs.len() > 1 && doc.paragraphs.last().map(|p| p.runs.is_empty()).unwrap_or(false) {
            doc.paragraphs.pop();
        }
        for p in &mut doc.paragraphs {
            p.normalize_runs();
        }
        Ok(doc)
    }
}

fn push_body_char(doc: &mut Nt51WordPadDoc, fmt: CharFormat, ch: char) {
    if let Some(p) = doc.paragraphs.last_mut() {
        if let Some(last) = p.runs.last_mut() {
            if last.format == fmt {
                last.text.push(ch);
                return;
            }
        }
        let mut s = String::new();
        s.push(ch);
        p.runs.push(TextRun { text: s, format: fmt });
    }
}

fn write_rtf_escaped(text: &str, out: &mut String) {
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '\t' => out.push_str("\\tab "),
            '\u{00A0}' => out.push_str("\\~"),
            c if (c as u32) >= 0x20 && (c as u32) <= 0x7E => out.push(c),
            c if (c as u32) <= 0xFF => out.push_str(&format!("\\'{:02x}", c as u32)),
            c => {
                let code = c as u32;
                let signed = if code > 32767 {
                    (code as i32) - 65536
                } else {
                    code as i32
                };
                out.push_str(&format!("\\u{}?", signed));
            }
        }
    }
}

fn decode_cp1252(b: u8) -> char {
    match b {
        0x80 => '\u{20AC}',
        0x82 => '\u{201A}',
        0x83 => '\u{0192}',
        0x84 => '\u{201E}',
        0x85 => '\u{2026}',
        0x86 => '\u{2020}',
        0x87 => '\u{2021}',
        0x88 => '\u{02C6}',
        0x89 => '\u{2030}',
        0x8A => '\u{0160}',
        0x8B => '\u{2039}',
        0x8C => '\u{0152}',
        0x8E => '\u{017D}',
        0x91 => '\u{2018}',
        0x92 => '\u{2019}',
        0x93 => '\u{201C}',
        0x94 => '\u{201D}',
        0x95 => '\u{2022}',
        0x96 => '\u{2013}',
        0x97 => '\u{2014}',
        0x98 => '\u{02DC}',
        0x99 => '\u{2122}',
        0x9A => '\u{0161}',
        0x9B => '\u{203A}',
        0x9C => '\u{0153}',
        0x9E => '\u{017E}',
        0x9F => '\u{0178}',
        other => other as char,
    }
}

fn split_para_runs(runs: &[TextRun], char_offset: usize) -> (Vec<TextRun>, Vec<TextRun>) {
    let mut left = Vec::new();
    let mut right = Vec::new();
    let mut rem = char_offset;
    let mut split_done = false;

    for run in runs {
        if split_done {
            right.push(run.clone());
            continue;
        }
        let len = run.text.chars().count();
        if rem >= len {
            left.push(run.clone());
            rem -= len;
            if rem == 0 {
                split_done = true;
            }
        } else {
            let byte_idx = run
                .text
                .char_indices()
                .nth(rem)
                .map(|(i, _)| i)
                .unwrap_or(run.text.len());
            if byte_idx > 0 {
                left.push(TextRun {
                    text: String::from(&run.text[..byte_idx]),
                    format: run.format,
                });
            }
            if byte_idx < run.text.len() {
                right.push(TextRun {
                    text: String::from(&run.text[byte_idx..]),
                    format: run.format,
                });
            }
            split_done = true;
        }
    }
    (left, right)
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cmd_set_a_precedence_and_bases() {
        let mut cmd = Nt51CmdEngine::new();
        assert_eq!(cmd.eval_set_a("2 + 3 * 4"), Ok(14));
        assert_eq!(cmd.eval_set_a("(2 + 3) * 4"), Ok(20));
        assert_eq!(cmd.eval_set_a("0x10 + 020 + 10"), Ok(16 + 16 + 10));
        assert_eq!(cmd.eval_set_a("1 << 4"), Ok(16));
        assert_eq!(cmd.eval_set_a("32 >> 2"), Ok(8));
        assert_eq!(cmd.eval_set_a("1 << 32"), Ok(0));
        assert_eq!(cmd.eval_set_a("-1 >> 32"), Ok(-1));
        assert_eq!(cmd.eval_set_a("~0"), Ok(-1));
        assert_eq!(cmd.eval_set_a("!0"), Ok(1));
        assert_eq!(cmd.eval_set_a("!42"), Ok(0));
        assert_eq!(cmd.eval_set_a("a=5, b=a+3, b*=2"), Ok(16));
        assert_eq!(cmd.get_env_raw("a"), Some("5"));
        assert_eq!(cmd.get_env_raw("b"), Some("16"));
        // NT 5.1 octal error on 08
        assert_eq!(cmd.eval_set_a("08"), Err(SetArithError::InvalidNumber));
        assert_eq!(cmd.eval_set_a("10 / 0"), Err(SetArithError::DivideByZero));
    }

    #[test]
    fn test_cmd_var_expansion_slicing_replace_dynamic() {
        let mut cmd = Nt51CmdEngine::new();
        cmd.set_env("GREET", "Hello World");
        assert_eq!(cmd.expand_percent("%GREET:~0,5%"), "Hello");
        assert_eq!(cmd.expand_percent("%GREET:~-5%"), "World");
        assert_eq!(cmd.expand_percent("%GREET:~0,-6%"), "Hello");
        assert_eq!(cmd.expand_percent("%GREET:world=NT5.1%"), "Hello NT5.1");
        assert_eq!(cmd.expand_percent("%GREET:* =%"), "World");
        assert_eq!(cmd.expand_percent("%CD%"), "C:\\");
        assert_eq!(cmd.expand_percent("%CMDEXTVERSION%"), "2");
        assert_eq!(cmd.expand_percent("%ERRORLEVEL%"), "0");
        let r1 = cmd.expand_percent("%RANDOM%").parse::<u32>().unwrap();
        assert!(r1 <= 32767);
    }

    #[test]
    fn test_cmd_color_exact_nt51() {
        let mut cmd = Nt51CmdEngine::new();
        let res = cmd.exec_line("COLOR 1F");
        assert_eq!(res.errorlevel, 0);
        assert_eq!(cmd.color_attr, 0x1F);
        // Reject identical fg/bg nibbles (base/cmd/cother.c SetColor)
        let bad = cmd.exec_line("COLOR AA");
        assert_eq!(bad.errorlevel, 1);
        assert_eq!(cmd.color_attr, 0x1F);
        // Empty resets to default
        let rst = cmd.exec_line("COLOR");
        assert_eq!(rst.errorlevel, 0);
        assert_eq!(cmd.color_attr, DEFAULT_CONSOLE_ATTR);
    }

    #[test]
    fn test_cmd_chaining_piping_redirections() {
        let mut cmd = Nt51CmdEngine::new();
        let r = cmd.exec_line("ECHO alpha> C:\\a.txt && ECHO beta>> C:\\a.txt");
        assert_eq!(r.errorlevel, 0);
        let t = cmd.exec_line("TYPE C:\\a.txt | FIND /I \"BETA\"");
        assert_eq!(t.errorlevel, 0);
        assert_eq!(t.stdout, "beta\n");
        let err_merge = cmd.exec_line("TYPE C:\\missing.txt 2>&1");
        assert!(err_merge.stdout.contains("cannot find the file"));
        assert!(err_merge.stderr.is_empty());
        // || runs on failure
        let fallback = cmd.exec_line("CD C:\\NO_SUCH_DIR || ECHO recovered");
        assert_eq!(fallback.stdout, "recovered\n");
    }

    #[test]
    fn test_cmd_batch_delayed_expansion_for_if_call_shift() {
        let mut cmd = Nt51CmdEngine::new();
        let script = "\
@ECHO OFF
SETLOCAL ENABLEDELAYEDEXPANSION
SET SUM=0
FOR /L %%i IN (1,1,5) DO SET /A SUM+=%%i
ECHO SUM=!SUM!
IF !SUM! EQU 15 ECHO OK_EQ
CALL :SUB foo bar
GOTO :EOF
:SUB
ECHO ARG1=%1
SHIFT
ECHO SHIFTED1=%1
EXIT /B 0
";
        let res = cmd.run_batch(script, &["test.bat"]);
        assert_eq!(res.errorlevel, 0);
        assert_eq!(res.stdout, "SUM=15\nOK_EQ\nARG1=foo\nSHIFTED1=bar\n");
        // ENDLOCAL restored environment
        assert_eq!(cmd.get_env_raw("SUM"), None);
    }

    #[test]
    fn test_cmd_for_f_tokens_and_delims() {
        let mut cmd = Nt51CmdEngine::new();
        let res = cmd.run_batch(
            "@ECHO OFF\nFOR /F \"tokens=1,2* delims=,\" %%a IN (\"one,two,three,four\") DO ECHO %%a|%%b|%%c",
            &["t.bat"],
        );
        // `|` inside ECHO would pipe unless escaped; test with hyphen separator
        let _ = res;
        let res2 = cmd.run_batch(
            "@ECHO OFF\nFOR /F \"tokens=1,2* delims=,\" %%a IN (\"one,two,three,four\") DO ECHO %%a-%%b-%%c",
            &["t.bat"],
        );
        assert_eq!(res2.stdout, "one-two-three,four\n");
    }

    #[test]
    fn test_cmd_builtins_vfs_prompt_dir_tree_pushd() {
        let mut cmd = Nt51CmdEngine::new();
        cmd.exec_line("MD C:\\WORK\\SUB");
        cmd.exec_line("PUSHD C:\\WORK");
        assert_eq!(cmd.cwd, "C:\\WORK");
        assert_eq!(cmd.format_prompt(), "C:\\WORK>");
        cmd.exec_line("PROMPT $+[$P]$G");
        assert_eq!(cmd.format_prompt(), "+[C:\\WORK]>");
        cmd.exec_line("ECHO hi> note.txt");
        let d = cmd.exec_line("DIR /B /ON");
        assert_eq!(d.stdout, "note.txt\nSUB\n");
        let tr = cmd.exec_line("TREE /A /F");
        assert!(tr.stdout.contains("\\---SUB"));
        assert!(tr.stdout.contains("note.txt"));
        cmd.exec_line("POPD");
        assert_eq!(cmd.cwd, "C:\\");
        let v = cmd.exec_line("VER");
        assert!(v.stdout.contains("5.1.2600"));
        let vol = cmd.exec_line("VOL");
        assert!(vol.stdout.contains("LOCAL DISK"));
    }

    #[test]
    fn test_wordpad_rtf_roundtrip_and_formatting() {
        let rtf = "{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0\\fswiss Arial;}{\\f1\\froman Times New Roman;}}\
{\\colortbl ;\\red255\\green0\\blue0;\\red0\\green0\\blue255;}\
\\pard\\qc\\li720\\tx1440\\tx2880\\b\\fs28\\cf1 Hello\\b0  \\i\\ul\\f1\\cf2 World\\'21\\par\
\\pard{\\*\\pn\\pnlvlblt{\\pntxtb\\'b7}}\\ql Item\\tab One\\par}";

        let doc = Nt51WordPadDoc::from_rtf(rtf).expect("parse RTF");
        assert_eq!(doc.font_table.len(), 2);
        assert_eq!(doc.font_table[1].name, "Times New Roman");
        assert_eq!(doc.paragraphs.len(), 2);
        assert_eq!(doc.paragraphs[0].format.alignment, ParaAlignment::Center);
        assert_eq!(doc.paragraphs[0].format.left_indent_twips, 720);
        assert_eq!(doc.paragraphs[0].format.tab_stops_twips, vec![1440, 2880]);
        assert!(doc.paragraphs[1].format.bullet);
        assert_eq!(doc.plain_text(), "Hello World!\nItem\tOne");

        let serialized = doc.to_rtf();
        let reparsed = Nt51WordPadDoc::from_rtf(&serialized).expect("reparse RTF");
        assert_eq!(reparsed.plain_text(), doc.plain_text());
        assert_eq!(reparsed.paragraphs[0].format, doc.paragraphs[0].format);
        assert_eq!(reparsed.paragraphs[1].format.bullet, true);
    }

    #[test]
    fn test_wordpad_edit_find_replace_undo_redo_commands() {
        use wordpad_ids::*;
        let mut doc = Nt51WordPadDoc::new();
        doc.insert_text(0, "The quick brown fox jumps over the lazy fox.", CharFormat::default());
        assert_eq!(doc.find("fox", 0, true, true), Some((16, 19)));
        let count = doc.replace_all("fox", "cat", true, true);
        assert_eq!(count, 2);
        assert_eq!(doc.plain_text(), "The quick brown cat jumps over the lazy cat.");

        // Undo last replace
        assert!(doc.undo());
        assert!(doc.plain_text().contains("lazy fox."));
        // Redo restores it
        assert!(doc.redo());
        assert_eq!(doc.plain_text(), "The quick brown cat jumps over the lazy cat.");

        // Command dispatch: select all, bold, center, color red, bullet
        assert!(doc.dispatch_command(ID_EDIT_SELECT_ALL));
        assert!(doc.dispatch_command(ID_CHAR_BOLD));
        assert!(doc.dispatch_command(ID_PARA_CENTER));
        assert!(doc.dispatch_command(ID_COLOR9)); // Red
        assert!(doc.dispatch_command(ID_INSERT_BULLET));
        assert!(doc.char_format_at(0).bold);
        assert_eq!(doc.paragraphs[0].format.alignment, ParaAlignment::Center);
        assert!(doc.paragraphs[0].format.bullet);
        let color_idx = doc.char_format_at(0).color_index as usize;
        assert_eq!(
            doc.color_table[color_idx],
            Some(RtfColor { r: 255, g: 0, b: 0 })
        );
    }

    #[test]
    fn test_cmd_if_exist_defined_errorlevel_and_file_ops() {
        let mut cmd = Nt51CmdEngine::new();
        cmd.exec_line("ECHO payload> C:\\src.txt");
        cmd.exec_line("COPY C:\\src.txt C:\\dst.txt");
        cmd.exec_line("REN C:\\dst.txt renamed.txt");
        let r = cmd.exec_line("IF EXIST C:\\renamed.txt ECHO FOUND");
        assert_eq!(r.stdout, "FOUND\n");
        cmd.exec_line("DEL C:\\renamed.txt");
        let r2 = cmd.exec_line("IF NOT EXIST C:\\renamed.txt ECHO GONE");
        assert_eq!(r2.stdout, "GONE\n");
        cmd.exec_line("SET MYFLAG=1");
        let r3 = cmd.exec_line("IF DEFINED MYFLAG ECHO YES");
        assert_eq!(r3.stdout, "YES\n");
        cmd.exec_line("ASSOC .log=logfile");
        let a = cmd.exec_line("ASSOC .log");
        assert_eq!(a.stdout, ".log=logfile\n");
        cmd.exec_line("FTYPE logfile=notepad.exe %1");
        let ft = cmd.exec_line("FTYPE logfile");
        assert_eq!(ft.stdout, "logfile=notepad.exe %1\n");
        cmd.exec_line("TITLE NT5.1 Console");
        assert_eq!(cmd.title, "NT5.1 Console");
        cmd.exec_line("CLS");
        assert_eq!(cmd.screen_cleared_count, 1);
    }

    #[test]
    fn test_cmd_for_f_command_output() {
        let mut cmd = Nt51CmdEngine::new();
        let res = cmd.run_batch(
            "@ECHO OFF\nFOR /F \"tokens=1,2\" %%a IN ('ECHO hello world') DO ECHO %%b-%%a",
            &["cmd_for.bat"],
        );
        assert_eq!(res.stdout, "world-hello\n");
    }

    #[test]
    fn test_wordpad_tab_stops_and_cp1252_hex() {
        let mut doc = Nt51WordPadDoc::from_rtf("{\\rtf1\\ansi Price: \\'80100\\par}").unwrap();
        assert_eq!(doc.plain_text(), "Price: \u{20AC}100");
        assert!(doc.add_tab_stop(0, 1440));
        assert!(doc.add_tab_stop(0, 720));
        assert_eq!(doc.paragraphs[0].format.tab_stops_twips, vec![720, 1440]);
        assert!(doc.clear_tab_stop(0, 720));
        assert_eq!(doc.paragraphs[0].format.tab_stops_twips, vec![1440]);
        doc.clear_all_tab_stops(0);
        assert!(doc.paragraphs[0].format.tab_stops_twips.is_empty());
    }
}
