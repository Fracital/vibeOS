//! `perfmon.exe`: Windows Performance Monitor.
//!
//! Parses Windows PDH counter paths (e.g. `\Processor(_Total)\% Processor Time`,
//! `\Memory\Available MBytes`, `\PhysicalDisk(_Total)\% Disk Time`), maintains
//! bounded rolling sample rings with summary statistics, manages Data Collector
//! Sets with CSV export, and provides interactive mouse/keyboard handling plus
//! RGBA32 rendering via `crate::ported::text_render`.

use std::collections::{BTreeMap, VecDeque};

use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};

/// Default profile identity displayed in Performance Monitor.
pub const PERFMON_OWNER_NAME: &str = "Darcy Reed";
pub const PERFMON_OWNER_EMAIL: &str = "darcy.reed@vibeos.local";
pub const PERFMON_USER_PROFILE: &str = r"C:\Users\user";

/// Navigation tree view active in Performance Monitor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PerfMonView {
    MonitoringTools,
    PerformanceMonitor,
    DataCollectorSets,
    Reports,
}

impl PerfMonView {
    pub fn all() -> &'static [PerfMonView] {
        &[
            PerfMonView::MonitoringTools,
            PerfMonView::PerformanceMonitor,
            PerfMonView::DataCollectorSets,
            PerfMonView::Reports,
        ]
    }

    pub fn label(self) -> &'static str {
        match self {
            PerfMonView::MonitoringTools => "Monitoring Tools",
            PerfMonView::PerformanceMonitor => "Performance Monitor",
            PerfMonView::DataCollectorSets => "Data Collector Sets",
            PerfMonView::Reports => "Reports",
        }
    }

    pub fn next(self) -> Self {
        match self {
            PerfMonView::MonitoringTools => PerfMonView::PerformanceMonitor,
            PerfMonView::PerformanceMonitor => PerfMonView::DataCollectorSets,
            PerfMonView::DataCollectorSets => PerfMonView::Reports,
            PerfMonView::Reports => PerfMonView::MonitoringTools,
        }
    }

    pub fn prev(self) -> Self {
        match self {
            PerfMonView::MonitoringTools => PerfMonView::Reports,
            PerfMonView::PerformanceMonitor => PerfMonView::MonitoringTools,
            PerfMonView::DataCollectorSets => PerfMonView::PerformanceMonitor,
            PerfMonView::Reports => PerfMonView::DataCollectorSets,
        }
    }
}

/// Graph visualization mode in Performance Monitor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PerfGraphType {
    Line,
    Histogram,
    Report,
}

impl PerfGraphType {
    pub fn label(self) -> &'static str {
        match self {
            PerfGraphType::Line => "Line",
            PerfGraphType::Histogram => "Histogram",
            PerfGraphType::Report => "Report",
        }
    }

    pub fn next(self) -> Self {
        match self {
            PerfGraphType::Line => PerfGraphType::Histogram,
            PerfGraphType::Histogram => PerfGraphType::Report,
            PerfGraphType::Report => PerfGraphType::Line,
        }
    }
}

/// Parsed components of a Windows performance counter path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CounterPath {
    pub machine: Option<String>,
    pub object: String,
    pub instance: Option<String>,
    pub counter: String,
}

impl CounterPath {
    /// Parses paths of the form `\Object(Instance)\Counter` or `\\Machine\Object\Counter`.
    pub fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        let (machine, rest) = if let Some(after_unc) = trimmed.strip_prefix("\\\\") {
            let Some(slash) = after_unc.find('\\') else {
                return Err(format!("Missing object in counter path: {}", raw));
            };
            (Some(after_unc[..slash].to_string()), &after_unc[slash + 1..])
        } else if let Some(after_slash) = trimmed.strip_prefix('\\') {
            (None, after_slash)
        } else {
            return Err(format!("Counter path must start with '\\': {}", raw));
        };

        let Some(sep) = rest.find('\\') else {
            return Err(format!("Missing counter name in path: {}", raw));
        };
        let obj_part = &rest[..sep];
        let counter_part = rest[sep + 1..].trim();
        if obj_part.is_empty() || counter_part.is_empty() {
            return Err(format!("Incomplete counter path: {}", raw));
        }

        let (object, instance) = if let (Some(lp), Some(rp)) = (obj_part.find('('), obj_part.rfind(')')) {
            if rp > lp {
                (
                    obj_part[..lp].to_string(),
                    Some(obj_part[lp + 1..rp].to_string()),
                )
            } else {
                (obj_part.to_string(), None)
            }
        } else {
            (obj_part.to_string(), None)
        };

