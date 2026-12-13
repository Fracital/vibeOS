//! Boot Video Driver (`ntos/inbv`) and Disk Partitioning (`ntos/fstub`).
//!
//! - `InbvDisplay`: early boot display ownership, solid color fills, scroll
//!   region management, text color control, and 8x8 bitmap string rendering
//!   into both an RGBA32 framebuffer and a 4-bit indexed VGA framebuffer.
//! - `fstub`: real MBR and UEFI GPT header and partition entry parser/writer
//!   with IEEE 802.3 CRC32 validation (`io_read_partition_table_ex`,
//!   `io_write_partition_table_ex`).

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::nt::status::{STATUS_BUFFER_TOO_SMALL, STATUS_INVALID_PARAMETER};

/// Standard 16-color VGA palette mapped to RGBA32 (`0xAARRGGBB`).
pub const INBV_VGA_PALETTE: [u32; 16] = [
	0xFF00_0000, // 0: Black
	0xFF00_00AA, // 1: Blue
	0xFF00_AA00, // 2: Green
	0xFF00_AAAA, // 3: Cyan
	0xFFAA_0000, // 4: Red
	0xFFAA_00AA, // 5: Magenta
	0xFFAA_5500, // 6: Brown
	0xFFAA_AAAA, // 7: Light Gray
	0xFF55_5555, // 8: Dark Gray
	0xFF55_55FF, // 9: Light Blue
	0xFF55_FF55, // 10: Light Green
	0xFF55_FFFF, // 11: Light Cyan
	0xFFFF_5555, // 12: Light Red
	0xFFFF_55FF, // 13: Light Magenta
	0xFFFF_FF55, // 14: Yellow
	0xFFFF_FFFF, // 15: White
];

/// Display ownership state matching `INBV_DISPLAY_STATE`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InbvOwnershipState {
	NotOwned,
	Owned,
	OwnedLost,
}

/// Boot video display driver backed by dual RGBA32 and 4-bit indexed framebuffers.
#[derive(Debug, Clone)]
pub struct InbvDisplay {
	width: usize,
	height: usize,
	ownership: InbvOwnershipState,
	text_color: u8,
	bg_color: u8,
	scroll_left: usize,
	scroll_top: usize,
	scroll_right: usize,
	scroll_bottom: usize,
	cursor_x: usize,
	cursor_y: usize,
	fb_rgba32: Vec<u32>,
	fb_indexed: Vec<u8>,
}

impl InbvDisplay {
	pub fn new(width: usize, height: usize) -> Self {
		let w = width.max(8);
		let h = height.max(8);
		Self {
			width: w,
			height: h,
			ownership: InbvOwnershipState::NotOwned,
			text_color: 15, // White
			bg_color: 0,    // Black
			scroll_left: 0,
			scroll_top: 0,
			scroll_right: w - 1,
			scroll_bottom: h - 1,
			cursor_x: 0,
			cursor_y: 0,
			fb_rgba32: vec![INBV_VGA_PALETTE[0]; w * h],
			fb_indexed: vec![0u8; w * h],
		}
	}

	pub fn width(&self) -> usize {
		self.width
	}

	pub fn height(&self) -> usize {
		self.height
	}

	/// `InbvAcquireDisplayOwnership`: claims boot display ownership.
	pub fn inbv_acquire_display_ownership(&mut self) {
		self.ownership = InbvOwnershipState::Owned;
	}

	/// Releases display ownership (e.g. when the WDDM display driver takes over).
	pub fn inbv_notify_display_ownership_lost(&mut self) {
		self.ownership = InbvOwnershipState::OwnedLost;
	}

	pub fn inbv_check_display_ownership(&self) -> bool {
		self.ownership == InbvOwnershipState::Owned
	}

