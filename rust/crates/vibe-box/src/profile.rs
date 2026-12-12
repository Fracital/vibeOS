//! VirtualBox-styled Session Information overlay and live Profile Viewer for vibeBox.
//!
//! Tracks a 90-sample rolling history of MIPS, FPS, render time, host RSS and CPU load,
//! samples active host threads (`/proc/self/task`), engine subsystems and guest EXE/kernel
//! execution contexts into proportional color-coded consumer blocks, and renders both
//! Compact and Full VirtualBox-styled overlays directly with Cairo.

use std::collections::{HashMap, VecDeque};

use gtk4 as gtk;
use gtk::cairo;

use crate::engine::EngineProfileProbe;

/// Default rolling ring-buffer depth (90 samples = 45 s at 500 ms cadence).
pub const PROFILE_HISTORY_LEN: usize = 90;

/// Maximum number of individual consumer block tiles shown in the full overlay.
pub const MAX_CONSUMER_BLOCKS: usize = 8;

/// Overlay visibility and detail mode cycled by F12.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum OverlayMode {
	Hidden = 0,
	Compact = 1,
	Full = 2,
}

impl OverlayMode {
	pub fn next(self) -> Self {
		match self {
			OverlayMode::Hidden => OverlayMode::Compact,
			OverlayMode::Compact => OverlayMode::Full,
			OverlayMode::Full => OverlayMode::Hidden,
		}
	}

	pub fn from_u8(v: u8) -> Self {
		match v {
			1 => OverlayMode::Compact,
			2 => OverlayMode::Full,
			_ => OverlayMode::Hidden,
		}
	}

	pub fn label(self) -> &'static str {
		match self {
			OverlayMode::Hidden => "Hidden",
			OverlayMode::Compact => "Session HUD",
			OverlayMode::Full => "Profile Viewer",
		}
	}
}

/// One periodic telemetry sample (every 500 ms).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ProfileSample {
	pub mips: f64,
	pub fps: f64,
	pub render_ms: f64,
	pub guest_ms: f64,
	pub rss_mb: f64,
	pub cpu_pct: f64,
	pub disk_active: bool,
	pub net_active: bool,
}

/// Summary statistics for a single metric series.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SeriesStats {
	pub current: f64,
	pub min: f64,
	pub avg: f64,
	pub peak: f64,
}

/// Rolling ring buffer of `ProfileSample` entries.
#[derive(Clone, Debug)]
pub struct ProfileHistory {
	samples: VecDeque<ProfileSample>,
	capacity: usize,
}

impl Default for ProfileHistory {
	fn default() -> Self {
		Self::new(PROFILE_HISTORY_LEN)
	}
}

impl ProfileHistory {
	pub fn new(capacity: usize) -> Self {
		let cap = capacity.max(1);
		Self { samples: VecDeque::with_capacity(cap), capacity: cap }
	}

	pub fn push(&mut self, sample: ProfileSample) {
		if self.samples.len() >= self.capacity {
			self.samples.pop_front();
		}
		self.samples.push_back(sample);
	}

	pub fn len(&self) -> usize {
		self.samples.len()
	}

	pub fn is_empty(&self) -> bool {
		self.samples.is_empty()
	}

	pub fn capacity(&self) -> usize {
		self.capacity
	}

	pub fn latest(&self) -> Option<&ProfileSample> {
		self.samples.back()
	}

	pub fn series(&self, extract: impl Fn(&ProfileSample) -> f64) -> Vec<f64> {
		self.samples.iter().map(extract).collect()
	}

	pub fn stats(&self, extract: impl Fn(&ProfileSample) -> f64) -> SeriesStats {
		if self.samples.is_empty() {
			return SeriesStats::default();
		}
		let mut min = f64::INFINITY;
		let mut peak = f64::NEG_INFINITY;
		let mut sum = 0.0;
		let mut current = 0.0;
		for s in &self.samples {
			let v = extract(s);
			if v < min {
				min = v;
			}
			if v > peak {
				peak = v;
			}
			sum += v;
			current = v;
		}
		SeriesStats { current, min, avg: sum / self.samples.len() as f64, peak }
	}
}

/// Y-axis scaling helper for Cairo usage graphs.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GraphScale {
	pub min: f64,
	pub max: f64,
}

impl GraphScale {
	/// Builds a 0-based scale with headroom above peak, clamped to at least `floor_max`
	/// (or locked to `fixed_max` when provided, e.g. 100.0 for CPU percentage).
	pub fn from_values(values: &[f64], floor_max: f64, fixed_max: Option<f64>) -> Self {
		if let Some(mx) = fixed_max {
			return Self { min: 0.0, max: mx.max(1e-6) };
		}
		let peak = values.iter().copied().fold(0.0_f64, f64::max);
		let raw = (peak * 1.15).max(floor_max).max(1e-6);
		let max = nice_ceil(raw);
		Self { min: 0.0, max }
	}

	/// Maps a raw value to `[0.0, 1.0]` within this scale.
	pub fn normalize(&self, value: f64) -> f64 {
		let span = (self.max - self.min).max(1e-9);
		((value - self.min) / span).clamp(0.0, 1.0)
	}

	/// Maps a raw value to a vertical Cairo coordinate in `[top, top + height]`.
	pub fn y_for_value(&self, value: f64, top: f64, height: f64) -> f64 {
		top + height * (1.0 - self.normalize(value))
	}
}

fn nice_ceil(v: f64) -> f64 {
	if v <= 0.0 || !v.is_finite() {
		return 1.0;
	}
	let exp = v.log10().floor();
	let base = 10.0_f64.powf(exp);
	let f = v / base;
	let step = if f <= 1.0 {
		1.0
	} else if f <= 2.0 {
		2.0
	} else if f <= 2.5 {
		2.5
	} else if f <= 5.0 {
		5.0
	} else {
		10.0
	};
	step * base
}

/// Category of an active consumer block in the Profile Viewer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConsumerKind {
	GuestExe,
	CpuThread,
	RenderThread,
	DiskIo,
	AudioDma,
	HostThread,
}

impl ConsumerKind {
	pub fn badge(self) -> &'static str {
		match self {
			ConsumerKind::GuestExe => "EXE",
			ConsumerKind::CpuThread => "CPU",
			ConsumerKind::RenderThread => "GPU",
			ConsumerKind::DiskIo => "I/O",
			ConsumerKind::AudioDma => "DMA",
			ConsumerKind::HostThread => "THR",
		}
	}

	pub fn default_color(self) -> (f64, f64, f64) {
		match self {
			ConsumerKind::GuestExe => (0.31, 0.65, 1.00),     // VirtualBox blue
			ConsumerKind::CpuThread => (0.22, 0.85, 0.66),    // Teal
			ConsumerKind::RenderThread => (0.99, 0.77, 0.10), // Amber
			ConsumerKind::DiskIo => (1.00, 0.48, 0.35),       // Coral
			ConsumerKind::AudioDma => (0.70, 0.59, 0.99),     // Violet
			ConsumerKind::HostThread => (0.45, 0.82, 0.42),   // Green
		}
	}
}

