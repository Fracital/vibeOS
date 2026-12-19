//! System state for a full machine: control registers, descriptor table registers, the
//! hidden attributes of each segment register, CPL, halt and interrupt-shadow state, and
//! the paging unit (two-level 32-bit, PAE and four-level long mode walks behind one TLB).
//!
//! A [`Cpu`](crate::Cpu) built with [`Cpu::new`](crate::Cpu::new) starts with paging off and
//! protection off, so the user-mode differential tests see flat linear memory exactly as
//! before; the machine (vibe-dev) loads these fields from a snapshot.

use crate::{Bus, Fault};

pub const CR0_PE: u64 = 1 << 0;
pub const CR0_MP: u64 = 1 << 1;
pub const CR0_EM: u64 = 1 << 2;
pub const CR0_TS: u64 = 1 << 3;
pub const CR0_ET: u64 = 1 << 4;
pub const CR0_NE: u64 = 1 << 5;
pub const CR0_WP: u64 = 1 << 16;
pub const CR0_AM: u64 = 1 << 18;
pub const CR0_PG: u64 = 1 << 31;

pub const CR4_VME: u64 = 1 << 0;
pub const CR4_PVI: u64 = 1 << 1;
pub const CR4_TSD: u64 = 1 << 2;
pub const CR4_PSE: u64 = 1 << 4;
pub const CR4_PAE: u64 = 1 << 5;
pub const CR4_PGE: u64 = 1 << 7;
pub const CR4_OSFXSR: u64 = 1 << 9;
pub const CR4_FSGSBASE: u64 = 1 << 16;
pub const CR4_PCIDE: u64 = 1 << 17;
pub const CR4_SMEP: u64 = 1 << 20;
pub const CR4_SMAP: u64 = 1 << 21;

/// Physical address width reported by CPUID 0x80000008; entry bits above it are reserved.
pub const MAXPHYADDR: u32 = 40;

pub const EFER_SCE: u64 = 1 << 0;
pub const EFER_LME: u64 = 1 << 8;
pub const EFER_LMA: u64 = 1 << 10;
pub const EFER_NXE: u64 = 1 << 11;

pub const FLAG_NT: u64 = 1 << 14;
pub const FLAG_RF: u64 = 1 << 16;
pub const FLAG_VM: u64 = 1 << 17;
pub const FLAG_AC: u64 = 1 << 18;
pub const FLAG_VIF: u64 = 1 << 19;
pub const FLAG_VIP: u64 = 1 << 20;
pub const FLAG_ID: u64 = 1 << 21;
pub const IOPL_MASK: u64 = 3 << 12;

/// Access byte bits of a descriptor, as kept in [`System::seg_attr`]: bits 0-7 are the
/// descriptor access byte (type, S, DPL, P) and bits 8-11 the AVL, L, D/B and G flags.
pub const ATTR_P: u16 = 0x80;
pub const ATTR_S: u16 = 0x10;
pub const ATTR_CODE: u16 = 0x08;
pub const ATTR_L: u16 = 0x200;
pub const ATTR_DB: u16 = 0x400;
pub const ATTR_G: u16 = 0x800;

/// A system segment register (LDTR, TR) or descriptor table register (GDTR, IDTR).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SysSeg {
	pub selector: u16,
	pub base: u64,
	pub limit: u32,
	pub attr: u16,
}

/// Why the run loop should look at the machine after a step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Exit {
	/// The guest asked for a reset (triple fault).
	Reset,
	/// The instruction is not implemented; the CPU raised #UD for it.
	Unimplemented,
}

#[derive(Clone, Copy, Default)]
#[repr(C, align(16))]
struct TlbEntry {
	/// Bits 52..64: generation (1..=4095, 0 = empty). Bits 0..52: virtual page number (lin >> 12).
	tag_epoch: u64,
	/// Bits 12..64: 4 KiB-aligned physical page base.
	/// Bits 0..6: fast-path permission bitmask (PERM_*).
	/// Bits 6..8: generation bucket (0..=3).
	/// Bits 8..12: raw page flags (RAW_*) for slow-path supervisor-on-user hits.
	phys_meta: u64,
}

const TLB_VPN_MASK: u64 = (1u64 << 52) - 1;
const TLB_EPOCH_STEP: u64 = 1u64 << 52;

