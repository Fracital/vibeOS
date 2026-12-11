//! Parity of the Rust VGA and SVGA ports with the TypeScript models they came from.
//!
//! tests/ts/vga_trace.mjs runs every scenario of tests/ts/vga_scenarios.json against
//! src/dos/vga.ts and src/dos/svga.ts under node and prints what each read and render
//! produced (register values, FNV-1a hashes of RGBA frames, planes and VRAM). This test runs
//! the same scenarios on vibe_dev::vga and vibe_dev::svga and compares record by record.
//!
//! node 22.6 or newer runs the TypeScript directly. Without node the test prints a notice and
//! passes. VIBEOS_ROOT overrides the repository root (default: three levels above the crate).

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{Value, json};
use vibe_dev::snapshot;
use vibe_dev::svga::{Svga, build_synthetic_edid};
use vibe_dev::vga::Vga;

const RAM_SIZE: usize = 16 * 1024 * 1024;
const VRAM_SIZE: usize = 16 * 1024 * 1024;

fn repo_root() -> PathBuf {
	match std::env::var_os("VIBEOS_ROOT") {
		Some(p) => PathBuf::from(p),
		None => Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."),
	}
}

fn fnv(bytes: &[u8]) -> u32 {
	let mut h = 0x811C_9DC5u32;
	for &b in bytes {
		h ^= b as u32;
		h = h.wrapping_mul(0x0100_0193);
	}
	h
}

fn fnv32(px: &[u32]) -> u32 {
	let mut h = 0x811C_9DC5u32;
	for p in px {
		for b in p.to_le_bytes() {
			h ^= b as u32;
			h = h.wrapping_mul(0x0100_0193);
		}
	}
	h
}

fn n(op: &Value, k: &str) -> u32 {
	op[k].as_u64().unwrap_or(0) as u32
}

/// Same generator as vga_trace.mjs: ((i * mul) + add) >>> shift, low byte.
fn pattern(op: &Value, i: u32) -> u8 {
	let mul = op["mul"].as_u64().unwrap_or(1) as u32;
	let add = n(op, "add");
	let shift = n(op, "shift");
	(i.wrapping_mul(mul).wrapping_add(add) >> shift) as u8
}

struct Machine {
	ram: Vec<u8>,
	vga: Vga,
	svga: Svga,
	frame: Vec<u32>,
}

impl Machine {
	fn new() -> Machine {
		let mut ram = vec![0u8; RAM_SIZE];
		let mut vga = Vga::new();
		// VgaController's constructor runs setMode(3), which also fills RAM
		vga.set_mode(&mut ram, 3);
		Machine { ram, vga, svga: Svga::new(VRAM_SIZE), frame: Vec::new() }
	}

	fn load_snapshot(&mut self, file: &Path) {
		let raw = std::fs::read(file).unwrap_or_else(|e| panic!("{}: {}", file.display(), e));
		let snap = snapshot::parse(&raw).expect("VDS1 parse");
		self.ram.fill(0);
		for (idx, data) in &snap.ram {
			let o = *idx as usize * snapshot::PAGE;
			self.ram[o..o + snapshot::PAGE].copy_from_slice(data);
		}
		self.svga.vram.fill(0);
		for (idx, data) in &snap.vram {
			let o = *idx as usize * snapshot::PAGE;
			self.svga.vram[o..o + snapshot::PAGE].copy_from_slice(data);
		}
		for p in self.vga.planes.iter_mut() {
			p.fill(0);
		}
		for (idx, data) in &snap.vga_planes {
			let o = (*idx & 0x0F) as usize * snapshot::PAGE;
			self.vga.planes[(*idx >> 4) as usize][o..o + snapshot::PAGE].copy_from_slice(data);
		}
		self.svga.import_state(&snap.meta["svga"]);
		self.vga.import_state(&snap.meta["vga"]);
	}

	fn sregs(&mut self) -> Value {
		let regs: Vec<u32> = (0..16)
			.map(|i| {
				self.svga.io_write(0x1CE, 2, i);
				self.svga.io_read(0x1CF, 2)
			})
			.collect();
		json!(regs)
	}