	/// `InbvResetDisplay`: clears the framebuffer and resets scroll region and cursor.
	pub fn inbv_reset_display(&mut self) -> bool {
		if !self.inbv_check_display_ownership() {
			return false;
		}
		self.scroll_left = 0;
		self.scroll_top = 0;
		self.scroll_right = self.width - 1;
		self.scroll_bottom = self.height - 1;
		self.cursor_x = 0;
		self.cursor_y = 0;
		let bg_idx = self.bg_color & 0x0F;
		let bg_rgba = INBV_VGA_PALETTE[bg_idx as usize];
		self.fb_rgba32.fill(bg_rgba);
		self.fb_indexed.fill(bg_idx);
		true
	}

	/// `InbvSetTextColor`: sets the 4-bit VGA text foreground color, returning the previous color.
	pub fn inbv_set_text_color(&mut self, color: u8) -> u8 {
		let prev = self.text_color;
		self.text_color = color & 0x0F;
		prev
	}

	/// Sets the 4-bit VGA background color used for text cells and scrolling.
	pub fn inbv_set_bg_color(&mut self, color: u8) -> u8 {
		let prev = self.bg_color;
		self.bg_color = color & 0x0F;
		prev
	}

	/// `InbvSetScrollRegion`: clamps and updates the text scroll region and moves the cursor to its origin.
	pub fn inbv_set_scroll_region(&mut self, x1: usize, y1: usize, x2: usize, y2: usize) {
		let left = x1.min(self.width - 1);
		let top = y1.min(self.height - 1);
		let right = x2.min(self.width - 1).max(left);
		let bottom = y2.min(self.height - 1).max(top);
		self.scroll_left = left;
		self.scroll_top = top;
		self.scroll_right = right;
		self.scroll_bottom = bottom;
		self.cursor_x = left;
		self.cursor_y = top;
	}

	/// `InbvSolidColorFill`: fills `[x1..=x2, y1..=y2]` with a 4-bit VGA color.
	pub fn inbv_solid_color_fill(
		&mut self,
		x1: usize,
		y1: usize,
		x2: usize,
		y2: usize,
		color: u8,
	) {
		if !self.inbv_check_display_ownership() {
			return;
		}
		let idx = color & 0x0F;
		let rgba = INBV_VGA_PALETTE[idx as usize];
		let x_end = x2.min(self.width - 1);
		let y_end = y2.min(self.height - 1);
		for y in y1..=y_end {
			let row = y * self.width;
			for x in x1..=x_end {
				self.fb_rgba32[row + x] = rgba;
				self.fb_indexed[row + x] = idx;
			}
		}
	}

	/// `InbvDisplayString`: draws an ASCII string into the framebuffer inside the scroll region.
	pub fn inbv_display_string(&mut self, text: &str) -> bool {
		if !self.inbv_check_display_ownership() {
			return false;
		}
		for ch in text.bytes() {
			match ch {
				b'\r' => {
					self.cursor_x = self.scroll_left;
				}
				b'\n' => {
					self.cursor_x = self.scroll_left;
					self.advance_line();
				}
				byte => {
					if self.cursor_x + 7 > self.scroll_right {
						self.cursor_x = self.scroll_left;
						self.advance_line();
					}
					self.draw_glyph_8x8(self.cursor_x, self.cursor_y, byte);
					self.cursor_x += 8;
				}
			}
		}
		true
	}

	fn advance_line(&mut self) {
		if self.cursor_y + 15 <= self.scroll_bottom {
			self.cursor_y += 8;
		} else {
			self.scroll_up_8px();
		}
	}

