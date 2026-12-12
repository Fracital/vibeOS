//! `IO.SYS`, `MSDOS.SYS`, `CONFIG.SYS`, `AUTOEXEC.BAT`, `VMM32.VXD`, and `WIN.COM`
//! bootloaders for MS-DOS, Windows 1.x to 3.x, and Windows 95 / 98 / Me.

use std::collections::BTreeMap;

use super::OsBootTarget;

/// Parsed `C:\MSDOS.SYS` text configuration (Windows 95/98/Me).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsdosSys {
    pub win_dir: String,
    pub win_boot_dir: String,
    pub host_win_boot_drv: String,
    pub boot_gui: bool,
    pub boot_delay: u32,
    pub logo: bool,
    pub disable_log: bool,
    pub boot_multi: bool,
    pub boot_menu: bool,
    pub boot_safe: bool,
    pub boot_win: bool,
    pub auto_scan: u32,
    pub double_buffer: bool,
    pub load_top: bool,
    pub network: bool,
    pub extra_options: BTreeMap<String, String>,
}

impl Default for MsdosSys {
    fn default() -> Self {
        Self {
            win_dir: "C:\\WINDOWS".to_string(),
            win_boot_dir: "C:\\WINDOWS".to_string(),
            host_win_boot_drv: "C".to_string(),
            boot_gui: true,
            boot_delay: 2,
            logo: true,
            disable_log: false,
            boot_multi: false,
            boot_menu: false,
            boot_safe: false,
            boot_win: true,
            auto_scan: 1,
            double_buffer: false,
            load_top: true,
            network: false,
            extra_options: BTreeMap::new(),
        }
    }
}

impl MsdosSys {
    /// Parse `MSDOS.SYS` text (ignoring `;` comments and `xxxx` >1024-byte padding lines).
    pub fn parse(text: &str) -> Self {
        let mut cfg = Self::default();
        let mut section = String::new();

        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                section = line[1..line.len() - 1].trim().to_ascii_lowercase();
                continue;
            }
            let Some(eq) = line.find('=') else {
                continue;
            };
            let key = line[..eq].trim();
            let val = line[eq + 1..].trim();
            let key_lower = key.to_ascii_lowercase();

            match section.as_str() {
                "paths" => match key_lower.as_str() {
                    "windir" => cfg.win_dir = val.to_string(),
                    "winbootdir" => cfg.win_boot_dir = val.to_string(),
                    "hostwinbootdrv" => cfg.host_win_boot_drv = val.to_string(),
                    _ => {
                        cfg.extra_options.insert(key.to_string(), val.to_string());
                    }
                },
                "options" => match key_lower.as_str() {
                    "bootgui" => cfg.boot_gui = parse_dos_bool(val, true),
                    "bootdelay" => {
                        if let Ok(n) = val.parse::<u32>() {
                            cfg.boot_delay = n;
                        }
                    }
                    "logo" => cfg.logo = parse_dos_bool(val, true),
                    "disablelog" => cfg.disable_log = parse_dos_bool(val, false),
                    "bootmulti" => cfg.boot_multi = parse_dos_bool(val, false),
                    "bootmenu" => cfg.boot_menu = parse_dos_bool(val, false),
                    "bootsafe" => cfg.boot_safe = parse_dos_bool(val, false),
                    "bootwin" => cfg.boot_win = parse_dos_bool(val, true),
                    "autoscan" => {
                        if let Ok(n) = val.parse::<u32>() {
                            cfg.auto_scan = n;
                        }
                    }
                    "doublebuffer" => cfg.double_buffer = parse_dos_bool(val, false),
                    "loadtop" => cfg.load_top = parse_dos_bool(val, true),
                    "network" => cfg.network = parse_dos_bool(val, false),
                    _ => {
                        cfg.extra_options.insert(key.to_string(), val.to_string());
                    }
                },
                _ => {}
            }
        }
        cfg
    }
}

fn parse_dos_bool(val: &str, default: bool) -> bool {
    match val.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => true,
        "0" | "false" | "no" | "off" => false,
        _ => default,
    }
}

