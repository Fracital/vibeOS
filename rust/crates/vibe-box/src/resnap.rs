//! `vibebox resnap`: warm, settle, and re-take `.vds.br` snapshots on the Rust engine.
//!
//! Usage:
//!   vibebox resnap <preset|all> [--ms N] [--dismiss-balloons|--no-dismiss-balloons]
//!                  [--out-dir DIR] [--dry-run] [--verify|--no-verify]

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::engine::Engine;
use crate::{EngineKind, PRESETS, Preset};

const DEFAULT_SETTLE_MS: u64 = 3000;
const DISMISS_SETTLE_MS: u64 = 500;
const VERIFY_STEP_MS: u64 = 100;
const BROTLI_QUALITY: u32 = 6;

pub const RESNAP_USAGE: &str = "usage:
  vibebox resnap <preset|all> [options]

options:
  --ms N                   warm/settle duration in ms (default: 3000)
  --dismiss-balloons       click neutral desktop + Escape to clear tray balloons (default: on for winxp/tiny7)
  --no-dismiss-balloons    disable balloon dismissal
  --out-dir DIR            output directory for updated .vds.br files
  --dry-run                warm, render, compress, and report sizes without writing files
  --verify                 reload written .vds.br in a fresh Rust engine and check frame (default: on)
  --no-verify              skip post-write reload verification";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResnapOpts {
	pub target: String,
	pub settle_ms: u64,
	pub dismiss_balloons: Option<bool>,
	pub out_dir: Option<PathBuf>,
	pub dry_run: bool,
	pub verify: bool,
	pub help: bool,
}

