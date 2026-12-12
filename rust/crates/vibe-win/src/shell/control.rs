//! Windows Control Panel (`control.exe`) host, era-authentic `.cpl` applet catalog,
//! and `rundll32.exe` command-line parser and built-in HLE dispatcher.

use std::collections::HashMap;

use super::{ShellAction, ShellEra, basename_win};

// Win32 CPlApplet message constants (cpl.h).
pub const CPL_INIT: u32 = 1;
pub const CPL_GETCOUNT: u32 = 2;
pub const CPL_INQUIRE: u32 = 3;
pub const CPL_SELECT: u32 = 4;
pub const CPL_DBLCLK: u32 = 5;
pub const CPL_STOP: u32 = 6;
pub const CPL_EXIT: u32 = 7;
pub const CPL_NEWINQUIRE: u32 = 8;
pub const CPL_STARTWPARMSA: u32 = 9;
pub const CPL_STARTWPARMSW: u32 = 10;

/// Control Panel layout view mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ControlPanelViewMode {
    Category,
    Classic,
    LargeIcons,
    SmallIcons,
}

/// Control Panel category buckets across Windows XP through Windows 11.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ControlPanelCategory {
    SystemSecurity,
    NetworkInternet,
    HardwareSound,
    Programs,
    UserAccounts,
    Appearance,
    ClockRegion,
    EaseOfAccess,
    Other,
}

impl ControlPanelCategory {
    pub const fn label_for_era(self, era: ShellEra) -> &'static str {
        match (self, era) {
            (Self::SystemSecurity, ShellEra::WinXp) => "Performance and Maintenance",
            (Self::SystemSecurity, _) => "System and Security",
            (Self::NetworkInternet, ShellEra::WinXp) => "Network and Internet Connections",
            (Self::NetworkInternet, _) => "Network and Internet",
            (Self::HardwareSound, ShellEra::WinXp) => "Printers and Other Hardware",
            (Self::HardwareSound, _) => "Hardware and Sound",
            (Self::Programs, ShellEra::WinXp) => "Add or Remove Programs",
            (Self::Programs, _) => "Programs",
            (Self::UserAccounts, ShellEra::Win7) => "User Accounts and Family Safety",
            (Self::UserAccounts, _) => "User Accounts",
            (Self::Appearance, ShellEra::WinXp) => "Appearance and Themes",
            (Self::Appearance, _) => "Appearance and Personalization",
            (Self::ClockRegion, ShellEra::WinXp) => "Date, Time, Language, and Regional Options",
            (Self::ClockRegion, _) => "Clock and Region",
            (Self::EaseOfAccess, ShellEra::WinXp) => "Accessibility Options",
            (Self::EaseOfAccess, _) => "Ease of Access",
            (Self::Other, _) => "Other",
        }
    }
}

/// Metadata describing a Control Panel `.cpl` applet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlPanelApplet {
    pub cpl_file: String,
    pub canonical_name: String,
    pub display_name: String,
    pub description: String,
    pub category: ControlPanelCategory,
    pub icon: String,
    pub tabs: Vec<String>,
    pub min_era: ShellEra,
    pub max_era: Option<ShellEra>,
}

/// Result of invoking a Control Panel applet via `control.exe` or `Control_RunDLL`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CplInvokeResult {
    pub ok: bool,
    pub cpl_file: String,
    pub display_name: String,
    pub sub_index: u32,
    pub active_tab: Option<String>,
    pub active_tab_index: usize,
    pub error: Option<String>,
}

/// Era-aware Control Panel host (`control.exe`).
#[derive(Debug, Clone)]
pub struct ControlPanelHost {
    pub era: ShellEra,
    pub view_mode: ControlPanelViewMode,
    applets: Vec<ControlPanelApplet>,
    by_cpl: HashMap<String, usize>,
    by_canonical: HashMap<String, usize>,
}

impl Default for ControlPanelHost {
    fn default() -> Self {
        Self::for_era(ShellEra::WinXp)
    }
}

