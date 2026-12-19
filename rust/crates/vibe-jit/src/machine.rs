//! vibe-jit as the block runner of a vibe-dev machine (feature `machine`).
//!
//! [`JitExecutor`] implements `vibe_dev::machine::BlockExecutor`. Each call copies the
//! user-visible CPU state into a [`JitState`], runs compiled blocks for at most the slice
//! budget the machine passes, and copies the state back. Memory goes through callbacks that
//! do what the interpreter does for the same access: the page walk with the CPU's TLB
//! (`System::translate`, Read or Write at the current CPL; SMAP guests stay interpreted), then
//! the board's physical bus. Code is fetched and cached by physical page.
//!
//! Left to the interpreter (the executor returns None and the machine runs one step):
//! anything vibe-jit does not compile (privileged and I/O instructions, segment loads, far
//! transfers, INT, IRET, CLI/STI, POPF, HLT, x87/SSE, the FE 38 BIOS traps), any exception
//! (the compiled code stops before the faulting instruction and the interpreter raises it
//! through the IDT), single-step (TF), V86 mode and armed debug registers.
//!
//! The run stays exactly in step with an interpreter-only run: blocks never retire more than
//! the budget, `icount` (RDTSC) advances by the instructions retired, and two kinds of write
//! are left to the interpreter by reporting them as faults: writes over compiled code bytes
//! (the blocks are dropped before they run again) and writes to devices other than RAM, VGA
//! and the framebuffer (one could raise an interrupt the interpreter must take right after).
//! A watched page written by the interpreter drops only the blocks whose bytes changed.

use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicU64, Ordering};

use vibe_cpu::system::Access;
use vibe_cpu::{Bus, Cpu, Mode};
use vibe_dev::machine::{BlockExecutor, Board};

use crate::{Jit, JitState, JmpEntry, MemoryModel, Options, TlbEntry, JMP_CACHE_SIZE, SS, TLB_MASK, TLB_SIZE};

/// Entries of a block address before it is compiled.
pub const DEFAULT_HOT: u32 = 16;
/// Background compile threads.
pub const DEFAULT_WORKERS: usize = 8;

const TF: u64 = 0x100;
const VM: u64 = 0x2_0000;
const CR4_SMAP: u64 = 1 << 21;

/// Process-wide counters (every executor adds to them).
pub struct MachineStats {
	/// instructions retired in compiled blocks
	pub jit_insns: AtomicU64,
	/// calls that returned None (one interpreter step each)
	pub interp_steps: AtomicU64,
	pub calls: AtomicU64,
	/// full flushes after a write to a page code was compiled from
	pub flushes: AtomicU64,
	pub blocks: AtomicU64,
	pub compile_ns: AtomicU64,
	/// blocks mapped from the AOT cache, cache records loaded, load time, records written
	pub aot_hits: AtomicU64,
	pub aot_loaded: AtomicU64,
	pub aot_load_us: AtomicU64,
	pub aot_written: AtomicU64,
	/// time spent mapping blocks (relocation patching and making the code executable)
	pub install_ns: AtomicU64,
}

pub static STATS: MachineStats = MachineStats {
	jit_insns: AtomicU64::new(0),
	interp_steps: AtomicU64::new(0),
	calls: AtomicU64::new(0),
	flushes: AtomicU64::new(0),
	blocks: AtomicU64::new(0),
	compile_ns: AtomicU64::new(0),
	aot_hits: AtomicU64::new(0),
	aot_loaded: AtomicU64::new(0),
	aot_load_us: AtomicU64::new(0),
	aot_written: AtomicU64::new(0),
	install_ns: AtomicU64::new(0),
};

/// One line for logs: retired in blocks against interpreter steps, blocks, flushes.
pub fn summary() -> String {
	let j = STATS.jit_insns.load(Ordering::Relaxed);
	let i = STATS.interp_steps.load(Ordering::Relaxed);
	let total = (j + i).max(1);
	format!(
		"{} instructions in compiled blocks ({:.1}%) over {} runs, {} interpreter steps, {} blocks compiled in {:.1} ms, {} flushes",
		j,
		j as f64 * 100.0 / total as f64,
		STATS.calls.load(Ordering::Relaxed) - i,
		i,
		STATS.blocks.load(Ordering::Relaxed),
		STATS.compile_ns.load(Ordering::Relaxed) as f64 / 1e6,
		STATS.flushes.load(Ordering::Relaxed)
	) + &format!(
		"; AOT cache: {} records loaded in {:.1} ms, {} blocks mapped from it, {} written; mapping blocks {:.1} ms",
		STATS.aot_loaded.load(Ordering::Relaxed),
		STATS.aot_load_us.load(Ordering::Relaxed) as f64 / 1e3,
		STATS.aot_hits.load(Ordering::Relaxed),
		STATS.aot_written.load(Ordering::Relaxed),
		STATS.install_ns.load(Ordering::Relaxed) as f64 / 1e6
	)
}

/// How a [`JitExecutor`] compiles.
#[derive(Clone, Debug)]
pub struct Config {
	/// entries of a block before it is compiled (1: on first touch)
	pub hot: u32,
	/// background compile threads (0: compile on the guest thread)
	pub workers: usize,
	/// AOT cache directory (None: no cache)
	pub aot: Option<std::path::PathBuf>,
}

impl Default for Config {
	/// VIBE_JIT_HOT, VIBE_JIT_WORKERS and VIBEBOX_CACHE override the defaults; VIBE_JIT_AOT=0
	/// turns the cache off.
	fn default() -> Config {
		fn env<T: std::str::FromStr>(k: &str) -> Option<T> {
			std::env::var(k).ok().and_then(|v| v.parse().ok())
		}
		Config {
			hot: env("VIBE_JIT_HOT").unwrap_or(DEFAULT_HOT),
			workers: env("VIBE_JIT_WORKERS").unwrap_or(DEFAULT_WORKERS),
			aot: if std::env::var("VIBE_JIT_AOT").is_ok_and(|v| v == "0") { None } else { Some(crate::aot::default_dir()) },
		}
	}
}

/// Records written per segment while running; the rest are written when the executor drops.
const AOT_WRITE_EVERY: usize = 4096;

const TLB_DIRTY_CAP: usize = 256;
const TLB_SLOTS: usize = 32;
const VCPU_TRACK: usize = 64;

const CR0_PE: u64 = 1 << 0;
const CR0_WP: u64 = 1 << 16;
const CR0_PG: u64 = 1 << 31;
const CR0_TLB_MASK: u64 = CR0_PE | CR0_WP | CR0_PG;

const CR4_PSE: u64 = 1 << 4;
const CR4_PAE: u64 = 1 << 5;
const CR4_PGE: u64 = 1 << 7;
const CR4_PCIDE: u64 = 1 << 17;
const CR4_SMEP: u64 = 1 << 20;
const CR4_TLB_MASK: u64 = CR4_PSE | CR4_PAE | CR4_PGE | CR4_PCIDE | CR4_SMEP | CR4_SMAP;

const EFER_LMA: u64 = 1 << 10;
const EFER_NXE: u64 = 1 << 11;
const EFER_TLB_MASK: u64 = EFER_LMA | EFER_NXE;

type TlbKey = (u64, u8, u64, u64, u64, bool, usize, usize);
type JmpKey = (u64, u32, u32, u32, u64);

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum PendingTlbAction {
	#[default]
	None,
	Invlpg(u64),
	FlushVcpuSlots,
}

#[derive(Clone, Copy, Default)]
struct VcpuPending {
	pending: bool,
	action: PendingTlbAction,
	last_icount: u64,
}

/// Direct-mapped cache entry for fast-pathing both stable misses (unsupported/queued) and
/// cold blocks before touching TLB slots or copying `JitState`.
#[derive(Clone, Copy)]
struct MissFast {
	tag: u64,
	jit_gen: u64,
	left: u16,
	skipped: u16,
	action: PendingTlbAction,
	cold: bool,
}

impl MissFast {
	const EMPTY: Self = Self {
		tag: u64::MAX,
		jit_gen: 0,
		left: 0,
		skipped: 0,
		action: PendingTlbAction::None,
		cold: false,
	};
}

struct TlbSlot {
	tlb_r: Box<[TlbEntry; TLB_SIZE]>,
	tlb_w: Box<[TlbEntry; TLB_SIZE]>,
	jmp_cache: Box<[JmpEntry; JMP_CACHE_SIZE]>,
	tlb_r_dirty: [u16; TLB_DIRTY_CAP],
	tlb_r_len: usize,
	tlb_w_dirty: [u16; TLB_DIRTY_CAP],
	tlb_w_len: usize,
	tlb_key: TlbKey,
	jmp_key: JmpKey,
	jmp_gen: u64,
	vcpu_mask: u64,
	last_used: u64,
	dirty: bool,
	valid: bool,
}

impl TlbSlot {
	fn new() -> Self {
		TlbSlot {
			tlb_r: Box::new([TlbEntry::EMPTY; TLB_SIZE]),
			tlb_w: Box::new([TlbEntry::EMPTY; TLB_SIZE]),
			jmp_cache: Box::new([JmpEntry::EMPTY; JMP_CACHE_SIZE]),
			tlb_r_dirty: [0; TLB_DIRTY_CAP],
			tlb_r_len: 0,
			tlb_w_dirty: [0; TLB_DIRTY_CAP],
			tlb_w_len: 0,
			tlb_key: (u64::MAX, u8::MAX, 0, 0, 0, false, 0, 0),
			jmp_key: (u64::MAX, 0, 0, 0, u64::MAX),
			jmp_gen: 1,
			vcpu_mask: 0,
			last_used: 0,
			dirty: true,
			valid: false,
		}
	}
}

/// What the memory callbacks reach. The pointers are set for one execute call; the code
/// maps persist.
struct Ctx {
	cpu: *mut Cpu,
	board: *mut Board,
	st: *mut JitState,
	tlb_r: *mut TlbEntry,
	tlb_w: *mut TlbEntry,
	tlb_r_dirty: [u16; TLB_DIRTY_CAP],
	tlb_r_len: usize,
	tlb_w_dirty: [u16; TLB_DIRTY_CAP],
	tlb_w_len: usize,
	/// bytes of each watched physical page that compiled blocks came from (bit per byte)
	code_map: crate::FastMap<u64, Box<[u64; 64]>>,
}

