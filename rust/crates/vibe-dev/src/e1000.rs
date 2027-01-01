//! Intel 82540EM Gigabit Ethernet controller (PCI 8086:100E rev 03 at 00:03.0, subsystem
//! 1AF4:1100, BAR0 128 KiB MMIO at 0xFEBA0000, BAR1 64-byte I/O window at 0xC400, IRQ 11).
//! Port of src/dos/e1000.ts: 64-word Microwire EEPROM (EECD bit-bang + EERD), M88E1011 PHY
//! (MDIC), legacy and extended TX descriptors with IPv4/TCP/UDP checksum offload and TCP
//! segmentation (TSO/LSO), legacy RX descriptors with exact/multicast/broadcast filtering,
//! clear-on-read statistics, ICR/ICS/IMS/IMC interrupts, and snapshot state.

use serde_json::{Value, json};

use crate::device::{DevCtx, Device, IrqSink, IrqSource, PhysMem, jbytes};
use crate::snapshot::{b64, flag, num};

pub const VENDOR_ID: u16 = 0x8086;
pub const DEVICE_ID: u16 = 0x100E;
pub const REVISION_ID: u8 = 0x03;
pub const SUBSYSTEM_VENDOR_ID: u16 = 0x1AF4;
pub const SUBSYSTEM_ID: u16 = 0x1100;
pub const DEFAULT_MMIO_BASE: u32 = 0xFEBA_0000;
pub const MMIO_SIZE: u32 = 0x2_0000;
pub const DEFAULT_IO_BASE: u16 = 0xC400;
pub const IO_SIZE: u16 = 0x40;
pub const DEFAULT_IRQ: u8 = 11;
pub const PCI_SLOT: u8 = 3;

const CTRL: u32 = 0x0000;
const STATUS: u32 = 0x0008;
const EECD: u32 = 0x0010;
const EERD: u32 = 0x0014;
const MDIC: u32 = 0x0020;
const ICR: u32 = 0x00C0;
const ICS: u32 = 0x00C8;
const IMS: u32 = 0x00D0;
const IMC: u32 = 0x00D8;
const RCTL: u32 = 0x0100;
const TCTL: u32 = 0x0400;
const LEDCTL: u32 = 0x0E00;
const PBA: u32 = 0x1000;
const RDBAL: u32 = 0x2800;
const RDBAH: u32 = 0x2804;
const RDLEN: u32 = 0x2808;
const RDH: u32 = 0x2810;
const RDT: u32 = 0x2818;
const TDBAL: u32 = 0x3800;
const TDBAH: u32 = 0x3804;
const TDLEN: u32 = 0x3808;
const TDH: u32 = 0x3810;
const TDT: u32 = 0x3818;
const STATS_START: u32 = 0x4000;
const STATS_END: u32 = 0x4100;
const MTA: u32 = 0x5200;
const RA: u32 = 0x5400;

const MPC: u32 = 0x4010;
const GPRC: u32 = 0x4074;
const BPRC: u32 = 0x4078;
const MPRC: u32 = 0x407C;
const GPTC: u32 = 0x4080;
const GORCL: u32 = 0x4088;
const GOTCL: u32 = 0x4090;
const RNBC: u32 = 0x40A0;
const ROC: u32 = 0x40AC;
const TORL: u32 = 0x40C0;
const TOTL: u32 = 0x40C8;
const TPR: u32 = 0x40D0;
const TPT: u32 = 0x40D4;
const MPTC: u32 = 0x40F0;
const BPTC: u32 = 0x40F4;

const CTRL_SLU: u32 = 1 << 6;
const CTRL_RST: u32 = 1 << 26;
const CTRL_PHY_RST: u32 = 1 << 31;

const STATUS_LINK_UP: u32 = 0x8008_0783;

const EECD_SK: u32 = 0x01;
const EECD_CS: u32 = 0x02;
const EECD_DI: u32 = 0x04;
const EECD_DO: u32 = 0x08;
const EECD_GNT: u32 = 0x80;
const EECD_PRES: u32 = 0x100;

const EERD_START: u32 = 0x01;
const EERD_DONE: u32 = 0x10;

const MDIC_OP_WRITE: u32 = 0x0400_0000;
const MDIC_OP_READ: u32 = 0x0800_0000;
const MDIC_READY: u32 = 0x1000_0000;
const MDIC_INT_EN: u32 = 0x2000_0000;
const MDIC_ERROR: u32 = 0x4000_0000;

pub const ICR_TXDW: u32 = 0x01;
pub const ICR_TXQE: u32 = 0x02;
pub const ICR_LSC: u32 = 0x04;
pub const ICR_RXDMT0: u32 = 0x10;
pub const ICR_RXO: u32 = 0x40;
pub const ICR_RXT0: u32 = 0x80;
const ICR_MDAC: u32 = 0x200;

const RCTL_EN: u32 = 1 << 1;
const RCTL_UPE: u32 = 1 << 3;
const RCTL_MPE: u32 = 1 << 4;
const RCTL_LPE: u32 = 1 << 5;
const RCTL_BAM: u32 = 1 << 15;
const RCTL_BSEX: u32 = 1 << 25;
const RCTL_SECRC: u32 = 1 << 26;

const TCTL_EN: u32 = 1 << 1;

const TXD_CMD_EOP: u8 = 0x01;
const TXD_CMD_IC: u8 = 0x04;
const TXD_CMD_TSE: u8 = 0x04;
const TXD_CMD_RS: u8 = 0x08;
const TXD_CMD_RPS: u8 = 0x10;
const TXD_CMD_DEXT: u8 = 0x20;
const TXD_STA_DD: u8 = 0x01;
const TXD_POPTS_IXSM: u8 = 0x01;
const TXD_POPTS_TXSM: u8 = 0x02;
const TUCMD_TCP: u8 = 0x01;
const TUCMD_IP: u8 = 0x02;

const RXD_STA_DD: u8 = 0x01;
const RXD_STA_EOP: u8 = 0x02;
const RXD_STA_IXSM: u8 = 0x04;

const MIN_FRAME: usize = 60;
const MAX_FRAME: usize = 1522;
const MAX_LONG_FRAME: usize = 16384;
const TX_BUF_SIZE: usize = 0x10000 + 0x400;

const EEPROM_TEMPLATE: [u16; 64] = [
	0x0000, 0x0000, 0x0000, 0x0000, 0xFFFF, 0x0000, 0x0000, 0x0000,
	0x3000, 0x1000, 0x6403, SUBSYSTEM_ID, SUBSYSTEM_VENDOR_ID, DEVICE_ID, VENDOR_ID, 0x3040,
	0x0008, 0x2000, 0x7E14, 0x0048, 0x1000, 0x00D8, 0x0000, 0x2700,
	0x6CC9, 0x3150, 0x0722, 0x040B, 0x0984, 0x0000, 0xC000, 0x0706,
	0x1008, 0x0000, 0x0F04, 0x7FFF, 0x4D01, 0xFFFF, 0xFFFF, 0xFFFF,
	0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF,
	0x0100, 0x4000, 0x121C, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF,
	0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0x0000,
];

const PHY_DEFAULTS: [(usize, u16); 13] = [
	(0x00, 0x1140),
	(0x01, 0x796D),
	(0x02, 0x0141),
	(0x03, 0x0C20),
	(0x04, 0x0DE1),
	(0x05, 0x45E1),
	(0x06, 0x0001),
	(0x09, 0x0E00),
	(0x0A, 0x3C00),
	(0x0F, 0x3000),
	(0x10, 0x0360),
	(0x11, 0xAC00),
	(0x14, 0x0C60),
];

fn fold(mut sum: u32) -> u16 {
	while sum > 0xFFFF {
		sum = (sum & 0xFFFF) + (sum >> 16);
	}
	sum as u16
}

