//! The memory extenders of src/dos/dosExtenders.ts: XMS 3.0 (HIMEM.SYS), EMS 4.0 (EMM386)
//! and the DPMI 0.9 host, reached through `FE 38 id` callbacks and INT 2Fh.
//!
//! Every guest memory access goes through `DosEnv` with DosMemory semantics. The EMS page
//! frame at E000:0000 is MMIO in the TS; here its pages live in an `EmsFrame` that the
//! host's memory map (and the parity test's) consults for 0xE0000-0xEFFFF once installed.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};

use crate::dos_kernel::{AX, BX, CX, DI, DX, DosEnv, S_DS, S_ES, SI, fnv};

pub const CB_XMS_ENTRY: u8 = 0x50;
pub const CB_EMS_INT67: u8 = 0x51;
pub const CB_DPMI_ENTRY: u8 = 0x52;
pub const CB_DPMI_INT31: u8 = 0x53;

pub const EMS_PAGE_FRAME_SEG: u16 = 0xE000;
pub const EMS_PAGE_FRAME_PHYS: u32 = 0xE0000;
pub const EMS_PAGE_SIZE: usize = 16384;
pub const EMS_PHYS_PAGES: usize = 4;

/// setCarry in the TS: the stacked CF through setInterruptCarry, then eflags directly.
fn set_carry(env: &mut dyn DosEnv, cf: bool) {
	env.set_int_carry(cf);
	let e = env.eflags();
	env.set_eflags(if cf { e | 1 } else { e & !1 });
}

// ---- XMS 3.0 ----

#[derive(Clone, Debug)]
struct XmsEmb {
	base: u64,
	size: u64,
	lock_count: u32,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Xms3Options {
	pub pool_base: Option<u64>,
	pub pool_size: Option<u64>,
	pub max_handles: Option<usize>,
}

pub struct Xms3Manager {
	pool_base: u64,
	pool_end: u64,
	max_handles: usize,
	embs: BTreeMap<u16, XmsEmb>,
	next_handle: u16,
	hma_allocated: bool,
	global_a20: bool,
	local_a20_count: u32,
	umbs: BTreeMap<u16, u16>,
	pub entry_seg: u16,
	pub entry_off: u16,
}

const UMB_BASE_SEG: u32 = 0xC800;
const UMB_END_SEG: u32 = 0xDC00;

impl Xms3Manager {
	pub fn new(ram_size: u32, o: Xms3Options) -> Xms3Manager {
		let pool_base = o.pool_base.unwrap_or(0x11_0000);
		let max_avail = (ram_size as u64).saturating_sub(pool_base);
		Xms3Manager {
			pool_base,
			pool_end: pool_base + max_avail.min(o.pool_size.unwrap_or(max_avail)),
			max_handles: o.max_handles.unwrap_or(128),
			embs: BTreeMap::new(),
			next_handle: 1,
			hma_allocated: false,
			global_a20: false,
			local_a20_count: 0,
			umbs: BTreeMap::new(),
			entry_seg: 0,
			entry_off: 0,
		}
	}

	pub fn install(&mut self, env: &mut dyn DosEnv) {
		let (seg, off) = env.register_callback(CB_XMS_ENTRY, false);
		self.entry_seg = seg;
		self.entry_off = off;
	}

	pub fn handle_int2f(&self, env: &mut dyn DosEnv) -> bool {
		match env.r16(AX) {
			0x4300 => env.set_lo8(AX, 0x80),
			0x4310 => {
				env.set_sreg(S_ES, self.entry_seg);
				env.set16(BX, self.entry_off);
			}
			_ => return false,
		}
		true
	}

	fn free_regions(&self) -> Vec<(u64, u64)> {
		let mut alloc: Vec<&XmsEmb> = self.embs.values().collect();
		alloc.sort_by_key(|e| e.base);
		let mut out = Vec::new();
		let mut cursor = self.pool_base;
		for e in alloc {
			if e.base > cursor {
				out.push((cursor, e.base - cursor));
			}
			cursor = cursor.max(e.base + e.size);
		}
		if cursor < self.pool_end {
			out.push((cursor, self.pool_end - cursor));
		}
		out
	}

	fn find_free(&self, size: u64) -> Option<u64> {
		if size == 0 {
			return Some(self.pool_base);
		}
		self.free_regions().into_iter().find(|r| r.1 >= size).map(|r| r.0)
	}

	fn allocate_handle(&mut self) -> u16 {
		if self.embs.len() >= self.max_handles {
			return 0;
		}
		for _ in 0..self.max_handles * 2 {
			let h = self.next_handle;
			self.next_handle = if self.next_handle >= 0xFFFE { 1 } else { self.next_handle + 1 };
			if !self.embs.contains_key(&h) {
				return h;
			}
		}
		0
	}

	fn query_free_kb(&self) -> (u64, u64) {
		let (mut largest, mut total) = (0, 0);
		for r in self.free_regions() {
			largest = largest.max(r.1);
			total += r.1;
		}
		(largest / 1024, total / 1024)
	}

	fn fail(env: &mut dyn DosEnv, bl: u8) {
		env.set16(AX, 0);
		env.set_lo8(BX, bl);
	}

