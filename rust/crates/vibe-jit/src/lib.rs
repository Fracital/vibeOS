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

pub mod aot;
pub mod box86_parity;
mod compile;
pub mod fastmem;
#[cfg(feature = "machine")]
pub mod machine;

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
/// Full-machine code translation: the physical address of linear `lin` for an instruction
/// fetch, or u64::MAX when the page is not executable (the caller's interpreter then raises
/// the fault).
pub type CodeXlate = unsafe extern "C" fn(ctx: *mut c_void, lin: u64) -> u64;
/// Full-machine physical read, used to fetch code once `code_xlate` has translated it.
pub type PhysRead = unsafe extern "C" fn(ctx: *mut c_void, phys: u64, buf: *mut u8, len: u32);
/// Full-machine fetch-window probe: translate linear `lin` for a fetch and ignore the result,
/// the way an interpreter fetching 15 bytes touches the next page (TLB fill, accessed bits,
/// CR2 on a miss).
pub type Probe = unsafe extern "C" fn(ctx: *mut c_void, lin: u64);
/// Segment register load callback (`ctx`, `st`, `sreg` 0..5, `sel` 16-bit).
/// Returns 0 on success, 1 on fault (without mutating guest segment state),
/// or 2 on success when 32-bit ES or DS became non-flat.
pub type SegLoad = unsafe extern "C" fn(ctx: *mut c_void, st: *mut JitState, sreg: u32, sel: u16) -> u32;
/// Segment verification callback for VERR/VERW (`ctx`, `st`, `is_write`, `sel`).
/// Returns 1 when accessible (ZF=1), 0 otherwise (ZF=0).
pub type SegVer = unsafe extern "C" fn(ctx: *mut c_void, st: *mut JitState, is_write: u32, sel: u16) -> u32;
/// Inline HRT BIOS hypercall callback for `0xFE 0x38 <id>` (`ctx`, `st`, `id`).
/// Returns 1 when handled inline (caller advances IP by 3 and reloads flags), or 0 to fall back to interpreter.
pub type HleCb = unsafe extern "C" fn(ctx: *mut c_void, st: *mut JitState, id: u8) -> u32;
/// Inline byte I/O port-out callback (`ctx`, `port`, `val`).
/// Returns 1 when handled inline, or 0 to fall back to interpreter.
pub type Out8Cb = unsafe extern "C" fn(ctx: *mut c_void, port: u16, val: u8) -> u32;
pub type In8Cb = unsafe extern "C" fn(ctx: *mut c_void, port: u16) -> u32;
/// Inline 16/32-bit I/O callbacks (`ctx`, `port`, `size` 2 or 4[, `val`]).
/// `OutNCb` returns 1 when handled inline, 0 to fall back to the interpreter.
/// `InNCb` returns `(1 << 32) | val` when handled inline, 0 to fall back to the interpreter.
pub type OutNCb = unsafe extern "C" fn(ctx: *mut c_void, port: u16, size: u8, val: u32) -> u32;
pub type InNCb = unsafe extern "C" fn(ctx: *mut c_void, port: u16, size: u8) -> u64;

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

/// Inline software TLB for `MemoryModel::Callback`: direct-mapped 4 KiB page cache of plain RAM.
pub const TLB_BITS: usize = 12;
pub const TLB_SIZE: usize = 1 << TLB_BITS;
pub const TLB_MASK: u64 = (TLB_SIZE - 1) as u64;

#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct TlbEntry {
	/// Page-aligned guest linear address (`lin & !0xFFF`), or `u64::MAX` when empty.
	/// Invariant: when valid, `(tag >> 12) & TLB_MASK == slot_index`.
	pub tag: u64,
	/// `host_page_ptr.wrapping_sub(tag)`: adding `lin` yields the direct host pointer.
	pub addend: u64,
}

impl TlbEntry {
	pub const EMPTY: TlbEntry = TlbEntry { tag: u64::MAX, addend: 0 };
}

pub static EMPTY_TLB: [TlbEntry; TLB_SIZE] = [TlbEntry::EMPTY; TLB_SIZE];

/// Inline 2-way set-associative block dispatch cache for cross-page and indirect branches in machine mode.
/// 32,768 sets x 2 ways = 65,536 entries (2.0 MiB per `TlbSlot`; 64 bytes per 2-way set).
pub const JMP_CACHE_SET_BITS: usize = 15;
pub const JMP_CACHE_WAYS: usize = 2;
pub const JMP_CACHE_SETS: usize = 1 << JMP_CACHE_SET_BITS;
pub const JMP_CACHE_SET_MASK: u64 = (JMP_CACHE_SETS - 1) as u64;
pub const JMP_CACHE_BITS: usize = JMP_CACHE_SET_BITS;
pub const JMP_CACHE_SIZE: usize = JMP_CACHE_SETS * JMP_CACHE_WAYS;
pub const JMP_CACHE_MASK: u64 = JMP_CACHE_SET_MASK;

#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct JmpEntry {
	pub rip: u64,
	pub f: u64,
	pub cs_base: u64,
	pub len: u32,
	pub epoch: u32,
}

impl JmpEntry {
	pub const EMPTY: JmpEntry = JmpEntry { rip: u64::MAX, f: 0, cs_base: 0, len: u32::MAX, epoch: 0 };
}

pub static EMPTY_JMP_CACHE: [JmpEntry; JMP_CACHE_SIZE] = [JmpEntry::EMPTY; JMP_CACHE_SIZE];

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct RasEntry {
	pub rip: u64,
	pub slot: u64,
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
	/// Minimum valid offset per segment (0 for normal segments; limit + 1 for expand-down).
	pub seg_min: [u64; 6],
	/// Byte-granular upper segment limits (ignored in 64-bit mode).
	pub seg_limit: [u32; 6],
	/// Segment selectors (read by MOV r/m,Sreg and PUSH Sreg; segment loads are not compiled).
	pub seg_sel: [u16; 6],
	/// Nonzero when an external IRQ or NMI may be pending for this vCPU; gates IF 0->1 / STI yields.
	pub irq_pending: u32,
	/// Priority class (`vector >> 4`, `0..=15`) of the highest pending LAPIC IRR vector (0 if none).
	pub irr_class: u32,
	/// Code size: 16, 32 or 64.
	pub mode: u32,
	/// SS D/B bit: 32-bit stack pointer outside 64-bit mode.
	pub ss_big: u32,
	/// Exception vector when a block exits with a fault.
	pub fault: u32,
	/// Nonzero after STI transitions IF 0->1: interrupt shadow for one instruction.
	pub inhibit: u32,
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
	pub _pad2: u64,
	/// Full-machine mode ([`Options::machine`]): code addresses are physical, see the types.
	pub code_xlate: Option<CodeXlate>,
	pub phys_read: Option<PhysRead>,
	pub probe: Option<Probe>,
	/// Segment load and verification callbacks (populated by machine executor).
	pub seg_load: Option<SegLoad>,
	pub seg_ver: Option<SegVer>,
	/// Inline HRT hypercall callback for `0xFE 0x38 <id>` traps in machine mode.
	pub hle_cb: Option<HleCb>,
	/// Inline byte I/O port-out callback (used for PIC1 EOI `out 0x20, al` in real mode).
	pub out8_cb: Option<Out8Cb>,
	pub in8_cb: Option<In8Cb>,
	pub out_n_cb: Option<OutNCb>,
	pub in_n_cb: Option<InNCb>,
	/// Physical page of the block being compiled (set by the dispatcher in machine mode).
	pub code_page: u64,
	/// System and SSE state for SWAPGS, RDTSC/RDTSCP, FSGSBASE, LDMXCSR/STMXCSR, COMI/UCOMI.
	pub kernel_gs_base: u64,
	/// TSC value corresponding to budget == 0 (tsc + icount + initial_budget).
	pub tsc_base: u64,
	pub tsc_aux: u32,
	pub cpl: u32,
	pub cr0: u64,
	pub cr2: u64,
	pub cr3: u64,
	pub cr4: u64,
	pub cr8: u64,
	pub xcr0: u64,
	pub mxcsr: u32,
	pub mxcsr_mask: u32,
	pub xmm: [u128; 16],
	/// Pointer to active 16-entry XMM storage (null defaults to `&mut self.xmm` during `Jit::run`).
	pub xmm_ptr: *mut u128,
	pub ymmh: [u128; 16],
	/// Pointer to active 16-entry YMMH storage (null defaults to `&mut self.ymmh` during `Jit::run`).
	pub ymmh_ptr: *mut u128,
	/// Bitmask of YMM registers whose upper 128 bits (`ymmh[r]`) were zeroed by 128-bit VEX or VZEROUPPER.
	pub ymm_zero_mask: u16,
	pub _pad_ymm: [u16; 3],
	/// Return address stack (RAS) for CALL/RET direct chaining across call sites and pages.
	/// Reset at every Jit::run entry so entries never outlive a page-table or SMC change.
	pub ras: [RasEntry; 16],
	pub ras_top: u32,
	/// Set by compiled MOV CR3, r64 so machine.rs flushes TLB even on a same-CR3 self-flush.
	pub cr3_dirty: u32,
	/// Inline software TLB tables for `MemoryModel::Callback` (default to `EMPTY_TLB`).
	pub tlb_r: *const TlbEntry,
	pub tlb_w: *mut TlbEntry,
	/// Direct-mapped block dispatch cache for machine mode (default to `EMPTY_JMP_CACHE`).
	pub jmp_cache: *mut JmpEntry,
	/// Active generation for `jmp_cache` (entries with `gen != jmp_gen` miss; 0 is always invalid).
	pub jmp_gen: u64,
	/// Optional 1-bit-per-4KiB-page watched-code bitmap for unpaged flat-RAM writes in machine mode.
	pub code_watch: *mut u8,
	/// Number of 4 KiB pages covered by `code_watch`.
	pub code_watch_pages: u64,
	/// Host RAM base pointer for selective `tlb_w` invalidation by physical page in `Jit::install`.
	pub ram_base: *const u8,
	/// MMX registers (`MM0..MM7`, aliasing `Fpu::st[i].m`), plus x87/MMX tag, status, control,
	/// top, written-register mask (`st[i].se = 0xFFFF`), and dirty bits for `machine.rs` sync.
	pub mmx: [u64; 8],
	pub fpu_se: [u16; 8],
	pub fpu_tag: u16,
	pub fpu_sw: u16,
	pub fpu_cw: u16,
	pub fpu_top: u8,
	pub mmx_written: u8,
	pub mmx_dirty: u8,
	pub x87_dirty: u8,
	pub fpu_loaded: u8,
	pub _pad_fpu: [u16; 2],
	/// Optional lazy x87/MMX state loader invoked from compiled code on first FPU/MMX op.
	pub fpu_sync: Option<unsafe extern "C" fn(*mut c_void)>,
	/// Optional synchronous callback invoked whenever a block range `(page, off, len)` is installed.
	pub on_code_install: Option<unsafe extern "C" fn(*mut c_void, u64, u16, u16)>,
	/// Monotonic epoch bumped on global TLB invalidations (CR0/CR4 changes, CR3 without CR4.PGE,
	/// INVPCID, LMSW, WRMSR, full flush). Kept unchanged across non-global CR3 flushes with CR4.PGE.
	pub tlb_global_epoch: u64,
	/// MSRs used by inline 64-bit SYSCALL/SYSRET.
	pub efer: u64,
	pub star: u64,
	pub lstar: u64,
	pub cstar: u64,
	pub sfmask: u64,
}

