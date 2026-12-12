//! NT New Technology File System (`ntfs.sys`) in-memory and on-disk MFT engine.
//!
//! Pure `#![no_std]` + `alloc` implementation covering:
//! - MFT `FILE` record header parsing and serialization with Update Sequence Array
//!   (`USA`) fixup verification and encoding.
//! - Standard attributes: `$STANDARD_INFORMATION` (0x10), `$FILE_NAME` (0x30),
//!   `$DATA` (0x80, resident and non-resident mapping-pair data-run decoder/encoder),
//!   and `$REPARSE_POINT` (0xC0, symlinks and mount-point junctions).
//! - Alternate Data Streams (`file.txt:Zone.Identifier`) via named `$DATA` attributes.
//! - Case-insensitive directory index lookup and backing cluster reads.

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use super::{DirEntry, FileAttributes, FsError};

pub const MFT_RECORD_MAGIC: [u8; 4] = *b"FILE";
pub const NTFS_ROOT_DIR_RECORD: u64 = 5;
pub const NTFS_FIRST_USER_RECORD: u64 = 24;

pub const MFT_FLAG_IN_USE: u16 = 0x0001;
pub const MFT_FLAG_DIRECTORY: u16 = 0x0002;

pub const ATTR_STANDARD_INFORMATION: u32 = 0x0000_0010;
pub const ATTR_FILE_NAME: u32 = 0x0000_0030;
pub const ATTR_DATA: u32 = 0x0000_0080;
pub const ATTR_REPARSE_POINT: u32 = 0x0000_00C0;
pub const ATTR_END_MARKER: u32 = 0xFFFF_FFFF;

pub const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
pub const IO_REPARSE_TAG_SYMLINK: u32 = 0xA000_000C;
pub const SYMLINK_FLAG_RELATIVE: u32 = 0x0000_0001;

pub const FILE_NAME_NAMESPACE_POSIX: u8 = 0;
pub const FILE_NAME_NAMESPACE_WIN32: u8 = 1;
pub const FILE_NAME_NAMESPACE_DOS: u8 = 2;
pub const FILE_NAME_NAMESPACE_WIN32_AND_DOS: u8 = 3;

/// Parsed 48-byte NTFS MFT `FILE` record header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MftRecordHeader {
	pub usa_offset: u16,
	pub usa_count: u16,
	pub lsn: u64,
	pub sequence_number: u16,
	pub hard_link_count: u16,
	pub first_attr_offset: u16,
	pub flags: u16,
	pub used_size: u32,
	pub allocated_size: u32,
	pub base_record: u64,
	pub next_attr_id: u16,
	pub record_number: u32,
}

/// `$STANDARD_INFORMATION` (0x10) attribute payload.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StandardInfo {
	pub creation_time: u64,
	pub modified_time: u64,
	pub mft_modified_time: u64,
	pub access_time: u64,
	pub file_attributes: FileAttributes,
}

/// `$FILE_NAME` (0x30) attribute payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileNameAttr {
	/// 48-bit parent MFT record index (sequence number stripped).
	pub parent_record: u64,
	pub parent_sequence: u16,
	pub creation_time: u64,
	pub modified_time: u64,
	pub allocated_size: u64,
	pub real_size: u64,
	pub flags: u32,
	pub namespace: u8,
	pub name: String,
}

/// A single decoded extent from an NTFS non-resident mapping-pairs run list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DataRun {
	/// Starting Logical Cluster Number, or `None` for a sparse run.
	pub lcn: Option<u64>,
	/// Number of contiguous clusters in this run.
	pub cluster_count: u64,
}

/// Payload of a `$DATA` (0x80) attribute.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DataContent {
	Resident(Vec<u8>),
	NonResident {
		allocated_size: u64,
		real_size: u64,
		runs: Vec<DataRun>,
	},
}

/// `$DATA` (0x80) attribute, supporting default (`""`) and named Alternate Data Streams.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DataAttr {
	pub stream_name: String,
	pub content: DataContent,
}

/// Parsed `$REPARSE_POINT` (0xC0) payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReparsePointData {
	MountPoint {
		substitute_name: String,
		print_name: String,
	},
	SymLink {
		substitute_name: String,
		print_name: String,
		relative: bool,
	},
	Other {
		tag: u32,
		data: Vec<u8>,
	},
}

/// Parsed MFT record combining header and decoded attributes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MftRecord {
	pub header: MftRecordHeader,
	pub standard_info: Option<StandardInfo>,
	pub file_names: Vec<FileNameAttr>,
	pub data_streams: Vec<DataAttr>,
	pub reparse_point: Option<ReparsePointData>,
}

impl MftRecord {
	pub fn is_in_use(&self) -> bool {
		(self.header.flags & MFT_FLAG_IN_USE) != 0
	}

	pub fn is_directory(&self) -> bool {
		(self.header.flags & MFT_FLAG_DIRECTORY) != 0
	}

	/// Preferred display name (Win32 or Win32+DOS namespace first, then any).
	pub fn primary_name(&self) -> Option<&FileNameAttr> {
		self.file_names
			.iter()
			.find(|f| {
				f.namespace == FILE_NAME_NAMESPACE_WIN32
					|| f.namespace == FILE_NAME_NAMESPACE_WIN32_AND_DOS
			})
			.or_else(|| self.file_names.first())
	}

	/// Looks up a `$DATA` stream by case-insensitive stream name (`""` for default).
	pub fn find_stream(&self, stream_name: &str) -> Option<&DataAttr> {
		self.data_streams
			.iter()
			.find(|d| d.stream_name.eq_ignore_ascii_case(stream_name))
	}

	/// Mutable lookup for a `$DATA` stream by case-insensitive name.
	pub fn find_stream_mut(&mut self, stream_name: &str) -> Option<&mut DataAttr> {
		self.data_streams
			.iter_mut()
			.find(|d| d.stream_name.eq_ignore_ascii_case(stream_name))
	}
}

