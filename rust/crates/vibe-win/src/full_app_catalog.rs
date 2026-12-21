#![forbid(unsafe_code)]

//! Unified Windows application catalog for Start Menu, Desktop shortcuts,
//! Taskbar pins, live search, and launch dispatch across `vibe-wasm` and `vibe-box`.
//!
//! Combines:
//! - All 117 real Win32 / inbox entries from [`crate::app_catalog_launcher::APP_CATALOG`]
//!   (covering all 104 `.vab` app bundles in `public/app-bundles/index.json`).
//! - All 54 PE-reassembled applications in [`crate::recomp::app_launcher::RecompAppId`].
//! - Win32 DOOM (`doom.exe`) and Control Panel / Settings applets.
//! - Host Electron / desktop companion apps (`vscode`, `claude`, `cursor`, `opencode`,
//!   `antigravity`, `vesktop`, `prism-launcher`).
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::app_catalog_launcher::{
    APP_CATALOG, AppCatalogEntry, LaunchTarget, StartMenuCategory, WindowsEdition,
};
use crate::recomp::app_launcher::{ALL_RECOMP_APP_IDS, RecompAppId};

/// Clean Start Menu category grouping for the full Windows catalog.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum AppMenuGroup {
    Accessories,
    Games,
    Development,
    CreativeAndMedia,
    InternetAndComms,
    SystemAndAdmin,
    UtilitiesAndOffice,
}

impl AppMenuGroup {
    /// All 7 Start Menu groups in display order.
    pub const ALL: [AppMenuGroup; 7] = [
        AppMenuGroup::Accessories,
        AppMenuGroup::Games,
        AppMenuGroup::Development,
        AppMenuGroup::CreativeAndMedia,
        AppMenuGroup::InternetAndComms,
        AppMenuGroup::SystemAndAdmin,
        AppMenuGroup::UtilitiesAndOffice,
    ];

    /// Display folder label for Start Menu / Programs submenus.
    pub const fn label(self) -> &'static str {
        match self {
            AppMenuGroup::Accessories => "Accessories",
            AppMenuGroup::Games => "Games",
            AppMenuGroup::Development => "Development Tools",
            AppMenuGroup::CreativeAndMedia => "Creative & Media",
            AppMenuGroup::InternetAndComms => "Internet & Communications",
            AppMenuGroup::SystemAndAdmin => "System & Admin Tools",
            AppMenuGroup::UtilitiesAndOffice => "Utilities & Office",
        }
    }

    /// Stable machine identifier for Start Menu folder nodes.
    pub const fn folder_id(self) -> &'static str {
        match self {
            AppMenuGroup::Accessories => "cat_accessories",
            AppMenuGroup::Games => "cat_games",
            AppMenuGroup::Development => "cat_development",
            AppMenuGroup::CreativeAndMedia => "cat_creative_media",
            AppMenuGroup::InternetAndComms => "cat_internet_comms",
            AppMenuGroup::SystemAndAdmin => "cat_system_admin",
            AppMenuGroup::UtilitiesAndOffice => "cat_utilities_office",
        }
    }
}

/// How the native Windows shell dispatches a catalog entry when launched.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CatalogLaunchDispatch {
    /// Open directly inside Rust via `RecompAppInstance::open(id, edition_id)`.
    Recomp(RecompAppId),
    /// Dispatch to the host bridge (`vibe_native_win_take_host_launch` -> VAB bundle / Electron).
    HostBundle(&'static str),
    /// Open a native shell built-in (`explorer`, `control`, `run`).
    ShellBuiltin(&'static str),
}

/// Unified descriptor for every launchable Windows app across Start Menu,
/// Desktop shortcuts, Taskbar pins, and live search.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FullCatalogEntry {
    pub id: &'static str,
    pub display_name: &'static str,
    pub exe_name: &'static str,
    pub aliases: &'static [&'static str],
    pub group: AppMenuGroup,
    pub icon_slug: &'static str,
    pub recomp_app_id: Option<RecompAppId>,
    pub host_bundle_id: Option<&'static str>,
    pub shell_builtin_id: Option<&'static str>,
    pub is_inbox: bool,
    pub default_window_size: (u32, u32),
}

impl FullCatalogEntry {
    /// Primary launch dispatch for this entry.
    ///
    /// Prefers native shell built-ins for Explorer/Control Panel, then native
    /// Rust `RecompAppId` (instant zero-network launch in both `vibe-wasm` and
    /// `vibe-box`), then the host VAB bundle / Electron bridge.
    pub const fn primary_dispatch(&self) -> CatalogLaunchDispatch {
        if let Some(builtin) = self.shell_builtin_id {
            return CatalogLaunchDispatch::ShellBuiltin(builtin);
        }
        if let Some(recomp) = self.recomp_app_id {
            return CatalogLaunchDispatch::Recomp(recomp);
        }
        if let Some(bundle) = self.host_bundle_id {
            return CatalogLaunchDispatch::HostBundle(bundle);
        }
        CatalogLaunchDispatch::HostBundle(self.exe_name)
    }

    /// Returns the best host launch token (`vapp-*`, Electron ID, or `.exe`)
    /// if the caller wants to route through `vibe_native_win_take_host_launch`.
    pub const fn host_launch_token(&self) -> &'static str {
        if let Some(bundle) = self.host_bundle_id {
            bundle
        } else {
            self.exe_name
        }
    }
}

/// Resolved launch plan returned by [`resolve_launch`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CatalogLaunchPlan {
    pub entry: FullCatalogEntry,
    pub primary: CatalogLaunchDispatch,
    pub recomp_app_id: Option<RecompAppId>,
    pub host_bundle_id: Option<&'static str>,
}

/// Grouped section for Start Menu category views.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppMenuGroupSection {
    pub group: AppMenuGroup,
    pub label: &'static str,
    pub folder_id: &'static str,
    pub entries: Vec<FullCatalogEntry>,
}

/// Alphabetical section (`#`, `A`..`Z`) for Windows 10/11 All Apps views.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlphabeticalCatalogSection {
    pub header: char,
    pub entries: Vec<FullCatalogEntry>,
}