impl JitState {
	pub fn new(mode: u32) -> JitState {
		JitState {
			gpr: [0; 16],
			rip: 0,
			rflags: 0x202,
			lazy: LazyFlags::default(),
			seg_base: [0; 6],
			seg_min: [0; 6],
			seg_limit: [u32::MAX; 6],
			seg_sel: [0; 6],
			irq_pending: 1,
			irr_class: 15,
			mode,
			ss_big: 1,
			fault: 0,
			inhibit: 0,
			budget: 0,
			mem_base: std::ptr::null_mut(),
			mem_size: 0,
			bus_ctx: std::ptr::null_mut(),
			bus_read: None,
			bus_write: None,
			scratch: [0; 4],
			ic_slot: 0,
			_pad2: 0,
			code_xlate: None,
			phys_read: None,
			probe: None,
			seg_load: None,
			seg_ver: None,
			hle_cb: None,
			out8_cb: None,
			in8_cb: None,
			out_n_cb: None,
			in_n_cb: None,
			code_page: 0,
			kernel_gs_base: 0,
			tsc_base: 0,
			tsc_aux: 0,
			cpl: 3,
			cr0: 0x11,
			cr2: 0,
			cr3: 0,
			cr4: (1 << 9) | (1 << 10) | (1 << 18),
			cr8: 0,
			xcr0: 7,
			mxcsr: 0x1F80,
			mxcsr_mask: 0xFFFF,
			xmm: [0; 16],
			xmm_ptr: std::ptr::null_mut(),
			ymmh: [0; 16],
			ymmh_ptr: std::ptr::null_mut(),
			ymm_zero_mask: 0,
			_pad_ymm: [0; 3],
			ras: [RasEntry { rip: 0, slot: 0 }; 16],
			ras_top: 0,
			cr3_dirty: 0,
			tlb_r: EMPTY_TLB.as_ptr(),
			tlb_w: EMPTY_TLB.as_ptr() as *mut TlbEntry,
			jmp_cache: EMPTY_JMP_CACHE.as_ptr() as *mut JmpEntry,
			jmp_gen: 1,
			code_watch: std::ptr::null_mut(),
			code_watch_pages: 0,
			ram_base: std::ptr::null(),
			mmx: [0; 8],
			fpu_se: [0; 8],
			fpu_tag: 0xFFFF,
			fpu_sw: 0,
			fpu_cw: 0x037F,
			fpu_top: 0,
			mmx_written: 0,
			mmx_dirty: 0,
			x87_dirty: 0,
			fpu_loaded: 1,
			_pad_fpu: [0; 2],
			fpu_sync: None,
			on_code_install: None,
			tlb_global_epoch: 1,
			efer: 0,
			star: 0,
			lstar: 0,
			cstar: 0,
			sfmask: 0,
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

#[inline(always)]
unsafe fn tlb_lookup_r(st: &JitState, lin: u64) -> Option<*const u8> {
	if !st.tlb_r.is_null() {
		let vpage = lin & !0xFFF;
		let idx = ((vpage >> 12) & TLB_MASK) as usize;
		let ent = unsafe { *st.tlb_r.add(idx) };
		if ent.tag == vpage {
			return Some(lin.wrapping_add(ent.addend) as *const u8);
		}
	}
	None
}

#[inline(always)]
unsafe fn tlb_lookup_w(st: &JitState, lin: u64) -> Option<*mut u8> {
	if !st.tlb_w.is_null() {
		let vpage = lin & !0xFFF;
		let idx = ((vpage >> 12) & TLB_MASK) as usize;
		let ent = unsafe { *st.tlb_w.add(idx) };
		if ent.tag == vpage {
			return Some(lin.wrapping_add(ent.addend) as *mut u8);
		}
	}
	None
}

#[inline(always)]
fn unpaged_plain_ram(st: &JitState, lin: u64, len: usize) -> bool {
	if st.mem_base.is_null() || (st.cr0 & (1 << 31)) != 0 {
		return false;
	}
	let Some(end) = lin.checked_add(len as u64) else { return false };
	end <= 0xA0000 || (lin >= 0x10_0000 && end <= st.mem_size)
}

#[inline(always)]
unsafe fn unpaged_write_ok(st: &JitState, lin: u64, len: usize) -> bool {
	if !unpaged_plain_ram(st, lin, len) {
		return false;
	}
	if !st.code_watch.is_null() {
		let pg = lin >> 12;
		if pg >= st.code_watch_pages {
			return false;
		}
		let byte = unsafe { *st.code_watch.add((pg >> 3) as usize) };
		if (byte >> (pg & 7)) & 1 != 0 {
			return false;
		}
	}
	true
}

#[inline(always)]
unsafe fn fill_pattern_ptr(ptr: *mut u8, chunk_bytes: usize, size: u64, val: u64) {
	if size == 1 {
		unsafe { std::ptr::write_bytes(ptr, val as u8, chunk_bytes) };
		return;
	}
	if val == 0 {
		unsafe { std::ptr::write_bytes(ptr, 0, chunk_bytes) };
		return;
	}
	let splat: u64 = match size {
		2 => (val as u16 as u64).wrapping_mul(0x0001_0001_0001_0001),
		4 => (val as u32 as u64) | ((val as u32 as u64) << 32),
		_ => val,
	};
	let mut off = 0usize;
	// 32-byte (4 x u64) unrolled loop enables LLVM/x86_64 auto-vectorization to 256-bit stores.
	while off + 32 <= chunk_bytes {
		unsafe {
			let base = ptr.add(off) as *mut u64;
			std::ptr::write_unaligned(base, splat);
			std::ptr::write_unaligned(base.add(1), splat);
			std::ptr::write_unaligned(base.add(2), splat);
			std::ptr::write_unaligned(base.add(3), splat);
		}
		off += 32;
	}
	while off + 8 <= chunk_bytes {
		unsafe { std::ptr::write_unaligned(ptr.add(off) as *mut u64, splat) };
		off += 8;
	}
	match size {
		2 => {
			let v16 = val as u16;
			while off + 2 <= chunk_bytes {
				unsafe { std::ptr::write_unaligned(ptr.add(off) as *mut u16, v16) };
				off += 2;
			}
		}
		4 => {
			if off + 4 <= chunk_bytes {
				unsafe { std::ptr::write_unaligned(ptr.add(off) as *mut u32, val as u32) };
			}
		}
		_ => {}
	}
}

#[inline(always)]
fn scan_slice(slice: &[u8], size: u64, val: u64, is_repe: bool) -> Option<usize> {
	let len = slice.len();
	let ptr = slice.as_ptr();
	match size {
		1 => {
			let needle = val as u8;
			let bcast = (needle as u64).wrapping_mul(0x0101_0101_0101_0101);
			let mut i = 0usize;
			while i + 8 <= len {
				let w = unsafe { std::ptr::read_unaligned(ptr.add(i) as *const u64) };
				let x = w ^ bcast;
				if is_repe {
					if x != 0 {
						return Some(i + (x.trailing_zeros() as usize >> 3));
					}
				} else {
					let m = x.wrapping_sub(0x0101_0101_0101_0101) & !x & 0x8080_8080_8080_8080;
					if m != 0 {
						return Some(i + (m.trailing_zeros() as usize >> 3));
					}
				}
				i += 8;
			}
			while i < len {
				let b = slice[i];
				if (b != needle) == is_repe {
					return Some(i);
				}
				i += 1;
			}
			None
		}
		2 => {
			let needle = val as u16;
			let bcast = (needle as u64).wrapping_mul(0x0001_0001_0001_0001);
			let mut i = 0usize;
			while i + 8 <= len {
				let w = unsafe { std::ptr::read_unaligned(ptr.add(i) as *const u64) };
				let x = w ^ bcast;
				if is_repe {
					if x != 0 {
						return Some((i >> 1) + (x.trailing_zeros() as usize >> 4));
					}
				} else {
					let m = x.wrapping_sub(0x0001_0001_0001_0001) & !x & 0x8000_8000_8000_8000;
					if m != 0 {
						return Some((i >> 1) + (m.trailing_zeros() as usize >> 4));
					}
				}
				i += 8;
			}
			while i + 2 <= len {
				let v = unsafe { std::ptr::read_unaligned(ptr.add(i) as *const u16) };
				if (v != needle) == is_repe {
					return Some(i >> 1);
				}
				i += 2;
			}
			None
		}
		4 => {
			let needle = val as u32;
			let bcast = (needle as u64) | ((needle as u64) << 32);
			let mut i = 0usize;
			while i + 8 <= len {
				let w = unsafe { std::ptr::read_unaligned(ptr.add(i) as *const u64) };
				if is_repe {
					if w != bcast {
						return Some((i >> 2) + usize::from((w as u32) == needle));
					}
				} else {
					if (w as u32) == needle {
						return Some(i >> 2);
					}
					if ((w >> 32) as u32) == needle {
						return Some((i >> 2) + 1);
					}
				}
				i += 8;
			}
			if i + 4 <= len {
				let v = unsafe { std::ptr::read_unaligned(ptr.add(i) as *const u32) };
				if (v != needle) == is_repe {
					return Some(i >> 2);
				}
			}
			None
		}
		_ => {
			let mut i = 0usize;
			while i + 8 <= len {
				let v = unsafe { std::ptr::read_unaligned(ptr.add(i) as *const u64) };
				if (v != val) == is_repe {
					return Some(i >> 3);
				}
				i += 8;
			}
			None
		}
	}
}

#[inline(always)]
fn cmp_slices(s_slice: &[u8], d_slice: &[u8], size: u64, is_repe: bool) -> Option<usize> {
	let len = s_slice.len();
	let sp = s_slice.as_ptr();
	let dp = d_slice.as_ptr();
	let sz = size as usize;
	let shift = sz.trailing_zeros() as usize;
	if is_repe {
		let mut i = 0usize;
		while i + 8 <= len {
			let a = unsafe { std::ptr::read_unaligned(sp.add(i) as *const u64) };
			let b = unsafe { std::ptr::read_unaligned(dp.add(i) as *const u64) };
			let diff = a ^ b;
			if diff != 0 {
				return Some((i + (diff.trailing_zeros() as usize >> 3)) >> shift);
			}
			i += 8;
		}
		while i + sz <= len {
			if s_slice[i..i + sz] != d_slice[i..i + sz] {
				return Some(i >> shift);
			}
			i += sz;
		}
		return None;
	}
	match size {
		1 => {
			let mut i = 0usize;
			while i + 8 <= len {
				let a = unsafe { std::ptr::read_unaligned(sp.add(i) as *const u64) };
				let b = unsafe { std::ptr::read_unaligned(dp.add(i) as *const u64) };
				let x = a ^ b;
				let m = x.wrapping_sub(0x0101_0101_0101_0101) & !x & 0x8080_8080_8080_8080;
				if m != 0 {
					return Some(i + (m.trailing_zeros() as usize >> 3));
				}
				i += 8;
			}
			while i < len {
				if s_slice[i] == d_slice[i] {
					return Some(i);
				}
				i += 1;
			}
			None
		}
		2 => {
			let mut i = 0usize;
			while i + 8 <= len {
				let a = unsafe { std::ptr::read_unaligned(sp.add(i) as *const u64) };
				let b = unsafe { std::ptr::read_unaligned(dp.add(i) as *const u64) };
				let x = a ^ b;
				let m = x.wrapping_sub(0x0001_0001_0001_0001) & !x & 0x8000_8000_8000_8000;
				if m != 0 {
					return Some((i >> 1) + (m.trailing_zeros() as usize >> 4));
				}
				i += 8;
			}
			while i + 2 <= len {
				if s_slice[i..i + 2] == d_slice[i..i + 2] {
					return Some(i >> 1);
				}
				i += 2;
			}
			None
		}
		_ => s_slice.chunks_exact(sz).zip(d_slice.chunks_exact(sz)).position(|(a, b)| a == b),
	}
}

unsafe extern "C" fn helper_rep_stos(st: *mut JitState, di: u64, count: u64, val: u64, cfg: u32) -> u64 {
	let st = unsafe { &*st };
	let size = (cfg & 0xFF) as u64;
	let asz = (cfg >> 8) & 0xFF;
	let is64 = st.mode == 64;
	let amask = mask(asz);
	let es_base = if is64 { 0 } else { st.seg_base[ES] };
	let min_off = if is64 { 0 } else { st.seg_min[ES] };
	let max_off = if is64 { amask } else { (st.seg_limit[ES] as u64).min(amask) };
	let mut done = 0u64;
	while done < count {
		let cur_di = di.wrapping_add(done.wrapping_mul(size)) & amask;
		if cur_di < min_off || cur_di > max_off || max_off - cur_di < size - 1 {
			break;
		}
		let d_lin = if is64 {
			let top = (cur_di as i64) >> 47;
			if top != 0 && top != -1 {
				break;
			}
			cur_di
		} else {
			es_base.wrapping_add(cur_di) & 0xFFFF_FFFF
		};
		let max_page = (0x1000 - (d_lin & 0xFFF)) / size;
		let rem_off = max_off - cur_di;
		let max_seg = if rem_off == u64::MAX { u64::MAX / size } else { (rem_off + 1) / size };
		let chunk_elems = (count - done).min(max_page).min(max_seg);
		if chunk_elems == 0 {
			break;
		}
		let chunk_bytes = (chunk_elems * size) as usize;
		if let Some(bw) = st.bus_write {
			let direct = unsafe {
				if let Some(p) = tlb_lookup_w(st, d_lin) {
					Some(p)
				} else if unpaged_write_ok(st, d_lin, chunk_bytes) {
					Some(st.mem_base.add(d_lin as usize))
				} else {
					None
				}
			};
			if let Some(dst_ptr) = direct {
				unsafe { fill_pattern_ptr(dst_ptr, chunk_bytes, size, val) };
			} else {
				// Probe element 0 through bw() so physical MMIO/VGA keeps exact transaction size
				// and plain-RAM pages (including 32/64-bit kernel VAs >= 0xC000_0000) populate tlb_w.
				let pat = val.to_le_bytes();
				if unsafe { bw(st.bus_ctx, d_lin, pat.as_ptr(), size as u32) } != 0 {
					break;
				}
				if chunk_elems > 1 {
					if let Some(dst_ptr) = unsafe { tlb_lookup_w(st, d_lin) } {
						let rem_off = size as usize;
						unsafe { fill_pattern_ptr(dst_ptr.add(rem_off), chunk_bytes - rem_off, size, val) };
					} else {
						let mut ok = true;
						for i in 1..chunk_elems {
							let off = i * size;
							if unsafe { bw(st.bus_ctx, d_lin + off, pat.as_ptr(), size as u32) } != 0 {
								done += i;
								ok = false;
								break;
							}
						}
						if !ok {
							break;
						}
					}
				}
			}
		} else {
			if st.mem_base.is_null() || d_lin.checked_add(chunk_bytes as u64).is_none_or(|e| e > st.mem_size) {
				break;
			}
			unsafe { fill_pattern_ptr(st.mem_base.add(d_lin as usize), chunk_bytes, size, val) };
		}
		done += chunk_elems;
	}
	done
}

unsafe extern "C" fn helper_rep_movs(st: *mut JitState, si: u64, di: u64, count: u64, cfg: u32) -> u64 {
	let st = unsafe { &*st };
	let size = (cfg & 0xFF) as u64;
	let asz = (cfg >> 8) & 0xFF;
	let src_seg = ((cfg >> 16) & 0xFF) as usize;
	let is64 = st.mode == 64;
	let amask = mask(asz);
	let s_base = if is64 {
		if src_seg == FS || src_seg == GS { st.seg_base[src_seg] } else { 0 }
	} else {
		st.seg_base[src_seg]
	};
	let d_base = if is64 { 0 } else { st.seg_base[ES] };
	let s_min_off = if is64 { 0 } else { st.seg_min[src_seg] };
	let d_min_off = if is64 { 0 } else { st.seg_min[ES] };
	let s_max_off = if is64 { amask } else { (st.seg_limit[src_seg] as u64).min(amask) };
	let d_max_off = if is64 { amask } else { (st.seg_limit[ES] as u64).min(amask) };
	let mut done = 0u64;
	while done < count {
		let cur_si = si.wrapping_add(done.wrapping_mul(size)) & amask;
		let cur_di = di.wrapping_add(done.wrapping_mul(size)) & amask;
		if cur_si < s_min_off || cur_si > s_max_off || s_max_off - cur_si < size - 1 || cur_di < d_min_off || cur_di > d_max_off || d_max_off - cur_di < size - 1 {
			break;
		}
		let s_lin = if is64 {
			let a = s_base.wrapping_add(cur_si);
			let top = (a as i64) >> 47;
			if top != 0 && top != -1 {
				break;
			}
			a
		} else {
			s_base.wrapping_add(cur_si) & 0xFFFF_FFFF
		};
		let d_lin = if is64 {
			let a = d_base.wrapping_add(cur_di);
			let top = (a as i64) >> 47;
			if top != 0 && top != -1 {
				break;
			}
			a
		} else {
			d_base.wrapping_add(cur_di) & 0xFFFF_FFFF
		};
		let s_page = (0x1000 - (s_lin & 0xFFF)) / size;
		let d_page = (0x1000 - (d_lin & 0xFFF)) / size;
		let s_rem = s_max_off - cur_si;
		let d_rem = d_max_off - cur_di;
		let s_seg_max = if s_rem == u64::MAX { u64::MAX / size } else { (s_rem + 1) / size };
		let d_seg_max = if d_rem == u64::MAX { u64::MAX / size } else { (d_rem + 1) / size };
		let chunk_elems = (count - done).min(s_page).min(d_page).min(s_seg_max).min(d_seg_max);
		if chunk_elems == 0 {
			break;
		}
		let chunk_bytes = (chunk_elems * size) as usize;
		if d_lin > s_lin && d_lin < s_lin.wrapping_add(chunk_bytes as u64) {
			break;
		}
		if let (Some(br), Some(bw)) = (st.bus_read, st.bus_write) {
			let s_direct = unsafe {
				if let Some(p) = tlb_lookup_r(st, s_lin) {
					Some(p)
				} else if unpaged_plain_ram(st, s_lin, chunk_bytes) {
					Some(st.mem_base.add(s_lin as usize) as *const u8)
				} else {
					None
				}
			};
			let d_direct = unsafe {
				if let Some(p) = tlb_lookup_w(st, d_lin) {
					Some(p)
				} else if unpaged_write_ok(st, d_lin, chunk_bytes) {
					Some(st.mem_base.add(d_lin as usize))
				} else {
					None
				}
			};
			match (s_direct, d_direct) {
				(Some(sp), Some(dp)) => {
					unsafe { std::ptr::copy(sp, dp, chunk_bytes) };
				}
				(Some(sp), None) => {
					// Probe element 0 through a scratch buffer so aliasing RAM stays sound,
					// physical MMIO/VGA keeps exact transaction size, and plain RAM populates tlb_w.
					let mut elem = [0u8; 8];
					unsafe { std::ptr::copy_nonoverlapping(sp, elem.as_mut_ptr(), size as usize) };
					if unsafe { bw(st.bus_ctx, d_lin, elem.as_ptr(), size as u32) } != 0 {
						break;
					}
					if chunk_elems > 1 {
						if let Some(dp) = unsafe { tlb_lookup_w(st, d_lin) } {
							let rem_off = size as usize;
							unsafe { std::ptr::copy(sp.add(rem_off), dp.add(rem_off), chunk_bytes - rem_off) };
						} else {
							let mut ok = true;
							for i in 1..chunk_elems {
								let off = i * size;
								unsafe { std::ptr::copy_nonoverlapping(sp.add(off as usize), elem.as_mut_ptr(), size as usize) };
								if unsafe { bw(st.bus_ctx, d_lin + off, elem.as_ptr(), size as u32) } != 0 {
									done += i;
									ok = false;
									break;
								}
							}
							if !ok {
								break;
							}
						}
					}
				}
				(None, Some(dp)) => {
					// Probe element 0 through a scratch buffer so backward-overlapping same-page
					// s_lin/d_lin stays sound, physical MMIO/VGA keeps exact transaction size,
					// and plain-RAM pages (including 32/64-bit kernel VAs >= 0xC000_0000) populate tlb_r.
					let mut elem = [0u8; 8];
					if unsafe { br(st.bus_ctx, s_lin, elem.as_mut_ptr(), size as u32) } != 0 {
						break;
					}
					if chunk_elems > 1 {
						if let Some(sp) = unsafe { tlb_lookup_r(st, s_lin) } {
							let rem_off = size as usize;
							unsafe { std::ptr::copy(sp.add(rem_off), dp.add(rem_off), chunk_bytes - rem_off) };
							unsafe { std::ptr::copy_nonoverlapping(elem.as_ptr(), dp, size as usize) };
						} else {
							unsafe { std::ptr::copy_nonoverlapping(elem.as_ptr(), dp, size as usize) };
							let mut ok = true;
							for i in 1..chunk_elems {
								let off = i * size;
								if unsafe { br(st.bus_ctx, s_lin + off, dp.add(off as usize), size as u32) } != 0 {
									done += i;
									ok = false;
									break;
								}
							}
							if !ok {
								break;
							}
						}
					} else {
						unsafe { std::ptr::copy_nonoverlapping(elem.as_ptr(), dp, size as usize) };
					}
				}
				(None, None) => {
					// Both source and destination missed the plain-RAM TLB (MMIO/VGA or cold TLB).
					// Run the first element through br/bw so VGA Write Mode 1 latch ordering holds
					// and plain-RAM pages populate the TLB; promote the remainder to bulk copy.
					let mut elem = [0u8; 8];
					let mut ok = true;
					for i in 0..chunk_elems {
						let off = i * size;
						if unsafe { br(st.bus_ctx, s_lin + off, elem.as_mut_ptr(), size as u32) } != 0
							|| unsafe { bw(st.bus_ctx, d_lin + off, elem.as_ptr(), size as u32) } != 0
						{
							done += i;
							ok = false;
							break;
						}
						if i == 0 && chunk_elems > 1 {
							if let (Some(sp), Some(dp)) = (unsafe { tlb_lookup_r(st, s_lin) }, unsafe { tlb_lookup_w(st, d_lin) }) {
								let rem_off = size as usize;
								let rem_bytes = chunk_bytes - rem_off;
								unsafe { std::ptr::copy(sp.add(rem_off), dp.add(rem_off), rem_bytes) };
								break;
							}
						}
					}
					if !ok {
						break;
					}
				}
			}
		} else {
			if st.mem_base.is_null()
				|| s_lin.checked_add(chunk_bytes as u64).is_none_or(|e| e > st.mem_size)
				|| d_lin.checked_add(chunk_bytes as u64).is_none_or(|e| e > st.mem_size)
			{
				break;
			}
			unsafe { std::ptr::copy(st.mem_base.add(s_lin as usize), st.mem_base.add(d_lin as usize), chunk_bytes) };
		}
		done += chunk_elems;
	}
	done
}

/// Bulk forward REPE/REPNE SCASB/SCASW/SCASD/SCASQ.
/// Returns `done < count` elements that did not terminate the scan so the single-element fallback
/// executes the stopping (or final or faulting) element and produces exact architectural RFLAGS.
unsafe extern "C" fn helper_rep_scas(st: *mut JitState, di: u64, count: u64, val: u64, cfg: u32) -> u64 {
	let st = unsafe { &*st };
	let size = (cfg & 0xFF) as u64;
	let asz = (cfg >> 8) & 0xFF;
	let is_repe = ((cfg >> 16) & 1) != 0;
	let is64 = st.mode == 64;
	let amask = mask(asz);
	let es_base = if is64 { 0 } else { st.seg_base[ES] };
	let min_off = if is64 { 0 } else { st.seg_min[ES] };
	let max_off = if is64 { amask } else { (st.seg_limit[ES] as u64).min(amask) };
	let mut done = 0u64;
	while done < count {
		let cur_di = di.wrapping_add(done.wrapping_mul(size)) & amask;
		if cur_di < min_off || cur_di > max_off || max_off - cur_di < size - 1 {
			return done.saturating_sub(1);
		}
		let d_lin = if is64 {
			let top = (cur_di as i64) >> 47;
			if top != 0 && top != -1 {
				return done.saturating_sub(1);
			}
			cur_di
		} else {
			es_base.wrapping_add(cur_di) & 0xFFFF_FFFF
		};
		let max_page = (0x1000 - (d_lin & 0xFFF)) / size;
		let rem_off = max_off - cur_di;
		let max_seg = if rem_off == u64::MAX { u64::MAX / size } else { (rem_off + 1) / size };
		let chunk_elems = (count - done).min(max_page).min(max_seg);
		if chunk_elems == 0 {
			return done.saturating_sub(1);
		}
		let chunk_bytes = (chunk_elems * size) as usize;
		let slice: &[u8] = if let Some(br) = st.bus_read {
			let direct = unsafe {
				if let Some(p) = tlb_lookup_r(st, d_lin) {
					Some(p)
				} else if unpaged_plain_ram(st, d_lin, chunk_bytes) {
					Some(st.mem_base.add(d_lin as usize) as *const u8)
				} else {
					None
				}
			};
			if let Some(p) = direct {
				unsafe { std::slice::from_raw_parts(p, chunk_bytes) }
			} else {
				// Probe element 0 via br() so plain RAM >= 0xC000_0000 populates tlb_r for bulk scan.
				let mut elem = [0u8; 8];
				if unsafe { br(st.bus_ctx, d_lin, elem.as_mut_ptr(), size as u32) } != 0 {
					return done.saturating_sub(1);
				}
				if let Some(p) = unsafe { tlb_lookup_r(st, d_lin) } {
					unsafe { std::slice::from_raw_parts(p, chunk_bytes) }
				} else if scan_slice(&elem[..size as usize], size, val, is_repe).is_some() {
					return done;
				} else if chunk_elems > 1 {
					done += 1;
					continue;
				} else {
					return done.saturating_sub(1);
				}
			}
		} else {
			if st.mem_base.is_null() || d_lin.checked_add(chunk_bytes as u64).is_none_or(|e| e > st.mem_size) {
				return done.saturating_sub(1);
			}
			unsafe { std::slice::from_raw_parts(st.mem_base.add(d_lin as usize), chunk_bytes) }
		};
		if let Some(k) = scan_slice(slice, size, val, is_repe) {
			return done + k as u64;
		}
		done += chunk_elems;
	}
	// All `count` elements did not stop: leave the last element for the fallback to set exact RFLAGS.
	done.saturating_sub(1)
}

/// Bulk forward REPE/REPNE CMPSB/CMPSW/CMPSD/CMPSQ.
/// Returns `done < count` elements that did not terminate the compare so the single-element
/// fallback executes the stopping (or final or faulting) element and produces exact RFLAGS.
unsafe extern "C" fn helper_rep_cmps(st: *mut JitState, si: u64, di: u64, count: u64, cfg: u32) -> u64 {
	let st = unsafe { &*st };
	let size = (cfg & 0xFF) as u64;
	let asz = (cfg >> 8) & 0xFF;
	let src_seg = ((cfg >> 16) & 0xFF) as usize;
	let is_repe = ((cfg >> 24) & 1) != 0;
	let is64 = st.mode == 64;
	let amask = mask(asz);
	let s_base = if is64 {
		if src_seg == FS || src_seg == GS { st.seg_base[src_seg] } else { 0 }
	} else {
		st.seg_base[src_seg]
	};
	let d_base = if is64 { 0 } else { st.seg_base[ES] };
	let s_min_off = if is64 { 0 } else { st.seg_min[src_seg] };
	let d_min_off = if is64 { 0 } else { st.seg_min[ES] };
	let s_max_off = if is64 { amask } else { (st.seg_limit[src_seg] as u64).min(amask) };
	let d_max_off = if is64 { amask } else { (st.seg_limit[ES] as u64).min(amask) };
	let mut done = 0u64;
	while done < count {
		let cur_si = si.wrapping_add(done.wrapping_mul(size)) & amask;
		let cur_di = di.wrapping_add(done.wrapping_mul(size)) & amask;
		if cur_si < s_min_off || cur_si > s_max_off || s_max_off - cur_si < size - 1 || cur_di < d_min_off || cur_di > d_max_off || d_max_off - cur_di < size - 1 {
			return done.saturating_sub(1);
		}
		let s_lin = if is64 {
			let a = s_base.wrapping_add(cur_si);
			let top = (a as i64) >> 47;
			if top != 0 && top != -1 {
				return done.saturating_sub(1);
			}
			a
		} else {
			s_base.wrapping_add(cur_si) & 0xFFFF_FFFF
		};
		let d_lin = if is64 {
			let a = d_base.wrapping_add(cur_di);
			let top = (a as i64) >> 47;
			if top != 0 && top != -1 {
				return done.saturating_sub(1);
			}
			a
		} else {
			d_base.wrapping_add(cur_di) & 0xFFFF_FFFF
		};
		let s_page = (0x1000 - (s_lin & 0xFFF)) / size;
		let d_page = (0x1000 - (d_lin & 0xFFF)) / size;
		let s_rem = s_max_off - cur_si;
		let d_rem = d_max_off - cur_di;
		let s_seg_max = if s_rem == u64::MAX { u64::MAX / size } else { (s_rem + 1) / size };
		let d_seg_max = if d_rem == u64::MAX { u64::MAX / size } else { (d_rem + 1) / size };
		let chunk_elems = (count - done).min(s_page).min(d_page).min(s_seg_max).min(d_seg_max);
		if chunk_elems == 0 {
			return done.saturating_sub(1);
		}
		let chunk_bytes = (chunk_elems * size) as usize;
		let (s_slice, d_slice): (&[u8], &[u8]) = if let Some(br) = st.bus_read {
			let s_ptr = unsafe {
				if let Some(p) = tlb_lookup_r(st, s_lin) {
					p
				} else if unpaged_plain_ram(st, s_lin, chunk_bytes) {
					st.mem_base.add(s_lin as usize) as *const u8
				} else {
					let mut elem = [0u8; 8];
					if br(st.bus_ctx, s_lin, elem.as_mut_ptr(), size as u32) != 0 {
						return done.saturating_sub(1);
					}
					if let Some(p) = tlb_lookup_r(st, s_lin) {
						p
					} else {
						return done.saturating_sub(1);
					}
				}
			};
			let d_ptr = unsafe {
				if let Some(p) = tlb_lookup_r(st, d_lin) {
					p
				} else if unpaged_plain_ram(st, d_lin, chunk_bytes) {
					st.mem_base.add(d_lin as usize) as *const u8
				} else {
					let mut elem = [0u8; 8];
					if br(st.bus_ctx, d_lin, elem.as_mut_ptr(), size as u32) != 0 {
						return done.saturating_sub(1);
					}
					if let Some(p) = tlb_lookup_r(st, d_lin) {
						p
					} else {
						return done.saturating_sub(1);
					}
				}
			};
			unsafe { (std::slice::from_raw_parts(s_ptr, chunk_bytes), std::slice::from_raw_parts(d_ptr, chunk_bytes)) }
		} else {
			if st.mem_base.is_null()
				|| s_lin.checked_add(chunk_bytes as u64).is_none_or(|e| e > st.mem_size)
				|| d_lin.checked_add(chunk_bytes as u64).is_none_or(|e| e > st.mem_size)
			{
				return done.saturating_sub(1);
			}
			unsafe {
				(
					std::slice::from_raw_parts(st.mem_base.add(s_lin as usize), chunk_bytes),
					std::slice::from_raw_parts(st.mem_base.add(d_lin as usize), chunk_bytes),
				)
			}
		};
		if let Some(k) = cmp_slices(s_slice, d_slice, size, is_repe) {
			return done + k as u64;
		}
		done += chunk_elems;
	}
	done.saturating_sub(1)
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

unsafe extern "C" fn helper_crc32(mut crc: u32, src: u64, n: u32) -> u32 {
	for i in 0..n {
		crc ^= ((src >> (i * 8)) & 0xFF) as u32;
		for _ in 0..8 {
			crc = (crc >> 1) ^ (0x82F6_3B78 & (crc & 1).wrapping_neg());
		}
	}
	crc
}

unsafe extern "C" fn helper_pdep_pext(src: u64, msk: u64, is_pext: u32) -> u64 {
	let mut r = 0u64;
	let mut k = 0u32;
	let mut m = msk;
	while m != 0 {
		let i = m.trailing_zeros();
		if is_pext == 0 {
			r |= ((src >> k) & 1) << i;
		} else {
			r |= ((src >> i) & 1) << k;
		}
		m &= m - 1;
		k += 1;
	}
	r
}

/// COMISS/UCOMISS/COMISD/UCOMISD: `kind` bit 0 = single (f32) vs double (f64), bit 1 = quiet (UCOMI).
/// Returns ZF/PF/CF bits (0..=0x45), or `(1 << 63) | vector` when an unmasked MXCSR exception fires.
unsafe extern "C" fn helper_comi(st: *mut JitState, a: u64, b: u64, kind: u32) -> u64 {
	let st = unsafe { &mut *st };
	let single = kind & 1 != 0;
	let quiet = kind & 2 != 0;
	let daz = st.mxcsr & 0x40 != 0;
	let mut fl = 0u32;
	let res = if single {
		let mut ua = a as u32;
		let mut ub = b as u32;
		let is_sub = |u: u32| (u & 0x7F80_0000) == 0 && (u & 0x007F_FFFF) != 0;
		let is_nan = |u: u32| (u & 0x7F80_0000) == 0x7F80_0000 && (u & 0x007F_FFFF) != 0;
		let is_snan = |u: u32| is_nan(u) && (u & 0x0040_0000) == 0;
		let mut da = false;
		let mut db = false;
		if is_sub(ua) {
			if daz { ua &= 0x8000_0000; } else { da = true; }
		}
		if is_sub(ub) {
			if daz { ub &= 0x8000_0000; } else { db = true; }
		}
		if is_nan(ua) || is_nan(ub) {
			if !quiet || is_snan(ua) || is_snan(ub) {
				fl |= 1;
			}
			0x45u64
		} else {
			if da || db {
				fl |= 2;
			}
			let fa = f32::from_bits(ua);
			let fb = f32::from_bits(ub);
			if fa < fb { 1 } else if fa == fb { 0x40 } else { 0 }
		}
	} else {
		let mut ua = a;
		let mut ub = b;
		let is_sub = |u: u64| (u & 0x7FF0_0000_0000_0000) == 0 && (u & 0x000F_FFFF_FFFF_FFFF) != 0;
		let is_nan = |u: u64| (u & 0x7FF0_0000_0000_0000) == 0x7FF0_0000_0000_0000 && (u & 0x000F_FFFF_FFFF_FFFF) != 0;
		let is_snan = |u: u64| is_nan(u) && (u & 0x0008_0000_0000_0000) == 0;
		let mut da = false;
		let mut db = false;
		if is_sub(ua) {
			if daz { ua &= 0x8000_0000_0000_0000; } else { da = true; }
		}
		if is_sub(ub) {
			if daz { ub &= 0x8000_0000_0000_0000; } else { db = true; }
		}
		if is_nan(ua) || is_nan(ub) {
			if !quiet || is_snan(ua) || is_snan(ub) {
				fl |= 1;
			}
			0x45u64
		} else {
			if da || db {
				fl |= 2;
			}
			let fa = f64::from_bits(ua);
			let fb = f64::from_bits(ub);
			if fa < fb { 1 } else if fa == fb { 0x40 } else { 0 }
		}
	};
	st.mxcsr |= fl;
	let masks = (st.mxcsr >> 7) & 0x3F;
	if fl & !masks & 0x3F != 0 {
		let vec = if st.cr4 & (1 << 10) != 0 { 19u64 } else { 6u64 };
		return (1u64 << 63) | vec;
	}
	res
}

const fn aes_gmul(mut a: u8, mut b: u8) -> u8 {
	let mut p = 0u8;
	while b != 0 {
		if b & 1 != 0 {
			p ^= a;
		}
		let hi = a & 0x80;
		a <<= 1;
		if hi != 0 {
			a ^= 0x1B;
		}
		b >>= 1;
	}
	p
}

const fn aes_sboxes() -> ([u8; 256], [u8; 256]) {
	let mut s = [0u8; 256];
	let mut inv = [0u8; 256];
	let mut i = 0usize;
	while i < 256 {
		let x = i as u8;
		let mut r = 1u8;
		let mut k = 0;
		while k < 254 {
			r = aes_gmul(r, x);
			k += 1;
		}
		if x == 0 {
			r = 0;
		}
		let v = r ^ r.rotate_left(1) ^ r.rotate_left(2) ^ r.rotate_left(3) ^ r.rotate_left(4) ^ 0x63;
		s[i] = v;
		inv[v as usize] = x;
		i += 1;
	}
	(s, inv)
}

const AES_BOXES: ([u8; 256], [u8; 256]) = aes_sboxes();
const AES_SBOX: [u8; 256] = AES_BOXES.0;
const AES_INV_SBOX: [u8; 256] = AES_BOXES.1;

fn aes_shift_rows(s: [u8; 16], inv: bool) -> [u8; 16] {
	let mut o = [0u8; 16];
	for c in 0..4 {
		for r in 0..4 {
			let src = if inv { (c + 4 - r) % 4 } else { (c + r) % 4 };
			o[r + 4 * c] = s[r + 4 * src];
		}
	}
	o
}

fn aes_mix(s: [u8; 16], inv: bool) -> [u8; 16] {
	let m: [u8; 4] = if inv { [14, 11, 13, 9] } else { [2, 3, 1, 1] };
	let mut o = [0u8; 16];
	for c in 0..4 {
		for r in 0..4 {
			let mut v = 0u8;
			for k in 0..4 {
				v ^= aes_gmul(s[((r + k) % 4) + 4 * c], m[k]);
			}
			o[r + 4 * c] = v;
		}
	}
	o
}

fn aes_sub_word(x: u32) -> u32 {
	u32::from_le_bytes(x.to_le_bytes().map(|b| AES_SBOX[b as usize]))
}

/// AES-NI, PCLMULQDQ, and SHA-NI (SHA-256) helper: `op_imm = op | (imm << 8)`.
/// `src2_idx < 0` reads `b` from `st.scratch[0..2]`; otherwise from `xmm[src2_idx]`.
unsafe extern "C" fn helper_crypto(st: *mut JitState, op_imm: u32, dst_idx: u32, src1_idx: u32, src2_idx: i32) {
	let st = unsafe { &mut *st };
	let xmm = unsafe { std::slice::from_raw_parts_mut(st.xmm_ptr, 16) };
	let a = xmm[src1_idx as usize];
	let b = if src2_idx < 0 {
		(st.scratch[0] as u128) | ((st.scratch[1] as u128) << 64)
	} else {
		xmm[src2_idx as usize]
	};
	let op = op_imm & 0xFF;
	let imm = (op_imm >> 8) as u8;
	let out = match op {
		compile::CRYPTO_AESENC | compile::CRYPTO_AESENCLAST => {
			let mut s = aes_shift_rows(a.to_le_bytes(), false).map(|v| AES_SBOX[v as usize]);
			if op == compile::CRYPTO_AESENC {
				s = aes_mix(s, false);
			}
			u128::from_le_bytes(s) ^ b
		}
		compile::CRYPTO_AESDEC | compile::CRYPTO_AESDECLAST => {
			let mut s = aes_shift_rows(a.to_le_bytes(), true).map(|v| AES_INV_SBOX[v as usize]);
			if op == compile::CRYPTO_AESDEC {
				s = aes_mix(s, true);
			}
			u128::from_le_bytes(s) ^ b
		}
		compile::CRYPTO_AESIMC => u128::from_le_bytes(aes_mix(b.to_le_bytes(), true)),
		compile::CRYPTO_AESKEYGENASSIST => {
			let x1 = aes_sub_word((b >> 32) as u32);
			let x3 = aes_sub_word((b >> 96) as u32);
			let rcon = imm as u32;
			(x1 as u128) | ((x1.rotate_right(8) ^ rcon) as u128) << 32 | (x3 as u128) << 64 | ((x3.rotate_right(8) ^ rcon) as u128) << 96
		}
		compile::CRYPTO_SHA256RNDS2 => {
			let k = xmm[0];
			let d = |v: u128, i: u32| (v >> (32 * i)) as u32;
			let ch = |e: u32, f: u32, g: u32| (e & f) ^ (!e & g);
			let maj = |x: u32, y: u32, z: u32| (x & y) ^ (x & z) ^ (y & z);
			let s0 = |x: u32| x.rotate_right(2) ^ x.rotate_right(13) ^ x.rotate_right(22);
			let s1 = |e: u32| e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
			let (mut ra, mut rb, mut rc, mut rd) = (d(b, 3), d(b, 2), d(a, 3), d(a, 2));
			let (mut re, mut rf, mut rg, mut rh) = (d(b, 1), d(b, 0), d(a, 1), d(a, 0));
			for wk in [d(k, 0), d(k, 1)] {
				let t = ch(re, rf, rg).wrapping_add(s1(re)).wrapping_add(wk).wrapping_add(rh);
				let na = t.wrapping_add(maj(ra, rb, rc)).wrapping_add(s0(ra));
				let ne = t.wrapping_add(rd);
				(rh, rg, rf, re) = (rg, rf, re, ne);
				(rd, rc, rb, ra) = (rc, rb, ra, na);
			}
			(ra as u128) << 96 | (rb as u128) << 64 | (re as u128) << 32 | rf as u128
		}
		compile::CRYPTO_SHA256MSG1 => {
			let d = |v: u128, i: u32| (v >> (32 * i)) as u32;
			let s = |w: u32| w.rotate_right(7) ^ w.rotate_right(18) ^ (w >> 3);
			(d(a, 3).wrapping_add(s(d(b, 0))) as u128) << 96
				| (d(a, 2).wrapping_add(s(d(a, 3))) as u128) << 64
				| (d(a, 1).wrapping_add(s(d(a, 2))) as u128) << 32
				| d(a, 0).wrapping_add(s(d(a, 1))) as u128
		}
		compile::CRYPTO_SHA256MSG2 => {
			let d = |v: u128, i: u32| (v >> (32 * i)) as u32;
			let s = |w: u32| w.rotate_right(17) ^ w.rotate_right(19) ^ (w >> 10);
			let w16 = d(a, 0).wrapping_add(s(d(b, 2)));
			let w17 = d(a, 1).wrapping_add(s(d(b, 3)));
			let w18 = d(a, 2).wrapping_add(s(w16));
			let w19 = d(a, 3).wrapping_add(s(w17));
			(w19 as u128) << 96 | (w18 as u128) << 64 | (w17 as u128) << 32 | w16 as u128
		}
		_ => {
			let x = if imm & 1 != 0 { (a >> 64) as u64 } else { a as u64 };
			let y = if imm & 0x10 != 0 { (b >> 64) as u64 } else { b as u64 };
			let mut r = 0u128;
			for i in 0..64 {
				if y >> i & 1 != 0 {
					r ^= (x as u128) << i;
				}
			}
			r
		}
	};
	xmm[dst_idx as usize] = out;
}

/// SSE4.2/AVX string compare helper (`PCMPESTRI/M`, `PCMPISTRI/M`, `VPCMP*`).
/// `cfg`: `imm8 | (explicit << 8) | (wide << 9) | (mask_out << 10)`.
/// `src2_idx < 0` reads `b` from `st.scratch[0..2]`; otherwise from `xmm[src2_idx]`.
/// For `*i` forms, writes the resulting index to `st.scratch[2]`. Returns RFLAGS bits (`0x08D5`).
unsafe extern "C" fn helper_pcmpstr(st: *mut JitState, cfg: u32, src1_idx: u32, src2_idx: i32, la_reg: u64, lb_reg: u64) -> u64 {
	let st = unsafe { &mut *st };
	let xmm = unsafe { std::slice::from_raw_parts_mut(st.xmm_ptr, 16) };
	let a = xmm[src1_idx as usize];
	let b = if src2_idx < 0 {
		(st.scratch[0] as u128) | ((st.scratch[1] as u128) << 64)
	} else {
		xmm[src2_idx as usize]
	};
	let imm = (cfg & 0xFF) as u8;
	let explicit = (cfg >> 8) & 1 != 0;
	let wide = (cfg >> 9) & 1 != 0;
	let mask_out = (cfg >> 10) & 1 != 0;
	let words = imm & 1 != 0;
	let signed = imm & 2 != 0;
	let n = if words { 8usize } else { 16usize };
	let el = |v: u128, i: usize| -> i64 {
		if words {
			let x = (v >> (i * 16)) as u16;
			if signed { x as i16 as i64 } else { x as i64 }
		} else {
			let x = (v >> (i * 8)) as u8;
			if signed { x as i8 as i64 } else { x as i64 }
		}
	};
	let len = |v: u64| -> usize {
		let s = if wide { v as i64 } else { v as u32 as i32 as i64 };
		(s.unsigned_abs() as usize).min(n)
	};
	let implicit = |v: u128| (0..n).find(|&i| el(v, i) == 0).unwrap_or(n);
	let la = if explicit { len(la_reg) } else { implicit(a) };
	let lb = if explicit { len(lb_reg) } else { implicit(b) };
	let mut r1 = 0u32;
	match (imm >> 2) & 3 {
		0 => {
			for j in 0..lb {
				if (0..la).any(|i| el(a, i) == el(b, j)) {
					r1 |= 1 << j;
				}
			}
		}
		1 => {
			for j in 0..lb {
				let bj = el(b, j);
				if (0..la / 2).any(|k| el(a, 2 * k) <= bj && bj <= el(a, 2 * k + 1)) {
					r1 |= 1 << j;
				}
			}
		}
		2 => {
			for i in 0..n {
				let (va, vb) = (i < la, i < lb);
				let eq = match (va, vb) {
					(false, false) => true,
					(true, true) => el(a, i) == el(b, i),
					_ => false,
				};
				if eq {
					r1 |= 1 << i;
				}
			}
		}
		_ => {
			for j in 0..n {
				let ok = (0..n - j).all(|k| {
					if k >= la {
						true
					} else if j + k >= lb {
						false
					} else {
						el(a, k) == el(b, j + k)
					}
				});
				if ok {
					r1 |= 1 << j;
				}
			}
		}
	}
	let all = (1u32 << n) - 1;
	let res = match (imm >> 4) & 3 {
		1 => !r1 & all,
		3 => (r1 ^ ((1u32 << lb) - 1)) & all,
		_ => r1,
	};
	let mut fl = 0u64;
	if res != 0 {
		fl |= 1;
	}
	if lb < n {
		fl |= 0x40;
	}
	if la < n {
		fl |= 0x80;
	}
	if res & 1 != 0 {
		fl |= 0x800;
	}
	if mask_out {
		let v = if imm & 0x40 != 0 {
			let w = 16 / n;
			let mut r = 0u128;
			for i in 0..n {
				if res & (1 << i) != 0 {
					let mask = if w == 1 { 0xFFu128 } else { 0xFFFFu128 };
					r |= mask << (i * w * 8);
				}
			}
			r
		} else {
			res as u128
		};
		xmm[0] = v;
	} else {
		let idx = if res == 0 {
			n as u64
		} else if imm & 0x40 != 0 {
			31 - res.leading_zeros() as u64
		} else {
			res.trailing_zeros() as u64
		};
		st.scratch[2] = idx;
	}
	fl
}

mod x87_rt {
	use std::cmp::Ordering;

	const RN: u8 = 0;
	const RD: u8 = 1;
	const RU: u8 = 2;
	const RZ: u8 = 3;

	const IE: u8 = 0x01;
	const DE: u8 = 0x02;
	const ZE: u8 = 0x04;
	const OE: u8 = 0x08;
	const UE: u8 = 0x10;
	const PE: u8 = 0x20;

	const C0: u16 = 0x0100;
	const C1: u16 = 0x0200;
	const C2: u16 = 0x0400;
	const C3: u16 = 0x4000;
	const SF: u16 = 0x0040;
	const ES: u16 = 0x0080;
	const BUSY: u16 = 0x8000;

	#[derive(Clone, Copy, PartialEq, Eq)]
	enum Kind {
		Zero,
		Fin,
		Inf,
		NaN,
	}

	#[derive(Clone, Copy)]
	struct Unp {
		sign: bool,
		kind: Kind,
		exp: i32,
		mant: u64,
	}

	impl Unp {
		const fn zero(sign: bool) -> Unp {
			Unp { sign, kind: Kind::Zero, exp: 0, mant: 0 }
		}
		const fn inf(sign: bool) -> Unp {
			Unp { sign, kind: Kind::Inf, exp: 0, mant: 0 }
		}
		fn is_nan(&self) -> bool {
			self.kind == Kind::NaN
		}
		fn is_snan(&self) -> bool {
			self.kind == Kind::NaN && self.mant & (1 << 62) == 0
		}
		fn quiet(mut self) -> Unp {
			self.mant |= 1 << 62;
			self
		}
		fn neg(mut self) -> Unp {
			self.sign = !self.sign;
			self
		}
		const fn indefinite() -> Unp {
			Unp { sign: true, kind: Kind::NaN, exp: 0, mant: 1 << 62 }
		}
	}

	#[derive(Clone, Copy)]
	struct Raw {
		sign: bool,
		exp: i32,
		mant: u128,
	}

	impl Raw {
		fn from_unp(u: &Unp) -> Raw {
			Raw { sign: u.sign, exp: u.exp, mant: (u.mant as u128) << 64 }
		}
		fn norm(sign: bool, z: u128, e126: i32) -> Raw {
			let p = 127 - z.leading_zeros() as i32;
			Raw { sign, exp: e126 + p - 126, mant: z << (127 - p) }
		}
	}

	#[derive(Clone, Copy)]
	struct Fmt {
		prec: u32,
		emin: i32,
		emax: i32,
		bias: i32,
	}

	const F32: Fmt = Fmt { prec: 24, emin: -126, emax: 127, bias: 127 };
	const F64: Fmt = Fmt { prec: 53, emin: -1022, emax: 1023, bias: 1023 };
	const F80: Fmt = Fmt { prec: 64, emin: -16382, emax: 16383, bias: 16383 };

	impl Fmt {
		fn x87(pc: u16) -> Fmt {
			let prec = match pc & 3 {
				0 => 24,
				2 => 53,
				_ => 64,
			};
			Fmt { prec, ..F80 }
		}
	}

	fn shr_sticky(x: u128, n: u32) -> u128 {
		if n == 0 {
			x
		} else if n >= 128 {
			(x != 0) as u128
		} else {
			(x >> n) | ((x << (128 - n)) != 0) as u128
		}
	}

	fn round_up(s: u64, rest: u128, sign: bool, rc: u8) -> bool {
		match rc {
			RN => rest > (1u128 << 127) || (rest == (1u128 << 127) && s & 1 != 0),
			RD => rest != 0 && sign,
			RU => rest != 0 && !sign,
			_ => false,
		}
	}

	#[derive(Clone, Copy)]
	struct Rounded {
		sign: bool,
		kind: Kind,
		exp: i32,
		sig: u64,
		prec: u32,
		flags: u8,
		tiny: bool,
		up: bool,
	}

	impl Rounded {
		fn special(u: Unp) -> Rounded {
			Rounded { sign: u.sign, kind: u.kind, exp: 0, sig: 0, prec: 64, flags: 0, tiny: false, up: false }
		}
	}

	fn round(r: Raw, f: Fmt, rc: u8) -> Rounded {
		let prec = f.prec;
		let mut mant = r.mant;
		let mut e = r.exp;
		let mut tiny = false;
		if e < f.emin {
			tiny = true;
			if e == f.emin - 1 {
				let s = (mant >> (128 - prec)) as u64;
				let ones = u64::MAX >> (64 - prec);
				if s == ones && round_up(s, mant << prec, r.sign, rc) {
					tiny = false;
				}
			}
			mant = shr_sticky(mant, (f.emin - e) as u32);
			e = f.emin;
		}
		let s = if prec == 64 { (mant >> 64) as u64 } else { (mant >> (128 - prec)) as u64 };
		let rest = mant << prec;
		let inexact = rest != 0;
		let up = round_up(s, rest, r.sign, rc);
		let mut sig = s as u128 + up as u128;
		if sig == 1u128 << prec {
			sig >>= 1;
			e += 1;
		}
		let mut flags = if inexact { PE } else { 0 };
		if tiny && inexact {
			flags |= UE;
		}
		if e > f.emax {
			let to_inf = rc == RN || (rc == RU && !r.sign) || (rc == RD && r.sign);
			let (kind, sig) = if to_inf { (Kind::Inf, 0) } else { (Kind::Fin, (1u128 << prec) - 1) };
			return Rounded { sign: r.sign, kind, exp: f.emax, sig: sig as u64, prec, flags: OE | PE, tiny: false, up: to_inf };
		}
		let kind = if sig == 0 { Kind::Zero } else { Kind::Fin };
		Rounded { sign: r.sign, kind, exp: e, sig: sig as u64, prec, flags, tiny, up }
	}

	fn unpack32(b: u32) -> (Unp, bool) {
		let sign = b >> 31 != 0;
		let e = ((b >> 23) & 0xFF) as i32;
		let frac = (b & 0x7F_FFFF) as u64;
		match e {
			0 if frac == 0 => (Unp::zero(sign), false),
			0 => {
				let m = frac << 40;
				let lz = m.leading_zeros() as i32;
				(Unp { sign, kind: Kind::Fin, exp: -126 - lz, mant: m << lz }, true)
			}
			0xFF if frac == 0 => (Unp::inf(sign), false),
			0xFF => (Unp { sign, kind: Kind::NaN, exp: 0, mant: frac << 40 }, false),
			_ => (Unp { sign, kind: Kind::Fin, exp: e - 127, mant: (1 << 63) | (frac << 40) }, false),
		}
	}

	fn unpack64(b: u64) -> (Unp, bool) {
		let sign = b >> 63 != 0;
		let e = ((b >> 52) & 0x7FF) as i32;
		let frac = b & 0x000F_FFFF_FFFF_FFFF;
		match e {
			0 if frac == 0 => (Unp::zero(sign), false),
			0 => {
				let m = frac << 11;
				let lz = m.leading_zeros() as i32;
				(Unp { sign, kind: Kind::Fin, exp: -1022 - lz, mant: m << lz }, true)
			}
			0x7FF if frac == 0 => (Unp::inf(sign), false),
			0x7FF => (Unp { sign, kind: Kind::NaN, exp: 0, mant: frac << 11 }, false),
			_ => (Unp { sign, kind: Kind::Fin, exp: e - 1023, mant: (1 << 63) | (frac << 11) }, false),
		}
	}

	fn unpack80(m: u64, se: u16) -> (Unp, bool, bool) {
		let sign = se & 0x8000 != 0;
		let e = (se & 0x7FFF) as i32;
		let int = m >> 63 != 0;
		match e {
			0 if m == 0 => (Unp::zero(sign), false, false),
			0 => {
				let lz = m.leading_zeros() as i32;
				(Unp { sign, kind: Kind::Fin, exp: -16382 - lz, mant: m << lz }, true, false)
			}
			0x7FFF if !int => (Unp::indefinite(), false, true),
			0x7FFF if m << 1 == 0 => (Unp::inf(sign), false, false),
			0x7FFF => (Unp { sign, kind: Kind::NaN, exp: 0, mant: m & 0x7FFF_FFFF_FFFF_FFFF }, false, false),
			_ if !int => (Unp::indefinite(), false, true),
			_ => (Unp { sign, kind: Kind::Fin, exp: e - 16383, mant: m }, false, false),
		}
	}

	fn pack_bits(r: &Rounded, f: Fmt) -> (u64, u64) {
		match r.kind {
			Kind::Fin if r.sig >> (r.prec - 1) != 0 => ((r.exp + f.bias) as u64, r.sig),
			Kind::Fin => (0, r.sig),
			_ => (0, 0),
		}
	}

	fn pack32(r: &Rounded) -> u32 {
		let s = (r.sign as u32) << 31;
		match r.kind {
			Kind::Inf => s | 0x7F80_0000,
			Kind::NaN => s | 0x7FC0_0000,
			Kind::Zero => s,
			Kind::Fin => {
				let (e, sig) = pack_bits(r, F32);
				s | ((e as u32) << 23) | (sig as u32 & 0x7F_FFFF)
			}
		}
	}

	fn pack64(r: &Rounded) -> u64 {
		let s = (r.sign as u64) << 63;
		match r.kind {
			Kind::Inf => s | 0x7FF0_0000_0000_0000,
			Kind::NaN => s | 0x7FF8_0000_0000_0000,
			Kind::Zero => s,
			Kind::Fin => {
				let (e, sig) = pack_bits(r, F64);
				s | (e << 52) | (sig & 0x000F_FFFF_FFFF_FFFF)
			}
		}
	}

	fn pack80(r: &Rounded) -> (u64, u16) {
		let s = (r.sign as u16) << 15;
		match r.kind {
			Kind::Inf => (1 << 63, s | 0x7FFF),
			Kind::NaN => (0xC000_0000_0000_0000, s | 0x7FFF),
			Kind::Zero => (0, s),
			Kind::Fin => {
				let (e, sig) = pack_bits(r, F80);
				(sig << (64 - r.prec), s | e as u16)
			}
		}
	}

	fn nan32(u: &Unp) -> u32 {
		((u.sign as u32) << 31) | 0x7F80_0000 | (u.mant >> 40) as u32
	}

	fn nan64(u: &Unp) -> u64 {
		((u.sign as u64) << 63) | 0x7FF0_0000_0000_0000 | (u.mant >> 11)
	}

	fn nan80(u: &Unp) -> (u64, u16) {
		((1 << 63) | u.mant, ((u.sign as u16) << 15) | 0x7FFF)
	}

	fn exact80(u: &Unp) -> (u64, u16) {
		match u.kind {
			Kind::NaN => nan80(u),
			Kind::Fin => {
				let r = round(Raw::from_unp(u), F80, RN);
				pack80(&r)
			}
			_ => pack80(&Rounded::special(*u)),
		}
	}

	enum Out {
		Invalid,
		Exact(Unp),
		DivZero(bool),
		Raw(Raw),
	}

	fn add_raw(a: &Unp, b: &Unp) -> Option<Raw> {
		let (a, b) = if a.exp >= b.exp { (a, b) } else { (b, a) };
		let x = (a.mant as u128) << 63;
		let d = (a.exp - b.exp) as u32;
		let y = shr_sticky((b.mant as u128) << 63, d);
		let (sign, z) = if a.sign == b.sign {
			(a.sign, x + y)
		} else if x >= y {
			(a.sign, x - y)
		} else {
			(b.sign, y - x)
		};
		if z == 0 {
			return None;
		}
		Some(Raw::norm(sign, z, a.exp))
	}

	fn fadd(a: Unp, b: Unp, rc: u8) -> Out {
		use Kind::*;
		match (a.kind, b.kind) {
			(Inf, Inf) => {
				if a.sign == b.sign {
					Out::Exact(a)
				} else {
					Out::Invalid
				}
			}
			(Inf, _) => Out::Exact(a),
			(_, Inf) => Out::Exact(b),
			(Zero, Zero) => Out::Exact(Unp::zero(if a.sign == b.sign { a.sign } else { rc == RD })),
			(Zero, _) => Out::Raw(Raw::from_unp(&b)),
			(_, Zero) => Out::Raw(Raw::from_unp(&a)),
			_ => match add_raw(&a, &b) {
				Some(r) => Out::Raw(r),
				None => Out::Exact(Unp::zero(rc == RD)),
			},
		}
	}

	fn fsub(a: Unp, b: Unp, rc: u8) -> Out {
		fadd(a, b.neg(), rc)
	}

	fn fmul(a: Unp, b: Unp) -> Out {
		use Kind::*;
		let sign = a.sign ^ b.sign;
		match (a.kind, b.kind) {
			(Inf, Zero) | (Zero, Inf) => Out::Invalid,
			(Inf, _) | (_, Inf) => Out::Exact(Unp::inf(sign)),
			(Zero, _) | (_, Zero) => Out::Exact(Unp::zero(sign)),
			_ => {
				let z = a.mant as u128 * b.mant as u128;
				Out::Raw(Raw::norm(sign, z, a.exp + b.exp))
			}
		}
	}

	fn fdiv(a: Unp, b: Unp) -> Out {
		use Kind::*;
		let sign = a.sign ^ b.sign;
		match (a.kind, b.kind) {
			(Inf, Inf) | (Zero, Zero) => Out::Invalid,
			(Inf, _) => Out::Exact(Unp::inf(sign)),
			(_, Inf) | (Zero, _) => Out::Exact(Unp::zero(sign)),
			(_, Zero) => Out::DivZero(sign),
			_ => {
				let (ma, mb) = (a.mant as u128, b.mant as u128);
				let n = ma << 64;
				let (q1, r1) = (n / mb, n % mb);
				let n2 = r1 << 62;
				let (q2, r2) = (n2 / mb, n2 % mb);
				let z = (q1 << 62) | q2 | (r2 != 0) as u128;
				Out::Raw(Raw::norm(sign, z, a.exp - b.exp))
			}
		}
	}

	fn fsqrt(a: Unp) -> Out {
		match a.kind {
			Kind::Zero => Out::Exact(a),
			_ if a.sign => Out::Invalid,
			Kind::Inf => Out::Exact(a),
			_ => {
				let mut k = a.exp - 63;
				let mut m2 = a.mant as u128;
				if k & 1 != 0 {
					m2 <<= 1;
					k -= 1;
				}
				let bit = |i: i32| -> u128 { if i >= 70 && i - 70 < 66 { (m2 >> (i - 70)) & 1 } else { 0 } };
				let (mut q, mut rem) = (0u128, 0u128);
				for j in 0..68 {
					let hi = 135 - 2 * j;
					rem = (rem << 2) | (bit(hi) << 1) | bit(hi - 1);
					let t = (q << 2) | 1;
					if rem >= t {
						rem -= t;
						q = (q << 1) | 1;
					} else {
						q <<= 1;
					}
				}
				let p = 127 - q.leading_zeros() as i32;
				let mant = (q << (127 - p)) | (rem != 0) as u128;
				Out::Raw(Raw { sign: false, exp: p - 35 + k / 2, mant })
			}
		}
	}

	fn round_int(u: Unp, rc: u8) -> (Unp, bool) {
		if u.kind != Kind::Fin || u.exp >= 63 {
			return (u, false);
		}
		let (m, inexact) = to_int(&u, rc);
		(from_u64(m as u64, u.sign), inexact)
	}

	fn to_f64(u: &Unp) -> f64 {
		match u.kind {
			Kind::Zero => if u.sign { -0.0 } else { 0.0 },
			Kind::Inf => if u.sign { f64::NEG_INFINITY } else { f64::INFINITY },
			Kind::NaN => f64::from_bits(nan64(u)),
			Kind::Fin => f64::from_bits(pack64(&round(Raw::from_unp(u), F64, RN))),
		}
	}

	fn from_host(v: f64) -> Reg {
		Reg::from_unp(&unpack64(v.to_bits()).0)
	}

	fn fcompare(a: &Unp, b: &Unp) -> Ordering {
		use Kind::*;
		let key = |u: &Unp| -> (i8, i32, u64) {
			match u.kind {
				Zero => (0, 0, 0),
				Inf => (2, 0, 0),
				_ => (1, u.exp, u.mant),
			}
		};
		if a.kind == Zero && b.kind == Zero {
			return Ordering::Equal;
		}
		let (sa, sb) = (a.sign && a.kind != Zero, b.sign && b.kind != Zero);
		match (sa, sb) {
			(false, true) => Ordering::Greater,
			(true, false) => Ordering::Less,
			(false, false) => key(a).cmp(&key(b)),
			(true, true) => key(b).cmp(&key(a)),
		}
	}

	fn from_u64(v: u64, sign: bool) -> Unp {
		if v == 0 {
			return Unp::zero(sign);
		}
		let lz = v.leading_zeros() as i32;
		Unp { sign, kind: Kind::Fin, exp: 63 - lz, mant: v << lz }
	}

	fn int_unp(v: i64) -> Unp {
		from_u64(v.unsigned_abs(), v < 0)
	}

	fn to_int(u: &Unp, rc: u8) -> (u128, bool) {
		if u.kind != Kind::Fin {
			return (0, false);
		}
		if u.exp >= 64 {
			return (1 << 65, false);
		}
		let x = (u.mant as u128) << 64;
		let sh = 127 - u.exp;
		let (ip, rest) = if sh > 128 {
			(0u128, 1u128)
		} else if sh == 128 {
			(0, x)
		} else {
			(x >> sh, x << (128 - sh as u32))
		};
		let up = round_up(ip as u64, rest, u.sign, rc);
		(ip + up as u128, rest != 0)
	}

	fn to_i64(u: &Unp, rc: u8, bits: u32) -> (Option<i64>, bool) {
		match u.kind {
			Kind::Zero => (Some(0), false),
			Kind::Fin => {
				let (m, inexact) = to_int(u, rc);
				let lim = 1u128 << (bits - 1);
				if (!u.sign && m >= lim) || (u.sign && m > lim) {
					return (None, false);
				}
				let v = if u.sign { (m as i128).wrapping_neg() } else { m as i128 };
				(Some(v as i64), inexact)
			}
			_ => (None, false),
		}
	}

	#[derive(Clone, Copy)]
	struct Reg {
		m: u64,
		se: u16,
	}

	const INDEFINITE: Reg = Reg { m: 0xC000_0000_0000_0000, se: 0xFFFF };

	impl Reg {
		fn unpack(&self) -> (Unp, bool, bool) {
			unpack80(self.m, self.se)
		}
		fn from_unp(u: &Unp) -> Reg {
			let (m, se) = exact80(u);
			Reg { m, se }
		}
		fn class(&self) -> u16 {
			let e = self.se & 0x7FFF;
			if e == 0 && self.m == 0 {
				1
			} else if e == 0 || e == 0x7FFF || self.m >> 63 == 0 {
				2
			} else {
				0
			}
		}
	}

	struct Fpu {
		m: [u64; 8],
		se: [u16; 8],
		tag: u16,
		sw: u16,
		cw: u16,
		top: u8,
	}

	impl Fpu {
		fn from_state(st: &super::JitState) -> Self {
			Self { m: st.mmx, se: st.fpu_se, tag: st.fpu_tag, sw: st.fpu_sw, cw: st.fpu_cw, top: st.fpu_top }
		}
		fn write_back(&self, st: &mut super::JitState) {
			st.mmx = self.m;
			st.fpu_se = self.se;
			st.fpu_tag = self.tag;
			st.fpu_sw = self.sw;
			st.fpu_top = self.top;
			st.x87_dirty = 1;
		}
		fn phys(&self, i: usize) -> usize {
			(self.top as usize + i) & 7
		}
		fn tag_of(&self, p: usize) -> u16 {
			(self.tag >> (2 * p)) & 3
		}
		fn set_tag(&mut self, p: usize, t: u16) {
			self.tag = (self.tag & !(3 << (2 * p))) | ((t & 3) << (2 * p));
		}
		fn empty(&self, i: usize) -> bool {
			self.tag_of(self.phys(i)) == 3
		}
		fn get(&self, i: usize) -> Reg {
			let p = self.phys(i);
			Reg { m: self.m[p], se: self.se[p] }
		}
		fn set(&mut self, i: usize, r: Reg) {
			let p = self.phys(i);
			self.m[p] = r.m;
			self.se[p] = r.se;
			self.set_tag(p, r.class());
		}
		fn push(&mut self, r: Reg) {
			self.top = self.top.wrapping_sub(1) & 7;
			self.set(0, r);
		}
		fn pop(&mut self) {
			let p = self.phys(0);
			self.set_tag(p, 3);
			self.top = (self.top + 1) & 7;
		}
		fn rc(&self) -> u8 {
			((self.cw >> 10) & 3) as u8
		}
		fn fmt(&self) -> Fmt {
			Fmt::x87((self.cw >> 8) & 3)
		}
		fn unmasked(&self, f: u8) -> bool {
			f & !(self.cw as u8) & 0x3F != 0
		}
		fn update_es(&mut self) {
			if self.sw & 0x3F & !(self.cw & 0x3F) != 0 {
				self.sw |= ES | BUSY;
			} else {
				self.sw &= !(ES | BUSY);
			}
		}
		fn raise(&mut self, f: u8) {
			self.sw |= f as u16 & 0x7F;
			self.update_es();
		}
		fn set_c1(&mut self, on: bool) {
			self.sw = (self.sw & !C1) | if on { C1 } else { 0 };
		}
		fn set_cc(&mut self, c3: bool, c2: bool, c1: bool, c0: bool) {
			self.sw &= !(C3 | C2 | C1 | C0);
			self.sw |= if c3 { C3 } else { 0 } | if c2 { C2 } else { 0 } | if c1 { C1 } else { 0 } | if c0 { C0 } else { 0 };
		}
		fn underflow(&mut self) -> bool {
			self.set_c1(false);
			self.raise(IE | SF as u8);
			self.cw & 1 != 0
		}
		fn overflow(&mut self) -> bool {
			self.set_c1(true);
			self.raise(IE | SF as u8);
			self.cw & 1 != 0
		}
		fn finish(&self, o: Out) -> (Reg, u8, bool) {
			match o {
				Out::Invalid => (INDEFINITE, IE, false),
				Out::DivZero(s) => (Reg::from_unp(&Unp::inf(s)), ZE, false),
				Out::Exact(u) => (Reg::from_unp(&u), 0, false),
				Out::Raw(r) => self.round_to(r, self.fmt()),
			}
		}
		fn round_to(&self, r: Raw, fmt: Fmt) -> (Reg, u8, bool) {
			let q = round(r, fmt, self.rc());
			let mut flags = q.flags;
			if q.tiny && self.cw & UE as u16 == 0 {
				flags |= UE;
			}
			let (m, se) = pack80(&q);
			(Reg { m, se }, flags, q.up)
		}
		fn commit(&mut self, flags: u8, up: bool) -> bool {
			self.set_c1(up);
			self.raise(flags);
			!self.unmasked(flags & (IE | ZE | DE))
		}
	}

	type Opnd = (Unp, bool, bool);

	fn pick_nan(a: &Unp, b: &Unp) -> Unp {
		let r = match (a.is_nan(), b.is_nan()) {
			(true, true) => {
				if a.is_snan() && !b.is_snan() {
					*b
				} else if b.is_snan() && !a.is_snan() {
					*a
				} else if b.mant > a.mant {
					*b
				} else {
					*a
				}
			}
			(true, false) => *a,
			_ => *b,
		};
		r.quiet()
	}

	fn binop(f: &mut Fpu, op: u32, a: Opnd, b: Opnd) -> Option<Reg> {
		let (r, flags, up) = if a.2 || b.2 {
			(INDEFINITE, IE, false)
		} else if a.0.is_nan() || b.0.is_nan() {
			let fl = if a.0.is_snan() || b.0.is_snan() { IE } else { 0 };
			(Reg::from_unp(&pick_nan(&a.0, &b.0)), fl, false)
		} else {
			let den = if a.1 || b.1 { DE } else { 0 };
			let (x, y) = if op == 2 || op == 5 { (b.0, a.0) } else { (a.0, b.0) };
			let rc = f.rc();
			let o = match op {
				0 => fadd(x, y, rc),
				1 | 2 => fsub(x, y, rc),
				3 => fmul(x, y),
				_ => fdiv(x, y),
			};
			let (r, fl, up) = f.finish(o);
			(r, fl | den, up)
		};
		if f.commit(flags, up) { Some(r) } else { None }
	}

	fn compare(a: &Opnd, b: &Opnd, quiet: bool) -> (Option<Ordering>, u8) {
		if a.2 || b.2 {
			return (None, IE);
		}
		if a.0.is_nan() || b.0.is_nan() {
			let inv = !quiet || a.0.is_snan() || b.0.is_snan();
			return (None, if inv { IE } else { 0 });
		}
		let den = if a.1 || b.1 { DE } else { 0 };
		(Some(fcompare(&a.0, &b.0)), den)
	}

	fn mem_fp_opnd(fmt: u32, v: u64) -> Opnd {
		match fmt {
			0 => {
				let (u, d) = unpack32(v as u32);
				(u, d, false)
			}
			1 => {
				let (u, d) = unpack64(v);
				(u, d, false)
			}
			2 => (int_unp(v as i16 as i64), false, false),
			_ => (int_unp(v as i32 as i64), false, false),
		}
	}

	pub unsafe extern "C" fn helper(st: *mut super::JitState, op: u32, arg0: u64, arg1: u64) -> u64 {
		let st = unsafe { &mut *st };
		let mut f = Fpu::from_state(st);
		let kind = op & 0xF;
		let subop = (op >> 4) & 0xF;
		let reg0 = ((op >> 8) & 0xF) as usize;
		let reg1 = ((op >> 12) & 0xF) as usize;
		let pop = (op >> 16) & 1 != 0;
		let has_mem = (op >> 17) & 1 != 0;
		let quiet = (op >> 18) & 1 != 0;
		let trunc = (op >> 19) & 1 != 0;
		let mem_fmt = (op >> 20) & 3;
		match kind {
			crate::compile::X87_FLD_MEM => {
				if subop == 2 {
					let r = Reg { m: arg0, se: arg1 as u16 };
					if !f.empty(7) && !f.overflow() {
						f.write_back(st);
						return 0;
					}
					let v = if f.empty(7) { r } else { INDEFINITE };
					let den = r.se & 0x7FFF == 0 && r.m != 0;
					f.raise(if den { DE } else { 0 });
					f.push(v);
					f.set_c1(false);
				} else {
					let (mut u, den, _) = mem_fp_opnd(subop, arg0);
					if !f.empty(7) {
						if f.overflow() {
							f.push(INDEFINITE);
						}
						f.write_back(st);
						return 0;
					}
					let mut flags = if den { DE } else { 0 };
					if u.is_snan() {
						flags |= IE;
						u = u.quiet();
					}
					if f.commit(flags, false) {
						f.push(Reg::from_unp(&u));
						f.set_c1(false);
					}
				}
				f.write_back(st);
				0
			}
			crate::compile::X87_FILD => {
				if !f.empty(7) {
					if f.overflow() {
						f.push(INDEFINITE);
					}
					f.write_back(st);
					return 0;
				}
				let iv = match subop {
					0 => arg0 as i16 as i64,
					1 => arg0 as i32 as i64,
					_ => arg0 as i64,
				};
				let u = int_unp(iv);
				if f.commit(0, false) {
					f.push(Reg::from_unp(&u));
					f.set_c1(false);
				}
				f.write_back(st);
				0
			}
			crate::compile::X87_FLD_REG_SLOW => {
				if f.empty(reg0) {
					if f.underflow() {
						f.push(INDEFINITE);
					}
				} else if !f.empty(7) && f.overflow() {
					f.push(INDEFINITE);
				}
				f.write_back(st);
				0
			}
			crate::compile::X87_FST_MEM => {
				let empty = f.empty(0);
				let (u, _den, bad) = f.get(0).unpack();
				let rc = f.rc();
				let mut flags = 0u8;
				let mut up = false;
				if subop == 2 {
					let r = if empty { INDEFINITE } else { f.get(0) };
					if empty {
						flags = IE | SF as u8;
					}
					st.scratch[0] = r.m;
					st.scratch[1] = r.se as u64;
				} else {
					let single = subop == 0;
					let (fmt, ind) = if single { (F32, 0xFFC0_0000u64) } else { (F64, 0xFFF8_0000_0000_0000u64) };
					let bits = if empty || bad {
						flags = IE | if empty { SF as u8 } else { 0 };
						ind
					} else {
						match u.kind {
							Kind::NaN => {
								if u.is_snan() {
									flags = IE;
								}
								let q = u.quiet();
								if single { nan32(&q) as u64 } else { nan64(&q) }
							}
							Kind::Fin => {
								let q = round(Raw::from_unp(&u), fmt, rc);
								flags = q.flags;
								if q.tiny && f.cw & UE as u16 == 0 {
									flags |= UE;
								}
								up = q.up;
								if single { pack32(&q) as u64 } else { pack64(&q) }
							}
							_ => {
								let q = Rounded::special(u);
								if single { pack32(&q) as u64 } else { pack64(&q) }
							}
						}
					};
					st.scratch[0] = bits;
				}
				let unmasked_invalid = flags & IE != 0 && f.cw & 1 == 0;
				f.commit(flags & !(SF as u8), up);
				if flags & SF as u8 != 0 {
					f.sw |= SF;
					f.set_c1(false);
				}
				if !unmasked_invalid && pop {
					f.pop();
				}
				(f.sw as u64) | ((f.tag as u64) << 16) | ((f.top as u64) << 32) | ((unmasked_invalid as u64) << 40)
			}
			crate::compile::X87_FIST_MEM => {
				let empty = f.empty(0);
				let (u, _den, bad) = f.get(0).unpack();
				let rc = if trunc { RZ } else { f.rc() };
				let bits = match subop {
					0 => 16u32,
					1 => 32u32,
					_ => 64u32,
				};
				let mut flags = 0u8;
				let mut up = false;
				let v = if empty || bad {
					flags = IE | if empty { SF as u8 } else { 0 };
					None
				} else {
					let (v, inexact) = to_i64(&u, rc, bits);
					if v.is_none() {
						flags = IE;
					} else if inexact {
						flags = PE;
						let back = int_unp(v.unwrap());
						up = fcompare(&back, &u) == if u.sign { Ordering::Less } else { Ordering::Greater };
					}
					v
				};
				let out = v.unwrap_or(i64::MIN >> (64 - bits)) as u64;
				st.scratch[0] = out;
				let unmasked_invalid = flags & IE != 0 && f.cw & 1 == 0;
				f.commit(flags & !(SF as u8), up);
				if flags & SF as u8 != 0 {
					f.sw |= SF;
					f.set_c1(false);
				}
				if !unmasked_invalid && pop {
					f.pop();
				}
				(f.sw as u64) | ((f.tag as u64) << 16) | ((f.top as u64) << 32) | ((unmasked_invalid as u64) << 40)
			}
			crate::compile::X87_FST_REG_SLOW => {
				if f.underflow() {
					f.set(reg0, INDEFINITE);
					if pop {
						f.pop();
					}
				}
				f.write_back(st);
				0
			}
			crate::compile::X87_BINOP => {
				let empty = f.empty(reg0) || (!has_mem && f.empty(reg1));
				if empty {
					if f.underflow() {
						f.set(reg0, INDEFINITE);
						if pop {
							f.pop();
						}
					}
					f.write_back(st);
					return 0;
				}
				let a = f.get(reg0).unpack();
				let b = if has_mem { mem_fp_opnd(mem_fmt, arg0) } else { f.get(reg1).unpack() };
				if let Some(r) = binop(&mut f, subop, a, b) {
					f.set(reg0, r);
					if pop {
						f.pop();
					}
				}
				f.write_back(st);
				0
			}
			crate::compile::X87_COM => {
				let empty = f.empty(0) || (!has_mem && f.empty(reg0));
				if empty {
					if f.underflow() {
						f.set_cc(true, true, false, true);
						for _ in 0..subop {
							f.pop();
						}
					}
					f.write_back(st);
					return 0;
				}
				let a = f.get(0).unpack();
				let b = if has_mem { mem_fp_opnd(mem_fmt, arg0) } else { f.get(reg0).unpack() };
				let (ord, flags) = compare(&a, &b, quiet);
				f.raise(flags);
				if f.unmasked(flags & (IE | DE)) {
					f.write_back(st);
					return 0;
				}
				let (c3, c2, c0) = match ord {
					None => (true, true, true),
					Some(Ordering::Greater) => (false, false, false),
					Some(Ordering::Less) => (false, false, true),
					Some(Ordering::Equal) => (true, false, false),
				};
				f.set_cc(c3, c2, false, c0);
				for _ in 0..subop {
					f.pop();
				}
				f.write_back(st);
				0
			}
			crate::compile::X87_COMI => {
				let ord = if f.empty(0) || f.empty(reg0) {
					if !f.underflow() {
						f.write_back(st);
						return u64::MAX;
					}
					None
				} else {
					let (ord, flags) = compare(&f.get(0).unpack(), &f.get(reg0).unpack(), quiet);
					f.raise(flags);
					if f.unmasked(flags & (IE | DE)) {
						f.write_back(st);
						return u64::MAX;
					}
					ord
				};
				f.set_c1(false);
				if pop {
					f.pop();
				}
				f.write_back(st);
				match ord {
					None => 0x45,
					Some(Ordering::Less) => 0x01,
					Some(Ordering::Equal) => 0x40,
					Some(Ordering::Greater) => 0,
				}
			}
			crate::compile::X87_CONST_OVERFLOW => {
				if subop == 0 {
					if f.overflow() {
						f.push(INDEFINITE);
					}
				} else {
					let (t, e, near_up) = match subop {
						1 => (0xD49A_784B_CD1B_8AFE, 0x4000, false),
						2 => (0xB8AA_3B29_5C17_F0BB, 0x3FFF, true),
						3 => (0xC90F_DAA2_2168_C234, 0x4000, true),
						4 => (0x9A20_9A84_FBCF_F798, 0x3FFD, true),
						_ => (0xB172_17F7_D1CF_79AB, 0x3FFE, true),
					};
					if !f.empty(7) && !f.overflow() {
						f.write_back(st);
						return 0;
					}
					let up = match f.rc() {
						RN => near_up,
						RU => true,
						_ => false,
					};
					let r = if f.empty(7) { Reg { m: t + up as u64, se: e } } else { INDEFINITE };
					f.push(r);
				}
				f.write_back(st);
				0
			}
			crate::compile::X87_UNARY_EMPTY => {
				if f.underflow() {
					f.set(0, INDEFINITE);
				}
				f.write_back(st);
				0
			}
			crate::compile::X87_FXCH_SLOW => {
				if f.underflow() {
					let a = if f.empty(0) { INDEFINITE } else { f.get(0) };
					let b = if f.empty(reg0) { INDEFINITE } else { f.get(reg0) };
					f.set(0, b);
					f.set(reg0, a);
					f.set_c1(false);
				}
				f.write_back(st);
				0
			}
			crate::compile::X87_MISC => {
				match subop {
					0 => {
						let r = f.get(0);
						let sign = r.se & 0x8000 != 0;
						if f.empty(0) {
							f.set_cc(true, false, sign, true);
						} else {
							let (u, den, bad) = r.unpack();
							let (c3, c2, c0) = if bad {
								(false, false, false)
							} else {
								match u.kind {
									Kind::NaN => (false, false, true),
									Kind::Inf => (false, true, true),
									Kind::Zero => (true, false, false),
									Kind::Fin if den => (true, true, false),
									Kind::Fin => (false, true, false),
								}
							};
							f.set_cc(c3, c2, sign, c0);
						}
					}
					1 | 2 => {
						if f.empty(0) {
							if f.underflow() {
								f.set(0, INDEFINITE);
							}
						} else {
							let (u, den, bad) = f.get(0).unpack();
							let (r, flags, up) = if bad {
								(INDEFINITE, IE, false)
							} else if u.is_nan() {
								(Reg::from_unp(&u.quiet()), if u.is_snan() { IE } else { 0 }, false)
							} else if subop == 1 {
								let (r, fl, up) = f.finish(fsqrt(u));
								(r, fl | if den { DE } else { 0 }, up)
							} else {
								let (v, inexact) = round_int(u, f.rc());
								let up = inexact && fcompare(&v, &u) == if u.sign { Ordering::Less } else { Ordering::Greater };
								(Reg::from_unp(&v), if inexact { PE } else { 0 } | if den { DE } else { 0 }, up)
							};
							if f.commit(flags, up) {
								f.set(0, r);
							}
						}
					}
					3 => {
						if f.empty(0) {
							if f.underflow() {
								f.set_cc(true, true, false, true);
							}
						} else {
							let a = f.get(0).unpack();
							let b = (Unp::zero(false), false, false);
							let (ord, flags) = compare(&a, &b, false);
							f.raise(flags);
							if !f.unmasked(flags & (IE | DE)) {
								let (c3, c2, c0) = match ord {
									None => (true, true, true),
									Some(Ordering::Greater) => (false, false, false),
									Some(Ordering::Less) => (false, false, true),
									Some(Ordering::Equal) => (true, false, false),
								};
								f.set_cc(c3, c2, false, c0);
							}
						}
					}
					4 => {
						if f.empty(0) || f.empty(1) {
							if f.underflow() {
								f.set(0, INDEFINITE);
							}
						} else {
							let (a, ad, abad) = f.get(0).unpack();
							let (b, bd, bbad) = f.get(1).unpack();
							let (r, flags, up) = if abad || bbad {
								(INDEFINITE, IE, false)
							} else if a.is_nan() || b.is_nan() {
								(Reg::from_unp(&pick_nan(&a, &b)), if a.is_snan() || b.is_snan() { IE } else { 0 }, false)
							} else {
								let den = if ad || bd { DE } else { 0 };
								match (a.kind, b.kind) {
									(Kind::Inf, Kind::Inf) if b.sign => (INDEFINITE, IE, false),
									(Kind::Zero, Kind::Inf) if !b.sign => (INDEFINITE, IE, false),
									(Kind::Zero, _) | (Kind::Inf, _) => (f.get(0), den, false),
									(_, Kind::Inf) => (Reg::from_unp(&if b.sign { Unp::zero(a.sign) } else { Unp::inf(a.sign) }), den, false),
									_ => {
										let n = match to_i64(&b, RZ, 32) {
											(Some(n), _) => n,
											_ => if b.sign { -(1 << 30) } else { 1 << 30 },
										};
										let n = n.clamp(-(1 << 30), 1 << 30) as i32;
										let mut raw = Raw::from_unp(&a);
										raw.exp += n;
										let (r, fl, up) = f.round_to(raw, F80);
										(r, fl | den, up)
									}
								}
							};
							if f.commit(flags, up) {
								f.set(0, r);
							}
						}
					}
					5 => {
						if f.empty(0) {
							if f.underflow() {
								f.set(0, INDEFINITE);
							}
						} else {
							let (u, den, bad) = f.get(0).unpack();
							if bad || u.is_nan() {
								let q = if u.is_nan() && !bad { Reg::from_unp(&u.quiet()) } else { INDEFINITE };
								let fl = if bad || u.is_snan() { IE } else { 0 };
								if f.commit(fl, false) {
									f.set(0, q);
								}
								f.sw &= !C2;
							} else {
								let v = to_f64(&u);
								let den = if den { DE } else { 0 };
								let exact_zero = u.kind == Kind::Zero;
								let r0 = if u.kind == Kind::Inf {
									if u.sign { -1.0 } else { f64::INFINITY }
								} else {
									(v * std::f64::consts::LN_2).exp_m1()
								};
								let pe = if exact_zero || u.kind == Kind::Inf { 0 } else { PE };
								f.commit(pe | den, false);
								f.sw &= !C2;
								let out_of_range = u.kind == Kind::Fin && (u.exp > 0 || (u.exp == 0 && u.mant != 1 << 63));
								let r0 = if exact_zero || out_of_range { f.get(0) } else { from_host(r0) };
								f.set(0, r0);
							}
						}
					}
					_ => {
						if f.empty(0) || f.empty(1) {
							if f.underflow() {
								f.set(1, INDEFINITE);
								f.pop();
							}
						} else {
							let (a, ad, abad) = f.get(0).unpack();
							let (b, bd, bbad) = f.get(1).unpack();
							if !abad && !bbad && (a.is_nan() || b.is_nan()) {
								let fl = if a.is_snan() || b.is_snan() { IE } else { 0 };
								f.commit(fl, false);
								f.set(1, Reg::from_unp(&pick_nan(&a, &b)));
								f.pop();
							} else {
								let den = if ad || bd { DE } else { 0 };
								let res = if abad || bbad {
									Err(IE)
								} else {
									let (va, vb) = (to_f64(&a), to_f64(&b));
									if va < 0.0 || (va == 0.0 && vb == 0.0) || (va == 1.0 && vb.is_infinite()) || (va.is_infinite() && vb == 0.0) {
										Err(IE)
									} else if va == 0.0 {
										f.raise(ZE);
										Ok(if vb > 0.0 { f64::NEG_INFINITY } else { f64::INFINITY })
									} else {
										Ok(vb * va.log2())
									}
								};
								match res {
									Err(fl) => {
										if f.commit(fl | den, false) {
											f.set(1, INDEFINITE);
											f.pop();
										}
									}
									Ok(v) => {
										f.commit(den | if v.is_infinite() || v == 0.0 { 0 } else { PE }, false);
										f.set(1, from_host(v));
										f.pop();
									}
								}
							}
						}
					}
				}
				f.write_back(st);
				0
			}
			_ => 0,
		}
	}
}

unsafe extern "C" fn helper_x87(st: *mut JitState, op: u32, arg0: u64, arg1: u64) -> u64 {
	unsafe { x87_rt::helper(st, op, arg0, arg1) }
}

unsafe extern "C" fn helper_load_seg(st: *mut JitState, sreg: u32, sel: u32) -> u32 {
	let s = unsafe { &mut *st };
	match s.seg_load {
		Some(f) => unsafe { f(s.bus_ctx, st, sreg, sel as u16) },
		None => 1,
	}
}

unsafe extern "C" fn helper_ver_seg(st: *mut JitState, is_write: u32, sel: u32) -> u32 {
	let s = unsafe { &mut *st };
	match s.seg_ver {
		Some(f) => unsafe { f(s.bus_ctx, st, is_write, sel as u16) },
		None => 0,
	}
}

unsafe extern "C" fn helper_hle(st: *mut JitState, id: u32) -> u32 {
	let s = unsafe { &mut *st };
	match s.hle_cb {
		Some(f) => unsafe { f(s.bus_ctx, st, id as u8) },
		None => 0,
	}
}

unsafe extern "C" fn helper_out8(st: *mut JitState, port: u32, val: u32) -> u32 {
	let s = unsafe { &mut *st };
	match s.out8_cb {
		Some(f) => unsafe { f(s.bus_ctx, port as u16, val as u8) },
		None => 0,
	}
}

unsafe extern "C" fn helper_in8(st: *mut JitState, port: u32) -> u32 {
	let s = unsafe { &mut *st };
	match s.in8_cb {
		Some(f) => unsafe { f(s.bus_ctx, port as u16) },
		None => 0,
	}
}

unsafe extern "C" fn helper_out_n(st: *mut JitState, port: u32, size: u32, val: u32) -> u32 {
	let s = unsafe { &mut *st };
	match s.out_n_cb {
		Some(f) => unsafe { f(s.bus_ctx, port as u16, size as u8, val) },
		None => 0,
	}
}

unsafe extern "C" fn helper_in_n(st: *mut JitState, port: u32, size: u32) -> u64 {
	let s = unsafe { &mut *st };
	match s.in_n_cb {
		Some(f) => unsafe { f(s.bus_ctx, port as u16, size as u8) },
		None => 0,
	}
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
	/// Full-machine mode for vibe-dev: code is fetched and cached by physical page through
	/// `code_xlate`, blocks never leave their page and link only inside it, indirect exits
	/// skip the inline cache (a page table change would make it stale), POPF is left to the
	/// interpreter (IF and IOPL depend on CPL), and instructions within 15 bytes of a page
	/// end probe the next page like a 15-byte fetch. Memory callbacks that must not let an
	/// access happen inside compiled code (it overwrites compiled bytes, or reaches a device
	/// that can raise an interrupt) report a fault, so the interpreter performs it.
	pub machine: bool,
	/// Compile a block only on its Nth entry; before that [`Jit::run`] returns
	/// [`Exit::Cold`] (0 compiles on first entry).
	pub hot: u32,
	/// Worker threads that compile in the background (0: compile on the calling thread). A
	/// block is reported [`Exit::Cold`] until its worker finishes; the caller interprets it
	/// meanwhile, so compile time never stalls the guest.
	pub background: usize,
	/// Opt-in fastmem mode (`VIBE_JIT_FASTMEM=1`): skips inline `code_watch` bitmap checks on
	/// unpaged flat-RAM writes in favor of `PROT_READ` + `SIGSEGV` SMC trapping, while keeping
	/// `unpaged_ram_ok` bounds checks for MMIO holes.
	pub fastmem: bool,
}

impl Default for Options {
	fn default() -> Options {
		Options { memory: MemoryModel::Flat, max_insns: 64, amd: true, link: true, loops: true, machine: false, hot: 0, background: 0, fastmem: false }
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
	/// The block at `rip` has not run often enough to be compiled ([`Options::hot`]).
	Cold,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum ExitCause {
	#[default]
	None,
	BudgetZero,
	BudgetBlockTooBig,
	BudgetJmpCacheTooBig,
	TrampCode2,
	TrampCode3,
	CodeXlateFault,
	TrampFault,
	BlockCold,
	BlockQueued,
	BlockInterior,
	BlockUnsupported,
}

#[cfg(feature = "machine")]
pub(crate) enum Precheck {
	/// Block is compiled, queued with work in flight, AOT-indexed, or ready to compile.
	RunJit,
	/// Block just reached `opts.hot` with an active worker pool; enqueue directly without `jit.run()`.
	CompileHot,
	/// Block is cold (`heat < opts.hot`), with `remaining` fast-skips before reaching `hot`.
	Cold { remaining: u16 },
	/// Miss holds until `Jit::generation()` changes (unsupported).
	StableMiss,
	/// Block is queued or an interior instruction of a queued block; recheck when `has_done_ready()`.
	QueuedMiss,
	/// Block is queued or interior and a worker has finished a job; drain without entering `jit.run()`.
	QueuedCheck,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) struct Key {
	rip: u64,
	mode: u32,
	cs_base: u64,
	/// physical code page in machine mode, else 0
	page: u64,
	/// compile-time inputs: CS limit and the SS size bit
	cs_limit: u32,
	ss_big: u32,
}

impl Key {
	#[cfg(feature = "machine")]
	pub(crate) fn from_parts(rip: u64, mode: u32, cs_base: u64, page: u64, cs_limit: u32, ss_big: u32) -> Key {
		Key { rip, mode, cs_base, page, cs_limit, ss_big }
	}

	fn of(st: &JitState) -> Key {
		let flat_segs = st.mode == 32
			&& st.seg_base[ES] == 0
			&& st.seg_base[SS] == 0
			&& st.seg_base[DS] == 0
			&& st.seg_min[ES] == 0
			&& st.seg_min[SS] == 0
			&& st.seg_min[DS] == 0
			&& st.seg_limit[ES] == u32::MAX
			&& st.seg_limit[SS] == u32::MAX
			&& st.seg_limit[DS] == u32::MAX;
		let unpaged_flat = (st.cr0 & (1 << 31)) == 0 && !st.mem_base.is_null() && st.mem_size > 0;
		let ss_big = (st.mode != 64 && st.ss_big != 0) as u32 | ((flat_segs as u32) << 1) | ((unpaged_flat as u32) << 2);
		Key { rip: st.rip, mode: st.mode, cs_base: st.seg_base[CS], page: st.code_page, cs_limit: st.seg_limit[CS], ss_big }
	}
}

/// Multiply-rotate hasher for the block tables: the dispatcher looks a key up on every
/// block entry, and the default SipHash costs more than the rest of the lookup.
#[derive(Default, Clone, Copy)]
pub struct FastHasher(u64);

impl std::hash::Hasher for FastHasher {
	fn finish(&self) -> u64 {
		self.0
	}
	fn write(&mut self, bytes: &[u8]) {
		for &b in bytes {
			self.write_u64(b as u64);
		}
	}
	fn write_u64(&mut self, v: u64) {
		self.0 = (self.0.rotate_left(5) ^ v).wrapping_mul(0x51_7C_C1_B7_27_22_0A_95);
	}
	fn write_u32(&mut self, v: u32) {
		self.write_u64(v as u64);
	}
	fn write_u16(&mut self, v: u16) {
		self.write_u64(v as u64);
	}
	fn write_u8(&mut self, v: u8) {
		self.write_u64(v as u64);
	}
	fn write_usize(&mut self, v: usize) {
		self.write_u64(v as u64);
	}
}

pub type FastMap<K, V> = HashMap<K, V, std::hash::BuildHasherDefault<FastHasher>>;
pub type FastSet<K> = HashSet<K, std::hash::BuildHasherDefault<FastHasher>>;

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
	/// Summed CPU compile time across background worker threads (not guest-thread wall stall).
	pub worker_compile_ns: u64,
	/// machine mode: blocks dropped because their code bytes were overwritten
	pub invalidated: u64,
	/// compile time split: decode, IR building, Cranelift code generation, finalize
	pub plan_ns: u64,
	pub translate_ns: u64,
	pub codegen_ns: u64,
	pub finalize_ns: u64,
	/// machine mode: time spent in AOT cache lookup and decode (`find_view_p2` + `decode_code`)
	pub aot_decode_ns: u64,
	/// machine mode: blocks mapped from the AOT cache instead of compiled
	pub aot_hits: u64,
	/// Guest-thread wall-clock ns spent in JIT overhead (plan, inline codegen, finalize,
	/// AOT decode, worker install), drained by real-time loops to avoid advancing guest clocks.
	pub host_stall_ns: u64,
}

struct PageBlock {
	key: Key,
	off: u16,
	/// instruction bytes (the write watch); `bytes` may extend past them for a fault block
	code_len: u16,
	bytes: Vec<u8>,
	/// For a 2-page straddling block, the other physical page holding the remaining bytes.
	partner_page: Option<u64>,
}

/// Where a machine-mode block came from: its physical page and the bytes it was compiled
/// from (`code_len` of instructions, more for a fault block, see page_info).
pub(crate) struct PageInfo {
	page: u64,
	off: u16,
	code_len: u16,
	bytes: Vec<u8>,
	/// Optional second physical page and its bytes (starting at offset 0) for straddling blocks.
	page_2: Option<u64>,
	bytes_2: Vec<u8>,
	/// Skip AOT caching (straddling page 2 or unmapped page-2 #PF decode window).
	no_aot: bool,
}

fn trace_tramp3_site(st: &JitState) {
	static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
	if !*ENABLED.get_or_init(|| std::env::var_os("VIBE_JIT_TRACE_UNSUP").is_some()) {
		return;
	}
	static COUNT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
	let n = COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
	if n >= 64 {
		return;
	}
	let mut buf = [0u8; 8];
	let lmask = if st.mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
	let lin = st.seg_base[CS].wrapping_add(st.rip) & lmask;
	let off = lin & 0xFFF;
	let len = (0x1000 - off).min(8) as u32;
	if let Some(read) = st.phys_read {
		unsafe { read(st.bus_ctx, st.code_page + off, buf.as_mut_ptr(), len) };
	} else if !st.mem_base.is_null() && lin + len as u64 <= st.mem_size {
		unsafe { std::ptr::copy_nonoverlapping(st.mem_base.add(lin as usize), buf.as_mut_ptr(), len as usize) };
	}
	eprintln!(
		"[jit-tramp3] rip=0x{:x} mode={} cpl={} page=0x{:x} rcx=0x{:x} bytes={:02x?}",
		st.rip, st.mode, st.cpl, st.code_page, st.gpr[1], &buf[..len as usize]
	);
}

fn trace_unsupported_site(key: Key, st: &JitState) {
	static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
	if !*ENABLED.get_or_init(|| std::env::var_os("VIBE_JIT_TRACE_UNSUP").is_some()) {
		return;
	}
	static COUNT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
	let n = COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
	if n >= 40 {
		return;
	}
	let mut buf = [0u8; 8];
	let lmask = if st.mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
	let lin = st.seg_base[CS].wrapping_add(st.rip) & lmask;
	let off = lin & 0xFFF;
	let len = (0x1000 - off).min(8) as u32;
	if let Some(read) = st.phys_read {
		unsafe { read(st.bus_ctx, st.code_page + off, buf.as_mut_ptr(), len) };
	} else if !st.mem_base.is_null() && lin + len as u64 <= st.mem_size {
		unsafe { std::ptr::copy_nonoverlapping(st.mem_base.add(lin as usize), buf.as_mut_ptr(), len as usize) };
	}
	eprintln!(
		"[jit-unsup] rip=0x{:x} mode={} cs_base=0x{:x} page=0x{:x} bytes={:02x?}",
		key.rip, key.mode, key.cs_base, key.page, &buf[..len as usize]
	);
}

fn page_info(st: &JitState, plan: &compile::Plan) -> PageInfo {
	let lmask = if st.mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
	let mut min_off = usize::MAX;
	let mut max_code_end = 0usize;
	let mut max_bytes_end = 0usize;
	let mut bytes_2_len = 0usize;
	let is_bb0_fault = plan.blocks[0].insns.last().is_some_and(|i| i.fault.is_some());
	let mut no_aot = plan.phys_page_2.is_some() && is_bb0_fault;
	for bb in &plan.blocks {
		let lin = st.seg_base[CS].wrapping_add(bb.start) & lmask;
		let off = (lin & 0xFFF) as usize;
		let last = bb.insns.last().unwrap();
		// FE 38 <id> HLE traps decode as invalid 2-byte instructions in iced_x86 but span 3 bytes.
		let last_len = if last.hle_id.is_some() { 3 } else { last.ins.len() };
		let raw_clen = (last.ip.wrapping_sub(bb.start) + last_len as u64) as usize;
		let clen = raw_clen.min(0x1000 - off);
		if raw_clen > 0x1000 - off && plan.phys_page_2.is_some() {
			bytes_2_len = bytes_2_len.max(raw_clen - (0x1000 - off));
		}
		if last.fault == Some(compile::PF_VEC) && off + 15 > 0x1000 {
			no_aot = true;
		}
		// a fault block (invalid opcode, fetch fault) compares a whole decode window, so it also
		// goes when the bytes after it change
		let n = if last.fault.is_some() { clen.max(15).min(0x1000 - off) } else { clen };
		min_off = min_off.min(off);
		max_code_end = max_code_end.max(off + clen);
		max_bytes_end = max_bytes_end.max(off + n);
	}
	let code_len = (max_code_end - min_off) as u16;
	let n = max_bytes_end - min_off;
	let mut bytes = vec![0u8; n];
	if let Some(r) = st.phys_read {
		unsafe { r(st.bus_ctx, st.code_page + min_off as u64, bytes.as_mut_ptr(), n as u32) };
	}
	let (page_2, bytes_2) = if let Some(p2) = plan.phys_page_2 {
		if bytes_2_len == 0 || bytes_2_len > 14 {
			no_aot = true;
		}
		let mut b2 = vec![0u8; bytes_2_len];
		if bytes_2_len > 0
			&& let Some(r) = st.phys_read
		{
			unsafe { r(st.bus_ctx, p2, b2.as_mut_ptr(), bytes_2_len as u32) };
		}
		(Some(p2), b2)
	} else {
		(None, Vec::new())
	};
	PageInfo { page: st.code_page, off: min_off as u16, code_len, bytes, page_2, bytes_2, no_aot }
}

/// A block for a compile worker.
struct Job {
	key: Key,
	epoch: u64,
	opts: Options,
	plan: compile::Plan,
	inp: compile::TrInput,
	page: Option<PageInfo>,
}

/// Machine code for one block with no process addresses in it: the link slots and helper
/// addresses are relocations patched at install time, so the same bytes can come from a
/// worker thread or from the AOT cache on disk.
#[derive(Clone)]
pub(crate) struct CompiledBlock {
	pub code: Vec<u8>,
	pub align: u64,
	/// (offset in code, namespace, index): an 8-byte absolute address to write
	pub relocs: Vec<(u32, u32, u32)>,
	/// static target of each exit slot, None for an indirect exit
	pub slots: Vec<Option<u64>>,
	/// guest instructions in the block
	pub len: u64,
}

pub(crate) const TAIL_GPRS: [usize; 4] = [0, 1, 2, 4];
pub(crate) const TAIL_GPR_MASK: u16 = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 4);

pub(crate) fn make_tail_sig() -> Signature {
	let mut sig = Signature::new(CallConv::Tail);
	// rdi=st, rsi=budget, rdx=RAX, rcx=RCX, r8=RDX, r9=RSP (all in registers, 0 stack args)
	for _ in 0..6 {
		sig.params.push(AbiParam::new(types::I64));
	}
	sig.returns.push(AbiParam::new(types::I32));
	sig
}

/// Translates and generates code for a planned block.
fn codegen(
	isa: &dyn cranelift_codegen::isa::TargetIsa,
	ctx: &mut cranelift_codegen::Context,
	fctx: &mut FunctionBuilderContext,
	plan: &compile::Plan,
	inp: &compile::TrInput,
	opts: &Options,
	times: &mut (u64, u64),
) -> Result<CompiledBlock, String> {
	let sig = make_tail_sig();
	ctx.clear();
	ctx.func.signature = sig;
	let mut slots = Vec::new();
	let t0 = std::time::Instant::now();
	compile::translate(&mut ctx.func, fctx, isa.frontend_config(), plan, inp, opts, &mut slots);
	let t1 = std::time::Instant::now();
	times.0 += (t1 - t0).as_nanos() as u64;
	let names: Vec<(u32, u32)> = ctx.func.params.user_named_funcs().values().map(|n| (n.namespace, n.index)).collect();
	let r = match ctx.compile(isa, &mut Default::default()) {
		Ok(c) => {
			let mut relocs = Vec::new();
			for r in c.buffer.relocs() {
				let ok = matches!(r.kind, cranelift_codegen::binemit::Reloc::Abs8) && r.addend == 0;
				let target = match &r.target {
					cranelift_codegen::RelocTarget::ExternalName(cranelift_codegen::ir::ExternalName::User(u)) if ok => names.get(u.as_u32() as usize).copied(),
					_ => None,
				};
				let Some((ns, idx)) = target else { return Err(format!("unexpected relocation {r:?}")) };
				relocs.push((r.offset, ns, idx));
			}
			let align = (c.buffer.min_alignment as u64).max(isa.function_alignment().minimum as u64).max(isa.symbol_alignment());
			Ok(CompiledBlock { code: c.code_buffer().to_vec(), align, relocs, slots, len: plan.blocks[0].insns.len() as u64 })
		}
		Err(e) => Err(format!("{:?}\n{}", e.inner, ctx.func.display())),
	};
	times.1 += t1.elapsed().as_nanos() as u64;
	r
}

struct Done {
	key: Key,
	epoch: u64,
	block: Option<CompiledBlock>,
	page: Option<PageInfo>,
	translate_ns: u64,
	codegen_ns: u64,
}

struct Pool {
	jobs: std::sync::Arc<(std::sync::Mutex<JobQueue>, std::sync::Condvar)>,
	done: std::sync::mpsc::Receiver<Done>,
	// Set by workers after sending a `Done` item so `precheck_machine` skips `RunJit` while
	// queued blocks are still compiling and no result is ready to drain.
	done_ready: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

struct JobQueue {
	items: std::collections::VecDeque<Job>,
	closed: bool,
	pop_cnt: u32,
}

impl Drop for Pool {
	fn drop(&mut self) {
		let (lock, cvar) = &*self.jobs;
		if let Ok(mut q) = lock.lock() {
			q.closed = true;
			cvar.notify_all();
		}
	}
}

impl Pool {
	fn send(&self, job: Job) {
		let (lock, cvar) = &*self.jobs;
		let mut q = lock.lock().unwrap();
		q.items.push_back(job);
		cvar.notify_one();
	}

	fn new(isa: OwnedTargetIsa, threads: usize) -> Pool {
		let jobs = std::sync::Arc::new((
			std::sync::Mutex::new(JobQueue {
				items: std::collections::VecDeque::new(),
				closed: false,
				pop_cnt: 0,
			}),
			std::sync::Condvar::new(),
		));
		let (dtx, drx) = std::sync::mpsc::channel::<Done>();
		let done_ready = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
		for i in 0..threads {
			let (jobs, dtx, isa, done_ready) = (jobs.clone(), dtx.clone(), isa.clone(), done_ready.clone());
			std::thread::Builder::new()
				.name(format!("vibe-jit-{i}"))
				.spawn(move || {
					let mut ctx = cranelift_codegen::Context::new();
					let mut fctx = FunctionBuilderContext::new();
					loop {
						let job = {
							let (lock, cvar) = &*jobs;
							let mut q = lock.lock().unwrap();
							loop {
								if let Some(j) = if q.pop_cnt & 3 == 3 {
									q.items.pop_front()
								} else {
									q.items.pop_back()
								} {
									q.pop_cnt = q.pop_cnt.wrapping_add(1);
									break j;
								}
								if q.closed {
									return;
								}
								q = cvar.wait(q).unwrap();
							}
						};
						let mut t = (0, 0);
						// Guard against Cranelift egraph panics so one bad block falls back cleanly
						// instead of killing this worker thread permanently.
						let key = job.key;
						let block = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
							codegen(&*isa, &mut ctx, &mut fctx, &job.plan, &job.inp, &job.opts, &mut t).ok()
						}))
						.unwrap_or_else(|_| {
							if std::env::var_os("VIBE_JIT_TRACE_UNSUP").is_some() {
								eprintln!(
									"[jit-panic] cs_base=0x{:x} rip=0x{:x} mode={} cs_limit=0x{:x} ss_big={}",
									key.cs_base, key.rip, key.mode, key.cs_limit, key.ss_big
								);
							}
							ctx.clear();
							None
						});
						let done = Done { key: job.key, epoch: job.epoch, block, page: job.page, translate_ns: t.0, codegen_ns: t.1 };
						if dtx.send(done).is_err() {
							return;
						}
						done_ready.store(true, Ordering::Release);
					}
				})
				.expect("vibe-jit worker thread");
		}
		Pool { jobs, done: drx, done_ready }
	}
}

/// A block exit's link slot: the successor's code pointer once it exists, else 0. An
/// indirect exit's slot is a one-entry inline cache: `f` runs when the target equals `rip`.
#[repr(C)]
pub(crate) struct Slot {
	pub f: AtomicUsize,
	pub rip: AtomicU64,
	/// instructions in the successor: an exit chains only while the budget covers them
	pub len: AtomicU64,
}

impl Slot {
	pub fn new() -> Slot {
		Slot { f: AtomicUsize::new(0), rip: AtomicU64::new(u64::MAX), len: AtomicU64::new(u64::MAX) }
	}

	fn fill(&self, f: BlockFn, len: u64) {
		self.len.store(u64::MAX, Ordering::Release);
		self.f.store(f as usize, Ordering::Release);
		self.len.store(len, Ordering::Release);
	}
}

/// Chunked arena for `Slot` allocations so pointers stay stable until `clear()` and slots
/// of a block sit contiguously in L1 cache without per-slot heap allocations.
struct SlotArena {
	chunks: Vec<Box<[Slot]>>,
	pos: usize,
}

impl SlotArena {
	const CHUNK_SLOTS: usize = 1024;

	fn new() -> Self {
		Self { chunks: Vec::new(), pos: 0 }
	}

	fn clear(&mut self) {
		self.chunks.clear();
		self.pos = 0;
	}

	fn alloc_n(&mut self, n: usize) -> *const Slot {
		if n == 0 {
			return std::ptr::null();
		}
		if self.chunks.is_empty() || self.pos + n > self.chunks.last().unwrap().len() {
			let cap = Self::CHUNK_SLOTS.max(n);
			let mut v = Vec::with_capacity(cap);
			for _ in 0..cap {
				v.push(Slot::new());
			}
			self.chunks.push(v.into_boxed_slice());
			self.pos = 0;
		}
		let base = self.chunks.last().unwrap().as_ptr();
		let p = unsafe { base.add(self.pos) };
		self.pos += n;
		p
	}
}

#[cfg(unix)]
unsafe extern "C" {
	fn mprotect(addr: *mut c_void, len: usize, prot: i32) -> i32;
}

/// Bump-allocated RWX slab arena for compiled block machine code, avoiding per-block
/// `mprotect` syscalls and Cranelift `JITModule` symbol-table overhead on install.
struct CodeArena {
	#[cfg(unix)]
	slabs: Vec<memmap2::MmapMut>,
	#[cfg(unix)]
	pos: usize,
	#[cfg(unix)]
	total_bytes: usize,
	#[cfg(unix)]
	disabled: bool,
}

impl CodeArena {
	fn new() -> Self {
		Self {
			#[cfg(unix)]
			slabs: Vec::new(),
			#[cfg(unix)]
			pos: 0,
			#[cfg(unix)]
			total_bytes: 0,
			#[cfg(unix)]
			disabled: false,
		}
	}

	fn clear(&mut self) {
		#[cfg(unix)]
		{
			self.slabs.clear();
			self.pos = 0;
			self.total_bytes = 0;
		}
	}

	#[inline(always)]
	fn bytes(&self) -> usize {
		#[cfg(unix)]
		{
			self.total_bytes
		}
		#[cfg(not(unix))]
		{
			0
		}
	}

	#[cfg(unix)]
	fn alloc(&mut self, len: usize, align: u64) -> Option<&mut [u8]> {
		if self.disabled || len == 0 {
			return None;
		}
		let align = (align as usize).max(16).next_power_of_two();
		let aligned = (self.pos + align - 1) & !(align - 1);
		if self.slabs.is_empty() || aligned.checked_add(len).is_none_or(|e| e > self.slabs.last().unwrap().len()) {
			const SLAB_BYTES: usize = 16 * 1024 * 1024;
			let slab_len = SLAB_BYTES.max((len + align + 0xFFF) & !0xFFF);
			let Ok(mut m) = memmap2::MmapOptions::new().len(slab_len).map_anon() else {
				self.disabled = true;
				return None;
			};
			// PROT_READ (1) | PROT_WRITE (2) | PROT_EXEC (4)
			if unsafe { mprotect(m.as_mut_ptr() as *mut c_void, m.len(), 7) } != 0 {
				self.disabled = true;
				return None;
			}
			self.total_bytes = self.total_bytes.saturating_add(m.len());
			self.slabs.push(m);
			self.pos = 0;
		}
		let aligned = (self.pos + align - 1) & !(align - 1);
		let slab = self.slabs.last_mut().unwrap();
		self.pos = aligned + len;
		Some(&mut slab[aligned..aligned + len])
	}

	#[cfg(not(unix))]
	fn alloc(&mut self, _len: usize, _align: u64) -> Option<&mut [u8]> {
		None
	}
}

#[derive(Clone, Copy)]
enum Entry {
	Compiled(BlockFn, u64),
	Unsupported,
	Queued,
	/// Refcount of queued blocks that contain this key as an inner instruction.
	Interior(u32),
	/// Remaining hits are tracked relative to `opts.hot`.
	Cold(u32),
}

pub struct Jit {
	isa: OwnedTargetIsa,
	module: Option<JITModule>,
	arena: CodeArena,
	ctx: cranelift_codegen::Context,
	fctx: FunctionBuilderContext,
	opts: Options,
	// Stored because isa_flags() omits Cranelift's shared opt_level setting.
	opt_level: &'static str,
	trampoline: Option<Trampoline>,
	/// Unified table of per-key JIT state (replaces separate cache, unsupported, queued, interior, and heat maps).
	states: FastMap<Key, Entry>,
	unsupported_by_page: FastMap<u64, Vec<Key>>,
	live_blocks_count: usize,
	queued_count: usize,
	slots: SlotArena,
	waiting: FastMap<Key, Vec<*const Slot>>,
	/// machine mode: the blocks compiled from each physical page, with the code bytes they
	/// were compiled from, so a write to the page drops only blocks whose bytes changed
	by_page: FastMap<u64, Vec<PageBlock>>,
	/// the link slots that point at each block, emptied again when it is dropped
	incoming: FastMap<Key, Vec<*const Slot>>,
	new_blocks: Vec<(u64, u16, u16)>,
	cold: bool,
	cold_remaining: u16,
	/// background compilation ([`Options::background`]): blocks on a worker and the flush
	/// generation their results must match
	pool: Option<Pool>,
	/// number of jobs currently sent to the worker pool and not yet drained
	in_flight: usize,
	/// inner instruction addresses of each queued block
	inner_of: FastMap<Key, Vec<Key>>,
	was_queued: bool,
	/// bumped whenever a stable miss (unsupported, queued, interior) at some address can change,
	/// for callers that cache misses
	generation: u64,
	/// bumped on every block install or flush, without invalidating unrelated stable misses
	install_gen: u64,
	/// bumped only when previously-installed code is removed (flush or page_written)
	inval_gen: u64,
	aot: Option<std::sync::Arc<aot::Db>>,
	aot_new: Vec<aot::Record>,
	/// Per-physical-page count of burst SMC drops (`drop_page`). Pages at or above
	/// `VOLATILE_SMC_DROPS` bypass AOT lookup and recording to avoid remapping churn.
	smc_drops: FastMap<u64, u32>,
	epoch: u64,
	next_id: u64,
	last_ras_ctx: (u64, usize, u64, u64, u64, u32),
	last_exit_cause: ExitCause,
	pub stats: Stats,
}

impl Jit {
	pub fn new(opts: Options) -> Jit {
		let mut flags = settings::builder();
		let opt_level: &'static str = match std::env::var("VIBE_JIT_OPT_LEVEL").as_deref() {
			Ok("none") | Err(_) => "none",
			Ok("speed_and_size") => "speed_and_size",
			Ok(_) => "speed",
		};
		flags.set("opt_level", opt_level).unwrap();
		// the verifier costs about a third of compile time; tests turn it back on
		flags.set("enable_verifier", if cfg!(debug_assertions) { "true" } else { "false" }).unwrap();
		flags.set("use_colocated_libcalls", "false").unwrap();
		flags.set("is_pic", "false").unwrap();
		// Cranelift 0.138 x64 requires frame pointers for CallConv::Tail block chaining.
		flags.set("preserve_frame_pointers", "true").unwrap();
		let isa = cranelift_native::builder().expect("host ISA").finish(settings::Flags::new(flags)).expect("ISA flags");
		let mut j = Jit {
			isa,
			module: None,
			arena: CodeArena::new(),
			ctx: cranelift_codegen::Context::new(),
			fctx: FunctionBuilderContext::new(),
			opts,
			opt_level,
			trampoline: None,
			states: FastMap::default(),
			unsupported_by_page: FastMap::default(),
			live_blocks_count: 0,
			queued_count: 0,
			slots: SlotArena::new(),
			waiting: FastMap::default(),
			by_page: FastMap::default(),
			incoming: FastMap::default(),
			new_blocks: Vec::new(),
			cold: false,
			cold_remaining: 0,
			pool: None,
			in_flight: 0,
			inner_of: FastMap::default(),
			was_queued: false,
			generation: 0,
			install_gen: 0,
			inval_gen: 0,
			aot: None,
			aot_new: Vec::new(),
			smc_drops: FastMap::default(),
			epoch: 0,
			next_id: 0,
			last_ras_ctx: (0, 0, u64::MAX, 0, 0, 0),
			last_exit_cause: ExitCause::None,
			stats: Stats::default(),
		};
		j.flush();
		if opts.background > 0 {
			j.pool = Some(Pool::new(j.isa.clone(), opts.background));
		}
		j
	}

	pub fn options(&self) -> Options {
		self.opts
	}

	/// Switches fastmem mode without tearing down the background worker pool or AOT cache.
	pub fn set_fastmem(&mut self, fastmem: bool) {
		if self.opts.fastmem == fastmem {
			return;
		}
		self.opts.fastmem = fastmem;
		self.flush();
	}

	/// Updates the block compilation hotness threshold without flushing compiled code.
	pub fn set_hot(&mut self, hot: u32) {
		self.opts.hot = hot;
	}

	/// Drops every compiled block (self-modifying code, a mode or segment change).
	pub fn flush(&mut self) {
		self.states.clear();
		self.unsupported_by_page.clear();
		self.live_blocks_count = 0;
		self.queued_count = 0;
		self.waiting.clear();
		self.slots.clear();
		self.by_page.clear();
		self.incoming.clear();
		self.new_blocks.clear();
		self.smc_drops.clear();
		self.inner_of.clear();
		self.epoch += 1;
		self.generation += 1;
		self.install_gen += 1;
		self.inval_gen += 1;
		self.arena.clear();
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
		make_tail_sig()
	}

	fn build_trampoline(&mut self) -> Trampoline {
		let module = self.module.as_mut().unwrap();
		let mut sig = Signature::new(CallConv::SystemV);
		sig.params.push(AbiParam::new(types::I64));
		sig.params.push(AbiParam::new(types::I64));
		sig.returns.push(AbiParam::new(types::I32));
		let id = module.declare_function("vibe_jit_trampoline", Linkage::Local, &sig).unwrap();
		// the context may still hold the last block (codegen leaves it for error messages)
		self.ctx.clear();
		self.ctx.func.signature = sig;
		let tail = make_tail_sig();
		let fe = self.isa.frontend_config();
		{
			let mut b = FunctionBuilder::new(&mut self.ctx.func, &mut self.fctx);
			let tsig = b.import_signature(tail);
			let blk = b.create_block();
			b.append_block_params_for_function_params(blk);
			b.switch_to_block(blk);
			let st = b.block_params(blk)[0];
			let f = b.block_params(blk)[1];
			let mf = cranelift_codegen::ir::MemFlagsData::trusted();
			let off_budget = std::mem::offset_of!(JitState, budget) as i32;
			let off_gpr = |i: usize| (std::mem::offset_of!(JitState, gpr) + i * 8) as i32;
			let budget = b.ins().load(types::I64, mf, st, off_budget);
			let g0 = b.ins().load(types::I64, mf, st, off_gpr(TAIL_GPRS[0]));
			let g1 = b.ins().load(types::I64, mf, st, off_gpr(TAIL_GPRS[1]));
			let g2 = b.ins().load(types::I64, mf, st, off_gpr(TAIL_GPRS[2]));
			let g4 = b.ins().load(types::I64, mf, st, off_gpr(TAIL_GPRS[3]));
			let call = b.ins().call_indirect(tsig, f, &[st, budget, g0, g1, g2, g4]);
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

	fn mark_unsupported(&mut self, key: Key) {
		match self.states.insert(key, Entry::Unsupported) {
			Some(Entry::Unsupported) => return,
			Some(Entry::Compiled(_, _)) => {
				self.live_blocks_count = self.live_blocks_count.saturating_sub(1);
			}
			Some(Entry::Queued) => {
				self.queued_count = self.queued_count.saturating_sub(1);
			}
			_ => {}
		}
		self.unsupported_by_page.entry(key.page).or_default().push(key);
	}

	/// Compiles the block at the state's RIP (or finds it in the cache).
	fn block(&mut self, st: &JitState) -> Option<(BlockFn, u64)> {
		self.cold = false;
		self.cold_remaining = 0;
		self.was_queued = false;
		if self.in_flight > 0 {
			self.install_finished(st);
		}
		let key = Key::of(st);
		let hot = self.hot_threshold(key.page);
		if let Some(entry) = self.states.get_mut(&key) {
			match *entry {
				Entry::Compiled(f, len) => return Some((f, len)),
				Entry::Unsupported => return None,
				Entry::Queued => {
					self.cold = true;
					self.was_queued = true;
					self.last_exit_cause = ExitCause::BlockQueued;
					return None;
				}
				Entry::Interior(_) => {
					self.cold = true;
					self.was_queued = true;
					self.last_exit_cause = ExitCause::BlockInterior;
					return None;
				}
				Entry::Cold(ref mut h) => {
					if hot > 1 {
						*h = h.saturating_add(1);
						if *h < hot {
							self.cold = true;
							self.last_exit_cause = ExitCause::BlockCold;
							self.cold_remaining = (hot - 1 - *h).min(u16::MAX as u32) as u16;
							return None;
						}
						self.states.remove(&key);
					}
				}
			}
		} else {
			if let Some(e) = self.from_aot(st, key) {
				return Some(e);
			}
			if hot > 1 {
				self.states.insert(key, Entry::Cold(1));
				self.cold = true;
				self.last_exit_cause = ExitCause::BlockCold;
				self.cold_remaining = (hot - 2).min(u16::MAX as u32) as u16;
				return None;
			}
		}
		let t0 = std::time::Instant::now();
		let plan = compile::plan(st, &self.opts);
		let Some(plan) = plan else {
			trace_unsupported_site(key, st);
			self.mark_unsupported(key);
			self.stats.unsupported += 1;
			return None;
		};
		let plan_ns = t0.elapsed().as_nanos() as u64;
		self.stats.plan_ns += plan_ns;
		self.stats.host_stall_ns = self.stats.host_stall_ns.saturating_add(plan_ns);
		let page = if self.opts.machine { Some(page_info(st, &plan)) } else { None };
		let inp = compile::TrInput::of(st);
		if let Some(pool) = &self.pool {
			// compiled on a worker; the interpreter runs this code until install_finished()
			if !matches!(self.states.insert(key, Entry::Queued), Some(Entry::Queued)) {
				self.queued_count += 1;
			}
			// the interpreter steps through the block while it compiles: its inner addresses
			// must not heat up into separate blocks of their own meanwhile
			let inner: Vec<Key> = plan
				.blocks
				.iter()
				.flat_map(|bb| bb.insns.iter())
				.filter(|i| i.ip != key.rip)
				.map(|i| Key { rip: i.ip, ..key })
				.collect();
			for k in &inner {
				match self.states.get_mut(k) {
					Some(Entry::Interior(n)) => *n = n.saturating_add(1),
					Some(Entry::Compiled(_, _) | Entry::Unsupported | Entry::Queued) => {}
					Some(Entry::Cold(_)) | None => {
						self.states.insert(*k, Entry::Interior(1));
					}
				}
			}
			self.inner_of.insert(key, inner);
			pool.send(Job { key, epoch: self.epoch, opts: self.opts, plan, inp, page });
			self.in_flight += 1;
			self.cold = true;
			self.was_queued = true;
			self.last_exit_cause = ExitCause::BlockQueued;
			return None;
		}
		let t_cg = std::time::Instant::now();
		let mut t = (0, 0);
		let block = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
			codegen(&*self.isa, &mut self.ctx, &mut self.fctx, &plan, &inp, &self.opts, &mut t)
		})) {
			Ok(Ok(b)) => b,
			Ok(Err(e)) => panic!("vibe-jit: Cranelift rejected block at {:#x}: {e}", st.rip),
			Err(_) => {
				self.ctx.clear();
				self.stats.host_stall_ns = self.stats.host_stall_ns.saturating_add(t_cg.elapsed().as_nanos() as u64);
				return None;
			}
		};
		self.stats.host_stall_ns = self.stats.host_stall_ns.saturating_add(t_cg.elapsed().as_nanos() as u64);
		self.stats.translate_ns += t.0;
		self.stats.codegen_ns += t.1;
		self.stats.compile_ns += t0.elapsed().as_nanos() as u64;
		Some(self.install(st, key, &block, page, true))
	}

