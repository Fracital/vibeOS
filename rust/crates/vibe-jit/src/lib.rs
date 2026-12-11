//! vibe-jit: a Cranelift block compiler for the vibeOS x86 runtime (docs/VIBENATIVE_ROADMAP.md,
//! "Native JIT"). Guest basic blocks go from iced-x86 decoding straight to Cranelift IR and
//! host x86_64 machine code, with no wasm step in between.
//!
//! Design:
//! - [`JitState`] is a `#[repr(C)]` record the compiled code reads and writes through one
//!   pointer: general registers, RIP, RFLAGS, a lazy-flags record, segment bases and limits,
//!   an instruction budget and the guest memory interface.
//! - Inside a block the guest registers live in Cranelift variables (loaded at entry, stored
//!   at every exit), so the register allocator maps them to host registers.
//! - Flags are lazy. An arithmetic instruction records (op, width, a, b, result, aux) at
//!   compile time; a Jcc, SETcc, CMOVcc, ADC, SBB or PUSHF computes only the flags it reads
//!   (a CMP followed by a Jcc becomes one host compare). At a block exit the record is stored
//!   in [`LazyFlags`], and the next block materializes it only if it reads flags before
//!   writing them.
//! - Blocks link directly: every exit with a static target owns a slot holding the
//!   successor's code pointer, and the exit tail-calls it (Cranelift `return_call_indirect`
//!   under the `tail` calling convention) while the budget lasts. An empty slot, an indirect
//!   target or an exhausted budget returns to the dispatcher in [`Jit::run`], which compiles
//!   the successor and fills the waiting slots. A Jcc or JMP back to the block's own start
//!   becomes a loop inside the compiled function, so registers stay in host registers
//!   across iterations.
//! - Faults are precise: every memory access and limit check can leave through a side exit
//!   that stores the state as it was before the faulting instruction. Instructions the
//!   compiler does not handle end the block before them; a block that would start with one
//!   reports [`Exit::Unsupported`] so the caller can run its interpreter for one step.

mod compile;

pub use compile::supports;

use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

use cranelift_codegen::ir::{types, AbiParam, InstBuilder, Signature};
use cranelift_codegen::isa::{CallConv, OwnedTargetIsa};
use cranelift_codegen::settings::{self, Configurable};
use cranelift_frontend::{FunctionBuilder, FunctionBuilderContext};
use cranelift_jit::{JITBuilder, JITModule};
use cranelift_module::{Linkage, Module};

pub const ES: usize = 0;
pub const CS: usize = 1;
pub const SS: usize = 2;
pub const DS: usize = 3;
pub const FS: usize = 4;
pub const GS: usize = 5;

pub const CF: u64 = 0x0001;
pub const PF: u64 = 0x0004;
pub const AF: u64 = 0x0010;
pub const ZF: u64 = 0x0040;
pub const SF: u64 = 0x0080;
pub const DF: u64 = 0x0400;
pub const OF: u64 = 0x0800;
pub const ARITH: u64 = CF | PF | AF | ZF | SF | OF;

/// Lazy flag operations recorded in [`LazyFlags::op`].
pub mod lazy_op {
	pub const NONE: u32 = 0;
	pub const ADD: u32 = 1;
	pub const ADC: u32 = 2;
	pub const SUB: u32 = 3;
	pub const SBB: u32 = 4;
	pub const LOGIC: u32 = 5;
	/// INC and DEC keep CF; `aux` holds the CF from before them.
	pub const INC: u32 = 6;
	pub const DEC: u32 = 7;
}

/// Guest memory read: copy `len` bytes at linear `addr` to `buf`. Returns 0, or nonzero for
/// a page fault (nothing may be written to `buf` then).
pub type BusRead = unsafe extern "C" fn(ctx: *mut c_void, addr: u64, buf: *mut u8, len: u32) -> u32;
/// Guest memory write: all `len` bytes or none (a page fault returns nonzero and must leave
/// memory untouched, so faults stay precise).
pub type BusWrite = unsafe extern "C" fn(ctx: *mut c_void, addr: u64, buf: *const u8, len: u32) -> u32;

/// The arithmetic flags of the last flag-writing instruction, not yet folded into RFLAGS.
/// Operands and result are zero-extended from `width` bits.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LazyFlags {
	pub op: u32,
	pub width: u32,
	pub a: u64,
	pub b: u64,
	pub res: u64,
	/// carry in (ADC, SBB) or the preserved CF (INC, DEC)
	pub aux: u64,
}