fn sum16(buf: &[u8], start: usize, end: usize) -> u32 {
	let mut sum = 0u32;
	let mut i = start;
	while i + 1 < end {
		sum += ((buf[i] as u32) << 8) | (buf[i + 1] as u32);
		i += 2;
	}
	if i < end {
		sum += (buf[i] as u32) << 8;
	}
	sum
}

fn insert_checksum(buf: &mut [u8], len: usize, start: usize, at: usize, end: usize) {
	let stop = if end > 0 { len.min(end) } else { len };
	if at + 1 >= len || start >= stop {
		return;
	}
	let c = !fold(sum16(buf, start, stop));
	buf[at] = (c >> 8) as u8;
	buf[at + 1] = c as u8;
}

fn rd16be(b: &[u8], o: usize) -> u16 {
	((b[o] as u16) << 8) | (b[o + 1] as u16)
}

fn wr16be(b: &mut [u8], o: usize, v: u16) {
	b[o] = (v >> 8) as u8;
	b[o + 1] = v as u8;
}

fn wr32be(b: &mut [u8], o: usize, v: u32) {
	b[o] = (v >> 24) as u8;
	b[o + 1] = (v >> 16) as u8;
	b[o + 2] = (v >> 8) as u8;
	b[o + 3] = v as u8;
}

#[derive(Clone, Copy, Debug, Default)]
struct TxContext {
	ipcss: u8,
	ipcso: u8,
	ipcse: u16,
	tucss: u8,
	tucso: u8,
	tucse: u16,
	paylen: u32,
	tucmd: u8,
	hdrlen: u8,
	mss: u16,
}

pub struct E1000Nic {
	pub mac: [u8; 6],
	pub eeprom: [u16; 64],
	pub irq: u8,
	pub mmio_base: u32,
	pub io_base: u16,
	remapped: bool,

	regs: Vec<u32>,
	phy: [u16; 32],
	io_addr: u32,

	ee_val_in: u16,
	ee_bits_in: u32,
	ee_out_pos: i32,
	ee_reading: bool,
	ee_last_eecd: u32,

	ctx: TxContext,
	tx_buf: Vec<u8>,
	seg_buf: Vec<u8>,
	tx_len: usize,
	tx_popts: u8,
	tx_tse: bool,
	tx_legacy_cso: u8,
	tx_legacy_css: u8,
	tx_legacy_ic: bool,
	rx_scratch: Vec<u8>,
	rx_irq_deferred: bool,
	irq_asserted: bool,
	in_tx: bool,

	/// Transmitted Ethernet frames (not looped back), oldest first.
	pub tx_frames: Vec<Vec<u8>>,
	/// Times onRxIrq would have fired.
	pub rx_irq_wakes: u32,
	/// Times onRxRingFreed would have fired.
	pub rx_ring_freed: u32,
}

impl Default for E1000Nic {
	fn default() -> Self {
		Self::new([0x52, 0x54, 0x00, 0x12, 0x34, 0x56], DEFAULT_MMIO_BASE, DEFAULT_IO_BASE, DEFAULT_IRQ)
	}
}

impl E1000Nic {
	pub fn new(mac: [u8; 6], mmio_base: u32, io_base: u16, irq: u8) -> E1000Nic {
		let mut nic = E1000Nic {
			mac,
			eeprom: [0; 64],
			irq: irq & 0x0F,
			mmio_base,
			io_base: io_base & 0xFFC0,
			remapped: false,
			regs: vec![0; (MMIO_SIZE >> 2) as usize],
			phy: [0; 32],
			io_addr: 0,
			ee_val_in: 0,
			ee_bits_in: 0,
			ee_out_pos: 0,
			ee_reading: false,
			ee_last_eecd: 0,
			ctx: TxContext::default(),
			tx_buf: vec![0; TX_BUF_SIZE],
			seg_buf: vec![0; MAX_LONG_FRAME + 256],
			tx_len: 0,
			tx_popts: 0,
			tx_tse: false,
			tx_legacy_cso: 0,
			tx_legacy_css: 0,
			tx_legacy_ic: false,
			rx_scratch: vec![0; MAX_LONG_FRAME + 4],
			rx_irq_deferred: false,
			irq_asserted: false,
			in_tx: false,
			tx_frames: Vec::new(),
			rx_irq_wakes: 0,
			rx_ring_freed: 0,
		};
		nic.build_eeprom();
		nic.reset();
		nic
	}

	fn build_eeprom(&mut self) {
		self.eeprom = EEPROM_TEMPLATE;
		self.eeprom[0] = self.mac[0] as u16 | ((self.mac[1] as u16) << 8);
		self.eeprom[1] = self.mac[2] as u16 | ((self.mac[3] as u16) << 8);
		self.eeprom[2] = self.mac[4] as u16 | ((self.mac[5] as u16) << 8);
		let sum: u32 = self.eeprom[..63].iter().map(|&w| w as u32).sum();
		self.eeprom[63] = (0xBABAu32.wrapping_sub(sum)) as u16;
	}

	pub fn reset(&mut self) {
		self.regs.fill(0);
		self.regs[(CTRL >> 2) as usize] = 0x0014_0240;
		self.regs[(STATUS >> 2) as usize] = STATUS_LINK_UP;
		self.regs[(LEDCTL >> 2) as usize] = 0x0706_8302;
		self.regs[(PBA >> 2) as usize] = 0x0010_0030;
		self.regs[(RA >> 2) as usize] = u32::from_le_bytes([self.mac[0], self.mac[1], self.mac[2], self.mac[3]]);
		self.regs[((RA + 4) >> 2) as usize] = (self.mac[4] as u32) | ((self.mac[5] as u32) << 8) | 0x8000_0000;
		self.phy = [0; 32];
		for (r, v) in PHY_DEFAULTS {
			self.phy[r] = v;
		}
		self.ee_val_in = 0;
		self.ee_bits_in = 0;
		self.ee_out_pos = 0;
		self.ee_reading = false;
		self.ee_last_eecd = 0;
		self.ctx = TxContext::default();
		self.tx_len = 0;
		self.tx_popts = 0;
		self.tx_tse = false;
		self.tx_legacy_ic = false;
		self.rx_irq_deferred = false;
		self.irq_asserted = false;
	}

	pub fn relocate_mmio(&mut self, new_base: u32) {
		let next = new_base & !(MMIO_SIZE - 1);
		if next < 0x10_0000 || next == self.mmio_base {
			return;
		}
		self.mmio_base = next;
		self.remapped = true;
	}

	pub fn relocate_io(&mut self, new_base: u16) {
		let next = new_base & 0xFFC0;
		if next < 0x100 || next == self.io_base {
			return;
		}
		self.io_base = next;
		self.remapped = true;
	}

	fn set_cause(&mut self, irq: &mut IrqSink, cause: u32, defer: bool) -> bool {
		let ims = self.regs[(IMS >> 2) as usize];
		let prev = self.regs[(ICR >> 2) as usize];
		self.regs[(ICR >> 2) as usize] = prev | cause;
		if (cause & ims & !prev) == 0 {
			return false;
		}
		if defer {
			self.rx_irq_deferred = true;
			return false;
		}
		self.irq_asserted = true;
		irq.raise_from(IrqSource::E1000, self.irq);
		true
	}

	fn sync_irq(&mut self, irq: &mut IrqSink) {
		let want = (self.regs[(ICR >> 2) as usize] & self.regs[(IMS >> 2) as usize]) != 0;
		if want && !self.irq_asserted {
			self.irq_asserted = true;
			irq.raise_from(IrqSource::E1000, self.irq);
		} else if !want && self.irq_asserted {
			self.irq_asserted = false;
			irq.lower_from(IrqSource::E1000, self.irq);
		}
	}