unsafe extern "C" fn fpu_sync_cb(st_ptr: *mut c_void) {
	unsafe {
		let st = &mut *(st_ptr as *mut JitState);
		if st.fpu_loaded != 0 || st.bus_ctx.is_null() {
			return;
		}
		let ctx = &*(st.bus_ctx as *const Ctx);
		let fpu = &(*ctx.cpu).fpu;
		for i in 0..8 {
			st.mmx[i] = fpu.st[i].m;
			st.fpu_se[i] = fpu.st[i].se;
		}
		st.fpu_tag = fpu.tag;
		st.fpu_sw = fpu.sw;
		st.fpu_cw = fpu.cw;
		st.fpu_top = fpu.top;
		st.fpu_loaded = 1;
	}
}

unsafe extern "C" fn on_code_install_cb(bus_ctx: *mut c_void, page: u64) {
	if bus_ctx.is_null() {
		return;
	}
	unsafe {
		let c = &mut *(bus_ctx as *mut Ctx);
		if !c.board.is_null() {
			(*c.board).hw.watch_code_page(page);
		}
		c.code_map.entry(page).or_insert_with(|| Box::new([0u64; 64]));
	}
}

fn overlaps(map: &[u64; 64], off: usize, len: usize) -> bool {
	(off..(off + len).min(0x1000)).any(|i| map[i / 64] & (1 << (i % 64)) != 0)
}

fn mark(map: &mut [u64; 64], off: usize, len: usize) {
	for i in off..(off + len).min(0x1000) {
		map[i / 64] |= 1 << (i % 64);
	}
}

pub struct JitExecutor {
	jit: Option<Jit>,
	st: Box<JitState>,
	ctx: Box<Ctx>,
	blocks_seen: u64,
	compile_ns_seen: u64,
	/// entries before a block is compiled (cold code stays on the interpreter)
	hot: u32,
	/// compile worker threads (0 compiles inline)
	workers: usize,
	aot_dir: Option<std::path::PathBuf>,
	aot_db: Option<std::sync::Arc<crate::aot::Db>>,
	/// VIBE_JIT_PROFILE: count the instructions left to the interpreter, by encoding
	profile: bool,
	misses: HashMap<String, u64>,
	/// direct-mapped cache of stable and cold misses before copying `JitState`
	misses_fast: Box<[MissFast]>,
	/// Per-context software TLB tables and indirect dispatch caches (LRU across vCPUs / CR3 / CPL).
	slots: Vec<TlbSlot>,
	active_slot: usize,
	lru_tick: u64,
	vcpu_pending: [VcpuPending; VCPU_TRACK],
	overflow_pending: bool,
	/// 1-bit-per-4KiB-page watched-code bitmap for unpaged flat-RAM writes.
	code_watch: Vec<u8>,
	/// Cached last fetch code-page translation to skip page walks across calls.
	last_code_lin_page: u64,
	last_code_phys_page: u64,
	last_code_tlb_key: TlbKey,
}

const MISS_SLOTS: usize = 4096;

impl JitExecutor {
	/// Writes the blocks compiled since the last write to the AOT cache.
	pub fn write_aot(&mut self) {
		let (Some(j), Some(db)) = (self.jit.as_mut(), self.aot_db.as_ref()) else { return };
		let recs = j.take_aot_records();
		match db.write(&recs) {
			Ok(path) => {
				STATS.aot_written.fetch_add(recs.len() as u64, Ordering::Relaxed);
				if let Some(p) = path {
					println!("[jit] wrote {} blocks to {}", recs.len(), p.display());
				}
			}
			Err(e) => eprintln!("[jit] AOT cache write failed: {e}"),
		}
	}
}

impl Drop for JitExecutor {
	fn drop(&mut self) {
		self.write_aot();
		if self.profile {
			let mut v: Vec<_> = self.misses.iter().collect();
			v.sort_by(|a, b| b.1.cmp(a.1));
			for (k, n) in v.iter().take(40) {
				eprintln!("[jit] interpreted {n:>9} {k}");
			}
		}
	}
}

// the raw pointers in Ctx and JitState are only set and used inside one execute call
unsafe impl Send for JitExecutor {}

impl Default for JitExecutor {
	fn default() -> Self {
		Self::new()
	}
}

impl JitExecutor {
	pub fn new() -> JitExecutor {
		Self::with_config(Config::default())
	}

	pub fn with_config(cfg: Config) -> JitExecutor {
		let mut slots: Vec<TlbSlot> = (0..TLB_SLOTS).map(|_| TlbSlot::new()).collect();
		let tlb_r_ptr = slots[0].tlb_r.as_mut_ptr();
		let tlb_w_ptr = slots[0].tlb_w.as_mut_ptr();
		let jmp_cache_ptr = slots[0].jmp_cache.as_mut_ptr();
		let mut st = Box::new(JitState::new(32));
		st.bus_read = Some(bus_read);
		st.bus_write = Some(bus_write);
		st.code_xlate = Some(code_xlate);
		st.phys_read = Some(phys_read);
		st.probe = Some(probe);
		st.seg_load = Some(seg_load);
		st.seg_ver = Some(seg_ver);
		st.tlb_r = tlb_r_ptr;
		st.tlb_w = tlb_w_ptr;
		st.jmp_cache = jmp_cache_ptr;
		st.jmp_gen = 1;
		JitExecutor {
			jit: None,
			st,
			ctx: Box::new(Ctx {
				cpu: std::ptr::null_mut(),
				board: std::ptr::null_mut(),
				st: std::ptr::null_mut(),
				tlb_r: tlb_r_ptr,
				tlb_w: tlb_w_ptr,
				tlb_r_dirty: [0; TLB_DIRTY_CAP],
				tlb_r_len: 0,
				tlb_w_dirty: [0; TLB_DIRTY_CAP],
				tlb_w_len: 0,
				code_map: Default::default(),
			}),
			blocks_seen: 0,
			compile_ns_seen: 0,
			// VIBE_JIT_HOT=N overrides; most XP boot code runs a handful of times and costs
			// more to compile (about 0.3 ms a block) than to interpret
			hot: cfg.hot,
			profile: std::env::var_os("VIBE_JIT_PROFILE").is_some(),
			workers: cfg.workers,
			aot_dir: cfg.aot,
			aot_db: None,
			misses: HashMap::new(),
			misses_fast: vec![MissFast::EMPTY; MISS_SLOTS].into_boxed_slice(),
			slots,
			active_slot: 0,
			lru_tick: 0,
			vcpu_pending: [VcpuPending::default(); VCPU_TRACK],
			overflow_pending: false,
			code_watch: Vec::new(),
			last_code_lin_page: u64::MAX,
			last_code_phys_page: 0,
			last_code_tlb_key: (u64::MAX, u8::MAX, 0, 0, 0, false, 0, 0),
		}
	}

fn set_code_watch(code_watch: &mut Vec<u8>, page: u64, watched: bool) {
	let pg = (page >> 12) as usize;
	let byte_idx = pg >> 3;
	if watched {
		if byte_idx >= code_watch.len() {
			code_watch.resize(byte_idx + 1, 0);
		}
		code_watch[byte_idx] |= 1u8 << (pg & 7);
	} else if byte_idx < code_watch.len() {
		code_watch[byte_idx] &= !(1u8 << (pg & 7));
	}
}

	fn tlb_key_of(cpu: &Cpu, board: &Board) -> TlbKey {
		(
			cpu.sys.cr3,
			cpu.sys.cpl,
			cpu.sys.cr0 & CR0_TLB_MASK,
			cpu.sys.cr4 & CR4_TLB_MASK,
			cpu.sys.efer & EFER_TLB_MASK,
			board.hw.chip.a20,
			board.hw.ram.as_ptr() as usize,
			board.hw.ram.len(),
		)
	}

	fn invalidate_code_page_cache(&mut self) {
		self.last_code_lin_page = u64::MAX;
	}

	fn translate_code_page_cached(&mut self, cpu: &mut Cpu, board: &mut Board, lin: u64) -> Option<u64> {
		let lp = lin & !0xFFF;
		let tlb_key = Self::tlb_key_of(cpu, board);
		if lp == self.last_code_lin_page && self.last_code_tlb_key == tlb_key {
			return Some(self.last_code_phys_page);
		}
		let phys_page = if !cpu.sys.paging() {
			(if board.hw.chip.a20 { lin } else { lin & !0x10_0000 }) & !0xFFF
		} else {
			let cpl = cpu.sys.cpl;
			let cr2 = cpu.sys.cr2;
			match cpu.sys.translate(board, lin, Access::Fetch, cpl) {
				Ok(p) => p & !0xFFF,
				Err(_) => {
					cpu.sys.cr2 = cr2;
					return None;
				}
			}
		};
		self.last_code_lin_page = lp;
		self.last_code_phys_page = phys_page;
		self.last_code_tlb_key = tlb_key;
		Some(phys_page)
	}

	fn mark_all_slots_dirty(&mut self) {
		for s in &mut self.slots {
			s.dirty = true;
		}
		self.invalidate_code_page_cache();
	}

	fn mark_vcpu_slots_dirty(&mut self, apic_id: usize) {
		if apic_id >= VCPU_TRACK {
			self.mark_all_slots_dirty();
			return;
		}
		let bit = 1u64 << apic_id;
		for s in &mut self.slots {
			if s.vcpu_mask & bit != 0 {
				s.dirty = true;
			}
		}
		self.invalidate_code_page_cache();
	}

	fn switch_to_slot(&mut self, slot_idx: usize) {
		if slot_idx == self.active_slot {
			return;
		}
		let old = &mut self.slots[self.active_slot];
		old.tlb_r_len = self.ctx.tlb_r_len;
		let r_n = self.ctx.tlb_r_len.min(TLB_DIRTY_CAP);
		old.tlb_r_dirty[..r_n].copy_from_slice(&self.ctx.tlb_r_dirty[..r_n]);
		old.tlb_w_len = self.ctx.tlb_w_len;
		let w_n = self.ctx.tlb_w_len.min(TLB_DIRTY_CAP);
		old.tlb_w_dirty[..w_n].copy_from_slice(&self.ctx.tlb_w_dirty[..w_n]);

		let new = &mut self.slots[slot_idx];
		self.ctx.tlb_r_len = new.tlb_r_len;
		let r_n = new.tlb_r_len.min(TLB_DIRTY_CAP);
		self.ctx.tlb_r_dirty[..r_n].copy_from_slice(&new.tlb_r_dirty[..r_n]);
		self.ctx.tlb_w_len = new.tlb_w_len;
		let w_n = new.tlb_w_len.min(TLB_DIRTY_CAP);
		self.ctx.tlb_w_dirty[..w_n].copy_from_slice(&new.tlb_w_dirty[..w_n]);

		let tlb_r_ptr = new.tlb_r.as_mut_ptr();
		let tlb_w_ptr = new.tlb_w.as_mut_ptr();
		let jmp_cache_ptr = new.jmp_cache.as_mut_ptr();
		self.ctx.tlb_r = tlb_r_ptr;
		self.ctx.tlb_w = tlb_w_ptr;
		self.st.tlb_r = tlb_r_ptr;
		self.st.tlb_w = tlb_w_ptr;
		self.st.jmp_cache = jmp_cache_ptr;
		self.st.jmp_gen = new.jmp_gen;
		self.active_slot = slot_idx;
	}

