//! Minimal DEC 21041 (DC21x4 / Tulip, PCI 1011:0014 rev 21 at 00:09.0, BAR0 128-byte I/O at
//! 0xC800, IRQ 11) Ethernet controller for unmodified Windows CE 5.00 (`dc21x4.dll`).
//!
//! Covers the CSR register file (CSR0..CSR15), 93C46 Serial ROM bit-bang on CSR9, 21041 SIA
//! link-up reporting on CSR12, and 4-dword Tulip TX/RX DMA descriptor rings wired into
//! `Machine::poll_net_tx` / `Machine::push_net_rx` (and therefore the existing Wisp DHCP loop).

use serde_json::{Value, json};

use crate::device::{DevCtx, Device, IrqSink, IrqSource};
use crate::snapshot::{flag, num};

pub const VENDOR_ID: u16 = 0x1011;
pub const DEVICE_ID: u16 = 0x0014;
pub const REVISION_ID: u8 = 0x21;
pub const SUBSYSTEM_VENDOR_ID: u16 = 0x1011;
pub const SUBSYSTEM_ID: u16 = 0x0014;
pub const PCI_SLOT: u8 = 9;
pub const DEFAULT_IO_BASE: u16 = 0xC800;
pub const IO_SIZE: u16 = 0x80;
pub const DEFAULT_IRQ: u8 = 11;
pub const SROM_BYTES: usize = 128;

const CSR0_SWR: u32 = 1 << 0;

const CSR5_TI: u32 = 1 << 0;
const CSR5_TU: u32 = 1 << 2;
const CSR5_RI: u32 = 1 << 6;
const CSR5_RU: u32 = 1 << 7;
const CSR5_AIS: u32 = 1 << 15;
const CSR5_NIS: u32 = 1 << 16;
const CSR5_W1C_MASK: u32 = 0x0001_FFFF;
const CSR5_NORMAL_MASK: u32 = 0x0000_4045;
const CSR5_ABNORMAL_MASK: u32 = 0x0000_3FBA;
const CSR5_RS_SHIFT: u32 = 17;
const CSR5_TS_SHIFT: u32 = 20;

const CSR6_SR: u32 = 1 << 1;
const CSR6_ST: u32 = 1 << 13;

// CSR9 bit assignments observed in WinCE 5.00 dc21x4.dll (0x2800 / 0x2801 / 0x2803 / 0x0800 / 0x4000).
const SR_CS: u32 = 0x0001;
const SR_SK: u32 = 0x0002;
const SR_DI: u32 = 0x0004;
const SR_DO: u32 = 0x0008;
const SR_SEL: u32 = 0x0800;

const DESC_OWN: u32 = 0x8000_0000;
const TDES1_LEN_MASK: u32 = 0x0000_07FF;
const TDES1_TCH: u32 = 1 << 24;
const TDES1_TER: u32 = 1 << 25;
const TDES1_SET: u32 = 1 << 27;
const TDES1_FS: u32 = 1 << 29;
const TDES1_LS: u32 = 1 << 30;
const TDES1_IC: u32 = 1 << 31;

const RDES0_LS: u32 = 1 << 8;
const RDES0_FS: u32 = 1 << 9;
const RDES1_RCH: u32 = 1 << 24;
const RDES1_RER: u32 = 1 << 25;

const MIN_FRAME: usize = 60;
const MAX_FRAME: usize = 1522;
const MAX_TX_DESC_WALK: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SromState {
	Idle,
	Cmd,
	DataOut,
}

pub struct Dc21x4 {
	pub mac: [u8; 6],
	pub srom: [u8; SROM_BYTES],
	pub io_base: u16,
	pub irq: u8,
	pub csr: [u32; 16],
	pub rx_cur: u32,
	pub tx_cur: u32,
	irq_asserted: bool,
	missed_frames: u32,
	tx_accum: Vec<u8>,

	srom_cs: bool,
	srom_sk: bool,
	srom_state: SromState,
	srom_shift: u32,
	srom_bits: u32,
	srom_out: u16,
	srom_do: bool,

