//! Compares an engine's states with the reference's. Flags iced-x86 marks undefined for
//! the instruction are masked; everything else the reference reports must match.

use std::collections::BTreeMap;

use iced_x86::{Decoder, DecoderOptions, Instruction, RflagsBits};
use serde::Serialize;

use crate::case::{f80_to_f64, Case, State};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
	Ok,
	/// Only x87 values differ, and they agree once rounded to f64 (TS keeps x87 in doubles).
	Precision,
	Mismatch,
	/// The engine raised #UD or reported an unimplemented instruction the reference ran.
	Unsupported,
	/// The engine threw something other than a CPU fault.
	EngineError,
	/// The reference could not run the case; nothing to compare against.
	RefError,
}

impl Status {
	pub fn name(self) -> &'static str {
		match self {
			Status::Ok => "ok",
			Status::Precision => "precision",
			Status::Mismatch => "mismatch",
			Status::Unsupported => "unsupported",
			Status::EngineError => "engine-error",
			Status::RefError => "ref-error",
		}
	}
}

#[derive(Clone, Debug, Serialize)]
pub struct Verdict {
	pub status: Status,
	/// Mismatching fields, e.g. "rax", "fl:CF", "mem", "fault", "xmm3", "st0".
	pub fields: Vec<String>,
	/// First difference, "field: ref=.. eng=..".
	pub detail: String,
}

const GPR: [&str; 16] = ["rax", "rcx", "rdx", "rbx", "rsp", "rbp", "rsi", "rdi", "r8", "r9", "r10", "r11", "r12", "r13", "r14", "r15"];
const FLAG_NAMES: [(u64, &str); 7] = [(0x1, "CF"), (0x4, "PF"), (0x10, "AF"), (0x40, "ZF"), (0x80, "SF"), (0x400, "DF"), (0x800, "OF")];

/// iced-x86 RflagsBits to EFLAGS bits.
pub fn iced_flags(f: u32) -> u64 {
	let mut m = 0;
	if f & RflagsBits::OF != 0 {
		m |= 0x800;
	}
	if f & RflagsBits::SF != 0 {
		m |= 0x80;
	}
	if f & RflagsBits::ZF != 0 {
		m |= 0x40;
	}
	if f & RflagsBits::AF != 0 {
		m |= 0x10;
	}
	if f & RflagsBits::CF != 0 {
		m |= 0x1;
	}
	if f & RflagsBits::PF != 0 {
		m |= 0x4;
	}
	if f & RflagsBits::DF != 0 {
		m |= 0x400;
	}
	m
}

/// The case's instructions in execution order of a straight run (one per step).
pub fn decode_case(c: &Case) -> Vec<Instruction> {
	let mut d = Decoder::with_ip(c.mode as u32, &c.code, c.rip, DecoderOptions::NONE);
	let mut v = Vec::new();
	while d.can_decode() && v.len() < c.n as usize {
		v.push(d.decode());
	}
	v
}

pub fn unsupported_message(m: &str) -> bool {
	let l = m.to_ascii_lowercase();
	["unimplemented", "not implemented", "unsupported", "unknown opcode", "invalid opcode", "illegal", "unhandled opcode", "not supported"].iter().any(|k| l.contains(k))
}

struct Cmp<'a> {
	c: &'a Case,
	fields: Vec<String>,
	detail: String,
	precision_only: bool,
}

