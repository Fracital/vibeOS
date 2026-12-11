//! vibebox: runs vibeDOS machines headless on the Rust engine (vibe-dev on vibe-cpu).
//!
//! ```text
//! vibebox list
//! vibebox run msdos --run 2000000 --type 'dir\r' --run 20000000 --png out.png
//! vibebox run --legacy msdos --run 2000000 --type 'dir\r' --run 20000000 --png legacy.png
//! vibebox run public/vibedos-states/msdos.vds.br --disk 0=scripts/v86/images/msdos4.img --ms 500
//! ```
//!
//! `run` takes a preset name from `list` or a snapshot path. Steps run in order: `--run N`
//! executes N instructions, `--ms N` runs N milliseconds of real time, `--type TEXT` types keys
//! (\r is Enter), `--png PATH` writes the screen. `--legacy` runs the same steps on the
//! TypeScript engine of vibeBox (Legacy) through node (legacy/run.mjs), for comparison.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::time::{Duration, Instant};

use vibe_dev::disk::{Disk, MemSource};
use vibe_dev::machine::{Machine, MachineConfig};

struct Preset {
	name: &'static str,
	label: &'static str,
	state: &'static str,
	/// BIOS drive and image the state was saved with, when the image is in the repository
	disk: Option<(u8, &'static str)>,
	cpus: u32,
}

// the states shipped in public/vibedos-states; cpus follow src/dom/vibebox/model.ts, since a state
// restores only on the CPU count it was saved with
const PRESETS: &[Preset] = &[
	Preset { name: "msdos", label: "MS-DOS 4.0", state: "public/vibedos-states/msdos.vds.br", disk: Some((0, "scripts/v86/images/msdos4.img")), cpus: 2 },
	Preset { name: "msdos622", label: "MS-DOS 6.22", state: "public/vibedos-states/msdos622.vds.br", disk: None, cpus: 2 },
	Preset { name: "freedos", label: "FreeDOS", state: "public/vibedos-states/freedos.vds.br", disk: Some((0, "scripts/v86/images/freedos722.img")), cpus: 2 },
	Preset { name: "freegem", label: "FreeGEM", state: "public/vibedos-states/freegem.vds.br", disk: None, cpus: 2 },
	Preset { name: "drdos", label: "DR-DOS", state: "public/vibedos-states/drdos.vds.br", disk: None, cpus: 2 },
	Preset { name: "win101", label: "Windows 1.01", state: "public/vibedos-states/win101.vds.br", disk: Some((0, "scripts/v86/images/windows101.img")), cpus: 2 },
	Preset { name: "win203", label: "Windows 2.03", state: "public/vibedos-states/win203.vds.br", disk: None, cpus: 2 },
	Preset { name: "win30", label: "Windows 3.0", state: "public/vibedos-states/win30.vds.br", disk: None, cpus: 2 },
	Preset { name: "win31", label: "Windows 3.1", state: "public/vibedos-states/win31.vds.br", disk: None, cpus: 2 },
	Preset { name: "win95", label: "Windows 95", state: "public/vibedos-states/win95.vds.br", disk: None, cpus: 2 },
	Preset { name: "win98", label: "Windows 98", state: "public/vibedos-states/win98.vds.br", disk: None, cpus: 2 },
	Preset { name: "winme", label: "Windows Me", state: "public/vibedos-states/winme.vds.br", disk: None, cpus: 2 },
	Preset { name: "winnt4", label: "Windows NT 4.0", state: "public/vibedos-states/winnt4.vds.br", disk: None, cpus: 2 },
	Preset { name: "winxp", label: "Windows XP", state: "public/vibedos-states/winxp.vds.br", disk: None, cpus: 2 },
];

const USAGE: &str = "usage:
  vibebox list
  vibebox run [--legacy] <preset|snapshot.vds[.br]> [--disk N=img] [--run N] [--ms N] [--type TEXT] [--png out.png]";

fn repo_root() -> PathBuf {
	match std::env::var_os("VIBEOS_ROOT") {
		Some(p) => PathBuf::from(p),
		None => Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."),
	}
}

/// Set 1 make codes for the characters `--type` knows, and whether Shift is needed.
fn scancode(c: char) -> Option<(u8, bool)> {
	const ROW: &[(char, u8)] = &[
		('1', 0x02), ('2', 0x03), ('3', 0x04), ('4', 0x05), ('5', 0x06), ('6', 0x07), ('7', 0x08), ('8', 0x09), ('9', 0x0A), ('0', 0x0B),
		('-', 0x0C), ('=', 0x0D), ('q', 0x10), ('w', 0x11), ('e', 0x12), ('r', 0x13), ('t', 0x14), ('y', 0x15), ('u', 0x16), ('i', 0x17),
		('o', 0x18), ('p', 0x19), ('[', 0x1A), (']', 0x1B), ('a', 0x1E), ('s', 0x1F), ('d', 0x20), ('f', 0x21), ('g', 0x22), ('h', 0x23),
		('j', 0x24), ('k', 0x25), ('l', 0x26), (';', 0x27), ('\'', 0x28), ('`', 0x29), ('\\', 0x2B), ('z', 0x2C), ('x', 0x2D), ('c', 0x2E),
		('v', 0x2F), ('b', 0x30), ('n', 0x31), ('m', 0x32), (',', 0x33), ('.', 0x34), ('/', 0x35), (' ', 0x39), ('\r', 0x1C), ('\t', 0x0F),
	];
	const SHIFTED: &[(char, char)] = &[('!', '1'), ('@', '2'), ('#', '3'), ('$', '4'), ('%', '5'), ('^', '6'), ('&', '7'), ('*', '8'), ('(', '9'), (')', '0'), ('_', '-'), ('+', '='), (':', ';'), ('"', '\''), ('<', ','), ('>', '.'), ('?', '/'), ('|', '\\'), ('~', '`')];
	if c.is_ascii_uppercase() {
		return scancode(c.to_ascii_lowercase()).map(|(s, _)| (s, true));
	}
	if let Some((_, base)) = SHIFTED.iter().find(|(s, _)| *s == c) {
		return scancode(*base).map(|(s, _)| (s, true));
	}
	ROW.iter().find(|(ch, _)| *ch == c).map(|(_, s)| (*s, false))
}

fn type_text(m: &mut Machine, text: &str) {
	for c in text.chars() {
		let Some((sc, shift)) = scancode(c) else { continue };
		let mut press = |code: u8| {
			m.key(code);
			m.run_instructions(20_000);
		};
		if shift {
			press(0x2A);
		}
		press(sc);
		press(sc | 0x80);
		if shift {
			press(0xAA);
		}
	}
}

fn write_png(path: &str, w: u32, h: u32, px: &[u32]) -> Result<(), String> {
	let f = std::fs::File::create(path).map_err(|e| format!("{path}: {e}"))?;
	let mut enc = png::Encoder::new(std::io::BufWriter::new(f), w, h);
	enc.set_color(png::ColorType::Rgba);
	enc.set_depth(png::BitDepth::Eight);
	let mut wr = enc.write_header().map_err(|e| e.to_string())?;
	let bytes: Vec<u8> = px.iter().flat_map(|p| p.to_le_bytes()).collect();
	wr.write_image_data(&bytes).map_err(|e| e.to_string())
}

fn parse_drive(d: &str) -> Result<u8, String> {
	match d.strip_prefix("0x") {
		Some(h) => u8::from_str_radix(h, 16),
		None => d.parse(),
	}
	.map_err(|_| format!("bad drive number {d}"))
}

fn list() -> ExitCode {
	let root = repo_root();
	println!("{:<10} {:<16} {:>10}  disk", "preset", "system", "state");
	for p in PRESETS {
		let size = std::fs::metadata(root.join(p.state)).map(|m| format!("{:.1} MB", m.len() as f64 / 1e6)).unwrap_or_else(|_| "missing".into());
		let disk = match p.disk {
			Some((d, img)) => format!("{d}={img}"),
			None => "(not in the repository)".into(),
		};
		println!("{:<10} {:<16} {:>10}  {}", p.name, p.label, size, disk);
	}
	ExitCode::SUCCESS
}

/// Resolves a preset name into its snapshot path plus the --disk and --cpus arguments it needs,
/// ahead of the user's own steps.
fn expand_target(target: &str, rest: &[String]) -> (String, Vec<String>, u32) {
	let root = repo_root();
	let Some(p) = PRESETS.iter().find(|p| p.name == target) else {
		return (target.to_string(), rest.to_vec(), 2);
	};
	let mut args = Vec::new();
	if let Some((d, img)) = p.disk {
		if !rest.iter().any(|a| a == "--disk") {
			args.push("--disk".into());
			args.push(format!("{d}={}", root.join(img).display()));
		}
	}
	args.extend_from_slice(rest);
	(root.join(p.state).display().to_string(), args, p.cpus)
}

fn run_legacy(snapshot: &str, steps: &[String], cpus: u32) -> ExitCode {
	let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("legacy/run.mjs");
	let status = Command::new("node")
		.arg("--experimental-transform-types")
		.arg("--no-warnings")
		.arg(&script)
		.arg(snapshot)
		.arg("--cpus")
		.arg(cpus.to_string())
		.args(steps)
		.env("VIBEOS_ROOT", repo_root())
		.status();
	match status {
		Ok(s) if s.success() => ExitCode::SUCCESS,
		Ok(s) => {
			eprintln!("vibebox: legacy engine exited with {s}");
			ExitCode::FAILURE
		}
		Err(e) => {
			eprintln!("vibebox: cannot start node for --legacy (node 22.6 or newer is needed): {e}");
			ExitCode::FAILURE
		}
	}
}

fn run_native(snapshot: &str, steps: &[String]) -> Result<(), String> {
	let t0 = Instant::now();
	let raw = std::fs::read(snapshot).map_err(|e| format!("{snapshot}: {e}"))?;
	let vds = if snapshot.ends_with(".br") {
		let mut out = Vec::new();
		brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut out).map_err(|e| format!("brotli: {e}"))?;
		out
	} else {
		raw
	};
	let t_decode = t0.elapsed();
	let mut cfg = MachineConfig::default();
	let mut i = 0;
	while i < steps.len() {
		if steps[i] == "--disk" {
			let spec = steps.get(i + 1).ok_or("--disk needs N=path")?;
			let (d, p) = spec.split_once('=').ok_or("--disk needs N=path")?;
			let drive = parse_drive(d)?;
			let img = std::fs::read(p).map_err(|e| format!("{p}: {e}"))?;
			cfg.disks.push((drive, Disk::new(Box::new(MemSource(img)), drive, false)));
			i += 1;
		}
		i += 1;
	}
	let mut m = Machine::restore(&vds, cfg).map_err(|e| format!("restore: {e:?}"))?;
	let t_restore = t0.elapsed();
	println!("decode {:.1} ms, restore {:.1} ms", t_decode.as_secs_f64() * 1e3, (t_restore - t_decode).as_secs_f64() * 1e3);
	let mut px = Vec::new();
	let mut i = 0;
	while i < steps.len() {
		let val = steps.get(i + 1).map(String::as_str).unwrap_or("");
		match steps[i].as_str() {
			"--disk" => i += 1,
			"--run" => {
				let n: u64 = val.parse().map_err(|_| format!("--run needs a count, got {val:?}"))?;
				let st = m.run_instructions(n);
				let mips = st.instructions as f64 / st.elapsed.as_secs_f64() / 1e6;
				println!("ran {} instructions in {:.1} ms ({:.1} MIPS), halted={}", st.instructions, st.elapsed.as_secs_f64() * 1e3, mips, st.halted);
				i += 1;
			}
			"--ms" => {
				let ms: u64 = val.parse().map_err(|_| format!("--ms needs milliseconds, got {val:?}"))?;
				let st = m.run_until(Instant::now() + Duration::from_millis(ms));
				println!("ran {} instructions in {} ms real time", st.instructions, ms);
				i += 1;
			}
			"--type" => {
				type_text(&mut m, &val.replace("\\r", "\r"));
				i += 1;
			}
			"--png" => {
				let (w, h) = m.render(&mut px);
				write_png(val, w, h, &px)?;
				println!("wrote {val} ({w}x{h})");
				i += 1;
			}
			other => return Err(format!("unknown step {other}\n{USAGE}")),
		}
		i += 1;
	}
	println!("cs:ip {:04X}:{:08X} mode {:?} cpl {} halted {}", m.cpu.seg[1].selector, m.cpu.rip, m.cpu.mode, m.cpu.sys.cpl, m.cpu.sys.halted);
	for u in &m.unimplemented {
		println!("unimplemented: {u}");
	}
	if m.board.hw.vga.is_text_mode() && !m.board.hw.svga.is_enabled() {
		print!("{}", m.text_screen());
	}
	Ok(())
}

fn main() -> ExitCode {
	let args: Vec<String> = std::env::args().skip(1).collect();
	match args.first().map(String::as_str) {
		Some("list") => list(),
		Some("run") => {
			let legacy = args.iter().any(|a| a == "--legacy");
			let rest: Vec<String> = args[1..].iter().filter(|a| *a != "--legacy").cloned().collect();
			let Some(target) = rest.first() else {
				eprintln!("{USAGE}");
				return ExitCode::from(2);
			};
			let (snapshot, steps, cpus) = expand_target(target, &rest[1..]);
			if legacy {
				return run_legacy(&snapshot, &steps, cpus);
			}
			match run_native(&snapshot, &steps) {
				Ok(()) => ExitCode::SUCCESS,
				Err(e) => {
					eprintln!("vibebox: {e}");
					ExitCode::FAILURE
				}
			}
		}
		_ => {
			eprintln!("{USAGE}");
			ExitCode::from(2)
		}
	}
}
