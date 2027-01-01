//! The AHCI 1.2 SATA host controller of src/dos/ahci.ts (Intel ICH9 8086:2922, BAR5 MMIO,
//! 4 KiB): one port with a disk, 32 command slots processed synchronously when PxCI is
//! written with PxCMD.ST set, PRDT scatter/gather through guest RAM, IRQ 11 by default.

use std::collections::HashMap;

use base64::Engine;
use serde_json::{Value, json};

use crate::device::{DevCtx, Device, IrqSource};
use crate::disk::FastU64BuildHasher;
use crate::ide::{IdeBlockDevice, SECTOR};

pub const VENDOR_ID: u16 = 0x8086;
pub const DEVICE_ID: u16 = 0x2922;
pub const DEFAULT_MMIO_BASE: u32 = 0xFEBF_0000;
pub const MMIO_SIZE: u32 = 0x1000;
pub const DEFAULT_IRQ: u8 = 11;

const SIG_ATA: u32 = 0x0000_0101;
const SSTS_PRESENT_ACTIVE: u32 = 0x0000_0113;
const GHC_HR: u32 = 0x0000_0001;
const GHC_IE: u32 = 0x0000_0002;
const GHC_AE: u32 = 0x8000_0000;
const PXCMD_ST: u32 = 0x0000_0001;
const PXCMD_CLO: u32 = 0x0000_0008;
const PXCMD_FRE: u32 = 0x0000_0010;
const PXCMD_FR: u32 = 0x0000_4000;
const PXCMD_CR: u32 = 0x0000_8000;
const PXIS_DHRS: u32 = 0x0000_0001;
const PXIS_PSS: u32 = 0x0000_0002;
const PXIS_SDBS: u32 = 0x0000_0008;
const PXIS_TFES: u32 = 0x4000_0000;

// CAP: SNCQ, SAM, SCLO, ISS=Gen1, PMD, NCS=31 (32 slots), NP=0 (1 port); SPM and FBSS clear
const AHCI_CAP: u32 = 0x4114_9F00;

const ATA_ERR_ABRT: u8 = 0x04;
const ATA_ERR_IDNF: u8 = 0x10;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NcqError {
	pub tag: u8,
	pub status: u8,
	pub error: u8,
}

pub struct AhciController {
	pub mmio_base: u32,
	pub irq: u8,
	device: Option<Box<dyn IdeBlockDevice>>,
	ghc: u32,
	is: u32,
	px_clb: u32,
	px_clbu: u32,
	px_fb: u32,
	px_fbu: u32,
	px_is: u32,
	px_ie: u32,
	px_cmd: u32,
	px_tfd: u32,
	px_sig: u32,
	px_ssts: u32,
	px_sctl: u32,
	px_serr: u32,
	px_sact: u32,
	px_ci: u32,
	use_cow: bool,
	cow_overlay: HashMap<u64, [u8; SECTOR], FastU64BuildHasher>,
	cow_min_lba: u64,
	cow_max_lba: u64,
	ncq_error: Option<NcqError>,
	halted: bool,
	irq_asserted: bool,
	remapped: bool,
	/// Reusable scratch buffer for unaligned or out-of-RAM PRDT transfers.
	scratch: Vec<u8>,
}

impl Default for AhciController {
	fn default() -> Self {
		Self::new(DEFAULT_MMIO_BASE, DEFAULT_IRQ)
	}
}

/// writeIdentifyString: ASCII pairs byte-swapped into words, space padded, 7-bit.
fn identify_string(buf: &mut [u8], word: usize, words: usize, text: &str) {
	let mut it = text.encode_utf16();
	for i in 0..words {
		let off = word * 2 + i * 2;
		let c0 = it.next().map(|x| (x & 0x7F) as u8).unwrap_or(0x20);
		let c1 = it.next().map(|x| (x & 0x7F) as u8).unwrap_or(0x20);
		buf[off] = c1;
		buf[off + 1] = c0;
	}
}

fn set_word(buf: &mut [u8], word: usize, v: u32) {
	buf[word * 2] = v as u8;
	buf[word * 2 + 1] = (v >> 8) as u8;
}

impl AhciController {
	pub fn new(mmio_base: u32, irq: u8) -> AhciController {
		AhciController {
			mmio_base,
			irq: irq & 0x0F,
			device: None,
			ghc: GHC_AE,
			is: 0,
			px_clb: 0,
			px_clbu: 0,
			px_fb: 0,
			px_fbu: 0,
			px_is: 0,
			px_ie: 0,
			px_cmd: 0x0000_0006,
			px_tfd: 0x0000_0050,
			px_sig: SIG_ATA,
			px_ssts: SSTS_PRESENT_ACTIVE,
			px_sctl: 0,
			px_serr: 0,
			px_sact: 0,
			px_ci: 0,
			use_cow: false,
			cow_overlay: HashMap::with_hasher(FastU64BuildHasher::default()),
			cow_min_lba: u64::MAX,
			cow_max_lba: 0,
			ncq_error: None,
			halted: false,
			irq_asserted: false,
			remapped: false,
			scratch: Vec::new(),
		}
	}

	/// relocateMmio: BAR5 moves, but never over low RAM (an older snapshot can hold BAR5 = 0).
	pub fn relocate_mmio(&mut self, new_base: u32) {
		let next = new_base & !0xFFF;
		if next < 0x10_0000 || next == self.mmio_base {
			return;
		}
		self.mmio_base = next;
		self.remapped = true;
	}

	pub fn attach_drive(&mut self, device: Option<Box<dyn IdeBlockDevice>>) {
		self.attach_drive_with_options(device, false);
	}

	pub fn attach_drive_with_options(&mut self, device: Option<Box<dyn IdeBlockDevice>>, read_only: bool) {
		self.cow_overlay.clear();
		self.cow_min_lba = u64::MAX;
		self.cow_max_lba = 0;
		self.use_cow = match &device {
			Some(d) => read_only || d.read_only() || !d.can_write(),
			None => false,
		};
		if device.is_some() {
			self.px_ssts = SSTS_PRESENT_ACTIVE;
			self.px_sig = SIG_ATA;
			self.px_tfd = 0x50;
		} else {
			self.px_ssts = 0;
			self.px_sig = 0xFFFF_FFFF;
			self.px_tfd = 0x7F;
		}
		self.device = device;
	}

