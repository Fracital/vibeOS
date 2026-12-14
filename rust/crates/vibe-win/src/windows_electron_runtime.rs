#![forbid(unsafe_code)]

//! Universal Windows Electron Runtime & IDE/Launcher Registry.
//!
//! Provides a unified Electron main/renderer runtime model, compatibility
//! polyfill layer, and application registry across all 15 Windows editions
//! (`Win101` through `Win11`):
//!
//! 1. [`ELECTRON_AND_DEV_APPS`]: Real Electron apps matching `public/electron-apps/`
//!    (VS Code, Claude, Cursor, OpenCode, Antigravity, Vesktop), Minecraft
//!    launchers (Prism Launcher), and bundled Windows PE dev/media tools
//!    (IDA Free, Notepad++, Dev-C++, flat assembler, Winamp, Audacity, Blender,
//!    Foxit Reader, Everything Search).
//! 2. [`ElectronRuntime`]: Complete Electron `app` lifecycle (`is_ready`,
//!    era-accurate `get_path`), [`ElectronBrowserWindow`] state and chrome
//!    adaptation, [`IpcBus`] (`ipcMain.handle` / `ipcRenderer.invoke` /
//!    `ipcMain.on` / `webContents.send`), and [`HostLaunchQueue`] JSON handoff
//!    for `vibe-wasm` and `vibe-box` host overlay bridges.
//!
//! Built strictly on `core` + `alloc` with zero `unsafe` code.

extern crate alloc;

use alloc::boxed::Box;
use alloc::collections::{BTreeMap, VecDeque};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::fmt;

/// Default simulated Windows user account name for profile paths.
pub const DEFAULT_USER_NAME: &str = "Darcy Reed";

/// Simulated Electron runtime version reported by `ElectronAppLifecycle`.
pub const ELECTRON_RUNTIME_VERSION: &str = "34.2.0";

/// Simulated Chromium engine version reported by compatibility polyfills.
pub const CHROMIUM_ENGINE_VERSION: &str = "132.0.6834.196";

// ============================================================================
// Windows Editions & Compatibility Polyfill Metrics
// ============================================================================

/// All 15 Windows editions supported by the universal Electron and IDE runtime.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum WindowsEdition {
    Win101,
    Win203,
    Win30,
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
}

impl WindowsEdition {
    /// Complete ordered list of all 15 supported Windows editions.
    pub const ALL: [WindowsEdition; 15] = [
        WindowsEdition::Win101,
        WindowsEdition::Win203,
        WindowsEdition::Win30,
        WindowsEdition::Win31,
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2k,
        WindowsEdition::WinXp,
        WindowsEdition::WinVista,
        WindowsEdition::Win7,
        WindowsEdition::Win81,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    /// Stable lowercase identifier for serialization and host bridge handoff.
    pub const fn id(self) -> &'static str {
        match self {
            Self::Win101 => "win101",
            Self::Win203 => "win203",
            Self::Win30 => "win30",
            Self::Win31 => "win31",
            Self::Win95 => "win95",
            Self::Win98 => "win98",
            Self::WinMe => "winme",
            Self::WinNt4 => "winnt4",
            Self::Win2k => "win2k",
            Self::WinXp => "winxp",
            Self::WinVista => "winvista",
            Self::Win7 => "win7",
            Self::Win81 => "win81",
            Self::Win10 => "win10",
            Self::Win11 => "win11",
        }
    }

    /// Human-readable Windows edition name.
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win101 => "Windows 1.01",
            Self::Win203 => "Windows 2.03",
            Self::Win30 => "Windows 3.0",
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
        }
    }

    /// Parses a lowercase or mixed-case edition identifier.
    pub fn from_id(raw: &str) -> Option<Self> {
        let lower = raw.to_ascii_lowercase();
        match lower.as_str() {
            "win101" | "win1.01" | "1.01" => Some(Self::Win101),
            "win203" | "win2.03" | "2.03" => Some(Self::Win203),
            "win30" | "win3.0" | "3.0" => Some(Self::Win30),
            "win31" | "win3.1" | "3.1" => Some(Self::Win31),
            "win95" | "95" => Some(Self::Win95),
            "win98" | "98" => Some(Self::Win98),
            "winme" | "me" => Some(Self::WinMe),
            "winnt4" | "nt4" => Some(Self::WinNt4),
            "win2k" | "win2000" | "2000" => Some(Self::Win2k),
            "winxp" | "xp" => Some(Self::WinXp),
            "winvista" | "vista" => Some(Self::WinVista),
            "win7" | "7" => Some(Self::Win7),
            "win81" | "win8.1" | "8.1" => Some(Self::Win81),
            "win10" | "10" => Some(Self::Win10),
            "win11" | "11" => Some(Self::Win11),
            _ => None,
        }
    }

    /// Returns `(major, minor, build)` version numbers for the edition.
    pub const fn version_tuple(self) -> (u32, u32, u32) {
        match self {
            Self::Win101 => (1, 1, 101),
            Self::Win203 => (2, 3, 203),
            Self::Win30 => (3, 0, 300),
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
            Self::Win11 => (10, 0, 26100),
        }
    }

    /// Returns the era path layout family for `app.getPath(...)`.
    pub const fn path_era(self) -> PathEra {
        match self {
            Self::Win101 | Self::Win203 | Self::Win30 | Self::Win31 => PathEra::Win1xTo31,
            Self::Win95 | Self::Win98 | Self::WinMe => PathEra::Win9x,
            Self::WinNt4 | Self::Win2k | Self::WinXp => PathEra::NtLegacy,
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => {
                PathEra::ModernUsers
            }
        }
    }

    /// Returns the Chromium/Electron compatibility polyfill chrome metrics
    /// tailored to this Windows edition.
    pub const fn chrome_metrics(self) -> EditionChromeMetrics {
        match self {
            Self::Win101 => EditionChromeMetrics {
                edition: self,
                title_bar_height: 18,
                border_width: 3,
                corner_radius: 0,
                menu_bar_height: 18,
                taskbar_height: 32,
                supports_dwm_blur: false,
                supports_mica: false,
                uses_tiled_wm: true,
                win32_compat_shim: "win16-win1x-tiled-electron-polyfill",
                chromium_sandbox_mode: "inproc-software-polyfill",
            },
            Self::Win203 => EditionChromeMetrics {
                edition: self,
                title_bar_height: 18,
                border_width: 3,
                corner_radius: 0,
                menu_bar_height: 18,
                taskbar_height: 0,
                supports_dwm_blur: false,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "win16-win2x-overlap-electron-polyfill",
                chromium_sandbox_mode: "inproc-software-polyfill",
            },
            Self::Win30 => EditionChromeMetrics {
                edition: self,
                title_bar_height: 19,
                border_width: 4,
                corner_radius: 0,
                menu_bar_height: 18,
                taskbar_height: 0,
                supports_dwm_blur: false,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "win16-win30-progman-electron-polyfill",
                chromium_sandbox_mode: "inproc-software-polyfill",
            },
            Self::Win31 => EditionChromeMetrics {
                edition: self,
                title_bar_height: 20,
                border_width: 4,
                corner_radius: 0,
                menu_bar_height: 19,
                taskbar_height: 0,
                supports_dwm_blur: false,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "win32s-win31-electron-polyfill",
                chromium_sandbox_mode: "inproc-software-polyfill",
            },
            Self::Win95 => EditionChromeMetrics {
                edition: self,
                title_bar_height: 18,
                border_width: 4,
                corner_radius: 0,
                menu_bar_height: 19,
                taskbar_height: 28,
                supports_dwm_blur: false,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "win95-unicows-gdi-electron-polyfill",
                chromium_sandbox_mode: "inproc-software-polyfill",
            },
            Self::Win98 => EditionChromeMetrics {
                edition: self,
                title_bar_height: 18,
                border_width: 4,
                corner_radius: 0,
                menu_bar_height: 19,
                taskbar_height: 28,
                supports_dwm_blur: false,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "win98-kernelex-electron-polyfill",
                chromium_sandbox_mode: "inproc-software-polyfill",
            },
            Self::WinMe => EditionChromeMetrics {
                edition: self,
                title_bar_height: 18,
                border_width: 4,
                corner_radius: 0,
                menu_bar_height: 19,
                taskbar_height: 28,
                supports_dwm_blur: false,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "winme-kernelex-electron-polyfill",
                chromium_sandbox_mode: "inproc-software-polyfill",
            },
            Self::WinNt4 => EditionChromeMetrics {
                edition: self,
                title_bar_height: 18,
                border_width: 4,
                corner_radius: 0,
                menu_bar_height: 19,
                taskbar_height: 28,
                supports_dwm_blur: false,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "nt4-gdi32-electron-polyfill",
                chromium_sandbox_mode: "nt-token-compat",
            },
            Self::Win2k => EditionChromeMetrics {
                edition: self,
                title_bar_height: 18,
                border_width: 4,
                corner_radius: 0,
                menu_bar_height: 19,
                taskbar_height: 28,
                supports_dwm_blur: false,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "win2k-extended-kernel-electron-polyfill",
                chromium_sandbox_mode: "nt-job-compat",
            },
            Self::WinXp => EditionChromeMetrics {
                edition: self,
                title_bar_height: 30,
                border_width: 4,
                corner_radius: 8,
                menu_bar_height: 19,
                taskbar_height: 30,
                supports_dwm_blur: false,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "winxp-luna-onecoreapi-electron-polyfill",
                chromium_sandbox_mode: "nt-job-compat",
            },
            Self::WinVista => EditionChromeMetrics {
                edition: self,
                title_bar_height: 30,
                border_width: 8,
                corner_radius: 8,
                menu_bar_height: 20,
                taskbar_height: 40,
                supports_dwm_blur: true,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "vista-dwm-aero-electron-polyfill",
                chromium_sandbox_mode: "restricted-token",
            },
            Self::Win7 => EditionChromeMetrics {
                edition: self,
                title_bar_height: 30,
                border_width: 8,
                corner_radius: 8,
                menu_bar_height: 20,
                taskbar_height: 40,
                supports_dwm_blur: true,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "win7-dwm-aero-vxkex-electron-polyfill",
                chromium_sandbox_mode: "restricted-token",
            },
            Self::Win81 => EditionChromeMetrics {
                edition: self,
                title_bar_height: 28,
                border_width: 8,
                corner_radius: 0,
                menu_bar_height: 20,
                taskbar_height: 40,
                supports_dwm_blur: false,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "win81-dwm-flat-electron-host",
                chromium_sandbox_mode: "appcontainer-native",
            },
            Self::Win10 => EditionChromeMetrics {
                edition: self,
                title_bar_height: 30,
                border_width: 1,
                corner_radius: 0,
                menu_bar_height: 20,
                taskbar_height: 40,
                supports_dwm_blur: true,
                supports_mica: false,
                uses_tiled_wm: false,
                win32_compat_shim: "win10-dcomp-acrylic-electron-host",
                chromium_sandbox_mode: "appcontainer-native",
            },
            Self::Win11 => EditionChromeMetrics {
                edition: self,
                title_bar_height: 32,
                border_width: 1,
                corner_radius: 8,
                menu_bar_height: 20,
                taskbar_height: 48,
                supports_dwm_blur: true,
                supports_mica: true,
                uses_tiled_wm: false,
                win32_compat_shim: "win11-dcomp-mica-electron-host",
                chromium_sandbox_mode: "appcontainer-native",
            },
        }
    }
}

