//! Base relocation blocks (.reloc).

use super::{PeImage, DIR_BASERELOC};

pub const REL_ABSOLUTE: u8 = 0;
pub const REL_HIGH: u8 = 1;
pub const REL_LOW: u8 = 2;
pub const REL_HIGHLOW: u8 = 3;
/// Takes two slots: the second holds the low 16 bits used to round the adjustment.
pub const REL_HIGHADJ: u8 = 4;
pub const REL_DIR64: u8 = 10;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Reloc {
	pub kind: u8,
	/// Offset within the 4 KB page.
	pub offset: u16,
	/// The extra slot of an IMAGE_REL_BASED_HIGHADJ entry.
	pub param: Option<u16>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RelocBlock {
	pub page_rva: u32,
	pub block_size: u32,
	pub entries: Vec<Reloc>,
}

impl RelocBlock {
	/// RVAs of the entries that patch memory (everything but ABSOLUTE padding).
	pub fn targets(&self) -> impl Iterator<Item = (u8, u32)> + '_ {
		self.entries.iter().filter(|r| r.kind != REL_ABSOLUTE).map(|r| (r.kind, self.page_rva.wrapping_add(r.offset as u32)))
	}
}

/// Walks blocks the way the loader does: stop at a block smaller than its 8-byte header
/// or one that runs past the directory.
pub fn parse_relocations(img: &PeImage<'_>) -> Vec<RelocBlock> {
	let mut out = Vec::new();
	let Some(dir) = img.directory(DIR_BASERELOC) else { return out };
	let end = dir.virtual_address as u64 + dir.size as u64;
	let mut cur = dir.virtual_address as u64;
	while cur + 8 <= end {
		let c = cur as u32;
		let (Some(page_rva), Some(block_size)) = (img.read_u32(c), img.read_u32(c + 4)) else { break };
		if block_size < 8 || cur + block_size as u64 > end {
			break;
		}
		let count = ((block_size - 8) / 2) as usize;
		let Some(raw) = img.bytes_rva(c + 8, count * 2) else { break };
		let mut entries = Vec::with_capacity(count);
		let mut i = 0;
		while i < count {
			let v = u16::from_le_bytes([raw[i * 2], raw[i * 2 + 1]]);
			let kind = (v >> 12) as u8;
			let mut r = Reloc { kind, offset: v & 0x0fff, param: None };
			if kind == REL_HIGHADJ && i + 1 < count {
				i += 1;
				r.param = Some(u16::from_le_bytes([raw[i * 2], raw[i * 2 + 1]]));
			}
			entries.push(r);
			i += 1;
		}
		out.push(RelocBlock { page_rva, block_size, entries });
		cur += block_size as u64;
	}
	out
}