const PERM_USER_R: u64 = 1 << 0;
const PERM_USER_W: u64 = 1 << 1;
const PERM_USER_X: u64 = 1 << 2;
/// Supervisor fast-path bits are set only for supervisor pages (!U/S), so SMEP/SMAP checks
/// are never needed on the fast path; supervisor hits on user pages go through translate_slow.
const PERM_SUP_R: u64 = 1 << 3;
const PERM_SUP_W: u64 = 1 << 4;
const PERM_SUP_X: u64 = 1 << 5;

const TLB_BUCKET_SHIFT: u32 = 6;
const RAW_USER: u64 = 1 << 8;
const RAW_WRITE: u64 = 1 << 9;
const RAW_NX: u64 = 1 << 10;

const TLB_SIZE: usize = 8192;
const LARGE_TLB_SIZE: usize = 64;
/// Distinct large-page virtual ranges tracked so INVLPG on a 4 KiB page does not evict
/// unrelated 2 MiB / 4 MiB / 1 GiB kernel mappings.
const TLB_LARGE_TRACK: usize = 64;

#[inline(always)]
fn tlb_slot(vpn: u64) -> usize {
	((vpn ^ (vpn >> 12)) as usize) & (TLB_SIZE - 1)
}

#[derive(Clone, Copy)]
struct DataPageCache {
	/// `vpn | ((user as u64) << 63)` when valid, or `u64::MAX` when empty.
	key: u64,
	/// 4 KiB-aligned physical page base.
	phys: u64,
	/// Matches `System::tlb_flush_seq` while valid.
	flush_seq: u64,
}

impl Default for DataPageCache {
	fn default() -> Self {
		DataPageCache { key: u64::MAX, phys: 0, flush_seq: 0 }
	}
}

#[derive(Clone, Copy, Default)]
struct LargeTlbEntry {
	/// `tlb_gen[bucket] | base_vpn` (0 = empty).
	tag_epoch: u64,
	/// Mask applied to `vpn` to obtain `base_vpn`.
	vpn_mask: u64,
	/// `phys_base | meta` (same permission/bucket/raw layout as `TlbEntry`).
	phys_meta: u64,
}

fn alloc_tlb() -> Box<[TlbEntry; TLB_SIZE]> {
	vec![TlbEntry::default(); TLB_SIZE]
		.into_boxed_slice()
		.try_into()
		.unwrap_or_else(|_| unreachable!())
}

#[derive(Clone)]
pub struct System {
	pub cr0: u64,
	pub cr2: u64,
	pub cr3: u64,
	pub cr4: u64,
	pub cr8: u64,
	pub efer: u64,
	pub xcr0: u64,
	pub gdtr: SysSeg,
	pub idtr: SysSeg,
	pub ldtr: SysSeg,
	pub tr: SysSeg,
	/// Hidden attributes of ES, CS, SS, DS, FS, GS (see [`ATTR_P`]).
	pub seg_attr: [u16; 6],
	pub cpl: u8,
	pub halted: bool,
	/// Interrupts are blocked for one instruction after STI, MOV SS and POP SS.
	pub inhibit: bool,
	pub dr: [u64; 8],
	pub tsc: u64,
	pub sysenter_cs: u64,
	pub sysenter_esp: u64,
	pub sysenter_eip: u64,
	pub star: u64,
	pub lstar: u64,
	pub cstar: u64,
	pub sfmask: u64,
	pub kernel_gs_base: u64,
	pub apic_base: u64,
	pub pat: u64,
	pub tsc_aux: u32,
	/// Other MSRs written by the guest and read back unchanged.
	pub msrs: std::collections::BTreeMap<u32, u64>,
	/// Error code of the fault being raised by the current instruction.
	pub error: Option<u32>,
	/// Implicit supervisor accesses (descriptor tables, TSS, ring 0 stack pushes).
	pub(crate) supervisor: bool,
	/// A supervisor data access to a user page is allowed under CR4.SMAP: EFLAGS.AC for
	/// explicit accesses below CPL 3. True outside instruction execution, so HLE reads and
	/// writes through [`Cpu::read_linear`](crate::Cpu::read_linear) are never refused.
	pub(crate) smap_ok: bool,
	pub exit: Option<Exit>,
	/// The last instruction that hit [`Exit::Unimplemented`], for the run loop to report.
	pub unimplemented: Option<String>,
	/// Instructions retired.
	pub icount: u64,
	/// Local APIC id and the number of CPUs in the package, for CPUID.
	pub apic_id: u32,
	pub cpu_count: u32,
	tlb: Box<[TlbEntry; TLB_SIZE]>,
	/// Pre-shifted generation counters (epoch << 52) per (global, large) bucket; flushes increment in O(1).
	tlb_gen: [u64; 4],
	/// Monotonic sequence incremented on every TLB/page flush, used to validate page caches.
	pub(crate) tlb_flush_seq: u64,
	/// Active large-page virtual ranges (base_lin, mask) cached in the TLB.
	tlb_large_ranges: [(u64, u64); TLB_LARGE_TRACK],
	/// Number of valid entries in `tlb_large_ranges`, or > TLB_LARGE_TRACK on overflow.
	tlb_large_count: u8,
	/// 4-entry MRU inline micro-TLB for data reads (stack, heap, GS: KPCR/TEB, RIP-rel).
	data_read_cache: [DataPageCache; 4],
	/// 2-entry MRU inline micro-TLB for data writes (alternating stack + heap writes).
	data_write_cache: [DataPageCache; 2],
	/// Small associative cache for 2 MiB / 4 MiB / 1 GiB large pages.
	large_tlb: [LargeTlbEntry; LARGE_TLB_SIZE],
	large_tlb_next: u8,
}

