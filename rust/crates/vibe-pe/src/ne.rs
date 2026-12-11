//! 16-bit New Executable (NE): Windows 1.x to 3.x and OS/2 1.x modules.
//!
//! Layout and field meanings follow Microsoft's "Executable-File Header Format" (the NE
//! format description shipped with the Windows 3.1 SDK).

use crate::mz::DosHeader;
use crate::read::{latin1, slice, u16_at, u32_at, u8_at};
use crate::{Error, ErrorKind, ResId, WStr};

pub const NE_SIGNATURE: u16 = 0x454e;

pub const SEG_DATA: u16 = 0x0001;
pub const SEG_RELOCINFO: u16 = 0x0100;

pub const RELOC_TARGET_INTERNALREF: u8 = 0;
pub const RELOC_TARGET_IMPORTORDINAL: u8 = 1;
pub const RELOC_TARGET_IMPORTNAME: u8 = 2;
pub const RELOC_TARGET_OSFIXUP: u8 = 3;

/// Relocation records decoded per module. Real modules have a few thousand; corrupt
/// segment tables can point 65535 segments at one 65535-record block.
const MAX_TOTAL_RELOCATIONS: usize = 1 << 20;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NeHeader {
	pub ne_offset: u32,
	pub linker_version: u8,
	pub linker_revision: u8,
	pub entry_table_offset: u16,
	pub entry_table_length: u16,
	pub crc: u32,
	pub program_flags: u8,
	pub app_flags: u8,
	pub auto_data_segment: u16,
	pub initial_heap_size: u16,
	pub initial_stack_size: u16,
	pub initial_ip: u16,
	pub initial_cs: u16,
	pub initial_sp: u16,
	pub initial_ss: u16,
	pub segment_count: u16,
	pub module_ref_count: u16,
	pub non_resident_name_table_size: u16,
	pub segment_table_offset: u16,
	pub resource_table_offset: u16,
	pub resident_name_table_offset: u16,
	pub module_ref_table_offset: u16,
	pub imported_names_table_offset: u16,
	/// File offset (not relative to the NE header).
	pub non_resident_name_table_file_offset: u32,
	pub movable_entry_count: u16,
	/// Sector shift; 0 in the file means 9 (512-byte sectors).
	pub align_shift: u16,
	pub resource_segment_count: u16,
	pub target_os: u8,
	pub other_flags: u8,
	pub gangload_offset: u16,
	pub gangload_length: u16,
	pub min_code_swap_size: u16,
	pub expected_windows_version_major: u8,
	pub expected_windows_version_minor: u8,
}