	pub fn dispatch(&mut self, env: &mut dyn DosEnv) {
		let dx = env.r16(DX);
		match env.hi8(AX) {
			0x00 => {
				env.set16(AX, 0x0300);
				env.set16(BX, 0x030A);
				env.set16(DX, 0x0001);
			}
			0x01 => {
				if self.hma_allocated {
					return Self::fail(env, 0x91);
				}
				self.hma_allocated = true;
				env.set16(AX, 1);
			}
			0x02 => {
				if !self.hma_allocated {
					return Self::fail(env, 0x93);
				}
				self.hma_allocated = false;
				env.set16(AX, 1);
			}
			0x03 => {
				self.global_a20 = true;
				env.set_a20(true);
				env.set16(AX, 1);
			}
			0x04 => {
				self.global_a20 = false;
				if self.local_a20_count == 0 {
					env.set_a20(false);
				}
				env.set16(AX, 1);
			}
			0x05 => {
				self.local_a20_count += 1;
				env.set_a20(true);
				env.set16(AX, 1);
			}
			0x06 => {
				if self.local_a20_count > 0 {
					self.local_a20_count -= 1;
				}
				if self.local_a20_count == 0 && !self.global_a20 {
					env.set_a20(false);
				}
				env.set16(AX, 1);
			}
			0x07 => {
				let on = env.a20();
				env.set16(AX, on as u16);
				env.set_lo8(BX, 0);
			}
			0x08 => {
				let (largest, total) = self.query_free_kb();
				env.set16(AX, largest.min(0xFFFF) as u16);
				env.set16(DX, total.min(0xFFFF) as u16);
				env.set_lo8(BX, if total == 0 { 0xA0 } else { 0 });
			}
			0x88 => {
				let (largest, total) = self.query_free_kb();
				env.set_reg32(AX, largest as u32);
				env.set_reg32(DX, total as u32);
				env.set_reg32(CX, if self.pool_end > 0 { (self.pool_end - 1) as u32 } else { 0 });
				env.set_lo8(BX, if total == 0 { 0xA0 } else { 0 });
			}
			0x09 => self.alloc_emb(env, dx as u64),
			0x89 => {
				let kb = env.reg32(DX) as u64;
				self.alloc_emb(env, kb);
			}
			0x0A => {
				let Some(e) = self.embs.get(&dx) else { return Self::fail(env, 0xA2) };
				if e.lock_count > 0 {
					return Self::fail(env, 0xAB);
				}
				self.embs.remove(&dx);
				env.set16(AX, 1);
			}
			0x0B => self.move_emb(env),
			0x0C => {
				let Some(e) = self.embs.get_mut(&dx) else { return Self::fail(env, 0xA2) };
				if e.lock_count >= 255 {
					return Self::fail(env, 0xAC);
				}
				e.lock_count += 1;
				let base = e.base as u32;
				env.set16(AX, 1);
				env.set16(DX, (base >> 16) as u16);
				env.set16(BX, base as u16);
			}
			0x0D => {
				let Some(e) = self.embs.get_mut(&dx) else { return Self::fail(env, 0xA2) };
				if e.lock_count == 0 {
					return Self::fail(env, 0xAA);
				}
				e.lock_count -= 1;
				env.set16(AX, 1);
			}
			0x0E => {
				let Some(e) = self.embs.get(&dx) else { return Self::fail(env, 0xA2) };
				let (lock, size) = (e.lock_count, e.size);
				env.set16(AX, 1);
				env.set_hi8(BX, lock as u8);
				env.set_lo8(BX, (self.max_handles - self.embs.len()).min(255) as u8);
				env.set16(DX, (size / 1024).min(0xFFFF) as u16);
			}
			0x0F => {
				let bx = env.r16(BX);
				self.realloc_emb(env, dx, bx as u64);
			}
			0x10 => self.request_umb(env, dx),
			0x11 => {
				if self.umbs.remove(&dx).is_none() {
					return Self::fail(env, 0xB2);
				}
				env.set16(AX, 1);
			}
			0x12 => {
				let bx = env.r16(BX);
				self.realloc_umb(env, dx, bx);
			}
			_ => Self::fail(env, 0x80),
		}
	}

	fn alloc_emb(&mut self, env: &mut dyn DosEnv, kb: u64) {
		let size = kb * 1024;
		let h = self.allocate_handle();
		if h == 0 {
			return Self::fail(env, 0xA1);
		}
		let Some(base) = self.find_free(size) else { return Self::fail(env, 0xA0) };
		self.embs.insert(h, XmsEmb { base, size, lock_count: 0 });
		env.set16(AX, 1);
		env.set16(DX, h);
	}

	fn realloc_emb(&mut self, env: &mut dyn DosEnv, h: u16, kb: u64) {
		let Some(e) = self.embs.get(&h).cloned() else { return Self::fail(env, 0xA2) };
		if e.lock_count > 0 {
			return Self::fail(env, 0xAB);
		}
		let new_bytes = kb * 1024;
		if new_bytes <= e.size {
			self.embs.get_mut(&h).unwrap().size = new_bytes;
			env.set16(AX, 1);
			return;
		}
		self.embs.remove(&h);
		let Some(new_base) = self.find_free(new_bytes) else {
			self.embs.insert(h, e);
			return Self::fail(env, 0xA0);
		};
		if new_base != e.base && e.size > 0 {
			let saved: Vec<u8> = (0..e.size).map(|i| env.read8((e.base + i) as u32)).collect();
			for (i, b) in saved.iter().enumerate() {
				env.write8((new_base + i as u64) as u32, *b);
			}
		}
		self.embs.insert(h, XmsEmb { base: new_base, size: new_bytes, lock_count: e.lock_count });
		env.set16(AX, 1);
	}

	fn move_emb(&mut self, env: &mut dyn DosEnv) {
		let ds = env.sreg(S_DS);
		let si = env.r16(SI);
		let p = env.phys_addr(ds, si);
		let length = env.read32(p) as u64;
		let src_h = env.read16(p + 4);
		let src_off = env.read32(p + 6) as u64;
		let dst_h = env.read16(p + 10);
		let dst_off = env.read32(p + 12) as u64;
		if length & 1 != 0 {
			return Self::fail(env, 0xA7);
		}
		let resolve = |h: u16, off: u64, bad_h: u8, bad_off: u8| -> Result<u32, u8> {
			if h == 0 {
				return Ok(((((off >> 16) & 0xFFFF) << 4) + (off & 0xFFFF)) as u32);
			}
			let e = self.embs.get(&h).ok_or(bad_h)?;
			if off + length > e.size {
				return Err(bad_off);
			}
			Ok((e.base + off) as u32)
		};
		let src = match resolve(src_h, src_off, 0xA3, 0xA4) {
			Ok(a) => a,
			Err(c) => return Self::fail(env, c),
		};
		let dst = match resolve(dst_h, dst_off, 0xA5, 0xA6) {
			Ok(a) => a,
			Err(c) => return Self::fail(env, c),
		};
		if length > 0 {
			let tmp: Vec<u8> = (0..length as u32).map(|i| env.read8(src.wrapping_add(i))).collect();
			for (i, b) in tmp.iter().enumerate() {
				env.write8(dst.wrapping_add(i as u32), *b);
			}
		}
		env.set16(AX, 1);
	}