impl ControlPanelHost {
    pub fn for_era(era: ShellEra) -> Self {
        let view_mode = if era.rank() >= ShellEra::WinXp.rank() {
            ControlPanelViewMode::Category
        } else {
            ControlPanelViewMode::Classic
        };
        let mut host = Self {
            era,
            view_mode,
            applets: Vec::new(),
            by_cpl: HashMap::new(),
            by_canonical: HashMap::new(),
        };
        host.seed_builtin_applets();
        host
    }

    pub fn set_era(&mut self, era: ShellEra) {
        self.era = era;
        self.view_mode = if era.rank() >= ShellEra::WinXp.rank() {
            ControlPanelViewMode::Category
        } else {
            ControlPanelViewMode::Classic
        };
        self.applets.clear();
        self.by_cpl.clear();
        self.by_canonical.clear();
        self.seed_builtin_applets();
    }

    pub fn register_applet(&mut self, applet: ControlPanelApplet) {
        let idx = self.applets.len();
        self.by_cpl
            .insert(applet.cpl_file.to_ascii_lowercase(), idx);
        if !applet.canonical_name.is_empty() {
            self.by_canonical
                .insert(applet.canonical_name.to_ascii_lowercase(), idx);
        }
        self.applets.push(applet);
    }

    fn seed_builtin_applets(&mut self) {
        let era = self.era;
        let appwiz_name = if era.rank() >= ShellEra::Win7.rank() {
            "Programs and Features"
        } else if era == ShellEra::WinXp {
            "Add or Remove Programs"
        } else {
            "Add/Remove Programs"
        };
        let mmsys_name = if era.rank() >= ShellEra::Win7.rank() {
            "Sound"
        } else if era == ShellEra::WinXp {
            "Sounds and Audio Devices"
        } else {
            "Multimedia"
        };
        let intl_name = if era.rank() >= ShellEra::Win7.rank() {
            "Region"
        } else if era == ShellEra::WinXp {
            "Regional and Language Options"
        } else {
            "Regional Settings"
        };
        let desk_tabs = if era.rank() >= ShellEra::WinXp.rank() {
            vec!["Themes", "Desktop", "Screen Saver", "Appearance", "Settings"]
        } else {
            vec!["Background", "Screen Saver", "Appearance", "Settings"]
        };

        let catalog: Vec<ControlPanelApplet> = vec![
            ControlPanelApplet {
                cpl_file: "desk.cpl".to_string(),
                canonical_name: "Microsoft.Display".to_string(),
                display_name: "Display".to_string(),
                description: "Change the appearance of your desktop, wallpaper, and screen resolution.".to_string(),
                category: ControlPanelCategory::Appearance,
                icon: "preferences-desktop-display".to_string(),
                tabs: desk_tabs.into_iter().map(str::to_string).collect(),
                min_era: ShellEra::Win95,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "sysdm.cpl".to_string(),
                canonical_name: "Microsoft.System".to_string(),
                display_name: "System".to_string(),
                description: "View system information, hardware profiles, and environment variables.".to_string(),
                category: ControlPanelCategory::SystemSecurity,
                icon: "computer".to_string(),
                tabs: vec![
                    "General".to_string(),
                    "Computer Name".to_string(),
                    "Hardware".to_string(),
                    "Advanced".to_string(),
                    "System Protection".to_string(),
                ],
                min_era: ShellEra::Win95,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "appwiz.cpl".to_string(),
                canonical_name: "Microsoft.ProgramsAndFeatures".to_string(),
                display_name: appwiz_name.to_string(),
                description: "Install or remove programs and Windows components.".to_string(),
                category: ControlPanelCategory::Programs,
                icon: "system-software-install".to_string(),
                tabs: vec![
                    "Change or Remove Programs".to_string(),
                    "Add/Remove Windows Components".to_string(),
                ],
                min_era: ShellEra::Win95,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "timedate.cpl".to_string(),
                canonical_name: "Microsoft.DateAndTime".to_string(),
                display_name: "Date and Time".to_string(),
                description: "Set the date, time, and time zone for your computer.".to_string(),
                category: ControlPanelCategory::ClockRegion,
                icon: "preferences-system-time".to_string(),
                tabs: vec![
                    "Date & Time".to_string(),
                    "Time Zone".to_string(),
                    "Internet Time".to_string(),
                ],
                min_era: ShellEra::Win95,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "main.cpl".to_string(),
                canonical_name: "Microsoft.Mouse".to_string(),
                display_name: "Mouse".to_string(),
                description: "Customize mouse buttons, pointers, and motion speed.".to_string(),
                category: ControlPanelCategory::HardwareSound,
                icon: "input-mouse".to_string(),
                tabs: vec![
                    "Buttons".to_string(),
                    "Pointers".to_string(),
                    "Pointer Options".to_string(),
                    "Hardware".to_string(),
                ],
                min_era: ShellEra::Win95,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "mmsys.cpl".to_string(),
                canonical_name: "Microsoft.Sound".to_string(),
                display_name: mmsys_name.to_string(),
                description: "Configure sound scheme, playback devices, and audio volume.".to_string(),
                category: ControlPanelCategory::HardwareSound,
                icon: "audio-card".to_string(),
                tabs: vec![
                    "Volume".to_string(),
                    "Sounds".to_string(),
                    "Audio".to_string(),
                    "Hardware".to_string(),
                ],
                min_era: ShellEra::Win95,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "ncpa.cpl".to_string(),
                canonical_name: "Microsoft.NetworkConnections".to_string(),
                display_name: "Network Connections".to_string(),
                description: "Configure network adapters, TCP/IP settings, and vLAN connections.".to_string(),
                category: ControlPanelCategory::NetworkInternet,
                icon: "network-wired".to_string(),
                tabs: vec!["Adapters".to_string(), "TCP/IP".to_string()],
                min_era: ShellEra::Win95,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "inetcpl.cpl".to_string(),
                canonical_name: "Microsoft.InternetOptions".to_string(),
                display_name: "Internet Options".to_string(),
                description: "Configure Internet display, security, privacy, and proxy settings.".to_string(),
                category: ControlPanelCategory::NetworkInternet,
                icon: "web-browser".to_string(),
                tabs: vec![
                    "General".to_string(),
                    "Security".to_string(),
                    "Privacy".to_string(),
                    "Connections".to_string(),
                    "Advanced".to_string(),
                ],
                min_era: ShellEra::Win95,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "powercfg.cpl".to_string(),
                canonical_name: "Microsoft.PowerOptions".to_string(),
                display_name: "Power Options".to_string(),
                description: "Configure energy-saving power plans and standby timers.".to_string(),
                category: ControlPanelCategory::SystemSecurity,
                icon: "battery".to_string(),
                tabs: vec![
                    "Power Schemes".to_string(),
                    "Advanced".to_string(),
                    "Hibernate".to_string(),
                ],
                min_era: ShellEra::Win98,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "intl.cpl".to_string(),
                canonical_name: "Microsoft.RegionAndLanguage".to_string(),
                display_name: intl_name.to_string(),
                description: "Customize number, currency, date, and language formats.".to_string(),
                category: ControlPanelCategory::ClockRegion,
                icon: "preferences-desktop-locale".to_string(),
                tabs: vec![
                    "Regional Options".to_string(),
                    "Languages".to_string(),
                    "Advanced".to_string(),
                ],
                min_era: ShellEra::Win95,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "nusrmgr.cpl".to_string(),
                canonical_name: "Microsoft.UserAccounts".to_string(),
                display_name: "User Accounts".to_string(),
                description: "Change user account settings, passwords, and logon options.".to_string(),
                category: ControlPanelCategory::UserAccounts,
                icon: "system-users".to_string(),
                tabs: vec!["Accounts".to_string(), "Logon Options".to_string()],
                min_era: ShellEra::Win2k,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "access.cpl".to_string(),
                canonical_name: "Microsoft.EaseOfAccessCenter".to_string(),
                display_name: if era.rank() >= ShellEra::Win7.rank() {
                    "Ease of Access Center".to_string()
                } else {
                    "Accessibility Options".to_string()
                },
                description: "Adjust keyboard, display, and sound accessibility settings.".to_string(),
                category: ControlPanelCategory::EaseOfAccess,
                icon: "preferences-desktop-accessibility".to_string(),
                tabs: vec![
                    "Keyboard".to_string(),
                    "Sound".to_string(),
                    "Display".to_string(),
                    "Mouse".to_string(),
                ],
                min_era: ShellEra::Win95,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "firewall.cpl".to_string(),
                canonical_name: "Microsoft.WindowsFirewall".to_string(),
                display_name: "Windows Firewall".to_string(),
                description: "Configure Windows Firewall inbound and outbound rules.".to_string(),
                category: ControlPanelCategory::SystemSecurity,
                icon: "security-high".to_string(),
                tabs: vec!["General".to_string(), "Exceptions".to_string(), "Advanced".to_string()],
                min_era: ShellEra::WinXp,
                max_era: None,
            },
            ControlPanelApplet {
                cpl_file: "wscui.cpl".to_string(),
                canonical_name: "Microsoft.ActionCenter".to_string(),
                display_name: if era.rank() >= ShellEra::Win7.rank() {
                    "Action Center".to_string()
                } else {
                    "Security Center".to_string()
                },
                description: "View security status and system maintenance alerts.".to_string(),
                category: ControlPanelCategory::SystemSecurity,
                icon: "security-medium".to_string(),
                tabs: vec!["Overview".to_string()],
                min_era: ShellEra::WinXp,
                max_era: None,
            },
        ];

        for applet in catalog {
            let after_min = era.rank() >= applet.min_era.rank();
            let before_max = applet
                .max_era
                .map(|m| era.rank() <= m.rank())
                .unwrap_or(true);
            if after_min && before_max {
                self.register_applet(applet);
            }
        }
    }

