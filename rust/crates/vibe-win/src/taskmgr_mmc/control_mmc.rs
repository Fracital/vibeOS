//! Clean-room 1:1 Rust implementation of Windows Control Panel (`control.exe`
//! and `CPlApplet` host) and Microsoft Management Console (`mmc.exe` snap-ins).
//!
//! Includes authentic `.cpl` applets (`desk.cpl`, `sysdm.cpl`, `appwiz.cpl`,
//! `ncpa.cpl`, `mmsys.cpl`, `timedate.cpl`, `main.cpl`, `intl.cpl`), canonical
//! `/name Microsoft.*` dispatch, and MMC snap-ins (`devmgmt.msc`, `services.msc`,
//! `eventvwr.msc`, `diskmgmt.msc`).

use std::collections::BTreeMap;
use std::fmt;

// ============================================================================
// Control Panel (`control.exe` + `CPlApplet`)
// ============================================================================

/// Win32 `cpl.h` `CPlApplet` message constants.
pub const CPL_INIT: u32 = 1;
pub const CPL_GETCOUNT: u32 = 2;
pub const CPL_INQUIRE: u32 = 3;
pub const CPL_SELECT: u32 = 4;
pub const CPL_DBLCLK: u32 = 5;
pub const CPL_STOP: u32 = 6;
pub const CPL_EXIT: u32 = 7;
pub const CPL_NEWINQUIRE: u32 = 8;
pub const CPL_STARTWPARMSW: u32 = 10;

/// Win32 `CPLINFO` structure returned for `CPL_INQUIRE`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CplInfo {
    pub id_icon: i32,
    pub id_name: i32,
    pub id_info: i32,
    pub l_data: isize,
}

/// Metadata descriptor for an authentic Windows `.cpl` applet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CplAppletDescriptor {
    pub filename: &'static str,
    pub canonical_name: &'static str,
    pub display_name: &'static str,
    pub description: &'static str,
    pub category: &'static str,
    pub cpl_info: CplInfo,
}

/// Authentic Control Panel `.cpl` applet kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum CplAppletKind {
    /// `desk.cpl` (Display / Resolution / Wallpaper / Theme)
    Desk,
    /// `sysdm.cpl` (System Properties / Environment Variables)
    Sysdm,
    /// `appwiz.cpl` (Add/Remove Programs / Programs and Features)
    Appwiz,
    /// `ncpa.cpl` (Network Connections)
    Ncpa,
    /// `mmsys.cpl` (Sound / Playback & Recording Devices)
    Mmsys,
    /// `timedate.cpl` (Date and Time)
    Timedate,
    /// `main.cpl` (Mouse / Pointer Speed)
    Main,
    /// `intl.cpl` (Region and Language)
    Intl,
}

impl CplAppletKind {
    pub const ALL: [Self; 8] = [
        Self::Desk,
        Self::Sysdm,
        Self::Appwiz,
        Self::Ncpa,
        Self::Mmsys,
        Self::Timedate,
        Self::Main,
        Self::Intl,
    ];

    pub const fn descriptor(self) -> CplAppletDescriptor {
        match self {
            Self::Desk => CplAppletDescriptor {
                filename: "desk.cpl",
                canonical_name: "Microsoft.Personalization",
                display_name: "Display",
                description: "Change display resolution, wallpaper, and theme settings",
                category: "Appearance and Personalization",
                cpl_info: CplInfo {
                    id_icon: 100,
                    id_name: 101,
                    id_info: 102,
                    l_data: 0,
                },
            },
            Self::Sysdm => CplAppletDescriptor {
                filename: "sysdm.cpl",
                canonical_name: "Microsoft.System",
                display_name: "System",
                description: "View system information, computer name, and environment variables",
                category: "System and Security",
                cpl_info: CplInfo {
                    id_icon: 200,
                    id_name: 201,
                    id_info: 202,
                    l_data: 0,
                },
            },
            Self::Appwiz => CplAppletDescriptor {
                filename: "appwiz.cpl",
                canonical_name: "Microsoft.ProgramsAndFeatures",
                display_name: "Programs and Features",
                description: "Uninstall or change programs on your computer",
                category: "Programs",
                cpl_info: CplInfo {
                    id_icon: 300,
                    id_name: 301,
                    id_info: 302,
                    l_data: 0,
                },
            },
            Self::Ncpa => CplAppletDescriptor {
                filename: "ncpa.cpl",
                canonical_name: "Microsoft.NetworkConnections",
                display_name: "Network Connections",
                description: "Configure network adapters and TCP/IPv4 settings",
                category: "Network and Internet",
                cpl_info: CplInfo {
                    id_icon: 400,
                    id_name: 401,
                    id_info: 402,
                    l_data: 0,
                },
            },
            Self::Mmsys => CplAppletDescriptor {
                filename: "mmsys.cpl",
                canonical_name: "Microsoft.Sound",
                display_name: "Sound",
                description: "Configure playback devices, recording devices, and sound schemes",
                category: "Hardware and Sound",
                cpl_info: CplInfo {
                    id_icon: 500,
                    id_name: 501,
                    id_info: 502,
                    l_data: 0,
                },
            },
            Self::Timedate => CplAppletDescriptor {
                filename: "timedate.cpl",
                canonical_name: "Microsoft.DateAndTime",
                display_name: "Date and Time",
                description: "Set date, time, time zone, and Internet time synchronization",
                category: "Clock and Region",
                cpl_info: CplInfo {
                    id_icon: 600,
                    id_name: 601,
                    id_info: 602,
                    l_data: 0,
                },
            },
            Self::Main => CplAppletDescriptor {
                filename: "main.cpl",
                canonical_name: "Microsoft.Mouse",
                display_name: "Mouse",
                description: "Customize mouse buttons, pointers, and motion speed",
                category: "Hardware and Sound",
                cpl_info: CplInfo {
                    id_icon: 700,
                    id_name: 701,
                    id_info: 702,
                    l_data: 0,
                },
            },
            Self::Intl => CplAppletDescriptor {
                filename: "intl.cpl",
                canonical_name: "Microsoft.RegionAndLanguage",
                display_name: "Region",
                description: "Change display formats for dates, times, currency, and keyboards",
                category: "Clock and Region",
                cpl_info: CplInfo {
                    id_icon: 800,
                    id_name: 801,
                    id_info: 802,
                    l_data: 0,
                },
            },
        }
    }