/// One active EXE, subsystem, or thread consumer rendered as a proportional block.
#[derive(Clone, Debug, PartialEq)]
pub struct ProfileConsumerBlock {
	pub name: String,
	pub kind: ConsumerKind,
	pub pid_tid: String,
	pub cpu_pct: f64,
	pub mem_mb: f64,
	pub block_load: f64,
	pub color: (f64, f64, f64),
}

/// Horizontal layout geometry for one segment inside the stacked consumer block bar.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ConsumerBlockSegment {
	pub index: usize,
	pub x: f64,
	pub width: f64,
	pub share: f64,
}

/// Snapshot of active EXEs and thread consumers for one telemetry interval.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ConsumerSnapshot {
	pub consumers: Vec<ProfileConsumerBlock>,
	pub total_cpu_pct: f64,
	pub active_threads: usize,
	pub active_exes: usize,
	pub disk_active: bool,
	pub net_active: bool,
}

impl ConsumerSnapshot {
	/// Sorts consumers by CPU share descending, caps to `max_blocks`, normalizes
	/// percentages if they exceed 100%, computes `block_load`, and updates counts.
	pub fn normalize_and_sort(&mut self, max_blocks: usize) {
		self.consumers.retain(|c| c.cpu_pct.is_finite() && c.cpu_pct >= 0.0);
		self.consumers.sort_by(|a, b| b.cpu_pct.partial_cmp(&a.cpu_pct).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.name.cmp(&b.name)));
		if max_blocks > 0 && self.consumers.len() > max_blocks {
			self.consumers.truncate(max_blocks);
		}
		let sum: f64 = self.consumers.iter().map(|c| c.cpu_pct).sum();
		if sum > 100.0 {
			let scale = 100.0 / sum;
			for c in &mut self.consumers {
				c.cpu_pct *= scale;
			}
		}
		let peak = self.consumers.iter().map(|c| c.cpu_pct).fold(0.0_f64, f64::max).max(1.0);
		for c in &mut self.consumers {
			c.block_load = (c.cpu_pct / peak).clamp(0.05, 1.0);
		}
		self.total_cpu_pct = self.consumers.iter().map(|c| c.cpu_pct).sum::<f64>().clamp(0.0, 100.0);
		self.active_exes = self.consumers.iter().filter(|c| c.kind == ConsumerKind::GuestExe).count();
		self.active_threads = self.consumers.iter().filter(|c| c.kind != ConsumerKind::GuestExe).count();
	}

	/// Computes horizontal block segment geometry for the stacked consumer bar.
	pub fn layout_segments(&self, total_width: f64, gap: f64) -> Vec<ConsumerBlockSegment> {
		if self.consumers.is_empty() || total_width <= 0.0 {
			return Vec::new();
		}
		let n = self.consumers.len();
		let total_gap = gap * (n.saturating_sub(1) as f64);
		let usable = (total_width - total_gap).max(0.0);
		if usable <= 0.0 {
			return Vec::new();
		}
		let sum: f64 = self.consumers.iter().map(|c| c.cpu_pct.max(0.0)).sum();
		let mut out = Vec::with_capacity(n);
		let mut cursor = 0.0;
		for (idx, c) in self.consumers.iter().enumerate() {
			let share = if sum > 1e-6 { c.cpu_pct.max(0.0) / sum } else { 1.0 / n as f64 };
			let w = if idx + 1 == n { (total_width - cursor).max(0.0) } else { (usable * share).max(0.0) };
			out.push(ConsumerBlockSegment { index: idx, x: cursor, width: w, share });
			cursor += w + gap;
		}
		out
	}
}

/// Full profile state shared between the guest thread and the GTK4 draw callback.
#[derive(Clone, Debug)]
pub struct ProfileState {
	pub vm_title: String,
	pub engine_name: String,
	pub paused: bool,
	pub width: u32,
	pub height: u32,
	pub cpus: u32,
	pub total_instructions: u64,
	pub extra_line: String,
	pub history: ProfileHistory,
	pub consumers: ConsumerSnapshot,
}

impl Default for ProfileState {
	fn default() -> Self {
		Self {
			vm_title: String::from("vibeBox"),
			engine_name: String::from("rust"),
			paused: false,
			width: 0,
			height: 0,
			cpus: 1,
			total_instructions: 0,
			extra_line: String::new(),
			history: ProfileHistory::new(PROFILE_HISTORY_LEN),
			consumers: ConsumerSnapshot::default(),
		}
	}
}

impl ProfileState {
	/// Formats the latest telemetry and consumer blocks as JSON fields (without outer braces)
	/// for the vibeNative `vm` stats event.
	pub fn to_json_fields(&self) -> String {
		let s = self.history.latest().copied().unwrap_or_default();
		let mut out = format!(
			"\"renderMs\":{:.2},\"rssMb\":{:.1},\"cpuPct\":{:.1},\"diskActive\":{},\"netActive\":{},\"consumers\":[",
			s.render_ms,
			s.rss_mb,
			s.cpu_pct,
			self.consumers.disk_active,
			self.consumers.net_active
		);
		for (i, c) in self.consumers.consumers.iter().enumerate() {
			if i > 0 {
				out.push(',');
			}
			let name = c.name.replace('\\', "\\\\").replace('"', "\\\"");
			let pid = c.pid_tid.replace('\\', "\\\\").replace('"', "\\\"");
			out.push_str(&format!(
				"{{\"name\":\"{name}\",\"kind\":\"{}\",\"pidTid\":\"{pid}\",\"cpuPct\":{:.1},\"memMb\":{:.1},\"load\":{:.2}}}",
				c.kind.badge(),
				c.cpu_pct,
				c.mem_mb,
				c.block_load
			));
		}
		out.push(']');
		out
	}
}

/// Reads per-thread CPU tick deltas from `/proc/self/task` on Linux.
#[derive(Default)]
struct HostThreadSampler {
	prev_ticks: HashMap<u32, u64>,
}

impl HostThreadSampler {
	fn sample(&mut self) -> Vec<(u32, String, u64)> {
		let mut cur: HashMap<u32, (String, u64)> = HashMap::new();
		let Ok(entries) = std::fs::read_dir("/proc/self/task") else {
			return Vec::new();
		};
		for entry in entries.flatten() {
			let Some(tid) = entry.file_name().to_str().and_then(|s| s.parse::<u32>().ok()) else {
				continue;
			};
			let p = entry.path();
			let name = std::fs::read_to_string(p.join("comm")).map(|s| s.trim().to_string()).unwrap_or_else(|_| format!("tid-{tid}"));
			let stat = std::fs::read_to_string(p.join("stat")).unwrap_or_default();
			if let Some(ticks) = parse_proc_stat_ticks(&stat) {
				cur.insert(tid, (name, ticks));
			}
		}
		let mut out = Vec::new();
		for (tid, (name, ticks)) in &cur {
			let prev = self.prev_ticks.get(tid).copied().unwrap_or(*ticks);
			let delta = ticks.saturating_sub(prev);
			out.push((*tid, name.clone(), delta));
		}
		self.prev_ticks = cur.into_iter().map(|(tid, (_, t))| (tid, t)).collect();
		out.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
		out
	}
}

fn parse_proc_stat_ticks(stat: &str) -> Option<u64> {
	// Fields after the closing ')' of comm: state(0) ppid(1) ... utime(11) stime(12)
	let after = stat.rsplit_once(')')?.1;
	let mut it = after.split_whitespace();
	let utime: u64 = it.nth(11)?.parse().ok()?;
	let stime: u64 = it.next()?.parse().ok()?;
	Some(utime.saturating_add(stime))
}