	pub fn drive_mut(&mut self) -> Option<&mut (dyn IdeBlockDevice + 'static)> {
		self.device.as_deref_mut()
	}

	pub fn reset(&mut self) {
		let has = self.device.is_some();
		self.ghc = GHC_AE;
		self.is = 0;
		self.px_clb = 0;
		self.px_clbu = 0;
		self.px_fb = 0;
		self.px_fbu = 0;
		self.px_is = 0;
		self.px_ie = 0;
		self.px_cmd = 0x0000_0006;
		self.px_tfd = if has { 0x50 } else { 0x7F };
		self.px_sig = if has { SIG_ATA } else { 0xFFFF_FFFF };
		self.px_ssts = if has { SSTS_PRESENT_ACTIVE } else { 0 };
		self.px_sctl = 0;
		self.px_serr = 0;
		self.px_sact = 0;
		self.px_ci = 0;
		self.ncq_error = None;
		self.halted = false;
		self.irq_asserted = false;
	}

	fn update_interrupt(&mut self, ctx: &mut DevCtx) {
		if self.px_is & self.px_ie != 0 {
			self.is |= 1;
		} else {
			self.is &= !1;
		}
		let want = self.ghc & GHC_IE != 0 && self.is & 1 != 0;
		if want && !self.irq_asserted {
			self.irq_asserted = true;
			ctx.irq.raise_from(IrqSource::Ahci, self.irq);
		} else if !want && self.irq_asserted {
			self.irq_asserted = false;
			ctx.irq.lower_from(IrqSource::Ahci, self.irq);
		}
	}

	pub fn read32(&self, offset: u32) -> u32 {
		match offset & 0xFFC {
			0x00 => AHCI_CAP,
			0x04 => self.ghc,
			0x08 => self.is,
			0x0C => 0x0000_0001,
			0x10 => 0x0001_0200,
			0x24 => 0,
			0x100 => self.px_clb,
			0x104 => self.px_clbu,
			0x108 => self.px_fb,
			0x10C => self.px_fbu,
			0x110 => self.px_is,
			0x114 => self.px_ie,
			0x118 => self.px_cmd,
			0x120 => self.px_tfd,
			0x124 => self.px_sig,
			0x128 => self.px_ssts,
			0x12C => self.px_sctl,
			0x130 => self.px_serr,
			0x134 => self.px_sact,
			0x138 => self.px_ci,
			_ => 0,
		}
	}

	pub fn write32(&mut self, ctx: &mut DevCtx, offset: u32, v: u32) {
		match offset & 0xFFC {
			0x04 => {
				if v & GHC_HR != 0 {
					// Drop the asserted IRQ line before reset clears irq_asserted so winload->msahci
					// HBA resets never strand IRQ 11 high in IrqSink.
					if self.irq_asserted {
						ctx.irq.lower_from(IrqSource::Ahci, self.irq);
					}
					self.reset();
					return;
				}
				self.ghc = (v & (GHC_AE | GHC_IE)) | GHC_AE;
				self.update_interrupt(ctx);
			}
			0x08 => {
				self.is &= !v;
				self.update_interrupt(ctx);
			}
			0x100 => self.px_clb = v & 0xFFFF_FC00,
			0x104 => self.px_clbu = v,
			0x108 => self.px_fb = v & 0xFFFF_FF00,
			0x10C => self.px_fbu = v,
			0x110 => {
				self.px_is &= !v;
				if v & PXIS_TFES != 0 && self.halted {
					self.halted = false;
					if self.px_ci != 0 && self.px_cmd & PXCMD_ST != 0 {
						self.process_command_list(ctx);
					}
				}
				self.update_interrupt(ctx);
			}
			0x114 => {
				self.px_ie = v;
				self.update_interrupt(ctx);
			}
			0x118 => {
				if v & PXCMD_CLO != 0 {
					// command list override clears BSY and DRQ; CLO itself self-clears
					self.px_tfd = (self.px_tfd & !0x88) | 0x40;
				}
				let was_started = self.px_cmd & PXCMD_ST != 0;
				let w = v & !(PXCMD_CLO | PXCMD_FR | PXCMD_CR);
				let fr = if w & PXCMD_FRE != 0 { PXCMD_FR } else { 0 };
				let cr = if w & PXCMD_ST != 0 { PXCMD_CR } else { 0 };
				self.px_cmd = w | fr | cr;
				let started = w & PXCMD_ST != 0;
				if was_started && !started {
					self.px_ci = 0;
					self.px_sact = 0;
				} else if !was_started && started {
					self.halted = false;
					if self.px_ci != 0 {
						self.process_command_list(ctx);
					}
				}
			}
			0x12C => {
				self.px_sctl = v;
				let det = v & 0x0F;
				if det == 1 {
					// COMRESET asserted: clear pending commands, SActive, SError, and halt per AHCI 1.2 10.4.2.
					self.px_ssts = 0;
					self.px_ci = 0;
					self.px_sact = 0;
					self.px_serr = 0;
					self.halted = false;
				} else if det == 0 && self.device.is_some() {
					// COMRESET released (the TS also checks prev_det == 1, which only matters with
					// no device, where nothing happens anyway): the device signs on again
					self.px_ssts = SSTS_PRESENT_ACTIVE;
					self.px_sig = SIG_ATA;
					self.px_tfd = 0x50;
					// AHCI 1.2 section 10.1.2: only post D2H Register FIS into PxFB when FRE is set.
					if self.px_cmd & PXCMD_FRE != 0 {
						self.write_d2h(ctx, 0x50, 0, 1, 0, false);
					}
				}
			}
			0x130 => self.px_serr &= !v,
			0x134 => self.px_sact |= v,
			0x138 => {
				self.px_ci |= v;
				if self.px_cmd & PXCMD_ST != 0 {
					self.process_command_list(ctx);
				}
			}
			_ => {}
		}
	}

