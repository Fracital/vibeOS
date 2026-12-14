//! 1:1 Rust port of `top.exe` (procps-ng interactive and batch process monitor)
//! backed by live Windows VM telemetry.
//!
//! PORT-REF: procps-ng:top/top.c:summary_show
//! PORT-REF: procps-ng:top/top.c:task_show

#![forbid(unsafe_code)]

use std::cmp::Ordering;

use super::{
    format_time_plus, format_uptime_top, spans_to_ansi, spans_to_plain, AnsiColor, ColoredSpan,
    KeyEvent, ProcessSample, ProcessState, SystemTelemetrySnapshot,
};

pub const TOP_VERSION: &str = "top (vibeOS procps-ng 4.0.4)";

/// Active sort column for the `top` process table.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TopSort {
    Cpu,
    Mem,
    Pid,
    Time,
}

impl TopSort {
    pub fn parse(field: &str) -> Option<Self> {
        match field.trim().to_ascii_uppercase().as_str() {
            "%CPU" | "CPU" | "P" => Some(Self::Cpu),
            "%MEM" | "MEM" | "M" => Some(Self::Mem),
            "PID" | "N" => Some(Self::Pid),
            "TIME+" | "TIME" | "T" => Some(Self::Time),
            _ => None,
        }
    }
}

/// Interactive input prompt state inside `top`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TopInputMode {
    Normal,
    FilterInput(String),
    KillPidInput {
        default_pid: Option<u32>,
        buffer: String,
    },
}

/// Action returned by `TopApp::handle_key`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TopAction {
    Continue,
    Killed(u32),
    Quit,
}

/// Parsed command-line options for `top`.
#[derive(Debug, Clone, PartialEq)]
pub struct TopArgs {
    pub batch_mode: bool,
    pub iterations: Option<u32>,
    pub delay_secs: f32,
    pub sort: TopSort,
    pub user_filter: Option<String>,
    pub show_help: bool,
    pub show_version: bool,
    pub error: Option<String>,
}

impl Default for TopArgs {
    fn default() -> Self {
        Self {
            batch_mode: false,
            iterations: None,
            delay_secs: 3.0,
            sort: TopSort::Cpu,
            user_filter: None,
            show_help: false,
            show_version: false,
            error: None,
        }
    }
}

impl TopArgs {
    pub fn parse(args: &[&str]) -> Self {
        let mut parsed = Self::default();
        let mut idx = 0;
        while idx < args.len() {
            let arg = args[idx];
            match arg {
                "-b" | "--batch" => parsed.batch_mode = true,
                "-h" | "--help" => parsed.show_help = true,
                "-v" | "-V" | "--version" => parsed.show_version = true,
                "-n" => {
                    if let Some(&val) = args.get(idx + 1) {
                        idx += 1;
                        match val.parse::<u32>() {
                            Ok(n) if n > 0 => parsed.iterations = Some(n),
                            _ => {
                                parsed.error = Some(format!("top: bad iterations argument '{val}'"));
                                return parsed;
                            }
                        }
                    } else {
                        parsed.error = Some("top: -n requires an integer argument".to_string());
                        return parsed;
                    }
                }
                "-d" => {
                    if let Some(&val) = args.get(idx + 1) {
                        idx += 1;
                        match val.parse::<f32>() {
                            Ok(d) if d >= 0.0 => parsed.delay_secs = d,
                            _ => {
                                parsed.error = Some(format!("top: bad delay argument '{val}'"));
                                return parsed;
                            }
                        }
                    } else {
                        parsed.error = Some("top: -d requires a numeric argument".to_string());
                        return parsed;
                    }
                }
                "-o" => {
                    if let Some(&val) = args.get(idx + 1) {
                        idx += 1;
                        match TopSort::parse(val) {
                            Some(sort) => parsed.sort = sort,
                            None => {
                                parsed.error = Some(format!("top: unknown sort field '{val}'"));
                                return parsed;
                            }
                        }
                    } else {
                        parsed.error = Some("top: -o requires a field name".to_string());
                        return parsed;
                    }
                }
                "-u" => {
                    if let Some(&val) = args.get(idx + 1) {
                        idx += 1;
                        parsed.user_filter = Some(val.to_string());
                    } else {
                        parsed.error = Some("top: -u requires a username".to_string());
                        return parsed;
                    }
                }
                other => {
                    if let Some(rest) = other.strip_prefix("-n") {
                        match rest.parse::<u32>() {
                            Ok(n) if n > 0 => parsed.iterations = Some(n),
                            _ => {
                                parsed.error = Some(format!("top: bad iterations argument '{rest}'"));
                                return parsed;
                            }
                        }
                    } else {
                        parsed.error = Some(format!("top: unknown option '{other}'"));
                        return parsed;
                    }
                }
            }
            idx += 1;
        }
        parsed
    }
}