/// Additional entries not yet in `APP_CATALOG` (extra `RecompAppId` CPL/modern
/// apps, Win32 DOOM, and host Electron apps).
const EXTRA_CATALOG_ENTRIES: &[FullCatalogEntry] = &[
    FullCatalogEntry {
        id: "settings",
        display_name: "Settings",
        exe_name: "SystemSettings.exe",
        aliases: &["ms-settings:", "systemsettings", "windows settings"],
        group: AppMenuGroup::SystemAndAdmin,
        icon_slug: "settings",
        recomp_app_id: Some(RecompAppId::Settings),
        host_bundle_id: None,
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (900, 620),
    },
    FullCatalogEntry {
        id: "msedge",
        display_name: "Microsoft Edge",
        exe_name: "msedge.exe",
        aliases: &["edge", "microsoft edge", "browser"],
        group: AppMenuGroup::InternetAndComms,
        icon_slug: "msedge",
        recomp_app_id: Some(RecompAppId::Edge),
        host_bundle_id: None,
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (980, 660),
    },
    FullCatalogEntry {
        id: "appwiz",
        display_name: "Programs and Features",
        exe_name: "appwiz.cpl",
        aliases: &["add remove programs", "appwiz.cpl", "uninstall"],
        group: AppMenuGroup::SystemAndAdmin,
        icon_slug: "control",
        recomp_app_id: Some(RecompAppId::AppWizCpl),
        host_bundle_id: None,
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (740, 520),
    },
    FullCatalogEntry {
        id: "main-cpl",
        display_name: "Mouse Properties",
        exe_name: "main.cpl",
        aliases: &["mouse", "main.cpl"],
        group: AppMenuGroup::SystemAndAdmin,
        icon_slug: "control",
        recomp_app_id: Some(RecompAppId::MainCpl),
        host_bundle_id: None,
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (440, 460),
    },
    FullCatalogEntry {
        id: "ncpa",
        display_name: "Network Connections",
        exe_name: "ncpa.cpl",
        aliases: &["network", "ncpa.cpl"],
        group: AppMenuGroup::SystemAndAdmin,
        icon_slug: "network",
        recomp_app_id: Some(RecompAppId::NcpaCpl),
        host_bundle_id: None,
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (700, 460),
    },
    FullCatalogEntry {
        id: "intl",
        display_name: "Regional and Language Options",
        exe_name: "intl.cpl",
        aliases: &["region", "language", "intl.cpl"],
        group: AppMenuGroup::SystemAndAdmin,
        icon_slug: "control",
        recomp_app_id: Some(RecompAppId::IntlCpl),
        host_bundle_id: None,
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (460, 440),
    },
    FullCatalogEntry {
        id: "powercfg",
        display_name: "Power Options",
        exe_name: "powercfg.cpl",
        aliases: &["power", "powercfg.cpl"],
        group: AppMenuGroup::SystemAndAdmin,
        icon_slug: "control",
        recomp_app_id: Some(RecompAppId::PowerCfg),
        host_bundle_id: None,
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (480, 440),
    },
    FullCatalogEntry {
        id: "firewall",
        display_name: "Windows Firewall",
        exe_name: "firewall.cpl",
        aliases: &["firewall.cpl", "windows defender firewall"],
        group: AppMenuGroup::SystemAndAdmin,
        icon_slug: "control",
        recomp_app_id: Some(RecompAppId::FirewallCpl),
        host_bundle_id: None,
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (680, 480),
    },
    FullCatalogEntry {
        id: "doom",
        display_name: "DOOM (Win32)",
        exe_name: "doom.exe",
        aliases: &["doom", "freedoom", "doom.exe", "game-doom-win32"],
        group: AppMenuGroup::Games,
        icon_slug: "games",
        recomp_app_id: None,
        host_bundle_id: Some("doom.exe"),
        shell_builtin_id: None,
        is_inbox: false,
        default_window_size: (640, 480),
    },
    FullCatalogEntry {
        id: "vscode",
        display_name: "VS Code",
        exe_name: "Code.exe",
        aliases: &["vscode", "code", "visual studio code"],
        group: AppMenuGroup::Development,
        icon_slug: "vscode",
        recomp_app_id: None,
        host_bundle_id: Some("vscode"),
        shell_builtin_id: None,
        is_inbox: false,
        default_window_size: (1024, 680),
    },
    FullCatalogEntry {
        id: "cursor",
        display_name: "Cursor",
        exe_name: "Cursor.exe",
        aliases: &["cursor"],
        group: AppMenuGroup::Development,
        icon_slug: "cursor",
        recomp_app_id: None,
        host_bundle_id: Some("cursor"),
        shell_builtin_id: None,
        is_inbox: false,
        default_window_size: (1024, 680),
    },
    FullCatalogEntry {
        id: "opencode",
        display_name: "OpenCode",
        exe_name: "opencode.exe",
        aliases: &["opencode"],
        group: AppMenuGroup::Development,
        icon_slug: "opencode",
        recomp_app_id: None,
        host_bundle_id: Some("opencode"),
        shell_builtin_id: None,
        is_inbox: false,
        default_window_size: (960, 640),
    },
    FullCatalogEntry {
        id: "antigravity",
        display_name: "Antigravity",
        exe_name: "Antigravity.exe",
        aliases: &["antigravity", "antigrav"],
        group: AppMenuGroup::Development,
        icon_slug: "antigravity",
        recomp_app_id: None,
        host_bundle_id: Some("antigravity"),
        shell_builtin_id: None,
        is_inbox: false,
        default_window_size: (1024, 680),
    },
    FullCatalogEntry {
        id: "claude",
        display_name: "Claude",
        exe_name: "Claude.exe",
        aliases: &["claude", "claude desktop"],
        group: AppMenuGroup::InternetAndComms,
        icon_slug: "claude",
        recomp_app_id: None,
        host_bundle_id: Some("claude"),
        shell_builtin_id: None,
        is_inbox: false,
        default_window_size: (960, 640),
    },
    FullCatalogEntry {
        id: "vesktop",
        display_name: "Vesktop",
        exe_name: "Vesktop.exe",
        aliases: &["vesktop", "discord"],
        group: AppMenuGroup::InternetAndComms,
        icon_slug: "vesktop",
        recomp_app_id: None,
        host_bundle_id: Some("vesktop"),
        shell_builtin_id: None,
        is_inbox: false,
        default_window_size: (960, 640),
    },
    FullCatalogEntry {
        id: "prism-launcher",
        display_name: "Prism Launcher",
        exe_name: "prismlauncher.exe",
        aliases: &["prism-launcher", "prism", "minecraft", "game-minecraft-launcher"],
        group: AppMenuGroup::Games,
        icon_slug: "prism-launcher",
        recomp_app_id: None,
        host_bundle_id: Some("prism-launcher"),
        shell_builtin_id: None,
        is_inbox: false,
        default_window_size: (900, 620),
    },
    FullCatalogEntry {
        id: "my-computer",
        display_name: "My Computer",
        exe_name: "explorer.exe",
        aliases: &["my computer", "this pc", "computer"],
        group: AppMenuGroup::SystemAndAdmin,
        icon_slug: "computer",
        recomp_app_id: None,
        host_bundle_id: None,
        shell_builtin_id: Some("explorer"),
        is_inbox: true,
        default_window_size: (820, 560),
    },
    FullCatalogEntry {
        id: "recycle-bin",
        display_name: "Recycle Bin",
        exe_name: "explorer.exe",
        aliases: &["recycle bin", "trash"],
        group: AppMenuGroup::SystemAndAdmin,
        icon_slug: "recycle-bin",
        recomp_app_id: None,
        host_bundle_id: None,
        shell_builtin_id: Some("explorer"),
        is_inbox: true,
        default_window_size: (760, 520),
    },
    // Classic Windows 3.1 / Win16 apps exposed across every edition including Windows 11.
    FullCatalogEntry {
        id: "reversi",
        display_name: "Reversi (Win 3.1)",
        exe_name: "reversi.exe",
        aliases: &["reversi", "reversi.exe", "ntvdm-reversi"],
        group: AppMenuGroup::Games,
        icon_slug: "games",
        recomp_app_id: None,
        host_bundle_id: Some("bowep"),
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (420, 420),
    },
    FullCatalogEntry {
        id: "cardfile",
        display_name: "Cardfile (Win 3.1)",
        exe_name: "cardfile.exe",
        aliases: &["cardfile", "cardfile.exe", "ntvdm-cardfile"],
        group: AppMenuGroup::Accessories,
        icon_slug: "notepad",
        recomp_app_id: None,
        host_bundle_id: Some("wordpad"),
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (560, 400),
    },
    FullCatalogEntry {
        id: "calendar",
        display_name: "Calendar (Win 3.1)",
        exe_name: "calendar.exe",
        aliases: &["calendar", "calendar.exe", "ntvdm-calendar"],
        group: AppMenuGroup::Accessories,
        icon_slug: "winver",
        recomp_app_id: None,
        host_bundle_id: Some("winver"),
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (480, 380),
    },
    FullCatalogEntry {
        id: "clock",
        display_name: "Clock (Win 3.1)",
        exe_name: "clock.exe",
        aliases: &["clock", "clock.exe", "ntvdm-clock"],
        group: AppMenuGroup::Accessories,
        icon_slug: "winver",
        recomp_app_id: None,
        host_bundle_id: Some("winver"),
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (320, 320),
    },
    FullCatalogEntry {
        id: "write",
        display_name: "Write (Win 3.1)",
        exe_name: "write.exe",
        aliases: &["write", "write.exe", "ntvdm-write"],
        group: AppMenuGroup::Accessories,
        icon_slug: "wordpad",
        recomp_app_id: None,
        host_bundle_id: Some("wordpad"),
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (680, 480),
    },
    FullCatalogEntry {
        id: "pbrush",
        display_name: "Paintbrush (Win 3.1)",
        exe_name: "pbrush.exe",
        aliases: &["pbrush", "pbrush.exe", "paintbrush"],
        group: AppMenuGroup::CreativeAndMedia,
        icon_slug: "paint",
        recomp_app_id: None,
        host_bundle_id: Some("mspaint"),
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (720, 520),
    },
    FullCatalogEntry {
        id: "skifree",
        display_name: "SkiFree (Win 3.1)",
        exe_name: "ski32.exe",
        aliases: &["skifree", "ski32", "ski32.exe", "win31-skifree"],
        group: AppMenuGroup::Games,
        icon_slug: "games",
        recomp_app_id: None,
        host_bundle_id: Some("skifree"),
        shell_builtin_id: None,
        is_inbox: false,
        default_window_size: (640, 480),
    },
    FullCatalogEntry {
        id: "win16-terminal",
        display_name: "Terminal (Win 3.1)",
        exe_name: "terminal.exe",
        aliases: &["win16-terminal", "terminal.exe"],
        group: AppMenuGroup::InternetAndComms,
        icon_slug: "cmd",
        recomp_app_id: None,
        host_bundle_id: Some("cmd"),
        shell_builtin_id: None,
        is_inbox: true,
        default_window_size: (640, 420),
    },
];