	fn write_d2h(&self, ctx: &mut DevCtx, status: u8, error: u8, count: u32, lba: u64, interrupt: bool) {
		if self.px_fb == 0 || self.px_cmd & PXCMD_FRE == 0 {
			return;
		}
		let base = self.px_fb.wrapping_add(0x40);
		let mut f = [0u8; 20];
		f[0] = 0x34;
		f[1] = if interrupt { 0x40 } else { 0 };
		f[2] = status;
		f[3] = error;
		f[4] = lba as u8;
		f[5] = (lba >> 8) as u8;
		f[6] = (lba >> 16) as u8;
		f[7] = 0x40;
		f[8] = (lba >> 24) as u8;
		f[9] = (lba >> 32) as u8;
		f[10] = (lba >> 40) as u8;
		f[12] = count as u8;
		f[13] = (count >> 8) as u8;
		ctx.mem.write(base, &f);
	}

	fn write_pio_setup(&self, ctx: &mut DevCtx, status: u8, error: u8, count: u32, to_host: bool) {
		if self.px_fb == 0 || self.px_cmd & PXCMD_FRE == 0 {
			return;
		}
		let base = self.px_fb.wrapping_add(0x20);
		let mut f = [0u8; 20];
		f[0] = 0x5F;
		f[1] = if to_host { 0x60 } else { 0x40 };
		f[2] = status;
		f[3] = error;
		f[15] = status;
		f[16] = count as u8;
		f[17] = (count >> 8) as u8;
		ctx.mem.write(base, &f);
	}

	fn identify(&self) -> [u8; SECTOR] {
		let mut b = [0u8; SECTOR];
		let total = self.device.as_ref().map(|d| d.size_bytes() / SECTOR as u64).unwrap_or(0);
		let lba28 = total.min(0x0FFF_FFFF);
		set_word(&mut b, 0, 0x0040);
		set_word(&mut b, 1, (total / (16 * 63)).clamp(1, 16383) as u32);
		set_word(&mut b, 3, 16);
		set_word(&mut b, 6, 63);
		identify_string(&mut b, 10, 10, "VBOSAHCI000000000001");
		identify_string(&mut b, 23, 4, "1.00");
		identify_string(&mut b, 27, 20, "VIBEOS AHCI HARDDISK");
		set_word(&mut b, 47, 0x8010);
		set_word(&mut b, 49, 0x0300);
		set_word(&mut b, 53, 0x0007);
		set_word(&mut b, 60, lba28 as u32 & 0xFFFF);
		set_word(&mut b, 61, (lba28 >> 16) as u32 & 0xFFFF);
		set_word(&mut b, 63, 0x0407);
		set_word(&mut b, 64, 0x0003);
		set_word(&mut b, 75, 0x001F);
		set_word(&mut b, 76, 0x0102);
		set_word(&mut b, 80, 0x01F0);
		set_word(&mut b, 82, 0x346B);
		set_word(&mut b, 83, 0x7400);
		set_word(&mut b, 84, 0x4000);
		set_word(&mut b, 85, 0x3469);
		set_word(&mut b, 86, 0x3400);
		set_word(&mut b, 87, 0x4000);
		set_word(&mut b, 88, 0x407F);
		set_word(&mut b, 93, 0x6001);
		set_word(&mut b, 100, total as u32 & 0xFFFF);
		set_word(&mut b, 101, (total >> 16) as u32 & 0xFFFF);
		set_word(&mut b, 102, (total >> 32) as u32 & 0xFFFF);
		set_word(&mut b, 103, 0);
		set_word(&mut b, 106, 0x4000);
		b
	}

	fn write_prdt(ctx: &mut DevCtx, ctba: u32, prdtl: u32, src: &[u8]) -> u32 {
		let mut written = 0usize;
		let mut i = 0;
		while i < prdtl && written < src.len() {
			let ent = ctba.wrapping_add(0x80 + i * 16);
			let dba = ctx.mem.r32(ent) & 0xFFFF_FFFE;
			let dbc = ctx.mem.r32(ent.wrapping_add(12));
			let len = ((dbc & 0x3F_FFFF) + 1) as usize;
			let n = len.min(src.len() - written);
			ctx.mem.write(dba, &src[written..written + n]);
			written += n;
			i += 1;
		}
		written as u32
	}

	fn total_sectors(&self) -> u64 {
		self.device.as_ref().map(|d| d.size_bytes() / SECTOR as u64).unwrap_or(0)
	}

	fn read_disk_into(&mut self, lba: u64, count: usize, dest: &mut [u8]) {
		let bytes = count * SECTOR;
		let has_cow = !self.cow_overlay.is_empty()
			&& lba.saturating_add(count as u64) > self.cow_min_lba
			&& lba <= self.cow_max_lba;
		if count == 1 && has_cow {
			if let Some(s) = self.cow_overlay.get(&lba) {
				dest[..SECTOR].copy_from_slice(s);
				return;
			}
		}
		self.device.as_mut().unwrap().read_sectors_into(lba, count, &mut dest[..bytes]);
		if has_cow {
			for i in 0..count {
				if let Some(s) = self.cow_overlay.get(&(lba + i as u64)) {
					let off = i * SECTOR;
					dest[off..off + SECTOR].copy_from_slice(s);
				}
			}
		}
	}