impl Cmp<'_> {
	fn diff(&mut self, field: String, r: String, e: String, precision: bool) {
		if !precision {
			self.precision_only = false;
		}
		if self.detail.is_empty() {
			self.detail = format!("{field}: ref={r} eng={e}");
		}
		if !self.fields.contains(&field) {
			self.fields.push(field);
		}
	}

	fn state(&mut self, r: &State, e: &State, undef: u64, mem_r: &BTreeMap<u64, u8>, mem_e: &BTreeMap<u64, u8>) {
		let mode = self.c.mode;
		let ipm = if mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
		if r.rip & ipm != e.rip & ipm {
			self.diff("rip".into(), format!("{:x}", r.rip), format!("{:x}", e.rip), false);
		}
		let fm = 0xCD5 & !undef;
		let fd = (r.rflags ^ e.rflags) & fm;
		for (bit, name) in FLAG_NAMES {
			if fd & bit != 0 {
				self.diff(format!("fl:{name}"), format!("{:x}", r.rflags & fm), format!("{:x}", e.rflags & fm), false);
			}
		}
		let gm = if mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
		for i in 0..r.gpr.len().min(16) {
			let ev = e.gpr.get(i).copied().unwrap_or(0);
			if r.gpr[i] & gm != ev & gm {
				self.diff(GPR[i].into(), format!("{:x}", r.gpr[i] & gm), format!("{:x}", ev & gm), false);
			}
		}
		if mem_r != mem_e {
			let first = mem_r.iter().find(|(a, v)| mem_e.get(a) != Some(v)).map(|(a, _)| *a).or_else(|| mem_e.iter().find(|(a, v)| mem_r.get(a) != Some(v)).map(|(a, _)| *a)).unwrap_or(0);
			let show = |m: &BTreeMap<u64, u8>| -> String { (0..8).map(|i| m.get(&(first + i)).map(|b| format!("{b:02x}")).unwrap_or_else(|| "..".into())).collect() };
			self.diff("mem".into(), format!("{first:x}:{}", show(mem_r)), show(mem_e), false);
		}
		if r.fault != e.fault {
			self.diff("fault".into(), format!("{:?}", r.fault), format!("{:?}", e.fault), false);
		}
		if self.c.cmp.contains('v') {
			if let (Some(rv), Some(ev)) = (&r.vec, &e.vec) {
				let n = rv.len().min(ev.len()) / 32;
				for reg in 0..n {
					let (a, b) = (&rv[reg * 32..reg * 32 + 16], &ev[reg * 32..reg * 32 + 16]);
					if a != b {
						self.diff(format!("xmm{reg}"), crate::case::hex(a), crate::case::hex(b), false);
					}
					let (a, b) = (&rv[reg * 32 + 16..reg * 32 + 32], &ev[reg * 32 + 16..reg * 32 + 32]);
					if a != b {
						self.diff(format!("ymm{reg}h"), crate::case::hex(a), crate::case::hex(b), false);
					}
				}
			}
			if let (Some(a), Some(b)) = (r.mxcsr, e.mxcsr) {
				if (a ^ b) & !0x3F != 0 {
					self.diff("mxcsr".into(), format!("{a:x}"), format!("{b:x}"), false);
				}
				if (a ^ b) & 0x3F != 0 {
					self.diff("mxcsr-exc".into(), format!("{a:x}"), format!("{b:x}"), false);
				}
			}
		}
		if self.c.cmp.contains('f') {
			if let (Some(rf), Some(ef)) = (&r.fpu, &e.fpu) {
				if rf.cw != ef.cw {
					self.diff("fcw".into(), format!("{:x}", rf.cw), format!("{:x}", ef.cw), false);
				}
				// C1 doubles as the stack fault/rounding indicator; TS engines do not track it
				if (rf.sw ^ ef.sw) & 0x7FC0 & !0x0200 != 0 {
					self.diff("fsw".into(), format!("{:x}", rf.sw), format!("{:x}", ef.sw), false);
				}
				if (rf.sw ^ ef.sw) & 0x3F != 0 {
					self.diff("fsw-exc".into(), format!("{:x}", rf.sw), format!("{:x}", ef.sw), false);
				}
				if !ef.st.is_empty() {
					if rf.tw != ef.tw {
						self.diff("ftw".into(), format!("{:x}", rf.tw), format!("{:x}", ef.tw), false);
					}
					for i in 0..8.min(ef.st.len()) {
						let top = ((rf.sw >> 11) & 7) as usize;
						if rf.tw & (1 << ((top + i) & 7)) == 0 {
							continue;
						}
						if rf.st[i] != ef.st[i] {
							let (a, b) = (f80_to_f64(&rf.st[i]), f80_to_f64(&ef.st[i]));
							let close = a == b || (a.is_nan() && b.is_nan());
							self.diff(format!("st{i}"), format!("{a:e}"), format!("{b:e}"), close);
						}
					}
				}
			}
		}
		if self.c.cmp.contains('m') {
			if let (Some(a), Some(b)) = (&r.mm, &e.mm) {
				for i in 0..8 {
					if a[i] != b[i] {
						self.diff(format!("mm{i}"), format!("{:x}", a[i]), format!("{:x}", b[i]), false);
					}
				}
			}
		}
	}
}

/// Compares one engine run. `jit` engines report a single state after running into the
/// ud2 block; interpreters report one state per instruction.
pub fn compare(c: &Case, ins: &[Instruction], refs: &[State], eng: &[State], jit: bool, eng_err: Option<&str>) -> Verdict {
	let v = |status, fields: Vec<String>, detail: String| Verdict { status, fields, detail };
	if refs.is_empty() {
		return v(Status::RefError, vec![], "reference produced no state".into());
	}
	if let Some(e) = eng_err {
		let st = if unsupported_message(e) { Status::Unsupported } else { Status::EngineError };
		return v(st, vec![], e.chars().take(200).collect());
	}
	if eng.is_empty() {
		return v(Status::EngineError, vec![], "engine produced no state".into());
	}
	let undef: u64 = ins.iter().map(|i| iced_flags(i.rflags_undefined())).fold(0, |a, b| a | b);
	let ref_last = refs.last().unwrap();
	let mut cmp = Cmp { c, fields: Vec::new(), detail: String::new(), precision_only: true };

	if jit {
		let e = &eng[0];
		if let Some(m) = &e.msg {
			let st = if unsupported_message(m) { Status::Unsupported } else { Status::EngineError };
			return v(st, vec![], m.chars().take(200).collect());
		}
		if e.fault == Some(6) && e.rip == c.rip && ref_last.fault != Some(6) {
			return v(Status::Unsupported, vec!["fault".into()], format!("#UD at the first instruction, ref fault {:?}", ref_last.fault));
		}
		let mut expect = ref_last.clone();
		if expect.fault.is_none() {
			// the ud2 block after the instruction stops a JIT run
			expect.fault = Some(6);
		}
		let mut mem_r = BTreeMap::new();
		for s in refs {
			mem_r.extend(s.mem.iter().map(|(a, b)| (*a, *b)));
		}
		cmp.state(&expect, e, undef, &mem_r, &e.mem);
	} else {
		for (i, r) in refs.iter().enumerate() {
			let Some(e) = eng.get(i) else {
				cmp.diff("steps".into(), refs.len().to_string(), eng.len().to_string(), false);
				break;
			};
			if let Some(m) = &e.msg {
				let st = if unsupported_message(m) { Status::Unsupported } else { Status::EngineError };
				return v(st, vec![], m.chars().take(200).collect());
			}
			let at = ins.get(i).map(|x| x.ip()).unwrap_or(c.rip);
			if e.fault == Some(6) && r.fault != Some(6) && e.rip == at {
				return v(Status::Unsupported, vec!["fault".into()], format!("#UD, ref fault {:?}", r.fault));
			}
			cmp.state(r, e, undef, &r.mem, &e.mem);
		}
	}
	if cmp.fields.is_empty() {
		return v(Status::Ok, vec![], String::new());
	}
	let st = if cmp.precision_only { Status::Precision } else { Status::Mismatch };
	v(st, cmp.fields, cmp.detail)
}