	/// Maps a compiled block, enters it in the cache and links it. `fresh`: compiled in this
	/// process (offered to the AOT cache).
	fn install(&mut self, st: &JitState, key: Key, block: &CompiledBlock, page: Option<PageInfo>, fresh: bool) -> (BlockFn, u64) {
		self.install_raw(
			st,
			key,
			&block.code,
			block.align,
			block.len,
			block.slots.len(),
			block.relocs.iter().copied(),
			block.slots.iter().copied(),
			page,
			if fresh { Some(block) } else { None },
		)
	}

	#[allow(clippy::too_many_arguments)]
	fn install_raw<I, S>(&mut self, st: &JitState, key: Key, code: &[u8], align: u64, len: u64, slots_len: usize, relocs: I, slots: S, page: Option<PageInfo>, fresh_block: Option<&CompiledBlock>) -> (BlockFn, u64)
	where
		I: IntoIterator<Item = (u32, u32, u32)>,
		S: IntoIterator<Item = Option<u64>>,
	{
		let t = std::time::Instant::now();
		let slot_base = self.slots.alloc_n(slots_len);
		let patch_relocs = |buf: &mut [u8]| {
			for (off, ns, idx) in relocs {
				let v: u64 = match (ns, idx) {
					(compile::RELOC_SLOT, i) => unsafe { slot_base.add(i as usize) as u64 },
					(compile::RELOC_HELPER, compile::HELPER_MATERIALIZE) => helper_materialize as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_DIV64) => helper_div64 as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_CRC32) => helper_crc32 as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_PDEP_PEXT) => helper_pdep_pext as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_COMI) => helper_comi as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_REP_STOS) => helper_rep_stos as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_REP_MOVS) => helper_rep_movs as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_REP_SCAS) => helper_rep_scas as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_REP_CMPS) => helper_rep_cmps as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_CRYPTO) => helper_crypto as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_PCMPSTR) => helper_pcmpstr as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_X87) => helper_x87 as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_LOAD_SEG) => helper_load_seg as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_VER_SEG) => helper_ver_seg as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_HLE) => helper_hle as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_OUT8) => helper_out8 as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_IN8) => helper_in8 as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_OUT_N) => helper_out_n as *const () as u64,
					(compile::RELOC_HELPER, compile::HELPER_IN_N) => helper_in_n as *const () as u64,
					_ => panic!("vibe-jit: unknown relocation {ns}:{idx}"),
				};
				buf[off as usize..off as usize + 8].copy_from_slice(&v.to_le_bytes());
			}
		};
		let f: BlockFn = if let Some(dst) = self.arena.alloc(code.len(), align) {
			dst.copy_from_slice(code);
			patch_relocs(dst);
			dst.as_ptr()
		} else {
			let mut owned = code.to_vec();
			patch_relocs(&mut owned);
			let id = self.next_id;
			self.next_id += 1;
			let sig = self.tail_sig();
			let module = self.module.as_mut().unwrap();
			let fid = module.declare_function(&format!("b{id}"), Linkage::Local, &sig).unwrap();
			module.define_function_bytes(fid, align, &owned, &[]).unwrap();
			module.finalize_definitions().unwrap();
			module.get_finalized_function(fid)
		};
		let fin_ns = t.elapsed().as_nanos() as u64;
		self.stats.finalize_ns += fin_ns;
		self.stats.host_stall_ns = self.stats.host_stall_ns.saturating_add(fin_ns);
		self.install_gen += 1;
		self.stats.blocks += 1;
		self.stats.guest_insns += len;
		match self.states.insert(key, Entry::Compiled(f, len)) {
			Some(Entry::Compiled(_, _)) => {}
			Some(Entry::Queued) => {
				self.queued_count = self.queued_count.saturating_sub(1);
				self.live_blocks_count += 1;
				self.generation += 1;
			}
			Some(Entry::Unsupported | Entry::Interior(_)) => {
				self.live_blocks_count += 1;
				self.generation += 1;
			}
			_ => {
				self.live_blocks_count += 1;
			}
		}
		if let Some(p) = page {
			if let Some(block) = fresh_block {
				if self.aot.is_some()
					&& !p.no_aot
					&& !self.is_volatile_page(p.page)
					&& p.page_2.is_none_or(|p2| !self.is_volatile_page(p2))
				{
					self.aot_new.push(aot::Record::new(&key, p.off, p.code_len, &p.bytes, &p.bytes_2, block));
				}
			}
			let regs: [Option<(u64, u16, u16, Vec<u8>, Option<u64>)>; 2] = [
				Some((p.page, p.off, p.code_len, p.bytes, p.page_2)),
				p.page_2.map(|p2| {
					let b2_len = p.bytes_2.len() as u16;
					(p2, 0u16, b2_len, p.bytes_2, Some(p.page))
				}),
			];
			for (pg_addr, off, code_len, bytes, partner_page) in regs.into_iter().flatten() {
				let first_on_page = match self.by_page.entry(pg_addr) {
					std::collections::hash_map::Entry::Occupied(mut occ) => {
						occ.get_mut().push(PageBlock { key, off, code_len, bytes, partner_page });
						false
					}
					std::collections::hash_map::Entry::Vacant(vac) => {
						vac.insert(vec![PageBlock { key, off, code_len, bytes, partner_page }]);
						true
					}
				};
				self.new_blocks.push((pg_addr, off, code_len));
				if let Some(cb) = st.on_code_install {
					unsafe { cb(st.bus_ctx, pg_addr, off, code_len) };
				}
				if first_on_page {
					let pg = pg_addr >> 12;
					if !st.code_watch.is_null() && pg < st.code_watch_pages {
						unsafe {
							let byte = st.code_watch.add((pg >> 3) as usize);
							*byte |= 1u8 << (pg & 7);
						}
					}
					if !st.tlb_w.is_null() && !std::ptr::eq(st.tlb_w, EMPTY_TLB.as_ptr()) {
						// Prevent same-slice direct RAM writes from bypassing SMC detection on a newly watched page.
						unsafe {
							let tlb = std::slice::from_raw_parts_mut(st.tlb_w, TLB_SIZE);
							if !st.ram_base.is_null() {
								let target_host = (st.ram_base as u64).wrapping_add(pg_addr);
								for e in tlb {
									if e.tag != u64::MAX && e.tag.wrapping_add(e.addend) == target_host {
										e.tag = u64::MAX;
									}
								}
							} else {
								for e in tlb {
									e.tag = u64::MAX;
								}
							}
						}
					}
				}
			}
		}
		if let Some(list) = self.waiting.remove(&key) {
			for s in list {
				unsafe { (*s).fill(f, len) };
				self.incoming.entry(key).or_default().push(s);
				self.stats.linked_slots += 1;
			}
		}
		for (i, target) in slots.into_iter().enumerate() {
			let Some(target) = target else {
				continue;
			};
			let tkey = Key { rip: target, ..key };
			let p: *const Slot = unsafe { slot_base.add(i) };
			if let Some(&Entry::Compiled(tf, tl)) = self.states.get(&tkey) {
				unsafe { (*p).fill(tf, tl) };
				self.incoming.entry(tkey).or_default().push(p);
				self.stats.linked_slots += 1;
			} else {
				self.waiting.entry(tkey).or_default().push(p);
			}
		}
		(f, len)
	}

	/// Installs the blocks the workers finished. A block whose code bytes changed since it
	/// was planned (or that was planned before a flush) is dropped and planned again later.
	fn install_finished(&mut self, st: &JitState) {
		let Some(pool) = &self.pool else { return };
		if !pool.done_ready.load(Ordering::Acquire) {
			return;
		}
		pool.done_ready.swap(false, Ordering::AcqRel);
		let done: Vec<Done> = pool.done.try_iter().collect();
		if done.is_empty() {
			return;
		}
		let t_fin = std::time::Instant::now();
		let prev_finalize = self.stats.finalize_ns;
		self.in_flight = self.in_flight.saturating_sub(done.len());
		for d in done {
			if d.epoch != self.epoch {
				continue;
			}
			if matches!(self.states.get(&d.key), Some(Entry::Queued)) {
				self.states.remove(&d.key);
				self.queued_count = self.queued_count.saturating_sub(1);
			}
			for k in self.inner_of.remove(&d.key).unwrap_or_default() {
				if let Some(Entry::Interior(n)) = self.states.get_mut(&k) {
					if *n <= 1 {
						self.states.remove(&k);
					} else {
						*n -= 1;
					}
				}
			}
			self.generation += 1;
			let Some(block) = d.block else {
				self.mark_unsupported(d.key);
				continue;
			};
			if let (Some(p), Some(r)) = (&d.page, st.phys_read) {
				if p.page != d.key.page {
					continue;
				}
				let n = p.bytes.len();
				let mut matched = true;
				if n <= 4096 {
					let mut now = [0u8; 4096];
					unsafe { r(st.bus_ctx, p.page + p.off as u64, now.as_mut_ptr(), n as u32) };
					if now[..n] != p.bytes[..] {
						matched = false;
					}
				} else {
					let mut now = vec![0u8; n];
					unsafe { r(st.bus_ctx, p.page + p.off as u64, now.as_mut_ptr(), n as u32) };
					if now != p.bytes {
						matched = false;
					}
				}
				if matched
					&& let Some(p2) = p.page_2
					&& !p.bytes_2.is_empty()
				{
					let mut now2 = [0u8; 16];
					let n2 = p.bytes_2.len();
					unsafe { r(st.bus_ctx, p2, now2.as_mut_ptr(), n2 as u32) };
					if now2[..n2] != p.bytes_2[..] {
						matched = false;
					}
				}
				if !matched {
					continue;
				}
			}
			self.stats.codegen_ns += d.codegen_ns;
			self.stats.translate_ns += d.translate_ns;
			// Background worker compile time is summed CPU across worker threads, not guest wall stall.
			self.stats.worker_compile_ns += d.codegen_ns + d.translate_ns;
			self.install(st, d.key, &block, d.page, true);
		}
		let fin_total = t_fin.elapsed().as_nanos() as u64;
		let already = self.stats.finalize_ns.saturating_sub(prev_finalize);
		self.stats.host_stall_ns = self.stats.host_stall_ns.saturating_add(fin_total.saturating_sub(already));
	}

	/// Waits for every queued block (aot-compile wants all of them).
	pub fn drain(&mut self, st: &JitState) {
		while self.queued_count > 0 {
			std::thread::sleep(std::time::Duration::from_millis(1));
			self.install_finished(st);
		}
	}

	/// Machine mode: a block from the AOT cache for this address whose recorded bytes match
	/// the guest's current code bytes.
	fn from_aot(&mut self, st: &JitState, key: Key) -> Option<(BlockFn, u64)> {
		if self.is_volatile_page(key.page) {
			return None;
		}
		let db = self.aot.clone()?;
		let r = st.phys_read?;
		let mut stack_buf = [0u8; 4096];
		let mut heap_buf = Vec::new();
		let mut p2_phys: Option<u64> = None;
		let t_decode = std::time::Instant::now();
		let c = db.find_view_p2(
			&key,
			|off, bytes| {
				if off as usize + bytes.len() > 0x1000 {
					return false;
				}
				let now: &mut [u8] = if bytes.len() <= stack_buf.len() {
					&mut stack_buf[..bytes.len()]
				} else {
					heap_buf.resize(bytes.len(), 0);
					&mut heap_buf
				};
				unsafe { r(st.bus_ctx, st.code_page + off as u64, now.as_mut_ptr(), now.len() as u32) };
				now == bytes
			},
			|bytes_2| {
				if bytes_2.is_empty() {
					p2_phys = None;
					return true;
				}
				let Some(x) = st.code_xlate else { return false };
				let lmask = if st.mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
				let lin_p1 = st.seg_base[CS].wrapping_add(key.rip) & lmask;
				let lin_p2 = (lin_p1 & !0xFFF).wrapping_add(0x1000) & lmask;
				let phys2 = unsafe { x(st.bus_ctx, lin_p2) };
				if phys2 == u64::MAX {
					return false;
				}
				let phys2 = phys2 & !0xFFF;
				let mut now2 = [0u8; 14];
				let n2 = bytes_2.len();
				if n2 > now2.len() {
					return false;
				}
				unsafe { r(st.bus_ctx, phys2, now2.as_mut_ptr(), n2 as u32) };
				if &now2[..n2] != bytes_2 {
					return false;
				}
				p2_phys = Some(phys2);
				true
			},
		);
		let Some(c) = c else {
			let d_ns = t_decode.elapsed().as_nanos() as u64;
			self.stats.aot_decode_ns += d_ns;
			self.stats.host_stall_ns = self.stats.host_stall_ns.saturating_add(d_ns);
			return None;
		};
		if p2_phys.is_some_and(|p2| self.is_volatile_page(p2)) {
			let d_ns = t_decode.elapsed().as_nanos() as u64;
			self.stats.aot_decode_ns += d_ns;
			self.stats.host_stall_ns = self.stats.host_stall_ns.saturating_add(d_ns);
			return None;
		}
		let code = c.decode_code();
		let d_ns = t_decode.elapsed().as_nanos() as u64;
		self.stats.aot_decode_ns += d_ns;
		self.stats.host_stall_ns = self.stats.host_stall_ns.saturating_add(d_ns);
		let code = code?;
		self.stats.aot_hits += 1;
		let page = PageInfo { page: st.code_page, off: c.off, code_len: c.code_len, bytes: c.bytes.to_vec(), page_2: p2_phys, bytes_2: c.bytes_2.to_vec(), no_aot: false };
		Some(self.install_raw(st, key, &code, c.align, c.len, c.slots_len(), c.relocs(), c.slots(), Some(page), None))
	}

	/// Attaches an AOT cache (machine mode). Blocks compiled from now on are recorded for
	/// [`Jit::take_aot_records`].
	pub fn set_aot(&mut self, db: std::sync::Arc<aot::Db>) {
		self.aot = Some(db);
	}

	/// Detaches any attached AOT cache.
	pub fn clear_aot(&mut self) {
		self.aot = None;
	}

	/// The AOT cache version for this host and these options.
	pub fn aot_version(&self) -> u64 {
		let flags: Vec<String> = self.isa.isa_flags().iter().map(|v| v.to_string()).collect();
		aot::version_with_codegen_opts(
			&flags.join(","),
			self.opts.amd,
			self.opts.fastmem,
			self.opt_level,
			compile::max_region_blocks(),
			compile::region_back_window(),
			compile::region_fwd_window(),
		)
	}

	/// Changes whenever a stable miss at some address could turn into a hit (see `generation`).
	pub fn generation(&self) -> u64 {
		self.generation
	}

	/// Changes on every block install or flush.
	pub fn install_generation(&self) -> u64 {
		self.install_gen
	}

	/// Changes only when compiled code is removed (`flush` or `page_written`).
	pub fn inval_generation(&self) -> u64 {
		self.inval_gen
	}

	/// The last run() ended Cold or Unsupported for a reason that holds until
	/// [`Jit::generation`] changes: the address is unsupported or its block is compiling
	/// (false for a block that is only not hot yet).
	pub fn miss_is_stable(&self) -> bool {
		!self.cold || self.was_queued
	}

	/// Remaining cold hits before compilation after the last `run()` returned Cold.
	#[cfg(feature = "machine")]
	pub(crate) fn cold_remaining(&self) -> u16 {
		self.cold_remaining
	}

	/// Returns true when at least one background compile worker has finished a job waiting to install.
	#[cfg(feature = "machine")]
	#[inline(always)]
	pub(crate) fn has_done_ready(&self) -> bool {
		self.in_flight > 0 && self.pool.as_ref().is_some_and(|p| p.done_ready.load(Ordering::Acquire))
	}

	/// Drains completed background compiles and rechecks `key` without entering `Jit::run()`.
	#[cfg(feature = "machine")]
	pub(crate) fn drain_ready_and_check(&mut self, st: &JitState, key: Key) -> Precheck {
		if self.in_flight > 0 {
			self.install_finished(st);
		}
		match self.states.get(&key) {
			Some(Entry::Compiled(_, _)) => Precheck::RunJit,
			Some(Entry::Unsupported) => Precheck::StableMiss,
			Some(Entry::Queued | Entry::Interior(_)) => Precheck::QueuedMiss,
			_ => Precheck::RunJit,
		}
	}

	/// True when the last `run()` returned `Exit::Cold` because the block was queued or interior.
	#[cfg(feature = "machine")]
	#[inline(always)]
	pub(crate) fn was_queued(&self) -> bool {
		self.was_queued
	}

	/// Fast pre-prologue check in machine mode before copying `JitState` or setting up TLB slots.
	#[cfg(feature = "machine")]
	pub(crate) fn precheck_machine(&mut self, key: Key, bonus_heat: u32) -> Precheck {
		use std::collections::hash_map::Entry as MapEntry;
		let volatile = self.is_volatile_page(key.page);
		let hot = self.hot_threshold(key.page);
		match self.states.entry(key) {
			MapEntry::Occupied(mut occ) => match occ.get_mut() {
				Entry::Compiled(_, _) => Precheck::RunJit,
				Entry::Unsupported => Precheck::StableMiss,
				Entry::Queued | Entry::Interior(_) => {
					// Only enter `Jit::block` to drain `install_finished` once a worker has finished a job.
					if self.has_done_ready() { Precheck::QueuedCheck } else { Precheck::QueuedMiss }
				}
				Entry::Cold(h) => {
					if hot > 1 {
						*h = h.saturating_add(bonus_heat).saturating_add(1);
						if *h < hot {
							let remaining = (hot - 1 - *h).min(u16::MAX as u32) as u16;
							return Precheck::Cold { remaining };
						}
						// Leave at hot - 1 so `Jit::block()` or `try_enqueue_hot_machine()` handles compile.
						*h = hot - 1;
					}
					if self.pool.is_some() && !self.has_done_ready() {
						let in_aot = !volatile && self.aot.as_ref().is_some_and(|db| db.contains_key(&key));
						if !in_aot {
							return Precheck::CompileHot;
						}
					}
					Precheck::RunJit
				}
			},
			MapEntry::Vacant(vac) => {
				if !volatile {
					if let Some(db) = &self.aot {
						if db.contains_key(&key) {
							return Precheck::RunJit;
						}
					}
				}
				if hot > 1 {
					let h = bonus_heat.saturating_add(1);
					if h < hot {
						vac.insert(Entry::Cold(h));
						let remaining = (hot - 1 - h).min(u16::MAX as u32) as u16;
						return Precheck::Cold { remaining };
					}
					// Leave at hot - 1 so `Jit::block()` or `try_enqueue_hot_machine()` handles compile.
					vac.insert(Entry::Cold(hot - 1));
				} else {
					vac.insert(Entry::Cold(0));
				}
				if self.pool.is_some() && !self.has_done_ready() {
					return Precheck::CompileHot;
				}
				Precheck::RunJit
			}
		}
	}

	/// When `self.pool` is active and a cold block just reached `opts.hot`, plans and enqueues it
	/// directly without entering `jit.run()` or copying the full `JitState`.
	/// Returns `true` if queued or marked unsupported, `false` to fall back to `RunJit`.
	#[cfg(feature = "machine")]
	pub(crate) fn try_enqueue_hot_machine(&mut self, key: Key, st: &mut JitState) -> bool {
		st.code_page = key.page;
		if self.pool.is_none() || self.has_done_ready() {
			return false;
		}
		if !matches!(self.states.get(&key), Some(Entry::Cold(_))) {
			return false;
		}
		if !self.is_volatile_page(key.page) {
			if let Some(db) = &self.aot {
				if db.contains_key(&key) {
					return false;
				}
			}
		}
		let t0 = std::time::Instant::now();
		let Some(plan) = compile::plan(st, &self.opts) else {
			trace_unsupported_site(key, st);
			self.mark_unsupported(key);
			self.stats.unsupported += 1;
			return true;
		};
		let plan_ns = t0.elapsed().as_nanos() as u64;
		self.stats.plan_ns += plan_ns;
		self.stats.host_stall_ns = self.stats.host_stall_ns.saturating_add(plan_ns);
		let page = if self.opts.machine { Some(page_info(st, &plan)) } else { None };
		let inp = compile::TrInput::of(st);
		if let Some(pool) = &self.pool {
			if !matches!(self.states.insert(key, Entry::Queued), Some(Entry::Queued)) {
				self.queued_count += 1;
			}
			let inner: Vec<Key> = plan
				.blocks
				.iter()
				.flat_map(|bb| bb.insns.iter())
				.filter(|i| i.ip != key.rip)
				.map(|i| Key { rip: i.ip, ..key })
				.collect();
			for k in &inner {
				match self.states.get_mut(k) {
					Some(Entry::Interior(n)) => *n = n.saturating_add(1),
					Some(Entry::Compiled(_, _) | Entry::Unsupported | Entry::Queued) => {}
					Some(Entry::Cold(_)) | None => {
						self.states.insert(*k, Entry::Interior(1));
					}
				}
			}
			self.inner_of.insert(key, inner);
			pool.send(Job { key, epoch: self.epoch, opts: self.opts, plan, inp, page });
			self.in_flight += 1;
			self.cold = true;
			self.was_queued = true;
			return true;
		}
		false
	}

	/// Blocks compiled and not yet taken by [`Jit::take_aot_records`].
	pub fn aot_pending(&self) -> usize {
		self.aot_new.len()
	}

	/// Returns and clears guest-thread JIT overhead nanoseconds accumulated since the last call.
	pub fn take_host_stall_ns(&mut self) -> u64 {
		std::mem::take(&mut self.stats.host_stall_ns)
	}

	/// Number of jobs currently queued on background compile workers and not yet drained.
	pub fn in_flight(&self) -> usize {
		self.in_flight
	}

	/// Blocks compiled in this process since the last call, for writing back to the cache.
	pub fn take_aot_records(&mut self) -> Vec<aot::Record> {
		std::mem::take(&mut self.aot_new)
	}

	/// Blocks compiled since the last call (machine mode) as (physical page, offset, length),
	/// for the caller's write watch.
	pub fn take_new_blocks(&mut self) -> Vec<(u64, u16, u16)> {
		std::mem::take(&mut self.new_blocks)
	}

	/// Machine mode: page `page` (physical) was written and now holds `now`. Drops the blocks
	/// whose code bytes changed, unlinks every exit that led into them, and forgets which of
	/// the page's addresses were unsupported. Returns None when every block still matches,
	/// else the byte ranges of the blocks that remain (empty: nothing left to watch).
	pub fn page_written(&mut self, page: u64, now: &[u8]) -> Option<Vec<(u16, u16)>> {
		let Some(list) = self.by_page.get(&page) else { return Some(Vec::new()) };
		let same = |b: &PageBlock| now.get(b.off as usize..b.off as usize + b.bytes.len()) == Some(&b.bytes[..]);
		if list.iter().all(same) {
			return None;
		}
		if let Some(keys) = self.unsupported_by_page.remove(&page) {
			for k in keys {
				if matches!(self.states.get(&k), Some(Entry::Unsupported)) {
					self.states.remove(&k);
				}
			}
		}
		self.generation += 1;
		self.install_gen += 1;
		self.inval_gen += 1;
		let list = self.by_page.remove(&page).unwrap();
		let mut keep = Vec::new();
		for b in list {
			if same(&b) {
				keep.push(b);
				continue;
			}
			if matches!(self.states.get(&b.key), Some(Entry::Compiled(_, _))) {
				self.states.remove(&b.key);
				self.live_blocks_count = self.live_blocks_count.saturating_sub(1);
				self.stats.invalidated += 1;
			}
			if let Some(partner) = b.partner_page
				&& partner != page
				&& let Some(plist) = self.by_page.get_mut(&partner)
			{
				plist.retain(|pb| pb.key != b.key);
				if plist.is_empty() {
					self.by_page.remove(&partner);
				}
			}
			for s in self.incoming.remove(&b.key).unwrap_or_default() {
				unsafe {
					(*s).len.store(u64::MAX, Ordering::Release);
					(*s).f.store(0, Ordering::Release);
				}
				self.waiting.entry(b.key).or_default().push(s);
			}
		}
		let ranges = keep.iter().map(|b| (b.off, b.code_len)).collect();
		if !keep.is_empty() {
			self.by_page.insert(page, keep);
		}
		Some(ranges)
	}

	/// Machine mode: drops every compiled block touching physical `page`. Used when a burst
	/// of back-to-back SMC writes hits one page (for example Win 1.01 DISPLAY.DRV building
	/// stack BitBlt stubs on SS=0x147B page 0x15000) so the writer finishes without one
	/// TrampFault round-trip per remaining compiled block.
	pub fn drop_page(&mut self, page: u64) {
		if let Some(keys) = self.unsupported_by_page.remove(&page) {
			for k in keys {
				if matches!(self.states.get(&k), Some(Entry::Unsupported)) {
					self.states.remove(&k);
				}
			}
		}
		let Some(list) = self.by_page.remove(&page) else { return };
		let drops = self.smc_drops.entry(page).or_insert(0);
		*drops = drops.saturating_add(1);
		self.generation += 1;
		self.install_gen += 1;
		self.inval_gen += 1;
		for b in list {
			if matches!(self.states.get(&b.key), Some(Entry::Compiled(_, _))) {
				self.states.remove(&b.key);
				self.live_blocks_count = self.live_blocks_count.saturating_sub(1);
				self.stats.invalidated += 1;
			}
			if let Some(partner) = b.partner_page
				&& partner != page
				&& let Some(plist) = self.by_page.get_mut(&partner)
			{
				plist.retain(|pb| pb.key != b.key);
				if plist.is_empty() {
					self.by_page.remove(&partner);
				}
			}
			for s in self.incoming.remove(&b.key).unwrap_or_default() {
				unsafe {
					(*s).len.store(u64::MAX, Ordering::Release);
					(*s).f.store(0, Ordering::Release);
				}
				self.waiting.entry(b.key).or_default().push(s);
			}
		}
	}

	#[inline(always)]
	fn is_volatile_page(&self, page: u64) -> bool {
		const VOLATILE_SMC_DROPS: u32 = 4;
		self.smc_drops.get(&page).copied().unwrap_or(0) >= VOLATILE_SMC_DROPS
	}

	/// Raises the compile threshold on volatile SMC pages so throwaway code-gen stubs
	/// do not flood background workers or repeatedly evict shared stack pages from tlb_w.
	#[inline(always)]
	fn hot_threshold(&self, page: u64) -> u32 {
		let mut hot = self.opts.hot;
		if hot > 1 && self.is_volatile_page(page) {
			return hot.saturating_mul(4).max(256);
		}
		// Apply backpressure when background workers backlog (e.g. 105k BlockQueued exits on
		// tiny7 Calc 42 / 36.6 s compile bursts on IE8 at warm HOT=16) so only genuinely hot
		// blocks enter the queue until in_flight drains below 256.
		// Ramp smoothly for warm HOT=4 (4 -> 16 -> 64 -> 256) while keeping HOT=16 unchanged
		// (16 -> 64 -> 256) so brief 256-511 job bursts do not jump 16x from 4 to 64.
		if hot > 1 && self.pool.is_some() {
			if self.in_flight >= 1024 {
				hot = hot.max(256);
			} else if self.in_flight >= 512 {
				hot = hot.max(64);
			} else if self.in_flight >= 256 {
				hot = hot.saturating_mul(4).max(16);
			}
		}
		hot
	}

	/// True when background worker backlog is raising `hot_threshold()` above `opts.hot`.
	#[cfg(feature = "machine")]
	#[inline(always)]
	pub(crate) fn is_backpressured(&self) -> bool {
		self.opts.hot > 1 && self.pool.is_some() && self.in_flight >= 256
	}

	/// Blocks currently compiled (machine mode bounds code memory with a full flush).
	pub fn live_blocks(&self) -> usize {
		self.live_blocks_count
	}

	pub fn last_exit_cause(&self) -> ExitCause {
		self.last_exit_cause
	}

	/// Total bytes held in bump-allocated RWX `CodeArena` slabs (bounds SMC re-map churn).
	pub fn arena_bytes(&self) -> usize {
		self.arena.bytes()
	}

	/// Runs compiled code from `st.rip` until the budget is spent, a fault, or an instruction
	/// the compiler does not handle. The instructions retired are the budget consumed; it
	/// never goes below zero, because a block only starts when the budget covers all of it
	/// (Exit::Budget can leave up to one block's length unspent).
	pub fn run(&mut self, st: &mut JitState) -> Exit {
		let tramp = self.trampoline.unwrap();
		// a slot left from before a flush may be gone
		st.ic_slot = 0;
		// Keep the RAS valid across non-global CR3 switches when CR4.PGE preserves all cached
		// global entries in the active slot, while resetting on CS base/limit or CPL changes
		// (cur_jmp_key excludes CS base/limit for !is64 so Win16 far calls do not bump jmp_gen).
		let ras_cs_key = if st.mode == 64 {
			st.seg_base[CS]
		} else {
			(st.seg_base[CS] & 0xFFFF_FFFF) | ((st.seg_limit[CS] as u64) << 32)
		};
		let ras_ctx = (st.jmp_gen, st.tlb_r as usize, self.inval_gen, st.tlb_global_epoch, ras_cs_key, st.cpl);
		if self.last_ras_ctx != ras_ctx {
			st.ras[0].slot = 0;
			st.ras_top = 0;
			self.last_ras_ctx = ras_ctx;
		}
		let reset_xmm_ptr = st.xmm_ptr.is_null();
		if reset_xmm_ptr {
			st.xmm_ptr = st.xmm.as_mut_ptr();
			st.ymm_zero_mask = 0;
		}
		let reset_ymmh_ptr = st.ymmh_ptr.is_null();
		if reset_ymmh_ptr {
			st.ymmh_ptr = st.ymmh.as_mut_ptr();
		}
		let mut last_lin_page = u64::MAX;
		let mut last_phys_page = 0u64;
		let has_jmp_cache = !st.jmp_cache.is_null() && !std::ptr::eq(st.jmp_cache, EMPTY_JMP_CACHE.as_ptr());
		// Evict a bailing entry on exit code 3 so hot_jmp_hit does not bypass MissFast.
		let evict_jmp_cache = |st: &mut JitState| {
			let cs_base = if st.mode == 64 {
				st.seg_base[CS]
			} else {
				(st.seg_base[CS] & 0xFFFF_FFFF) | ((st.seg_limit[CS] as u64) << 32)
			};
			let set = ((st.rip ^ cs_base ^ (st.rip >> JMP_CACHE_SET_BITS)) & JMP_CACHE_SET_MASK) as usize;
			unsafe {
				let base = st.jmp_cache.add(set * JMP_CACHE_WAYS);
				if (*base).rip == st.rip && (*base).cs_base == cs_base {
					(*base).epoch = 0;
				}
				if (*base.add(1)).rip == st.rip && (*base.add(1)).cs_base == cs_base {
					(*base.add(1)).epoch = 0;
				}
			}
		};
		let exit = loop {
			if st.budget <= 0 {
				st.ic_slot = 0;
				self.last_exit_cause = ExitCause::BudgetZero;
				break Exit::Budget;
			}
			if self.in_flight > 0 {
				self.install_finished(st);
			}
			// 2-way set-associative block dispatch fast path: avoids code_xlate, Key::of, and HashMap lookup
			// when the target block is already cached for the active architectural epoch.
			if has_jmp_cache && st.jmp_gen != 0 {
				let cs_base = if st.mode == 64 {
					st.seg_base[CS]
				} else {
					(st.seg_base[CS] & 0xFFFF_FFFF) | ((st.seg_limit[CS] as u64) << 32)
				};
				// Bit 31 of JmpEntry.len stores ss_big for !is64 so 16-bit PM MOV SS.big flips chain in place.
				let ss_bit = if st.mode != 64 && st.ss_big != 0 { 0x8000_0000u32 } else { 0 };
				let set = ((st.rip ^ cs_base ^ (st.rip >> JMP_CACHE_SET_BITS)) & JMP_CACHE_SET_MASK) as usize;
				let base = unsafe { st.jmp_cache.add(set * JMP_CACHE_WAYS) };
				let ent0 = unsafe { *base };
				let gen32 = st.jmp_gen as u32;
				let hit = if ent0.rip == st.rip && ent0.cs_base == cs_base && ent0.epoch == gen32 && (ent0.len & 0x8000_0000) == ss_bit {
					Some(ent0)
				} else {
					let ent1 = unsafe { *base.add(1) };
					if ent1.rip == st.rip && ent1.cs_base == cs_base && ent1.epoch == gen32 && (ent1.len & 0x8000_0000) == ss_bit { Some(ent1) } else { None }
				};
				if let Some(ent) = hit {
					let ent_len = (ent.len & 0x7FFF_FFFF) as u64;
					if ent_len as i64 > st.budget {
						self.cold = false;
						self.was_queued = false;
						st.ic_slot = 0;
						self.last_exit_cause = ExitCause::BudgetJmpCacheTooBig;
						break Exit::Budget;
					}
					let f = ent.f as BlockFn;
					if st.ic_slot != 0 {
						let s = st.ic_slot as *const Slot;
						unsafe {
							(*s).len.store(u64::MAX, Ordering::Release);
							(*s).rip.store(st.rip, Ordering::Release);
							(*s).fill(f, ent_len);
						}
						st.ic_slot = 0;
					}
					self.stats.dispatches += 1;
					let code = unsafe { tramp(st, f) };
					if code == 1 {
						st.ic_slot = 0;
						self.last_exit_cause = ExitCause::TrampFault;
						break Exit::Fault(st.fault as u8);
					}
					if code == 2 {
						st.ic_slot = 0;
						self.last_exit_cause = ExitCause::TrampCode2;
						break Exit::Budget;
					}
					if code == 3 {
						trace_tramp3_site(st);
						if has_jmp_cache {
							evict_jmp_cache(st);
						}
						st.ic_slot = 0;
						self.last_exit_cause = ExitCause::TrampCode3;
						break Exit::Unsupported;
					}
					continue;
				}
			}
			if let Some(x) = st.code_xlate {
				let mut lin = st.seg_base[CS].wrapping_add(st.rip);
				if st.mode != 64 {
					lin &= 0xFFFF_FFFF;
				}
				let lp = lin & !0xFFF;
				if lp == last_lin_page {
					st.code_page = last_phys_page;
				} else {
					let phys = unsafe { x(st.bus_ctx, lin) };
					if phys == u64::MAX {
						st.ic_slot = 0;
						self.last_exit_cause = ExitCause::CodeXlateFault;
						break Exit::Fault(14);
					}
					last_lin_page = lp;
					last_phys_page = phys & !0xFFF;
					st.code_page = last_phys_page;
				}
			}
			let Some((f, len)) = self.block(st) else {
				st.ic_slot = 0;
				break if self.cold {
					if !matches!(self.last_exit_cause, ExitCause::BlockQueued | ExitCause::BlockInterior) {
						self.last_exit_cause = ExitCause::BlockCold;
					}
					Exit::Cold
				} else {
					self.last_exit_cause = ExitCause::BlockUnsupported;
					Exit::Unsupported
				};
			};
			// a block runs whole or not at all, so it must fit in what is left of the budget
			if len as i64 > st.budget {
				st.ic_slot = 0;
				self.last_exit_cause = ExitCause::BudgetBlockTooBig;
				break Exit::Budget;
			}
			if has_jmp_cache && len < 0x8000_0000 {
				let cs_base = if st.mode == 64 {
					st.seg_base[CS]
				} else {
					(st.seg_base[CS] & 0xFFFF_FFFF) | ((st.seg_limit[CS] as u64) << 32)
				};
				let ss_bit = if st.mode != 64 && st.ss_big != 0 { 0x8000_0000u32 } else { 0 };
				let set = ((st.rip ^ cs_base ^ (st.rip >> JMP_CACHE_SET_BITS)) & JMP_CACHE_SET_MASK) as usize;
				let base = unsafe { st.jmp_cache.add(set * JMP_CACHE_WAYS) };
				let gen32 = st.jmp_gen as u32;
				let entry = JmpEntry { rip: st.rip, f: f as u64, cs_base, len: (len as u32) | ss_bit, epoch: gen32 };
				unsafe {
					if (*base).epoch != gen32 {
						*base = entry;
					} else if (*base.add(1)).epoch != gen32 {
						*base.add(1) = entry;
					} else {
						let way = (self.stats.dispatches as usize) & 1;
						*base.add(way) = entry;
					}
				}
			}
			if st.ic_slot != 0 {
				let s = st.ic_slot as *const Slot;
				unsafe {
					(*s).len.store(u64::MAX, Ordering::Release);
					(*s).rip.store(st.rip, Ordering::Release);
					(*s).fill(f, len);
				}
				st.ic_slot = 0;
			}
			self.stats.dispatches += 1;
			let code = unsafe { tramp(st, f) };
			if code == 1 {
				st.ic_slot = 0;
				self.last_exit_cause = ExitCause::TrampFault;
				break Exit::Fault(st.fault as u8);
			}
			if code == 2 {
				st.ic_slot = 0;
				self.last_exit_cause = ExitCause::TrampCode2;
				break Exit::Budget;
			}
			if code == 3 {
				trace_tramp3_site(st);
				if has_jmp_cache {
					evict_jmp_cache(st);
				}
				st.ic_slot = 0;
				self.last_exit_cause = ExitCause::TrampCode3;
				break Exit::Unsupported;
			}
		};
		if reset_xmm_ptr {
			st.xmm_ptr = std::ptr::null_mut();
			let mut mask = st.ymm_zero_mask;
			while mask != 0 {
				let r = mask.trailing_zeros() as usize;
				st.ymmh[r] = 0;
				mask &= mask - 1;
			}
			st.ymm_zero_mask = 0;
		}
		if reset_ymmh_ptr {
			st.ymmh_ptr = std::ptr::null_mut();
		}
		exit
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
				self.seg_sel[i] = c.seg[i].selector;
			}
			self.ss_big = c.seg[SS].big as u32;
			self.cpl = c.sys.cpl as u32;
			self.cr0 = c.sys.cr0;
			self.cr2 = c.sys.cr2;
			self.cr3 = c.sys.cr3;
			self.cr4 = c.sys.cr4;
			self.cr8 = c.sys.cr8;
			self.inhibit = c.sys.inhibit as u32;
			self.xcr0 = c.sys.xcr0;
			self.mxcsr = c.fpu.mxcsr;
			self.xmm = c.fpu.xmm;
			if (c.sys.cr4 & (1 << 18)) != 0 && (c.sys.xcr0 & 6) == 6 {
				self.ymmh = c.fpu.ymmh;
			}
			self.ymm_zero_mask = 0;
			for i in 0..8 {
				self.mmx[i] = c.fpu.st[i].m;
				self.fpu_se[i] = c.fpu.st[i].se;
			}
			self.fpu_tag = c.fpu.tag;
			self.fpu_sw = c.fpu.sw;
			self.fpu_cw = c.fpu.cw;
			self.fpu_top = c.fpu.top;
			self.mmx_written = 0;
			self.mmx_dirty = 0;
			self.x87_dirty = 0;
			self.fpu_loaded = 1;
		}

		/// Writes registers, RIP and the materialized flags back into a vibe-cpu interpreter.
		pub fn store_cpu(&self, c: &mut vibe_cpu::Cpu) {
			c.gpr = self.gpr;
			c.rip = self.rip;
			c.rflags = self.flags();
			c.sys.cr0 = self.cr0;
			c.sys.inhibit = self.inhibit != 0;
			c.fpu.mxcsr = self.mxcsr;
			c.fpu.xmm = self.xmm;
			if (self.cr4 & (1 << 18)) != 0 && (self.xcr0 & 6) == 6 {
				c.fpu.ymmh = self.ymmh;
				let mut mask = self.ymm_zero_mask;
				while mask != 0 {
					let r = mask.trailing_zeros() as usize;
					c.fpu.ymmh[r] = 0;
					mask &= mask - 1;
				}
			}
			if self.x87_dirty != 0 {
				c.fpu.tag = self.fpu_tag;
				c.fpu.sw = self.fpu_sw;
				c.fpu.cw = self.fpu_cw;
				c.fpu.top = self.fpu_top;
				for r in 0..8 {
					c.fpu.st[r].m = self.mmx[r];
					c.fpu.st[r].se = self.fpu_se[r];
				}
			} else if self.mmx_dirty != 0 {
				c.fpu.tag = self.fpu_tag;
				c.fpu.top = self.fpu_top;
				let mut wm = self.mmx_written;
				while wm != 0 {
					let r = wm.trailing_zeros() as usize;
					c.fpu.st[r].m = self.mmx[r];
					c.fpu.st[r].se = 0xFFFF;
					wm &= wm - 1;
				}
			}
		}
	}
}