    /// Resolves a `.cpl` filename, canonical name (`Microsoft.*`), or legacy `control.exe` alias.
    pub fn resolve(token: &str) -> Option<Self> {
        let lower = token
            .trim()
            .trim_matches('"')
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        let base = lower.split(',').next().unwrap_or(&lower);
        match base {
            "desk.cpl" | "microsoft.personalization" | "microsoft.display" | "color"
            | "desktop" => Some(Self::Desk),
            "sysdm.cpl" | "microsoft.system" | "system" => Some(Self::Sysdm),
            "appwiz.cpl" | "microsoft.programs" | "microsoft.programsandfeatures"
            | "programs" => Some(Self::Appwiz),
            "ncpa.cpl" | "microsoft.networkconnections" | "microsoft.networkandsharingcenter"
            | "netconnections" => Some(Self::Ncpa),
            "mmsys.cpl" | "microsoft.sound" | "sound" => Some(Self::Mmsys),
            "timedate.cpl" | "microsoft.dateandtime" | "date/time" => Some(Self::Timedate),
            "main.cpl" | "microsoft.mouse" | "mouse" => Some(Self::Main),
            "intl.cpl" | "microsoft.regionandlanguage" | "international" => Some(Self::Intl),
            _ => None,
        }
    }
}

/// Logged `CPlApplet` message invocation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CplMessageEvent {
    pub applet: CplAppletKind,
    pub message: u32,
    pub lparam1: isize,
    pub lparam2: String,
    pub return_code: isize,
}

/// Result of launching a Control Panel applet via `control.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CplLaunchResult {
    pub applet: CplAppletKind,
    pub page_index: u32,
    pub page_param: Option<String>,
    pub info: CplInfo,
    pub messages_dispatched: Vec<u32>,
}

/// Wallpaper fitting mode for `desk.cpl`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WallpaperStyle {
    Center,
    Tile,
    Stretch,
    Fit,
    Fill,
}

/// `desk.cpl` Display / Personalization settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplaySettings {
    pub width: u32,
    pub height: u32,
    pub bits_per_pixel: u32,
    pub refresh_rate_hz: u32,
    pub dpi_scale_percent: u32,
    pub wallpaper_path: String,
    pub wallpaper_style: WallpaperStyle,
    pub theme_name: String,
}

/// `sysdm.cpl` System Properties and Environment Variables.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemProperties {
    pub computer_name: String,
    pub workgroup: String,
    pub system_env: BTreeMap<String, String>,
    pub user_env: BTreeMap<String, String>,
    pub pagefile_mb: u32,
}

/// Installed program record managed by `appwiz.cpl`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstalledProgram {
    pub name: String,
    pub publisher: String,
    pub version: String,
    pub install_date: String,
    pub size_kb: u64,
    pub uninstall_string: String,
}

/// Network adapter configuration managed by `ncpa.cpl`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkAdapter {
    pub name: String,
    pub description: String,
    pub mac_address: String,
    pub dhcp_enabled: bool,
    pub ipv4_address: String,
    pub subnet_mask: String,
    pub default_gateway: String,
    pub dns_servers: Vec<String>,
    pub enabled: bool,
    pub connected: bool,
    pub link_speed_mbps: u32,
}

/// Audio endpoint device managed by `mmsys.cpl`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
    pub is_recording: bool,
    pub volume_percent: u8,
    pub muted: bool,
    pub ready: bool,
}

/// `mmsys.cpl` Sound settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioSettings {
    pub devices: Vec<AudioDevice>,
    pub default_playback_id: String,
    pub default_recording_id: String,
    pub sound_scheme: String,
}

/// `timedate.cpl` Date and Time settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DateTimeSettings {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
    pub timezone_name: String,
    pub utc_offset_minutes: i32,
    pub daylight_saving_enabled: bool,
    pub ntp_server: String,
    pub auto_sync: bool,
}

/// `main.cpl` Mouse settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MouseSettings {
    /// 1..=20 (Windows default is 10).
    pub pointer_speed: u8,
    pub enhance_pointer_precision: bool,
    pub swap_primary_buttons: bool,
    pub double_click_speed_ms: u32,
    pub wheel_scroll_lines: u32,
    pub pointer_scheme: String,
}

/// `intl.cpl` Region and Language settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegionSettings {
    pub locale: String,
    pub short_date_format: String,
    pub long_date_format: String,
    pub time_format: String,
    pub currency_symbol: String,
    pub keyboard_layouts: Vec<String>,
    pub active_keyboard_layout: String,
}

/// Errors returned by `ControlPanelHost`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlError {
    UnknownApplet(String),
    InvalidCommand(String),
    ProgramNotFound(String),
    AdapterNotFound(String),
    AudioDeviceNotFound(String),
    InvalidSetting(String),
}

impl fmt::Display for ControlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownApplet(a) => write!(f, "unknown control panel applet '{a}'"),
            Self::InvalidCommand(c) => write!(f, "invalid control.exe command '{c}'"),
            Self::ProgramNotFound(p) => write!(f, "installed program '{p}' not found"),
            Self::AdapterNotFound(a) => write!(f, "network adapter '{a}' not found"),
            Self::AudioDeviceNotFound(d) => write!(f, "audio device '{d}' not found"),
            Self::InvalidSetting(s) => write!(f, "invalid control panel setting: {s}"),
        }
    }
}

/// Windows Control Panel host (`control.exe`) with full `CPlApplet` message dispatch.
#[derive(Debug, Clone)]
pub struct ControlPanelHost {
    pub display: DisplaySettings,
    pub system: SystemProperties,
    pub programs: Vec<InstalledProgram>,
    pub adapters: Vec<NetworkAdapter>,
    pub audio: AudioSettings,
    pub date_time: DateTimeSettings,
    pub mouse: MouseSettings,
    pub region: RegionSettings,
    pub active_applet: Option<CplAppletKind>,
    pub dispatch_log: Vec<CplMessageEvent>,
}

impl Default for ControlPanelHost {
    fn default() -> Self {
        Self::new()
    }
}