	fn pulse_if_pending(&mut self, irq: &mut IrqSink) -> bool {
		if (self.regs[(ICR >> 2) as usize] & self.regs[(IMS >> 2) as usize]) == 0 {
			return false;
		}
		self.irq_asserted = true;
		irq.raise_from(IrqSource::E1000, self.irq);
		true
	}

	pub fn flush_rx_irq(&mut self, irq: &mut IrqSink) {
		let deferred = self.rx_irq_deferred;
		self.rx_irq_deferred = false;
		if self.pulse_if_pending(irq) && deferred {
			self.rx_irq_wakes += 1;
		}
	}

	pub fn read32(&mut self, offset: u32) -> u32 {
		let off = offset & (MMIO_SIZE - 4);
		let idx = (off >> 2) as usize;
		match off {
			ICR => {
				let v = self.regs[idx];
				self.regs[idx] = 0;
				return v;
			}
			EECD => return self.read_eecd(),
			_ => {}
		}
		if (STATS_START..STATS_END).contains(&off) {
			let v = self.regs[idx];
			self.regs[idx] = 0;
			return v;
		}
		self.regs[idx]
	}

	fn write_partial(&mut self, ctx: &mut DevCtx, offset: u32, val: u32, mask: u32, shift: u32) {
		let off = offset & (MMIO_SIZE - 4);
		if matches!(off, ICR | ICS | IMS | IMC) {
			self.write32(ctx, off, val << shift);
			return;
		}
		let cur = if off == EECD { self.ee_last_eecd } else { self.regs[(off >> 2) as usize] };
		self.write32(ctx, off, (cur & !(mask << shift)) | (val << shift));
	}

	pub fn write32(&mut self, ctx: &mut DevCtx, offset: u32, v: u32) {
		let off = offset & (MMIO_SIZE - 4);
		let idx = (off >> 2) as usize;
		match off {
			CTRL => {
				if v & CTRL_RST != 0 {
					let was = self.irq_asserted;
					self.reset();
					if was {
						ctx.irq.lower_from(IrqSource::E1000, self.irq);
					}
					return;
				}
				// STATUS already reports STATUS_LINK_UP; avoid a spurious synchronous ICR_LSC
				// storm in e1G5132e.sys before it sets its software interrupts-enabled flag.
				self.regs[idx] = v & !(CTRL_RST | CTRL_PHY_RST);
				return;
			}
			STATUS => return,
			EECD => {
				self.write_eecd(v);
				return;
			}
			EERD => {
				if v & EERD_START != 0 {
					let addr = ((v >> 8) & 0xFF) as usize;
					let data = if addr < 64 { self.eeprom[addr] as u32 } else { 0xFFFF };
					self.regs[idx] = (data << 16) | ((addr as u32) << 8) | EERD_DONE;
				} else {
					self.regs[idx] = v & !EERD_DONE;
				}
				return;
			}
			MDIC => {
				self.write_mdic(ctx.irq, v);
				return;
			}
			ICR => {
				self.regs[idx] &= !v;
				self.sync_irq(ctx.irq);
				return;
			}
			ICS => {
				self.set_cause(ctx.irq, v, false);
				return;
			}
			IMS => {
				self.regs[idx] |= v;
				self.pulse_if_pending(ctx.irq);
				return;
			}
			IMC => {
				self.regs[(IMS >> 2) as usize] &= !v;
				self.sync_irq(ctx.irq);
				return;
			}
			RCTL => {
				let prev = self.regs[idx];
				self.regs[idx] = v;
				if v & RCTL_EN != 0 && prev & RCTL_EN == 0 {
					self.rx_ring_freed += 1;
				}
				return;
			}
			RDLEN | TDLEN => {
				self.regs[idx] = v & 0xF_FF80;
				return;
			}
			RDH | TDH => {
				self.regs[idx] = v & 0xFFFF;
				return;
			}
			RDT => {
				self.regs[idx] = v & 0xFFFF;
				self.rx_ring_freed += 1;
				return;
			}
			TDT => {
				self.regs[idx] = v & 0xFFFF;
				self.process_tx(ctx);
				return;
			}
			TCTL => {
				self.regs[idx] = v;
				if v & TCTL_EN != 0 {
					self.process_tx(ctx);
				}
				return;
			}
			_ => {}
		}
		if (STATS_START..STATS_END).contains(&off) {
			return;
		}
		self.regs[idx] = v;
	}

	fn read_eecd(&self) -> u32 {
		let mut v = (self.ee_last_eecd & !EECD_DO) | EECD_PRES | EECD_GNT;
		if !self.ee_reading {
			v |= EECD_DO;
		} else {
			let pos = self.ee_out_pos as u32;
			let word = self.eeprom[((pos >> 4) & 0x3F) as usize];
			if ((word >> (15 - (pos & 0xF))) & 1) != 0 {
				v |= EECD_DO;
			}
		}
		v
	}

	fn write_eecd(&mut self, v: u32) {
		let prev = self.ee_last_eecd;
		self.ee_last_eecd = v & !EECD_DO;
		if v & EECD_CS == 0 {
			return;
		}
		if prev & EECD_CS == 0 {
			self.ee_val_in = 0;
			self.ee_bits_in = 0;
			self.ee_out_pos = 0;
			self.ee_reading = false;
		}
		if (v ^ prev) & EECD_SK == 0 {
			return;
		}
		if v & EECD_SK == 0 {
			self.ee_out_pos = self.ee_out_pos.wrapping_add(1);
			return;
		}
		self.ee_val_in = (self.ee_val_in << 1) | if v & EECD_DI != 0 { 1 } else { 0 };
		self.ee_bits_in += 1;
		if self.ee_bits_in == 9 && !self.ee_reading {
			self.ee_out_pos = (((self.ee_val_in & 0x3F) as i32) << 4) - 1;
			self.ee_reading = ((self.ee_val_in >> 6) & 7) == 6;
		}
	}

	fn write_mdic(&mut self, irq: &mut IrqSink, v: u32) {
		let reg = ((v >> 16) & 0x1F) as usize;
		let phy_addr = (v >> 21) & 0x1F;
		let data = (v & 0xFFFF) as u16;
		let mut result = v & 0x0FFF_FFFF;
		if phy_addr != 1 {
			result |= MDIC_ERROR;
		} else if v & MDIC_OP_READ != 0 {
			let d = self.phy[reg] as u32;
			result = (result & !0xFFFF) | d;
		} else if v & MDIC_OP_WRITE != 0 {
			self.write_phy(irq, reg, data);
		}
		self.regs[(MDIC >> 2) as usize] = result | MDIC_READY;
		if v & MDIC_INT_EN != 0 {
			self.set_cause(irq, ICR_MDAC, false);
		}
	}

	fn write_phy(&mut self, _irq: &mut IrqSink, reg: usize, data: u16) {
		if reg == 0x00 {
			// PHY reset / autoneg restart completes immediately while link stays up; avoid
			// a synchronous ICR_LSC storm while drivers such as e1G5132e.sys mask ISR entry.
			self.phy[0] = data & !0x8200;
			if data & 0x8200 != 0 {
				self.phy[1] |= 0x0024;
			}
			return;
		}
		if matches!(reg, 0x01 | 0x02 | 0x03 | 0x05 | 0x0A | 0x11) {
			return;
		}
		self.phy[reg] = data;
	}

	fn stat(&mut self, off: u32, n: u32) {
		let idx = (off >> 2) as usize;
		self.regs[idx] = self.regs[idx].wrapping_add(n);
	}

	fn stat64(&mut self, off: u32, n: u32) {
		let idx = (off >> 2) as usize;
		let (lo, carry) = self.regs[idx].overflowing_add(n);
		self.regs[idx] = lo;
		if carry {
			self.regs[idx + 1] = self.regs[idx + 1].wrapping_add(1);
		}
	}