/// Era grouping for Windows user-profile directory conventions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PathEra {
    /// Windows 1.01, 2.03, 3.0, 3.1 (`C:\WINDOWS`).
    Win1xTo31,
    /// Windows 95, 98, Me (`C:\WINDOWS` + `C:\My Documents`).
    Win9x,
    /// Windows NT 4.0, 2000, XP (`C:\Documents and Settings\Darcy Reed`).
    NtLegacy,
    /// Windows Vista, 7, 8.1, 10, 11 (`C:\Users\Darcy Reed`).
    ModernUsers,
}

/// Window bounds in logical desktop pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl WindowBounds {
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }
}

/// Edition-specific window chrome metrics and compatibility shim metadata.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EditionChromeMetrics {
    pub edition: WindowsEdition,
    pub title_bar_height: u32,
    pub border_width: u32,
    pub corner_radius: u32,
    pub menu_bar_height: u32,
    pub taskbar_height: u32,
    pub supports_dwm_blur: bool,
    pub supports_mica: bool,
    pub uses_tiled_wm: bool,
    pub win32_compat_shim: &'static str,
    pub chromium_sandbox_mode: &'static str,
}

impl EditionChromeMetrics {
    /// Adapts desired `BrowserWindow` bounds to fit inside the edition's work area.
    pub const fn adapt_bounds(
        &self,
        desired: WindowBounds,
        viewport_w: u32,
        viewport_h: u32,
    ) -> WindowBounds {
        let usable_h = viewport_h.saturating_sub(self.taskbar_height);
        if self.uses_tiled_wm {
            return WindowBounds {
                x: 0,
                y: 0,
                width: viewport_w,
                height: usable_h,
            };
        }

        let min_w = 240u32;
        let min_h = self.title_bar_height + self.menu_bar_height + 120;
        let clamped_w = if desired.width > viewport_w {
            viewport_w
        } else if desired.width < min_w && viewport_w >= min_w {
            min_w
        } else {
            desired.width
        };
        let clamped_h = if desired.height > usable_h {
            usable_h
        } else if desired.height < min_h && usable_h >= min_h {
            min_h
        } else {
            desired.height
        };

        let max_x = viewport_w.saturating_sub(clamped_w) as i32;
        let max_y = usable_h.saturating_sub(clamped_h) as i32;
        let clamped_x = if desired.x < 0 {
            0
        } else if desired.x > max_x {
            max_x
        } else {
            desired.x
        };
        let clamped_y = if desired.y < 0 {
            0
        } else if desired.y > max_y {
            max_y
        } else {
            desired.y
        };

        WindowBounds {
            x: clamped_x,
            y: clamped_y,
            width: clamped_w,
            height: clamped_h,
        }
    }
}

// ============================================================================
// Universal App Registry (ELECTRON_AND_DEV_APPS)
// ============================================================================

/// Runtime category for an entry in [`ELECTRON_AND_DEV_APPS`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UniversalAppKind {
    /// Real Electron web-bundle application served from `/electron-apps/<id>/app/boot.html`.
    ElectronApp,
    /// Native/JVM Minecraft launcher (Prism Launcher).
    MinecraftLauncher,
    /// Native Windows PE developer, reverse-engineering, or media software bundle.
    DevPeApp,
}

impl UniversalAppKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ElectronApp => "electron",
            Self::MinecraftLauncher => "minecraft-launcher",
            Self::DevPeApp => "pe-dev-app",
        }
    }
}

/// Static descriptor for an application in the universal Windows registry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UniversalAppEntry {
    pub id: &'static str,
    pub display_name: &'static str,
    pub exe_name: &'static str,
    pub install_path: &'static str,
    pub kind: UniversalAppKind,
    pub boot_url: Option<&'static str>,
    pub vapp_bundle: Option<&'static str>,
    pub default_width: u32,
    pub default_height: u32,
    pub default_frame: bool,
    pub default_menu_bar_visible: bool,
}

impl UniversalAppEntry {
    /// Returns the URL loaded into the `ElectronBrowserWindow` webContents or
    /// host runtime bridge for this application.
    pub fn resolved_web_contents_url(&self) -> String {
        if let Some(url) = self.boot_url {
            return url.to_string();
        }
        if let Some(bundle) = self.vapp_bundle {
            return format!("vibe-vapp://{}/{}", bundle, self.exe_name);
        }
        match self.kind {
            UniversalAppKind::MinecraftLauncher => format!("vibe-mc://{}", self.id),
            UniversalAppKind::ElectronApp => format!("/electron-apps/{}/app/boot.html", self.id),
            UniversalAppKind::DevPeApp => format!("vibe-pe://{}", self.exe_name),
        }
    }
}