/// Maps a numeric `native_win` edition ID (`0..=12`) to [`WindowsEdition`].
pub const fn windows_edition_from_id(edition_id: u32) -> WindowsEdition {
    match edition_id {
        0 => WindowsEdition::Win31,
        1 => WindowsEdition::Win95,
        2 => WindowsEdition::Win98,
        3 => WindowsEdition::WinMe,
        4 => WindowsEdition::WinNt4,
        5 => WindowsEdition::Win2k,
        6 => WindowsEdition::WinXp,
        7 => WindowsEdition::WinVista,
        8 => WindowsEdition::Win7,
        9 => WindowsEdition::Win8,
        10 => WindowsEdition::Win81,
        11 => WindowsEdition::Win10,
        _ => WindowsEdition::Win11,
    }
}

/// Maps any catalog ID to its native PE-reassembled [`RecompAppId`], if one exists.
pub fn recomp_app_id_for_catalog_id(id: &str) -> Option<RecompAppId> {
    match id {
        "calc" => Some(RecompAppId::Calculator),
        "notepad" => Some(RecompAppId::Notepad),
        "taskmgr" => Some(RecompAppId::TaskManager),
        "mspaint" => Some(RecompAppId::Paint),
        "regedit" => Some(RecompAppId::RegEdit),
        "wordpad" => Some(RecompAppId::WordPad),
        "cmd" => Some(RecompAppId::CmdPrompt),
        "powershell" | "wt" => Some(RecompAppId::PowerShell),
        "settings" => Some(RecompAppId::Settings),
        "msedge" | "iexplore" => Some(RecompAppId::Edge),
        "winmine" => Some(RecompAppId::Minesweeper),
        "sol" => Some(RecompAppId::Solitaire),
        "freecell" => Some(RecompAppId::FreeCell),
        "spider" => Some(RecompAppId::Spider),
        "mshearts" => Some(RecompAppId::Hearts),
        "pinball" => Some(RecompAppId::Pinball),
        "dxdiag" => Some(RecompAppId::DxDiag),
        "charmap" => Some(RecompAppId::CharMap),
        "clipbrd" => Some(RecompAppId::Clipbrd),
        "sndvol32" => Some(RecompAppId::SndVol32),
        "osk" => Some(RecompAppId::Osk),
        "mplay32" => Some(RecompAppId::MPlay32),
        "snippingtool" => Some(RecompAppId::SnippingTool),
        "winver" => Some(RecompAppId::WinVer),
        "appwiz" => Some(RecompAppId::AppWizCpl),
        "main-cpl" => Some(RecompAppId::MainCpl),
        "ncpa" => Some(RecompAppId::NcpaCpl),
        "services" => Some(RecompAppId::ServicesMsc),
        "msconfig" => Some(RecompAppId::MsConfig),
        "eventvwr" => Some(RecompAppId::EventVwr),
        "diskmgmt" => Some(RecompAppId::DiskMgmt),
        "intl" => Some(RecompAppId::IntlCpl),
        "powercfg" => Some(RecompAppId::PowerCfg),
        "firewall" => Some(RecompAppId::FirewallCpl),
        "winfile" => Some(RecompAppId::WinFile),
        "progman" => Some(RecompAppId::ProgMan),
        "notepadpp" => Some(RecompAppId::NotepadPlusPlus),
        "dev-cpp" => Some(RecompAppId::DevCpp),
        "idafree" => Some(RecompAppId::IdaFree),
        "winrar" => Some(RecompAppId::WinRar),
        "everything" => Some(RecompAppId::Everything),
        "foxit" => Some(RecompAppId::Foxit),
        "audacity" => Some(RecompAppId::Audacity),
        "blender" => Some(RecompAppId::Blender),
        "inkscape" => Some(RecompAppId::Inkscape),
        "cavestory" => Some(RecompAppId::CaveStory),
        "milkytracker" => Some(RecompAppId::MilkyTracker),
        "freeciv" => Some(RecompAppId::Freeciv),
        "fasm" => Some(RecompAppId::Fasm),
        "hypertrm" => Some(RecompAppId::HyperTrm),
        "moviemk" => Some(RecompAppId::MovieMaker),
        "msimn" => Some(RecompAppId::OutlookExpress),
        "wmplayer" => Some(RecompAppId::Wmp),
        "photoviewer" => Some(RecompAppId::PhotoViewer),
        _ => None,
    }
}

fn menu_group_for_catalog_entry(entry: &AppCatalogEntry) -> AppMenuGroup {
    match entry.id {
        "dev-cpp"
        | "notepadpp"
        | "idafree"
        | "fasm"
        | "jasspa"
        | "vfp"
        | "python"
        | "borland"
        | "actor"
        | "devstudio"
        | "vbados"
        | "oracle-java" => AppMenuGroup::Development,

        "audacity"
        | "blender"
        | "inkscape"
        | "milkytracker"
        | "moviemk"
        | "wmplayer"
        | "photoviewer"
        | "winamp"
        | "gimp"
        | "vlc"
        | "povray"
        | "xaos"
        | "real"
        | "netshow"
        | "mplay32"
        | "sndrec32"
        | "sndvol32" => AppMenuGroup::CreativeAndMedia,

        "iexplore"
        | "msimn"
        | "hypertrm"
        | "lynx"
        | "frontpage-express"
        | "atomicftp"
        | "atomicweb"
        | "messenger"
        | "microsoft-chat"
        | "netmeeting"
        | "online-services"
        | "websvr"
        | "windows-mail"
        | "windows-messaging"
        | "retrozilla"
        | "kmforwin2k" => AppMenuGroup::InternetAndComms,

        "everything"
        | "foxit"
        | "winrar"
        | "winzip"
        | "cinebench"
        | "madonion"
        | "superpi"
        | "microsoft-office"
        | "hashtab"
        | "pce"
        | "picoxt"
        | "plus"
        | "hpsw"
        | "windows-sidebar"
        | "inferno"
        | "bowep" => AppMenuGroup::UtilitiesAndOffice,

        "explorer" | "cmd" | "powershell" | "wt" | "control" => AppMenuGroup::SystemAndAdmin,

        _ => match entry.category {
            StartMenuCategory::Games => AppMenuGroup::Games,
            StartMenuCategory::SystemTools => AppMenuGroup::SystemAndAdmin,
            StartMenuCategory::Accessories => AppMenuGroup::Accessories,
            StartMenuCategory::Programs => AppMenuGroup::UtilitiesAndOffice,
        },
    }
}

fn convert_catalog_entry(entry: &'static AppCatalogEntry, edition: WindowsEdition) -> FullCatalogEntry {
    let host_bundle_id = entry.pe_bundle_for_edition(edition).or(match entry.launch_target {
        LaunchTarget::RealPeBundle(b) => Some(b),
        LaunchTarget::NativeRustApp(_) => None,
    });
    let shell_builtin_id = match entry.id {
        "explorer" => Some("explorer"),
        "control" => Some("control"),
        _ => None,
    };
    FullCatalogEntry {
        id: entry.id,
        display_name: entry.display_name,
        exe_name: entry.exe_name,
        aliases: entry.aliases,
        group: menu_group_for_catalog_entry(entry),
        icon_slug: entry.icon_slug,
        recomp_app_id: recomp_app_id_for_catalog_id(entry.id),
        host_bundle_id,
        shell_builtin_id,
        is_inbox: entry.is_inbox,
        default_window_size: entry.default_window_size,
    }
}

