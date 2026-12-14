//! 1:1 Rust port of `fastfetch.exe` with authentic per-edition Windows logos,
//! live VM telemetry modules, JSON output, and structured `ColoredSpan` rows.
//!
//! PORT-REF: fastfetch:src/logo/builtin.c:windows_logos
//! PORT-REF: fastfetch:src/fastfetch.c:main

#![forbid(unsafe_code)]

use std::fmt::Write as _;

use super::{
    format_uptime_long, spans_to_ansi, spans_to_plain, AnsiColor, ColoredSpan, Rgb, VmSpecs,
    WindowsEdition,
};

pub const FASTFETCH_VERSION: &str = "fastfetch 2.34.0 (vibeOS x86_64)";

const WIN_BLUE: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0x00A4EF));
const WIN_RED: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0xF25022));
const WIN_GREEN: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0x7FBA00));
const WIN_YELLOW: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0xFFB900));

/// Official Windows ASCII logo family matching fastfetch's built-in logos.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LogoKind {
    Win11,
    Win10,
    Win7,
    WinXp,
    Win2k,
    None,
}

impl LogoKind {
    pub fn from_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Win11 => Self::Win11,
            WindowsEdition::Win10 | WindowsEdition::Win81 => Self::Win10,
            WindowsEdition::Win7 | WindowsEdition::Vista => Self::Win7,
            WindowsEdition::WinXp => Self::WinXp,
            WindowsEdition::Win2000
            | WindowsEdition::WinNt4
            | WindowsEdition::Win98
            | WindowsEdition::Win95
            | WindowsEdition::Win31 => Self::Win2k,
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "win11" | "windows11" | "windows_11" | "11" => Some(Self::Win11),
            "win10" | "windows10" | "windows_10" | "win8" | "win81" | "windows_8" | "10" => {
                Some(Self::Win10)
            }
            "win7" | "windows7" | "windows_7" | "vista" | "7" => Some(Self::Win7),
            "winxp" | "windowsxp" | "windows_xp" | "xp" => Some(Self::WinXp),
            "win2k" | "win2000" | "windows2000" | "win98" | "win95" | "winnt4" | "win31"
            | "classic" | "2k" => Some(Self::Win2k),
            "none" | "off" => Some(Self::None),
            _ => None,
        }
    }

    pub const fn canonical_name(self) -> &'static str {
        match self {
            Self::Win11 => "win11",
            Self::Win10 => "win10",
            Self::Win7 => "win7",
            Self::WinXp => "winxp",
            Self::Win2k => "win2k",
            Self::None => "none",
        }
    }
}

/// Official fastfetch Windows 11 flat 4-pane square logo (`#00A4EF`).
const LOGO_WIN11: &[&str] = &[
    "$3################  ################",
    "$3################  ################",
    "$3################  ################",
    "$3################  ################",
    "$3################  ################",
    "$3################  ################",
    "$3################  ################",
    "                                    ",
    "$3################  ################",
    "$3################  ################",
    "$3################  ################",
    "$3################  ################",
    "$3################  ################",
    "$3################  ################",
    "$3################  ################",
];

/// Official fastfetch Windows 10 / 8.1 slanted 4-pane perspective logo (`#00A4EF`).
const LOGO_WIN10: &[&str] = &[
    "$3                                ..,",
    "$3                    ....,,:;+ccllll",
    "$3      ...,,+:;  cllllllllllllllllll",
    "$3,cclllllllllll  lllllllllllllllllll",
    "$3llllllllllllll  lllllllllllllllllll",
    "$3llllllllllllll  lllllllllllllllllll",
    "$3llllllllllllll  lllllllllllllllllll",
    "$3llllllllllllll  lllllllllllllllllll",
    "$3llllllllllllll  lllllllllllllllllll",
    "                                     ",
    "$3llllllllllllll  lllllllllllllllllll",
    "$3llllllllllllll  lllllllllllllllllll",
    "$3llllllllllllll  lllllllllllllllllll",
    "$3llllllllllllll  lllllllllllllllllll",
    "$3llllllllllllll  lllllllllllllllllll",
    "$3`'ccllllllllll  lllllllllllllllllll",
    "$3       `' \\*::  :ccllllllllllllllll",
    "$3                       ````''*::cll",
    "$3                                 ``",
];