impl ControlPanelHost {
    /// Creates a `ControlPanelHost` pre-populated with authentic Windows defaults.
    pub fn new() -> Self {
        let mut system_env = BTreeMap::new();
        system_env.insert("OS".to_string(), "Windows_NT".to_string());
        system_env.insert("SystemRoot".to_string(), r"C:\Windows".to_string());
        system_env.insert("ComSpec".to_string(), r"C:\Windows\system32\cmd.exe".to_string());
        system_env.insert(
            "Path".to_string(),
            r"C:\Windows\system32;C:\Windows;C:\Windows\System32\Wbem".to_string(),
        );

        let mut user_env = BTreeMap::new();
        user_env.insert("TEMP".to_string(), r"C:\Users\User\AppData\Local\Temp".to_string());
        user_env.insert("TMP".to_string(), r"C:\Users\User\AppData\Local\Temp".to_string());

        Self {
            display: DisplaySettings {
                width: 1920,
                height: 1080,
                bits_per_pixel: 32,
                refresh_rate_hz: 60,
                dpi_scale_percent: 100,
                wallpaper_path: r"C:\Windows\Web\Wallpaper\Windows\img0.jpg".to_string(),
                wallpaper_style: WallpaperStyle::Fill,
                theme_name: "Windows".to_string(),
            },
            system: SystemProperties {
                computer_name: "DESKTOP-VIBEOS".to_string(),
                workgroup: "WORKGROUP".to_string(),
                system_env,
                user_env,
                pagefile_mb: 2048,
            },
            programs: vec![
                InstalledProgram {
                    name: "Microsoft Edge".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    version: "120.0.2210.91".to_string(),
                    install_date: "20260115".to_string(),
                    size_kb: 412_000,
                    uninstall_string: r"C:\Program Files (x86)\Microsoft\Edge\Application\setup.exe --uninstall".to_string(),
                },
                InstalledProgram {
                    name: "Microsoft Visual C++ 2015-2022 Redistributable (x64)".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    version: "14.38.33135".to_string(),
                    install_date: "20260115".to_string(),
                    size_kb: 24_800,
                    uninstall_string: r"MsiExec.exe /X{VC-REDIST-X64}".to_string(),
                },
            ],
            adapters: vec![NetworkAdapter {
                name: "Ethernet".to_string(),
                description: "Intel(R) PRO/1000 MT Network Connection".to_string(),
                mac_address: "52-54-00-12-34-56".to_string(),
                dhcp_enabled: true,
                ipv4_address: "10.0.2.15".to_string(),
                subnet_mask: "255.255.255.0".to_string(),
                default_gateway: "10.0.2.2".to_string(),
                dns_servers: vec!["10.0.2.3".to_string()],
                enabled: true,
                connected: true,
                link_speed_mbps: 1000,
            }],
            audio: AudioSettings {
                devices: vec![
                    AudioDevice {
                        id: "playback-0".to_string(),
                        name: "Speakers (High Definition Audio Device)".to_string(),
                        is_recording: false,
                        volume_percent: 75,
                        muted: false,
                        ready: true,
                    },
                    AudioDevice {
                        id: "capture-0".to_string(),
                        name: "Microphone (High Definition Audio Device)".to_string(),
                        is_recording: true,
                        volume_percent: 80,
                        muted: false,
                        ready: true,
                    },
                ],
                default_playback_id: "playback-0".to_string(),
                default_recording_id: "capture-0".to_string(),
                sound_scheme: "Windows Default".to_string(),
            },
            date_time: DateTimeSettings {
                year: 2026,
                month: 12,
                day: 12,
                hour: 12,
                minute: 0,
                second: 0,
                timezone_name: "UTC".to_string(),
                utc_offset_minutes: 0,
                daylight_saving_enabled: false,
                ntp_server: "time.windows.com".to_string(),
                auto_sync: true,
            },
            mouse: MouseSettings {
                pointer_speed: 10,
                enhance_pointer_precision: true,
                swap_primary_buttons: false,
                double_click_speed_ms: 500,
                wheel_scroll_lines: 3,
                pointer_scheme: "Windows Default (system scheme)".to_string(),
            },
            region: RegionSettings {
                locale: "en-US".to_string(),
                short_date_format: "M/d/yyyy".to_string(),
                long_date_format: "dddd, MMMM d, yyyy".to_string(),
                time_format: "h:mm:ss tt".to_string(),
                currency_symbol: "$".to_string(),
                keyboard_layouts: vec!["00000409".to_string()],
                active_keyboard_layout: "00000409".to_string(),
            },
            active_applet: None,
            dispatch_log: Vec::new(),
        }
    }

    /// Lists all registered authentic `.cpl` applets.
    pub fn list_applets(&self) -> Vec<CplAppletDescriptor> {
        CplAppletKind::ALL.iter().map(|k| k.descriptor()).collect()
    }

    /// Low-level `CPlApplet(hwndCPl, uMsg, lParam1, lParam2)` dispatcher.
    pub fn send_cpl_message(
        &mut self,
        applet: CplAppletKind,
        message: u32,
        lparam1: isize,
        lparam2: &str,
    ) -> isize {
        let ret = match message {
            CPL_INIT => 1,      // Non-zero indicates initialization succeeded.
            CPL_GETCOUNT => 1,  // Each built-in .cpl exposes 1 dialog applet.
            CPL_INQUIRE | CPL_NEWINQUIRE => 0,
            CPL_SELECT => 0,
            CPL_DBLCLK | CPL_STARTWPARMSW => {
                self.active_applet = Some(applet);
                0
            }
            CPL_STOP => 0,
            CPL_EXIT => {
                if self.active_applet == Some(applet) {
                    self.active_applet = None;
                }
                0
            }
            _ => 0,
        };
        self.dispatch_log.push(CplMessageEvent {
            applet,
            message,
            lparam1,
            lparam2: lparam2.to_string(),
            return_code: ret,
        });
        ret
    }

    /// Parses and runs a `control.exe` command line:
    /// - `control desk.cpl`
    /// - `control sysdm.cpl,,3`
    /// - `control /name Microsoft.Personalization`
    /// - `control /name Microsoft.ProgramsAndFeatures /page ...`
    pub fn launch_command(&mut self, cmdline: &str) -> Result<CplLaunchResult, ControlError> {
        let tokens: Vec<&str> = cmdline.split_whitespace().collect();
        if tokens.is_empty() {
            return Err(ControlError::InvalidCommand(cmdline.to_string()));
        }

        let mut idx = 0usize;
        if tokens[0].eq_ignore_ascii_case("control")
            || tokens[0].eq_ignore_ascii_case("control.exe")
        {
            idx = 1;
        }
        if idx >= tokens.len() {
            return Err(ControlError::InvalidCommand(cmdline.to_string()));
        }

        let mut page_index = 0u32;
        let mut page_param: Option<String> = None;

        let applet = if tokens[idx].eq_ignore_ascii_case("/name") {
            let canonical = tokens
                .get(idx + 1)
                .ok_or_else(|| ControlError::InvalidCommand(cmdline.to_string()))?;
            let resolved = CplAppletKind::resolve(canonical)
                .ok_or_else(|| ControlError::UnknownApplet((*canonical).to_string()))?;
            if let Some(flag) = tokens.get(idx + 2)
                && flag.eq_ignore_ascii_case("/page")
                && let Some(p) = tokens.get(idx + 3)
            {
                if let Ok(n) = p.parse::<u32>() {
                    page_index = n;
                }
                page_param = Some((*p).to_string());
            }
            resolved
        } else {
            let spec = tokens[idx];
            let mut parts = spec.split(',');
            let target = parts.next().unwrap_or("");
            let _applet_idx = parts.next();
            if let Some(pg) = parts.next()
                && !pg.is_empty()
            {
                if let Ok(n) = pg.parse::<u32>() {
                    page_index = n;
                }
                page_param = Some(pg.to_string());
            }
            CplAppletKind::resolve(target)
                .ok_or_else(|| ControlError::UnknownApplet(target.to_string()))?
        };

        let mut dispatched = Vec::new();
        let init_ret = self.send_cpl_message(applet, CPL_INIT, 0, "");
        dispatched.push(CPL_INIT);
        if init_ret == 0 {
            return Err(ControlError::InvalidSetting("CPL_INIT failed".to_string()));
        }

        let _count = self.send_cpl_message(applet, CPL_GETCOUNT, 0, "");
        dispatched.push(CPL_GETCOUNT);

        let _inq = self.send_cpl_message(applet, CPL_INQUIRE, 0, "");
        dispatched.push(CPL_INQUIRE);

        if let Some(ref param) = page_param {
            self.send_cpl_message(applet, CPL_STARTWPARMSW, 0, param);
            dispatched.push(CPL_STARTWPARMSW);
        } else {
            self.send_cpl_message(applet, CPL_DBLCLK, 0, "");
            dispatched.push(CPL_DBLCLK);
        }

        self.send_cpl_message(applet, CPL_STOP, 0, "");
        dispatched.push(CPL_STOP);
        self.send_cpl_message(applet, CPL_EXIT, 0, "");
        dispatched.push(CPL_EXIT);

        Ok(CplLaunchResult {
            applet,
            page_index,
            page_param,
            info: applet.descriptor().cpl_info,
            messages_dispatched: dispatched,
        })
    }