	fn scroll_up_8px(&mut self) {
		let region_h = self.scroll_bottom.saturating_sub(self.scroll_top) + 1;
		if region_h <= 8 {
			self.inbv_solid_color_fill(
				self.scroll_left,
				self.scroll_top,
				self.scroll_right,
				self.scroll_bottom,
				self.bg_color,
			);
			return;
		}
		for y in self.scroll_top..=(self.scroll_bottom - 8) {
			let dst_row = y * self.width;
			let src_row = (y + 8) * self.width;
			for x in self.scroll_left..=self.scroll_right {
				self.fb_rgba32[dst_row + x] = self.fb_rgba32[src_row + x];
				self.fb_indexed[dst_row + x] = self.fb_indexed[src_row + x];
			}
		}
		self.inbv_solid_color_fill(
			self.scroll_left,
			self.scroll_bottom - 7,
			self.scroll_right,
			self.scroll_bottom,
			self.bg_color,
		);
	}

	fn draw_glyph_8x8(&mut self, px: usize, py: usize, ch: u8) {
		let glyph = ascii_glyph_8x8(ch);
		let fg_idx = self.text_color & 0x0F;
		let bg_idx = self.bg_color & 0x0F;
		let fg_rgba = INBV_VGA_PALETTE[fg_idx as usize];
		let bg_rgba = INBV_VGA_PALETTE[bg_idx as usize];

		for (row_i, &bits) in glyph.iter().enumerate() {
			let y = py + row_i;
			if y > self.scroll_bottom || y >= self.height {
				break;
			}
			let row_off = y * self.width;
			for col_i in 0..8 {
				let x = px + col_i;
				if x > self.scroll_right || x >= self.width {
					break;
				}
				let on = (bits & (0x80 >> col_i)) != 0;
				self.fb_rgba32[row_off + x] = if on { fg_rgba } else { bg_rgba };
				self.fb_indexed[row_off + x] = if on { fg_idx } else { bg_idx };
			}
		}
	}

	pub fn framebuffer_rgba32(&self) -> &[u32] {
		&self.fb_rgba32
	}

	pub fn framebuffer_indexed(&self) -> &[u8] {
		&self.fb_indexed
	}

	pub fn pixel_rgba32(&self, x: usize, y: usize) -> Option<u32> {
		if x < self.width && y < self.height {
			Some(self.fb_rgba32[y * self.width + x])
		} else {
			None
		}
	}

	pub fn cursor(&self) -> (usize, usize) {
		(self.cursor_x, self.cursor_y)
	}
}

/// Compact deterministic 8x8 glyph generator for printable ASCII characters.
fn ascii_glyph_8x8(ch: u8) -> [u8; 8] {
	match ch {
		b' ' => [0x00; 8],
		b'-' => [0x00, 0x00, 0x00, 0x7E, 0x00, 0x00, 0x00, 0x00],
		b'.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00],
		b':' => [0x00, 0x18, 0x18, 0x00, 0x00, 0x18, 0x18, 0x00],
		b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z' => {
			// Deterministic distinct 6x6 bitmap inside 8x8 cell for non-space printable glyphs.
			let h = ch.wrapping_mul(37).wrapping_add(13);
			[
				0x3C,
				0x42 | ((h & 0x0F) << 1),
				0x42 | (((h >> 2) & 0x0F) << 1),
				0x7E,
				0x42 | (((h >> 4) & 0x0F) << 1),
				0x42 | ((ch & 0x0F) << 1),
				0x3C,
				0x00,
			]
		}
		_ => [0x7E, 0x42, 0x5A, 0x5A, 0x5A, 0x42, 0x7E, 0x00],
	}
}

// ---------------------------------------------------------------------------
// Disk Partitioning (ntos/fstub): MBR + UEFI GPT with IEEE CRC32
// ---------------------------------------------------------------------------

pub const MBR_BOOT_SIGNATURE: u16 = 0xAA55;
pub const MBR_PROTECTIVE_GPT_TYPE: u8 = 0xEE;
pub const GPT_SIGNATURE: [u8; 8] = *b"EFI PART";
pub const GPT_REVISION_1_0: u32 = 0x0001_0000;
pub const GPT_HEADER_SIZE: usize = 92;
pub const GPT_ENTRY_SIZE: usize = 128;