/// Guest CPU state as compiled code sees it. Field offsets are part of the code the JIT
/// emits, so the layout is fixed by `repr(C)`.
#[repr(C)]
#[derive(Clone, Debug)]
pub struct JitState {
	/// RAX, RCX, RDX, RBX, RSP, RBP, RSI, RDI, R8..R15.
	pub gpr: [u64; 16],
	pub rip: u64,
	/// RFLAGS; the arithmetic bits are stale while `lazy.op` is not NONE (see [`JitState::flags`]).
	pub rflags: u64,
	pub lazy: LazyFlags,
	/// ES, CS, SS, DS, FS, GS segment bases (64-bit mode uses only FS and GS).
	pub seg_base: [u64; 6],
	/// Byte-granular segment limits (ignored in 64-bit mode).
	pub seg_limit: [u32; 6],
	/// Code size: 16, 32 or 64.
	pub mode: u32,
	/// SS D/B bit: 32-bit stack pointer outside 64-bit mode.
	pub ss_big: u32,
	/// Exception vector when a block exits with a fault.
	pub fault: u32,
	pub _pad: u32,
	/// Instructions left to run; [`Jit::run`] returns once it reaches zero or below.
	pub budget: i64,
	/// Flat guest RAM for [`MemoryModel::Flat`]: linear address = offset into this buffer.
	pub mem_base: *mut u8,
	pub mem_size: u64,
	/// Callback guest memory for [`MemoryModel::Callback`].
	pub bus_ctx: *mut c_void,
	pub bus_read: Option<BusRead>,
	pub bus_write: Option<BusWrite>,
	/// Staging buffer for callback accesses and helper calls.
	pub scratch: [u64; 4],
	/// Inline cache of the indirect exit (RET, JMP/CALL r/m) that last missed; the dispatcher
	/// fills it with the target it resolves next.
	pub ic_slot: u64,
}

impl JitState {
	pub fn new(mode: u32) -> JitState {
		JitState {
			gpr: [0; 16],
			rip: 0,
			rflags: 0x202,
			lazy: LazyFlags::default(),
			seg_base: [0; 6],
			seg_limit: [u32::MAX; 6],
			mode,
			ss_big: 1,
			fault: 0,
			_pad: 0,
			budget: 0,
			mem_base: std::ptr::null_mut(),
			mem_size: 0,
			bus_ctx: std::ptr::null_mut(),
			bus_read: None,
			bus_write: None,
			scratch: [0; 4],
			ic_slot: 0,
		}
	}

	/// RFLAGS with any pending lazy flags folded in.
	pub fn flags(&self) -> u64 {
		if self.lazy.op == lazy_op::NONE {
			return self.rflags;
		}
		(self.rflags & !ARITH) | lazy_arith(&self.lazy)
	}

	/// Folds the lazy record into `rflags` (needed before an interpreter reads the state).
	pub fn materialize(&mut self) {
		self.rflags = self.flags();
		self.lazy.op = lazy_op::NONE;
	}

	/// Reads guest memory the way compiled code does (used for code fetch).
	pub(crate) fn read(&self, model: MemoryModel, addr: u64, buf: &mut [u8]) -> bool {
		match model {
			MemoryModel::Flat => {
				let end = addr.checked_add(buf.len() as u64);
				if self.mem_base.is_null() || end.is_none_or(|e| e > self.mem_size) {
					return false;
				}
				unsafe { std::ptr::copy_nonoverlapping(self.mem_base.add(addr as usize), buf.as_mut_ptr(), buf.len()) };
				true
			}
			MemoryModel::Callback => match self.bus_read {
				Some(f) => unsafe { f(self.bus_ctx, addr, buf.as_mut_ptr(), buf.len() as u32) == 0 },
				None => false,
			},
		}
	}
}

fn mask(bits: u32) -> u64 {
	if bits >= 64 { u64::MAX } else { (1u64 << bits) - 1 }
}

