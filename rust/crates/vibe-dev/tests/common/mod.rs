//! Shared runner for the device parity tests: replays the scenarios of tests/ts/*.json on
//! Rust devices with the same op semantics as tests/ts/dev_trace.mjs (and its FakeMemory),
//! runs the TS side under node, and compares record by record.

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{Value, json};
use vibe_dev::device::{DevCtx, Device, DeviceBus, IrqEvent, IrqSink, PhysMem};
use vibe_dev::dma::DualDma;

pub const RAM_SIZE: usize = 16 * 1024 * 1024;

pub fn repo_root() -> PathBuf {
	match std::env::var_os("VIBEOS_ROOT") {
		Some(p) => PathBuf::from(p),
		None => Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."),
	}
}

pub fn ts_dir() -> PathBuf {
	Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/ts")
}

pub fn fnv(bytes: &[u8]) -> u32 {
	let mut h = 0x811C_9DC5u32;
	for &b in bytes {
		h ^= b as u32;
		h = h.wrapping_mul(0x0100_0193);
	}
	h
}

pub fn n(op: &Value, k: &str) -> u64 {
	op[k].as_u64().or_else(|| op[k].as_f64().map(|f| f as u64)).unwrap_or(0)
}

/// ((i * mul) + add) >>> shift, low byte, as in dev_trace.mjs.
pub fn pattern(op: &Value, i: u32) -> u8 {
	let mul = op["mul"].as_u64().unwrap_or(1) as u32;
	(i.wrapping_mul(mul).wrapping_add(n(op, "add") as u32) >> n(op, "shift")) as u8
}

/// The device under test on its own bus, with RAM, the interrupt log and an 8237 pair.
pub struct Harness {
	pub ram: Vec<u8>,
	pub irq: IrqSink,
	pub dma: DualDma,
	pub bus: DeviceBus,
	pub now_ns: u64,
}

impl Harness {
	pub fn new(dev: Box<dyn Device>) -> Harness {
		let mut bus = DeviceBus::new();
		bus.add(dev);
		Harness { ram: vec![0; RAM_SIZE], irq: IrqSink::default(), dma: DualDma::new(), bus, now_ns: 0 }
	}

	/// The bus and a context over the rest, for a call op that drives the device directly.
	pub fn split(&mut self) -> (&mut DeviceBus, DevCtx<'_>) {
		let ctx = DevCtx { mem: PhysMem { ram: &mut self.ram }, irq: &mut self.irq, dma: Some(&mut self.dma), now_ns: self.now_ns };
		(&mut self.bus, ctx)
	}

	pub fn dev<T: 'static>(&mut self) -> &mut T {
		self.bus.get::<T>().expect("device type")
	}

	pub fn after(&mut self) {
		self.bus.check_remap();
	}

	pub fn in8(&mut self, port: u16) -> u32 {
		let (bus, mut ctx) = self.split();
		bus.in8(&mut ctx, port).unwrap_or(0xFF) as u32
	}

	pub fn out8(&mut self, port: u16, v: u32) {
		let (bus, mut ctx) = self.split();
		bus.out8(&mut ctx, port, v as u8);
		self.after();
	}

	pub fn in16(&mut self, port: u16) -> u32 {
		let r = {
			let (bus, mut ctx) = self.split();
			bus.in_wide(&mut ctx, port, 2)
		};
		r.unwrap_or_else(|| self.in8(port) | self.in8(port.wrapping_add(1)) << 8)
	}

	pub fn out16(&mut self, port: u16, v: u32) {
		let taken = {
			let (bus, mut ctx) = self.split();
			bus.out_wide(&mut ctx, port, 2, v & 0xFFFF)
		};
		if !taken {
			self.out8(port, v & 0xFF);
			self.out8(port.wrapping_add(1), (v >> 8) & 0xFF);
		}
		self.after();
	}

	pub fn in32(&mut self, port: u16) -> u32 {
		let r = {
			let (bus, mut ctx) = self.split();
			bus.in_wide(&mut ctx, port, 4)
		};
		r.unwrap_or_else(|| self.in16(port) | self.in16(port.wrapping_add(2)) << 16)
	}

	pub fn out32(&mut self, port: u16, v: u32) {
		let taken = {
			let (bus, mut ctx) = self.split();
			bus.out_wide(&mut ctx, port, 4, v)
		};
		if !taken {
			self.out16(port, v & 0xFFFF);
			self.out16(port.wrapping_add(2), v >> 16);
		}
		self.after();
	}

	pub fn mr(&mut self, addr: u64, size: u8) -> u32 {
		let r = {
			let (bus, mut ctx) = self.split();
			bus.mmio_read(&mut ctx, addr, size)
		};
		if let Some(v) = r {
			return v;
		}
		if size == 1 {
			return *self.ram.get(addr as usize).unwrap_or(&0xFF) as u32;
		}
		let mut v = 0;
		for i in 0..size as u64 {
			v |= self.mr(addr + i, 1) << (i * 8);
		}
		v
	}

	pub fn mw(&mut self, addr: u64, size: u8, v: u32) {
		let taken = {
			let (bus, mut ctx) = self.split();
			bus.mmio_write(&mut ctx, addr, size, v)
		};
		if !taken {
			if size == 1 {
				if let Some(b) = self.ram.get_mut(addr as usize) {
					*b = v as u8;
				}
			} else {
				for i in 0..size as u64 {
					self.mw(addr + i, 1, (v >> (i * 8)) & 0xFF);
				}
			}
		}
		self.after();
	}

	fn take_irq(&mut self) -> Value {
		let ev: Vec<Value> = self
			.irq
			.events
			.drain(..)
			.map(|e| match e {
				IrqEvent::Raise(n) | IrqEvent::RaiseFrom(_, n) => json!(["raise", n]),
				IrqEvent::Lower(n) | IrqEvent::LowerFrom(_, n) => json!(["lower", n]),
				IrqEvent::Gsi(n) => json!(["gsi", n]),
			})
			.collect();
		Value::Array(ev)
	}
}