    // --- Applet mutation helpers ---

    /// Updates resolution in `desk.cpl`.
    pub fn set_display_resolution(&mut self, width: u32, height: u32) -> Result<(), ControlError> {
        if width < 640 || height < 480 {
            return Err(ControlError::InvalidSetting(
                "resolution must be at least 640x480".to_string(),
            ));
        }
        self.display.width = width;
        self.display.height = height;
        Ok(())
    }

    /// Sets a system or user environment variable in `sysdm.cpl`.
    pub fn set_env_var(&mut self, system_scope: bool, name: &str, value: &str) {
        let map = if system_scope {
            &mut self.system.system_env
        } else {
            &mut self.system.user_env
        };
        map.insert(name.to_string(), value.to_string());
    }

    /// Uninstalls a program in `appwiz.cpl`.
    pub fn uninstall_program(&mut self, name: &str) -> Result<InstalledProgram, ControlError> {
        let pos = self
            .programs
            .iter()
            .position(|p| p.name.eq_ignore_ascii_case(name))
            .ok_or_else(|| ControlError::ProgramNotFound(name.to_string()))?;
        Ok(self.programs.remove(pos))
    }

    /// Configures static IPv4 or DHCP on an adapter in `ncpa.cpl`.
    pub fn configure_adapter_ipv4(
        &mut self,
        adapter_name: &str,
        dhcp: bool,
        ip: &str,
        mask: &str,
        gateway: &str,
    ) -> Result<(), ControlError> {
        let adapter = self
            .adapters
            .iter_mut()
            .find(|a| a.name.eq_ignore_ascii_case(adapter_name))
            .ok_or_else(|| ControlError::AdapterNotFound(adapter_name.to_string()))?;
        adapter.dhcp_enabled = dhcp;
        adapter.ipv4_address = ip.to_string();
        adapter.subnet_mask = mask.to_string();
        adapter.default_gateway = gateway.to_string();
        Ok(())
    }

    /// Adjusts volume/mute on an audio device in `mmsys.cpl`.
    pub fn set_audio_volume(
        &mut self,
        device_id: &str,
        volume_percent: u8,
        muted: bool,
    ) -> Result<(), ControlError> {
        let dev = self
            .audio
            .devices
            .iter_mut()
            .find(|d| d.id == device_id)
            .ok_or_else(|| ControlError::AudioDeviceNotFound(device_id.to_string()))?;
        dev.volume_percent = volume_percent.min(100);
        dev.muted = muted;
        Ok(())
    }

    /// Updates pointer speed (1..=20) in `main.cpl`.
    pub fn set_mouse_pointer_speed(&mut self, speed: u8) -> Result<(), ControlError> {
        if !(1..=20).contains(&speed) {
            return Err(ControlError::InvalidSetting(
                "pointer speed must be between 1 and 20".to_string(),
            ));
        }
        self.mouse.pointer_speed = speed;
        Ok(())
    }
}

// ============================================================================
// Microsoft Management Console (`mmc.exe` + `.msc` snap-ins)
// ============================================================================

/// Authentic MMC `.msc` snap-in types.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum MmcSnapInKind {
    /// `devmgmt.msc` (Device Manager)
    DevMgmt,
    /// `services.msc` (Services / Service Control Manager)
    Services,
    /// `eventvwr.msc` (Event Viewer)
    EventVwr,
    /// `diskmgmt.msc` (Disk Management)
    DiskMgmt,
}

impl MmcSnapInKind {
    pub const fn msc_filename(self) -> &'static str {
        match self {
            Self::DevMgmt => "devmgmt.msc",
            Self::Services => "services.msc",
            Self::EventVwr => "eventvwr.msc",
            Self::DiskMgmt => "diskmgmt.msc",
        }
    }

    pub const fn title(self) -> &'static str {
        match self {
            Self::DevMgmt => "Device Manager",
            Self::Services => "Services",
            Self::EventVwr => "Event Viewer",
            Self::DiskMgmt => "Disk Management",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        let lower = name
            .trim()
            .trim_matches('"')
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        match lower.as_str() {
            "devmgmt.msc" | "devmgmt" => Some(Self::DevMgmt),
            "services.msc" | "services" => Some(Self::Services),
            "eventvwr.msc" | "eventvwr" => Some(Self::EventVwr),
            "diskmgmt.msc" | "diskmgmt" => Some(Self::DiskMgmt),
            _ => None,
        }
    }
}

/// Active MMC console window session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MmcConsoleSession {
    pub session_id: u32,
    pub snap_in: MmcSnapInKind,
    pub title: String,
}

/// Device status in `devmgmt.msc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceStatus {
    Working,
    Disabled,
    ProblemCode(u32),
}

/// Hardware device node in `devmgmt.msc`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceNode {
    pub instance_id: String,
    pub friendly_name: String,
    pub device_class: String,
    pub manufacturer: String,
    pub driver_version: String,
    pub driver_provider: String,
    pub status: DeviceStatus,
    pub parent_instance_id: Option<String>,
}

/// Device Manager snap-in (`devmgmt.msc`).
#[derive(Debug, Clone)]
pub struct DeviceManagerState {
    pub computer_name: String,
    pub devices: BTreeMap<String, DeviceNode>,
    pub hardware_scan_count: u32,
}