/// Universal registry of Electron apps, Minecraft launchers, and PE dev tools
/// available on every Windows edition (`Win101` through `Win11`).
pub const ELECTRON_AND_DEV_APPS: [UniversalAppEntry; 16] = [
    // Real Electron Apps (matching public/electron-apps/)
    UniversalAppEntry {
        id: "vscode",
        display_name: "Visual Studio Code",
        exe_name: "Code.exe",
        install_path: r"C:\Program Files\Microsoft VS Code\Code.exe",
        kind: UniversalAppKind::ElectronApp,
        boot_url: Some("/electron-apps/vscode/app/boot.html"),
        vapp_bundle: None,
        default_width: 1120,
        default_height: 720,
        default_frame: true,
        default_menu_bar_visible: true,
    },
    UniversalAppEntry {
        id: "claude",
        display_name: "Claude",
        exe_name: "Claude.exe",
        install_path: r"C:\Program Files\Claude\Claude.exe",
        kind: UniversalAppKind::ElectronApp,
        boot_url: Some("/electron-apps/claude/app/boot.html"),
        vapp_bundle: None,
        default_width: 1040,
        default_height: 700,
        default_frame: true,
        default_menu_bar_visible: false,
    },
    UniversalAppEntry {
        id: "cursor",
        display_name: "Cursor",
        exe_name: "Cursor.exe",
        install_path: r"C:\Program Files\Cursor\Cursor.exe",
        kind: UniversalAppKind::ElectronApp,
        boot_url: Some("/electron-apps/cursor/app/boot.html"),
        vapp_bundle: None,
        default_width: 1140,
        default_height: 740,
        default_frame: true,
        default_menu_bar_visible: true,
    },
    UniversalAppEntry {
        id: "opencode",
        display_name: "OpenCode",
        exe_name: "OpenCode.exe",
        install_path: r"C:\Program Files\OpenCode\OpenCode.exe",
        kind: UniversalAppKind::ElectronApp,
        boot_url: Some("/electron-apps/opencode/app/boot.html"),
        vapp_bundle: None,
        default_width: 1080,
        default_height: 700,
        default_frame: true,
        default_menu_bar_visible: true,
    },
    UniversalAppEntry {
        id: "antigravity",
        display_name: "Antigravity",
        exe_name: "Antigravity.exe",
        install_path: r"C:\Program Files\Antigravity\Antigravity.exe",
        kind: UniversalAppKind::ElectronApp,
        boot_url: Some("/electron-apps/antigravity/app/boot.html"),
        vapp_bundle: None,
        default_width: 1160,
        default_height: 740,
        default_frame: true,
        default_menu_bar_visible: true,
    },
    UniversalAppEntry {
        id: "vesktop",
        display_name: "Vesktop",
        exe_name: "Vesktop.exe",
        install_path: r"C:\Program Files\Vesktop\Vesktop.exe",
        kind: UniversalAppKind::ElectronApp,
        boot_url: Some("/electron-apps/vesktop/app/boot.html"),
        vapp_bundle: None,
        default_width: 1020,
        default_height: 680,
        default_frame: true,
        default_menu_bar_visible: false,
    },
    // Minecraft Launcher
    UniversalAppEntry {
        id: "prism-launcher",
        display_name: "Prism Launcher (Minecraft)",
        exe_name: "prismlauncher.exe",
        install_path: r"C:\Program Files\PrismLauncher\prismlauncher.exe",
        kind: UniversalAppKind::MinecraftLauncher,
        boot_url: None,
        vapp_bundle: None,
        default_width: 960,
        default_height: 640,
        default_frame: true,
        default_menu_bar_visible: true,
    },
    // Dev & PE Software
    UniversalAppEntry {
        id: "idafree",
        display_name: "IDA Free",
        exe_name: "ida.exe",
        install_path: r"C:\Program Files\IDA Freeware\ida.exe",
        kind: UniversalAppKind::DevPeApp,
        boot_url: None,
        vapp_bundle: Some("vapp-idafree@win2k"),
        default_width: 1100,
        default_height: 720,
        default_frame: true,
        default_menu_bar_visible: true,
    },
    UniversalAppEntry {
        id: "notepadpp",
        display_name: "Notepad++",
        exe_name: "notepad++.exe",
        install_path: r"C:\Program Files\Notepad++\notepad++.exe",
        kind: UniversalAppKind::DevPeApp,
        boot_url: None,
        vapp_bundle: Some("vapp-notepadpp@win2k"),
        default_width: 920,
        default_height: 640,
        default_frame: true,
        default_menu_bar_visible: true,
    },
    UniversalAppEntry {
        id: "dev-cpp",
        display_name: "Dev-C++",
        exe_name: "devcpp.exe",
        install_path: r"C:\Program Files\Dev-Cpp\devcpp.exe",
        kind: UniversalAppKind::DevPeApp,
        boot_url: None,
        vapp_bundle: Some("vapp-dev-cpp@win2k"),
        default_width: 980,
        default_height: 660,
        default_frame: true,
        default_menu_bar_visible: true,
    },
    UniversalAppEntry {
        id: "fasm",
        display_name: "flat assembler",
        exe_name: "fasmw.exe",
        install_path: r"C:\Program Files\FASM\fasmw.exe",
        kind: UniversalAppKind::DevPeApp,
        boot_url: None,
        vapp_bundle: Some("vapp-fasm@win95-17332"),
        default_width: 800,
        default_height: 560,
        default_frame: true,
        default_menu_bar_visible: true,
    },
    UniversalAppEntry {
        id: "winamp",
        display_name: "Winamp",
        exe_name: "winamp.exe",
        install_path: r"C:\Program Files\Winamp\winamp.exe",
        kind: UniversalAppKind::DevPeApp,
        boot_url: None,
        vapp_bundle: Some("vapp-winamp@win2k"),
        default_width: 550,
        default_height: 464,
        default_frame: false,
        default_menu_bar_visible: false,
    },
    UniversalAppEntry {
        id: "audacity",
        display_name: "Audacity",
        exe_name: "audacity.exe",
        install_path: r"C:\Program Files\Audacity\audacity.exe",
        kind: UniversalAppKind::DevPeApp,
        boot_url: None,
        vapp_bundle: Some("vapp-audacity@win2k"),
        default_width: 1000,
        default_height: 640,
        default_frame: true,
        default_menu_bar_visible: true,
    },
    UniversalAppEntry {
        id: "blender",
        display_name: "Blender",
        exe_name: "blender.exe",
        install_path: r"C:\Program Files\Blender\blender.exe",
        kind: UniversalAppKind::DevPeApp,
        boot_url: None,
        vapp_bundle: Some("vapp-blender@win2k-1.60"),
        default_width: 1080,
        default_height: 700,
        default_frame: true,
        default_menu_bar_visible: true,
    },
    UniversalAppEntry {
        id: "foxit",
        display_name: "Foxit Reader",
        exe_name: "FoxitReader.exe",
        install_path: r"C:\Program Files\Foxit Reader\FoxitReader.exe",
        kind: UniversalAppKind::DevPeApp,
        boot_url: None,
        vapp_bundle: Some("vapp-foxit@win7"),
        default_width: 920,
        default_height: 680,
        default_frame: true,
        default_menu_bar_visible: true,
    },
    UniversalAppEntry {
        id: "everything",
        display_name: "Everything Search",
        exe_name: "Everything.exe",
        install_path: r"C:\Program Files\Everything\Everything.exe",
        kind: UniversalAppKind::DevPeApp,
        boot_url: None,
        vapp_bundle: Some("vapp-everything@win7"),
        default_width: 780,
        default_height: 520,
        default_frame: true,
        default_menu_bar_visible: true,
    },
];

/// Finds an application entry by exact canonical `id`.
pub fn find_app(app_id: &str) -> Option<&'static UniversalAppEntry> {
    ELECTRON_AND_DEV_APPS.iter().find(|entry| entry.id == app_id)
}

/// Finds an application entry by executable name (ASCII case-insensitive).
pub fn find_app_by_exe(exe_name: &str) -> Option<&'static UniversalAppEntry> {
    ELECTRON_AND_DEV_APPS
        .iter()
        .find(|entry| entry.exe_name.eq_ignore_ascii_case(exe_name))
}

/// Resolves an application entry by `id`, `exe_name`, `display_name`, or common shorthand alias.
pub fn find_app_by_alias(query: &str) -> Option<&'static UniversalAppEntry> {
    let trimmed = query.trim();
    if let Some(entry) = find_app(trimmed) {
        return Some(entry);
    }
    if let Some(entry) = find_app_by_exe(trimmed) {
        return Some(entry);
    }
    let lower = trimmed.to_ascii_lowercase();
    let canonical = match lower.as_str() {
        "code" | "vs code" | "visual studio code" => "vscode",
        "prism" | "minecraft" | "mc" | "prismlauncher" => "prism-launcher",
        "ida" | "ida free" | "idafreeware" => "idafree",
        "npp" | "notepad++" => "notepadpp",
        "devcpp" | "dev-c++" | "dev c++" => "dev-cpp",
        "fasmw" | "flat assembler" => "fasm",
        "foxit reader" | "foxitreader" => "foxit",
        "everything search" => "everything",
        _ => "",
    };
    if !canonical.is_empty() {
        return find_app(canonical);
    }
    ELECTRON_AND_DEV_APPS
        .iter()
        .find(|entry| entry.display_name.eq_ignore_ascii_case(trimmed))
}

/// Returns all universal apps available on a given Windows edition.
/// Every app in [`ELECTRON_AND_DEV_APPS`] is available on all 15 editions.
pub const fn apps_for_edition(_edition: WindowsEdition) -> &'static [UniversalAppEntry] {
    &ELECTRON_AND_DEV_APPS
}

/// Returns `true` if `app_id` exists in the universal registry for `edition`.
pub fn is_supported_on_edition(app_id: &str, _edition: WindowsEdition) -> bool {
    find_app(app_id).is_some()
}

// ============================================================================
// Electron App Lifecycle & Era-Aware Path Resolution
// ============================================================================

/// Standard Electron `app.getPath(name)` path categories.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AppPathKind {
    Home,
    AppData,
    UserData,
    Temp,
    Desktop,
    Documents,
    Downloads,
    Exe,
    Module,
    Logs,
    CrashDumps,
}

impl AppPathKind {
    /// Parses an Electron `app.getPath(name)` string key.
    pub fn from_electron_name(name: &str) -> Option<Self> {
        match name {
            "home" => Some(Self::Home),
            "appData" => Some(Self::AppData),
            "userData" => Some(Self::UserData),
            "temp" => Some(Self::Temp),
            "desktop" => Some(Self::Desktop),
            "documents" => Some(Self::Documents),
            "downloads" => Some(Self::Downloads),
            "exe" => Some(Self::Exe),
            "module" => Some(Self::Module),
            "logs" => Some(Self::Logs),
            "crashDumps" => Some(Self::CrashDumps),
            _ => None,
        }
    }
}

/// Electron `app` lifecycle state for a running application instance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ElectronAppLifecycle {
    pub app_id: String,
    pub app_name: String,
    pub exe_path: String,
    pub edition: WindowsEdition,
    ready: bool,
    quitting: bool,
    single_instance_lock: bool,
    ready_tick: u64,
    lifecycle_events: Vec<String>,
}

impl ElectronAppLifecycle {
    /// Creates a new lifecycle instance in the pre-ready state.
    pub fn new(entry: &UniversalAppEntry, edition: WindowsEdition) -> Self {
        Self {
            app_id: entry.id.to_string(),
            app_name: entry.display_name.to_string(),
            exe_path: entry.install_path.to_string(),
            edition,
            ready: false,
            quitting: false,
            single_instance_lock: false,
            ready_tick: 0,
            lifecycle_events: Vec::new(),
        }
    }

