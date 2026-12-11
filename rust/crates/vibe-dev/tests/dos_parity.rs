//! src/dos/dosKernel.ts and src/dos/dosExtenders.ts against vibe_dev::dos_kernel and
//! vibe_dev::dos_extenders. tests/ts/dos_trace.mjs runs tests/ts/dos_scenarios.json on the
//! TS classes over a real DosMemory; this test replays them on the Rust ports over
//! `TestEnv` (a register file with Cpu16's real-mode rules and DosMemory's map: A20 mask,
//! read-only ROM, the EMS frame) and compares every record.

mod common;

use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use common::{first_diff, fnv, n, ts_dir};
use serde_json::{Value, json};
use vibe_dev::dos_extenders::{Dpmi09Options, DosExtenders, DosExtendersOptions, EmsFrame, Ems4Options, Xms3Options};
use vibe_dev::dos_kernel::{DosEnv, DosKernel, MemoryDosFs, parse_mz_header, parse_ne_header, write_console};

const RAM: usize = 16 << 20;

struct TestEnv {
	regs: [u32; 8],
	sregs: [u16; 6],
	eip: u32,
	eflags: u32,
	halted: bool,
	terminated: bool,
	exit_code: u8,
	ram: Vec<u8>,
	a20: bool,
	tty: Vec<u8>,
	clock: Arc<AtomicI64>,
	ems: Option<EmsFrame>,
}

impl TestEnv {
	fn mask(&self, a: u32) -> u32 {
		if self.a20 { a } else { a & 0xFFEF_FFFF }
	}

	fn frame(&self, a: u32) -> Option<EmsFrame> {
		self.ems.as_ref().filter(|f| f.lock().unwrap().owns(a)).cloned()
	}
}

impl DosEnv for TestEnv {
	fn reg32(&self, i: usize) -> u32 {
		self.regs[i]
	}
	fn set_reg32(&mut self, i: usize, v: u32) {
		self.regs[i] = v;
	}
	fn sreg(&self, i: usize) -> u16 {
		self.sregs[i]
	}
	fn set_sreg(&mut self, i: usize, v: u16) {
		self.sregs[i] = v;
	}
	fn ip(&self) -> u16 {
		self.eip as u16
	}
	fn set_ip(&mut self, v: u16) {
		self.eip = v as u32;
	}
	fn eflags(&self) -> u32 {
		self.eflags
	}
	fn set_eflags(&mut self, v: u32) {
		self.eflags = v;
	}
	fn set_halted(&mut self, on: bool) {
		self.halted = on;
	}
	fn set_terminated(&mut self, on: bool) {
		self.terminated = on;
	}
	fn set_exit_code(&mut self, code: u8) {
		self.exit_code = code;
	}
	fn read8(&mut self, addr: u32) -> u8 {
		let a = self.mask(addr);
		if let Some(f) = self.frame(a) {
			return f.lock().unwrap().frame_read(a - 0xE0000);
		}
		*self.ram.get(a as usize).unwrap_or(&0xFF)
	}
	fn write8(&mut self, addr: u32, v: u8) {
		let a = self.mask(addr);
		if (0xF0000..0x10_0000).contains(&a) {
			return;
		}
		if let Some(f) = self.frame(a) {
			f.lock().unwrap().frame_write(a - 0xE0000, v);
			return;
		}
		if let Some(b) = self.ram.get_mut(a as usize) {
			*b = v;
		}
	}
	fn write_rom8(&mut self, addr: u32, v: u8) {
		self.ram[(addr & 0xFFFFF) as usize] = v;
	}
	fn a20(&self) -> bool {
		self.a20
	}
	fn set_a20(&mut self, on: bool) {
		self.a20 = on;
	}
	fn ram_size(&self) -> u32 {
		self.ram.len() as u32
	}
	fn teletype(&mut self, ch: u8) {
		self.tty.push(ch);
	}
	fn now_ms(&self) -> i64 {
		self.clock.load(Ordering::SeqCst)
	}
}

fn opt(v: &Value, k: &str) -> Option<u64> {
	v[k].as_u64()
}

fn bytes(v: &Value) -> Vec<u8> {
	v.as_array().map(|a| a.iter().map(|x| x.as_u64().unwrap() as u8).collect()).unwrap_or_default()
}

