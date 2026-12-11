//! LE and LX linear executables: Windows 3.x/9x VxDs (LE), OS/2 2.x and DOS extender
//! programs (LX). Parsed far enough to identify a module and list its objects, names and
//! imported modules; fixups and pages are not decoded.

use crate::mz::DosHeader;
use crate::read::{latin1, u16_at, u32_at, u8_at};
use crate::{Error, ErrorKind};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LeHeader {
	pub offset: u32,
	/// true for "LX", false for "LE".
	pub is_lx: bool,
	pub byte_order: u8,
	pub word_order: u8,
	pub format_level: u32,
	/// 1 = 286, 2 = 386, 3 = 486.
	pub cpu_type: u16,
	/// 1 = OS/2, 2 = Windows, 3 = DOS 4.x, 4 = Windows 386 (VxD).
	pub os_type: u16,
	pub module_version: u32,
	pub module_flags: u32,
	pub page_count: u32,
	pub eip_object: u32,
	pub eip: u32,
	pub esp_object: u32,
	pub esp: u32,
	pub page_size: u32,
	/// LE: bytes on the last page. LX: page offset shift.
	pub last_page_or_shift: u32,
	pub fixup_section_size: u32,
	pub loader_section_size: u32,
	pub object_table_offset: u32,
	pub object_count: u32,
	pub object_page_table_offset: u32,
	pub resource_table_offset: u32,
	pub resource_count: u32,
	pub resident_name_table_offset: u32,
	pub entry_table_offset: u32,
	pub fixup_page_table_offset: u32,
	pub fixup_record_table_offset: u32,
	pub import_module_table_offset: u32,
	pub import_module_count: u32,
	pub import_proc_table_offset: u32,
	pub data_pages_offset: u32,
	pub preload_page_count: u32,
	pub non_resident_name_table_offset: u32,
	pub non_resident_name_table_length: u32,
	pub auto_data_object: u32,
	pub debug_info_offset: u32,
	pub debug_info_length: u32,
	pub heap_size: u32,
	pub stack_size: u32,
}