impl Default for System {
	fn default() -> System {
		System {
			cr0: CR0_ET,
			cr2: 0,
			cr3: 0,
			cr4: 0,
			cr8: 0,
			efer: 0,
			xcr0: 1,
			gdtr: SysSeg { limit: 0xFFFF, ..Default::default() },
			idtr: SysSeg { limit: 0x3FF, ..Default::default() },
			ldtr: SysSeg::default(),
			tr: SysSeg::default(),
			seg_attr: [0x93, 0x9B, 0x93, 0x93, 0x93, 0x93],
			cpl: 0,
			halted: false,
			inhibit: false,
			dr: [0, 0, 0, 0, 0, 0, 0xFFFF0FF0, 0x400],
			tsc: 0,
			sysenter_cs: 0,
			sysenter_esp: 0,
			sysenter_eip: 0,
			star: 0,
			lstar: 0,
			cstar: 0,
			sfmask: 0,
			kernel_gs_base: 0,
			apic_base: 0xFEE0_0900,
			pat: 0x0007_0406_0007_0406,
			tsc_aux: 0,
			msrs: Default::default(),
			error: None,
			supervisor: false,
			smap_ok: true,
			exit: None,
			unimplemented: None,
			icount: 0,
			apic_id: 0,
			cpu_count: 1,
			tlb: alloc_tlb(),
			tlb_gen: [TLB_EPOCH_STEP; 4],
			tlb_flush_seq: 1,
			tlb_large_ranges: [(0, 0); TLB_LARGE_TRACK],
			tlb_large_count: 0,
			data_read_cache: [DataPageCache::default(); 4],
			data_write_cache: [DataPageCache::default(); 2],
			large_tlb: [LargeTlbEntry::default(); LARGE_TLB_SIZE],
			large_tlb_next: 0,
		}
	}
}

/// What a memory access does, for the page walk's permission check.
#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Access {
	Read = 0,
	Write = 1,
	Fetch = 2,
}

impl System {
	#[inline(always)]
	pub fn protected(&self) -> bool {
		self.cr0 & CR0_PE != 0
	}

	#[inline(always)]
	pub fn paging(&self) -> bool {
		self.cr0 & CR0_PG != 0
	}

	#[inline(always)]
	pub fn long_mode(&self) -> bool {
		self.efer & EFER_LMA != 0
	}

	/// Hard-clears the TLB backing array on generation wraparound (once per 4095 flushes).
	#[cold]
	#[inline(never)]
	fn reset_tlb(&mut self) {
		for e in self.tlb.iter_mut() {
			e.tag_epoch = 0;
		}
		for le in self.large_tlb.iter_mut() {
			le.tag_epoch = 0;
		}
		self.tlb_gen = [TLB_EPOCH_STEP; 4];
		self.bump_flush_seq();
		self.tlb_large_count = 0;
		for c in self.data_read_cache.iter_mut() {
			c.key = u64::MAX;
		}
		for c in self.data_write_cache.iter_mut() {
			c.key = u64::MAX;
		}
	}

	#[cold]
	#[inline(never)]
	fn record_large_page(&mut self, base: u64, mask: u64) {
		let lc = self.tlb_large_count as usize;
		if lc > TLB_LARGE_TRACK {
			return;
		}
		if self.tlb_large_ranges[..lc].iter().any(|&(b, m)| b == base && m == mask) {
			return;
		}
		if lc < TLB_LARGE_TRACK {
			self.tlb_large_ranges[lc] = (base, mask);
			self.tlb_large_count = (lc + 1) as u8;
		} else {
			self.tlb_large_count = (TLB_LARGE_TRACK + 1) as u8;
		}
	}