    /// Transitions the application into the Electron `ready` state.
    pub fn mark_ready(&mut self, tick: u64) {
        if !self.ready {
            self.lifecycle_events
                .push("will-finish-launching".to_string());
            self.ready = true;
            self.ready_tick = tick;
            self.lifecycle_events.push("ready".to_string());
        }
    }

    /// Mirrors Electron's `app.isReady()`.
    pub const fn is_ready(&self) -> bool {
        self.ready
    }

    /// Tick counter at which `ready` fired.
    pub const fn ready_tick(&self) -> u64 {
        self.ready_tick
    }

    /// Mirrors Electron's `app.requestSingleInstanceLock()`.
    pub fn request_single_instance_lock(&mut self) -> bool {
        if self.single_instance_lock {
            return false;
        }
        self.single_instance_lock = true;
        true
    }

    /// Mirrors Electron's `app.getName()`.
    pub fn get_name(&self) -> &str {
        &self.app_name
    }

    /// Mirrors Electron's `app.getVersion()`.
    pub const fn get_version(&self) -> &'static str {
        ELECTRON_RUNTIME_VERSION
    }

    /// Mirrors Electron's `app.getPath(name)` with era-exact Windows paths.
    pub fn get_path(&self, name: &str) -> Option<String> {
        let kind = AppPathKind::from_electron_name(name)?;
        Some(self.get_path_kind(kind))
    }

    /// Resolves a typed [`AppPathKind`] for the active Windows edition.
    pub fn get_path_kind(&self, kind: AppPathKind) -> String {
        let user = DEFAULT_USER_NAME;
        match self.edition.path_era() {
            PathEra::Win1xTo31 => match kind {
                AppPathKind::Home => r"C:\WINDOWS".to_string(),
                AppPathKind::AppData => r"C:\WINDOWS\APPDATA".to_string(),
                AppPathKind::UserData => format!(r"C:\WINDOWS\APPDATA\{}", self.app_id),
                AppPathKind::Temp => r"C:\WINDOWS\TEMP".to_string(),
                AppPathKind::Desktop => r"C:\WINDOWS".to_string(),
                AppPathKind::Documents => r"C:\WINDOWS\DOCS".to_string(),
                AppPathKind::Downloads => r"C:\WINDOWS\DOWNLOAD".to_string(),
                AppPathKind::Exe | AppPathKind::Module => self.exe_path.clone(),
                AppPathKind::Logs => format!(r"C:\WINDOWS\APPDATA\{}\LOGS", self.app_id),
                AppPathKind::CrashDumps => r"C:\WINDOWS\TEMP\DUMPS".to_string(),
            },
            PathEra::Win9x => match kind {
                AppPathKind::Home => r"C:\WINDOWS".to_string(),
                AppPathKind::AppData => r"C:\WINDOWS\Application Data".to_string(),
                AppPathKind::UserData => {
                    format!(r"C:\WINDOWS\Application Data\{}", self.app_name)
                }
                AppPathKind::Temp => r"C:\WINDOWS\TEMP".to_string(),
                AppPathKind::Desktop => r"C:\WINDOWS\Desktop".to_string(),
                AppPathKind::Documents => r"C:\My Documents".to_string(),
                AppPathKind::Downloads => r"C:\My Documents\Downloads".to_string(),
                AppPathKind::Exe | AppPathKind::Module => self.exe_path.clone(),
                AppPathKind::Logs => {
                    format!(r"C:\WINDOWS\Application Data\{}\logs", self.app_name)
                }
                AppPathKind::CrashDumps => r"C:\WINDOWS\TEMP\CrashDumps".to_string(),
            },
            PathEra::NtLegacy => match kind {
                AppPathKind::Home => format!(r"C:\Documents and Settings\{}", user),
                AppPathKind::AppData => {
                    format!(r"C:\Documents and Settings\{}\Application Data", user)
                }
                AppPathKind::UserData => format!(
                    r"C:\Documents and Settings\{}\Application Data\{}",
                    user, self.app_name
                ),
                AppPathKind::Temp => {
                    format!(r"C:\Documents and Settings\{}\Local Settings\Temp", user)
                }
                AppPathKind::Desktop => format!(r"C:\Documents and Settings\{}\Desktop", user),
                AppPathKind::Documents => {
                    format!(r"C:\Documents and Settings\{}\My Documents", user)
                }
                AppPathKind::Downloads => {
                    format!(r"C:\Documents and Settings\{}\My Documents\Downloads", user)
                }
                AppPathKind::Exe | AppPathKind::Module => self.exe_path.clone(),
                AppPathKind::Logs => format!(
                    r"C:\Documents and Settings\{}\Application Data\{}\logs",
                    user, self.app_name
                ),
                AppPathKind::CrashDumps => format!(
                    r"C:\Documents and Settings\{}\Local Settings\Temp\CrashDumps",
                    user
                ),
            },
            PathEra::ModernUsers => match kind {
                AppPathKind::Home => format!(r"C:\Users\{}", user),
                AppPathKind::AppData => format!(r"C:\Users\{}\AppData\Roaming", user),
                AppPathKind::UserData => {
                    format!(r"C:\Users\{}\AppData\Roaming\{}", user, self.app_name)
                }
                AppPathKind::Temp => format!(r"C:\Users\{}\AppData\Local\Temp", user),
                AppPathKind::Desktop => format!(r"C:\Users\{}\Desktop", user),
                AppPathKind::Documents => format!(r"C:\Users\{}\Documents", user),
                AppPathKind::Downloads => format!(r"C:\Users\{}\Downloads", user),
                AppPathKind::Exe | AppPathKind::Module => self.exe_path.clone(),
                AppPathKind::Logs => {
                    format!(r"C:\Users\{}\AppData\Roaming\{}\logs", user, self.app_name)
                }
                AppPathKind::CrashDumps => {
                    format!(r"C:\Users\{}\AppData\Local\Temp\CrashDumps", user)
                }
            },
        }
    }

    /// Records a lifecycle event (such as `"window-all-closed"`).
    pub fn record_event(&mut self, event: &str) {
        self.lifecycle_events.push(event.to_string());
    }

    /// Initiates Electron `app.quit()`.
    pub fn quit(&mut self) {
        if !self.quitting {
            self.quitting = true;
            self.lifecycle_events.push("before-quit".to_string());
            self.lifecycle_events.push("will-quit".to_string());
            self.lifecycle_events.push("quit".to_string());
        }
    }

    pub const fn is_quitting(&self) -> bool {
        self.quitting
    }

    pub fn lifecycle_events(&self) -> &[String] {
        &self.lifecycle_events
    }
}

// ============================================================================
// Electron BrowserWindow Model
// ============================================================================

/// Electron `BrowserWindow` instance with edition-adapted chrome metrics.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ElectronBrowserWindow {
    pub id: u32,
    pub app_id: String,
    pub title: String,
    pub bounds: WindowBounds,
    pub restored_bounds: WindowBounds,
    pub maximized: bool,
    pub minimized: bool,
    pub focused: bool,
    pub frame: bool,
    pub web_contents_url: String,
    pub dev_tools_open: bool,
    pub menu_bar_visible: bool,
    pub visible: bool,
    pub closed: bool,
    pub chrome_metrics: EditionChromeMetrics,
}

impl ElectronBrowserWindow {
    /// Creates a new `BrowserWindow` adapted to the target edition's chrome metrics.
    pub fn new(
        id: u32,
        entry: &UniversalAppEntry,
        edition: WindowsEdition,
        viewport_w: u32,
        viewport_h: u32,
        cascade_offset: i32,
    ) -> Self {
        let chrome_metrics = edition.chrome_metrics();
        let desired = WindowBounds::new(
            40 + cascade_offset,
            32 + cascade_offset,
            entry.default_width,
            entry.default_height,
        );
        let bounds = chrome_metrics.adapt_bounds(desired, viewport_w, viewport_h);
        Self {
            id,
            app_id: entry.id.to_string(),
            title: entry.display_name.to_string(),
            bounds,
            restored_bounds: bounds,
            maximized: chrome_metrics.uses_tiled_wm,
            minimized: false,
            focused: true,
            frame: entry.default_frame,
            web_contents_url: entry.resolved_web_contents_url(),
            dev_tools_open: false,
            menu_bar_visible: entry.default_menu_bar_visible,
            visible: true,
            closed: false,
            chrome_metrics,
        }
    }

    pub fn show(&mut self) {
        self.visible = true;
        self.minimized = false;
    }

    pub fn hide(&mut self) {
        self.visible = false;
        self.focused = false;
    }

    pub fn focus(&mut self) {
        if !self.closed {
            self.visible = true;
            self.minimized = false;
            self.focused = true;
        }
    }

    pub fn blur(&mut self) {
        self.focused = false;
    }

    pub fn maximize(&mut self, viewport_w: u32, viewport_h: u32) {
        if !self.maximized {
            self.restored_bounds = self.bounds;
        }
        let usable_h = viewport_h.saturating_sub(self.chrome_metrics.taskbar_height);
        self.bounds = WindowBounds::new(0, 0, viewport_w, usable_h);
        self.maximized = true;
        self.minimized = false;
    }

    pub fn unmaximize(&mut self) {
        if self.maximized && !self.chrome_metrics.uses_tiled_wm {
            self.bounds = self.restored_bounds;
            self.maximized = false;
        }
    }