	/// Frames transmitted by the guest, oldest first.
	pub tx_frames: Vec<Vec<u8>>,
	/// Count of low-to-high RX interrupt assertions.
	pub rx_irq_wakes: u32,
}

impl Default for Dc21x4 {
	fn default() -> Self {
		Self::new([0x52, 0x54, 0x00, 0x12, 0x34, 0x56], DEFAULT_IO_BASE, DEFAULT_IRQ)
	}
}

impl Dc21x4 {
	pub fn new(mac: [u8; 6], io_base: u16, irq: u8) -> Self {
		let mut dev = Self {
			mac,
			srom: [0; SROM_BYTES],
			io_base: io_base & 0xFF80,
			irq,
			csr: [0; 16],
			rx_cur: 0,
			tx_cur: 0,
			irq_asserted: false,
			missed_frames: 0,
			tx_accum: Vec::new(),
			srom_cs: false,
			srom_sk: false,
			srom_state: SromState::Idle,
			srom_shift: 0,
			srom_bits: 0,
			srom_out: 0,
			srom_do: false,
			tx_frames: Vec::new(),
			rx_irq_wakes: 0,
		};
		dev.build_srom();
		dev.reset();
		dev
	}

	/// Builds a minimal DEC 21041 Tulip SROM v1 image with MAC at offset 0x14..0x1A and
	/// trailing CRC-16/CRC-32 low-word checksum expected by Tulip miniports.
	fn build_srom(&mut self) {
		self.srom.fill(0);
		// Legacy 21040/21041 header fields.
		self.srom[0x00..0x02].copy_from_slice(&SUBSYSTEM_VENDOR_ID.to_le_bytes());
		self.srom[0x02..0x04].copy_from_slice(&SUBSYSTEM_ID.to_le_bytes());
		// SROM format version 1, single controller.
		self.srom[0x12] = 1;
		self.srom[0x13] = 1;
		// Ethernet MAC address at standard Tulip offset 0x14..0x1A.
		self.srom[0x14..0x1A].copy_from_slice(&self.mac);
		// Device number (slot 9) and info leaf offset.
		self.srom[0x1A] = PCI_SLOT;
		self.srom[0x1B] = 0x1E;
		// Single 21041 media info leaf: 10BASE-T (media code 0x00, auto-sense default).
		self.srom[0x1E] = 0x00;
		self.srom[0x1F] = 0x00;
		// Standard Tulip SROM CRC: inverted low 16 bits of Ethernet CRC-32 over bytes 0..126.
		let mut crc = 0xFFFF_FFFFu32;
		for &b in &self.srom[..SROM_BYTES - 2] {
			crc ^= b as u32;
			for _ in 0..8 {
				crc = if crc & 1 != 0 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
			}
		}
		let sum = (!crc) as u16;
		self.srom[SROM_BYTES - 2..SROM_BYTES].copy_from_slice(&sum.to_le_bytes());
	}

	pub fn reset(&mut self) {
		self.csr = [0; 16];
		self.csr[0] = 0xFE00_0000;
		self.rx_cur = 0;
		self.tx_cur = 0;
		self.irq_asserted = false;
		self.missed_frames = 0;
		self.tx_accum.clear();
		self.srom_cs = false;
		self.srom_sk = false;
		self.srom_state = SromState::Idle;
		self.srom_shift = 0;
		self.srom_bits = 0;
		self.srom_out = 0;
		self.srom_do = false;
	}

	pub fn relocate_io_base(&mut self, new_base: u16) {
		let aligned = new_base & 0xFF80;
		if aligned < 0x100 {
			return;
		}
		self.io_base = aligned;
	}

	fn srom_word(&self, addr: usize) -> u16 {
		let off = (addr & 0x3F) * 2;
		u16::from_le_bytes([self.srom[off], self.srom[off + 1]])
	}

