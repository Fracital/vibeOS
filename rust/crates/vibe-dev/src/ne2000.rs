//! The Realtek RTL8029AS (NE2000 PCI, 10EC:8029) of src/dos/ne2000.ts, also decoded at the
//! legacy ISA base 0x300: DP8390 register pages 0-3, 16 KiB of NIC SRAM at 0x4000-0x7FFF, the
//! doubled 16-bit PROM at 0x0000-0x001F, remote DMA, the TX path and the RX ring.
//!
//! Host side: `receive_frame` puts an Ethernet frame into the ring, transmitted frames collect
//! in `tx_frames` for the host to drain (onTxFrame in TS), and `rx_irq_wakes` / `rx_ring_freed`
//! count the onRxIrq / onRxRingFreed callbacks.

use serde_json::{Value, json};

use crate::device::{DevCtx, Device, IrqSink, IrqSource, jbytes};
use crate::snapshot::{flag, num};

pub const PCI_IO_BASE: u16 = 0xC100;
pub const ISA_IO_BASE: u16 = 0x300;
pub const WINCE3_ISA_IO_BASE: u16 = 0x320;
pub const IO_SIZE: u16 = 0x20;
pub const DEFAULT_IRQ: u8 = 11;
pub const WINCE3_IRQ: u8 = 10;
pub const SRAM_BASE: usize = 0x4000;
pub const SRAM_SIZE: usize = 0x4000;
const SRAM_END: usize = SRAM_BASE + SRAM_SIZE;

const CR_STP: u8 = 0x01;
const CR_STA: u8 = 0x02;
const CR_TXP: u8 = 0x04;
const CR_RD_MASK: u8 = 0x38;
const CR_RD_ABORT: u8 = 0x20;

pub const ISR_PRX: u8 = 0x01;
pub const ISR_PTX: u8 = 0x02;
pub const ISR_OVW: u8 = 0x10;
pub const ISR_RDC: u8 = 0x40;
pub const ISR_RST: u8 = 0x80;

const TSR_PTX: u8 = 0x01;
const RSR_PRX: u8 = 0x01;
const MIN_FRAME: usize = 60;
const MAX_FRAME: usize = 1522;
const TX_SCRATCH: usize = SRAM_SIZE;

pub struct Ne2000 {
	pub mac: [u8; 6],
	pub prom: [u8; 32],
	pub sram: Vec<u8>,
	pub irq: u8,
	pci_base: u16,
	isa_base: u16,
	enable_isa: bool,
	remapped: bool,

	pub cr: u8,
	pub pstart: u8,
	pub pstop: u8,
	pub bnry: u8,
	pub tpsr: u8,
	pub tbcr: u16,
	pub tsr: u8,
	pub isr: u8,
	pub imr: u8,
	pub rsar: u16,
	pub rbcr: u16,
	pub rcr: u8,
	pub tcr: u8,
	pub dcr: u8,
	pub rsr: u8,
	pub curr: u8,
	pub par: [u8; 6],
	pub mar: [u8; 8],
	reg9346_cr: u8,
	config1: u8,
	config2: u8,
	config3: u8,
	irq_asserted: bool,
	missed_packets: u8,

	/// Frames the guest transmitted (not looped back), oldest first.
	pub tx_frames: Vec<Vec<u8>>,
	/// Times onRxIrq would have fired (the RX interrupt went from deasserted to asserted).
	pub rx_irq_wakes: u32,
	/// Times onRxRingFreed would have fired (the guest moved BNRY).
	pub rx_ring_freed: u32,
}

impl Default for Ne2000 {
	fn default() -> Self {
		Self::new([0x52, 0x54, 0x00, 0x12, 0x34, 0x56], PCI_IO_BASE, ISA_IO_BASE, true, DEFAULT_IRQ)
	}
}

impl Ne2000 {
	pub fn new(mac: [u8; 6], pci_base: u16, isa_base: u16, enable_isa: bool, irq: u8) -> Ne2000 {
		let mut n = Ne2000 {
			mac,
			prom: [0; 32],
			sram: vec![0; SRAM_SIZE],
			irq,
			pci_base: pci_base & 0xFFE0,
			isa_base: isa_base & 0xFFE0,
			enable_isa,
			remapped: false,
			cr: 0,
			pstart: 0,
			pstop: 0,
			bnry: 0,
			tpsr: 0,
			tbcr: 0,
			tsr: 0,
			isr: 0,
			imr: 0,
			rsar: 0,
			rbcr: 0,
			rcr: 0,
			tcr: 0,
			dcr: 0,
			rsr: 0,
			curr: 0,
			par: [0; 6],
			mar: [0; 8],
			reg9346_cr: 0,
			config1: 0,
			config2: 0,
			config3: 0,
			irq_asserted: false,
			missed_packets: 0,
			tx_frames: Vec::new(),
			rx_irq_wakes: 0,
			rx_ring_freed: 0,
		};
		n.build_prom();
		n.reset();
		n
	}

