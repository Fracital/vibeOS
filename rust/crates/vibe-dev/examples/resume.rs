//! Headless resume of a vibeDOS snapshot, for checking the machine without a window:
//!
//! ```text
//! cargo run --release -p vibe-dev --example resume -- public/vibedos-states/msdos.vds.br \
//!     --disk 0=scripts/v86/images/msdos4.img --run 2000000 --type 'dir\r' --run 20000000 --png out.png
//! ```
//!
//! Steps run in order: `--run N` executes N instructions on virtual time, `--ms N` runs N
//! milliseconds of real time, `--type TEXT` types keys (\r is Enter), `--png PATH` writes the
//! screen. The text screen and timing go to stdout.

use std::io::Read;
use std::time::{Duration, Instant};

use vibe_dev::disk::{Disk, MemSource};
use vibe_dev::machine::{Machine, MachineConfig};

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
		if shift {
			m.key(0x2A);
			m.run_instructions(20_000);
		}
		m.key(sc);
		m.run_instructions(20_000);
		m.key(sc | 0x80);
		m.run_instructions(20_000);
		if shift {
			m.key(0xAA);
			m.run_instructions(20_000);
		}
	}
}

fn write_png(path: &str, w: u32, h: u32, px: &[u32]) {
	let f = std::fs::File::create(path).expect("create png");
	let mut enc = png::Encoder::new(std::io::BufWriter::new(f), w, h);
	enc.set_color(png::ColorType::Rgba);
	enc.set_depth(png::BitDepth::Eight);
	let mut wr = enc.write_header().expect("png header");
	let bytes: Vec<u8> = px.iter().flat_map(|p| p.to_le_bytes()).collect();
	wr.write_image_data(&bytes).expect("png data");
}

fn main() {
	let args: Vec<String> = std::env::args().skip(1).collect();
	let path = args.first().expect("usage: resume <snapshot.vds[.br]> [--disk N=img] [--run N] [--ms N] [--type TEXT] [--png out.png]");
	let t0 = Instant::now();
	let raw = std::fs::read(path).expect("read snapshot");
	let vds = if path.ends_with(".br") {
		let mut out = Vec::new();
		brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut out).expect("brotli");
		out
	} else {
		raw
	};
	let t_decode = t0.elapsed();
	let mut cfg = MachineConfig::default();
	let mut i = 1;
	while i < args.len() {
		if args[i] == "--disk" {
			let (d, p) = args[i + 1].split_once('=').expect("--disk N=path");
			let drive = if let Some(h) = d.strip_prefix("0x") { u8::from_str_radix(h, 16).unwrap() } else { d.parse().unwrap() };
			let img = std::fs::read(p).expect("read disk image");
			cfg.disks.push((drive, Disk::new(Box::new(MemSource(img)), drive, false)));
			i += 1;
		}
		i += 1;
	}
	let mut m = Machine::restore(&vds, cfg).expect("restore");
	let t_restore = t0.elapsed();
	println!("decode {:.1} ms, restore {:.1} ms", t_decode.as_secs_f64() * 1e3, (t_restore - t_decode).as_secs_f64() * 1e3);
	let mut px = Vec::new();
	let mut i = 1;
	while i < args.len() {
		match args[i].as_str() {
			"--disk" => i += 1,
			"--run" => {
				let n: u64 = args[i + 1].parse().unwrap();
				let st = m.run_instructions(n);
				let mips = st.instructions as f64 / st.elapsed.as_secs_f64() / 1e6;
				println!("ran {} instructions in {:.1} ms ({:.1} MIPS), halted={}", st.instructions, st.elapsed.as_secs_f64() * 1e3, mips, st.halted);
				i += 1;
			}
			"--ms" => {
				let ms: u64 = args[i + 1].parse().unwrap();
				let st = m.run_until(Instant::now() + Duration::from_millis(ms));
				println!("ran {} instructions in {} ms real time", st.instructions, ms);
				i += 1;
			}
			"--type" => {
				let t = args[i + 1].replace("\\r", "\r");
				type_text(&mut m, &t);
				i += 1;
			}
			"--png" => {
				let (w, h) = m.render(&mut px);
				write_png(&args[i + 1], w, h, &px);
				println!("wrote {} ({}x{})", args[i + 1], w, h);
				i += 1;
			}
			_ => {}
		}
		i += 1;
	}
	println!("cs:ip {:04X}:{:08X} mode {:?} cpl {} halted {}", m.cpu.seg[1].selector, m.cpu.rip, m.cpu.mode, m.cpu.sys.cpl, m.cpu.sys.halted);
	for u in &m.unimplemented {
		println!("unimplemented: {}", u);
	}
	if !m.board.bios.unknown_callbacks.is_empty() {
		println!("unknown HLE callbacks: {:02X?}", m.board.bios.unknown_callbacks);
	}
	if !m.board.hw.unknown_ports.is_empty() {
		println!("unknown ports: {:04X?}", m.board.hw.unknown_ports);
	}
	if m.board.hw.vga.is_text_mode() && !m.board.hw.svga.is_enabled() {
		print!("{}", m.text_screen());
	}
}