/// Distinct VirtualBox-inspired palette for consumer blocks so adjacent blocks contrast well.
const BLOCK_PALETTE: &[(f64, f64, f64)] = &[
	(0.28, 0.64, 1.00), // Blue
	(0.20, 0.84, 0.65), // Teal
	(0.99, 0.76, 0.14), // Amber
	(0.98, 0.45, 0.36), // Coral
	(0.69, 0.56, 0.99), // Violet
	(0.42, 0.83, 0.44), // Emerald
	(0.96, 0.53, 0.75), // Rose
	(0.36, 0.78, 0.96), // Sky
];

/// Stateful sampler owned by the guest thread to build `ProfileSample` and `ConsumerSnapshot`.
#[derive(Default)]
pub struct ProfileTracker {
	threads: HostThreadSampler,
	prev_disk_ops: u64,
	prev_net_ops: u64,
	seen_cr3: HashMap<u64, u32>,
}

impl ProfileTracker {
	pub fn new() -> Self {
		Self::default()
	}

	/// Records a telemetry interval into `state`. When `sample_consumers` is false (overlay
	/// hidden), skips `/proc/self/task` scanning and consumer block construction.
	#[allow(clippy::too_many_arguments)]
	pub fn update(
		&mut self,
		state: &mut ProfileState,
		mips: f64,
		fps: f64,
		render_ms: f64,
		guest_ms: f64,
		rss_mb: f64,
		paused: bool,
		probe: &EngineProfileProbe,
		sample_consumers: bool,
	) {
		let frame_budget_ms = 1000.0 / 60.0;
		let cpu_pct = if paused { 0.0 } else { ((guest_ms + render_ms) / frame_budget_ms * 100.0).clamp(0.0, 100.0) };
		let disk_delta = probe.disk_ops.saturating_sub(self.prev_disk_ops);
		let net_delta = probe.net_ops.saturating_sub(self.prev_net_ops);
		self.prev_disk_ops = probe.disk_ops;
		self.prev_net_ops = probe.net_ops;
		let disk_active = disk_delta > 0 || probe.disk_irq_pending;
		let net_active = net_delta > 0;

		state.history.push(ProfileSample { mips, fps, render_ms, guest_ms, rss_mb, cpu_pct, disk_active, net_active });
		state.paused = paused;

		if !sample_consumers {
			return;
		}

		let mut blocks: Vec<ProfileConsumerBlock> = Vec::new();
		let total_frame_ms = (guest_ms + render_ms).max(0.05);
		let guest_share = if paused { 0.0 } else { (guest_ms / total_frame_ms) * cpu_pct };
		let render_share = if paused { 0.0 } else { (render_ms / total_frame_ms) * cpu_pct };

		// 1. Guest EXE / kernel module consumers derived from CPU context and HLE probes.
		if !probe.guest_modules.is_empty() {
			let wsum: f64 = probe.guest_modules.iter().map(|m| m.2.max(0.1)).sum::<f64>().max(0.1);
			let exe_budget = guest_share * 0.55;
			for (i, (name, tag, weight)) in probe.guest_modules.iter().take(3).enumerate() {
				blocks.push(ProfileConsumerBlock {
					name: name.clone(),
					kind: ConsumerKind::GuestExe,
					pid_tid: tag.clone(),
					cpu_pct: (exe_budget * (*weight / wsum)).max(0.2),
					mem_mb: (probe.guest_ram_mb * 0.12 * (*weight / wsum)).max(1.0),
					block_load: 0.0,
					color: BLOCK_PALETTE[i % BLOCK_PALETTE.len()],
				});
			}
		} else {
			let (exe_name, pid_tid) = self.classify_guest_exe(probe);
			blocks.push(ProfileConsumerBlock {
				name: exe_name,
				kind: ConsumerKind::GuestExe,
				pid_tid,
				cpu_pct: (guest_share * 0.52).max(if paused { 0.0 } else { 1.0 }),
				mem_mb: (probe.guest_ram_mb * 0.35).max(1.0),
				block_load: 0.0,
				color: BLOCK_PALETTE[0],
			});
		}

		// 2. Engine CPU execution core / JIT consumer.
		let cpu_name = if probe.jit_enabled { "vibe-cpu (JIT)" } else { "vibe-cpu (interp)" };
		blocks.push(ProfileConsumerBlock {
			name: cpu_name.to_string(),
			kind: ConsumerKind::CpuThread,
			pid_tid: format!("{} vCPU", state.cpus.max(1)),
			cpu_pct: (guest_share * 0.48).max(if paused { 0.0 } else { 0.8 }),
			mem_mb: (rss_mb * 0.30).max(2.0),
			block_load: 0.0,
			color: ConsumerKind::CpuThread.default_color(),
		});

		// 3. VGA / SVGA display render consumer.
		blocks.push(ProfileConsumerBlock {
			name: if probe.svga_enabled { "svga-render".into() } else { "vga-render".into() },
			kind: ConsumerKind::RenderThread,
			pid_tid: format!("{}x{}", state.width, state.height),
			cpu_pct: render_share.max(if paused { 0.0 } else { 0.4 }),
			mem_mb: ((state.width as f64 * state.height as f64 * 4.0) / 1e6).max(1.5),
			block_load: 0.0,
			color: ConsumerKind::RenderThread.default_color(),
		});

		// 4. Disk / VPack I/O consumer when active or disks attached.
		if disk_active || probe.disk_ops > 0 {
			blocks.push(ProfileConsumerBlock {
				name: "ide/vpack-io".into(),
				kind: ConsumerKind::DiskIo,
				pid_tid: format!("ops {}", probe.disk_ops),
				cpu_pct: if disk_active { (cpu_pct * 0.14).clamp(1.2, 18.0) } else { 0.3 },
				mem_mb: (probe.disk_ops as f64 * 0.004).clamp(0.5, 32.0),
				block_load: 0.0,
				color: ConsumerKind::DiskIo.default_color(),
			});
		}

		// 5. Audio / DMA consumer when active.
		if probe.audio_active {
			blocks.push(ProfileConsumerBlock {
				name: "audio/dma".into(),
				kind: ConsumerKind::AudioDma,
				pid_tid: "IRQ/DMA".into(),
				cpu_pct: 1.5,
				mem_mb: 1.0,
				block_load: 0.0,
				color: ConsumerKind::AudioDma.default_color(),
			});
		}

		// 6. Active host OS threads from /proc/self/task.
		let host_threads = self.threads.sample();
		let total_ticks: u64 = host_threads.iter().map(|t| t.2).sum();
		if total_ticks > 0 {
			for (idx, (tid, name, delta)) in host_threads.into_iter().filter(|t| t.2 > 0).take(3).enumerate() {
				let pct = (delta as f64 / total_ticks as f64) * (cpu_pct * 0.35).max(2.0);
				if pct < 0.2 {
					continue;
				}
				blocks.push(ProfileConsumerBlock {
					name,
					kind: ConsumerKind::HostThread,
					pid_tid: format!("TID {tid}"),
					cpu_pct: pct,
					mem_mb: (rss_mb * 0.08).max(1.0),
					block_load: 0.0,
					color: BLOCK_PALETTE[(5 + idx) % BLOCK_PALETTE.len()],
				});
			}
		}

		let mut snap = ConsumerSnapshot { consumers: blocks, total_cpu_pct: 0.0, active_threads: 0, active_exes: 0, disk_active, net_active };
		snap.normalize_and_sort(MAX_CONSUMER_BLOCKS);
		state.consumers = snap;
	}

