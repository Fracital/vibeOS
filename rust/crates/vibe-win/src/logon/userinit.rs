//! `userinit.exe`: Interactive User Session Initializer.
//!
//! Mounts the user's `HKCU` registry hive (`NTUSER.DAT`), expands `%PATH%` and
//! user environment variables, applies desktop preferences (wallpaper, DPI,
//! theme) and mapped network drives, collects and executes `HKLM`/`HKCU` `Run`,
//! `RunOnce`, and `Startup` entries in parallel batches (filtering known boot
//! bloat), and launches the era shell (`explorer.exe` or `progman.exe`).

use std::collections::{BTreeMap, BTreeSet};

use super::LogonEra;
use super::logon_ui::LogonOutcome;

/// Known slow or unnecessary startup entries filtered out by default to keep boot fast.
pub const DEFAULT_BOOT_BLOAT_BLOCKLIST: &[&str] = &[
    "OneDriveSetup",
    "OneDrive",
    "MicrosoftEdgeAutoLaunch",
    "SecurityHealth",
    "TeamsMachineInstaller",
    "ms-teams",
    "Cortana",
    "YourPhone",
    "PhoneExperienceHost",
    "Skype",
    "AdobeARM",
    "iTunesHelper",
    "SpotifyWebHelper",
    "CCXProcess",
];

/// Returns `true` if a startup entry's name or command matches a known boot bloat item.
pub fn is_known_boot_bloat(name: &str, command: &str) -> bool {
    let name_lower = name.to_ascii_lowercase();
    let cmd_lower = command.to_ascii_lowercase();
    DEFAULT_BOOT_BLOAT_BLOCKLIST.iter().any(|pattern| {
        let p = pattern.to_ascii_lowercase();
        name_lower.contains(&p) || cmd_lower.contains(&p)
    })
}

/// Origin registry key or folder for a startup item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum StartupSource {
    HklmRunOnce,
    HkcuRunOnce,
    ActiveSetup,
    HklmRun,
    HkcuRun,
    CommonStartupFolder,
    UserStartupFolder,
}

impl StartupSource {
    /// Parallel startup batch index: RunOnce and ActiveSetup run in stage 0, Run keys in stage 1,
    /// and Startup folder shortcuts in stage 2.
    pub const fn wave_index(self) -> u8 {
        match self {
            Self::HklmRunOnce | Self::HkcuRunOnce | Self::ActiveSetup => 0,
            Self::HklmRun | Self::HkcuRun => 1,
            Self::CommonStartupFolder | Self::UserStartupFolder => 2,
        }
    }

    pub const fn is_run_once(self) -> bool {
        matches!(self, Self::HklmRunOnce | Self::HkcuRunOnce)
    }
}

/// A single startup command collected from registry `Run`/`RunOnce` or Startup folders.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartupEntry {
    pub name: String,
    pub command: String,
    pub source: StartupSource,
    pub enabled: bool,
}

impl StartupEntry {
    pub fn new(
        name: impl Into<String>,
        command: impl Into<String>,
        source: StartupSource,
    ) -> Self {
        Self {
            name: name.into(),
            command: command.into(),
            source,
            enabled: true,
        }
    }
}

/// Execution outcome of an individual startup entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartupExecutionStatus {
    Launched { pid: u32, expanded_command: String },
    SkippedBloat { reason: String },
    SkippedDisabled,
}

/// A batch of startup entries launched concurrently in the same dependency wave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartupBatch {
    pub wave: u8,
    pub launched: Vec<(String, u32, String)>,
}

/// Persistent network drive mapping restored during `userinit.exe` initialization.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MappedNetworkDrive {
    pub letter: char,
    pub unc_path: String,
    pub persistent: bool,
    pub reconnect_at_logon: bool,
}

/// Connection result for a mapped network drive.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MappedDriveStatus {
    Connected,
    Deferred,
    SkippedNonPersistent,
}

/// Mounted `HKCU` user registry hive (`NTUSER.DAT`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HkcuHiveState {
    pub mounted: bool,
    pub hive_path: String,
    pub user_sid: String,
    pub loaded_subkeys: Vec<String>,
}

/// User profile preferences applied by `userinit.exe` before shell launch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserProfileConfig {
    pub wallpaper_path: String,
    pub dpi_scale: u16,
    pub theme_name: String,
    pub cursor_scheme: String,
    pub extra_user_path: Vec<String>,
    pub extra_env: BTreeMap<String, String>,
    pub mapped_drives: Vec<MappedNetworkDrive>,
    pub shell_override: Option<String>,
    pub filter_boot_bloat: bool,
    pub bloat_allowlist: Vec<String>,
}