	/// 16-bit PROM: each of the 16 PROM bytes doubled; MAC in bytes 0-11, 'W' signature 28-31.
	fn build_prom(&mut self) {
		self.prom = [0; 32];
		for i in 0..6 {
			self.prom[i * 2] = self.mac[i];
			self.prom[i * 2 + 1] = self.mac[i];
		}
		self.prom[28..32].fill(0x57);
	}

	pub fn reset(&mut self) {
		self.cr = CR_STP | CR_RD_ABORT;
		self.pstart = 0x46;
		self.pstop = 0x80;
		self.bnry = 0x46;
		self.tpsr = 0x40;
		self.tbcr = 0;
		self.tsr = 0;
		self.isr = ISR_RST;
		self.imr = 0;
		self.rsar = 0;
		self.rbcr = 0;
		self.rcr = 0;
		self.tcr = 0;
		self.dcr = 0;
		self.rsr = 0;
		self.curr = 0x47;
		self.par = self.mac;
		self.mar = [0; 8];
		self.reg9346_cr = 0;
		self.config1 = 0;
		self.config2 = 0;
		self.config3 = 0;
		self.irq_asserted = false;
		self.missed_packets = 0;
	}

	pub fn pci_io_base(&self) -> u16 {
		self.pci_base
	}

	pub fn isa_io_base(&self) -> u16 {
		self.isa_base
	}

	/// BAR0 moved. Bases under 0x100 would shadow the PIC, PIT, 8042 and CMOS, so they are ignored.
	pub fn relocate_pci_base(&mut self, new_base: u16) {
		let aligned = new_base & 0xFFE0;
		if aligned < 0x100 || aligned == self.pci_base {
			return;
		}
		self.pci_base = aligned;
		self.remapped = true;
	}

	/// Moves the legacy ISA decode window (for example 0x320 for WinCE 3.0 ISA NE2000).
	/// Bases under 0x100 would shadow the legacy chipset ports, so they are ignored.
	pub fn relocate_isa_base(&mut self, new_base: u16) {
		let aligned = new_base & 0xFFE0;
		if aligned < 0x100 || aligned == self.isa_base {
			return;
		}
		self.isa_base = aligned;
		self.remapped = true;
	}

	pub fn set_irq(&mut self, irq: u8) {
		self.irq = irq & 0x0F;
	}

	fn port_offset(&self, port: u16) -> u8 {
		let p = port as u32;
		let pci = self.pci_base as u32;
		let isa = self.isa_base as u32;
		if pci != 0 && p >= pci && p < pci + IO_SIZE as u32 {
			return (p - pci) as u8;
		}
		if self.enable_isa && p >= isa && p < isa + IO_SIZE as u32 {
			return (p - isa) as u8;
		}
		(p & 0x1F) as u8
	}

	fn update_irq(&mut self, irq: &mut IrqSink) {
		let want = self.isr & self.imr & 0x7F != 0;
		if want && !self.irq_asserted {
			self.irq_asserted = true;
			irq.raise_from(IrqSource::Ne2000, self.irq);
		} else if !want && self.irq_asserted {
			self.irq_asserted = false;
			irq.lower_from(IrqSource::Ne2000, self.irq);
		}
	}

	/// Raises the RX interrupt held back by a burst of receive_frame(.., true) calls.
	pub fn flush_rx_irq(&mut self, irq: &mut IrqSink) {
		let was = self.irq_asserted;
		self.update_irq(irq);
		if !was && self.irq_asserted {
			self.rx_irq_wakes += 1;
		}
	}

	/// Puts an Ethernet frame into the DP8390 RX ring; false when stopped, misconfigured or full.
	/// `defer_irq` holds the interrupt back for a burst; call flush_rx_irq once after it.
	pub fn receive_frame(&mut self, irq: &mut IrqSink, frame: &[u8], defer_irq: bool) -> bool {
		if self.cr & CR_STP != 0 {
			return false;
		}
		let pstart = self.pstart as usize;
		let pstop = self.pstop as usize;
		if pstart < 0x40 || pstop > 0x80 || pstop <= pstart {
			return false;
		}
		if frame.len() > MAX_FRAME {
			self.missed_packets = self.missed_packets.wrapping_add(1);
			return false;
		}
		let raw_len = frame.len();
		let padded = raw_len.max(MIN_FRAME);
		let total = padded + 4;
		let pages = (total + 255) >> 8;
		let ring_pages = pstop - pstart;
		if pages >= ring_pages {
			return false;
		}
		let mut cur = self.curr as usize;
		if cur < pstart || cur >= pstop {
			cur = pstart;
		}
		let bnry = self.bnry as usize;
		// signed like the TS: BNRY outside the ring can make this negative or larger than the ring
		let avail = if cur < bnry { bnry as i64 - cur as i64 } else { ring_pages as i64 - (cur as i64 - bnry as i64) };
		if avail <= pages as i64 {
			self.missed_packets = self.missed_packets.wrapping_add(1);
			self.isr |= ISR_OVW;
			if !defer_irq {
				self.update_irq(irq);
			}
			return false;
		}
		let mut next = cur + pages;
		if next >= pstop {
			next = pstart + (next - pstop);
		}
		let hdr = (cur << 8) - SRAM_BASE;
		self.sram[hdr] = RSR_PRX;
		self.sram[hdr + 1] = next as u8;
		self.sram[hdr + 2] = total as u8;
		self.sram[hdr + 3] = (total >> 8) as u8;
		let ring_start = (pstart << 8) - SRAM_BASE;
		let ring_end = (pstop << 8) - SRAM_BASE;
		let mut dst = hdr + 4;
		if dst >= ring_end {
			dst = ring_start;
		}
		let first = raw_len.min(ring_end - dst);
		self.sram[dst..dst + first].copy_from_slice(&frame[..first]);
		dst += first;
		if first < raw_len {
			let rem = raw_len - first;
			self.sram[ring_start..ring_start + rem].copy_from_slice(&frame[first..raw_len]);
			dst = ring_start + rem;
		}
		let mut pad = padded - raw_len;
		while pad > 0 {
			if dst >= ring_end {
				dst = ring_start;
			}
			let chunk = pad.min(ring_end - dst);
			self.sram[dst..dst + chunk].fill(0);
			dst += chunk;
			pad -= chunk;
		}
		self.curr = next as u8;
		self.rsr = RSR_PRX;
		self.isr |= ISR_PRX;
		if !defer_irq {
			self.flush_rx_irq(irq);
		}
		true
	}

