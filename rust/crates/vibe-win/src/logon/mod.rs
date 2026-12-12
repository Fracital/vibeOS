//! Interactive Logon, User Session Initialization, Text Services Framework,
//! and End-to-End 100% Rust Boot Orchestrator for vibeOS.
//!
//! Submodules:
//! - [`logon_ui`]: `LogonUI.exe`, Credential Provider Framework (`ICredentialProvider`),
//!   era-aware logon policies, and instant `AutoAdminLogon` fast path.
//! - [`userinit`]: `userinit.exe` user profile mount (`HKCU`), `%PATH%` and environment
//!   expansion, bloat-filtered parallel startup execution, and era shell launch.
//! - [`ctfmon`]: `ctfmon.exe` Text Services Framework, keyboard layout table,
//!   `ActivateKeyboardLayout`/`GetKeyboardLayoutList`, dead-key composition, and taskbar
//!   language indicator state.
//! - [`boot_pipeline`]: `VibeBootPipeline` end-to-end zero-guest-bytecode boot orchestrator
//!   from Phase 0 bootloader through Phase 4 live Explorer taskbar with microsecond telemetry.
//!
//! Zero external crate dependencies; compiles cleanly for both `x86_64` and
//! `wasm32-unknown-unknown`.

pub mod boot_pipeline;
pub mod ctfmon;
pub mod logon_ui;
pub mod userinit;

pub use boot_pipeline::{
    BootConfig, BootPhaseId, BootReport, BootStepRecord, DisplayMode, MountedVolume,
    PhaseStatus, PhaseTelemetry, ServiceWaveReport, VibeBootPipeline,
};
pub use ctfmon::{
    CtfmonManager, DeadKeyComposer, HKL_NEXT, HKL_PREV, ImeCompositionState, ImeMode,
    KLF_ACTIVATE, KLF_NOTELLSHELL, KLF_REORDER, KLF_REPLACELANG, KLF_SETFORPROCESS,
    KLF_SUBSTITUTE_OK, KeyCompositionOutput, KeyboardLayoutInfo, LanguageBarState,
    builtin_keyboard_layouts,
};
pub use logon_ui::{
    AutoAdminLogonConfig, AutoLogonCredentialProvider, CredentialField, CredentialProvider,
    CredentialSerialization, CredentialTile, FieldType, IntegrityLevel, LogonError, LogonOutcome,
    LogonPolicy, LogonSessionToken, LogonUiHost, LogonUiState, LogonUiStyle,
    PasswordCredentialProvider, PinCredentialProvider, UsageScenario,
};
pub use userinit::{
    DEFAULT_BOOT_BLOAT_BLOCKLIST, HkcuHiveState, MappedDriveStatus, MappedNetworkDrive,
    StartupBatch, StartupEntry, StartupExecutionStatus, StartupSource, UserProfileConfig,
    UserinitReport, UserinitRunner, expand_env_vars, is_known_boot_bloat,
};

/// Windows OS era governing logon style, profile paths, shell executable, and boot pipeline.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LogonEra {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2k,
    WinXp,
    WinVista,
    Win7,
    Win81,
    Win10,
    Win11,
    ReactOs,
}