        Ok(Self {
            machine,
            object,
            instance,
            counter: counter_part.to_string(),
        })
    }

    pub fn canonical(&self) -> String {
        let prefix = match &self.machine {
            Some(m) => format!("\\\\{}\\", m),
            None => "\\".to_string(),
        };
        match &self.instance {
            Some(inst) => format!("{}{}({})\\{}", prefix, self.object, inst, self.counter),
            None => format!("{}{}\\{}", prefix, self.object, self.counter),
        }
    }
}

/// Summary statistics over a counter's rolling ring buffer.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CounterStats {
    pub last: f64,
    pub min: f64,
    pub max: f64,
    pub average: f64,
    pub count: usize,
}

/// A live performance counter backed by a fixed-capacity rolling sample ring.
#[derive(Debug, Clone)]
pub struct PerfCounter {
    pub path: CounterPath,
    pub capacity: usize,
    samples: VecDeque<(u64, f64)>,
}

impl PerfCounter {
    pub fn new(path: CounterPath, capacity: usize) -> Self {
        Self {
            path,
            capacity: capacity.max(1),
            samples: VecDeque::with_capacity(capacity.max(1)),
        }
    }

    pub fn push_sample(&mut self, tick: u64, value: f64) {
        if self.samples.len() >= self.capacity {
            self.samples.pop_front();
        }
        self.samples.push_back((tick, value));
    }

    pub fn samples(&self) -> &VecDeque<(u64, f64)> {
        &self.samples
    }

    pub fn stats(&self) -> Option<CounterStats> {
        if self.samples.is_empty() {
            return None;
        }
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        let mut sum = 0.0f64;
        for &(_, v) in &self.samples {
            if v < min {
                min = v;
            }
            if v > max {
                max = v;
            }
            sum += v;
        }
        let last = self.samples.back().map(|&(_, v)| v).unwrap_or(0.0);
        Some(CounterStats {
            last,
            min,
            max,
            average: sum / (self.samples.len() as f64),
            count: self.samples.len(),
        })
    }
}

/// Lifecycle state of a Data Collector Set.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CollectorStatus {
    Stopped,
    Running,
}

/// A PerfMon Data Collector Set.
#[derive(Debug, Clone)]
pub struct DataCollectorSet {
    pub name: String,
    pub status: CollectorStatus,
    pub sample_interval_secs: u32,
    pub counter_paths: Vec<String>,
    pub recorded_rows: Vec<(u64, Vec<f64>)>,
}

/// `perfmon.exe` application state.
#[derive(Debug, Clone)]
pub struct PerfMonApp {
    pub counters: BTreeMap<String, PerfCounter>,
    pub collector_sets: BTreeMap<String, DataCollectorSet>,
    pub ring_capacity: usize,
    tick: u64,
    pub owner_name: String,
    pub owner_email: String,
    pub user_profile: String,
    pub active_view: PerfMonView,
    pub graph_type: PerfGraphType,
    pub selected_counter_index: usize,
    pub selected_collector_index: usize,
    pub paused: bool,
    pub show_legend: bool,
    pub status_message: String,
}

impl Default for PerfMonApp {
    fn default() -> Self {
        Self::new(60)
    }
}

impl PerfMonApp {
    pub fn new(ring_capacity: usize) -> Self {
        let mut app = Self {
            counters: BTreeMap::new(),
            collector_sets: BTreeMap::new(),
            ring_capacity: ring_capacity.max(1),
            tick: 0,
            owner_name: PERFMON_OWNER_NAME.to_string(),
            owner_email: PERFMON_OWNER_EMAIL.to_string(),
            user_profile: PERFMON_USER_PROFILE.to_string(),
            active_view: PerfMonView::PerformanceMonitor,
            graph_type: PerfGraphType::Line,
            selected_counter_index: 0,
            selected_collector_index: 0,
            paused: false,
            show_legend: true,
            status_message: "Ready - Monitoring Local Computer (VIBEOS-PC)".to_string(),
        };
        let _ = app.add_counter(r"\Processor(_Total)\% Processor Time");
        let _ = app.add_counter(r"\Memory\Available MBytes");
        let _ = app.add_counter(r"\PhysicalDisk(_Total)\% Disk Time");
        app.create_collector_set(
            "System Performance",
            1,
            vec![
                r"\Processor(_Total)\% Processor Time".to_string(),
                r"\Memory\Available MBytes".to_string(),
                r"\PhysicalDisk(_Total)\% Disk Time".to_string(),
            ],
        );
        app
    }

