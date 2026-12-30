//! Built-in dev tooling: breakpoints, rewind checkpoints, frame timing, perf lines, the
//! two-engine differential run, screenshot comparison and legacy hot reload.

use std::io::{BufRead, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use crate::engine::{CpuState, Engine, RunStats};
use crate::{EngineKind, RunOpts};

const PAGE: usize = 4096;
const CHECKPOINT_EVERY: Duration = Duration::from_secs(5);
const KEEP_CHECKPOINTS: usize = 24;

/// A VDS1 snapshot split into its parts (src/dos/snapshot.ts): the metadata JSON, then three
/// sparse page sections (RAM, SVGA VRAM, VGA planes), each a map of page index to 4 KiB.
#[derive(Clone, Default)]
struct Vds {
	meta: Vec<u8>,
	pages: [std::collections::BTreeMap<u32, Box<[u8]>>; 3],
}

impl Vds {
	fn parse(b: &[u8]) -> Result<Vds, String> {
		if b.len() < 12 || &b[0..4] != b"VDS1" {
			return Err("not a VDS1 snapshot".into());
		}
		let u32_at = |o: usize| -> Result<u32, String> { b.get(o..o + 4).map(|x| u32::from_le_bytes(x.try_into().unwrap())).ok_or_else(|| "truncated snapshot".to_string()) };
		let meta_len = u32_at(8)? as usize;
		let mut v = Vds { meta: b.get(12..12 + meta_len).ok_or("truncated snapshot")?.to_vec(), ..Default::default() };
		let mut pos = 12 + meta_len;
		for sec in 0..3 {
			let n = u32_at(pos)?;
			pos += 4;
			for _ in 0..n {
				let idx = u32_at(pos)?;
				let page = b.get(pos + 4..pos + 4 + PAGE).ok_or("truncated snapshot page")?;
				v.pages[sec].insert(idx, page.into());
				pos += 4 + PAGE;
			}
		}
		Ok(v)
	}

	fn encode(&self) -> Vec<u8> {
		let n: usize = self.pages.iter().map(|p| p.len()).sum();
		let mut out = Vec::with_capacity(12 + self.meta.len() + 12 + n * (4 + PAGE));
		out.extend_from_slice(b"VDS1");
		out.extend_from_slice(&1u32.to_le_bytes());
		out.extend_from_slice(&(self.meta.len() as u32).to_le_bytes());
		out.extend_from_slice(&self.meta);
		for sec in &self.pages {
			out.extend_from_slice(&(sec.len() as u32).to_le_bytes());
			for (idx, page) in sec {
				out.extend_from_slice(&idx.to_le_bytes());
				out.extend_from_slice(page);
			}
		}
		out
	}
}

/// What changed between two checkpoints: the metadata (device state, kilobytes) in full, plus
/// only the 4 KiB pages written or zeroed since the previous checkpoint.
struct Delta {
	instructions: u64,
	meta: Vec<u8>,
	changed: Vec<(u8, u32, Box<[u8]>)>,
	removed: Vec<(u8, u32)>,
}

impl Delta {
	fn bytes(&self) -> usize {
		self.meta.len() + self.changed.len() * PAGE
	}

	fn apply(&self, v: &mut Vds) {
		v.meta.clone_from(&self.meta);
		for (sec, idx) in &self.removed {
			v.pages[*sec as usize].remove(idx);
		}
		for (sec, idx, page) in &self.changed {
			v.pages[*sec as usize].insert(*idx, page.clone());
		}
	}
}

pub struct Rewind {
	base: Vds,
	base_instructions: u64,
	current: Vds,
	deltas: Vec<Delta>,
	last: Instant,
	started: bool,
	pub stored_bytes: usize,
}

impl Rewind {
	fn new() -> Rewind {
		Rewind { base: Vds::default(), base_instructions: 0, current: Vds::default(), deltas: Vec::new(), last: Instant::now(), started: false, stored_bytes: 0 }
	}

	fn count(&self) -> usize {
		self.deltas.len() + usize::from(self.started)
	}

	fn take(&mut self, e: &mut dyn Engine, instructions: u64) -> Result<(usize, f64), String> {
		let t = Instant::now();
		let snap = e.save().ok_or_else(|| format!("--rewind: the {} engine cannot save snapshots yet", e.name()))?;
		let v = Vds::parse(&snap)?;
		self.last = Instant::now();
		if !self.started {
			self.started = true;
			self.stored_bytes = snap.len();
			self.base = v.clone();
			self.base_instructions = instructions;
			self.current = v;
			return Ok((snap.len(), t.elapsed().as_secs_f64() * 1e3));
		}
		let mut d = Delta { instructions, meta: v.meta.clone(), changed: Vec::new(), removed: Vec::new() };
		for sec in 0..3 {
			for (idx, page) in &v.pages[sec] {
				if self.current.pages[sec].get(idx) != Some(page) {
					d.changed.push((sec as u8, *idx, page.clone()));
				}
			}
			for idx in self.current.pages[sec].keys() {
				if !v.pages[sec].contains_key(idx) {
					d.removed.push((sec as u8, *idx));
				}
			}
		}
		let bytes = d.bytes();
		self.stored_bytes += bytes;
		self.current = v;
		self.deltas.push(d);
		// fold the oldest delta into the base so memory stays bounded
		if self.deltas.len() > KEEP_CHECKPOINTS {
			let old = self.deltas.remove(0);
			old.apply(&mut self.base);
			self.base_instructions = old.instructions;
			self.stored_bytes -= old.bytes();
		}
		Ok((bytes, t.elapsed().as_secs_f64() * 1e3))
	}

	/// The snapshot `back` checkpoints before the newest (0 is the newest).
	fn state(&self, back: usize) -> Option<(Vds, u64)> {
		let keep = self.deltas.len().checked_sub(back)?;
		if !self.started {
			return None;
		}
		let mut v = self.base.clone();
		let mut at = self.base_instructions;
		for d in &self.deltas[..keep] {
			d.apply(&mut v);
			at = d.instructions;
		}
		Some((v, at))
	}

	fn rewind(&mut self, e: &mut dyn Engine, back: usize) -> Result<u64, String> {
		let (v, at) = self.state(back).ok_or("no checkpoint that far back")?;
		e.load(&v.encode())?;
		let keep = self.deltas.len() - back;
		self.deltas.truncate(keep);
		self.current = v;
		self.last = Instant::now();
		Ok(at)
	}
}

pub fn rss_mb() -> f64 {
	let statm = std::fs::read_to_string("/proc/self/statm").unwrap_or_default();
	let pages: f64 = statm.split_whitespace().nth(1).and_then(|v| v.parse().ok()).unwrap_or(0.0);
	pages * 4096.0 / 1e6
}

pub fn peak_rss_mb() -> f64 {
	let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
	status.lines().find(|l| l.starts_with("VmHWM:")).and_then(|l| l.split_whitespace().nth(1)).and_then(|v| v.parse::<f64>().ok()).map(|kb| kb / 1e3).unwrap_or(0.0)
}

pub struct Tools {
	breakpoints: Vec<u64>,
	rewind: Option<Rewind>,
	perf: bool,
	pub total: u64,
	interactive: bool,
	last_perf: Instant,
	perf_insns: u64,
	perf_frames: u64,
	perf_frame_ms: f64,
	break_frame: Vec<u32>,
}

impl Tools {
	pub fn new(o: &RunOpts) -> Tools {
		Tools {
			breakpoints: o.breakpoints.clone(),
			rewind: o.rewind.then(Rewind::new),
			perf: o.perf,
			total: 0,
			interactive: std::io::stdin().is_terminal(),
			last_perf: Instant::now(),
			perf_insns: 0,
			perf_frames: 0,
			perf_frame_ms: 0.0,
			break_frame: Vec::new(),
		}
	}

	fn maybe_checkpoint(&mut self, e: &mut dyn Engine) -> Result<(), String> {
		let total = self.total;
		if let Some(r) = &mut self.rewind {
			if !r.started || r.last.elapsed() >= CHECKPOINT_EVERY {
				let (bytes, ms) = r.take(e, total)?;
				println!("[rewind] checkpoint {} at {} instructions: {:.2} MB stored ({:.1} MB total) in {:.1} ms", r.count(), total, bytes as f64 / 1e6, r.stored_bytes as f64 / 1e6, ms);
			}
		}
		Ok(())
	}

	/// One guarded slice: a panic or JS exception inside the engine rewinds to the newest
	/// checkpoint when --rewind is on.
	fn slice(&mut self, e: &mut dyn Engine, n: Option<u64>, deadline: Option<Instant>) -> Result<RunStats, String> {
		let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match (n, deadline) {
			(Some(n), _) => e.run(n),
			(None, Some(d)) => e.run_until(d),
			_ => RunStats::default(),
		}));
		match res {
			Ok(st) => {
				self.total += st.instructions;
				self.perf_insns += st.instructions;
				Ok(st)
			}
			Err(p) => {
				let msg = p.downcast_ref::<String>().cloned().or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_default();
				match &mut self.rewind {
					Some(r) => {
						let at = r.rewind(e, 0)?;
						println!("[rewind] engine crashed ({msg}); rewound to the checkpoint at {at} instructions");
						self.total = at;
						Ok(RunStats::default())
					}
					None => Err(format!("engine crashed: {msg}")),
				}
			}
		}
	}

	pub fn run(&mut self, e: &mut dyn Engine, n: u64) -> Result<RunStats, String> {
		let t = Instant::now();
		let mut done = 0;
		let mut halted = false;
		while done < n {
			self.maybe_checkpoint(e)?;
			let step = if self.breakpoints.is_empty() { (n - done).min(if self.rewind.is_some() { 5_000_000 } else { u64::MAX }) } else { 1 };
			let st = self.slice(e, Some(step), None)?;
			done += st.instructions.max(1);
			halted = st.halted;
			if !self.breakpoints.is_empty() && self.check_breakpoint(e)? {
				break;
			}
		}
		Ok(RunStats { instructions: done, elapsed: t.elapsed(), halted })
	}

	pub fn run_until(&mut self, e: &mut dyn Engine, deadline: Instant) -> Result<RunStats, String> {
		if !self.breakpoints.is_empty() {
			let t = Instant::now();
			let mut done = 0;
			while Instant::now() < deadline {
				done += self.run(e, 10_000)?.instructions;
			}
			return Ok(RunStats { instructions: done, elapsed: t.elapsed(), halted: false });
		}
		let t = Instant::now();
		let mut done = 0;
		let mut halted = false;
		while Instant::now() < deadline {
			self.maybe_checkpoint(e)?;
			let d = if self.rewind.is_some() { deadline.min(Instant::now() + Duration::from_millis(250)) } else { deadline };
			let st = self.slice(e, None, Some(d))?;
			done += st.instructions;
			halted = st.halted;
		}
		Ok(RunStats { instructions: done, elapsed: t.elapsed(), halted })
	}

	/// Returns true when the user asked to stop running.
	fn check_breakpoint(&mut self, e: &mut dyn Engine) -> Result<bool, String> {
		let st = e.cpu_state();
		if !self.breakpoints.contains(&st.ip) {
			return Ok(false);
		}
		println!("[break] {} at {:08X} after {} instructions", e.name(), st.ip, self.total);
		println!("[break] {st}");
		if !self.interactive {
			return Ok(false);
		}
		loop {
			print!("[break] c continue, s step, r [N] rewind N checkpoints, w PATH save, p PATH png, d delete breakpoint, q stop > ");
			std::io::stdout().flush().ok();
			let mut line = String::new();
			if std::io::stdin().lock().read_line(&mut line).unwrap_or(0) == 0 {
				return Ok(false);
			}
			let mut parts = line.split_whitespace();
			match parts.next().unwrap_or("c") {
				"c" => return Ok(false),
				"s" => {
					self.slice(e, Some(1), None)?;
					println!("[break] {}", e.cpu_state());
				}
				"r" => {
					let back: usize = parts.next().and_then(|v| v.parse().ok()).unwrap_or(0);
					match &mut self.rewind {
						Some(r) => match r.rewind(e, back) {
							Ok(at) => {
								self.total = at;
								println!("[break] rewound to {at} instructions: {}", e.cpu_state());
							}
							Err(err) => println!("[break] {err}"),
						},
						None => println!("[break] run with --rewind to keep checkpoints"),
					}
				}
				"w" => match (parts.next(), e.save()) {
					(Some(p), Some(b)) => match std::fs::write(p, &b) {
						Ok(()) => println!("[break] saved {p}"),
						Err(err) => println!("[break] {p}: {err}"),
					},
					(None, _) => println!("[break] w needs a path"),
					(_, None) => println!("[break] the {} engine cannot save snapshots yet", e.name()),
				},
				"p" => {
					let p = parts.next().unwrap_or("break.png");
					let (w, h) = e.render(&mut self.break_frame);
					match crate::write_png(p, w, h, &self.break_frame) {
						Ok(()) => println!("[break] wrote {p}"),
						Err(err) => println!("[break] {err}"),
					}
				}
				"d" => {
					self.breakpoints.retain(|b| *b != st.ip);
					return Ok(false);
				}
				"q" => return Ok(true),
				other => println!("[break] unknown command {other}"),
			}
		}
	}

	pub fn note_frame(&mut self, frame_ms: f64, e: &mut dyn Engine) {
		self.perf_frames += 1;
		self.perf_frame_ms += frame_ms;
		if self.perf && self.last_perf.elapsed() >= Duration::from_secs(1) {
			println!("[perf] {}", self.perf_line(e));
		}
	}

	/// FPS, MIPS, frame time and RSS since the previous call.
	pub fn perf_line(&mut self, e: &mut dyn Engine) -> String {
		let secs = self.last_perf.elapsed().as_secs_f64().max(1e-6);
		let line = format!(
			"{}: {:.0} fps, {:.1} MIPS, frame {:.2} ms, RSS {:.0} MB {}",
			e.name(),
			self.perf_frames as f64 / secs,
			self.perf_insns as f64 / secs / 1e6,
			self.perf_frame_ms / self.perf_frames.max(1) as f64,
			rss_mb(),
			e.extra_stats().lines().next().unwrap_or("")
		);
		self.last_perf = Instant::now();
		self.perf_insns = 0;
		self.perf_frames = 0;
		self.perf_frame_ms = 0.0;
		line
	}

	/// `--frames N`: N frames of 1/60 s real time each, rendered after each slice, with timing.
	pub fn frames(&mut self, e: &mut dyn Engine, n: u64, px: &mut Vec<u32>) -> Result<(), String> {
		let mut render = Vec::with_capacity(n as usize);
		let mut insns = 0;
		let frame_period = Duration::from_secs_f64(1.0 / 60.0);
		let render_reserve = Duration::from_micros(1500);
		let min_exec = Duration::from_millis(2);
		let t = Instant::now();
		let mut deadline = t;
		for _ in 0..n {
			let now = Instant::now();
			let next = deadline + frame_period;
			// Advance from now when rendering or scheduling pushed us behind the 60 Hz grid so
			// later frames do not inherit expired deadlines and starve CPU execution.
			deadline = if now >= next { now + frame_period } else { next };
			// leave room for the render inside the 16.7 ms budget while guaranteeing CPU progress
			let exec_deadline = deadline.checked_sub(render_reserve).unwrap_or(deadline).max(now + min_exec);
			let st = self.run_until(e, exec_deadline)?;
			insns += st.instructions;
			let r = Instant::now();
			e.render(px);
			let ms = r.elapsed().as_secs_f64() * 1e3;
			render.push(ms);
			self.note_frame(ms, e);
			let now = Instant::now();
			if now < deadline {
				std::thread::sleep(deadline - now);
			}
		}
		render.sort_by(|a, b| a.partial_cmp(b).unwrap());
		let avg = render.iter().sum::<f64>() / render.len().max(1) as f64;
		let p95 = render.get(render.len() * 95 / 100).copied().unwrap_or(0.0);
		let wall = t.elapsed().as_secs_f64();
		println!(
			"[{}] {n} frames in {:.2} s: {:.1} fps, render avg {avg:.2} ms p95 {p95:.2} ms, {:.1} MIPS, RSS {:.0} MB",
			e.name(),
			wall,
			n as f64 / wall,
			insns as f64 / wall / 1e6,
			rss_mb()
		);
		Ok(())
	}
}

