//! `CmdRuntime` executing Windows `cmd.exe` / `command.com` built-ins and system
//! utilities over an abstract in-memory virtual FS/Process/Env/Registry host,
//! plus `Rundll32Parser` and `MsiexecParser`.

use std::collections::BTreeMap;

use crate::multi_user::{MultiUserSessionManager, ProfileLayout};

use super::batch_parser::{
    ArithEnv, CommandNode, CompareOp, ExpansionContext, ForKind, IfCondition, PathMeta, RedirKind,
    RedirTarget, Redirection, SimpleCommand, eval_set_a, expand_delayed, expand_for_vars,
    expand_percent, normalize_windows_path, parse_command_line, resolve_full_windows_path,
    split_batch_statements, tokenize_args, unquote,
};

// ============================================================================
// Virtual Host: Filesystem, Environment, Registry, Processes, Services, Net
// ============================================================================

#[derive(Debug, Clone)]
pub struct VirtualFile {
    pub content: Vec<u8>,
    pub attributes: String,
    pub timestamp: String,
    pub display_name: String,
}

#[derive(Debug, Clone)]
pub struct VirtualDir {
    pub attributes: String,
    pub timestamp: String,
    pub display_name: String,
}

#[derive(Debug, Clone)]
pub enum FsEntry {
    File(VirtualFile),
    Dir(VirtualDir),
}

/// Case-insensitive Windows virtual filesystem preserving original casing.
#[derive(Debug, Clone)]
pub struct VirtualFs {
    entries: BTreeMap<String, FsEntry>,
}

impl Default for VirtualFs {
    fn default() -> Self {
        Self::new()
    }
}

impl VirtualFs {
    pub fn new() -> Self {
        let mut fs = Self {
            entries: BTreeMap::new(),
        };
        for dir in [
            "C:\\",
            "C:\\Windows",
            "C:\\Windows\\System32",
            "C:\\Users",
            "C:\\Users\\User",
            "C:\\Users\\User\\AppData",
            "C:\\Users\\User\\AppData\\Local",
            "C:\\Users\\User\\AppData\\Local\\Temp",
            "C:\\Program Files",
        ] {
            fs.mkdir_all(dir);
        }
        // Populate stub system binaries so `WHERE cmd` etc. resolve
        for exe in [
            "C:\\Windows\\System32\\cmd.exe",
            "C:\\Windows\\System32\\command.com",
            "C:\\Windows\\System32\\rundll32.exe",
            "C:\\Windows\\System32\\msiexec.exe",
            "C:\\Windows\\System32\\find.exe",
            "C:\\Windows\\System32\\findstr.exe",
            "C:\\Windows\\System32\\where.exe",
            "C:\\Windows\\System32\\reg.exe",
            "C:\\Windows\\System32\\sc.exe",
            "C:\\Windows\\System32\\tasklist.exe",
            "C:\\Windows\\System32\\taskkill.exe",
            "C:\\Windows\\System32\\ipconfig.exe",
            "C:\\Windows\\System32\\netstat.exe",
            "C:\\Windows\\System32\\whoami.exe",
            "C:\\Windows\\System32\\net.exe",
            "C:\\Windows\\System32\\quser.exe",
            "C:\\Windows\\System32\\query.exe",
            "C:\\Windows\\System32\\qwinsta.exe",
            "C:\\Windows\\System32\\hostname.exe",
            "C:\\Windows\\System32\\systeminfo.exe",
            "C:\\Windows\\System32\\xcopy.exe",
        ] {
            let _ = fs.write_file(exe, b"MZ");
        }
        fs
    }

    fn key(path: &str) -> String {
        normalize_windows_path(path).to_ascii_lowercase()
    }

    pub fn is_nul_device(path: &str) -> bool {
        let trimmed = path.trim().trim_end_matches(':');
        let last = trimmed.rsplit('\\').next().unwrap_or(trimmed);
        last.eq_ignore_ascii_case("nul")
    }

    pub fn exists(&self, path: &str) -> bool {
        if Self::is_nul_device(path) {
            return true;
        }
        self.entries.contains_key(&Self::key(path))
    }

    pub fn is_dir(&self, path: &str) -> bool {
        matches!(self.entries.get(&Self::key(path)), Some(FsEntry::Dir(_)))
    }

    pub fn is_file(&self, path: &str) -> bool {
        matches!(self.entries.get(&Self::key(path)), Some(FsEntry::File(_)))
    }

    pub fn display_path(&self, path: &str) -> Option<String> {
        match self.entries.get(&Self::key(path))? {
            FsEntry::File(f) => Some(f.display_name.clone()),
            FsEntry::Dir(d) => Some(d.display_name.clone()),
        }
    }

    pub fn get_meta(&self, path: &str) -> Option<PathMeta> {
        match self.entries.get(&Self::key(path))? {
            FsEntry::File(f) => Some(PathMeta {
                attributes: f.attributes.clone(),
                timestamp: f.timestamp.clone(),
                size: f.content.len() as u64,
            }),
            FsEntry::Dir(d) => Some(PathMeta {
                attributes: d.attributes.clone(),
                timestamp: d.timestamp.clone(),
                size: 0,
            }),
        }
    }

    pub fn mkdir_all(&mut self, path: &str) {
        let norm = normalize_windows_path(path);
        let parts: Vec<&str> = norm.split('\\').collect();
        if parts.is_empty() {
            return;
        }
        let drive = parts[0];
        let root = format!("{}\\", drive);
        self.entries.entry(root.to_ascii_lowercase()).or_insert_with(|| {
            FsEntry::Dir(VirtualDir {
                attributes: "d--------".to_string(),
                timestamp: "12/12/2026  12:00 PM".to_string(),
                display_name: root.clone(),
            })
        });

        let mut acc = drive.to_string();
        for part in parts.iter().skip(1) {
            if part.is_empty() {
                continue;
            }
            acc.push('\\');
            acc.push_str(part);
            let k = acc.to_ascii_lowercase();
            self.entries.entry(k).or_insert_with(|| {
                FsEntry::Dir(VirtualDir {
                    attributes: "d--------".to_string(),
                    timestamp: "12/12/2026  12:00 PM".to_string(),
                    display_name: acc.clone(),
                })
            });
        }
    }

    pub fn write_file(&mut self, path: &str, data: &[u8]) -> Result<(), String> {
        if Self::is_nul_device(path) {
            return Ok(());
        }
        let norm = normalize_windows_path(path);
        if let Some(pos) = norm.rfind('\\') {
            let parent = if pos <= 2 {
                format!("{}\\", &norm[..2])
            } else {
                norm[..pos].to_string()
            };
            if !self.is_dir(&parent) {
                self.mkdir_all(&parent);
            }
        }
        let k = norm.to_ascii_lowercase();
        self.entries.insert(
            k,
            FsEntry::File(VirtualFile {
                content: data.to_vec(),
                attributes: "--a------".to_string(),
                timestamp: "12/12/2026  12:00 PM".to_string(),
                display_name: norm,
            }),
        );
        Ok(())
    }

    pub fn append_file(&mut self, path: &str, data: &[u8]) -> Result<(), String> {
        if Self::is_nul_device(path) {
            return Ok(());
        }
        let k = Self::key(path);
        if let Some(FsEntry::File(f)) = self.entries.get_mut(&k) {
            f.content.extend_from_slice(data);
            return Ok(());
        }
        self.write_file(path, data)
    }

    pub fn read_file(&self, path: &str) -> Result<Vec<u8>, String> {
        if Self::is_nul_device(path) {
            return Ok(Vec::new());
        }
        match self.entries.get(&Self::key(path)) {
            Some(FsEntry::File(f)) => Ok(f.content.clone()),
            Some(FsEntry::Dir(_)) => Err("Access is denied.".to_string()),
            None => Err("The system cannot find the file specified.".to_string()),
        }
    }

    pub fn read_file_string(&self, path: &str) -> Result<String, String> {
        let bytes = self.read_file(path)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    pub fn remove_file(&mut self, path: &str) -> Result<(), String> {
        let k = Self::key(path);
        match self.entries.get(&k) {
            Some(FsEntry::File(_)) => {
                self.entries.remove(&k);
                Ok(())
            }
            Some(FsEntry::Dir(_)) => Err("Access is denied.".to_string()),
            None => Err("Could Not Find File".to_string()),
        }
    }

    pub fn remove_dir(&mut self, path: &str, recursive: bool) -> Result<(), String> {
        let norm = normalize_windows_path(path);
        let k = norm.to_ascii_lowercase();
        if !matches!(self.entries.get(&k), Some(FsEntry::Dir(_))) {
            return Err("The system cannot find the file specified.".to_string());
        }
        let prefix = if k.ends_with('\\') {
            k.clone()
        } else {
            format!("{}\\", k)
        };
        let children: Vec<String> = self
            .entries
            .keys()
            .filter(|ck| ck.starts_with(&prefix) && *ck != &k)
            .cloned()
            .collect();

        if !children.is_empty() && !recursive {
            return Err("The directory is not empty.".to_string());
        }
        for c in children {
            self.entries.remove(&c);
        }
        self.entries.remove(&k);
        Ok(())
    }

    pub fn copy_file(&mut self, src: &str, dst: &str) -> Result<(), String> {
        let data = self.read_file(src)?;
        let actual_dst = if self.is_dir(dst) {
            let norm_src = normalize_windows_path(src);
            let name = norm_src.rsplit('\\').next().unwrap_or("");
            let norm_dst = normalize_windows_path(dst);
            if norm_dst.ends_with('\\') {
                format!("{}{}", norm_dst, name)
            } else {
                format!("{}\\{}", norm_dst, name)
            }
        } else {
            normalize_windows_path(dst)
        };
        self.write_file(&actual_dst, &data)
    }

    pub fn rename(&mut self, src: &str, dst: &str) -> Result<(), String> {
        let src_norm = normalize_windows_path(src);
        let dst_norm = normalize_windows_path(dst);
        let src_key = src_norm.to_ascii_lowercase();
        let dst_key = dst_norm.to_ascii_lowercase();

        let entry = self
            .entries
            .remove(&src_key)
            .ok_or_else(|| "The system cannot find the file specified.".to_string())?;

        match entry {
            FsEntry::File(mut f) => {
                f.display_name = dst_norm;
                self.entries.insert(dst_key, FsEntry::File(f));
            }
            FsEntry::Dir(mut d) => {
                d.display_name = dst_norm.clone();
                self.entries.insert(dst_key.clone(), FsEntry::Dir(d));
                let old_prefix = format!("{}\\", src_key.trim_end_matches('\\'));
                let moved: Vec<(String, FsEntry)> = self
                    .entries
                    .keys()
                    .filter(|k| k.starts_with(&old_prefix))
                    .cloned()
                    .collect::<Vec<_>>()
                    .into_iter()
                    .filter_map(|k| self.entries.remove(&k).map(|v| (k, v)))
                    .collect();
                for (old_k, mut val) in moved {
                    let suffix = &old_k[old_prefix.len()..];
                    let new_path = format!("{}\\{}", dst_norm.trim_end_matches('\\'), suffix);
                    let new_k = new_path.to_ascii_lowercase();
                    match &mut val {
                        FsEntry::File(f) => f.display_name = new_path,
                        FsEntry::Dir(dd) => dd.display_name = new_path,
                    }
                    self.entries.insert(new_k, val);
                }
            }
        }
        Ok(())
    }

    /// List direct children of `dir` (non-recursive).
    pub fn list_dir(&self, dir: &str) -> Vec<(String, &FsEntry)> {
        let norm = normalize_windows_path(dir);
        let prefix = if norm.ends_with('\\') {
            norm.to_ascii_lowercase()
        } else {
            format!("{}\\", norm.to_ascii_lowercase())
        };
        let mut out = Vec::new();
        for (k, entry) in &self.entries {
            if let Some(rest) = k.strip_prefix(&prefix) {
                if !rest.is_empty() && !rest.contains('\\') {
                    let display = match entry {
                        FsEntry::File(f) => f.display_name.clone(),
                        FsEntry::Dir(d) => d.display_name.clone(),
                    };
                    out.push((display, entry));
                }
            }
        }
        out
    }

    /// List all descendants recursively under `dir`.
    pub fn list_dir_recursive(&self, dir: &str) -> Vec<(String, &FsEntry)> {
        let norm = normalize_windows_path(dir);
        let prefix = if norm.ends_with('\\') {
            norm.to_ascii_lowercase()
        } else {
            format!("{}\\", norm.to_ascii_lowercase())
        };
        let mut out = Vec::new();
        for (k, entry) in &self.entries {
            if let Some(rest) = k.strip_prefix(&prefix) {
                if !rest.is_empty() {
                    let display = match entry {
                        FsEntry::File(f) => f.display_name.clone(),
                        FsEntry::Dir(d) => d.display_name.clone(),
                    };
                    out.push((display, entry));
                }
            }
        }
        out
    }

    /// Resolve a wildcard pattern (e.g., `C:\dir\*.txt`) to matching full paths.
    pub fn glob(&self, pattern: &str, cwd: &str, dirs_only: bool) -> Vec<String> {
        let full = resolve_full_windows_path(pattern, cwd);
        let (dir, pat) = match full.rfind('\\') {
            Some(pos) => {
                let d = if pos <= 2 {
                    format!("{}\\", &full[..2])
                } else {
                    full[..pos].to_string()
                };
                (d, &full[pos + 1..])
            }
            None => (cwd.to_string(), full.as_str()),
        };

        let mut results = Vec::new();
        for (path, entry) in self.list_dir(&dir) {
            if dirs_only && !matches!(entry, FsEntry::Dir(_)) {
                continue;
            }
            let name = path.rsplit('\\').next().unwrap_or(&path);
            if wildcard_match(pat, name) {
                results.push(path);
            }
        }
        results
    }
}

/// Case-insensitive Windows `*` and `?` wildcard matcher.
pub fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let t: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let (mut pi, mut ti) = (0, 0);
    let (mut star_idx, mut match_idx) = (None, 0);

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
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
// Environment Store
// ============================================================================

#[derive(Debug, Clone)]
pub struct EnvStore {
    // lowercase key -> (original_case_key, value)
    vars: BTreeMap<String, (String, String)>,
}

impl Default for EnvStore {
    fn default() -> Self {
        Self::new()
    }
}

impl EnvStore {
    pub fn new() -> Self {
        let mut e = Self {
            vars: BTreeMap::new(),
        };
        for (k, v) in [
            ("COMSPEC", "C:\\Windows\\System32\\cmd.exe"),
            ("OS", "Windows_NT"),
            ("USERNAME", "User"),
            ("USERDOMAIN", "VIBEOS"),
            ("COMPUTERNAME", "VIBEOS"),
            ("USERPROFILE", "C:\\Users\\User"),
            ("HOMEDRIVE", "C:"),
            ("HOMEPATH", "\\Users\\User"),
            ("SYSTEMDRIVE", "C:"),
            ("SYSTEMROOT", "C:\\Windows"),
            ("WINDIR", "C:\\Windows"),
            ("TEMP", "C:\\Users\\User\\AppData\\Local\\Temp"),
            ("TMP", "C:\\Users\\User\\AppData\\Local\\Temp"),
            ("PATH", "C:\\Windows\\System32;C:\\Windows"),
            ("PATHEXT", ".COM;.EXE;.BAT;.CMD"),
            ("PROMPT", "$P$G"),
            ("PROCESSOR_ARCHITECTURE", "AMD64"),
            ("NUMBER_OF_PROCESSORS", "8"),
        ] {
            e.set(k, v);
        }
        e
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.vars
            .get(&name.to_ascii_lowercase())
            .map(|(_, v)| v.as_str())
    }

    pub fn set(&mut self, name: &str, value: &str) {
        let k = name.to_ascii_lowercase();
        if value.is_empty() {
            self.vars.remove(&k);
        } else {
            self.vars
                .insert(k, (name.to_string(), value.to_string()));
        }
    }

    pub fn remove(&mut self, name: &str) {
        self.vars.remove(&name.to_ascii_lowercase());
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.vars.values().map(|(k, v)| (k.as_str(), v.as_str()))
    }
}

impl ArithEnv for EnvStore {
    fn get_var(&self, name: &str) -> Option<String> {
        self.get(name).map(|s| s.to_string())
    }

    fn set_var(&mut self, name: &str, value: String) {
        self.set(name, &value);
    }
}

// ============================================================================
// Virtual Registry
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegValue {
    pub name: String,
    pub value_type: String,
    pub data: String,
}

#[derive(Debug, Clone)]
pub struct VirtualRegistry {
    // normalized uppercase key path -> map of lowercase value name -> RegValue
    keys: BTreeMap<String, BTreeMap<String, RegValue>>,
}

impl Default for VirtualRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl VirtualRegistry {
    pub fn new() -> Self {
        let mut reg = Self {
            keys: BTreeMap::new(),
        };
        let cv = "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
        reg.add_value(cv, "ProductName", "REG_SZ", "Windows 10 Pro");
        reg.add_value(cv, "CurrentBuild", "REG_SZ", "19045");
        reg.add_value(cv, "CurrentVersion", "REG_SZ", "6.3");
        reg.add_value(cv, "SystemRoot", "REG_SZ", "C:\\Windows");
        reg
    }

    pub fn normalize_key(key: &str) -> String {
        let trimmed = key.trim().trim_end_matches('\\').replace('/', "\\");
        let (hive, rest) = match trimmed.find('\\') {
            Some(pos) => (&trimmed[..pos], &trimmed[pos..]),
            None => (trimmed.as_str(), ""),
        };
        let full_hive = match hive.to_ascii_uppercase().as_str() {
            "HKLM" | "HKEY_LOCAL_MACHINE" => "HKEY_LOCAL_MACHINE",
            "HKCU" | "HKEY_CURRENT_USER" => "HKEY_CURRENT_USER",
            "HKCR" | "HKEY_CLASSES_ROOT" => "HKEY_CLASSES_ROOT",
            "HKU" | "HKEY_USERS" => "HKEY_USERS",
            "HKCC" | "HKEY_CURRENT_CONFIG" => "HKEY_CURRENT_CONFIG",
            other => return format!("{}{}", other.to_ascii_uppercase(), rest),
        };
        format!("{}{}", full_hive, rest)
    }

    fn key_lookup(key: &str) -> String {
        Self::normalize_key(key).to_ascii_uppercase()
    }

    pub fn add_key(&mut self, key: &str) {
        self.keys.entry(Self::key_lookup(key)).or_default();
    }

    pub fn add_value(&mut self, key: &str, name: &str, value_type: &str, data: &str) {
        let k = Self::key_lookup(key);
        let values = self.keys.entry(k).or_default();
        values.insert(
            name.to_ascii_lowercase(),
            RegValue {
                name: name.to_string(),
                value_type: value_type.to_ascii_uppercase(),
                data: data.to_string(),
            },
        );
    }

