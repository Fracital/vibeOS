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
use std::fmt::Write as _;
use std::sync::atomic::{AtomicU64, Ordering};

use vibe_cpu::system::Access;
use vibe_cpu::{Bus, Cpu, Mode};
use vibe_dev::machine::{BlockExecutor, Board};

use crate::{Jit, JitState, JmpEntry, MemoryModel, Options, TlbEntry, JMP_CACHE_SIZE, SS, TLB_MASK, TLB_SIZE};

/// Entries of a block address before it is compiled (single-threaded / fewer than 4 workers).
pub const DEFAULT_HOT: u32 = 16;
/// Entries of a block address before it is compiled on warm 64-bit AOT runs (>= 64K records).
pub const DEFAULT_HOT_WARM: u32 = 4;
/// Entries of a block address before it is compiled when background workers >= 4.
pub const DEFAULT_HOT_PARALLEL: u32 = 64;
/// Background compile threads.
pub const DEFAULT_WORKERS: usize = 4;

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
	/// Summed CPU compile time across background worker threads (not guest-thread wall stall).
	pub worker_compile_ns: AtomicU64,
	/// blocks mapped from the AOT cache, cache records loaded, load time, records written
	pub aot_hits: AtomicU64,
	pub aot_loaded: AtomicU64,
	pub aot_load_us: AtomicU64,
	pub aot_written: AtomicU64,
	/// time spent mapping blocks (relocation patching and making the code executable)
	pub install_ns: AtomicU64,
	/// time spent in AOT cache lookup and decode (`find_view_p2` + `decode_code`)
	pub aot_decode_ns: AtomicU64,
}

pub static STATS: MachineStats = MachineStats {
	jit_insns: AtomicU64::new(0),
	interp_steps: AtomicU64::new(0),
	calls: AtomicU64::new(0),
	flushes: AtomicU64::new(0),
	blocks: AtomicU64::new(0),
	compile_ns: AtomicU64::new(0),
	worker_compile_ns: AtomicU64::new(0),
	aot_hits: AtomicU64::new(0),
	aot_loaded: AtomicU64::new(0),
	aot_load_us: AtomicU64::new(0),
	aot_written: AtomicU64::new(0),
	install_ns: AtomicU64::new(0),
	aot_decode_ns: AtomicU64::new(0),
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
		STATS.calls.load(Ordering::Relaxed).saturating_sub(i),
		i,
		STATS.blocks.load(Ordering::Relaxed),
		STATS.compile_ns.load(Ordering::Relaxed) as f64 / 1e6,
		STATS.flushes.load(Ordering::Relaxed)
	) + &format!(
		"; AOT cache: {} records loaded in {:.1} ms, {} blocks mapped from it, {} written; aot decode {:.1} ms; mapping blocks {:.1} ms; worker compile {:.1} ms",
		STATS.aot_loaded.load(Ordering::Relaxed),
		STATS.aot_load_us.load(Ordering::Relaxed) as f64 / 1e3,
		STATS.aot_hits.load(Ordering::Relaxed),
		STATS.aot_written.load(Ordering::Relaxed),
		STATS.aot_decode_ns.load(Ordering::Relaxed) as f64 / 1e6,
		STATS.install_ns.load(Ordering::Relaxed) as f64 / 1e6,
		STATS.worker_compile_ns.load(Ordering::Relaxed) as f64 / 1e6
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
		let auto_workers = std::thread::available_parallelism()
			.map(|n| (n.get() / 2).clamp(4, 8))
			.unwrap_or(DEFAULT_WORKERS);
		let workers: usize = env("VIBE_JIT_WORKERS").unwrap_or(auto_workers);
		let default_hot = if workers >= 4 { DEFAULT_HOT_PARALLEL } else { DEFAULT_HOT };
		Config {
			hot: env("VIBE_JIT_HOT").unwrap_or(default_hot),
			workers,
			aot: if std::env::var("VIBE_JIT_AOT").is_ok_and(|v| v == "0") { None } else { Some(crate::aot::default_dir()) },
		}
	}
}

/// Records written per segment while running; the rest are written when the executor drops.
const AOT_WRITE_EVERY: usize = 4096;
/// Default pre-open AOT cache guard limits (0 disables a limit).
/// Override with `VIBE_JIT_AOT_MAX_RECORDS` and `VIBE_JIT_AOT_MAX_SEGMENTS`.
const DEFAULT_AOT_MAX_RECORDS: u64 = 1_000_000;
const DEFAULT_AOT_MAX_SEGMENTS: usize = 4096;

const TLB_DIRTY_CAP: usize = 256;
const TLB_GLOBAL_WORDS: usize = TLB_SIZE / 64;
const LARGE_TLB_SIZE: usize = 16;
// Sized for multi-app NT 6.x+ desktops (20-30 active processes x Ring 0/3 pairs) without
// LRU thrashing on SwapContext / KiAttachProcess / SYSEXIT. Allocated lazily per seen key.
const TLB_SLOTS: usize = 64;
const CR3_SWAP_SLOTS: usize = 48;

#[derive(Clone, Copy)]
struct Cr3SlotEntry {
	cr3: u64,
	idx: usize,
	ptr: *mut TlbSlot,
}

impl Cr3SlotEntry {
	const EMPTY: Self = Self { cr3: u64::MAX, idx: usize::MAX, ptr: std::ptr::null_mut() };
}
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
type JmpKey = (u32, u32, u32, u64);

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum PendingTlbAction {
	#[default]
	None,
	Invlpg(u64),
	/// Non-global TLB flush (MOV CR3 with CR4.PGE set): keeps PTE.G entries valid.
	FlushNonGlobal,
	/// Full flush of paged slots (MOV CR0 toggling/keeping CR0.PG=1); keeps unpaged slots warm.
	FlushPagedVcpuSlots,
	/// Full TLB flush (MOV CR4, MOV CR3 without CR4.PGE, INVPCID, LMSW, WRMSR).
	FlushVcpuSlots,
}

#[derive(Clone, Copy, Default)]
struct VcpuPending {
	pending: bool,
	prev_cr0_pg: bool,
	action: PendingTlbAction,
	last_icount: u64,
	// Remaining slice budget cap and step counter after BudgetJmpCacheTooBig / BudgetBlockTooBig
	// so slice-tail bounces do not repeat full JitState setup until a larger budget arrives.
	tail_skip_len: u64,
	tail_skip_left: u8,
}

/// Compact TLB action stored in `MissFast` (`Invlpg` is never cached with `left > 0`).
#[derive(Clone, Copy, Default, PartialEq, Eq)]
#[repr(u8)]
enum CachedTlbAction {
	#[default]
	None = 0,
	FlushNonGlobal = 1,
	FlushVcpuSlots = 2,
	FlushPagedVcpuSlots = 3,
}

impl CachedTlbAction {
	#[inline(always)]
	fn from_pending(action: PendingTlbAction) -> Self {
		match action {
			PendingTlbAction::None | PendingTlbAction::Invlpg(_) => Self::None,
			PendingTlbAction::FlushNonGlobal => Self::FlushNonGlobal,
			PendingTlbAction::FlushPagedVcpuSlots => Self::FlushPagedVcpuSlots,
			PendingTlbAction::FlushVcpuSlots => Self::FlushVcpuSlots,
		}
	}

	#[inline(always)]
	fn into_pending(self) -> PendingTlbAction {
		match self {
			Self::None => PendingTlbAction::None,
			Self::FlushNonGlobal => PendingTlbAction::FlushNonGlobal,
			Self::FlushPagedVcpuSlots => PendingTlbAction::FlushPagedVcpuSlots,
			Self::FlushVcpuSlots => PendingTlbAction::FlushVcpuSlots,
		}
	}
}

/// Direct-mapped cache entry for fast-pathing both stable misses (unsupported/queued) and
/// cold blocks before touching TLB slots or copying `JitState`.
#[derive(Clone, Copy)]
struct MissFast {
	tag: u64,
	/// Holds `Jit::inval_generation()` for cold blocks (so unrelated installs do not thrash
	/// the cache) and `Jit::generation()` for stable misses.
	epoch: u64,
	left: u16,
	skipped: u16,
	action: CachedTlbAction,
	cold: bool,
	queued: bool,
}

impl MissFast {
	const EMPTY: Self = Self {
		tag: u64::MAX,
		epoch: 0,
		left: 0,
		skipped: 0,
		action: CachedTlbAction::None,
		cold: false,
		queued: false,
	};
}

/// Cached 2 MiB / 4 MiB large-page translation for avoiding repeated 4-level page walks.
#[derive(Clone, Copy)]
struct LargeTlbEntry {
	/// Virtual base address (aligned to `mask + 1`), or `u64::MAX` when empty.
	vbase: u64,
	/// Physical base address (aligned to `mask + 1`).
	pbase: u64,
	/// Page offset mask (`0x1F_FFFF` for 2 MiB, `0x3F_FFFF` for 4 MiB).
	mask: u64,
	/// True when the leaf entry has PTE.G set while CR4.PGE is enabled.
	global: bool,
	/// True after a `Write` access passed `cpu.sys.translate` (so W=1 and D=1).
	writable_dirty: bool,
}

impl LargeTlbEntry {
	const EMPTY: Self = Self {
		vbase: u64::MAX,
		pbase: 0,
		mask: 0,
		global: false,
		writable_dirty: false,
	};
}

struct TlbSlot {
	tlb_r: Box<[TlbEntry; TLB_SIZE]>,
	tlb_w: Box<[TlbEntry; TLB_SIZE]>,
	tlb_r_global: Box<[u64; TLB_GLOBAL_WORDS]>,
	tlb_w_global: Box<[u64; TLB_GLOBAL_WORDS]>,
	large_tlb: Box<[LargeTlbEntry; LARGE_TLB_SIZE]>,
	large_tlb_next: usize,
	jmp_cache: Box<[JmpEntry]>,
	code_page_cache: Box<[(u64, u64); CODE_PAGE_CACHE_SIZE]>,
	/// Sound over-approximation of every 4 KiB linear page fetched for execution since the
	/// last jmp_gen bump (survives evictions from the 64-entry direct-mapped code_page_cache).
	exec_va_bloom: Box<[u64; EXEC_VA_BLOOM_WORDS]>,
	tlb_r_dirty: Box<[u16; TLB_DIRTY_CAP]>,
	tlb_r_len: usize,
	tlb_w_dirty: Box<[u16; TLB_DIRTY_CAP]>,
	tlb_w_len: usize,
	tlb_key: TlbKey,
	jmp_key: JmpKey,
	jmp_gen: u64,
	global_epoch: u64,
	vcpu_mask: u64,
	last_used: u64,
	dirty: bool,
	dirty_nonglobal: bool,
	has_nonglobal_code: bool,
	valid: bool,
}

impl TlbSlot {
	fn new() -> Self {
		TlbSlot {
			tlb_r: Box::new([TlbEntry::EMPTY; TLB_SIZE]),
			tlb_w: Box::new([TlbEntry::EMPTY; TLB_SIZE]),
			tlb_r_global: Box::new([0; TLB_GLOBAL_WORDS]),
			tlb_w_global: Box::new([0; TLB_GLOBAL_WORDS]),
			large_tlb: Box::new([LargeTlbEntry::EMPTY; LARGE_TLB_SIZE]),
			large_tlb_next: 0,
			// Allocate directly on the heap so JMP_CACHE_SET_BITS=15 (2.0 MiB) never overflows debug test stacks.
			jmp_cache: vec![JmpEntry::EMPTY; JMP_CACHE_SIZE].into_boxed_slice(),
			code_page_cache: Box::new([(u64::MAX, 0); CODE_PAGE_CACHE_SIZE]),
			exec_va_bloom: Box::new([0; EXEC_VA_BLOOM_WORDS]),
			tlb_r_dirty: Box::new([0; TLB_DIRTY_CAP]),
			tlb_r_len: 0,
			tlb_w_dirty: Box::new([0; TLB_DIRTY_CAP]),
			tlb_w_len: 0,
			tlb_key: (u64::MAX, u8::MAX, 0, 0, 0, false, 0, 0),
			jmp_key: (0, 0, 0, u64::MAX),
			jmp_gen: 1,
			global_epoch: 1,
			vcpu_mask: 0,
			last_used: 0,
			dirty: true,
			dirty_nonglobal: false,
			has_nonglobal_code: false,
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
	tlb_r_global: *mut u64,
	tlb_w_global: *mut u64,
	large_tlb: *mut LargeTlbEntry,
	large_tlb_next: *mut usize,
	has_nonglobal_code: *mut bool,
	code_page_cache: *mut (u64, u64),
	exec_va_bloom: *mut u64,
	exec_code_page_cache: *mut (u64, u64),
	tlb_r_dirty: Box<[u16; TLB_DIRTY_CAP]>,
	tlb_r_len: usize,
	tlb_w_dirty: Box<[u16; TLB_DIRTY_CAP]>,
	tlb_w_len: usize,
	/// bytes of each watched physical page that compiled blocks came from (bit per byte)
	code_map: crate::FastMap<u64, Box<[u64; 64]>>,
	/// physical pages newly entered into `code_map` during `jit.run` (drained after return)
	new_code_pages: Vec<u64>,
	#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
	fastmem_arena: *mut crate::fastmem::FastmemArena,
	#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
	fastmem_trap: *mut crate::fastmem::SmcTrap,
	/// Disjoint same-CR3 per-CPL TlbSlots for in-place CPL swaps (e.g. WinCE 0<->1<->3, Win64 0<->3)
	/// inside hle_pm_step/hle_swap_cpl64. Stored in Ctx so JitState layout stays unchanged.
	cpl_slots: [*mut TlbSlot; 4],
	cpl_slot_idxs: [usize; 4],
	active_slot_idx: usize,
	active_slot_cpl: u8,
	/// Target linear address invalidated by CB_INVLPG_PM during the current jit.run call.
	invlpg_pending_va: Option<u64>,
	/// Deduplicated valid non-dirty slots used by this vCPU (active + cpl_slots + other CR3s).
	/// CB_INVLPG_PM skips any entry matching active_slot_idx to prevent aliasing active pointers
	/// and never dereferences cpl_slots during invlpg.
	vcpu_slots: [*mut TlbSlot; TLB_SLOTS],
	vcpu_slot_idxs: [usize; TLB_SLOTS],
	vcpu_slot_len: usize,
	/// True when active_slot + vcpu_slots cover every valid non-dirty slot used by this vCPU.
	invlpg_all_covered: bool,
	/// Disjoint same-vCPU/CPL/mode/CR4/EFER non-dirty TlbSlots for distinct CR3 values
	/// used by CB_SWAP_CR3 (0xF3). Never aliases cpl_slots[0..4] (different CR3).
	cr3_slots: [Cr3SlotEntry; CR3_SWAP_SLOTS],
	cr3_slot_count: usize,
	/// Current active slot pointer/CR3 while cr3_slots are armed during jit.run.
	active_slot_ptr: *mut TlbSlot,
	active_slot_cr3: u64,
	/// Full slot table slice while armed during jit.run (used by hle_swap_cr3 peer CPL re-arm).
	slots_base: *mut TlbSlot,
	slots_len: usize,
	/// Set when hle_swap_cr3 swapped CR3 in-place so post-run marks sibling vCPU slots
	/// dirty_nonglobal and invalidates executor code_page_cache.
	cr3_swapped_nonglobal: bool,
	/// Set when CB_FLUSH_TLB_ALL (CR4.PGE toggle) ran in-place so post-run marks all
	/// sibling vCPU slots fully dirty (including PTE.G entries) and invalidates code_page_cache.
	flush_all_vcpu_slots: bool,
	/// Disjoint 16-bit CPL0 CR0.PE|CR0.PG peer TlbSlot pair (paged PM <-> unpaged RM)
	/// so win2k NTLDR BIOS thunks (0x243/0x3a8) swap slots inside hle_pm_step without exiting.
	cr0_active_slot: *mut TlbSlot,
	cr0_peer_slot: *mut TlbSlot,
	cr0_peer_idx: usize,
	cr0_active_cr0: u64,
	cr0_peer_cr0: u64,
	cr0_code_watch: *mut u8,
	cr0_code_watch_pages: u64,
	cr0_swapped: bool,
	/// Set when swap_active_and_cr0_slot toggles CR0.PG inside a jit.run slice so
	/// post-run marks sibling paged slots dirty even after a 1->0->1 round-trip.
	cr0_pg_toggled: bool,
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

unsafe extern "C" fn on_code_install_cb(bus_ctx: *mut c_void, page: u64, off: u16, len: u16) {
	if bus_ctx.is_null() {
		return;
	}
	unsafe {
		let c = &mut *(bus_ctx as *mut Ctx);
		let m = c.code_map.entry(page).or_insert_with(|| Box::new([0u64; 64]));
		let is_new = m.iter().all(|&w| w == 0);
		mark(m, off as usize, len as usize);
		if is_new {
			c.new_code_pages.push(page);
			if !c.board.is_null() {
				(*c.board).hw.watch_code_page(page);
			}
			#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
			if !c.fastmem_arena.is_null() && !c.fastmem_trap.is_null() {
				let _ = (*c.fastmem_trap).protect_page(&mut *c.fastmem_arena, page);
			}
		}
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
	worker_compile_ns_seen: u64,
	aot_hits_seen: u64,
	install_ns_seen: u64,
	aot_decode_ns_seen: u64,
	/// Batched interpreter step counter flushed to `STATS.interp_steps` to avoid per-step atomic RMWs.
	interp_steps_local: u64,
	/// Batched `execute()` call counter flushed to `STATS.calls`.
	calls_local: u64,
	/// Batched compiled instruction counter flushed to `STATS.jit_insns`.
	jit_insns_local: u64,
	/// entries before a block is compiled (cold code stays on the interpreter)
	hot: u32,
	/// true when `hot` may auto-switch by guest bitness (64-bit -> 16, 16/32-bit -> 64)
	hot_auto: bool,
	/// compile worker threads (0 compiles inline)
	workers: usize,
	aot_dir: Option<std::path::PathBuf>,
	aot_db: Option<std::sync::Arc<crate::aot::Db>>,
	aot_writer: Option<AotWriter>,
	/// Per-mode `(part_dir, version)` cache handles so `m16 <-> m32` switches never re-index or spam.
	aot_dbs: std::collections::HashMap<(std::path::PathBuf, u64), Option<std::sync::Arc<crate::aot::Db>>>,
	/// `(part_dir, version)` for the currently bound AOT handle.
	aot_db_key: Option<(std::path::PathBuf, u64)>,
	/// Cached `mode_bits` matching `aot_db_key` so steady-state `execute()` does zero `PathBuf` allocations.
	aot_db_mode: Option<u32>,
	/// Cached `Jit::aot_version()` for the active JIT/fastmem options.
	aot_ver_cached: Option<u64>,
	/// Mode-indexed AOT handles (`0=m16`, `1=m32`, `2=m64`) so `m16 <-> m32` switches skip
	/// `aot_version()` string allocations, `PathBuf` joins, and `HashMap` lookups.
	aot_mode_dbs: [Option<Option<std::sync::Arc<crate::aot::Db>>>; 3],
	/// Cached `VIBE_JIT_AOT_MAX_RECORDS` guard (0 = unlimited).
	aot_max_records: u64,
	/// Cached `VIBE_JIT_AOT_MAX_SEGMENTS` guard (0 = unlimited).
	aot_max_segments: usize,
	/// Cached `VIBE_JIT_MAX_INSNS` value (clamped to 16..=1024).
	jit_max_insns: usize,
	/// True when the previous `execute()` call ran compiled code (skips 384 KiB `misses_fast` probe before `hot_jmp_hit`).
	last_exec_hit_jit: bool,
	/// True once this executor has entered paging (`CR0.PG=1`); allows skipping per-step `VcpuPending` churn in real mode.
	ever_paged: bool,
	/// Reusable scratch buffer for multi-page `board.hw.code_writes` drains.
	code_writes_buf: Vec<u64>,
	/// Last page that had a partial SMC invalidation (`u64::MAX` when none).
	smc_burst_page: u64,
	/// Guest `icount` of `smc_burst_page`'s last partial SMC invalidation.
	smc_burst_icount: u64,
	/// VIBE_JIT_PROFILE: count the instructions left to the interpreter, by encoding
	profile: bool,
	/// VIBE_JIT_PROFILE_MISSES=1: disable `misses_fast` and decode every miss opcode with iced_x86
	profile_misses: bool,
	misses: HashMap<String, u64>,
	/// VIBE_JIT_PROFILE: exit reasons and RIPs from Jit::run() and early execute() returns
	exit_reasons: HashMap<String, u64>,
	exit_rips: HashMap<u64, u64>,
	exit_rip_causes: HashMap<u64, HashMap<String, u64>>,
	exit_label_buf: String,
	exit_runs: u64,
	exit_retired_sum: u64,
	budget_min: u64,
	budget_max: u64,
	budget_sum: u64,
	tlb_slot_switches: u64,
	hot_jmp_hits: u64,
	hot_jmp_misses: u64,
	cpl_switches: u64,
	/// Cached VIBE_JIT_ARENA_MB limit (None = 512 MiB in 64-bit mode, 768 MiB otherwise on native hosts, 384 MiB on wasm32)
	max_arena_bytes: Option<usize>,
	/// Cached VIBE_PERF_BREAKDOWN=1 flag (zero overhead when false)
	perf_breakdown: bool,
	perf_setup_ns: u64,
	perf_run_ns: u64,
	perf_post_ns: u64,
	perf_aot_write_ns: u64,
	perf_total_exec_ns: u64,
	perf_calls: u64,
	perf_early_none: u64,
	perf_retired: u64,
	/// Guest-thread host stall ns (AOT open, enqueue backpressure) pending drain by `Machine`.
	host_stall_ns: u64,
	/// direct-mapped cache of stable and cold misses before copying `JitState`
	misses_fast: Box<[MissFast]>,
	/// Per-context software TLB tables and indirect dispatch caches (LRU across vCPUs / CR3 / CPL).
	slots: Vec<TlbSlot>,
	/// Compact copy of each slot's `tlb_key` so slot lookup stays L1-resident instead of striding 2 MiB slots.
	slot_keys: Vec<TlbKey>,
	active_slot: usize,
	lru_tick: u64,
	global_epoch_next: u64,
	vcpu_pending: [VcpuPending; VCPU_TRACK],
	overflow_pending: bool,
	last_budget_tail: bool,
	/// Cached slot-arming key `(active_idx, cur_jmp_key, apic_id, can_swap_cr3)` so repeated
	/// same-context `execute()` calls skip the 64-slot scan and `ctx` table rebuild.
	/// Invalidated on any slot switch, eviction, dirty mark, code write, CPL/CR3 change, or `!paged`.
	arm_cache_key: Option<(usize, JmpKey, usize, bool)>,
	/// 1-bit-per-4KiB-page watched-code bitmap for unpaged flat-RAM writes.
	code_watch: Vec<u8>,
	/// Cached fetch code-page translations to skip 4-level page walks across calls.
	code_page_cache: [(u64, u64); CODE_PAGE_CACHE_SIZE],
	last_code_tlb_key: TlbKey,
	/// Opt-in `VIBE_JIT_FASTMEM=1` zero-copy `memfd` alias + `PROT_READ` SMC trapping.
	fastmem_enabled: bool,
	#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
	fastmem_trap: Option<crate::fastmem::SmcTrap>,
	#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
	fastmem_arena: Option<crate::fastmem::FastmemArena>,
	#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
	fastmem_mapped: Option<(i32, usize)>,
	#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
	fastmem_dirty: Vec<u64>,
	#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
	fastmem_in_sync: bool,
	/// Counts `unpaged_flat` toggles so NTLDR-style CR0.PG thunk loops latch fastmem off
	/// instead of calling `set_fastmem()` -> `flush()` on every BIOS INT 13h call.
	fastmem_last_unpaged: Option<bool>,
	fastmem_toggles: u8,
}

const MISS_BITS: u32 = 16;
const MISS_SLOTS: usize = 1 << MISS_BITS; // 65536 entries (~1.5 MiB, fits in L3)
const CODE_PAGE_CACHE_BITS: u32 = 8;
const CODE_PAGE_CACHE_SIZE: usize = 1 << CODE_PAGE_CACHE_BITS;
const CODE_PAGE_CACHE_MASK: usize = CODE_PAGE_CACHE_SIZE - 1;
/// 4096-bit (512-byte) per-slot bloom filter tracking linear code pages since jmp_gen bumped.
const EXEC_VA_BLOOM_WORDS: usize = 64;
const EXEC_VA_BLOOM_BITS: usize = EXEC_VA_BLOOM_WORDS * 64;

type AotJob = (std::sync::Arc<crate::aot::Db>, Vec<crate::aot::Record>);

struct AotWriter {
	tx: Option<std::sync::mpsc::SyncSender<AotJob>>,
	handle: Option<std::thread::JoinHandle<()>>,
}

fn write_aot_batch(db: &crate::aot::Db, recs: &[crate::aot::Record]) {
	match db.write(recs) {
		Ok(path) => {
			STATS.aot_written.fetch_add(recs.len() as u64, Ordering::Relaxed);
			if let Some(p) = path {
				println!("[jit] wrote {} blocks to {}", recs.len(), p.display());
			}
		}
		Err(e) => eprintln!("[jit] AOT cache write failed: {e}"),
	}
}

impl JitExecutor {
	fn ensure_aot_writer(&mut self) -> Option<&std::sync::mpsc::SyncSender<AotJob>> {
		if self.aot_writer.is_none() {
			// Bound queued batches to keep memory capped while moving VJA3 deflate off the guest thread.
			let (tx, rx) = std::sync::mpsc::sync_channel::<AotJob>(4);
			let handle = std::thread::Builder::new()
				.name("vibe-aot-writer".into())
				.spawn(move || {
					while let Ok((db, recs)) = rx.recv() {
						write_aot_batch(&db, &recs);
					}
				})
				.ok()?;
			self.aot_writer = Some(AotWriter { tx: Some(tx), handle: Some(handle) });
		}
		self.aot_writer.as_ref()?.tx.as_ref()
	}

	fn flush_aot_writer(&mut self) {
		if let Some(mut w) = self.aot_writer.take() {
			drop(w.tx.take());
			if let Some(h) = w.handle.take() {
				let _ = h.join();
			}
		}
	}

	/// Enqueues compiled blocks for the background AOT writer thread, falling back to sync write.
	fn enqueue_aot(&mut self) {
		let (Some(j), Some(db)) = (self.jit.as_mut(), self.aot_db.as_ref()) else { return };
		let recs = j.take_aot_records();
		if recs.is_empty() {
			return;
		}
		let t0 = std::time::Instant::now();
		let db = std::sync::Arc::clone(db);
		if let Some(tx) = self.ensure_aot_writer() {
			if let Err(std::sync::mpsc::SendError((db, recs))) = tx.send((db, recs)) {
				write_aot_batch(&db, &recs);
			}
		} else {
			write_aot_batch(&db, &recs);
		}
		let el = t0.elapsed().as_nanos() as u64;
		self.host_stall_ns = self.host_stall_ns.saturating_add(el);
		if self.perf_breakdown {
			self.perf_aot_write_ns = self.perf_aot_write_ns.saturating_add(el);
		}
	}

	/// Writes the blocks compiled since the last write to the AOT cache and joins pending writes.
	pub fn write_aot(&mut self) {
		self.enqueue_aot();
		self.flush_aot_writer();
	}
}

impl Drop for JitExecutor {
	fn drop(&mut self) {
		self.flush_interp_steps();
		self.write_aot();
		if self.perf_breakdown {
			eprintln!(
				"[jit-breakdown] jit_run_ms={:.3} jit_setup_ms={:.3} jit_post_ms={:.3} jit_aot_write_ms={:.3} aot_decode_ms={:.3} jit_total_exec_ms={:.3} jit_calls={} jit_early_none={} jit_retired={}",
				self.perf_run_ns as f64 / 1e6,
				self.perf_setup_ns as f64 / 1e6,
				self.perf_post_ns as f64 / 1e6,
				self.perf_aot_write_ns as f64 / 1e6,
				self.jit.as_ref().map_or(self.aot_decode_ns_seen, |j| j.stats.aot_decode_ns) as f64 / 1e6,
				self.perf_total_exec_ns as f64 / 1e6,
				self.perf_calls,
				self.perf_early_none,
				self.perf_retired,
			);
		}
		if self.profile {
			let avg_ret = if self.exit_runs > 0 { self.exit_retired_sum as f64 / self.exit_runs as f64 } else { 0.0 };
			let avg_bud = if self.exit_runs > 0 { self.budget_sum as f64 / self.exit_runs as f64 } else { 0.0 };
			let min_bud = if self.budget_min == u64::MAX { 0 } else { self.budget_min };
			eprintln!(
				"[jit-exit] runs={} avg_retired={:.1} budget_avg={:.1} budget_min={} budget_max={} hot_jmp_hit={} hot_jmp_miss={} slot_switch={} cpl_switch={}",
				self.exit_runs,
				avg_ret,
				avg_bud,
				min_bud,
				self.budget_max,
				self.hot_jmp_hits,
				self.hot_jmp_misses,
				self.tlb_slot_switches,
				self.cpl_switches,
			);
			let mut er: Vec<_> = self.exit_reasons.iter().collect();
			er.sort_by(|a, b| b.1.cmp(a.1));
			for (k, n) in er.iter().take(25) {
				eprintln!("[jit-exit] reason {n:>9} {k}");
			}
			let mut rips: Vec<_> = self.exit_rips.iter().collect();
			rips.sort_by(|a, b| b.1.cmp(a.1));
			for (rip, n) in rips.iter().take(10) {
				if let Some(causes) = self.exit_rip_causes.get(rip) {
					let mut cv: Vec<_> = causes.iter().collect();
					cv.sort_by(|a, b| b.1.cmp(a.1));
					let summary = cv
						.iter()
						.take(2)
						.map(|(k, c)| format!("{k}:{c}"))
						.collect::<Vec<_>>()
						.join(", ");
					eprintln!("[jit-exit] rip    {n:>9} 0x{rip:016x} ({summary})");
				} else {
					eprintln!("[jit-exit] rip    {n:>9} 0x{rip:016x}");
				}
			}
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
		let mut slots: Vec<TlbSlot> = Vec::with_capacity(TLB_SLOTS);
		slots.push(TlbSlot::new());
		let tlb_r_ptr = slots[0].tlb_r.as_mut_ptr();
		let tlb_w_ptr = slots[0].tlb_w.as_mut_ptr();
		let tlb_r_global_ptr = slots[0].tlb_r_global.as_mut_ptr();
		let tlb_w_global_ptr = slots[0].tlb_w_global.as_mut_ptr();
		let large_tlb_ptr = slots[0].large_tlb.as_mut_ptr();
		let large_tlb_next_ptr: *mut usize = &mut slots[0].large_tlb_next;
		let has_nonglobal_code_ptr: *mut bool = &mut slots[0].has_nonglobal_code;
		let code_page_cache_ptr = slots[0].code_page_cache.as_mut_ptr();
		let exec_va_bloom_ptr = slots[0].exec_va_bloom.as_mut_ptr();
		let jmp_cache_ptr = slots[0].jmp_cache.as_mut_ptr();
		let mut st = Box::new(JitState::new(32));
		st.bus_read = Some(bus_read);
		st.bus_write = Some(bus_write);
		st.code_xlate = Some(code_xlate);
		st.phys_read = Some(phys_read);
		st.probe = Some(probe);
		st.seg_load = Some(seg_load);
		st.seg_ver = Some(seg_ver);
		st.hle_cb = Some(hle_cb);
		st.out8_cb = Some(out8_cb);
		st.in8_cb = Some(in8_cb);
		st.out_n_cb = Some(out_n_cb);
		st.in_n_cb = Some(in_n_cb);
		st.fpu_sync = Some(fpu_sync_cb);
		st.on_code_install = Some(on_code_install_cb);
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
				tlb_r_global: tlb_r_global_ptr,
				tlb_w_global: tlb_w_global_ptr,
				large_tlb: large_tlb_ptr,
				large_tlb_next: large_tlb_next_ptr,
				has_nonglobal_code: has_nonglobal_code_ptr,
				code_page_cache: code_page_cache_ptr,
				exec_va_bloom: exec_va_bloom_ptr,
				exec_code_page_cache: std::ptr::null_mut(),
				tlb_r_dirty: Box::new([0; TLB_DIRTY_CAP]),
				tlb_r_len: 0,
				tlb_w_dirty: Box::new([0; TLB_DIRTY_CAP]),
				tlb_w_len: 0,
				code_map: Default::default(),
				new_code_pages: Vec::new(),
				#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
				fastmem_arena: std::ptr::null_mut(),
				#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
				fastmem_trap: std::ptr::null_mut(),
				cpl_slots: [std::ptr::null_mut(); 4],
				cpl_slot_idxs: [usize::MAX; 4],
				active_slot_idx: 0,
				active_slot_cpl: 0,
				invlpg_pending_va: None,
				vcpu_slots: [std::ptr::null_mut(); TLB_SLOTS],
				vcpu_slot_idxs: [usize::MAX; TLB_SLOTS],
				vcpu_slot_len: 0,
				invlpg_all_covered: false,
				cr3_slots: [Cr3SlotEntry::EMPTY; CR3_SWAP_SLOTS],
				cr3_slot_count: 0,
				active_slot_ptr: std::ptr::null_mut(),
				active_slot_cr3: u64::MAX,
				slots_base: std::ptr::null_mut(),
				slots_len: 0,
				cr3_swapped_nonglobal: false,
				flush_all_vcpu_slots: false,
				cr0_active_slot: std::ptr::null_mut(),
				cr0_peer_slot: std::ptr::null_mut(),
				cr0_peer_idx: usize::MAX,
				cr0_active_cr0: u64::MAX,
				cr0_peer_cr0: u64::MAX,
				cr0_code_watch: std::ptr::null_mut(),
				cr0_code_watch_pages: 0,
				cr0_swapped: false,
				cr0_pg_toggled: false,
			}),
			blocks_seen: 0,
			compile_ns_seen: 0,
			worker_compile_ns_seen: 0,
			aot_hits_seen: 0,
			install_ns_seen: 0,
			aot_decode_ns_seen: 0,
			interp_steps_local: 0,
			calls_local: 0,
			jit_insns_local: 0,
			// VIBE_JIT_HOT=N overrides; most XP boot code runs a handful of times and costs
			// more to compile (about 0.3 ms a block) than to interpret
			hot: cfg.hot,
			hot_auto: std::env::var_os("VIBE_JIT_HOT").is_none() && cfg.workers >= 4 && cfg.hot == DEFAULT_HOT_PARALLEL,
			profile: std::env::var_os("VIBE_JIT_PROFILE").is_some(),
			profile_misses: std::env::var("VIBE_JIT_PROFILE_MISSES").is_ok_and(|v| v == "1"),
			workers: cfg.workers,
			aot_dir: cfg.aot,
			aot_db: None,
			aot_writer: None,
			aot_dbs: std::collections::HashMap::new(),
			aot_db_key: None,
			aot_db_mode: None,
			aot_ver_cached: None,
			aot_mode_dbs: [None, None, None],
			aot_max_records: std::env::var("VIBE_JIT_AOT_MAX_RECORDS")
				.ok()
				.and_then(|v| v.parse::<u64>().ok())
				.unwrap_or(DEFAULT_AOT_MAX_RECORDS),
			aot_max_segments: std::env::var("VIBE_JIT_AOT_MAX_SEGMENTS")
				.ok()
				.and_then(|v| v.parse::<usize>().ok())
				.unwrap_or(DEFAULT_AOT_MAX_SEGMENTS),
			jit_max_insns: std::env::var("VIBE_JIT_MAX_INSNS")
				.ok()
				.and_then(|v| v.parse::<usize>().ok())
				.unwrap_or(64)
				.clamp(16, 1024),
			last_exec_hit_jit: false,
			ever_paged: false,
			code_writes_buf: Vec::new(),
			smc_burst_page: u64::MAX,
			smc_burst_icount: 0,
			misses: HashMap::new(),
			exit_reasons: HashMap::new(),
			exit_rips: HashMap::new(),
			exit_rip_causes: HashMap::new(),
			exit_label_buf: String::new(),
			exit_runs: 0,
			exit_retired_sum: 0,
			budget_min: u64::MAX,
			budget_max: 0,
			budget_sum: 0,
			tlb_slot_switches: 0,
			hot_jmp_hits: 0,
			hot_jmp_misses: 0,
			cpl_switches: 0,
			max_arena_bytes: std::env::var("VIBE_JIT_ARENA_MB")
				.ok()
				.and_then(|v| v.parse::<usize>().ok())
				.map(|mb| mb.max(8) * 1024 * 1024),
			perf_breakdown: std::env::var("VIBE_PERF_BREAKDOWN").is_ok_and(|v| v == "1"),
			perf_setup_ns: 0,
			perf_run_ns: 0,
			perf_post_ns: 0,
			perf_aot_write_ns: 0,
			perf_total_exec_ns: 0,
			perf_calls: 0,
			perf_early_none: 0,
			perf_retired: 0,
			host_stall_ns: 0,
			misses_fast: vec![MissFast::EMPTY; MISS_SLOTS].into_boxed_slice(),
			slot_keys: vec![(u64::MAX, u8::MAX, 0, 0, 0, false, 0, 0); slots.len()],
			slots,
			active_slot: 0,
			lru_tick: 0,
			global_epoch_next: 1,
			vcpu_pending: [VcpuPending::default(); VCPU_TRACK],
			overflow_pending: false,
			last_budget_tail: false,
			arm_cache_key: None,
			code_watch: Vec::new(),
			code_page_cache: [(u64::MAX, 0); CODE_PAGE_CACHE_SIZE],
			last_code_tlb_key: (u64::MAX, u8::MAX, 0, 0, 0, false, 0, 0),
			#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
			fastmem_enabled: std::env::var_os("VIBE_JIT_FASTMEM").is_none_or(|v| v != "0"),
			#[cfg(not(all(unix, target_os = "linux", target_arch = "x86_64")))]
			fastmem_enabled: false,
			#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
			fastmem_trap: None,
			#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
			fastmem_arena: None,
			#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
			fastmem_mapped: None,
			#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
			fastmem_dirty: Vec::new(),
			#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
			fastmem_in_sync: true,
			fastmem_last_unpaged: None,
			fastmem_toggles: 0,
		}
	}

	#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
	fn ensure_fastmem(&mut self, board: &Board) -> bool {
		if !self.fastmem_enabled {
			return false;
		}
		let Some(fd) = board.hw.ram.backing_fd() else {
			return false;
		};
		let aligned_len = board.hw.ram.len() & !(crate::fastmem::FASTMEM_PAGE_SIZE - 1);
		if aligned_len == 0 {
			return false;
		}
		if self.fastmem_arena.is_none() {
			let Ok(arena) = crate::fastmem::FastmemArena::new_4gib() else {
				self.fastmem_enabled = false;
				return false;
			};
			let max_pages = aligned_len / crate::fastmem::FASTMEM_PAGE_SIZE;
			let Ok(trap) = crate::fastmem::SmcTrap::register(&arena, max_pages) else {
				self.fastmem_enabled = false;
				return false;
			};
			self.fastmem_arena = Some(arena);
			self.fastmem_trap = Some(trap);
		}
		if self.fastmem_mapped != Some((fd, aligned_len)) {
			let arena = self.fastmem_arena.as_mut().unwrap();
			let trap = self.fastmem_trap.as_mut().unwrap();
			trap.unprotect_all(arena);
			if arena.map_fd_shared(0, aligned_len, fd).is_err() {
				self.fastmem_enabled = false;
				self.fastmem_trap = None;
				self.fastmem_arena = None;
				self.fastmem_mapped = None;
				return false;
			}
			let max_pages = aligned_len / crate::fastmem::FASTMEM_PAGE_SIZE;
			trap.ensure_pages(max_pages);
			self.fastmem_mapped = Some((fd, aligned_len));
			self.fastmem_in_sync = false;
		}
		if !self.fastmem_in_sync {
			let arena = self.fastmem_arena.as_mut().unwrap();
			let trap = self.fastmem_trap.as_mut().unwrap();
			// Re-protect all currently watched code pages before re-entering unpaged fastmem.
			let pages: Vec<u64> = self.ctx.code_map.keys().copied().collect();
			for page in pages {
				let _ = trap.protect_page(arena, page);
			}
			self.fastmem_in_sync = true;
		}
		true
	}

	#[cfg(not(all(unix, target_os = "linux", target_arch = "x86_64")))]
	fn ensure_fastmem(&mut self, _board: &Board) -> bool {
		false
	}

	#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
	fn drain_fastmem_dirty(&mut self, board: &mut Board) {
		let (Some(trap), Some(arena)) = (self.fastmem_trap.as_mut(), self.fastmem_arena.as_mut()) else {
			return;
		};
		self.fastmem_dirty.clear();
		let overflow = trap.drain_dirty(&mut self.fastmem_dirty);
		if overflow {
			if let Some(j) = self.jit.as_mut() {
				j.flush();
			}
			self.ctx.code_map.clear();
			self.code_watch.fill(0);
			board.hw.code_pages.clear();
			trap.unprotect_all(arena);
			self.mark_all_slots_dirty();
			self.misses_fast.fill(MissFast::EMPTY);
			STATS.flushes.fetch_add(1, Ordering::Relaxed);
			self.fastmem_dirty.clear();
			return;
		}
		if self.fastmem_dirty.is_empty() {
			return;
		}
		self.fastmem_dirty.sort_unstable();
		self.fastmem_dirty.dedup();
		let ram: &[u8] = &board.hw.ram;
		let dirty = std::mem::take(&mut self.fastmem_dirty);
		let mut watch_pages: Vec<u64> = Vec::new();
		for &page in &dirty {
			let p = page as usize;
			let now = ram.get(p..p + 0x1000).unwrap_or(&[]);
			let ranges = match self.jit.as_mut() {
				Some(j) => j.page_written(page, now),
				None => Some(Vec::new()),
			};
			match ranges {
				None => {
					watch_pages.push(page);
					let _ = trap.protect_page(arena, page);
				}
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
					watch_pages.push(page);
					let _ = trap.protect_page(arena, page);
				}
			}
		}
		for page in watch_pages {
			board.hw.watch_code_page(page);
		}
		let mut dirty = dirty;
		dirty.clear();
		self.fastmem_dirty = dirty;
	}

	#[cfg(not(all(unix, target_os = "linux", target_arch = "x86_64")))]
	fn drain_fastmem_dirty(&mut self, _board: &mut Board) {}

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
		self.code_page_cache = [(u64::MAX, 0); CODE_PAGE_CACHE_SIZE];
		self.last_code_tlb_key = (u64::MAX, u8::MAX, 0, 0, 0, false, 0, 0);
		self.arm_cache_key = None;
	}

	fn translate_code_page_with_key_slot(
		&mut self,
		cpu: &mut Cpu,
		board: &mut Board,
		lin: u64,
		tlb_key: TlbKey,
	) -> (Option<u64>, Option<usize>) {
		let lp = lin & !0xFFF;
		let slot = (((lp >> 12) as usize) ^ ((lp >> 20) as usize)) & CODE_PAGE_CACHE_MASK;
		let active = self.active_slot;
		let mut key_match_slot: Option<usize> = None;
		let slot_idx = if self.slot_keys[active] == tlb_key && self.slots[active].valid {
			key_match_slot = Some(active);
			if !self.slots[active].dirty && !self.slots[active].dirty_nonglobal {
				Some(active)
			} else {
				None
			}
		} else {
			let mut clean_slot = None;
			for (i, &k) in self.slot_keys.iter().enumerate() {
				if k == tlb_key && self.slots[i].valid {
					key_match_slot = Some(i);
					if !self.slots[i].dirty && !self.slots[i].dirty_nonglobal {
						clean_slot = Some(i);
					}
					break;
				}
			}
			clean_slot
		};
		if let Some(si) = slot_idx {
			let (cached_lp, cached_pp) = self.slots[si].code_page_cache[slot];
			if cached_lp == lp {
				Self::mark_exec_va(&mut self.slots[si].exec_va_bloom, lp);
				return (Some(cached_pp), key_match_slot);
			}
		} else if self.last_code_tlb_key == tlb_key {
			let (cached_lp, cached_pp) = self.code_page_cache[slot];
			if cached_lp == lp {
				return (Some(cached_pp), key_match_slot);
			}
		} else {
			self.code_page_cache = [(u64::MAX, 0); CODE_PAGE_CACHE_SIZE];
			self.last_code_tlb_key = tlb_key;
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
					return (None, key_match_slot);
				}
			}
		};
		if let Some(si) = slot_idx {
			self.slots[si].code_page_cache[slot] = (lp, phys_page);
			Self::mark_exec_va(&mut self.slots[si].exec_va_bloom, lp);
		} else {
			self.code_page_cache[slot] = (lp, phys_page);
		}
		(Some(phys_page), key_match_slot)
	}

	fn translate_code_page_with_key(
		&mut self,
		cpu: &mut Cpu,
		board: &mut Board,
		lin: u64,
		tlb_key: TlbKey,
	) -> Option<u64> {
		self.translate_code_page_with_key_slot(cpu, board, lin, tlb_key).0
	}

	fn translate_code_page_cached(&mut self, cpu: &mut Cpu, board: &mut Board, lin: u64) -> Option<u64> {
		let tlb_key = Self::tlb_key_of(cpu, board);
		self.translate_code_page_with_key(cpu, board, lin, tlb_key)
	}

	#[inline(always)]
	fn is_global_bit(words: &[u64; TLB_GLOBAL_WORDS], idx: usize) -> bool {
		(words[idx >> 6] & (1u64 << (idx & 63))) != 0
	}

	#[inline(always)]
	unsafe fn set_global_bit_raw(words: *mut u64, idx: usize, global: bool) {
		unsafe {
			let p = words.add(idx >> 6);
			let mask = 1u64 << (idx & 63);
			if global {
				*p |= mask;
			} else {
				*p &= !mask;
			}
		}
	}

	#[inline(always)]
	fn clear_global_bit(words: &mut [u64; TLB_GLOBAL_WORDS], idx: usize) {
		words[idx >> 6] &= !(1u64 << (idx & 63));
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

	/// Marks only paged slots (CR0.PG=1) dirty for `apic_id`. Unpaged slots map
	/// linearly to physical RAM (modulo A20) and stay valid across MOV CR0 PG transitions.
	fn mark_vcpu_slots_paged_dirty(&mut self, apic_id: usize) {
		if apic_id >= VCPU_TRACK {
			for s in &mut self.slots {
				if (s.tlb_key.2 & CR0_PG) != 0 {
					s.dirty = true;
				}
			}
			self.invalidate_code_page_cache();
			return;
		}
		let bit = 1u64 << apic_id;
		for s in &mut self.slots {
			if (s.vcpu_mask & bit) != 0 && (s.tlb_key.2 & CR0_PG) != 0 {
				s.dirty = true;
			}
		}
		self.invalidate_code_page_cache();
	}

	fn mark_vcpu_slots_nonglobal_dirty(&mut self, apic_id: usize) {
		if apic_id >= VCPU_TRACK {
			for s in &mut self.slots {
				s.dirty_nonglobal = true;
			}
			self.invalidate_code_page_cache();
			return;
		}
		let bit = 1u64 << apic_id;
		for s in &mut self.slots {
			if s.vcpu_mask & bit != 0 {
				s.dirty_nonglobal = true;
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
		std::mem::swap(&mut old.tlb_r_dirty, &mut self.ctx.tlb_r_dirty);
		old.tlb_w_len = self.ctx.tlb_w_len;
		std::mem::swap(&mut old.tlb_w_dirty, &mut self.ctx.tlb_w_dirty);

		let new = &mut self.slots[slot_idx];
		self.ctx.tlb_r_len = new.tlb_r_len;
		std::mem::swap(&mut new.tlb_r_dirty, &mut self.ctx.tlb_r_dirty);
		self.ctx.tlb_w_len = new.tlb_w_len;
		std::mem::swap(&mut new.tlb_w_dirty, &mut self.ctx.tlb_w_dirty);

		let tlb_r_ptr = new.tlb_r.as_mut_ptr();
		let tlb_w_ptr = new.tlb_w.as_mut_ptr();
		let tlb_r_global_ptr = new.tlb_r_global.as_mut_ptr();
		let tlb_w_global_ptr = new.tlb_w_global.as_mut_ptr();
		let large_tlb_ptr = new.large_tlb.as_mut_ptr();
		let large_tlb_next_ptr: *mut usize = &mut new.large_tlb_next;
		let has_nonglobal_code_ptr: *mut bool = &mut new.has_nonglobal_code;
		let code_page_cache_ptr = new.code_page_cache.as_mut_ptr();
		let exec_va_bloom_ptr = new.exec_va_bloom.as_mut_ptr();
		let jmp_cache_ptr = new.jmp_cache.as_mut_ptr();
		self.ctx.tlb_r = tlb_r_ptr;
		self.ctx.tlb_w = tlb_w_ptr;
		self.ctx.tlb_r_global = tlb_r_global_ptr;
		self.ctx.tlb_w_global = tlb_w_global_ptr;
		self.ctx.large_tlb = large_tlb_ptr;
		self.ctx.large_tlb_next = large_tlb_next_ptr;
		self.ctx.has_nonglobal_code = has_nonglobal_code_ptr;
		self.ctx.code_page_cache = code_page_cache_ptr;
		self.ctx.exec_va_bloom = exec_va_bloom_ptr;
		self.st.tlb_r = tlb_r_ptr;
		self.st.tlb_w = tlb_w_ptr;
		self.st.jmp_cache = jmp_cache_ptr;
		self.st.jmp_gen = new.jmp_gen;
		self.st.tlb_global_epoch = new.global_epoch;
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
		slot.tlb_r_global.fill(0);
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
		slot.tlb_w_global.fill(0);
		for e in slot.large_tlb.iter_mut() {
			e.vbase = u64::MAX;
		}
		slot.code_page_cache.fill((u64::MAX, 0));
		slot.large_tlb_next = 0;
		slot.has_nonglobal_code = false;
		let next_global = self.global_epoch_next.wrapping_add(1);
		self.global_epoch_next = if next_global == 0 { 1 } else { next_global };
		slot.global_epoch = self.global_epoch_next;
		self.st.tlb_global_epoch = slot.global_epoch;
	}

	/// Drops only non-global entries in the active slot, preserving PTE.G entries.
	/// Returns true when any entry (or non-global code page) was invalidated.
	fn flush_active_slot_nonglobal(&mut self) -> bool {
		let slot = &mut self.slots[self.active_slot];
		let mut dropped = false;
		if self.ctx.tlb_r_len > TLB_DIRTY_CAP {
			for (idx, e) in slot.tlb_r.iter_mut().enumerate() {
				if e.tag != u64::MAX && !Self::is_global_bit(&slot.tlb_r_global, idx) {
					e.tag = u64::MAX;
					dropped = true;
				}
			}
		} else {
			let mut keep = 0usize;
			for i in 0..self.ctx.tlb_r_len {
				let idx = self.ctx.tlb_r_dirty[i] as usize;
				if Self::is_global_bit(&slot.tlb_r_global, idx) {
					self.ctx.tlb_r_dirty[keep] = idx as u16;
					keep += 1;
				} else {
					if slot.tlb_r[idx].tag != u64::MAX {
						dropped = true;
					}
					slot.tlb_r[idx].tag = u64::MAX;
				}
			}
			self.ctx.tlb_r_len = keep;
			slot.tlb_r_len = keep;
		}
		if self.ctx.tlb_w_len > TLB_DIRTY_CAP {
			for (idx, e) in slot.tlb_w.iter_mut().enumerate() {
				if e.tag != u64::MAX && !Self::is_global_bit(&slot.tlb_w_global, idx) {
					e.tag = u64::MAX;
					dropped = true;
				}
			}
		} else {
			let mut keep = 0usize;
			for i in 0..self.ctx.tlb_w_len {
				let idx = self.ctx.tlb_w_dirty[i] as usize;
				if Self::is_global_bit(&slot.tlb_w_global, idx) {
					self.ctx.tlb_w_dirty[keep] = idx as u16;
					keep += 1;
				} else {
					if slot.tlb_w[idx].tag != u64::MAX {
						dropped = true;
					}
					slot.tlb_w[idx].tag = u64::MAX;
				}
			}
			self.ctx.tlb_w_len = keep;
			slot.tlb_w_len = keep;
		}
		if slot.has_nonglobal_code {
			dropped = true;
			slot.has_nonglobal_code = false;
			slot.code_page_cache.fill((u64::MAX, 0));
		}
		for e in slot.large_tlb.iter_mut() {
			if e.vbase != u64::MAX && !e.global {
				e.vbase = u64::MAX;
				dropped = true;
			}
		}
		dropped
	}

	fn invlpg_active_slot(&mut self, va: u64) -> bool {
		let idx = ((va >> 12) & TLB_MASK) as usize;
		let slot = &mut self.slots[self.active_slot];
		slot.tlb_r[idx].tag = u64::MAX;
		slot.tlb_w[idx].tag = u64::MAX;
		Self::clear_global_bit(&mut slot.tlb_r_global, idx);
		Self::clear_global_bit(&mut slot.tlb_w_global, idx);
		let mut large_hit = false;
		for e in slot.large_tlb.iter_mut() {
			if e.vbase != u64::MAX && (va & !e.mask) == e.vbase {
				large_hit = true;
				let (vbase, mask) = (e.vbase, e.mask);
				e.vbase = u64::MAX;
				for c in slot.code_page_cache.iter_mut() {
					if c.0 != u64::MAX && (c.0 & !mask) == vbase {
						c.0 = u64::MAX;
					}
				}
				for c in self.code_page_cache.iter_mut() {
					if c.0 != u64::MAX && (c.0 & !mask) == vbase {
						c.0 = u64::MAX;
					}
				}
			}
		}
		let lp = va & !0xFFF;
		let cslot = (((lp >> 12) as usize) ^ ((lp >> 20) as usize)) & CODE_PAGE_CACHE_MASK;
		if slot.code_page_cache[cslot].0 == lp {
			slot.code_page_cache[cslot].0 = u64::MAX;
		}
		if self.code_page_cache[cslot].0 == lp {
			self.code_page_cache[cslot].0 = u64::MAX;
		}
		large_hit
	}

	#[inline(always)]
	fn exec_va_bits(lp: u64) -> (usize, usize) {
		let p = lp >> 12;
		let h1 = (p ^ (p >> 11) ^ (p >> 22)) as usize & (EXEC_VA_BLOOM_BITS - 1);
		let h2 = (p.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> (64 - 12)) as usize;
		(h1, h2)
	}

	#[inline(always)]
	fn mark_exec_va(bloom: &mut [u64; EXEC_VA_BLOOM_WORDS], lp: u64) {
		let (h1, h2) = Self::exec_va_bits(lp & !0xFFF);
		bloom[h1 >> 6] |= 1u64 << (h1 & 63);
		bloom[h2 >> 6] |= 1u64 << (h2 & 63);
	}

	#[inline(always)]
	unsafe fn mark_exec_va_raw(bloom: *mut u64, lp: u64) {
		if bloom.is_null() {
			return;
		}
		let (h1, h2) = Self::exec_va_bits(lp & !0xFFF);
		unsafe {
			*bloom.add(h1 >> 6) |= 1u64 << (h1 & 63);
			*bloom.add(h2 >> 6) |= 1u64 << (h2 & 63);
		}
	}

	#[inline(always)]
	fn exec_va_may_hit(bloom: &[u64; EXEC_VA_BLOOM_WORDS], lp: u64) -> bool {
		let (h1, h2) = Self::exec_va_bits(lp & !0xFFF);
		(bloom[h1 >> 6] & (1u64 << (h1 & 63))) != 0
			&& (bloom[h2 >> 6] & (1u64 << (h2 & 63))) != 0
	}

	fn bump_active_jmp_gen(&mut self) {
		let slot = &mut self.slots[self.active_slot];
		let next = (slot.jmp_gen as u32).wrapping_add(1) as u64;
		if next == 0 {
			for e in slot.jmp_cache.iter_mut() {
				e.epoch = 0;
			}
			slot.jmp_gen = 1;
		} else {
			slot.jmp_gen = next;
		}
		slot.exec_va_bloom.fill(0);
		self.st.jmp_gen = slot.jmp_gen;
	}

	/// Invalidates a single linear page (plus any covering large-page entry and
	/// code_page_cache entry) in the active slot and all sibling slots used by `apic_id`.
	fn invlpg_all_vcpu_slots(&mut self, apic_id: usize, va: u64) {
		if apic_id >= VCPU_TRACK {
			self.mark_all_slots_dirty();
			return;
		}
		let page_tag = va & !0xFFF;
		let active = self.active_slot;
		let idx = ((va >> 12) & TLB_MASK) as usize;
		let cslot = (((page_tag >> 12) as usize) ^ ((page_tag >> 20) as usize)) & CODE_PAGE_CACHE_MASK;
		let active_code_hit = self.slots[active].code_page_cache[cslot].0 == page_tag
			|| Self::exec_va_may_hit(&self.slots[active].exec_va_bloom, page_tag);
		let active_large_hit = self.invlpg_active_slot(va);
		let bit = 1u64 << apic_id;
		for (i, s) in self.slots.iter_mut().enumerate() {
			if i != active && (s.vcpu_mask & bit != 0) {
				let mut slot_code_hit = s.code_page_cache[cslot].0 == page_tag
					|| Self::exec_va_may_hit(&s.exec_va_bloom, page_tag);
				s.tlb_r[idx].tag = u64::MAX;
				s.tlb_w[idx].tag = u64::MAX;
				Self::clear_global_bit(&mut s.tlb_r_global, idx);
				Self::clear_global_bit(&mut s.tlb_w_global, idx);
				if s.code_page_cache[cslot].0 == page_tag {
					s.code_page_cache[cslot].0 = u64::MAX;
				}
				for e in s.large_tlb.iter_mut() {
					if e.vbase != u64::MAX && (va & !e.mask) == e.vbase {
						slot_code_hit = true;
						let (vbase, mask) = (e.vbase, e.mask);
						e.vbase = u64::MAX;
						for c in s.code_page_cache.iter_mut() {
							if c.0 != u64::MAX && (c.0 & !mask) == vbase {
								c.0 = u64::MAX;
							}
						}
					}
				}
				if slot_code_hit {
					let next = (s.jmp_gen as u32).wrapping_add(1) as u64;
					if next == 0 {
						for e in s.jmp_cache.iter_mut() {
							e.epoch = 0;
						}
						s.jmp_gen = 1;
					} else {
						s.jmp_gen = next;
					}
					s.exec_va_bloom.fill(0);
				}
			}
		}
		if active_code_hit || active_large_hit {
			self.bump_active_jmp_gen();
		}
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
			// When CR4.PGE is enabled, MOV CR3 only invalidates non-global entries so PTE.G
			// kernel mappings stay warm. CR0/CR4 (including CR4.PGE toggles), INVPCID, LMSW,
			// and WRMSR bump the global epoch via FlushVcpuSlots.
			Mnemonic::Mov if ins.op0_kind() == OpKind::Register && ins.op0_register() == Register::CR3 => {
				if cpu.sys.cr0 & CR0_PG == 0 {
					// Unpaged mode maps linear to physical directly; cr3 is already part of TlbKey.
					PendingTlbAction::None
				} else if cpu.sys.cr4 & CR4_PGE != 0 {
					PendingTlbAction::FlushNonGlobal
				} else {
					PendingTlbAction::FlushVcpuSlots
				}
			}
			Mnemonic::Mov if ins.op0_kind() == OpKind::Register && ins.op0_register() == Register::CR0 => {
				// Do not peek at cpu.gpr here: misses_fast caches the action for 256 steps, so
				// a later MOV CR0 with CR0.PG=1 would skip flushing. Check prev/new CR0.PG after step.
				PendingTlbAction::FlushPagedVcpuSlots
			}
			Mnemonic::Mov if ins.op0_kind() == OpKind::Register && ins.op0_register() == Register::CR4 => {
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

	#[inline(always)]
	fn record_interp_miss(&mut self, cpu: &Cpu, apic_id: usize, action: PendingTlbAction) {
		if !self.ever_paged && action == PendingTlbAction::None {
			// No paged TlbSlot exists yet, so a no-op interpreter step cannot leave stale
			// page translations behind. Avoids writing VcpuPending and checking single_step
			// on every real-mode interpreter step (416,873 times per 20M win101 insns).
			return;
		}
		if apic_id < VCPU_TRACK {
			self.vcpu_pending[apic_id] = VcpuPending {
				pending: true,
				prev_cr0_pg: (cpu.sys.cr0 & CR0_PG) != 0,
				action,
				last_icount: cpu.sys.icount,
				tail_skip_len: 0,
				tail_skip_left: 0,
			};
		} else {
			self.overflow_pending = true;
		}
	}

	#[inline(always)]
	fn classify_tlb_action_fast(&self, cpu: &mut Cpu, board: &mut Board) -> PendingTlbAction {
		if !self.ever_paged && (cpu.sys.cr0 & CR0_PE) == 0 {
			PendingTlbAction::None
		} else {
			Self::classify_interp_tlb_action(cpu, board)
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
		epoch: u64,
		lin: u64,
		code_page: u64,
		left: u16,
		cold: bool,
		queued: bool,
	) {
		// Real-mode code cannot invalidate paged TLB entries before entering paging, and
		// CR0.PE / CR0.PG live in miss_tag so any mode switch misses misses_fast.
		let action = if !self.ever_paged && (cpu.sys.cr0 & CR0_PE) == 0 {
			PendingTlbAction::None
		} else {
			Self::classify_interp_tlb_action_at(cpu, board, lin, code_page)
		};
		// Never cache a resolved INVLPG target VA in MissFast because registers can change.
		let cached_left = if matches!(action, PendingTlbAction::Invlpg(_)) { 0 } else { left };
		self.misses_fast[miss_slot] = MissFast {
			tag,
			epoch,
			left: cached_left,
			skipped: 0,
			action: CachedTlbAction::from_pending(action),
			cold,
			queued,
		};
		self.record_interp_miss(cpu, apic_id, action);
		self.bump_interp_steps();
	}

	#[inline(always)]
	fn bump_interp_steps(&mut self) {
		self.interp_steps_local = self.interp_steps_local.wrapping_add(1);
		if self.interp_steps_local >= 256 {
			self.flush_interp_steps();
		}
	}

	#[inline(always)]
	fn flush_interp_steps(&mut self) {
		if self.interp_steps_local != 0 {
			STATS.interp_steps.fetch_add(self.interp_steps_local, Ordering::Relaxed);
			self.interp_steps_local = 0;
		}
		if self.calls_local != 0 {
			STATS.calls.fetch_add(self.calls_local, Ordering::Relaxed);
			self.calls_local = 0;
		}
		if self.jit_insns_local != 0 {
			STATS.jit_insns.fetch_add(self.jit_insns_local, Ordering::Relaxed);
			self.jit_insns_local = 0;
		}
	}

	#[inline(always)]
	fn miss_tag(cpu: &Cpu, lin: u64) -> u64 {
		lin ^ ((cpu.mode as u64) << 62)
			^ cpu.sys.cr3.rotate_left(17)
			^ cpu.seg[vibe_cpu::CS].base.rotate_left(31)
			^ ((cpu.seg[vibe_cpu::CS].limit as u64) << 7)
			^ (cpu.sys.cr0 & CR0_TLB_MASK).rotate_left(20)
			^ (cpu.sys.cr4 & CR4_TLB_MASK).rotate_left(37)
			^ (cpu.sys.efer & EFER_TLB_MASK).rotate_left(45)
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

	#[inline(always)]
	fn miss_slot_of(lin: u64) -> usize {
		(lin.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> (64 - MISS_BITS)) as usize
	}

	fn handle_code_write_page(&mut self, board: &mut Board, page: u64, icount: u64) {
		// watched pages are RAM pages (code_xlate only hands out what the bus reads)
		let p = page as usize;
		let ram: &[u8] = &board.hw.ram;
		let now = ram.get(p..p + 0x1000).unwrap_or(&[]);
		let ranges = match self.jit.as_mut() {
			Some(j) => {
				let res = j.page_written(page, now);
				match res {
					Some(ref r) if !r.is_empty() => {
						if self.smc_burst_page == page
							&& icount.saturating_sub(self.smc_burst_icount) <= 512
						{
							// Drop the remaining blocks on a hot SMC write burst so the writer
							// completes in JIT instead of trapping once per remaining block.
							j.drop_page(page);
							self.smc_burst_page = u64::MAX;
							Some(Vec::new())
						} else {
							self.smc_burst_page = page;
							self.smc_burst_icount = icount;
							res
						}
					}
					_ => res,
				}
			}
			None => Some(Vec::new()),
		};
		match ranges {
			// the write landed next to the compiled bytes
			None => board.hw.watch_code_page(page),
			Some(r) if r.is_empty() => {
				self.ctx.code_map.remove(&page);
				Self::set_code_watch(&mut self.code_watch, page, false);
				#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
				if self.fastmem_in_sync
					&& let (Some(trap), Some(arena)) = (self.fastmem_trap.as_mut(), self.fastmem_arena.as_mut())
				{
					let _ = trap.unprotect_page(arena, page);
				}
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

	#[inline(always)]
	fn try_miss_fast(&mut self, cpu: &Cpu, apic_id: usize, amd: bool, tag: u64, miss_slot: usize) -> bool {
		if let Some(j) = &self.jit
			&& j.options().amd == amd
		{
			let m = &mut self.misses_fast[miss_slot];
			if m.tag == tag && m.left > 0 && !(m.queued && j.has_done_ready()) {
				// Cold and StableMiss (Unsupported) entries stay valid across unrelated worker installs.
				let expected_gen = if m.cold || !m.queued { j.inval_generation() } else { j.generation() };
				if m.epoch == expected_gen {
					// recheck now and then: a cached miss is only ever a missed chance to run
					// compiled code, never a wrong result
					m.left -= 1;
					if m.cold {
						m.skipped = m.skipped.saturating_add(1);
					}
					let action = m.action.into_pending();
					self.record_interp_miss(cpu, apic_id, action);
					self.interp_steps_local = self.interp_steps_local.wrapping_add(1);
			if self.interp_steps_local >= 256 {
				STATS.interp_steps.fetch_add(self.interp_steps_local, Ordering::Relaxed);
				self.interp_steps_local = 0;
			}
					return true;
				}
			}
		}
		false
	}

	/// Returns true when a 16-bit V86 instruction at `CS:RIP` (or in the next few bytes of the
	/// same linear code block, up to a branch/call/ret or 16 instructions) is PUSHF (0x9C) or
	/// POPF (0x9D). With `IOPL < 3`, those two opcodes must trap through the interpreter for V86
	/// IOPL/#GP and VME handling because `compile.rs` does not gate PUSHF/POPF on `RFLAGS.VM`.
	fn is_pushf_popf_in_v86_window(&mut self, cpu: &mut Cpu, board: &mut Board) -> bool {
		let lin = cpu.seg[vibe_cpu::CS].base.wrapping_add(cpu.rip) & 0xFFFF_FFFF;
		let Some(code_page) = self.translate_code_page_cached(cpu, board, lin) else {
			return true;
		};
		let off = (lin & 0xFFF) as usize;
		let avail = (0x1000 - off).min(64);
		let mut buf = [0u8; 64];
		let p0 = code_page | (off as u64);
		if plain(board, p0, avail) && (p0 as usize + avail) <= board.hw.ram.len() {
			buf[..avail].copy_from_slice(&board.hw.ram[p0 as usize..p0 as usize + avail]);
		} else {
			board.read(p0, &mut buf[..avail]);
		}
		let mut dec = iced_x86::Decoder::new(16, &buf[..avail], 0);
		for _ in 0..24 {
			if !dec.can_decode() {
				break;
			}
			let ins = dec.decode();
			if ins.is_invalid() {
				break;
			}
			match ins.mnemonic() {
				iced_x86::Mnemonic::Pushf
				| iced_x86::Mnemonic::Pushfd
				| iced_x86::Mnemonic::Popf
				| iced_x86::Mnemonic::Popfd => return true,
				iced_x86::Mnemonic::Jmp
				| iced_x86::Mnemonic::Call
				| iced_x86::Mnemonic::Ret
				| iced_x86::Mnemonic::Retf
				| iced_x86::Mnemonic::Int
				| iced_x86::Mnemonic::Iret
				| iced_x86::Mnemonic::Iretd
				| iced_x86::Mnemonic::Iretq
				| iced_x86::Mnemonic::Cli
				| iced_x86::Mnemonic::Sti
				| iced_x86::Mnemonic::Out
				| iced_x86::Mnemonic::In => break,
				_ => {}
			}
		}
		false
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

#[inline(always)]
unsafe fn large_tlb_lookup(c: &Ctx, lin: u64, acc: Access) -> Option<(u64, bool)> {
	if !matches!(acc, Access::Read | Access::Write) {
		return None;
	}
	let need_write = matches!(acc, Access::Write);
	unsafe {
		for i in 0..LARGE_TLB_SIZE {
			let e = *c.large_tlb.add(i);
			if e.vbase != u64::MAX && (lin & !e.mask) == e.vbase {
				if need_write && !e.writable_dirty {
					return None;
				}
				return Some((e.pbase | (lin & e.mask), e.global));
			}
		}
	}
	None
}

#[inline(always)]
unsafe fn large_tlb_insert(c: &Ctx, lin: u64, phys: u64, large_shift: u8, global: bool, is_write: bool) {
	let mask = (1u64 << large_shift) - 1;
	let vbase = lin & !mask;
	let pbase = phys & !mask;
	unsafe {
		for i in 0..LARGE_TLB_SIZE {
			let e = &mut *c.large_tlb.add(i);
			if e.vbase == vbase && e.mask == mask {
				e.pbase = pbase;
				e.global = global;
				if is_write {
					e.writable_dirty = true;
				}
				return;
			}
		}
		for i in 0..LARGE_TLB_SIZE {
			let e = &mut *c.large_tlb.add(i);
			if e.vbase == u64::MAX {
				*e = LargeTlbEntry { vbase, pbase, mask, global, writable_dirty: is_write };
				return;
			}
		}
		let next = *c.large_tlb_next;
		*c.large_tlb.add(next) = LargeTlbEntry { vbase, pbase, mask, global, writable_dirty: is_write };
		*c.large_tlb_next = (next + 1) & (LARGE_TLB_SIZE - 1);
	}
}

/// Data translation the way the interpreter's xlate does it.
/// Returns `(phys, Some(is_global))` when served by the large-page TLB or unpaged mode,
/// or `(phys, None)` when resolved via `cpu.sys.translate`.
unsafe fn xlate(c: &Ctx, lin: u64, acc: Access) -> Option<(u64, Option<bool>)> {
	let cpu = unsafe { &mut *c.cpu };
	let board = unsafe { &mut *c.board };
	if !cpu.sys.paging() {
		return Some((lin, Some(false)));
	}
	if let Some((phys, global)) = unsafe { large_tlb_lookup(c, lin, acc) } {
		return Some((phys, Some(global)));
	}
	let cpl = cpu.sys.cpl;
	let cr2 = cpu.sys.cr2;
	// SMAP is off (execute() checks CR4), so the interpreter's SMAP opening by EFLAGS.AC
	// changes nothing here
	let r = cpu.sys.translate(board, lin, acc, cpl);
	match r {
		Ok(p) => Some((p, None)),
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

#[derive(Clone, Copy)]
struct PageInfo {
	global: bool,
	/// 0 for 4 KiB pages, 21 for 2 MiB large pages, 22 for 4 MiB large pages.
	large_shift: u8,
}

/// Returns global and large-page (2 MiB / 4 MiB) metadata for `lin` by walking the page tables.
/// Called only on software TLB fill / code_xlate misses.
fn inspect_page(cpu: &Cpu, board: &mut Board, lin: u64) -> PageInfo {
	let pge = (cpu.sys.cr4 & CR4_PGE) != 0;
	if !cpu.sys.paging() {
		return PageInfo { global: false, large_shift: 0 };
	}
	const P: u64 = 1 << 0;
	const PS: u64 = 1 << 7;
	const G: u64 = 1 << 8;
	const ADDR_MASK_64: u64 = 0x000F_FFFF_FFFF_F000;
	let read_u64 = |board: &mut Board, pa: u64| -> Option<u64> {
		let mut buf = [0u8; 8];
		if board.read(pa, &mut buf) { Some(u64::from_le_bytes(buf)) } else { None }
	};
	let read_u32 = |board: &mut Board, pa: u64| -> Option<u32> {
		let mut buf = [0u8; 4];
		if board.read(pa, &mut buf) { Some(u32::from_le_bytes(buf)) } else { None }
	};
	if (cpu.sys.efer & EFER_LMA) != 0 {
		let pml4e = match read_u64(board, (cpu.sys.cr3 & ADDR_MASK_64) + ((lin >> 39) & 0x1FF) * 8) {
			Some(v) if v & P != 0 => v,
			_ => return PageInfo { global: false, large_shift: 0 },
		};
		let pdpte = match read_u64(board, (pml4e & ADDR_MASK_64) + ((lin >> 30) & 0x1FF) * 8) {
			Some(v) if v & P != 0 => v,
			_ => return PageInfo { global: false, large_shift: 0 },
		};
		if pdpte & PS != 0 {
			return PageInfo { global: pge && (pdpte & G) != 0, large_shift: 0 };
		}
		let pde = match read_u64(board, (pdpte & ADDR_MASK_64) + ((lin >> 21) & 0x1FF) * 8) {
			Some(v) if v & P != 0 => v,
			_ => return PageInfo { global: false, large_shift: 0 },
		};
		if pde & PS != 0 {
			return PageInfo { global: pge && (pde & G) != 0, large_shift: 21 };
		}
		let pte = match read_u64(board, (pde & ADDR_MASK_64) + ((lin >> 12) & 0x1FF) * 8) {
			Some(v) if v & P != 0 => v,
			_ => return PageInfo { global: false, large_shift: 0 },
		};
		PageInfo { global: pge && (pte & G) != 0, large_shift: 0 }
	} else if (cpu.sys.cr4 & CR4_PAE) != 0 {
		let pdpte = match read_u64(board, (cpu.sys.cr3 & 0xFFFF_FFE0) + ((lin >> 30) & 3) * 8) {
			Some(v) if v & P != 0 => v,
			_ => return PageInfo { global: false, large_shift: 0 },
		};
		let pde = match read_u64(board, (pdpte & ADDR_MASK_64) + ((lin >> 21) & 0x1FF) * 8) {
			Some(v) if v & P != 0 => v,
			_ => return PageInfo { global: false, large_shift: 0 },
		};
		if pde & PS != 0 {
			return PageInfo { global: pge && (pde & G) != 0, large_shift: 21 };
		}
		let pte = match read_u64(board, (pde & ADDR_MASK_64) + ((lin >> 12) & 0x1FF) * 8) {
			Some(v) if v & P != 0 => v,
			_ => return PageInfo { global: false, large_shift: 0 },
		};
		PageInfo { global: pge && (pte & G) != 0, large_shift: 0 }
	} else {
		let pde = match read_u32(board, (cpu.sys.cr3 & 0xFFFF_F000) + ((lin >> 22) & 0x3FF) * 4) {
			Some(v) if v as u64 & P != 0 => v as u64,
			_ => return PageInfo { global: false, large_shift: 0 },
		};
		if (pde & PS) != 0 && (cpu.sys.cr4 & CR4_PSE) != 0 {
			return PageInfo { global: pge && (pde & G) != 0, large_shift: 22 };
		}
		let pte = match read_u32(board, (pde & 0xFFFF_F000) + ((lin >> 12) & 0x3FF) * 4) {
			Some(v) if v as u64 & P != 0 => v as u64,
			_ => return PageInfo { global: false, large_shift: 0 },
		};
		PageInfo { global: pge && (pte & G) != 0, large_shift: 0 }
	}
}

/// Returns true when `lin` maps through a present leaf PTE/PDE/PDPTE with the Global bit
/// (bit 8) set while `CR4.PGE` is enabled. Called only on software TLB fill / code_xlate misses.
fn is_page_global(cpu: &Cpu, board: &mut Board, lin: u64) -> bool {
	inspect_page(cpu, board, lin).global
}

unsafe extern "C" fn bus_read(ctx: *mut c_void, addr: u64, buf: *mut u8, len: u32) -> u32 {
	let c = unsafe { &mut *(ctx as *mut Ctx) };
	let out = unsafe { std::slice::from_raw_parts_mut(buf, len as usize) };
	let first = (0x1000 - (addr & 0xFFF) as usize).min(out.len());
	let Some((p0, g0)) = (unsafe { xlate(c, addr, Access::Read) }) else { return 1 };
	let p1 = if first < out.len() {
		match unsafe { xlate(c, addr.wrapping_add(first as u64), Access::Read) } {
			Some((p, _)) => Some(p),
			None => return 1,
		}
	} else {
		None
	};
	let board = unsafe { &mut *c.board };
	if p1.is_none()
		&& p0 == vibe_dev::apic::LOCAL_APIC_BASE + 0x80
		&& out.len() == 4
		&& unsafe { (*c.cpu).mode } == Mode::Bits64
	{
		// Combine live JitState::cr8 (updated by in-JIT MOV CR8) with MMIO TPR[3:0].
		let tpr = (board.hw.active_lapic().tpr & 0xF) | (((unsafe { (*c.st).cr8 } as u32) & 0xF) << 4);
		out.copy_from_slice(&tpr.to_le_bytes());
		return 0;
	}
	board.read(p0, &mut out[..first]);
	if let Some(p1) = p1 {
		board.read(p1, &mut out[first..]);
	}
	let a0 = if board.hw.chip.a20 { p0 } else { p0 & !0x10_0000 };
	let phys_page = a0 & !0xFFF;
	if plain(board, phys_page, 0x1000) {
		let vpage = addr & !0xFFF;
		let idx = ((vpage >> 12) & TLB_MASK) as usize;
		let is_global = match g0 {
			Some(g) => g,
			None => {
				let info = unsafe { inspect_page(&*c.cpu, board, vpage) };
				if info.large_shift != 0 {
					unsafe { large_tlb_insert(c, vpage, phys_page, info.large_shift, info.global, false) };
				}
				info.global
			}
		};
		let host_page = unsafe { board.hw.ram.as_ptr().add(phys_page as usize) as u64 };
		unsafe {
			*c.tlb_r.add(idx) = TlbEntry { tag: vpage, addend: host_page.wrapping_sub(vpage) };
			JitExecutor::set_global_bit_raw(c.tlb_r_global, idx, is_global);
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
	let Some((p0, g0)) = (unsafe { xlate(c, addr, Access::Write) }) else { return 1 };
	let p1 = if first < data.len() {
		match unsafe { xlate(c, addr.wrapping_add(first as u64), Access::Write) } {
			Some((p, _)) => Some(p),
			None => return 1,
		}
	} else {
		None
	};
	let board = unsafe { &mut *c.board };
	// Fast-path 32-bit Local APIC TPR (0xFEE00080) writes without exiting the JIT block
	// (NT 5.0 halaacpi.dll KfRaiseIrql/KfLowerIrql cause 43-63% of all win2k JIT exits).
	if p1.is_none() && (p0 & !0xFFF) == vibe_dev::apic::LOCAL_APIC_BASE && data.len() == 4 {
		let cpu = unsafe { &mut *c.cpu };
		let is_64 = cpu.mode == Mode::Bits64;
		let reg = (p0 & 0xFFF) as u32;
		if reg == 0x80 {
			let v = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
			let hw = &mut board.hw;
			let (old_tpr, old_cr8) = {
				let apic = hw.active_lapic();
				(apic.tpr, apic.cr8)
			};
			let new_class = (v >> 4) & 0xF;
			// In 64-bit mode, read live JitState::cr8 so an earlier in-JIT MOV CR8 raise
			// followed by an MMIO TPR lower never misses a pending interrupt check.
			let old_class = if is_64 {
				(unsafe { (*c.st).cr8 } as u32) & 0xF
			} else {
				old_cr8 as u32 & 0xF
			};
			hw.active_lapic_write32(0x80, v);
			if new_class >= old_class {
				if is_64 {
					// Mirror new class into JitState::cr8 and cpu.sys.cr8 so MOV r64, CR8
					// and exit/entry sync_cr8 never observe a stale priority class.
					let new_cr8 = new_class as u64;
					unsafe { (*c.st).cr8 = new_cr8 };
					cpu.sys.cr8 = new_cr8;
				}
				return 0;
			}
			let pending = if hw.active_cpu == 0 {
				hw.lapic.is_enabled() && hw.lapic.has_pending_interrupt(&mut hw.ram)
			} else {
				let ap = hw.active_cpu - 1;
				hw.ap_lapics[ap].is_enabled() && hw.ap_lapics[ap].has_pending_interrupt(&mut hw.ram)
			};
			if !pending {
				if is_64 {
					let new_cr8 = new_class as u64;
					unsafe { (*c.st).cr8 = new_cr8 };
					cpu.sys.cr8 = new_cr8;
				}
				return 0;
			}
			// Restore old TPR/CR8 so the interpreter re-executes the write and takes the IRQ cleanly.
			let apic = hw.active_lapic_mut();
			apic.tpr = old_tpr;
			apic.cr8 = old_cr8;
			return 1;
		}
		if reg == 0xB0 {
			// Fast-path Local APIC EOI without exiting the JIT block; run service() first
			// so level-triggered IOAPIC EOIs propagate before refreshing st.irq_pending.
			// In 64-bit mode, mirror live JitState::cr8 into apic.cr8/tpr first so
			// has_pending_interrupt() sees any earlier in-JIT MOV CR8 write.
			let v = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
			let st = unsafe { &mut *c.st };
			if is_64 {
				let cr8 = (st.cr8 as u8) & 0xF;
				let apic = board.hw.active_lapic_mut();
				apic.cr8 = cr8;
				apic.tpr = (cr8 as u32) << 4;
			}
			board.hw.active_lapic_write32(0xB0, v);
			board.hw.service();
			refresh_irq_pending(board, st);
			return 0;
		}
		if matches!(reg, 0x310 | 0x320 | 0x380 | 0x3E0) {
			// ICR_HI and LAPIC timer setup regs (LVT timer, initial count, divide config)
			// update fields with zero immediate interrupt side effect (hot on tickless NT 10).
			let v = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
			board.hw.active_lapic_write32(reg, v);
			return 0;
		}
		if reg == 0x300 {
			// Fast-path FIXED IPIs that do not deliver an unmasked interrupt to the sender CPU:
			// remote-only physical/logical/ALL_EXCL IPIs, and masked self-IPIs.
			let v = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
			let vec = v & 0xFF;
			let delivery_mode = ((v >> 8) & 7) as u8;
			let dest_mode = ((v >> 11) & 1) as u8;
			let shorthand = ((v >> 18) & 3) as u8;
			let deassert = delivery_mode == vibe_dev::apic::APIC_DELIVERY_INIT && ((v >> 14) & 3) == 2;
			if deassert {
				board.hw.active_lapic_write32(0x300, v);
				return 0;
			}
			if delivery_mode == vibe_dev::apic::APIC_DELIVERY_FIXED && vec >= 16 {
				let (self_id, dest, matches_self_logical) = {
					let apic = board.hw.active_lapic();
					let d = ((apic.icr_hi >> 24) & 0xFF) as u8;
					(apic.apic_id, d, apic.matches_logical(d))
				};
				let targets_self = match shorthand {
					vibe_dev::apic::APIC_SHORTHAND_SELF | vibe_dev::apic::APIC_SHORTHAND_ALL_INCL => true,
					vibe_dev::apic::APIC_SHORTHAND_ALL_EXCL => false,
					vibe_dev::apic::APIC_SHORTHAND_NONE => {
						if dest_mode == 1 {
							matches_self_logical
						} else {
							dest == 0xFF || dest as u32 == self_id
						}
					}
					_ => false,
				};
				if !targets_self {
					// Sync live 64-bit CR8 before service() so refresh_irq_pending() uses the
					// current task priority if service() also drains an unrelated device IRQ.
					let st = unsafe { &mut *c.st };
					if is_64 {
						let cr8 = (st.cr8 as u8) & 0xF;
						let apic = board.hw.active_lapic_mut();
						apic.cr8 = cr8;
						apic.tpr = (cr8 as u32) << 4;
					}
					board.hw.active_lapic_write32(0x300, v);
					board.hw.service();
					refresh_irq_pending(board, st);
					return 0;
				}
			}
			if (shorthand == vibe_dev::apic::APIC_SHORTHAND_SELF
				|| (shorthand == vibe_dev::apic::APIC_SHORTHAND_NONE && dest_mode == 0 && {
					let apic = board.hw.active_lapic();
					((apic.icr_hi >> 24) & 0xFF) == apic.apic_id
				})) && delivery_mode == vibe_dev::apic::APIC_DELIVERY_FIXED
				&& vec >= 16
			{
				let hw = &mut board.hw;
				let active_cr8 = if is_64 {
					(unsafe { (*c.st).cr8 } as u32) & 0xF
				} else {
					hw.active_lapic().cr8 as u32 & 0xF
				};
				let masked = (vec >> 4) <= active_cr8;
				if masked {
					let apic = hw.active_lapic_mut();
					apic.icr_lo = v & !(1 << 12);
					apic.raise_vector(vec, false);
					// Keep JitState::irr_class live so a subsequent in-JIT MOV CR8 drop
					// exits immediately and delivers this queued self-IPI (DPC/APC).
					let st = unsafe { &mut *c.st };
					let cls = vec >> 4;
					if cls > st.irr_class {
						st.irr_class = cls;
					}
					return 0;
				}
			}
		}
	}
	// Fast-path aligned 32-bit IOAPIC (0xFEC00000) and HPET (0xFED00000) writes without
	// exiting the JIT block via Fault(14)/TrampFault. On Win11 (tiny11), 7 RIPs in IOAPIC
	// IOREGSEL/IOWIN (0xfffff806601b24aa..c1) and HPET TMR0_CFG/CMP (0xfffff8066032ec7c..f7)
	// cause 92.6-92.9% of all TrampFault exits (36,393/39,293 on curl, 35,643/38,369 on 40B).
	if p1.is_none() && data.len() == 4 && (p0 & 3) == 0 {
		let page = p0 & !0xFFF;
		if page == vibe_dev::apic::IO_APIC_BASE {
			let reg = (p0 & 0xFFF) as u32;
			let v = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
			let off = reg & 0xFF0;
			if off == 0x00 {
				board.hw.ioapic.write32(reg, v);
				return 0;
			}
			if off == 0x10 {
				let st = unsafe { &mut *c.st };
				if unsafe { (*c.cpu).mode } == Mode::Bits64 {
					let cr8 = (st.cr8 as u8) & 0xF;
					let apic = board.hw.active_lapic_mut();
					apic.cr8 = cr8;
					apic.tpr = (cr8 as u32) << 4;
				}
				board.hw.ioapic.write32(reg, v);
				board.hw.service();
				refresh_irq_pending(board, st);
				return 0;
			}
		} else if page == vibe_dev::hpet::HPET_BASE {
			let reg = (p0 & 0xFFF) as u32;
			let v = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
			let st = unsafe { &mut *c.st };
			if unsafe { (*c.cpu).mode } == Mode::Bits64 {
				let cr8 = (st.cr8 as u8) & 0xF;
				let apic = board.hw.active_lapic_mut();
				apic.cr8 = cr8;
				apic.tpr = (cr8 as u32) << 4;
			}
			board.hw.hpet.write32(reg, v);
			board.hw.service();
			refresh_irq_pending(board, st);
			return 0;
		}
		// Fast-path E1G6032E Intel e1000 MDIC (0x0020) polling writes without MDIC_INT_EN
		// (3,518-3,841 Fault(14)/TrampFault exits per 2B insns on tiny81).
		let v = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
		if board.hw.try_e1000_mdic_write32(p0, v) {
			return 0;
		}
	}
	let mut parts = [(p0, first, &data[..first]), (0, 0, &[])];
	if let Some(p1) = p1 {
		parts[1] = (p1, data.len() - first, &data[first..]);
	}
	let mut any_code_overlap = false;
	let mut all_code_noop = true;
	for &(p, n, chunk) in parts.iter().filter(|x| x.1 > 0) {
		if !direct_write(board, p, n) {
			return 1;
		}
		// a write over compiled bytes goes to the interpreter too, so the next execute call
		// drops those blocks before anything runs them again
		let a = if board.hw.chip.a20 { p } else { p & !0x10_0000 };
		if let Some(m) = c.code_map.get(&(a & !0xFFF))
			&& overlaps(m, (a & 0xFFF) as usize, n)
		{
			// Win 1.01 DISPLAY.DRV re-emits identical BitBlt stub bytes onto stack page
			// 0x15000. Returning TrampFault for a plain RAM no-op store traps every write
			// while page_written() sees matching bytes and leaves code_map set.
			any_code_overlap = true;
			let ram: &[u8] = &board.hw.ram;
			if !(plain(board, a, n) && ram.get(a as usize..a as usize + n) == Some(chunk)) {
				return 1;
			}
		} else {
			all_code_noop = false;
		}
	}
	if any_code_overlap && all_code_noop {
		return 0;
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
		let is_global = match g0 {
			Some(g) => g,
			None => {
				let info = unsafe { inspect_page(&*c.cpu, board, vpage) };
				if info.large_shift != 0 {
					unsafe { large_tlb_insert(c, vpage, phys_page, info.large_shift, info.global, true) };
				}
				info.global
			}
		};
		let host_page = unsafe { board.hw.ram.as_mut_ptr().add(phys_page as usize) as u64 };
		unsafe {
			*c.tlb_w.add(idx) = TlbEntry { tag: vpage, addend: host_page.wrapping_sub(vpage) };
			JitExecutor::set_global_bit_raw(c.tlb_w_global, idx, is_global);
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
		Ok(p) => {
			if !is_page_global(cpu, board, lin) {
				unsafe {
					*c.has_nonglobal_code = true;
				}
			}
			unsafe {
				JitExecutor::mark_exec_va_raw(c.exec_va_bloom, lin & !0xFFF);
			}
			p
		}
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

fn refresh_irq_pending(board: &mut Board, st: &mut JitState) {
	// Bit 0: maskable INTR (gated by RFLAGS.IF); bit 1: NMI (ignores RFLAGS.IF).
	if board.hw.active_cpu == 0 {
		let irr_cls = board.hw.lapic.highest_irr_class();
		st.irr_class = irr_cls;
		let lapic_irq = (irr_cls != 0 || (board.hw.lapic.is_enabled() && board.hw.lapic.assist.as_ref().is_some_and(|a| a.enabled && a.armed)))
			&& board.hw.lapic.has_pending_interrupt(&mut board.hw.ram);
		let intr = board.hw.chip.has_pending_irq() || lapic_irq;
		st.irq_pending = (intr as u32) | ((board.hw.bsp_nmi as u32) << 1);
	} else {
		let ap = board.hw.active_cpu - 1;
		let hw = &mut board.hw;
		let irr_cls = hw.ap_lapics[ap].highest_irr_class();
		st.irr_class = irr_cls;
		let lapic_irq = (irr_cls != 0 || (hw.ap_lapics[ap].is_enabled() && hw.ap_lapics[ap].assist.as_ref().is_some_and(|a| a.enabled && a.armed)))
			&& hw.ap_lapics[ap].has_pending_interrupt(&mut hw.ram);
		st.irq_pending = (lapic_irq as u32) | ((hw.ap_pending[ap].nmi as u32) << 1);
	}
}

#[inline]
fn trace_port_miss(kind: &'static str, port: u16, size: u8, val: u32) {
	static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
	if !*ENABLED.get_or_init(|| std::env::var_os("VIBE_JIT_TRACE_UNSUP").is_some()) {
		return;
	}
	static COUNTS: std::sync::OnceLock<std::sync::Mutex<std::collections::BTreeMap<(&'static str, u16, u8), u64>>> = std::sync::OnceLock::new();
	let map = COUNTS.get_or_init(|| std::sync::Mutex::new(std::collections::BTreeMap::new()));
	if let Ok(mut g) = map.lock() {
		let n = g.entry((kind, port, size)).or_insert(0);
		*n += 1;
		if *n == 1 || *n == 100 || *n == 1_000 || *n % 10_000 == 0 {
			eprintln!("[jit-port-miss] {kind} port=0x{port:04x} size={size} val=0x{val:x} count={n}");
		}
	}
}

unsafe extern "C" fn out8_cb(ctx: *mut c_void, port: u16, val: u8) -> u32 {
	// Bochs VGA BIOS debug console port (0x0500); drop in-place to avoid >30k TrampCode3 exits per boot.
	if port == 0x0500 {
		return 1;
	}
	if !matches!(
		port,
		// Exclude 0x0064 (KBC reset), 0x0604..=0x0605 (ACPI poweroff), and 0x0CF9 (ACPI RESET_REG)
		// so reset/poweroff exits immediately to the machine loop.
		0x20 | 0x21 | 0xA0 | 0xA1 | 0x40..=0x43 | 0x60 | 0x61 | 0x70 | 0x71 | 0x80 | 0xED
			| 0x0170..=0x0177 | 0x01F0..=0x01F7 | 0x0220..=0x022F | 0x0278..=0x027F | 0x02E8..=0x02FF | 0x0330..=0x0331
			| 0x376 | 0x0378..=0x037F | 0x0388..=0x038B | 0x3B0..=0x3DF | 0x03E8..=0x03EF | 0x03F0..=0x03F5 | 0x3F6 | 0x03F7 | 0x3F8..=0x3FF
			| 0x0600..=0x0603 | 0x0608..=0x060B | 0x0CF8 | 0x0CFA..=0x0CFF
			| 0xC000..=0xC00F | 0xC100..=0xC11F | 0xC200..=0xC21F | 0xC500..=0xC5FF | 0xC600..=0xC63F
	) {
		trace_port_miss("out8", port, 1, val as u32);
		return 0;
	}
	let c = unsafe { &*(ctx as *const Ctx) };
	let board = unsafe { &mut *c.board };
	board.hw.io_write(port, 1, val as u32);
	let st = unsafe { &mut *c.st };
	refresh_irq_pending(board, st);
	1
}

unsafe extern "C" fn in8_cb(ctx: *mut c_void, port: u16) -> u32 {
	if !matches!(
		port,
		0x20 | 0x21 | 0xA0 | 0xA1 | 0x40..=0x43 | 0x60 | 0x61 | 0x64 | 0x70 | 0x71 | 0x80 | 0x92
			| 0x0170..=0x0177 | 0x01F0..=0x01F7 | 0x0220..=0x022F | 0x0278..=0x027F | 0x02E8..=0x02FF | 0x0330..=0x0331
			| 0x376 | 0x0378..=0x037F | 0x0388..=0x038B | 0x3B0..=0x3DF | 0x03E8..=0x03EF | 0x03F0..=0x03F5 | 0x3F6 | 0x03F7 | 0x3F8..=0x3FF
			| 0x0600..=0x060B | 0x0CF8..=0x0CFF
			| 0xC000..=0xC00F | 0xC100..=0xC11F | 0xC200..=0xC21F | 0xC500..=0xC5FF | 0xC600..=0xC63F
	) {
		trace_port_miss("in8", port, 1, 0);
		return 0;
	}
	let c = unsafe { &*(ctx as *const Ctx) };
	let board = unsafe { &mut *c.board };
	let v = board.hw.io_read(port, 1) & 0xFF;
	if port != 0x64 {
		let st = unsafe { &mut *c.st };
		refresh_irq_pending(board, st);
	}
	v | 0x100
}

unsafe extern "C" fn out_n_cb(ctx: *mut c_void, port: u16, size: u8, val: u32) -> u32 {
	if port == 0x0602 && size == 4 {
		return 0;
	}
	if !matches!(
		port,
		0x01CE | 0x01CF | 0x0170..=0x0177 | 0x01F0..=0x01F7 | 0x03B0..=0x03DF | 0x0600..=0x0603 | 0x0608 | 0x0CF8 | 0x0CFC..=0x0CFF
			| 0xC000..=0xC00F | 0xC100..=0xC11F | 0xC200..=0xC21F | 0xC500..=0xC5FF | 0xC600..=0xC63F
	) {
		trace_port_miss("out_n", port, size, val);
		return 0;
	}
	let c = unsafe { &*(ctx as *const Ctx) };
	let board = unsafe { &mut *c.board };
	let mask = if size == 2 { 0xFFFF } else { 0xFFFF_FFFF };
	board.hw.io_write(port, size, val & mask);
	let st = unsafe { &mut *c.st };
	refresh_irq_pending(board, st);
	1
}

unsafe extern "C" fn in_n_cb(ctx: *mut c_void, port: u16, size: u8) -> u64 {
	if !matches!(
		port,
		0x01CE | 0x01CF | 0x0170..=0x0177 | 0x01F0..=0x01F7 | 0x03B0..=0x03DF | 0x0600..=0x0605 | 0x0608 | 0x060A | 0x0CF8 | 0x0CFC..=0x0CFF
			| 0xC000..=0xC00F | 0xC100..=0xC11F | 0xC200..=0xC21F | 0xC500..=0xC5FF | 0xC600..=0xC63F
	) {
		trace_port_miss("in_n", port, size, 0);
		return 0;
	}
	let c = unsafe { &*(ctx as *const Ctx) };
	let board = unsafe { &mut *c.board };
	let mask = if size == 2 { 0xFFFFu32 } else { 0xFFFF_FFFFu32 };
	let v = board.hw.io_read(port, size) & mask;
	let st = unsafe { &mut *c.st };
	refresh_irq_pending(board, st);
	(1u64 << 32) | (v as u64)
}

unsafe fn swap_active_and_cpl_slot(c: &mut Ctx, st: &mut JitState, target_cpl: u8) {
	let cur_cpl = c.active_slot_cpl as usize;
	let next_cpl = target_cpl as usize;
	if cur_cpl >= 4 || next_cpl >= 4 || cur_cpl == next_cpl {
		return;
	}
	let cur_ptr = c.cpl_slots[cur_cpl];
	let next_ptr = c.cpl_slots[next_cpl];
	let next_idx = c.cpl_slot_idxs[next_cpl];
	if cur_ptr.is_null() || next_ptr.is_null() || cur_ptr == next_ptr || next_idx == c.active_slot_idx {
		return;
	}
	let cur = unsafe { &mut *cur_ptr };
	let next = unsafe { &mut *next_ptr };
	cur.tlb_r_len = c.tlb_r_len;
	std::mem::swap(&mut cur.tlb_r_dirty, &mut c.tlb_r_dirty);
	cur.tlb_w_len = c.tlb_w_len;
	std::mem::swap(&mut cur.tlb_w_dirty, &mut c.tlb_w_dirty);

	c.tlb_r_len = next.tlb_r_len;
	std::mem::swap(&mut next.tlb_r_dirty, &mut c.tlb_r_dirty);
	c.tlb_w_len = next.tlb_w_len;
	std::mem::swap(&mut next.tlb_w_dirty, &mut c.tlb_w_dirty);

	let apic_id = unsafe { (*c.cpu).sys.apic_id as usize };
	let adopting = apic_id < VCPU_TRACK && (next.vcpu_mask & (1u64 << apic_id)) == 0;
	if next.dirty || adopting {
		flush_slot_all_ctx(c, next);
	} else if next.dirty_nonglobal {
		let _ = flush_slot_nonglobal_ctx(c, next);
	}
	if !c.vcpu_slot_idxs[..c.vcpu_slot_len].contains(&next_idx) {
		c.invlpg_all_covered = false;
	}
	if apic_id < VCPU_TRACK {
		next.vcpu_mask |= 1u64 << apic_id;
	}

	let tlb_r_ptr = next.tlb_r.as_mut_ptr();
	let tlb_w_ptr = next.tlb_w.as_mut_ptr();
	c.tlb_r = tlb_r_ptr;
	c.tlb_w = tlb_w_ptr;
	c.tlb_r_global = next.tlb_r_global.as_mut_ptr();
	c.tlb_w_global = next.tlb_w_global.as_mut_ptr();
	c.large_tlb = next.large_tlb.as_mut_ptr();
	c.large_tlb_next = &mut next.large_tlb_next;
	c.has_nonglobal_code = &mut next.has_nonglobal_code;
	c.code_page_cache = next.code_page_cache.as_mut_ptr();
	c.exec_va_bloom = next.exec_va_bloom.as_mut_ptr();
	st.tlb_r = tlb_r_ptr;
	st.tlb_w = tlb_w_ptr;
	st.jmp_cache = next.jmp_cache.as_mut_ptr();
	st.jmp_gen = next.jmp_gen;
	st.tlb_global_epoch = next.global_epoch;
	c.active_slot_idx = next_idx;
	c.active_slot_cpl = target_cpl;
	if !c.active_slot_ptr.is_null() {
		c.active_slot_ptr = next_ptr;
	}
}

unsafe fn swap_active_and_cr0_slot(
	c: &mut Ctx,
	st: &mut JitState,
	ram_ptr: *mut u8,
	ram_len: usize,
	new_cr0: u64,
) {
	let cur_ptr = c.cr0_active_slot;
	let next_ptr = c.cr0_peer_slot;
	let next_idx = c.cr0_peer_idx;
	if cur_ptr.is_null() || next_ptr.is_null() || cur_ptr == next_ptr || next_idx == c.active_slot_idx {
		return;
	}
	let cur = unsafe { &mut *cur_ptr };
	let next = unsafe { &mut *next_ptr };
	cur.tlb_r_len = c.tlb_r_len;
	std::mem::swap(&mut cur.tlb_r_dirty, &mut c.tlb_r_dirty);
	cur.tlb_w_len = c.tlb_w_len;
	std::mem::swap(&mut cur.tlb_w_dirty, &mut c.tlb_w_dirty);

	c.tlb_r_len = next.tlb_r_len;
	std::mem::swap(&mut next.tlb_r_dirty, &mut c.tlb_r_dirty);
	c.tlb_w_len = next.tlb_w_len;
	std::mem::swap(&mut next.tlb_w_dirty, &mut c.tlb_w_dirty);

	let apic_id = unsafe { (*c.cpu).sys.apic_id as usize };
	let pg_toggled = ((c.cr0_active_cr0 ^ new_cr0) & CR0_PG) != 0;
	if pg_toggled {
		// Leaving or re-entering paging invalidates paged translations (Intel SDM 4.10.4.1).
		if (c.cr0_active_cr0 & CR0_PG) != 0 {
			cur.dirty = true;
		}
		if (new_cr0 & CR0_PG) != 0 {
			next.dirty = true;
		}
		c.cr0_pg_toggled = true;
	}
	let adopting = apic_id < VCPU_TRACK && (next.vcpu_mask & (1u64 << apic_id)) == 0;
	if next.dirty || adopting {
		flush_slot_all_ctx(c, next);
	} else if next.dirty_nonglobal {
		let _ = flush_slot_nonglobal_ctx(c, next);
	}
	if apic_id < VCPU_TRACK {
		next.vcpu_mask |= 1u64 << apic_id;
	}

	let tlb_r_ptr = next.tlb_r.as_mut_ptr();
	let tlb_w_ptr = next.tlb_w.as_mut_ptr();
	c.tlb_r = tlb_r_ptr;
	c.tlb_w = tlb_w_ptr;
	c.tlb_r_global = next.tlb_r_global.as_mut_ptr();
	c.tlb_w_global = next.tlb_w_global.as_mut_ptr();
	c.large_tlb = next.large_tlb.as_mut_ptr();
	c.large_tlb_next = &mut next.large_tlb_next;
	c.has_nonglobal_code = &mut next.has_nonglobal_code;
	c.code_page_cache = next.code_page_cache.as_mut_ptr();
	c.exec_va_bloom = next.exec_va_bloom.as_mut_ptr();
	st.tlb_r = tlb_r_ptr;
	st.tlb_w = tlb_w_ptr;
	st.jmp_cache = next.jmp_cache.as_mut_ptr();
	st.jmp_gen = next.jmp_gen;
	st.tlb_global_epoch = next.global_epoch;
	st.cr0 = new_cr0;
	if (new_cr0 & CR0_PG) == 0 {
		st.mem_base = ram_ptr;
		st.mem_size = ram_len as u64;
		st.code_watch = c.cr0_code_watch;
		st.code_watch_pages = c.cr0_code_watch_pages;
	} else {
		st.mem_base = std::ptr::null_mut();
		st.mem_size = 0;
		st.code_watch = std::ptr::null_mut();
		st.code_watch_pages = 0;
	}
	let old_idx = c.active_slot_idx;
	c.active_slot_idx = next_idx;
	c.cr0_peer_idx = old_idx;
	std::mem::swap(&mut c.cr0_active_slot, &mut c.cr0_peer_slot);
	std::mem::swap(&mut c.cr0_active_cr0, &mut c.cr0_peer_cr0);
	c.cpl_slots = [std::ptr::null_mut(); 4];
	c.cpl_slot_idxs = [usize::MAX; 4];
	c.cr3_slot_count = 0;
	c.active_slot_ptr = std::ptr::null_mut();
	c.active_slot_cr3 = u64::MAX;
	c.invlpg_all_covered = false;
	c.cr0_swapped = true;
}

unsafe fn hle_swap_cpl64(ctx: *mut c_void, st: *mut JitState) -> u32 {
	const FLAG_IF: u64 = 0x200;
	let c_mut = unsafe { &mut *(ctx as *mut Ctx) };
	let st = unsafe { &mut *st };
	let cur_slot_cpl = c_mut.active_slot_cpl;
	let next_slot_cpl = st.cpl as u8;
	if st.mode != 64
		|| (cur_slot_cpl as usize) >= 4
		|| (next_slot_cpl as usize) >= 4
		|| cur_slot_cpl == next_slot_cpl
		|| (st.rflags & (VM | TF)) != 0
		|| st.cr3_dirty != 0
		// Bit 1 of st.irq_pending is NMI and must exit even when RFLAGS.IF == 0.
		|| (st.irq_pending & 2) != 0 || ((st.irq_pending & 1) != 0 && (st.rflags & FLAG_IF) != 0)
		|| unsafe { &*c_mut.board }.display_resize.has_active_traps()
	{
		return 0;
	}
	let cpu = unsafe { &mut *c_mut.cpu };
	if cpu.sys.cpl != cur_slot_cpl {
		return 0;
	}
	// On a cold cpl_slots miss (for example 0xfffff8066023d200 swapgs after CR3/slot turnover),
	// scan slots_base for a matching same-CR3 peer slot instead of exiting TrampCode2(cpl:3->0).
	// swap_active_and_cpl_slot() handles dirty, dirty_nonglobal, and cross-vCPU adopting flushes.
	if c_mut.cpl_slots[cur_slot_cpl as usize].is_null()
		|| c_mut.cpl_slots[next_slot_cpl as usize].is_null()
		|| c_mut.cpl_slot_idxs[next_slot_cpl as usize] == c_mut.active_slot_idx
	{
		if c_mut.active_slot_ptr.is_null() || c_mut.slots_base.is_null() {
			return 0;
		}
		let cur_key = unsafe { (*c_mut.active_slot_ptr).tlb_key };
		let cur_jmp = unsafe { (*c_mut.active_slot_ptr).jmp_key };
		let apic_id = cpu.sys.apic_id as usize;
		let mut best: Option<(bool, u64, usize, *mut TlbSlot)> = None;
		for idx in 0..c_mut.slots_len {
			let sp = unsafe { c_mut.slots_base.add(idx) };
			if idx == c_mut.active_slot_idx || sp == c_mut.active_slot_ptr {
				continue;
			}
			let s = unsafe { &*sp };
			if !s.valid
				|| s.jmp_gen == 0
				|| s.tlb_key.0 != cur_key.0
				|| s.tlb_key.1 != next_slot_cpl
				|| s.tlb_key.2 != cur_key.2
				|| s.tlb_key.3 != cur_key.3
				|| s.tlb_key.4 != cur_key.4
				|| s.tlb_key.5 != cur_key.5
				|| s.tlb_key.6 != cur_key.6
				|| s.tlb_key.7 != cur_key.7
				|| s.jmp_key != cur_jmp
			{
				continue;
			}
			let sv = apic_id < VCPU_TRACK && (s.vcpu_mask & (1u64 << apic_id)) != 0;
			if best.is_none_or(|(bsv, blu, _, _)| (sv, s.last_used) > (bsv, blu)) {
				best = Some((sv, s.last_used, idx, sp));
			}
		}
		let Some((_, _, next_idx, next_ptr)) = best else { return 0; };
		c_mut.cpl_slots[cur_slot_cpl as usize] = c_mut.active_slot_ptr;
		c_mut.cpl_slot_idxs[cur_slot_cpl as usize] = c_mut.active_slot_idx;
		c_mut.cpl_slots[next_slot_cpl as usize] = next_ptr;
		c_mut.cpl_slot_idxs[next_slot_cpl as usize] = next_idx;
	}
	let (cs_attr, ss_attr) = if next_slot_cpl == 0 { (0xA9Bu16, 0xC93u16) } else { (0xAFBu16, 0xCF3u16) };
	cpu.sys.cpl = next_slot_cpl;
	cpu.seg[vibe_cpu::CS] = vibe_cpu::Segment {
		selector: st.seg_sel[vibe_cpu::CS],
		base: 0,
		limit: 0xFFFF_FFFF,
		big: cs_attr & 0x400 != 0,
	};
	cpu.sys.seg_attr[vibe_cpu::CS] = cs_attr;
	cpu.seg[SS] = vibe_cpu::Segment {
		selector: st.seg_sel[SS],
		base: 0,
		limit: 0xFFFF_FFFF,
		big: ss_attr & 0x400 != 0,
	};
	cpu.sys.seg_attr[SS] = ss_attr;
	st.ss_big = cpu.seg[SS].big as u32;
	st.ras[0].slot = 0;
	st.ras_top = 0;
	unsafe { swap_active_and_cpl_slot(c_mut, st, next_slot_cpl) };
	1
}

/// Drops non-global TLB entries from `slot` (using `c`'s active dirty lists after swapping
/// them in), preserving PTE.G entries and `global_epoch`. Bumps `jmp_gen` and clears
/// `exec_va_bloom` when any entry or non-global code page is invalidated.
fn flush_slot_nonglobal_ctx(c: &mut Ctx, slot: &mut TlbSlot) -> bool {
	let mut dropped = false;
	if c.tlb_r_len > TLB_DIRTY_CAP {
		for (idx, e) in slot.tlb_r.iter_mut().enumerate() {
			if e.tag != u64::MAX && !JitExecutor::is_global_bit(&slot.tlb_r_global, idx) {
				e.tag = u64::MAX;
				dropped = true;
			}
		}
	} else {
		let mut keep = 0usize;
		for i in 0..c.tlb_r_len {
			let idx = c.tlb_r_dirty[i] as usize;
			if JitExecutor::is_global_bit(&slot.tlb_r_global, idx) {
				c.tlb_r_dirty[keep] = idx as u16;
				keep += 1;
			} else {
				if slot.tlb_r[idx].tag != u64::MAX {
					dropped = true;
				}
				slot.tlb_r[idx].tag = u64::MAX;
			}
		}
		c.tlb_r_len = keep;
		slot.tlb_r_len = keep;
	}
	if c.tlb_w_len > TLB_DIRTY_CAP {
		for (idx, e) in slot.tlb_w.iter_mut().enumerate() {
			if e.tag != u64::MAX && !JitExecutor::is_global_bit(&slot.tlb_w_global, idx) {
				e.tag = u64::MAX;
				dropped = true;
			}
		}
	} else {
		let mut keep = 0usize;
		for i in 0..c.tlb_w_len {
			let idx = c.tlb_w_dirty[i] as usize;
			if JitExecutor::is_global_bit(&slot.tlb_w_global, idx) {
				c.tlb_w_dirty[keep] = idx as u16;
				keep += 1;
			} else {
				if slot.tlb_w[idx].tag != u64::MAX {
					dropped = true;
				}
				slot.tlb_w[idx].tag = u64::MAX;
			}
		}
		c.tlb_w_len = keep;
		slot.tlb_w_len = keep;
	}
	if slot.has_nonglobal_code {
		dropped = true;
		slot.has_nonglobal_code = false;
		slot.code_page_cache.fill((u64::MAX, 0));
	}
	for e in slot.large_tlb.iter_mut() {
		if e.vbase != u64::MAX && !e.global {
			e.vbase = u64::MAX;
			dropped = true;
		}
	}
	slot.dirty_nonglobal = false;
	if dropped {
		let next_gen = (slot.jmp_gen as u32).wrapping_add(1) as u64;
		if next_gen == 0 {
			for e in slot.jmp_cache.iter_mut() {
				e.epoch = 0;
			}
			slot.jmp_gen = 1;
		} else {
			slot.jmp_gen = next_gen;
		}
		slot.exec_va_bloom.fill(0);
	}
	dropped
}

/// Drops all TLB entries (including PTE.G), large TLB, code_page_cache, and exec_va_bloom
/// from `slot` using `c`'s active dirty lists, bumping `jmp_gen` and clearing dirty flags.
fn flush_slot_all_ctx(c: &mut Ctx, slot: &mut TlbSlot) {
	if c.tlb_r_len > TLB_DIRTY_CAP {
		for e in slot.tlb_r.iter_mut() {
			e.tag = u64::MAX;
		}
	} else {
		for &idx in &c.tlb_r_dirty[..c.tlb_r_len] {
			slot.tlb_r[idx as usize].tag = u64::MAX;
		}
	}
	c.tlb_r_len = 0;
	slot.tlb_r_len = 0;
	slot.tlb_r_global.fill(0);
	if c.tlb_w_len > TLB_DIRTY_CAP {
		for e in slot.tlb_w.iter_mut() {
			e.tag = u64::MAX;
		}
	} else {
		for &idx in &c.tlb_w_dirty[..c.tlb_w_len] {
			slot.tlb_w[idx as usize].tag = u64::MAX;
		}
	}
	c.tlb_w_len = 0;
	slot.tlb_w_len = 0;
	slot.tlb_w_global.fill(0);
	for e in slot.large_tlb.iter_mut() {
		e.vbase = u64::MAX;
	}
	slot.large_tlb_next = 0;
	slot.has_nonglobal_code = false;
	slot.code_page_cache.fill((u64::MAX, 0));
	slot.exec_va_bloom.fill(0);
	slot.dirty = false;
	slot.dirty_nonglobal = false;
	let next_gen = (slot.jmp_gen as u32).wrapping_add(1) as u64;
	if next_gen == 0 {
		for e in slot.jmp_cache.iter_mut() {
			e.epoch = 0;
		}
		slot.jmp_gen = 1;
	} else {
		slot.jmp_gen = next_gen;
	}
}

unsafe fn hle_swap_cr3(ctx: *mut c_void, st: *mut JitState) -> u32 {
	let c = unsafe { &mut *(ctx as *mut Ctx) };
	let st = unsafe { &mut *st };
	if !matches!(st.mode, 32 | 64)
		|| st.cpl != 0
		|| (st.cr0 & (CR0_PE | CR0_PG)) != (CR0_PE | CR0_PG)
		|| (st.cr4 & CR4_PCIDE) != 0
		|| (st.cr4 & CR4_PGE) == 0
		|| (st.rflags & (VM | TF)) != 0
		|| st.cr3_dirty != 0
		|| c.active_slot_cpl != 0
		|| c.active_slot_ptr.is_null()
	{
		return 0;
	}
	let board = unsafe { &*c.board };
	if board.display_resize.has_active_traps() || board.win30_display_resize.is_active() {
		return 0;
	}
	let new_cr3 = if st.mode == 32 { st.scratch[0] & 0xFFFF_FFFF } else { st.scratch[0] };
	let old_cr3 = c.active_slot_cr3;
	let cpu = unsafe { &mut *c.cpu };
	if cpu.sys.cr3 != old_cr3 || cpu.sys.cpl != 0 {
		return 0;
	}
	if new_cr3 == old_cr3 {
		// Same-CR3 reload (KiFlushCurrentTb: mov rax, cr3; mov cr3, rax) flushes non-global TLB
		// entries in place instead of exiting TrampCode2 (0xfffff80660166da6 on Win11).
		let cur_ptr = c.active_slot_ptr;
		let cur_idx = c.active_slot_idx;
		let cur = unsafe { &mut *cur_ptr };
		if !cur.valid || cur.dirty || cur.jmp_gen == 0 {
			return 0;
		}
		// Scan all slots in slots_base because hle_swap_cr3 peer re-arm can adopt CPL slots
		// outside the initial vcpu_slots snapshot; leaving them clean preserves stale TLBs.
		if !c.slots_base.is_null() {
			for idx in 0..c.slots_len {
				let sp = unsafe { c.slots_base.add(idx) };
				if idx == cur_idx || sp == cur_ptr {
					continue;
				}
				let s = unsafe { &mut *sp };
				if s.valid && s.tlb_key.0 == old_cr3 {
					s.dirty_nonglobal = true;
				}
			}
		} else {
			for s_idx in 0..c.vcpu_slot_len {
				let sp = c.vcpu_slots[s_idx];
				let idx = c.vcpu_slot_idxs[s_idx];
				if sp.is_null() || idx == cur_idx || sp == cur_ptr {
					continue;
				}
				let s = unsafe { &mut *sp };
				if s.tlb_key.0 == old_cr3 {
					s.dirty_nonglobal = true;
				}
			}
		}
		let _ = flush_slot_nonglobal_ctx(c, cur);
		c.cr3_swapped_nonglobal = true;
		cpu.sys.flush_tlb_nonglobal();
		st.jmp_gen = cur.jmp_gen;
		st.ras[0].slot = 0;
		st.ras_top = 0;
		return 1;
	}
	let mut hit: Option<usize> = None;
	let mut target_opt: Option<Cr3SlotEntry> = None;
	for i in 0..c.cr3_slot_count.min(CR3_SWAP_SLOTS) {
		let e = c.cr3_slots[i];
		if e.cr3 == new_cr3 && !e.ptr.is_null() && e.idx != c.active_slot_idx && e.ptr != c.active_slot_ptr {
			hit = Some(i);
			target_opt = Some(e);
			break;
		}
	}
	if target_opt.is_none() && !c.slots_base.is_null() {
		let cur_key = unsafe { (*c.active_slot_ptr).tlb_key };
		let cur_jmp = unsafe { (*c.active_slot_ptr).jmp_key };
		let mut best: Option<(bool, u64, Cr3SlotEntry)> = None;
		for idx in 0..c.slots_len {
			let sp = unsafe { c.slots_base.add(idx) };
			if idx == c.active_slot_idx || sp == c.active_slot_ptr {
				continue;
			}
			let s = unsafe { &*sp };
			if s.valid
				&& s.jmp_gen != 0
				&& s.tlb_key.0 == new_cr3
				&& s.tlb_key.1 == 0
				&& s.tlb_key.2 == cur_key.2
				&& s.tlb_key.3 == cur_key.3
				&& s.tlb_key.4 == cur_key.4
				&& s.tlb_key.5 == cur_key.5
				&& s.tlb_key.6 == cur_key.6
				&& s.tlb_key.7 == cur_key.7
				&& s.jmp_key == cur_jmp
			{
				let sv = (cpu.sys.apic_id as usize) < VCPU_TRACK && (s.vcpu_mask & (1u64 << (cpu.sys.apic_id as usize))) != 0;
				if best.is_none_or(|(bsv, blu, _)| (sv, s.last_used) > (bsv, blu)) {
					best = Some((sv, s.last_used, Cr3SlotEntry { cr3: new_cr3, idx, ptr: sp }));
				}
			}
		}
		if let Some((_, _, e)) = best {
			target_opt = Some(e);
		}
	}
	let Some(target) = target_opt else { return 0; };
	let cur_ptr = c.active_slot_ptr;
	let cur_idx = c.active_slot_idx;
	let cur = unsafe { &mut *cur_ptr };
	let next = unsafe { &mut *target.ptr };
	if !next.valid || next.jmp_gen == 0 {
		return 0;
	}

	cur.tlb_r_len = c.tlb_r_len;
	std::mem::swap(&mut cur.tlb_r_dirty, &mut c.tlb_r_dirty);
	cur.tlb_w_len = c.tlb_w_len;
	std::mem::swap(&mut cur.tlb_w_dirty, &mut c.tlb_w_dirty);
	// Architecturally leaving CR3 marks its non-global entries stale for the next switch back.
	// Scan all slots in slots_base so peer CPL slots adopted via slots_base cannot stay clean.
	cur.dirty_nonglobal = true;
	if !c.slots_base.is_null() {
		for idx in 0..c.slots_len {
			let sp = unsafe { c.slots_base.add(idx) };
			if idx == cur_idx || idx == target.idx || sp == cur_ptr || sp == target.ptr {
				continue;
			}
			let s = unsafe { &mut *sp };
			if s.valid && s.tlb_key.0 == old_cr3 {
				s.dirty_nonglobal = true;
			}
		}
	} else {
		for s_idx in 0..c.vcpu_slot_len {
			let sp = c.vcpu_slots[s_idx];
			let idx = c.vcpu_slot_idxs[s_idx];
			if sp.is_null() || idx == cur_idx || idx == target.idx || sp == cur_ptr || sp == target.ptr {
				continue;
			}
			let s = unsafe { &mut *sp };
			if s.tlb_key.0 == old_cr3 {
				s.dirty_nonglobal = true;
			}
		}
	}

	c.tlb_r_len = next.tlb_r_len;
	std::mem::swap(&mut next.tlb_r_dirty, &mut c.tlb_r_dirty);
	c.tlb_w_len = next.tlb_w_len;
	std::mem::swap(&mut next.tlb_w_dirty, &mut c.tlb_w_dirty);

	let apic_id = cpu.sys.apic_id as usize;
	let adopting = apic_id < VCPU_TRACK && (next.vcpu_mask & (1u64 << apic_id)) == 0;
	if next.dirty || adopting {
		flush_slot_all_ctx(c, next);
	} else {
		let _ = flush_slot_nonglobal_ctx(c, next);
	}
	if apic_id < VCPU_TRACK {
		next.vcpu_mask |= 1u64 << apic_id;
	}

	let tlb_r_ptr = next.tlb_r.as_mut_ptr();
	let tlb_w_ptr = next.tlb_w.as_mut_ptr();
	c.tlb_r = tlb_r_ptr;
	c.tlb_w = tlb_w_ptr;
	c.tlb_r_global = next.tlb_r_global.as_mut_ptr();
	c.tlb_w_global = next.tlb_w_global.as_mut_ptr();
	c.large_tlb = next.large_tlb.as_mut_ptr();
	c.large_tlb_next = &mut next.large_tlb_next;
	c.has_nonglobal_code = &mut next.has_nonglobal_code;
	c.code_page_cache = next.code_page_cache.as_mut_ptr();
	c.exec_va_bloom = next.exec_va_bloom.as_mut_ptr();
	c.exec_code_page_cache = std::ptr::null_mut();
	c.cpl_slots = [std::ptr::null_mut(); 4];
	c.cpl_slot_idxs = [usize::MAX; 4];
	// Re-arm same-CR3 CPL slots for `new_cr3` from `c.vcpu_slots` so the next `sysexit`/`iret`
	// after SwapContext swaps in-place into Ring 3 instead of exiting TrampCode2(cpl:0->3).
	// Peer slots with dirty_nonglobal=true are safe because swap_active_and_cpl_slot flushes them.
	let target_tlb_key = next.tlb_key;
	let target_jmp_key = next.jmp_key;
	c.cpl_slots[0] = target.ptr;
	c.cpl_slot_idxs[0] = target.idx;
	let mut armed_peer = false;
	let mut peer_rank: [(bool, u64); 4] = [(false, 0); 4];
	let scan_len = if !c.slots_base.is_null() { c.slots_len } else { c.vcpu_slot_len };
	for s_idx in 0..scan_len {
		let (sp, idx) = if !c.slots_base.is_null() {
			(unsafe { c.slots_base.add(s_idx) }, s_idx)
		} else {
			(c.vcpu_slots[s_idx], c.vcpu_slot_idxs[s_idx])
		};
		if sp.is_null() || idx == target.idx || sp == target.ptr || idx == cur_idx || sp == cur_ptr {
			continue;
		}
		let s = unsafe { &*sp };
		let kcpl = s.tlb_key.1 as usize;
		if kcpl == 0
			|| kcpl >= 4
			|| !s.valid
			|| s.jmp_gen == 0
			|| s.tlb_key.0 != new_cr3
			|| s.tlb_key.2 != target_tlb_key.2
			|| s.tlb_key.3 != target_tlb_key.3
			|| s.tlb_key.4 != target_tlb_key.4
			|| s.tlb_key.5 != target_tlb_key.5
			|| s.tlb_key.6 != target_tlb_key.6
			|| s.tlb_key.7 != target_tlb_key.7
			|| s.jmp_key != target_jmp_key
		{
			continue;
		}
		let sv = apic_id < VCPU_TRACK && (s.vcpu_mask & (1u64 << apic_id)) != 0;
		let rank = (sv, s.last_used);
		if c.cpl_slots[kcpl].is_null() || rank > peer_rank[kcpl] {
			c.cpl_slots[kcpl] = sp;
			c.cpl_slot_idxs[kcpl] = idx;
			peer_rank[kcpl] = rank;
			armed_peer = true;
		}
	}
	if !armed_peer {
		c.cpl_slots[0] = std::ptr::null_mut();
		c.cpl_slot_idxs[0] = usize::MAX;
	}
	// Preserve invlpg_all_covered when the swapped-in CR3 slot was already in vcpu_slots.
	if !c.vcpu_slot_idxs[..c.vcpu_slot_len].contains(&target.idx) {
		c.invlpg_all_covered = false;
	}
	if let Some(hit_i) = hit {
		c.cr3_slots[hit_i] = Cr3SlotEntry { cr3: old_cr3, idx: cur_idx, ptr: cur_ptr };
	} else {
		// Deduplicate old_cr3 and replace the LRU entry when full so fallback swaps
		// do not fill cr3_slots with duplicates or re-scan all slots on switch-back.
		let n = c.cr3_slot_count.min(CR3_SWAP_SLOTS);
		if let Some(dup_i) = c.cr3_slots[..n].iter().position(|e| e.cr3 == old_cr3) {
			c.cr3_slots[dup_i] = Cr3SlotEntry { cr3: old_cr3, idx: cur_idx, ptr: cur_ptr };
		} else if n < CR3_SWAP_SLOTS {
			c.cr3_slots[n] = Cr3SlotEntry { cr3: old_cr3, idx: cur_idx, ptr: cur_ptr };
			c.cr3_slot_count = n + 1;
		} else if let Some((lru_i, _)) = c.cr3_slots[..n]
			.iter()
			.enumerate()
			.min_by_key(|(_, e)| if e.ptr.is_null() { 0 } else { unsafe { (*e.ptr).last_used } })
		{
			c.cr3_slots[lru_i] = Cr3SlotEntry { cr3: old_cr3, idx: cur_idx, ptr: cur_ptr };
		}
	}
	c.active_slot_idx = target.idx;
	c.active_slot_ptr = target.ptr;
	c.active_slot_cr3 = new_cr3;
	c.cr3_swapped_nonglobal = true;

	st.cr3 = new_cr3;
	cpu.sys.cr3 = new_cr3;
	cpu.sys.flush_tlb_nonglobal();
	st.ras[0].slot = 0;
	st.ras_top = 0;
	st.tlb_r = tlb_r_ptr;
	st.tlb_w = tlb_w_ptr;
	st.jmp_cache = next.jmp_cache.as_mut_ptr();
	st.jmp_gen = next.jmp_gen;
	st.tlb_global_epoch = next.global_epoch;
	1
}

unsafe fn hle_pm_step(ctx: *mut c_void, st: *mut JitState, _id: u8) -> u32 {
	const FLAG_IF: u64 = 0x200;
	let c = unsafe { &*(ctx as *const Ctx) };
	let cpu = unsafe { &mut *c.cpu };
	let board = unsafe { &mut *c.board };
	let st = unsafe { &mut *st };

	let has_traps = board.display_resize.has_active_traps();
	let is_paged = cpu.sys.paging() || cpu.sys.long_mode();
	if (st.rflags & (VM | TF)) != 0 || board.win30_display_resize.is_active() || (has_traps && is_paged) {
		return 0;
	}

	let saved_gpr = cpu.gpr;
	let saved_rip = cpu.rip;
	let saved_rflags = cpu.rflags;
	let saved_seg = cpu.seg;
	let saved_attr = cpu.sys.seg_attr;
	let saved_mode = cpu.mode;
	let saved_cpl = cpu.sys.cpl;
	let saved_cr0 = cpu.sys.cr0;
	let saved_cr2 = cpu.sys.cr2;
	let saved_cr3 = cpu.sys.cr3;
	let saved_kernel_gs_base = cpu.sys.kernel_gs_base;
	let saved_inhibit = cpu.sys.inhibit;
	let saved_halted = cpu.sys.halted;

	cpu.gpr = st.gpr;
	cpu.rip = st.rip;
	cpu.rflags = st.flags();
	cpu.sys.cpl = st.cpl as u8;
	cpu.sys.cr0 = st.cr0;
	cpu.sys.cr2 = st.cr2;
	cpu.sys.cr3 = st.cr3;
	cpu.sys.inhibit = st.inhibit != 0;
	if st.mode != 64 {
		for &s in &[vibe_cpu::CS, SS, crate::DS, crate::ES, crate::FS, crate::GS] {
			cpu.seg[s].selector = st.seg_sel[s];
			cpu.seg[s].base = st.seg_base[s];
		}
	} else {
		// Inline SWAPGS, WRMSR(FS/GS/KERNEL_GS_BASE), SYSCALL, and SYSRETQ mutate `st` without
		// exiting Jit::run. Sync them into `cpu` before cpu.step so post-step writeback cannot
		// overwrite user GS.base with a stale KPCR (causes an 8.7M #PF/2B storm on x64 Windows).
		cpu.seg[vibe_cpu::CS].selector = st.seg_sel[vibe_cpu::CS];
		cpu.seg[SS].selector = st.seg_sel[SS];
		cpu.seg[vibe_cpu::FS].base = st.seg_base[vibe_cpu::FS];
		cpu.seg[vibe_cpu::GS].base = st.seg_base[vibe_cpu::GS];
		cpu.sys.kernel_gs_base = st.kernel_gs_base;
	}
	// Compare post-step segments against live entry_seg (after syncing st.seg_sel/seg_base)
	// so inline real-mode jmp far/mov ss before lidt/lgdt do not force spurious code 2 exits
	// (268K TrampCode2 exits at win2k NTLDR 0x03d6). Keep saved_seg for fault rollback.
	let entry_seg = cpu.seg;

	let code_writes_before = board.hw.code_writes.len();
	if cpu.step(board).is_err() {
		cpu.gpr = saved_gpr;
		cpu.rip = saved_rip;
		cpu.rflags = saved_rflags;
		cpu.seg = saved_seg;
		cpu.sys.seg_attr = saved_attr;
		cpu.mode = saved_mode;
		cpu.sys.cpl = saved_cpl;
		cpu.sys.cr0 = saved_cr0;
		cpu.sys.cr2 = saved_cr2;
		cpu.sys.cr3 = saved_cr3;
		cpu.sys.kernel_gs_base = saved_kernel_gs_base;
		cpu.sys.inhibit = saved_inhibit;
		cpu.sys.halted = saved_halted;
		return 0;
	}

	st.gpr = cpu.gpr;
	st.rip = cpu.rip;
	st.rflags = cpu.rflags;
	st.cr2 = cpu.sys.cr2;
	st.kernel_gs_base = cpu.sys.kernel_gs_base;
	st.lazy.op = crate::lazy_op::NONE;
	let pmode = st.mode != 64 && cpu.sys.protected() && (cpu.rflags & vibe_cpu::system::FLAG_VM) == 0;
	// Sync DS..GS back too: IRETD to V86 (load_real) and outer-ring IRET/RETF
	// (invalidate_data_segs) modify FS/GS, which JitExecutor::execute overwrites
	// from st.seg_base[FS/GS] on exit.
	for &s in &[vibe_cpu::CS, SS, crate::DS, crate::ES, crate::FS, crate::GS] {
		let (min, limit) = seg_bounds(&cpu.seg[s], cpu.sys.seg_attr[s], pmode);
		st.seg_sel[s] = cpu.seg[s].selector;
		st.seg_base[s] = cpu.seg[s].base;
		st.seg_min[s] = min;
		st.seg_limit[s] = limit;
	}
	refresh_irq_pending(board, st);
	let irq_pending = st.irq_pending;

	// On x86 paging, CPL 0/1/2 share supervisor page permissions (only CPL==3 uses user permissions).
	// Exit Jit::run across supervisor ring transitions (e.g. WinCE CPL 1<->0): keeping same_supv_ring=true
	// triggers msmsgs.exe Fatal Application Error at 00035A18 on WinCE 5.00.
	let same_supv_ring = false;
	let same_cs_geom = cpu.seg[vibe_cpu::CS].base == entry_seg[vibe_cpu::CS].base
		&& cpu.seg[vibe_cpu::CS].limit == entry_seg[vibe_cpu::CS].limit
		&& cpu.seg[vibe_cpu::CS].big == entry_seg[vibe_cpu::CS].big;
	let same_ss_geom = cpu.seg[SS].base == entry_seg[SS].base
		&& cpu.seg[SS].limit == entry_seg[SS].limit
		&& cpu.seg[SS].big == entry_seg[SS].big;
	let same_data_sels = cpu.seg[crate::DS].selector == entry_seg[crate::DS].selector
		&& cpu.seg[crate::ES].selector == entry_seg[crate::ES].selector
		&& cpu.seg[crate::FS].selector == entry_seg[crate::FS].selector
		&& cpu.seg[crate::GS].selector == entry_seg[crate::GS].selector;
	let same_data_geom = [crate::DS, crate::ES, crate::FS, crate::GS].iter().all(|&s| {
		cpu.seg[s].base == entry_seg[s].base
			&& cpu.seg[s].limit == entry_seg[s].limit
			&& cpu.seg[s].big == entry_seg[s].big
	});
	let cur_slot_cpl = c.active_slot_cpl;
	let target_cpl = cpu.sys.cpl;
	let has_cpl_pair = (cur_slot_cpl as usize) < 4
		&& (target_cpl as usize) < 4
		&& target_cpl != cur_slot_cpl
		&& !c.cpl_slots[cur_slot_cpl as usize].is_null()
		&& !c.cpl_slots[target_cpl as usize].is_null()
		&& c.cpl_slot_idxs[target_cpl as usize] != c.active_slot_idx;
	let ss_64_ok = st.mode == 64 && cpu.seg[SS].base == 0 && entry_seg[SS].base == 0;
	let can_swap_peer = has_cpl_pair
		&& saved_cpl == cur_slot_cpl
		&& same_cs_geom
		&& (same_ss_geom || ss_64_ok)
		&& same_data_sels
		&& same_data_geom;
	let ring_ok = same_supv_ring && same_cs_geom && same_ss_geom && same_data_sels;
	let cpl_ok = cpu.sys.cpl == saved_cpl || ring_ok || can_swap_peer;
	// emit_jmp_cache_exit matches packed (cs_base, cs_limit) on !is64, so same-CPL, same-bitness
	// far CALL/JMP/RETF across Win16 code segments can chain directly without exiting Jit::run.
	let same_cpl_cs_chain = st.mode != 64 && cpu.sys.cpl == saved_cpl && cpu.seg[vibe_cpu::CS].big == entry_seg[vibe_cpu::CS].big;
	// Allow same-CPL PM 16<->32 far CALL/JMP/RETF (1.50M TrampCode2 exits in win2k NTLDR thunks)
	// to chain in place when CS (base, limit) is disjoint in jmp_cache; TlbKey omits mode.
	let same_cpl_cs_mode_swap = matches!(saved_mode, Mode::Bits16 | Mode::Bits32)
		&& matches!(cpu.mode, Mode::Bits16 | Mode::Bits32)
		&& cpu.mode != saved_mode
		&& pmode
		&& cpu.sys.cpl == saved_cpl
		&& cpu.seg[vibe_cpu::CS].big != entry_seg[vibe_cpu::CS].big
		&& (cpu.seg[vibe_cpu::CS].base != entry_seg[vibe_cpu::CS].base
			|| cpu.seg[vibe_cpu::CS].limit != entry_seg[vibe_cpu::CS].limit)
		&& (cpu.sys.seg_attr[vibe_cpu::CS] ^ saved_attr[vibe_cpu::CS]) & !0xD65 == 0
		&& cpu.sys.seg_attr[SS] == saved_attr[SS]
		&& cpu.sys.seg_attr[crate::ES] == saved_attr[crate::ES]
		&& cpu.sys.seg_attr[crate::DS] == saved_attr[crate::DS]
		&& cpu.sys.seg_attr[crate::FS] == saved_attr[crate::FS]
		&& cpu.sys.seg_attr[crate::GS] == saved_attr[crate::GS];
	let cs_sel_ok = cpu.seg[vibe_cpu::CS].selector == entry_seg[vibe_cpu::CS].selector
		|| ring_ok
		|| can_swap_peer
		|| same_cpl_cs_chain
		|| same_cpl_cs_mode_swap;
	let ss_sel_ok = cpu.seg[SS].selector == entry_seg[SS].selector
		|| ring_ok
		|| can_swap_peer;
	let hit_trap = has_traps && {
		let next_lin = cpu.seg[vibe_cpu::CS].base.wrapping_add(cpu.rip) & 0xFFFF_FFFF;
		let next_pa = if board.hw.chip.a20 { next_lin } else { next_lin & 0xF_FFFF };
		board.display_resize.is_trap_pa(next_pa)
	};

	// When swapping between disjoint same-CR3 user/supervisor TLB slots (can_swap_peer),
	// CS/SS DPL (0x60) and Accessed (0x01) bits change legitimately (e.g. WinCE 0x3B <-> 0x19).
	// Require exact attr equality on ES/DS/FS/GS and on P/S/E/C-ED/R-W bits (0x9E) of CS/SS;
	// all other paths keep exact full-array equality.
	let attr_ok = cpu.sys.seg_attr == saved_attr
		|| (can_swap_peer
			&& (cpu.sys.seg_attr[vibe_cpu::CS] ^ saved_attr[vibe_cpu::CS]) & !0x61 == 0
			&& (ss_64_ok || (cpu.sys.seg_attr[SS] ^ saved_attr[SS]) & !0x61 == 0)
			&& cpu.sys.seg_attr[crate::ES] == saved_attr[crate::ES]
			&& cpu.sys.seg_attr[crate::DS] == saved_attr[crate::DS]
			&& cpu.sys.seg_attr[crate::FS] == saved_attr[crate::FS]
			&& cpu.sys.seg_attr[crate::GS] == saved_attr[crate::GS])
		|| (same_cpl_cs_chain
			&& (cpu.sys.seg_attr[vibe_cpu::CS] ^ saved_attr[vibe_cpu::CS]) & !0x965 == 0
			&& cpu.sys.seg_attr[SS] == saved_attr[SS]
			&& cpu.sys.seg_attr[crate::ES] == saved_attr[crate::ES]
			&& cpu.sys.seg_attr[crate::DS] == saved_attr[crate::DS]
			&& cpu.sys.seg_attr[crate::FS] == saved_attr[crate::FS]
			&& cpu.sys.seg_attr[crate::GS] == saved_attr[crate::GS])
		|| same_cpl_cs_mode_swap;

	let can_swap_cr0 = saved_mode == Mode::Bits16
		&& cpu.mode == Mode::Bits16
		&& saved_cpl == 0
		&& cpu.sys.cpl == 0
		&& cpu.sys.cr0 != saved_cr0
		&& !c.cr0_peer_slot.is_null()
		&& !c.cr0_active_slot.is_null()
		&& c.cr0_peer_idx != c.active_slot_idx
		&& (cpu.sys.cr0 & !(CR0_PE | CR0_PG)) == (saved_cr0 & !(CR0_PE | CR0_PG))
		&& (cpu.sys.cr0 & CR0_TLB_MASK) == c.cr0_peer_cr0
		&& (saved_cr0 & CR0_TLB_MASK) == c.cr0_active_cr0
		&& cpu.sys.seg_attr == saved_attr
		&& same_cs_geom
		&& same_ss_geom
		&& same_data_sels
		&& board.hw.chip.a20
		&& !board.hw.ram.is_empty()
		&& board.hw.ram.len().div_ceil(0x1000) as u64 == c.cr0_code_watch_pages;
	let need_exit = (cpu.mode != saved_mode && !same_cpl_cs_mode_swap)
		|| !cpl_ok
		|| (cpu.sys.cr0 != saved_cr0 && !can_swap_cr0)
		|| cpu.sys.cr2 != saved_cr2
		|| cpu.sys.cr3 != saved_cr3
		|| cpu.sys.inhibit != saved_inhibit
		|| cpu.sys.halted != saved_halted
		|| (cpu.rflags & (VM | TF)) != 0
		|| hit_trap
		|| board.hw.code_writes.len() != code_writes_before
		|| !attr_ok
		|| !cs_sel_ok
		|| (cpu.seg[vibe_cpu::CS].big != entry_seg[vibe_cpu::CS].big && !same_cpl_cs_mode_swap)
		|| !ss_sel_ok
		|| (!ss_64_ok && cpu.seg[SS].big != entry_seg[SS].big)
		// Bit 1 of irq_pending is NMI and must exit even when RFLAGS.IF == 0.
		|| (irq_pending & 2) != 0 || ((irq_pending & 1) != 0 && (cpu.rflags & FLAG_IF) != 0);
	// Clear RAS whenever CS or CPL changes: exit_ret matches only pred_rip == target,
	// so same_cpl_cs_chain across Win16 code segments would otherwise return into the wrong CS.
	let cs_changed = cpu.seg[vibe_cpu::CS].selector != saved_seg[vibe_cpu::CS].selector
		|| cpu.seg[vibe_cpu::CS].base != saved_seg[vibe_cpu::CS].base
		|| cpu.seg[vibe_cpu::CS].limit != saved_seg[vibe_cpu::CS].limit;
	if cs_changed || (!need_exit && (can_swap_peer || can_swap_cr0)) || cpu.sys.cpl != saved_cpl {
		st.ras[0].slot = 0;
		st.ras_top = 0;
	}
	// Check can_swap_peer / can_swap_cr0 so null/unarmed slot entries are never dereferenced.
	if !need_exit && can_swap_cr0 {
		let ram_ptr = board.hw.ram.as_mut_ptr();
		let ram_len = board.hw.ram.len();
		let new_cr0 = cpu.sys.cr0;
		let c_mut = unsafe { &mut *(ctx as *mut Ctx) };
		unsafe { swap_active_and_cr0_slot(c_mut, st, ram_ptr, ram_len, new_cr0) };
	} else if !need_exit && can_swap_peer {
		let c_mut = unsafe { &mut *(ctx as *mut Ctx) };
		unsafe { swap_active_and_cpl_slot(c_mut, st, target_cpl) };
	}
	if !need_exit && same_cpl_cs_mode_swap {
		st.mode = if cpu.mode == Mode::Bits16 { 16 } else { 32 };
	}
	st.cpl = cpu.sys.cpl as u32;
	st.inhibit = cpu.sys.inhibit as u32;
	st.ss_big = cpu.seg[SS].big as u32;
	if need_exit {
		st.cr0 = cpu.sys.cr0;
		st.cr3 = cpu.sys.cr3;
		return 2;
	}
	1
}

unsafe fn hle_rust_replace(ctx: *mut c_void, st: *mut JitState) -> u32 {
	let c = unsafe { &*(ctx as *const Ctx) };
	let board = unsafe { &mut *c.board };
	let st = unsafe { &mut *st };
	if st.mode != 32 || (st.cr0 & 1) == 0 || (st.rflags & (VM | TF)) != 0 || !board.rust_replace.enabled {
		return 0;
	}
	if board.win30_display_resize.is_active() || board.display_resize.has_active_traps() {
		return 0;
	}
	let cpu = unsafe { &mut *c.cpu };
	let saved_gpr = cpu.gpr;
	let saved_rip = cpu.rip;
	let saved_rflags = cpu.rflags;
	let saved_seg = cpu.seg;
	let saved_mode = cpu.mode;
	let saved_cpl = cpu.sys.cpl;
	let saved_cr0 = cpu.sys.cr0;
	let saved_cr2 = cpu.sys.cr2;
	let saved_cr3 = cpu.sys.cr3;

	let entry_rip = st.rip;
	let rf = st.flags();
	cpu.gpr = st.gpr;
	// LiveRustReplacer::callback subtracts 3 (the FE 38 C3 trap length) from cpu.rip.
	cpu.rip = entry_rip.wrapping_add(3);
	cpu.rflags = rf;
	cpu.mode = Mode::Bits32;
	cpu.sys.cpl = st.cpl as u8;
	cpu.sys.cr0 = st.cr0;
	cpu.sys.cr2 = st.cr2;
	cpu.sys.cr3 = st.cr3;
	for &s in &[vibe_cpu::CS, SS, crate::DS, crate::ES, crate::FS, crate::GS] {
		cpu.seg[s].selector = st.seg_sel[s];
		cpu.seg[s].base = st.seg_base[s];
	}

	let code_writes_before = board.hw.code_writes.len();
	if !board.rust_replace.callback(cpu, &mut board.hw) {
		cpu.gpr = saved_gpr;
		cpu.rip = saved_rip;
		cpu.rflags = saved_rflags;
		cpu.seg = saved_seg;
		cpu.mode = saved_mode;
		cpu.sys.cpl = saved_cpl;
		cpu.sys.cr0 = saved_cr0;
		cpu.sys.cr2 = saved_cr2;
		cpu.sys.cr3 = saved_cr3;
		return 0;
	}

	st.gpr[0] = cpu.gpr[0];
	st.gpr[2] = cpu.gpr[2];
	st.gpr[4] = cpu.gpr[4];
	st.rip = cpu.rip;
	st.rflags = rf;
	st.cr2 = cpu.sys.cr2;
	st.lazy.op = crate::lazy_op::NONE;
	refresh_irq_pending(board, st);
	if board.hw.code_writes.len() == code_writes_before && cpu.rip != entry_rip && st.irq_pending == 0 {
		1
	} else {
		// Declined trap (orig bytes restored), code write (SMC), or pending IRQ: exit Jit::run.
		2
	}
}

/// Dispatches win32k_hle `FE 38 C0` traps inside Jit::run so hot GDI/cursor calls avoid
/// BlockUnsupported exits back to the interpreter.
unsafe fn hle_guest_win32k(ctx: *mut c_void, st: *mut JitState) -> u32 {
	let c = unsafe { &*(ctx as *const Ctx) };
	let board = unsafe { &mut *c.board };
	let st = unsafe { &mut *st };
	if st.mode != 32
		|| st.cpl != 0
		|| (st.cr0 & 1) == 0
		|| (st.rflags & (VM | TF)) != 0
		|| !board.win32k.enabled
		|| board.win32k.diff
	{
		return 0;
	}
	if board.win30_display_resize.is_active() || board.display_resize.has_active_traps() {
		return 0;
	}
	let cpu = unsafe { &mut *c.cpu };
	if !cpu.seg[vibe_cpu::CS].big || !cpu.seg[SS].big {
		return 0;
	}
	let saved_gpr = cpu.gpr;
	let saved_rip = cpu.rip;
	let saved_rflags = cpu.rflags;
	let saved_seg = cpu.seg;
	let saved_mode = cpu.mode;
	let saved_cpl = cpu.sys.cpl;
	let saved_cr0 = cpu.sys.cr0;
	let saved_cr2 = cpu.sys.cr2;
	let saved_cr3 = cpu.sys.cr3;

	let entry_rip = st.rip;
	let rf = st.flags();
	cpu.gpr = st.gpr;
	// Win32kHle::callback subtracts 3 (the FE 38 C0 trap length) from cpu.rip.
	cpu.rip = entry_rip.wrapping_add(3);
	cpu.rflags = rf;
	cpu.mode = Mode::Bits32;
	cpu.sys.cpl = st.cpl as u8;
	cpu.sys.cr0 = st.cr0;
	cpu.sys.cr2 = st.cr2;
	cpu.sys.cr3 = st.cr3;
	for &s in &[vibe_cpu::CS, SS, crate::DS, crate::ES, crate::FS, crate::GS] {
		cpu.seg[s].selector = st.seg_sel[s];
		cpu.seg[s].base = st.seg_base[s];
	}

	let code_writes_before = board.hw.code_writes.len();
	let ring_before = board.win32k.ring.len();
	if !board.win32k.callback(cpu, &mut board.hw) {
		cpu.gpr = saved_gpr;
		cpu.rip = saved_rip;
		cpu.rflags = saved_rflags;
		cpu.seg = saved_seg;
		cpu.mode = saved_mode;
		cpu.sys.cpl = saved_cpl;
		cpu.sys.cr0 = saved_cr0;
		cpu.sys.cr2 = saved_cr2;
		cpu.sys.cr3 = saved_cr3;
		return 0;
	}

	// Win32kHle::callback and decline() only modify EAX, ECX, ESP, EBP, EIP, and CR2.
	st.gpr[0] = cpu.gpr[0];
	st.gpr[1] = cpu.gpr[1];
	st.gpr[4] = cpu.gpr[4];
	st.gpr[5] = cpu.gpr[5];
	st.rip = cpu.rip;
	st.rflags = rf;
	st.cr2 = cpu.sys.cr2;
	st.lazy.op = crate::lazy_op::NONE;
	refresh_irq_pending(board, st);
	if board.hw.code_writes.len() == code_writes_before
		&& board.win32k.ring.len() == ring_before
		&& cpu.rip != entry_rip
		&& st.irq_pending == 0
	{
		1
	} else {
		// Code write (SMC), queued keyboard doorbell, or pending IRQ: exit Jit::run cleanly.
		2
	}
}

fn xsave_gpr_idx(r: iced_x86::Register) -> Option<usize> {
	use iced_x86::Register::*;
	Some(match r {
		RAX | EAX => 0,
		RCX | ECX => 1,
		RDX | EDX => 2,
		RBX | EBX => 3,
		RSP | ESP => 4,
		RBP | EBP => 5,
		RSI | ESI => 6,
		RDI | EDI => 7,
		R8 | R8D => 8,
		R9 | R9D => 9,
		R10 | R10D => 10,
		R11 | R11D => 11,
		R12 | R12D => 12,
		R13 | R13D => 13,
		R14 | R14D => 14,
		R15 | R15D => 15,
		_ => return Option::None,
	})
}

fn xsave_mem_lin(ins: &iced_x86::Instruction, st: &JitState) -> Option<u64> {
	use iced_x86::Register;
	let is64 = st.mode == 64;
	let base_reg = ins.memory_base();
	let idx_reg = ins.memory_index();
	if base_reg == Register::RIP || base_reg == Register::EIP {
		return None;
	}
	let mut off = ins.memory_displacement64();
	if base_reg != Register::None {
		if (is64 && base_reg.size() != 8) || (!is64 && base_reg.size() != 4) {
			return None;
		}
		let v = st.gpr[xsave_gpr_idx(base_reg)?];
		off = off.wrapping_add(if base_reg.size() == 4 { v & 0xFFFF_FFFF } else { v });
	}
	if idx_reg != Register::None {
		if (is64 && idx_reg.size() != 8) || (!is64 && idx_reg.size() != 4) {
			return None;
		}
		let v = st.gpr[xsave_gpr_idx(idx_reg)?];
		let iv = if idx_reg.size() == 4 { v & 0xFFFF_FFFF } else { v };
		off = off.wrapping_add(iv.wrapping_mul(ins.memory_index_scale() as u64));
	}
	if is64 {
		let seg_base = match ins.segment_prefix() {
			Register::FS => st.seg_base[crate::FS],
			Register::GS => st.seg_base[crate::GS],
			Register::None | Register::DS | Register::SS | Register::ES | Register::CS => 0,
			_ => return None,
		};
		Some(seg_base.wrapping_add(off))
	} else {
		let seg = match ins.segment_prefix() {
			Register::None => {
				if matches!(base_reg, Register::ESP | Register::EBP) { SS } else { crate::DS }
			}
			Register::ES => crate::ES,
			Register::CS => vibe_cpu::CS,
			Register::SS => SS,
			Register::DS => crate::DS,
			Register::FS => crate::FS,
			Register::GS => crate::GS,
			_ => return None,
		};
		Some(st.seg_base[seg].wrapping_add(off & 0xFFFF_FFFF) & 0xFFFF_FFFF)
	}
}

unsafe fn xsave_read_bytes(c: &Ctx, board: &mut Board, lin: u64, out: &mut [u8]) -> bool {
	let mut pos = 0usize;
	while pos < out.len() {
		let cur = lin.wrapping_add(pos as u64);
		let Some((phys, _)) = (unsafe { xlate(c, cur, Access::Read) }) else {
			return false;
		};
		let chunk = (0x1000 - (cur & 0xFFF) as usize).min(out.len() - pos);
		board.read(phys, &mut out[pos..pos + chunk]);
		pos += chunk;
	}
	true
}

unsafe extern "C" fn hle_xsave(ctx: *mut c_void, st: *mut JitState) -> u32 {
	use iced_x86::{Decoder, DecoderOptions, Mnemonic, OpKind};
	const CR0_EM: u64 = 1 << 2;
	const CR0_TS: u64 = 1 << 3;
	const CR4_OSFXSR: u64 = 1 << 9;
	const CR4_OSXSAVE: u64 = 1 << 18;
	let c = unsafe { &*(ctx as *const Ctx) };
	let cpu = unsafe { &mut *c.cpu };
	let board = unsafe { &mut *c.board };
	let st = unsafe { &mut *st };
	if st.mode == 16
		|| (st.rflags & (VM | TF)) != 0
		|| (st.cr0 & (CR0_EM | CR0_TS)) != 0
		|| board.win30_display_resize.is_active()
		|| board.display_resize.has_active_traps()
	{
		return 0;
	}
	let entry_rip = st.rip;
	let code_lin = if st.mode == 64 {
		entry_rip
	} else {
		st.seg_base[vibe_cpu::CS].wrapping_add(entry_rip) & 0xFFFF_FFFF
	};
	let code_phys = unsafe { code_xlate(ctx, code_lin) };
	if code_phys == u64::MAX {
		return 0;
	}
	let mut code_buf = [0u8; 15];
	board.read(code_phys, &mut code_buf);
	let ins = Decoder::with_ip(st.mode, &code_buf, entry_rip, DecoderOptions::NONE).decode();
	if ins.is_invalid() || ins.op_count() != 1 || ins.op0_kind() != OpKind::Memory {
		return 0;
	}
	let m = ins.mnemonic();
	let is_supervisor = matches!(m, Mnemonic::Xsaves | Mnemonic::Xsaves64 | Mnemonic::Xrstors | Mnemonic::Xrstors64);
	let is_xsave = matches!(m, Mnemonic::Xsave | Mnemonic::Xsave64 | Mnemonic::Xsaveopt | Mnemonic::Xsaveopt64 | Mnemonic::Xsavec | Mnemonic::Xsavec64 | Mnemonic::Xsaves | Mnemonic::Xsaves64);
	let is_xrstor = matches!(m, Mnemonic::Xrstor | Mnemonic::Xrstor64 | Mnemonic::Xrstors | Mnemonic::Xrstors64);
	let is_fxsave = matches!(m, Mnemonic::Fxsave | Mnemonic::Fxsave64);
	let is_fxrstor = matches!(m, Mnemonic::Fxrstor | Mnemonic::Fxrstor64);
	if !is_xsave && !is_xrstor && !is_fxsave && !is_fxrstor {
		return 0;
	}
	if is_supervisor && st.cpl != 0 {
		return 0;
	}
	if (is_xsave || is_xrstor) && (st.cr4 & CR4_OSXSAVE) == 0 {
		return 0;
	}
	let Some(lin) = xsave_mem_lin(&ins, st) else {
		return 0;
	};
	let align = if is_xsave || is_xrstor { 63u64 } else { 15u64 };
	if (lin & align) != 0 {
		return 0;
	}
	let xss = if is_supervisor { cpu.sys.msrs.get(&0xDA0).copied().unwrap_or(0) } else { 0 };
	let rfbm = ((st.gpr[0] & 0xFFFF_FFFF) | ((st.gpr[2] & 0xFFFF_FFFF) << 32)) & (st.xcr0 | xss);
	let check_size = if is_xsave {
		if rfbm & 4 != 0 { 832u64 } else { 576u64 }
	} else if is_xrstor {
		576u64
	} else {
		512u64
	};
	let is_write = is_xsave || is_fxsave;

	let saved_gpr = cpu.gpr;
	let saved_rip = cpu.rip;
	let saved_rflags = cpu.rflags;
	let saved_seg = cpu.seg;
	let saved_attr = cpu.sys.seg_attr;
	let saved_mode = cpu.mode;
	let saved_cpl = cpu.sys.cpl;
	let saved_cr0 = cpu.sys.cr0;
	let saved_cr2 = cpu.sys.cr2;
	let saved_cr3 = cpu.sys.cr3;
	let saved_cr4 = cpu.sys.cr4;
	let saved_xcr0 = cpu.sys.xcr0;
	let saved_kernel_gs_base = cpu.sys.kernel_gs_base;
	let saved_inhibit = cpu.sys.inhibit;
	let saved_halted = cpu.sys.halted;
	let saved_icount = cpu.sys.icount;
	let saved_fpu = cpu.fpu.clone();

	cpu.sys.cpl = st.cpl as u8;
	cpu.sys.cr0 = st.cr0;
	cpu.sys.cr2 = st.cr2;
	cpu.sys.cr3 = st.cr3;
	cpu.sys.cr4 = st.cr4;
	cpu.sys.xcr0 = st.xcr0;

	let restore_sys = |cpu: &mut Cpu| {
		cpu.sys.cpl = saved_cpl;
		cpu.sys.cr0 = saved_cr0;
		cpu.sys.cr2 = saved_cr2;
		cpu.sys.cr3 = saved_cr3;
		cpu.sys.cr4 = saved_cr4;
		cpu.sys.xcr0 = saved_xcr0;
	};

	// Pre-validate every page so #PF/MMIO/SMC falls back to the interpreter with zero RAM touched.
	let acc = if is_write { Access::Write } else { Access::Read };
	let mut off = 0u64;
	while off < check_size {
		let cur = lin.wrapping_add(off);
		let chunk = (0x1000 - (cur & 0xFFF)).min(check_size - off);
		let Some((phys, _)) = (unsafe { xlate(c, cur, acc) }) else {
			restore_sys(cpu);
			return 0;
		};
		if is_write {
			if !direct_write(board, phys, chunk as usize) {
				restore_sys(cpu);
				return 0;
			}
			if let Some(m) = c.code_map.get(&(phys & !0xFFF))
				&& overlaps(m, (phys & 0xFFF) as usize, chunk as usize)
			{
				restore_sys(cpu);
				return 0;
			}
		}
		off += chunk;
	}

	// Pre-validate XSAVE header / MXCSR so #GP(0) and compact XRSTOR fall back cleanly.
	if is_xrstor {
		let mut hdr = [0u8; 64];
		if !unsafe { xsave_read_bytes(c, board, lin.wrapping_add(512), &mut hdr) } {
			restore_sys(cpu);
			return 0;
		}
		let bv = u64::from_le_bytes(hdr[0..8].try_into().unwrap());
		let comp = u64::from_le_bytes(hdr[8..16].try_into().unwrap());
		let compact = (comp >> 63) != 0;
		let bad = if compact {
			hdr[16..64].iter().any(|&v| v != 0)
				|| (bv & !comp & !(1 << 63)) != 0
				|| (comp & !(1 << 63) & !(st.xcr0 | xss)) != 0
		} else {
			is_supervisor || comp != 0 || hdr[16..24].iter().any(|&v| v != 0) || (bv & !st.xcr0) != 0
		};
		if bad {
			restore_sys(cpu);
			return 0;
		}
		let load_mx = if compact { (rfbm & 2) != 0 && (bv & 2) != 0 } else { (rfbm & 6) != 0 };
		if load_mx {
			let mut mxb = [0u8; 4];
			if !unsafe { xsave_read_bytes(c, board, lin.wrapping_add(24), &mut mxb) } {
				restore_sys(cpu);
				return 0;
			}
			if (u32::from_le_bytes(mxb) & !st.mxcsr_mask) != 0 {
				restore_sys(cpu);
				return 0;
			}
		}
		if (rfbm & 4) != 0 && (bv & 4) != 0 && (!compact || (comp & 4) != 0) {
			let mut hi_off = 576u64;
			while hi_off < 832 {
				let cur = lin.wrapping_add(hi_off);
				let chunk = (0x1000 - (cur & 0xFFF)).min(832 - hi_off);
				if unsafe { xlate(c, cur, Access::Read) }.is_none() {
					restore_sys(cpu);
					return 0;
				}
				hi_off += chunk;
			}
		}
	} else if is_fxrstor && (st.cr4 & CR4_OSFXSR) != 0 {
		let mut mxb = [0u8; 4];
		if !unsafe { xsave_read_bytes(c, board, lin.wrapping_add(24), &mut mxb) } {
			restore_sys(cpu);
			return 0;
		}
		if (u32::from_le_bytes(mxb) & !st.mxcsr_mask) != 0 {
			restore_sys(cpu);
			return 0;
		}
	}

	cpu.gpr = st.gpr;
	cpu.rip = entry_rip;
	cpu.rflags = st.flags();
	cpu.sys.inhibit = st.inhibit != 0;
	if st.mode != 64 {
		for &s in &[vibe_cpu::CS, SS, crate::DS, crate::ES, crate::FS, crate::GS] {
			cpu.seg[s].selector = st.seg_sel[s];
			cpu.seg[s].base = st.seg_base[s];
		}
	} else {
		cpu.seg[vibe_cpu::CS].selector = st.seg_sel[vibe_cpu::CS];
		cpu.seg[SS].selector = st.seg_sel[SS];
		cpu.seg[vibe_cpu::FS].base = st.seg_base[vibe_cpu::FS];
		cpu.seg[vibe_cpu::GS].base = st.seg_base[vibe_cpu::GS];
		cpu.sys.kernel_gs_base = st.kernel_gs_base;
	}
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

	let code_writes_before = board.hw.code_writes.len();
	let step_res = cpu.step(board);
	if step_res.is_err() {
		cpu.gpr = saved_gpr;
		cpu.rip = saved_rip;
		cpu.rflags = saved_rflags;
		cpu.seg = saved_seg;
		cpu.sys.seg_attr = saved_attr;
		cpu.mode = saved_mode;
		cpu.sys.cpl = saved_cpl;
		cpu.sys.cr0 = saved_cr0;
		cpu.sys.cr2 = saved_cr2;
		cpu.sys.cr3 = saved_cr3;
		cpu.sys.cr4 = saved_cr4;
		cpu.sys.xcr0 = saved_xcr0;
		cpu.sys.kernel_gs_base = saved_kernel_gs_base;
		cpu.sys.inhibit = saved_inhibit;
		cpu.sys.halted = saved_halted;
		cpu.sys.icount = saved_icount;
		cpu.fpu = saved_fpu;
		return 0;
	}

	let expected_ip = entry_rip.wrapping_add(ins.len() as u64);
	// Write back FPU metadata so subsequent JIT x87/MMX/MXCSR ops see the updated state.
	st.mxcsr = cpu.fpu.mxcsr;
	st.fpu_tag = cpu.fpu.tag;
	st.fpu_sw = cpu.fpu.sw;
	st.fpu_cw = cpu.fpu.cw;
	st.fpu_top = cpu.fpu.top;
	for r in 0..8 {
		st.mmx[r] = cpu.fpu.st[r].m;
		st.fpu_se[r] = cpu.fpu.st[r].se;
	}
	st.fpu_loaded = 0;
	st.ymm_zero_mask = 0;
	st.x87_dirty = 0;
	st.mmx_dirty = 0;
	st.mmx_written = 0;
	cpu.sys.icount = saved_icount;

	if cpu.rip == expected_ip
		&& cpu.sys.cpl == saved_cpl
		&& cpu.sys.cr0 == st.cr0
		&& cpu.sys.cr3 == st.cr3
		&& cpu.mode == saved_mode
		&& board.hw.code_writes.len() == code_writes_before
	{
		st.rip = cpu.rip;
		return 1;
	}
	// Unexpected exception frame or SMC already committed; sync and exit Jit::run cleanly.
	st.gpr = cpu.gpr;
	st.rip = cpu.rip;
	st.rflags = cpu.rflags;
	st.lazy.op = crate::lazy_op::NONE;
	st.cr0 = cpu.sys.cr0;
	st.cr2 = cpu.sys.cr2;
	st.cr3 = cpu.sys.cr3;
	st.kernel_gs_base = cpu.sys.kernel_gs_base;
	st.cpl = cpu.sys.cpl as u32;
	st.ss_big = cpu.seg[SS].big as u32;
	st.inhibit = cpu.sys.inhibit as u32;
	let pmode = st.mode != 64 && cpu.sys.protected() && (cpu.rflags & vibe_cpu::system::FLAG_VM) == 0;
	for &s in &[vibe_cpu::CS, SS, crate::DS, crate::ES, crate::FS, crate::GS] {
		let (min, limit) = seg_bounds(&cpu.seg[s], cpu.sys.seg_attr[s], pmode);
		st.seg_sel[s] = cpu.seg[s].selector;
		st.seg_base[s] = cpu.seg[s].base;
		st.seg_min[s] = min;
		st.seg_limit[s] = limit;
	}
	refresh_irq_pending(board, st);
	2
}

/// 32-bit CPL0 forward `REP INSW` / `REP OUTSW` fast path for IDE (`0x0170`, `0x01F0`)
/// and NE2000 PCI BAR0 (`0xC110`) 16-bit data ports. Commits completed words before bailing
/// so page faults, MMIO pages, and SMC-watched code pages fall back cleanly.
unsafe extern "C" fn hle_rep_iow(ctx: *mut c_void, st: *mut JitState, is_out: bool) -> u32 {
	const RCX: usize = 1;
	const RDX: usize = 2;
	const RSI: usize = 6;
	const RDI: usize = 7;
	const FLAG_DF: u64 = 0x400;
	let c = unsafe { &*(ctx as *const Ctx) };
	let st = unsafe { &mut *st };
	if st.mode != 32
		|| st.cpl != 0
		|| (st.cr0 & 1) == 0
		|| (st.rflags & (VM | TF | FLAG_DF)) != 0
	{
		return 0;
	}
	let seg = if is_out { vibe_cpu::DS } else { vibe_cpu::ES };
	if st.seg_base[seg] != 0 {
		return 0;
	}
	let port = (st.gpr[RDX] & 0xFFFF) as u16;
	if !matches!(port, 0x0170 | 0x01F0 | 0xC110) {
		return 0;
	}
	let count = (st.gpr[RCX] & 0xFFFF_FFFF) as usize;
	if count == 0 {
		return 1;
	}
	let ptr_reg = if is_out { RSI } else { RDI };
	let mut lin = st.gpr[ptr_reg] & 0xFFFF_FFFF;
	let cpu = unsafe { &mut *c.cpu };
	let board = unsafe { &mut *c.board };
	let paging = (st.cr0 & 0x8000_0000) != 0;
	let prev_cr3 = cpu.sys.cr3;
	let prev_cr2 = cpu.sys.cr2;
	if paging {
		cpu.sys.cr3 = st.cr3;
	}
	let limit = count.min(4096);
	let mut done = 0usize;
	let access = if is_out { Access::Read } else { Access::Write };
	while done < limit {
		if (lin & 0xFFF) > 0xFFE {
			break;
		}
		let p = if !paging {
			lin
		} else {
			match cpu.sys.translate(board, lin, access, 0) {
				Ok(pa) => pa,
				Err(_) => break,
			}
		};
		if is_out {
			let mut b = [0u8; 2];
			board.read(p, &mut b);
			board.hw.io_write(port, 2, u16::from_le_bytes(b) as u32);
		} else {
			if !direct_write(board, p, 2) {
				break;
			}
			if let Some(m) = c.code_map.get(&(p & !0xFFF))
				&& overlaps(m, (p & 0xFFF) as usize, 2)
			{
				break;
			}
			let w = (board.hw.io_read(port, 2) & 0xFFFF) as u16;
			board.write(p, &w.to_le_bytes());
		}
		lin = lin.wrapping_add(2) & 0xFFFF_FFFF;
		done += 1;
	}
	cpu.sys.cr3 = prev_cr3;
	cpu.sys.cr2 = prev_cr2;
	if done > 0 {
		st.gpr[ptr_reg] = lin;
		st.gpr[RCX] = (count - done) as u64;
		refresh_irq_pending(board, st);
	}
	(done == count) as u32
}

unsafe extern "C" fn hle_mov_dr(ctx: *mut c_void, st: *mut JitState) -> u32 {
	let c = unsafe { &mut *(ctx as *mut Ctx) };
	let cpu = unsafe { &mut *c.cpu };
	let st = unsafe { &mut *st };
	if !matches!(st.mode, 32 | 64) || ((st.cr0 & CR0_PE) != 0 && st.cpl != 0) || (st.rflags & VM) != 0 {
		return 0;
	}
	let meta = st.scratch[1];
	let idx = (meta & 0x7) as usize;
	let is_write = (meta & 0x10) != 0;
	if is_write {
		let val = if st.mode == 64 { st.scratch[0] } else { st.scratch[0] as u32 as u64 };
		cpu.sys.dr[idx] = val;
		if idx == 7 && (val & 0xFF) != 0 {
			return 2;
		}
	} else {
		st.scratch[0] = if st.mode == 64 { cpu.sys.dr[idx] } else { cpu.sys.dr[idx] as u32 as u64 };
	}
	1
}

unsafe extern "C" fn hle_desc_query(ctx: *mut c_void, st: *mut JitState, is_lar: bool) -> u32 {
	let c = unsafe { &mut *(ctx as *mut Ctx) };
	let cpu = unsafe { &mut *c.cpu };
	let board = unsafe { &mut *c.board };
	let st = unsafe { &mut *st };
	if (st.cr0 & 1) == 0 || (st.rflags & VM) != 0 {
		return 0;
	}
	let sel = st.scratch[0] as u16;
	if sel & !3 == 0 {
		return 0;
	}
	let idx = (sel & !7) as u64;
	let t = if sel & 4 != 0 { cpu.sys.ldtr } else { cpu.sys.gdtr };
	if idx + 7 > t.limit as u64 {
		return 0;
	}
	let mut addr = t.base.wrapping_add(idx);
	if st.mode != 64 {
		addr &= 0xFFFF_FFFF;
	}
	let mut raw = [0u8; 8];
	let paging = (st.cr0 & 0x8000_0000) != 0;
	let ok_read = if !paging {
		board.read(addr, &mut raw)
	} else {
		let prev_cr3 = cpu.sys.cr3;
		cpu.sys.cr3 = st.cr3;
		let first = (0x1000 - (addr & 0xFFF) as usize).min(8);
		let ok = if let Ok(p0) = cpu.sys.translate(board, addr, Access::Read, 0) {
			if first < 8 {
				let mut addr1 = addr.wrapping_add(first as u64);
				if st.mode != 64 {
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
		};
		cpu.sys.cr3 = prev_cr3;
		ok
	};
	if !ok_read {
		return 0;
	}
	let d = vibe_cpu::system::Descriptor::parse(u64::from_le_bytes(raw));
	let cpl = st.cpl as u8;
	let rpl = (sel & 3) as u8;
	let priv_ok = (d.is_code() && d.conforming()) || rpl.max(cpl) <= d.dpl();
	let type_ok = if is_lar {
		d.is_segment() || matches!(d.typ(), 1 | 2 | 3 | 4 | 5 | 9 | 0xB | 0xC)
	} else {
		d.is_segment() || matches!(d.typ(), 1 | 2 | 3 | 9 | 0xB)
	};
	if priv_ok && type_ok {
		// Preserve bits 16..19 (limit_hi) alongside access/AVL/D/G for Win9x KRNL386.EXE.
		st.scratch[0] = if is_lar { (d.raw >> 32) & 0x00FF_FF00 } else { d.limit as u64 };
		1
	} else {
		0
	}
}

unsafe extern "C" fn hle_cpuid(ctx: *mut c_void, st: *mut JitState) -> u32 {
	let c = unsafe { &*(ctx as *const Ctx) };
	let cpu = unsafe { &mut *c.cpu };
	let board = unsafe { &mut *c.board };
	let st = unsafe { &mut *st };
	let prev_cr4 = cpu.sys.cr4;
	let prev_xcr0 = cpu.sys.xcr0;
	cpu.sys.cr4 = st.cr4;
	cpu.sys.xcr0 = st.xcr0;
	const RAX: usize = 0;
	const RCX: usize = 1;
	const RDX: usize = 2;
	const RBX: usize = 3;
	let leaf = st.gpr[RAX] as u32;
	let sub = st.gpr[RCX] as u32;
	let [a, b, ecx, d] = if (0x4000_0000..=0x4000_00FF).contains(&leaf) {
		board.cpuid(leaf, sub).unwrap_or_else(|| vibe_cpu::cpuid::query(cpu, leaf, sub))
	} else {
		vibe_cpu::cpuid::query(cpu, leaf, sub)
	};
	cpu.sys.cr4 = prev_cr4;
	cpu.sys.xcr0 = prev_xcr0;
	st.gpr[RAX] = a as u64;
	st.gpr[RBX] = b as u64;
	st.gpr[RCX] = ecx as u64;
	st.gpr[RDX] = d as u64;
	1
}

unsafe extern "C" fn hle_io_iopb(ctx: *mut c_void, st: *mut JitState) -> u32 {
	let (raw, cr0, cr3, mode) = {
		let st_ref = unsafe { &*st };
		(st_ref.scratch[0], st_ref.cr0, st_ref.cr3, st_ref.mode)
	};
	if (cr0 & CR0_PE) == 0 {
		return 0;
	}
	// scratch[0] layout: port[0..16] | size[16..20] | is_in[24] | val[32..64].
	let port = raw as u16;
	let size = ((raw >> 16) & 0xF) as u8;
	let is_in = (raw & (1u64 << 24)) != 0;
	let val = (raw >> 32) as u32;
	if !matches!(size, 1 | 2 | 4) {
		return 0;
	}
	// Match vibe-cpu check_io(): TSS IOPB applies to CPL > IOPL and V86 (even when IOPL == 3).
	// Caller IR in compile.rs guarantees TF == 0 before invoking CB_IO_IOPB.
	let ok_iopb = {
		let c = unsafe { &*(ctx as *const Ctx) };
		let cpu = unsafe { &mut *c.cpu };
		let board = unsafe { &mut *c.board };
		let tr = cpu.sys.tr;
		if (tr.attr & 8) == 0 || tr.limit < 0x67 {
			false
		} else {
			let paging = (cr0 & CR0_PG) != 0;
			let prev_cr3 = cpu.sys.cr3;
			if paging {
				cpu.sys.cr3 = cr3;
			}
			let read_u16 = |cpu: &mut Cpu, board: &mut Board, mut addr: u64| -> Option<u16> {
				if mode != 64 {
					addr &= 0xFFFF_FFFF;
				}
				let mut buf = [0u8; 2];
				if !paging {
					return if board.read(addr, &mut buf) { Some(u16::from_le_bytes(buf)) } else { None };
				}
				let first = (0x1000 - (addr & 0xFFF) as usize).min(2);
				let p0 = cpu.sys.translate(board, addr, Access::Read, 0).ok()?;
				if first < 2 {
					let mut addr1 = addr.wrapping_add(1);
					if mode != 64 {
						addr1 &= 0xFFFF_FFFF;
					}
					let p1 = cpu.sys.translate(board, addr1, Access::Read, 0).ok()?;
					board.read(p0, &mut buf[..1]);
					board.read(p1, &mut buf[1..]);
				} else {
					board.read(p0, &mut buf);
				}
				Some(u16::from_le_bytes(buf))
			};
			let allowed = match read_u16(cpu, board, tr.base.wrapping_add(0x66)) {
				Some(iopb) => {
					let first = (iopb as u64) + (port as u64 >> 3);
					if first + 1 > tr.limit as u64 {
						false
					} else {
						match read_u16(cpu, board, tr.base.wrapping_add(first)) {
							Some(bits) => (bits & (((1u16 << size) - 1) << (port & 7))) == 0,
							None => false,
						}
					}
				}
				None => false,
			};
			if paging {
				cpu.sys.cr3 = prev_cr3;
			}
			allowed
		}
	};
	if !ok_iopb {
		return 0;
	}
	// Re-read ctx cleanly after ending borrows above before calling out/in callbacks.
	if is_in {
		if size == 1 {
			let r = unsafe { in8_cb(ctx, port) };
			if (r & 0x100) != 0 {
				unsafe { (*st).scratch[0] = (r & 0xFF) as u64 };
				1
			} else {
				0
			}
		} else {
			let r = unsafe { in_n_cb(ctx, port, size) };
			if (r >> 32) != 0 {
				unsafe { (*st).scratch[0] = r & 0xFFFF_FFFF };
				1
			} else {
				0
			}
		}
	} else if size == 1 {
		unsafe { out8_cb(ctx, port, val as u8) }
	} else {
		unsafe { out_n_cb(ctx, port, size, val) }
	}
}

unsafe extern "C" fn hle_cb(ctx: *mut c_void, st: *mut JitState, id: u8) -> u32 {
	const CB_INT08: u8 = 0x08;
	const CB_INT16: u8 = 0x16;
	const CB_INT1A: u8 = 0x1A;
	const CB_INT1C: u8 = 0x1C;
	const CB_INT28: u8 = 0x28;
	const CB_DEFAULT_IRET: u8 = 0x3F;
	const CB_INT2F: u8 = 0x43;
	const CB_FAR_PM: u8 = 0xFC;
	const CB_IRET_PM: u8 = 0xFD;
	const CB_GUEST_HLE: u8 = 0xC0;
	const CB_RUST_REPLACE: u8 = 0xC3;
	const CB_IO_IOPB: u8 = 0xEA;
	const CB_MOV_DR: u8 = 0xEB;
	const CB_LAR: u8 = 0xEC;
	const CB_REP_OUTSW: u8 = 0xED;
	const CB_REP_INSW: u8 = 0xEE;
	const CB_FLUSH_TLB_ALL: u8 = 0xEF;
	const CB_LTR: u8 = 0xF0;
	const CB_LSL: u8 = 0xF1;
	const CB_FNINIT: u8 = 0xF2;
	const CB_SWAP_CR3: u8 = 0xF3;
	const CB_XSAVE: u8 = 0xF4;
	const CB_LLDT_NULL: u8 = 0xF5;
	const CB_CPUID: u8 = 0xF6;
	const CB_SWAP_CPL64: u8 = 0xF7;
	const CB_SYSENTER_PM: u8 = 0xF8;
	const CB_SYSEXIT_PM: u8 = 0xF9;
	const CB_INVLPG_PM: u8 = 0xFA;
	const CB_STI_HLT_PM: u8 = 0xFB;
	const CB_INT_PM: u8 = 0xFE;
	if matches!(id, CB_REP_INSW | CB_REP_OUTSW) {
		return unsafe { hle_rep_iow(ctx, st, id == CB_REP_OUTSW) };
	}
	if id == CB_FLUSH_TLB_ALL {
		let c = unsafe { &mut *(ctx as *mut Ctx) };
		let st = unsafe { &mut *st };
		if !matches!(st.mode, 32 | 64)
			|| st.cpl != 0
			|| (st.cr0 & (CR0_PE | CR0_PG)) != (CR0_PE | CR0_PG)
			|| (st.rflags & (VM | TF)) != 0
			|| st.cr3_dirty != 0
			|| c.active_slot_ptr.is_null()
		{
			return 0;
		}
		let board = unsafe { &*c.board };
		if board.display_resize.has_active_traps() || board.win30_display_resize.is_active() {
			return 0;
		}
		let cur_ptr = c.active_slot_ptr;
		let cur_idx = c.active_slot_idx;
		let cur = unsafe { &mut *cur_ptr };
		if !cur.valid || cur.dirty || cur.jmp_gen == 0 {
			return 0;
		}
		// Scan all slots in slots_base so any CPL/CR3 slot adopted mid-slice loses stale PTE.G entries.
		let apic_id = unsafe { (*c.cpu).sys.apic_id as usize };
		if !c.slots_base.is_null() {
			for idx in 0..c.slots_len {
				let sp = unsafe { c.slots_base.add(idx) };
				if idx == cur_idx || sp == cur_ptr {
					continue;
				}
				let s = unsafe { &mut *sp };
				if s.valid && (apic_id >= VCPU_TRACK || (s.vcpu_mask & (1u64 << apic_id)) != 0) {
					s.dirty = true;
				}
			}
		} else {
			for s_idx in 0..c.vcpu_slot_len {
				let sp = c.vcpu_slots[s_idx];
				let idx = c.vcpu_slot_idxs[s_idx];
				if sp.is_null() || idx == cur_idx || sp == cur_ptr {
					continue;
				}
				unsafe { (*sp).dirty = true };
			}
		}
		// Also mark any armed cross-vCPU cpl_slots peer dirty, and keep c.cpl_slots armed:
		// swap_active_and_cpl_slot full-flushes next.dirty on swap-in.
		for cpl_i in 0..4 {
			let sp = c.cpl_slots[cpl_i];
			if !sp.is_null() && sp != cur_ptr && c.cpl_slot_idxs[cpl_i] != cur_idx {
				unsafe { (*sp).dirty = true };
			}
		}
		flush_slot_all_ctx(c, cur);
		c.flush_all_vcpu_slots = true;
		unsafe { (*c.cpu).sys.flush_tlb() };
		st.jmp_gen = cur.jmp_gen;
		st.ras[0].slot = 0;
		st.ras_top = 0;
		return 1;
	}
	if id == CB_XSAVE {
		return unsafe { hle_xsave(ctx, st) };
	}
	if id == CB_LTR {
		let c = unsafe { &*(ctx as *const Ctx) };
		let cpu = unsafe { &mut *c.cpu };
		let board = unsafe { &mut *c.board };
		let st = unsafe { &mut *st };
		let sel = st.scratch[0] as u16;
		if st.mode != 32 || (st.cr0 & 1) == 0 || (st.rflags & VM) != 0 || st.cpl != 0 || (sel & !3) == 0 || (sel & 4) != 0 {
			return 0;
		}
		let idx = (sel & !7) as u64;
		if idx + 7 > cpu.sys.gdtr.limit as u64 {
			return 0;
		}
		let addr = cpu.sys.gdtr.base.wrapping_add(idx) & 0xFFFF_FFFF;
		let mut raw = [0u8; 8];
		let paging = (st.cr0 & 0x8000_0000) != 0;
		let prev_cr3 = cpu.sys.cr3;
		if paging {
			cpu.sys.cr3 = st.cr3;
		}
		let ok_read = if !paging {
			board.read(addr, &mut raw)
		} else {
			let first = (0x1000 - (addr & 0xFFF) as usize).min(8);
			if let Ok(p0) = cpu.sys.translate(board, addr, Access::Read, 0) {
				if first < 8 {
					let addr1 = addr.wrapping_add(first as u64) & 0xFFFF_FFFF;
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
			cpu.sys.cr3 = prev_cr3;
			return 0;
		}
		let d = vibe_cpu::system::Descriptor::parse(u64::from_le_bytes(raw));
		if d.is_segment() || !matches!(d.typ(), 1 | 9) || !d.present() {
			cpu.sys.cr3 = prev_cr3;
			return 0;
		}
		let addr5 = addr.wrapping_add(5) & 0xFFFF_FFFF;
		let ok_write = if !paging {
			board.write(addr5, &[(d.attr as u8) | 2]);
			true
		} else if let Ok(p5) = cpu.sys.translate(board, addr5, Access::Write, 0) {
			board.write(p5, &[(d.attr as u8) | 2]);
			true
		} else {
			false
		};
		cpu.sys.cr3 = prev_cr3;
		if !ok_write {
			return 0;
		}
		cpu.sys.tr = vibe_cpu::system::SysSeg { selector: sel, base: d.base, limit: d.limit, attr: d.attr | 2 };
		return 1;
	}
	if id == CB_LLDT_NULL {
		let c = unsafe { &*(ctx as *const Ctx) };
		let cpu = unsafe { &mut *c.cpu };
		let st = unsafe { &mut *st };
		let sel = st.scratch[0] as u16;
		if (st.cr0 & 1) == 0 || st.cpl != 0 || (sel & !3) != 0 {
			return 0;
		}
		cpu.sys.ldtr = vibe_cpu::system::SysSeg { selector: sel, ..Default::default() };
		return 1;
	}
	if id == CB_CPUID {
		return unsafe { hle_cpuid(ctx, st) };
	}
	if id == CB_LSL {
		return unsafe { hle_desc_query(ctx, st, false) };
	}
	if id == CB_IO_IOPB {
		return unsafe { hle_io_iopb(ctx, st) };
	}
	if id == CB_MOV_DR {
		return unsafe { hle_mov_dr(ctx, st) };
	}
	if id == CB_LAR {
		return unsafe { hle_desc_query(ctx, st, true) };
	}
	if id == CB_FNINIT {
		let c = unsafe { &*(ctx as *const Ctx) };
		let fpu = unsafe { &mut (*c.cpu).fpu };
		fpu.fip = 0;
		fpu.fcs = 0;
		fpu.fdp = 0;
		fpu.fds = 0;
		fpu.fop = 0;
		return 1;
	}
	if id == CB_SWAP_CR3 {
		return unsafe { hle_swap_cr3(ctx, st) };
	}
	if id == CB_SWAP_CPL64 {
		return unsafe { hle_swap_cpl64(ctx, st) };
	}
	if id == CB_GUEST_HLE {
		return unsafe { hle_guest_win32k(ctx, st) };
	}
	if id == CB_RUST_REPLACE {
		return unsafe { hle_rust_replace(ctx, st) };
	}
	if matches!(id, CB_SYSENTER_PM | CB_SYSEXIT_PM | CB_FAR_PM | CB_IRET_PM | CB_INT_PM) {
		return unsafe { hle_pm_step(ctx, st, id) };
	}
	const BDA_KBD_HEAD: usize = 0x041A;
	const BDA_KBD_TAIL: usize = 0x041C;
	const BDA_TIMER_TICKS: usize = 0x046C;
	const BDA_TIMER_MIDNIGHT: usize = 0x0470;
	const TIMER_WRAP: u32 = 0x18_00B0;
	const FLAG_ZF: u64 = 0x40;
	const FLAG_IF: u64 = 0x200;
	const FLAG_AC: u64 = 0x4_0000;

	let c = unsafe { &*(ctx as *const Ctx) };
	let board = unsafe { &mut *c.board };
	let st = unsafe { &mut *st };
	if st.cpl != 0 || (st.rflags & VM) != 0 {
		return 0;
	}
	// Keep timer and idle callbacks fast even while a Win3.0 display resize is active.
	if board.win30_display_resize.is_active() && !matches!(id, CB_INT08 | CB_INT1A | CB_INT1C | CB_INT28 | CB_DEFAULT_IRET | CB_INT2F | CB_STI_HLT_PM) {
		return 0;
	}
	match id {
		CB_STI_HLT_PM => {
			let cpu = unsafe { &mut *c.cpu };
			st.inhibit = 0;
			cpu.sys.inhibit = false;
			cpu.sys.halted = true;
			2
		}
		CB_INVLPG_PM => {
			if !matches!(st.mode, 32 | 64) || (st.cr0 & 1) == 0 {
				return 0;
			}
			let lin = if st.mode == 64 {
				st.rip
			} else {
				st.seg_base[vibe_cpu::CS].wrapping_add(st.rip) & 0xFFFF_FFFF
			};
			let phys = unsafe { code_xlate(ctx, lin) };
			if phys == u64::MAX {
				return 0;
			}
			let mut buf = [0u8; 15];
			board.read(phys, &mut buf);
			let ins = iced_x86::Decoder::with_ip(st.mode, &buf, st.rip, iced_x86::DecoderOptions::NONE).decode();
			if ins.mnemonic() != iced_x86::Mnemonic::Invlpg || ins.op_count() < 1 || ins.op0_kind() != iced_x86::OpKind::Memory {
				return 0;
			}
			let cpu = unsafe { &mut *c.cpu };
			cpu.gpr = st.gpr;
			cpu.rip = st.rip;
			for i in 0..6 {
				cpu.seg[i].base = st.seg_base[i];
			}
			let Some(va) = JitExecutor::eval_invlpg_va(cpu, &ins) else {
				return 0;
			};
			cpu.sys.flush_page(va);
			if c.invlpg_all_covered {
				let lp = va & !0xFFF;
				let cslot = (((lp >> 12) as usize) ^ ((lp >> 20) as usize)) & CODE_PAGE_CACHE_MASK;
				let idx = ((va >> 12) & TLB_MASK) as usize;
				let mut any_code_hit = unsafe {
					(*c.code_page_cache.add(cslot)).0 == lp
						|| JitExecutor::exec_va_may_hit(
							&*(c.exec_va_bloom as *const [u64; EXEC_VA_BLOOM_WORDS]),
							lp,
						)
				};
				if !any_code_hit {
					for i in 0..LARGE_TLB_SIZE {
						let e = unsafe { *c.large_tlb.add(i) };
						if e.vbase != u64::MAX && (va & !e.mask) == e.vbase {
							any_code_hit = true;
							break;
						}
					}
				}
				if !any_code_hit {
					for s_idx in 0..c.vcpu_slot_len {
						let sp = c.vcpu_slots[s_idx];
						if sp.is_null() || c.vcpu_slot_idxs[s_idx] == c.active_slot_idx {
							continue;
						}
						let s = unsafe { &*sp };
						if s.code_page_cache[cslot].0 == lp
							|| JitExecutor::exec_va_may_hit(&s.exec_va_bloom, lp)
							|| s.large_tlb.iter().any(|e| e.vbase != u64::MAX && (va & !e.mask) == e.vbase)
						{
							any_code_hit = true;
							break;
						}
					}
				}
				if !any_code_hit {
					unsafe {
						(*c.tlb_r.add(idx)).tag = u64::MAX;
						(*c.tlb_w.add(idx)).tag = u64::MAX;
						*c.tlb_r_global.add(idx >> 6) &= !(1u64 << (idx & 63));
						*c.tlb_w_global.add(idx >> 6) &= !(1u64 << (idx & 63));
						if !c.exec_code_page_cache.is_null() && (*c.exec_code_page_cache.add(cslot)).0 == lp {
							(*c.exec_code_page_cache.add(cslot)).0 = u64::MAX;
						}
						for s_idx in 0..c.vcpu_slot_len {
							let sp = c.vcpu_slots[s_idx];
							if sp.is_null() || c.vcpu_slot_idxs[s_idx] == c.active_slot_idx {
								continue;
							}
							let s = &mut *sp;
							s.tlb_r[idx].tag = u64::MAX;
							s.tlb_w[idx].tag = u64::MAX;
							JitExecutor::clear_global_bit(&mut s.tlb_r_global, idx);
							JitExecutor::clear_global_bit(&mut s.tlb_w_global, idx);
						}
					}
					return 1;
				}
			}
			unsafe { (*(ctx as *mut Ctx)).invlpg_pending_va = Some(va) };
			2
		}
		CB_INT1C => 1,
		CB_DEFAULT_IRET => {
			if st.mode == 16 && (st.cr0 & 1) == 0 {
				1
			} else {
				0
			}
		}
		CB_INT2F => {
			if st.mode == 16 && (st.cr0 & 1) == 0 {
				let ax = (st.gpr[0] & 0xFFFF) as u16;
				if matches!(ax, 0x4300 | 0x4310 | 0x1687) {
					return 0;
				}
				if matches!(ax, 0x1600 | 0x1680) {
					st.gpr[0] &= !0xFF;
				}
				return 1;
			}
			0
		}
		CB_INT08 => {
			if st.mem_base.is_null() || (st.cr0 & (1 << 31)) != 0 || BDA_TIMER_MIDNIGHT + 1 > st.mem_size as usize {
				return 0;
			}
			let ptr = unsafe { st.mem_base.add(BDA_TIMER_TICKS) };
			let mut t = u32::from_le_bytes(unsafe { std::ptr::read_unaligned(ptr as *const [u8; 4]) }).wrapping_add(1);
			if t >= TIMER_WRAP {
				t = 0;
				unsafe { *st.mem_base.add(BDA_TIMER_MIDNIGHT) = 1 };
			}
			unsafe { std::ptr::write_unaligned(ptr as *mut [u8; 4], t.to_le_bytes()) };
			1
		}
		CB_INT1A => {
			// Fast-path real-mode INT 1Ah AH=0x00 (read BDA 18.2 Hz tick count) to eliminate
			// bootmgr polling TrampCode3 exits at F000:10D0.
			if st.mode != 16 || (st.cr0 & 1) != 0 {
				return 0;
			}
			let ah = ((st.gpr[0] >> 8) & 0xFF) as u8;
			if ah != 0x00 {
				return 0;
			}
			if st.mem_base.is_null() || (st.cr0 & (1 << 31)) != 0 || BDA_TIMER_MIDNIGHT + 1 > st.mem_size as usize {
				return 0;
			}
			let t = u32::from_le_bytes(unsafe {
				std::ptr::read_unaligned(st.mem_base.add(BDA_TIMER_TICKS) as *const [u8; 4])
			});
			let midnight = unsafe {
				let p = st.mem_base.add(BDA_TIMER_MIDNIGHT);
				let v = *p;
				*p = 0;
				v
			};
			st.gpr[1] = (st.gpr[1] & !0xFFFF) | ((t >> 16) as u64);
			st.gpr[2] = (st.gpr[2] & !0xFFFF) | ((t & 0xFFFF) as u64);
			st.gpr[0] = (st.gpr[0] & !0xFF) | (midnight as u64);
			1
		}
		CB_INT16 => {
			if st.mode != 16 || (st.cr0 & 1) != 0 {
				return 0;
			}
			let ah = ((st.gpr[0] >> 8) & 0xFF) as u8;
			if ah != 0x01 && ah != 0x11 {
				return 0;
			}
			if st.mem_base.is_null() || (st.cr0 & (1 << 31)) != 0 {
				return 0;
			}
			let mem_size = st.mem_size as usize;
			if BDA_KBD_TAIL + 2 > mem_size {
				return 0;
			}
			let head = u16::from_le_bytes(unsafe { std::ptr::read_unaligned(st.mem_base.add(BDA_KBD_HEAD) as *const [u8; 2]) });
			let tail = u16::from_le_bytes(unsafe { std::ptr::read_unaligned(st.mem_base.add(BDA_KBD_TAIL) as *const [u8; 2]) });
			if head != tail {
				return 0;
			}
			let sp = (st.gpr[4] as u16).wrapping_add(4) as u64;
			let lin = st.seg_base[SS].wrapping_add(sp);
			let Some(end) = lin.checked_add(2) else {
				return 0;
			};
			if end as usize > mem_size {
				return 0;
			}
			// Avoid silently mutating a watched code page without invalidating compiled blocks.
			if !st.code_watch.is_null() {
				let p0 = (lin >> 12) as usize;
				let p1 = ((end - 1) >> 12) as usize;
				let pages = st.code_watch_pages as usize;
				if p0 >= pages || p1 >= pages {
					return 0;
				}
				let w0 = unsafe { (*st.code_watch.add(p0 >> 3) >> (p0 & 7)) & 1 };
				let w1 = unsafe { (*st.code_watch.add(p1 >> 3) >> (p1 & 7)) & 1 };
				if w0 != 0 || w1 != 0 {
					return 0;
				}
			}
			st.rflags |= FLAG_ZF;
			let ptr = unsafe { st.mem_base.add(lin as usize) };
			let f = u16::from_le_bytes(unsafe { std::ptr::read_unaligned(ptr as *const [u8; 2]) }) | (FLAG_ZF as u16);
			unsafe { std::ptr::write_unaligned(ptr as *mut [u8; 2], f.to_le_bytes()) };
			1
		}
		CB_INT28 => {
			if st.mode != 16 || (st.cr0 & 1) != 0 || (st.rflags & (FLAG_IF | TF)) != FLAG_IF {
				return 0;
			}
			let cpu = unsafe { &mut *c.cpu };
			let has_nmi = board.hw.bsp_nmi;
			let has_lapic = board.hw.lapic.is_enabled() && board.hw.lapic.has_pending_interrupt(&mut board.hw.ram);
			if has_nmi || has_lapic {
				return 0;
			}
			if board.hw.chip.has_pending_irq() {
				if st.mem_base.is_null() || (st.cr0 & (1 << 31)) != 0 || cpu.sys.idtr.base != 0 {
					return 0;
				}
				let mem_size = st.mem_size as usize;
				let sp = st.gpr[4] as u16;
				let addrs = [
					st.seg_base[SS].wrapping_add(sp.wrapping_sub(2) as u64),
					st.seg_base[SS].wrapping_add(sp.wrapping_sub(4) as u64),
					st.seg_base[SS].wrapping_add(sp.wrapping_sub(6) as u64),
				];
				for &lin in &addrs {
					let Some(end) = lin.checked_add(2) else {
						return 0;
					};
					if end as usize > mem_size {
						return 0;
					}
					if !st.code_watch.is_null() {
						let p0 = (lin >> 12) as usize;
						let p1 = ((end - 1) >> 12) as usize;
						let pages = st.code_watch_pages as usize;
						if p0 >= pages || p1 >= pages {
							return 0;
						}
						let w0 = unsafe { (*st.code_watch.add(p0 >> 3) >> (p0 & 7)) & 1 };
						let w1 = unsafe { (*st.code_watch.add(p1 >> 3) >> (p1 & 7)) & 1 };
						if w0 != 0 || w1 != 0 {
							return 0;
						}
					}
				}
				if let Some(vec) = board.hw.chip.ack_irq() {
					let ivt_off = (vec as usize) * 4;
					if ivt_off + 4 <= mem_size {
						let ent = u32::from_le_bytes(unsafe {
							std::ptr::read_unaligned(st.mem_base.add(ivt_off) as *const [u8; 4])
						});
						let fl16 = (st.rflags & 0xFFFF) as u16;
						let old_cs = st.seg_sel[vibe_cpu::CS];
						let ret_ip = (st.rip & 0xFFFF) as u16;
						unsafe {
							std::ptr::write_unaligned(st.mem_base.add(addrs[0] as usize) as *mut [u8; 2], fl16.to_le_bytes());
							std::ptr::write_unaligned(st.mem_base.add(addrs[1] as usize) as *mut [u8; 2], old_cs.to_le_bytes());
							std::ptr::write_unaligned(st.mem_base.add(addrs[2] as usize) as *mut [u8; 2], ret_ip.to_le_bytes());
						}
						st.gpr[4] = (st.gpr[4] & !0xFFFF) | (sp.wrapping_sub(6) as u64);
						st.rflags &= !(FLAG_IF | TF | FLAG_AC);
						let new_cs = ((ent >> 16) & 0xFFFF) as u16;
						st.seg_sel[vibe_cpu::CS] = new_cs;
						st.seg_base[vibe_cpu::CS] = (new_cs as u64) << 4;
						st.rip = (ent & 0xFFFF) as u64;
						let intr = board.hw.chip.has_pending_irq()
							|| (board.hw.lapic.is_enabled() && board.hw.lapic.has_pending_interrupt(&mut board.hw.ram));
						st.irq_pending = (intr as u32) | ((board.hw.bsp_nmi as u32) << 1);
						st.irr_class = board.hw.lapic.highest_irr_class();
						return 1;
					}
					return 0;
				}
			}
			cpu.sys.halted = true;
			2
		}
		_ => 0,
	}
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
	if s == SS {
		st.ss_big = cpu.seg[SS].big as u32;
	}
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

/// Derives `(pressure_blocks, max_live_blocks)` from `max_arena_bytes`.
/// Scaling from arena size avoids flushing large native arenas (for example 768 MiB
/// Bits32 arenas hosting >750K Tiny10 blocks) at a hardcoded 500K block cap, while
/// tightening smaller arenas proportionally.
fn live_block_limits(max_arena_bytes: usize) -> (usize, usize) {
	// Win10 x86 raw AOT averages ~768-820 code bytes/block; 768 B/block yields:
	// - 384 MiB (wasm32): pressure 393,216, max 524,288
	// - 512 MiB (Bits64): pressure 524,286, max 699,050
	// - 768 MiB (Bits32 native): pressure 786,432, max 1,048,576
	const BYTES_PER_LIVE_BLOCK: usize = 768;
	let max_live_blocks = (max_arena_bytes / BYTES_PER_LIVE_BLOCK).max(1);
	let pressure_blocks = (max_live_blocks / 4) * 3;
	(pressure_blocks, max_live_blocks)
}

impl BlockExecutor for JitExecutor {
	fn execute(&mut self, cpu: &mut Cpu, board: &mut Board, max: u64) -> Option<u64> {
		self.last_budget_tail = false;
		let t_exec = if self.perf_breakdown { Some(std::time::Instant::now()) } else { None };
		self.calls_local = self.calls_local.wrapping_add(1);
		if self.calls_local >= 256 {
			STATS.calls.fetch_add(self.calls_local, Ordering::Relaxed);
			self.calls_local = 0;
			if self.jit_insns_local != 0 {
				STATS.jit_insns.fetch_add(self.jit_insns_local, Ordering::Relaxed);
				self.jit_insns_local = 0;
			}
		}
		if !board.hw.code_writes.is_empty() {
			self.arm_cache_key = None;
			if board.hw.code_writes.len() == 1 {
				let page = (board.hw.code_writes.pop().unwrap() as u64) << 12;
				self.handle_code_write_page(board, page, cpu.sys.icount);
			} else {
				let mut pages = std::mem::take(&mut self.code_writes_buf);
				pages.clear();
				pages.extend(board.hw.code_writes.drain(..).map(|p| (p as u64) << 12));
				pages.sort_unstable();
				pages.dedup();
				for &page in &pages {
					self.handle_code_write_page(board, page, cpu.sys.icount);
				}
				pages.clear();
				self.code_writes_buf = pages;
			}
		}
		if !self.ever_paged && (cpu.sys.cr0 & CR0_PG) != 0 {
			self.ever_paged = true;
		}
		let apic_id = cpu.sys.apic_id as usize;
		let mut tail_skip_left = 0u8;
		let mut tail_skip_len = 0u64;
		if apic_id < VCPU_TRACK {
			let vp = self.vcpu_pending[apic_id];
			tail_skip_left = vp.tail_skip_left;
			tail_skip_len = vp.tail_skip_len;
			if vp.pending {
				self.vcpu_pending[apic_id].pending = false;
				let single_step = cpu.sys.icount == vp.last_icount.wrapping_add(1);
				if !single_step || vp.action == PendingTlbAction::FlushVcpuSlots {
					self.mark_vcpu_slots_dirty(apic_id);
				} else if vp.action == PendingTlbAction::FlushPagedVcpuSlots {
					// Unpaged CR0.PE toggles keep distinct slots via CR0_TLB_MASK; only flush when
					// paging was enabled before or after the instruction.
					if vp.prev_cr0_pg || (cpu.sys.cr0 & CR0_PG) != 0 {
						self.mark_vcpu_slots_paged_dirty(apic_id);
					}
				} else if vp.action == PendingTlbAction::FlushNonGlobal {
					self.mark_vcpu_slots_nonglobal_dirty(apic_id);
				} else if let PendingTlbAction::Invlpg(va) = vp.action {
					self.invlpg_all_vcpu_slots(apic_id, va);
				}
			}
		} else if self.overflow_pending {
			self.overflow_pending = false;
			self.mark_all_slots_dirty();
		}
		if cpu.sys.inhibit {
			let has_pending_irq = if board.hw.active_cpu == 0 {
				board.hw.bsp_nmi
					|| board.hw.chip.has_pending_irq()
					|| (board.hw.lapic.is_enabled() && board.hw.lapic.has_pending_interrupt(&mut board.hw.ram))
			} else {
				let ap = board.hw.active_cpu - 1;
				let hw = &mut board.hw;
				hw.ap_pending[ap].nmi
					|| (hw.ap_lapics[ap].is_enabled() && hw.ap_lapics[ap].has_pending_interrupt(&mut hw.ram))
			};
			let cr8_synced = cpu.mode != Mode::Bits64 || (cpu.sys.cr8 & 0xF) as u8 == board.hw.active_lapic().cr8;
			if max > 0
				&& !has_pending_irq
				&& board.hw.irq.events.is_empty()
				&& (cpu.rflags & (TF | VM)) == 0
				&& (cpu.sys.dr[7] & 0xFF) == 0
				&& cr8_synced
			{
				// No IRQ/NMI is pending right now, so clear the 1-instruction STI/MOV SS shadow
				// instead of forcing an interpreter step (245,880 early:inhibit exits/30s on win2k-smp).
				cpu.sys.inhibit = false;
			} else {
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
				if self.profile {
					*self.exit_reasons.entry("early:inhibit".to_string()).or_default() += 1;
				}
				self.interp_steps_local = self.interp_steps_local.wrapping_add(1);
			if self.interp_steps_local >= 256 {
				STATS.interp_steps.fetch_add(self.interp_steps_local, Ordering::Relaxed);
				self.interp_steps_local = 0;
			}
				self.last_exec_hit_jit = false;
				if let Some(t0) = t_exec {
					let el = t0.elapsed().as_nanos() as u64;
					self.perf_setup_ns = self.perf_setup_ns.saturating_add(el);
					self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(el);
					self.perf_early_none = self.perf_early_none.saturating_add(1);
				}
				return None;
			}
		}
		// Allow 16-bit V86 mode (RFLAGS.VM=1, CPL=3) in JIT unless IOPL<3 and the current
		// instruction is PUSHF/POPF (0x9C/0x9D), which require V86 IOPL/VME #GP handling
		// in the interpreter. Other V86-sensitive opcodes (CLI/STI/INT/IRET/RETF/far CALL/JMP/
		// MOV SS/POP SS/OUT) already guard RFLAGS.VM in compile.rs and bail to interpreter.
		// The 16-bit PUSHF/POPF window scan is deferred behind `!hot_jmp_hit`.
		if cpu.rflags & TF != 0
			|| (cpu.rflags & VM != 0 && cpu.mode != Mode::Bits16)
			|| cpu.sys.dr[7] & 0xFF != 0
			|| cpu.sys.cr4 & CR4_SMAP != 0
		{
			// Only invalidate cached TLB slots when the interpreted instruction can actually
			// change translation state (or when more than one instruction runs before re-entry).
			let mut lin = cpu.seg[vibe_cpu::CS].base.wrapping_add(cpu.rip);
			if cpu.mode != Mode::Bits64 {
				lin &= 0xFFFF_FFFF;
			}
			let action = match self.translate_code_page_cached(cpu, board, lin) {
				Some(code_page) => Self::classify_interp_tlb_action_at(cpu, board, lin, code_page),
				None => PendingTlbAction::None,
			};
			self.record_interp_miss(cpu, apic_id, action);
			if self.profile {
				*self.exit_reasons.entry("early:tf_vm_dr7_smap".to_string()).or_default() += 1;
			}
			self.interp_steps_local = self.interp_steps_local.wrapping_add(1);
			if self.interp_steps_local >= 256 {
				STATS.interp_steps.fetch_add(self.interp_steps_local, Ordering::Relaxed);
				self.interp_steps_local = 0;
			}
			self.last_exec_hit_jit = false;
			if let Some(t0) = t_exec {
				let el = t0.elapsed().as_nanos() as u64;
				self.perf_setup_ns = self.perf_setup_ns.saturating_add(el);
				self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(el);
				self.perf_early_none = self.perf_early_none.saturating_add(1);
			}
			return None;
		}
		if tail_skip_left > 0 {
			if max > 0 && max < tail_skip_len {
				let mut lin = cpu.seg[vibe_cpu::CS].base.wrapping_add(cpu.rip);
				if cpu.mode != Mode::Bits64 {
					lin &= 0xFFFF_FFFF;
				}
				let action = match self.translate_code_page_cached(cpu, board, lin) {
					Some(code_page) => Self::classify_interp_tlb_action_at(cpu, board, lin, code_page),
					None => PendingTlbAction::None,
				};
				let vp = &mut self.vcpu_pending[apic_id];
				vp.pending = true;
				vp.prev_cr0_pg = (cpu.sys.cr0 & CR0_PG) != 0;
				vp.action = action;
				vp.last_icount = cpu.sys.icount;
				vp.tail_skip_left -= 1;
				if self.profile {
					*self.exit_reasons.entry("early:budget_tail_skip".to_string()).or_default() += 1;
				}
				self.interp_steps_local = self.interp_steps_local.wrapping_add(1);
			if self.interp_steps_local >= 256 {
				STATS.interp_steps.fetch_add(self.interp_steps_local, Ordering::Relaxed);
				self.interp_steps_local = 0;
			}
				self.last_exec_hit_jit = false;
				if let Some(t0) = t_exec {
					let el = t0.elapsed().as_nanos() as u64;
					self.perf_setup_ns = self.perf_setup_ns.saturating_add(el);
					self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(el);
					self.perf_early_none = self.perf_early_none.saturating_add(1);
				}
				return None;
			}
			self.vcpu_pending[apic_id].tail_skip_left = 0;
		}
		// misses that hold until the JIT's generation changes (or cold blocks below `hot`)
		// skip TLB slot setup, segment bounds, and the full `JitState` copy
		let mut lin = cpu.seg[vibe_cpu::CS].base.wrapping_add(cpu.rip);
		if cpu.mode != Mode::Bits64 {
			lin &= 0xFFFF_FFFF;
		}
		let amd = cpu.amd;
		let mut miss_key: Option<(u64, usize)> = None;
		if !self.last_exec_hit_jit && !self.profile_misses && max > 0 {
			let tag = Self::miss_tag(cpu, lin);
			let miss_slot = Self::miss_slot_of(lin);
			miss_key = Some((tag, miss_slot));
			if self.try_miss_fast(cpu, apic_id, amd, tag, miss_slot) {
				self.last_exec_hit_jit = false;
				if let Some(t0) = t_exec {
					let el = t0.elapsed().as_nanos() as u64;
					self.perf_setup_ns = self.perf_setup_ns.saturating_add(el);
					self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(el);
					self.perf_early_none = self.perf_early_none.saturating_add(1);
				}
				return None;
			}
		}
		let max_arena_bytes = self.max_arena_bytes.unwrap_or(match cpu.mode {
			// Win11 x64 ntoskrnl+win32k exceeds 256 MiB mid-boot; 512 MiB avoids flush thrash.
			Mode::Bits64 => 512 * 1024 * 1024,
			// Win10 x86 raw AOT cache reaches ~587 MiB; 768 MiB on native hosts avoids flush thrash.
			// The arena is shared across 16-bit and 32-bit modes; lowering it on Bits16 flushes Win95's 32-bit code.
			#[cfg(not(target_arch = "wasm32"))]
			Mode::Bits32 | Mode::Bits16 => 768 * 1024 * 1024,
			#[cfg(target_arch = "wasm32")]
			Mode::Bits32 | Mode::Bits16 => 384 * 1024 * 1024,
		});
		// Scale live_blocks limits with max_arena_bytes so larger native arenas (for example
		// 768 MiB Bits32 with >750K Tiny10 blocks) do not flush prematurely at 500K blocks.
		let (pressure_blocks, max_live_blocks) = live_block_limits(max_arena_bytes);
		let (live_blocks, arena_bytes) = self.jit.as_ref().map_or((0, 0), |j| (j.live_blocks(), j.arena_bytes()));
		let arena_pressure = live_blocks >= pressure_blocks || arena_bytes >= (max_arena_bytes / 4) * 3;
		if self.hot_auto && arena_pressure {
			if self.hot == DEFAULT_HOT_WARM {
				// Step warm 64-bit HOT=4 back up to HOT=16 under arena pressure to prevent
				// mid-run flush thrash (tiny81 Wave 14o: 454K blocks flushed 512 MiB, -12.7% MIPS).
				self.hot = DEFAULT_HOT;
				if let Some(jit) = self.jit.as_mut() {
					jit.set_hot(DEFAULT_HOT);
				}
			} else if self.hot == DEFAULT_HOT && cpu.mode == Mode::Bits32 {
				// Step warm 32-bit HOT=16 back up to HOT=64 under arena pressure so KASLR
				// warm boots (tiny10 Wave 14p: 329K blocks, 145.8s worker) avoid flushing 384 MiB.
				self.hot = DEFAULT_HOT_PARALLEL;
				if let Some(jit) = self.jit.as_mut() {
					jit.set_hot(DEFAULT_HOT_PARALLEL);
				}
			}
		}
		if live_blocks > max_live_blocks || arena_bytes > max_arena_bytes {
			// compiled code is freed only by a full flush
			self.jit.as_mut().unwrap().flush();
			self.ctx.code_map.clear();
			self.code_watch.fill(0);
			board.hw.code_pages.clear();
			#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
			if let (Some(trap), Some(arena)) = (self.fastmem_trap.as_mut(), self.fastmem_arena.as_mut()) {
				trap.unprotect_all(arena);
			}
			self.mark_all_slots_dirty();
			self.misses_fast.fill(MissFast::EMPTY);
			STATS.flushes.fetch_add(1, Ordering::Relaxed);
		}
		let unpaged_flat = !cpu.sys.paging() && board.hw.chip.a20 && !board.hw.ram.is_empty();
		if self.fastmem_enabled {
			if let Some(prev) = self.fastmem_last_unpaged
				&& prev != unpaged_flat
			{
				self.fastmem_toggles = self.fastmem_toggles.saturating_add(1);
				if self.fastmem_toggles >= 4 {
					// Guest is thrashing CR0.PG (e.g. NTLDR 16<->32 INT 13h thunks). Latch fastmem
					// off so we stop flushing the JIT, code_watch, misses_fast, and aot_db_mode.
					self.fastmem_enabled = false;
					#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
					if let (Some(trap), Some(arena)) = (self.fastmem_trap.as_mut(), self.fastmem_arena.as_mut()) {
						trap.unprotect_all(arena);
					}
				}
			}
			self.fastmem_last_unpaged = Some(unpaged_flat);
		}
		if unpaged_flat && self.fastmem_enabled {
			self.drain_fastmem_dirty(board);
		}
		let use_fastmem = unpaged_flat && self.ensure_fastmem(board);
		let mode_bits = match cpu.mode {
			Mode::Bits16 => 16u32,
			Mode::Bits32 => 32u32,
			Mode::Bits64 => 64u32,
		};
		if self.jit.as_ref().is_none_or(|j| j.options().amd != amd) {
			self.flush_interp_steps();
			self.enqueue_aot();
			let max_insns = self.jit_max_insns;
			let j = Jit::new(Options { memory: MemoryModel::Callback, max_insns, amd, link: true, loops: true, machine: true, hot: self.hot, background: self.workers, fastmem: use_fastmem });
			self.jit = Some(j);
			self.blocks_seen = 0;
			self.compile_ns_seen = 0;
			self.worker_compile_ns_seen = 0;
			self.aot_decode_ns_seen = 0;
			self.mark_all_slots_dirty();
			self.misses_fast.fill(MissFast::EMPTY);
			self.last_exec_hit_jit = false;
			self.aot_db_key = None;
			self.aot_db_mode = None;
			self.aot_ver_cached = None;
			self.aot_mode_dbs = [None, None, None];
		} else if self.jit.as_ref().is_some_and(|j| j.options().fastmem != use_fastmem) {
			// Keep the background Pool threads and AOT cache alive across fastmem toggles.
			self.jit.as_mut().unwrap().set_fastmem(use_fastmem);
			self.ctx.code_map.clear();
			self.code_watch.fill(0);
			board.hw.code_pages.clear();
			self.mark_all_slots_dirty();
			self.misses_fast.fill(MissFast::EMPTY);
			self.last_exec_hit_jit = false;
			self.aot_db_mode = None;
			self.aot_db_key = None;
			self.aot_ver_cached = None;
			self.aot_mode_dbs = [None, None, None];
		}
		if self.aot_db_mode != Some(mode_bits) {
			if self.aot_dir.is_some() {
				let mode_slot = match mode_bits {
					64 => 2,
					16 => 0,
					_ => 1,
				};
				if let Some(cached) = &self.aot_mode_dbs[mode_slot] {
					if let Some(db) = cached {
						self.jit.as_mut().unwrap().set_aot(db.clone());
						self.aot_db = Some(db.clone());
					} else {
						self.jit.as_mut().unwrap().clear_aot();
						self.aot_db = None;
					}
				} else if let Some(dir) = self.aot_dir.clone() {
					let part_tag = if mode_bits == 64 {
						"m64"
					} else if mode_bits == 16 {
						"m16"
					} else {
						"m32"
					};
					let ver = match self.aot_ver_cached {
						Some(v) => v,
						None => {
							let v = self.jit.as_ref().unwrap().aot_version();
							self.aot_ver_cached = Some(v);
							v
						}
					};
					let part_dir = crate::aot::version_subdir(&crate::aot::mode_subdir(&dir, part_tag), ver);
					let key = (part_dir, ver);
					if self.aot_db_key.as_ref() != Some(&key) {
						let t_open = std::time::Instant::now();
						let mut opened = false;
						let entry = self.aot_dbs.entry(key.clone()).or_insert_with(|| {
							opened = true;
							match crate::aot::Db::open_with_budget(&key.0, key.1, self.aot_max_records, self.aot_max_segments) {
								Ok(db) => {
									let db = std::sync::Arc::new(db);
									STATS.aot_loaded.fetch_add(db.records as u64, Ordering::Relaxed);
									STATS.aot_load_us.fetch_add((db.load_ms * 1e3) as u64, Ordering::Relaxed);
									Some(db)
								}
								Err((recs, segs)) => {
									eprintln!(
										"[jit] skipping bloated AOT cache {}: >={} records across {} segments (limits: max_records={}, max_segments={}; override with VIBE_JIT_AOT_MAX_RECORDS / VIBE_JIT_AOT_MAX_SEGMENTS)",
										key.0.display(),
										recs,
										segs,
										self.aot_max_records,
										self.aot_max_segments,
									);
									None
								}
							}
						});
						if opened {
							self.host_stall_ns = self.host_stall_ns.saturating_add(t_open.elapsed().as_nanos() as u64);
						}
						if let Some(db) = entry {
							self.jit.as_mut().unwrap().set_aot(db.clone());
							self.aot_db = Some(db.clone());
						} else {
							self.jit.as_mut().unwrap().clear_aot();
							self.aot_db = None;
						}
						self.aot_db_key = Some(key);
					}
					self.aot_mode_dbs[mode_slot] = Some(self.aot_db.clone());
				}
			}
			if self.hot_auto {
				// On 32-bit guests, keep HOT=64 during cold boots so workers do not flood,
				// and drop to HOT=16 once a warm AOT cache (>= 16K records) is loaded.
				let warm_32 = mode_bits == 32 && !arena_pressure && self.aot_db.as_ref().is_some_and(|db| db.records >= 16_384);
				let warm_64 = mode_bits == 64 && !arena_pressure && self.aot_db.as_ref().is_some_and(|db| db.records >= 65_536);
				// On warm 64-bit guests, BlockCold is 82-84% of all exits at HOT=16; HOT=4 cuts
				// runs 3.3x-4.5x and raises JIT coverage to 99.9% (76.8 MIPS on curl, 42.0 on 40B).
				let target_hot = if warm_64 {
					DEFAULT_HOT_WARM
				} else if mode_bits == 64 || warm_32 {
					DEFAULT_HOT
				} else {
					DEFAULT_HOT_PARALLEL
				};
				self.hot = target_hot;
				if let Some(jit) = self.jit.as_mut() {
					jit.set_hot(target_hot);
				}
			}
			self.aot_db_mode = Some(mode_bits);
		}
		let cur_tlb_key = Self::tlb_key_of(cpu, board);
		let inval_gen = self.jit.as_ref().unwrap().inval_generation();
		let pmode = mode_bits != 64 && cpu.sys.protected() && cpu.rflags & vibe_cpu::system::FLAG_VM == 0;
		let (cs_min, cs_limit, flat_segs, es_ss_ds_bounds) = if mode_bits == 64 {
			(0u64, cpu.seg[vibe_cpu::CS].limit, false, None)
		} else {
			let (cmin, cs_lim) = seg_bounds(&cpu.seg[vibe_cpu::CS], cpu.sys.seg_attr[vibe_cpu::CS], pmode);
			if mode_bits == 32
				&& cpu.seg[crate::ES].base == 0
				&& cpu.seg[SS].base == 0
				&& cpu.seg[crate::DS].base == 0
			{
				let b_es = seg_bounds(&cpu.seg[crate::ES], cpu.sys.seg_attr[crate::ES], pmode);
				let b_ss = seg_bounds(&cpu.seg[SS], cpu.sys.seg_attr[SS], pmode);
				let b_ds = seg_bounds(&cpu.seg[crate::DS], cpu.sys.seg_attr[crate::DS], pmode);
				let all_flat = b_es == (0, u32::MAX) && b_ss == (0, u32::MAX) && b_ds == (0, u32::MAX);
				(cmin, cs_lim, all_flat, Some([b_es, b_ss, b_ds]))
			} else {
				(cmin, cs_lim, false, None)
			}
		};
		let cfg_bits = (if mode_bits == 64 { 0 } else { cpu.seg[SS].big as u32 }) | ((flat_segs as u32) << 1) | ((unpaged_flat as u32) << 2);
		// CS.base is excluded because every JmpEntry stores and compares cs_base directly.
		// For !is64, cs_limit is packed into the high 32 bits of JmpEntry.cs_base so Win16 far calls across segments do not wipe jmp_cache.
		let cur_jmp_key = (if mode_bits == 64 { cs_limit } else { 0 }, cfg_bits, mode_bits, inval_gen);
		let hot_jmp_hit = {
			let s = &self.slots[self.active_slot];
			if s.valid && !s.dirty && !s.dirty_nonglobal && s.tlb_key == cur_tlb_key && s.jmp_key == cur_jmp_key && s.jmp_gen != 0 {
				let cs_base = if mode_bits == 64 {
					cpu.seg[vibe_cpu::CS].base
				} else {
					(cpu.seg[vibe_cpu::CS].base & 0xFFFF_FFFF) | ((cs_limit as u64) << 32)
				};
				let set = ((cpu.rip ^ cs_base ^ (cpu.rip >> crate::JMP_CACHE_SET_BITS)) & crate::JMP_CACHE_SET_MASK) as usize;
				let base = set * crate::JMP_CACHE_WAYS;
				let e0 = s.jmp_cache[base];
				let e1 = s.jmp_cache[base + 1];
				let gen32 = s.jmp_gen as u32;
				(e0.rip == cpu.rip && e0.cs_base == cs_base && e0.epoch == gen32)
					|| (e1.rip == cpu.rip && e1.cs_base == cs_base && e1.epoch == gen32)
			} else {
				false
			}
		};
		let mut pre_matched_slot: Option<usize> = None;
		if !hot_jmp_hit
			&& cpu.rflags & VM != 0
			&& cpu.mode == Mode::Bits16
			&& ((cpu.rflags >> 12) & 3) < 3
			&& self.is_pushf_popf_in_v86_window(cpu, board)
		{
			let action = match self.translate_code_page_cached(cpu, board, lin) {
				Some(code_page) => Self::classify_interp_tlb_action_at(cpu, board, lin, code_page),
				None => PendingTlbAction::None,
			};
			self.record_interp_miss(cpu, apic_id, action);
			if self.profile {
				*self.exit_reasons.entry("early:tf_vm_dr7_smap".to_string()).or_default() += 1;
			}
			self.interp_steps_local = self.interp_steps_local.wrapping_add(1);
			if self.interp_steps_local >= 256 {
				STATS.interp_steps.fetch_add(self.interp_steps_local, Ordering::Relaxed);
				self.interp_steps_local = 0;
			}
			self.last_exec_hit_jit = false;
			if let Some(t0) = t_exec {
				let el = t0.elapsed().as_nanos() as u64;
				self.perf_setup_ns = self.perf_setup_ns.saturating_add(el);
				self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(el);
				self.perf_early_none = self.perf_early_none.saturating_add(1);
			}
			return None;
		}
		if !hot_jmp_hit && !self.profile_misses && max > 0 {
			let (tag, miss_slot) = match miss_key {
				Some(pair) => pair,
				None => {
					let pair = (Self::miss_tag(cpu, lin), Self::miss_slot_of(lin));
					miss_key = Some(pair);
					if self.try_miss_fast(cpu, apic_id, amd, pair.0, pair.1) {
						self.last_exec_hit_jit = false;
						if let Some(t0) = t_exec {
							let el = t0.elapsed().as_nanos() as u64;
							self.perf_setup_ns = self.perf_setup_ns.saturating_add(el);
							self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(el);
							self.perf_early_none = self.perf_early_none.saturating_add(1);
						}
						return None;
					}
					pair
				}
			};
			let (code_page, m_slot) = self.translate_code_page_with_key_slot(cpu, board, lin, cur_tlb_key);
			pre_matched_slot = m_slot;
			let Some(code_page) = code_page else {
				self.record_interp_miss(cpu, apic_id, PendingTlbAction::None);
				self.interp_steps_local = self.interp_steps_local.wrapping_add(1);
			if self.interp_steps_local >= 256 {
				STATS.interp_steps.fetch_add(self.interp_steps_local, Ordering::Relaxed);
				self.interp_steps_local = 0;
			}
				self.last_exec_hit_jit = false;
				if let Some(t0) = t_exec {
					let el = t0.elapsed().as_nanos() as u64;
					self.perf_setup_ns = self.perf_setup_ns.saturating_add(el);
					self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(el);
					self.perf_early_none = self.perf_early_none.saturating_add(1);
				}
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
			let (mut precheck, mut jit_gen) = {
				let j = self.jit.as_mut().unwrap();
				(j.precheck_machine(key, bonus_heat), j.generation())
			};
			if matches!(precheck, crate::Precheck::QueuedCheck) {
				// Drain finished worker jobs here instead of paying full jit_setup/jit_post
				// inside Jit::run when the finished job belongs to a different block.
				// Populate cpu/board/bus_ctx for install_finished's phys_read check.
				let (next, new_blocks, new_gen) = {
					self.ctx.cpu = cpu;
					self.ctx.board = board;
					self.st.bus_ctx = &mut *self.ctx as *mut Ctx as *mut c_void;
					let j = self.jit.as_mut().unwrap();
					let st_ref: &JitState = &*self.st;
					let next = j.drain_ready_and_check(st_ref, key);
					self.st.bus_ctx = std::ptr::null_mut();
					self.ctx.cpu = std::ptr::null_mut();
					self.ctx.board = std::ptr::null_mut();
					(next, j.take_new_blocks(), j.generation())
				};
				jit_gen = new_gen;
				let mut has_new_page = false;
				for (page, off, n) in new_blocks {
					let m = self.ctx.code_map.entry(page).or_insert_with(|| Box::new([0u64; 64]));
					let is_new = m.iter().all(|&w| w == 0);
					mark(m, off as usize, n as usize);
					board.hw.watch_code_page(page);
					if is_new {
						self.ctx.new_code_pages.push(page);
						has_new_page = true;
					}
				}
				// If a brand-new code page was added, take the RunJit path so post-run
				// cleanup invalidates matching writable TLB entries and updates fastmem.
				precheck = if has_new_page { crate::Precheck::RunJit } else { next };
			}
			match precheck {
				crate::Precheck::RunJit => {}
				crate::Precheck::CompileHot => {
					if unpaged_flat {
						let pages = board.hw.ram.len().div_ceil(0x1000);
						let need_bytes = pages.div_ceil(8);
						if self.code_watch.len() < need_bytes {
							self.code_watch.resize(need_bytes, 0);
						}
					}
					let st = &mut *self.st;
					st.rip = cpu.rip;
					st.rflags = cpu.rflags;
					st.code_page = code_page;
					st.mode = mode_bits;
					st.ss_big = cpu.seg[SS].big as u32;
					st.cr0 = cpu.sys.cr0;
					st.cr3 = cpu.sys.cr3;
					st.cr3_dirty = 0;
					st.cr4 = cpu.sys.cr4;
					st.efer = cpu.sys.efer;
					st.cpl = cpu.sys.cpl as u32;
					if mode_bits == 64 {
						st.seg_base[vibe_cpu::CS] = cpu.seg[vibe_cpu::CS].base;
						st.seg_limit[vibe_cpu::CS] = cpu.seg[vibe_cpu::CS].limit;
					} else {
						let (es_min, es_lim, ss_min, ss_lim, ds_min, ds_lim) = match es_ss_ds_bounds {
							Some([(e0, e1), (s0, s1), (d0, d1)]) => (e0, e1, s0, s1, d0, d1),
							None => {
								let (e0, e1) = seg_bounds(&cpu.seg[crate::ES], cpu.sys.seg_attr[crate::ES], pmode);
								let (s0, s1) = seg_bounds(&cpu.seg[SS], cpu.sys.seg_attr[SS], pmode);
								let (d0, d1) = seg_bounds(&cpu.seg[crate::DS], cpu.sys.seg_attr[crate::DS], pmode);
								(e0, e1, s0, s1, d0, d1)
							}
						};
						let (fs_min, fs_lim) = seg_bounds(&cpu.seg[vibe_cpu::FS], cpu.sys.seg_attr[vibe_cpu::FS], pmode);
						let (gs_min, gs_lim) = seg_bounds(&cpu.seg[vibe_cpu::GS], cpu.sys.seg_attr[vibe_cpu::GS], pmode);
						st.seg_min = [es_min, cs_min, ss_min, ds_min, fs_min, gs_min];
						st.seg_limit = [es_lim, cs_limit, ss_lim, ds_lim, fs_lim, gs_lim];
						for i in 0..6 {
							st.seg_sel[i] = cpu.seg[i].selector;
							st.seg_base[i] = cpu.seg[i].base;
						}
					}
					if unpaged_flat {
						#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
						let mem_base = if use_fastmem {
							self.fastmem_arena.as_ref().unwrap().base_ptr()
						} else {
							board.hw.ram.as_mut_ptr()
						};
						#[cfg(not(all(unix, target_os = "linux", target_arch = "x86_64")))]
						let mem_base = board.hw.ram.as_mut_ptr();
						st.mem_base = mem_base;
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
					self.ctx.cpu = cpu;
					self.ctx.board = board;
					self.ctx.st = st;
					st.bus_ctx = &mut *self.ctx as *mut Ctx as *mut c_void;
					let enqueued = self.jit.as_mut().unwrap().try_enqueue_hot_machine(key, &mut *self.st);
					self.st.bus_ctx = std::ptr::null_mut();
					self.ctx.cpu = std::ptr::null_mut();
					self.ctx.board = std::ptr::null_mut();
					self.ctx.st = std::ptr::null_mut();
					if enqueued {
						self.finish_fast_miss(cpu, board, apic_id, miss_slot, tag, jit_gen, lin, code_page, 256, false, true);
						self.last_exec_hit_jit = false;
						if let Some(t0) = t_exec {
							let el = t0.elapsed().as_nanos() as u64;
							self.perf_setup_ns = self.perf_setup_ns.saturating_add(el);
							self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(el);
							self.perf_early_none = self.perf_early_none.saturating_add(1);
						}
						return None;
					}
				}
				crate::Precheck::Cold { remaining } => {
					// Match Exit::Cold priming: cap skip window while workers are backpressured so hot
					// blocks recheck hot_threshold() quickly once in_flight drains below 256.
					let left = if self.jit.as_ref().is_some_and(|j| j.is_backpressured()) { remaining.min(15) } else { remaining };
					self.finish_fast_miss(cpu, board, apic_id, miss_slot, tag, inval_gen, lin, code_page, left, true, false);
					self.last_exec_hit_jit = false;
					if let Some(t0) = t_exec {
						let el = t0.elapsed().as_nanos() as u64;
						self.perf_setup_ns = self.perf_setup_ns.saturating_add(el);
						self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(el);
						self.perf_early_none = self.perf_early_none.saturating_add(1);
					}
					return None;
				}
				crate::Precheck::StableMiss => {
					self.finish_fast_miss(cpu, board, apic_id, miss_slot, tag, inval_gen, lin, code_page, 256, false, false);
					self.last_exec_hit_jit = false;
					if let Some(t0) = t_exec {
						let el = t0.elapsed().as_nanos() as u64;
						self.perf_setup_ns = self.perf_setup_ns.saturating_add(el);
						self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(el);
						self.perf_early_none = self.perf_early_none.saturating_add(1);
					}
					return None;
				}
				crate::Precheck::QueuedMiss | crate::Precheck::QueuedCheck => {
					self.finish_fast_miss(cpu, board, apic_id, miss_slot, tag, jit_gen, lin, code_page, 256, false, true);
					self.last_exec_hit_jit = false;
					if let Some(t0) = t_exec {
						let el = t0.elapsed().as_nanos() as u64;
						self.perf_setup_ns = self.perf_setup_ns.saturating_add(el);
						self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(el);
						self.perf_early_none = self.perf_early_none.saturating_add(1);
					}
					return None;
				}
			}
		}
		self.lru_tick = self.lru_tick.wrapping_add(1);
		let tick = self.lru_tick;
		if hot_jmp_hit {
			if self.profile {
				self.hot_jmp_hits += 1;
			}
			let s = &mut self.slots[self.active_slot];
			s.last_used = tick;
			if apic_id < VCPU_TRACK {
				s.vcpu_mask |= 1u64 << apic_id;
			}
		} else {
			if self.profile {
				self.hot_jmp_misses += 1;
			}
			let prev_slot = self.active_slot;
			let slot_idx = if let Some(idx) = pre_matched_slot {
				idx
			} else if self.slot_keys[self.active_slot] == cur_tlb_key && self.slots[self.active_slot].valid {
				self.active_slot
			} else if let Some(idx) = self.slot_keys.iter().enumerate().find_map(|(i, &k)| (k == cur_tlb_key && self.slots[i].valid).then_some(i)) {
				idx
			} else if let Some(idx) = self.slots.iter().position(|s| !s.valid) {
				idx
			} else if self.slots.len() < TLB_SLOTS {
				self.arm_cache_key = None;
				let idx = self.slots.len();
				self.slots.push(TlbSlot::new());
				self.slot_keys.push((u64::MAX, u8::MAX, 0, 0, 0, false, 0, 0));
				idx
			} else {
				self.slots.iter().enumerate().min_by_key(|(_, s)| s.last_used).map(|(i, _)| i).unwrap_or(0)
			};
			if slot_idx != prev_slot {
				self.arm_cache_key = None;
				if self.profile {
					self.tlb_slot_switches += 1;
				}
			}
			self.switch_to_slot(slot_idx);
			self.slots[slot_idx].last_used = tick;
			if self.slots[slot_idx].dirty || !self.slots[slot_idx].valid || self.slot_keys[slot_idx] != cur_tlb_key {
				self.arm_cache_key = None;
				self.flush_active_slot();
				self.bump_active_jmp_gen();
				let s = &mut self.slots[slot_idx];
				s.tlb_key = cur_tlb_key;
				self.slot_keys[slot_idx] = cur_tlb_key;
				s.jmp_key = cur_jmp_key;
				s.dirty = false;
				s.dirty_nonglobal = false;
				s.valid = true;
				s.vcpu_mask = if apic_id < VCPU_TRACK { 1u64 << apic_id } else { 0 };
			} else {
				let s = &mut self.slots[slot_idx];
				let vcpu_bit = if apic_id < VCPU_TRACK { 1u64 << apic_id } else { 0 };
				let vcpu_mask_grew = (s.vcpu_mask & vcpu_bit) != vcpu_bit;
				if vcpu_mask_grew {
					s.vcpu_mask |= vcpu_bit;
				}
				let need_nonglobal_flush = s.dirty_nonglobal;
				let jmp_key_changed = s.jmp_key != cur_jmp_key;
				// Keep arm_cache_key across same-slot hot_jmp_miss when slot metadata is unchanged.
				if vcpu_mask_grew || need_nonglobal_flush || jmp_key_changed {
					self.arm_cache_key = None;
				}
				let mut bumped = false;
				if need_nonglobal_flush {
					let dropped_any = self.flush_active_slot_nonglobal();
					self.slots[slot_idx].dirty_nonglobal = false;
					if dropped_any {
						self.bump_active_jmp_gen();
						bumped = true;
					}
				}
				if jmp_key_changed {
					if !bumped {
						self.bump_active_jmp_gen();
					}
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
			// Reuse CS/ES/SS/DS bounds already computed before the hot_jmp_hit check.
			let (es_min, es_lim, ss_min, ss_lim, ds_min, ds_lim) = match es_ss_ds_bounds {
				Some([(e0, e1), (s0, s1), (d0, d1)]) => (e0, e1, s0, s1, d0, d1),
				None => {
					let (e0, e1) = seg_bounds(&cpu.seg[crate::ES], cpu.sys.seg_attr[crate::ES], pmode);
					let (s0, s1) = seg_bounds(&cpu.seg[SS], cpu.sys.seg_attr[SS], pmode);
					let (d0, d1) = seg_bounds(&cpu.seg[crate::DS], cpu.sys.seg_attr[crate::DS], pmode);
					(e0, e1, s0, s1, d0, d1)
				}
			};
			let (fs_min, fs_lim) = seg_bounds(&cpu.seg[vibe_cpu::FS], cpu.sys.seg_attr[vibe_cpu::FS], pmode);
			let (gs_min, gs_lim) = seg_bounds(&cpu.seg[vibe_cpu::GS], cpu.sys.seg_attr[vibe_cpu::GS], pmode);
			st.seg_min = [es_min, cs_min, ss_min, ds_min, fs_min, gs_min];
			st.seg_limit = [es_lim, cs_limit, ss_lim, ds_lim, fs_lim, gs_lim];
			for i in 0..6 {
				st.seg_base[i] = cpu.seg[i].base;
				st.seg_sel[i] = cpu.seg[i].selector;
			}
		}
		if unpaged_flat {
			#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
			let mem_base = if use_fastmem {
				self.fastmem_arena.as_ref().unwrap().base_ptr()
			} else {
				board.hw.ram.as_mut_ptr()
			};
			#[cfg(not(all(unix, target_os = "linux", target_arch = "x86_64")))]
			let mem_base = board.hw.ram.as_mut_ptr();
			st.mem_base = mem_base;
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
		st.cr3_dirty = 0;
		st.cr4 = cpu.sys.cr4;
		st.cr8 = cpu.sys.cr8;
		st.inhibit = 0;
		if board.hw.active_cpu == 0 {
			if cpu.mode == Mode::Bits64 {
				board.hw.lapic.set_tpr_from_cr8(cpu.sys.cr8 as u32);
			}
		} else {
			let ap = board.hw.active_cpu - 1;
			if cpu.mode == Mode::Bits64 {
				board.hw.ap_lapics[ap].set_tpr_from_cr8(cpu.sys.cr8 as u32);
			}
		}
		refresh_irq_pending(board, st);
		st.xcr0 = cpu.sys.xcr0;
		st.efer = cpu.sys.efer;
		st.star = cpu.sys.star;
		st.lstar = cpu.sys.lstar;
		st.cstar = cpu.sys.cstar;
		st.sfmask = cpu.sys.sfmask;
		st.mxcsr = cpu.fpu.mxcsr;
		st.mxcsr_mask = if cpu.amd { 0x2_FFFF } else { 0xFFFF };
		st.xmm_ptr = cpu.fpu.xmm.as_mut_ptr();
		st.ymmh_ptr = cpu.fpu.ymmh.as_mut_ptr();
		st.ymm_zero_mask = 0;
		st.fpu_loaded = 0;
		st.mmx_written = 0;
		st.mmx_dirty = 0;
		st.x87_dirty = 0;
		st.budget = max as i64;
		self.ctx.cpu = cpu;
		self.ctx.board = board;
		self.ctx.st = st;
		#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
		if use_fastmem {
			self.ctx.fastmem_arena = self.fastmem_arena.as_mut().map_or(std::ptr::null_mut(), |a| a as *mut _);
			self.ctx.fastmem_trap = self.fastmem_trap.as_mut().map_or(std::ptr::null_mut(), |t| t as *mut _);
		} else {
			self.ctx.fastmem_arena = std::ptr::null_mut();
			self.ctx.fastmem_trap = std::ptr::null_mut();
		}
		let paged = (cpu.sys.cr0 & 1) != 0 && (cpu.sys.cr0 & 0x8000_0000) != 0;
		let active_idx = self.active_slot;
		let can_swap_cr3 = paged
			&& matches!(mode_bits, 32 | 64)
			&& (cpu.sys.cr4 & CR4_PCIDE) == 0
			&& (cpu.sys.cr4 & CR4_PGE) != 0
			&& apic_id < VCPU_TRACK
			&& !board.display_resize.has_active_traps()
			&& !board.win30_display_resize.is_active();
		let want_arm_key = if paged { Some((active_idx, cur_jmp_key, apic_id, can_swap_cr3)) } else { None };
		self.ctx.cr3_swapped_nonglobal = false;
		self.ctx.flush_all_vcpu_slots = false;
		if want_arm_key.is_some() && self.arm_cache_key == want_arm_key {
			// Reuse already-armed cpl_slots, cr3_slots, and vcpu_slots from the last same-context call.
		} else {
			self.arm_cache_key = None;
			self.ctx.cpl_slots = [std::ptr::null_mut(); 4];
			self.ctx.cpl_slot_idxs = [usize::MAX; 4];
			self.ctx.active_slot_idx = active_idx;
			self.ctx.active_slot_cpl = self.slot_keys[active_idx].1;
			self.ctx.vcpu_slot_len = 0;
			self.ctx.invlpg_all_covered = false;
			self.ctx.cr3_slot_count = 0;
			self.ctx.active_slot_ptr = std::ptr::null_mut();
			self.ctx.active_slot_cr3 = u64::MAX;
			self.ctx.slots_base = std::ptr::null_mut();
			self.ctx.slots_len = 0;
		}
		if paged && self.arm_cache_key != want_arm_key {
			let active_cpl = self.slot_keys[active_idx].1 as usize;
			let active_cr3 = self.slot_keys[active_idx].0;
			// Arm every clean same-CR3 slot (CPL 0, 1, 2, 3) so 3-ring guests (WinCE 0<->1<->3)
			// swap directly between disjoint exact-CPL TlbSlots without exiting Jit::run.
			let mut chosen: [Option<(usize, u64)>; 4] = [None; 4];
			let mut chosen_cr3: [Option<(u64, usize, u64, bool)>; CR3_SWAP_SLOTS] = [None; CR3_SWAP_SLOTS];
			let mut chosen_cr3_len = 0usize;
			let mut cr3_bloom = 0u64;
			if active_cpl < 4 {
				chosen[active_cpl] = Some((active_idx, tick));
			}
			// Record every valid slot belonging to this vCPU (including different CR3s
			// and dirty slots) so CB_INVLPG_PM and hle_swap_cr3 see all peer slots.
			let mut vcpu_idxs = [usize::MAX; TLB_SLOTS];
			let mut vcpu_len = 0usize;
			let mut vcpu_seen_mask = 0u64;
			let mut invlpg_all_covered = apic_id < VCPU_TRACK;
			let mut push_vcpu = |idx: usize| {
				let is_new = if idx < 64 {
					let bit = 1u64 << idx;
					let unseen = (vcpu_seen_mask & bit) == 0;
					vcpu_seen_mask |= bit;
					unseen
				} else {
					!vcpu_idxs[..vcpu_len].contains(&idx)
				};
				if is_new {
					if vcpu_len < TLB_SLOTS {
						vcpu_idxs[vcpu_len] = idx;
						vcpu_len += 1;
					} else {
						invlpg_all_covered = false;
					}
				}
			};
			push_vcpu(active_idx);
			for (i, s) in self.slots.iter().enumerate() {
				let same_vcpu = apic_id < VCPU_TRACK && (s.vcpu_mask & (1u64 << apic_id)) != 0;
				// Include dirty same_vcpu slots so hle_swap_cr3 can re-arm dirty CPL peer slots
				// (swap_active_and_cpl_slot full-flushes next.dirty on swap-in).
				if i != active_idx && s.valid && same_vcpu {
					push_vcpu(i);
				}
				if i == active_idx || !s.valid || s.jmp_gen == 0 || s.jmp_key != cur_jmp_key {
					continue;
				}
				let k = self.slot_keys[i];
				let kcpl = k.1 as usize;
				if can_swap_cr3
					&& kcpl == 0
					&& k.0 != active_cr3
					&& k.2 == cur_tlb_key.2
					&& k.3 == cur_tlb_key.3
					&& k.4 == cur_tlb_key.4
					&& k.5 == cur_tlb_key.5
					&& k.6 == cur_tlb_key.6
					&& k.7 == cur_tlb_key.7
				{
					// Allow cross-vCPU CR3 slots (hle_swap_cr3 full-flushes and adds apic_id on
					// adoption), while preferring a same_vcpu slot for the same CR3.
					let rank = (same_vcpu, s.last_used);
					let bbit = 1u64 << ((k.0 >> 12) & 63);
					let dup = if (cr3_bloom & bbit) != 0 {
						chosen_cr3[..chosen_cr3_len]
							.iter()
							.position(|e| e.is_some_and(|(cr3, _, _, _)| cr3 == k.0))
					} else {
						None
					};
					if let Some(pos) = dup {
						if chosen_cr3[pos].is_some_and(|(_, _, lu, sv)| rank > (sv, lu)) {
							chosen_cr3[pos] = Some((k.0, i, s.last_used, same_vcpu));
						}
					} else if chosen_cr3_len < CR3_SWAP_SLOTS {
						chosen_cr3[chosen_cr3_len] = Some((k.0, i, s.last_used, same_vcpu));
						chosen_cr3_len += 1;
						cr3_bloom |= bbit;
					} else if let Some((min_pos, (_, _, min_lu, min_sv))) = chosen_cr3[..chosen_cr3_len]
						.iter()
						.enumerate()
						.filter_map(|(p, e)| e.map(|v| (p, v)))
						.min_by_key(|(_, (_, _, lu, sv))| (*sv, *lu))
					{
						if rank > (min_sv, min_lu) {
							chosen_cr3[min_pos] = Some((k.0, i, s.last_used, same_vcpu));
							cr3_bloom |= bbit;
						}
					}
					continue;
				}
				// Both dirty_nonglobal and full-dirty peer slots are safe to arm because
				// swap_active_and_cpl_slot flushes them appropriately on swap-in.
				if kcpl < 4
					&& kcpl != active_cpl
					&& k.0 == cur_tlb_key.0
					&& k.2 == cur_tlb_key.2
					&& k.3 == cur_tlb_key.3
					&& k.4 == cur_tlb_key.4
					&& k.5 == cur_tlb_key.5
					&& k.6 == cur_tlb_key.6
					&& k.7 == cur_tlb_key.7
					&& chosen[kcpl].is_none_or(|(_, lu)| s.last_used > lu)
				{
					chosen[kcpl] = Some((i, s.last_used));
				}
			}
			let arm_cpl = active_cpl < 4 && chosen.iter().enumerate().any(|(c, v)| c != active_cpl && v.is_some());
			if arm_cpl {
				for (c, v) in chosen.iter().enumerate() {
					if c != active_cpl && let Some((pidx, _)) = *v {
						self.slots[pidx].last_used = tick;
						if apic_id < VCPU_TRACK {
							self.slots[pidx].vcpu_mask |= 1u64 << apic_id;
						}
						push_vcpu(pidx);
					}
				}
			}
			// Derive all slot pointers from one base pointer; deduplicated indices guarantee zero aliasing.
			let slots_base = self.slots.as_mut_ptr();
			if arm_cpl {
				for (c, v) in chosen.iter().enumerate() {
					if let Some((idx, _)) = *v {
						self.ctx.cpl_slots[c] = unsafe { slots_base.add(idx) };
						self.ctx.cpl_slot_idxs[c] = idx;
					}
				}
			}
			if can_swap_cr3 && (active_cpl == 0 || chosen[0].is_some()) {
				self.ctx.active_slot_ptr = unsafe { slots_base.add(active_idx) };
				self.ctx.active_slot_cr3 = active_cr3;
				self.ctx.slots_base = slots_base;
				self.ctx.slots_len = self.slots.len();
				let mut count = 0usize;
				for entry in chosen_cr3[..chosen_cr3_len].iter().flatten() {
					self.ctx.cr3_slots[count] = Cr3SlotEntry { cr3: entry.0, idx: entry.1, ptr: unsafe { slots_base.add(entry.1) } };
					count += 1;
				}
				self.ctx.cr3_slot_count = count;
			}
			for j in 0..vcpu_len {
				let idx = vcpu_idxs[j];
				self.ctx.vcpu_slots[j] = unsafe { slots_base.add(idx) };
				self.ctx.vcpu_slot_idxs[j] = idx;
			}
			self.ctx.vcpu_slot_len = vcpu_len;
			self.ctx.invlpg_all_covered = invlpg_all_covered;
			self.arm_cache_key = want_arm_key;
		}
		self.ctx.cr0_swapped = false;
		self.ctx.cr0_active_slot = std::ptr::null_mut();
		self.ctx.cr0_peer_slot = std::ptr::null_mut();
		self.ctx.cr0_peer_idx = usize::MAX;
		self.ctx.cr0_active_cr0 = u64::MAX;
		self.ctx.cr0_peer_cr0 = u64::MAX;
		self.ctx.cr0_code_watch = std::ptr::null_mut();
		self.ctx.cr0_code_watch_pages = 0;
		if mode_bits == 16
			&& cpu.sys.cpl == 0
			&& !use_fastmem
			&& board.hw.chip.a20
			&& !board.hw.ram.is_empty()
			&& !board.display_resize.has_active_traps()
			&& !board.win30_display_resize.is_active()
		{
			let pg_pe = cur_tlb_key.2 & (CR0_PE | CR0_PG);
			let peer_cr0 = if pg_pe == (CR0_PE | CR0_PG) {
				Some(cur_tlb_key.2 & !(CR0_PE | CR0_PG))
			} else if pg_pe == 0 {
				Some(cur_tlb_key.2 | (CR0_PE | CR0_PG))
			} else {
				None
			};
			if let Some(peer_tlb_cr0) = peer_cr0 {
				let peer_jmp_key = (cur_jmp_key.0, cur_jmp_key.1 ^ 4, 16, cur_jmp_key.3);
				let mut best: Option<(usize, u64)> = None;
				for (i, s) in self.slots.iter().enumerate() {
					if i == active_idx || !s.valid || s.dirty || s.dirty_nonglobal || s.jmp_gen == 0 || s.jmp_key != peer_jmp_key {
						continue;
					}
					let k = self.slot_keys[i];
					if k.0 == cur_tlb_key.0
						&& k.1 == 0
						&& k.2 == peer_tlb_cr0
						&& k.3 == cur_tlb_key.3
						&& k.4 == cur_tlb_key.4
						&& k.5 == cur_tlb_key.5
						&& k.6 == cur_tlb_key.6
						&& k.7 == cur_tlb_key.7
						&& best.is_none_or(|(_, lu)| s.last_used > lu)
					{
						best = Some((i, s.last_used));
					}
				}
				if let Some((peer_idx, _)) = best {
					let pages = board.hw.ram.len().div_ceil(0x1000);
					let need_bytes = pages.div_ceil(8);
					if self.code_watch.len() < need_bytes {
						self.code_watch.resize(need_bytes, 0);
					}
					let slots_base = self.slots.as_mut_ptr();
					self.ctx.cr0_active_slot = unsafe { slots_base.add(active_idx) };
					self.ctx.cr0_peer_slot = unsafe { slots_base.add(peer_idx) };
					self.ctx.cr0_peer_idx = peer_idx;
					self.ctx.cr0_active_cr0 = cur_tlb_key.2;
					self.ctx.cr0_peer_cr0 = peer_tlb_cr0;
					self.ctx.cr0_code_watch = self.code_watch.as_mut_ptr();
					self.ctx.cr0_code_watch_pages = pages as u64;
				}
			}
		}
		self.ctx.exec_code_page_cache = self.code_page_cache.as_mut_ptr();
		st.bus_ctx = &mut *self.ctx as *mut Ctx as *mut c_void;
		let prev_cpl = st.cpl;
		let t_run = if let Some(t0) = t_exec {
			let now = std::time::Instant::now();
			self.perf_setup_ns = self.perf_setup_ns.saturating_add(now.duration_since(t0).as_nanos() as u64);
			Some(now)
		} else {
			None
		};
		let prev_active_idx = self.active_slot;
		let entry_cr0 = cpu.sys.cr0;
		self.ctx.cr0_pg_toggled = false;
		let jit = self.jit.as_mut().unwrap();
		let exit = jit.run(st);
		self.active_slot = self.ctx.active_slot_idx;
		let cr3_swapped_nonglobal = self.ctx.cr3_swapped_nonglobal;
		self.ctx.cr3_swapped_nonglobal = false;
		let flush_all_vcpu_slots = self.ctx.flush_all_vcpu_slots;
		self.ctx.flush_all_vcpu_slots = false;
		let cr0_swapped = self.ctx.cr0_swapped;
		self.ctx.cr0_swapped = false;
		let cr0_pg_changed = self.ctx.cr0_pg_toggled || ((entry_cr0 ^ st.cr0) & CR0_PG) != 0;
		self.ctx.cr0_pg_toggled = false;
		self.ctx.cr0_active_slot = std::ptr::null_mut();
		self.ctx.cr0_peer_slot = std::ptr::null_mut();
		self.ctx.cr0_peer_idx = usize::MAX;
		self.ctx.cr0_active_cr0 = u64::MAX;
		self.ctx.cr0_peer_cr0 = u64::MAX;
		self.ctx.cr0_code_watch = std::ptr::null_mut();
		self.ctx.cr0_code_watch_pages = 0;
		if self.ctx.active_slot_idx != prev_active_idx || cr3_swapped_nonglobal || flush_all_vcpu_slots || cr0_swapped || cr0_pg_changed || st.cpl != prev_cpl {
			self.arm_cache_key = None;
		}
		if self.arm_cache_key.is_none() {
			self.ctx.cpl_slots = [std::ptr::null_mut(); 4];
			self.ctx.cpl_slot_idxs = [usize::MAX; 4];
			self.ctx.cr3_slot_count = 0;
			self.ctx.vcpu_slot_len = 0;
			self.ctx.invlpg_all_covered = false;
			self.ctx.active_slot_ptr = std::ptr::null_mut();
			self.ctx.active_slot_cr3 = u64::MAX;
			self.ctx.slots_base = std::ptr::null_mut();
			self.ctx.slots_len = 0;
		}
		#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
		{
			self.ctx.fastmem_arena = std::ptr::null_mut();
			self.ctx.fastmem_trap = std::ptr::null_mut();
		}
		let t_post = if let Some(tr) = t_run {
			let now = std::time::Instant::now();
			self.perf_run_ns = self.perf_run_ns.saturating_add(now.duration_since(tr).as_nanos() as u64);
			self.perf_calls = self.perf_calls.saturating_add(1);
			Some(now)
		} else {
			None
		};
		self.ctx.exec_code_page_cache = std::ptr::null_mut();
		let exit_cause = jit.last_exit_cause();
		let exit_rip = st.rip;
		let cpl_changed = st.cpl != prev_cpl;
		st.xmm_ptr = std::ptr::null_mut();
		st.ymmh_ptr = std::ptr::null_mut();
		let mut new_code_pages = std::mem::take(&mut self.ctx.new_code_pages);
		let new_blocks = jit.take_new_blocks();
		for (page, off, n) in new_blocks {
			let m = self.ctx.code_map.entry(page).or_insert_with(|| Box::new([0u64; 64]));
			let is_new = m.iter().all(|&w| w == 0);
			mark(m, off as usize, n as usize);
			board.hw.watch_code_page(page);
			if is_new {
				new_code_pages.push(page);
			}
		}
		if !new_code_pages.is_empty() {
			// Skip mprotect calls in paged mode where fastmem is inactive; ensure_fastmem
			// re-protects code_map if the guest later drops back to unpaged flat mode.
			#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
			if !use_fastmem && self.fastmem_arena.is_some() {
				self.fastmem_in_sync = false;
			}
			for &page in &new_code_pages {
				Self::set_code_watch(&mut self.code_watch, page, true);
				#[cfg(all(unix, target_os = "linux", target_arch = "x86_64"))]
				if use_fastmem
					&& let (Some(trap), Some(arena)) = (self.fastmem_trap.as_mut(), self.fastmem_arena.as_mut())
				{
					let _ = trap.protect_page(arena, page);
				}
			}
		}
		if !new_code_pages.is_empty() && !board.hw.ram.is_empty() {
			let ram_base = board.hw.ram.as_ptr() as u64;
			let active_slot = self.active_slot;
			let active_w_len = self.ctx.tlb_w_len;
			let active_w_dirty = &*self.ctx.tlb_w_dirty;
			for (si, s) in self.slots.iter_mut().enumerate() {
				if !s.valid || s.dirty {
					continue;
				}
				let (w_len, w_dirty) = if si == active_slot {
					(active_w_len, active_w_dirty)
				} else {
					(s.tlb_w_len, &*s.tlb_w_dirty)
				};
				if w_len > TLB_DIRTY_CAP {
					for e in s.tlb_w.iter_mut() {
						if e.tag != u64::MAX {
							let hp = e.tag.wrapping_add(e.addend);
							if new_code_pages.iter().any(|&pg| ram_base.wrapping_add(pg) == hp) {
								e.tag = u64::MAX;
							}
						}
					}
				} else {
					for &idx in &w_dirty[..w_len] {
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
		// Avoid touching the shared STATS cache line with 0-delta LOCK XADD RMWs on steady-state exits.
		let ah = jit.stats.aot_hits;
		if ah != self.aot_hits_seen {
			STATS.aot_hits.store(ah, Ordering::Relaxed);
			self.aot_hits_seen = ah;
		}
		let ins_ns = jit.stats.finalize_ns;
		if ins_ns != self.install_ns_seen {
			STATS.install_ns.store(ins_ns, Ordering::Relaxed);
			self.install_ns_seen = ins_ns;
		}
		let ad_ns = jit.stats.aot_decode_ns;
		if ad_ns != self.aot_decode_ns_seen {
			STATS.aot_decode_ns.fetch_add(ad_ns - self.aot_decode_ns_seen, Ordering::Relaxed);
			self.aot_decode_ns_seen = ad_ns;
		}
		let pending_aot = jit.aot_pending();
		let (b, ns, wns) = (jit.stats.blocks, jit.stats.compile_ns, jit.stats.worker_compile_ns);
		if b != self.blocks_seen {
			STATS.blocks.fetch_add(b - self.blocks_seen, Ordering::Relaxed);
			self.blocks_seen = b;
		}
		if ns != self.compile_ns_seen {
			STATS.compile_ns.fetch_add(ns - self.compile_ns_seen, Ordering::Relaxed);
			self.compile_ns_seen = ns;
		}
		if wns != self.worker_compile_ns_seen {
			STATS.worker_compile_ns.fetch_add(wns - self.worker_compile_ns_seen, Ordering::Relaxed);
			self.worker_compile_ns_seen = wns;
		}
		let retired = (max as i64 - st.budget) as u64;
		if self.profile {
			self.exit_runs += 1;
			self.exit_retired_sum += retired;
			self.budget_sum += max;
			if max < self.budget_min {
				self.budget_min = max;
			}
			if max > self.budget_max {
				self.budget_max = max;
			}
			if cpl_changed {
				self.cpl_switches += 1;
			}
			let mut label = std::mem::take(&mut self.exit_label_buf);
			label.clear();
			if cpl_changed {
				let _ = write!(&mut label, "{exit:?}/{exit_cause:?}(cpl:{prev_cpl}->{})", st.cpl);
			} else {
				let _ = write!(&mut label, "{exit:?}/{exit_cause:?}");
			}
			if let Some(cnt) = self.exit_reasons.get_mut(label.as_str()) {
				*cnt += 1;
			} else {
				self.exit_reasons.insert(label.clone(), 1);
			}
			*self.exit_rips.entry(exit_rip).or_default() += 1;
			let causes = self.exit_rip_causes.entry(exit_rip).or_default();
			if let Some(cnt) = causes.get_mut(label.as_str()) {
				*cnt += 1;
			} else {
				causes.insert(label.clone(), 1);
			}
			self.exit_label_buf = label;
			if matches!(exit, crate::Exit::Fault(6)) && self.exit_rips.get(&exit_rip).copied() == Some(1) {
				let mut b = [0u8; 15];
				let lin = if st.mode == 64 { st.rip } else { st.seg_base[vibe_cpu::CS].wrapping_add(st.rip) & 0xFFFF_FFFF };
				let phys = unsafe { code_xlate(st.bus_ctx, lin) };
				if phys != u64::MAX {
					board.read(phys, &mut b);
					let ins = iced_x86::Decoder::new(st.mode, &b, 0).decode();
					eprintln!("[jit-fault6] rip=0x{exit_rip:x} mode={} cpl={} cs=0x{:x} efer=0x{:x} cr0=0x{:x} cr4=0x{:x} code={:?} bytes={:02x?}", st.mode, st.cpl, st.seg_sel[vibe_cpu::CS], st.efer, st.cr0, st.cr4, ins.code(), &b[..ins.len().max(4).min(15)]);
				}
			}
		}
		let is_budget_tail = matches!(exit, crate::Exit::Budget)
			&& matches!(exit_cause, crate::ExitCause::BudgetJmpCacheTooBig | crate::ExitCause::BudgetBlockTooBig);
		let rem = st.budget.max(0) as u64;
		// Yield only when a small budget tail remains so tiny slices with large blocks still make progress.
		self.last_budget_tail = is_budget_tail && max > 0 && rem > 0 && rem <= 256;
		let pending_invlpg = self.ctx.invlpg_pending_va.take();
		if retired == 0 {
			let action = if !self.ever_paged && (cpu.sys.cr0 & CR0_PE) == 0 {
				PendingTlbAction::None
			} else {
				Self::classify_interp_tlb_action(cpu, board)
			};
			let (tail_skip_len, tail_skip_left) = if is_budget_tail && max > 0 {
				(max.saturating_add(1), max.min(8) as u8)
			} else {
				(0, 0)
			};
			if self.ever_paged || action != PendingTlbAction::None || tail_skip_left > 0 {
				if apic_id < VCPU_TRACK {
					self.vcpu_pending[apic_id] = VcpuPending {
						pending: true,
						prev_cr0_pg: (cpu.sys.cr0 & CR0_PG) != 0,
						action,
						last_icount: cpu.sys.icount,
						tail_skip_len,
						tail_skip_left,
					};
				} else {
					self.overflow_pending = true;
				}
			}
			self.interp_steps_local = self.interp_steps_local.wrapping_add(1);
			if self.interp_steps_local >= 256 {
				STATS.interp_steps.fetch_add(self.interp_steps_local, Ordering::Relaxed);
				self.interp_steps_local = 0;
			}
			self.last_exec_hit_jit = false;
			// Never cache Exit::Budget in misses_fast: BudgetJmpCacheTooBig clears self.cold and
			// BudgetBlockTooBig leaves it false, so miss_is_stable() would ban a hot block for 256 steps.
			if !matches!(exit, crate::Exit::Budget) && let Some(j) = &self.jit {
				let (tag, miss_slot) = miss_key.unwrap_or_else(|| (Self::miss_tag(cpu, lin), Self::miss_slot_of(lin)));
				let cached_action = CachedTlbAction::from_pending(action);
				let invlpg = matches!(action, PendingTlbAction::Invlpg(_));
				if j.miss_is_stable() {
					let queued = j.was_queued();
					// Match try_miss_fast(): Unsupported (!queued) entries compare against inval_generation().
					self.misses_fast[miss_slot] = MissFast {
						tag,
						epoch: if queued { j.generation() } else { j.inval_generation() },
						left: if invlpg { 0 } else { 256 },
						skipped: 0,
						action: cached_action,
						cold: false,
						queued,
					};
				} else if !self.profile_misses && max > 0 {
					self.misses_fast[miss_slot] = MissFast {
						tag,
						epoch: j.inval_generation(),
						// Cap cached cold skip window only during in_flight backpressure so steady-state
						// HOT=64 cold boots and volatile SMC pages keep their full skip window.
						left: if invlpg {
							0
						} else if j.is_backpressured() {
							j.cold_remaining().min(15)
						} else {
							j.cold_remaining()
						},
						skipped: 0,
						action: cached_action,
						cold: true,
						queued: false,
					};
				}
			}
			if self.profile_misses {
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
			if let Some(va) = pending_invlpg {
				self.invlpg_all_vcpu_slots(cpu.sys.apic_id as usize, va);
			}
			if let Some(tp) = t_post {
				let now = std::time::Instant::now();
				self.perf_post_ns = self.perf_post_ns.saturating_add(now.duration_since(tp).as_nanos() as u64);
				if let Some(t0) = t_exec {
					self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(now.duration_since(t0).as_nanos() as u64);
				}
			}
			return None;
		}
		// Skip arming tail_skip when take_budget_tail_yield() already ends the slice cleanly
		// (741K+ BudgetJmpCacheTooBig exits per 10 s on winxp-x64 IE warm).
		if is_budget_tail && !self.last_budget_tail && apic_id < VCPU_TRACK {
			let rem = st.budget.max(0) as u64;
			if rem > 0 {
				let vp = &mut self.vcpu_pending[apic_id];
				vp.tail_skip_len = rem.saturating_add(1);
				vp.tail_skip_left = rem.min(8) as u8;
			}
		}
		cpu.gpr = st.gpr;
		cpu.rip = st.rip;
		cpu.rflags = st.flags();
		if st.mode != 64 {
			cpu.seg[vibe_cpu::CS].selector = st.seg_sel[vibe_cpu::CS];
			cpu.seg[vibe_cpu::CS].base = st.seg_base[vibe_cpu::CS];
			cpu.seg[SS].selector = st.seg_sel[SS];
			cpu.seg[SS].base = st.seg_base[SS];
		} else if st.cpl as u8 != cpu.sys.cpl
			|| st.seg_sel[vibe_cpu::CS] != cpu.seg[vibe_cpu::CS].selector
			|| st.seg_sel[SS] != cpu.seg[SS].selector
		{
			let new_cpl = st.cpl as u8;
			cpu.sys.cpl = new_cpl;
			let (cs_attr, ss_attr) = if new_cpl == 0 { (0xA9Bu16, 0xC93u16) } else { (0xAFBu16, 0xCF3u16) };
			cpu.seg[vibe_cpu::CS] = vibe_cpu::Segment {
				selector: st.seg_sel[vibe_cpu::CS],
				base: 0,
				limit: 0xFFFF_FFFF,
				big: cs_attr & 0x400 != 0,
			};
			cpu.sys.seg_attr[vibe_cpu::CS] = cs_attr;
			cpu.seg[SS] = vibe_cpu::Segment {
				selector: st.seg_sel[SS],
				base: 0,
				limit: 0xFFFF_FFFF,
				big: ss_attr & 0x400 != 0,
			};
			cpu.sys.seg_attr[SS] = ss_attr;
		}
		cpu.seg[vibe_cpu::FS].base = st.seg_base[vibe_cpu::FS];
		cpu.seg[vibe_cpu::GS].base = st.seg_base[vibe_cpu::GS];
		cpu.sys.kernel_gs_base = st.kernel_gs_base;
		cpu.sys.cr0 = st.cr0;
		if st.cr8 != cpu.sys.cr8 {
			cpu.sys.cr8 = st.cr8;
			// Sync BSP/AP lapic.cr8 on JIT CR8 writes only, so APIC TPR MMIO writes stay intact.
			if cpu.mode == Mode::Bits64 {
				let cr8 = (st.cr8 & 0xF) as u8;
				if board.hw.active_cpu == 0 {
					board.hw.lapic.set_tpr_from_cr8(cr8 as u32);
				} else {
					board.hw.ap_lapics[board.hw.active_cpu - 1].set_tpr_from_cr8(cr8 as u32);
				}
			}
		}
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
		let cr3_dirty = st.cr3_dirty != 0;
		let new_cr3 = st.cr3;
		if cr3_dirty {
			st.cr3_dirty = 0;
		}
		let new_cr4 = st.cr4;
		let cr4_changed = new_cr4 != cpu.sys.cr4;
		let cr4_tlb_changed = cr4_changed && ((cpu.sys.cr4 ^ new_cr4) & CR4_TLB_MASK) != 0;
		if cr4_changed {
			cpu.sys.cr4 = new_cr4;
		}
		cpu.sys.icount = cpu.sys.icount.wrapping_add(retired);
		cpu.sys.inhibit = st.inhibit != 0;
		self.jit_insns_local = self.jit_insns_local.wrapping_add(retired);
		if self.jit_insns_local >= (1 << 20) {
			STATS.jit_insns.fetch_add(self.jit_insns_local, Ordering::Relaxed);
			self.jit_insns_local = 0;
		}
		if cr4_tlb_changed {
			let apic_id = cpu.sys.apic_id as usize;
			if cr3_dirty || new_cr3 != cpu.sys.cr3 {
				cpu.sys.cr3 = new_cr3;
			}
			cpu.sys.flush_tlb();
			self.flush_active_slot();
			if apic_id < VCPU_TRACK {
				self.mark_vcpu_slots_dirty(apic_id);
			}
		} else if cr3_dirty || new_cr3 != cpu.sys.cr3 {
			let apic_id = cpu.sys.apic_id as usize;
			cpu.sys.cr3 = new_cr3;
			if cpu.sys.cr4 & CR4_PGE != 0 {
				cpu.sys.flush_tlb_nonglobal();
				let _ = self.flush_active_slot_nonglobal();
				if apic_id < VCPU_TRACK {
					self.mark_vcpu_slots_nonglobal_dirty(apic_id);
				}
			} else {
				cpu.sys.flush_tlb();
				self.flush_active_slot();
				if apic_id < VCPU_TRACK {
					self.mark_vcpu_slots_dirty(apic_id);
				}
			}
		} else if flush_all_vcpu_slots {
			let apic_id = cpu.sys.apic_id as usize;
			if apic_id < VCPU_TRACK {
				let bit = 1u64 << apic_id;
				let active = self.active_slot;
				for (i, s) in self.slots.iter_mut().enumerate() {
					if i != active && (s.vcpu_mask & bit) != 0 {
						s.dirty = true;
					}
				}
			} else {
				self.mark_all_slots_dirty();
			}
			self.invalidate_code_page_cache();
		} else if cr3_swapped_nonglobal {
			let apic_id = cpu.sys.apic_id as usize;
			if apic_id < VCPU_TRACK {
				let bit = 1u64 << apic_id;
				let active = self.active_slot;
				for (i, s) in self.slots.iter_mut().enumerate() {
					if i != active && (s.vcpu_mask & bit) != 0 {
						s.dirty_nonglobal = true;
					}
				}
			}
			self.invalidate_code_page_cache();
		}
		if cr0_pg_changed {
			// hle_pm_step updates cpu.sys.cr0 inside jit.run without returning None, so
			// post-run must mark every paged slot dirty while keeping unpaged slots warm.
			let apic_id = cpu.sys.apic_id as usize;
			self.mark_vcpu_slots_paged_dirty(apic_id);
		}
		if let Some(va) = pending_invlpg {
			self.invlpg_all_vcpu_slots(cpu.sys.apic_id as usize, va);
		}
		// Prime misses_fast after a non-empty run that exited on Exit::Cold(BlockCold,
		// BlockQueued, or BlockInterior) so the next execute() skips translate_code_page and
		// precheck_machine until heat reaches hot or a worker finishes compiling.
		let mut primed_cold_miss = false;
		if !self.profile_misses && max > 0 && matches!(exit, crate::Exit::Cold) {
			if matches!(exit_cause, crate::ExitCause::BlockCold) {
				let cold_info = self.jit.as_ref().map(|j| (j.cold_remaining(), j.inval_generation(), j.is_backpressured()));
				if let Some((cold_left, epoch, backpressured)) = cold_info
					&& cold_left > 0
				{
					let exit_lin = {
						let l = cpu.seg[vibe_cpu::CS].base.wrapping_add(cpu.rip);
						if cpu.mode == Mode::Bits64 { l } else { l & 0xFFFF_FFFF }
					};
					let tag = Self::miss_tag(cpu, exit_lin);
					let miss_slot = Self::miss_slot_of(exit_lin);
					let prev = self.misses_fast[miss_slot];
					// Preserve uncollected skipped heat when prev.left == 0 so compiled fallthroughs
					// do not reset a cold block back to left=cold_left, skipped=0 before precheck drains it.
					if prev.tag != tag || prev.epoch != epoch || !prev.cold || (prev.left == 0 && prev.skipped == 0) {
						let action = self.classify_tlb_action_fast(cpu, board);
						let invlpg = matches!(action, PendingTlbAction::Invlpg(_));
						self.misses_fast[miss_slot] = MissFast {
							tag,
							epoch,
							// Cap cached cold skip window only during in_flight backpressure so steady-state
							// HOT=64 cold boots and volatile SMC pages keep their full skip window.
							left: if invlpg {
								0
							} else if backpressured {
								cold_left.min(15)
							} else {
								cold_left
							},
							skipped: 0,
							action: CachedTlbAction::from_pending(action),
							cold: true,
							queued: false,
						};
						primed_cold_miss = true;
					}
				}
			} else if matches!(exit_cause, crate::ExitCause::BlockQueued | crate::ExitCause::BlockInterior)
				&& let Some(epoch) = self.jit.as_ref().map(|j| j.generation())
			{
				let exit_lin = {
					let l = cpu.seg[vibe_cpu::CS].base.wrapping_add(cpu.rip);
					if cpu.mode == Mode::Bits64 { l } else { l & 0xFFFF_FFFF }
				};
				let tag = Self::miss_tag(cpu, exit_lin);
				let miss_slot = Self::miss_slot_of(exit_lin);
				let prev = self.misses_fast[miss_slot];
				if prev.tag != tag || prev.epoch != epoch || prev.cold || !prev.queued {
					let action = self.classify_tlb_action_fast(cpu, board);
					let invlpg = matches!(action, PendingTlbAction::Invlpg(_));
					self.misses_fast[miss_slot] = MissFast {
						tag,
						epoch,
						left: if invlpg { 0 } else { 256 },
						skipped: 0,
						action: CachedTlbAction::from_pending(action),
						cold: false,
						queued: true,
					};
					primed_cold_miss = true;
				}
			}
		}
		if let Some(tp) = t_post {
			let now = std::time::Instant::now();
			self.perf_post_ns = self.perf_post_ns.saturating_add(now.duration_since(tp).as_nanos() as u64);
			self.perf_retired = self.perf_retired.saturating_add(retired);
			if let Some(t0) = t_exec {
				self.perf_total_exec_ns = self.perf_total_exec_ns.saturating_add(now.duration_since(t0).as_nanos() as u64);
			}
		}
		if pending_aot >= AOT_WRITE_EVERY {
			self.flush_interp_steps();
			self.enqueue_aot();
		}
		// Allow try_miss_fast on the next execute() when Exit::Cold primed misses_fast.
		self.last_exec_hit_jit = !primed_cold_miss;
		Some(retired)
	}

	fn take_budget_tail_yield(&mut self) -> bool {
		std::mem::take(&mut self.last_budget_tail)
	}

	fn take_host_stall_ns(&mut self) -> u64 {
		let mut ns = std::mem::take(&mut self.host_stall_ns);
		if let Some(j) = self.jit.as_mut() {
			ns = ns.saturating_add(j.take_host_stall_ns());
		}
		ns
	}

	fn jit_warmup_active(&self) -> bool {
		self.jit.as_ref().is_some_and(|j| j.in_flight() > 0)
	}

	fn flush_stats(&mut self) {
		self.flush_interp_steps();
	}
}

/// Returns `(min_offset, max_offset)` for a non-64-bit segment. Not-present segments in protected
/// mode return `(1, 0)` so every offset fails the bounds check and falls back to `#GP(0)`/`#SS(0)`.
/// Expand-down data segments (`attr & 0x1C == 0x14`, used by Win98/WinMe Ring 3) allow offsets
/// strictly above `limit` up to `0xFFFF` (16-bit) or `0xFFFF_FFFF` (32-bit).
#[inline(always)]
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
		// At 0x11_2000: clts (0F 06); wbinvd (0F 09); mov eax, [0x12_0000]; ud2
		let code2 = [0x0F, 0x06, 0x0F, 0x09, 0x8B, 0x04, 0x25, 0x00, 0x00, 0x12, 0x00, 0x0F, 0x0B];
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
		// Next execute at wbinvd -> returns None (non-TLB-flushing).
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), None);
		let _ = cpu.run_step(&mut m.board); // wbinvd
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
		// Data-only invlpg [0x12_0000] stays inside Jit::run (CB_INVLPG_PM returns 1),
		// preserving jmp_gen and executing the following mov eax, [0x12_0000] in one call.
		// Slot 0 starts invalid (valid=false, jmp_gen=1) and bumps once on initial setup (1->2).
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(3));
		assert!(ex.slots[ex.active_slot].valid);
		let gen_after_data_invlpg = ex.slots[ex.active_slot].jmp_gen;
		assert_eq!(ex.slots[ex.active_slot].tlb_r[r_idx].tag, 0x12_0000);
		// Re-running on the already-valid slot confirms CB_INVLPG_PM leaves jmp_gen unchanged.
		cpu.rip = 0x11_0000;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(3));
		assert_eq!(ex.slots[ex.active_slot].jmp_gen, gen_after_data_invlpg);
		assert_eq!(ex.slots[ex.active_slot].tlb_r[r_idx].tag, 0x12_0000);

		// Executable-page invlpg [0x11_0000] MUST exit with code 2 and bump jmp_gen.
		let code_inv = [0x0F, 0x01, 0x3C, 0x25, 0x00, 0x00, 0x11, 0x00, 0x90, 0x0F, 0x0B];
		m.board.hw.ram[0x11_1000..0x11_1000 + code_inv.len()].copy_from_slice(&code_inv);
		cpu.rip = 0x11_1000;
		let gen_before_code_invlpg = ex.slots[ex.active_slot].jmp_gen;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1));
		assert_ne!(ex.slots[ex.active_slot].jmp_gen, gen_before_code_invlpg);

		// Multi-CR3: add a second valid non-dirty slot for apic_id 0 with 0x12_0000 cached.
		let mut other_slot = TlbSlot::new();
		other_slot.valid = true;
		other_slot.vcpu_mask = 1u64 << (cpu.sys.apic_id as usize);
		other_slot.tlb_r[r_idx].tag = 0x12_0000;
		let other_gen = other_slot.jmp_gen;
		ex.slots.push(other_slot);
		ex.slot_keys.push((0x99_0000, 0, 0, 0, 0, true, 0, 0));
		let other_idx = ex.slots.len() - 1;
		// Clear arm_cache_key after injecting a synthetic slot directly into ex.slots.
		ex.arm_cache_key = None;
		cpu.rip = 0x11_0000;
		let gen_before_multi = ex.slots[ex.active_slot].jmp_gen;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(3));
		assert_eq!(ex.slots[ex.active_slot].jmp_gen, gen_before_multi);
		assert_eq!(ex.slots[other_idx].jmp_gen, other_gen);
		assert_ne!(ex.slots[other_idx].tlb_r[r_idx].tag, 0x12_0000);

		// Now test MOV CR3 with the SAME CR3 value: CB_SWAP_CR3 runs in-place when CR4.PGE=1
		// (flushing non-global entries and chaining to nop -> ud2, retiring 2 instructions).
		let gen_before_cr3 = ex.slots[ex.active_slot].jmp_gen;
		cpu.rip = 0x11_2000;
		cpu.gpr[0] = 0x10_0000;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(2));
		assert_ne!(ex.slots[ex.active_slot].jmp_gen, gen_before_cr3);
	}

	#[test]
	fn mov_cr3_with_pge_preserves_global_entries_and_cr4_bumps_global_epoch() {
		let mut m = setup_paged_machine(1);
		// Mark code page 0x11_0000, 0x11_2000 and data page 0x12_0000 as Global (PTE.G = 0x100);
		// leave 0x12_1000 non-global.
		for pg in [0x11_0usize, 0x11_2usize, 0x12_0usize] {
			let off = 0x10_3000 + pg * 8;
			let mut buf = [0u8; 8];
			buf.copy_from_slice(&m.board.hw.ram[off..off + 8]);
			let pte = u64::from_le_bytes(buf) | 0x100;
			m.board.hw.ram[off..off + 8].copy_from_slice(&pte.to_le_bytes());
		}
		// 0x11_0000: mov eax, [0x12_0000]; ud2
		let code_global = [0x8B, 0x04, 0x25, 0x00, 0x00, 0x12, 0x00, 0x0F, 0x0B];
		m.board.hw.ram[0x11_0000..0x11_0000 + code_global.len()].copy_from_slice(&code_global);
		// 0x11_2000: mov cr3, rax; nop; ud2
		let code_cr3 = [0x0F, 0x22, 0xD8, 0x90, 0x0F, 0x0B];
		m.board.hw.ram[0x11_2000..0x11_2000 + code_cr3.len()].copy_from_slice(&code_cr3);
		// 0x11_2010: mov cr4, rax; nop; ud2
		let code_cr4 = [0x0F, 0x22, 0xE0, 0x90, 0x0F, 0x0B];
		m.board.hw.ram[0x11_2010..0x11_2010 + code_cr4.len()].copy_from_slice(&code_cr4);

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let mut cpu = Cpu::new(Mode::Bits64);
		init_64_cpu(&mut cpu, 0, 0x10_0000, 0, 0x11_0000);

		let g_idx = ((0x12_0000u64 >> 12) & TLB_MASK) as usize;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1));
		assert_eq!(ex.slots[ex.active_slot].tlb_r[g_idx].tag, 0x12_0000);
		assert!(JitExecutor::is_global_bit(&ex.slots[ex.active_slot].tlb_r_global, g_idx));
		let gen_before = ex.slots[ex.active_slot].jmp_gen;
		let global_epoch_before = ex.slots[ex.active_slot].global_epoch;

		// MOV CR3 with CR4.PGE=1 and only global entries cached runs in-JIT via CB_SWAP_CR3,
		// executing mov cr3, rax + nop and keeping both TLB and epochs intact.
		cpu.rip = 0x11_2000;
		cpu.gpr[0] = 0x10_0000;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(2));
		assert_eq!(ex.slots[ex.active_slot].tlb_r[g_idx].tag, 0x12_0000);
		assert_eq!(ex.slots[ex.active_slot].jmp_gen, gen_before);
		assert_eq!(ex.slots[ex.active_slot].global_epoch, global_epoch_before);

		// Add a non-global read (0x12_1000) and run MOV CR3 again: global stays, non-global drops.
		let ng_idx = ((0x12_1000u64 >> 12) & TLB_MASK) as usize;
		let code_ng = [0x8B, 0x04, 0x25, 0x00, 0x10, 0x12, 0x00, 0x0F, 0x0B];
		m.board.hw.ram[0x11_0020..0x11_0020 + code_ng.len()].copy_from_slice(&code_ng);
		cpu.rip = 0x11_0020;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1));
		assert_eq!(ex.slots[ex.active_slot].tlb_r[g_idx].tag, 0x12_0000);
		assert_eq!(ex.slots[ex.active_slot].tlb_r[ng_idx].tag, 0x12_1000);
		assert!(!JitExecutor::is_global_bit(&ex.slots[ex.active_slot].tlb_r_global, ng_idx));

		cpu.rip = 0x11_2000;
		cpu.gpr[0] = 0x10_0000;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(2));
		assert_eq!(ex.slots[ex.active_slot].tlb_r[g_idx].tag, 0x12_0000);
		assert_eq!(ex.slots[ex.active_slot].tlb_r[ng_idx].tag, u64::MAX);
		assert_ne!(ex.slots[ex.active_slot].jmp_gen, gen_before);
		assert_eq!(ex.slots[ex.active_slot].global_epoch, global_epoch_before);

		// MOV CR4 (toggling CR4.PGE off) bumps global_epoch and drops the global entry too.
		cpu.rip = 0x11_2010;
		cpu.gpr[0] = cpu.sys.cr4 & !CR4_PGE;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 100), Some(1));
		assert_ne!(ex.slots[ex.active_slot].global_epoch, global_epoch_before);
		assert_eq!(ex.slots[ex.active_slot].tlb_r[g_idx].tag, u64::MAX);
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

	#[test]
	fn jit_real_mode_first_run_smc_marks_code_map() {
		let mut m = setup_paged_machine(1);
		let cs: u16 = 0x1000;
		let base = (cs as usize) << 4;
		// 16-bit real-mode self-modifying loop modeled after Win 1.01 EGA.DRV BitBlt:
		//   0: mov al, 0x05            (B0 05)      ; patched at offset +1 by offset +2
		//   2: inc byte ptr cs:[1]     (2E FE 06 01 00)
		//   7: add bx, ax              (01 C3)
		//   9: loop 0                  (E2 F5)
		//   b: hlt                     (F4)
		let code: [u8; 12] = [0xB0, 0x05, 0x2E, 0xFE, 0x06, 0x01, 0x00, 0x01, 0xC3, 0xE2, 0xF5, 0xF4];
		m.board.hw.ram[base..base + code.len()].copy_from_slice(&code);

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let mut cpu = Cpu::new(Mode::Bits16);
		cpu.sys.cr0 = 0;
		cpu.seg[vibe_cpu::CS].selector = cs;
		cpu.seg[vibe_cpu::CS].base = base as u64;
		cpu.seg[vibe_cpu::CS].limit = 0xFFFF;
		cpu.rip = 0;
		cpu.gpr[1] = 3; // cx = 3 iterations -> al = 5, 6, 7 -> bx = 18
		cpu.gpr[3] = 0; // bx = 0

		// Step interpreter once so the next run hits the JIT immediately on its first install.
		let _ = ex.execute(&mut cpu, &mut m.board, 20);
		assert!(ex.ctx.code_map.contains_key(&(base as u64)));
		let map = &ex.ctx.code_map[&(base as u64)];
		assert!(overlaps(map, 1, 1), "on_code_install_cb must mark installed block bytes synchronously");

		// Verify executing the loop with both JIT and interpreter yields 5 + 6 + 7 = 18.
		let mut cpu_run = Cpu::new(Mode::Bits16);
		cpu_run.sys.cr0 = 0;
		cpu_run.seg[vibe_cpu::CS].selector = cs;
		cpu_run.seg[vibe_cpu::CS].base = base as u64;
		cpu_run.seg[vibe_cpu::CS].limit = 0xFFFF;
		cpu_run.rip = 0;
		cpu_run.gpr[1] = 3;
		cpu_run.gpr[3] = 0;
		m.board.hw.ram[base..base + code.len()].copy_from_slice(&code);
		// Check on_code_install_cb directly marks a second block range on the same page.
		unsafe {
			ex.ctx.board = &mut m.board;
			on_code_install_cb(&mut *ex.ctx as *mut Ctx as *mut c_void, base as u64, 0x200, 16);
			ex.ctx.board = std::ptr::null_mut();
		}
		assert!(overlaps(&ex.ctx.code_map[&(base as u64)], 0x200, 16));
		assert!(!overlaps(&ex.ctx.code_map[&(base as u64)], 0x210, 16));
	}

	#[test]
	fn cs_base_change_preserves_jmp_gen_and_v86_keeps_clean_slots() {
		let mut m = setup_paged_machine(1);
		let code_a = [0x90u8, 0x90, 0x0F, 0x0B]; // nop; nop; ud2
		m.board.hw.ram[0x10000..0x10004].copy_from_slice(&code_a);
		m.board.hw.ram[0x20000..0x20004].copy_from_slice(&code_a);

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let mut cpu = Cpu::new(Mode::Bits16);
		cpu.sys.cr0 = 0;
		cpu.seg[vibe_cpu::CS].selector = 0x1000;
		cpu.seg[vibe_cpu::CS].base = 0x10000;
		cpu.seg[vibe_cpu::CS].limit = 0xFFFF;
		cpu.rip = 0;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), Some(2));
		let gen_before = ex.slots[ex.active_slot].jmp_gen;

		// Switch CS.base like a Win16 far call: jmp_gen must NOT bump.
		cpu.seg[vibe_cpu::CS].selector = 0x2000;
		cpu.seg[vibe_cpu::CS].base = 0x20000;
		cpu.rip = 0;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), Some(2));
		assert_eq!(ex.slots[ex.active_slot].jmp_gen, gen_before);

		// Normal 16-bit V86 instructions now execute in JIT while preserving clean slots;
		// PUSHF/POPF under V86 with IOPL<3 must still bail to the interpreter without marking slots dirty.
		cpu.rflags |= VM;
		cpu.rip = 0;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), Some(2));
		assert_eq!(ex.slots[ex.active_slot].jmp_gen, gen_before);
		assert!(!ex.slots[ex.active_slot].dirty);

		m.board.hw.ram[0x20010..0x20013].copy_from_slice(&[0x9Cu8, 0x90, 0x0F]); // pushf; nop
		cpu.rip = 0x10;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), None);
		cpu.sys.icount = cpu.sys.icount.wrapping_add(1);
		cpu.rflags &= !VM;
		cpu.rip = 0;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), Some(2));
		assert_eq!(ex.slots[ex.active_slot].jmp_gen, gen_before);
		assert!(!ex.slots[ex.active_slot].dirty);
	}

	#[test]
	fn mov_cr0_misses_fast_flushes_paged_slots_on_late_pg_enable() {
		let mut m = setup_paged_machine(1);
		// Keep fastmem disabled so toggling CR0.PG does not call mark_all_slots_dirty().
		m.board.hw.chip.a20 = false;
		let code_nop = [0x90u8, 0x90, 0x0F, 0x0B]; // nop; nop; ud2
		let code_cr0 = [0x0Fu8, 0x22, 0xC0, 0x0F, 0x0B]; // mov cr0, eax; ud2
		m.board.hw.ram[0x10000..0x10004].copy_from_slice(&code_nop);
		m.board.hw.ram[0x10010..0x10015].copy_from_slice(&code_cr0);

		// Use hot=2 so MOV CR0 at 0x10 stays cold and primes misses_fast on its first run.
		let mut ex = JitExecutor::with_config(Config { hot: 2, workers: 0, aot: None });
		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.sys.cr3 = 0x10_0000;
		cpu.seg[vibe_cpu::CS].selector = 0x08;
		cpu.seg[vibe_cpu::CS].base = 0x10000;
		cpu.seg[vibe_cpu::CS].limit = 0xFFFF;

		// Warm a paged slot first (2 calls to reach hot=2).
		cpu.sys.cr0 = CR0_PE | CR0_PG;
		cpu.rip = 0;
		let _ = ex.execute(&mut cpu, &mut m.board, 10);
		let _ = ex.execute(&mut cpu, &mut m.board, 10);
		let paged_slot = ex.active_slot;
		let paged_gen_before = ex.slots[paged_slot].jmp_gen;
		ex.slots[paged_slot].dirty = false;

		// Prime misses_fast for MOV CR0, eax with CR0.PG=0 before and after.
		cpu.sys.cr0 = CR0_PE;
		cpu.gpr[0] = CR0_PE;
		cpu.rip = 0x10;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), None);
		cpu.sys.icount = cpu.sys.icount.wrapping_add(1);
		cpu.rip = 0;
		let _ = ex.execute(&mut cpu, &mut m.board, 10);
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), Some(2));
		let unpaged_slot = ex.active_slot;
		assert!(!ex.slots[paged_slot].dirty);
		assert!(!ex.slots[unpaged_slot].dirty);

		// Now reuse the same MOV CR0, eax site via misses_fast with eax.PG=1.
		// The post-step CR0.PG check must still flush paged slots while keeping unpaged warm.
		cpu.sys.cr0 = CR0_PE;
		cpu.gpr[0] = CR0_PE | CR0_PG;
		cpu.rip = 0x10;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), None);
		cpu.sys.cr0 = CR0_PE | CR0_PG;
		cpu.sys.icount = cpu.sys.icount.wrapping_add(1);
		cpu.rip = 0;
		let _ = ex.execute(&mut cpu, &mut m.board, 10);
		// Switching back into paged_slot consumes dirty=true and bumps jmp_gen.
		assert_ne!(ex.slots[paged_slot].jmp_gen, paged_gen_before);
		assert!(!ex.slots[unpaged_slot].dirty);
	}

	#[test]
	fn hle_pm_step_cr0_pg_toggle_flushes_paged_slots() {
		let mut m = setup_paged_machine(1);
		m.board.hw.chip.a20 = false;
		let code_nop = [0x90u8, 0x90, 0x0F, 0x0B]; // nop; nop; ud2
		let code_cr0 = [0x0Fu8, 0x22, 0xC0, 0x0F, 0x0B]; // mov cr0, eax; ud2
		m.board.hw.ram[0x10000..0x10004].copy_from_slice(&code_nop);
		m.board.hw.ram[0x10010..0x10015].copy_from_slice(&code_cr0);

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let mut cpu = Cpu::new(Mode::Bits32);
		// Build a valid 32-bit non-PAE PD at 0x2000 -> PT at 0x3000 (< 1 MiB so A20=false works).
		for i in 0..1024usize {
			let pte = ((i as u32) << 12) | 0x7;
			m.board.hw.ram[0x3000 + i * 4..0x3000 + (i + 1) * 4].copy_from_slice(&pte.to_le_bytes());
		}
		m.board.hw.ram[0x2000..0x2004].copy_from_slice(&(0x3007u32).to_le_bytes());
		cpu.sys.cr3 = 0x2000;
		cpu.sys.cpl = 0;
		cpu.seg[vibe_cpu::CS].selector = 0x08;
		cpu.seg[vibe_cpu::CS].base = 0x10000;
		cpu.seg[vibe_cpu::CS].limit = 0xFFFF;

		// Warm a paged slot and an unpaged slot.
		cpu.sys.cr0 = CR0_PE | CR0_PG;
		cpu.rip = 0;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), Some(2));
		let paged_slot = ex.active_slot;
		let paged_gen_before = ex.slots[paged_slot].jmp_gen;

		cpu.sys.cr0 = CR0_PE;
		cpu.rip = 0;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), Some(2));
		let unpaged_slot = ex.active_slot;
		assert!(!ex.slots[paged_slot].dirty);
		assert!(!ex.slots[unpaged_slot].dirty);

		// Toggle CR0.PG 0->1 inside hle_pm_step (compiled MOV CR0, eax).
		cpu.rip = 0x10;
		cpu.gpr[0] = CR0_PE | CR0_PG;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), Some(1));
		assert_eq!(cpu.sys.cr0 & CR0_PG, CR0_PG);
		assert!(ex.slots[paged_slot].dirty);
		assert!(!ex.slots[unpaged_slot].dirty);

		// Switching back to paged_slot consumes dirty=true and bumps jmp_gen.
		cpu.rip = 0;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), Some(2));
		assert_ne!(ex.slots[paged_slot].jmp_gen, paged_gen_before);
	}

	#[test]
	fn swapgs_before_iretq_64_preserves_user_gs_base() {
		let mut m = setup_paged_machine(1);
		// GDT at 0x10_8000: 0x10 ring-0 code, 0x18 ring-0 data, 0x2B ring-3 data, 0x33 ring-3 code.
		let gdt = 0x10_8000usize;
		let write_u64 = |ram: &mut [u8], addr: usize, val: u64| {
			ram[addr..addr + 8].copy_from_slice(&val.to_le_bytes());
		};
		write_u64(&mut m.board.hw.ram, gdt + 0x10, 0x00AF_9A00_0000_FFFF);
		write_u64(&mut m.board.hw.ram, gdt + 0x18, 0x00CF_9200_0000_FFFF);
		write_u64(&mut m.board.hw.ram, gdt + 0x28, 0x00CF_F200_0000_FFFF);
		write_u64(&mut m.board.hw.ram, gdt + 0x30, 0x00AF_FA00_0000_FFFF);

		// Kernel stub at 0x2000: swapgs; iretq
		m.board.hw.ram[0x2000..0x2005].copy_from_slice(&[0x0F, 0x01, 0xF8, 0x48, 0xCF]);
		// User return stub at 0x3000: ud2
		m.board.hw.ram[0x3000..0x3002].copy_from_slice(&[0x0F, 0x0B]);

		// 64-bit IRETQ frame on kernel stack at 0x18_0000 returning to ring 3 (0x33:0x3000, ss=0x2B).
		let ksp = 0x18_0000usize;
		write_u64(&mut m.board.hw.ram, ksp + 0x00, 0x3000);
		write_u64(&mut m.board.hw.ram, ksp + 0x08, 0x33);
		write_u64(&mut m.board.hw.ram, ksp + 0x10, 0x202);
		write_u64(&mut m.board.hw.ram, ksp + 0x18, 0x19_0000);
		write_u64(&mut m.board.hw.ram, ksp + 0x20, 0x2B);

		let mut cpu = Cpu::new(Mode::Bits64);
		init_64_cpu(&mut cpu, 0, 0x10_0000, 0, 0x2000);
		cpu.seg[vibe_cpu::CS].selector = 0x10;
		cpu.seg[SS].selector = 0x18;
		cpu.sys.gdtr.base = gdt as u64;
		cpu.sys.gdtr.limit = 0x3F;
		cpu.gpr[4] = ksp as u64;
		const KPCR: u64 = 0xFFFF_F800_8B59_2000;
		const USER_TEB: u64 = 0x0000_7FF6_0129_7000;
		cpu.seg[crate::GS].selector = 0x2B;
		cpu.sys.seg_attr[crate::GS] = 0xCF3;
		cpu.seg[crate::GS].base = KPCR;
		cpu.sys.kernel_gs_base = USER_TEB;

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 10), Some(2));
		assert_eq!(cpu.sys.cpl, 3);
		assert_eq!(cpu.rip, 0x3000);
		assert_eq!(cpu.seg[crate::GS].base, USER_TEB);
		assert_eq!(cpu.sys.kernel_gs_base, KPCR);
	}

	#[test]
	fn mov_dr_pm32_roundtrip_alias_and_dr7_stop() {
		let mut m = setup_paged_machine(1);
		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.sys.cr0 = CR0_PE;
		cpu.sys.cpl = 0;
		cpu.rflags = 0x2;
		cpu.seg[vibe_cpu::CS].selector = 0x08;
		cpu.seg[vibe_cpu::CS].base = 0;
		cpu.seg[vibe_cpu::CS].limit = 0xFFFF_FFFF;
		cpu.rip = 0x2000;
		// mov dr0, eax; mov dr4, ebx (aliases dr6); mov ecx, dr6; mov dr5, edx (aliases dr7=0); mov esi, dr7; ud2
		let code: [u8; 17] = [
			0x0F, 0x23, 0xC0, // mov dr0, eax
			0x0F, 0x23, 0xE3, // mov dr4, ebx
			0x0F, 0x21, 0xF1, // mov ecx, dr6
			0x0F, 0x23, 0xEA, // mov dr5, edx
			0x0F, 0x21, 0xFE, // mov esi, dr7
			0x0F, 0x0B,       // ud2
		];
		m.board.hw.ram[0x2000..0x2000 + code.len()].copy_from_slice(&code);
		cpu.gpr[0] = 0x1234_5678;
		cpu.gpr[3] = 0xFFFF_0FF0;
		cpu.gpr[2] = 0x0000_0400;
		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		// mov dr5 (0x0000_0400, no breakpoint bits) terminates block 1 (0x2000..0x200C) and
		// chains straight into block 2 (mov esi, dr7) before stopping at ud2 (0x200F).
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 32), Some(5));
		assert_eq!(cpu.rip, 0x200F);
		assert_eq!(cpu.sys.dr[0], 0x1234_5678);
		assert_eq!(cpu.sys.dr[6], 0xFFFF_0FF0);
		assert_eq!(cpu.gpr[1], 0xFFFF_0FF0);
		assert_eq!(cpu.sys.dr[7], 0x0000_0400);
		assert_eq!(cpu.gpr[6], 0x0000_0400);

		// Enabling local breakpoint bit in DR7 returns cleanly at next_ip after 1 instruction.
		let code2: [u8; 5] = [0x0F, 0x23, 0xFA, 0x0F, 0x0B]; // mov dr7, edx; ud2
		m.board.hw.ram[0x3000..0x3000 + code2.len()].copy_from_slice(&code2);
		cpu.rip = 0x3000;
		cpu.gpr[2] = 0x0000_0401;
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 32), Some(1));
		assert_eq!(cpu.sys.dr[7], 0x0000_0401);
		assert_eq!(cpu.rip, 0x3003);
	}

	#[test]
	fn paged_pm32_tlb_cache_abs_and_fs_invalidation() {
		let mut m = setup_paged_machine(1);
		let write_u32 = |ram: &mut [u8], addr: usize, val: u32| {
			ram[addr..addr + 4].copy_from_slice(&val.to_le_bytes());
		};
		let write_u64 = |ram: &mut [u8], addr: usize, val: u64| {
			ram[addr..addr + 8].copy_from_slice(&val.to_le_bytes());
		};
		// 32-bit non-PAE identity page tables covering 0x00_0000..0x20_0000.
		write_u32(&mut m.board.hw.ram, 0x11_0000, 0x11_1007);
		for i in 0..512usize {
			write_u32(&mut m.board.hw.ram, 0x11_1000 + i * 4, ((i as u32) << 12) | 0x7);
		}
		// GDT at 0x12_0000: 0x10 = RW data base 0x20000, 0x18 = RW data base 0x30000.
		write_u64(&mut m.board.hw.ram, 0x12_0010, 0x0040_9202_0000_0FFF);
		write_u64(&mut m.board.hw.ram, 0x12_0018, 0x0040_9203_0000_0FFF);
		write_u32(&mut m.board.hw.ram, 0x2_0024, 0x1122_3344);
		write_u32(&mut m.board.hw.ram, 0x2_0000, 0xAAAA_0001);
		write_u32(&mut m.board.hw.ram, 0x2_0004, 0xBBBB_0002);
		write_u32(&mut m.board.hw.ram, 0x3_0000, 0xCCCC_0003);

		let code: [u8; 41] = [
			0xA1, 0x24, 0x00, 0x02, 0x00,             // mov eax, [0x20024]
			0xA3, 0x28, 0x00, 0x02, 0x00,             // mov [0x20028], eax
			0x8B, 0x0D, 0x28, 0x00, 0x02, 0x00,       // mov ecx, [0x20028]
			0x64, 0x8B, 0x15, 0x00, 0x00, 0x00, 0x00, // mov edx, fs:[0x0]
			0x64, 0x8B, 0x1D, 0x04, 0x00, 0x00, 0x00, // mov ebx, fs:[0x4]
			0x8E, 0xE6,                               // mov fs, si
			0x64, 0x8B, 0x3D, 0x00, 0x00, 0x00, 0x00, // mov edi, fs:[0x0]
			0x0F, 0x0B,                               // ud2
		];
		m.board.hw.ram[0x2000..0x2000 + code.len()].copy_from_slice(&code);

		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.sys.cr0 = CR0_PE | CR0_PG;
		cpu.sys.cr3 = 0x11_0000;
		cpu.sys.cpl = 0;
		cpu.sys.gdtr.base = 0x12_0000;
		cpu.sys.gdtr.limit = 0x3F;
		for s in 0..6 {
			cpu.seg[s].base = 0;
			cpu.seg[s].limit = 0xFFFF_FFFF;
			cpu.seg[s].big = true;
			cpu.sys.seg_attr[s] = if s == vibe_cpu::CS { 0xC9B } else { 0xC93 };
		}
		cpu.seg[vibe_cpu::FS].selector = 0x10;
		cpu.seg[vibe_cpu::FS].base = 0x2_0000;
		cpu.seg[vibe_cpu::FS].limit = 0xFFF;
		cpu.gpr[6] = 0x18; // esi = new FS selector (base 0x30000)
		cpu.rip = 0x2000;

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let _ = ex.execute(&mut cpu, &mut m.board, 32);
		assert_eq!(cpu.gpr[0], 0x1122_3344);
		assert_eq!(cpu.gpr[1], 0x1122_3344);
		assert_eq!(cpu.gpr[2], 0xAAAA_0001);
		assert_eq!(cpu.gpr[3], 0xBBBB_0002);
		assert_eq!(cpu.gpr[7], 0xCCCC_0003);
		assert_eq!(cpu.seg[vibe_cpu::FS].base, 0x3_0000);
	}

	#[test]
	fn cr4_pge_3insn_toggle_folds_in_jit() {
		let mut m = setup_paged_machine(1);
		let write_u32 = |ram: &mut [u8], addr: usize, val: u32| {
			ram[addr..addr + 4].copy_from_slice(&val.to_le_bytes());
		};
		write_u32(&mut m.board.hw.ram, 0x11_0000, 0x11_1007);
		for i in 0..512usize {
			write_u32(&mut m.board.hw.ram, 0x11_1000 + i * 4, ((i as u32) << 12) | 0x7);
		}
		// XP ntoskrnl!KiFlushCurrentTb pattern: mov cr4, eax; or eax, 0x80; mov cr4, eax; ud2
		let code: [u8; 13] = [
			0x0F, 0x22, 0xE0,                   // mov cr4, eax
			0x0D, 0x80, 0x00, 0x00, 0x00,       // or eax, 0x80
			0x0F, 0x22, 0xE0,                   // mov cr4, eax
			0x0F, 0x0B,                         // ud2
		];
		m.board.hw.ram[0x2000..0x2000 + code.len()].copy_from_slice(&code);

		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.sys.cr0 = CR0_PE | CR0_PG;
		cpu.sys.cr3 = 0x11_0000;
		cpu.sys.cr4 = CR4_PGE;
		cpu.sys.cpl = 0;
		cpu.rflags = 0x8D7; // CF|PF|AF|ZF|SF|OF set to verify OR clears them
		for s in 0..6 {
			cpu.seg[s].base = 0;
			cpu.seg[s].limit = 0xFFFF_FFFF;
			cpu.seg[s].big = true;
			cpu.sys.seg_attr[s] = if s == vibe_cpu::CS { 0xC9B } else { 0xC93 };
		}
		cpu.seg[vibe_cpu::CS].selector = 0x08;
		cpu.gpr[0] = 0;
		cpu.rip = 0x2000;

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		// First run folds all 3 instructions via CB_FLUSH_TLB_ALL and chains into ud2 at 0x200B.
		assert_eq!(ex.execute(&mut cpu, &mut m.board, 32), Some(3));
		assert_eq!(cpu.sys.cr4, CR4_PGE);
		assert_eq!(cpu.gpr[0], 0x80);
		assert_eq!(cpu.rflags & 0x8D5, 0);
		assert_eq!(cpu.rip, 0x200B);
	}

	#[test]
	fn paged_pm32_tlb_cache_propagates_across_forward_branch() {
		let mut m = setup_paged_machine(1);
		let write_u32 = |ram: &mut [u8], addr: usize, val: u32| {
			ram[addr..addr + 4].copy_from_slice(&val.to_le_bytes());
		};
		write_u32(&mut m.board.hw.ram, 0x11_0000, 0x11_1007);
		for i in 0..512usize {
			write_u32(&mut m.board.hw.ram, 0x11_1000 + i * 4, ((i as u32) << 12) | 0x7);
		}
		write_u32(&mut m.board.hw.ram, 0x2_0000, 0x1111_2222);
		write_u32(&mut m.board.hw.ram, 0x2_0004, 0x3333_4444);
		write_u32(&mut m.board.hw.ram, 0x2_0008, 0x5555_6666);
		// Forward branch: 0x2006 has preds==1 (reuses [ebx] from 0x2000); 0x2010 is a preds==2 join.
		let code: [u8; 21] = [
			0x8B, 0x03,                               // 0x2000: mov eax, [ebx]
			0x85, 0xC0,                               // 0x2002: test eax, eax
			0x74, 0x0A,                               // 0x2004: je 0x2010
			0x8B, 0x4B, 0x04,                         // 0x2006: mov ecx, [ebx+4]
			0x64, 0x8B, 0x15, 0x00, 0x00, 0x00, 0x00, // 0x2009: mov edx, fs:[0]
			0x8B, 0x73, 0x08,                         // 0x2010: mov esi, [ebx+8]
			0x0F, 0x0B,                               // 0x2013: ud2
		];
		m.board.hw.ram[0x2000..0x2000 + code.len()].copy_from_slice(&code);
		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.sys.cr0 = CR0_PE | CR0_PG;
		cpu.sys.cr3 = 0x11_0000;
		cpu.sys.cpl = 0;
		for s in 0..6 {
			cpu.seg[s].base = 0;
			cpu.seg[s].limit = 0xFFFF_FFFF;
			cpu.seg[s].big = true;
			cpu.sys.seg_attr[s] = if s == vibe_cpu::CS { 0xC9B } else { 0xC93 };
		}
		cpu.seg[vibe_cpu::FS].base = 0x2_0000;
		cpu.seg[vibe_cpu::FS].limit = 0xFFF;
		cpu.gpr[3] = 0x2_0000; // ebx
		cpu.rip = 0x2000;
		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let _ = ex.execute(&mut cpu, &mut m.board, 32);
		assert_eq!(cpu.gpr[0], 0x1111_2222);
		assert_eq!(cpu.gpr[1], 0x3333_4444);
		assert_eq!(cpu.gpr[2], 0x1111_2222);
		assert_eq!(cpu.gpr[6], 0x5555_6666);
	}

	#[test]
	fn paged_pm32_invalid_tlb_sentinel_misses_low_address() {
		let mut m = setup_paged_machine(1);
		let write_u32 = |ram: &mut [u8], addr: usize, val: u32| {
			ram[addr..addr + 4].copy_from_slice(&val.to_le_bytes());
		};
		write_u32(&mut m.board.hw.ram, 0x11_0000, 0x11_1007);
		for i in 0..512usize {
			write_u32(&mut m.board.hw.ram, 0x11_1000 + i * 4, ((i as u32) << 12) | 0x7);
		}
		write_u32(&mut m.board.hw.ram, 0x0004, 0xDEAD_BEEF);
		write_u32(&mut m.board.hw.ram, 0x0008, 0xCAFE_BABE);
		// First read hits VGA 0xA0000 (non-plain, leaves INVALID_TLB_PAGE_32 in tlb_cache_r).
		// Second read at 0x0004 must miss INVALID_TLB_PAGE_32 (sentinel 1 would falsely match 4-1<=4092).
		let code: [u8; 14] = [
			0x8B, 0x03,                         // mov eax, [ebx]
			0xBB, 0x04, 0x00, 0x00, 0x00,       // mov ebx, 4
			0x8B, 0x0B,                         // mov ecx, [ebx]
			0x8B, 0x53, 0x04,                   // mov edx, [ebx+4]
			0x0F, 0x0B,                         // ud2
		];
		m.board.hw.ram[0x2000..0x2000 + code.len()].copy_from_slice(&code);
		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.sys.cr0 = CR0_PE | CR0_PG;
		cpu.sys.cr3 = 0x11_0000;
		cpu.sys.cpl = 0;
		for s in 0..6 {
			cpu.seg[s].base = 0;
			cpu.seg[s].limit = 0xFFFF_FFFF;
			cpu.seg[s].big = true;
			cpu.sys.seg_attr[s] = if s == vibe_cpu::CS { 0xC9B } else { 0xC93 };
		}
		cpu.gpr[3] = 0xA_0000; // ebx = VGA window
		cpu.rip = 0x2000;
		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let _ = ex.execute(&mut cpu, &mut m.board, 32);
		assert_eq!(cpu.gpr[1], 0xDEAD_BEEF);
		assert_eq!(cpu.gpr[2], 0xCAFE_BABE);
	}

	#[test]
	fn paged_pm32_cross_page_push_pop_tlb_miss_invalidates_cache() {
		let mut m = setup_paged_machine(1);
		let write_u32 = |ram: &mut [u8], addr: usize, val: u32| {
			ram[addr..addr + 4].copy_from_slice(&val.to_le_bytes());
		};
		let read_u32 = |ram: &[u8], addr: usize| -> u32 {
			u32::from_le_bytes([ram[addr], ram[addr + 1], ram[addr + 2], ram[addr + 3]])
		};
		// 32-bit non-PAE identity map covering 0x00_0000..0x20_0000, except non-contiguous stack pages:
		//   P1: VA 0x0002_1000 -> PA 0x0004_0000
		//   P2: VA 0x0002_0000 -> PA 0x0006_0000
		// If slow-path mem_write leaked P1's (page, addend) into tlb_cache_w for lin=0x0002_0FFC,
		// the following `pop eax` would read from PA 0x0003_FFFC (P1_phys - 4) instead of PA 0x0006_0FFC.
		write_u32(&mut m.board.hw.ram, 0x11_0000, 0x11_1007);
		for i in 0..512usize {
			write_u32(&mut m.board.hw.ram, 0x11_1000 + i * 4, ((i as u32) << 12) | 0x7);
		}
		write_u32(&mut m.board.hw.ram, 0x11_1000 + 0x20 * 4, 0x0006_0007); // P2
		write_u32(&mut m.board.hw.ram, 0x11_1000 + 0x21 * 4, 0x0004_0007); // P1

		// Poison the dword immediately before P1's physical frame and initialize P2's top slot.
		write_u32(&mut m.board.hw.ram, 0x0003_FFFC, 0xBAD0_DEAD);
		write_u32(&mut m.board.hw.ram, 0x0006_0FFC, 0xFEED_FACE);

		// Warm-up block at 0x2100: populate tlb_w[P1] while keeping tlb_w[P2] and tlb_r[P2] cold.
		let warmup: [u8; 7] = [
			0xA3, 0x04, 0x10, 0x02, 0x00, // mov [0x21004], eax
			0x0F, 0x0B,                   // ud2
		];
		m.board.hw.ram[0x2100..0x2100 + warmup.len()].copy_from_slice(&warmup);

		// Target block at 0x2000:
		//   push 0x1111_2222  (esp 0x21004 -> 0x21000, hits tlb_w[P1], caches P1 in tlb_cache_w)
		//   push 0x3333_4444  (esp 0x21000 -> 0x20FFC, crosses to P2, misses cold tlb_w[P2])
		//   pop eax           (reads 0x20FFC reusing the same SSA lin from tlb_cache_w)
		let code: [u8; 13] = [
			0x68, 0x22, 0x22, 0x11, 0x11, // push 0x1111_2222
			0x68, 0x44, 0x44, 0x33, 0x33, // push 0x3333_4444
			0x58,                         // pop eax
			0x0F, 0x0B,                   // ud2
		];
		m.board.hw.ram[0x2000..0x2000 + code.len()].copy_from_slice(&code);

		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.sys.cr0 = CR0_PE | CR0_PG;
		cpu.sys.cr3 = 0x11_0000;
		cpu.sys.cpl = 0;
		for s in 0..6 {
			cpu.seg[s].base = 0;
			cpu.seg[s].limit = 0xFFFF_FFFF;
			cpu.seg[s].big = true;
			cpu.sys.seg_attr[s] = if s == vibe_cpu::CS { 0xC9B } else { 0xC93 };
		}
		cpu.gpr[0] = 0xAAAA_5555;
		cpu.gpr[4] = 0x0002_1004; // esp
		cpu.rip = 0x2100;

		let p1_idx = ((0x0002_1000u64 >> 12) & TLB_MASK) as usize;
		let p2_idx = ((0x0002_0000u64 >> 12) & TLB_MASK) as usize;

		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		let _ = ex.execute(&mut cpu, &mut m.board, 32);
		assert_eq!(ex.slots[ex.active_slot].tlb_w[p1_idx].tag, 0x0002_1000);
		assert_eq!(ex.slots[ex.active_slot].tlb_w[p2_idx].tag, u64::MAX);
		assert_eq!(ex.slots[ex.active_slot].tlb_r[p2_idx].tag, u64::MAX);

		cpu.rip = 0x2000;
		let _ = ex.execute(&mut cpu, &mut m.board, 32);

		// pop eax must return the value written to P2, never the poison sentinel before P1.
		assert_eq!(cpu.gpr[0], 0x3333_4444);
		assert_eq!(cpu.gpr[4], 0x0002_1000);
		assert_eq!(read_u32(&m.board.hw.ram, 0x0003_FFFC), 0xBAD0_DEAD);
		assert_eq!(read_u32(&m.board.hw.ram, 0x0004_0000), 0x1111_2222);
		assert_eq!(read_u32(&m.board.hw.ram, 0x0006_0FFC), 0x3333_4444);
		// Confirm the P2 access actually took the slow path and populated both SW-TLB entries.
		assert_eq!(ex.slots[ex.active_slot].tlb_w[p2_idx].tag, 0x0002_0000);
		assert_eq!(ex.slots[ex.active_slot].tlb_r[p2_idx].tag, 0x0002_0000);
	}

	#[test]
	fn check_aot_cache_budget_skips_bloated_and_keeps_small() {
		let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
		let dir = std::env::temp_dir().join(format!("vibe-jit-machine-aot-guard-{}-{unique}", std::process::id()));
		std::fs::create_dir_all(&dir).unwrap();
		struct Cleanup(std::path::PathBuf);
		impl Drop for Cleanup {
			fn drop(&mut self) {
				let _ = std::fs::remove_dir_all(&self.0);
			}
		}
		let _guard = Cleanup(dir.clone());

		let ver = 0x1234_5678_9ABC_DEF0u64;
		let make_fake_seg = |v: u64, n_records: u32| -> Vec<u8> {
			let at = 12u64;
			let mut b = vec![0u8; (at + n_records as u64 * 32 + 16) as usize];
			b[0..4].copy_from_slice(b"VJA2");
			b[4..12].copy_from_slice(&v.to_le_bytes());
			let end = b.len();
			b[end - 16..end - 12].copy_from_slice(&n_records.to_le_bytes());
			b[end - 12..end - 4].copy_from_slice(&at.to_le_bytes());
			b[end - 4..end].copy_from_slice(b"VJAI");
			b
		};

		// Foreign-version segment with huge record count must be ignored by filename.
		let foreign = dir.join(format!("seg-v{:016x}-1-1.vja", ver ^ 1));
		std::fs::write(&foreign, make_fake_seg(ver ^ 1, 50)).unwrap();
		// Current-version segment with 10 records.
		let seg1 = dir.join(format!("seg-v{ver:016x}-2-1.vja"));
		std::fs::write(&seg1, make_fake_seg(ver, 10)).unwrap();

		assert_eq!(crate::aot::Db::open_with_budget(&dir, ver, 20, 4).map(|d| d.segments), Ok(1));
		// Legacy-named current-version segment with 15 records pushes total to 25 > 20.
		let seg2 = dir.join("seg-3-1.vja");
		std::fs::write(&seg2, make_fake_seg(ver, 15)).unwrap();
		assert_eq!(crate::aot::Db::open_with_budget(&dir, ver, 20, 4).err(), Some((25, 2)));
		// Segment cap also triggers.
		assert_eq!(crate::aot::Db::open_with_budget(&dir, ver, 0, 1).err(), Some((25, 2)));
		// Zero disables both caps.
		assert_eq!(crate::aot::Db::open_with_budget(&dir, ver, 0, 0).map(|d| d.segments), Ok(2));
	}

	#[test]
	fn hle_swap_cr3_and_flush_tlb_all_mark_unlisted_slots_base_peers_dirty() {
		let mut m = setup_paged_machine(1);
		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.sys.cr0 = CR0_PE | CR0_PG;
		cpu.sys.cr4 = CR4_PGE;
		cpu.sys.cr3 = 0x10_0000;
		cpu.sys.cpl = 0;
		let mut ex = JitExecutor::with_config(Config { hot: 1, workers: 0, aot: None });
		// Slot 0 = CR3 0x10_0000 CPL 0 (active), slot 1 = CR3 0x10_0000 CPL 3 (unlisted in vcpu_slots),
		// slot 2 = CR3 0x10_4000 CPL 0 (target for cross-CR3 switch).
		let mut s1 = TlbSlot::new();
		s1.valid = true;
		s1.dirty = false;
		s1.jmp_gen = 1;
		s1.tlb_key = (0x10_0000, 3, CR0_PE | CR0_PG, CR4_PGE, 0, true, 0, 0);
		s1.vcpu_mask = 1;
		let mut s2 = TlbSlot::new();
		s2.valid = true;
		s2.dirty = false;
		s2.jmp_gen = 1;
		s2.tlb_key = (0x10_4000, 0, CR0_PE | CR0_PG, CR4_PGE, 0, true, 0, 0);
		s2.vcpu_mask = 1;
		ex.slots[0].valid = true;
		ex.slots[0].dirty = false;
		ex.slots[0].jmp_gen = 1;
		ex.slots[0].tlb_key = (0x10_0000, 0, CR0_PE | CR0_PG, CR4_PGE, 0, true, 0, 0);
		ex.slots[0].vcpu_mask = 1;
		ex.slots.push(s1);
		ex.slots.push(s2);

		let mut st = JitState::new(32);
		st.mode = 32;
		st.cpl = 0;
		st.cr0 = CR0_PE | CR0_PG;
		st.cr4 = CR4_PGE;
		st.cr3 = 0x10_0000;
		let ctx_ptr = (&mut *ex.ctx) as *mut Ctx as *mut c_void;
		st.bus_ctx = ctx_ptr;

		ex.ctx.cpu = &mut cpu;
		ex.ctx.board = &mut m.board;
		ex.ctx.st = &mut st;
		ex.ctx.active_slot_idx = 0;
		ex.ctx.active_slot_cpl = 0;
		ex.ctx.active_slot_cr3 = 0x10_0000;
		ex.ctx.active_slot_ptr = ex.slots.as_mut_ptr();
		ex.ctx.slots_base = ex.slots.as_mut_ptr();
		ex.ctx.slots_len = ex.slots.len();
		ex.ctx.vcpu_slot_len = 0;
		ex.ctx.tlb_r = ex.slots[0].tlb_r.as_mut_ptr();
		ex.ctx.tlb_w = ex.slots[0].tlb_w.as_mut_ptr();
		ex.ctx.tlb_r_global = ex.slots[0].tlb_r_global.as_mut_ptr();
		ex.ctx.tlb_w_global = ex.slots[0].tlb_w_global.as_mut_ptr();
		ex.ctx.large_tlb = ex.slots[0].large_tlb.as_mut_ptr();
		ex.ctx.large_tlb_next = &mut ex.slots[0].large_tlb_next;
		ex.ctx.has_nonglobal_code = &mut ex.slots[0].has_nonglobal_code;
		ex.ctx.code_page_cache = ex.slots[0].code_page_cache.as_mut_ptr();
		ex.ctx.exec_va_bloom = ex.slots[0].exec_va_bloom.as_mut_ptr();

		// 1) Same-CR3 reload must mark unlisted CPL-3 peer slot (index 1) dirty_nonglobal.
		st.scratch[0] = 0x10_0000;
		assert_eq!(unsafe { hle_swap_cr3(ctx_ptr, &mut st) }, 1);
		assert!(ex.slots[1].dirty_nonglobal);
		assert!(!ex.slots[2].dirty_nonglobal);

		// 2) Cross-CR3 switch must mark unlisted CPL-3 peer slot (index 1) dirty_nonglobal.
		ex.slots[1].dirty_nonglobal = false;
		st.scratch[0] = 0x10_4000;
		assert_eq!(unsafe { hle_swap_cr3(ctx_ptr, &mut st) }, 1);
		assert!(ex.slots[1].dirty_nonglobal);
		assert_eq!(ex.ctx.active_slot_idx, 2);

		// 3) CB_FLUSH_TLB_ALL must mark all unlisted vCPU slots fully dirty and set flush_all_vcpu_slots.
		ex.slots[0].dirty = false;
		ex.slots[1].dirty = false;
		ex.ctx.flush_all_vcpu_slots = false;
		assert_eq!(unsafe { hle_cb(ctx_ptr, &mut st, 0xEF) }, 1);
		assert!(ex.slots[0].dirty);
		assert!(ex.slots[1].dirty);
		assert!(ex.ctx.flush_all_vcpu_slots);

		ex.ctx.slots_base = std::ptr::null_mut();
		ex.ctx.slots_len = 0;
		ex.ctx.active_slot_ptr = std::ptr::null_mut();
		ex.ctx.cpu = std::ptr::null_mut();
		ex.ctx.board = std::ptr::null_mut();
		ex.ctx.st = std::ptr::null_mut();
	}

	#[test]
	fn live_block_limits_scale_with_arena_size() {
		let mib = 1024 * 1024;
		let (p384, m384) = live_block_limits(384 * mib);
		assert_eq!(m384, 524_288);
		assert_eq!(p384, 393_216);

		let (p512, m512) = live_block_limits(512 * mib);
		assert_eq!(m512, 699_050);
		assert!(p512 < m512 && p512 > p384);

		// 768 MiB native Bits32 arena must hold Tiny10's >766K mapped blocks without flushing.
		let (p768, m768) = live_block_limits(768 * mib);
		assert_eq!(m768, 1_048_576);
		assert_eq!(p768, 786_432);
		assert!(766_164 < m768);
		assert!(766_164 < p768);

		let (p1024, m1024) = live_block_limits(1024 * mib);
		assert!(m1024 > m768 && p1024 > p768);

		let (p_tiny, m_tiny) = live_block_limits(0);
		assert_eq!(m_tiny, 1);
		assert_eq!(p_tiny, 0);
	}
}
