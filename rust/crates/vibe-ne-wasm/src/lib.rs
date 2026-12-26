//! Freestanding Rust port of `src/nt/win16/neLoader.ts` (16-bit Windows New Executable
//! 0x454E header, segment table, relocation table, entry table, name tables, module ref
//! table, resource table parser, and relocation patcher).
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports and zero heap
//! allocations. Every field, bound, and error code matches `src/nt/win16/neLoader.ts`.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
	loop {}
}

pub const NE_WASM_VERSION: u32 = 1;

const DOS_MAGIC: u16 = 0x5a4d; // 'MZ'
const NE_SIGNATURE: u16 = 0x454e; // 'NE'

const SEG_FLAG_RELOCINFO: u16 = 0x0100;
const RELOC_TARGET_MASK: u8 = 0x03;
const RELOC_FLAG_ADDITIVE: u8 = 0x04;
const RELOC_TARGET_IMPORTNAME: u8 = 2;

const RELOC_SRC_LOBYTE: u32 = 0;
const RELOC_SRC_SELECTOR: u32 = 2;
const RELOC_SRC_POINTER32: u32 = 3;
const RELOC_SRC_OFFSET16: u32 = 5;
const RELOC_SRC_OFFSET32: u32 = 13;

pub const NE_BUF_CAP: usize = 2 * 1024 * 1024; // 2 MiB
pub const MAX_MODULE_REFS: usize = 256;
pub const MAX_NAMES: usize = 4096;
pub const MAX_SEGMENTS: usize = 256;
pub const MAX_RELOCS: usize = 16384;
pub const MAX_ENTRIES: usize = 4096;
pub const MAX_RES_GROUPS: usize = 256;
pub const MAX_RES_ENTRIES: usize = 4096;

pub const ERR_NONE: u32 = 0;
pub const ERR_TOO_SMALL: u32 = 1;
pub const ERR_BAD_DOS_MAGIC: u32 = 2;
pub const ERR_BAD_LFANEW: u32 = 3;
pub const ERR_BAD_NE_SIG: u32 = 4;
pub const ERR_TRUNCATED_SEG_TABLE: u32 = 5;
pub const ERR_CAPACITY_EXCEEDED: u32 = 6;

#[repr(C)]
#[derive(Copy, Clone)]
pub struct NeHeaderOut {
	pub ne_offset: u32,
	pub linker_version: u32,
	pub linker_revision: u32,
	pub entry_table_offset: u32,
	pub entry_table_length: u32,
	pub crc: u32,
	pub program_flags: u32,
	pub app_flags: u32,
	pub is_dll: u32,
	pub auto_data_segment: u32,
	pub initial_heap_size: u32,
	pub initial_stack_size: u32,
	pub initial_ip: u32,
	pub initial_cs: u32,
	pub initial_sp: u32,
	pub initial_ss: u32,
	pub segment_count: u32,
	pub module_ref_count: u32,
	pub non_resident_name_table_size: u32,
	pub segment_table_offset: u32,
	pub resource_table_offset: u32,
	pub resident_name_table_offset: u32,
	pub module_ref_table_offset: u32,
	pub imported_names_table_offset: u32,
	pub non_resident_name_table_file_offset: u32,
	pub movable_entry_count: u32,
	pub align_shift: u32,
	pub resource_segment_count: u32,
	pub target_os: u32,
	pub other_flags: u32,
	pub expected_windows_version_major: u32,
	pub expected_windows_version_minor: u32,
	// Parsed table counts & status
	pub parsed_module_refs: u32,
	pub parsed_resident_names: u32,
	pub parsed_non_resident_names: u32,
	pub parsed_segments: u32,
	pub parsed_relocs: u32,
	pub parsed_entries: u32,
	pub parsed_res_groups: u32,
	pub parsed_res_entries: u32,
	pub error_code: u32,
	pub error_arg: u32,
}