    pub fn query_value(&self, key: &str, name: &str) -> Option<&RegValue> {
        self.keys
            .get(&Self::key_lookup(key))
            .and_then(|vals| vals.get(&name.to_ascii_lowercase()))
    }

    pub fn query_key(&self, key: &str) -> Option<&BTreeMap<String, RegValue>> {
        self.keys.get(&Self::key_lookup(key))
    }

    pub fn delete_value(&mut self, key: &str, name: &str) -> bool {
        if let Some(vals) = self.keys.get_mut(&Self::key_lookup(key)) {
            vals.remove(&name.to_ascii_lowercase()).is_some()
        } else {
            false
        }
    }

    pub fn delete_key(&mut self, key: &str) -> bool {
        let k = Self::key_lookup(key);
        let prefix = format!("{}\\", k);
        let to_remove: Vec<String> = self
            .keys
            .keys()
            .filter(|ek| *ek == &k || ek.starts_with(&prefix))
            .cloned()
            .collect();
        if to_remove.is_empty() {
            return false;
        }
        for rk in to_remove {
            self.keys.remove(&rk);
        }
        true
    }

    pub fn subkeys(&self, key: &str) -> Vec<String> {
        let k = Self::key_lookup(key);
        let prefix = format!("{}\\", k);
        let mut out = Vec::new();
        for ek in self.keys.keys() {
            if let Some(rest) = ek.strip_prefix(&prefix) {
                if !rest.contains('\\') {
                    out.push(ek.clone());
                }
            }
        }
        out
    }
}

// ============================================================================
// Processes, Services, Network, Host State
// ============================================================================

#[derive(Debug, Clone)]
pub struct VirtualProcess {
    pub pid: u32,
    pub image_name: String,
    pub session_name: String,
    pub session_num: u32,
    pub mem_kb: u64,
    pub command_line: String,
}

#[derive(Debug, Clone)]
pub struct VirtualService {
    pub name: String,
    pub display_name: String,
    pub running: bool,
    pub start_type: String,
}

#[derive(Debug, Clone)]
pub struct VirtualSocket {
    pub proto: String,
    pub local_addr: String,
    pub foreign_addr: String,
    pub state: String,
    pub pid: u32,
}

#[derive(Debug, Clone)]
pub struct VirtualHost {
    pub fs: VirtualFs,
    pub env: EnvStore,
    pub registry: VirtualRegistry,
    pub processes: Vec<VirtualProcess>,
    pub next_pid: u32,
    pub services: BTreeMap<String, VirtualService>,
    pub sockets: Vec<VirtualSocket>,
    pub assocs: BTreeMap<String, String>,
    pub ftypes: BTreeMap<String, String>,
    pub rundll32_calls: Vec<Rundll32Invocation>,
    pub msiexec_calls: Vec<MsiexecInvocation>,
    pub started_commands: Vec<(String, String)>,
    pub date_str: String,
    pub time_str: String,
    pub random_seed: u32,
    pub volume_label: String,
    pub volume_serial: String,
    pub multi_user: MultiUserSessionManager,
}

impl Default for VirtualHost {
    fn default() -> Self {
        Self::new()
    }
}

impl VirtualHost {
    pub fn new() -> Self {
        let processes = vec![
            VirtualProcess {
                pid: 4,
                image_name: "System".to_string(),
                session_name: "Services".to_string(),
                session_num: 0,
                mem_kb: 168,
                command_line: String::new(),
            },
            VirtualProcess {
                pid: 412,
                image_name: "smss.exe".to_string(),
                session_name: "Services".to_string(),
                session_num: 0,
                mem_kb: 1024,
                command_line: "smss.exe".to_string(),
            },
            VirtualProcess {
                pid: 620,
                image_name: "services.exe".to_string(),
                session_name: "Services".to_string(),
                session_num: 0,
                mem_kb: 8420,
                command_line: "C:\\Windows\\System32\\services.exe".to_string(),
            },
            VirtualProcess {
                pid: 1240,
                image_name: "explorer.exe".to_string(),
                session_name: "Console".to_string(),
                session_num: 1,
                mem_kb: 48200,
                command_line: "C:\\Windows\\explorer.exe".to_string(),
            },
            VirtualProcess {
                pid: 2048,
                image_name: "cmd.exe".to_string(),
                session_name: "Console".to_string(),
                session_num: 1,
                mem_kb: 4120,
                command_line: "C:\\Windows\\System32\\cmd.exe".to_string(),
            },
        ];

        let mut services = BTreeMap::new();
        for svc in [
            VirtualService {
                name: "Spooler".to_string(),
                display_name: "Print Spooler".to_string(),
                running: true,
                start_type: "AUTO_START".to_string(),
            },
            VirtualService {
                name: "wuauserv".to_string(),
                display_name: "Windows Update".to_string(),
                running: false,
                start_type: "DEMAND_START".to_string(),
            },
            VirtualService {
                name: "EventLog".to_string(),
                display_name: "Windows Event Log".to_string(),
                running: true,
                start_type: "AUTO_START".to_string(),
            },
        ] {
            services.insert(svc.name.to_ascii_lowercase(), svc);
        }

        let sockets = vec![
            VirtualSocket {
                proto: "TCP".to_string(),
                local_addr: "0.0.0.0:135".to_string(),
                foreign_addr: "0.0.0.0:0".to_string(),
                state: "LISTENING".to_string(),
                pid: 620,
            },
            VirtualSocket {
                proto: "TCP".to_string(),
                local_addr: "127.0.0.1:445".to_string(),
                foreign_addr: "0.0.0.0:0".to_string(),
                state: "LISTENING".to_string(),
                pid: 4,
            },
            VirtualSocket {
                proto: "UDP".to_string(),
                local_addr: "0.0.0.0:5353".to_string(),
                foreign_addr: "*:*".to_string(),
                state: String::new(),
                pid: 620,
            },
        ];

        let mut assocs = BTreeMap::new();
        assocs.insert(".txt".to_string(), "txtfile".to_string());
        assocs.insert(".bat".to_string(), "batfile".to_string());
        assocs.insert(".cmd".to_string(), "cmdfile".to_string());
        assocs.insert(".exe".to_string(), "exefile".to_string());

        let mut ftypes = BTreeMap::new();
        ftypes.insert(
            "txtfile".to_string(),
            "%SystemRoot%\\system32\\NOTEPAD.EXE %1".to_string(),
        );
        ftypes.insert("batfile".to_string(), "\"%1\" %*".to_string());
        ftypes.insert("cmdfile".to_string(), "\"%1\" %*".to_string());

        let mut multi_user = MultiUserSessionManager::new(ProfileLayout::Users);
        let _ = multi_user.logon_user_w("User", "VIBEOS", "");

        Self {
            fs: VirtualFs::new(),
            env: EnvStore::new(),
            registry: VirtualRegistry::new(),
            processes,
            next_pid: 3000,
            services,
            sockets,
            assocs,
            ftypes,
            rundll32_calls: Vec::new(),
            msiexec_calls: Vec::new(),
            started_commands: Vec::new(),
            date_str: "Sat 12/12/2026".to_string(),
            time_str: "12:00:00.00".to_string(),
            random_seed: 1337,
            volume_label: "VIBEOS".to_string(),
            volume_serial: "A1B2-C3D4".to_string(),
            multi_user,
        }
    }

    pub fn next_random(&mut self) -> u16 {
        // LCG matching MSVC rand() range 0..32767
        self.random_seed = self
            .random_seed
            .wrapping_mul(214013)
            .wrapping_add(2531011);
        ((self.random_seed >> 16) & 0x7fff) as u16
    }

