//! 1:1 optimized Rust ports of `fastfetch`, `top`, and `btop` for Windows.
//!
//! All three utilities share live Windows VM telemetry (`VmSpecs`,
//! `SystemTelemetrySnapshot`) and structured color cell output
//! (`ColoredSpan`) so they render cleanly in `cmd.exe`, `powershell.exe`,
//! `conhost.exe`, and standalone Windows catalog windows.

#![forbid(unsafe_code)]

pub mod btop;
pub mod fastfetch;
pub mod top;

use std::fmt::Write as _;

/// 24-bit sRGB color for truecolor ANSI and direct cell rendering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Rgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Rgb {
    pub const fn new(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }

    pub const fn from_hex(hex: u32) -> Self {
        Self {
            r: ((hex >> 16) & 0xFF) as u8,
            g: ((hex >> 8) & 0xFF) as u8,
            b: (hex & 0xFF) as u8,
        }
    }
}

/// Terminal foreground or background color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AnsiColor {
    Default,
    Black,
    Red,
    Green,
    Yellow,
    Blue,
    Magenta,
    Cyan,
    White,
    BrightBlack,
    BrightRed,
    BrightGreen,
    BrightYellow,
    BrightBlue,
    BrightMagenta,
    BrightCyan,
    BrightWhite,
    Rgb(Rgb),
}

impl AnsiColor {
    /// Emits the ANSI SGR foreground sequence for this color.
    pub fn fg_ansi(self) -> String {
        match self {
            Self::Default => "\x1b[39m".to_string(),
            Self::Black => "\x1b[30m".to_string(),
            Self::Red => "\x1b[31m".to_string(),
            Self::Green => "\x1b[32m".to_string(),
            Self::Yellow => "\x1b[33m".to_string(),
            Self::Blue => "\x1b[34m".to_string(),
            Self::Magenta => "\x1b[35m".to_string(),
            Self::Cyan => "\x1b[36m".to_string(),
            Self::White => "\x1b[37m".to_string(),
            Self::BrightBlack => "\x1b[90m".to_string(),
            Self::BrightRed => "\x1b[91m".to_string(),
            Self::BrightGreen => "\x1b[92m".to_string(),
            Self::BrightYellow => "\x1b[93m".to_string(),
            Self::BrightBlue => "\x1b[94m".to_string(),
            Self::BrightMagenta => "\x1b[95m".to_string(),
            Self::BrightCyan => "\x1b[96m".to_string(),
            Self::BrightWhite => "\x1b[97m".to_string(),
            Self::Rgb(c) => format!("\x1b[38;2;{};{};{}m", c.r, c.g, c.b),
        }
    }

    /// Emits the ANSI SGR background sequence for this color.
    pub fn bg_ansi(self) -> String {
        match self {
            Self::Default => "\x1b[49m".to_string(),
            Self::Black => "\x1b[40m".to_string(),
            Self::Red => "\x1b[41m".to_string(),
            Self::Green => "\x1b[42m".to_string(),
            Self::Yellow => "\x1b[43m".to_string(),
            Self::Blue => "\x1b[44m".to_string(),
            Self::Magenta => "\x1b[45m".to_string(),
            Self::Cyan => "\x1b[46m".to_string(),
            Self::White => "\x1b[47m".to_string(),
            Self::BrightBlack => "\x1b[100m".to_string(),
            Self::BrightRed => "\x1b[101m".to_string(),
            Self::BrightGreen => "\x1b[102m".to_string(),
            Self::BrightYellow => "\x1b[103m".to_string(),
            Self::BrightBlue => "\x1b[104m".to_string(),
            Self::BrightMagenta => "\x1b[105m".to_string(),
            Self::BrightCyan => "\x1b[106m".to_string(),
            Self::BrightWhite => "\x1b[107m".to_string(),
            Self::Rgb(c) => format!("\x1b[48;2;{};{};{}m", c.r, c.g, c.b),
        }
    }