/// One `DEVICE=` or `DEVICEHIGH=` entry in `CONFIG.SYS`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigDeviceEntry {
    pub path: String,
    pub args: String,
    pub load_high: bool,
}

/// Parsed `C:\CONFIG.SYS` file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigSys {
    pub devices: Vec<ConfigDeviceEntry>,
    pub dos_high: bool,
    pub dos_umb: bool,
    pub dos_noauto: bool,
    pub files: u32,
    pub buffers: (u32, u32),
    pub stacks: (u32, u32),
    pub shell: Option<String>,
    pub lastdrive: Option<char>,
    pub fcbs: Option<(u32, u32)>,
    pub env_vars: BTreeMap<String, String>,
    pub extra_directives: Vec<(String, String)>,
}

impl Default for ConfigSys {
    fn default() -> Self {
        Self {
            devices: Vec::new(),
            dos_high: false,
            dos_umb: false,
            dos_noauto: false,
            files: 30,
            buffers: (15, 0),
            stacks: (9, 256),
            shell: None,
            lastdrive: None,
            fcbs: None,
            env_vars: BTreeMap::new(),
            extra_directives: Vec::new(),
        }
    }
}

impl ConfigSys {
    /// Parse `CONFIG.SYS` text.
    pub fn parse(text: &str) -> Self {
        let mut cfg = Self::default();

        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') {
                continue;
            }
            let upper_prefix = line.to_ascii_uppercase();
            if upper_prefix.starts_with("REM ") || upper_prefix == "REM" {
                continue;
            }

            // `SET KEY=VALUE` in DOS 6+ / Win9x CONFIG.SYS
            if upper_prefix.starts_with("SET ") {
                let rest = line[4..].trim();
                if let Some(eq) = rest.find('=') {
                    let k = rest[..eq].trim().to_ascii_uppercase();
                    let v = rest[eq + 1..].trim().to_string();
                    cfg.env_vars.insert(k, v);
                }
                continue;
            }

            let Some(eq) = line.find('=') else {
                continue;
            };
            let key = line[..eq].trim().to_ascii_uppercase();
            let val = line[eq + 1..].trim();

            match key.as_str() {
                "DEVICE" | "DEVICEHIGH" => {
                    let load_high = key == "DEVICEHIGH";
                    // Strip optional `/L:...` or `/S` switches before the driver path on DEVICEHIGH
                    let mut parts = val.split_whitespace().peekable();
                    while let Some(&tok) = parts.peek() {
                        if load_high && tok.starts_with('/') {
                            parts.next();
                        } else {
                            break;
                        }
                    }
                    if let Some(path) = parts.next() {
                        let args: Vec<&str> = parts.collect();
                        cfg.devices.push(ConfigDeviceEntry {
                            path: path.to_string(),
                            args: args.join(" "),
                            load_high,
                        });
                    }
                }
                "DOS" => {
                    for flag in val.split(',') {
                        match flag.trim().to_ascii_uppercase().as_str() {
                            "HIGH" => cfg.dos_high = true,
                            "LOW" => cfg.dos_high = false,
                            "UMB" => cfg.dos_umb = true,
                            "NOUMB" => cfg.dos_umb = false,
                            "NOAUTO" => cfg.dos_noauto = true,
                            _ => {}
                        }
                    }
                }
                "FILES" | "FILESHIGH" => {
                    if let Ok(n) = val.parse::<u32>() {
                        cfg.files = n;
                    }
                }
                "BUFFERS" | "BUFFERSHIGH" => {
                    let (a, b) = parse_pair_u32(val, cfg.buffers);
                    cfg.buffers = (a, b);
                }
                "STACKS" | "STACKSHIGH" => {
                    let (a, b) = parse_pair_u32(val, cfg.stacks);
                    cfg.stacks = (a, b);
                }
                "SHELL" => {
                    cfg.shell = Some(val.to_string());
                }
                "LASTDRIVE" | "LASTDRIVEHIGH" => {
                    if let Some(ch) = val.chars().next() {
                        cfg.lastdrive = Some(ch.to_ascii_uppercase());
                    }
                }
                "FCBS" | "FCBSHIGH" => {
                    cfg.fcbs = Some(parse_pair_u32(val, (4, 0)));
                }
                _ => {
                    cfg.extra_directives.push((key, val.to_string()));
                }
            }
        }

        cfg
    }
}

