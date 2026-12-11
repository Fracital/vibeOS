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

/// A checkpoint stored as the 4 KiB pages of the VDS1 snapshot that changed since the previous
/// one; the first checkpoint is the full snapshot. RAM dominates the snapshot, so between two
/// checkpoints only the guest pages written in those 5 s are kept.
struct Checkpoint {
	at: Instant,
	instructions: u64,
	len: usize,
	pages: Vec<(u32, Box<[u8]>)>,
}

pub struct Rewind {
	base: Vec<u8>,
	current: Vec<u8>,
	deltas: Vec<Checkpoint>,
	last: Instant,
	pub stored_bytes: usize,
}

impl Rewind {
	fn new() -> Rewind {
		Rewind { base: Vec::new(), current: Vec::new(), deltas: Vec::new(), last: Instant::now(), stored_bytes: 0 }
	}

	fn take(&mut self, e: &mut dyn Engine, instructions: u64) -> Result<(usize, f64), String> {
		let t = Instant::now();
		let snap = e.save().ok_or_else(|| format!("--rewind: the {} engine cannot save snapshots yet", e.name()))?;
		self.last = Instant::now();
		if self.base.is_empty() {
			self.stored_bytes = snap.len();
			self.base = snap.clone();
			self.current = snap;
			self.deltas.push(Checkpoint { at: self.last, instructions, len: self.base.len(), pages: Vec::new() });
			return Ok((self.base.len(), t.elapsed().as_secs_f64() * 1e3));
		}
		let mut pages = Vec::new();
		for (i, chunk) in snap.chunks(PAGE).enumerate() {
			let old = self.current.get(i * PAGE..(i * PAGE + chunk.len()).min(self.current.len()));
			if old != Some(chunk) {
				pages.push((i as u32, chunk.to_vec().into_boxed_slice()));
			}
		}
		let bytes: usize = pages.iter().map(|(_, p)| p.len()).sum();
		self.stored_bytes += bytes;
		self.current = snap;
		self.deltas.push(Checkpoint { at: self.last, instructions, len: self.current.len(), pages });
		// fold the oldest delta into the base so memory stays bounded
		if self.deltas.len() > KEEP_CHECKPOINTS {
			let old = self.deltas.remove(1);
			apply(&mut self.base, &old);
			self.deltas[0].at = old.at;
			self.deltas[0].instructions = old.instructions;
			self.stored_bytes -= old.pages.iter().map(|(_, p)| p.len()).sum::<usize>();
		}
		Ok((bytes, t.elapsed().as_secs_f64() * 1e3))
	}

	/// The snapshot `back` checkpoints before the newest (0 is the newest).
	fn state(&self, back: usize) -> Option<(Vec<u8>, u64)> {
		let n = self.deltas.len().checked_sub(back + 1)?;
		let mut s = self.base.clone();
		for d in &self.deltas[1..=n] {
			apply(&mut s, d);
		}
		Some((s, self.deltas[n].instructions))
	}

	fn rewind(&mut self, e: &mut dyn Engine, back: usize) -> Result<u64, String> {
		let (s, at) = self.state(back).ok_or("no checkpoint that far back")?;
		e.load(&s)?;
		self.deltas.truncate(self.deltas.len() - back);
		self.current = s;
		Ok(at)
	}
}

fn apply(s: &mut Vec<u8>, d: &Checkpoint) {
	s.resize(d.len, 0);
	for (i, p) in &d.pages {
		let o = *i as usize * PAGE;
		s[o..o + p.len()].copy_from_slice(p);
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
		}
	}

	fn maybe_checkpoint(&mut self, e: &mut dyn Engine) -> Result<(), String> {
		let total = self.total;
		if let Some(r) = &mut self.rewind {
			if r.base.is_empty() || r.last.elapsed() >= CHECKPOINT_EVERY {
				let (bytes, ms) = r.take(e, total)?;
				println!("[rewind] checkpoint {} at {} instructions: {:.2} MB stored ({:.1} MB total) in {:.1} ms", r.deltas.len(), total, bytes as f64 / 1e6, r.stored_bytes as f64 / 1e6, ms);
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
					let mut px = Vec::new();
					let (w, h) = e.render(&mut px);
					match crate::write_png(p, w, h, &px) {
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
		let t = Instant::now();
		for i in 0..n {
			let frame_start = t + Duration::from_secs_f64(i as f64 / 60.0);
			let deadline = frame_start + Duration::from_secs_f64(1.0 / 60.0);
			// leave room for the render inside the 16.7 ms budget
			let st = self.run_until(e, deadline - Duration::from_micros(1500))?;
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
	let mut compare = |a: &mut dyn Engine, b: &mut dyn Engine, slices: u64, first_cpu: &mut Option<(u64, CpuState, CpuState)>| {
		let (sa, sb) = (a.cpu_state(), b.cpu_state());
		if sa != sb && first_cpu.is_none() {
			*first_cpu = Some((slices * SLICE, sa, sb));
		}
		let (wa, ha) = a.render(&mut pa);
		let (wb, hb) = b.render(&mut pb);
		let d = if (wa, ha) != (wb, hb) {
			100.0
		} else {
			let ba: Vec<u8> = pa.iter().flat_map(|p| p.to_le_bytes()).collect();
			let bb: Vec<u8> = pb.iter().flat_map(|p| p.to_le_bytes()).collect();
			pixel_diff(&ba, &bb, 0)
		};
		frame_diffs.push((slices * SLICE, d));
	};
	compare(a.as_mut(), b.as_mut(), 0, &mut first_cpu);
	for (flag, val) in &o.steps {
		let n = match flag.as_str() {
			"--run" => val.parse::<u64>().map_err(|_| "--run needs a count")?,
			"--frames" => val.parse::<u64>().map_err(|_| "--frames needs a count")? * SLICE,
			"--type" => {
				crate::type_text(a.as_mut(), &val.replace("\\r", "\r"));
				crate::type_text(b.as_mut(), &val.replace("\\r", "\r"));
				compare(a.as_mut(), b.as_mut(), slices, &mut first_cpu);
				continue;
			}
			"--png" => {
				let (stem, ext) = val.rsplit_once('.').unwrap_or((val, "png"));
				let mut px = Vec::new();
				let w = a.render(&mut px);
				crate::write_png(&format!("{stem}-rust.{ext}"), w.0, w.1, &px)?;
				let w = b.render(&mut px);
				crate::write_png(&format!("{stem}-legacy.{ext}"), w.0, w.1, &px)?;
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
			compare(a.as_mut(), b.as_mut(), slices, &mut first_cpu);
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
