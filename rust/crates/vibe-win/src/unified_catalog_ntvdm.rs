#![forbid(unsafe_code)]

//! Unified Windows Application Catalog & `davidly/ntvdm` DOS/Win16 Fusion.
//!
//! Merges every Windows 95/98/ME/NT 4.0/2000/XP/Vista/7/8/8.1/10/11 application,
//! all 104 real PE bundles from `public/app-bundles/index.json`, every portable
//! catalog and inbox entry from `src/dom/win32Runner.ts`, and all `davidly/ntvdm`
//! 16-bit MS-DOS and Win16 utilities into one unified catalog.
//!
//! Replicates the complete Windows 2000 desktop and Start Menu experience across
//! every Windows edition with seven authentic Start Menu categories:
//! - `Accessories`
//! - `Games`
//! - `Development Tools`
//! - `Internet`
//! - `Multimedia`
//! - `System Tools`
//! - `DOS & Win16`
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::collections::BTreeSet;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Core Editions, Categories & Runtime Types
// ============================================================================

/// All supported Windows desktop editions that receive the fused catalog.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum WindowsEdition {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    WinVista,
    Win7,
    Win8,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Complete ordered list of all 12 supported Windows editions.
    pub const ALL: [WindowsEdition; 12] = [
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2000,
        WindowsEdition::WinXp,
        WindowsEdition::WinVista,
        WindowsEdition::Win7,
        WindowsEdition::Win8,
        WindowsEdition::Win81,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    /// Short canonical identifier matching `public/app-bundles/index.json` tags.
    pub const fn id(self) -> &'static str {
        match self {
            WindowsEdition::Win95 => "win95",
            WindowsEdition::Win98 => "win98",
            WindowsEdition::WinMe => "winme",
            WindowsEdition::WinNt4 => "winnt4",
            WindowsEdition::Win2000 => "win2k",
            WindowsEdition::WinXp => "winxp",
            WindowsEdition::WinVista => "winvista",
            WindowsEdition::Win7 => "win7",
            WindowsEdition::Win8 => "win8",
            WindowsEdition::Win81 => "win81",
            WindowsEdition::Win10 => "win10",
            WindowsEdition::Win11 => "win11",
        }
    }

    /// Full product display name.
    pub const fn display_name(self) -> &'static str {
        match self {
            WindowsEdition::Win95 => "Windows 95",
            WindowsEdition::Win98 => "Windows 98",
            WindowsEdition::WinMe => "Windows Millennium Edition",
            WindowsEdition::WinNt4 => "Windows NT 4.0 Workstation",
            WindowsEdition::Win2000 => "Windows 2000 Professional",
            WindowsEdition::WinXp => "Windows XP Professional",
            WindowsEdition::WinVista => "Windows Vista Ultimate",
            WindowsEdition::Win7 => "Windows 7 Ultimate",
            WindowsEdition::Win8 => "Windows 8 Pro",
            WindowsEdition::Win81 => "Windows 8.1 Pro",
            WindowsEdition::Win10 => "Windows 10 Pro",
            WindowsEdition::Win11 => "Windows 11 Pro",
        }
    }

    /// System root directory for the edition.
    pub const fn windows_dir(self) -> &'static str {
        match self {
            WindowsEdition::WinNt4 | WindowsEdition::Win2000 => "C:\\WINNT",
            _ => "C:\\Windows",
        }
    }

    /// Authentic Start Menu programs subtree label.
    pub const fn programs_label(self) -> &'static str {
        match self {
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => "Programs",
            WindowsEdition::WinXp | WindowsEdition::WinVista | WindowsEdition::Win7 => {
                "All Programs"
            }
            WindowsEdition::Win8
            | WindowsEdition::Win81
            | WindowsEdition::Win10
            | WindowsEdition::Win11 => "All apps",
        }
    }

    /// Authentic "My Computer" desktop icon label for the edition.
    pub const fn computer_icon_label(self) -> &'static str {
        match self {
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp => "My Computer",
            WindowsEdition::WinVista | WindowsEdition::Win7 => "Computer",
            WindowsEdition::Win8
            | WindowsEdition::Win81
            | WindowsEdition::Win10
            | WindowsEdition::Win11 => "This PC",
        }
    }

    /// Authentic "My Documents" desktop icon label for the edition.
    pub const fn documents_icon_label(self) -> &'static str {
        match self {
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp => "My Documents",
            WindowsEdition::WinVista
            | WindowsEdition::Win7
            | WindowsEdition::Win8
            | WindowsEdition::Win81
            | WindowsEdition::Win10
            | WindowsEdition::Win11 => "Documents",
        }
    }

    /// Authentic "Network" desktop icon label for the edition.
    pub const fn network_icon_label(self) -> &'static str {
        match self {
            WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinNt4 => {
                "Network Neighborhood"
            }
            WindowsEdition::WinMe | WindowsEdition::Win2000 | WindowsEdition::WinXp => {
                "My Network Places"
            }
            WindowsEdition::WinVista
            | WindowsEdition::Win7
            | WindowsEdition::Win8
            | WindowsEdition::Win81
            | WindowsEdition::Win10
            | WindowsEdition::Win11 => "Network",
        }
    }

    /// True for Win9x/NT4/2000 classic shell editions.
    pub const fn is_classic(self) -> bool {
        matches!(
            self,
            WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
        )
    }

    /// True for NT-kernel editions (NT 4.0 through Windows 11).
    pub const fn is_nt(self) -> bool {
        !matches!(
            self,
            WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe
        )
    }

    /// Ordered bundle tag preference chain for resolving edition-native PE bundles.
    pub const fn bundle_tag_priority(self) -> &'static [&'static str] {
        match self {
            WindowsEdition::Win95 => &["win95", "win98", "winme", "win2k", "winxp", "win7"],
            WindowsEdition::Win98 => &["win98", "win95", "winme", "win2k", "winxp", "win7"],
            WindowsEdition::WinMe => &["winme", "win98", "win95", "win2k", "winxp", "win7"],
            WindowsEdition::WinNt4 => &["winnt4", "winnt351", "win2k", "winxp", "win7"],
            WindowsEdition::Win2000 => &["win2k", "winxp", "win98", "win95", "win7"],
            WindowsEdition::WinXp => &["winxp", "win2k", "win7", "winme", "win98", "win95"],
            WindowsEdition::WinVista => &["win7", "winxp", "win2k", "win10"],
            WindowsEdition::Win7 => &["win7", "winxp", "win2k", "win10", "win11"],
            WindowsEdition::Win8 | WindowsEdition::Win81 => {
                &["win7", "win10", "winxp", "win2k", "win11"]
            }
            WindowsEdition::Win10 => &["win10", "win11", "win7", "winxp", "win2k"],
            WindowsEdition::Win11 => &["win11", "win10", "win7", "winxp", "win2k"],
        }
    }

    /// Real HRT desktop bundle key in `public/app-bundles/index.json` for this edition.
    pub const fn hle_desktop_bundle_key(self) -> &'static str {
        match self {
            WindowsEdition::Win95 | WindowsEdition::Win98 => "win95-hle-desktop",
            WindowsEdition::WinMe => "winme-hle-desktop",
            WindowsEdition::WinNt4 => "winnt4-hle-desktop",
            WindowsEdition::Win2000 => "win2k-hle-desktop",
            WindowsEdition::WinXp
            | WindowsEdition::WinVista
            | WindowsEdition::Win7
            | WindowsEdition::Win8
            | WindowsEdition::Win81
            | WindowsEdition::Win10
            | WindowsEdition::Win11 => "winxp-hle-desktop",
        }
    }
}

/// The seven authentic Start Menu categories shared across all editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum StartMenuCategory {
    Accessories,
    Games,
    DevelopmentTools,
    Internet,
    Multimedia,
    SystemTools,
    DosAndWin16,
}

impl StartMenuCategory {
    /// Ordered Start Menu category list.
    pub const ALL: [StartMenuCategory; 7] = [
        StartMenuCategory::Accessories,
        StartMenuCategory::Games,
        StartMenuCategory::DevelopmentTools,
        StartMenuCategory::Internet,
        StartMenuCategory::Multimedia,
        StartMenuCategory::SystemTools,
        StartMenuCategory::DosAndWin16,
    ];

    /// Authentic Start Menu folder label.
    pub const fn label(self) -> &'static str {
        match self {
            StartMenuCategory::Accessories => "Accessories",
            StartMenuCategory::Games => "Games",
            StartMenuCategory::DevelopmentTools => "Development Tools",
            StartMenuCategory::Internet => "Internet",
            StartMenuCategory::Multimedia => "Multimedia",
            StartMenuCategory::SystemTools => "System Tools",
            StartMenuCategory::DosAndWin16 => "DOS & Win16",
        }
    }
}

/// Execution substrate for a catalog application.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AppRuntimeKind {
    /// Real 32-bit PE bundle from `public/app-bundles/index.json`.
    Pe32Bundle,
    /// Real 64-bit / modern PE bundle from `public/app-bundles/index.json` (Win10/11).
    Pe64Bundle,
    /// Windows inbox system binary (`notepad`, `calc`, `control`, etc.).
    InboxSystem,
    /// 16-bit MS-DOS `.COM` or `.EXE` executed via `davidly/ntvdm`.
    Dos16Ntvdm,
    /// 16-bit Windows NE executable executed via `davidly/ntvdm` + `wowexec`.
    Win16WowNtvdm,
    /// Portable catalog application from `win32Runner.ts`.
    PortableCatalog,
    /// Built-in shell or host-accelerated application (`doom`, `minecraft`, `supermium`).
    BuiltinShell,
}

/// `davidly/ntvdm` 16-bit subsystem mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NtvdmSubsystem {
    /// Raw 16-bit MS-DOS `.COM` binary loaded at `CS:0100h`.
    DosCom,
    /// 16-bit MS-DOS MZ `.EXE` binary with relocation table.
    DosExe,
    /// 16-bit Windows NE executable hosted under `wowexec.exe` / `krnl386.exe`.
    Win16Ne,
}

// ============================================================================
// Public Data Records
// ============================================================================

/// Exact metadata record for a real PE bundle in `public/app-bundles/index.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppBundleRecord {
    /// Key in `public/app-bundles/index.json` (e.g. `"vapp-idafree@win2k"`).
    pub bundle_key: &'static str,
    /// Canonical app id in `UnifiedCatalog` (e.g. `"idafree"`, `"notepad"`).
    pub app_id: &'static str,
    /// Edition or version tag after `@` (e.g. `"win2k"`, `"winxp"`, `"win7"`, `"win10"`, `"win11"`).
    pub edition_tag: &'static str,
    /// Bundle size in bytes from `index.json`.
    pub bytes: u32,
    /// Number of archive entries inside the `.vab` bundle.
    pub entries: u16,
    /// True for `*-hle-desktop` shell snapshot bundles.
    pub is_hle_desktop: bool,
}

/// Specification for a `davidly/ntvdm` 16-bit MS-DOS or Win16 utility.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NtvdmUtilitySpec {
    /// Unique catalog id (e.g. `"ntvdm-edit"`).
    pub id: &'static str,
    /// Display label in Start Menu and desktop.
    pub display_name: &'static str,
    /// Executable filename (e.g. `"edit.com"`, `"winfile.exe"`).
    pub executable: &'static str,
    /// 16-bit NTVDM execution mode.
    pub subsystem: NtvdmSubsystem,
    /// Authentic default installation path inside `C:\`.
    pub install_dir: &'static str,
    /// True if the utility runs in a text console (`conhost` / 80x25 VGA).
    pub console_mode: bool,
    /// True if the utility requires `wowexec.exe` (Win16 NE subsystem).
    pub requires_wowexec: bool,
    /// Conventional memory budget in KiB (typically 640).
    pub memory_kb: u16,
    /// Icon role identifier.
    pub icon_role: &'static str,
    /// Whether pinned to the unified desktop shortcut layout.
    pub desktop_pinned: bool,
    /// Concise summary of the utility.
    pub description: &'static str,
}

/// Unified catalog entry fusing PE bundles, inbox apps, portable apps, and NTVDM utilities.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogAppEntry {
    pub id: String,
    pub display_name: String,
    pub executable: String,
    pub command: String,
    pub category: StartMenuCategory,
    pub runtime_kind: AppRuntimeKind,
    pub origin_edition: WindowsEdition,
    pub bundle_key: Option<String>,
    pub install_dir: String,
    pub icon_role: String,
    pub ntvdm_subsystem: Option<NtvdmSubsystem>,
    pub desktop_pinned: bool,
    pub description: String,
}