    pub fn minimize(&mut self) {
        self.minimized = true;
        self.focused = false;
    }

    pub fn restore(&mut self) {
        self.minimized = false;
        self.visible = true;
        if self.maximized && !self.chrome_metrics.uses_tiled_wm {
            self.bounds = self.restored_bounds;
            self.maximized = false;
        }
        self.focused = true;
    }

    pub fn set_bounds(&mut self, bounds: WindowBounds, viewport_w: u32, viewport_h: u32) {
        let adapted = self.chrome_metrics.adapt_bounds(bounds, viewport_w, viewport_h);
        self.bounds = adapted;
        if !self.maximized {
            self.restored_bounds = adapted;
        }
    }

    pub fn set_title(&mut self, title: &str) {
        self.title = title.to_string();
    }

    pub fn load_url(&mut self, url: &str) {
        self.web_contents_url = url.to_string();
    }

    pub fn open_dev_tools(&mut self) {
        self.dev_tools_open = true;
    }

    pub fn close_dev_tools(&mut self) {
        self.dev_tools_open = false;
    }

    pub fn set_menu_bar_visible(&mut self, visible: bool) {
        self.menu_bar_visible = visible;
    }

    pub fn close(&mut self) {
        self.closed = true;
        self.visible = false;
        self.focused = false;
    }

    /// Computes the inner webContents client rectangle after subtracting
    /// edition title bar, menu bar, and window borders.
    pub const fn client_area(&self) -> WindowBounds {
        let border = if self.frame {
            self.chrome_metrics.border_width
        } else {
            0
        };
        let top_chrome = if self.frame {
            self.chrome_metrics.title_bar_height
                + if self.menu_bar_visible {
                    self.chrome_metrics.menu_bar_height
                } else {
                    0
                }
        } else {
            0
        };

        let inner_w = self.bounds.width.saturating_sub(border.saturating_mul(2));
        let inner_h = self
            .bounds
            .height
            .saturating_sub(top_chrome.saturating_add(border));

        WindowBounds {
            x: self.bounds.x + border as i32,
            y: self.bounds.y + top_chrome as i32,
            width: inner_w,
            height: inner_h,
        }
    }
}

// ============================================================================
// Electron IPC Bus (ipcMain / ipcRenderer / webContents)
// ============================================================================

/// Direction of an Electron IPC message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IpcDirection {
    RendererToMainInvoke,
    RendererToMainSend,
    MainToRendererSend,
}

/// Queued IPC message envelope.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IpcMessage {
    pub sequence: u64,
    pub window_id: u32,
    pub direction: IpcDirection,
    pub channel: String,
    pub payload: String,
}

/// Errors returned by [`IpcBus`] operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IpcError {
    NoHandlerRegistered(String),
}

impl fmt::Display for IpcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NoHandlerRegistered(ch) => {
                write!(f, "No ipcMain.handle handler registered for channel '{}'", ch)
            }
        }
    }
}

type IpcInvokeHandler = Box<dyn Fn(&str) -> String>;

/// Full Electron IPC message bus implementing `ipcMain.handle`,
/// `ipcRenderer.invoke`, `ipcMain.on`, `ipcRenderer.send`, and
/// `webContents.send`.
pub struct IpcBus {
    invoke_handlers: BTreeMap<String, IpcInvokeHandler>,
    main_listeners: BTreeMap<String, Vec<String>>,
    main_inbox: VecDeque<IpcMessage>,
    renderer_inboxes: BTreeMap<u32, VecDeque<IpcMessage>>,
    next_sequence: u64,
    total_dispatched: u64,
}

impl Default for IpcBus {
    fn default() -> Self {
        Self::new()
    }
}

impl IpcBus {
    pub fn new() -> Self {
        Self {
            invoke_handlers: BTreeMap::new(),
            main_listeners: BTreeMap::new(),
            main_inbox: VecDeque::new(),
            renderer_inboxes: BTreeMap::new(),
            next_sequence: 1,
            total_dispatched: 0,
        }
    }

    /// Mirrors `ipcMain.handle(channel, listener)`.
    pub fn ipc_main_handle<F>(&mut self, channel: &str, handler: F)
    where
        F: Fn(&str) -> String + 'static,
    {
        self.invoke_handlers
            .insert(channel.to_string(), Box::new(handler));
    }

    /// Mirrors `ipcMain.removeHandler(channel)`.
    pub fn ipc_main_remove_handler(&mut self, channel: &str) -> bool {
        self.invoke_handlers.remove(channel).is_some()
    }

    /// Returns `true` if an `ipcMain.handle` handler is registered for `channel`.
    pub fn has_invoke_handler(&self, channel: &str) -> bool {
        self.invoke_handlers.contains_key(channel)
    }

    /// Mirrors `ipcRenderer.invoke(channel, payload)` and synchronously returns
    /// the registered `ipcMain.handle` reply.
    pub fn ipc_renderer_invoke(
        &mut self,
        window_id: u32,
        channel: &str,
        payload: &str,
    ) -> Result<String, IpcError> {
        let handler = self
            .invoke_handlers
            .get(channel)
            .ok_or_else(|| IpcError::NoHandlerRegistered(channel.to_string()))?;
        let response = handler(payload);
        let seq = self.next_sequence;
        self.next_sequence += 1;
        self.total_dispatched += 1;
        self.main_inbox.push_back(IpcMessage {
            sequence: seq,
            window_id,
            direction: IpcDirection::RendererToMainInvoke,
            channel: channel.to_string(),
            payload: payload.to_string(),
        });
        Ok(response)
    }

    /// Mirrors `ipcMain.on(channel, listener)` by registering a named listener tag.
    pub fn ipc_main_on(&mut self, channel: &str, listener_name: &str) {
        let entry = self.main_listeners.entry(channel.to_string()).or_default();
        if !entry.iter().any(|existing| existing == listener_name) {
            entry.push(listener_name.to_string());
        }
    }

    /// Returns registered `ipcMain.on` listener names for `channel`.
    pub fn main_listeners(&self, channel: &str) -> &[String] {
        self.main_listeners
            .get(channel)
            .map(Vec::as_slice)
            .unwrap_or(&[])
    }

    /// Mirrors `ipcRenderer.send(channel, payload)`.
    pub fn ipc_renderer_send(&mut self, window_id: u32, channel: &str, payload: &str) -> u64 {
        let seq = self.next_sequence;
        self.next_sequence += 1;
        self.total_dispatched += 1;
        self.main_inbox.push_back(IpcMessage {
            sequence: seq,
            window_id,
            direction: IpcDirection::RendererToMainSend,
            channel: channel.to_string(),
            payload: payload.to_string(),
        });
        seq
    }

    /// Mirrors `webContents.send(channel, payload)` targeting a specific `BrowserWindow`.
    pub fn web_contents_send(&mut self, window_id: u32, channel: &str, payload: &str) -> u64 {
        let seq = self.next_sequence;
        self.next_sequence += 1;
        self.total_dispatched += 1;
        let queue = self.renderer_inboxes.entry(window_id).or_default();
        queue.push_back(IpcMessage {
            sequence: seq,
            window_id,
            direction: IpcDirection::MainToRendererSend,
            channel: channel.to_string(),
            payload: payload.to_string(),
        });
        seq
    }

    /// Drains queued messages sent to `ipcMain`, optionally filtered by `channel`.
    pub fn drain_main_messages(&mut self, channel: Option<&str>) -> Vec<IpcMessage> {
        match channel {
            None => self.main_inbox.drain(..).collect(),
            Some(filter) => {
                let mut matched = Vec::new();
                let mut remaining = VecDeque::new();
                while let Some(msg) = self.main_inbox.pop_front() {
                    if msg.channel == filter {
                        matched.push(msg);
                    } else {
                        remaining.push_back(msg);
                    }
                }
                self.main_inbox = remaining;
                matched
            }
        }
    }

    /// Drains queued `webContents.send` messages for a specific `BrowserWindow`.
    pub fn drain_renderer_messages(&mut self, window_id: u32) -> Vec<IpcMessage> {
        match self.renderer_inboxes.get_mut(&window_id) {
            Some(queue) => queue.drain(..).collect(),
            None => Vec::new(),
        }
    }

    pub fn pending_main_count(&self) -> usize {
        self.main_inbox.len()
    }

    pub fn pending_renderer_count(&self, window_id: u32) -> usize {
        self.renderer_inboxes
            .get(&window_id)
            .map(VecDeque::len)
            .unwrap_or(0)
    }

    pub const fn total_dispatched(&self) -> u64 {
        self.total_dispatched
    }
}

// ============================================================================
// Host Launch Queue (vibe-wasm / vibe-box Overlay Bridge Handoff)
// ============================================================================

/// Pending launch handoff descriptor consumed by `vibe-wasm` and `vibe-box`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostLaunchRequest {
    pub sequence: u64,
    pub app_id: String,
    pub display_name: String,
    pub exe_name: String,
    pub install_path: String,
    pub kind: UniversalAppKind,
    pub edition: WindowsEdition,
    pub boot_url: Option<String>,
    pub vapp_bundle: Option<String>,
    pub window_id: Option<u32>,
    pub title_bar_height: u32,
    pub border_width: u32,
    pub win32_compat_shim: String,
    pub user_data_dir: String,
}