	fn flush_active_slot(&mut self) {
		let slot = &mut self.slots[self.active_slot];
		if self.ctx.tlb_r_len > TLB_DIRTY_CAP {
			for e in slot.tlb_r.iter_mut() {
				e.tag = u64::MAX;
			}
		} else {
			for &idx in &self.ctx.tlb_r_dirty[..self.ctx.tlb_r_len] {
				slot.tlb_r[idx as usize].tag = u64::MAX;
			}
		}
		self.ctx.tlb_r_len = 0;
		slot.tlb_r_len = 0;
		if self.ctx.tlb_w_len > TLB_DIRTY_CAP {
			for e in slot.tlb_w.iter_mut() {
				e.tag = u64::MAX;
			}
		} else {
			for &idx in &self.ctx.tlb_w_dirty[..self.ctx.tlb_w_len] {
				slot.tlb_w[idx as usize].tag = u64::MAX;
			}
		}
		self.ctx.tlb_w_len = 0;
		slot.tlb_w_len = 0;
	}

	fn invlpg_active_slot(&mut self, va: u64) {
		let idx = ((va >> 12) & TLB_MASK) as usize;
		let slot = &mut self.slots[self.active_slot];
		slot.tlb_r[idx].tag = u64::MAX;
		slot.tlb_w[idx].tag = u64::MAX;
		if (va & !0xFFF) == self.last_code_lin_page {
			self.last_code_lin_page = u64::MAX;
		}
	}

	fn bump_active_jmp_gen(&mut self) {
		let slot = &mut self.slots[self.active_slot];
		let next = slot.jmp_gen.wrapping_add(1);
		if next == 0 {
			for e in slot.jmp_cache.iter_mut() {
				e.epoch = 0;
			}
			slot.jmp_gen = 1;
		} else {
			slot.jmp_gen = next;
		}
		self.st.jmp_gen = slot.jmp_gen;
	}

	fn eval_invlpg_va(cpu: &Cpu, ins: &iced_x86::Instruction) -> Option<u64> {
		use iced_x86::{OpKind, Register};
		if ins.op_count() < 1 || ins.op0_kind() != OpKind::Memory {
			return None;
		}
		let seg_reg = ins.memory_segment();
		let seg_idx = match seg_reg {
			Register::ES => vibe_cpu::ES,
			Register::CS => vibe_cpu::CS,
			Register::SS => vibe_cpu::SS,
			Register::DS => vibe_cpu::DS,
			Register::FS => vibe_cpu::FS,
			Register::GS => vibe_cpu::GS,
			_ => return None,
		};
		let seg_base = if cpu.mode == Mode::Bits64 && !matches!(seg_reg, Register::FS | Register::GS) {
			0
		} else {
			cpu.seg[seg_idx].base
		};
		if ins.is_ip_rel_memory_operand() {
			let target = ins.ip_rel_memory_address();
			let va = seg_base.wrapping_add(target);
			return Some(if cpu.mode == Mode::Bits64 { va } else { va & 0xFFFF_FFFF });
		}
		let gpr_val = |reg: Register| -> Option<u64> {
			if reg == Register::None {
				return Some(0);
			}
			let n = reg.number();
			if reg.is_gpr64() {
				Some(cpu.gpr[n])
			} else if reg.is_gpr32() {
				Some(cpu.gpr[n] & 0xFFFF_FFFF)
			} else if reg.is_gpr16() {
				Some(cpu.gpr[n] & 0xFFFF)
			} else {
				None
			}
		};
		let base = gpr_val(ins.memory_base())?;
		let index = gpr_val(ins.memory_index())?;
		let scale = ins.memory_index_scale() as u64;
		let disp = ins.memory_displacement64();
		let mut off = base.wrapping_add(index.wrapping_mul(scale)).wrapping_add(disp);
		if cpu.mode != Mode::Bits64 {
			let addr_mask = if ins.code_size() == iced_x86::CodeSize::Code16 {
				if ins.memory_base().is_gpr32() || ins.memory_index().is_gpr32() {
					0xFFFF_FFFFu64
				} else {
					0xFFFFu64
				}
			} else if ins.memory_base().is_gpr16() || ins.memory_index().is_gpr16() {
				0xFFFFu64
			} else {
				0xFFFF_FFFFu64
			};
			off &= addr_mask;
			Some(seg_base.wrapping_add(off) & 0xFFFF_FFFF)
		} else {
			if ins.memory_base().is_gpr32() || ins.memory_index().is_gpr32() {
				off &= 0xFFFF_FFFF;
			}
			Some(seg_base.wrapping_add(off))
		}
	}

	fn decode_tlb_action(cpu: &Cpu, bytes: &[u8]) -> PendingTlbAction {
		use iced_x86::{Decoder, DecoderOptions, Mnemonic, OpKind, Register};
		let bits = match cpu.mode {
			Mode::Bits16 => 16,
			Mode::Bits32 => 32,
			Mode::Bits64 => 64,
		};
		let mut dec = Decoder::with_ip(bits, bytes, cpu.rip, DecoderOptions::NONE);
		let ins = dec.decode();
		if ins.is_invalid() {
			return if bytes.len() < 15 {
				PendingTlbAction::FlushVcpuSlots
			} else {
				PendingTlbAction::None
			};
		}
		match ins.mnemonic() {
			// TlbSlot mixes global and non-global entries across CPLs and CR3s, so MOV CR3 must
			// dirty every slot on this vCPU (including CPL=3 user slots) even when CR4.PGE is set.
			Mnemonic::Mov
				if ins.op0_kind() == OpKind::Register && matches!(ins.op0_register(), Register::CR0 | Register::CR3 | Register::CR4) =>
			{
				PendingTlbAction::FlushVcpuSlots
			}
			Mnemonic::Invlpg => match Self::eval_invlpg_va(cpu, &ins) {
				Some(va) => PendingTlbAction::Invlpg(va),
				None => PendingTlbAction::FlushVcpuSlots,
			},
			Mnemonic::Invpcid | Mnemonic::Lmsw | Mnemonic::Wrmsr => PendingTlbAction::FlushVcpuSlots,
			_ => PendingTlbAction::None,
		}
	}

	fn record_interp_miss(&mut self, cpu: &Cpu, apic_id: usize, action: PendingTlbAction) {
		if apic_id < VCPU_TRACK {
			self.vcpu_pending[apic_id] = VcpuPending {
				pending: true,
				action,
				last_icount: cpu.sys.icount,
			};
		} else {
			self.overflow_pending = true;
		}
	}

	#[allow(clippy::too_many_arguments)]
	fn finish_fast_miss(
		&mut self,
		cpu: &mut Cpu,
		board: &mut Board,
		apic_id: usize,
		miss_slot: usize,
		tag: u64,
		jit_gen: u64,
		lin: u64,
		code_page: u64,
		left: u16,
		cold: bool,
	) {
		let action = Self::classify_interp_tlb_action_at(cpu, board, lin, code_page);
		// Never cache a resolved INVLPG target VA in MissFast because registers can change.
		let cached_left = if matches!(action, PendingTlbAction::Invlpg(_)) { 0 } else { left };
		self.misses_fast[miss_slot] = MissFast { tag, jit_gen, left: cached_left, skipped: 0, action, cold };
		self.record_interp_miss(cpu, apic_id, action);
		STATS.interp_steps.fetch_add(1, Ordering::Relaxed);
	}

	#[inline(always)]
	fn miss_tag(cpu: &Cpu, lin: u64) -> u64 {
		lin ^ ((cpu.mode as u64) << 62)
			^ cpu.sys.cr3.rotate_left(17)
			^ cpu.seg[vibe_cpu::CS].base.rotate_left(31)
			^ ((cpu.seg[vibe_cpu::CS].limit as u64) << 7)
			^ ((cpu.sys.cr0 & CR0_PG) << 20)
			^ ((cpu.seg[SS].big as u64) << 61)
			^ ((cpu.sys.cpl as u64) << 59)
	}

	fn decode_tlb_action_fast(cpu: &Cpu, bytes: &[u8]) -> PendingTlbAction {
		if bytes.len() == 15 {
			let is_64 = cpu.mode == Mode::Bits64;
			let mut idx = 0;
			while idx < 15 {
				let b = bytes[idx];
				let is_prefix = matches!(b, 0x26 | 0x2E | 0x36 | 0x3E | 0x64 | 0x65 | 0x66 | 0x67 | 0xF0 | 0xF2 | 0xF3)
					|| (is_64 && (0x40..=0x4F).contains(&b));
				if !is_prefix {
					break;
				}
				idx += 1;
			}
			// Only 0F-prefixed opcodes (0F 01, 0F 22, 0F 30, 0F 38) can trigger a TLB flush.
			if idx >= 15 || bytes[idx] != 0x0F {
				return PendingTlbAction::None;
			}
			if idx + 1 < 15 && !matches!(bytes[idx + 1], 0x01 | 0x22 | 0x30 | 0x38) {
				return PendingTlbAction::None;
			}
		}
		Self::decode_tlb_action(cpu, bytes)
	}

	fn classify_interp_tlb_action_at(cpu: &mut Cpu, board: &mut Board, lin: u64, code_page: u64) -> PendingTlbAction {
		let off = (lin & 0xFFF) as usize;
		let first = (0x1000 - off).min(15);
		let p0 = code_page | (off as u64);
		if first == 15 && plain(board, p0, 15) && (p0 as usize + 15) <= board.hw.ram.len() {
			let bytes = &board.hw.ram[p0 as usize..p0 as usize + 15];
			return Self::decode_tlb_action_fast(cpu, bytes);
		}
		let mut bytes = [0u8; 15];
		board.read(p0, &mut bytes[..first]);
		let mut len = first;
		if first < 15 {
			let lin1 = lin.wrapping_add(first as u64);
			let lin1 = if cpu.mode == Mode::Bits64 { lin1 } else { lin1 & 0xFFFF_FFFF };
			if !cpu.sys.paging() {
				let p1 = if board.hw.chip.a20 { lin1 } else { lin1 & !0x10_0000 };
				board.read(p1, &mut bytes[first..]);
				len = 15;
			} else {
				let cpl = cpu.sys.cpl;
				let cr2 = cpu.sys.cr2;
				match cpu.sys.translate(board, lin1, Access::Fetch, cpl) {
					Ok(p1) => {
						board.read(p1, &mut bytes[first..]);
						len = 15;
					}
					Err(_) => {
						cpu.sys.cr2 = cr2;
					}
				}
			}
		}
		Self::decode_tlb_action_fast(cpu, &bytes[..len])
	}