	#[inline(always)]
	fn bump_flush_seq(&mut self) {
		let next = self.tlb_flush_seq.wrapping_add(1);
		self.tlb_flush_seq = if next == 0 { 1 } else { next };
	}

	/// Drops every TLB entry, global pages included (CR0 and CR4 paging-mode changes,
	/// INVPCID type 2, snapshot restore) in O(1).
	pub fn flush_tlb(&mut self) {
		self.bump_flush_seq();
		for i in 0..4 {
			let next = self.tlb_gen[i].wrapping_add(TLB_EPOCH_STEP);
			if next == 0 {
				self.reset_tlb();
				return;
			}
			self.tlb_gen[i] = next;
		}
		self.tlb_large_count = 0;
	}

	/// Drops the non-global TLB entries, as a CR3 load does, in O(1). Without CR4.PGE
	/// nothing is global and this is a full flush.
	pub fn flush_tlb_nonglobal(&mut self) {
		if self.cr4 & CR4_PGE == 0 {
			return self.flush_tlb();
		}
		self.bump_flush_seq();
		for i in [0, 2] {
			let next = self.tlb_gen[i].wrapping_add(TLB_EPOCH_STEP);
			if next == 0 {
				self.reset_tlb();
				return;
			}
			self.tlb_gen[i] = next;
		}
	}

	/// INVLPG: drops the page holding `lin`, global or not, in O(1). A large page is cached
	/// in one slot per 4 KiB page touched, and INVLPG of any address inside a tracked large
	/// page invalidates the large-page buckets in O(1); INVLPG of an unrelated 4 KiB page
	/// leaves cached large pages intact.
	pub fn flush_page(&mut self, lin: u64) {
		self.bump_flush_seq();
		let vpn = lin >> 12;
		let e = &mut self.tlb[tlb_slot(vpn)];
		if (e.tag_epoch & TLB_VPN_MASK) == vpn {
			e.tag_epoch = 0;
		}
		let lc = self.tlb_large_count as usize;
		if lc > 0 {
			let hit = lc > TLB_LARGE_TRACK
				|| self.tlb_large_ranges[..lc].iter().any(|&(base, mask)| (lin & mask) == base);
			if hit {
				for i in [2, 3] {
					let next = self.tlb_gen[i].wrapping_add(TLB_EPOCH_STEP);
					if next == 0 {
						self.reset_tlb();
						return;
					}
					self.tlb_gen[i] = next;
				}
				self.tlb_large_count = 0;
			}
		}
	}

	/// A supervisor access to a user page that SMEP (fetch) or SMAP (data) refuses.
	#[inline]
	fn smep_smap(&self, acc: Access) -> bool {
		if acc == Access::Fetch {
			self.cr4 & CR4_SMEP != 0
		} else {
			self.cr4 & CR4_SMAP != 0 && !self.smap_ok
		}
	}

	#[inline(always)]
	fn push_read_cache(&mut self, key: u64, phys: u64) {
		self.data_read_cache[3] = self.data_read_cache[2];
		self.data_read_cache[2] = self.data_read_cache[1];
		self.data_read_cache[1] = self.data_read_cache[0];
		self.data_read_cache[0] = DataPageCache { key, phys, flush_seq: self.tlb_flush_seq };
	}

	#[inline(always)]
	fn push_write_cache(&mut self, key: u64, phys: u64) {
		self.data_write_cache[1] = self.data_write_cache[0];
		self.data_write_cache[0] = DataPageCache { key, phys, flush_seq: self.tlb_flush_seq };
	}

	#[inline(always)]
	fn cache_hit(&mut self, acc: Access, key: u64, phys: u64) {
		match acc {
			Access::Read => self.push_read_cache(key, phys),
			Access::Write => self.push_write_cache(key, phys),
			Access::Fetch => {}
		}
	}