	fn effective_csr5(&self) -> u32 {
		let mut st = self.csr[5] & CSR5_W1C_MASK & !(CSR5_NIS | CSR5_AIS);
		let active = st & self.csr[7];
		if active & CSR5_NORMAL_MASK != 0 {
			st |= CSR5_NIS;
		}
		if active & CSR5_ABNORMAL_MASK != 0 {
			st |= CSR5_AIS;
		}
		let rs = if self.csr[6] & CSR6_SR != 0 && self.csr[3] != 0 { 3u32 } else { 0u32 };
		let ts = if self.csr[6] & CSR6_ST != 0 && self.csr[4] != 0 { 3u32 } else { 0u32 };
		st | (rs << CSR5_RS_SHIFT) | (ts << CSR5_TS_SHIFT)
	}

	fn update_irq(&mut self, irq: &mut IrqSink) {
		let st = self.effective_csr5();
		let want = (st & self.csr[7] & CSR5_W1C_MASK) != 0;
		if want && !self.irq_asserted {
			self.irq_asserted = true;
			irq.raise_from(IrqSource::Dc21x4, self.irq);
		} else if !want && self.irq_asserted {
			self.irq_asserted = false;
			irq.lower_from(IrqSource::Dc21x4, self.irq);
		}
	}

	fn write_csr9(&mut self, val: u32) {
		self.csr[9] = val & !SR_DO;
		if val & SR_SEL == 0 {
			self.srom_cs = false;
			self.srom_sk = false;
			self.srom_state = SromState::Idle;
			self.srom_do = false;
			return;
		}
		let cs = (val & SR_CS) != 0;
		let sk = (val & SR_SK) != 0;
		let di = (val & SR_DI) != 0;
		if !cs {
			self.srom_cs = false;
			self.srom_sk = sk;
			self.srom_state = SromState::Idle;
			self.srom_shift = 0;
			self.srom_bits = 0;
			self.srom_do = false;
			return;
		}
		let rising = cs && self.srom_cs && sk && !self.srom_sk;
		self.srom_cs = cs;
		self.srom_sk = sk;
		if !rising {
			return;
		}
		match self.srom_state {
			SromState::Idle => {
				// Start bit '1' begins a 93C46 command (2-bit opcode + 6-bit word address).
				if di {
					self.srom_state = SromState::Cmd;
					self.srom_shift = 0;
					self.srom_bits = 0;
					self.srom_do = false;
				}
			}
			SromState::Cmd => {
				self.srom_shift = (self.srom_shift << 1) | (di as u32);
				self.srom_bits += 1;
				if self.srom_bits == 8 {
					let op = (self.srom_shift >> 6) & 0x03;
					let addr = (self.srom_shift & 0x3F) as usize;
					if op == 0b10 {
						self.srom_out = self.srom_word(addr);
						self.srom_bits = 0;
						self.srom_state = SromState::DataOut;
						// Dummy 0 bit precedes MSB of the 16-bit word on 93C46.
						self.srom_do = false;
					} else {
						self.srom_state = SromState::Idle;
						self.srom_do = false;
					}
				}
			}
			SromState::DataOut => {
				if self.srom_bits < 16 {
					self.srom_do = (self.srom_out & 0x8000) != 0;
					self.srom_out <<= 1;
					self.srom_bits += 1;
				} else {
					self.srom_do = false;
					self.srom_state = SromState::Idle;
				}
			}
		}
	}