	fn classify_interp_tlb_action(cpu: &mut Cpu, board: &mut Board) -> PendingTlbAction {
		let mut lin = cpu.seg[vibe_cpu::CS].base.wrapping_add(cpu.rip);
		if cpu.mode != Mode::Bits64 {
			lin &= 0xFFFF_FFFF;
		}
		let code_page = if !cpu.sys.paging() {
			(if board.hw.chip.a20 { lin } else { lin & !0x10_0000 }) & !0xFFF
		} else {
			let cpl = cpu.sys.cpl;
			let cr2 = cpu.sys.cr2;
			match cpu.sys.translate(board, lin, Access::Fetch, cpl) {
				Ok(p0) => p0 & !0xFFF,
				Err(_) => {
					cpu.sys.cr2 = cr2;
					return PendingTlbAction::None;
				}
			}
		};
		Self::classify_interp_tlb_action_at(cpu, board, lin, code_page)
	}
}

/// Plain RAM: no device sees the access, so it cannot raise an interrupt.
fn plain(board: &Board, phys: u64, n: usize) -> bool {
	let end = phys + n as u64;
	end <= 0xA0000 || (phys >= 0x10_0000 && end <= board.hw.ram.len() as u64)
}

/// Data translation the way the interpreter's xlate does it.
unsafe fn xlate(c: &Ctx, lin: u64, acc: Access) -> Option<u64> {
	let cpu = unsafe { &mut *c.cpu };
	let board = unsafe { &mut *c.board };
	if !cpu.sys.paging() {
		return Some(lin);
	}
	let cpl = cpu.sys.cpl;
	let cr2 = cpu.sys.cr2;
	// SMAP is off (execute() checks CR4), so the interpreter's SMAP opening by EFLAGS.AC
	// changes nothing here
	let r = cpu.sys.translate(board, lin, acc, cpl);
	match r {
		Ok(p) => Some(p),
		Err(_) => {
			// the interpreter re-executes the instruction and sets CR2 itself if it faults
			cpu.sys.cr2 = cr2;
			None
		}
	}
}

/// Memory compiled code may write directly: RAM, the VGA window and the linear framebuffer.
/// Anything else is a device that could raise an interrupt (the interpreter must perform
/// the write, so the interrupt is taken right after it).
fn direct_write(board: &Board, phys: u64, n: usize) -> bool {
	let end = phys + n as u64;
	if plain(board, phys, n) || (phys >= 0xA0000 && end <= 0xC0000) {
		return true;
	}
	let lfb = board.hw.svga.lfb_base as u64;
	phys >= lfb && end <= lfb + board.hw.svga.vram.len() as u64
}

unsafe extern "C" fn bus_read(ctx: *mut c_void, addr: u64, buf: *mut u8, len: u32) -> u32 {
	let c = unsafe { &mut *(ctx as *mut Ctx) };
	let out = unsafe { std::slice::from_raw_parts_mut(buf, len as usize) };
	let first = (0x1000 - (addr & 0xFFF) as usize).min(out.len());
	let Some(p0) = (unsafe { xlate(c, addr, Access::Read) }) else { return 1 };
	let p1 = if first < out.len() {
		match unsafe { xlate(c, addr.wrapping_add(first as u64), Access::Read) } {
			Some(p) => Some(p),
			None => return 1,
		}
	} else {
		None
	};
	let board = unsafe { &mut *c.board };
	board.read(p0, &mut out[..first]);
	if let Some(p1) = p1 {
		board.read(p1, &mut out[first..]);
	}
	let a0 = if board.hw.chip.a20 { p0 } else { p0 & !0x10_0000 };
	let phys_page = a0 & !0xFFF;
	if plain(board, phys_page, 0x1000) {
		let vpage = addr & !0xFFF;
		let idx = ((vpage >> 12) & TLB_MASK) as usize;
		let host_page = unsafe { board.hw.ram.as_ptr().add(phys_page as usize) as u64 };
		unsafe {
			*c.tlb_r.add(idx) = TlbEntry { tag: vpage, addend: host_page.wrapping_sub(vpage) };
		}
		if c.tlb_r_len < TLB_DIRTY_CAP {
			c.tlb_r_dirty[c.tlb_r_len] = idx as u16;
		}
		c.tlb_r_len += 1;
	}
	0
}

unsafe extern "C" fn bus_write(ctx: *mut c_void, addr: u64, buf: *const u8, len: u32) -> u32 {
	let c = unsafe { &mut *(ctx as *mut Ctx) };
	let data = unsafe { std::slice::from_raw_parts(buf, len as usize) };
	let first = (0x1000 - (addr & 0xFFF) as usize).min(data.len());
	let Some(p0) = (unsafe { xlate(c, addr, Access::Write) }) else { return 1 };
	let p1 = if first < data.len() {
		match unsafe { xlate(c, addr.wrapping_add(first as u64), Access::Write) } {
			Some(p) => Some(p),
			None => return 1,
		}
	} else {
		None
	};
	let board = unsafe { &mut *c.board };
	let mut parts = [(p0, first), (0, 0)];
	if let Some(p1) = p1 {
		parts[1] = (p1, data.len() - first);
	}
	for &(p, n) in parts.iter().filter(|x| x.1 > 0) {
		if !direct_write(board, p, n) {
			return 1;
		}
		// a write over compiled bytes goes to the interpreter too, so the next execute call
		// drops those blocks before anything runs them again
		if let Some(m) = c.code_map.get(&(p & !0xFFF))
			&& overlaps(m, (p & 0xFFF) as usize, n)
		{
			return 1;
		}
	}
	board.write(p0, &data[..first]);
	if let Some(p1) = p1 {
		board.write(p1, &data[first..]);
	}
	if !board.hw.code_writes.is_empty() {
		// a watched page took a write next to its compiled bytes (real-mode programs keep data
		// and code in one page): watch it again
		for pg in std::mem::take(&mut board.hw.code_writes) {
			board.hw.watch_code_page((pg as u64) << 12);
		}
	}
	let a0 = if board.hw.chip.a20 { p0 } else { p0 & !0x10_0000 };
	let phys_page = a0 & !0xFFF;
	if plain(board, phys_page, 0x1000) && !c.code_map.contains_key(&phys_page) {
		let vpage = addr & !0xFFF;
		let idx = ((vpage >> 12) & TLB_MASK) as usize;
		let host_page = unsafe { board.hw.ram.as_mut_ptr().add(phys_page as usize) as u64 };
		unsafe {
			*c.tlb_w.add(idx) = TlbEntry { tag: vpage, addend: host_page.wrapping_sub(vpage) };
		}
		if c.tlb_w_len < TLB_DIRTY_CAP {
			c.tlb_w_dirty[c.tlb_w_len] = idx as u16;
		}
		c.tlb_w_len += 1;
	}
	0
}

unsafe extern "C" fn code_xlate(ctx: *mut c_void, lin: u64) -> u64 {
	let c = unsafe { &*(ctx as *const Ctx) };
	let cpu = unsafe { &mut *c.cpu };
	let board = unsafe { &mut *c.board };
	if !cpu.sys.paging() {
		// what the bus would reach with A20 masked
		return if board.hw.chip.a20 { lin } else { lin & !0x10_0000 };
	}
	let cpl = cpu.sys.cpl;
	let cr2 = cpu.sys.cr2;
	match cpu.sys.translate(board, lin, Access::Fetch, cpl) {
		Ok(p) => p,
		Err(_) => {
			cpu.sys.cr2 = cr2;
			u64::MAX
		}
	}
}

unsafe extern "C" fn phys_read(ctx: *mut c_void, phys: u64, buf: *mut u8, len: u32) {
	let c = unsafe { &*(ctx as *const Ctx) };
	let board = unsafe { &mut *c.board };
	let out = unsafe { std::slice::from_raw_parts_mut(buf, len as usize) };
	board.read(phys, out);
}

unsafe extern "C" fn probe(ctx: *mut c_void, lin: u64) {
	let c = unsafe { &*(ctx as *const Ctx) };
	let cpu = unsafe { &mut *c.cpu };
	if !cpu.sys.paging() {
		return;
	}
	let board = unsafe { &mut *c.board };
	let cpl = cpu.sys.cpl;
	// the interpreter's fetch window leaves CR2 set on a miss, without a fault
	let _ = cpu.sys.translate(board, lin, Access::Fetch, cpl);
}

unsafe extern "C" fn seg_load(ctx: *mut c_void, st: *mut JitState, sreg: u32, sel: u16) -> u32 {
	let c = unsafe { &mut *(ctx as *mut Ctx) };
	let cpu = unsafe { &mut *c.cpu };
	let board = unsafe { &mut *c.board };
	let st = unsafe { &mut *st };
	let s = sreg as usize;
	let saved_cr2 = cpu.sys.cr2;
	if !cpu.load_segment(board, s, sel) {
		cpu.sys.cr2 = saved_cr2;
		return 1;
	}
	let pmode = st.mode != 64 && cpu.sys.protected() && (cpu.rflags & vibe_cpu::system::FLAG_VM) == 0;
	let (min, limit) = seg_bounds(&cpu.seg[s], cpu.sys.seg_attr[s], pmode);
	st.seg_sel[s] = cpu.seg[s].selector;
	st.seg_base[s] = cpu.seg[s].base;
	st.seg_min[s] = min;
	st.seg_limit[s] = limit;
	if st.mode == 32 && matches!(s, crate::ES | crate::DS) {
		let still_flat = cpu.seg[s].base == 0 && min == 0 && limit == u32::MAX;
		if !still_flat {
			return 2;
		}
	}
	0
}