impl UserProfileConfig {
    pub fn for_era(era: LogonEra) -> Self {
        Self {
            wallpaper_path: era.default_wallpaper().to_string(),
            dpi_scale: 96,
            theme_name: era.default_theme().to_string(),
            cursor_scheme: "Windows Default".to_string(),
            extra_user_path: vec!["%USERPROFILE%\\bin".to_string()],
            extra_env: BTreeMap::new(),
            mapped_drives: Vec::new(),
            shell_override: None,
            filter_boot_bloat: true,
            bloat_allowlist: Vec::new(),
        }
    }
}

/// Complete report returned by `UserinitRunner::run`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserinitReport {
    pub era: LogonEra,
    pub hkcu_hive: HkcuHiveState,
    pub environment: BTreeMap<String, String>,
    pub applied_wallpaper: String,
    pub applied_dpi: u16,
    pub applied_theme: String,
    pub mapped_drives: Vec<(char, String, MappedDriveStatus)>,
    pub parallel_batches: Vec<StartupBatch>,
    pub skipped_bloat: Vec<String>,
    pub consumed_run_once: Vec<String>,
    pub ctfmon_pid: Option<u32>,
    pub shell_executable: String,
    pub shell_pid: u32,
}

/// `userinit.exe` session initializer.
pub struct UserinitRunner {
    era: LogonEra,
    profile: UserProfileConfig,
    startup_entries: Vec<StartupEntry>,
    next_pid: u32,
}

impl UserinitRunner {
    pub fn new(era: LogonEra, profile: UserProfileConfig) -> Self {
        Self {
            era,
            profile,
            startup_entries: Vec::new(),
            next_pid: 2048,
        }
    }

    pub fn add_startup_entry(&mut self, entry: StartupEntry) {
        self.startup_entries.push(entry);
    }

    pub fn startup_entries(&self) -> &[StartupEntry] {
        &self.startup_entries
    }