impl NeHeader {
	pub fn is_dll(&self) -> bool {
		self.app_flags & 0x80 != 0
	}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NeRelocTarget {
	/// Fixed segment (1-based) and offset, or for movable segments (segment 0xff) the
	/// entry table ordinal in `offset`.
	Internal { segment: u8, offset: u16 },
	ImportOrdinal { module_index: u16, ordinal: u16 },
	/// `name_offset` indexes the imported-names table; `name` is the resolved string.
	ImportName { module_index: u16, name_offset: u16, name: String },
	OsFixup { fixup_type: u16 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeRelocation {
	pub source_type: u8,
	/// Raw flags byte: target type in bits 0-1, additive in bit 2.
	pub flags: u8,
	pub additive: bool,
	pub offset: u16,
	pub target: NeRelocTarget,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NeSegment {
	/// 1-based segment number.
	pub index: u16,
	pub sector_offset: u16,
	pub file_offset: u32,
	/// Length in the file; 0 in the table means 65536 (0 when the segment has no data).
	pub data_length: u32,
	pub flags: u16,
	/// Allocation size; 0 in the table means 65536.
	pub min_alloc_size: u32,
	/// True when the segment data lies wholly inside the file.
	pub data_present: bool,
	pub relocations: Vec<NeRelocation>,
}

impl NeSegment {
	pub fn is_data(&self) -> bool {
		self.flags & SEG_DATA != 0
	}
	pub fn has_relocations(&self) -> bool {
		self.flags & SEG_RELOCINFO != 0
	}
	pub fn data<'a>(&self, file: &'a [u8]) -> Option<&'a [u8]> {
		if !self.data_present {
			return None;
		}
		slice(file, self.file_offset as usize, self.data_length as usize)
	}
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NeEntryKind {
	Fixed,
	Movable,
	Constant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NeEntry {
	pub ordinal: u16,
	pub kind: NeEntryKind,
	pub flags: u8,
	/// Segment number; 0xfe for constants.
	pub segment: u8,
	pub offset: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeName {
	pub name: String,
	pub ordinal: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeResource {
	pub id: ResId,
	pub file_offset: u32,
	pub length: u32,
	pub flags: u16,
	/// True when the resource data lies wholly inside the file.
	pub data_present: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeResourceType {
	pub type_id: ResId,
	pub resources: Vec<NeResource>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NeImage {
	pub dos: DosHeader,
	pub header: NeHeader,
	pub module_name: String,
	pub description: String,
	pub segments: Vec<NeSegment>,
	pub entries: Vec<NeEntry>,
	pub resident_names: Vec<NeName>,
	pub non_resident_names: Vec<NeName>,
	/// Imported module names in module-reference order (1-based in relocations), as stored.
	pub module_refs: Vec<String>,
	pub resource_align_shift: u16,
	pub resources: Vec<NeResourceType>,
}

fn pstring(data: &[u8], off: usize) -> String {
	let Some(len) = u8_at(data, off) else { return String::new() };
	let start = off + 1;
	let end = (start + len as usize).min(data.len());
	if start >= end {
		return String::new();
	}
	latin1(&data[start..end])
}

fn name_table(data: &[u8], off: usize, max: Option<usize>) -> Vec<NeName> {
	let mut out = Vec::new();
	let limit = match max {
		Some(m) => data.len().min(off.saturating_add(m)),
		None => data.len(),
	};
	let mut pos = off;
	while pos < limit {
		let len = data[pos] as usize;
		if len == 0 || pos + 1 + len + 2 > limit {
			break;
		}
		let name = latin1(&data[pos + 1..pos + 1 + len]);
		let ordinal = u16_at(data, pos + 1 + len).unwrap_or(0);
		out.push(NeName { name, ordinal });
		pos += 1 + len + 2;
	}
	out
}

impl NeImage {
	pub fn parse(data: &[u8]) -> Result<NeImage, Error> {
		if data.len() < 0x40 {
			return Err(Error::new(ErrorKind::TooSmall, "File too small for MZ header"));
		}
		let dos = DosHeader::parse(data)?;
		let ne = dos.e_lfanew as usize;
		if ne < 0x40 || ne + 0x40 > data.len() {
			return Err(Error::new(ErrorKind::BadHeader, format!("Invalid e_lfanew offset 0x{ne:x}")));
		}
		if u16_at(data, ne) != Some(NE_SIGNATURE) {
			return Err(Error::new(ErrorKind::BadMagic, "Missing NE (0x454E) signature"));
		}
		let b = |o: usize| u8_at(data, ne + o).unwrap_or(0);
		let w = |o: usize| u16_at(data, ne + o).unwrap_or(0);
		let d = |o: usize| u32_at(data, ne + o).unwrap_or(0);
		let raw_shift = w(0x32);
		let header = NeHeader {
			ne_offset: ne as u32,
			linker_version: b(0x02),
			linker_revision: b(0x03),
			entry_table_offset: w(0x04),
			entry_table_length: w(0x06),
			crc: d(0x08),
			program_flags: b(0x0c),
			app_flags: b(0x0d),
			auto_data_segment: w(0x0e),
			initial_heap_size: w(0x10),
			initial_stack_size: w(0x12),
			initial_ip: w(0x14),
			initial_cs: w(0x16),
			initial_sp: w(0x18),
			initial_ss: w(0x1a),
			segment_count: w(0x1c),
			module_ref_count: w(0x1e),
			non_resident_name_table_size: w(0x20),
			segment_table_offset: w(0x22),
			resource_table_offset: w(0x24),
			resident_name_table_offset: w(0x26),
			module_ref_table_offset: w(0x28),
			imported_names_table_offset: w(0x2a),
			non_resident_name_table_file_offset: d(0x2c),
			movable_entry_count: w(0x30),
			align_shift: if raw_shift == 0 { 9 } else { raw_shift },
			resource_segment_count: w(0x34),
			target_os: b(0x36),
			other_flags: b(0x37),
			gangload_offset: w(0x38),
			gangload_length: w(0x3a),
			min_code_swap_size: w(0x3c),
			expected_windows_version_minor: b(0x3e),
			expected_windows_version_major: b(0x3f),
		};

		let imported_names_base = ne + header.imported_names_table_offset as usize;
		let mut module_refs = Vec::new();
		for i in 0..header.module_ref_count as usize {
			let Some(name_off) = u16_at(data, ne + header.module_ref_table_offset as usize + i * 2) else { break };
			module_refs.push(pstring(data, imported_names_base + name_off as usize));
		}
		let resident_names = name_table(data, ne + header.resident_name_table_offset as usize, None);
		let non_resident_names = if header.non_resident_name_table_file_offset > 0 && header.non_resident_name_table_size > 0 {
			name_table(data, header.non_resident_name_table_file_offset as usize, Some(header.non_resident_name_table_size as usize))
		} else {
			Vec::new()
		};
		let module_name = resident_names.iter().find(|e| e.ordinal == 0).map(|e| e.name.clone()).unwrap_or_default();
		let description = non_resident_names.iter().find(|e| e.ordinal == 0).map(|e| e.name.clone()).unwrap_or_default();

		let segments = parse_segments(data, &header, imported_names_base)?;
		let entries = parse_entry_table(data, ne + header.entry_table_offset as usize, header.entry_table_length as usize);
		let (resource_align_shift, resources) =
			parse_resource_table(data, ne + header.resource_table_offset as usize, ne + header.resident_name_table_offset as usize);

		Ok(NeImage {
			dos,
			header,
			module_name,
			description,
			segments,
			entries,
			resident_names,
			non_resident_names,
			module_refs,
			resource_align_shift,
			resources,
		})
	}

	/// Resource data bytes, when the resource lies inside the file.
	pub fn resource_data<'a>(&self, file: &'a [u8], res: &NeResource) -> Option<&'a [u8]> {
		if !res.data_present {
			return None;
		}
		slice(file, res.file_offset as usize, res.length as usize)
	}

	/// Resources of one integer type id.
	pub fn resources_of_type(&self, type_id: u32) -> impl Iterator<Item = &NeResource> {
		self.resources.iter().filter(move |t| t.type_id == ResId::Id(type_id)).flat_map(|t| t.resources.iter())
	}
}

fn parse_segments(data: &[u8], header: &NeHeader, imported_names_base: usize) -> Result<Vec<NeSegment>, Error> {
	let mut segments = Vec::with_capacity(header.segment_count as usize);
	let table = header.ne_offset as usize + header.segment_table_offset as usize;
	let mut reloc_budget = MAX_TOTAL_RELOCATIONS;
	for i in 0..header.segment_count as usize {
		let e = table + i * 8;
		if e + 8 > data.len() {
			return Err(Error::new(ErrorKind::Truncated, format!("Truncated segment table at segment {}", i + 1)));
		}
		let sector_offset = u16_at(data, e).unwrap_or(0);
		let raw_len = u16_at(data, e + 2).unwrap_or(0);
		let flags = u16_at(data, e + 4).unwrap_or(0);
		let raw_min = u16_at(data, e + 6).unwrap_or(0);
		// a shift above 31 cannot address a file; treat the segment as absent
		let file_offset = if sector_offset == 0 || header.align_shift > 31 {
			0u64
		} else {
			(sector_offset as u64) << header.align_shift
		};
		let data_length: u32 = if file_offset == 0 { 0 } else if raw_len == 0 { 65536 } else { raw_len as u32 };
		let min_alloc_size: u32 = if raw_min == 0 { 65536 } else { raw_min as u32 };
		let data_present = file_offset > 0 && data_length > 0 && file_offset + data_length as u64 <= data.len() as u64;
		let mut relocations = Vec::new();
		if flags & SEG_RELOCINFO != 0 && file_offset > 0 {
			let base = file_offset + data_length as u64;
			if base + 2 <= data.len() as u64 {
				let base = base as usize;
				let count = u16_at(data, base).unwrap_or(0) as usize;
				for r in 0..count.min(reloc_budget) {
					let p = base + 2 + r * 8;
					if p + 8 > data.len() {
						break;
					}
					let source_type = data[p];
					let rflags = data[p + 1];
					let offset = u16_at(data, p + 2).unwrap_or(0);
					let f1 = u16_at(data, p + 4).unwrap_or(0);
					let f2 = u16_at(data, p + 6).unwrap_or(0);
					let target = match rflags & 3 {
						RELOC_TARGET_INTERNALREF => NeRelocTarget::Internal { segment: f1 as u8, offset: f2 },
						RELOC_TARGET_IMPORTORDINAL => NeRelocTarget::ImportOrdinal { module_index: f1, ordinal: f2 },
						RELOC_TARGET_IMPORTNAME => NeRelocTarget::ImportName {
							module_index: f1,
							name_offset: f2,
							name: pstring(data, imported_names_base + f2 as usize),
						},
						_ => NeRelocTarget::OsFixup { fixup_type: f1 },
					};
					relocations.push(NeRelocation { source_type, flags: rflags, additive: rflags & 4 != 0, offset, target });
				}
				reloc_budget -= relocations.len();
			}
		}
		segments.push(NeSegment {
			index: (i + 1) as u16,
			sector_offset,
			file_offset: file_offset.min(u32::MAX as u64) as u32,
			data_length,
			flags,
			min_alloc_size,
			data_present,
			relocations,
		});
	}
	Ok(segments)
}

fn parse_entry_table(data: &[u8], off: usize, len: usize) -> Vec<NeEntry> {
	let mut out = Vec::new();
	let end = data.len().min(off.saturating_add(len));
	let mut pos = off;
	let mut ordinal: u32 = 1;
	while pos + 2 <= end {
		let count = data[pos] as usize;
		let indicator = data[pos + 1];
		pos += 2;
		if count == 0 {
			break;
		}
		match indicator {
			0x00 => ordinal += count as u32,
			0xff => {
				let mut i = 0;
				while i < count && pos + 6 <= end {
					// bytes 1-2 are the INT 3Fh opcode (CD 3F)
					out.push(NeEntry {
						ordinal: ordinal as u16,
						kind: NeEntryKind::Movable,
						flags: data[pos],
						segment: data[pos + 3],
						offset: u16_at(data, pos + 4).unwrap_or(0),
					});
					ordinal += 1;
					pos += 6;
					i += 1;
				}
			}
			_ => {
				let kind = if indicator == 0xfe { NeEntryKind::Constant } else { NeEntryKind::Fixed };
				let mut i = 0;
				while i < count && pos + 3 <= end {
					out.push(NeEntry { ordinal: ordinal as u16, kind, flags: data[pos], segment: indicator, offset: u16_at(data, pos + 1).unwrap_or(0) });
					ordinal += 1;
					pos += 3;
					i += 1;
				}
			}
		}
	}
	out
}

fn parse_resource_table(data: &[u8], table: usize, end: usize) -> (u16, Vec<NeResourceType>) {
	let mut groups = Vec::new();
	if table >= end || table + 2 > data.len() {
		return (0, groups);
	}
	let shift = u16_at(data, table).unwrap_or(0);
	let mut pos = table + 2;
	while pos + 2 <= end && pos + 2 <= data.len() {
		let raw_type = u16_at(data, pos).unwrap_or(0);
		if raw_type == 0 || pos + 8 > data.len() {
			break;
		}
		let count = u16_at(data, pos + 2).unwrap_or(0) as usize;
		pos += 8;
		let type_id = if raw_type & 0x8000 != 0 {
			ResId::Id((raw_type & 0x7fff) as u32)
		} else {
			ResId::Name(name_wstr(data, table + raw_type as usize))
		};
		let mut resources = Vec::new();
		let mut i = 0;
		while i < count && pos + 12 <= data.len() {
			let rn_offset = u16_at(data, pos).unwrap_or(0) as u64;
			let rn_length = u16_at(data, pos + 2).unwrap_or(0) as u64;
			let rn_flags = u16_at(data, pos + 4).unwrap_or(0);
			let rn_id = u16_at(data, pos + 6).unwrap_or(0);
			pos += 12;
			let (file_offset, length) = if shift > 31 { (0, 0) } else { (rn_offset << shift, rn_length << shift) };
			let id = if rn_id & 0x8000 != 0 {
				ResId::Id((rn_id & 0x7fff) as u32)
			} else {
				ResId::Name(name_wstr(data, table + rn_id as usize))
			};
			let data_present = file_offset + length <= data.len() as u64;
			resources.push(NeResource {
				id,
				file_offset: file_offset.min(u32::MAX as u64) as u32,
				length: length.min(u32::MAX as u64) as u32,
				flags: rn_flags,
				data_present,
			});
			i += 1;
		}
		groups.push(NeResourceType { type_id, resources });
	}
	(shift, groups)
}

fn name_wstr(data: &[u8], off: usize) -> WStr {
	let Some(len) = u8_at(data, off) else { return WStr::default() };
	let start = off + 1;
	let end = (start + len as usize).min(data.len());
	if start >= end {
		return WStr::default();
	}
	WStr::from_latin1(&data[start..end])
}
