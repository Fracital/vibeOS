//! The ATA/IDE primary channel of src/dos/ide.ts: taskfile on 0x1F0-0x1F7, device control
//! and alternate status on 0x3F6, drive address on 0x3F7, IRQ 14. PIO only (the TS model has
//! no bus-master DMA, no ATAPI and no 48-bit commands), two drives, CHS and LBA28.
//!
//! Note for the machine: memory.ts in8/out8 decode 0x3F7 as the floppy controller before the
//! registered handlers, so only 16 and 32-bit accesses at 0x3F6 reach this device's 0x3F7.

use std::collections::BTreeMap;

use serde_json::{Value, json};

use crate::device::{DevCtx, Device, jbytes};
use crate::snapshot::{b64, flag, num};

pub const SECTOR: usize = 512;
pub const PRIMARY_BASE: u16 = 0x1F0;
pub const PRIMARY_CTRL: u16 = 0x3F6;
pub const PRIMARY_IRQ: u8 = 14;

pub const SR_BSY: u8 = 0x80;
pub const SR_DRDY: u8 = 0x40;
pub const SR_DSC: u8 = 0x10;
pub const SR_DRQ: u8 = 0x08;
pub const SR_ERR: u8 = 0x01;
pub const ER_IDNF: u8 = 0x10;
pub const ER_ABRT: u8 = 0x04;

/// One dirty or copy-on-write sector as exportState lists it.
pub type DirtySector = (u64, Vec<u8>);

/// The IdeBlockDevice interface of ide.ts. `can_write` stands for "writeSectors is defined"
/// and `export_dirty` / `import_dirty` return None / false where the TS method is absent,
/// because the controller picks different paths on those.
pub trait IdeBlockDevice: Send {
	fn size_bytes(&self) -> u64;
	fn read_only(&self) -> bool {
		false
	}
	/// Fills `dest` (count * 512 bytes) from `lba`; sectors past the end read as zeros.
	fn read_sectors_into(&mut self, lba: u64, count: usize, dest: &mut [u8]);
	fn can_write(&self) -> bool {
		false
	}
	fn write_sectors(&mut self, _lba: u64, _data: &[u8]) {}
	fn export_dirty(&self) -> Option<Vec<DirtySector>> {
		None
	}
	fn import_dirty(&mut self, _sectors: &[DirtySector]) -> bool {
		false
	}
	fn clear_dirty(&mut self) {}

	/// readSectors(lba, count): a fresh zero-padded buffer.
	fn read_sectors(&mut self, lba: u64, count: usize) -> Vec<u8> {
		let mut out = vec![0u8; count * SECTOR];
		if count > 0 {
			self.read_sectors_into(lba, count, &mut out);
		}
		out
	}
}

/// MemoryIdeBlockDevice: a writable in-memory image that tracks which sectors changed.
pub struct MemoryBlockDevice {
	pub data: Vec<u8>,
	pub read_only: bool,
	dirty: std::collections::BTreeSet<u64>,
}

impl MemoryBlockDevice {
	pub fn new(data: Vec<u8>, read_only: bool) -> MemoryBlockDevice {
		MemoryBlockDevice { data, read_only, dirty: Default::default() }
	}
}

