//! Import directory (by name and by ordinal), delay-load imports and bound imports.

use super::{PeImage, DIR_BOUND_IMPORT, DIR_DELAY_IMPORT, DIR_IMPORT};
use crate::read::latin1;

/// Longest import or export name read. Mangled C++ names reach a few KB; the loader
/// itself has no limit, this only bounds a corrupt table.
pub const MAX_NAME: usize = 32 * 1024;
const MAX_DESCRIPTORS: usize = 4096;
const MAX_THUNKS: usize = 65536;
/// Totals per import table. Corrupt descriptors can all point at one long thunk array (or
/// every thunk at one long name), which would otherwise multiply into gigabytes.
const MAX_TOTAL_THUNKS: usize = 1 << 20;
const MAX_TOTAL_NAME_BYTES: usize = 64 << 20;

struct Budget {
	thunks: usize,
	name_bytes: usize,
}

impl Budget {
	fn new() -> Budget {
		Budget { thunks: MAX_TOTAL_THUNKS, name_bytes: MAX_TOTAL_NAME_BYTES }
	}
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ImportFunction {
	/// Imported by name (None when imported by ordinal, or the hint/name entry is unreadable).
	pub name: Option<String>,
	/// Imported by ordinal.
	pub ordinal: Option<u16>,
	pub hint: u16,
	/// RVA of the hint/name entry (0 for ordinal imports).
	pub hint_name_rva: u32,
	/// RVA of this function's IAT slot.
	pub iat_rva: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ImportDll {
	pub dll_name: String,
	pub name_rva: u32,
	pub original_first_thunk: u32,
	pub time_date_stamp: u32,
	pub forwarder_chain: u32,
	pub first_thunk: u32,
	pub functions: Vec<ImportFunction>,
	/// The thunk array ran into unmapped memory before its terminating zero.
	pub truncated: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DelayImportDll {
	pub attributes: u32,
	/// True when the descriptor holds RVAs (attributes bit 0); the VC6 format holds VAs.
	pub rva_based: bool,
	pub dll_name: String,
	pub name_rva: u32,
	pub module_handle_rva: u32,
	pub iat_rva: u32,
	pub int_rva: u32,
	pub bound_iat_rva: u32,
	pub unload_iat_rva: u32,
	pub time_date_stamp: u32,
	pub functions: Vec<ImportFunction>,
	pub truncated: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BoundForwarder {
	pub name: String,
	pub time_date_stamp: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BoundImport {
	pub name: String,
	pub time_date_stamp: u32,
	pub forwarders: Vec<BoundForwarder>,
}

pub(crate) fn read_name(img: &PeImage<'_>, rva: u32) -> Option<String> {
	img.cstr_rva(rva, MAX_NAME).map(latin1)
}

/// Walks one import lookup table. `to_rva` converts a hint/name pointer to an RVA (the
/// identity for RVAs, minus the image base for the VC6 delay-load format).
fn walk_thunks(img: &PeImage<'_>, lookup_rva: u32, iat_rva: u32, to_rva: &dyn Fn(u64) -> Option<u32>, budget: &mut Budget) -> (Vec<ImportFunction>, bool) {
	let plus = img.is_pe32_plus();
	let stride: u32 = if plus { 8 } else { 4 };
	let mut out = Vec::new();
	for t in 0..MAX_THUNKS as u32 {
		if budget.thunks == 0 || budget.name_bytes == 0 {
			return (out, true);
		}
		budget.thunks -= 1;
		let Some(at) = lookup_rva.checked_add(t * stride) else { return (out, true) };
		let Some(val) = img.read_ptr(at) else { return (out, true) };
		if val == 0 {
			return (out, false);
		}
		let iat = iat_rva.wrapping_add(t * stride);
		let by_ordinal = if plus { val & (1 << 63) != 0 } else { val & 0x8000_0000 != 0 };
		if by_ordinal {
			out.push(ImportFunction { name: None, ordinal: Some(val as u16), hint: 0, hint_name_rva: 0, iat_rva: iat });
			continue;
		}
		let raw = if plus { val & 0x7fff_ffff } else { val };
		let hn = to_rva(raw).unwrap_or(0);
		let hint = img.read_u16(hn).unwrap_or(0);
		let name = if hn != 0 { hn.checked_add(2).and_then(|r| read_name(img, r)) } else { None };
		budget.name_bytes = budget.name_bytes.saturating_sub(name.as_ref().map_or(0, |n| n.len()));
		out.push(ImportFunction { name, ordinal: None, hint, hint_name_rva: hn, iat_rva: iat });
	}
	(out, true)
}

pub fn parse_imports(img: &PeImage<'_>) -> Vec<ImportDll> {
	let mut out = Vec::new();
	let Some(dir) = img.directory(DIR_IMPORT) else { return out };
	let ident = |v: u64| u32::try_from(v).ok();
	let mut budget = Budget::new();
	for i in 0..MAX_DESCRIPTORS as u32 {
		let Some(d) = dir.virtual_address.checked_add(i * 20) else { break };
		let mut b = [0u8; 20];
		if !img.read_into(d, &mut b) {
			break;
		}
		let f = |o: usize| u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]);
		let (oft, tds, fwd, name_rva, ft) = (f(0), f(4), f(8), f(12), f(16));
		if oft == 0 && tds == 0 && fwd == 0 && name_rva == 0 && ft == 0 {
			break;
		}
		let dll_name = if name_rva != 0 { read_name(img, name_rva).unwrap_or_default() } else { String::new() };
		let lookup = if oft != 0 { oft } else { ft };
		let (functions, truncated) = if lookup != 0 { walk_thunks(img, lookup, ft, &ident, &mut budget) } else { (Vec::new(), false) };
		out.push(ImportDll {
			dll_name,
			name_rva,
			original_first_thunk: oft,
			time_date_stamp: tds,
			forwarder_chain: fwd,
			first_thunk: ft,
			functions,
			truncated,
		});
	}
	out
}

pub fn parse_delay_imports(img: &PeImage<'_>) -> Vec<DelayImportDll> {
	let mut out = Vec::new();
	let Some(dir) = img.directory(DIR_DELAY_IMPORT) else { return out };
	let base = img.image_base();
	let mut budget = Budget::new();
	for i in 0..MAX_DESCRIPTORS as u32 {
		let Some(d) = dir.virtual_address.checked_add(i * 32) else { break };
		let mut b = [0u8; 32];
		if !img.read_into(d, &mut b) {
			break;
		}
		let f = |o: usize| u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]);
		let attrs = f(0);
		let fields = [f(4), f(8), f(12), f(16), f(20), f(24)];
		if attrs == 0 && fields.iter().all(|&v| v == 0) && f(28) == 0 {
			break;
		}
		if fields[0] == 0 {
			break;
		}
		let rva_based = attrs & 1 != 0;
		let conv = |v: u32| -> u32 {
			if rva_based || v == 0 { v } else { (v as u64).wrapping_sub(base) as u32 }
		};
		let to_rva = |v: u64| -> Option<u32> {
			if rva_based { u32::try_from(v).ok() } else { v.checked_sub(base).and_then(|r| u32::try_from(r).ok()) }
		};
		let name_rva = conv(fields[0]);
		let iat_rva = conv(fields[2]);
		let int_rva = conv(fields[3]);
		let (functions, truncated) = if int_rva != 0 { walk_thunks(img, int_rva, iat_rva, &to_rva, &mut budget) } else { (Vec::new(), false) };
		out.push(DelayImportDll {
			attributes: attrs,
			rva_based,
			dll_name: read_name(img, name_rva).unwrap_or_default(),
			name_rva,
			module_handle_rva: conv(fields[1]),
			iat_rva,
			int_rva,
			bound_iat_rva: conv(fields[4]),
			unload_iat_rva: conv(fields[5]),
			time_date_stamp: f(28),
			functions,
			truncated,
		});
	}
	out
}

pub fn parse_bound_imports(img: &PeImage<'_>) -> Vec<BoundImport> {
	let mut out = Vec::new();
	let Some(dir) = img.directory(DIR_BOUND_IMPORT) else { return out };
	let start = dir.virtual_address;
	let end = start as u64 + dir.size as u64;
	let mut pos = start as u64;
	let name_at = |off: u16| read_name(img, start.wrapping_add(off as u32)).unwrap_or_default();
	while pos + 8 <= end && out.len() < MAX_DESCRIPTORS {
		let p = pos as u32;
		let (Some(tds), Some(name_off), Some(nfwd)) = (img.read_u32(p), img.read_u16(p + 4), img.read_u16(p + 6)) else { break };
		if tds == 0 && name_off == 0 {
			break;
		}
		pos += 8;
		let mut forwarders = Vec::new();
		for _ in 0..nfwd {
			if pos + 8 > end {
				break;
			}
			let q = pos as u32;
			let (Some(ftds), Some(fname)) = (img.read_u32(q), img.read_u16(q + 4)) else { break };
			forwarders.push(BoundForwarder { name: name_at(fname), time_date_stamp: ftds });
			pos += 8;
		}
		out.push(BoundImport { name: name_at(name_off), time_date_stamp: tds, forwarders });
	}
	out
}