/// Rendered frame or batch output of `top`.
#[derive(Debug, Clone)]
pub struct TopOutput {
    pub plain_lines: Vec<String>,
    pub ansi_lines: Vec<String>,
    pub colored_rows: Vec<Vec<ColoredSpan>>,
    pub exit_code: i32,
}

impl TopOutput {
    pub fn to_plain_text(&self) -> String {
        self.plain_lines.join("\n")
    }

    pub fn to_ansi_text(&self) -> String {
        self.ansi_lines.join("\n")
    }
}

/// Interactive `top` TUI state machine.
#[derive(Debug, Clone)]
pub struct TopApp {
    pub sort: TopSort,
    pub sort_desc: bool,
    pub selected_index: usize,
    pub scroll_offset: usize,
    pub filter_query: Option<String>,
    pub input_mode: TopInputMode,
    pub status_message: Option<String>,
    pub killed_pids: Vec<u32>,
    pub running: bool,
}

impl Default for TopApp {
    fn default() -> Self {
        Self::new()
    }
}

impl TopApp {
    pub fn new() -> Self {
        Self {
            sort: TopSort::Cpu,
            sort_desc: true,
            selected_index: 0,
            scroll_offset: 0,
            filter_query: None,
            input_mode: TopInputMode::Normal,
            status_message: None,
            killed_pids: Vec::new(),
            running: true,
        }
    }