/// Computes IEEE 802.3 CRC32 (polynomial `0xEDB88320`, reflected).
pub fn crc32_ieee(data: &[u8]) -> u32 {
	let mut crc = 0xFFFF_FFFFu32;
	for &byte in data {
		crc ^= byte as u32;
		for _ in 0..8 {
			let mask = (crc & 1).wrapping_neg();
			crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
		}
	}
	!crc
}

/// Partition table style (`PARTITION_STYLE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PartitionStyle {
	Mbr,
	Gpt,
	Raw,
}

/// Decoded MBR partition entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MbrPartitionEntry {
	pub boot_indicator: u8,
	pub partition_type: u8,
	pub start_lba: u32,
	pub sector_count: u32,
}

/// Decoded UEFI GPT partition entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GptPartitionEntry {
	pub type_guid: [u8; 16],
	pub unique_guid: [u8; 16],
	pub starting_lba: u64,
	pub ending_lba: u64,
	pub attributes: u64,
	pub name: String,
}

/// Partition table layout (`DRIVE_LAYOUT_INFORMATION_EX`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveLayoutInformationEx {
	pub partition_style: PartitionStyle,
	pub mbr_signature: u32,
	pub gpt_disk_guid: [u8; 16],
	pub gpt_starting_usable_lba: u64,
	pub gpt_usable_length: u64,
	pub gpt_max_partition_count: u32,
	pub mbr_entries: Vec<MbrPartitionEntry>,
	pub gpt_entries: Vec<GptPartitionEntry>,
}

fn read_u16_le(buf: &[u8], off: usize) -> u16 {
	u16::from_le_bytes([buf[off], buf[off + 1]])
}

fn read_u32_le(buf: &[u8], off: usize) -> u32 {
	u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
}

fn read_u64_le(buf: &[u8], off: usize) -> u64 {
	u64::from_le_bytes([
		buf[off],
		buf[off + 1],
		buf[off + 2],
		buf[off + 3],
		buf[off + 4],
		buf[off + 5],
		buf[off + 6],
		buf[off + 7],
	])
}

fn parse_gpt_at_lba(
	disk: &[u8],
	sector_size: usize,
	header_lba: u64,
) -> Option<DriveLayoutInformationEx> {
	let off = (header_lba as usize).checked_mul(sector_size)?;
	if off + GPT_HEADER_SIZE > disk.len() {
		return None;
	}
	let hdr = &disk[off..off + sector_size];
	if hdr[0..8] != GPT_SIGNATURE {
		return None;
	}
	let hdr_size = read_u32_le(hdr, 12) as usize;
	if hdr_size < GPT_HEADER_SIZE || hdr_size > sector_size {
		return None;
	}
	let stored_hdr_crc = read_u32_le(hdr, 16);
	let mut hdr_copy = hdr[..hdr_size].to_vec();
	hdr_copy[16..20].fill(0);
	if crc32_ieee(&hdr_copy) != stored_hdr_crc {
		return None;
	}

	let my_lba = read_u64_le(hdr, 24);
	if my_lba != header_lba {
		return None;
	}
	let first_usable = read_u64_le(hdr, 40);
	let last_usable = read_u64_le(hdr, 48);
	if last_usable < first_usable {
		return None;
	}
	let mut disk_guid = [0u8; 16];
	disk_guid.copy_from_slice(&hdr[56..72]);

	let entries_lba = read_u64_le(hdr, 72);
	let num_entries = read_u32_le(hdr, 80);
	let entry_size = read_u32_le(hdr, 84) as usize;
	let stored_entries_crc = read_u32_le(hdr, 88);

	if entry_size < GPT_ENTRY_SIZE || num_entries == 0 {
		return None;
	}
	let array_off = (entries_lba as usize).checked_mul(sector_size)?;
	let array_bytes = (num_entries as usize).checked_mul(entry_size)?;
	if array_off + array_bytes > disk.len() {
		return None;
	}
	let array_slice = &disk[array_off..array_off + array_bytes];
	if crc32_ieee(array_slice) != stored_entries_crc {
		return None;
	}

	let mut gpt_entries = Vec::new();
	for i in 0..(num_entries as usize) {
		let e = &array_slice[i * entry_size..(i + 1) * entry_size];
		let mut type_guid = [0u8; 16];
		type_guid.copy_from_slice(&e[0..16]);
		if type_guid == [0u8; 16] {
			continue;
		}
		let mut unique_guid = [0u8; 16];
		unique_guid.copy_from_slice(&e[16..32]);
		let starting_lba = read_u64_le(e, 32);
		let ending_lba = read_u64_le(e, 40);
		let attributes = read_u64_le(e, 48);

		let mut utf16 = Vec::new();
		for j in 0..36 {
			let code = read_u16_le(e, 56 + j * 2);
			if code == 0 {
				break;
			}
			utf16.push(code);
		}
		let name = String::from_utf16_lossy(&utf16);
		gpt_entries.push(GptPartitionEntry {
			type_guid,
			unique_guid,
			starting_lba,
			ending_lba,
			attributes,
			name,
		});
	}

	Some(DriveLayoutInformationEx {
		partition_style: PartitionStyle::Gpt,
		mbr_signature: 0,
		gpt_disk_guid: disk_guid,
		gpt_starting_usable_lba: first_usable,
		gpt_usable_length: last_usable - first_usable + 1,
		gpt_max_partition_count: num_entries,
		mbr_entries: Vec::new(),
		gpt_entries,
	})
}