impl Default for ResnapOpts {
	fn default() -> Self {
		Self {
			target: String::new(),
			settle_ms: DEFAULT_SETTLE_MS,
			dismiss_balloons: None,
			out_dir: None,
			dry_run: false,
			verify: true,
			help: false,
		}
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VerifyStatus {
	Ok,
	DryRun,
	Skipped,
	Fail,
}

impl VerifyStatus {
	fn as_str(self) -> &'static str {
		match self {
			VerifyStatus::Ok => "OK",
			VerifyStatus::DryRun => "DRY-RUN",
			VerifyStatus::Skipped => "SKIP",
			VerifyStatus::Fail => "FAIL",
		}
	}
}

#[derive(Clone, Debug)]
struct ResnapRow {
	preset: String,
	old_bytes: Option<u64>,
	new_bytes: Option<u64>,
	resolution: String,
	settle_mips: f64,
	status: VerifyStatus,
	error: Option<String>,
}

fn parse_bool(flag: &str, v: &str) -> Result<bool, String> {
	match v.to_ascii_lowercase().as_str() {
		"1" | "true" | "yes" | "on" => Ok(true),
		"0" | "false" | "no" | "off" => Ok(false),
		_ => Err(format!("{flag} expects true or false, got {v}")),
	}
}

pub fn parse_resnap_args(args: &[String]) -> Result<ResnapOpts, String> {
	let mut opts = ResnapOpts::default();
	let mut target: Option<String> = None;
	let mut i = 0;
	while i < args.len() {
		let a = args[i].as_str();
		let (flag, inline) = match a.split_once('=') {
			Some((f, v)) if f.starts_with("--") => (f, Some(v.to_string())),
			_ => (a, None),
		};
		let mut val = || -> Result<String, String> {
			if let Some(v) = inline.clone() {
				return Ok(v);
			}
			i += 1;
			args.get(i).cloned().ok_or_else(|| format!("{flag} requires a value"))
		};
		match flag {
			"-h" | "--help" => {
				opts.help = true;
				return Ok(opts);
			}
			"--ms" => {
				let s = val()?;
				opts.settle_ms = s.parse().map_err(|_| format!("--ms expects a non-negative integer, got {s}"))?;
			}
			"--dismiss-balloons" => {
				opts.dismiss_balloons = Some(match inline {
					Some(v) => parse_bool(flag, &v)?,
					None => true,
				});
			}
			"--no-dismiss-balloons" => {
				opts.dismiss_balloons = Some(false);
			}
			"--out-dir" => {
				opts.out_dir = Some(PathBuf::from(val()?));
			}
			"--dry-run" => {
				opts.dry_run = match inline {
					Some(v) => parse_bool(flag, &v)?,
					None => true,
				};
			}
			"--verify" => {
				opts.verify = match inline {
					Some(v) => parse_bool(flag, &v)?,
					None => true,
				};
			}
			"--no-verify" => {
				opts.verify = false;
			}
			f if f.starts_with('-') => {
				return Err(format!("unknown option {f}\n{RESNAP_USAGE}"));
			}
			_ => {
				if target.is_some() {
					return Err(format!("unexpected extra argument {a}\n{RESNAP_USAGE}"));
				}
				target = Some(a.to_string());
			}
		}
		i += 1;
	}
	opts.target = target.ok_or_else(|| format!("missing preset name or 'all'\n{RESNAP_USAGE}"))?;
	Ok(opts)
}

pub fn should_dismiss_balloons(preset_name: &str, override_flag: Option<bool>) -> bool {
	override_flag.unwrap_or_else(|| matches!(preset_name, "winxp" | "tiny7"))
}

/// Rejects empty, blank/black, or Windows BSOD frames before overwriting a snapshot.
pub fn validate_frame(w: u32, h: u32, px: &[u32]) -> Result<(), String> {
	if w == 0 || h == 0 {
		return Err(format!("invalid framebuffer resolution {w}x{h}"));
	}
	let total = (w as usize).saturating_mul(h as usize);
	if px.len() < total {
		return Err(format!("framebuffer truncated: got {} pixels for {w}x{h}", px.len()));
	}
	let mut non_black = 0usize;
	let mut classic_bsod_blue = 0usize;
	let mut modern_bsod_blue = 0usize;
	let mut bsod_text = 0usize;

	for &p in &px[..total] {
		let [r, g, b, _] = p.to_le_bytes();
		if r > 4 || g > 4 || b > 4 {
			non_black += 1;
		}
		if r <= 32 && g <= 32 && b >= 110 {
			classic_bsod_blue += 1;
		} else if r <= 40 && (80..=150).contains(&g) && b >= 160 {
			modern_bsod_blue += 1;
		} else if r >= 160 && g >= 160 && b >= 160 && r.abs_diff(g) <= 24 && g.abs_diff(b) <= 24 {
			bsod_text += 1;
		}
	}

	if non_black < 32 {
		return Err(format!("blank/black frame ({non_black} non-black pixels in {w}x{h})"));
	}

	let total_f = total as f64;
	let classic_blue_frac = classic_bsod_blue as f64 / total_f;
	let classic_pair_frac = (classic_bsod_blue + bsod_text) as f64 / total_f;
	if classic_blue_frac >= 0.80 && classic_pair_frac >= 0.97 {
		return Err(format!(
			"suspected BSOD frame ({:.1}% BSOD blue, {:.1}% blue+text)",
			classic_blue_frac * 100.0,
			classic_pair_frac * 100.0
		));
	}

	let modern_blue_frac = modern_bsod_blue as f64 / total_f;
	let modern_pair_frac = (modern_bsod_blue + bsod_text) as f64 / total_f;
	if modern_blue_frac >= 0.85 && modern_pair_frac >= 0.98 {
		return Err(format!(
			"suspected modern BSOD frame ({:.1}% BSOD blue, {:.1}% blue+text)",
			modern_blue_frac * 100.0,
			modern_pair_frac * 100.0
		));
	}

	Ok(())
}

/// Compresses raw VDS1 bytes with Brotli at the requested quality level (default 6).
/// Uses Node's built-in `node:zlib` Brotli encoder (which wraps native libbrotlienc) and falls
/// back to the `brotli` CLI when `node` is unavailable.
pub fn compress_brotli(data: &[u8], quality: u32) -> Result<Vec<u8>, String> {
	let script = format!(
		"const z = require('node:zlib'); \
		 process.stdin.pipe(z.createBrotliCompress({{ params: {{ [z.constants.BROTLI_PARAM_QUALITY]: {quality} }} }})).pipe(process.stdout);"
	);
	let mut child = match Command::new("node")
		.args(["-e", &script])
		.stdin(Stdio::piped())
		.stdout(Stdio::piped())
		.stderr(Stdio::piped())
		.spawn()
	{
		Ok(c) => c,
		Err(_) => Command::new("brotli")
			.args(["-q", &quality.to_string(), "-c"])
			.stdin(Stdio::piped())
			.stdout(Stdio::piped())
			.stderr(Stdio::piped())
			.spawn()
			.map_err(|e| format!("cannot start node or brotli for compression: {e}"))?,
	};

	let mut stdin = child.stdin.take().ok_or("failed to open compressor stdin")?;
	let mut stdout = child.stdout.take().ok_or("failed to open compressor stdout")?;
	let mut stderr = child.stderr.take().ok_or("failed to open compressor stderr")?;

	// Write input on a scoped thread so large snapshots never deadlock on pipe buffers.
	let write_res = std::thread::scope(|s| {
		let writer = s.spawn(move || -> std::io::Result<()> {
			stdin.write_all(data)?;
			stdin.flush()?;
			drop(stdin);
			Ok(())
		});
		let mut out = Vec::with_capacity(data.len() / 4);
		let read_out = stdout.read_to_end(&mut out);
		let mut err_buf = String::new();
		let _ = stderr.read_to_string(&mut err_buf);
		let wr = writer.join().map_err(|_| "compressor writer thread panicked".to_string())?;
		Ok::<(Vec<u8>, String, std::io::Result<()>, std::io::Result<usize>), String>((out, err_buf, wr, read_out))
	})?;

	let (out, err_buf, wr, read_out) = write_res;
	let status = child.wait().map_err(|e| format!("compressor wait failed: {e}"))?;
	wr.map_err(|e| format!("compressor stdin write failed: {e}"))?;
	read_out.map_err(|e| format!("compressor stdout read failed: {e}"))?;
	if !status.success() {
		return Err(format!("brotli compressor exited with {status}: {}", err_buf.trim()));
	}
	if out.is_empty() && !data.is_empty() {
		return Err("brotli compressor produced empty output".into());
	}
	Ok(out)
}

pub fn decompress_brotli(compressed: &[u8]) -> Result<Vec<u8>, String> {
	let mut out = Vec::with_capacity(compressed.len().saturating_mul(4));
	brotli_decompressor::Decompressor::new(compressed, 1 << 16)
		.read_to_end(&mut out)
		.map_err(|e| format!("brotli decompress failed: {e}"))?;
	Ok(out)
}

fn step_ms(e: &mut dyn Engine, ms: u64) -> crate::engine::RunStats {
	let deadline = Instant::now() + Duration::from_millis(ms);
	e.run_until(deadline)
}

fn dismiss_balloons(e: &mut dyn Engine, w: u32, h: u32) {
	// Neutral upper-center desktop point away from taskbar, tray, and desktop icons.
	let cx = (w as i32 / 2).max(16);
	let cy = (h as i32 / 3).max(40).min((h as i32).saturating_sub(48).max(16));
	e.mouse_abs(cx, cy, 0);
	step_ms(e, 50);
	e.mouse_abs(cx, cy, 1);
	step_ms(e, 50);
	e.mouse_abs(cx, cy, 0);
	step_ms(e, 50);
	// Escape make (0x01) + break (0x81).
	e.key(0x01);
	step_ms(e, 50);
	e.key(0x81);
	step_ms(e, DISMISS_SETTLE_MS);
}

fn is_remote_state(state: &str) -> bool {
	state.starts_with("http://") || state.starts_with("https://")
}

fn dest_path_for(preset: &Preset, out_dir: Option<&Path>) -> Result<PathBuf, String> {
	if let Some(dir) = out_dir {
		return Ok(dir.join(format!("{}.vds.br", preset.name)));
	}
	if preset.state.is_empty() || is_remote_state(preset.state) {
		return Err(format!(
			"preset '{}' uses a remote state URL ({}); pass --out-dir DIR to write an updated .vds.br locally",
			preset.name, preset.state
		));
	}
	Ok(crate::repo_root().join(preset.state))
}

fn write_atomic(dest: &Path, bytes: &[u8]) -> Result<(), String> {
	if let Some(parent) = dest.parent() {
		std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
	}
	let tmp = PathBuf::from(format!("{}.tmp", dest.display()));
	if let Err(e) = std::fs::write(&tmp, bytes) {
		let _ = std::fs::remove_file(&tmp);
		return Err(format!("{}: {e}", tmp.display()));
	}
	if let Err(e) = std::fs::rename(&tmp, dest) {
		let _ = std::fs::remove_file(&tmp);
		return Err(format!("rename {} -> {}: {e}", tmp.display(), dest.display()));
	}
	Ok(())
}

fn fmt_size(bytes: Option<u64>) -> String {
	match bytes {
		Some(b) if b >= 1_000_000 => format!("{:.2} MB", b as f64 / 1e6),
		Some(b) => format!("{:.1} KB", b as f64 / 1e3),
		None => "-".into(),
	}
}

fn resnap_one(preset: &Preset, opts: &ResnapOpts) -> ResnapRow {
	let mut row = ResnapRow {
		preset: preset.name.to_string(),
		old_bytes: None,
		new_bytes: None,
		resolution: "-".into(),
		settle_mips: 0.0,
		status: VerifyStatus::Fail,
		error: None,
	};

	let res = (|| -> Result<(), String> {
		let dest = if opts.dry_run {
			None
		} else {
			Some(dest_path_for(preset, opts.out_dir.as_deref())?)
		};
		let run_opts = crate::parse_run(&[preset.name.to_string()])?;
		if let Some(local_src) = crate::snapcache::find_local_snapshot(&run_opts.snapshot) {
			row.old_bytes = std::fs::metadata(&local_src).ok().map(|m| m.len());
		}

		let (vds, _origin, ram) = crate::snapcache::load_with_ram(&run_opts.snapshot)?;
		if row.old_bytes.is_none() {
			if let Ok(resolved) = crate::snapcache::resolve_snapshot(&run_opts.snapshot) {
				row.old_bytes = std::fs::metadata(resolved).ok().map(|m| m.len());
			}
		}

		let mut engine = crate::open_engine_with_ram(EngineKind::Rust, &run_opts, &vds, ram)?;

		// 1. Warm and settle on the Rust JIT engine.
		let st = step_ms(engine.as_mut(), opts.settle_ms);
		row.settle_mips = st.instructions as f64 / st.elapsed.as_secs_f64().max(1e-9) / 1e6;

		// 2. Optionally dismiss leftover tray balloons / tooltips and settle 500 ms more.
		let mut px = Vec::new();
		let (w0, h0) = engine.render(&mut px);
		if should_dismiss_balloons(preset.name, opts.dismiss_balloons) && w0 > 0 && h0 > 0 {
			dismiss_balloons(engine.as_mut(), w0, h0);
		}

		// 3. Render settled frame and verify it is non-black and non-BSOD.
		let (w, h) = engine.render(&mut px);
		row.resolution = format!("{w}x{h}");
		validate_frame(w, h, &px)?;

		// 4. Serialize VDS1 snapshot and compress with Brotli quality 6.
		let saved = engine
			.save()
			.ok_or_else(|| format!("{}: rust engine failed to save VDS1 snapshot", preset.name))?;
		let compressed = compress_brotli(&saved, BROTLI_QUALITY)?;
		row.new_bytes = Some(compressed.len() as u64);

		let Some(dest) = dest else {
			row.status = VerifyStatus::DryRun;
			return Ok(());
		};

		// 5. Write atomically (<dest>.tmp -> <dest>).
		write_atomic(&dest, &compressed)?;

		// 6. Verify by reloading the newly written .vds.br into a fresh Rust engine.
		if opts.verify {
			let disk_br = std::fs::read(&dest).map_err(|e| format!("verify read {}: {e}", dest.display()))?;
			let verify_vds = decompress_brotli(&disk_br)?;
			let mut verify_engine = crate::open_engine_with_ram(EngineKind::Rust, &run_opts, &verify_vds, None)?;
			step_ms(verify_engine.as_mut(), VERIFY_STEP_MS);
			let mut vpx = Vec::new();
			let (vw, vh) = verify_engine.render(&mut vpx);
			if vw != w || vh != h {
				return Err(format!("verify resolution mismatch: expected {w}x{h}, got {vw}x{vh}"));
			}
			validate_frame(vw, vh, &vpx).map_err(|e| format!("verify frame failed: {e}"))?;
			row.status = VerifyStatus::Ok;
		} else {
			row.status = VerifyStatus::Skipped;
		}

		Ok(())
	})();

	if let Err(e) = res {
		row.status = VerifyStatus::Fail;
		row.error = Some(e);
	}
	row
}

fn select_presets(target: &str, opts: &ResnapOpts) -> Result<Vec<&'static Preset>, String> {
	if target == "all" {
		let allow_remote = opts.dry_run || opts.out_dir.is_some();
		let list: Vec<&'static Preset> = PRESETS
			.iter()
			.filter(|p| {
				!p.state.is_empty()
					&& (allow_remote || !is_remote_state(p.state))
					&& crate::snapcache::find_local_snapshot(p.state).is_some()
			})
			.collect();
		if list.is_empty() {
			return Err("no local preset snapshots found for 'all'".into());
		}
		return Ok(list);
	}
	let p = PRESETS
		.iter()
		.find(|p| p.name == target)
		.ok_or_else(|| format!("unknown preset '{target}' (run `vibebox list` to see presets)"))?;
	Ok(vec![p])
}

