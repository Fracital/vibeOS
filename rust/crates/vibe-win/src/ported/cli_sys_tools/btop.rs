//! 1:1 Rust port of `btop.exe` (`btop++`) multi-pane TUI system monitor with
//! Unicode box-drawing borders, live Braille (`⠀`..`⣿`) time-series graphs,
//! per-core CPU bars, memory/disk meters, network sparklines, and interactive
//! sortable/filterable process management.
//!
//! PORT-REF: btop:src/btop_draw.cpp:Cpu::draw
//! PORT-REF: btop:src/btop_draw.cpp:Mem::draw
//! PORT-REF: btop:src/btop_draw.cpp:Net::draw
//! PORT-REF: btop:src/btop_draw.cpp:Proc::draw

#![forbid(unsafe_code)]

use std::cmp::Ordering;
use std::collections::VecDeque;

use super::{
    format_kib_compact, spans_to_ansi, spans_to_plain, AnsiColor, ColoredSpan, KeyEvent,
    ProcessSample, Rgb, SystemTelemetrySnapshot,
};

pub const BTOP_VERSION: &str = "btop version: 1.4.0 (vibeOS Rust port)";

// btop++ theme palette (Tokyo / Default inspired high-contrast colors)
const BORDER_CPU: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0x7AA2F7));
const BORDER_MEM: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0x9ECE6A));
const BORDER_NET: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0xBB9AF7));
const BORDER_PROC: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0xE0AF68));
const TEXT_MUTED: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0x7A8499));
const TEXT_BRIGHT: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0xE6EDF3));
const METER_LOW: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0x50FA7B));
const METER_MID: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0xF1FA8C));
const METER_HIGH: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0xFF5555));
const NET_RX_COLOR: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0x39C5CF));
const NET_TX_COLOR: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0xF7768E));
const SELECT_BG: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0x2E3C64));
const HEADER_ACCENT: AnsiColor = AnsiColor::Rgb(Rgb::from_hex(0x7DCFFF));

/// Unicode Braille 2x4 subpixel dot bitmasks (`[col][row]`, top-to-bottom).
const BRAILLE_DOTS: [[u8; 4]; 2] = [
    [0x01, 0x02, 0x04, 0x40],
    [0x08, 0x10, 0x20, 0x80],
];

/// Single character cell in the `btop` 2D screen buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BtopCell {
    pub ch: char,
    pub fg: AnsiColor,
    pub bg: Option<AnsiColor>,
    pub bold: bool,
}

impl Default for BtopCell {
    fn default() -> Self {
        Self {
            ch: ' ',
            fg: AnsiColor::Default,
            bg: None,
            bold: false,
        }
    }
}

/// 2D character and color cell grid rendered by `BtopApp`.
#[derive(Debug, Clone)]
pub struct BtopScreen {
    pub width: usize,
    pub height: usize,
    pub cells: Vec<BtopCell>,
}

impl BtopScreen {
    pub fn new(width: usize, height: usize) -> Self {
        let width = width.max(80);
        let height = height.max(24);
        Self {
            width,
            height,
            cells: vec![BtopCell::default(); width * height],
        }
    }

    pub fn get(&self, x: usize, y: usize) -> Option<&BtopCell> {
        if x < self.width && y < self.height {
            Some(&self.cells[y * self.width + x])
        } else {
            None
        }
    }

    pub fn set(&mut self, x: usize, y: usize, cell: BtopCell) {
        if x < self.width && y < self.height {
            self.cells[y * self.width + x] = cell;
        }
    }

    pub fn put_char(
        &mut self,
        x: usize,
        y: usize,
        ch: char,
        fg: AnsiColor,
        bg: Option<AnsiColor>,
        bold: bool,
    ) {
        self.set(x, y, BtopCell { ch, fg, bg, bold });
    }

    pub fn draw_text(
        &mut self,
        x: usize,
        y: usize,
        max_len: usize,
        text: &str,
        fg: AnsiColor,
        bg: Option<AnsiColor>,
        bold: bool,
    ) {
        if y >= self.height || x >= self.width || max_len == 0 {
            return;
        }
        let limit = max_len.min(self.width - x);
        for (i, ch) in text.chars().take(limit).enumerate() {
            self.put_char(x + i, y, ch, fg, bg, bold);
        }
    }

    /// Draws a Unicode box-drawing frame (`┌─┐│└─┘`) with a titled top border.
    pub fn draw_box(
        &mut self,
        x: usize,
        y: usize,
        w: usize,
        h: usize,
        title: &str,
        right_label: Option<&str>,
        border_color: AnsiColor,
    ) {
        if w < 2 || h < 2 || x >= self.width || y >= self.height {
            return;
        }
        let x2 = (x + w - 1).min(self.width - 1);
        let y2 = (y + h - 1).min(self.height - 1);

        self.put_char(x, y, '┌', border_color, None, false);
        self.put_char(x2, y, '┐', border_color, None, false);
        self.put_char(x, y2, '└', border_color, None, false);
        self.put_char(x2, y2, '┘', border_color, None, false);

        for cx in (x + 1)..x2 {
            self.put_char(cx, y, '─', border_color, None, false);
            self.put_char(cx, y2, '─', border_color, None, false);
        }
        for cy in (y + 1)..y2 {
            self.put_char(x, cy, '│', border_color, None, false);
            self.put_char(x2, cy, '│', border_color, None, false);
        }

        if !title.is_empty() && w > 4 {
            let max_title = w.saturating_sub(4);
            self.draw_text(x + 2, y, max_title, title, TEXT_BRIGHT, None, true);
        }
        if let Some(rlabel) = right_label {
            let rlen = rlabel.chars().count();
            if w > rlen + 4 {
                self.draw_text(x2 - rlen - 1, y, rlen, rlabel, TEXT_MUTED, None, false);
            }
        }
    }