impl LeHeader {
	pub fn is_dll(&self) -> bool {
		self.module_flags & 0x8000 != 0
	}
	/// Module type bits 15-17: 0 program, 1 library, 3 protected-memory library, 4 PDD, 6 VDD/VxD.
	pub fn module_type(&self) -> u32 {
		(self.module_flags >> 15) & 7
	}
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LeObject {
	pub virtual_size: u32,
	pub relocation_base: u32,
	pub flags: u32,
	pub page_table_index: u32,
	pub page_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeName {
	pub name: String,
	pub ordinal: u16,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LeImage {
	pub dos: DosHeader,
	pub header: LeHeader,
	pub module_name: String,
	pub description: String,
	pub objects: Vec<LeObject>,
	pub resident_names: Vec<LeName>,
	pub non_resident_names: Vec<LeName>,
	pub import_modules: Vec<String>,
}

fn names(data: &[u8], off: usize, limit: usize) -> Vec<LeName> {
	let mut out = Vec::new();
	let limit = limit.min(data.len());
	let mut pos = off;
	while pos < limit && out.len() < 65536 {
		let len = data[pos] as usize;
		if len == 0 || pos + 1 + len + 2 > limit {
			break;
		}
		out.push(LeName { name: latin1(&data[pos + 1..pos + 1 + len]), ordinal: u16_at(data, pos + 1 + len).unwrap_or(0) });
		pos += 1 + len + 2;
	}
	out
}

impl LeImage {
	pub fn parse(data: &[u8]) -> Result<LeImage, Error> {
		let dos = DosHeader::parse(data)?;
		let o = dos.e_lfanew as usize;
		if o < 0x40 || o.saturating_add(0xac) > data.len() {
			return Err(Error::new(ErrorKind::BadHeader, format!("Invalid e_lfanew offset 0x{o:x}")));
		}
		let sig = u16_at(data, o).unwrap_or(0);
		if sig != 0x454c && sig != 0x584c {
			return Err(Error::new(ErrorKind::BadMagic, "Missing LE or LX signature"));
		}
		let d = |x: usize| u32_at(data, o + x).unwrap_or(0);
		let header = LeHeader {
			offset: o as u32,
			is_lx: sig == 0x584c,
			byte_order: u8_at(data, o + 2).unwrap_or(0),
			word_order: u8_at(data, o + 3).unwrap_or(0),
			format_level: d(0x04),
			cpu_type: u16_at(data, o + 0x08).unwrap_or(0),
			os_type: u16_at(data, o + 0x0a).unwrap_or(0),
			module_version: d(0x0c),
			module_flags: d(0x10),
			page_count: d(0x14),
			eip_object: d(0x18),
			eip: d(0x1c),
			esp_object: d(0x20),
			esp: d(0x24),
			page_size: d(0x28),
			last_page_or_shift: d(0x2c),
			fixup_section_size: d(0x30),
			loader_section_size: d(0x38),
			object_table_offset: d(0x40),
			object_count: d(0x44),
			object_page_table_offset: d(0x48),
			resource_table_offset: d(0x50),
			resource_count: d(0x54),
			resident_name_table_offset: d(0x58),
			entry_table_offset: d(0x5c),
			fixup_page_table_offset: d(0x68),
			fixup_record_table_offset: d(0x6c),
			import_module_table_offset: d(0x70),
			import_module_count: d(0x74),
			import_proc_table_offset: d(0x78),
			data_pages_offset: d(0x80),
			preload_page_count: d(0x84),
			non_resident_name_table_offset: d(0x88),
			non_resident_name_table_length: d(0x8c),
			auto_data_object: d(0x94),
			debug_info_offset: d(0x98),
			debug_info_length: d(0x9c),
			heap_size: d(0xa8),
			stack_size: if o + 0xb0 <= data.len() { d(0xac) } else { 0 },
		};
		let mut objects = Vec::new();
		let table = o.saturating_add(header.object_table_offset as usize);
		for i in 0..header.object_count.min(65536) as usize {
			let e = table + i * 24;
			let (Some(vs), Some(rb), Some(fl), Some(pti), Some(pc)) =
				(u32_at(data, e), u32_at(data, e + 4), u32_at(data, e + 8), u32_at(data, e + 12), u32_at(data, e + 16))
			else {
				break;
			};
			objects.push(LeObject { virtual_size: vs, relocation_base: rb, flags: fl, page_table_index: pti, page_count: pc });
		}
		// the resident name table ends where the entry table begins
		let res_start = o.saturating_add(header.resident_name_table_offset as usize);
		let res_end = if header.entry_table_offset > header.resident_name_table_offset {
			o.saturating_add(header.entry_table_offset as usize)
		} else {
			data.len()
		};
		let resident_names = if header.resident_name_table_offset != 0 { names(data, res_start, res_end) } else { Vec::new() };
		let non_resident_names = if header.non_resident_name_table_offset != 0 && header.non_resident_name_table_length != 0 {
			let s = header.non_resident_name_table_offset as usize;
			names(data, s, s.saturating_add(header.non_resident_name_table_length as usize))
		} else {
			Vec::new()
		};
		let mut import_modules = Vec::new();
		let mut p = o.saturating_add(header.import_module_table_offset as usize);
		if header.import_module_table_offset != 0 {
			for _ in 0..header.import_module_count.min(65536) {
				let Some(len) = u8_at(data, p) else { break };
				let end = p + 1 + len as usize;
				if end > data.len() {
					break;
				}
				import_modules.push(latin1(&data[p + 1..end]));
				p = end;
			}
		}
		let module_name = resident_names.iter().find(|n| n.ordinal == 0).map(|n| n.name.clone()).unwrap_or_default();
		let description = non_resident_names.iter().find(|n| n.ordinal == 0).map(|n| n.name.clone()).unwrap_or_default();
		Ok(LeImage { dos, header, module_name, description, objects, resident_names, non_resident_names, import_modules })
	}
}