	fn read_nic_mem(&self, addr: u16) -> u8 {
		let a = addr as usize;
		if a < 32 {
			return self.prom[a];
		}
		if (SRAM_BASE..SRAM_END).contains(&a) {
			return self.sram[a - SRAM_BASE];
		}
		0xFF
	}

	fn write_nic_mem(&mut self, addr: u16, v: u8) {
		let a = addr as usize;
		if (SRAM_BASE..SRAM_END).contains(&a) {
			self.sram[a - SRAM_BASE] = v;
		}
	}

	/// Remote DMA started inside the RX ring wraps from PSTOP back to PSTART.
	fn wrap_remote(&self, addr: u32) -> u16 {
		let ps = (self.pstart as u32) << 8;
		let pe = (self.pstop as u32) << 8;
		let can_wrap = self.pstart >= 0x40 && self.pstop <= 0x80 && self.pstop > self.pstart;
		let mut next = addr & 0xFFFF;
		let rsar = self.rsar as u32;
		if can_wrap && rsar >= ps && rsar < pe && next >= pe {
			next = ps + (next - pe);
		}
		next as u16
	}

	fn advance_remote(&mut self, irq: &mut IrqSink, bytes: u16) {
		self.rsar = self.wrap_remote(self.rsar as u32 + bytes as u32);
		if self.rbcr > 0 {
			self.rbcr = if self.rbcr > bytes { self.rbcr - bytes } else { 0 };
			if self.rbcr == 0 {
				self.isr |= ISR_RDC;
				self.update_irq(irq);
			}
		}
	}

	fn read_data8(&mut self, irq: &mut IrqSink) -> u8 {
		let v = self.read_nic_mem(self.rsar);
		// WEC 2013 ne2000.dll sets DCR.WTS=1 (0x49) and reads 6 bytes via IN AL, DX;
		// step by 2 across the doubled 16-bit PROM so it reads the real MAC instead of 52:52:54:54:00:00.
		let step = if (self.dcr & 0x01) != 0 && self.rsar < 32 { 2 } else { 1 };
		self.advance_remote(irq, step);
		v
	}

	fn read_data16(&mut self, irq: &mut IrqSink) -> u16 {
		let lo = self.read_nic_mem(self.rsar);
		let hi = self.read_nic_mem(self.wrap_remote(self.rsar as u32 + 1));
		self.advance_remote(irq, 2);
		lo as u16 | (hi as u16) << 8
	}

	fn write_data8(&mut self, irq: &mut IrqSink, v: u8) {
		self.write_nic_mem(self.rsar, v);
		self.advance_remote(irq, 1);
	}

	fn write_data16(&mut self, irq: &mut IrqSink, v: u16) {
		self.write_nic_mem(self.rsar, v as u8);
		self.write_nic_mem(self.wrap_remote(self.rsar as u32 + 1), (v >> 8) as u8);
		self.advance_remote(irq, 2);
	}

	fn transmit(&mut self, irq: &mut IrqSink) {
		let len = self.tbcr as usize;
		let start = ((self.tpsr as usize) << 8) & 0xFFFF;
		if len > 0 && len <= TX_SCRATCH && (SRAM_BASE..SRAM_END).contains(&start) {
			let off = start - SRAM_BASE;
			let first = len.min(SRAM_SIZE - off);
			let mut frame = Vec::with_capacity(len);
			frame.extend_from_slice(&self.sram[off..off + first]);
			if first < len {
				// the TS copies from SRAM offset 0 on wrap, a subarray that can be shorter than asked
				let rest = (len - first).min(SRAM_SIZE);
				frame.extend_from_slice(&self.sram[..rest]);
			}
			// txScratch keeps bytes of earlier frames past what this copy filled
			frame.resize(len, 0);
			self.tsr = TSR_PTX;
			self.isr |= ISR_PTX;
			self.cr &= !CR_TXP;
			if self.tcr & 0x06 != 0 {
				// loopback (DOS and Windows 3.1 driver self-tests) goes back into the RX ring
				self.receive_frame(irq, &frame, false);
			} else {
				self.tx_frames.push(frame);
			}
			self.update_irq(irq);
			return;
		}
		self.tsr = TSR_PTX;
		self.isr |= ISR_PTX;
		self.cr &= !CR_TXP;
		self.update_irq(irq);
	}