	fn classify_guest_exe(&mut self, probe: &EngineProfileProbe) -> (String, String) {
		if !probe.is_protected {
			let name = if probe.rip >= 0xC0000 { "bios-rom.sys" } else { "COMMAND.COM" };
			return (name.into(), format!("IP 0x{:05X}", probe.rip & 0xF_FFFF));
		}
		if probe.cpl == 0 {
			let name = if (0xBF80_0000..0xBFA0_0000).contains(&probe.rip) {
				"win32k.sys"
			} else if probe.rip >= 0x8000_0000 {
				"ntoskrnl.exe"
			} else {
				"hal.dll"
			};
			return (name.into(), format!("RING0 0x{:08X}", probe.rip & 0xFFFF_FFFF));
		}
		let next_id = self.seen_cr3.len() as u32 + 1;
		let pid = *self.seen_cr3.entry(probe.cr3).or_insert(next_id);
		let name = format!("guest-app-{pid}.exe");
		(name, format!("PID {pid} CR3 {:05X}", (probe.cr3 >> 12) & 0xF_FFFF))
	}
}

// ---------------------------------------------------------------------------
// Cairo VirtualBox-styled Overlay Renderer
// ---------------------------------------------------------------------------

/// Draws the VirtualBox-styled Session Information HUD (`Compact`) or full
/// Profile Viewer (`Full`) onto the GTK4 `DrawingArea` Cairo context.
pub fn draw_overlay(cr: &cairo::Context, view_w: f64, view_h: f64, mode: OverlayMode, state: &ProfileState) {
	if mode == OverlayMode::Hidden || view_w < 80.0 || view_h < 60.0 {
		return;
	}
	match mode {
		OverlayMode::Hidden => {}
		OverlayMode::Compact => draw_compact_hud(cr, view_w, view_h, state),
		OverlayMode::Full => draw_full_viewer(cr, view_w, view_h, state),
	}
}

fn rounded_rect(cr: &cairo::Context, x: f64, y: f64, w: f64, h: f64, r: f64) {
	let r = r.min(w * 0.5).min(h * 0.5).max(0.0);
	let pi = std::f64::consts::PI;
	cr.new_sub_path();
	cr.arc(x + w - r, y + r, r, -pi * 0.5, 0.0);
	cr.arc(x + w - r, y + h - r, r, 0.0, pi * 0.5);
	cr.arc(x + r, y + h - r, r, pi * 0.5, pi);
	cr.arc(x + r, y + r, r, pi, pi * 1.5);
	cr.close_path();
}

fn draw_text(cr: &cairo::Context, x: f64, y: f64, size: f64, bold: bool, color: (f64, f64, f64, f64), text: &str) {
	cr.select_font_face("Sans", cairo::FontSlant::Normal, if bold { cairo::FontWeight::Bold } else { cairo::FontWeight::Normal });
	cr.set_font_size(size);
	cr.set_source_rgba(color.0, color.1, color.2, color.3);
	cr.move_to(x, y);
	let _ = cr.show_text(text);
}

fn draw_mono(cr: &cairo::Context, x: f64, y: f64, size: f64, bold: bool, color: (f64, f64, f64, f64), text: &str) {
	cr.select_font_face("Monospace", cairo::FontSlant::Normal, if bold { cairo::FontWeight::Bold } else { cairo::FontWeight::Normal });
	cr.set_font_size(size);
	cr.set_source_rgba(color.0, color.1, color.2, color.3);
	cr.move_to(x, y);
	let _ = cr.show_text(text);
}

fn draw_panel_frame(cr: &cairo::Context, x: f64, y: f64, w: f64, h: f64) {
	// Drop shadow
	rounded_rect(cr, x + 2.0, y + 3.0, w, h, 8.0);
	cr.set_source_rgba(0.0, 0.0, 0.0, 0.42);
	let _ = cr.fill();

	// Main VirtualBox dark-slate panel body
	rounded_rect(cr, x, y, w, h, 7.0);
	cr.set_source_rgba(0.09, 0.11, 0.15, 0.92);
	let _ = cr.fill_preserve();
	cr.set_source_rgba(0.28, 0.36, 0.48, 0.85);
	cr.set_line_width(1.0);
	let _ = cr.stroke();
}

fn draw_header_bar(cr: &cairo::Context, x: f64, y: f64, w: f64, state: &ProfileState, hint: &str) -> f64 {
	let hh = 26.0;
	let _ = cr.save();
	rounded_rect(cr, x, y, w, hh, 7.0);
	cr.clip();
	let grad = cairo::LinearGradient::new(x, y, x, y + hh);
	grad.add_color_stop_rgba(0.0, 0.15, 0.22, 0.33, 0.98);
	grad.add_color_stop_rgba(1.0, 0.10, 0.15, 0.23, 0.98);
	let _ = cr.set_source(&grad);
	cr.rectangle(x, y, w, hh);
	let _ = cr.fill();
	let _ = cr.restore();

	// Bottom hairline separator
	cr.set_source_rgba(0.25, 0.34, 0.48, 0.7);
	cr.set_line_width(1.0);
	cr.move_to(x + 1.0, y + hh);
	cr.line_to(x + w - 1.0, y + hh);
	let _ = cr.stroke();

	// Status LED dot
	let (lr, lg, lb) = if state.paused { (0.98, 0.75, 0.18) } else { (0.25, 0.86, 0.48) };
	cr.arc(x + 13.0, y + hh * 0.5, 4.0, 0.0, std::f64::consts::TAU);
	cr.set_source_rgba(lr, lg, lb, 1.0);
	let _ = cr.fill();

	// VM title + engine pill
	let title = format!("{} - Session Information", truncate_str(&state.vm_title, 22));
	draw_text(cr, x + 23.0, y + 16.5, 11.5, true, (0.93, 0.96, 1.0, 1.0), &title);

	// Right-aligned meta + F12 hint
	let meta = format!("{}  |  {}x{}  |  {} vCPU  |  {}", state.engine_name, state.width, state.height, state.cpus, hint);
	let right_x = (x + w - (meta.len() as f64 * 5.8).min(w * 0.52) - 8.0).max(x + 210.0);
	draw_mono(cr, right_x, y + 16.0, 9.5, false, (0.68, 0.77, 0.89, 0.95), &truncate_str(&meta, 46));
	hh
}

