//! NT FastFAT (`fastfat.sys`) and CD-ROM File System (`cdfs.sys`) drivers.
//!
//! Pure `#![no_std]` + `alloc` implementation of:
//! - `FastFatDriver`: 8.3 short-name generation with numeric collision tails,
//!   VFAT Long File Name (LFN) UTF-16LE directory entry encoder/decoder with
//!   checksum validation, and FAT12/FAT16/FAT32 cluster chain traversal.
//! - `CdfsDriver`: ISO 9660 Primary Volume Descriptor (PVD) and Joliet
//!   Supplementary Volume Descriptor (SVD, UCS-2BE) parser, Type-L path table
//!   reader, and directory record / file lookup.

use alloc::collections::BTreeSet;
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use super::{DirEntry, FileAttributes, FsError};

pub const FAT_ATTR_READ_ONLY: u8 = 0x01;
pub const FAT_ATTR_HIDDEN: u8 = 0x02;
pub const FAT_ATTR_SYSTEM: u8 = 0x04;
pub const FAT_ATTR_VOLUME_ID: u8 = 0x08;
pub const FAT_ATTR_DIRECTORY: u8 = 0x10;
pub const FAT_ATTR_ARCHIVE: u8 = 0x20;
pub const FAT_ATTR_LONG_NAME: u8 = 0x0F;
pub const FAT_ATTR_LONG_NAME_MASK: u8 = 0x3F;

pub const LFN_LAST_LONG_ENTRY: u8 = 0x40;
pub const LFN_CHARS_PER_ENTRY: usize = 13;

/// FAT variant determining entry bit width and end-of-chain thresholds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FatType {
	Fat12,
	Fat16,
	Fat32,
}

impl FatType {
	pub fn is_eoc(self, value: u32) -> bool {
		match self {
			Self::Fat12 => value >= 0x0FF8,
			Self::Fat16 => value >= 0xFFF8,
			Self::Fat32 => (value & 0x0FFF_FFFF) >= 0x0FFF_FFF8,
		}
	}

	pub fn is_bad(self, value: u32) -> bool {
		match self {
			Self::Fat12 => value == 0x0FF7,
			Self::Fat16 => value == 0xFFF7,
			Self::Fat32 => (value & 0x0FFF_FFFF) == 0x0FFF_FFF7,
		}
	}

	pub fn eoc_marker(self) -> u32 {
		match self {
			Self::Fat12 => 0x0FFF,
			Self::Fat16 => 0xFFFF,
			Self::Fat32 => 0x0FFF_FFFF,
		}
	}
}

/// Computes the Microsoft VFAT 8.3 short-name checksum for LFN validation.
pub fn lfn_checksum(short_name: &[u8; 11]) -> u8 {
	let mut sum: u8 = 0;
	for &b in short_name {
		sum = sum.rotate_right(1).wrapping_add(b);
	}
	sum
}

fn is_valid_83_char(b: u8) -> bool {
	b.is_ascii_uppercase()
		|| b.is_ascii_digit()
		|| matches!(
			b,
			b'$' | b'%' | b'\'' | b'-' | b'_' | b'@' | b'~' | b'`' | b'!' | b'(' | b')'
				| b'{' | b'}' | b'^' | b'#' | b'&'
		)
}

/// Formats an 11-byte FAT directory short name (space-padded 8+3) into `"NAME.EXT"`.
pub fn format_short_name(raw: &[u8; 11]) -> String {
	let base = core::str::from_utf8(&raw[0..8]).unwrap_or("").trim_end();
	let ext = core::str::from_utf8(&raw[8..11]).unwrap_or("").trim_end();
	if ext.is_empty() {
		String::from(base)
	} else {
		format!("{}.{}", base, ext)
	}
}

/// Generates a unique 11-byte 8.3 short name for `long_name`, avoiding
/// collisions against `existing_short_names` by appending numeric tails (`~1`, `~2`, ...).
pub fn generate_short_name(
	long_name: &str,
	existing_short_names: &[[u8; 11]],
) -> Result<[u8; 11], FsError> {
	let trimmed = long_name.trim_matches(|c| c == ' ' || c == '.');
	if trimmed.is_empty() {
		return Err(FsError::InvalidName);
	}

	let (raw_base, raw_ext) = match trimmed.rfind('.') {
		Some(dot) => (&trimmed[..dot], &trimmed[dot + 1..]),
		None => (trimmed, ""),
	};

	let mut lossy = false;
	let mut base_clean = Vec::new();
	for ch in raw_base.chars() {
		if ch == ' ' || ch == '.' {
			lossy = true;
			continue;
		}
		if ch.is_ascii() {
			let up = (ch as u8).to_ascii_uppercase();
			if is_valid_83_char(up) {
				base_clean.push(up);
			} else {
				base_clean.push(b'_');
				lossy = true;
			}
		} else {
			base_clean.push(b'_');
			lossy = true;
		}
	}
	if base_clean.is_empty() {
		base_clean.push(b'_');
		lossy = true;
	}

	let mut ext_clean = Vec::new();
	for ch in raw_ext.chars() {
		if ch == ' ' || ch == '.' {
			lossy = true;
			continue;
		}
		if ch.is_ascii() {
			let up = (ch as u8).to_ascii_uppercase();
			if is_valid_83_char(up) {
				ext_clean.push(up);
			} else {
				ext_clean.push(b'_');
				lossy = true;
			}
		} else {
			ext_clean.push(b'_');
			lossy = true;
		}
	}

	if base_clean.len() > 8 || ext_clean.len() > 3 {
		lossy = true;
	}

	let mut ext_arr = [b' '; 3];
	for (i, &b) in ext_clean.iter().take(3).enumerate() {
		ext_arr[i] = b;
	}

	if !lossy {
		let mut candidate = [b' '; 11];
		for (i, &b) in base_clean.iter().take(8).enumerate() {
			candidate[i] = b;
		}
		candidate[8..11].copy_from_slice(&ext_arr);
		if !existing_short_names.contains(&candidate) {
			return Ok(candidate);
		}
	}

	for n in 1u32..=999_999 {
		let tail = format!("~{}", n);
		let tail_bytes = tail.as_bytes();
		let max_prefix = 8usize.saturating_sub(tail_bytes.len());
		let prefix_len = base_clean.len().min(max_prefix);
		let mut candidate = [b' '; 11];
		candidate[..prefix_len].copy_from_slice(&base_clean[..prefix_len]);
		candidate[prefix_len..prefix_len + tail_bytes.len()].copy_from_slice(tail_bytes);
		candidate[8..11].copy_from_slice(&ext_arr);
		if !existing_short_names.contains(&candidate) {
			return Ok(candidate);
		}
	}

	Err(FsError::AlreadyExists)
}