/// Desktop shortcut placed on the edition desktop in Win2k-style grid order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopShortcut {
    pub id: String,
    pub label: String,
    pub app_id: String,
    pub executable: String,
    pub command: String,
    pub icon_role: String,
    pub grid_col: u8,
    pub grid_row: u8,
    pub category: StartMenuCategory,
    pub bundle_key: Option<String>,
    pub is_system_icon: bool,
    pub clsid: Option<String>,
}

/// Leaf item inside a Start Menu category folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuItem {
    pub app_id: String,
    pub label: String,
    pub executable: String,
    pub command: String,
    pub category: StartMenuCategory,
    pub runtime_kind: AppRuntimeKind,
    pub bundle_key: Option<String>,
    pub install_dir: String,
    pub icon_role: String,
    pub ntvdm_subsystem: Option<NtvdmSubsystem>,
    pub start_menu_path: Vec<String>,
}

/// Start Menu category folder node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuFolder {
    pub name: String,
    pub category: StartMenuCategory,
    pub path: Vec<String>,
    pub folders: Vec<StartMenuFolder>,
    pub items: Vec<StartMenuItem>,
    pub total_items: usize,
}

/// Complete Start Menu tree for a specific Windows edition.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuTree {
    pub edition: WindowsEdition,
    pub root_label: String,
    pub programs_label: String,
    pub hle_desktop_bundle: String,
    pub pinned_items: Vec<StartMenuItem>,
    pub categories: Vec<StartMenuFolder>,
    pub total_apps: usize,
}

/// Integrity and coverage summary returned by `UnifiedCatalog::validate_integrity`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogStats {
    pub total_apps: usize,
    pub total_bundles: usize,
    pub total_ntvdm_utilities: usize,
    pub category_counts: [(StartMenuCategory, usize); 7],
}

// ============================================================================
// Complete `public/app-bundles/index.json` Table (All 104 Real PE Bundles)
// ============================================================================