	/// Reads `count` sectors from `lba` into the PRDT entries at `ctba`. Sector-aligned
	/// in-RAM entries read directly into guest RAM with zero intermediate allocation or copy;
	/// unaligned or out-of-RAM remainders reuse `self.scratch`.
	fn read_disk_to_prdt(&mut self, ctx: &mut DevCtx, ctba: u32, prdtl: u32, lba: u64, count: usize) -> u32 {
		let total = count * SECTOR;
		let mut written = 0usize;
		let mut i = 0;
		while i < prdtl && written < total {
			let ent = ctba.wrapping_add(0x80 + i * 16);
			let dba = ctx.mem.r32(ent) & 0xFFFF_FFFE;
			let dbc = ctx.mem.r32(ent.wrapping_add(12));
			let len = ((dbc & 0x3F_FFFF) + 1) as usize;
			let n = len.min(total - written);
			if written % SECTOR == 0 && n >= SECTOR && n % SECTOR == 0 {
				let addr = dba as usize;
				if addr.checked_add(n).is_some_and(|end| end <= ctx.mem.ram.len()) {
					let sectors = n / SECTOR;
					self.read_disk_into(lba + (written / SECTOR) as u64, sectors, &mut ctx.mem.ram[addr..addr + n]);
					written += n;
					i += 1;
					continue;
				}
			}
			// Fallback: read the remaining sectors into the reusable scratch buffer and scatter.
			let start_sector = written / SECTOR;
			let rem_sectors = count - start_sector;
			let rem_bytes = rem_sectors * SECTOR;
			if self.scratch.len() < rem_bytes {
				self.scratch.resize(rem_bytes, 0);
			}
			let mut scratch = std::mem::take(&mut self.scratch);
			self.read_disk_into(lba + start_sector as u64, rem_sectors, &mut scratch[..rem_bytes]);
			let mut off = written - start_sector * SECTOR;
			while i < prdtl && off < rem_bytes {
				let ent = ctba.wrapping_add(0x80 + i * 16);
				let dba = ctx.mem.r32(ent) & 0xFFFF_FFFE;
				let dbc = ctx.mem.r32(ent.wrapping_add(12));
				let len = ((dbc & 0x3F_FFFF) + 1) as usize;
				let take = len.min(rem_bytes - off);
				ctx.mem.write(dba, &scratch[off..off + take]);
				off += take;
				written += take;
				i += 1;
			}
			self.scratch = scratch;
			break;
		}
		written as u32
	}

	/// Writes `count` sectors to `lba` from the PRDT entries at `ctba`. Sector-aligned in-RAM
	/// entries write directly from guest RAM; unaligned remainders or short PRDTs reuse
	/// `self.scratch` (zero-padded to `count * SECTOR`).
	fn write_disk_from_prdt(&mut self, ctx: &mut DevCtx, ctba: u32, prdtl: u32, lba: u64, count: usize) -> u32 {
		let total = count * SECTOR;
		let mut copied = 0usize;
		let mut i = 0;
		while i < prdtl && copied < total {
			let ent = ctba.wrapping_add(0x80 + i * 16);
			let dba = ctx.mem.r32(ent) & 0xFFFF_FFFE;
			let dbc = ctx.mem.r32(ent.wrapping_add(12));
			let len = ((dbc & 0x3F_FFFF) + 1) as usize;
			let n = len.min(total - copied);
			if copied % SECTOR == 0 && n >= SECTOR && n % SECTOR == 0 {
				let addr = dba as usize;
				if addr.checked_add(n).is_some_and(|end| end <= ctx.mem.ram.len()) {
					self.write_disk(lba + (copied / SECTOR) as u64, &ctx.mem.ram[addr..addr + n]);
					copied += n;
					i += 1;
					continue;
				}
			}
			let start_sector = copied / SECTOR;
			let rem_bytes = total - start_sector * SECTOR;
			if self.scratch.len() < rem_bytes {
				self.scratch.resize(rem_bytes, 0);
			}
			let mut scratch = std::mem::take(&mut self.scratch);
			scratch[..rem_bytes].fill(0);
			let mut off = copied - start_sector * SECTOR;
			while i < prdtl && off < rem_bytes {
				let ent = ctba.wrapping_add(0x80 + i * 16);
				let dba = ctx.mem.r32(ent) & 0xFFFF_FFFE;
				let dbc = ctx.mem.r32(ent.wrapping_add(12));
				let len = ((dbc & 0x3F_FFFF) + 1) as usize;
				let take = len.min(rem_bytes - off);
				ctx.mem.read(dba, &mut scratch[off..off + take]);
				off += take;
				i += 1;
			}
			self.write_disk(lba + start_sector as u64, &scratch[..rem_bytes]);
			self.scratch = scratch;
			copied = total;
			break;
		}
		if copied < total {
			let rem_bytes = total - copied;
			if self.scratch.len() < rem_bytes {
				self.scratch.resize(rem_bytes, 0);
			}
			let mut scratch = std::mem::take(&mut self.scratch);
			scratch[..rem_bytes].fill(0);
			self.write_disk(lba + (copied / SECTOR) as u64, &scratch[..rem_bytes]);
			self.scratch = scratch;
		}
		total as u32
	}

	fn write_disk(&mut self, lba: u64, data: &[u8]) {
		if !self.use_cow {
			if let Some(dev) = self.device.as_mut() {
				if dev.can_write() {
					dev.write_sectors(lba, data);
					return;
				}
			}
		}
		let count = data.len() / SECTOR;
		for i in 0..count {
			let off = i * SECTOR;
			let cur = lba + i as u64;
			let arr: [u8; SECTOR] = data[off..off + SECTOR].try_into().unwrap();
			self.cow_overlay.insert(cur, arr);
			self.cow_min_lba = self.cow_min_lba.min(cur);
			self.cow_max_lba = self.cow_max_lba.max(cur);
		}
	}

	fn build_log_page(&mut self, page: u8) -> Option<[u8; SECTOR]> {
		let mut buf = [0u8; SECTOR];
		if page == 0x00 {
			buf[0] = 0x01;
			buf[0x10 * 2] = 1;
			return Some(buf);
		}
		if page == 0x10 {
			let e = self.ncq_error.take();
			match e {
				Some(err) => {
					buf[0] = err.tag & 0x1F;
					buf[2] = err.status;
					buf[3] = err.error;
				}
				None => {
					buf[0] = 0x80;
				}
			}
			let sum: u32 = buf[..511].iter().map(|&b| b as u32).sum();
			buf[511] = (0x100u32.wrapping_sub(sum & 0xFF)) as u8;
			return Some(buf);
		}
		None
	}