	fn process_tx(&mut self, ctx: &mut DevCtx) {
		if self.csr[6] & CSR6_ST == 0 || self.tx_cur == 0 {
			return;
		}
		let mut raised_tu = true;
		for _ in 0..MAX_TX_DESC_WALK {
			let desc_pa = self.tx_cur;
			let tdes0 = ctx.mem.r32(desc_pa);
			if tdes0 & DESC_OWN == 0 {
				if raised_tu {
					self.csr[5] |= CSR5_TU;
				}
				break;
			}
			raised_tu = false;
			let tdes1 = ctx.mem.r32(desc_pa.wrapping_add(4));
			let tdes2 = ctx.mem.r32(desc_pa.wrapping_add(8));
			let tdes3 = ctx.mem.r32(desc_pa.wrapping_add(12));
			let chained = (tdes1 & TDES1_TCH) != 0;
			let end_of_ring = (tdes1 & TDES1_TER) != 0;

			if tdes1 & TDES1_SET != 0 {
				// Setup frame configures hardware address filter; accept immediately so DHCP proceeds.
				ctx.mem.w32(desc_pa, 0);
				if tdes1 & TDES1_IC != 0 {
					self.csr[5] |= CSR5_TI;
				}
			} else {
				if tdes1 & TDES1_FS != 0 {
					self.tx_accum.clear();
				}
				let len1 = (tdes1 & TDES1_LEN_MASK) as usize;
				if len1 > 0 && tdes2 != 0 && self.tx_accum.len() < MAX_FRAME {
					let take = len1.min(MAX_FRAME - self.tx_accum.len());
					let start = self.tx_accum.len();
					self.tx_accum.resize(start + take, 0);
					ctx.mem.read(tdes2, &mut self.tx_accum[start..start + take]);
				}
				if !chained {
					let len2 = ((tdes1 >> 11) & TDES1_LEN_MASK) as usize;
					if len2 > 0 && tdes3 != 0 && self.tx_accum.len() < MAX_FRAME {
						let take = len2.min(MAX_FRAME - self.tx_accum.len());
						let start = self.tx_accum.len();
						self.tx_accum.resize(start + take, 0);
						ctx.mem.read(tdes3, &mut self.tx_accum[start..start + take]);
					}
				}
				if tdes1 & TDES1_LS != 0 {
					if !self.tx_accum.is_empty() {
						let mut frame = std::mem::take(&mut self.tx_accum);
						if frame.len() < MIN_FRAME {
							frame.resize(MIN_FRAME, 0);
						}
						self.tx_frames.push(frame);
					}
					if tdes1 & TDES1_IC != 0 {
						self.csr[5] |= CSR5_TI;
					}
				}
				ctx.mem.w32(desc_pa, 0);
			}

			self.tx_cur = if end_of_ring {
				self.csr[4] & !3
			} else if chained {
				tdes3 & !3
			} else {
				desc_pa.wrapping_add(16)
			};
		}
		self.update_irq(ctx.irq);
	}

	/// Delivers an inbound Ethernet frame into the guest RX descriptor ring.
	pub fn receive_frame(&mut self, ctx: &mut DevCtx, frame: &[u8]) -> bool {
		if self.csr[6] & CSR6_SR == 0 || self.rx_cur == 0 || frame.len() > MAX_FRAME {
			return false;
		}
		let desc_pa = self.rx_cur;
		let rdes0 = ctx.mem.r32(desc_pa);
		if rdes0 & DESC_OWN == 0 {
			self.missed_frames = self.missed_frames.wrapping_add(1);
			self.csr[5] |= CSR5_RU;
			self.update_irq(ctx.irq);
			return false;
		}
		let rdes1 = ctx.mem.r32(desc_pa.wrapping_add(4));
		let rdes2 = ctx.mem.r32(desc_pa.wrapping_add(8));
		let rdes3 = ctx.mem.r32(desc_pa.wrapping_add(12));
		let chained = (rdes1 & RDES1_RCH) != 0;
		let end_of_ring = (rdes1 & RDES1_RER) != 0;

		let mut pkt = Vec::with_capacity(frame.len().max(MIN_FRAME) + 4);
		pkt.extend_from_slice(frame);
		if pkt.len() < MIN_FRAME {
			pkt.resize(MIN_FRAME, 0);
		}
		pkt.extend_from_slice(&[0; 4]);

		let cap1 = (rdes1 & TDES1_LEN_MASK) as usize;
		let cap2 = if chained { 0 } else { ((rdes1 >> 11) & TDES1_LEN_MASK) as usize };
		if pkt.len() > cap1 + cap2 {
			self.missed_frames = self.missed_frames.wrapping_add(1);
			self.csr[5] |= CSR5_RU;
			self.update_irq(ctx.irq);
			return false;
		}

		let n1 = pkt.len().min(cap1);
		if n1 > 0 && rdes2 != 0 {
			ctx.mem.write(rdes2, &pkt[..n1]);
		}
		let rem = pkt.len() - n1;
		if rem > 0 && rdes3 != 0 {
			ctx.mem.write(rdes3, &pkt[n1..]);
		}

		let status = ((pkt.len() as u32) << 16) | RDES0_FS | RDES0_LS;
		ctx.mem.w32(desc_pa, status);

		self.rx_cur = if end_of_ring {
			self.csr[3] & !3
		} else if chained {
			rdes3 & !3
		} else {
			desc_pa.wrapping_add(16)
		};

		let was = self.irq_asserted;
		self.csr[5] |= CSR5_RI;
		self.update_irq(ctx.irq);
		if !was && self.irq_asserted {
			self.rx_irq_wakes = self.rx_irq_wakes.wrapping_add(1);
		}
		true
	}