	/// Fast-path write translation for RMW instructions (`AluMR`, `AluMI`, `IncDecM`).
	/// Returns `Some(pa)` only when the page is already present and writable in the TLB,
	/// so faults on non-present or read-only pages still follow the normal read-then-write path.
	#[inline(always)]
	pub(crate) fn try_translate_write(&mut self, lin: u64, cpl: u8) -> Option<u64> {
		if self.cr0 & CR0_PG == 0 {
			return Some(lin);
		}
		let user = cpl == 3 && !self.supervisor;
		let vpn = lin >> 12;
		let key = vpn | ((user as u64) << 63);
		let flush_seq = self.tlb_flush_seq;
		let wc0 = self.data_write_cache[0];
		if wc0.key == key && wc0.flush_seq == flush_seq {
			return Some(wc0.phys | (lin & 0xFFF));
		}
		let wc1 = self.data_write_cache[1];
		if wc1.key == key && wc1.flush_seq == flush_seq {
			self.data_write_cache.swap(0, 1);
			return Some(wc1.phys | (lin & 0xFFF));
		}
		let req_perm = if user { PERM_USER_W } else { PERM_SUP_W };
		let e = self.tlb[tlb_slot(vpn)];
		let bucket = ((e.phys_meta >> TLB_BUCKET_SHIFT) & 3) as usize;
		if e.tag_epoch == (self.tlb_gen[bucket] | vpn) && (e.phys_meta & req_perm) != 0 {
			let phys = e.phys_meta & !0xFFF;
			self.push_write_cache(key, phys);
			return Some(phys | (lin & 0xFFF));
		}
		None
	}

	/// Translates a linear address to a physical one, walking the page tables on a TLB miss
	/// and setting accessed and dirty bits. On a fault CR2 and the error code are set.
	#[inline(always)]
	pub fn translate<B: Bus>(&mut self, bus: &mut B, lin: u64, acc: Access, cpl: u8) -> Result<u64, Fault> {
		if self.cr0 & CR0_PG == 0 {
			return Ok(lin);
		}
		let user = cpl == 3 && !self.supervisor;
		let vpn = lin >> 12;
		let key = vpn | ((user as u64) << 63);
		let flush_seq = self.tlb_flush_seq;
		match acc {
			Access::Read => {
				let rc0 = self.data_read_cache[0];
				if rc0.key == key && rc0.flush_seq == flush_seq {
					return Ok(rc0.phys | (lin & 0xFFF));
				}
				let rc1 = self.data_read_cache[1];
				if rc1.key == key && rc1.flush_seq == flush_seq {
					self.data_read_cache.swap(0, 1);
					return Ok(rc1.phys | (lin & 0xFFF));
				}
				let rc2 = self.data_read_cache[2];
				if rc2.key == key && rc2.flush_seq == flush_seq {
					self.data_read_cache[2] = rc1;
					self.data_read_cache[1] = rc0;
					self.data_read_cache[0] = rc2;
					return Ok(rc2.phys | (lin & 0xFFF));
				}
				let rc3 = self.data_read_cache[3];
				if rc3.key == key && rc3.flush_seq == flush_seq {
					self.data_read_cache[3] = rc2;
					self.data_read_cache[2] = rc1;
					self.data_read_cache[1] = rc0;
					self.data_read_cache[0] = rc3;
					return Ok(rc3.phys | (lin & 0xFFF));
				}
			}
			Access::Write => {
				let wc0 = self.data_write_cache[0];
				if wc0.key == key && wc0.flush_seq == flush_seq {
					return Ok(wc0.phys | (lin & 0xFFF));
				}
				let wc1 = self.data_write_cache[1];
				if wc1.key == key && wc1.flush_seq == flush_seq {
					self.data_write_cache.swap(0, 1);
					return Ok(wc1.phys | (lin & 0xFFF));
				}
			}
			Access::Fetch => {}
		}
		let req_perm = 1u64 << ((acc as u32) + if user { 0 } else { 3 });
		let slot = tlb_slot(vpn);
		let e = self.tlb[slot];
		let bucket = ((e.phys_meta >> TLB_BUCKET_SHIFT) & 3) as usize;
		if e.tag_epoch == (self.tlb_gen[bucket] | vpn) && (e.phys_meta & req_perm) != 0 {
			let phys = e.phys_meta & !0xFFF;
			self.cache_hit(acc, key, phys);
			return Ok(phys | (lin & 0xFFF));
		}
		self.translate_slow(bus, lin, acc, user, slot, e, vpn, req_perm, key)
	}