#[cfg(test)]
mod w14a_tests {
	use super::*;

	#[test]
	fn exit_ret_flat_mode_passes_verifier() {
		let mut code = vec![0xC3u8; 16]; // RET near
		let mut st = JitState::new(16);
		st.rip = 0;
		st.seg_limit[CS] = 0xFFFF;
		st.mem_base = code.as_mut_ptr();
		st.mem_size = code.len() as u64;
		let opts = Options { memory: MemoryModel::Flat, machine: false, link: true, ..Default::default() };
		let plan = compile::plan(&st, &opts).expect("plan ret");
		let inp = compile::TrInput::of(&st);
		let mut flags = settings::builder();
		flags.set("opt_level", "none").unwrap();
		flags.set("enable_verifier", "true").unwrap();
		flags.set("use_colocated_libcalls", "false").unwrap();
		flags.set("is_pic", "false").unwrap();
		flags.set("preserve_frame_pointers", "true").unwrap();
		let isa = cranelift_native::builder().expect("host ISA").finish(settings::Flags::new(flags)).expect("ISA flags");
		let mut ctx = cranelift_codegen::Context::new();
		let mut fctx = FunctionBuilderContext::new();
		let mut times = (0, 0);
		codegen(&*isa, &mut ctx, &mut fctx, &plan, &inp, &opts, &mut times).expect("exit_ret flat mode must pass CLIF verifier and regalloc");
	}
}