    pub fn add_counter(&mut self, raw_path: &str) -> Result<String, String> {
        let parsed = CounterPath::parse(raw_path)?;
        let canonical = parsed.canonical();
        self.counters
            .entry(canonical.clone())
            .or_insert_with(|| PerfCounter::new(parsed, self.ring_capacity));
        Ok(canonical)
    }

    pub fn record_sample(&mut self, raw_path: &str, value: f64) -> Result<(), String> {
        let parsed = CounterPath::parse(raw_path)?;
        let canonical = parsed.canonical();
        self.tick += 1;
        let t = self.tick;
        let counter = self
            .counters
            .entry(canonical)
            .or_insert_with(|| PerfCounter::new(parsed, self.ring_capacity));
        counter.push_sample(t, value);
        Ok(())
    }

    pub fn counter_stats(&self, raw_path: &str) -> Option<CounterStats> {
        let parsed = CounterPath::parse(raw_path).ok()?;
        let canonical = parsed.canonical();
        self.counters.get(&canonical)?.stats()
    }

    pub fn create_collector_set(
        &mut self,
        name: &str,
        sample_interval_secs: u32,
        counter_paths: Vec<String>,
    ) {
        self.collector_sets.insert(
            name.to_string(),
            DataCollectorSet {
                name: name.to_string(),
                status: CollectorStatus::Stopped,
                sample_interval_secs: sample_interval_secs.max(1),
                counter_paths,
                recorded_rows: Vec::new(),
            },
        );
    }

    pub fn start_collector_set(&mut self, name: &str) -> bool {
        if let Some(dcs) = self.collector_sets.get_mut(name) {
            dcs.status = CollectorStatus::Running;
            true
        } else {
            false
        }
    }

    pub fn stop_collector_set(&mut self, name: &str) -> bool {
        if let Some(dcs) = self.collector_sets.get_mut(name) {
            dcs.status = CollectorStatus::Stopped;
            true
        } else {
            false
        }
    }

    /// Captures a snapshot row for every running Data Collector Set using latest counter values.
    pub fn poll_collector_sets(&mut self) {
        self.tick += 1;
        let t = self.tick;
        for dcs in self.collector_sets.values_mut() {
            if dcs.status != CollectorStatus::Running {
                continue;
            }
            let row: Vec<f64> = dcs
                .counter_paths
                .iter()
                .map(|p| {
                    CounterPath::parse(p)
                        .ok()
                        .and_then(|cp| self.counters.get(&cp.canonical()))
                        .and_then(|c| c.stats())
                        .map(|s| s.last)
                        .unwrap_or(0.0)
                })
                .collect();
            dcs.recorded_rows.push((t, row));
        }
    }

    /// Exports a Data Collector Set's recorded samples to CSV.
    pub fn export_collector_csv(&self, name: &str) -> Option<String> {
        let dcs = self.collector_sets.get(name)?;
        let mut out = String::from("Tick");
        for path in &dcs.counter_paths {
            out.push(',');
            out.push('"');
            out.push_str(path);
            out.push('"');
        }
        out.push('\n');
        for (tick, values) in &dcs.recorded_rows {
            out.push_str(&tick.to_string());
            for v in values {
                out.push_str(&format!(",{:.2}", v));
            }
            out.push('\n');
        }
        Some(out)
    }

    /// Records a deterministic synthetic sample for all registered counters and
    /// polls any running Data Collector Sets.
    pub fn sample_now(&mut self) {
        let keys: Vec<String> = self.counters.keys().cloned().collect();
        for (idx, path) in keys.iter().enumerate() {
            let step = (self.tick.wrapping_add(idx as u64 * 17) % 85) as f64;
            let val = if path.contains("Available MBytes") {
                4096.0 + step * 12.0
            } else {
                10.0 + step
            };
            let _ = self.record_sample(path, val);
        }
        self.poll_collector_sets();
        self.status_message = format!("Sampled {} counters at tick {}", keys.len(), self.tick);
    }