impl IdeBlockDevice for MemoryBlockDevice {
	fn size_bytes(&self) -> u64 {
		self.data.len() as u64
	}
	fn read_only(&self) -> bool {
		self.read_only
	}
	fn read_sectors_into(&mut self, lba: u64, count: usize, dest: &mut [u8]) {
		let total = count * SECTOR;
		let off = lba.saturating_mul(SECTOR as u64);
		if off >= self.data.len() as u64 {
			dest[..total].fill(0);
			return;
		}
		let off = off as usize;
		let avail = total.min(self.data.len() - off);
		dest[..avail].copy_from_slice(&self.data[off..off + avail]);
		dest[avail..total].fill(0);
	}
	fn can_write(&self) -> bool {
		true
	}
	fn write_sectors(&mut self, lba: u64, src: &[u8]) {
		if self.read_only {
			return;
		}
		let off = lba.saturating_mul(SECTOR as u64);
		if off >= self.data.len() as u64 {
			return;
		}
		let off = off as usize;
		let avail = src.len().min(self.data.len() - off);
		self.data[off..off + avail].copy_from_slice(&src[..avail]);
		for i in 0..avail.div_ceil(SECTOR) as u64 {
			self.dirty.insert(lba + i);
		}
	}
	fn export_dirty(&self) -> Option<Vec<DirtySector>> {
		let mut out = Vec::new();
		for &lba in &self.dirty {
			let off = lba as usize * SECTOR;
			if off >= self.data.len() {
				continue;
			}
			let mut s = vec![0u8; SECTOR];
			let avail = SECTOR.min(self.data.len() - off);
			s[..avail].copy_from_slice(&self.data[off..off + avail]);
			out.push((lba, s));
		}
		Some(out)
	}
	fn import_dirty(&mut self, sectors: &[DirtySector]) -> bool {
		self.dirty.clear();
		if self.read_only {
			return true;
		}
		for (lba, data) in sectors {
			let off = *lba as usize * SECTOR;
			if off >= self.data.len() {
				continue;
			}
			let avail = data.len().min(SECTOR).min(self.data.len() - off);
			self.data[off..off + avail].copy_from_slice(&data[..avail]);
			self.dirty.insert(*lba);
		}
		true
	}
	fn clear_dirty(&mut self) {
		self.dirty.clear();
	}
}

/// A BIOS disk (base image plus its own overlay) behind IDE: writes land in the disk's
/// overlay, which is what bios.ts attachDisk's block device does.
impl IdeBlockDevice for crate::disk::Disk {
	fn size_bytes(&self) -> u64 {
		crate::disk::Disk::size_bytes(self)
	}
	fn read_only(&self) -> bool {
		self.read_only
	}
	fn read_sectors_into(&mut self, lba: u64, count: usize, dest: &mut [u8]) {
		crate::disk::Disk::read_sectors(self, lba, count as u32, dest);
	}
	fn can_write(&self) -> bool {
		true
	}
	fn write_sectors(&mut self, lba: u64, data: &[u8]) {
		crate::disk::Disk::write_sectors(self, lba, data);
	}
	fn export_dirty(&self) -> Option<Vec<DirtySector>> {
		Some(self.overlay_sectors())
	}
	// The overlay holds the written data itself and is shared with INT 13h, so importing
	// merges and clearing drops nothing: MemoryIdeBlockDevice.clearDirty likewise forgets
	// which sectors changed but keeps their contents.
	fn import_dirty(&mut self, sectors: &[DirtySector]) -> bool {
		for (lba, data) in sectors {
			crate::disk::Disk::write_sectors(self, *lba, data);
		}
		true
	}
	fn clear_dirty(&mut self) {}
}

#[derive(Clone, Debug)]
pub struct DriveOptions {
	pub model: Option<String>,
	pub serial: Option<String>,
	pub firmware: Option<String>,
	pub read_only: bool,
	pub copy_on_write: bool,
}

impl Default for DriveOptions {
	fn default() -> Self {
		DriveOptions { model: None, serial: None, firmware: None, read_only: false, copy_on_write: false }
	}
}

struct Drive {
	device: Box<dyn IdeBlockDevice>,
	total_sectors: u64,
	cylinders: u32,
	heads: u32,
	spt: u32,
	cur_cylinders: u32,
	cur_heads: u32,
	cur_spt: u32,
	model: String,
	serial: String,
	firmware: String,
	use_cow: bool,
	cow: BTreeMap<u64, Vec<u8>>,
	multiple: u32,
	max_multiple: u32,
}

fn chs_geometry(total: u64) -> (u32, u32, u32) {
	if total == 0 {
		return (1, 1, 1);
	}
	if total < 16 * 63 {
		let spt = total.clamp(1, 63);
		let heads = (total / spt).clamp(1, 16);
		let cyls = (total / (heads * spt)).max(1);
		return (cyls as u32, heads as u32, spt as u32);
	}
	(((total / (16 * 63)).clamp(1, 16383)) as u32, 16, 63)
}