	fn free_umb_regions(&self) -> Vec<(u32, u32)> {
		let mut out = Vec::new();
		let mut cursor = UMB_BASE_SEG;
		for (&seg, &paras) in &self.umbs {
			if seg as u32 > cursor {
				out.push((cursor, seg as u32 - cursor));
			}
			cursor = cursor.max(seg as u32 + paras as u32);
		}
		if cursor < UMB_END_SEG {
			out.push((cursor, UMB_END_SEG - cursor));
		}
		out
	}

	fn request_umb(&mut self, env: &mut dyn DosEnv, req: u16) {
		let mut largest = 0;
		for (seg, paras) in self.free_umb_regions() {
			largest = largest.max(paras);
			if paras >= req as u32 {
				self.umbs.insert(seg as u16, req);
				env.set16(AX, 1);
				env.set16(BX, seg as u16);
				env.set16(DX, req);
				return;
			}
		}
		Self::fail(env, if largest == 0 { 0xB1 } else { 0xB0 });
		env.set16(DX, largest as u16);
	}

	fn realloc_umb(&mut self, env: &mut dyn DosEnv, seg: u16, new_paras: u16) {
		let Some(&paras) = self.umbs.get(&seg) else { return Self::fail(env, 0xB2) };
		if new_paras <= paras {
			self.umbs.insert(seg, new_paras);
			env.set16(AX, 1);
			return;
		}
		let next = self.umbs.keys().map(|&s| s as u32).filter(|&s| s > seg as u32).fold(UMB_END_SEG, u32::min);
		let max = next as i64 - seg as i64;
		if new_paras as i64 <= max {
			self.umbs.insert(seg, new_paras);
			env.set16(AX, 1);
			return;
		}
		Self::fail(env, 0xB0);
		env.set16(DX, max as u16);
	}

	pub fn export_state(&self, env: &dyn DosEnv) -> Value {
		json!({
			"embs": self.embs.iter().map(|(h, e)| json!([h, e.base, e.size, e.lock_count])).collect::<Vec<_>>(),
			"nextHandle": self.next_handle,
			"hmaAllocated": self.hma_allocated,
			"globalA20": self.global_a20,
			"localA20Count": self.local_a20_count,
			"umbs": self.umbs.iter().map(|(s, p)| json!([s, p])).collect::<Vec<_>>(),
			"entrySeg": self.entry_seg,
			"entryOff": self.entry_off,
			"a20": env.a20(),
		})
	}
}

// ---- EMS 4.0 ----

struct EmsHandle {
	id: u16,
	name: [u8; 8],
	pages: Vec<Box<[u8; EMS_PAGE_SIZE]>>,
}

/// The EMS handles and the four mapped frame slots, shared with the host memory map so the
/// page frame reads and writes the mapped logical pages. A slot names (handle, page) and is
/// looked up on access: the TS keeps a reference to the page, which stays equivalent
/// because every path that drops a page also unmaps it.
#[derive(Default)]
pub struct EmsStore {
	handles: Vec<EmsHandle>,
	slots: [Option<(u16, usize)>; EMS_PHYS_PAGES],
	pub installed: bool,
}

impl EmsStore {
	fn handle(&self, id: u16) -> Option<&EmsHandle> {
		self.handles.iter().find(|h| h.id == id)
	}

	fn handle_mut(&mut self, id: u16) -> Option<&mut EmsHandle> {
		self.handles.iter_mut().find(|h| h.id == id)
	}

	/// The MMIO read8 of the page frame; `off` is relative to 0xE0000.
	pub fn frame_read(&self, off: u32) -> u8 {
		let slot = ((off >> 14) & 3) as usize;
		match self.slots[slot] {
			Some((h, lp)) => self.handle(h).map(|x| x.pages[lp][(off & 0x3FFF) as usize]).unwrap_or(0xFF),
			None => 0xFF,
		}
	}

	pub fn frame_write(&mut self, off: u32, v: u8) {
		let slot = ((off >> 14) & 3) as usize;
		if let Some((h, lp)) = self.slots[slot] {
			if let Some(x) = self.handle_mut(h) {
				x.pages[lp][(off & 0x3FFF) as usize] = v;
			}
		}
	}

	/// True when `addr` falls in an installed page frame.
	pub fn owns(&self, addr: u32) -> bool {
		self.installed && (EMS_PAGE_FRAME_PHYS..EMS_PAGE_FRAME_PHYS + (EMS_PHYS_PAGES * EMS_PAGE_SIZE) as u32).contains(&addr)
	}
}

pub type EmsFrame = Arc<Mutex<EmsStore>>;

#[derive(Clone, Copy, Debug, Default)]
pub struct Ems4Options {
	pub total_pages: Option<usize>,
	pub max_handles: Option<usize>,
}

pub struct Ems4Manager {
	pub total_pages: usize,
	max_handles: usize,
	pub frame: EmsFrame,
	saved_maps: BTreeMap<u16, [Option<(u16, usize)>; EMS_PHYS_PAGES]>,
	next_handle: u16,
}

fn new_page() -> Box<[u8; EMS_PAGE_SIZE]> {
	vec![0u8; EMS_PAGE_SIZE].into_boxed_slice().try_into().unwrap()
}

impl Ems4Manager {
	pub fn new(o: Ems4Options) -> Ems4Manager {
		let mut store = EmsStore::default();
		// handle 0 is the system handle
		store.handles.push(EmsHandle { id: 0, name: [0; 8], pages: Vec::new() });
		Ems4Manager { total_pages: o.total_pages.unwrap_or(512), max_handles: o.max_handles.unwrap_or(64), frame: Arc::new(Mutex::new(store)), saved_maps: BTreeMap::new(), next_handle: 1 }
	}

	fn store(&self) -> std::sync::MutexGuard<'_, EmsStore> {
		self.frame.lock().unwrap_or_else(|e| e.into_inner())
	}

	pub fn install(&mut self, env: &mut dyn DosEnv) {
		self.store().installed = true;
		for (i, b) in b"EMMXXXX0".iter().enumerate() {
			env.write_rom8(0xF000A + i as u32, *b);
		}
		env.install_int_callback(0x67, CB_EMS_INT67);
	}

	pub fn allocated_pages(&self) -> usize {
		self.store().handles.iter().map(|h| h.pages.len()).sum()
	}

	pub fn free_pages(&self) -> usize {
		self.total_pages.saturating_sub(self.allocated_pages())
	}