/// Every single bundle from `public/app-bundles/index.json` (104 entries).
pub const APP_BUNDLE_INDEX: &[AppBundleRecord] = &[
    AppBundleRecord { bundle_key: "vapp-atomicftp@win2k", app_id: "atomicftp", edition_tag: "win2k", bytes: 34_307, entries: 5, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-atomicweb@win2k", app_id: "atomicweb", edition_tag: "win2k", bytes: 33_158, entries: 5, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-audacity@win2k", app_id: "audacity", edition_tag: "win2k", bytes: 3_657_096, entries: 10, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-blender@win2k-1.60", app_id: "blender", edition_tag: "win2k-1.60", bytes: 3_667_073, entries: 8, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-cavestory@win2k", app_id: "cavestory", edition_tag: "win2k", bytes: 1_704_087, entries: 9, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-charmap@winxp", app_id: "charmap", edition_tag: "winxp", bytes: 375_129, entries: 8, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-cinebench@win2k-2000", app_id: "cinebench", edition_tag: "win2k-2000", bytes: 6_115_631, entries: 5, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-cmd@winxp", app_id: "cmd", edition_tag: "winxp", bytes: 260_167, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-dev-cpp@win2k", app_id: "dev-cpp", edition_tag: "win2k", bytes: 24_576_907, entries: 68, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-dxdiag@winxp", app_id: "dxdiag", edition_tag: "winxp", bytes: 1_337_122, entries: 6, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-everything@win7", app_id: "everything", edition_tag: "win7", bytes: 3_893_270, entries: 7, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-explorer@winxp", app_id: "explorer", edition_tag: "winxp", bytes: 1_086_378, entries: 10, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-fasm@win95-17332", app_id: "fasm", edition_tag: "win95-17332", bytes: 1_105_817, entries: 7, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-foxit@win7", app_id: "foxit", edition_tag: "win7", bytes: 8_317_941, entries: 14, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-freecell@winxp", app_id: "freecell", edition_tag: "winxp", bytes: 238_598, entries: 7, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-freeciv@win2k-2.1.11", app_id: "freeciv", edition_tag: "win2k-2.1.11", bytes: 21_547_609, entries: 92, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-frontpage-express@win95", app_id: "frontpage-express", edition_tag: "win95", bytes: 4_009_297, entries: 20, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-hover@win95", app_id: "hover", edition_tag: "win95", bytes: 6_944_860, entries: 11, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-hpsw@win2k", app_id: "hpsw", edition_tag: "win2k", bytes: 1_760_120, entries: 10, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-hypertrm@win2k", app_id: "hypertrm", edition_tag: "win2k", bytes: 787_238, entries: 9, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-idafree@win2k", app_id: "idafree", edition_tag: "win2k", bytes: 23_171_777, entries: 15, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-inkscape@win2k", app_id: "inkscape", edition_tag: "win2k", bytes: 24_401_731, entries: 151, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-internet-explorer@win2k", app_id: "internet-explorer", edition_tag: "win2k", bytes: 8_595_792, entries: 36, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-jasspa@win2k", app_id: "jasspa", edition_tag: "win2k", bytes: 5_895_568, entries: 11, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-lynx@win2k", app_id: "lynx", edition_tag: "win2k", bytes: 5_334_537, entries: 7, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-madonion@win2k", app_id: "madonion", edition_tag: "win2k", bytes: 11_636_283, entries: 30, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-messenger@winme", app_id: "messenger", edition_tag: "winme", bytes: 3_214_584, entries: 11, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-microsoft-chat@win98", app_id: "microsoft-chat", edition_tag: "win98", bytes: 5_269_630, entries: 10, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-milkytracker@win2k", app_id: "milkytracker", edition_tag: "win2k", bytes: 6_724_312, entries: 9, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-movie-maker@winxp", app_id: "movie-maker", edition_tag: "winxp", bytes: 8_707_330, entries: 24, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-mshearts@winxp", app_id: "mshearts", edition_tag: "winxp", bytes: 4_479_123, entries: 12, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-msn-gaming-zone@winme", app_id: "msn-gaming-zone", edition_tag: "winme", bytes: 5_139_511, entries: 41, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-mspaint@winxp", app_id: "mspaint", edition_tag: "winxp", bytes: 4_515_697, entries: 10, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-nethack@win2k", app_id: "nethack", edition_tag: "win2k", bytes: 7_424_259, entries: 13, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-netmeeting@win2k", app_id: "netmeeting", edition_tag: "win2k", bytes: 6_456_659, entries: 42, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-netshow@win95", app_id: "netshow", edition_tag: "win95", bytes: 4_850_294, entries: 12, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-notepad@winxp", app_id: "notepad", edition_tag: "winxp", bytes: 2_611_456, entries: 8, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-notepadpp@win2k", app_id: "notepadpp", edition_tag: "win2k", bytes: 11_910_756, entries: 24, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-online-services@winme", app_id: "online-services", edition_tag: "winme", bytes: 4_210_133, entries: 11, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-oracle-java@win7", app_id: "oracle-java", edition_tag: "win7", bytes: 11_249_767, entries: 30, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-outlook-express@win2k", app_id: "outlook-express", edition_tag: "win2k", bytes: 7_035_291, entries: 41, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-pce@win2k", app_id: "pce", edition_tag: "win2k", bytes: 4_537_498, entries: 15, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-picoxt@win2k", app_id: "picoxt", edition_tag: "win2k", bytes: 2_750_668, entries: 8, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-pinball@winxp", app_id: "pinball", edition_tag: "winxp", bytes: 4_743_789, entries: 8, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-plus@winme", app_id: "plus", edition_tag: "winme", bytes: 9_796_370, entries: 16, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-real@win95", app_id: "real", edition_tag: "win95", bytes: 2_566_934, entries: 8, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-regedit@winxp", app_id: "regedit", edition_tag: "winxp", bytes: 2_857_948, entries: 18, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-skifree@win32-freeware", app_id: "skifree", edition_tag: "win32-freeware", bytes: 2_637_526, entries: 6, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-sndrec32@win2k", app_id: "sndrec32", edition_tag: "win2k", bytes: 2_720_510, entries: 8, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-sndvol32@winxp", app_id: "sndvol32", edition_tag: "winxp", bytes: 2_677_299, entries: 8, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-sol@winxp", app_id: "sol", edition_tag: "winxp", bytes: 2_781_050, entries: 10, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-spider@winxp", app_id: "spider", edition_tag: "winxp", bytes: 3_260_956, entries: 10, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-superpi@win95", app_id: "superpi", edition_tag: "win95", bytes: 2_744_151, entries: 8, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-taskmgr@winxp", app_id: "taskmgr", edition_tag: "winxp", bytes: 2_717_914, entries: 10, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-vfp@winnt351", app_id: "vfp", edition_tag: "winnt351", bytes: 16_732_578, entries: 16, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-websvr@winme", app_id: "websvr", edition_tag: "winme", bytes: 2_928_875, entries: 28, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-winamp@win2k", app_id: "winamp", edition_tag: "win2k", bytes: 6_538_452, entries: 58, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-windows-accessories@winxp", app_id: "windows-accessories", edition_tag: "winxp", bytes: 3_639_609, entries: 26, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-windows-mail@win7", app_id: "windows-mail", edition_tag: "win7", bytes: 6_763_542, entries: 21, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-windows-media-player@winxp", app_id: "windows-media-player", edition_tag: "winxp", bytes: 5_762_306, entries: 26, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-windows-messaging@win95", app_id: "windows-messaging", edition_tag: "win95", bytes: 3_128_389, entries: 14, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-windows-photo-viewer@win7", app_id: "windows-photo-viewer", edition_tag: "win7", bytes: 6_733_873, entries: 18, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-windows-sidebar@win7", app_id: "windows-sidebar", edition_tag: "win7", bytes: 7_060_475, entries: 16, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-winmine@winxp", app_id: "winmine", edition_tag: "winxp", bytes: 2_688_164, entries: 8, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-winrar@win7", app_id: "winrar", edition_tag: "win7", bytes: 6_431_864, entries: 22, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-winver@winxp", app_id: "winver", edition_tag: "winxp", bytes: 2_533_685, entries: 8, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-winzip@win2k", app_id: "winzip", edition_tag: "win2k", bytes: 9_476_669, entries: 36, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-wordpad@winxp", app_id: "wordpad", edition_tag: "winxp", bytes: 3_793_501, entries: 9, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "vapp-xaos@win2k-3.1", app_id: "xaos", edition_tag: "win2k-3.1", bytes: 4_883_725, entries: 12, is_hle_desktop: false },
    // Edition-native Windows 10 / 11 PE bundles
    AppBundleRecord { bundle_key: "win10-cmd@win10", app_id: "cmd", edition_tag: "win10", bytes: 297_009, entries: 3, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win10-notepad@win10", app_id: "notepad", edition_tag: "win10", bytes: 245_921, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win11-cmd@win11", app_id: "cmd", edition_tag: "win11", bytes: 300_528, entries: 3, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win11-notepad@win11", app_id: "notepad", edition_tag: "win11", bytes: 310_075, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win11-powershell@win11", app_id: "powershell", edition_tag: "win11", bytes: 181_534, entries: 3, is_hle_desktop: false },
    // Edition-native Windows 2000 PE bundles
    AppBundleRecord { bundle_key: "win2k-calc@winxp", app_id: "calc", edition_tag: "win2k", bytes: 116_552, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win2k-freecell@winxp", app_id: "freecell", edition_tag: "win2k", bytes: 238_659, entries: 7, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win2k-hle-desktop", app_id: "win2k-hle-desktop", edition_tag: "win2k", bytes: 2_557_157, entries: 5, is_hle_desktop: true },
    AppBundleRecord { bundle_key: "win2k-notepad@winxp", app_id: "notepad", edition_tag: "win2k", bytes: 86_572, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win2k-regedit@winxp", app_id: "regedit", edition_tag: "win2k", bytes: 190_055, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win2k-sol@winxp", app_id: "sol", edition_tag: "win2k", bytes: 257_328, entries: 7, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win2k-taskmgr@winxp", app_id: "taskmgr", edition_tag: "win2k", bytes: 175_456, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win2k-winmine@winxp", app_id: "winmine", edition_tag: "win2k", bytes: 163_896, entries: 4, is_hle_desktop: false },
    // Edition-native Windows 7 PE bundles
    AppBundleRecord { bundle_key: "win7-calc@win7", app_id: "calc", edition_tag: "win7", bytes: 639_070, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win7-cmd@win7", app_id: "cmd", edition_tag: "win7", bytes: 281_349, entries: 3, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win7-notepad@win7", app_id: "notepad", edition_tag: "win7", bytes: 198_186, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "win7-snippingtool@win7", app_id: "snippingtool", edition_tag: "win7", bytes: 265_873, entries: 3, is_hle_desktop: false },
    // HRT desktop bundles for classic editions
    AppBundleRecord { bundle_key: "win95-hle-desktop", app_id: "win95-hle-desktop", edition_tag: "win95", bytes: 530_927, entries: 5, is_hle_desktop: true },
    AppBundleRecord { bundle_key: "winme-hle-desktop", app_id: "winme-hle-desktop", edition_tag: "winme", bytes: 1_090_629, entries: 5, is_hle_desktop: true },
    AppBundleRecord { bundle_key: "winnt4-hle-desktop", app_id: "winnt4-hle-desktop", edition_tag: "winnt4", bytes: 498_969, entries: 5, is_hle_desktop: true },
    // Edition-native Windows XP PE bundles
    AppBundleRecord { bundle_key: "winxp-charmap@winxp", app_id: "charmap", edition_tag: "winxp", bytes: 374_649, entries: 7, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-clipbrd@winxp", app_id: "clipbrd", edition_tag: "winxp", bytes: 108_686, entries: 3, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-cmd@winxp", app_id: "cmd", edition_tag: "winxp", bytes: 256_827, entries: 3, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-dxdiag@winxp", app_id: "dxdiag", edition_tag: "winxp", bytes: 355_356, entries: 3, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-hle-desktop", app_id: "winxp-hle-desktop", edition_tag: "winxp", bytes: 2_901_853, entries: 9, is_hle_desktop: true },
    AppBundleRecord { bundle_key: "winxp-mplay32@winxp", app_id: "mplay32", edition_tag: "winxp", bytes: 196_239, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-mshearts@winxp", app_id: "mshearts", edition_tag: "winxp", bytes: 1_976_541, entries: 7, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-mspaint@winxp", app_id: "mspaint", edition_tag: "winxp", bytes: 2_152_608, entries: 7, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-osk@winxp", app_id: "osk", edition_tag: "winxp", bytes: 88_392, entries: 3, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-pinball@winxp", app_id: "pinball", edition_tag: "winxp", bytes: 2_045_550, entries: 10, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-sndvol32@winxp", app_id: "sndvol32", edition_tag: "winxp", bytes: 152_998, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-spider@winxp", app_id: "spider", edition_tag: "winxp", bytes: 601_925, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-winver@winxp", app_id: "winver", edition_tag: "winxp", bytes: 9_406, entries: 4, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-wordpad@win2k", app_id: "wordpad", edition_tag: "win2k", bytes: 1_378_165, entries: 6, is_hle_desktop: false },
    AppBundleRecord { bundle_key: "winxp-wordpad@winxp", app_id: "wordpad", edition_tag: "winxp", bytes: 1_420_492, entries: 6, is_hle_desktop: false },
];

// ============================================================================
// Complete `davidly/ntvdm` DOS & Win16 Utility Catalog (26 Utilities)
// ============================================================================

/// Complete table of `davidly/ntvdm` 16-bit MS-DOS and Win16 utilities.
pub const NTVDM_UTILITIES: &[NtvdmUtilitySpec] = &[
    // 16-bit MS-DOS utilities (17 entries)
    NtvdmUtilitySpec {
        id: "ntvdm-command",
        display_name: "MS-DOS Command Prompt (COMMAND.COM)",
        executable: "command.com",
        subsystem: NtvdmSubsystem::DosCom,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "terminal",
        desktop_pinned: false,
        description: "16-bit MS-DOS command interpreter hosted under ntvdm.exe.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-edit",
        display_name: "MS-DOS Editor (EDIT.COM)",
        executable: "edit.com",
        subsystem: NtvdmSubsystem::DosCom,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "notepad",
        desktop_pinned: true,
        description: "Full-screen MS-DOS text editor with menu bar and mouse support.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-debug",
        display_name: "MS-DOS Debug (DEBUG.EXE)",
        executable: "debug.exe",
        subsystem: NtvdmSubsystem::DosExe,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "executable",
        desktop_pinned: false,
        description: "16-bit real-mode x86 assembler, disassembler, and hex debugger.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-qbasic",
        display_name: "Microsoft QBasic (QBASIC.EXE)",
        executable: "qbasic.exe",
        subsystem: NtvdmSubsystem::DosExe,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "executable",
        desktop_pinned: true,
        description: "Interactive MS-DOS QuickBASIC interpreter and IDE.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-mem",
        display_name: "MS-DOS Memory Status (MEM.EXE)",
        executable: "mem.exe",
        subsystem: NtvdmSubsystem::DosExe,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "system-tools",
        desktop_pinned: false,
        description: "Displays conventional, upper, XMS, and EMS memory usage.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-xcopy",
        display_name: "Extended Copy (XCOPY.EXE)",
        executable: "xcopy.exe",
        subsystem: NtvdmSubsystem::DosExe,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "file-manager",
        desktop_pinned: false,
        description: "Recursive directory and file copy utility.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-choice",
        display_name: "Batch Choice Prompt (CHOICE.COM)",
        executable: "choice.com",
        subsystem: NtvdmSubsystem::DosCom,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "terminal",
        desktop_pinned: false,
        description: "Prompts for a single keypress in batch scripts and sets ERRORLEVEL.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-sys",
        display_name: "System Disk Transfer (SYS.COM)",
        executable: "sys.com",
        subsystem: NtvdmSubsystem::DosCom,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "system-tools",
        desktop_pinned: false,
        description: "Copies IO.SYS, MSDOS.SYS, and COMMAND.COM to make a volume bootable.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-fdisk",
        display_name: "Fixed Disk Partition (FDISK.EXE)",
        executable: "fdisk.exe",
        subsystem: NtvdmSubsystem::DosExe,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "system-tools",
        desktop_pinned: false,
        description: "Interactive MBR disk partition table manager.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-chkdsk",
        display_name: "Check Disk (CHKDSK.EXE)",
        executable: "chkdsk.exe",
        subsystem: NtvdmSubsystem::DosExe,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "system-tools",
        desktop_pinned: false,
        description: "Verifies FAT filesystem integrity and reports cluster status.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-tree",
        display_name: "Directory Tree (TREE.COM)",
        executable: "tree.com",
        subsystem: NtvdmSubsystem::DosCom,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "file-manager",
        desktop_pinned: false,
        description: "Displays the folder hierarchy of a drive or path using box-drawing characters.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-more",
        display_name: "Output Pager (MORE.COM)",
        executable: "more.com",
        subsystem: NtvdmSubsystem::DosCom,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "terminal",
        desktop_pinned: false,
        description: "Paginates console output one screenful at a time.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-sort",
        display_name: "Text Sort Filter (SORT.EXE)",
        executable: "sort.exe",
        subsystem: NtvdmSubsystem::DosExe,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "terminal",
        desktop_pinned: false,
        description: "Reads text lines from stdin and writes sorted output.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-find",
        display_name: "Text String Search (FIND.EXE)",
        executable: "find.exe",
        subsystem: NtvdmSubsystem::DosExe,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "terminal",
        desktop_pinned: false,
        description: "Searches one or more text files for a literal string.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-fc",
        display_name: "File Compare (FC.EXE)",
        executable: "fc.exe",
        subsystem: NtvdmSubsystem::DosExe,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "terminal",
        desktop_pinned: false,
        description: "Compares two files in ASCII or binary mode and prints differences.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-attrib",
        display_name: "File Attributes (ATTRIB.EXE)",
        executable: "attrib.exe",
        subsystem: NtvdmSubsystem::DosExe,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "system-tools",
        desktop_pinned: false,
        description: "Displays or modifies Read-Only, Archive, System, and Hidden file attributes.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-doskey",
        display_name: "DOSKey History & Macros (DOSKEY.COM)",
        executable: "doskey.com",
        subsystem: NtvdmSubsystem::DosCom,
        install_dir: "C:\\DOS",
        console_mode: true,
        requires_wowexec: false,
        memory_kb: 640,
        icon_role: "terminal",
        desktop_pinned: false,
        description: "TSR command-line history editor and macro processor.",
    },
    // 16-bit Win16 NE utilities via WOWEXEC (9 entries)
    NtvdmUtilitySpec {
        id: "ntvdm-winfile",
        display_name: "File Manager (WINFILE.EXE)",
        executable: "winfile.exe",
        subsystem: NtvdmSubsystem::Win16Ne,
        install_dir: "C:\\WINDOWS",
        console_mode: false,
        requires_wowexec: true,
        memory_kb: 640,
        icon_role: "file-manager",
        desktop_pinned: true,
        description: "Classic Windows 3.1 / NT File Manager running under Win16 WOW.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-progman",
        display_name: "Program Manager (PROGMAN.EXE)",
        executable: "progman.exe",
        subsystem: NtvdmSubsystem::Win16Ne,
        install_dir: "C:\\WINDOWS",
        console_mode: false,
        requires_wowexec: true,
        memory_kb: 640,
        icon_role: "progman-group",
        desktop_pinned: true,
        description: "Classic Windows 3.x Program Manager shell running under Win16 WOW.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-sol",
        display_name: "Solitaire 16-bit (SOL.EXE)",
        executable: "sol.exe",
        subsystem: NtvdmSubsystem::Win16Ne,
        install_dir: "C:\\WINDOWS",
        console_mode: false,
        requires_wowexec: true,
        memory_kb: 640,
        icon_role: "solitaire",
        desktop_pinned: false,
        description: "Original Win16 Klondike Solitaire using CARDS.DLL.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-winmine",
        display_name: "Minesweeper 16-bit (WINMINE.EXE)",
        executable: "winmine.exe",
        subsystem: NtvdmSubsystem::Win16Ne,
        install_dir: "C:\\WINDOWS",
        console_mode: false,
        requires_wowexec: true,
        memory_kb: 640,
        icon_role: "minesweeper",
        desktop_pinned: false,
        description: "Original Win16 Minesweeper.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-write",
        display_name: "Windows Write (WRITE.EXE)",
        executable: "write.exe",
        subsystem: NtvdmSubsystem::Win16Ne,
        install_dir: "C:\\WINDOWS",
        console_mode: false,
        requires_wowexec: true,
        memory_kb: 640,
        icon_role: "write",
        desktop_pinned: false,
        description: "Classic Win16 rich-text word processor (.WRI).",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-pbrush",
        display_name: "Paintbrush (PBRUSH.EXE)",
        executable: "pbrush.exe",
        subsystem: NtvdmSubsystem::Win16Ne,
        install_dir: "C:\\WINDOWS",
        console_mode: false,
        requires_wowexec: true,
        memory_kb: 640,
        icon_role: "paint",
        desktop_pinned: false,
        description: "Classic Win16 bitmap editor (.BMP/.PCX).",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-cardfile",
        display_name: "Cardfile (CARDFILE.EXE)",
        executable: "cardfile.exe",
        subsystem: NtvdmSubsystem::Win16Ne,
        install_dir: "C:\\WINDOWS",
        console_mode: false,
        requires_wowexec: true,
        memory_kb: 640,
        icon_role: "cardfile",
        desktop_pinned: false,
        description: "Classic Win16 index-card database (.CRD).",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-clock",
        display_name: "Clock (CLOCK.EXE)",
        executable: "clock.exe",
        subsystem: NtvdmSubsystem::Win16Ne,
        install_dir: "C:\\WINDOWS",
        console_mode: false,
        requires_wowexec: true,
        memory_kb: 640,
        icon_role: "clock",
        desktop_pinned: false,
        description: "Classic Win16 analog and digital desktop clock.",
    },
    NtvdmUtilitySpec {
        id: "ntvdm-calendar",
        display_name: "Calendar (CALENDAR.EXE)",
        executable: "calendar.exe",
        subsystem: NtvdmSubsystem::Win16Ne,
        install_dir: "C:\\WINDOWS",
        console_mode: false,
        requires_wowexec: true,
        memory_kb: 640,
        icon_role: "calendar",
        desktop_pinned: false,
        description: "Classic Win16 day and month appointment calendar (.CAL).",
    },
];

// ============================================================================
// Static Win32 / Portable / Inbox App Seed Table
// ============================================================================

struct StaticAppSeed {
    id: &'static str,
    display_name: &'static str,
    executable: &'static str,
    command: &'static str,
    category: StartMenuCategory,
    runtime_kind: AppRuntimeKind,
    origin_edition: WindowsEdition,
    default_bundle_key: Option<&'static str>,
    install_dir: &'static str,
    icon_role: &'static str,
    desktop_pinned: bool,
    description: &'static str,
}

const STATIC_WIN32_APPS: &[StaticAppSeed] = &[
    // ------------------------------------------------------------------------
    // Accessories
    // ------------------------------------------------------------------------
    StaticAppSeed {
        id: "notepad",
        display_name: "Notepad",
        executable: "notepad.exe",
        command: "notepad.exe",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("win2k-notepad@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "notepad",
        desktop_pinned: true,
        description: "Windows plain-text editor.",
    },
    StaticAppSeed {
        id: "wordpad",
        display_name: "WordPad",
        executable: "wordpad.exe",
        command: "wordpad.exe",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-wordpad@winxp"),
        install_dir: "C:\\Program Files\\Windows NT\\Accessories",
        icon_role: "write",
        desktop_pinned: true,
        description: "Rich-text word processor (.RTF/.TXT).",
    },
    StaticAppSeed {
        id: "mspaint",
        display_name: "Paint",
        executable: "mspaint.exe",
        command: "mspaint.exe",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-mspaint@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "paint",
        desktop_pinned: true,
        description: "Windows bitmap image editor.",
    },
    StaticAppSeed {
        id: "calc",
        display_name: "Calculator",
        executable: "calc.exe",
        command: "calc.exe",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("win2k-calc@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "calc",
        desktop_pinned: true,
        description: "Standard and scientific Windows calculator.",
    },
    StaticAppSeed {
        id: "charmap",
        display_name: "Character Map",
        executable: "charmap.exe",
        command: "charmap.exe",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-charmap@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "charmap",
        desktop_pinned: false,
        description: "Unicode and font glyph browser.",
    },
    StaticAppSeed {
        id: "cmd",
        display_name: "Command Prompt",
        executable: "cmd.exe",
        command: "cmd.exe",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("winxp-cmd@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "terminal",
        desktop_pinned: true,
        description: "Windows NT command-line interpreter.",
    },
    StaticAppSeed {
        id: "powershell",
        display_name: "Windows PowerShell",
        executable: "powershell.exe",
        command: "powershell.exe",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe64Bundle,
        origin_edition: WindowsEdition::Win11,
        default_bundle_key: Some("win11-powershell@win11"),
        install_dir: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0",
        icon_role: "terminal",
        desktop_pinned: true,
        description: "Task automation shell and scripting language.",
    },
    StaticAppSeed {
        id: "snippingtool",
        display_name: "Snipping Tool",
        executable: "SnippingTool.exe",
        command: "snippingtool.exe",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win7,
        default_bundle_key: Some("win7-snippingtool@win7"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "paint",
        desktop_pinned: false,
        description: "Region and window screenshot capture utility.",
    },
    StaticAppSeed {
        id: "osk",
        display_name: "On-Screen Keyboard",
        executable: "osk.exe",
        command: "osk.exe",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("winxp-osk@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "accessories",
        desktop_pinned: false,
        description: "Accessibility virtual keyboard.",
    },
    StaticAppSeed {
        id: "clipbrd",
        display_name: "Clipboard Viewer",
        executable: "clipbrd.exe",
        command: "clipbrd.exe",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("winxp-clipbrd@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "clipboard",
        desktop_pinned: false,
        description: "Inspects and saves Windows clipboard contents.",
    },
    StaticAppSeed {
        id: "hypertrm",
        display_name: "HyperTerminal",
        executable: "hypertrm.exe",
        command: "hypertrm",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-hypertrm@win2k"),
        install_dir: "C:\\Program Files\\Windows NT",
        icon_role: "terminal",
        desktop_pinned: false,
        description: "Serial, modem, and telnet terminal emulator.",
    },
    StaticAppSeed {
        id: "windows-accessories",
        display_name: "Windows Accessories Pack",
        executable: "accessories.exe",
        command: "windows-accessories",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-windows-accessories@winxp"),
        install_dir: "C:\\Program Files\\Windows NT\\Accessories",
        icon_role: "accessories",
        desktop_pinned: false,
        description: "Bundled Windows XP accessories suite.",
    },
    StaticAppSeed {
        id: "foxit",
        display_name: "Foxit Reader",
        executable: "FoxitReader.exe",
        command: "foxit",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win7,
        default_bundle_key: Some("vapp-foxit@win7"),
        install_dir: "C:\\Program Files\\Foxit Software\\Foxit Reader",
        icon_role: "write",
        desktop_pinned: false,
        description: "Lightweight PDF document viewer.",
    },
    StaticAppSeed {
        id: "microsoft-office",
        display_name: "Microsoft Office",
        executable: "winword.exe",
        command: "microsoft-office",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::WinMe,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\Microsoft Office",
        icon_role: "write",
        desktop_pinned: false,
        description: "Classic Microsoft Office productivity suite.",
    },
    StaticAppSeed {
        id: "winrar",
        display_name: "WinRAR",
        executable: "WinRAR.exe",
        command: "winrar",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win7,
        default_bundle_key: Some("vapp-winrar@win7"),
        install_dir: "C:\\Program Files\\WinRAR",
        icon_role: "file-manager",
        desktop_pinned: false,
        description: "RAR and ZIP archive manager.",
    },
    StaticAppSeed {
        id: "winzip",
        display_name: "WinZip",
        executable: "winzip32.exe",
        command: "winzip",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-winzip@win2k"),
        install_dir: "C:\\Program Files\\WinZip",
        icon_role: "file-manager",
        desktop_pinned: false,
        description: "Classic ZIP file archiver.",
    },
    StaticAppSeed {
        id: "everything",
        display_name: "Everything Search",
        executable: "Everything.exe",
        command: "everything",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win7,
        default_bundle_key: Some("vapp-everything@win7"),
        install_dir: "C:\\Program Files\\Everything",
        icon_role: "file-manager",
        desktop_pinned: false,
        description: "Instant filename search utility.",
    },
    StaticAppSeed {
        id: "windows-sidebar",
        display_name: "Windows Sidebar",
        executable: "sidebar.exe",
        command: "windows-sidebar",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win7,
        default_bundle_key: Some("vapp-windows-sidebar@win7"),
        install_dir: "C:\\Program Files\\Windows Sidebar",
        icon_role: "accessories",
        desktop_pinned: false,
        description: "Desktop gadgets and sidebar host.",
    },
    StaticAppSeed {
        id: "plus",
        display_name: "Microsoft Plus!",
        executable: "plus.exe",
        command: "plus",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinMe,
        default_bundle_key: Some("vapp-plus@winme"),
        install_dir: "C:\\Program Files\\Plus!",
        icon_role: "accessories",
        desktop_pinned: false,
        description: "Desktop themes, screensavers, and visual enhancements pack.",
    },
    StaticAppSeed {
        id: "hpsw",
        display_name: "HP Software",
        executable: "hpsw.exe",
        command: "hpsw",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-hpsw@win2k"),
        install_dir: "C:\\Program Files\\Hewlett-Packard",
        icon_role: "printer",
        desktop_pinned: false,
        description: "HP printer and imaging utilities.",
    },
    StaticAppSeed {
        id: "hashtab",
        display_name: "HashTab Shell Extension",
        executable: "hashtab.exe",
        command: "hashtab",
        category: StartMenuCategory::Accessories,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win7,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\HashTab",
        icon_role: "system-tools",
        desktop_pinned: false,
        description: "MD5, SHA-1, and SHA-256 file checksum tab for Explorer.",
    },
    // ------------------------------------------------------------------------
    // Games
    // ------------------------------------------------------------------------
    StaticAppSeed {
        id: "sol",
        display_name: "Solitaire",
        executable: "sol.exe",
        command: "sol.exe",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("win2k-sol@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "solitaire",
        desktop_pinned: true,
        description: "Classic Windows Klondike Solitaire.",
    },
    StaticAppSeed {
        id: "winmine",
        display_name: "Minesweeper",
        executable: "winmine.exe",
        command: "winmine.exe",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("win2k-winmine@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "minesweeper",
        desktop_pinned: true,
        description: "Classic Windows Minesweeper puzzle game.",
    },
    StaticAppSeed {
        id: "freecell",
        display_name: "FreeCell",
        executable: "freecell.exe",
        command: "freecell.exe",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("win2k-freecell@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "solitaire",
        desktop_pinned: true,
        description: "Classic Windows FreeCell card game.",
    },
    StaticAppSeed {
        id: "mshearts",
        display_name: "Hearts",
        executable: "mshearts.exe",
        command: "mshearts.exe",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-mshearts@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "hearts",
        desktop_pinned: false,
        description: "The Microsoft Hearts Network card game.",
    },
    StaticAppSeed {
        id: "spider",
        display_name: "Spider Solitaire",
        executable: "spider.exe",
        command: "spider.exe",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-spider@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "solitaire",
        desktop_pinned: false,
        description: "Two-deck Spider Solitaire card game.",
    },
    StaticAppSeed {
        id: "pinball",
        display_name: "3D Pinball Space Cadet",
        executable: "pinball.exe",
        command: "pinball.exe",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-pinball@winxp"),
        install_dir: "C:\\Program Files\\Windows NT\\Pinball",
        icon_role: "games",
        desktop_pinned: true,
        description: "Full Tilt! Space Cadet 3D Pinball.",
    },
    StaticAppSeed {
        id: "skifree",
        display_name: "SkiFree",
        executable: "ski32.exe",
        command: "skifree",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: Some("vapp-skifree@win32-freeware"),
        install_dir: "C:\\Program Files\\SkiFree",
        icon_role: "skifree",
        desktop_pinned: true,
        description: "Classic downhill skiing game from Microsoft Entertainment Pack.",
    },
    StaticAppSeed {
        id: "hover",
        display_name: "Hover!",
        executable: "hover.exe",
        command: "hover",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: Some("vapp-hover@win95"),
        install_dir: "C:\\Program Files\\Hover",
        icon_role: "games",
        desktop_pinned: false,
        description: "Windows 95 CD-ROM 3D capture-the-flag hovercraft game.",
    },
    StaticAppSeed {
        id: "cavestory",
        display_name: "Cave Story",
        executable: "Doukutsu.exe",
        command: "cavestory",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-cavestory@win2k"),
        install_dir: "C:\\Program Files\\CaveStory",
        icon_role: "games",
        desktop_pinned: true,
        description: "Doukutsu Monogatari action-adventure platformer.",
    },
    StaticAppSeed {
        id: "freeciv",
        display_name: "Freeciv",
        executable: "civclient.exe",
        command: "freeciv",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-freeciv@win2k-2.1.11"),
        install_dir: "C:\\Program Files\\Freeciv",
        icon_role: "games",
        desktop_pinned: false,
        description: "Turn-based empire-building strategy game (2.1.11).",
    },
    StaticAppSeed {
        id: "nethack",
        display_name: "NetHack",
        executable: "nethackw.exe",
        command: "nethack",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-nethack@win2k"),
        install_dir: "C:\\Program Files\\NetHack",
        icon_role: "games",
        desktop_pinned: false,
        description: "Classic dungeon-crawling roguelike for Win32.",
    },
    StaticAppSeed {
        id: "msn-gaming-zone",
        display_name: "MSN Gaming Zone",
        executable: "zclientm.exe",
        command: "msn-gaming-zone",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinMe,
        default_bundle_key: Some("vapp-msn-gaming-zone@winme"),
        install_dir: "C:\\Program Files\\MSN Gaming Zone",
        icon_role: "games",
        desktop_pinned: false,
        description: "Internet Backgammon, Checkers, Hearts, Reversi, and Spades.",
    },
    StaticAppSeed {
        id: "doom",
        display_name: "Doom",
        executable: "doom.exe",
        command: "doom.exe",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::BuiltinShell,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\Doom",
        icon_role: "games",
        desktop_pinned: true,
        description: "Classic first-person shooter (Win32 port).",
    },
    StaticAppSeed {
        id: "minecraft",
        display_name: "Minecraft 1.12.2",
        executable: "minecraft.exe",
        command: "minecraft",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::BuiltinShell,
        origin_edition: WindowsEdition::Win7,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\Minecraft",
        icon_role: "games",
        desktop_pinned: false,
        description: "Java Edition 1.12.2 sandbox game.",
    },
    StaticAppSeed {
        id: "bowep",
        display_name: "Best of Windows Entertainment Pack",
        executable: "bowep.exe",
        command: "bowep",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\BOWEP",
        icon_role: "games",
        desktop_pinned: false,
        description: "Chip's Challenge, JezzBall, Pipe Dream, Rodent's Revenge, and more.",
    },
    StaticAppSeed {
        id: "microsoft-games",
        display_name: "Microsoft Games",
        executable: "msgames.exe",
        command: "microsoft-games",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\Microsoft Games",
        icon_role: "games",
        desktop_pinned: false,
        description: "Microsoft Windows 95 games collection.",
    },
    StaticAppSeed {
        id: "dos-games",
        display_name: "DOS Games & Demos",
        executable: "dosgames.bat",
        command: "dos-games",
        category: StartMenuCategory::Games,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: None,
        install_dir: "C:\\DOS\\GAMES",
        icon_role: "games",
        desktop_pinned: false,
        description: "Classic MS-DOS games and demoscene collection.",
    },
    // ------------------------------------------------------------------------
    // Development Tools
    // ------------------------------------------------------------------------
    StaticAppSeed {
        id: "idafree",
        display_name: "IDA Free",
        executable: "idag.exe",
        command: "idafree",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-idafree@win2k"),
        install_dir: "C:\\Program Files\\IDA Free",
        icon_role: "executable",
        desktop_pinned: true,
        description: "Interactive Disassembler for PE, COFF, ELF, and x86 binaries.",
    },
    StaticAppSeed {
        id: "dev-cpp",
        display_name: "Dev-C++",
        executable: "devcpp.exe",
        command: "dev-cpp",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-dev-cpp@win2k"),
        install_dir: "C:\\Dev-Cpp",
        icon_role: "executable",
        desktop_pinned: true,
        description: "Bloodshed Dev-C++ IDE with MinGW GCC toolchain.",
    },
    StaticAppSeed {
        id: "fasm",
        display_name: "flat assembler (FASM)",
        executable: "fasmw.exe",
        command: "fasm",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: Some("vapp-fasm@win95-17332"),
        install_dir: "C:\\Program Files\\FASM",
        icon_role: "executable",
        desktop_pinned: true,
        description: "Fast self-assembling x86/x86-64 flat assembler IDE.",
    },
    StaticAppSeed {
        id: "notepadpp",
        display_name: "Notepad++",
        executable: "notepad++.exe",
        command: "notepadpp",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-notepadpp@win2k"),
        install_dir: "C:\\Program Files\\Notepad++",
        icon_role: "notepad",
        desktop_pinned: true,
        description: "Tabbed source code editor with Scintilla syntax coloring.",
    },
    StaticAppSeed {
        id: "jasspa",
        display_name: "JASSPA MicroEmacs",
        executable: "mew32.exe",
        command: "jasspa",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-jasspa@win2k"),
        install_dir: "C:\\Program Files\\JASSPA",
        icon_role: "notepad",
        desktop_pinned: false,
        description: "MicroEmacs programmer editor for Win32.",
    },
    StaticAppSeed {
        id: "oracle-java",
        display_name: "Oracle Java Runtime",
        executable: "java.exe",
        command: "java",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win7,
        default_bundle_key: Some("vapp-oracle-java@win7"),
        install_dir: "C:\\Program Files\\Java\\jre",
        icon_role: "executable",
        desktop_pinned: false,
        description: "Oracle Java SE Runtime Environment.",
    },
    StaticAppSeed {
        id: "vfp",
        display_name: "Visual FoxPro",
        executable: "vfp.exe",
        command: "vfp",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinNt4,
        default_bundle_key: Some("vapp-vfp@winnt351"),
        install_dir: "C:\\Program Files\\VFP",
        icon_role: "executable",
        desktop_pinned: false,
        description: "Microsoft Visual FoxPro database development environment.",
    },
    StaticAppSeed {
        id: "frontpage-express",
        display_name: "Microsoft FrontPage Express",
        executable: "fpxpress.exe",
        command: "frontpage-express",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: Some("vapp-frontpage-express@win95"),
        install_dir: "C:\\Program Files\\FrontPage Express",
        icon_role: "write",
        desktop_pinned: false,
        description: "WYSIWYG HTML authoring tool.",
    },
    StaticAppSeed {
        id: "websvr",
        display_name: "Personal Web Server",
        executable: "websvr.exe",
        command: "websvr",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinMe,
        default_bundle_key: Some("vapp-websvr@winme"),
        install_dir: "C:\\Program Files\\WebSvr",
        icon_role: "network",
        desktop_pinned: false,
        description: "Microsoft Personal Web Server HTTP daemon.",
    },
    StaticAppSeed {
        id: "python",
        display_name: "Python 2.0",
        executable: "python.exe",
        command: "python",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: None,
        install_dir: "C:\\Python20",
        icon_role: "executable",
        desktop_pinned: false,
        description: "Python 2.0 interpreter and standard library.",
    },
    StaticAppSeed {
        id: "borland",
        display_name: "Borland Development Suite",
        executable: "bcc32.exe",
        command: "borland",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: None,
        install_dir: "C:\\Borland\\BCC55",
        icon_role: "executable",
        desktop_pinned: false,
        description: "Borland C/C++ compiler and linker suite.",
    },
    StaticAppSeed {
        id: "devstudio",
        display_name: "Microsoft DevStudio",
        executable: "msdev.exe",
        command: "devstudio",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::WinMe,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\DevStudio",
        icon_role: "executable",
        desktop_pinned: false,
        description: "Microsoft Developer Studio C++ IDE.",
    },
    StaticAppSeed {
        id: "actor",
        display_name: "Actor for Windows",
        executable: "actor.exe",
        command: "actor",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: None,
        install_dir: "C:\\Actor",
        icon_role: "executable",
        desktop_pinned: false,
        description: "Whitewater Group object-oriented Windows programming environment.",
    },
    StaticAppSeed {
        id: "vbados",
        display_name: "VBA DOS",
        executable: "vbados.exe",
        command: "vbados",
        category: StartMenuCategory::DevelopmentTools,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: None,
        install_dir: "C:\\VBADOS",
        icon_role: "executable",
        desktop_pinned: false,
        description: "Visual Basic for MS-DOS development toolkit.",
    },
    // ------------------------------------------------------------------------
    // Internet
    // ------------------------------------------------------------------------
    StaticAppSeed {
        id: "internet-explorer",
        display_name: "Internet Explorer",
        executable: "iexplore.exe",
        command: "internet-explorer",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-internet-explorer@win2k"),
        install_dir: "C:\\Program Files\\Internet Explorer",
        icon_role: "browser",
        desktop_pinned: true,
        description: "Microsoft Internet Explorer web browser.",
    },
    StaticAppSeed {
        id: "supermium",
        display_name: "Supermium",
        executable: "supermium.exe",
        command: "supermium.exe",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::BuiltinShell,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\Supermium",
        icon_role: "browser",
        desktop_pinned: false,
        description: "Modern Chromium-based browser for classic Windows.",
    },
    StaticAppSeed {
        id: "retrozilla",
        display_name: "RetroZilla",
        executable: "retrozilla.exe",
        command: "retrozilla",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\RetroZilla",
        icon_role: "browser",
        desktop_pinned: false,
        description: "TLS-updated Mozilla Suite browser for Win9x/2000.",
    },
    StaticAppSeed {
        id: "kmforwin2k",
        display_name: "K-Meleon",
        executable: "k-meleon.exe",
        command: "kmforwin2k",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\K-Meleon",
        icon_role: "browser",
        desktop_pinned: false,
        description: "Lightweight Win32 native-chrome web browser.",
    },
    StaticAppSeed {
        id: "lynx",
        display_name: "Lynx Browser",
        executable: "lynx.exe",
        command: "lynx",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-lynx@win2k"),
        install_dir: "C:\\Program Files\\Lynx",
        icon_role: "browser",
        desktop_pinned: false,
        description: "Text-mode console web browser.",
    },
    StaticAppSeed {
        id: "outlook-express",
        display_name: "Outlook Express",
        executable: "msimn.exe",
        command: "outlook-express",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-outlook-express@win2k"),
        install_dir: "C:\\Program Files\\Outlook Express",
        icon_role: "browser",
        desktop_pinned: false,
        description: "Classic Windows email and Usenet newsgroup client.",
    },
    StaticAppSeed {
        id: "windows-mail",
        display_name: "Windows Mail",
        executable: "WinMail.exe",
        command: "windows-mail",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win7,
        default_bundle_key: Some("vapp-windows-mail@win7"),
        install_dir: "C:\\Program Files\\Windows Mail",
        icon_role: "browser",
        desktop_pinned: false,
        description: "Windows Vista/7 mail and newsgroup client.",
    },
    StaticAppSeed {
        id: "windows-messaging",
        display_name: "Windows Messaging",
        executable: "exchng32.exe",
        command: "windows-messaging",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: Some("vapp-windows-messaging@win95"),
        install_dir: "C:\\Program Files\\Windows Messaging",
        icon_role: "browser",
        desktop_pinned: false,
        description: "Windows 95 Inbox / Microsoft Exchange client.",
    },
    StaticAppSeed {
        id: "messenger",
        display_name: "MSN Messenger",
        executable: "msmsgs.exe",
        command: "messenger",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinMe,
        default_bundle_key: Some("vapp-messenger@winme"),
        install_dir: "C:\\Program Files\\Messenger",
        icon_role: "browser",
        desktop_pinned: false,
        description: "Classic MSN / Windows Messenger instant messaging client.",
    },
    StaticAppSeed {
        id: "microsoft-chat",
        display_name: "Microsoft Chat",
        executable: "cchat.exe",
        command: "microsoft-chat",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win98,
        default_bundle_key: Some("vapp-microsoft-chat@win98"),
        install_dir: "C:\\Program Files\\Microsoft Chat",
        icon_role: "browser",
        desktop_pinned: false,
        description: "Comic Chat IRC client from Windows 98.",
    },
    StaticAppSeed {
        id: "netmeeting",
        display_name: "Microsoft NetMeeting",
        executable: "conf.exe",
        command: "netmeeting",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-netmeeting@win2k"),
        install_dir: "C:\\Program Files\\NetMeeting",
        icon_role: "network",
        desktop_pinned: false,
        description: "VoIP, whiteboard, and desktop sharing conference client.",
    },
    StaticAppSeed {
        id: "online-services",
        display_name: "Online Services",
        executable: "onlinesrv.exe",
        command: "online-services",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinMe,
        default_bundle_key: Some("vapp-online-services@winme"),
        install_dir: "C:\\Program Files\\Online Services",
        icon_role: "network",
        desktop_pinned: false,
        description: "Classic ISP signup and dial-up onboarding suite.",
    },
    StaticAppSeed {
        id: "atomicftp",
        display_name: "AtomicFTP",
        executable: "atomicftp.exe",
        command: "atomicftp",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-atomicftp@win2k"),
        install_dir: "C:\\Program Files\\AtomicFTP",
        icon_role: "network",
        desktop_pinned: false,
        description: "Compact Win32 FTP server and file transfer tool.",
    },
    StaticAppSeed {
        id: "atomicweb",
        display_name: "AtomicWeb",
        executable: "atomicweb.exe",
        command: "atomicweb",
        category: StartMenuCategory::Internet,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-atomicweb@win2k"),
        install_dir: "C:\\Program Files\\AtomicWeb",
        icon_role: "network",
        desktop_pinned: false,
        description: "Compact Win32 HTTP server.",
    },
    // ------------------------------------------------------------------------
    // Multimedia
    // ------------------------------------------------------------------------
    StaticAppSeed {
        id: "windows-media-player",
        display_name: "Windows Media Player",
        executable: "wmplayer.exe",
        command: "windows-media-player",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-windows-media-player@winxp"),
        install_dir: "C:\\Program Files\\Windows Media Player",
        icon_role: "media",
        desktop_pinned: false,
        description: "Audio and video playback library.",
    },
    StaticAppSeed {
        id: "mplay32",
        display_name: "Media Player",
        executable: "mplay32.exe",
        command: "mplay32.exe",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("winxp-mplay32@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "media",
        desktop_pinned: false,
        description: "Classic MCI WAV/MIDI/AVI media player.",
    },
    StaticAppSeed {
        id: "movie-maker",
        display_name: "Windows Movie Maker",
        executable: "moviemk.exe",
        command: "movie-maker",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-movie-maker@winxp"),
        install_dir: "C:\\Program Files\\Movie Maker",
        icon_role: "media",
        desktop_pinned: false,
        description: "Timeline video editor from Windows XP.",
    },
    StaticAppSeed {
        id: "audacity",
        display_name: "Audacity",
        executable: "audacity.exe",
        command: "audacity",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-audacity@win2k"),
        install_dir: "C:\\Program Files\\Audacity",
        icon_role: "media",
        desktop_pinned: true,
        description: "Multi-track waveform audio editor and recorder.",
    },
    StaticAppSeed {
        id: "winamp",
        display_name: "Winamp",
        executable: "winamp.exe",
        command: "winamp",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-winamp@win2k"),
        install_dir: "C:\\Program Files\\Winamp",
        icon_role: "media",
        desktop_pinned: true,
        description: "Classic skinned MP3 and media player.",
    },
    StaticAppSeed {
        id: "milkytracker",
        display_name: "MilkyTracker",
        executable: "MilkyTracker.exe",
        command: "milkytracker",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-milkytracker@win2k"),
        install_dir: "C:\\Program Files\\MilkyTracker",
        icon_role: "media",
        desktop_pinned: false,
        description: "Fasttracker II compatible XM/MOD music tracker.",
    },
    StaticAppSeed {
        id: "sndrec32",
        display_name: "Sound Recorder",
        executable: "sndrec32.exe",
        command: "sndrec32",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-sndrec32@win2k"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "volume",
        desktop_pinned: false,
        description: "Classic Windows WAV audio recorder.",
    },
    StaticAppSeed {
        id: "sndvol32",
        display_name: "Volume Control",
        executable: "sndvol32.exe",
        command: "sndvol32.exe",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-sndvol32@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "volume",
        desktop_pinned: false,
        description: "Windows audio mixer and master volume control.",
    },
    StaticAppSeed {
        id: "windows-photo-viewer",
        display_name: "Windows Photo Viewer",
        executable: "photoviewer.exe",
        command: "windows-photo-viewer",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win7,
        default_bundle_key: Some("vapp-windows-photo-viewer@win7"),
        install_dir: "C:\\Program Files\\Windows Photo Viewer",
        icon_role: "paint",
        desktop_pinned: false,
        description: "Windows 7 image viewer and slideshow host.",
    },
    StaticAppSeed {
        id: "blender",
        display_name: "Blender 1.60",
        executable: "blender.exe",
        command: "blender160",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-blender@win2k-1.60"),
        install_dir: "C:\\Program Files\\Blender",
        icon_role: "paint",
        desktop_pinned: true,
        description: "Classic 3D modeling, animation, and rendering suite.",
    },
    StaticAppSeed {
        id: "blender204",
        display_name: "Blender 2.04",
        executable: "blender204.exe",
        command: "blender",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\Blender204",
        icon_role: "paint",
        desktop_pinned: false,
        description: "Blender 2.04 3D creation suite with GameBlender.",
    },
    StaticAppSeed {
        id: "inkscape",
        display_name: "Inkscape",
        executable: "inkscape.exe",
        command: "inkscape",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-inkscape@win2k"),
        install_dir: "C:\\Program Files\\Inkscape",
        icon_role: "paint",
        desktop_pinned: true,
        description: "Scalable Vector Graphics (SVG) illustration editor.",
    },
    StaticAppSeed {
        id: "gimp",
        display_name: "GIMP 2.0",
        executable: "gimp-2.0.exe",
        command: "gimp",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\GIMP-2.0",
        icon_role: "paint",
        desktop_pinned: false,
        description: "GNU Image Manipulation Program 2.0.",
    },
    StaticAppSeed {
        id: "xaos",
        display_name: "XaoS",
        executable: "xaos.exe",
        command: "xaos",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-xaos@win2k-3.1"),
        install_dir: "C:\\Program Files\\XaoS",
        icon_role: "paint",
        desktop_pinned: false,
        description: "Real-time interactive fractal zoomer.",
    },
    StaticAppSeed {
        id: "povray",
        display_name: "POV-Ray 3.5",
        executable: "pvengine.exe",
        command: "povray",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\POV-Ray for Windows v3.5",
        icon_role: "paint",
        desktop_pinned: false,
        description: "Persistence of Vision raytracer.",
    },
    StaticAppSeed {
        id: "vlc",
        display_name: "VLC Media Player",
        executable: "vlc.exe",
        command: "vlc",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: None,
        install_dir: "C:\\Program Files\\VideoLAN\\VLC",
        icon_role: "media",
        desktop_pinned: false,
        description: "Cross-format media player.",
    },
    StaticAppSeed {
        id: "netshow",
        display_name: "Microsoft NetShow",
        executable: "nsplayer.exe",
        command: "netshow",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: Some("vapp-netshow@win95"),
        install_dir: "C:\\Program Files\\NetShow",
        icon_role: "media",
        desktop_pinned: false,
        description: "Windows 95 streaming media player.",
    },
    StaticAppSeed {
        id: "real",
        display_name: "RealPlayer",
        executable: "realplay.exe",
        command: "real",
        category: StartMenuCategory::Multimedia,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: Some("vapp-real@win95"),
        install_dir: "C:\\Program Files\\Real\\RealPlayer",
        icon_role: "media",
        desktop_pinned: false,
        description: "Classic RealAudio and RealVideo player.",
    },
    // ------------------------------------------------------------------------
    // System Tools
    // ------------------------------------------------------------------------
    StaticAppSeed {
        id: "explorer",
        display_name: "Windows Explorer",
        executable: "explorer.exe",
        command: "explorer.exe",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-explorer@winxp"),
        install_dir: "C:\\Windows",
        icon_role: "file-manager",
        desktop_pinned: false,
        description: "Windows shell and file browser.",
    },
    StaticAppSeed {
        id: "taskmgr",
        display_name: "Task Manager",
        executable: "taskmgr.exe",
        command: "taskmgr.exe",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("win2k-taskmgr@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "taskmgr",
        desktop_pinned: true,
        description: "Process, CPU, and memory monitor.",
    },
    StaticAppSeed {
        id: "regedit",
        display_name: "Registry Editor",
        executable: "regedit.exe",
        command: "regedit.exe",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("win2k-regedit@winxp"),
        install_dir: "C:\\Windows",
        icon_role: "regedit",
        desktop_pinned: true,
        description: "Hierarchical Windows Registry hive editor.",
    },
    StaticAppSeed {
        id: "dxdiag",
        display_name: "DirectX Diagnostic Tool",
        executable: "dxdiag.exe",
        command: "dxdiag.exe",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-dxdiag@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "system-tools",
        desktop_pinned: false,
        description: "Inspects DirectDraw, Direct3D, DirectSound, and system drivers.",
    },
    StaticAppSeed {
        id: "winver",
        display_name: "About Windows",
        executable: "winver.exe",
        command: "winver.exe",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: Some("vapp-winver@winxp"),
        install_dir: "C:\\Windows\\System32",
        icon_role: "info",
        desktop_pinned: false,
        description: "Displays Windows edition, build number, and license banner.",
    },
    StaticAppSeed {
        id: "control",
        display_name: "Control Panel",
        executable: "control.exe",
        command: "control.exe",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::InboxSystem,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: None,
        install_dir: "C:\\Windows\\System32",
        icon_role: "control-panel",
        desktop_pinned: true,
        description: "System configuration and hardware applets.",
    },
    StaticAppSeed {
        id: "mstsc",
        display_name: "Remote Desktop Connection",
        executable: "mstsc.exe",
        command: "mstsc.exe",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::InboxSystem,
        origin_edition: WindowsEdition::WinXp,
        default_bundle_key: None,
        install_dir: "C:\\Windows\\System32",
        icon_role: "network",
        desktop_pinned: false,
        description: "Terminal Services / RDP remote client.",
    },
    StaticAppSeed {
        id: "cinebench",
        display_name: "Cinebench 2000",
        executable: "cinebench.exe",
        command: "cinebench",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-cinebench@win2k-2000"),
        install_dir: "C:\\Program Files\\Cinebench 2000",
        icon_role: "system-tools",
        desktop_pinned: false,
        description: "MAXON Cinema 4D CPU and OpenGL benchmark.",
    },
    StaticAppSeed {
        id: "madonion",
        display_name: "MadOnion 3DMark",
        executable: "3DMark2000.exe",
        command: "madonion",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-madonion@win2k"),
        install_dir: "C:\\Program Files\\MadOnion.com\\3DMark2000",
        icon_role: "system-tools",
        desktop_pinned: false,
        description: "Direct3D 3D graphics benchmark suite.",
    },
    StaticAppSeed {
        id: "superpi",
        display_name: "Super PI",
        executable: "super_pi.exe",
        command: "superpi",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win95,
        default_bundle_key: Some("vapp-superpi@win95"),
        install_dir: "C:\\Program Files\\SuperPI",
        icon_role: "system-tools",
        desktop_pinned: false,
        description: "x87 floating-point pi calculation benchmark.",
    },
    StaticAppSeed {
        id: "pce",
        display_name: "PCE Emulator",
        executable: "pce-ibmpc.exe",
        command: "pce",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-pce@win2k"),
        install_dir: "C:\\Program Files\\PCE",
        icon_role: "computer",
        desktop_pinned: false,
        description: "IBM PC 5150/5160 vintage hardware emulator.",
    },
    StaticAppSeed {
        id: "picoxt",
        display_name: "PicoXT",
        executable: "picoxt.exe",
        command: "picoxt",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::Pe32Bundle,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: Some("vapp-picoxt@win2k"),
        install_dir: "C:\\Program Files\\PicoXT",
        icon_role: "computer",
        desktop_pinned: false,
        description: "Compact PC/XT 8086 machine emulator.",
    },
    StaticAppSeed {
        id: "inferno",
        display_name: "Inferno OS",
        executable: "emu.exe",
        command: "inferno",
        category: StartMenuCategory::SystemTools,
        runtime_kind: AppRuntimeKind::PortableCatalog,
        origin_edition: WindowsEdition::Win2000,
        default_bundle_key: None,
        install_dir: "C:\\Inferno",
        icon_role: "computer",
        desktop_pinned: false,
        description: "Hosted Plan 9 / Inferno distributed operating system.",
    },
];

// ============================================================================
// Unified Catalog Engine
// ============================================================================

/// Returns the static table of all 104 PE bundles from `public/app-bundles/index.json`.
pub const fn app_bundle_index() -> &'static [AppBundleRecord] {
    APP_BUNDLE_INDEX
}

/// Returns the static table of all `davidly/ntvdm` 16-bit DOS and Win16 utilities.
pub const fn ntvdm_catalog() -> &'static [NtvdmUtilitySpec] {
    NTVDM_UTILITIES
}

/// Builds the full merged list of Win32, portable, inbox, and `davidly/ntvdm` apps.
pub fn unified_app_catalog() -> Vec<CatalogAppEntry> {
    let mut entries = Vec::with_capacity(STATIC_WIN32_APPS.len() + NTVDM_UTILITIES.len());

    for seed in STATIC_WIN32_APPS {
        entries.push(CatalogAppEntry {
            id: seed.id.to_string(),
            display_name: seed.display_name.to_string(),
            executable: seed.executable.to_string(),
            command: seed.command.to_string(),
            category: seed.category,
            runtime_kind: seed.runtime_kind,
            origin_edition: seed.origin_edition,
            bundle_key: seed.default_bundle_key.map(str::to_string),
            install_dir: seed.install_dir.to_string(),
            icon_role: seed.icon_role.to_string(),
            ntvdm_subsystem: None,
            desktop_pinned: seed.desktop_pinned,
            description: seed.description.to_string(),
        });
    }

    for util in NTVDM_UTILITIES {
        let runtime_kind = match util.subsystem {
            NtvdmSubsystem::DosCom | NtvdmSubsystem::DosExe => AppRuntimeKind::Dos16Ntvdm,
            NtvdmSubsystem::Win16Ne => AppRuntimeKind::Win16WowNtvdm,
        };
        entries.push(CatalogAppEntry {
            id: util.id.to_string(),
            display_name: util.display_name.to_string(),
            executable: util.executable.to_string(),
            command: util.executable.to_string(),
            category: StartMenuCategory::DosAndWin16,
            runtime_kind,
            origin_edition: WindowsEdition::Win2000,
            bundle_key: None,
            install_dir: util.install_dir.to_string(),
            icon_role: util.icon_role.to_string(),
            ntvdm_subsystem: Some(util.subsystem),
            desktop_pinned: util.desktop_pinned,
            description: util.description.to_string(),
        });
    }

    entries
}

/// Fused catalog holding all apps, real PE bundle records, and `davidly/ntvdm` utilities.
#[derive(Debug, Clone)]
pub struct UnifiedCatalog {
    apps: Vec<CatalogAppEntry>,
}

impl Default for UnifiedCatalog {
    fn default() -> Self {
        Self::build_default()
    }
}

impl UnifiedCatalog {
    /// Builds the complete unified catalog merging every edition, PE bundle, and NTVDM tool.
    pub fn build_default() -> Self {
        Self {
            apps: unified_app_catalog(),
        }
    }

    /// All merged applications across every category.
    pub fn all_apps(&self) -> &[CatalogAppEntry] {
        &self.apps
    }

    /// All 104 bundle records from `public/app-bundles/index.json`.
    pub fn all_bundles(&self) -> &'static [AppBundleRecord] {
        APP_BUNDLE_INDEX
    }

    /// All `davidly/ntvdm` 16-bit DOS and Win16 utility entries.
    pub fn ntvdm_utilities(&self) -> Vec<&CatalogAppEntry> {
        self.apps
            .iter()
            .filter(|a| a.ntvdm_subsystem.is_some())
            .collect()
    }

    /// All apps in a given authentic Start Menu category.
    pub fn apps_in_category(&self, category: StartMenuCategory) -> Vec<&CatalogAppEntry> {
        self.apps
            .iter()
            .filter(|a| a.category == category)
            .collect()
    }

    /// Case-insensitive lookup by app id, executable name, command, or common alias.
    pub fn find_app(&self, query: &str) -> Option<&CatalogAppEntry> {
        let norm = normalize_lookup_key(query);
        if norm.is_empty() {
            return None;
        }
        let canonical = resolve_alias(&norm);

        // 1. Exact id match
        if let Some(hit) = self
            .apps
            .iter()
            .find(|a| a.id.eq_ignore_ascii_case(canonical))
        {
            return Some(hit);
        }
        // 2. Executable match (with or without extension)
        if let Some(hit) = self.apps.iter().find(|a| {
            let exe = a.executable.to_ascii_lowercase();
            let stem = strip_exe_ext(&exe);
            exe == canonical || stem == canonical
        }) {
            return Some(hit);
        }
        // 3. Command match
        self.apps
            .iter()
            .find(|a| a.command.to_ascii_lowercase() == canonical)
    }

    /// Resolves the best real PE bundle from `public/app-bundles/index.json` for
    /// `(app_id, edition)`, preferring edition-native builds (e.g. `win11-notepad@win11`
    /// on Win11, `win7-calc@win7` on Win7, `win2k-sol@winxp` on Win2000).
    pub fn resolve_bundle_for_edition(
        &self,
        app_id: &str,
        edition: WindowsEdition,
    ) -> Option<&'static AppBundleRecord> {
        resolve_bundle_record_for_edition(app_id, edition)
    }

    /// Returns the HRT desktop bundle key for the edition.
    pub const fn hle_desktop_bundle_for_edition(&self, edition: WindowsEdition) -> &'static str {
        edition.hle_desktop_bundle_key()
    }

    /// Verifies that there are no duplicate app ids, no duplicate bundle keys,
    /// every non-HRT bundle in `APP_BUNDLE_INDEX` maps to a catalog app, and every
    /// Start Menu category is populated.
    pub fn validate_integrity(&self) -> Result<CatalogStats, Vec<String>> {
        let mut errors = Vec::new();

        let mut seen_app_ids = BTreeSet::new();
        for app in &self.apps {
            if !seen_app_ids.insert(app.id.as_str()) {
                errors.push(format!("duplicate catalog app id: {}", app.id));
            }
        }

        let mut seen_bundle_keys = BTreeSet::new();
        for bundle in APP_BUNDLE_INDEX {
            if !seen_bundle_keys.insert(bundle.bundle_key) {
                errors.push(format!("duplicate bundle key: {}", bundle.bundle_key));
            }
            if !bundle.is_hle_desktop && !seen_app_ids.contains(bundle.app_id) {
                errors.push(format!(
                    "orphan bundle {} references unknown app_id {}",
                    bundle.bundle_key, bundle.app_id
                ));
            }
        }

        let mut category_counts = [(StartMenuCategory::Accessories, 0usize); 7];
        for (idx, cat) in StartMenuCategory::ALL.iter().copied().enumerate() {
            let count = self.apps.iter().filter(|a| a.category == cat).count();
            category_counts[idx] = (cat, count);
            if count == 0 {
                errors.push(format!("empty Start Menu category: {}", cat.label()));
            }
        }

        if errors.is_empty() {
            Ok(CatalogStats {
                total_apps: self.apps.len(),
                total_bundles: APP_BUNDLE_INDEX.len(),
                total_ntvdm_utilities: NTVDM_UTILITIES.len(),
                category_counts,
            })
        } else {
            Err(errors)
        }
    }
}

/// Resolves the best real PE bundle record for `(app_id, edition)`.
pub fn resolve_bundle_record_for_edition(
    app_id: &str,
    edition: WindowsEdition,
) -> Option<&'static AppBundleRecord> {
    let mut candidates: Vec<&'static AppBundleRecord> = APP_BUNDLE_INDEX
        .iter()
        .filter(|b| !b.is_hle_desktop && b.app_id.eq_ignore_ascii_case(app_id))
        .collect();

    if candidates.is_empty() {
        return None;
    }
    if candidates.len() == 1 {
        return Some(candidates[0]);
    }

    // Prefer exact edition tag match or prefix match (e.g. "win2k-2000" starts with "win2k"),
    // prioritizing edition-prefixed bundles (like `win11-notepad@win11`) over `vapp-*`.
    for pref in edition.bundle_tag_priority() {
        let mut matching: Vec<&'static AppBundleRecord> = candidates
            .iter()
            .copied()
            .filter(|b| b.edition_tag == *pref || b.edition_tag.starts_with(pref))
            .collect();
        if !matching.is_empty() {
            matching.sort_by_key(|b| {
                let is_vapp = b.bundle_key.starts_with("vapp-");
                (is_vapp, b.bundle_key)
            });
            return Some(matching[0]);
        }
    }

    candidates.sort_by_key(|b| b.bundle_key);
    Some(candidates[0])
}

// ============================================================================
// Desktop Shortcut Layout (Full Windows 2000 Experience Across All Editions)
// ============================================================================

/// Default icon rows per vertical desktop column (matches 1024x768 Win2k grid).
pub const DESKTOP_GRID_ROWS_PER_COLUMN: u8 = 8;

/// Builds the full Windows 2000-style desktop shortcut layout fused with modern,
/// classic, dev-tool, game, multimedia, and `davidly/ntvdm` shortcuts for ANY
/// Windows edition.
pub fn desktop_shortcuts_for_edition(edition: WindowsEdition) -> Vec<DesktopShortcut> {
    let mut shortcuts = Vec::new();
    let mut slot: u8 = 0;

    let mut push_slot = |mut item: DesktopShortcut| {
        item.grid_col = slot / DESKTOP_GRID_ROWS_PER_COLUMN;
        item.grid_row = slot % DESKTOP_GRID_ROWS_PER_COLUMN;
        slot = slot.saturating_add(1);
        shortcuts.push(item);
    };

    // Column 0 top: authentic Windows 2000 system shell icons with edition-native labels.
    push_slot(DesktopShortcut {
        id: "desktop-my-documents".to_string(),
        label: edition.documents_icon_label().to_string(),
        app_id: "explorer".to_string(),
        executable: "explorer.exe".to_string(),
        command: "explorer.exe ::{450D8FBA-AD25-11D0-98A8-0800361B1103}".to_string(),
        icon_role: "folder-documents".to_string(),
        grid_col: 0,
        grid_row: 0,
        category: StartMenuCategory::SystemTools,
        bundle_key: resolve_bundle_record_for_edition("explorer", edition)
            .map(|b| b.bundle_key.to_string()),
        is_system_icon: true,
        clsid: Some("{450D8FBA-AD25-11D0-98A8-0800361B1103}".to_string()),
    });

    push_slot(DesktopShortcut {
        id: "desktop-my-computer".to_string(),
        label: edition.computer_icon_label().to_string(),
        app_id: "explorer".to_string(),
        executable: "explorer.exe".to_string(),
        command: "explorer.exe ::{20D04FE0-3AEA-1069-A2D8-08002B30309D}".to_string(),
        icon_role: "computer".to_string(),
        grid_col: 0,
        grid_row: 0,
        category: StartMenuCategory::SystemTools,
        bundle_key: resolve_bundle_record_for_edition("explorer", edition)
            .map(|b| b.bundle_key.to_string()),
        is_system_icon: true,
        clsid: Some("{20D04FE0-3AEA-1069-A2D8-08002B30309D}".to_string()),
    });

    push_slot(DesktopShortcut {
        id: "desktop-network".to_string(),
        label: edition.network_icon_label().to_string(),
        app_id: "explorer".to_string(),
        executable: "explorer.exe".to_string(),
        command: "explorer.exe ::{208D2C60-3AEA-1069-A2D7-08002B30309D}".to_string(),
        icon_role: "network".to_string(),
        grid_col: 0,
        grid_row: 0,
        category: StartMenuCategory::Internet,
        bundle_key: resolve_bundle_record_for_edition("explorer", edition)
            .map(|b| b.bundle_key.to_string()),
        is_system_icon: true,
        clsid: Some("{208D2C60-3AEA-1069-A2D7-08002B30309D}".to_string()),
    });

    push_slot(DesktopShortcut {
        id: "desktop-recycle-bin".to_string(),
        label: "Recycle Bin".to_string(),
        app_id: "explorer".to_string(),
        executable: "explorer.exe".to_string(),
        command: "explorer.exe ::{645FF040-5081-101B-9F08-00AA002F954E}".to_string(),
        icon_role: "recycle-bin".to_string(),
        grid_col: 0,
        grid_row: 0,
        category: StartMenuCategory::SystemTools,
        bundle_key: resolve_bundle_record_for_edition("explorer", edition)
            .map(|b| b.bundle_key.to_string()),
        is_system_icon: true,
        clsid: Some("{645FF040-5081-101B-9F08-00AA002F954E}".to_string()),
    });

    // Pinned unified Win2k-style app shortcuts across Accessories, Games, Dev Tools,
    // Internet, Multimedia, System Tools, and DOS & Win16.
    let catalog = UnifiedCatalog::build_default();
    for app in catalog.all_apps().iter().filter(|a| a.desktop_pinned) {
        let resolved_bundle = catalog
            .resolve_bundle_for_edition(&app.id, edition)
            .map(|b| b.bundle_key.to_string())
            .or_else(|| app.bundle_key.clone());

        push_slot(DesktopShortcut {
            id: format!("desktop-{}", app.id),
            label: app.display_name.clone(),
            app_id: app.id.clone(),
            executable: app.executable.clone(),
            command: app.command.clone(),
            icon_role: app.icon_role.clone(),
            grid_col: 0,
            grid_row: 0,
            category: app.category,
            bundle_key: resolved_bundle,
            is_system_icon: false,
            clsid: None,
        });
    }

    shortcuts
}

// ============================================================================
// Start Menu Tree Builder (All 7 Authentic Categories Across Every Edition)
// ============================================================================

/// Pinned top-level Start Menu app ids (replicated cleanly across every edition).
const START_MENU_PINNED_IDS: &[&str] = &[
    "internet-explorer",
    "outlook-express",
    "cmd",
    "powershell",
    "notepad",
    "notepadpp",
    "mspaint",
    "calc",
    "dev-cpp",
    "idafree",
    "sol",
    "winmine",
    "ntvdm-edit",
    "ntvdm-winfile",
];

/// Builds the complete fused Start Menu tree for ANY Windows edition so
/// every edition gets all seven authentic categories (`Accessories`, `Games`,
/// `Development Tools`, `Internet`, `Multimedia`, `System Tools`, `DOS & Win16`),
/// all real PE bundles resolved for that edition, and all `davidly/ntvdm` utilities.
pub fn start_menu_tree_for_edition(edition: WindowsEdition) -> StartMenuTree {
    let catalog = UnifiedCatalog::build_default();
    let programs_label = edition.programs_label();

    let to_menu_item = |app: &CatalogAppEntry, path: Vec<String>| -> StartMenuItem {
        let resolved_bundle = catalog
            .resolve_bundle_for_edition(&app.id, edition)
            .map(|b| b.bundle_key.to_string())
            .or_else(|| app.bundle_key.clone());

        // Adjust system install paths for NT4/Win2000 C:\WINNT root when appropriate.
        let install_dir = if !edition.is_classic() || edition == WindowsEdition::Win95
            || edition == WindowsEdition::Win98
            || edition == WindowsEdition::WinMe
        {
            app.install_dir.clone()
        } else if let Some(rest) = app.install_dir.strip_prefix("C:\\Windows") {
            format!("{}{}", edition.windows_dir(), rest)
        } else {
            app.install_dir.clone()
        };

        StartMenuItem {
            app_id: app.id.clone(),
            label: app.display_name.clone(),
            executable: app.executable.clone(),
            command: app.command.clone(),
            category: app.category,
            runtime_kind: app.runtime_kind,
            bundle_key: resolved_bundle,
            install_dir,
            icon_role: app.icon_role.clone(),
            ntvdm_subsystem: app.ntvdm_subsystem,
            start_menu_path: path,
        }
    };

    let mut pinned_items = Vec::with_capacity(START_MENU_PINNED_IDS.len());
    for pinned_id in START_MENU_PINNED_IDS {
        if let Some(app) = catalog.find_app(pinned_id) {
            pinned_items.push(to_menu_item(app, vec!["Pinned".to_string()]));
        }
    }

    let mut categories = Vec::with_capacity(StartMenuCategory::ALL.len());
    let mut total_apps = 0usize;

    for category in StartMenuCategory::ALL {
        let cat_label = category.label().to_string();
        let path = vec![programs_label.to_string(), cat_label.clone()];

        let mut items: Vec<StartMenuItem> = catalog
            .apps_in_category(category)
            .into_iter()
            .map(|app| to_menu_item(app, path.clone()))
            .collect();

        // Keep deterministic alphabetical order within each category folder.
        items.sort_by(|a, b| {
            a.label
                .to_ascii_lowercase()
                .cmp(&b.label.to_ascii_lowercase())
                .then_with(|| a.app_id.cmp(&b.app_id))
        });

        let count = items.len();
        total_apps += count;

        categories.push(StartMenuFolder {
            name: cat_label,
            category,
            path,
            folders: Vec::new(),
            items,
            total_items: count,
        });
    }

    StartMenuTree {
        edition,
        root_label: edition.display_name().to_string(),
        programs_label: programs_label.to_string(),
        hle_desktop_bundle: edition.hle_desktop_bundle_key().to_string(),
        pinned_items,
        categories,
        total_apps,
    }
}

// ============================================================================
// Internal Helpers
// ============================================================================

fn normalize_lookup_key(raw: &str) -> String {
    let trimmed = raw.trim();
    let base = trimmed
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(trimmed);
    base.to_ascii_lowercase()
}

fn strip_exe_ext(name: &str) -> &str {
    name.strip_suffix(".exe")
        .or_else(|| name.strip_suffix(".com"))
        .or_else(|| name.strip_suffix(".bat"))
        .unwrap_or(name)
}

fn resolve_alias(norm: &str) -> &str {
    match norm {
        "calculator" => "calc",
        "paint" => "mspaint",
        "notepad++" => "notepadpp",
        "devcpp" => "dev-cpp",
        "idag" | "idag.exe" => "idafree",
        "doukutsu" | "doukutsu.exe" => "cavestory",
        "ski32" | "ski32.exe" => "skifree",
        "solitaire" => "sol",
        "minesweeper" => "winmine",
        "hearts" => "mshearts",
        "kmeleon" | "k-meleon" => "kmforwin2k",
        "iexplore" | "iexplore.exe" => "internet-explorer",
        "wmplayer" | "wmplayer.exe" => "windows-media-player",
        "moviemaker" | "moviemk" => "movie-maker",
        "pwsh" => "powershell",
        "regedt32" => "regedit",
        "sndvol" => "sndvol32",
        "edit" | "edit.com" => "ntvdm-edit",
        "debug" | "debug.exe" => "ntvdm-debug",
        "qbasic" | "qbasic.exe" => "ntvdm-qbasic",
        "mem" | "mem.exe" => "ntvdm-mem",
        "xcopy" | "xcopy.exe" => "ntvdm-xcopy",
        "choice" | "choice.com" => "ntvdm-choice",
        "sys" | "sys.com" => "ntvdm-sys",
        "fdisk" | "fdisk.exe" => "ntvdm-fdisk",
        "chkdsk" | "chkdsk.exe" => "ntvdm-chkdsk",
        "tree" | "tree.com" => "ntvdm-tree",
        "more" | "more.com" => "ntvdm-more",
        "sort" | "sort.exe" => "ntvdm-sort",
        "find" | "find.exe" => "ntvdm-find",
        "fc" | "fc.exe" => "ntvdm-fc",
        "attrib" | "attrib.exe" => "ntvdm-attrib",
        "doskey" | "doskey.com" => "ntvdm-doskey",
        "winfile" | "winfile.exe" => "ntvdm-winfile",
        "progman" | "progman.exe" => "ntvdm-progman",
        "write" | "write.exe" => "ntvdm-write",
        "pbrush" | "pbrush.exe" => "ntvdm-pbrush",
        "cardfile" | "cardfile.exe" => "ntvdm-cardfile",
        "clock" | "clock.exe" => "ntvdm-clock",
        "calendar" | "calendar.exe" => "ntvdm-calendar",
        "command" | "command.com" => "ntvdm-command",
        _ => norm,
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_integrity_and_zero_orphan_bundles() {
        let catalog = UnifiedCatalog::build_default();
        let stats = catalog
            .validate_integrity()
            .expect("catalog integrity check should pass with zero errors");

        assert_eq!(stats.total_bundles, 104, "all 104 index.json bundles must be registered");
        assert!(stats.total_ntvdm_utilities >= 24, "all davidly/ntvdm utilities must be present");
        assert!(stats.total_apps >= 100, "unified catalog must include all Win32, portable, and NTVDM apps");

        for (cat, count) in stats.category_counts {
            assert!(count > 0, "category {:?} must not be empty", cat);
        }
    }

    #[test]
    fn all_requested_real_pe_bundles_are_present() {
        let catalog = UnifiedCatalog::build_default();
        let required_pe_apps = [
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
            "hpsw",
            "hypertrm",
            "inkscape",
            "internet-explorer",
            "jasspa",
            "lynx",
            "madonion",
            "messenger",
            "microsoft-chat",
            "milkytracker",
            "movie-maker",
            "mshearts",
            "mspaint",
            "outlook-express",
            "regedit",
            "websvr",
            "windows-media-player",
            "windows-photo-viewer",
            "windows-sidebar",
            "atomicftp",
            "atomicweb",
            "nethack",
            "netmeeting",
            "netshow",
            "notepadpp",
            "online-services",
            "oracle-java",
            "pce",
            "picoxt",
            "pinball",
            "plus",
            "real",
            "skifree",
            "sndrec32",
            "sndvol32",
            "sol",
            "spider",
            "superpi",
            "taskmgr",
            "vfp",
            "winamp",
            "windows-accessories",
            "windows-mail",
            "windows-messaging",
            "winmine",
            "winrar",
            "winver",
            "winzip",
            "wordpad",
            "xaos",
        ];

        for app_id in required_pe_apps {
            let app = catalog
                .find_app(app_id)
                .unwrap_or_else(|| panic!("missing PE app in catalog: {app_id}"));
            let bundle = catalog
                .resolve_bundle_for_edition(&app.id, WindowsEdition::Win2000)
                .unwrap_or_else(|| panic!("missing real PE bundle for app: {app_id}"));
            assert!(bundle.bytes > 0, "bundle {} has zero bytes", bundle.bundle_key);
        }
    }

    #[test]
    fn all_24_requested_ntvdm_dos_and_win16_utilities_are_present() {
        let catalog = UnifiedCatalog::build_default();
        let required_ntvdm_exes = [
            "edit.com",
            "debug.exe",
            "qbasic.exe",
            "mem.exe",
            "xcopy.exe",
            "choice.com",
            "sys.com",
            "fdisk.exe",
            "chkdsk.exe",
            "tree.com",
            "more.com",
            "sort.exe",
            "find.exe",
            "fc.exe",
            "attrib.exe",
            "doskey.com",
            "winfile.exe",
            "progman.exe",
            "sol.exe",
            "winmine.exe",
            "write.exe",
            "pbrush.exe",
            "cardfile.exe",
            "clock.exe",
        ];

        let ntvdm_list = catalog.ntvdm_utilities();
        for exe in required_ntvdm_exes {
            let found = ntvdm_list
                .iter()
                .find(|u| u.executable.eq_ignore_ascii_case(exe))
                .unwrap_or_else(|| panic!("missing davidly/ntvdm utility: {exe}"));
            assert_eq!(found.category, StartMenuCategory::DosAndWin16);
            assert!(found.ntvdm_subsystem.is_some());
            assert_eq!(found.command, found.executable);
            assert!(!found.command.starts_with("ntvdm "));
        }
    }

    #[test]
    fn start_menu_tree_fuses_all_7_categories_across_every_edition() {
        let expected_labels = [
            "Accessories",
            "Games",
            "Development Tools",
            "Internet",
            "Multimedia",
            "System Tools",
            "DOS & Win16",
        ];

        let catalog = UnifiedCatalog::build_default();
        let expected_total = catalog.all_apps().len();

        for edition in WindowsEdition::ALL {
            let tree = start_menu_tree_for_edition(edition);
            assert_eq!(tree.edition, edition);
            assert_eq!(tree.total_apps, expected_total, "edition {:?} missing apps", edition);
            assert_eq!(tree.categories.len(), 7);
            assert!(!tree.pinned_items.is_empty());

            let labels: Vec<&str> = tree.categories.iter().map(|c| c.name.as_str()).collect();
            assert_eq!(labels.as_slice(), expected_labels.as_slice());

            for folder in &tree.categories {
                assert_eq!(folder.total_items, folder.items.len());
                assert!(folder.total_items > 0);
            }
        }
    }

    #[test]
    fn edition_native_pe_bundle_resolution_picks_exact_edition_builds() {
        let catalog = UnifiedCatalog::build_default();

        assert_eq!(
            catalog.resolve_bundle_for_edition("notepad", WindowsEdition::Win2000).unwrap().bundle_key,
            "win2k-notepad@winxp"
        );
        assert_eq!(
            catalog.resolve_bundle_for_edition("notepad", WindowsEdition::WinXp).unwrap().bundle_key,
            "vapp-notepad@winxp"
        );
        assert_eq!(
            catalog.resolve_bundle_for_edition("notepad", WindowsEdition::Win7).unwrap().bundle_key,
            "win7-notepad@win7"
        );
        assert_eq!(
            catalog.resolve_bundle_for_edition("notepad", WindowsEdition::Win10).unwrap().bundle_key,
            "win10-notepad@win10"
        );
        assert_eq!(
            catalog.resolve_bundle_for_edition("notepad", WindowsEdition::Win11).unwrap().bundle_key,
            "win11-notepad@win11"
        );
        assert_eq!(
            catalog.resolve_bundle_for_edition("calc", WindowsEdition::Win2000).unwrap().bundle_key,
            "win2k-calc@winxp"
        );
        assert_eq!(
            catalog.resolve_bundle_for_edition("calc", WindowsEdition::Win7).unwrap().bundle_key,
            "win7-calc@win7"
        );
        assert_eq!(
            catalog.resolve_bundle_for_edition("cmd", WindowsEdition::Win11).unwrap().bundle_key,
            "win11-cmd@win11"
        );
        assert_eq!(
            catalog.resolve_bundle_for_edition("powershell", WindowsEdition::Win11).unwrap().bundle_key,
            "win11-powershell@win11"
        );
    }

    #[test]
    fn desktop_shortcuts_replicate_win2k_experience_without_grid_collisions() {
        for edition in WindowsEdition::ALL {
            let shortcuts = desktop_shortcuts_for_edition(edition);
            assert!(shortcuts.len() >= 20, "edition {:?} should have rich Win2k-style desktop", edition);

            // First 4 icons are the authentic system shell icons.
            assert!(shortcuts[0].is_system_icon);
            assert!(shortcuts[1].is_system_icon);
            assert!(shortcuts[2].is_system_icon);
            assert!(shortcuts[3].is_system_icon);
            assert_eq!(shortcuts[1].label, edition.computer_icon_label());
            assert_eq!(shortcuts[3].label, "Recycle Bin");

            // Verify zero grid coordinate collisions and zero duplicate shortcut ids.
            let mut used_cells = BTreeSet::new();
            let mut used_ids = BTreeSet::new();
            for sc in &shortcuts {
                assert!(
                    used_cells.insert((sc.grid_col, sc.grid_row)),
                    "grid collision at ({}, {}) on {:?}",
                    sc.grid_col,
                    sc.grid_row,
                    edition
                );
                assert!(
                    used_ids.insert(sc.id.as_str()),
                    "duplicate desktop shortcut id {} on {:?}",
                    sc.id,
                    edition
                );
            }

            // Ensure dev tools, games, accessories, and DOS/Win16 are all represented on desktop.
            assert!(shortcuts.iter().any(|s| s.category == StartMenuCategory::DevelopmentTools));
            assert!(shortcuts.iter().any(|s| s.category == StartMenuCategory::Games));
            assert!(shortcuts.iter().any(|s| s.category == StartMenuCategory::Accessories));
            assert!(shortcuts.iter().any(|s| s.category == StartMenuCategory::DosAndWin16));
        }
    }

    #[test]
    fn alias_and_path_lookup_works_for_win32_and_ntvdm() {
        let catalog = UnifiedCatalog::build_default();

        assert_eq!(catalog.find_app("C:\\Program Files\\IDA Free\\idag.exe").unwrap().id, "idafree");
        assert_eq!(catalog.find_app("NOTEPAD++").unwrap().id, "notepadpp");
        assert_eq!(catalog.find_app("devcpp").unwrap().id, "dev-cpp");
        assert_eq!(catalog.find_app("Doukutsu.exe").unwrap().id, "cavestory");
        assert_eq!(catalog.find_app("EDIT.COM").unwrap().id, "ntvdm-edit");
        assert_eq!(catalog.find_app("qbasic").unwrap().id, "ntvdm-qbasic");
        assert_eq!(catalog.find_app("C:\\WINDOWS\\WINFILE.EXE").unwrap().id, "ntvdm-winfile");
        assert_eq!(catalog.find_app("progman.exe").unwrap().id, "ntvdm-progman");
    }

    #[test]
    fn hle_desktop_bundles_map_for_all_editions() {
        let all_keys: BTreeSet<&str> = APP_BUNDLE_INDEX.iter().map(|b| b.bundle_key).collect();
        for edition in WindowsEdition::ALL {
            let key = edition.hle_desktop_bundle_key();
            assert!(all_keys.contains(key), "missing HRT desktop bundle {} for {:?}", key, edition);
        }
    }
}