    pub fn spawn_process(&mut self, image_name: &str, command_line: &str) -> u32 {
        let pid = self.next_pid;
        self.next_pid += 4;
        self.processes.push(VirtualProcess {
            pid,
            image_name: image_name.to_string(),
            session_name: "Console".to_string(),
            session_num: 1,
            mem_kb: 2048,
            command_line: command_line.to_string(),
        });
        pid
    }
}

// ============================================================================
// Rundll32Parser & MsiexecParser
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rundll32Invocation {
    pub dll_path: String,
    pub entry_point: String,
    pub ordinal: Option<u16>,
    pub arguments: String,
    pub args_list: Vec<String>,
}

/// Parser for `rundll32.exe <dll>,<EntryPoint> [args...]` and space-separated variants.
pub struct Rundll32Parser;

impl Rundll32Parser {
    pub fn parse(command_line: &str) -> Result<Rundll32Invocation, String> {
        let mut s = command_line.trim();
        // Strip optional leading rundll32 / rundll32.exe token
        if let Some((first, rest)) = split_first_token_preserve_rest(s) {
            let base = first
                .trim_matches('"')
                .rsplit(['\\', '/'])
                .next()
                .unwrap_or(&first);
            if base.eq_ignore_ascii_case("rundll32") || base.eq_ignore_ascii_case("rundll32.exe") {
                s = rest.trim_start();
            }
        }
        if s.is_empty() {
            return Err("Missing DLL and entry point for rundll32.".to_string());
        }

        // Parse DLL path (either quoted `"path with spaces.dll"` or up to comma/whitespace)
        let (dll_path, after_dll) = if let Some(after_q) = s.strip_prefix('"') {
            if let Some(end_q) = after_q.find('"') {
                (after_q[..end_q].to_string(), &after_q[end_q + 1..])
            } else {
                return Err("Unterminated quote in rundll32 DLL path.".to_string());
            }
        } else {
            let end = s
                .find(|c: char| c == ',' || c.is_whitespace())
                .unwrap_or(s.len());
            (s[..end].to_string(), &s[end..])
        };

        let after_sep = after_dll.trim_start();
        let after_sep = after_sep.strip_prefix(',').unwrap_or(after_sep).trim_start();
        if after_sep.is_empty() {
            return Err("Missing entry point in rundll32 command.".to_string());
        }

        let (entry_raw, args_raw) = split_first_token_preserve_rest(after_sep)
            .ok_or_else(|| "Missing entry point in rundll32 command.".to_string())?;
        let entry_clean = entry_raw.trim_matches('"').to_string();
        let ordinal = entry_clean
            .strip_prefix('#')
            .and_then(|n| n.parse::<u16>().ok());
        let arguments = args_raw.trim().to_string();
        let args_list = tokenize_args(&arguments);

        Ok(Rundll32Invocation {
            dll_path,
            entry_point: entry_clean,
            ordinal,
            arguments,
            args_list,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MsiAction {
    Install,        // /i
    Uninstall,      // /x
    AdminInstall,   // /a
    Advertise,      // /j
    Repair,         // /f
    Patch,          // /p
    Help,           // /? or /h
    Unspecified,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MsiUiLevel {
    Full,    // /qf (default)
    Reduced, // /qr
    Basic,   // /qb or /passive
    None,    // /q or /qn or /quiet
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsiexecInvocation {
    pub action: MsiAction,
    pub target: String,
    pub ui_level: MsiUiLevel,
    pub log_flags: Option<String>,
    pub log_path: Option<String>,
    pub norestart: bool,
    pub forcerestart: bool,
    pub properties: BTreeMap<String, String>,
}

/// Parser for `msiexec.exe` command lines (`/i`, `/x`, `/q`, `/qn`, `/l*v`, `PROPERTY=VALUE`).
pub struct MsiexecParser;

impl MsiexecParser {
    pub fn parse(command_line: &str) -> Result<MsiexecInvocation, String> {
        let mut tokens = tokenize_args(command_line);
        if let Some(first) = tokens.first() {
            let base = first.rsplit(['\\', '/']).next().unwrap_or(first);
            if base.eq_ignore_ascii_case("msiexec") || base.eq_ignore_ascii_case("msiexec.exe") {
                tokens.remove(0);
            }
        }

        let mut inv = MsiexecInvocation {
            action: MsiAction::Unspecified,
            target: String::new(),
            ui_level: MsiUiLevel::Full,
            log_flags: None,
            log_path: None,
            norestart: false,
            forcerestart: false,
            properties: BTreeMap::new(),
        };

        let mut i = 0;
        while i < tokens.len() {
            let tok = &tokens[i];
            if tok.starts_with('/') || tok.starts_with('-') {
                let flag = &tok[1..];
                let lower = flag.to_ascii_lowercase();
                match lower.as_str() {
                    "i" | "package" => {
                        inv.action = MsiAction::Install;
                        if i + 1 < tokens.len() {
                            i += 1;
                            inv.target = tokens[i].clone();
                        }
                    }
                    "x" | "uninstall" => {
                        inv.action = MsiAction::Uninstall;
                        if i + 1 < tokens.len() {
                            i += 1;
                            inv.target = tokens[i].clone();
                        }
                    }
                    "a" => {
                        inv.action = MsiAction::AdminInstall;
                        if i + 1 < tokens.len() {
                            i += 1;
                            inv.target = tokens[i].clone();
                        }
                    }
                    "j" | "jm" | "ju" => {
                        inv.action = MsiAction::Advertise;
                        if i + 1 < tokens.len() {
                            i += 1;
                            inv.target = tokens[i].clone();
                        }
                    }
                    "p" | "update" => {
                        inv.action = MsiAction::Patch;
                        if i + 1 < tokens.len() {
                            i += 1;
                            inv.target = tokens[i].clone();
                        }
                    }
                    "?" | "h" | "help" => {
                        inv.action = MsiAction::Help;
                    }
                    "q" | "qn" | "quiet" => {
                        inv.ui_level = MsiUiLevel::None;
                    }
                    "qb" | "qb!" | "qb-" | "passive" => {
                        inv.ui_level = MsiUiLevel::Basic;
                    }
                    "qr" => {
                        inv.ui_level = MsiUiLevel::Reduced;
                    }
                    "qf" => {
                        inv.ui_level = MsiUiLevel::Full;
                    }
                    "norestart" => {
                        inv.norestart = true;
                    }
                    "forcerestart" => {
                        inv.forcerestart = true;
                    }
                    _ if lower.starts_with('f') => {
                        inv.action = MsiAction::Repair;
                        if i + 1 < tokens.len() && !tokens[i + 1].starts_with('/') {
                            i += 1;
                            inv.target = tokens[i].clone();
                        }
                    }
                    _ if lower.starts_with('l') => {
                        let lflags = if flag.len() > 1 {
                            flag[1..].to_string()
                        } else {
                            "iwearmo".to_string()
                        };
                        inv.log_flags = Some(lflags);
                        if i + 1 < tokens.len() {
                            i += 1;
                            inv.log_path = Some(tokens[i].clone());
                        }
                    }
                    _ => {}
                }
            } else if let Some(eq) = tok.find('=') {
                let k = tok[..eq].trim().to_string();
                let v = tok[eq + 1..].trim().to_string();
                if !k.is_empty() {
                    inv.properties.insert(k, v);
                }
            } else if inv.target.is_empty() {
                inv.target = tok.clone();
            }
            i += 1;
        }

        Ok(inv)
    }
}

// ============================================================================
// CmdRuntime
// ============================================================================

#[derive(Debug, Clone)]
pub struct CmdResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug, Clone)]
struct LocalScope {
    env: EnvStore,
    cwd: String,
    delayed_expansion: bool,
    extensions_enabled: bool,
}

#[derive(Debug, Clone)]
enum FlowControl {
    None,
    Goto(String),
    ExitBatch(i32),
    ExitShell(i32),
}

struct ExecIo {
    stdin: String,
    stdout: String,
    stderr: String,
}

impl ExecIo {
    fn new(stdin: String) -> Self {
        Self {
            stdin,
            stdout: String::new(),
            stderr: String::new(),
        }
    }
}

struct BatchFrame {
    args: Vec<String>,
    shift_offset: usize,
    batch_mode: bool,
    for_vars: BTreeMap<char, String>,
    labels: BTreeMap<String, usize>,
    statements: Vec<String>,
}

pub const CMD_PALETTE_16: [&str; 16] = [
    "#000000", "#000080", "#008000", "#008080",
    "#800000", "#800080", "#808000", "#C0C0C0",
    "#808080", "#0000FF", "#00FF00", "#00FFFF",
    "#FF0000", "#FF00FF", "#FFFF00", "#FFFFFF",
];

pub struct CmdRuntime {
    pub host: VirtualHost,
    pub cwd: String,
    pub drive_cwds: BTreeMap<char, String>,
    pub dir_stack: Vec<String>,
    pub echo_on: bool,
    pub delayed_expansion: bool,
    pub extensions_enabled: bool,
    pub command_com_mode: bool,
    pub errorlevel: i32,
    pub title: String,
    pub color: String,
    pub color_attr: u8,
    pub console_cols: u16,
    pub console_lines: u16,
    pub code_page: u32,
    pub cursor_x: u16,
    pub cursor_y: u16,
    pub screen_cleared: bool,
    local_stack: Vec<LocalScope>,
    call_depth: usize,
    max_call_depth: usize,
    step_count: usize,
    max_steps: usize,
}

impl Default for CmdRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl CmdRuntime {
    pub fn new() -> Self {
        let mut drive_cwds = BTreeMap::new();
        drive_cwds.insert('C', "C:\\Users\\User".to_string());
        Self {
            host: VirtualHost::new(),
            cwd: "C:\\Users\\User".to_string(),
            drive_cwds,
            dir_stack: Vec::new(),
            echo_on: true,
            delayed_expansion: false,
            extensions_enabled: true,
            command_com_mode: false,
            errorlevel: 0,
            title: "Command Prompt".to_string(),
            color: "07".to_string(),
            color_attr: 0x07,
            console_cols: 80,
            console_lines: 25,
            code_page: 437,
            cursor_x: 0,
            cursor_y: 0,
            screen_cleared: false,
            local_stack: Vec::new(),
            call_depth: 0,
            max_call_depth: 64,
            step_count: 0,
            max_steps: 200_000,
        }
    }

    /// Creates a `CmdRuntime` bound to a specific Windows user account and profile directory.
    pub fn for_user(username: &str, profile_dir: &str) -> Self {
        let mut rt = Self::new();
        let norm_profile = normalize_windows_path(profile_dir);
        let drive_char = norm_profile
            .chars()
            .next()
            .unwrap_or('C')
            .to_ascii_uppercase();
        let homedrive = format!("{}:", drive_char);
        let homepath = norm_profile
            .strip_prefix(&homedrive)
            .unwrap_or(&norm_profile)
            .to_string();

        let is_nt5_layout = norm_profile
            .to_ascii_lowercase()
            .contains("\\documents and settings\\");
        let (appdata, localappdata, temp) = if is_nt5_layout {
            (
                format!("{}\\Application Data", norm_profile),
                format!("{}\\Local Settings\\Application Data", norm_profile),
                format!("{}\\Local Settings\\Temp", norm_profile),
            )
        } else {
            (
                format!("{}\\AppData\\Roaming", norm_profile),
                format!("{}\\AppData\\Local", norm_profile),
                format!("{}\\AppData\\Local\\Temp", norm_profile),
            )
        };

        rt.host.env.set("USERNAME", username);
        rt.host.env.set("USERPROFILE", &norm_profile);
        rt.host.env.set("HOMEDRIVE", &homedrive);
        rt.host.env.set("HOMEPATH", &homepath);
        rt.host.env.set("APPDATA", &appdata);
        rt.host.env.set("LOCALAPPDATA", &localappdata);
        rt.host.env.set("TEMP", &temp);
        rt.host.env.set("TMP", &temp);

        rt.cwd = norm_profile.clone();
        rt.drive_cwds.insert(drive_char, norm_profile.clone());

        for dir in [
            norm_profile.clone(),
            format!("{}\\Desktop", norm_profile),
            format!("{}\\Documents", norm_profile),
            format!("{}\\Downloads", norm_profile),
            appdata,
            localappdata,
            temp,
        ] {
            rt.host.fs.mkdir_all(&dir);
        }

        if rt.host.multi_user.sam.get_user(username).is_none() {
            let _ = rt
                .host
                .multi_user
                .sam
                .create_user(username, "", username, false);
        }
        let existing_sid = rt
            .host
            .multi_user
            .wts_enumerate_sessions()
            .into_iter()
            .find(|s| s.session_id > 0 && s.username.eq_ignore_ascii_case(username))
            .map(|s| s.session_id);
        if let Some(sid) = existing_sid {
            let _ = rt.host.multi_user.switch_active_session(sid);
        } else {
            let _ = rt.host.multi_user.logon_user_w(username, "VIBEOS", "");
        }

        rt
    }

    pub fn fg_hex(&self) -> &'static str {
        CMD_PALETTE_16[(self.color_attr & 0x0f) as usize]
    }

    pub fn bg_hex(&self) -> &'static str {
        CMD_PALETTE_16[((self.color_attr >> 4) & 0x0f) as usize]
    }

    pub fn format_prompt(&self) -> String {
        let spec = self.host.env.get("PROMPT").unwrap_or("$P$G");
        let mut out = String::new();
        let mut chars = spec.chars();
        while let Some(c) = chars.next() {
            if c != '$' {
                out.push(c);
                continue;
            }
            match chars.next() {
                None => out.push('$'),
                Some(code) => match code.to_ascii_uppercase() {
                    'A' => out.push('&'),
                    'B' => out.push('|'),
                    'C' => out.push('('),
                    'D' => out.push_str(&self.host.date_str),
                    'E' => out.push('\x1b'),
                    'F' => out.push(')'),
                    'G' => out.push('>'),
                    'H' => {
                        out.pop();
                    }
                    'L' => out.push('<'),
                    'N' => out.push(self.cwd.chars().next().unwrap_or('C').to_ascii_uppercase()),
                    'P' => out.push_str(&self.cwd),
                    'Q' => out.push('='),
                    'S' => out.push(' '),
                    'T' => out.push_str(&self.host.time_str),
                    'V' => out.push_str("Microsoft Windows [Version 10.0.19045.5011]"),
                    '_' => out.push('\n'),
                    '$' => out.push('$'),
                    other => {
                        out.push('$');
                        out.push(other);
                    }
                },
            }
        }
        out
    }

    pub fn get_var(&self, name: &str) -> Option<String> {
        if let Some(v) = self.host.env.get(name) {
            return Some(v.to_string());
        }
        match name.to_ascii_uppercase().as_str() {
            "CD" => Some(self.cwd.clone()),
            "ERRORLEVEL" => Some(self.errorlevel.to_string()),
            "DATE" => Some(self.host.date_str.clone()),
            "TIME" => Some(self.host.time_str.clone()),
            "CMDEXTVERSION" => Some(if self.extensions_enabled { "2" } else { "0" }.to_string()),
            "CMDCMDLINE" => Some("C:\\Windows\\System32\\cmd.exe".to_string()),
            "RANDOM" => Some(((self.host.random_seed >> 16) & 0x7fff).to_string()),
            _ => None,
        }
    }

    /// Execute a single interactive command line.
    pub fn run_command(&mut self, line: &str) -> CmdResult {
        self.step_count = 0;
        let mut io = ExecIo::new(String::new());
        let mut frame = BatchFrame {
            args: vec!["cmd.exe".to_string()],
            shift_offset: 0,
            batch_mode: false,
            for_vars: BTreeMap::new(),
            labels: BTreeMap::new(),
            statements: Vec::new(),
        };
        let expanded = self.expand_line_percent(line, &frame);
        let node = parse_command_line(&expanded);
        let flow = self.exec_node(&node, &mut frame, &mut io);
        match flow {
            FlowControl::ExitBatch(c) | FlowControl::ExitShell(c) => {
                self.errorlevel = c;
            }
            _ => {}
        }
        CmdResult {
            exit_code: self.errorlevel,
            stdout: io.stdout,
            stderr: io.stderr,
        }
    }

    /// Execute a `.bat` / `.cmd` script with `%0 = script_path` and `%1..%9 = args`.
    pub fn run_batch(&mut self, script: &str, script_path: &str, args: &[&str]) -> CmdResult {
        self.step_count = 0;
        let mut io = ExecIo::new(String::new());
        let full_args: Vec<String> = std::iter::once(script_path.to_string())
            .chain(args.iter().map(|s| s.to_string()))
            .collect();
        let _ = self.exec_batch_internal(script, full_args, &mut io);
        CmdResult {
            exit_code: self.errorlevel,
            stdout: io.stdout,
            stderr: io.stderr,
        }
    }

    /// Parse and execute `cmd.exe` CLI flags (`/C`, `/K`, `/Q`, `/V:ON`, `/V:OFF`, `/E:ON`, `/E:OFF`).
    pub fn run_cmd_exe(&mut self, argv: &[&str]) -> CmdResult {
        let mut i = 0;
        if let Some(first) = argv.first() {
            let base = first.rsplit(['\\', '/']).next().unwrap_or(first);
            if base.eq_ignore_ascii_case("cmd") || base.eq_ignore_ascii_case("cmd.exe") {
                i = 1;
            }
        }
        let mut cmd_to_run: Option<String> = None;
        while i < argv.len() {
            let arg = argv[i];
            let upper = arg.to_ascii_uppercase();
            match upper.as_str() {
                "/Q" => self.echo_on = false,
                "/V:ON" | "/V" => self.delayed_expansion = true,
                "/V:OFF" => self.delayed_expansion = false,
                "/E:ON" | "/E" => self.extensions_enabled = true,
                "/E:OFF" => self.extensions_enabled = false,
                "/S" | "/A" | "/U" | "/D" => {}
                "/C" | "/K" => {
                    let rest = argv[i + 1..].join(" ");
                    cmd_to_run = Some(rest);
                    break;
                }
                _ => {
                    cmd_to_run = Some(argv[i..].join(" "));
                    break;
                }
            }
            i += 1;
        }
        if let Some(cmd) = cmd_to_run {
            self.run_command(&cmd)
        } else {
            CmdResult {
                exit_code: 0,
                stdout: "Microsoft Windows [Version 10.0.19045.5011]\n(c) Microsoft Corporation. All rights reserved.\n".to_string(),
                stderr: String::new(),
            }
        }
    }

    /// Execute `command.com` (16-bit DOS shell compatibility mode).
    pub fn run_command_com(&mut self, argv: &[&str]) -> CmdResult {
        let prev_mode = self.command_com_mode;
        let prev_ext = self.extensions_enabled;
        self.command_com_mode = true;
        self.extensions_enabled = false;

        let mut i = 0;
        if let Some(first) = argv.first() {
            let base = first.rsplit(['\\', '/']).next().unwrap_or(first);
            if base.eq_ignore_ascii_case("command") || base.eq_ignore_ascii_case("command.com") {
                i = 1;
            }
        }
        let mut cmd_to_run = None;
        while i < argv.len() {
            let upper = argv[i].to_ascii_uppercase();
            if upper == "/C" || upper == "/K" {
                cmd_to_run = Some(argv[i + 1..].join(" "));
                break;
            }
            i += 1;
        }

        let res = if let Some(cmd) = cmd_to_run {
            self.run_command(&cmd)
        } else {
            CmdResult {
                exit_code: 0,
                stdout: "MS-DOS Version 7.10 (vibeOS COMMAND.COM)\n".to_string(),
                stderr: String::new(),
            }
        };

        self.command_com_mode = prev_mode;
        self.extensions_enabled = prev_ext;
        res
    }

    fn exec_batch_internal(
        &mut self,
        script: &str,
        args: Vec<String>,
        io: &mut ExecIo,
    ) -> FlowControl {
        let statements = split_batch_statements(script);
        let mut labels = BTreeMap::new();
        for (idx, stmt) in statements.iter().enumerate() {
            let t = stmt.trim();
            if t.starts_with(':') && !t.starts_with("::") {
                let name = t[1..]
                    .split(|c: char| c.is_whitespace() || c == ':')
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if !name.is_empty() {
                    labels.entry(name).or_insert(idx);
                }
            }
        }

        let saved_local_depth = self.local_stack.len();
        let mut frame = BatchFrame {
            args,
            shift_offset: 0,
            batch_mode: true,
            for_vars: BTreeMap::new(),
            labels,
            statements,
        };

        let flow = self.run_frame_from(0, &mut frame, io);

        // Implicit ENDLOCAL for any SETLOCAL opened inside this batch script
        while self.local_stack.len() > saved_local_depth {
            self.pop_local_scope();
        }

        match flow {
            FlowControl::ExitBatch(code) => {
                self.errorlevel = code;
                FlowControl::None
            }
            other => other,
        }
    }

    fn run_frame_from(
        &mut self,
        start_pc: usize,
        frame: &mut BatchFrame,
        io: &mut ExecIo,
    ) -> FlowControl {
        let mut pc = start_pc;
        while pc < frame.statements.len() {
            self.step_count += 1;
            if self.step_count > self.max_steps {
                io.stderr
                    .push_str("Batch execution step limit exceeded.\n");
                self.errorlevel = 1;
                return FlowControl::ExitShell(1);
            }

            let raw_stmt = frame.statements[pc].clone();
            let expanded = self.expand_line_percent(&raw_stmt, frame);
            let node = parse_command_line(&expanded);

            match node {
                CommandNode::Empty | CommandNode::Label(_) | CommandNode::Comment(_) => {
                    pc += 1;
                    continue;
                }
                _ => {}
            }

            let flow = self.exec_node(&node, frame, io);
            match flow {
                FlowControl::None => {
                    pc += 1;
                }
                FlowControl::Goto(target) => {
                    let key = target.trim_start_matches(':').to_ascii_lowercase();
                    if key == "eof" {
                        return FlowControl::None;
                    }
                    if let Some(&target_pc) = frame.labels.get(&key) {
                        pc = target_pc + 1;
                    } else {
                        io.stderr.push_str(&format!(
                            "The system cannot find the batch label specified - {}\n",
                            target
                        ));
                        self.errorlevel = 1;
                        return FlowControl::None;
                    }
                }
                FlowControl::ExitBatch(code) => return FlowControl::ExitBatch(code),
                FlowControl::ExitShell(code) => return FlowControl::ExitShell(code),
            }
        }
        FlowControl::None
    }

    fn expand_line_percent(&self, input: &str, frame: &BatchFrame) -> String {
        let get_var = |name: &str| self.get_var(name);
        let get_meta = |p: &str| {
            let full = resolve_full_windows_path(p, &self.cwd);
            self.host.fs.get_meta(&full)
        };
        let ctx = ExpansionContext {
            get_var: &get_var,
            args: &frame.args,
            shift_offset: frame.shift_offset,
            cwd: &self.cwd,
            batch_mode: frame.batch_mode,
            for_vars: &frame.for_vars,
            get_meta: Some(&get_meta),
        };
        expand_percent(input, &ctx)
    }

    fn expand_runtime_text(&self, input: &str, frame: &BatchFrame) -> String {
        let get_meta = |p: &str| {
            let full = resolve_full_windows_path(p, &self.cwd);
            self.host.fs.get_meta(&full)
        };
        let step1 = expand_for_vars(input, &frame.for_vars, &self.cwd, Some(&get_meta));
        if self.delayed_expansion {
            let get_var = |name: &str| self.get_var(name);
            expand_delayed(&step1, &get_var)
        } else {
            step1
        }
    }

    fn exec_node(
        &mut self,
        node: &CommandNode,
        frame: &mut BatchFrame,
        io: &mut ExecIo,
    ) -> FlowControl {
        match node {
            CommandNode::Empty | CommandNode::Label(_) | CommandNode::Comment(_) => {
                FlowControl::None
            }
            CommandNode::Sequence(lhs, rhs) => {
                let f = self.exec_node(lhs, frame, io);
                if !matches!(f, FlowControl::None) {
                    return f;
                }
                self.exec_node(rhs, frame, io)
            }
            CommandNode::And(lhs, rhs) => {
                let f = self.exec_node(lhs, frame, io);
                if !matches!(f, FlowControl::None) {
                    return f;
                }
                if self.errorlevel == 0 {
                    self.exec_node(rhs, frame, io)
                } else {
                    FlowControl::None
                }
            }
            CommandNode::Or(lhs, rhs) => {
                let f = self.exec_node(lhs, frame, io);
                if !matches!(f, FlowControl::None) {
                    return f;
                }
                if self.errorlevel != 0 {
                    self.exec_node(rhs, frame, io)
                } else {
                    FlowControl::None
                }
            }
            CommandNode::Pipeline(stages) => {
                let mut pipe_in = io.stdin.clone();
                let mut last_flow = FlowControl::None;
                for (idx, stage) in stages.iter().enumerate() {
                    let mut stage_io = ExecIo::new(std::mem::take(&mut pipe_in));
                    last_flow = self.exec_node(stage, frame, &mut stage_io);
                    io.stderr.push_str(&stage_io.stderr);
                    if idx + 1 == stages.len() {
                        io.stdout.push_str(&stage_io.stdout);
                    } else {
                        pipe_in = stage_io.stdout;
                    }
                    if !matches!(last_flow, FlowControl::None) {
                        break;
                    }
                }
                last_flow
            }
            CommandNode::Block {
                commands,
                redirections,
                ..
            } => self.with_redirections(redirections, frame, io, |rt, f_frame, inner_io| {
                for cmd in commands {
                    let f = rt.exec_node(cmd, f_frame, inner_io);
                    if !matches!(f, FlowControl::None) {
                        return f;
                    }
                }
                FlowControl::None
            }),
            CommandNode::If {
                negated,
                condition,
                then_branch,
                else_branch,
                ..
            } => {
                let matched = self.eval_if_condition(condition, frame);
                let take_then = if *negated { !matched } else { matched };
                if take_then {
                    self.exec_node(then_branch, frame, io)
                } else if let Some(eb) = else_branch {
                    self.exec_node(eb, frame, io)
                } else {
                    FlowControl::None
                }
            }
            CommandNode::For {
                kind,
                var,
                set_expr,
                body,
                ..
            } => self.exec_for(kind, *var, set_expr, body, frame, io),
            CommandNode::Simple(simple) => self.exec_simple(simple, frame, io),
        }
    }

    fn with_redirections<F>(
        &mut self,
        redirections: &[Redirection],
        frame: &mut BatchFrame,
        outer_io: &mut ExecIo,
        f: F,
    ) -> FlowControl
    where
        F: FnOnce(&mut Self, &mut BatchFrame, &mut ExecIo) -> FlowControl,
    {
        if redirections.is_empty() {
            return f(self, frame, outer_io);
        }

        let mut inner_io = ExecIo::new(outer_io.stdin.clone());
        let mut stdout_file: Option<(String, bool)> = None; // (path, append)
        let mut stderr_file: Option<(String, bool)> = None;
        let mut stderr_to_stdout = false;
        let mut stdout_to_stderr = false;

        for r in redirections {
            match (&r.kind, &r.target) {
                (RedirKind::Read, RedirTarget::File(path_raw)) => {
                    let path_exp = self.expand_runtime_text(path_raw, frame);
                    let full = resolve_full_windows_path(&path_exp, &self.cwd);
                    match self.host.fs.read_file_string(&full) {
                        Ok(content) => inner_io.stdin = content,
                        Err(e) => {
                            outer_io.stderr.push_str(&format!("{}\n", e));
                            self.errorlevel = 1;
                            return FlowControl::None;
                        }
                    }
                }
                (RedirKind::Write, RedirTarget::File(path_raw)) => {
                    let path_exp = self.expand_runtime_text(path_raw, frame);
                    let full = if VirtualFs::is_nul_device(&path_exp) {
                        "NUL".to_string()
                    } else {
                        resolve_full_windows_path(&path_exp, &self.cwd)
                    };
                    if r.fd == 2 {
                        stderr_file = Some((full, false));
                    } else {
                        stdout_file = Some((full, false));
                    }
                }
                (RedirKind::Append, RedirTarget::File(path_raw)) => {
                    let path_exp = self.expand_runtime_text(path_raw, frame);
                    let full = if VirtualFs::is_nul_device(&path_exp) {
                        "NUL".to_string()
                    } else {
                        resolve_full_windows_path(&path_exp, &self.cwd)
                    };
                    if r.fd == 2 {
                        stderr_file = Some((full, true));
                    } else {
                        stdout_file = Some((full, true));
                    }
                }
                (RedirKind::DupHandle, RedirTarget::Fd(target_fd)) => {
                    if r.fd == 2 && *target_fd == 1 {
                        stderr_to_stdout = true;
                    } else if r.fd == 1 && *target_fd == 2 {
                        stdout_to_stderr = true;
                    }
                }
                _ => {}
            }
        }

        let flow = f(self, frame, &mut inner_io);

        if stderr_to_stdout {
            inner_io.stdout.push_str(&inner_io.stderr);
            inner_io.stderr.clear();
        } else if stdout_to_stderr {
            inner_io.stderr.push_str(&inner_io.stdout);
            inner_io.stdout.clear();
        }

        if let Some((path, append)) = stdout_file {
            let res = if append {
                self.host.fs.append_file(&path, inner_io.stdout.as_bytes())
            } else {
                self.host.fs.write_file(&path, inner_io.stdout.as_bytes())
            };
            if let Err(e) = res {
                outer_io.stderr.push_str(&format!("{}\n", e));
                self.errorlevel = 1;
            }
        } else {
            outer_io.stdout.push_str(&inner_io.stdout);
        }

        if let Some((path, append)) = stderr_file {
            let res = if append {
                self.host.fs.append_file(&path, inner_io.stderr.as_bytes())
            } else {
                self.host.fs.write_file(&path, inner_io.stderr.as_bytes())
            };
            if let Err(e) = res {
                outer_io.stderr.push_str(&format!("{}\n", e));
            }
        } else {
            outer_io.stderr.push_str(&inner_io.stderr);
        }

        flow
    }

    fn eval_if_condition(&self, cond: &IfCondition, frame: &BatchFrame) -> bool {
        match cond {
            IfCondition::Exist(raw_path) => {
                let p = self.expand_runtime_text(raw_path, frame);
                if p.contains('*') || p.contains('?') {
                    !self.host.fs.glob(&p, &self.cwd, false).is_empty()
                } else {
                    let full = resolve_full_windows_path(&p, &self.cwd);
                    self.host.fs.exists(&full)
                }
            }
            IfCondition::Defined(raw_var) => {
                let v = self.expand_runtime_text(raw_var, frame);
                self.get_var(&v).is_some()
            }
            IfCondition::ErrorLevel(n) => self.errorlevel >= *n,
            IfCondition::CmdExtVersion(n) => {
                let cur = if self.extensions_enabled { 2 } else { 0 };
                cur >= *n
            }
            IfCondition::Compare {
                left,
                op,
                right,
                case_insensitive,
            } => {
                let l = self.expand_runtime_text(left, frame);
                let r = self.expand_runtime_text(right, frame);
                // Numeric comparison if both parse as i64 (when not using == with quotes)
                if !matches!(op, CompareOp::Eq)
                    || (!l.starts_with('"') && !r.starts_with('"'))
                {
                    if let (Ok(ln), Ok(rn)) = (parse_cmd_int(&l), parse_cmd_int(&r)) {
                        return match op {
                            CompareOp::Eq => ln == rn,
                            CompareOp::Neq => ln != rn,
                            CompareOp::Lss => ln < rn,
                            CompareOp::Leq => ln <= rn,
                            CompareOp::Gtr => ln > rn,
                            CompareOp::Geq => ln >= rn,
                        };
                    }
                }
                let ord = if *case_insensitive {
                    l.to_ascii_lowercase().cmp(&r.to_ascii_lowercase())
                } else {
                    l.cmp(&r)
                };
                match op {
                    CompareOp::Eq => ord.is_eq(),
                    CompareOp::Neq => ord.is_ne(),
                    CompareOp::Lss => ord.is_lt(),
                    CompareOp::Leq => ord.is_le(),
                    CompareOp::Gtr => ord.is_gt(),
                    CompareOp::Geq => ord.is_ge(),
                }
            }
        }
    }

    fn exec_for(
        &mut self,
        kind: &ForKind,
        var: char,
        set_expr: &str,
        body: &CommandNode,
        frame: &mut BatchFrame,
        io: &mut ExecIo,
    ) -> FlowControl {
        let expanded_set = self.expand_runtime_text(set_expr, frame);

        match kind {
            ForKind::Range => {
                let nums: Vec<i32> = expanded_set
                    .split(|c: char| c == ',' || c == ';' || c.is_whitespace())
                    .filter(|s| !s.is_empty())
                    .filter_map(|s| s.parse::<i32>().ok())
                    .collect();
                if nums.len() < 3 {
                    return FlowControl::None;
                }
                let (start, step, end) = (nums[0], nums[1], nums[2]);
                if step == 0 {
                    return FlowControl::None;
                }
                let mut cur = start;
                let prev = frame.for_vars.get(&var).cloned();
                let mut flow = FlowControl::None;
                while (step > 0 && cur <= end) || (step < 0 && cur >= end) {
                    frame.for_vars.insert(var, cur.to_string());
                    flow = self.exec_node(body, frame, io);
                    if !matches!(flow, FlowControl::None) {
                        break;
                    }
                    cur = cur.wrapping_add(step);
                }
                restore_for_var(&mut frame.for_vars, var, prev);
                flow
            }
            ForKind::Standard | ForKind::Dirs => {
                let dirs_only = matches!(kind, ForKind::Dirs);
                let items = split_for_set_items(&expanded_set);
                let prev = frame.for_vars.get(&var).cloned();
                let mut flow = FlowControl::None;
                for item in items {
                    let values = if item.contains('*') || item.contains('?') {
                        self.host.fs.glob(&item, &self.cwd, dirs_only)
                    } else if dirs_only {
                        let full = resolve_full_windows_path(&item, &self.cwd);
                        if self.host.fs.is_dir(&full) {
                            vec![item]
                        } else {
                            Vec::new()
                        }
                    } else {
                        vec![item]
                    };
                    for val in values {
                        frame.for_vars.insert(var, val);
                        flow = self.exec_node(body, frame, io);
                        if !matches!(flow, FlowControl::None) {
                            break;
                        }
                    }
                    if !matches!(flow, FlowControl::None) {
                        break;
                    }
                }
                restore_for_var(&mut frame.for_vars, var, prev);
                flow
            }
            ForKind::Recursive(root_opt) => {
                let root = match root_opt {
                    Some(r) => resolve_full_windows_path(&self.expand_runtime_text(r, frame), &self.cwd),
                    None => self.cwd.clone(),
                };
                let items = split_for_set_items(&expanded_set);
                let mut dirs = vec![root.clone()];
                for (path, entry) in self.host.fs.list_dir_recursive(&root) {
                    if matches!(entry, FsEntry::Dir(_)) {
                        dirs.push(path);
                    }
                }
                let prev = frame.for_vars.get(&var).cloned();
                let mut flow = FlowControl::None;
                for d in dirs {
                    for item in &items {
                        let values = if item.contains('*') || item.contains('?') {
                            self.host.fs.glob(item, &d, false)
                        } else {
                            vec![resolve_full_windows_path(item, &d)]
                        };
                        for val in values {
                            frame.for_vars.insert(var, val);
                            flow = self.exec_node(body, frame, io);
                            if !matches!(flow, FlowControl::None) {
                                break;
                            }
                        }
                        if !matches!(flow, FlowControl::None) {
                            break;
                        }
                    }
                    if !matches!(flow, FlowControl::None) {
                        break;
                    }
                }
                restore_for_var(&mut frame.for_vars, var, prev);
                flow
            }
            ForKind::FileSet(opts_str) => {
                let opts = parse_for_f_options(opts_str);
                let trimmed = expanded_set.trim();

                // Determine source text: string, command output, or file contents
                let source_text = if opts.usebackq {
                    if trimmed.starts_with('\'') && trimmed.ends_with('\'') && trimmed.len() >= 2 {
                        trimmed[1..trimmed.len() - 1].to_string()
                    } else if trimmed.starts_with('`') && trimmed.ends_with('`') && trimmed.len() >= 2
                    {
                        let inner_cmd = &trimmed[1..trimmed.len() - 1];
                        let mut sub_io = ExecIo::new(String::new());
                        let sub_node = parse_command_line(inner_cmd);
                        let _ = self.exec_node(&sub_node, frame, &mut sub_io);
                        sub_io.stdout
                    } else {
                        self.read_for_f_files(trimmed)
                    }
                } else if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
                    trimmed[1..trimmed.len() - 1].to_string()
                } else if trimmed.starts_with('\'') && trimmed.ends_with('\'') && trimmed.len() >= 2
                {
                    let inner_cmd = &trimmed[1..trimmed.len() - 1];
                    let mut sub_io = ExecIo::new(String::new());
                    let sub_node = parse_command_line(inner_cmd);
                    let _ = self.exec_node(&sub_node, frame, &mut sub_io);
                    sub_io.stdout
                } else {
                    self.read_for_f_files(trimmed)
                };

                let lines: Vec<&str> = source_text.lines().collect();
                let mut flow = FlowControl::None;
                for line in lines.into_iter().skip(opts.skip) {
                    let clean = line.trim_end_matches('\r');
                    if clean.is_empty() {
                        continue;
                    }
                    if let Some(eol) = opts.eol {
                        if clean.starts_with(eol) {
                            continue;
                        }
                    }

                    let assigned = extract_for_f_tokens(clean, &opts);
                    if assigned.is_empty() {
                        continue;
                    }

                    let mut saved = Vec::new();
                    for (idx, val) in assigned.into_iter().enumerate() {
                        let vch = ((var as u8).wrapping_add(idx as u8)) as char;
                        saved.push((vch, frame.for_vars.get(&vch).cloned()));
                        frame.for_vars.insert(vch, val);
                    }

                    flow = self.exec_node(body, frame, io);

                    for (vch, prev_val) in saved {
                        restore_for_var(&mut frame.for_vars, vch, prev_val);
                    }

                    if !matches!(flow, FlowControl::None) {
                        break;
                    }
                }
                flow
            }
        }
    }

    fn read_for_f_files(&self, files_spec: &str) -> String {
        let mut combined = String::new();
        for tok in tokenize_args(files_spec) {
            let full = resolve_full_windows_path(&tok, &self.cwd);
            if let Ok(content) = self.host.fs.read_file_string(&full) {
                combined.push_str(&content);
                if !combined.ends_with('\n') {
                    combined.push('\n');
                }
            }
        }
        combined
    }

    fn exec_simple(
        &mut self,
        simple: &SimpleCommand,
        frame: &mut BatchFrame,
        io: &mut ExecIo,
    ) -> FlowControl {
        let expanded_raw = self.expand_runtime_text(&simple.raw_text, frame);
        let trimmed = expanded_raw.trim();
        if trimmed.is_empty() {
            return FlowControl::None;
        }

        self.with_redirections(&simple.redirections, frame, io, |rt, f_frame, inner_io| {
            rt.dispatch_command(trimmed, f_frame, inner_io)
        })
    }

    fn dispatch_command(
        &mut self,
        line: &str,
        frame: &mut BatchFrame,
        io: &mut ExecIo,
    ) -> FlowControl {
        let (cmd_raw, args_raw) = split_command_and_args(line);
        if cmd_raw.is_empty() {
            return FlowControl::None;
        }

        // Drive letter switch e.g. `D:`
        if cmd_raw.len() == 2
            && cmd_raw.as_bytes()[0].is_ascii_alphabetic()
            && cmd_raw.as_bytes()[1] == b':'
            && args_raw.trim().is_empty()
        {
            let drv = (cmd_raw.as_bytes()[0] as char).to_ascii_uppercase();
            let target = self
                .drive_cwds
                .get(&drv)
                .cloned()
                .unwrap_or_else(|| format!("{}:\\", drv));
            self.cwd = target;
            self.errorlevel = 0;
            return FlowControl::None;
        }

        let cmd_unquoted = unquote(cmd_raw);
        let cmd_lower = cmd_unquoted.to_ascii_lowercase();
        let cmd_base = cmd_lower
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(&cmd_lower);
        let cmd_stem = cmd_base
            .strip_suffix(".exe")
            .or_else(|| cmd_base.strip_suffix(".com"))
            .unwrap_or(cmd_base);

        // Handle `ECHO.`, `ECHO/`, `ECHO:`, `ECHO+`
        if cmd_lower.starts_with("echo")
            && cmd_lower.len() > 4
            && matches!(
                cmd_lower.as_bytes()[4],
                b'.' | b':' | b'/' | b'+' | b'(' | b'[' | b']' | b'\\'
            )
        {
            let rest_of_tok = &cmd_unquoted[5..];
            if rest_of_tok.is_empty() && args_raw.is_empty() {
                io.stdout.push('\n');
            } else if rest_of_tok.is_empty() {
                io.stdout.push_str(args_raw);
                io.stdout.push('\n');
            } else if args_raw.is_empty() {
                io.stdout.push_str(rest_of_tok);
                io.stdout.push('\n');
            } else {
                io.stdout.push_str(rest_of_tok);
                io.stdout.push(' ');
                io.stdout.push_str(args_raw);
                io.stdout.push('\n');
            }
            return FlowControl::None;
        }

        match cmd_stem {
            "echo" => {
                self.cmd_echo(args_raw, io);
                FlowControl::None
            }
            "set" => {
                self.cmd_set(args_raw, io);
                FlowControl::None
            }
            "setlocal" => {
                self.cmd_setlocal(args_raw);
                FlowControl::None
            }
            "endlocal" => {
                self.pop_local_scope();
                FlowControl::None
            }
            "goto" => {
                let target = tokenize_args(args_raw)
                    .into_iter()
                    .next()
                    .unwrap_or_default();
                FlowControl::Goto(target)
            }
            "call" => self.cmd_call(args_raw, frame, io),
            "shift" => {
                self.cmd_shift(args_raw, frame);
                FlowControl::None
            }
            "exit" => self.cmd_exit(args_raw),
            "cd" | "chdir" => {
                self.cmd_cd(args_raw, io);
                FlowControl::None
            }
            "pushd" => {
                self.cmd_pushd(args_raw, io);
                FlowControl::None
            }
            "popd" => {
                self.cmd_popd(io);
                FlowControl::None
            }
            "dir" => {
                self.cmd_dir(args_raw, io);
                FlowControl::None
            }
            "md" | "mkdir" => {
                self.cmd_mkdir(args_raw, io);
                FlowControl::None
            }
            "rd" | "rmdir" => {
                self.cmd_rmdir(args_raw, io);
                FlowControl::None
            }
            "copy" => {
                self.cmd_copy(args_raw, io);
                FlowControl::None
            }
            "xcopy" => {
                self.cmd_xcopy(args_raw, io);
                FlowControl::None
            }
            "move" => {
                self.cmd_move(args_raw, io);
                FlowControl::None
            }
            "del" | "erase" => {
                self.cmd_del(args_raw, io);
                FlowControl::None
            }
            "ren" | "rename" => {
                self.cmd_ren(args_raw, io);
                FlowControl::None
            }
            "type" => {
                self.cmd_type(args_raw, io);
                FlowControl::None
            }
            "cls" => {
                io.stdout.push_str("\x1b[2J\x1b[H");
                self.cursor_x = 0;
                self.cursor_y = 0;
                self.screen_cleared = true;
                self.errorlevel = 0;
                FlowControl::None
            }
            "ver" => {
                if self.command_com_mode {
                    io.stdout.push_str("\nMS-DOS Version 7.10\n\n");
                } else {
                    io.stdout
                        .push_str("\nMicrosoft Windows [Version 10.0.19045.5011]\n");
                }
                self.errorlevel = 0;
                FlowControl::None
            }
            "vol" => {
                let drive = self.cwd.chars().next().unwrap_or('C').to_ascii_uppercase();
                io.stdout.push_str(&format!(
                    " Volume in drive {} is {}\n Volume Serial Number is {}\n",
                    drive, self.host.volume_label, self.host.volume_serial
                ));
                self.errorlevel = 0;
                FlowControl::None
            }
            "path" => {
                self.cmd_path(args_raw, io);
                FlowControl::None
            }
            "prompt" => {
                let t = args_raw.trim();
                if t.is_empty() {
                    self.host.env.set("PROMPT", "$P$G");
                } else {
                    self.host.env.set("PROMPT", t);
                }
                self.errorlevel = 0;
                FlowControl::None
            }
            "title" => {
                self.title = args_raw.trim().to_string();
                self.errorlevel = 0;
                FlowControl::None
            }
            "color" => {
                self.cmd_color(args_raw, io);
                FlowControl::None
            }
            "mode" => {
                self.cmd_mode(args_raw, io);
                FlowControl::None
            }
            "chcp" => {
                self.cmd_chcp(args_raw, io);
                FlowControl::None
            }
            "pause" => {
                io.stdout.push_str("Press any key to continue . . . \n");
                self.errorlevel = 0;
                FlowControl::None
            }
            "choice" => {
                self.cmd_choice(args_raw, io);
                FlowControl::None
            }
            "timeout" => {
                self.cmd_timeout(args_raw, io);
                FlowControl::None
            }
            "date" => {
                if args_raw.to_ascii_uppercase().contains("/T") {
                    io.stdout.push_str(&format!("{}\n", self.host.date_str));
                } else {
                    io.stdout.push_str(&format!(
                        "The current date is: {}\n",
                        self.host.date_str
                    ));
                }
                self.errorlevel = 0;
                FlowControl::None
            }
            "time" => {
                if args_raw.to_ascii_uppercase().contains("/T") {
                    io.stdout.push_str(&format!("{}\n", self.host.time_str));
                } else {
                    io.stdout.push_str(&format!(
                        "The current time is: {}\n",
                        self.host.time_str
                    ));
                }
                self.errorlevel = 0;
                FlowControl::None
            }
            "assoc" => {
                self.cmd_assoc(args_raw, io);
                FlowControl::None
            }
            "ftype" => {
                self.cmd_ftype(args_raw, io);
                FlowControl::None
            }
            "start" => {
                self.cmd_start(args_raw, io);
                FlowControl::None
            }
            "find" => {
                self.cmd_find(args_raw, io);
                FlowControl::None
            }
            "findstr" => {
                self.cmd_findstr(args_raw, io);
                FlowControl::None
            }
            "where" => {
                self.cmd_where(args_raw, io);
                FlowControl::None
            }
            "whoami" => {
                self.cmd_whoami(args_raw, io);
                FlowControl::None
            }
            "net" => {
                self.cmd_net(args_raw, io);
                FlowControl::None
            }
            "quser" => {
                self.cmd_quser(io);
                FlowControl::None
            }
            "qwinsta" => {
                self.cmd_query_session(io);
                FlowControl::None
            }
            "query" => {
                self.cmd_query(args_raw, io);
                FlowControl::None
            }
            "hostname" => {
                let h = self
                    .host
                    .env
                    .get("COMPUTERNAME")
                    .unwrap_or("VIBEOS")
                    .to_string();
                io.stdout.push_str(&format!("{}\n", h));
                self.errorlevel = 0;
                FlowControl::None
            }
            "systeminfo" => {
                self.cmd_systeminfo(io);
                FlowControl::None
            }
            "tasklist" => {
                self.cmd_tasklist(args_raw, io);
                FlowControl::None
            }
            "taskkill" => {
                self.cmd_taskkill(args_raw, io);
                FlowControl::None
            }
            "reg" => {
                self.cmd_reg(args_raw, io);
                FlowControl::None
            }
            "sc" => {
                self.cmd_sc(args_raw, io);
                FlowControl::None
            }
            "ipconfig" => {
                self.cmd_ipconfig(args_raw, io);
                FlowControl::None
            }
            "netstat" => {
                self.cmd_netstat(args_raw, io);
                FlowControl::None
            }
            "rundll32" => {
                match Rundll32Parser::parse(line) {
                    Ok(inv) => {
                        self.host.rundll32_calls.push(inv);
                        self.errorlevel = 0;
                    }
                    Err(e) => {
                        io.stderr.push_str(&format!("{}\n", e));
                        self.errorlevel = 1;
                    }
                }
                FlowControl::None
            }
            "msiexec" => {
                match MsiexecParser::parse(line) {
                    Ok(inv) => {
                        self.host.msiexec_calls.push(inv);
                        self.errorlevel = 0;
                    }
                    Err(e) => {
                        io.stderr.push_str(&format!("{}\n", e));
                        self.errorlevel = 1;
                    }
                }
                FlowControl::None
            }
            "cmd" => {
                let toks = tokenize_args(args_raw);
                let refs: Vec<&str> = toks.iter().map(|s| s.as_str()).collect();
                let res = self.run_cmd_exe(&refs);
                io.stdout.push_str(&res.stdout);
                io.stderr.push_str(&res.stderr);
                self.errorlevel = res.exit_code;
                FlowControl::None
            }
            "command" => {
                let toks = tokenize_args(args_raw);
                let refs: Vec<&str> = toks.iter().map(|s| s.as_str()).collect();
                let res = self.run_command_com(&refs);
                io.stdout.push_str(&res.stdout);
                io.stderr.push_str(&res.stderr);
                self.errorlevel = res.exit_code;
                FlowControl::None
            }
            _ => {
                // Check if this is a `.bat` / `.cmd` script on the virtual FS
                if let Some(script_path) = self.resolve_executable(&cmd_unquoted) {
                    let lower_p = script_path.to_ascii_lowercase();
                    if lower_p.ends_with(".bat") || lower_p.ends_with(".cmd") {
                        if let Ok(script) = self.host.fs.read_file_string(&script_path) {
                            let mut call_args = vec![script_path];
                            call_args.extend(tokenize_args(args_raw));
                            return self.exec_batch_internal(&script, call_args, io);
                        }
                    } else {
                        // Stub external executable
                        self.errorlevel = 0;
                        return FlowControl::None;
                    }
                }
                io.stderr.push_str(&format!(
                    "'{}' is not recognized as an internal or external command,\noperable program or batch file.\n",
                    cmd_unquoted
                ));
                self.errorlevel = 9009;
                FlowControl::None
            }
        }
    }

    // ========================================================================
    // Built-in Command Implementations
    // ========================================================================

    fn cmd_color(&mut self, args: &str, io: &mut ExecIo) {
        let t = args.trim();
        if t.is_empty() {
            self.color = "07".to_string();
            self.color_attr = 0x07;
            self.errorlevel = 0;
            return;
        }
        if t == "/?" {
            io.stdout.push_str("Sets the default console foreground and background colors.\n\nCOLOR [attr]\n");
            self.errorlevel = 0;
            return;
        }
        let bytes = t.as_bytes();
        let (bg, fg) = if bytes.len() == 1 && bytes[0].is_ascii_hexdigit() {
            let fg_n = u8::from_str_radix(t, 16).unwrap_or(7);
            (0u8, fg_n)
        } else if bytes.len() == 2 && bytes[0].is_ascii_hexdigit() && bytes[1].is_ascii_hexdigit() {
            let bg_n = u8::from_str_radix(&t[0..1], 16).unwrap_or(0);
            let fg_n = u8::from_str_radix(&t[1..2], 16).unwrap_or(7);
            (bg_n, fg_n)
        } else {
            io.stdout.push_str("Sets the default console foreground and background colors.\n\nCOLOR [attr]\n");
            self.errorlevel = 1;
            return;
        };
        if bg == fg {
            self.errorlevel = 1;
            return;
        }
        self.color_attr = (bg << 4) | fg;
        self.color = format!("{:X}{:X}", bg, fg);
        self.errorlevel = 0;
    }

    fn cmd_mode(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let status = |rt: &Self| {
            format!(
                "\nStatus for device CON:\n----------------------\n    Lines:          {}\n    Columns:        {}\n    Code page:      {}\n\n",
                rt.console_lines, rt.console_cols, rt.code_page
            )
        };
        if toks.is_empty() {
            io.stdout.push_str(&status(self));
            self.errorlevel = 0;
            return;
        }
        let mut idx = 0usize;
        if toks[0].trim_end_matches(':').eq_ignore_ascii_case("CON") {
            idx = 1;
            if toks.len() == 1 || toks[1].eq_ignore_ascii_case("/STATUS") {
                io.stdout.push_str(&status(self));
                self.errorlevel = 0;
                return;
            }
        }
        if idx == 0 && toks[0].contains(',') {
            let parts: Vec<&str> = toks[0].split(',').collect();
            if parts.len() == 2 {
                if let (Ok(c), Ok(l)) = (parts[0].parse::<u16>(), parts[1].parse::<u16>()) {
                    if (15..=300).contains(&c) && (5..=9999).contains(&l) {
                        self.console_cols = c;
                        self.console_lines = l;
                        self.errorlevel = 0;
                        return;
                    }
                }
            }
            io.stderr.push_str("Invalid parameter - console size out of range.\n");
            self.errorlevel = 1;
            return;
        }
        let mut next_cols = self.console_cols;
        let mut next_lines = self.console_lines;
        let mut updated = false;
        for tok in &toks[idx..] {
            if let Some((k, v)) = tok.split_once('=') {
                if let Ok(num) = v.parse::<u16>() {
                    if k.eq_ignore_ascii_case("COLS") && (15..=300).contains(&num) {
                        next_cols = num;
                        updated = true;
                        continue;
                    }
                    if k.eq_ignore_ascii_case("LINES") && (5..=9999).contains(&num) {
                        next_lines = num;
                        updated = true;
                        continue;
                    }
                }
            }
            io.stderr.push_str(&format!("Invalid parameter - {}\n", tok));
            self.errorlevel = 1;
            return;
        }
        if updated {
            self.console_cols = next_cols;
            self.console_lines = next_lines;
        } else {
            io.stdout.push_str(&status(self));
        }
        self.errorlevel = 0;
    }

    fn cmd_chcp(&mut self, args: &str, io: &mut ExecIo) {
        let t = args.trim();
        if t.is_empty() {
            io.stdout.push_str(&format!("Active code page: {}\n", self.code_page));
            self.errorlevel = 0;
            return;
        }
        const VALID_CPS: &[u32] = &[
            437, 737, 775, 850, 852, 855, 857, 858, 860, 861, 862, 863, 865, 866, 869,
            874, 932, 936, 949, 950, 1250, 1251, 1252, 1253, 1254, 1255, 1256, 1257, 1258,
            20127, 28591, 65000, 65001,
        ];
        if let Ok(cp) = t.parse::<u32>() {
            if VALID_CPS.contains(&cp) {
                self.code_page = cp;
                io.stdout.push_str(&format!("Active code page: {}\n", self.code_page));
                self.errorlevel = 0;
                return;
            }
        }
        io.stderr.push_str("Invalid code page\n");
        self.errorlevel = 1;
    }

    fn cmd_choice(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let mut choices = "YN".to_string();
        let mut hide_choices = false;
        let mut case_sensitive = false;
        let mut default_choice = String::new();
        let mut message = String::new();
        let mut i = 0;
        while i < toks.len() {
            let up = toks[i].to_ascii_uppercase();
            if up == "/C" && i + 1 < toks.len() {
                i += 1;
                choices = toks[i].clone();
            } else if up.starts_with("/C:") {
                choices = toks[i][3..].to_string();
            } else if up == "/N" {
                hide_choices = true;
            } else if up == "/CS" {
                case_sensitive = true;
            } else if up == "/D" && i + 1 < toks.len() {
                i += 1;
                default_choice = toks[i].clone();
            } else if up.starts_with("/D:") {
                default_choice = toks[i][3..].to_string();
            } else if up == "/T" && i + 1 < toks.len() {
                i += 1;
                if toks[i].parse::<u32>().is_err() {
                    io.stderr.push_str("ERROR: Invalid timeout value.\n");
                    self.errorlevel = 255;
                    return;
                }
            } else if up == "/M" && i + 1 < toks.len() {
                i += 1;
                message = toks[i].clone();
            } else if up.starts_with("/M:") {
                message = toks[i][3..].to_string();
            }
            i += 1;
        }
        let choice_chars: Vec<char> = choices.chars().collect();
        if choice_chars.is_empty() {
            io.stderr.push_str("ERROR: Choice list cannot be empty.\n");
            self.errorlevel = 255;
            return;
        }
        let pick = |cand: &str| -> Option<usize> {
            let ch = cand.chars().next()?;
            choice_chars.iter().position(|&c| {
                if case_sensitive {
                    c == ch
                } else {
                    c.eq_ignore_ascii_case(&ch)
                }
            })
        };
        let idx = pick(io.stdin.trim())
            .or_else(|| pick(default_choice.trim()))
            .unwrap_or(0);
        self.errorlevel = (idx + 1) as i32;
        let suffix = if hide_choices {
            String::new()
        } else {
            let joined = choice_chars
                .iter()
                .map(|c| c.to_string())
                .collect::<Vec<_>>()
                .join(",");
            format!("[{}]?", joined)
        };
        if !message.is_empty() {
            io.stdout.push_str(&message);
            if !suffix.is_empty() {
                io.stdout.push(' ');
            }
        }
        io.stdout.push_str(&suffix);
        io.stdout.push(choice_chars[idx]);
        io.stdout.push('\n');
    }

    fn cmd_timeout(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let mut timeout_val: Option<i32> = None;
        let mut no_break = false;
        let mut i = 0;
        while i < toks.len() {
            let up = toks[i].to_ascii_uppercase();
            if up == "/NOBREAK" {
                no_break = true;
            } else if up == "/T" && i + 1 < toks.len() {
                i += 1;
                match toks[i].parse::<i32>() {
                    Ok(v) => timeout_val = Some(v),
                    Err(_) => {
                        io.stderr.push_str("ERROR: Invalid value for timeout (/T) specified.\n");
                        self.errorlevel = 1;
                        return;
                    }
                }
            } else if timeout_val.is_none() {
                match toks[i].parse::<i32>() {
                    Ok(v) => timeout_val = Some(v),
                    Err(_) => {
                        io.stderr.push_str(&format!("ERROR: Invalid syntax. '{}' is not expected.\n", toks[i]));
                        self.errorlevel = 1;
                        return;
                    }
                }
            } else {
                io.stderr.push_str(&format!("ERROR: Invalid syntax. '{}' is not expected.\n", toks[i]));
                self.errorlevel = 1;
                return;
            }
            i += 1;
        }
        match timeout_val {
            Some(v) if (-1..=99999).contains(&v) => {
                if no_break {
                    io.stdout.push_str(&format!("Waiting for {} seconds, press CTRL+C to quit ...\n", v));
                } else {
                    io.stdout.push_str(&format!("Waiting for {} seconds, press a key to continue ...\n", v));
                }
                self.errorlevel = 0;
            }
            _ => {
                io.stderr.push_str("ERROR: Invalid value for timeout (/T) specified. Valid range is -1 to 99999.\n");
                self.errorlevel = 1;
            }
        }
    }

    fn cmd_echo(&mut self, args: &str, io: &mut ExecIo) {
        let t = args.trim();
        if t.is_empty() {
            io.stdout.push_str(if self.echo_on {
                "ECHO is on.\n"
            } else {
                "ECHO is off.\n"
            });
        } else if t.eq_ignore_ascii_case("off") {
            self.echo_on = false;
        } else if t.eq_ignore_ascii_case("on") {
            self.echo_on = true;
        } else {
            io.stdout.push_str(args);
            io.stdout.push('\n');
        }
    }

    fn cmd_set(&mut self, args: &str, io: &mut ExecIo) {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            for (k, v) in self.host.env.iter() {
                io.stdout.push_str(&format!("{}={}\n", k, v));
            }
            self.errorlevel = 0;
            return;
        }

        // SET /A expr
        if trimmed.len() >= 2
            && trimmed[..2].eq_ignore_ascii_case("/a")
            && (trimmed.len() == 2 || trimmed.as_bytes()[2].is_ascii_whitespace())
        {
            let expr = trimmed[2..].trim();
            match eval_set_a(expr, &mut self.host.env) {
                Ok(_val) => {
                    self.errorlevel = 0;
                }
                Err(e) => {
                    io.stderr.push_str(&format!("{}\n", e));
                    self.errorlevel = 1;
                }
            }
            return;
        }

        // SET /P var=prompt
        if trimmed.len() >= 2
            && trimmed[..2].eq_ignore_ascii_case("/p")
            && (trimmed.len() == 2 || trimmed.as_bytes()[2].is_ascii_whitespace())
        {
            let spec = unquote(trimmed[2..].trim());
            if let Some(eq) = spec.find('=') {
                let var_name = spec[..eq].trim();
                let prompt = &spec[eq + 1..];
                if !prompt.is_empty() {
                    io.stdout.push_str(prompt);
                }
                let line = io.stdin.lines().next().unwrap_or("").trim_end_matches('\r');
                self.host.env.set(var_name, line);
                self.errorlevel = if line.is_empty() { 1 } else { 0 };
            } else {
                self.errorlevel = 1;
            }
            return;
        }

        // SET "VAR=VAL" or SET VAR=VAL
        let assignment = if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2
        {
            &trimmed[1..trimmed.len() - 1]
        } else {
            trimmed
        };

        if let Some(eq) = assignment.find('=') {
            let name = assignment[..eq].trim();
            let val = &assignment[eq + 1..];
            self.host.env.set(name, val);
            self.errorlevel = 0;
        } else {
            // Prefix query
            let prefix = assignment.to_ascii_lowercase();
            let mut found = false;
            for (k, v) in self.host.env.iter() {
                if k.to_ascii_lowercase().starts_with(&prefix) {
                    io.stdout.push_str(&format!("{}={}\n", k, v));
                    found = true;
                }
            }
            if !found {
                io.stderr.push_str(&format!(
                    "Environment variable {} not defined\n",
                    assignment
                ));
                self.errorlevel = 1;
            } else {
                self.errorlevel = 0;
            }
        }
    }