	fn write_sdb_fis(&self, ctx: &mut DevCtx, status: u8, error: u8, completed: u32) {
		if self.px_fb == 0 || self.px_cmd & PXCMD_FRE == 0 {
			return;
		}
		let base = self.px_fb.wrapping_add(0x58);
		ctx.mem.w8(base, 0xA1);
		ctx.mem.w8(base.wrapping_add(1), 0x40);
		ctx.mem.w8(base.wrapping_add(2), status & 0x77);
		ctx.mem.w8(base.wrapping_add(3), error);
		ctx.mem.w32(base.wrapping_add(4), completed);
	}

	fn process_command_list(&mut self, ctx: &mut DevCtx) {
		if self.device.is_none() || self.px_clb == 0 {
			return;
		}
		let total = self.total_sectors();
		for slot in 0..32u32 {
			let bit = 1u32 << slot;
			if self.px_ci & bit == 0 {
				continue;
			}
			if self.halted {
				break;
			}
			let hdr = self.px_clb.wrapping_add(slot * 32);
			let dw0 = ctx.mem.r32(hdr);
			let prdtl = dw0 >> 16;
			let ctba = ctx.mem.r32(hdr.wrapping_add(8)) & 0xFFFF_FF80;
			let fis_type = ctx.mem.r8(ctba);
			let fis_flags = ctx.mem.r8(ctba.wrapping_add(1));
			if fis_type != 0x27 || fis_flags & 0x80 == 0 {
				self.px_ci &= !bit;
				let srst = fis_type == 0x27 && ctx.mem.r8(ctba.wrapping_add(15)) & 0x04 != 0;
				if srst {
					// AHCI 1.2 10.4.1: hold BSY with no D2H interrupt while SRST is asserted.
					self.px_tfd = 0x80;
					continue;
				}
				self.px_tfd = 0x50;
				self.px_sig = SIG_ATA;
				self.write_d2h(ctx, 0x50, 0, 1, 1, true);
				self.px_is |= PXIS_DHRS;
				continue;
			}
			let f = |o: u32| ctx.mem.r8(ctba.wrapping_add(o)) as u64;
			let cmd = f(2) as u8;
			let feat0 = f(3);
			let (l0, l1, l2, dev_reg, l3, l4, l5, feat1, c0, c1) = (f(4), f(5), f(6), f(7), f(8), f(9), f(10), f(11), f(12), f(13));
			let lba28 = l0 | l1 << 8 | l2 << 16 | (dev_reg & 0x0F) << 24;
			let lba48 = l0 | l1 << 8 | l2 << 16 | l3 << 24 | l4 << 32 | l5 << 40;
			let count28 = if c0 == 0 { 256 } else { c0 as usize };
			let c48 = (c0 | c1 << 8) as usize;
			let count48 = if c48 == 0 { 65536 } else { c48 };
			let in_range = |lba: u64, n: usize| -> bool { lba.saturating_add(n as u64) <= total };

			let mut transferred = 0u32;
			let mut status = 0x50u8;
			let mut error = 0u8;
			let mut d2h_count = 0u32;
			let mut pio = false;
			let mut pio_to_host = true;

			if cmd == 0x60 || cmd == 0x61 {
				let tag = ((c0 >> 3) & 0x1F) as u8;
				let nf = (feat0 | feat1 << 8) as usize;
				let n = if nf == 0 { 65536 } else { nf };
				self.px_ci &= !bit;
				if !in_range(lba48, n) {
					self.ncq_error = Some(NcqError { tag, status: 0x41, error: ATA_ERR_IDNF });
					self.px_tfd = 0x41 | ((ATA_ERR_IDNF as u32) << 8);
					self.write_d2h(ctx, 0x41, ATA_ERR_IDNF, 0, lba48, true);
					self.px_is |= PXIS_TFES;
					self.halted = true;
					break;
				}
				if cmd == 0x60 {
					transferred = self.read_disk_to_prdt(ctx, ctba, prdtl, lba48, n);
				} else {
					transferred = self.write_disk_from_prdt(ctx, ctba, prdtl, lba48, n);
				}
				ctx.mem.w32(hdr.wrapping_add(4), transferred);
				let tag_bit = 1u32 << tag;
				self.px_sact &= !tag_bit;
				self.px_tfd = 0x50;
				self.write_sdb_fis(ctx, 0x50, 0, tag_bit);
				self.px_is |= PXIS_SDBS;
				continue;
			}

			match cmd {
				0xEC => {
					let id = self.identify();
					transferred = Self::write_prdt(ctx, ctba, prdtl, &id);
					pio = true;
				}
				0x20 | 0xC4 | 0xC8 => {
					pio = cmd != 0xC8;
					if !in_range(lba28, count28) {
						status = 0x51;
						error = ATA_ERR_IDNF;
					} else {
						transferred = self.read_disk_to_prdt(ctx, ctba, prdtl, lba28, count28);
					}
				}
				0x24 | 0x29 | 0x25 => {
					pio = cmd != 0x25;
					if !in_range(lba48, count48) {
						status = 0x51;
						error = ATA_ERR_IDNF;
					} else {
						transferred = self.read_disk_to_prdt(ctx, ctba, prdtl, lba48, count48);
					}
				}
				0x30 | 0xC5 | 0xCA => {
					pio = cmd != 0xCA;
					pio_to_host = false;
					if !in_range(lba28, count28) {
						status = 0x51;
						error = ATA_ERR_IDNF;
					} else {
						transferred = self.write_disk_from_prdt(ctx, ctba, prdtl, lba28, count28);
					}
				}
				0x34 | 0x39 | 0x35 => {
					pio = cmd != 0x35;
					pio_to_host = false;
					if !in_range(lba48, count48) {
						status = 0x51;
						error = ATA_ERR_IDNF;
					} else {
						transferred = self.write_disk_from_prdt(ctx, ctba, prdtl, lba48, count48);
					}
				}
				0x2F => {
					if let Some(page) = self.build_log_page(l0 as u8) {
						transferred = Self::write_prdt(ctx, ctba, prdtl, &page);
						pio = true;
					} else {
						status = 0x51;
						error = ATA_ERR_ABRT;
					}
				}
				0xE7 | 0xEA | 0xEF | 0xC6 | 0x91 | 0xE0 | 0xE1 | 0xE5 => d2h_count = 0xFF,
				0x00 => {}
				_ => {
					status = 0x51;
					error = ATA_ERR_ABRT;
				}
			}
			// PRDBC in command header DW1
			ctx.mem.w32(hdr.wrapping_add(4), transferred);
			self.px_ci &= !bit;
			self.px_tfd = status as u32 | (error as u32) << 8;
			if pio && status & 0x01 == 0 {
				self.write_pio_setup(ctx, status, error, transferred, pio_to_host);
				self.write_d2h(ctx, status, error, d2h_count, 0, true);
				self.px_is |= PXIS_PSS | PXIS_DHRS;
			} else {
				self.write_d2h(ctx, status, error, d2h_count, 0, true);
				self.px_is |= PXIS_DHRS;
			}
			if status & 0x01 != 0 {
				self.px_is |= PXIS_TFES;
				self.halted = true;
				break;
			}
		}
		self.update_interrupt(ctx);
	}