	fn read_csr(&mut self, idx: usize) -> u32 {
		match idx {
			5 => self.effective_csr5(),
			8 => {
				let v = self.missed_frames;
				self.missed_frames = 0;
				v
			}
			9 => {
				let mut v = self.csr[9] & !SR_DO;
				if self.srom_do {
					v |= SR_DO;
				}
				v
			}
			// Report 21041 SIA link-up (fail/lost bits clear).
			12 => self.csr[12] & !0x0000_000E,
			_ => self.csr[idx],
		}
	}

	fn write_csr(&mut self, ctx: &mut DevCtx, idx: usize, val: u32) {
		match idx {
			0 => {
				if val & CSR0_SWR != 0 {
					let keep_irq = self.irq_asserted;
					self.reset();
					if keep_irq {
						ctx.irq.lower_from(IrqSource::Dc21x4, self.irq);
					}
					self.csr[0] = val & !CSR0_SWR;
				} else {
					self.csr[0] = val;
				}
			}
			1 => {
				self.csr[1] = val;
				self.process_tx(ctx);
			}
			2 => {
				self.csr[2] = val;
				if self.csr[6] & CSR6_SR != 0 && self.rx_cur != 0 && ctx.mem.r32(self.rx_cur) & DESC_OWN != 0 {
					self.csr[5] &= !CSR5_RU;
					self.update_irq(ctx.irq);
				}
			}
			3 => {
				self.csr[3] = val & !3;
				self.rx_cur = self.csr[3];
			}
			4 => {
				self.csr[4] = val & !3;
				self.tx_cur = self.csr[4];
			}
			5 => {
				self.csr[5] &= !(val & CSR5_W1C_MASK);
				self.update_irq(ctx.irq);
			}
			6 => {
				let prev = self.csr[6];
				self.csr[6] = val;
				if (prev & CSR6_ST == 0) && (val & CSR6_ST != 0) {
					self.process_tx(ctx);
				}
				self.update_irq(ctx.irq);
			}
			7 => {
				self.csr[7] = val;
				self.update_irq(ctx.irq);
			}
			9 => self.write_csr9(val),
			_ => self.csr[idx] = val,
		}
	}

	pub fn export(&self) -> Value {
		json!({
			"mac": self.mac,
			"ioBase": self.io_base,
			"irq": self.irq,
			"csr": self.csr,
			"rxCur": self.rx_cur,
			"txCur": self.tx_cur,
			"irqAsserted": self.irq_asserted,
			"missedFrames": self.missed_frames,
		})
	}