    /// Returns filtered and sorted process rows for the current view state.
    pub fn visible_processes<'a>(&self, snap: &'a SystemTelemetrySnapshot) -> Vec<&'a ProcessSample> {
        let mut list: Vec<&ProcessSample> = snap
            .processes
            .iter()
            .filter(|p| {
                if let Some(ref q) = self.filter_query {
                    let ql = q.to_ascii_lowercase();
                    p.command.to_ascii_lowercase().contains(&ql)
                        || p.user.to_ascii_lowercase().contains(&ql)
                        || p.pid.to_string().contains(&ql)
                } else {
                    true
                }
            })
            .collect();

        list.sort_by(|a, b| {
            let ord = match self.sort {
                TopSort::Cpu => a
                    .cpu_pct
                    .partial_cmp(&b.cpu_pct)
                    .unwrap_or(Ordering::Equal)
                    .then_with(|| a.pid.cmp(&b.pid)),
                TopSort::Mem => a
                    .mem_pct
                    .partial_cmp(&b.mem_pct)
                    .unwrap_or(Ordering::Equal)
                    .then_with(|| a.res_kib.cmp(&b.res_kib)),
                TopSort::Pid => a.pid.cmp(&b.pid),
                TopSort::Time => a
                    .cpu_time_cs
                    .cmp(&b.cpu_time_cs)
                    .then_with(|| a.pid.cmp(&b.pid)),
            };
            if self.sort_desc {
                ord.reverse()
            } else {
                ord
            }
        });
        list
    }

    /// Returns the PID of the currently selected process row, if any.
    pub fn selected_pid(&self, snap: &SystemTelemetrySnapshot) -> Option<u32> {
        let list = self.visible_processes(snap);
        if list.is_empty() {
            return None;
        }
        let idx = self.selected_index.min(list.len() - 1);
        Some(list[idx].pid)
    }

    /// Processes a single interactive keyboard event.
    pub fn handle_key(
        &mut self,
        key: KeyEvent,
        snap: &mut SystemTelemetrySnapshot,
    ) -> TopAction {
        match self.input_mode.clone() {
            TopInputMode::FilterInput(mut buf) => match key {
                KeyEvent::Escape => {
                    self.input_mode = TopInputMode::Normal;
                    self.status_message = Some("Filter cancelled".to_string());
                    TopAction::Continue
                }
                KeyEvent::Enter => {
                    let trimmed = buf.trim().to_string();
                    if trimmed.is_empty() {
                        self.filter_query = None;
                        self.status_message = Some("Filter cleared".to_string());
                    } else {
                        self.filter_query = Some(trimmed.clone());
                        self.status_message = Some(format!("Filter set: '{trimmed}'"));
                    }
                    self.selected_index = 0;
                    self.scroll_offset = 0;
                    self.input_mode = TopInputMode::Normal;
                    TopAction::Continue
                }
                KeyEvent::Backspace => {
                    buf.pop();
                    self.input_mode = TopInputMode::FilterInput(buf);
                    TopAction::Continue
                }
                KeyEvent::Char(c) if !c.is_control() => {
                    buf.push(c);
                    self.input_mode = TopInputMode::FilterInput(buf);
                    TopAction::Continue
                }
                _ => TopAction::Continue,
            },
            TopInputMode::KillPidInput {
                default_pid,
                mut buffer,
            } => match key {
                KeyEvent::Escape => {
                    self.input_mode = TopInputMode::Normal;
                    self.status_message = Some("Kill cancelled".to_string());
                    TopAction::Continue
                }
                KeyEvent::Enter => {
                    self.input_mode = TopInputMode::Normal;
                    let target_pid = if buffer.trim().is_empty() {
                        default_pid
                    } else {
                        buffer.trim().parse::<u32>().ok()
                    };
                    if let Some(pid) = target_pid {
                        if let Some(pos) = snap.processes.iter().position(|p| p.pid == pid) {
                            let name = snap.processes[pos].command.clone();
                            snap.processes.remove(pos);
                            self.killed_pids.push(pid);
                            self.status_message =
                                Some(format!("Terminated PID {pid} ({name})"));
                            let rem = self.visible_processes(snap).len();
                            if rem == 0 {
                                self.selected_index = 0;
                            } else if self.selected_index >= rem {
                                self.selected_index = rem - 1;
                            }
                            return TopAction::Killed(pid);
                        } else {
                            self.status_message = Some(format!("PID {pid} not found"));
                        }
                    } else {
                        self.status_message = Some("Invalid PID".to_string());
                    }
                    TopAction::Continue
                }
                KeyEvent::Backspace => {
                    buffer.pop();
                    self.input_mode = TopInputMode::KillPidInput {
                        default_pid,
                        buffer,
                    };
                    TopAction::Continue
                }
                KeyEvent::Char(c) if c.is_ascii_digit() => {
                    buffer.push(c);
                    self.input_mode = TopInputMode::KillPidInput {
                        default_pid,
                        buffer,
                    };
                    TopAction::Continue
                }
                _ => TopAction::Continue,
            },
            TopInputMode::Normal => {
                let count = self.visible_processes(snap).len();
                match key {
                    KeyEvent::Char('q') | KeyEvent::Char('Q') | KeyEvent::Escape => {
                        self.running = false;
                        TopAction::Quit
                    }
                    KeyEvent::Char('P') => {
                        self.sort = TopSort::Cpu;
                        self.sort_desc = true;
                        self.status_message = Some("Sorted by %CPU".to_string());
                        TopAction::Continue
                    }
                    KeyEvent::Char('M') => {
                        self.sort = TopSort::Mem;
                        self.sort_desc = true;
                        self.status_message = Some("Sorted by %MEM".to_string());
                        TopAction::Continue
                    }
                    KeyEvent::Char('N') => {
                        self.sort = TopSort::Pid;
                        self.sort_desc = true;
                        self.status_message = Some("Sorted by PID".to_string());
                        TopAction::Continue
                    }
                    KeyEvent::Char('T') => {
                        self.sort = TopSort::Time;
                        self.sort_desc = true;
                        self.status_message = Some("Sorted by TIME+".to_string());
                        TopAction::Continue
                    }
                    KeyEvent::Char('R') => {
                        self.sort_desc = !self.sort_desc;
                        self.status_message = Some(if self.sort_desc {
                            "Sort order: descending".to_string()
                        } else {
                            "Sort order: ascending".to_string()
                        });
                        TopAction::Continue
                    }
                    KeyEvent::Char('o') | KeyEvent::Char('O') => {
                        let initial = self.filter_query.clone().unwrap_or_default();
                        self.input_mode = TopInputMode::FilterInput(initial);
                        TopAction::Continue
                    }
                    KeyEvent::Char('k') | KeyEvent::Char('K') => {
                        let default_pid = self.selected_pid(snap);
                        self.input_mode = TopInputMode::KillPidInput {
                            default_pid,
                            buffer: String::new(),
                        };
                        TopAction::Continue
                    }
                    KeyEvent::Up => {
                        if self.selected_index > 0 {
                            self.selected_index -= 1;
                        }
                        if self.selected_index < self.scroll_offset {
                            self.scroll_offset = self.selected_index;
                        }
                        TopAction::Continue
                    }
                    KeyEvent::Down => {
                        if count > 0 && self.selected_index + 1 < count {
                            self.selected_index += 1;
                        }
                        TopAction::Continue
                    }
                    KeyEvent::PageUp => {
                        self.selected_index = self.selected_index.saturating_sub(10);
                        if self.selected_index < self.scroll_offset {
                            self.scroll_offset = self.selected_index;
                        }
                        TopAction::Continue
                    }
                    KeyEvent::PageDown => {
                        if count > 0 {
                            self.selected_index = (self.selected_index + 10).min(count - 1);
                        }
                        TopAction::Continue
                    }
                    KeyEvent::Home => {
                        self.selected_index = 0;
                        self.scroll_offset = 0;
                        TopAction::Continue
                    }
                    KeyEvent::End => {
                        if count > 0 {
                            self.selected_index = count - 1;
                        }
                        TopAction::Continue
                    }
                    _ => TopAction::Continue,
                }
            }
        }
    }

    /// Renders a single frame of `top` into plain, ANSI, and `ColoredSpan` rows.
    pub fn render(
        &self,
        snap: &SystemTelemetrySnapshot,
        width: usize,
        height: usize,
        batch_mode: bool,
    ) -> TopOutput {
        let width = width.max(78);
        let height = height.max(12);
        let mut colored_rows: Vec<Vec<ColoredSpan>> = Vec::with_capacity(height);

        // Line 1: uptime and load average
        let uptime_str = format_uptime_top(snap.uptime_secs);
        let user_label = if snap.users == 1 { "user" } else { "users" };
        let line1 = format!(
            "top - {:02}:{:02}:{:02} up {}, {:2} {},  load average: {:.2}, {:.2}, {:.2}",
            snap.clock_hms.0,
            snap.clock_hms.1,
            snap.clock_hms.2,
            uptime_str,
            snap.users,
            user_label,
            snap.load_avg[0],
            snap.load_avg[1],
            snap.load_avg[2]
        );
        colored_rows.push(vec![ColoredSpan::bold_fg(
            truncate_str(&line1, width),
            AnsiColor::BrightWhite,
        )]);

        // Line 2: Tasks summary
        let mut running = 0usize;
        let mut sleeping = 0usize;
        let mut stopped = 0usize;
        let mut zombie = 0usize;
        for p in &snap.processes {
            match p.state {
                ProcessState::Running => running += 1,
                ProcessState::Sleeping | ProcessState::Idle => sleeping += 1,
                ProcessState::Stopped => stopped += 1,
                ProcessState::Zombie => zombie += 1,
            }
        }
        let line2 = format!(
            "Tasks: {:3} total, {:3} running, {:3} sleeping, {:3} stopped, {:3} zombie",
            snap.processes.len(),
            running,
            sleeping,
            stopped,
            zombie
        );
        colored_rows.push(vec![ColoredSpan::plain(truncate_str(&line2, width))]);

        // Line 3: %Cpu(s)
        let line3 = format!(
            "%Cpu(s): {:5.1} us, {:5.1} sy, {:5.1} ni, {:5.1} id, {:5.1} wa, {:5.1} hi, {:5.1} si, {:5.1} st",
            snap.cpu_us,
            snap.cpu_sy,
            snap.cpu_ni,
            snap.cpu_id,
            snap.cpu_wa,
            snap.cpu_hi,
            snap.cpu_si,
            snap.cpu_st
        );
        colored_rows.push(vec![ColoredSpan::fg(
            truncate_str(&line3, width),
            AnsiColor::BrightCyan,
        )]);

        // Line 4: MiB Mem
        let line4 = format!(
            "MiB Mem : {:8.1} total, {:8.1} free, {:8.1} used, {:8.1} buff/cache",
            snap.mem_total_mib, snap.mem_free_mib, snap.mem_used_mib, snap.mem_buff_cache_mib
        );
        colored_rows.push(vec![ColoredSpan::fg(
            truncate_str(&line4, width),
            AnsiColor::BrightGreen,
        )]);

        // Line 5: MiB Swap
        let line5 = format!(
            "MiB Swap: {:8.1} total, {:8.1} free, {:8.1} used. {:8.1} avail Mem",
            snap.swap_total_mib, snap.swap_free_mib, snap.swap_used_mib, snap.mem_avail_mib
        );
        colored_rows.push(vec![ColoredSpan::fg(
            truncate_str(&line5, width),
            AnsiColor::BrightYellow,
        )]);

        // Line 6: interactive prompt / status / blank
        let prompt_line = match &self.input_mode {
            TopInputMode::FilterInput(buf) => {
                vec![ColoredSpan::bold_fg(
                    format!("add filter (command/user): {buf}_"),
                    AnsiColor::BrightYellow,
                )]
            }
            TopInputMode::KillPidInput {
                default_pid,
                buffer,
            } => {
                let def = default_pid
                    .map(|p| p.to_string())
                    .unwrap_or_else(|| "none".to_string());
                vec![ColoredSpan::bold_fg(
                    format!("PID to signal/kill [default pid = {def}]: {buffer}_"),
                    AnsiColor::BrightRed,
                )]
            }
            TopInputMode::Normal => {
                if let Some(ref msg) = self.status_message {
                    vec![ColoredSpan::fg(msg.clone(), AnsiColor::BrightYellow)]
                } else {
                    vec![ColoredSpan::plain(String::new())]
                }
            }
        };
        colored_rows.push(prompt_line);

        // Line 7: column header
        let header_text = format!(
            "{:>5} {:<8} {:>3} {:>3} {:>7} {:>6} {:>6} {:>1} {:>5} {:>5} {:>8} {}",
            "PID", "USER", "PR", "NI", "VIRT", "RES", "SHR", "S", "%CPU", "%MEM", "TIME+", "COMMAND"
        );
        let padded_header = pad_or_truncate(&header_text, width);
        if batch_mode {
            colored_rows.push(vec![ColoredSpan::plain(padded_header)]);
        } else {
            colored_rows.push(vec![
                ColoredSpan::bold_fg(padded_header, AnsiColor::BrightWhite).with_reverse(true),
            ]);
        }

        // Process table rows
        let visible = self.visible_processes(snap);
        let table_rows = if batch_mode {
            visible.len()
        } else {
            height.saturating_sub(colored_rows.len())
        };
        let clamped_selected = if visible.is_empty() {
            0
        } else {
            self.selected_index.min(visible.len() - 1)
        };
        let mut start = self.scroll_offset;
        if !batch_mode && table_rows > 0 {
            if clamped_selected >= start + table_rows {
                start = clamped_selected + 1 - table_rows;
            } else if clamped_selected < start {
                start = clamped_selected;
            }
        } else {
            start = 0;
        }

        for (offset, proc_item) in visible.iter().skip(start).take(table_rows).enumerate() {
            let row_idx = start + offset;
            let user_short = truncate_str(&proc_item.user, 8);
            let time_str = format_time_plus(proc_item.cpu_time_cs);
            let line = format!(
                "{:>5} {:<8} {:>3} {:>3} {:>7} {:>6} {:>6} {:>1} {:>5.1} {:>5.1} {:>8} {}",
                proc_item.pid,
                user_short,
                proc_item.priority,
                proc_item.nice,
                proc_item.virt_kib,
                proc_item.res_kib,
                proc_item.shr_kib,
                proc_item.state.code(),
                proc_item.cpu_pct,
                proc_item.mem_pct,
                time_str,
                proc_item.command
            );
            let fitted = if batch_mode {
                truncate_str(&line, width)
            } else {
                pad_or_truncate(&line, width)
            };
            let is_selected = !batch_mode && row_idx == clamped_selected;
            let span = if is_selected {
                ColoredSpan::bold_fg(fitted, AnsiColor::Black).with_bg(AnsiColor::BrightCyan)
            } else if proc_item.state == ProcessState::Running {
                ColoredSpan::bold_fg(fitted, AnsiColor::BrightWhite)
            } else {
                ColoredSpan::plain(fitted)
            };
            colored_rows.push(vec![span]);
        }

        let plain_lines: Vec<String> = colored_rows.iter().map(|r| spans_to_plain(r)).collect();
        let ansi_lines: Vec<String> = colored_rows.iter().map(|r| spans_to_ansi(r)).collect();
        TopOutput {
            plain_lines,
            ansi_lines,
            colored_rows,
            exit_code: 0,
        }
    }
}