impl DeviceManagerState {
    pub fn new(computer_name: &str) -> Self {
        let mut devices = BTreeMap::new();
        let seeds = [
            (
                r"ROOT\ACPI_HAL\0000",
                "ACPI x64-based PC",
                "Computer",
                "(Standard computers)",
                "10.0.19041.1",
                "Microsoft",
                None,
            ),
            (
                r"PCI\VEN_1234&DEV_1111&SUBSYS_11001AF4&REV_02\3&13C0B0C5&0&10",
                "Microsoft Basic Display Adapter",
                "Display adapters",
                "(Standard display types)",
                "10.0.19041.3636",
                "Microsoft",
                Some(r"ROOT\ACPI_HAL\0000"),
            ),
            (
                r"PCI\VEN_8086&DEV_100E&SUBSYS_001E8086&REV_03\3&13C0B0C5&0&18",
                "Intel(R) PRO/1000 MT Network Connection",
                "Network adapters",
                "Intel",
                "12.18.9.11",
                "Intel",
                Some(r"ROOT\ACPI_HAL\0000"),
            ),
            (
                r"IDE\DISKQEMU_HARDDISK___________________________2.5+____\4&1A2B3C&0&0.0.0",
                "QEMU HARDDISK ATA Device",
                "Disk drives",
                "(Standard disk drives)",
                "10.0.19041.1",
                "Microsoft",
                Some(r"ROOT\ACPI_HAL\0000"),
            ),
            (
                r"HDAUDIO\FUNC_01&VEN_1AF4&DEV_0022&SUBSYS_1AF41100&REV_1001\4&29A1B2&0&0001",
                "High Definition Audio Device",
                "Sound, video and game controllers",
                "Microsoft",
                "10.0.19041.1",
                "Microsoft",
                Some(r"ROOT\ACPI_HAL\0000"),
            ),
            (
                r"ACPI\PNP0303\4&21F034A&0",
                "Standard PS/2 Keyboard",
                "Keyboards",
                "(Standard keyboards)",
                "10.0.19041.1",
                "Microsoft",
                Some(r"ROOT\ACPI_HAL\0000"),
            ),
        ];

        for (id, name, class, mfg, ver, prov, parent) in seeds {
            devices.insert(
                id.to_string(),
                DeviceNode {
                    instance_id: id.to_string(),
                    friendly_name: name.to_string(),
                    device_class: class.to_string(),
                    manufacturer: mfg.to_string(),
                    driver_version: ver.to_string(),
                    driver_provider: prov.to_string(),
                    status: DeviceStatus::Working,
                    parent_instance_id: parent.map(str::to_string),
                },
            );
        }

        Self {
            computer_name: computer_name.to_string(),
            devices,
            hardware_scan_count: 0,
        }
    }

    pub fn list_classes(&self) -> Vec<String> {
        let mut classes: Vec<String> = self
            .devices
            .values()
            .map(|d| d.device_class.clone())
            .collect();
        classes.sort();
        classes.dedup();
        classes
    }

    pub fn devices_in_class(&self, class: &str) -> Vec<&DeviceNode> {
        self.devices
            .values()
            .filter(|d| d.device_class.eq_ignore_ascii_case(class))
            .collect()
    }

    pub fn disable_device(&mut self, instance_id: &str) -> Result<(), MmcError> {
        let dev = self
            .devices
            .get_mut(instance_id)
            .ok_or_else(|| MmcError::DeviceNotFound(instance_id.to_string()))?;
        dev.status = DeviceStatus::Disabled;
        Ok(())
    }

    pub fn enable_device(&mut self, instance_id: &str) -> Result<(), MmcError> {
        let dev = self
            .devices
            .get_mut(instance_id)
            .ok_or_else(|| MmcError::DeviceNotFound(instance_id.to_string()))?;
        dev.status = DeviceStatus::Working;
        Ok(())
    }

    pub fn update_driver(
        &mut self,
        instance_id: &str,
        provider: &str,
        version: &str,
    ) -> Result<(), MmcError> {
        let dev = self
            .devices
            .get_mut(instance_id)
            .ok_or_else(|| MmcError::DeviceNotFound(instance_id.to_string()))?;
        dev.driver_provider = provider.to_string();
        dev.driver_version = version.to_string();
        if matches!(dev.status, DeviceStatus::ProblemCode(_)) {
            dev.status = DeviceStatus::Working;
        }
        Ok(())
    }

    pub fn scan_for_hardware_changes(&mut self) -> u32 {
        self.hardware_scan_count += 1;
        self.hardware_scan_count
    }
}

/// Service status in `services.msc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScmStatus {
    Stopped,
    Running,
    Paused,
}

/// Service startup type in `services.msc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScmStartType {
    Automatic,
    AutomaticDelayed,
    Manual,
    Disabled,
}

/// Service Control Manager record for `services.msc`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScmServiceRecord {
    pub service_name: String,
    pub display_name: String,
    pub description: String,
    pub status: ScmStatus,
    pub start_type: ScmStartType,
    pub log_on_as: String,
    pub binary_path: String,
    pub dependencies: Vec<String>,
    pub pid: Option<u32>,
}

/// Services snap-in (`services.msc`).
#[derive(Debug, Clone)]
pub struct ServicesSnapInState {
    pub services: BTreeMap<String, ScmServiceRecord>,
    next_pid: u32,
}

impl Default for ServicesSnapInState {
    fn default() -> Self {
        Self::new()
    }
}

impl ServicesSnapInState {
    pub fn new() -> Self {
        let mut services = BTreeMap::new();
        let seeds = [
            (
                "RpcSs",
                "Remote Procedure Call (RPC)",
                "Provides the endpoint mapper and COM Service Control Manager.",
                ScmStatus::Running,
                ScmStartType::Automatic,
                "NT AUTHORITY\\NetworkService",
                r"C:\Windows\system32\svchost.exe -k rpcss",
                vec![],
                Some(712),
            ),
            (
                "EventLog",
                "Windows Event Log",
                "Manages events and event logs.",
                ScmStatus::Running,
                ScmStartType::Automatic,
                "NT AUTHORITY\\LocalService",
                r"C:\Windows\System32\svchost.exe -k LocalServiceNetworkRestricted",
                vec!["RpcSs"],
                Some(712),
            ),
            (
                "Spooler",
                "Print Spooler",
                "Loads files to memory for later printing.",
                ScmStatus::Running,
                ScmStartType::Automatic,
                "Local System",
                r"C:\Windows\System32\spoolsv.exe",
                vec!["RpcSs"],
                Some(1204),
            ),
            (
                "W32Time",
                "Windows Time",
                "Maintains date and time synchronization on all clients and servers.",
                ScmStatus::Stopped,
                ScmStartType::Manual,
                "NT AUTHORITY\\LocalService",
                r"C:\Windows\system32\svchost.exe -k LocalService",
                vec![],
                None,
            ),
        ];

        for (name, disp, desc, status, start, logon, bin, deps, pid) in seeds {
            services.insert(
                name.to_string(),
                ScmServiceRecord {
                    service_name: name.to_string(),
                    display_name: disp.to_string(),
                    description: desc.to_string(),
                    status,
                    start_type: start,
                    log_on_as: logon.to_string(),
                    binary_path: bin.to_string(),
                    dependencies: deps.into_iter().map(str::to_string).collect(),
                    pid,
                },
            );
        }

        Self {
            services,
            next_pid: 3000,
        }
    }