fn parse_pair_u32(val: &str, fallback: (u32, u32)) -> (u32, u32) {
    let mut parts = val.split(',');
    let first = parts
        .next()
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(fallback.0);
    let second = parts
        .next()
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(fallback.1);
    (first, second)
}

/// One command parsed from `AUTOEXEC.BAT`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AutoexecCommand {
    Set { key: String, value: String },
    Path(Vec<String>),
    Prompt(String),
    LoadHigh { program: String, args: String },
    Run { program: String, args: String },
}

/// Parsed `C:\AUTOEXEC.BAT` file.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AutoexecBat {
    pub env: BTreeMap<String, String>,
    pub path_entries: Vec<String>,
    pub prompt: Option<String>,
    pub load_high_programs: Vec<(String, String)>,
    pub commands: Vec<AutoexecCommand>,
    pub invokes_win: bool,
}

impl AutoexecBat {
    /// Parse `AUTOEXEC.BAT` text.
    pub fn parse(text: &str) -> Self {
        let mut bat = Self::default();

        for raw_line in text.lines() {
            let mut line = raw_line.trim();
            if let Some(stripped) = line.strip_prefix('@') {
                line = stripped.trim();
            }
            if line.is_empty() || line.starts_with("::") || line.starts_with(':') {
                continue;
            }
            let upper = line.to_ascii_uppercase();
            if upper == "REM" || upper.starts_with("REM ") {
                continue;
            }

            if upper.starts_with("SET ") {
                let rest = line[4..].trim();
                if let Some(eq) = rest.find('=') {
                    let key = rest[..eq].trim().to_ascii_uppercase();
                    let value = rest[eq + 1..].trim().to_string();
                    if key == "PATH" {
                        let entries = split_path_entries(&value, &bat.path_entries);
                        bat.path_entries = entries.clone();
                        bat.env.insert("PATH".to_string(), entries.join(";"));
                        bat.commands.push(AutoexecCommand::Path(entries));
                    } else {
                        bat.env.insert(key.clone(), value.clone());
                        bat.commands.push(AutoexecCommand::Set { key, value });
                    }
                }
                continue;
            }

            if upper.starts_with("PATH=") || upper.starts_with("PATH ") {
                let rest = line[5..].trim();
                let entries = split_path_entries(rest, &bat.path_entries);
                bat.path_entries = entries.clone();
                bat.env.insert("PATH".to_string(), entries.join(";"));
                bat.commands.push(AutoexecCommand::Path(entries));
                continue;
            }

            if upper.starts_with("PROMPT=") || upper.starts_with("PROMPT ") {
                let rest = line[7..].trim().to_string();
                bat.prompt = Some(rest.clone());
                bat.env.insert("PROMPT".to_string(), rest.clone());
                bat.commands.push(AutoexecCommand::Prompt(rest));
                continue;
            }

            if upper.starts_with("LH ") || upper.starts_with("LOADHIGH ") {
                let prefix_len = if upper.starts_with("LH ") { 3 } else { 9 };
                let rest = line[prefix_len..].trim();
                let mut parts = rest.split_whitespace().peekable();
                while let Some(&tok) = parts.peek() {
                    if tok.starts_with('/') {
                        parts.next();
                    } else {
                        break;
                    }
                }
                if let Some(prog) = parts.next() {
                    let args: Vec<&str> = parts.collect();
                    let args_str = args.join(" ");
                    bat.load_high_programs
                        .push((prog.to_string(), args_str.clone()));
                    bat.commands.push(AutoexecCommand::LoadHigh {
                        program: prog.to_string(),
                        args: args_str,
                    });
                }
                continue;
            }

            let mut parts = line.split_whitespace();
            if let Some(prog) = parts.next() {
                let prog_upper = prog.to_ascii_uppercase();
                if prog_upper == "WIN"
                    || prog_upper == "WIN.COM"
                    || prog_upper.ends_with("\\WIN")
                    || prog_upper.ends_with("\\WIN.COM")
                {
                    bat.invokes_win = true;
                }
                let args: Vec<&str> = parts.collect();
                bat.commands.push(AutoexecCommand::Run {
                    program: prog.to_string(),
                    args: args.join(" "),
                });
            }
        }

        bat
    }
}