    /// Converts standard ANSI colors to a canonical Windows Terminal RGB value.
    pub const fn to_rgb(self) -> Rgb {
        match self {
            Self::Default | Self::White => Rgb::new(204, 204, 204),
            Self::Black => Rgb::new(12, 12, 12),
            Self::Red => Rgb::new(197, 15, 31),
            Self::Green => Rgb::new(19, 161, 14),
            Self::Yellow => Rgb::new(193, 156, 0),
            Self::Blue => Rgb::new(0, 55, 218),
            Self::Magenta => Rgb::new(136, 23, 152),
            Self::Cyan => Rgb::new(58, 150, 221),
            Self::BrightBlack => Rgb::new(118, 118, 118),
            Self::BrightRed => Rgb::new(231, 72, 86),
            Self::BrightGreen => Rgb::new(22, 198, 12),
            Self::BrightYellow => Rgb::new(249, 241, 165),
            Self::BrightBlue => Rgb::new(59, 120, 255),
            Self::BrightMagenta => Rgb::new(180, 0, 158),
            Self::BrightCyan => Rgb::new(97, 214, 214),
            Self::BrightWhite => Rgb::new(242, 242, 242),
            Self::Rgb(c) => c,
        }
    }
}

/// A styled text run inside a terminal output line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColoredSpan {
    pub text: String,
    pub fg: AnsiColor,
    pub bg: Option<AnsiColor>,
    pub bold: bool,
    pub dim: bool,
    pub reverse: bool,
}

impl ColoredSpan {
    pub fn plain(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            fg: AnsiColor::Default,
            bg: None,
            bold: false,
            dim: false,
            reverse: false,
        }
    }

    pub fn fg(text: impl Into<String>, fg: AnsiColor) -> Self {
        Self {
            text: text.into(),
            fg,
            bg: None,
            bold: false,
            dim: false,
            reverse: false,
        }
    }

    pub fn bold_fg(text: impl Into<String>, fg: AnsiColor) -> Self {
        Self {
            text: text.into(),
            fg,
            bg: None,
            bold: true,
            dim: false,
            reverse: false,
        }
    }

    pub fn with_bg(mut self, bg: AnsiColor) -> Self {
        self.bg = Some(bg);
        self
    }

    pub fn with_bold(mut self, bold: bool) -> Self {
        self.bold = bold;
        self
    }

    pub fn with_dim(mut self, dim: bool) -> Self {
        self.dim = dim;
        self
    }

    pub fn with_reverse(mut self, reverse: bool) -> Self {
        self.reverse = reverse;
        self
    }

    /// Serializes this span with ANSI SGR escapes followed by reset.
    pub fn to_ansi(&self) -> String {
        if self.text.is_empty() {
            return String::new();
        }
        let has_style = self.fg != AnsiColor::Default
            || self.bg.is_some()
            || self.bold
            || self.dim
            || self.reverse;
        if !has_style {
            return self.text.clone();
        }
        let mut out = String::with_capacity(self.text.len() + 24);
        if self.bold {
            out.push_str("\x1b[1m");
        }
        if self.dim {
            out.push_str("\x1b[2m");
        }
        if self.reverse {
            out.push_str("\x1b[7m");
        }
        if self.fg != AnsiColor::Default {
            out.push_str(&self.fg.fg_ansi());
        }
        if let Some(bg) = self.bg {
            out.push_str(&bg.bg_ansi());
        }
        out.push_str(&self.text);
        out.push_str("\x1b[0m");
        out
    }
}

/// Renders a row of colored spans into a plain string without ANSI escapes.
pub fn spans_to_plain(spans: &[ColoredSpan]) -> String {
    let cap: usize = spans.iter().map(|s| s.text.len()).sum();
    let mut out = String::with_capacity(cap);
    for span in spans {
        out.push_str(&span.text);
    }
    out
}

/// Renders a row of colored spans into a single ANSI-escaped line.
pub fn spans_to_ansi(spans: &[ColoredSpan]) -> String {
    let mut out = String::new();
    for span in spans {
        out.push_str(&span.to_ansi());
    }
    out
}

/// Windows edition preset driving authentic logos, kernels, themes, and defaults.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win11,
    Win10,
    Win81,
    Win7,
    Vista,
    WinXp,
    Win2000,
    WinNt4,
    Win98,
    Win95,
    Win31,
}