fn read_u16_le(buf: &[u8], off: usize) -> Result<u16, FsError> {
	let slice = buf.get(off..off + 2).ok_or(FsError::CorruptData)?;
	Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(buf: &[u8], off: usize) -> Result<u32, FsError> {
	let slice = buf.get(off..off + 4).ok_or(FsError::CorruptData)?;
	Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_u64_le(buf: &[u8], off: usize) -> Result<u64, FsError> {
	let slice = buf.get(off..off + 8).ok_or(FsError::CorruptData)?;
	Ok(u64::from_le_bytes([
		slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
	]))
}

fn decode_utf16le(bytes: &[u8]) -> Result<String, FsError> {
	if bytes.len() % 2 != 0 {
		return Err(FsError::CorruptData);
	}
	let mut units = Vec::with_capacity(bytes.len() / 2);
	for chunk in bytes.chunks_exact(2) {
		units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
	}
	String::from_utf16(&units).map_err(|_| FsError::CorruptData)
}

fn encode_utf16le(s: &str) -> Vec<u8> {
	let mut out = Vec::with_capacity(s.len() * 2);
	for unit in s.encode_utf16() {
		out.extend_from_slice(&unit.to_le_bytes());
	}
	out
}

/// Verifies and applies the NTFS Update Sequence Array (`USA`) fixup in-place.
///
/// Every sector's final 2 bytes must match the Update Sequence Number (`USN`)
/// stored at `usa_offset`; they are then restored from the fixup entries that
/// follow the USN. A mismatch indicates a torn sector write (`CorruptData`).
pub fn apply_usa_fixup(record: &mut [u8], sector_size: usize) -> Result<(), FsError> {
	if sector_size < 4 || record.len() < 48 {
		return Err(FsError::CorruptData);
	}
	if record.get(0..4) != Some(&MFT_RECORD_MAGIC) {
		return Err(FsError::CorruptData);
	}
	let usa_offset = read_u16_le(record, 4)? as usize;
	let usa_count = read_u16_le(record, 6)? as usize;
	if usa_count < 2 {
		return Err(FsError::CorruptData);
	}
	let usa_end = usa_offset
		.checked_add(usa_count.checked_mul(2).ok_or(FsError::CorruptData)?)
		.ok_or(FsError::CorruptData)?;
	if usa_end > record.len() {
		return Err(FsError::CorruptData);
	}
	let sectors = usa_count - 1;
	if sectors.checked_mul(sector_size).ok_or(FsError::CorruptData)? > record.len() {
		return Err(FsError::CorruptData);
	}

	let usn = [record[usa_offset], record[usa_offset + 1]];
	for i in 1..usa_count {
		let tail_pos = i * sector_size - 2;
		if record[tail_pos] != usn[0] || record[tail_pos + 1] != usn[1] {
			return Err(FsError::CorruptData);
		}
		let fix_pos = usa_offset + i * 2;
		record[tail_pos] = record[fix_pos];
		record[tail_pos + 1] = record[fix_pos + 1];
	}
	Ok(())
}

/// Encodes the NTFS Update Sequence Array (`USA`) fixup in-place for an on-disk
/// MFT record: saves each sector's final 2 bytes into the USA table and stamps
/// `usn` at each sector tail.
pub fn encode_usa_fixup(record: &mut [u8], sector_size: usize, usn: u16) -> Result<(), FsError> {
	if sector_size < 4 || record.len() < 48 || record.len() % sector_size != 0 {
		return Err(FsError::InvalidParameter);
	}
	let usa_offset = read_u16_le(record, 4)? as usize;
	let usa_count = read_u16_le(record, 6)? as usize;
	let sectors = record.len() / sector_size;
	if usa_count != sectors + 1 {
		return Err(FsError::InvalidParameter);
	}
	let usa_end = usa_offset
		.checked_add(usa_count * 2)
		.ok_or(FsError::InvalidParameter)?;
	if usa_end > record.len() {
		return Err(FsError::InvalidParameter);
	}
	let usn_bytes = usn.to_le_bytes();
	record[usa_offset] = usn_bytes[0];
	record[usa_offset + 1] = usn_bytes[1];
	for i in 1..usa_count {
		let tail_pos = i * sector_size - 2;
		let fix_pos = usa_offset + i * 2;
		record[fix_pos] = record[tail_pos];
		record[fix_pos + 1] = record[tail_pos + 1];
		record[tail_pos] = usn_bytes[0];
		record[tail_pos + 1] = usn_bytes[1];
	}
	Ok(())
}

/// Decodes an NTFS non-resident `$DATA` mapping-pairs run list.
pub fn decode_data_runs(bytes: &[u8]) -> Result<Vec<DataRun>, FsError> {
	let mut runs = Vec::new();
	let mut pos = 0usize;
	let mut current_lcn: i64 = 0;

	while pos < bytes.len() {
		let header = bytes[pos];
		pos += 1;
		if header == 0 {
			break;
		}
		let len_size = (header & 0x0F) as usize;
		let off_size = ((header >> 4) & 0x0F) as usize;
		if len_size == 0 || len_size > 8 || off_size > 8 {
			return Err(FsError::CorruptData);
		}
		if pos + len_size + off_size > bytes.len() {
			return Err(FsError::CorruptData);
		}

		let mut cluster_count: u64 = 0;
		for i in 0..len_size {
			cluster_count |= (bytes[pos + i] as u64) << (i * 8);
		}
		pos += len_size;

		if off_size == 0 {
			runs.push(DataRun {
				lcn: None,
				cluster_count,
			});
		} else {
			let mut delta_raw: u64 = 0;
			for i in 0..off_size {
				delta_raw |= (bytes[pos + i] as u64) << (i * 8);
			}
			pos += off_size;
			// Sign-extend from `off_size * 8` bits.
			let shift = 64 - off_size * 8;
			let delta = ((delta_raw << shift) as i64) >> shift;
			current_lcn = current_lcn.checked_add(delta).ok_or(FsError::CorruptData)?;
			if current_lcn < 0 {
				return Err(FsError::CorruptData);
			}
			runs.push(DataRun {
				lcn: Some(current_lcn as u64),
				cluster_count,
			});
		}
	}
	Ok(runs)
}

/// Encodes a slice of `DataRun` entries into an NTFS mapping-pairs byte stream.
pub fn encode_data_runs(runs: &[DataRun]) -> Vec<u8> {
	let mut out = Vec::new();
	let mut prev_lcn: i64 = 0;
	for run in runs {
		let len_bytes = encode_unsigned_min(run.cluster_count);
		let off_bytes = match run.lcn {
			None => Vec::new(),
			Some(lcn) => {
				let delta = (lcn as i64).wrapping_sub(prev_lcn);
				prev_lcn = lcn as i64;
				encode_signed_min(delta)
			}
		};
		let header = ((off_bytes.len() as u8) << 4) | (len_bytes.len() as u8);
		out.push(header);
		out.extend_from_slice(&len_bytes);
		out.extend_from_slice(&off_bytes);
	}
	out.push(0);
	out
}

fn encode_unsigned_min(val: u64) -> Vec<u8> {
	let bytes = val.to_le_bytes();
	let mut len = 8;
	while len > 1 && bytes[len - 1] == 0 {
		len -= 1;
	}
	bytes[..len].to_vec()
}

fn encode_signed_min(val: i64) -> Vec<u8> {
	let bytes = val.to_le_bytes();
	let mut len = 8;
	while len > 1 {
		let top = bytes[len - 1];
		let next_sign = (bytes[len - 2] & 0x80) != 0;
		if (top == 0x00 && !next_sign) || (top == 0xFF && next_sign) {
			len -= 1;
		} else {
			break;
		}
	}
	bytes[..len].to_vec()
}

fn parse_standard_info(payload: &[u8]) -> Result<StandardInfo, FsError> {
	if payload.len() < 36 {
		return Err(FsError::CorruptData);
	}
	Ok(StandardInfo {
		creation_time: read_u64_le(payload, 0)?,
		modified_time: read_u64_le(payload, 8)?,
		mft_modified_time: read_u64_le(payload, 16)?,
		access_time: read_u64_le(payload, 24)?,
		file_attributes: FileAttributes::new(read_u32_le(payload, 32)?),
	})
}

fn parse_file_name(payload: &[u8]) -> Result<FileNameAttr, FsError> {
	if payload.len() < 66 {
		return Err(FsError::CorruptData);
	}
	let parent_raw = read_u64_le(payload, 0)?;
	let parent_record = parent_raw & 0x0000_FFFF_FFFF_FFFF;
	let parent_sequence = (parent_raw >> 48) as u16;
	let creation_time = read_u64_le(payload, 8)?;
	let modified_time = read_u64_le(payload, 16)?;
	let allocated_size = read_u64_le(payload, 40)?;
	let real_size = read_u64_le(payload, 48)?;
	let flags = read_u32_le(payload, 56)?;
	let name_len = payload[64] as usize;
	let namespace = payload[65];
	let name_bytes = payload
		.get(66..66 + name_len * 2)
		.ok_or(FsError::CorruptData)?;
	let name = decode_utf16le(name_bytes)?;
	Ok(FileNameAttr {
		parent_record,
		parent_sequence,
		creation_time,
		modified_time,
		allocated_size,
		real_size,
		flags,
		namespace,
		name,
	})
}

fn parse_reparse_point(payload: &[u8]) -> Result<ReparsePointData, FsError> {
	if payload.len() < 8 {
		return Err(FsError::CorruptData);
	}
	let tag = read_u32_le(payload, 0)?;
	let data_len = read_u16_le(payload, 4)? as usize;
	let body = payload.get(8..8 + data_len).ok_or(FsError::CorruptData)?;

	match tag {
		IO_REPARSE_TAG_MOUNT_POINT => {
			if body.len() < 8 {
				return Err(FsError::CorruptData);
			}
			let sub_off = read_u16_le(body, 0)? as usize;
			let sub_len = read_u16_le(body, 2)? as usize;
			let prt_off = read_u16_le(body, 4)? as usize;
			let prt_len = read_u16_le(body, 6)? as usize;
			let path_buf = &body[8..];
			let substitute_name = decode_utf16le(
				path_buf
					.get(sub_off..sub_off + sub_len)
					.ok_or(FsError::CorruptData)?,
			)?;
			let print_name = decode_utf16le(
				path_buf
					.get(prt_off..prt_off + prt_len)
					.ok_or(FsError::CorruptData)?,
			)?;
			Ok(ReparsePointData::MountPoint {
				substitute_name,
				print_name,
			})
		}
		IO_REPARSE_TAG_SYMLINK => {
			if body.len() < 12 {
				return Err(FsError::CorruptData);
			}
			let sub_off = read_u16_le(body, 0)? as usize;
			let sub_len = read_u16_le(body, 2)? as usize;
			let prt_off = read_u16_le(body, 4)? as usize;
			let prt_len = read_u16_le(body, 6)? as usize;
			let flags = read_u32_le(body, 8)?;
			let path_buf = &body[12..];
			let substitute_name = decode_utf16le(
				path_buf
					.get(sub_off..sub_off + sub_len)
					.ok_or(FsError::CorruptData)?,
			)?;
			let print_name = decode_utf16le(
				path_buf
					.get(prt_off..prt_off + prt_len)
					.ok_or(FsError::CorruptData)?,
			)?;
			Ok(ReparsePointData::SymLink {
				substitute_name,
				print_name,
				relative: (flags & SYMLINK_FLAG_RELATIVE) != 0,
			})
		}
		_ => Ok(ReparsePointData::Other {
			tag,
			data: body.to_vec(),
		}),
	}
}

/// Parses a raw on-disk NTFS MFT `FILE` record after verifying and applying its
/// `USA` fixup array.
pub fn parse_mft_record(raw: &[u8], sector_size: usize) -> Result<MftRecord, FsError> {
	let mut buf = raw.to_vec();
	apply_usa_fixup(&mut buf, sector_size)?;

	let header = MftRecordHeader {
		usa_offset: read_u16_le(&buf, 4)?,
		usa_count: read_u16_le(&buf, 6)?,
		lsn: read_u64_le(&buf, 8)?,
		sequence_number: read_u16_le(&buf, 16)?,
		hard_link_count: read_u16_le(&buf, 18)?,
		first_attr_offset: read_u16_le(&buf, 20)?,
		flags: read_u16_le(&buf, 22)?,
		used_size: read_u32_le(&buf, 24)?,
		allocated_size: read_u32_le(&buf, 28)?,
		base_record: read_u64_le(&buf, 32)?,
		next_attr_id: read_u16_le(&buf, 40)?,
		record_number: read_u32_le(&buf, 44)?,
	};

	let mut standard_info = None;
	let mut file_names = Vec::new();
	let mut data_streams = Vec::new();
	let mut reparse_point = None;

	let mut off = header.first_attr_offset as usize;
	let limit = (header.used_size as usize).min(buf.len());

	while off + 4 <= limit {
		let attr_type = read_u32_le(&buf, off)?;
		if attr_type == ATTR_END_MARKER {
			break;
		}
		if off + 16 > limit {
			return Err(FsError::CorruptData);
		}
		let attr_len = read_u32_le(&buf, off + 4)? as usize;
		if attr_len < 16 || off + attr_len > limit {
			return Err(FsError::CorruptData);
		}
		let non_resident = buf[off + 8];
		let name_len = buf[off + 9] as usize;
		let name_off = read_u16_le(&buf, off + 10)? as usize;
		let attr_slice = &buf[off..off + attr_len];

		let attr_name = if name_len > 0 {
			let nb = attr_slice
				.get(name_off..name_off + name_len * 2)
				.ok_or(FsError::CorruptData)?;
			decode_utf16le(nb)?
		} else {
			String::new()
		};

		if non_resident == 0 {
			if attr_slice.len() < 24 {
				return Err(FsError::CorruptData);
			}
			let val_len = read_u32_le(attr_slice, 16)? as usize;
			let val_off = read_u16_le(attr_slice, 20)? as usize;
			let payload = attr_slice
				.get(val_off..val_off + val_len)
				.ok_or(FsError::CorruptData)?;

			match attr_type {
				ATTR_STANDARD_INFORMATION => {
					standard_info = Some(parse_standard_info(payload)?);
				}
				ATTR_FILE_NAME => {
					file_names.push(parse_file_name(payload)?);
				}
				ATTR_DATA => {
					data_streams.push(DataAttr {
						stream_name: attr_name,
						content: DataContent::Resident(payload.to_vec()),
					});
				}
				ATTR_REPARSE_POINT => {
					reparse_point = Some(parse_reparse_point(payload)?);
				}
				_ => {}
			}
		} else if attr_type == ATTR_DATA {
			if attr_slice.len() < 64 {
				return Err(FsError::CorruptData);
			}
			let mapping_off = read_u16_le(attr_slice, 32)? as usize;
			let allocated_size = read_u64_le(attr_slice, 40)?;
			let real_size = read_u64_le(attr_slice, 48)?;
			let mapping_bytes = attr_slice.get(mapping_off..).ok_or(FsError::CorruptData)?;
			let runs = decode_data_runs(mapping_bytes)?;
			data_streams.push(DataAttr {
				stream_name: attr_name,
				content: DataContent::NonResident {
					allocated_size,
					real_size,
					runs,
				},
			});
		}

		off += attr_len;
	}

	Ok(MftRecord {
		header,
		standard_info,
		file_names,
		data_streams,
		reparse_point,
	})
}

fn align8(n: usize) -> usize {
	(n + 7) & !7
}

fn append_resident_attr(
	out: &mut Vec<u8>,
	attr_type: u32,
	attr_id: u16,
	name: &str,
	payload: &[u8],
) {
	let name_bytes = encode_utf16le(name);
	let name_len = (name_bytes.len() / 2) as u8;
	let name_off: u16 = 24;
	let val_off = align8(24 + name_bytes.len());
	let total_len = align8(val_off + payload.len());
	let start = out.len();
	out.resize(start + total_len, 0);
	let s = &mut out[start..start + total_len];
	s[0..4].copy_from_slice(&attr_type.to_le_bytes());
	s[4..8].copy_from_slice(&(total_len as u32).to_le_bytes());
	s[8] = 0; // resident
	s[9] = name_len;
	s[10..12].copy_from_slice(&name_off.to_le_bytes());
	s[14..16].copy_from_slice(&attr_id.to_le_bytes());
	s[16..20].copy_from_slice(&(payload.len() as u32).to_le_bytes());
	s[20..22].copy_from_slice(&(val_off as u16).to_le_bytes());
	if !name_bytes.is_empty() {
		s[24..24 + name_bytes.len()].copy_from_slice(&name_bytes);
	}
	s[val_off..val_off + payload.len()].copy_from_slice(payload);
}

fn append_nonresident_data_attr(
	out: &mut Vec<u8>,
	attr_id: u16,
	name: &str,
	allocated_size: u64,
	real_size: u64,
	runs: &[DataRun],
) {
	let name_bytes = encode_utf16le(name);
	let name_len = (name_bytes.len() / 2) as u8;
	let name_off: u16 = 64;
	let mapping_off = align8(64 + name_bytes.len());
	let encoded_runs = encode_data_runs(runs);
	let total_len = align8(mapping_off + encoded_runs.len());
	let total_clusters: u64 = runs.iter().map(|r| r.cluster_count).sum();
	let highest_vcn = total_clusters.saturating_sub(1);

	let start = out.len();
	out.resize(start + total_len, 0);
	let s = &mut out[start..start + total_len];
	s[0..4].copy_from_slice(&ATTR_DATA.to_le_bytes());
	s[4..8].copy_from_slice(&(total_len as u32).to_le_bytes());
	s[8] = 1; // non-resident
	s[9] = name_len;
	s[10..12].copy_from_slice(&name_off.to_le_bytes());
	s[14..16].copy_from_slice(&attr_id.to_le_bytes());
	s[16..24].copy_from_slice(&0u64.to_le_bytes()); // lowest_vcn
	s[24..32].copy_from_slice(&highest_vcn.to_le_bytes());
	s[32..34].copy_from_slice(&(mapping_off as u16).to_le_bytes());
	s[40..48].copy_from_slice(&allocated_size.to_le_bytes());
	s[48..56].copy_from_slice(&real_size.to_le_bytes());
	s[56..64].copy_from_slice(&real_size.to_le_bytes());
	if !name_bytes.is_empty() {
		s[64..64 + name_bytes.len()].copy_from_slice(&name_bytes);
	}
	s[mapping_off..mapping_off + encoded_runs.len()].copy_from_slice(&encoded_runs);
}

/// Serializes an `MftRecord` into an on-disk NTFS `FILE` record buffer and
/// encodes its `USA` fixup array with `usn`.
pub fn build_mft_record(
	record: &MftRecord,
	record_size: usize,
	sector_size: usize,
	usn: u16,
) -> Result<Vec<u8>, FsError> {
	if record_size < 128 || sector_size < 64 || record_size % sector_size != 0 {
		return Err(FsError::InvalidParameter);
	}
	let sectors = record_size / sector_size;
	let usa_offset: usize = 48;
	let usa_count: usize = sectors + 1;
	let first_attr_offset = align8(usa_offset + usa_count * 2);

	let mut attrs = Vec::new();
	let mut next_id: u16 = 0;

	if let Some(si) = &record.standard_info {
		let mut p = vec![0u8; 48];
		p[0..8].copy_from_slice(&si.creation_time.to_le_bytes());
		p[8..16].copy_from_slice(&si.modified_time.to_le_bytes());
		p[16..24].copy_from_slice(&si.mft_modified_time.to_le_bytes());
		p[24..32].copy_from_slice(&si.access_time.to_le_bytes());
		p[32..36].copy_from_slice(&si.file_attributes.bits().to_le_bytes());
		append_resident_attr(&mut attrs, ATTR_STANDARD_INFORMATION, next_id, "", &p);
		next_id += 1;
	}

	for fn_attr in &record.file_names {
		let name_bytes = encode_utf16le(&fn_attr.name);
		let mut p = vec![0u8; 66 + name_bytes.len()];
		let parent_ref =
			(fn_attr.parent_record & 0x0000_FFFF_FFFF_FFFF) | ((fn_attr.parent_sequence as u64) << 48);
		p[0..8].copy_from_slice(&parent_ref.to_le_bytes());
		p[8..16].copy_from_slice(&fn_attr.creation_time.to_le_bytes());
		p[16..24].copy_from_slice(&fn_attr.modified_time.to_le_bytes());
		p[40..48].copy_from_slice(&fn_attr.allocated_size.to_le_bytes());
		p[48..56].copy_from_slice(&fn_attr.real_size.to_le_bytes());
		p[56..60].copy_from_slice(&fn_attr.flags.to_le_bytes());
		p[64] = (name_bytes.len() / 2) as u8;
		p[65] = fn_attr.namespace;
		p[66..].copy_from_slice(&name_bytes);
		append_resident_attr(&mut attrs, ATTR_FILE_NAME, next_id, "", &p);
		next_id += 1;
	}

	for stream in &record.data_streams {
		match &stream.content {
			DataContent::Resident(data) => {
				append_resident_attr(&mut attrs, ATTR_DATA, next_id, &stream.stream_name, data);
			}
			DataContent::NonResident {
				allocated_size,
				real_size,
				runs,
			} => {
				append_nonresident_data_attr(
					&mut attrs,
					next_id,
					&stream.stream_name,
					*allocated_size,
					*real_size,
					runs,
				);
			}
		}
		next_id += 1;
	}

	if let Some(rp) = &record.reparse_point {
		let mut p = Vec::new();
		match rp {
			ReparsePointData::MountPoint {
				substitute_name,
				print_name,
			} => {
				let sub = encode_utf16le(substitute_name);
				let prt = encode_utf16le(print_name);
				let prt_off = sub.len() + 2;
				let data_len = 8 + prt_off + prt.len() + 2;
				p.extend_from_slice(&IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
				p.extend_from_slice(&(data_len as u16).to_le_bytes());
				p.extend_from_slice(&0u16.to_le_bytes());
				p.extend_from_slice(&0u16.to_le_bytes());
				p.extend_from_slice(&(sub.len() as u16).to_le_bytes());
				p.extend_from_slice(&(prt_off as u16).to_le_bytes());
				p.extend_from_slice(&(prt.len() as u16).to_le_bytes());
				p.extend_from_slice(&sub);
				p.extend_from_slice(&[0, 0]);
				p.extend_from_slice(&prt);
				p.extend_from_slice(&[0, 0]);
			}
			ReparsePointData::SymLink {
				substitute_name,
				print_name,
				relative,
			} => {
				let sub = encode_utf16le(substitute_name);
				let prt = encode_utf16le(print_name);
				let prt_off = sub.len();
				let data_len = 12 + prt_off + prt.len();
				let flags = if *relative { SYMLINK_FLAG_RELATIVE } else { 0 };
				p.extend_from_slice(&IO_REPARSE_TAG_SYMLINK.to_le_bytes());
				p.extend_from_slice(&(data_len as u16).to_le_bytes());
				p.extend_from_slice(&0u16.to_le_bytes());
				p.extend_from_slice(&0u16.to_le_bytes());
				p.extend_from_slice(&(sub.len() as u16).to_le_bytes());
				p.extend_from_slice(&(prt_off as u16).to_le_bytes());
				p.extend_from_slice(&(prt.len() as u16).to_le_bytes());
				p.extend_from_slice(&flags.to_le_bytes());
				p.extend_from_slice(&sub);
				p.extend_from_slice(&prt);
			}
			ReparsePointData::Other { tag, data } => {
				p.extend_from_slice(&tag.to_le_bytes());
				p.extend_from_slice(&(data.len() as u16).to_le_bytes());
				p.extend_from_slice(&0u16.to_le_bytes());
				p.extend_from_slice(data);
			}
		}
		append_resident_attr(&mut attrs, ATTR_REPARSE_POINT, next_id, "", &p);
		next_id += 1;
	}

	let used_size = first_attr_offset + attrs.len() + 4;
	if used_size > record_size {
		return Err(FsError::BufferTooSmall);
	}

	let mut buf = vec![0u8; record_size];
	buf[0..4].copy_from_slice(&MFT_RECORD_MAGIC);
	buf[4..6].copy_from_slice(&(usa_offset as u16).to_le_bytes());
	buf[6..8].copy_from_slice(&(usa_count as u16).to_le_bytes());
	buf[8..16].copy_from_slice(&record.header.lsn.to_le_bytes());
	buf[16..18].copy_from_slice(&record.header.sequence_number.to_le_bytes());
	buf[18..20].copy_from_slice(&record.header.hard_link_count.to_le_bytes());
	buf[20..22].copy_from_slice(&(first_attr_offset as u16).to_le_bytes());
	buf[22..24].copy_from_slice(&record.header.flags.to_le_bytes());
	buf[24..28].copy_from_slice(&(used_size as u32).to_le_bytes());
	buf[28..32].copy_from_slice(&(record_size as u32).to_le_bytes());
	buf[32..40].copy_from_slice(&record.header.base_record.to_le_bytes());
	buf[40..42].copy_from_slice(&next_id.to_le_bytes());
	buf[44..48].copy_from_slice(&record.header.record_number.to_le_bytes());
	buf[first_attr_offset..first_attr_offset + attrs.len()].copy_from_slice(&attrs);
	buf[first_attr_offset + attrs.len()..first_attr_offset + attrs.len() + 4]
		.copy_from_slice(&ATTR_END_MARKER.to_le_bytes());

	encode_usa_fixup(&mut buf, sector_size, usn)?;
	Ok(buf)
}

/// Splits an NTFS path with optional Alternate Data Stream suffix
/// (`dir\file.txt:Zone.Identifier`) into `(path_without_stream, stream_name)`.
pub fn split_ads_path(path: &str) -> Result<(&str, &str), FsError> {
	let trimmed = path.trim();
	// Ignore a leading drive prefix like "C:\" if supplied.
	let body = if trimmed.len() >= 2 && trimmed.as_bytes()[1] == b':' {
		&trimmed[2..]
	} else {
		trimmed
	};
	if let Some(colon) = body.rfind(':') {
		let file_part = &body[..colon];
		let stream_part = &body[colon + 1..];
		// Strip optional ":$DATA" type suffix if present (e.g. "file.txt:Zone.Identifier:$DATA").
		let (file_part, stream_part) = if stream_part.eq_ignore_ascii_case("$DATA") {
			if let Some(prev_colon) = file_part.rfind(':') {
				(&file_part[..prev_colon], &file_part[prev_colon + 1..])
			} else {
				(file_part, "")
			}
		} else {
			(file_part, stream_part)
		};
		if file_part.is_empty() {
			return Err(FsError::InvalidName);
		}
		Ok((file_part, stream_part))
	} else {
		Ok((body, ""))
	}
}

/// In-memory and on-disk NTFS volume engine (`ntfs.sys`).
#[derive(Debug)]
pub struct NtfsVolume {
	pub bytes_per_sector: usize,
	pub sectors_per_cluster: usize,
	records: BTreeMap<u64, MftRecord>,
	/// Case-insensitive directory index: parent MFT record -> (UPPER_NAME -> child MFT record).
	dir_index: BTreeMap<u64, BTreeMap<String, u64>>,
	/// Optional backing cluster storage for non-resident `$DATA` reads.
	clusters: BTreeMap<u64, Vec<u8>>,
	next_record_number: u64,
}

impl NtfsVolume {
	pub fn new(bytes_per_sector: usize, sectors_per_cluster: usize) -> Self {
		let mut vol = Self {
			bytes_per_sector,
			sectors_per_cluster,
			records: BTreeMap::new(),
			dir_index: BTreeMap::new(),
			clusters: BTreeMap::new(),
			next_record_number: NTFS_FIRST_USER_RECORD,
		};
		let root = MftRecord {
			header: MftRecordHeader {
				usa_offset: 48,
				usa_count: 3,
				lsn: 0,
				sequence_number: 5,
				hard_link_count: 1,
				first_attr_offset: 56,
				flags: MFT_FLAG_IN_USE | MFT_FLAG_DIRECTORY,
				used_size: 56,
				allocated_size: 1024,
				base_record: 0,
				next_attr_id: 0,
				record_number: NTFS_ROOT_DIR_RECORD as u32,
			},
			standard_info: Some(StandardInfo {
				file_attributes: FileAttributes::DIRECTORY,
				..StandardInfo::default()
			}),
			file_names: vec![FileNameAttr {
				parent_record: NTFS_ROOT_DIR_RECORD,
				parent_sequence: 5,
				creation_time: 0,
				modified_time: 0,
				allocated_size: 0,
				real_size: 0,
				flags: FileAttributes::DIRECTORY.bits(),
				namespace: FILE_NAME_NAMESPACE_WIN32_AND_DOS,
				name: String::from("."),
			}],
			data_streams: Vec::new(),
			reparse_point: None,
		};
		vol.records.insert(NTFS_ROOT_DIR_RECORD, root);
		vol.dir_index.insert(NTFS_ROOT_DIR_RECORD, BTreeMap::new());
		vol
	}

	pub fn cluster_size(&self) -> usize {
		self.bytes_per_sector * self.sectors_per_cluster
	}

	/// Writes raw cluster bytes into the backing store (used for non-resident `$DATA`).
	pub fn write_cluster(&mut self, lcn: u64, data: Vec<u8>) -> Result<(), FsError> {
		if data.len() != self.cluster_size() {
			return Err(FsError::InvalidParameter);
		}
		self.clusters.insert(lcn, data);
		Ok(())
	}

	/// Parses an on-disk MFT record, verifies its USA fixup, and indexes it into
	/// the volume's directory tree.
	pub fn ingest_raw_mft_record(&mut self, raw: &[u8]) -> Result<u64, FsError> {
		let rec = parse_mft_record(raw, self.bytes_per_sector)?;
		let rec_num = rec.header.record_number as u64;
		if rec.is_in_use() {
			for fn_attr in &rec.file_names {
				if rec_num != NTFS_ROOT_DIR_RECORD {
					let key = fold_case(&fn_attr.name);
					self.dir_index
						.entry(fn_attr.parent_record)
						.or_default()
						.insert(key, rec_num);
				}
			}
			if rec.is_directory() {
				self.dir_index.entry(rec_num).or_default();
			}
		}
		if rec_num >= self.next_record_number {
			self.next_record_number = rec_num + 1;
		}
		self.records.insert(rec_num, rec);
		Ok(rec_num)
	}

	pub fn get_record(&self, record_number: u64) -> Option<&MftRecord> {
		self.records.get(&record_number)
	}

	/// Case-insensitive path lookup, returning `(mft_record_number, stream_name)`.
	pub fn lookup_path(&self, path: &str) -> Result<(u64, String), FsError> {
		let (file_part, stream_part) = split_ads_path(path)?;
		let mut current = NTFS_ROOT_DIR_RECORD;
		for comp in file_part.split(['\\', '/']).filter(|s| !s.is_empty()) {
			if comp == "." {
				continue;
			}
			let rec = self.records.get(&current).ok_or(FsError::NotFound)?;
			if !rec.is_directory() {
				return Err(FsError::NotADirectory);
			}
			let idx = self.dir_index.get(&current).ok_or(FsError::NotFound)?;
			let key = fold_case(comp);
			current = *idx.get(&key).ok_or(FsError::NotFound)?;
		}
		Ok((current, String::from(stream_part)))
	}

	fn split_parent_and_leaf<'a>(&self, path: &'a str) -> Result<(u64, &'a str), FsError> {
		let (file_part, stream_part) = split_ads_path(path)?;
		if !stream_part.is_empty() {
			return Err(FsError::InvalidName);
		}
		let comps: Vec<&str> = file_part
			.split(['\\', '/'])
			.filter(|s| !s.is_empty() && *s != ".")
			.collect();
		let Some((&leaf, parents)) = comps.split_last() else {
			return Err(FsError::InvalidName);
		};
		let mut current = NTFS_ROOT_DIR_RECORD;
		for comp in parents {
			let rec = self.records.get(&current).ok_or(FsError::NotFound)?;
			if !rec.is_directory() {
				return Err(FsError::NotADirectory);
			}
			let idx = self.dir_index.get(&current).ok_or(FsError::NotFound)?;
			current = *idx.get(&fold_case(comp)).ok_or(FsError::NotFound)?;
		}
		let parent_rec = self.records.get(&current).ok_or(FsError::NotFound)?;
		if !parent_rec.is_directory() {
			return Err(FsError::NotADirectory);
		}
		Ok((current, leaf))
	}

	/// Creates a directory at `path`.
	pub fn create_directory(&mut self, path: &str) -> Result<u64, FsError> {
		let (parent_id, name) = self.split_parent_and_leaf(path)?;
		let key = fold_case(name);
		if self
			.dir_index
			.get(&parent_id)
			.is_some_and(|idx| idx.contains_key(&key))
		{
			return Err(FsError::AlreadyExists);
		}
		let rec_num = self.next_record_number;
		self.next_record_number += 1;
		let rec = MftRecord {
			header: MftRecordHeader {
				usa_offset: 48,
				usa_count: 3,
				lsn: 0,
				sequence_number: 1,
				hard_link_count: 1,
				first_attr_offset: 56,
				flags: MFT_FLAG_IN_USE | MFT_FLAG_DIRECTORY,
				used_size: 56,
				allocated_size: 1024,
				base_record: 0,
				next_attr_id: 0,
				record_number: rec_num as u32,
			},
			standard_info: Some(StandardInfo {
				file_attributes: FileAttributes::DIRECTORY,
				..StandardInfo::default()
			}),
			file_names: vec![FileNameAttr {
				parent_record: parent_id,
				parent_sequence: 1,
				creation_time: 0,
				modified_time: 0,
				allocated_size: 0,
				real_size: 0,
				flags: FileAttributes::DIRECTORY.bits(),
				namespace: FILE_NAME_NAMESPACE_WIN32,
				name: String::from(name),
			}],
			data_streams: Vec::new(),
			reparse_point: None,
		};
		self.records.insert(rec_num, rec);
		self.dir_index.entry(parent_id).or_default().insert(key, rec_num);
		self.dir_index.insert(rec_num, BTreeMap::new());
		Ok(rec_num)
	}

	/// Creates a regular file at `path` with initial default `$DATA` bytes.
	pub fn create_file(&mut self, path: &str, data: &[u8]) -> Result<u64, FsError> {
		let (parent_id, name) = self.split_parent_and_leaf(path)?;
		let key = fold_case(name);
		if self
			.dir_index
			.get(&parent_id)
			.is_some_and(|idx| idx.contains_key(&key))
		{
			return Err(FsError::AlreadyExists);
		}
		let rec_num = self.next_record_number;
		self.next_record_number += 1;
		let rec = MftRecord {
			header: MftRecordHeader {
				usa_offset: 48,
				usa_count: 3,
				lsn: 0,
				sequence_number: 1,
				hard_link_count: 1,
				first_attr_offset: 56,
				flags: MFT_FLAG_IN_USE,
				used_size: 56,
				allocated_size: 1024,
				base_record: 0,
				next_attr_id: 0,
				record_number: rec_num as u32,
			},
			standard_info: Some(StandardInfo {
				file_attributes: FileAttributes::ARCHIVE,
				..StandardInfo::default()
			}),
			file_names: vec![FileNameAttr {
				parent_record: parent_id,
				parent_sequence: 1,
				creation_time: 0,
				modified_time: 0,
				allocated_size: data.len() as u64,
				real_size: data.len() as u64,
				flags: FileAttributes::ARCHIVE.bits(),
				namespace: FILE_NAME_NAMESPACE_WIN32,
				name: String::from(name),
			}],
			data_streams: vec![DataAttr {
				stream_name: String::new(),
				content: DataContent::Resident(data.to_vec()),
			}],
			reparse_point: None,
		};
		self.records.insert(rec_num, rec);
		self.dir_index.entry(parent_id).or_default().insert(key, rec_num);
		Ok(rec_num)
	}

	/// Writes to the default stream (`"file.txt"`) or an Alternate Data Stream
	/// (`"file.txt:Zone.Identifier"`). Creates the named stream if absent.
	pub fn write_stream(&mut self, path: &str, data: &[u8]) -> Result<(), FsError> {
		let (rec_num, stream_name) = self.lookup_path(path)?;
		let rec = self.records.get_mut(&rec_num).ok_or(FsError::NotFound)?;
		if let Some(existing) = rec.find_stream_mut(&stream_name) {
			existing.content = DataContent::Resident(data.to_vec());
		} else {
			rec.data_streams.push(DataAttr {
				stream_name: stream_name.clone(),
				content: DataContent::Resident(data.to_vec()),
			});
		}
		if stream_name.is_empty() {
			for fn_attr in &mut rec.file_names {
				fn_attr.real_size = data.len() as u64;
				fn_attr.allocated_size = data.len() as u64;
			}
		}
		Ok(())
	}

	/// Reads the default stream or an Alternate Data Stream (`file.txt:Zone.Identifier`),
	/// supporting both resident `$DATA` and non-resident data runs backed by clusters.
	pub fn read_stream(&self, path: &str) -> Result<Vec<u8>, FsError> {
		let (rec_num, stream_name) = self.lookup_path(path)?;
		let rec = self.records.get(&rec_num).ok_or(FsError::NotFound)?;
		let stream = rec.find_stream(&stream_name).ok_or(FsError::NotFound)?;
		match &stream.content {
			DataContent::Resident(bytes) => Ok(bytes.clone()),
			DataContent::NonResident {
				real_size, runs, ..
			} => {
				let cs = self.cluster_size();
				let mut out = Vec::with_capacity(*real_size as usize);
				for run in runs {
					for i in 0..run.cluster_count {
						if out.len() as u64 >= *real_size {
							break;
						}
						match run.lcn {
							None => out.resize(out.len() + cs, 0),
							Some(base_lcn) => {
								let cluster = self
									.clusters
									.get(&(base_lcn + i))
									.ok_or(FsError::CorruptData)?;
								out.extend_from_slice(cluster);
							}
						}
					}
				}
				out.truncate(*real_size as usize);
				Ok(out)
			}
		}
	}

	/// Lists all `$DATA` stream names on a file (empty string `""` for default stream).
	pub fn list_streams(&self, path: &str) -> Result<Vec<String>, FsError> {
		let (rec_num, _) = self.lookup_path(path)?;
		let rec = self.records.get(&rec_num).ok_or(FsError::NotFound)?;
		Ok(rec
			.data_streams
			.iter()
			.map(|d| d.stream_name.clone())
			.collect())
	}

	/// Attaches a `$REPARSE_POINT` attribute (symlink or mount-point junction)
	/// and sets `FileAttributes::REPARSE_POINT`.
	pub fn set_reparse_point(
		&mut self,
		path: &str,
		reparse: ReparsePointData,
	) -> Result<(), FsError> {
		let (rec_num, stream_name) = self.lookup_path(path)?;
		if !stream_name.is_empty() {
			return Err(FsError::InvalidParameter);
		}
		let rec = self.records.get_mut(&rec_num).ok_or(FsError::NotFound)?;
		rec.reparse_point = Some(reparse);
		if let Some(si) = &mut rec.standard_info {
			si.file_attributes.insert(FileAttributes::REPARSE_POINT);
		}
		Ok(())
	}

	/// Reads the `$REPARSE_POINT` metadata for `path`.
	pub fn get_reparse_point(&self, path: &str) -> Result<&ReparsePointData, FsError> {
		let (rec_num, _) = self.lookup_path(path)?;
		let rec = self.records.get(&rec_num).ok_or(FsError::NotFound)?;
		rec.reparse_point.as_ref().ok_or(FsError::NotFound)
	}

	/// Lists directory entries at `path` using the common `DirEntry` representation.
	pub fn list_directory(&self, path: &str) -> Result<Vec<DirEntry>, FsError> {
		let (dir_id, stream) = self.lookup_path(path)?;
		if !stream.is_empty() {
			return Err(FsError::NotADirectory);
		}
		let dir_rec = self.records.get(&dir_id).ok_or(FsError::NotFound)?;
		if !dir_rec.is_directory() {
			return Err(FsError::NotADirectory);
		}
		let idx = self.dir_index.get(&dir_id).ok_or(FsError::NotFound)?;
		let mut entries = Vec::new();
		for &child_id in idx.values() {
			let Some(child) = self.records.get(&child_id) else {
				continue;
			};
			let Some(fn_attr) = child.primary_name() else {
				continue;
			};
			let attrs = child
				.standard_info
				.as_ref()
				.map(|s| s.file_attributes)
				.unwrap_or_else(|| FileAttributes::new(fn_attr.flags));
			let size = child
				.find_stream("")
				.map(|d| match &d.content {
					DataContent::Resident(b) => b.len() as u64,
					DataContent::NonResident { real_size, .. } => *real_size,
				})
				.unwrap_or(fn_attr.real_size);
			entries.push(DirEntry {
				name: fn_attr.name.clone(),
				short_name: child
					.file_names
					.iter()
					.find(|f| f.namespace == FILE_NAME_NAMESPACE_DOS)
					.map(|f| f.name.clone()),
				attributes: attrs,
				size,
				file_id: child_id,
				creation_time: fn_attr.creation_time,
				modified_time: fn_attr.modified_time,
			});
		}
		Ok(entries)
	}
}

fn fold_case(s: &str) -> String {
	s.chars().map(|c| c.to_ascii_uppercase()).collect()
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn mft_usa_fixup_roundtrip_and_torn_write_detection() {
		let rec = MftRecord {
			header: MftRecordHeader {
				usa_offset: 48,
				usa_count: 3,
				lsn: 0x1122_3344_5566_7788,
				sequence_number: 7,
				hard_link_count: 1,
				first_attr_offset: 56,
				flags: MFT_FLAG_IN_USE,
				used_size: 0,
				allocated_size: 1024,
				base_record: 0,
				next_attr_id: 0,
				record_number: 42,
			},
			standard_info: Some(StandardInfo {
				creation_time: 100,
				modified_time: 200,
				mft_modified_time: 200,
				access_time: 300,
				file_attributes: FileAttributes::ARCHIVE,
			}),
			file_names: vec![FileNameAttr {
				parent_record: NTFS_ROOT_DIR_RECORD,
				parent_sequence: 5,
				creation_time: 100,
				modified_time: 200,
				allocated_size: 11,
				real_size: 11,
				flags: FileAttributes::ARCHIVE.bits(),
				namespace: FILE_NAME_NAMESPACE_WIN32,
				name: String::from("Report.txt"),
			}],
			data_streams: vec![
				DataAttr {
					stream_name: String::new(),
					content: DataContent::Resident(b"hello world".to_vec()),
				},
				DataAttr {
					stream_name: String::from("Zone.Identifier"),
					content: DataContent::Resident(b"[ZoneTransfer]\r\nZoneId=3\r\n".to_vec()),
				},
			],
			reparse_point: None,
		};

		let raw = build_mft_record(&rec, 1024, 512, 0xBEEF).unwrap();
		// Both sector tails must carry the USN 0xBEEF.
		assert_eq!(&raw[510..512], &0xBEEFu16.to_le_bytes());
		assert_eq!(&raw[1022..1024], &0xBEEFu16.to_le_bytes());

		let parsed = parse_mft_record(&raw, 512).unwrap();
		assert_eq!(parsed.header.record_number, 42);
		assert_eq!(parsed.primary_name().unwrap().name, "Report.txt");
		assert_eq!(
			parsed.find_stream("").unwrap().content,
			DataContent::Resident(b"hello world".to_vec())
		);
		assert_eq!(
			parsed.find_stream("zone.identifier").unwrap().content,
			DataContent::Resident(b"[ZoneTransfer]\r\nZoneId=3\r\n".to_vec())
		);

		// Corrupt second sector tail to simulate a torn write.
		let mut torn = raw;
		torn[1022] ^= 0xFF;
		assert_eq!(parse_mft_record(&torn, 512), Err(FsError::CorruptData));
	}

	#[test]
	fn ntfs_data_run_decoder_signed_deltas_and_sparse() {
		let runs = vec![
			DataRun {
				lcn: Some(100),
				cluster_count: 3,
			},
			DataRun {
				lcn: None,
				cluster_count: 2,
			},
			DataRun {
				lcn: Some(50),
				cluster_count: 4,
			},
			DataRun {
				lcn: Some(0x1_2345),
				cluster_count: 1,
			},
		];
		let encoded = encode_data_runs(&runs);
		let decoded = decode_data_runs(&encoded).unwrap();
		assert_eq!(decoded, runs);
	}

	#[test]
	fn ntfs_non_resident_read_ads_reparse_and_case_insensitive_lookup() {
		let mut vol = NtfsVolume::new(512, 1); // 512-byte clusters for compact test
		vol.create_directory("\\Users").unwrap();
		vol.create_directory("\\Users\\Vida").unwrap();
		vol.create_file("\\Users\\Vida\\Notes.txt", b"main payload")
			.unwrap();
		vol.write_stream(
			"\\users\\VIDA\\notes.txt:Zone.Identifier",
			b"[ZoneTransfer]\nZoneId=3",
		)
		.unwrap();

		assert_eq!(
			vol.read_stream("/USERS/vida/NOTES.TXT").unwrap(),
			b"main payload"
		);
		assert_eq!(
			vol.read_stream("\\Users\\Vida\\Notes.txt:zone.identifier")
				.unwrap(),
			b"[ZoneTransfer]\nZoneId=3"
		);
		let streams = vol.list_streams("\\users\\vida\\notes.txt").unwrap();
		assert_eq!(streams.len(), 2);

		// Reparse point symlink + on-disk round-trip.
		vol.create_file("\\Users\\Vida\\Link.txt", b"").unwrap();
		let symlink = ReparsePointData::SymLink {
			substitute_name: String::from("\\??\\C:\\Users\\Vida\\Notes.txt"),
			print_name: String::from("C:\\Users\\Vida\\Notes.txt"),
			relative: false,
		};
		vol.set_reparse_point("\\Users\\Vida\\Link.txt", symlink.clone())
			.unwrap();
		assert_eq!(
			vol.get_reparse_point("\\users\\vida\\link.txt").unwrap(),
			&symlink
		);

		// Round-trip a non-resident MFT record with a sparse gap through on-disk bytes.
		let mut c10 = vec![0u8; 512];
		c10[..5].copy_from_slice(b"HELLO");
		let mut c20 = vec![0u8; 512];
		c20[..5].copy_from_slice(b"WORLD");
		vol.write_cluster(10, c10).unwrap();
		vol.write_cluster(20, c20).unwrap();

		let (dir_id, _) = vol.lookup_path("\\Users\\Vida").unwrap();
		let nr_rec = MftRecord {
			header: MftRecordHeader {
				usa_offset: 48,
				usa_count: 3,
				lsn: 1,
				sequence_number: 1,
				hard_link_count: 1,
				first_attr_offset: 56,
				flags: MFT_FLAG_IN_USE,
				used_size: 0,
				allocated_size: 1024,
				base_record: 0,
				next_attr_id: 0,
				record_number: 100,
			},
			standard_info: Some(StandardInfo {
				file_attributes: FileAttributes::SPARSE_FILE,
				..StandardInfo::default()
			}),
			file_names: vec![FileNameAttr {
				parent_record: dir_id,
				parent_sequence: 1,
				creation_time: 0,
				modified_time: 0,
				allocated_size: 1536,
				real_size: 1029,
				flags: FileAttributes::SPARSE_FILE.bits(),
				namespace: FILE_NAME_NAMESPACE_WIN32,
				name: String::from("BigSparse.bin"),
			}],
			data_streams: vec![DataAttr {
				stream_name: String::new(),
				content: DataContent::NonResident {
					allocated_size: 1536,
					real_size: 1029,
					runs: vec![
						DataRun {
							lcn: Some(10),
							cluster_count: 1,
						},
						DataRun {
							lcn: None,
							cluster_count: 1,
						},
						DataRun {
							lcn: Some(20),
							cluster_count: 1,
						},
					],
				},
			}],
			reparse_point: None,
		};
		let raw_nr = build_mft_record(&nr_rec, 1024, 512, 0x0042).unwrap();
		vol.ingest_raw_mft_record(&raw_nr).unwrap();

		let data = vol.read_stream("\\users\\vida\\bigsparse.bin").unwrap();
		assert_eq!(data.len(), 1029);
		assert_eq!(&data[0..5], b"HELLO");
		assert!(data[512..1024].iter().all(|&b| b == 0));
		assert_eq!(&data[1024..1029], b"WORLD");

		let listing = vol.list_directory("\\Users\\Vida").unwrap();
		assert_eq!(listing.len(), 3);
	}
}