/// Encodes a long filename into VFAT 32-byte LFN directory entries (UTF-16LE),
/// returned in on-disk order (highest sequence number with `0x40` first, down to `1`).
pub fn encode_lfn_entries(
	long_name: &str,
	short_name: &[u8; 11],
) -> Result<Vec<[u8; 32]>, FsError> {
	let units: Vec<u16> = long_name.encode_utf16().collect();
	if units.is_empty() || units.len() > 255 {
		return Err(FsError::InvalidName);
	}
	let checksum = lfn_checksum(short_name);
	let num_entries = units.len().div_ceil(LFN_CHARS_PER_ENTRY);
	let mut entries = Vec::with_capacity(num_entries);

	for seq in (1..=num_entries).rev() {
		let mut raw = [0u8; 32];
		let mut ord = seq as u8;
		if seq == num_entries {
			ord |= LFN_LAST_LONG_ENTRY;
		}
		raw[0] = ord;
		raw[11] = FAT_ATTR_LONG_NAME;
		raw[12] = 0;
		raw[13] = checksum;
		raw[26] = 0;
		raw[27] = 0;

		let base_idx = (seq - 1) * LFN_CHARS_PER_ENTRY;
		let mut slot_units = [0xFFFFu16; LFN_CHARS_PER_ENTRY];
		for i in 0..LFN_CHARS_PER_ENTRY {
			let pos = base_idx + i;
			if pos < units.len() {
				slot_units[i] = units[pos];
			} else if pos == units.len() {
				slot_units[i] = 0x0000;
			}
		}

		// Write 5 chars at 1..11, 6 chars at 14..26, 2 chars at 28..32.
		for i in 0..5 {
			let b = slot_units[i].to_le_bytes();
			raw[1 + i * 2] = b[0];
			raw[2 + i * 2] = b[1];
		}
		for i in 0..6 {
			let b = slot_units[5 + i].to_le_bytes();
			raw[14 + i * 2] = b[0];
			raw[15 + i * 2] = b[1];
		}
		for i in 0..2 {
			let b = slot_units[11 + i].to_le_bytes();
			raw[28 + i * 2] = b[0];
			raw[29 + i * 2] = b[1];
		}

		entries.push(raw);
	}
	Ok(entries)
}

/// Encodes a standard 32-byte FAT 8.3 directory entry.
pub fn encode_short_entry(
	short_name: &[u8; 11],
	attrs: u8,
	first_cluster: u32,
	file_size: u32,
) -> [u8; 32] {
	let mut raw = [0u8; 32];
	raw[0..11].copy_from_slice(short_name);
	raw[11] = attrs;
	let clus_hi = ((first_cluster >> 16) as u16).to_le_bytes();
	let clus_lo = ((first_cluster & 0xFFFF) as u16).to_le_bytes();
	raw[20..22].copy_from_slice(&clus_hi);
	raw[26..28].copy_from_slice(&clus_lo);
	raw[28..32].copy_from_slice(&file_size.to_le_bytes());
	raw
}

fn extract_lfn_units(entry: &[u8; 32]) -> [u16; LFN_CHARS_PER_ENTRY] {
	let mut units = [0u16; LFN_CHARS_PER_ENTRY];
	for i in 0..5 {
		units[i] = u16::from_le_bytes([entry[1 + i * 2], entry[2 + i * 2]]);
	}
	for i in 0..6 {
		units[5 + i] = u16::from_le_bytes([entry[14 + i * 2], entry[15 + i * 2]]);
	}
	for i in 0..2 {
		units[11 + i] = u16::from_le_bytes([entry[28 + i * 2], entry[29 + i * 2]]);
	}
	units
}

/// Strictly decodes a VFAT LFN entry sequence and validates both sequence
/// numbering and the `lfn_checksum(short_name)` on every entry.
pub fn decode_lfn_sequence(
	lfn_entries: &[[u8; 32]],
	short_name: &[u8; 11],
) -> Result<String, FsError> {
	if lfn_entries.is_empty() {
		return Err(FsError::CorruptData);
	}
	let expected_checksum = lfn_checksum(short_name);
	let total = lfn_entries.len();
	let mut ordered_units: Vec<u16> = Vec::with_capacity(total * LFN_CHARS_PER_ENTRY);

	// On-disk entries arrive in reverse order: `(total | 0x40), total-1, ..., 1`.
	for (idx, raw) in lfn_entries.iter().enumerate() {
		if (raw[11] & FAT_ATTR_LONG_NAME_MASK) != FAT_ATTR_LONG_NAME {
			return Err(FsError::CorruptData);
		}
		if raw[13] != expected_checksum {
			return Err(FsError::CorruptData);
		}
		let expected_seq = (total - idx) as u8;
		let expected_ord = if idx == 0 {
			expected_seq | LFN_LAST_LONG_ENTRY
		} else {
			expected_seq
		};
		if raw[0] != expected_ord {
			return Err(FsError::CorruptData);
		}
	}

	for raw in lfn_entries.iter().rev() {
		let chunk = extract_lfn_units(raw);
		for unit in chunk {
			if unit == 0x0000 {
				break;
			}
			if unit != 0xFFFF {
				ordered_units.push(unit);
			}
		}
	}

	String::from_utf16(&ordered_units).map_err(|_| FsError::CorruptData)
}