/// Official fastfetch 4-color wavy Windows 7 / Vista / XP flag.
/// `$1` = Red (#F25022), `$2` = Green (#7FBA00), `$3` = Blue (#00A4EF), `$4` = Yellow (#FFB900).
const LOGO_WIN7_WAVY: &[&str] = &[
    "$1        ,.=:!!t3Z3z.,               ",
    "$1       :tt:::tt333EE3               ",
    "$1       Et:::ztt33EEEL $2@Ee.,      ..,",
    "$1      ;tt:::tt333EE7 $2;EEEEEEttttt33#",
    "$1     :Et:::zt333EEQ. $2$EEEEEttttt33QL",
    "$1     it::::tt333EEF $2@EEEEEEttttt33F ",
    "$1    ;3=*^```\"*4EEV $2:EEEEEEttttt33@. ",
    "$3    ,.=::::!t=., $1` $2@EEEEEEtttz33QF  ",
    "$3   ;::::::::zt33)   $2\"4EEEtttji3P*   ",
    "$3  :t::::::::tt33.$4:Z3z..  $2`` $4,..g.   ",
    "$3  i::::::::zt33F $4AEEEtttt::::ztF    ",
    "$3 ;:::::::::t33V $4;EEEttttt::::t3     ",
    "$3 E::::::::zt33L $4@EEEtttt::::z3F     ",
    "$3{3=*^```\"*4E3) $4;EEEtttt:::::tZ`     ",
    "$3             ` $4:EEEEtttt::::z7      ",
    "$4                 \"VEzjt:;;z>*`      ",
];

/// Official fastfetch classic Windows 2000 / NT4 / 98 / 95 / 3.1 flag with pixel trail.
const LOGO_WIN_CLASSIC: &[&str] = &[
    "          $1,.ood888888888888boo.,    ",
    "     $1.od888888888888888888888888bo. ",
    "   $1.d88888888888888 $2888888888888888.",
    "  $1d888888888888888 $28888888888888888",
    " $1:: :8888888888888 $28888888888888888",
    "$1:: : 8888888888888 $28888888888888888",
    "$1:  : 8888888888888 $28888888888888888",
    "                                    ",
    "$3:  : 8888888888888 $48888888888888888",
    "$3:: : 8888888888888 $48888888888888888",
    " $3:: :8888888888888 $48888888888888888",
    "  $3Y888888888888888 $48888888888888888",
    "   $3`Y88888888888888 $488888888888888'",
    "     $3`\"Y88888888888888888888888Y\"' ",
    "          $3`\"\"Y888888888888Y\"\"'     ",
];

/// Individual fastfetch display module selectable via `--structure`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FetchModule {
    Title,
    Separator,
    Os,
    Host,
    Kernel,
    Uptime,
    Packages,
    Shell,
    Display,
    De,
    Wm,
    Theme,
    Terminal,
    Cpu,
    Gpu,
    Memory,
    Disk,
    LocalIp,
    Break,
    Colors,
}

impl FetchModule {
    pub fn default_structure() -> Vec<Self> {
        vec![
            Self::Title,
            Self::Separator,
            Self::Os,
            Self::Host,
            Self::Kernel,
            Self::Uptime,
            Self::Packages,
            Self::Shell,
            Self::Display,
            Self::De,
            Self::Wm,
            Self::Theme,
            Self::Terminal,
            Self::Cpu,
            Self::Gpu,
            Self::Memory,
            Self::Disk,
            Self::LocalIp,
            Self::Break,
            Self::Colors,
        ]
    }