    /// Toggles the currently selected Data Collector Set between Running and Stopped.
    pub fn toggle_selected_collector_set(&mut self) -> bool {
        let names: Vec<String> = self.collector_sets.keys().cloned().collect();
        if names.is_empty() {
            return false;
        }
        let idx = self.selected_collector_index.min(names.len() - 1);
        let name = names[idx].clone();
        let is_running = self
            .collector_sets
            .get(&name)
            .map(|d| d.status == CollectorStatus::Running)
            .unwrap_or(false);
        if is_running {
            self.stop_collector_set(&name);
            self.status_message = format!("Stopped Data Collector Set: {}", name);
        } else {
            self.start_collector_set(&name);
            self.poll_collector_sets();
            self.status_message = format!("Started Data Collector Set: {}", name);
        }
        true
    }

    /// Handles a left mouse click at `(x, y)` in a viewport of `(width, height)`.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let wi = width.max(480) as i32;
        let hi = height.max(320) as i32;
        if x < 0 || y < 0 || x >= wi || y >= hi {
            return false;
        }

        // Toolbar row (y: 34..60)
        if (34..=60).contains(&y) {
            if (12..=96).contains(&x) {
                self.paused = !self.paused;
                self.status_message = if self.paused {
                    "Display paused".to_string()
                } else {
                    "Display resumed".to_string()
                };
                return true;
            }
            if (104..=204).contains(&x) {
                self.graph_type = self.graph_type.next();
                self.status_message = format!("Graph type: {}", self.graph_type.label());
                return true;
            }
            if (212..=306).contains(&x) {
                self.sample_now();
                return true;
            }
            if (314..=420).contains(&x) {
                return self.toggle_selected_collector_set();
            }
            if (428..=520).contains(&x) {
                self.show_legend = !self.show_legend;
                self.status_message = if self.show_legend {
                    "Legend enabled".to_string()
                } else {
                    "Legend hidden".to_string()
                };
                return true;
            }
        }

        // Left navigation tree pane (x: 8..172)
        let tree_x = 8;
        let tree_w = 164;
        if x >= tree_x && x < tree_x + tree_w && y >= 72 && y < hi - 24 {
            let views = PerfMonView::all();
            for (i, &view) in views.iter().enumerate() {
                let ry = 94 + (i as i32) * 26;
                if y >= ry && y < ry + 24 {
                    self.active_view = view;
                    self.status_message = format!("View: {}", view.label());
                    return true;
                }
            }
        }

        // Right main pane interactions
        let pane_x = 180;
        if x >= pane_x && x < wi - 8 {
            match self.active_view {
                PerfMonView::PerformanceMonitor => {
                    let table_y = (hi - 118).max(182);
                    if y >= table_y + 22 && y < hi - 24 {
                        let row_idx = ((y - (table_y + 22)) / 22) as usize;
                        if row_idx < self.counters.len() {
                            self.selected_counter_index = row_idx;
                            if let Some((path, _)) = self.counters.iter().nth(row_idx) {
                                self.status_message = format!("Selected counter: {}", path);
                            }
                            return true;
                        }
                    }
                }
                PerfMonView::DataCollectorSets => {
                    let row_start = 114;
                    if y >= row_start && y < hi - 24 {
                        let row_idx = ((y - row_start) / 24) as usize;
                        if row_idx < self.collector_sets.len() {
                            self.selected_collector_index = row_idx;
                            if let Some((name, _)) = self.collector_sets.iter().nth(row_idx) {
                                self.status_message = format!("Selected collector set: {}", name);
                            }
                            return true;
                        }
                    }
                }
                PerfMonView::MonitoringTools | PerfMonView::Reports => {}
            }
        }