/// Decodes a raw FAT directory buffer (sequence of 32-byte entries) into `DirEntry`
/// records, validating VFAT LFN checksums and falling back to 8.3 short names when
/// no valid LFN precedes a short entry.
pub fn decode_directory_entries(raw_dir: &[u8]) -> Result<Vec<DirEntry>, FsError> {
	let mut out = Vec::new();
	let mut pending_lfn: Vec<[u8; 32]> = Vec::new();

	for chunk in raw_dir.chunks_exact(32) {
		let entry: [u8; 32] = chunk.try_into().map_err(|_| FsError::CorruptData)?;
		let first = entry[0];
		if first == 0x00 {
			break;
		}
		if first == 0xE5 {
			pending_lfn.clear();
			continue;
		}
		let attr = entry[11];
		if (attr & FAT_ATTR_LONG_NAME_MASK) == FAT_ATTR_LONG_NAME {
			if (first & LFN_LAST_LONG_ENTRY) != 0 {
				pending_lfn.clear();
			}
			pending_lfn.push(entry);
			continue;
		}
		if (attr & FAT_ATTR_VOLUME_ID) != 0 {
			pending_lfn.clear();
			continue;
		}

		let short_raw: [u8; 11] = entry[0..11].try_into().map_err(|_| FsError::CorruptData)?;
		let short_str = format_short_name(&short_raw);
		let long_name = if !pending_lfn.is_empty() {
			let decoded = decode_lfn_sequence(&pending_lfn, &short_raw).ok();
			pending_lfn.clear();
			decoded
		} else {
			None
		};

		let clus_hi = u16::from_le_bytes([entry[20], entry[21]]) as u32;
		let clus_lo = u16::from_le_bytes([entry[26], entry[27]]) as u32;
		let first_cluster = (clus_hi << 16) | clus_lo;
		let file_size = u32::from_le_bytes([entry[28], entry[29], entry[30], entry[31]]) as u64;

		let mut file_attrs = FileAttributes::default();
		if (attr & FAT_ATTR_READ_ONLY) != 0 {
			file_attrs.insert(FileAttributes::READONLY);
		}
		if (attr & FAT_ATTR_HIDDEN) != 0 {
			file_attrs.insert(FileAttributes::HIDDEN);
		}
		if (attr & FAT_ATTR_SYSTEM) != 0 {
			file_attrs.insert(FileAttributes::SYSTEM);
		}
		if (attr & FAT_ATTR_DIRECTORY) != 0 {
			file_attrs.insert(FileAttributes::DIRECTORY);
		}
		if (attr & FAT_ATTR_ARCHIVE) != 0 {
			file_attrs.insert(FileAttributes::ARCHIVE);
		}

		let (name, short_name) = match long_name {
			Some(lfn) => (lfn, Some(short_str)),
			None => (short_str, None),
		};

		out.push(DirEntry {
			name,
			short_name,
			attributes: file_attrs,
			size: file_size,
			file_id: first_cluster as u64,
			creation_time: 0,
			modified_time: 0,
		});
	}
	Ok(out)
}

/// FAT12 / FAT16 / FAT32 File Allocation Table wrapper (`fastfat.sys`).
#[derive(Debug, Clone)]
pub struct FastFatDriver {
	pub fat_type: FatType,
	pub bytes_per_sector: usize,
	pub sectors_per_cluster: usize,
	fat_table: Vec<u8>,
}

impl FastFatDriver {
	pub fn new(
		fat_type: FatType,
		bytes_per_sector: usize,
		sectors_per_cluster: usize,
		fat_table: Vec<u8>,
	) -> Self {
		Self {
			fat_type,
			bytes_per_sector,
			sectors_per_cluster,
			fat_table,
		}
	}

