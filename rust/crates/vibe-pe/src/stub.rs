//! Virtual PE stub synthesis, zero-allocation range reading, and O(1) export/import
//! registry for vibeOS NT binaries. Mirrors `src/nt/peStubPack.ts`.

use std::collections::HashMap;

use crate::mz::DOS_MAGIC;
use crate::pe::{
	machine, DIR_EXPORT, IMAGE_FILE_DLL, IMAGE_FILE_EXECUTABLE_IMAGE, PE32_MAGIC, PE32_PLUS_MAGIC,
	PE_SIGNATURE,
};
use crate::read::align_up;

pub const PE_STUB_PACK_SCHEMA_VERSION: u32 = 1;
pub const PE_MACHINE_X86: u16 = machine::I386;
pub const PE_MACHINE_X64: u16 = machine::AMD64;
pub const PE_IMAGE_FILE_DLL: u16 = IMAGE_FILE_DLL;

pub const SECTION_MEM_EXECUTE: u32 = 0x2000_0000;
pub const SECTION_MEM_READ: u32 = 0x4000_0000;
pub const SECTION_CNT_CODE: u32 = 0x0000_0020;
pub const SECTION_CNT_INITIALIZED_DATA: u32 = 0x0000_0040;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PeStubVersionInfo {
	pub file_version: Option<String>,
	pub product_version: Option<String>,
	pub file_description: Option<String>,
	pub company_name: Option<String>,
	pub product_name: Option<String>,
	pub original_filename: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeStubExport {
	pub name: String,
	pub ordinal: u32,
	pub rva: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeStubSection {
	pub name: String,
	pub virtual_address: u32,
	pub virtual_size: u32,
	pub raw_address: u32,
	pub raw_size: u32,
	pub characteristics: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeStubEntry {
	pub name: String,
	pub os_id: String,
	pub path: String,
	pub file_size: u32,
	pub machine: u16,
	pub image_base: u64,
	pub size_of_image: u32,
	pub entry_point_rva: u32,
	pub subsystem: u16,
	pub characteristics: u16,
	pub dll_characteristics: u16,
	pub time_date_stamp: u32,
	/// Optional base64-encoded exact DOS + PE + Optional + Section headers.
	/// When empty, minimal valid PE32/PE32+ headers are synthesized on demand.
	pub headers_b64: String,
	pub exports: Vec<PeStubExport>,
	pub imports: HashMap<String, Vec<String>>,
	pub version_info: Option<PeStubVersionInfo>,
	pub sections: Vec<PeStubSection>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeExportMatch {
	pub dll_name: String,
	pub name: String,
	pub ordinal: u32,
	pub rva: u32,
}

fn os_priority(os_id: &str) -> u32 {
	match os_id.to_ascii_lowercase().as_str() {
		"win10" => 100,
		"win11" => 98,
		"win81" => 95,
		"win7" => 92,
		"winxp" => 90,
		"win2k" => 85,
		"local" => 80,
		"winnt4" => 75,
		"winme" => 65,
		"win98" => 60,
		"win95" => 55,
		"winnt351" => 50,
		"winnt31" => 45,
		"synthetic" => 40,
		_ => 30,
	}
}

pub fn normalize_stub_path(path: &str) -> String {
	let replaced = path.replace('\\', "/");
	let stripped = if replaced.len() >= 2
		&& replaced.as_bytes()[0].is_ascii_alphabetic()
		&& replaced.as_bytes()[1] == b':'
	{
		&replaced[2..]
	} else {
		&replaced
	};
	let mut out: Vec<String> = Vec::new();
	for part in stripped.split('/') {
		if part.is_empty() || part == "." {
			continue;
		}
		if part == ".." {
			out.pop();
		} else {
			out.push(part.to_ascii_lowercase());
		}
	}
	out.join("/")
}

pub fn normalize_module_name(name: &str) -> String {
	let cleaned = name.trim().replace('\\', "/");
	let base = match cleaned.rfind('/') {
		Some(idx) => &cleaned[idx + 1..],
		None => &cleaned,
	};
	base.to_ascii_lowercase()
}

pub fn strip_dll_suffix(name: &str) -> String {
	let lower = normalize_module_name(name);
	if let Some(stem) = lower.strip_suffix(".dll") {
		stem.to_string()
	} else {
		lower
	}
}

/// Decodes standard Base64 bytes (ignoring ASCII whitespace).
pub fn decode_base64(input: &str) -> Vec<u8> {
	fn val(b: u8) -> Option<u8> {
		match b {
			b'A'..=b'Z' => Some(b - b'A'),
			b'a'..=b'z' => Some(b - b'a' + 26),
			b'0'..=b'9' => Some(b - b'0' + 52),
			b'+' | b'-' => Some(62),
			b'/' | b'_' => Some(63),
			_ => None,
		}
	}

	let mut out = Vec::with_capacity(input.len() * 3 / 4);
	let mut buf = [0u8; 4];
	let mut len = 0usize;
	for &b in input.as_bytes() {
		if b == b'=' {
			break;
		}
		if let Some(v) = val(b) {
			buf[len] = v;
			len += 1;
			if len == 4 {
				out.push((buf[0] << 2) | (buf[1] >> 4));
				out.push((buf[1] << 4) | (buf[2] >> 2));
				out.push((buf[2] << 6) | buf[3]);
				len = 0;
			}
		}
	}
	if len == 2 {
		out.push((buf[0] << 2) | (buf[1] >> 4));
	} else if len == 3 {
		out.push((buf[0] << 2) | (buf[1] >> 4));
		out.push((buf[1] << 4) | (buf[2] >> 2));
	}
	out
}

fn find_edata_section(entry: &PeStubEntry) -> Option<&PeStubSection> {
	entry.sections.iter().find(|s| s.name.eq_ignore_ascii_case(".edata"))
}

fn rva_to_section_file_offset(rva: u32, sections: &[PeStubSection]) -> Option<usize> {
	if rva == 0 {
		return None;
	}
	for sec in sections {
		let span = sec.virtual_size.max(sec.raw_size) as u64;
		let va = sec.virtual_address as u64;
		let r = rva as u64;
		if r >= va && r < va + span {
			let delta = (r - va) as u32;
			if delta < sec.raw_size {
				return Some(sec.raw_address as usize + delta as usize);
			}
			return None;
		}
	}
	None
}

fn entry_point_stub(entry: &PeStubEntry) -> Option<(usize, &'static [u8])> {
	let off = rva_to_section_file_offset(entry.entry_point_rva, &entry.sections)?;
	if off >= entry.file_size as usize {
		return None;
	}
	let is_dll = (entry.characteristics & PE_IMAGE_FILE_DLL) != 0;
	let bytes: &'static [u8] = if is_dll {
		// DllMain returns TRUE (1): x86 stdcall pops 3 args (12 bytes), x64 uses ret.
		if entry.machine == PE_MACHINE_X64 {
			&[0xb8, 0x01, 0x00, 0x00, 0x00, 0xc3]
		} else {
			&[0xb8, 0x01, 0x00, 0x00, 0x00, 0xc2, 0x0c, 0x00]
		}
	} else {
		// Process entrypoint returns 0: xor eax, eax; ret
		&[0x31, 0xc0, 0xc3]
	};
	Some((off, bytes))
}

/// Builds a valid PE `IMAGE_EXPORT_DIRECTORY` section payload for the given export
/// list starting at `edata_rva`. Export names are sorted lexicographically so
/// binary-search `GetProcAddress` loaders resolve every symbol.
pub fn build_synthetic_export_section(
	dll_name: &str,
	exports: &[PeStubExport],
	edata_rva: u32,
	max_size: Option<usize>,
) -> Vec<u8> {
	if exports.is_empty() {
		return Vec::new();
	}

	let mut min_ord = u32::MAX;
	let mut max_ord = 0u32;
	for exp in exports {
		let ord = if exp.ordinal > 0 { exp.ordinal } else { 1 };
		if ord < min_ord {
			min_ord = ord;
		}
		if ord > max_ord {
			max_ord = ord;
		}
	}
	if min_ord == u32::MAX {
		min_ord = 1;
		max_ord = exports.len() as u32;
	}
	let base = min_ord;
	let ordinal_span = max_ord.saturating_sub(base).saturating_add(1) as usize;
	// Guard against wildly sparse ordinals blowing up the EAT.
	let compact_ordinals = ordinal_span > exports.len() + 4096;
	let number_of_functions = if compact_ordinals { exports.len() } else { ordinal_span };

	let mut named: Vec<(&str, usize)> = Vec::new();
	for (i, exp) in exports.iter().enumerate() {
		let ord_index = if compact_ordinals {
			i
		} else {
			let ord = if exp.ordinal > 0 { exp.ordinal } else { (i + 1) as u32 };
			ord.saturating_sub(base) as usize
		};
		if !exp.name.is_empty() {
			named.push((exp.name.as_str(), ord_index));
		}
	}
	named.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));

	let number_of_names = named.len();
	let header_size = 40usize;
	let eat_offset = header_size;
	let eat_size = number_of_functions * 4;
	let name_ptr_offset = eat_offset + eat_size;
	let name_ptr_size = number_of_names * 4;
	let ord_table_offset = name_ptr_offset + name_ptr_size;
	let ord_table_size = number_of_names * 2;

	let mut str_offset = ord_table_offset + ord_table_size;
	let dll_name_offset = str_offset;
	str_offset += dll_name.len() + 1;

	let mut name_offsets = Vec::with_capacity(number_of_names);
	for (name, _) in &named {
		name_offsets.push(str_offset);
		str_offset += name.len() + 1;
	}

	let total_size = match max_size {
		Some(limit) => limit.min(str_offset),
		None => str_offset,
	};
	if total_size < header_size {
		return Vec::new();
	}

	let mut full = vec![0u8; str_offset];
	let put_u16 = |buf: &mut [u8], off: usize, v: u16| {
		buf[off..off + 2].copy_from_slice(&v.to_le_bytes());
	};
	let put_u32 = |buf: &mut [u8], off: usize, v: u32| {
		buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
	};

	// IMAGE_EXPORT_DIRECTORY (40 bytes)
	put_u32(&mut full, 0, 0);
	put_u32(&mut full, 4, 0);
	put_u16(&mut full, 8, 0);
	put_u16(&mut full, 10, 0);
	put_u32(&mut full, 12, edata_rva.wrapping_add(dll_name_offset as u32));
	put_u32(&mut full, 16, base);
	put_u32(&mut full, 20, number_of_functions as u32);
	put_u32(&mut full, 24, number_of_names as u32);
	put_u32(&mut full, 28, edata_rva.wrapping_add(eat_offset as u32));
	put_u32(&mut full, 32, edata_rva.wrapping_add(name_ptr_offset as u32));
	put_u32(&mut full, 36, edata_rva.wrapping_add(ord_table_offset as u32));

	// Populate EAT
	for (i, exp) in exports.iter().enumerate() {
		let idx = if compact_ordinals {
			i
		} else {
			let ord = if exp.ordinal > 0 { exp.ordinal } else { (i + 1) as u32 };
			ord.saturating_sub(base) as usize
		};
		if idx < number_of_functions {
			put_u32(&mut full, eat_offset + idx * 4, exp.rva);
		}
	}

	// DLL name ASCII string
	for (i, b) in dll_name.bytes().enumerate() {
		full[dll_name_offset + i] = b & 0x7f;
	}
	full[dll_name_offset + dll_name.len()] = 0;

	// Name Pointer Table, Ordinal Table, and ASCII export strings
	for (i, (name, ord_index)) in named.iter().enumerate() {
		let n_off = name_offsets[i];
		put_u32(&mut full, name_ptr_offset + i * 4, edata_rva.wrapping_add(n_off as u32));
		put_u16(&mut full, ord_table_offset + i * 2, (*ord_index & 0xffff) as u16);
		for (c, b) in name.bytes().enumerate() {
			full[n_off + c] = b & 0x7f;
		}
		full[n_off + name.len()] = 0;
	}

	if total_size < full.len() {
		full.truncate(total_size);
	}
	full
}

/// Synthesizes minimal valid PE32 or PE32+ headers (DOS + PE signature + COFF + Optional +
/// Section table) for a `PeStubEntry` when no `headers_b64` snapshot is embedded.
pub fn build_minimal_pe_headers(entry: &PeStubEntry) -> Vec<u8> {
	let is_x64 = entry.machine == PE_MACHINE_X64;
	let e_lfanew: u32 = 0x80;
	let opt_size: u16 = if is_x64 { 240 } else { 224 };
	let num_sections = entry.sections.len().min(u16::MAX as usize) as u16;
	let raw_headers_end = e_lfanew as usize + 4 + 20 + opt_size as usize + (num_sections as usize) * 40;
	let size_of_headers = align_up(raw_headers_end as u64, 0x200) as u32;

	let mut buf = vec![0u8; size_of_headers as usize];
	let put_u16 = |b: &mut [u8], o: usize, v: u16| b[o..o + 2].copy_from_slice(&v.to_le_bytes());
	let put_u32 = |b: &mut [u8], o: usize, v: u32| b[o..o + 4].copy_from_slice(&v.to_le_bytes());
	let put_u64 = |b: &mut [u8], o: usize, v: u64| b[o..o + 8].copy_from_slice(&v.to_le_bytes());

	// DOS header
	put_u16(&mut buf, 0, DOS_MAGIC);
	put_u32(&mut buf, 0x3c, e_lfanew);

	// PE signature + COFF header
	let pe = e_lfanew as usize;
	put_u32(&mut buf, pe, PE_SIGNATURE);
	let coff = pe + 4;
	put_u16(&mut buf, coff, entry.machine);
	put_u16(&mut buf, coff + 2, num_sections);
	put_u32(&mut buf, coff + 4, entry.time_date_stamp);
	put_u16(&mut buf, coff + 16, opt_size);
	put_u16(&mut buf, coff + 18, entry.characteristics | IMAGE_FILE_EXECUTABLE_IMAGE);

	// Optional header
	let opt = coff + 20;
	put_u16(&mut buf, opt, if is_x64 { PE32_PLUS_MAGIC } else { PE32_MAGIC });
	buf[opt + 2] = 14; // MajorLinkerVersion
	put_u32(&mut buf, opt + 16, entry.entry_point_rva);
	let base_of_code = entry.sections.first().map(|s| s.virtual_address).unwrap_or(0x1000);
	put_u32(&mut buf, opt + 20, base_of_code);
	if is_x64 {
		put_u64(&mut buf, opt + 24, entry.image_base);
	} else {
		put_u32(&mut buf, opt + 24, 0x2000);
		put_u32(&mut buf, opt + 28, entry.image_base as u32);
	}
	put_u32(&mut buf, opt + 32, 0x1000); // SectionAlignment
	put_u32(&mut buf, opt + 36, 0x200); // FileAlignment
	put_u16(&mut buf, opt + 40, 10); // MajorOperatingSystemVersion
	put_u16(&mut buf, opt + 48, 6); // MajorSubsystemVersion
	put_u32(&mut buf, opt + 56, entry.size_of_image);
	put_u32(&mut buf, opt + 60, size_of_headers);
	put_u16(&mut buf, opt + 68, entry.subsystem);
	put_u16(&mut buf, opt + 70, entry.dll_characteristics);
	let dir_off = if is_x64 {
		put_u64(&mut buf, opt + 72, 0x100000); // SizeOfStackReserve
		put_u64(&mut buf, opt + 80, 0x1000); // SizeOfStackCommit
		put_u64(&mut buf, opt + 88, 0x100000); // SizeOfHeapReserve
		put_u64(&mut buf, opt + 96, 0x1000); // SizeOfHeapCommit
		put_u32(&mut buf, opt + 108, 16); // NumberOfRvaAndSizes
		opt + 112
	} else {
		put_u32(&mut buf, opt + 72, 0x100000);
		put_u32(&mut buf, opt + 76, 0x1000);
		put_u32(&mut buf, opt + 80, 0x100000);
		put_u32(&mut buf, opt + 84, 0x1000);
		put_u32(&mut buf, opt + 92, 16);
		opt + 96
	};

	// Wire export data directory if .edata section is present and exports exist
	if !entry.exports.is_empty()
		&& let Some(edata) = find_edata_section(entry)
	{
		let d = dir_off + DIR_EXPORT * 8;
		put_u32(&mut buf, d, edata.virtual_address);
		put_u32(&mut buf, d + 4, edata.virtual_size.max(edata.raw_size));
	}

	// Section table
	let sec_table = opt + opt_size as usize;
	for (i, sec) in entry.sections.iter().take(num_sections as usize).enumerate() {
		let s = sec_table + i * 40;
		let name_bytes = sec.name.as_bytes();
		let copy_len = name_bytes.len().min(8);
		buf[s..s + copy_len].copy_from_slice(&name_bytes[..copy_len]);
		put_u32(&mut buf, s + 8, sec.virtual_size);
		put_u32(&mut buf, s + 12, sec.virtual_address);
		put_u32(&mut buf, s + 16, sec.raw_size);
		put_u32(&mut buf, s + 20, sec.raw_address);
		put_u32(&mut buf, s + 36, sec.characteristics);
	}

	buf
}

/// Returns decoded headers from `entry.headers_b64`, or synthesizes minimal headers when empty.
pub fn resolve_pe_stub_headers(entry: &PeStubEntry) -> Vec<u8> {
	if !entry.headers_b64.is_empty() {
		decode_base64(&entry.headers_b64)
	} else {
		build_minimal_pe_headers(entry)
	}
}

/// Convenience builder for creating a synthetic virtual DLL stub entry ready to materialize
/// and parse with `PeImage::parse`.
pub fn make_virtual_dll_stub(
	dll_name: &str,
	os_id: &str,
	path: &str,
	machine: u16,
	image_base: u64,
	export_names: &[&str],
) -> PeStubEntry {
	let text_rva = 0x1000u32;
	let text_raw = 0x200u32;
	let text_size = 0x200u32;

	let exports: Vec<PeStubExport> = export_names
		.iter()
		.enumerate()
		.map(|(i, &name)| PeStubExport {
			name: name.to_string(),
			ordinal: (i + 1) as u32,
			// Each export points to a distinct offset inside .text
			rva: text_rva + 0x10 + (i as u32) * 4,
		})
		.collect();

	let edata_rva = 0x2000u32;
	let edata_payload = build_synthetic_export_section(dll_name, &exports, edata_rva, None);
	let edata_vsize = edata_payload.len().max(0x200) as u32;
	let edata_raw_size = align_up(edata_payload.len() as u64, 0x200).max(0x200) as u32;
	let edata_raw = text_raw + text_size;

	let mut sections = vec![PeStubSection {
		name: ".text".to_string(),
		virtual_address: text_rva,
		virtual_size: text_size,
		raw_address: text_raw,
		raw_size: text_size,
		characteristics: SECTION_CNT_CODE | SECTION_MEM_EXECUTE | SECTION_MEM_READ,
	}];
	let mut file_size = text_raw + text_size;
	let mut size_of_image = 0x2000u32;

	if !exports.is_empty() {
		sections.push(PeStubSection {
			name: ".edata".to_string(),
			virtual_address: edata_rva,
			virtual_size: edata_vsize,
			raw_address: edata_raw,
			raw_size: edata_raw_size,
			characteristics: SECTION_CNT_INITIALIZED_DATA | SECTION_MEM_READ,
		});
		file_size = edata_raw + edata_raw_size;
		size_of_image = edata_rva + align_up(edata_vsize as u64, 0x1000) as u32;
	}

	PeStubEntry {
		name: dll_name.to_string(),
		os_id: os_id.to_string(),
		path: path.to_string(),
		file_size,
		machine,
		image_base,
		size_of_image,
		entry_point_rva: text_rva,
		subsystem: 3, // IMAGE_SUBSYSTEM_WINDOWS_CUI
		characteristics: IMAGE_FILE_EXECUTABLE_IMAGE | IMAGE_FILE_DLL,
		dll_characteristics: 0x0140, // DYNAMIC_BASE | NX_COMPAT
		time_date_stamp: 0,
		headers_b64: String::new(),
		exports,
		imports: HashMap::new(),
		version_info: None,
		sections,
	}
}

/// Reconstructs a valid PE binary from a `PeStubEntry`: exact DOS/PE headers at offset 0,
/// minimal entry-point return stub, synthetic `.edata` export directory when present, and
/// deterministic zero padding up to `file_size` (or `max_bytes`).
pub fn materialize_virtual_pe_bytes(entry: &PeStubEntry, max_bytes: Option<usize>) -> Vec<u8> {
	let target_len = match max_bytes {
		Some(limit) => limit.min(entry.file_size as usize),
		None => entry.file_size as usize,
	};
	if target_len == 0 {
		return Vec::new();
	}

	let mut out = vec![0u8; target_len];
	let headers = resolve_pe_stub_headers(entry);
	if !headers.is_empty() {
		let copy_len = headers.len().min(target_len);
		out[..copy_len].copy_from_slice(&headers[..copy_len]);
	}

	if let Some((ep_off, ep_bytes)) = entry_point_stub(entry)
		&& ep_off < target_len
	{
		let copy_len = ep_bytes.len().min(target_len - ep_off);
		out[ep_off..ep_off + copy_len].copy_from_slice(&ep_bytes[..copy_len]);
	}

	if !entry.exports.is_empty()
		&& let Some(sec) = find_edata_section(entry)
		&& sec.raw_address > 0
		&& sec.raw_size > 0
	{
		let raw_addr = sec.raw_address as usize;
		if raw_addr < target_len {
			let edata = build_synthetic_export_section(
				&entry.name,
				&entry.exports,
				sec.virtual_address,
				Some(sec.raw_size as usize),
			);
			let avail = edata.len().min(sec.raw_size as usize).min(target_len - raw_addr);
			if avail > 0 {
				out[raw_addr..raw_addr + avail].copy_from_slice(&edata[..avail]);
			}
		}
	}

	out
}

/// Zero-full-file-allocation range reader for a `PeStubEntry`. Allocates only the requested
/// slice length (clamped to `file_size`), returning exact header bytes, entry-point stub
/// bytes, synthetic `.edata` bytes when overlapped, and zero padding elsewhere.
pub fn read_virtual_pe_range(entry: &PeStubEntry, offset: usize, length: usize) -> Vec<u8> {
	let file_size = entry.file_size as usize;
	if length == 0 || offset >= file_size {
		return Vec::new();
	}
	let clamped_len = length.min(file_size - offset);
	let end = offset + clamped_len;
	let mut out = vec![0u8; clamped_len];

	let copy_overlay = |out: &mut [u8], src_start: usize, src: &[u8], limit: usize| {
		let src_end = src_start.saturating_add(src.len().min(limit));
		let ov_start = offset.max(src_start);
		let ov_end = end.min(src_end);
		if ov_end <= ov_start {
			return;
		}
		let src_off = ov_start - src_start;
		let dst_off = ov_start - offset;
		let len = ov_end - ov_start;
		out[dst_off..dst_off + len].copy_from_slice(&src[src_off..src_off + len]);
	};

	// 1. Headers at [0..headers.len())
	let headers = resolve_pe_stub_headers(entry);
	if offset < headers.len() {
		copy_overlay(&mut out, 0, &headers, headers.len());
	}

	// 2. Entry-point stub
	if let Some((ep_off, ep_bytes)) = entry_point_stub(entry)
		&& end > ep_off
		&& offset < ep_off + ep_bytes.len()
	{
		copy_overlay(&mut out, ep_off, ep_bytes, ep_bytes.len());
	}

	// 3. Synthetic .edata section only if overlapped
	if !entry.exports.is_empty()
		&& let Some(sec) = find_edata_section(entry)
	{
		let raw_addr = sec.raw_address as usize;
		let raw_size = sec.raw_size as usize;
		if raw_addr > 0 && raw_size > 0 && end > raw_addr && offset < raw_addr + raw_size {
			let edata = build_synthetic_export_section(
				&entry.name,
				&entry.exports,
				sec.virtual_address,
				Some(raw_size),
			);
			copy_overlay(&mut out, raw_addr, &edata, raw_size);
		}
	}

	out
}

fn score_entry_as_default(entry: &PeStubEntry) -> u32 {
	let mut score = os_priority(&entry.os_id);
	if !entry.exports.is_empty() {
		score += 200;
	}
	if !entry.imports.is_empty() {
		score += 25;
	}
	if entry.version_info.as_ref().and_then(|v| v.file_version.as_ref()).is_some() {
		score += 10;
	}
	if entry.machine == PE_MACHINE_X86 {
		score += 3;
	}
	score
}

/// O(1) lookup registry for virtual PE stub packs, indexed by OS+path, module name,
/// and export name/ordinal.
#[derive(Debug, Default)]
pub struct PeStubRegistry {
	entries: Vec<PeStubEntry>,
	by_os_path: HashMap<String, usize>,
	by_name: HashMap<String, Vec<usize>>,
	default_by_name: HashMap<String, usize>,
	export_by_name: HashMap<String, HashMap<String, PeExportMatch>>,
	export_by_name_lower: HashMap<String, HashMap<String, PeExportMatch>>,
	export_by_ordinal: HashMap<String, HashMap<u32, PeExportMatch>>,
}

impl PeStubRegistry {
	pub fn new(entries: Vec<PeStubEntry>) -> Self {
		let mut reg = Self {
			entries,
			..Default::default()
		};
		reg.build_indexes();
		reg
	}

	fn build_indexes(&mut self) {
		let mut default_scores: HashMap<String, u32> = HashMap::new();
		for idx in 0..self.entries.len() {
			let norm_name = normalize_module_name(&self.entries[idx].name);
			let norm_path = normalize_stub_path(&self.entries[idx].path);
			let os_key = format!("{}:{norm_path}", self.entries[idx].os_id.to_ascii_lowercase());
			self.by_os_path.insert(os_key, idx);

			self.by_name.entry(norm_name.clone()).or_default().push(idx);

			let score = score_entry_as_default(&self.entries[idx]);
			let prev = default_scores.get(&norm_name).copied().unwrap_or(0);
			if !default_scores.contains_key(&norm_name) || score > prev {
				default_scores.insert(norm_name.clone(), score);
				self.default_by_name.insert(norm_name.clone(), idx);
			}

			if !self.entries[idx].exports.is_empty() {
				let exports = self.entries[idx].exports.clone();
				self.index_exports_for_key(&norm_name, &norm_name, &exports);
				let stem = strip_dll_suffix(&norm_name);
				if stem != norm_name {
					self.index_exports_for_key(&stem, &norm_name, &exports);
				}
			}
		}
	}

	fn index_exports_for_key(
		&mut self,
		key: &str,
		canonical_dll_name: &str,
		exports: &[PeStubExport],
	) {
		let exact_map = self.export_by_name.entry(key.to_string()).or_default();
		let lower_map = self.export_by_name_lower.entry(key.to_string()).or_default();
		let ord_map = self.export_by_ordinal.entry(key.to_string()).or_default();

		for exp in exports {
			let m = PeExportMatch {
				dll_name: canonical_dll_name.to_string(),
				name: exp.name.clone(),
				ordinal: exp.ordinal,
				rva: exp.rva,
			};
			if !exp.name.is_empty() {
				exact_map.entry(exp.name.clone()).or_insert_with(|| m.clone());
				lower_map
					.entry(exp.name.to_ascii_lowercase())
					.or_insert_with(|| m.clone());
			}
			if exp.ordinal > 0 {
				ord_map.entry(exp.ordinal).or_insert(m);
			}
		}
	}

	pub fn len(&self) -> usize {
		self.entries.len()
	}

	pub fn is_empty(&self) -> bool {
		self.entries.is_empty()
	}

	pub fn get_by_os_path(&self, os_id: &str, path: &str) -> Option<&PeStubEntry> {
		let key = format!("{}:{}", os_id.to_ascii_lowercase(), normalize_stub_path(path));
		self.by_os_path.get(&key).map(|&i| &self.entries[i])
	}

	pub fn get_entry(&self, name_or_path: &str, os_id: Option<&str>) -> Option<&PeStubEntry> {
		if let Some(os) = os_id
			&& let Some(exact) = self.get_by_os_path(os, name_or_path)
		{
			return Some(exact);
		}
		let norm_name = normalize_module_name(name_or_path);
		if let Some(os) = os_id
			&& let Some(bucket) = self.by_name.get(&norm_name)
		{
			for &idx in bucket {
				if self.entries[idx].os_id.eq_ignore_ascii_case(os) {
					return Some(&self.entries[idx]);
				}
			}
		}
		if let Some(&idx) = self.default_by_name.get(&norm_name) {
			return Some(&self.entries[idx]);
		}
		if !norm_name.contains('.') {
			let with_dll = format!("{norm_name}.dll");
			if let Some(&idx) = self.default_by_name.get(&with_dll) {
				return Some(&self.entries[idx]);
			}
		}
		None
	}

	/// O(1) export resolution by DLL name (with or without `.dll`) and export name
	/// (exact first, case-insensitive fallback) or ordinal (`#123` / `Ordinal#123`).
	pub fn resolve_export(&self, dll_name: &str, proc_name: &str) -> Option<&PeExportMatch> {
		let norm_dll = normalize_module_name(dll_name);
		let lookup_key = if self.export_by_name.contains_key(&norm_dll) {
			norm_dll
		} else {
			strip_dll_suffix(&norm_dll)
		};
		let proc = proc_name.trim();
		if proc.is_empty() {
			return None;
		}
		if let Some(rest) = proc.strip_prefix('#')
			&& let Ok(ord) = rest.parse::<u32>()
		{
			return self.export_by_ordinal.get(&lookup_key)?.get(&ord);
		}
		if proc.len() > 8 && proc[..8].eq_ignore_ascii_case("ordinal#")
			&& let Ok(ord) = proc[8..].parse::<u32>()
		{
			return self.export_by_ordinal.get(&lookup_key)?.get(&ord);
		}
		if let Some(exact) = self.export_by_name.get(&lookup_key).and_then(|m| m.get(proc)) {
			return Some(exact);
		}
		self.export_by_name_lower
			.get(&lookup_key)
			.and_then(|m| m.get(&proc.to_ascii_lowercase()))
	}

	pub fn resolve_export_by_ordinal(&self, dll_name: &str, ordinal: u32) -> Option<&PeExportMatch> {
		let norm_dll = normalize_module_name(dll_name);
		let lookup_key = if self.export_by_ordinal.contains_key(&norm_dll) {
			norm_dll
		} else {
			strip_dll_suffix(&norm_dll)
		};
		self.export_by_ordinal.get(&lookup_key)?.get(&ordinal)
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::pe::PeImage;

	#[test]
	fn virtual_dll_pe32_round_trips_through_pe_parser() {
		let stub = make_virtual_dll_stub(
			"kernel32.dll",
			"win10",
			"C:\\Windows\\System32\\kernel32.dll",
			PE_MACHINE_X86,
			0x7c80_0000,
			&["WriteFile", "CreateFileW", "CloseHandle", "GetLastError"],
		);
		let bytes = materialize_virtual_pe_bytes(&stub, None);
		let img = PeImage::parse(&bytes).expect("synthesized PE32 must parse cleanly");
		assert!(!img.is_pe32_plus());
		assert!(img.is_dll());
		assert_eq!(img.coff.machine, PE_MACHINE_X86);
		assert_eq!(img.optional.image_base, 0x7c80_0000);
		assert_eq!(img.sections.len(), 2);

		let exports = img.exports.as_ref().expect("exports directory must exist");
		assert_eq!(exports.dll_name, "kernel32.dll");
		assert_eq!(exports.number_of_names, 4);
		// Verify lexicographical ordering of exported names
		let names: Vec<&str> = exports.names.iter().map(|n| n.name.as_str()).collect();
		assert_eq!(names, vec!["CloseHandle", "CreateFileW", "GetLastError", "WriteFile"]);
		assert!(exports.by_name("CreateFileW").is_some());

		// Verify x86 DllMain stub at entry point (mov eax, 1; ret 0xc)
		let ep_off = img.rva_to_offset(img.optional.address_of_entry_point).unwrap();
		assert_eq!(&bytes[ep_off..ep_off + 8], &[0xb8, 0x01, 0x00, 0x00, 0x00, 0xc2, 0x0c, 0x00]);
	}

	#[test]
	fn virtual_dll_pe32_plus_and_range_reader_match_materialized() {
		let stub = make_virtual_dll_stub(
			"ntdll.dll",
			"win11",
			"C:\\Windows\\System32\\ntdll.dll",
			PE_MACHINE_X64,
			0x0000_7ff8_0000_0000,
			&["NtCreateFile", "NtClose", "RtlInitUnicodeString"],
		);
		let full = materialize_virtual_pe_bytes(&stub, None);
		let img = PeImage::parse(&full).expect("synthesized PE32+ must parse cleanly");
		assert!(img.is_pe32_plus());
		assert_eq!(img.optional.image_base, 0x0000_7ff8_0000_0000);

		// Verify x64 DllMain stub (mov eax, 1; ret)
		let ep_off = img.rva_to_offset(img.optional.address_of_entry_point).unwrap();
		assert_eq!(&full[ep_off..ep_off + 6], &[0xb8, 0x01, 0x00, 0x00, 0x00, 0xc3]);

		// Verify range reader produces identical bytes across arbitrary windows
		for &(off, len) in &[(0, 64), (0x78, 128), (0x1f0, 48), (0x3f0, 256), (0x410, 64)] {
			let slice = read_virtual_pe_range(&stub, off, len);
			let end = (off + len).min(full.len());
			assert_eq!(slice, &full[off..end], "mismatch at offset {off:#x} len {len}");
		}
	}

	#[test]
	fn stub_registry_resolves_by_name_os_and_ordinal() {
		let k32_xp = make_virtual_dll_stub(
			"kernel32.dll",
			"winxp",
			"C:\\Windows\\System32\\kernel32.dll",
			PE_MACHINE_X86,
			0x7c80_0000,
			&["GetTickCount"],
		);
		let k32_w10 = make_virtual_dll_stub(
			"kernel32.dll",
			"win10",
			"C:\\Windows\\System32\\kernel32.dll",
			PE_MACHINE_X86,
			0x7c80_0000,
			&["GetTickCount", "GetTickCount64"],
		);
		let reg = PeStubRegistry::new(vec![k32_xp, k32_w10]);
		assert_eq!(reg.len(), 2);
		assert_eq!(reg.get_entry("kernel32", None).unwrap().os_id, "win10");
		assert_eq!(reg.get_entry("kernel32.dll", Some("winxp")).unwrap().os_id, "winxp");
		assert!(reg.resolve_export("kernel32", "gettickcount64").is_some());
		assert_eq!(reg.resolve_export("kernel32", "#1").unwrap().name, "GetTickCount");
		assert_eq!(reg.resolve_export("kernel32", "Ordinal#2").unwrap().name, "GetTickCount64");
		assert_eq!(reg.resolve_export_by_ordinal("kernel32.dll", 1).unwrap().ordinal, 1);
	}

	#[test]
	fn base64_decoder_handles_padding_and_whitespace() {
		assert_eq!(decode_base64("TVqQAAMAAAA="), b"MZ\x90\x00\x03\x00\x00\x00");
		assert_eq!(decode_base64("SGVs\nbG8h"), b"Hello!");
	}
}