	pub fn import(&mut self, v: &Value) {
		if let Some(a) = v["mac"].as_array() {
			if a.len() == 6 {
				for i in 0..6 {
					self.mac[i] = a[i].as_u64().unwrap_or(0) as u8;
				}
				self.build_srom();
			}
		}
		if v["ioBase"].is_number() {
			self.io_base = (num(v, "ioBase") as u16) & 0xFF80;
		}
		if v["irq"].is_number() {
			self.irq = num(v, "irq") as u8 & 0x0F;
		}
		if let Some(a) = v["csr"].as_array() {
			for i in 0..self.csr.len().min(a.len()) {
				self.csr[i] = a[i].as_u64().unwrap_or(0) as u32;
			}
		}
		self.rx_cur = num(v, "rxCur") as u32;
		self.tx_cur = num(v, "txCur") as u32;
		self.irq_asserted = flag(v, "irqAsserted");
		self.missed_frames = num(v, "missedFrames") as u32;
		self.tx_accum.clear();
		self.srom_state = SromState::Idle;
	}
}

/// Detects Windows CE XIP ROM images that ship `dc21x4.dll` without `ne2000.dll` (WinCE 5.00).
/// Checks the WinCE PIC vector bases (`0x40`/`0x48`) first so non-CE guests do zero RAM reads,
/// then parses the `ECEC` ROMHDR module table at `PA 0x0024_0040`.
pub fn is_wince_dc21x4_only_guest(chip: &crate::memory::Chipset, ram: &crate::ram::Ram) -> bool {
	if chip.pic[0].vector_base != 0x40 || chip.pic[1].vector_base != 0x48 {
		return false;
	}
	let mut ecec = [0u8; 8];
	if !ram.read_phys(0x0024_0040, &mut ecec) || &ecec[0..4] != b"ECEC" {
		return false;
	}
	let ptoc_va = u32::from_le_bytes([ecec[4], ecec[5], ecec[6], ecec[7]]);
	let Some(toc_pa) = ptoc_va.checked_sub(0x8000_0000) else {
		return false;
	};
	let mut nbuf = [0u8; 4];
	if !ram.read_phys(toc_pa as u64 + 16, &mut nbuf) {
		return false;
	}
	let nummods = u32::from_le_bytes(nbuf) as usize;
	if nummods == 0 || nummods > 512 {
		return false;
	}
	let mut has_dc21x4 = false;
	let mut has_ne2000 = false;
	let mut name_buf = [0u8; 32];
	for i in 0..nummods {
		let mut vbuf = [0u8; 4];
		if !ram.read_phys(toc_pa as u64 + 0x54 + (i as u64) * 32 + 16, &mut vbuf) {
			return false;
		}
		let name_va = u32::from_le_bytes(vbuf);
		let Some(name_pa) = name_va.checked_sub(0x8000_0000) else {
			continue;
		};
		if !ram.read_phys(name_pa as u64, &mut name_buf) {
			continue;
		}
		let len = name_buf.iter().position(|&b| b == 0).unwrap_or(name_buf.len());
		let name = &name_buf[..len];
		if name.eq_ignore_ascii_case(b"dc21x4.dll") {
			has_dc21x4 = true;
		} else if name.eq_ignore_ascii_case(b"ne2000.dll") {
			has_ne2000 = true;
		}
	}
	has_dc21x4 && !has_ne2000
}

