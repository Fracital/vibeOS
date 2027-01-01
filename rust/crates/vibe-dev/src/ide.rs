//! The ATA/IDE primary channel of src/dos/ide.ts: taskfile on 0x1F0-0x1F7, device control
//! and alternate status on 0x3F6, drive address on 0x3F7, IRQ 14. PIO only (the TS model has
//! no bus-master DMA, no ATAPI and no 48-bit commands), two drives, CHS and LBA28.
//!
//! Note for the machine: memory.ts in8/out8 decode 0x3F7 as the floppy controller before the
//! registered handlers, so only 16 and 32-bit accesses at 0x3F6 reach this device's 0x3F7.

use std::collections::HashMap;

use serde_json::{Value, json};

use crate::device::{DevCtx, Device, jbytes};
use crate::disk::FastU64BuildHasher;
use crate::snapshot::{b64, flag, num};

pub const SECTOR: usize = 512;
pub const PRIMARY_BASE: u16 = 0x1F0;
pub const PRIMARY_CTRL: u16 = 0x3F6;
pub const PRIMARY_IRQ: u8 = 14;

pub const BUSMASTER_IO_BASE: u16 = 0xC000;
pub const BUSMASTER_IO_SIZE: u16 = 16;
pub const BM_CMD_START: u8 = 0x01;
pub const BM_CMD_READ: u8 = 0x08;
pub const BM_ST_ACTIVE: u8 = 0x01;
pub const BM_ST_ERROR: u8 = 0x02;
pub const BM_ST_INTR: u8 = 0x04;
pub const BM_ST_DRV0_DMA: u8 = 0x20;
pub const BM_ST_DRV1_DMA: u8 = 0x40;
const BM_MAX_PRD_ENTRIES: usize = 8192;
const DMA_CHUNK_SECTORS: usize = 256;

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
	cow: HashMap<u64, [u8; SECTOR], FastU64BuildHasher>,
	cow_min_lba: u64,
	cow_max_lba: u64,
	multiple: u32,
	max_multiple: u32,
	mwdma_mode: i8,
	udma_mode: i8,
}