	fn accepts_frame(&self, frame: &[u8]) -> bool {
		let rctl = self.regs[(RCTL >> 2) as usize];
		if frame.len() < 6 {
			return false;
		}
		let is_group = frame[0] & 1 != 0;
		if is_group {
			let is_broadcast = frame[0..6] == [0xFF; 6];
			if is_broadcast {
				return rctl & RCTL_BAM != 0 || rctl & RCTL_MPE != 0;
			}
			if rctl & RCTL_MPE != 0 {
				return true;
			}
			let shift = [4, 3, 2, 0][((rctl >> 12) & 3) as usize];
			let hash = ((((frame[5] as u32) << 8) | (frame[4] as u32)) >> shift) & 0xFFF;
			return (self.regs[(MTA >> 2) as usize + (hash >> 5) as usize] >> (hash & 31)) & 1 != 0;
		}
		if rctl & RCTL_UPE != 0 {
			return true;
		}
		let lo = u32::from_le_bytes([frame[0], frame[1], frame[2], frame[3]]);
		let hi = (frame[4] as u32) | ((frame[5] as u32) << 8);
		let ra_idx = (RA >> 2) as usize;
		for i in 0..16 {
			let rah = self.regs[ra_idx + i * 2 + 1];
			if rah & 0x8000_0000 == 0 {
				continue;
			}
			if self.regs[ra_idx + i * 2] == lo && (rah & 0xFFFF) == hi {
				return true;
			}
		}
		false
	}

	fn rx_buffer_size(rctl: u32) -> usize {
		let bsize = (rctl >> 16) & 3;
		if rctl & RCTL_BSEX != 0 {
			match bsize {
				1 => 16384,
				2 => 8192,
				3 => 4096,
				_ => 2048,
			}
		} else {
			match bsize {
				0 => 2048,
				1 => 1024,
				2 => 512,
				_ => 256,
			}
		}
	}

	pub fn receive_frame(&mut self, ctx: &mut DevCtx, frame: &[u8], defer_irq: bool) -> bool {
		let rctl = self.regs[(RCTL >> 2) as usize];
		if rctl & RCTL_EN == 0 {
			return false;
		}
		if !self.accepts_frame(frame) {
			return true;
		}
		let max_len = if rctl & RCTL_LPE != 0 { MAX_LONG_FRAME } else { MAX_FRAME };
		if frame.len() > max_len {
			self.stat(ROC, 1);
			return true;
		}
		let n = (self.regs[(RDLEN >> 2) as usize] >> 4) as usize;
		let rdh = self.regs[(RDH >> 2) as usize] as usize;
		let rdt = self.regs[(RDT >> 2) as usize] as usize;
		if n == 0 || rdh >= n || rdt >= n || self.regs[(RDBAH >> 2) as usize] != 0 {
			return false;
		}

		let len = frame.len().max(MIN_FRAME);
		let total = len + if rctl & RCTL_SECRC != 0 { 0 } else { 4 };
		self.rx_scratch[..frame.len()].copy_from_slice(frame);
		self.rx_scratch[frame.len()..total].fill(0);

		let buf_size = Self::rx_buffer_size(rctl);
		let needed = total.div_ceil(buf_size);
		let avail = (rdt + n - rdh) % n;
		if avail < needed {
			self.stat(RNBC, 1);
			self.stat(MPC, 1);
			self.set_cause(ctx.irq, ICR_RXO, defer_irq);
			return false;
		}

		let base = self.regs[(RDBAL >> 2) as usize] & !0xF;
		let mut head = rdh;
		let mut done = 0usize;
		while done < total {
			let desc_addr = base.wrapping_add((head * 16) as u32);
			let buf_addr = ctx.mem.r32(desc_addr);
			let buf_hi = ctx.mem.r32(desc_addr.wrapping_add(4));
			let chunk = buf_size.min(total - done);
			if buf_hi == 0 && buf_addr != 0 {
				for i in 0..chunk {
					ctx.mem.w8(buf_addr.wrapping_add(i as u32), self.rx_scratch[done + i]);
				}
			}
			done += chunk;
			let sta = RXD_STA_DD | RXD_STA_IXSM | if done >= total { RXD_STA_EOP } else { 0 };
			ctx.mem.w8(desc_addr.wrapping_add(8), chunk as u8);
			ctx.mem.w8(desc_addr.wrapping_add(9), (chunk >> 8) as u8);
			ctx.mem.w8(desc_addr.wrapping_add(10), 0);
			ctx.mem.w8(desc_addr.wrapping_add(11), 0);
			ctx.mem.w8(desc_addr.wrapping_add(12), sta);
			ctx.mem.w8(desc_addr.wrapping_add(13), 0);
			ctx.mem.w8(desc_addr.wrapping_add(14), 0);
			ctx.mem.w8(desc_addr.wrapping_add(15), 0);
			head = (head + 1) % n;
		}
		self.regs[(RDH >> 2) as usize] = head as u32;

		self.stat(GPRC, 1);
		self.stat(TPR, 1);
		self.stat64(GORCL, total as u32);
		self.stat64(TORL, total as u32);
		if frame[0] & 1 != 0 {
			self.stat(if frame[0] == 0xFF && frame[1] == 0xFF { BPRC } else { MPRC }, 1);
		}

		let mut cause = ICR_RXT0;
		let left = avail - needed;
		if left <= (n >> (((rctl >> 8) & 3) + 1)) {
			cause |= ICR_RXDMT0;
		}
		if self.set_cause(ctx.irq, cause, defer_irq) {
			self.rx_irq_wakes += 1;
		}
		true
	}

	fn process_tx(&mut self, ctx: &mut DevCtx) {
		if self.in_tx {
			return;
		}
		if self.regs[(TCTL >> 2) as usize] & TCTL_EN == 0 {
			return;
		}
		let n = (self.regs[(TDLEN >> 2) as usize] >> 4) as usize;
		if n == 0 || self.regs[(TDBAH >> 2) as usize] != 0 {
			return;
		}
		let base = self.regs[(TDBAL >> 2) as usize] & !0xF;
		let mut head = self.regs[(TDH >> 2) as usize] as usize;
		let tail = self.regs[(TDT >> 2) as usize] as usize;
		if head >= n || tail >= n {
			return;
		}
		self.in_tx = true;
		let mut processed = 0usize;
		while head != tail && processed < n {
			let desc_addr = base.wrapping_add((head * 16) as u32);
			let mut desc = [0u8; 16];
			ctx.mem.read(desc_addr, &mut desc);
			let cmd = desc[11];
			self.handle_tx_descriptor(ctx, &desc, cmd);
			if cmd & (TXD_CMD_RS | TXD_CMD_RPS) != 0 {
				ctx.mem.w8(desc_addr.wrapping_add(12), TXD_STA_DD);
			}
			head = (head + 1) % n;
			processed += 1;
		}
		self.in_tx = false;
		self.regs[(TDH >> 2) as usize] = head as u32;
		if processed > 0 && !self.set_cause(ctx.irq, ICR_TXDW | ICR_TXQE, false) {
			self.pulse_if_pending(ctx.irq);
		}
	}