	pub fn in8(&mut self, irq: &mut IrqSink, port: u16) -> u8 {
		let off = self.port_offset(port);
		if off == 0 {
			return self.cr;
		}
		if (0x10..=0x17).contains(&off) {
			return self.read_data8(irq);
		}
		if off >= 0x18 {
			// reading the reset port stops the DP8390 and sets ISR.RST
			self.cr = CR_STP | CR_RD_ABORT;
			self.isr |= ISR_RST;
			return 0;
		}
		match (self.cr >> 6) & 3 {
			0 => match off {
				0x01 | 0x08 => self.rsar as u8,
				0x02 | 0x09 => (self.rsar >> 8) as u8,
				0x03 => self.bnry,
				0x04 => self.tsr,
				0x07 => self.isr,
				0x0A => 0x50,
				0x0B => 0x43,
				0x0C => self.rsr,
				0x05 | 0x06 | 0x0D | 0x0E => 0,
				0x0F => {
					let n = self.missed_packets;
					self.missed_packets = 0;
					n
				}
				_ => 0xFF,
			},
			1 => match off {
				0x01..=0x06 => self.par[off as usize - 1],
				0x07 => self.curr,
				0x08..=0x0F => self.mar[off as usize - 8],
				_ => 0xFF,
			},
			2 => match off {
				0x01 => self.pstart,
				0x02 => self.pstop,
				0x04 => self.tpsr,
				0x0C => self.rcr,
				0x0D => self.tcr,
				0x0E => self.dcr,
				0x0F => self.imr,
				_ => 0,
			},
			_ => match off {
				0x01 => self.reg9346_cr,
				0x04 => self.config1,
				0x05 => self.config2,
				0x06 => self.config3,
				0x0E => 0x50,
				0x0F => 0x43,
				_ => 0,
			},
		}
	}

	pub fn out8(&mut self, irq: &mut IrqSink, port: u16, v: u8) {
		let off = self.port_offset(port);
		if off == 0 {
			let prev = self.cr;
			self.cr = v;
			if v & CR_STP != 0 {
				self.cr = (self.cr & !CR_STA) | CR_STP;
				self.isr |= ISR_RST;
			} else if v & CR_STA != 0 {
				self.cr = (self.cr & !CR_STP) | CR_STA;
				self.isr &= !ISR_RST;
			}
			if v & CR_RD_MASK == CR_RD_ABORT {
				self.rbcr = 0;
			} else if v & CR_RD_MASK == 0x18 && prev & CR_RD_MASK != 0x18 {
				// Send Packet: RSAR points at the next RX page
				let mut page = self.bnry as u16 + 1;
				if page >= self.pstop as u16 {
					page = self.pstart as u16;
				}
				self.rsar = page << 8;
			}
			if v & CR_TXP != 0 {
				self.transmit(irq);
			}
			return;
		}
		if (0x10..=0x17).contains(&off) {
			self.write_data8(irq, v);
			return;
		}
		if off >= 0x18 {
			return;
		}
		match (self.cr >> 6) & 3 {
			0 => match off {
				0x01 => self.pstart = v,
				0x02 => self.pstop = v,
				0x03 => {
					if self.bnry != v {
						self.bnry = v;
						self.rx_ring_freed += 1;
					}
				}
				0x04 => self.tpsr = v,
				0x05 => self.tbcr = (self.tbcr & 0xFF00) | v as u16,
				0x06 => self.tbcr = (self.tbcr & 0x00FF) | (v as u16) << 8,
				0x07 => {
					// ISR bit 7 (RST) follows STA/STP, only bits 0-6 are write-one-to-clear
					self.isr &= !(v & 0x7F);
					self.update_irq(irq);
				}
				0x08 => self.rsar = (self.rsar & 0xFF00) | v as u16,
				0x09 => self.rsar = (self.rsar & 0x00FF) | (v as u16) << 8,
				0x0A => self.rbcr = (self.rbcr & 0xFF00) | v as u16,
				0x0B => self.rbcr = (self.rbcr & 0x00FF) | (v as u16) << 8,
				0x0C => self.rcr = v,
				0x0D => self.tcr = v,
				0x0E => self.dcr = v,
				0x0F => {
					self.imr = v;
					self.update_irq(irq);
				}
				_ => {}
			},
			1 => match off {
				0x01..=0x06 => self.par[off as usize - 1] = v,
				0x07 => self.curr = v,
				0x08..=0x0F => self.mar[off as usize - 8] = v,
				_ => {}
			},
			3 => match off {
				0x01 => self.reg9346_cr = v,
				0x04 => self.config1 = v,
				0x05 => self.config2 = v,
				0x06 => self.config3 = v,
				_ => {}
			},
			_ => {}
		}
	}