unsafe extern "C" fn seg_ver(ctx: *mut c_void, _st: *mut JitState, is_write: u32, sel: u16) -> u32 {
	let c = unsafe { &mut *(ctx as *mut Ctx) };
	let cpu = unsafe { &mut *c.cpu };
	let board = unsafe { &mut *c.board };
	if sel & !3 == 0 {
		return 0;
	}
	let idx = (sel & !7) as u64;
	let t = if sel & 4 != 0 { cpu.sys.ldtr } else { cpu.sys.gdtr };
	if idx + 7 > t.limit as u64 {
		return 0;
	}
	let mut addr = t.base.wrapping_add(idx);
	if cpu.mode != Mode::Bits64 {
		addr &= 0xFFFF_FFFF;
	}
	let mut raw = [0u8; 8];
	let ok_read = if !cpu.sys.paging() {
		board.read(addr, &mut raw)
	} else {
		let first = (0x1000 - (addr & 0xFFF) as usize).min(8);
		if let Ok(p0) = cpu.sys.translate(board, addr, Access::Read, 0) {
			if first < 8 {
				let mut addr1 = addr.wrapping_add(first as u64);
				if cpu.mode != Mode::Bits64 {
					addr1 &= 0xFFFF_FFFF;
				}
				if let Ok(p1) = cpu.sys.translate(board, addr1, Access::Read, 0) {
					board.read(p0, &mut raw[..first]);
					board.read(p1, &mut raw[first..]);
					true
				} else {
					false
				}
			} else {
				board.read(p0, &mut raw);
				true
			}
		} else {
			false
		}
	};
	if !ok_read {
		return 0;
	}
	let d = vibe_cpu::system::Descriptor::parse(u64::from_le_bytes(raw));
	let cpl = cpu.sys.cpl;
	let rpl = (sel & 3) as u8;
	let priv_ok = (d.is_code() && d.conforming()) || rpl.max(cpl) <= d.dpl();
	let type_ok = if is_write != 0 { d.writable_data() } else { d.is_segment() && d.readable() };
	if priv_ok && type_ok { 1 } else { 0 }
}