    /// Executes the full `userinit.exe` handoff sequence for a completed `LogonOutcome`.
    pub fn run(&mut self, logon: &LogonOutcome) -> UserinitReport {
        // 1. Mount HKCU hive from %USERPROFILE%\NTUSER.DAT.
        let user_profile_dir = logon
            .environment
            .get("USERPROFILE")
            .cloned()
            .unwrap_or_else(|| format!("{}\\{}", self.era.profile_base_dir(), logon.token.username));
        let hive_path = format!("{}\\NTUSER.DAT", user_profile_dir);
        let hkcu_hive = HkcuHiveState {
            mounted: true,
            hive_path,
            user_sid: logon.token.user_sid.clone(),
            loaded_subkeys: vec![
                "Control Panel\\Desktop".to_string(),
                "Control Panel\\Cursors".to_string(),
                "Environment".to_string(),
                "Network".to_string(),
                "Software\\Microsoft\\Windows\\CurrentVersion\\Run".to_string(),
                "Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce".to_string(),
                "Software\\Microsoft\\Windows\\CurrentVersion\\Themes".to_string(),
            ],
        };

        // 2. Merge and expand user environment variables and %PATH%.
        let mut env = logon.environment.clone();
        for (k, v) in &self.profile.extra_env {
            let expanded = expand_env_vars(v, &env);
            env.insert(k.to_ascii_uppercase(), expanded);
        }

        let base_path = env.get("PATH").cloned().unwrap_or_default();
        let mut path_segments: Vec<String> = Vec::new();
        let mut seen_paths: BTreeSet<String> = BTreeSet::new();

        for seg in base_path.split(';') {
            let trimmed = seg.trim();
            if !trimmed.is_empty() && seen_paths.insert(trimmed.to_ascii_lowercase()) {
                path_segments.push(trimmed.to_string());
            }
        }
        for raw in &self.profile.extra_user_path {
            let expanded = expand_env_vars(raw, &env);
            for seg in expanded.split(';') {
                let trimmed = seg.trim();
                if !trimmed.is_empty() && seen_paths.insert(trimmed.to_ascii_lowercase()) {
                    path_segments.push(trimmed.to_string());
                }
            }
        }
        env.insert("PATH".to_string(), path_segments.join(";"));

        // 3. Apply desktop preferences (wallpaper, DPI, theme).
        let applied_wallpaper = expand_env_vars(&self.profile.wallpaper_path, &env);
        let applied_dpi = self.profile.dpi_scale.clamp(96, 384);
        let applied_theme = self.profile.theme_name.clone();

        // 4. Reconnect persistent mapped network drives.
        let mut mapped_drives = Vec::with_capacity(self.profile.mapped_drives.len());
        for drive in &self.profile.mapped_drives {
            let letter = drive.letter.to_ascii_uppercase();
            let status = if !drive.persistent {
                MappedDriveStatus::SkippedNonPersistent
            } else if drive.reconnect_at_logon {
                MappedDriveStatus::Connected
            } else {
                MappedDriveStatus::Deferred
            };
            mapped_drives.push((letter, drive.unc_path.clone(), status));
        }

        // 5. Collect, bloat-filter, and launch startup entries in parallel waves.
        let mut waves: BTreeMap<u8, Vec<(String, u32, String)>> = BTreeMap::new();
        let mut skipped_bloat = Vec::new();
        let mut consumed_run_once = Vec::new();
        let mut remaining_entries = Vec::with_capacity(self.startup_entries.len());

        let entries = std::mem::take(&mut self.startup_entries);
        for entry in entries {
            if !entry.enabled {
                remaining_entries.push(entry);
                continue;
            }

            let allowlisted = self
                .profile
                .bloat_allowlist
                .iter()
                .any(|a| a.eq_ignore_ascii_case(&entry.name));

            if self.profile.filter_boot_bloat
                && !allowlisted
                && is_known_boot_bloat(&entry.name, &entry.command)
            {
                skipped_bloat.push(entry.name.clone());
                if !entry.source.is_run_once() {
                    remaining_entries.push(entry);
                } else {
                    consumed_run_once.push(entry.name);
                }
                continue;
            }

            let expanded_cmd = expand_env_vars(&entry.command, &env);
            let pid = self.alloc_pid();
            waves
                .entry(entry.source.wave_index())
                .or_default()
                .push((entry.name.clone(), pid, expanded_cmd));

            if entry.source.is_run_once() {
                consumed_run_once.push(entry.name);
            } else {
                remaining_entries.push(entry);
            }
        }
        self.startup_entries = remaining_entries;

        let parallel_batches: Vec<StartupBatch> = waves
            .into_iter()
            .map(|(wave, launched)| StartupBatch { wave, launched })
            .collect();

        // 6. Launch ctfmon.exe on supported eras and finally the era shell.
        let ctfmon_pid = if self.era.supports_ctfmon() {
            Some(self.alloc_pid())
        } else {
            None
        };

        let shell_executable = self
            .profile
            .shell_override
            .clone()
            .unwrap_or_else(|| self.era.shell_executable().to_string());
        let shell_pid = self.alloc_pid();

        UserinitReport {
            era: self.era,
            hkcu_hive,
            environment: env,
            applied_wallpaper,
            applied_dpi,
            applied_theme,
            mapped_drives,
            parallel_batches,
            skipped_bloat,
            consumed_run_once,
            ctfmon_pid,
            shell_executable,
            shell_pid,
        }
    }

    fn alloc_pid(&mut self) -> u32 {
        let pid = self.next_pid;
        self.next_pid += 4;
        pid
    }
}

/// Expands Windows `%VAR%` environment references case-insensitively with a depth guard.
pub fn expand_env_vars(input: &str, env: &BTreeMap<String, String>) -> String {
    let mut current = input.to_string();
    for _ in 0..8 {
        let next = expand_env_once(&current, env);
        if next == current {
            break;
        }
        current = next;
    }
    current
}