        false
    }

    /// Handles a Win32 virtual key press (`VK_*`).
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        match vk {
            0x26 => {
                // VK_UP
                match self.active_view {
                    PerfMonView::DataCollectorSets => {
                        if self.selected_collector_index > 0 {
                            self.selected_collector_index -= 1;
                            return true;
                        }
                    }
                    _ => {
                        if self.selected_counter_index > 0 {
                            self.selected_counter_index -= 1;
                            return true;
                        }
                    }
                }
                false
            }
            0x28 => {
                // VK_DOWN
                match self.active_view {
                    PerfMonView::DataCollectorSets => {
                        if self.selected_collector_index + 1 < self.collector_sets.len() {
                            self.selected_collector_index += 1;
                            return true;
                        }
                    }
                    _ => {
                        if self.selected_counter_index + 1 < self.counters.len() {
                            self.selected_counter_index += 1;
                            return true;
                        }
                    }
                }
                false
            }
            0x09 | 0x27 => {
                // VK_TAB / VK_RIGHT
                self.active_view = self.active_view.next();
                self.status_message = format!("View: {}", self.active_view.label());
                true
            }
            0x25 => {
                // VK_LEFT
                self.active_view = self.active_view.prev();
                self.status_message = format!("View: {}", self.active_view.label());
                true
            }
            0x20 => {
                // VK_SPACE
                if self.active_view == PerfMonView::DataCollectorSets {
                    self.toggle_selected_collector_set()
                } else {
                    self.paused = !self.paused;
                    self.status_message = if self.paused {
                        "Display paused".to_string()
                    } else {
                        "Display resumed".to_string()
                    };
                    true
                }
            }
            0x47 => {
                // 'G' cycles graph type
                self.graph_type = self.graph_type.next();
                self.status_message = format!("Graph type: {}", self.graph_type.label());
                true
            }
            0x4C => {
                // 'L' toggles legend
                self.show_legend = !self.show_legend;
                self.status_message = if self.show_legend {
                    "Legend enabled".to_string()
                } else {
                    "Legend hidden".to_string()
                };
                true
            }
            0x53 | 0x74 => {
                // 'S' or F5 samples counters immediately
                self.sample_now();
                true
            }
            _ => false,
        }
    }

    /// Renders Performance Monitor to an RGBA32 framebuffer using `crate::ported::text_render`.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(480) as usize;
        let h = height.max(320) as usize;
        let wi = w as i32;
        let hi = h as i32;
        let mut buf = vec![0xFFu8; w * h * 4];

        let bg = [0xF0, 0xF0, 0xF0, 0xFF];
        let surface = [0xFF, 0xFF, 0xFF, 0xFF];
        let border = [0xBD, 0xBD, 0xBD, 0xFF];
        let fg = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted = [0x58, 0x58, 0x58, 0xFF];
        let accent = [0x00, 0x66, 0xCC, 0xFF];
        let sel_bg = [0xD6, 0xEA, 0xFA, 0xFF];

        fill_rect(&mut buf, w, 0, 0, wi, hi, bg);

        // Header banner
        fill_rect(&mut buf, w, 0, 0, wi, 28, [0xE4, 0xE8, 0xF0, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            10,
            6,
            "Performance Monitor",
            fg,
            TextStyle::bold(12.0),
            wi / 2,
        );
        let owner_line = format!(
            "{} <{}> | {}",
            self.owner_name, self.owner_email, self.user_profile
        );
        draw_text_rgba32(
            &mut buf,
            w,
            190,
            7,
            &owner_line,
            muted,
            TextStyle::regular(10.0),
            wi - 10,
        );

        // Toolbar controls
        fill_rect(&mut buf, w, 0, 28, wi, 36, [0xEC, 0xEC, 0xEC, 0xFF]);
        stroke_rect(&mut buf, w, 0, 28, wi, 36, border);

        let pause_lbl = if self.paused { "Resume" } else { "Pause" };
        draw_button(&mut buf, w, 12, 34, 84, 24, pause_lbl, fg);
        let graph_lbl = format!("View: {}", self.graph_type.label());
        draw_button(&mut buf, w, 104, 34, 100, 24, &graph_lbl, fg);
        draw_button(&mut buf, w, 212, 34, 94, 24, "Sample Now", fg);
        draw_button(&mut buf, w, 314, 34, 106, 24, "Start/Stop DCS", fg);

        // Legend checkbox
        let cb_x = 430;
        let cb_y = 40;
        fill_rect(&mut buf, w, cb_x, cb_y, 12, 12, surface);
        stroke_rect(&mut buf, w, cb_x, cb_y, 12, 12, [0x44, 0x44, 0x44, 0xFF]);
        if self.show_legend {
            fill_rect(&mut buf, w, cb_x + 3, cb_y + 3, 6, 6, accent);
        }
        draw_text_rgba32(
            &mut buf,
            w,
            cb_x + 17,
            39,
            "Legend",
            fg,
            TextStyle::regular(10.5),
            wi - 8,
        );

        // Left navigation tree
        let tree_x = 8;
        let tree_y = 70;
        let tree_w = 164;
        let tree_h = hi - 96;
        fill_rect(&mut buf, w, tree_x, tree_y, tree_w, tree_h, surface);
        stroke_rect(&mut buf, w, tree_x, tree_y, tree_w, tree_h, border);
        draw_text_rgba32(
            &mut buf,
            w,
            tree_x + 8,
            tree_y + 6,
            "Performance (Local)",
            fg,
            TextStyle::bold(10.5),
            tree_x + tree_w - 6,
        );
        for (i, &view) in PerfMonView::all().iter().enumerate() {
            let ry = 94 + (i as i32) * 26;
            if view == self.active_view {
                fill_rect(&mut buf, w, tree_x + 2, ry, tree_w - 4, 22, sel_bg);
            }
            draw_text_rgba32(
                &mut buf,
                w,
                tree_x + 14,
                ry + 4,
                view.label(),
                fg,
                TextStyle::regular(10.5),
                tree_x + tree_w - 6,
            );
        }

        // Right main pane
        let pane_x = 180;
        let pane_y = 70;
        let pane_w = wi - pane_x - 8;
        let pane_h = hi - 96;
        fill_rect(&mut buf, w, pane_x, pane_y, pane_w, pane_h, surface);
        stroke_rect(&mut buf, w, pane_x, pane_y, pane_w, pane_h, border);

        match self.active_view {
            PerfMonView::PerformanceMonitor => {
                let table_y = (hi - 118).max(182);
                let graph_h = (table_y - pane_y - 10).max(60);
                let gx = pane_x + 8;
                let gy = pane_y + 8;
                let gw = pane_w - 16;
                fill_rect(&mut buf, w, gx, gy, gw, graph_h, [0xFB, 0xFC, 0xFE, 0xFF]);
                stroke_rect(&mut buf, w, gx, gy, gw, graph_h, border);

                // Horizontal grid lines
                for step in 1..4 {
                    let ly = gy + (graph_h * step) / 4;
                    fill_rect(&mut buf, w, gx + 1, ly, gw - 2, 1, [0xE4, 0xE8, 0xEE, 0xFF]);
                }

                let palette: [[u8; 4]; 4] = [
                    [0xCC, 0x22, 0x22, 0xFF],
                    [0x1E, 0x82, 0x4C, 0xFF],
                    [0x00, 0x66, 0xCC, 0xFF],
                    [0xB0, 0x60, 0x00, 0xFF],
                ];

                match self.graph_type {
                    PerfGraphType::Line => {
                        for (ci, (_, counter)) in self.counters.iter().enumerate() {
                            let color = palette[ci % palette.len()];
                            let samples = counter.samples();
                            let n = samples.len();
                            if n == 0 {
                                continue;
                            }
                            let max_v = counter
                                .stats()
                                .map(|s| s.max.max(100.0))
                                .unwrap_or(100.0);
                            for (si, &(_, val)) in samples.iter().enumerate() {
                                let px = gx + 6 + ((si as i32) * (gw - 12)) / (n.max(1) as i32);
                                let norm = (val / max_v).clamp(0.0, 1.0);
                                let py = gy + graph_h - 6 - ((norm * ((graph_h - 12) as f64)) as i32);
                                fill_rect(&mut buf, w, px, py, 4, 4, color);
                            }
                        }
                    }
                    PerfGraphType::Histogram => {
                        let count = self.counters.len().max(1) as i32;
                        let bar_w = ((gw - 24) / count - 8).max(16);
                        for (ci, (_, counter)) in self.counters.iter().enumerate() {
                            let color = palette[ci % palette.len()];
                            let last = counter.stats().map(|s| s.last).unwrap_or(0.0);
                            let max_v = counter.stats().map(|s| s.max.max(100.0)).unwrap_or(100.0);
                            let norm = (last / max_v).clamp(0.0, 1.0);
                            let bh = ((norm * ((graph_h - 16) as f64)) as i32).max(4);
                            let bx = gx + 12 + (ci as i32) * (bar_w + 8);
                            let by = gy + graph_h - 6 - bh;
                            fill_rect(&mut buf, w, bx, by, bar_w, bh, color);
                        }
                    }
                    PerfGraphType::Report => {
                        for (ci, (path, counter)) in self.counters.iter().enumerate() {
                            let ry = gy + 8 + (ci as i32) * 20;
                            if ry + 16 > gy + graph_h {
                                break;
                            }
                            let val_str = counter
                                .stats()
                                .map(|s| format!("{:.2}", s.last))
                                .unwrap_or_else(|| "0.00".to_string());
                            let line = format!("{}: {}", path, val_str);
                            draw_text_rgba32(
                                &mut buf,
                                w,
                                gx + 8,
                                ry,
                                &line,
                                fg,
                                TextStyle::regular(10.5),
                                gx + gw - 8,
                            );
                        }
                    }
                }

                if self.show_legend {
                    // Counter legend / table
                    fill_rect(&mut buf, w, pane_x + 1, table_y, pane_w - 2, 20, [0xEC, 0xEC, 0xEC, 0xFF]);
                    draw_text_rgba32(&mut buf, w, pane_x + 8, table_y + 4, "Counter", fg, TextStyle::bold(10.0), pane_x + pane_w - 110);
                    draw_text_rgba32(&mut buf, w, pane_x + pane_w - 104, table_y + 4, "Last / Avg", fg, TextStyle::bold(10.0), pane_x + pane_w - 6);

                    for (ci, (path, counter)) in self.counters.iter().enumerate() {
                        let ry = table_y + 22 + (ci as i32) * 22;
                        if ry + 20 > pane_y + pane_h {
                            break;
                        }
                        if ci == self.selected_counter_index {
                            fill_rect(&mut buf, w, pane_x + 2, ry, pane_w - 4, 20, sel_bg);
                        }
                        fill_rect(&mut buf, w, pane_x + 8, ry + 6, 8, 8, palette[ci % palette.len()]);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            pane_x + 20,
                            ry + 4,
                            path,
                            fg,
                            TextStyle::regular(10.0),
                            pane_x + pane_w - 108,
                        );
                        let stats_txt = counter
                            .stats()
                            .map(|s| format!("{:.1} / {:.1}", s.last, s.average))
                            .unwrap_or_else(|| "-- / --".to_string());
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            pane_x + pane_w - 104,
                            ry + 4,
                            &stats_txt,
                            muted,
                            TextStyle::regular(10.0),
                            pane_x + pane_w - 6,
                        );
                    }
                }
            }
            PerfMonView::DataCollectorSets => {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    pane_x + 10,
                    pane_y + 10,
                    "User Defined & System Data Collector Sets",
                    fg,
                    TextStyle::bold(11.0),
                    pane_x + pane_w - 10,
                );
                fill_rect(&mut buf, w, pane_x + 2, pane_y + 30, pane_w - 4, 20, [0xEC, 0xEC, 0xEC, 0xFF]);
                draw_text_rgba32(&mut buf, w, pane_x + 10, pane_y + 34, "Name", fg, TextStyle::bold(10.0), pane_x + 160);
                draw_text_rgba32(&mut buf, w, pane_x + 168, pane_y + 34, "Status", fg, TextStyle::bold(10.0), pane_x + 240);
                draw_text_rgba32(&mut buf, w, pane_x + 246, pane_y + 34, "Rows", fg, TextStyle::bold(10.0), pane_x + pane_w - 8);

                for (i, (name, dcs)) in self.collector_sets.iter().enumerate() {
                    let ry = 114 + (i as i32) * 24;
                    if ry + 22 > pane_y + pane_h {
                        break;
                    }
                    if i == self.selected_collector_index {
                        fill_rect(&mut buf, w, pane_x + 2, ry, pane_w - 4, 22, sel_bg);
                    }
                    let status_str = match dcs.status {
                        CollectorStatus::Running => "Running",
                        CollectorStatus::Stopped => "Stopped",
                    };
                    let rows_str = format!("{} rows ({}s)", dcs.recorded_rows.len(), dcs.sample_interval_secs);
                    draw_text_rgba32(&mut buf, w, pane_x + 10, ry + 5, name, fg, TextStyle::regular(10.5), pane_x + 162);
                    draw_text_rgba32(&mut buf, w, pane_x + 168, ry + 5, status_str, accent, TextStyle::regular(10.5), pane_x + 240);
                    draw_text_rgba32(&mut buf, w, pane_x + 246, ry + 5, &rows_str, muted, TextStyle::regular(10.5), pane_x + pane_w - 8);
                }
            }
            PerfMonView::MonitoringTools => {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    pane_x + 12,
                    pane_y + 12,
                    "System Summary",
                    fg,
                    TextStyle::bold(12.0),
                    pane_x + pane_w - 10,
                );
                let lines = [
                    format!("Owner: {} ({})", self.owner_name, self.owner_email),
                    format!("Profile Path: {}", self.user_profile),
                    format!("Active Counters: {}", self.counters.len()),
                    format!("Data Collector Sets: {}", self.collector_sets.len()),
                    format!("Sample Ring Capacity: {}", self.ring_capacity),
                ];
                for (i, line) in lines.iter().enumerate() {
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        pane_x + 12,
                        pane_y + 38 + (i as i32) * 22,
                        line,
                        fg,
                        TextStyle::regular(10.5),
                        pane_x + pane_w - 10,
                    );
                }
            }
            PerfMonView::Reports => {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    pane_x + 12,
                    pane_y + 12,
                    "Performance Reports",
                    fg,
                    TextStyle::bold(12.0),
                    pane_x + pane_w - 10,
                );
                let report_dir = format!(r"{}\PerfLogs\Admin", self.user_profile);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    pane_x + 12,
                    pane_y + 38,
                    &format!("Log Directory: {}", report_dir),
                    muted,
                    TextStyle::regular(10.5),
                    pane_x + pane_w - 10,
                );
                for (i, (name, dcs)) in self.collector_sets.iter().enumerate() {
                    let line = format!(
                        "{}: {} recorded snapshots",
                        name,
                        dcs.recorded_rows.len()
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        pane_x + 12,
                        pane_y + 64 + (i as i32) * 22,
                        &line,
                        fg,
                        TextStyle::regular(10.5),
                        pane_x + pane_w - 10,
                    );
                }
            }
        }

        // Status bar
        fill_rect(&mut buf, w, 0, hi - 20, wi, 20, [0xE4, 0xE4, 0xE4, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            10,
            hi - 16,
            &self.status_message,
            muted,
            TextStyle::regular(10.0),
            wi - 10,
        );

        buf
    }
}