	fn run(&mut self, ops: &[Value], dump: &Path) -> Vec<Value> {
		let mut rec = Vec::new();
		for op in ops {
			let addr = n(op, "addr");
			let len = n(op, "len");
			match op["op"].as_str().unwrap() {
				"snapshot" => {
					let name = Path::new(op["path"].as_str().unwrap()).file_stem().unwrap().to_owned();
					self.load_snapshot(&dump.join(name));
				}
				"setMode" => self.vga.set_mode(&mut self.ram, n(op, "mode") as u8),
				"out" => self.vga.out8_ram(&self.ram, n(op, "port") as u16, n(op, "val") as u8),
				"outs" => {
					for pv in op["seq"].as_array().unwrap() {
						self.vga.out8_ram(&self.ram, pv[0].as_u64().unwrap() as u16, pv[1].as_u64().unwrap() as u8);
					}
				}
				"in" => rec.push(json!(self.vga.in8(n(op, "port") as u16))),
				"memw" => {
					for (i, v) in op["vals"].as_array().unwrap().iter().enumerate() {
						self.vga.write_mem(&mut self.ram, addr + i as u32, v.as_u64().unwrap() as u8);
					}
				}
				"memr" => {
					let cnt = op["len"].as_u64().unwrap_or(1) as u32;
					let vals: Vec<u8> = (0..cnt).map(|i| self.vga.read_mem(&self.ram, addr + i)).collect();
					rec.push(json!(vals));
				}
				"memfill" => {
					for i in 0..len {
						self.vga.write_mem(&mut self.ram, addr + i, pattern(op, i));
					}
				}
				"rmwfill" => {
					for i in 0..len {
						self.vga.read_mem(&self.ram, addr + i);
						self.vga.write_mem(&mut self.ram, addr + i, pattern(op, i));
					}
				}
				"latchcopy" => {
					let (src, dst) = (n(op, "src"), n(op, "dst"));
					for i in 0..len {
						self.vga.read_mem(&self.ram, src + i);
						self.vga.write_mem(&mut self.ram, dst + i, 0);
					}
				}
				"ramw" => {
					for (i, v) in op["vals"].as_array().unwrap().iter().enumerate() {
						self.ram[addr as usize + i] = v.as_u64().unwrap() as u8;
					}
				}
				"ramfill" => {
					for i in 0..len {
						self.ram[(addr + i) as usize] = pattern(op, i);
					}
				}
				"cgapal" => self.vga.set_cga_palette(n(op, "bh") as u8, n(op, "bl") as u8),
				"plot" => self.vga.plot_pixel(&mut self.ram, n(op, "x"), n(op, "y"), n(op, "c") as u8),
				"rpix" => rec.push(json!(self.vga.read_pixel(&self.ram, n(op, "x"), n(op, "y")))),
				"render" => {
					let now = op["now"].as_f64().unwrap_or(0.0);
					let (w, h) = self.vga.render(&self.ram, now, &mut self.frame);
					assert_eq!(self.frame.len(), (w * h) as usize);
					rec.push(json!([w, h, fnv32(&self.frame)]));
				}
				"planes" => rec.push(json!(self.vga.planes.iter().map(|p| fnv(p)).collect::<Vec<_>>())),
				"ram" => rec.push(json!(fnv(&self.ram[addr as usize..(addr + len) as usize]))),
				"dac" => rec.push(json!(fnv(&self.vga.dac))),
				"regs" => rec.push(json!([self.vga.seq_regs, self.vga.gc_regs, self.vga.crtc_regs, self.vga.width, self.vga.height, self.vga.text_rows])),
				"sout" => self.svga.io_write(n(op, "port") as u16, n(op, "size") as u8, n(op, "val")),
				"souts" => {
					for iv in op["seq"].as_array().unwrap() {
						self.svga.io_write(0x1CE, 2, iv[0].as_u64().unwrap() as u32);
						self.svga.io_write(0x1CF, 2, iv[1].as_u64().unwrap() as u32);
					}
				}
				"sin" => rec.push(json!(self.svga.io_read(n(op, "port") as u16, n(op, "size") as u8))),
				"sregs" => {
					let r = self.sregs();
					rec.push(r);
				}
				"lfbfill" => {
					let off = n(op, "off");
					for i in 0..len {
						self.svga.lfb_write(off + i, &[pattern(op, i)]);
					}
				}
				"lfbr" => {
					let off = n(op, "off");
					let (mut b1, mut b2, mut b4) = ([0u8; 1], [0u8; 2], [0u8; 4]);
					self.svga.lfb_read(off, &mut b1);
					self.svga.lfb_read(off, &mut b2);
					self.svga.lfb_read(off, &mut b4);
					rec.push(json!([b1[0], u16::from_le_bytes(b2), u32::from_le_bytes(b4)]));
				}
				"bankfill" => {
					let off = n(op, "off");
					for i in 0..len {
						self.svga.write_banked(off + i, pattern(op, i));
					}
				}
				"bankr" => rec.push(json!(self.svga.read_banked(n(op, "off")))),
				"spal" => self.svga.set_palette_entry(n(op, "i") as u8, n(op, "r") as u8, n(op, "g") as u8, n(op, "b") as u8),
				"vram" => {
					let off = n(op, "off") as usize;
					rec.push(json!(fnv(&self.svga.vram[off..off + len as usize])));
				}
				"srender" => {
					let (w, h) = self.svga.render(&mut self.frame);
					rec.push(json!([w, h, fnv32(&self.frame)]));
				}
				"mmior" => rec.push(json!(self.svga.mmio_read(n(op, "off"), n(op, "size") as u8))),
				"mmiow" => self.svga.mmio_write(n(op, "off"), n(op, "size") as u8, n(op, "val")),
				"edid" => rec.push(json!(build_synthetic_edid(n(op, "w"), n(op, "h")).to_vec())),
				"prefsize" => {
					let (w, h) = self.svga.set_preferred_display_size(n(op, "w"), n(op, "h"));
					rec.push(json!([w, h, fnv(self.svga.edid())]));
				}
				other => panic!("unknown op {}", other),
			}
		}
		rec
	}
}

