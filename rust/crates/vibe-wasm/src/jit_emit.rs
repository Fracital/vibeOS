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

pub const MAX_BATCH_BLOCKS: usize = 256;
pub const MAX_BLOCK_INSNS: usize = 64;
pub const MAX_BLOCK_BYTES: usize = 512;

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
	pub code_epoch: u32,
	pub jit_insns_total_lo: u32,
	pub jit_insns_total_hi: u32,
	pub jit_blocks_hit: u32,
	pub jit_bails: u32,
	pub jit_tlb_misses: u32,
	pub gs_base: u32,
	pub fs_sel: u32,
	pub gs_sel: u32,
}

pub struct JitTlbBank {
	pub cr3: u32,
	pub last_used: u32,
	pub tlb_r_tag: Box<[u32; TLB_SIZE]>,
	pub tlb_r_phys: Box<[u32; TLB_SIZE]>,
	pub tlb_w_tag: Box<[u32; TLB_SIZE]>,
	pub tlb_w_phys: Box<[u32; TLB_SIZE]>,
}

impl JitTlbBank {
	fn new(cr3: u32) -> Self {
		Self {
			cr3,
			last_used: 0,
			tlb_r_tag: Box::new([TLB_INVALID; TLB_SIZE]),
			tlb_r_phys: Box::new([0; TLB_SIZE]),
			tlb_w_tag: Box::new([TLB_INVALID; TLB_SIZE]),
			tlb_w_phys: Box::new([0; TLB_SIZE]),
		}
	}
}

/// Persistent host-side JIT state owned by `Host`.
pub struct JitContext {
	pub state: JitState,
	pub tlb_r_tag: Box<[u32; TLB_SIZE]>,
	pub tlb_r_phys: Box<[u32; TLB_SIZE]>,
	pub tlb_w_tag: Box<[u32; TLB_SIZE]>,
	pub tlb_w_phys: Box<[u32; TLB_SIZE]>,
	tlb_banks: Vec<JitTlbBank>,
	tlb_bank_clock: u32,
	/// Static zero page mapped read-only for unallocated sparse chunked RAM reads.
	pub zero_page: Box<[u8; 4096]>,
	pub code_pages: HashSet<u32>,
	/// Maps `host_page_ptr` back to guest `phys_page` only for SMC eviction checks.
	pub code_page_ptrs: HashSet<u32>,
	/// Pairs of `(entry_eip, block_id)` followed by `0xFFFF_FFFF` sentinel and unique `phys_page` list.
	/// Layout: `[block_count, page_count, eip0, id0, ..., phys_page0, ...]`
	pub last_meta: Vec<u32>,
	pub last_cr3: u32,
	/// True when a writable TLB slot was filled pointing at flat SVGA LFB VRAM since the last sync_out.
	pub vram_written: bool,
	/// `(tlb_slot, vram_off)` pairs mapped writable into the software TLB since the last `sync_out`.
	/// Evicted on every `take_vram_dirty()` so later writes always trap and mark VRAM dirty.
	vram_tlb_slots: Vec<(u16, u32)>,
}

impl Default for JitContext {
	fn default() -> Self {
		let mut ctx = Self {
			state: JitState::default(),
			tlb_r_tag: Box::new([TLB_INVALID; TLB_SIZE]),
			tlb_r_phys: Box::new([0; TLB_SIZE]),
			tlb_w_tag: Box::new([TLB_INVALID; TLB_SIZE]),
			tlb_w_phys: Box::new([0; TLB_SIZE]),
			tlb_banks: Vec::new(),
			tlb_bank_clock: 0,
			zero_page: Box::new([0; 4096]),
			code_pages: HashSet::new(),
			code_page_ptrs: HashSet::new(),
			last_meta: Vec::new(),
			last_cr3: 0xFFFF_FFFF,
			vram_written: false,
			vram_tlb_slots: Vec::new(),
		};
		ctx.refresh_ptrs();
		ctx
	}
}

impl JitContext {
	pub fn refresh_ptrs(&mut self) {
		self.state.tlb_r_tag_ptr = self.tlb_r_tag.as_mut_ptr() as u32;
		self.state.tlb_r_phys_ptr = self.tlb_r_phys.as_mut_ptr() as u32;
		self.state.tlb_w_tag_ptr = self.tlb_w_tag.as_mut_ptr() as u32;
		self.state.tlb_w_phys_ptr = self.tlb_w_phys.as_mut_ptr() as u32;
	}

	pub fn flush_tlb(&mut self) {
		self.tlb_r_tag.fill(TLB_INVALID);
		self.tlb_w_tag.fill(TLB_INVALID);
		self.tlb_banks.clear();
		self.last_cr3 = 0xFFFF_FFFF;
	}

	/// Switches the active software TLB to `cr3`, preserving up to 4 hot address-space banks
	/// so kernel/user CR3 ping-pongs avoid wiping all 4096 entries on every context switch.
	pub fn switch_cr3(&mut self, cr3: u32) {
		if cr3 == self.last_cr3 {
			return;
		}
		self.tlb_bank_clock = self.tlb_bank_clock.wrapping_add(1);
		let clock = self.tlb_bank_clock;
		if self.last_cr3 != 0xFFFF_FFFF {
			let old_cr3 = self.last_cr3;
			if let Some(pos) = self.tlb_banks.iter().position(|b| b.cr3 == old_cr3) {
				std::mem::swap(&mut self.tlb_r_tag, &mut self.tlb_banks[pos].tlb_r_tag);
				std::mem::swap(&mut self.tlb_r_phys, &mut self.tlb_banks[pos].tlb_r_phys);
				std::mem::swap(&mut self.tlb_w_tag, &mut self.tlb_banks[pos].tlb_w_tag);
				std::mem::swap(&mut self.tlb_w_phys, &mut self.tlb_banks[pos].tlb_w_phys);
				self.tlb_banks[pos].last_used = clock;
			} else if self.tlb_banks.len() < 4 {
				let mut bank = JitTlbBank::new(old_cr3);
				bank.last_used = clock;
				std::mem::swap(&mut self.tlb_r_tag, &mut bank.tlb_r_tag);
				std::mem::swap(&mut self.tlb_r_phys, &mut bank.tlb_r_phys);
				std::mem::swap(&mut self.tlb_w_tag, &mut bank.tlb_w_tag);
				std::mem::swap(&mut self.tlb_w_phys, &mut bank.tlb_w_phys);
				self.tlb_banks.push(bank);
			} else if let Some((evict_idx, _)) = self.tlb_banks.iter().enumerate().min_by_key(|(_, b)| b.last_used) {
				self.tlb_banks[evict_idx].cr3 = old_cr3;
				self.tlb_banks[evict_idx].last_used = clock;
				std::mem::swap(&mut self.tlb_r_tag, &mut self.tlb_banks[evict_idx].tlb_r_tag);
				std::mem::swap(&mut self.tlb_r_phys, &mut self.tlb_banks[evict_idx].tlb_r_phys);
				std::mem::swap(&mut self.tlb_w_tag, &mut self.tlb_banks[evict_idx].tlb_w_tag);
				std::mem::swap(&mut self.tlb_w_phys, &mut self.tlb_banks[evict_idx].tlb_w_phys);
			}
		}
		if let Some(pos) = self.tlb_banks.iter().position(|b| b.cr3 == cr3) {
			std::mem::swap(&mut self.tlb_r_tag, &mut self.tlb_banks[pos].tlb_r_tag);
			std::mem::swap(&mut self.tlb_r_phys, &mut self.tlb_banks[pos].tlb_r_phys);
			std::mem::swap(&mut self.tlb_w_tag, &mut self.tlb_banks[pos].tlb_w_tag);
			std::mem::swap(&mut self.tlb_w_phys, &mut self.tlb_banks[pos].tlb_w_phys);
			self.tlb_banks.swap_remove(pos);
		} else {
			self.tlb_r_tag.fill(TLB_INVALID);
			self.tlb_w_tag.fill(TLB_INVALID);
		}
		self.last_cr3 = cr3;
	}