impl NeHeaderOut {
	pub const fn zeroed() -> Self {
		Self {
			ne_offset: 0,
			linker_version: 0,
			linker_revision: 0,
			entry_table_offset: 0,
			entry_table_length: 0,
			crc: 0,
			program_flags: 0,
			app_flags: 0,
			is_dll: 0,
			auto_data_segment: 0,
			initial_heap_size: 0,
			initial_stack_size: 0,
			initial_ip: 0,
			initial_cs: 0,
			initial_sp: 0,
			initial_ss: 0,
			segment_count: 0,
			module_ref_count: 0,
			non_resident_name_table_size: 0,
			segment_table_offset: 0,
			resource_table_offset: 0,
			resident_name_table_offset: 0,
			module_ref_table_offset: 0,
			imported_names_table_offset: 0,
			non_resident_name_table_file_offset: 0,
			movable_entry_count: 0,
			align_shift: 0,
			resource_segment_count: 0,
			target_os: 0,
			other_flags: 0,
			expected_windows_version_major: 0,
			expected_windows_version_minor: 0,
			parsed_module_refs: 0,
			parsed_resident_names: 0,
			parsed_non_resident_names: 0,
			parsed_segments: 0,
			parsed_relocs: 0,
			parsed_entries: 0,
			parsed_res_groups: 0,
			parsed_res_entries: 0,
			error_code: 0,
			error_arg: 0,
		}
	}
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct NeSpanOut {
	pub off: u32,
	pub len: u32,
}

impl NeSpanOut {
	pub const fn zeroed() -> Self {
		Self { off: 0, len: 0 }
	}
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct NeNameOut {
	pub name_off: u32,
	pub name_len: u32,
	pub ordinal: u32,
}

impl NeNameOut {
	pub const fn zeroed() -> Self {
		Self { name_off: 0, name_len: 0, ordinal: 0 }
	}
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct NeSegmentOut {
	pub index: u32,
	pub sector_offset: u32,
	pub file_offset: u32,
	pub data_length: u32,
	pub flags: u32,
	pub min_alloc_size: u32,
	pub reloc_start: u32,
	pub reloc_count: u32,
}

impl NeSegmentOut {
	pub const fn zeroed() -> Self {
		Self {
			index: 0,
			sector_offset: 0,
			file_offset: 0,
			data_length: 0,
			flags: 0,
			min_alloc_size: 0,
			reloc_start: 0,
			reloc_count: 0,
		}
	}
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct NeRelocOut {
	pub source_type: u32,
	pub target_type: u32,
	pub additive: u32,
	pub offset: u32,
	pub field1: u32,
	pub field2: u32,
	pub proc_name_off: u32,
	pub proc_name_len: u32,
}

impl NeRelocOut {
	pub const fn zeroed() -> Self {
		Self {
			source_type: 0,
			target_type: 0,
			additive: 0,
			offset: 0,
			field1: 0,
			field2: 0,
			proc_name_off: 0,
			proc_name_len: 0,
		}
	}
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct NeEntryOut {
	pub ordinal: u32,
	pub kind: u32, // 0 = fixed, 1 = movable, 2 = constant
	pub flags: u32,
	pub segment_number: u32,
	pub offset: u32,
}

impl NeEntryOut {
	pub const fn zeroed() -> Self {
		Self { ordinal: 0, kind: 0, flags: 0, segment_number: 0, offset: 0 }
	}
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct NeResGroupOut {
	pub is_int_id: u32,
	pub id_or_off: u32,
	pub name_len: u32,
	pub entry_start: u32,
	pub entry_count: u32,
}

impl NeResGroupOut {
	pub const fn zeroed() -> Self {
		Self { is_int_id: 0, id_or_off: 0, name_len: 0, entry_start: 0, entry_count: 0 }
	}
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct NeResEntryOut {
	pub is_int_id: u32,
	pub id_or_off: u32,
	pub name_len: u32,
	pub file_offset: u32,
	pub length: u32,
	pub flags: u32,
}

impl NeResEntryOut {
	pub const fn zeroed() -> Self {
		Self { is_int_id: 0, id_or_off: 0, name_len: 0, file_offset: 0, length: 0, flags: 0 }
	}
}

static mut NE_BUF: [u8; NE_BUF_CAP] = [0; NE_BUF_CAP];
static mut HEADER_OUT: NeHeaderOut = NeHeaderOut::zeroed();
static mut MODULE_REFS_OUT: [NeSpanOut; MAX_MODULE_REFS] = [NeSpanOut::zeroed(); MAX_MODULE_REFS];
static mut NAMES_OUT: [NeNameOut; MAX_NAMES] = [NeNameOut::zeroed(); MAX_NAMES];
static mut SEGMENTS_OUT: [NeSegmentOut; MAX_SEGMENTS] = [NeSegmentOut::zeroed(); MAX_SEGMENTS];
static mut RELOCS_OUT: [NeRelocOut; MAX_RELOCS] = [NeRelocOut::zeroed(); MAX_RELOCS];
static mut ENTRIES_OUT: [NeEntryOut; MAX_ENTRIES] = [NeEntryOut::zeroed(); MAX_ENTRIES];
static mut RES_GROUPS_OUT: [NeResGroupOut; MAX_RES_GROUPS] = [NeResGroupOut::zeroed(); MAX_RES_GROUPS];
static mut RES_ENTRIES_OUT: [NeResEntryOut; MAX_RES_ENTRIES] = [NeResEntryOut::zeroed(); MAX_RES_ENTRIES];
static mut VISITED_BITS: [u64; 1024] = [0; 1024];

#[inline]
fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
	u16::from_le_bytes([bytes[off], bytes[off + 1]])
}

#[inline]
fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
	u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

#[inline]
fn write_u16_le(bytes: &mut [u8], off: usize, val: u16) {
	let b = val.to_le_bytes();
	bytes[off] = b[0];
	bytes[off + 1] = b[1];
}

#[inline]
fn write_u32_le(bytes: &mut [u8], off: usize, val: u32) {
	let b = val.to_le_bytes();
	bytes[off] = b[0];
	bytes[off + 1] = b[1];
	bytes[off + 2] = b[2];
	bytes[off + 3] = b[3];
}

#[inline]
fn read_len_prefixed_span(bytes: &[u8], off: usize) -> (u32, u32) {
	if off >= bytes.len() {
		return (off as u32, 0);
	}
	let raw_len = bytes[off] as usize;
	let start = off + 1;
	let avail = bytes.len().saturating_sub(start);
	let actual = if raw_len < avail { raw_len } else { avail };
	(start as u32, actual as u32)
}

#[inline]
fn js_shl(val: u16, shift: u32) -> u32 {
	((val as i32).wrapping_shl(shift & 31)) as u32
}

pub fn is_ne_binary_slice(bytes: &[u8]) -> bool {
	if bytes.len() < 0x40 {
		return false;
	}
	if read_u16_le(bytes, 0) != DOS_MAGIC {
		return false;
	}
	let ne_off = read_u32_le(bytes, 0x3c) as u64;
	if ne_off < 0x40 || ne_off + 0x40 > bytes.len() as u64 {
		return false;
	}
	read_u16_le(bytes, ne_off as usize) == NE_SIGNATURE
}

fn parse_name_table(
	bytes: &[u8],
	offset: usize,
	max_size: Option<usize>,
	out: &mut [NeNameOut],
	start_idx: usize,
) -> Result<usize, u32> {
	let limit = match max_size {
		Some(m) => {
			let end = offset.saturating_add(m);
			if end < bytes.len() { end } else { bytes.len() }
		}
		None => bytes.len(),
	};
	let mut pos = offset;
	let mut count = 0usize;
	while pos < limit {
		let slen = bytes[pos] as usize;
		if slen == 0 {
			break;
		}
		if pos + 1 + slen + 2 > limit {
			break;
		}
		if start_idx + count >= out.len() {
			return Err(ERR_CAPACITY_EXCEEDED);
		}
		let ordinal = read_u16_le(bytes, pos + 1 + slen) as u32;
		out[start_idx + count] = NeNameOut {
			name_off: (pos + 1) as u32,
			name_len: slen as u32,
			ordinal,
		};
		count += 1;
		pos += 1 + slen + 2;
	}
	Ok(count)
}

fn parse_ne_into(
	bytes: &[u8],
	hdr: &mut NeHeaderOut,
	mod_refs: &mut [NeSpanOut],
	names: &mut [NeNameOut],
	segs: &mut [NeSegmentOut],
	relocs: &mut [NeRelocOut],
	entries: &mut [NeEntryOut],
	res_groups: &mut [NeResGroupOut],
	res_entries: &mut [NeResEntryOut],
) -> u32 {
	*hdr = NeHeaderOut::zeroed();

	if bytes.len() < 0x40 {
		hdr.error_code = ERR_TOO_SMALL;
		return ERR_TOO_SMALL;
	}
	if read_u16_le(bytes, 0) != DOS_MAGIC {
		hdr.error_code = ERR_BAD_DOS_MAGIC;
		return ERR_BAD_DOS_MAGIC;
	}
	let ne_offset_u32 = read_u32_le(bytes, 0x3c);
	let ne_off_u64 = ne_offset_u32 as u64;
	if ne_off_u64 < 0x40 || ne_off_u64 + 0x40 > bytes.len() as u64 {
		hdr.error_code = ERR_BAD_LFANEW;
		hdr.error_arg = ne_offset_u32;
		return ERR_BAD_LFANEW;
	}
	let ne_off = ne_offset_u32 as usize;
	if read_u16_le(bytes, ne_off) != NE_SIGNATURE {
		hdr.error_code = ERR_BAD_NE_SIG;
		return ERR_BAD_NE_SIG;
	}

	let raw_shift = read_u16_le(bytes, ne_off + 0x32);
	let align_shift = if raw_shift == 0 { 9u32 } else { raw_shift as u32 };
	let program_flags = bytes[ne_off + 0x0c] as u32;
	let app_flags = bytes[ne_off + 0x0d] as u32;

	hdr.ne_offset = ne_offset_u32;
	hdr.linker_version = bytes[ne_off + 0x02] as u32;
	hdr.linker_revision = bytes[ne_off + 0x03] as u32;
	hdr.entry_table_offset = read_u16_le(bytes, ne_off + 0x04) as u32;
	hdr.entry_table_length = read_u16_le(bytes, ne_off + 0x06) as u32;
	hdr.crc = read_u32_le(bytes, ne_off + 0x08);
	hdr.program_flags = program_flags;
	hdr.app_flags = app_flags;
	hdr.is_dll = if (app_flags & 0x80) != 0 { 1 } else { 0 };
	hdr.auto_data_segment = read_u16_le(bytes, ne_off + 0x0e) as u32;
	hdr.initial_heap_size = read_u16_le(bytes, ne_off + 0x10) as u32;
	hdr.initial_stack_size = read_u16_le(bytes, ne_off + 0x12) as u32;
	hdr.initial_ip = read_u16_le(bytes, ne_off + 0x14) as u32;
	hdr.initial_cs = read_u16_le(bytes, ne_off + 0x16) as u32;
	hdr.initial_sp = read_u16_le(bytes, ne_off + 0x18) as u32;
	hdr.initial_ss = read_u16_le(bytes, ne_off + 0x1a) as u32;
	hdr.segment_count = read_u16_le(bytes, ne_off + 0x1c) as u32;
	hdr.module_ref_count = read_u16_le(bytes, ne_off + 0x1e) as u32;
	hdr.non_resident_name_table_size = read_u16_le(bytes, ne_off + 0x20) as u32;
	hdr.segment_table_offset = read_u16_le(bytes, ne_off + 0x22) as u32;
	hdr.resource_table_offset = read_u16_le(bytes, ne_off + 0x24) as u32;
	hdr.resident_name_table_offset = read_u16_le(bytes, ne_off + 0x26) as u32;
	hdr.module_ref_table_offset = read_u16_le(bytes, ne_off + 0x28) as u32;
	hdr.imported_names_table_offset = read_u16_le(bytes, ne_off + 0x2a) as u32;
	hdr.non_resident_name_table_file_offset = read_u32_le(bytes, ne_off + 0x2c);
	hdr.movable_entry_count = read_u16_le(bytes, ne_off + 0x30) as u32;
	hdr.align_shift = align_shift;
	hdr.resource_segment_count = read_u16_le(bytes, ne_off + 0x34) as u32;
	hdr.target_os = bytes[ne_off + 0x36] as u32;
	hdr.other_flags = bytes[ne_off + 0x37] as u32;
	hdr.expected_windows_version_minor = bytes[ne_off + 0x3e] as u32;
	hdr.expected_windows_version_major = bytes[ne_off + 0x3f] as u32;

	let imported_names_base = ne_off + hdr.imported_names_table_offset as usize;

	// 1. Module ref table
	let mod_ref_base = ne_off + hdr.module_ref_table_offset as usize;
	let mut mod_ref_n = 0usize;
	for i in 0..(hdr.module_ref_count as usize) {
		let pos = mod_ref_base + i * 2;
		if pos + 2 > bytes.len() {
			break;
		}
		if mod_ref_n >= mod_refs.len() {
			hdr.error_code = ERR_CAPACITY_EXCEEDED;
			return ERR_CAPACITY_EXCEEDED;
		}
		let name_off = read_u16_le(bytes, pos) as usize;
		let (so, sl) = read_len_prefixed_span(bytes, imported_names_base + name_off);
		mod_refs[mod_ref_n] = NeSpanOut { off: so, len: sl };
		mod_ref_n += 1;
	}
	hdr.parsed_module_refs = mod_ref_n as u32;

	// 2. Resident & non-resident name tables
	let res_name_n = match parse_name_table(
		bytes,
		ne_off + hdr.resident_name_table_offset as usize,
		None,
		names,
		0,
	) {
		Ok(n) => n,
		Err(e) => {
			hdr.error_code = e;
			return e;
		}
	};
	hdr.parsed_resident_names = res_name_n as u32;

	let nonres_name_n = if hdr.non_resident_name_table_file_offset > 0 && hdr.non_resident_name_table_size > 0 {
		match parse_name_table(
			bytes,
			hdr.non_resident_name_table_file_offset as usize,
			Some(hdr.non_resident_name_table_size as usize),
			names,
			res_name_n,
		) {
			Ok(n) => n,
			Err(e) => {
				hdr.error_code = e;
				return e;
			}
		}
	} else {
		0
	};
	hdr.parsed_non_resident_names = nonres_name_n as u32;

	// 3. Segments & relocations
	let seg_table_base = ne_off + hdr.segment_table_offset as usize;
	let seg_count = hdr.segment_count as usize;
	if seg_count > segs.len() {
		hdr.error_code = ERR_CAPACITY_EXCEEDED;
		return ERR_CAPACITY_EXCEEDED;
	}
	let mut total_relocs = 0usize;
	for i in 0..seg_count {
		let entry_pos = seg_table_base + i * 8;
		if entry_pos + 8 > bytes.len() {
			hdr.error_code = ERR_TRUNCATED_SEG_TABLE;
			hdr.error_arg = (i + 1) as u32;
			return ERR_TRUNCATED_SEG_TABLE;
		}
		let sector_offset = read_u16_le(bytes, entry_pos);
		let raw_len = read_u16_le(bytes, entry_pos + 2);
		let flags = read_u16_le(bytes, entry_pos + 4);
		let raw_min_alloc = read_u16_le(bytes, entry_pos + 6);

		let file_offset = if sector_offset == 0 { 0 } else { js_shl(sector_offset, align_shift) };
		let data_length = if sector_offset == 0 {
			0u32
		} else if raw_len == 0 {
			65536u32
		} else {
			raw_len as u32
		};
		let min_alloc_size = if raw_min_alloc == 0 { 65536u32 } else { raw_min_alloc as u32 };
		let has_relocations = (flags & SEG_FLAG_RELOCINFO) != 0;

		let reloc_start = total_relocs as u32;
		let mut seg_reloc_n = 0u32;
		if has_relocations && (file_offset as i32) > 0 {
			let reloc_base = (file_offset as usize).saturating_add(data_length as usize);
			if reloc_base + 2 <= bytes.len() {
				let count = read_u16_le(bytes, reloc_base) as usize;
				for r in 0..count {
					let r_pos = reloc_base + 2 + r * 8;
					if r_pos + 8 > bytes.len() {
						break;
					}
					if total_relocs >= relocs.len() {
						hdr.error_code = ERR_CAPACITY_EXCEEDED;
						return ERR_CAPACITY_EXCEEDED;
					}
					let source_type = bytes[r_pos] as u32;
					let raw_flags = bytes[r_pos + 1];
					let target_type = (raw_flags & RELOC_TARGET_MASK) as u32;
					let additive = if (raw_flags & RELOC_FLAG_ADDITIVE) != 0 { 1 } else { 0 };
					let offset = read_u16_le(bytes, r_pos + 2) as u32;
					let field1 = read_u16_le(bytes, r_pos + 4) as u32;
					let field2 = read_u16_le(bytes, r_pos + 6) as u32;
					let (proc_name_off, proc_name_len) = if target_type == RELOC_TARGET_IMPORTNAME as u32 {
						read_len_prefixed_span(bytes, imported_names_base + field2 as usize)
					} else {
						(0, 0)
					};
					relocs[total_relocs] = NeRelocOut {
						source_type,
						target_type,
						additive,
						offset,
						field1,
						field2,
						proc_name_off,
						proc_name_len,
					};
					total_relocs += 1;
					seg_reloc_n += 1;
				}
			}
		}

		segs[i] = NeSegmentOut {
			index: (i + 1) as u32,
			sector_offset: sector_offset as u32,
			file_offset,
			data_length,
			flags: flags as u32,
			min_alloc_size,
			reloc_start,
			reloc_count: seg_reloc_n,
		};
	}
	hdr.parsed_segments = seg_count as u32;
	hdr.parsed_relocs = total_relocs as u32;

	// 4. Entry table
	let entry_start = ne_off + hdr.entry_table_offset as usize;
	let entry_end_raw = entry_start.saturating_add(hdr.entry_table_length as usize);
	let entry_end = if entry_end_raw < bytes.len() { entry_end_raw } else { bytes.len() };
	let mut pos = entry_start;
	let mut ordinal = 1u32;
	let mut entry_n = 0usize;
	while pos + 2 <= entry_end {
		let count = bytes[pos] as usize;
		let indicator = bytes[pos + 1];
		pos += 2;
		if count == 0 {
			break;
		}
		if indicator == 0x00 {
			ordinal += count as u32;
		} else if indicator == 0xff {
			for _ in 0..count {
				if pos + 6 > entry_end {
					break;
				}
				if entry_n >= entries.len() {
					hdr.error_code = ERR_CAPACITY_EXCEEDED;
					return ERR_CAPACITY_EXCEEDED;
				}
				let flags = bytes[pos] as u32;
				let seg_num = bytes[pos + 3] as u32;
				let entry_off = read_u16_le(bytes, pos + 4) as u32;
				entries[entry_n] = NeEntryOut {
					ordinal,
					kind: 1,
					flags,
					segment_number: seg_num,
					offset: entry_off,
				};
				entry_n += 1;
				ordinal += 1;
				pos += 6;
			}
		} else if indicator == 0xfe {
			for _ in 0..count {
				if pos + 3 > entry_end {
					break;
				}
				if entry_n >= entries.len() {
					hdr.error_code = ERR_CAPACITY_EXCEEDED;
					return ERR_CAPACITY_EXCEEDED;
				}
				let flags = bytes[pos] as u32;
				let entry_off = read_u16_le(bytes, pos + 1) as u32;
				entries[entry_n] = NeEntryOut {
					ordinal,
					kind: 2,
					flags,
					segment_number: 0xfe,
					offset: entry_off,
				};
				entry_n += 1;
				ordinal += 1;
				pos += 3;
			}
		} else {
			for _ in 0..count {
				if pos + 3 > entry_end {
					break;
				}
				if entry_n >= entries.len() {
					hdr.error_code = ERR_CAPACITY_EXCEEDED;
					return ERR_CAPACITY_EXCEEDED;
				}
				let flags = bytes[pos] as u32;
				let entry_off = read_u16_le(bytes, pos + 1) as u32;
				entries[entry_n] = NeEntryOut {
					ordinal,
					kind: 0,
					flags,
					segment_number: indicator as u32,
					offset: entry_off,
				};
				entry_n += 1;
				ordinal += 1;
				pos += 3;
			}
		}
	}
	hdr.parsed_entries = entry_n as u32;

	// 5. Resource table
	let res_table_off = ne_off + hdr.resource_table_offset as usize;
	let res_end_off = ne_off + hdr.resident_name_table_offset as usize;
	let mut group_n = 0usize;
	let mut res_entry_n = 0usize;
	if res_table_off < res_end_off && res_table_off + 2 <= bytes.len() {
		let rsc_align_shift = read_u16_le(bytes, res_table_off) as u32;
		let mut rpos = res_table_off + 2;
		while rpos + 2 <= res_end_off && rpos + 2 <= bytes.len() {
			let raw_type_id = read_u16_le(bytes, rpos);
			if raw_type_id == 0 {
				break;
			}
			if rpos + 8 > bytes.len() {
				break;
			}
			if group_n >= res_groups.len() {
				hdr.error_code = ERR_CAPACITY_EXCEEDED;
				return ERR_CAPACITY_EXCEEDED;
			}
			let count = read_u16_le(bytes, rpos + 2) as usize;
			rpos += 8;

			let (is_int_type, type_id_or_off, type_len) = if (raw_type_id & 0x8000) != 0 {
				(1u32, (raw_type_id & 0x7fff) as u32, 0u32)
			} else {
				let (so, sl) = read_len_prefixed_span(bytes, res_table_off + raw_type_id as usize);
				(0u32, so, sl)
			};

			let group_entry_start = res_entry_n as u32;
			let mut group_entry_count = 0u32;
			for _ in 0..count {
				if rpos + 12 > bytes.len() {
					break;
				}
				if res_entry_n >= res_entries.len() {
					hdr.error_code = ERR_CAPACITY_EXCEEDED;
					return ERR_CAPACITY_EXCEEDED;
				}
				let rn_offset = read_u16_le(bytes, rpos);
				let rn_length = read_u16_le(bytes, rpos + 2);
				let rn_flags = read_u16_le(bytes, rpos + 4) as u32;
				let rn_id = read_u16_le(bytes, rpos + 6);
				rpos += 12;

				let file_offset = js_shl(rn_offset, rsc_align_shift);
				let length = js_shl(rn_length, rsc_align_shift);
				let (is_int_id, id_or_off, id_len) = if (rn_id & 0x8000) != 0 {
					(1u32, (rn_id & 0x7fff) as u32, 0u32)
				} else {
					let (so, sl) = read_len_prefixed_span(bytes, res_table_off + rn_id as usize);
					(0u32, so, sl)
				};

				res_entries[res_entry_n] = NeResEntryOut {
					is_int_id,
					id_or_off,
					name_len: id_len,
					file_offset,
					length,
					flags: rn_flags,
				};
				res_entry_n += 1;
				group_entry_count += 1;
			}
			res_groups[group_n] = NeResGroupOut {
				is_int_id: is_int_type,
				id_or_off: type_id_or_off,
				name_len: type_len,
				entry_start: group_entry_start,
				entry_count: group_entry_count,
			};
			group_n += 1;
		}
	}
	hdr.parsed_res_groups = group_n as u32;
	hdr.parsed_res_entries = res_entry_n as u32;

	ERR_NONE
}

fn apply_single_patch(
	memory: &mut [u8],
	offset: usize,
	source_type: u32,
	target_sel: u32,
	target_off: u32,
	additive: bool,
) {
	match source_type {
		RELOC_SRC_LOBYTE => {
			if offset < memory.len() {
				memory[offset] = if additive {
					memory[offset].wrapping_add(target_off as u8)
				} else {
					target_off as u8
				};
			}
		}
		RELOC_SRC_SELECTOR => {
			if offset + 2 <= memory.len() {
				let cur = if additive { read_u16_le(memory, offset) } else { 0 };
				write_u16_le(memory, offset, cur.wrapping_add(target_sel as u16));
			}
		}
		RELOC_SRC_OFFSET16 => {
			if offset + 2 <= memory.len() {
				let cur = if additive { read_u16_le(memory, offset) } else { 0 };
				write_u16_le(memory, offset, cur.wrapping_add(target_off as u16));
			}
		}
		RELOC_SRC_POINTER32 => {
			if offset + 4 <= memory.len() {
				let cur_off = if additive { read_u16_le(memory, offset) } else { 0 };
				write_u16_le(memory, offset, cur_off.wrapping_add(target_off as u16));
				write_u16_le(memory, offset + 2, target_sel as u16);
			}
		}
		RELOC_SRC_OFFSET32 => {
			if offset + 4 <= memory.len() {
				let cur = if additive { read_u32_le(memory, offset) } else { 0 };
				write_u32_le(memory, offset, cur.wrapping_add(target_off));
			}
		}
		_ => {}
	}
}

pub fn patch_relocation_slice(
	memory: &mut [u8],
	visited_bits: &mut [u64; 1024],
	offset: u32,
	source_type: u32,
	additive: bool,
	target_sel: u32,
	target_off: u32,
) -> u32 {
	if additive {
		apply_single_patch(memory, offset as usize, source_type, target_sel, target_off, true);
		return 1;
	}
	for word in visited_bits.iter_mut() {
		*word = 0;
	}
	let mut cur = offset as usize;
	let mut count = 0u32;
	while cur != 0xffff && cur + 2 <= memory.len() {
		let word_idx = (cur >> 6) & 1023;
		let bit = 1u64 << (cur & 63);
		if (visited_bits[word_idx] & bit) != 0 {
			break;
		}
		visited_bits[word_idx] |= bit;
		let next = read_u16_le(memory, cur) as usize;
		apply_single_patch(memory, cur, source_type, target_sel, target_off, false);
		count += 1;
		cur = next;
	}
	count
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_get_version() -> u32 {
	NE_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_buf_ptr() -> u32 {
	core::ptr::addr_of_mut!(NE_BUF) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_buf_cap() -> u32 {
	NE_BUF_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_header_out_ptr() -> u32 {
	core::ptr::addr_of!(HEADER_OUT) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_module_refs_out_ptr() -> u32 {
	core::ptr::addr_of!(MODULE_REFS_OUT) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_names_out_ptr() -> u32 {
	core::ptr::addr_of!(NAMES_OUT) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_segments_out_ptr() -> u32 {
	core::ptr::addr_of!(SEGMENTS_OUT) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_relocs_out_ptr() -> u32 {
	core::ptr::addr_of!(RELOCS_OUT) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_entries_out_ptr() -> u32 {
	core::ptr::addr_of!(ENTRIES_OUT) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_res_groups_out_ptr() -> u32 {
	core::ptr::addr_of!(RES_GROUPS_OUT) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_res_entries_out_ptr() -> u32 {
	core::ptr::addr_of!(RES_ENTRIES_OUT) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_is_ne_binary(len: u32) -> u32 {
	let n = len as usize;
	if n > NE_BUF_CAP {
		return 0;
	}
	let slice = unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(NE_BUF) as *const u8, n) };
	if is_ne_binary_slice(slice) { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_parse_image(len: u32) -> u32 {
	let n = len as usize;
	if n > NE_BUF_CAP {
		unsafe {
			HEADER_OUT = NeHeaderOut::zeroed();
			HEADER_OUT.error_code = ERR_CAPACITY_EXCEEDED;
		}
		return ERR_CAPACITY_EXCEEDED;
	}
	unsafe {
		let bytes = core::slice::from_raw_parts(core::ptr::addr_of!(NE_BUF) as *const u8, n);
		let hdr = &mut *core::ptr::addr_of_mut!(HEADER_OUT);
		let mod_refs = &mut *core::ptr::addr_of_mut!(MODULE_REFS_OUT);
		let names = &mut *core::ptr::addr_of_mut!(NAMES_OUT);
		let segs = &mut *core::ptr::addr_of_mut!(SEGMENTS_OUT);
		let relocs = &mut *core::ptr::addr_of_mut!(RELOCS_OUT);
		let entries = &mut *core::ptr::addr_of_mut!(ENTRIES_OUT);
		let res_groups = &mut *core::ptr::addr_of_mut!(RES_GROUPS_OUT);
		let res_entries = &mut *core::ptr::addr_of_mut!(RES_ENTRIES_OUT);
		parse_ne_into(bytes, hdr, mod_refs, names, segs, relocs, entries, res_groups, res_entries)
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn ne_patch_relocation(
	mem_len: u32,
	offset: u32,
	source_type: u32,
	additive: u32,
	target_sel: u32,
	target_off: u32,
) -> u32 {
	let n = mem_len as usize;
	if n > NE_BUF_CAP {
		return 0;
	}
	unsafe {
		let mem = core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(NE_BUF) as *mut u8, n);
		let bits = &mut *core::ptr::addr_of_mut!(VISITED_BITS);
		patch_relocation_slice(mem, bits, offset, source_type, additive != 0, target_sel, target_off)
	}
}

/// Finds an exported entry by ordinal in the most recently parsed NE image.
/// Returns the index in `ENTRIES_OUT`, or `u32::MAX` if not found.
#[unsafe(no_mangle)]
pub extern "C" fn ne_find_entry_by_ordinal(ordinal: u32) -> u32 {
	unsafe {
		let count = (*core::ptr::addr_of!(HEADER_OUT)).parsed_entries as usize;
		let entries = &*core::ptr::addr_of!(ENTRIES_OUT);
		let mut i = 0usize;
		while i < count {
			if entries[i].ordinal == ordinal {
				return i as u32;
			}
			i += 1;
		}
		u32::MAX
	}
}

/// Finds an integer-typed, integer-named resource entry in the most recently parsed NE image.
/// Returns the index in `RES_ENTRIES_OUT`, or `u32::MAX` if not found.
#[unsafe(no_mangle)]
pub extern "C" fn ne_find_int_resource(type_id: u32, res_id: u32) -> u32 {
	unsafe {
		let gcount = (*core::ptr::addr_of!(HEADER_OUT)).parsed_res_groups as usize;
		let groups = &*core::ptr::addr_of!(RES_GROUPS_OUT);
		let entries = &*core::ptr::addr_of!(RES_ENTRIES_OUT);
		let mut g = 0usize;
		while g < gcount {
			let grp = groups[g];
			if grp.is_int_id != 0 && grp.id_or_off == type_id {
				let start = grp.entry_start as usize;
				let end = start + grp.entry_count as usize;
				let mut e = start;
				while e < end {
					if entries[e].is_int_id != 0 && entries[e].id_or_off == res_id {
						return e as u32;
					}
					e += 1;
				}
				return u32::MAX;
			}
			g += 1;
		}
		u32::MAX
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn build_minimal_ne() -> Vec<u8> {
		let mut buf = vec![0u8; 512];
		// MZ header
		buf[0] = b'M';
		buf[1] = b'Z';
		write_u32_le(&mut buf, 0x3c, 0x40);
		// NE header at 0x40
		let ne = 0x40usize;
		buf[ne] = b'N';
		buf[ne + 1] = b'E';
		buf[ne + 0x02] = 5; // linkerVersion
		buf[ne + 0x03] = 10; // linkerRevision
		write_u16_le(&mut buf, ne + 0x04, 0x60); // entryTableOffset
		write_u16_le(&mut buf, ne + 0x06, 8); // entryTableLength
		buf[ne + 0x0d] = 0x80; // isDll
		write_u16_le(&mut buf, ne + 0x1c, 1); // segmentCount
		write_u16_le(&mut buf, ne + 0x1e, 1); // moduleRefCount
		write_u16_le(&mut buf, ne + 0x22, 0x40); // segmentTableOffset (at 0x80)
		write_u16_le(&mut buf, ne + 0x24, 0x48); // resourceTableOffset (at 0x88)
		write_u16_le(&mut buf, ne + 0x26, 0x48); // residentNameTableOffset (at 0x88)
		write_u16_le(&mut buf, ne + 0x28, 0x54); // moduleRefTableOffset (at 0x94)
		write_u16_le(&mut buf, ne + 0x2a, 0x56); // importedNamesTableOffset (at 0x96)
		write_u16_le(&mut buf, ne + 0x32, 4); // alignShift = 4 (16 bytes)
		// Segment 1 at 0x80: sectorOffset=16 (fileOffset=256), len=16, flags=RELOCINFO, minAlloc=32
		write_u16_le(&mut buf, 0x80, 16);
		write_u16_le(&mut buf, 0x82, 16);
		write_u16_le(&mut buf, 0x84, SEG_FLAG_RELOCINFO);
		write_u16_le(&mut buf, 0x86, 32);
		// Resident name table at 0x88: "TESTMOD", ord 0, terminator 0
		buf[0x88] = 7;
		buf[0x89..0x90].copy_from_slice(b"TESTMOD");
		write_u16_le(&mut buf, 0x90, 0);
		buf[0x92] = 0;
		// Module ref table at 0x94: offset 1 into imported names table
		write_u16_le(&mut buf, 0x94, 1);
		// Imported names table at 0x96: [0], "KERNEL" at +1
		buf[0x96] = 0;
		buf[0x97] = 6;
		buf[0x98..0x9e].copy_from_slice(b"KERNEL");
		// Entry table at 0xa0: 1 fixed entry in seg 1 offset 0x0010
		buf[0xa0] = 1;
		buf[0xa1] = 1;
		buf[0xa2] = 0x03;
		write_u16_le(&mut buf, 0xa3, 0x0010);
		buf[0xa5] = 0;
		// Segment 1 data at 256..272, relocation table at 272: 1 IMPORTORDINAL reloc
		write_u16_le(&mut buf, 272, 1);
		buf[274] = RELOC_SRC_POINTER32 as u8;
		buf[275] = 1; // IMPORTORDINAL, non-additive
		write_u16_le(&mut buf, 276, 0x0004);
		write_u16_le(&mut buf, 278, 1); // moduleIndex=1
		write_u16_le(&mut buf, 280, 42); // ordinal=42
		buf
	}

	#[test]
	fn parses_minimal_ne_and_patches_chain() {
		let ne = build_minimal_ne();
		assert!(is_ne_binary_slice(&ne));

		let mut hdr = NeHeaderOut::zeroed();
		let mut mod_refs = vec![NeSpanOut::zeroed(); MAX_MODULE_REFS];
		let mut names = vec![NeNameOut::zeroed(); MAX_NAMES];
		let mut segs = vec![NeSegmentOut::zeroed(); MAX_SEGMENTS];
		let mut relocs = vec![NeRelocOut::zeroed(); MAX_RELOCS];
		let mut entries = vec![NeEntryOut::zeroed(); MAX_ENTRIES];
		let mut res_groups = vec![NeResGroupOut::zeroed(); MAX_RES_GROUPS];
		let mut res_entries = vec![NeResEntryOut::zeroed(); MAX_RES_ENTRIES];

		let err = parse_ne_into(
			&ne,
			&mut hdr,
			&mut mod_refs,
			&mut names,
			&mut segs,
			&mut relocs,
			&mut entries,
			&mut res_groups,
			&mut res_entries,
		);
		assert_eq!(err, ERR_NONE);
		assert_eq!(hdr.is_dll, 1);
		assert_eq!(hdr.align_shift, 4);
		assert_eq!(hdr.parsed_module_refs, 1);
		assert_eq!(hdr.parsed_resident_names, 1);
		assert_eq!(hdr.parsed_segments, 1);
		assert_eq!(hdr.parsed_relocs, 1);
		assert_eq!(hdr.parsed_entries, 1);
		assert_eq!(segs[0].file_offset, 256);
		assert_eq!(segs[0].data_length, 16);
		assert_eq!(relocs[0].field1, 1);
		assert_eq!(relocs[0].field2, 42);

		// Chain relocation patch test (0 -> 8 -> 0xffff)
		let mut mem = [0u8; 32];
		write_u16_le(&mut mem, 0, 8);
		write_u16_le(&mut mem, 8, 0xffff);
		let mut bits = [0u64; 1024];
		let patched = patch_relocation_slice(&mut mem, &mut bits, 0, RELOC_SRC_POINTER32, false, 0x1007, 0x1234);
		assert_eq!(patched, 2);
		assert_eq!(read_u16_le(&mem, 0), 0x1234);
		assert_eq!(read_u16_le(&mem, 2), 0x1007);
		assert_eq!(read_u16_le(&mem, 8), 0x1234);
		assert_eq!(read_u16_le(&mem, 10), 0x1007);
	}
}