/// writeAtaString: two characters per word, first one in the high byte.
fn ata_string(words: &mut [u16], off: usize, count: usize, text: &str) {
	let b: Vec<u16> = text.encode_utf16().collect();
	let ch = |i: usize| -> u16 { b.get(i).copied().unwrap_or(0x20) & 0xFF };
	for i in 0..count {
		words[off + i] = (ch(i * 2) << 8) | ch(i * 2 + 1);
	}
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Dir {
	None,
	Read,
	Write,
}

impl Dir {
	fn as_str(self) -> &'static str {
		match self {
			Dir::None => "none",
			Dir::Read => "read",
			Dir::Write => "write",
		}
	}
}

pub struct IdeController {
	pub base_port: u16,
	pub ctrl_port: u16,
	pub irq: u8,
	drives: [Option<Drive>; 2],
	error: u8,
	features: u8,
	sector_count: u8,
	lba_low: u8,
	lba_mid: u8,
	lba_high: u8,
	drive_head: u8,
	status: u8,
	control: u8,
	irq_pending: bool,
	dir: Dir,
	/// Never shrinks or clears, like the TS buffer: a state export in the middle of a write
	/// shows the bytes of the previous transfer past the write offset.
	buf: Vec<u8>,
	offset: usize,
	length: usize,
	xfer_lba: u64,
	remaining: u32,
	chunk: u32,
	lba_mode: bool,
}

impl Default for IdeController {
	fn default() -> Self {
		Self::new(PRIMARY_BASE, PRIMARY_CTRL, PRIMARY_IRQ)
	}
}

impl IdeController {
	pub fn new(base_port: u16, ctrl_port: u16, irq: u8) -> IdeController {
		IdeController {
			base_port,
			ctrl_port,
			irq,
			drives: [None, None],
			error: 0x01,
			features: 0,
			sector_count: 0x01,
			lba_low: 0x01,
			lba_mid: 0,
			lba_high: 0,
			drive_head: 0xA0,
			status: SR_DRDY | SR_DSC,
			control: 0,
			irq_pending: false,
			dir: Dir::None,
			buf: vec![0; 128 * 1024],
			offset: 0,
			length: 0,
			xfer_lba: 0,
			remaining: 0,
			chunk: 1,
			lba_mode: false,
		}
	}

	pub fn attach_drive(&mut self, slot: usize, device: Box<dyn IdeBlockDevice>, opts: DriveOptions) {
		let total = device.size_bytes() / SECTOR as u64;
		let (c, h, s) = chs_geometry(total);
		let use_cow = opts.copy_on_write || opts.read_only || device.read_only() || !device.can_write();
		self.drives[slot] = Some(Drive {
			device,
			total_sectors: total,
			cylinders: c,
			heads: h,
			spt: s,
			cur_cylinders: c,
			cur_heads: h,
			cur_spt: s,
			model: opts.model.unwrap_or_else(|| "vibeDOS Virtual IDE".into()),
			serial: opts.serial.unwrap_or_else(|| format!("VDOS000000000000000{}", slot)),
			firmware: opts.firmware.unwrap_or_else(|| "1.00".into()),
			use_cow,
			cow: BTreeMap::new(),
			multiple: 1,
			max_multiple: 16,
		});
		if self.selected() == slot {
			self.status = SR_DRDY | SR_DSC;
			self.error = 0x01;
		}
	}

	pub fn detach_drive(&mut self, slot: usize) {
		self.drives[slot] = None;
	}

	pub fn cow_sector_count(&self, slot: usize) -> usize {
		self.drives[slot].as_ref().map(|d| d.cow.len()).unwrap_or(0)
	}

	pub fn is_irq_pending(&self) -> bool {
		self.irq_pending
	}

	/// What the guest would read back from `slot` (device plus copy-on-write overlay).
	pub fn read_back(&mut self, slot: usize, lba: u64, count: usize) -> Vec<u8> {
		let mut out = vec![0u8; count * SECTOR];
		if let Some(d) = self.drives[slot].as_mut() {
			read_drive(d, lba, count, &mut out);
		}
		out
	}

	fn selected(&self) -> usize {
		if self.drive_head & 0x10 != 0 { 1 } else { 0 }
	}

	fn has_selected(&self) -> bool {
		self.drives[self.selected()].is_some()
	}

	fn raise(&mut self, ctx: &mut DevCtx) {
		self.irq_pending = true;
		if self.control & 0x02 == 0 {
			ctx.irq.raise(self.irq);
		}
	}

