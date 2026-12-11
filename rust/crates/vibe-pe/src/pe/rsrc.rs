//! Resource directory tree (.rsrc), flattened to type/name/language leaves in directory
//! order (named entries, then ascending ids, as the file stores them). Typed decoding of
//! the leaf data lives in [`crate::resource`].

use super::{PeImage, DIR_RESOURCE};
use crate::{ResId, WStr};

const MAX_ENTRIES_PER_DIR: u32 = 4096;
const MAX_LEAVES: usize = 1 << 18;
/// Total name code units decoded. Directories may be shared (a DAG), so one long name can
/// otherwise be decoded once per leaf under it.
const MAX_NAME_UNITS: usize = 16 << 20;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResourceEntry {
	pub type_id: ResId,
	pub name: ResId,
	/// Language id (0 when the leaf sits above the language level or is named).
	pub lang: u32,
	pub data_rva: u32,
	pub size: u32,
	pub code_page: u32,
}

impl ResourceEntry {
	pub fn type_number(&self) -> Option<u32> {
		self.type_id.id()
	}
}

struct Walker<'i, 'a> {
	img: &'i PeImage<'a>,
	base: u32,
	size: u32,
	out: Vec<ResourceEntry>,
	path: Vec<u32>,
	name_units: usize,
}

impl Walker<'_, '_> {
	fn string(&mut self, off: u32) -> WStr {
		if off as u64 + 2 > self.size as u64 {
			return WStr::default();
		}
		let at = self.base.wrapping_add(off);
		let Some(n) = self.img.read_u16(at) else { return WStr::default() };
		if n as usize > self.name_units {
			self.name_units = 0;
			return WStr::default();
		}
		self.name_units -= n as usize;
		match self.img.bytes_rva(at.wrapping_add(2), n as usize * 2) {
			Some(b) => WStr(b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect()),
			None => WStr::default(),
		}
	}

	fn dir(&mut self, off: u32, depth: u32, type_key: Option<&ResId>, name_key: Option<&ResId>) {
		if depth > 3 || self.path.contains(&off) || off as u64 + 16 > self.size as u64 {
			return;
		}
		let at = self.base.wrapping_add(off);
		let (Some(named), Some(ids)) = (self.img.read_u16(at.wrapping_add(12)), self.img.read_u16(at.wrapping_add(14))) else { return };
		self.path.push(off);
		let total = (named as u32 + ids as u32).min(MAX_ENTRIES_PER_DIR);
		for i in 0..total {
			if self.out.len() >= MAX_LEAVES || self.name_units == 0 {
				break;
			}
			let eoff = off as u64 + 16 + i as u64 * 8;
			if eoff + 8 > self.size as u64 {
				break;
			}
			let ea = self.base.wrapping_add(eoff as u32);
			let (Some(name_or_id), Some(target)) = (self.img.read_u32(ea), self.img.read_u32(ea.wrapping_add(4))) else { break };
			let key = if name_or_id & 0x8000_0000 != 0 { ResId::Name(self.string(name_or_id & 0x7fff_ffff)) } else { ResId::Id(name_or_id) };
			let sub = target & 0x8000_0000 != 0;
			let toff = target & 0x7fff_ffff;
			if sub {
				// subdirectories below the language level are not part of the format
				if depth == 0 {
					self.dir(toff, 1, Some(&key), None);
				} else if depth == 1 {
					self.dir(toff, 2, type_key, Some(&key));
				}
				continue;
			}
			if toff as u64 + 16 > self.size as u64 {
				continue;
			}
			let la = self.base.wrapping_add(toff);
			let (Some(data_rva), Some(size), Some(code_page)) =
				(self.img.read_u32(la), self.img.read_u32(la.wrapping_add(4)), self.img.read_u32(la.wrapping_add(8)))
			else {
				continue;
			};
			// every leaf owns a copy of its type and name strings: a long type name over
			// 2^18 shared leaves would be 32 GiB, so the copies draw on the same budget
			let units = |k: Option<&ResId>| match k {
				Some(ResId::Name(s)) => s.0.len().max(1),
				_ => 0,
			};
			let copied = units(if depth == 0 { Some(&key) } else { type_key }) + units(if depth == 1 { Some(&key) } else { name_key });
			if copied > self.name_units {
				self.name_units = 0;
				break;
			}
			self.name_units -= copied;
			let type_id = if depth == 0 { key.clone() } else { type_key.cloned().unwrap_or(ResId::Id(0)) };
			let name = if depth == 1 { key.clone() } else { name_key.cloned().unwrap_or(ResId::Id(0)) };
			let lang = match (&key, depth >= 2) {
				(ResId::Id(v), true) => *v,
				_ => 0,
			};
			self.out.push(ResourceEntry { type_id, name, lang, data_rva, size, code_page });
		}
		self.path.pop();
	}
}

pub fn parse_resources(img: &PeImage<'_>) -> Vec<ResourceEntry> {
	let Some(dir) = img.data_directories.get(DIR_RESOURCE).copied() else { return Vec::new() };
	if dir.virtual_address == 0 || dir.size < 16 {
		return Vec::new();
	}
	let mut w = Walker { img, base: dir.virtual_address, size: dir.size, out: Vec::new(), path: Vec::new(), name_units: MAX_NAME_UNITS };
	w.dir(0, 0, None, None);
	w.out
}

/// Picks the leaf Windows' FindResource would return for a type and name: the requested
/// language, else US English (0x409), else neutral (0), else the first.
pub fn find<'e>(entries: &'e [ResourceEntry], type_id: &ResId, name: &ResId, lang: Option<u32>) -> Option<&'e ResourceEntry> {
	let eq = |a: &ResId, b: &ResId| match (a, b) {
		(ResId::Id(x), ResId::Id(y)) => x == y,
		(ResId::Name(x), ResId::Name(y)) => x.to_string_lossy().to_uppercase() == y.to_string_lossy().to_uppercase(),
		_ => false,
	};
	let mut matches = entries.iter().filter(|e| eq(&e.type_id, type_id) && eq(&e.name, name));
	if let Some(l) = lang.filter(|l| *l != 0) {
		return matches.find(|e| e.lang == l);
	}
	let all: Vec<&ResourceEntry> = matches.collect();
	all.iter().find(|e| e.lang == 0x409).or_else(|| all.iter().find(|e| e.lang == 0)).or_else(|| all.first()).copied()
}