	fn handle_tx_descriptor(&mut self, ctx: &mut DevCtx, d: &[u8; 16], cmd: u8) {
		let u16_at = |o: usize| u16::from_le_bytes([d[o], d[o + 1]]);
		let u32_at = |o: usize| u32::from_le_bytes([d[o], d[o + 1], d[o + 2], d[o + 3]]);

		if cmd & TXD_CMD_DEXT == 0 {
			let len = u16_at(8) as usize;
			if self.tx_len == 0 {
				self.tx_legacy_ic = cmd & TXD_CMD_IC != 0;
				self.tx_legacy_cso = d[10];
				self.tx_legacy_css = d[13];
				self.tx_tse = false;
				self.tx_popts = 0;
			}
			self.append_tx(&ctx.mem, u32_at(0), u32_at(4), len);
			if cmd & TXD_CMD_EOP != 0 {
				let pkt_len = self.tx_len;
				if self.tx_legacy_ic {
					insert_checksum(&mut self.tx_buf, pkt_len, self.tx_legacy_css as usize, self.tx_legacy_cso as usize, 0);
				}
				let frame = self.tx_buf[..pkt_len].to_vec();
				self.emit(ctx, &frame);
				self.tx_len = 0;
			}
			return;
		}
		let dtyp = (d[10] >> 4) & 0xF;
		if dtyp == 0 {
			self.ctx = TxContext {
				ipcss: d[0],
				ipcso: d[1],
				ipcse: u16_at(2),
				tucss: d[4],
				tucso: d[5],
				tucse: u16_at(6),
				paylen: u32_at(8) & 0xF_FFFF,
				tucmd: d[11],
				hdrlen: d[13],
				mss: u16_at(14),
			};
			return;
		}
		if dtyp != 1 {
			return;
		}
		if self.tx_len == 0 {
			self.tx_popts = d[13];
			self.tx_tse = cmd & TXD_CMD_TSE != 0;
			self.tx_legacy_ic = false;
		}
		self.append_tx(&ctx.mem, u32_at(0), u32_at(4), (u32_at(8) & 0xF_FFFF) as usize);
		if cmd & TXD_CMD_EOP == 0 {
			return;
		}
		if self.tx_tse {
			self.send_segmented(ctx);
		} else {
			let pkt_len = self.tx_len;
			let mut pkt = self.tx_buf[..pkt_len].to_vec();
			self.apply_checksums(&mut pkt, pkt_len, false);
			self.emit(ctx, &pkt);
		}
		self.tx_len = 0;
	}

	fn append_tx(&mut self, mem: &PhysMem, addr_lo: u32, addr_hi: u32, len: usize) {
		if len == 0 || addr_hi != 0 {
			return;
		}
		let room = TX_BUF_SIZE - self.tx_len;
		let n = len.min(room);
		mem.read(addr_lo, &mut self.tx_buf[self.tx_len..self.tx_len + n]);
		self.tx_len += n;
	}

	fn apply_checksums(&self, pkt: &mut [u8], len: usize, ipv4: bool) {
		let c = self.ctx;
		if self.tx_popts & TXD_POPTS_IXSM != 0 && (ipv4 || c.tucmd & TUCMD_IP != 0) {
			let end = if c.ipcse > 0 { c.ipcse as usize + 1 } else { 0 };
			insert_checksum(pkt, len, c.ipcss as usize, c.ipcso as usize, end);
		}
		if self.tx_popts & TXD_POPTS_TXSM != 0 {
			let end = if c.tucse > 0 { c.tucse as usize + 1 } else { 0 };
			insert_checksum(pkt, len, c.tucss as usize, c.tucso as usize, end);
		}
	}

	fn send_segmented(&mut self, ctx: &mut DevCtx) {
		let c = self.ctx;
		let hdr = c.hdrlen as usize;
		let total = self.tx_len;
		let mss = c.mss as usize;
		if hdr == 0 || mss == 0 || hdr > total || hdr + mss > self.seg_buf.len() {
			let mut pkt = self.tx_buf[..total].to_vec();
			self.apply_checksums(&mut pkt, total, false);
			self.emit(ctx, &pkt);
			return;
		}
		let is_ipv4 = c.tucmd & TUCMD_IP != 0;
		let is_tcp = c.tucmd & TUCMD_TCP != 0;
		let ipcss = c.ipcss as usize;
		let tucss = c.tucss as usize;
		let tucso = c.tucso as usize;
		let ipcso = c.ipcso as usize;
		// Reject malformed TSO/LSO context offsets before indexing tx_buf/seg_buf
		// or subtracting the 40-byte IPv6 header length.
		let ip_need = if is_ipv4 { ipcss + 6 } else { ipcss + 40 };
		let l4_need = if is_tcp { tucss + 14 } else { tucss + 6 };
		let csum_need = tucso + 2;
		let ip_csum_need = if self.tx_popts & TXD_POPTS_IXSM != 0 && is_ipv4 { ipcso + 2 } else { 0 };
		if hdr < ip_need
			|| hdr < l4_need
			|| hdr < csum_need
			|| hdr < ip_csum_need
			|| total == hdr
		{
			let mut pkt = self.tx_buf[..total].to_vec();
			self.apply_checksums(&mut pkt, total, false);
			self.emit(ctx, &pkt);
			return;
		}
		let pay_total = total - hdr;
		let ip_id = if is_ipv4 { rd16be(&self.tx_buf, ipcss + 4) } else { 0 };
		let seq = if is_tcp {
			u32::from_be_bytes([
				self.tx_buf[tucss + 4],
				self.tx_buf[tucss + 5],
				self.tx_buf[tucss + 6],
				self.tx_buf[tucss + 7],
			])
		} else {
			0
		};
		let flags = if is_tcp { self.tx_buf[tucss + 13] } else { 0 };
		let seed = rd16be(&self.tx_buf, tucso) as u32;
		let ihl = ((self.tx_buf[ipcss] & 0x0F) as usize) * 4;
		let mut off = 0usize;
		let mut index = 0u16;
		loop {
			let n = mss.min(pay_total - off);
			let len = hdr + n;
			let last = off + n >= pay_total;
			self.seg_buf[..hdr].copy_from_slice(&self.tx_buf[..hdr]);
			self.seg_buf[hdr..hdr + n].copy_from_slice(&self.tx_buf[hdr + off..hdr + off + n]);
			if is_ipv4 {
				wr16be(&mut self.seg_buf, ipcss + 2, (len - ipcss) as u16);
				wr16be(&mut self.seg_buf, ipcss + 4, ip_id.wrapping_add(index));
			} else {
				wr16be(&mut self.seg_buf, ipcss + 4, (len - ipcss - 40) as u16);
			}
			if is_tcp {
				wr32be(&mut self.seg_buf, tucss + 4, seq.wrapping_add(off as u32));
				if !last {
					self.seg_buf[tucss + 13] = flags & !0x09;
				}
			} else {
				wr16be(&mut self.seg_buf, tucss + 4, (len - tucss) as u16);
			}
			if self.tx_popts & TXD_POPTS_IXSM != 0 && is_ipv4 {
				wr16be(&mut self.seg_buf, ipcso, 0);
				let ip_end = if c.ipcse > 0 { c.ipcse as usize + 1 } else { ipcss + ihl };
				insert_checksum(&mut self.seg_buf, len, ipcss, ipcso, ip_end);
			}
			if self.tx_popts & TXD_POPTS_TXSM != 0 {
				wr16be(&mut self.seg_buf, tucso, fold(seed + (len - tucss) as u32));
				insert_checksum(&mut self.seg_buf, len, tucss, tucso, 0);
			}
			let frame = self.seg_buf[..len].to_vec();
			self.emit(ctx, &frame);
			off += n;
			index = index.wrapping_add(1);
			if off >= pay_total {
				break;
			}
		}
	}

	fn emit(&mut self, ctx: &mut DevCtx, frame: &[u8]) {
		if frame.is_empty() {
			return;
		}
		self.stat(GPTC, 1);
		self.stat(TPT, 1);
		self.stat64(GOTCL, frame.len() as u32);
		self.stat64(TOTL, frame.len() as u32);
		if frame[0] & 1 != 0 {
			self.stat(if frame[0] == 0xFF && frame[1] == 0xFF { BPTC } else { MPTC }, 1);
		}
		if (self.regs[(RCTL >> 2) as usize] >> 6) & 3 != 0 {
			self.receive_frame(ctx, frame, false);
			return;
		}
		self.tx_frames.push(frame.to_vec());
	}