    pub fn parse(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "title" => Some(Self::Title),
            "separator" | "sep" => Some(Self::Separator),
            "os" => Some(Self::Os),
            "host" => Some(Self::Host),
            "kernel" => Some(Self::Kernel),
            "uptime" => Some(Self::Uptime),
            "packages" | "pkgs" => Some(Self::Packages),
            "shell" => Some(Self::Shell),
            "display" | "resolution" => Some(Self::Display),
            "de" => Some(Self::De),
            "wm" => Some(Self::Wm),
            "theme" => Some(Self::Theme),
            "terminal" | "term" => Some(Self::Terminal),
            "cpu" => Some(Self::Cpu),
            "gpu" => Some(Self::Gpu),
            "memory" | "mem" => Some(Self::Memory),
            "disk" => Some(Self::Disk),
            "localip" | "local_ip" | "ip" => Some(Self::LocalIp),
            "break" => Some(Self::Break),
            "colors" | "color" => Some(Self::Colors),
            _ => None,
        }
    }

    pub const fn json_type(self) -> &'static str {
        match self {
            Self::Title => "Title",
            Self::Separator => "Separator",
            Self::Os => "OS",
            Self::Host => "Host",
            Self::Kernel => "Kernel",
            Self::Uptime => "Uptime",
            Self::Packages => "Packages",
            Self::Shell => "Shell",
            Self::Display => "Display",
            Self::De => "DE",
            Self::Wm => "WM",
            Self::Theme => "Theme",
            Self::Terminal => "Terminal",
            Self::Cpu => "CPU",
            Self::Gpu => "GPU",
            Self::Memory => "Memory",
            Self::Disk => "Disk",
            Self::LocalIp => "LocalIp",
            Self::Break => "Break",
            Self::Colors => "Colors",
        }
    }
}

/// Parsed command-line options for `fastfetch`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FastfetchArgs {
    pub logo: Option<LogoKind>,
    pub structure: Option<Vec<FetchModule>>,
    pub json: bool,
    pub show_version: bool,
    pub show_help: bool,
    pub error: Option<String>,
}

impl Default for FastfetchArgs {
    fn default() -> Self {
        Self {
            logo: None,
            structure: None,
            json: false,
            show_version: false,
            show_help: false,
            error: None,
        }
    }
}

impl FastfetchArgs {
    pub fn parse(args: &[&str]) -> Self {
        let mut parsed = Self::default();
        let mut idx = 0;
        while idx < args.len() {
            let arg = args[idx];
            if arg == "--help" || arg == "-h" {
                parsed.show_help = true;
            } else if arg == "--version" || arg == "-v" {
                parsed.show_version = true;
            } else if arg == "--json" || arg == "--format=json" {
                parsed.json = true;
            } else if arg == "--logo" || arg == "-l" {
                if let Some(&val) = args.get(idx + 1) {
                    idx += 1;
                    match LogoKind::parse(val) {
                        Some(kind) => parsed.logo = Some(kind),
                        None => {
                            parsed.error = Some(format!(
                                "fastfetch: unknown logo '{val}' (expected win11, win10, win7, winxp, win2k, or none)"
                            ));
                            return parsed;
                        }
                    }
                } else {
                    parsed.error = Some("fastfetch: --logo requires an argument".to_string());
                    return parsed;
                }
            } else if let Some(val) = arg.strip_prefix("--logo=") {
                match LogoKind::parse(val) {
                    Some(kind) => parsed.logo = Some(kind),
                    None => {
                        parsed.error = Some(format!(
                            "fastfetch: unknown logo '{val}' (expected win11, win10, win7, winxp, win2k, or none)"
                        ));
                        return parsed;
                    }
                }
            } else if arg == "--structure" || arg == "-s" {
                if let Some(&val) = args.get(idx + 1) {
                    idx += 1;
                    match parse_structure_list(val) {
                        Ok(list) => parsed.structure = Some(list),
                        Err(err) => {
                            parsed.error = Some(err);
                            return parsed;
                        }
                    }
                } else {
                    parsed.error = Some("fastfetch: --structure requires a module list".to_string());
                    return parsed;
                }
            } else if let Some(val) = arg.strip_prefix("--structure=") {
                match parse_structure_list(val) {
                    Ok(list) => parsed.structure = Some(list),
                    Err(err) => {
                        parsed.error = Some(err);
                        return parsed;
                    }
                }
            } else {
                parsed.error = Some(format!("fastfetch: unrecognized option '{arg}'"));
                return parsed;
            }
            idx += 1;
        }
        parsed
    }
}