/// The six arithmetic flags of a lazy record; the same formulas as compile.rs emits.
pub fn lazy_arith(l: &LazyFlags) -> u64 {
	let w = l.width.clamp(8, 64);
	let m = mask(w);
	let (a, b, r, aux) = (l.a & m, l.b & m, l.res & m, l.aux & 1);
	let msb = |x: u64| (x >> (w - 1)) & 1;
	let mut f = 0;
	if r == 0 {
		f |= ZF;
	}
	if msb(r) != 0 {
		f |= SF;
	}
	if (r as u8).count_ones() % 2 == 0 {
		f |= PF;
	}
	use lazy_op::*;
	let (cf, of, af) = match l.op {
		ADD | ADC | INC => {
			let cin = if l.op == ADC { aux } else { 0 };
			let cf = if l.op == INC { aux } else { ((a as u128 + b as u128 + cin as u128) >> w) as u64 & 1 };
			(cf, msb((a ^ r) & (b ^ r)), ((a ^ b ^ r) >> 4) & 1)
		}
		SUB | SBB | DEC => {
			let bin = if l.op == SBB { aux } else { 0 };
			let cf = if l.op == DEC { aux } else { ((b as u128 + bin as u128) > a as u128) as u64 };
			(cf, msb((a ^ b) & (a ^ r)), ((a ^ b ^ r) >> 4) & 1)
		}
		_ => (0, 0, 0),
	};
	f | cf * CF | of * OF | af * AF
}

unsafe extern "C" fn helper_materialize(st: *mut JitState) {
	unsafe { (*st).materialize() };
}

/// DIV/IDIV r/m64: RDX:RAX in scratch[0..2], divisor in scratch[2]; quotient and remainder
/// come back in scratch[0..2]. Returns 0 or 1 for #DE.
unsafe extern "C" fn helper_div64(st: *mut JitState, signed: u32) -> u32 {
	let s = unsafe { &mut (*st).scratch };
	let n = ((s[1] as u128) << 64) | s[0] as u128;
	let d = s[2];
	if d == 0 {
		return 1;
	}
	if signed == 0 {
		let q = n / d as u128;
		if q > u64::MAX as u128 {
			return 1;
		}
		s[0] = q as u64;
		s[1] = (n % d as u128) as u64;
	} else {
		let sn = n as i128;
		let sd = d as i64 as i128;
		let Some(q) = sn.checked_div(sd) else { return 1 };
		if q > i64::MAX as i128 || q < i64::MIN as i128 {
			return 1;
		}
		s[0] = q as u64;
		s[1] = (sn % sd) as u64;
	}
	0
}

/// How compiled code reaches guest memory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MemoryModel {
	/// `mem_base` + linear address with one bounds check (user-mode tests, flat machines).
	Flat,
	/// `bus_read` / `bus_write` callbacks (paged or device-backed memory).
	Callback,
}

#[derive(Clone, Copy, Debug)]
pub struct Options {
	pub memory: MemoryModel,
	/// Most guest instructions per block.
	pub max_insns: usize,
	/// Decode and execute the way AMD CPUs do where vendors differ (0x66 near branches in
	/// 64-bit mode, LOOPcc prefix rules).
	pub amd: bool,
	/// Link blocks with tail calls (off: every exit returns to the dispatcher).
	pub link: bool,
	/// Compile a Jcc/JMP back to the block start as an in-function loop.
	pub loops: bool,
}