fn split_path_entries(raw: &str, existing: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for segment in raw.split(';') {
        let trimmed = segment.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.eq_ignore_ascii_case("%PATH%") {
            out.extend(existing.iter().cloned());
        } else {
            out.push(trimmed.to_string());
        }
    }
    out
}

/// One VxD entry in the Windows 9x `VMM32.VXD` virtual device driver load list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VxdLoadEntry {
    pub name: String,
    pub device_id: u16,
    pub init_order: u32,
    pub bundled_in_vmm32: bool,
}

/// Ordered Windows 9x `VMM32.VXD` virtual device driver load list.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Vmm32VxdList {
    pub drivers: Vec<VxdLoadEntry>,
}

impl Vmm32VxdList {
    /// Build the core Win9x `VMM32` VxD load list (`vmm`, `vfat`, `vcache`, `vxdldr`,
    /// `configmg`, `ios`, `ifsmgr`, `vmm32`, plus essential system VxDs) and merge
    /// any extra `[386Enh]` `device=` entries from `SYSTEM.INI`.
    pub fn build_win9x(system_ini: Option<&SystemIni>) -> Self {
        let mut drivers = vec![
            VxdLoadEntry {
                name: "vmm".to_string(),
                device_id: 0x0001,
                init_order: 0x0000_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "vmm32".to_string(),
                device_id: 0x0001,
                init_order: 0x0100_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "vxdldr".to_string(),
                device_id: 0x0027,
                init_order: 0x0400_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "configmg".to_string(),
                device_id: 0x0033,
                init_order: 0x0800_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "ios".to_string(),
                device_id: 0x0010,
                init_order: 0x1000_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "vcache".to_string(),
                device_id: 0x048B,
                init_order: 0x2000_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "vfat".to_string(),
                device_id: 0x0486,
                init_order: 0x3000_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "ifsmgr".to_string(),
                device_id: 0x0040,
                init_order: 0x4000_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "vwin32".to_string(),
                device_id: 0x002A,
                init_order: 0x5000_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "vpicd".to_string(),
                device_id: 0x0003,
                init_order: 0x5200_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "vtd".to_string(),
                device_id: 0x0005,
                init_order: 0x5400_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "vkd".to_string(),
                device_id: 0x000D,
                init_order: 0x6000_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "vmouse".to_string(),
                device_id: 0x000C,
                init_order: 0x6100_0000,
                bundled_in_vmm32: true,
            },
            VxdLoadEntry {
                name: "vdd".to_string(),
                device_id: 0x000A,
                init_order: 0x6200_0000,
                bundled_in_vmm32: true,
            },
        ];

        if let Some(sys) = system_ini {
            let mut extra_order = 0x8000_0000u32;
            for dev in &sys.enh_devices {
                let normalized = normalize_vxd_name(dev);
                if !drivers
                    .iter()
                    .any(|d| d.name.eq_ignore_ascii_case(&normalized))
                {
                    drivers.push(VxdLoadEntry {
                        name: normalized,
                        device_id: 0x0000,
                        init_order: extra_order,
                        bundled_in_vmm32: false,
                    });
                    extra_order = extra_order.saturating_add(0x0001_0000);
                }
            }
        }

        drivers.sort_by_key(|d| d.init_order);
        Self { drivers }
    }

    pub fn contains(&self, name: &str) -> bool {
        self.drivers
            .iter()
            .any(|d| d.name.eq_ignore_ascii_case(name))
    }
}

fn normalize_vxd_name(raw: &str) -> String {
    let trimmed = raw.trim().trim_start_matches('*');
    let base = trimmed
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(trimmed);
    let lower = base.to_ascii_lowercase();
    lower
        .strip_suffix(".vxd")
        .or_else(|| lower.strip_suffix(".386"))
        .unwrap_or(&lower)
        .to_string()
}