	fn allocate_handle_id(&mut self) -> Option<u16> {
		if self.store().handles.len() >= self.max_handles {
			return None;
		}
		for _ in 0..self.max_handles * 2 {
			let h = self.next_handle;
			self.next_handle = if self.next_handle >= 0xFE { 1 } else { self.next_handle + 1 };
			if self.store().handle(h).is_none() {
				return Some(h);
			}
		}
		None
	}

	fn map_page(&self, phys: i64, id: u16, lp: u32) -> u8 {
		if !(0..EMS_PHYS_PAGES as i64).contains(&phys) {
			return 0x8B;
		}
		let mut st = self.store();
		let Some(h) = st.handle(id) else { return 0x83 };
		if lp == 0xFFFF {
			st.slots[phys as usize] = None;
			return 0;
		}
		if lp as usize >= h.pages.len() {
			return 0x8A;
		}
		st.slots[phys as usize] = Some((id, lp as usize));
		0
	}

	pub fn int67(&mut self, env: &mut dyn DosEnv) {
		let al = env.lo8(AX);
		let bx = env.r16(BX);
		let dx = env.r16(DX);
		let rc: u8 = match env.hi8(AX) {
			0x40 => 0,
			0x41 => {
				env.set16(BX, EMS_PAGE_FRAME_SEG);
				0
			}
			0x42 => {
				env.set16(BX, self.free_pages() as u16);
				env.set16(DX, self.total_pages as u16);
				0
			}
			0x43 => {
				let req = bx as usize;
				if req == 0 {
					0x89
				} else if req > self.total_pages {
					0x87
				} else if req > self.free_pages() {
					0x88
				} else {
					match self.allocate_handle_id() {
						None => 0x85,
						Some(id) => {
							let pages = (0..req).map(|_| new_page()).collect();
							self.store().handles.push(EmsHandle { id, name: [0; 8], pages });
							env.set16(DX, id);
							0
						}
					}
				}
			}
			0x44 => self.map_page(al as i64, dx, bx as u32),
			0x45 => {
				let mut st = self.store();
				if dx == 0 || st.handle(dx).is_none() {
					0x83
				} else {
					for s in st.slots.iter_mut() {
						if matches!(s, Some((h, _)) if *h == dx) {
							*s = None;
						}
					}
					st.handles.retain(|h| h.id != dx);
					drop(st);
					self.saved_maps.remove(&dx);
					0
				}
			}
			0x46 => {
				env.set_lo8(AX, 0x40);
				0
			}
			0x47 => {
				let st = self.store();
				if st.handle(dx).is_none() {
					0x83
				} else if self.saved_maps.contains_key(&dx) {
					0x8D
				} else {
					let slots = st.slots;
					drop(st);
					self.saved_maps.insert(dx, slots);
					0
				}
			}
			0x48 => match self.saved_maps.get(&dx).copied() {
				None => {
					if self.store().handle(dx).is_some() {
						0x8E
					} else {
						0x83
					}
				}
				Some(saved) => {
					for (i, e) in saved.iter().enumerate() {
						match e {
							None => self.store().slots[i] = None,
							Some((h, lp)) => {
								self.map_page(i as i64, *h, *lp as u32);
							}
						}
					}
					self.saved_maps.remove(&dx);
					0
				}
			},
			0x4B => {
				let n = self.store().handles.len();
				env.set16(BX, n as u16);
				0
			}
			0x4C => {
				let n = self.store().handle(dx).map(|h| h.pages.len());
				match n {
					None => 0x83,
					Some(n) => {
						env.set16(BX, n as u16);
						0
					}
				}
			}
			0x4D => {
				let list: Vec<(u16, usize)> = self.store().handles.iter().map(|h| (h.id, h.pages.len())).collect();
				let es = env.sreg(S_ES);
				let mut off = env.r16(DI);
				for (id, n) in &list {
					env.seg_write16(es, off, *id);
					env.seg_write16(es, off.wrapping_add(2), *n as u16);
					off = off.wrapping_add(4);
				}
				env.set16(BX, list.len() as u16);
				0
			}
			0x50 => {
				let count = env.r16(CX);
				let ds = env.sreg(S_DS);
				let mut off = env.r16(SI);
				let mut rc = 0;
				for _ in 0..count {
					let lp = env.seg_read16(ds, off);
					let pv = env.seg_read16(ds, off.wrapping_add(2));
					off = off.wrapping_add(4);
					let phys = if al == 1 { (pv as i64 - EMS_PAGE_FRAME_SEG as i64).div_euclid(0x400) } else { pv as i64 };
					let r = self.map_page(phys, dx, lp as u32);
					if r != 0 {
						rc = r;
						break;
					}
				}
				rc
			}
			0x51 => {
				let free = self.free_pages() as i64;
				let mut st = self.store();
				match st.handle_mut(dx) {
					None => 0x83,
					Some(h) => {
						let diff = bx as i64 - h.pages.len() as i64;
						if diff > free {
							0x88
						} else {
							if diff > 0 {
								for _ in 0..diff {
									h.pages.push(new_page());
								}
							} else if diff < 0 {
								h.pages.truncate(bx as usize);
							}
							let n = h.pages.len();
							if diff < 0 {
								for s in st.slots.iter_mut() {
									if matches!(s, Some((hh, lp)) if *hh == dx && *lp >= bx as usize) {
										*s = None;
									}
								}
							}
							drop(st);
							env.set16(BX, n as u16);
							0
						}
					}
				}
			}
			0x53 => {
				if self.store().handle(dx).is_none() {
					0x83
				} else if al == 0 {
					let name = self.store().handle(dx).unwrap().name;
					let es = env.sreg(S_ES);
					let di = env.r16(DI);
					for (i, b) in name.iter().enumerate() {
						env.seg_write8(es, di.wrapping_add(i as u16), *b);
					}
					0
				} else if al == 1 {
					let ds = env.sreg(S_DS);
					let si = env.r16(SI);
					let mut name = [0u8; 8];
					for (i, b) in name.iter_mut().enumerate() {
						*b = env.seg_read8(ds, si.wrapping_add(i as u16));
					}
					self.store().handle_mut(dx).unwrap().name = name;
					0
				} else {
					0x8F
				}
			}
			0x57 => self.move_exchange(env, al == 1),
			0x58 => {
				if al == 0 {
					let es = env.sreg(S_ES);
					let mut off = env.r16(DI);
					for i in 0..EMS_PHYS_PAGES as u16 {
						env.seg_write16(es, off, EMS_PAGE_FRAME_SEG + i * 0x400);
						env.seg_write16(es, off.wrapping_add(2), i);
						off = off.wrapping_add(4);
					}
				}
				env.set16(CX, EMS_PHYS_PAGES as u16);
				0
			}
			_ => 0x84,
		};
		env.set_hi8(AX, rc);
	}