impl BlockExecutor for JitExecutor {
	fn execute(&mut self, cpu: &mut Cpu, board: &mut Board, max: u64) -> Option<u64> {
		STATS.calls.fetch_add(1, Ordering::Relaxed);
		if !board.hw.code_writes.is_empty() {
			let mut pages: Vec<u64> = board.hw.code_writes.drain(..).map(|p| (p as u64) << 12).collect();
			pages.sort_unstable();
			pages.dedup();
			for page in pages {
				// watched pages are RAM pages (code_xlate only hands out what the bus reads)
				let p = page as usize;
				let ram: &[u8] = &board.hw.ram;
				let now = ram.get(p..p + 0x1000).unwrap_or(&[]);
				let ranges = match self.jit.as_mut() {
					Some(j) => j.page_written(page, now),
					None => Some(Vec::new()),
				};
				match ranges {
					// the write landed next to the compiled bytes
					None => board.hw.watch_code_page(page),
					Some(r) if r.is_empty() => {
						self.ctx.code_map.remove(&page);
						Self::set_code_watch(&mut self.code_watch, page, false);
					}
					Some(r) => {
						let m = self.ctx.code_map.entry(page).or_insert_with(|| Box::new([0u64; 64]));
						**m = [0u64; 64];
						for (o, n) in r {
							mark(m, o as usize, n as usize);
						}
						board.hw.watch_code_page(page);
					}
				}
			}
		}
		if self.jit.as_ref().is_some_and(|j| j.live_blocks() > 200_000) {
			// compiled code is freed only by a full flush
			self.jit.as_mut().unwrap().flush();
			self.ctx.code_map.clear();
			self.code_watch.fill(0);
			board.hw.code_pages.clear();
			self.mark_all_slots_dirty();
			self.misses_fast.fill(MissFast::EMPTY);
			STATS.flushes.fetch_add(1, Ordering::Relaxed);
		}
		let apic_id = cpu.sys.apic_id as usize;
		if apic_id < VCPU_TRACK {
			let vp = self.vcpu_pending[apic_id];
			if vp.pending {
				self.vcpu_pending[apic_id].pending = false;
				let single_step = cpu.sys.icount == vp.last_icount.wrapping_add(1);
				if !single_step || vp.action == PendingTlbAction::FlushVcpuSlots {
					self.mark_vcpu_slots_dirty(apic_id);
				} else if let PendingTlbAction::Invlpg(va) = vp.action {
					let page_tag = va & !0xFFF;
					let active = self.active_slot;
					let idx = ((va >> 12) & TLB_MASK) as usize;
					let active_hit = self.slots[active].tlb_r[idx].tag == page_tag
						|| self.slots[active].tlb_w[idx].tag == page_tag;
					self.invlpg_active_slot(va);
					let bit = 1u64 << apic_id;
					for (i, s) in self.slots.iter_mut().enumerate() {
						if i != active && (s.vcpu_mask & bit != 0) {
							let slot_hit = s.tlb_r[idx].tag == page_tag || s.tlb_w[idx].tag == page_tag;
							s.tlb_r[idx].tag = u64::MAX;
							s.tlb_w[idx].tag = u64::MAX;
							if slot_hit {
								let next = s.jmp_gen.wrapping_add(1);
								if next == 0 {
									for e in s.jmp_cache.iter_mut() {
										e.epoch = 0;
									}
									s.jmp_gen = 1;
								} else {
									s.jmp_gen = next;
								}
							}
						}
					}
					if active_hit {
						self.bump_active_jmp_gen();
					}
				}
			}
		} else if self.overflow_pending {
			self.overflow_pending = false;
			self.mark_all_slots_dirty();
		}
		if cpu.sys.inhibit {
			// Run the single instruction in the STI interrupt shadow in the interpreter
			// so the run loop can deliver pending IRQs right after it (before a following
			// CLI in patterns like Windows NT KiIdleLoop: sti; nop; nop; cli).
			let mut lin = cpu.seg[vibe_cpu::CS].base.wrapping_add(cpu.rip);
			if cpu.mode != Mode::Bits64 {
				lin &= 0xFFFF_FFFF;
			}
			let action = match self.translate_code_page_cached(cpu, board, lin) {
				Some(code_page) => Self::classify_interp_tlb_action_at(cpu, board, lin, code_page),
				None => PendingTlbAction::None,
			};
			self.record_interp_miss(cpu, apic_id, action);
			STATS.interp_steps.fetch_add(1, Ordering::Relaxed);
			return None;
		}
		if cpu.rflags & (TF | VM) != 0 || cpu.sys.dr[7] & 0xFF != 0 || cpu.sys.cr4 & CR4_SMAP != 0 {
			self.mark_vcpu_slots_dirty(apic_id);
			STATS.interp_steps.fetch_add(1, Ordering::Relaxed);
			return None;
		}
		// misses that hold until the JIT's generation changes (or cold blocks below `hot`)
		// skip TLB slot setup, segment bounds, and the full `JitState` copy
		let mut lin = cpu.seg[vibe_cpu::CS].base.wrapping_add(cpu.rip);
		if cpu.mode != Mode::Bits64 {
			lin &= 0xFFFF_FFFF;
		}
		let tag = Self::miss_tag(cpu, lin);
		let miss_slot = (lin ^ (lin >> 12)) as usize & (MISS_SLOTS - 1);
		let amd = cpu.amd;
		if !self.profile && max > 0 {
			if let Some(j) = &self.jit
				&& j.options().amd == amd
			{
				let jit_gen = j.generation();
				let m = &mut self.misses_fast[miss_slot];
				if m.tag == tag && m.jit_gen == jit_gen && m.left > 0 {
					// recheck now and then: a cached miss is only ever a missed chance to run
					// compiled code, never a wrong result
					m.left -= 1;
					if m.cold {
						m.skipped = m.skipped.saturating_add(1);
					}
					let action = m.action;
					self.record_interp_miss(cpu, apic_id, action);
					STATS.interp_steps.fetch_add(1, Ordering::Relaxed);
					return None;
				}
			}
		}
		if self.jit.as_ref().is_none_or(|j| j.options().amd != amd) {
			self.write_aot();
			let max_insns = std::env::var("VIBE_JIT_MAX_INSNS").ok().and_then(|v| v.parse::<usize>().ok()).unwrap_or(64).clamp(16, 1024);
			let mut j = Jit::new(Options { memory: MemoryModel::Callback, max_insns, amd, link: true, loops: true, machine: true, hot: self.hot, background: self.workers });
			if let Some(dir) = &self.aot_dir {
				let db = std::sync::Arc::new(crate::aot::Db::open(dir, j.aot_version()));
				STATS.aot_loaded.fetch_add(db.records as u64, Ordering::Relaxed);
				STATS.aot_load_us.fetch_add((db.load_ms * 1e3) as u64, Ordering::Relaxed);
				j.set_aot(db.clone());
				self.aot_db = Some(db);
			}
			self.jit = Some(j);
			self.blocks_seen = 0;
			self.compile_ns_seen = 0;
			self.mark_all_slots_dirty();
			self.misses_fast.fill(MissFast::EMPTY);
		}
		let cur_tlb_key = Self::tlb_key_of(cpu, board);
		let mode_bits = match cpu.mode {
			Mode::Bits16 => 16u32,
			Mode::Bits32 => 32u32,
			Mode::Bits64 => 64u32,
		};
		let inval_gen = self.jit.as_ref().unwrap().inval_generation();
		let unpaged_flat = !cpu.sys.paging() && board.hw.chip.a20 && !board.hw.ram.is_empty();
		let mut seg_min_arr = [0u64; 6];
		let mut seg_lim_arr = [u32::MAX; 6];
		let pmode = mode_bits != 64 && cpu.sys.protected() && cpu.rflags & vibe_cpu::system::FLAG_VM == 0;
		let flat_segs = if mode_bits == 64 {
			false
		} else {
			for i in 0..4 {
				let (min, limit) = seg_bounds(&cpu.seg[i], cpu.sys.seg_attr[i], pmode);
				seg_min_arr[i] = min;
				seg_lim_arr[i] = limit;
			}
			mode_bits == 32
				&& cpu.seg[crate::ES].base == 0
				&& cpu.seg[SS].base == 0
				&& cpu.seg[crate::DS].base == 0
				&& seg_min_arr[crate::ES] == 0
				&& seg_min_arr[SS] == 0
				&& seg_min_arr[crate::DS] == 0
				&& seg_lim_arr[crate::ES] == u32::MAX
				&& seg_lim_arr[SS] == u32::MAX
				&& seg_lim_arr[crate::DS] == u32::MAX
		};
		let cs_limit = if mode_bits == 64 { cpu.seg[vibe_cpu::CS].limit } else { seg_lim_arr[vibe_cpu::CS] };
		let cfg_bits = (cpu.seg[SS].big as u32) | ((flat_segs as u32) << 1) | ((unpaged_flat as u32) << 2);
		let cur_jmp_key = (cpu.seg[vibe_cpu::CS].base, cpu.seg[vibe_cpu::CS].limit, cfg_bits, mode_bits, inval_gen);
		let hot_jmp_hit = {
			let s = &self.slots[self.active_slot];
			if s.valid && !s.dirty && s.tlb_key == cur_tlb_key && s.jmp_key == cur_jmp_key && s.jmp_gen != 0 {
				let set = ((cpu.rip ^ (cpu.rip >> crate::JMP_CACHE_SET_BITS)) & crate::JMP_CACHE_SET_MASK) as usize;
				let base = set * crate::JMP_CACHE_WAYS;
				let e0 = s.jmp_cache[base];
				let e1 = s.jmp_cache[base + 1];
				(e0.rip == cpu.rip && e0.epoch == s.jmp_gen) || (e1.rip == cpu.rip && e1.epoch == s.jmp_gen)
			} else {
				false
			}
		};
		if !hot_jmp_hit && !self.profile && max > 0 {
			let code_page = self.translate_code_page_cached(cpu, board, lin);
			let Some(code_page) = code_page else {
				self.record_interp_miss(cpu, apic_id, PendingTlbAction::None);
				STATS.interp_steps.fetch_add(1, Ordering::Relaxed);
				return None;
			};
			let key = crate::Key::from_parts(cpu.rip, mode_bits, cpu.seg[vibe_cpu::CS].base, code_page, cs_limit, cfg_bits);
			let bonus_heat = {
				let m = &mut self.misses_fast[miss_slot];
				if m.tag == tag && m.cold && m.skipped > 0 {
					let s = m.skipped as u32;
					m.skipped = 0;
					s
				} else {
					0
				}
			};
			let (precheck, jit_gen) = {
				let j = self.jit.as_mut().unwrap();
				(j.precheck_machine(key, bonus_heat), j.generation())
			};
			match precheck {
				crate::Precheck::RunJit => {}
				crate::Precheck::Cold { remaining } => {
					self.finish_fast_miss(cpu, board, apic_id, miss_slot, tag, jit_gen, lin, code_page, remaining, true);
					return None;
				}
				crate::Precheck::StableMiss => {
					self.finish_fast_miss(cpu, board, apic_id, miss_slot, tag, jit_gen, lin, code_page, 256, false);
					return None;
				}
			}
		}
		if mode_bits != 64 {
			for i in 4..6 {
				let (min, limit) = seg_bounds(&cpu.seg[i], cpu.sys.seg_attr[i], pmode);
				seg_min_arr[i] = min;
				seg_lim_arr[i] = limit;
			}
		}
		self.lru_tick = self.lru_tick.wrapping_add(1);
		let tick = self.lru_tick;
		if hot_jmp_hit {
			let s = &mut self.slots[self.active_slot];
			s.last_used = tick;
			if apic_id < VCPU_TRACK {
				s.vcpu_mask |= 1u64 << apic_id;
			}
		} else {
			let slot_idx = if self.slots[self.active_slot].valid && self.slots[self.active_slot].tlb_key == cur_tlb_key {
				self.active_slot
			} else if let Some(idx) = self.slots.iter().position(|s| s.valid && s.tlb_key == cur_tlb_key) {
				idx
			} else if let Some(idx) = self.slots.iter().position(|s| !s.valid) {
				idx
			} else {
				self.slots.iter().enumerate().min_by_key(|(_, s)| s.last_used).map(|(i, _)| i).unwrap_or(0)
			};
			self.switch_to_slot(slot_idx);
			self.slots[slot_idx].last_used = tick;
			if self.slots[slot_idx].dirty || !self.slots[slot_idx].valid || self.slots[slot_idx].tlb_key != cur_tlb_key {
				self.flush_active_slot();
				self.bump_active_jmp_gen();
				let s = &mut self.slots[slot_idx];
				s.tlb_key = cur_tlb_key;
				s.jmp_key = cur_jmp_key;
				s.dirty = false;
				s.valid = true;
				s.vcpu_mask = if apic_id < VCPU_TRACK { 1u64 << apic_id } else { 0 };
			} else {
				let s = &mut self.slots[slot_idx];
				if apic_id < VCPU_TRACK {
					s.vcpu_mask |= 1u64 << apic_id;
				}
				if s.jmp_key != cur_jmp_key {
					self.bump_active_jmp_gen();
					self.slots[slot_idx].jmp_key = cur_jmp_key;
				}
			}
		}
		if unpaged_flat {
			let pages = board.hw.ram.len().div_ceil(0x1000);
			let need_bytes = pages.div_ceil(8);
			if self.code_watch.len() < need_bytes {
				self.code_watch.resize(need_bytes, 0);
			}
		}
		let st = &mut *self.st;
		st.gpr = cpu.gpr;
		st.rip = cpu.rip;
		st.rflags = cpu.rflags;
		st.lazy.op = crate::lazy_op::NONE;
		st.mode = mode_bits;
		if mode_bits == 64 {
			st.seg_base[vibe_cpu::CS] = cpu.seg[vibe_cpu::CS].base;
			st.seg_base[vibe_cpu::FS] = cpu.seg[vibe_cpu::FS].base;
			st.seg_base[vibe_cpu::GS] = cpu.seg[vibe_cpu::GS].base;
			st.seg_limit[vibe_cpu::CS] = cpu.seg[vibe_cpu::CS].limit;
			for i in 0..6 {
				st.seg_sel[i] = cpu.seg[i].selector;
			}
		} else {
			for i in 0..6 {
				st.seg_base[i] = cpu.seg[i].base;
				st.seg_min[i] = seg_min_arr[i];
				st.seg_limit[i] = seg_lim_arr[i];
				st.seg_sel[i] = cpu.seg[i].selector;
			}
		}
		if unpaged_flat {
			st.mem_base = board.hw.ram.as_mut_ptr();
			st.mem_size = board.hw.ram.len() as u64;
			st.code_watch = self.code_watch.as_mut_ptr();
			st.code_watch_pages = board.hw.ram.len().div_ceil(0x1000) as u64;
		} else {
			st.mem_base = std::ptr::null_mut();
			st.mem_size = 0;
			st.code_watch = std::ptr::null_mut();
			st.code_watch_pages = 0;
		}
		st.ram_base = if board.hw.ram.is_empty() { std::ptr::null() } else { board.hw.ram.as_ptr() };
		st.ss_big = cpu.seg[SS].big as u32;
		st.kernel_gs_base = cpu.sys.kernel_gs_base;
		st.tsc_base = cpu.sys.tsc.wrapping_add(cpu.sys.icount).wrapping_add(max);
		st.tsc_aux = cpu.sys.tsc_aux;
		st.cpl = cpu.sys.cpl as u32;
		st.cr0 = cpu.sys.cr0;
		st.cr2 = cpu.sys.cr2;
		st.cr3 = cpu.sys.cr3;
		st.cr4 = cpu.sys.cr4;
		st.cr8 = cpu.sys.cr8;
		st.inhibit = 0;
		st.xcr0 = cpu.sys.xcr0;
		st.mxcsr = cpu.fpu.mxcsr;
		st.mxcsr_mask = if cpu.amd { 0x2_FFFF } else { 0xFFFF };
		st.xmm_ptr = cpu.fpu.xmm.as_mut_ptr();
		st.ymmh_ptr = cpu.fpu.ymmh.as_mut_ptr();
		st.ymm_zero_mask = 0;
		st.fpu_loaded = 0;
		st.fpu_sync = Some(fpu_sync_cb);
		st.on_code_install = Some(on_code_install_cb);
		st.mmx_written = 0;
		st.mmx_dirty = 0;
		st.x87_dirty = 0;
		st.budget = max as i64;
		self.ctx.cpu = cpu;
		self.ctx.board = board;
		self.ctx.st = st;
		st.bus_ctx = &mut *self.ctx as *mut Ctx as *mut c_void;
		let jit = self.jit.as_mut().unwrap();
		let _exit = jit.run(st);
		st.xmm_ptr = std::ptr::null_mut();
		st.ymmh_ptr = std::ptr::null_mut();
		let mut new_code_pages: Vec<u64> = Vec::new();
		let new_blocks = jit.take_new_blocks();
		for (page, off, n) in new_blocks {
			let m = self.ctx.code_map.entry(page).or_insert_with(|| Box::new([0u64; 64]));
			let is_new = m.iter().all(|&w| w == 0);
			mark(m, off as usize, n as usize);
			board.hw.watch_code_page(page);
			if is_new {
				Self::set_code_watch(&mut self.code_watch, page, true);
				new_code_pages.push(page);
			}
		}
		if !new_code_pages.is_empty() && !board.hw.ram.is_empty() {
			let ram_base = board.hw.ram.as_ptr() as u64;
			for (si, s) in self.slots.iter_mut().enumerate() {
				let _ = si;
				if !s.valid || s.dirty {
					continue;
				}
				if s.tlb_w_len > TLB_DIRTY_CAP {
					for e in s.tlb_w.iter_mut() {
						if e.tag != u64::MAX {
							let hp = e.tag.wrapping_add(e.addend);
							if new_code_pages.iter().any(|&pg| ram_base.wrapping_add(pg) == hp) {
								e.tag = u64::MAX;
							}
						}
					}
				} else {
					for &idx in &s.tlb_w_dirty[..s.tlb_w_len] {
						let e = &mut s.tlb_w[idx as usize];
						if e.tag != u64::MAX {
							let hp = e.tag.wrapping_add(e.addend);
							if new_code_pages.iter().any(|&pg| ram_base.wrapping_add(pg) == hp) {
								e.tag = u64::MAX;
							}
						}
					}
				}
			}
		}
		STATS.aot_hits.store(jit.stats.aot_hits, Ordering::Relaxed);
		STATS.install_ns.store(jit.stats.finalize_ns, Ordering::Relaxed);
		let pending_aot = jit.aot_pending();
		let (b, ns) = (jit.stats.blocks, jit.stats.compile_ns);
		STATS.blocks.fetch_add(b - self.blocks_seen, Ordering::Relaxed);
		STATS.compile_ns.fetch_add(ns - self.compile_ns_seen, Ordering::Relaxed);
		self.blocks_seen = b;
		self.compile_ns_seen = ns;
		let retired = (max as i64 - st.budget) as u64;
		if retired == 0 {
			let action = Self::classify_interp_tlb_action(cpu, board);
			if apic_id < VCPU_TRACK {
				self.vcpu_pending[apic_id] = VcpuPending {
					pending: true,
					action,
					last_icount: cpu.sys.icount,
				};
			} else {
				self.overflow_pending = true;
			}
			STATS.interp_steps.fetch_add(1, Ordering::Relaxed);
			if let Some(j) = &self.jit {
				if j.miss_is_stable() {
					self.misses_fast[miss_slot] = MissFast {
						tag,
						jit_gen: j.generation(),
						left: 256,
						skipped: 0,
						action,
						cold: false,
					};
				} else if !self.profile && max > 0 {
					self.misses_fast[miss_slot] = MissFast {
						tag,
						jit_gen: j.generation(),
						left: j.cold_remaining(),
						skipped: 0,
						action,
						cold: true,
					};
				}
			}
			if self.profile {
				let mut b = [0u8; 15];
				let lin = cpu.seg[vibe_cpu::CS].base.wrapping_add(cpu.rip);
				let lin = if st.mode == 64 { lin } else { lin & 0xFFFF_FFFF };
				let phys = unsafe { code_xlate(st.bus_ctx, lin) };
				if phys != u64::MAX {
					board.read(phys, &mut b);
					let m = iced_x86::Decoder::new(st.mode, &b, 0).decode().code();
					*self.misses.entry(format!("{m:?}")).or_default() += 1;
				}
			}
			return None;
		}
		cpu.gpr = st.gpr;
		cpu.rip = st.rip;
		cpu.rflags = st.flags();
		if st.mode != 64 {
			cpu.seg[vibe_cpu::CS].selector = st.seg_sel[vibe_cpu::CS];
			cpu.seg[vibe_cpu::CS].base = st.seg_base[vibe_cpu::CS];
		}
		cpu.seg[vibe_cpu::FS].base = st.seg_base[vibe_cpu::FS];
		cpu.seg[vibe_cpu::GS].base = st.seg_base[vibe_cpu::GS];
		cpu.sys.kernel_gs_base = st.kernel_gs_base;
		cpu.sys.cr0 = st.cr0;
		cpu.sys.cr8 = st.cr8;
		cpu.fpu.mxcsr = st.mxcsr;
		if st.ymm_zero_mask != 0 {
			let mut mask = st.ymm_zero_mask;
			while mask != 0 {
				let r = mask.trailing_zeros() as usize;
				cpu.fpu.ymmh[r] = 0;
				mask &= mask - 1;
			}
			st.ymm_zero_mask = 0;
		}
		if st.x87_dirty != 0 {
			cpu.fpu.tag = st.fpu_tag;
			cpu.fpu.sw = st.fpu_sw;
			cpu.fpu.cw = st.fpu_cw;
			cpu.fpu.top = st.fpu_top;
			for r in 0..8 {
				cpu.fpu.st[r].m = st.mmx[r];
				cpu.fpu.st[r].se = st.fpu_se[r];
			}
			st.x87_dirty = 0;
			st.mmx_dirty = 0;
			st.mmx_written = 0;
		} else if st.mmx_dirty != 0 {
			cpu.fpu.tag = st.fpu_tag;
			cpu.fpu.top = st.fpu_top;
			let mut wm = st.mmx_written;
			while wm != 0 {
				let r = wm.trailing_zeros() as usize;
				cpu.fpu.st[r].m = st.mmx[r];
				cpu.fpu.st[r].se = 0xFFFF;
				wm &= wm - 1;
			}
			st.mmx_dirty = 0;
			st.mmx_written = 0;
		}
		cpu.sys.icount = cpu.sys.icount.wrapping_add(retired);
		cpu.sys.inhibit = st.inhibit != 0;
		STATS.jit_insns.fetch_add(retired, Ordering::Relaxed);
		if pending_aot >= AOT_WRITE_EVERY {
			self.write_aot();
		}
		Some(retired)
	}
}