	fn ensure_buf(&mut self, n: usize) {
		if self.buf.len() < n {
			self.buf = vec![0; n];
		}
	}

	/// computeAddress: None stands for the TS lba -1 (CHS sector 0).
	fn address(&self, d: &Drive) -> (Option<u64>, bool) {
		if self.drive_head & 0x40 != 0 {
			let lba = ((self.drive_head as u32 & 0x0F) << 24) | (self.lba_high as u32) << 16 | (self.lba_mid as u32) << 8 | self.lba_low as u32;
			return (Some(lba as u64), true);
		}
		let cyl = (self.lba_high as u64) << 8 | self.lba_mid as u64;
		let head = (self.drive_head & 0x0F) as u64;
		let sec = self.lba_low as u64;
		if sec == 0 {
			return (None, false);
		}
		(Some((cyl * d.cur_heads as u64 + head) * d.cur_spt as u64 + (sec - 1)), false)
	}

	fn regs_from_lba(&mut self, lba: u64, is_lba: bool) {
		let (heads, spt) = {
			let d = self.drives[self.selected()].as_ref().unwrap();
			(d.cur_heads.max(1) as u64, d.cur_spt.max(1) as u64)
		};
		if is_lba {
			let l = lba as u32;
			self.lba_low = l as u8;
			self.lba_mid = (l >> 8) as u8;
			self.lba_high = (l >> 16) as u8;
			self.drive_head = (self.drive_head & 0xF0) | ((l >> 24) as u8 & 0x0F);
		} else {
			let sec = lba % spt + 1;
			let tmp = lba / spt;
			let head = tmp % heads;
			let cyl = tmp / heads;
			self.lba_low = sec as u8;
			self.lba_mid = cyl as u8;
			self.lba_high = (cyl >> 8) as u8;
			self.drive_head = (self.drive_head & 0xF0) | (head as u8 & 0x0F);
		}
	}

	fn identify(d: &Drive) -> [u8; SECTOR] {
		let mut w = [0u16; 256];
		let lba28 = d.total_sectors.min(0x0FFF_FFFF);
		let cur = lba28.min(d.cur_cylinders as u64 * d.cur_heads as u64 * d.cur_spt as u64);
		w[0] = 0x0040;
		w[1] = d.cylinders.min(16383) as u16;
		w[3] = d.heads as u16;
		w[6] = d.spt as u16;
		ata_string(&mut w, 10, 10, &d.serial);
		w[20] = 0x0003;
		w[21] = 512;
		w[22] = 4;
		ata_string(&mut w, 23, 4, &d.firmware);
		ata_string(&mut w, 27, 20, &d.model);
		w[47] = 0x8000 | (d.max_multiple as u16 & 0xFF);
		w[48] = 0x0001;
		w[49] = 0x0200;
		w[51] = 0x0200;
		w[53] = 0x0003;
		w[54] = d.cur_cylinders.min(16383) as u16;
		w[55] = d.cur_heads as u16;
		w[56] = d.cur_spt as u16;
		w[57] = cur as u16;
		w[58] = (cur >> 16) as u16;
		w[59] = if d.multiple > 0 { 0x0100 | (d.multiple as u16 & 0xFF) } else { 0 };
		w[60] = lba28 as u16;
		w[61] = (lba28 >> 16) as u16;
		w[64] = 0x0003;
		w[65] = 120;
		w[66] = 120;
		w[67] = 120;
		w[68] = 120;
		w[80] = 0x007E;
		w[82] = 0x4000;
		w[83] = 0x4000;
		w[84] = 0x4000;
		w[85] = 0x4000;
		w[86] = 0;
		w[87] = 0x4000;
		let mut b = [0u8; SECTOR];
		for (i, x) in w.iter().enumerate() {
			b[i * 2..i * 2 + 2].copy_from_slice(&x.to_le_bytes());
		}
		b
	}

	fn abort(&mut self, ctx: &mut DevCtx, err: u8) {
		self.dir = Dir::None;
		self.offset = 0;
		self.length = 0;
		self.remaining = 0;
		self.error = err;
		self.status = SR_DRDY | SR_DSC | SR_ERR;
		self.raise(ctx);
	}