impl HostLaunchRequest {
    /// Serializes this launch handoff request into a compact JSON object.
    pub fn to_json(&self) -> String {
        let boot_url_json = match &self.boot_url {
            Some(url) => format!("\"{}\"", escape_json(url)),
            None => "null".to_string(),
        };
        let vapp_json = match &self.vapp_bundle {
            Some(bundle) => format!("\"{}\"", escape_json(bundle)),
            None => "null".to_string(),
        };
        let window_id_json = match self.window_id {
            Some(id) => format!("{}", id),
            None => "null".to_string(),
        };
        format!(
            "{{\"sequence\":{},\"appId\":\"{}\",\"displayName\":\"{}\",\"exeName\":\"{}\",\"installPath\":\"{}\",\"kind\":\"{}\",\"edition\":\"{}\",\"editionName\":\"{}\",\"bootUrl\":{},\"vappBundle\":{},\"windowId\":{},\"titleBarHeight\":{},\"borderWidth\":{},\"compatShim\":\"{}\",\"userDataDir\":\"{}\"}}",
            self.sequence,
            escape_json(&self.app_id),
            escape_json(&self.display_name),
            escape_json(&self.exe_name),
            escape_json(&self.install_path),
            escape_json(self.kind.as_str()),
            escape_json(self.edition.id()),
            escape_json(self.edition.display_name()),
            boot_url_json,
            vapp_json,
            window_id_json,
            self.title_bar_height,
            self.border_width,
            escape_json(&self.win32_compat_shim),
            escape_json(&self.user_data_dir),
        )
    }
}

/// Errors produced by the Electron runtime or launch queue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuntimeError {
    UnknownApp(String),
}

impl fmt::Display for RuntimeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownApp(id) => write!(f, "Unknown application id '{}'", id),
        }
    }
}

/// FIFO handoff queue bridging guest launches to the host Electron/PE/MC overlay.
#[derive(Debug, Clone, Default)]
pub struct HostLaunchQueue {
    queue: VecDeque<HostLaunchRequest>,
    next_sequence: u64,
}

impl HostLaunchQueue {
    pub const fn new() -> Self {
        Self {
            queue: VecDeque::new(),
            next_sequence: 1,
        }
    }

    /// Enqueues a host launch handoff for `app_id` on `edition`.
    pub fn enqueue_host_launch(
        &mut self,
        app_id: &str,
        edition: WindowsEdition,
    ) -> Result<u64, RuntimeError> {
        self.enqueue_host_launch_with_window(app_id, edition, None)
    }

    /// Enqueues a host launch handoff linked to an optional `BrowserWindow` id.
    pub fn enqueue_host_launch_with_window(
        &mut self,
        app_id: &str,
        edition: WindowsEdition,
        window_id: Option<u32>,
    ) -> Result<u64, RuntimeError> {
        let entry = find_app_by_alias(app_id)
            .ok_or_else(|| RuntimeError::UnknownApp(app_id.to_string()))?;
        let metrics = edition.chrome_metrics();
        let lifecycle = ElectronAppLifecycle::new(entry, edition);
        let seq = if self.next_sequence == 0 {
            1
        } else {
            self.next_sequence
        };
        self.next_sequence = seq + 1;

        self.queue.push_back(HostLaunchRequest {
            sequence: seq,
            app_id: entry.id.to_string(),
            display_name: entry.display_name.to_string(),
            exe_name: entry.exe_name.to_string(),
            install_path: entry.install_path.to_string(),
            kind: entry.kind,
            edition,
            boot_url: entry.boot_url.map(ToString::to_string),
            vapp_bundle: entry.vapp_bundle.map(ToString::to_string),
            window_id,
            title_bar_height: metrics.title_bar_height,
            border_width: metrics.border_width,
            win32_compat_shim: metrics.win32_compat_shim.to_string(),
            user_data_dir: lifecycle.get_path_kind(AppPathKind::UserData),
        });
        Ok(seq)
    }

    /// Pops the next pending [`HostLaunchRequest`].
    pub fn take_pending_launch(&mut self) -> Option<HostLaunchRequest> {
        self.queue.pop_front()
    }

    /// Pops the next pending launch request serialized as JSON for the host bridge.
    pub fn take_pending_launch_json(&mut self) -> Option<String> {
        self.take_pending_launch().map(|req| req.to_json())
    }

    /// Peeks the next pending launch request as JSON without removing it.
    pub fn peek_pending_launch_json(&self) -> Option<String> {
        self.queue.front().map(HostLaunchRequest::to_json)
    }

    pub fn pending_count(&self) -> usize {
        self.queue.len()
    }

    pub fn is_empty(&self) -> bool {
        self.queue.is_empty()
    }
}

// ============================================================================
// Top-Level ElectronRuntime
// ============================================================================

/// Result returned when launching an application through [`ElectronRuntime`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchResult {
    pub app_id: String,
    pub window_id: u32,
    pub launch_sequence: u64,
    pub edition: WindowsEdition,
}

/// Complete Electron main/renderer runtime hosted inside any of the 15 Windows editions.
pub struct ElectronRuntime {
    edition: WindowsEdition,
    viewport_w: u32,
    viewport_h: u32,
    apps: BTreeMap<String, ElectronAppLifecycle>,
    windows: Vec<ElectronBrowserWindow>,
    ipc_bus: IpcBus,
    host_launch_queue: HostLaunchQueue,
    next_window_id: u32,
    tick: u64,
}

impl ElectronRuntime {
    /// Creates a new runtime for `edition` with a default 1280x800 desktop viewport.
    pub fn new(edition: WindowsEdition) -> Self {
        Self::with_viewport(edition, 1280, 800)
    }

    /// Creates a new runtime for `edition` with explicit desktop viewport dimensions.
    pub fn with_viewport(edition: WindowsEdition, viewport_w: u32, viewport_h: u32) -> Self {
        let mut runtime = Self {
            edition,
            viewport_w,
            viewport_h,
            apps: BTreeMap::new(),
            windows: Vec::new(),
            ipc_bus: IpcBus::new(),
            host_launch_queue: HostLaunchQueue::new(),
            next_window_id: 1,
            tick: 0,
        };
        runtime.install_builtin_ipc_handlers();
        runtime
    }

    fn install_builtin_ipc_handlers(&mut self) {
        let edition = self.edition;
        self.ipc_bus.ipc_main_handle("runtime:edition", move |_| {
            edition.id().to_string()
        });
        self.ipc_bus.ipc_main_handle("runtime:versions", |_| {
            format!(
                "{{\"electron\":\"{}\",\"chrome\":\"{}\"}}",
                ELECTRON_RUNTIME_VERSION, CHROMIUM_ENGINE_VERSION
            )
        });
        self.ipc_bus.ipc_main_on("window:control", "runtime-wm");
    }

    pub const fn edition(&self) -> WindowsEdition {
        self.edition
    }

    pub const fn chrome_metrics(&self) -> EditionChromeMetrics {
        self.edition.chrome_metrics()
    }

    pub const fn viewport(&self) -> (u32, u32) {
        (self.viewport_w, self.viewport_h)
    }