#[cfg(test)]
mod w14e_tests {
	use super::*;

	#[test]
	fn mov_ss_real_mode_mem_passes_verifier() {
		unsafe extern "C" fn test_phys_read(ctx: *mut c_void, phys: u64, buf: *mut u8, len: u32) {
			let code = unsafe { &*(ctx as *const Vec<u8>) };
			for i in 0..len as usize {
				let v = code.get(phys as usize + i).copied().unwrap_or(0x90);
				unsafe { *buf.add(i) = v };
			}
		}
		unsafe extern "C" fn test_code_xlate(_ctx: *mut c_void, lin: u64) -> u64 {
			lin
		}
		// Matches Win98 IO.SYS 0x8d860:4260 (`mov ss, cs:[0x3f27]`) that panicked with EntryLivein.
		let mut code = vec![0x2Eu8, 0x8E, 0x16, 0x27, 0x3F, 0xBC, 0xA0, 0x07, 0xFB, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90];
		let mut st = JitState::new(16);
		st.rip = 0;
		st.seg_limit[CS] = 0xFFFF;
		st.seg_limit[SS] = 0xFFFF;
		st.mem_base = code.as_mut_ptr();
		st.mem_size = code.len() as u64;
		st.bus_ctx = (&code as *const Vec<u8>) as *mut c_void;
		st.phys_read = Some(test_phys_read);
		st.code_xlate = Some(test_code_xlate);
		let opts = Options { memory: MemoryModel::Callback, machine: true, link: true, ..Default::default() };
		let plan = compile::plan(&st, &opts).expect("plan mov ss, cs:[0x3f27]");
		let inp = compile::TrInput::of(&st);
		let mut flags = settings::builder();
		flags.set("opt_level", "none").unwrap();
		flags.set("enable_verifier", "true").unwrap();
		flags.set("use_colocated_libcalls", "false").unwrap();
		flags.set("is_pic", "false").unwrap();
		flags.set("preserve_frame_pointers", "true").unwrap();
		let isa = cranelift_native::builder().expect("host ISA").finish(settings::Flags::new(flags)).expect("ISA flags");
		let mut ctx = cranelift_codegen::Context::new();
		let mut fctx = FunctionBuilderContext::new();
		let mut times = (0, 0);
		codegen(&*isa, &mut ctx, &mut fctx, &plan, &inp, &opts, &mut times)
			.expect("mov ss, cs:[mem] must not leak pm_bb cached Values into real_bb");
	}
}