	#[cold]
	#[inline(never)]
	fn translate_slow<B: Bus>(
		&mut self,
		bus: &mut B,
		lin: u64,
		acc: Access,
		user: bool,
		slot: usize,
		e: TlbEntry,
		vpn: u64,
		req_perm: u64,
		key: u64,
	) -> Result<u64, Fault> {
		let bucket = ((e.phys_meta >> TLB_BUCKET_SHIFT) & 3) as usize;
		if !user && e.tag_epoch == (self.tlb_gen[bucket] | vpn) && (e.phys_meta & RAW_USER) != 0 {
			let ok = (acc != Access::Write || (e.phys_meta & RAW_WRITE) != 0)
				&& (acc != Access::Fetch || (e.phys_meta & RAW_NX) == 0)
				&& !self.smep_smap(acc);
			if ok {
				return Ok((e.phys_meta & !0xFFF) | (lin & 0xFFF));
			}
		}
		if self.tlb_large_count > 0 {
			for i in 0..LARGE_TLB_SIZE {
				let le = self.large_tlb[i];
				if le.tag_epoch == 0 {
					continue;
				}
				let lbucket = ((le.phys_meta >> TLB_BUCKET_SHIFT) & 3) as usize;
				if le.tag_epoch == (self.tlb_gen[lbucket] | (vpn & le.vpn_mask)) {
					let phys_4k = (le.phys_meta & !0xFFF) | ((vpn & !le.vpn_mask) << 12);
					let meta = le.phys_meta & 0xFFF;
					if (meta & req_perm) != 0 {
						self.tlb[slot] = TlbEntry {
							tag_epoch: self.tlb_gen[lbucket] | vpn,
							phys_meta: phys_4k | meta,
						};
						self.cache_hit(acc, key, phys_4k);
						return Ok(phys_4k | (lin & 0xFFF));
					} else if !user && (meta & RAW_USER) != 0 {
						let ok = (acc != Access::Write || (meta & RAW_WRITE) != 0)
							&& (acc != Access::Fetch || (meta & RAW_NX) == 0)
							&& !self.smep_smap(acc);
						if ok {
							self.tlb[slot] = TlbEntry {
								tag_epoch: self.tlb_gen[lbucket] | vpn,
								phys_meta: phys_4k | meta,
							};
							return Ok(phys_4k | (lin & 0xFFF));
						}
					}
					break;
				}
			}
		}
		self.walk(bus, lin, acc, user, slot, req_perm, key)
	}

	#[cold]
	#[inline(never)]
	fn page_fault(&mut self, lin: u64, present: bool, acc: Access, user: bool, rsvd: bool) -> Fault {
		self.cr2 = lin;
		let mut code = present as u32;
		if acc == Access::Write {
			code |= 2;
		}
		if user {
			code |= 4;
		}
		if rsvd {
			code |= 8;
		}
		// the I/D bit is reported when NX or SMEP can make a fetch fault
		if acc == Access::Fetch && (self.efer & EFER_NXE != 0 && self.cr4 & CR4_PAE != 0 || self.cr4 & CR4_SMEP != 0) {
			code |= 0x10;
		}
		self.error = Some(code);
		Fault::new(crate::vector::PF)
	}