    /// Draws a filled horizontal meter bar using Unicode block characters.
    pub fn draw_meter_bar(&mut self, x: usize, y: usize, w: usize, pct: f32) {
        if w == 0 || y >= self.height || x >= self.width {
            return;
        }
        let pct = pct.clamp(0.0, 100.0);
        let filled = ((pct / 100.0) * w as f32).round() as usize;
        for i in 0..w.min(self.width - x) {
            if i < filled {
                let frac = (i as f32 + 1.0) / (w as f32).max(1.0);
                let color = gradient_color(frac * 100.0);
                self.put_char(x + i, y, '■', color, None, false);
            } else {
                self.put_char(x + i, y, '·', TEXT_MUTED, None, false);
            }
        }
    }

    /// Plots a live Unicode Braille (`⠀`..`⣿`) filled area time-series graph.
    ///
    /// Each character cell encodes 2 horizontal samples by 4 vertical subpixels.
    pub fn draw_braille_graph(
        &mut self,
        x: usize,
        y: usize,
        w: usize,
        h: usize,
        samples: &VecDeque<f32>,
        max_value: f32,
        fixed_color: Option<AnsiColor>,
    ) {
        if w == 0 || h == 0 || y >= self.height || x >= self.width {
            return;
        }
        let sub_cols = w * 2;
        let sub_rows = h * 4;
        let max_v = max_value.max(1.0);
        let sample_count = samples.len();

        // Sample value at horizontal subpixel index `sc` (right-aligned newest sample).
        let sample_at = |sc: usize| -> f32 {
            let from_right = sub_cols - 1 - sc;
            if from_right < sample_count {
                samples[sample_count - 1 - from_right]
            } else {
                0.0
            }
        };

        for cy in 0..h {
            let row_pct = ((h - cy) as f32 / h as f32) * 100.0;
            let row_color = fixed_color.unwrap_or_else(|| gradient_color(row_pct));
            for cx in 0..w {
                let mut mask = 0u8;
                for sub_x in 0..2 {
                    let val = sample_at(cx * 2 + sub_x);
                    let norm = (val / max_v).clamp(0.0, 1.0);
                    let filled_dots = (norm * sub_rows as f32).round() as usize;
                    for sub_y in 0..4 {
                        let dot_height = (h - 1 - cy) * 4 + (3 - sub_y);
                        if dot_height < filled_dots {
                            mask |= BRAILLE_DOTS[sub_x][sub_y];
                        }
                    }
                }
                let ch = char::from_u32(0x2800 + mask as u32).unwrap_or('⠀');
                self.put_char(x + cx, y + cy, ch, row_color, None, false);
            }
        }
    }

    /// Exports each row as structured `Vec<ColoredSpan>` by coalescing runs of equal style.
    pub fn to_colored_rows(&self) -> Vec<Vec<ColoredSpan>> {
        let mut rows = Vec::with_capacity(self.height);
        for y in 0..self.height {
            let mut spans: Vec<ColoredSpan> = Vec::new();
            let row_start = y * self.width;
            let mut cur_fg = AnsiColor::Default;
            let mut cur_bg: Option<AnsiColor> = None;
            let mut cur_bold = false;
            let mut buf = String::new();

            for x in 0..self.width {
                let cell = self.cells[row_start + x];
                if !buf.is_empty()
                    && (cell.fg != cur_fg || cell.bg != cur_bg || cell.bold != cur_bold)
                {
                    spans.push(ColoredSpan {
                        text: std::mem::take(&mut buf),
                        fg: cur_fg,
                        bg: cur_bg,
                        bold: cur_bold,
                        dim: false,
                        reverse: false,
                    });
                }
                if buf.is_empty() {
                    cur_fg = cell.fg;
                    cur_bg = cell.bg;
                    cur_bold = cell.bold;
                }
                buf.push(cell.ch);
            }
            if !buf.is_empty() {
                spans.push(ColoredSpan {
                    text: buf,
                    fg: cur_fg,
                    bg: cur_bg,
                    bold: cur_bold,
                    dim: false,
                    reverse: false,
                });
            }
            rows.push(spans);
        }
        rows
    }

    pub fn to_plain_lines(&self) -> Vec<String> {
        let mut lines = Vec::with_capacity(self.height);
        for y in 0..self.height {
            let row_start = y * self.width;
            let mut s = String::with_capacity(self.width);
            for x in 0..self.width {
                s.push(self.cells[row_start + x].ch);
            }
            lines.push(s);
        }
        lines
    }

    pub fn to_ansi_lines(&self) -> Vec<String> {
        self.to_colored_rows()
            .iter()
            .map(|row| spans_to_ansi(row))
            .collect()
    }