    /// Starts a service after verifying it is not disabled and starting any stopped dependencies.
    pub fn start_service(&mut self, name: &str) -> Result<(), MmcError> {
        let deps = {
            let svc = self
                .services
                .get(name)
                .ok_or_else(|| MmcError::ServiceNotFound(name.to_string()))?;
            if svc.start_type == ScmStartType::Disabled {
                return Err(MmcError::ServiceDisabled(name.to_string()));
            }
            if svc.status == ScmStatus::Running {
                return Ok(());
            }
            svc.dependencies.clone()
        };

        for dep in deps {
            if let Some(dep_svc) = self.services.get(&dep)
                && dep_svc.status != ScmStatus::Running
            {
                self.start_service(&dep)?;
            }
        }

        let pid = self.next_pid;
        self.next_pid += 4;
        let svc = self
            .services
            .get_mut(name)
            .ok_or_else(|| MmcError::ServiceNotFound(name.to_string()))?;
        svc.status = ScmStatus::Running;
        svc.pid = Some(pid);
        Ok(())
    }

    /// Stops a service; fails if running services depend on it unless `force` is true.
    pub fn stop_service(&mut self, name: &str, force: bool) -> Result<(), MmcError> {
        if !self.services.contains_key(name) {
            return Err(MmcError::ServiceNotFound(name.to_string()));
        }
        let dependents: Vec<String> = self
            .services
            .values()
            .filter(|s| {
                s.status != ScmStatus::Stopped
                    && s.dependencies.iter().any(|d| d.eq_ignore_ascii_case(name))
            })
            .map(|s| s.service_name.clone())
            .collect();

        if !dependents.is_empty() && !force {
            return Err(MmcError::ServiceHasDependents {
                service: name.to_string(),
                dependents,
            });
        }
        if force {
            for dep in dependents {
                if let Some(s) = self.services.get_mut(&dep) {
                    s.status = ScmStatus::Stopped;
                    s.pid = None;
                }
            }
        }
        let svc = self
            .services
            .get_mut(name)
            .ok_or_else(|| MmcError::ServiceNotFound(name.to_string()))?;
        svc.status = ScmStatus::Stopped;
        svc.pid = None;
        Ok(())
    }

    pub fn pause_service(&mut self, name: &str) -> Result<(), MmcError> {
        let svc = self
            .services
            .get_mut(name)
            .ok_or_else(|| MmcError::ServiceNotFound(name.to_string()))?;
        if svc.status != ScmStatus::Running {
            return Err(MmcError::InvalidState(format!(
                "service '{name}' is not running"
            )));
        }
        svc.status = ScmStatus::Paused;
        Ok(())
    }

    pub fn resume_service(&mut self, name: &str) -> Result<(), MmcError> {
        let svc = self
            .services
            .get_mut(name)
            .ok_or_else(|| MmcError::ServiceNotFound(name.to_string()))?;
        if svc.status != ScmStatus::Paused {
            return Err(MmcError::InvalidState(format!(
                "service '{name}' is not paused"
            )));
        }
        svc.status = ScmStatus::Running;
        Ok(())
    }

    pub fn set_start_type(&mut self, name: &str, start_type: ScmStartType) -> Result<(), MmcError> {
        let svc = self
            .services
            .get_mut(name)
            .ok_or_else(|| MmcError::ServiceNotFound(name.to_string()))?;
        svc.start_type = start_type;
        Ok(())
    }
}

/// Standard Windows Event Log channel in `eventvwr.msc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum EventLogChannel {
    Application,
    Security,
    System,
    Setup,
}

/// Event severity level in `eventvwr.msc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum EventLevel {
    Information,
    Warning,
    Error,
    Critical,
    AuditSuccess,
    AuditFailure,
}

/// Single Windows Event Log record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventRecord {
    pub record_id: u64,
    pub channel: EventLogChannel,
    pub level: EventLevel,
    pub source: String,
    pub event_id: u32,
    pub timestamp_utc: String,
    pub computer: String,
    pub message: String,
}

/// Query filter for `EventViewerState::query_events`.
#[derive(Debug, Clone, Default)]
pub struct EventQuery {
    pub channel: Option<EventLogChannel>,
    pub level: Option<EventLevel>,
    pub source: Option<String>,
    pub event_id: Option<u32>,
    pub text_contains: Option<String>,
    pub max_results: Option<usize>,
}

/// Event Viewer snap-in (`eventvwr.msc`).
#[derive(Debug, Clone)]
pub struct EventViewerState {
    pub computer_name: String,
    records: Vec<EventRecord>,
    next_record_id: u64,
}

impl EventViewerState {
    pub fn new(computer_name: &str) -> Self {
        let mut ev = Self {
            computer_name: computer_name.to_string(),
            records: Vec::new(),
            next_record_id: 1,
        };
        ev.log_event(
            EventLogChannel::System,
            EventLevel::Information,
            "EventLog",
            6005,
            "2026-12-12T12:00:00Z",
            "The Event log service was started.",
        );
        ev.log_event(
            EventLogChannel::System,
            EventLevel::Information,
            "Service Control Manager",
            7036,
            "2026-12-12T12:00:02Z",
            "The Print Spooler service entered the running state.",
        );
        ev.log_event(
            EventLogChannel::Security,
            EventLevel::AuditSuccess,
            "Microsoft-Windows-Security-Auditing",
            4624,
            "2026-12-12T12:00:05Z",
            "An account was successfully logged on.",
        );
        ev.log_event(
            EventLogChannel::Application,
            EventLevel::Warning,
            "MsiInstaller",
            1004,
            "2026-12-12T12:01:00Z",
            "Detection of product feature failed during request.",
        );
        ev
    }

    pub fn log_event(
        &mut self,
        channel: EventLogChannel,
        level: EventLevel,
        source: &str,
        event_id: u32,
        timestamp_utc: &str,
        message: &str,
    ) -> u64 {
        let id = self.next_record_id;
        self.next_record_id += 1;
        self.records.push(EventRecord {
            record_id: id,
            channel,
            level,
            source: source.to_string(),
            event_id,
            timestamp_utc: timestamp_utc.to_string(),
            computer: self.computer_name.clone(),
            message: message.to_string(),
        });
        id
    }

    /// Queries events matching `filter` (newest first, matching Event Viewer default view).
    pub fn query_events(&self, filter: &EventQuery) -> Vec<&EventRecord> {
        let mut out: Vec<&EventRecord> = self
            .records
            .iter()
            .rev()
            .filter(|rec| {
                if let Some(ch) = filter.channel
                    && rec.channel != ch
                {
                    return false;
                }
                if let Some(lvl) = filter.level
                    && rec.level != lvl
                {
                    return false;
                }
                if let Some(ref src) = filter.source
                    && !rec.source.eq_ignore_ascii_case(src)
                {
                    return false;
                }
                if let Some(eid) = filter.event_id
                    && rec.event_id != eid
                {
                    return false;
                }
                if let Some(ref needle) = filter.text_contains {
                    let n = needle.to_ascii_lowercase();
                    if !rec.message.to_ascii_lowercase().contains(&n)
                        && !rec.source.to_ascii_lowercase().contains(&n)
                    {
                        return false;
                    }
                }
                true
            })
            .collect();
        if let Some(limit) = filter.max_results {
            out.truncate(limit);
        }
        out
    }