impl WindowsEdition {
    pub const fn os_name(self) -> &'static str {
        match self {
            Self::Win11 => "Windows 11 Pro 24H2 x86_64",
            Self::Win10 => "Windows 10 Pro 22H2 x86_64",
            Self::Win81 => "Windows 8.1 Pro x86_64",
            Self::Win7 => "Windows 7 Ultimate SP1 x86_64",
            Self::Vista => "Windows Vista Ultimate SP2 x86_64",
            Self::WinXp => "Windows XP Professional SP3 x86",
            Self::Win2000 => "Windows 2000 Professional SP4 x86",
            Self::WinNt4 => "Windows NT 4.0 Workstation SP6a x86",
            Self::Win98 => "Windows 98 Second Edition",
            Self::Win95 => "Windows 95 OSR2",
            Self::Win31 => "Windows 3.11 for Workgroups",
        }
    }

    pub const fn kernel_version(self) -> &'static str {
        match self {
            Self::Win11 => "NT 10.0.22631",
            Self::Win10 => "NT 10.0.19045",
            Self::Win81 => "NT 6.3.9600",
            Self::Win7 => "NT 6.1.7601",
            Self::Vista => "NT 6.0.6002",
            Self::WinXp => "NT 5.1.2600",
            Self::Win2000 => "NT 5.0.2195",
            Self::WinNt4 => "NT 4.0.1381",
            Self::Win98 => "4.10.2222",
            Self::Win95 => "4.00.950",
            Self::Win31 => "3.11",
        }
    }

    pub const fn de_name(self) -> &'static str {
        match self {
            Self::Win11 => "Fluent",
            Self::Win10 => "Fluent",
            Self::Win81 => "Metro",
            Self::Win7 => "Aero",
            Self::Vista => "Aero",
            Self::WinXp => "Luna",
            Self::Win2000 | Self::WinNt4 | Self::Win98 | Self::Win95 => "Classic",
            Self::Win31 => "Program Manager",
        }
    }

    pub const fn wm_name(self) -> &'static str {
        match self {
            Self::Win11 | Self::Win10 | Self::Win81 | Self::Win7 | Self::Vista => {
                "Desktop Window Manager"
            }
            Self::WinXp | Self::Win2000 | Self::WinNt4 => "DWM / Win32k",
            Self::Win98 | Self::Win95 | Self::Win31 => "USER32 / GDI",
        }
    }

    pub const fn theme_name(self) -> &'static str {
        match self {
            Self::Win11 => "Windows 11 Dark (Mica)",
            Self::Win10 => "Windows 10 Dark",
            Self::Win81 => "Windows 8.1 Default",
            Self::Win7 => "Aero Glass",
            Self::Vista => "Windows Vista Aero",
            Self::WinXp => "Luna Blue",
            Self::Win2000 => "Windows Standard",
            Self::WinNt4 => "Windows NT Classic",
            Self::Win98 => "Windows 98 Classic",
            Self::Win95 => "Windows 95 Standard",
            Self::Win31 => "Windows 3.1 Default",
        }
    }

    pub const fn default_shell(self) -> &'static str {
        match self {
            Self::Win11 | Self::Win10 => "PowerShell 7.4",
            Self::Win81 | Self::Win7 | Self::Vista | Self::WinXp | Self::Win2000 | Self::WinNt4 => {
                "cmd.exe"
            }
            Self::Win98 | Self::Win95 | Self::Win31 => "COMMAND.COM",
        }
    }

    pub const fn default_terminal(self) -> &'static str {
        match self {
            Self::Win11 => "Windows Terminal",
            Self::Win10 | Self::Win81 | Self::Win7 | Self::Vista | Self::WinXp | Self::Win2000
            | Self::WinNt4 => "conhost.exe",
            Self::Win98 | Self::Win95 | Self::Win31 => "WINOLDAP.MOD",
        }
    }

    pub const fn accent_color(self) -> AnsiColor {
        match self {
            Self::Win11 | Self::Win10 | Self::Win81 => AnsiColor::Rgb(Rgb::from_hex(0x00A4EF)),
            Self::Win7 | Self::Vista => AnsiColor::Rgb(Rgb::from_hex(0x00A4EF)),
            Self::WinXp => AnsiColor::Rgb(Rgb::from_hex(0x7FBA00)),
            Self::Win2000 | Self::WinNt4 | Self::Win98 | Self::Win95 | Self::Win31 => {
                AnsiColor::BrightCyan
            }
        }
    }
}

/// Live VM hardware and OS telemetry passed to `fastfetch` and TUI headers.
#[derive(Debug, Clone)]
pub struct VmSpecs {
    pub user: String,
    pub host: String,
    pub edition: WindowsEdition,
    pub os: String,
    pub machine_host: String,
    pub kernel: String,
    pub uptime_secs: u64,
    pub packages_vab: u32,
    pub packages_electron: u32,
    pub shell: String,
    pub display_width: u32,
    pub display_height: u32,
    pub display_refresh_hz: u32,
    pub de: String,
    pub wm: String,
    pub theme: String,
    pub terminal: String,
    pub cpu_model: String,
    pub cpu_cores: u32,
    pub cpu_freq_mhz: u32,
    pub gpu: String,
    pub mem_used_mib: u64,
    pub mem_total_mib: u64,
    pub disk_drive: String,
    pub disk_used_gib: f64,
    pub disk_total_gib: f64,
    pub local_ip: String,
}