#[cfg(test)]
mod w24_tlb_cache_tests {
	use super::*;
	use std::collections::HashMap;

	fn translate_clif_pm32(code: &[u8]) -> String {
		unsafe extern "C" fn test_phys_read(ctx: *mut c_void, phys: u64, buf: *mut u8, len: u32) {
			let mem = unsafe { &*(ctx as *const Vec<u8>) };
			for i in 0..len as usize {
				let v = mem.get(phys as usize + i).copied().unwrap_or(0x90);
				unsafe { *buf.add(i) = v };
			}
		}
		unsafe extern "C" fn test_code_xlate(_ctx: *mut c_void, lin: u64) -> u64 {
			lin
		}
		let mut mem = code.to_vec();
		mem.resize(mem.len().max(64), 0x90);
		let mut st = JitState::new(32);
		st.cr0 = (1u64 << 0) | (1u64 << 31); // CR0_PE | CR0_PG
		st.rip = 0;
		st.mem_base = mem.as_mut_ptr();
		st.mem_size = mem.len() as u64;
		st.bus_ctx = (&mem as *const Vec<u8>) as *mut c_void;
		st.phys_read = Some(test_phys_read);
		st.code_xlate = Some(test_code_xlate);
		let opts = Options { memory: MemoryModel::Callback, machine: true, link: true, ..Default::default() };
		let plan = compile::plan(&st, &opts).expect("plan pm32 block");
		let inp = compile::TrInput::of(&st);
		let mut flags = settings::builder();
		flags.set("opt_level", "none").unwrap();
		flags.set("enable_verifier", "true").unwrap();
		flags.set("use_colocated_libcalls", "false").unwrap();
		flags.set("is_pic", "false").unwrap();
		flags.set("preserve_frame_pointers", "true").unwrap();
		let isa = cranelift_native::builder().expect("host ISA").finish(settings::Flags::new(flags)).expect("ISA flags");
		let mut ctx = cranelift_codegen::Context::new();
		ctx.func.signature = make_tail_sig();
		let mut fctx = FunctionBuilderContext::new();
		let mut slots = Vec::new();
		compile::translate(&mut ctx.func, &mut fctx, isa.frontend_config(), &plan, &inp, &opts, &mut slots);
		ctx.func.display().to_string()
	}