	fn region_byte(&self, env: &mut dyn DosEnv, kind: u8, h: u16, base: u16, sp: u16, i: u64) -> u8 {
		if kind == 0 {
			return env.read8(((sp as u64) << 4).wrapping_add(base as u64).wrapping_add(i) as u32);
		}
		let st = self.store();
		let Some(x) = st.handle(h) else { return 0 };
		let lin = sp as u64 * EMS_PAGE_SIZE as u64 + base as u64 + i;
		let (pi, po) = ((lin / EMS_PAGE_SIZE as u64) as usize, (lin % EMS_PAGE_SIZE as u64) as usize);
		if pi >= x.pages.len() { 0 } else { x.pages[pi][po] }
	}

	fn set_region_byte(&self, env: &mut dyn DosEnv, kind: u8, h: u16, base: u16, sp: u16, i: u64, v: u8) {
		if kind == 0 {
			env.write8(((sp as u64) << 4).wrapping_add(base as u64).wrapping_add(i) as u32, v);
			return;
		}
		let mut st = self.store();
		let Some(x) = st.handle_mut(h) else { return };
		let lin = sp as u64 * EMS_PAGE_SIZE as u64 + base as u64 + i;
		let (pi, po) = ((lin / EMS_PAGE_SIZE as u64) as usize, (lin % EMS_PAGE_SIZE as u64) as usize);
		if pi < x.pages.len() {
			x.pages[pi][po] = v;
		}
	}

	fn move_exchange(&self, env: &mut dyn DosEnv, exchange: bool) -> u8 {
		let ds = env.sreg(S_DS);
		let si = env.r16(SI);
		let p = env.phys_addr(ds, si);
		let len = env.read32(p) as u64;
		let (st, sh, so, ss) = (env.read8(p + 4), env.read16(p + 5), env.read16(p + 7), env.read16(p + 9));
		let (dt, dh, doff, dsp) = (env.read8(p + 11), env.read16(p + 12), env.read16(p + 14), env.read16(p + 16));
		if st == 1 && self.store().handle(sh).is_none() {
			return 0x83;
		}
		if dt == 1 && self.store().handle(dh).is_none() {
			return 0x83;
		}
		let src: Vec<u8> = (0..len).map(|i| self.region_byte(env, st, sh, so, ss, i)).collect();
		if exchange {
			let dst: Vec<u8> = (0..len).map(|i| self.region_byte(env, dt, dh, doff, dsp, i)).collect();
			for (i, b) in dst.iter().enumerate() {
				self.set_region_byte(env, st, sh, so, ss, i as u64, *b);
			}
		}
		for (i, b) in src.iter().enumerate() {
			self.set_region_byte(env, dt, dh, doff, dsp, i as u64, *b);
		}
		0
	}

	pub fn export_state(&self) -> Value {
		let st = self.store();
		let slot = |s: &Option<(u16, usize)>| match s {
			Some((h, lp)) => json!([h, lp]),
			None => json!([-1, -1]),
		};
		json!({
			"handles": st.handles.iter().map(|h| {
				let mut all = Vec::with_capacity(h.pages.len() * EMS_PAGE_SIZE);
				for p in &h.pages {
					all.extend_from_slice(&p[..]);
				}
				json!([h.id, h.name.to_vec(), h.pages.len(), fnv(&all)])
			}).collect::<Vec<_>>(),
			"slots": st.slots.iter().map(slot).collect::<Vec<_>>(),
			"savedMaps": self.saved_maps.iter().map(|(id, m)| json!([id, m.iter().map(slot).collect::<Vec<_>>()])).collect::<Vec<_>>(),
			"nextHandle": self.next_handle,
		})
	}
}