    pub const fn list_available_apps(&self) -> &'static [UniversalAppEntry] {
        apps_for_edition(self.edition)
    }

    /// Launches any app from [`ELECTRON_AND_DEV_APPS`] on the active Windows edition:
    /// readies its [`ElectronAppLifecycle`], spawns an edition-adapted
    /// [`ElectronBrowserWindow`], registers per-app `app:getPath` IPC handling,
    /// and enqueues a [`HostLaunchRequest`] JSON handoff.
    pub fn launch_app(&mut self, app_id: &str) -> Result<LaunchResult, RuntimeError> {
        let entry = find_app_by_alias(app_id)
            .ok_or_else(|| RuntimeError::UnknownApp(app_id.to_string()))?;

        self.tick += 1;
        let current_tick = self.tick;
        let edition = self.edition;

        let lifecycle = self
            .apps
            .entry(entry.id.to_string())
            .or_insert_with(|| ElectronAppLifecycle::new(entry, edition));
        lifecycle.mark_ready(current_tick);

        // Unfocus previously focused windows so the newly launched window takes focus.
        for win in &mut self.windows {
            win.blur();
        }

        let window_id = self.next_window_id;
        self.next_window_id += 1;
        let cascade = ((self.windows.len() as i32) % 8) * 24;
        let window = ElectronBrowserWindow::new(
            window_id,
            entry,
            edition,
            self.viewport_w,
            self.viewport_h,
            cascade,
        );
        self.windows.push(window);

        // Register app-scoped getPath IPC handler for renderer invoke round-trips.
        let path_channel = format!("{}:app:getPath", entry.id);
        let entry_ref = entry;
        self.ipc_bus.ipc_main_handle(&path_channel, move |path_name| {
            let temp_lc = ElectronAppLifecycle::new(entry_ref, edition);
            temp_lc.get_path(path_name).unwrap_or_default()
        });

        let launch_sequence = self.host_launch_queue.enqueue_host_launch_with_window(
            entry.id,
            edition,
            Some(window_id),
        )?;

        Ok(LaunchResult {
            app_id: entry.id.to_string(),
            window_id,
            launch_sequence,
            edition,
        })
    }

    pub fn get_app(&self, app_id: &str) -> Option<&ElectronAppLifecycle> {
        self.apps.get(app_id)
    }

    pub fn get_app_mut(&mut self, app_id: &str) -> Option<&mut ElectronAppLifecycle> {
        self.apps.get_mut(app_id)
    }

    pub fn get_window(&self, window_id: u32) -> Option<&ElectronBrowserWindow> {
        self.windows.iter().find(|w| w.id == window_id)
    }

    pub fn get_window_mut(&mut self, window_id: u32) -> Option<&mut ElectronBrowserWindow> {
        self.windows.iter_mut().find(|w| w.id == window_id)
    }

    pub fn windows(&self) -> &[ElectronBrowserWindow] {
        &self.windows
    }

    /// Focuses `window_id` and blurs all other open windows.
    pub fn focus_window(&mut self, window_id: u32) -> bool {
        if !self.windows.iter().any(|w| w.id == window_id && !w.closed) {
            return false;
        }
        for win in &mut self.windows {
            if win.id == window_id {
                win.focus();
            } else {
                win.blur();
            }
        }
        true
    }

    /// Closes `window_id` and emits `"window-all-closed"` on the owning app
    /// if no open windows remain for that app.
    pub fn close_window(&mut self, window_id: u32) -> bool {
        let mut closed_app_id = None;
        for win in &mut self.windows {
            if win.id == window_id && !win.closed {
                win.close();
                closed_app_id = Some(win.app_id.clone());
                break;
            }
        }
        let Some(app_id) = closed_app_id else {
            return false;
        };
        let any_open = self
            .windows
            .iter()
            .any(|w| w.app_id == app_id && !w.closed);
        if !any_open && let Some(app) = self.apps.get_mut(&app_id) {
            app.record_event("window-all-closed");
        }
        true
    }

    pub fn ipc_bus(&self) -> &IpcBus {
        &self.ipc_bus
    }

    pub fn ipc_bus_mut(&mut self) -> &mut IpcBus {
        &mut self.ipc_bus
    }

    pub fn host_launch_queue(&self) -> &HostLaunchQueue {
        &self.host_launch_queue
    }

    pub fn host_launch_queue_mut(&mut self) -> &mut HostLaunchQueue {
        &mut self.host_launch_queue
    }

    /// Convenience passthrough to `host_launch_queue.take_pending_launch_json()`.
    pub fn take_pending_launch_json(&mut self) -> Option<String> {
        self.host_launch_queue.take_pending_launch_json()
    }
}