    fn cmd_setlocal(&mut self, args: &str) {
        self.local_stack.push(LocalScope {
            env: self.host.env.clone(),
            cwd: self.cwd.clone(),
            delayed_expansion: self.delayed_expansion,
            extensions_enabled: self.extensions_enabled,
        });
        for tok in tokenize_args(args) {
            match tok.to_ascii_uppercase().as_str() {
                "ENABLEDELAYEDEXPANSION" => self.delayed_expansion = true,
                "DISABLEDELAYEDEXPANSION" => self.delayed_expansion = false,
                "ENABLEEXTENSIONS" => self.extensions_enabled = true,
                "DISABLEEXTENSIONS" => self.extensions_enabled = false,
                _ => {}
            }
        }
        self.errorlevel = 0;
    }

    fn pop_local_scope(&mut self) {
        if let Some(scope) = self.local_stack.pop() {
            self.host.env = scope.env;
            self.cwd = scope.cwd;
            self.delayed_expansion = scope.delayed_expansion;
            self.extensions_enabled = scope.extensions_enabled;
        }
    }

    fn cmd_call(&mut self, args: &str, frame: &mut BatchFrame, io: &mut ExecIo) -> FlowControl {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            return FlowControl::None;
        }
        if self.call_depth >= self.max_call_depth {
            io.stderr.push_str("Maximum CALL recursion depth exceeded.\n");
            self.errorlevel = 1;
            return FlowControl::None;
        }