// ---- DPMI 0.9 ----

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DpmiDescriptor {
	pub selector: u16,
	pub base: u32,
	pub limit: u32,
	pub access: u8,
	pub ext_flags: u8,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DpmiRealModeRegs {
	pub edi: u32,
	pub esi: u32,
	pub ebp: u32,
	pub ebx: u32,
	pub edx: u32,
	pub ecx: u32,
	pub eax: u32,
	pub flags: u16,
	pub es: u16,
	pub ds: u16,
	pub fs: u16,
	pub gs: u16,
	pub ip: u16,
	pub cs: u16,
	pub sp: u16,
	pub ss: u16,
}

pub type SimulateRealModeInt = Box<dyn FnMut(u8, &mut DpmiRealModeRegs) + Send>;

#[derive(Default)]
pub struct Dpmi09Options {
	pub ext_pool_base: Option<u64>,
	pub ext_pool_size: Option<u64>,
	pub on_simulate_real_mode_int: Option<SimulateRealModeInt>,
}

pub struct Dpmi09Host {
	descriptors: BTreeMap<u16, DpmiDescriptor>,
	/// selector -> (segment, paragraphs)
	dos_blocks: BTreeMap<u16, (u32, u32)>,
	/// handle -> (base, size)
	mem_blocks: BTreeMap<u32, (u64, u64)>,
	pm_int_vectors: BTreeMap<u8, (u16, u32)>,
	exc_vectors: BTreeMap<u8, (u16, u32)>,
	next_ldt_idx: u32,
	next_mem_handle: u32,
	ext_pool_base: u64,
	ext_pool_end: u64,
	on_simulate: Option<SimulateRealModeInt>,
	pub protected_mode_active: bool,
	pub entry_seg: u16,
	pub entry_off: u16,
}

const DOS_BASE_SEG: i64 = 0x5000;
const DOS_END_SEG: i64 = 0x9F00;

fn new_desc(sel: u16) -> DpmiDescriptor {
	// present, DPL 3, read/write data, 32-bit default
	DpmiDescriptor { selector: sel, base: 0, limit: 0, access: 0xF2, ext_flags: 0x40 }
}

impl Dpmi09Host {
	pub fn new(ram_size: u32, o: Dpmi09Options) -> Dpmi09Host {
		let base = o.ext_pool_base.unwrap_or((ram_size as u64).min(0x20_0000));
		let avail = (ram_size as u64).saturating_sub(base);
		Dpmi09Host {
			descriptors: BTreeMap::new(),
			dos_blocks: BTreeMap::new(),
			mem_blocks: BTreeMap::new(),
			pm_int_vectors: BTreeMap::new(),
			exc_vectors: BTreeMap::new(),
			next_ldt_idx: 1,
			next_mem_handle: 1,
			ext_pool_base: base,
			ext_pool_end: base + avail.min(o.ext_pool_size.unwrap_or(avail)),
			on_simulate: o.on_simulate_real_mode_int,
			protected_mode_active: false,
			entry_seg: 0,
			entry_off: 0,
		}
	}

	pub fn install(&mut self, env: &mut dyn DosEnv) {
		let (seg, off) = env.register_callback(CB_DPMI_ENTRY, false);
		self.entry_seg = seg;
		self.entry_off = off;
		env.install_int_callback(0x31, CB_DPMI_INT31);
	}

	/// The mode switch entry: the TS only flags protected mode and clears CF.
	pub fn entry(&mut self, env: &mut dyn DosEnv) {
		self.protected_mode_active = true;
		set_carry(env, false);
	}

	pub fn handle_int2f(&self, env: &mut dyn DosEnv) -> bool {
		if env.r16(AX) != 0x1687 {
			return false;
		}
		env.set16(AX, 0);
		env.set16(BX, 1);
		env.set_lo8(CX, 3);
		env.set16(DX, 0x5A);
		env.set16(SI, 1);
		env.set_sreg(S_ES, self.entry_seg);
		env.set16(DI, self.entry_off);
		true
	}

	pub fn descriptor(&self, sel: u16) -> Option<&DpmiDescriptor> {
		self.descriptors.get(&sel)
	}

	fn alloc_selectors(&mut self, count: u32) -> Option<u16> {
		if count == 0 {
			return None;
		}
		let mut start = self.next_ldt_idx;
		while start + count < 8192 {
			if (0..count).all(|i| !self.descriptors.contains_key(&((((start + i) << 3) | 7) as u16))) {
				for i in 0..count {
					let sel = (((start + i) << 3) | 7) as u16;
					self.descriptors.insert(sel, new_desc(sel));
				}
				self.next_ldt_idx = start + count;
				return Some(((start << 3) | 7) as u16);
			}
			start += 1;
		}
		None
	}

	fn encode(d: &DpmiDescriptor) -> [u8; 8] {
		let gran: u8 = if d.limit > 0xFFFFF { 0x80 } else { 0 };
		let lim = if gran != 0 { d.limit >> 12 } else { d.limit };
		[lim as u8, (lim >> 8) as u8, d.base as u8, (d.base >> 8) as u8, (d.base >> 16) as u8, d.access, ((d.ext_flags & 0x70) | gran) | ((lim >> 16) & 0x0F) as u8, (d.base >> 24) as u8]
	}

	fn decode(sel: u16, r: &[u8; 8]) -> DpmiDescriptor {
		let base = r[2] as u32 | (r[3] as u32) << 8 | (r[4] as u32) << 16 | (r[7] as u32) << 24;
		let lim = r[0] as u32 | (r[1] as u32) << 8 | ((r[6] & 0x0F) as u32) << 16;
		let limit = if r[6] & 0x80 != 0 { (lim << 12) | 0xFFF } else { lim };
		DpmiDescriptor { selector: sel, base, limit, access: r[5], ext_flags: r[6] & 0xF0 }
	}

	fn es_buffer(&self, env: &dyn DosEnv) -> u32 {
		let sel = env.sreg(S_ES);
		let off = env.reg32(DI);
		match self.descriptors.get(&sel) {
			Some(d) => d.base.wrapping_add(off),
			None => ((sel as u32) << 4) + (off & 0xFFFF),
		}
	}

	fn fail(env: &mut dyn DosEnv, code: u16) {
		env.set16(AX, code);
		set_carry(env, true);
	}

	pub fn int31(&mut self, env: &mut dyn DosEnv) {
		let func = env.r16(AX);
		set_carry(env, false);
		let (bx, cx, dx) = (env.r16(BX), env.r16(CX), env.r16(DX));
		let bl = bx as u8;
		match func {
			0x0000 => match self.alloc_selectors(cx as u32) {
				Some(s) => env.set16(AX, s),
				None => Self::fail(env, 0x8011),
			},
			0x0001 => {
				if self.descriptors.remove(&bx).is_none() {
					Self::fail(env, 0x8022);
				}
			}
			0x0002 => match self.alloc_selectors(1) {
				Some(s) => {
					let d = self.descriptors.get_mut(&s).unwrap();
					d.base = (bx as u32) << 4;
					d.limit = 0xFFFF;
					d.access = 0xF2;
					d.ext_flags = 0;
					env.set16(AX, s);
				}
				None => Self::fail(env, 0x8011),
			},
			0x0003 => env.set16(AX, 8),
			0x0006 => match self.descriptors.get(&bx) {
				Some(d) => {
					let b = d.base;
					env.set16(CX, (b >> 16) as u16);
					env.set16(DX, b as u16);
				}
				None => Self::fail(env, 0x8022),
			},
			0x0007 | 0x0008 | 0x0009 => match self.descriptors.get_mut(&bx) {
				Some(d) => {
					let v = ((cx as u32) << 16) | dx as u32;
					match func {
						0x0007 => d.base = v,
						0x0008 => d.limit = v,
						_ => {
							d.access = cx as u8;
							d.ext_flags = ((cx >> 8) & 0xF0) as u8;
						}
					}
				}
				None => Self::fail(env, 0x8022),
			},
			0x000A => {
				let Some(src) = self.descriptors.get(&bx).copied() else { return Self::fail(env, 0x8022) };
				match self.alloc_selectors(1) {
					Some(s) => {
						let d = self.descriptors.get_mut(&s).unwrap();
						d.base = src.base;
						d.limit = src.limit;
						d.access = 0xF2;
						d.ext_flags = src.ext_flags;
						env.set16(AX, s);
					}
					None => Self::fail(env, 0x8011),
				}
			}
			0x000B => {
				let Some(d) = self.descriptors.get(&bx).copied() else { return Self::fail(env, 0x8022) };
				let raw = Self::encode(&d);
				let p = self.es_buffer(env);
				for (i, b) in raw.iter().enumerate() {
					env.write8(p.wrapping_add(i as u32), *b);
				}
			}
			0x000C => {
				if !self.descriptors.contains_key(&bx) {
					return Self::fail(env, 0x8022);
				}
				let p = self.es_buffer(env);
				let mut raw = [0u8; 8];
				for (i, b) in raw.iter_mut().enumerate() {
					*b = env.read8(p.wrapping_add(i as u32));
				}
				self.descriptors.insert(bx, Self::decode(bx, &raw));
			}
			0x000D => {
				let sel = (bx & 0xFFF8) | 7;
				if self.descriptors.contains_key(&sel) {
					return Self::fail(env, 0x8011);
				}
				self.descriptors.insert(sel, new_desc(sel));
			}
			0x000E => {
				let mut p = self.es_buffer(env);
				for i in 0..cx {
					let sel = env.read16(p);
					let Some(d) = self.descriptors.get(&sel).copied() else {
						env.set16(AX, 0x8022);
						env.set16(CX, i);
						return set_carry(env, true);
					};
					let raw = Self::encode(&d);
					for (b, v) in raw.iter().enumerate() {
						env.write8(p.wrapping_add(2 + b as u32), *v);
					}
					p = p.wrapping_add(10);
				}
			}
			0x0100 => {
				let paras = bx as i64;
				let Some(seg) = self.find_free_dos_seg(paras) else {
					env.set16(AX, 8);
					env.set16(BX, self.largest_free_dos_paras() as u16);
					return set_carry(env, true);
				};
				let Some(sel) = self.alloc_selectors(1) else { return Self::fail(env, 0x8011) };
				let d = self.descriptors.get_mut(&sel).unwrap();
				d.base = (seg as u32) << 4;
				d.limit = (paras * 16 - 1).max(0) as u32;
				self.dos_blocks.insert(sel, (seg as u32, paras as u32));
				env.set16(AX, seg as u16);
				env.set16(DX, sel);
			}
			0x0101 => {
				if self.dos_blocks.remove(&dx).is_none() {
					return Self::fail(env, 9);
				}
				self.descriptors.remove(&dx);
			}
			0x0102 => {
				let Some(b) = self.dos_blocks.get_mut(&dx) else { return Self::fail(env, 9) };
				b.1 = bx as u32;
				if let Some(d) = self.descriptors.get_mut(&dx) {
					d.limit = (bx as i64 * 16 - 1).max(0) as u32;
				}
			}
			0x0200 => {
				let (seg, off) = env.get_vector(bl);
				env.set16(CX, seg);
				env.set16(DX, off);
			}
			0x0201 => env.set_vector(bl, cx, dx),
			0x0202 | 0x0204 => {
				let map = if func == 0x0202 { &self.exc_vectors } else { &self.pm_int_vectors };
				let (sel, off) = map.get(&bl).copied().unwrap_or((0, 0));
				env.set16(CX, sel);
				env.set_reg32(DX, off);
			}
			0x0203 | 0x0205 => {
				let v = (cx, env.reg32(DX));
				if func == 0x0203 {
					self.exc_vectors.insert(bl, v);
				} else {
					self.pm_int_vectors.insert(bl, v);
				}
			}
			0x0300 => self.simulate_real_mode_int(env, bl),
			0x0400 => {
				env.set16(AX, 0x5A);
				env.set16(BX, 5);
				env.set_lo8(CX, 3);
				env.set_hi8(DX, 8);
				env.set_lo8(DX, 0x70);
			}
			0x0500 => {
				let p = self.es_buffer(env);
				let (largest, total) = self.query_free_ext();
				let free = (total / 4096) as u32;
				let pages = ((self.ext_pool_end - self.ext_pool_base) / 4096) as u32;
				let vals = [largest as u32, free, free, pages, free, free, pages, free, 0];
				for (i, v) in vals.iter().enumerate() {
					env.write32(p.wrapping_add(i as u32 * 4), *v);
				}
				for off in (36..48).step_by(4) {
					env.write32(p.wrapping_add(off), 0xFFFF_FFFF);
				}
			}
			0x0501 => {
				let size = ((bx as u64) << 16) | cx as u64;
				if size == 0 {
					return Self::fail(env, 0x8021);
				}
				let Some(base) = self.find_free_ext(size) else { return Self::fail(env, 0x8013) };
				let h = self.next_mem_handle;
				self.next_mem_handle += 1;
				self.mem_blocks.insert(h, (base, size));
				Self::put_block(env, base, h);
			}
			0x0502 => {
				let h = ((env.r16(SI) as u32) << 16) | env.r16(DI) as u32;
				if self.mem_blocks.remove(&h).is_none() {
					Self::fail(env, 0x8023);
				}
			}
			0x0503 => {
				let size = ((bx as u64) << 16) | cx as u64;
				let h = ((env.r16(SI) as u32) << 16) | env.r16(DI) as u32;
				let Some(&(base, old)) = self.mem_blocks.get(&h) else { return Self::fail(env, 0x8023) };
				if size == 0 {
					return Self::fail(env, 0x8021);
				}
				self.mem_blocks.remove(&h);
				let Some(nb) = self.find_free_ext(size) else {
					self.mem_blocks.insert(h, (base, old));
					return Self::fail(env, 0x8013);
				};
				if nb != base {
					let n = old.min(size);
					let tmp: Vec<u8> = (0..n).map(|i| env.read8((base + i) as u32)).collect();
					for (i, b) in tmp.iter().enumerate() {
						env.write8((nb + i as u64) as u32, *b);
					}
				}
				self.mem_blocks.insert(h, (nb, size));
				Self::put_block(env, nb, h);
			}
			_ => Self::fail(env, 0x8001),
		}
	}

	fn put_block(env: &mut dyn DosEnv, base: u64, h: u32) {
		env.set16(BX, (base >> 16) as u16);
		env.set16(CX, base as u16);
		env.set16(SI, (h >> 16) as u16);
		env.set16(DI, h as u16);
	}

	fn simulate_real_mode_int(&mut self, env: &mut dyn DosEnv, int_num: u8) {
		let p = self.es_buffer(env);
		let at = |o: u32| p.wrapping_add(o);
		let mut r = DpmiRealModeRegs {
			edi: env.read32(at(0)),
			esi: env.read32(at(4)),
			ebp: env.read32(at(8)),
			ebx: env.read32(at(16)),
			edx: env.read32(at(20)),
			ecx: env.read32(at(24)),
			eax: env.read32(at(28)),
			flags: env.read16(at(32)),
			es: env.read16(at(34)),
			ds: env.read16(at(36)),
			fs: env.read16(at(38)),
			gs: env.read16(at(40)),
			ip: env.read16(at(42)),
			cs: env.read16(at(44)),
			sp: env.read16(at(46)),
			ss: env.read16(at(48)),
		};
		if let Some(f) = self.on_simulate.as_mut() {
			f(int_num, &mut r);
		}
		for (o, v) in [(0, r.edi), (4, r.esi), (8, r.ebp), (16, r.ebx), (20, r.edx), (24, r.ecx), (28, r.eax)] {
			env.write32(at(o), v);
		}
		for (o, v) in [(32, r.flags), (34, r.es), (36, r.ds), (38, r.fs), (40, r.gs), (42, r.ip), (44, r.cs), (46, r.sp), (48, r.ss)] {
			env.write16(at(o), v);
		}
	}

	fn sorted_dos_blocks(&self) -> Vec<(i64, i64)> {
		let mut v: Vec<(i64, i64)> = self.dos_blocks.values().map(|&(s, p)| (s as i64, p as i64)).collect();
		v.sort_by_key(|b| b.0);
		v
	}

	fn find_free_dos_seg(&self, req: i64) -> Option<i64> {
		let mut cursor = DOS_BASE_SEG;
		for (seg, paras) in self.sorted_dos_blocks() {
			if seg - cursor >= req {
				return Some(cursor);
			}
			cursor = cursor.max(seg + paras);
		}
		if DOS_END_SEG - cursor >= req { Some(cursor) } else { None }
	}

	fn largest_free_dos_paras(&self) -> i64 {
		let mut cursor = DOS_BASE_SEG;
		let mut largest = 0;
		for (seg, paras) in self.sorted_dos_blocks() {
			largest = largest.max(seg - cursor);
			cursor = cursor.max(seg + paras);
		}
		largest.max(DOS_END_SEG - cursor)
	}

	fn free_ext_regions(&self) -> Vec<(u64, u64)> {
		let mut blocks: Vec<(u64, u64)> = self.mem_blocks.values().copied().collect();
		blocks.sort_by_key(|b| b.0);
		let mut out = Vec::new();
		let mut cursor = self.ext_pool_base;
		for (base, size) in blocks {
			if base > cursor {
				out.push((cursor, base - cursor));
			}
			cursor = cursor.max(base + size);
		}
		if cursor < self.ext_pool_end {
			out.push((cursor, self.ext_pool_end - cursor));
		}
		out
	}

	fn query_free_ext(&self) -> (u64, u64) {
		let (mut largest, mut total) = (0, 0);
		for r in self.free_ext_regions() {
			largest = largest.max(r.1);
			total += r.1;
		}
		(largest, total)
	}

	fn find_free_ext(&self, size: u64) -> Option<u64> {
		self.free_ext_regions().into_iter().find(|r| r.1 >= size).map(|r| r.0)
	}

	pub fn export_state(&self) -> Value {
		json!({
			"descriptors": self.descriptors.values().map(|d| json!([d.selector, d.base, d.limit, d.access, d.ext_flags])).collect::<Vec<_>>(),
			"dosBlocks": self.dos_blocks.iter().map(|(s, b)| json!([s, b.0, b.1])).collect::<Vec<_>>(),
			"memBlocks": self.mem_blocks.iter().map(|(h, b)| json!([h, b.0, b.1])).collect::<Vec<_>>(),
			"pmIntVectors": self.pm_int_vectors.iter().map(|(v, x)| json!([v, x.0, x.1])).collect::<Vec<_>>(),
			"excVectors": self.exc_vectors.iter().map(|(v, x)| json!([v, x.0, x.1])).collect::<Vec<_>>(),
			"nextLdtIdx": self.next_ldt_idx,
			"nextMemHandle": self.next_mem_handle,
			"protectedModeActive": self.protected_mode_active,
			"entrySeg": self.entry_seg,
			"entryOff": self.entry_off,
		})
	}
}

// ---- the suite ----

#[derive(Default)]
pub struct DosExtendersOptions {
	pub xms: Xms3Options,
	pub ems: Ems4Options,
	pub dpmi: Dpmi09Options,
}

pub struct DosExtenders {
	pub xms: Xms3Manager,
	pub ems: Ems4Manager,
	pub dpmi: Dpmi09Host,
}

impl DosExtenders {
	pub fn new(ram_size: u32, o: DosExtendersOptions) -> DosExtenders {
		DosExtenders { xms: Xms3Manager::new(ram_size, o.xms), ems: Ems4Manager::new(o.ems), dpmi: Dpmi09Host::new(ram_size, o.dpmi) }
	}

	/// PcBios.attachDosExtenders calls this: callback stubs, INT 67h/31h, the EMM signature.
	pub fn install(&mut self, env: &mut dyn DosEnv) {
		self.xms.install(env);
		self.ems.install(env);
		self.dpmi.install(env);
	}

	pub fn handle_int2f(&mut self, env: &mut dyn DosEnv) -> bool {
		self.xms.handle_int2f(env) || self.dpmi.handle_int2f(env)
	}

	/// The page frame the host memory map must route 0xE0000-0xEFFFF to.
	pub fn ems_frame(&self) -> EmsFrame {
		self.ems.frame.clone()
	}

	/// Dispatches the extender callback ids; false for ids it does not own.
	pub fn callback(&mut self, env: &mut dyn DosEnv, id: u8) -> bool {
		match id {
			CB_XMS_ENTRY => self.xms.dispatch(env),
			CB_EMS_INT67 => self.ems.int67(env),
			CB_DPMI_ENTRY => self.dpmi.entry(env),
			CB_DPMI_INT31 => self.dpmi.int31(env),
			_ => return false,
		}
		true
	}

	pub fn export_state(&self, env: &dyn DosEnv) -> Value {
		json!({ "xms": self.xms.export_state(env), "ems": self.ems.export_state(), "dpmi": self.dpmi.export_state() })
	}
}