	pub fn in32(&mut self, port: u16) -> u32 {
		let off = port.wrapping_sub(self.io_base);
		if off == 0 {
			return self.io_addr;
		}
		if off == 4 {
			let a = self.io_addr;
			return self.read32(a);
		}
		0xFFFF_FFFF
	}

	pub fn out32(&mut self, ctx: &mut DevCtx, port: u16, value: u32) {
		let off = port.wrapping_sub(self.io_base);
		if off == 0 {
			self.io_addr = value & (MMIO_SIZE - 4);
		} else if off == 4 {
			let a = self.io_addr;
			self.write32(ctx, a, value);
		}
	}

	pub fn in16(&mut self, port: u16) -> u16 {
		let off = port.wrapping_sub(self.io_base);
		let base = port & !3;
		((self.in32(base) >> ((off & 2) * 8)) & 0xFFFF) as u16
	}

	pub fn out16(&mut self, ctx: &mut DevCtx, port: u16, value: u16) {
		let off = port.wrapping_sub(self.io_base);
		if off & !3 == 0 {
			let shift = (off & 2) * 8;
			self.io_addr = ((self.io_addr & !(0xFFFFu32 << shift)) | ((value as u32) << shift)) & (MMIO_SIZE - 4);
		} else if off & !3 == 4 {
			let a = self.io_addr;
			self.write_partial(ctx, a, value as u32, 0xFFFF, ((off & 2) * 8) as u32);
		}
	}

	pub fn in8(&mut self, port: u16) -> u8 {
		let off = port.wrapping_sub(self.io_base);
		let base = port & !3;
		((self.in32(base) >> ((off & 3) * 8)) & 0xFF) as u8
	}

	pub fn out8(&mut self, ctx: &mut DevCtx, port: u16, value: u8) {
		let off = port.wrapping_sub(self.io_base);
		if off & !3 == 0 {
			let shift = (off & 3) * 8;
			self.io_addr = ((self.io_addr & !(0xFFu32 << shift)) | ((value as u32) << shift)) & (MMIO_SIZE - 4);
		} else if off & !3 == 4 {
			let a = self.io_addr;
			self.write_partial(ctx, a, value as u32, 0xFF, ((off & 3) * 8) as u32);
		}
	}

	pub fn export(&self) -> Value {
		let mut regs = Vec::new();
		for (i, &v) in self.regs.iter().enumerate() {
			if v != 0 {
				regs.push(i as u32);
				regs.push(v);
			}
		}
		json!({
			"mmioBase": self.mmio_base,
			"ioBase": self.io_base,
			"irq": self.irq,
			"mac": self.mac.to_vec(),
			"regs": regs,
			"phy": self.phy.to_vec(),
			"eeprom": {
				"valIn": self.ee_val_in,
				"bitsIn": self.ee_bits_in,
				"outPos": self.ee_out_pos,
				"reading": self.ee_reading,
				"lastEecd": self.ee_last_eecd,
			},
			"ioAddr": self.io_addr,
			"ctx": {
				"ipcss": self.ctx.ipcss,
				"ipcso": self.ctx.ipcso,
				"ipcse": self.ctx.ipcse,
				"tucss": self.ctx.tucss,
				"tucso": self.ctx.tucso,
				"tucse": self.ctx.tucse,
				"paylen": self.ctx.paylen,
				"tucmd": self.ctx.tucmd,
				"hdrlen": self.ctx.hdrlen,
				"mss": self.ctx.mss,
			},
			"txLen": self.tx_len,
			"txPending": jbytes(&self.tx_buf[..self.tx_len]),
			"txPopts": self.tx_popts,
			"txTse": self.tx_tse,
			"txLegacyCso": self.tx_legacy_cso,
			"txLegacyCss": self.tx_legacy_css,
			"txLegacyIc": self.tx_legacy_ic,
			"irqAsserted": self.irq_asserted,
		})
	}

	pub fn import(&mut self, v: &Value) {
		if !v.is_object() {
			self.reset();
			return;
		}
		if let Some(a) = v["mac"].as_array() {
			for (i, m) in self.mac.iter_mut().enumerate() {
				if let Some(x) = a.get(i).and_then(|x| x.as_u64()) {
					*m = x as u8;
				}
			}
		}
		self.build_eeprom();
		if v["mmioBase"].is_number() {
			self.relocate_mmio(num(v, "mmioBase") as u32);
		}
		if v["ioBase"].is_number() {
			self.relocate_io(num(v, "ioBase") as u16);
		}
		if v["irq"].is_number() {
			self.irq = num(v, "irq") as u8 & 0x0F;
		}
		self.regs.fill(0);
		if let Some(a) = v["regs"].as_array() {
			let mut i = 0;
			while i + 1 < a.len() {
				let idx = a[i].as_u64().unwrap_or(usize::MAX as u64) as usize;
				let val = a[i + 1].as_u64().unwrap_or(0) as u32;
				if idx < self.regs.len() {
					self.regs[idx] = val;
				}
				i += 2;
			}
		}
		if let Some(a) = v["phy"].as_array() {
			for (i, p) in self.phy.iter_mut().enumerate() {
				*p = a.get(i).and_then(|x| x.as_u64()).unwrap_or(0) as u16;
			}
		}
		let ee = &v["eeprom"];
		self.ee_val_in = num(ee, "valIn") as u16;
		self.ee_bits_in = num(ee, "bitsIn") as u32;
		self.ee_out_pos = ee["outPos"].as_i64().unwrap_or(0) as i32;
		self.ee_reading = flag(ee, "reading");
		self.ee_last_eecd = num(ee, "lastEecd") as u32;
		self.io_addr = num(v, "ioAddr") as u32 & (MMIO_SIZE - 4);
		let c = &v["ctx"];
		self.ctx = TxContext {
			ipcss: num(c, "ipcss") as u8,
			ipcso: num(c, "ipcso") as u8,
			ipcse: num(c, "ipcse") as u16,
			tucss: num(c, "tucss") as u8,
			tucso: num(c, "tucso") as u8,
			tucse: num(c, "tucse") as u16,
			paylen: num(c, "paylen") as u32,
			tucmd: num(c, "tucmd") as u8,
			hdrlen: num(c, "hdrlen") as u8,
			mss: num(c, "mss") as u16,
		};
		let pending = match &v["txPending"] {
			Value::String(_) => b64(&v["txPending"]),
			Value::Array(a) => a.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect(),
			_ => Vec::new(),
		};
		self.tx_len = (num(v, "txLen") as usize).min(TX_BUF_SIZE).min(pending.len());
		self.tx_buf[..self.tx_len].copy_from_slice(&pending[..self.tx_len]);
		self.tx_popts = num(v, "txPopts") as u8;
		self.tx_tse = flag(v, "txTse");
		self.tx_legacy_cso = num(v, "txLegacyCso") as u8;
		self.tx_legacy_css = num(v, "txLegacyCss") as u8;
		self.tx_legacy_ic = flag(v, "txLegacyIc");
		self.rx_irq_deferred = false;
		self.irq_asserted = v["irqAsserted"].as_bool().unwrap_or(
			(self.regs[(ICR >> 2) as usize] & self.regs[(IMS >> 2) as usize]) != 0,
		);
	}
}