        // CALL :label [args...]
        if let Some(after_colon) = trimmed.strip_prefix(':') {
            let (label_tok, rest) = split_command_and_args(after_colon);
            let label_key = label_tok.to_ascii_lowercase();
            if let Some(&target_pc) = frame.labels.get(&label_key) {
                let mut sub_args = vec![format!(":{}", label_tok)];
                sub_args.extend(tokenize_args(rest));
                let saved_local_depth = self.local_stack.len();
                let mut sub_frame = BatchFrame {
                    args: sub_args,
                    shift_offset: 0,
                    batch_mode: true,
                    for_vars: frame.for_vars.clone(),
                    labels: frame.labels.clone(),
                    statements: frame.statements.clone(),
                };
                self.call_depth += 1;
                let flow = self.run_frame_from(target_pc + 1, &mut sub_frame, io);
                self.call_depth -= 1;
                while self.local_stack.len() > saved_local_depth {
                    self.pop_local_scope();
                }
                return match flow {
                    FlowControl::ExitBatch(code) => {
                        self.errorlevel = code;
                        FlowControl::None
                    }
                    FlowControl::ExitShell(code) => FlowControl::ExitShell(code),
                    _ => FlowControl::None,
                };
            } else {
                io.stderr.push_str(&format!(
                    "The system cannot find the batch label specified - {}\n",
                    label_tok
                ));
                self.errorlevel = 1;
                return FlowControl::None;
            }
        }

        // CALL script.bat [args...] or CALL command (with second percent-expansion)
        let expanded = self.expand_line_percent(trimmed, frame);
        let (target_raw, rest) = split_command_and_args(&expanded);
        let target_clean = unquote(target_raw);
        if let Some(resolved) = self.resolve_executable(&target_clean) {
            let lower = resolved.to_ascii_lowercase();
            if lower.ends_with(".bat") || lower.ends_with(".cmd") {
                if let Ok(script) = self.host.fs.read_file_string(&resolved) {
                    let mut sub_args = vec![resolved];
                    sub_args.extend(tokenize_args(rest));
                    self.call_depth += 1;
                    let flow = self.exec_batch_internal(&script, sub_args, io);
                    self.call_depth -= 1;
                    return flow;
                }
            }
        }

        let node = parse_command_line(&expanded);
        self.exec_node(&node, frame, io)
    }

    fn cmd_shift(&mut self, args: &str, frame: &mut BatchFrame) {
        let t = args.trim();
        if let Some(n_str) = t.strip_prefix('/') {
            if let Ok(n) = n_str.parse::<usize>() {
                if n > 0 && n < frame.args.len() {
                    frame.args.remove(n);
                }
                return;
            }
        }
        frame.shift_offset += 1;
    }

    fn cmd_exit(&mut self, args: &str) -> FlowControl {
        let toks = tokenize_args(args);
        let mut batch_only = false;
        let mut code = self.errorlevel;
        for t in toks {
            if t.eq_ignore_ascii_case("/b") {
                batch_only = true;
            } else if let Ok(c) = t.parse::<i32>() {
                code = c;
            }
        }
        self.errorlevel = code;
        if batch_only {
            FlowControl::ExitBatch(code)
        } else {
            FlowControl::ExitShell(code)
        }
    }