	fn next_read_chunk(&mut self, ctx: &mut DevCtx) {
		let chunk = self.chunk.min(self.remaining) as usize;
		let n = chunk * SECTOR;
		self.ensure_buf(n);
		let slot = self.selected();
		let lba = self.xfer_lba;
		read_drive(self.drives[slot].as_mut().unwrap(), lba, chunk, &mut self.buf[..n]);
		self.offset = 0;
		self.length = n;
		self.dir = Dir::Read;
		self.status = SR_DRDY | SR_DSC | SR_DRQ;
		self.raise(ctx);
	}

	fn next_write_chunk(&mut self) {
		let chunk = self.chunk.min(self.remaining) as usize;
		let n = chunk * SECTOR;
		self.ensure_buf(n);
		self.offset = 0;
		self.length = n;
		self.dir = Dir::Write;
		self.status = SR_DRDY | SR_DSC | SR_DRQ;
	}

	fn execute(&mut self, ctx: &mut DevCtx, cmd: u8) {
		self.error = 0;
		if cmd == 0x90 {
			// EXECUTE DEVICE DIAGNOSTIC answers even with no drive selected
			self.dir = Dir::None;
			self.error = 0x01;
			self.sector_count = 0x01;
			self.lba_low = 0x01;
			self.lba_mid = 0;
			self.lba_high = 0;
			self.drive_head = 0;
			self.status = SR_DRDY | SR_DSC;
			self.raise(ctx);
			return;
		}
		let slot = self.selected();
		if self.drives[slot].is_none() {
			self.status = 0;
			self.error = ER_ABRT;
			return;
		}
		let count = if self.sector_count == 0 { 256 } else { self.sector_count as u32 };
		match cmd {
			0xEC => {
				let id = Self::identify(self.drives[slot].as_ref().unwrap());
				self.ensure_buf(SECTOR);
				self.buf[..SECTOR].copy_from_slice(&id);
				self.offset = 0;
				self.length = SECTOR;
				self.remaining = 0;
				self.dir = Dir::Read;
				self.status = SR_DRDY | SR_DSC | SR_DRQ;
				self.raise(ctx);
			}
			0x20 | 0x21 | 0xC4 | 0x30 | 0x31 | 0xC5 => {
				let d = self.drives[slot].as_ref().unwrap();
				let (lba, is_lba) = self.address(d);
				let total = d.total_sectors;
				let multiple = d.multiple;
				let Some(lba) = lba.filter(|l| l + count as u64 <= total) else {
					self.abort(ctx, ER_IDNF);
					return;
				};
				self.xfer_lba = lba;
				self.lba_mode = is_lba;
				self.remaining = count;
				let multi = cmd == 0xC4 || cmd == 0xC5;
				self.chunk = if multi { multiple.max(1) } else { 1 };
				if matches!(cmd, 0x20 | 0x21 | 0xC4) {
					self.next_read_chunk(ctx);
				} else {
					self.next_write_chunk();
				}
			}
			0xC6 => {
				let n = self.sector_count as u32;
				let d = self.drives[slot].as_mut().unwrap();
				if n == 0 {
					d.multiple = 1;
				} else if n > d.max_multiple || n & (n - 1) != 0 {
					self.abort(ctx, ER_ABRT);
					return;
				} else {
					d.multiple = n;
				}
				self.status = SR_DRDY | SR_DSC;
				self.raise(ctx);
			}
			0x91 => {
				let heads = (self.drive_head & 0x0F) as u32 + 1;
				let spt = self.sector_count as u32;
				if spt == 0 {
					self.abort(ctx, ER_ABRT);
					return;
				}
				let d = self.drives[slot].as_mut().unwrap();
				d.cur_heads = heads;
				d.cur_spt = spt;
				d.cur_cylinders = (d.total_sectors / (heads as u64 * spt as u64)).clamp(1, 16383) as u32;
				self.status = SR_DRDY | SR_DSC;
				self.raise(ctx);
			}
			0xE7 | 0xEA | 0xEF | 0x70 | 0xE0 | 0xE1 => {
				self.status = SR_DRDY | SR_DSC;
				self.raise(ctx);
			}
			0xE5 => {
				self.sector_count = 0xFF;
				self.status = SR_DRDY | SR_DSC;
				self.raise(ctx);
			}
			_ if cmd & 0xF0 == 0x10 => {
				// RECALIBRATE 0x10-0x1F
				self.lba_mid = 0;
				self.lba_high = 0;
				self.status = SR_DRDY | SR_DSC;
				self.raise(ctx);
			}
			_ => self.abort(ctx, ER_ABRT),
		}
	}