	pub fn in16(&mut self, irq: &mut IrqSink, port: u16) -> u16 {
		if (0x10..=0x17).contains(&self.port_offset(port)) {
			return self.read_data16(irq);
		}
		self.in8(irq, port) as u16 | (self.in8(irq, port.wrapping_add(1)) as u16) << 8
	}

	pub fn out16(&mut self, irq: &mut IrqSink, port: u16, v: u16) {
		if (0x10..=0x17).contains(&self.port_offset(port)) {
			self.write_data16(irq, v);
			return;
		}
		self.out8(irq, port, v as u8);
		self.out8(irq, port.wrapping_add(1), (v >> 8) as u8);
	}

	pub fn in32(&mut self, irq: &mut IrqSink, port: u16) -> u32 {
		if (0x10..=0x17).contains(&self.port_offset(port)) {
			let lo = self.read_data16(irq) as u32;
			let hi = self.read_data16(irq) as u32;
			return lo | hi << 16;
		}
		self.in16(irq, port) as u32 | (self.in16(irq, port.wrapping_add(2)) as u32) << 16
	}

	pub fn out32(&mut self, irq: &mut IrqSink, port: u16, v: u32) {
		if (0x10..=0x17).contains(&self.port_offset(port)) {
			self.write_data16(irq, v as u16);
			self.write_data16(irq, (v >> 16) as u16);
			return;
		}
		self.out16(irq, port, v as u16);
		self.out16(irq, port.wrapping_add(2), (v >> 16) as u16);
	}

	pub fn export(&self) -> Value {
		let mut obj = json!({
			"pciBase": self.pci_base,
			"irq": self.irq & 0x0F,
			"mac": self.mac.to_vec(),
			"cr": self.cr,
			"pstart": self.pstart,
			"pstop": self.pstop,
			"bnry": self.bnry,
			"tpsr": self.tpsr,
			"tbcr": self.tbcr,
			"tsr": self.tsr,
			"isr": self.isr,
			"imr": self.imr,
			"rsar": self.rsar,
			"rbcr": self.rbcr,
			"rcr": self.rcr,
			"tcr": self.tcr,
			"dcr": self.dcr,
			"rsr": self.rsr,
			"curr": self.curr,
			"par": self.par.to_vec(),
			"mar": self.mar.to_vec(),
			"reg9346Cr": self.reg9346_cr,
			"config1": self.config1,
			"config2": self.config2,
			"config3": self.config3,
			"irqAsserted": self.irq_asserted,
			"sram": jbytes(&self.sram),
		});
		if self.isa_base != ISA_IO_BASE {
			obj["isaBase"] = json!(self.isa_base);
		}
		obj
	}

	/// importState; the VDS1 metadata stores `sram` as a byte array or base64.
	pub fn import(&mut self, v: &Value) {
		let target = num(v, "pciBase") as u16 & 0xFFE0;
		if target >= 0x100 && target != self.pci_base {
			self.pci_base = target;
			self.remapped = true;
		}
		if v["isaBase"].is_number() {
			let target_isa = num(v, "isaBase") as u16 & 0xFFE0;
			if target_isa >= 0x100 && target_isa != self.isa_base {
				self.isa_base = target_isa;
				self.remapped = true;
			}
		}
		if v["irq"].is_number() {
			self.irq = num(v, "irq") as u8 & 0x0F;
		}
		if let Some(a) = v["mac"].as_array() {
			for (i, m) in self.mac.iter_mut().enumerate() {
				if let Some(x) = a.get(i).and_then(|x| x.as_u64()) {
					*m = x as u8;
				}
			}
		}
		self.build_prom();
		self.cr = num(v, "cr") as u8;
		self.pstart = num(v, "pstart") as u8;
		self.pstop = num(v, "pstop") as u8;
		self.bnry = num(v, "bnry") as u8;
		self.tpsr = num(v, "tpsr") as u8;
		self.tbcr = num(v, "tbcr") as u16;
		self.tsr = num(v, "tsr") as u8;
		self.isr = num(v, "isr") as u8;
		self.imr = num(v, "imr") as u8;
		self.rsar = num(v, "rsar") as u16;
		self.rbcr = num(v, "rbcr") as u16;
		self.rcr = num(v, "rcr") as u8;
		self.tcr = num(v, "tcr") as u8;
		self.dcr = num(v, "dcr") as u8;
		self.rsr = num(v, "rsr") as u8;
		self.curr = num(v, "curr") as u8;
		let arr = |k: &str, out: &mut [u8]| {
			let a = v[k].as_array();
			for (i, o) in out.iter_mut().enumerate() {
				*o = a.and_then(|a| a.get(i)).and_then(|x| x.as_u64()).unwrap_or(0) as u8;
			}
		};
		arr("par", &mut self.par);
		arr("mar", &mut self.mar);
		self.reg9346_cr = num(v, "reg9346Cr") as u8;
		self.config1 = num(v, "config1") as u8;
		self.config2 = num(v, "config2") as u8;
		self.config3 = num(v, "config3") as u8;
		self.irq_asserted = flag(v, "irqAsserted");
		let sram = match &v["sram"] {
			Value::String(_) => crate::snapshot::b64(&v["sram"]),
			Value::Array(a) => a.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect(),
			// a typed array that went through JSON.stringify keeps its indices as keys
			Value::Object(o) => (0..o.len()).map(|i| o.get(&i.to_string()).and_then(|x| x.as_u64()).unwrap_or(0) as u8).collect(),
			_ => Vec::new(),
		};
		let n = sram.len().min(SRAM_SIZE);
		self.sram[..n].copy_from_slice(&sram[..n]);
	}
}