fn parse_structure_list(spec: &str) -> Result<Vec<FetchModule>, String> {
    let mut out = Vec::new();
    for token in spec.split(':').filter(|t| !t.trim().is_empty()) {
        match FetchModule::parse(token) {
            Some(m) => out.push(m),
            None => {
                return Err(format!(
                    "fastfetch: unknown structure module '{token}'"
                ));
            }
        }
    }
    if out.is_empty() {
        return Err("fastfetch: --structure must list at least one module".to_string());
    }
    Ok(out)
}

/// Rendered output of `fastfetch` in plain, ANSI, and structured cell forms.
#[derive(Debug, Clone)]
pub struct FastfetchOutput {
    pub plain_lines: Vec<String>,
    pub ansi_lines: Vec<String>,
    pub colored_rows: Vec<Vec<ColoredSpan>>,
    pub exit_code: i32,
}

impl FastfetchOutput {
    pub fn to_plain_text(&self) -> String {
        self.plain_lines.join("\n")
    }

    pub fn to_ansi_text(&self) -> String {
        self.ansi_lines.join("\n")
    }
}

/// Parses a single logo line containing `$1`..`$4` color markers into styled spans.
fn parse_logo_line(raw: &str) -> (Vec<ColoredSpan>, usize) {
    let mut spans = Vec::new();
    let mut current_color = WIN_BLUE;
    let mut buf = String::new();
    let mut visible_len = 0usize;

    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'$' && i + 1 < bytes.len() {
            let next = bytes[i + 1];
            let mapped = match next {
                b'1' => Some(WIN_RED),
                b'2' => Some(WIN_GREEN),
                b'3' => Some(WIN_BLUE),
                b'4' => Some(WIN_YELLOW),
                _ => None,
            };
            if let Some(color) = mapped {
                if !buf.is_empty() {
                    spans.push(ColoredSpan::bold_fg(std::mem::take(&mut buf), current_color));
                }
                current_color = color;
                i += 2;
                continue;
            }
        }
        let ch = raw[i..].chars().next().unwrap_or(' ');
        buf.push(ch);
        visible_len += 1;
        i += ch.len_utf8();
    }
    if !buf.is_empty() {
        spans.push(ColoredSpan::bold_fg(buf, current_color));
    }
    (spans, visible_len)
}

/// Returns the parsed logo lines and their uniform display width.
pub fn render_logo(kind: LogoKind) -> (Vec<(Vec<ColoredSpan>, usize)>, usize) {
    let raw_lines: &[&str] = match kind {
        LogoKind::Win11 => LOGO_WIN11,
        LogoKind::Win10 => LOGO_WIN10,
        LogoKind::Win7 | LogoKind::WinXp => LOGO_WIN7_WAVY,
        LogoKind::Win2k => LOGO_WIN_CLASSIC,
        LogoKind::None => return (Vec::new(), 0),
    };
    let mut parsed = Vec::with_capacity(raw_lines.len());
    let mut max_width = 0usize;
    for &line in raw_lines {
        let (spans, width) = parse_logo_line(line);
        if width > max_width {
            max_width = width;
        }
        parsed.push((spans, width));
    }
    (parsed, max_width)
}

fn kv_row(key: &str, value: String, accent: AnsiColor) -> Vec<ColoredSpan> {
    vec![
        ColoredSpan::bold_fg(format!("{key}: "), accent),
        ColoredSpan::plain(value),
    ]
}

fn color_palette_rows() -> [Vec<ColoredSpan>; 2] {
    let row1_colors = [
        AnsiColor::Black,
        AnsiColor::Red,
        AnsiColor::Green,
        AnsiColor::Yellow,
        AnsiColor::Blue,
        AnsiColor::Magenta,
        AnsiColor::Cyan,
        AnsiColor::White,
    ];
    let row2_colors = [
        AnsiColor::BrightBlack,
        AnsiColor::BrightRed,
        AnsiColor::BrightGreen,
        AnsiColor::BrightYellow,
        AnsiColor::BrightBlue,
        AnsiColor::BrightMagenta,
        AnsiColor::BrightCyan,
        AnsiColor::BrightWhite,
    ];
    let make_row = |colors: [AnsiColor; 8]| -> Vec<ColoredSpan> {
        colors
            .iter()
            .map(|&c| ColoredSpan::fg("   ", c).with_bg(c))
            .collect()
    };
    [make_row(row1_colors), make_row(row2_colors)]
}