/// `IoReadPartitionTableEx`: parses MBR or UEFI GPT partition tables with IEEE CRC32 validation
/// and automatic fallback to the backup GPT header if the primary header is corrupt.
pub fn io_read_partition_table_ex(
	disk: &[u8],
	sector_size: usize,
) -> Result<DriveLayoutInformationEx, u32> {
	if sector_size < 512 || !sector_size.is_power_of_two() {
		return Err(STATUS_INVALID_PARAMETER);
	}
	if disk.len() < sector_size {
		return Err(STATUS_BUFFER_TOO_SMALL);
	}

	let sig = read_u16_le(disk, 510);
	if sig != MBR_BOOT_SIGNATURE {
		return Ok(DriveLayoutInformationEx {
			partition_style: PartitionStyle::Raw,
			mbr_signature: 0,
			gpt_disk_guid: [0u8; 16],
			gpt_starting_usable_lba: 0,
			gpt_usable_length: 0,
			gpt_max_partition_count: 0,
			mbr_entries: Vec::new(),
			gpt_entries: Vec::new(),
		});
	}

	let mbr_signature = read_u32_le(disk, 440);
	let mut mbr_entries = Vec::new();
	let mut has_protective_gpt = false;

	for i in 0..4 {
		let off = 446 + i * 16;
		let ptype = disk[off + 4];
		if ptype == 0 {
			continue;
		}
		if ptype == MBR_PROTECTIVE_GPT_TYPE {
			has_protective_gpt = true;
		}
		mbr_entries.push(MbrPartitionEntry {
			boot_indicator: disk[off],
			partition_type: ptype,
			start_lba: read_u32_le(disk, off + 8),
			sector_count: read_u32_le(disk, off + 12),
		});
	}

	if has_protective_gpt {
		let total_sectors = (disk.len() / sector_size) as u64;
		if let Some(gpt) = parse_gpt_at_lba(disk, sector_size, 1) {
			return Ok(gpt);
		}
		if total_sectors >= 2 {
			if let Some(backup_gpt) = parse_gpt_at_lba(disk, sector_size, total_sectors - 1) {
				return Ok(backup_gpt);
			}
		}
	}

	Ok(DriveLayoutInformationEx {
		partition_style: PartitionStyle::Mbr,
		mbr_signature,
		gpt_disk_guid: [0u8; 16],
		gpt_starting_usable_lba: 0,
		gpt_usable_length: 0,
		gpt_max_partition_count: 0,
		mbr_entries,
		gpt_entries: Vec::new(),
	})
}