impl Device for E1000Nic {
	fn name(&self) -> &'static str {
		"e1000"
	}

	fn mmio(&self) -> Vec<(u64, u64)> {
		vec![(self.mmio_base as u64, MMIO_SIZE as u64)]
	}

	fn ports(&self) -> Vec<(u16, u16)> {
		vec![(self.io_base, self.io_base + IO_SIZE - 1)]
	}

	fn read(&mut self, ctx: &mut DevCtx, _region: usize, offset: u64, size: u8) -> Option<u32> {
		let off = offset as u32;
		let v = match size {
			1 => (self.read32(off & !3) >> ((off & 3) * 8)) & 0xFF,
			2 => (self.read32(off & !3) >> ((off & 2) * 8)) & 0xFFFF,
			_ => self.read32(off),
		};
		if (off & (MMIO_SIZE - 4)) == ICR {
			self.sync_irq(ctx.irq);
		}
		Some(v)
	}

	fn write(&mut self, ctx: &mut DevCtx, _region: usize, offset: u64, size: u8, value: u32) -> bool {
		let off = offset as u32;
		match size {
			1 => self.write_partial(ctx, off, value & 0xFF, 0xFF, (off & 3) * 8),
			2 => self.write_partial(ctx, off, value & 0xFFFF, 0xFFFF, (off & 2) * 8),
			_ => self.write32(ctx, off, value),
		}
		true
	}

	fn port_in(&mut self, ctx: &mut DevCtx, port: u16, size: u8) -> Option<u32> {
		let v = match size {
			1 => self.in8(port) as u32,
			2 => self.in16(port) as u32,
			_ => self.in32(port),
		};
		let off = port.wrapping_sub(self.io_base);
		if (4..8).contains(&off) && (self.io_addr & (MMIO_SIZE - 4)) == ICR {
			self.sync_irq(ctx.irq);
		}
		Some(v)
	}

	fn port_out(&mut self, ctx: &mut DevCtx, port: u16, size: u8, value: u32) -> bool {
		match size {
			1 => self.out8(ctx, port, value as u8),
			2 => self.out16(ctx, port, value as u16),
			_ => self.out32(ctx, port, value),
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

	fn make_ctx<'a>(ram: &'a mut [u8], irq: &'a mut IrqSink) -> DevCtx<'a> {
		DevCtx { mem: PhysMem { ram }, irq, dma: None, now_ns: 0 }
	}

	#[test]
	fn eeprom_checksum_eerd_and_eecd_bitbang() {
		let mut nic = E1000Nic::default();
		let sum: u32 = nic.eeprom.iter().map(|&w| w as u32).sum();
		assert_eq!(sum & 0xFFFF, 0xBABA);

		let mut ram = vec![0u8; 0x10000];
		let mut irq = IrqSink::default();
		let mut ctx = make_ctx(&mut ram, &mut irq);

		// EERD word 0 -> MAC[0..2]
		nic.write32(&mut ctx, EERD, EERD_START);
		let v = nic.read32(EERD);
		assert_ne!(v & EERD_DONE, 0);
		assert_eq!((v >> 16) as u16, 0x5452);

		// EERD word 0x0B -> QEMU subsystem ID 0x1100, word 0x0C -> 0x1AF4
		nic.write32(&mut ctx, EERD, EERD_START | (0x0B << 8));
		assert_eq!((nic.read32(EERD) >> 16) as u16, SUBSYSTEM_ID);
		nic.write32(&mut ctx, EERD, EERD_START | (0x0C << 8));
		assert_eq!((nic.read32(EERD) >> 16) as u16, SUBSYSTEM_VENDOR_ID);

		// Bit-bang 93C46 read of word 1 (MAC[2..4] = 0x1200): opcode 110 + 6-bit addr 000001
		let cmd: u16 = (0b110 << 6) | 1;
		nic.write32(&mut ctx, EECD, 0);
		for bit in (0..9).rev() {
			let di = if (cmd >> bit) & 1 != 0 { EECD_DI } else { 0 };
			nic.write32(&mut ctx, EECD, EECD_CS | di);
			nic.write32(&mut ctx, EECD, EECD_CS | EECD_SK | di);
		}
		let mut out = 0u16;
		for _ in 0..16 {
			nic.write32(&mut ctx, EECD, EECD_CS);
			let r = nic.read32(EECD);
			out = (out << 1) | if r & EECD_DO != 0 { 1 } else { 0 };
			nic.write32(&mut ctx, EECD, EECD_CS | EECD_SK);
		}
		assert_eq!(out, nic.eeprom[1]);
	}

	#[test]
	fn mdic_phy_read_write_and_error() {
		let mut nic = E1000Nic::default();
		let mut ram = vec![0u8; 0x10000];
		let mut irq = IrqSink::default();
		let mut ctx = make_ctx(&mut ram, &mut irq);

		// Read PHY ID 2 (reg 3, phyAddr 1)
		nic.write32(&mut ctx, MDIC, MDIC_OP_READ | (1 << 21) | (3 << 16));
		let r = nic.read32(MDIC);
		assert_ne!(r & MDIC_READY, 0);
		assert_eq!(r & MDIC_ERROR, 0);
		assert_eq!(r & 0xFFFF, 0x0C20);

		// Bad PHY addr sets MDIC_ERROR
		nic.write32(&mut ctx, MDIC, MDIC_OP_READ | (2 << 21) | (3 << 16));
		assert_ne!(nic.read32(MDIC) & MDIC_ERROR, 0);
	}

	#[test]
	fn tx_legacy_and_rx_loopback_with_snapshot_roundtrip() {
		let mut nic = E1000Nic::default();
		let mut ram = vec![0u8; 0x20000];
		let mut irq = IrqSink::default();

		// Setup RX ring at 0x2000 (4 descriptors) and TX ring at 0x3000 (4 descriptors)
		let rx_ring = 0x2000u32;
		let tx_ring = 0x3000u32;
		let rx_buf = 0x4000u32;
		let tx_buf = 0x5000u32;

		// Build a 64-byte unicast Ethernet frame addressed to our MAC
		let mut frame = vec![0u8; 64];
		frame[0..6].copy_from_slice(&nic.mac);
		frame[6..12].copy_from_slice(&[0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF]);
		frame[12] = 0x08;
		frame[13] = 0x00;
		for i in 14..64 {
			frame[i] = i as u8;
		}
		ram[tx_buf as usize..tx_buf as usize + 64].copy_from_slice(&frame);

		// RX descriptor 0 -> rx_buf
		ram[rx_ring as usize..rx_ring as usize + 4].copy_from_slice(&rx_buf.to_le_bytes());

		// TX descriptor 0 -> tx_buf, len 64, EOP | RS
		ram[tx_ring as usize..tx_ring as usize + 4].copy_from_slice(&tx_buf.to_le_bytes());
		ram[tx_ring as usize + 8..tx_ring as usize + 10].copy_from_slice(&64u16.to_le_bytes());
		ram[tx_ring as usize + 11] = TXD_CMD_EOP | TXD_CMD_RS;

		{
			let mut ctx = make_ctx(&mut ram, &mut irq);
			nic.write32(&mut ctx, IMS, ICR_TXDW | ICR_RXT0);
			nic.write32(&mut ctx, RDBAL, rx_ring);
			nic.write32(&mut ctx, RDLEN, 8 * 16);
			nic.write32(&mut ctx, RDH, 0);
			nic.write32(&mut ctx, RDT, 7);
			// Enable RX + SECRC + MAC loopback (LBM = 1 << 6)
			nic.write32(&mut ctx, RCTL, RCTL_EN | RCTL_SECRC | (1 << 6));

			nic.write32(&mut ctx, TDBAL, tx_ring);
			nic.write32(&mut ctx, TDLEN, 8 * 16);
			nic.write32(&mut ctx, TDH, 0);
			nic.write32(&mut ctx, TCTL, TCTL_EN);
			nic.write32(&mut ctx, TDT, 1);
		}

		// Descriptor DD bits written back, frame looped into rx_buf
		assert_eq!(ram[tx_ring as usize + 12] & TXD_STA_DD, TXD_STA_DD);
		assert_eq!(ram[rx_ring as usize + 12] & (RXD_STA_DD | RXD_STA_EOP), RXD_STA_DD | RXD_STA_EOP);
		assert_eq!(u16::from_le_bytes([ram[rx_ring as usize + 8], ram[rx_ring as usize + 9]]), 64);
		assert_eq!(&ram[rx_buf as usize..rx_buf as usize + 64], &frame[..]);
		assert_eq!(nic.read32(GPTC), 1);
		assert_eq!(nic.read32(GPRC), 1);
		// Clear-on-read stats
		assert_eq!(nic.read32(GPRC), 0);

		// Snapshot export/import roundtrip
		let state = nic.export();
		let mut nic2 = E1000Nic::default();
		nic2.import(&state);
		assert_eq!(nic2.mac, nic.mac);
		assert_eq!(nic2.read32(RDBAL), rx_ring);
		assert_eq!(nic2.read32(TDH), 1);
	}

	#[test]
	fn io_bar_access_and_tso_segmentation() {
		let mut nic = E1000Nic::default();
		let mut ram = vec![0u8; 0x20000];
		let mut irq = IrqSink::default();

		// Access STATUS via IOADDR/IODATA
		{
			let mut ctx = make_ctx(&mut ram, &mut irq);
			nic.out32(&mut ctx, DEFAULT_IO_BASE, STATUS);
			assert_eq!(nic.in32(DEFAULT_IO_BASE + 4), STATUS_LINK_UP);
		}

		// TSO: 54-byte Eth+IPv4+TCP header + 250-byte payload with MSS=100 -> 3 segments (100, 100, 50)
		let hdr = 54usize;
		let pay = 250usize;
		let pkt_addr = 0x6000u32;
		let tx_ring = 0x3000u32;

		let mut pkt = vec![0u8; hdr + pay];
		pkt[0..6].copy_from_slice(&[0x00, 0x11, 0x22, 0x33, 0x44, 0x55]);
		pkt[6..12].copy_from_slice(&nic.mac);
		pkt[12] = 0x08;
		pkt[13] = 0x00;
		pkt[14] = 0x45; // IPv4 IHL=5
		pkt[18] = 0x12;
		pkt[19] = 0x34; // IP ID = 0x1234
		pkt[23] = 6; // TCP
		// TCP seq = 1000
		wr32be(&mut pkt, 34 + 4, 1000);
		pkt[34 + 12] = 0x50; // data offset = 5
		pkt[34 + 13] = 0x19; // ACK | PSH | FIN
		for i in 0..pay {
			pkt[hdr + i] = (i & 0xFF) as u8;
		}
		ram[pkt_addr as usize..pkt_addr as usize + pkt.len()].copy_from_slice(&pkt);

		// Desc 0: Context descriptor (DEXT=1, DTYP=0)
		let d0 = tx_ring as usize;
		ram[d0] = 14; // ipcss
		ram[d0 + 1] = 24; // ipcso
		ram[d0 + 2..d0 + 4].copy_from_slice(&33u16.to_le_bytes()); // ipcse
		ram[d0 + 4] = 34; // tucss
		ram[d0 + 5] = 50; // tucso
		ram[d0 + 10] = 0x00; // DTYP=0
		ram[d0 + 11] = TXD_CMD_DEXT | TUCMD_IP | TUCMD_TCP;
		ram[d0 + 13] = hdr as u8;
		ram[d0 + 14..d0 + 16].copy_from_slice(&100u16.to_le_bytes()); // MSS=100

		// Desc 1: Data descriptor (DEXT=1, DTYP=1, TSE=1, EOP=1)
		let d1 = tx_ring as usize + 16;
		ram[d1..d1 + 4].copy_from_slice(&pkt_addr.to_le_bytes());
		ram[d1 + 8..d1 + 12].copy_from_slice(&((pkt.len() as u32) | (0x10 << 16) | (((TXD_CMD_DEXT | TXD_CMD_TSE | TXD_CMD_EOP | TXD_CMD_RS) as u32) << 24)).to_le_bytes());
		ram[d1 + 13] = TXD_POPTS_IXSM | TXD_POPTS_TXSM;

		{
			let mut ctx = make_ctx(&mut ram, &mut irq);
			nic.write32(&mut ctx, TDBAL, tx_ring);
			nic.write32(&mut ctx, TDLEN, 8 * 16);
			nic.write32(&mut ctx, TDH, 0);
			nic.write32(&mut ctx, TCTL, TCTL_EN);
			nic.write32(&mut ctx, TDT, 2);
		}

		assert_eq!(nic.tx_frames.len(), 3);
		assert_eq!(nic.tx_frames[0].len(), hdr + 100);
		assert_eq!(nic.tx_frames[1].len(), hdr + 100);
		assert_eq!(nic.tx_frames[2].len(), hdr + 50);
		// FIN/PSH cleared on first two segments, preserved on last
		assert_eq!(nic.tx_frames[0][34 + 13], 0x10);
		assert_eq!(nic.tx_frames[1][34 + 13], 0x10);
		assert_eq!(nic.tx_frames[2][34 + 13], 0x19);
		// Sequence numbers advance by 0, 100, 200
		assert_eq!(u32::from_be_bytes(nic.tx_frames[0][38..42].try_into().unwrap()), 1000);
		assert_eq!(u32::from_be_bytes(nic.tx_frames[1][38..42].try_into().unwrap()), 1100);
		assert_eq!(u32::from_be_bytes(nic.tx_frames[2][38..42].try_into().unwrap()), 1200);
	}

	#[test]
	fn tso_malformed_context_offsets_do_not_panic() {
		let mut ram = vec![0u8; 0x10000];
		let mut irq = IrqSink::default();
		let mut nic = E1000Nic::default();
		let tx_ring = 0x1000u32;
		let pkt_addr = 0x2000u32;
		let pkt = vec![0x42u8; 64];
		ram[pkt_addr as usize..pkt_addr as usize + pkt.len()].copy_from_slice(&pkt);

		// IPv6 TSO context with hdr=32 (< ipcss+40) and tucss=50 (> hdr).
		let d0 = tx_ring as usize;
		ram[d0] = 14; // ipcss
		ram[d0 + 4] = 50; // tucss
		ram[d0 + 5] = 60; // tucso
		ram[d0 + 10] = 0x00; // DTYP=0
		ram[d0 + 11] = TXD_CMD_DEXT | TUCMD_TCP;
		ram[d0 + 13] = 32; // hdr
		ram[d0 + 14..d0 + 16].copy_from_slice(&16u16.to_le_bytes()); // MSS=16

		let d1 = tx_ring as usize + 16;
		ram[d1..d1 + 4].copy_from_slice(&pkt_addr.to_le_bytes());
		ram[d1 + 8..d1 + 12].copy_from_slice(
			&((pkt.len() as u32) | (0x10 << 16) | (((TXD_CMD_DEXT | TXD_CMD_TSE | TXD_CMD_EOP | TXD_CMD_RS) as u32) << 24))
				.to_le_bytes(),
		);
		ram[d1 + 13] = TXD_POPTS_TXSM;

		let mut ctx = make_ctx(&mut ram, &mut irq);
		nic.write32(&mut ctx, TDBAL, tx_ring);
		nic.write32(&mut ctx, TDLEN, 8 * 16);
		nic.write32(&mut ctx, TDH, 0);
		nic.write32(&mut ctx, TCTL, TCTL_EN);
		nic.write32(&mut ctx, TDT, 2);

		assert_eq!(nic.tx_frames.len(), 1);
		assert_eq!(nic.tx_frames[0].len(), 64);
	}
}