	fn assert_all_slow_paths_invalidated(clif: &str, expected_page_slots: &[usize], expected_page: u64) {
		let mut consts: HashMap<String, u64> = HashMap::new();
		for line in clif.lines() {
			let t = line.trim();
			if let Some((lhs, rhs)) = t.split_once(" = iconst.i64 ") {
				let clean = rhs.replace('_', "");
				let val = if let Some(h) = clean.strip_prefix("0x") {
					u64::from_str_radix(h, 16).ok()
				} else {
					clean.parse::<u64>().ok()
				};
				if let Some(v) = val {
					consts.insert(lhs.to_string(), v);
				}
			}
		}
		let mut in_slow = false;
		let mut found = 0usize;
		for line in clif.lines() {
			let t = line.trim();
			if t.contains("call_indirect ") {
				in_slow = true;
				continue;
			}
			if in_slow && t.starts_with("jump ") {
				let page_slot = *expected_page_slots
					.get(found)
					.unwrap_or_else(|| panic!("unexpected extra slow path #{found} in CLIF:\n{clif}"));
				let (open, close) = (t.find('(').expect("jump args open"), t.rfind(')').expect("jump args close"));
				let args: Vec<&str> = t[open + 1..close].split(',').map(str::trim).collect();
				assert!(
					args.len() >= page_slot + 2,
					"expected (page, addend) at slots {page_slot}..={} in slow jump: {t}",
					page_slot + 1
				);
				let page = consts.get(args[page_slot]).copied();
				let addend = consts.get(args[page_slot + 1]).copied();
				assert_eq!(
					(page, addend),
					(Some(expected_page), Some(0)),
					"slow path {found} leaked cached (page, addend) in CLIF:\n{clif}"
				);
				found += 1;
				in_slow = false;
			}
		}
		assert_eq!(found, expected_page_slots.len(), "unexpected slow-path count in CLIF:\n{clif}");
	}