#[test]
fn vga_and_svga_match_typescript() {
	let root = repo_root();
	let ts_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/ts");
	let ts_dir = if ts_dir.join("vga_trace.mjs").exists() { ts_dir } else { root.join("rust/crates/vibe-dev/tests/ts") };
	let scenarios_file = ts_dir.join("vga_scenarios.json");
	let dump = std::env::temp_dir().join(format!("vibe-dev-ts-parity-{}", std::process::id()));

	let output = match Command::new("node").arg(ts_dir.join("vga_trace.mjs")).arg(&scenarios_file).arg(&dump).output() {
		Ok(o) => o,
		Err(e) => {
			eprintln!("skipping TypeScript parity: cannot run node ({})", e);
			return;
		}
	};
	assert!(output.status.success(), "vga_trace.mjs failed:\n{}", String::from_utf8_lossy(&output.stderr));
	let expected: Value = serde_json::from_slice(&output.stdout).expect("vga_trace.mjs output is JSON");
	let scenarios: Value = serde_json::from_slice(&std::fs::read(&scenarios_file).unwrap()).unwrap();

	let mut failures = Vec::new();
	let mut checked = 0;
	for (sc, exp) in scenarios.as_array().unwrap().iter().zip(expected.as_array().unwrap()) {
		let name = sc["name"].as_str().unwrap();
		assert_eq!(exp["name"], sc["name"]);
		if exp["wasmMatchesJs"] != json!(true) {
			eprintln!("note: in TypeScript, {} renders differently with and without the wasm blitters", name);
		}
		let got = Machine::new().run(sc["ops"].as_array().unwrap(), &dump);
		let want = exp["records"].as_array().unwrap();
		if got.len() != want.len() {
			failures.push(format!("{}: {} records, TypeScript has {}", name, got.len(), want.len()));
			continue;
		}
		for (i, (g, w)) in got.iter().zip(want).enumerate() {
			checked += 1;
			if g != w {
				failures.push(format!("{} record {}: rust {} ts {}", name, i, g, w));
			}
		}
	}
	let _ = std::fs::remove_dir_all(&dump);
	assert!(failures.is_empty(), "{} of {} records differ:\n{}", failures.len(), checked, failures.join("\n"));
	eprintln!("{} records match the TypeScript models", checked);
}