/// Parsed `SYSTEM.INI` boot and 386 Enhanced mode sections.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemIni {
    pub shell: String,
    pub system_drv: String,
    pub display_drv: String,
    pub keyboard_drv: String,
    pub mouse_drv: String,
    pub enh_devices: Vec<String>,
    pub paging_enabled: bool,
    pub bit32_disk_access: bool,
}

impl SystemIni {
    pub fn default_for(target: OsBootTarget) -> Self {
        let shell = match target {
            OsBootTarget::Win1x => "msdos.exe",
            OsBootTarget::Win3x => "progman.exe",
            OsBootTarget::Win9x => "Explorer.exe",
            _ => "Explorer.exe",
        };
        Self {
            shell: shell.to_string(),
            system_drv: "system.drv".to_string(),
            display_drv: "pnpdrvr.drv".to_string(),
            keyboard_drv: "keyboard.drv".to_string(),
            mouse_drv: "mouse.drv".to_string(),
            enh_devices: vec!["*vpicd".to_string(), "*vtd".to_string()],
            paging_enabled: true,
            bit32_disk_access: true,
        }
    }

    /// Parse `SYSTEM.INI` text.
    pub fn parse(text: &str, target: OsBootTarget) -> Self {
        let mut ini = Self::default_for(target);
        ini.enh_devices.clear();
        let mut section = String::new();

        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                section = line[1..line.len() - 1].trim().to_ascii_lowercase();
                continue;
            }
            let Some(eq) = line.find('=') else {
                continue;
            };
            let key = line[..eq].trim().to_ascii_lowercase();
            let val = line[eq + 1..].trim();

            match section.as_str() {
                "boot" => match key.as_str() {
                    "shell" => ini.shell = val.to_string(),
                    "system.drv" => ini.system_drv = val.to_string(),
                    "display.drv" => ini.display_drv = val.to_string(),
                    "keyboard.drv" => ini.keyboard_drv = val.to_string(),
                    "mouse.drv" => ini.mouse_drv = val.to_string(),
                    _ => {}
                },
                "386enh" => match key.as_str() {
                    "device" => ini.enh_devices.push(val.to_string()),
                    "paging" => ini.paging_enabled = parse_dos_bool(val, true),
                    "32bitdiskaccess" => ini.bit32_disk_access = parse_dos_bool(val, true),
                    _ => {}
                },
                _ => {}
            }
        }
        ini
    }
}

/// Parsed `WIN.INI` startup programs and desktop settings.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct WinIni {
    pub load_programs: Vec<String>,
    pub run_programs: Vec<String>,
    pub wallpaper: Option<String>,
    pub tile_wallpaper: bool,
}

impl WinIni {
    /// Parse `WIN.INI` text.
    pub fn parse(text: &str) -> Self {
        let mut ini = Self::default();
        let mut section = String::new();

        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                section = line[1..line.len() - 1].trim().to_ascii_lowercase();
                continue;
            }
            let Some(eq) = line.find('=') else {
                continue;
            };
            let key = line[..eq].trim().to_ascii_lowercase();
            let val = line[eq + 1..].trim();

            match section.as_str() {
                "windows" => match key.as_str() {
                    "load" => {
                        ini.load_programs = val
                            .split_whitespace()
                            .map(str::to_string)
                            .collect();
                    }
                    "run" => {
                        ini.run_programs = val
                            .split_whitespace()
                            .map(str::to_string)
                            .collect();
                    }
                    _ => {}
                },
                "desktop" => match key.as_str() {
                    "wallpaper" => {
                        if !val.is_empty() && !val.eq_ignore_ascii_case("(None)") {
                            ini.wallpaper = Some(val.to_string());
                        }
                    }
                    "tilewallpaper" => ini.tile_wallpaper = parse_dos_bool(val, false),
                    _ => {}
                },
                _ => {}
            }
        }
        ini
    }
}

/// Complete `IO.SYS` / `WIN.COM` boot plan for DOS, Windows 1.x-3.x, and Windows 9x.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IoSysBootPlan {
    pub target: OsBootTarget,
    pub msdos_sys: MsdosSys,
    pub config_sys: ConfigSys,
    pub autoexec_bat: AutoexecBat,
    pub vmm32_vxds: Vmm32VxdList,
    pub system_ini: SystemIni,
    pub win_ini: WinIni,
    pub launch_gui: bool,
    pub gui_shell: Option<String>,
    pub command_interpreter: String,
}