fn format_memory_value(specs: &VmSpecs) -> String {
    let total = specs.mem_total_mib.max(1);
    let pct = ((specs.mem_used_mib as f64 / total as f64) * 100.0).round() as u32;
    format!("{} MiB / {} MiB ({pct}%)", specs.mem_used_mib, specs.mem_total_mib)
}

fn format_disk_value(specs: &VmSpecs) -> String {
    let total = specs.disk_total_gib.max(0.01);
    let pct = ((specs.disk_used_gib / total) * 100.0).round() as u32;
    format!(
        "{:.2} GiB / {:.2} GiB ({pct}%)",
        specs.disk_used_gib, specs.disk_total_gib
    )
}

fn build_info_rows(specs: &VmSpecs, modules: &[FetchModule]) -> Vec<Vec<ColoredSpan>> {
    let accent = specs.edition.accent_color();
    let mut rows = Vec::with_capacity(modules.len() + 2);
    let title_len = specs.user.chars().count() + 1 + specs.host.chars().count();

    for &module in modules {
        match module {
            FetchModule::Title => {
                rows.push(vec![
                    ColoredSpan::bold_fg(specs.user.clone(), accent),
                    ColoredSpan::plain("@"),
                    ColoredSpan::bold_fg(specs.host.clone(), accent),
                ]);
            }
            FetchModule::Separator => {
                rows.push(vec![ColoredSpan::plain("-".repeat(title_len))]);
            }
            FetchModule::Os => rows.push(kv_row("OS", specs.os.clone(), accent)),
            FetchModule::Host => rows.push(kv_row("Host", specs.machine_host.clone(), accent)),
            FetchModule::Kernel => rows.push(kv_row("Kernel", specs.kernel.clone(), accent)),
            FetchModule::Uptime => {
                rows.push(kv_row("Uptime", format_uptime_long(specs.uptime_secs), accent));
            }
            FetchModule::Packages => {
                rows.push(kv_row(
                    "Packages",
                    format!(
                        "{} (vab), {} (electron)",
                        specs.packages_vab, specs.packages_electron
                    ),
                    accent,
                ));
            }
            FetchModule::Shell => rows.push(kv_row("Shell", specs.shell.clone(), accent)),
            FetchModule::Display => {
                rows.push(kv_row(
                    "Display",
                    format!(
                        "{}x{} @ {} Hz",
                        specs.display_width, specs.display_height, specs.display_refresh_hz
                    ),
                    accent,
                ));
            }
            FetchModule::De => rows.push(kv_row("DE", specs.de.clone(), accent)),
            FetchModule::Wm => rows.push(kv_row("WM", specs.wm.clone(), accent)),
            FetchModule::Theme => rows.push(kv_row("Theme", specs.theme.clone(), accent)),
            FetchModule::Terminal => rows.push(kv_row("Terminal", specs.terminal.clone(), accent)),
            FetchModule::Cpu => rows.push(kv_row("CPU", specs.cpu_model.clone(), accent)),
            FetchModule::Gpu => rows.push(kv_row("GPU", specs.gpu.clone(), accent)),
            FetchModule::Memory => rows.push(kv_row("Memory", format_memory_value(specs), accent)),
            FetchModule::Disk => {
                let key = format!("Disk ({})", specs.disk_drive);
                rows.push(kv_row(&key, format_disk_value(specs), accent));
            }
            FetchModule::LocalIp => rows.push(kv_row("Local IP", specs.local_ip.clone(), accent)),
            FetchModule::Break => rows.push(Vec::new()),
            FetchModule::Colors => {
                let [r1, r2] = color_palette_rows();
                rows.push(r1);
                rows.push(r2);
            }
        }
    }

    rows
}

fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 4);
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out
}