impl Default for Options {
	fn default() -> Options {
		Options { memory: MemoryModel::Flat, max_insns: 64, amd: true, link: true, loops: true }
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Exit {
	/// The budget ran out; the state is at an instruction boundary.
	Budget,
	/// A guest exception; `rip` points at the faulting instruction, nothing of it committed.
	Fault(u8),
	/// The instruction at `rip` is not compiled; run it on an interpreter and call again.
	Unsupported,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) struct Key {
	rip: u64,
	mode: u32,
	cs_base: u64,
}

impl Key {
	fn of(st: &JitState) -> Key {
		Key { rip: st.rip, mode: st.mode, cs_base: st.seg_base[CS] }
	}
}

pub(crate) type BlockFn = *const u8;
type Trampoline = unsafe extern "sysv64" fn(*mut JitState, BlockFn) -> u32;

#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
	pub blocks: u64,
	pub guest_insns: u64,
	pub linked_slots: u64,
	pub dispatches: u64,
	pub unsupported: u64,
	pub compile_ns: u64,
}

/// A block exit's link slot: the successor's code pointer once it exists, else 0. An
/// indirect exit's slot is a one-entry inline cache: `f` runs when the target equals `rip`.
#[repr(C)]
pub(crate) struct Slot {
	pub f: AtomicUsize,
	pub rip: AtomicU64,
}

impl Slot {
	pub fn new() -> Slot {
		Slot { f: AtomicUsize::new(0), rip: AtomicU64::new(u64::MAX) }
	}
}

pub struct Jit {
	isa: OwnedTargetIsa,
	module: Option<JITModule>,
	ctx: cranelift_codegen::Context,
	fctx: FunctionBuilderContext,
	opts: Options,
	trampoline: Option<Trampoline>,
	cache: HashMap<Key, BlockFn>,
	unsupported: HashSet<Key>,
	slots: Vec<Box<Slot>>,
	waiting: HashMap<Key, Vec<*const Slot>>,
	next_id: u64,
	pub stats: Stats,
}

impl Jit {
	pub fn new(opts: Options) -> Jit {
		let mut flags = settings::builder();
		flags.set("opt_level", "speed").unwrap();
		flags.set("use_colocated_libcalls", "false").unwrap();
		flags.set("is_pic", "false").unwrap();
		flags.set("preserve_frame_pointers", "true").unwrap();
		let isa = cranelift_native::builder().expect("host ISA").finish(settings::Flags::new(flags)).expect("ISA flags");
		let mut j = Jit {
			isa,
			module: None,
			ctx: cranelift_codegen::Context::new(),
			fctx: FunctionBuilderContext::new(),
			opts,
			trampoline: None,
			cache: HashMap::new(),
			unsupported: HashSet::new(),
			slots: Vec::new(),
			waiting: HashMap::new(),
			next_id: 0,
			stats: Stats::default(),
		};
		j.flush();
		j
	}

	pub fn options(&self) -> Options {
		self.opts
	}

	/// Drops every compiled block (self-modifying code, a mode or segment change).
	pub fn flush(&mut self) {
		self.cache.clear();
		self.unsupported.clear();
		self.waiting.clear();
		self.slots.clear();
		if let Some(m) = self.module.take() {
			// no code from this module runs after this point: run() never holds a pointer
			// across a flush
			unsafe { m.free_memory() };
		}
		let builder = JITBuilder::with_isa(self.isa.clone(), cranelift_module::default_libcall_names());
		self.module = Some(JITModule::new(builder));
		self.trampoline = Some(self.build_trampoline());
	}

	pub(crate) fn tail_sig(&self) -> Signature {
		let mut s = Signature::new(CallConv::Tail);
		s.params.push(AbiParam::new(types::I64));
		s.returns.push(AbiParam::new(types::I32));
		s
	}

	fn build_trampoline(&mut self) -> Trampoline {
		let module = self.module.as_mut().unwrap();
		let mut sig = Signature::new(CallConv::SystemV);
		sig.params.push(AbiParam::new(types::I64));
		sig.params.push(AbiParam::new(types::I64));
		sig.returns.push(AbiParam::new(types::I32));
		let id = module.declare_function("vibe_jit_trampoline", Linkage::Local, &sig).unwrap();
		self.ctx.func.signature = sig;
		let mut tail = Signature::new(CallConv::Tail);
		tail.params.push(AbiParam::new(types::I64));
		tail.returns.push(AbiParam::new(types::I32));
		let fe = self.isa.frontend_config();
		{
			let mut b = FunctionBuilder::new(&mut self.ctx.func, &mut self.fctx);
			let tsig = b.import_signature(tail);
			let blk = b.create_block();
			b.append_block_params_for_function_params(blk);
			b.switch_to_block(blk);
			let st = b.block_params(blk)[0];
			let f = b.block_params(blk)[1];
			let call = b.ins().call_indirect(tsig, f, &[st]);
			let r = b.inst_results(call)[0];
			b.ins().return_(&[r]);
			b.seal_all_blocks();
			b.finalize(fe);
		}
		module.define_function(id, &mut self.ctx).unwrap();
		module.clear_context(&mut self.ctx);
		module.finalize_definitions().unwrap();
		let p = module.get_finalized_function(id);
		unsafe { std::mem::transmute::<*const u8, Trampoline>(p) }
	}