    pub fn applets(&self) -> &[ControlPanelApplet] {
        &self.applets
    }

    pub fn applets_in_category(&self, cat: ControlPanelCategory) -> Vec<&ControlPanelApplet> {
        self.applets.iter().filter(|a| a.category == cat).collect()
    }

    pub fn lookup_cpl(&self, cpl_or_name: &str) -> Option<&ControlPanelApplet> {
        let base = basename_win(cpl_or_name).to_ascii_lowercase();
        if let Some(&idx) = self.by_cpl.get(&base) {
            return self.applets.get(idx);
        }
        let with_ext = if base.ends_with(".cpl") {
            base.clone()
        } else {
            format!("{base}.cpl")
        };
        if let Some(&idx) = self.by_cpl.get(&with_ext) {
            return self.applets.get(idx);
        }
        if let Some(&idx) = self.by_canonical.get(&base) {
            return self.applets.get(idx);
        }
        None
    }

    /// Invoke a `.cpl` applet by filename or canonical name, optional sub-index, and optional tab.
    pub fn invoke_applet(
        &self,
        cpl_or_name: &str,
        sub_index: u32,
        tab: Option<&str>,
    ) -> CplInvokeResult {
        let Some(applet) = self.lookup_cpl(cpl_or_name) else {
            return CplInvokeResult {
                ok: false,
                cpl_file: cpl_or_name.to_string(),
                display_name: String::new(),
                sub_index,
                active_tab: None,
                active_tab_index: 0,
                error: Some(format!("Control Panel applet not found: {cpl_or_name}")),
            };
        };

        let mut tab_idx = 0usize;
        if let Some(t) = tab {
            let trimmed = t.trim();
            if let Ok(n) = trimmed.parse::<usize>() {
                if n < applet.tabs.len() {
                    tab_idx = n;
                }
            } else if let Some(found) = applet
                .tabs
                .iter()
                .position(|name| name.eq_ignore_ascii_case(trimmed))
            {
                tab_idx = found;
            }
        }

        CplInvokeResult {
            ok: true,
            cpl_file: applet.cpl_file.clone(),
            display_name: applet.display_name.clone(),
            sub_index,
            active_tab: applet.tabs.get(tab_idx).cloned(),
            active_tab_index: tab_idx,
            error: None,
        }
    }

