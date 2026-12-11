//! MZ (DOS) executable header, relocation table and the Rich header MSVC linkers write
//! between the DOS stub and the PE header.

use crate::read::{slice, u16_at, u32_at};
use crate::{Error, ErrorKind};

pub const DOS_MAGIC: u16 = 0x5a4d;
pub const DOS_MAGIC_SWAPPED: u16 = 0x4d5a;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DosHeader {
	pub e_magic: u16,
	pub e_cblp: u16,
	pub e_cp: u16,
	pub e_crlc: u16,
	pub e_cparhdr: u16,
	pub e_minalloc: u16,
	pub e_maxalloc: u16,
	pub e_ss: u16,
	pub e_sp: u16,
	pub e_csum: u16,
	pub e_ip: u16,
	pub e_cs: u16,
	pub e_lfarlc: u16,
	pub e_ovno: u16,
	pub e_oemid: u16,
	pub e_oeminfo: u16,
	/// 0 when the file is shorter than 0x40 bytes (a plain DOS program with a short header).
	pub e_lfanew: u32,
}

impl DosHeader {
	/// Parses the 28-byte DOS header plus the extended fields when the file has them.
	/// Accepts both "MZ" and the "ZM" spelling DOS also loads.
	pub fn parse(data: &[u8]) -> Result<DosHeader, Error> {
		if data.len() < 28 {
			return Err(Error::new(ErrorKind::TooSmall, "File too small for an MZ header"));
		}
		let e_magic = u16_at(data, 0).unwrap_or(0);
		if e_magic != DOS_MAGIC && e_magic != DOS_MAGIC_SWAPPED {
			return Err(Error::new(ErrorKind::BadMagic, format!("Invalid DOS magic: expected 0x5a4d (MZ), got 0x{e_magic:04x}")));
		}
		let w = |o| u16_at(data, o).unwrap_or(0);
		Ok(DosHeader {
			e_magic,
			e_cblp: w(2),
			e_cp: w(4),
			e_crlc: w(6),
			e_cparhdr: w(8),
			e_minalloc: w(10),
			e_maxalloc: w(12),
			e_ss: w(14),
			e_sp: w(16),
			e_csum: w(18),
			e_ip: w(20),
			e_cs: w(22),
			e_lfarlc: w(24),
			e_ovno: w(26),
			e_oemid: w(0x24),
			e_oeminfo: w(0x26),
			e_lfanew: if data.len() >= 0x40 { u32_at(data, 0x3c).unwrap_or(0) } else { 0 },
		})
	}

	/// Header size in bytes (e_cparhdr paragraphs).
	pub fn header_size(&self) -> u32 {
		self.e_cparhdr as u32 * 16
	}

	/// Bytes DOS loads as the program image: the 512-byte pages minus the partial last
	/// page and the header, as DOS computes it.
	pub fn image_size(&self) -> u32 {
		let pages = self.e_cp as u32;
		let mut total = pages.saturating_mul(512);
		if self.e_cblp != 0 && pages > 0 {
			total = total.saturating_sub(512 - (self.e_cblp as u32 & 0x1ff));
		}
		total.saturating_sub(self.header_size())
	}
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DosRelocation {
	pub offset: u16,
	pub segment: u16,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MzImage {
	pub header: DosHeader,
	pub relocations: Vec<DosRelocation>,
	/// File offset where the load module starts.
	pub image_offset: u32,
	pub image_size: u32,
}

impl MzImage {
	pub fn parse(data: &[u8]) -> Result<MzImage, Error> {
		let header = DosHeader::parse(data)?;
		let mut relocations = Vec::new();
		let base = header.e_lfarlc as usize;
		for i in 0..header.e_crlc as usize {
			let off = base + i * 4;
			let (Some(offset), Some(segment)) = (u16_at(data, off), u16_at(data, off + 2)) else { break };
			relocations.push(DosRelocation { offset, segment });
		}
		let image_offset = header.header_size();
		let image_size = header.image_size();
		Ok(MzImage { header, relocations, image_offset, image_size })
	}
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RichEntry {
	/// Tool id (high 16 bits of the comp.id).
	pub product_id: u16,
	/// Tool build number (low 16 bits of the comp.id).
	pub build: u16,
	pub count: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RichHeader {
	/// File offset of the "DanS" marker.
	pub offset: u32,
	pub key: u32,
	pub entries: Vec<RichEntry>,
}

/// Finds and decodes the Rich header: the XOR-masked "DanS" block MSVC link.exe writes
/// after the DOS stub, ending with "Rich" and the key. Present only in PE files.
pub fn parse_rich_header(data: &[u8], e_lfanew: u32) -> Option<RichHeader> {
	let end = (e_lfanew as usize).min(data.len());
	if end < 0x80 {
		return None;
	}
	let region = slice(data, 0, end)?;
	let mut rich_at = None;
	let mut i = 0x40;
	while i + 8 <= region.len() {
		if &region[i..i + 4] == b"Rich" {
			rich_at = Some(i);
			break;
		}
		i += 4;
	}
	let rich_at = rich_at?;
	let key = u32_at(region, rich_at + 4)?;
	let mut start = None;
	let mut j = rich_at;
	while j >= 0x40 + 4 {
		j -= 4;
		if u32_at(region, j)? ^ key == 0x536e_6144 {
			start = Some(j);
			break;
		}
	}
	let start = start?;
	// "DanS" is followed by three zero dwords (masked) before the comp.id/count pairs
	let mut entries = Vec::new();
	let mut p = start + 16;
	while p + 8 <= rich_at {
		let id = u32_at(region, p)? ^ key;
		let count = u32_at(region, p + 4)? ^ key;
		entries.push(RichEntry { product_id: (id >> 16) as u16, build: id as u16, count });
		p += 8;
	}
	Some(RichHeader { offset: start as u32, key, entries })
}