	/// Reads the FAT entry for `cluster`.
	pub fn read_fat_entry(&self, cluster: u32) -> Result<u32, FsError> {
		match self.fat_type {
			FatType::Fat12 => {
				let off = (cluster as usize) + (cluster as usize) / 2;
				let bytes = self.fat_table.get(off..off + 2).ok_or(FsError::CorruptData)?;
				let word = u16::from_le_bytes([bytes[0], bytes[1]]) as u32;
				if cluster % 2 == 0 {
					Ok(word & 0x0FFF)
				} else {
					Ok((word >> 4) & 0x0FFF)
				}
			}
			FatType::Fat16 => {
				let off = (cluster as usize) * 2;
				let bytes = self.fat_table.get(off..off + 2).ok_or(FsError::CorruptData)?;
				Ok(u16::from_le_bytes([bytes[0], bytes[1]]) as u32)
			}
			FatType::Fat32 => {
				let off = (cluster as usize) * 4;
				let bytes = self.fat_table.get(off..off + 4).ok_or(FsError::CorruptData)?;
				Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) & 0x0FFF_FFFF)
			}
		}
	}

	/// Writes a FAT entry for `cluster`.
	pub fn write_fat_entry(&mut self, cluster: u32, value: u32) -> Result<(), FsError> {
		match self.fat_type {
			FatType::Fat12 => {
				let off = (cluster as usize) + (cluster as usize) / 2;
				if off + 2 > self.fat_table.len() {
					return Err(FsError::InvalidParameter);
				}
				let mut word = u16::from_le_bytes([self.fat_table[off], self.fat_table[off + 1]]);
				let v = (value & 0x0FFF) as u16;
				if cluster % 2 == 0 {
					word = (word & 0xF000) | v;
				} else {
					word = (word & 0x000F) | (v << 4);
				}
				let b = word.to_le_bytes();
				self.fat_table[off] = b[0];
				self.fat_table[off + 1] = b[1];
				Ok(())
			}
			FatType::Fat16 => {
				let off = (cluster as usize) * 2;
				if off + 2 > self.fat_table.len() {
					return Err(FsError::InvalidParameter);
				}
				self.fat_table[off..off + 2].copy_from_slice(&(value as u16).to_le_bytes());
				Ok(())
			}
			FatType::Fat32 => {
				let off = (cluster as usize) * 4;
				if off + 4 > self.fat_table.len() {
					return Err(FsError::InvalidParameter);
				}
				let old = u32::from_le_bytes([
					self.fat_table[off],
					self.fat_table[off + 1],
					self.fat_table[off + 2],
					self.fat_table[off + 3],
				]);
				// Preserve top 4 reserved bits per FAT32 spec.
				let merged = (old & 0xF000_0000) | (value & 0x0FFF_FFFF);
				self.fat_table[off..off + 4].copy_from_slice(&merged.to_le_bytes());
				Ok(())
			}
		}
	}

	/// Traverses a FAT12/16/32 cluster chain starting at `start_cluster`,
	/// stopping at EOC and rejecting free clusters, bad clusters, or cycles.
	pub fn follow_cluster_chain(
		&self,
		start_cluster: u32,
		max_clusters: usize,
	) -> Result<Vec<u32>, FsError> {
		if start_cluster < 2 || max_clusters == 0 {
			return Err(FsError::InvalidParameter);
		}
		let mut chain = Vec::new();
		let mut visited = BTreeSet::new();
		let mut current = start_cluster;

		loop {
			if chain.len() >= max_clusters || !visited.insert(current) {
				return Err(FsError::CorruptData);
			}
			chain.push(current);
			let next = self.read_fat_entry(current)?;
			if self.fat_type.is_eoc(next) {
				break;
			}
			if next < 2 || self.fat_type.is_bad(next) {
				return Err(FsError::CorruptData);
			}
			current = next;
		}
		Ok(chain)
	}

	pub fn decode_directory(&self, raw_dir: &[u8]) -> Result<Vec<DirEntry>, FsError> {
		decode_directory_entries(raw_dir)
	}
}

// ============================================================================
// CDFS (cdfs.sys): ISO 9660 Primary Volume Descriptor + Joliet SVD (UCS-2BE)
// ============================================================================

pub const ISO_SECTOR_SIZE: usize = 2048;
pub const ISO_VD_START_SECTOR: usize = 16;
pub const ISO_STANDARD_ID: [u8; 5] = *b"CD001";

pub const ISO_VD_PRIMARY: u8 = 1;
pub const ISO_VD_SUPPLEMENTARY: u8 = 2;
pub const ISO_VD_TERMINATOR: u8 = 255;

pub const ISO_FLAG_HIDDEN: u8 = 0x01;
pub const ISO_FLAG_DIRECTORY: u8 = 0x02;

/// Parsed ISO 9660 directory record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IsoDirRecord {
	pub name: String,
	pub extent_lba: u32,
	pub data_length: u32,
	pub flags: u8,
}

impl IsoDirRecord {
	pub fn is_directory(&self) -> bool {
		(self.flags & ISO_FLAG_DIRECTORY) != 0
	}
}

/// Parsed ISO 9660 Primary or Joliet Supplementary Volume Descriptor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IsoVolumeDescriptor {
	pub vd_type: u8,
	pub is_joliet: bool,
	pub joliet_level: u8,
	pub volume_id: String,
	pub volume_space_size: u32,
	pub logical_block_size: u16,
	pub path_table_size: u32,
	pub path_table_lba: u32,
	pub root_record: IsoDirRecord,
}

/// Parsed Type-L (little-endian) ISO 9660 path table entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PathTableEntry {
	pub dir_number: u16,
	pub parent_dir_number: u16,
	pub extent_lba: u32,
	pub name: String,
}

fn decode_ucs2_be(bytes: &[u8]) -> Result<String, FsError> {
	if bytes.len() % 2 != 0 {
		return Err(FsError::CorruptData);
	}
	let mut units = Vec::with_capacity(bytes.len() / 2);
	for pair in bytes.chunks_exact(2) {
		let u = u16::from_be_bytes([pair[0], pair[1]]);
		if u == 0 {
			break;
		}
		units.push(u);
	}
	String::from_utf16(&units).map_err(|_| FsError::CorruptData)
}

fn strip_iso_version(name: &str, is_dir: bool) -> String {
	let without_ver = match name.rfind(';') {
		Some(semi) => &name[..semi],
		None => name,
	};
	let cleaned = if !is_dir {
		without_ver.strip_suffix('.').unwrap_or(without_ver)
	} else {
		without_ver
	};
	String::from(cleaned)
}

fn parse_single_dir_record(bytes: &[u8], joliet: bool) -> Result<(IsoDirRecord, usize), FsError> {
	if bytes.is_empty() {
		return Err(FsError::CorruptData);
	}
	let rec_len = bytes[0] as usize;
	if rec_len < 34 || rec_len > bytes.len() {
		return Err(FsError::CorruptData);
	}
	let extent_lba = u32::from_le_bytes([bytes[2], bytes[3], bytes[4], bytes[5]]);
	let data_length = u32::from_le_bytes([bytes[10], bytes[11], bytes[12], bytes[13]]);
	let flags = bytes[25];
	let id_len = bytes[32] as usize;
	if 33 + id_len > rec_len {
		return Err(FsError::CorruptData);
	}
	let id_bytes = &bytes[33..33 + id_len];
	let is_dir = (flags & ISO_FLAG_DIRECTORY) != 0;
	let name = if id_bytes == [0x00] {
		String::from(".")
	} else if id_bytes == [0x01] {
		String::from("..")
	} else if joliet {
		let decoded = decode_ucs2_be(id_bytes)?;
		strip_iso_version(&decoded, is_dir)
	} else {
		let ascii = core::str::from_utf8(id_bytes).map_err(|_| FsError::CorruptData)?;
		strip_iso_version(ascii, is_dir)
	};

	Ok((
		IsoDirRecord {
			name,
			extent_lba,
			data_length,
			flags,
		},
		rec_len,
	))
}