fn truncate_str(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        s.chars().take(max_chars).collect()
    }
}

fn pad_or_truncate(s: &str, width: usize) -> String {
    let count = s.chars().count();
    if count >= width {
        s.chars().take(width).collect()
    } else {
        let mut out = String::with_capacity(s.len() + (width - count));
        out.push_str(s);
        for _ in 0..(width - count) {
            out.push(' ');
        }
        out
    }
}

fn plain_top_output(lines: Vec<String>, exit_code: i32) -> TopOutput {
    let colored_rows: Vec<Vec<ColoredSpan>> = lines
        .iter()
        .map(|l| vec![ColoredSpan::plain(l.clone())])
        .collect();
    let ansi_lines = lines.clone();
    TopOutput {
        plain_lines: lines,
        ansi_lines,
        colored_rows,
        exit_code,
    }
}

fn help_lines() -> Vec<String> {
    vec![
        "Usage: top [OPTIONS]".to_string(),
        String::new(),
        "Options:".to_string(),
        "  -b            Batch mode operation (non-interactive)".to_string(),
        "  -n <number>   Number of iterations before exiting".to_string(),
        "  -d <secs>     Delay time interval in seconds".to_string(),
        "  -o <field>    Override sort field (%CPU, %MEM, PID, TIME+)".to_string(),
        "  -u <user>     Show only processes owned by user".to_string(),
        "  -v, --version Output version information and exit".to_string(),
        "  -h, --help    Display this help and exit".to_string(),
        String::new(),
        "Interactive keys: P (CPU), M (Mem), N (PID), T (Time), R (Reverse), k (Kill), o (Filter), q (Quit)".to_string(),
    ]
}