    /// Clears a log channel and writes the authentic Windows log-cleared audit record
    /// (Event ID 1102 for Security, Event ID 104 for Application/System/Setup).
    pub fn clear_log(&mut self, channel: EventLogChannel, timestamp_utc: &str) -> u64 {
        self.records.retain(|r| r.channel != channel);
        match channel {
            EventLogChannel::Security => self.log_event(
                EventLogChannel::Security,
                EventLevel::AuditSuccess,
                "Microsoft-Windows-Eventlog",
                1102,
                timestamp_utc,
                "The audit log was cleared.",
            ),
            other => self.log_event(
                other,
                EventLevel::Information,
                "Microsoft-Windows-Eventlog",
                104,
                timestamp_utc,
                "The log file was cleared.",
            ),
        }
    }
}

/// Partition table style in `diskmgmt.msc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PartitionStyle {
    Mbr,
    Gpt,
}

/// Volume file system type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileSystemKind {
    Ntfs,
    Fat32,
    ExFat,
    ReFs,
    Raw,
}

/// Health status of a volume in `diskmgmt.msc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VolumeHealth {
    Healthy,
    AtRisk,
    Failed,
}

/// Volume/partition entry on a physical disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VolumePartition {
    pub volume_id: u32,
    pub drive_letter: Option<char>,
    pub label: String,
    pub file_system: FileSystemKind,
    pub offset_bytes: u64,
    pub size_bytes: u64,
    pub used_bytes: u64,
    pub health: VolumeHealth,
    pub is_system: bool,
    pub is_boot: bool,
}

/// Physical disk managed by `diskmgmt.msc`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PhysicalDisk {
    pub disk_number: u32,
    pub model: String,
    pub partition_style: PartitionStyle,
    pub total_bytes: u64,
    pub online: bool,
    pub volumes: Vec<VolumePartition>,
}

/// Disk Management snap-in (`diskmgmt.msc`).
#[derive(Debug, Clone)]
pub struct DiskManagementState {
    pub disks: BTreeMap<u32, PhysicalDisk>,
    next_volume_id: u32,
}

impl Default for DiskManagementState {
    fn default() -> Self {
        Self::new()
    }
}

impl DiskManagementState {
    pub fn new() -> Self {
        let mut disks = BTreeMap::new();
        let gib = 1024u64 * 1024 * 1024;
        disks.insert(
            0,
            PhysicalDisk {
                disk_number: 0,
                model: "QEMU HARDDISK ATA Device".to_string(),
                partition_style: PartitionStyle::Gpt,
                total_bytes: 128 * gib,
                online: true,
                volumes: vec![
                    VolumePartition {
                        volume_id: 1,
                        drive_letter: None,
                        label: "EFI System Partition".to_string(),
                        file_system: FileSystemKind::Fat32,
                        offset_bytes: 1024 * 1024,
                        size_bytes: 100 * 1024 * 1024,
                        used_bytes: 32 * 1024 * 1024,
                        health: VolumeHealth::Healthy,
                        is_system: true,
                        is_boot: false,
                    },
                    VolumePartition {
                        volume_id: 2,
                        drive_letter: Some('C'),
                        label: "Windows".to_string(),
                        file_system: FileSystemKind::Ntfs,
                        offset_bytes: 101 * 1024 * 1024,
                        size_bytes: 80 * gib,
                        used_bytes: 28 * gib,
                        health: VolumeHealth::Healthy,
                        is_system: false,
                        is_boot: true,
                    },
                ],
            },
        );
        Self {
            disks,
            next_volume_id: 3,
        }
    }

    /// Returns unallocated space in bytes on `disk_number`.
    pub fn unallocated_bytes(&self, disk_number: u32) -> Result<u64, MmcError> {
        let disk = self
            .disks
            .get(&disk_number)
            .ok_or(MmcError::DiskNotFound(disk_number))?;
        let used_span: u64 = disk.volumes.iter().map(|v| v.size_bytes).sum();
        Ok(disk.total_bytes.saturating_sub(used_span))
    }

    fn is_drive_letter_in_use(&self, letter: char) -> bool {
        let upper = letter.to_ascii_uppercase();
        self.disks.values().any(|d| {
            d.volumes
                .iter()
                .any(|v| v.drive_letter == Some(upper))
        })
    }

    /// Creates a new simple volume on `disk_number`.
    pub fn create_volume(
        &mut self,
        disk_number: u32,
        size_bytes: u64,
        drive_letter: Option<char>,
        label: &str,
        file_system: FileSystemKind,
    ) -> Result<u32, MmcError> {
        if size_bytes == 0 {
            return Err(MmcError::InvalidState(
                "volume size must be non-zero".to_string(),
            ));
        }
        let letter = drive_letter.map(|c| c.to_ascii_uppercase());
        if let Some(ch) = letter {
            if !ch.is_ascii_alphabetic() {
                return Err(MmcError::InvalidState(format!(
                    "invalid drive letter '{ch}'"
                )));
            }
            if self.is_drive_letter_in_use(ch) {
                return Err(MmcError::DriveLetterInUse(ch));
            }
        }

        let avail = self.unallocated_bytes(disk_number)?;
        if size_bytes > avail {
            return Err(MmcError::InsufficientDiskSpace {
                requested: size_bytes,
                available: avail,
            });
        }

        let vol_id = self.next_volume_id;
        self.next_volume_id += 1;

        let disk = self
            .disks
            .get_mut(&disk_number)
            .ok_or(MmcError::DiskNotFound(disk_number))?;
        let offset = disk
            .volumes
            .iter()
            .map(|v| v.offset_bytes.saturating_add(v.size_bytes))
            .max()
            .unwrap_or(1024 * 1024);

        disk.volumes.push(VolumePartition {
            volume_id: vol_id,
            drive_letter: letter,
            label: label.to_string(),
            file_system,
            offset_bytes: offset,
            size_bytes,
            used_bytes: 0,
            health: VolumeHealth::Healthy,
            is_system: false,
            is_boot: false,
        });
        Ok(vol_id)
    }

    /// Deletes a volume; protects system and boot volumes.
    pub fn delete_volume(&mut self, volume_id: u32) -> Result<(), MmcError> {
        for disk in self.disks.values_mut() {
            if let Some(pos) = disk.volumes.iter().position(|v| v.volume_id == volume_id) {
                let vol = &disk.volumes[pos];
                if vol.is_system || vol.is_boot {
                    return Err(MmcError::ProtectedVolume(volume_id));
                }
                disk.volumes.remove(pos);
                return Ok(());
            }
        }
        Err(MmcError::VolumeNotFound(volume_id))
    }