fn detect_joliet_level(escape_seq: &[u8]) -> u8 {
	if escape_seq.len() < 3 {
		return 0;
	}
	match &escape_seq[0..3] {
		b"%/@" => 1,
		b"%/C" => 2,
		b"%/E" => 3,
		_ => 0,
	}
}

fn parse_volume_descriptor(sector: &[u8]) -> Result<IsoVolumeDescriptor, FsError> {
	if sector.len() < ISO_SECTOR_SIZE {
		return Err(FsError::CorruptData);
	}
	if sector[1..6] != ISO_STANDARD_ID || sector[6] != 1 {
		return Err(FsError::CorruptData);
	}
	let vd_type = sector[0];
	let joliet_level = if vd_type == ISO_VD_SUPPLEMENTARY {
		detect_joliet_level(&sector[88..120])
	} else {
		0
	};
	let is_joliet = joliet_level > 0;

	let volume_id = if is_joliet {
		String::from(decode_ucs2_be(&sector[40..72])?.trim_end())
	} else {
		let s = core::str::from_utf8(&sector[40..72]).map_err(|_| FsError::CorruptData)?;
		String::from(s.trim_end())
	};

	let volume_space_size = u32::from_le_bytes([sector[80], sector[81], sector[82], sector[83]]);
	let logical_block_size = u16::from_le_bytes([sector[128], sector[129]]);
	let path_table_size = u32::from_le_bytes([sector[132], sector[133], sector[134], sector[135]]);
	let path_table_lba = u32::from_le_bytes([sector[140], sector[141], sector[142], sector[143]]);
	let (root_record, _) = parse_single_dir_record(&sector[156..190], is_joliet)?;

	Ok(IsoVolumeDescriptor {
		vd_type,
		is_joliet,
		joliet_level,
		volume_id,
		volume_space_size,
		logical_block_size,
		path_table_size,
		path_table_lba,
		root_record,
	})
}

/// Parses ISO 9660 directory records from a contiguous directory extent.
pub fn parse_iso_directory_records(
	extent: &[u8],
	sector_size: usize,
	joliet: bool,
) -> Result<Vec<IsoDirRecord>, FsError> {
	let mut records = Vec::new();
	let mut pos = 0usize;
	while pos < extent.len() {
		let rec_len = extent[pos] as usize;
		if rec_len == 0 {
			// Zero-length padding reaches the next logical sector boundary.
			let next_sector = ((pos / sector_size) + 1) * sector_size;
			if next_sector >= extent.len() {
				break;
			}
			pos = next_sector;
			continue;
		}
		let (rec, consumed) = parse_single_dir_record(&extent[pos..], joliet)?;
		records.push(rec);
		pos += consumed;
	}
	Ok(records)
}

/// Parses a Type-L (little-endian) ISO 9660 path table.
pub fn parse_path_table(raw: &[u8], joliet: bool) -> Result<Vec<PathTableEntry>, FsError> {
	let mut entries = Vec::new();
	let mut pos = 0usize;
	let mut dir_number: u16 = 1;

	while pos + 8 <= raw.len() {
		let len_di = raw[pos] as usize;
		if len_di == 0 {
			break;
		}
		let extent_lba = u32::from_le_bytes([raw[pos + 2], raw[pos + 3], raw[pos + 4], raw[pos + 5]]);
		let parent_dir_number = u16::from_le_bytes([raw[pos + 6], raw[pos + 7]]);
		let id_start = pos + 8;
		let id_end = id_start + len_di;
		if id_end > raw.len() {
			return Err(FsError::CorruptData);
		}
		let id_bytes = &raw[id_start..id_end];
		let name = if id_bytes == [0x00] {
			String::from("/")
		} else if joliet {
			decode_ucs2_be(id_bytes)?
		} else {
			String::from(core::str::from_utf8(id_bytes).map_err(|_| FsError::CorruptData)?)
		};
		entries.push(PathTableEntry {
			dir_number,
			parent_dir_number,
			extent_lba,
			name,
		});
		dir_number += 1;
		pos = id_end + (len_di % 2);
	}
	Ok(entries)
}

/// NT CD-ROM Filesystem Driver (`cdfs.sys`).
#[derive(Debug, Clone)]
pub struct CdfsDriver {
	image: Vec<u8>,
	pvd: IsoVolumeDescriptor,
	joliet: Option<IsoVolumeDescriptor>,
}

impl CdfsDriver {
	/// Mounts an ISO 9660 image, scanning volume descriptors from LBA 16 and
	/// automatically activating Joliet (UCS-2BE) when a Joliet SVD is present.
	pub fn mount(image: Vec<u8>) -> Result<Self, FsError> {
		let mut pvd = None;
		let mut joliet = None;
		let mut sector = ISO_VD_START_SECTOR;

		loop {
			let start = sector * ISO_SECTOR_SIZE;
			let end = start + ISO_SECTOR_SIZE;
			let buf = image.get(start..end).ok_or(FsError::CorruptData)?;
			if buf[1..6] != ISO_STANDARD_ID {
				return Err(FsError::CorruptData);
			}
			match buf[0] {
				ISO_VD_PRIMARY => {
					pvd = Some(parse_volume_descriptor(buf)?);
				}
				ISO_VD_SUPPLEMENTARY => {
					let svd = parse_volume_descriptor(buf)?;
					if svd.is_joliet {
						joliet = Some(svd);
					}
				}
				ISO_VD_TERMINATOR => break,
				_ => {}
			}
			sector += 1;
		}

		let pvd = pvd.ok_or(FsError::CorruptData)?;
		Ok(Self { image, pvd, joliet })
	}