fn draw_status_strip(cr: &cairo::Context, x: f64, y: f64, w: f64, state: &ProfileState) -> f64 {
	let sh = 28.0;
	let s = state.history.latest().copied().unwrap_or_default();
	let pills: [(&str, String, (f64, f64, f64)); 5] = [
		("CPU", format!("{:.0}%", s.cpu_pct), (0.31, 0.65, 1.00)),
		("MIPS", format!("{:.1}", s.mips), (0.22, 0.85, 0.66)),
		("FPS", format!("{:.0}", s.fps), (0.38, 0.84, 0.44)),
		("RENDER", format!("{:.1}ms", s.render_ms), (0.99, 0.77, 0.10)),
		("RSS", format!("{:.0}MB", s.rss_mb), (0.70, 0.59, 0.99)),
	];
	let leds_w = 88.0;
	let gap = 5.0;
	let pills_area = (w - leds_w - gap * 5.0).max(160.0);
	let pw = pills_area / pills.len() as f64;

	for (i, (label, val, col)) in pills.iter().enumerate() {
		let px = x + i as f64 * (pw + gap);
		rounded_rect(cr, px, y, pw, sh, 4.0);
		cr.set_source_rgba(0.13, 0.17, 0.23, 0.95);
		let _ = cr.fill_preserve();
		cr.set_source_rgba(col.0, col.1, col.2, 0.45);
		cr.set_line_width(1.0);
		let _ = cr.stroke();

		// Left accent bar
		cr.set_source_rgba(col.0, col.1, col.2, 0.95);
		cr.rectangle(px + 1.0, y + 4.0, 2.5, sh - 8.0);
		let _ = cr.fill();

		draw_mono(cr, px + 7.0, y + 11.0, 8.2, true, (0.64, 0.73, 0.85, 0.95), label);
		draw_mono(cr, px + 7.0, y + 23.0, 10.5, true, (0.95, 0.97, 1.0, 1.0), val);
	}

	// VirtualBox Disk & Net activity LED pill
	let lx = x + pills.len() as f64 * (pw + gap);
	rounded_rect(cr, lx, y, leds_w, sh, 4.0);
	cr.set_source_rgba(0.13, 0.17, 0.23, 0.95);
	let _ = cr.fill_preserve();
	cr.set_source_rgba(0.28, 0.36, 0.48, 0.6);
	cr.set_line_width(1.0);
	let _ = cr.stroke();

	draw_led(cr, lx + 11.0, y + 14.0, "HD", state.consumers.disk_active, (0.28, 0.90, 0.45));
	draw_led(cr, lx + 51.0, y + 14.0, "NET", state.consumers.net_active, (0.31, 0.72, 1.00));
	sh
}

fn draw_led(cr: &cairo::Context, cx: f64, cy: f64, label: &str, active: bool, col: (f64, f64, f64)) {
	if active {
		cr.arc(cx, cy, 6.0, 0.0, std::f64::consts::TAU);
		cr.set_source_rgba(col.0, col.1, col.2, 0.25);
		let _ = cr.fill();
	}
	cr.arc(cx, cy, 3.5, 0.0, std::f64::consts::TAU);
	if active {
		cr.set_source_rgba(col.0, col.1, col.2, 1.0);
	} else {
		cr.set_source_rgba(0.30, 0.36, 0.44, 0.85);
	}
	let _ = cr.fill();
	draw_mono(cr, cx + 6.5, cy + 3.2, 8.5, true, (0.78, 0.84, 0.92, 0.95), label);
}

fn draw_compact_hud(cr: &cairo::Context, view_w: f64, _view_h: f64, state: &ProfileState) {
	let pad = 10.0;
	let w = (view_w - pad * 2.0).clamp(320.0, 560.0);
	let h = 84.0;
	let (x, y) = (pad, pad);
	draw_panel_frame(cr, x, y, w, h);
	let hh = draw_header_bar(cr, x, y, w, state, "F12: Graphs");
	let inner_x = x + 8.0;
	let inner_w = w - 16.0;
	let sy = y + hh + 6.0;
	let sh = draw_status_strip(cr, inner_x, sy, inner_w, state);

	// Compact inline consumer block strip at bottom of HUD
	let by = sy + sh + 6.0;
	draw_consumer_bar(cr, inner_x, by, inner_w, 12.0, &state.consumers, false);
}

fn draw_full_viewer(cr: &cairo::Context, view_w: f64, view_h: f64, state: &ProfileState) {
	let pad = 10.0;
	let w = (view_w - pad * 2.0).clamp(380.0, 680.0);
	let h = (view_h - pad * 2.0).clamp(300.0, 504.0);
	let (x, y) = (pad, pad);
	draw_panel_frame(cr, x, y, w, h);

	let hh = draw_header_bar(cr, x, y, w, state, "F12: Hide");
	let inner_x = x + 10.0;
	let inner_w = w - 20.0;
	let mut cur_y = y + hh + 7.0;

	let sh = draw_status_strip(cr, inner_x, cur_y, inner_w, state);
	cur_y += sh + 8.0;

	// Live Usage Graphs (2x2 grid)
	let graph_gap = 8.0;
	let gw = (inner_w - graph_gap) * 0.5;
	let gh = ((h - (cur_y - y) - 184.0) * 0.5).clamp(66.0, 96.0);

	let cpu_vals = state.history.series(|s| s.cpu_pct);
	let mips_vals = state.history.series(|s| s.mips);
	let fps_vals = state.history.series(|s| s.fps);
	let render_vals = state.history.series(|s| s.render_ms);
	let rss_vals = state.history.series(|s| s.rss_mb);

	let cpu_st = state.history.stats(|s| s.cpu_pct);
	let mips_st = state.history.stats(|s| s.mips);
	let fps_st = state.history.stats(|s| s.fps);
	let render_st = state.history.stats(|s| s.render_ms);
	let rss_st = state.history.stats(|s| s.rss_mb);

	// Chart 1: CPU % + MIPS
	draw_usage_chart(
		cr,
		inner_x,
		cur_y,
		gw,
		gh,
		"CPU Load (%) / MIPS",
		&cpu_vals,
		Some(&mips_vals),
		GraphScale::from_values(&cpu_vals, 100.0, Some(100.0)),
		Some(GraphScale::from_values(&mips_vals, 20.0, None)),
		(0.31, 0.65, 1.00),
		Some((0.22, 0.85, 0.66)),
		&format!("{:.0}% | {:.1}M (pk {:.1}M)", cpu_st.current, mips_st.current, mips_st.peak),
	);

	// Chart 2: FPS
	draw_usage_chart(
		cr,
		inner_x + gw + graph_gap,
		cur_y,
		gw,
		gh,
		"Frame Rate (FPS)",
		&fps_vals,
		None,
		GraphScale::from_values(&fps_vals, 65.0, None),
		None,
		(0.38, 0.84, 0.44),
		None,
		&format!("{:.0} avg {:.0} pk {:.0}", fps_st.current, fps_st.avg, fps_st.peak),
	);

	cur_y += gh + graph_gap;

	// Chart 3: Render Time (ms)
	draw_usage_chart(
		cr,
		inner_x,
		cur_y,
		gw,
		gh,
		"Render Time (ms)",
		&render_vals,
		None,
		GraphScale::from_values(&render_vals, 8.0, None),
		None,
		(0.99, 0.77, 0.10),
		None,
		&format!("{:.2}ms avg {:.2} pk {:.2}", render_st.current, render_st.avg, render_st.peak),
	);

	// Chart 4: Host RSS (MB)
	draw_usage_chart(
		cr,
		inner_x + gw + graph_gap,
		cur_y,
		gw,
		gh,
		"Host Memory RSS (MB)",
		&rss_vals,
		None,
		GraphScale::from_values(&rss_vals, 128.0, None),
		None,
		(0.70, 0.59, 0.99),
		None,
		&format!("{:.0}MB min {:.0} pk {:.0}", rss_st.current, rss_st.min, rss_st.peak),
	);

	cur_y += gh + 10.0;

	// Active EXEs & Thread Consumers section
	let cons_header = format!(
		"Active EXEs & Thread Consumers  ({} EXEs, {} Threads, {:.0}% total)",
		state.consumers.active_exes, state.consumers.active_threads, state.consumers.total_cpu_pct
	);
	draw_text(cr, inner_x, cur_y + 10.0, 10.5, true, (0.86, 0.91, 0.98, 1.0), &cons_header);
	cur_y += 16.0;

	// Segmented horizontal consumer block bar
	let bar_h = 20.0;
	draw_consumer_bar(cr, inner_x, cur_y, inner_w, bar_h, &state.consumers, true);
	cur_y += bar_h + 7.0;

	// Individual consumer block tiles grid (2 columns)
	let avail_h = (y + h - 8.0 - cur_y).max(28.0);
	draw_consumer_tiles(cr, inner_x, cur_y, inner_w, avail_h, &state.consumers);
}