fn render_json(specs: &VmSpecs, logo: LogoKind, modules: &[FetchModule]) -> FastfetchOutput {
    let mem_pct = ((specs.mem_used_mib as f64 / specs.mem_total_mib.max(1) as f64) * 100.0).round()
        as u32;
    let disk_pct =
        ((specs.disk_used_gib / specs.disk_total_gib.max(0.01)) * 100.0).round() as u32;

    let mut entries = Vec::new();
    for &m in modules {
        let entry = match m {
            FetchModule::Title => format!(
                "  {{\"type\":\"Title\",\"result\":{{\"userName\":\"{}\",\"hostName\":\"{}\"}}}}",
                json_escape(&specs.user),
                json_escape(&specs.host)
            ),
            FetchModule::Os => format!(
                "  {{\"type\":\"OS\",\"result\":{{\"prettyName\":\"{}\"}}}}",
                json_escape(&specs.os)
            ),
            FetchModule::Host => format!(
                "  {{\"type\":\"Host\",\"result\":{{\"name\":\"{}\"}}}}",
                json_escape(&specs.machine_host)
            ),
            FetchModule::Kernel => format!(
                "  {{\"type\":\"Kernel\",\"result\":{{\"release\":\"{}\"}}}}",
                json_escape(&specs.kernel)
            ),
            FetchModule::Uptime => format!(
                "  {{\"type\":\"Uptime\",\"result\":{{\"uptimeSeconds\":{},\"formatted\":\"{}\"}}}}",
                specs.uptime_secs,
                json_escape(&format_uptime_long(specs.uptime_secs))
            ),
            FetchModule::Packages => format!(
                "  {{\"type\":\"Packages\",\"result\":{{\"vab\":{},\"electron\":{}}}}}",
                specs.packages_vab, specs.packages_electron
            ),
            FetchModule::Shell => format!(
                "  {{\"type\":\"Shell\",\"result\":{{\"exeName\":\"{}\"}}}}",
                json_escape(&specs.shell)
            ),
            FetchModule::Display => format!(
                "  {{\"type\":\"Display\",\"result\":{{\"width\":{},\"height\":{},\"refreshRate\":{}}}}}",
                specs.display_width, specs.display_height, specs.display_refresh_hz
            ),
            FetchModule::De => format!(
                "  {{\"type\":\"DE\",\"result\":{{\"prettyName\":\"{}\"}}}}",
                json_escape(&specs.de)
            ),
            FetchModule::Wm => format!(
                "  {{\"type\":\"WM\",\"result\":{{\"prettyName\":\"{}\"}}}}",
                json_escape(&specs.wm)
            ),
            FetchModule::Theme => format!(
                "  {{\"type\":\"Theme\",\"result\":{{\"name\":\"{}\"}}}}",
                json_escape(&specs.theme)
            ),
            FetchModule::Terminal => format!(
                "  {{\"type\":\"Terminal\",\"result\":{{\"prettyName\":\"{}\"}}}}",
                json_escape(&specs.terminal)
            ),
            FetchModule::Cpu => format!(
                "  {{\"type\":\"CPU\",\"result\":{{\"cpu\":\"{}\",\"cores\":{},\"frequencyMhz\":{}}}}}",
                json_escape(&specs.cpu_model),
                specs.cpu_cores,
                specs.cpu_freq_mhz
            ),
            FetchModule::Gpu => format!(
                "  {{\"type\":\"GPU\",\"result\":{{\"name\":\"{}\"}}}}",
                json_escape(&specs.gpu)
            ),
            FetchModule::Memory => format!(
                "  {{\"type\":\"Memory\",\"result\":{{\"usedMiB\":{},\"totalMiB\":{},\"percent\":{}}}}}",
                specs.mem_used_mib, specs.mem_total_mib, mem_pct
            ),
            FetchModule::Disk => format!(
                "  {{\"type\":\"Disk\",\"result\":{{\"mount\":\"{}\",\"usedGiB\":{:.2},\"totalGiB\":{:.2},\"percent\":{}}}}}",
                json_escape(&specs.disk_drive),
                specs.disk_used_gib,
                specs.disk_total_gib,
                disk_pct
            ),
            FetchModule::LocalIp => format!(
                "  {{\"type\":\"LocalIp\",\"result\":{{\"interface\":\"{}\"}}}}",
                json_escape(&specs.local_ip)
            ),
            FetchModule::Separator | FetchModule::Break | FetchModule::Colors => format!(
                "  {{\"type\":\"{}\",\"logo\":\"{}\"}}",
                m.json_type(),
                logo.canonical_name()
            ),
        };
        entries.push(entry);
    }

    let mut plain_lines = Vec::with_capacity(entries.len() + 2);
    plain_lines.push("[".to_string());
    for (idx, line) in entries.iter().enumerate() {
        if idx + 1 < entries.len() {
            plain_lines.push(format!("{line},"));
        } else {
            plain_lines.push(line.clone());
        }
    }
    plain_lines.push("]".to_string());

    let colored_rows: Vec<Vec<ColoredSpan>> = plain_lines
        .iter()
        .map(|l| vec![ColoredSpan::plain(l.clone())])
        .collect();
    let ansi_lines = plain_lines.clone();

    FastfetchOutput {
        plain_lines,
        ansi_lines,
        colored_rows,
        exit_code: 0,
    }
}