	pub fn export(&self) -> Value {
		let mut entries: Vec<(u64, &[u8; SECTOR])> =
			self.cow_overlay.iter().map(|(&lba, data)| (lba, data)).collect();
		entries.sort_by_key(|e| e.0);
		let cow: Vec<Value> = entries
			.into_iter()
			.map(|(lba, data)| {
				json!({
					"lba": lba,
					"data": base64::engine::general_purpose::STANDARD.encode(data),
				})
			})
			.collect();
		let ncq_err = match self.ncq_error {
			Some(e) => json!({ "tag": e.tag, "status": e.status, "error": e.error }),
			None => Value::Null,
		};
		json!({
			"mmioBase": self.mmio_base,
			"ghc": self.ghc,
			"is": self.is,
			"pxClb": self.px_clb,
			"pxClbu": self.px_clbu,
			"pxFb": self.px_fb,
			"pxFbu": self.px_fbu,
			"pxIs": self.px_is,
			"pxIe": self.px_ie,
			"pxCmd": self.px_cmd,
			"pxTfd": self.px_tfd,
			"pxSig": self.px_sig,
			"pxSsts": self.px_ssts,
			"pxSctl": self.px_sctl,
			"pxSerr": self.px_serr,
			"pxSact": self.px_sact,
			"pxCi": self.px_ci,
			"cowSectors": cow,
			"ncqError": ncq_err,
		})
	}

	/// importState: a null state resets; missing fields take the reset defaults.
	pub fn import(&mut self, v: &Value) {
		if !v.is_object() {
			self.reset();
			return;
		}
		let has = self.device.is_some();
		let g = |k: &str, d: u32| -> u32 { v[k].as_f64().map(|x| x as i64 as u32).unwrap_or(d) };
		if v["mmioBase"].is_number() {
			let target = g("mmioBase", 0) & !0xFFF;
			if target >= 0x10_0000 {
				self.relocate_mmio(target);
			}
		}
		self.ghc = (g("ghc", GHC_AE) & (GHC_AE | GHC_IE)) | GHC_AE;
		self.is = g("is", 0);
		self.px_clb = g("pxClb", 0) & 0xFFFF_FC00;
		self.px_clbu = g("pxClbu", 0);
		self.px_fb = g("pxFb", 0) & 0xFFFF_FF00;
		self.px_fbu = g("pxFbu", 0);
		self.px_is = g("pxIs", 0);
		self.px_ie = g("pxIe", 0);
		self.px_cmd = g("pxCmd", 6);
		self.px_tfd = g("pxTfd", if has { 0x50 } else { 0x7F });
		self.px_sig = g("pxSig", if has { SIG_ATA } else { 0xFFFF_FFFF });
		self.px_ssts = g("pxSsts", if has { SSTS_PRESENT_ACTIVE } else { 0 });
		self.px_sctl = g("pxSctl", 0);
		self.px_serr = g("pxSerr", 0);
		self.px_sact = g("pxSact", 0);
		self.px_ci = g("pxCi", 0);
		self.cow_overlay.clear();
		self.cow_min_lba = u64::MAX;
		self.cow_max_lba = 0;
		if let Some(arr) = v["cowSectors"].as_array() {
			for e in arr {
				let lba = e["lba"].as_u64().unwrap_or(0);
				let bytes = crate::snapshot::b64(&e["data"]);
				let arr: [u8; SECTOR] = if let Ok(exact) = bytes.as_slice().try_into() {
					exact
				} else {
					let mut buf = [0u8; SECTOR];
					let n = bytes.len().min(SECTOR);
					buf[..n].copy_from_slice(&bytes[..n]);
					buf
				};
				self.cow_overlay.insert(lba, arr);
				self.cow_min_lba = self.cow_min_lba.min(lba);
				self.cow_max_lba = self.cow_max_lba.max(lba);
			}
		}
		self.ncq_error = if v["ncqError"].is_object() {
			Some(NcqError {
				tag: v["ncqError"]["tag"].as_u64().unwrap_or(0) as u8,
				status: v["ncqError"]["status"].as_u64().unwrap_or(0) as u8,
				error: v["ncqError"]["error"].as_u64().unwrap_or(0) as u8,
			})
		} else {
			None
		};
	}