	#[test]
	fn cross_page_mem_read_and_write_slow_paths_invalidate_tlb_cache() {
		const INVALID_TLB_PAGE_32: u64 = 0x0000_0001_0000_0001;

		// mem_write + mem_read (push; push; pop sharing BaseTag::Reg(RSP)):
		// every slow path (including the cached cross-page second push and pop) must jump
		// to `done` with (INVALID_TLB_PAGE_32, 0), never the previous page's (page, addend).
		// Explicit `done` param layout: mem_write=(page, addend), mem_read=(val, page, addend).
		let stack_code: [u8; 13] = [
			0x68, 0x22, 0x22, 0x11, 0x11, // push 0x1111_2222
			0x68, 0x44, 0x44, 0x33, 0x33, // push 0x3333_4444
			0x58,                         // pop eax
			0x0F, 0x0B,                   // ud2
		];
		assert_all_slow_paths_invalidated(&translate_clif_pm32(&stack_code), &[0, 0, 1], INVALID_TLB_PAGE_32);

		// mem_read (mov eax, [ebx]; mov ecx, [ebx + 0x1000] sharing BaseTag::Reg(RBX)):
		// second read misses cache and must invalidate (page, addend) on its slow path.
		let read_code: [u8; 10] = [
			0x8B, 0x03,                         // mov eax, [ebx]
			0x8B, 0x8B, 0x00, 0x10, 0x00, 0x00, // mov ecx, [ebx + 0x1000]
			0x0F, 0x0B,                         // ud2
		];
		assert_all_slow_paths_invalidated(&translate_clif_pm32(&read_code), &[1, 1], INVALID_TLB_PAGE_32);

		// mem_read_qwords=(lo, hi, page, addend) and mem_write_block=(page, addend).
		let block_code: [u8; 26] = [
			0xF3, 0x0F, 0x6F, 0x03,                         // movdqu xmm0, [ebx]
			0xF3, 0x0F, 0x6F, 0x8B, 0x00, 0x10, 0x00, 0x00, // movdqu xmm1, [ebx + 0x1000]
			0xF3, 0x0F, 0x7F, 0x03,                         // movdqu [ebx], xmm0
			0xF3, 0x0F, 0x7F, 0x8B, 0x00, 0x10, 0x00, 0x00, // movdqu [ebx + 0x1000], xmm1
			0x0F, 0x0B,                                     // ud2
		];
		assert_all_slow_paths_invalidated(&translate_clif_pm32(&block_code), &[2, 2, 0, 0], INVALID_TLB_PAGE_32);
	}
}