fn plain_output(lines: Vec<String>, exit_code: i32) -> FastfetchOutput {
    let colored_rows: Vec<Vec<ColoredSpan>> = lines
        .iter()
        .map(|l| vec![ColoredSpan::plain(l.clone())])
        .collect();
    let ansi_lines = lines.clone();
    FastfetchOutput {
        plain_lines: lines,
        ansi_lines,
        colored_rows,
        exit_code,
    }
}

fn help_lines() -> Vec<String> {
    vec![
        format!("Usage: fastfetch [OPTIONS]"),
        String::new(),
        "Options:".to_string(),
        "  -l, --logo <win11|win10|win7|winxp|win2k|none>  Select Windows ASCII logo".to_string(),
        "  -s, --structure <modules>                       Colon-separated module list".to_string(),
        "      --json                                      Emit structured JSON output".to_string(),
        "  -v, --version                                   Print version information".to_string(),
        "  -h, --help                                      Show this help message".to_string(),
    ]
}

/// Executes `fastfetch` with CLI arguments against live `VmSpecs`.
pub fn run_fastfetch(args: &[&str], specs: &VmSpecs) -> FastfetchOutput {
    let parsed = FastfetchArgs::parse(args);
    if let Some(err) = parsed.error {
        return plain_output(vec![err], 1);
    }
    if parsed.show_help {
        return plain_output(help_lines(), 0);
    }
    if parsed.show_version {
        return plain_output(vec![FASTFETCH_VERSION.to_string()], 0);
    }

    let logo_kind = parsed
        .logo
        .unwrap_or_else(|| LogoKind::from_edition(specs.edition));
    let modules = parsed
        .structure
        .unwrap_or_else(FetchModule::default_structure);

    if parsed.json {
        return render_json(specs, logo_kind, &modules);
    }

    let (logo_rows, logo_width) = render_logo(logo_kind);
    let info_rows = build_info_rows(specs, &modules);
    let total_rows = logo_rows.len().max(info_rows.len());
    let gutter = if logo_width > 0 { 3 } else { 0 };

    let mut colored_rows = Vec::with_capacity(total_rows);
    let mut plain_lines = Vec::with_capacity(total_rows);
    let mut ansi_lines = Vec::with_capacity(total_rows);

    for row_idx in 0..total_rows {
        let mut row_spans: Vec<ColoredSpan> = Vec::new();
        if logo_width > 0 {
            if let Some((logo_spans, vis_width)) = logo_rows.get(row_idx) {
                row_spans.extend(logo_spans.iter().cloned());
                let pad = logo_width.saturating_sub(*vis_width) + gutter;
                if pad > 0 {
                    row_spans.push(ColoredSpan::plain(" ".repeat(pad)));
                }
            } else {
                row_spans.push(ColoredSpan::plain(" ".repeat(logo_width + gutter)));
            }
        }
        if let Some(info_spans) = info_rows.get(row_idx) {
            row_spans.extend(info_spans.iter().cloned());
        }

        plain_lines.push(spans_to_plain(&row_spans));
        ansi_lines.push(spans_to_ansi(&row_spans));
        colored_rows.push(row_spans);
    }

    FastfetchOutput {
        plain_lines,
        ansi_lines,
        colored_rows,
        exit_code: 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_all_windows_edition_logos_and_specs() {
        for edition in [
            WindowsEdition::Win11,
            WindowsEdition::Win10,
            WindowsEdition::Win81,
            WindowsEdition::Win7,
            WindowsEdition::Vista,
            WindowsEdition::WinXp,
            WindowsEdition::Win2000,
            WindowsEdition::WinNt4,
            WindowsEdition::Win98,
            WindowsEdition::Win95,
            WindowsEdition::Win31,
        ] {
            let specs = VmSpecs::for_edition(edition);
            let out = run_fastfetch(&[], &specs);
            assert_eq!(out.exit_code, 0);
            let text = out.to_plain_text();
            assert!(text.contains("Darcy Reed@VIBEOS-VM"));
            assert!(text.contains(edition.os_name()));
            assert!(text.contains(edition.kernel_version()));
            assert!(text.contains("vibeBox Virtual Machine"));
            assert!(text.contains("104 (vab), 7 (electron)"));
            assert!(text.contains("1024x768 @ 60 Hz"));
            assert!(text.contains("vibeBox WDDM Virtual Adapter"));
            assert!(text.contains("vibeDOS Ethernet 10.0.2.15 (Infinite)"));
            assert_eq!(out.plain_lines.len(), out.colored_rows.len());
            assert_eq!(out.plain_lines.len(), out.ansi_lines.len());
        }
    }

    #[test]
    fn win7_logo_uses_four_authentic_colors() {
        let specs = VmSpecs::for_edition(WindowsEdition::Win7);
        let out = run_fastfetch(&["--logo", "win7"], &specs);
        let has_red = out
            .colored_rows
            .iter()
            .flatten()
            .any(|s| s.fg == WIN_RED);
        let has_green = out
            .colored_rows
            .iter()
            .flatten()
            .any(|s| s.fg == WIN_GREEN);
        let has_blue = out
            .colored_rows
            .iter()
            .flatten()
            .any(|s| s.fg == WIN_BLUE);
        let has_yellow = out
            .colored_rows
            .iter()
            .flatten()
            .any(|s| s.fg == WIN_YELLOW);
        assert!(has_red && has_green && has_blue && has_yellow);
    }

    #[test]
    fn supports_logo_none_structure_and_json_flags() {
        let specs = VmSpecs::default();
        let none_out = run_fastfetch(&["--logo", "none", "--structure", "Title:OS:Kernel"], &specs);
        assert_eq!(none_out.exit_code, 0);
        assert_eq!(none_out.plain_lines.len(), 3);
        assert_eq!(none_out.plain_lines[0], "Darcy Reed@VIBEOS-VM");
        assert!(none_out.plain_lines[1].starts_with("OS: Windows 11"));

        let json_out = run_fastfetch(&["--json", "--structure", "Title:OS:Memory"], &specs);
        assert_eq!(json_out.exit_code, 0);
        let joined = json_out.to_plain_text();
        assert!(joined.starts_with('['));
        assert!(joined.ends_with(']'));
        assert!(joined.contains("\"type\":\"OS\""));
        assert!(joined.contains("\"usedMiB\":1420"));
    }

    #[test]
    fn handles_version_help_and_invalid_args() {
        let specs = VmSpecs::default();
        let ver = run_fastfetch(&["--version"], &specs);
        assert_eq!(ver.exit_code, 0);
        assert_eq!(ver.plain_lines[0], FASTFETCH_VERSION);

        let help = run_fastfetch(&["--help"], &specs);
        assert_eq!(help.exit_code, 0);
        assert!(help.to_plain_text().contains("--structure"));

        let bad = run_fastfetch(&["--logo", "linux"], &specs);
        assert_eq!(bad.exit_code, 1);
        assert!(bad.plain_lines[0].contains("unknown logo"));
    }
}