fn print_summary_table(rows: &[ResnapRow]) {
	println!(
		"{:<12} {:>10} {:>10} {:>12} {:>12}  {}",
		"preset", "old size", "new size", "resolution", "settle MIPS", "verify"
	);
	for r in rows {
		println!(
			"{:<12} {:>10} {:>10} {:>12} {:>12.1}  {}",
			r.preset,
			fmt_size(r.old_bytes),
			fmt_size(r.new_bytes),
			r.resolution,
			r.settle_mips,
			r.status.as_str()
		);
		if let Some(err) = &r.error {
			eprintln!("  error [{}]: {err}", r.preset);
		}
	}
}

pub fn cmd_resnap(args: &[String]) -> Result<(), String> {
	let opts = parse_resnap_args(args)?;
	if opts.help {
		println!("{RESNAP_USAGE}");
		return Ok(());
	}
	let presets = select_presets(&opts.target, &opts)?;
	let mut rows = Vec::with_capacity(presets.len());
	let mut failures = 0usize;
	for preset in presets {
		let row = resnap_one(preset, &opts);
		if row.status == VerifyStatus::Fail {
			failures += 1;
		}
		rows.push(row);
	}
	print_summary_table(&rows);
	if failures > 0 {
		return Err(format!("{failures} preset(s) failed resnap"));
	}
	Ok(())
}