	fn read_data(&mut self, ctx: &mut DevCtx) -> u8 {
		if self.dir != Dir::Read || self.offset >= self.length {
			return 0xFF;
		}
		let b = self.buf[self.offset];
		self.offset += 1;
		if self.offset >= self.length {
			self.finish_read(ctx);
		}
		b
	}

	fn finish_read(&mut self, ctx: &mut DevCtx) {
		let done = (self.length / SECTOR) as u32;
		if self.remaining > 0 && self.has_selected() {
			self.xfer_lba += done as u64;
			self.remaining = self.remaining.saturating_sub(done);
			self.sector_count = self.remaining as u8;
			self.regs_from_lba(self.xfer_lba, self.lba_mode);
			if self.remaining > 0 {
				self.next_read_chunk(ctx);
				return;
			}
		}
		self.dir = Dir::None;
		self.offset = 0;
		self.length = 0;
		self.status = SR_DRDY | SR_DSC;
	}

	fn write_data(&mut self, ctx: &mut DevCtx, v: u8) {
		if self.dir != Dir::Write || self.offset >= self.length {
			return;
		}
		self.buf[self.offset] = v;
		self.offset += 1;
		if self.offset >= self.length {
			self.finish_write(ctx);
		}
	}

	fn finish_write(&mut self, ctx: &mut DevCtx) {
		let done = (self.length / SECTOR) as u32;
		let slot = self.selected();
		let has = self.drives[slot].is_some();
		if has {
			let lba = self.xfer_lba;
			let len = self.length;
			write_drive(self.drives[slot].as_mut().unwrap(), lba, &self.buf[..len]);
			self.xfer_lba += done as u64;
			self.remaining = self.remaining.saturating_sub(done);
			self.sector_count = self.remaining as u8;
			self.regs_from_lba(self.xfer_lba, self.lba_mode);
		}
		if self.remaining > 0 && has {
			self.next_write_chunk();
			self.raise(ctx);
			return;
		}
		self.dir = Dir::None;
		self.offset = 0;
		self.length = 0;
		self.status = SR_DRDY | SR_DSC;
		self.raise(ctx);
	}

	fn software_reset(&mut self) {
		self.dir = Dir::None;
		self.offset = 0;
		self.length = 0;
		self.remaining = 0;
		self.error = 0x01;
		self.sector_count = 0x01;
		self.lba_low = 0x01;
		self.lba_mid = 0;
		self.lba_high = 0;
		self.drive_head = 0xA0;
		self.irq_pending = false;
		self.status = if self.has_selected() { SR_DRDY | SR_DSC } else { 0 };
	}

	pub fn in8(&mut self, ctx: &mut DevCtx, port: u16) -> u8 {
		if port == self.ctrl_port {
			// alternate status leaves the pending interrupt alone
			return if self.has_selected() { self.status } else { 0 };
		}
		if port == self.ctrl_port.wrapping_add(1) {
			let ds = if self.selected() == 0 { 0x01 } else { 0x02 };
			let head_inv = !(self.drive_head & 0x0F) & 0x0F;
			return 0x80 | (head_inv << 2) | ds;
		}
		match port.wrapping_sub(self.base_port) {
			0 => self.read_data(ctx),
			1 => self.error,
			2 => self.sector_count,
			3 => self.lba_low,
			4 => self.lba_mid,
			5 => self.lba_high,
			6 => self.drive_head,
			7 => {
				self.irq_pending = false;
				if self.has_selected() { self.status } else { 0 }
			}
			_ => 0xFF,
		}
	}

	pub fn out8(&mut self, ctx: &mut DevCtx, port: u16, v: u8) {
		if port == self.ctrl_port {
			let prev = self.control & 0x04 != 0;
			let next = v & 0x04 != 0;
			self.control = v;
			if prev && !next {
				self.software_reset();
			}
			return;
		}
		match port.wrapping_sub(self.base_port) {
			0 => self.write_data(ctx, v),
			1 => self.features = v,
			2 => self.sector_count = v,
			3 => self.lba_low = v,
			4 => self.lba_mid = v,
			5 => self.lba_high = v,
			6 => {
				self.drive_head = v;
				self.status = if self.has_selected() { SR_DRDY | SR_DSC } else { 0 };
			}
			7 => self.execute(ctx, v),
			_ => {}
		}
	}

