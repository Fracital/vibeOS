#![forbid(unsafe_code)]

//! Wave 315: Complete Windows Native App Catalog and Launcher
//!
//! Indexes the entire Windows native application catalog across Windows 3.1
//! through Windows 11:
//! 1. All real bundled third-party and add-on Windows PE applications from
//!    `app-bundles/index.json` and `PORTABLE_DIRECT_LAUNCH_MAP` (IDA Free,
//!    Audacity, Blender, Cave Story, Cinebench 2000, Dev-C++, Everything,
//!    FASM, Foxit Reader, Freeciv, FrontPage Express, Hover!, HyperTerminal,
//!    Inkscape, Internet Explorer, JASSPA MicroEmacs, Lynx, MadOnion 3DMark,
//!    MilkyTracker, Movie Maker, MSN Messenger, Microsoft Chat, MSN Gaming
//!    Zone, NetHack, NetMeeting, NetShow, Notepad++, Online Services, Oracle
//!    Java, Outlook Express, PCE, PicoXT, Plus!, RealPlayer, SkiFree,
//!    Super PI, Visual FoxPro, Personal Web Server, Winamp, Windows Mail,
//!    Windows Media Player, Windows Messaging, Windows Photo Viewer, Windows
//!    Sidebar, WinRAR, WinZip, XaoS, AtomicFTP, AtomicWeb, HP Software, GIMP,
//!    VLC, POV-Ray, RetroZilla, K-Meleon, Python 2.0, Borland Dev Suite,
//!    Microsoft Office, Inferno OS, Actor, DevStudio, VBA DOS, BOWEP,
//!    Microsoft Games, DOS Games, HashTab).
//! 2. All real inbox Windows utilities across Win 3.1 through Win 11
//!    (Notepad, Calculator, Paint, WordPad, Character Map, Command Prompt,
//!    PowerShell, Task Manager, Control Panel, Registry Editor, Winver,
//!    Explorer, DirectX Diagnostic Tool, Solitaire, Minesweeper, FreeCell,
//!    Hearts, Spider Solitaire, 3D Pinball, Media Player, Sound Recorder,
//!    Volume Control, ClipBook Viewer, On-Screen Keyboard, Snipping Tool,
//!    Magnifier, Narrator, Program Manager, File Manager, Cardfile, Clock,
//!    WinHelp, HTML Help, MMC, Event Viewer, Services, Device Manager, Disk
//!    Management, Computer Management, Performance Monitor, System
//!    Configuration, System Information, Remote Desktop Connection, Disk
//!    Cleanup, Disk Defragmenter, System Properties, Windows Installer,
//!    RunDLL32, RegSvr32, Windows Terminal).
//!
//! Each entry specifies exact per-edition install paths (`C:\Program Files\...`,
//! `C:\WINDOWS\System32\...`, `C:\WINNT\System32\...`), executable names and
//! Run-dialog aliases, authentic Start Menu categories (`Accessories`, `Games`,
//! `System Tools`, `Programs`), real icon slugs, and `LaunchTarget`
//! (`NativeRustApp` for native Rust inbox implementations vs `RealPeBundle` so
//! third-party PE apps launch their actual Windows PE binary bundle).
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

// ============================================================================
// Core Enums and Types
// ============================================================================

/// Windows editions supported by the catalog, from Windows 3.1 through Windows 11.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum WindowsEdition {
    Win31,
    WinNt351,
    Win95,
    WinNt4,
    Win98,
    WinMe,
    Win2k,
    WinXp,
    WinVista,
    Win7,
    Win8,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Complete ordered list of all supported Windows editions.
    pub const ALL: [WindowsEdition; 14] = [
        WindowsEdition::Win31,
        WindowsEdition::WinNt351,
        WindowsEdition::Win95,
        WindowsEdition::WinNt4,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::Win2k,
        WindowsEdition::WinXp,
        WindowsEdition::WinVista,
        WindowsEdition::Win7,
        WindowsEdition::Win8,
        WindowsEdition::Win81,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    /// Canonical OS identifier used in vibeOS catalogs and bundle keys.
    pub const fn as_os_id(self) -> &'static str {
        match self {
            WindowsEdition::Win31 => "win31",
            WindowsEdition::WinNt351 => "winnt351",
            WindowsEdition::Win95 => "win95",
            WindowsEdition::WinNt4 => "winnt4",
            WindowsEdition::Win98 => "win98",
            WindowsEdition::WinMe => "winme",
            WindowsEdition::Win2k => "win2k",
            WindowsEdition::WinXp => "winxp",
            WindowsEdition::WinVista => "winvista",
            WindowsEdition::Win7 => "win7",
            WindowsEdition::Win8 => "win8",
            WindowsEdition::Win81 => "win81",
            WindowsEdition::Win10 => "win10",
            WindowsEdition::Win11 => "win11",
        }
    }

    /// Parse a case-insensitive OS identifier into a `WindowsEdition`.
    pub fn from_os_id(id: &str) -> Option<Self> {
        let lower = ascii_lower(id.trim());
        match lower.as_str() {
            "win31" | "win311" | "win3.1" => Some(WindowsEdition::Win31),
            "winnt351" | "nt351" | "nt3.51" => Some(WindowsEdition::WinNt351),
            "win95" => Some(WindowsEdition::Win95),
            "winnt4" | "nt4" | "nt4.0" => Some(WindowsEdition::WinNt4),
            "win98" => Some(WindowsEdition::Win98),
            "winme" => Some(WindowsEdition::WinMe),
            "win2k" | "win2000" | "2000" => Some(WindowsEdition::Win2k),
            "winxp" | "xp" => Some(WindowsEdition::WinXp),
            "winvista" | "vista" => Some(WindowsEdition::WinVista),
            "win7" | "7" => Some(WindowsEdition::Win7),
            "win8" | "8" => Some(WindowsEdition::Win8),
            "win81" | "win8.1" | "8.1" => Some(WindowsEdition::Win81),
            "win10" | "10" => Some(WindowsEdition::Win10),
            "win11" | "11" => Some(WindowsEdition::Win11),
            _ => None,
        }
    }

    /// Root `%SystemRoot%` directory for this edition.
    pub const fn windows_dir(self) -> &'static str {
        match self {
            WindowsEdition::WinNt351 | WindowsEdition::WinNt4 | WindowsEdition::Win2k => {
                "C:\\WINNT"
            }
            _ => "C:\\WINDOWS",
        }
    }

    /// Primary system binary directory for this edition.
    pub const fn system_dir(self) -> &'static str {
        match self {
            WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe => "C:\\WINDOWS\\SYSTEM",
            WindowsEdition::WinNt351 | WindowsEdition::WinNt4 | WindowsEdition::Win2k => {
                "C:\\WINNT\\System32"
            }
            WindowsEdition::WinXp
            | WindowsEdition::WinVista
            | WindowsEdition::Win7
            | WindowsEdition::Win8
            | WindowsEdition::Win81
            | WindowsEdition::Win10
            | WindowsEdition::Win11 => "C:\\WINDOWS\\System32",
        }
    }

    /// Primary `Program Files` directory for this edition.
    pub const fn program_files_dir(self) -> &'static str {
        "C:\\Program Files"
    }

    /// True for editions where 32-bit x86 applications can also reside under
    /// `C:\Program Files (x86)` on x64 installations.
    pub const fn has_program_files_x86(self) -> bool {
        matches!(
            self,
            WindowsEdition::WinVista
                | WindowsEdition::Win7
                | WindowsEdition::Win8
                | WindowsEdition::Win81
                | WindowsEdition::Win10
                | WindowsEdition::Win11
        )
    }

    /// Monotonic chronological rank (0 = Win 3.1 .. 13 = Win 11).
    pub const fn era_rank(self) -> u8 {
        match self {
            WindowsEdition::Win31 => 0,
            WindowsEdition::WinNt351 => 1,
            WindowsEdition::Win95 => 2,
            WindowsEdition::WinNt4 => 3,
            WindowsEdition::Win98 => 4,
            WindowsEdition::WinMe => 5,
            WindowsEdition::Win2k => 6,
            WindowsEdition::WinXp => 7,
            WindowsEdition::WinVista => 8,
            WindowsEdition::Win7 => 9,
            WindowsEdition::Win8 => 10,
            WindowsEdition::Win81 => 11,
            WindowsEdition::Win10 => 12,
            WindowsEdition::Win11 => 13,
        }
    }
}

/// Authentic Windows Start Menu / Program Manager category.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum StartMenuCategory {
    Accessories,
    Games,
    SystemTools,
    Programs,
}

impl StartMenuCategory {
    /// All four canonical Start Menu categories.
    pub const ALL: [StartMenuCategory; 4] = [
        StartMenuCategory::Accessories,
        StartMenuCategory::Games,
        StartMenuCategory::SystemTools,
        StartMenuCategory::Programs,
    ];

    /// Authentic Start Menu folder label.
    pub const fn display_name(self) -> &'static str {
        match self {
            StartMenuCategory::Accessories => "Accessories",
            StartMenuCategory::Games => "Games",
            StartMenuCategory::SystemTools => "System Tools",
            StartMenuCategory::Programs => "Programs",
        }
    }

    /// Authentic Start Menu relative folder path for a given Windows edition.
    pub const fn start_menu_folder(self, edition: WindowsEdition) -> &'static str {
        match (self, edition) {
            (StartMenuCategory::Accessories, WindowsEdition::Win31 | WindowsEdition::WinNt351) => {
                "Accessories"
            }
            (StartMenuCategory::Accessories, WindowsEdition::Win10 | WindowsEdition::Win11) => {
                "Windows Accessories"
            }
            (StartMenuCategory::Accessories, _) => "Programs\\Accessories",
            (StartMenuCategory::Games, WindowsEdition::Win31 | WindowsEdition::WinNt351) => {
                "Games"
            }
            (StartMenuCategory::Games, _) => "Programs\\Games",
            (StartMenuCategory::SystemTools, WindowsEdition::Win31 | WindowsEdition::WinNt351) => {
                "Main"
            }
            (StartMenuCategory::SystemTools, WindowsEdition::Win10 | WindowsEdition::Win11) => {
                "Windows System"
            }
            (StartMenuCategory::SystemTools, _) => "Programs\\Accessories\\System Tools",
            (StartMenuCategory::Programs, WindowsEdition::Win31 | WindowsEdition::WinNt351) => {
                "Applications"
            }
            (StartMenuCategory::Programs, WindowsEdition::Win10 | WindowsEdition::Win11) => {
                "All Apps"
            }
            (StartMenuCategory::Programs, _) => "Programs",
        }
    }

    /// Case-insensitive parser for category names.
    pub fn from_name(name: &str) -> Option<Self> {
        let lower = ascii_lower(name.trim());
        match lower.as_str() {
            "accessories" | "windows accessories" => Some(StartMenuCategory::Accessories),
            "games" => Some(StartMenuCategory::Games),
            "system tools" | "system-tools" | "system" | "windows system" | "administrative tools" => {
                Some(StartMenuCategory::SystemTools)
            }
            "programs" | "all programs" | "all apps" | "applications" => {
                Some(StartMenuCategory::Programs)
            }
            _ => None,
        }
    }
}

/// How an application is executed by vibeOS.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LaunchTarget {
    /// Native Rust implementation inside `vibe-win` (inbox OS utilities).
    NativeRustApp(&'static str),
    /// Actual Windows PE binary bundle loaded from `/app-bundles/<bundle_id>.vab`.
    RealPeBundle(&'static str),
}

impl LaunchTarget {
    /// Returns `true` when this app runs as a native Rust implementation.
    pub const fn is_native_rust(self) -> bool {
        matches!(self, LaunchTarget::NativeRustApp(_))
    }

    /// Returns `true` when this app launches a real Windows PE bundle.
    pub const fn is_real_pe_bundle(self) -> bool {
        matches!(self, LaunchTarget::RealPeBundle(_))
    }

    /// Returns the inner native app slug or PE bundle ID.
    pub const fn target_id(self) -> &'static str {
        match self {
            LaunchTarget::NativeRustApp(id) | LaunchTarget::RealPeBundle(id) => id,
        }
    }
}

/// Per-edition install path rule for a catalog entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallPathRule {
    /// Installed under `C:\Program Files\<rel>` (matching both `Program Files`
    /// and `Program Files (x86)` on 64-bit editions).
    ProgramFiles(&'static str),
    /// Installed inside the edition's system directory (`SYSTEM` or `System32`).
    SystemDir(&'static str),
    /// Installed inside the edition's Windows root directory (`WINDOWS` or `WINNT`).
    WindowsDir(&'static str),
    /// Explicit per-edition path overrides with a default fallback path.
    PerEdition {
        overrides: &'static [(WindowsEdition, &'static str)],
        default_path: &'static str,
    },
}

impl InstallPathRule {
    /// Resolve the exact canonical install path for `edition`.
    pub fn resolve_for_edition(self, edition: WindowsEdition) -> String {
        match self {
            InstallPathRule::ProgramFiles(rel) => {
                format!("{}\\{}", edition.program_files_dir(), rel)
            }
            InstallPathRule::SystemDir(file) => {
                format!("{}\\{}", edition.system_dir(), file)
            }
            InstallPathRule::WindowsDir(file) => {
                format!("{}\\{}", edition.windows_dir(), file)
            }
            InstallPathRule::PerEdition {
                overrides,
                default_path,
            } => {
                for &(ed, path) in overrides {
                    if ed == edition {
                        return path.to_string();
                    }
                }
                default_path.to_string()
            }
        }
    }

    /// Returns all known canonical paths across all 14 Windows editions (deduplicated).
    pub fn all_edition_paths(self) -> Vec<String> {
        let mut out = Vec::new();
        for ed in WindowsEdition::ALL {
            let p = self.resolve_for_edition(ed);
            if !out.iter().any(|existing: &String| existing.eq_ignore_ascii_case(&p)) {
                out.push(p);
            }
        }
        out
    }

    /// Returns `true` if this app installs under `C:\Program Files\` on at least
    /// one Windows edition.
    pub fn uses_program_files(self) -> bool {
        match self {
            InstallPathRule::ProgramFiles(_) => true,
            InstallPathRule::SystemDir(_) | InstallPathRule::WindowsDir(_) => false,
            InstallPathRule::PerEdition {
                overrides,
                default_path,
            } => {
                starts_with_program_files(default_path)
                    || overrides.iter().any(|&(_, p)| starts_with_program_files(p))
            }
        }
    }
}