pub fn read_png(path: &Path) -> Result<(u32, u32, Vec<u8>), String> {
	let f = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
	let mut dec = png::Decoder::new(std::io::BufReader::new(f));
	dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
	let mut r = dec.read_info().map_err(|e| e.to_string())?;
	let mut buf = vec![0; r.output_buffer_size()];
	let info = r.next_frame(&mut buf).map_err(|e| e.to_string())?;
	let ch = info.color_type.samples();
	let mut rgba = Vec::with_capacity((info.width * info.height * 4) as usize);
	for p in buf[..info.buffer_size()].chunks(ch) {
		match ch {
			4 => rgba.extend_from_slice(p),
			3 => rgba.extend_from_slice(&[p[0], p[1], p[2], 255]),
			2 => rgba.extend_from_slice(&[p[0], p[0], p[0], p[1]]),
			_ => rgba.extend_from_slice(&[p[0], p[0], p[0], 255]),
		}
	}
	Ok((info.width, info.height, rgba))
}

/// Percentage of pixels whose RGB differs by more than `tol` in any channel.
pub fn pixel_diff(a: &[u8], b: &[u8], tol: u8) -> f64 {
	let n = a.len().min(b.len()) / 4;
	if n == 0 {
		return 100.0;
	}
	let differ = (0..n).filter(|&i| (0..3).any(|c| a[i * 4 + c].abs_diff(b[i * 4 + c]) > tol)).count();
	differ as f64 * 100.0 / n as f64
}

