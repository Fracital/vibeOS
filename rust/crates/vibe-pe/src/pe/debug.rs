//! Debug directory entries and their CodeView (RSDS, NB10) records.

use super::{PeImage, DIR_DEBUG};
use crate::read::{cstr, latin1, slice, u32_at};

pub const DEBUG_TYPE_CODEVIEW: u32 = 2;

pub fn debug_type_name(t: u32) -> &'static str {
	match t {
		0 => "unknown",
		1 => "coff",
		2 => "codeview",
		3 => "fpo",
		4 => "misc",
		5 => "exception",
		6 => "fixup",
		7 => "omap_to_src",
		8 => "omap_from_src",
		9 => "borland",
		10 => "reserved10",
		11 => "clsid",
		12 => "vc_feature",
		13 => "pogo",
		14 => "iltcg",
		15 => "mpx",
		16 => "repro",
		17 => "embedded_portable_pdb",
		19 => "pdbchecksum",
		20 => "ex_dllcharacteristics",
		_ => "other",
	}
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CodeView {
	/// "RSDS" or "NB10".
	pub signature: String,
	/// RSDS GUID in registry form, or the NB10 timestamp signature as 8 hex digits.
	pub guid: String,
	pub age: u32,
	pub pdb_path: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DebugEntry {
	pub characteristics: u32,
	pub time_date_stamp: u32,
	pub major_version: u16,
	pub minor_version: u16,
	pub debug_type: u32,
	pub size_of_data: u32,
	pub address_of_raw_data: u32,
	pub pointer_to_raw_data: u32,
	pub codeview: Option<CodeView>,
	/// IMAGE_DLLCHARACTERISTICS_EX_* bits of an ex_dllcharacteristics entry (CET shadow stack and friends).
	pub ex_dll_characteristics: Option<u32>,
}

fn guid_string(b: &[u8]) -> String {
	let d1 = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
	let d2 = u16::from_le_bytes([b[4], b[5]]);
	let d3 = u16::from_le_bytes([b[6], b[7]]);
	format!(
		"{{{d1:08X}-{d2:04X}-{d3:04X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}}}",
		b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
	)
}

fn codeview(data: &[u8]) -> Option<CodeView> {
	let sig = slice(data, 0, 4)?;
	if sig == b"RSDS" {
		let g = slice(data, 4, 16)?;
		return Some(CodeView {
			signature: "RSDS".into(),
			guid: guid_string(g),
			age: u32_at(data, 20)?,
			pdb_path: latin1(cstr(data, 24, 4096).unwrap_or(&[])),
		});
	}
	if sig == b"NB10" {
		return Some(CodeView {
			signature: "NB10".into(),
			guid: format!("{:08X}", u32_at(data, 8)?),
			age: u32_at(data, 12)?,
			pdb_path: latin1(cstr(data, 16, 4096).unwrap_or(&[])),
		});
	}
	None
}

pub fn parse_debug(img: &PeImage<'_>) -> Vec<DebugEntry> {
	let mut out = Vec::new();
	let Some(dir) = img.directory(DIR_DEBUG) else { return out };
	let n = (dir.size / 28).min(256);
	for i in 0..n {
		let mut b = [0u8; 28];
		if !img.read_into(dir.virtual_address.wrapping_add(i * 28), &mut b) {
			break;
		}
		let d = |o: usize| u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]);
		let w = |o: usize| u16::from_le_bytes([b[o], b[o + 1]]);
		let mut e = DebugEntry {
			characteristics: d(0),
			time_date_stamp: d(4),
			major_version: w(8),
			minor_version: w(10),
			debug_type: d(12),
			size_of_data: d(16),
			address_of_raw_data: d(20),
			pointer_to_raw_data: d(24),
			codeview: None,
			ex_dll_characteristics: None,
		};
		// the file pointer works even for debug data outside any section
		let payload = if e.pointer_to_raw_data != 0 {
			slice(img.data, e.pointer_to_raw_data as usize, e.size_of_data.min(1 << 16) as usize)
		} else if e.address_of_raw_data != 0 {
			img.slice_rva(e.address_of_raw_data, e.size_of_data.min(1 << 16) as usize)
		} else {
			None
		};
		if let Some(p) = payload {
			if e.debug_type == DEBUG_TYPE_CODEVIEW {
				e.codeview = codeview(p);
			} else if e.debug_type == 20 {
				e.ex_dll_characteristics = u32_at(p, 0);
			}
		}
		out.push(e);
	}
	out
}
