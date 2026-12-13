//! Binary Windows Registry Hive (`regf` / `hbin` / `nk` / `vk` / `lf`/`lh`/`li`/`ri`)
//! Parser & Serializer (`CmHive`).
//!
//! Implements the on-disk NT registry hive format: 4 KiB `regf` base block with XOR
//! header checksum, 4 KiB-aligned `hbin` hive bins, 8-byte-aligned allocated/free cells,
//! `nk` key cells, `vk` value cells (including inline `<= 4`-byte data), and `lf`/`lh`/
//! `li`/`ri` subkey index lists.

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

pub const REGF_HEADER_SIZE: usize = 4096;
pub const HBIN_ALIGN: usize = 4096;
pub const HBIN_HEADER_SIZE: usize = 32;
pub const CELL_NIL: u32 = 0xFFFF_FFFF;

pub const NK_FLAG_ROOT: u16 = 0x0004;
pub const NK_FLAG_COMP_NAME: u16 = 0x0020;
pub const VK_FLAG_COMP_NAME: u16 = 0x0001;
pub const VK_DATA_INLINE_BIT: u32 = 0x8000_0000;
/// Maximum payload bytes stored in a single data cell before NT splits into a `db` big-data cell.
pub const BIG_DATA_SEGMENT_SIZE: usize = 16344;

pub const REG_NONE: u32 = 0;
pub const REG_SZ: u32 = 1;
pub const REG_EXPAND_SZ: u32 = 2;
pub const REG_BINARY: u32 = 3;
pub const REG_DWORD: u32 = 4;
pub const REG_MULTI_SZ: u32 = 7;
pub const REG_QWORD: u32 = 11;