pub type CallFn = fn(&mut Harness, &Value) -> Value;

/// Runs one scenario, mirroring runScenario in dev_trace.mjs.
pub fn run(h: &mut Harness, ops: &[Value], call: CallFn) -> Vec<Value> {
	let mut out = Vec::new();
	for op in ops {
		let kind = op["op"].as_str().unwrap_or("");
		let mut rec = serde_json::Map::new();
		rec.insert("op".into(), json!(kind));
		let size = n(op, "size") as u8;
		let port = n(op, "port") as u16;
		let addr = n(op, "addr");
		let value = n(op, "value") as u32;
		match kind {
			"out" => match size {
				2 => h.out16(port, value),
				4 => h.out32(port, value),
				_ => h.out8(port, value),
			},
			"in" => {
				let v = match size {
					2 => h.in16(port),
					4 => h.in32(port),
					_ => h.in8(port),
				};
				rec.insert("value".into(), json!(v));
			}
			"mw" => h.mw(addr, size.max(1), value),
			"mr" => {
				let v = h.mr(addr, size.max(1));
				rec.insert("value".into(), json!(v));
			}
			"poke" => {
				let a = addr as usize;
				if let Some(b) = op["bytes"].as_array() {
					for (i, x) in b.iter().enumerate() {
						h.ram[a + i] = x.as_u64().unwrap_or(0) as u8;
					}
				} else {
					for i in 0..n(op, "len") as usize {
						h.ram[a + i] = pattern(op, i as u32);
					}
				}
			}
			"peek" => {
				let len = n(op, "len") as usize;
				let b = &h.ram[addr as usize..addr as usize + len];
				let v = if len <= 64 { json!(b) } else { json!(fnv(b)) };
				rec.insert("value".into(), v);
			}
			"state" => {
				let v = h.bus.devices[0].export_state();
				rec.insert("value".into(), v);
			}
			"call" => {
				let v = call(h, op);
				h.after();
				rec.insert("value".into(), v);
			}
			other => panic!("unknown op {}", other),
		}
		rec.insert("irq".into(), h.take_irq());
		out.push(Value::Object(rec));
	}
	out
}

/// Structural equality with TS number semantics (1 == 1.0, true != 1).
pub fn same(a: &Value, b: &Value) -> bool {
	match (a, b) {
		(Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
		(Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(p, q)),
		(Value::Object(x), Value::Object(y)) => {
			let keys: std::collections::BTreeSet<&String> = x.keys().chain(y.keys()).collect();
			keys.into_iter().all(|k| same(x.get(k).unwrap_or(&Value::Null), y.get(k).unwrap_or(&Value::Null)))
		}
		_ => a == b,
	}
}

/// The first path where two values differ, for failure messages.
pub fn first_diff(a: &Value, b: &Value, path: &str) -> Option<String> {
	match (a, b) {
		(Value::Array(x), Value::Array(y)) => {
			if x.len() != y.len() {
				return Some(format!("{}: length rust {} ts {}", path, x.len(), y.len()));
			}
			x.iter().zip(y).enumerate().find_map(|(i, (p, q))| first_diff(p, q, &format!("{}[{}]", path, i)))
		}
		(Value::Object(x), Value::Object(y)) => {
			let keys: std::collections::BTreeSet<&String> = x.keys().chain(y.keys()).collect();
			keys.into_iter().find_map(|k| first_diff(x.get(k).unwrap_or(&Value::Null), y.get(k).unwrap_or(&Value::Null), &format!("{}.{}", path, k)))
		}
		_ if same(a, b) => None,
		_ => Some(format!("{}: rust {} ts {}", path, a, b)),
	}
}

/// Runs the TS side of `files` under node; None (with a notice) when node is missing.
pub fn ts_trace(files: &[&str]) -> Option<Value> {
	let mut cmd = Command::new("node");
	cmd.arg(ts_dir().join("dev_trace.mjs"));
	for f in files {
		cmd.arg(ts_dir().join(f));
	}
	let out = match cmd.output() {
		Ok(o) => o,
		Err(e) => {
			eprintln!("node not available ({}), skipping the TypeScript comparison", e);
			return None;
		}
	};
	assert!(out.status.success(), "dev_trace.mjs failed:\n{}", String::from_utf8_lossy(&out.stderr));
	Some(serde_json::from_slice(&out.stdout).expect("dev_trace.mjs output"))
}

/// Loads the scenario files, runs each scenario on the Rust device from `make` and on the TS
/// device, and fails on the first record that differs. Returns (scenarios, records) compared.
pub fn check(files: &[&str], make: fn(&Value) -> Box<dyn Device>, call: CallFn) -> (usize, usize) {
	let Some(ts) = ts_trace(files) else { return (0, 0) };
	let mut scenarios = 0;
	let mut records = 0;
	let mut failures = Vec::new();
	for f in files {
		let list: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(ts_dir().join(f)).unwrap()).unwrap();
		for sc in &list {
			let name = sc["name"].as_str().unwrap();
			let mut h = Harness::new(make(sc));
			let rust = run(&mut h, sc["ops"].as_array().unwrap(), call);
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
	}
	assert!(failures.is_empty(), "{} scenario(s) differ from TypeScript:\n{}", failures.len(), failures.join("\n"));
	(scenarios, records)
}