	#[cold]
	#[inline(never)]
	fn walk<B: Bus>(
		&mut self,
		bus: &mut B,
		lin: u64,
		acc: Access,
		user: bool,
		slot: usize,
		req_perm: u64,
		key: u64,
	) -> Result<u64, Fault> {
		let wp = self.cr0 & CR0_WP != 0;
		let nxe = self.efer & EFER_NXE != 0;
		let pge = self.cr4 & CR4_PGE != 0;
		// (table entry physical addresses visited, so A and D bits can be set after the checks)
		let mut entries: [(u64, u64, bool); 4] = [(0, 0, false); 4];
		let mut n = 0usize;
		let mut writable = true;
		let mut usr = true;
		let mut nx = false;
		let phys_page;
		let page_size: u64;

		if self.cr4 & CR4_PAE == 0 {
			let pde_a = (self.cr3 & 0xFFFF_F000) | ((lin >> 20) & 0xFFC);
			let pde = read_u32(bus, pde_a) as u64;
			if pde & 1 == 0 {
				return Err(self.page_fault(lin, false, acc, user, false));
			}
			writable &= pde & 2 != 0;
			usr &= pde & 4 != 0;
			entries[n] = (pde_a, pde, false);
			n += 1;
			if pde & 0x80 != 0 && self.cr4 & CR4_PSE != 0 {
				// 4 MiB page; PSE-36 bits 13-20 give physical address bits 32-39, bit 21 is
				// reserved
				if pde & (1 << 21) != 0 {
					return Err(self.page_fault(lin, true, acc, user, true));
				}
				phys_page = (pde & 0xFFC0_0000) | ((pde & 0x1F_E000) << 19);
				page_size = 1 << 22;
				entries[n - 1].2 = true;
			} else {
				let pte_a = (pde & 0xFFFF_F000) | ((lin >> 10) & 0xFFC);
				let pte = read_u32(bus, pte_a) as u64;
				if pte & 1 == 0 {
					return Err(self.page_fault(lin, false, acc, user, false));
				}
				writable &= pte & 2 != 0;
				usr &= pte & 4 != 0;
				entries[n] = (pte_a, pte, true);
				n += 1;
				phys_page = pte & 0xFFFF_F000;
				page_size = 1 << 12;
			}
		} else {
			let addr_mask = 0x000F_FFFF_FFFF_F000u64;
			// bits MAXPHYADDR..51 of every entry, and the NX bit while EFER.NXE is clear
			let high_rsvd = (0x000F_FFFF_FFFF_FFFFu64 & !((1u64 << MAXPHYADDR) - 1)) | if nxe { 0 } else { 1 << 63 };
			let (mut table, levels) = if self.long_mode() {
				(self.cr3 & addr_mask, 4)
			} else {
				let pdpte_a = (self.cr3 & 0xFFFF_FFE0) | (((lin >> 30) & 3) << 3);
				let pdpte = read_u64(bus, pdpte_a);
				if pdpte & 1 == 0 {
					return Err(self.page_fault(lin, false, acc, user, false));
				}
				// a legacy PAE PDPTE has no R/W, U/S, A, D or NX bits
				if pdpte & 0x1E6 != 0 || pdpte & (high_rsvd | 1 << 63) != 0 {
					return Err(self.page_fault(lin, true, acc, user, true));
				}
				(pdpte & addr_mask, 2)
			};
			let mut level = levels;
			loop {
				let shift = 12 + 9 * (level - 1);
				let ea = table | (((lin >> shift) & 0x1FF) << 3);
				let ent = read_u64(bus, ea);
				if ent & 1 == 0 {
					return Err(self.page_fault(lin, false, acc, user, false));
				}
				let large = level > 1 && level <= 3 && ent & 0x80 != 0;
				// PS is reserved in a PML4E; a large page's address bits below its size
				// (above the PAT bit 12) must be zero
				let rsvd = ent & high_rsvd != 0
					|| (level == 4 && ent & 0x80 != 0)
					|| (large && ent & (((1u64 << shift) - 1) & !0x1FFF) != 0);
				if rsvd {
					return Err(self.page_fault(lin, true, acc, user, true));
				}
				// in legacy PAE the PDPTE has no R/W or U/S bits; only the walked levels count
				writable &= ent & 2 != 0;
				usr &= ent & 4 != 0;
				nx |= nxe && ent & (1 << 63) != 0;
				entries[n] = (ea, ent, large || level == 1);
				n += 1;
				if large || level == 1 {
					let size = 1u64 << shift;
					phys_page = ent & addr_mask & !(size - 1);
					page_size = size;
					break;
				}
				table = ent & addr_mask;
				level -= 1;
			}
		}

		let present = true;
		if user && !usr {
			return Err(self.page_fault(lin, present, acc, user, false));
		}
		if !user && usr && self.smep_smap(acc) {
			return Err(self.page_fault(lin, present, acc, user, false));
		}
		if acc == Access::Write && !writable && (user || wp) {
			return Err(self.page_fault(lin, present, acc, user, false));
		}
		if acc == Access::Fetch && nx {
			return Err(self.page_fault(lin, present, acc, user, false));
		}

		// accessed bits on every level, dirty on the leaf for a write
		let pae = self.cr4 & CR4_PAE != 0;
		for &(ea, ent, leaf) in entries[..n].iter() {
			let mut v = ent | 0x20;
			if leaf && acc == Access::Write {
				v |= 0x40;
			}
			if v != ent {
				if pae {
					bus.write(ea, &v.to_le_bytes());
				} else {
					bus.write(ea, &(v as u32).to_le_bytes());
				}
			}
		}
		let leaf = entries[n - 1].1;
		let leaf_dirty = acc == Access::Write || leaf & 0x40 != 0;

		let phys = phys_page | (lin & (page_size - 1) & !0xFFF);
		// writes hit the TLB only once the dirty bit is set and a write is allowed for any
		// CPL; a supervisor write to a read-only page with CR0.WP clear walks every time
		let can_write = writable && leaf_dirty;
		let is_global = pge && leaf & 0x100 != 0;
		let is_large = page_size > 0x1000;
		let bucket = (is_global as usize) | ((is_large as usize) << 1);
		let mut meta = (bucket as u64) << TLB_BUCKET_SHIFT;
		if usr {
			meta |= RAW_USER | PERM_USER_R;
			if can_write {
				meta |= RAW_WRITE | PERM_USER_W;
			}
			if !nx {
				meta |= PERM_USER_X;
			}
		} else {
			meta |= PERM_SUP_R;
			if can_write {
				meta |= RAW_WRITE | PERM_SUP_W;
			}
			if !nx {
				meta |= PERM_SUP_X;
			}
		}
		if nx {
			meta |= RAW_NX;
		}
		if is_large {
			let mask = !(page_size - 1);
			self.record_large_page(lin & mask, mask);
		}
		let vpn = lin >> 12;
		let tag_epoch = self.tlb_gen[bucket] | vpn;
		self.tlb[slot] = TlbEntry { tag_epoch, phys_meta: phys | meta };
		if is_large {
			let off_mask = (page_size - 1) >> 12;
			let vpn_mask = (!off_mask) & TLB_VPN_MASK;
			let base_vpn = vpn & vpn_mask;
			let large_tag = self.tlb_gen[bucket] | base_vpn;
			let large_entry = LargeTlbEntry { tag_epoch: large_tag, vpn_mask, phys_meta: phys_page | meta };
			let mut updated = false;
			for le in self.large_tlb.iter_mut() {
				if (le.tag_epoch & TLB_VPN_MASK) == base_vpn && le.vpn_mask == vpn_mask {
					*le = large_entry;
					updated = true;
					break;
				}
			}
			if !updated {
				let idx = (self.large_tlb_next as usize) & (LARGE_TLB_SIZE - 1);
				self.large_tlb[idx] = large_entry;
				self.large_tlb_next = ((idx + 1) & (LARGE_TLB_SIZE - 1)) as u8;
			}
		}
		if (meta & req_perm) != 0 {
			self.cache_hit(acc, key, phys);
		}
		Ok(phys | (lin & 0xFFF))
	}
}