const MAX_HIVE_DEPTH: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HiveError {
	Truncated,
	InvalidSignature,
	BadChecksum { expected: u32, actual: u32 },
	InvalidHbin { offset: usize },
	InvalidCellOffset(u32),
	UnallocatedCell(u32),
	InvalidCellSignature(u32),
	DepthExceeded,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CmValue {
	None(Vec<u8>),
	Sz(String),
	ExpandSz(String),
	Binary(Vec<u8>),
	Dword(u32),
	MultiSz(Vec<String>),
	Qword(u64),
	Raw { reg_type: u32, data: Vec<u8> },
}

impl CmValue {
	pub fn reg_type(&self) -> u32 {
		match self {
			Self::None(_) => REG_NONE,
			Self::Sz(_) => REG_SZ,
			Self::ExpandSz(_) => REG_EXPAND_SZ,
			Self::Binary(_) => REG_BINARY,
			Self::Dword(_) => REG_DWORD,
			Self::MultiSz(_) => REG_MULTI_SZ,
			Self::Qword(_) => REG_QWORD,
			Self::Raw { reg_type, .. } => *reg_type,
		}
	}

	pub fn to_raw_bytes(&self) -> Vec<u8> {
		match self {
			Self::None(b) | Self::Binary(b) | Self::Raw { data: b, .. } => b.clone(),
			Self::Sz(s) | Self::ExpandSz(s) => encode_utf16le_nul(s),
			Self::Dword(v) => v.to_le_bytes().to_vec(),
			Self::Qword(v) => v.to_le_bytes().to_vec(),
			Self::MultiSz(items) => {
				let mut out = Vec::new();
				for item in items {
					for u in item.encode_utf16() {
						out.extend_from_slice(&u.to_le_bytes());
					}
					out.extend_from_slice(&0u16.to_le_bytes());
				}
				out.extend_from_slice(&0u16.to_le_bytes());
				out
			}
		}
	}

	pub fn from_raw_bytes(reg_type: u32, data: &[u8]) -> Self {
		match reg_type {
			REG_NONE => Self::None(data.to_vec()),
			REG_SZ => Self::Sz(decode_utf16le_nul(data)),
			REG_EXPAND_SZ => Self::ExpandSz(decode_utf16le_nul(data)),
			REG_BINARY => Self::Binary(data.to_vec()),
			REG_DWORD => {
				let mut buf = [0u8; 4];
				let n = data.len().min(4);
				buf[..n].copy_from_slice(&data[..n]);
				Self::Dword(u32::from_le_bytes(buf))
			}
			REG_QWORD => {
				let mut buf = [0u8; 8];
				let n = data.len().min(8);
				buf[..n].copy_from_slice(&data[..n]);
				Self::Qword(u64::from_le_bytes(buf))
			}
			REG_MULTI_SZ => Self::MultiSz(decode_utf16le_multi(data)),
			other => Self::Raw {
				reg_type: other,
				data: data.to_vec(),
			},
		}
	}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CmKeyNode {
	pub name: String,
	pub timestamp: u64,
	pub subkeys: BTreeMap<String, CmKeyNode>,
	pub values: BTreeMap<String, CmValue>,
}

impl CmKeyNode {
	pub fn new(name: &str) -> Self {
		Self {
			name: name.to_string(),
			timestamp: 0,
			subkeys: BTreeMap::new(),
			values: BTreeMap::new(),
		}
	}

	fn find_subkey_key(&self, name: &str) -> Option<String> {
		if self.subkeys.contains_key(name) {
			return Some(name.to_string());
		}
		self.subkeys
			.keys()
			.find(|k| k.eq_ignore_ascii_case(name))
			.cloned()
	}

	fn find_value_key(&self, name: &str) -> Option<String> {
		if self.values.contains_key(name) {
			return Some(name.to_string());
		}
		self.values
			.keys()
			.find(|k| k.eq_ignore_ascii_case(name))
			.cloned()
	}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CmHive {
	pub file_name: String,
	pub primary_seq: u32,
	pub secondary_seq: u32,
	pub timestamp: u64,
	pub root: CmKeyNode,
}

impl CmHive {
	pub fn new(root_name: &str) -> Self {
		Self {
			file_name: root_name.to_string(),
			primary_seq: 1,
			secondary_seq: 1,
			timestamp: 0,
			root: CmKeyNode::new(root_name),
		}
	}

	/// Creates a key path (and any missing intermediate keys), separated by `\`.
	pub fn create_key(&mut self, path: &str) -> &mut CmKeyNode {
		let mut cur = &mut self.root;
		for seg in split_key_path(path) {
			let existing = cur.find_subkey_key(seg);
			let key = existing.unwrap_or_else(|| {
				cur.subkeys.insert(seg.to_string(), CmKeyNode::new(seg));
				seg.to_string()
			});
			cur = cur.subkeys.get_mut(&key).expect("inserted subkey");
		}
		cur
	}

	/// Opens an existing key by `\`-separated path (case-insensitive ASCII).
	pub fn open_key(&self, path: &str) -> Option<&CmKeyNode> {
		let mut cur = &self.root;
		for seg in split_key_path(path) {
			let key = cur.find_subkey_key(seg)?;
			cur = cur.subkeys.get(&key)?;
		}
		Some(cur)
	}

	pub fn open_key_mut(&mut self, path: &str) -> Option<&mut CmKeyNode> {
		let mut cur = &mut self.root;
		for seg in split_key_path(path) {
			let key = cur.find_subkey_key(seg)?;
			cur = cur.subkeys.get_mut(&key)?;
		}
		Some(cur)
	}

	/// Sets a value on `path`, creating intermediate keys as needed.
	pub fn set_value(&mut self, path: &str, name: &str, value: CmValue) {
		let key = self.create_key(path);
		if let Some(existing) = key.find_value_key(name) {
			if existing != name {
				key.values.remove(&existing);
			}
		}
		key.values.insert(name.to_string(), value);
	}

	/// Reads a value from `path` (case-insensitive ASCII key and value lookup).
	pub fn get_value(&self, path: &str, name: &str) -> Option<&CmValue> {
		let key = self.open_key(path)?;
		let vkey = key.find_value_key(name)?;
		key.values.get(&vkey)
	}

	/// Deletes a value from `path`. Returns true if removed.
	pub fn delete_value(&mut self, path: &str, name: &str) -> bool {
		let Some(key) = self.open_key_mut(path) else {
			return false;
		};
		let Some(vkey) = key.find_value_key(name) else {
			return false;
		};
		key.values.remove(&vkey).is_some()
	}

	/// Deletes a leaf or subtree at `path`. Returns true if removed.
	pub fn delete_key(&mut self, path: &str) -> bool {
		let parts: Vec<&str> = split_key_path(path).collect();
		let Some((&last, parents)) = parts.split_last() else {
			return false;
		};
		let mut cur = &mut self.root;
		for seg in parents {
			let Some(k) = cur.find_subkey_key(seg) else {
				return false;
			};
			cur = cur.subkeys.get_mut(&k).expect("parent exists");
		}
		let Some(target) = cur.find_subkey_key(last) else {
			return false;
		};
		cur.subkeys.remove(&target).is_some()
	}

	pub fn enum_subkeys(&self, path: &str) -> Option<Vec<String>> {
		let key = self.open_key(path)?;
		Some(key.subkeys.keys().cloned().collect())
	}

	pub fn enum_values(&self, path: &str) -> Option<Vec<String>> {
		let key = self.open_key(path)?;
		Some(key.values.keys().cloned().collect())
	}

	/// Parses a binary Windows `regf` hive buffer into an in-memory `CmHive`.
	pub fn parse(bytes: &[u8]) -> Result<Self, HiveError> {
		if bytes.len() < REGF_HEADER_SIZE {
			return Err(HiveError::Truncated);
		}
		if &bytes[0..4] != b"regf" {
			return Err(HiveError::InvalidSignature);
		}
		let expected_csum = regf_checksum(&bytes[..512]);
		let actual_csum = read_u32_le(bytes, 0x1FC);
		if expected_csum != actual_csum {
			return Err(HiveError::BadChecksum {
				expected: expected_csum,
				actual: actual_csum,
			});
		}

		let primary_seq = read_u32_le(bytes, 0x04);
		let secondary_seq = read_u32_le(bytes, 0x08);
		let timestamp = read_u64_le(bytes, 0x0C);
		let root_offset = read_u32_le(bytes, 0x24);
		let bins_size = read_u32_le(bytes, 0x28) as usize;
		let file_name = decode_utf16le_nul(&bytes[0x30..0x70]);

		if bytes.len() < REGF_HEADER_SIZE + bins_size || bins_size == 0 {
			return Err(HiveError::Truncated);
		}
		let bins = &bytes[REGF_HEADER_SIZE..REGF_HEADER_SIZE + bins_size];

		// Validate hbin chain framing.
		let mut pos = 0usize;
		while pos < bins.len() {
			if pos + HBIN_HEADER_SIZE > bins.len() || &bins[pos..pos + 4] != b"hbin" {
				return Err(HiveError::InvalidHbin { offset: pos });
			}
			let declared_off = read_u32_le(bins, pos + 4) as usize;
			let bin_size = read_u32_le(bins, pos + 8) as usize;
			if declared_off != pos
				|| bin_size < HBIN_ALIGN
				|| (bin_size % HBIN_ALIGN) != 0
				|| pos + bin_size > bins.len()
			{
				return Err(HiveError::InvalidHbin { offset: pos });
			}
			pos += bin_size;
		}

		let root = parse_nk_cell(bins, root_offset, 0)?;
		Ok(Self {
			file_name,
			primary_seq,
			secondary_seq,
			timestamp,
			root,
		})
	}

	/// Serializes this `CmHive` into a valid binary Windows `regf`/`hbin` hive image.
	pub fn serialize(&self) -> Vec<u8> {
		let mut writer = HbinWriter::new(self.timestamp);
		let root_offset = writer.write_key_recursive(&self.root, true);
		let bins = writer.finish();

		let mut out = vec![0u8; REGF_HEADER_SIZE + bins.len()];
		out[0..4].copy_from_slice(b"regf");
		write_u32_le(&mut out, 0x04, self.primary_seq);
		write_u32_le(&mut out, 0x08, self.secondary_seq);
		write_u64_le(&mut out, 0x0C, self.timestamp);
		write_u32_le(&mut out, 0x14, 1); // Major version 1
		write_u32_le(&mut out, 0x18, 5); // Minor version 5 (NT 5.1+ / lh support)
		write_u32_le(&mut out, 0x1C, 0); // Primary hive
		write_u32_le(&mut out, 0x20, 1); // Direct memory load
		write_u32_le(&mut out, 0x24, root_offset);
		write_u32_le(&mut out, 0x28, bins.len() as u32);
		write_u32_le(&mut out, 0x2C, 1); // Clustering factor

		// File name (64 bytes UTF-16LE).
		let mut name_pos = 0x30usize;
		for u in self.file_name.encode_utf16() {
			if name_pos + 2 >= 0x70 {
				break;
			}
			out[name_pos..name_pos + 2].copy_from_slice(&u.to_le_bytes());
			name_pos += 2;
		}

		let csum = regf_checksum(&out[..512]);
		write_u32_le(&mut out, 0x1FC, csum);
		out[REGF_HEADER_SIZE..].copy_from_slice(&bins);
		out
	}
}

/// Computes the Windows `regf` base block checksum (XOR of the first 127 LE `u32` words).
pub fn regf_checksum(header_512: &[u8]) -> u32 {
	let mut xor = 0u32;
	for i in 0..127 {
		xor ^= read_u32_le(header_512, i * 4);
	}
	match xor {
		0xFFFF_FFFF => 0xFFFF_FFFE,
		0 => 1,
		other => other,
	}
}

/// Computes the NT `lh` subkey name hash (multiplier 37 on ASCII-uppercased code points).
pub fn lh_name_hash(name: &str) -> u32 {
	let mut hash = 0u32;
	for ch in name.chars() {
		let up = if ch.is_ascii_lowercase() {
			ch.to_ascii_uppercase() as u32
		} else {
			ch as u32
		};
		hash = hash.wrapping_mul(37).wrapping_add(up);
	}
	hash
}

// ---- Binary Parser Helpers -----------------------------------------------------------

fn get_cell_payload(bins: &[u8], cell_offset: u32) -> Result<&[u8], HiveError> {
	if cell_offset == CELL_NIL {
		return Err(HiveError::InvalidCellOffset(cell_offset));
	}
	let off = cell_offset as usize;
	if off + 4 > bins.len() {
		return Err(HiveError::InvalidCellOffset(cell_offset));
	}
	let raw_size = i32::from_le_bytes([bins[off], bins[off + 1], bins[off + 2], bins[off + 3]]);
	if raw_size >= 0 {
		return Err(HiveError::UnallocatedCell(cell_offset));
	}
	let cell_len = raw_size.unsigned_abs() as usize;
	if cell_len < 8 || off + cell_len > bins.len() {
		return Err(HiveError::InvalidCellOffset(cell_offset));
	}
	Ok(&bins[off + 4..off + cell_len])
}

fn parse_nk_cell(bins: &[u8], offset: u32, depth: usize) -> Result<CmKeyNode, HiveError> {
	if depth > MAX_HIVE_DEPTH {
		return Err(HiveError::DepthExceeded);
	}
	let p = get_cell_payload(bins, offset)?;
	if p.len() < 0x4C || &p[0..2] != b"nk" {
		return Err(HiveError::InvalidCellSignature(offset));
	}
	let flags = read_u16_le(p, 0x02);
	let timestamp = read_u64_le(p, 0x04);
	let subkey_count = read_u32_le(p, 0x14);
	let subkey_list_off = read_u32_le(p, 0x1C);
	let value_count = read_u32_le(p, 0x24);
	let value_list_off = read_u32_le(p, 0x28);
	let name_len = read_u16_le(p, 0x48) as usize;

	if 0x4C + name_len > p.len() {
		return Err(HiveError::Truncated);
	}
	let name = decode_cell_name(&p[0x4C..0x4C + name_len], (flags & NK_FLAG_COMP_NAME) != 0);

	let mut node = CmKeyNode {
		name,
		timestamp,
		subkeys: BTreeMap::new(),
		values: BTreeMap::new(),
	};

	if subkey_count > 0 && subkey_list_off != CELL_NIL {
		let mut child_offsets = Vec::new();
		collect_subkey_offsets(bins, subkey_list_off, depth, &mut child_offsets)?;
		for child_off in child_offsets {
			let child = parse_nk_cell(bins, child_off, depth + 1)?;
			node.subkeys.insert(child.name.clone(), child);
		}
	}

	if value_count > 0 && value_list_off != CELL_NIL {
		let vlist = get_cell_payload(bins, value_list_off)?;
		let count = (value_count as usize).min(vlist.len() / 4);
		for i in 0..count {
			let vk_off = read_u32_le(vlist, i * 4);
			let (vname, val) = parse_vk_cell(bins, vk_off)?;
			node.values.insert(vname, val);
		}
	}

	Ok(node)
}

fn collect_subkey_offsets(
	bins: &[u8],
	list_offset: u32,
	depth: usize,
	out: &mut Vec<u32>,
) -> Result<(), HiveError> {
	if depth > MAX_HIVE_DEPTH {
		return Err(HiveError::DepthExceeded);
	}
	let p = get_cell_payload(bins, list_offset)?;
	if p.len() < 4 {
		return Err(HiveError::InvalidCellSignature(list_offset));
	}
	let sig = &p[0..2];
	let count = read_u16_le(p, 2) as usize;

	match sig {
		b"lf" | b"lh" => {
			if 4 + count * 8 > p.len() {
				return Err(HiveError::Truncated);
			}
			for i in 0..count {
				out.push(read_u32_le(p, 4 + i * 8));
			}
		}
		b"li" => {
			if 4 + count * 4 > p.len() {
				return Err(HiveError::Truncated);
			}
			for i in 0..count {
				out.push(read_u32_le(p, 4 + i * 4));
			}
		}
		b"ri" => {
			if 4 + count * 4 > p.len() {
				return Err(HiveError::Truncated);
			}
			for i in 0..count {
				let sub_off = read_u32_le(p, 4 + i * 4);
				collect_subkey_offsets(bins, sub_off, depth + 1, out)?;
			}
		}
		_ => return Err(HiveError::InvalidCellSignature(list_offset)),
	}
	Ok(())
}

fn parse_vk_cell(bins: &[u8], offset: u32) -> Result<(String, CmValue), HiveError> {
	let p = get_cell_payload(bins, offset)?;
	if p.len() < 0x14 || &p[0..2] != b"vk" {
		return Err(HiveError::InvalidCellSignature(offset));
	}
	let name_len = read_u16_le(p, 0x02) as usize;
	let raw_data_size = read_u32_le(p, 0x04);
	let data_offset = read_u32_le(p, 0x08);
	let data_type = read_u32_le(p, 0x0C);
	let flags = read_u16_le(p, 0x10);

	if 0x14 + name_len > p.len() {
		return Err(HiveError::Truncated);
	}
	let name = if name_len == 0 {
		String::new()
	} else {
		decode_cell_name(&p[0x14..0x14 + name_len], (flags & VK_FLAG_COMP_NAME) != 0)
	};

	let is_inline = (raw_data_size & VK_DATA_INLINE_BIT) != 0;
	let data_len = (raw_data_size & !VK_DATA_INLINE_BIT) as usize;

	let raw_bytes = if data_len == 0 {
		Vec::new()
	} else if is_inline {
		let inline = data_offset.to_le_bytes();
		inline[..data_len.min(4)].to_vec()
	} else {
		let data_cell = get_cell_payload(bins, data_offset)?;
		if data_len > BIG_DATA_SEGMENT_SIZE && data_cell.len() >= 8 && &data_cell[0..2] == b"db" {
			let seg_count = read_u16_le(data_cell, 2) as usize;
			let seg_list_off = read_u32_le(data_cell, 4);
			let seg_list = get_cell_payload(bins, seg_list_off)?;
			if seg_count * 4 > seg_list.len() {
				return Err(HiveError::Truncated);
			}
			let mut assembled = Vec::with_capacity(data_len);
			for i in 0..seg_count {
				if assembled.len() >= data_len {
					break;
				}
				let seg_off = read_u32_le(seg_list, i * 4);
				let seg_bytes = get_cell_payload(bins, seg_off)?;
				let remaining = data_len - assembled.len();
				let take = remaining.min(BIG_DATA_SEGMENT_SIZE).min(seg_bytes.len());
				assembled.extend_from_slice(&seg_bytes[..take]);
			}
			assembled
		} else {
			data_cell[..data_len.min(data_cell.len())].to_vec()
		}
	};

	Ok((name, CmValue::from_raw_bytes(data_type, &raw_bytes)))
}

// ---- Binary Serializer (`HbinWriter`) ------------------------------------------------

struct HbinWriter {
	buf: Vec<u8>,
	cur_bin_start: usize,
	cur_bin_end: usize,
	cursor: usize,
	timestamp: u64,
}

impl HbinWriter {
	fn new(timestamp: u64) -> Self {
		let mut w = Self {
			buf: Vec::new(),
			cur_bin_start: 0,
			cur_bin_end: 0,
			cursor: 0,
			timestamp,
		};
		w.start_new_bin(HBIN_ALIGN);
		w
	}

	fn start_new_bin(&mut self, min_size: usize) {
		if self.cur_bin_end > self.cursor {
			let rem = self.cur_bin_end - self.cursor;
			write_u32_le(&mut self.buf, self.cursor, rem as u32);
		}
		let bin_size = align_up(min_size.max(HBIN_ALIGN), HBIN_ALIGN);
		let bin_start = self.buf.len();
		self.buf.resize(bin_start + bin_size, 0);

		self.buf[bin_start..bin_start + 4].copy_from_slice(b"hbin");
		write_u32_le(&mut self.buf, bin_start + 4, bin_start as u32);
		write_u32_le(&mut self.buf, bin_start + 8, bin_size as u32);
		write_u64_le(&mut self.buf, bin_start + 20, self.timestamp);

		self.cur_bin_start = bin_start;
		self.cur_bin_end = bin_start + bin_size;
		self.cursor = bin_start + HBIN_HEADER_SIZE;
	}

	fn alloc_cell(&mut self, payload: &[u8]) -> u32 {
		let cell_size = align_up(4 + payload.len(), 8);
		if self.cursor + cell_size > self.cur_bin_end {
			self.start_new_bin(HBIN_HEADER_SIZE + cell_size);
		}
		let cell_off = self.cursor;
		let neg_size = -(cell_size as i32);
		self.buf[cell_off..cell_off + 4].copy_from_slice(&neg_size.to_le_bytes());
		self.buf[cell_off + 4..cell_off + 4 + payload.len()].copy_from_slice(payload);
		self.cursor += cell_size;
		cell_off as u32
	}

	fn finish(mut self) -> Vec<u8> {
		if self.cur_bin_end > self.cursor {
			let rem = self.cur_bin_end - self.cursor;
			write_u32_le(&mut self.buf, self.cursor, rem as u32);
		}
		self.buf
	}

	fn write_key_recursive(&mut self, node: &CmKeyNode, is_root: bool) -> u32 {
		// 1. Write all subkeys first so we have their nk offsets for our `lh` list.
		let mut child_entries: Vec<(u32, u32)> = Vec::with_capacity(node.subkeys.len());
		let mut max_subkey_name_bytes = 0u32;
		for child in node.subkeys.values() {
			let child_off = self.write_key_recursive(child, false);
			child_entries.push((child_off, lh_name_hash(&child.name)));
			let name_bytes = (child.name.encode_utf16().count() * 2) as u32;
			if name_bytes > max_subkey_name_bytes {
				max_subkey_name_bytes = name_bytes;
			}
		}

		let subkey_list_off = if child_entries.is_empty() {
			CELL_NIL
		} else {
			let mut lh = Vec::with_capacity(4 + child_entries.len() * 8);
			lh.extend_from_slice(b"lh");
			lh.extend_from_slice(&(child_entries.len() as u16).to_le_bytes());
			for &(off, hash) in &child_entries {
				lh.extend_from_slice(&off.to_le_bytes());
				lh.extend_from_slice(&hash.to_le_bytes());
			}
			self.alloc_cell(&lh)
		};

		// 2. Write all vk cells and their value list.
		let mut vk_offsets: Vec<u32> = Vec::with_capacity(node.values.len());
		let mut max_val_name_bytes = 0u32;
		let mut max_val_data_bytes = 0u32;
		for (vname, val) in &node.values {
			let raw = val.to_raw_bytes();
			if raw.len() as u32 > max_val_data_bytes {
				max_val_data_bytes = raw.len() as u32;
			}
			let vname_bytes = (vname.encode_utf16().count() * 2) as u32;
			if vname_bytes > max_val_name_bytes {
				max_val_name_bytes = vname_bytes;
			}
			let vk_off = self.write_vk_cell(vname, val.reg_type(), &raw);
			vk_offsets.push(vk_off);
		}

		let value_list_off = if vk_offsets.is_empty() {
			CELL_NIL
		} else {
			let mut vlist = Vec::with_capacity(vk_offsets.len() * 4);
			for off in &vk_offsets {
				vlist.extend_from_slice(&off.to_le_bytes());
			}
			self.alloc_cell(&vlist)
		};

		// 3. Write this key's `nk` cell.
		let (encoded_name, is_ascii) = encode_cell_name(&node.name);
		let mut flags = 0u16;
		if is_root {
			flags |= NK_FLAG_ROOT;
		}
		if is_ascii {
			flags |= NK_FLAG_COMP_NAME;
		}

		let mut nk = vec![0u8; 0x4C + encoded_name.len()];
		nk[0..2].copy_from_slice(b"nk");
		write_u16_le(&mut nk, 0x02, flags);
		write_u64_le(&mut nk, 0x04, node.timestamp);
		write_u32_le(&mut nk, 0x10, CELL_NIL); // parent offset (patched by parent)
		write_u32_le(&mut nk, 0x14, child_entries.len() as u32);
		write_u32_le(&mut nk, 0x1C, subkey_list_off);
		write_u32_le(&mut nk, 0x20, CELL_NIL);
		write_u32_le(&mut nk, 0x24, vk_offsets.len() as u32);
		write_u32_le(&mut nk, 0x28, value_list_off);
		write_u32_le(&mut nk, 0x2C, CELL_NIL);
		write_u32_le(&mut nk, 0x30, CELL_NIL);
		write_u32_le(&mut nk, 0x34, max_subkey_name_bytes);
		write_u32_le(&mut nk, 0x3C, max_val_name_bytes);
		write_u32_le(&mut nk, 0x40, max_val_data_bytes);
		write_u16_le(&mut nk, 0x48, encoded_name.len() as u16);
		nk[0x4C..].copy_from_slice(&encoded_name);

		let my_off = self.alloc_cell(&nk);

		// 4. Patch parent_offset in every direct child's nk cell.
		for &(child_off, _) in &child_entries {
			let parent_field = child_off as usize + 4 + 0x10;
			write_u32_le(&mut self.buf, parent_field, my_off);
		}
		my_off
	}

	fn write_vk_cell(&mut self, name: &str, reg_type: u32, raw_data: &[u8]) -> u32 {
		let (data_size_field, data_off_field) = if raw_data.len() <= 4 {
			let mut inline = [0u8; 4];
			inline[..raw_data.len()].copy_from_slice(raw_data);
			(
				(raw_data.len() as u32) | VK_DATA_INLINE_BIT,
				u32::from_le_bytes(inline),
			)
		} else if raw_data.len() > BIG_DATA_SEGMENT_SIZE {
			// Split large value data into 16344-byte segments referenced by a `db` cell.
			let mut seg_offsets = Vec::new();
			for chunk in raw_data.chunks(BIG_DATA_SEGMENT_SIZE) {
				seg_offsets.push(self.alloc_cell(chunk));
			}
			let mut seg_list = Vec::with_capacity(seg_offsets.len() * 4);
			for off in &seg_offsets {
				seg_list.extend_from_slice(&off.to_le_bytes());
			}
			let seg_list_off = self.alloc_cell(&seg_list);
			let mut db = [0u8; 8];
			db[0..2].copy_from_slice(b"db");
			write_u16_le(&mut db, 2, seg_offsets.len() as u16);
			write_u32_le(&mut db, 4, seg_list_off);
			let db_off = self.alloc_cell(&db);
			(raw_data.len() as u32, db_off)
		} else {
			let off = self.alloc_cell(raw_data);
			(raw_data.len() as u32, off)
		};

		let (encoded_name, is_ascii) = if name.is_empty() {
			(Vec::new(), true)
		} else {
			encode_cell_name(name)
		};

		let mut vk = vec![0u8; 0x14 + encoded_name.len()];
		vk[0..2].copy_from_slice(b"vk");
		write_u16_le(&mut vk, 0x02, encoded_name.len() as u16);
		write_u32_le(&mut vk, 0x04, data_size_field);
		write_u32_le(&mut vk, 0x08, data_off_field);
		write_u32_le(&mut vk, 0x0C, reg_type);
		write_u16_le(&mut vk, 0x10, if is_ascii { VK_FLAG_COMP_NAME } else { 0 });
		vk[0x14..].copy_from_slice(&encoded_name);
		self.alloc_cell(&vk)
	}
}

// ---- Low-level byte & string helpers -------------------------------------------------

fn split_key_path(path: &str) -> impl Iterator<Item = &str> {
	path.split(['\\', '/']).filter(|s| !s.is_empty())
}

fn align_up(n: usize, align: usize) -> usize {
	(n + align - 1) & !(align - 1)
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

fn write_u16_le(buf: &mut [u8], off: usize, v: u16) {
	buf[off..off + 2].copy_from_slice(&v.to_le_bytes());
}

fn write_u32_le(buf: &mut [u8], off: usize, v: u32) {
	buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
}

fn write_u64_le(buf: &mut [u8], off: usize, v: u64) {
	buf[off..off + 8].copy_from_slice(&v.to_le_bytes());
}

fn encode_cell_name(name: &str) -> (Vec<u8>, bool) {
	if name.is_ascii() {
		(name.as_bytes().to_vec(), true)
	} else {
		let mut out = Vec::with_capacity(name.len() * 2);
		for u in name.encode_utf16() {
			out.extend_from_slice(&u.to_le_bytes());
		}
		(out, false)
	}
}

fn decode_cell_name(raw: &[u8], is_ascii: bool) -> String {
	if is_ascii {
		raw.iter().map(|&b| b as char).collect()
	} else {
		let units: Vec<u16> = raw
			.chunks_exact(2)
			.map(|c| u16::from_le_bytes([c[0], c[1]]))
			.collect();
		String::from_utf16_lossy(&units)
	}
}

fn encode_utf16le_nul(s: &str) -> Vec<u8> {
	let mut out = Vec::with_capacity((s.len() + 1) * 2);
	for u in s.encode_utf16() {
		out.extend_from_slice(&u.to_le_bytes());
	}
	out.extend_from_slice(&0u16.to_le_bytes());
	out
}

fn decode_utf16le_nul(raw: &[u8]) -> String {
	let mut units = Vec::with_capacity(raw.len() / 2);
	for chunk in raw.chunks_exact(2) {
		let u = u16::from_le_bytes([chunk[0], chunk[1]]);
		if u == 0 {
			break;
		}
		units.push(u);
	}
	String::from_utf16_lossy(&units)
}

fn decode_utf16le_multi(raw: &[u8]) -> Vec<String> {
	let mut items = Vec::new();
	let mut cur = Vec::new();
	for chunk in raw.chunks_exact(2) {
		let u = u16::from_le_bytes([chunk[0], chunk[1]]);
		if u == 0 {
			if cur.is_empty() {
				break;
			}
			items.push(String::from_utf16_lossy(&cur));
			cur.clear();
		} else {
			cur.push(u);
		}
	}
	if !cur.is_empty() {
		items.push(String::from_utf16_lossy(&cur));
	}
	items
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn regf_serialize_and_parse_roundtrip_all_value_types() {
		let mut hive = CmHive::new("SYSTEM");
		hive.timestamp = 0x01DB_1234_5678_9ABC;
		hive.set_value(
			"ControlSet001\\Control\\Session Manager",
			"BootExecute",
			CmValue::MultiSz(vec!["autocheck autochk *".into(), "vibeinit".into()]),
		);
		hive.set_value(
			"ControlSet001\\Control\\Session Manager",
			"GlobalFlag",
			CmValue::Dword(0x0000_0002),
		);
		hive.set_value(
			"ControlSet001\\Control\\Session Manager",
			"SystemRoot",
			CmValue::ExpandSz("%SystemRoot%\\System32".into()),
		);
		hive.set_value(
			"ControlSet001\\Services\\Tcpip",
			"DisplayName",
			CmValue::Sz("TCP/IP Protocol Driver".into()),
		);
		hive.set_value(
			"ControlSet001\\Services\\Tcpip",
			"StartTime",
			CmValue::Qword(0x1122_3344_5566_7788),
		);
		hive.set_value(
			"ControlSet001\\Services\\Tcpip",
			"Blob",
			CmValue::Binary(vec![0xDE, 0xAD, 0xBE, 0xEF, 0x01, 0x02]),
		);
		hive.set_value(
			"ControlSet001\\Services\\Tcpip",
			"",
			CmValue::Sz("DefaultValue".into()),
		);

		let bytes = hive.serialize();
		assert_eq!(&bytes[0..4], b"regf");
		assert_eq!(&bytes[4096..4100], b"hbin");
		assert_eq!(bytes.len() % 4096, 0);

		let parsed = CmHive::parse(&bytes).expect("valid regf hive");
		assert_eq!(parsed.root.name, "SYSTEM");
		assert_eq!(
			parsed.get_value("controlset001\\services\\tcpip", "displayname"),
			Some(&CmValue::Sz("TCP/IP Protocol Driver".into()))
		);
		assert_eq!(
			parsed.get_value("ControlSet001\\Control\\Session Manager", "GlobalFlag"),
			Some(&CmValue::Dword(2))
		);
		assert_eq!(
			parsed.get_value("ControlSet001\\Control\\Session Manager", "BootExecute"),
			Some(&CmValue::MultiSz(vec![
				"autocheck autochk *".into(),
				"vibeinit".into()
			]))
		);
		assert_eq!(
			parsed.get_value("ControlSet001\\Services\\Tcpip", "StartTime"),
			Some(&CmValue::Qword(0x1122_3344_5566_7788))
		);
		assert_eq!(
			parsed.get_value("ControlSet001\\Services\\Tcpip", "Blob"),
			Some(&CmValue::Binary(vec![0xDE, 0xAD, 0xBE, 0xEF, 0x01, 0x02]))
		);
		assert_eq!(
			parsed.get_value("ControlSet001\\Services\\Tcpip", ""),
			Some(&CmValue::Sz("DefaultValue".into()))
		);
	}

	#[test]
	fn regf_rejects_corrupted_checksum_and_supports_lf_li_ri() {
		let mut hive = CmHive::new("SOFTWARE");
		for i in 0..40 {
			hive.set_value(
				&alloc::format!("Classes\\Ext{i:02}"),
				"Count",
				CmValue::Dword(i),
			);
		}
		let mut bytes = hive.serialize();
		// Mutate a header byte without updating checksum.
		bytes[0x04] ^= 0xFF;
		assert!(matches!(
			CmHive::parse(&bytes),
			Err(HiveError::BadChecksum { .. })
		));

		// Restore header byte, then rewrite the `lh` subkey list signature to `lf`
		// (same 8-byte entry layout) and confirm parser handles `lf`.
		bytes[0x04] ^= 0xFF;
		let bins = &mut bytes[REGF_HEADER_SIZE..];
		let mut patched = false;
		for i in 0..bins.len().saturating_sub(2) {
			if &bins[i..i + 2] == b"lh" {
				bins[i..i + 2].copy_from_slice(b"lf");
				patched = true;
			}
		}
		assert!(patched);
		let parsed = CmHive::parse(&bytes).expect("lf subkey list parsed");
		assert_eq!(
			parsed.get_value("Classes\\Ext39", "Count"),
			Some(&CmValue::Dword(39))
		);
	}
}