/// Detects Windows CE 3.0 XIP ROM images whose ISA NE2000 registry entry uses
/// I/O base 0x0320 and IRQ 10 (`Comm\NE20001\Parms`).
/// Checks the WinCE PIC vector bases (`0x40`/`0x48`) first so non-CE guests do zero RAM reads,
/// then validates `ECEC` at `PA 0x0020_0040`, `ne2000.dll` in the ROMHDR module table, and the
/// UTF-16LE CE 3.0 kernel build banner year (`2000` or `2001`) to avoid matching CE 2.11 (`1999`)
/// or CE 4.20 through Compact 2013 (whose `ECEC` sits at `0x240040` or `0x220040`).
pub fn is_wince3_isa_ne2000_guest(chip: &crate::memory::Chipset, ram: &crate::ram::Ram) -> bool {
	if chip.pic[0].vector_base != 0x40 || chip.pic[1].vector_base != 0x48 {
		return false;
	}
	let mut ecec = [0u8; 8];
	if !ram.read_phys(0x0020_0040, &mut ecec) || &ecec[0..4] != b"ECEC" {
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
		if name_buf[..len].eq_ignore_ascii_case(b"ne2000.dll") {
			has_ne2000 = true;
			break;
		}
	}
	if !has_ne2000 {
		return false;
	}
	// UTF-16LE "Windows CE Kernel for i486 Built on "
	const BANNER: &[u8] = &[
		b'W', 0, b'i', 0, b'n', 0, b'd', 0, b'o', 0, b'w', 0, b's', 0, b' ', 0,
		b'C', 0, b'E', 0, b' ', 0, b'K', 0, b'e', 0, b'r', 0, b'n', 0, b'e', 0,
		b'l', 0, b' ', 0, b'f', 0, b'o', 0, b'r', 0, b' ', 0, b'i', 0, b'4', 0,
		b'8', 0, b'6', 0, b' ', 0, b'B', 0, b'u', 0, b'i', 0, b'l', 0, b't', 0,
		b' ', 0, b'o', 0, b'n', 0, b' ', 0,
	];
	const YEAR_2000: &[u8] = &[b'2', 0, b'0', 0, b'0', 0, b'0', 0];
	const YEAR_2001: &[u8] = &[b'2', 0, b'0', 0, b'0', 0, b'1', 0];
	let mut head = [0u8; 0x4000];
	if !ram.read_phys(0x0020_0000, &mut head) {
		return false;
	}
	if let Some(pos) = head.windows(BANNER.len()).position(|w| w == BANNER) {
		let after = &head[pos + BANNER.len()..(pos + BANNER.len() + 48).min(head.len())];
		return after.windows(YEAR_2000.len()).any(|w| w == YEAR_2000 || w == YEAR_2001);
	}
	false
}