#[cfg(test)]
mod tests {
	use super::*;

	fn rgba(r: u8, g: u8, b: u8, a: u8) -> u32 {
		u32::from_le_bytes([r, g, b, a])
	}

	#[test]
	fn parses_resnap_cli_args_and_defaults() {
		let args: Vec<String> = vec!["winxp".into()];
		let opts = parse_resnap_args(&args).unwrap();
		assert_eq!(opts.target, "winxp");
		assert_eq!(opts.settle_ms, 3000);
		assert_eq!(opts.dismiss_balloons, None);
		assert!(should_dismiss_balloons("winxp", opts.dismiss_balloons));
		assert!(should_dismiss_balloons("tiny7", opts.dismiss_balloons));
		assert!(!should_dismiss_balloons("msdos", opts.dismiss_balloons));
		assert_eq!(opts.out_dir, None);
		assert!(!opts.dry_run);
		assert!(opts.verify);

		let full: Vec<String> = vec![
			"all".into(),
			"--ms".into(),
			"1500".into(),
			"--no-dismiss-balloons".into(),
			"--out-dir=/tmp/out".into(),
			"--dry-run".into(),
			"--no-verify".into(),
		];
		let opts2 = parse_resnap_args(&full).unwrap();
		assert_eq!(opts2.target, "all");
		assert_eq!(opts2.settle_ms, 1500);
		assert_eq!(opts2.dismiss_balloons, Some(false));
		assert!(!should_dismiss_balloons("winxp", opts2.dismiss_balloons));
		assert_eq!(opts2.out_dir, Some(PathBuf::from("/tmp/out")));
		assert!(opts2.dry_run);
		assert!(!opts2.verify);

		assert!(parse_resnap_args(&[]).is_err());
		assert!(parse_resnap_args(&["winxp".into(), "--bogus".into()]).is_err());
		assert!(parse_resnap_args(&["winxp".into(), "--ms".into(), "abc".into()]).is_err());
	}