	fn active_vd(&self) -> &IsoVolumeDescriptor {
		self.joliet.as_ref().unwrap_or(&self.pvd)
	}

	pub fn is_joliet(&self) -> bool {
		self.joliet.is_some()
	}

	pub fn volume_id(&self) -> &str {
		&self.active_vd().volume_id
	}

	pub fn pvd(&self) -> &IsoVolumeDescriptor {
		&self.pvd
	}

	pub fn joliet(&self) -> Option<&IsoVolumeDescriptor> {
		self.joliet.as_ref()
	}

	fn block_size(&self) -> usize {
		let bs = self.active_vd().logical_block_size as usize;
		if bs == 0 { ISO_SECTOR_SIZE } else { bs }
	}

	fn slice_extent(&self, lba: u32, len: u32) -> Result<&[u8], FsError> {
		let start = (lba as usize)
			.checked_mul(self.block_size())
			.ok_or(FsError::CorruptData)?;
		let end = start
			.checked_add(len as usize)
			.ok_or(FsError::CorruptData)?;
		self.image.get(start..end).ok_or(FsError::CorruptData)
	}

	/// Reads and decodes the active Type-L path table.
	pub fn read_path_table(&self) -> Result<Vec<PathTableEntry>, FsError> {
		let vd = self.active_vd();
		let raw = self.slice_extent(vd.path_table_lba, vd.path_table_size)?;
		parse_path_table(raw, vd.is_joliet)
	}

	/// Looks up a directory or file by path (case-insensitive).
	pub fn lookup(&self, path: &str) -> Result<IsoDirRecord, FsError> {
		let vd = self.active_vd();
		let mut current = vd.root_record.clone();
		for comp in path.split(['\\', '/']).filter(|s| !s.is_empty() && *s != ".") {
			if !current.is_directory() {
				return Err(FsError::NotADirectory);
			}
			let extent = self.slice_extent(current.extent_lba, current.data_length)?;
			let entries = parse_iso_directory_records(extent, self.block_size(), vd.is_joliet)?;
			let next = entries
				.into_iter()
				.find(|e| e.name.eq_ignore_ascii_case(comp))
				.ok_or(FsError::NotFound)?;
			current = next;
		}
		Ok(current)
	}

	/// Lists directory entries at `path` (excluding `.` and `..`) as common `DirEntry`.
	pub fn list_directory(&self, path: &str) -> Result<Vec<DirEntry>, FsError> {
		let dir = self.lookup(path)?;
		if !dir.is_directory() {
			return Err(FsError::NotADirectory);
		}
		let vd = self.active_vd();
		let extent = self.slice_extent(dir.extent_lba, dir.data_length)?;
		let records = parse_iso_directory_records(extent, self.block_size(), vd.is_joliet)?;
		let mut out = Vec::new();
		for rec in records {
			if rec.name == "." || rec.name == ".." {
				continue;
			}
			let mut attrs = FileAttributes::READONLY;
			if rec.is_directory() {
				attrs.insert(FileAttributes::DIRECTORY);
			}
			if (rec.flags & ISO_FLAG_HIDDEN) != 0 {
				attrs.insert(FileAttributes::HIDDEN);
			}
			out.push(DirEntry {
				name: rec.name,
				short_name: None,
				attributes: attrs,
				size: rec.data_length as u64,
				file_id: rec.extent_lba as u64,
				creation_time: 0,
				modified_time: 0,
			});
		}
		Ok(out)
	}