/// Complete catalog descriptor for a single Windows application or utility.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppCatalogEntry {
    /// Canonical catalog ID (e.g. `"idafree"`, `"audacity"`, `"notepad"`).
    pub id: &'static str,
    /// Authentic Windows display title (e.g. `"IDA Free"`, `"Notepad"`).
    pub display_name: &'static str,
    /// Primary executable filename (e.g. `"idag.exe"`, `"notepad.exe"`).
    pub exe_name: &'static str,
    /// Additional case-insensitive lookup aliases (short names, alternate exes,
    /// Run dialog tokens, and bundle slugs).
    pub aliases: &'static [&'static str],
    /// Authentic Start Menu category.
    pub category: StartMenuCategory,
    /// Real icon slug matching vibeOS's Windows era icon set.
    pub icon_slug: &'static str,
    /// Primary launch strategy: native Rust implementation or real Windows PE bundle.
    pub launch_target: LaunchTarget,
    /// Default real PE bundle key from `app-bundles/index.json` when available.
    pub pe_bundle_id: Option<&'static str>,
    /// Edition-specific PE bundle overrides from `app-bundles/index.json`.
    pub edition_pe_bundles: &'static [(WindowsEdition, &'static str)],
    /// Exact per-edition install path rule.
    pub install_path: InstallPathRule,
    /// Earliest Windows edition where this app is available.
    pub min_edition: WindowsEdition,
    /// Latest Windows edition where this app is available.
    pub max_edition: WindowsEdition,
    /// True for inbox Windows OS utilities; false for third-party / add-on apps.
    pub is_inbox: bool,
    /// Default window dimensions `(width, height)` in logical pixels.
    pub default_window_size: (u32, u32),
}

impl AppCatalogEntry {
    /// Returns `true` if this entry is available on `edition`.
    pub const fn is_available_on(&self, edition: WindowsEdition) -> bool {
        let rank = edition.era_rank();
        rank >= self.min_edition.era_rank() && rank <= self.max_edition.era_rank()
    }

    /// Resolve the exact install path on `edition`.
    pub fn install_path_for_edition(&self, edition: WindowsEdition) -> String {
        self.install_path.resolve_for_edition(edition)
    }

    /// Resolve the best real PE bundle key for `edition`, if one exists.
    pub fn pe_bundle_for_edition(&self, edition: WindowsEdition) -> Option<&'static str> {
        for &(ed, bundle) in self.edition_pe_bundles {
            if ed == edition {
                return Some(bundle);
            }
        }
        if let LaunchTarget::RealPeBundle(bundle) = self.launch_target {
            return Some(bundle);
        }
        self.pe_bundle_id
    }
}

/// Result of resolving an executable name, path, or command line through
/// [`AppCatalogLauncher`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedLaunch {
    /// Matched catalog entry.
    pub entry: &'static AppCatalogEntry,
    /// Active Windows edition used for path and bundle resolution.
    pub edition: WindowsEdition,
    /// Exact resolved executable path for this edition.
    pub resolved_path: String,
    /// Working directory (parent directory of `resolved_path`).
    pub working_dir: String,
    /// Primary launch target (`NativeRustApp` vs `RealPeBundle`).
    pub launch_target: LaunchTarget,
    /// Edition-matched real PE bundle ID, if available.
    pub pe_bundle_id: Option<&'static str>,
    /// Start Menu folder path for this edition.
    pub start_menu_folder: &'static str,
    /// Parsed command-line arguments (empty when resolved by bare name/path).
    pub arguments: String,
}

/// Grouped Start Menu folder for a specific Windows edition.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuFolder {
    pub category: StartMenuCategory,
    pub folder_path: &'static str,
    pub entries: Vec<&'static AppCatalogEntry>,
}

// ============================================================================
// Per-Edition Install Path Override Tables
// ============================================================================

const WORDPAD_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\WRITE.EXE"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\write.exe"),
    (WindowsEdition::Win95, "C:\\Program Files\\Accessories\\WORDPAD.EXE"),
    (WindowsEdition::Win98, "C:\\Program Files\\Accessories\\WORDPAD.EXE"),
    (WindowsEdition::WinMe, "C:\\Program Files\\Accessories\\WORDPAD.EXE"),
];

const MSPAINT_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\PBRUSH.EXE"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\pbrush.exe"),
    (WindowsEdition::Win95, "C:\\Program Files\\Accessories\\MSPAINT.EXE"),
    (WindowsEdition::Win98, "C:\\Program Files\\Accessories\\MSPAINT.EXE"),
    (WindowsEdition::WinMe, "C:\\WINDOWS\\MSPAINT.EXE"),
    (WindowsEdition::WinNt4, "C:\\WINNT\\System32\\mspaint.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\System32\\mspaint.exe"),
];

const HYPERTRM_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\TERMINAL.EXE"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\terminal.exe"),
    (
        WindowsEdition::Win95,
        "C:\\Program Files\\Accessories\\HyperTerminal\\hypertrm.exe",
    ),
    (
        WindowsEdition::Win98,
        "C:\\Program Files\\Accessories\\HyperTerminal\\hypertrm.exe",
    ),
    (
        WindowsEdition::WinMe,
        "C:\\Program Files\\Accessories\\HyperTerminal\\hypertrm.exe",
    ),
];

const PINBALL_PATHS: &[(WindowsEdition, &str)] = &[
    (
        WindowsEdition::Win95,
        "C:\\Program Files\\Plus!\\Pinball\\PINBALL.EXE",
    ),
    (
        WindowsEdition::Win98,
        "C:\\Program Files\\Plus!\\Pinball\\PINBALL.EXE",
    ),
    (
        WindowsEdition::WinMe,
        "C:\\Program Files\\Plus!\\Pinball\\PINBALL.EXE",
    ),
];

const CMD_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\DOS\\COMMAND.COM"),
    (WindowsEdition::Win95, "C:\\WINDOWS\\COMMAND.COM"),
    (WindowsEdition::Win98, "C:\\WINDOWS\\COMMAND.COM"),
    (WindowsEdition::WinMe, "C:\\WINDOWS\\COMMAND.COM"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\cmd.exe"),
    (WindowsEdition::WinNt4, "C:\\WINNT\\System32\\cmd.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\System32\\cmd.exe"),
];

const EXPLORER_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::WinNt4, "C:\\WINNT\\explorer.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\explorer.exe"),
];

const NOTEPAD_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\NOTEPAD.EXE"),
    (WindowsEdition::Win95, "C:\\WINDOWS\\NOTEPAD.EXE"),
    (WindowsEdition::Win98, "C:\\WINDOWS\\NOTEPAD.EXE"),
    (WindowsEdition::WinMe, "C:\\WINDOWS\\NOTEPAD.EXE"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\notepad.exe"),
    (WindowsEdition::WinNt4, "C:\\WINNT\\System32\\notepad.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\System32\\notepad.exe"),
];

const REGEDIT_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\REGEDIT.EXE"),
    (WindowsEdition::Win95, "C:\\WINDOWS\\REGEDIT.EXE"),
    (WindowsEdition::Win98, "C:\\WINDOWS\\REGEDIT.EXE"),
    (WindowsEdition::WinMe, "C:\\WINDOWS\\REGEDIT.EXE"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\regedt32.exe"),
    (WindowsEdition::WinNt4, "C:\\WINNT\\regedit.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\regedit.exe"),
];

const TASKMGR_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\TASKMAN.EXE"),
    (WindowsEdition::Win95, "C:\\WINDOWS\\TASKMAN.EXE"),
    (WindowsEdition::Win98, "C:\\WINDOWS\\TASKMAN.EXE"),
    (WindowsEdition::WinMe, "C:\\WINDOWS\\TASKMAN.EXE"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\taskman.exe"),
    (WindowsEdition::WinNt4, "C:\\WINNT\\System32\\taskmgr.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\System32\\taskmgr.exe"),
];

const CALC_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\CALC.EXE"),
    (WindowsEdition::Win95, "C:\\WINDOWS\\CALC.EXE"),
    (WindowsEdition::Win98, "C:\\WINDOWS\\CALC.EXE"),
    (WindowsEdition::WinMe, "C:\\WINDOWS\\CALC.EXE"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\calc.exe"),
    (WindowsEdition::WinNt4, "C:\\WINNT\\System32\\calc.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\System32\\calc.exe"),
];

const CHARMAP_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\CHARMAP.EXE"),
    (WindowsEdition::Win95, "C:\\WINDOWS\\CHARMAP.EXE"),
    (WindowsEdition::Win98, "C:\\WINDOWS\\CHARMAP.EXE"),
    (WindowsEdition::WinMe, "C:\\WINDOWS\\CHARMAP.EXE"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\charmap.exe"),
    (WindowsEdition::WinNt4, "C:\\WINNT\\System32\\charmap.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\System32\\charmap.exe"),
];

const CONTROL_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\CONTROL.EXE"),
    (WindowsEdition::Win95, "C:\\WINDOWS\\CONTROL.EXE"),
    (WindowsEdition::Win98, "C:\\WINDOWS\\CONTROL.EXE"),
    (WindowsEdition::WinMe, "C:\\WINDOWS\\CONTROL.EXE"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\control.exe"),
    (WindowsEdition::WinNt4, "C:\\WINNT\\System32\\control.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\System32\\control.exe"),
];

const SOL_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\SOL.EXE"),
    (WindowsEdition::Win95, "C:\\WINDOWS\\SOL.EXE"),
    (WindowsEdition::Win98, "C:\\WINDOWS\\SOL.EXE"),
    (WindowsEdition::WinMe, "C:\\WINDOWS\\SOL.EXE"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\sol.exe"),
    (WindowsEdition::WinNt4, "C:\\WINNT\\System32\\sol.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\System32\\sol.exe"),
    (
        WindowsEdition::WinVista,
        "C:\\Program Files\\Microsoft Games\\Solitaire\\Solitaire.exe",
    ),
    (
        WindowsEdition::Win7,
        "C:\\Program Files\\Microsoft Games\\Solitaire\\Solitaire.exe",
    ),
];

const WINMINE_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\WINMINE.EXE"),
    (WindowsEdition::Win95, "C:\\WINDOWS\\WINMINE.EXE"),
    (WindowsEdition::Win98, "C:\\WINDOWS\\WINMINE.EXE"),
    (WindowsEdition::WinMe, "C:\\WINDOWS\\WINMINE.EXE"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\winmine.exe"),
    (WindowsEdition::WinNt4, "C:\\WINNT\\System32\\winmine.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\System32\\winmine.exe"),
    (
        WindowsEdition::WinVista,
        "C:\\Program Files\\Microsoft Games\\Minesweeper\\MineSweeper.exe",
    ),
    (
        WindowsEdition::Win7,
        "C:\\Program Files\\Microsoft Games\\Minesweeper\\MineSweeper.exe",
    ),
];

const FREECELL_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\FREECELL.EXE"),
    (WindowsEdition::Win95, "C:\\WINDOWS\\FREECELL.EXE"),
    (WindowsEdition::Win98, "C:\\WINDOWS\\FREECELL.EXE"),
    (WindowsEdition::WinMe, "C:\\WINDOWS\\FREECELL.EXE"),
    (WindowsEdition::WinNt351, "C:\\WINNT\\System32\\freecell.exe"),
    (WindowsEdition::WinNt4, "C:\\WINNT\\System32\\freecell.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\System32\\freecell.exe"),
    (
        WindowsEdition::WinVista,
        "C:\\Program Files\\Microsoft Games\\FreeCell\\FreeCell.exe",
    ),
    (
        WindowsEdition::Win7,
        "C:\\Program Files\\Microsoft Games\\FreeCell\\FreeCell.exe",
    ),
];

const MSHEARTS_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win31, "C:\\WINDOWS\\MSHEARTS.EXE"),
    (WindowsEdition::Win95, "C:\\WINDOWS\\MSHEARTS.EXE"),
    (WindowsEdition::Win98, "C:\\WINDOWS\\MSHEARTS.EXE"),
    (WindowsEdition::WinMe, "C:\\WINDOWS\\MSHEARTS.EXE"),
    (WindowsEdition::WinNt4, "C:\\WINNT\\System32\\mshearts.exe"),
    (WindowsEdition::Win2k, "C:\\WINNT\\System32\\mshearts.exe"),
    (
        WindowsEdition::WinVista,
        "C:\\Program Files\\Microsoft Games\\Hearts\\Hearts.exe",
    ),
    (
        WindowsEdition::Win7,
        "C:\\Program Files\\Microsoft Games\\Hearts\\Hearts.exe",
    ),
];

const SPIDER_PATHS: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::WinMe, "C:\\WINDOWS\\SPIDER.EXE"),
    (
        WindowsEdition::WinVista,
        "C:\\Program Files\\Microsoft Games\\SpiderSolitaire\\SpiderSolitaire.exe",
    ),
    (
        WindowsEdition::Win7,
        "C:\\Program Files\\Microsoft Games\\SpiderSolitaire\\SpiderSolitaire.exe",
    ),
];

const POWERSHELL_PATHS: &[(WindowsEdition, &str)] = &[
    (
        WindowsEdition::WinXp,
        "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ),
    (
        WindowsEdition::WinVista,
        "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ),
    (
        WindowsEdition::Win7,
        "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ),
    (
        WindowsEdition::Win8,
        "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ),
    (
        WindowsEdition::Win81,
        "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ),
    (
        WindowsEdition::Win10,
        "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ),
    (
        WindowsEdition::Win11,
        "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ),
];

// Per-edition PE bundle tables matching `dist/app-bundles/index.json`

const NOTEPAD_BUNDLES: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win2k, "win2k-notepad@winxp"),
    (WindowsEdition::WinXp, "vapp-notepad@winxp"),
    (WindowsEdition::Win7, "win7-notepad@win7"),
    (WindowsEdition::Win10, "win10-notepad@win10"),
    (WindowsEdition::Win11, "win11-notepad@win11"),
];

const CALC_BUNDLES: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win2k, "win2k-calc@winxp"),
    (WindowsEdition::WinXp, "win2k-calc@winxp"),
    (WindowsEdition::Win7, "win7-calc@win7"),
];

const CMD_BUNDLES: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::WinXp, "winxp-cmd@winxp"),
    (WindowsEdition::Win7, "win7-cmd@win7"),
    (WindowsEdition::Win10, "win10-cmd@win10"),
    (WindowsEdition::Win11, "win11-cmd@win11"),
];

const WORDPAD_BUNDLES: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win2k, "winxp-wordpad@win2k"),
    (WindowsEdition::WinXp, "winxp-wordpad@winxp"),
];

const REGEDIT_BUNDLES: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win2k, "win2k-regedit@winxp"),
    (WindowsEdition::WinXp, "vapp-regedit@winxp"),
];