    fn cmd_cd(&mut self, args: &str, io: &mut ExecIo) {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            io.stdout.push_str(&format!("{}\n", self.cwd));
            self.errorlevel = 0;
            return;
        }
        let mut rest = trimmed;
        if rest.len() >= 2 && rest[..2].eq_ignore_ascii_case("/d") {
            rest = rest[2..].trim_start();
        }
        let target = unquote(rest);
        let full = resolve_full_windows_path(&target, &self.cwd);
        if self.host.fs.is_dir(&full) {
            if let Some(drv) = full.chars().next() {
                self.drive_cwds
                    .insert(drv.to_ascii_uppercase(), full.clone());
            }
            self.cwd = full;
            self.errorlevel = 0;
        } else {
            io.stderr
                .push_str("The system cannot find the path specified.\n");
            self.errorlevel = 1;
        }
    }

    fn cmd_pushd(&mut self, args: &str, io: &mut ExecIo) {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            for d in self.dir_stack.iter().rev() {
                io.stdout.push_str(&format!("{}\n", d));
            }
            self.errorlevel = 0;
            return;
        }
        let prev = self.cwd.clone();
        self.cmd_cd(trimmed, io);
        if self.errorlevel == 0 {
            self.dir_stack.push(prev);
        }
    }

    fn cmd_popd(&mut self, io: &mut ExecIo) {
        if let Some(prev) = self.dir_stack.pop() {
            if self.host.fs.is_dir(&prev) {
                self.cwd = prev;
                self.errorlevel = 0;
            } else {
                io.stderr
                    .push_str("The system cannot find the path specified.\n");
                self.errorlevel = 1;
            }
        }
    }

    fn cmd_dir(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let mut bare = false;
        let mut recursive = false;
        let mut attr_filter: Option<String> = None;
        let mut sort_spec: Option<String> = None;
        let mut target_arg: Option<String> = None;

        for tok in toks {
            if let Some(flag) = tok.strip_prefix('/') {
                let u = flag.to_ascii_uppercase();
                if u == "B" {
                    bare = true;
                } else if u == "S" {
                    recursive = true;
                } else if let Some(a) = u.strip_prefix("A:") {
                    attr_filter = Some(a.to_string());
                } else if let Some(a) = u.strip_prefix('A') {
                    attr_filter = Some(a.to_string());
                } else if let Some(o) = u.strip_prefix("O:") {
                    sort_spec = Some(o.to_string());
                } else if let Some(o) = u.strip_prefix('O') {
                    sort_spec = Some(o.to_string());
                }
            } else if target_arg.is_none() {
                target_arg = Some(tok);
            }
        }

        let (base_dir, pattern) = match target_arg {
            None => (self.cwd.clone(), "*".to_string()),
            Some(t) => {
                let full = resolve_full_windows_path(&t, &self.cwd);
                if self.host.fs.is_dir(&full) {
                    (full, "*".to_string())
                } else if let Some(pos) = full.rfind('\\') {
                    let d = if pos <= 2 {
                        format!("{}\\", &full[..2])
                    } else {
                        full[..pos].to_string()
                    };
                    (d, full[pos + 1..].to_string())
                } else {
                    (self.cwd.clone(), t)
                }
            }
        };

        let raw_entries = if recursive {
            self.host.fs.list_dir_recursive(&base_dir)
        } else {
            self.host.fs.list_dir(&base_dir)
        };

        let mut items: Vec<(String, bool, u64, String)> = Vec::new();
        for (path, entry) in raw_entries {
            let name = path.rsplit('\\').next().unwrap_or(&path);
            if !wildcard_match(&pattern, name) {
                continue;
            }
            let (is_dir, size, ts) = match entry {
                FsEntry::Dir(d) => (true, 0, d.timestamp.clone()),
                FsEntry::File(f) => (false, f.content.len() as u64, f.timestamp.clone()),
            };
            if let Some(ref af) = attr_filter {
                if af.contains("-D") && is_dir {
                    continue;
                }
                if af.contains('D') && !af.contains("-D") && !is_dir {
                    continue;
                }
            }
            items.push((path, is_dir, size, ts));
        }

        // Apply /O sort
        if let Some(ref spec) = sort_spec {
            let desc = spec.starts_with('-');
            let key_ch = spec.trim_start_matches('-').chars().next().unwrap_or('N');
            items.sort_by(|a, b| {
                let ord = match key_ch {
                    'S' => a.2.cmp(&b.2),
                    'G' => b.1.cmp(&a.1).then_with(|| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase())),
                    'E' => {
                        let ea = a.0.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
                        let eb = b.0.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
                        ea.cmp(&eb)
                    }
                    _ => a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()),
                };
                if desc { ord.reverse() } else { ord }
            });
        } else {
            items.sort_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));
        }

        if items.is_empty() && pattern != "*" {
            io.stderr.push_str("File Not Found\n");
            self.errorlevel = 1;
            return;
        }

        if bare {
            for (path, _, _, _) in &items {
                if recursive {
                    io.stdout.push_str(&format!("{}\n", path));
                } else {
                    let name = path.rsplit('\\').next().unwrap_or(path);
                    io.stdout.push_str(&format!("{}\n", name));
                }
            }
        } else {
            let drive = base_dir.chars().next().unwrap_or('C').to_ascii_uppercase();
            io.stdout.push_str(&format!(
                " Volume in drive {} is {}\n Volume Serial Number is {}\n\n Directory of {}\n\n",
                drive, self.host.volume_label, self.host.volume_serial, base_dir
            ));
            let mut file_count = 0usize;
            let mut dir_count = 0usize;
            let mut total_bytes = 0u64;
            for (path, is_dir, size, ts) in &items {
                let name = path.rsplit('\\').next().unwrap_or(path);
                if *is_dir {
                    dir_count += 1;
                    io.stdout
                        .push_str(&format!("{}    <DIR>          {}\n", ts, name));
                } else {
                    file_count += 1;
                    total_bytes += *size;
                    io.stdout
                        .push_str(&format!("{}    {:>14} {}\n", ts, size, name));
                }
            }
            io.stdout.push_str(&format!(
                "{:>16} File(s) {:>14} bytes\n{:>16} Dir(s)\n",
                file_count, total_bytes, dir_count
            ));
        }
        self.errorlevel = 0;
    }

    fn cmd_mkdir(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        if toks.is_empty() {
            io.stderr.push_str("The syntax of the command is incorrect.\n");
            self.errorlevel = 1;
            return;
        }
        for tok in toks {
            let full = resolve_full_windows_path(&tok, &self.cwd);
            self.host.fs.mkdir_all(&full);
        }
        self.errorlevel = 0;
    }

    fn cmd_rmdir(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let mut recursive = false;
        let mut targets = Vec::new();
        for tok in toks {
            if tok.eq_ignore_ascii_case("/s") {
                recursive = true;
            } else if tok.eq_ignore_ascii_case("/q") {
                // quiet
            } else {
                targets.push(tok);
            }
        }
        let mut ok = true;
        for t in targets {
            let full = resolve_full_windows_path(&t, &self.cwd);
            if let Err(e) = self.host.fs.remove_dir(&full, recursive) {
                io.stderr.push_str(&format!("{}\n", e));
                ok = false;
            }
        }
        self.errorlevel = if ok { 0 } else { 1 };
    }

    fn cmd_copy(&mut self, args: &str, io: &mut ExecIo) {
        let toks: Vec<String> = tokenize_args(args)
            .into_iter()
            .filter(|t| !t.starts_with('/'))
            .collect();
        if toks.is_empty() {
            io.stderr.push_str("The syntax of the command is incorrect.\n");
            self.errorlevel = 1;
            return;
        }
        let src_spec = &toks[0];
        let dst_spec = toks.get(1).map(|s| s.as_str()).unwrap_or(&self.cwd);
        let dst_full = resolve_full_windows_path(dst_spec, &self.cwd);

        // Handle `COPY a+b dst` concatenation
        if src_spec.contains('+') {
            let mut combined = Vec::new();
            for part in src_spec.split('+') {
                let p = resolve_full_windows_path(part.trim(), &self.cwd);
                match self.host.fs.read_file(&p) {
                    Ok(bytes) => combined.extend_from_slice(&bytes),
                    Err(e) => {
                        io.stderr.push_str(&format!("{}\n", e));
                        self.errorlevel = 1;
                        return;
                    }
                }
            }
            if let Err(e) = self.host.fs.write_file(&dst_full, &combined) {
                io.stderr.push_str(&format!("{}\n", e));
                self.errorlevel = 1;
                return;
            }
            io.stdout.push_str("        1 file(s) copied.\n");
            self.errorlevel = 0;
            return;
        }

        let sources = if src_spec.contains('*') || src_spec.contains('?') {
            self.host.fs.glob(src_spec, &self.cwd, false)
        } else {
            vec![resolve_full_windows_path(src_spec, &self.cwd)]
        };

        let mut copied = 0usize;
        for s in sources {
            if self.host.fs.is_file(&s) {
                match self.host.fs.copy_file(&s, &dst_full) {
                    Ok(()) => copied += 1,
                    Err(e) => {
                        io.stderr.push_str(&format!("{}\n", e));
                        self.errorlevel = 1;
                        return;
                    }
                }
            }
        }
        if copied == 0 {
            io.stderr
                .push_str("The system cannot find the file specified.\n");
            self.errorlevel = 1;
        } else {
            io.stdout
                .push_str(&format!("        {} file(s) copied.\n", copied));
            self.errorlevel = 0;
        }
    }

    fn cmd_xcopy(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let mut recursive = false;
        let mut positional = Vec::new();
        for tok in toks {
            if tok.starts_with('/') {
                let u = tok.to_ascii_uppercase();
                if u == "/S" || u == "/E" {
                    recursive = true;
                }
            } else {
                positional.push(tok);
            }
        }
        if positional.len() < 2 {
            io.stderr.push_str("Invalid number of parameters\n");
            self.errorlevel = 4;
            return;
        }
        let src_full = resolve_full_windows_path(&positional[0], &self.cwd);
        let dst_full = resolve_full_windows_path(&positional[1], &self.cwd);

        if self.host.fs.is_file(&src_full) {
            if let Err(e) = self.host.fs.copy_file(&src_full, &dst_full) {
                io.stderr.push_str(&format!("{}\n", e));
                self.errorlevel = 1;
                return;
            }
            io.stdout.push_str("1 File(s) copied\n");
            self.errorlevel = 0;
            return;
        }

        if !self.host.fs.is_dir(&src_full) {
            io.stderr.push_str("File not found\n");
            self.errorlevel = 1;
            return;
        }

        self.host.fs.mkdir_all(&dst_full);
        let entries: Vec<(String, bool)> = if recursive {
            self.host
                .fs
                .list_dir_recursive(&src_full)
                .into_iter()
                .map(|(p, e)| (p, matches!(e, FsEntry::Dir(_))))
                .collect()
        } else {
            self.host
                .fs
                .list_dir(&src_full)
                .into_iter()
                .map(|(p, e)| (p, matches!(e, FsEntry::Dir(_))))
                .collect()
        };

        let src_prefix = format!("{}\\", src_full.trim_end_matches('\\'));
        let mut copied = 0usize;
        for (path, is_dir) in entries {
            let rel = path
                .get(src_prefix.len()..)
                .unwrap_or(path.rsplit('\\').next().unwrap_or(&path));
            let target = format!("{}\\{}", dst_full.trim_end_matches('\\'), rel);
            if is_dir {
                self.host.fs.mkdir_all(&target);
            } else if self.host.fs.copy_file(&path, &target).is_ok() {
                copied += 1;
            }
        }
        io.stdout.push_str(&format!("{} File(s) copied\n", copied));
        self.errorlevel = 0;
    }

    fn cmd_move(&mut self, args: &str, io: &mut ExecIo) {
        let toks: Vec<String> = tokenize_args(args)
            .into_iter()
            .filter(|t| !t.starts_with('/'))
            .collect();
        if toks.len() < 2 {
            io.stderr.push_str("The syntax of the command is incorrect.\n");
            self.errorlevel = 1;
            return;
        }
        let src = resolve_full_windows_path(&toks[0], &self.cwd);
        let mut dst = resolve_full_windows_path(&toks[1], &self.cwd);
        if self.host.fs.is_dir(&dst) {
            let name = src.rsplit('\\').next().unwrap_or("");
            dst = format!("{}\\{}", dst.trim_end_matches('\\'), name);
        }
        match self.host.fs.rename(&src, &dst) {
            Ok(()) => {
                io.stdout.push_str("        1 file(s) moved.\n");
                self.errorlevel = 0;
            }
            Err(e) => {
                io.stderr.push_str(&format!("{}\n", e));
                self.errorlevel = 1;
            }
        }
    }

    fn cmd_del(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let mut recursive = false;
        let mut targets = Vec::new();
        for tok in toks {
            if tok.starts_with('/') {
                if tok.eq_ignore_ascii_case("/s") {
                    recursive = true;
                }
            } else {
                targets.push(tok);
            }
        }
        let mut deleted = 0usize;
        for t in targets {
            let matches = if recursive {
                let pat = t.rsplit('\\').next().unwrap_or(&t);
                self.host
                    .fs
                    .list_dir_recursive(&self.cwd)
                    .into_iter()
                    .filter(|(p, e)| {
                        matches!(e, FsEntry::File(_))
                            && wildcard_match(pat, p.rsplit('\\').next().unwrap_or(p))
                    })
                    .map(|(p, _)| p)
                    .collect()
            } else if t.contains('*') || t.contains('?') {
                self.host.fs.glob(&t, &self.cwd, false)
            } else {
                vec![resolve_full_windows_path(&t, &self.cwd)]
            };
            for m in matches {
                if self.host.fs.remove_file(&m).is_ok() {
                    deleted += 1;
                }
            }
        }
        if deleted == 0 {
            io.stderr.push_str("Could Not Find File\n");
            self.errorlevel = 1;
        } else {
            self.errorlevel = 0;
        }
    }

    fn cmd_ren(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        if toks.len() < 2 {
            io.stderr.push_str("The syntax of the command is incorrect.\n");
            self.errorlevel = 1;
            return;
        }
        let src = resolve_full_windows_path(&toks[0], &self.cwd);
        let parent = match src.rfind('\\') {
            Some(pos) if pos > 2 => &src[..pos],
            Some(_) => &src[..3],
            None => &self.cwd,
        };
        let dst = format!("{}\\{}", parent.trim_end_matches('\\'), toks[1]);
        match self.host.fs.rename(&src, &dst) {
            Ok(()) => self.errorlevel = 0,
            Err(e) => {
                io.stderr.push_str(&format!("{}\n", e));
                self.errorlevel = 1;
            }
        }
    }

    fn cmd_type(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        if toks.is_empty() {
            io.stderr.push_str("The syntax of the command is incorrect.\n");
            self.errorlevel = 1;
            return;
        }
        let mut ok = true;
        for t in toks {
            let paths = if t.contains('*') || t.contains('?') {
                self.host.fs.glob(&t, &self.cwd, false)
            } else {
                vec![resolve_full_windows_path(&t, &self.cwd)]
            };
            if paths.is_empty() {
                io.stderr
                    .push_str("The system cannot find the file specified.\n");
                ok = false;
                continue;
            }
            for p in paths {
                match self.host.fs.read_file_string(&p) {
                    Ok(content) => io.stdout.push_str(&content),
                    Err(e) => {
                        io.stderr.push_str(&format!("{}\n", e));
                        ok = false;
                    }
                }
            }
        }
        self.errorlevel = if ok { 0 } else { 1 };
    }

    fn cmd_path(&mut self, args: &str, io: &mut ExecIo) {
        let t = args.trim();
        if t.is_empty() {
            let p = self.host.env.get("PATH").unwrap_or("");
            io.stdout.push_str(&format!("PATH={}\n", p));
        } else if t == ";" {
            self.host.env.remove("PATH");
        } else {
            let val = t.strip_prefix('=').unwrap_or(t).trim();
            self.host.env.set("PATH", val);
        }
        self.errorlevel = 0;
    }

    fn cmd_assoc(&mut self, args: &str, io: &mut ExecIo) {
        let t = args.trim();
        if t.is_empty() {
            for (ext, ft) in &self.host.assocs {
                io.stdout.push_str(&format!("{}={}\n", ext, ft));
            }
            self.errorlevel = 0;
        } else if let Some(eq) = t.find('=') {
            let ext = t[..eq].trim().to_ascii_lowercase();
            let ft = t[eq + 1..].trim();
            if ft.is_empty() {
                self.host.assocs.remove(&ext);
            } else {
                self.host.assocs.insert(ext.clone(), ft.to_string());
                io.stdout.push_str(&format!("{}={}\n", ext, ft));
            }
            self.errorlevel = 0;
        } else {
            let ext = t.to_ascii_lowercase();
            if let Some(ft) = self.host.assocs.get(&ext) {
                io.stdout.push_str(&format!("{}={}\n", ext, ft));
                self.errorlevel = 0;
            } else {
                io.stderr
                    .push_str(&format!("File association not found for extension {}\n", t));
                self.errorlevel = 1;
            }
        }
    }

    fn cmd_ftype(&mut self, args: &str, io: &mut ExecIo) {
        let t = args.trim();
        if t.is_empty() {
            for (ft, cmd) in &self.host.ftypes {
                io.stdout.push_str(&format!("{}={}\n", ft, cmd));
            }
            self.errorlevel = 0;
        } else if let Some(eq) = t.find('=') {
            let ft = t[..eq].trim().to_string();
            let cmd = t[eq + 1..].trim();
            if cmd.is_empty() {
                self.host.ftypes.remove(&ft);
            } else {
                self.host.ftypes.insert(ft.clone(), cmd.to_string());
                io.stdout.push_str(&format!("{}={}\n", ft, cmd));
            }
            self.errorlevel = 0;
        } else if let Some(cmd) = self.host.ftypes.get(t) {
            io.stdout.push_str(&format!("{}={}\n", t, cmd));
            self.errorlevel = 0;
        } else {
            io.stderr
                .push_str(&format!("File type '{}' not found or no open command associated with it.\n", t));
            self.errorlevel = 1;
        }
    }

    fn cmd_start(&mut self, args: &str, _io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let mut title = String::new();
        let mut cmd_parts = Vec::new();
        let mut idx = 0;
        // First quoted arg may be window title
        if args.trim_start().starts_with('"') && !toks.is_empty() {
            title = toks[0].clone();
            idx = 1;
        }
        while idx < toks.len() {
            let u = toks[idx].to_ascii_uppercase();
            if matches!(u.as_str(), "/B" | "/WAIT" | "/MIN" | "/MAX" | "/I" | "/LOW" | "/NORMAL" | "/HIGH") {
                idx += 1;
                continue;
            }
            cmd_parts.push(toks[idx].clone());
            idx += 1;
        }
        let cmd_line = cmd_parts.join(" ");
        let img = cmd_parts
            .first()
            .cloned()
            .unwrap_or_else(|| "cmd.exe".to_string());
        self.host.spawn_process(&img, &cmd_line);
        self.host.started_commands.push((title, cmd_line));
        self.errorlevel = 0;
    }

    fn cmd_find(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let mut ci = false;
        let mut invert = false;
        let mut count_only = false;
        let mut show_num = false;
        let mut positional = Vec::new();

        for tok in toks {
            if tok.starts_with('/') {
                match tok.to_ascii_uppercase().as_str() {
                    "/I" => ci = true,
                    "/V" => invert = true,
                    "/C" => count_only = true,
                    "/N" => show_num = true,
                    _ => {}
                }
            } else {
                positional.push(tok);
            }
        }
        if positional.is_empty() {
            io.stderr.push_str("FIND: Parameter format not correct\n");
            self.errorlevel = 2;
            return;
        }
        let needle = &positional[0];
        let files = &positional[1..];
        let mut any_match = false;

        let sources: Vec<(Option<String>, String)> = if files.is_empty() {
            vec![(None, io.stdin.clone())]
        } else {
            let mut v = Vec::new();
            for f in files {
                let full = resolve_full_windows_path(f, &self.cwd);
                if let Ok(content) = self.host.fs.read_file_string(&full) {
                    v.push((Some(f.clone()), content));
                }
            }
            v
        };

        for (label, content) in sources {
            let mut count = 0usize;
            if let Some(ref lbl) = label {
                if !count_only {
                    io.stdout
                        .push_str(&format!("\n---------- {}\n", lbl.to_ascii_uppercase()));
                }
            }
            for (idx, line) in content.lines().enumerate() {
                let clean = line.trim_end_matches('\r');
                let hit = if ci {
                    clean
                        .to_ascii_lowercase()
                        .contains(&needle.to_ascii_lowercase())
                } else {
                    clean.contains(needle.as_str())
                };
                let matched = if invert { !hit } else { hit };
                if matched {
                    any_match = true;
                    count += 1;
                    if !count_only {
                        if show_num {
                            io.stdout.push_str(&format!("[{}]{}\n", idx + 1, clean));
                        } else {
                            io.stdout.push_str(&format!("{}\n", clean));
                        }
                    }
                }
            }
            if count_only {
                if let Some(ref lbl) = label {
                    io.stdout.push_str(&format!(
                        "\n---------- {}: {}\n",
                        lbl.to_ascii_uppercase(),
                        count
                    ));
                } else {
                    io.stdout.push_str(&format!("{}\n", count));
                }
            }
        }
        self.errorlevel = if any_match { 0 } else { 1 };
    }

    fn cmd_findstr(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let mut ci = false;
        let mut invert = false;
        let mut show_num = false;
        let mut names_only = false;
        let mut match_start = false;
        let mut match_end = false;
        let mut literal_pat: Option<String> = None;
        let mut positional = Vec::new();

        for tok in toks {
            if let Some(flag) = tok.strip_prefix('/') {
                let u = flag.to_ascii_uppercase();
                if let Some(cval) = flag.strip_prefix("C:").or_else(|| flag.strip_prefix("c:")) {
                    literal_pat = Some(cval.to_string());
                } else {
                    for ch in u.chars() {
                        match ch {
                            'I' => ci = true,
                            'V' => invert = true,
                            'N' => show_num = true,
                            'M' => names_only = true,
                            'B' => match_start = true,
                            'E' => match_end = true,
                            _ => {}
                        }
                    }
                }
            } else {
                positional.push(tok);
            }
        }

        let (patterns, files): (Vec<String>, Vec<String>) = if let Some(lp) = literal_pat {
            (vec![lp], positional)
        } else if !positional.is_empty() {
            let pats = positional[0]
                .split_whitespace()
                .map(|s| s.to_string())
                .collect();
            (pats, positional[1..].to_vec())
        } else {
            io.stderr.push_str("FINDSTR: Bad command line\n");
            self.errorlevel = 2;
            return;
        };

        let multi_file = files.len() > 1;
        let sources: Vec<(Option<String>, String)> = if files.is_empty() {
            vec![(None, io.stdin.clone())]
        } else {
            let mut v = Vec::new();
            for f in &files {
                let expanded = if f.contains('*') || f.contains('?') {
                    self.host.fs.glob(f, &self.cwd, false)
                } else {
                    vec![resolve_full_windows_path(f, &self.cwd)]
                };
                for p in expanded {
                    if let Ok(content) = self.host.fs.read_file_string(&p) {
                        let display = p.rsplit('\\').next().unwrap_or(&p).to_string();
                        v.push((Some(display), content));
                    }
                }
            }
            v
        };

        let mut any_match = false;
        for (label, content) in sources {
            let mut file_hit = false;
            for (idx, line) in content.lines().enumerate() {
                let clean = line.trim_end_matches('\r');
                let hit = patterns.iter().any(|pat| {
                    findstr_line_matches(clean, pat, ci, match_start, match_end)
                });
                let matched = if invert { !hit } else { hit };
                if matched {
                    any_match = true;
                    file_hit = true;
                    if names_only {
                        break;
                    }
                    let mut out_line = String::new();
                    if multi_file {
                        if let Some(ref lbl) = label {
                            out_line.push_str(lbl);
                            out_line.push(':');
                        }
                    }
                    if show_num {
                        out_line.push_str(&format!("{}:", idx + 1));
                    }
                    out_line.push_str(clean);
                    out_line.push('\n');
                    io.stdout.push_str(&out_line);
                }
            }
            if names_only && file_hit {
                if let Some(lbl) = label {
                    io.stdout.push_str(&format!("{}\n", lbl));
                }
            }
        }
        self.errorlevel = if any_match { 0 } else { 1 };
    }

    fn cmd_where(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let mut quiet = false;
        let mut targets = Vec::new();
        for tok in toks {
            if tok.eq_ignore_ascii_case("/q") {
                quiet = true;
            } else if !tok.starts_with('/') {
                targets.push(tok);
            }
        }
        let mut found_any = false;
        for t in targets {
            if let Some(path) = self.resolve_executable(&t) {
                found_any = true;
                if !quiet {
                    io.stdout.push_str(&format!("{}\n", path));
                }
            }
        }
        if !found_any && !quiet {
            io.stderr
                .push_str("INFO: Could not find files for the given pattern(s).\n");
        }
        self.errorlevel = if found_any { 0 } else { 1 };
    }

    fn cmd_whoami(&mut self, args: &str, io: &mut ExecIo) {
        let domain = self
            .host
            .env
            .get("USERDOMAIN")
            .unwrap_or("VIBEOS")
            .to_string();
        let user = self
            .host
            .env
            .get("USERNAME")
            .unwrap_or("User")
            .to_string();
        let upper = args.trim().to_ascii_uppercase();

        let (sid_str, groups, privileges) = if let Some(sess) = self.host.multi_user.active_session()
        {
            if sess.token.username.eq_ignore_ascii_case(&user) {
                (
                    sess.token.user_sid.as_str().to_string(),
                    sess.token.groups.clone(),
                    sess.token.privileges.clone(),
                )
            } else if let Some(acct) = self.host.multi_user.sam.get_user(&user) {
                let tok = crate::multi_user::AccessToken::create_for_account(
                    acct,
                    &self.host.multi_user.sam,
                    1,
                    self.host.multi_user.uac_enabled,
                    0,
                );
                (tok.user_sid.as_str().to_string(), tok.groups, tok.privileges)
            } else {
                (
                    format!("{}-1001", crate::multi_user::MACHINE_SID),
                    Vec::new(),
                    Vec::new(),
                )
            }
        } else {
            (
                format!("{}-1001", crate::multi_user::MACHINE_SID),
                Vec::new(),
                Vec::new(),
            )
        };

        let show_all = upper.contains("/ALL");
        let show_user = show_all || upper.contains("/USER");
        let show_groups = show_all || upper.contains("/GROUPS");
        let show_priv = show_all || upper.contains("/PRIV");

        if !show_user && !show_groups && !show_priv {
            io.stdout.push_str(&format!(
                "{}\\{}\n",
                domain.to_ascii_lowercase(),
                user
            ));
            self.errorlevel = 0;
            return;
        }

        if show_user {
            io.stdout.push_str(&format!(
                "USER INFORMATION\n----------------\n\nUser Name      SID\n============== ============================================\n{}\\{} {}\n",
                domain.to_ascii_lowercase(),
                user,
                sid_str
            ));
        }
        if show_groups {
            if show_user {
                io.stdout.push('\n');
            }
            io.stdout.push_str(
                "GROUP INFORMATION\n-----------------\n\nGroup Name                             Type             SID          Attributes\n====================================== ================ ============ ==================================================\n",
            );
            for grp in &groups {
                let gtype = if grp.name.starts_with("BUILTIN\\") {
                    "Alias"
                } else {
                    "Well-known group"
                };
                let attrs = if grp.use_for_deny_only {
                    "Group used for deny only"
                } else if grp.enabled {
                    "Mandatory group, Enabled by default, Enabled group"
                } else {
                    "Disabled group"
                };
                io.stdout.push_str(&format!(
                    "{:<38} {:<16} {:<12} {}\n",
                    grp.name,
                    gtype,
                    grp.sid.as_str(),
                    attrs
                ));
            }
        }
        if show_priv {
            if show_user || show_groups {
                io.stdout.push('\n');
            }
            io.stdout.push_str(
                "PRIVILEGES INFORMATION\n----------------------\n\nPrivilege Name                State\n============================= ========\n",
            );
            for p in &privileges {
                io.stdout.push_str(&format!(
                    "{:<29} {}\n",
                    p.privilege.as_str(),
                    if p.enabled { "Enabled" } else { "Disabled" }
                ));
            }
        }
        self.errorlevel = 0;
    }

    fn cmd_net(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        if toks.is_empty() {
            io.stdout.push_str("The syntax of this command is:\n\nNET [ USER | LOCALGROUP ]\n");
            self.errorlevel = 1;
            return;
        }
        match toks[0].to_ascii_lowercase().as_str() {
            "user" => self.cmd_net_user(&toks[1..], io),
            "localgroup" => self.cmd_net_localgroup(&toks[1..], io),
            other => {
                io.stderr
                    .push_str(&format!("NET subcommand '{}' is not supported.\n", other));
                self.errorlevel = 1;
            }
        }
    }

    fn cmd_net_user(&mut self, args: &[String], io: &mut ExecIo) {
        if args.is_empty() {
            let computer = self.host.multi_user.sam.computer_name.clone();
            io.stdout.push_str(&format!(
                "\nUser accounts for \\\\{}\n\n-------------------------------------------------------------------------------\n",
                computer
            ));
            let users: Vec<String> = self
                .host
                .multi_user
                .sam
                .list_local_users()
                .into_iter()
                .map(|u| u.username.clone())
                .collect();
            for chunk in users.chunks(3) {
                for name in chunk {
                    io.stdout.push_str(&format!("{:<25}", name));
                }
                io.stdout.push('\n');
            }
            io.stdout.push_str("The command completed successfully.\n");
            self.errorlevel = 0;
            return;
        }

        let username = unquote(&args[0]);
        let has_add = args.iter().any(|a| a.eq_ignore_ascii_case("/add"));
        let has_delete = args.iter().any(|a| a.eq_ignore_ascii_case("/delete"));
        let active_flag = args.iter().find_map(|a| {
            let lower = a.to_ascii_lowercase();
            lower.strip_prefix("/active:").map(str::to_string)
        });

        if has_add {
            let password = args
                .get(1)
                .filter(|a| !a.starts_with('/'))
                .map(|s| unquote(s))
                .unwrap_or_default();
            match self
                .host
                .multi_user
                .sam
                .create_user(&username, &password, &username, false)
            {
                Ok(_) => {
                    io.stdout.push_str("The command completed successfully.\n");
                    self.errorlevel = 0;
                }
                Err(e) => {
                    io.stderr.push_str(&format!("{}\n", e));
                    self.errorlevel = 2;
                }
            }
            return;
        }

        if has_delete {
            match self.host.multi_user.sam.delete_user(&username) {
                Ok(()) => {
                    io.stdout.push_str("The command completed successfully.\n");
                    self.errorlevel = 0;
                }
                Err(e) => {
                    io.stderr.push_str(&format!("{}\n", e));
                    self.errorlevel = 2;
                }
            }
            return;
        }

        if let Some(val) = active_flag {
            let enabled = val.eq_ignore_ascii_case("yes");
            match self.host.multi_user.sam.set_enabled(&username, enabled) {
                Ok(()) => {
                    io.stdout.push_str("The command completed successfully.\n");
                    self.errorlevel = 0;
                }
                Err(e) => {
                    io.stderr.push_str(&format!("{}\n", e));
                    self.errorlevel = 2;
                }
            }
            return;
        }

        if let Some(acct) = self.host.multi_user.sam.get_user(&username) {
            let groups: Vec<String> = self
                .host
                .multi_user
                .sam
                .groups_for_sid(&acct.sid)
                .into_iter()
                .map(|g| format!("*{}", g.name))
                .collect();
            io.stdout.push_str(&format!(
                "User name                    {}\n\
                 Full Name                    {}\n\
                 Comment                      {}\n\
                 Account active               {}\n\
                 Local Group Memberships      {}\n\
                 The command completed successfully.\n",
                acct.username,
                acct.full_name,
                acct.comment,
                if acct.enabled { "Yes" } else { "No" },
                groups.join(" ")
            ));
            self.errorlevel = 0;
        } else {
            io.stderr
                .push_str(&format!("The user name '{}' could not be found.\n", username));
            self.errorlevel = 2;
        }
    }

    fn cmd_net_localgroup(&mut self, args: &[String], io: &mut ExecIo) {
        if args.is_empty() {
            let computer = self.host.multi_user.sam.computer_name.clone();
            io.stdout.push_str(&format!(
                "\nAliases for \\\\{}\n\n-------------------------------------------------------------------------------\n",
                computer
            ));
            for grp in self.host.multi_user.sam.list_groups() {
                io.stdout.push_str(&format!("*{}\n", grp.name));
            }
            io.stdout.push_str("The command completed successfully.\n");
            self.errorlevel = 0;
            return;
        }

        let group_name = unquote(&args[0]);
        let has_add = args.iter().any(|a| a.eq_ignore_ascii_case("/add"));
        let has_delete = args.iter().any(|a| a.eq_ignore_ascii_case("/delete"));

        if (has_add || has_delete) && args.len() >= 2 {
            let member = unquote(&args[1]);
            let res = if has_add {
                self.host.multi_user.sam.add_to_group(&member, &group_name)
            } else {
                self.host
                    .multi_user
                    .sam
                    .remove_from_group(&member, &group_name)
            };
            match res {
                Ok(()) => {
                    io.stdout.push_str("The command completed successfully.\n");
                    self.errorlevel = 0;
                }
                Err(e) => {
                    io.stderr.push_str(&format!("{}\n", e));
                    self.errorlevel = 2;
                }
            }
            return;
        }

        if let Some(grp) = self.host.multi_user.sam.get_group(&group_name) {
            io.stdout.push_str(&format!(
                "Alias name     {}\nComment        {}\n\nMembers\n\n-------------------------------------------------------------------------------\n",
                grp.name, grp.description
            ));
            for sid in &grp.members {
                if let Some(u) = self.host.multi_user.sam.get_user_by_sid(sid) {
                    io.stdout.push_str(&format!("{}\n", u.username));
                }
            }
            io.stdout.push_str("The command completed successfully.\n");
            self.errorlevel = 0;
        } else {
            io.stderr
                .push_str(&format!("The local group '{}' does not exist.\n", group_name));
            self.errorlevel = 2;
        }
    }

    fn cmd_quser(&mut self, io: &mut ExecIo) {
        let active_id = self.host.multi_user.active_console_session_id();
        io.stdout.push_str(
            " USERNAME              SESSIONNAME        ID  STATE   IDLE TIME  LOGON TIME\n",
        );
        for s in self.host.multi_user.wts_enumerate_sessions() {
            if s.session_id == 0 {
                continue;
            }
            let prefix = if active_id == Some(s.session_id) {
                ">"
            } else {
                " "
            };
            io.stdout.push_str(&format!(
                "{}{:<21} {:<18} {:<3} {:<7} {:<10} {}\n",
                prefix,
                s.username.to_ascii_lowercase(),
                s.win_station_name.to_ascii_lowercase(),
                s.session_id,
                s.state.as_str(),
                "none",
                "12/12/2026 12:00 PM"
            ));
        }
        self.errorlevel = 0;
    }

    fn cmd_query_session(&mut self, io: &mut ExecIo) {
        let active_id = self.host.multi_user.active_console_session_id();
        io.stdout.push_str(
            " SESSIONNAME       USERNAME                 ID  STATE   TYPE        DEVICE\n",
        );
        for s in self.host.multi_user.wts_enumerate_sessions() {
            let prefix = if active_id == Some(s.session_id) {
                ">"
            } else {
                " "
            };
            io.stdout.push_str(&format!(
                "{}{:<17} {:<24} {:<3} {:<7} {:<11}\n",
                prefix,
                s.win_station_name.to_ascii_lowercase(),
                s.username.to_ascii_lowercase(),
                s.session_id,
                s.state.as_str(),
                if s.session_id == 0 { "" } else { "wdcon" }
            ));
        }
        self.errorlevel = 0;
    }

    fn cmd_query(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        match toks.first().map(|s| s.to_ascii_lowercase()).as_deref() {
            Some("user") => self.cmd_quser(io),
            Some("session") => self.cmd_query_session(io),
            _ => {
                io.stderr
                    .push_str("Usage: QUERY { SESSION | USER }\n");
                self.errorlevel = 1;
            }
        }
    }

    fn cmd_systeminfo(&mut self, io: &mut ExecIo) {
        let host = self.host.env.get("COMPUTERNAME").unwrap_or("VIBEOS");
        io.stdout.push_str(&format!(
            "Host Name:                 {}\n\
             OS Name:                   Microsoft Windows 10 Pro\n\
             OS Version:                10.0.19045 N/A Build 19045\n\
             OS Manufacturer:           Microsoft Corporation\n\
             System Type:               x64-based PC\n\
             Windows Directory:         C:\\Windows\n\
             System Directory:          C:\\Windows\\system32\n",
            host
        ));
        self.errorlevel = 0;
    }

    fn cmd_tasklist(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let mut csv = false;
        let mut no_header = false;
        let mut i = 0;
        while i < toks.len() {
            let u = toks[i].to_ascii_uppercase();
            if u == "/NH" {
                no_header = true;
            } else if u == "/FO" && i + 1 < toks.len() {
                i += 1;
                if toks[i].eq_ignore_ascii_case("CSV") {
                    csv = true;
                }
            }
            i += 1;
        }
        if csv {
            if !no_header {
                io.stdout.push_str(
                    "\"Image Name\",\"PID\",\"Session Name\",\"Session#\",\"Mem Usage\"\n",
                );
            }
            for p in &self.host.processes {
                io.stdout.push_str(&format!(
                    "\"{}\",\"{}\",\"{}\",\"{}\",\"{} K\"\n",
                    p.image_name, p.pid, p.session_name, p.session_num, p.mem_kb
                ));
            }
        } else {
            if !no_header {
                io.stdout.push_str(
                    "\nImage Name                     PID Session Name        Session#    Mem Usage\n\
                     ========================= ======== ================ =========== ============\n",
                );
            }
            for p in &self.host.processes {
                io.stdout.push_str(&format!(
                    "{:<25} {:>8} {:<16} {:>11} {:>10} K\n",
                    p.image_name, p.pid, p.session_name, p.session_num, p.mem_kb
                ));
            }
        }
        self.errorlevel = 0;
    }

    fn cmd_taskkill(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        let mut target_pid: Option<u32> = None;
        let mut target_im: Option<String> = None;
        let mut i = 0;
        while i < toks.len() {
            let u = toks[i].to_ascii_uppercase();
            if u == "/PID" && i + 1 < toks.len() {
                i += 1;
                target_pid = toks[i].parse::<u32>().ok();
            } else if u == "/IM" && i + 1 < toks.len() {
                i += 1;
                target_im = Some(toks[i].clone());
            }
            i += 1;
        }

        let before = self.host.processes.len();
        let mut killed = Vec::new();
        self.host.processes.retain(|p| {
            let match_pid = target_pid == Some(p.pid);
            let match_im = target_im
                .as_ref()
                .map(|im| wildcard_match(im, &p.image_name))
                .unwrap_or(false);
            if match_pid || match_im {
                killed.push((p.image_name.clone(), p.pid));
                false
            } else {
                true
            }
        });

        if self.host.processes.len() < before {
            for (name, pid) in killed {
                io.stdout.push_str(&format!(
                    "SUCCESS: The process \"{}\" with PID {} has been terminated.\n",
                    name, pid
                ));
            }
            self.errorlevel = 0;
        } else {
            io.stderr.push_str("ERROR: The process was not found.\n");
            self.errorlevel = 128;
        }
    }

    fn cmd_reg(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        if toks.len() < 2 {
            io.stderr.push_str("ERROR: Invalid syntax.\n");
            self.errorlevel = 1;
            return;
        }
        let sub = toks[0].to_ascii_uppercase();
        let key = &toks[1];

        let mut value_name: Option<String> = None;
        let mut value_type = "REG_SZ".to_string();
        let mut data = String::new();
        let mut i = 2;
        while i < toks.len() {
            let u = toks[i].to_ascii_uppercase();
            match u.as_str() {
                "/V" if i + 1 < toks.len() => {
                    i += 1;
                    value_name = Some(toks[i].clone());
                }
                "/VE" => {
                    value_name = Some("(Default)".to_string());
                }
                "/T" if i + 1 < toks.len() => {
                    i += 1;
                    value_type = toks[i].clone();
                }
                "/D" if i + 1 < toks.len() => {
                    i += 1;
                    data = toks[i].clone();
                }
                "/F" | "/S" | "/VA" => {}
                _ => {}
            }
            i += 1;
        }

        match sub.as_str() {
            "QUERY" => {
                let norm = VirtualRegistry::normalize_key(key);
                if let Some(ref vn) = value_name {
                    if let Some(rv) = self.host.registry.query_value(key, vn) {
                        io.stdout.push_str(&format!(
                            "\n{}\n    {}    {}    {}\n",
                            norm, rv.name, rv.value_type, rv.data
                        ));
                        self.errorlevel = 0;
                    } else {
                        io.stderr.push_str(
                            "ERROR: The system was unable to find the specified registry key or value.\n",
                        );
                        self.errorlevel = 1;
                    }
                } else if let Some(vals) = self.host.registry.query_key(key) {
                    io.stdout.push_str(&format!("\n{}\n", norm));
                    for rv in vals.values() {
                        io.stdout.push_str(&format!(
                            "    {}    {}    {}\n",
                            rv.name, rv.value_type, rv.data
                        ));
                    }
                    for sk in self.host.registry.subkeys(key) {
                        io.stdout.push_str(&format!("\n{}\n", sk));
                    }
                    self.errorlevel = 0;
                } else {
                    io.stderr.push_str(
                        "ERROR: The system was unable to find the specified registry key or value.\n",
                    );
                    self.errorlevel = 1;
                }
            }
            "ADD" => {
                if let Some(vn) = value_name {
                    self.host
                        .registry
                        .add_value(key, &vn, &value_type, &data);
                } else {
                    self.host.registry.add_key(key);
                }
                io.stdout
                    .push_str("The operation completed successfully.\n");
                self.errorlevel = 0;
            }
            "DELETE" => {
                let ok = if let Some(ref vn) = value_name {
                    self.host.registry.delete_value(key, vn)
                } else {
                    self.host.registry.delete_key(key)
                };
                if ok {
                    io.stdout
                        .push_str("The operation completed successfully.\n");
                    self.errorlevel = 0;
                } else {
                    io.stderr.push_str(
                        "ERROR: The system was unable to find the specified registry key or value.\n",
                    );
                    self.errorlevel = 1;
                }
            }
            _ => {
                io.stderr
                    .push_str(&format!("ERROR: Invalid REG command '{}'.\n", sub));
                self.errorlevel = 1;
            }
        }
    }

    fn cmd_sc(&mut self, args: &str, io: &mut ExecIo) {
        let toks = tokenize_args(args);
        if toks.is_empty() {
            io.stderr.push_str("DESCRIPTION: SC communicates with the Service Controller.\n");
            self.errorlevel = 1;
            return;
        }
        let sub = toks[0].to_ascii_uppercase();
        let svc_name = toks.get(1).cloned().unwrap_or_default();

        match sub.as_str() {
            "QUERY" => {
                if svc_name.is_empty() {
                    for svc in self.host.services.values() {
                        format_sc_service(svc, &mut io.stdout);
                    }
                    self.errorlevel = 0;
                } else if let Some(svc) = self.host.services.get(&svc_name.to_ascii_lowercase()) {
                    format_sc_service(svc, &mut io.stdout);
                    self.errorlevel = 0;
                } else {
                    io.stderr.push_str(
                        "[SC] EnumQueryServicesStatus:OpenService FAILED 1060:\nThe specified service does not exist as an installed service.\n",
                    );
                    self.errorlevel = 1060;
                }
            }
            "START" => {
                if let Some(svc) = self
                    .host
                    .services
                    .get_mut(&svc_name.to_ascii_lowercase())
                {
                    svc.running = true;
                    format_sc_service(svc, &mut io.stdout);
                    self.errorlevel = 0;
                } else {
                    io.stderr.push_str(
                        "[SC] StartService:OpenService FAILED 1060:\nThe specified service does not exist.\n",
                    );
                    self.errorlevel = 1060;
                }
            }
            "STOP" => {
                if let Some(svc) = self
                    .host
                    .services
                    .get_mut(&svc_name.to_ascii_lowercase())
                {
                    svc.running = false;
                    format_sc_service(svc, &mut io.stdout);
                    self.errorlevel = 0;
                } else {
                    io.stderr.push_str(
                        "[SC] ControlService:OpenService FAILED 1060:\nThe specified service does not exist.\n",
                    );
                    self.errorlevel = 1060;
                }
            }
            _ => {
                io.stderr
                    .push_str(&format!("[SC] Unrecognized command: {}\n", sub));
                self.errorlevel = 1;
            }
        }
    }

    fn cmd_ipconfig(&mut self, args: &str, io: &mut ExecIo) {
        let all = args.to_ascii_uppercase().contains("/ALL");
        io.stdout.push_str("\nWindows IP Configuration\n\n");
        if all {
            let host = self.host.env.get("COMPUTERNAME").unwrap_or("VIBEOS");
            io.stdout.push_str(&format!(
                "   Host Name . . . . . . . . . . . . : {}\n\
                    Node Type . . . . . . . . . . . . : Hybrid\n\
                    IP Routing Enabled. . . . . . . . : No\n\n",
                host
            ));
        }
        io.stdout.push_str(
            "Ethernet adapter Ethernet:\n\n\
             \x20  Connection-specific DNS Suffix  . : local\n\
             \x20  IPv4 Address. . . . . . . . . . . : 10.0.2.15\n\
             \x20  Subnet Mask . . . . . . . . . . . : 255.255.255.0\n\
             \x20  Default Gateway . . . . . . . . . : 10.0.2.2\n",
        );
        self.errorlevel = 0;
    }

    fn cmd_netstat(&mut self, args: &str, io: &mut ExecIo) {
        let show_pid = args.to_ascii_lowercase().contains('o');
        io.stdout.push_str("\nActive Connections\n\n");
        if show_pid {
            io.stdout.push_str(
                "  Proto  Local Address          Foreign Address        State           PID\n",
            );
            for s in &self.host.sockets {
                io.stdout.push_str(&format!(
                    "  {:<6} {:<22} {:<22} {:<15} {}\n",
                    s.proto, s.local_addr, s.foreign_addr, s.state, s.pid
                ));
            }
        } else {
            io.stdout.push_str(
                "  Proto  Local Address          Foreign Address        State\n",
            );
            for s in &self.host.sockets {
                io.stdout.push_str(&format!(
                    "  {:<6} {:<22} {:<22} {}\n",
                    s.proto, s.local_addr, s.foreign_addr, s.state
                ));
            }
        }
        self.errorlevel = 0;
    }

    fn resolve_executable(&self, name: &str) -> Option<String> {
        let exts: Vec<String> = self
            .host
            .env
            .get("PATHEXT")
            .unwrap_or(".COM;.EXE;.BAT;.CMD")
            .split(';')
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .collect();

        // Direct path or cwd
        let direct = resolve_full_windows_path(name, &self.cwd);
        if self.host.fs.is_file(&direct) {
            return self.host.fs.display_path(&direct);
        }
        for ext in &exts {
            let cand = format!("{}{}", direct, ext);
            if self.host.fs.is_file(&cand) {
                return self.host.fs.display_path(&cand);
            }
        }

        // Search PATH
        if !name.contains('\\') && !name.contains('/') && !name.contains(':') {
            let path_env = self.host.env.get("PATH").unwrap_or("");
            for dir in path_env.split(';') {
                if dir.trim().is_empty() {
                    continue;
                }
                let base = resolve_full_windows_path(name, dir.trim());
                if self.host.fs.is_file(&base) {
                    return self.host.fs.display_path(&base);
                }
                for ext in &exts {
                    let cand = format!("{}{}", base, ext);
                    if self.host.fs.is_file(&cand) {
                        return self.host.fs.display_path(&cand);
                    }
                }
            }
        }
        None
    }
}