impl VmSpecs {
    pub fn for_edition(edition: WindowsEdition) -> Self {
        let (mem_used_mib, mem_total_mib, cpu_cores) = match edition {
            WindowsEdition::Win11 | WindowsEdition::Win10 => (1420, 4096, 8),
            WindowsEdition::Win81 | WindowsEdition::Win7 | WindowsEdition::Vista => (864, 2048, 4),
            WindowsEdition::WinXp | WindowsEdition::Win2000 | WindowsEdition::WinNt4 => {
                (192, 512, 2)
            }
            WindowsEdition::Win98 | WindowsEdition::Win95 | WindowsEdition::Win31 => (24, 128, 1),
        };
        Self {
            user: "Darcy Reed".to_string(),
            host: "VIBEOS-VM".to_string(),
            edition,
            os: edition.os_name().to_string(),
            machine_host: "vibeBox Virtual Machine".to_string(),
            kernel: edition.kernel_version().to_string(),
            uptime_secs: 4925,
            packages_vab: 104,
            packages_electron: 7,
            shell: edition.default_shell().to_string(),
            display_width: 1024,
            display_height: 768,
            display_refresh_hz: 60,
            de: edition.de_name().to_string(),
            wm: edition.wm_name().to_string(),
            theme: edition.theme_name().to_string(),
            terminal: edition.default_terminal().to_string(),
            cpu_model: format!("vibeBox x86_64 Virtual CPU ({cpu_cores}) @ 3.80 GHz"),
            cpu_cores,
            cpu_freq_mhz: 3800,
            gpu: "vibeBox WDDM Virtual Adapter".to_string(),
            mem_used_mib,
            mem_total_mib,
            disk_drive: "C:".to_string(),
            disk_used_gib: 18.4,
            disk_total_gib: 64.0,
            local_ip: "vibeDOS Ethernet 10.0.2.15 (Infinite)".to_string(),
        }
    }
}

impl Default for VmSpecs {
    fn default() -> Self {
        Self::for_edition(WindowsEdition::Win11)
    }
}

/// Process scheduling state shown in `top` and `btop`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ProcessState {
    Running,
    Sleeping,
    Idle,
    Stopped,
    Zombie,
}

impl ProcessState {
    pub const fn code(self) -> char {
        match self {
            Self::Running => 'R',
            Self::Sleeping => 'S',
            Self::Idle => 'I',
            Self::Stopped => 'T',
            Self::Zombie => 'Z',
        }
    }
}

/// One sampled process row for `top` and `btop`.
#[derive(Debug, Clone)]
pub struct ProcessSample {
    pub pid: u32,
    pub ppid: u32,
    pub user: String,
    pub priority: i32,
    pub nice: i32,
    pub virt_kib: u64,
    pub res_kib: u64,
    pub shr_kib: u64,
    pub state: ProcessState,
    pub cpu_pct: f32,
    pub mem_pct: f32,
    pub cpu_time_cs: u64,
    pub threads: u32,
    pub command: String,
}

/// Disk volume utilization sample.
#[derive(Debug, Clone)]
pub struct DiskSample {
    pub mount: String,
    pub label: String,
    pub used_gib: f64,
    pub total_gib: f64,
    pub read_kib_s: f64,
    pub write_kib_s: f64,
}