impl IoSysBootPlan {
    /// Construct a boot plan from parsed DOS/Win9x configuration files.
    pub fn build(
        target: OsBootTarget,
        msdos_sys: MsdosSys,
        config_sys: ConfigSys,
        autoexec_bat: AutoexecBat,
        system_ini: SystemIni,
        win_ini: WinIni,
    ) -> Self {
        let command_interpreter = config_sys
            .shell
            .clone()
            .unwrap_or_else(|| "C:\\COMMAND.COM /P".to_string());

        let vmm32_vxds = match target {
            OsBootTarget::Win9x => Vmm32VxdList::build_win9x(Some(&system_ini)),
            _ => Vmm32VxdList::default(),
        };

        let launch_gui = match target {
            OsBootTarget::Dos => false,
            OsBootTarget::Win9x => msdos_sys.boot_gui && msdos_sys.boot_win,
            OsBootTarget::Win1x | OsBootTarget::Win3x => true,
            _ => msdos_sys.boot_gui,
        };

        let gui_shell = if launch_gui {
            Some(system_ini.shell.clone())
        } else {
            None
        };

        Self {
            target,
            msdos_sys,
            config_sys,
            autoexec_bat,
            vmm32_vxds,
            system_ini,
            win_ini,
            launch_gui,
            gui_shell,
            command_interpreter,
        }
    }

