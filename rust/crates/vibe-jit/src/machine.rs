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

use crate::{Exit, Jit, JitState, JmpEntry, MemoryModel, Options, TlbEntry, JMP_CACHE_SIZE, SS, TLB_MASK, TLB_SIZE};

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

const TLB_DIRTY_CAP: usize = 64;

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
	/// direct-mapped cache of stable misses: (address tag, JIT generation, rechecks left)
	misses_fast: Box<[(u64, u64, u16)]>,
	/// Inline software TLB tables (read and write) and cross-page/indirect dispatch cache.
	tlb_r: Box<[TlbEntry; TLB_SIZE]>,
	tlb_w: Box<[TlbEntry; TLB_SIZE]>,
	jmp_cache: Box<[JmpEntry; JMP_CACHE_SIZE]>,
	tlb_key: (u64, u8, u64, u64, bool, usize, usize),
	jmp_key: (u64, u32, u32, u32, u64),
	tlb_dirty: bool,
	pending_interp: bool,
	last_icount: u64,
	last_cpl: u8,
	/// 1-bit-per-4KiB-page watched-code bitmap for unpaged flat-RAM writes.
	code_watch: Vec<u8>,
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
		let mut tlb_r = Box::new([TlbEntry::EMPTY; TLB_SIZE]);
		let mut tlb_w = Box::new([TlbEntry::EMPTY; TLB_SIZE]);
		let mut jmp_cache = Box::new([JmpEntry::EMPTY; JMP_CACHE_SIZE]);
		let tlb_r_ptr = tlb_r.as_mut_ptr();
		let tlb_w_ptr = tlb_w.as_mut_ptr();
		let jmp_cache_ptr = jmp_cache.as_mut_ptr();
		let mut st = Box::new(JitState::new(32));
		st.bus_read = Some(bus_read);
		st.bus_write = Some(bus_write);
		st.code_xlate = Some(code_xlate);
		st.phys_read = Some(phys_read);
		st.probe = Some(probe);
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
			misses_fast: vec![(u64::MAX, 0, 0); MISS_SLOTS].into_boxed_slice(),
			tlb_r,
			tlb_w,
			jmp_cache,
			tlb_key: (u64::MAX, u8::MAX, 0, 0, false, 0, 0),
			jmp_key: (u64::MAX, 0, 0, 0, u64::MAX),
			tlb_dirty: true,
			pending_interp: false,
			last_icount: 0,
			last_cpl: u8::MAX,
			code_watch: Vec::new(),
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

	fn flush_tlb(&mut self) {
		if self.ctx.tlb_r_len > TLB_DIRTY_CAP {
			for e in self.tlb_r.iter_mut() {
				e.tag = u64::MAX;
			}
		} else {
			for &idx in &self.ctx.tlb_r_dirty[..self.ctx.tlb_r_len] {
				self.tlb_r[idx as usize].tag = u64::MAX;
			}
		}
		self.ctx.tlb_r_len = 0;
		if self.ctx.tlb_w_len > TLB_DIRTY_CAP {
			for e in self.tlb_w.iter_mut() {
				e.tag = u64::MAX;
			}
		} else {
			for &idx in &self.ctx.tlb_w_dirty[..self.ctx.tlb_w_len] {
				self.tlb_w[idx as usize].tag = u64::MAX;
			}
		}
		self.ctx.tlb_w_len = 0;
	}

	fn flush_tlb_w(tlb_w: &mut [TlbEntry; TLB_SIZE], dirty: &[u16; TLB_DIRTY_CAP], len: &mut usize) {
		if *len > TLB_DIRTY_CAP {
			for e in tlb_w.iter_mut() {
				e.tag = u64::MAX;
			}
		} else {
			for &idx in &dirty[..*len] {
				tlb_w[idx as usize].tag = u64::MAX;
			}
		}
		*len = 0;
	}

	fn bump_jmp_gen(&mut self) {
		let next = self.st.jmp_gen.wrapping_add(1);
		if next == 0 {
			for e in self.jmp_cache.iter_mut() {
				e.epoch = 0;
			}
			self.st.jmp_gen = 1;
		} else {
			self.st.jmp_gen = next;
		}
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

impl BlockExecutor for JitExecutor {
	fn execute(&mut self, cpu: &mut Cpu, board: &mut Board, max: u64) -> Option<u64> {
		STATS.calls.fetch_add(1, Ordering::Relaxed);
		if !board.hw.code_writes.is_empty() {
			self.tlb_dirty = true;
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
			self.tlb_dirty = true;
			STATS.flushes.fetch_add(1, Ordering::Relaxed);
		}
		if self.pending_interp {
			self.pending_interp = false;
			if cpu.sys.paging() && !(self.last_cpl == 3 && cpu.sys.cpl == 3 && cpu.sys.icount == self.last_icount.wrapping_add(1)) {
				self.tlb_dirty = true;
			}
		}
		if cpu.rflags & (TF | VM) != 0 || cpu.sys.dr[7] & 0xFF != 0 || cpu.sys.cr4 & CR4_SMAP != 0 {
			self.tlb_dirty = true;
			STATS.interp_steps.fetch_add(1, Ordering::Relaxed);
			return None;
		}
		// misses that hold until the JIT's generation changes skip the state copy and lookups
		let mut lin = cpu.seg[vibe_cpu::CS].base.wrapping_add(cpu.rip);
		if cpu.mode != Mode::Bits64 {
			lin &= 0xFFFF_FFFF;
		}
		let tag = lin ^ ((cpu.mode as u64) << 62) ^ cpu.sys.cr3.rotate_left(17);
		let slot = (lin ^ (lin >> 12)) as usize & (MISS_SLOTS - 1);
		if let Some(j) = &self.jit {
			let m = &mut self.misses_fast[slot];
			if m.0 == tag && m.1 == j.generation() && m.2 > 0 {
				// recheck now and then: a cached miss is only ever a missed chance to run
				// compiled code, never a wrong result
				m.2 -= 1;
				self.pending_interp = true;
				self.last_icount = cpu.sys.icount;
				self.last_cpl = cpu.sys.cpl;
				STATS.interp_steps.fetch_add(1, Ordering::Relaxed);
				return None;
			}
		}
		let amd = cpu.amd;
		if self.jit.as_ref().is_none_or(|j| j.options().amd != amd) {
			self.write_aot();
			let mut j = Jit::new(Options { memory: MemoryModel::Callback, max_insns: 64, amd, link: true, loops: true, machine: true, hot: self.hot, background: self.workers });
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
		}
		let cur_tlb_key = (
			cpu.sys.cr3,
			cpu.sys.cpl,
			cpu.sys.cr0,
			cpu.sys.cr4,
			board.hw.chip.a20,
			board.hw.ram.as_ptr() as usize,
			board.hw.ram.len(),
		);
		let mode_bits = match cpu.mode {
			Mode::Bits16 => 16u32,
			Mode::Bits32 => 32u32,
			Mode::Bits64 => 64u32,
		};
		let inval_gen = self.jit.as_ref().unwrap().inval_generation();
		let unpaged_flat = !cpu.sys.paging() && board.hw.chip.a20 && !board.hw.ram.is_empty();
		let pmode = cpu.sys.protected() && cpu.rflags & vibe_cpu::system::FLAG_VM == 0;
		let mut seg_min_arr = [0u64; 6];
		let mut seg_lim_arr = [0u32; 6];
		for i in 0..6 {
			let (min, limit) = seg_bounds(&cpu.seg[i], cpu.sys.seg_attr[i], pmode);
			seg_min_arr[i] = min;
			seg_lim_arr[i] = limit;
		}
		let flat_segs = mode_bits == 32
			&& cpu.seg[crate::ES].base == 0
			&& cpu.seg[SS].base == 0
			&& cpu.seg[crate::DS].base == 0
			&& seg_min_arr[crate::ES] == 0
			&& seg_min_arr[SS] == 0
			&& seg_min_arr[crate::DS] == 0
			&& seg_lim_arr[crate::ES] == u32::MAX
			&& seg_lim_arr[SS] == u32::MAX
			&& seg_lim_arr[crate::DS] == u32::MAX;
		let cfg_bits = (cpu.seg[SS].big as u32) | ((flat_segs as u32) << 1) | ((unpaged_flat as u32) << 2);
		let cur_jmp_key = (cpu.seg[vibe_cpu::CS].base, cpu.seg[vibe_cpu::CS].limit, cfg_bits, mode_bits, inval_gen);
		if self.tlb_dirty || cur_tlb_key != self.tlb_key {
			self.flush_tlb();
			self.bump_jmp_gen();
			self.tlb_key = cur_tlb_key;
			self.jmp_key = cur_jmp_key;
			self.tlb_dirty = false;
		} else if cur_jmp_key != self.jmp_key {
			self.bump_jmp_gen();
			self.jmp_key = cur_jmp_key;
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
		for i in 0..6 {
			st.seg_base[i] = cpu.seg[i].base;
			st.seg_min[i] = seg_min_arr[i];
			st.seg_limit[i] = seg_lim_arr[i];
			st.seg_sel[i] = cpu.seg[i].selector;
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
		st.ss_big = cpu.seg[SS].big as u32;
		st.kernel_gs_base = cpu.sys.kernel_gs_base;
		st.tsc_base = cpu.sys.tsc.wrapping_add(cpu.sys.icount).wrapping_add(max);
		st.tsc_aux = if cpu.sys.msrs.is_empty() { 0 } else { *cpu.sys.msrs.get(&0xC000_0103).unwrap_or(&0) as u32 };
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
		st.budget = max as i64;
		self.ctx.cpu = cpu;
		self.ctx.board = board;
		self.ctx.st = st;
		st.bus_ctx = &mut *self.ctx as *mut Ctx as *mut c_void;
		let jit = self.jit.as_mut().unwrap();
		let exit = jit.run(st);
		st.xmm_ptr = std::ptr::null_mut();
		st.ymmh_ptr = std::ptr::null_mut();
		if matches!(exit, Exit::Fault(_)) {
			self.tlb_dirty = true;
		}
		let mut added_code_page = false;
		let new_blocks = jit.take_new_blocks();
		for (page, off, n) in new_blocks {
			let is_new = !self.ctx.code_map.contains_key(&page);
			let m = self.ctx.code_map.entry(page).or_insert_with(|| Box::new([0u64; 64]));
			mark(m, off as usize, n as usize);
			board.hw.watch_code_page(page);
			if is_new {
				added_code_page = true;
				Self::set_code_watch(&mut self.code_watch, page, true);
			}
		}
		if added_code_page {
			Self::flush_tlb_w(&mut self.tlb_w, &self.ctx.tlb_w_dirty, &mut self.ctx.tlb_w_len);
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
			self.pending_interp = true;
			self.last_icount = cpu.sys.icount;
			self.last_cpl = cpu.sys.cpl;
			STATS.interp_steps.fetch_add(1, Ordering::Relaxed);
			if let Some(j) = &self.jit
				&& j.miss_is_stable()
			{
				self.misses_fast[slot] = (tag, j.generation(), 256);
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
		cpu.seg[vibe_cpu::FS].base = st.seg_base[vibe_cpu::FS];
		cpu.seg[vibe_cpu::GS].base = st.seg_base[vibe_cpu::GS];
		cpu.sys.kernel_gs_base = st.kernel_gs_base;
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