#[derive(Clone, Copy)]
struct PrdCursor {
	next: u32,
	addr: u32,
	left: usize,
	eot: bool,
	entries: usize,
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
	let mut it = text.encode_utf16();
	for i in 0..count {
		let hi = it.next().unwrap_or(0x20) & 0xFF;
		let lo = it.next().unwrap_or(0x20) & 0xFF;
		words[off + i] = (hi << 8) | lo;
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
	transfer_ext: bool,
	hob_features: u8,
	hob_sector_count: u8,
	hob_lba_low: u8,
	hob_lba_mid: u8,
	hob_lba_high: u8,
	pub bm_io_base: u16,
	bm_command: [u8; 2],
	bm_status: [u8; 2],
	bm_prdt: [u32; 2],
	dma_dir: Dir,
	dma_lba: u64,
	dma_sectors: u32,
	remapped: bool,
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
			transfer_ext: false,
			hob_features: 0,
			hob_sector_count: 0,
			hob_lba_low: 0,
			hob_lba_mid: 0,
			hob_lba_high: 0,
			bm_io_base: BUSMASTER_IO_BASE,
			bm_command: [0, 0],
			bm_status: [0, 0],
			bm_prdt: [0, 0],
			dma_dir: Dir::None,
			dma_lba: 0,
			dma_sectors: 0,
			remapped: false,
		}
	}

	pub fn relocate_bus_master(&mut self, new_base: u16) {
		let base = new_base & 0xFFF0;
		if base == 0 || base == self.bm_io_base {
			return;
		}
		self.bm_io_base = base;
		self.remapped = true;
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
			cow: HashMap::with_hasher(FastU64BuildHasher::default()),
			cow_min_lba: u64::MAX,
			cow_max_lba: 0,
			multiple: 1,
			max_multiple: 16,
			mwdma_mode: -1,
			udma_mode: 2,
		});
		self.bm_status[0] |= if slot == 0 { BM_ST_DRV0_DMA } else { BM_ST_DRV1_DMA };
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
		self.bm_status[0] |= BM_ST_INTR;
		if self.control & 0x02 == 0 {
			ctx.irq.raise(self.irq);
		}
	}

	fn clear_irq(&mut self, ctx: &mut DevCtx) {
		let had_irq = self.irq_pending;
		self.irq_pending = false;
		if had_irq && self.control & 0x02 == 0 {
			ctx.irq.lower(self.irq);
		}
	}

	fn ensure_buf(&mut self, n: usize) {
		if self.buf.len() < n {
			self.buf.resize(n, 0);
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

	fn address48(&self) -> u64 {
		(self.lba_low as u64)
			| ((self.lba_mid as u64) << 8)
			| ((self.lba_high as u64) << 16)
			| ((self.hob_lba_low as u64) << 24)
			| ((self.hob_lba_mid as u64) << 32)
			| ((self.hob_lba_high as u64) << 40)
	}

	fn sector_count48(&self) -> u32 {
		let n = ((self.hob_sector_count as u32) << 8) | self.sector_count as u32;
		if n == 0 { 65536 } else { n }
	}

	fn regs_from_lba48(&mut self, lba: u64) {
		self.lba_low = lba as u8;
		self.lba_mid = (lba >> 8) as u8;
		self.lba_high = (lba >> 16) as u8;
		self.hob_lba_low = (lba >> 24) as u8;
		self.hob_lba_mid = (lba >> 32) as u8;
		self.hob_lba_high = (lba >> 40) as u8;
	}

	fn regs_from_lba(&mut self, lba: u64, is_lba: bool) {
		if self.transfer_ext {
			self.regs_from_lba48(lba);
			return;
		}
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
		w[49] = 0x0300;
		w[51] = 0x0200;
		w[53] = 0x0007;
		w[54] = d.cur_cylinders.min(16383) as u16;
		w[55] = d.cur_heads as u16;
		w[56] = d.cur_spt as u16;
		w[57] = cur as u16;
		w[58] = (cur >> 16) as u16;
		w[59] = if d.multiple > 0 { 0x0100 | (d.multiple as u16 & 0xFF) } else { 0 };
		w[60] = lba28 as u16;
		w[61] = (lba28 >> 16) as u16;
		w[63] = 0x0007 | if d.mwdma_mode >= 0 { 0x0100u16 << (d.mwdma_mode as u16) } else { 0 };
		w[64] = 0x0003;
		w[65] = 120;
		w[66] = 120;
		w[67] = 120;
		w[68] = 120;
		w[80] = 0x007E;
		w[82] = 0x4000;
		w[83] = 0x6400;
		w[84] = 0x4000;
		w[85] = 0x4000;
		w[86] = 0x2400;
		w[87] = 0x4000;
		w[88] = 0x003F | if d.udma_mode >= 0 { 0x0100u16 << (d.udma_mode as u16) } else { 0 };
		w[93] = 0x6001;
		w[100] = d.total_sectors as u16;
		w[101] = (d.total_sectors >> 16) as u16;
		w[102] = (d.total_sectors >> 32) as u16;
		w[103] = 0;
		let mut b = [0u8; SECTOR];
		for (i, x) in w.iter().enumerate() {
			b[i * 2..i * 2 + 2].copy_from_slice(&x.to_le_bytes());
		}
		b
	}

	fn abort(&mut self, ctx: &mut DevCtx, err: u8) {
		self.dma_dir = Dir::None;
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
		self.dma_dir = Dir::None;
		self.transfer_ext = false;
		let count = if self.sector_count == 0 { 256 } else { self.sector_count as u32 };
		match cmd {
			0x24 | 0x29 | 0x34 | 0x39 => {
				let count48 = self.sector_count48();
				let lba = self.address48();
				let d = self.drives[slot].as_ref().unwrap();
				if lba.saturating_add(count48 as u64) > d.total_sectors {
					self.abort(ctx, ER_IDNF);
					return;
				}
				let multiple = d.multiple;
				self.transfer_ext = true;
				self.xfer_lba = lba;
				self.lba_mode = true;
				self.remaining = count48;
				self.chunk = if cmd == 0x29 || cmd == 0x39 { multiple.max(1) } else { 1 };
				if cmd == 0x24 || cmd == 0x29 {
					self.next_read_chunk(ctx);
				} else {
					self.next_write_chunk();
				}
			}
			0xC8 | 0xC9 | 0xCA | 0xCB | 0x25 | 0x35 => {
				let ext = cmd == 0x25 || cmd == 0x35;
				let d = self.drives[slot].as_ref().unwrap();
				let total = d.total_sectors;
				let (lba, cnt) = if ext {
					(Some(self.address48()), self.sector_count48())
				} else {
					(self.address(d).0, count)
				};
				let Some(lba) = lba.filter(|l| l.saturating_add(cnt as u64) <= total) else {
					self.abort(ctx, ER_IDNF);
					return;
				};
				self.dir = Dir::None;
				self.transfer_ext = ext;
				self.dma_dir = if matches!(cmd, 0xC8 | 0xC9 | 0x25) { Dir::Read } else { Dir::Write };
				self.dma_lba = lba;
				self.dma_sectors = cnt;
				self.status = SR_DRDY | SR_DSC | SR_DRQ;
				self.try_start_dma(ctx);
			}
			0x40 | 0x41 | 0x42 => {
				let ext = cmd == 0x42;
				let d = self.drives[slot].as_ref().unwrap();
				let total = d.total_sectors;
				let (lba, cnt) = if ext {
					(Some(self.address48()), self.sector_count48())
				} else {
					(self.address(d).0, count)
				};
				if lba.filter(|l| l.saturating_add(cnt as u64) <= total).is_none() {
					self.abort(ctx, ER_IDNF);
					return;
				}
				self.status = SR_DRDY | SR_DSC;
				self.raise(ctx);
			}
			0xF8 | 0x27 => {
				let max = self.drives[slot].as_ref().unwrap().total_sectors.saturating_sub(1);
				if cmd == 0x27 {
					self.regs_from_lba48(max);
				} else {
					let m = max.min(0x0FFF_FFFF) as u32;
					self.lba_low = m as u8;
					self.lba_mid = (m >> 8) as u8;
					self.lba_high = (m >> 16) as u8;
					self.drive_head = (self.drive_head & 0xF0) | ((m >> 24) as u8 & 0x0F);
				}
				self.status = SR_DRDY | SR_DSC;
				self.raise(ctx);
			}
			0xEF => {
				if self.features == 0x03 {
					let mode = self.sector_count;
					let kind = mode & 0xF8;
					let n = mode & 0x07;
					let d = self.drives[slot].as_mut().unwrap();
					if kind == 0x20 && n <= 2 {
						d.mwdma_mode = n as i8;
						d.udma_mode = -1;
					} else if kind == 0x40 && n <= 5 {
						d.udma_mode = n as i8;
						d.mwdma_mode = -1;
					} else if !(mode <= 0x01 || (kind == 0x08 && n <= 4)) {
						self.abort(ctx, ER_ABRT);
						return;
					}
				}
				self.status = SR_DRDY | SR_DSC;
				self.raise(ctx);
			}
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
			0xE7 | 0xEA | 0x70 | 0xE0 | 0xE1 => {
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

	fn try_start_dma(&mut self, ctx: &mut DevCtx) {
		if self.dma_dir == Dir::None || self.bm_command[0] & BM_CMD_START == 0 {
			return;
		}
		if !self.has_selected() {
			return;
		}
		self.run_dma(ctx);
	}

	fn next_prd(ctx: &DevCtx, c: &mut PrdCursor) -> bool {
		if c.eot || c.entries >= BM_MAX_PRD_ENTRIES {
			return false;
		}
		c.addr = ctx.mem.r32(c.next) & 0xFFFF_FFFE;
		let ctl = ctx.mem.r32(c.next.wrapping_add(4));
		let count = (ctl & 0xFFFE) as usize;
		c.left = if count == 0 { 0x1_0000 } else { count };
		c.eot = ctl & 0x8000_0000 != 0;
		c.next = c.next.wrapping_add(8);
		c.entries += 1;
		true
	}

	fn copy_prd(ctx: &mut DevCtx, c: &mut PrdCursor, buf: &mut [u8], len: usize, to_guest: bool) -> usize {
		let mut done = 0usize;
		while done < len {
			if c.left == 0 && !Self::next_prd(ctx, c) {
				break;
			}
			let take = c.left.min(len - done);
			if to_guest {
				ctx.mem.write(c.addr, &buf[done..done + take]);
			} else {
				ctx.mem.read(c.addr, &mut buf[done..done + take]);
			}
			c.addr = c.addr.wrapping_add(take as u32);
			c.left -= take;
			done += take;
		}
		done
	}

	fn run_dma(&mut self, ctx: &mut DevCtx) {
		let slot = self.selected();
		let to_guest = self.dma_dir == Dir::Read;
		let mut cursor = PrdCursor { next: self.bm_prdt[0] & 0xFFFF_FFFC, addr: 0, left: 0, eot: false, entries: 0 };
		let mut lba = self.dma_lba;
		let mut remaining = self.dma_sectors as usize;
		let mut short = false;
		while remaining > 0 {
			if cursor.left == 0 && !Self::next_prd(ctx, &mut cursor) {
				short = true;
				break;
			}
			// Fast path: coalesce contiguous physical PRD entries and transfer full sectors
			// directly between disk and guest RAM without copying through the scratch buffer.
			let ram_len = ctx.mem.ram.len();
			let max_bytes = remaining * SECTOR;
			let run_start = cursor.addr as usize;
			if cursor.left > 0 && run_start <= ram_len {
				let mut probe = cursor;
				let first_take = probe.left.min(max_bytes);
				if run_start.checked_add(first_take).is_some_and(|end| end <= ram_len) {
					let mut run_bytes = first_take;
					probe.addr = probe.addr.wrapping_add(first_take as u32);
					probe.left -= first_take;

					let mut best_bytes = (run_bytes / SECTOR) * SECTOR;
					let mut best_cursor = if best_bytes == run_bytes {
						probe
					} else {
						let mut c = cursor;
						c.addr = c.addr.wrapping_add(best_bytes as u32);
						c.left -= best_bytes;
						c
					};

					while probe.left == 0 && run_bytes < max_bytes {
						if !Self::next_prd(ctx, &mut probe) {
							break;
						}
						let cur_end = run_start + run_bytes;
						if probe.addr as usize != cur_end {
							break;
						}
						let take = probe.left.min(max_bytes - run_bytes);
						if cur_end.checked_add(take).map_or(true, |end| end > ram_len) {
							break;
						}
						probe.addr = probe.addr.wrapping_add(take as u32);
						probe.left -= take;
						run_bytes += take;
						let aligned = (run_bytes / SECTOR) * SECTOR;
						if aligned > best_bytes {
							let overshoot = run_bytes - aligned;
							if overshoot <= take {
								best_bytes = aligned;
								best_cursor = probe;
								best_cursor.addr = best_cursor.addr.wrapping_sub(overshoot as u32);
								best_cursor.left += overshoot;
							}
						}
					}

					if best_bytes >= SECTOR {
						let direct_sectors = best_bytes / SECTOR;
						let drive = self.drives[slot].as_mut().unwrap();
						if to_guest {
							read_drive(drive, lba, direct_sectors, &mut ctx.mem.ram[run_start..run_start + best_bytes]);
						} else {
							write_drive(drive, lba, &ctx.mem.ram[run_start..run_start + best_bytes]);
						}
						cursor = best_cursor;
						lba += direct_sectors as u64;
						remaining -= direct_sectors;
						continue;
					}
				}
			}
			let n = remaining.min(DMA_CHUNK_SECTORS);
			let bytes = n * SECTOR;
			self.ensure_buf(bytes);
			if to_guest {
				read_drive(self.drives[slot].as_mut().unwrap(), lba, n, &mut self.buf[..bytes]);
				if Self::copy_prd(ctx, &mut cursor, &mut self.buf[..bytes], bytes, true) < bytes {
					short = true;
				}
			} else {
				let got = Self::copy_prd(ctx, &mut cursor, &mut self.buf[..bytes], bytes, false);
				let whole = got / SECTOR;
				if whole > 0 {
					write_drive(self.drives[slot].as_mut().unwrap(), lba, &self.buf[..whole * SECTOR]);
				}
				if got < bytes {
					short = true;
				}
			}
			if short {
				break;
			}
			lba += n as u64;
			remaining -= n;
		}
		self.dma_dir = Dir::None;
		self.dir = Dir::None;
		self.sector_count = 0;
		if self.transfer_ext {
			self.hob_sector_count = 0;
		}
		if short {
			self.bm_status[0] = (self.bm_status[0] & !BM_ST_ACTIVE) | BM_ST_ERROR;
			self.error = ER_ABRT;
			self.status = SR_DRDY | SR_DSC | SR_ERR;
			self.raise(ctx);
			return;
		}
		let prd_longer = cursor.left > 0 || !cursor.eot;
		if !prd_longer {
			self.bm_status[0] &= !BM_ST_ACTIVE;
		}
		self.status = SR_DRDY | SR_DSC;
		self.raise(ctx);
	}

	pub fn is_bus_master_port(&self, port: u16) -> bool {
		port >= self.bm_io_base && port < self.bm_io_base.wrapping_add(BUSMASTER_IO_SIZE)
	}

	fn bus_master_read8(&self, port: u16) -> u8 {
		let off = port.wrapping_sub(self.bm_io_base);
		let ch = if off >= 8 { 1 } else { 0 };
		match off & 7 {
			0 => self.bm_command[ch] & 0x09,
			2 => self.bm_status[ch] & 0x67,
			4..=7 => (self.bm_prdt[ch] >> ((off & 3) * 8)) as u8,
			_ => 0,
		}
	}

	fn bus_master_write8(&mut self, ctx: &mut DevCtx, port: u16, v: u8) {
		let off = port.wrapping_sub(self.bm_io_base);
		let ch = if off >= 8 { 1 } else { 0 };
		match off & 7 {
			0 => {
				let was_started = self.bm_command[ch] & BM_CMD_START != 0;
				let start = v & BM_CMD_START != 0;
				let dir = if was_started { self.bm_command[ch] & BM_CMD_READ } else { v & BM_CMD_READ };
				self.bm_command[ch] = dir | if start { BM_CMD_START } else { 0 };
				if start && !was_started {
					self.bm_status[ch] |= BM_ST_ACTIVE;
					if ch == 0 {
						self.try_start_dma(ctx);
					}
				} else if !start && was_started {
					self.bm_status[ch] &= !BM_ST_ACTIVE;
					if ch == 0 && self.dma_dir != Dir::None {
						self.dma_dir = Dir::None;
						self.status = SR_DRDY | SR_DSC;
					}
				}
			}
			2 => {
				self.bm_status[ch] = (self.bm_status[ch] & BM_ST_ACTIVE)
					| (self.bm_status[ch] & !v & (BM_ST_ERROR | BM_ST_INTR))
					| (v & (BM_ST_DRV0_DMA | BM_ST_DRV1_DMA));
			}
			4..=7 => {
				let shift = (off & 3) * 8;
				let next = (self.bm_prdt[ch] & !(0xFFu32 << shift)) | ((v as u32) << shift);
				self.bm_prdt[ch] = next & 0xFFFF_FFFC;
			}
			_ => {}
		}
	}

	/// Fast path for side-effect-free single-byte IDE/BMIDE register reads that do not need
	/// `DevCtx`, `PhysMem`, or `IrqSink`. Deliberately excludes the data port (`base_port`) and
	/// `ctrl_port + 1` (0x3F7, decoded by the floppy controller before IDE in `Hw`).
	#[inline]
	pub fn read_reg_fast(&mut self, port: u16) -> Option<u8> {
		if self.is_bus_master_port(port) {
			return Some(self.bus_master_read8(port));
		}
		if port == self.ctrl_port {
			return Some(if self.has_selected() { self.status } else { 0xFF });
		}
		let reg = port.wrapping_sub(self.base_port);
		if !(1..=7).contains(&reg) {
			return None;
		}
		let hob = self.control & 0x80 != 0;
		Some(match reg {
			1 => if hob { self.hob_features } else { self.error },
			2 => if hob { self.hob_sector_count } else { self.sector_count },
			3 => if hob { self.hob_lba_low } else { self.lba_low },
			4 => if hob { self.hob_lba_mid } else { self.lba_mid },
			5 => if hob { self.hob_lba_high } else { self.lba_high },
			6 => self.drive_head,
			7 => {
				self.irq_pending = false;
				if self.has_selected() { self.status } else { 0xFF }
			}
			_ => unreachable!(),
		})
	}

	/// Fast path for single-byte IDE/BMIDE register writes that cannot trigger DMA or raise an
	/// IRQ. Returns `false` for `0x1F0` (data), `0x1F7` (command), `0x3F6` (control/reset), and
	/// primary bus-master start transitions so callers fall back to the full `DevCtx` path.
	#[inline]
	pub fn write_reg_fast(&mut self, port: u16, v: u8) -> bool {
		if self.is_bus_master_port(port) {
			let off = port.wrapping_sub(self.bm_io_base);
			let ch = if off >= 8 { 1 } else { 0 };
			match off & 7 {
				0 => {
					let was_started = self.bm_command[ch] & BM_CMD_START != 0;
					let start = v & BM_CMD_START != 0;
					if ch == 0 && start && !was_started {
						return false;
					}
					let dir = if was_started { self.bm_command[ch] & BM_CMD_READ } else { v & BM_CMD_READ };
					self.bm_command[ch] = dir | if start { BM_CMD_START } else { 0 };
					if start && !was_started {
						self.bm_status[ch] |= BM_ST_ACTIVE;
					} else if !start && was_started {
						self.bm_status[ch] &= !BM_ST_ACTIVE;
						if ch == 0 && self.dma_dir != Dir::None {
							self.dma_dir = Dir::None;
							self.status = SR_DRDY | SR_DSC;
						}
					}
				}
				2 => {
					self.bm_status[ch] = (self.bm_status[ch] & BM_ST_ACTIVE)
						| (self.bm_status[ch] & !v & (BM_ST_ERROR | BM_ST_INTR))
						| (v & (BM_ST_DRV0_DMA | BM_ST_DRV1_DMA));
				}
				4..=7 => {
					let shift = (off & 3) * 8;
					let next = (self.bm_prdt[ch] & !(0xFFu32 << shift)) | ((v as u32) << shift);
					self.bm_prdt[ch] = next & 0xFFFF_FFFC;
				}
				_ => {}
			}
			return true;
		}
		let reg = port.wrapping_sub(self.base_port);
		if !(1..=6).contains(&reg) {
			return false;
		}
		self.control &= !0x80;
		match reg {
			1 => { self.hob_features = self.features; self.features = v; }
			2 => { self.hob_sector_count = self.sector_count; self.sector_count = v; }
			3 => { self.hob_lba_low = self.lba_low; self.lba_low = v; }
			4 => { self.hob_lba_mid = self.lba_mid; self.lba_mid = v; }
			5 => { self.hob_lba_high = self.lba_high; self.lba_high = v; }
			6 => {
				self.drive_head = v;
				self.status = if self.has_selected() { SR_DRDY | SR_DSC } else { 0 };
			}
			_ => unreachable!(),
		}
		true
	}

	#[inline]
	pub fn read_data_fast(&mut self, size: u8) -> Option<u32> {
		if self.dir != Dir::Read {
			return None;
		}
		let bytes = match size {
			1 => 1,
			2 => 2,
			_ => 4,
		};
		// Only take the fast path while bytes remain after this access so chunk completion
		// and IRQ delivery stay on the full path.
		if self.offset + bytes < self.length {
			let o = self.offset;
			let v = match bytes {
				1 => self.buf[o] as u32,
				2 => u16::from_le_bytes([self.buf[o], self.buf[o + 1]]) as u32,
				_ => u32::from_le_bytes([self.buf[o], self.buf[o + 1], self.buf[o + 2], self.buf[o + 3]]),
			};
			self.offset = o + bytes;
			return Some(v);
		}
		None
	}

	#[inline]
	pub fn write_data_fast(&mut self, size: u8, v: u32) -> bool {
		if self.dir != Dir::Write {
			return false;
		}
		let bytes = match size {
			1 => 1,
			2 => 2,
			_ => 4,
		};
		if self.offset + bytes < self.length {
			let o = self.offset;
			match bytes {
				1 => self.buf[o] = v as u8,
				2 => self.buf[o..o + 2].copy_from_slice(&(v as u16).to_le_bytes()),
				_ => self.buf[o..o + 4].copy_from_slice(&v.to_le_bytes()),
			}
			self.offset = o + bytes;
			return true;
		}
		false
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
		self.dma_dir = Dir::None;
		self.transfer_ext = false;
		self.hob_features = 0;
		self.hob_sector_count = 0;
		self.hob_lba_low = 0;
		self.hob_lba_mid = 0;
		self.hob_lba_high = 0;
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
		if self.is_bus_master_port(port) {
			return self.bus_master_read8(port);
		}
		if port == self.ctrl_port {
			// alternate status leaves the pending interrupt alone
			return if self.has_selected() { self.status } else { 0xFF };
		}
		if port == self.ctrl_port.wrapping_add(1) {
			let ds = if self.selected() == 0 { 0x01 } else { 0x02 };
			let head_inv = !(self.drive_head & 0x0F) & 0x0F;
			return 0x80 | (head_inv << 2) | ds;
		}
		let hob = self.control & 0x80 != 0;
		match port.wrapping_sub(self.base_port) {
			0 => self.read_data(ctx),
			1 => if hob { self.hob_features } else { self.error },
			2 => if hob { self.hob_sector_count } else { self.sector_count },
			3 => if hob { self.hob_lba_low } else { self.lba_low },
			4 => if hob { self.hob_lba_mid } else { self.lba_mid },
			5 => if hob { self.hob_lba_high } else { self.lba_high },
			6 => self.drive_head,
			7 => {
				self.clear_irq(ctx);
				if self.has_selected() { self.status } else { 0xFF }
			}
			_ => 0xFF,
		}
	}

	pub fn out8(&mut self, ctx: &mut DevCtx, port: u16, v: u8) {
		if self.is_bus_master_port(port) {
			self.bus_master_write8(ctx, port, v);
			return;
		}
		if port == self.ctrl_port {
			let prev = self.control & 0x04 != 0;
			let next = v & 0x04 != 0;
			let was_nien = self.control & 0x02 != 0;
			let now_nien = v & 0x02 != 0;
			let had_irq = self.irq_pending;
			self.control = v;
			if prev && !next {
				self.software_reset();
				if had_irq && !was_nien {
					ctx.irq.lower(self.irq);
				}
			} else if !was_nien && now_nien && had_irq {
				ctx.irq.lower(self.irq);
			}
			return;
		}
		let reg = port.wrapping_sub(self.base_port);
		if (1..=6).contains(&reg) {
			self.control &= !0x80;
		}
		match reg {
			0 => self.write_data(ctx, v),
			1 => { self.hob_features = self.features; self.features = v; }
			2 => { self.hob_sector_count = self.sector_count; self.sector_count = v; }
			3 => { self.hob_lba_low = self.lba_low; self.lba_low = v; }
			4 => { self.hob_lba_mid = self.lba_mid; self.lba_mid = v; }
			5 => { self.hob_lba_high = self.lba_high; self.lba_high = v; }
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
			if self.dir == Dir::Read && self.offset + 2 <= self.length {
				let v = u16::from_le_bytes([self.buf[self.offset], self.buf[self.offset + 1]]);
				self.offset += 2;
				if self.offset >= self.length {
					self.finish_read(ctx);
				}
				return v;
			}
			let lo = self.read_data(ctx) as u16;
			let hi = self.read_data(ctx) as u16;
			return lo | hi << 8;
		}
		self.in8(ctx, port) as u16 | (self.in8(ctx, port.wrapping_add(1)) as u16) << 8
	}

	pub fn out16(&mut self, ctx: &mut DevCtx, port: u16, v: u16) {
		if port == self.base_port {
			if self.dir == Dir::Write && self.offset + 2 <= self.length {
				self.buf[self.offset..self.offset + 2].copy_from_slice(&v.to_le_bytes());
				self.offset += 2;
				if self.offset >= self.length {
					self.finish_write(ctx);
				}
				return;
			}
			self.write_data(ctx, v as u8);
			self.write_data(ctx, (v >> 8) as u8);
			return;
		}
		self.out8(ctx, port, v as u8);
		self.out8(ctx, port.wrapping_add(1), (v >> 8) as u8);
	}

	pub fn in32(&mut self, ctx: &mut DevCtx, port: u16) -> u32 {
		if port == self.base_port {
			if self.dir == Dir::Read && self.offset + 4 <= self.length {
				let v = u32::from_le_bytes([
					self.buf[self.offset],
					self.buf[self.offset + 1],
					self.buf[self.offset + 2],
					self.buf[self.offset + 3],
				]);
				self.offset += 4;
				if self.offset >= self.length {
					self.finish_read(ctx);
				}
				return v;
			}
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
			if self.dir == Dir::Write && self.offset + 4 <= self.length {
				self.buf[self.offset..self.offset + 4].copy_from_slice(&v.to_le_bytes());
				self.offset += 4;
				if self.offset >= self.length {
					self.finish_write(ctx);
				}
				return;
			}
			for i in 0..4 {
				self.write_data(ctx, (v >> (i * 8)) as u8);
			}
			return;
		}
		self.out16(ctx, port, v as u16);
		self.out16(ctx, port.wrapping_add(2), (v >> 16) as u16);
	}

	pub fn export(&self) -> Value {
		use base64::Engine;
		let sectors = |v: Vec<DirtySector>| -> Value {
			Value::Array(
				v.into_iter()
					.map(|(lba, d)| json!({ "lba": lba, "dataB64": base64::engine::general_purpose::STANDARD.encode(d) }))
					.collect(),
			)
		};
		let drives: Vec<Value> = self
			.drives
			.iter()
			.map(|d| match d {
				None => Value::Null,
				Some(d) => {
					let mut cow: Vec<DirtySector> = d.cow.iter().map(|(l, s)| (*l, s.to_vec())).collect();
					cow.sort_by_key(|e| e.0);
					json!({
						"currentCylinders": d.cur_cylinders,
						"currentHeads": d.cur_heads,
						"currentSpt": d.cur_spt,
						"multipleSectors": d.multiple,
						"cowSectors": sectors(cow),
						"deviceDirtySectors": sectors(d.device.export_dirty().unwrap_or_default()),
						"mwdmaMode": d.mwdma_mode,
						"udmaMode": d.udma_mode,
					})
				}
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
			"transferExt": self.transfer_ext,
			"hob": [self.hob_features, self.hob_sector_count, self.hob_lba_low, self.hob_lba_mid, self.hob_lba_high],
			"busMaster": {
				"ioBase": self.bm_io_base,
				"command": self.bm_command.to_vec(),
				"status": self.bm_status.to_vec(),
				"prdt": self.bm_prdt.to_vec(),
				"dmaDir": self.dma_dir.as_str(),
				"dmaLba": self.dma_lba,
				"dmaSectors": self.dma_sectors,
			},
		})
	}

	pub fn import(&mut self, v: &Value) {
		self.import_inner(v, None, false);
	}

	/// Imports IDE controller state, optionally using pre-parsed `ParsedIdeDrive` sector lists
	/// and skipping redundant `deviceDirtySectors` writes when `Machine::restore_inner` has
	/// already populated the shared `Disk` overlay.
	pub fn import_with_preloaded(
		&mut self,
		v: &Value,
		drives: Option<&[crate::snapshot::ParsedIdeDrive]>,
		device_dirty_already_in_disk: bool,
	) {
		self.import_inner(v, drives, device_dirty_already_in_disk);
	}

	fn import_inner(
		&mut self,
		v: &Value,
		preloaded: Option<&[crate::snapshot::ParsedIdeDrive]>,
		device_dirty_already_in_disk: bool,
	) {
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
		self.length = num(v, "transferLength") as usize;
		self.ensure_buf(self.length);
		self.offset = (num(v, "transferOffset") as usize).min(self.length);
		self.xfer_lba = num(v, "transferLba");
		self.remaining = num(v, "transferSectorsRemaining") as u32;
		self.chunk = num(v, "transferChunkSectors") as u32;
		self.lba_mode = flag(v, "transferLbaMode");
		self.transfer_ext = flag(v, "transferExt");
		if let Some(h) = v["hob"].as_array() {
			self.hob_features = h.first().and_then(|x| x.as_u64()).unwrap_or(0) as u8;
			self.hob_sector_count = h.get(1).and_then(|x| x.as_u64()).unwrap_or(0) as u8;
			self.hob_lba_low = h.get(2).and_then(|x| x.as_u64()).unwrap_or(0) as u8;
			self.hob_lba_mid = h.get(3).and_then(|x| x.as_u64()).unwrap_or(0) as u8;
			self.hob_lba_high = h.get(4).and_then(|x| x.as_u64()).unwrap_or(0) as u8;
		} else {
			self.hob_features = 0;
			self.hob_sector_count = 0;
			self.hob_lba_low = 0;
			self.hob_lba_mid = 0;
			self.hob_lba_high = 0;
		}
		if v["busMaster"].is_object() {
			let bm = &v["busMaster"];
			if bm["ioBase"].is_number() {
				self.relocate_bus_master(num(bm, "ioBase") as u16);
			}
			for ch in 0..2 {
				self.bm_command[ch] = bm["command"].get(ch).and_then(|x| x.as_u64()).unwrap_or(0) as u8 & 0x09;
				self.bm_status[ch] = bm["status"].get(ch).and_then(|x| x.as_u64()).unwrap_or(0) as u8 & 0x67;
				self.bm_prdt[ch] = bm["prdt"].get(ch).and_then(|x| x.as_u64()).unwrap_or(0) as u32;
			}
			self.dma_dir = match bm["dmaDir"].as_str() {
				Some("read") => Dir::Read,
				Some("write") => Dir::Write,
				_ => Dir::None,
			};
			self.dma_lba = num(bm, "dmaLba");
			self.dma_sectors = num(bm, "dmaSectors") as u32;
		} else {
			self.bm_command = [0, 0];
			self.bm_prdt = [0, 0];
			self.dma_dir = Dir::None;
		}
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
			#[cfg(not(target_arch = "wasm32"))]
			{
				let snap_sectors = (d.cur_cylinders as u64)
					.saturating_mul(d.cur_heads as u64)
					.saturating_mul(d.cur_spt as u64);
				let disk_sectors = d.device.size_bytes() / (SECTOR as u64);
				let chs_clamped = d.cur_cylinders == 16383 && d.cur_heads == 16 && d.cur_spt == 63 && disk_sectors >= snap_sectors;
				if snap_sectors > 0 && disk_sectors > 0 && !chs_clamped {
					let diff = snap_sectors.abs_diff(disk_sectors);
					if diff.saturating_mul(50) > snap_sectors {
						eprintln!(
							"[ide] WARNING: drive {} snapshot CHS ({}x{}x{} = {} sectors) mismatches attached disk ({} sectors); demand-paged reads may corrupt guest memory",
							slot, d.cur_cylinders, d.cur_heads, d.cur_spt, snap_sectors, disk_sectors
						);
					}
				}
			}
			d.multiple = num(src, "multipleSectors") as u32;
			if let Some(m) = src["mwdmaMode"].as_i64() {
				d.mwdma_mode = m as i8;
			}
			if let Some(u) = src["udmaMode"].as_i64() {
				d.udma_mode = u as i8;
			}
			d.cow.clear();
			d.cow_min_lba = u64::MAX;
			d.cow_max_lba = 0;
			d.device.clear_dirty();
			// Machine::restore already applied both cow and device_dirty into the shared Disk overlay.
			if device_dirty_already_in_disk {
				continue;
			}
			if let Some(pd) = preloaded.and_then(|p| p.get(slot)) {
				for s in &pd.cow {
					insert_cow(&mut d.cow, &mut d.cow_min_lba, &mut d.cow_max_lba, s.lba, s.data.as_slice());
				}
			} else {
				for (lba, data) in sector_list(&src["cowSectors"]) {
					insert_cow(&mut d.cow, &mut d.cow_min_lba, &mut d.cow_max_lba, lba, &data);
				}
			}
			let dev_dirty: Vec<DirtySector> = if let Some(pd) = preloaded.and_then(|p| p.get(slot)) {
				pd.device_dirty.iter().map(|s| (s.lba, s.data.as_slice().to_vec())).collect()
			} else {
				sector_list(&src["deviceDirtySectors"])
			};
			if !dev_dirty.is_empty() && !d.device.import_dirty(&dev_dirty) {
				if !d.use_cow && d.device.can_write() {
					for (lba, data) in &dev_dirty {
						d.device.write_sectors(*lba, data);
					}
				} else {
					for (lba, data) in dev_dirty {
						insert_cow(&mut d.cow, &mut d.cow_min_lba, &mut d.cow_max_lba, lba, &data);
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

fn insert_cow(
	cow: &mut HashMap<u64, [u8; SECTOR], FastU64BuildHasher>,
	min_lba: &mut u64,
	max_lba: &mut u64,
	lba: u64,
	src: &[u8],
) {
	let s: [u8; SECTOR] = if let Ok(exact) = src.try_into() {
		exact
	} else {
		let mut buf = [0u8; SECTOR];
		let n = src.len().min(SECTOR);
		buf[..n].copy_from_slice(&src[..n]);
		buf
	};
	cow.insert(lba, s);
	*min_lba = (*min_lba).min(lba);
	*max_lba = (*max_lba).max(lba);
}

fn read_drive(d: &mut Drive, lba: u64, count: usize, dest: &mut [u8]) {
	let has_cow = !d.cow.is_empty() && lba.saturating_add(count as u64) > d.cow_min_lba && lba <= d.cow_max_lba;
	if count == 1 && has_cow {
		if let Some(s) = d.cow.get(&lba) {
			dest[..SECTOR].copy_from_slice(s);
			return;
		}
	}
	d.device.read_sectors_into(lba, count, &mut dest[..count * SECTOR]);
	if has_cow {
		for i in 0..count {
			if let Some(s) = d.cow.get(&(lba + i as u64)) {
				dest[i * SECTOR..(i + 1) * SECTOR].copy_from_slice(s);
			}
		}
	}
}

fn write_drive(d: &mut Drive, lba: u64, data: &[u8]) {
	if d.use_cow || !d.device.can_write() {
		for (i, s) in data.chunks_exact(SECTOR).enumerate() {
			let cur = lba + i as u64;
			let arr: [u8; SECTOR] = s.try_into().unwrap();
			d.cow.insert(cur, arr);
			d.cow_min_lba = d.cow_min_lba.min(cur);
			d.cow_max_lba = d.cow_max_lba.max(cur);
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
		vec![
			(self.base_port, self.base_port + 7),
			(self.ctrl_port, self.ctrl_port + 1),
			(self.bm_io_base, self.bm_io_base + BUSMASTER_IO_SIZE - 1),
		]
	}

	fn take_remap(&mut self) -> bool {
		std::mem::take(&mut self.remapped)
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

#[cfg(test)]
mod tests {
	use super::*;
	use crate::device::{IrqSink, PhysMem};

	#[test]
	fn pio_fast_path_and_cow_sector_roundtrip() {
		let mut img = vec![0u8; 8 * SECTOR];
		for i in 0..SECTOR {
			img[2 * SECTOR + i] = (i ^ 0x5A) as u8;
		}
		let mut ide = IdeController::default();
		ide.attach_drive(0, Box::new(MemoryBlockDevice::new(img, true)), DriveOptions::default());

		let mut ram = vec![0u8; 0x1000];
		let mut irq = IrqSink::default();
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };

		// PIO write sector 3 using fast path for the first 255 words and full path on word 255.
		ide.out8(&mut ctx, 0x1F6, 0xE0);
		ide.out8(&mut ctx, 0x1F2, 1);
		ide.out8(&mut ctx, 0x1F3, 3);
		ide.out8(&mut ctx, 0x1F4, 0);
		ide.out8(&mut ctx, 0x1F5, 0);
		ide.out8(&mut ctx, 0x1F7, 0x30);
		for w in 0..255u16 {
			assert!(ide.write_data_fast(2, (0xA000 | w) as u32));
		}
		assert!(!ide.write_data_fast(2, 0xA0FF));
		ide.out16(&mut ctx, 0x1F0, 0xA0FF);
		assert_eq!(ide.cow_sector_count(0), 1);

		// PIO read sector 3 back via fast path for the first 255 words and full path on word 255.
		ide.out8(&mut ctx, 0x1F2, 1);
		ide.out8(&mut ctx, 0x1F3, 3);
		ide.out8(&mut ctx, 0x1F4, 0);
		ide.out8(&mut ctx, 0x1F5, 0);
		ide.out8(&mut ctx, 0x1F7, 0x20);
		for w in 0..255u16 {
			assert_eq!(ide.read_data_fast(2), Some((0xA000 | w) as u32));
		}
		assert_eq!(ide.read_data_fast(2), None);
		assert_eq!(ide.in16(&mut ctx, 0x1F0), 0xA0FF);

		// Export + import preserves COW sector in sorted order.
		let state = ide.export();
		let mut ide2 = IdeController::default();
		ide2.attach_drive(0, Box::new(MemoryBlockDevice::new(vec![0u8; 8 * SECTOR], true)), DriveOptions::default());
		ide2.import(&state);
		assert_eq!(ide2.cow_sector_count(0), 1);
		let back = ide2.read_back(0, 3, 1);
		assert_eq!(&back[0..2], &0xA000u16.to_le_bytes());
		assert_eq!(&back[510..512], &0xA0FFu16.to_le_bytes());
	}

	struct CountingBlockDevice {
		data: Vec<u8>,
		read_calls: std::sync::Arc<std::sync::atomic::AtomicUsize>,
	}

	impl IdeBlockDevice for CountingBlockDevice {
		fn size_bytes(&self) -> u64 {
			self.data.len() as u64
		}
		fn read_sectors_into(&mut self, lba: u64, count: usize, dest: &mut [u8]) {
			self.read_calls.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
			let total = count * SECTOR;
			let off = (lba as usize).saturating_mul(SECTOR).min(self.data.len());
			let avail = total.min(self.data.len() - off);
			dest[..avail].copy_from_slice(&self.data[off..off + avail]);
			dest[avail..total].fill(0);
		}
	}

	fn write_prd(ram: &mut [u8], table: usize, idx: usize, addr: u32, count: u16, eot: bool) {
		let off = table + idx * 8;
		ram[off..off + 4].copy_from_slice(&addr.to_le_bytes());
		let ctl = (count as u32) | if eot { 0x8000_0000 } else { 0 };
		ram[off + 4..off + 8].copy_from_slice(&ctl.to_le_bytes());
	}

	#[test]
	fn dma_coalesces_contiguous_prds_into_single_read() {
		let mut img = vec![0u8; 32 * SECTOR];
		for (i, b) in img.iter_mut().enumerate() {
			*b = (i.wrapping_mul(37) ^ 0xA5) as u8;
		}
		let read_calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
		let mut ide = IdeController::default();
		ide.attach_drive(0, Box::new(CountingBlockDevice { data: img.clone(), read_calls: read_calls.clone() }), DriveOptions::default());

		let mut ram = vec![0u8; 0x10000];
		let prdt = 0x0200usize;
		// Two contiguous 4 KiB PRDs covering 16 sectors starting at 0x1000.
		write_prd(&mut ram, prdt, 0, 0x1000, 4096, false);
		write_prd(&mut ram, prdt, 1, 0x2000, 4096, true);

		let mut irq = IrqSink::default();
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
		ide.out32(&mut ctx, BUSMASTER_IO_BASE + 4, prdt as u32);
		ide.out8(&mut ctx, 0x1F6, 0xE0);
		ide.out8(&mut ctx, 0x1F2, 16);
		ide.out8(&mut ctx, 0x1F3, 2);
		ide.out8(&mut ctx, 0x1F4, 0);
		ide.out8(&mut ctx, 0x1F5, 0);
		ide.out8(&mut ctx, 0x1F7, 0xC8); // READ DMA
		ide.out8(&mut ctx, BUSMASTER_IO_BASE, BM_CMD_START | BM_CMD_READ);

		assert_eq!(read_calls.load(std::sync::atomic::Ordering::Relaxed), 1);
		assert_eq!(&ram[0x1000..0x3000], &img[2 * SECTOR..18 * SECTOR]);
		assert_eq!(ide.bm_status[0] & BM_ST_ACTIVE, 0);
		assert_ne!(ide.bm_status[0] & BM_ST_INTR, 0);

		// Two contiguous sub-sector PRDs (256 + 256) also coalesce into one direct sector read.
		read_calls.store(0, std::sync::atomic::Ordering::Relaxed);
		write_prd(&mut ram, prdt, 0, 0x4000, 256, false);
		write_prd(&mut ram, prdt, 1, 0x4100, 256, true);
		let mut irq = IrqSink::default();
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
		ide.out8(&mut ctx, BUSMASTER_IO_BASE, 0);
		ide.out8(&mut ctx, 0x1F2, 1);
		ide.out8(&mut ctx, 0x1F3, 5);
		ide.out8(&mut ctx, 0x1F7, 0xC8);
		ide.out8(&mut ctx, BUSMASTER_IO_BASE, BM_CMD_START | BM_CMD_READ);

		assert_eq!(read_calls.load(std::sync::atomic::Ordering::Relaxed), 1);
		assert_eq!(&ram[0x4000..0x4200], &img[5 * SECTOR..6 * SECTOR]);
		assert_eq!(ide.bm_status[0] & BM_ST_ACTIVE, 0);

		// Non-contiguous PRDs issue separate reads and preserve data.
		read_calls.store(0, std::sync::atomic::Ordering::Relaxed);
		write_prd(&mut ram, prdt, 0, 0x6000, 1024, false);
		write_prd(&mut ram, prdt, 1, 0x5000, 1024, true);
		let mut irq = IrqSink::default();
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
		ide.out8(&mut ctx, BUSMASTER_IO_BASE, 0);
		ide.out8(&mut ctx, 0x1F2, 4);
		ide.out8(&mut ctx, 0x1F3, 1);
		ide.out8(&mut ctx, 0x1F7, 0xC8);
		ide.out8(&mut ctx, BUSMASTER_IO_BASE, BM_CMD_START | BM_CMD_READ);

		assert_eq!(read_calls.load(std::sync::atomic::Ordering::Relaxed), 2);
		assert_eq!(&ram[0x6000..0x6400], &img[SECTOR..3 * SECTOR]);
		assert_eq!(&ram[0x5000..0x5400], &img[3 * SECTOR..5 * SECTOR]);
	}

	#[test]
	fn reg_fast_paths_match_taskfile_and_bmide_semantics() {
		let mut ide = IdeController::default();
		ide.attach_drive(0, Box::new(MemoryBlockDevice::new(vec![0u8; 4 * SECTOR], true)), DriveOptions::default());

		assert!(ide.write_reg_fast(0x1F2, 0x04));
		assert!(ide.write_reg_fast(0x1F3, 0x11));
		assert!(ide.write_reg_fast(0x1F4, 0x22));
		assert!(ide.write_reg_fast(0x1F5, 0x33));
		assert!(ide.write_reg_fast(0x1F6, 0xE0));
		assert_eq!(ide.read_reg_fast(0x1F2), Some(0x04));
		assert_eq!(ide.read_reg_fast(0x1F3), Some(0x11));
		assert_eq!(ide.read_reg_fast(0x1F4), Some(0x22));
		assert_eq!(ide.read_reg_fast(0x1F5), Some(0x33));
		assert_eq!(ide.read_reg_fast(0x1F6), Some(0xE0));
		assert_eq!(ide.read_reg_fast(0x1F7), Some(SR_DRDY | SR_DSC));
		assert_eq!(ide.read_reg_fast(0x3F6), Some(SR_DRDY | SR_DSC));
		// Excluded ports must fall back to full path.
		assert_eq!(ide.read_reg_fast(0x1F0), None);
		assert_eq!(ide.read_reg_fast(0x3F7), None);
		assert!(!ide.write_reg_fast(0x1F0, 0));
		assert!(!ide.write_reg_fast(0x1F7, 0xC8));
		assert!(!ide.write_reg_fast(0x3F6, 0x04));
		// BMIDE start transition on primary channel falls back; stop/status/PRDT stay fast.
		assert!(!ide.write_reg_fast(BUSMASTER_IO_BASE, BM_CMD_START | BM_CMD_READ));
		assert!(ide.write_reg_fast(BUSMASTER_IO_BASE, 0));
		ide.bm_status[0] |= BM_ST_INTR | BM_ST_ERROR;
		assert!(ide.write_reg_fast(BUSMASTER_IO_BASE + 2, BM_ST_INTR | BM_ST_ERROR));
		assert_eq!(ide.read_reg_fast(BUSMASTER_IO_BASE + 2).unwrap() & (BM_ST_INTR | BM_ST_ERROR), 0);
		assert_eq!(ide.read_reg_fast(BUSMASTER_IO_BASE), Some(0));
		// Reading status clears irq_pending while alternate status preserves it.
		ide.irq_pending = true;
		assert_eq!(ide.read_reg_fast(0x3F6), Some(SR_DRDY | SR_DSC));
		assert!(ide.is_irq_pending());
		assert_eq!(ide.read_reg_fast(0x1F7), Some(SR_DRDY | SR_DSC));
		assert!(!ide.is_irq_pending());
	}

	#[test]
	fn unattached_ide_status_returns_floating_bus_ff() {
		let mut ram = vec![0u8; 4096];
		let mut irq = IrqSink::default();
		let mut ide = IdeController::default();
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };

		// No drives attached: both primary status (0x1F7) and alt status (0x3F6) float to 0xFF.
		assert_eq!(ide.in8(&mut ctx, 0x3F6), 0xFF);
		assert_eq!(ide.in8(&mut ctx, 0x1F7), 0xFF);
		assert_eq!(ide.read_reg_fast(0x3F6), Some(0xFF));
		assert_eq!(ide.read_reg_fast(0x1F7), Some(0xFF));

		// With only drive 0 attached, selecting unattached drive 1 also floats to 0xFF.
		ide.attach_drive(0, Box::new(MemoryBlockDevice::new(vec![0u8; 4 * SECTOR], true)), DriveOptions::default());
		ide.out8(&mut ctx, 0x1F6, 0xB0);
		ide.irq_pending = true;
		assert_eq!(ide.in8(&mut ctx, 0x3F6), 0xFF);
		assert!(ide.is_irq_pending());
		assert_eq!(ide.read_reg_fast(0x3F6), Some(0xFF));
		assert!(ide.is_irq_pending());
		assert_eq!(ide.in8(&mut ctx, 0x1F7), 0xFF);
		assert!(!ide.is_irq_pending());
		ide.irq_pending = true;
		assert_eq!(ide.read_reg_fast(0x1F7), Some(0xFF));
		assert!(!ide.is_irq_pending());

		// Selecting attached drive 0 still reports SR_DRDY | SR_DSC.
		ide.out8(&mut ctx, 0x1F6, 0xA0);
		assert_eq!(ide.in8(&mut ctx, 0x1F7), SR_DRDY | SR_DSC);
		assert_eq!(ide.read_reg_fast(0x1F7), Some(SR_DRDY | SR_DSC));
	}
}