pub fn screenshot_diff(png: &str, dir: &Path) -> Result<(), String> {
	let name = Path::new(png).file_name().ok_or("bad png path")?;
	let reference: PathBuf = dir.join(name);
	let (w, h, a) = read_png(Path::new(png))?;
	match read_png(&reference) {
		Ok((rw, rh, b)) if rw == w && rh == h => println!("[screenshot-diff] {png} vs {}: {:.3}% of pixels differ", reference.display(), pixel_diff(&a, &b, 0)),
		Ok((rw, rh, _)) => println!("[screenshot-diff] {png} is {w}x{h}, {} is {rw}x{rh}", reference.display()),
		Err(_) => {
			std::fs::create_dir_all(dir).ok();
			std::fs::copy(png, &reference).map_err(|e| e.to_string())?;
			println!("[screenshot-diff] no reference yet: saved {png} as {}", reference.display());
		}
	}
	Ok(())
}

/// `--diff`: the rust and legacy engines restore the same snapshot and run the same steps in
/// 100,000-instruction slices; after each slice the CPU state and the frame are compared.
pub fn diff(o: &RunOpts, vds: &[u8]) -> Result<(), String> {
	const SLICE: u64 = 100_000;
	let mut a = crate::open_engine(EngineKind::Rust, o, vds)?;
	let mut b = crate::open_engine(EngineKind::Legacy, o, vds)?;
	let (mut pa, mut pb) = (Vec::new(), Vec::new());
	let mut first_cpu: Option<(u64, CpuState, CpuState)> = None;
	let mut slices = 0u64;
	let mut frame_diffs: Vec<(u64, f64)> = Vec::new();
	let (mut ta, mut tb) = (Duration::ZERO, Duration::ZERO);
	let mut compare = |a: &mut dyn Engine, b: &mut dyn Engine, pa: &mut Vec<u32>, pb: &mut Vec<u32>, slices: u64, first_cpu: &mut Option<(u64, CpuState, CpuState)>| {
		let (sa, sb) = (a.cpu_state(), b.cpu_state());
		if sa != sb && first_cpu.is_none() {
			*first_cpu = Some((slices * SLICE, sa, sb));
		}
		let (wa, ha) = a.render(pa);
		let (wb, hb) = b.render(pb);
		let d = if (wa, ha) != (wb, hb) {
			100.0
		} else {
			let ba: Vec<u8> = pa.iter().flat_map(|p| p.to_le_bytes()).collect();
			let bb: Vec<u8> = pb.iter().flat_map(|p| p.to_le_bytes()).collect();
			pixel_diff(&ba, &bb, 0)
		};
		frame_diffs.push((slices * SLICE, d));
	};
	compare(a.as_mut(), b.as_mut(), &mut pa, &mut pb, 0, &mut first_cpu);
	for (flag, val) in &o.steps {
		let n = match flag.as_str() {
			"--run" => val.parse::<u64>().map_err(|_| "--run needs a count")?,
			"--frames" => val.parse::<u64>().map_err(|_| "--frames needs a count")? * SLICE,
			"--type" => {
				crate::type_text(a.as_mut(), &val.replace("\\r", "\r"));
				crate::type_text(b.as_mut(), &val.replace("\\r", "\r"));
				compare(a.as_mut(), b.as_mut(), &mut pa, &mut pb, slices, &mut first_cpu);
				continue;
			}
			"--png" => {
				let (stem, ext) = val.rsplit_once('.').unwrap_or((val, "png"));
				let w = a.render(&mut pa);
				crate::write_png(&format!("{stem}-rust.{ext}"), w.0, w.1, &pa)?;
				let w = b.render(&mut pb);
				crate::write_png(&format!("{stem}-legacy.{ext}"), w.0, w.1, &pb)?;
				println!("[diff] wrote {stem}-rust.{ext} and {stem}-legacy.{ext}");
				continue;
			}
			other => return Err(format!("--diff does not support the {other} step")),
		};
		let mut left = n;
		while left > 0 {
			let s = left.min(SLICE);
			ta += a.run(s).elapsed;
			tb += b.run(s).elapsed;
			left -= s;
			slices += 1;
			compare(a.as_mut(), b.as_mut(), &mut pa, &mut pb, slices, &mut first_cpu);
		}
	}
	let total = slices * SLICE;
	println!("[diff] {total} instructions per engine in {slices} slices: rust {:.1} MIPS, legacy {:.1} MIPS", total as f64 / ta.as_secs_f64().max(1e-9) / 1e6, total as f64 / tb.as_secs_f64().max(1e-9) / 1e6);
	match first_cpu {
		None => println!("[diff] CPU state matched after every slice"),
		Some((at, sa, sb)) => {
			println!("[diff] CPU state first diverged by {at} instructions:");
			println!("[diff]   rust   {sa}");
			println!("[diff]   legacy {sb}");
		}
	}
	let worst = frame_diffs.iter().cloned().fold((0, 0.0f64), |m, x| if x.1 > m.1 { x } else { m });
	let first_frame = frame_diffs.iter().find(|x| x.1 > 0.0);
	match first_frame {
		None => println!("[diff] frames identical at all {} comparisons", frame_diffs.len()),
		Some((at, d)) => println!("[diff] frames first differ by {at} instructions ({d:.3}% of pixels); worst {:.3}% at {}; final {:.3}%", worst.1, worst.0, frame_diffs.last().map(|x| x.1).unwrap_or(0.0)),
	}
	println!("[rust] {}", a.cpu_state());
	println!("[legacy] {}", b.cpu_state());
	Ok(())
}