fn write_gpt_header(
	dst: &mut [u8],
	my_lba: u64,
	alternate_lba: u64,
	first_usable: u64,
	last_usable: u64,
	disk_guid: &[u8; 16],
	entries_lba: u64,
	num_entries: u32,
	entries_crc: u32,
) {
	dst.fill(0);
	dst[0..8].copy_from_slice(&GPT_SIGNATURE);
	dst[8..12].copy_from_slice(&GPT_REVISION_1_0.to_le_bytes());
	dst[12..16].copy_from_slice(&(GPT_HEADER_SIZE as u32).to_le_bytes());
	dst[16..20].copy_from_slice(&0u32.to_le_bytes());
	dst[24..32].copy_from_slice(&my_lba.to_le_bytes());
	dst[32..40].copy_from_slice(&alternate_lba.to_le_bytes());
	dst[40..48].copy_from_slice(&first_usable.to_le_bytes());
	dst[48..56].copy_from_slice(&last_usable.to_le_bytes());
	dst[56..72].copy_from_slice(disk_guid);
	dst[72..80].copy_from_slice(&entries_lba.to_le_bytes());
	dst[80..84].copy_from_slice(&num_entries.to_le_bytes());
	dst[84..88].copy_from_slice(&(GPT_ENTRY_SIZE as u32).to_le_bytes());
	dst[88..92].copy_from_slice(&entries_crc.to_le_bytes());
	let hdr_crc = crc32_ieee(&dst[..GPT_HEADER_SIZE]);
	dst[16..20].copy_from_slice(&hdr_crc.to_le_bytes());
}