/// Register names of the TS FakeCpu, as (kind, index): 32-bit, 16-bit, low or high byte,
/// segment, or ip/flags.
fn set_reg(env: &mut TestEnv, name: &str, v: u64) {
	let r16 = ["ax", "cx", "dx", "bx", "sp", "bp", "si", "di"];
	let segs = ["es", "cs", "ss", "ds", "fs", "gs"];
	let bytes8 = ["a", "c", "d", "b"];
	if let Some(i) = r16.iter().position(|x| *x == name) {
		env.set16(i, v as u16);
	} else if let Some(i) = name.strip_prefix('e').and_then(|r| r16.iter().position(|x| *x == r)) {
		env.regs[i] = v as u32;
	} else if let Some(i) = segs.iter().position(|x| *x == name) {
		env.sregs[i] = v as u16;
	} else if name == "ip" {
		env.eip = v as u32 & 0xFFFF;
	} else if name == "flags" {
		env.set_flags(v as u16);
	} else if name.len() == 2 && bytes8.contains(&&name[..1]) {
		let i = bytes8.iter().position(|x| *x == &name[..1]).unwrap();
		if name.ends_with('l') {
			env.set_lo8(i, v as u8);
		} else {
			env.set_hi8(i, v as u8);
		}
	} else {
		panic!("register {}", name);
	}
}

fn cpu_state(env: &TestEnv) -> Value {
	json!({
		"regs": env.regs, "sregs": env.sregs, "ip": env.eip as u16, "eflags": env.eflags,
		"halted": env.halted, "terminated": env.terminated, "exitCode": env.exit_code,
	})
}

fn run_scenario(sc: &Value) -> Vec<Value> {
	let clock = Arc::new(AtomicI64::new(sc["clock"].as_i64().unwrap_or(0)));
	let c2 = clock.clone();
	let fs_clock: vibe_dev::dos_kernel::Clock = Arc::new(move || c2.load(Ordering::SeqCst));
	let mut env = TestEnv { regs: [0; 8], sregs: [0; 6], eip: 0, eflags: 2, halted: false, terminated: false, exit_code: 0, ram: vec![0; RAM], a20: true, tty: Vec::new(), clock: clock.clone(), ems: None };
	let mut kernel = if sc["kernel"] == json!(false) { None } else { Some(DosKernel::new(&mut env, Box::new(MemoryDosFs::with_clock(fs_clock.clone())))) };
	let mut ext = None;
	if sc["ext"].as_bool().unwrap_or(false) {
		let o = &sc["extOptions"];
		let mut dpmi = Dpmi09Options { ext_pool_base: opt(&o["dpmi"], "extPoolBase"), ext_pool_size: opt(&o["dpmi"], "extPoolSize"), on_simulate_real_mode_int: None };
		if sc["simulate"].as_bool().unwrap_or(false) {
			dpmi.on_simulate_real_mode_int = Some(Box::new(|n, r| {
				r.eax = r.eax.wrapping_add(n as u32);
				r.flags ^= 1;
				r.es = r.es.wrapping_add(1);
			}));
		}
		let opts = DosExtendersOptions {
			xms: Xms3Options { pool_base: opt(&o["xms"], "poolBase"), pool_size: opt(&o["xms"], "poolSize"), max_handles: opt(&o["xms"], "maxHandles").map(|x| x as usize) },
			ems: Ems4Options { total_pages: opt(&o["ems"], "totalPages").map(|x| x as usize), max_handles: opt(&o["ems"], "maxHandles").map(|x| x as usize) },
			dpmi,
		};
		let mut x = DosExtenders::new(RAM as u32, opts);
		x.install(&mut env);
		env.ems = Some(x.ems_frame());
		ext = Some(x);
	}
	let mut out = Vec::new();
	for op in sc["ops"].as_array().unwrap() {
		let kind = op["op"].as_str().unwrap();
		let mut rec = serde_json::Map::new();
		rec.insert("op".into(), json!(kind));
		let mut value: Option<Value> = None;
		match kind {
			"regs" => {
				for (k, v) in op["set"].as_object().unwrap() {
					set_reg(&mut env, k, v.as_u64().unwrap());
				}
			}
			"cb" => {
				let id = n(op, "id") as u8;
				let done = match id {
					0x40..=0x43 => kernel.as_mut().unwrap().callback(&mut env, ext.as_mut(), id),
					_ => ext.as_mut().unwrap().callback(&mut env, id),
				};
				assert!(done, "no callback {}", id);
			}
			"poke" => {
				let a = n(op, "addr") as usize;
				let b = bytes(&op["bytes"]);
				env.ram[a..a + b.len()].copy_from_slice(&b);
			}
			"peek" => {
				let (a, len) = (n(op, "addr") as usize, n(op, "len") as usize);
				let b = &env.ram[a..a + len];
				value = Some(if len <= 64 { json!(b) } else { json!(fnv(b)) });
			}
			"mw" => {
				let a = n(op, "addr") as u32;
				for (i, b) in bytes(&op["bytes"]).iter().enumerate() {
					env.write8(a + i as u32, *b);
				}
			}
			"mr" => {
				let a = n(op, "addr") as u32;
				let v: Vec<u8> = (0..n(op, "len") as u32).map(|i| env.read8(a + i)).collect();
				value = Some(json!(v));
			}
			"clock" => clock.store(op["ms"].as_i64().unwrap(), Ordering::SeqCst),
			"a20" => env.a20 = op["on"].as_bool().unwrap(),
			"fs" => {
				let k = kernel.as_mut().unwrap();
				let letter = op["drive"].as_str().unwrap_or("C").chars().next().unwrap();
				let path = op["path"].as_str().unwrap_or("");
				if op["fn"] == "mount" {
					k.mount_drive(letter, Box::new(MemoryDosFs::with_clock(fs_clock.clone())));
				} else {
					let f = k.drives.get_mut(&(letter as u8 - b'A')).unwrap();
					value = Some(match op["fn"].as_str().unwrap() {
						"write" => json!(f.write_file(path, &bytes(&op["bytes"]), op["attr"].as_u64().map(|a| a as u16))),
						"mkdir" => json!(f.mkdir(path)),
						"read" => f.read_file(path).map(|d| json!(d)).unwrap_or(Value::Null),
						"list" => f.list_dir(path).map(|l| json!(l.iter().map(|e| json!([e.name, e.size, e.attributes, e.mtime])).collect::<Vec<_>>())).unwrap_or(Value::Null),
						other => panic!("fs {}", other),
					});
				}
			}
			"load" => {
				let r = kernel.as_mut().unwrap().load_program(&mut env, op["path"].as_str().unwrap(), op["args"].as_str().unwrap_or(""), op["child"].as_bool().unwrap_or(false));
				value = Some(json!([r.ok, r.error_code, r.psp_seg]));
			}
			"host" => {
				let text = op["text"].as_str().unwrap().to_string();
				let code = op["code"].as_i64().unwrap() as i32;
				kernel.as_mut().unwrap().host_programs.insert(
					op["name"].as_str().unwrap().to_string(),
					Box::new(move |args, env| {
						write_console(env, &format!("{}[{}]\n", text, args));
						code
					}),
				);
			}
			"kstate" => value = Some(kernel.as_ref().unwrap().export_state(&mut env)),
			"xstate" => value = Some(ext.as_ref().unwrap().export_state(&env)),
			"parse" => {
				let b = bytes(&op["bytes"]);
				value = Some(json!([parse_mz_header(&b).map(|h| h.to_json()), parse_ne_header(&b).map(|h| h.to_json())]));
			}
			other => panic!("unknown op {}", other),
		}
		if let Some(v) = value {
			rec.insert("value".into(), v);
		}
		rec.insert("cpu".into(), cpu_state(&env));
		rec.insert("tty".into(), json!(std::mem::take(&mut env.tty)));
		out.push(Value::Object(rec));
	}
	out
}