	/// Compiles the block at the state's RIP (or finds it in the cache).
	fn block(&mut self, st: &JitState) -> Option<BlockFn> {
		let key = Key::of(st);
		if let Some(&f) = self.cache.get(&key) {
			return Some(f);
		}
		if self.unsupported.contains(&key) {
			return None;
		}
		let t0 = std::time::Instant::now();
		let plan = compile::plan(st, &self.opts);
		let Some(plan) = plan else {
			self.unsupported.insert(key);
			self.stats.unsupported += 1;
			return None;
		};
		let id = self.next_id;
		self.next_id += 1;
		let sig = self.tail_sig();
		let module = self.module.as_mut().unwrap();
		let fid = module.declare_function(&format!("b{id}"), Linkage::Local, &sig).unwrap();
		self.ctx.func.signature = sig;
		let mut new_slots: Vec<(Option<u64>, Box<Slot>)> = Vec::new();
		let fe = self.isa.frontend_config();
		compile::translate(&mut self.ctx.func, &mut self.fctx, fe, &plan, st, &self.opts, &mut new_slots);
		if let Err(e) = module.define_function(fid, &mut self.ctx) {
			panic!("vibe-jit: Cranelift rejected block at {:#x}: {e:?}\n{}", st.rip, self.ctx.func.display());
		}
		module.clear_context(&mut self.ctx);
		module.finalize_definitions().unwrap();
		let f = module.get_finalized_function(fid);
		self.stats.blocks += 1;
		self.stats.guest_insns += plan.insns.len() as u64;
		self.stats.compile_ns += t0.elapsed().as_nanos() as u64;
		self.cache.insert(key, f);
		if let Some(list) = self.waiting.remove(&key) {
			for s in list {
				unsafe { (*s).f.store(f as usize, Ordering::Release) };
				self.stats.linked_slots += 1;
			}
		}
		for (target, slot) in new_slots {
			let Some(target) = target else {
				self.slots.push(slot);
				continue;
			};
			let tkey = Key { rip: target, ..key };
			let p: *const Slot = &*slot;
			if let Some(&tf) = self.cache.get(&tkey) {
				slot.f.store(tf as usize, Ordering::Release);
				self.stats.linked_slots += 1;
			} else {
				self.waiting.entry(tkey).or_default().push(p);
			}
			self.slots.push(slot);
		}
		Some(f)
	}

	/// Runs compiled code from `st.rip` until the budget is spent, a fault, or an instruction
	/// the compiler does not handle. The instructions retired are the budget consumed.
	pub fn run(&mut self, st: &mut JitState) -> Exit {
		let tramp = self.trampoline.unwrap();
		// a slot left from before a flush may be gone
		st.ic_slot = 0;
		loop {
			if st.budget <= 0 {
				st.ic_slot = 0;
				return Exit::Budget;
			}
			let Some(f) = self.block(st) else {
				st.ic_slot = 0;
				return Exit::Unsupported;
			};
			if st.ic_slot != 0 {
				let s = st.ic_slot as *const Slot;
				unsafe {
					(*s).f.store(0, Ordering::Release);
					(*s).rip.store(st.rip, Ordering::Release);
					(*s).f.store(f as usize, Ordering::Release);
				}
				st.ic_slot = 0;
			}
			self.stats.dispatches += 1;
			let code = unsafe { tramp(st, f) };
			if code == 1 {
				st.ic_slot = 0;
				return Exit::Fault(st.fault as u8);
			}
		}
	}
}

impl Drop for Jit {
	fn drop(&mut self) {
		if let Some(m) = self.module.take() {
			unsafe { m.free_memory() };
		}
	}
}

#[cfg(feature = "vibe-cpu")]
mod cpu_conv {
	use super::*;

	impl JitState {
		/// Loads the user-visible state of a vibe-cpu interpreter.
		pub fn load_cpu(&mut self, c: &vibe_cpu::Cpu) {
			self.gpr = c.gpr;
			self.rip = c.rip;
			self.rflags = c.rflags;
			self.lazy = LazyFlags::default();
			self.mode = c.mode.bitness();
			for i in 0..6 {
				self.seg_base[i] = c.seg[i].base;
				self.seg_limit[i] = c.seg[i].limit;
			}
			self.ss_big = c.seg[SS].big as u32;
		}

		/// Writes registers, RIP and the materialized flags back into a vibe-cpu interpreter.
		pub fn store_cpu(&self, c: &mut vibe_cpu::Cpu) {
			c.gpr = self.gpr;
			c.rip = self.rip;
			c.rflags = self.flags();
		}
	}
}