    /// Execute a `control.exe` command line (e.g. `desk.cpl`, `sysdm.cpl,,3`,
    /// `/name Microsoft.System`, `color`, `mouse`, `date/time`, `netconnections`).
    pub fn execute_control(&self, args: &str) -> CplInvokeResult {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            return CplInvokeResult {
                ok: true,
                cpl_file: "control.exe".to_string(),
                display_name: "Control Panel".to_string(),
                sub_index: 0,
                active_tab: None,
                active_tab_index: 0,
                error: None,
            };
        }

        // Canonical name syntax: `/name Microsoft.System`
        let lower = trimmed.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("/name ") {
            let name = trimmed[6..].trim().split_whitespace().next().unwrap_or("");
            let _ = rest;
            return self.invoke_applet(name, 0, None);
        }

        // Friendly aliases supported by Windows `control.exe`.
        let alias = match lower.as_str() {
            "color" | "desktop" => Some(("desk.cpl", 0, Some("Appearance"))),
            "date/time" => Some(("timedate.cpl", 0, None)),
            "mouse" => Some(("main.cpl", 0, None)),
            "keyboard" => Some(("main.cpl", 1, None)),
            "fonts" => Some(("main.cpl", 2, None)),
            "printers" => Some(("main.cpl", 3, None)),
            "netconnections" => Some(("ncpa.cpl", 0, None)),
            "userpasswords" | "userpasswords2" => Some(("nusrmgr.cpl", 0, None)),
            "international" => Some(("intl.cpl", 0, None)),
            "folders" => Some(("desk.cpl", 0, None)),
            _ => None,
        };
        if let Some((cpl, sub, tab)) = alias {
            return self.invoke_applet(cpl, sub, tab);
        }