	/// Reads the full byte contents of a file at `path`.
	pub fn read_file(&self, path: &str) -> Result<Vec<u8>, FsError> {
		let rec = self.lookup(path)?;
		if rec.is_directory() {
			return Err(FsError::IsADirectory);
		}
		Ok(self.slice_extent(rec.extent_lba, rec.data_length)?.to_vec())
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;

	fn encode_ucs2_be_bytes(s: &str) -> Vec<u8> {
		let mut out = Vec::with_capacity(s.len() * 2);
		for u in s.encode_utf16() {
			out.extend_from_slice(&u.to_be_bytes());
		}
		out
	}

	fn make_iso_dir_record(name_bytes: &[u8], lba: u32, len: u32, flags: u8) -> Vec<u8> {
		let mut rec_len = 33 + name_bytes.len();
		if rec_len % 2 != 0 {
			rec_len += 1;
		}
		let mut buf = vec![0u8; rec_len];
		buf[0] = rec_len as u8;
		buf[2..6].copy_from_slice(&lba.to_le_bytes());
		buf[6..10].copy_from_slice(&lba.to_be_bytes());
		buf[10..14].copy_from_slice(&len.to_le_bytes());
		buf[14..18].copy_from_slice(&len.to_be_bytes());
		buf[25] = flags;
		buf[28..30].copy_from_slice(&1u16.to_le_bytes());
		buf[30..32].copy_from_slice(&1u16.to_be_bytes());
		buf[32] = name_bytes.len() as u8;
		buf[33..33 + name_bytes.len()].copy_from_slice(name_bytes);
		buf
	}

	fn make_path_table_entry(name_bytes: &[u8], lba: u32, parent: u16) -> Vec<u8> {
		let mut buf = Vec::new();
		buf.push(name_bytes.len() as u8);
		buf.push(0);
		buf.extend_from_slice(&lba.to_le_bytes());
		buf.extend_from_slice(&parent.to_le_bytes());
		buf.extend_from_slice(name_bytes);
		if name_bytes.len() % 2 != 0 {
			buf.push(0);
		}
		buf
	}

	fn build_test_joliet_iso() -> Vec<u8> {
		// Sectors:
		// 0..15: system area
		// 16: PVD
		// 17: Joliet SVD (Level 3: "%/E")
		// 18: Terminator
		// 19: PVD Type-L Path Table
		// 20: PVD Root Directory
		// 21: Joliet Type-L Path Table
		// 22: Joliet Root Directory
		// 23: Joliet Subdirectory "Drivers"
		// 24: File "Hello World.txt" payload
		let total_sectors = 26usize;
		let mut img = vec![0u8; total_sectors * ISO_SECTOR_SIZE];

		let file_payload = b"Joliet ISO-9660 payload!";
		img[24 * ISO_SECTOR_SIZE..24 * ISO_SECTOR_SIZE + file_payload.len()]
			.copy_from_slice(file_payload);

		// Joliet subdirectory "Drivers" at sector 23.
		let mut sub_dir = Vec::new();
		sub_dir.extend_from_slice(&make_iso_dir_record(&[0x00], 23, ISO_SECTOR_SIZE as u32, ISO_FLAG_DIRECTORY));
		sub_dir.extend_from_slice(&make_iso_dir_record(&[0x01], 22, ISO_SECTOR_SIZE as u32, ISO_FLAG_DIRECTORY));
		sub_dir.extend_from_slice(&make_iso_dir_record(
			&encode_ucs2_be_bytes("Hello World.txt;1"),
			24,
			file_payload.len() as u32,
			0,
		));
		img[23 * ISO_SECTOR_SIZE..23 * ISO_SECTOR_SIZE + sub_dir.len()].copy_from_slice(&sub_dir);

		// Joliet root directory at sector 22.
		let mut j_root = Vec::new();
		j_root.extend_from_slice(&make_iso_dir_record(&[0x00], 22, ISO_SECTOR_SIZE as u32, ISO_FLAG_DIRECTORY));
		j_root.extend_from_slice(&make_iso_dir_record(&[0x01], 22, ISO_SECTOR_SIZE as u32, ISO_FLAG_DIRECTORY));
		j_root.extend_from_slice(&make_iso_dir_record(
			&encode_ucs2_be_bytes("Drivers"),
			23,
			ISO_SECTOR_SIZE as u32,
			ISO_FLAG_DIRECTORY,
		));
		img[22 * ISO_SECTOR_SIZE..22 * ISO_SECTOR_SIZE + j_root.len()].copy_from_slice(&j_root);

		// Joliet Type-L path table at sector 21.
		let mut j_pt = Vec::new();
		j_pt.extend_from_slice(&make_path_table_entry(&[0x00], 22, 1));
		j_pt.extend_from_slice(&make_path_table_entry(&encode_ucs2_be_bytes("Drivers"), 23, 1));
		img[21 * ISO_SECTOR_SIZE..21 * ISO_SECTOR_SIZE + j_pt.len()].copy_from_slice(&j_pt);

		// PVD root directory at sector 20 and path table at sector 19.
		let mut p_root = Vec::new();
		p_root.extend_from_slice(&make_iso_dir_record(&[0x00], 20, ISO_SECTOR_SIZE as u32, ISO_FLAG_DIRECTORY));
		p_root.extend_from_slice(&make_iso_dir_record(&[0x01], 20, ISO_SECTOR_SIZE as u32, ISO_FLAG_DIRECTORY));
		img[20 * ISO_SECTOR_SIZE..20 * ISO_SECTOR_SIZE + p_root.len()].copy_from_slice(&p_root);

		let p_pt = make_path_table_entry(&[0x00], 20, 1);
		img[19 * ISO_SECTOR_SIZE..19 * ISO_SECTOR_SIZE + p_pt.len()].copy_from_slice(&p_pt);

		// Sector 16: PVD.
		let pvd = &mut img[16 * ISO_SECTOR_SIZE..17 * ISO_SECTOR_SIZE];
		pvd[0] = ISO_VD_PRIMARY;
		pvd[1..6].copy_from_slice(&ISO_STANDARD_ID);
		pvd[6] = 1;
		pvd[40..72].fill(b' ');
		pvd[40..46].copy_from_slice(b"VIBEOS");
		pvd[80..84].copy_from_slice(&(total_sectors as u32).to_le_bytes());
		pvd[128..130].copy_from_slice(&(ISO_SECTOR_SIZE as u16).to_le_bytes());
		pvd[132..136].copy_from_slice(&(p_pt.len() as u32).to_le_bytes());
		pvd[140..144].copy_from_slice(&19u32.to_le_bytes());
		let p_root_rec = make_iso_dir_record(&[0x00], 20, ISO_SECTOR_SIZE as u32, ISO_FLAG_DIRECTORY);
		pvd[156..156 + p_root_rec.len()].copy_from_slice(&p_root_rec);

		// Sector 17: Joliet SVD.
		let svd = &mut img[17 * ISO_SECTOR_SIZE..18 * ISO_SECTOR_SIZE];
		svd[0] = ISO_VD_SUPPLEMENTARY;
		svd[1..6].copy_from_slice(&ISO_STANDARD_ID);
		svd[6] = 1;
		let j_vol = encode_ucs2_be_bytes("VibeOS Disc");
		svd[40..40 + j_vol.len()].copy_from_slice(&j_vol);
		svd[80..84].copy_from_slice(&(total_sectors as u32).to_le_bytes());
		svd[88..91].copy_from_slice(b"%/E");
		svd[128..130].copy_from_slice(&(ISO_SECTOR_SIZE as u16).to_le_bytes());
		svd[132..136].copy_from_slice(&(j_pt.len() as u32).to_le_bytes());
		svd[140..144].copy_from_slice(&21u32.to_le_bytes());
		let j_root_rec = make_iso_dir_record(&[0x00], 22, ISO_SECTOR_SIZE as u32, ISO_FLAG_DIRECTORY);
		svd[156..156 + j_root_rec.len()].copy_from_slice(&j_root_rec);

		// Sector 18: Terminator.
		let term = &mut img[18 * ISO_SECTOR_SIZE..19 * ISO_SECTOR_SIZE];
		term[0] = ISO_VD_TERMINATOR;
		term[1..6].copy_from_slice(&ISO_STANDARD_ID);
		term[6] = 1;

		img
	}

	#[test]
	fn fastfat_83_generation_and_vfat_lfn_roundtrip() {
		let s1 = generate_short_name("Program Files", &[]).unwrap();
		assert_eq!(&s1, b"PROGRA~1   ");
		assert_eq!(format_short_name(&s1), "PROGRA~1");

		let s2 = generate_short_name("Program Files (x86)", &[s1]).unwrap();
		assert_eq!(&s2, b"PROGRA~2   ");

		let exact = generate_short_name("readme.txt", &[]).unwrap();
		assert_eq!(&exact, b"README  TXT");
		assert_eq!(format_short_name(&exact), "README.TXT");

		// Multi-entry VFAT LFN encode + directory decode with checksum validation.
		let long_name = "Very Long Kernel Driver Manifest Name.json";
		let short_name = generate_short_name(long_name, &[]).unwrap();
		let lfn_entries = encode_lfn_entries(long_name, &short_name).unwrap();
		assert_eq!(lfn_entries.len(), 4);

		// Strict decode succeeds on valid checksum, fails on corrupted checksum.
		assert_eq!(
			decode_lfn_sequence(&lfn_entries, &short_name).unwrap(),
			long_name
		);
		let mut corrupted = lfn_entries.clone();
		corrupted[0][13] ^= 0x01;
		assert_eq!(
			decode_lfn_sequence(&corrupted, &short_name),
			Err(FsError::CorruptData)
		);

		let mut raw_dir = Vec::new();
		for e in &lfn_entries {
			raw_dir.extend_from_slice(e);
		}
		raw_dir.extend_from_slice(&encode_short_entry(
			&short_name,
			FAT_ATTR_ARCHIVE,
			0x0001_0005,
			4096,
		));
		raw_dir.extend_from_slice(&[0u8; 32]);

		let decoded = decode_directory_entries(&raw_dir).unwrap();
		assert_eq!(decoded.len(), 1);
		assert_eq!(decoded[0].name, long_name);
		assert_eq!(decoded[0].short_name.as_deref(), Some("VERYLO~1.JSO"));
		assert_eq!(decoded[0].file_id, 0x0001_0005);
		assert_eq!(decoded[0].size, 4096);
	}

	#[test]
	fn fastfat_cluster_chains_fat12_fat16_fat32_and_cycle_guard() {
		// FAT12: 2 -> 3 -> 5 -> EOC
		let mut f12 = FastFatDriver::new(FatType::Fat12, 512, 1, vec![0u8; 64]);
		f12.write_fat_entry(2, 3).unwrap();
		f12.write_fat_entry(3, 5).unwrap();
		f12.write_fat_entry(5, FatType::Fat12.eoc_marker()).unwrap();
		assert_eq!(f12.follow_cluster_chain(2, 16).unwrap(), vec![2, 3, 5]);

		// FAT16: 4 -> 7 -> EOC, plus cycle detection on 10 -> 11 -> 10.
		let mut f16 = FastFatDriver::new(FatType::Fat16, 512, 4, vec![0u8; 64]);
		f16.write_fat_entry(4, 7).unwrap();
		f16.write_fat_entry(7, FatType::Fat16.eoc_marker()).unwrap();
		assert_eq!(f16.follow_cluster_chain(4, 16).unwrap(), vec![4, 7]);
		f16.write_fat_entry(10, 11).unwrap();
		f16.write_fat_entry(11, 10).unwrap();
		assert_eq!(f16.follow_cluster_chain(10, 16), Err(FsError::CorruptData));

		// FAT32: 2 -> 6 -> 9 -> EOC, preserving top 4 reserved bits.
		let mut f32_drv = FastFatDriver::new(FatType::Fat32, 512, 8, vec![0u8; 64]);
		f32_drv.write_fat_entry(2, 6).unwrap();
		f32_drv.write_fat_entry(6, 9).unwrap();
		f32_drv
			.write_fat_entry(9, FatType::Fat32.eoc_marker())
			.unwrap();
		assert_eq!(f32_drv.follow_cluster_chain(2, 16).unwrap(), vec![2, 6, 9]);
	}

	#[test]
	fn cdfs_joliet_mount_path_table_and_file_read() {
		let img = build_test_joliet_iso();
		let cdfs = CdfsDriver::mount(img).unwrap();
		assert!(cdfs.is_joliet());
		assert_eq!(cdfs.volume_id(), "VibeOS Disc");
		assert_eq!(cdfs.pvd().volume_id, "VIBEOS");
		assert_eq!(cdfs.joliet().unwrap().joliet_level, 3);

		let pt = cdfs.read_path_table().unwrap();
		assert_eq!(pt.len(), 2);
		assert_eq!(pt[0].name, "/");
		assert_eq!(pt[1].name, "Drivers");
		assert_eq!(pt[1].parent_dir_number, 1);

		let entries = cdfs.list_directory("/drivers").unwrap();
		assert_eq!(entries.len(), 1);
		assert_eq!(entries[0].name, "Hello World.txt");
		assert!(entries[0].attributes.is_readonly());

		let content = cdfs.read_file("\\DRIVERS\\hello world.txt").unwrap();
		assert_eq!(content, b"Joliet ISO-9660 payload!");
	}
}