#[allow(clippy::too_many_arguments)]
fn draw_usage_chart(
	cr: &cairo::Context,
	x: f64,
	y: f64,
	w: f64,
	h: f64,
	title: &str,
	primary: &[f64],
	secondary: Option<&[f64]>,
	scale_a: GraphScale,
	scale_b: Option<GraphScale>,
	col_a: (f64, f64, f64),
	col_b: Option<(f64, f64, f64)>,
	readout: &str,
) {
	// Chart well background
	rounded_rect(cr, x, y, w, h, 5.0);
	cr.set_source_rgba(0.06, 0.08, 0.12, 0.96);
	let _ = cr.fill_preserve();
	cr.set_source_rgba(0.22, 0.29, 0.40, 0.8);
	cr.set_line_width(1.0);
	let _ = cr.stroke();

	// Header legend & readout
	draw_text(cr, x + 7.0, y + 12.0, 9.2, true, (col_a.0, col_a.1, col_a.2, 1.0), title);
	let rx = (x + w - (readout.len() as f64 * 5.2).min(w * 0.56) - 6.0).max(x + 90.0);
	draw_mono(cr, rx, y + 12.0, 8.4, false, (0.78, 0.84, 0.92, 0.95), readout);

	let px = x + 6.0;
	let py = y + 17.0;
	let pw = (w - 12.0).max(10.0);
	let ph = (h - 23.0).max(10.0);

	// Subtle horizontal and vertical gridlines
	cr.set_source_rgba(0.22, 0.30, 0.42, 0.45);
	cr.set_line_width(0.75);
	for i in 0..=3 {
		let gy = py + ph * (i as f64 / 3.0);
		cr.move_to(px, gy);
		cr.line_to(px + pw, gy);
	}
	for i in 1..6 {
		let gx = px + pw * (i as f64 / 6.0);
		cr.move_to(gx, py);
		cr.line_to(gx, py + ph);
	}
	let _ = cr.stroke();

	// Draw secondary series first (line only) if present
	if let (Some(sec), Some(sb), Some(cb)) = (secondary, scale_b, col_b) {
		draw_series_curve(cr, px, py, pw, ph, sec, sb, cb, false);
	}
	// Draw primary series with translucent area fill
	draw_series_curve(cr, px, py, pw, ph, primary, scale_a, col_a, true);
}

#[allow(clippy::too_many_arguments)]
fn draw_series_curve(cr: &cairo::Context, x: f64, y: f64, w: f64, h: f64, values: &[f64], scale: GraphScale, color: (f64, f64, f64), fill_area: bool) {
	if values.is_empty() {
		return;
	}
	let slots = PROFILE_HISTORY_LEN.max(values.len()).max(2);
	let step = w / (slots - 1) as f64;
	let start_slot = slots - values.len();

	let point = |idx: usize, v: f64| -> (f64, f64) {
		let gx = x + (start_slot + idx) as f64 * step;
		let gy = scale.y_for_value(v, y, h);
		(gx, gy)
	};

	if fill_area && values.len() >= 2 {
		let (x0, y0) = point(0, values[0]);
		cr.move_to(x0, y + h);
		cr.line_to(x0, y0);
		for (i, &v) in values.iter().enumerate().skip(1) {
			let (gx, gy) = point(i, v);
			cr.line_to(gx, gy);
		}
		let (xl, _) = point(values.len() - 1, values[values.len() - 1]);
		cr.line_to(xl, y + h);
		cr.close_path();
		let grad = cairo::LinearGradient::new(x, y, x, y + h);
		grad.add_color_stop_rgba(0.0, color.0, color.1, color.2, 0.35);
		grad.add_color_stop_rgba(1.0, color.0, color.1, color.2, 0.03);
		let _ = cr.set_source(&grad);
		let _ = cr.fill();
	}

	let (x0, y0) = point(0, values[0]);
	cr.move_to(x0, y0);
	for (i, &v) in values.iter().enumerate().skip(1) {
		let (gx, gy) = point(i, v);
		cr.line_to(gx, gy);
	}
	cr.set_source_rgba(color.0, color.1, color.2, 0.95);
	cr.set_line_width(1.5);
	let _ = cr.stroke();
}

fn draw_consumer_bar(cr: &cairo::Context, x: f64, y: f64, w: f64, h: f64, snap: &ConsumerSnapshot, show_labels: bool) {
	rounded_rect(cr, x, y, w, h, 4.0);
	cr.set_source_rgba(0.06, 0.08, 0.12, 0.96);
	let _ = cr.fill_preserve();
	cr.set_source_rgba(0.24, 0.31, 0.42, 0.85);
	cr.set_line_width(1.0);
	let _ = cr.stroke();

	let pad = 2.0;
	let segments = snap.layout_segments((w - pad * 2.0).max(0.0), 2.0);
	for seg in segments {
		let c = &snap.consumers[seg.index];
		if seg.width < 1.5 {
			continue;
		}
		let sx = x + pad + seg.x;
		let sy = y + pad;
		let sh = (h - pad * 2.0).max(2.0);
		rounded_rect(cr, sx, sy, seg.width, sh, 2.5);
		cr.set_source_rgba(c.color.0, c.color.1, c.color.2, 0.88);
		let _ = cr.fill();

		// Subtle top highlight for VirtualBox block feel
		cr.set_source_rgba(1.0, 1.0, 1.0, 0.18);
		cr.rectangle(sx + 1.0, sy + 1.0, (seg.width - 2.0).max(0.0), 2.0);
		let _ = cr.fill();

		if show_labels && seg.width >= 58.0 {
			let lbl = format!("{} {:.0}%", truncate_str(&c.name, ((seg.width - 28.0) / 5.5) as usize), c.cpu_pct);
			draw_mono(cr, sx + 4.0, sy + sh - 4.0, 8.2, true, (0.05, 0.07, 0.10, 0.98), &lbl);
		}
	}
}