const TASKMGR_BUNDLES: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win2k, "win2k-taskmgr@winxp"),
    (WindowsEdition::WinXp, "vapp-taskmgr@winxp"),
];

const SOL_BUNDLES: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win2k, "win2k-sol@winxp"),
    (WindowsEdition::WinXp, "vapp-sol@winxp"),
];

const WINMINE_BUNDLES: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win2k, "win2k-winmine@winxp"),
    (WindowsEdition::WinXp, "vapp-winmine@winxp"),
];

const FREECELL_BUNDLES: &[(WindowsEdition, &str)] = &[
    (WindowsEdition::Win2k, "win2k-freecell@winxp"),
    (WindowsEdition::WinXp, "vapp-freecell@winxp"),
];

// ============================================================================
// Master Windows Native App Catalog
// ============================================================================

/// Complete master catalog of all real bundled Windows PE applications and
/// real inbox Windows utilities across Windows 3.1 through Windows 11.
pub const APP_CATALOG: &[AppCatalogEntry] = &[
    // ------------------------------------------------------------------------
    // 1. Real Third-Party and Add-On Bundled Windows PE Applications
    //    (LaunchTarget::RealPeBundle -> runs ACTUAL Windows PE binary bundle)
    // ------------------------------------------------------------------------
    AppCatalogEntry {
        id: "idafree",
        display_name: "IDA Free",
        exe_name: "idag.exe",
        aliases: &["idafree", "idafree.exe", "idag", "ida", "vapp-idafree"],
        category: StartMenuCategory::Programs,
        icon_slug: "executable",
        launch_target: LaunchTarget::RealPeBundle("vapp-idafree@win2k"),
        pe_bundle_id: Some("vapp-idafree@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("IDA Free\\idag.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (1024, 720),
    },
    AppCatalogEntry {
        id: "audacity",
        display_name: "Audacity",
        exe_name: "audacity.exe",
        aliases: &["audacity", "vapp-audacity"],
        category: StartMenuCategory::Programs,
        icon_slug: "media",
        launch_target: LaunchTarget::RealPeBundle("vapp-audacity@win2k"),
        pe_bundle_id: Some("vapp-audacity@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Audacity\\audacity.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (900, 620),
    },
    AppCatalogEntry {
        id: "blender",
        display_name: "Blender",
        exe_name: "blender.exe",
        aliases: &["blender", "blender160", "blender-160", "blender-204", "vapp-blender"],
        category: StartMenuCategory::Programs,
        icon_slug: "paint",
        launch_target: LaunchTarget::RealPeBundle("vapp-blender@win2k-1.60"),
        pe_bundle_id: Some("vapp-blender@win2k-1.60"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Blender\\blender.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (960, 680),
    },
    AppCatalogEntry {
        id: "cavestory",
        display_name: "Cave Story",
        exe_name: "Doukutsu.exe",
        aliases: &["cavestory", "cavestory.exe", "doukutsu", "vapp-cavestory"],
        category: StartMenuCategory::Games,
        icon_slug: "games",
        launch_target: LaunchTarget::RealPeBundle("vapp-cavestory@win2k"),
        pe_bundle_id: Some("vapp-cavestory@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("CaveStory\\Doukutsu.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (640, 480),
    },
    AppCatalogEntry {
        id: "cinebench",
        display_name: "Cinebench 2000",
        exe_name: "Cinebench 2000.exe",
        aliases: &["cinebench", "cinebench.exe", "cinebench2000", "vapp-cinebench"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::RealPeBundle("vapp-cinebench@win2k-2000"),
        pe_bundle_id: Some("vapp-cinebench@win2k-2000"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Cinebench 2000\\Cinebench 2000.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (800, 600),
    },
    AppCatalogEntry {
        id: "dev-cpp",
        display_name: "Dev-C++",
        exe_name: "devcpp.exe",
        aliases: &["dev-cpp", "dev-cpp.exe", "devcpp", "vapp-dev-cpp"],
        category: StartMenuCategory::Programs,
        icon_slug: "executable",
        launch_target: LaunchTarget::RealPeBundle("vapp-dev-cpp@win2k"),
        pe_bundle_id: Some("vapp-dev-cpp@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Dev-Cpp\\devcpp.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (960, 680),
    },
    AppCatalogEntry {
        id: "everything",
        display_name: "Everything Search",
        exe_name: "Everything.exe",
        aliases: &["everything", "vapp-everything"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "file-manager",
        launch_target: LaunchTarget::RealPeBundle("vapp-everything@win7"),
        pe_bundle_id: Some("vapp-everything@win7"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Everything\\Everything.exe"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (760, 520),
    },
    AppCatalogEntry {
        id: "fasm",
        display_name: "flat assembler (FASM)",
        exe_name: "FASMW.EXE",
        aliases: &["fasm", "fasm.exe", "fasmw", "vapp-fasm"],
        category: StartMenuCategory::Programs,
        icon_slug: "executable",
        launch_target: LaunchTarget::RealPeBundle("vapp-fasm@win95-17332"),
        pe_bundle_id: Some("vapp-fasm@win95-17332"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("FASM\\FASMW.EXE"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (760, 540),
    },
    AppCatalogEntry {
        id: "foxit",
        display_name: "Foxit Reader",
        exe_name: "Foxit Reader.exe",
        aliases: &["foxit", "foxit.exe", "foxitreader", "foxitreader.exe", "vapp-foxit"],
        category: StartMenuCategory::Programs,
        icon_slug: "write",
        launch_target: LaunchTarget::RealPeBundle("vapp-foxit@win7"),
        pe_bundle_id: Some("vapp-foxit@win7"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Foxit Software\\Foxit Reader\\Foxit Reader.exe"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (900, 680),
    },
    AppCatalogEntry {
        id: "freeciv",
        display_name: "Freeciv",
        exe_name: "civclient.exe",
        aliases: &["freeciv", "freeciv.exe", "civclient", "freeciv-gtk2.exe", "vapp-freeciv"],
        category: StartMenuCategory::Games,
        icon_slug: "games",
        launch_target: LaunchTarget::RealPeBundle("vapp-freeciv@win2k-2.1.11"),
        pe_bundle_id: Some("vapp-freeciv@win2k-2.1.11"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Freeciv\\civclient.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (960, 680),
    },
    AppCatalogEntry {
        id: "frontpage-express",
        display_name: "Microsoft FrontPage Express",
        exe_name: "fpxpress.exe",
        aliases: &["frontpage-express", "frontpage-express.exe", "fpxpress", "frontpage", "vapp-frontpage-express"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-frontpage-express@win95"),
        pe_bundle_id: Some("vapp-frontpage-express@win95"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Microsoft FrontPage Express\\bin\\fpxpress.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::WinXp,
        is_inbox: false,
        default_window_size: (820, 600),
    },
    AppCatalogEntry {
        id: "hover",
        display_name: "Hover!",
        exe_name: "HOVER.EXE",
        aliases: &["hover", "vapp-hover"],
        category: StartMenuCategory::Games,
        icon_slug: "games",
        launch_target: LaunchTarget::RealPeBundle("vapp-hover@win95"),
        pe_bundle_id: Some("vapp-hover@win95"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Hover\\HOVER.EXE"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (640, 480),
    },
    AppCatalogEntry {
        id: "hypertrm",
        display_name: "HyperTerminal",
        exe_name: "hypertrm.exe",
        aliases: &["hypertrm", "hyperterminal", "terminal.exe", "vapp-hypertrm"],
        category: StartMenuCategory::Accessories,
        icon_slug: "terminal",
        launch_target: LaunchTarget::RealPeBundle("vapp-hypertrm@win2k"),
        pe_bundle_id: Some("vapp-hypertrm@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::PerEdition {
            overrides: HYPERTRM_PATHS,
            default_path: "C:\\Program Files\\Windows NT\\hypertrm.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::WinXp,
        is_inbox: true,
        default_window_size: (700, 480),
    },
    AppCatalogEntry {
        id: "inkscape",
        display_name: "Inkscape",
        exe_name: "inkscape.exe",
        aliases: &["inkscape", "vapp-inkscape"],
        category: StartMenuCategory::Programs,
        icon_slug: "paint",
        launch_target: LaunchTarget::RealPeBundle("vapp-inkscape@win2k"),
        pe_bundle_id: Some("vapp-inkscape@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Inkscape\\inkscape.exe"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (1024, 720),
    },
    AppCatalogEntry {
        id: "iexplore",
        display_name: "Internet Explorer",
        exe_name: "iexplore.exe",
        aliases: &["iexplore", "internet-explorer", "ie", "vapp-internet-explorer"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-internet-explorer@win2k"),
        pe_bundle_id: Some("vapp-internet-explorer@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Internet Explorer\\iexplore.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win10,
        is_inbox: true,
        default_window_size: (960, 680),
    },
    AppCatalogEntry {
        id: "lynx",
        display_name: "Lynx Browser",
        exe_name: "lynx.exe",
        aliases: &["lynx", "vapp-lynx"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-lynx@win2k"),
        pe_bundle_id: Some("vapp-lynx@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Lynx\\lynx.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (740, 500),
    },
    AppCatalogEntry {
        id: "milkytracker",
        display_name: "MilkyTracker",
        exe_name: "MilkyTracker.exe",
        aliases: &["milkytracker", "vapp-milkytracker"],
        category: StartMenuCategory::Programs,
        icon_slug: "media",
        launch_target: LaunchTarget::RealPeBundle("vapp-milkytracker@win2k"),
        pe_bundle_id: Some("vapp-milkytracker@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("MilkyTracker\\MilkyTracker.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (800, 600),
    },
    AppCatalogEntry {
        id: "moviemk",
        display_name: "Windows Movie Maker",
        exe_name: "moviemk.exe",
        aliases: &["moviemk", "movie-maker", "moviemaker", "vapp-movie-maker"],
        category: StartMenuCategory::Accessories,
        icon_slug: "media",
        launch_target: LaunchTarget::RealPeBundle("vapp-movie-maker@winxp"),
        pe_bundle_id: Some("vapp-movie-maker@winxp"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Movie Maker\\moviemk.exe"),
        min_edition: WindowsEdition::WinMe,
        max_edition: WindowsEdition::Win7,
        is_inbox: true,
        default_window_size: (900, 640),
    },
    AppCatalogEntry {
        id: "msimn",
        display_name: "Outlook Express",
        exe_name: "msimn.exe",
        aliases: &["msimn", "outlook-express", "vapp-outlook-express"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-outlook-express@win2k"),
        pe_bundle_id: Some("vapp-outlook-express@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Outlook Express\\msimn.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::WinXp,
        is_inbox: true,
        default_window_size: (880, 620),
    },
    AppCatalogEntry {
        id: "wmplayer",
        display_name: "Windows Media Player",
        exe_name: "wmplayer.exe",
        aliases: &["wmplayer", "windows-media-player", "vapp-windows-media-player"],
        category: StartMenuCategory::Accessories,
        icon_slug: "media",
        launch_target: LaunchTarget::RealPeBundle("vapp-windows-media-player@winxp"),
        pe_bundle_id: Some("vapp-windows-media-player@winxp"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Windows Media Player\\wmplayer.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (820, 560),
    },
    AppCatalogEntry {
        id: "photoviewer",
        display_name: "Windows Photo Viewer",
        exe_name: "PhotoViewer.dll",
        aliases: &[
            "photoviewer",
            "photoviewer.exe",
            "windows-photo-viewer",
            "imagingdevices.exe",
            "vapp-windows-photo-viewer",
        ],
        category: StartMenuCategory::Programs,
        icon_slug: "paint",
        launch_target: LaunchTarget::RealPeBundle("vapp-windows-photo-viewer@win7"),
        pe_bundle_id: Some("vapp-windows-photo-viewer@win7"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Windows Photo Viewer\\PhotoViewer.dll"),
        min_edition: WindowsEdition::WinVista,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (840, 600),
    },
    AppCatalogEntry {
        id: "atomicftp",
        display_name: "AtomicFTP",
        exe_name: "atomicftp.exe",
        aliases: &["atomicftp", "vapp-atomicftp"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-atomicftp@win2k"),
        pe_bundle_id: Some("vapp-atomicftp@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("AtomicFTP\\atomicftp.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (680, 480),
    },
    AppCatalogEntry {
        id: "atomicweb",
        display_name: "AtomicWeb",
        exe_name: "atomicweb.exe",
        aliases: &["atomicweb", "vapp-atomicweb"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-atomicweb@win2k"),
        pe_bundle_id: Some("vapp-atomicweb@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("AtomicWeb\\atomicweb.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (680, 480),
    },
    AppCatalogEntry {
        id: "hpsw",
        display_name: "HP Software",
        exe_name: "hpsw.exe",
        aliases: &["hpsw", "vapp-hpsw"],
        category: StartMenuCategory::Programs,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::RealPeBundle("vapp-hpsw@win2k"),
        pe_bundle_id: Some("vapp-hpsw@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("HPSW\\hpsw.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win7,
        is_inbox: false,
        default_window_size: (700, 500),
    },
    AppCatalogEntry {
        id: "jasspa",
        display_name: "JASSPA MicroEmacs",
        exe_name: "me32.exe",
        aliases: &["jasspa", "jasspa.exe", "microemacs", "me32", "vapp-jasspa"],
        category: StartMenuCategory::Programs,
        icon_slug: "notepad",
        launch_target: LaunchTarget::RealPeBundle("vapp-jasspa@win2k"),
        pe_bundle_id: Some("vapp-jasspa@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("JASSPA\\me32.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (760, 540),
    },
    AppCatalogEntry {
        id: "madonion",
        display_name: "MadOnion 3DMark",
        exe_name: "3DMark2000.exe",
        aliases: &["madonion", "madonion.exe", "3dmark", "3dmark2000", "vapp-madonion"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::RealPeBundle("vapp-madonion@win2k"),
        pe_bundle_id: Some("vapp-madonion@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("MadOnion.com\\3DMark2000\\3DMark2000.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::WinXp,
        is_inbox: false,
        default_window_size: (800, 600),
    },
    AppCatalogEntry {
        id: "messenger",
        display_name: "MSN Messenger",
        exe_name: "msmsgs.exe",
        aliases: &["messenger", "msmsgs", "vapp-messenger"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-messenger@winme"),
        pe_bundle_id: Some("vapp-messenger@winme"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Messenger\\msmsgs.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::WinXp,
        is_inbox: true,
        default_window_size: (360, 540),
    },
    AppCatalogEntry {
        id: "microsoft-chat",
        display_name: "Microsoft Chat",
        exe_name: "CChat.exe",
        aliases: &["microsoft-chat", "cchat", "vapp-microsoft-chat"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-microsoft-chat@win98"),
        pe_bundle_id: Some("vapp-microsoft-chat@win98"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Microsoft Chat\\CChat.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::WinMe,
        is_inbox: false,
        default_window_size: (740, 520),
    },
    AppCatalogEntry {
        id: "msn-gaming-zone",
        display_name: "MSN Gaming Zone",
        exe_name: "zclientm.exe",
        aliases: &["msn-gaming-zone", "zclientm", "vapp-msn-gaming-zone"],
        category: StartMenuCategory::Games,
        icon_slug: "games",
        launch_target: LaunchTarget::RealPeBundle("vapp-msn-gaming-zone@winme"),
        pe_bundle_id: Some("vapp-msn-gaming-zone@winme"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("MSN Gaming Zone\\Windows\\zclientm.exe"),
        min_edition: WindowsEdition::WinMe,
        max_edition: WindowsEdition::WinXp,
        is_inbox: true,
        default_window_size: (720, 520),
    },
    AppCatalogEntry {
        id: "nethack",
        display_name: "NetHack",
        exe_name: "NetHackW.exe",
        aliases: &["nethack", "nethack.exe", "nethackw", "vapp-nethack"],
        category: StartMenuCategory::Games,
        icon_slug: "games",
        launch_target: LaunchTarget::RealPeBundle("vapp-nethack@win2k"),
        pe_bundle_id: Some("vapp-nethack@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("NetHack\\NetHackW.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (800, 600),
    },
    AppCatalogEntry {
        id: "netmeeting",
        display_name: "Microsoft NetMeeting",
        exe_name: "conf.exe",
        aliases: &["netmeeting", "conf", "vapp-netmeeting"],
        category: StartMenuCategory::Accessories,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-netmeeting@win2k"),
        pe_bundle_id: Some("vapp-netmeeting@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("NetMeeting\\conf.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::WinXp,
        is_inbox: true,
        default_window_size: (520, 440),
    },
    AppCatalogEntry {
        id: "netshow",
        display_name: "Microsoft NetShow",
        exe_name: "nsplayer.exe",
        aliases: &["netshow", "nsplayer", "vapp-netshow"],
        category: StartMenuCategory::Accessories,
        icon_slug: "media",
        launch_target: LaunchTarget::RealPeBundle("vapp-netshow@win95"),
        pe_bundle_id: Some("vapp-netshow@win95"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Microsoft NetShow\\Player\\nsplayer.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win98,
        is_inbox: false,
        default_window_size: (640, 480),
    },
    AppCatalogEntry {
        id: "notepadpp",
        display_name: "Notepad++",
        exe_name: "notepad++.exe",
        aliases: &["notepadpp", "notepad++", "npp", "vapp-notepadpp"],
        category: StartMenuCategory::Accessories,
        icon_slug: "notepad",
        launch_target: LaunchTarget::RealPeBundle("vapp-notepadpp@win2k"),
        pe_bundle_id: Some("vapp-notepadpp@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Notepad++\\notepad++.exe"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (880, 620),
    },
    AppCatalogEntry {
        id: "online-services",
        display_name: "Online Services",
        exe_name: "online.exe",
        aliases: &["online-services", "vapp-online-services"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-online-services@winme"),
        pe_bundle_id: Some("vapp-online-services@winme"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Online Services\\online.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::WinMe,
        is_inbox: true,
        default_window_size: (640, 480),
    },
    AppCatalogEntry {
        id: "oracle-java",
        display_name: "Oracle Java",
        exe_name: "javaw.exe",
        aliases: &["oracle-java", "java", "java.exe", "javaw", "vapp-oracle-java"],
        category: StartMenuCategory::Programs,
        icon_slug: "executable",
        launch_target: LaunchTarget::RealPeBundle("vapp-oracle-java@win7"),
        pe_bundle_id: Some("vapp-oracle-java@win7"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Oracle\\Java\\bin\\javaw.exe"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (760, 540),
    },
    AppCatalogEntry {
        id: "pce",
        display_name: "PCE Emulator",
        exe_name: "pce-ibmpc.exe",
        aliases: &["pce", "pce.exe", "pce-ibmpc", "vapp-pce"],
        category: StartMenuCategory::Programs,
        icon_slug: "computer",
        launch_target: LaunchTarget::RealPeBundle("vapp-pce@win2k"),
        pe_bundle_id: Some("vapp-pce@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("PCE\\pce-ibmpc.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (720, 480),
    },
    AppCatalogEntry {
        id: "picoxt",
        display_name: "PicoXT",
        exe_name: "picoxt.exe",
        aliases: &["picoxt", "vapp-picoxt"],
        category: StartMenuCategory::Programs,
        icon_slug: "computer",
        launch_target: LaunchTarget::RealPeBundle("vapp-picoxt@win2k"),
        pe_bundle_id: Some("vapp-picoxt@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("PicoXT\\picoxt.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (720, 480),
    },
    AppCatalogEntry {
        id: "plus",
        display_name: "Microsoft Plus!",
        exe_name: "themes.exe",
        aliases: &["plus", "plus!", "themes", "vapp-plus"],
        category: StartMenuCategory::Programs,
        icon_slug: "accessories",
        launch_target: LaunchTarget::RealPeBundle("vapp-plus@winme"),
        pe_bundle_id: Some("vapp-plus@winme"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Plus!\\themes.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::WinMe,
        is_inbox: false,
        default_window_size: (640, 480),
    },
    AppCatalogEntry {
        id: "real",
        display_name: "RealPlayer",
        exe_name: "realplay.exe",
        aliases: &["real", "realplayer", "realplay", "vapp-real"],
        category: StartMenuCategory::Programs,
        icon_slug: "media",
        launch_target: LaunchTarget::RealPeBundle("vapp-real@win95"),
        pe_bundle_id: Some("vapp-real@win95"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Real\\RealPlayer\\realplay.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::WinXp,
        is_inbox: false,
        default_window_size: (640, 460),
    },
    AppCatalogEntry {
        id: "skifree",
        display_name: "SkiFree",
        exe_name: "ski32.exe",
        aliases: &["skifree", "skifree.exe", "ski32", "vapp-skifree"],
        category: StartMenuCategory::Games,
        icon_slug: "skifree",
        launch_target: LaunchTarget::RealPeBundle("vapp-skifree@win32-freeware"),
        pe_bundle_id: Some("vapp-skifree@win32-freeware"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("SkiFree\\ski32.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (560, 480),
    },
    AppCatalogEntry {
        id: "superpi",
        display_name: "Super PI",
        exe_name: "super_pi.exe",
        aliases: &["superpi", "superpi.exe", "super_pi", "vapp-superpi"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::RealPeBundle("vapp-superpi@win95"),
        pe_bundle_id: Some("vapp-superpi@win95"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("SuperPI\\super_pi.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (440, 360),
    },
    AppCatalogEntry {
        id: "vfp",
        display_name: "Visual FoxPro",
        exe_name: "vfp.exe",
        aliases: &["vfp", "foxpro", "vapp-vfp"],
        category: StartMenuCategory::Programs,
        icon_slug: "executable",
        launch_target: LaunchTarget::RealPeBundle("vapp-vfp@winnt351"),
        pe_bundle_id: Some("vapp-vfp@winnt351"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("VFP\\vfp.exe"),
        min_edition: WindowsEdition::WinNt351,
        max_edition: WindowsEdition::WinXp,
        is_inbox: false,
        default_window_size: (860, 620),
    },
    AppCatalogEntry {
        id: "websvr",
        display_name: "Personal Web Server",
        exe_name: "pws.exe",
        aliases: &["websvr", "pws", "vapp-websvr"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-websvr@winme"),
        pe_bundle_id: Some("vapp-websvr@winme"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("WebSvr\\pws.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::WinMe,
        is_inbox: false,
        default_window_size: (640, 440),
    },
    AppCatalogEntry {
        id: "winamp",
        display_name: "Winamp",
        exe_name: "winamp.exe",
        aliases: &["winamp", "vapp-winamp"],
        category: StartMenuCategory::Programs,
        icon_slug: "media",
        launch_target: LaunchTarget::RealPeBundle("vapp-winamp@win2k"),
        pe_bundle_id: Some("vapp-winamp@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Winamp\\winamp.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (550, 350),
    },
    AppCatalogEntry {
        id: "windows-accessories",
        display_name: "Windows Accessories",
        exe_name: "accessories.exe",
        aliases: &["windows-accessories", "vapp-windows-accessories"],
        category: StartMenuCategory::Accessories,
        icon_slug: "accessories",
        launch_target: LaunchTarget::RealPeBundle("vapp-windows-accessories@winxp"),
        pe_bundle_id: Some("vapp-windows-accessories@winxp"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Windows Accessories\\accessories.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (680, 480),
    },
    AppCatalogEntry {
        id: "windows-mail",
        display_name: "Windows Mail",
        exe_name: "WinMail.exe",
        aliases: &["windows-mail", "winmail", "vapp-windows-mail"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-windows-mail@win7"),
        pe_bundle_id: Some("vapp-windows-mail@win7"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Windows Mail\\WinMail.exe"),
        min_edition: WindowsEdition::WinVista,
        max_edition: WindowsEdition::Win10,
        is_inbox: true,
        default_window_size: (880, 620),
    },
    AppCatalogEntry {
        id: "windows-messaging",
        display_name: "Windows Messaging",
        exe_name: "exchng32.exe",
        aliases: &["windows-messaging", "exchng32", "vapp-windows-messaging"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-windows-messaging@win95"),
        pe_bundle_id: Some("vapp-windows-messaging@win95"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Windows Messaging\\exchng32.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win98,
        is_inbox: true,
        default_window_size: (760, 540),
    },
    AppCatalogEntry {
        id: "windows-sidebar",
        display_name: "Windows Sidebar",
        exe_name: "sidebar.exe",
        aliases: &["windows-sidebar", "sidebar", "vapp-windows-sidebar"],
        category: StartMenuCategory::Accessories,
        icon_slug: "accessories",
        launch_target: LaunchTarget::RealPeBundle("vapp-windows-sidebar@win7"),
        pe_bundle_id: Some("vapp-windows-sidebar@win7"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Windows Sidebar\\sidebar.exe"),
        min_edition: WindowsEdition::WinVista,
        max_edition: WindowsEdition::Win7,
        is_inbox: true,
        default_window_size: (260, 620),
    },
    AppCatalogEntry {
        id: "winrar",
        display_name: "WinRAR",
        exe_name: "WinRAR.exe",
        aliases: &["winrar", "vapp-winrar"],
        category: StartMenuCategory::Programs,
        icon_slug: "file-manager",
        launch_target: LaunchTarget::RealPeBundle("vapp-winrar@win7"),
        pe_bundle_id: Some("vapp-winrar@win7"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("WinRAR\\WinRAR.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (780, 540),
    },
    AppCatalogEntry {
        id: "winzip",
        display_name: "WinZip",
        exe_name: "winzip32.exe",
        aliases: &["winzip", "winzip.exe", "winzip32", "vapp-winzip"],
        category: StartMenuCategory::Programs,
        icon_slug: "file-manager",
        launch_target: LaunchTarget::RealPeBundle("vapp-winzip@win2k"),
        pe_bundle_id: Some("vapp-winzip@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("WinZip\\winzip32.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (740, 520),
    },
    AppCatalogEntry {
        id: "xaos",
        display_name: "XaoS",
        exe_name: "xaos.exe",
        aliases: &["xaos", "vapp-xaos"],
        category: StartMenuCategory::Programs,
        icon_slug: "paint",
        launch_target: LaunchTarget::RealPeBundle("vapp-xaos@win2k-3.1"),
        pe_bundle_id: Some("vapp-xaos@win2k-3.1"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("XaoS\\xaos.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (720, 540),
    },
    AppCatalogEntry {
        id: "gimp",
        display_name: "GIMP 2.0",
        exe_name: "gimp-2.0.exe",
        aliases: &["gimp", "gimp.exe", "vapp-gimp"],
        category: StartMenuCategory::Programs,
        icon_slug: "paint",
        launch_target: LaunchTarget::RealPeBundle("vapp-gimp@win2k-2.0"),
        pe_bundle_id: Some("vapp-gimp@win2k-2.0"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("GIMP-2.0\\bin\\gimp-2.0.exe"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (960, 680),
    },
    AppCatalogEntry {
        id: "vlc",
        display_name: "VLC Media Player",
        exe_name: "vlc.exe",
        aliases: &["vlc", "vapp-vlc"],
        category: StartMenuCategory::Programs,
        icon_slug: "media",
        launch_target: LaunchTarget::RealPeBundle("vapp-vlc@win2k"),
        pe_bundle_id: Some("vapp-vlc@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("VideoLAN\\VLC\\vlc.exe"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (820, 560),
    },
    AppCatalogEntry {
        id: "povray",
        display_name: "POV-Ray 3.5",
        exe_name: "pvengine.exe",
        aliases: &["povray", "povray.exe", "pvengine", "vapp-povray"],
        category: StartMenuCategory::Programs,
        icon_slug: "paint",
        launch_target: LaunchTarget::RealPeBundle("vapp-povray@win95-3.5"),
        pe_bundle_id: Some("vapp-povray@win95-3.5"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("POV-Ray for Windows v3.5\\bin\\pvengine.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (900, 640),
    },
    AppCatalogEntry {
        id: "retrozilla",
        display_name: "RetroZilla (ProtoWeb)",
        exe_name: "retrozilla.exe",
        aliases: &["retrozilla", "vapp-retrozilla"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-retrozilla@win2k"),
        pe_bundle_id: Some("vapp-retrozilla@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("RetroZilla-ProtoWeb\\retrozilla.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (960, 680),
    },
    AppCatalogEntry {
        id: "kmforwin2k",
        display_name: "K-Meleon",
        exe_name: "k-meleon.exe",
        aliases: &["kmforwin2k", "kmeleon", "k-meleon", "vapp-kmforwin2k"],
        category: StartMenuCategory::Programs,
        icon_slug: "browser",
        launch_target: LaunchTarget::RealPeBundle("vapp-kmforwin2k@win2k"),
        pe_bundle_id: Some("vapp-kmforwin2k@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("K-Meleon\\k-meleon.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (940, 660),
    },
    AppCatalogEntry {
        id: "python",
        display_name: "Python 2.0",
        exe_name: "python.exe",
        aliases: &["python", "python20", "vapp-python"],
        category: StartMenuCategory::Programs,
        icon_slug: "executable",
        launch_target: LaunchTarget::RealPeBundle("vapp-python@win2k"),
        pe_bundle_id: Some("vapp-python@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Python20\\python.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (720, 480),
    },
    AppCatalogEntry {
        id: "borland",
        display_name: "Borland Development Suite",
        exe_name: "bcc32.exe",
        aliases: &["borland", "bcc32", "vapp-borland"],
        category: StartMenuCategory::Programs,
        icon_slug: "executable",
        launch_target: LaunchTarget::RealPeBundle("vapp-borland@win2k"),
        pe_bundle_id: Some("vapp-borland@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Borland\\BCC55\\Bin\\bcc32.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (760, 520),
    },
    AppCatalogEntry {
        id: "microsoft-office",
        display_name: "Microsoft Office",
        exe_name: "WINWORD.EXE",
        aliases: &["microsoft-office", "winword", "excel", "powerpnt", "vapp-microsoft-office"],
        category: StartMenuCategory::Programs,
        icon_slug: "write",
        launch_target: LaunchTarget::RealPeBundle("vapp-microsoft-office@winme"),
        pe_bundle_id: Some("vapp-microsoft-office@winme"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Microsoft Office\\Office\\WINWORD.EXE"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (960, 680),
    },
    AppCatalogEntry {
        id: "inferno",
        display_name: "Inferno OS",
        exe_name: "emu.exe",
        aliases: &["inferno", "emu", "vapp-inferno"],
        category: StartMenuCategory::Programs,
        icon_slug: "computer",
        launch_target: LaunchTarget::RealPeBundle("vapp-inferno@win2k"),
        pe_bundle_id: Some("vapp-inferno@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Inferno\\Nt\\386\\bin\\emu.exe"),
        min_edition: WindowsEdition::WinNt4,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (800, 600),
    },
    AppCatalogEntry {
        id: "actor",
        display_name: "Actor for Windows",
        exe_name: "actor.exe",
        aliases: &["actor", "vapp-actor"],
        category: StartMenuCategory::Programs,
        icon_slug: "executable",
        launch_target: LaunchTarget::RealPeBundle("vapp-actor@win30"),
        pe_bundle_id: Some("vapp-actor@win30"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Actor\\actor.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::WinMe,
        is_inbox: false,
        default_window_size: (740, 520),
    },
    AppCatalogEntry {
        id: "devstudio",
        display_name: "Microsoft DevStudio",
        exe_name: "msdev.exe",
        aliases: &["devstudio", "msdev", "vapp-devstudio"],
        category: StartMenuCategory::Programs,
        icon_slug: "executable",
        launch_target: LaunchTarget::RealPeBundle("vapp-devstudio@winme"),
        pe_bundle_id: Some("vapp-devstudio@winme"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("DevStudio\\SharedIDE\\BIN\\msdev.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::WinXp,
        is_inbox: false,
        default_window_size: (960, 680),
    },
    AppCatalogEntry {
        id: "vbados",
        display_name: "VBA DOS",
        exe_name: "vbados.exe",
        aliases: &["vbados", "vapp-vbados"],
        category: StartMenuCategory::Programs,
        icon_slug: "executable",
        launch_target: LaunchTarget::RealPeBundle("vapp-vbados@win95"),
        pe_bundle_id: Some("vapp-vbados@win95"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("VBADOS\\vbados.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::WinXp,
        is_inbox: false,
        default_window_size: (720, 480),
    },
    AppCatalogEntry {
        id: "bowep",
        display_name: "Best of Windows Entertainment Pack",
        exe_name: "bowep.exe",
        aliases: &["bowep", "entertainment-pack", "vapp-bowep"],
        category: StartMenuCategory::Games,
        icon_slug: "games",
        launch_target: LaunchTarget::RealPeBundle("vapp-bowep@win30"),
        pe_bundle_id: Some("vapp-bowep@win30"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("BOWEP\\bowep.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::WinXp,
        is_inbox: false,
        default_window_size: (640, 480),
    },
    AppCatalogEntry {
        id: "microsoft-games",
        display_name: "Microsoft Games",
        exe_name: "msgames.exe",
        aliases: &["microsoft-games", "msgames", "vapp-microsoft-games"],
        category: StartMenuCategory::Games,
        icon_slug: "games",
        launch_target: LaunchTarget::RealPeBundle("vapp-microsoft-games@win95"),
        pe_bundle_id: Some("vapp-microsoft-games@win95"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("Microsoft Games\\msgames.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win7,
        is_inbox: false,
        default_window_size: (640, 480),
    },
    AppCatalogEntry {
        id: "dos-games",
        display_name: "DOS Games & Demos",
        exe_name: "dosgames.exe",
        aliases: &["dos-games", "dosgames", "vapp-dos-games"],
        category: StartMenuCategory::Games,
        icon_slug: "games",
        launch_target: LaunchTarget::RealPeBundle("vapp-dos-games@msdos"),
        pe_bundle_id: Some("vapp-dos-games@msdos"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("DOS Games\\dosgames.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::WinXp,
        is_inbox: false,
        default_window_size: (640, 480),
    },
    AppCatalogEntry {
        id: "hashtab",
        display_name: "HashTab Shell Extension",
        exe_name: "HashTab.dll",
        aliases: &["hashtab", "hashtab.exe", "vapp-hashtab"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::RealPeBundle("vapp-hashtab@win7"),
        pe_bundle_id: Some("vapp-hashtab@win7"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("HashTab Shell Extension\\HashTab.dll"),
        min_edition: WindowsEdition::WinXp,
        max_edition: WindowsEdition::Win11,
        is_inbox: false,
        default_window_size: (480, 380),
    },
    // ------------------------------------------------------------------------
    // 2. Real Inbox Windows Utilities Across Win 3.1 Through Win 11
    //    (LaunchTarget::NativeRustApp + optional real PE bundle fallback)
    // ------------------------------------------------------------------------
    AppCatalogEntry {
        id: "notepad",
        display_name: "Notepad",
        exe_name: "notepad.exe",
        aliases: &["notepad", "vapp-notepad", "win2k-notepad", "win7-notepad", "win10-notepad", "win11-notepad"],
        category: StartMenuCategory::Accessories,
        icon_slug: "notepad",
        launch_target: LaunchTarget::NativeRustApp("notepad"),
        pe_bundle_id: Some("vapp-notepad@winxp"),
        edition_pe_bundles: NOTEPAD_BUNDLES,
        install_path: InstallPathRule::PerEdition {
            overrides: NOTEPAD_PATHS,
            default_path: "C:\\WINDOWS\\System32\\notepad.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (640, 460),
    },
    AppCatalogEntry {
        id: "calc",
        display_name: "Calculator",
        exe_name: "calc.exe",
        aliases: &["calc", "calculator", "win2k-calc", "win7-calc"],
        category: StartMenuCategory::Accessories,
        icon_slug: "calc",
        launch_target: LaunchTarget::NativeRustApp("calc"),
        pe_bundle_id: Some("win2k-calc@winxp"),
        edition_pe_bundles: CALC_BUNDLES,
        install_path: InstallPathRule::PerEdition {
            overrides: CALC_PATHS,
            default_path: "C:\\WINDOWS\\System32\\calc.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (320, 380),
    },
    AppCatalogEntry {
        id: "mspaint",
        display_name: "Paint",
        exe_name: "mspaint.exe",
        aliases: &["mspaint", "paint", "pbrush", "pbrush.exe", "vapp-mspaint", "winxp-mspaint"],
        category: StartMenuCategory::Accessories,
        icon_slug: "paint",
        launch_target: LaunchTarget::NativeRustApp("mspaint"),
        pe_bundle_id: Some("vapp-mspaint@winxp"),
        edition_pe_bundles: &[(WindowsEdition::WinXp, "winxp-mspaint@winxp")],
        install_path: InstallPathRule::PerEdition {
            overrides: MSPAINT_PATHS,
            default_path: "C:\\WINDOWS\\System32\\mspaint.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (820, 580),
    },
    AppCatalogEntry {
        id: "wordpad",
        display_name: "WordPad",
        exe_name: "wordpad.exe",
        aliases: &["wordpad", "write", "write.exe", "vapp-wordpad", "winxp-wordpad"],
        category: StartMenuCategory::Accessories,
        icon_slug: "write",
        launch_target: LaunchTarget::NativeRustApp("wordpad"),
        pe_bundle_id: Some("vapp-wordpad@winxp"),
        edition_pe_bundles: WORDPAD_BUNDLES,
        install_path: InstallPathRule::PerEdition {
            overrides: WORDPAD_PATHS,
            default_path: "C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (780, 560),
    },
    AppCatalogEntry {
        id: "charmap",
        display_name: "Character Map",
        exe_name: "charmap.exe",
        aliases: &["charmap", "vapp-charmap", "winxp-charmap"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "charmap",
        launch_target: LaunchTarget::NativeRustApp("charmap"),
        pe_bundle_id: Some("vapp-charmap@winxp"),
        edition_pe_bundles: &[(WindowsEdition::WinXp, "winxp-charmap@winxp")],
        install_path: InstallPathRule::PerEdition {
            overrides: CHARMAP_PATHS,
            default_path: "C:\\WINDOWS\\System32\\charmap.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (560, 460),
    },
    AppCatalogEntry {
        id: "cmd",
        display_name: "Command Prompt",
        exe_name: "cmd.exe",
        aliases: &["cmd", "command", "command.com", "vapp-cmd", "winxp-cmd", "win7-cmd", "win10-cmd", "win11-cmd"],
        category: StartMenuCategory::Accessories,
        icon_slug: "terminal",
        launch_target: LaunchTarget::NativeRustApp("cmd"),
        pe_bundle_id: Some("vapp-cmd@winxp"),
        edition_pe_bundles: CMD_BUNDLES,
        install_path: InstallPathRule::PerEdition {
            overrides: CMD_PATHS,
            default_path: "C:\\WINDOWS\\System32\\cmd.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (680, 440),
    },
    AppCatalogEntry {
        id: "powershell",
        display_name: "Windows PowerShell",
        exe_name: "powershell.exe",
        aliases: &["powershell", "pwsh", "pwsh.exe", "windows-powershell", "win11-powershell"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "terminal",
        launch_target: LaunchTarget::NativeRustApp("powershell"),
        pe_bundle_id: Some("win11-powershell@win11"),
        edition_pe_bundles: &[(WindowsEdition::Win11, "win11-powershell@win11")],
        install_path: InstallPathRule::PerEdition {
            overrides: POWERSHELL_PATHS,
            default_path: "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        },
        min_edition: WindowsEdition::WinXp,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (740, 480),
    },
    AppCatalogEntry {
        id: "taskmgr",
        display_name: "Task Manager",
        exe_name: "taskmgr.exe",
        aliases: &["taskmgr", "taskman", "taskman.exe", "vapp-taskmgr", "win2k-taskmgr"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "taskmgr",
        launch_target: LaunchTarget::NativeRustApp("taskmgr"),
        pe_bundle_id: Some("vapp-taskmgr@winxp"),
        edition_pe_bundles: TASKMGR_BUNDLES,
        install_path: InstallPathRule::PerEdition {
            overrides: TASKMGR_PATHS,
            default_path: "C:\\WINDOWS\\System32\\taskmgr.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (680, 520),
    },
    AppCatalogEntry {
        id: "control",
        display_name: "Control Panel",
        exe_name: "control.exe",
        aliases: &["control", "controlpanel", "ms-settings:"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "settings",
        launch_target: LaunchTarget::NativeRustApp("control"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::PerEdition {
            overrides: CONTROL_PATHS,
            default_path: "C:\\WINDOWS\\System32\\control.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (760, 540),
    },
    AppCatalogEntry {
        id: "regedit",
        display_name: "Registry Editor",
        exe_name: "regedit.exe",
        aliases: &["regedit", "regedt32", "regedt32.exe", "vapp-regedit", "win2k-regedit"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "regedit",
        launch_target: LaunchTarget::NativeRustApp("regedit"),
        pe_bundle_id: Some("vapp-regedit@winxp"),
        edition_pe_bundles: REGEDIT_BUNDLES,
        install_path: InstallPathRule::PerEdition {
            overrides: REGEDIT_PATHS,
            default_path: "C:\\WINDOWS\\regedit.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (800, 560),
    },
    AppCatalogEntry {
        id: "winver",
        display_name: "About Windows",
        exe_name: "winver.exe",
        aliases: &["winver", "vapp-winver", "winxp-winver"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "info",
        launch_target: LaunchTarget::NativeRustApp("winver"),
        pe_bundle_id: Some("vapp-winver@winxp"),
        edition_pe_bundles: &[(WindowsEdition::WinXp, "winxp-winver@winxp")],
        install_path: InstallPathRule::SystemDir("winver.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (420, 320),
    },
    AppCatalogEntry {
        id: "explorer",
        display_name: "Windows Explorer",
        exe_name: "explorer.exe",
        aliases: &["explorer", "file-explorer", "vapp-explorer"],
        category: StartMenuCategory::Accessories,
        icon_slug: "file-manager",
        launch_target: LaunchTarget::NativeRustApp("explorer"),
        pe_bundle_id: Some("vapp-explorer@winxp"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::PerEdition {
            overrides: EXPLORER_PATHS,
            default_path: "C:\\WINDOWS\\explorer.exe",
        },
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (840, 560),
    },
    AppCatalogEntry {
        id: "dxdiag",
        display_name: "DirectX Diagnostic Tool",
        exe_name: "dxdiag.exe",
        aliases: &["dxdiag", "vapp-dxdiag", "winxp-dxdiag"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::NativeRustApp("dxdiag"),
        pe_bundle_id: Some("vapp-dxdiag@winxp"),
        edition_pe_bundles: &[(WindowsEdition::WinXp, "winxp-dxdiag@winxp")],
        install_path: InstallPathRule::SystemDir("dxdiag.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (680, 520),
    },
    AppCatalogEntry {
        id: "sol",
        display_name: "Solitaire",
        exe_name: "sol.exe",
        aliases: &["sol", "solitaire", "solitaire.exe", "vapp-sol", "win2k-sol"],
        category: StartMenuCategory::Games,
        icon_slug: "solitaire",
        launch_target: LaunchTarget::NativeRustApp("sol"),
        pe_bundle_id: Some("vapp-sol@winxp"),
        edition_pe_bundles: SOL_BUNDLES,
        install_path: InstallPathRule::PerEdition {
            overrides: SOL_PATHS,
            default_path: "C:\\WINDOWS\\System32\\sol.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (660, 480),
    },
    AppCatalogEntry {
        id: "winmine",
        display_name: "Minesweeper",
        exe_name: "winmine.exe",
        aliases: &["winmine", "minesweeper", "minesweeper.exe", "vapp-winmine", "win2k-winmine"],
        category: StartMenuCategory::Games,
        icon_slug: "minesweeper",
        launch_target: LaunchTarget::NativeRustApp("winmine"),
        pe_bundle_id: Some("vapp-winmine@winxp"),
        edition_pe_bundles: WINMINE_BUNDLES,
        install_path: InstallPathRule::PerEdition {
            overrides: WINMINE_PATHS,
            default_path: "C:\\WINDOWS\\System32\\winmine.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (320, 360),
    },
    AppCatalogEntry {
        id: "freecell",
        display_name: "FreeCell",
        exe_name: "freecell.exe",
        aliases: &["freecell", "vapp-freecell", "win2k-freecell"],
        category: StartMenuCategory::Games,
        icon_slug: "solitaire",
        launch_target: LaunchTarget::NativeRustApp("freecell"),
        pe_bundle_id: Some("vapp-freecell@winxp"),
        edition_pe_bundles: FREECELL_BUNDLES,
        install_path: InstallPathRule::PerEdition {
            overrides: FREECELL_PATHS,
            default_path: "C:\\WINDOWS\\System32\\freecell.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (660, 480),
    },
    AppCatalogEntry {
        id: "mshearts",
        display_name: "Hearts",
        exe_name: "mshearts.exe",
        aliases: &["mshearts", "hearts", "hearts.exe", "vapp-mshearts", "winxp-mshearts"],
        category: StartMenuCategory::Games,
        icon_slug: "hearts",
        launch_target: LaunchTarget::NativeRustApp("mshearts"),
        pe_bundle_id: Some("vapp-mshearts@winxp"),
        edition_pe_bundles: &[(WindowsEdition::WinXp, "winxp-mshearts@winxp")],
        install_path: InstallPathRule::PerEdition {
            overrides: MSHEARTS_PATHS,
            default_path: "C:\\WINDOWS\\System32\\mshearts.exe",
        },
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (660, 480),
    },
    AppCatalogEntry {
        id: "spider",
        display_name: "Spider Solitaire",
        exe_name: "spider.exe",
        aliases: &["spider", "spidersolitaire.exe", "vapp-spider", "winxp-spider"],
        category: StartMenuCategory::Games,
        icon_slug: "solitaire",
        launch_target: LaunchTarget::NativeRustApp("spider"),
        pe_bundle_id: Some("vapp-spider@winxp"),
        edition_pe_bundles: &[(WindowsEdition::WinXp, "winxp-spider@winxp")],
        install_path: InstallPathRule::PerEdition {
            overrides: SPIDER_PATHS,
            default_path: "C:\\WINDOWS\\System32\\spider.exe",
        },
        min_edition: WindowsEdition::WinMe,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (740, 520),
    },
    AppCatalogEntry {
        id: "pinball",
        display_name: "3D Pinball Space Cadet",
        exe_name: "PINBALL.EXE",
        aliases: &["pinball", "vapp-pinball", "winxp-pinball"],
        category: StartMenuCategory::Games,
        icon_slug: "games",
        launch_target: LaunchTarget::NativeRustApp("pinball"),
        pe_bundle_id: Some("vapp-pinball@winxp"),
        edition_pe_bundles: &[(WindowsEdition::WinXp, "winxp-pinball@winxp")],
        install_path: InstallPathRule::PerEdition {
            overrides: PINBALL_PATHS,
            default_path: "C:\\Program Files\\Windows NT\\Pinball\\PINBALL.EXE",
        },
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::WinXp,
        is_inbox: true,
        default_window_size: (620, 460),
    },
    AppCatalogEntry {
        id: "mplay32",
        display_name: "Media Player",
        exe_name: "mplay32.exe",
        aliases: &["mplay32", "mplayer", "mplayer.exe", "winxp-mplay32"],
        category: StartMenuCategory::Accessories,
        icon_slug: "media",
        launch_target: LaunchTarget::NativeRustApp("mplay32"),
        pe_bundle_id: Some("winxp-mplay32@winxp"),
        edition_pe_bundles: &[(WindowsEdition::WinXp, "winxp-mplay32@winxp")],
        install_path: InstallPathRule::SystemDir("mplay32.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::WinXp,
        is_inbox: true,
        default_window_size: (460, 220),
    },
    AppCatalogEntry {
        id: "sndrec32",
        display_name: "Sound Recorder",
        exe_name: "sndrec32.exe",
        aliases: &["sndrec32", "soundrec", "soundrec.exe", "vapp-sndrec32"],
        category: StartMenuCategory::Accessories,
        icon_slug: "volume",
        launch_target: LaunchTarget::NativeRustApp("sndrec32"),
        pe_bundle_id: Some("vapp-sndrec32@win2k"),
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("sndrec32.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (380, 180),
    },
    AppCatalogEntry {
        id: "sndvol32",
        display_name: "Volume Control",
        exe_name: "sndvol32.exe",
        aliases: &["sndvol32", "sndvol", "sndvol.exe", "vapp-sndvol32", "winxp-sndvol32"],
        category: StartMenuCategory::Accessories,
        icon_slug: "volume",
        launch_target: LaunchTarget::NativeRustApp("sndvol32"),
        pe_bundle_id: Some("vapp-sndvol32@winxp"),
        edition_pe_bundles: &[(WindowsEdition::WinXp, "winxp-sndvol32@winxp")],
        install_path: InstallPathRule::SystemDir("sndvol32.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (440, 280),
    },
    AppCatalogEntry {
        id: "clipbrd",
        display_name: "ClipBook Viewer",
        exe_name: "clipbrd.exe",
        aliases: &["clipbrd", "clipbook", "winxp-clipbrd"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "accessories",
        launch_target: LaunchTarget::NativeRustApp("clipbrd"),
        pe_bundle_id: Some("winxp-clipbrd@winxp"),
        edition_pe_bundles: &[(WindowsEdition::WinXp, "winxp-clipbrd@winxp")],
        install_path: InstallPathRule::SystemDir("clipbrd.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::WinXp,
        is_inbox: true,
        default_window_size: (540, 380),
    },
    AppCatalogEntry {
        id: "osk",
        display_name: "On-Screen Keyboard",
        exe_name: "osk.exe",
        aliases: &["osk", "winxp-osk"],
        category: StartMenuCategory::Accessories,
        icon_slug: "accessories",
        launch_target: LaunchTarget::NativeRustApp("osk"),
        pe_bundle_id: Some("winxp-osk@winxp"),
        edition_pe_bundles: &[(WindowsEdition::WinXp, "winxp-osk@winxp")],
        install_path: InstallPathRule::SystemDir("osk.exe"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (680, 240),
    },
    AppCatalogEntry {
        id: "snippingtool",
        display_name: "Snipping Tool",
        exe_name: "SnippingTool.exe",
        aliases: &["snippingtool", "win7-snippingtool"],
        category: StartMenuCategory::Accessories,
        icon_slug: "paint",
        launch_target: LaunchTarget::NativeRustApp("snippingtool"),
        pe_bundle_id: Some("win7-snippingtool@win7"),
        edition_pe_bundles: &[(WindowsEdition::Win7, "win7-snippingtool@win7")],
        install_path: InstallPathRule::SystemDir("SnippingTool.exe"),
        min_edition: WindowsEdition::WinVista,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (440, 220),
    },
    AppCatalogEntry {
        id: "magnify",
        display_name: "Magnifier",
        exe_name: "magnify.exe",
        aliases: &["magnify", "magnifier"],
        category: StartMenuCategory::Accessories,
        icon_slug: "accessories",
        launch_target: LaunchTarget::NativeRustApp("magnify"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("magnify.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (420, 160),
    },
    AppCatalogEntry {
        id: "narrator",
        display_name: "Narrator",
        exe_name: "narrator.exe",
        aliases: &["narrator"],
        category: StartMenuCategory::Accessories,
        icon_slug: "accessories",
        launch_target: LaunchTarget::NativeRustApp("narrator"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("narrator.exe"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (440, 260),
    },
    AppCatalogEntry {
        id: "progman",
        display_name: "Program Manager",
        exe_name: "progman.exe",
        aliases: &["progman", "win32-progman"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "computer",
        launch_target: LaunchTarget::NativeRustApp("progman"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::WindowsDir("progman.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::WinXp,
        is_inbox: true,
        default_window_size: (740, 520),
    },
    AppCatalogEntry {
        id: "winfile",
        display_name: "File Manager",
        exe_name: "winfile.exe",
        aliases: &["winfile", "fileman"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "file-manager",
        launch_target: LaunchTarget::NativeRustApp("winfile"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::WindowsDir("winfile.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::WinNt4,
        is_inbox: true,
        default_window_size: (720, 500),
    },
    AppCatalogEntry {
        id: "cardfile",
        display_name: "Cardfile",
        exe_name: "cardfile.exe",
        aliases: &["cardfile"],
        category: StartMenuCategory::Accessories,
        icon_slug: "notepad",
        launch_target: LaunchTarget::NativeRustApp("cardfile"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::WindowsDir("cardfile.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::WinNt4,
        is_inbox: true,
        default_window_size: (520, 380),
    },
    AppCatalogEntry {
        id: "clock",
        display_name: "Clock",
        exe_name: "clock.exe",
        aliases: &["clock"],
        category: StartMenuCategory::Accessories,
        icon_slug: "accessories",
        launch_target: LaunchTarget::NativeRustApp("clock"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::WindowsDir("clock.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::WinNt4,
        is_inbox: true,
        default_window_size: (280, 280),
    },
    AppCatalogEntry {
        id: "winhlp32",
        display_name: "Windows Help",
        exe_name: "winhlp32.exe",
        aliases: &["winhlp32", "winhelp", "winhelp.exe"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "info",
        launch_target: LaunchTarget::NativeRustApp("winhlp32"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::WindowsDir("winhlp32.exe"),
        min_edition: WindowsEdition::Win31,
        max_edition: WindowsEdition::WinXp,
        is_inbox: true,
        default_window_size: (680, 500),
    },
    AppCatalogEntry {
        id: "hh",
        display_name: "HTML Help",
        exe_name: "hh.exe",
        aliases: &["hh", "htmlhelp"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "info",
        launch_target: LaunchTarget::NativeRustApp("hh"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::WindowsDir("hh.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (740, 540),
    },
    AppCatalogEntry {
        id: "mmc",
        display_name: "Microsoft Management Console",
        exe_name: "mmc.exe",
        aliases: &["mmc"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::NativeRustApp("mmc"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("mmc.exe"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (860, 600),
    },
    AppCatalogEntry {
        id: "eventvwr",
        display_name: "Event Viewer",
        exe_name: "eventvwr.exe",
        aliases: &["eventvwr", "eventvwr.msc"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::NativeRustApp("eventvwr"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("eventvwr.exe"),
        min_edition: WindowsEdition::WinNt351,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (860, 580),
    },
    AppCatalogEntry {
        id: "services",
        display_name: "Services",
        exe_name: "services.msc",
        aliases: &["services"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::NativeRustApp("services"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("services.msc"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (840, 560),
    },
    AppCatalogEntry {
        id: "devmgmt",
        display_name: "Device Manager",
        exe_name: "devmgmt.msc",
        aliases: &["devmgmt", "devicemanager"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::NativeRustApp("devmgmt"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("devmgmt.msc"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (740, 540),
    },
    AppCatalogEntry {
        id: "diskmgmt",
        display_name: "Disk Management",
        exe_name: "diskmgmt.msc",
        aliases: &["diskmgmt", "diskmanagement"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::NativeRustApp("diskmgmt"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("diskmgmt.msc"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (820, 560),
    },
    AppCatalogEntry {
        id: "compmgmt",
        display_name: "Computer Management",
        exe_name: "compmgmt.msc",
        aliases: &["compmgmt"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::NativeRustApp("compmgmt"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("compmgmt.msc"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (860, 600),
    },
    AppCatalogEntry {
        id: "perfmon",
        display_name: "Performance Monitor",
        exe_name: "perfmon.exe",
        aliases: &["perfmon", "perfmon.msc"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::NativeRustApp("perfmon"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("perfmon.exe"),
        min_edition: WindowsEdition::WinNt351,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (820, 560),
    },
    AppCatalogEntry {
        id: "msconfig",
        display_name: "System Configuration",
        exe_name: "msconfig.exe",
        aliases: &["msconfig"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::NativeRustApp("msconfig"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("msconfig.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (560, 440),
    },
    AppCatalogEntry {
        id: "msinfo32",
        display_name: "System Information",
        exe_name: "msinfo32.exe",
        aliases: &["msinfo32"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "info",
        launch_target: LaunchTarget::NativeRustApp("msinfo32"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("msinfo32.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (760, 540),
    },
    AppCatalogEntry {
        id: "mstsc",
        display_name: "Remote Desktop Connection",
        exe_name: "mstsc.exe",
        aliases: &["mstsc", "rdp"],
        category: StartMenuCategory::Accessories,
        icon_slug: "computer",
        launch_target: LaunchTarget::NativeRustApp("mstsc"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("mstsc.exe"),
        min_edition: WindowsEdition::WinXp,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (500, 340),
    },
    AppCatalogEntry {
        id: "cleanmgr",
        display_name: "Disk Cleanup",
        exe_name: "cleanmgr.exe",
        aliases: &["cleanmgr"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::NativeRustApp("cleanmgr"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("cleanmgr.exe"),
        min_edition: WindowsEdition::Win98,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (440, 420),
    },
    AppCatalogEntry {
        id: "dfrgui",
        display_name: "Disk Defragmenter",
        exe_name: "dfrgui.exe",
        aliases: &["dfrgui", "dfrg", "dfrg.msc", "defrag"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "system-tools",
        launch_target: LaunchTarget::NativeRustApp("dfrgui"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("dfrgui.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (680, 460),
    },
    AppCatalogEntry {
        id: "sysdm",
        display_name: "System Properties",
        exe_name: "sysdm.cpl",
        aliases: &["sysdm"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "settings",
        launch_target: LaunchTarget::NativeRustApp("sysdm"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("sysdm.cpl"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (460, 500),
    },
    AppCatalogEntry {
        id: "msiexec",
        display_name: "Windows Installer",
        exe_name: "msiexec.exe",
        aliases: &["msiexec"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "executable",
        launch_target: LaunchTarget::NativeRustApp("msiexec"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("msiexec.exe"),
        min_edition: WindowsEdition::Win2k,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (520, 360),
    },
    AppCatalogEntry {
        id: "rundll32",
        display_name: "Windows Host Process (Rundll32)",
        exe_name: "rundll32.exe",
        aliases: &["rundll32"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "executable",
        launch_target: LaunchTarget::NativeRustApp("rundll32"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("rundll32.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (480, 320),
    },
    AppCatalogEntry {
        id: "regsvr32",
        display_name: "Microsoft Register Server",
        exe_name: "regsvr32.exe",
        aliases: &["regsvr32"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "executable",
        launch_target: LaunchTarget::NativeRustApp("regsvr32"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::SystemDir("regsvr32.exe"),
        min_edition: WindowsEdition::Win95,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (420, 220),
    },
    AppCatalogEntry {
        id: "wt",
        display_name: "Windows Terminal",
        exe_name: "wt.exe",
        aliases: &["wt", "windows-terminal"],
        category: StartMenuCategory::SystemTools,
        icon_slug: "terminal",
        launch_target: LaunchTarget::NativeRustApp("wt"),
        pe_bundle_id: None,
        edition_pe_bundles: &[],
        install_path: InstallPathRule::ProgramFiles("WindowsApps\\Microsoft.WindowsTerminal\\wt.exe"),
        min_edition: WindowsEdition::Win10,
        max_edition: WindowsEdition::Win11,
        is_inbox: true,
        default_window_size: (840, 540),
    },
];

// ============================================================================
// App Catalog Launcher
// ============================================================================

/// Edition-aware Windows application catalog resolver and launcher.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppCatalogLauncher {
    edition: WindowsEdition,
}

impl AppCatalogLauncher {
    /// Create a launcher targeting `edition`.
    pub const fn new(edition: WindowsEdition) -> Self {
        Self { edition }
    }

    /// Return the active Windows edition.
    pub const fn edition(&self) -> WindowsEdition {
        self.edition
    }

    /// Switch the active Windows edition.
    pub fn set_edition(&mut self, edition: WindowsEdition) {
        self.edition = edition;
    }

    /// Return the complete static catalog slice.
    pub const fn all_entries() -> &'static [AppCatalogEntry] {
        APP_CATALOG
    }

    /// Return all catalog entries available on the active edition.
    pub fn entries_for_edition(&self) -> Vec<&'static AppCatalogEntry> {
        APP_CATALOG
            .iter()
            .filter(|e| e.is_available_on(self.edition))
            .collect()
    }

    /// Return all catalog entries belonging to `category` (across all editions).
    pub fn entries_by_category(&self, category: StartMenuCategory) -> Vec<&'static AppCatalogEntry> {
        APP_CATALOG
            .iter()
            .filter(|e| e.category == category)
            .collect()
    }

    /// Return all catalog entries belonging to `category` that are available on
    /// the active edition.
    pub fn entries_by_category_for_edition(
        &self,
        category: StartMenuCategory,
    ) -> Vec<&'static AppCatalogEntry> {
        APP_CATALOG
            .iter()
            .filter(|e| e.category == category && e.is_available_on(self.edition))
            .collect()
    }

    /// Build the authentic Start Menu folder tree for the active edition.
    pub fn start_menu_tree(&self) -> Vec<StartMenuFolder> {
        let mut folders = Vec::with_capacity(StartMenuCategory::ALL.len());
        for category in StartMenuCategory::ALL {
            folders.push(StartMenuFolder {
                category,
                folder_path: category.start_menu_folder(self.edition),
                entries: self.entries_by_category_for_edition(category),
            });
        }
        folders
    }

    /// Return every app that installs under `C:\Program Files\` on at least one
    /// edition.
    pub fn program_files_apps(&self) -> Vec<&'static AppCatalogEntry> {
        APP_CATALOG
            .iter()
            .filter(|e| e.install_path.uses_program_files())
            .collect()
    }

    /// Return every app whose primary `LaunchTarget` is `RealPeBundle(_)`.
    pub fn real_pe_bundle_apps(&self) -> Vec<&'static AppCatalogEntry> {
        APP_CATALOG
            .iter()
            .filter(|e| e.launch_target.is_real_pe_bundle())
            .collect()
    }

    /// Return every app whose primary `LaunchTarget` is `NativeRustApp(_)`.
    pub fn native_rust_apps(&self) -> Vec<&'static AppCatalogEntry> {
        APP_CATALOG
            .iter()
            .filter(|e| e.launch_target.is_native_rust())
            .collect()
    }

    /// Resolve an app by canonical ID, executable name (with or without `.exe`),
    /// or Run-dialog alias.
    pub fn resolve_by_exe(&self, exe_or_alias: &str) -> Option<ResolvedLaunch> {
        let cleaned = strip_surrounding_quotes(exe_or_alias.trim());
        if cleaned.is_empty() {
            return None;
        }
        let base = basename_of(cleaned);
        let lower = ascii_lower(base);
        let stem = strip_exec_ext(&lower);

        // Pass 1: exact match on canonical id or exe_name (with or without extension).
        for entry in APP_CATALOG {
            if entry.id.eq_ignore_ascii_case(&lower)
                || entry.id.eq_ignore_ascii_case(stem)
                || entry.exe_name.eq_ignore_ascii_case(&lower)
                || strip_exec_ext(&ascii_lower(entry.exe_name)) == stem
            {
                return Some(self.build_resolved(entry, String::new()));
            }
        }

        // Pass 2: match against explicit aliases.
        for entry in APP_CATALOG {
            for &alias in entry.aliases {
                let alias_lower = ascii_lower(alias);
                if alias_lower == lower || strip_exec_ext(&alias_lower) == stem {
                    return Some(self.build_resolved(entry, String::new()));
                }
            }
        }

        None
    }

    /// Resolve an app by its full Windows install path (supporting
    /// `C:\Program Files\...`, `C:\Program Files (x86)\...`, `C:\WINDOWS\...`,
    /// `C:\WINNT\...`, `%ProgramFiles%\...`, `%SystemRoot%\...`, and forward
    /// slashes).
    pub fn resolve_by_path(&self, raw_path: &str) -> Option<ResolvedLaunch> {
        let cleaned = strip_surrounding_quotes(raw_path.trim());
        if cleaned.is_empty() {
            return None;
        }
        let norm_input = normalize_win_path(cleaned, self.edition);
        let norm_x86_folded = fold_program_files_x86(&norm_input);

        // Pass 1: exact path match against the active edition's canonical path.
        for entry in APP_CATALOG {
            let ed_path = normalize_win_path(&entry.install_path_for_edition(self.edition), self.edition);
            if ed_path == norm_input || ed_path == norm_x86_folded {
                return Some(self.build_resolved(entry, String::new()));
            }
        }

        // Pass 2: exact path match against any edition's canonical path.
        for entry in APP_CATALOG {
            for candidate in entry.install_path.all_edition_paths() {
                let norm_cand = normalize_win_path(&candidate, self.edition);
                if norm_cand == norm_input || norm_cand == norm_x86_folded {
                    return Some(self.build_resolved(entry, String::new()));
                }
            }
        }

        // Pass 3: match by `C:\Program Files\<folder>\...` prefix when the
        // filename also matches the entry's exe or alias.
        if norm_x86_folded.starts_with("c:\\program files\\") {
            let input_base = basename_of(&norm_x86_folded);
            let input_stem = strip_exec_ext(input_base);
            for entry in APP_CATALOG {
                for candidate in entry.install_path.all_edition_paths() {
                    let norm_cand = normalize_win_path(&candidate, self.edition);
                    if !norm_cand.starts_with("c:\\program files\\") {
                        continue;
                    }
                    let cand_dir = parent_dir(&norm_cand);
                    let input_dir = parent_dir(&norm_x86_folded);
                    if cand_dir == input_dir
                        && (entry.exe_name.eq_ignore_ascii_case(input_base)
                            || entry.id.eq_ignore_ascii_case(input_stem)
                            || entry
                                .aliases
                                .iter()
                                .any(|a| strip_exec_ext(&ascii_lower(a)) == input_stem))
                    {
                        return Some(self.build_resolved(entry, String::new()));
                    }
                }
            }
        }

        None
    }

    /// Resolve a full Run-dialog or ShellExecute command line (quoted or
    /// unquoted path, environment variables, bare exe name, and arguments).
    pub fn resolve_command_line(&self, cmdline: &str) -> Option<ResolvedLaunch> {
        let trimmed = cmdline.trim();
        if trimmed.is_empty() {
            return None;
        }

        // If the entire trimmed string is an unquoted path with spaces
        // (e.g. `C:\Program Files\IDA Free\idag.exe`), try direct path match first.
        if let Some(resolved) = self.resolve_by_path(trimmed) {
            return Some(resolved);
        }

        let (head, args) = split_command_head_and_args(trimmed);
        if head.is_empty() {
            return None;
        }

        if head.contains('\\') || head.contains('/') || head.contains('%') {
            if let Some(mut resolved) = self.resolve_by_path(&head) {
                resolved.arguments = args;
                return Some(resolved);
            }
        }

        if let Some(mut resolved) = self.resolve_by_exe(&head) {
            resolved.arguments = args;
            return Some(resolved);
        }

        None
    }

    /// Case-insensitive substring search across ID, display name, exe name, and
    /// aliases.
    pub fn search(&self, query: &str) -> Vec<&'static AppCatalogEntry> {
        let q = ascii_lower(query.trim());
        if q.is_empty() {
            return self.entries_for_edition();
        }
        APP_CATALOG
            .iter()
            .filter(|e| {
                ascii_lower(e.id).contains(&q)
                    || ascii_lower(e.display_name).contains(&q)
                    || ascii_lower(e.exe_name).contains(&q)
                    || e.aliases.iter().any(|a| ascii_lower(a).contains(&q))
            })
            .collect()
    }

    fn build_resolved(
        &self,
        entry: &'static AppCatalogEntry,
        arguments: String,
    ) -> ResolvedLaunch {
        let resolved_path = entry.install_path_for_edition(self.edition);
        let working_dir = parent_dir(&resolved_path).to_string();
        ResolvedLaunch {
            entry,
            edition: self.edition,
            resolved_path,
            working_dir,
            launch_target: entry.launch_target,
            pe_bundle_id: entry.pe_bundle_for_edition(self.edition),
            start_menu_folder: entry.category.start_menu_folder(self.edition),
            arguments,
        }
    }
}

// ============================================================================
// String and Path Helpers (core + alloc only)
// ============================================================================

fn ascii_lower(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        out.push(b.to_ascii_lowercase() as char);
    }
    out
}

fn strip_surrounding_quotes(s: &str) -> &str {
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

fn basename_of(path: &str) -> &str {
    let mut last_sep = None;
    for (idx, ch) in path.char_indices() {
        if ch == '\\' || ch == '/' {
            last_sep = Some(idx);
        }
    }
    match last_sep {
        Some(idx) => &path[idx + 1..],
        None => path,
    }
}

fn parent_dir(path: &str) -> &str {
    let mut last_sep = None;
    for (idx, ch) in path.char_indices() {
        if ch == '\\' || ch == '/' {
            last_sep = Some(idx);
        }
    }
    match last_sep {
        Some(idx) if idx > 0 => &path[..idx],
        _ => "C:\\",
    }
}

fn strip_exec_ext(lower: &str) -> &str {
    for ext in [".exe", ".com", ".msc", ".cpl", ".dll", ".bat", ".cmd"] {
        if let Some(stripped) = lower.strip_suffix(ext) {
            return stripped;
        }
    }
    lower
}

fn starts_with_program_files(path: &str) -> bool {
    let lower = ascii_lower(path);
    lower.starts_with("c:\\program files\\") || lower.starts_with("c:\\program files (x86)\\")
}

fn normalize_win_path(raw: &str, edition: WindowsEdition) -> String {
    let mut expanded = raw.replace('/', "\\");
    let lower = ascii_lower(&expanded);
    if lower.starts_with("%programfiles%\\") {
        expanded = format!("{}{}", edition.program_files_dir(), &expanded[14..]);
    } else if lower.starts_with("%programfiles(x86)%\\") {
        expanded = format!("{}{}", edition.program_files_dir(), &expanded[19..]);
    } else if lower.starts_with("%systemroot%\\") {
        expanded = format!("{}{}", edition.windows_dir(), &expanded[12..]);
    } else if lower.starts_with("%windir%\\") {
        expanded = format!("{}{}", edition.windows_dir(), &expanded[8..]);
    }
    ascii_lower(expanded.trim())
}

fn fold_program_files_x86(norm_lower: &str) -> String {
    if let Some(rest) = norm_lower.strip_prefix("c:\\program files (x86)\\") {
        format!("c:\\program files\\{}", rest)
    } else {
        norm_lower.to_string()
    }
}

fn split_command_head_and_args(cmdline: &str) -> (String, String) {
    let trimmed = cmdline.trim();
    if let Some(after_open) = trimmed.strip_prefix('"') {
        if let Some(close_idx) = after_open.find('"') {
            let head = after_open[..close_idx].trim().to_string();
            let args = after_open[close_idx + 1..].trim().to_string();
            return (head, args);
        }
    }
    // Check if an unquoted path contains spaces before an executable extension
    // (e.g. `C:\Program Files\Foxit Software\Foxit Reader\Foxit Reader.exe doc.pdf`).
    let lower = ascii_lower(trimmed);
    for ext in [".exe", ".com", ".msc", ".cpl", ".dll"] {
        if let Some(pos) = lower.find(ext) {
            let end = pos + ext.len();
            if end == trimmed.len() || trimmed.as_bytes()[end].is_ascii_whitespace() {
                let head = trimmed[..end].trim().to_string();
                let args = trimmed[end..].trim().to_string();
                return (head, args);
            }
        }
    }
    match trimmed.find(|c: char| c.is_ascii_whitespace()) {
        Some(idx) => (
            trimmed[..idx].trim().to_string(),
            trimmed[idx + 1..].trim().to_string(),
        ),
        None => (trimmed.to_string(), String::new()),
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::collections::BTreeSet;

    /// Required 36 core executable names explicitly specified for Wave 315.
    const REQUIRED_EXE_NAMES: &[&str] = &[
        "idafree",
        "audacity",
        "blender",
        "cavestory",
        "charmap",
        "cinebench",
        "dev-cpp",
        "dxdiag",
        "everything",
        "fasm",
        "foxit",
        "freecell",
        "freeciv",
        "frontpage-express",
        "hover",
        "hypertrm",
        "inkscape",
        "iexplore",
        "lynx",
        "milkytracker",
        "moviemk",
        "mshearts",
        "mspaint",
        "msimn",
        "regedit",
        "wmplayer",
        "photoviewer",
        "notepad",
        "calc",
        "cmd",
        "powershell",
        "taskmgr",
        "control",
        "winver",
        "wordpad",
        "explorer",
    ];

    #[test]
    fn catalog_ids_are_unique_and_non_empty() {
        let mut seen = BTreeSet::new();
        for entry in APP_CATALOG {
            assert!(!entry.id.is_empty(), "empty catalog id");
            assert!(!entry.display_name.is_empty(), "empty display_name for {}", entry.id);
            assert!(!entry.exe_name.is_empty(), "empty exe_name for {}", entry.id);
            assert!(!entry.icon_slug.is_empty(), "empty icon_slug for {}", entry.id);
            assert!(
                entry.min_edition.era_rank() <= entry.max_edition.era_rank(),
                "invalid edition range for {}",
                entry.id
            );
            assert!(
                seen.insert(entry.id),
                "duplicate catalog id detected: {}",
                entry.id
            );
        }
        assert!(APP_CATALOG.len() >= 80, "expected full catalog of bundled + inbox apps");
    }

    #[test]
    fn every_required_exe_name_resolves() {
        let launcher = AppCatalogLauncher::new(WindowsEdition::WinXp);
        for &name in REQUIRED_EXE_NAMES {
            let resolved = launcher
                .resolve_by_exe(name)
                .unwrap_or_else(|| panic!("failed to resolve required exe name: {name}"));
            assert!(
                !resolved.resolved_path.is_empty(),
                "empty resolved_path for {name}"
            );
            assert!(
                !resolved.working_dir.is_empty(),
                "empty working_dir for {name}"
            );
        }
    }

    #[test]
    fn every_catalog_app_resolves_by_id_exe_and_install_path() {
        for entry in APP_CATALOG {
            // Test resolution on the entry's own min_edition and max_edition.
            for edition in [entry.min_edition, entry.max_edition] {
                let launcher = AppCatalogLauncher::new(edition);

                let by_id = launcher
                    .resolve_by_exe(entry.id)
                    .unwrap_or_else(|| panic!("id '{}' failed to resolve", entry.id));
                assert_eq!(by_id.entry.id, entry.id);

                let by_exe = launcher
                    .resolve_by_exe(entry.exe_name)
                    .unwrap_or_else(|| {
                        panic!("exe '{}' for '{}' failed to resolve", entry.exe_name, entry.id)
                    });
                assert_eq!(by_exe.entry.id, entry.id);

                let install_path = entry.install_path_for_edition(edition);
                let by_path = launcher.resolve_by_path(&install_path).unwrap_or_else(|| {
                    panic!(
                        "install path '{}' for '{}' ({:?}) failed to resolve",
                        install_path, entry.id, edition
                    )
                });
                assert_eq!(
                    by_path.entry.id, entry.id,
                    "path '{}' resolved to '{}' instead of '{}'",
                    install_path, by_path.entry.id, entry.id
                );

                // Also verify category membership.
                let cat_entries = launcher.entries_by_category(entry.category);
                assert!(
                    cat_entries.iter().any(|e| e.id == entry.id),
                    "entry '{}' missing from category {:?}",
                    entry.id,
                    entry.category
                );
            }
        }
    }

    #[test]
    fn third_party_pe_apps_launch_real_pe_bundles_not_rust_mockups() {
        let launcher = AppCatalogLauncher::new(WindowsEdition::Win7);
        let expected_pe_apps: &[(&str, &str, &str)] = &[
            ("idafree", "vapp-idafree@win2k", "C:\\Program Files\\IDA Free\\idag.exe"),
            ("audacity", "vapp-audacity@win2k", "C:\\Program Files\\Audacity\\audacity.exe"),
            ("blender", "vapp-blender@win2k-1.60", "C:\\Program Files\\Blender\\blender.exe"),
            ("cavestory", "vapp-cavestory@win2k", "C:\\Program Files\\CaveStory\\Doukutsu.exe"),
            ("cinebench", "vapp-cinebench@win2k-2000", "C:\\Program Files\\Cinebench 2000\\Cinebench 2000.exe"),
            ("dev-cpp", "vapp-dev-cpp@win2k", "C:\\Program Files\\Dev-Cpp\\devcpp.exe"),
            ("everything", "vapp-everything@win7", "C:\\Program Files\\Everything\\Everything.exe"),
            ("fasm", "vapp-fasm@win95-17332", "C:\\Program Files\\FASM\\FASMW.EXE"),
            ("foxit", "vapp-foxit@win7", "C:\\Program Files\\Foxit Software\\Foxit Reader\\Foxit Reader.exe"),
            ("freeciv", "vapp-freeciv@win2k-2.1.11", "C:\\Program Files\\Freeciv\\civclient.exe"),
            ("frontpage-express", "vapp-frontpage-express@win95", "C:\\Program Files\\Microsoft FrontPage Express\\bin\\fpxpress.exe"),
            ("hover", "vapp-hover@win95", "C:\\Program Files\\Hover\\HOVER.EXE"),
            ("inkscape", "vapp-inkscape@win2k", "C:\\Program Files\\Inkscape\\inkscape.exe"),
            ("iexplore", "vapp-internet-explorer@win2k", "C:\\Program Files\\Internet Explorer\\iexplore.exe"),
            ("lynx", "vapp-lynx@win2k", "C:\\Program Files\\Lynx\\lynx.exe"),
            ("milkytracker", "vapp-milkytracker@win2k", "C:\\Program Files\\MilkyTracker\\MilkyTracker.exe"),
            ("moviemk", "vapp-movie-maker@winxp", "C:\\Program Files\\Movie Maker\\moviemk.exe"),
            ("msimn", "vapp-outlook-express@win2k", "C:\\Program Files\\Outlook Express\\msimn.exe"),
            ("wmplayer", "vapp-windows-media-player@winxp", "C:\\Program Files\\Windows Media Player\\wmplayer.exe"),
            ("photoviewer", "vapp-windows-photo-viewer@win7", "C:\\Program Files\\Windows Photo Viewer\\PhotoViewer.dll"),
            ("winamp", "vapp-winamp@win2k", "C:\\Program Files\\Winamp\\winamp.exe"),
            ("winrar", "vapp-winrar@win7", "C:\\Program Files\\WinRAR\\WinRAR.exe"),
            ("winzip", "vapp-winzip@win2k", "C:\\Program Files\\WinZip\\winzip32.exe"),
            ("notepadpp", "vapp-notepadpp@win2k", "C:\\Program Files\\Notepad++\\notepad++.exe"),
            ("skifree", "vapp-skifree@win32-freeware", "C:\\Program Files\\SkiFree\\ski32.exe"),
        ];

        for &(name, bundle_id, expected_path) in expected_pe_apps {
            let resolved = launcher
                .resolve_by_exe(name)
                .unwrap_or_else(|| panic!("missing PE app {name}"));
            assert_eq!(
                resolved.launch_target,
                LaunchTarget::RealPeBundle(bundle_id),
                "app {name} must launch real PE bundle {bundle_id}"
            );
            assert!(resolved.launch_target.is_real_pe_bundle());
            assert_eq!(resolved.resolved_path, expected_path);

            // Verify C:\Program Files\ and C:\Program Files (x86)\ both resolve back.
            let by_pf = launcher.resolve_by_path(expected_path).unwrap();
            assert_eq!(by_pf.entry.id, resolved.entry.id);

            let x86_path = expected_path.replacen("C:\\Program Files\\", "C:\\Program Files (x86)\\", 1);
            let by_pf_x86 = launcher.resolve_by_path(&x86_path).unwrap();
            assert_eq!(by_pf_x86.entry.id, resolved.entry.id);
        }
    }

    #[test]
    fn inbox_utilities_use_native_rust_target_and_exact_per_edition_paths() {
        let win31 = AppCatalogLauncher::new(WindowsEdition::Win31);
        let win95 = AppCatalogLauncher::new(WindowsEdition::Win95);
        let win2k = AppCatalogLauncher::new(WindowsEdition::Win2k);
        let winxp = AppCatalogLauncher::new(WindowsEdition::WinXp);
        let win7 = AppCatalogLauncher::new(WindowsEdition::Win7);
        let win11 = AppCatalogLauncher::new(WindowsEdition::Win11);

        // Notepad across eras
        assert_eq!(win31.resolve_by_exe("notepad").unwrap().resolved_path, "C:\\WINDOWS\\NOTEPAD.EXE");
        assert_eq!(win2k.resolve_by_exe("notepad").unwrap().resolved_path, "C:\\WINNT\\System32\\notepad.exe");
        assert_eq!(win2k.resolve_by_exe("notepad").unwrap().pe_bundle_id, Some("win2k-notepad@winxp"));
        assert_eq!(win7.resolve_by_exe("notepad").unwrap().pe_bundle_id, Some("win7-notepad@win7"));
        assert_eq!(win11.resolve_by_exe("notepad").unwrap().pe_bundle_id, Some("win11-notepad@win11"));
        assert_eq!(winxp.resolve_by_exe("notepad").unwrap().launch_target, LaunchTarget::NativeRustApp("notepad"));

        // WordPad across eras (Write on Win 3.1, Program Files\Accessories on 95, Windows NT\Accessories on NT/XP+)
        assert_eq!(win31.resolve_by_exe("wordpad").unwrap().resolved_path, "C:\\WINDOWS\\WRITE.EXE");
        assert_eq!(win95.resolve_by_exe("wordpad").unwrap().resolved_path, "C:\\Program Files\\Accessories\\WORDPAD.EXE");
        assert_eq!(winxp.resolve_by_exe("wordpad").unwrap().resolved_path, "C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe");
        assert_eq!(win11.resolve_by_exe("wordpad").unwrap().resolved_path, "C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe");

        // Paint across eras
        assert_eq!(win31.resolve_by_exe("mspaint").unwrap().resolved_path, "C:\\WINDOWS\\PBRUSH.EXE");
        assert_eq!(win95.resolve_by_exe("mspaint").unwrap().resolved_path, "C:\\Program Files\\Accessories\\MSPAINT.EXE");
        assert_eq!(winxp.resolve_by_exe("mspaint").unwrap().resolved_path, "C:\\WINDOWS\\System32\\mspaint.exe");

        // Command Prompt and PowerShell
        assert_eq!(win95.resolve_by_exe("cmd").unwrap().resolved_path, "C:\\WINDOWS\\COMMAND.COM");
        assert_eq!(win2k.resolve_by_exe("cmd").unwrap().resolved_path, "C:\\WINNT\\System32\\cmd.exe");
        assert_eq!(win11.resolve_by_exe("cmd").unwrap().pe_bundle_id, Some("win11-cmd@win11"));
        assert_eq!(
            win11.resolve_by_exe("powershell").unwrap().resolved_path,
            "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
        );
        assert_eq!(win11.resolve_by_exe("powershell").unwrap().pe_bundle_id, Some("win11-powershell@win11"));

        // Games on Vista/Win7 move to C:\Program Files\Microsoft Games\...
        assert_eq!(
            win7.resolve_by_exe("freecell").unwrap().resolved_path,
            "C:\\Program Files\\Microsoft Games\\FreeCell\\FreeCell.exe"
        );
        assert_eq!(
            win7.resolve_by_exe("mshearts").unwrap().resolved_path,
            "C:\\Program Files\\Microsoft Games\\Hearts\\Hearts.exe"
        );
    }

    #[test]
    fn start_menu_categories_and_folders_are_complete_across_editions() {
        for edition in WindowsEdition::ALL {
            let launcher = AppCatalogLauncher::new(edition);
            let tree = launcher.start_menu_tree();
            assert_eq!(tree.len(), 4);
            assert_eq!(tree[0].category, StartMenuCategory::Accessories);
            assert_eq!(tree[1].category, StartMenuCategory::Games);
            assert_eq!(tree[2].category, StartMenuCategory::SystemTools);
            assert_eq!(tree[3].category, StartMenuCategory::Programs);
            for folder in &tree {
                assert!(!folder.folder_path.is_empty());
                assert!(
                    !folder.entries.is_empty(),
                    "category {:?} empty on {:?}",
                    folder.category,
                    edition
                );
            }
        }
    }

    #[test]
    fn command_line_and_env_var_resolution_works() {
        let launcher = AppCatalogLauncher::new(WindowsEdition::Win7);

        // Quoted Program Files path with arguments
        let foxit = launcher
            .resolve_command_line("\"C:\\Program Files\\Foxit Software\\Foxit Reader\\Foxit Reader.exe\" C:\\Docs\\manual.pdf")
            .unwrap();
        assert_eq!(foxit.entry.id, "foxit");
        assert_eq!(foxit.arguments, "C:\\Docs\\manual.pdf");

        // Unquoted Program Files path with spaces and arguments
        let ida = launcher
            .resolve_command_line("C:\\Program Files\\IDA Free\\idag.exe C:\\Windows\\System32\\ntdll.dll")
            .unwrap();
        assert_eq!(ida.entry.id, "idafree");
        assert_eq!(ida.arguments, "C:\\Windows\\System32\\ntdll.dll");

        // Environment variable expansion
        let calc = launcher
            .resolve_command_line("%SystemRoot%\\System32\\calc.exe")
            .unwrap();
        assert_eq!(calc.entry.id, "calc");

        let aud = launcher
            .resolve_command_line("%ProgramFiles%\\Audacity\\audacity.exe track.wav")
            .unwrap();
        assert_eq!(aud.entry.id, "audacity");
        assert_eq!(aud.arguments, "track.wav");

        // Forward slashes and mixed case
        let devcpp = launcher
            .resolve_by_path("c:/program files/dev-cpp/DEVCPP.EXE")
            .unwrap();
        assert_eq!(devcpp.entry.id, "dev-cpp");
    }

    #[test]
    fn edition_roundtrip_and_search_work() {
        for edition in WindowsEdition::ALL {
            let parsed = WindowsEdition::from_os_id(edition.as_os_id());
            assert_eq!(parsed, Some(edition));
        }

        let launcher = AppCatalogLauncher::new(WindowsEdition::WinXp);
        assert!(launcher.program_files_apps().len() >= 50);
        assert!(launcher.real_pe_bundle_apps().len() >= 45);
        assert!(launcher.native_rust_apps().len() >= 30);

        let ida_hits = launcher.search("ida");
        assert!(ida_hits.iter().any(|e| e.id == "idafree"));

        let cat = StartMenuCategory::from_name("System Tools");
        assert_eq!(cat, Some(StartMenuCategory::SystemTools));
    }
}