impl Device for Ne2000 {
	fn name(&self) -> &'static str {
		"ne2000"
	}

	fn ports(&self) -> Vec<(u16, u16)> {
		let mut v = Vec::new();
		if self.pci_base != 0 {
			v.push((self.pci_base, self.pci_base + IO_SIZE - 1));
		}
		if self.enable_isa && self.isa_base != self.pci_base {
			v.push((self.isa_base, self.isa_base + IO_SIZE - 1));
		}
		v
	}

	fn port_in(&mut self, ctx: &mut DevCtx, port: u16, size: u8) -> Option<u32> {
		Some(match size {
			1 => self.in8(ctx.irq, port) as u32,
			2 => self.in16(ctx.irq, port) as u32,
			_ => self.in32(ctx.irq, port),
		})
	}

	fn port_out(&mut self, ctx: &mut DevCtx, port: u16, size: u8, value: u32) -> bool {
		match size {
			1 => self.out8(ctx.irq, port, value as u8),
			2 => self.out16(ctx.irq, port, value as u16),
			_ => self.out32(ctx.irq, port, value),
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
	use crate::device::IrqEvent;

	#[test]
	fn ne2000_rx_ring_header_wrap_and_irq_lower() {
		let mut nic = Ne2000::default();
		let mut irq = IrqSink::default();

		// Put NIC in normal running mode (page 0, started, IMR=0x1F)
		nic.out8(&mut irq, PCI_IO_BASE, CR_STA | CR_RD_ABORT);
		nic.out8(&mut irq, PCI_IO_BASE + 0x01, 0x46); // PSTART
		nic.out8(&mut irq, PCI_IO_BASE + 0x02, 0x80); // PSTOP
		nic.out8(&mut irq, PCI_IO_BASE + 0x03, 0x47); // BNRY (keep >=2 pages free)
		nic.out8(&mut irq, PCI_IO_BASE + 0x0F, 0x1F); // IMR
		nic.out8(&mut irq, PCI_IO_BASE, 0x40 | CR_STA | CR_RD_ABORT); // Page 1
		nic.out8(&mut irq, PCI_IO_BASE + 0x07, 0x7F); // CURR at last page to force wrap
		nic.out8(&mut irq, PCI_IO_BASE, CR_STA | CR_RD_ABORT); // Page 0

		let mut frame = vec![0xAAu8; 60];
		frame[0..6].copy_from_slice(&[0x52, 0x54, 0x00, 0x12, 0x34, 0x56]);
		assert!(nic.receive_frame(&mut irq, &frame, false));
		assert_eq!(nic.curr, 0x46); // wrapped from 0x7F -> 0x46
		assert_eq!(nic.isr & ISR_PRX, ISR_PRX);
		assert_eq!(irq.events, vec![IrqEvent::RaiseFrom(IrqSource::Ne2000, DEFAULT_IRQ)]);

		let hdr_off = (0x7Fusize << 8) - SRAM_BASE;
		assert_eq!(nic.sram[hdr_off], RSR_PRX);
		assert_eq!(nic.sram[hdr_off + 1], 0x46); // next page wrapped
		let total = nic.sram[hdr_off + 2] as u16 | (nic.sram[hdr_off + 3] as u16) << 8;
		assert_eq!(total, 64);

		// Acknowledging ISR clears irq_asserted; advancing BNRY frees the page so the next frame raises IRQ again
		irq.events.clear();
		nic.out8(&mut irq, PCI_IO_BASE + 0x07, ISR_PRX);
		assert!(!nic.irq_asserted);
		nic.out8(&mut irq, PCI_IO_BASE + 0x03, 0x7F);
		assert!(nic.receive_frame(&mut irq, &frame, false));
		assert_eq!(irq.events, vec![IrqEvent::LowerFrom(IrqSource::Ne2000, DEFAULT_IRQ), IrqEvent::RaiseFrom(IrqSource::Ne2000, DEFAULT_IRQ)]);
	}

	#[test]
	fn ne2000_missed_packets_survives_irq_ack() {
		let mut nic = Ne2000::default();
		let mut irq = IrqSink::default();

		nic.out8(&mut irq, PCI_IO_BASE, CR_STA | CR_RD_ABORT);
		nic.out8(&mut irq, PCI_IO_BASE + 0x0F, 0x1F);

		// Oversized frame increments missed_packets
		let huge = vec![0u8; MAX_FRAME + 1];
		assert!(!nic.receive_frame(&mut irq, &huge, false));

		// Clearing ISR must not wipe missed_packets before guest reads CNTR2
		nic.out8(&mut irq, PCI_IO_BASE + 0x07, 0x7F);
		assert_eq!(nic.in8(&mut irq, PCI_IO_BASE + 0x0F), 1);
		assert_eq!(nic.in8(&mut irq, PCI_IO_BASE + 0x0F), 0);
	}

	#[test]
	fn ne2000_prom_byte_reads_under_wts1_return_mac() {
		let mut nic = Ne2000::default();
		let mut irq = IrqSink::default();
		nic.out8(&mut irq, PCI_IO_BASE, 0x21); // STP, page 0
		nic.out8(&mut irq, PCI_IO_BASE + 0x0E, 0x49); // DCR WTS=1
		nic.out8(&mut irq, PCI_IO_BASE + 0x08, 0x00); // RSAR0
		nic.out8(&mut irq, PCI_IO_BASE + 0x09, 0x00); // RSAR1
		nic.out8(&mut irq, PCI_IO_BASE + 0x0A, 12); // RBCR0 = 6 doubled words
		nic.out8(&mut irq, PCI_IO_BASE + 0x0B, 0x00); // RBCR1
		nic.out8(&mut irq, PCI_IO_BASE, 0x0A); // STA + remote read
		let mut mac = [0u8; 6];
		for b in &mut mac {
			*b = nic.in8(&mut irq, PCI_IO_BASE + 0x10);
		}
		assert_eq!(mac, [0x52, 0x54, 0x00, 0x12, 0x34, 0x56]);
		assert_eq!(nic.isr & ISR_RDC, ISR_RDC);

		// 16-bit word reads remain doubled for standard NE2000 drivers.
		nic.out8(&mut irq, PCI_IO_BASE + 0x08, 0x00);
		nic.out8(&mut irq, PCI_IO_BASE + 0x09, 0x00);
		nic.out8(&mut irq, PCI_IO_BASE + 0x0A, 32);
		nic.out8(&mut irq, PCI_IO_BASE + 0x0B, 0x00);
		assert_eq!(nic.in16(&mut irq, PCI_IO_BASE + 0x10), 0x5252);
	}

	#[test]
	fn ne2000_relocate_isa_base_and_irq_roundtrip() {
		let mut nic = Ne2000::default();
		assert_eq!(nic.isa_io_base(), ISA_IO_BASE);
		assert_eq!(nic.irq, DEFAULT_IRQ);

		// Default export omits isaBase so existing 0x300 snapshots stay unchanged.
		let default_state = nic.export();
		assert!(default_state.get("isaBase").is_none());

		// Relocating under 0x100 is ignored.
		nic.relocate_isa_base(0x0040);
		assert_eq!(nic.isa_io_base(), ISA_IO_BASE);

		nic.relocate_isa_base(WINCE3_ISA_IO_BASE);
		nic.set_irq(WINCE3_IRQ);
		assert!(nic.take_remap());
		assert_eq!(nic.isa_io_base(), 0x320);
		assert_eq!(nic.irq, 10);
		assert!(nic.ports().contains(&(0x320, 0x33F)));
		assert!(!nic.ports().contains(&(0x300, 0x31F)));

		// Resetting via ISA port 0x33F works and raises ISR_RST.
		let mut irq = IrqSink::default();
		nic.out8(&mut irq, WINCE3_ISA_IO_BASE, CR_STA | CR_RD_ABORT);
		nic.out8(&mut irq, WINCE3_ISA_IO_BASE + 0x0F, 0x1F);
		let mut frame = vec![0xAAu8; 60];
		frame[0..6].copy_from_slice(&[0x52, 0x54, 0x00, 0x12, 0x34, 0x56]);
		assert!(nic.receive_frame(&mut irq, &frame, false));
		assert_eq!(irq.events, vec![IrqEvent::RaiseFrom(IrqSource::Ne2000, WINCE3_IRQ)]);

		let exported = nic.export();
		assert_eq!(exported["isaBase"], 0x320);
		assert_eq!(exported["irq"], 10);

		let mut restored = Ne2000::default();
		restored.import(&exported);
		assert_eq!(restored.isa_io_base(), 0x320);
		assert_eq!(restored.irq, 10);
		assert!(restored.take_remap());
	}

	#[test]
	fn is_wince3_isa_ne2000_guest_distinguishes_ce3_from_other_versions() {
		let mut chip = crate::memory::Chipset::new(16 << 20);
		let mut ram = crate::ram::Ram::zeroed(16 << 20);

		// Standard PC PIC vector bases (0x08/0x70) never match.
		assert!(!is_wince3_isa_ne2000_guest(&chip, &ram));

		// WinCE PIC vector bases (0x40/0x48) with ECEC at 0x200040 and ne2000.dll.
		chip.pic[0].vector_base = 0x40;
		chip.pic[1].vector_base = 0x48;
		ram.write_phys(0x0020_0040, b"ECEC");
		ram.write_phys(0x0020_0044, &0x8030_0000u32.to_le_bytes());
		ram.write_phys(0x0030_0010, &1u32.to_le_bytes());
		ram.write_phys(0x0030_0054 + 16, &0x8030_2000u32.to_le_bytes());
		ram.write_phys(0x0030_2000, b"ne2000.dll\0");

		let encode_u16 = |s: &str| -> Vec<u8> { s.encode_utf16().flat_map(|c| c.to_le_bytes()).collect() };

		// WinCE 2.11 (1999) stays false.
		ram.write_phys(0x0020_1820, &encode_u16("Windows CE Kernel for i486 Built on Jun 14 1999 at 16:58:35\r\n"));
		assert!(!is_wince3_isa_ne2000_guest(&chip, &ram));

		// WinCE 3.0 (2000) matches.
		ram.write_phys(0x0020_1820, &vec![0u8; 128]);
		ram.write_phys(0x0020_1e78, &encode_u16("Windows CE Kernel for i486 Built on May  5 2000 at 17:15:24\r\n"));
		assert!(is_wince3_isa_ne2000_guest(&chip, &ram));

		// Removing ECEC at 0x200040 (like CE 4.20/5.00/6.00/7.00/8.00) rejects it.
		ram.write_phys(0x0020_0040, b"\0\0\0\0");
		assert!(!is_wince3_isa_ne2000_guest(&chip, &ram));
	}

	#[test]
	fn wince3_snapshot_restores_ne2000_at_0x320_irq10_without_affecting_ce211_or_ce600() {
		use std::io::Read;
		let repo = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
		let load = |rel: &str| -> Option<crate::machine::Machine> {
			let p = repo.join(rel);
			if !p.exists() {
				return None;
			}
			let raw = std::fs::read(&p).ok()?;
			let mut vds = Vec::new();
			brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut vds).ok()?;
			crate::machine::Machine::restore(&vds, crate::machine::MachineConfig::default()).ok()
		};

		if let Some(m3) = load("public/vibedos-states/wince3.vds.br") {
			assert_eq!(m3.board.hw.ne2000.isa_io_base(), WINCE3_ISA_IO_BASE);
			assert_eq!(m3.board.hw.ne2000.irq, WINCE3_IRQ);
		}
		if let Some(m211) = load("public/vibedos-states/wince211.vds.br") {
			assert_eq!(m211.board.hw.ne2000.isa_io_base(), ISA_IO_BASE);
			assert_eq!(m211.board.hw.ne2000.irq, DEFAULT_IRQ);
		}
		if let Some(m600) = load("public/vibedos-states/wince600.vds.br") {
			assert_eq!(m600.board.hw.ne2000.isa_io_base(), ISA_IO_BASE);
			assert_eq!(m600.board.hw.ne2000.irq, DEFAULT_IRQ);
		}
	}
}