/// Runs `top` from the command line (supporting `-b -n <N>` batch mode).
pub fn run_top_cli(args: &[&str], snap: &mut SystemTelemetrySnapshot) -> TopOutput {
    let parsed = TopArgs::parse(args);
    if let Some(err) = parsed.error {
        return plain_top_output(vec![err], 1);
    }
    if parsed.show_help {
        return plain_top_output(help_lines(), 0);
    }
    if parsed.show_version {
        return plain_top_output(vec![TOP_VERSION.to_string()], 0);
    }

    let mut app = TopApp::new();
    app.sort = parsed.sort;
    app.filter_query = parsed.user_filter;

    let iterations = parsed.iterations.unwrap_or(1).min(20);
    let mut all_plain = Vec::new();
    let mut all_ansi = Vec::new();
    let mut all_colored = Vec::new();

    for iter_idx in 0..iterations {
        if iter_idx > 0 {
            snap.tick((parsed.delay_secs * 1000.0).max(1000.0) as u64);
            all_plain.push(String::new());
            all_ansi.push(String::new());
            all_colored.push(vec![ColoredSpan::plain(String::new())]);
        }
        let frame = app.render(snap, 80, 24, parsed.batch_mode);
        all_plain.extend(frame.plain_lines);
        all_ansi.extend(frame.ansi_lines);
        all_colored.extend(frame.colored_rows);
    }

    TopOutput {
        plain_lines: all_plain,
        ansi_lines: all_ansi,
        colored_rows: all_colored,
        exit_code: 0,
    }
}