    /// Formats a non-system/non-boot volume.
    pub fn format_volume(
        &mut self,
        volume_id: u32,
        file_system: FileSystemKind,
        label: &str,
    ) -> Result<(), MmcError> {
        for disk in self.disks.values_mut() {
            if let Some(vol) = disk.volumes.iter_mut().find(|v| v.volume_id == volume_id) {
                if vol.is_system || vol.is_boot {
                    return Err(MmcError::ProtectedVolume(volume_id));
                }
                vol.file_system = file_system;
                vol.label = label.to_string();
                vol.used_bytes = 0;
                return Ok(());
            }
        }
        Err(MmcError::VolumeNotFound(volume_id))
    }

    /// Assigns or removes a drive letter on a volume.
    pub fn assign_drive_letter(
        &mut self,
        volume_id: u32,
        letter: Option<char>,
    ) -> Result<(), MmcError> {
        let letter = letter.map(|c| c.to_ascii_uppercase());
        if let Some(ch) = letter {
            if !ch.is_ascii_alphabetic() {
                return Err(MmcError::InvalidState(format!(
                    "invalid drive letter '{ch}'"
                )));
            }
            if self.is_drive_letter_in_use(ch) {
                return Err(MmcError::DriveLetterInUse(ch));
            }
        }
        for disk in self.disks.values_mut() {
            if let Some(vol) = disk.volumes.iter_mut().find(|v| v.volume_id == volume_id) {
                if vol.is_boot && letter.is_none() {
                    return Err(MmcError::ProtectedVolume(volume_id));
                }
                vol.drive_letter = letter;
                return Ok(());
            }
        }
        Err(MmcError::VolumeNotFound(volume_id))
    }

    /// Shrinks a volume by `shrink_bytes` (cannot shrink below `used_bytes`).
    pub fn shrink_volume(&mut self, volume_id: u32, shrink_bytes: u64) -> Result<u64, MmcError> {
        for disk in self.disks.values_mut() {
            if let Some(vol) = disk.volumes.iter_mut().find(|v| v.volume_id == volume_id) {
                let min_size = vol.used_bytes.max(16 * 1024 * 1024);
                let new_size = vol.size_bytes.saturating_sub(shrink_bytes);
                if new_size < min_size {
                    return Err(MmcError::InvalidState(
                        "cannot shrink volume below used space".to_string(),
                    ));
                }
                vol.size_bytes = new_size;
                return Ok(new_size);
            }
        }
        Err(MmcError::VolumeNotFound(volume_id))
    }

    /// Extends a volume by `extend_bytes` using unallocated space on its disk.
    pub fn extend_volume(&mut self, volume_id: u32, extend_bytes: u64) -> Result<u64, MmcError> {
        let disk_num = self
            .disks
            .values()
            .find(|d| d.volumes.iter().any(|v| v.volume_id == volume_id))
            .map(|d| d.disk_number)
            .ok_or(MmcError::VolumeNotFound(volume_id))?;

        let avail = self.unallocated_bytes(disk_num)?;
        if extend_bytes > avail {
            return Err(MmcError::InsufficientDiskSpace {
                requested: extend_bytes,
                available: avail,
            });
        }
        let disk = self.disks.get_mut(&disk_num).expect("disk exists");
        let vol = disk
            .volumes
            .iter_mut()
            .find(|v| v.volume_id == volume_id)
            .expect("volume exists");
        vol.size_bytes = vol.size_bytes.saturating_add(extend_bytes);
        Ok(vol.size_bytes)
    }
}

/// Errors returned by `MmcHost` and its snap-ins.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MmcError {
    UnknownSnapIn(String),
    DeviceNotFound(String),
    ServiceNotFound(String),
    ServiceDisabled(String),
    ServiceHasDependents {
        service: String,
        dependents: Vec<String>,
    },
    DiskNotFound(u32),
    VolumeNotFound(u32),
    ProtectedVolume(u32),
    DriveLetterInUse(char),
    InsufficientDiskSpace {
        requested: u64,
        available: u64,
    },
    InvalidState(String),
}

impl fmt::Display for MmcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownSnapIn(s) => write!(f, "unknown MMC snap-in '{s}'"),
            Self::DeviceNotFound(d) => write!(f, "device '{d}' not found"),
            Self::ServiceNotFound(s) => write!(f, "service '{s}' not found"),
            Self::ServiceDisabled(s) => write!(f, "service '{s}' is disabled"),
            Self::ServiceHasDependents {
                service,
                dependents,
            } => write!(
                f,
                "cannot stop '{service}'; running dependent services: {}",
                dependents.join(", ")
            ),
            Self::DiskNotFound(n) => write!(f, "disk {n} not found"),
            Self::VolumeNotFound(v) => write!(f, "volume {v} not found"),
            Self::ProtectedVolume(v) => {
                write!(f, "volume {v} is a protected system or boot volume")
            }
            Self::DriveLetterInUse(c) => write!(f, "drive letter '{c}:' is already in use"),
            Self::InsufficientDiskSpace {
                requested,
                available,
            } => write!(
                f,
                "insufficient unallocated disk space: requested {requested} bytes, available {available} bytes"
            ),
            Self::InvalidState(msg) => write!(f, "invalid MMC state: {msg}"),
        }
    }
}

/// Microsoft Management Console host (`mmc.exe`) owning the four core snap-ins.
#[derive(Debug, Clone)]
pub struct MmcHost {
    pub computer_name: String,
    pub devmgmt: DeviceManagerState,
    pub services: ServicesSnapInState,
    pub eventvwr: EventViewerState,
    pub diskmgmt: DiskManagementState,
    pub open_sessions: Vec<MmcConsoleSession>,
    next_session_id: u32,
}

impl Default for MmcHost {
    fn default() -> Self {
        Self::new("DESKTOP-VIBEOS")
    }
}

impl MmcHost {
    pub fn new(computer_name: &str) -> Self {
        Self {
            computer_name: computer_name.to_string(),
            devmgmt: DeviceManagerState::new(computer_name),
            services: ServicesSnapInState::new(),
            eventvwr: EventViewerState::new(computer_name),
            diskmgmt: DiskManagementState::new(),
            open_sessions: Vec::new(),
            next_session_id: 1,
        }
    }

    /// Opens an `.msc` snap-in file in `mmc.exe`.
    pub fn open_msc(&mut self, msc_name: &str) -> Result<MmcConsoleSession, MmcError> {
        let snap_in = MmcSnapInKind::parse(msc_name)
            .ok_or_else(|| MmcError::UnknownSnapIn(msc_name.to_string()))?;
        let session = MmcConsoleSession {
            session_id: self.next_session_id,
            snap_in,
            title: format!("{} ({})", snap_in.title(), self.computer_name),
        };
        self.next_session_id += 1;
        self.open_sessions.push(session.clone());
        Ok(session)
    }

    /// Closes an open MMC console session by ID.
    pub fn close_session(&mut self, session_id: u32) -> bool {
        let before = self.open_sessions.len();
        self.open_sessions.retain(|s| s.session_id != session_id);
        self.open_sessions.len() < before
    }
}