pub(crate) fn read_u32<B: Bus>(bus: &mut B, a: u64) -> u32 {
	let mut b = [0u8; 4];
	bus.read(a, &mut b);
	u32::from_le_bytes(b)
}

pub(crate) fn read_u64<B: Bus>(bus: &mut B, a: u64) -> u64 {
	let mut b = [0u8; 8];
	bus.read(a, &mut b);
	u64::from_le_bytes(b)
}

/// A decoded segment descriptor.
#[derive(Clone, Copy, Debug, Default)]
pub struct Descriptor {
	pub raw: u64,
	pub base: u64,
	pub limit: u32,
	/// access byte in bits 0-7, AVL/L/DB/G in bits 8-11
	pub attr: u16,
}

impl Descriptor {
	pub fn parse(raw: u64) -> Descriptor {
		let lo = raw as u32;
		let hi = (raw >> 32) as u32;
		let base = ((lo >> 16) | ((hi & 0xFF) << 16) | (hi & 0xFF00_0000)) as u64;
		let mut limit = (lo & 0xFFFF) | (hi & 0xF_0000);
		let attr = (((hi >> 8) & 0xFF) | (((hi >> 20) & 0xF) << 8)) as u16;
		if attr & ATTR_G != 0 {
			limit = (limit << 12) | 0xFFF;
		}
		Descriptor { raw, base, limit, attr }
	}

	pub fn present(&self) -> bool {
		self.attr & ATTR_P != 0
	}

	pub fn dpl(&self) -> u8 {
		((self.attr >> 5) & 3) as u8
	}

	/// Code or data (S=1) rather than a system descriptor.
	pub fn is_segment(&self) -> bool {
		self.attr & ATTR_S != 0
	}

	pub fn is_code(&self) -> bool {
		self.is_segment() && self.attr & ATTR_CODE != 0
	}

	pub fn typ(&self) -> u8 {
		(self.attr & 0xF) as u8
	}

	pub fn conforming(&self) -> bool {
		self.is_code() && self.attr & 4 != 0
	}

	pub fn readable(&self) -> bool {
		!self.is_code() || self.attr & 2 != 0
	}

	pub fn writable_data(&self) -> bool {
		self.is_segment() && !self.is_code() && self.attr & 2 != 0
	}

	/// Gate fields: target selector, offset and parameter count.
	pub fn gate_selector(&self) -> u16 {
		(self.raw >> 16) as u16
	}

	pub fn gate_offset(&self) -> u64 {
		(self.raw & 0xFFFF) | ((self.raw >> 32) & 0xFFFF_0000)
	}

	pub fn gate_params(&self) -> u32 {
		((self.raw >> 32) & 0x1F) as u32
	}
}