// ============================================================================
// Internal Helpers
// ============================================================================

fn format_sc_service(svc: &VirtualService, out: &mut String) {
    let (state_num, state_str) = if svc.running {
        (4, "RUNNING")
    } else {
        (1, "STOPPED")
    };
    out.push_str(&format!(
        "\nSERVICE_NAME: {}\n\
         DISPLAY_NAME: {}\n\
         \x20       TYPE               : 10  WIN32_OWN_PROCESS\n\
         \x20       STATE              : {}  {}\n\
         \x20       START_TYPE         : {}\n",
        svc.name, svc.display_name, state_num, state_str, svc.start_type
    ));
}

fn split_command_and_args(line: &str) -> (&str, &str) {
    let trimmed = line.trim_start();
    let bytes = trimmed.as_bytes();
    let mut in_quotes = false;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes && b.is_ascii_whitespace() {
            let cmd = &trimmed[..i];
            // Preserve leading single space separation semantics for ECHO
            let mut j = i;
            if j < bytes.len() && (bytes[j] == b' ' || bytes[j] == b'\t') {
                j += 1;
            }
            return (cmd, &trimmed[j..]);
        }
        i += 1;
    }
    (trimmed, "")
}

fn split_first_token_preserve_rest(s: &str) -> Option<(String, &str)> {
    let trimmed = s.trim_start();
    if trimmed.is_empty() {
        return None;
    }
    let bytes = trimmed.as_bytes();
    let mut in_quotes = false;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes && b.is_ascii_whitespace() {
            return Some((trimmed[..i].to_string(), &trimmed[i..]));
        }
        i += 1;
    }
    Some((trimmed.to_string(), ""))
}