/// Unified system telemetry snapshot consumed by `top` and `btop`.
#[derive(Debug, Clone)]
pub struct SystemTelemetrySnapshot {
    pub edition: WindowsEdition,
    pub clock_hms: (u8, u8, u8),
    pub uptime_secs: u64,
    pub users: u32,
    pub load_avg: [f32; 3],
    pub cpu_us: f32,
    pub cpu_sy: f32,
    pub cpu_ni: f32,
    pub cpu_id: f32,
    pub cpu_wa: f32,
    pub cpu_hi: f32,
    pub cpu_si: f32,
    pub cpu_st: f32,
    pub per_core_pct: Vec<f32>,
    pub cpu_model: String,
    pub cpu_freq_mhz: u32,
    pub mem_total_mib: f64,
    pub mem_free_mib: f64,
    pub mem_used_mib: f64,
    pub mem_buff_cache_mib: f64,
    pub mem_avail_mib: f64,
    pub swap_total_mib: f64,
    pub swap_free_mib: f64,
    pub swap_used_mib: f64,
    pub disks: Vec<DiskSample>,
    pub net_iface: String,
    pub net_ip: String,
    pub net_rx_kib_s: f64,
    pub net_tx_kib_s: f64,
    pub net_rx_total_mib: f64,
    pub net_tx_total_mib: f64,
    pub processes: Vec<ProcessSample>,
    tick_counter: u64,
}