#[cfg(test)]
mod tests {
    use super::super::WindowsEdition;
    use super::*;

    #[test]
    fn batch_mode_renders_authentic_header_and_table() {
        let mut snap = SystemTelemetrySnapshot::default_windows_vm(WindowsEdition::Win11);
        let out = run_top_cli(&["-b", "-n", "1"], &mut snap);
        assert_eq!(out.exit_code, 0);
        let text = out.to_plain_text();
        assert!(text.contains("top - 14:32:08 up"));
        assert!(text.contains("Tasks:"));
        assert!(text.contains("%Cpu(s):"));
        assert!(text.contains("MiB Mem :"));
        assert!(text.contains("MiB Swap:"));
        assert!(text.contains("PID USER"));
        assert!(text.contains("COMMAND"));
        assert!(text.contains("dwm.exe"));
        assert!(text.contains("explorer.exe"));
    }

    #[test]
    fn interactive_sorting_filtering_kill_and_quit() {
        let mut snap = SystemTelemetrySnapshot::default_windows_vm(WindowsEdition::Win11);
        let mut app = TopApp::new();

        // Default sort is %CPU descending -> dwm.exe (8.6%) first
        assert_eq!(app.visible_processes(&snap)[0].command, "dwm.exe");

        // Sort by Memory ('M') -> explorer.exe (6.2%) first
        app.handle_key(KeyEvent::Char('M'), &mut snap);
        assert_eq!(app.sort, TopSort::Mem);
        assert_eq!(app.visible_processes(&snap)[0].command, "explorer.exe");

        // Sort by PID ('N') -> highest PID first
        app.handle_key(KeyEvent::Char('N'), &mut snap);
        assert_eq!(app.sort, TopSort::Pid);
        assert_eq!(app.visible_processes(&snap)[0].pid, 3580);

        // Sort by Time ('T') -> dwm.exe (19_420 cs) first
        app.handle_key(KeyEvent::Char('T'), &mut snap);
        assert_eq!(app.sort, TopSort::Time);
        assert_eq!(app.visible_processes(&snap)[0].command, "dwm.exe");

        // Filter ('o') for "cmd"
        app.handle_key(KeyEvent::Char('o'), &mut snap);
        app.handle_key(KeyEvent::Char('c'), &mut snap);
        app.handle_key(KeyEvent::Char('m'), &mut snap);
        app.handle_key(KeyEvent::Char('d'), &mut snap);
        app.handle_key(KeyEvent::Enter, &mut snap);
        let filtered = app.visible_processes(&snap);
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].command, "cmd.exe");
        let cmd_pid = filtered[0].pid;

        // Kill ('k') default selected PID
        app.handle_key(KeyEvent::Char('k'), &mut snap);
        let act = app.handle_key(KeyEvent::Enter, &mut snap);
        assert_eq!(act, TopAction::Killed(cmd_pid));
        assert!(app.killed_pids.contains(&cmd_pid));
        assert!(app.visible_processes(&snap).is_empty());

        // Quit ('q')
        let quit = app.handle_key(KeyEvent::Char('q'), &mut snap);
        assert_eq!(quit, TopAction::Quit);
        assert!(!app.running);
    }
}