/// Returns `(min_offset, max_offset)` for a non-64-bit segment. Not-present segments in protected
/// mode return `(1, 0)` so every offset fails the bounds check and falls back to `#GP(0)`/`#SS(0)`.
/// Expand-down data segments (`attr & 0x1C == 0x14`, used by Win98/WinMe Ring 3) allow offsets
/// strictly above `limit` up to `0xFFFF` (16-bit) or `0xFFFF_FFFF` (32-bit).
fn seg_bounds(seg: &vibe_cpu::Segment, attr: u16, pmode: bool) -> (u64, u32) {
	if pmode && attr & 0x80 == 0 {
		(1, 0)
	} else if attr & 0x1C == 0x14 {
		let upper = if seg.big { 0xFFFF_FFFFu32 } else { 0xFFFFu32 };
		(seg.limit as u64 + 1, upper)
	} else {
		(0, seg.limit)
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use vibe_cpu::{Cpu, Mode};
	use vibe_dev::machine::{ColdBootConfig, Machine};

	fn setup_paged_machine(cpu_count: u32) -> Machine {
		let cfg = ColdBootConfig::default()
			.with_ram_size(4 << 20)
			.with_vram_size(1 << 20)
			.with_cpu_count(cpu_count)
			.with_bios_rom(vec![0; 65536]);
		let mut m = Machine::boot_cold(cfg).unwrap();
		let ram = &mut m.board.hw.ram;
		// Page tables at 0x10_0000:
		// 0x10_0000: PML4 A -> PDPT at 0x10_1000
		// 0x10_1000: PDPT -> PD at 0x10_2000
		// 0x10_2000: PD[0] -> PT at 0x10_3000 (covers 0x00_0000..0x20_0000)
		// 0x10_3000: PT identity-mapping 0x00_0000..0x20_0000 with P|RW|US
		// 0x10_4000..0x10_7000: extra PML4s (B, C, D) pointing to PDPT 0x10_1000
		let write_u64 = |ram: &mut [u8], addr: usize, val: u64| {
			ram[addr..addr + 8].copy_from_slice(&val.to_le_bytes());
		};
		write_u64(ram, 0x10_0000, 0x10_1007);
		write_u64(ram, 0x10_4000, 0x10_1007);
		write_u64(ram, 0x10_5000, 0x10_1007);
		write_u64(ram, 0x10_6000, 0x10_1007);
		write_u64(ram, 0x10_1000, 0x10_2007);
		write_u64(ram, 0x10_2000, 0x10_3007);
		for i in 0..512usize {
			write_u64(ram, 0x10_3000 + i * 8, ((i as u64) << 12) | 0x7);
		}
		m
	}

	fn init_64_cpu(cpu: &mut Cpu, apic_id: u32, cr3: u64, cpl: u8, rip: u64) {
		cpu.mode = Mode::Bits64;
		cpu.rip = rip;
		cpu.rflags = 0x202;
		cpu.gpr[4] = 0x18_0000; // RSP
		cpu.sys.apic_id = apic_id;
		cpu.sys.cr0 = (1 << 31) | (1 << 4) | (1 << 0); // PG | ET | PE
		cpu.sys.cr3 = cr3;
		cpu.sys.cr4 = (1 << 5) | (1 << 7) | (1 << 9) | (1 << 10); // PAE | PGE | OSFXSR | OSXMMEXCPT
		cpu.sys.efer = (1 << 8) | (1 << 10); // LME | LMA
		cpu.sys.cpl = cpl;
		for i in 0..6 {
			cpu.seg[i].base = 0;
			cpu.seg[i].limit = u32::MAX;
			cpu.seg[i].big = i != vibe_cpu::CS;
			cpu.sys.seg_attr[i] = if i == vibe_cpu::CS {
				if cpl == 3 { 0xAFB } else { 0xA9B }
			} else if cpl == 3 {
				0xCF3
			} else {
				0xC93
			};
		}
	}

	#[test]
	fn smp_multi_vcpu_preserves_tlb_and_jmp_cache() {
		let mut m = setup_paged_machine(4);
		// Code at 0x11_0000:
		//   mov eax, [0x12_0000]  ; 8B 04 25 00 00 12 00
		//   add eax, 1            ; 83 C0 01
		//   mov [0x12_1000], eax  ; 89 04 25 00 10 12 00
		//   jmp +0 (self-loop? no, ud2 to exit cleanly)
		//   ud2                   ; 0F 0B
		let code = [
			0x8B, 0x04, 0x25, 0x00, 0x00, 0x12, 0x00,
			0x83, 0xC0, 0x01,
			0x89, 0x04, 0x25, 0x00, 0x10, 0x12, 0x00,
			0x0F, 0x0B,
		];
		m.board.hw.ram[0x11_0000..0x11_0000 + code.len()].copy_from_slice(&code);
		m.board.hw.ram[0x12_0000..0x12_0004].copy_from_slice(&41u32.to_le_bytes());

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let cr3s = [0x10_0000u64, 0x10_4000, 0x10_5000, 0x10_6000];
		let cpls = [0u8, 3, 0, 3];
		let mut cpus = Vec::new();
		for i in 0..4usize {
			let mut c = Cpu::new(Mode::Bits64);
			init_64_cpu(&mut c, i as u32, cr3s[i], cpls[i], 0x11_0000);
			cpus.push(c);
		}

		// Warm all 4 vCPUs with distinct (CR3, CPL) keys.
		for c in &mut cpus {
			let ret = ex.execute(c, &mut m.board, 100);
			assert_eq!(ret, Some(3));
			assert_eq!(c.gpr[0] as u32, 42);
			c.rip = 0x11_0000;
		}

		// Record jmp_gen and TLB tags for each of the 4 slots.
		let slot_gens: Vec<u64> = (0..4).map(|i| {
			let k = JitExecutor::tlb_key_of(&cpus[i], &m.board);
			let s = ex.slots.iter().find(|s| s.valid && s.tlb_key == k).unwrap();
			assert!(s.tlb_r[((0x12_0000u64 >> 12) & TLB_MASK) as usize].tag == 0x12_0000);
			assert!(s.tlb_w[((0x12_1000u64 >> 12) & TLB_MASK) as usize].tag == 0x12_1000);
			s.jmp_gen
		}).collect();

		// Switch across all 4 vCPUs repeatedly: neither TLB nor jmp_gen may be flushed.
		for _ in 0..3 {
			for i in 0..4usize {
				let ret = ex.execute(&mut cpus[i], &mut m.board, 100);
				assert_eq!(ret, Some(3));
				cpus[i].rip = 0x11_0000;
			}
		}
		for i in 0..4usize {
			let k = JitExecutor::tlb_key_of(&cpus[i], &m.board);
			let s = ex.slots.iter().find(|s| s.valid && s.tlb_key == k).unwrap();
			assert_eq!(s.tlb_r[((0x12_0000u64 >> 12) & TLB_MASK) as usize].tag, 0x12_0000);
			assert_eq!(s.tlb_w[((0x12_1000u64 >> 12) & TLB_MASK) as usize].tag, 0x12_1000);
			assert_eq!(s.jmp_gen, slot_gens[i], "vCPU {i} jmp_gen bumped across SMP switch");
		}
	}

	#[test]
	fn nm_fault_and_clts_and_non_tlb_interp_preserve_tlb() {
		let mut m = setup_paged_machine(1);
		// Block 1 at 0x11_0000:
		//   mov eax, [0x12_0000]  ; 8B 04 25 00 00 12 00
		//   mov [0x12_1000], eax  ; 89 04 25 00 10 12 00
		//   movaps xmm0, xmm1     ; 0F 28 C1 (raises #NM when CR0.TS=1)
		let code1 = [
			0x8B, 0x04, 0x25, 0x00, 0x00, 0x12, 0x00,
			0x89, 0x04, 0x25, 0x00, 0x10, 0x12, 0x00,
			0x0F, 0x28, 0xC1,
		];
		m.board.hw.ram[0x11_0000..0x11_0000 + code1.len()].copy_from_slice(&code1);
		// At 0x11_2000: clts (0F 06); cpuid (0F A2); mov eax, [0x12_0000]; ud2
		let code2 = [0x0F, 0x06, 0x0F, 0xA2, 0x8B, 0x04, 0x25, 0x00, 0x00, 0x12, 0x00, 0x0F, 0x0B];
		m.board.hw.ram[0x11_2000..0x11_2000 + code2.len()].copy_from_slice(&code2);

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let mut cpu = Cpu::new(Mode::Bits64);
		init_64_cpu(&mut cpu, 0, 0x10_0000, 0, 0x11_0000);
		cpu.sys.cr0 |= 1 << 3; // CR0.TS = 1

		// Retire first 2 insns, then hit Exit::Fault(7) on movaps.
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(2));
		let gen_before = ex.slots[ex.active_slot].jmp_gen;
		let r_idx = ((0x12_0000u64 >> 12) & TLB_MASK) as usize;
		let w_idx = ((0x12_1000u64 >> 12) & TLB_MASK) as usize;
		assert_eq!(ex.slots[ex.active_slot].tlb_r[r_idx].tag, 0x12_0000);
		assert_eq!(ex.slots[ex.active_slot].tlb_w[w_idx].tag, 0x12_1000);

		// At movaps with CR0.TS=1: execute returns None (#NM).
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), None);
		// Emulate #NM handler running CLTS and CPUID via interpreter:
		cpu.rip = 0x11_2000;
		let _ = cpu.run_step(&mut m.board); // clts (clears CR0.TS)
		assert_eq!(cpu.sys.cr0 & (1 << 3), 0);
		// Next execute at cpuid -> returns None (non-TLB-flushing).
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), None);
		let _ = cpu.run_step(&mut m.board); // cpuid
		// Next execute runs mov eax, [0x12_0000] then ud2.
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1));

		assert_eq!(ex.slots[ex.active_slot].tlb_r[r_idx].tag, 0x12_0000);
		assert_eq!(ex.slots[ex.active_slot].tlb_w[w_idx].tag, 0x12_1000);
		assert_eq!(ex.slots[ex.active_slot].jmp_gen, gen_before);
	}

	#[test]
	fn invlpg_and_mov_cr3_invalidate_tlb() {
		let mut m = setup_paged_machine(1);
		// 0x11_0000: mov eax, [0x12_0000]; invlpg [0x12_0000]; mov eax, [0x12_0000]; ud2
		let code = [
			0x8B, 0x04, 0x25, 0x00, 0x00, 0x12, 0x00,
			0x0F, 0x01, 0x3C, 0x25, 0x00, 0x00, 0x12, 0x00,
			0x8B, 0x04, 0x25, 0x00, 0x00, 0x12, 0x00,
			0x0F, 0x0B,
		];
		m.board.hw.ram[0x11_0000..0x11_0000 + code.len()].copy_from_slice(&code);
		// 0x11_2000: mov cr3, rax (0F 22 D8); nop (90); ud2
		let code_cr3 = [0x0F, 0x22, 0xD8, 0x90, 0x0F, 0x0B];
		m.board.hw.ram[0x11_2000..0x11_2000 + code_cr3.len()].copy_from_slice(&code_cr3);

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let mut cpu = Cpu::new(Mode::Bits64);
		init_64_cpu(&mut cpu, 0, 0x10_0000, 0, 0x11_0000);

		let r_idx = ((0x12_0000u64 >> 12) & TLB_MASK) as usize;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1));
		assert_eq!(ex.slots[ex.active_slot].tlb_r[r_idx].tag, 0x12_0000);
		let gen_before_invlpg = ex.slots[ex.active_slot].jmp_gen;

		// invlpg -> None -> step -> next execute must have flushed TLB & bumped jmp_gen.
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), None);
		let _ = cpu.run_step(&mut m.board);
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1));
		assert_ne!(ex.slots[ex.active_slot].jmp_gen, gen_before_invlpg);

		// Now test MOV CR3 with the SAME CR3 value.
		let gen_before_cr3 = ex.slots[ex.active_slot].jmp_gen;
		cpu.rip = 0x11_2000;
		cpu.gpr[0] = 0x10_0000;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), None);
		let _ = cpu.run_step(&mut m.board); // mov cr3, rax
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1)); // nop
		assert_ne!(ex.slots[ex.active_slot].jmp_gen, gen_before_cr3);
	}

	#[test]
	fn new_code_page_selectively_invalidates_other_slot_tlb_w() {
		let mut m = setup_paged_machine(2);
		// vCPU 0 writes to 0x13_0000 (will become code) and 0x14_0000 (stays data)
		let code0 = [
			0xC7, 0x04, 0x25, 0x00, 0x00, 0x13, 0x00, 0x90, 0x90, 0x0F, 0x0B, // mov dword [0x13_0000], 0x0B0F9090
			0xC7, 0x04, 0x25, 0x00, 0x00, 0x14, 0x00, 0x11, 0x22, 0x33, 0x44, // mov dword [0x14_0000], 0x44332211
			0x0F, 0x0B,
		];
		m.board.hw.ram[0x11_0000..0x11_0000 + code0.len()].copy_from_slice(&code0);

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let mut cpu0 = Cpu::new(Mode::Bits64);
		init_64_cpu(&mut cpu0, 0, 0x10_0000, 0, 0x11_0000);
		let mut cpu1 = Cpu::new(Mode::Bits64);
		init_64_cpu(&mut cpu1, 1, 0x10_4000, 0, 0x13_0000);

		assert_eq!(ex.execute(&mut cpu0, &mut m.board, 100), Some(2));
		let k0 = JitExecutor::tlb_key_of(&cpu0, &m.board);
		let w_code = ((0x13_0000u64 >> 12) & TLB_MASK) as usize;
		let w_data = ((0x14_0000u64 >> 12) & TLB_MASK) as usize;
		{
			let s0 = ex.slots.iter().find(|s| s.valid && s.tlb_key == k0).unwrap();
			assert_eq!(s0.tlb_w[w_code].tag, 0x13_0000);
			assert_eq!(s0.tlb_w[w_data].tag, 0x14_0000);
		}

		// vCPU 1 compiles and executes on 0x13_0000 (which cpu0 wrote nop; nop; ud2 to!).
		assert_eq!(ex.execute(&mut cpu1, &mut m.board, 100), Some(2));

		// cpu0's slot must have 0x13_0000 invalidated in tlb_w, while 0x14_0000 remains cached!
		let s0 = ex.slots.iter().find(|s| s.valid && s.tlb_key == k0).unwrap();
		assert_eq!(s0.tlb_w[w_code].tag, u64::MAX);
		assert_eq!(s0.tlb_w[w_data].tag, 0x14_0000);
	}

	#[test]
	fn jit_clts_syncs_cr0_and_clears_nm() {
		let mut m = setup_paged_machine(1);
		// clts; movaps xmm0, xmm1; ud2
		let code = [0x0F, 0x06, 0x0F, 0x28, 0xC1, 0x0F, 0x0B];
		m.board.hw.ram[0x11_0000..0x11_0000 + code.len()].copy_from_slice(&code);

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let mut cpu = Cpu::new(Mode::Bits64);
		init_64_cpu(&mut cpu, 0, 0x10_0000, 0, 0x11_0000);
		cpu.sys.cr0 |= 1 << 3; // CR0.TS = 1
		cpu.fpu.xmm[1] = 0xDEAD_BEEF_CAFE_BABE_0123_4567_89AB_CDEF;

		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(2));
		assert_eq!(cpu.sys.cr0 & (1 << 3), 0);
		assert_eq!(cpu.fpu.xmm[0], cpu.fpu.xmm[1]);
	}

	#[test]
	fn jit_mmx_syncs_fpu_st_tag_and_top() {
		let mut m = setup_paged_machine(1);
		// paddw mm0, mm1; ud2
		let code_mmx = [0x0F, 0xFD, 0xC1, 0x0F, 0x0B];
		m.board.hw.ram[0x11_0000..0x11_0000 + code_mmx.len()].copy_from_slice(&code_mmx);
		// emms; ud2
		let code_emms = [0x0F, 0x77, 0x0F, 0x0B];
		m.board.hw.ram[0x11_1000..0x11_1000 + code_emms.len()].copy_from_slice(&code_emms);

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let mut cpu = Cpu::new(Mode::Bits64);
		init_64_cpu(&mut cpu, 0, 0x10_0000, 0, 0x11_0000);
		cpu.fpu.top = 3;
		cpu.fpu.tag = 0xAA55;
		cpu.fpu.st[0].m = 0x0001_0002_0003_0004;
		cpu.fpu.st[0].se = 0x3FFF;
		cpu.fpu.st[1].m = 0x0010_0020_0030_0040;
		cpu.fpu.st[1].se = 0x3FFE;

		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1));
		assert_eq!(cpu.fpu.st[0].m, 0x0011_0022_0033_0044);
		assert_eq!(cpu.fpu.st[0].se, 0xFFFF);
		assert_eq!(cpu.fpu.st[1].se, 0x3FFE);
		assert_eq!(cpu.fpu.top, 0);
		assert_eq!(cpu.fpu.tag, 0);

		cpu.rip = 0x11_1000;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1));
		assert_eq!(cpu.fpu.tag, 0xFFFF);
	}

	#[test]
	fn jit_x87_syncs_fpu_state() {
		let mut m = setup_paged_machine(1);
		// fld1; fld1; faddp st(1), st(0); fnstsw ax; ud2
		let code = [0xD9, 0xE8, 0xD9, 0xE8, 0xDE, 0xC1, 0xDF, 0xE0, 0x0F, 0x0B];
		m.board.hw.ram[0x11_0000..0x11_0000 + code.len()].copy_from_slice(&code);

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let mut cpu = Cpu::new(Mode::Bits64);
		init_64_cpu(&mut cpu, 0, 0x10_0000, 0, 0x11_0000);

		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(4));
		assert_eq!(cpu.fpu.top, 7);
		assert_eq!(cpu.fpu.st[7].m, 1u64 << 63);
		assert_eq!(cpu.fpu.st[7].se, 0x4000);
		assert_eq!(cpu.fpu.tag, 0x3FFF);
		assert_eq!(cpu.gpr[0] & 0xFFFF, (7u64) << 11);
	}
}