        let (cpl, sub_index, tab) = parse_control_rundll_args(trimmed);
        self.invoke_applet(&cpl, sub_index, tab.as_deref())
    }
}

/// Parsed `rundll32.exe <dll>,<EntryPoint> [args]` command line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedRundll32 {
    pub raw_dll_path: String,
    pub dll_name: String,
    pub entry_point: String,
    pub ordinal: Option<u32>,
    pub args_string: String,
    pub args: Vec<String>,
}

/// Dispatch result from [`Rundll32Dispatcher::dispatch`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rundll32DispatchResult {
    pub ok: bool,
    pub handled: bool,
    pub exit_code: i32,
    pub action: String,
    pub cpl_result: Option<CplInvokeResult>,
    pub shell_action: Option<ShellAction>,
    pub details: HashMap<String, String>,
    pub error: Option<String>,
}

/// Parse a `rundll32.exe` argument string (`dll,EntryPoint args` or `"path with spaces.dll",Entry args`).
pub fn parse_rundll32_command(cmdline: &str) -> Result<ParsedRundll32, String> {
    let mut trimmed = cmdline.trim();
    if trimmed.is_empty() {
        return Err("Missing DLL and entry point for rundll32".to_string());
    }
    // Strip optional leading `rundll32` / `rundll32.exe`.
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("rundll32.exe ") {
        trimmed = trimmed[13..].trim_start();
    } else if lower.starts_with("rundll32 ") {
        trimmed = trimmed[9..].trim_start();
    }

    // Parse DLL token (quoted or up to comma/whitespace).
    let (raw_dll, rest) = if let Some(after_quote) = trimmed.strip_prefix('"') {
        let end = after_quote
            .find('"')
            .ok_or_else(|| "Unterminated quote in rundll32 DLL path".to_string())?;
        (&after_quote[..end], after_quote[end + 1..].trim_start())
    } else {
        let split_pos = trimmed
            .find(|c: char| c == ',' || c.is_whitespace())
            .unwrap_or(trimmed.len());
        (&trimmed[..split_pos], trimmed[split_pos..].trim_start())
    };

    let after_sep = rest.strip_prefix(',').unwrap_or(rest).trim_start();
    if after_sep.is_empty() {
        return Err(format!("Missing entry point for DLL: {raw_dll}"));
    }

    let entry_end = after_sep
        .find(char::is_whitespace)
        .unwrap_or(after_sep.len());
    let entry_raw = after_sep[..entry_end].trim();
    let args_string = after_sep[entry_end..].trim().to_string();

    let ordinal = entry_raw
        .strip_prefix('#')
        .and_then(|num| num.parse::<u32>().ok());

    let base = basename_win(raw_dll).to_ascii_lowercase();
    let dll_name = if base.contains('.') {
        base
    } else {
        format!("{base}.dll")
    };

    let args = split_win32_args(&args_string);
    Ok(ParsedRundll32 {
        raw_dll_path: raw_dll.to_string(),
        dll_name,
        entry_point: entry_raw.to_string(),
        ordinal,
        args_string,
        args,
    })
}