impl Device for Dc21x4 {
	fn name(&self) -> &'static str {
		"dc21x4"
	}

	fn ports(&self) -> Vec<(u16, u16)> {
		if self.io_base == 0 {
			Vec::new()
		} else {
			vec![(self.io_base, self.io_base + IO_SIZE - 1)]
		}
	}

	fn port_in(&mut self, _ctx: &mut DevCtx, port: u16, size: u8) -> Option<u32> {
		let off = port.wrapping_sub(self.io_base) as usize;
		if off >= IO_SIZE as usize {
			return None;
		}
		let idx = (off >> 3) & 0x0F;
		let byte = (off & 3) * 8;
		let val = self.read_csr(idx);
		Some(match size {
			1 => (val >> byte) & 0xFF,
			2 => (val >> byte) & 0xFFFF,
			_ => val,
		})
	}

	fn port_out(&mut self, ctx: &mut DevCtx, port: u16, size: u8, value: u32) -> bool {
		let off = port.wrapping_sub(self.io_base) as usize;
		if off >= IO_SIZE as usize {
			return false;
		}
		let idx = (off >> 3) & 0x0F;
		let next = match size {
			1 => {
				let sh = (off & 3) * 8;
				(self.csr[idx] & !(0xFF << sh)) | ((value & 0xFF) << sh)
			}
			2 => {
				let sh = (off & 2) * 8;
				(self.csr[idx] & !(0xFFFF << sh)) | ((value & 0xFFFF) << sh)
			}
			_ => value,
		};
		self.write_csr(ctx, idx, next);
		true
	}

	fn export_state(&self) -> Value {
		self.export()
	}

	fn import_state(&mut self, v: &Value) {
		self.import(v);
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::device::{IrqEvent, PhysMem};

	fn make_ctx<'a>(ram: &'a mut [u8], irq: &'a mut IrqSink) -> DevCtx<'a> {
		DevCtx { mem: PhysMem { ram }, irq, dma: None, now_ns: 0 }
	}

	fn srom_read_word(dev: &mut Dc21x4, ctx: &mut DevCtx, addr: u32) -> u16 {
		let base = dev.io_base + 9 * 8;
		dev.port_out(ctx, base, 4, SR_SEL);
		// Start bit '1', opcode '10' (READ), 6-bit address.
		let bits = (0b110u32 << 6) | (addr & 0x3F);
		for sh in (0..9).rev() {
			let di = if (bits >> sh) & 1 != 0 { SR_DI } else { 0 };
			dev.port_out(ctx, base, 4, SR_SEL | SR_CS | di);
			dev.port_out(ctx, base, 4, SR_SEL | SR_CS | SR_SK | di);
			dev.port_out(ctx, base, 4, SR_SEL | SR_CS | di);
		}
		let mut out = 0u16;
		for _ in 0..16 {
			dev.port_out(ctx, base, 4, SR_SEL | SR_CS | SR_SK);
			let v = dev.port_in(ctx, base, 4).unwrap();
			out = (out << 1) | (((v & SR_DO) != 0) as u16);
			dev.port_out(ctx, base, 4, SR_SEL | SR_CS);
		}
		dev.port_out(ctx, base, 4, SR_SEL);
		out
	}

	#[test]
	fn srom_bitbang_returns_mac_at_offset_14() {
		let mut ram = vec![0u8; 4096];
		let mut irq = IrqSink::default();
		let mut dev = Dc21x4::default();
		let mut ctx = make_ctx(&mut ram, &mut irq);
		let w0 = srom_read_word(&mut dev, &mut ctx, 0x0A);
		let w1 = srom_read_word(&mut dev, &mut ctx, 0x0B);
		let w2 = srom_read_word(&mut dev, &mut ctx, 0x0C);
		let got = [
			(w0 & 0xFF) as u8,
			(w0 >> 8) as u8,
			(w1 & 0xFF) as u8,
			(w1 >> 8) as u8,
			(w2 & 0xFF) as u8,
			(w2 >> 8) as u8,
		];
		assert_eq!(got, dev.mac);
	}

	#[test]
	fn tx_and_rx_descriptor_rings_and_irq_lifecycle() {
		let mut ram = vec![0u8; 0x4000];
		let mut irq = IrqSink::default();
		let mut dev = Dc21x4::default();
		let base = dev.io_base;

		// TX descriptor at 0x1000 pointing to frame at 0x1800 (42-byte stub), TER=1, FS|LS|IC.
		let tx_frame = vec![0xAAu8; 42];
		ram[0x1800..0x182A].copy_from_slice(&tx_frame);
		let tx_desc = 0x1000u32;
		ram[0x1000..0x1004].copy_from_slice(&DESC_OWN.to_le_bytes());
		ram[0x1004..0x1008].copy_from_slice(&(TDES1_IC | TDES1_LS | TDES1_FS | TDES1_TER | 42).to_le_bytes());
		ram[0x1008..0x100C].copy_from_slice(&0x1800u32.to_le_bytes());

		// RX descriptor at 0x2000 pointing to 1536-byte buffer at 0x2800, RER=1.
		ram[0x2000..0x2004].copy_from_slice(&DESC_OWN.to_le_bytes());
		ram[0x2004..0x2008].copy_from_slice(&(RDES1_RER | 1536).to_le_bytes());
		ram[0x2008..0x200C].copy_from_slice(&0x2800u32.to_le_bytes());

		let mut ctx = make_ctx(&mut ram, &mut irq);
		dev.port_out(&mut ctx, base + 7 * 8, 4, CSR5_TI | CSR5_RI);
		dev.port_out(&mut ctx, base + 3 * 8, 4, 0x2000);
		dev.port_out(&mut ctx, base + 4 * 8, 4, tx_desc);
		dev.port_out(&mut ctx, base + 6 * 8, 4, CSR6_SR | CSR6_ST);
		dev.port_out(&mut ctx, base + 1 * 8, 4, 1);

		assert_eq!(dev.tx_frames.len(), 1);
		assert_eq!(dev.tx_frames[0].len(), MIN_FRAME);
		assert_eq!(&dev.tx_frames[0][..42], &tx_frame[..]);
		assert_eq!(ctx.mem.r32(tx_desc), 0);
		assert_eq!(ctx.irq.events, vec![IrqEvent::RaiseFrom(IrqSource::Dc21x4, DEFAULT_IRQ)]);

		// Ack TI lowers IRQ.
		dev.port_out(&mut ctx, base + 5 * 8, 4, CSR5_TI);
		assert!(!dev.irq_asserted);
		assert_eq!(ctx.irq.events.last(), Some(&IrqEvent::LowerFrom(IrqSource::Dc21x4, DEFAULT_IRQ)));

		// Deliver RX frame and verify descriptor status + RI IRQ.
		let rx_pkt = [0xFFu8; 64];
		assert!(dev.receive_frame(&mut ctx, &rx_pkt));
		let rdes0 = ctx.mem.r32(0x2000);
		assert_eq!(rdes0 & DESC_OWN, 0);
		assert_eq!(rdes0 & (RDES0_FS | RDES0_LS), RDES0_FS | RDES0_LS);
		assert_eq!((rdes0 >> 16) as usize, 68);
		assert_eq!(dev.rx_irq_wakes, 1);
		assert_eq!(ctx.irq.events.last(), Some(&IrqEvent::RaiseFrom(IrqSource::Dc21x4, DEFAULT_IRQ)));
	}

	#[test]
	fn is_wince_dc21x4_only_guest_checks_pic_and_rom_toc() {
		let mut ram = crate::ram::Ram::zeroed(0x0040_0000);
		let mut chip = crate::memory::Chipset::new(0x0040_0000);

		// Non-WinCE PIC bases return false even with ECEC present.
		ram.write_phys(0x0024_0040, b"ECEC");
		ram.write_phys(0x0024_0044, &0x8030_0000u32.to_le_bytes());
		ram.write_phys(0x0030_0010, &1u32.to_le_bytes());
		ram.write_phys(0x0030_0064, &0x8030_2000u32.to_le_bytes());
		ram.write_phys(0x0030_2000, b"dc21x4.dll\0");
		assert!(!is_wince_dc21x4_only_guest(&chip, &ram));

		// WinCE PIC bases with dc21x4.dll only returns true.
		chip.pic[0].vector_base = 0x40;
		chip.pic[1].vector_base = 0x48;
		assert!(is_wince_dc21x4_only_guest(&chip, &ram));

		// Adding ne2000.dll (like WinCE 4.20) returns false.
		ram.write_phys(0x0030_0010, &2u32.to_le_bytes());
		ram.write_phys(0x0030_0084, &0x8030_2020u32.to_le_bytes());
		ram.write_phys(0x0030_2020, b"ne2000.dll\0");
		assert!(!is_wince_dc21x4_only_guest(&chip, &ram));
	}
}