/// Watches the legacy bundle's inputs (src/dos and legacy/engine.ts). Polling the ~50 files
/// every 300 ms costs microseconds and needs no inotify dependency.
pub struct HotWatch {
	inputs: Vec<PathBuf>,
	stamp: Option<SystemTime>,
	last_poll: Instant,
}

impl HotWatch {
	pub fn new() -> HotWatch {
		let inputs = crate::legacy::bundle_inputs();
		let stamp = crate::legacy::inputs_stamp(&inputs);
		HotWatch { inputs, stamp, last_poll: Instant::now() }
	}

	pub fn changed(&mut self) -> bool {
		if self.last_poll.elapsed() < Duration::from_millis(300) {
			return false;
		}
		self.last_poll = Instant::now();
		let s = crate::legacy::inputs_stamp(&self.inputs);
		if s != self.stamp {
			self.stamp = s;
			return true;
		}
		false
	}

	/// Saves the running machine, rebuilds the bundle, starts a fresh isolate on it and restores
	/// the machine there; returns the new engine. On a build or load error the old engine keeps
	/// running.
	pub fn reload(&mut self, e: Box<dyn Engine>, o: &RunOpts) -> Box<dyn Engine> {
		let mut e = e;
		let t = Instant::now();
		let Some(state) = e.save() else {
			println!("[hot] the {} engine cannot save its state; not reloading", e.name());
			return e;
		};
		let t_save = t.elapsed();
		if let Err(err) = crate::legacy::ensure_bundle(true) {
			println!("[hot] {err}\n[hot] keeping the running engine");
			return e;
		}
		let t_bundle = t.elapsed();
		match crate::open_engine(EngineKind::Legacy, o, &state) {
			Ok(n) => {
				self.inputs = crate::legacy::bundle_inputs();
				self.stamp = crate::legacy::inputs_stamp(&self.inputs);
				println!(
					"[hot] reloaded: save {:.0} ms, bundle {:.0} ms, new isolate + restore {:.0} ms; the machine kept running",
					t_save.as_secs_f64() * 1e3,
					(t_bundle - t_save).as_secs_f64() * 1e3,
					(t.elapsed() - t_bundle).as_secs_f64() * 1e3
				);
				n
			}
			Err(err) => {
				println!("[hot] new engine failed: {err}\n[hot] keeping the running engine");
				e
			}
		}
	}
}

/// Headless `--hot`: keeps the legacy machine running in real time and reloads on change.
pub fn hot_loop(mut e: Box<dyn Engine>, o: &RunOpts, tools: &mut Tools) -> Result<(), String> {
	let mut watch = HotWatch::new();
	println!("[hot] watching {} files; edit src/dos to reload, Ctrl-C to stop", watch.inputs.len());
	loop {
		tools.run_until(e.as_mut(), Instant::now() + Duration::from_millis(100))?;
		if watch.changed() {
			e = watch.reload(e, o);
		}
	}
}