fn parse_control_rundll_args(args: &str) -> (String, u32, Option<String>) {
    let parts: Vec<&str> = args.split(',').collect();
    let cpl = parts
        .first()
        .map(|s| s.trim().trim_matches('"').to_string())
        .unwrap_or_default();
    let sub_index = parts
        .get(1)
        .map(|s| s.trim().trim_start_matches('@'))
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    let tab = parts
        .get(2)
        .map(|s| s.trim().trim_matches('"').to_string())
        .filter(|s| !s.is_empty());
    (cpl, sub_index, tab)
}

fn split_win32_args(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }
        let mut cur = String::new();
        let mut in_quotes = false;
        while i < chars.len() {
            let c = chars[i];
            if c == '"' {
                in_quotes = !in_quotes;
                i += 1;
                continue;
            }
            if !in_quotes && c.is_whitespace() {
                break;
            }
            cur.push(c);
            i += 1;
        }
        out.push(cur);
    }
    out
}

/// Built-in `rundll32.exe` HLE dispatcher wired to a [`ControlPanelHost`].
#[derive(Debug, Clone)]
pub struct Rundll32Dispatcher {
    pub control_panel: ControlPanelHost,
}

impl Default for Rundll32Dispatcher {
    fn default() -> Self {
        Self::new(ShellEra::WinXp)
    }
}

impl Rundll32Dispatcher {
    pub fn new(era: ShellEra) -> Self {
        Self {
            control_panel: ControlPanelHost::for_era(era),
        }
    }