impl SystemTelemetrySnapshot {
    pub fn default_windows_vm(edition: WindowsEdition) -> Self {
        let specs = VmSpecs::for_edition(edition);
        let total = specs.mem_total_mib as f64;
        let used = specs.mem_used_mib as f64;
        let buff_cache = (total * 0.14).round();
        let free = (total - used - buff_cache).max(0.0);
        let avail = (free + buff_cache * 0.85).min(total);
        let cores = specs.cpu_cores.max(1) as usize;
        let mut per_core_pct = Vec::with_capacity(cores);
        for i in 0..cores {
            let base = 11.0 + ((i as f32 * 7.3) % 29.0);
            per_core_pct.push(base);
        }
        let processes = vec![
            ProcessSample {
                pid: 4,
                ppid: 0,
                user: "SYSTEM".to_string(),
                priority: 8,
                nice: 0,
                virt_kib: 65_536,
                res_kib: 14_336,
                shr_kib: 4_096,
                state: ProcessState::Running,
                cpu_pct: 1.8,
                mem_pct: 0.3,
                cpu_time_cs: 8_420,
                threads: 48,
                command: "System".to_string(),
            },
            ProcessSample {
                pid: 312,
                ppid: 4,
                user: "SYSTEM".to_string(),
                priority: 11,
                nice: 0,
                virt_kib: 18_432,
                res_kib: 4_212,
                shr_kib: 2_048,
                state: ProcessState::Sleeping,
                cpu_pct: 0.0,
                mem_pct: 0.1,
                cpu_time_cs: 110,
                threads: 4,
                command: "smss.exe".to_string(),
            },
            ProcessSample {
                pid: 488,
                ppid: 312,
                user: "SYSTEM".to_string(),
                priority: 13,
                nice: 0,
                virt_kib: 72_192,
                res_kib: 12_800,
                shr_kib: 6_144,
                state: ProcessState::Sleeping,
                cpu_pct: 0.4,
                mem_pct: 0.3,
                cpu_time_cs: 940,
                threads: 14,
                command: "csrss.exe".to_string(),
            },
            ProcessSample {
                pid: 596,
                ppid: 312,
                user: "SYSTEM".to_string(),
                priority: 13,
                nice: 0,
                virt_kib: 52_224,
                res_kib: 9_600,
                shr_kib: 4_800,
                state: ProcessState::Sleeping,
                cpu_pct: 0.1,
                mem_pct: 0.2,
                cpu_time_cs: 310,
                threads: 5,
                command: "wininit.exe".to_string(),
            },
            ProcessSample {
                pid: 704,
                ppid: 596,
                user: "SYSTEM".to_string(),
                priority: 9,
                nice: 0,
                virt_kib: 94_208,
                res_kib: 19_456,
                shr_kib: 8_192,
                state: ProcessState::Sleeping,
                cpu_pct: 0.3,
                mem_pct: 0.5,
                cpu_time_cs: 1_240,
                threads: 12,
                command: "services.exe".to_string(),
            },
            ProcessSample {
                pid: 748,
                ppid: 596,
                user: "SYSTEM".to_string(),
                priority: 9,
                nice: 0,
                virt_kib: 112_640,
                res_kib: 28_672,
                shr_kib: 11_264,
                state: ProcessState::Sleeping,
                cpu_pct: 0.2,
                mem_pct: 0.7,
                cpu_time_cs: 1_510,
                threads: 11,
                command: "lsass.exe".to_string(),
            },
            ProcessSample {
                pid: 924,
                ppid: 704,
                user: "SYSTEM".to_string(),
                priority: 8,
                nice: 0,
                virt_kib: 245_760,
                res_kib: 64_512,
                shr_kib: 24_576,
                state: ProcessState::Sleeping,
                cpu_pct: 1.4,
                mem_pct: 1.5,
                cpu_time_cs: 4_890,
                threads: 26,
                command: "svchost.exe -k netsvcs".to_string(),
            },
            ProcessSample {
                pid: 1120,
                ppid: 596,
                user: "DWM-1".to_string(),
                priority: 13,
                nice: -2,
                virt_kib: 614_400,
                res_kib: 184_320,
                shr_kib: 65_536,
                state: ProcessState::Running,
                cpu_pct: 8.6,
                mem_pct: 4.4,
                cpu_time_cs: 19_420,
                threads: 19,
                command: "dwm.exe".to_string(),
            },
            ProcessSample {
                pid: 1648,
                ppid: 596,
                user: "darcy".to_string(),
                priority: 8,
                nice: 0,
                virt_kib: 892_928,
                res_kib: 262_144,
                shr_kib: 98_304,
                state: ProcessState::Sleeping,
                cpu_pct: 4.2,
                mem_pct: 6.2,
                cpu_time_cs: 14_230,
                threads: 34,
                command: "explorer.exe".to_string(),
            },
            ProcessSample {
                pid: 2048,
                ppid: 1648,
                user: "darcy".to_string(),
                priority: 8,
                nice: 0,
                virt_kib: 312_320,
                res_kib: 76_800,
                shr_kib: 28_672,
                state: ProcessState::Sleeping,
                cpu_pct: 2.1,
                mem_pct: 1.8,
                cpu_time_cs: 3_120,
                threads: 9,
                command: "WindowsTerminal.exe".to_string(),
            },
            ProcessSample {
                pid: 2216,
                ppid: 2048,
                user: "darcy".to_string(),
                priority: 8,
                nice: 0,
                virt_kib: 148_480,
                res_kib: 42_496,
                shr_kib: 16_384,
                state: ProcessState::Sleeping,
                cpu_pct: 0.7,
                mem_pct: 1.0,
                cpu_time_cs: 1_190,
                threads: 6,
                command: "conhost.exe".to_string(),
            },
            ProcessSample {
                pid: 2480,
                ppid: 2048,
                user: "darcy".to_string(),
                priority: 8,
                nice: 0,
                virt_kib: 421_888,
                res_kib: 118_784,
                shr_kib: 36_864,
                state: ProcessState::Sleeping,
                cpu_pct: 1.9,
                mem_pct: 2.8,
                cpu_time_cs: 2_650,
                threads: 15,
                command: "pwsh.exe".to_string(),
            },
            ProcessSample {
                pid: 2712,
                ppid: 2480,
                user: "darcy".to_string(),
                priority: 8,
                nice: 0,
                virt_kib: 61_440,
                res_kib: 11_264,
                shr_kib: 4_096,
                state: ProcessState::Sleeping,
                cpu_pct: 0.2,
                mem_pct: 0.3,
                cpu_time_cs: 420,
                threads: 2,
                command: "cmd.exe".to_string(),
            },
            ProcessSample {
                pid: 3104,
                ppid: 704,
                user: "SYSTEM".to_string(),
                priority: 6,
                nice: 4,
                virt_kib: 384_000,
                res_kib: 94_208,
                shr_kib: 22_528,
                state: ProcessState::Idle,
                cpu_pct: 0.5,
                mem_pct: 2.2,
                cpu_time_cs: 6_110,
                threads: 13,
                command: "SearchIndexer.exe".to_string(),
            },
            ProcessSample {
                pid: 3580,
                ppid: 2480,
                user: "darcy".to_string(),
                priority: 8,
                nice: 0,
                virt_kib: 98_304,
                res_kib: 24_576,
                shr_kib: 8_192,
                state: ProcessState::Running,
                cpu_pct: 1.5,
                mem_pct: 0.6,
                cpu_time_cs: 680,
                threads: 4,
                command: "btop.exe".to_string(),
            },
        ];

        Self {
            edition,
            clock_hms: (14, 32, 8),
            uptime_secs: specs.uptime_secs,
            users: 1,
            load_avg: [0.42, 0.38, 0.31],
            cpu_us: 14.2,
            cpu_sy: 5.8,
            cpu_ni: 0.2,
            cpu_id: 79.1,
            cpu_wa: 0.4,
            cpu_hi: 0.1,
            cpu_si: 0.2,
            cpu_st: 0.0,
            per_core_pct,
            cpu_model: specs.cpu_model,
            cpu_freq_mhz: specs.cpu_freq_mhz,
            mem_total_mib: total,
            mem_free_mib: free,
            mem_used_mib: used,
            mem_buff_cache_mib: buff_cache,
            mem_avail_mib: avail,
            swap_total_mib: 2048.0,
            swap_free_mib: 1920.0,
            swap_used_mib: 128.0,
            disks: vec![DiskSample {
                mount: "C:\\".to_string(),
                label: "Windows".to_string(),
                used_gib: specs.disk_used_gib,
                total_gib: specs.disk_total_gib,
                read_kib_s: 248.0,
                write_kib_s: 92.0,
            }],
            net_iface: "vibeDOS Ethernet".to_string(),
            net_ip: "10.0.2.15".to_string(),
            net_rx_kib_s: 412.6,
            net_tx_kib_s: 84.3,
            net_rx_total_mib: 184.5,
            net_tx_total_mib: 42.1,
            processes,
            tick_counter: 0,
        }
    }