	#[test]
	fn rejects_blank_black_and_bsod_frames_and_accepts_desktop() {
		let w = 64u32;
		let h = 48u32;
		let total = (w * h) as usize;

		// All-black frame must be rejected.
		let black = vec![rgba(0, 0, 0, 255); total];
		let err = validate_frame(w, h, &black).unwrap_err();
		assert!(err.contains("blank/black"), "unexpected error: {err}");

		// Zero resolution must be rejected.
		assert!(validate_frame(0, 48, &[]).is_err());

		// Classic Windows BSOD (90% #0000AA + 10% white text) must be rejected.
		let mut bsod = vec![rgba(0, 0, 170, 255); total];
		for p in bsod.iter_mut().take(total / 10) {
			*p = rgba(235, 235, 235, 255);
		}
		let bsod_err = validate_frame(w, h, &bsod).unwrap_err();
		assert!(bsod_err.contains("BSOD"), "unexpected error: {bsod_err}");

		// Normal desktop frame (blue sky + green hills + gray taskbar) must pass.
		let mut desktop = vec![rgba(58, 110, 165, 255); total];
		for p in desktop.iter_mut().skip(total / 2) {
			*p = rgba(80, 160, 60, 255);
		}
		for p in desktop.iter_mut().skip(total - (w as usize * 4)) {
			*p = rgba(192, 192, 192, 255);
		}
		assert!(validate_frame(w, h, &desktop).is_ok());
	}