    /// Standard instant-GUI boot plan for a DOS or Windows 1.x/3.x/9x target.
    pub fn standard_for(target: OsBootTarget) -> Self {
        let msdos_sys = MsdosSys::default();
        let config_sys = ConfigSys::parse(
            "DEVICE=C:\\WINDOWS\\HIMEM.SYS\r\n\
             DOS=HIGH,UMB\r\n\
             FILES=60\r\n\
             BUFFERS=30,0\r\n\
             STACKS=9,256\r\n\
             SHELL=C:\\COMMAND.COM /E:1024 /P\r\n",
        );
        let autoexec_bat = AutoexecBat::parse(
            "@ECHO OFF\r\n\
             SET TEMP=C:\\WINDOWS\\TEMP\r\n\
             PATH C:\\WINDOWS;C:\\WINDOWS\\COMMAND\r\n\
             PROMPT $P$G\r\n",
        );
        let system_ini = SystemIni::default_for(target);
        let win_ini = WinIni::default();
        Self::build(
            target,
            msdos_sys,
            config_sys,
            autoexec_bat,
            system_ini,
            win_ini,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_msdos_sys_paths_and_options() {
        let text = "\
[Paths]
WinDir=C:\\WINDOWS
WinBootDir=C:\\WINDOWS
HostWinBootDrv=C

[Options]
BootMulti=1
BootGUI=1
BootDelay=5
Logo=0
DisableLog=1
AutoScan=2
;xxxxxxxx padding line
";
        let msdos = MsdosSys::parse(text);
        assert_eq!(msdos.win_dir, "C:\\WINDOWS");
        assert_eq!(msdos.win_boot_dir, "C:\\WINDOWS");
        assert_eq!(msdos.host_win_boot_drv, "C");
        assert!(msdos.boot_gui);
        assert_eq!(msdos.boot_delay, 5);
        assert!(!msdos.logo);
        assert!(msdos.disable_log);
        assert!(msdos.boot_multi);
        assert_eq!(msdos.auto_scan, 2);
    }

    #[test]
    fn parse_config_sys_directives() {
        let text = "\
REM Memory managers
DEVICE=C:\\DOS\\HIMEM.SYS /TESTMEM:OFF
DEVICEHIGH=/L:1,12048 C:\\DOS\\EMM386.EXE NOEMS
DOS=HIGH,UMB
FILES=80
BUFFERS=30,4
STACKS=9,256
LASTDRIVE=Z
SHELL=C:\\DOS\\COMMAND.COM C:\\DOS\\ /E:512 /P
";
        let cfg = ConfigSys::parse(text);
        assert_eq!(cfg.devices.len(), 2);
        assert_eq!(cfg.devices[0].path, "C:\\DOS\\HIMEM.SYS");
        assert_eq!(cfg.devices[0].args, "/TESTMEM:OFF");
        assert!(!cfg.devices[0].load_high);
        assert_eq!(cfg.devices[1].path, "C:\\DOS\\EMM386.EXE");
        assert_eq!(cfg.devices[1].args, "NOEMS");
        assert!(cfg.devices[1].load_high);
        assert!(cfg.dos_high);
        assert!(cfg.dos_umb);
        assert_eq!(cfg.files, 80);
        assert_eq!(cfg.buffers, (30, 4));
        assert_eq!(cfg.stacks, (9, 256));
        assert_eq!(cfg.lastdrive, Some('Z'));
        assert_eq!(
            cfg.shell.as_deref(),
            Some("C:\\DOS\\COMMAND.COM C:\\DOS\\ /E:512 /P")
        );
    }

    #[test]
    fn parse_autoexec_bat_set_path_prompt_lh_and_win() {
        let text = "\
@ECHO OFF
REM Startup batch
SET BLASTER=A220 I5 D1 H5 T6
PATH C:\\DOS;C:\\WINDOWS
PATH %PATH%;C:\\UTILS
PROMPT $P$G
LH /L:1 C:\\DOS\\MSCDEX.EXE /D:MSCD001
WIN
";
        let bat = AutoexecBat::parse(text);
        assert_eq!(
            bat.env.get("BLASTER").map(String::as_str),
            Some("A220 I5 D1 H5 T6")
        );
        assert_eq!(bat.path_entries, vec!["C:\\DOS", "C:\\WINDOWS", "C:\\UTILS"]);
        assert_eq!(bat.prompt.as_deref(), Some("$P$G"));
        assert_eq!(bat.load_high_programs.len(), 1);
        assert_eq!(bat.load_high_programs[0].0, "C:\\DOS\\MSCDEX.EXE");
        assert_eq!(bat.load_high_programs[0].1, "/D:MSCD001");
        assert!(bat.invokes_win);
    }

    #[test]
    fn win9x_vmm32_vxd_list_and_gui_boot_plan() {
        let sys_ini = SystemIni::parse(
            "[boot]\r\n\
             shell=Explorer.exe\r\n\
             display.drv=vga.drv\r\n\
             [386Enh]\r\n\
             device=*vpicd\r\n\
             device=C:\\WINDOWS\\SYSTEM\\vshare.386\r\n\
             32BitDiskAccess=ON\r\n",
            OsBootTarget::Win9x,
        );
        let win_ini = WinIni::parse(
            "[windows]\r\n\
             load=nwpopup.exe\r\n\
             run=systray.exe\r\n\
             [Desktop]\r\n\
             Wallpaper=clouds.bmp\r\n\
             TileWallpaper=1\r\n",
        );

        let plan = IoSysBootPlan::build(
            OsBootTarget::Win9x,
            MsdosSys::default(),
            ConfigSys::default(),
            AutoexecBat::default(),
            sys_ini,
            win_ini,
        );

        assert!(plan.launch_gui);
        assert_eq!(plan.gui_shell.as_deref(), Some("Explorer.exe"));
        assert_eq!(plan.win_ini.wallpaper.as_deref(), Some("clouds.bmp"));
        assert!(plan.win_ini.tile_wallpaper);
        assert_eq!(plan.win_ini.run_programs, vec!["systray.exe"]);

        for required in [
            "vmm", "vfat", "vcache", "vxdldr", "configmg", "ios", "ifsmgr", "vmm32", "vshare",
        ] {
            assert!(
                plan.vmm32_vxds.contains(required),
                "missing expected VxD {required}"
            );
        }
    }

    #[test]
    fn dos_target_does_not_launch_gui_and_win3x_launches_progman() {
        let dos = IoSysBootPlan::standard_for(OsBootTarget::Dos);
        assert!(!dos.launch_gui);
        assert!(dos.gui_shell.is_none());

        let win3x = IoSysBootPlan::standard_for(OsBootTarget::Win3x);
        assert!(win3x.launch_gui);
        assert_eq!(win3x.gui_shell.as_deref(), Some("progman.exe"));
    }
}