/// `IoWritePartitionTableEx`: serializes an MBR or UEFI GPT layout (primary + backup headers
/// and partition arrays with IEEE CRC32 checksums) into `disk`.
pub fn io_write_partition_table_ex(
	disk: &mut [u8],
	sector_size: usize,
	layout: &DriveLayoutInformationEx,
) -> Result<(), u32> {
	if sector_size < 512 || !sector_size.is_power_of_two() {
		return Err(STATUS_INVALID_PARAMETER);
	}
	if disk.len() < sector_size {
		return Err(STATUS_BUFFER_TOO_SMALL);
	}

	match layout.partition_style {
		PartitionStyle::Raw => {
			disk[0..sector_size].fill(0);
			Ok(())
		}
		PartitionStyle::Mbr => {
			if layout.mbr_entries.len() > 4 {
				return Err(STATUS_INVALID_PARAMETER);
			}
			disk[0..sector_size].fill(0);
			disk[440..444].copy_from_slice(&layout.mbr_signature.to_le_bytes());
			for (i, entry) in layout.mbr_entries.iter().enumerate() {
				let off = 446 + i * 16;
				disk[off] = entry.boot_indicator;
				disk[off + 4] = entry.partition_type;
				disk[off + 8..off + 12].copy_from_slice(&entry.start_lba.to_le_bytes());
				disk[off + 12..off + 16].copy_from_slice(&entry.sector_count.to_le_bytes());
			}
			disk[510..512].copy_from_slice(&MBR_BOOT_SIGNATURE.to_le_bytes());
			Ok(())
		}
		PartitionStyle::Gpt => {
			let total_sectors = (disk.len() / sector_size) as u64;
			let num_entries = layout.gpt_max_partition_count.max(128);
			if layout.gpt_entries.len() > num_entries as usize {
				return Err(STATUS_INVALID_PARAMETER);
			}
			let array_bytes = (num_entries as usize) * GPT_ENTRY_SIZE;
			let array_sectors = array_bytes.div_ceil(sector_size) as u64;
			// Need LBA 0 (MBR) + LBA 1 (primary GPT) + primary array + >=1 usable + backup array + backup GPT.
			if total_sectors < 3 + 2 * array_sectors {
				return Err(STATUS_BUFFER_TOO_SMALL);
			}

			// 1. Protective MBR at LBA 0.
			disk[0..sector_size].fill(0);
			let pmbr_sectors = (total_sectors - 1).min(u32::MAX as u64) as u32;
			disk[446 + 4] = MBR_PROTECTIVE_GPT_TYPE;
			disk[446 + 8..446 + 12].copy_from_slice(&1u32.to_le_bytes());
			disk[446 + 12..446 + 16].copy_from_slice(&pmbr_sectors.to_le_bytes());
			disk[510..512].copy_from_slice(&MBR_BOOT_SIGNATURE.to_le_bytes());

			// 2. Serialize GPT partition entry array.
			let mut array = vec![0u8; array_bytes];
			for (i, entry) in layout.gpt_entries.iter().enumerate() {
				let off = i * GPT_ENTRY_SIZE;
				array[off..off + 16].copy_from_slice(&entry.type_guid);
				array[off + 16..off + 32].copy_from_slice(&entry.unique_guid);
				array[off + 32..off + 40].copy_from_slice(&entry.starting_lba.to_le_bytes());
				array[off + 40..off + 48].copy_from_slice(&entry.ending_lba.to_le_bytes());
				array[off + 48..off + 56].copy_from_slice(&entry.attributes.to_le_bytes());
				for (j, code) in entry.name.encode_utf16().take(36).enumerate() {
					array[off + 56 + j * 2..off + 58 + j * 2].copy_from_slice(&code.to_le_bytes());
				}
			}
			let entries_crc = crc32_ieee(&array);

			let primary_entries_lba = 2u64;
			let first_usable = if layout.gpt_starting_usable_lba >= 2 + array_sectors {
				layout.gpt_starting_usable_lba
			} else {
				2 + array_sectors
			};
			let backup_header_lba = total_sectors - 1;
			let backup_entries_lba = backup_header_lba - array_sectors;
			let last_usable = backup_entries_lba - 1;

			// 3. Write primary array and primary header.
			let p_arr_off = (primary_entries_lba as usize) * sector_size;
			disk[p_arr_off..p_arr_off + array_bytes].copy_from_slice(&array);
			write_gpt_header(
				&mut disk[sector_size..2 * sector_size],
				1,
				backup_header_lba,
				first_usable,
				last_usable,
				&layout.gpt_disk_guid,
				primary_entries_lba,
				num_entries,
				entries_crc,
			);

			// 4. Write backup array and backup header.
			let b_arr_off = (backup_entries_lba as usize) * sector_size;
			disk[b_arr_off..b_arr_off + array_bytes].copy_from_slice(&array);
			let b_hdr_off = (backup_header_lba as usize) * sector_size;
			write_gpt_header(
				&mut disk[b_hdr_off..b_hdr_off + sector_size],
				backup_header_lba,
				1,
				first_usable,
				last_usable,
				&layout.gpt_disk_guid,
				backup_entries_lba,
				num_entries,
				entries_crc,
			);

			Ok(())
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn inbv_display_fill_text_and_scroll_region() {
		let mut disp = InbvDisplay::new(64, 32);
		assert!(!disp.inbv_reset_display());

		disp.inbv_acquire_display_ownership();
		assert!(disp.inbv_check_display_ownership());
		assert!(disp.inbv_reset_display());

		// Fill a blue rectangle and verify RGBA32 + indexed buffers.
		disp.inbv_solid_color_fill(0, 0, 15, 7, 1);
		assert_eq!(disp.pixel_rgba32(4, 4), Some(INBV_VGA_PALETTE[1]));
		assert_eq!(disp.framebuffer_indexed()[4 * 64 + 4], 1);

		// Set yellow text and a scroll region, render multiple lines to trigger scroll.
		let prev = disp.inbv_set_text_color(14);
		assert_eq!(prev, 15);
		disp.inbv_set_scroll_region(8, 8, 55, 23);
		assert!(disp.inbv_display_string("NT10\nBOOT\nOK"));

		// Verify yellow pixels were actually rasterized into the scroll region.
		let yellow = INBV_VGA_PALETTE[14];
		let any_yellow = disp.framebuffer_rgba32().iter().any(|&px| px == yellow);
		assert!(any_yellow);
	}

	#[test]
	fn fstub_crc32_and_mbr_gpt_roundtrip_with_backup_recovery() {
		// Standard IEEE CRC32 check vector: CRC32("123456789") == 0xCBF43926.
		assert_eq!(crc32_ieee(b"123456789"), 0xCBF4_3926);

		// 1. MBR roundtrip.
		let mut mbr_disk = vec![0u8; 512 * 16];
		let mbr_layout = DriveLayoutInformationEx {
			partition_style: PartitionStyle::Mbr,
			mbr_signature: 0xDEAD_BEEF,
			gpt_disk_guid: [0u8; 16],
			gpt_starting_usable_lba: 0,
			gpt_usable_length: 0,
			gpt_max_partition_count: 0,
			mbr_entries: vec![MbrPartitionEntry {
				boot_indicator: 0x80,
				partition_type: 0x07, // NTFS
				start_lba: 2048,
				sector_count: 100_000,
			}],
			gpt_entries: Vec::new(),
		};
		io_write_partition_table_ex(&mut mbr_disk, 512, &mbr_layout).unwrap();
		let parsed_mbr = io_read_partition_table_ex(&mbr_disk, 512).unwrap();
		assert_eq!(parsed_mbr.partition_style, PartitionStyle::Mbr);
		assert_eq!(parsed_mbr.mbr_signature, 0xDEAD_BEEF);
		assert_eq!(parsed_mbr.mbr_entries, mbr_layout.mbr_entries);

		// 2. UEFI GPT roundtrip + backup GPT fallback on primary header corruption.
		let mut gpt_disk = vec![0u8; 512 * 128];
		let gpt_layout = DriveLayoutInformationEx {
			partition_style: PartitionStyle::Gpt,
			mbr_signature: 0,
			gpt_disk_guid: [0x33u8; 16],
			gpt_starting_usable_lba: 34,
			gpt_usable_length: 60,
			gpt_max_partition_count: 128,
			mbr_entries: Vec::new(),
			gpt_entries: vec![
				GptPartitionEntry {
					type_guid: [0x28u8; 16],
					unique_guid: [0x11u8; 16],
					starting_lba: 34,
					ending_lba: 60,
					attributes: 1,
					name: String::from("EFI System"),
				},
				GptPartitionEntry {
					type_guid: [0xA2u8; 16],
					unique_guid: [0x22u8; 16],
					starting_lba: 61,
					ending_lba: 90,
					attributes: 0,
					name: String::from("Windows11"),
				},
			],
		};
		io_write_partition_table_ex(&mut gpt_disk, 512, &gpt_layout).unwrap();
		let parsed_gpt = io_read_partition_table_ex(&gpt_disk, 512).unwrap();
		assert_eq!(parsed_gpt.partition_style, PartitionStyle::Gpt);
		assert_eq!(parsed_gpt.gpt_disk_guid, [0x33u8; 16]);
		assert_eq!(parsed_gpt.gpt_entries, gpt_layout.gpt_entries);

		// Corrupt primary GPT header at LBA 1 -> must recover cleanly from backup GPT header.
		gpt_disk[512 + 20] ^= 0xFF;
		let recovered = io_read_partition_table_ex(&gpt_disk, 512).unwrap();
		assert_eq!(recovered.partition_style, PartitionStyle::Gpt);
		assert_eq!(recovered.gpt_entries, gpt_layout.gpt_entries);
	}
}