/// Escapes special characters for JSON string values without `std`.
fn escape_json(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    for ch in input.chars() {
        match ch {
            '"' => out.push_str(r#"\""#),
            '\\' => out.push_str(r"\\"),
            '\n' => out.push_str(r"\n"),
            '\r' => out.push_str(r"\r"),
            '\t' => out.push_str(r"\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    const CORE_TEN_APPS: [&str; 10] = [
        "vscode",
        "claude",
        "cursor",
        "opencode",
        "antigravity",
        "vesktop",
        "prism-launcher",
        "idafree",
        "notepadpp",
        "dev-cpp",
    ];

    #[test]
    fn registry_contains_all_16_expected_apps_and_exact_metadata() {
        assert_eq!(ELECTRON_AND_DEV_APPS.len(), 16);

        let vscode = find_app("vscode").expect("vscode registered");
        assert_eq!(vscode.display_name, "Visual Studio Code");
        assert_eq!(vscode.exe_name, "Code.exe");
        assert_eq!(vscode.boot_url, Some("/electron-apps/vscode/app/boot.html"));
        assert_eq!(
            vscode.install_path,
            r"C:\Program Files\Microsoft VS Code\Code.exe"
        );
        assert_eq!(vscode.kind, UniversalAppKind::ElectronApp);

        let claude = find_app("claude").expect("claude registered");
        assert_eq!(claude.exe_name, "Claude.exe");
        assert_eq!(claude.boot_url, Some("/electron-apps/claude/app/boot.html"));
        assert_eq!(claude.install_path, r"C:\Program Files\Claude\Claude.exe");

        let cursor = find_app("cursor").expect("cursor registered");
        assert_eq!(cursor.exe_name, "Cursor.exe");
        assert_eq!(cursor.boot_url, Some("/electron-apps/cursor/app/boot.html"));
        assert_eq!(cursor.install_path, r"C:\Program Files\Cursor\Cursor.exe");

        let opencode = find_app("opencode").expect("opencode registered");
        assert_eq!(opencode.exe_name, "OpenCode.exe");
        assert_eq!(
            opencode.boot_url,
            Some("/electron-apps/opencode/app/boot.html")
        );
        assert_eq!(
            opencode.install_path,
            r"C:\Program Files\OpenCode\OpenCode.exe"
        );

        let antigravity = find_app("antigravity").expect("antigravity registered");
        assert_eq!(antigravity.exe_name, "Antigravity.exe");
        assert_eq!(
            antigravity.boot_url,
            Some("/electron-apps/antigravity/app/boot.html")
        );
        assert_eq!(
            antigravity.install_path,
            r"C:\Program Files\Antigravity\Antigravity.exe"
        );

        let vesktop = find_app("vesktop").expect("vesktop registered");
        assert_eq!(vesktop.exe_name, "Vesktop.exe");
        assert_eq!(
            vesktop.boot_url,
            Some("/electron-apps/vesktop/app/boot.html")
        );
        assert_eq!(
            vesktop.install_path,
            r"C:\Program Files\Vesktop\Vesktop.exe"
        );

        let prism = find_app("prism-launcher").expect("prism-launcher registered");
        assert_eq!(prism.display_name, "Prism Launcher (Minecraft)");
        assert_eq!(prism.exe_name, "prismlauncher.exe");
        assert_eq!(
            prism.install_path,
            r"C:\Program Files\PrismLauncher\prismlauncher.exe"
        );
        assert_eq!(prism.kind, UniversalAppKind::MinecraftLauncher);

        let idafree = find_app("idafree").expect("idafree registered");
        assert_eq!(idafree.vapp_bundle, Some("vapp-idafree@win2k"));
        assert_eq!(
            idafree.install_path,
            r"C:\Program Files\IDA Freeware\ida.exe"
        );

        let notepadpp = find_app("notepadpp").expect("notepadpp registered");
        assert_eq!(notepadpp.vapp_bundle, Some("vapp-notepadpp@win2k"));
        assert_eq!(
            notepadpp.install_path,
            r"C:\Program Files\Notepad++\notepad++.exe"
        );

        let dev_cpp = find_app("dev-cpp").expect("dev-cpp registered");
        assert_eq!(dev_cpp.vapp_bundle, Some("vapp-dev-cpp@win2k"));
        assert_eq!(
            dev_cpp.install_path,
            r"C:\Program Files\Dev-Cpp\devcpp.exe"
        );

        let fasm = find_app("fasm").expect("fasm registered");
        assert_eq!(fasm.vapp_bundle, Some("vapp-fasm@win95-17332"));
        assert_eq!(fasm.install_path, r"C:\Program Files\FASM\fasmw.exe");

        let winamp = find_app("winamp").expect("winamp registered");
        assert_eq!(winamp.vapp_bundle, Some("vapp-winamp@win2k"));

        let audacity = find_app("audacity").expect("audacity registered");
        assert_eq!(audacity.vapp_bundle, Some("vapp-audacity@win2k"));

        let blender = find_app("blender").expect("blender registered");
        assert_eq!(blender.vapp_bundle, Some("vapp-blender@win2k-1.60"));

        let foxit = find_app("foxit").expect("foxit registered");
        assert_eq!(foxit.vapp_bundle, Some("vapp-foxit@win7"));

        let everything = find_app("everything").expect("everything registered");
        assert_eq!(everything.vapp_bundle, Some("vapp-everything@win7"));
    }

    #[test]
    fn all_15_editions_launch_core_apps_with_valid_paths_windows_ipc_and_json() {
        assert_eq!(WindowsEdition::ALL.len(), 15);

        for &edition in &WindowsEdition::ALL {
            assert_eq!(WindowsEdition::from_id(edition.id()), Some(edition));
            let mut runtime = ElectronRuntime::with_viewport(edition, 1280, 800);
            assert_eq!(runtime.list_available_apps().len(), 16);

            for &app_id in &CORE_TEN_APPS {
                assert!(is_supported_on_edition(app_id, edition));
                let entry = find_app(app_id).expect("app exists");
                let launch = runtime
                    .launch_app(app_id)
                    .expect("launch succeeds on every edition");
                assert_eq!(launch.app_id, app_id);
                assert_eq!(launch.edition, edition);

                // Verify ElectronAppLifecycle readiness and era-accurate app.getPath
                let app = runtime.get_app(app_id).expect("app lifecycle registered");
                assert!(app.is_ready());
                let home = app.get_path("home").expect("home path");
                let app_data = app.get_path("appData").expect("appData path");
                let user_data = app.get_path("userData").expect("userData path");
                let temp = app.get_path("temp").expect("temp path");
                let desktop = app.get_path("desktop").expect("desktop path");
                let documents = app.get_path("documents").expect("documents path");
                let downloads = app.get_path("downloads").expect("downloads path");
                let exe = app.get_path("exe").expect("exe path");

                assert_eq!(exe, entry.install_path);
                assert!(!temp.is_empty());
                assert!(!desktop.is_empty());
                assert!(!documents.is_empty());
                assert!(!downloads.is_empty());

                match edition {
                    WindowsEdition::Win101
                    | WindowsEdition::Win203
                    | WindowsEdition::Win30
                    | WindowsEdition::Win31 => {
                        assert_eq!(home, r"C:\WINDOWS");
                        assert_eq!(app_data, r"C:\WINDOWS\APPDATA");
                        assert!(user_data.starts_with(r"C:\WINDOWS\APPDATA\"));
                    }
                    WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe => {
                        assert_eq!(home, r"C:\WINDOWS");
                        assert_eq!(app_data, r"C:\WINDOWS\Application Data");
                        assert!(user_data.starts_with(r"C:\WINDOWS\Application Data\"));
                    }
                    WindowsEdition::WinNt4 | WindowsEdition::Win2k | WindowsEdition::WinXp => {
                        assert_eq!(home, r"C:\Documents and Settings\Darcy Reed");
                        assert_eq!(
                            app_data,
                            r"C:\Documents and Settings\Darcy Reed\Application Data"
                        );
                        assert!(user_data.starts_with(
                            r"C:\Documents and Settings\Darcy Reed\Application Data\"
                        ));
                    }
                    WindowsEdition::WinVista
                    | WindowsEdition::Win7
                    | WindowsEdition::Win81
                    | WindowsEdition::Win10
                    | WindowsEdition::Win11 => {
                        assert_eq!(home, r"C:\Users\Darcy Reed");
                        assert_eq!(app_data, r"C:\Users\Darcy Reed\AppData\Roaming");
                        assert!(user_data.starts_with(r"C:\Users\Darcy Reed\AppData\Roaming\"));
                    }
                }

                // Verify BrowserWindow creation and edition chrome adaptation
                let win = runtime
                    .get_window(launch.window_id)
                    .expect("window exists");
                assert_eq!(win.app_id, app_id);
                assert_eq!(win.title, entry.display_name);
                assert!(win.focused);
                assert!(!win.closed);
                assert_eq!(win.chrome_metrics, edition.chrome_metrics());
                assert_eq!(win.web_contents_url, entry.resolved_web_contents_url());
                assert!(win.bounds.width <= 1280);
                assert!(win.bounds.height <= 800 - edition.chrome_metrics().taskbar_height);

                // Verify IpcBus invoke round-trip for this app
                let path_channel = format!("{}:app:getPath", app_id);
                let ipc_home = runtime
                    .ipc_bus_mut()
                    .ipc_renderer_invoke(launch.window_id, &path_channel, "home")
                    .expect("ipc invoke succeeds");
                assert_eq!(ipc_home, home);

                // Verify JSON launch handoff
                let json = runtime
                    .take_pending_launch_json()
                    .expect("pending launch JSON queued");
                assert!(json.contains(&format!("\"appId\":\"{}\"", app_id)));
                assert!(json.contains(&format!("\"edition\":\"{}\"", edition.id())));
                assert!(json.contains(&format!("\"exeName\":\"{}\"", entry.exe_name)));
                if let Some(url) = entry.boot_url {
                    assert!(json.contains(&format!("\"bootUrl\":\"{}\"", url)));
                }
                if let Some(bundle) = entry.vapp_bundle {
                    assert!(json.contains(&format!("\"vappBundle\":\"{}\"", bundle)));
                }
            }

            assert!(runtime.host_launch_queue().is_empty());
        }
    }

    #[test]
    fn browser_window_lifecycle_and_chrome_polyfill_transitions() {
        let mut runtime = ElectronRuntime::with_viewport(WindowsEdition::WinXp, 1024, 768);
        let first = runtime.launch_app("vscode").expect("launch vscode");
        let second = runtime.launch_app("cursor").expect("launch cursor");

        assert!(!runtime.get_window(first.window_id).unwrap().focused);
        assert!(runtime.get_window(second.window_id).unwrap().focused);

        assert!(runtime.focus_window(first.window_id));
        assert!(runtime.get_window(first.window_id).unwrap().focused);
        assert!(!runtime.get_window(second.window_id).unwrap().focused);

        {
            let win = runtime.get_window_mut(first.window_id).unwrap();
            win.open_dev_tools();
            assert!(win.dev_tools_open);
            win.set_menu_bar_visible(false);
            assert!(!win.menu_bar_visible);
            win.maximize(1024, 768);
            assert!(win.maximized);
            assert_eq!(win.bounds, WindowBounds::new(0, 0, 1024, 738));
            let client = win.client_area();
            assert_eq!(client.width, 1024 - 8);
            assert_eq!(client.height, 738 - 30 - 4);
            win.unmaximize();
            assert!(!win.maximized);
            win.minimize();
            assert!(win.minimized);
            assert!(!win.focused);
            win.restore();
            assert!(!win.minimized);
            assert!(win.focused);
            win.close_dev_tools();
            assert!(!win.dev_tools_open);
        }

        assert!(runtime.close_window(first.window_id));
        let vscode_app = runtime.get_app("vscode").unwrap();
        assert!(
            vscode_app
                .lifecycle_events()
                .iter()
                .any(|ev| ev == "window-all-closed")
        );
    }

    #[test]
    fn win101_tiled_window_manager_polyfill_forces_full_work_area() {
        let mut runtime = ElectronRuntime::with_viewport(WindowsEdition::Win101, 640, 480);
        let launch = runtime.launch_app("antigravity").expect("launch on Win 1.01");
        let win = runtime.get_window(launch.window_id).unwrap();
        assert!(win.chrome_metrics.uses_tiled_wm);
        assert!(win.maximized);
        assert_eq!(win.bounds, WindowBounds::new(0, 0, 640, 448));
    }

    #[test]
    fn ipc_bus_full_round_trip_handle_invoke_on_and_web_contents_send() {
        let mut bus = IpcBus::new();
        bus.ipc_main_handle("fs:readText", |path| format!("contents-of:{}", path));
        bus.ipc_main_on("telemetry:event", "main-logger");

        let reply = bus
            .ipc_renderer_invoke(7, "fs:readText", r"C:\Users\Darcy Reed\README.md")
            .expect("invoke reply");
        assert_eq!(reply, r"contents-of:C:\Users\Darcy Reed\README.md");

        let err = bus.ipc_renderer_invoke(7, "unknown:channel", "");
        assert_eq!(
            err,
            Err(IpcError::NoHandlerRegistered("unknown:channel".to_string()))
        );

        let send_seq = bus.ipc_renderer_send(7, "telemetry:event", "{\"boot\":true}");
        assert!(send_seq > 1);
        assert_eq!(bus.main_listeners("telemetry:event"), &["main-logger"]);

        let telemetry_msgs = bus.drain_main_messages(Some("telemetry:event"));
        assert_eq!(telemetry_msgs.len(), 1);
        assert_eq!(telemetry_msgs[0].direction, IpcDirection::RendererToMainSend);
        assert_eq!(telemetry_msgs[0].payload, "{\"boot\":true}");

        let invoke_msgs = bus.drain_main_messages(None);
        assert_eq!(invoke_msgs.len(), 1);
        assert_eq!(
            invoke_msgs[0].direction,
            IpcDirection::RendererToMainInvoke
        );

        bus.web_contents_send(7, "theme:changed", "aero-glass");
        assert_eq!(bus.pending_renderer_count(7), 1);
        let renderer_msgs = bus.drain_renderer_messages(7);
        assert_eq!(renderer_msgs.len(), 1);
        assert_eq!(renderer_msgs[0].channel, "theme:changed");
        assert_eq!(renderer_msgs[0].payload, "aero-glass");
        assert_eq!(renderer_msgs[0].direction, IpcDirection::MainToRendererSend);
        assert_eq!(bus.pending_renderer_count(7), 0);
    }

    #[test]
    fn host_launch_queue_direct_enqueue_and_alias_lookup() {
        let mut queue = HostLaunchQueue::new();
        let seq1 = queue
            .enqueue_host_launch("code", WindowsEdition::Win11)
            .expect("alias 'code' resolves to vscode");
        let seq2 = queue
            .enqueue_host_launch("minecraft", WindowsEdition::Win95)
            .expect("alias 'minecraft' resolves to prism-launcher");
        assert_eq!(seq1, 1);
        assert_eq!(seq2, 2);
        assert_eq!(queue.pending_count(), 2);

        let json1 = queue.take_pending_launch_json().unwrap();
        assert!(json1.contains("\"appId\":\"vscode\""));
        assert!(json1.contains("\"edition\":\"win11\""));
        assert!(json1.contains("\"compatShim\":\"win11-dcomp-mica-electron-host\""));
        assert!(json1.contains(r#""installPath":"C:\\Program Files\\Microsoft VS Code\\Code.exe""#));

        let json2 = queue.take_pending_launch_json().unwrap();
        assert!(json2.contains("\"appId\":\"prism-launcher\""));
        assert!(json2.contains("\"edition\":\"win95\""));
        assert!(json2.contains("\"kind\":\"minecraft-launcher\""));
        assert!(queue.take_pending_launch_json().is_none());

        assert_eq!(
            queue.enqueue_host_launch("nonexistent-app", WindowsEdition::Win10),
            Err(RuntimeError::UnknownApp("nonexistent-app".to_string()))
        );
    }
}