	#[test]
	fn brotli_roundtrip_compression() {
		let mut payload = Vec::with_capacity(64 * 1024);
		payload.extend_from_slice(b"VDS1");
		for i in 0u32..16384 {
			payload.extend_from_slice(&i.to_le_bytes());
		}
		let compressed = compress_brotli(&payload, BROTLI_QUALITY).unwrap();
		assert!(compressed.len() < payload.len(), "expected brotli to compress structured data");
		let roundtrip = decompress_brotli(&compressed).unwrap();
		assert_eq!(roundtrip, payload);
	}

	#[test]
	fn remote_presets_require_out_dir_and_never_pollute_public_dir() {
		let tiny7 = PRESETS.iter().find(|p| p.name == "tiny7").unwrap();
		let err = dest_path_for(tiny7, None).unwrap_err();
		assert!(err.contains("--out-dir"), "unexpected error: {err}");

		let custom = dest_path_for(tiny7, Some(Path::new("/tmp/resnap-out"))).unwrap();
		assert_eq!(custom, PathBuf::from("/tmp/resnap-out/tiny7.vds.br"));

		let win98 = PRESETS.iter().find(|p| p.name == "win98").unwrap();
		let local = dest_path_for(win98, None).unwrap();
		assert!(local.ends_with("public/vibedos-states/win98.vds.br"));

		let mut opts = ResnapOpts::default();
		opts.target = "all".into();
		let repo_only = select_presets("all", &opts).unwrap();
		assert!(repo_only.iter().all(|p| !is_remote_state(p.state)));
	}
}