fn draw_consumer_tiles(cr: &cairo::Context, x: f64, y: f64, w: f64, avail_h: f64, snap: &ConsumerSnapshot) {
	if snap.consumers.is_empty() {
		draw_mono(cr, x + 6.0, y + 16.0, 9.5, false, (0.60, 0.68, 0.80, 0.9), "Sampling active EXEs and threads...");
		return;
	}
	let cols = 2usize;
	let gap_x = 7.0;
	let gap_y = 5.0;
	let rows = ((snap.consumers.len() + cols - 1) / cols).min(4).max(1);
	let tile_w = (w - gap_x * (cols - 1) as f64) / cols as f64;
	let tile_h = ((avail_h - gap_y * (rows - 1) as f64) / rows as f64).clamp(24.0, 32.0);

	for (i, c) in snap.consumers.iter().take(cols * rows).enumerate() {
		let col = i % cols;
		let row = i / cols;
		let tx = x + col as f64 * (tile_w + gap_x);
		let ty = y + row as f64 * (tile_h + gap_y);
		if ty + tile_h > y + avail_h + 1.0 {
			break;
		}

		// Tile card
		rounded_rect(cr, tx, ty, tile_w, tile_h, 4.0);
		cr.set_source_rgba(0.12, 0.16, 0.22, 0.94);
		let _ = cr.fill_preserve();
		cr.set_source_rgba(c.color.0, c.color.1, c.color.2, 0.45);
		cr.set_line_width(1.0);
		let _ = cr.stroke();

		// Proportional fill tint behind tile
		let fill_w = ((tile_w - 2.0) * c.block_load).max(2.0);
		rounded_rect(cr, tx + 1.0, ty + 1.0, fill_w, tile_h - 2.0, 3.0);
		cr.set_source_rgba(c.color.0, c.color.1, c.color.2, 0.14);
		let _ = cr.fill();

		// Left solid color bar
		cr.set_source_rgba(c.color.0, c.color.1, c.color.2, 0.98);
		cr.rectangle(tx + 1.0, ty + 3.0, 3.0, tile_h - 6.0);
		let _ = cr.fill();

		// Kind badge pill
		let bx = tx + 8.0;
		let by = ty + 4.0;
		rounded_rect(cr, bx, by, 26.0, 12.0, 2.5);
		cr.set_source_rgba(c.color.0, c.color.1, c.color.2, 0.28);
		let _ = cr.fill();
		draw_mono(cr, bx + 4.0, by + 9.0, 7.8, true, (c.color.0, c.color.1, c.color.2, 1.0), c.kind.badge());

		// Consumer name
		draw_text(cr, bx + 31.0, ty + 13.5, 9.6, true, (0.94, 0.96, 1.0, 1.0), &truncate_str(&c.name, 18));

		// Right-aligned CPU %
		let pct_str = format!("{:>4.1}%", c.cpu_pct);
		draw_mono(cr, tx + tile_w - 40.0, ty + 13.5, 9.4, true, (c.color.0, c.color.1, c.color.2, 1.0), &pct_str);

		// Bottom row: PID/TID + memory MB
		if tile_h >= 25.0 {
			let sub = truncate_str(&c.pid_tid, 22);
			draw_mono(cr, tx + 8.0, ty + tile_h - 4.5, 8.0, false, (0.64, 0.73, 0.84, 0.95), &sub);
			let mem = format!("{:.1} MB", c.mem_mb);
			draw_mono(cr, tx + tile_w - (mem.len() as f64 * 5.0) - 6.0, ty + tile_h - 4.5, 8.0, false, (0.72, 0.79, 0.88, 0.95), &mem);
		}
	}
}