impl LogonEra {
    pub const ALL: &'static [LogonEra] = &[
        Self::Win31,
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::WinNt4,
        Self::Win2k,
        Self::WinXp,
        Self::WinVista,
        Self::Win7,
        Self::Win81,
        Self::Win10,
        Self::Win11,
        Self::ReactOs,
    ];

    /// Parse a case-insensitive era string (for example `"winxp"`, `"Win7"`, `"NT4"`, `"Win11"`).
    pub fn parse(input: &str) -> Option<Self> {
        let norm: String = input
            .trim()
            .to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect();
        match norm.as_str() {
            "win31" | "windows31" | "31" | "win311" => Some(Self::Win31),
            "win95" | "windows95" | "95" => Some(Self::Win95),
            "win98" | "windows98" | "98" | "win98se" => Some(Self::Win98),
            "winme" | "windowsme" | "me" => Some(Self::WinMe),
            "nt4" | "winnt4" | "windowsnt4" | "nt40" => Some(Self::WinNt4),
            "win2k" | "win2000" | "windows2000" | "2000" | "2k" => Some(Self::Win2k),
            "winxp" | "windowsxp" | "xp" => Some(Self::WinXp),
            "vista" | "winvista" | "windowsvista" => Some(Self::WinVista),
            "win7" | "windows7" | "7" => Some(Self::Win7),
            "win81" | "windows81" | "81" | "win8" => Some(Self::Win81),
            "win10" | "windows10" | "10" => Some(Self::Win10),
            "win11" | "windows11" | "11" => Some(Self::Win11),
            "reactos" | "ros" => Some(Self::ReactOs),
            _ => None,
        }
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win31 => "Windows 3.1",
            Self::Win95 => "Windows 95",
            Self::Win98 => "Windows 98",
            Self::WinMe => "Windows Me",
            Self::WinNt4 => "Windows NT 4.0",
            Self::Win2k => "Windows 2000",
            Self::WinXp => "Windows XP",
            Self::WinVista => "Windows Vista",
            Self::Win7 => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
            Self::ReactOs => "ReactOS",
        }
    }

    pub const fn system_root(self) -> &'static str {
        match self {
            Self::WinNt4 | Self::Win2k => "C:\\WINNT",
            Self::ReactOs => "C:\\ReactOS",
            Self::Win31 | Self::Win95 | Self::Win98 | Self::WinMe | Self::WinXp => "C:\\WINDOWS",
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => "C:\\Windows",
        }
    }

    pub const fn nt_version(self) -> (u16, u16, u16) {
        match self {
            Self::Win31 => (3, 10, 103),
            Self::Win95 => (4, 0, 950),
            Self::Win98 => (4, 10, 2222),
            Self::WinMe => (4, 90, 3000),
            Self::WinNt4 => (4, 0, 1381),
            Self::Win2k => (5, 0, 2195),
            Self::WinXp => (5, 1, 2600),
            Self::WinVista => (6, 0, 6002),
            Self::Win7 => (6, 1, 7601),
            Self::Win81 => (6, 3, 9600),
            Self::Win10 => (10, 0, 19045),
            Self::Win11 => (10, 0, 22631),
            Self::ReactOs => (5, 2, 3790),
        }
    }

    pub const fn is_win9x(self) -> bool {
        matches!(self, Self::Win31 | Self::Win95 | Self::Win98 | Self::WinMe)
    }

    pub const fn is_nt(self) -> bool {
        !self.is_win9x()
    }

    pub const fn supports_dwm(self) -> bool {
        matches!(
            self,
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    pub const fn supports_code_integrity(self) -> bool {
        matches!(
            self,
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    pub const fn supports_ctfmon(self) -> bool {
        matches!(
            self,
            Self::WinXp
                | Self::WinVista
                | Self::Win7
                | Self::Win81
                | Self::Win10
                | Self::Win11
                | Self::ReactOs
        )
    }

    pub const fn shell_executable(self) -> &'static str {
        match self {
            Self::Win31 => "progman.exe",
            _ => "explorer.exe",
        }
    }

    pub const fn profile_base_dir(self) -> &'static str {
        match self {
            Self::Win31 => "C:\\WINDOWS",
            Self::Win95 | Self::Win98 | Self::WinMe => "C:\\WINDOWS\\Profiles",
            Self::WinNt4 => "C:\\WINNT\\Profiles",
            Self::Win2k | Self::WinXp | Self::ReactOs => "C:\\Documents and Settings",
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => "C:\\Users",
        }
    }

    pub const fn default_theme(self) -> &'static str {
        match self {
            Self::Win31 => "Windows 3.1 Standard",
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2k | Self::ReactOs => {
                "Windows Classic"
            }
            Self::WinXp => "Luna",
            Self::WinVista | Self::Win7 => "Aero",
            Self::Win81 => "AeroLite",
            Self::Win10 => "Windows 10 Light",
            Self::Win11 => "Windows 11 Mica",
        }
    }

    pub const fn default_wallpaper(self) -> &'static str {
        match self {
            Self::Win31 => "C:\\WINDOWS\\WINLOGO.BMP",
            Self::Win95 | Self::Win98 | Self::WinMe => "C:\\WINDOWS\\Clouds.bmp",
            Self::WinNt4 | Self::Win2k => "C:\\WINNT\\winnt.bmp",
            Self::WinXp => "C:\\WINDOWS\\Web\\Wallpaper\\Bliss.bmp",
            Self::WinVista => "C:\\Windows\\Web\\Wallpaper\\img1.jpg",
            Self::Win7 => "C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg",
            Self::Win81 => "C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg",
            Self::Win10 => "C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg",
            Self::Win11 => "C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg",
            Self::ReactOs => "C:\\ReactOS\\Web\\Wallpaper\\ReactOS.bmp",
        }
    }

    pub const fn bootloader_name(self) -> &'static str {
        match self {
            Self::Win31 | Self::Win95 | Self::Win98 | Self::WinMe => "IO.SYS",
            Self::WinNt4 | Self::Win2k | Self::WinXp => "NTLDR",
            Self::ReactOs => "freeldr.sys",
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => "bootmgr (BCD)",
        }
    }

    pub const fn default_filesystem(self) -> &'static str {
        match self {
            Self::Win31 | Self::Win95 => "FAT16",
            Self::Win98 | Self::WinMe => "FAT32",
            _ => "NTFS",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn era_parse_and_metadata_roundtrip() {
        assert_eq!(LogonEra::parse("winxp"), Some(LogonEra::WinXp));
        assert_eq!(LogonEra::parse("Win8.1"), Some(LogonEra::Win81));
        assert_eq!(LogonEra::parse("NT4"), Some(LogonEra::WinNt4));
        assert_eq!(LogonEra::parse("Windows 11"), Some(LogonEra::Win11));
        assert_eq!(LogonEra::parse("reactos"), Some(LogonEra::ReactOs));
        assert_eq!(LogonEra::parse("unknown_os"), None);

        assert_eq!(LogonEra::Win31.shell_executable(), "progman.exe");
        assert_eq!(LogonEra::WinXp.shell_executable(), "explorer.exe");
        assert!(LogonEra::Win98.is_win9x());
        assert!(LogonEra::Win7.is_nt());
        assert!(LogonEra::Win11.supports_dwm());
        assert!(!LogonEra::WinXp.supports_dwm());
    }

    #[test]
    fn end_to_end_all_eras_boot_to_live_taskbar() {
        for &era in LogonEra::ALL {
            let mut pipeline = VibeBootPipeline::new(BootConfig::for_era(era));
            let report = pipeline.run_full_boot().expect("boot must succeed");

            assert!(report.zero_guest_bytecode);
            assert!(report.taskbar_live);
            assert_eq!(report.phases.len(), 5);
            assert!(report.logon_outcome.fast_path_used);
            assert_eq!(report.logon_outcome.stall_us, 0);
            assert_eq!(report.shell_executable, era.shell_executable());
            assert_eq!(report.dwm_active, era.supports_dwm());
            assert!(report.userinit_report.hkcu_hive.mounted);
            assert!(!report.mounted_volumes.is_empty());

            let summary = report.format_summary();
            assert!(summary.contains(era.display_name()));
            assert!(summary.contains(era.shell_executable()));
        }
    }

    #[test]
    fn interactive_logon_then_userinit_and_ctfmon_integration() {
        let mut auto_cfg = AutoAdminLogonConfig::disabled();
        auto_cfg.default_user_name = "Alice".to_string();
        let mut host = LogonUiHost::new(LogonEra::Win10, auto_cfg);

        // No auto-logon on Win10: host presents the Lock Screen curtain first.
        let outcome = host.try_auto_logon();
        assert!(outcome.is_none());
        assert_eq!(host.state(), LogonUiState::LockCurtain);

        host.dismiss_lock_curtain();
        assert_eq!(host.state(), LogonUiState::AwaitingCredentials);

        let tiles = host.enumerate_tiles(UsageScenario::Logon);
        assert!(!tiles.is_empty());

        let logon = host
            .submit_password_logon("Alice", "WORKSTATION", "secret")
            .expect("interactive logon should succeed");
        assert!(!logon.fast_path_used);
        assert_eq!(logon.token.username, "Alice");
        assert!(logon.environment.contains_key("USERPROFILE"));

        // Hand off to userinit.exe.
        let mut runner = UserinitRunner::new(LogonEra::Win10, UserProfileConfig::for_era(LogonEra::Win10));
        runner.add_startup_entry(StartupEntry::new(
            "OneDriveSetup",
            "C:\\Windows\\SysWOW64\\OneDriveSetup.exe /thfirstsetup",
            StartupSource::HkcuRun,
        ));
        runner.add_startup_entry(StartupEntry::new(
            "VibeTray",
            "C:\\Windows\\System32\\vibetray.exe",
            StartupSource::HklmRun,
        ));
        let ureport = runner.run(&logon);
        assert!(ureport.hkcu_hive.mounted);
        assert!(ureport.skipped_bloat.iter().any(|s| s == "OneDriveSetup"));
        assert_eq!(ureport.shell_executable, "explorer.exe");

        // Hand off to ctfmon.exe and switch keyboard layout.
        let mut ctf = CtfmonManager::new_default();
        assert_eq!(ctf.language_bar_state().indicator_code, "EN");
        ctf.activate_keyboard_layout(0x0407_0407, KLF_ACTIVATE);
        assert_eq!(ctf.language_bar_state().indicator_code, "DE");
    }
}
