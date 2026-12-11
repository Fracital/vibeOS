//! The AHCI 1.2 SATA host controller of src/dos/ahci.ts (Intel ICH9 8086:2922, BAR5 MMIO,
//! 4 KiB): one port with a disk, 32 command slots processed synchronously when PxCI is
//! written with PxCMD.ST set, PRDT scatter/gather through guest RAM, IRQ 11 by default.

use serde_json::{Value, json};

use crate::device::{DevCtx, Device};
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
	remapped: bool,
}

impl Default for AhciController {
	fn default() -> Self {
		Self::new(DEFAULT_MMIO_BASE, DEFAULT_IRQ)
	}
}

/// writeIdentifyString: ASCII pairs byte-swapped into words, space padded, 7-bit.
fn identify_string(buf: &mut [u8], word: usize, words: usize, text: &str) {
	let t: Vec<u16> = text.encode_utf16().collect();
	let c = |i: usize| -> u8 { t.get(i).map(|x| (*x & 0x7F) as u8).unwrap_or(0x20) };
	let mut i = 0;
	while i < words * 2 {
		let off = word * 2 + i;
		buf[off] = c(i + 1);
		buf[off + 1] = c(i);
		i += 2;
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
			remapped: false,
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
	}

	fn update_interrupt(&mut self, ctx: &mut DevCtx) {
		if self.px_is & self.px_ie != 0 {
			self.is |= 1;
		} else {
			self.is &= !1;
		}
		if self.ghc & GHC_IE != 0 && self.is & 1 != 0 {
			ctx.irq.raise(self.irq);
		}
	}

	pub fn read32(&self, offset: u32) -> u32 {
		match offset & 0xFFC {
			// CAP: one port, 32 slots, PMD, SAM, Gen1, SCLO, no NCQ
			0x00 => 0x0114_9F00,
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
					self.reset();
					return;
				}
				self.ghc = (v & (GHC_AE | GHC_IE)) | GHC_AE;
				self.update_interrupt(ctx);
			}
			0x08 => self.is &= !v,
			0x100 => self.px_clb = v & 0xFFFF_FC00,
			0x104 => self.px_clbu = v,
			0x108 => self.px_fb = v & 0xFFFF_FF00,
			0x10C => self.px_fbu = v,
			0x110 => {
				self.px_is &= !v;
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
				let w = v & !(PXCMD_CLO | PXCMD_FR | PXCMD_CR);
				let fr = if w & PXCMD_FRE != 0 { PXCMD_FR } else { 0 };
				let cr = if w & PXCMD_ST != 0 { PXCMD_CR } else { 0 };
				self.px_cmd = w | fr | cr;
			}
			0x12C => {
				self.px_sctl = v;
				let det = v & 0x0F;
				if det == 1 {
					// COMRESET asserted
					self.px_ssts = 0;
				} else if det == 0 && self.device.is_some() {
					// COMRESET released (the TS also checks prev_det == 1, which only matters with
					// no device, where nothing happens anyway): the device signs on again
					self.px_ssts = SSTS_PRESENT_ACTIVE;
					self.px_sig = SIG_ATA;
					self.px_tfd = 0x50;
					self.write_d2h(ctx, 0x50, 0, 1, 0, false);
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
		if self.px_fb == 0 {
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
		f[12] = count as u8;
		f[13] = (count >> 8) as u8;
		for (i, b) in f.iter().enumerate() {
			ctx.mem.w8(base.wrapping_add(i as u32), *b);
		}
	}

	fn write_pio_setup(&self, ctx: &mut DevCtx, status: u8, error: u8, count: u32) {
		if self.px_fb == 0 {
			return;
		}
		let base = self.px_fb.wrapping_add(0x20);
		let mut f = [0u8; 20];
		f[0] = 0x5F;
		f[1] = 0x60;
		f[2] = status;
		f[3] = error;
		f[15] = status;
		f[16] = count as u8;
		f[17] = (count >> 8) as u8;
		for (i, b) in f.iter().enumerate() {
			ctx.mem.w8(base.wrapping_add(i as u32), *b);
		}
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
		set_word(&mut b, 76, 0x0002);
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
			let dba = ctx.mem.r32(ent);
			let dbc = ctx.mem.r32(ent.wrapping_add(12));
			let len = ((dbc & 0x3F_FFFF) + 1) as usize;
			let n = len.min(src.len() - written);
			for j in 0..n {
				ctx.mem.w8(dba.wrapping_add(j as u32), src[written + j]);
			}
			written += n;
			i += 1;
		}
		written as u32
	}

	fn read_prdt(ctx: &mut DevCtx, ctba: u32, prdtl: u32, total: usize) -> Vec<u8> {
		let mut out = vec![0u8; total];
		let mut copied = 0usize;
		let mut i = 0;
		while i < prdtl && copied < total {
			let ent = ctba.wrapping_add(0x80 + i * 16);
			let dba = ctx.mem.r32(ent);
			let dbc = ctx.mem.r32(ent.wrapping_add(12));
			let len = ((dbc & 0x3F_FFFF) + 1) as usize;
			let n = len.min(total - copied);
			for j in 0..n {
				out[copied + j] = ctx.mem.r8(dba.wrapping_add(j as u32));
			}
			copied += n;
			i += 1;
		}
		out
	}

	fn process_command_list(&mut self, ctx: &mut DevCtx) {
		if self.device.is_none() || self.px_clb == 0 {
			return;
		}
		for slot in 0..32u32 {
			let bit = 1u32 << slot;
			if self.px_ci & bit == 0 {
				continue;
			}
			let hdr = self.px_clb.wrapping_add(slot * 32);
			let dw0 = ctx.mem.r32(hdr);
			let prdtl = dw0 >> 16;
			let ctba = ctx.mem.r32(hdr.wrapping_add(8)) & 0xFFFF_FF80;
			let fis_type = ctx.mem.r8(ctba);
			let fis_flags = ctx.mem.r8(ctba.wrapping_add(1));
			if fis_type != 0x27 || fis_flags & 0x80 == 0 {
				// not an H2D command FIS (an SRST control FIS, for one): complete it as a no-op
				self.px_ci &= !bit;
				self.px_tfd = 0x50;
				self.write_d2h(ctx, 0x50, 0, 1, 0, true);
				self.px_is |= PXIS_DHRS;
				continue;
			}
			let f = |o: u32| ctx.mem.r8(ctba.wrapping_add(o)) as u64;
			let cmd = f(2) as u8;
			let (l0, l1, l2, dev, l3, l4, l5, c0, c1) = (f(4), f(5), f(6), f(7), f(8), f(9), f(10), f(12), f(13));
			let lba28 = l0 | l1 << 8 | l2 << 16 | (dev & 0x0F) << 24;
			let lba48 = l0 | l1 << 8 | l2 << 16 | l3 << 24 | l4 << 32 | l5 << 40;
			let count28 = if c0 == 0 { 256 } else { c0 as usize };
			let c48 = (c0 | c1 << 8) as usize;
			let count48 = if c48 == 0 { 65536 } else { c48 };

			let mut transferred = 0u32;
			let mut status = 0x50u8;
			let mut error = 0u8;
			let mut d2h_count = 0u32;
			let mut pio = false;
			let dev = self.device.as_mut().unwrap();
			match cmd {
				0xEC => {
					let id = self.identify();
					transferred = Self::write_prdt(ctx, ctba, prdtl, &id);
					pio = true;
				}
				0x20 | 0xC4 | 0xC8 => {
					let data = dev.read_sectors(lba28, count28);
					transferred = Self::write_prdt(ctx, ctba, prdtl, &data);
					pio = cmd != 0xC8;
				}
				0x24 | 0x29 | 0x25 => {
					let data = dev.read_sectors(lba48, count48);
					transferred = Self::write_prdt(ctx, ctba, prdtl, &data);
					pio = cmd != 0x25;
				}
				0x30 | 0xC5 | 0xCA => {
					let total = count28 * SECTOR;
					let data = Self::read_prdt(ctx, ctba, prdtl, total);
					if dev.can_write() {
						dev.write_sectors(lba28, &data);
					}
					transferred = total as u32;
					pio = cmd != 0xCA;
				}
				0x34 | 0x39 | 0x35 => {
					let total = count48 * SECTOR;
					let data = Self::read_prdt(ctx, ctba, prdtl, total);
					if dev.can_write() {
						dev.write_sectors(lba48, &data);
					}
					transferred = total as u32;
					pio = cmd != 0x35;
				}
				0xE7 | 0xEA | 0xEF | 0xC6 | 0x91 | 0xE0 | 0xE1 | 0xE5 => d2h_count = 0xFF,
				0x00 => {}
				_ => {
					status = 0x51;
					error = 0x04;
				}
			}
			// PRDBC in command header DW1
			ctx.mem.w32(hdr.wrapping_add(4), transferred);
			self.px_ci &= !bit;
			self.px_tfd = status as u32 | (error as u32) << 8;
			if pio {
				self.write_pio_setup(ctx, status, error, transferred);
				self.write_d2h(ctx, status, error, d2h_count, 0, true);
				self.px_is |= PXIS_PSS | PXIS_DHRS;
			} else {
				self.write_d2h(ctx, status, error, d2h_count, 0, true);
				self.px_is |= PXIS_DHRS;
			}
		}
		self.update_interrupt(ctx);
	}

	pub fn export(&self) -> Value {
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