    pub fn dispatch(&self, cmdline: &str) -> Rundll32DispatchResult {
        let parsed = match parse_rundll32_command(cmdline) {
            Ok(p) => p,
            Err(err) => {
                return Rundll32DispatchResult {
                    ok: false,
                    handled: false,
                    exit_code: 1,
                    action: "parse-error".to_string(),
                    cpl_result: None,
                    shell_action: None,
                    details: HashMap::new(),
                    error: Some(err),
                };
            }
        };

        let dll = parsed.dll_name.as_str();
        let entry = parsed.entry_point.to_ascii_lowercase();
        let mut details = HashMap::new();

        match (dll, entry.as_str()) {
            ("shell32.dll", "control_rundll" | "control_rundlla" | "control_rundllw") => {
                let cpl_res = self.control_panel.execute_control(&parsed.args_string);
                let ok = cpl_res.ok;
                let err = cpl_res.error.clone();
                Rundll32DispatchResult {
                    ok,
                    handled: true,
                    exit_code: if ok { 0 } else { 1 },
                    action: "Control_RunDLL".to_string(),
                    shell_action: Some(ShellAction::OpenControlPanel {
                        applet: Some(cpl_res.cpl_file.clone()),
                        sub_index: cpl_res.sub_index,
                        tab: cpl_res.active_tab.clone(),
                    }),
                    cpl_result: Some(cpl_res),
                    details,
                    error: err,
                }
            }
            ("user32.dll", "lockworkstation") => Rundll32DispatchResult {
                ok: true,
                handled: true,
                exit_code: 0,
                action: "LockWorkStation".to_string(),
                cpl_result: None,
                shell_action: Some(ShellAction::SystemCommand {
                    command: "lock".to_string(),
                }),
                details,
                error: None,
            },
            ("shimgvw.dll", "imageview_fullscreen" | "imageview_fullscreenw") => {
                let image_path = parsed.args_string.trim().trim_matches('"').to_string();
                details.insert("image".to_string(), image_path.clone());
                Rundll32DispatchResult {
                    ok: true,
                    handled: true,
                    exit_code: 0,
                    action: "ImageView_Fullscreen".to_string(),
                    cpl_result: None,
                    shell_action: Some(ShellAction::LaunchExe {
                        path: "shimgvw.dll".to_string(),
                        args: image_path,
                        working_dir: None,
                    }),
                    details,
                    error: None,
                }
            }
            ("powrprof.dll", "setsuspendstate") => {
                let parts: Vec<&str> = parsed.args_string.split(',').collect();
                let hibernate = parts.first().is_some_and(|s| s.trim() == "1" || s.trim().eq_ignore_ascii_case("true"));
                let force = parts.get(1).is_some_and(|s| s.trim() == "1" || s.trim().eq_ignore_ascii_case("true"));
                details.insert("hibernate".to_string(), hibernate.to_string());
                details.insert("force".to_string(), force.to_string());
                Rundll32DispatchResult {
                    ok: true,
                    handled: true,
                    exit_code: 0,
                    action: "SetSuspendState".to_string(),
                    cpl_result: None,
                    shell_action: Some(ShellAction::SystemCommand {
                        command: if hibernate {
                            "hibernate".to_string()
                        } else {
                            "sleep".to_string()
                        },
                    }),
                    details,
                    error: None,
                }
            }
            ("url.dll", "fileprotocolhandler") => {
                let target = parsed.args_string.trim().trim_matches('"').to_string();
                let lower = target.to_ascii_lowercase();
                let shell_action = if lower.starts_with("http://")
                    || lower.starts_with("https://")
                    || lower.starts_with("mailto:")
                {
                    ShellAction::OpenUrl { url: target.clone() }
                } else {
                    ShellAction::LaunchExe {
                        path: target.clone(),
                        args: String::new(),
                        working_dir: None,
                    }
                };
                details.insert("target".to_string(), target);
                Rundll32DispatchResult {
                    ok: true,
                    handled: true,
                    exit_code: 0,
                    action: "FileProtocolHandler".to_string(),
                    cpl_result: None,
                    shell_action: Some(shell_action),
                    details,
                    error: None,
                }
            }
            ("sysdm.cpl", "editenvironmentvariables") => {
                let cpl_res = self.control_panel.invoke_applet("sysdm.cpl", 0, Some("Advanced"));
                Rundll32DispatchResult {
                    ok: cpl_res.ok,
                    handled: true,
                    exit_code: 0,
                    action: "EditEnvironmentVariables".to_string(),
                    cpl_result: Some(cpl_res),
                    shell_action: Some(ShellAction::OpenControlPanel {
                        applet: Some("sysdm.cpl".to_string()),
                        sub_index: 0,
                        tab: Some("Advanced".to_string()),
                    }),
                    details,
                    error: None,
                }
            }
            ("printui.dll", "printuientry" | "printuientryw") => {
                let op = if parsed.args.iter().any(|a| a.eq_ignore_ascii_case("/il")) {
                    "install-wizard"
                } else if parsed.args.iter().any(|a| a.eq_ignore_ascii_case("/ii")) {
                    "install-local"
                } else if parsed.args.iter().any(|a| a.eq_ignore_ascii_case("/y")) {
                    "set-default"
                } else if parsed.args.iter().any(|a| a.eq_ignore_ascii_case("/p")) {
                    "properties"
                } else {
                    "queue"
                };
                details.insert("printui_op".to_string(), op.to_string());
                Rundll32DispatchResult {
                    ok: true,
                    handled: true,
                    exit_code: 0,
                    action: "PrintUIEntry".to_string(),
                    cpl_result: None,
                    shell_action: None,
                    details,
                    error: None,
                }
            }
            ("shell32.dll", "openas_rundll" | "openas_rundllw") => {
                let file = parsed.args_string.trim().trim_matches('"').to_string();
                details.insert("file".to_string(), file);
                Rundll32DispatchResult {
                    ok: true,
                    handled: true,
                    exit_code: 0,
                    action: "OpenAs_RunDLL".to_string(),
                    cpl_result: None,
                    shell_action: None,
                    details,
                    error: None,
                }
            }
            ("shell32.dll", "shexitwindowsex") => {
                let flags = parsed
                    .args
                    .first()
                    .and_then(|s| s.parse::<u32>().ok())
                    .unwrap_or(0);
                let cmd = match flags & 0x07 {
                    0 => "logoff",
                    2 => "reboot",
                    _ => "shutdown",
                };
                Rundll32DispatchResult {
                    ok: true,
                    handled: true,
                    exit_code: 0,
                    action: "SHExitWindowsEx".to_string(),
                    cpl_result: None,
                    shell_action: Some(ShellAction::SystemCommand {
                        command: cmd.to_string(),
                    }),
                    details,
                    error: None,
                }
            }
            _ => Rundll32DispatchResult {
                ok: false,
                handled: false,
                exit_code: 1,
                action: format!("{dll},{}", parsed.entry_point),
                cpl_result: None,
                shell_action: None,
                details,
                error: Some(format!(
                    "Unhandled rundll32 entrypoint: {dll},{}",
                    parsed.entry_point
                )),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn control_panel_era_catalog_and_invocation() {
        let win95 = ControlPanelHost::for_era(ShellEra::Win95);
        assert_eq!(win95.view_mode, ControlPanelViewMode::Classic);
        assert!(win95.lookup_cpl("desk.cpl").is_some());
        assert!(win95.lookup_cpl("firewall.cpl").is_none());

        let winxp = ControlPanelHost::for_era(ShellEra::WinXp);
        assert_eq!(winxp.view_mode, ControlPanelViewMode::Category);
        assert!(winxp.lookup_cpl("firewall.cpl").is_some());
        assert_eq!(
            winxp.lookup_cpl("appwiz.cpl").unwrap().display_name,
            "Add or Remove Programs"
        );

        let inv = winxp.execute_control("sysdm.cpl,,3");
        assert!(inv.ok);
        assert_eq!(inv.cpl_file, "sysdm.cpl");
        assert_eq!(inv.active_tab.as_deref(), Some("Advanced"));

        let by_canonical = winxp.execute_control("/name Microsoft.Display");
        assert!(by_canonical.ok);
        assert_eq!(by_canonical.cpl_file, "desk.cpl");

        let by_alias = winxp.execute_control("netconnections");
        assert!(by_alias.ok);
        assert_eq!(by_alias.cpl_file, "ncpa.cpl");
    }

    #[test]
    fn rundll32_parser_and_builtin_handlers() {
        let parsed = parse_rundll32_command(r#"shell32,Control_RunDLL desk.cpl,@0,2"#).unwrap();
        assert_eq!(parsed.dll_name, "shell32.dll");
        assert_eq!(parsed.entry_point, "Control_RunDLL");
        assert_eq!(parsed.args_string, "desk.cpl,@0,2");

        let ord = parse_rundll32_command(r#""C:\Windows\System32\shell32.dll",#42 arg1"#).unwrap();
        assert_eq!(ord.dll_name, "shell32.dll");
        assert_eq!(ord.ordinal, Some(42));

        let dispatcher = Rundll32Dispatcher::new(ShellEra::WinXp);

        let cpl = dispatcher.dispatch("shell32.dll,Control_RunDLL desk.cpl,@0,2");
        assert!(cpl.ok && cpl.handled);
        assert_eq!(
            cpl.cpl_result.as_ref().unwrap().active_tab.as_deref(),
            Some("Screen Saver")
        );

        let lock = dispatcher.dispatch("user32,LockWorkStation");
        assert!(lock.ok && lock.handled);
        assert_eq!(
            lock.shell_action,
            Some(ShellAction::SystemCommand {
                command: "lock".to_string()
            })
        );

        let img = dispatcher.dispatch(r#"shimgvw.dll,ImageView_Fullscreen C:\Users\User\photo.png"#);
        assert!(img.ok && img.handled);
        assert_eq!(
            img.details.get("image").map(String::as_str),
            Some(r"C:\Users\User\photo.png")
        );

        let susp = dispatcher.dispatch("powrprof.dll,SetSuspendState 1,0,0");
        assert!(susp.ok);
        assert_eq!(
            susp.shell_action,
            Some(ShellAction::SystemCommand {
                command: "hibernate".to_string()
            })
        );

        let url = dispatcher.dispatch("url.dll,FileProtocolHandler https://vibeos.local");
        assert!(url.ok);
        assert_eq!(
            url.shell_action,
            Some(ShellAction::OpenUrl {
                url: "https://vibeos.local".to_string()
            })
        );
    }
}