    pub fn to_ansi_string(&self) -> String {
        self.to_ansi_lines().join("\n")
    }
}

fn gradient_color(pct: f32) -> AnsiColor {
    if pct >= 75.0 {
        METER_HIGH
    } else if pct >= 45.0 {
        METER_MID
    } else {
        METER_LOW
    }
}

/// Process table sort column in the `btop` `proc` pane.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BtopSort {
    Pid,
    Program,
    Threads,
    User,
    Memory,
    Cpu,
}

impl BtopSort {
    const ALL: [Self; 6] = [
        Self::Pid,
        Self::Program,
        Self::Threads,
        Self::User,
        Self::Memory,
        Self::Cpu,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Pid => "pid",
            Self::Program => "program",
            Self::Threads => "threads",
            Self::User => "user",
            Self::Memory => "memory",
            Self::Cpu => "cpu lazy",
        }
    }

    pub fn next(self) -> Self {
        let idx = Self::ALL.iter().position(|&c| c == self).unwrap_or(5);
        Self::ALL[(idx + 1) % Self::ALL.len()]
    }

    pub fn prev(self) -> Self {
        let idx = Self::ALL.iter().position(|&c| c == self).unwrap_or(5);
        Self::ALL[(idx + Self::ALL.len() - 1) % Self::ALL.len()]
    }
}

/// Action emitted by `BtopApp::handle_key`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BtopAction {
    Continue,
    Terminated(u32),
    Quit,
}

/// Rendered CLI output of `btop`.
#[derive(Debug, Clone)]
pub struct BtopOutput {
    pub screen: Option<BtopScreen>,
    pub plain_lines: Vec<String>,
    pub ansi_lines: Vec<String>,
    pub colored_rows: Vec<Vec<ColoredSpan>>,
    pub exit_code: i32,
}

/// Interactive `btop++` dashboard state with rolling Braille graph histories.
#[derive(Debug, Clone)]
pub struct BtopApp {
    pub cpu_history: VecDeque<f32>,
    pub net_rx_history: VecDeque<f32>,
    pub net_tx_history: VecDeque<f32>,
    pub sort: BtopSort,
    pub sort_desc: bool,
    pub selected_index: usize,
    pub scroll_offset: usize,
    pub filter_text: String,
    pub filter_editing: bool,
    pub status_message: Option<String>,
    pub terminated_pids: Vec<u32>,
    pub running: bool,
    max_history: usize,
}

impl Default for BtopApp {
    fn default() -> Self {
        Self::new()
    }
}

impl BtopApp {
    pub fn new() -> Self {
        let max_history = 240;
        let mut cpu_history = VecDeque::with_capacity(max_history);
        let mut net_rx_history = VecDeque::with_capacity(max_history);
        let mut net_tx_history = VecDeque::with_capacity(max_history);

        // Pre-seed realistic initial waveform history so the first frame has live Braille plots.
        for i in 0..96 {
            let t = i as f32 * 0.22;
            let cpu = (26.0 + t.sin() * 16.0 + (t * 0.43).cos() * 11.0).clamp(4.0, 94.0);
            let rx = (380.0 + (t * 0.9).sin() * 210.0 + (t * 0.35).cos() * 90.0).max(20.0);
            let tx = (92.0 + (t * 0.7).cos() * 48.0 + (t * 0.29).sin() * 22.0).max(8.0);
            cpu_history.push_back(cpu);
            net_rx_history.push_back(rx);
            net_tx_history.push_back(tx);
        }

        Self {
            cpu_history,
            net_rx_history,
            net_tx_history,
            sort: BtopSort::Cpu,
            sort_desc: true,
            selected_index: 0,
            scroll_offset: 0,
            filter_text: String::new(),
            filter_editing: false,
            status_message: None,
            terminated_pids: Vec::new(),
            running: true,
            max_history,
        }
    }

    /// Appends the latest telemetry snapshot values to the Braille graph histories.
    pub fn push_sample(&mut self, snap: &SystemTelemetrySnapshot) {
        if self.cpu_history.len() >= self.max_history {
            self.cpu_history.pop_front();
        }
        self.cpu_history.push_back(snap.total_cpu_pct());

        if self.net_rx_history.len() >= self.max_history {
            self.net_rx_history.pop_front();
        }
        self.net_rx_history.push_back(snap.net_rx_kib_s as f32);

        if self.net_tx_history.len() >= self.max_history {
            self.net_tx_history.pop_front();
        }
        self.net_tx_history.push_back(snap.net_tx_kib_s as f32);
    }