/// Returns the complete unified list of every launchable Windows `.exe` and app
/// (117 `APP_CATALOG` entries + 16 extra CPL/modern/DOOM/host entries = 133 apps).
pub fn all_entries_for_edition(edition_id: u32) -> Vec<FullCatalogEntry> {
    let edition = windows_edition_from_id(edition_id);
    let mut out = Vec::with_capacity(APP_CATALOG.len() + EXTRA_CATALOG_ENTRIES.len());
    for entry in APP_CATALOG {
        out.push(convert_catalog_entry(entry, edition));
    }
    out.extend_from_slice(EXTRA_CATALOG_ENTRIES);
    out
}

/// Versioned era folders displayed on the Windows XP showcase desktop for every
/// other Windows era (Windows 1.01 through Windows 11, excluding XP itself).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum WindowsEraFolder {
    Win101,
    Win203,
    Win30,
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt31,
    WinNt351,
    WinNt4,
    Win2000,
    WinVista,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl WindowsEraFolder {
    /// All 16 other Windows era folders in chronological order.
    pub const ALL: [WindowsEraFolder; 16] = [
        WindowsEraFolder::Win101,
        WindowsEraFolder::Win203,
        WindowsEraFolder::Win30,
        WindowsEraFolder::Win31,
        WindowsEraFolder::Win95,
        WindowsEraFolder::Win98,
        WindowsEraFolder::WinMe,
        WindowsEraFolder::WinNt31,
        WindowsEraFolder::WinNt351,
        WindowsEraFolder::WinNt4,
        WindowsEraFolder::Win2000,
        WindowsEraFolder::WinVista,
        WindowsEraFolder::Win7,
        WindowsEraFolder::Win81,
        WindowsEraFolder::Win10,
        WindowsEraFolder::Win11,
    ];

    /// Display folder name shown on the Windows XP desktop and Explorer title bar.
    pub const fn label(self) -> &'static str {
        match self {
            Self::Win101 => "Windows 1.01",
            Self::Win203 => "Windows 2.03",
            Self::Win30 => "Windows 3.0",
            Self::Win31 => "Windows 3.1",
            Self::Win95 => "Windows 95",
            Self::Win98 => "Windows 98",
            Self::WinMe => "Windows ME",
            Self::WinNt31 => "Windows NT 3.1",
            Self::WinNt351 => "Windows NT 3.51",
            Self::WinNt4 => "Windows NT 4.0",
            Self::Win2000 => "Windows 2000",
            Self::WinVista => "Windows Vista",
            Self::Win7 => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
        }
    }

    /// Virtual Explorer path for this era folder.
    pub const fn path_label(self) -> &'static str {
        match self {
            Self::Win101 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows 1.01",
            Self::Win203 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows 2.03",
            Self::Win30 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows 3.0",
            Self::Win31 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows 3.1",
            Self::Win95 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows 95",
            Self::Win98 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows 98",
            Self::WinMe => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows ME",
            Self::WinNt31 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows NT 3.1",
            Self::WinNt351 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows NT 3.51",
            Self::WinNt4 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows NT 4.0",
            Self::Win2000 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows 2000",
            Self::WinVista => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows Vista",
            Self::Win7 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows 7",
            Self::Win81 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows 8.1",
            Self::Win10 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows 10",
            Self::Win11 => "C:\\Documents and Settings\\Darcy Reed\\Desktop\\Windows 11",
        }
    }

    /// Closest [`WindowsEdition`] in `APP_CATALOG` for this era folder.
    pub const fn catalog_edition(self) -> Option<WindowsEdition> {
        match self {
            Self::Win101 | Self::Win203 | Self::Win30 | Self::WinNt31 => None,
            Self::Win31 => Some(WindowsEdition::Win31),
            Self::WinNt351 => Some(WindowsEdition::WinNt351),
            Self::Win95 => Some(WindowsEdition::Win95),
            Self::WinNt4 => Some(WindowsEdition::WinNt4),
            Self::Win98 => Some(WindowsEdition::Win98),
            Self::WinMe => Some(WindowsEdition::WinMe),
            Self::Win2000 => Some(WindowsEdition::Win2k),
            Self::WinVista => Some(WindowsEdition::WinVista),
            Self::Win7 => Some(WindowsEdition::Win7),
            Self::Win81 => Some(WindowsEdition::Win81),
            Self::Win10 => Some(WindowsEdition::Win10),
            Self::Win11 => Some(WindowsEdition::Win11),
        }
    }
}

/// A launchable program listed inside a [`WindowsEraFolder`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EraFolderApp {
    pub display_name: &'static str,
    pub launch_token: &'static str,
    pub catalog_id: &'static str,
    pub version_tag: Option<&'static str>,
}

/// Returns **every** catalog application for the Windows XP (32-bit and x64) showcase desktop
/// with zero omissions: all 117 `APP_CATALOG` entries (covering all 104 `.vab` bundles) plus
/// all `EXTRA_CATALOG_ENTRIES` (modern AI/dev apps, DOOM, Control Panel, etc.).
pub fn xp_desktop_showcase_entries() -> Vec<FullCatalogEntry> {
    let all = all_entries_for_edition(6);
    let priority_ids: &[&str] = &[
        "iexplore",
        "antigravity",
        "claude",
        "vscode",
        "cursor",
        "opencode",
        "vesktop",
        "prism-launcher",
        "wmplayer",
        "moviemk",
        "blender",
        "gimp",
        "inkscape",
        "audacity",
        "cavestory",
        "nethack",
        "doom",
        "idafree",
        "dev-cpp",
        "borland",
        "notepadpp",
        "vlc",
        "winamp",
        "milkytracker",
        "kmforwin2k",
        "lynx",
        "picoxt",
        "freeciv",
        "cinebench",
        "xaos",
        "winzip",
        "pinball",
        "winmine",
        "sol",
        "freecell",
        "mspaint",
        "notepad",
        "calc",
        "cmd",
        "taskmgr",
        "regedit",
        "charmap",
    ];
    let mut out = Vec::with_capacity(all.len());
    let mut added = vec![false; all.len()];
    for &pid in priority_ids {
        for (idx, entry) in all.iter().enumerate() {
            if !added[idx] && entry.id == pid {
                out.push(*entry);
                added[idx] = true;
            }
        }
    }
    for (idx, entry) in all.iter().enumerate() {
        if !added[idx] {
            out.push(*entry);
            added[idx] = true;
        }
    }
    out
}

