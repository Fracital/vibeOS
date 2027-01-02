//! Shared-memory x86-to-WebAssembly dynamic block JIT compiler for `vibe-core.wasm`.
//!
//! Compiles batches of hot 32-bit flat protected-mode (paged or unpaged) and 16-bit real-mode
//! basic blocks into a single `WebAssembly.Module` that imports `vibe-core.wasm`'s own
//! `WebAssembly.Memory`. Guest GPRs, EIP, EFLAGS, RAM base, and software TLB live directly inside
//! linear memory (`JitState`), so V8 TurboFan / SpiderMonkey Ion compiles hot guest x86 straight
//! to native host machine code with zero JS/WASM crossings on TLB hits and intra-batch branches.
//!
//! Safety guarantees:
//! - Unsupported opcodes, segment overrides (other than CS/DS/SS/ES), LOCK/REPNE, I/O, HLT, INT,
//!   privileged instructions, cross-page memory accesses, and faults bail cleanly back to `vibe-cpu`
//!   at the exact faulting/unsupported instruction EIP.
//! - Software TLB (`tlb_r_*` / `tlb_w_*`) never caches a write entry for any physical page that
//!   holds compiled JIT code, so SMC writes always trap into `env.tlb_miss(va, 1)` and bail cleanly.

use std::collections::{HashMap, HashSet, VecDeque};
use vibe_dev::ram::Ram;

pub const TLB_BITS: usize = 12;
pub const TLB_SIZE: usize = 1 << TLB_BITS;
pub const TLB_MASK: u32 = (TLB_SIZE as u32) - 1;
pub const TLB_INVALID: u32 = 0xFFFF_FFFF;
const TLB_INVALID_U64: u64 = TLB_INVALID as u64;
#[inline]
fn pack_tlb(tag: u32, phys: u32) -> u64 {
	(tag as u64) | ((phys as u64) << 32)
}

pub const EXIT_BUDGET: u32 = 0;
pub const EXIT_CHAIN: u32 = 1;
pub const EXIT_BAIL: u32 = 2;
pub const EXIT_TLB_MISS_R: u32 = 3;
pub const EXIT_TLB_MISS_W: u32 = 4;
pub const EXIT_SMC: u32 = 5;

pub const MODE_IS32: u32 = 1 << 0;
pub const MODE_PAGING: u32 = 1 << 1;
pub const MODE_USER: u32 = 1 << 2;
pub const MODE_ELIGIBLE: u32 = 1 << 3;
pub const MODE_PAE: u32 = 1 << 4;
pub const MODE_PRIV: u32 = 1 << 5;
pub const MODE_SSE_OK: u32 = 1 << 6;
pub const MODE_PM16: u32 = 1 << 7;
pub const MODE_IOPL_OK: u32 = 1 << 8;
pub const MODE_V86: u32 = 1 << 9;
pub const MODE_A20: u32 = 1 << 10;

/// Computes a linear instruction-fetch address for 32-bit, PM16, paged V86, or 16-bit real mode.
/// Only unpaged 16-bit real mode with A20 disabled wraps bit 20 onto 0x00000..=0x0FFEF.
#[inline]
pub(crate) fn linear_code_addr(cs_base: u32, ip: u32, is32: bool, pm16: bool, paging: bool, a20: bool) -> u32 {
	if is32 {
		ip
	} else if pm16 || paging || a20 {
		cs_base.wrapping_add(ip & 0xFFFF)
	} else {
		cs_base.wrapping_add(ip & 0xFFFF) & 0xFFFFF
	}
}

pub const MAX_BATCH_BLOCKS: usize = 128;
pub const MAX_BATCH_EST_BYTES: usize = 81_920;
// Sentinel skip_count (with null skip_ptr) to disable BFS expansion on multi-seed super-batches.
pub const COMPILE_FLAG_NO_BFS: u32 = 0x8000_0000;
pub const MAX_BLOCK_INSNS: usize = 64;
pub const MAX_BLOCK_BYTES: usize = 512;
pub const SMC_THRASH_LIMIT: u32 = 4;
pub const SMC_DATA_ONLY_QUARANTINE_LIMIT: u32 = 8;
// Real-mode DOS/Win1-3 segments routinely co-locate mutable globals/flags/buffers inside the same
// 4 KiB page as hot kernel code (e.g. win30 0x15000/0x18000/0x19000/0x20000). Use a higher
// data-only quarantine threshold when exact code_snaps confirm no instruction bytes changed so
// one-byte global writes do not permanently ban the entire code page.
pub const SMC_DATA_ONLY_QUARANTINE_LIMIT_REAL16: u32 = 256;
// Strictly below TLB_MISS_COOLDOWN_THRESHOLD (4) so mixed GDT+data pages (e.g. wince600
// 0x8023097b) move to gdt_thrash_pages + invalidate_seg_cache() before triggering an
// 8,192-insn interpreter cooldown. FS/GS pops still read live GDT bytes via IMP_LOAD_SEG.
pub const GDT_THRASH_LIMIT: u32 = 3;

// EFLAGS bit masks
const FLAG_CF: u32 = 1 << 0;
const FLAG_PF: u32 = 1 << 2;
const FLAG_AF: u32 = 1 << 4;
const FLAG_ZF: u32 = 1 << 6;
const FLAG_SF: u32 = 1 << 7;
const FLAG_IF: u32 = 1 << 9;
const FLAG_DF: u32 = 1 << 10;
const FLAG_OF: u32 = 1 << 11;

const FLAG_SZP: u32 = FLAG_SF | FLAG_ZF | FLAG_PF;
const FLAG_ARITH: u32 = FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_CF | FLAG_AF | FLAG_OF;
const FLAG_INC: u32 = FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_AF | FLAG_OF;
const FLAG_LOGIC: u32 = FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_CF | FLAG_OF;

// Byte offsets inside `JitState` (must match `#[repr(C)]` layout below).
const ST_GPR: u32 = 0; // 8 * u32 = 32 bytes
const ST_EIP: u32 = 32;
const ST_EFLAGS: u32 = 36;
const ST_EXECUTED: u32 = 40;
const ST_EXIT_REASON: u32 = 44;
const ST_RAM_BASE: u32 = 48;
const ST_RAM_LEN: u32 = 52;
const ST_TLB_R_TAG: u32 = 56;
const ST_TLB_R_PHYS: u32 = 60;
const ST_TLB_W_TAG: u32 = 64;
const ST_TLB_W_PHYS: u32 = 68;
const ST_CR3: u32 = 72;
const ST_CS_BASE: u32 = 76;
const ST_DS_BASE: u32 = 80;
const ST_SS_BASE: u32 = 84;
const ST_ES_BASE: u32 = 88;
const ST_FS_BASE: u32 = 92;
#[allow(dead_code)]
const ST_MODE_FLAGS: u32 = 96;
#[allow(dead_code)]
const ST_MISS_VA: u32 = 100;
const ST_GS_BASE: u32 = 128;
const ST_FS_SEL: u32 = 132;
const ST_GS_SEL: u32 = 136;
const ST_CS_SEL: u32 = 140;
const ST_XMM: u32 = 144; // 8 * 16 bytes = 128 bytes (4x u32 per xmm0..xmm7)
const ST_FS_ALT_SEL: u32 = 272;
const ST_FS_ALT_BASE: u32 = 276;
const ST_FS_ALT_VALID: u32 = 280;
const ST_FS_CUR_VALID: u32 = 284;
const ST_GS_ALT_SEL: u32 = 288;
const ST_GS_ALT_BASE: u32 = 292;
const ST_GS_ALT_VALID: u32 = 296;
const ST_GS_CUR_VALID: u32 = 300;
const ST_FS_GS_DIRTY: u32 = 304;
const ST_MM: u32 = 312; // 8 * 8 bytes = 64 bytes (mm0..mm7, 8-byte aligned)
const ST_MM_DIRTY: u32 = 376;
const ST_MM_EMMS: u32 = 380;
const ST_MM_ALLOWED: u32 = 384;
const ST_CR0: u32 = core::mem::offset_of!(JitState, cr0) as u32;
const ST_IRQ_PENDING: u32 = core::mem::offset_of!(JitState, irq_pending) as u32;
const ST_CR2: u32 = core::mem::offset_of!(JitState, cr2) as u32;
const ST_ES_SEL: u32 = core::mem::offset_of!(JitState, es_sel) as u32;
const ST_DS_SEL: u32 = core::mem::offset_of!(JitState, ds_sel) as u32;
const ST_SS_SEL: u32 = core::mem::offset_of!(JitState, ss_sel) as u32;
const ST_V86_SEG_DIRTY: u32 = core::mem::offset_of!(JitState, v86_seg_dirty) as u32;
const ST_R3_IRET_OK: u32 = core::mem::offset_of!(JitState, r3_iret_ok) as u32;
const ST_WAIT_OK: u32 = core::mem::offset_of!(JitState, wait_ok) as u32;
const ST_R1_IRET_OK: u32 = core::mem::offset_of!(JitState, r1_iret_ok) as u32;
const ST_SEG_LIMIT: u32 = core::mem::offset_of!(JitState, seg_limit) as u32;
const MAX_CODE_SNAPS: usize = 2048; // hard ceiling ~9.0 MiB (4,632 B/page)
const MAX_CODE_VA_MAPS: usize = 4096;
const MAX_ALIASES_PER_VA: usize = 8;
const MAX_REMAPPED_PAGES: usize = 1024;

/// Shared CPU + memory bridge struct living in `vibe-core.wasm` linear memory.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct JitState {
	pub gpr: [u32; 8],
	pub eip: u32,
	pub eflags: u32,
	pub executed: u32,
	pub exit_reason: u32,
	pub ram_base: u32,
	pub ram_len: u32,
	pub tlb_r_tag_ptr: u32,
	pub tlb_r_phys_ptr: u32,
	pub tlb_w_tag_ptr: u32,
	pub tlb_w_phys_ptr: u32,
	pub cr3: u32,
	pub cs_base: u32,
	pub ds_base: u32,
	pub ss_base: u32,
	pub es_base: u32,
	pub fs_base: u32,
	pub mode_flags: u32,
	pub miss_va: u32,
	/// Pending `hw.code_writes.len()` count drained by `vibe_jit_take_dirty_pages` (ABI offset 104).
	pub code_epoch: u32,
	pub jit_insns_total_lo: u32,
	pub jit_insns_total_hi: u32,
	pub jit_blocks_hit: u32,
	pub jit_bails: u32,
	pub jit_tlb_misses: u32,
	pub gs_base: u32,
	pub fs_sel: u32,
	pub gs_sel: u32,
	pub cs_sel: u32,
	pub xmm: [[u32; 4]; 8],
	pub fs_alt_sel: u32,
	pub fs_alt_base: u32,
	pub fs_alt_valid: u32,
	pub fs_cur_valid: u32,
	pub gs_alt_sel: u32,
	pub gs_alt_base: u32,
	pub gs_alt_valid: u32,
	pub gs_cur_valid: u32,
	pub fs_gs_dirty: u32,
	pub _pad_mm: u32,
	pub mm: [u64; 8],
	pub mm_dirty: u32,
	pub mm_emms: u32,
	pub mm_allowed: u32,
	pub cr0: u32,
	pub es_sel: u32,
	pub ds_sel: u32,
	pub irq_pending: u32,
	pub cr2: u32,
	pub ss_sel: u32,
	pub v86_seg_dirty: u32,
	pub r3_iret_ok: u32,
	/// 1 when FWAIT (0x9B) cannot raise #NM (CR0.TS && CR0.MP) or #MF (FPU.SW.ES && CR0.NE).
	pub wait_ok: u32,
	pub r1_iret_ok: u32,
	/// Byte-granular descriptor limits for [ES, CS, SS, DS] enforced in MODE_PM16.
	pub seg_limit: [u32; 4],
}

pub struct JitTlbBank {
	pub cr3: u32,
	pub tlb_mode: u32,
	pub last_used: u32,
	pub tlb_r: Box<[u64; TLB_SIZE]>,
	pub tlb_w: Box<[u64; TLB_SIZE]>,
	pub tlb_r_global: Box<[u64; TLB_SIZE / 64]>,
	pub tlb_w_global: Box<[u64; TLB_SIZE / 64]>,
	pub tlb_tracked: Vec<(u16, u32, u32, u32, u32)>,
	pub tlb_tracked_overflow: bool,
}

impl JitTlbBank {
	fn new(cr3: u32, tlb_mode: u32) -> Self {
		Self {
			cr3,
			tlb_mode,
			last_used: 0,
			tlb_r: Box::new([TLB_INVALID_U64; TLB_SIZE]),
			tlb_w: Box::new([TLB_INVALID_U64; TLB_SIZE]),
			tlb_r_global: Box::new([0; TLB_SIZE / 64]),
			tlb_w_global: Box::new([0; TLB_SIZE / 64]),
			tlb_tracked: Vec::with_capacity(512),
			tlb_tracked_overflow: false,
		}
	}
}

/// Per-page exact byte snapshot of compiled instruction bytes for sub-page SMC filtering.
pub struct CodePageSnap {
	/// Bit `off & 63` of `mask[off >> 6]` is 1 iff byte `off` was decoded into a live batch.
	pub mask: [u64; 64],
	pub bytes: Box<[u8; 4096]>,
}

impl CodePageSnap {
	fn new() -> Self {
		Self {
			mask: [0u64; 64],
			bytes: Box::new([0u8; 4096]),
		}
	}
}

#[derive(Clone, Copy, Default)]
pub struct CachedSegDesc {
	pub sel: u16,
	pub base: u64,
	pub limit: u32,
	pub attr: u16,
	pub desc: u64,
	pub valid: bool,
}

/// Persistent host-side JIT state owned by `Host`.
pub struct JitContext {
	pub state: JitState,
	pub tlb_r: Box<[u64; TLB_SIZE]>,
	pub tlb_w: Box<[u64; TLB_SIZE]>,
	/// 512-byte bitmasks marking global (PTE.G && CR4.PGE) entries per TLB slot.
	pub tlb_r_global: Box<[u64; TLB_SIZE / 64]>,
	pub tlb_w_global: Box<[u64; TLB_SIZE / 64]>,
	tlb_banks: Vec<JitTlbBank>,
	/// Tracked non-PAE 32-bit TLB entries `(slot, pde_pa, pde_val, pte_pa, pte_val)` for selective same-CR3 flushes.
	tlb_tracked: Vec<(u16, u32, u32, u32, u32)>,
	tlb_tracked_overflow: bool,
	tlb_bank_clock: u32,
	/// Static zero page mapped read-only for unallocated sparse chunked RAM reads.
	pub zero_page: Box<[u8; 4096]>,
	pub code_pages: HashSet<u32>,
	/// Maps `host_page_ptr` back to guest `phys_page` only for SMC eviction checks.
	pub code_page_ptrs: HashSet<u32>,
	/// Real code-byte SMC invalidation counts per physical page (excludes LRU evictions and data-only writes).
	pub smc_page_hits: HashMap<u32, u32>,
	/// Mixed code+data physical pages excluded from future BFS expansion and page watches.
	pub smc_thrash_pages: HashSet<u32>,
	/// Count of unchanged-code dirty writes per physical page before quarantine.
	pub data_only_smc_hits: HashMap<u32, u32>,
	/// Exact compiled instruction bytes per protected 4 KiB physical page (capped at `MAX_CODE_SNAPS`).
	pub code_snaps: HashMap<u32, CodePageSnap>,
	/// Physical pages containing the active GDT; never mapped writable in `tlb_w` and invalidate FS/GS cache on write.
	pub gdt_pages: HashSet<u32>,
	pub gdt_write_hits: HashMap<u32, u32>,
	pub gdt_thrash_pages: HashSet<u32>,
	pub gdt_base_cached: u64,
	pub gdt_limit_cached: u16,
	pub gdt_cr3_cached: u32,
	pub gdt_tlb_seq_cached: u64,
	pub fs_cur: CachedSegDesc,
	pub fs_alt: CachedSegDesc,
	pub gs_cur: CachedSegDesc,
	pub gs_alt: CachedSegDesc,
	/// Pairs of `(entry_eip, block_id)` followed by `0xFFFF_FFFF` sentinel and unique `phys_page` list.
	/// Layout: `[block_count, page_count, eip0, id0, ..., phys_page0, ...]`
	pub last_meta: Vec<u32>,
	/// Metadata flags for the most recently compiled batch: bit 0 = uses SSE.
	pub last_batch_flags: u32,
	pub last_cr3: u32,
	pub last_tlb_flush_seq: u64,
	pub last_global_flush_seq: u64,
	pub last_tlb_mode: u32,
	/// True when a writable TLB slot was filled pointing at flat SVGA LFB VRAM since the last sync_out.
	pub vram_written: bool,
	/// `(tlb_slot, vram_off)` pairs mapped writable into the software TLB since the last `sync_out`.
	/// Evicted on every `take_vram_dirty()` so later writes always trap and mark VRAM dirty.
	vram_tlb_slots: Vec<(u16, u32)>,
	/// Set when more than 2048 VRAM write mappings occur in one batch so `take_vram_dirty()`
	/// invalidates all writable TLB entries instead of leaving 2049th+ pages permanently mapped.
	vram_tlb_overflow: bool,
	/// Tracked `(masked_cr3, pae, user, va_page) -> [(pa_page, unmapped)]` code translations for
	/// selective same-CR3 flushes and WinCE slot-0 PA-alias parking.
	code_va_maps: HashMap<(u32, bool, bool, u32), Vec<(u32, bool)>>,
	code_va_map_entries: usize,
	remapped_pages: Vec<u32>,
	remapped_overflow: bool,
}

impl Default for JitContext {
	fn default() -> Self {
		let mut ctx = Self {
			state: JitState::default(),
			tlb_r: Box::new([TLB_INVALID_U64; TLB_SIZE]),
			tlb_w: Box::new([TLB_INVALID_U64; TLB_SIZE]),
			tlb_r_global: Box::new([0; TLB_SIZE / 64]),
			tlb_w_global: Box::new([0; TLB_SIZE / 64]),
			tlb_banks: Vec::new(),
			tlb_tracked: Vec::with_capacity(512),
			tlb_tracked_overflow: false,
			tlb_bank_clock: 0,
			zero_page: Box::new([0; 4096]),
			code_pages: HashSet::new(),
			code_page_ptrs: HashSet::new(),
			smc_page_hits: HashMap::new(),
			smc_thrash_pages: HashSet::new(),
			data_only_smc_hits: HashMap::new(),
			code_snaps: HashMap::new(),
			gdt_pages: HashSet::new(),
			gdt_write_hits: HashMap::new(),
			gdt_thrash_pages: HashSet::new(),
			gdt_base_cached: 0,
			gdt_limit_cached: 0,
			gdt_cr3_cached: 0xFFFF_FFFF,
			gdt_tlb_seq_cached: 0,
			fs_cur: CachedSegDesc::default(),
			fs_alt: CachedSegDesc::default(),
			gs_cur: CachedSegDesc::default(),
			gs_alt: CachedSegDesc::default(),
			last_meta: Vec::new(),
			last_batch_flags: BATCH_FLAG_USES_SSE,
			last_cr3: 0xFFFF_FFFF,
			last_tlb_flush_seq: 0,
			last_global_flush_seq: 0,
			last_tlb_mode: 0xFFFF_FFFF,
			vram_written: false,
			vram_tlb_slots: Vec::new(),
			vram_tlb_overflow: false,
			code_va_maps: HashMap::new(),
			code_va_map_entries: 0,
			remapped_pages: Vec::new(),
			remapped_overflow: false,
		};
		ctx.refresh_ptrs();
		ctx
	}
}

impl JitContext {
	pub fn refresh_ptrs(&mut self) {
		// Pack (tag: u32, phys: u32) as u64 in tlb_r/tlb_w so hot reads/writes need 1 i64.load.
		// Keep JitState *_phys_ptr fields in place (0) to preserve all struct ABI offsets.
		self.state.tlb_r_tag_ptr = self.tlb_r.as_mut_ptr() as u32;
		self.state.tlb_r_phys_ptr = 0;
		self.state.tlb_w_tag_ptr = self.tlb_w.as_mut_ptr() as u32;
		self.state.tlb_w_phys_ptr = 0;
	}

	#[inline]
	fn set_global_bit(bits: &mut [u64; TLB_SIZE / 64], slot: usize, global: bool) {
		let word = slot >> 6;
		let mask = 1u64 << (slot & 63);
		if global {
			bits[word] |= mask;
		} else {
			bits[word] &= !mask;
		}
	}

	/// Clears only non-global TLB slots (preserving PTE.G kernel slots while CR4.PGE is set).
	pub fn flush_tlb_nonglobal(&mut self) {
		for w in 0..(TLB_SIZE / 64) {
			let rg = self.tlb_r_global[w];
			let wg = self.tlb_w_global[w];
			if rg == u64::MAX && wg == u64::MAX {
				continue;
			}
			let base = w << 6;
			let mut r_clear = !rg;
			while r_clear != 0 {
				let bit = r_clear.trailing_zeros() as usize;
				self.tlb_r[base + bit] = TLB_INVALID_U64;
				r_clear &= r_clear - 1;
			}
			let mut w_clear = !wg;
			while w_clear != 0 {
				let bit = w_clear.trailing_zeros() as usize;
				self.tlb_w[base + bit] = TLB_INVALID_U64;
				w_clear &= w_clear - 1;
			}
		}
		self.tlb_banks.clear();
	}

	pub fn flush_tlb(&mut self) {
		self.tlb_r.fill(TLB_INVALID_U64);
		self.tlb_w.fill(TLB_INVALID_U64);
		self.tlb_r_global.fill(0);
		self.tlb_w_global.fill(0);
		self.tlb_banks.clear();
		self.tlb_tracked.clear();
		self.tlb_tracked_overflow = false;
		self.last_cr3 = 0xFFFF_FFFF;
		self.last_tlb_flush_seq = 0;
		self.last_global_flush_seq = 0;
		self.last_tlb_mode = 0xFFFF_FFFF;
	}

	/// Selectively invalidates only TLB slots whose backing PDE/PTE changed on a same-CR3
	/// non-PAE 32-bit TLB flush (e.g. WinCE 2.0 slot switch at `0x8020bf12: mov cr3, eax`).
	/// Falls back to a full `flush_tlb()` when overflowed or when mode/CR3 does not match.
	pub fn flush_tlb_same_cr3(&mut self, ram: &Ram, cr3: u32, paging: bool, pae: bool) {
		if !paging || pae || cr3 != self.last_cr3 || self.tlb_tracked_overflow || self.tlb_tracked.is_empty() {
			self.flush_tlb();
			return;
		}
		self.tlb_banks.clear();
		let mut i = 0;
		while i < self.tlb_tracked.len() {
			let (slot, pde_pa, pde_val, pte_pa, pte_val) = self.tlb_tracked[i];
			let pde_ok = Self::read_ram_u32(ram, pde_pa as u64) == Some(pde_val);
			let pte_ok = pde_ok && (pte_pa == u32::MAX || Self::read_ram_u32(ram, pte_pa as u64) == Some(pte_val));
			if pte_ok {
				i += 1;
			} else {
				let s = slot as usize;
				if s < TLB_SIZE {
					self.tlb_r[s] = TLB_INVALID_U64;
					self.tlb_w[s] = TLB_INVALID_U64;
					Self::set_global_bit(&mut self.tlb_r_global, s, false);
					Self::set_global_bit(&mut self.tlb_w_global, s, false);
				}
				self.tlb_tracked.swap_remove(i);
			}
		}
	}

	fn track_tlb_slot_32(&mut self, ram: &Ram, cr3: u32, va: u32, slot: u16) {
		if self.tlb_tracked_overflow {
			return;
		}
		let pde_pa = (cr3 & !0xFFF) + ((va >> 22) * 4);
		let Some(pde) = Self::read_ram_u32(ram, pde_pa as u64) else {
			self.tlb_tracked_overflow = true;
			return;
		};
		if pde & 1 == 0 {
			self.tlb_tracked_overflow = true;
			return;
		}
		let (pte_pa, pte) = if pde & 0x80 != 0 {
			(u32::MAX, 0)
		} else {
			let ppa = (pde & !0xFFF) + (((va >> 12) & 0x3FF) * 4);
			let Some(pv) = Self::read_ram_u32(ram, ppa as u64) else {
				self.tlb_tracked_overflow = true;
				return;
			};
			(ppa, pv)
		};
		if let Some(existing) = self.tlb_tracked.iter_mut().find(|e| e.0 == slot) {
			*existing = (slot, pde_pa, pde, pte_pa, pte);
		} else if self.tlb_tracked.len() < 512 {
			self.tlb_tracked.push((slot, pde_pa, pde, pte_pa, pte));
		} else {
			self.tlb_tracked_overflow = true;
		}
	}

	/// Switches the active software TLB to `cr3` under the current `last_tlb_mode`.
	pub fn switch_cr3(&mut self, cr3: u32) {
		self.switch_tlb_bank(cr3, self.last_tlb_mode);
	}

	/// Switches the active software TLB to `(cr3, tlb_mode)`, preserving up to 4 hot banks
	/// so both CR3 context switches and same-CR3 Ring 0/1 <-> Ring 3 flips (WinCE 2.0) avoid
	/// wiping all 4096 entries and tracked non-PAE slots.
	pub fn switch_tlb_bank(&mut self, cr3: u32, tlb_mode: u32) {
		if cr3 == self.last_cr3 && tlb_mode == self.last_tlb_mode {
			return;
		}
		self.tlb_bank_clock = self.tlb_bank_clock.wrapping_add(1);
		let clock = self.tlb_bank_clock;
		if self.last_cr3 != 0xFFFF_FFFF && self.last_tlb_mode != 0xFFFF_FFFF {
			let old_cr3 = self.last_cr3;
			let old_mode = self.last_tlb_mode;
			if let Some(pos) = self.tlb_banks.iter().position(|b| b.cr3 == old_cr3 && b.tlb_mode == old_mode) {
				std::mem::swap(&mut self.tlb_r, &mut self.tlb_banks[pos].tlb_r);
				std::mem::swap(&mut self.tlb_w, &mut self.tlb_banks[pos].tlb_w);
				std::mem::swap(&mut self.tlb_r_global, &mut self.tlb_banks[pos].tlb_r_global);
				std::mem::swap(&mut self.tlb_w_global, &mut self.tlb_banks[pos].tlb_w_global);
				std::mem::swap(&mut self.tlb_tracked, &mut self.tlb_banks[pos].tlb_tracked);
				std::mem::swap(&mut self.tlb_tracked_overflow, &mut self.tlb_banks[pos].tlb_tracked_overflow);
				self.tlb_banks[pos].last_used = clock;
			} else if self.tlb_banks.len() < 4 {
				let mut bank = JitTlbBank::new(old_cr3, old_mode);
				bank.last_used = clock;
				std::mem::swap(&mut self.tlb_r, &mut bank.tlb_r);
				std::mem::swap(&mut self.tlb_w, &mut bank.tlb_w);
				std::mem::swap(&mut self.tlb_r_global, &mut bank.tlb_r_global);
				std::mem::swap(&mut self.tlb_w_global, &mut bank.tlb_w_global);
				std::mem::swap(&mut self.tlb_tracked, &mut bank.tlb_tracked);
				std::mem::swap(&mut self.tlb_tracked_overflow, &mut bank.tlb_tracked_overflow);
				self.tlb_banks.push(bank);
			} else if let Some((evict_idx, _)) = self.tlb_banks.iter().enumerate().min_by_key(|(_, b)| b.last_used) {
				self.tlb_banks[evict_idx].cr3 = old_cr3;
				self.tlb_banks[evict_idx].tlb_mode = old_mode;
				self.tlb_banks[evict_idx].last_used = clock;
				std::mem::swap(&mut self.tlb_r, &mut self.tlb_banks[evict_idx].tlb_r);
				std::mem::swap(&mut self.tlb_w, &mut self.tlb_banks[evict_idx].tlb_w);
				std::mem::swap(&mut self.tlb_r_global, &mut self.tlb_banks[evict_idx].tlb_r_global);
				std::mem::swap(&mut self.tlb_w_global, &mut self.tlb_banks[evict_idx].tlb_w_global);
				std::mem::swap(&mut self.tlb_tracked, &mut self.tlb_banks[evict_idx].tlb_tracked);
				std::mem::swap(&mut self.tlb_tracked_overflow, &mut self.tlb_banks[evict_idx].tlb_tracked_overflow);
			}
		}
		if let Some(pos) = self.tlb_banks.iter().position(|b| b.cr3 == cr3 && b.tlb_mode == tlb_mode) {
			std::mem::swap(&mut self.tlb_r, &mut self.tlb_banks[pos].tlb_r);
			std::mem::swap(&mut self.tlb_w, &mut self.tlb_banks[pos].tlb_w);
			std::mem::swap(&mut self.tlb_r_global, &mut self.tlb_banks[pos].tlb_r_global);
			std::mem::swap(&mut self.tlb_w_global, &mut self.tlb_banks[pos].tlb_w_global);
			std::mem::swap(&mut self.tlb_tracked, &mut self.tlb_banks[pos].tlb_tracked);
			std::mem::swap(&mut self.tlb_tracked_overflow, &mut self.tlb_banks[pos].tlb_tracked_overflow);
			self.tlb_banks.swap_remove(pos);
		} else {
			self.tlb_r.fill(TLB_INVALID_U64);
			self.tlb_w.fill(TLB_INVALID_U64);
			self.tlb_r_global.fill(0);
			self.tlb_w_global.fill(0);
			self.tlb_tracked.clear();
			self.tlb_tracked_overflow = false;
		}
		self.last_cr3 = cr3;
		self.last_tlb_mode = tlb_mode;
		// Swapping Box<[u32; TLB_SIZE]> moves active TLB addresses; refresh JitState pointers.
		self.refresh_ptrs();
	}

	pub fn invalidate_code_page(&mut self, ram: &Ram, phys_page: u32) {
		if self.code_pages.remove(&phys_page) {
			self.code_snaps.remove(&phys_page);
			self.data_only_smc_hits.remove(&phys_page);
			let mut removed = 0usize;
			self.code_va_maps.retain(|_, list| {
				let before = list.len();
				list.retain(|&(pa, _)| pa != phys_page);
				removed += before - list.len();
				!list.is_empty()
			});
			self.code_va_map_entries = self.code_va_map_entries.saturating_sub(removed);
			self.remapped_pages.retain(|&v| (v & !0xFFF) != phys_page);
			if let Some(host_ptr) = ram.page_ptr_ro(phys_page as u64).map(|p| p as u32) {
				self.code_page_ptrs.remove(&host_ptr);
			}
		}
	}

	/// Records a real code-byte SMC write against `phys_page`, quarantining it once hits reach
	/// `SMC_THRASH_LIMIT` so BFS stops expanding into mixed code+data pages (e.g. WinCE KData).
	pub fn record_dirty_code_page(&mut self, ram: &Ram, phys_page: u32) {
		let hits = self.smc_page_hits.entry(phys_page).or_insert(0);
		*hits = hits.saturating_add(1);
		if *hits >= SMC_THRASH_LIMIT {
			self.smc_thrash_pages.insert(phys_page);
		}
		self.invalidate_code_page(ram, phys_page);
	}

	pub fn clear_code_pages(&mut self) {
		self.code_pages.clear();
		self.code_page_ptrs.clear();
		self.code_snaps.clear();
		self.smc_page_hits.clear();
		self.smc_thrash_pages.clear();
		self.gdt_write_hits.clear();
		self.gdt_thrash_pages.clear();
		self.data_only_smc_hits.clear();
		self.code_va_maps.clear();
		self.code_va_map_entries = 0;
		self.remapped_pages.clear();
		self.remapped_overflow = false;
		self.flush_tlb();
	}

	/// Queues a tagged remap notification (`pa | 0` = real remap/evict, `pa | 1` = temporarily
	/// unmapped/park, `pa | 2` = mapped back to same PA/unpark), coalescing per physical page so
	/// a permanent eviction always dominates park/unpark.
	fn queue_remapped_entry(&mut self, entry: u32) {
		let phys = entry & !0xFFF;
		let tag = entry & 3;
		if let Some(slot) = self.remapped_pages.iter_mut().find(|v| (**v & !0xFFF) == phys) {
			let prev_tag = *slot & 3;
			if prev_tag == 0 {
				return;
			}
			if tag == 0 || prev_tag != tag {
				*slot = entry;
			}
			return;
		}
		if self.remapped_pages.len() >= MAX_REMAPPED_PAGES {
			self.remapped_overflow = true;
			return;
		}
		self.remapped_pages.push(entry);
	}

	fn has_unmapped_for_cr3(&self, key_cr3: u32, pa: u32) -> bool {
		self.code_va_maps.iter().any(|(&(k_cr3, _, _, _), list)| {
			k_cr3 == key_cr3 && list.iter().any(|&(p, u)| p == pa && u)
		})
	}

	/// Records a compiled code page's `(va_page -> pa_page)` mapping under its CR3/PAE/CPL class
	/// so same-CR3 `MOV CR3` flushes keep unchanged XIP/DLL/kernel pages alive and park occluded
	/// slot-0 PA aliases instead of permanently evicting them.
	pub fn record_code_va_page(&mut self, cr3: u32, pae: bool, user: bool, va_page: u32, pa_page: u32) {
		let key_cr3 = if pae { cr3 & 0xFFFF_FFE0 } else { cr3 & 0xFFFF_F000 };
		let key = (key_cr3, pae, user, va_page & !0xFFF);
		let pa = pa_page & !0xFFF;
		let mut to_queue: Vec<u32> = Vec::new();
		let mut check_unpark = false;
		{
			let list = self.code_va_maps.entry(key).or_default();
			let mut found = false;
			for &mut (old_pa, ref mut unmapped) in list.iter_mut() {
				if old_pa == pa {
					found = true;
					if *unmapped {
						*unmapped = false;
						check_unpark = true;
					}
				} else if !*unmapped {
					*unmapped = true;
					to_queue.push(old_pa | 1);
				}
			}
			if !found {
				if self.code_va_map_entries >= MAX_CODE_VA_MAPS {
					self.remapped_overflow = true;
					return;
				}
				if list.len() >= MAX_ALIASES_PER_VA {
					let (evicted_pa, _) = list.remove(0);
					self.code_va_map_entries = self.code_va_map_entries.saturating_sub(1);
					to_queue.push(evicted_pa);
				}
				list.push((pa, false));
				self.code_va_map_entries += 1;
			}
		}
		for entry in to_queue {
			self.queue_remapped_entry(entry);
		}
		if check_unpark && !self.has_unmapped_for_cr3(key_cr3, pa) {
			self.queue_remapped_entry(pa | 2);
		}
	}

	/// Re-walks tracked code VA pages for `cr3` after a same-CR3 `MOV CR3`.
	/// Both temporary unmaps and WinCE slot-0 VA->different-PA swaps park via `old_pa | 1` while
	/// keeping code-page write protection armed for SMC; returning to `old_pa` unparks via
	/// `old_pa | 2`. Permanent eviction (`old_pa | 0`) only occurs on > `MAX_ALIASES_PER_VA`
	/// distinct PAs sharing one VA page or on real SMC writes.
	pub fn collect_remapped_pages_for_cr3(&mut self, ram: &Ram, cr3: u32) {
		if self.remapped_overflow {
			return;
		}
		let mut to_queue: Vec<u32> = Vec::new();
		let mut reattach: Vec<(u32, u32)> = Vec::new();
		for (&(key_cr3, pae, user, va_page), list) in &mut self.code_va_maps {
			let cur_cr3 = if pae { cr3 & 0xFFFF_FFE0 } else { cr3 & 0xFFFF_F000 };
			if key_cr3 != cur_cr3 {
				continue;
			}
			let nx_blocked = pae && Self::pae_page_has_nx(ram, cur_cr3, va_page);
			let now_pa = if nx_blocked {
				None
			} else {
				Self::translate_page_ro(ram, cur_cr3, va_page, true, pae, false, user).map(|(p, _)| p & !0xFFF)
			};
			for &mut (old_pa, ref mut unmapped) in list.iter_mut() {
				if now_pa == Some(old_pa) {
					if *unmapped {
						*unmapped = false;
						reattach.push((cur_cr3, old_pa));
					}
				} else if !*unmapped {
					*unmapped = true;
					to_queue.push(old_pa | 1);
				}
			}
		}
		for entry in to_queue {
			self.queue_remapped_entry(entry);
			if self.remapped_overflow {
				return;
			}
		}
		for (cur_cr3, old_pa) in reattach {
			if !self.has_unmapped_for_cr3(cur_cr3, old_pa) {
				self.queue_remapped_entry(old_pa | 2);
				if self.remapped_overflow {
					return;
				}
			}
		}
	}

	pub fn has_pending_remapped(&self) -> bool {
		self.remapped_overflow || !self.remapped_pages.is_empty()
	}

	/// Drains changed physical code pages queued by `collect_remapped_pages_for_cr3`.
	/// Returns `u32::MAX` on overflow so the caller falls back to full `invalidateCr3`.
	pub fn take_remapped_pages(&mut self, out: &mut [u32]) -> u32 {
		if self.remapped_overflow {
			self.remapped_overflow = false;
			self.remapped_pages.clear();
			self.code_va_maps.clear();
			self.code_va_map_entries = 0;
			return u32::MAX;
		}
		let n = out.len().min(self.remapped_pages.len());
		for i in 0..n {
			out[i] = self.remapped_pages[i];
		}
		self.remapped_pages.drain(..n);
		n as u32
	}

	/// Records a decoded instruction byte so mixed code+data pages only invalidate when actual code changes.
	pub fn record_code_byte(&mut self, phys_page: u32, off: u16, val: u8) {
		if !self.code_snaps.contains_key(&phys_page) && self.code_snaps.len() >= MAX_CODE_SNAPS {
			return;
		}
		let o = (off as usize) & 0xFFF;
		let snap = self.code_snaps.entry(phys_page).or_insert_with(CodePageSnap::new);
		snap.mask[o >> 6] |= 1u64 << (o & 63);
		snap.bytes[o] = val;
	}

	/// Records an unchanged-code dirty trap on a mixed code+data page. Once hits reach
	/// `SMC_DATA_ONLY_QUARANTINE_LIMIT`, inserts `phys_page` into `smc_thrash_pages` and
	/// returns true so the caller evicts it once instead of trapping EXIT_SMC on every write.
	pub fn note_data_only_smc_hit(&mut self, phys_page: u32) -> bool {
		self.note_data_only_smc_hit_with_limit(phys_page, SMC_DATA_ONLY_QUARANTINE_LIMIT)
	}

	/// Same as `note_data_only_smc_hit`, using an explicit per-mode quarantine limit.
	pub fn note_data_only_smc_hit_with_limit(&mut self, phys_page: u32, limit: u32) -> bool {
		let entry = self.data_only_smc_hits.entry(phys_page).or_insert(0);
		*entry = entry.saturating_add(1);
		if *entry >= limit {
			self.smc_thrash_pages.insert(phys_page);
			return true;
		}
		false
	}

	/// Returns true iff any decoded instruction byte recorded on `phys_page` differs from live RAM.
	/// Missing snapshot (e.g. above `MAX_CODE_SNAPS`) safely falls back to page-granularity invalidation.
	pub fn has_code_changed(&self, ram: &Ram, phys_page: u32) -> bool {
		let Some(snap) = self.code_snaps.get(&phys_page) else {
			return true;
		};
		let Some(ptr) = ram.page_ptr_ro(phys_page as u64) else {
			return true;
		};
		for w in 0..64 {
			let mut m = snap.mask[w];
			let base = w * 64;
			while m != 0 {
				let b = m.trailing_zeros() as usize;
				m &= m - 1;
				let off = base + b;
				let cur = unsafe { *ptr.add(off) };
				if cur != snap.bytes[off] {
					return true;
				}
			}
		}
		false
	}

	pub fn invalidate_seg_cache(&mut self) {
		self.fs_cur.valid = false;
		self.fs_alt.valid = false;
		self.gs_cur.valid = false;
		self.gs_alt.valid = false;
		self.state.fs_cur_valid = 0;
		self.state.fs_alt_valid = 0;
		self.state.gs_cur_valid = 0;
		self.state.gs_alt_valid = 0;
	}

	/// Marks `phys_page` as holding part of the active GDT and evicts any pre-existing writable
	/// TLB slot (active bank and cached CR3 banks) so WinCE 4.20 GDT writes can never bypass `fill_tlb`.
	pub fn protect_gdt_page(&mut self, ram: &Ram, phys_page: u32) {
		if self.gdt_thrash_pages.contains(&phys_page) {
			return;
		}
		if self.gdt_pages.insert(phys_page) {
			if let Some(host_ptr) = ram.page_ptr_ro(phys_page as u64).map(|p| p as u32) {
				for i in 0..TLB_SIZE {
					let entry = self.tlb_w[i];
					if (entry as u32) != TLB_INVALID && ((entry >> 32) as u32) == host_ptr {
						self.tlb_w[i] = TLB_INVALID_U64;
						Self::set_global_bit(&mut self.tlb_w_global, i, false);
					}
				}
				for bank in &mut self.tlb_banks {
					for i in 0..TLB_SIZE {
						let entry = bank.tlb_w[i];
						if (entry as u32) != TLB_INVALID && ((entry >> 32) as u32) == host_ptr {
							bank.tlb_w[i] = TLB_INVALID_U64;
							Self::set_global_bit(&mut bank.tlb_w_global, i, false);
						}
					}
				}
			}
		}
	}

	/// Helper to read a little-endian `u32` from flat or chunked guest `Ram`.
	#[inline]
	fn read_ram_u32(ram: &Ram, pa: u64) -> Option<u32> {
		let mut b = [0u8; 4];
		if ram.read_phys(pa, &mut b) {
			Some(u32::from_le_bytes(b))
		} else {
			None
		}
	}

	/// Helper to read a little-endian `u64` from flat or chunked guest `Ram`.
	#[inline]
	fn read_ram_u64(ram: &Ram, pa: u64) -> Option<u64> {
		let mut b = [0u8; 8];
		if ram.read_phys(pa, &mut b) {
			Some(u64::from_le_bytes(b))
		} else {
			None
		}
	}

	/// Resolves a 32-bit linear address `va` against guest 2-level (non-PAE) or 3-level (PAE)
	/// page tables across BOTH flat and chunked high `Ram` without mutating guest CR2/EFLAGS.
	/// When `lfb` is `Some((lfb_base, lfb_len))`, physical pages inside the flat SVGA LFB window
	/// are also resolved (data TLB only; instruction fetch always passes `None`).
	pub fn translate_page_ro_with_lfb(
		ram: &Ram,
		cr3: u32,
		va: u32,
		paging: bool,
		pae: bool,
		is_write: bool,
		user: bool,
		lfb: Option<(u32, u32)>,
	) -> Option<(u32, bool)> {
		let ram_total = ram.low_ram_end();
		let is_mapped = |phys: u32| -> bool {
			is_plain_ram_page(phys, ram_total) || is_svga_lfb_page(phys, lfb)
		};
		if !paging {
			let phys = va & !0xFFF;
			if is_mapped(phys) {
				return Some((phys, true));
			}
			return None;
		}
		if pae {
			let pdpt_base = (cr3 & !0x1F) as u64;
			let pdpte = Self::read_ram_u64(ram, pdpt_base + ((va >> 30) as u64) * 8)?;
			// Intel SDM 3A Table 4-18: PAE PDPTE bits 1, 2, 5..=8, and 52..=63 are reserved.
			const PAE_PDPTE_RSVD: u64 = 0xFFF0_0000_0000_01E6;
			if pdpte & 1 == 0 || (pdpte & PAE_PDPTE_RSVD) != 0 {
				return None;
			}
			let pd_base = pdpte & 0x000F_FFFF_FFFF_F000;
			let pde = Self::read_ram_u64(ram, pd_base + (((va >> 21) & 0x1FF) as u64) * 8)?;
			if pde & 1 == 0 {
				return None;
			}
			if user && (pde & 4 == 0) {
				return None;
			}
			let pde_w = (pde & 2) != 0;
			if is_write && user && !pde_w {
				return None;
			}
			if pde & 0x80 != 0 {
				// Intel SDM 3A Table 4-19: PAE 2 MiB PDE bits 13..=20 are reserved (must be 0).
				if (pde & 0x001F_E000) != 0 {
					return None;
				}
				let phys64 = (pde & 0x000F_FFFF_FFE0_0000) | ((va & 0x001F_F000) as u64);
				if phys64 >= u32::MAX as u64 {
					return None;
				}
				let phys = phys64 as u32;
				if !is_mapped(phys) || (is_write && !pde_w) {
					return None;
				}
				return Some((phys, pde_w));
			}
			let pt_base = pde & 0x000F_FFFF_FFFF_F000;
			let pte = Self::read_ram_u64(ram, pt_base + (((va >> 12) & 0x1FF) as u64) * 8)?;
			if pte & 1 == 0 {
				return None;
			}
			if user && (pte & 4 == 0) {
				return None;
			}
			let writable = pde_w && (pte & 2 != 0);
			if is_write && !writable {
				return None;
			}
			let phys64 = pte & 0x000F_FFFF_FFFF_F000;
			if phys64 >= u32::MAX as u64 {
				return None;
			}
			let phys = phys64 as u32;
			if !is_mapped(phys) {
				return None;
			}
			return Some((phys, writable));
		}
		let pd_base = (cr3 & !0xFFF) as u64;
		let pde = Self::read_ram_u32(ram, pd_base + ((va >> 22) as u64) * 4)?;
		if pde & 1 == 0 {
			return None;
		}
		if user && (pde & 4 == 0) {
			return None;
		}
		let pde_w = (pde & 2) != 0;
		if is_write && user && !pde_w {
			return None;
		}
		if pde & 0x80 != 0 {
			// Non-PAE 4 MiB PDE: bits 13..=20 are PSE-36 high address bits and bit 21 is reserved.
			if (pde & 0x003F_E000) != 0 {
				return None;
			}
			let phys = (pde & 0xFFC0_0000) | (va & 0x003F_F000);
			if !is_mapped(phys) || (is_write && !pde_w) {
				return None;
			}
			return Some((phys, pde_w));
		}
		let pt_base = (pde & !0xFFF) as u64;
		let pte = Self::read_ram_u32(ram, pt_base + (((va >> 12) & 0x3FF) as u64) * 4)?;
		if pte & 1 == 0 {
			return None;
		}
		if user && (pte & 4 == 0) {
			return None;
		}
		let writable = pde_w && (pte & 2 != 0);
		if is_write && !writable {
			return None;
		}
		let phys = pte & !0xFFF;
		if !is_mapped(phys) {
			return None;
		}
		Some((phys, writable))
	}

	/// Walks page tables, updates hardware `Accessed` (bit 5) and `Dirty` (bit 6) flags, and
	/// returns `(phys_page, writable, dirty)` so Windows Mm never discards JIT-written pages.
	pub fn translate_page_and_mark_ad(
		ram: &mut Ram,
		cr3: u32,
		va: u32,
		paging: bool,
		pae: bool,
		is_write: bool,
		user: bool,
		lfb: Option<(u32, u32)>,
	) -> Option<(u32, bool, bool)> {
		Self::translate_page_and_mark_ad_global(ram, cr3, va, paging, pae, is_write, user, lfb, false)
			.map(|(phys, writable, dirty, _)| (phys, writable, dirty))
	}

	/// Same walk as `translate_page_and_mark_ad`, plus returns whether the leaf carries `PTE.G` while `pge` is enabled.
	pub fn translate_page_and_mark_ad_global(
		ram: &mut Ram,
		cr3: u32,
		va: u32,
		paging: bool,
		pae: bool,
		is_write: bool,
		user: bool,
		lfb: Option<(u32, u32)>,
		pge: bool,
	) -> Option<(u32, bool, bool, bool)> {
		let ram_total = ram.low_ram_end();
		let is_mapped = |phys: u32| -> bool {
			is_plain_ram_page(phys, ram_total) || is_svga_lfb_page(phys, lfb)
		};
		if !paging {
			let phys = va & !0xFFF;
			if is_mapped(phys) {
				return Some((phys, true, true, false));
			}
			return None;
		}
		if pae {
			let pdpt_base = (cr3 & !0x1F) as u64;
			let pdpte = Self::read_ram_u64(ram, pdpt_base + ((va >> 30) as u64) * 8)?;
			// Intel SDM 3A Table 4-18: PAE PDPTE bits 1, 2, 5..=8, and 52..=63 are reserved.
			const PAE_PDPTE_RSVD: u64 = 0xFFF0_0000_0000_01E6;
			if pdpte & 1 == 0 || (pdpte & PAE_PDPTE_RSVD) != 0 {
				return None;
			}
			let pd_base = pdpte & 0x000F_FFFF_FFFF_F000;
			let pde_pa = pd_base + (((va >> 21) & 0x1FF) as u64) * 8;
			let pde = Self::read_ram_u64(ram, pde_pa)?;
			if pde & 1 == 0 {
				return None;
			}
			if user && (pde & 4 == 0) {
				return None;
			}
			let pde_w = (pde & 2) != 0;
			if is_write && user && !pde_w {
				return None;
			}
			if pde & 0x80 != 0 {
				// Intel SDM 3A Table 4-19: PAE 2 MiB PDE bits 13..=20 are reserved (must be 0).
				if (pde & 0x001F_E000) != 0 {
					return None;
				}
				let phys64 = (pde & 0x000F_FFFF_FFE0_0000) | ((va & 0x001F_F000) as u64);
				if phys64 >= u32::MAX as u64 {
					return None;
				}
				let phys = phys64 as u32;
				if !is_mapped(phys) || (is_write && !pde_w) {
					return None;
				}
				let need: u64 = if is_write { 0x60 } else { 0x20 };
				let updated = pde | need;
				if updated != pde {
					ram.write_phys(pde_pa, &updated.to_le_bytes());
				}
				return Some((phys, pde_w, (updated & 0x40) != 0, pge && (pde & 0x100) != 0));
			}
			let pt_base = pde & 0x000F_FFFF_FFFF_F000;
			let pte_pa = pt_base + (((va >> 12) & 0x1FF) as u64) * 8;
			let pte = Self::read_ram_u64(ram, pte_pa)?;
			if pte & 1 == 0 {
				return None;
			}
			if user && (pte & 4 == 0) {
				return None;
			}
			let writable = pde_w && (pte & 2 != 0);
			if is_write && !writable {
				return None;
			}
			let phys64 = pte & 0x000F_FFFF_FFFF_F000;
			if phys64 >= u32::MAX as u64 {
				return None;
			}
			let phys = phys64 as u32;
			if !is_mapped(phys) {
				return None;
			}
			if (pde & 0x20) == 0 {
				ram.write_phys(pde_pa, &(pde | 0x20).to_le_bytes());
			}
			let need: u64 = if is_write { 0x60 } else { 0x20 };
			let updated = pte | need;
			if updated != pte {
				ram.write_phys(pte_pa, &updated.to_le_bytes());
			}
			return Some((phys, writable, (updated & 0x40) != 0, pge && (pte & 0x100) != 0));
		}
		let pd_base = (cr3 & !0xFFF) as u64;
		let pde_pa = pd_base + ((va >> 22) as u64) * 4;
		let pde = Self::read_ram_u32(ram, pde_pa)?;
		if pde & 1 == 0 {
			return None;
		}
		if user && (pde & 4 == 0) {
			return None;
		}
		let pde_w = (pde & 2) != 0;
		if is_write && user && !pde_w {
			return None;
		}
		if pde & 0x80 != 0 {
			// Non-PAE 4 MiB PDE: bits 13..=20 are PSE-36 high address bits and bit 21 is reserved.
			if (pde & 0x003F_E000) != 0 {
				return None;
			}
			let phys = (pde & 0xFFC0_0000) | (va & 0x003F_F000);
			if !is_mapped(phys) || (is_write && !pde_w) {
				return None;
			}
			let need: u32 = if is_write { 0x60 } else { 0x20 };
			let updated = pde | need;
			if updated != pde {
				ram.write_phys(pde_pa, &updated.to_le_bytes());
			}
			return Some((phys, pde_w, (updated & 0x40) != 0, pge && (pde & 0x100) != 0));
		}
		let pt_base = (pde & !0xFFF) as u64;
		let pte_pa = pt_base + (((va >> 12) & 0x3FF) as u64) * 4;
		let pte = Self::read_ram_u32(ram, pte_pa)?;
		if pte & 1 == 0 {
			return None;
		}
		if user && (pte & 4 == 0) {
			return None;
		}
		let writable = pde_w && (pte & 2 != 0);
		if is_write && !writable {
			return None;
		}
		let phys = pte & !0xFFF;
		if !is_mapped(phys) {
			return None;
		}
		if (pde & 0x20) == 0 {
			ram.write_phys(pde_pa, &(pde | 0x20).to_le_bytes());
		}
		let need: u32 = if is_write { 0x60 } else { 0x20 };
		let updated = pte | need;
		if updated != pte {
			ram.write_phys(pte_pa, &updated.to_le_bytes());
		}
		Some((phys, writable, (updated & 0x40) != 0, pge && (pte & 0x100) != 0))
	}

	/// Plain-RAM-only wrapper used by instruction fetch and SMC checks.
	pub fn translate_page_ro(ram: &Ram, cr3: u32, va: u32, paging: bool, pae: bool, is_write: bool, user: bool) -> Option<(u32, bool)> {
		Self::translate_page_ro_with_lfb(ram, cr3, va, paging, pae, is_write, user, None)
	}

	/// Returns true when a PAE translation sets bit 63 (NX when EFER.NXE=1, or reserved when 0)
	/// so instruction fetch bails to `vibe-cpu` to deliver the exact `#PF`/`#GP` fault.
	pub fn pae_page_has_nx(ram: &Ram, cr3: u32, va: u32) -> bool {
		const PAE_NX: u64 = 1u64 << 63;
		let pdpt_base = (cr3 & !0x1F) as u64;
		let Some(pdpte) = Self::read_ram_u64(ram, pdpt_base + ((va >> 30) as u64) * 8) else {
			return true;
		};
		if (pdpte & 1) == 0 || (pdpte & PAE_NX) != 0 {
			return true;
		}
		let pd_base = pdpte & 0x000F_FFFF_FFFF_F000;
		let Some(pde) = Self::read_ram_u64(ram, pd_base + (((va >> 21) & 0x1FF) as u64) * 8) else {
			return true;
		};
		if (pde & 1) == 0 || (pde & PAE_NX) != 0 {
			return true;
		}
		if (pde & 0x80) != 0 {
			return false;
		}
		let pt_base = pde & 0x000F_FFFF_FFFF_F000;
		let Some(pte) = Self::read_ram_u64(ram, pt_base + (((va >> 12) & 0x1FF) as u64) * 8) else {
			return true;
		};
		(pte & 1) == 0 || (pte & PAE_NX) != 0
	}

	/// Returns and clears any dirty VRAM page offsets accumulated since the last `sync_out`,
	/// evicting those writable TLB slots so subsequent writes always trap and re-dirty VRAM.
	pub fn take_vram_dirty(&mut self) -> (bool, Vec<u32>) {
		let written = self.vram_written;
		self.vram_written = false;
		let overflow = self.vram_tlb_overflow;
		self.vram_tlb_overflow = false;
		let mut pages = Vec::with_capacity(self.vram_tlb_slots.len());
		for (slot, off) in self.vram_tlb_slots.drain(..) {
			let s = slot as usize;
			if s < TLB_SIZE {
				self.tlb_w[s] = TLB_INVALID_U64;
				Self::set_global_bit(&mut self.tlb_w_global, s, false);
				for bank in &mut self.tlb_banks {
					bank.tlb_w[s] = TLB_INVALID_U64;
					Self::set_global_bit(&mut bank.tlb_w_global, s, false);
				}
			}
			pages.push(off);
		}
		if overflow {
			// Evict every writable TLB slot so 2049th+ VRAM pages trap and re-dirty next batch.
			self.tlb_w.fill(TLB_INVALID_U64);
			self.tlb_w_global.fill(0);
			for bank in &mut self.tlb_banks {
				bank.tlb_w.fill(TLB_INVALID_U64);
				bank.tlb_w_global.fill(0);
			}
		}
		(written, pages)
	}

	/// Fills the software TLB for `va` with a DIRECT host linear-memory page pointer (supporting
	/// flat low RAM, chunked high RAM above 128 MiB, and optional flat SVGA LFB VRAM). Returns
	/// `1` if filled cleanly and the JIT can retry, or `0` to bail to `vibe-cpu`.
	pub fn fill_tlb(
		&mut self,
		ram: &mut Ram,
		cr3: u32,
		va: u32,
		paging: bool,
		pae: bool,
		is_write: bool,
		user: bool,
		lfb: Option<(u32, u32, *mut u8)>,
	) -> i32 {
		self.fill_tlb_pge(ram, cr3, va, paging, pae, is_write, user, lfb, false)
	}

	/// Same as `fill_tlb`, plus records `PTE.G` in the 512 B global bitmasks when `pge` is set.
	pub fn fill_tlb_pge(
		&mut self,
		ram: &mut Ram,
		cr3: u32,
		va: u32,
		paging: bool,
		pae: bool,
		is_write: bool,
		user: bool,
		lfb: Option<(u32, u32, *mut u8)>,
		pge: bool,
	) -> i32 {
		self.state.jit_tlb_misses = self.state.jit_tlb_misses.wrapping_add(1);
		let vpn = va >> 12;
		let slot = (vpn & TLB_MASK) as usize;
		let lfb_range = lfb.map(|(base, len, _)| (base, len));
		let Some((phys, writable, dirty, is_global)) = Self::translate_page_and_mark_ad_global(ram, cr3, va, paging, pae, is_write, user, lfb_range, pge) else {
			return 0;
		};
		if let Some((lfb_base, lfb_len, vram_ptr)) = lfb {
			if is_svga_lfb_page(phys, Some((lfb_base, lfb_len))) {
				let off = phys - lfb_base;
				let host_ptr = unsafe { vram_ptr.add(off as usize) } as u32;
				self.tlb_r[slot] = pack_tlb(vpn, host_ptr);
				Self::set_global_bit(&mut self.tlb_r_global, slot, is_global);
				if writable && (is_write || dirty) {
					let was_mapped_w = (self.tlb_w[slot] as u32) == vpn;
					self.tlb_w[slot] = pack_tlb(vpn, host_ptr);
					// Never pin writable VRAM slots as global so dirty-tracking eviction stays exact.
					Self::set_global_bit(&mut self.tlb_w_global, slot, false);
					if !was_mapped_w {
						self.vram_written = true;
						if self.vram_tlb_slots.len() < 2048 {
							self.vram_tlb_slots.push((slot as u16, off));
						} else {
							self.vram_tlb_overflow = true;
						}
					}
				} else {
					self.tlb_w[slot] = TLB_INVALID_U64;
					Self::set_global_bit(&mut self.tlb_w_global, slot, false);
				}
				if paging && !pae {
					self.track_tlb_slot_32(ram, cr3, va, slot as u16);
				}
				return 1;
			}
		}
		if is_write {
			if self.gdt_pages.contains(&phys) {
				// Never cache GDT pages writable so WinCE 4.20 GDT patches always trap.
				// Only drop cached FS/GS descriptors when the physical write can overlap GDTR
				// (single-page GDT fast check avoids wiping FS/GS on adjacent CurMSec ticks at 0x80bd7db0).
				let base = self.gdt_base_cached as u32;
				let limit = self.gdt_limit_cached as u32;
				let single_page = ((base & 0xFFF).saturating_add(limit)) <= 0xFFF;
				let hits_gdt = if single_page {
					let pa = phys.saturating_add(va & 0xFFF);
					let gdt_lo = phys.saturating_add(base & 0xFFF);
					let gdt_hi = gdt_lo.saturating_add(limit);
					pa.saturating_add(16) > gdt_lo && pa <= gdt_hi
				} else {
					true
				};
				if hits_gdt {
					self.invalidate_seg_cache();
				}
				let hits = self.gdt_write_hits.entry(phys).or_insert(0);
				*hits = hits.saturating_add(1);
				if *hits >= GDT_THRASH_LIMIT {
					// Mixed GDT+data page (e.g. wince800 PA 0x021c7000): stop write-protecting and force
					// FS/GS pops through IMP_LOAD_SEG so live GDT bytes are read without TLB_MISS_W.
					self.invalidate_seg_cache();
					self.gdt_thrash_pages.insert(phys);
					self.gdt_pages.remove(&phys);
				} else {
					return 0;
				}
			}
			if self.code_pages.contains(&phys) {
				// Defer smc_page_hits/quarantine to vibe_jit_take_dirty_pages after the interpreter
				// performs the write so non-code data writes inside mixed 4 KiB real-mode pages do
				// not count as self-modifying code before has_code_changed() checks the snapshot.
				self.state.exit_reason = EXIT_SMC;
				self.state.miss_va = phys;
				return 0;
			}
			let Some(ptr) = ram.page_ptr_mut(phys as u64, true) else {
				return 0;
			};
			let host_ptr = ptr as u32;
			let packed = pack_tlb(vpn, host_ptr);
			self.tlb_r[slot] = packed;
			Self::set_global_bit(&mut self.tlb_r_global, slot, is_global);
			self.tlb_w[slot] = packed;
			Self::set_global_bit(&mut self.tlb_w_global, slot, is_global);
			if paging && !pae {
				self.track_tlb_slot_32(ram, cr3, va, slot as u16);
			}
			return 1;
		}
		let (host_ptr, is_zero_backing) = match ram.page_ptr_ro(phys as u64) {
			Some(p) => (p as u32, false),
			None => (self.zero_page.as_ptr() as u32, true),
		};
		let packed = pack_tlb(vpn, host_ptr);
		self.tlb_r[slot] = packed;
		Self::set_global_bit(&mut self.tlb_r_global, slot, is_global);
		if writable && dirty && !is_zero_backing && !self.code_pages.contains(&phys) && !self.gdt_pages.contains(&phys) {
			self.tlb_w[slot] = packed;
			Self::set_global_bit(&mut self.tlb_w_global, slot, is_global);
		} else {
			self.tlb_w[slot] = TLB_INVALID_U64;
			Self::set_global_bit(&mut self.tlb_w_global, slot, false);
		}
		if paging && !pae {
			self.track_tlb_slot_32(ram, cr3, va, slot as u16);
		}
		1
	}

	/// Marks `phys_page` as holding compiled code and evicts any writable TLB slot pointing to it.
	pub fn protect_code_page(&mut self, ram: &Ram, phys_page: u32) {
		if self.smc_thrash_pages.contains(&phys_page) {
			return;
		}
		if self.code_pages.insert(phys_page) {
			let ptr_opt = ram.page_ptr_ro(phys_page as u64).map(|p| p as u32);
			if let Some(host_ptr) = ptr_opt {
				self.code_page_ptrs.insert(host_ptr);
				for i in 0..TLB_SIZE {
					let entry = self.tlb_w[i];
					if (entry as u32) != TLB_INVALID && ((entry >> 32) as u32) == host_ptr {
						self.tlb_w[i] = TLB_INVALID_U64;
						Self::set_global_bit(&mut self.tlb_w_global, i, false);
					}
				}
				for bank in &mut self.tlb_banks {
					for i in 0..TLB_SIZE {
						let entry = bank.tlb_w[i];
						if (entry as u32) != TLB_INVALID && ((entry >> 32) as u32) == host_ptr {
							bank.tlb_w[i] = TLB_INVALID_U64;
							Self::set_global_bit(&mut bank.tlb_w_global, i, false);
						}
					}
				}
			}
		}
	}
}

#[inline]
fn is_plain_ram_page(phys: u32, ram_total: u64) -> bool {
	let p = phys as u64;
	if phys < 0xA0000 {
		p + 4096 <= ram_total
	} else if phys >= 0x100000 {
		p.saturating_add(4096) <= ram_total
	} else {
		false
	}
}

#[inline]
fn is_svga_lfb_page(phys: u32, lfb: Option<(u32, u32)>) -> bool {
	let Some((base, len)) = lfb else { return false };
	if len < 4096 || phys < base {
		return false;
	}
	let off = phys - base;
	off.saturating_add(4096) <= len
}

/// Reads guest instruction byte at `lin` across flat or chunked RAM (RO page table walk).
fn fetch_byte(
	ram: &Ram,
	cr3: u32,
	lin: u32,
	paging: bool,
	pae: bool,
	user: bool,
	touched: &mut Vec<u32>,
	touched_bytes: &mut Vec<(u32, u16, u8)>,
	touched_va_pages: &mut Vec<(u32, u32)>,
) -> Option<u8> {
	if paging && pae && JitContext::pae_page_has_nx(ram, cr3, lin) {
		return None;
	}
	let (phys_page, _) = JitContext::translate_page_ro(ram, cr3, lin, paging, pae, false, user)?;
	if touched.last().copied() != Some(phys_page) && !touched.contains(&phys_page) {
		touched.push(phys_page);
	}
	if paging {
		let pair = (lin & !0xFFF, phys_page & !0xFFF);
		if touched_va_pages.last().copied() != Some(pair) && !touched_va_pages.contains(&pair) {
			touched_va_pages.push(pair);
		}
	}
	let mut b = [0u8; 1];
	if ram.read_phys((phys_page as u64) + ((lin & 0xFFF) as u64), &mut b) {
		touched_bytes.push((phys_page, (lin & 0xFFF) as u16, b[0]));
		Some(b[0])
	} else {
		None
	}
}

// ================================================================================================
// Minimal WebAssembly Binary Encoder
// ================================================================================================

#[allow(dead_code)]
mod op {
	pub const TYPE_I32: u8 = 0x7F;
	pub const TYPE_I64: u8 = 0x7E;
	pub const VOID: u8 = 0x40;
	pub const BLOCK: u8 = 0x02;
	pub const LOOP: u8 = 0x03;
	pub const IF: u8 = 0x04;
	pub const ELSE: u8 = 0x05;
	pub const END: u8 = 0x0B;
	pub const BR: u8 = 0x0C;
	pub const BR_IF: u8 = 0x0D;
	pub const BR_TABLE: u8 = 0x0E;
	pub const CALL: u8 = 0x10;
	pub const DROP: u8 = 0x1A;
	pub const SELECT: u8 = 0x1B;
	pub const LOCAL_GET: u8 = 0x20;
	pub const GLOBAL_GET: u8 = 0x23;
	pub const GLOBAL_SET: u8 = 0x24;
	pub const LOCAL_SET: u8 = 0x21;
	pub const LOCAL_TEE: u8 = 0x22;
	pub const I32_LOAD: u8 = 0x28;
	pub const I32_LOAD8_S: u8 = 0x2C;
	pub const I32_LOAD8_U: u8 = 0x2D;
	pub const I32_LOAD16_S: u8 = 0x2E;
	pub const I32_LOAD16_U: u8 = 0x2F;
	pub const I32_STORE: u8 = 0x36;
	pub const I64_LOAD: u8 = 0x29;
	pub const I64_STORE: u8 = 0x37;
	pub const I32_STORE8: u8 = 0x3A;
	pub const I32_STORE16: u8 = 0x3B;
	pub const I32_CONST: u8 = 0x41;
	pub const I32_EQZ: u8 = 0x45;
	pub const I32_EQ: u8 = 0x46;
	pub const I32_NE: u8 = 0x47;
	pub const I32_LT_S: u8 = 0x48;
	pub const I32_LT_U: u8 = 0x49;
	pub const I32_GT_S: u8 = 0x4A;
	pub const I32_GT_U: u8 = 0x4B;
	pub const I32_LE_S: u8 = 0x4C;
	pub const I32_LE_U: u8 = 0x4D;
	pub const I32_GE_S: u8 = 0x4E;
	pub const I32_GE_U: u8 = 0x4F;
	pub const I32_CLZ: u8 = 0x67;
	pub const I32_CTZ: u8 = 0x68;
	pub const I32_POPCNT: u8 = 0x69;
	pub const I32_ADD: u8 = 0x6A;
	pub const I32_SUB: u8 = 0x6B;
	pub const I32_MUL: u8 = 0x6C;
	pub const I32_AND: u8 = 0x71;
	pub const I32_OR: u8 = 0x72;
	pub const I32_XOR: u8 = 0x73;
	pub const I32_SHL: u8 = 0x74;
	pub const I32_SHR_S: u8 = 0x75;
	pub const I32_SHR_U: u8 = 0x76;
	pub const I32_ROTL: u8 = 0x77;
	pub const I32_ROTR: u8 = 0x78;
	pub const I32_EXTEND8_S: u8 = 0xC0;
	pub const I32_EXTEND16_S: u8 = 0xC1;
	pub const I64_CONST: u8 = 0x42;
	pub const I64_LT_S: u8 = 0x53;
	pub const I64_GT_S: u8 = 0x55;
	pub const I64_GT_U: u8 = 0x56;
	pub const I64_ADD: u8 = 0x7C;
	pub const I64_SUB: u8 = 0x7D;
	pub const I64_MUL: u8 = 0x7E;
	pub const I64_DIV_S: u8 = 0x7F;
	pub const I64_DIV_U: u8 = 0x80;
	pub const I64_REM_S: u8 = 0x81;
	pub const I64_REM_U: u8 = 0x82;
	pub const I64_AND: u8 = 0x83;
	pub const I64_OR: u8 = 0x84;
	pub const I64_XOR: u8 = 0x85;
	pub const I64_SHL: u8 = 0x86;
	pub const I64_SHR_U: u8 = 0x88;
	pub const I32_WRAP_I64: u8 = 0xA7;
	pub const I64_EXTEND_I32_S: u8 = 0xAC;
	pub const I64_EXTEND_I32_U: u8 = 0xAD;
}

// Local indices in `run(entry_id: i32, max_insns: i32) -> i32`
const L_ENTRY: u32 = 0; // param
const L_MAX: u32 = 1; // param
const L_EAX: u32 = 2;
const L_ECX: u32 = 3;
const L_EDX: u32 = 4;
const L_EBX: u32 = 5;
const L_ESP: u32 = 6;
const L_EBP: u32 = 7;
const L_ESI: u32 = 8;
const L_EDI: u32 = 9;
const L_EFLAGS: u32 = 10;
const L_STATE: u32 = 11; // pointer to JitState in linear memory
const L_RAM: u32 = 12; // ram_base pointer
const L_TLB_RT: u32 = 13;
const L_TLB_RP: u32 = 14;
const L_TLB_WT: u32 = 15;
const L_TLB_WP: u32 = 16;
const L_INSNS: u32 = 17;
const L_BID: u32 = 18;
const L_EXIT_EIP: u32 = 19;
const L_EXIT_REASON: u32 = 20;
const L_TMP_A: u32 = 21;
const L_TMP_B: u32 = 22;
const L_TMP_R: u32 = 23;
const L_ADDR: u32 = 24;
const L_PHYS: u32 = 25;
const L_SLOT: u32 = 26;
const L_VPN: u32 = 27;
const L_CS_BASE: u32 = 28;
const L_DS_BASE: u32 = 29;
const L_SS_BASE: u32 = 30;
const L_ES_BASE: u32 = 31;
const L_RAM_LEN: u32 = 32;
const L_FS_BASE: u32 = 33;
const L_GS_BASE: u32 = 34;
const L_TMP_C: u32 = 35;
const L_TMP_D: u32 = 36;
const L_RAS_EIP_0: u32 = 37;
const L_RAS_BID_0: u32 = 38;
const L_RAS_EIP_1: u32 = 39;
const L_RAS_BID_1: u32 = 40;
const L_RAS_EIP_2: u32 = 41;
const L_RAS_BID_2: u32 = 42;
const L_RAS_EIP_3: u32 = 43;
const L_RAS_BID_3: u32 = 44;
const L_PM16_OFF: u32 = 45;
const L_PM16_LIM: u32 = 46;
const NUM_EXTRA_I32_LOCALS: u32 = 45; // locals 2..=46
const L_I64_A: u32 = 47;
const L_I64_B: u32 = 48;

// Internal module function indices (after 5 imports: tlb_miss..load_seg, and exported run=5).
const FN_LOOKUP_BID: u32 = 6;
const NUM_EXTRA_I64_LOCALS: u32 = 2;

const IMP_TLB_MISS: u32 = 0;
const IMP_IO_IN: u32 = 1;
const IMP_IO_OUT: u32 = 2;
const IMP_FLUSH_TLB: u32 = 3;
const IMP_LOAD_SEG: u32 = 4;

struct WasmBuf {
	bytes: Vec<u8>,
}

impl WasmBuf {
	fn new() -> Self {
		Self { bytes: Vec::with_capacity(4096) }
	}
	#[inline]
	fn u8(&mut self, b: u8) {
		self.bytes.push(b);
	}
	fn uleb(&mut self, mut v: u32) {
		loop {
			let mut b = (v & 0x7F) as u8;
			v >>= 7;
			if v != 0 {
				b |= 0x80;
			}
			self.bytes.push(b);
			if v == 0 {
				break;
			}
		}
	}
	fn sleb(&mut self, mut v: i32) {
		loop {
			let b = (v & 0x7F) as u8;
			v >>= 7;
			let done = (v == 0 && (b & 0x40) == 0) || (v == -1 && (b & 0x40) != 0);
			self.bytes.push(if done { b } else { b | 0x80 });
			if done {
				break;
			}
		}
	}
	fn sleb64(&mut self, mut v: i64) {
		loop {
			let b = (v & 0x7F) as u8;
			v >>= 7;
			let done = (v == 0 && (b & 0x40) == 0) || (v == -1 && (b & 0x40) != 0);
			self.bytes.push(if done { b } else { b | 0x80 });
			if done {
				break;
			}
		}
	}
	fn section(&mut self, id: u8, payload: &[u8]) {
		self.u8(id);
		self.uleb(payload.len() as u32);
		self.bytes.extend_from_slice(payload);
	}
	fn name(&mut self, s: &str) {
		self.uleb(s.len() as u32);
		self.bytes.extend_from_slice(s.as_bytes());
	}
	#[inline]
	fn lget(&mut self, idx: u32) {
		self.u8(op::LOCAL_GET);
		self.uleb(idx);
	}
	#[inline]
	fn lset(&mut self, idx: u32) {
		self.u8(op::LOCAL_SET);
		self.uleb(idx);
	}
	#[inline]
	fn ltee(&mut self, idx: u32) {
		self.u8(op::LOCAL_TEE);
		self.uleb(idx);
	}
	#[inline]
	fn gget(&mut self, idx: u32) {
		self.u8(op::GLOBAL_GET);
		self.uleb(idx);
	}
	#[inline]
	fn gset(&mut self, idx: u32) {
		self.u8(op::GLOBAL_SET);
		self.uleb(idx);
	}
	#[inline]
	fn i32c(&mut self, v: i32) {
		self.u8(op::I32_CONST);
		self.sleb(v);
	}
	#[inline]
	fn u32c(&mut self, v: u32) {
		self.i32c(v as i32);
	}
	#[inline]
	fn load32(&mut self, off: u32) {
		self.u8(op::I32_LOAD);
		self.u8(2); // align 4
		self.uleb(off);
	}
	#[inline]
	fn load32_u1(&mut self, off: u32) {
		self.u8(op::I32_LOAD);
		self.u8(0); // align 1 (guest unaligned safety)
		self.uleb(off);
	}
	#[inline]
	fn load16u(&mut self, off: u32) {
		self.u8(op::I32_LOAD16_U);
		self.u8(0);
		self.uleb(off);
	}
	#[inline]
	fn load8u(&mut self, off: u32) {
		self.u8(op::I32_LOAD8_U);
		self.u8(0);
		self.uleb(off);
	}
	#[inline]
	fn store32(&mut self, off: u32) {
		self.u8(op::I32_STORE);
		self.u8(2);
		self.uleb(off);
	}
	#[inline]
	fn load64_u1(&mut self, off: u32) {
		self.u8(op::I64_LOAD);
		self.u8(0);
		self.uleb(off);
	}
	#[inline]
	fn load64_a3(&mut self, off: u32) {
		self.u8(op::I64_LOAD);
		self.u8(3);
		self.uleb(off);
	}
	#[inline]
	fn store64_u1(&mut self, off: u32) {
		self.u8(op::I64_STORE);
		self.u8(0);
		self.uleb(off);
	}
	#[inline]
	fn store32_u1(&mut self, off: u32) {
		self.u8(op::I32_STORE);
		self.u8(0);
		self.uleb(off);
	}
	#[inline]
	fn store16(&mut self, off: u32) {
		self.u8(op::I32_STORE16);
		self.u8(0);
		self.uleb(off);
	}
	#[inline]
	fn store8(&mut self, off: u32) {
		self.u8(op::I32_STORE8);
		self.u8(0);
		self.uleb(off);
	}
	#[inline]
	fn br(&mut self, depth: u32) {
		self.u8(op::BR);
		self.uleb(depth);
	}
	#[inline]
	fn br_if(&mut self, depth: u32) {
		self.u8(op::BR_IF);
		self.uleb(depth);
	}
	#[inline]
	fn call(&mut self, idx: u32) {
		self.u8(op::CALL);
		self.uleb(idx);
	}
	#[inline]
	fn reg_local(r: u8) -> u32 {
		L_EAX + (r & 7) as u32
	}
}

// ================================================================================================
// Shared Emitter Helpers (Memory TLB, Registers, Flags, Conditions)
// ================================================================================================

struct Emitter {
	w: WasmBuf,
	paging: bool,
	is32: bool,
	pm16: bool,
	a20: bool,
	/// Nesting depth of control structures inside the current block relative to `$dispatch` and `$exit`.
	/// When inside block `b_k` at base depth `0`, `br_dispatch_depth` reaches `loop $dispatch`,
	/// and `br_exit_depth` reaches `block $exit`.
	br_dispatch: u32,
	br_exit: u32,
	pending_insns: u32,
	next_ic_global: u32,
	ic_global_limit: u32,
}

impl Emitter {
	fn emit_exit(&mut self, eip: u32, reason: u32, extra_depth: u32) {
		// Flush committed-in-block instruction count only on cold exit paths
		// so TLB hits pay zero overhead while L_INSNS stays exact on misses/bails.
		if self.pending_insns > 0 {
			self.w.lget(L_INSNS);
			self.w.u32c(self.pending_insns);
			self.w.u8(op::I32_ADD);
			self.w.lset(L_INSNS);
		}
		self.w.u32c(eip);
		self.w.lset(L_EXIT_EIP);
		self.w.u32c(reason);
		self.w.lset(L_EXIT_REASON);
		self.w.br(self.br_exit + extra_depth);
	}

	fn emit_exit_local_eip(&mut self, eip_local: u32, reason: u32, extra_depth: u32) {
		self.w.lget(eip_local);
		self.w.lset(L_EXIT_EIP);
		self.w.u32c(reason);
		self.w.lset(L_EXIT_REASON);
		self.w.br(self.br_exit + extra_depth);
	}

	/// Dispatches an indirect target EIP inside the current batch using a per-callsite
	/// monomorphic inline cache (module-private mutable i32 global pair) ahead of
	/// FN_LOOKUP_BID; exits with EXIT_CHAIN on miss or exhausted instruction budget.
	fn emit_indirect_branch(&mut self, eip_local: u32, extra_depth: u32) {
		if self.next_ic_global + 2 <= self.ic_global_limit {
			let g_eip = self.next_ic_global;
			let g_bid = self.next_ic_global + 1;
			self.next_ic_global += 2;
			self.w.lget(L_INSNS);
			self.w.lget(L_MAX);
			self.w.u8(op::I32_LT_U);
			self.w.u8(op::IF);
			self.w.u8(op::VOID);
			// Monomorphic IC hit avoids calling FN_LOOKUP_BID and its depth-7 binary search.
			self.w.lget(eip_local);
			self.w.gget(g_eip);
			self.w.u8(op::I32_EQ);
			self.w.gget(g_bid);
			self.w.i32c(0);
			self.w.u8(op::I32_GE_S);
			self.w.u8(op::I32_AND);
			self.w.u8(op::IF);
			self.w.u8(op::VOID);
			self.w.gget(g_bid);
			self.w.lset(L_BID);
			self.w.br(self.br_dispatch + extra_depth + 2);
			self.w.u8(op::END);
			self.w.lget(eip_local);
			self.w.call(FN_LOOKUP_BID);
			self.w.ltee(L_BID);
			self.w.i32c(0);
			self.w.u8(op::I32_GE_S);
			self.w.u8(op::IF);
			self.w.u8(op::VOID);
			self.w.lget(eip_local);
			self.w.gset(g_eip);
			self.w.lget(L_BID);
			self.w.gset(g_bid);
			self.w.br(self.br_dispatch + extra_depth + 2);
			self.w.u8(op::END);
			self.w.u8(op::END);
			self.emit_exit_local_eip(eip_local, EXIT_CHAIN, extra_depth);
			return;
		}
		self.w.lget(eip_local);
		self.w.call(FN_LOOKUP_BID);
		self.w.ltee(L_BID);
		self.w.i32c(0);
		self.w.u8(op::I32_GE_S);
		self.w.lget(L_INSNS);
		self.w.lget(L_MAX);
		self.w.u8(op::I32_LT_U);
		self.w.u8(op::I32_AND);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		self.w.br(self.br_dispatch + extra_depth + 1);
		self.w.u8(op::END);
		self.emit_exit_local_eip(eip_local, EXIT_CHAIN, extra_depth);
	}

	#[inline]
	fn emit_pm16_load_seg_limit(&mut self, seg: u8) {
		if seg < 4 {
			self.w.lget(L_STATE);
			self.w.load32(ST_SEG_LIMIT + (seg as u32) * 4);
			self.w.lset(L_PM16_LIM);
		} else {
			// FS/GS are outside seg_limit[0..4]; force a clean runtime bail.
			self.w.u32c(1);
			self.w.lset(L_PM16_OFF);
			self.w.u32c(0);
			self.w.lset(L_PM16_LIM);
		}
	}

	#[inline]
	fn emit_seg16_addr(&mut self, seg: u8, base_local: u32) {
		if self.pm16 {
			self.w.ltee(L_PM16_OFF);
			self.emit_pm16_load_seg_limit(seg);
		}
		self.w.lget(base_local);
		self.w.u8(op::I32_ADD);
		self.w.lset(L_ADDR);
	}

	fn emit_unpaged_tlb_w_guard(&mut self, use_next_page: bool, bail_eip: u32, extra_depth: u32) {
		if use_next_page {
			// L_VPN still holds L_ADDR >> 12 from the page N guard; bounds checks prevent overflow.
			self.w.lget(L_VPN);
			self.w.u32c(1);
			self.w.u8(op::I32_ADD);
		} else {
			self.w.lget(L_ADDR);
			self.w.u32c(12);
			self.w.u8(op::I32_SHR_U);
		}
		self.w.ltee(L_VPN);
		self.w.u32c(TLB_MASK);
		self.w.u8(op::I32_AND);
		self.w.u32c(3);
		self.w.u8(op::I32_SHL);
		self.w.lset(L_SLOT);
		self.w.lget(L_TLB_WT);
		self.w.lget(L_SLOT);
		self.w.u8(op::I32_ADD);
		self.w.load32(0);
		self.w.lget(L_VPN);
		self.w.u8(op::I32_NE);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		if use_next_page {
			self.w.lget(L_VPN);
			self.w.u32c(12);
			self.w.u8(op::I32_SHL);
		} else {
			self.w.lget(L_ADDR);
		}
		self.w.u32c(1);
		self.w.call(IMP_TLB_MISS);
		self.w.u8(op::I32_EQZ);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		// Only return EXIT_SMC when fill_tlb actually flagged a protected code page;
		// non-RAM/MMIO/unmapped or failed page_ptr_mut returns 0 without setting EXIT_SMC.
		self.w.lget(L_STATE);
		self.w.load32(ST_EXIT_REASON);
		self.w.u32c(EXIT_SMC);
		self.w.u8(op::I32_EQ);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		self.emit_exit(bail_eip, EXIT_SMC, extra_depth + 3);
		self.w.u8(op::ELSE);
		self.emit_exit(bail_eip, EXIT_TLB_MISS_W, extra_depth + 3);
		self.w.u8(op::END);
		self.w.u8(op::END);
		self.w.u8(op::END);
	}

	/// Resolves `addr_local` (linear address) into `L_PHYS` (linear memory pointer into host heap)
	/// for a read/write of `width` bytes (1, 2, or 4). Bails cleanly at `bail_eip` on cross-page,
	/// fault, MMIO, or SMC write.
	fn emit_resolve_addr(&mut self, width: u32, is_write: bool, bail_eip: u32, extra_depth: u32) {
		if self.pm16 {
			// Enforce 16-bit PM descriptor limit before paged TLB or unpaged RAM checks.
			self.w.lget(L_PM16_OFF);
			if width > 1 {
				self.w.u32c(width - 1);
				self.w.u8(op::I32_ADD);
			}
			self.w.lget(L_PM16_LIM);
			self.w.u8(op::I32_GT_U);
			self.w.u8(op::IF);
			self.w.u8(op::VOID);
			self.emit_exit(bail_eip, EXIT_BAIL, extra_depth + 1);
			self.w.u8(op::END);
		}
		if self.paging {
			// Check cross-page boundary: (va & 0xFFF) > (4096 - width) -> bail.
			// Cache page offset in L_PHYS so the final host pointer add skips a second mask.
			if width > 1 {
				self.w.lget(L_ADDR);
				self.w.u32c(0xFFF);
				self.w.u8(op::I32_AND);
				self.w.ltee(L_PHYS);
				self.w.u32c(4096 - width);
				self.w.u8(op::I32_GT_U);
				self.w.u8(op::IF);
				self.w.u8(op::VOID);
				self.emit_exit(bail_eip, EXIT_BAIL, extra_depth + 1);
				self.w.u8(op::END);
			}
			// vpn = addr >> 12; slot = (vpn & TLB_MASK) << 3 (packed u64: low32=tag, high32=phys)
			self.w.lget(L_ADDR);
			self.w.u32c(12);
			self.w.u8(op::I32_SHR_U);
			self.w.ltee(L_VPN);
			self.w.u32c(TLB_MASK);
			self.w.u8(op::I32_AND);
			self.w.u32c(3);
			self.w.u8(op::I32_SHL);
			self.w.lset(L_SLOT);

			let tlb_ptr = if is_write { L_TLB_WT } else { L_TLB_RT };

			// Single aligned i64.load fetches both tag and host page pointer from one cache line.
			self.w.lget(tlb_ptr);
			self.w.lget(L_SLOT);
			self.w.u8(op::I32_ADD);
			self.w.load64_a3(0);
			self.w.ltee(L_I64_A);
			self.w.u8(op::I32_WRAP_I64);
			self.w.lget(L_VPN);
			self.w.u8(op::I32_NE);
			self.w.u8(op::IF);
			self.w.u8(op::VOID);
			self.w.lget(L_ADDR);
			self.w.u32c(is_write as u32);
			self.w.call(IMP_TLB_MISS);
			self.w.u8(op::I32_EQZ);
			self.w.u8(op::IF);
			self.w.u8(op::VOID);
			if is_write {
				self.w.lget(L_STATE);
				self.w.load32(ST_EXIT_REASON);
				self.w.u32c(EXIT_SMC);
				self.w.u8(op::I32_EQ);
				self.w.u8(op::IF);
				self.w.u8(op::VOID);
				self.emit_exit(bail_eip, EXIT_SMC, extra_depth + 3);
				self.w.u8(op::ELSE);
				self.emit_exit(bail_eip, EXIT_TLB_MISS_W, extra_depth + 3);
				self.w.u8(op::END);
			} else {
				self.emit_exit(bail_eip, EXIT_TLB_MISS_R, extra_depth + 2);
			}
			self.w.u8(op::END);
			self.w.lget(tlb_ptr);
			self.w.lget(L_SLOT);
			self.w.u8(op::I32_ADD);
			self.w.load64_a3(0);
			self.w.lset(L_I64_A);
			self.w.u8(op::END);

			// L_PHYS = (entry >> 32) + (addr & 0xFFF)  (direct host linear-memory pointer!)
			self.w.lget(L_I64_A);
			self.w.u8(op::I64_CONST);
			self.w.sleb64(32);
			self.w.u8(op::I64_SHR_U);
			self.w.u8(op::I32_WRAP_I64);
			if width > 1 {
				self.w.lget(L_PHYS);
			} else {
				self.w.lget(L_ADDR);
				self.w.u32c(0xFFF);
				self.w.u8(op::I32_AND);
			}
			self.w.u8(op::I32_ADD);
			self.w.lset(L_PHYS);
		} else {
			// Unpaged fast path (16-bit Real Mode or 32-bit unpaged protected mode)
			// Only plain low RAM (< 0xA0000 - width) or extended/HMA RAM (0x100000..ram_len - width).
			// When A20 is enabled in real mode, do not mask to 0xFFFFF so HMA (0x100000..0x10FFEF)
			// resolves to extended RAM instead of wrapping onto IVT.
			// For writes, also check the TLB write guard (or plain RAM) via miss handler if outside low RAM.
			if self.is32 || self.pm16 || self.a20 {
				self.w.lget(L_ADDR);
				self.w.u32c(0x100000);
				self.w.u8(op::I32_LT_U);
				self.w.u8(op::IF);
				self.w.u8(op::VOID);
				self.w.lget(L_ADDR);
				self.w.u32c(0xA0000 - width);
				self.w.u8(op::I32_GT_U);
				self.w.u8(op::IF);
				self.w.u8(op::VOID);
				self.emit_exit(bail_eip, EXIT_BAIL, extra_depth + 2);
				self.w.u8(op::END);
				self.w.u8(op::ELSE);
				self.w.lget(L_ADDR);
				self.w.lget(L_RAM_LEN);
				self.w.u32c(width);
				self.w.u8(op::I32_SUB);
				self.w.u8(op::I32_GT_U);
				self.w.u8(op::IF);
				self.w.u8(op::VOID);
				self.emit_exit(bail_eip, EXIT_BAIL, extra_depth + 2);
				self.w.u8(op::END);
				self.w.u8(op::END);
			} else {
				// 16-bit real mode with A20 disabled: mask to 20-bit physical address and verify < 0xA0000 - width
				self.w.lget(L_ADDR);
				self.w.u32c(0xFFFFF);
				self.w.u8(op::I32_AND);
				self.w.ltee(L_ADDR);
				self.w.u32c(0xA0000 - width);
				self.w.u8(op::I32_GT_U);
				self.w.u8(op::IF);
				self.w.u8(op::VOID);
				self.emit_exit(bail_eip, EXIT_BAIL, extra_depth + 1);
				self.w.u8(op::END);
			}
			// For writes in unpaged mode, guard SMC via tlb_w_tag check
			if is_write {
				self.emit_unpaged_tlb_w_guard(false, bail_eip, extra_depth);
				if width > 1 {
					// Writes straddling a 4 KiB page boundary also touch page N+1;
					// check its tlb_w_tag so SMC writes cannot miss code_pages on page N+1.
					self.w.lget(L_ADDR);
					self.w.u32c(0xFFF);
					self.w.u8(op::I32_AND);
					self.w.u32c(4096 - width);
					self.w.u8(op::I32_GT_U);
					self.w.u8(op::IF);
					self.w.u8(op::VOID);
					self.emit_unpaged_tlb_w_guard(true, bail_eip, extra_depth + 1);
					self.w.u8(op::END);
				}
			}
			self.w.lget(L_RAM);
			self.w.lget(L_ADDR);
			self.w.u8(op::I32_ADD);
			self.w.lset(L_PHYS);
		}
	}

	fn emit_load_mem(&mut self, width: u32, bail_eip: u32, extra_depth: u32) {
		self.emit_resolve_addr(width, false, bail_eip, extra_depth);
		self.w.lget(L_PHYS);
		match width {
			1 => self.w.load8u(0),
			2 => self.w.load16u(0),
			_ => self.w.load32_u1(0),
		}
	}

	fn emit_store_mem(&mut self, width: u32, val_local: u32, bail_eip: u32, extra_depth: u32) {
		self.emit_resolve_addr(width, true, bail_eip, extra_depth);
		self.w.lget(L_PHYS);
		self.w.lget(val_local);
		match width {
			1 => self.w.store8(0),
			2 => self.w.store16(0),
			_ => self.w.store32_u1(0),
		}
	}

	#[inline]
	fn const_va(&self, va: u32, seg: Option<u8>, width: u32) -> Option<u32> {
		if self.paging && self.is32 && seg.is_none() && (va & 0xFFF) <= (4096 - width) {
			Some(va)
		} else {
			None
		}
	}

	#[inline]
	fn const_disp_va(&self, m: &ModRm, seg: Option<u8>, width: u32) -> Option<u32> {
		if m.disp_only {
			self.const_va(m.disp, seg, width)
		} else {
			None
		}
	}

	/// Resolves a compile-time constant 32-bit flat linear address (no segment override,
	/// guaranteed not to cross a 4 KiB page) to its host page base on the WASM stack.
	/// Eliminates cross-page checks, VPN/slot shifts, and L_ADDR/L_VPN/L_SLOT writes.
	fn emit_resolve_const_page_base(&mut self, va: u32, is_write: bool, bail_eip: u32, extra_depth: u32) {
		let vpn = va >> 12;
		let slot_off = (vpn & TLB_MASK) << 3;
		let tlb_ptr = if is_write { L_TLB_WT } else { L_TLB_RT };
		self.w.lget(tlb_ptr);
		self.w.load64_a3(slot_off);
		self.w.ltee(L_I64_A);
		self.w.u8(op::I32_WRAP_I64);
		self.w.u32c(vpn);
		self.w.u8(op::I32_NE);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		self.w.u32c(va);
		self.w.u32c(is_write as u32);
		self.w.call(IMP_TLB_MISS);
		self.w.u8(op::I32_EQZ);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		if is_write {
			self.w.lget(L_STATE);
			self.w.load32(ST_EXIT_REASON);
			self.w.u32c(EXIT_SMC);
			self.w.u8(op::I32_EQ);
			self.w.u8(op::IF);
			self.w.u8(op::VOID);
			self.emit_exit(bail_eip, EXIT_SMC, extra_depth + 3);
			self.w.u8(op::ELSE);
			self.emit_exit(bail_eip, EXIT_TLB_MISS_W, extra_depth + 3);
			self.w.u8(op::END);
		} else {
			self.emit_exit(bail_eip, EXIT_TLB_MISS_R, extra_depth + 2);
		}
		self.w.u8(op::END);
		self.w.lget(tlb_ptr);
		self.w.load64_a3(slot_off);
		self.w.lset(L_I64_A);
		self.w.u8(op::END);
		self.w.lget(L_I64_A);
		self.w.u8(op::I64_CONST);
		self.w.sleb64(32);
		self.w.u8(op::I64_SHR_U);
		self.w.u8(op::I32_WRAP_I64);
	}

	fn emit_load_const_mem(&mut self, va: u32, width: u32, bail_eip: u32, extra_depth: u32) {
		let off = va & 0xFFF;
		self.emit_resolve_const_page_base(va, false, bail_eip, extra_depth);
		match width {
			1 => self.w.load8u(off),
			2 => self.w.load16u(off),
			_ => self.w.load32_u1(off),
		}
	}

	fn emit_store_const_mem(&mut self, va: u32, width: u32, val_local: u32, bail_eip: u32, extra_depth: u32) {
		let off = va & 0xFFF;
		self.emit_resolve_const_page_base(va, true, bail_eip, extra_depth);
		self.w.lget(val_local);
		match width {
			1 => self.w.store8(off),
			2 => self.w.store16(off),
			_ => self.w.store32_u1(off),
		}
	}

	/// Reads GPR `reg` at `width` (1, 2, or 4) onto the WASM stack.
	fn emit_get_reg(&mut self, reg: u8, width: u32) {
		match width {
			1 => {
				if reg < 4 {
					self.w.lget(WasmBuf::reg_local(reg));
					self.w.u32c(0xFF);
					self.w.u8(op::I32_AND);
				} else {
					self.w.lget(WasmBuf::reg_local(reg - 4));
					self.w.u32c(8);
					self.w.u8(op::I32_SHR_U);
					self.w.u32c(0xFF);
					self.w.u8(op::I32_AND);
				}
			}
			2 => {
				self.w.lget(WasmBuf::reg_local(reg));
				self.w.u32c(0xFFFF);
				self.w.u8(op::I32_AND);
			}
			_ => self.w.lget(WasmBuf::reg_local(reg)),
		}
	}

	/// Writes top of WASM stack into GPR `reg` at `width` (1, 2, or 4).
	fn emit_set_reg(&mut self, reg: u8, width: u32) {
		match width {
			1 => {
				self.w.lset(L_TMP_R);
				if reg < 4 {
					let l = WasmBuf::reg_local(reg);
					self.w.lget(l);
					self.w.u32c(!0xFFu32);
					self.w.u8(op::I32_AND);
					self.w.lget(L_TMP_R);
					self.w.u32c(0xFF);
					self.w.u8(op::I32_AND);
					self.w.u8(op::I32_OR);
					self.w.lset(l);
				} else {
					let l = WasmBuf::reg_local(reg - 4);
					self.w.lget(l);
					self.w.u32c(!0xFF00u32);
					self.w.u8(op::I32_AND);
					self.w.lget(L_TMP_R);
					self.w.u32c(0xFF);
					self.w.u8(op::I32_AND);
					self.w.u32c(8);
					self.w.u8(op::I32_SHL);
					self.w.u8(op::I32_OR);
					self.w.lset(l);
				}
			}
			2 => {
				self.w.lset(L_TMP_R);
				let l = WasmBuf::reg_local(reg);
				self.w.lget(l);
				self.w.u32c(!0xFFFFu32);
				self.w.u8(op::I32_AND);
				self.w.lget(L_TMP_R);
				self.w.u32c(0xFFFF);
				self.w.u8(op::I32_AND);
				self.w.u8(op::I32_OR);
				self.w.lset(l);
			}
			_ => self.w.lset(WasmBuf::reg_local(reg)),
		}
	}

	/// Computes `SF | ZF | PF` for `L_TMP_R` at `width` (ORs into `L_EFLAGS`, assuming cleared first).
	fn emit_szp_or(&mut self, width: u32) {
		self.emit_szp_or_masked(width, FLAG_SZP);
	}

	/// Emits only the subset of `SF | ZF | PF` requested in `live_mask` and returns true if a value was pushed.
	fn emit_szp_or_masked(&mut self, width: u32, live_mask: u32) -> bool {
		let sign_shift = width * 8 - 1;
		let mask = width_mask(width);
		let mut pushed = false;
		if (live_mask & FLAG_ZF) != 0 {
			self.w.lget(L_TMP_R);
			if width < 4 {
				self.w.u32c(mask);
				self.w.u8(op::I32_AND);
			}
			self.w.u8(op::I32_EQZ);
			self.w.u32c(6);
			self.w.u8(op::I32_SHL);
			pushed = true;
		}
		if (live_mask & FLAG_SF) != 0 {
			self.w.lget(L_TMP_R);
			self.w.u32c(sign_shift);
			self.w.u8(op::I32_SHR_U);
			self.w.u32c(1);
			self.w.u8(op::I32_AND);
			self.w.u32c(7);
			self.w.u8(op::I32_SHL);
			if pushed { self.w.u8(op::I32_OR); }
			pushed = true;
		}
		if (live_mask & FLAG_PF) != 0 {
			// PF: 1 if popcnt(res & 0xFF) is even
			self.w.lget(L_TMP_R);
			self.w.u32c(0xFF);
			self.w.u8(op::I32_AND);
			self.w.u8(op::I32_POPCNT);
			self.w.u32c(1);
			self.w.u8(op::I32_AND);
			self.w.u8(op::I32_EQZ);
			self.w.u32c(2);
			self.w.u8(op::I32_SHL);
			if pushed { self.w.u8(op::I32_OR); }
			pushed = true;
		}
		pushed
	}

	/// Updates `L_EFLAGS` for ADD/ADC/SUB/SBB/CMP (`op`: 0=ADD, 2=ADC, 5=SUB/CMP, 3=SBB).
	/// Inputs in `L_TMP_A`, `L_TMP_B`, result in `L_TMP_R`.
	fn emit_flags_arith(&mut self, alu_op: u8, width: u32, cf_in_used: bool) {
		self.emit_flags_arith_masked(alu_op, width, cf_in_used, FLAG_ARITH);
	}

	fn emit_flags_arith_masked(&mut self, alu_op: u8, width: u32, cf_in_used: bool, live_mask: u32) {
		let live = live_mask & FLAG_ARITH;
		if live == 0 { return; }
		let mask = width_mask(width);
		let sign_bit = 1u32 << (width * 8 - 1);
		let sign_shift = width * 8 - 1;
		let is_sub = matches!(alu_op, 3 | 5 | 7);

		// Clear only live arithmetic flags; dead bits are overwritten before any read or exit.
		self.w.lget(L_EFLAGS);
		self.w.u32c(!live);
		self.w.u8(op::I32_AND);
		if self.emit_szp_or_masked(width, live) {
			self.w.u8(op::I32_OR);
		}
		if (live & FLAG_AF) != 0 {
			self.w.lget(L_TMP_A);
			self.w.lget(L_TMP_B);
			self.w.u8(op::I32_XOR);
			self.w.lget(L_TMP_R);
			self.w.u8(op::I32_XOR);
			self.w.u32c(FLAG_AF);
			self.w.u8(op::I32_AND);
			self.w.u8(op::I32_OR);
		}
		if (live & FLAG_CF) != 0 {
			if cf_in_used && width == 4 {
				self.w.lget(L_I64_A);
				self.w.u8(op::I64_CONST);
				self.w.sleb64(32);
				self.w.u8(op::I64_SHR_U);
				self.w.u8(op::I32_WRAP_I64);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
			} else if is_sub {
				if cf_in_used {
					self.w.lget(L_I64_A);
					self.w.u8(op::I64_CONST);
					self.w.sleb64((width * 8) as i64);
					self.w.u8(op::I64_SHR_U);
					self.w.u8(op::I32_WRAP_I64);
					self.w.u32c(1);
					self.w.u8(op::I32_AND);
				} else {
					self.w.lget(L_TMP_A);
					if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); }
					self.w.lget(L_TMP_B);
					if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); }
					self.w.u8(op::I32_LT_U);
				}
			} else if cf_in_used {
				self.w.lget(L_I64_A);
				self.w.u8(op::I64_CONST);
				self.w.sleb64((width * 8) as i64);
				self.w.u8(op::I64_SHR_U);
				self.w.u8(op::I32_WRAP_I64);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
			} else {
				self.w.lget(L_TMP_R);
				if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); }
				self.w.lget(L_TMP_A);
				if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); }
				self.w.u8(op::I32_LT_U);
			}
			self.w.u8(op::I32_OR);
		}
		if (live & FLAG_OF) != 0 {
			self.w.lget(L_TMP_A);
			self.w.lget(L_TMP_B);
			self.w.u8(op::I32_XOR);
			if !is_sub {
				self.w.u32c(0xFFFF_FFFF);
				self.w.u8(op::I32_XOR);
			}
			self.w.lget(L_TMP_A);
			self.w.lget(L_TMP_R);
			self.w.u8(op::I32_XOR);
			self.w.u8(op::I32_AND);
			self.w.u32c(sign_bit);
			self.w.u8(op::I32_AND);
			self.w.u32c(sign_shift);
			self.w.u8(op::I32_SHR_U);
			self.w.u32c(11);
			self.w.u8(op::I32_SHL);
			self.w.u8(op::I32_OR);
		}
		self.w.lset(L_EFLAGS);
	}

	fn emit_flags_logic(&mut self, width: u32) {
		self.emit_flags_logic_masked(width, FLAG_LOGIC);
	}

	fn emit_flags_logic_masked(&mut self, width: u32, live_mask: u32) {
		let live = live_mask & FLAG_LOGIC;
		if live == 0 { return; }
		self.w.lget(L_EFLAGS);
		self.w.u32c(!live);
		self.w.u8(op::I32_AND);
		if self.emit_szp_or_masked(width, live) {
			self.w.u8(op::I32_OR);
		}
		self.w.lset(L_EFLAGS);
	}

	fn emit_flags_inc_dec(&mut self, is_inc: bool, width: u32) {
		self.emit_flags_inc_dec_masked(is_inc, width, FLAG_INC);
	}

	fn emit_flags_inc_dec_masked(&mut self, is_inc: bool, width: u32, live_mask: u32) {
		let live = live_mask & FLAG_INC;
		if live == 0 { return; }
		let sign_bit = 1u32 << (width * 8 - 1);
		let sign_shift = width * 8 - 1;
		let of_val = if is_inc { sign_bit } else { width_mask(width) & !sign_bit };
		self.w.lget(L_EFLAGS);
		self.w.u32c(!live);
		self.w.u8(op::I32_AND);
		if self.emit_szp_or_masked(width, live) {
			self.w.u8(op::I32_OR);
		}
		if (live & FLAG_AF) != 0 {
			self.w.lget(L_TMP_A);
			self.w.lget(L_TMP_R);
			self.w.u8(op::I32_XOR);
			self.w.u32c(FLAG_AF);
			self.w.u8(op::I32_AND);
			self.w.u8(op::I32_OR);
		}
		if (live & FLAG_OF) != 0 {
			self.w.lget(L_TMP_R);
			if width < 4 { self.w.u32c(width_mask(width)); self.w.u8(op::I32_AND); }
			self.w.u32c(of_val);
			self.w.u8(op::I32_EQ);
			self.w.u32c(11);
			self.w.u8(op::I32_SHL);
			self.w.u8(op::I32_OR);
		}
		let _ = sign_shift;
		self.w.lset(L_EFLAGS);
	}

	/// Emits x86 condition code `cc` (0..15) evaluating to i32 (0 or 1) on the WASM stack.
	fn emit_cc(&mut self, cc: u8) {
		match cc & 0xF {
			0 | 1 => { // O / NO
				self.w.lget(L_EFLAGS);
				self.w.u32c(FLAG_OF);
				self.w.u8(op::I32_AND);
				if cc & 1 != 0 { self.w.u8(op::I32_EQZ); } else { self.w.i32c(0); self.w.u8(op::I32_NE); }
			}
			2 | 3 => { // B(CF=1) / AE(CF=0)
				self.w.lget(L_EFLAGS);
				self.w.u32c(FLAG_CF);
				self.w.u8(op::I32_AND);
				if cc & 1 != 0 { self.w.u8(op::I32_EQZ); }
			}
			4 | 5 => { // Z / NZ
				self.w.lget(L_EFLAGS);
				self.w.u32c(FLAG_ZF);
				self.w.u8(op::I32_AND);
				if cc & 1 != 0 { self.w.u8(op::I32_EQZ); } else { self.w.i32c(0); self.w.u8(op::I32_NE); }
			}
			6 | 7 => { // BE(CF|ZF) / A
				self.w.lget(L_EFLAGS);
				self.w.u32c(FLAG_CF | FLAG_ZF);
				self.w.u8(op::I32_AND);
				if cc & 1 != 0 { self.w.u8(op::I32_EQZ); } else { self.w.i32c(0); self.w.u8(op::I32_NE); }
			}
			8 | 9 => { // S / NS
				self.w.lget(L_EFLAGS);
				self.w.u32c(FLAG_SF);
				self.w.u8(op::I32_AND);
				if cc & 1 != 0 { self.w.u8(op::I32_EQZ); } else { self.w.i32c(0); self.w.u8(op::I32_NE); }
			}
			10 | 11 => { // P / NP
				self.w.lget(L_EFLAGS);
				self.w.u32c(FLAG_PF);
				self.w.u8(op::I32_AND);
				if cc & 1 != 0 { self.w.u8(op::I32_EQZ); } else { self.w.i32c(0); self.w.u8(op::I32_NE); }
			}
			12 | 13 => { // L(SF!=OF) / GE(SF==OF)
				self.w.lget(L_EFLAGS);
				self.w.u32c(7);
				self.w.u8(op::I32_SHR_U);
				self.w.lget(L_EFLAGS);
				self.w.u32c(11);
				self.w.u8(op::I32_SHR_U);
				self.w.u8(op::I32_XOR);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				if cc & 1 != 0 { self.w.u8(op::I32_EQZ); }
			}
			_ => { // LE(ZF || SF!=OF) / G
				self.w.lget(L_EFLAGS);
				self.w.u32c(FLAG_ZF);
				self.w.u8(op::I32_AND);
				self.w.i32c(0);
				self.w.u8(op::I32_NE);
				self.w.lget(L_EFLAGS);
				self.w.u32c(7);
				self.w.u8(op::I32_SHR_U);
				self.w.lget(L_EFLAGS);
				self.w.u32c(11);
				self.w.u8(op::I32_SHR_U);
				self.w.u8(op::I32_XOR);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u8(op::I32_OR);
				if cc & 1 != 0 { self.w.u8(op::I32_EQZ); }
			}
		}
	}

	/// Computes effective address for a 32-bit ModRM memory operand into `L_ADDR`.
	fn emit_ea32(&mut self, m: &ModRm, seg_override: Option<u8>, add_seg_base: bool) {
		if m.disp_only {
			self.w.u32c(m.disp);
		} else {
			let mut started = false;
			if m.has_sib {
				if m.sib_base != 0xFF {
					self.w.lget(WasmBuf::reg_local(m.sib_base));
					started = true;
				}
				if m.sib_index != 4 {
					self.w.lget(WasmBuf::reg_local(m.sib_index));
					if m.sib_scale > 0 {
						self.w.u32c(m.sib_scale as u32);
						self.w.u8(op::I32_SHL);
					}
					if started { self.w.u8(op::I32_ADD); }
					started = true;
				}
			} else {
				self.w.lget(WasmBuf::reg_local(m.rm));
				started = true;
			}
			if !started {
				self.w.u32c(m.disp);
			} else if m.disp != 0 {
				self.w.u32c(m.disp);
				self.w.u8(op::I32_ADD);
			}
		}
		if add_seg_base {
			let seg = seg_override.unwrap_or_else(|| default_seg_for_modrm32(m));
			let base_local = match seg {
				0 => L_ES_BASE,
				1 => L_CS_BASE,
				2 => L_SS_BASE,
				4 => L_FS_BASE,
				5 => L_GS_BASE,
				_ => L_DS_BASE,
			};
			self.w.lget(base_local);
			self.w.u8(op::I32_ADD);
		}
		self.w.lset(L_ADDR);
	}

	/// Computes the 16-bit effective address offset (without segment base) into `L_ADDR`.
	fn emit_ea16_offset(&mut self, m: &ModRm) {
		if m.disp_only {
			self.w.u32c(m.disp & 0xFFFF);
		} else {
			match m.rm & 7 {
				0 => { self.w.lget(L_EBX); self.w.lget(L_ESI); self.w.u8(op::I32_ADD); }
				1 => { self.w.lget(L_EBX); self.w.lget(L_EDI); self.w.u8(op::I32_ADD); }
				2 => { self.w.lget(L_EBP); self.w.lget(L_ESI); self.w.u8(op::I32_ADD); }
				3 => { self.w.lget(L_EBP); self.w.lget(L_EDI); self.w.u8(op::I32_ADD); }
				4 => self.w.lget(L_ESI),
				5 => self.w.lget(L_EDI),
				6 => self.w.lget(L_EBP),
				_ => self.w.lget(L_EBX),
			}
			if m.disp != 0 {
				self.w.u32c(m.disp);
				self.w.u8(op::I32_ADD);
			}
			self.w.u32c(0xFFFF);
			self.w.u8(op::I32_AND);
		}
		self.w.lset(L_ADDR);
	}

	/// Computes effective address for a 16-bit ModRM memory operand into `L_ADDR` (adds seg base).
	fn emit_ea16(&mut self, m: &ModRm, seg_override: Option<u8>) {
		if m.disp_only {
			self.w.u32c(m.disp & 0xFFFF);
		} else {
			match m.rm & 7 {
				0 => { self.w.lget(L_EBX); self.w.lget(L_ESI); self.w.u8(op::I32_ADD); }
				1 => { self.w.lget(L_EBX); self.w.lget(L_EDI); self.w.u8(op::I32_ADD); }
				2 => { self.w.lget(L_EBP); self.w.lget(L_ESI); self.w.u8(op::I32_ADD); }
				3 => { self.w.lget(L_EBP); self.w.lget(L_EDI); self.w.u8(op::I32_ADD); }
				4 => self.w.lget(L_ESI),
				5 => self.w.lget(L_EDI),
				6 => self.w.lget(L_EBP),
				_ => self.w.lget(L_EBX),
			}
			if m.disp != 0 {
				self.w.u32c(m.disp);
				self.w.u8(op::I32_ADD);
			}
			self.w.u32c(0xFFFF);
			self.w.u8(op::I32_AND);
		}
		let seg = seg_override.unwrap_or(if matches!(m.rm & 7, 2 | 3) || (m.rm == 6 && !m.disp_only) { 2 } else { 3 });
		let base_local = match seg {
			0 => L_ES_BASE,
			1 => L_CS_BASE,
			2 => L_SS_BASE,
			4 => L_FS_BASE,
			5 => L_GS_BASE,
			_ => L_DS_BASE,
		};
		self.emit_seg16_addr(seg, base_local);
	}

	fn emit_ea(&mut self, m: &ModRm, seg_override: Option<u8>) {
		if self.is32 {
			// In 32-bit flat mode, CS/DS/SS/ES bases are typically 0, adding is free or skipped.
			self.emit_ea32(m, seg_override, seg_override.is_some());
		} else {
			self.emit_ea16(m, seg_override);
		}
	}

	/// Emits the ALU operation `alu_op` (0=ADD, 1=OR, 2=ADC, 3=SBB, 4=AND, 5=SUB, 6=XOR, 7=CMP)
	/// on `L_TMP_A` and `L_TMP_B`, leaving result in `L_TMP_R` and updating `L_EFLAGS`.
	fn emit_alu_core(&mut self, alu_op: u8, width: u32) {
		self.emit_alu_core_masked(alu_op, width, FLAG_ARITH);
	}

	fn emit_alu_core_masked(&mut self, alu_op: u8, width: u32, live_mask: u32) {
		let mask = width_mask(width);
		match alu_op {
			0 => { // ADD
				self.w.lget(L_TMP_A);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_ADD);
				self.w.lset(L_TMP_R);
				self.emit_flags_arith_masked(0, width, false, live_mask);
			}
			1 => { // OR
				self.w.lget(L_TMP_A);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_OR);
				self.w.lset(L_TMP_R);
				self.emit_flags_logic_masked(width, live_mask);
			}
			2 => { // ADC
				self.w.lget(L_TMP_A);
				if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); }
				self.w.u8(op::I64_EXTEND_I32_U);
				self.w.lget(L_TMP_B);
				if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); }
				self.w.u8(op::I64_EXTEND_I32_U);
				self.w.u8(op::I64_ADD);
				self.w.lget(L_EFLAGS);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u8(op::I64_EXTEND_I32_U);
				self.w.u8(op::I64_ADD);
				self.w.ltee(L_I64_A);
				self.w.u8(op::I32_WRAP_I64);
				self.w.lset(L_TMP_R);
				self.emit_flags_arith_masked(2, width, true, live_mask);
			}
			3 => { // SBB
				self.w.lget(L_TMP_A);
				if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); }
				self.w.u8(op::I64_EXTEND_I32_U);
				self.w.lget(L_TMP_B);
				if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); }
				self.w.u8(op::I64_EXTEND_I32_U);
				self.w.u8(op::I64_SUB);
				self.w.lget(L_EFLAGS);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u8(op::I64_EXTEND_I32_U);
				self.w.u8(op::I64_SUB);
				self.w.ltee(L_I64_A);
				self.w.u8(op::I32_WRAP_I64);
				self.w.lset(L_TMP_R);
				self.emit_flags_arith_masked(3, width, true, live_mask);
			}
			4 => { // AND
				self.w.lget(L_TMP_A);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_AND);
				self.w.lset(L_TMP_R);
				self.emit_flags_logic_masked(width, live_mask);
			}
			5 | 7 => { // SUB / CMP
				self.w.lget(L_TMP_A);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_SUB);
				self.w.lset(L_TMP_R);
				self.emit_flags_arith_masked(5, width, false, live_mask);
			}
			_ => { // XOR
				self.w.lget(L_TMP_A);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_XOR);
				self.w.lset(L_TMP_R);
				self.emit_flags_logic_masked(width, live_mask);
			}
		}
	}

	fn emit_shift_core(&mut self, sh_op: u8, width: u32, count_local: u32) {
		let bits = width * 8;
		let mask = width_mask(width);
		// x86 masks shift count to 0x1F (for 8/16/32-bit operands).
		self.w.lget(count_local);
		self.w.u32c(0x1F);
		self.w.u8(op::I32_AND);
		self.w.ltee(count_local);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		match sh_op {
			4 | 6 => { // SHL / SAL
				self.w.lget(L_TMP_A);
				self.w.lget(count_local);
				self.w.u8(op::I32_SHL);
				self.w.lset(L_TMP_R);
				// Update SZP + CF (guard count <= bits to avoid u32 underflow for width < 4)
				self.w.lget(L_EFLAGS);
				self.w.u32c(!(FLAG_SZP | FLAG_CF | FLAG_OF));
				self.w.u8(op::I32_AND);
				self.emit_szp_or(width);
				self.w.u8(op::I32_OR);
				self.w.lget(count_local);
				self.w.u32c(bits);
				self.w.u8(op::I32_LE_U);
				self.w.u8(op::IF);
				self.w.u8(op::TYPE_I32);
				self.w.lget(L_TMP_A);
				self.w.u32c(bits);
				self.w.lget(count_local);
				self.w.u8(op::I32_SUB);
				self.w.u8(op::I32_SHR_U);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u8(op::ELSE);
				self.w.u32c(0);
				self.w.u8(op::END);
				self.w.u8(op::I32_OR);
				self.w.lset(L_EFLAGS);
				// On count == 1, x86 sets OF = MSB(result) ^ CF (same as MSB(result) ^ MSB(orig)).
				self.w.lget(count_local);
				self.w.u32c(1);
				self.w.u8(op::I32_EQ);
				self.w.u8(op::IF);
				self.w.u8(op::VOID);
				self.w.lget(L_EFLAGS);
				self.w.lget(L_TMP_R);
				self.w.lget(L_TMP_A);
				self.w.u8(op::I32_XOR);
				self.w.u32c(bits - 1);
				self.w.u8(op::I32_SHR_U);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u32c(11);
				self.w.u8(op::I32_SHL);
				self.w.u8(op::I32_OR);
				self.w.lset(L_EFLAGS);
				self.w.u8(op::END);
			}
			5 => { // SHR
				self.w.lget(L_TMP_A);
				if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); self.w.ltee(L_TMP_A); }
				self.w.lget(count_local);
				self.w.u8(op::I32_SHR_U);
				self.w.lset(L_TMP_R);
				self.w.lget(L_EFLAGS);
				self.w.u32c(!(FLAG_SZP | FLAG_CF | FLAG_OF));
				self.w.u8(op::I32_AND);
				self.emit_szp_or(width);
				self.w.u8(op::I32_OR);
				self.w.lget(L_TMP_A);
				self.w.lget(count_local);
				self.w.u32c(1);
				self.w.u8(op::I32_SUB);
				self.w.u8(op::I32_SHR_U);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u8(op::I32_OR);
				self.w.lset(L_EFLAGS);
				// On count == 1, x86 sets OF = MSB(original operand).
				self.w.lget(count_local);
				self.w.u32c(1);
				self.w.u8(op::I32_EQ);
				self.w.u8(op::IF);
				self.w.u8(op::VOID);
				self.w.lget(L_EFLAGS);
				self.w.lget(L_TMP_A);
				self.w.u32c(bits - 1);
				self.w.u8(op::I32_SHR_U);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u32c(11);
				self.w.u8(op::I32_SHL);
				self.w.u8(op::I32_OR);
				self.w.lset(L_EFLAGS);
				self.w.u8(op::END);
			}
			7 => { // SAR
				self.w.lget(L_TMP_A);
				if width == 1 { self.w.u8(op::I32_EXTEND8_S); } else if width == 2 { self.w.u8(op::I32_EXTEND16_S); }
				self.w.lget(count_local);
				self.w.u8(op::I32_SHR_S);
				self.w.lset(L_TMP_R);
				self.w.lget(L_EFLAGS);
				self.w.u32c(!(FLAG_SZP | FLAG_CF | FLAG_OF));
				self.w.u8(op::I32_AND);
				self.emit_szp_or(width);
				self.w.u8(op::I32_OR);
				self.w.lget(L_TMP_A);
				if width == 1 { self.w.u8(op::I32_EXTEND8_S); } else if width == 2 { self.w.u8(op::I32_EXTEND16_S); }
				self.w.lget(count_local);
				self.w.u32c(1);
				self.w.u8(op::I32_SUB);
				self.w.u8(op::I32_SHR_S);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u8(op::I32_OR);
				self.w.lset(L_EFLAGS);
			}
			0 => { // ROL (8/16/32-bit)
				if width == 4 {
					self.w.lget(L_TMP_A);
					self.w.lget(count_local);
					self.w.u8(op::I32_ROTL);
					self.w.lset(L_TMP_R);
				} else {
					self.w.lget(count_local);
					self.w.u32c(bits - 1);
					self.w.u8(op::I32_AND);
					self.w.lset(L_TMP_C);
					self.w.lget(L_TMP_A);
					self.w.u32c(mask);
					self.w.u8(op::I32_AND);
					self.w.ltee(L_TMP_A);
					self.w.lget(L_TMP_C);
					self.w.u8(op::I32_SHL);
					self.w.lget(L_TMP_A);
					self.w.u32c(bits);
					self.w.lget(L_TMP_C);
					self.w.u8(op::I32_SUB);
					self.w.u8(op::I32_SHR_U);
					self.w.u8(op::I32_OR);
					self.w.u32c(mask);
					self.w.u8(op::I32_AND);
					self.w.lset(L_TMP_R);
				}
				self.w.lget(L_EFLAGS);
				self.w.u32c(!FLAG_CF);
				self.w.u8(op::I32_AND);
				self.w.lget(L_TMP_R);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u8(op::I32_OR);
				self.w.lset(L_EFLAGS);
				// Intel SDM: ROL updates OF = MSB(res) ^ CF when masked count == 1.
				self.w.lget(count_local);
				self.w.u32c(1);
				self.w.u8(op::I32_EQ);
				self.w.u8(op::IF);
				self.w.u8(op::VOID);
				self.w.lget(L_EFLAGS);
				self.w.u32c(!FLAG_OF);
				self.w.u8(op::I32_AND);
				self.w.lget(L_TMP_R);
				self.w.u32c(bits - 1);
				self.w.u8(op::I32_SHR_U);
				self.w.lget(L_TMP_R);
				self.w.u8(op::I32_XOR);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u32c(11);
				self.w.u8(op::I32_SHL);
				self.w.u8(op::I32_OR);
				self.w.lset(L_EFLAGS);
				self.w.u8(op::END);
			}
			1 => { // ROR (8/16/32-bit)
				if width == 4 {
					self.w.lget(L_TMP_A);
					self.w.lget(count_local);
					self.w.u8(op::I32_ROTR);
					self.w.lset(L_TMP_R);
				} else {
					self.w.lget(count_local);
					self.w.u32c(bits - 1);
					self.w.u8(op::I32_AND);
					self.w.lset(L_TMP_C);
					self.w.lget(L_TMP_A);
					self.w.u32c(mask);
					self.w.u8(op::I32_AND);
					self.w.ltee(L_TMP_A);
					self.w.lget(L_TMP_C);
					self.w.u8(op::I32_SHR_U);
					self.w.lget(L_TMP_A);
					self.w.u32c(bits);
					self.w.lget(L_TMP_C);
					self.w.u8(op::I32_SUB);
					self.w.u8(op::I32_SHL);
					self.w.u8(op::I32_OR);
					self.w.u32c(mask);
					self.w.u8(op::I32_AND);
					self.w.lset(L_TMP_R);
				}
				self.w.lget(L_EFLAGS);
				self.w.u32c(!FLAG_CF);
				self.w.u8(op::I32_AND);
				self.w.lget(L_TMP_R);
				self.w.u32c(bits - 1);
				self.w.u8(op::I32_SHR_U);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u8(op::I32_OR);
				self.w.lset(L_EFLAGS);
				// Intel SDM: ROR updates OF = MSB(res) ^ (MSB-1)(res) when masked count == 1.
				self.w.lget(count_local);
				self.w.u32c(1);
				self.w.u8(op::I32_EQ);
				self.w.u8(op::IF);
				self.w.u8(op::VOID);
				self.w.lget(L_EFLAGS);
				self.w.u32c(!FLAG_OF);
				self.w.u8(op::I32_AND);
				self.w.lget(L_TMP_R);
				self.w.u32c(bits - 1);
				self.w.u8(op::I32_SHR_U);
				self.w.lget(L_TMP_R);
				self.w.u32c(bits - 2);
				self.w.u8(op::I32_SHR_U);
				self.w.u8(op::I32_XOR);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u32c(11);
				self.w.u8(op::I32_SHL);
				self.w.u8(op::I32_OR);
				self.w.lset(L_EFLAGS);
				self.w.u8(op::END);
			}
			2 => { // RCL by 1 (0xD0 / 0xD1)
				self.w.lget(L_TMP_A);
				if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); }
				self.w.ltee(L_TMP_C);
				self.w.u32c(1);
				self.w.u8(op::I32_SHL);
				self.w.lget(L_EFLAGS);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u8(op::I32_OR);
				if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); }
				self.w.lset(L_TMP_R);
				// cf_out = (src >> (bits - 1)) & 1; of_out = ((res >> (bits - 1)) ^ cf_out) & 1
				self.w.lget(L_EFLAGS);
				self.w.u32c(!(FLAG_CF | FLAG_OF));
				self.w.u8(op::I32_AND);
				self.w.lget(L_TMP_C);
				self.w.u32c(bits - 1);
				self.w.u8(op::I32_SHR_U);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.ltee(L_TMP_C);
				self.w.u8(op::I32_OR);
				self.w.lget(L_TMP_R);
				self.w.u32c(bits - 1);
				self.w.u8(op::I32_SHR_U);
				self.w.lget(L_TMP_C);
				self.w.u8(op::I32_XOR);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u32c(11);
				self.w.u8(op::I32_SHL);
				self.w.u8(op::I32_OR);
				self.w.lset(L_EFLAGS);
			}
			_ => { // RCR by 1 (0xD0 / 0xD1)
				self.w.lget(L_TMP_A);
				if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); }
				self.w.ltee(L_TMP_C);
				self.w.u32c(1);
				self.w.u8(op::I32_SHR_U);
				self.w.lget(L_EFLAGS);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u32c(bits - 1);
				self.w.u8(op::I32_SHL);
				self.w.u8(op::I32_OR);
				self.w.lset(L_TMP_R);
				// cf_out = src & 1; of_out = ((res >> (bits - 1)) ^ (res >> (bits - 2))) & 1
				self.w.lget(L_EFLAGS);
				self.w.u32c(!(FLAG_CF | FLAG_OF));
				self.w.u8(op::I32_AND);
				self.w.lget(L_TMP_C);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u8(op::I32_OR);
				self.w.lget(L_TMP_R);
				self.w.u32c(bits - 1);
				self.w.u8(op::I32_SHR_U);
				self.w.lget(L_TMP_R);
				self.w.u32c(bits - 2);
				self.w.u8(op::I32_SHR_U);
				self.w.u8(op::I32_XOR);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u32c(11);
				self.w.u8(op::I32_SHL);
				self.w.u8(op::I32_OR);
				self.w.lset(L_EFLAGS);
			}
		}
		self.w.u8(op::ELSE);
		self.w.lget(L_TMP_A);
		self.w.lset(L_TMP_R);
		self.w.u8(op::END);
	}

	/// Emits a branch to `target_eip`: if in batch, sets `L_BID` and jumps to `$dispatch`;
	/// otherwise stores `target_eip` and exits with `EXIT_CHAIN`.
	fn emit_branch_to(&mut self, target_eip: u32, block_map: &HashMap<u32, u32>, extra_depth: u32) {
		if let Some(&bid) = block_map.get(&target_eip) {
			self.w.u32c(bid);
			self.w.lset(L_BID);
			self.w.br(self.br_dispatch + extra_depth);
		} else {
			self.emit_exit(target_eip, EXIT_CHAIN, extra_depth);
		}
	}

	/// Emits BT (4) / BTS (5) / BTR (6) / BTC (7) on value in `L_TMP_A` with masked bit index
	/// in `L_TMP_B` (0..width*8-1). Updates CF in `L_EFLAGS`, leaves modified value in `L_TMP_R`.
	fn emit_bt_core(&mut self, bt_op: u8, width: u32) {
		let mask = (width * 8) - 1;
		self.w.lget(L_TMP_B);
		self.w.u32c(mask);
		self.w.u8(op::I32_AND);
		self.w.lset(L_TMP_B);
		// CF = (val >> bit) & 1
		self.w.lget(L_EFLAGS);
		self.w.u32c(!FLAG_CF);
		self.w.u8(op::I32_AND);
		self.w.lget(L_TMP_A);
		self.w.lget(L_TMP_B);
		self.w.u8(op::I32_SHR_U);
		self.w.u32c(1);
		self.w.u8(op::I32_AND);
		self.w.u8(op::I32_OR);
		self.w.lset(L_EFLAGS);
		match bt_op {
			5 => { // BTS
				self.w.lget(L_TMP_A);
				self.w.u32c(1);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_SHL);
				self.w.u8(op::I32_OR);
				self.w.lset(L_TMP_R);
			}
			6 => { // BTR
				self.w.lget(L_TMP_A);
				self.w.u32c(1);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_SHL);
				self.w.u32c(0xFFFF_FFFF);
				self.w.u8(op::I32_XOR);
				self.w.u8(op::I32_AND);
				self.w.lset(L_TMP_R);
			}
			7 => { // BTC
				self.w.lget(L_TMP_A);
				self.w.u32c(1);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_SHL);
				self.w.u8(op::I32_XOR);
				self.w.lset(L_TMP_R);
			}
			_ => { // BT
				self.w.lget(L_TMP_A);
				self.w.lset(L_TMP_R);
			}
		}
	}

	/// Emits 32-bit SHLD/SHRD with dst in `L_TMP_A`, src in `L_TMP_B`, raw count in `L_TMP_C`.
	/// Leaves result in `L_TMP_R` and updates SZP + CF.
	fn emit_shld_shrd_core(&mut self, is_right: bool) {
		self.w.lget(L_TMP_C);
		self.w.u32c(31);
		self.w.u8(op::I32_AND);
		self.w.ltee(L_TMP_C);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		if is_right {
			// combined = (src << 32) | dst; res = (combined >> count) as u32; cf = (combined >> (count - 1)) & 1
			self.w.lget(L_TMP_B);
			self.w.u8(op::I64_EXTEND_I32_U);
			self.w.u8(op::I64_CONST);
			self.w.sleb64(32);
			self.w.u8(op::I64_SHL);
			self.w.lget(L_TMP_A);
			self.w.u8(op::I64_EXTEND_I32_U);
			self.w.u8(op::I64_OR);
			self.w.ltee(L_I64_A);
			self.w.lget(L_TMP_C);
			self.w.u8(op::I64_EXTEND_I32_U);
			self.w.u8(op::I64_SHR_U);
			self.w.u8(op::I32_WRAP_I64);
			self.w.lset(L_TMP_R);
			self.w.lget(L_EFLAGS);
			self.w.u32c(!(FLAG_SZP | FLAG_CF | FLAG_OF));
			self.w.u8(op::I32_AND);
			self.emit_szp_or(4);
			self.w.u8(op::I32_OR);
			self.w.lget(L_I64_A);
			self.w.lget(L_TMP_C);
			self.w.i32c(1);
			self.w.u8(op::I32_SUB);
			self.w.u8(op::I64_EXTEND_I32_U);
			self.w.u8(op::I64_SHR_U);
			self.w.u8(op::I32_WRAP_I64);
			self.w.u32c(1);
			self.w.u8(op::I32_AND);
			self.w.u8(op::I32_OR);
			self.w.lset(L_EFLAGS);
		} else {
			// combined = (dst << 32) | src; res = (combined >> (32 - count)) as u32; cf = (combined >> (64 - count)) & 1
			self.w.lget(L_TMP_A);
			self.w.u8(op::I64_EXTEND_I32_U);
			self.w.u8(op::I64_CONST);
			self.w.sleb64(32);
			self.w.u8(op::I64_SHL);
			self.w.lget(L_TMP_B);
			self.w.u8(op::I64_EXTEND_I32_U);
			self.w.u8(op::I64_OR);
			self.w.ltee(L_I64_A);
			self.w.i32c(32);
			self.w.lget(L_TMP_C);
			self.w.u8(op::I32_SUB);
			self.w.u8(op::I64_EXTEND_I32_U);
			self.w.u8(op::I64_SHR_U);
			self.w.u8(op::I32_WRAP_I64);
			self.w.lset(L_TMP_R);
			self.w.lget(L_EFLAGS);
			self.w.u32c(!(FLAG_SZP | FLAG_CF | FLAG_OF));
			self.w.u8(op::I32_AND);
			self.emit_szp_or(4);
			self.w.u8(op::I32_OR);
			self.w.lget(L_I64_A);
			self.w.i32c(64);
			self.w.lget(L_TMP_C);
			self.w.u8(op::I32_SUB);
			self.w.u8(op::I64_EXTEND_I32_U);
			self.w.u8(op::I64_SHR_U);
			self.w.u8(op::I32_WRAP_I64);
			self.w.u32c(1);
			self.w.u8(op::I32_AND);
			self.w.u8(op::I32_OR);
			self.w.lset(L_EFLAGS);
		}
		// On count == 1, x86 sets OF = MSB(result) ^ MSB(original dst) for SHLD and SHRD.
		self.w.lget(L_TMP_C);
		self.w.u32c(1);
		self.w.u8(op::I32_EQ);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		self.w.lget(L_EFLAGS);
		self.w.lget(L_TMP_R);
		self.w.lget(L_TMP_A);
		self.w.u8(op::I32_XOR);
		self.w.u32c(31);
		self.w.u8(op::I32_SHR_U);
		self.w.u32c(11);
		self.w.u8(op::I32_SHL);
		self.w.u8(op::I32_OR);
		self.w.lset(L_EFLAGS);
		self.w.u8(op::END);
		self.w.u8(op::ELSE);
		self.w.lget(L_TMP_A);
		self.w.lset(L_TMP_R);
		self.w.u8(op::END);
	}

	/// Emits unsigned 64/32 DIV with divisor in `L_TMP_B`. Bails cleanly on div0 or overflow.
	fn emit_div32_core(&mut self, bail_eip: u32) {
		// Check divisor == 0
		self.w.lget(L_TMP_B);
		self.w.u8(op::I32_EQZ);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		self.emit_exit(bail_eip, EXIT_BAIL, 1);
		self.w.u8(op::END);
		// Check overflow: EDX >= divisor (exact condition for unsigned (EDX:EAX)/divisor > u32::MAX)
		self.w.lget(L_EDX);
		self.w.lget(L_TMP_B);
		self.w.u8(op::I32_GE_U);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		self.emit_exit(bail_eip, EXIT_BAIL, 1);
		self.w.u8(op::END);
		// num = (EDX << 32) | EAX
		self.w.lget(L_EDX);
		self.w.u8(op::I64_EXTEND_I32_U);
		self.w.u8(op::I64_CONST);
		self.w.sleb64(32);
		self.w.u8(op::I64_SHL);
		self.w.lget(L_EAX);
		self.w.u8(op::I64_EXTEND_I32_U);
		self.w.u8(op::I64_OR);
		self.w.lset(L_I64_A);
		self.w.lget(L_TMP_B);
		self.w.u8(op::I64_EXTEND_I32_U);
		self.w.lset(L_I64_B);
		// EAX = num / div, EDX = num % div
		self.w.lget(L_I64_A);
		self.w.lget(L_I64_B);
		self.w.u8(op::I64_DIV_U);
		self.w.u8(op::I32_WRAP_I64);
		self.w.lset(L_EAX);
		self.w.lget(L_I64_A);
		self.w.lget(L_I64_B);
		self.w.u8(op::I64_REM_U);
		self.w.u8(op::I32_WRAP_I64);
		self.w.lset(L_EDX);
	}

	fn emit_mul32_core(&mut self, signed: bool) {
		self.w.lget(L_EAX);
		self.w.u8(if signed { op::I64_EXTEND_I32_S } else { op::I64_EXTEND_I32_U });
		self.w.lget(L_TMP_B);
		self.w.u8(if signed { op::I64_EXTEND_I32_S } else { op::I64_EXTEND_I32_U });
		self.w.u8(op::I64_MUL);
		self.w.ltee(L_I64_A);
		self.w.u8(op::I32_WRAP_I64);
		self.w.lset(L_EAX);
		self.w.lget(L_I64_A);
		self.w.u8(op::I64_CONST);
		self.w.sleb64(32);
		self.w.u8(op::I64_SHR_U);
		self.w.u8(op::I32_WRAP_I64);
		self.w.lset(L_EDX);
		// CF=OF=1 when high half differs from zero (unsigned) or sign-ext of low half (signed)
		self.w.lget(L_EFLAGS);
		self.w.u32c(!(FLAG_CF | FLAG_OF));
		self.w.u8(op::I32_AND);
		self.w.lget(L_EDX);
		if signed {
			self.w.lget(L_EAX);
			self.w.u32c(31);
			self.w.u8(op::I32_SHR_S);
			self.w.u8(op::I32_NE);
		} else {
			self.w.u32c(0);
			self.w.u8(op::I32_NE);
		}
		self.w.u8(op::IF);
		self.w.u8(op::TYPE_I32);
		self.w.u32c(FLAG_CF | FLAG_OF);
		self.w.u8(op::ELSE);
		self.w.u32c(0);
		self.w.u8(op::END);
		self.w.u8(op::I32_OR);
		self.w.lset(L_EFLAGS);
	}

	/// Emits signed 32x32->32 IMUL with `src_local` and `L_TMP_B`, updating CF=OF per Intel SDM.
	fn emit_imul32_core(&mut self, src_local: u32, dst_local: u32) {
		self.w.lget(src_local);
		self.w.u8(op::I64_EXTEND_I32_S);
		self.w.lget(L_TMP_B);
		self.w.u8(op::I64_EXTEND_I32_S);
		self.w.u8(op::I64_MUL);
		self.w.ltee(L_I64_A);
		self.w.u8(op::I32_WRAP_I64);
		self.w.lset(dst_local);
		self.w.lget(L_EFLAGS);
		self.w.u32c(!(FLAG_CF | FLAG_OF));
		self.w.u8(op::I32_AND);
		self.w.lget(L_I64_A);
		self.w.u8(op::I64_CONST);
		self.w.sleb64(32);
		self.w.u8(op::I64_SHR_U);
		self.w.u8(op::I32_WRAP_I64);
		self.w.lget(dst_local);
		self.w.u32c(31);
		self.w.u8(op::I32_SHR_S);
		self.w.u8(op::I32_NE);
		self.w.u8(op::IF);
		self.w.u8(op::TYPE_I32);
		self.w.u32c(FLAG_CF | FLAG_OF);
		self.w.u8(op::ELSE);
		self.w.u32c(0);
		self.w.u8(op::END);
		self.w.u8(op::I32_OR);
		self.w.lset(L_EFLAGS);
	}

	fn emit_idiv32_core(&mut self, bail_eip: u32) {
		// Bail on divisor == 0 or extreme signed cases (divisor == -1) so overflow raises #DE cleanly.
		self.w.lget(L_TMP_B);
		self.w.u8(op::I32_EQZ);
		self.w.lget(L_TMP_B);
		self.w.i32c(-1);
		self.w.u8(op::I32_EQ);
		self.w.u8(op::I32_OR);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		self.emit_exit(bail_eip, EXIT_BAIL, 1);
		self.w.u8(op::END);
		// num = (EDX << 32) | (EAX as u32)
		self.w.lget(L_EDX);
		self.w.u8(op::I64_EXTEND_I32_U);
		self.w.u8(op::I64_CONST);
		self.w.sleb64(32);
		self.w.u8(op::I64_SHL);
		self.w.lget(L_EAX);
		self.w.u8(op::I64_EXTEND_I32_U);
		self.w.u8(op::I64_OR);
		self.w.lset(L_I64_A);
		self.w.lget(L_TMP_B);
		self.w.u8(op::I64_EXTEND_I32_S);
		self.w.lset(L_I64_B);
		// q = num / div (i64); bail if outside [i32::MIN, i32::MAX]
		self.w.lget(L_I64_A);
		self.w.lget(L_I64_B);
		self.w.u8(op::I64_DIV_S);
		self.w.ltee(L_I64_B);
		self.w.u8(op::I64_CONST);
		self.w.sleb64(i32::MIN as i64);
		self.w.u8(op::I64_LT_S);
		self.w.lget(L_I64_B);
		self.w.u8(op::I64_CONST);
		self.w.sleb64(i32::MAX as i64);
		self.w.u8(op::I64_GT_S);
		self.w.u8(op::I32_OR);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		self.emit_exit(bail_eip, EXIT_BAIL, 1);
		self.w.u8(op::END);
		self.w.lget(L_I64_B);
		self.w.u8(op::I32_WRAP_I64);
		self.w.lset(L_EAX);
		self.w.lget(L_I64_A);
		self.w.lget(L_TMP_B);
		self.w.u8(op::I64_EXTEND_I32_S);
		self.w.u8(op::I64_REM_S);
		self.w.u8(op::I32_WRAP_I64);
		self.w.lset(L_EDX);
	}

	fn emit_bitscan32(&mut self, is_bsr: bool, dst: u8) {
		self.w.lget(L_TMP_B);
		self.w.u8(op::I32_EQZ);
		self.w.u8(op::IF);
		self.w.u8(op::VOID);
		// src == 0: set ZF=1, leave dst unchanged
		self.w.lget(L_EFLAGS);
		self.w.u32c(FLAG_ZF);
		self.w.u8(op::I32_OR);
		self.w.lset(L_EFLAGS);
		self.w.u8(op::ELSE);
		self.w.lget(L_EFLAGS);
		self.w.u32c(!FLAG_ZF);
		self.w.u8(op::I32_AND);
		self.w.lset(L_EFLAGS);
		if is_bsr {
			self.w.u32c(31);
			self.w.lget(L_TMP_B);
			self.w.u8(op::I32_CLZ);
			self.w.u8(op::I32_SUB);
		} else {
			self.w.lget(L_TMP_B);
			self.w.u8(op::I32_CTZ);
		}
		self.w.lset(WasmBuf::reg_local(dst));
		self.w.u8(op::END);
	}
}

#[inline]
fn width_mask(w: u32) -> u32 {
	match w {
		1 => 0xFF,
		2 => 0xFFFF,
		_ => 0xFFFF_FFFF,
	}
}

// ================================================================================================
// x86 Decoding Helpers (Minimal Zero-Alloc Decoder for Phase-1 Hot Subset)
// ================================================================================================

#[derive(Clone, Copy)]
struct ModRm {
	#[allow(dead_code)]
	mod_bits: u8,
	reg: u8,
	rm: u8,
	is_mem: bool,
	has_sib: bool,
	sib_scale: u8,
	sib_index: u8,
	sib_base: u8,
	disp: u32,
	disp_only: bool,
}

fn default_seg_for_modrm32(m: &ModRm) -> u8 {
	if m.has_sib {
		if m.sib_base == 4 || m.sib_base == 5 { 2 } else { 3 }
	} else if !m.disp_only && m.rm == 5 {
		2
	} else {
		3
	}
}

struct Reader<'a> {
	ram: &'a Ram,
	cr3: u32,
	cur: u32,
	paging: bool,
	pae: bool,
	is32: bool,
	pm16: bool,
	a20: bool,
	cs_base: u32,
	cs_limit: u32,
	user: bool,
	touched: &'a mut Vec<u32>,
	touched_bytes: &'a mut Vec<(u32, u16, u8)>,
	touched_va_pages: &'a mut Vec<(u32, u32)>,
}

impl<'a> Reader<'a> {
	fn u8(&mut self) -> Option<u8> {
		if self.pm16 && (self.cur & 0xFFFF) > self.cs_limit {
			return None;
		}
		let lin = linear_code_addr(self.cs_base, self.cur, self.is32, self.pm16, self.paging, self.a20);
		let b = fetch_byte(self.ram, self.cr3, lin, self.paging, self.pae, self.user, self.touched, self.touched_bytes, self.touched_va_pages)?;
		self.cur = if self.is32 { self.cur.wrapping_add(1) } else { (self.cur.wrapping_add(1)) & 0xFFFF };
		Some(b)
	}
	fn i8(&mut self) -> Option<i8> {
		Some(self.u8()? as i8)
	}
	fn u16(&mut self) -> Option<u16> {
		let lo = self.u8()? as u16;
		let hi = self.u8()? as u16;
		Some(lo | (hi << 8))
	}
	fn i16(&mut self) -> Option<i16> {
		Some(self.u16()? as i16)
	}
	fn u32(&mut self) -> Option<u32> {
		let b0 = self.u8()? as u32;
		let b1 = self.u8()? as u32;
		let b2 = self.u8()? as u32;
		let b3 = self.u8()? as u32;
		Some(b0 | (b1 << 8) | (b2 << 16) | (b3 << 24))
	}
	fn i32(&mut self) -> Option<i32> {
		Some(self.u32()? as i32)
	}
	fn modrm(&mut self) -> Option<ModRm> {
		let byte = self.u8()?;
		let mod_bits = byte >> 6;
		let reg = (byte >> 3) & 7;
		let rm = byte & 7;
		if mod_bits == 3 {
			return Some(ModRm { mod_bits, reg, rm, is_mem: false, has_sib: false, sib_scale: 0, sib_index: 4, sib_base: 0, disp: 0, disp_only: false });
		}
		if !self.is32 {
			let disp_only = mod_bits == 0 && rm == 6;
			let disp = if disp_only || mod_bits == 2 {
				self.u16()? as u32
			} else if mod_bits == 1 {
				self.i8()? as i32 as u32
			} else {
				0
			};
			return Some(ModRm { mod_bits, reg, rm, is_mem: true, has_sib: false, sib_scale: 0, sib_index: 4, sib_base: 0, disp, disp_only });
		}
		let mut has_sib = false;
		let mut sib_scale = 0;
		let mut sib_index = 4;
		let mut sib_base = 0;
		let mut disp_only = false;
		if rm == 4 {
			has_sib = true;
			let sib = self.u8()?;
			sib_scale = sib >> 6;
			sib_index = (sib >> 3) & 7;
			let base = sib & 7;
			if base == 5 && mod_bits == 0 {
				sib_base = 0xFF;
				let disp = self.u32()?;
				return Some(ModRm { mod_bits, reg, rm, is_mem: true, has_sib, sib_scale, sib_index, sib_base, disp, disp_only: false });
			}
			sib_base = base;
		} else if rm == 5 && mod_bits == 0 {
			disp_only = true;
			let disp = self.u32()?;
			return Some(ModRm { mod_bits, reg, rm, is_mem: true, has_sib, sib_scale, sib_index, sib_base, disp, disp_only });
		}
		let disp = match mod_bits {
			1 => self.i8()? as i32 as u32,
			2 => self.u32()?,
			_ => 0,
		};
		Some(ModRm { mod_bits, reg, rm, is_mem: true, has_sib, sib_scale, sib_index, sib_base, disp, disp_only })
	}
}

// ================================================================================================
// Block Discovery + Pre-Decoded IR
// ================================================================================================

enum Instr {
	Nop,
	Fwait,
	MovRR { dst: u8, src: u8, w: u32 },
	MovRI { dst: u8, imm: u32, w: u32 },
	MovRM { dst: u8, m: ModRm, seg: Option<u8>, w: u32 },
	MovMR { src: u8, m: ModRm, seg: Option<u8>, w: u32 },
	MovMI { m: ModRm, seg: Option<u8>, imm: u32, w: u32 },
	MovRAbs { dst: u8, addr: u32, seg: Option<u8>, w: u32 },
	MovAbsR { src: u8, addr: u32, seg: Option<u8>, w: u32 },
	LoadSegPtr16 { dst: u8, seg_idx: u8, m: ModRm, seg: Option<u8> },
	MovFromSreg { dst: u8, seg_idx: u8, w: u32 },
	Lea { dst: u8, m: ModRm },
	AluRR { op: u8, dst: u8, src: u8, w: u32 },
	AluRI { op: u8, dst: u8, imm: u32, w: u32 },
	AluRM { op: u8, dst: u8, m: ModRm, seg: Option<u8>, w: u32 },
	AluMR { op: u8, m: ModRm, seg: Option<u8>, src: u8, w: u32 },
	AluMI { op: u8, m: ModRm, seg: Option<u8>, imm: u32, w: u32 },
	TestRR { dst: u8, src: u8, w: u32 },
	TestRI { dst: u8, imm: u32, w: u32 },
	TestRM { dst: u8, m: ModRm, seg: Option<u8>, w: u32 },
	TestMI { m: ModRm, seg: Option<u8>, imm: u32, w: u32 },
	IncDecR { is_inc: bool, dst: u8, w: u32 },
	IncDecM { is_inc: bool, m: ModRm, seg: Option<u8>, w: u32 },
	NegNotR { is_neg: bool, dst: u8, w: u32 },
	NegNotM { is_neg: bool, m: ModRm, seg: Option<u8>, w: u32 },
	ShiftRI { sh: u8, dst: u8, imm: u8, w: u32 },
	ShiftRC { sh: u8, dst: u8, w: u32 },
	ShiftMI { sh: u8, m: ModRm, seg: Option<u8>, imm: u8, w: u32 },
	ShiftMC { sh: u8, m: ModRm, seg: Option<u8>, w: u32 },
	ShldShrdRI { is_right: bool, dst: u8, src: u8, imm: u8 },
	ShldShrdRC { is_right: bool, dst: u8, src: u8 },
	BtRI { op: u8, dst: u8, imm: u8, w: u32 },
	BtRR { op: u8, dst: u8, bit_reg: u8, w: u32 },
	BtMI { op: u8, m: ModRm, seg: Option<u8>, imm: u8, w: u32 },
	BtMR { op: u8, m: ModRm, seg: Option<u8>, bit_reg: u8 },
	BswapR { dst: u8 },
	ImulRR { dst: u8, src: u8 },
	ImulRM { dst: u8, m: ModRm, seg: Option<u8> },
	ImulRRI { dst: u8, src: u8, imm: u32 },
	ImulRMI { dst: u8, m: ModRm, seg: Option<u8>, imm: u32 },
	DivR { src: u8 },
	DivM { m: ModRm, seg: Option<u8> },
	MulR { src: u8, signed: bool },
	MulM { m: ModRm, seg: Option<u8>, signed: bool },
	IdivR { src: u8 },
	IdivM { m: ModRm, seg: Option<u8> },
	BitScanR { is_bsr: bool, dst: u8, src: u8 },
	BitScanM { is_bsr: bool, dst: u8, m: ModRm, seg: Option<u8> },
	Cwde { w: u32 },
	Cwd,
	Sahf,
	Lahf,
	Xlat { seg: Option<u8> },
	Scas { w: u32, rep: bool, repne: bool },
	Cmps { w: u32, rep: bool, repne: bool },
	InImm { port: u32, w: u32 },
	OutImm { port: u32, w: u32, next_eip: u32 },
	InDx { w: u32, next_eip: u32 },
	OutDx { w: u32, next_eip: u32 },
	XchgRR { a: u8, b: u8, w: u32 },
	XchgMR { m: ModRm, seg: Option<u8>, reg: u8, w: u32 },
	XaddRR { dst: u8, src: u8, w: u32 },
	XaddMR { m: ModRm, seg: Option<u8>, src: u8, w: u32 },
	CmpxchgRR { dst: u8, src: u8, w: u32 },
	CmpxchgMR { m: ModRm, seg: Option<u8>, src: u8, w: u32 },
	Cmpxchg8bM { m: ModRm, seg: Option<u8> },
	PushR { src: u8, w: u32 },
	PushI { imm: u32, w: u32 },
	PushM { m: ModRm, seg: Option<u8>, w: u32 },
	PopR { dst: u8, w: u32 },
	PopM { m: ModRm, seg: Option<u8>, w: u32 },
	PushFsGs { is_gs: bool, w: u32 },
	PushSeg { sreg: u8, w: u32 },
	PopSeg { sreg: u8, w: u32 },
	MovToSeg { sreg: u8, src: u8 },
	Leave { w: u32 },
	SetccR { cc: u8, dst: u8 },
	SetccM { cc: u8, m: ModRm, seg: Option<u8> },
	CmovccRR { cc: u8, dst: u8, src: u8 },
	CmovccRM { cc: u8, dst: u8, m: ModRm, seg: Option<u8> },
	MovzxRR { dst: u8, src: u8, sw: u32, dw: u32 },
	MovzxRM { dst: u8, m: ModRm, seg: Option<u8>, sw: u32, dw: u32 },
	MovsxRR { dst: u8, src: u8, sw: u32, dw: u32 },
	MovsxRM { dst: u8, m: ModRm, seg: Option<u8>, sw: u32, dw: u32 },
	Clc,
	Stc,
	Cmc,
	Cld,
	Std,
	Cli,
	Sti,
	PushCs,
	Pushfd,
	Popfd { w: u32, allow_if: bool, next_eip: u32 },
	Pushad,
	Popad,
	Cdq,
	RepStos { w: u32, rep: bool },
	RepMovs { w: u32, rep: bool },
	Lods { w: u32 },
	XmmXorRR { dst: u8, src: u8 },
	XmmMovRR { dst: u8, src: u8 },
	XmmLoadM { dst: u8, m: ModRm, seg: Option<u8>, aligned: bool },
	XmmStoreM { src: u8, m: ModRm, seg: Option<u8>, aligned: bool },
	// Minimal MMX subset for XP uxtheme.dll Start-menu shadow blend (0x77446887..0x77446949)
	MmxPxor { dst: u8, src: u8, mem: Option<(ModRm, Option<u8>)> },
	MmxMovdLoad { dst: u8, m: ModRm, seg: Option<u8> },
	MmxMovdStore { src: u8, m: ModRm, seg: Option<u8> },
	MmxMovqLoad { dst: u8, src: u8, mem: Option<(ModRm, Option<u8>)> },
	MmxMovqStore { src: u8, dst: u8, mem: Option<(ModRm, Option<u8>)> },
	MmxPunpcklbw { dst: u8, src: u8, mem: Option<(ModRm, Option<u8>)> },
	MmxPmullw { dst: u8, src: u8, mem: Option<(ModRm, Option<u8>)> },
	MmxPaddusw { dst: u8, src: u8, mem: Option<(ModRm, Option<u8>)> },
	MmxPsrlwI { dst: u8, imm: u8 },
	MmxPackuswb { dst: u8, src: u8, mem: Option<(ModRm, Option<u8>)> },
	// Additional MMX opcodes for XP win32k.sys alpha-blend loop (0xbf8b9d4a..0xbf8b9da5)
	MmxPunpcklwd { dst: u8, src: u8, mem: Option<(ModRm, Option<u8>)> },
	MmxPunpckhwd { dst: u8, src: u8, mem: Option<(ModRm, Option<u8>)> },
	MmxPunpckldq { dst: u8, src: u8, mem: Option<(ModRm, Option<u8>)> },
	MmxPunpckhbw { dst: u8, src: u8, mem: Option<(ModRm, Option<u8>)> },
	MmxPaddusb { dst: u8, src: u8, mem: Option<(ModRm, Option<u8>)> },
	MmxEmms,
	MovFromCr0 { dst: u8 },
	MovToCr0 { src: u8 },
	MovFromCr2 { dst: u8 },
	MovFromCr3 { dst: u8 },
	MovToCr3 { src: u8, next_eip: u32 },
	// Block terminators
	JmpRel { target: u32 },
	JccRel { cc: u8, target: u32, fallthrough: u32 },
	LoopRel { kind: u8, target: u32, fallthrough: u32 }, // 0=LOOP, 1=LOOPZ, 2=LOOPNZ
	Jecxz { target: u32, fallthrough: u32 },
	CallRel { target: u32, ret_eip: u32, w: u32 },
	Ret { imm: u16, w: u32 },
	RetFar { imm: u16 },
	Iretd,
	JmpIndR { reg: u8 },
	JmpIndM { m: ModRm, seg: Option<u8> },
	CallIndR { reg: u8, ret_eip: u32 },
	CallIndM { m: ModRm, seg: Option<u8>, ret_eip: u32 },
	Bail { eip: u32 },
}

struct DecodedInstr {
	eip: u32,
	instr: Instr,
}

struct Block {
	entry: u32,
	insns: Vec<DecodedInstr>,
}

fn decode_block(
	ram: &Ram,
	cr3: u32,
	entry: u32,
	paging: bool,
	pae: bool,
	is32: bool,
	pm16: bool,
	a20: bool,
	cs_base: u32,
	cs_limit: u32,
	user: bool,
	priv0: bool,
	sse_ok: bool,
	iopl_ok: bool,
	v86: bool,
	touched: &mut Vec<u32>,
	touched_bytes: &mut Vec<(u32, u16, u8)>,
	touched_va_pages: &mut Vec<(u32, u32)>,
) -> Block {
	let mut insns = Vec::with_capacity(16);
	let mut r = Reader { ram, cr3, cur: entry, paging, pae, is32, pm16, a20, cs_base, cs_limit, user, touched, touched_bytes, touched_va_pages };
	let start = entry;
	let mut terminated = false;

	while insns.len() < MAX_BLOCK_INSNS {
		let cur_eip = r.cur;
		let dist = if is32 { cur_eip.wrapping_sub(start) } else { cur_eip.wrapping_sub(start) & 0xFFFF };
		if dist as usize >= MAX_BLOCK_BYTES {
			insns.push(DecodedInstr { eip: cur_eip, instr: Instr::JmpRel { target: cur_eip } });
			terminated = true;
			break;
		}

		// Prefixes
		let mut op66 = false;
		let mut rep = false;
		let mut repne = false;
		let mut has_lock = false;
		let mut seg: Option<u8> = None;
		let mut bad_prefix = false;
		let mut opcode = loop {
			let Some(b) = r.u8() else {
				insns.push(DecodedInstr { eip: cur_eip, instr: Instr::Bail { eip: cur_eip } });
				return Block { entry, insns };
			};
			match b {
				0x66 => op66 = true,
				0xF3 => rep = true,
				0xF2 => repne = true,
				0xF0 => has_lock = true,
				0x26 => seg = Some(0), // ES
				0x2E => seg = Some(1), // CS
				0x36 => seg = Some(2), // SS
				0x3E => seg = Some(3), // DS
				0x64 => seg = Some(4), // FS
				0x65 => seg = Some(5), // GS
				0x67 => { bad_prefix = true; break b; }
				_ => break b,
			}
		};
		if bad_prefix || (repne && !matches!(opcode, 0xA6 | 0xA7 | 0xAE | 0xAF)) {
			insns.push(DecodedInstr { eip: cur_eip, instr: Instr::Bail { eip: cur_eip } });
			terminated = true;
			break;
		}

		let w_full: u32 = if is32 {
			if op66 { 2 } else { 4 }
		} else if op66 {
			4
		} else {
			2
		};

		// Two-byte 0x0F opcodes
		let decoded: Option<Instr> = (|| {
			if opcode == 0x0F {
			let op2 = r.u8()?;
			match op2 {
				// CPL0 mov r32, cr0/cr3 and mov cr0/cr3, r32 (same-value CR0 NOP; same-CR3 TLB flush; changes bail).
				0x20 if is32 && priv0 && !rep && !repne && w_full == 4 => {
					let m = r.modrm()?;
					if !m.is_mem && m.reg == 0 {
						Some(Instr::MovFromCr0 { dst: m.rm })
					} else if !m.is_mem && m.reg == 2 {
						Some(Instr::MovFromCr2 { dst: m.rm })
					} else if !m.is_mem && m.reg == 3 {
						Some(Instr::MovFromCr3 { dst: m.rm })
					} else { None }
				}
				0x22 if is32 && priv0 && !rep && !repne && w_full == 4 => {
					let m = r.modrm()?;
					if !m.is_mem && m.reg == 0 {
						Some(Instr::MovToCr0 { src: m.rm })
					} else if !m.is_mem && m.reg == 3 {
						Some(Instr::MovToCr3 { src: m.rm, next_eip: r.cur })
					} else { None }
				}
				0x1F => {
					// Multi-byte NOP
					let _ = r.modrm()?;
					Some(Instr::Nop)
				}
				// SSE prefetch* (NOP in single-threaded WASM)
				0x18 if !rep && !repne => {
					let m = r.modrm()?;
					if m.is_mem && m.reg <= 3 { Some(Instr::Nop) } else { None }
				}
				0xAE if !rep && !repne => {
					// LFENCE/MFENCE/SFENCE are NOPs in single-threaded WASM execution.
					let m = r.modrm()?;
					if !m.is_mem && matches!(m.reg, 5 | 6 | 7) {
						Some(Instr::Nop)
					} else {
						None
					}
				}
				// SSE xorps/xorpd xmm, xmm (hot in XP ntoskrnl!KiXMMIZeroPagesNoSave)
				0x57 if is32 && sse_ok && !rep && !repne => {
					let m = r.modrm()?;
					if !m.is_mem { Some(Instr::XmmXorRR { dst: m.reg, src: m.rm }) } else { None }
				}
				// SSE movups/movaps load
				0x10 | 0x28 if is32 && sse_ok && !rep && !repne => {
					let m = r.modrm()?;
					if m.is_mem {
						Some(Instr::XmmLoadM { dst: m.reg, m, seg, aligned: op2 == 0x28 })
					} else {
						Some(Instr::XmmMovRR { dst: m.reg, src: m.rm })
					}
				}
				// SSE movups/movaps/movntps store (hot in XP ntoskrnl!KiXMMIZeroPagesNoSave)
				0x11 | 0x29 | 0x2B if is32 && sse_ok && !rep && !repne => {
					let m = r.modrm()?;
					if m.is_mem {
						Some(Instr::XmmStoreM { src: m.reg, m, seg, aligned: op2 != 0x11 })
					} else if op2 != 0x2B {
						Some(Instr::XmmMovRR { dst: m.rm, src: m.reg })
					} else {
						None
					}
				}
				// Minimal MMX subset (no 0x66/0xF2/0xF3 prefix so SSE2 encodings never collide)
				0x60 if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxPunpcklbw { dst: m.reg, src: m.rm, mem: if m.is_mem { Some((m, seg)) } else { None } })
				}
				0x61 if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxPunpcklwd { dst: m.reg, src: m.rm, mem: if m.is_mem { Some((m, seg)) } else { None } })
				}
				0x62 if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxPunpckldq { dst: m.reg, src: m.rm, mem: if m.is_mem { Some((m, seg)) } else { None } })
				}
				0x68 if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxPunpckhbw { dst: m.reg, src: m.rm, mem: if m.is_mem { Some((m, seg)) } else { None } })
				}
				0x69 if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxPunpckhwd { dst: m.reg, src: m.rm, mem: if m.is_mem { Some((m, seg)) } else { None } })
				}
				0x67 if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxPackuswb { dst: m.reg, src: m.rm, mem: if m.is_mem { Some((m, seg)) } else { None } })
				}
				0x6E if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxMovdLoad { dst: m.reg, m, seg })
				}
				0x6F if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxMovqLoad { dst: m.reg, src: m.rm, mem: if m.is_mem { Some((m, seg)) } else { None } })
				}
				0x71 if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					if !m.is_mem && m.reg == 2 {
						let imm = r.u8()?;
						Some(Instr::MmxPsrlwI { dst: m.rm, imm })
					} else {
						None
					}
				}
				0x77 if is32 && !op66 && !rep && !repne => Some(Instr::MmxEmms),
				0x7E if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxMovdStore { src: m.reg, m, seg })
				}
				0x7F if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxMovqStore { src: m.reg, dst: m.rm, mem: if m.is_mem { Some((m, seg)) } else { None } })
				}
				0xD5 if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxPmullw { dst: m.reg, src: m.rm, mem: if m.is_mem { Some((m, seg)) } else { None } })
				}
				0xDC if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxPaddusb { dst: m.reg, src: m.rm, mem: if m.is_mem { Some((m, seg)) } else { None } })
				}
				0xDD if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxPaddusw { dst: m.reg, src: m.rm, mem: if m.is_mem { Some((m, seg)) } else { None } })
				}
				0xEF if is32 && !op66 && !rep && !repne => {
					let m = r.modrm()?;
					Some(Instr::MmxPxor { dst: m.reg, src: m.rm, mem: if m.is_mem { Some((m, seg)) } else { None } })
				}
				0x80..=0x8F if !rep => {
					let rel = if w_full == 4 { r.i32()? } else { r.i16()? as i32 };
					let ft = r.cur;
					let target = if is32 && w_full == 4 { ft.wrapping_add(rel as u32) } else { ft.wrapping_add(rel as u32) & 0xFFFF };
					Some(Instr::JccRel { cc: op2 & 0xF, target, fallthrough: ft })
				}
				0x40..=0x4F if w_full == 4 => {
					let m = r.modrm()?;
					if !m.is_mem {
						Some(Instr::CmovccRR { cc: op2 & 0xF, dst: m.reg, src: m.rm })
					} else {
						Some(Instr::CmovccRM { cc: op2 & 0xF, dst: m.reg, m, seg })
					}
				}
				0x90..=0x9F => {
					let m = r.modrm()?;
					if !m.is_mem {
						Some(Instr::SetccR { cc: op2 & 0xF, dst: m.rm })
					} else {
						Some(Instr::SetccM { cc: op2 & 0xF, m, seg })
					}
				}
				0xA0 | 0xA8 => Some(Instr::PushFsGs { is_gs: op2 == 0xA8, w: w_full }),
				0xA1 | 0xA9 => Some(Instr::PopSeg { sreg: if op2 == 0xA9 { 5 } else { 4 }, w: w_full }),
				0xA3 | 0xAB | 0xB3 | 0xBB if w_full == 4 => {
					let bt_op = match op2 { 0xA3 => 4, 0xAB => 5, 0xB3 => 6, _ => 7 };
					let m = r.modrm()?;
					if !m.is_mem {
						Some(Instr::BtRR { op: bt_op, dst: m.rm, bit_reg: m.reg, w: w_full })
					} else {
						Some(Instr::BtMR { op: bt_op, m, seg, bit_reg: m.reg })
					}
				}
				0xA4 | 0xA5 | 0xAC | 0xAD if w_full == 4 => {
					let is_right = op2 == 0xAC || op2 == 0xAD;
					let is_cl = op2 == 0xA5 || op2 == 0xAD;
					let m = r.modrm()?;
					if !m.is_mem {
						if is_cl {
							Some(Instr::ShldShrdRC { is_right, dst: m.rm, src: m.reg })
						} else {
							let imm = r.u8()?;
							Some(Instr::ShldShrdRI { is_right, dst: m.rm, src: m.reg, imm })
						}
					} else {
						None
					}
				}
				0xAF if w_full == 4 => {
					let m = r.modrm()?;
					if !m.is_mem {
						Some(Instr::ImulRR { dst: m.reg, src: m.rm })
					} else {
						Some(Instr::ImulRM { dst: m.reg, m, seg })
					}
				}
				0xB0 | 0xB1 => {
					let w = if op2 == 0xB0 { 1 } else { w_full };
					let m = r.modrm()?;
					if !m.is_mem {
						Some(Instr::CmpxchgRR { dst: m.rm, src: m.reg, w })
					} else {
						Some(Instr::CmpxchgMR { m, seg, src: m.reg, w })
					}
				}
				0xB6 | 0xB7 => {
					let sw = if op2 == 0xB6 { 1 } else { 2 };
					if sw == 2 && w_full == 2 {
						None
					} else {
						let m = r.modrm()?;
						if m.is_mem {
							Some(Instr::MovzxRM { dst: m.reg, m, seg, sw, dw: w_full })
						} else {
							Some(Instr::MovzxRR { dst: m.reg, src: m.rm, sw, dw: w_full })
						}
					}
				}
				0xBA => {
					let m = r.modrm()?;
					if m.reg >= 4 {
						let imm = r.u8()?;
						if !m.is_mem {
							Some(Instr::BtRI { op: m.reg, dst: m.rm, imm, w: w_full })
						} else {
							Some(Instr::BtMI { op: m.reg, m, seg, imm, w: w_full })
						}
					} else {
						None
					}
				}
				0xBE | 0xBF => {
					let sw = if op2 == 0xBE { 1 } else { 2 };
					if sw == 2 && w_full == 2 {
						None
					} else {
						let m = r.modrm()?;
						if m.is_mem {
							Some(Instr::MovsxRM { dst: m.reg, m, seg, sw, dw: w_full })
						} else {
							Some(Instr::MovsxRR { dst: m.reg, src: m.rm, sw, dw: w_full })
						}
					}
				}
				0xC0 | 0xC1 => {
					let w = if op2 == 0xC0 { 1 } else { w_full };
					let m = r.modrm()?;
					if !m.is_mem {
						Some(Instr::XaddRR { dst: m.rm, src: m.reg, w })
					} else {
						Some(Instr::XaddMR { m, seg, src: m.reg, w })
					}
				}
				0xC7 => {
					let m = r.modrm()?;
					if m.is_mem && m.reg == 1 {
						Some(Instr::Cmpxchg8bM { m, seg })
					} else {
						None
					}
				}
				0xC8..=0xCF if w_full == 4 => Some(Instr::BswapR { dst: op2 - 0xC8 }),
				0xBC | 0xBD if w_full == 4 && !rep && !repne => {
					let m = r.modrm()?;
					let is_bsr = op2 == 0xBD;
					if m.is_mem {
						Some(Instr::BitScanM { is_bsr, dst: m.reg, m, seg })
					} else {
						Some(Instr::BitScanR { is_bsr, dst: m.reg, src: m.rm })
					}
				}
				_ => None,
			}
		} else {
			match opcode {
				0x06 if seg.is_none() && !rep && !repne => Some(Instr::PushSeg { sreg: 0, w: w_full }),
				0x16 if !is32 && seg.is_none() && !rep && !repne => Some(Instr::PushSeg { sreg: 2, w: w_full }),
				0x1E if seg.is_none() && !rep && !repne => Some(Instr::PushSeg { sreg: 3, w: w_full }),
				0x07 if seg.is_none() && !rep && !repne => Some(Instr::PopSeg { sreg: 0, w: w_full }),
				0x1F if seg.is_none() && !rep && !repne => Some(Instr::PopSeg { sreg: 3, w: w_full }),
				0x8E => {
					let m = r.modrm()?;
					if !m.is_mem && matches!(m.reg, 0 | 3 | 4 | 5) {
						Some(Instr::MovToSeg { sreg: m.reg, src: m.rm })
					} else {
						None
					}
				}
				0x90 => Some(Instr::Nop),
				0x91..=0x97 => Some(Instr::XchgRR { a: 0, b: opcode - 0x90, w: w_full }),
				0x98 => Some(Instr::Cwde { w: w_full }),
				0x99 => Some(if w_full == 4 { Instr::Cdq } else { Instr::Cwd }),
				0x9E => Some(Instr::Sahf),
				0x9F => Some(Instr::Lahf),
				0xD7 if !rep && !repne => Some(Instr::Xlat { seg }),
				0xF5 => Some(Instr::Cmc),
				0xF8 => Some(Instr::Clc),
				0xF9 => Some(Instr::Stc),
				0xFC => Some(Instr::Cld),
				0xFD => Some(Instr::Std),
				0xFA if priv0 || iopl_ok => Some(Instr::Cli),
				0xFB if priv0 || iopl_ok => Some(Instr::Sti),
				0x9B if !rep && !repne => Some(Instr::Fwait),
				0x0E if is32 && w_full == 4 && seg.is_none() && !rep && !repne => Some(Instr::PushCs),
				0x0E if !is32 && seg.is_none() && !rep && !repne => Some(Instr::PushSeg { sreg: 1, w: w_full }),
				0x9C if (is32 && w_full == 4) || (!is32 && w_full == 2 && (!v86 || iopl_ok)) => Some(Instr::Pushfd),
				// CPL <= IOPL (not only CPL 0) may modify IF in POPFW/POPFD, matching CLI/STI and sync_out.
				// In 16-bit mode, POPF traps #GP(0) in V86 when IOPL < 3 and bails on TF/IOPL/NT changes.
				0x9D if (is32 && (w_full == 2 || w_full == 4)) || (!is32 && w_full == 2 && (!v86 || iopl_ok)) => Some(Instr::Popfd { w: w_full, allow_if: priv0 || iopl_ok, next_eip: r.cur }),
				0x60 if is32 && w_full == 4 => Some(Instr::Pushad),
				0x61 if is32 && w_full == 4 => Some(Instr::Popad),
				0xA4 | 0xA5 if seg.is_none() => Some(Instr::RepMovs { w: if opcode == 0xA4 { 1 } else { w_full }, rep }),
				0xA6 | 0xA7 if seg.is_none() => Some(Instr::Cmps { w: if opcode == 0xA6 { 1 } else { w_full }, rep, repne }),
				0xAA | 0xAB if seg.is_none() => Some(Instr::RepStos { w: if opcode == 0xAA { 1 } else { w_full }, rep }),
				0xAC | 0xAD if seg.is_none() && !rep => Some(Instr::Lods { w: if opcode == 0xAC { 1 } else { w_full } }),
				0xAE | 0xAF if seg.is_none() => Some(Instr::Scas { w: if opcode == 0xAE { 1 } else { w_full }, rep, repne }),
				0xE4 | 0xE5 if (priv0 || iopl_ok) && !rep && !repne => {
					let port = r.u8()? as u32;
					let w = if opcode == 0xE4 { 1 } else { w_full };
					// Keep i8042 data (0x60), PIT2 warp port (0x61), and multi-byte 0x64 on vibe-cpu.
					if !(w == 1 && port == 0x64) && (port..port + w).any(|p| matches!(p, 0x60 | 0x61 | 0x64)) {
						None
					} else {
						Some(Instr::InImm { port, w })
					}
				}
				0xE6 | 0xE7 if (priv0 || iopl_ok) && !rep && !repne => {
					let port = r.u8()? as u32;
					let w = if opcode == 0xE6 { 1 } else { w_full };
					// Single-byte PIC writes (EOI 0x20/0xA0 and IMR 0x21/0xA1) dispatch through
					// vibe_jit_io_out so EOI/IMR masking stays in JIT; keep ICW/multi-byte/i8042 gated.
					let single_pic = w == 1 && matches!(port, 0x20 | 0x21 | 0xA0 | 0xA1);
					if !single_pic && (port..port + w).any(|p| matches!(p, 0x20 | 0x21 | 0xA0 | 0xA1 | 0x60 | 0x64)) {
						None
					} else {
						Some(Instr::OutImm { port, w, next_eip: r.cur })
					}
				}
				0xEC | 0xED if priv0 || iopl_ok => Some(Instr::InDx { w: if opcode == 0xEC { 1 } else { w_full }, next_eip: r.cur }),
				0xEE | 0xEF if priv0 || iopl_ok => Some(Instr::OutDx { w: if opcode == 0xEE { 1 } else { w_full }, next_eip: r.cur }),
				// ALU r/m, r and r, r/m
				0x00..=0x3D if (opcode & 7) <= 5 => {
					let alu = (opcode >> 3) & 7;
					let sub = opcode & 7;
					let w = if sub & 1 == 0 { 1 } else { w_full };
					match sub {
						0 | 1 => {
							let m = r.modrm()?;
							if m.is_mem {
								Some(Instr::AluMR { op: alu, m, seg, src: m.reg, w })
							} else {
								Some(Instr::AluRR { op: alu, dst: m.rm, src: m.reg, w })
							}
						}
						2 | 3 => {
							let m = r.modrm()?;
							if m.is_mem {
								Some(Instr::AluRM { op: alu, dst: m.reg, m, seg, w })
							} else {
								Some(Instr::AluRR { op: alu, dst: m.reg, src: m.rm, w })
							}
						}
						_ => {
							let imm = if w == 1 { r.u8()? as u32 } else if w == 2 { r.u16()? as u32 } else { r.u32()? };
							Some(Instr::AluRI { op: alu, dst: 0, imm, w })
						}
					}
				}
				0x80 | 0x81 | 0x83 => {
					let w = if opcode == 0x80 { 1 } else { w_full };
					let m = r.modrm()?;
					let imm = if opcode == 0x83 {
						r.i8()? as i32 as u32
					} else if w == 1 {
						r.u8()? as u32
					} else if w == 2 {
						r.u16()? as u32
					} else {
						r.u32()?
					};
					if m.is_mem {
						Some(Instr::AluMI { op: m.reg, m, seg, imm, w })
					} else {
						Some(Instr::AluRI { op: m.reg, dst: m.rm, imm, w })
					}
				}
				// TEST
				0x84 | 0x85 => {
					let w = if opcode == 0x84 { 1 } else { w_full };
					let m = r.modrm()?;
					if m.is_mem {
						Some(Instr::TestRM { dst: m.reg, m, seg, w })
					} else {
						Some(Instr::TestRR { dst: m.rm, src: m.reg, w })
					}
				}
				0xA8 | 0xA9 => {
					let w = if opcode == 0xA8 { 1 } else { w_full };
					let imm = if w == 1 { r.u8()? as u32 } else if w == 2 { r.u16()? as u32 } else { r.u32()? };
					Some(Instr::TestRI { dst: 0, imm, w })
				}
				0x86 | 0x87 => {
					let w = if opcode == 0x86 { 1 } else { w_full };
					let m = r.modrm()?;
					if !m.is_mem {
						Some(Instr::XchgRR { a: m.rm, b: m.reg, w })
					} else {
						Some(Instr::XchgMR { m, seg, reg: m.reg, w })
					}
				}
				// MOV
				0x88 | 0x89 => {
					let w = if opcode == 0x88 { 1 } else { w_full };
					let m = r.modrm()?;
					if m.is_mem {
						Some(Instr::MovMR { src: m.reg, m, seg, w })
					} else {
						Some(Instr::MovRR { dst: m.rm, src: m.reg, w })
					}
				}
				0x8A | 0x8B => {
					let w = if opcode == 0x8A { 1 } else { w_full };
					let m = r.modrm()?;
					if m.is_mem {
						Some(Instr::MovRM { dst: m.reg, m, seg, w })
					} else {
						Some(Instr::MovRR { dst: m.reg, src: m.rm, w })
					}
				}
				0xA0 | 0xA1 if is32 || w_full == 2 => {
					let w = if opcode == 0xA0 { 1 } else { w_full };
					let addr = if is32 { r.u32()? } else { r.u16()? as u32 };
					Some(Instr::MovRAbs { dst: 0, addr, seg, w })
				}
				0xA2 | 0xA3 if is32 || w_full == 2 => {
					let w = if opcode == 0xA2 { 1 } else { w_full };
					let addr = if is32 { r.u32()? } else { r.u16()? as u32 };
					Some(Instr::MovAbsR { src: 0, addr, seg, w })
				}
				// Real-mode / V86 fast path: LES/LDS load 16-bit offset + selector with base = sel << 4.
				// Protected-mode 16-bit (Win 3.1 Standard Mode) must exit to load the LDT/GDT descriptor.
				0xC4 | 0xC5 if !is32 && !pm16 && w_full == 2 => {
					let m = r.modrm()?;
					if m.is_mem {
						Some(Instr::LoadSegPtr16 { dst: m.reg, seg_idx: if opcode == 0xC4 { 0 } else { 3 }, m, seg })
					} else {
						None
					}
				}
				// MOV r16/r32, Sreg (ES=0, CS=1, SS=2, DS=3, FS=4, GS=5); zero-extends on 32-bit write.
				0x8C if w_full == 2 || (is32 && w_full == 4) => {
					let m = r.modrm()?;
					if !m.is_mem && m.reg <= 5 {
						Some(Instr::MovFromSreg { dst: m.rm, seg_idx: m.reg, w: w_full })
					} else {
						None
					}
				}
				0xB0..=0xB7 => Some(Instr::MovRI { dst: opcode - 0xB0, imm: r.u8()? as u32, w: 1 }),
				0xB8..=0xBF => {
					let imm = if w_full == 4 { r.u32()? } else { r.u16()? as u32 };
					Some(Instr::MovRI { dst: opcode - 0xB8, imm, w: w_full })
				}
				0xC6 | 0xC7 => {
					let w = if opcode == 0xC6 { 1 } else { w_full };
					let m = r.modrm()?;
					if m.reg != 0 {
						None
					} else {
						let imm = if w == 1 { r.u8()? as u32 } else if w == 2 { r.u16()? as u32 } else { r.u32()? };
						if m.is_mem {
							Some(Instr::MovMI { m, seg, imm, w })
						} else {
							Some(Instr::MovRI { dst: m.rm, imm, w })
						}
					}
				}
				0x8D if (is32 && w_full == 4) || (!is32 && w_full == 2) => {
					let m = r.modrm()?;
					if m.is_mem {
						Some(Instr::Lea { dst: m.reg, m })
					} else {
						None
					}
				}
				// INC / DEC
				0x40..=0x47 => Some(Instr::IncDecR { is_inc: true, dst: opcode - 0x40, w: w_full }),
				0x48..=0x4F => Some(Instr::IncDecR { is_inc: false, dst: opcode - 0x48, w: w_full }),
				// PUSH / POP
				0x50..=0x57 => Some(Instr::PushR { src: opcode - 0x50, w: w_full }),
				0x58..=0x5F => Some(Instr::PopR { dst: opcode - 0x58, w: w_full }),
				0x6A => Some(Instr::PushI { imm: r.i8()? as i32 as u32, w: w_full }),
				0x68 => {
					let imm = if w_full == 4 { r.u32()? } else { r.u16()? as u32 };
					Some(Instr::PushI { imm, w: w_full })
				}
				// IMUL
				0x69 if w_full == 4 => {
					let m = r.modrm()?;
					let imm = r.u32()?;
					if !m.is_mem { Some(Instr::ImulRRI { dst: m.reg, src: m.rm, imm }) } else { Some(Instr::ImulRMI { dst: m.reg, m, seg, imm }) }
				}
				0x6B if w_full == 4 => {
					let m = r.modrm()?;
					let imm = r.i8()? as i32 as u32;
					if !m.is_mem { Some(Instr::ImulRRI { dst: m.reg, src: m.rm, imm }) } else { Some(Instr::ImulRMI { dst: m.reg, m, seg, imm }) }
				}
				// Shifts / rotates (ROL/ROR 8/16/32-bit; RCL/RCR by 1 on 0xD0/0xD1).
				0xC0 | 0xC1 => {
					let w = if opcode == 0xC0 { 1 } else { w_full };
					let m = r.modrm()?;
					let imm = r.u8()?;
					if matches!(m.reg, 0 | 1 | 4 | 5 | 6 | 7) {
						if m.is_mem {
							Some(Instr::ShiftMI { sh: m.reg, m, seg, imm, w })
						} else {
							Some(Instr::ShiftRI { sh: m.reg, dst: m.rm, imm, w })
						}
					} else {
						None
					}
				}
				0xD0 | 0xD1 => {
					let w = if opcode == 0xD0 { 1 } else { w_full };
					let m = r.modrm()?;
					if matches!(m.reg, 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7) {
						if m.is_mem {
							Some(Instr::ShiftMI { sh: m.reg, m, seg, imm: 1, w })
						} else {
							Some(Instr::ShiftRI { sh: m.reg, dst: m.rm, imm: 1, w })
						}
					} else {
						None
					}
				}
				0xD2 | 0xD3 => {
					let w = if opcode == 0xD2 { 1 } else { w_full };
					let m = r.modrm()?;
					if matches!(m.reg, 0 | 1 | 4 | 5 | 6 | 7) {
						if !m.is_mem {
							Some(Instr::ShiftRC { sh: m.reg, dst: m.rm, w })
						} else {
							Some(Instr::ShiftMC { sh: m.reg, m, seg, w })
						}
					} else {
						None
					}
				}
				// Group 3: TEST/NOT/NEG/DIV
				0xF6 | 0xF7 => {
					let w = if opcode == 0xF6 { 1 } else { w_full };
					let m = r.modrm()?;
					match m.reg {
						0 => {
							let imm = if w == 1 { r.u8()? as u32 } else if w == 2 { r.u16()? as u32 } else { r.u32()? };
							if m.is_mem {
								Some(Instr::TestMI { m, seg, imm, w })
							} else {
								Some(Instr::TestRI { dst: m.rm, imm, w })
							}
						}
						2 => if !m.is_mem { Some(Instr::NegNotR { is_neg: false, dst: m.rm, w }) } else { Some(Instr::NegNotM { is_neg: false, m, seg, w }) },
						3 => if !m.is_mem { Some(Instr::NegNotR { is_neg: true, dst: m.rm, w }) } else { Some(Instr::NegNotM { is_neg: true, m, seg, w }) },
						4 if opcode == 0xF7 && w == 4 => {
							if !m.is_mem { Some(Instr::MulR { src: m.rm, signed: false }) } else { Some(Instr::MulM { m, seg, signed: false }) }
						}
						5 if opcode == 0xF7 && w == 4 => {
							if !m.is_mem { Some(Instr::MulR { src: m.rm, signed: true }) } else { Some(Instr::MulM { m, seg, signed: true }) }
						}
						6 if opcode == 0xF7 && w == 4 => {
							if !m.is_mem {
								Some(Instr::DivR { src: m.rm })
							} else {
								Some(Instr::DivM { m, seg })
							}
						}
						7 if opcode == 0xF7 && w == 4 => {
							if !m.is_mem { Some(Instr::IdivR { src: m.rm }) } else { Some(Instr::IdivM { m, seg }) }
						}
						_ => None,
					}
				}
				// Group 4: INC/DEC r/m8
				0xFE => {
					let m = r.modrm()?;
					match m.reg {
						0 if !m.is_mem => Some(Instr::IncDecR { is_inc: true, dst: m.rm, w: 1 }),
						0 if m.is_mem => Some(Instr::IncDecM { is_inc: true, m, seg, w: 1 }),
						1 if !m.is_mem => Some(Instr::IncDecR { is_inc: false, dst: m.rm, w: 1 }),
						1 if m.is_mem => Some(Instr::IncDecM { is_inc: false, m, seg, w: 1 }),
						_ => None,
					}
				}
				// Group 5: INC/DEC/CALL/JMP/PUSH
				0xFF => {
					let m = r.modrm()?;
					match m.reg {
						0 if m.is_mem => Some(Instr::IncDecM { is_inc: true, m, seg, w: w_full }),
						0 if !m.is_mem => Some(Instr::IncDecR { is_inc: true, dst: m.rm, w: w_full }),
						1 if m.is_mem => Some(Instr::IncDecM { is_inc: false, m, seg, w: w_full }),
						1 if !m.is_mem => Some(Instr::IncDecR { is_inc: false, dst: m.rm, w: w_full }),
						2 if is32 && w_full == 4 && !m.is_mem => Some(Instr::CallIndR { reg: m.rm, ret_eip: r.cur }),
						2 if is32 && w_full == 4 && m.is_mem => Some(Instr::CallIndM { m, seg, ret_eip: r.cur }),
						4 if is32 && w_full == 4 && !m.is_mem => Some(Instr::JmpIndR { reg: m.rm }),
						4 if is32 && w_full == 4 && m.is_mem => Some(Instr::JmpIndM { m, seg }),
						6 if m.is_mem => Some(Instr::PushM { m, seg, w: w_full }),
						_ => None,
					}
				}
				0x8F => {
					let m = r.modrm()?;
					if m.reg == 0 && m.is_mem {
						Some(Instr::PopM { m, seg, w: w_full })
					} else {
						None
					}
				}
				0xC9 => Some(Instr::Leave { w: w_full }),
				// Branches
				0xEB => {
					let rel = r.i8()? as i32;
					let ft = r.cur;
					let target = if is32 { ft.wrapping_add(rel as u32) } else { ft.wrapping_add(rel as u32) & 0xFFFF };
					Some(Instr::JmpRel { target })
				}
				0xE9 => {
					let rel = if is32 { r.i32()? } else { r.i16()? as i32 };
					let ft = r.cur;
					let target = if is32 { ft.wrapping_add(rel as u32) } else { ft.wrapping_add(rel as u32) & 0xFFFF };
					Some(Instr::JmpRel { target })
				}
				0x70..=0x7F => {
					let rel = r.i8()? as i32;
					let ft = r.cur;
					let target = if is32 { ft.wrapping_add(rel as u32) } else { ft.wrapping_add(rel as u32) & 0xFFFF };
					Some(Instr::JccRel { cc: opcode & 0xF, target, fallthrough: ft })
				}
				0xE0..=0xE2 => {
					let rel = r.i8()? as i32;
					let ft = r.cur;
					let target = if is32 { ft.wrapping_add(rel as u32) } else { ft.wrapping_add(rel as u32) & 0xFFFF };
					let kind = match opcode { 0xE2 => 0, 0xE1 => 1, _ => 2 };
					Some(Instr::LoopRel { kind, target, fallthrough: ft })
				}
				0xE3 => {
					let rel = r.i8()? as i32;
					let ft = r.cur;
					let target = if is32 { ft.wrapping_add(rel as u32) } else { ft.wrapping_add(rel as u32) & 0xFFFF };
					Some(Instr::Jecxz { target, fallthrough: ft })
				}
				0xE8 => {
					let rel = if is32 { r.i32()? } else { r.i16()? as i32 };
					let ft = r.cur;
					let target = if is32 { ft.wrapping_add(rel as u32) } else { ft.wrapping_add(rel as u32) & 0xFFFF };
					Some(Instr::CallRel { target, ret_eip: ft, w: if is32 { 4 } else { 2 } })
				}
				0xC3 => Some(Instr::Ret { imm: 0, w: if is32 { 4 } else { 2 } }),
				0xC2 => {
					let imm = r.u16()?;
					Some(Instr::Ret { imm, w: if is32 { 4 } else { 2 } })
				}
				0xCB if is32 && w_full == 4 && !rep && !repne => Some(Instr::RetFar { imm: 0 }),
				0xCF if is32 && priv0 && w_full == 4 && !rep && !repne => Some(Instr::Iretd),
				0xCA if is32 && w_full == 4 && !rep && !repne => {
					let imm = r.u16()?;
					Some(Instr::RetFar { imm })
				}
				_ => None,
			}
		}
		})();

		let _ = &mut opcode;
		let Some(instr) = decoded else {
			insns.push(DecodedInstr { eip: cur_eip, instr: Instr::Bail { eip: cur_eip } });
			terminated = true;
			break;
		};
		// In UP mode, LOCK prefix is elided only for valid lockable memory RMW instructions.
		if has_lock {
			let lock_ok = matches!(
				instr,
				Instr::AluMR { op, .. } if op != 7
			) || matches!(
				instr,
				Instr::AluMI { op, .. } if op != 7
			) || matches!(
				instr,
				Instr::IncDecM { .. }
					| Instr::NegNotM { .. }
					| Instr::XchgMR { .. }
					| Instr::XaddMR { .. }
					| Instr::CmpxchgMR { .. }
					| Instr::Cmpxchg8bM { .. }
					| Instr::BtMR { op: 5 | 6 | 7, .. }
					| Instr::BtMI { op: 5 | 6 | 7, .. }
			);
			if !lock_ok {
				insns.push(DecodedInstr { eip: cur_eip, instr: Instr::Bail { eip: cur_eip } });
				terminated = true;
				break;
			}
		}

		let is_term = matches!(
			instr,
			Instr::JmpRel { .. }
				| Instr::JccRel { .. }
				| Instr::LoopRel { .. }
				| Instr::Jecxz { .. }
				| Instr::CallRel { .. }
				| Instr::Ret { .. }
				| Instr::RetFar { .. }
				| Instr::Iretd
				| Instr::JmpIndR { .. }
				| Instr::JmpIndM { .. }
				| Instr::CallIndR { .. }
				| Instr::CallIndM { .. }
				| Instr::MovToCr3 { .. }
				| Instr::Bail { .. }
		);
		insns.push(DecodedInstr { eip: cur_eip, instr });
		if is_term {
			terminated = true;
			break;
		}
	}
	if !terminated {
		// Blocks truncated at MAX_BLOCK_INSNS must emit a fallthrough branch; otherwise
		// emit_block falls into the next batch block or exits loop $dispatch with L_EXIT_EIP=0.
		let next = r.cur;
		insns.push(DecodedInstr { eip: next, instr: Instr::JmpRel { target: next } });
	}

	Block { entry, insns }
}

// ================================================================================================
// Batch Compiler: BFS CFG Discovery -> Single WebAssembly.Module
// ================================================================================================

pub const BATCH_FLAG_USES_SSE: u32 = 1 << 0;

pub struct CompiledBatch {
	pub wasm: Vec<u8>,
	pub entries: Vec<(u32, u32)>,
	pub code_pages: Vec<u32>,
	pub code_bytes: Vec<(u32, u16, u8)>,
	pub code_va_pages: Vec<(u32, u32)>,
	pub flags: u32,
}

/// Compiles up to `MAX_BATCH_BLOCKS` starting from `seeds` into one valid WebAssembly module
/// importing `env.memory` and `env.tlb_miss(va, is_write) -> i32`, exporting `run(entry_id, max_insns) -> i32`.
pub fn compile_batch(
	ram: &Ram,
	cr3: u32,
	seeds: &[u32],
	paging: bool,
	pae: bool,
	is32: bool,
	cs_base: u32,
	user: bool,
	priv0: bool,
	state_ptr: u32,
	shared_mem: bool,
) -> Option<CompiledBatch> {
	compile_batch_with_sse(ram, cr3, seeds, paging, pae, is32, cs_base, user, priv0, false, state_ptr, shared_mem)
}

/// Same as `compile_batch`, allowing SSE (`0x0F 0x10/11/28/29/2B/57`) only when `sse_ok`
/// confirms `CR0.TS == 0`, `CR0.EM == 0`, and `CR4.OSFXSR == 1`.
pub fn compile_batch_with_sse(
	ram: &Ram,
	cr3: u32,
	seeds: &[u32],
	paging: bool,
	pae: bool,
	is32: bool,
	cs_base: u32,
	user: bool,
	priv0: bool,
	sse_ok: bool,
	state_ptr: u32,
	shared_mem: bool,
) -> Option<CompiledBatch> {
	let empty = HashSet::new();
	compile_batch_with_sse_excluding(ram, cr3, seeds, paging, pae, is32, cs_base, user, priv0, sse_ok, state_ptr, shared_mem, &empty)
}

/// Same as `compile_batch_with_sse`, stopping BFS expansion at any physical page in
/// `excluded_phys_pages` so clean caller blocks stay compiled and targets on thrashing pages
/// exit cleanly via `EXIT_CHAIN`.
#[allow(clippy::too_many_arguments)]
pub fn compile_batch_with_sse_excluding(
	ram: &Ram,
	cr3: u32,
	seeds: &[u32],
	paging: bool,
	pae: bool,
	is32: bool,
	cs_base: u32,
	user: bool,
	priv0: bool,
	sse_ok: bool,
	state_ptr: u32,
	shared_mem: bool,
	excluded_phys_pages: &HashSet<u32>,
) -> Option<CompiledBatch> {
	compile_batch_dedup_excluding(ram, cr3, seeds, &[], paging, pae, is32, cs_base, user, priv0, sse_ok, false, state_ptr, shared_mem, excluded_phys_pages)
}

/// Compiles up to `MAX_BATCH_BLOCKS` starting from `seeds`, skipping already-compiled or
/// in-flight EIPs in `skip_eips` during BFS and stopping at `excluded_phys_pages`.
#[allow(clippy::too_many_arguments)]
pub fn compile_batch_dedup_excluding(
	ram: &Ram,
	cr3: u32,
	seeds: &[u32],
	skip_eips: &[u32],
	paging: bool,
	pae: bool,
	is32: bool,
	cs_base: u32,
	user: bool,
	priv0: bool,
	sse_ok: bool,
	iopl_ok: bool,
	state_ptr: u32,
	shared_mem: bool,
	excluded_phys_pages: &HashSet<u32>,
) -> Option<CompiledBatch> {
	compile_batch_dedup_excluding_ex(
		ram, cr3, seeds, skip_eips, paging, pae, is32, false, cs_base, user, priv0, sse_ok, iopl_ok, state_ptr, shared_mem, excluded_phys_pages,
	)
}

/// Collects up to 16 switch-table targets for static 32-bit `jmp dword ptr [idx*4 + table_base]`
/// instructions so BFS packs all targets into the same batch for in-batch `FN_LOOKUP_BID` dispatch.
#[allow(clippy::too_many_arguments)]
fn collect_jumptable_targets(
	ram: &Ram,
	cr3: u32,
	cur_eip: u32,
	m: &ModRm,
	seg: Option<u8>,
	paging: bool,
	pae: bool,
	is32: bool,
	user: bool,
) -> Vec<u32> {
	let mut out = Vec::new();
	if !is32 || seg.is_some() || !m.has_sib || m.sib_scale != 2 || m.sib_base != 0xFF || m.sib_index == 4 || m.disp == 0 {
		return out;
	}
	for i in 0..16u32 {
		let entry_va = m.disp.wrapping_add(i.wrapping_mul(4));
		if (entry_va & 0xFFF) > 4092 {
			break;
		}
		let Some((t_page, _)) = JitContext::translate_page_ro(ram, cr3, entry_va, paging, pae, false, user) else {
			break;
		};
		let Some(target) = JitContext::read_ram_u32(ram, (t_page as u64) + ((entry_va & 0xFFF) as u64)) else {
			break;
		};
		if target.wrapping_sub(cur_eip) >= 0x2000 && cur_eip.wrapping_sub(target) >= 0x2000 {
			break;
		}
		if JitContext::translate_page_ro(ram, cr3, target, paging, pae, false, user).is_none() {
			break;
		}
		if !out.contains(&target) {
			out.push(target);
		}
	}
	out
}

/// Extended `compile_batch_dedup_excluding` supporting unpaged 16-bit protected mode
/// (`pm16 = true`, such as Windows 3.1 Standard Mode) with non-zero 32-bit LDT segment bases.
#[allow(clippy::too_many_arguments)]
/// Same as `compile_batch_dedup_excluding_ex`, with explicit paged Virtual-8086 mode (`v86 = true`).
#[allow(clippy::too_many_arguments)]
pub fn compile_batch_v86_dedup_excluding(
	ram: &Ram,
	cr3: u32,
	seeds: &[u32],
	skip_eips: &[u32],
	pae: bool,
	cs_base: u32,
	state_ptr: u32,
	shared_mem: bool,
	excluded_phys_pages: &HashSet<u32>,
) -> Option<CompiledBatch> {
	compile_batch_dedup_inner(ram, cr3, seeds, skip_eips, true, pae, false, false, true, cs_base, u32::MAX, true, false, false, false, true, false, state_ptr, shared_mem, excluded_phys_pages)
}

#[allow(clippy::too_many_arguments)]
pub fn compile_batch_dedup_excluding_ex(
	ram: &Ram,
	cr3: u32,
	seeds: &[u32],
	skip_eips: &[u32],
	paging: bool,
	pae: bool,
	is32: bool,
	pm16: bool,
	cs_base: u32,
	user: bool,
	priv0: bool,
	sse_ok: bool,
	iopl_ok: bool,
	state_ptr: u32,
	shared_mem: bool,
	excluded_phys_pages: &HashSet<u32>,
) -> Option<CompiledBatch> {
	compile_batch_dedup_inner(ram, cr3, seeds, skip_eips, paging, pae, is32, pm16, pm16, cs_base, u32::MAX, user, priv0, sse_ok, iopl_ok, false, false, state_ptr, shared_mem, excluded_phys_pages)
}

/// Same as `compile_batch_dedup_excluding_ex`, with optional `no_bfs` hot-set mode
/// that packs only the supplied seed blocks without BFS expansion.
#[allow(clippy::too_many_arguments)]
pub fn compile_batch_dedup_excluding_nobfs(
	ram: &Ram,
	cr3: u32,
	seeds: &[u32],
	skip_eips: &[u32],
	paging: bool,
	pae: bool,
	is32: bool,
	pm16: bool,
	cs_base: u32,
	user: bool,
	priv0: bool,
	sse_ok: bool,
	iopl_ok: bool,
	state_ptr: u32,
	shared_mem: bool,
	excluded_phys_pages: &HashSet<u32>,
	no_bfs: bool,
) -> Option<CompiledBatch> {
	compile_batch_dedup_inner(ram, cr3, seeds, skip_eips, paging, pae, is32, pm16, pm16, cs_base, u32::MAX, user, priv0, sse_ok, iopl_ok, false, no_bfs, state_ptr, shared_mem, excluded_phys_pages)
}

/// Same as `compile_batch_dedup_excluding_nobfs`, enforcing `cs_limit` during PM16 decode.
#[allow(clippy::too_many_arguments)]
pub fn compile_batch_dedup_excluding_nobfs_pm16(
	ram: &Ram,
	cr3: u32,
	seeds: &[u32],
	skip_eips: &[u32],
	paging: bool,
	pae: bool,
	is32: bool,
	pm16: bool,
	cs_base: u32,
	cs_limit: u32,
	user: bool,
	priv0: bool,
	sse_ok: bool,
	iopl_ok: bool,
	state_ptr: u32,
	shared_mem: bool,
	excluded_phys_pages: &HashSet<u32>,
	no_bfs: bool,
) -> Option<CompiledBatch> {
	compile_batch_dedup_inner(ram, cr3, seeds, skip_eips, paging, pae, is32, pm16, pm16, cs_base, cs_limit, user, priv0, sse_ok, iopl_ok, false, no_bfs, state_ptr, shared_mem, excluded_phys_pages)
}

/// Same as `compile_batch_dedup_excluding_nobfs_pm16`, with explicit A20 gate state for 16-bit real mode.
#[allow(clippy::too_many_arguments)]
pub fn compile_batch_dedup_excluding_nobfs_pm16_a20(
	ram: &Ram,
	cr3: u32,
	seeds: &[u32],
	skip_eips: &[u32],
	paging: bool,
	pae: bool,
	is32: bool,
	pm16: bool,
	a20: bool,
	cs_base: u32,
	cs_limit: u32,
	user: bool,
	priv0: bool,
	sse_ok: bool,
	iopl_ok: bool,
	state_ptr: u32,
	shared_mem: bool,
	excluded_phys_pages: &HashSet<u32>,
	no_bfs: bool,
) -> Option<CompiledBatch> {
	compile_batch_dedup_inner(ram, cr3, seeds, skip_eips, paging, pae, is32, pm16, a20, cs_base, cs_limit, user, priv0, sse_ok, iopl_ok, false, no_bfs, state_ptr, shared_mem, excluded_phys_pages)
}

#[allow(clippy::too_many_arguments)]
fn compile_batch_dedup_inner(
	ram: &Ram,
	cr3: u32,
	seeds: &[u32],
	skip_eips: &[u32],
	paging: bool,
	pae: bool,
	is32: bool,
	pm16: bool,
	a20: bool,
	cs_base: u32,
	cs_limit: u32,
	user: bool,
	priv0: bool,
	sse_ok: bool,
	iopl_ok: bool,
	v86: bool,
	no_bfs: bool,
	state_ptr: u32,
	shared_mem: bool,
	excluded_phys_pages: &HashSet<u32>,
) -> Option<CompiledBatch> {
	let mut queue: VecDeque<u32> = VecDeque::new();
	let mut seen: HashSet<u32> = HashSet::new();
	let mut blocks: Vec<Block> = Vec::new();
	let mut indirect_hints: Vec<Option<u32>> = Vec::new();
	let mut touched_pages: Vec<u32> = Vec::new();
	let mut touched_bytes: Vec<(u32, u16, u8)> = Vec::new();
	let mut touched_va_pages: Vec<(u32, u32)> = Vec::new();
	let mut est_bytes: usize = 0;

	for &sk in skip_eips {
		seen.insert(if is32 { sk } else { sk & 0xFFFF });
	}
	let max_seen = seen.len().saturating_add(MAX_BATCH_BLOCKS * 2);

	for &seed in seeds {
		let s = if is32 { seed } else { seed & 0xFFFF };
		if seen.insert(s) {
			queue.push_back(s);
		}
	}
	if queue.is_empty() {
		for &seed in seeds {
			let s = if is32 { seed } else { seed & 0xFFFF };
			queue.push_back(s);
		}
	}

	let est_limit = if no_bfs { MAX_BATCH_EST_BYTES * 2 } else { MAX_BATCH_EST_BYTES };
	while let Some(eip) = queue.pop_front() {
		if blocks.len() >= MAX_BATCH_BLOCKS || (!blocks.is_empty() && est_bytes >= est_limit) {
			break;
		}
		if !excluded_phys_pages.is_empty() {
			let lin = linear_code_addr(cs_base, eip, is32, pm16, paging, a20);
			if let Some((phys_page, _)) = JitContext::translate_page_ro(ram, cr3, lin, paging, pae, false, user) {
				if excluded_phys_pages.contains(&phys_page) {
					continue;
				}
			}
		}
		let saved_touched_len = touched_pages.len();
		let saved_bytes_len = touched_bytes.len();
		let saved_va_len = touched_va_pages.len();
		let b = decode_block(ram, cr3, eip, paging, pae, is32, pm16, a20, cs_base, cs_limit, user, priv0, sse_ok, iopl_ok, v86, &mut touched_pages, &mut touched_bytes, &mut touched_va_pages);
		if !excluded_phys_pages.is_empty()
			&& touched_pages[saved_touched_len..].iter().any(|p| excluded_phys_pages.contains(p))
		{
			touched_pages.truncate(saved_touched_len);
			touched_bytes.truncate(saved_bytes_len);
			touched_va_pages.truncate(saved_va_len);
			continue;
		}
		// Skip single-instruction immediate bail blocks unless it's a seed? Actually skip them so
		// we don't waste slots on unsupported instructions.
		if b.insns.len() == 1 && matches!(b.insns[0].instr, Instr::Bail { .. }) {
			continue;
		}
		let mut hint_target: Option<u32> = None;
		if let Some(last) = b.insns.last() {
			// Record live target of absolute [disp32] indirect jumps/calls (Win95 VMM slots
			// [0xc001d6d4], [0xc000e734], [0xc000e440], NT IAT thunks) even in no_bfs
			// super-batches so emit_block can emit an inline equality guard before FN_LOOKUP_BID.
			match last.instr {
				Instr::JmpIndM { m, seg } | Instr::CallIndM { m, seg, .. }
					if is32 && seg.is_none() && m.disp_only && (m.disp & 0xFFF) <= 0xFFC =>
				{
					if let Some((phys_page, _)) = JitContext::translate_page_ro(ram, cr3, m.disp, paging, pae, false, user) {
						if let Some(t) = JitContext::read_ram_u32(ram, (phys_page + (m.disp & 0xFFF)) as u64) {
							if t != 0 && JitContext::translate_page_ro(ram, cr3, t, paging, pae, false, user).is_some() {
								hint_target = Some(t);
							}
						}
					}
				}
				_ => {}
			}
			if !no_bfs {
				let push_target = |t: u32, q: &mut VecDeque<u32>, s: &mut HashSet<u32>| {
					let tt = if is32 { t } else { t & 0xFFFF };
					if s.len() < max_seen && s.insert(tt) {
						q.push_back(tt);
					}
				};
				match last.instr {
					Instr::JmpRel { target } => push_target(target, &mut queue, &mut seen),
					Instr::JccRel { target, fallthrough, .. } => {
						push_target(target, &mut queue, &mut seen);
						push_target(fallthrough, &mut queue, &mut seen);
					}
					Instr::LoopRel { target, fallthrough, .. } | Instr::Jecxz { target, fallthrough } => {
						push_target(target, &mut queue, &mut seen);
						push_target(fallthrough, &mut queue, &mut seen);
					}
					Instr::CallRel { target, ret_eip, .. } => {
						push_target(target, &mut queue, &mut seen);
						push_target(ret_eip, &mut queue, &mut seen);
					}
					Instr::JmpIndM { m, seg } => {
						if let Some(t) = hint_target {
							push_target(t, &mut queue, &mut seen);
						}
						for t in collect_jumptable_targets(ram, cr3, last.eip, &m, seg, paging, pae, is32, user) {
							push_target(t, &mut queue, &mut seen);
						}
					}
					Instr::CallIndM { ret_eip, .. } => {
						if let Some(t) = hint_target {
							push_target(t, &mut queue, &mut seen);
							push_target(ret_eip, &mut queue, &mut seen);
						}
					}
					_ => {}
				}
			}
		}
		est_bytes += 64 + b.insns.len() * 48;
		blocks.push(b);
		indirect_hints.push(hint_target);
	}

	if blocks.is_empty() {
		return None;
	}

	let mut block_map: HashMap<u32, u32> = HashMap::with_capacity(blocks.len());
	let mut entries: Vec<(u32, u32)> = Vec::with_capacity(blocks.len());
	for (idx, b) in blocks.iter().enumerate() {
		block_map.insert(b.entry, idx as u32);
		entries.push((b.entry, idx as u32));
	}

	let uses_sse = sse_ok && blocks.iter().any(|b| b.insns.iter().any(|i| matches!(
		i.instr,
		Instr::XmmXorRR { .. } | Instr::XmmMovRR { .. } | Instr::XmmLoadM { .. } | Instr::XmmStoreM { .. }
	)));
	let batch_flags = if uses_sse { BATCH_FLAG_USES_SSE } else { 0 };
	let wasm = emit_module(&blocks, &indirect_hints, &block_map, paging, is32, pm16, a20, state_ptr, shared_mem);
	Some(CompiledBatch { wasm, entries, code_pages: touched_pages, code_bytes: touched_bytes, code_va_pages: touched_va_pages, flags: batch_flags })
}

fn emit_module(blocks: &[Block], indirect_hints: &[Option<u32>], block_map: &HashMap<u32, u32>, paging: bool, is32: bool, pm16: bool, a20: bool, state_ptr: u32, shared_mem: bool) -> Vec<u8> {
	let n = blocks.len();
	let mut out = WasmBuf::new();
	// Magic + version
	out.bytes.extend_from_slice(&[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);

	// Section 1: Type section
	// type 0: (i32, i32) -> i32  (tlb_miss, io_in, run)
	// type 1: (i32, i32, i32) -> i32  (io_out)
	// type 2: () -> ()  (flush_tlb)
	// type 3: (i32) -> i32  (lookup_bid)
	let mut sec = WasmBuf::new();
	sec.uleb(4);
	sec.u8(0x60);
	sec.uleb(2);
	sec.u8(op::TYPE_I32);
	sec.u8(op::TYPE_I32);
	sec.uleb(1);
	sec.u8(op::TYPE_I32);
	sec.u8(0x60);
	sec.uleb(3);
	sec.u8(op::TYPE_I32);
	sec.u8(op::TYPE_I32);
	sec.u8(op::TYPE_I32);
	sec.uleb(1);
	sec.u8(op::TYPE_I32);
	sec.u8(0x60);
	sec.uleb(0);
	sec.uleb(0);
	sec.u8(0x60);
	sec.uleb(1);
	sec.u8(op::TYPE_I32);
	sec.uleb(1);
	sec.u8(op::TYPE_I32);
	out.section(1, &sec.bytes);

	// Section 2: Import section (env.memory, env.tlb_miss, env.io_in, env.io_out, env.flush_tlb, env.load_seg)
	let mut sec = WasmBuf::new();
	sec.uleb(6);
	// env.memory: match non-shared (ST) or shared+max=65536 (MT SharedArrayBuffer) memory import.
	sec.name("env");
	sec.name("memory");
	sec.u8(0x02); // mem import
	if shared_mem {
		sec.u8(0x03); // flags: has max + shared
		sec.uleb(1);
		sec.uleb(65536);
	} else {
		sec.u8(0x00); // flags: min only
		sec.uleb(1);
	}
	// env.tlb_miss: func type 0 (idx 0)
	sec.name("env");
	sec.name("tlb_miss");
	sec.u8(0x00); // func import
	sec.uleb(0);
	// env.io_in: func type 0 (idx 1)
	sec.name("env");
	sec.name("io_in");
	sec.u8(0x00); // func import
	sec.uleb(0);
	// env.io_out: func type 1 (idx 2)
	sec.name("env");
	sec.name("io_out");
	sec.u8(0x00); // func import
	sec.uleb(1);
	// env.flush_tlb: func type 2 (idx 3)
	sec.name("env");
	sec.name("flush_tlb");
	sec.u8(0x00); // func import
	sec.uleb(2);
	// env.load_seg: func type 0 (idx 4)
	sec.name("env");
	sec.name("load_seg");
	sec.u8(0x00); // func import
	sec.uleb(0);
	out.section(2, &sec.bytes);

	// Section 3: Function section (run=func 5 type 0, lookup_bid=func 6 type 3)
	let mut sec = WasmBuf::new();
	sec.uleb(2);
	sec.uleb(0);
	sec.uleb(3);
	out.section(3, &sec.bytes);

	// Section 6: Global section (per-callsite monomorphic IC pairs: g_eip=-1, g_bid=-1)
	let mut ic_sites: u32 = 0;
	for block in blocks {
		for di in &block.insns {
			if matches!(
				di.instr,
				Instr::Ret { .. } | Instr::Iretd | Instr::JmpIndR { .. } | Instr::JmpIndM { .. } | Instr::CallIndR { .. } | Instr::CallIndM { .. }
			) {
				ic_sites += 1;
			}
		}
	}
	let ic_global_count = ic_sites.min(64) * 2;
	if ic_global_count > 0 {
		let mut gsec = WasmBuf::new();
		gsec.uleb(ic_global_count);
		for _ in 0..ic_global_count {
			gsec.u8(op::TYPE_I32);
			gsec.u8(0x01); // mutable
			gsec.i32c(-1);
			gsec.u8(op::END);
		}
		out.section(6, &gsec.bytes);
	}

	// Section 7: Export section (export "run" = func index 5)
	let mut sec = WasmBuf::new();
	sec.uleb(1);
	sec.name("run");
	sec.u8(0x00);
	sec.uleb(5);
	out.section(7, &sec.bytes);

	// Section 10: Code section
	let mut body = Emitter { w: WasmBuf::new(), paging, is32, pm16, a20, br_dispatch: 0, br_exit: 0, pending_insns: 0, next_ic_global: 0, ic_global_limit: ic_global_count };
	// Local declarations: 31 i32 locals + 2 i64 locals
	body.w.uleb(2);
	body.w.uleb(NUM_EXTRA_I32_LOCALS);
	body.w.u8(op::TYPE_I32);
	body.w.uleb(NUM_EXTRA_I64_LOCALS);
	body.w.u8(op::TYPE_I64);

	// Prologue: load JitState fields into locals
	body.w.u32c(state_ptr);
	body.w.lset(L_STATE);
	for r in 0..8u32 {
		body.w.lget(L_STATE);
		body.w.load32(ST_GPR + r * 4);
		body.w.lset(L_EAX + r);
	}
	body.w.lget(L_STATE); body.w.load32(ST_EFLAGS); body.w.lset(L_EFLAGS);
	body.w.lget(L_STATE); body.w.load32(ST_RAM_BASE); body.w.lset(L_RAM);
	body.w.lget(L_STATE); body.w.load32(ST_RAM_LEN); body.w.lset(L_RAM_LEN);
	body.w.lget(L_STATE); body.w.load32(ST_TLB_R_TAG); body.w.lset(L_TLB_RT);
	body.w.lget(L_STATE); body.w.load32(ST_TLB_R_PHYS); body.w.lset(L_TLB_RP);
	body.w.lget(L_STATE); body.w.load32(ST_TLB_W_TAG); body.w.lset(L_TLB_WT);
	body.w.lget(L_STATE); body.w.load32(ST_TLB_W_PHYS); body.w.lset(L_TLB_WP);
	body.w.lget(L_STATE); body.w.load32(ST_CS_BASE); body.w.lset(L_CS_BASE);
	body.w.lget(L_STATE); body.w.load32(ST_DS_BASE); body.w.lset(L_DS_BASE);
	body.w.lget(L_STATE); body.w.load32(ST_SS_BASE); body.w.lset(L_SS_BASE);
	body.w.lget(L_STATE); body.w.load32(ST_ES_BASE); body.w.lset(L_ES_BASE);
	body.w.lget(L_STATE); body.w.load32(ST_FS_BASE); body.w.lset(L_FS_BASE);
	body.w.lget(L_STATE); body.w.load32(ST_GS_BASE); body.w.lset(L_GS_BASE);
	body.w.i32c(0); body.w.lset(L_INSNS);
	body.w.u32c(0xFFFF_FFFF); body.w.lset(L_RAS_BID_0);
	body.w.u32c(0xFFFF_FFFF); body.w.lset(L_RAS_BID_1);
	body.w.u32c(0xFFFF_FFFF); body.w.lset(L_RAS_BID_2);
	body.w.u32c(0xFFFF_FFFF); body.w.lset(L_RAS_BID_3);
	body.w.lget(L_ENTRY); body.w.lset(L_BID);

	// Nested relooper switch-loop:
	// block $exit
	//   loop $dispatch
	//     block $b_{n-1} ... block $b_0
	//       br_table 0 1 ... n-1 (L_BID)
	//     end ($b_0 body)
	//     ...
	//   end ($dispatch)
	// end ($exit)
	body.w.u8(op::BLOCK); body.w.u8(op::VOID); // $exit
	body.w.u8(op::LOOP); body.w.u8(op::VOID);  // $dispatch
	for _ in 0..n {
		body.w.u8(op::BLOCK); body.w.u8(op::VOID);
	}
	body.w.lget(L_BID);
	body.w.u8(op::BR_TABLE);
	body.w.uleb(n as u32);
	for i in 0..n {
		body.w.uleb(i as u32);
	}
	body.w.uleb(n as u32); // default -> out of blocks -> exit

	let live_out_blocks = compute_batch_live_flags(blocks, block_map);
	for (idx, block) in blocks.iter().enumerate() {
		body.w.u8(op::END); // closes block $b_{idx}
		// Inside block `idx`: remaining enclosing blocks = n - 1 - idx
		let enclosing = (n - 1 - idx) as u32;
		body.br_dispatch = enclosing;
		body.br_exit = enclosing + 1;
		emit_block(&mut body, block, block_map, indirect_hints[idx], live_out_blocks[idx]);
	}

	body.w.u8(op::END); // closes loop $dispatch
	body.w.u8(op::END); // closes block $exit

	// Epilogue: store JitState back to linear memory and return L_INSNS
	for r in 0..8u32 {
		body.w.lget(L_STATE);
		body.w.lget(L_EAX + r);
		body.w.store32(ST_GPR + r * 4);
	}
	body.w.lget(L_STATE); body.w.lget(L_EXIT_EIP); body.w.store32(ST_EIP);
	body.w.lget(L_STATE); body.w.lget(L_EFLAGS); body.w.store32(ST_EFLAGS);
	body.w.lget(L_STATE); body.w.lget(L_INSNS); body.w.store32(ST_EXECUTED);
	body.w.lget(L_STATE); body.w.lget(L_EXIT_REASON); body.w.store32(ST_EXIT_REASON);
	body.w.lget(L_INSNS);
	body.w.u8(op::END); // end of function

	let mut lookup_w = WasmBuf::new();
	lookup_w.uleb(0); // 0 local declarations
	let mut sorted_entries: Vec<(u32, u32)> = block_map.iter().map(|(&eip, &bid)| (eip, bid)).collect();
	sorted_entries.sort_unstable_by_key(|&(eip, _)| eip);
	emit_lookup_bsearch(&mut lookup_w, &sorted_entries);
	lookup_w.u8(op::END);

	let mut code_sec = WasmBuf::new();
	code_sec.uleb(2); // 2 function bodies: run (5), lookup_bid (6)
	code_sec.uleb(body.w.bytes.len() as u32);
	code_sec.bytes.extend_from_slice(&body.w.bytes);
	code_sec.uleb(lookup_w.bytes.len() as u32);
	code_sec.bytes.extend_from_slice(&lookup_w.bytes);
	out.section(10, &code_sec.bytes);

	out.bytes
}

fn emit_lookup_bsearch(w: &mut WasmBuf, sorted: &[(u32, u32)]) {
	if sorted.is_empty() {
		w.i32c(-1);
		return;
	}
	if sorted.len() == 1 {
		let (eip, bid) = sorted[0];
		w.lget(0);
		w.u32c(eip);
		w.u8(op::I32_EQ);
		w.u8(op::IF);
	w.u8(op::TYPE_I32);
		w.u32c(bid);
		w.u8(op::ELSE);
		w.i32c(-1);
		w.u8(op::END);
		return;
	}
	let mid = sorted.len() / 2;
	let pivot = sorted[mid].0;
	w.lget(0);
	w.u32c(pivot);
	w.u8(op::I32_LT_U);
	w.u8(op::IF);
	w.u8(op::TYPE_I32);
	emit_lookup_bsearch(w, &sorted[..mid]);
	w.u8(op::ELSE);
	emit_lookup_bsearch(w, &sorted[mid..]);
	w.u8(op::END);
}

fn cc_flags(cc: u8) -> u32 {
	match cc & 0xF {
		0 | 1 => FLAG_OF,
		2 | 3 => FLAG_CF,
		4 | 5 => FLAG_ZF,
		6 | 7 => FLAG_CF | FLAG_ZF,
		8 | 9 => FLAG_SF,
		10 | 11 => FLAG_PF,
		12 | 13 => FLAG_SF | FLAG_OF,
		_ => FLAG_ZF | FLAG_SF | FLAG_OF,
	}
}

// Conservative (reads_before_write, writes_after_ok) arithmetic flag summary.
// Instructions that can exit before updating flags report reads_before_write = FLAG_ARITH.
fn instr_flag_rw(instr: &Instr) -> (u32, u32) {
	match instr {
		Instr::Nop | Instr::MovRR { .. } | Instr::MovRI { .. } | Instr::Lea { .. }
		| Instr::MovzxRR { .. } | Instr::MovsxRR { .. } | Instr::BswapR { .. }
		| Instr::Cwde { .. } | Instr::Cwd | Instr::Cdq | Instr::MovFromSreg { .. }
		| Instr::MovFromCr0 { .. } | Instr::MovFromCr2 { .. } | Instr::MovFromCr3 { .. }
		| Instr::XchgRR { .. } | Instr::Cld | Instr::Std | Instr::Cli => (0, 0),
		Instr::Clc | Instr::Stc => (0, FLAG_CF),
		Instr::Cmc => (FLAG_CF, FLAG_CF),
		Instr::SetccR { cc, .. } | Instr::CmovccRR { cc, .. } => (cc_flags(*cc), 0),
		Instr::AluRR { op: alu, .. } | Instr::AluRI { op: alu, .. } => {
			let reads = if matches!(alu, 2 | 3) { FLAG_CF } else { 0 };
			let writes = if matches!(alu, 1 | 4 | 6) { FLAG_LOGIC } else { FLAG_ARITH };
			(reads, writes)
		}
		Instr::TestRR { .. } | Instr::TestRI { .. } => (0, FLAG_LOGIC),
		Instr::IncDecR { .. } => (0, FLAG_INC),
		Instr::AluRM { op: alu, .. } | Instr::AluMR { op: alu, .. } | Instr::AluMI { op: alu, .. } => {
			let writes = if matches!(alu, 1 | 4 | 6) { FLAG_LOGIC } else { FLAG_ARITH };
			(FLAG_ARITH, writes)
		}
		Instr::TestRM { .. } | Instr::TestMI { .. } => (FLAG_ARITH, FLAG_LOGIC),
		Instr::IncDecM { .. } => (FLAG_ARITH, FLAG_INC),
		_ => (FLAG_ARITH, 0),
	}
}

fn compute_block_live_after(block: &Block, exit_live: u32) -> Vec<u32> {
	let m = block.insns.len();
	let mut live_after = vec![FLAG_ARITH; m];
	let mut cur = exit_live & FLAG_ARITH;
	for i in (0..m).rev() {
		let ins = &block.insns[i].instr;
		if matches!(ins, Instr::JmpRel { .. } | Instr::JccRel { .. }) {
			live_after[i] = cur;
			if let Instr::JccRel { cc, .. } = ins {
				cur |= cc_flags(*cc);
			}
			continue;
		}
		live_after[i] = cur;
		let (reads, writes) = instr_flag_rw(ins);
		cur = (cur & !writes) | reads;
	}
	live_after
}

fn compute_batch_live_flags(blocks: &[Block], block_map: &HashMap<u32, u32>) -> Vec<u32> {
	let n = blocks.len();
	let mut live_in = vec![0u32; n];
	let mut live_out = vec![FLAG_ARITH; n];
	// Least fixed point: exits outside the batch and all non-direct terminators seed FLAG_ARITH.
	let mut changed = true;
	let mut iters = 0usize;
	while changed && iters < 16 {
		changed = false;
		iters += 1;
		for idx in (0..n).rev() {
			let exit_l = match blocks[idx].insns.last().map(|d| &d.instr) {
				Some(Instr::JmpRel { target }) => block_map.get(target).map_or(FLAG_ARITH, |&b| live_in[b as usize]),
				Some(Instr::JccRel { target, fallthrough, .. }) => {
					let t = block_map.get(target).map_or(FLAG_ARITH, |&b| live_in[b as usize]);
					let f = block_map.get(fallthrough).map_or(FLAG_ARITH, |&b| live_in[b as usize]);
					t | f
				}
				_ => FLAG_ARITH,
			};
			live_out[idx] = exit_l;
			let mut cur = exit_l;
			for di in blocks[idx].insns.iter().rev() {
				let ins = &di.instr;
				if matches!(ins, Instr::JmpRel { .. } | Instr::JccRel { .. }) {
					if let Instr::JccRel { cc, .. } = ins {
						cur |= cc_flags(*cc);
					}
					continue;
				}
				let (reads, writes) = instr_flag_rw(ins);
				cur = (cur & !writes) | reads;
			}
			if cur != live_in[idx] {
				live_in[idx] = cur;
				changed = true;
			}
		}
	}
	if changed {
		return vec![FLAG_ARITH; n];
	}
	live_out
}

fn emit_block(em: &mut Emitter, block: &Block, block_map: &HashMap<u32, u32>, hint_target: Option<u32>, exit_live_flags: u32) {
	let live_after = compute_block_live_after(block, exit_live_flags);
	let mut count_acc: u32 = 0;
	em.pending_insns = 0;

	let flush_budget = |em: &mut Emitter, acc: &mut u32, next_eip: u32, reason: u32| {
		if *acc > 0 {
			em.w.lget(L_INSNS);
			em.w.u32c(*acc);
			em.w.u8(op::I32_ADD);
			em.w.lset(L_INSNS);
			*acc = 0;
			em.pending_insns = 0;
		}
		let _ = (next_eip, reason);
	};

	let mut insn_idx: usize = 0;
	while insn_idx < block.insns.len() {
		// Coalesce consecutive 32-bit PushR/PushI runs (paging mode) into one page guard
		// and one TLB lookup so each push emits a single constant-offset store32_u1.
		if em.paging && em.is32 {
			let mut run_end = insn_idx;
			while run_end < block.insns.len() && (run_end - insn_idx) < 16 {
				match block.insns[run_end].instr {
					Instr::PushR { w: 4, .. } | Instr::PushI { w: 4, .. } => run_end += 1,
					_ => break,
				}
			}
			if run_end - insn_idx >= 2 {
				let n = (run_end - insn_idx) as u32;
				let total = n * 4;
				let cur0 = block.insns[insn_idx].eip;
				em.pending_insns = count_acc;
				// Guard against page-straddling stacks and esp < total wraparound so one
				// TLB write lookup covers all n pushes atomically on miss or SMC.
				em.w.lget(L_ESP); em.w.u32c(0xFFF); em.w.u8(op::I32_AND);
				em.w.u32c(total); em.w.u8(op::I32_LT_U);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(cur0, EXIT_BAIL, 1);
				em.w.u8(op::END);
				em.w.lget(L_ESP); em.w.u32c(total); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				em.emit_resolve_addr(1, true, cur0, 0);
				for k in 0..n {
					let off = (n - 1 - k) * 4;
					match block.insns[insn_idx + k as usize].instr {
						Instr::PushR { src, w: 4 } => {
							em.w.lget(L_PHYS);
							if src == 4 {
								// x86 pushes ESP as the value before the current push decremented it.
								em.w.lget(L_ESP);
								if k > 0 {
									em.w.u32c(k * 4);
									em.w.u8(op::I32_SUB);
								}
							} else {
								em.w.lget(WasmBuf::reg_local(src));
							}
							em.w.store32_u1(off);
						}
						Instr::PushI { imm, w: 4 } => {
							em.w.lget(L_PHYS);
							em.w.u32c(imm);
							em.w.store32_u1(off);
						}
						_ => unreachable!(),
					}
				}
				em.w.lget(L_ADDR); em.w.lset(L_ESP);
				count_acc += n;
				insn_idx = run_end;
				continue;
			}
			// Coalesce consecutive 32-bit PopR runs (paging mode) into one page guard and one
			// TLB read lookup so each pop emits a single constant-offset load32_u1.
			let mut pop_end = insn_idx;
			while pop_end < block.insns.len() && (pop_end - insn_idx) < 16 {
				match block.insns[pop_end].instr {
					Instr::PopR { dst, w: 4 } if dst != 4 => pop_end += 1,
					_ => break,
				}
			}
			if pop_end - insn_idx >= 2 {
				let n = (pop_end - insn_idx) as u32;
				let total = n * 4;
				let cur0 = block.insns[insn_idx].eip;
				em.pending_insns = count_acc;
				// Guard against page-straddling stacks and esp > -total wraparound.
				em.w.lget(L_ESP); em.w.u32c(0xFFF); em.w.u8(op::I32_AND);
				em.w.u32c(4096 - total); em.w.u8(op::I32_GT_U);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(cur0, EXIT_BAIL, 1);
				em.w.u8(op::END);
				em.w.lget(L_ESP); em.w.lset(L_ADDR);
				em.emit_resolve_addr(1, false, cur0, 0);
				for k in 0..n {
					if let Instr::PopR { dst, w: 4 } = block.insns[insn_idx + k as usize].instr {
						em.w.lget(L_PHYS);
						em.w.load32_u1(k * 4);
						em.w.lset(WasmBuf::reg_local(dst));
					}
				}
				em.w.lget(L_ESP); em.w.u32c(total); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				count_acc += n;
				insn_idx = pop_end;
				continue;
			}
		}
		let di = &block.insns[insn_idx];
		let cur = di.eip;
		let live_flags = live_after[insn_idx];
		em.pending_insns = count_acc;
		match &di.instr {
			Instr::Nop => { count_acc += 1; }
			Instr::MovRR { dst, src, w } => {
				em.emit_get_reg(*src, *w);
				em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::MovRI { dst, imm, w } => {
				em.w.u32c(*imm);
				em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::MovRM { dst, m, seg, w } => {
				if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_load_const_mem(va, *w, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.emit_load_mem(*w, cur, 0);
				}
				em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::MovMR { src, m, seg, w } => {
				em.emit_get_reg(*src, *w);
				em.w.lset(L_TMP_A);
				if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_store_const_mem(va, *w, L_TMP_A, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.emit_store_mem(*w, L_TMP_A, cur, 0);
				}
				count_acc += 1;
			}
			Instr::MovMI { m, seg, imm, w } => {
				em.w.u32c(*imm);
				em.w.lset(L_TMP_A);
				if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_store_const_mem(va, *w, L_TMP_A, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.emit_store_mem(*w, L_TMP_A, cur, 0);
				}
				count_acc += 1;
			}
			Instr::MovRAbs { dst, addr, seg, w } => {
				if let Some(va) = em.const_va(*addr, *seg, *w) {
					em.emit_load_const_mem(va, *w, cur, 0);
				} else {
					em.w.u32c(*addr);
					if let Some(s) = seg {
						let bl = match s { 0 => L_ES_BASE, 1 => L_CS_BASE, 2 => L_SS_BASE, 4 => L_FS_BASE, 5 => L_GS_BASE, _ => L_DS_BASE };
						em.emit_seg16_addr(*s, bl);
					} else if !em.is32 {
						em.emit_seg16_addr(3, L_DS_BASE);
					} else {
						em.w.lset(L_ADDR);
					}
					em.emit_load_mem(*w, cur, 0);
				}
				em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::MovAbsR { src, addr, seg, w } => {
				em.emit_get_reg(*src, *w);
				em.w.lset(L_TMP_A);
				if let Some(va) = em.const_va(*addr, *seg, *w) {
					em.emit_store_const_mem(va, *w, L_TMP_A, cur, 0);
				} else {
					em.w.u32c(*addr);
					if let Some(s) = seg {
						let bl = match s { 0 => L_ES_BASE, 1 => L_CS_BASE, 2 => L_SS_BASE, 4 => L_FS_BASE, 5 => L_GS_BASE, _ => L_DS_BASE };
						em.emit_seg16_addr(*s, bl);
					} else if !em.is32 {
						em.emit_seg16_addr(3, L_DS_BASE);
					} else {
						em.w.lset(L_ADDR);
					}
					em.emit_store_mem(*w, L_TMP_A, cur, 0);
				}
				count_acc += 1;
			}
			Instr::LoadSegPtr16 { dst, seg_idx, m, seg } => {
				em.emit_ea(m, *seg);
				em.emit_load_mem(4, cur, 0);
				em.w.ltee(L_TMP_A);
				em.w.u32c(0xFFFF);
				em.w.u8(op::I32_AND);
				em.emit_set_reg(*dst, 2);
				em.w.lget(L_TMP_A);
				em.w.u32c(16);
				em.w.u8(op::I32_SHR_U);
				em.w.lset(L_TMP_B);
				let (sel_off, base_off, base_local, dirty_bit) = if *seg_idx == 0 {
					(ST_ES_SEL, ST_ES_BASE, L_ES_BASE, 1u32)
				} else {
					(ST_DS_SEL, ST_DS_BASE, L_DS_BASE, 2u32)
				};
				em.w.lget(L_STATE); em.w.lget(L_TMP_B); em.w.store32(sel_off);
				em.w.lget(L_TMP_B); em.w.u32c(4); em.w.u8(op::I32_SHL); em.w.ltee(base_local);
				em.w.lset(L_TMP_C);
				em.w.lget(L_STATE); em.w.lget(L_TMP_C); em.w.store32(base_off);
				em.w.lget(L_STATE); em.w.lget(L_STATE); em.w.load32(ST_V86_SEG_DIRTY);
				em.w.u32c(dirty_bit); em.w.u8(op::I32_OR); em.w.store32(ST_V86_SEG_DIRTY);
				count_acc += 1;
			}
			Instr::MovFromSreg { dst, seg_idx, w } => {
				let sel_off = match *seg_idx {
					0 => ST_ES_SEL,
					1 => ST_CS_SEL,
					2 => ST_SS_SEL,
					3 => ST_DS_SEL,
					4 => ST_FS_SEL,
					_ => ST_GS_SEL,
				};
				em.w.lget(L_STATE); em.w.load32(sel_off);
				if *w == 4 {
					em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
				}
				em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::MovzxRR { dst, src, sw, dw } => {
				em.emit_get_reg(*src, *sw);
				em.emit_set_reg(*dst, *dw);
				count_acc += 1;
			}
			Instr::MovzxRM { dst, m, seg, sw, dw } => {
				if let Some(va) = em.const_disp_va(m, *seg, *sw) {
					em.emit_load_const_mem(va, *sw, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.emit_load_mem(*sw, cur, 0);
				}
				em.emit_set_reg(*dst, *dw);
				count_acc += 1;
			}
			Instr::MovsxRR { dst, src, sw, dw } => {
				em.emit_get_reg(*src, *sw);
				em.w.u8(if *sw == 1 { op::I32_EXTEND8_S } else { op::I32_EXTEND16_S });
				em.emit_set_reg(*dst, *dw);
				count_acc += 1;
			}
			Instr::MovsxRM { dst, m, seg, sw, dw } => {
				if let Some(va) = em.const_disp_va(m, *seg, *sw) {
					em.emit_load_const_mem(va, *sw, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.emit_load_mem(*sw, cur, 0);
				}
				em.w.u8(if *sw == 1 { op::I32_EXTEND8_S } else { op::I32_EXTEND16_S });
				em.emit_set_reg(*dst, *dw);
				count_acc += 1;
			}
			Instr::Lea { dst, m } => {
				if em.is32 {
					em.emit_ea32(m, None, false);
					em.w.lget(L_ADDR);
					em.w.lset(WasmBuf::reg_local(*dst));
				} else {
					em.emit_ea16_offset(m);
					em.w.lget(L_ADDR);
					em.emit_set_reg(*dst, 2);
				}
				count_acc += 1;
			}
			Instr::AluRR { op: alu, dst, src, w } => {
				em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_A);
				em.emit_get_reg(*src, *w); em.w.lset(L_TMP_B);
				em.emit_alu_core_masked(*alu, *w, live_flags);
				if *alu != 7 { em.w.lget(L_TMP_R); em.emit_set_reg(*dst, *w); }
				count_acc += 1;
			}
			Instr::AluRI { op: alu, dst, imm, w } => {
				em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_A);
				em.w.u32c(*imm); em.w.lset(L_TMP_B);
				em.emit_alu_core_masked(*alu, *w, live_flags);
				if *alu != 7 { em.w.lget(L_TMP_R); em.emit_set_reg(*dst, *w); }
				count_acc += 1;
			}
			Instr::AluRM { op: alu, dst, m, seg, w } => {
				if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_load_const_mem(va, *w, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.emit_load_mem(*w, cur, 0);
				}
				em.w.lset(L_TMP_B);
				em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_A);
				em.emit_alu_core_masked(*alu, *w, live_flags);
				if *alu != 7 { em.w.lget(L_TMP_R); em.emit_set_reg(*dst, *w); }
				count_acc += 1;
			}
			Instr::AluMR { op: alu, m, seg, src, w } => {
				let off = if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_resolve_const_page_base(va, *alu != 7, cur, 0);
					em.w.lset(L_PHYS);
					va & 0xFFF
				} else {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(*w, *alu != 7, cur, 0);
					0
				};
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(off), 2 => em.w.load16u(off), _ => em.w.load32_u1(off) }
				em.w.lset(L_TMP_A);
				em.emit_get_reg(*src, *w); em.w.lset(L_TMP_B);
				em.emit_alu_core_masked(*alu, *w, live_flags);
				if *alu != 7 {
					em.w.lget(L_PHYS);
					em.w.lget(L_TMP_R);
					match *w { 1 => em.w.store8(off), 2 => em.w.store16(off), _ => em.w.store32_u1(off) }
				}
				count_acc += 1;
			}
			Instr::AluMI { op: alu, m, seg, imm, w } => {
				let off = if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_resolve_const_page_base(va, *alu != 7, cur, 0);
					em.w.lset(L_PHYS);
					va & 0xFFF
				} else {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(*w, *alu != 7, cur, 0);
					0
				};
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(off), 2 => em.w.load16u(off), _ => em.w.load32_u1(off) }
				em.w.lset(L_TMP_A);
				em.w.u32c(*imm); em.w.lset(L_TMP_B);
				em.emit_alu_core_masked(*alu, *w, live_flags);
				if *alu != 7 {
					em.w.lget(L_PHYS);
					em.w.lget(L_TMP_R);
					match *w { 1 => em.w.store8(off), 2 => em.w.store16(off), _ => em.w.store32_u1(off) }
				}
				count_acc += 1;
			}
			Instr::TestRR { dst, src, w } => {
				if (live_flags & FLAG_LOGIC) != 0 {
					em.emit_get_reg(*dst, *w);
					em.emit_get_reg(*src, *w);
					em.w.u8(op::I32_AND);
					em.w.lset(L_TMP_R);
					em.emit_flags_logic_masked(*w, live_flags);
				}
				count_acc += 1;
			}
			Instr::TestRI { dst, imm, w } => {
				if (live_flags & FLAG_LOGIC) != 0 {
					em.emit_get_reg(*dst, *w);
					em.w.u32c(*imm);
					em.w.u8(op::I32_AND);
					em.w.lset(L_TMP_R);
					em.emit_flags_logic_masked(*w, live_flags);
				}
				count_acc += 1;
			}
			Instr::TestRM { dst, m, seg, w } => {
				if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_load_const_mem(va, *w, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.emit_load_mem(*w, cur, 0);
				}
				em.emit_get_reg(*dst, *w);
				em.w.u8(op::I32_AND);
				em.w.lset(L_TMP_R);
				em.emit_flags_logic_masked(*w, live_flags);
				count_acc += 1;
			}
			Instr::TestMI { m, seg, imm, w } => {
				if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_load_const_mem(va, *w, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.emit_load_mem(*w, cur, 0);
				}
				em.w.u32c(*imm);
				em.w.u8(op::I32_AND);
				em.w.lset(L_TMP_R);
				em.emit_flags_logic_masked(*w, live_flags);
				count_acc += 1;
			}
			Instr::IncDecR { is_inc, dst, w } => {
				em.emit_get_reg(*dst, *w);
				em.w.ltee(L_TMP_A);
				em.w.i32c(if *is_inc { 1 } else { -1 });
				em.w.u8(op::I32_ADD);
				em.w.lset(L_TMP_R);
				em.emit_flags_inc_dec_masked(*is_inc, *w, live_flags);
				em.w.lget(L_TMP_R);
				em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::IncDecM { is_inc, m, seg, w } => {
				let off = if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_resolve_const_page_base(va, true, cur, 0);
					em.w.lset(L_PHYS);
					va & 0xFFF
				} else {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(*w, true, cur, 0);
					0
				};
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(off), 2 => em.w.load16u(off), _ => em.w.load32_u1(off) }
				em.w.ltee(L_TMP_A);
				em.w.i32c(if *is_inc { 1 } else { -1 });
				em.w.u8(op::I32_ADD);
				em.w.lset(L_TMP_R);
				em.emit_flags_inc_dec_masked(*is_inc, *w, live_flags);
				em.w.lget(L_PHYS);
				em.w.lget(L_TMP_R);
				match *w { 1 => em.w.store8(off), 2 => em.w.store16(off), _ => em.w.store32_u1(off) }
				count_acc += 1;
			}
			Instr::NegNotR { is_neg, dst, w } => {
				if *is_neg {
					em.w.i32c(0); em.w.lset(L_TMP_A);
					em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_B);
					em.emit_alu_core(5, *w);
					em.w.lget(L_TMP_R); em.emit_set_reg(*dst, *w);
				} else {
					em.emit_get_reg(*dst, *w);
					em.w.u32c(0xFFFF_FFFF);
					em.w.u8(op::I32_XOR);
					em.emit_set_reg(*dst, *w);
				}
				count_acc += 1;
			}
			Instr::NegNotM { is_neg, m, seg, w } => {
				let off = if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_resolve_const_page_base(va, true, cur, 0);
					em.w.lset(L_PHYS);
					va & 0xFFF
				} else {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(*w, true, cur, 0);
					0
				};
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(off), 2 => em.w.load16u(off), _ => em.w.load32_u1(off) }
				if *is_neg {
					em.w.lset(L_TMP_B);
					em.w.i32c(0); em.w.lset(L_TMP_A);
					em.emit_alu_core(5, *w);
				} else {
					em.w.u32c(0xFFFF_FFFF);
					em.w.u8(op::I32_XOR);
					em.w.lset(L_TMP_R);
				}
				em.w.lget(L_PHYS);
				em.w.lget(L_TMP_R);
				match *w { 1 => em.w.store8(off), 2 => em.w.store16(off), _ => em.w.store32_u1(off) }
				count_acc += 1;
			}
			Instr::ShiftRI { sh, dst, imm, w } => {
				em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_A);
				em.w.u32c(*imm as u32); em.w.lset(L_TMP_B);
				em.emit_shift_core(*sh, *w, L_TMP_B);
				em.w.lget(L_TMP_R); em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::ShiftRC { sh, dst, w } => {
				em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_A);
				em.w.lget(L_ECX); em.w.lset(L_TMP_B);
				em.emit_shift_core(*sh, *w, L_TMP_B);
				em.w.lget(L_TMP_R); em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::ShiftMI { sh, m, seg, imm, w } => {
				let off = if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_resolve_const_page_base(va, true, cur, 0);
					em.w.lset(L_PHYS);
					va & 0xFFF
				} else {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(*w, true, cur, 0);
					0
				};
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(off), 2 => em.w.load16u(off), _ => em.w.load32_u1(off) }
				em.w.lset(L_TMP_A);
				em.w.u32c(*imm as u32); em.w.lset(L_TMP_B);
				em.emit_shift_core(*sh, *w, L_TMP_B);
				em.w.lget(L_PHYS);
				em.w.lget(L_TMP_R);
				match *w { 1 => em.w.store8(off), 2 => em.w.store16(off), _ => em.w.store32_u1(off) }
				count_acc += 1;
			}
			Instr::ShiftMC { sh, m, seg, w } => {
				let off = if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_resolve_const_page_base(va, true, cur, 0);
					em.w.lset(L_PHYS);
					va & 0xFFF
				} else {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(*w, true, cur, 0);
					0
				};
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(off), 2 => em.w.load16u(off), _ => em.w.load32_u1(off) }
				em.w.lset(L_TMP_A);
				em.w.lget(L_ECX); em.w.lset(L_TMP_B);
				em.emit_shift_core(*sh, *w, L_TMP_B);
				em.w.lget(L_PHYS);
				em.w.lget(L_TMP_R);
				match *w { 1 => em.w.store8(off), 2 => em.w.store16(off), _ => em.w.store32_u1(off) }
				count_acc += 1;
			}
			Instr::ShldShrdRI { is_right, dst, src, imm } => {
				em.w.lget(WasmBuf::reg_local(*dst)); em.w.lset(L_TMP_A);
				em.w.lget(WasmBuf::reg_local(*src)); em.w.lset(L_TMP_B);
				em.w.u32c(*imm as u32); em.w.lset(L_TMP_C);
				em.emit_shld_shrd_core(*is_right);
				em.w.lget(L_TMP_R); em.w.lset(WasmBuf::reg_local(*dst));
				count_acc += 1;
			}
			Instr::ShldShrdRC { is_right, dst, src } => {
				em.w.lget(WasmBuf::reg_local(*dst)); em.w.lset(L_TMP_A);
				em.w.lget(WasmBuf::reg_local(*src)); em.w.lset(L_TMP_B);
				em.w.lget(L_ECX); em.w.lset(L_TMP_C);
				em.emit_shld_shrd_core(*is_right);
				em.w.lget(L_TMP_R); em.w.lset(WasmBuf::reg_local(*dst));
				count_acc += 1;
			}
			Instr::BtRI { op: bt_op, dst, imm, w } => {
				em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_A);
				em.w.u32c(*imm as u32); em.w.lset(L_TMP_B);
				em.emit_bt_core(*bt_op, *w);
				if *bt_op != 4 {
					em.w.lget(L_TMP_R); em.emit_set_reg(*dst, *w);
				}
				count_acc += 1;
			}
			Instr::BtRR { op: bt_op, dst, bit_reg, w } => {
				em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_A);
				em.emit_get_reg(*bit_reg, *w); em.w.lset(L_TMP_B);
				em.emit_bt_core(*bt_op, *w);
				if *bt_op != 4 {
					em.w.lget(L_TMP_R); em.emit_set_reg(*dst, *w);
				}
				count_acc += 1;
			}
			Instr::BtMI { op: bt_op, m, seg, imm, w } => {
				let off = if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_resolve_const_page_base(va, *bt_op != 4, cur, 0);
					em.w.lset(L_PHYS);
					va & 0xFFF
				} else {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(*w, *bt_op != 4, cur, 0);
					0
				};
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(off), 2 => em.w.load16u(off), _ => em.w.load32_u1(off) }
				em.w.lset(L_TMP_A);
				em.w.u32c(*imm as u32); em.w.lset(L_TMP_B);
				em.emit_bt_core(*bt_op, *w);
				if *bt_op != 4 {
					em.w.lget(L_PHYS);
					em.w.lget(L_TMP_R);
					match *w { 1 => em.w.store8(off), 2 => em.w.store16(off), _ => em.w.store32_u1(off) }
				}
				count_acc += 1;
			}
			Instr::BtMR { op: bt_op, m, seg, bit_reg } => {
				// Exact signed bit-offset byte addressing: byte_addr = ea + (bit_reg >>s 3), bit = bit_reg & 7
				em.emit_ea(m, *seg);
				em.w.lget(L_ADDR);
				em.w.lget(WasmBuf::reg_local(*bit_reg));
				em.w.u32c(3);
				em.w.u8(op::I32_SHR_S);
				em.w.u8(op::I32_ADD);
				em.w.lset(L_ADDR);
				em.emit_resolve_addr(1, *bt_op != 4, cur, 0);
				em.w.lget(L_PHYS);
				em.w.load8u(0);
				em.w.lset(L_TMP_A);
				em.w.lget(WasmBuf::reg_local(*bit_reg));
				em.w.u32c(7);
				em.w.u8(op::I32_AND);
				em.w.lset(L_TMP_B);
				em.emit_bt_core(*bt_op, 1);
				if *bt_op != 4 {
					em.w.lget(L_PHYS);
					em.w.lget(L_TMP_R);
					em.w.store8(0);
				}
				count_acc += 1;
			}
			Instr::BswapR { dst } => {
				let l = WasmBuf::reg_local(*dst);
				em.w.lget(l); em.w.u32c(24); em.w.u8(op::I32_SHL);
				em.w.lget(l); em.w.u32c(0xFF00); em.w.u8(op::I32_AND); em.w.u32c(8); em.w.u8(op::I32_SHL);
				em.w.u8(op::I32_OR);
				em.w.lget(l); em.w.u32c(0xFF0000); em.w.u8(op::I32_AND); em.w.u32c(8); em.w.u8(op::I32_SHR_U);
				em.w.u8(op::I32_OR);
				em.w.lget(l); em.w.u32c(24); em.w.u8(op::I32_SHR_U);
				em.w.u8(op::I32_OR);
				em.w.lset(l);
				count_acc += 1;
			}
			Instr::ImulRR { dst, src } => {
				em.w.lget(WasmBuf::reg_local(*src));
				em.w.lset(L_TMP_B);
				em.emit_imul32_core(WasmBuf::reg_local(*dst), WasmBuf::reg_local(*dst));
				count_acc += 1;
			}
			Instr::ImulRM { dst, m, seg } => {
				em.emit_ea(m, *seg);
				em.emit_load_mem(4, cur, 0);
				em.w.lset(L_TMP_B);
				em.emit_imul32_core(WasmBuf::reg_local(*dst), WasmBuf::reg_local(*dst));
				count_acc += 1;
			}
			Instr::ImulRRI { dst, src, imm } => {
				em.w.u32c(*imm);
				em.w.lset(L_TMP_B);
				em.emit_imul32_core(WasmBuf::reg_local(*src), WasmBuf::reg_local(*dst));
				count_acc += 1;
			}
			Instr::ImulRMI { dst, m, seg, imm } => {
				em.emit_ea(m, *seg);
				em.emit_load_mem(4, cur, 0);
				em.w.lset(L_TMP_A);
				em.w.u32c(*imm);
				em.w.lset(L_TMP_B);
				em.emit_imul32_core(L_TMP_A, WasmBuf::reg_local(*dst));
				count_acc += 1;
			}
			Instr::DivR { src } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(WasmBuf::reg_local(*src));
				em.w.lset(L_TMP_B);
				em.emit_div32_core(cur);
				count_acc += 1;
			}
			Instr::DivM { m, seg } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.emit_ea(m, *seg);
				em.emit_load_mem(4, cur, 0);
				em.w.lset(L_TMP_B);
				em.emit_div32_core(cur);
				count_acc += 1;
			}
			Instr::MulR { src, signed } => {
				em.w.lget(WasmBuf::reg_local(*src));
				em.w.lset(L_TMP_B);
				em.emit_mul32_core(*signed);
				count_acc += 1;
			}
			Instr::MulM { m, seg, signed } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.emit_ea(m, *seg);
				em.emit_load_mem(4, cur, 0);
				em.w.lset(L_TMP_B);
				em.emit_mul32_core(*signed);
				count_acc += 1;
			}
			Instr::IdivR { src } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(WasmBuf::reg_local(*src));
				em.w.lset(L_TMP_B);
				em.emit_idiv32_core(cur);
				count_acc += 1;
			}
			Instr::IdivM { m, seg } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.emit_ea(m, *seg);
				em.emit_load_mem(4, cur, 0);
				em.w.lset(L_TMP_B);
				em.emit_idiv32_core(cur);
				count_acc += 1;
			}
			Instr::BitScanR { is_bsr, dst, src } => {
				em.w.lget(WasmBuf::reg_local(*src));
				em.w.lset(L_TMP_B);
				em.emit_bitscan32(*is_bsr, *dst);
				count_acc += 1;
			}
			Instr::BitScanM { is_bsr, dst, m, seg } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.emit_ea(m, *seg);
				em.emit_load_mem(4, cur, 0);
				em.w.lset(L_TMP_B);
				em.emit_bitscan32(*is_bsr, *dst);
				count_acc += 1;
			}
			Instr::Cwde { w } => {
				if *w == 2 {
					em.w.lget(L_EAX);
					em.w.u8(op::I32_EXTEND8_S);
					em.emit_set_reg(0, 2);
				} else {
					em.w.lget(L_EAX);
					em.w.u8(op::I32_EXTEND16_S);
					em.w.lset(L_EAX);
				}
				count_acc += 1;
			}
			Instr::Scas { w, rep, repne } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				if !*rep && !*repne {
					if em.is32 {
						em.w.lget(L_EDI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.emit_seg16_addr(0, L_ES_BASE);
					}
					em.emit_load_mem(*w, cur, 0);
					em.w.lset(L_TMP_B);
					em.emit_get_reg(0, *w);
					em.w.lset(L_TMP_A);
					em.emit_alu_core(7, *w);
					em.w.u32c(*w); em.w.i32c(-(*w as i32));
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.u8(op::SELECT); em.w.lget(L_EDI); em.w.u8(op::I32_ADD);
					em.emit_set_reg(7, if em.is32 { 4 } else { 2 });
					count_acc += 1;
				} else {
					// Tight loop for REPE/REPNE SCASB/W/D (eliminates ReactOS ntdll!strcmp/wcslen bails).
					em.w.u8(op::BLOCK); em.w.u8(op::VOID); // $done (depth 1)
					em.w.u8(op::LOOP); em.w.u8(op::VOID);  // $scas_loop (depth 0)
					if em.is32 { em.w.lget(L_ECX); } else { em.w.lget(L_ECX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); }
					em.w.u8(op::I32_EQZ); em.w.u8(op::BR_IF); em.w.uleb(1);
					if em.is32 {
						em.w.lget(L_EDI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.emit_seg16_addr(0, L_ES_BASE);
					}
					em.emit_load_mem(*w, cur, 2);
					em.w.lset(L_TMP_B);
					em.emit_get_reg(0, *w);
					em.w.lset(L_TMP_A);
					em.emit_alu_core(7, *w);
					em.w.u32c(*w); em.w.i32c(-(*w as i32));
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.u8(op::SELECT); em.w.lget(L_EDI); em.w.u8(op::I32_ADD);
					em.emit_set_reg(7, if em.is32 { 4 } else { 2 });
					em.w.lget(L_ECX); em.w.u32c(1); em.w.u8(op::I32_SUB); em.emit_set_reg(1, if em.is32 { 4 } else { 2 });
					em.w.lget(L_INSNS); em.w.u32c(1); em.w.u8(op::I32_ADD); em.w.lset(L_INSNS);
					// Continue if (E)CX != 0 and (REPE ? ZF==1 : ZF==0)
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_ZF); em.w.u8(op::I32_AND);
					if *repne {
						em.w.u8(op::I32_EQZ);
					} else {
						em.w.u32c(0); em.w.u8(op::I32_NE);
					}
					if em.is32 { em.w.lget(L_ECX); } else { em.w.lget(L_ECX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); }
					em.w.u32c(0); em.w.u8(op::I32_NE);
					em.w.u8(op::I32_AND);
					em.w.u8(op::BR_IF); em.w.uleb(0);
					em.w.u8(op::END); // $scas_loop
					em.w.u8(op::END); // $done
				}
			}
			Instr::Cmps { w, rep, repne } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				let emit_cmps_step = |em: &mut Emitter, extra_depth: u32| {
					if em.is32 {
						em.w.lget(L_ESI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_ESI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.emit_seg16_addr(3, L_DS_BASE);
					}
					em.emit_load_mem(*w, cur, extra_depth);
					em.w.lset(L_TMP_C);
					if em.is32 {
						em.w.lget(L_EDI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.emit_seg16_addr(0, L_ES_BASE);
					}
					em.emit_load_mem(*w, cur, extra_depth);
					em.w.lset(L_TMP_B);
					em.w.lget(L_TMP_C); em.w.lset(L_TMP_A);
					em.emit_alu_core(7, *w);
					let reg_w = if em.is32 { 4 } else { 2 };
					em.w.u32c(*w); em.w.i32c(-(*w as i32));
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.u8(op::SELECT); em.w.lset(L_TMP_D);
					em.w.lget(L_ESI); em.w.lget(L_TMP_D); em.w.u8(op::I32_ADD); em.emit_set_reg(6, reg_w);
					em.w.lget(L_EDI); em.w.lget(L_TMP_D); em.w.u8(op::I32_ADD); em.emit_set_reg(7, reg_w);
				};
				if !*rep && !*repne {
					emit_cmps_step(em, 0);
					count_acc += 1;
				} else {
					em.w.u8(op::BLOCK); em.w.u8(op::VOID); // $done (depth 1)
					em.w.u8(op::LOOP); em.w.u8(op::VOID);  // $cmps_loop (depth 0)
					if em.is32 { em.w.lget(L_ECX); } else { em.w.lget(L_ECX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); }
					em.w.u8(op::I32_EQZ); em.w.u8(op::BR_IF); em.w.uleb(1);
					emit_cmps_step(em, 2);
					em.w.lget(L_ECX); em.w.u32c(1); em.w.u8(op::I32_SUB); em.emit_set_reg(1, if em.is32 { 4 } else { 2 });
					em.w.lget(L_INSNS); em.w.u32c(1); em.w.u8(op::I32_ADD); em.w.lset(L_INSNS);
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_ZF); em.w.u8(op::I32_AND);
					if *repne {
						em.w.u8(op::I32_EQZ);
					} else {
						em.w.u32c(0); em.w.u8(op::I32_NE);
					}
					if em.is32 { em.w.lget(L_ECX); } else { em.w.lget(L_ECX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); }
					em.w.u32c(0); em.w.u8(op::I32_NE);
					em.w.u8(op::I32_AND);
					em.w.u8(op::BR_IF); em.w.uleb(0);
					em.w.u8(op::END); // $cmps_loop
					em.w.u8(op::END); // $done
				}
			}
			Instr::InImm { port, w } => {
				em.w.u32c(*port);
				em.w.u32c(*w);
				em.w.call(IMP_IO_IN);
				em.emit_set_reg(0, *w);
				count_acc += 1;
			}
			Instr::OutImm { port, w, next_eip } => {
				em.w.u32c(*port);
				em.emit_get_reg(0, *w);
				em.w.u32c(*w);
				em.w.call(IMP_IO_OUT);
				em.w.lset(L_TMP_A);
				count_acc += 1;
				flush_budget(em, &mut count_acc, *next_eip, EXIT_BUDGET);
				// Bit 0 exits unconditionally (state change or NMI); bit 1 exits only when live IF=1.
				em.w.lget(L_TMP_A); em.w.u32c(1); em.w.u8(op::I32_AND);
				em.w.lget(L_TMP_A); em.w.u32c(2); em.w.u8(op::I32_AND); em.w.i32c(0); em.w.u8(op::I32_NE);
				em.w.lget(L_EFLAGS); em.w.u32c(FLAG_IF); em.w.u8(op::I32_AND); em.w.i32c(0); em.w.u8(op::I32_NE);
				em.w.u8(op::I32_AND);
				em.w.u8(op::I32_OR);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(*next_eip, EXIT_BUDGET, 1);
				em.w.u8(op::END);
			}
			Instr::InDx { w, next_eip } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				// Single-byte i8042 reads (0x60/0x64) dispatch through vibe_jit_io_in (which runs
				// Board::io_read + service() and refreshes irq_pending for 0x60). Keep PIT2 warp
				// port (0x61), multi-byte 0x60/0x64, and VMware backdoor ports on vibe-cpu.
				if *w == 1 {
					em.w.lget(L_EDX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.u32c(0x61); em.w.u8(op::I32_EQ);
				} else {
					em.w.lget(L_EDX); em.w.u32c(0xFFFB); em.w.u8(op::I32_AND);
					em.w.u32c(0x60); em.w.u8(op::I32_EQ);
					em.w.lget(L_EDX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.u32c(0x61); em.w.u8(op::I32_EQ);
					em.w.u8(op::I32_OR);
				}
				// VMware backdoor ports 0x5658/0x5659 mutate EAX..EDI; exit to interpreter before IN.
				if *w == 4 {
					em.w.lget(L_EDX); em.w.u32c(0xFFFE); em.w.u8(op::I32_AND);
					em.w.u32c(0x5658); em.w.u8(op::I32_EQ);
					em.w.u8(op::I32_OR);
				}
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(di.eip, EXIT_BAIL, 1);
				em.w.u8(op::END);
				em.w.lget(L_EDX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
				em.w.u32c(*w);
				em.w.call(IMP_IO_IN);
				em.emit_set_reg(0, *w);
				count_acc += 1;
				if *w == 1 {
					flush_budget(em, &mut count_acc, *next_eip, EXIT_BUDGET);
					// Exit to vibe-cpu if reading 0x60 re-armed IRQ1/IRQ12 while IF=1.
					em.w.lget(L_EDX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.u32c(0x60); em.w.u8(op::I32_EQ);
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_IF); em.w.u8(op::I32_AND); em.w.i32c(0); em.w.u8(op::I32_NE);
					em.w.u8(op::I32_AND);
					em.w.lget(L_STATE); em.w.load32(ST_IRQ_PENDING);
					em.w.u8(op::I32_AND);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(*next_eip, EXIT_BUDGET, 1);
					em.w.u8(op::END);
				}
			}
			Instr::OutDx { w, next_eip } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				// Single-byte PIC writes (EOI 0x20/0xA0 and IMR 0x21/0xA1) go through vibe_jit_io_out,
				// which runs Board::io_write + service() and updates irq_pending. Keep i8042 writes
				// (0x60/0x64) and multi-byte PIC writes on vibe-cpu.
				if *w == 1 {
					em.w.lget(L_EDX); em.w.u32c(0xFFFB); em.w.u8(op::I32_AND);
					em.w.u32c(0x60); em.w.u8(op::I32_EQ);
				} else {
					em.w.lget(L_EDX); em.w.u32c(0xFFFE); em.w.u8(op::I32_AND);
					em.w.u32c(0x20); em.w.u8(op::I32_EQ);
					em.w.lget(L_EDX); em.w.u32c(0xFFFE); em.w.u8(op::I32_AND);
					em.w.u32c(0xA0); em.w.u8(op::I32_EQ);
					em.w.u8(op::I32_OR);
					em.w.lget(L_EDX); em.w.u32c(0xFFFB); em.w.u8(op::I32_AND);
					em.w.u32c(0x60); em.w.u8(op::I32_EQ);
					em.w.u8(op::I32_OR);
				}
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(di.eip, EXIT_BAIL, 1);
				em.w.u8(op::END);
				em.w.lget(L_EDX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
				em.emit_get_reg(0, *w);
				em.w.u32c(*w);
				em.w.call(IMP_IO_OUT);
				em.w.lset(L_TMP_A);
				count_acc += 1;
				// Flush count_acc before the conditional exit so L_INSNS stays exact.
				flush_budget(em, &mut count_acc, *next_eip, EXIT_BUDGET);
				// Bit 0 exits unconditionally (state change or NMI); bit 1 exits only when live IF=1.
				em.w.lget(L_TMP_A); em.w.u32c(1); em.w.u8(op::I32_AND);
				em.w.lget(L_TMP_A); em.w.u32c(2); em.w.u8(op::I32_AND); em.w.i32c(0); em.w.u8(op::I32_NE);
				em.w.lget(L_EFLAGS); em.w.u32c(FLAG_IF); em.w.u8(op::I32_AND); em.w.i32c(0); em.w.u8(op::I32_NE);
				em.w.u8(op::I32_AND);
				em.w.u8(op::I32_OR);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(*next_eip, EXIT_BUDGET, 1);
				em.w.u8(op::END);
			}
			Instr::XchgRR { a, b, w } => {
				em.emit_get_reg(*a, *w); em.w.lset(L_TMP_A);
				em.emit_get_reg(*b, *w); em.emit_set_reg(*a, *w);
				em.w.lget(L_TMP_A); em.emit_set_reg(*b, *w);
				count_acc += 1;
			}
			Instr::XchgMR { m, seg, reg, w } => {
				em.emit_ea(m, *seg);
				em.emit_resolve_addr(*w, true, cur, 0);
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(0), 2 => em.w.load16u(0), _ => em.w.load32_u1(0) }
				em.w.lset(L_TMP_A);
				em.emit_get_reg(*reg, *w); em.w.lset(L_TMP_B);
				em.w.lget(L_PHYS); em.w.lget(L_TMP_B);
				match *w { 1 => em.w.store8(0), 2 => em.w.store16(0), _ => em.w.store32_u1(0) }
				em.w.lget(L_TMP_A); em.emit_set_reg(*reg, *w);
				count_acc += 1;
			}
			Instr::XaddRR { dst, src, w } => {
				em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_A);
				em.emit_get_reg(*src, *w); em.w.lset(L_TMP_B);
				em.emit_alu_core(0, *w); // ADD
				// Save sum before emit_set_reg, which clobbers L_TMP_R for 8/16-bit writes.
				em.w.lget(L_TMP_R); em.w.lset(L_TMP_B);
				em.w.lget(L_TMP_A); em.emit_set_reg(*src, *w);
				em.w.lget(L_TMP_B); em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::XaddMR { m, seg, src, w } => {
				em.emit_ea(m, *seg);
				em.emit_resolve_addr(*w, true, cur, 0);
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(0), 2 => em.w.load16u(0), _ => em.w.load32_u1(0) }
				em.w.lset(L_TMP_A);
				em.emit_get_reg(*src, *w); em.w.lset(L_TMP_B);
				em.emit_alu_core(0, *w); // ADD
				em.w.lget(L_PHYS); em.w.lget(L_TMP_R);
				match *w { 1 => em.w.store8(0), 2 => em.w.store16(0), _ => em.w.store32_u1(0) }
				em.w.lget(L_TMP_A); em.emit_set_reg(*src, *w);
				count_acc += 1;
			}
			Instr::CmpxchgRR { dst, src, w } => {
				let mask = width_mask(*w);
				em.emit_get_reg(0, *w); em.w.lset(L_TMP_A); // AL/AX/EAX
				em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_B); // dst
				em.emit_alu_core(5, *w); // CMP EAX, dst
				// if (EAX == dst) dst = src; else EAX = dst;
				em.w.lget(L_TMP_A); em.w.u32c(mask); em.w.u8(op::I32_AND);
				em.w.lget(L_TMP_B); em.w.u32c(mask); em.w.u8(op::I32_AND);
				em.w.u8(op::I32_EQ);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_get_reg(*src, *w); em.emit_set_reg(*dst, *w);
				em.w.u8(op::ELSE);
				em.w.lget(L_TMP_B); em.emit_set_reg(0, *w);
				em.w.u8(op::END);
				count_acc += 1;
			}
			Instr::PushFsGs { is_gs, w } => {
				let off = if *is_gs { ST_GS_SEL } else { ST_FS_SEL };
				em.w.lget(L_STATE); em.w.load32(off); em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_store_mem(*w, L_TMP_A, cur, 0);
				if em.is32 {
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.emit_set_reg(4, 2);
				}
				count_acc += 1;
			}
			Instr::PushSeg { sreg, w } => {
				let off = match *sreg {
					0 => ST_ES_SEL,
					1 => ST_CS_SEL,
					2 => ST_SS_SEL,
					_ => ST_DS_SEL,
				};
				em.w.lget(L_STATE); em.w.load32(off); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_store_mem(*w, L_TMP_A, cur, 0);
				if em.is32 {
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.emit_set_reg(4, 2);
				}
				count_acc += 1;
			}
			Instr::PopSeg { sreg, w } => {
				// Unified ES/DS/FS/GS pop: keeps sci-winxp's verified 2-slot fs_cur/fs_alt
				// fast path + null->null skip ahead of IMP_LOAD_SEG for FS/GS, and routes
				// cache misses plus ES/DS through IMP_LOAD_SEG so hidden descriptor caches
				// always reload cleanly (safe on WinCE 4.20 0x80bd7140).
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				if em.is32 {
					em.w.lget(L_ESP); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_load_mem(*w, cur, 0);
				em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lset(L_TMP_A);
				if *sreg == 4 || *sreg == 5 {
					let (sel_off, base_off, alt_sel_off, alt_base_off, alt_val_off, cur_val_off, base_local, dirty_bit) =
						if *sreg == 5 {
							(ST_GS_SEL, ST_GS_BASE, ST_GS_ALT_SEL, ST_GS_ALT_BASE, ST_GS_ALT_VALID, ST_GS_CUR_VALID, L_GS_BASE, 2u32)
						} else {
							(ST_FS_SEL, ST_FS_BASE, ST_FS_ALT_SEL, ST_FS_ALT_BASE, ST_FS_ALT_VALID, ST_FS_CUR_VALID, L_FS_BASE, 1u32)
						};
					em.w.lget(L_TMP_A); em.w.lget(L_STATE); em.w.load32(sel_off); em.w.u8(op::I32_EQ);
					em.w.lget(L_STATE); em.w.load32(cur_val_off); em.w.u8(op::I32_AND);
					if em.is32 || em.pm16 {
						// Null->null selector pop never reads GDT/LDT, so stay in JIT even if cur_valid was cleared.
						// Only valid in protected mode; real mode/V86 selectors 0x0000..=0x0003 have distinct bases.
						em.w.lget(L_TMP_A); em.w.lget(L_STATE); em.w.load32(sel_off); em.w.u8(op::I32_OR);
						em.w.u32c(0xFFFC); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
						em.w.u8(op::I32_OR);
					}
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.emit_set_reg(4, if em.is32 { 4 } else { 2 });
					em.w.u8(op::ELSE);
					em.w.lget(L_TMP_A); em.w.lget(L_STATE); em.w.load32(alt_sel_off); em.w.u8(op::I32_EQ);
					em.w.lget(L_STATE); em.w.load32(alt_val_off); em.w.u8(op::I32_AND);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.w.lget(L_STATE); em.w.load32(sel_off); em.w.lset(L_TMP_B);
					em.w.lget(L_STATE); em.w.load32(base_off); em.w.lset(L_TMP_C);
					em.w.lget(L_STATE); em.w.load32(cur_val_off); em.w.lset(L_TMP_D);
					em.w.lget(L_STATE); em.w.lget(L_TMP_A); em.w.store32(sel_off);
					em.w.lget(L_STATE); em.w.lget(L_STATE); em.w.load32(alt_base_off); em.w.ltee(base_local); em.w.store32(base_off);
					em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(cur_val_off);
					em.w.lget(L_STATE); em.w.lget(L_TMP_B); em.w.store32(alt_sel_off);
					em.w.lget(L_STATE); em.w.lget(L_TMP_C); em.w.store32(alt_base_off);
					em.w.lget(L_STATE); em.w.lget(L_TMP_D); em.w.store32(alt_val_off);
					em.w.lget(L_STATE); em.w.lget(L_STATE); em.w.load32(ST_FS_GS_DIRTY); em.w.u32c(dirty_bit); em.w.u8(op::I32_OR); em.w.store32(ST_FS_GS_DIRTY);
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.emit_set_reg(4, if em.is32 { 4 } else { 2 });
					em.w.u8(op::ELSE);
					// Cache miss or invalidated GDT: reload via IMP_LOAD_SEG; bail with ESP untouched on fault.
					em.w.u32c(*sreg as u32);
					em.w.lget(L_TMP_A);
					em.w.call(IMP_LOAD_SEG);
					em.w.u8(op::I32_EQZ);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(cur, EXIT_BAIL, 3);
					em.w.u8(op::END);
					em.w.lget(L_STATE); em.w.load32(base_off); em.w.lset(base_local);
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.emit_set_reg(4, if em.is32 { 4 } else { 2 });
					em.w.u8(op::END);
					em.w.u8(op::END);
				} else {
					// ES/DS pop: bail with ESP untouched on fault, null, or invalid descriptor.
					em.w.u32c(*sreg as u32);
					em.w.lget(L_TMP_A);
					em.w.call(IMP_LOAD_SEG);
					em.w.u8(op::I32_EQZ);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(cur, EXIT_BAIL, 1);
					em.w.u8(op::END);
					if em.pm16 || !em.is32 {
						if *sreg == 0 {
							em.w.lget(L_STATE); em.w.load32(ST_ES_BASE); em.w.lset(L_ES_BASE);
						} else {
							em.w.lget(L_STATE); em.w.load32(ST_DS_BASE); em.w.lset(L_DS_BASE);
						}
					}
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.emit_set_reg(4, if em.is32 { 4 } else { 2 });
				}
				count_acc += 1;
			}
			Instr::MovToSeg { sreg, src } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.u32c(*sreg as u32);
				em.emit_get_reg(*src, 2);
				em.w.call(IMP_LOAD_SEG);
				em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(cur, EXIT_BAIL, 1);
				em.w.u8(op::END);
				if *sreg == 4 {
					em.w.lget(L_STATE); em.w.load32(ST_FS_BASE); em.w.lset(L_FS_BASE);
				} else if *sreg == 5 {
					em.w.lget(L_STATE); em.w.load32(ST_GS_BASE); em.w.lset(L_GS_BASE);
				} else if (em.pm16 || !em.is32) && *sreg == 0 {
					em.w.lget(L_STATE); em.w.load32(ST_ES_BASE); em.w.lset(L_ES_BASE);
				} else if (em.pm16 || !em.is32) && *sreg == 3 {
					em.w.lget(L_STATE); em.w.load32(ST_DS_BASE); em.w.lset(L_DS_BASE);
				}
				count_acc += 1;
			}
			Instr::Cmpxchg8bM { m, seg } => {
				// 64-bit compare-and-exchange (EDX:EAX vs [mem], swap with ECX:EBX, sets ZF).
				// Resolves 8 bytes on a single page cleanly (cross-page bails to interpreter).
				em.emit_ea(m, *seg);
				em.emit_resolve_addr(8, true, cur, 0);
				em.w.lget(L_PHYS);
				em.w.load32_u1(0);
				em.w.lset(L_TMP_A); // lo = [mem]
				em.w.lget(L_PHYS);
				em.w.load32_u1(4);
				em.w.lset(L_TMP_B); // hi = [mem+4]
				em.w.lget(L_TMP_A);
				em.w.lget(L_EAX);
				em.w.u8(op::I32_EQ);
				em.w.lget(L_TMP_B);
				em.w.lget(L_EDX);
				em.w.u8(op::I32_EQ);
				em.w.u8(op::I32_AND);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				// Match: store ECX:EBX and set ZF=1
				em.w.lget(L_PHYS); em.w.lget(L_EBX); em.w.store32_u1(0);
				em.w.lget(L_PHYS); em.w.lget(L_ECX); em.w.store32_u1(4);
				em.w.lget(L_EFLAGS); em.w.u32c(FLAG_ZF); em.w.u8(op::I32_OR); em.w.lset(L_EFLAGS);
				em.w.u8(op::ELSE);
				// Mismatch: load [mem] into EDX:EAX and clear ZF
				em.w.lget(L_TMP_A); em.w.lset(L_EAX);
				em.w.lget(L_TMP_B); em.w.lset(L_EDX);
				em.w.lget(L_EFLAGS); em.w.u32c(!FLAG_ZF); em.w.u8(op::I32_AND); em.w.lset(L_EFLAGS);
				em.w.u8(op::END);
				count_acc += 1;
			}
			Instr::CmpxchgMR { m, seg, src, w } => {
				let mask = width_mask(*w);
				em.emit_ea(m, *seg);
				em.emit_resolve_addr(*w, true, cur, 0);
				em.emit_get_reg(0, *w); em.w.lset(L_TMP_A); // AL/AX/EAX
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(0), 2 => em.w.load16u(0), _ => em.w.load32_u1(0) }
				em.w.lset(L_TMP_B); // [mem]
				em.emit_alu_core(5, *w); // CMP EAX, [mem]
				em.w.lget(L_TMP_A); em.w.u32c(mask); em.w.u8(op::I32_AND);
				em.w.lget(L_TMP_B); em.w.u32c(mask); em.w.u8(op::I32_AND);
				em.w.u8(op::I32_EQ);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.w.lget(L_PHYS); em.emit_get_reg(*src, *w);
				match *w { 1 => em.w.store8(0), 2 => em.w.store16(0), _ => em.w.store32_u1(0) }
				em.w.u8(op::ELSE);
				em.w.lget(L_TMP_B); em.emit_set_reg(0, *w);
				em.w.u8(op::END);
				count_acc += 1;
			}
			Instr::PushR { src, w } => {
				em.emit_get_reg(*src, *w); em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_store_mem(*w, L_TMP_A, cur, 0);
				if em.is32 {
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.emit_set_reg(4, 2);
				}
				count_acc += 1;
			}
			Instr::PushI { imm, w } => {
				em.w.u32c(*imm); em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_store_mem(*w, L_TMP_A, cur, 0);
				if em.is32 {
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.emit_set_reg(4, 2);
				}
				count_acc += 1;
			}
			Instr::PushM { m, seg, w } => {
				if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.emit_load_const_mem(va, *w, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.emit_load_mem(*w, cur, 0);
				}
				em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_store_mem(*w, L_TMP_A, cur, 0);
				if em.is32 {
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.emit_set_reg(4, 2);
				}
				count_acc += 1;
			}
			Instr::PopM { m, seg, w } => {
				if em.is32 {
					em.w.lget(L_ESP); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_load_mem(*w, cur, 0);
				em.w.lset(L_TMP_A);
				// Compute EA using post-incremented ESP per x86 spec, but keep original ESP
				// until store completes so EXIT_SMC / TLB_MISS retry never double-pops the stack.
				em.w.lget(L_ESP); em.w.lset(L_TMP_B);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.emit_set_reg(4, 2);
				}
				if let Some(va) = em.const_disp_va(m, *seg, *w) {
					em.w.lget(L_TMP_B); em.w.lset(L_ESP);
					em.emit_store_const_mem(va, *w, L_TMP_A, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.w.lget(L_TMP_B); em.w.lset(L_ESP);
					em.emit_store_mem(*w, L_TMP_A, cur, 0);
				}
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.emit_set_reg(4, 2);
				}
				count_acc += 1;
			}
			Instr::Leave { w } => {
				if em.is32 {
					em.w.lget(L_EBP); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_EBP); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_load_mem(*w, cur, 0);
				em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_EBP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_EBP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.emit_set_reg(4, 2);
				}
				em.w.lget(L_TMP_A); em.emit_set_reg(5, *w);
				count_acc += 1;
			}
			Instr::PopR { dst, w } => {
				if em.is32 {
					em.w.lget(L_ESP); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_load_mem(*w, cur, 0);
				em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.emit_set_reg(4, 2);
				}
				em.w.lget(L_TMP_A); em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::SetccR { cc, dst } => {
				em.emit_cc(*cc);
				em.emit_set_reg(*dst, 1);
				count_acc += 1;
			}
			Instr::SetccM { cc, m, seg } => {
				em.emit_cc(*cc);
				em.w.lset(L_TMP_A);
				if let Some(va) = em.const_disp_va(m, *seg, 1) {
					em.emit_store_const_mem(va, 1, L_TMP_A, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.emit_store_mem(1, L_TMP_A, cur, 0);
				}
				count_acc += 1;
			}
			Instr::CmovccRR { cc, dst, src } => {
				em.w.lget(WasmBuf::reg_local(*src));
				em.w.lget(WasmBuf::reg_local(*dst));
				em.emit_cc(*cc);
				em.w.u8(op::SELECT);
				em.w.lset(WasmBuf::reg_local(*dst));
				count_acc += 1;
			}
			Instr::CmovccRM { cc, dst, m, seg } => {
				// Load unconditionally to preserve x86 fault semantics on CMOVcc mem.
				em.emit_ea(m, *seg);
				em.emit_load_mem(4, cur, 0);
				em.w.lget(WasmBuf::reg_local(*dst));
				em.emit_cc(*cc);
				em.w.u8(op::SELECT);
				em.w.lset(WasmBuf::reg_local(*dst));
				count_acc += 1;
			}
			Instr::Clc => { em.w.lget(L_EFLAGS); em.w.u32c(!FLAG_CF); em.w.u8(op::I32_AND); em.w.lset(L_EFLAGS); count_acc += 1; }
			Instr::Stc => { em.w.lget(L_EFLAGS); em.w.u32c(FLAG_CF); em.w.u8(op::I32_OR); em.w.lset(L_EFLAGS); count_acc += 1; }
			Instr::Cmc => { em.w.lget(L_EFLAGS); em.w.u32c(FLAG_CF); em.w.u8(op::I32_XOR); em.w.lset(L_EFLAGS); count_acc += 1; }
			Instr::Cld => { em.w.lget(L_EFLAGS); em.w.u32c(!FLAG_DF); em.w.u8(op::I32_AND); em.w.lset(L_EFLAGS); count_acc += 1; }
			Instr::Std => { em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_OR); em.w.lset(L_EFLAGS); count_acc += 1; }
			Instr::Fwait => {
				// Matches vibe-cpu Wait (#NM when CR0.TS && CR0.MP, #MF when SW.ES && CR0.NE).
				// No compiled instruction modifies CR0 or SW.ES, so wait_ok is invariant per slice.
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE);
				em.w.load32(ST_WAIT_OK);
				em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(di.eip, EXIT_BAIL, 1);
				em.w.u8(op::END);
				count_acc += 1;
			}
			Instr::Cli => { em.w.lget(L_EFLAGS); em.w.u32c(!FLAG_IF); em.w.u8(op::I32_AND); em.w.lset(L_EFLAGS); count_acc += 1; }
			Instr::Sti => {
				em.w.lget(L_EFLAGS); em.w.u32c(FLAG_IF); em.w.u8(op::I32_OR); em.w.lset(L_EFLAGS);
				count_acc += 1;
				let next_is_bail = matches!(block.insns.get(insn_idx + 1).map(|n| &n.instr), Some(Instr::Bail { .. }));
				if next_is_bail {
					// Always yield after STI when followed by an unsupported instruction (e.g. HLT at wince800
					// 0x8022b2f8..0x8022b2f9) so vibe-cpu preserves the 1-insn interrupt shadow cleanly.
					em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MISS_VA);
					flush_budget(em, &mut count_acc, cur.wrapping_add(1), EXIT_BUDGET);
					em.emit_exit(cur.wrapping_add(1), EXIT_BUDGET, 0);
				} else {
					// Yield only when an IRQ is pending or slice budget reached 4096 insns;
					// otherwise stay in JIT and avoid sync_out/vibe_run_ms(1)/sync_in churn.
					flush_budget(em, &mut count_acc, cur.wrapping_add(1), EXIT_BUDGET);
					em.w.lget(L_STATE); em.w.load32(ST_IRQ_PENDING);
					em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
					em.w.u8(op::I32_OR);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					// Signal 1-instruction irq_inhibit shadow via miss_va (unused on EXIT_BUDGET)
					// so vibe-cpu executes the instruction after STI (e.g. ret/hlt) before taking an IRQ.
					em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MISS_VA);
					em.emit_exit(cur.wrapping_add(1), EXIT_BUDGET, 1);
					em.w.u8(op::END);
				}
			}
			Instr::PushCs => {
				em.w.lget(L_STATE); em.w.load32(ST_CS_SEL); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lset(L_TMP_A);
				em.w.lget(L_ESP); em.w.u32c(4); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				em.emit_store_mem(4, L_TMP_A, cur, 0);
				em.w.lget(L_ADDR); em.w.lset(L_ESP);
				count_acc += 1;
			}
			Instr::Pushfd => {
				let w = if em.is32 { 4 } else { 2 };
				em.w.lget(L_EFLAGS); em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(4); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(2); em.w.u8(op::I32_SUB); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				}
				em.emit_store_mem(w, L_TMP_A, cur, 0);
				if em.is32 {
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(2); em.w.u8(op::I32_SUB); em.emit_set_reg(4, 2);
				}
				count_acc += 1;
			}
			Instr::Popfd { w, allow_if, next_eip } => {
				// Mask already stays inside bits 0..11, so w=2 only changes the load width and ESP step.
				let mask = if *allow_if { 0x0CD5 | FLAG_IF } else { 0x0CD5 };
				if em.is32 {
					if *allow_if {
						em.w.lget(L_EFLAGS); em.w.lset(L_TMP_A);
					}
					em.w.lget(L_ESP); em.w.lset(L_ADDR);
					em.emit_load_mem(*w, cur, 0); em.w.u32c(mask); em.w.u8(op::I32_AND);
					em.w.lget(L_EFLAGS); em.w.u32c(!mask); em.w.u8(op::I32_AND);
					em.w.u8(op::I32_OR); em.w.lset(L_EFLAGS);
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
					em.emit_load_mem(*w, cur, 0); em.w.lset(L_TMP_B);
					// Bail before committing flags/SP if 16-bit POPF changes TF (0x0100), IOPL (0x3000), or NT (0x4000).
					flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
					em.w.lget(L_TMP_B); em.w.lget(L_EFLAGS); em.w.u8(op::I32_XOR);
					em.w.u32c(0x7100); em.w.u8(op::I32_AND);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(cur, EXIT_BAIL, 1);
					em.w.u8(op::END);
					if *allow_if {
						em.w.lget(L_EFLAGS); em.w.lset(L_TMP_A);
					}
					em.w.lget(L_TMP_B); em.w.u32c(mask); em.w.u8(op::I32_AND);
					em.w.lget(L_EFLAGS); em.w.u32c(!mask); em.w.u8(op::I32_AND);
					em.w.u8(op::I32_OR); em.w.lset(L_EFLAGS);
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.emit_set_reg(4, 2);
				}
				count_acc += 1;
				if *allow_if {
					// POPFD has no 1-instruction interrupt shadow on x86; yield on IF 0 -> 1
					// only when an IRQ is pending or the slice executed >= 4096 insns.
					flush_budget(em, &mut count_acc, *next_eip, EXIT_BUDGET);
					em.w.lget(L_TMP_A); em.w.u32c(FLAG_IF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_IF); em.w.u8(op::I32_AND); em.w.i32c(0); em.w.u8(op::I32_NE);
					em.w.u8(op::I32_AND);
					em.w.lget(L_STATE); em.w.load32(ST_IRQ_PENDING);
					em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
					em.w.u8(op::I32_OR);
					em.w.u8(op::I32_AND);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(*next_eip, EXIT_BUDGET, 1);
					em.w.u8(op::END);
				}
			}
			Instr::Pushad => {
				// Save original ESP in L_TMP_B; push EAX,ECX,EDX,EBX,orig_ESP,EBP,ESI,EDI
				em.w.lget(L_ESP); em.w.lset(L_TMP_B);
				if em.paging && em.is32 {
					// Guard against page-straddling stacks (and esp < 32 wraparound) so one
					// TLB lookup covers all 8 dwords atomically on miss or SMC.
					// emit_exit flushes em.pending_insns on the cold bail/miss paths.
					em.w.lget(L_TMP_B); em.w.u32c(0xFFF); em.w.u8(op::I32_AND);
					em.w.u32c(32); em.w.u8(op::I32_LT_U);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(cur, EXIT_BAIL, 1);
					em.w.u8(op::END);
					em.w.lget(L_TMP_B); em.w.u32c(32); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
					// width=1 skips the redundant >4092 cross-page check already proven above.
					em.emit_resolve_addr(1, true, cur, 0);
					for i in 0..8u8 {
						let src_loc = if i == 4 { L_TMP_B } else { WasmBuf::reg_local(i) };
						em.w.lget(L_PHYS);
						em.w.lget(src_loc);
						em.w.store32_u1((7 - i as u32) * 4);
					}
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					for i in 0..8u8 {
						let src_loc = if i == 4 { L_TMP_B } else { WasmBuf::reg_local(i) };
						em.w.lget(L_TMP_B); em.w.u32c(((i as u32) + 1) * 4); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
						em.emit_store_mem(4, src_loc, cur, 0);
					}
					em.w.lget(L_TMP_B); em.w.u32c(32); em.w.u8(op::I32_SUB); em.w.lset(L_ESP);
				}
				count_acc += 1;
			}
			Instr::Popad => {
				// Guard against page-straddling stacks when paging is on so a TLB miss cannot
				// leave EDI..ECX partially overwritten before the interpreter re-executes POPAD.
				// emit_exit flushes em.pending_insns on the cold bail/miss paths.
				if em.paging {
					em.w.lget(L_ESP); em.w.u32c(0xFFF); em.w.u8(op::I32_AND);
					em.w.u32c(0xFE0); em.w.u8(op::I32_GT_U);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(cur, EXIT_BAIL, 1);
					em.w.u8(op::END);
				}
				// Pop EDI,ESI,EBP,(skip ESP),EBX,EDX,ECX,EAX
				em.w.lget(L_ESP); em.w.lset(L_TMP_B);
				if em.paging && em.is32 {
					em.w.lget(L_TMP_B); em.w.lset(L_ADDR);
					// width=1 skips the redundant >4092 cross-page check already proven by > 0xFE0.
					em.emit_resolve_addr(1, false, cur, 0);
					for i in (0..8u8).rev() {
						if i == 4 { continue; }
						em.w.lget(L_PHYS);
						em.w.load32_u1((7 - i as u32) * 4);
						em.w.lset(WasmBuf::reg_local(i));
					}
				} else {
					for i in (0..8u8).rev() {
						if i == 4 { continue; }
						em.w.lget(L_TMP_B); em.w.u32c((7 - i as u32) * 4); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
						em.emit_load_mem(4, cur, 0);
						em.w.lset(WasmBuf::reg_local(i));
					}
				}
				em.w.lget(L_TMP_B); em.w.u32c(32); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				count_acc += 1;
			}
			Instr::Lods { w } => {
				if em.is32 {
					em.w.lget(L_ESI); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.emit_seg16_addr(3, L_DS_BASE);
				}
				em.emit_load_mem(*w, cur, 0);
				em.emit_set_reg(0, *w);
				em.w.u32c(*w); em.w.i32c(-(*w as i32));
				em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
				em.w.u8(op::SELECT); em.w.lget(L_ESI); em.w.u8(op::I32_ADD);
				em.emit_set_reg(6, if em.is32 { 4 } else { 2 });
				count_acc += 1;
			}
			Instr::Cdq => {
				em.w.lget(L_EAX); em.w.u32c(31); em.w.u8(op::I32_SHR_S); em.w.lset(L_EDX);
				count_acc += 1;
			}
			Instr::Cwd => {
				// Sign-extend AX (bit 15) into DX while preserving upper 16 bits of EDX.
				em.w.lget(L_EAX);
				em.w.u32c(16); em.w.u8(op::I32_SHL);
				em.w.u32c(31); em.w.u8(op::I32_SHR_S);
				em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
				em.w.lget(L_EDX); em.w.u32c(!0xFFFFu32); em.w.u8(op::I32_AND);
				em.w.u8(op::I32_OR); em.w.lset(L_EDX);
				count_acc += 1;
			}
			Instr::Sahf => {
				// Copy AH[SF:ZF:0:AF:0:PF:1:CF] (mask 0xD5) into low byte of EFLAGS; keep bit 1 = 1.
				em.w.lget(L_EFLAGS); em.w.u32c(!0xD7u32); em.w.u8(op::I32_AND);
				em.w.u32c(0x02); em.w.u8(op::I32_OR);
				em.w.lget(L_EAX); em.w.u32c(8); em.w.u8(op::I32_SHR_U);
				em.w.u32c(0xD5); em.w.u8(op::I32_AND);
				em.w.u8(op::I32_OR); em.w.lset(L_EFLAGS);
				count_acc += 1;
			}
			Instr::Lahf => {
				// Copy EFLAGS[7:0] (with bit 1 set, bits 5 and 3 cleared) into AH.
				em.w.lget(L_EAX); em.w.u32c(!0xFF00u32); em.w.u8(op::I32_AND);
				em.w.lget(L_EFLAGS); em.w.u32c(0xD5); em.w.u8(op::I32_AND);
				em.w.u32c(0x02); em.w.u8(op::I32_OR);
				em.w.u32c(8); em.w.u8(op::I32_SHL);
				em.w.u8(op::I32_OR); em.w.lset(L_EAX);
				count_acc += 1;
			}
			Instr::Xlat { seg } => {
				let base_local = match seg.unwrap_or(3) {
					0 => L_ES_BASE,
					1 => L_CS_BASE,
					2 => L_SS_BASE,
					4 => L_FS_BASE,
					5 => L_GS_BASE,
					_ => L_DS_BASE,
				};
				if em.is32 {
					em.w.lget(L_EBX);
					em.w.lget(L_EAX); em.w.u32c(0xFF); em.w.u8(op::I32_AND);
					em.w.u8(op::I32_ADD);
				} else {
					em.w.lget(L_EBX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.lget(L_EAX); em.w.u32c(0xFF); em.w.u8(op::I32_AND);
					em.w.u8(op::I32_ADD);
					em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
				}
				if em.is32 {
					em.w.lget(base_local);
					em.w.u8(op::I32_ADD);
					em.w.lset(L_ADDR);
				} else {
					em.emit_seg16_addr(seg.unwrap_or(3), base_local);
				}
				em.emit_load_mem(1, cur, 0);
				em.emit_set_reg(0, 1);
				count_acc += 1;
			}
			Instr::RepStos { w, rep } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				if *rep && em.is32 && em.paging {
					// Fast page-chunked REP STOSB/W/D: ONE TLB check per 4 KiB page when DF == 0.
					let w_shift: u32 = match *w { 2 => 1, 4 => 2, _ => 0 };
					em.w.u8(op::BLOCK); em.w.u8(op::VOID); // $outer (depth 1 from $page_loop)
					em.w.u8(op::LOOP); em.w.u8(op::VOID);  // $page_loop (depth 0)
					em.w.lget(L_ECX); em.w.u8(op::I32_EQZ); em.w.br_if(1);
					em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BUDGET, 3); em.w.u8(op::END);
					// Check DF == 0 && (EDI & 0xFFF) <= (4096 - w)
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.lget(L_EDI); em.w.u32c(0xFFF); em.w.u8(op::I32_AND); em.w.u32c(4096 - *w); em.w.u8(op::I32_LE_U);
					em.w.u8(op::I32_AND);
					em.w.u8(op::IF); em.w.u8(op::VOID); // extra_depth = 3
					// chunk = (4096 - (EDI & 0xFFF)) >> w_shift
					em.w.u32c(4096);
					em.w.lget(L_EDI); em.w.u32c(0xFFF); em.w.u8(op::I32_AND);
					em.w.u8(op::I32_SUB);
					if w_shift > 0 { em.w.u32c(w_shift); em.w.u8(op::I32_SHR_U); }
					em.w.lset(L_TMP_C);
					// chunk = min(chunk, ECX)
					em.w.lget(L_ECX); em.w.lget(L_TMP_C); em.w.u8(op::I32_LT_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.w.lget(L_ECX); em.w.lset(L_TMP_C); em.w.u8(op::END);
					// rem_budget = L_MAX - L_INSNS; chunk = min(chunk, rem_budget)
					em.w.lget(L_MAX); em.w.lget(L_INSNS); em.w.u8(op::I32_SUB); em.w.lset(L_TMP_B);
					em.w.lget(L_TMP_B); em.w.lget(L_TMP_C); em.w.u8(op::I32_LT_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.w.lget(L_TMP_B); em.w.lset(L_TMP_C); em.w.u8(op::END);
					// Resolve EDI once for the entire page chunk (SMC-safe via writable TLB)
					em.w.lget(L_EDI); em.w.lset(L_ADDR);
					em.emit_resolve_addr(*w, true, cur, 3);
					em.w.lget(L_PHYS); em.w.lset(L_TMP_D);
					if *w == 4 {
						// Pure WASM MVP i64 splat loop: 2x fewer iterations for REP STOSD.
						em.w.lget(L_EAX); em.w.u8(op::I64_EXTEND_I32_U);
						em.w.ltee(L_I64_A);
						em.w.u8(op::I64_CONST); em.w.sleb64(32); em.w.u8(op::I64_SHL);
						em.w.lget(L_I64_A); em.w.u8(op::I64_OR);
						em.w.lset(L_I64_A);
						em.w.lget(L_TMP_C); em.w.u32c(1); em.w.u8(op::I32_SHR_U); em.w.ltee(L_TMP_B);
						em.w.u8(op::IF); em.w.u8(op::VOID);
						em.w.u8(op::LOOP); em.w.u8(op::VOID);
						em.w.lget(L_TMP_D); em.w.lget(L_I64_A);
						em.w.u8(op::I64_STORE); em.w.u8(0); em.w.uleb(0);
						em.w.lget(L_TMP_D); em.w.u32c(8); em.w.u8(op::I32_ADD); em.w.lset(L_TMP_D);
						em.w.lget(L_TMP_B); em.w.i32c(1); em.w.u8(op::I32_SUB); em.w.ltee(L_TMP_B);
						em.w.br_if(0);
						em.w.u8(op::END);
						em.w.u8(op::END);
						em.w.lget(L_TMP_C); em.w.u32c(1); em.w.u8(op::I32_AND);
						em.w.u8(op::IF); em.w.u8(op::VOID);
						em.w.lget(L_TMP_D); em.w.lget(L_EAX); em.w.store32_u1(0);
						em.w.u8(op::END);
					} else {
						em.w.lget(L_TMP_C); em.w.lset(L_TMP_B); // loop counter
						// Tight inner store loop with zero TLB/budget checks
						em.w.u8(op::LOOP); em.w.u8(op::VOID);
						em.w.lget(L_TMP_D); em.w.lget(L_EAX);
						match *w { 1 => em.w.store8(0), _ => em.w.store16(0) }
						em.w.lget(L_TMP_D); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.w.lset(L_TMP_D);
						em.w.lget(L_TMP_B); em.w.i32c(1); em.w.u8(op::I32_SUB); em.w.ltee(L_TMP_B);
						em.w.br_if(0);
						em.w.u8(op::END);
					}
					// Commit chunk progress
					em.w.lget(L_EDI); em.w.lget(L_TMP_C);
					if w_shift > 0 { em.w.u32c(w_shift); em.w.u8(op::I32_SHL); }
					em.w.u8(op::I32_ADD); em.w.lset(L_EDI);
					em.w.lget(L_ECX); em.w.lget(L_TMP_C); em.w.u8(op::I32_SUB); em.w.lset(L_ECX);
					em.w.lget(L_INSNS); em.w.lget(L_TMP_C); em.w.u8(op::I32_ADD); em.w.lset(L_INSNS);
					em.w.u8(op::ELSE);
					// Single-element fallback (DF == 1 or page-crossing element)
					em.w.lget(L_EDI); em.w.lset(L_ADDR);
					em.emit_store_mem(*w, L_EAX, cur, 3);
					em.w.u32c(*w); em.w.i32c(-(*w as i32));
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.u8(op::SELECT); em.w.lget(L_EDI); em.w.u8(op::I32_ADD); em.w.lset(L_EDI);
					em.w.lget(L_ECX); em.w.i32c(1); em.w.u8(op::I32_SUB); em.w.lset(L_ECX);
					em.w.lget(L_INSNS); em.w.i32c(1); em.w.u8(op::I32_ADD); em.w.lset(L_INSNS);
					em.w.u8(op::END);
					em.w.br(0); // continue $page_loop
					em.w.u8(op::END);
					em.w.u8(op::END);
				} else if *rep {
					// Fast native WASM loop for REP STOSB/W/D (respecting DF and budget!)
					em.w.u8(op::BLOCK); em.w.u8(op::VOID);
					em.w.u8(op::LOOP); em.w.u8(op::VOID);
					if em.is32 {
						em.w.lget(L_ECX);
					} else {
						em.w.lget(L_ECX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					}
					em.w.u8(op::I32_EQZ); em.w.br_if(1);
					em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BUDGET, 3); em.w.u8(op::END);
					if em.is32 {
						em.w.lget(L_EDI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.emit_seg16_addr(0, L_ES_BASE);
					}
					em.emit_store_mem(*w, L_EAX, cur, 2);
					// step EDI by +w or -w depending on DF
					em.w.u32c(*w); em.w.i32c(-(*w as i32));
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.u8(op::SELECT); em.w.lget(L_EDI); em.w.u8(op::I32_ADD); em.emit_set_reg(7, if em.is32 { 4 } else { 2 });
					em.w.lget(L_ECX); em.w.i32c(1); em.w.u8(op::I32_SUB); em.emit_set_reg(1, if em.is32 { 4 } else { 2 });
					em.w.lget(L_INSNS); em.w.i32c(1); em.w.u8(op::I32_ADD); em.w.lset(L_INSNS);
					em.w.br(0);
					em.w.u8(op::END);
					em.w.u8(op::END);
				} else {
					if em.is32 {
						em.w.lget(L_EDI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.emit_seg16_addr(0, L_ES_BASE);
					}
					em.emit_store_mem(*w, L_EAX, cur, 0);
					em.w.u32c(*w); em.w.i32c(-(*w as i32));
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.u8(op::SELECT); em.w.lget(L_EDI); em.w.u8(op::I32_ADD); em.emit_set_reg(7, if em.is32 { 4 } else { 2 });
					count_acc += 1;
				}
			}
			Instr::RepMovs { w, rep } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				if *rep && em.is32 && em.paging {
					// Fast page-chunked REP MOVSB/W/D: ONE src+dst TLB check per 4 KiB page when DF == 0.
					let w_shift: u32 = match *w { 2 => 1, 4 => 2, _ => 0 };
					em.w.u8(op::BLOCK); em.w.u8(op::VOID); // $outer (depth 1 from $page_loop)
					em.w.u8(op::LOOP); em.w.u8(op::VOID);  // $page_loop (depth 0)
					em.w.lget(L_ECX); em.w.u8(op::I32_EQZ); em.w.br_if(1);
					em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BUDGET, 3); em.w.u8(op::END);
					// Check DF == 0 && (ESI & 0xFFF) <= (4096 - w) && (EDI & 0xFFF) <= (4096 - w)
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.lget(L_ESI); em.w.u32c(0xFFF); em.w.u8(op::I32_AND); em.w.u32c(4096 - *w); em.w.u8(op::I32_LE_U);
					em.w.u8(op::I32_AND);
					em.w.lget(L_EDI); em.w.u32c(0xFFF); em.w.u8(op::I32_AND); em.w.u32c(4096 - *w); em.w.u8(op::I32_LE_U);
					em.w.u8(op::I32_AND);
					em.w.u8(op::IF); em.w.u8(op::VOID); // extra_depth = 3
					// src_rem = (4096 - (ESI & 0xFFF)) >> w_shift
					em.w.u32c(4096); em.w.lget(L_ESI); em.w.u32c(0xFFF); em.w.u8(op::I32_AND); em.w.u8(op::I32_SUB);
					if w_shift > 0 { em.w.u32c(w_shift); em.w.u8(op::I32_SHR_U); }
					em.w.lset(L_TMP_C);
					// dst_rem = (4096 - (EDI & 0xFFF)) >> w_shift; chunk = min(src_rem, dst_rem)
					em.w.u32c(4096); em.w.lget(L_EDI); em.w.u32c(0xFFF); em.w.u8(op::I32_AND); em.w.u8(op::I32_SUB);
					if w_shift > 0 { em.w.u32c(w_shift); em.w.u8(op::I32_SHR_U); }
					em.w.lset(L_TMP_B);
					em.w.lget(L_TMP_B); em.w.lget(L_TMP_C); em.w.u8(op::I32_LT_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.w.lget(L_TMP_B); em.w.lset(L_TMP_C); em.w.u8(op::END);
					// chunk = min(chunk, ECX)
					em.w.lget(L_ECX); em.w.lget(L_TMP_C); em.w.u8(op::I32_LT_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.w.lget(L_ECX); em.w.lset(L_TMP_C); em.w.u8(op::END);
					// chunk = min(chunk, L_MAX - L_INSNS)
					em.w.lget(L_MAX); em.w.lget(L_INSNS); em.w.u8(op::I32_SUB); em.w.lset(L_TMP_B);
					em.w.lget(L_TMP_B); em.w.lget(L_TMP_C); em.w.u8(op::I32_LT_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.w.lget(L_TMP_B); em.w.lset(L_TMP_C); em.w.u8(op::END);
					// Resolve src once -> L_TMP_A, dst once -> L_TMP_D (SMC-safe via writable TLB)
					em.w.lget(L_ESI); em.w.lset(L_ADDR);
					em.emit_resolve_addr(*w, false, cur, 3);
					em.w.lget(L_PHYS); em.w.lset(L_TMP_A);
					em.w.lget(L_EDI); em.w.lset(L_ADDR);
					em.emit_resolve_addr(*w, true, cur, 3);
					em.w.lget(L_PHYS); em.w.lset(L_TMP_D);
					em.w.lget(L_TMP_C); em.w.lset(L_TMP_B); // loop counter
					// Tight inner forward copy loop (preserves exact x86 overlap semantics!)
					em.w.u8(op::LOOP); em.w.u8(op::VOID);
					em.w.lget(L_TMP_D);
					em.w.lget(L_TMP_A);
					match *w { 1 => em.w.load8u(0), 2 => em.w.load16u(0), _ => em.w.load32_u1(0) }
					match *w { 1 => em.w.store8(0), 2 => em.w.store16(0), _ => em.w.store32_u1(0) }
					em.w.lget(L_TMP_A); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.w.lset(L_TMP_A);
					em.w.lget(L_TMP_D); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.w.lset(L_TMP_D);
					em.w.lget(L_TMP_B); em.w.i32c(1); em.w.u8(op::I32_SUB); em.w.ltee(L_TMP_B);
					em.w.br_if(0);
					em.w.u8(op::END);
					// Commit chunk progress
					em.w.lget(L_TMP_C);
					if w_shift > 0 { em.w.u32c(w_shift); em.w.u8(op::I32_SHL); }
					em.w.ltee(L_TMP_B);
					em.w.lget(L_ESI); em.w.u8(op::I32_ADD); em.w.lset(L_ESI);
					em.w.lget(L_TMP_B);
					em.w.lget(L_EDI); em.w.u8(op::I32_ADD); em.w.lset(L_EDI);
					em.w.lget(L_ECX); em.w.lget(L_TMP_C); em.w.u8(op::I32_SUB); em.w.lset(L_ECX);
					em.w.lget(L_INSNS); em.w.lget(L_TMP_C); em.w.u8(op::I32_ADD); em.w.lset(L_INSNS);
					em.w.u8(op::ELSE);
					// Single-element fallback (DF == 1 or page-crossing element)
					em.w.lget(L_ESI); em.w.lset(L_ADDR);
					em.emit_load_mem(*w, cur, 3); em.w.lset(L_TMP_A);
					em.w.lget(L_EDI); em.w.lset(L_ADDR);
					em.emit_store_mem(*w, L_TMP_A, cur, 3);
					em.w.u32c(*w); em.w.i32c(-(*w as i32));
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.u8(op::SELECT); em.w.ltee(L_TMP_B);
					em.w.lget(L_ESI); em.w.u8(op::I32_ADD); em.w.lset(L_ESI);
					em.w.lget(L_TMP_B);
					em.w.lget(L_EDI); em.w.u8(op::I32_ADD); em.w.lset(L_EDI);
					em.w.lget(L_ECX); em.w.i32c(1); em.w.u8(op::I32_SUB); em.w.lset(L_ECX);
					em.w.lget(L_INSNS); em.w.i32c(1); em.w.u8(op::I32_ADD); em.w.lset(L_INSNS);
					em.w.u8(op::END);
					em.w.br(0); // continue $page_loop
					em.w.u8(op::END);
					em.w.u8(op::END);
				} else if *rep {
					em.w.u8(op::BLOCK); em.w.u8(op::VOID);
					em.w.u8(op::LOOP); em.w.u8(op::VOID);
					if em.is32 { em.w.lget(L_ECX) } else { em.w.lget(L_ECX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND) }
					em.w.u8(op::I32_EQZ); em.w.br_if(1);
					em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BUDGET, 3); em.w.u8(op::END);
					if em.is32 {
						em.w.lget(L_ESI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_ESI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.emit_seg16_addr(3, L_DS_BASE);
					}
					em.emit_load_mem(*w, cur, 2); em.w.lset(L_TMP_A);
					if em.is32 {
						em.w.lget(L_EDI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.emit_seg16_addr(0, L_ES_BASE);
					}
					em.emit_store_mem(*w, L_TMP_A, cur, 2);
					em.w.u32c(*w); em.w.i32c(-(*w as i32));
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.u8(op::SELECT); em.w.ltee(L_TMP_B);
					em.w.lget(L_ESI); em.w.u8(op::I32_ADD); em.emit_set_reg(6, if em.is32 { 4 } else { 2 });
					em.w.lget(L_TMP_B);
					em.w.lget(L_EDI); em.w.u8(op::I32_ADD); em.emit_set_reg(7, if em.is32 { 4 } else { 2 });
					em.w.lget(L_ECX); em.w.i32c(1); em.w.u8(op::I32_SUB); em.emit_set_reg(1, if em.is32 { 4 } else { 2 });
					em.w.lget(L_INSNS); em.w.i32c(1); em.w.u8(op::I32_ADD); em.w.lset(L_INSNS);
					em.w.br(0);
					em.w.u8(op::END);
					em.w.u8(op::END);
				} else {
					if em.is32 {
						em.w.lget(L_ESI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_ESI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.emit_seg16_addr(3, L_DS_BASE);
					}
					em.emit_load_mem(*w, cur, 0); em.w.lset(L_TMP_A);
					if em.is32 {
						em.w.lget(L_EDI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.emit_seg16_addr(0, L_ES_BASE);
					}
					em.emit_store_mem(*w, L_TMP_A, cur, 0);
					em.w.u32c(*w); em.w.i32c(-(*w as i32));
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_DF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.u8(op::SELECT); em.w.ltee(L_TMP_B);
					em.w.lget(L_ESI); em.w.u8(op::I32_ADD); em.emit_set_reg(6, if em.is32 { 4 } else { 2 });
					em.w.lget(L_TMP_B);
					em.w.lget(L_EDI); em.w.u8(op::I32_ADD); em.emit_set_reg(7, if em.is32 { 4 } else { 2 });
					count_acc += 1;
				}
			}
			Instr::XmmXorRR { dst, src } => {
				let d_off = ST_XMM + (*dst as u32) * 16;
				if dst == src {
					for k in 0..4u32 {
						em.w.lget(L_STATE);
						em.w.u32c(0);
						em.w.store32(d_off + k * 4);
					}
				} else {
					let s_off = ST_XMM + (*src as u32) * 16;
					for k in 0..4u32 {
						em.w.lget(L_STATE);
						em.w.lget(L_STATE); em.w.load32(d_off + k * 4);
						em.w.lget(L_STATE); em.w.load32(s_off + k * 4);
						em.w.u8(op::I32_XOR);
						em.w.store32(d_off + k * 4);
					}
				}
				count_acc += 1;
			}
			Instr::XmmMovRR { dst, src } => {
				if dst != src {
					let d_off = ST_XMM + (*dst as u32) * 16;
					let s_off = ST_XMM + (*src as u32) * 16;
					for k in 0..4u32 {
						em.w.lget(L_STATE);
						em.w.lget(L_STATE); em.w.load32(s_off + k * 4);
						em.w.store32(d_off + k * 4);
					}
				}
				count_acc += 1;
			}
			Instr::XmmLoadM { dst, m, seg, aligned } => {
				em.emit_ea(m, *seg);
				if *aligned {
					flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
					em.w.lget(L_ADDR); em.w.u32c(15); em.w.u8(op::I32_AND);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(cur, EXIT_BAIL, 1);
					em.w.u8(op::END);
				}
				em.emit_resolve_addr(16, false, cur, 0);
				let d_off = ST_XMM + (*dst as u32) * 16;
				for k in 0..4u32 {
					em.w.lget(L_STATE);
					em.w.lget(L_PHYS); em.w.load32_u1(k * 4);
					em.w.store32(d_off + k * 4);
				}
				count_acc += 1;
			}
			Instr::XmmStoreM { src, m, seg, aligned } => {
				em.emit_ea(m, *seg);
				if *aligned {
					flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
					em.w.lget(L_ADDR); em.w.u32c(15); em.w.u8(op::I32_AND);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(cur, EXIT_BAIL, 1);
					em.w.u8(op::END);
				}
				em.emit_resolve_addr(16, true, cur, 0);
				let s_off = ST_XMM + (*src as u32) * 16;
				for k in 0..4u32 {
					em.w.lget(L_PHYS);
					em.w.lget(L_STATE); em.w.load32(s_off + k * 4);
					em.w.store32_u1(k * 4);
				}
				count_acc += 1;
			}
			// Minimal MMX emission (pure WASM i32/i64 MVP, guarded by CR0.TS/EM == 0)
			Instr::MmxPxor { dst, src, mem } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let d_off = ST_MM + (*dst as u32) * 8;
				if let Some((m, seg)) = mem {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(8, false, cur, 0);
					em.w.lget(L_STATE);
					em.w.lget(L_STATE); em.w.load64_u1(d_off);
					em.w.lget(L_PHYS); em.w.load64_u1(0);
					em.w.u8(op::I64_XOR);
					em.w.store64_u1(d_off);
				} else if dst == src {
					em.w.lget(L_STATE); em.w.u8(op::I64_CONST); em.w.sleb64(0); em.w.store64_u1(d_off);
				} else {
					let s_off = ST_MM + (*src as u32) * 8;
					em.w.lget(L_STATE);
					em.w.lget(L_STATE); em.w.load64_u1(d_off);
					em.w.lget(L_STATE); em.w.load64_u1(s_off);
					em.w.u8(op::I64_XOR);
					em.w.store64_u1(d_off);
				}
				em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_DIRTY);
				em.w.lget(L_STATE); em.w.u32c(0); em.w.store32(ST_MM_EMMS);
				count_acc += 1;
			}
			Instr::MmxMovdLoad { dst, m, seg } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let d_off = ST_MM + (*dst as u32) * 8;
				if m.is_mem {
					em.emit_ea(m, *seg);
					em.emit_load_mem(4, cur, 0);
				} else {
					em.emit_get_reg(m.rm, 4);
				}
				em.w.u8(op::I64_EXTEND_I32_U); em.w.lset(L_I64_A);
				em.w.lget(L_STATE); em.w.lget(L_I64_A); em.w.store64_u1(d_off);
				em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_DIRTY);
				em.w.lget(L_STATE); em.w.u32c(0); em.w.store32(ST_MM_EMMS);
				count_acc += 1;
			}
			Instr::MmxMovdStore { src, m, seg } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let s_off = ST_MM + (*src as u32) * 8;
				em.w.lget(L_STATE); em.w.load32_u1(s_off); em.w.lset(L_TMP_A);
				if m.is_mem {
					em.emit_ea(m, *seg);
					em.emit_store_mem(4, L_TMP_A, cur, 0);
				} else {
					em.w.lget(L_TMP_A);
					em.emit_set_reg(m.rm, 4);
				}
				count_acc += 1;
			}
			Instr::MmxMovqLoad { dst, src, mem } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let d_off = ST_MM + (*dst as u32) * 8;
				if let Some((m, seg)) = mem {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(8, false, cur, 0);
					em.w.lget(L_STATE); em.w.lget(L_PHYS); em.w.load64_u1(0); em.w.store64_u1(d_off);
				} else if dst != src {
					let s_off = ST_MM + (*src as u32) * 8;
					em.w.lget(L_STATE); em.w.lget(L_STATE); em.w.load64_u1(s_off); em.w.store64_u1(d_off);
				}
				em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_DIRTY);
				em.w.lget(L_STATE); em.w.u32c(0); em.w.store32(ST_MM_EMMS);
				count_acc += 1;
			}
			Instr::MmxMovqStore { src, dst, mem } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let s_off = ST_MM + (*src as u32) * 8;
				if let Some((m, seg)) = mem {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(8, true, cur, 0);
					em.w.lget(L_PHYS); em.w.lget(L_STATE); em.w.load64_u1(s_off); em.w.store64_u1(0);
				} else if dst != src {
					let d_off = ST_MM + (*dst as u32) * 8;
					em.w.lget(L_STATE); em.w.lget(L_STATE); em.w.load64_u1(s_off); em.w.store64_u1(d_off);
					em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_DIRTY);
					em.w.lget(L_STATE); em.w.u32c(0); em.w.store32(ST_MM_EMMS);
				}
				count_acc += 1;
			}
			Instr::MmxPunpcklbw { dst, src, mem } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let d_off = ST_MM + (*dst as u32) * 8;
				if let Some((m, seg)) = mem {
					em.emit_ea(m, *seg);
					em.emit_load_mem(4, cur, 0);
				} else {
					let s_off = ST_MM + (*src as u32) * 8;
					em.w.lget(L_STATE); em.w.load32_u1(s_off);
				}
				em.w.lset(L_TMP_B);
				em.w.lget(L_STATE); em.w.load32_u1(d_off); em.w.lset(L_TMP_A);
				for half in 0..2u32 {
					let base_b = half * 16;
					em.w.lget(L_STATE);
					for byte_i in 0..2u32 {
						let sh_src = base_b + byte_i * 8;
						let sh_dst = byte_i * 16;
						em.w.lget(L_TMP_A); em.w.u32c(sh_src); em.w.u8(op::I32_SHR_U); em.w.u32c(0xFF); em.w.u8(op::I32_AND);
						if sh_dst != 0 { em.w.u32c(sh_dst); em.w.u8(op::I32_SHL); }
						em.w.lget(L_TMP_B); em.w.u32c(sh_src); em.w.u8(op::I32_SHR_U); em.w.u32c(0xFF); em.w.u8(op::I32_AND);
						em.w.u32c(sh_dst + 8); em.w.u8(op::I32_SHL);
						em.w.u8(op::I32_OR);
						if byte_i == 1 { em.w.u8(op::I32_OR); }
					}
					em.w.store32_u1(d_off + half * 4);
				}
				em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_DIRTY);
				em.w.lget(L_STATE); em.w.u32c(0); em.w.store32(ST_MM_EMMS);
				count_acc += 1;
			}
			Instr::MmxPmullw { dst, src, mem } | Instr::MmxPaddusw { dst, src, mem } => {
				let is_mul = matches!(di.instr, Instr::MmxPmullw { .. });
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let d_off = ST_MM + (*dst as u32) * 8;
				if let Some((m, seg)) = mem {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(8, false, cur, 0);
					em.w.lget(L_PHYS); em.w.load64_u1(0); em.w.lset(L_I64_B);
				} else {
					let s_off = ST_MM + (*src as u32) * 8;
					em.w.lget(L_STATE); em.w.load64_u1(s_off); em.w.lset(L_I64_B);
				}
				em.w.lget(L_STATE); em.w.load64_u1(d_off); em.w.lset(L_I64_A);
				for lane in 0..4u32 {
					em.w.lget(L_I64_A); if lane != 0 { em.w.u8(op::I64_CONST); em.w.sleb64((lane * 16) as i64); em.w.u8(op::I64_SHR_U); }
					em.w.u8(op::I32_WRAP_I64); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.lget(L_I64_B); if lane != 0 { em.w.u8(op::I64_CONST); em.w.sleb64((lane * 16) as i64); em.w.u8(op::I64_SHR_U); }
					em.w.u8(op::I32_WRAP_I64); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					if is_mul {
						em.w.u8(op::I32_MUL); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					} else {
						em.w.u8(op::I32_ADD); em.w.ltee(L_TMP_A);
						em.w.u32c(0xFFFF); em.w.lget(L_TMP_A); em.w.u32c(0xFFFF); em.w.u8(op::I32_LE_U); em.w.u8(op::SELECT);
					}
					if lane & 1 == 1 { em.w.u32c(16); em.w.u8(op::I32_SHL); em.w.u8(op::I32_OR); em.w.lset(L_TMP_B); em.w.lget(L_STATE); em.w.lget(L_TMP_B); em.w.store32_u1(d_off + (lane / 2) * 4); }
				}
				em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_DIRTY);
				em.w.lget(L_STATE); em.w.u32c(0); em.w.store32(ST_MM_EMMS);
				count_acc += 1;
			}
			Instr::MmxPsrlwI { dst, imm } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let d_off = ST_MM + (*dst as u32) * 8;
				if *imm >= 16 {
					em.w.lget(L_STATE); em.w.u8(op::I64_CONST); em.w.sleb64(0); em.w.store64_u1(d_off);
				} else {
					let lane_mask = 0xFFFFu32 >> *imm;
					let pair_mask = lane_mask | (lane_mask << 16);
					for half in 0..2u32 {
						em.w.lget(L_STATE);
						em.w.lget(L_STATE); em.w.load32_u1(d_off + half * 4);
						em.w.u32c(*imm as u32); em.w.u8(op::I32_SHR_U);
						em.w.u32c(pair_mask); em.w.u8(op::I32_AND);
						em.w.store32_u1(d_off + half * 4);
					}
				}
				em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_DIRTY);
				em.w.lget(L_STATE); em.w.u32c(0); em.w.store32(ST_MM_EMMS);
				count_acc += 1;
			}
			Instr::MmxPackuswb { dst, src, mem } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let d_off = ST_MM + (*dst as u32) * 8;
				if let Some((m, seg)) = mem {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(8, false, cur, 0);
					em.w.lget(L_PHYS); em.w.load64_u1(0); em.w.lset(L_I64_B);
				} else {
					let s_off = ST_MM + (*src as u32) * 8;
					em.w.lget(L_STATE); em.w.load64_u1(s_off); em.w.lset(L_I64_B);
				}
				em.w.lget(L_STATE); em.w.load64_u1(d_off); em.w.lset(L_I64_A);
				for half in 0..2u32 {
					let src_loc = if half == 0 { L_I64_A } else { L_I64_B };
					em.w.lget(L_STATE);
					for lane in 0..4u32 {
						em.w.lget(src_loc); if lane != 0 { em.w.u8(op::I64_CONST); em.w.sleb64((lane * 16) as i64); em.w.u8(op::I64_SHR_U); }
						em.w.u8(op::I32_WRAP_I64); em.w.u8(op::I32_EXTEND16_S); em.w.ltee(L_TMP_A);
						em.w.i32c(0); em.w.lget(L_TMP_A); em.w.i32c(0); em.w.u8(op::I32_GE_S); em.w.u8(op::SELECT); em.w.ltee(L_TMP_A);
						em.w.i32c(255); em.w.lget(L_TMP_A); em.w.i32c(255); em.w.u8(op::I32_LE_S); em.w.u8(op::SELECT);
						if lane != 0 { em.w.u32c(lane * 8); em.w.u8(op::I32_SHL); em.w.u8(op::I32_OR); }
					}
					em.w.store32_u1(d_off + half * 4);
				}
				em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_DIRTY);
				em.w.lget(L_STATE); em.w.u32c(0); em.w.store32(ST_MM_EMMS);
				count_acc += 1;
			}
			// Additional MMX ops for XP win32k.sys alpha-blend loop (0xbf8b9d4a..0xbf8b9da5)
			Instr::MmxPunpckhbw { dst, src, mem } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let d_off = ST_MM + (*dst as u32) * 8;
				if let Some((m, seg)) = mem {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(8, false, cur, 0);
					em.w.lget(L_PHYS); em.w.load32_u1(4);
				} else {
					let s_off = ST_MM + (*src as u32) * 8;
					em.w.lget(L_STATE); em.w.load32_u1(s_off + 4);
				}
				em.w.lset(L_TMP_B);
				em.w.lget(L_STATE); em.w.load32_u1(d_off + 4); em.w.lset(L_TMP_A);
				for half in 0..2u32 {
					let base_b = half * 16;
					em.w.lget(L_STATE);
					for byte_i in 0..2u32 {
						let sh_src = base_b + byte_i * 8;
						let sh_dst = byte_i * 16;
						em.w.lget(L_TMP_A); em.w.u32c(sh_src); em.w.u8(op::I32_SHR_U); em.w.u32c(0xFF); em.w.u8(op::I32_AND);
						if sh_dst != 0 { em.w.u32c(sh_dst); em.w.u8(op::I32_SHL); }
						em.w.lget(L_TMP_B); em.w.u32c(sh_src); em.w.u8(op::I32_SHR_U); em.w.u32c(0xFF); em.w.u8(op::I32_AND);
						em.w.u32c(sh_dst + 8); em.w.u8(op::I32_SHL);
						em.w.u8(op::I32_OR);
						if byte_i == 1 { em.w.u8(op::I32_OR); }
					}
					em.w.store32_u1(d_off + half * 4);
				}
				em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_DIRTY);
				em.w.lget(L_STATE); em.w.u32c(0); em.w.store32(ST_MM_EMMS);
				count_acc += 1;
			}
			Instr::MmxPunpcklwd { dst, src, mem } | Instr::MmxPunpckhwd { dst, src, mem } => {
				let is_hi = matches!(di.instr, Instr::MmxPunpckhwd { .. });
				let lane_off = if is_hi { 4u32 } else { 0u32 };
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let d_off = ST_MM + (*dst as u32) * 8;
				if let Some((m, seg)) = mem {
					em.emit_ea(m, *seg);
					if is_hi {
						em.emit_resolve_addr(8, false, cur, 0);
						em.w.lget(L_PHYS); em.w.load32_u1(4);
					} else {
						em.emit_load_mem(4, cur, 0);
					}
				} else {
					let s_off = ST_MM + (*src as u32) * 8;
					em.w.lget(L_STATE); em.w.load32_u1(s_off + lane_off);
				}
				em.w.lset(L_TMP_B);
				em.w.lget(L_STATE); em.w.load32_u1(d_off + lane_off); em.w.lset(L_TMP_A);
				for half in 0..2u32 {
					let sh = half * 16;
					em.w.lget(L_STATE);
					em.w.lget(L_TMP_A); if sh != 0 { em.w.u32c(sh); em.w.u8(op::I32_SHR_U); } em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.lget(L_TMP_B); if sh != 0 { em.w.u32c(sh); em.w.u8(op::I32_SHR_U); } em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.u32c(16); em.w.u8(op::I32_SHL);
					em.w.u8(op::I32_OR);
					em.w.store32_u1(d_off + half * 4);
				}
				em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_DIRTY);
				em.w.lget(L_STATE); em.w.u32c(0); em.w.store32(ST_MM_EMMS);
				count_acc += 1;
			}
			Instr::MmxPunpckldq { dst, src, mem } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let d_off = ST_MM + (*dst as u32) * 8;
				if let Some((m, seg)) = mem {
					em.emit_ea(m, *seg);
					em.emit_load_mem(4, cur, 0);
				} else {
					let s_off = ST_MM + (*src as u32) * 8;
					em.w.lget(L_STATE); em.w.load32_u1(s_off);
				}
				em.w.lset(L_TMP_B);
				em.w.lget(L_STATE); em.w.lget(L_TMP_B); em.w.store32_u1(d_off + 4);
				em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_DIRTY);
				em.w.lget(L_STATE); em.w.u32c(0); em.w.store32(ST_MM_EMMS);
				count_acc += 1;
			}
			Instr::MmxPaddusb { dst, src, mem } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				let d_off = ST_MM + (*dst as u32) * 8;
				if let Some((m, seg)) = mem {
					em.emit_ea(m, *seg);
					em.emit_resolve_addr(8, false, cur, 0);
					em.w.lget(L_PHYS); em.w.load64_u1(0); em.w.lset(L_I64_B);
				} else {
					let s_off = ST_MM + (*src as u32) * 8;
					em.w.lget(L_STATE); em.w.load64_u1(s_off); em.w.lset(L_I64_B);
				}
				em.w.lget(L_STATE); em.w.load64_u1(d_off); em.w.lset(L_I64_A);
				for half in 0..2u32 {
					em.w.lget(L_STATE);
					for lane in 0..4u32 {
						let sh = (half * 4 + lane) * 8;
						em.w.lget(L_I64_A); if sh != 0 { em.w.u8(op::I64_CONST); em.w.sleb64(sh as i64); em.w.u8(op::I64_SHR_U); }
						em.w.u8(op::I32_WRAP_I64); em.w.u32c(0xFF); em.w.u8(op::I32_AND);
						em.w.lget(L_I64_B); if sh != 0 { em.w.u8(op::I64_CONST); em.w.sleb64(sh as i64); em.w.u8(op::I64_SHR_U); }
						em.w.u8(op::I32_WRAP_I64); em.w.u32c(0xFF); em.w.u8(op::I32_AND);
						em.w.u8(op::I32_ADD); em.w.ltee(L_TMP_A);
						em.w.u32c(0xFF); em.w.lget(L_TMP_A); em.w.u32c(0xFF); em.w.u8(op::I32_LE_U); em.w.u8(op::SELECT);
						if lane != 0 { em.w.u32c(lane * 8); em.w.u8(op::I32_SHL); em.w.u8(op::I32_OR); }
					}
					em.w.store32_u1(d_off + half * 4);
				}
				em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_DIRTY);
				em.w.lget(L_STATE); em.w.u32c(0); em.w.store32(ST_MM_EMMS);
				count_acc += 1;
			}
			Instr::MmxEmms => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_STATE); em.w.load32(ST_MM_ALLOWED); em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(cur, EXIT_BAIL, 1); em.w.u8(op::END);
				em.w.lget(L_STATE); em.w.u32c(1); em.w.store32(ST_MM_EMMS);
				count_acc += 1;
			}
			Instr::MovFromCr0 { dst } => {
				em.w.lget(L_STATE);
				em.w.load32(ST_CR0);
				em.emit_set_reg(*dst, 4);
				count_acc += 1;
			}
			Instr::MovToCr0 { src } => {
				// Same-value CR0 writes are NOPs in NT SwapContext when FPU state matches; changes bail.
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.emit_get_reg(*src, 4);
				em.w.lget(L_STATE);
				em.w.load32(ST_CR0);
				em.w.u8(op::I32_NE);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(di.eip, EXIT_BAIL, 1);
				em.w.u8(op::END);
				count_acc += 1;
			}
			Instr::MovFromCr2 { dst } => {
				em.w.lget(L_STATE);
				em.w.load32(ST_CR2);
				em.emit_set_reg(*dst, 4);
				count_acc += 1;
			}
			Instr::MovFromCr3 { dst } => {
				em.w.lget(L_STATE);
				em.w.load32(ST_CR3);
				em.emit_set_reg(*dst, 4);
				count_acc += 1;
			}
			Instr::MovToCr3 { src, next_eip } => {
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.emit_get_reg(*src, 4);
				em.w.lget(L_STATE);
				em.w.load32(ST_CR3);
				em.w.u8(op::I32_NE);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(di.eip, EXIT_BAIL, 1);
				em.w.u8(op::END);
				em.w.call(IMP_FLUSH_TLB);
				count_acc += 1;
				// Exit so VibeWasmJitHost drops cached blocks for this CR3 after VA->PA remaps.
				flush_budget(em, &mut count_acc, *next_eip, EXIT_BUDGET);
				em.emit_exit(*next_eip, EXIT_BUDGET, 0);
			}
			// ====================================================================================
			// Block Terminators
			// ====================================================================================
			Instr::JmpRel { target } => {
				count_acc += 1;
				flush_budget(em, &mut count_acc, *target, EXIT_BUDGET);
				if *target <= cur {
					em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(*target, EXIT_BUDGET, 1); em.w.u8(op::END);
				}
				em.emit_branch_to(*target, block_map, 0);
			}
			Instr::JccRel { cc, target, fallthrough } => {
				count_acc += 1;
				flush_budget(em, &mut count_acc, *fallthrough, EXIT_BUDGET);
				em.emit_cc(*cc);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				if *target <= cur {
					em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(*target, EXIT_BUDGET, 2); em.w.u8(op::END);
				}
				em.emit_branch_to(*target, block_map, 1);
				em.w.u8(op::ELSE);
				if *fallthrough <= cur {
					em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(*fallthrough, EXIT_BUDGET, 2); em.w.u8(op::END);
				}
				em.emit_branch_to(*fallthrough, block_map, 1);
				em.w.u8(op::END);
			}
			Instr::Jecxz { target, fallthrough } => {
				count_acc += 1;
				flush_budget(em, &mut count_acc, *fallthrough, EXIT_BUDGET);
				let cw = if em.is32 { 4 } else { 2 };
				em.emit_get_reg(1, cw);
				if cw == 2 { em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); }
				em.w.u8(op::I32_EQZ);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				if *target <= cur {
					em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(*target, EXIT_BUDGET, 2); em.w.u8(op::END);
				}
				em.emit_branch_to(*target, block_map, 1);
				em.w.u8(op::ELSE);
				if *fallthrough <= cur {
					em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
					em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(*fallthrough, EXIT_BUDGET, 2); em.w.u8(op::END);
				}
				em.emit_branch_to(*fallthrough, block_map, 1);
				em.w.u8(op::END);
			}
			Instr::LoopRel { kind, target, fallthrough } => {
				count_acc += 1;
				flush_budget(em, &mut count_acc, *fallthrough, EXIT_BUDGET);
				let cw = if em.is32 { 4 } else { 2 };
				em.emit_get_reg(1, cw); em.w.i32c(1); em.w.u8(op::I32_SUB); em.w.ltee(L_TMP_R);
				em.emit_set_reg(1, cw);
				em.w.lget(L_TMP_R);
				if cw == 2 { em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); }
				em.w.i32c(0); em.w.u8(op::I32_NE);
				if *kind == 1 { // LOOPZ
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_ZF); em.w.u8(op::I32_AND); em.w.i32c(0); em.w.u8(op::I32_NE);
					em.w.u8(op::I32_AND);
				} else if *kind == 2 { // LOOPNZ
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_ZF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.u8(op::I32_AND);
				}
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(*target, EXIT_BUDGET, 2); em.w.u8(op::END);
				em.emit_branch_to(*target, block_map, 1);
				em.w.u8(op::ELSE);
				em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(*fallthrough, EXIT_BUDGET, 2); em.w.u8(op::END);
				em.emit_branch_to(*fallthrough, block_map, 1);
				em.w.u8(op::END);
			}
			Instr::CallRel { target, ret_eip, w } => {
				em.w.u32c(*ret_eip); em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_store_mem(*w, L_TMP_A, cur, 0);
				if em.is32 {
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.emit_set_reg(4, 2);
				}
				if let Some(&ret_bid) = block_map.get(ret_eip) {
					em.w.lget(L_RAS_EIP_2); em.w.lset(L_RAS_EIP_3);
					em.w.lget(L_RAS_BID_2); em.w.lset(L_RAS_BID_3);
					em.w.lget(L_RAS_EIP_1); em.w.lset(L_RAS_EIP_2);
					em.w.lget(L_RAS_BID_1); em.w.lset(L_RAS_BID_2);
					em.w.lget(L_RAS_EIP_0); em.w.lset(L_RAS_EIP_1);
					em.w.lget(L_RAS_BID_0); em.w.lset(L_RAS_BID_1);
					em.w.u32c(*ret_eip); em.w.lset(L_RAS_EIP_0);
					em.w.u32c(ret_bid); em.w.lset(L_RAS_BID_0);
				}
				count_acc += 1;
				flush_budget(em, &mut count_acc, *target, EXIT_BUDGET);
				em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
				em.w.u8(op::IF); em.w.u8(op::VOID); em.emit_exit(*target, EXIT_BUDGET, 1); em.w.u8(op::END);
				em.emit_branch_to(*target, block_map, 0);
			}
			Instr::Ret { imm, w } => {
				if em.is32 {
					em.w.lget(L_ESP); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_load_mem(*w, cur, 0);
				em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w + *imm as u32); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w + *imm as u32); em.w.u8(op::I32_ADD); em.emit_set_reg(4, 2);
				}
				count_acc += 1;
				flush_budget(em, &mut count_acc, 0, EXIT_CHAIN);
				// 4-slot intra-batch return-address stack avoids JS EXIT_CHAIN round-trips on nested calls.
				em.w.lget(L_TMP_A); em.w.lget(L_RAS_EIP_0); em.w.u8(op::I32_EQ);
				em.w.lget(L_RAS_BID_0); em.w.u32c(0xFFFF_FFFF); em.w.u8(op::I32_NE);
				em.w.u8(op::I32_AND);
				em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_LT_U);
				em.w.u8(op::I32_AND);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.w.lget(L_RAS_BID_0); em.w.lset(L_BID);
				em.w.lget(L_RAS_EIP_1); em.w.lset(L_RAS_EIP_0);
				em.w.lget(L_RAS_BID_1); em.w.lset(L_RAS_BID_0);
				em.w.lget(L_RAS_EIP_2); em.w.lset(L_RAS_EIP_1);
				em.w.lget(L_RAS_BID_2); em.w.lset(L_RAS_BID_1);
				em.w.lget(L_RAS_EIP_3); em.w.lset(L_RAS_EIP_2);
				em.w.lget(L_RAS_BID_3); em.w.lset(L_RAS_BID_2);
				em.w.u32c(0xFFFF_FFFF); em.w.lset(L_RAS_BID_3);
				em.w.br(em.br_dispatch + 1);
				em.w.u8(op::END);
				em.emit_indirect_branch(L_TMP_A, 0);
			}
			Instr::Iretd => {
				// Same-CS Ring-0 32-bit IRETD fast path (covers wince600 0x80230907 and NT KiTrapExit)
				// plus NT CPL-0 -> CPL-3 fast path (CS=0x1B, SS=0x23, 5-dword pop; KiServiceExit 0x801380a6).
				// Validate new CS ([esp+4]) and new EFLAGS ([esp+8]) before mutating ESP or EFLAGS;
				// bail on VM86 (17), NT (14), TF (8), IOPL change, or non-flat selectors.
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_ESP); em.w.u32c(4); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 0);
				em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
				em.w.lset(L_TMP_C); // new_cs
				em.w.lget(L_TMP_C);
				em.w.lget(L_STATE); em.w.load32(ST_CS_SEL);
				em.w.u8(op::I32_EQ);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				// Branch A (depth +1): same-CPL Ring-0 IRETD (3-dword pop)
				em.w.lget(L_ESP); em.w.u32c(8); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 1);
				em.w.lset(L_TMP_B); // new_eflags
				em.w.lget(L_TMP_B); em.w.u32c(0x24100); em.w.u8(op::I32_AND); // VM | NT | TF
				em.w.lget(L_TMP_B); em.w.lget(L_EFLAGS); em.w.u8(op::I32_XOR);
				em.w.u32c(0x3000); em.w.u8(op::I32_AND); // IOPL change
				em.w.u8(op::I32_OR);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(cur, EXIT_BAIL, 2);
				em.w.u8(op::END);
				em.w.lget(L_ESP); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 1);
				em.w.lset(L_TMP_A); // new_eip
				// Preserve old IF in L_ADDR to yield on IF 0 -> 1 when an IRQ is pending.
				em.w.lget(L_EFLAGS); em.w.u32c(FLAG_IF); em.w.u8(op::I32_AND); em.w.lset(L_ADDR);
				let mask = 0x0CD5 | FLAG_IF;
				em.w.lget(L_TMP_B); em.w.u32c(mask); em.w.u8(op::I32_AND);
				em.w.lget(L_EFLAGS); em.w.u32c(!mask); em.w.u8(op::I32_AND);
				em.w.u8(op::I32_OR); em.w.lset(L_EFLAGS);
				em.w.lget(L_ESP); em.w.u32c(12); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				count_acc += 1;
				// Flush before branching so both EXIT_BUDGET and EXIT_CHAIN charge IRETD once.
				flush_budget(em, &mut count_acc, 0, EXIT_CHAIN);
				em.w.lget(L_ADDR); em.w.u8(op::I32_EQZ);
				em.w.lget(L_EFLAGS); em.w.u32c(FLAG_IF); em.w.u8(op::I32_AND); em.w.i32c(0); em.w.u8(op::I32_NE);
				em.w.u8(op::I32_AND);
				em.w.lget(L_STATE); em.w.load32(ST_IRQ_PENDING);
				em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_GE_U);
				em.w.u8(op::I32_OR);
				em.w.u8(op::I32_AND);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit_local_eip(L_TMP_A, EXIT_BUDGET, 2);
				em.w.u8(op::END);
				em.emit_indirect_branch(L_TMP_A, 1);
				em.w.u8(op::ELSE);
				// Branch B (depth +1): outer-ring CPL-0 -> CPL-3 (NT CS=0x1B/SS=0x23, miss_va=2)
				// or CPL-0 -> CPL-1 (WinCE CS=0x19/SS=0x21, miss_va=3) 5-dword IRETD.
				// Selectors are validated as flat 4 GiB descriptors in vibe_jit_sync_in.
				em.w.lget(L_STATE); em.w.load32(ST_R3_IRET_OK);
				em.w.lget(L_TMP_C); em.w.u32c(0x001B); em.w.u8(op::I32_EQ);
				em.w.u8(op::I32_AND);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				// Branch B1 (depth +2): NT CPL-0 -> CPL-3 IRETD
				em.w.lget(L_ESP); em.w.u32c(16); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 2);
				em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
				em.w.u32c(0x0023); em.w.u8(op::I32_NE); // new_ss != KGDT_R3_DATA | RPL3
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(cur, EXIT_BAIL, 3);
				em.w.u8(op::END);
				em.w.lget(L_ESP); em.w.u32c(8); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 2);
				em.w.lset(L_TMP_B); // new_eflags
				// Reject VM86 | NT | TF or IF=0 return to user mode. CPL-0 IRETD may change IOPL
				// (NT 3.51/4.0/2k/XP csrss.exe threads run at IOPL=3 = 0x3246, normal threads at 0x0246).
				em.w.lget(L_TMP_B); em.w.u32c(0x24100); em.w.u8(op::I32_AND);
				em.w.lget(L_TMP_B); em.w.u32c(FLAG_IF); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
				em.w.u8(op::I32_OR);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(cur, EXIT_BAIL, 3);
				em.w.u8(op::END);
				// Load new_esp and new_eip before mutating L_ESP / L_EFLAGS so TLB misses bail cleanly.
				em.w.lget(L_ESP); em.w.u32c(12); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 2);
				em.w.lset(L_TMP_D); // new_esp
				em.w.lget(L_ESP); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 2);
				em.w.lset(L_TMP_A); // new_eip
				// Commit popped Ring-3 ESP, EFLAGS, and sentinel miss_va = 2 (CPL-0 -> CPL-3 IRETD).
				let r3_mask = 0x0CD5 | FLAG_IF | 0x3000 | 0x0025_0000; // arith + IF + IOPL + RF/AC/ID
				em.w.lget(L_TMP_B); em.w.u32c(r3_mask); em.w.u8(op::I32_AND);
				em.w.lget(L_EFLAGS); em.w.u32c(!r3_mask); em.w.u8(op::I32_AND);
				em.w.u8(op::I32_OR); em.w.lset(L_EFLAGS);
				em.w.lget(L_TMP_D); em.w.lset(L_ESP);
				em.w.lget(L_STATE); em.w.u32c(2); em.w.store32(ST_MISS_VA);
				count_acc += 1;
				flush_budget(em, &mut count_acc, 0, EXIT_BUDGET);
				em.emit_exit_local_eip(L_TMP_A, EXIT_BUDGET, 2);
				em.w.u8(op::ELSE);
				// Branch B2 (depth +2): WinCE CPL-0 -> CPL-1 IRETD (CS=0x19, SS=0x21, miss_va=3).
				// Allows IF=0 or IF=1 since WinCE Ring-1 runs at IOPL=3 (e.g. Int22KCall 0x80246e4e).
				em.w.lget(L_STATE); em.w.load32(ST_R1_IRET_OK); em.w.u32c(1); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
				em.w.lget(L_TMP_C); em.w.u32c(0x0019); em.w.u8(op::I32_NE);
				em.w.u8(op::I32_OR);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(cur, EXIT_BAIL, 3);
				em.w.u8(op::END);
				em.w.lget(L_ESP); em.w.u32c(16); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 2);
				em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
				em.w.u32c(0x0021); em.w.u8(op::I32_NE); // new_ss != Ring-1 flat data | RPL1
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(cur, EXIT_BAIL, 3);
				em.w.u8(op::END);
				em.w.lget(L_ESP); em.w.u32c(8); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 2);
				em.w.lset(L_TMP_B); // new_eflags
				// Reject VM86 | NT | TF or IOPL change.
				em.w.lget(L_TMP_B); em.w.u32c(0x24100); em.w.u8(op::I32_AND);
				em.w.lget(L_TMP_B); em.w.lget(L_EFLAGS); em.w.u8(op::I32_XOR);
				em.w.u32c(0x3000); em.w.u8(op::I32_AND);
				em.w.u8(op::I32_OR);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				em.emit_exit(cur, EXIT_BAIL, 3);
				em.w.u8(op::END);
				em.w.lget(L_ESP); em.w.u32c(12); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 2);
				em.w.lset(L_TMP_D); // new_esp
				em.w.lget(L_ESP); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 2);
				em.w.lset(L_TMP_A); // new_eip
				let r1_mask = 0x0CD5 | FLAG_IF | 0x0025_0000; // arith + IF + RF/AC/ID
				em.w.lget(L_TMP_B); em.w.u32c(r1_mask); em.w.u8(op::I32_AND);
				em.w.lget(L_EFLAGS); em.w.u32c(!r1_mask); em.w.u8(op::I32_AND);
				em.w.u8(op::I32_OR); em.w.lset(L_EFLAGS);
				em.w.lget(L_TMP_D); em.w.lset(L_ESP);
				em.w.lget(L_STATE); em.w.u32c(3); em.w.store32(ST_MISS_VA);
				count_acc += 1;
				flush_budget(em, &mut count_acc, 0, EXIT_BUDGET);
				em.emit_exit_local_eip(L_TMP_A, EXIT_BUDGET, 2);
				em.w.u8(op::END);
				em.w.u8(op::END);
			}
			Instr::RetFar { imm } => {
				// Same-CS 32-bit RETF fast path, plus WinCE CPL-0 -> CPL-1 RETF (imm==0, CS=0x19,
				// SS=0x21, miss_va=3; NK.EXE 0x8020d25b/0x8020d212). Reuses ST_R1_IRET_OK and
				// vibe_jit_sync_out miss_va=3 while leaving EFLAGS untouched.
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.w.lget(L_ESP); em.w.u32c(4); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 0);
				em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
				em.w.lset(L_TMP_C); // new_cs
				em.w.lget(L_TMP_C);
				em.w.lget(L_STATE); em.w.load32(ST_CS_SEL);
				em.w.u8(op::I32_EQ);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				// Branch A (depth +1): same-CS RETF
				em.w.lget(L_ESP); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 1);
				em.w.lset(L_TMP_A);
				em.w.lget(L_ESP); em.w.u32c(8 + *imm as u32); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				count_acc += 1;
				flush_budget(em, &mut count_acc, 0, EXIT_CHAIN);
				em.emit_exit_local_eip(L_TMP_A, EXIT_CHAIN, 1);
				em.w.u8(op::ELSE);
				// Branch B (depth +1): WinCE CPL-0 -> CPL-1 (0x19/0x21, miss_va=3) and
				// CPL-1 -> CPL-3 (0x3B/0x43, miss_va=4) RETF (imm==0; NK.EXE 0x8020d25b/0x8020d212).
				if *imm == 0 {
					em.w.lget(L_STATE); em.w.load32(ST_R1_IRET_OK); em.w.u32c(1); em.w.u8(op::I32_AND);
					em.w.lget(L_TMP_C); em.w.u32c(0x0019); em.w.u8(op::I32_EQ);
					em.w.u8(op::I32_AND);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					// CPL-0 -> CPL-1 (depth +2)
					em.w.lget(L_ESP); em.w.u32c(12); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
					em.emit_load_mem(4, cur, 2);
					em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.u32c(0x0021); em.w.u8(op::I32_NE);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(di.eip, EXIT_BAIL, 3);
					em.w.u8(op::END);
					em.w.lget(L_ESP); em.w.u32c(8); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
					em.emit_load_mem(4, cur, 2);
					em.w.lset(L_TMP_D); // new_esp
					em.w.lget(L_ESP); em.w.lset(L_ADDR);
					em.emit_load_mem(4, cur, 2);
					em.w.lset(L_TMP_A); // new_eip
					em.w.lget(L_TMP_D); em.w.lset(L_ESP);
					em.w.lget(L_STATE); em.w.u32c(3); em.w.store32(ST_MISS_VA);
					count_acc += 1;
					flush_budget(em, &mut count_acc, 0, EXIT_BUDGET);
					em.emit_exit_local_eip(L_TMP_A, EXIT_BUDGET, 2);
					em.w.u8(op::ELSE);
					// CPL-1 -> CPL-3 (depth +2)
					em.w.lget(L_STATE); em.w.load32(ST_R1_IRET_OK); em.w.u32c(2); em.w.u8(op::I32_AND); em.w.u8(op::I32_EQZ);
					em.w.lget(L_TMP_C); em.w.u32c(0x003B); em.w.u8(op::I32_NE);
					em.w.u8(op::I32_OR);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(di.eip, EXIT_BAIL, 3);
					em.w.u8(op::END);
					em.w.lget(L_ESP); em.w.u32c(12); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
					em.emit_load_mem(4, cur, 2);
					em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.u32c(0x0043); em.w.u8(op::I32_NE);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(di.eip, EXIT_BAIL, 3);
					em.w.u8(op::END);
					em.w.lget(L_ESP); em.w.u32c(8); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
					em.emit_load_mem(4, cur, 2);
					em.w.lset(L_TMP_D); // new_esp
					em.w.lget(L_ESP); em.w.lset(L_ADDR);
					em.emit_load_mem(4, cur, 2);
					em.w.lset(L_TMP_A); // new_eip
					em.w.lget(L_TMP_D); em.w.lset(L_ESP);
					em.w.lget(L_STATE); em.w.u32c(4); em.w.store32(ST_MISS_VA);
					count_acc += 1;
					flush_budget(em, &mut count_acc, 0, EXIT_BUDGET);
					em.emit_exit_local_eip(L_TMP_A, EXIT_BUDGET, 2);
					em.w.u8(op::END);
				} else {
					em.emit_exit(di.eip, EXIT_BAIL, 1);
				}
				em.w.u8(op::END);
			}
			Instr::JmpIndR { reg } => {
				if em.is32 {
					em.w.lget(WasmBuf::reg_local(*reg));
				} else {
					em.emit_get_reg(*reg, 2);
				}
				em.w.lset(L_TMP_A);
				count_acc += 1;
				flush_budget(em, &mut count_acc, 0, EXIT_CHAIN);
				em.emit_indirect_branch(L_TMP_A, 0);
			}
			Instr::JmpIndM { m, seg } => {
				let w = if em.is32 { 4 } else { 2 };
				if let Some(va) = em.const_disp_va(m, *seg, w) {
					em.emit_load_const_mem(va, w, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.emit_load_mem(w, cur, 0);
				}
				em.w.lset(L_TMP_A);
				count_acc += 1;
				flush_budget(em, &mut count_acc, 0, EXIT_CHAIN);
				if let Some(hint) = hint_target {
					if let Some(&bid) = block_map.get(&hint) {
						em.w.lget(L_TMP_A); em.w.u32c(hint); em.w.u8(op::I32_EQ);
						em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_LT_U);
						em.w.u8(op::I32_AND);
						em.w.u8(op::IF); em.w.u8(op::VOID);
						em.w.u32c(bid); em.w.lset(L_BID);
						em.w.br(em.br_dispatch + 1);
						em.w.u8(op::END);
					}
				}
				em.emit_indirect_branch(L_TMP_A, 0);
			}
			Instr::CallIndR { reg, ret_eip } => {
				let w = if em.is32 { 4 } else { 2 };
				if em.is32 {
					em.w.lget(WasmBuf::reg_local(*reg));
				} else {
					em.emit_get_reg(*reg, 2);
				}
				em.w.lset(L_TMP_B);
				em.w.u32c(*ret_eip); em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(4); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(2); em.w.u8(op::I32_SUB); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_store_mem(w, L_TMP_A, cur, 0);
				if em.is32 {
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(2); em.w.u8(op::I32_SUB); em.emit_set_reg(4, 2);
				}
				if let Some(&ret_bid) = block_map.get(ret_eip) {
					em.w.lget(L_RAS_EIP_2); em.w.lset(L_RAS_EIP_3);
					em.w.lget(L_RAS_BID_2); em.w.lset(L_RAS_BID_3);
					em.w.lget(L_RAS_EIP_1); em.w.lset(L_RAS_EIP_2);
					em.w.lget(L_RAS_BID_1); em.w.lset(L_RAS_BID_2);
					em.w.lget(L_RAS_EIP_0); em.w.lset(L_RAS_EIP_1);
					em.w.lget(L_RAS_BID_0); em.w.lset(L_RAS_BID_1);
					em.w.u32c(*ret_eip); em.w.lset(L_RAS_EIP_0);
					em.w.u32c(ret_bid); em.w.lset(L_RAS_BID_0);
				}
				count_acc += 1;
				flush_budget(em, &mut count_acc, 0, EXIT_CHAIN);
				em.emit_indirect_branch(L_TMP_B, 0);
			}
			Instr::CallIndM { m, seg, ret_eip } => {
				let w = if em.is32 { 4 } else { 2 };
				if let Some(va) = em.const_disp_va(m, *seg, w) {
					em.emit_load_const_mem(va, w, cur, 0);
				} else {
					em.emit_ea(m, *seg);
					em.emit_load_mem(w, cur, 0);
				}
				em.w.lset(L_TMP_B);
				em.w.u32c(*ret_eip); em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(4); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(2); em.w.u8(op::I32_SUB); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.emit_seg16_addr(2, L_SS_BASE);
				}
				em.emit_store_mem(w, L_TMP_A, cur, 0);
				if em.is32 {
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(2); em.w.u8(op::I32_SUB); em.emit_set_reg(4, 2);
				}
				if let Some(&ret_bid) = block_map.get(ret_eip) {
					em.w.lget(L_RAS_EIP_2); em.w.lset(L_RAS_EIP_3);
					em.w.lget(L_RAS_BID_2); em.w.lset(L_RAS_BID_3);
					em.w.lget(L_RAS_EIP_1); em.w.lset(L_RAS_EIP_2);
					em.w.lget(L_RAS_BID_1); em.w.lset(L_RAS_BID_2);
					em.w.lget(L_RAS_EIP_0); em.w.lset(L_RAS_EIP_1);
					em.w.lget(L_RAS_BID_0); em.w.lset(L_RAS_BID_1);
					em.w.u32c(*ret_eip); em.w.lset(L_RAS_EIP_0);
					em.w.u32c(ret_bid); em.w.lset(L_RAS_BID_0);
				}
				count_acc += 1;
				flush_budget(em, &mut count_acc, 0, EXIT_CHAIN);
				if let Some(hint) = hint_target {
					if let Some(&bid) = block_map.get(&hint) {
						em.w.lget(L_TMP_B); em.w.u32c(hint); em.w.u8(op::I32_EQ);
						em.w.lget(L_INSNS); em.w.lget(L_MAX); em.w.u8(op::I32_LT_U);
						em.w.u8(op::I32_AND);
						em.w.u8(op::IF); em.w.u8(op::VOID);
						em.w.u32c(bid); em.w.lset(L_BID);
						em.w.br(em.br_dispatch + 1);
						em.w.u8(op::END);
					}
				}
				em.emit_indirect_branch(L_TMP_B, 0);
			}
			Instr::Bail { eip } => {
				flush_budget(em, &mut count_acc, *eip, EXIT_BAIL);
				em.emit_exit(*eip, EXIT_BAIL, 0);
			}
		}
		insn_idx += 1;
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn compiles_wave1_to_4_opcodes_mul_idiv_bsr_cmpxchg8b_scas_fs_gs_jecxz() {
		let mut ram = Ram::zeroed(0x11_0000);
		let code: &[u8] = &[
			0xF7, 0xE3,             // mul ebx
			0xF7, 0xEB,             // imul ebx
			0xF7, 0xFB,             // idiv ebx
			0x0F, 0xBC, 0xC3,       // bsf eax, ebx
			0x0F, 0xBD, 0xC3,       // bsr eax, ebx
			0x0F, 0xC7, 0x4D, 0x00, // cmpxchg8b [ebp]
			0xF2, 0xAE,             // repne scasb
			0x0F, 0xA0,             // push fs
			0x0F, 0xA1,             // pop fs
			0x0F, 0xA8,             // push gs
			0x0F, 0xA9,             // pop gs
			0x98,                   // cwde
			0xE3, 0x01,             // jecxz +1
			0x90,                   // nop
			0xC3,                   // ret
		];
		ram.write_phys(0x10_0000, code);
		let batch = compile_batch(&ram, 0, &[0x10_0000], false, false, true, 0, false, true, 0x1000, false)
			.expect("wave 1-4 opcodes must compile into valid WASM batch");
		assert_eq!(&batch.wasm[0..4], b"\0asm");
		assert!(batch.entries.len() >= 2, "expected jecxz split blocks");
	}

	#[test]
	fn compiles_wave6_ras4_cmps_neg_not_mem() {
		let mut ram = Ram::zeroed(0x11_0000);
		let code: &[u8] = &[
			0xF7, 0x55, 0x00,       // not dword ptr [ebp]
			0xF7, 0x5D, 0x04,       // neg dword ptr [ebp+4]
			0xA6,                   // cmpsb
			0xF3, 0xA6,             // repe cmpsb
			0xF2, 0xA7,             // repne cmpsd
			0xE8, 0x01, 0x00, 0x00, 0x00, // call +1
			0xC3,                   // ret
			0xC3,                   // inner ret
		];
		ram.write_phys(0x10_0000, code);
		let batch = compile_batch(&ram, 0, &[0x10_0000], false, false, true, 0, false, true, 0x1000, false)
			.expect("wave 6 opcodes must compile into valid WASM batch");
		assert_eq!(&batch.wasm[0..4], b"\0asm");
		assert!(batch.entries.len() >= 2, "expected call target/ret split blocks");
	}

	#[test]
	fn compiles_wave8_io_in_out_dx() {
		let mut ram = Ram::zeroed(0x11_0000);
		let code: &[u8] = &[
			0xEC,       // in al, dx
			0xED,       // in eax, dx
			0xEE,       // out dx, al
			0xEF,       // out dx, eax
			0xC3,       // ret
		];
		ram.write_phys(0x10_0000, code);
		let batch = compile_batch(&ram, 0, &[0x10_0000], false, false, true, 0, false, true, 0x1000, false)
			.expect("wave 8 io_in/io_out must compile into valid WASM batch");
		assert_eq!(&batch.wasm[0..4], b"\0asm");
		assert!(batch.entries.len() == 1);
	}

	#[test]
	fn compiles_wave18_sahf_lahf_cwd_xchg16() {
		let mut ram = Ram::zeroed(0x11_0000);
		let code32: &[u8] = &[
			0x9F, // lahf
			0x9E, // sahf
			0x66, 0x99, // cwd
			0x66, 0x93, // xchg ax, bx
			0xC3, // ret
		];
		ram.write_phys(0x10_0000, code32);
		let batch = compile_batch(&ram, 0, &[0x10_0000], false, false, true, 0, false, true, 0x1000, false)
			.expect("wave 18 sahf/lahf/cwd/xchg16 must compile into valid WASM batch");
		assert_eq!(&batch.wasm[0..4], b"\0asm");
		assert_eq!(batch.entries.len(), 1);
	}

	#[test]
	fn rep_stos_loop_uses_block_exit_and_emits_valid_wasm_header() {
		// B9 10 00 00 00 (mov ecx, 16); F3 AB (rep stosd); C3 (ret)
		let mut ram = Ram::zeroed(0x11_0000);
		ram[0x1000..0x1008].copy_from_slice(&[0xB9, 0x10, 0x00, 0x00, 0x00, 0xF3, 0xAB, 0xC3]);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, true, 0x100, false).expect("batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
		assert!(batch.code_pages.contains(&0x1000));
	}

	#[test]
	fn compiles_32bit_tight_loop_and_discovers_cfg() {
		// 0x1000: 83 E9 01 (sub ecx, 1); 75 FB (jne 0x1000); C3 (ret)
		let mut ram = Ram::zeroed(0x11_0000);
		ram[0x1000..0x1006].copy_from_slice(&[0x83, 0xE9, 0x01, 0x75, 0xFB, 0xC3]);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, true, 0x100, false).expect("batch");
		assert!(batch.entries.len() >= 2);
		assert_eq!(batch.entries[0].0, 0x1000);
		assert_eq!(batch.entries[1].0, 0x1005);
	}

	#[test]
	fn compiles_16bit_real_mode_loop() {
		// 0x1000: 49 (dec cx); 75 FD (jne 0x1000); C3 (ret)
		let mut ram = Ram::zeroed(0x11_0000);
		ram[0x1000..0x1004].copy_from_slice(&[0x49, 0x75, 0xFD, 0xC3]);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, false, 0, false, true, 0x100, false).expect("batch");
		assert!(batch.entries.len() >= 2);
	}

	#[test]
	fn compiles_16bit_moffs_les_lds_and_lea() {
		let mut ram = Ram::zeroed(0x11_0000);
		let code: &[u8] = &[
			0xA0, 0x34, 0x12, // mov al, [0x1234]
			0xA1, 0x36, 0x12, // mov ax, [0x1236]
			0xA2, 0x38, 0x12, // mov [0x1238], al
			0xA3, 0x3A, 0x12, // mov [0x123A], ax
			0xC4, 0x5E, 0x06, // les bx, [bp+6]
			0xC5, 0x76, 0x0A, // lds si, [bp+10]
			0x8C, 0xC0, // mov ax, es
			0x8D, 0x5A, 0x04, // lea bx, [bp+si+4]
			0xC3, // ret
		];
		ram[0x1000..0x1000 + code.len()].copy_from_slice(code);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, false, 0, false, true, 0x100, false).expect("batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
		assert!(batch.wasm.len() > 200);
	}

	#[test]
	fn compiles_16bit_pushf_and_popf_and_guards_v86() {
		let mut ram = Ram::zeroed(0x11_0000);
		// pushf; cli; popf; ret
		ram[0x1000..0x1004].copy_from_slice(&[0x9C, 0xFA, 0x9D, 0xC3]);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, false, 0, false, true, 0x100, false).expect("real-mode batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
		assert!(batch.wasm.len() > 200);

		// pm16 compiles pushf; popf; ret cleanly.
		ram[0x1010..0x1013].copy_from_slice(&[0x9C, 0x9D, 0xC3]);
		let empty = HashSet::new();
		let pm16_batch = compile_batch_dedup_excluding_ex(&ram, 0, &[0x1010], &[], false, false, false, true, 0, true, false, false, false, 0x100, false, &empty).expect("pm16 batch");
		assert_eq!(&pm16_batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert!(pm16_batch.wasm.len() > 200);

		// V86 with IOPL < 3 (iopl_ok=false) must bail on both pushf and popf.
		ram[0x1020..0x1024].copy_from_slice(&[0x9C, 0xC3, 0x9D, 0xC3]);
		let v86_pushf = compile_batch_dedup_inner(&ram, 0, &[0x1020], &[], false, false, false, false, false, 0, 0xFFFF, true, false, false, false, true, false, 0x100, false, &empty);
		assert!(v86_pushf.is_none());
		let v86_popf = compile_batch_dedup_inner(&ram, 0, &[0x1022], &[], false, false, false, false, false, 0, 0xFFFF, true, false, false, false, true, false, 0x100, false, &empty);
		assert!(v86_popf.is_none());
	}

	#[test]
	fn pm16_skips_real_mode_load_seg_ptr16() {
		let mut ram = Ram::zeroed(0x11_0000);
		let code: &[u8] = &[
			0xC4, 0x5E, 0x06, // les bx, [bp+6]
			0xC3, // ret
		];
		ram[0x1000..0x1000 + code.len()].copy_from_slice(code);
		// With pm16=true, LES must bail instead of emitting real-mode sel << 4 base math.
		let empty = HashSet::new();
		let batch = compile_batch_dedup_excluding_ex(&ram, 0, &[0x1000], &[], false, false, false, true, 0, false, false, false, true, 0x100, false, &empty);
		assert!(batch.is_none());
	}

	#[test]
	fn compiles_fs_gs_lock_and_new_opcodes() {
		let mut ram = Ram::zeroed(0x11_0000);
		let code: &[u8] = &[
			0x64, 0xA1, 0x00, 0x00, 0x00, 0x00, // mov eax, fs:[0]
			0x65, 0x8B, 0x1D, 0x20, 0x00, 0x00, 0x00, // mov ebx, gs:[0x20]
			0xF0, 0x0F, 0xC1, 0x01, // lock xadd [ecx], eax
			0xF0, 0x0F, 0xB1, 0x11, // lock cmpxchg [ecx], edx
			0xF0, 0xFF, 0x09, // lock dec dword ptr [ecx]
			0x0F, 0xAF, 0x01, // imul eax, [ecx]
			0x0F, 0xBA, 0xE0, 0x05, // bt eax, 5
			0x0F, 0xBA, 0x29, 0x03, // bts dword ptr [ecx], 3
			0x0F, 0xAB, 0x19, // bts [ecx], ebx
			0x0F, 0xA4, 0xD8, 0x04, // shld eax, ebx, 4
			0x0F, 0xAC, 0xD8, 0x04, // shrd eax, ebx, 4
			0x0F, 0xC8, // bswap eax
			0x0F, 0x94, 0x01, // sete byte ptr [ecx]
			0x0F, 0x45, 0x01, // cmovne eax, [ecx]
			0x87, 0x01, // xchg [ecx], eax
			0xF7, 0x31, // div dword ptr [ecx]
			0xC3, // ret
		];
		ram[0x1000..0x1000 + code.len()].copy_from_slice(code);
		let batch = compile_batch(&ram, 0, &[0x1000], true, false, true, 0, false, true, 0x100, false);
		assert!(batch.is_none()); // unpaged ram with paging=true returns None on page walk

		// Now compile unpaged to verify decode + emit produces valid single-block WASM containing all opcodes.
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, true, 0x100, false).expect("batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
		// Verify we did not hit a Bail inside the block (single block, > 100 bytes emitted).
		assert!(batch.wasm.len() > 200);
	}

	#[test]
	fn lock_rejects_non_lockable_opcode() {
		// F0 90 (lock nop) must bail immediately at 0x1000.
		let mut ram = Ram::zeroed(0x11_0000);
		ram[0x1000..0x1003].copy_from_slice(&[0xF0, 0x90, 0xC3]);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, true, 0x100, false);
		assert!(batch.is_none());
	}

	#[test]
	fn rep_movs_and_stos_paged_fast_path_emits_valid_wasm() {
		let mut ram = Ram::zeroed(0x20_0000);
		// Set up minimal identity-mapped 4 MiB PSE page directory at 0x100000
		let pde: u32 = 0x0000_0087; // Present | Writable | User | PS (4 MiB)
		ram[0x10_0000..0x10_0004].copy_from_slice(&pde.to_le_bytes());
		ram[0x1000..0x1005].copy_from_slice(&[0xF3, 0xA5, 0xF3, 0xAA, 0xC3]); // rep movsd; rep stosb; ret
		let batch = compile_batch(&ram, 0x10_0000, &[0x1000], true, false, true, 0, false, true, 0x100, false).expect("batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
		assert!(batch.wasm.len() > 250);
	}

	#[test]
	fn pop_mem_smc_safe_compiles_valid_wasm() {
		let mut ram = Ram::zeroed(0x11_0000);
		// pop dword ptr [0x00001080]; pop dword ptr [esp]; ret
		let code: &[u8] = &[0x8F, 0x05, 0x80, 0x10, 0x00, 0x00, 0x8F, 0x04, 0x24, 0xC3];
		ram[0x1000..0x1000 + code.len()].copy_from_slice(code);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, true, 0x100, false).expect("batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
	}

	#[test]
	fn compiles_mov_cr3_flush() {
		let mut ram = Ram::zeroed(0x11_0000);
		// mov eax, cr3; mov cr3, eax; ret
		let code: &[u8] = &[0x0F, 0x20, 0xD8, 0x0F, 0x22, 0xD8, 0xC3];
		ram[0x1000..0x1000 + code.len()].copy_from_slice(code);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, true, 0x100, false).expect("batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
	}

	#[test]
	fn compiles_retf() {
		assert_eq!(core::mem::offset_of!(JitState, cr3), ST_CR3 as usize);
		assert_eq!(core::mem::offset_of!(JitState, cs_sel), ST_CS_SEL as usize);
		assert_eq!(core::mem::offset_of!(JitState, xmm), ST_XMM as usize);
		assert_eq!(core::mem::offset_of!(JitState, cr0), ST_CR0 as usize);
		assert_eq!(core::mem::offset_of!(JitState, es_sel), ST_ES_SEL as usize);
		assert_eq!(core::mem::offset_of!(JitState, ds_sel), ST_DS_SEL as usize);
		assert_eq!(core::mem::offset_of!(JitState, ss_sel), ST_SS_SEL as usize);
		assert_eq!(core::mem::offset_of!(JitState, v86_seg_dirty), ST_V86_SEG_DIRTY as usize);
		assert_eq!(core::mem::offset_of!(JitState, r3_iret_ok), ST_R3_IRET_OK as usize);
		assert_eq!(core::mem::offset_of!(JitState, r1_iret_ok), ST_R1_IRET_OK as usize);
		assert_eq!(core::mem::offset_of!(JitState, seg_limit), ST_SEG_LIMIT as usize);
		let mut ram = Ram::zeroed(0x11_0000);
		// retf
		ram[0x1000] = 0xCB;
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, true, 0x100, false).expect("batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
		// retf 4
		ram[0x1010..0x1013].copy_from_slice(&[0xCA, 0x04, 0x00]);
		let batch2 = compile_batch(&ram, 0, &[0x1010], false, false, true, 0, false, true, 0x100, false).expect("batch2");
		assert_eq!(&batch2.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch2.entries, vec![(0x1010, 0)]);
	}

	#[test]
	fn non_pae_pse36_and_rsvd_pde_bail() {
		let mut ram = Ram::zeroed(0x40_0000);
		// Non-PAE PD at 0x2000 mapping 0..4 MiB via 4 MiB PS PDE; code at 0x1000.
		ram[0x1000] = 0xC3; // ret
		ram.write_phys(0x2000, &0x0000_0083u32.to_le_bytes());
		assert!(compile_batch(&ram, 0x2000, &[0x1000], true, false, true, 0, false, true, 0x100, false).is_some());
		// PSE-36 high physical bit 13 set must bail instead of aliasing to low 4 GiB.
		ram.write_phys(0x2000, &0x0000_2083u32.to_le_bytes());
		assert!(compile_batch(&ram, 0x2000, &[0x1000], true, false, true, 0, false, true, 0x100, false).is_none());
		// Reserved bit 21 set must bail so vibe-cpu delivers #PF(RSVD=1).
		ram.write_phys(0x2000, &0x0020_0083u32.to_le_bytes());
		assert!(compile_batch(&ram, 0x2000, &[0x1000], true, false, true, 0, false, true, 0x100, false).is_none());
	}

	#[test]
	fn compiles_xlatb() {
		let mut ram = Ram::zeroed(0x11_0000);
		// xlatb; ret
		ram[0x1000..0x1002].copy_from_slice(&[0xD7, 0xC3]);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, true, 0x100, false).expect("batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
	}

	#[test]
	fn pae_2m_large_page_translates_marks_ad_and_rejects_reserved_bits() {
		let mut ram = Ram::zeroed(0x40_0000);
		let pdpt_pa: u64 = 0x10_0000;
		let pd_pa: u64 = 0x10_1000;
		ram.write_phys(pdpt_pa, &(pd_pa | 1).to_le_bytes());
		// PDE[0]: 2 MiB identity page at PA 0x0, Present | RW | User | PS | PAT(bit 12)
		let pde_ok: u64 = 0x0000_1087;
		ram.write_phys(pd_pa, &pde_ok.to_le_bytes());
		let cr3 = (pdpt_pa as u32) | 0x1C;
		assert_eq!(
			JitContext::translate_page_ro(&ram, cr3, 0x10_3456, true, true, false, true),
			Some((0x10_3000, true))
		);
		assert_eq!(JitContext::translate_page_ro(&ram, cr3, 0x0A_0000, true, true, false, false), None);
		assert_eq!(
			JitContext::translate_page_and_mark_ad(&mut ram, cr3, 0x10_3000, true, true, false, true, None),
			Some((0x10_3000, true, false))
		);
		let mut buf = [0u8; 8];
		ram.read_phys(pd_pa, &mut buf);
		assert_eq!(u64::from_le_bytes(buf) & 0x60, 0x20);
		assert_eq!(
			JitContext::translate_page_and_mark_ad(&mut ram, cr3, 0x10_3000, true, true, true, true, None),
			Some((0x10_3000, true, true))
		);
		ram.read_phys(pd_pa, &mut buf);
		assert_eq!(u64::from_le_bytes(buf) & 0x60, 0x60);
		// Reserved bit 13 (0x0000_2000) must be rejected by both walkers.
		ram.write_phys(pd_pa, &(pde_ok | 0x0000_2000).to_le_bytes());
		assert_eq!(JitContext::translate_page_ro(&ram, cr3, 0x10_3000, true, true, false, true), None);
		assert_eq!(JitContext::translate_page_and_mark_ad(&mut ram, cr3, 0x10_3000, true, true, false, true, None), None);
	}

	#[test]
	fn pae_4k_page_sets_pde_a_and_pte_ad_and_enforces_user_wp() {
		let mut ram = Ram::zeroed(0x40_0000);
		let pdpt_pa: u64 = 0x10_0000;
		let pd_pa: u64 = 0x10_1000;
		let pt_pa: u64 = 0x10_2000;
		let target_pa: u64 = 0x15_0000;
		let va: u32 = 0x0000_2000;
		ram.write_phys(pdpt_pa, &(pd_pa | 1).to_le_bytes());
		ram.write_phys(pd_pa, &(pt_pa | 0x7).to_le_bytes());
		ram.write_phys(pt_pa + 2 * 8, &(target_pa | 0x5).to_le_bytes());
		let cr3 = pdpt_pa as u32;
		assert_eq!(JitContext::translate_page_ro(&ram, cr3, va, true, true, true, true), None);
		assert_eq!(
			JitContext::translate_page_and_mark_ad(&mut ram, cr3, va, true, true, false, true, None),
			Some((target_pa as u32, false, false))
		);
		let mut buf = [0u8; 8];
		ram.read_phys(pd_pa, &mut buf);
		assert_eq!(u64::from_le_bytes(buf) & 0x20, 0x20);
		ram.read_phys(pt_pa + 2 * 8, &mut buf);
		assert_eq!(u64::from_le_bytes(buf) & 0x60, 0x20);
		ram.write_phys(pt_pa + 2 * 8, &(target_pa | 0x3).to_le_bytes());
		assert_eq!(JitContext::translate_page_ro(&ram, cr3, va, true, true, false, true), None);
		assert_eq!(
			JitContext::translate_page_and_mark_ad(&mut ram, cr3, va, true, true, true, false, None),
			Some((target_pa as u32, true, true))
		);
	}

	#[test]
	fn compiles_pae_2m_large_page_batch_valid_wasm() {
		let mut ram = Ram::zeroed(0x40_0000);
		let pdpt_pa: u64 = 0x10_0000;
		let pd_pa: u64 = 0x10_1000;
		ram.write_phys(pdpt_pa, &(pd_pa | 1).to_le_bytes());
		ram.write_phys(pd_pa, &0x0000_0083u64.to_le_bytes());
		ram.write_phys(0x1000, &[0xB8, 0x01, 0x00, 0x00, 0x00, 0xC3]);
		let batch = compile_batch(&ram, pdpt_pa as u32, &[0x1000], true, true, true, 0, false, true, 0x100, false)
			.expect("PAE 2 MiB batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
		assert!(batch.code_pages.contains(&0x1000));
	}

	#[test]
	fn flush_tlb_nonglobal_preserves_only_global_slots() {
		let mut ram = Ram::zeroed(0x40_0000);
		let pdpt_pa: u64 = 0x10_0000;
		let pd_pa: u64 = 0x10_1000;
		let pt_pa: u64 = 0x10_2000;
		ram.write_phys(pdpt_pa, &(pd_pa | 1).to_le_bytes());
		ram.write_phys(pd_pa, &(pt_pa | 0x7).to_le_bytes());
		// PTE[1] (VA 0x1000): non-global (P|RW|U)
		ram.write_phys(pt_pa + 1 * 8, &(0x15_0000u64 | 0x7).to_le_bytes());
		// PTE[2] (VA 0x2000): global (P|RW|G)
		ram.write_phys(pt_pa + 2 * 8, &(0x16_0000u64 | 0x103).to_le_bytes());
		let mut ctx = JitContext::default();
		let cr3 = pdpt_pa as u32;
		assert_eq!(ctx.fill_tlb_pge(&mut ram, cr3, 0x1000, true, true, true, true, None, true), 1);
		assert_eq!(ctx.fill_tlb_pge(&mut ram, cr3, 0x2000, true, true, true, false, None, true), 1);
		assert_eq!(ctx.tlb_r[1] as u32, 1);
		assert_eq!(ctx.tlb_r[2] as u32, 2);
		assert_eq!(ctx.tlb_w[2] as u32, 2);
		ctx.flush_tlb_nonglobal();
		assert_eq!(ctx.tlb_r[1] as u32, TLB_INVALID);
		assert_eq!(ctx.tlb_w[1] as u32, TLB_INVALID);
		assert_eq!(ctx.tlb_r[2] as u32, 2);
		assert_eq!(ctx.tlb_w[2] as u32, 2);
		ctx.flush_tlb();
		assert_eq!(ctx.tlb_r[2] as u32, TLB_INVALID);
		assert_eq!(ctx.tlb_w[2] as u32, TLB_INVALID);
	}

	#[test]
	fn max_block_insns_truncation_emits_fallthrough_terminator() {
		let mut ram = Ram::zeroed(0x10_0000);
		let mut code = vec![0x90u8; 70];
		code.push(0xC3); // ret
		ram.write_phys(0x1000, &code);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, true, 0x100, false)
			.expect("long straight-line block batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert!(batch.entries.iter().any(|&(eip, _)| eip == 0x1000));
		assert!(batch.entries.iter().any(|&(eip, _)| eip == 0x1040));
	}

	#[test]
	fn compiles_mov_from_cr2() {
		let mut ram = Ram::zeroed(0x10_0000);
		ram.write_phys(0x1000, &[0x0F, 0x20, 0xD7, 0xC3]);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, true, 0x100, false)
			.expect("mov edi, cr2 batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
	}

	fn count_subslice(haystack: &[u8], needle: &[u8]) -> usize {
		if needle.is_empty() || haystack.len() < needle.len() {
			return 0;
		}
		haystack.windows(needle.len()).filter(|w| *w == needle).count()
	}

	#[test]
	fn real_mode_linear_code_addr_and_a20_hma_emission() {
		assert_eq!(linear_code_addr(0xFFFF0, 0x0010, false, false, false, false), 0x00000);
		assert_eq!(linear_code_addr(0xFFFF0, 0x0010, false, false, false, true), 0x100000);
		assert_eq!(linear_code_addr(0xFFFF0, 0xFFFF, false, false, false, false), 0x0FFEF);
		assert_eq!(linear_code_addr(0xFFFF0, 0xFFFF, false, false, false, true), 0x10FFEF);
		assert_eq!(linear_code_addr(0xFFFF0, 0x0010, false, true, false, false), 0x100000);
		assert_eq!(linear_code_addr(0xFFFF0, 0x0010, false, false, true, false), 0x100000);

		let mut ram = Ram::zeroed(0x20_0000);
		let empty = HashSet::new();
		// Put `mov ax, [si]; ret` at both IVT (0x00000) and HMA (0x100000).
		let code: &[u8] = &[0x8B, 0x04, 0xC3];
		ram.write_phys(0x00000, code);
		ram.write_phys(0x100000, code);

		let mut mask_fffff = WasmBuf::new();
		mask_fffff.u32c(0xFFFFF);
		mask_fffff.u8(op::I32_AND);

		let mut hma_cmp = WasmBuf::new();
		hma_cmp.u32c(0x100000);
		hma_cmp.u8(op::I32_LT_U);

		let a20_off = compile_batch_dedup_excluding_nobfs_pm16_a20(
			&ram, 0, &[0x0010], &[], false, false, false, false, false, 0xFFFF0, u32::MAX, false, true, false, true, 0x100, false, &empty, false,
		).expect("real mode a20=false HMA wrap batch");
		assert!(a20_off.code_pages.contains(&0x00000));
		assert!(!a20_off.code_pages.contains(&0x100000));
		assert_eq!(count_subslice(&a20_off.wasm, &mask_fffff.bytes), 2);
		assert_eq!(count_subslice(&a20_off.wasm, &hma_cmp.bytes), 0);

		let a20_on = compile_batch_dedup_excluding_nobfs_pm16_a20(
			&ram, 0, &[0x0010], &[], false, false, false, false, true, 0xFFFF0, u32::MAX, false, true, false, true, 0x100, false, &empty, false,
		).expect("real mode a20=true HMA batch");
		assert!(a20_on.code_pages.contains(&0x100000));
		assert!(!a20_on.code_pages.contains(&0x00000));
		assert_eq!(count_subslice(&a20_on.wasm, &mask_fffff.bytes), 0);
		assert_eq!(count_subslice(&a20_on.wasm, &hma_cmp.bytes), 2);
	}

	#[test]
	fn real_mode_pop_and_mov_es_ds_reload_bases_and_guard_fs_null_shortcut() {
		let mut ram = Ram::zeroed(0x20_0000);
		let empty = HashSet::new();
		// pop es; pop ds; mov es, ax; mov ds, bx; ret
		let es_ds_code: &[u8] = &[0x07, 0x1F, 0x8E, 0xC0, 0x8E, 0xDB, 0xC3];
		ram.write_phys(0x1000, es_ds_code);
		// pop fs; pop gs; ret
		let fs_gs_code: &[u8] = &[0x0F, 0xA1, 0x0F, 0xA9, 0xC3];
		ram.write_phys(0x1020, fs_gs_code);

		let mut reload_es = WasmBuf::new();
		reload_es.lget(L_STATE);
		reload_es.load32(ST_ES_BASE);
		reload_es.lset(L_ES_BASE);

		let mut reload_ds = WasmBuf::new();
		reload_ds.lget(L_STATE);
		reload_ds.load32(ST_DS_BASE);
		reload_ds.lset(L_DS_BASE);

		let mut null_shortcut = WasmBuf::new();
		null_shortcut.u32c(0xFFFC);
		null_shortcut.u8(op::I32_AND);

		let rm_es_ds = compile_batch_dedup_excluding_nobfs_pm16_a20(
			&ram, 0, &[0x1000], &[], false, false, false, false, true, 0, u32::MAX, false, true, false, true, 0x100, false, &empty, false,
		).expect("real mode es/ds reload batch");
		// Prologue + pop es + mov es, ax (and same for ds).
		assert_eq!(count_subslice(&rm_es_ds.wasm, &reload_es.bytes), 3);
		assert_eq!(count_subslice(&rm_es_ds.wasm, &reload_ds.bytes), 3);

		let pm32_es_ds = compile_batch_dedup_excluding_nobfs_pm16_a20(
			&ram, 0, &[0x1000], &[], false, false, true, false, true, 0, u32::MAX, false, true, false, true, 0x100, false, &empty, false,
		).expect("pm32 es/ds batch");
		// Flat 32-bit mode loads ES/DS base only in the prologue.
		assert_eq!(count_subslice(&pm32_es_ds.wasm, &reload_es.bytes), 1);
		assert_eq!(count_subslice(&pm32_es_ds.wasm, &reload_ds.bytes), 1);

		let rm_fs_gs = compile_batch_dedup_excluding_nobfs_pm16_a20(
			&ram, 0, &[0x1020], &[], false, false, false, false, true, 0, u32::MAX, false, true, false, true, 0x100, false, &empty, false,
		).expect("real mode fs/gs pop batch");
		assert_eq!(count_subslice(&rm_fs_gs.wasm, &null_shortcut.bytes), 0);

		let pm32_fs_gs = compile_batch_dedup_excluding_nobfs_pm16_a20(
			&ram, 0, &[0x1020], &[], false, false, true, false, true, 0, u32::MAX, false, true, false, true, 0x100, false, &empty, false,
		).expect("pm32 fs/gs pop batch");
		assert_eq!(count_subslice(&pm32_fs_gs.wasm, &null_shortcut.bytes), 2);
	}

	#[test]
	fn unpaged_straddling_write_checks_next_page_smc() {
		let mut ram = Ram::zeroed(0x20_0000);
		let empty = HashSet::new();
		// Real-mode writes to [si]: 1-byte, 2-byte, and 4-byte.
		ram.write_phys(0x1000, &[0x88, 0x04, 0xC3]); // mov [si], al; ret
		ram.write_phys(0x1010, &[0x89, 0x04, 0xC3]); // mov [si], ax; ret
		ram.write_phys(0x1020, &[0x66, 0x89, 0x04, 0xC3]); // mov [si], eax; ret
		// 32-bit unpaged write: mov [esi], eax; ret
		ram.write_phys(0x1030, &[0x89, 0x06, 0xC3]);

		let mut tlb_miss_call = WasmBuf::new();
		tlb_miss_call.u32c(1);
		tlb_miss_call.call(IMP_TLB_MISS);

		let mut next_page_miss_arg = WasmBuf::new();
		next_page_miss_arg.lget(L_VPN);
		next_page_miss_arg.u32c(12);
		next_page_miss_arg.u8(op::I32_SHL);
		next_page_miss_arg.u32c(1);
		next_page_miss_arg.call(IMP_TLB_MISS);

		let mut next_vpn_inc = WasmBuf::new();
		next_vpn_inc.lget(L_VPN);
		next_vpn_inc.u32c(1);
		next_vpn_inc.u8(op::I32_ADD);
		next_vpn_inc.ltee(L_VPN);

		let boundary_check = |width: u32| {
			let mut b = WasmBuf::new();
			b.lget(L_ADDR);
			b.u32c(0xFFF);
			b.u8(op::I32_AND);
			b.u32c(4096 - width);
			b.u8(op::I32_GT_U);
			b.bytes
		};

		let rm_w1 = compile_batch_dedup_excluding_nobfs_pm16_a20(
			&ram, 0, &[0x1000], &[], false, false, false, false, false, 0, u32::MAX, false, true, false, true, 0x100, false, &empty, false,
		).expect("rm w1 batch");
		assert_eq!(count_subslice(&rm_w1.wasm, &tlb_miss_call.bytes), 1);
		assert_eq!(count_subslice(&rm_w1.wasm, &next_page_miss_arg.bytes), 0);

		for a20 in [false, true] {
			let rm_w2 = compile_batch_dedup_excluding_nobfs_pm16_a20(
				&ram, 0, &[0x1010], &[], false, false, false, false, a20, 0, u32::MAX, false, true, false, true, 0x100, false, &empty, false,
			).expect("rm w2 batch");
			assert_eq!(count_subslice(&rm_w2.wasm, &boundary_check(2)), 1);
			assert_eq!(count_subslice(&rm_w2.wasm, &next_vpn_inc.bytes), 1);
			assert_eq!(count_subslice(&rm_w2.wasm, &next_page_miss_arg.bytes), 1);
			assert_eq!(count_subslice(&rm_w2.wasm, &tlb_miss_call.bytes), 2);

			let rm_w4 = compile_batch_dedup_excluding_nobfs_pm16_a20(
				&ram, 0, &[0x1020], &[], false, false, false, false, a20, 0, u32::MAX, false, true, false, true, 0x100, false, &empty, false,
			).expect("rm w4 batch");
			assert_eq!(count_subslice(&rm_w4.wasm, &boundary_check(4)), 1);
			assert_eq!(count_subslice(&rm_w4.wasm, &next_vpn_inc.bytes), 1);
			assert_eq!(count_subslice(&rm_w4.wasm, &next_page_miss_arg.bytes), 1);
			assert_eq!(count_subslice(&rm_w4.wasm, &tlb_miss_call.bytes), 2);
		}

		let pm32_w4 = compile_batch_dedup_excluding_nobfs_pm16_a20(
			&ram, 0, &[0x1030], &[], false, false, true, false, true, 0, u32::MAX, false, true, false, true, 0x100, false, &empty, false,
		).expect("pm32 w4 batch");
		assert_eq!(count_subslice(&pm32_w4.wasm, &boundary_check(4)), 1);
		assert_eq!(count_subslice(&pm32_w4.wasm, &next_vpn_inc.bytes), 1);
		assert_eq!(count_subslice(&pm32_w4.wasm, &next_page_miss_arg.bytes), 1);
		assert_eq!(count_subslice(&pm32_w4.wasm, &tlb_miss_call.bytes), 2);

		// Confirm host fill_tlb_pge allows page N (0x2000) and flags EXIT_SMC on protected page N+1 (0x3000).
		let mut ctx = JitContext::default();
		ctx.code_pages.insert(0x3000);
		assert_eq!(ctx.fill_tlb_pge(&mut ram, 0, 0x2FFE, false, false, true, false, None, false), 1);
		assert_eq!(ctx.fill_tlb_pge(&mut ram, 0, 0x3000, false, false, true, false, None, false), 0);
		assert_eq!(ctx.state.exit_reason, EXIT_SMC);
		assert_eq!(ctx.state.miss_va, 0x3000);
	}
}