fn fill_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    if w <= 0 || h <= 0 || stride_px == 0 {
        return;
    }
    let height_px = buf.len() / (stride_px * 4);
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + w).min(stride_px as i32).max(0) as usize;
    let y1 = (y + h).min(height_px as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * stride_px * 4;
        for px in x0..x1 {
            let off = row + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn stroke_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    fill_rect(buf, stride_px, x, y, w, 1, rgba);
    fill_rect(buf, stride_px, x, y + h - 1, w, 1, rgba);
    fill_rect(buf, stride_px, x, y, 1, h, rgba);
    fill_rect(buf, stride_px, x + w - 1, y, 1, h, rgba);
}

fn draw_button(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    fg: [u8; 4],
) {
    fill_rect(buf, stride_px, x, y, w, h, [0xE1, 0xE1, 0xE1, 0xFF]);
    stroke_rect(buf, stride_px, x, y, w, h, [0xAD, 0xAD, 0xAD, 0xFF]);
    let tw = measure_text_px(label, TextStyle::regular(10.5));
    let tx = x + ((w - tw) / 2).max(4);
    draw_text_rgba32(
        buf,
        stride_px,
        tx,
        y + 5,
        label,
        fg,
        TextStyle::regular(10.5),
        x + w - 4,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn perfmon_interactive_mouse_keyboard_identity_and_host_text_renderer() {
        use crate::ported::text_render::install_host_text_renderer;
        use std::cell::Cell;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = PerfMonApp::new(30);
        assert_eq!(app.owner_name, "Darcy Reed");
        assert_eq!(app.owner_email, "darcy.reed@vibeos.local");
        assert_eq!(app.user_profile, r"C:\Users\user");

        let w = 640u32;
        let h = 400u32;
        let fb_initial = app.render_rgba32(w, h);

        // Click "Sample Now" button to populate live counter traces
        assert!(app.handle_mouse_click(250, 44, w, h));
        let fb_sampled = app.render_rgba32(w, h);
        assert_ne!(fb_initial, fb_sampled);

        // Click "View: Line" button to switch to Histogram
        assert!(app.handle_mouse_click(150, 44, w, h));
        assert_eq!(app.graph_type, PerfGraphType::Histogram);
        let fb_histogram = app.render_rgba32(w, h);
        assert_ne!(fb_sampled, fb_histogram);

        // Click "Data Collector Sets" node in left tree
        assert!(app.handle_mouse_click(60, 152, w, h));
        assert_eq!(app.active_view, PerfMonView::DataCollectorSets);
        let fb_dcs = app.render_rgba32(w, h);
        assert_ne!(fb_histogram, fb_dcs);

        // Spacebar starts the selected collector set
        assert!(app.handle_keydown(0x20));
        assert_eq!(
            app.collector_sets.get("System Performance").unwrap().status,
            CollectorStatus::Running
        );
        let fb_dcs_running = app.render_rgba32(w, h);
        assert_ne!(fb_dcs, fb_dcs_running);

        // Tab cycles to Reports view
        assert!(app.handle_keydown(0x09));
        assert_eq!(app.active_view, PerfMonView::Reports);
        let fb_reports = app.render_rgba32(w, h);
        assert_ne!(fb_dcs_running, fb_reports);

        // Verify host TrueType text renderer draw & measure callbacks fire
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