    /// Total aggregate CPU utilization percentage in `0.0..=100.0`.
    pub fn total_cpu_pct(&self) -> f32 {
        (100.0 - self.cpu_id).clamp(0.0, 100.0)
    }

    /// Advances deterministic telemetry counters for interactive refresh ticks.
    pub fn tick(&mut self, elapsed_ms: u64) {
        self.tick_counter = self.tick_counter.wrapping_add(1);
        let secs = (elapsed_ms / 1000).max(1);
        self.uptime_secs = self.uptime_secs.saturating_add(secs);

        let total_sec = (self.clock_hms.0 as u64) * 3600
            + (self.clock_hms.1 as u64) * 60
            + (self.clock_hms.2 as u64)
            + secs;
        self.clock_hms = (
            ((total_sec / 3600) % 24) as u8,
            ((total_sec / 60) % 60) as u8,
            (total_sec % 60) as u8,
        );

        let phase = self.tick_counter as f32;
        let mut core_sum = 0.0f32;
        for (idx, core) in self.per_core_pct.iter_mut().enumerate() {
            let wave = ((phase * 0.55 + idx as f32 * 1.1).sin() * 14.0)
                + ((phase * 0.23 + idx as f32 * 0.7).cos() * 7.0);
            *core = (22.0 + wave + (idx as f32 * 2.5) % 15.0).clamp(2.0, 96.0);
            core_sum += *core;
        }
        let avg_busy = if self.per_core_pct.is_empty() {
            18.0
        } else {
            core_sum / self.per_core_pct.len() as f32
        };
        self.cpu_us = (avg_busy * 0.72).clamp(0.5, 95.0);
        self.cpu_sy = (avg_busy * 0.24).clamp(0.2, 40.0);
        self.cpu_wa = (avg_busy * 0.03).clamp(0.0, 10.0);
        self.cpu_si = (avg_busy * 0.01).clamp(0.0, 5.0);
        self.cpu_id = (100.0 - self.cpu_us - self.cpu_sy - self.cpu_ni - self.cpu_wa - self.cpu_hi - self.cpu_si - self.cpu_st)
            .clamp(0.0, 100.0);

        let rx_wave = (phase * 0.6).sin() as f64 * 240.0 + (phase * 0.17).cos() as f64 * 110.0;
        let tx_wave = (phase * 0.45).cos() as f64 * 65.0 + (phase * 0.21).sin() as f64 * 28.0;
        self.net_rx_kib_s = (420.0 + rx_wave).max(12.0);
        self.net_tx_kib_s = (95.0 + tx_wave).max(4.0);
        self.net_rx_total_mib += (self.net_rx_kib_s * secs as f64) / 1024.0;
        self.net_tx_total_mib += (self.net_tx_kib_s * secs as f64) / 1024.0;

        for (i, proc_item) in self.processes.iter_mut().enumerate() {
            if proc_item.state == ProcessState::Running {
                proc_item.cpu_time_cs = proc_item
                    .cpu_time_cs
                    .saturating_add((proc_item.cpu_pct as u64).max(1) * secs);
            }
            let jitter = ((phase * 0.7 + i as f32).sin() * 0.6) as f32;
            proc_item.cpu_pct = (proc_item.cpu_pct + jitter).clamp(0.0, 99.9);
        }
    }
}