#[test]
fn dos_kernel_and_extenders_match_typescript() {
	let file = ts_dir().join("dos_scenarios.json");
	let out = match Command::new("node").env("TZ", "UTC").arg(ts_dir().join("dos_trace.mjs")).arg(&file).output() {
		Ok(o) => o,
		Err(e) => {
			eprintln!("node not available ({}), skipping the TypeScript comparison", e);
			return;
		}
	};
	assert!(out.status.success(), "dos_trace.mjs failed:\n{}", String::from_utf8_lossy(&out.stderr));
	let ts: Value = serde_json::from_slice(&out.stdout).expect("dos_trace.mjs output");
	let list: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
	let (mut scenarios, mut records) = (0, 0);
	let mut failures = Vec::new();
	for sc in &list {
		let name = sc["name"].as_str().unwrap();
		let rust = run_scenario(sc);
		let want = ts[name].as_array().unwrap_or_else(|| panic!("no TS result for {}", name));
		scenarios += 1;
		for (i, (r, t)) in rust.iter().zip(want).enumerate() {
			records += 1;
			if let Some(d) = first_diff(r, t, "") {
				failures.push(format!("{} op {} ({}): {}", name, i, sc["ops"][i], d));
				break;
			}
		}
		if rust.len() != want.len() {
			failures.push(format!("{}: {} records, TS {}", name, rust.len(), want.len()));
		}
	}
	assert!(failures.is_empty(), "{} scenario(s) differ from TypeScript:\n{}", failures.len(), failures.join("\n"));
	eprintln!("dos: {} scenarios, {} records match", scenarios, records);
}