    /// Returns processes filtered and sorted according to the current `proc` pane settings.
    pub fn visible_processes<'a>(&self, snap: &'a SystemTelemetrySnapshot) -> Vec<&'a ProcessSample> {
        let mut list: Vec<&ProcessSample> = snap
            .processes
            .iter()
            .filter(|p| {
                if self.filter_text.is_empty() {
                    true
                } else {
                    let ql = self.filter_text.to_ascii_lowercase();
                    p.command.to_ascii_lowercase().contains(&ql)
                        || p.user.to_ascii_lowercase().contains(&ql)
                        || p.pid.to_string().contains(&ql)
                }
            })
            .collect();

        list.sort_by(|a, b| {
            let ord = match self.sort {
                BtopSort::Pid => a.pid.cmp(&b.pid),
                BtopSort::Program => a
                    .command
                    .to_ascii_lowercase()
                    .cmp(&b.command.to_ascii_lowercase()),
                BtopSort::Threads => a.threads.cmp(&b.threads).then_with(|| a.pid.cmp(&b.pid)),
                BtopSort::User => a
                    .user
                    .to_ascii_lowercase()
                    .cmp(&b.user.to_ascii_lowercase())
                    .then_with(|| a.pid.cmp(&b.pid)),
                BtopSort::Memory => a.res_kib.cmp(&b.res_kib).then_with(|| a.pid.cmp(&b.pid)),
                BtopSort::Cpu => a
                    .cpu_pct
                    .partial_cmp(&b.cpu_pct)
                    .unwrap_or(Ordering::Equal)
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

    pub fn selected_pid(&self, snap: &SystemTelemetrySnapshot) -> Option<u32> {
        let visible = self.visible_processes(snap);
        if visible.is_empty() {
            return None;
        }
        let idx = self.selected_index.min(visible.len() - 1);
        Some(visible[idx].pid)
    }

    /// Processes an interactive key press in `btop`.
    pub fn handle_key(
        &mut self,
        key: KeyEvent,
        snap: &mut SystemTelemetrySnapshot,
    ) -> BtopAction {
        if self.filter_editing {
            match key {
                KeyEvent::Enter => {
                    self.filter_editing = false;
                    self.selected_index = 0;
                    self.scroll_offset = 0;
                    self.status_message = if self.filter_text.is_empty() {
                        Some("Filter cleared".to_string())
                    } else {
                        Some(format!("Filter: {}", self.filter_text))
                    };
                }
                KeyEvent::Escape => {
                    self.filter_editing = false;
                    self.filter_text.clear();
                    self.selected_index = 0;
                    self.scroll_offset = 0;
                }
                KeyEvent::Backspace => {
                    self.filter_text.pop();
                    self.selected_index = 0;
                }
                KeyEvent::Char(c) if !c.is_control() => {
                    self.filter_text.push(c);
                    self.selected_index = 0;
                }
                _ => {}
            }
            return BtopAction::Continue;
        }

        let count = self.visible_processes(snap).len();
        match key {
            KeyEvent::Char('q') | KeyEvent::Char('Q') | KeyEvent::Escape => {
                self.running = false;
                BtopAction::Quit
            }
            KeyEvent::Up => {
                if self.selected_index > 0 {
                    self.selected_index -= 1;
                }
                if self.selected_index < self.scroll_offset {
                    self.scroll_offset = self.selected_index;
                }
                BtopAction::Continue
            }
            KeyEvent::Down => {
                if count > 0 && self.selected_index + 1 < count {
                    self.selected_index += 1;
                }
                BtopAction::Continue
            }
            KeyEvent::PageUp => {
                self.selected_index = self.selected_index.saturating_sub(8);
                if self.selected_index < self.scroll_offset {
                    self.scroll_offset = self.selected_index;
                }
                BtopAction::Continue
            }
            KeyEvent::PageDown => {
                if count > 0 {
                    self.selected_index = (self.selected_index + 8).min(count - 1);
                }
                BtopAction::Continue
            }
            KeyEvent::Home => {
                self.selected_index = 0;
                self.scroll_offset = 0;
                BtopAction::Continue
            }
            KeyEvent::End => {
                if count > 0 {
                    self.selected_index = count - 1;
                }
                BtopAction::Continue
            }
            KeyEvent::Left => {
                self.sort = self.sort.prev();
                self.status_message = Some(format!("Sort: {}", self.sort.label()));
                BtopAction::Continue
            }
            KeyEvent::Right => {
                self.sort = self.sort.next();
                self.status_message = Some(format!("Sort: {}", self.sort.label()));
                BtopAction::Continue
            }
            KeyEvent::Char('r') | KeyEvent::Char('R') => {
                self.sort_desc = !self.sort_desc;
                BtopAction::Continue
            }
            KeyEvent::Char('f') | KeyEvent::Char('F') => {
                self.filter_editing = true;
                BtopAction::Continue
            }
            KeyEvent::Char('t') | KeyEvent::Char('T') | KeyEvent::Char('k') | KeyEvent::Char('K') => {
                if let Some(pid) = self.selected_pid(snap) {
                    if let Some(pos) = snap.processes.iter().position(|p| p.pid == pid) {
                        let name = snap.processes[pos].command.clone();
                        snap.processes.remove(pos);
                        self.terminated_pids.push(pid);
                        self.status_message = Some(format!("Terminated {pid} ({name})"));
                        let rem = self.visible_processes(snap).len();
                        if rem == 0 {
                            self.selected_index = 0;
                        } else if self.selected_index >= rem {
                            self.selected_index = rem - 1;
                        }
                        return BtopAction::Terminated(pid);
                    }
                }
                BtopAction::Continue
            }
            _ => BtopAction::Continue,
        }
    }

    /// Renders the complete multi-pane `btop++` dashboard to a `BtopScreen` grid.
    pub fn render(&self, snap: &SystemTelemetrySnapshot, width: usize, height: usize) -> BtopScreen {
        let mut screen = BtopScreen::new(width, height);
        let w = screen.width;
        let h = screen.height;

        // Top pane (`cpu`): ~38% of height (minimum 9 rows on 24-row terminal)
        let cpu_h = ((h * 38) / 100).clamp(9, h.saturating_sub(12));
        let bottom_y = cpu_h;
        let bottom_h = h.saturating_sub(cpu_h);

        // Bottom left column (`mem` + `net`): ~44% width; right column (`proc`): ~56% width
        let left_w = ((w * 44) / 100).max(34).min(w.saturating_sub(42));
        let right_x = left_w;
        let right_w = w.saturating_sub(left_w);

        let mem_h = (bottom_h / 2).max(7);
        let net_y = bottom_y + mem_h;
        let net_h = h.saturating_sub(net_y);

        self.draw_cpu_pane(&mut screen, snap, 0, 0, w, cpu_h);
        self.draw_mem_disks_pane(&mut screen, snap, 0, bottom_y, left_w, mem_h);
        self.draw_net_pane(&mut screen, snap, 0, net_y, left_w, net_h);
        self.draw_proc_pane(&mut screen, snap, right_x, bottom_y, right_w, bottom_h);

        screen
    }

    fn draw_cpu_pane(
        &self,
        screen: &mut BtopScreen,
        snap: &SystemTelemetrySnapshot,
        x: usize,
        y: usize,
        w: usize,
        h: usize,
    ) {
        let ghz = snap.cpu_freq_mhz as f32 / 1000.0;
        let hours = snap.uptime_secs / 3600;
        let mins = (snap.uptime_secs % 3600) / 60;
        let right_label = format!(
            "{:.2} GHz  up {:02}:{:02}  {:02}:{:02}:{:02}",
            ghz, hours, mins, snap.clock_hms.0, snap.clock_hms.1, snap.clock_hms.2
        );
        screen.draw_box(x, y, w, h, "¹cpu", Some(&right_label), BORDER_CPU);

        let inner_x = x + 1;
        let inner_y = y + 1;
        let inner_w = w.saturating_sub(2);
        let inner_h = h.saturating_sub(2);
        if inner_w < 20 || inner_h < 4 {
            return;
        }

        // Split interior into left Braille graph and right per-core meters
        let cores_w = (inner_w * 40 / 100).clamp(24, 38).min(inner_w.saturating_sub(12));
        let graph_w = inner_w.saturating_sub(cores_w + 1);

        // Braille CPU history graph
        let graph_h = inner_h.saturating_sub(1);
        screen.draw_braille_graph(
            inner_x,
            inner_y,
            graph_w,
            graph_h,
            &self.cpu_history,
            100.0,
            None,
        );

        // Bottom status line under graph: model + total CPU %
        let total_cpu = snap.total_cpu_pct();
        let cpu_summary = format!(
            "CPU {:4.1}%  us:{:4.1}% sy:{:4.1}% id:{:4.1}%",
            total_cpu, snap.cpu_us, snap.cpu_sy, snap.cpu_id
        );
        screen.draw_text(
            inner_x,
            inner_y + inner_h - 1,
            graph_w,
            &cpu_summary,
            HEADER_ACCENT,
            None,
            true,
        );

        // Right sub-panel: per-core horizontal bar meters + load average
        let cx = inner_x + graph_w + 1;
        let lav_line = format!(
            "LAV: {:.2} {:.2} {:.2}",
            snap.load_avg[0], snap.load_avg[1], snap.load_avg[2]
        );
        screen.draw_text(cx, inner_y, cores_w, &lav_line, TEXT_BRIGHT, None, true);

        let meter_rows = inner_h.saturating_sub(1);
        let core_count = snap.per_core_pct.len();
        let two_cols = core_count > meter_rows && cores_w >= 26;

        if two_cols {
            let col_w = cores_w / 2;
            let bar_w = col_w.saturating_sub(8);
            for row in 0..meter_rows {
                for col in 0..2 {
                    let core_idx = row + col * meter_rows;
                    if core_idx >= core_count {
                        continue;
                    }
                    let pct = snap.per_core_pct[core_idx];
                    let cell_x = cx + col * col_w;
                    let cell_y = inner_y + 1 + row;
                    screen.draw_text(
                        cell_x,
                        cell_y,
                        3,
                        &format!("C{core_idx}"),
                        HEADER_ACCENT,
                        None,
                        true,
                    );
                    screen.draw_meter_bar(cell_x + 3, cell_y, bar_w, pct);
                    screen.draw_text(
                        cell_x + 3 + bar_w,
                        cell_y,
                        5,
                        &format!(" {:2.0}%", pct),
                        gradient_color(pct),
                        None,
                        false,
                    );
                }
            }
        } else {
            let bar_w = cores_w.saturating_sub(9);
            for (row, &pct) in snap.per_core_pct.iter().take(meter_rows).enumerate() {
                let cell_y = inner_y + 1 + row;
                screen.draw_text(cx, cell_y, 3, &format!("C{row}"), HEADER_ACCENT, None, true);
                screen.draw_meter_bar(cx + 3, cell_y, bar_w, pct);
                screen.draw_text(
                    cx + 3 + bar_w,
                    cell_y,
                    6,
                    &format!(" {:3.0}%", pct),
                    gradient_color(pct),
                    None,
                    false,
                );
            }
        }
    }

    fn draw_mem_disks_pane(
        &self,
        screen: &mut BtopScreen,
        snap: &SystemTelemetrySnapshot,
        x: usize,
        y: usize,
        w: usize,
        h: usize,
    ) {
        let total_gib = snap.mem_total_mib / 1024.0;
        let right = format!("Total: {:.1} GiB", total_gib);
        screen.draw_box(x, y, w, h, "²mem", Some(&right), BORDER_MEM);

        let ix = x + 1;
        let iy = y + 1;
        let iw = w.saturating_sub(2);
        let ih = h.saturating_sub(2);
        if iw < 16 || ih < 4 {
            return;
        }

        let total = snap.mem_total_mib.max(1.0);
        let used_pct = ((snap.mem_used_mib / total) * 100.0) as f32;
        let avail_pct = ((snap.mem_avail_mib / total) * 100.0) as f32;
        let cache_pct = ((snap.mem_buff_cache_mib / total) * 100.0) as f32;
        let free_pct = ((snap.mem_free_mib / total) * 100.0) as f32;

        let rows: [(&str, f64, f32); 4] = [
            ("Used ", snap.mem_used_mib / 1024.0, used_pct),
            ("Avail", snap.mem_avail_mib / 1024.0, avail_pct),
            ("Cache", snap.mem_buff_cache_mib / 1024.0, cache_pct),
            ("Free ", snap.mem_free_mib / 1024.0, free_pct),
        ];

        let bar_w = iw.saturating_sub(18);
        for (idx, (label, gib, pct)) in rows.iter().enumerate() {
            if idx >= ih {
                break;
            }
            let ry = iy + idx;
            screen.draw_text(ix, ry, 5, label, TEXT_BRIGHT, None, true);
            screen.draw_meter_bar(ix + 6, ry, bar_w, *pct);
            screen.draw_text(
                ix + 6 + bar_w,
                ry,
                12,
                &format!(" {:4.1}G {:2.0}%", gib, pct),
                gradient_color(*pct),
                None,
                false,
            );
        }

        // Disk C:\ bar on remaining row(s)
        if ih >= 5 {
            if let Some(disk) = snap.disks.first() {
                let disk_pct = ((disk.used_gib / disk.total_gib.max(0.01)) * 100.0) as f32;
                let ry = iy + 4;
                screen.draw_text(ix, ry, 5, &disk.mount, BORDER_MEM, None, true);
                screen.draw_meter_bar(ix + 6, ry, bar_w, disk_pct);
                screen.draw_text(
                    ix + 6 + bar_w,
                    ry,
                    12,
                    &format!(" {:4.1}G {:2.0}%", disk.used_gib, disk_pct),
                    gradient_color(disk_pct),
                    None,
                    false,
                );
            }
        }
    }

    fn draw_net_pane(
        &self,
        screen: &mut BtopScreen,
        snap: &SystemTelemetrySnapshot,
        x: usize,
        y: usize,
        w: usize,
        h: usize,
    ) {
        let title = format!("³net {}", snap.net_iface);
        screen.draw_box(x, y, w, h, &title, Some(&snap.net_ip), BORDER_NET);

        let ix = x + 1;
        let iy = y + 1;
        let iw = w.saturating_sub(2);
        let ih = h.saturating_sub(2);
        if iw < 16 || ih < 4 {
            return;
        }

        // Download header + Braille sparkline
        let rx_label = format!(
            "▼ {:6.1} KiB/s  Tot:{:6.1} MiB",
            snap.net_rx_kib_s, snap.net_rx_total_mib
        );
        screen.draw_text(ix, iy, iw, &rx_label, NET_RX_COLOR, None, true);

        let rx_max = self
            .net_rx_history
            .iter()
            .copied()
            .fold(100.0f32, f32::max);
        let rx_graph_h = ((ih.saturating_sub(2)) / 2).max(1);
        screen.draw_braille_graph(
            ix,
            iy + 1,
            iw,
            rx_graph_h,
            &self.net_rx_history,
            rx_max,
            Some(NET_RX_COLOR),
        );

        // Upload header + Braille sparkline
        let tx_y = iy + 1 + rx_graph_h;
        if tx_y < iy + ih {
            let tx_label = format!(
                "▲ {:6.1} KiB/s  Tot:{:6.1} MiB",
                snap.net_tx_kib_s, snap.net_tx_total_mib
            );
            screen.draw_text(ix, tx_y, iw, &tx_label, NET_TX_COLOR, None, true);

            let tx_graph_h = (iy + ih).saturating_sub(tx_y + 1);
            if tx_graph_h > 0 {
                let tx_max = self
                    .net_tx_history
                    .iter()
                    .copied()
                    .fold(50.0f32, f32::max);
                screen.draw_braille_graph(
                    ix,
                    tx_y + 1,
                    iw,
                    tx_graph_h,
                    &self.net_tx_history,
                    tx_max,
                    Some(NET_TX_COLOR),
                );
            }
        }
    }

    fn draw_proc_pane(
        &self,
        screen: &mut BtopScreen,
        snap: &SystemTelemetrySnapshot,
        x: usize,
        y: usize,
        w: usize,
        h: usize,
    ) {
        let sort_dir = if self.sort_desc { "▼" } else { "▲" };
        let right = if self.filter_editing {
            format!("filter: {}_", self.filter_text)
        } else if !self.filter_text.is_empty() {
            format!("f:{}  <{}{}>", self.filter_text, self.sort.label(), sort_dir)
        } else {
            format!("<{}{}>", self.sort.label(), sort_dir)
        };
        screen.draw_box(x, y, w, h, "⁴proc", Some(&right), BORDER_PROC);

        let ix = x + 1;
        let iy = y + 1;
        let iw = w.saturating_sub(2);
        let ih = h.saturating_sub(2);
        if iw < 24 || ih < 3 {
            return;
        }

        // Column header: Pid | Program | Thrd | User | MemB | Cpu%
        let prog_w = iw.saturating_sub(31).max(8);
        let header = format!(
            "{:>5} {:<prog_w$} {:>4} {:<7} {:>5} {:>5}",
            "Pid",
            "Program",
            "Thrd",
            "User",
            "MemB",
            "Cpu%",
            prog_w = prog_w
        );
        screen.draw_text(ix, iy, iw, &header, HEADER_ACCENT, None, true);

        let visible = self.visible_processes(snap);
        let footer_rows = 1;
        let list_rows = ih.saturating_sub(1 + footer_rows);
        let selected = if visible.is_empty() {
            0
        } else {
            self.selected_index.min(visible.len() - 1)
        };
        let mut start = self.scroll_offset;
        if list_rows > 0 {
            if selected >= start + list_rows {
                start = selected + 1 - list_rows;
            } else if selected < start {
                start = selected;
            }
        }

        for (offset, proc_item) in visible.iter().skip(start).take(list_rows).enumerate() {
            let row_idx = start + offset;
            let ry = iy + 1 + offset;
            let is_sel = row_idx == selected;
            let prog_name: String = proc_item.command.chars().take(prog_w).collect();
            let user_name: String = proc_item.user.chars().take(7).collect();
            let mem_str = format_kib_compact(proc_item.res_kib);

            let row_text = format!(
                "{:>5} {:<prog_w$} {:>4} {:<7} {:>5} {:>5.1}",
                proc_item.pid,
                prog_name,
                proc_item.threads,
                user_name,
                mem_str,
                proc_item.cpu_pct,
                prog_w = prog_w
            );

            let fg = if is_sel {
                TEXT_BRIGHT
            } else if proc_item.cpu_pct >= 5.0 {
                METER_MID
            } else {
                AnsiColor::White
            };
            let bg = if is_sel { Some(SELECT_BG) } else { None };
            // Fill full row width when selected for authentic selection bar
            if is_sel {
                for cx in 0..iw {
                    screen.put_char(ix + cx, ry, ' ', fg, bg, true);
                }
            }
            screen.draw_text(ix, ry, iw, &row_text, fg, bg, is_sel);
        }

        // Bottom keybind / status bar inside proc pane
        let footer_y = iy + ih - 1;
        let footer = if let Some(ref msg) = self.status_message {
            format!("{msg} | ↑↓ sel  ←→ sort  f filt  t term  q quit")
        } else {
            format!(
                "{}/{}  ↑↓ sel  ←→ sort  f filt  t term  q quit",
                visible.len(),
                snap.processes.len()
            )
        };
        screen.draw_text(ix, footer_y, iw, &footer, TEXT_MUTED, None, false);
    }
}

fn plain_btop_output(lines: Vec<String>, exit_code: i32) -> BtopOutput {
    let colored_rows: Vec<Vec<ColoredSpan>> = lines
        .iter()
        .map(|l| vec![ColoredSpan::plain(l.clone())])
        .collect();
    let ansi_lines = lines.clone();
    BtopOutput {
        screen: None,
        plain_lines: lines,
        ansi_lines,
        colored_rows,
        exit_code,
    }
}

/// Runs `btop` from the command line, returning a rendered `80x24`+ frame or CLI info.
pub fn run_btop_cli(args: &[&str], snap: &mut SystemTelemetrySnapshot) -> BtopOutput {
    let mut width = 100usize;
    let mut height = 30usize;
    let mut idx = 0;

    while idx < args.len() {
        match args[idx] {
            "-h" | "--help" => {
                return plain_btop_output(
                    vec![
                        "Usage: btop [OPTIONS]".to_string(),
                        String::new(),
                        "Options:".to_string(),
                        "  -v, --version       Print version information".to_string(),
                        "  -h, --help          Show this help message".to_string(),
                        "      --utf-force     Force UTF-8 Braille rendering".to_string(),
                        "  -u, --update <ms>   Set update interval in milliseconds".to_string(),
                        "  -p, --preset <0..9> Start with layout preset".to_string(),
                        "      --size <WxH>    Render frame at explicit columns x rows".to_string(),
                    ],
                    0,
                );
            }
            "-v" | "--version" => {
                return plain_btop_output(vec![BTOP_VERSION.to_string()], 0);
            }
            "--utf-force" => {}
            "-u" | "--update" | "-p" | "--preset" => {
                if args.get(idx + 1).is_none() {
                    return plain_btop_output(
                        vec![format!("btop: {} requires a value", args[idx])],
                        1,
                    );
                }
                idx += 1;
            }
            "--size" => {
                if let Some(&spec) = args.get(idx + 1) {
                    idx += 1;
                    if let Some((w_str, h_str)) = spec.split_once('x') {
                        if let (Ok(w), Ok(h)) = (w_str.parse::<usize>(), h_str.parse::<usize>()) {
                            width = w.max(80);
                            height = h.max(24);
                        } else {
                            return plain_btop_output(
                                vec![format!("btop: invalid --size '{spec}'")],
                                1,
                            );
                        }
                    } else {
                        return plain_btop_output(
                            vec![format!("btop: invalid --size '{spec}' (expected WxH)")],
                            1,
                        );
                    }
                } else {
                    return plain_btop_output(vec!["btop: --size requires WxH".to_string()], 1);
                }
            }
            other => {
                return plain_btop_output(vec![format!("btop: unknown option '{other}'")], 1);
            }
        }
        idx += 1;
    }

    let mut app = BtopApp::new();
    app.push_sample(snap);
    let screen = app.render(snap, width, height);
    let colored_rows = screen.to_colored_rows();
    let plain_lines: Vec<String> = colored_rows.iter().map(|r| spans_to_plain(r)).collect();
    let ansi_lines: Vec<String> = colored_rows.iter().map(|r| spans_to_ansi(r)).collect();

    BtopOutput {
        screen: Some(screen),
        plain_lines,
        ansi_lines,
        colored_rows,
        exit_code: 0,
    }
}

#[cfg(test)]
mod tests {
    use super::super::WindowsEdition;
    use super::*;

    #[test]
    fn renders_all_four_panes_box_drawing_and_braille_graphs() {
        let mut snap = SystemTelemetrySnapshot::default_windows_vm(WindowsEdition::Win11);
        let mut app = BtopApp::new();
        app.push_sample(&snap);
        snap.tick(1000);
        app.push_sample(&snap);

        let screen = app.render(&snap, 100, 30);
        assert_eq!(screen.width, 100);
        assert_eq!(screen.height, 30);

        let plain = screen.to_plain_lines().join("\n");
        assert!(plain.contains("┌"));
        assert!(plain.contains("┘"));
        assert!(plain.contains("¹cpu"));
        assert!(plain.contains("²mem"));
        assert!(plain.contains("³net vibeDOS Ethernet"));
        assert!(plain.contains("⁴proc"));
        assert!(plain.contains("C:\\"));
        assert!(plain.contains("LAV:"));
        assert!(plain.contains("C0"));
        assert!(plain.contains("Pid"));
        assert!(plain.contains("Program"));
        assert!(plain.contains("Cpu%"));

        // Verify live non-empty Unicode Braille dots (U+2801..=U+28FF) are present
        let has_braille_dots = screen
            .cells
            .iter()
            .any(|c| ('\u{2801}'..='\u{28FF}').contains(&c.ch));
        assert!(has_braille_dots, "expected rendered Braille graph cells");

        let ansi = screen.to_ansi_string();
        assert!(ansi.contains("\x1b[38;2;"));
    }

    #[test]
    fn interactive_navigation_sort_filter_terminate_and_quit() {
        let mut snap = SystemTelemetrySnapshot::default_windows_vm(WindowsEdition::Win11);
        let mut app = BtopApp::new();

        // Cycle sort column right and left
        let initial_sort = app.sort;
        app.handle_key(KeyEvent::Right, &mut snap);
        assert_ne!(app.sort, initial_sort);
        app.handle_key(KeyEvent::Left, &mut snap);
        assert_eq!(app.sort, initial_sort);

        // Move selection down and back up
        app.handle_key(KeyEvent::Down, &mut snap);
        assert_eq!(app.selected_index, 1);
        app.handle_key(KeyEvent::Up, &mut snap);
        assert_eq!(app.selected_index, 0);

        // Filter for "pwsh"
        app.handle_key(KeyEvent::Char('f'), &mut snap);
        assert!(app.filter_editing);
        for ch in "pwsh".chars() {
            app.handle_key(KeyEvent::Char(ch), &mut snap);
        }
        app.handle_key(KeyEvent::Enter, &mut snap);
        assert!(!app.filter_editing);
        let vis = app.visible_processes(&snap);
        assert_eq!(vis.len(), 1);
        assert_eq!(vis[0].command, "pwsh.exe");
        let pwsh_pid = vis[0].pid;

        // Terminate selected process with 't'
        let act = app.handle_key(KeyEvent::Char('t'), &mut snap);
        assert_eq!(act, BtopAction::Terminated(pwsh_pid));
        assert!(app.terminated_pids.contains(&pwsh_pid));
        assert!(app.visible_processes(&snap).is_empty());

        // Quit with 'q'
        assert_eq!(app.handle_key(KeyEvent::Char('q'), &mut snap), BtopAction::Quit);
        assert!(!app.running);
    }

    #[test]
    fn cli_entry_handles_version_help_and_explicit_size() {
        let mut snap = SystemTelemetrySnapshot::default();
        let ver = run_btop_cli(&["--version"], &mut snap);
        assert_eq!(ver.exit_code, 0);
        assert_eq!(ver.plain_lines[0], BTOP_VERSION);

        let sized = run_btop_cli(&["--size", "80x24"], &mut snap);
        assert_eq!(sized.exit_code, 0);
        assert_eq!(sized.plain_lines.len(), 24);
        assert_eq!(sized.plain_lines[0].chars().count(), 80);
    }
}