	/// in16 of ide.ts: the data port reads two bytes, any other port reads its two byte
	/// registers inside this controller (no second bus decode).
	pub fn in16(&mut self, ctx: &mut DevCtx, port: u16) -> u16 {
		if port == self.base_port {
			let lo = self.read_data(ctx) as u16;
			let hi = self.read_data(ctx) as u16;
			return lo | hi << 8;
		}
		self.in8(ctx, port) as u16 | (self.in8(ctx, port.wrapping_add(1)) as u16) << 8
	}

	pub fn out16(&mut self, ctx: &mut DevCtx, port: u16, v: u16) {
		if port == self.base_port {
			self.write_data(ctx, v as u8);
			self.write_data(ctx, (v >> 8) as u8);
			return;
		}
		self.out8(ctx, port, v as u8);
		self.out8(ctx, port.wrapping_add(1), (v >> 8) as u8);
	}

	pub fn in32(&mut self, ctx: &mut DevCtx, port: u16) -> u32 {
		if port == self.base_port {
			let mut v = 0u32;
			for i in 0..4 {
				v |= (self.read_data(ctx) as u32) << (i * 8);
			}
			return v;
		}
		self.in16(ctx, port) as u32 | (self.in16(ctx, port.wrapping_add(2)) as u32) << 16
	}

	pub fn out32(&mut self, ctx: &mut DevCtx, port: u16, v: u32) {
		if port == self.base_port {
			for i in 0..4 {
				self.write_data(ctx, (v >> (i * 8)) as u8);
			}
			return;
		}
		self.out16(ctx, port, v as u16);
		self.out16(ctx, port.wrapping_add(2), (v >> 16) as u16);
	}

	pub fn export(&self) -> Value {
		let sectors = |v: Vec<DirtySector>| -> Value { Value::Array(v.into_iter().map(|(lba, d)| json!({ "lba": lba, "data": jbytes(&d) })).collect()) };
		let drives: Vec<Value> = self
			.drives
			.iter()
			.map(|d| match d {
				None => Value::Null,
				Some(d) => json!({
					"currentCylinders": d.cur_cylinders,
					"currentHeads": d.cur_heads,
					"currentSpt": d.cur_spt,
					"multipleSectors": d.multiple,
					"cowSectors": sectors(d.cow.iter().map(|(l, s)| (*l, s.clone())).collect()),
					"deviceDirtySectors": sectors(d.device.export_dirty().unwrap_or_default()),
				}),
			})
			.collect();
		json!({
			"errorReg": self.error,
			"featuresReg": self.features,
			"sectorCountReg": self.sector_count,
			"lbaLowReg": self.lba_low,
			"lbaMidReg": self.lba_mid,
			"lbaHighReg": self.lba_high,
			"driveHeadReg": self.drive_head,
			"statusReg": self.status,
			"controlReg": self.control,
			"irqPending": self.irq_pending,
			"transferDir": self.dir.as_str(),
			"transferOffset": self.offset,
			"transferLength": self.length,
			"transferLba": self.xfer_lba,
			"transferSectorsRemaining": self.remaining,
			"transferChunkSectors": self.chunk,
			"transferLbaMode": self.lba_mode,
			"transferData": if self.dir != Dir::None && self.length > 0 { jbytes(&self.buf[..self.length]) } else { Value::Null },
			"drives": drives,
		})
	}