fn parse_cmd_int(s: &str) -> Result<i64, std::num::ParseIntError> {
    let t = s.trim();
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        i64::from_str_radix(hex, 16)
    } else {
        t.parse::<i64>()
    }
}

fn restore_for_var(map: &mut BTreeMap<char, String>, var: char, prev: Option<String>) {
    match prev {
        Some(v) => {
            map.insert(var, v);
        }
        None => {
            map.remove(&var);
        }
    }
}

fn split_for_set_items(set_str: &str) -> Vec<String> {
    let mut items = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    for ch in set_str.chars() {
        if ch == '"' {
            in_quotes = !in_quotes;
            cur.push(ch);
        } else if !in_quotes && matches!(ch, ' ' | '\t' | ',' | ';' | '=') {
            if !cur.is_empty() {
                items.push(unquote(&cur));
                cur.clear();
            }
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        items.push(unquote(&cur));
    }
    items
}

struct ForFOptions {
    eol: Option<char>,
    skip: usize,
    delims: String,
    tokens: Vec<TokenSpec>,
    usebackq: bool,
}

#[derive(Debug, Clone, Copy)]
enum TokenSpec {
    Index(usize), // 1-based
    Rest,         // '*'
}

fn parse_for_f_options(opts: &str) -> ForFOptions {
    let mut res = ForFOptions {
        eol: Some(';'),
        skip: 0,
        delims: " \t".to_string(),
        tokens: vec![TokenSpec::Index(1)],
        usebackq: false,
    };

    // Parse options; note `delims=` can contain spaces and usually appears last.
    let mut rest = opts.trim();
    while !rest.is_empty() {
        let lower = rest.to_ascii_lowercase();
        if lower.starts_with("usebackq") {
            res.usebackq = true;
            rest = rest[8..].trim_start();
        } else if lower.starts_with("eol=") {
            let after = &rest[4..];
            if let Some(ch) = after.chars().next() {
                res.eol = Some(ch);
                rest = after[ch.len_utf8()..].trim_start();
            } else {
                res.eol = None;
                break;
            }
        } else if lower.starts_with("skip=") {
            let after = &rest[5..];
            let end = after.find(char::is_whitespace).unwrap_or(after.len());
            if let Ok(n) = after[..end].parse::<usize>() {
                res.skip = n;
            }
            rest = after[end..].trim_start();
        } else if lower.starts_with("tokens=") {
            let after = &rest[7..];
            let end = after.find(char::is_whitespace).unwrap_or(after.len());
            let spec = &after[..end];
            res.tokens = parse_token_spec(spec);
            rest = after[end..].trim_start();
        } else if lower.starts_with("delims=") {
            let after = &rest[7..];
            // Find next known keyword if any, else consume to end
            let mut end = after.len();
            for kw in [" eol=", " skip=", " tokens=", " usebackq"] {
                if let Some(pos) = after.to_ascii_lowercase().find(kw) {
                    end = end.min(pos);
                }
            }
            res.delims = after[..end].to_string();
            rest = after[end..].trim_start();
        } else {
            // Skip unknown token
            let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
            rest = rest[end..].trim_start();
        }
    }

    res
}

fn parse_token_spec(spec: &str) -> Vec<TokenSpec> {
    let mut out = Vec::new();
    for part in spec.split(',') {
        let p = part.trim();
        if p == "*" {
            out.push(TokenSpec::Rest);
        } else if let Some(dash) = p.find('-') {
            let a = p[..dash].parse::<usize>().unwrap_or(1);
            let b = p[dash + 1..].parse::<usize>().unwrap_or(a);
            for k in a..=b {
                out.push(TokenSpec::Index(k));
            }
        } else if let Some(prefix) = p.strip_suffix('*') {
            if let Ok(n) = prefix.parse::<usize>() {
                out.push(TokenSpec::Index(n));
            }
            out.push(TokenSpec::Rest);
        } else if let Ok(n) = p.parse::<usize>() {
            out.push(TokenSpec::Index(n));
        }
    }
    if out.is_empty() {
        out.push(TokenSpec::Index(1));
    }
    out
}

fn extract_for_f_tokens(line: &str, opts: &ForFOptions) -> Vec<String> {
    if opts.delims.is_empty() {
        return vec![line.to_string()];
    }

    let is_delim = |c: char| opts.delims.contains(c);

    // Split into (start_byte, end_byte) spans of non-delim tokens
    let mut spans: Vec<(usize, usize)> = Vec::new();
    let mut in_tok = false;
    let mut tok_start = 0;
    for (idx, ch) in line.char_indices() {
        if is_delim(ch) {
            if in_tok {
                spans.push((tok_start, idx));
                in_tok = false;
            }
        } else if !in_tok {
            tok_start = idx;
            in_tok = true;
        }
    }
    if in_tok {
        spans.push((tok_start, line.len()));
    }
    if spans.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::new();
    let mut last_idx = 0usize;
    for spec in &opts.tokens {
        match *spec {
            TokenSpec::Index(one_based) => {
                if one_based > 0 && one_based <= spans.len() {
                    let (s, e) = spans[one_based - 1];
                    out.push(line[s..e].to_string());
                    last_idx = one_based;
                } else {
                    out.push(String::new());
                }
            }
            TokenSpec::Rest => {
                if last_idx < spans.len() {
                    let (s, _) = spans[last_idx];
                    out.push(line[s..].to_string());
                } else {
                    out.push(String::new());
                }
            }
        }
    }
    out
}

fn findstr_line_matches(
    line: &str,
    pat: &str,
    ci: bool,
    match_start: bool,
    match_end: bool,
) -> bool {
    let (h, n) = if ci {
        (line.to_ascii_lowercase(), pat.to_ascii_lowercase())
    } else {
        (line.to_string(), pat.to_string())
    };
    if match_start && match_end {
        h == n
    } else if match_start {
        h.starts_with(&n)
    } else if match_end {
        h.ends_with(&n)
    } else {
        h.contains(&n)
    }
}