	/// Imports AHCI state while loading streamed `cowSectors` directly without JSON/base64 round-trips.
	pub fn import_with_preloaded(&mut self, v: &Value, pre_cow: Option<&[crate::snapshot::ParsedSector]>) {
		if let Some(sectors) = pre_cow {
			self.import(&serde_json::json!({
				"ghc": v["ghc"],
				"is": v["is"],
				"pi": v["pi"],
				"pxClb": v["pxClb"],
				"pxClbu": v["pxClbu"],
				"pxFb": v["pxFb"],
				"pxFbu": v["pxFbu"],
				"pxIs": v["pxIs"],
				"pxIe": v["pxIe"],
				"pxCmd": v["pxCmd"],
				"pxTfd": v["pxTfd"],
				"pxSig": v["pxSig"],
				"pxSsts": v["pxSsts"],
				"pxSctl": v["pxSctl"],
				"pxSerr": v["pxSerr"],
				"pxSact": v["pxSact"],
				"pxCi": v["pxCi"],
				"ncqError": v["ncqError"],
			}));
			self.cow_overlay.clear();
			self.cow_overlay.reserve(sectors.len());
			self.cow_min_lba = u64::MAX;
			self.cow_max_lba = 0;
			for s in sectors {
				let slice = s.data.as_slice();
				let buf: [u8; SECTOR] = if let Ok(exact) = slice.try_into() {
					exact
				} else {
					let mut tmp = [0u8; SECTOR];
					let n = slice.len().min(SECTOR);
					tmp[..n].copy_from_slice(&slice[..n]);
					tmp
				};
				self.cow_overlay.insert(s.lba, buf);
				self.cow_min_lba = self.cow_min_lba.min(s.lba);
				self.cow_max_lba = self.cow_max_lba.max(s.lba);
			}
		} else {
			self.import(v);
		}
	}
}