	pub fn import(&mut self, v: &Value) {
		self.error = num(v, "errorReg") as u8;
		self.features = num(v, "featuresReg") as u8;
		self.sector_count = num(v, "sectorCountReg") as u8;
		self.lba_low = num(v, "lbaLowReg") as u8;
		self.lba_mid = num(v, "lbaMidReg") as u8;
		self.lba_high = num(v, "lbaHighReg") as u8;
		self.drive_head = num(v, "driveHeadReg") as u8;
		self.status = num(v, "statusReg") as u8;
		self.control = num(v, "controlReg") as u8;
		self.irq_pending = flag(v, "irqPending");
		self.dir = match v["transferDir"].as_str() {
			Some("read") => Dir::Read,
			Some("write") => Dir::Write,
			_ => Dir::None,
		};
		self.offset = num(v, "transferOffset") as usize;
		self.length = num(v, "transferLength") as usize;
		self.xfer_lba = num(v, "transferLba");
		self.remaining = num(v, "transferSectorsRemaining") as u32;
		self.chunk = num(v, "transferChunkSectors") as u32;
		self.lba_mode = flag(v, "transferLbaMode");
		let data = byte_field(&v["transferData"]);
		if !data.is_empty() {
			self.ensure_buf(data.len());
			self.buf[..data.len()].copy_from_slice(&data);
		}
		for slot in 0..2 {
			let src = &v["drives"][slot];
			let Some(d) = self.drives[slot].as_mut() else { continue };
			if !src.is_object() {
				continue;
			}
			d.cur_cylinders = num(src, "currentCylinders") as u32;
			d.cur_heads = num(src, "currentHeads") as u32;
			d.cur_spt = num(src, "currentSpt") as u32;
			d.multiple = num(src, "multipleSectors") as u32;
			d.cow.clear();
			for (lba, data) in sector_list(&src["cowSectors"]) {
				d.cow.insert(lba, data);
			}
			d.device.clear_dirty();
			let dev_dirty = sector_list(&src["deviceDirtySectors"]);
			if !dev_dirty.is_empty() && !d.device.import_dirty(&dev_dirty) {
				if !d.use_cow && d.device.can_write() {
					for (lba, data) in &dev_dirty {
						d.device.write_sectors(*lba, data);
					}
				} else {
					for (lba, data) in dev_dirty {
						d.cow.insert(lba, data);
					}
				}
			}
		}
	}
}

/// A byte field as exportState writes it (array) or as VDS1 metadata stores it (base64).
fn byte_field(v: &Value) -> Vec<u8> {
	match v {
		Value::String(_) => b64(v),
		Value::Array(a) => a.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect(),
		Value::Object(o) => {
			// a typed array that went through JSON.stringify without normalizing: {"0":..}
			let mut out = vec![0u8; o.len()];
			for (k, x) in o {
				if let Ok(i) = k.parse::<usize>() {
					if i < out.len() {
						out[i] = x.as_u64().unwrap_or(0) as u8;
					}
				}
			}
			out
		}
		_ => Vec::new(),
	}
}

/// [{lba, data}] or [{lba, dataB64}].
pub fn sector_list(v: &Value) -> Vec<DirtySector> {
	v.as_array()
		.map(|a| {
			a.iter()
				.map(|e| {
					let data = if e["data"].is_null() { b64(&e["dataB64"]) } else { byte_field(&e["data"]) };
					(num(e, "lba"), data)
				})
				.collect()
		})
		.unwrap_or_default()
}

fn read_drive(d: &mut Drive, lba: u64, count: usize, dest: &mut [u8]) {
	d.device.read_sectors_into(lba, count, &mut dest[..count * SECTOR]);
	if !d.cow.is_empty() {
		for i in 0..count {
			if let Some(s) = d.cow.get(&(lba + i as u64)) {
				dest[i * SECTOR..(i + 1) * SECTOR].copy_from_slice(&s[..SECTOR]);
			}
		}
	}
}

fn write_drive(d: &mut Drive, lba: u64, data: &[u8]) {
	if d.use_cow || !d.device.can_write() {
		for (i, s) in data.chunks_exact(SECTOR).enumerate() {
			d.cow.insert(lba + i as u64, s.to_vec());
		}
		return;
	}
	d.device.write_sectors(lba, data);
}

impl Device for IdeController {
	fn name(&self) -> &'static str {
		"ide"
	}

	fn ports(&self) -> Vec<(u16, u16)> {
		vec![(self.base_port, self.base_port + 7), (self.ctrl_port, self.ctrl_port + 1)]
	}

	fn port_in(&mut self, ctx: &mut DevCtx, port: u16, size: u8) -> Option<u32> {
		Some(match size {
			1 => self.in8(ctx, port) as u32,
			2 => self.in16(ctx, port) as u32,
			_ => self.in32(ctx, port),
		})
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
}