/// Returns every launchable program belonging to `era`, including distinct versioned
/// builds across eras (such as Blender 1.60 and Blender 2.04 on Windows 2000).
pub fn era_folder_apps(era: WindowsEraFolder) -> Vec<EraFolderApp> {
    let mut out: Vec<EraFolderApp> = Vec::new();
    match era {
        WindowsEraFolder::Win101 | WindowsEraFolder::Win203 => {
            out.extend_from_slice(&[
                EraFolderApp { display_name: "MS-DOS Executive", launch_token: "winfile.exe", catalog_id: "winfile", version_tag: Some("1.x/2.x") },
                EraFolderApp { display_name: "Control Panel", launch_token: "control.exe", catalog_id: "control", version_tag: Some("1.x/2.x") },
                EraFolderApp { display_name: "Notepad", launch_token: "notepad.exe", catalog_id: "notepad", version_tag: Some("1.x/2.x") },
                EraFolderApp { display_name: "Write", launch_token: "wordpad.exe", catalog_id: "wordpad", version_tag: Some("1.x/2.x") },
                EraFolderApp { display_name: "Paint", launch_token: "mspaint.exe", catalog_id: "mspaint", version_tag: Some("1.x/2.x") },
                EraFolderApp { display_name: "Calculator", launch_token: "calc.exe", catalog_id: "calc", version_tag: Some("1.x/2.x") },
                EraFolderApp { display_name: "Cardfile", launch_token: "cardfile.exe", catalog_id: "cardfile", version_tag: Some("1.x/2.x") },
                EraFolderApp { display_name: "Clock", launch_token: "clock.exe", catalog_id: "clock", version_tag: Some("1.x/2.x") },
                EraFolderApp { display_name: "Terminal", launch_token: "hypertrm.exe", catalog_id: "hypertrm", version_tag: Some("1.x/2.x") },
                EraFolderApp { display_name: "Reversi", launch_token: "reversi.exe", catalog_id: "reversi", version_tag: Some("1.x/2.x") },
                EraFolderApp { display_name: "Clipboard", launch_token: "clipbrd.exe", catalog_id: "clipbrd", version_tag: Some("1.x/2.x") },
            ]);
            return out;
        }
        WindowsEraFolder::Win30 => {
            out.extend_from_slice(&[
                EraFolderApp { display_name: "Program Manager", launch_token: "progman.exe", catalog_id: "progman", version_tag: Some("3.0") },
                EraFolderApp { display_name: "File Manager", launch_token: "winfile.exe", catalog_id: "winfile", version_tag: Some("3.0") },
                EraFolderApp { display_name: "Control Panel", launch_token: "control.exe", catalog_id: "control", version_tag: Some("3.0") },
                EraFolderApp { display_name: "Notepad", launch_token: "notepad.exe", catalog_id: "notepad", version_tag: Some("3.0") },
                EraFolderApp { display_name: "Write", launch_token: "wordpad.exe", catalog_id: "wordpad", version_tag: Some("3.0") },
                EraFolderApp { display_name: "Paintbrush", launch_token: "mspaint.exe", catalog_id: "mspaint", version_tag: Some("3.0") },
                EraFolderApp { display_name: "Calculator", launch_token: "calc.exe", catalog_id: "calc", version_tag: Some("3.0") },
                EraFolderApp { display_name: "Cardfile", launch_token: "cardfile.exe", catalog_id: "cardfile", version_tag: Some("3.0") },
                EraFolderApp { display_name: "Clock", launch_token: "clock.exe", catalog_id: "clock", version_tag: Some("3.0") },
                EraFolderApp { display_name: "Solitaire", launch_token: "sol.exe", catalog_id: "sol", version_tag: Some("3.0") },
                EraFolderApp { display_name: "Reversi", launch_token: "reversi.exe", catalog_id: "reversi", version_tag: Some("3.0") },
                EraFolderApp { display_name: "Clipboard Viewer", launch_token: "clipbrd.exe", catalog_id: "clipbrd", version_tag: Some("3.0") },
            ]);
            return out;
        }
        WindowsEraFolder::WinNt31 => {
            out.extend_from_slice(&[
                EraFolderApp { display_name: "Program Manager", launch_token: "progman.exe", catalog_id: "progman", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "File Manager", launch_token: "winfile.exe", catalog_id: "winfile", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Command Prompt", launch_token: "cmd.exe", catalog_id: "cmd", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Control Panel", launch_token: "control.exe", catalog_id: "control", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Notepad", launch_token: "notepad.exe", catalog_id: "notepad", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Write", launch_token: "wordpad.exe", catalog_id: "wordpad", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Paintbrush", launch_token: "mspaint.exe", catalog_id: "mspaint", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Calculator", launch_token: "calc.exe", catalog_id: "calc", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Cardfile", launch_token: "cardfile.exe", catalog_id: "cardfile", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Clock", launch_token: "clock.exe", catalog_id: "clock", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Minesweeper", launch_token: "winmine.exe", catalog_id: "winmine", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Solitaire", launch_token: "sol.exe", catalog_id: "sol", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "FreeCell", launch_token: "freecell.exe", catalog_id: "freecell", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Registry Editor", launch_token: "regedit.exe", catalog_id: "regedit", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Character Map", launch_token: "charmap.exe", catalog_id: "charmap", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "ClipBook Viewer", launch_token: "clipbrd.exe", catalog_id: "clipbrd", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Media Player", launch_token: "mplay32.exe", catalog_id: "mplay32", version_tag: Some("NT 3.1") },
                EraFolderApp { display_name: "Volume Control", launch_token: "sndvol32.exe", catalog_id: "sndvol32", version_tag: Some("NT 3.1") },
            ]);
            return out;
        }
        _ => {}
    }

    if let Some(edition) = era.catalog_edition() {
        for entry in APP_CATALOG {
            if entry.is_available_on(edition) {
                let token = entry
                    .pe_bundle_for_edition(edition)
                    .unwrap_or(entry.exe_name);
                out.push(EraFolderApp {
                    display_name: entry.display_name,
                    launch_token: token,
                    catalog_id: entry.id,
                    version_tag: None,
                });
            }
        }
        // Distinct versioned builds preserved per era (e.g. Blender 1.60 & 2.04 on Win2k,
        // WinZip 6.3 on Win95/98 vs 10.0 on Win2k, PCE Xenix CGA/MDA, modern suite on Win10/11).
        match era {
            WindowsEraFolder::Win2000 => {
                out.push(EraFolderApp { display_name: "Blender 1.60", launch_token: "vapp-blender@win2k-1.60", catalog_id: "blender", version_tag: Some("1.60") });
                out.push(EraFolderApp { display_name: "Blender 2.04", launch_token: "vapp-blender@win2k-2.04", catalog_id: "blender", version_tag: Some("2.04") });
                out.push(EraFolderApp { display_name: "WinZip 10.0", launch_token: "vapp-winzip@win2k", catalog_id: "winzip", version_tag: Some("10.0") });
                out.push(EraFolderApp { display_name: "Delphi 6", launch_token: "vapp-borland@win2k", catalog_id: "borland", version_tag: Some("6") });
                out.push(EraFolderApp { display_name: "PCE Xenix (CGA)", launch_token: "vapp-pce@win2k", catalog_id: "pce", version_tag: Some("CGA") });
                out.push(EraFolderApp { display_name: "PCE Xenix (MDA)", launch_token: "vapp-pce@win2k", catalog_id: "pce", version_tag: Some("MDA") });
            }
            WindowsEraFolder::Win95 | WindowsEraFolder::Win98 => {
                out.push(EraFolderApp { display_name: "WinZip 6.3", launch_token: "vapp-winzip@win95", catalog_id: "winzip", version_tag: Some("6.3") });
            }
            WindowsEraFolder::Win10 | WindowsEraFolder::Win11 => {
                for extra in EXTRA_CATALOG_ENTRIES {
                    if extra.host_bundle_id.is_some() || extra.id == "doom" {
                        out.push(EraFolderApp {
                            display_name: extra.display_name,
                            launch_token: extra.host_launch_token(),
                            catalog_id: extra.id,
                            version_tag: Some(era.label()),
                        });
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Returns the complete catalog grouped cleanly into the 7 [`AppMenuGroup`] folders,
/// sorted alphabetically by display name within each group.
pub fn all_apps_grouped(edition_id: u32) -> Vec<AppMenuGroupSection> {
    let all = all_entries_for_edition(edition_id);
    let mut sections = Vec::with_capacity(AppMenuGroup::ALL.len());
    for group in AppMenuGroup::ALL {
        let mut entries: Vec<FullCatalogEntry> =
            all.iter().copied().filter(|e| e.group == group).collect();
        entries.sort_by(|a, b| ascii_cmp_ignore_case(a.display_name, b.display_name));
        sections.push(AppMenuGroupSection {
            group,
            label: group.label(),
            folder_id: group.folder_id(),
            entries,
        });
    }
    sections
}

/// Returns the complete catalog grouped into alphabetical buckets (`#`, `A`..`Z`),
/// sorted by display name inside each bucket.
pub fn all_apps_alphabetical(edition_id: u32) -> Vec<AlphabeticalCatalogSection> {
    let mut all = all_entries_for_edition(edition_id);
    all.sort_by(|a, b| ascii_cmp_ignore_case(a.display_name, b.display_name));

    let mut sections: Vec<AlphabeticalCatalogSection> = Vec::new();
    for entry in all {
        let first = entry
            .display_name
            .chars()
            .next()
            .unwrap_or('#')
            .to_ascii_uppercase();
        let header = if first.is_ascii_alphabetic() { first } else { '#' };
        if let Some(last) = sections.last_mut() {
            if last.header == header {
                last.entries.push(entry);
                continue;
            }
        }
        sections.push(AlphabeticalCatalogSection {
            header,
            entries: vec![entry],
        });
    }
    sections
}

/// Curated high-value desktop shortcuts for an edition, combining essential
/// Windows shell icons with Internet Explorer, AI/dev tools, classic apps, and games.
pub fn desktop_shortcuts_for_edition(edition_id: u32) -> Vec<FullCatalogEntry> {
    let ids: &[&str] = if edition_id >= 10 {
        &[
            "my-computer",
            "recycle-bin",
            "explorer",
            "msedge",
            "iexplore",
            "claude",
            "antigravity",
            "vscode",
            "cursor",
            "opencode",
            "vesktop",
            "prism-launcher",
            "cmd",
            "powershell",
            "notepad",
            "mspaint",
            "calc",
            "wordpad",
            "taskmgr",
            "control",
            "settings",
            "dev-cpp",
            "notepadpp",
            "idafree",
            "audacity",
            "blender",
            "inkscape",
            "cavestory",
            "doom",
            "winmine",
            "sol",
            "freecell",
            "pinball",
            "everything",
            "winamp",
            "milkytracker",
            "foxit",
            "winrar",
            "winfile",
            "progman",
            "skifree",
            "bowep",
            "reversi",
            "cardfile",
            "clock",
        ]
    } else if edition_id >= 6 {
        &[
            "my-computer",
            "recycle-bin",
            "explorer",
            "iexplore",
            "claude",
            "antigravity",
            "vscode",
            "cursor",
            "opencode",
            "vesktop",
            "prism-launcher",
            "cmd",
            "notepad",
            "mspaint",
            "calc",
            "wordpad",
            "taskmgr",
            "control",
            "dev-cpp",
            "notepadpp",
            "idafree",
            "audacity",
            "blender",
            "inkscape",
            "cavestory",
            "doom",
            "winmine",
            "sol",
            "freecell",
            "pinball",
            "winamp",
            "everything",
            "milkytracker",
            "foxit",
            "winrar",
        ]
    } else {
        &[
            "my-computer",
            "recycle-bin",
            "explorer",
            "iexplore",
            "claude",
            "antigravity",
            "vscode",
            "cursor",
            "opencode",
            "vesktop",
            "prism-launcher",
            "cmd",
            "notepad",
            "mspaint",
            "calc",
            "wordpad",
            "control",
            "dev-cpp",
            "notepadpp",
            "idafree",
            "audacity",
            "blender",
            "inkscape",
            "cavestory",
            "doom",
            "winmine",
            "sol",
            "freecell",
            "pinball",
            "winamp",
            "everything",
            "milkytracker",
            "foxit",
            "winrar",
        ]
    };
    collect_by_ids(ids, edition_id)
}

/// Curated high-value taskbar pins for an edition.
pub fn taskbar_pins_for_edition(edition_id: u32) -> Vec<FullCatalogEntry> {
    let ids: &[&str] = if edition_id >= 10 {
        &[
            "explorer",
            "msedge",
            "iexplore",
            "claude",
            "antigravity",
            "vscode",
            "cmd",
            "powershell",
            "notepad",
            "mspaint",
            "calc",
            "taskmgr",
        ]
    } else if edition_id >= 7 {
        &[
            "explorer",
            "iexplore",
            "claude",
            "antigravity",
            "vscode",
            "cmd",
            "notepad",
            "mspaint",
            "calc",
            "wmplayer",
        ]
    } else {
        &[
            "explorer",
            "iexplore",
            "claude",
            "antigravity",
            "vscode",
            "cmd",
            "notepad",
            "mspaint",
            "calc",
        ]
    };
    collect_by_ids(ids, edition_id)
}

/// Curated high-value Start Menu pinned shortcuts (18 items for Win11 6x3 grid,
/// 19 items for earlier editions).
pub fn pinned_start_apps_for_edition(edition_id: u32) -> Vec<FullCatalogEntry> {
    let ids: &[&str] = if edition_id >= 10 {
        &[
            "msedge",
            "iexplore",
            "explorer",
            "claude",
            "antigravity",
            "vscode",
            "cmd",
            "powershell",
            "notepad",
            "mspaint",
            "calc",
            "taskmgr",
            "settings",
            "control",
            "dev-cpp",
            "notepadpp",
            "audacity",
            "doom",
        ]
    } else {
        &[
            "iexplore",
            "explorer",
            "claude",
            "antigravity",
            "vscode",
            "cmd",
            "notepad",
            "mspaint",
            "calc",
            "wordpad",
            "taskmgr",
            "regedit",
            "control",
            "wmplayer",
            "dev-cpp",
            "notepadpp",
            "doom",
            "winmine",
            "sol",
        ]
    };
    collect_by_ids(ids, edition_id)
}

/// Finds a catalog entry by ID, executable name, alias, bundle key, or display name.
pub fn lookup_entry(query: &str, edition_id: u32) -> Option<FullCatalogEntry> {
    let q = normalize_token(query);
    if q.is_empty() {
        return None;
    }
    let stem = strip_exec_ext(&q);
    let all = all_entries_for_edition(edition_id);

    // Pass 1: exact ID, exe_name, or host_bundle_id match.
    for entry in &all {
        if entry.id.eq_ignore_ascii_case(&q)
            || entry.id.eq_ignore_ascii_case(stem)
            || entry.exe_name.eq_ignore_ascii_case(&q)
            || strip_exec_ext(&ascii_lower(entry.exe_name)) == stem
        {
            return Some(*entry);
        }
        if let Some(bundle) = entry.host_bundle_id {
            let bl = ascii_lower(bundle);
            let bbase = bl.split('@').next().unwrap_or(&bl);
            if bl == q || bbase == q {
                return Some(*entry);
            }
        }
    }

    // Pass 2: aliases and display name.
    for entry in &all {
        if entry.display_name.eq_ignore_ascii_case(&q) {
            return Some(*entry);
        }
        for &alias in entry.aliases {
            let al = ascii_lower(alias);
            if al == q || strip_exec_ext(&al) == stem {
                return Some(*entry);
            }
        }
    }

    // Pass 3: RecompAppId::from_name fallback (covers extra spelling aliases like "devc++").
    if let Some(recomp_id) = RecompAppId::from_name(query) {
        if let Some(entry) = all.iter().find(|e| e.recomp_app_id == Some(recomp_id)) {
            return Some(*entry);
        }
    }

    None
}

/// Resolves any executable name, path, catalog ID, or bundle key into a full
/// [`CatalogLaunchPlan`] containing both native `RecompAppId` and `host_bundle_id`.
pub fn resolve_launch(query: &str, edition_id: u32) -> Option<CatalogLaunchPlan> {
    let entry = lookup_entry(query, edition_id)?;
    Some(CatalogLaunchPlan {
        entry,
        primary: entry.primary_dispatch(),
        recomp_app_id: entry.recomp_app_id,
        host_bundle_id: entry.host_bundle_id,
    })
}

/// Fast ranked case-insensitive search across display names, executable names,
/// IDs, aliases, bundle IDs, and group labels.
pub fn search_catalog(query: &str, edition_id: u32, max_results: usize) -> Vec<FullCatalogEntry> {
    let q = ascii_lower(query.trim());
    if q.is_empty() || max_results == 0 {
        return Vec::new();
    }
    let all = all_entries_for_edition(edition_id);
    let mut scored: Vec<(i32, FullCatalogEntry)> = Vec::new();

    for entry in all {
        let mut best: Option<i32> = None;
        let title_l = ascii_lower(entry.display_name);
        let exe_l = ascii_lower(entry.exe_name);
        let id_l = ascii_lower(entry.id);

        if title_l == q || exe_l == q || id_l == q || strip_exec_ext(&exe_l) == q {
            best = Some(200);
        } else if title_l.starts_with(&q) || exe_l.starts_with(&q) || id_l.starts_with(&q) {
            // Shorter title breaks ties so "Notepad" ranks ahead of "Notepad++".
            best = Some(140 - (title_l.len().min(40) as i32));
        } else if title_l.contains(&q) || exe_l.contains(&q) || id_l.contains(&q) {
            best = Some(80 - (title_l.len().min(30) as i32));
        } else {
            for &alias in entry.aliases {
                let al = ascii_lower(alias);
                if al == q {
                    best = Some(160);
                    break;
                } else if al.starts_with(&q) {
                    best = Some(best.unwrap_or(0).max(110));
                } else if al.contains(&q) {
                    best = Some(best.unwrap_or(0).max(60));
                }
            }
            if best.is_none() {
                if let Some(bundle) = entry.host_bundle_id {
                    if ascii_lower(bundle).contains(&q) {
                        best = Some(50);
                    }
                }
            }
            if best.is_none() && ascii_lower(entry.group.label()).contains(&q) {
                best = Some(30);
            }
        }

        if let Some(score) = best {
            let bonus = if entry.recomp_app_id.is_some() { 5 } else { 0 };
            scored.push((score + bonus, entry));
        }
    }

    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| ascii_cmp_ignore_case(a.1.display_name, b.1.display_name))
    });
    scored.truncate(max_results);
    scored.into_iter().map(|(_, e)| e).collect()
}

/// Slices a scrollable list into `(visible_slice, clamped_offset, max_offset)`.
pub fn scroll_window<T>(items: &[T], scroll_offset: usize, visible_rows: usize) -> (&[T], usize, usize) {
    if items.is_empty() || visible_rows == 0 {
        return (&[], 0, 0);
    }
    let max_offset = items.len().saturating_sub(visible_rows);
    let clamped = scroll_offset.min(max_offset);
    let end = (clamped + visible_rows).min(items.len());
    (&items[clamped..end], clamped, max_offset)
}

/// Returns the list of all 54 `RecompAppId`s backed by this catalog.
pub const fn all_recomp_app_ids() -> &'static [RecompAppId] {
    ALL_RECOMP_APP_IDS
}

fn collect_by_ids(ids: &[&str], edition_id: u32) -> Vec<FullCatalogEntry> {
    let mut out = Vec::with_capacity(ids.len());
    for &id in ids {
        if let Some(entry) = lookup_entry(id, edition_id) {
            out.push(entry);
        }
    }
    out
}

fn normalize_token(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    let base = trimmed
        .rsplit(|c| c == '\\' || c == '/')
        .next()
        .unwrap_or(trimmed);
    ascii_lower(base)
}

fn strip_exec_ext(lower: &str) -> &str {
    for ext in [".exe", ".com", ".msc", ".cpl", ".bat", ".cmd"] {
        if let Some(stripped) = lower.strip_suffix(ext) {
            return stripped;
        }
    }
    lower
}

fn ascii_lower(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        out.push(ch.to_ascii_lowercase());
    }
    out
}

fn ascii_cmp_ignore_case(a: &str, b: &str) -> core::cmp::Ordering {
    let mut ia = a.bytes().map(|c| c.to_ascii_lowercase());
    let mut ib = b.bytes().map(|c| c.to_ascii_lowercase());
    loop {
        match (ia.next(), ib.next()) {
            (Some(ca), Some(cb)) if ca != cb => return ca.cmp(&cb),
            (Some(_), Some(_)) => continue,
            (None, Some(_)) => return core::cmp::Ordering::Less,
            (Some(_), None) => return core::cmp::Ordering::Greater,
            (None, None) => return a.cmp(b),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn covers_every_single_recomp_app_id() {
        let all = all_entries_for_edition(11);
        assert!(all.len() >= 130, "expected 130+ apps, got {}", all.len());
        for &recomp_id in ALL_RECOMP_APP_IDS {
            let is_host_electron_or_prism = matches!(
                recomp_id,
                RecompAppId::Claude
                    | RecompAppId::Antigravity
                    | RecompAppId::VsCode
                    | RecompAppId::Cursor
                    | RecompAppId::OpenCode
                    | RecompAppId::Vesktop
                    | RecompAppId::PrismLauncher
            );
            if is_host_electron_or_prism {
                assert!(
                    !all.iter().any(|e| e.recomp_app_id == Some(recomp_id)),
                    "RecompAppId::{:?} must not hijack HostBundle dispatch in full_app_catalog",
                    recomp_id
                );
            } else {
                assert!(
                    all.iter().any(|e| e.recomp_app_id == Some(recomp_id)),
                    "RecompAppId::{:?} is missing from full_app_catalog",
                    recomp_id
                );
            }
        }
    }

    #[test]
    fn resolves_all_requested_headline_windows_exes() {
        let required = [
            "devcpp.exe",
            "notepad++.exe",
            "audacity.exe",
            "idag.exe",
            "blender.exe",
            "inkscape.exe",
            "doukutsu.exe",
            "doom.exe",
            "winmine.exe",
            "freecell.exe",
            "sol.exe",
            "mshearts.exe",
            "mspaint.exe",
            "calc.exe",
            "taskmgr.exe",
            "regedit.exe",
            "eventvwr.msc",
            "services.msc",
            "diskmgmt.msc",
            "charmap.exe",
            "snippingtool.exe",
            "wordpad.exe",
            "cmd.exe",
            "powershell.exe",
            "msedge.exe",
            "iexplore.exe",
            "wmplayer.exe",
            "control.exe",
            "SystemSettings.exe",
            "everything.exe",
            "foxit",
            "milkytracker.exe",
            "winamp.exe",
            "winrar.exe",
            "spider.exe",
            "pinball.exe",
            "claude",
            "antigravity",
            "vscode",
            "cursor",
            "opencode",
            "vesktop",
            "prism-launcher",
            "my-computer",
            "recycle-bin",
        ];
        for exe in required {
            let plan = resolve_launch(exe, 11);
            assert!(plan.is_some(), "failed to resolve required exe: {}", exe);
        }
    }

    #[test]
    fn groups_and_alphabetical_sections_cover_entire_catalog() {
        let all = all_entries_for_edition(11);
        let grouped = all_apps_grouped(11);
        assert_eq!(grouped.len(), 7);
        let grouped_count: usize = grouped.iter().map(|g| g.entries.len()).sum();
        assert_eq!(grouped_count, all.len());
        for sec in &grouped {
            assert!(!sec.entries.is_empty(), "empty group: {}", sec.label);
        }

        let alpha = all_apps_alphabetical(11);
        let alpha_count: usize = alpha.iter().map(|s| s.entries.len()).sum();
        assert_eq!(alpha_count, all.len());
    }

    #[test]
    fn curated_surfaces_are_populated_across_editions() {
        for edition_id in 0..=12 {
            let desktop = desktop_shortcuts_for_edition(edition_id);
            let taskbar = taskbar_pins_for_edition(edition_id);
            let start = pinned_start_apps_for_edition(edition_id);
            assert!(desktop.len() >= 30, "edition {edition_id} desktop too small: {}", desktop.len());
            assert!(taskbar.len() >= 9, "edition {edition_id} taskbar too small: {}", taskbar.len());
            assert!(start.len() >= 18, "edition {edition_id} start too small: {}", start.len());
            for required_id in [
                "my-computer",
                "recycle-bin",
                "iexplore",
                "claude",
                "antigravity",
                "vscode",
                "cursor",
                "opencode",
                "vesktop",
                "prism-launcher",
                "dev-cpp",
                "audacity",
                "doom",
                "winmine",
                "sol",
                "notepad",
                "mspaint",
                "calc",
            ] {
                assert!(
                    desktop.iter().any(|e| e.id == required_id),
                    "edition {edition_id} missing desktop shortcut {required_id}"
                );
            }
            for required_pin in ["iexplore", "claude", "antigravity", "vscode", "doom"] {
                assert!(
                    start.iter().any(|e| e.id == required_pin),
                    "edition {edition_id} missing start pin {required_pin}"
                );
            }
        }
    }

    #[test]
    fn search_ranks_exact_and_prefix_matches_first() {
        let note = search_catalog("note", 11, 10);
        assert_eq!(note[0].display_name, "Notepad");
        assert!(note.iter().any(|e| e.id == "notepadpp"));

        let doom = search_catalog("doom", 11, 5);
        assert_eq!(doom[0].id, "doom");

        let ida = search_catalog("ida", 11, 5);
        assert!(ida.iter().any(|e| e.id == "idafree"));

        let cave = search_catalog("cave story", 11, 5);
        assert_eq!(cave[0].id, "cavestory");
    }

    #[test]
    fn scroll_window_clamps_safely() {
        let items = [1, 2, 3, 4, 5];
        let (vis, off, max) = scroll_window(&items, 99, 2);
        assert_eq!(vis, &[4, 5]);
        assert_eq!(off, 3);
        assert_eq!(max, 3);
    }

    #[test]
    fn every_all_programs_and_companion_app_resolves_to_real_rust_win32_handler_without_notepad_fallback() {
        use crate::recomp::app_launcher::RecompAppInstance;

        let host_bundle_queries = [
            ("claude", "claude"),
            ("claude.exe", "claude"),
            ("antigravity", "antigravity"),
            ("Antigravity.exe", "antigravity"),
            ("vscode", "vscode"),
            ("Code.exe", "vscode"),
            ("code", "vscode"),
            ("cursor", "cursor"),
            ("Cursor.exe", "cursor"),
            ("opencode", "opencode"),
            ("opencode.exe", "opencode"),
            ("vesktop", "vesktop"),
            ("Vesktop.exe", "vesktop"),
            ("prism-launcher", "prism-launcher"),
            ("prismlauncher.exe", "prism-launcher"),
        ];

        for (query, expected_bundle) in host_bundle_queries {
            let plan = resolve_launch(query, 11)
                .unwrap_or_else(|| panic!("Companion app query {query:?} failed to resolve"));
            assert_eq!(
                plan.primary,
                CatalogLaunchDispatch::HostBundle(expected_bundle),
                "query {query:?} must dispatch to HostBundle({expected_bundle:?}), not modern_suite.rs"
            );
            assert_eq!(
                plan.recomp_app_id, None,
                "query {query:?} must not set recomp_app_id"
            );
        }

        let all_programs_queries = [
            ("msedge.exe", RecompAppId::Edge),
            ("notepad++.exe", RecompAppId::NotepadPlusPlus),
            ("devcpp.exe", RecompAppId::DevCpp),
            ("audacity.exe", RecompAppId::Audacity),
            ("clipbrd.exe", RecompAppId::Clipbrd),
            ("calc.exe", RecompAppId::Calculator),
            ("mspaint.exe", RecompAppId::Paint),
            ("wordpad.exe", RecompAppId::WordPad),
            ("taskmgr.exe", RecompAppId::TaskManager),
            ("regedit.exe", RecompAppId::RegEdit),
            ("cmd.exe", RecompAppId::CmdPrompt),
            ("powershell.exe", RecompAppId::PowerShell),
            ("services.msc", RecompAppId::ServicesMsc),
            ("eventvwr.msc", RecompAppId::EventVwr),
            ("diskmgmt.msc", RecompAppId::DiskMgmt),
            ("winmine.exe", RecompAppId::Minesweeper),
            ("sol.exe", RecompAppId::Solitaire),
            ("freecell.exe", RecompAppId::FreeCell),
            ("mshearts.exe", RecompAppId::Hearts),
            ("spider.exe", RecompAppId::Spider),
            ("charmap.exe", RecompAppId::CharMap),
            ("mplay32.exe", RecompAppId::MPlay32),
            ("sndvol32.exe", RecompAppId::SndVol32),
            ("osk.exe", RecompAppId::Osk),
            ("winver.exe", RecompAppId::WinVer),
            ("progman.exe", RecompAppId::ProgMan),
            ("winfile.exe", RecompAppId::WinFile),
        ];

        let mut buf = vec![0u8; 400 * 260 * 4];
        for (query, expected_id) in all_programs_queries {
            let plan = resolve_launch(query, 11)
                .unwrap_or_else(|| panic!("All Programs query {query:?} failed to resolve"));
            assert_eq!(
                plan.primary,
                CatalogLaunchDispatch::Recomp(expected_id),
                "query {query:?} must dispatch directly to Rust RecompAppId::{expected_id:?}"
            );
            assert_ne!(
                expected_id,
                RecompAppId::Notepad,
                "non-Notepad app {query:?} must never map to Notepad"
            );

            let mut inst = RecompAppInstance::open(expected_id, 11);
            buf.fill(0);
            inst.render_rgba32(&mut buf, 400, 260);
            let first = [buf[0], buf[1], buf[2], buf[3]];
            assert!(
                buf.chunks_exact(4).any(|px| px != first),
                "Rust Win32 app {expected_id:?} rendered uniform/blank frame"
            );
        }

        // Verify zero non-Notepad entries in the entire catalog ever map to RecompAppId::Notepad.
        for entry in all_entries_for_edition(11) {
            if entry.id != "notepad" {
                assert_ne!(
                    entry.recomp_app_id,
                    Some(RecompAppId::Notepad),
                    "catalog entry {:?} must never fall back to RecompAppId::Notepad",
                    entry.id
                );
            }
        }
    }

    #[test]
    fn xp_desktop_showcase_includes_100_percent_of_catalog_apps_with_zero_omissions() {
        let all_xp = all_entries_for_edition(6);
        let showcase = xp_desktop_showcase_entries();
        assert_eq!(
            showcase.len(),
            all_xp.len(),
            "XP showcase desktop must include 100% of catalog apps with zero omissions"
        );
        for entry in &all_xp {
            assert!(
                showcase.iter().any(|s| s.id == entry.id),
                "missing catalog app {:?} ({}) from XP showcase desktop",
                entry.id,
                entry.display_name
            );
        }
        // Verify key flagship apps across all categories are present on XP desktop.
        for must_have in [
            "antigravity",
            "claude",
            "vscode",
            "iexplore",
            "wmplayer",
            "moviemk",
            "blender",
            "gimp",
            "inkscape",
            "audacity",
            "cavestory",
            "nethack",
            "idafree",
            "dev-cpp",
            "borland",
            "notepadpp",
            "vlc",
            "winamp",
            "milkytracker",
            "kmforwin2k",
            "lynx",
            "picoxt",
            "freeciv",
            "cinebench",
            "xaos",
            "winzip",
            "pinball",
            "winmine",
            "sol",
            "freecell",
            "mspaint",
            "notepad",
            "calc",
            "cmd",
            "taskmgr",
            "regedit",
            "charmap",
        ] {
            assert!(
                showcase.iter().any(|s| s.id == must_have),
                "required showcase app {must_have:?} missing from xp_desktop_showcase_entries()"
            );
        }
    }

    #[test]
    fn all_16_other_windows_era_folders_exist_and_populate_programs() {
        assert_eq!(WindowsEraFolder::ALL.len(), 16);
        for era in WindowsEraFolder::ALL {
            let apps = era_folder_apps(era);
            assert!(
                !apps.is_empty(),
                "era folder {:?} ({}) must list launchable programs",
                era,
                era.label()
            );
            if let Some(ed) = era.catalog_edition() {
                for entry in APP_CATALOG {
                    if entry.is_available_on(ed) {
                        assert!(
                            apps.iter().any(|a| a.catalog_id == entry.id),
                            "APP_CATALOG entry {:?} missing from era folder {}",
                            entry.id,
                            era.label()
                        );
                    }
                }
            }
        }
        // Verify multi-version builds exist in Windows 2000 folder (Blender 1.60 & Blender 2.04).
        let w2k = era_folder_apps(WindowsEraFolder::Win2000);
        assert!(w2k.iter().any(|a| a.display_name == "Blender 1.60"));
        assert!(w2k.iter().any(|a| a.display_name == "Blender 2.04"));
    }
}