impl Device for AhciController {
	fn name(&self) -> &'static str {
		"ahci"
	}

	fn mmio(&self) -> Vec<(u64, u64)> {
		vec![(self.mmio_base as u64, MMIO_SIZE as u64)]
	}

	fn read(&mut self, _ctx: &mut DevCtx, _region: usize, offset: u64, size: u8) -> Option<u32> {
		let off = offset as u32;
		Some(match size {
			1 => (self.read32(off & !3) >> ((off & 3) * 8)) & 0xFF,
			2 => (self.read32(off & !3) >> ((off & 2) * 8)) & 0xFFFF,
			_ => self.read32(off),
		})
	}

	fn write(&mut self, ctx: &mut DevCtx, _region: usize, offset: u64, size: u8, value: u32) -> bool {
		let off = offset as u32;
		match size {
			// sub-dword writes merge into the current register value, write-1-to-clear
			// registers included, exactly like the TS handler
			1 => {
				let a = off & !3;
				let sh = (off & 3) * 8;
				let next = (self.read32(a) & !(0xFF << sh)) | ((value & 0xFF) << sh);
				self.write32(ctx, a, next);
			}
			2 => {
				let a = off & !3;
				let sh = (off & 2) * 8;
				let next = (self.read32(a) & !(0xFFFF << sh)) | ((value & 0xFFFF) << sh);
				self.write32(ctx, a, next);
			}
			_ => self.write32(ctx, off, value),
		}
		true
	}

	fn export_state(&self) -> Value {
		self.export()
	}

	fn import_state(&mut self, v: &Value) {
		self.import(v);
	}

	fn take_remap(&mut self) -> bool {
		std::mem::take(&mut self.remapped)
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::device::{IrqSink, PhysMem};
	use crate::ide::MemoryBlockDevice;

	fn setup_cmd(ram: &mut [u8], clb: u32, slot: u32, ctba: u32, prdtl: u16, fis: &[u8], dba: u32, dbc_bytes: u32) {
		let hdr = (clb + slot * 32) as usize;
		ram[hdr..hdr + 4].copy_from_slice(&(((prdtl as u32) << 16) | 5).to_le_bytes());
		ram[hdr + 8..hdr + 12].copy_from_slice(&ctba.to_le_bytes());
		ram[ctba as usize..ctba as usize + fis.len()].copy_from_slice(fis);
		if prdtl > 0 {
			let ent = (ctba + 0x80) as usize;
			ram[ent..ent + 4].copy_from_slice(&dba.to_le_bytes());
			ram[ent + 12..ent + 16].copy_from_slice(&(dbc_bytes - 1).to_le_bytes());
		}
	}

	#[test]
	fn ncq_read_write_cow_and_read_log_ext_10h() {
		let mut img = vec![0u8; 64 * SECTOR];
		for i in 0..SECTOR {
			img[10 * SECTOR + i] = (i & 0xFF) as u8;
		}
		let mut ahci = AhciController::default();
		// Read-only disk activates COW overlay
		ahci.attach_drive(Some(Box::new(MemoryBlockDevice::new(img, true))));
		assert_eq!(ahci.read32(0x00), AHCI_CAP);
		assert_ne!(ahci.read32(0x00) & (1 << 30), 0); // SNCQ bit set

		let mut ram = vec![0u8; 0x20000];
		let mut irq = IrqSink::default();
		let clb = 0x1000u32;
		let fb = 0x2000u32;
		let ctba = 0x3000u32;
		let buf = 0x4000u32;

		// Write pattern to guest RAM buf for NCQ WRITE FPDMA QUEUED (0x61) at LBA 10, tag 5
		for i in 0..SECTOR {
			ram[buf as usize + i] = 0xA5 ^ (i as u8);
		}
		let mut fis_w = [0u8; 20];
		fis_w[0] = 0x27;
		fis_w[1] = 0x80;
		fis_w[2] = 0x61; // WRITE FPDMA QUEUED
		fis_w[3] = 1; // 1 sector in features
		fis_w[4] = 10; // LBA 10
		fis_w[12] = 5 << 3; // tag 5
		setup_cmd(&mut ram, clb, 5, ctba, 1, &fis_w, buf, SECTOR as u32);

		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			ahci.write32(&mut ctx, 0x04, GHC_AE | GHC_IE);
			ahci.write32(&mut ctx, 0x100, clb);
			ahci.write32(&mut ctx, 0x108, fb);
			ahci.write32(&mut ctx, 0x114, PXIS_DHRS | PXIS_SDBS | PXIS_TFES);
			ahci.write32(&mut ctx, 0x118, PXCMD_FRE | PXCMD_ST);
			ahci.write32(&mut ctx, 0x134, 1 << 5); // PxSACT
			ahci.write32(&mut ctx, 0x138, 1 << 5); // PxCI
		}
		assert_eq!(ahci.read32(0x134), 0); // tag 5 cleared in PxSACT
		assert_ne!(ahci.read32(0x110) & PXIS_SDBS, 0);
		assert_eq!(ram[(fb + 0x58) as usize], 0xA1); // SDB FIS

		// Read back LBA 10 via NCQ READ FPDMA QUEUED (0x60) -> must come from COW overlay
		let read_buf = 0x5000u32;
		let mut fis_r = [0u8; 20];
		fis_r[0] = 0x27;
		fis_r[1] = 0x80;
		fis_r[2] = 0x60; // READ FPDMA QUEUED
		fis_r[3] = 1;
		fis_r[4] = 10;
		fis_r[12] = 3 << 3; // tag 3
		setup_cmd(&mut ram, clb, 3, ctba, 1, &fis_r, read_buf, SECTOR as u32);
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			ahci.write32(&mut ctx, 0x134, 1 << 3);
			ahci.write32(&mut ctx, 0x138, 1 << 3);
		}
		assert_eq!(&ram[read_buf as usize..read_buf as usize + SECTOR], &ram[buf as usize..buf as usize + SECTOR]);

		// Out-of-range NCQ triggers TFES + ncqError, readable via READ LOG EXT page 10h
		let mut fis_bad = [0u8; 20];
		fis_bad[0] = 0x27;
		fis_bad[1] = 0x80;
		fis_bad[2] = 0x60;
		fis_bad[3] = 1;
		fis_bad[4] = 200; // out of range (> 64 sectors)
		fis_bad[12] = 7 << 3; // tag 7
		setup_cmd(&mut ram, clb, 7, ctba, 1, &fis_bad, read_buf, SECTOR as u32);
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			ahci.write32(&mut ctx, 0x134, 1 << 7);
			ahci.write32(&mut ctx, 0x138, 1 << 7);
		}
		assert_ne!(ahci.read32(0x110) & PXIS_TFES, 0);

		// Acknowledge TFES and read log page 10h
		let log_buf = 0x6000u32;
		let mut fis_log = [0u8; 20];
		fis_log[0] = 0x27;
		fis_log[1] = 0x80;
		fis_log[2] = 0x2F; // READ LOG EXT
		fis_log[4] = 0x10; // page 10h
		fis_log[12] = 1;
		setup_cmd(&mut ram, clb, 0, ctba, 1, &fis_log, log_buf, SECTOR as u32);
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			ahci.write32(&mut ctx, 0x110, PXIS_TFES);
			ahci.write32(&mut ctx, 0x138, 1 << 0);
		}
		assert_eq!(ram[log_buf as usize], 7); // tag 7
		assert_eq!(ram[log_buf as usize + 2], 0x41);
		assert_eq!(ram[log_buf as usize + 3], ATA_ERR_IDNF);
		let checksum: u32 = ram[log_buf as usize..log_buf as usize + SECTOR].iter().map(|&b| b as u32).sum();
		assert_eq!(checksum & 0xFF, 0);

		// Export/import preserves COW overlay
		let state = ahci.export();
		assert_eq!(state["cowSectors"].as_array().unwrap().len(), 1);
		let mut ahci2 = AhciController::default();
		ahci2.import(&state);
		assert_eq!(ahci2.export()["cowSectors"], state["cowSectors"]);
	}

	#[test]
	fn ghc_hr_lowers_irq_and_comreset_gates_d2h_on_fre() {
		let img = vec![0u8; 8 * SECTOR];
		let mut ahci = AhciController::default();
		ahci.attach_drive(Some(Box::new(MemoryBlockDevice::new(img, true))));
		let mut ram = vec![0u8; 0x8000];
		let mut irq = IrqSink::default();
		let clb = 0x1000u32;
		let fb = 0x2000u32;
		let ctba = 0x3000u32;
		let buf = 0x4000u32;
		let mut fis = [0u8; 20];
		fis[0] = 0x27;
		fis[1] = 0x80;
		fis[2] = 0xEC; // IDENTIFY
		setup_cmd(&mut ram, clb, 0, ctba, 1, &fis, buf, SECTOR as u32);
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			ahci.write32(&mut ctx, 0x04, GHC_AE | GHC_IE);
			ahci.write32(&mut ctx, 0x100, clb);
			ahci.write32(&mut ctx, 0x108, fb);
			ahci.write32(&mut ctx, 0x114, PXIS_DHRS);
			ahci.write32(&mut ctx, 0x118, PXCMD_FRE | PXCMD_ST);
			ahci.write32(&mut ctx, 0x138, 1);
			assert!(ahci.irq_asserted);
			// GHC.HR must lower IrqSource::Ahci before clearing irq_asserted.
			ahci.write32(&mut ctx, 0x04, GHC_HR);
			assert!(!ahci.irq_asserted);
			// COMRESET with FRE=0 must not overwrite PxFB.
			ctx.mem.ram[(fb + 0x40) as usize] = 0xAA;
			ahci.write32(&mut ctx, 0x108, fb);
			ahci.write32(&mut ctx, 0x12C, 1);
			ahci.write32(&mut ctx, 0x12C, 0);
			assert_eq!(ctx.mem.ram[(fb + 0x40) as usize], 0xAA);
			// COMRESET with FRE=1 posts the D2H Register FIS.
			ahci.write32(&mut ctx, 0x118, PXCMD_FRE);
			ahci.write32(&mut ctx, 0x12C, 1);
			ahci.write32(&mut ctx, 0x12C, 0);
			assert_eq!(ctx.mem.ram[(fb + 0x40) as usize], 0x34);
		}
	}
}