fn truncate_str(s: &str, max_chars: usize) -> String {
	if max_chars == 0 {
		return String::new();
	}
	let count = s.chars().count();
	if count <= max_chars {
		return s.to_string();
	}
	let take = max_chars.saturating_sub(2);
	let mut out: String = s.chars().take(take).collect();
	out.push_str("..");
	out
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn overlay_mode_cycles_cleanly() {
		assert_eq!(OverlayMode::Hidden.next(), OverlayMode::Compact);
		assert_eq!(OverlayMode::Compact.next(), OverlayMode::Full);
		assert_eq!(OverlayMode::Full.next(), OverlayMode::Hidden);
		assert_eq!(OverlayMode::from_u8(0), OverlayMode::Hidden);
		assert_eq!(OverlayMode::from_u8(1), OverlayMode::Compact);
		assert_eq!(OverlayMode::from_u8(2), OverlayMode::Full);
		assert_eq!(OverlayMode::from_u8(99), OverlayMode::Hidden);
	}

	#[test]
	fn ring_buffer_bounds_and_stats() {
		let mut hist = ProfileHistory::new(4);
		assert!(hist.is_empty());
		assert_eq!(hist.capacity(), 4);
		assert_eq!(hist.stats(|s| s.mips), SeriesStats::default());

		for i in 1..=6 {
			hist.push(ProfileSample { mips: i as f64 * 10.0, fps: 60.0, render_ms: i as f64, guest_ms: 8.0, rss_mb: 100.0 + i as f64, cpu_pct: 50.0, disk_active: false, net_active: false });
		}
		// Keeps newest 4 samples: 30, 40, 50, 60
		assert_eq!(hist.len(), 4);
		assert_eq!(hist.series(|s| s.mips), vec![30.0, 40.0, 50.0, 60.0]);
		let st = hist.stats(|s| s.mips);
		assert_eq!(st.min, 30.0);
		assert_eq!(st.peak, 60.0);
		assert_eq!(st.current, 60.0);
		assert!((st.avg - 45.0).abs() < 1e-9);
	}

	#[test]
	fn graph_scale_normalization_and_y_mapping() {
		let fixed = GraphScale::from_values(&[12.0, 45.0], 50.0, Some(100.0));
		assert_eq!(fixed.min, 0.0);
		assert_eq!(fixed.max, 100.0);
		assert!((fixed.normalize(50.0) - 0.5).abs() < 1e-9);
		assert_eq!(fixed.normalize(-10.0), 0.0);
		assert_eq!(fixed.normalize(150.0), 1.0);
		assert!((fixed.y_for_value(0.0, 10.0, 80.0) - 90.0).abs() < 1e-9);
		assert!((fixed.y_for_value(100.0, 10.0, 80.0) - 10.0).abs() < 1e-9);
		assert!((fixed.y_for_value(50.0, 10.0, 80.0) - 50.0).abs() < 1e-9);

		let auto = GraphScale::from_values(&[10.0, 18.0], 10.0, None);
		assert!(auto.max >= 20.0);
		assert!(auto.normalize(18.0) > 0.5 && auto.normalize(18.0) <= 1.0);
	}

	#[test]
	fn consumer_snapshot_normalizes_sorts_and_caps() {
		let mut snap = ConsumerSnapshot {
			consumers: vec![
				ProfileConsumerBlock { name: "b.exe".into(), kind: ConsumerKind::GuestExe, pid_tid: "PID 2".into(), cpu_pct: 60.0, mem_mb: 12.0, block_load: 0.0, color: (0.0, 0.0, 0.0) },
				ProfileConsumerBlock { name: "a.exe".into(), kind: ConsumerKind::GuestExe, pid_tid: "PID 1".into(), cpu_pct: 80.0, mem_mb: 24.0, block_load: 0.0, color: (0.0, 0.0, 0.0) },
				ProfileConsumerBlock { name: "render".into(), kind: ConsumerKind::RenderThread, pid_tid: "GPU".into(), cpu_pct: 40.0, mem_mb: 4.0, block_load: 0.0, color: (0.0, 0.0, 0.0) },
				ProfileConsumerBlock { name: "tiny".into(), kind: ConsumerKind::DiskIo, pid_tid: "IO".into(), cpu_pct: 20.0, mem_mb: 1.0, block_load: 0.0, color: (0.0, 0.0, 0.0) },
			],
			..Default::default()
		};
		snap.normalize_and_sort(3);
		assert_eq!(snap.consumers.len(), 3);
		assert_eq!(snap.consumers[0].name, "a.exe");
		assert_eq!(snap.consumers[1].name, "b.exe");
		assert_eq!(snap.consumers[2].name, "render");
		assert!((snap.total_cpu_pct - 100.0).abs() < 1e-6);
		assert_eq!(snap.active_exes, 2);
		assert_eq!(snap.active_threads, 1);
		assert!((snap.consumers[0].block_load - 1.0).abs() < 1e-6);
		assert!(snap.consumers[2].block_load < snap.consumers[0].block_load);
	}

	#[test]
	fn consumer_segment_layout_conserves_width() {
		let mut snap = ConsumerSnapshot {
			consumers: vec![
				ProfileConsumerBlock { name: "ntoskrnl.exe".into(), kind: ConsumerKind::GuestExe, pid_tid: "RING0".into(), cpu_pct: 50.0, mem_mb: 32.0, block_load: 1.0, color: (0.2, 0.6, 1.0) },
				ProfileConsumerBlock { name: "vibe-cpu".into(), kind: ConsumerKind::CpuThread, pid_tid: "2 vCPU".into(), cpu_pct: 30.0, mem_mb: 16.0, block_load: 0.6, color: (0.2, 0.8, 0.6) },
				ProfileConsumerBlock { name: "svga-render".into(), kind: ConsumerKind::RenderThread, pid_tid: "800x600".into(), cpu_pct: 20.0, mem_mb: 4.0, block_load: 0.4, color: (1.0, 0.8, 0.1) },
			],
			..Default::default()
		};
		snap.normalize_and_sort(8);
		let segs = snap.layout_segments(304.0, 2.0);
		assert_eq!(segs.len(), 3);
		assert!((segs[0].x - 0.0).abs() < 1e-9);
		assert!((segs[0].width - 150.0).abs() < 1e-6);
		assert!((segs[1].width - 90.0).abs() < 1e-6);
		assert!((segs[2].width - 60.0).abs() < 1e-6);
		let right_edge = segs[2].x + segs[2].width;
		assert!((right_edge - 304.0).abs() < 1e-6);
	}

	#[test]
	fn tracker_builds_history_and_consumers_from_probe() {
		let mut tracker = ProfileTracker::new();
		let mut state = ProfileState { vm_title: "Windows XP".into(), engine_name: "rust".into(), width: 800, height: 600, cpus: 2, ..Default::default() };
		let probe = EngineProfileProbe {
			rip: 0x8050_1234,
			cr3: 0x0018_5000,
			cpl: 0,
			is_protected: true,
			is_64bit: false,
			guest_ram_mb: 256.0,
			svga_enabled: true,
			jit_enabled: true,
			disk_ops: 42,
			disk_irq_pending: false,
			net_ops: 0,
			audio_active: false,
			guest_modules: Vec::new(),
		};
		tracker.update(&mut state, 24.5, 60.0, 1.8, 9.2, 210.0, false, &probe, true);
		assert_eq!(state.history.len(), 1);
		assert!(state.consumers.disk_active);
		assert!(state.consumers.consumers.iter().any(|c| c.name == "ntoskrnl.exe"));
		assert!(state.consumers.consumers.iter().any(|c| c.name == "vibe-cpu (JIT)"));
		assert!(state.consumers.consumers.iter().any(|c| c.name == "svga-render"));
		let json = state.to_json_fields();
		assert!(json.contains("\"renderMs\":1.80"));
		assert!(json.contains("\"ntoskrnl.exe\""));
	}

	#[test]
	fn tracker_skips_consumers_when_hidden_and_tracks_user_exes() {
		let mut tracker = ProfileTracker::new();
		let mut state = ProfileState::default();
		let dos_probe = EngineProfileProbe { rip: 0x0100, is_protected: false, guest_ram_mb: 16.0, ..Default::default() };
		tracker.update(&mut state, 10.0, 60.0, 1.0, 4.0, 80.0, false, &dos_probe, false);
		assert_eq!(state.history.len(), 1);
		assert!(state.consumers.consumers.is_empty());

		tracker.update(&mut state, 12.0, 60.0, 1.1, 4.5, 82.0, false, &dos_probe, true);
		assert!(state.consumers.consumers.iter().any(|c| c.name == "COMMAND.COM"));

		let user_a = EngineProfileProbe { rip: 0x0040_1000, cr3: 0x0200_0000, cpl: 3, is_protected: true, guest_ram_mb: 128.0, ..Default::default() };
		let user_b = EngineProfileProbe { rip: 0x0040_2000, cr3: 0x0300_0000, cpl: 3, is_protected: true, guest_ram_mb: 128.0, ..Default::default() };
		tracker.update(&mut state, 20.0, 60.0, 1.5, 7.0, 140.0, false, &user_a, true);
		assert!(state.consumers.consumers.iter().any(|c| c.name == "guest-app-1.exe"));
		tracker.update(&mut state, 22.0, 60.0, 1.5, 7.2, 142.0, false, &user_b, true);
		assert!(state.consumers.consumers.iter().any(|c| c.name == "guest-app-2.exe"));
	}

	#[test]
	fn cairo_overlay_draws_compact_and_full_and_skips_hidden() {
		let mut tracker = ProfileTracker::new();
		let mut state = ProfileState { vm_title: "Windows XP".into(), engine_name: "rust".into(), width: 800, height: 600, cpus: 2, ..Default::default() };
		let probe = EngineProfileProbe { rip: 0x8050_1000, cpl: 0, is_protected: true, guest_ram_mb: 256.0, svga_enabled: true, jit_enabled: true, disk_ops: 12, ..Default::default() };
		for i in 0..10 {
			tracker.update(&mut state, 18.0 + i as f64, 60.0, 1.4 + i as f64 * 0.1, 8.0, 180.0 + i as f64, false, &probe, true);
		}

		let render_nonzero = |mode: OverlayMode| -> usize {
			let mut surf = cairo::ImageSurface::create(cairo::Format::ARgb32, 800, 600).unwrap();
			{
				let cr = cairo::Context::new(&surf).unwrap();
				draw_overlay(&cr, 800.0, 600.0, mode, &state);
			}
			surf.flush();
			let data = surf.data().unwrap();
			data.chunks_exact(4).filter(|px| px[3] != 0).count()
		};

		let hidden_px = render_nonzero(OverlayMode::Hidden);
		let compact_px = render_nonzero(OverlayMode::Compact);
		let full_px = render_nonzero(OverlayMode::Full);
		assert_eq!(hidden_px, 0);
		assert!(compact_px > 10_000);
		assert!(full_px > compact_px * 3);
	}
}