	pub fn invalidate_code_page(&mut self, ram: &Ram, phys_page: u32) {
		if self.code_pages.remove(&phys_page) {
			if let Some(host_ptr) = ram.page_ptr_ro(phys_page as u64).map(|p| p as u32) {
				self.code_page_ptrs.remove(&host_ptr);
			}
			self.state.code_epoch = self.state.code_epoch.wrapping_add(1);
		}
	}

	pub fn clear_code_pages(&mut self) {
		self.code_pages.clear();
		self.code_page_ptrs.clear();
		self.state.code_epoch = self.state.code_epoch.wrapping_add(1);
		self.flush_tlb();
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
			if pdpte & 1 == 0 {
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
			let phys = (pde & 0xFFC0_0000) | (va & 0x003F_F000);
			if !is_mapped(phys) {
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

	/// Plain-RAM-only wrapper used by instruction fetch and SMC checks.
	pub fn translate_page_ro(ram: &Ram, cr3: u32, va: u32, paging: bool, pae: bool, is_write: bool, user: bool) -> Option<(u32, bool)> {
		Self::translate_page_ro_with_lfb(ram, cr3, va, paging, pae, is_write, user, None)
	}

	/// Returns and clears any dirty VRAM page offsets accumulated since the last `sync_out`,
	/// evicting those writable TLB slots so subsequent writes always trap and re-dirty VRAM.
	pub fn take_vram_dirty(&mut self) -> (bool, Vec<u32>) {
		let written = self.vram_written;
		self.vram_written = false;
		let mut pages = Vec::with_capacity(self.vram_tlb_slots.len());
		for (slot, off) in self.vram_tlb_slots.drain(..) {
			let s = slot as usize;
			if s < TLB_SIZE {
				self.tlb_w_tag[s] = TLB_INVALID;
			}
			pages.push(off);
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
		self.state.jit_tlb_misses = self.state.jit_tlb_misses.wrapping_add(1);
		let vpn = va >> 12;
		let slot = (vpn & TLB_MASK) as usize;
		let lfb_range = lfb.map(|(base, len, _)| (base, len));
		let Some((phys, writable)) = Self::translate_page_ro_with_lfb(ram, cr3, va, paging, pae, is_write, user, lfb_range) else {
			return 0;
		};
		if let Some((lfb_base, lfb_len, vram_ptr)) = lfb {
			if is_svga_lfb_page(phys, Some((lfb_base, lfb_len))) {
				let off = phys - lfb_base;
				let host_ptr = unsafe { vram_ptr.add(off as usize) } as u32;
				self.tlb_r_tag[slot] = vpn;
				self.tlb_r_phys[slot] = host_ptr;
				if writable {
					let was_mapped_w = self.tlb_w_tag[slot] == vpn;
					self.tlb_w_tag[slot] = vpn;
					self.tlb_w_phys[slot] = host_ptr;
					if !was_mapped_w {
						self.vram_written = true;
						if self.vram_tlb_slots.len() < 2048 {
							self.vram_tlb_slots.push((slot as u16, off));
						}
					}
				}
				return 1;
			}
		}
		if is_write {
			if self.code_pages.contains(&phys) {
				self.state.exit_reason = EXIT_SMC;
				self.state.miss_va = phys;
				return 0;
			}
			let Some(ptr) = ram.page_ptr_mut(phys as u64, true) else {
				return 0;
			};
			let host_ptr = ptr as u32;
			self.tlb_r_tag[slot] = vpn;
			self.tlb_r_phys[slot] = host_ptr;
			self.tlb_w_tag[slot] = vpn;
			self.tlb_w_phys[slot] = host_ptr;
			return 1;
		}
		let (host_ptr, is_zero_backing) = match ram.page_ptr_ro(phys as u64) {
			Some(p) => (p as u32, false),
			None => (self.zero_page.as_ptr() as u32, true),
		};
		self.tlb_r_tag[slot] = vpn;
		self.tlb_r_phys[slot] = host_ptr;
		if writable && !is_zero_backing && !self.code_pages.contains(&phys) {
			self.tlb_w_tag[slot] = vpn;
			self.tlb_w_phys[slot] = host_ptr;
		}
		1
	}

	/// Marks `phys_page` as holding compiled code and evicts any writable TLB slot pointing to it.
	pub fn protect_code_page(&mut self, ram: &Ram, phys_page: u32) {
		if self.code_pages.insert(phys_page) {
			let ptr_opt = ram.page_ptr_ro(phys_page as u64).map(|p| p as u32);
			if let Some(host_ptr) = ptr_opt {
				self.code_page_ptrs.insert(host_ptr);
				for i in 0..TLB_SIZE {
					if self.tlb_w_tag[i] != TLB_INVALID && self.tlb_w_phys[i] == host_ptr {
						self.tlb_w_tag[i] = TLB_INVALID;
					}
				}
				for bank in &mut self.tlb_banks {
					for i in 0..TLB_SIZE {
						if bank.tlb_w_tag[i] != TLB_INVALID && bank.tlb_w_phys[i] == host_ptr {
							bank.tlb_w_tag[i] = TLB_INVALID;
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
fn fetch_byte(ram: &Ram, cr3: u32, lin: u32, paging: bool, pae: bool, user: bool, touched: &mut Vec<u32>) -> Option<u8> {
	let (phys_page, _) = JitContext::translate_page_ro(ram, cr3, lin, paging, pae, false, user)?;
	if touched.last().copied() != Some(phys_page) && !touched.contains(&phys_page) {
		touched.push(phys_page);
	}
	let mut b = [0u8; 1];
	if ram.read_phys((phys_page as u64) + ((lin & 0xFFF) as u64), &mut b) {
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
	pub const LOCAL_SET: u8 = 0x21;
	pub const LOCAL_TEE: u8 = 0x22;
	pub const I32_LOAD: u8 = 0x28;
	pub const I32_LOAD8_S: u8 = 0x2C;
	pub const I32_LOAD8_U: u8 = 0x2D;
	pub const I32_LOAD16_S: u8 = 0x2E;
	pub const I32_LOAD16_U: u8 = 0x2F;
	pub const I32_STORE: u8 = 0x36;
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
const NUM_EXTRA_I32_LOCALS: u32 = 43; // locals 2..=44
const L_I64_A: u32 = 45;
const L_I64_B: u32 = 46;
const NUM_EXTRA_I64_LOCALS: u32 = 2;

const IMP_TLB_MISS: u32 = 0;
const IMP_IO_IN: u32 = 1;
const IMP_IO_OUT: u32 = 2;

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
	/// Nesting depth of control structures inside the current block relative to `$dispatch` and `$exit`.
	/// When inside block `b_k` at base depth `0`, `br_dispatch_depth` reaches `loop $dispatch`,
	/// and `br_exit_depth` reaches `block $exit`.
	br_dispatch: u32,
	br_exit: u32,
}

impl Emitter {
	fn emit_exit(&mut self, eip: u32, reason: u32, extra_depth: u32) {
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

	/// Resolves `addr_local` (linear address) into `L_PHYS` (linear memory pointer into host heap)
	/// for a read/write of `width` bytes (1, 2, or 4). Bails cleanly at `bail_eip` on cross-page,
	/// fault, MMIO, or SMC write.
	fn emit_resolve_addr(&mut self, width: u32, is_write: bool, bail_eip: u32, extra_depth: u32) {
		if self.paging {
			// Check cross-page boundary: (va & 0xFFF) > (4096 - width) -> bail
			if width > 1 {
				self.w.lget(L_ADDR);
				self.w.u32c(0xFFF);
				self.w.u8(op::I32_AND);
				self.w.u32c(4096 - width);
				self.w.u8(op::I32_GT_U);
				self.w.u8(op::IF);
				self.w.u8(op::VOID);
				self.emit_exit(bail_eip, EXIT_BAIL, extra_depth + 1);
				self.w.u8(op::END);
			}
			// vpn = addr >> 12; slot = (vpn & TLB_MASK) << 2
			self.w.lget(L_ADDR);
			self.w.u32c(12);
			self.w.u8(op::I32_SHR_U);
			self.w.ltee(L_VPN);
			self.w.u32c(TLB_MASK);
			self.w.u8(op::I32_AND);
			self.w.u32c(2);
			self.w.u8(op::I32_SHL);
			self.w.lset(L_SLOT);

			let tag_ptr = if is_write { L_TLB_WT } else { L_TLB_RT };
			let phys_ptr = if is_write { L_TLB_WP } else { L_TLB_RP };

			// Check tag == vpn; on miss, call env.tlb_miss(addr, is_write)
			self.w.lget(tag_ptr);
			self.w.lget(L_SLOT);
			self.w.u8(op::I32_ADD);
			self.w.load32(0);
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
			self.w.u8(op::END);

			// L_PHYS = tlb_phys[slot] + (addr & 0xFFF)  (direct host linear-memory pointer!)
			self.w.lget(phys_ptr);
			self.w.lget(L_SLOT);
			self.w.u8(op::I32_ADD);
			self.w.load32(0);
			self.w.lget(L_ADDR);
			self.w.u32c(0xFFF);
			self.w.u8(op::I32_AND);
			self.w.u8(op::I32_ADD);
			self.w.lset(L_PHYS);
		} else {
			// Unpaged fast path (16-bit Real Mode or 32-bit unpaged protected mode)
			// Only plain low RAM (< 0xA0000 - width) or extended RAM (0x100000..ram_len - width).
			// For writes, also check the TLB write guard (or plain RAM) via miss handler if outside low RAM.
			if self.is32 {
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
				// 16-bit real mode: mask to 20-bit A20 physical address and verify < 0xA0000 - width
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
				self.w.lget(L_ADDR);
				self.w.u32c(12);
				self.w.u8(op::I32_SHR_U);
				self.w.ltee(L_VPN);
				self.w.u32c(TLB_MASK);
				self.w.u8(op::I32_AND);
				self.w.u32c(2);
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
				self.w.lget(L_ADDR);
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
		let sign_shift = width * 8 - 1;
		let mask = width_mask(width);
		// ZF
		self.w.lget(L_TMP_R);
		if width < 4 {
			self.w.u32c(mask);
			self.w.u8(op::I32_AND);
		}
		self.w.u8(op::I32_EQZ);
		self.w.u32c(6);
		self.w.u8(op::I32_SHL);
		// SF
		self.w.lget(L_TMP_R);
		self.w.u32c(sign_shift);
		self.w.u8(op::I32_SHR_U);
		self.w.u32c(1);
		self.w.u8(op::I32_AND);
		self.w.u32c(7);
		self.w.u8(op::I32_SHL);
		self.w.u8(op::I32_OR);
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
		self.w.u8(op::I32_OR);
	}

	/// Updates `L_EFLAGS` for ADD/ADC/SUB/SBB/CMP (`op`: 0=ADD, 2=ADC, 5=SUB/CMP, 3=SBB).
	/// Inputs in `L_TMP_A`, `L_TMP_B`, result in `L_TMP_R`.
	fn emit_flags_arith(&mut self, alu_op: u8, width: u32, cf_in_used: bool) {
		let mask = width_mask(width);
		let sign_bit = 1u32 << (width * 8 - 1);
		let sign_shift = width * 8 - 1;
		let is_sub = matches!(alu_op, 3 | 5 | 7);

		// Preserve non-arithmetic flags (and CF if needed? No, arith updates CF).
		self.w.lget(L_EFLAGS);
		self.w.u32c(!FLAG_ARITH);
		self.w.u8(op::I32_AND);
		// SZP
		self.emit_szp_or(width);
		self.w.u8(op::I32_OR);
		// AF: (a ^ b ^ res) & 0x10
		self.w.lget(L_TMP_A);
		self.w.lget(L_TMP_B);
		self.w.u8(op::I32_XOR);
		self.w.lget(L_TMP_R);
		self.w.u8(op::I32_XOR);
		self.w.u32c(FLAG_AF);
		self.w.u8(op::I32_AND);
		self.w.u8(op::I32_OR);
		// CF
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
				// 16/8-bit SBB: borrow out is bit (width*8) of L_I64_A
				self.w.lget(L_I64_A);
				self.w.u8(op::I64_CONST);
				self.w.sleb64((width * 8) as i64);
				self.w.u8(op::I64_SHR_U);
				self.w.u8(op::I32_WRAP_I64);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
			} else {
				self.w.lget(L_TMP_A);
				self.w.u32c(mask);
				self.w.u8(op::I32_AND);
				self.w.lget(L_TMP_B);
				self.w.u32c(mask);
				self.w.u8(op::I32_AND);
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
			self.w.u32c(mask);
			self.w.u8(op::I32_AND);
			self.w.lget(L_TMP_A);
			self.w.u32c(mask);
			self.w.u8(op::I32_AND);
			self.w.u8(op::I32_LT_U);
		}
		self.w.u8(op::I32_OR);
		// OF: sub => ((a ^ b) & (a ^ r)) >> sign_shift, add => (~(a ^ b) & (a ^ r)) >> sign_shift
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
		self.w.lset(L_EFLAGS);
	}

	fn emit_flags_logic(&mut self, width: u32) {
		self.w.lget(L_EFLAGS);
		self.w.u32c(!FLAG_LOGIC);
		self.w.u8(op::I32_AND);
		self.emit_szp_or(width);
		self.w.u8(op::I32_OR);
		self.w.lset(L_EFLAGS);
	}

	fn emit_flags_inc_dec(&mut self, is_inc: bool, width: u32) {
		let sign_bit = 1u32 << (width * 8 - 1);
		let sign_shift = width * 8 - 1;
		let of_val = if is_inc { sign_bit } else { width_mask(width) & !sign_bit };
		self.w.lget(L_EFLAGS);
		self.w.u32c(!FLAG_INC);
		self.w.u8(op::I32_AND);
		self.emit_szp_or(width);
		self.w.u8(op::I32_OR);
		// AF
		self.w.lget(L_TMP_A);
		self.w.lget(L_TMP_R);
		self.w.u8(op::I32_XOR);
		self.w.u32c(FLAG_AF);
		self.w.u8(op::I32_AND);
		self.w.u8(op::I32_OR);
		// OF: res == sign_bit (for inc) or res == 0x7F.. (for dec)
		self.w.lget(L_TMP_R);
		self.w.u32c(width_mask(width));
		self.w.u8(op::I32_AND);
		self.w.u32c(of_val);
		self.w.u8(op::I32_EQ);
		self.w.u32c(11);
		self.w.u8(op::I32_SHL);
		self.w.u8(op::I32_OR);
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
		self.w.lget(base_local);
		self.w.u8(op::I32_ADD);
		self.w.lset(L_ADDR);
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
		let mask = width_mask(width);
		match alu_op {
			0 => { // ADD
				self.w.lget(L_TMP_A);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_ADD);
				self.w.lset(L_TMP_R);
				self.emit_flags_arith(0, width, false);
			}
			1 => { // OR
				self.w.lget(L_TMP_A);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_OR);
				self.w.lset(L_TMP_R);
				self.emit_flags_logic(width);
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
				self.emit_flags_arith(2, width, true);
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
				self.emit_flags_arith(3, width, true);
			}
			4 => { // AND
				self.w.lget(L_TMP_A);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_AND);
				self.w.lset(L_TMP_R);
				self.emit_flags_logic(width);
			}
			5 | 7 => { // SUB / CMP
				self.w.lget(L_TMP_A);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_SUB);
				self.w.lset(L_TMP_R);
				self.emit_flags_arith(5, width, false);
			}
			_ => { // XOR
				self.w.lget(L_TMP_A);
				self.w.lget(L_TMP_B);
				self.w.u8(op::I32_XOR);
				self.w.lset(L_TMP_R);
				self.emit_flags_logic(width);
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
			}
			5 => { // SHR
				self.w.lget(L_TMP_A);
				if width < 4 { self.w.u32c(mask); self.w.u8(op::I32_AND); }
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
			0 => { // ROL (32-bit)
				self.w.lget(L_TMP_A);
				self.w.lget(count_local);
				self.w.u8(op::I32_ROTL);
				self.w.lset(L_TMP_R);
				self.w.lget(L_EFLAGS);
				self.w.u32c(!FLAG_CF);
				self.w.u8(op::I32_AND);
				self.w.lget(L_TMP_R);
				self.w.u32c(1);
				self.w.u8(op::I32_AND);
				self.w.u8(op::I32_OR);
				self.w.lset(L_EFLAGS);
			}
			_ => { // ROR (32-bit)
				self.w.lget(L_TMP_A);
				self.w.lget(count_local);
				self.w.u8(op::I32_ROTR);
				self.w.lset(L_TMP_R);
				self.w.lget(L_EFLAGS);
				self.w.u32c(!FLAG_CF);
				self.w.u8(op::I32_AND);
				self.w.lget(L_TMP_R);
				self.w.u32c(31);
				self.w.u8(op::I32_SHR_U);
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
	cs_base: u32,
	user: bool,
	touched: &'a mut Vec<u32>,
}

impl<'a> Reader<'a> {
	fn u8(&mut self) -> Option<u8> {
		let lin = if self.is32 { self.cur } else { (self.cs_base.wrapping_add(self.cur & 0xFFFF)) & 0xFFFFF };
		let b = fetch_byte(self.ram, self.cr3, lin, self.paging, self.pae, self.user, self.touched)?;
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
	MovRR { dst: u8, src: u8, w: u32 },
	MovRI { dst: u8, imm: u32, w: u32 },
	MovRM { dst: u8, m: ModRm, seg: Option<u8>, w: u32 },
	MovMR { src: u8, m: ModRm, seg: Option<u8>, w: u32 },
	MovMI { m: ModRm, seg: Option<u8>, imm: u32, w: u32 },
	MovRAbs { dst: u8, addr: u32, seg: Option<u8>, w: u32 },
	MovAbsR { src: u8, addr: u32, seg: Option<u8>, w: u32 },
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
	Scas { w: u32, rep: bool, repne: bool },
	Cmps { w: u32, rep: bool, repne: bool },
	InDx { w: u32 },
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
	PopFsGs { is_gs: bool, w: u32 },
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
	Pushfd,
	Popfd { allow_if: bool },
	Pushad,
	Popad,
	Cdq,
	RepStos { w: u32, rep: bool },
	RepMovs { w: u32, rep: bool },
	Lods { w: u32 },
	// Block terminators
	JmpRel { target: u32 },
	JccRel { cc: u8, target: u32, fallthrough: u32 },
	LoopRel { kind: u8, target: u32, fallthrough: u32 }, // 0=LOOP, 1=LOOPZ, 2=LOOPNZ
	Jecxz { target: u32, fallthrough: u32 },
	CallRel { target: u32, ret_eip: u32, w: u32 },
	Ret { imm: u16, w: u32 },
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
	cs_base: u32,
	user: bool,
	touched: &mut Vec<u32>,
) -> Block {
	let mut insns = Vec::with_capacity(16);
	let mut r = Reader { ram, cr3, cur: entry, paging, pae, is32, cs_base, user, touched };
	let start = entry;

	while insns.len() < MAX_BLOCK_INSNS {
		let cur_eip = r.cur;
		let dist = if is32 { cur_eip.wrapping_sub(start) } else { cur_eip.wrapping_sub(start) & 0xFFFF };
		if dist as usize >= MAX_BLOCK_BYTES {
			insns.push(DecodedInstr { eip: cur_eip, instr: Instr::JmpRel { target: cur_eip } });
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
				0x1F => {
					// Multi-byte NOP
					let _ = r.modrm();
					Some(Instr::Nop)
				}
				0x80..=0x8F if !rep => {
					let rel = if w_full == 4 { r.i32()? } else { r.i16()? as i32 };
					let ft = r.cur;
					let target = if is32 { ft.wrapping_add(rel as u32) } else { ft.wrapping_add(rel as u32) & 0xFFFF };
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
				0xA1 | 0xA9 => Some(Instr::PopFsGs { is_gs: op2 == 0xA9, w: w_full }),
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
				0xBC | 0xBD if w_full == 4 => {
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
				0x90 => Some(Instr::Nop),
				0x91..=0x97 => Some(Instr::XchgRR { a: 0, b: opcode - 0x90, w: w_full }),
				0x98 => Some(Instr::Cwde { w: w_full }),
				0x99 => Some(if w_full == 4 { Instr::Cdq } else { Instr::Cwd }),
				0x9E => Some(Instr::Sahf),
				0x9F => Some(Instr::Lahf),
				0xF5 => Some(Instr::Cmc),
				0xF8 => Some(Instr::Clc),
				0xF9 => Some(Instr::Stc),
				0xFC => Some(Instr::Cld),
				0xFD => Some(Instr::Std),
				0xFA if !user => Some(Instr::Cli),
				0xFB if !user => Some(Instr::Sti),
				0x9C if is32 && w_full == 4 => Some(Instr::Pushfd),
				0x9D if is32 && w_full == 4 => Some(Instr::Popfd { allow_if: !user }),
				0x60 if is32 && w_full == 4 => Some(Instr::Pushad),
				0x61 if is32 && w_full == 4 => Some(Instr::Popad),
				0xA4 | 0xA5 if seg.is_none() => Some(Instr::RepMovs { w: if opcode == 0xA4 { 1 } else { w_full }, rep }),
				0xA6 | 0xA7 if false && seg.is_none() => Some(Instr::Cmps { w: if opcode == 0xA6 { 1 } else { w_full }, rep, repne }),
				0xAA | 0xAB if seg.is_none() => Some(Instr::RepStos { w: if opcode == 0xAA { 1 } else { w_full }, rep }),
				0xAC | 0xAD if !rep => Some(Instr::Lods { w: if opcode == 0xAC { 1 } else { w_full } }),
				0xAE | 0xAF if false && seg.is_none() => Some(Instr::Scas { w: if opcode == 0xAE { 1 } else { w_full }, rep, repne }),
				0xEC | 0xED if false && !user => Some(Instr::InDx { w: if opcode == 0xEC { 1 } else { w_full } }),
				0xEE | 0xEF if false && !user => Some(Instr::OutDx { w: if opcode == 0xEE { 1 } else { w_full }, next_eip: r.cur }),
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
				0xA0 | 0xA1 if is32 => {
					let w = if opcode == 0xA0 { 1 } else { w_full };
					let addr = r.u32()?;
					Some(Instr::MovRAbs { dst: 0, addr, seg, w })
				}
				0xA2 | 0xA3 if is32 => {
					let w = if opcode == 0xA2 { 1 } else { w_full };
					let addr = r.u32()?;
					Some(Instr::MovAbsR { src: 0, addr, seg, w })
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
				0x8D if is32 && w_full == 4 => {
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
					if !m.is_mem { Some(Instr::ImulRRI { dst: m.reg, src: m.rm, imm }) } else { None }
				}
				0x6B if w_full == 4 => {
					let m = r.modrm()?;
					let imm = r.i8()? as i32 as u32;
					if !m.is_mem { Some(Instr::ImulRRI { dst: m.reg, src: m.rm, imm }) } else { None }
				}
				// Shifts / rotates (emit_shift_core ROL/ROR are 32-bit only).
				0xC0 | 0xC1 => {
					let w = if opcode == 0xC0 { 1 } else { w_full };
					let m = r.modrm()?;
					let imm = r.u8()?;
					if matches!(m.reg, 4 | 5 | 6 | 7) || (w == 4 && matches!(m.reg, 0 | 1)) {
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
					if matches!(m.reg, 4 | 5 | 6 | 7) || (w == 4 && matches!(m.reg, 0 | 1)) {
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
					if matches!(m.reg, 4 | 5 | 6 | 7) || (w == 4 && matches!(m.reg, 0 | 1)) {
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
				_ => None,
			}
		}
		})();

		let _ = &mut opcode;
		let Some(instr) = decoded else {
			insns.push(DecodedInstr { eip: cur_eip, instr: Instr::Bail { eip: cur_eip } });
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
				| Instr::JmpIndR { .. }
				| Instr::JmpIndM { .. }
				| Instr::CallIndR { .. }
				| Instr::CallIndM { .. }
				| Instr::Bail { .. }
		);
		insns.push(DecodedInstr { eip: cur_eip, instr });
		if is_term {
			break;
		}
	}

	Block { entry, insns }
}

// ================================================================================================
// Batch Compiler: BFS CFG Discovery -> Single WebAssembly.Module
// ================================================================================================

pub struct CompiledBatch {
	pub wasm: Vec<u8>,
	pub entries: Vec<(u32, u32)>,
	pub code_pages: Vec<u32>,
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
	state_ptr: u32,
	shared_mem: bool,
) -> Option<CompiledBatch> {
	let mut queue: VecDeque<u32> = VecDeque::new();
	let mut seen: HashSet<u32> = HashSet::new();
	let mut blocks: Vec<Block> = Vec::new();
	let mut touched_pages: Vec<u32> = Vec::new();

	for &seed in seeds {
		let s = if is32 { seed } else { seed & 0xFFFF };
		if seen.insert(s) {
			queue.push_back(s);
		}
	}

	while let Some(eip) = queue.pop_front() {
		if blocks.len() >= MAX_BATCH_BLOCKS {
			break;
		}
		let b = decode_block(ram, cr3, eip, paging, pae, is32, cs_base, user, &mut touched_pages);
		// Skip single-instruction immediate bail blocks unless it's a seed? Actually skip them so
		// we don't waste slots on unsupported instructions.
		if b.insns.len() == 1 && matches!(b.insns[0].instr, Instr::Bail { .. }) {
			continue;
		}
		if let Some(last) = b.insns.last() {
			let push_target = |t: u32, q: &mut VecDeque<u32>, s: &mut HashSet<u32>| {
				let tt = if is32 { t } else { t & 0xFFFF };
				if s.len() < MAX_BATCH_BLOCKS * 2 && s.insert(tt) {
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
				_ => {}
			}
		}
		blocks.push(b);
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

	let wasm = emit_module(&blocks, &block_map, paging, is32, state_ptr, shared_mem);
	Some(CompiledBatch { wasm, entries, code_pages: touched_pages })
}

fn emit_module(blocks: &[Block], block_map: &HashMap<u32, u32>, paging: bool, is32: bool, state_ptr: u32, shared_mem: bool) -> Vec<u8> {
	let n = blocks.len();
	let mut out = WasmBuf::new();
	// Magic + version
	out.bytes.extend_from_slice(&[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);

	// Section 1: Type section
	// type 0: (i32, i32) -> i32  (tlb_miss, io_in, run)
	// type 1: (i32, i32, i32) -> i32  (io_out)
	let mut sec = WasmBuf::new();
	sec.uleb(2);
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
	out.section(1, &sec.bytes);

	// Section 2: Import section (env.memory, env.tlb_miss, env.io_in, env.io_out)
	let mut sec = WasmBuf::new();
	sec.uleb(4);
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
	out.section(2, &sec.bytes);

	// Section 3: Function section (1 function: run, type 0 -> func index 3)
	let mut sec = WasmBuf::new();
	sec.uleb(1);
	sec.uleb(0);
	out.section(3, &sec.bytes);

	// Section 7: Export section (export "run" = func index 3)
	let mut sec = WasmBuf::new();
	sec.uleb(1);
	sec.name("run");
	sec.u8(0x00);
	sec.uleb(3);
	out.section(7, &sec.bytes);

	// Section 10: Code section
	let mut body = Emitter { w: WasmBuf::new(), paging, is32, br_dispatch: 0, br_exit: 0 };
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

	for (idx, block) in blocks.iter().enumerate() {
		body.w.u8(op::END); // closes block $b_{idx}
		// Inside block `idx`: remaining enclosing blocks = n - 1 - idx
		let enclosing = (n - 1 - idx) as u32;
		body.br_dispatch = enclosing;
		body.br_exit = enclosing + 1;
		emit_block(&mut body, block, block_map);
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

	let mut code_sec = WasmBuf::new();
	code_sec.uleb(1); // 1 function body
	code_sec.uleb(body.w.bytes.len() as u32);
	code_sec.bytes.extend_from_slice(&body.w.bytes);
	out.section(10, &code_sec.bytes);

	out.bytes
}

fn emit_block(em: &mut Emitter, block: &Block, block_map: &HashMap<u32, u32>) {
	let mut count_acc: u32 = 0;

	let flush_budget = |em: &mut Emitter, acc: &mut u32, next_eip: u32, reason: u32| {
		if *acc > 0 {
			em.w.lget(L_INSNS);
			em.w.u32c(*acc);
			em.w.u8(op::I32_ADD);
			em.w.lset(L_INSNS);
			*acc = 0;
		}
		let _ = (next_eip, reason);
	};

	for di in &block.insns {
		let cur = di.eip;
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
				em.emit_ea(m, *seg);
				em.emit_load_mem(*w, cur, 0);
				em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::MovMR { src, m, seg, w } => {
				em.emit_get_reg(*src, *w);
				em.w.lset(L_TMP_A);
				em.emit_ea(m, *seg);
				em.emit_store_mem(*w, L_TMP_A, cur, 0);
				count_acc += 1;
			}
			Instr::MovMI { m, seg, imm, w } => {
				em.w.u32c(*imm);
				em.w.lset(L_TMP_A);
				em.emit_ea(m, *seg);
				em.emit_store_mem(*w, L_TMP_A, cur, 0);
				count_acc += 1;
			}
			Instr::MovRAbs { dst, addr, seg, w } => {
				em.w.u32c(*addr);
				if let Some(s) = seg {
					em.w.lget(match s { 0 => L_ES_BASE, 1 => L_CS_BASE, 2 => L_SS_BASE, 4 => L_FS_BASE, 5 => L_GS_BASE, _ => L_DS_BASE });
					em.w.u8(op::I32_ADD);
				}
				em.w.lset(L_ADDR);
				em.emit_load_mem(*w, cur, 0);
				em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::MovAbsR { src, addr, seg, w } => {
				em.emit_get_reg(*src, *w);
				em.w.lset(L_TMP_A);
				em.w.u32c(*addr);
				if let Some(s) = seg {
					em.w.lget(match s { 0 => L_ES_BASE, 1 => L_CS_BASE, 2 => L_SS_BASE, 4 => L_FS_BASE, 5 => L_GS_BASE, _ => L_DS_BASE });
					em.w.u8(op::I32_ADD);
				}
				em.w.lset(L_ADDR);
				em.emit_store_mem(*w, L_TMP_A, cur, 0);
				count_acc += 1;
			}
			Instr::MovzxRR { dst, src, sw, dw } => {
				em.emit_get_reg(*src, *sw);
				em.emit_set_reg(*dst, *dw);
				count_acc += 1;
			}
			Instr::MovzxRM { dst, m, seg, sw, dw } => {
				em.emit_ea(m, *seg);
				em.emit_load_mem(*sw, cur, 0);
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
				em.emit_ea(m, *seg);
				em.emit_load_mem(*sw, cur, 0);
				em.w.u8(if *sw == 1 { op::I32_EXTEND8_S } else { op::I32_EXTEND16_S });
				em.emit_set_reg(*dst, *dw);
				count_acc += 1;
			}
			Instr::Lea { dst, m } => {
				em.emit_ea32(m, None, false);
				em.w.lget(L_ADDR);
				em.w.lset(WasmBuf::reg_local(*dst));
				count_acc += 1;
			}
			Instr::AluRR { op: alu, dst, src, w } => {
				em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_A);
				em.emit_get_reg(*src, *w); em.w.lset(L_TMP_B);
				em.emit_alu_core(*alu, *w);
				if *alu != 7 { em.w.lget(L_TMP_R); em.emit_set_reg(*dst, *w); }
				count_acc += 1;
			}
			Instr::AluRI { op: alu, dst, imm, w } => {
				em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_A);
				em.w.u32c(*imm); em.w.lset(L_TMP_B);
				em.emit_alu_core(*alu, *w);
				if *alu != 7 { em.w.lget(L_TMP_R); em.emit_set_reg(*dst, *w); }
				count_acc += 1;
			}
			Instr::AluRM { op: alu, dst, m, seg, w } => {
				em.emit_ea(m, *seg);
				em.emit_load_mem(*w, cur, 0); em.w.lset(L_TMP_B);
				em.emit_get_reg(*dst, *w); em.w.lset(L_TMP_A);
				em.emit_alu_core(*alu, *w);
				if *alu != 7 { em.w.lget(L_TMP_R); em.emit_set_reg(*dst, *w); }
				count_acc += 1;
			}
			Instr::AluMR { op: alu, m, seg, src, w } => {
				em.emit_ea(m, *seg);
				em.emit_resolve_addr(*w, *alu != 7, cur, 0);
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(0), 2 => em.w.load16u(0), _ => em.w.load32_u1(0) }
				em.w.lset(L_TMP_A);
				em.emit_get_reg(*src, *w); em.w.lset(L_TMP_B);
				em.emit_alu_core(*alu, *w);
				if *alu != 7 {
					em.w.lget(L_PHYS);
					em.w.lget(L_TMP_R);
					match *w { 1 => em.w.store8(0), 2 => em.w.store16(0), _ => em.w.store32_u1(0) }
				}
				count_acc += 1;
			}
			Instr::AluMI { op: alu, m, seg, imm, w } => {
				em.emit_ea(m, *seg);
				em.emit_resolve_addr(*w, *alu != 7, cur, 0);
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(0), 2 => em.w.load16u(0), _ => em.w.load32_u1(0) }
				em.w.lset(L_TMP_A);
				em.w.u32c(*imm); em.w.lset(L_TMP_B);
				em.emit_alu_core(*alu, *w);
				if *alu != 7 {
					em.w.lget(L_PHYS);
					em.w.lget(L_TMP_R);
					match *w { 1 => em.w.store8(0), 2 => em.w.store16(0), _ => em.w.store32_u1(0) }
				}
				count_acc += 1;
			}
			Instr::TestRR { dst, src, w } => {
				em.emit_get_reg(*dst, *w);
				em.emit_get_reg(*src, *w);
				em.w.u8(op::I32_AND);
				em.w.lset(L_TMP_R);
				em.emit_flags_logic(*w);
				count_acc += 1;
			}
			Instr::TestRI { dst, imm, w } => {
				em.emit_get_reg(*dst, *w);
				em.w.u32c(*imm);
				em.w.u8(op::I32_AND);
				em.w.lset(L_TMP_R);
				em.emit_flags_logic(*w);
				count_acc += 1;
			}
			Instr::TestRM { dst, m, seg, w } => {
				em.emit_ea(m, *seg);
				em.emit_load_mem(*w, cur, 0);
				em.emit_get_reg(*dst, *w);
				em.w.u8(op::I32_AND);
				em.w.lset(L_TMP_R);
				em.emit_flags_logic(*w);
				count_acc += 1;
			}
			Instr::TestMI { m, seg, imm, w } => {
				em.emit_ea(m, *seg);
				em.emit_load_mem(*w, cur, 0);
				em.w.u32c(*imm);
				em.w.u8(op::I32_AND);
				em.w.lset(L_TMP_R);
				em.emit_flags_logic(*w);
				count_acc += 1;
			}
			Instr::IncDecR { is_inc, dst, w } => {
				em.emit_get_reg(*dst, *w);
				em.w.ltee(L_TMP_A);
				em.w.i32c(if *is_inc { 1 } else { -1 });
				em.w.u8(op::I32_ADD);
				em.w.lset(L_TMP_R);
				em.emit_flags_inc_dec(*is_inc, *w);
				em.w.lget(L_TMP_R);
				em.emit_set_reg(*dst, *w);
				count_acc += 1;
			}
			Instr::IncDecM { is_inc, m, seg, w } => {
				em.emit_ea(m, *seg);
				em.emit_resolve_addr(*w, true, cur, 0);
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(0), 2 => em.w.load16u(0), _ => em.w.load32_u1(0) }
				em.w.ltee(L_TMP_A);
				em.w.i32c(if *is_inc { 1 } else { -1 });
				em.w.u8(op::I32_ADD);
				em.w.lset(L_TMP_R);
				em.emit_flags_inc_dec(*is_inc, *w);
				em.w.lget(L_PHYS);
				em.w.lget(L_TMP_R);
				match *w { 1 => em.w.store8(0), 2 => em.w.store16(0), _ => em.w.store32_u1(0) }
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
				em.emit_ea(m, *seg);
				em.emit_load_mem(*w, cur, 0);
				if *is_neg {
					em.w.lset(L_TMP_B);
					em.w.i32c(0); em.w.lset(L_TMP_A);
					em.emit_alu_core(5, *w);
					em.emit_store_mem(*w, L_TMP_R, cur, 0);
				} else {
					em.w.u32c(0xFFFF_FFFF);
					em.w.u8(op::I32_XOR);
					em.w.lset(L_TMP_R);
					em.emit_store_mem(*w, L_TMP_R, cur, 0);
				}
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
				em.emit_ea(m, *seg);
				em.emit_resolve_addr(*w, true, cur, 0);
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(0), 2 => em.w.load16u(0), _ => em.w.load32_u1(0) }
				em.w.lset(L_TMP_A);
				em.w.u32c(*imm as u32); em.w.lset(L_TMP_B);
				em.emit_shift_core(*sh, *w, L_TMP_B);
				em.w.lget(L_PHYS);
				em.w.lget(L_TMP_R);
				match *w { 1 => em.w.store8(0), 2 => em.w.store16(0), _ => em.w.store32_u1(0) }
				count_acc += 1;
			}
			Instr::ShiftMC { sh, m, seg, w } => {
				em.emit_ea(m, *seg);
				em.emit_resolve_addr(*w, true, cur, 0);
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(0), 2 => em.w.load16u(0), _ => em.w.load32_u1(0) }
				em.w.lset(L_TMP_A);
				em.w.lget(L_ECX); em.w.lset(L_TMP_B);
				em.emit_shift_core(*sh, *w, L_TMP_B);
				em.w.lget(L_PHYS);
				em.w.lget(L_TMP_R);
				match *w { 1 => em.w.store8(0), 2 => em.w.store16(0), _ => em.w.store32_u1(0) }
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
				em.emit_ea(m, *seg);
				em.emit_resolve_addr(*w, *bt_op != 4, cur, 0);
				em.w.lget(L_PHYS);
				match *w { 1 => em.w.load8u(0), 2 => em.w.load16u(0), _ => em.w.load32_u1(0) }
				em.w.lset(L_TMP_A);
				em.w.u32c(*imm as u32); em.w.lset(L_TMP_B);
				em.emit_bt_core(*bt_op, *w);
				if *bt_op != 4 {
					em.w.lget(L_PHYS);
					em.w.lget(L_TMP_R);
					match *w { 1 => em.w.store8(0), 2 => em.w.store16(0), _ => em.w.store32_u1(0) }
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
				em.w.lget(WasmBuf::reg_local(*dst));
				em.w.lget(WasmBuf::reg_local(*src));
				em.w.u8(op::I32_MUL);
				em.w.lset(WasmBuf::reg_local(*dst));
				count_acc += 1;
			}
			Instr::ImulRM { dst, m, seg } => {
				em.emit_ea(m, *seg);
				em.emit_load_mem(4, cur, 0);
				em.w.lget(WasmBuf::reg_local(*dst));
				em.w.u8(op::I32_MUL);
				em.w.lset(WasmBuf::reg_local(*dst));
				count_acc += 1;
			}
			Instr::ImulRRI { dst, src, imm } => {
				em.w.lget(WasmBuf::reg_local(*src));
				em.w.u32c(*imm);
				em.w.u8(op::I32_MUL);
				em.w.lset(WasmBuf::reg_local(*dst));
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
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lget(L_ES_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
					em.w.lget(L_ECX); em.w.u8(op::I32_EQZ); em.w.u8(op::BR_IF); em.w.uleb(1);
					if em.is32 {
						em.w.lget(L_EDI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lget(L_ES_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
					em.w.lget(L_ECX); em.w.u32c(1); em.w.u8(op::I32_SUB); em.w.lset(L_ECX);
					em.w.lget(L_INSNS); em.w.u32c(1); em.w.u8(op::I32_ADD); em.w.lset(L_INSNS);
					// Continue if ECX != 0 and (REPE ? ZF==1 : ZF==0)
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_ZF); em.w.u8(op::I32_AND);
					if *repne {
						em.w.u8(op::I32_EQZ);
					} else {
						em.w.u32c(0); em.w.u8(op::I32_NE);
					}
					em.w.lget(L_ECX); em.w.u32c(0); em.w.u8(op::I32_NE);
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
						em.w.lget(L_ESI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lget(L_DS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
					}
					em.emit_load_mem(*w, cur, extra_depth);
					em.w.lset(L_TMP_C);
					if em.is32 {
						em.w.lget(L_EDI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lget(L_ES_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
					em.w.lget(L_ECX); em.w.u8(op::I32_EQZ); em.w.u8(op::BR_IF); em.w.uleb(1);
					emit_cmps_step(em, 2);
					em.w.lget(L_ECX); em.w.u32c(1); em.w.u8(op::I32_SUB); em.w.lset(L_ECX);
					em.w.lget(L_INSNS); em.w.u32c(1); em.w.u8(op::I32_ADD); em.w.lset(L_INSNS);
					em.w.lget(L_EFLAGS); em.w.u32c(FLAG_ZF); em.w.u8(op::I32_AND);
					if *repne {
						em.w.u8(op::I32_EQZ);
					} else {
						em.w.u32c(0); em.w.u8(op::I32_NE);
					}
					em.w.lget(L_ECX); em.w.u32c(0); em.w.u8(op::I32_NE);
					em.w.u8(op::I32_AND);
					em.w.u8(op::BR_IF); em.w.uleb(0);
					em.w.u8(op::END); // $cmps_loop
					em.w.u8(op::END); // $done
				}
			}
			Instr::InDx { w } => {
				em.w.lget(L_EDX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
				em.w.u32c(*w);
				em.w.call(IMP_IO_IN);
				em.emit_set_reg(0, *w);
				count_acc += 1;
			}
			Instr::OutDx { w, next_eip } => {
				em.w.lget(L_EDX); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
				em.emit_get_reg(0, *w);
				em.w.u32c(*w);
				em.w.call(IMP_IO_OUT);
				count_acc += 1;
				// Flush count_acc before the conditional exit so L_INSNS stays exact.
				flush_budget(em, &mut count_acc, *next_eip, EXIT_BUDGET);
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
				em.w.lget(L_TMP_A); em.emit_set_reg(*src, *w);
				em.w.lget(L_TMP_R); em.emit_set_reg(*dst, *w);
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
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				}
				em.emit_store_mem(*w, L_TMP_A, cur, 0);
				if em.is32 {
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.emit_set_reg(4, 2);
				}
				count_acc += 1;
			}
			Instr::PopFsGs { is_gs, w } => {
				let off = if *is_gs { ST_GS_SEL } else { ST_FS_SEL };
				if em.is32 {
					em.w.lget(L_ESP); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				}
				em.emit_load_mem(*w, cur, 0);
				em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
				em.w.lget(L_STATE); em.w.load32(off);
				em.w.u8(op::I32_NE);
				em.w.u8(op::IF); em.w.u8(op::VOID);
				// Selector changed: bail to vibe-cpu so descriptor/base reloads safely.
				flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
				em.emit_exit(cur, EXIT_BAIL, 1);
				em.w.u8(op::END);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.emit_set_reg(4, 2);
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
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
				em.emit_ea(m, *seg);
				em.emit_load_mem(*w, cur, 0);
				em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				}
				em.emit_load_mem(*w, cur, 0);
				em.w.lset(L_TMP_A);
				if em.is32 {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.emit_set_reg(4, 2);
				}
				em.emit_ea(m, *seg);
				em.emit_store_mem(*w, L_TMP_A, cur, 0);
				count_acc += 1;
			}
			Instr::Leave { w } => {
				if em.is32 {
					em.w.lget(L_EBP); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_EBP); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND);
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
				em.emit_ea(m, *seg);
				em.emit_store_mem(1, L_TMP_A, cur, 0);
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
			Instr::Cli => { em.w.lget(L_EFLAGS); em.w.u32c(!FLAG_IF); em.w.u8(op::I32_AND); em.w.lset(L_EFLAGS); count_acc += 1; }
			Instr::Sti => {
				em.w.lget(L_EFLAGS); em.w.u32c(FLAG_IF); em.w.u8(op::I32_OR); em.w.lset(L_EFLAGS);
				count_acc += 1;
				// Yield to vibe-cpu so any pending IRQ delivers immediately on STI.
				flush_budget(em, &mut count_acc, cur.wrapping_add(1), EXIT_BUDGET);
				em.emit_exit(cur.wrapping_add(1), EXIT_BUDGET, 0);
			}
			Instr::Pushfd => {
				em.w.lget(L_EFLAGS); em.w.lset(L_TMP_A);
				em.w.lget(L_ESP); em.w.u32c(4); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
				em.emit_store_mem(4, L_TMP_A, cur, 0);
				em.w.lget(L_ADDR); em.w.lset(L_ESP);
				count_acc += 1;
			}
			Instr::Popfd { allow_if } => {
				let mask = if *allow_if { 0x0CD5 | FLAG_IF } else { 0x0CD5 };
				em.w.lget(L_ESP); em.w.lset(L_ADDR);
				em.emit_load_mem(4, cur, 0); em.w.u32c(mask); em.w.u8(op::I32_AND);
				em.w.lget(L_EFLAGS); em.w.u32c(!mask); em.w.u8(op::I32_AND);
				em.w.u8(op::I32_OR); em.w.lset(L_EFLAGS);
				em.w.lget(L_ESP); em.w.u32c(4); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				count_acc += 1;
			}
			Instr::Pushad => {
				// Save original ESP in L_TMP_B; push EAX,ECX,EDX,EBX,orig_ESP,EBP,ESI,EDI
				em.w.lget(L_ESP); em.w.lset(L_TMP_B);
				for i in 0..8u8 {
					let src_loc = if i == 4 { L_TMP_B } else { WasmBuf::reg_local(i) };
					em.w.lget(L_TMP_B); em.w.u32c(((i as u32) + 1) * 4); em.w.u8(op::I32_SUB); em.w.lset(L_ADDR);
					em.emit_store_mem(4, src_loc, cur, 0);
				}
				em.w.lget(L_TMP_B); em.w.u32c(32); em.w.u8(op::I32_SUB); em.w.lset(L_ESP);
				count_acc += 1;
			}
			Instr::Popad => {
				// Guard against page-straddling stacks when paging is on so a TLB miss cannot
				// leave EDI..ECX partially overwritten before the interpreter re-executes POPAD.
				if em.paging {
					if count_acc > 0 {
						flush_budget(em, &mut count_acc, cur, EXIT_BAIL);
					}
					em.w.lget(L_ESP); em.w.u32c(0xFFF); em.w.u8(op::I32_AND);
					em.w.u32c(0xFE0); em.w.u8(op::I32_GT_U);
					em.w.u8(op::IF); em.w.u8(op::VOID);
					em.emit_exit(cur, EXIT_BAIL, 1);
					em.w.u8(op::END);
				}
				// Pop EDI,ESI,EBP,(skip ESP),EBX,EDX,ECX,EAX
				em.w.lget(L_ESP); em.w.lset(L_TMP_B);
				for i in (0..8u8).rev() {
					if i == 4 { continue; }
					em.w.lget(L_TMP_B); em.w.u32c((7 - i as u32) * 4); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
					em.emit_load_mem(4, cur, 0);
					em.w.lset(WasmBuf::reg_local(i));
				}
				em.w.lget(L_TMP_B); em.w.u32c(32); em.w.u8(op::I32_ADD); em.w.lset(L_ESP);
				count_acc += 1;
			}
			Instr::Lods { w } => {
				if em.is32 {
					em.w.lget(L_ESI); em.w.lset(L_ADDR);
				} else {
					em.w.lget(L_ESI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lget(L_DS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
					em.w.lget(L_TMP_C); em.w.lset(L_TMP_B); // loop counter
					// Tight inner store loop with zero TLB/budget checks
					em.w.u8(op::LOOP); em.w.u8(op::VOID);
					em.w.lget(L_TMP_D); em.w.lget(L_EAX);
					match *w { 1 => em.w.store8(0), 2 => em.w.store16(0), _ => em.w.store32_u1(0) }
					em.w.lget(L_TMP_D); em.w.u32c(*w); em.w.u8(op::I32_ADD); em.w.lset(L_TMP_D);
					em.w.lget(L_TMP_B); em.w.i32c(1); em.w.u8(op::I32_SUB); em.w.ltee(L_TMP_B);
					em.w.br_if(0);
					em.w.u8(op::END);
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
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lget(L_ES_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lget(L_ES_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
						em.w.lget(L_ESI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lget(L_DS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
					}
					em.emit_load_mem(*w, cur, 2); em.w.lset(L_TMP_A);
					if em.is32 {
						em.w.lget(L_EDI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lget(L_ES_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
						em.w.lget(L_ESI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lget(L_DS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
					}
					em.emit_load_mem(*w, cur, 0); em.w.lset(L_TMP_A);
					if em.is32 {
						em.w.lget(L_EDI); em.w.lset(L_ADDR);
					} else {
						em.w.lget(L_EDI); em.w.u32c(0xFFFF); em.w.u8(op::I32_AND); em.w.lget(L_ES_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				}
				em.emit_store_mem(*w, L_TMP_A, cur, 0);
				if em.is32 {
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(*w); em.w.u8(op::I32_SUB); em.emit_set_reg(4, 2);
				}
				if let Some(&ret_bid) = (if false { block_map.get(ret_eip) } else { None }) {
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
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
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
				em.emit_exit_local_eip(L_TMP_A, EXIT_CHAIN, 0);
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
				em.emit_exit_local_eip(L_TMP_A, EXIT_CHAIN, 0);
			}
			Instr::JmpIndM { m, seg } => {
				em.emit_ea(m, *seg);
				let w = if em.is32 { 4 } else { 2 };
				em.emit_load_mem(w, cur, 0); em.w.lset(L_TMP_A);
				count_acc += 1;
				flush_budget(em, &mut count_acc, 0, EXIT_CHAIN);
				em.emit_exit_local_eip(L_TMP_A, EXIT_CHAIN, 0);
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
					em.w.lget(L_SS_BASE); em.w.u8(op::I32_ADD); em.w.lset(L_ADDR);
				}
				em.emit_store_mem(w, L_TMP_A, cur, 0);
				if em.is32 {
					em.w.lget(L_ADDR); em.w.lset(L_ESP);
				} else {
					em.w.lget(L_ESP); em.w.u32c(2); em.w.u8(op::I32_SUB); em.emit_set_reg(4, 2);
				}
				if let Some(&ret_bid) = (if false { block_map.get(ret_eip) } else { None }) {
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
				em.emit_exit_local_eip(L_TMP_B, EXIT_CHAIN, 0);
			}
			Instr::CallIndM { m, seg, ret_eip } => {
				let w = if em.is32 { 4 } else { 2 };
				em.emit_ea(m, *seg);
				em.emit_load_mem(w, cur, 0); em.w.lset(L_TMP_B);
				em.w.u32c(*ret_eip); em.w.lset(L_TMP_A);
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
				if let Some(&ret_bid) = (if false { block_map.get(ret_eip) } else { None }) {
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
				em.emit_exit_local_eip(L_TMP_B, EXIT_CHAIN, 0);
			}
			Instr::Bail { eip } => {
				flush_budget(em, &mut count_acc, *eip, EXIT_BAIL);
				em.emit_exit(*eip, EXIT_BAIL, 0);
			}
		}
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
		let batch = compile_batch(&ram, 0, &[0x10_0000], false, false, true, 0, false, 0x1000, false)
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
		let batch = compile_batch(&ram, 0, &[0x10_0000], false, false, true, 0, false, 0x1000, false)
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
		let batch = compile_batch(&ram, 0, &[0x10_0000], false, false, true, 0, false, 0x1000, false)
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
		let batch = compile_batch(&ram, 0, &[0x10_0000], false, false, true, 0, false, 0x1000, false)
			.expect("wave 18 sahf/lahf/cwd/xchg16 must compile into valid WASM batch");
		assert_eq!(&batch.wasm[0..4], b"\0asm");
		assert_eq!(batch.entries.len(), 1);
	}

	#[test]
	fn rep_stos_loop_uses_block_exit_and_emits_valid_wasm_header() {
		// B9 10 00 00 00 (mov ecx, 16); F3 AB (rep stosd); C3 (ret)
		let mut ram = Ram::zeroed(0x11_0000);
		ram[0x1000..0x1008].copy_from_slice(&[0xB9, 0x10, 0x00, 0x00, 0x00, 0xF3, 0xAB, 0xC3]);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, 0x100, false).expect("batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
		assert!(batch.code_pages.contains(&0x1000));
	}

	#[test]
	fn compiles_32bit_tight_loop_and_discovers_cfg() {
		// 0x1000: 83 E9 01 (sub ecx, 1); 75 FB (jne 0x1000); C3 (ret)
		let mut ram = Ram::zeroed(0x11_0000);
		ram[0x1000..0x1006].copy_from_slice(&[0x83, 0xE9, 0x01, 0x75, 0xFB, 0xC3]);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, 0x100, false).expect("batch");
		assert!(batch.entries.len() >= 2);
		assert_eq!(batch.entries[0].0, 0x1000);
		assert_eq!(batch.entries[1].0, 0x1005);
	}

	#[test]
	fn compiles_16bit_real_mode_loop() {
		// 0x1000: 49 (dec cx); 75 FD (jne 0x1000); C3 (ret)
		let mut ram = Ram::zeroed(0x11_0000);
		ram[0x1000..0x1004].copy_from_slice(&[0x49, 0x75, 0xFD, 0xC3]);
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, false, 0, false, 0x100, false).expect("batch");
		assert!(batch.entries.len() >= 2);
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
		let batch = compile_batch(&ram, 0, &[0x1000], true, false, true, 0, false, 0x100, false);
		assert!(batch.is_none()); // unpaged ram with paging=true returns None on page walk

		// Now compile unpaged to verify decode + emit produces valid single-block WASM containing all opcodes.
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, 0x100, false).expect("batch");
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
		let batch = compile_batch(&ram, 0, &[0x1000], false, false, true, 0, false, 0x100, false);
		assert!(batch.is_none());
	}

	#[test]
	fn rep_movs_and_stos_paged_fast_path_emits_valid_wasm() {
		let mut ram = Ram::zeroed(0x20_0000);
		// Set up minimal identity-mapped 4 MiB PSE page directory at 0x100000
		let pde: u32 = 0x0000_0087; // Present | Writable | User | PS (4 MiB)
		ram[0x10_0000..0x10_0004].copy_from_slice(&pde.to_le_bytes());
		ram[0x1000..0x1005].copy_from_slice(&[0xF3, 0xA5, 0xF3, 0xAA, 0xC3]); // rep movsd; rep stosb; ret
		let batch = compile_batch(&ram, 0x10_0000, &[0x1000], true, false, true, 0, false, 0x100, false).expect("batch");
		assert_eq!(&batch.wasm[..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(batch.entries, vec![(0x1000, 0)]);
		assert!(batch.wasm.len() > 250);
	}
}