fn expand_env_once(input: &str, env: &BTreeMap<String, String>) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'%' {
            if let Some(rel_end) = input[i + 1..].find('%') {
                let end = i + 1 + rel_end;
                let var_name = &input[i + 1..end];
                if !var_name.is_empty() {
                    if let Some(val) = lookup_env_ci(env, var_name) {
                        out.push_str(val);
                        i = end + 1;
                        continue;
                    }
                }
                // Preserve unknown %VAR% literally.
                out.push_str(&input[i..=end]);
                i = end + 1;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn lookup_env_ci<'a>(env: &'a BTreeMap<String, String>, key: &str) -> Option<&'a str> {
    if let Some(v) = env.get(key) {
        return Some(v.as_str());
    }
    let upper = key.to_ascii_uppercase();
    if let Some(v) = env.get(&upper) {
        return Some(v.as_str());
    }
    env.iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, v)| v.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::logon_ui::{AutoAdminLogonConfig, LogonUiHost};

    #[test]
    fn env_var_expansion_is_case_insensitive_and_preserves_unknown() {
        let mut env = BTreeMap::new();
        env.insert("USERPROFILE".to_string(), "C:\\Users\\Alice".to_string());
        env.insert("SYSTEMROOT".to_string(), "C:\\Windows".to_string());

        let expanded = expand_env_vars("%userprofile%\\Desktop;%SYSTEMROOT%\\Sys32;%UNKNOWN%", &env);
        assert_eq!(
            expanded,
            "C:\\Users\\Alice\\Desktop;C:\\Windows\\Sys32;%UNKNOWN%"
        );
    }

    #[test]
    fn userinit_mounts_hkcu_filters_bloat_and_consumes_run_once() {
        let mut host = LogonUiHost::new(LogonEra::Win10, AutoAdminLogonConfig::administrator());
        let logon = host.try_auto_logon().unwrap();

        let mut profile = UserProfileConfig::for_era(LogonEra::Win10);
        profile.dpi_scale = 120;
        profile.mapped_drives.push(MappedNetworkDrive {
            letter: 'z',
            unc_path: "\\\\VIBEHOST\\share".to_string(),
            persistent: true,
            reconnect_at_logon: true,
        });

        let mut runner = UserinitRunner::new(LogonEra::Win10, profile);
        runner.add_startup_entry(StartupEntry::new(
            "OneDriveSetup",
            "%SystemRoot%\\SysWOW64\\OneDriveSetup.exe",
            StartupSource::HkcuRun,
        ));
        runner.add_startup_entry(StartupEntry::new(
            "MicrosoftEdgeAutoLaunch_ABC",
            "\"C:\\Program Files\\Microsoft\\Edge\\msedge.exe\" --no-startup-window",
            StartupSource::HkcuRun,
        ));
        runner.add_startup_entry(StartupEntry::new(
            "SecurityHealth",
            "%windir%\\system32\\SecurityHealthSystray.exe",
            StartupSource::HklmRun,
        ));
        runner.add_startup_entry(StartupEntry::new(
            "FirstBootMigrate",
            "%SYSTEMROOT%\\system32\\migrate.exe",
            StartupSource::HklmRunOnce,
        ));
        runner.add_startup_entry(StartupEntry::new(
            "VibeAudio",
            "%SYSTEMROOT%\\system32\\vibeaudio.exe",
            StartupSource::HklmRun,
        ));
        runner.add_startup_entry(StartupEntry::new(
            "NotesShortcut",
            "%USERPROFILE%\\Desktop\\notes.lnk",
            StartupSource::UserStartupFolder,
        ));

        let report = runner.run(&logon);
        assert!(report.hkcu_hive.mounted);
        assert!(report.hkcu_hive.hive_path.ends_with("\\NTUSER.DAT"));
        assert_eq!(report.applied_dpi, 120);
        assert_eq!(report.mapped_drives.len(), 1);
        assert_eq!(report.mapped_drives[0].0, 'Z');
        assert_eq!(report.mapped_drives[0].2, MappedDriveStatus::Connected);

        // Bloat filtered out.
        assert_eq!(report.skipped_bloat.len(), 3);
        assert!(report.skipped_bloat.iter().any(|s| s == "OneDriveSetup"));
        assert!(report.skipped_bloat.iter().any(|s| s == "SecurityHealth"));

        // RunOnce executed in stage 0 and consumed.
        assert_eq!(report.consumed_run_once, vec!["FirstBootMigrate".to_string()]);
        assert_eq!(report.parallel_batches.len(), 3);
        assert_eq!(report.parallel_batches[0].wave, 0);
        assert_eq!(report.parallel_batches[1].wave, 1);
        assert_eq!(report.parallel_batches[2].wave, 2);

        // PATH contains expanded %USERPROFILE%\bin.
        let path = report.environment.get("PATH").unwrap();
        assert!(path.contains("C:\\Users\\Administrator\\bin"));

        // Shell and ctfmon launched.
        assert_eq!(report.shell_executable, "explorer.exe");
        assert!(report.ctfmon_pid.is_some());

        // RunOnce entry was removed from runner's remaining startup list.
        assert!(
            !runner
                .startup_entries()
                .iter()
                .any(|e| e.name == "FirstBootMigrate")
        );
    }

    #[test]
    fn win31_launches_progman_without_ctfmon() {
        let mut host = LogonUiHost::new(LogonEra::Win31, AutoAdminLogonConfig::administrator());
        let logon = host.try_auto_logon().unwrap();
        let mut runner = UserinitRunner::new(LogonEra::Win31, UserProfileConfig::for_era(LogonEra::Win31));
        let report = runner.run(&logon);
        assert_eq!(report.shell_executable, "progman.exe");
        assert!(report.ctfmon_pid.is_none());
    }
}