impl Default for SystemTelemetrySnapshot {
    fn default() -> Self {
        Self::default_windows_vm(WindowsEdition::Win11)
    }
}

/// Interactive keyboard input shared by `top` and `btop`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum KeyEvent {
    Char(char),
    Up,
    Down,
    Left,
    Right,
    PageUp,
    PageDown,
    Home,
    End,
    Enter,
    Escape,
    Backspace,
    Tab,
}

/// Formats an uptime duration in seconds into human-readable fastfetch form.
pub fn format_uptime_long(uptime_secs: u64) -> String {
    let days = uptime_secs / 86_400;
    let hours = (uptime_secs % 86_400) / 3_600;
    let mins = (uptime_secs % 3_600) / 60;
    let secs = uptime_secs % 60;
    let mut parts = Vec::new();
    if days > 0 {
        parts.push(format!("{days} {}", if days == 1 { "day" } else { "days" }));
    }
    if hours > 0 {
        parts.push(format!(
            "{hours} {}",
            if hours == 1 { "hour" } else { "hours" }
        ));
    }
    if mins > 0 {
        parts.push(format!("{mins} {}", if mins == 1 { "min" } else { "mins" }));
    }
    if parts.is_empty() {
        parts.push(format!("{secs} {}", if secs == 1 { "sec" } else { "secs" }));
    }
    parts.join(", ")
}

/// Formats uptime for `top` header (`X days, HH:MM` or `HH:MM` or `N min`).
pub fn format_uptime_top(uptime_secs: u64) -> String {
    let days = uptime_secs / 86_400;
    let hours = (uptime_secs % 86_400) / 3_600;
    let mins = (uptime_secs % 3_600) / 60;
    let mut out = String::new();
    if days > 0 {
        let _ = write!(
            out,
            "{days} {}, ",
            if days == 1 { "day" } else { "days" }
        );
    }
    if hours > 0 {
        let _ = write!(out, "{hours:2}:{mins:02}");
    } else {
        let _ = write!(out, "{mins} min");
    }
    out
}

/// Formats centiseconds as `M:SS.cc` for `top` `TIME+`.
pub fn format_time_plus(cs: u64) -> String {
    let total_secs = cs / 100;
    let rem_cs = cs % 100;
    let mins = total_secs / 60;
    let secs = total_secs % 60;
    format!("{mins}:{secs:02}.{rem_cs:02}")
}

/// Formats KiB into compact human-readable memory string for `btop` `MemB`.
pub fn format_kib_compact(kib: u64) -> String {
    if kib >= 1_048_576 {
        format!("{:.1}G", kib as f64 / 1_048_576.0)
    } else if kib >= 1024 {
        format!("{:.0}M", kib as f64 / 1024.0)
    } else {
        format!("{kib}K")
    }
}

/// Unified CLI execution result for `cmd.exe` / `powershell.exe` dispatch.
#[derive(Debug, Clone)]
pub struct CliToolOutput {
    pub plain_lines: Vec<String>,
    pub ansi_lines: Vec<String>,
    pub colored_rows: Vec<Vec<ColoredSpan>>,
    pub exit_code: i32,
}

/// Dispatches `fastfetch`, `top`, or `btop` by command name for shell integration.
pub fn dispatch_cli_tool(
    command: &str,
    args: &[&str],
    specs: &VmSpecs,
    snapshot: &mut SystemTelemetrySnapshot,
) -> Option<CliToolOutput> {
    let lower = command.to_ascii_lowercase();
    let stem = lower.strip_suffix(".exe").unwrap_or(&lower);
    match stem {
        "fastfetch" => {
            let out = fastfetch::run_fastfetch(args, specs);
            Some(CliToolOutput {
                plain_lines: out.plain_lines,
                ansi_lines: out.ansi_lines,
                colored_rows: out.colored_rows,
                exit_code: out.exit_code,
            })
        }
        "top" => {
            let out = top::run_top_cli(args, snapshot);
            Some(CliToolOutput {
                plain_lines: out.plain_lines,
                ansi_lines: out.ansi_lines,
                colored_rows: out.colored_rows,
                exit_code: out.exit_code,
            })
        }
        "btop" | "btop++" => {
            let out = btop::run_btop_cli(args, snapshot);
            Some(CliToolOutput {
                plain_lines: out.plain_lines,
                ansi_lines: out.ansi_lines,
                colored_rows: out.colored_rows,
                exit_code: out.exit_code,
            })
        }
        _ => None,
    }
}
