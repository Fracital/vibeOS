//! CLI header (IMAGE_COR20_HEADER) and the metadata root it points at, as described in
//! ECMA-335 partition II, sections 25.3.3 and 24.2. Enough for the mscoree/.NET runtime
//! to find the metadata streams, entry point token and vtable fixups.

use super::{DataDirectory, PeImage, DIR_CLR};
use crate::read::{cstr, latin1, u16_at, u32_at, u64_at, u8_at};

pub const COMIMAGE_FLAGS_ILONLY: u32 = 0x0000_0001;
pub const COMIMAGE_FLAGS_32BITREQUIRED: u32 = 0x0000_0002;
pub const COMIMAGE_FLAGS_STRONGNAMESIGNED: u32 = 0x0000_0008;
pub const COMIMAGE_FLAGS_NATIVE_ENTRYPOINT: u32 = 0x0000_0010;
pub const COMIMAGE_FLAGS_32BITPREFERRED: u32 = 0x0002_0000;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MetadataStream {
	pub name: String,
	/// Offset from the metadata root.
	pub offset: u32,
	pub size: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TablesHeader {
	pub major_version: u8,
	pub minor_version: u8,
	pub heap_sizes: u8,
	pub valid: u64,
	pub sorted: u64,
	/// (table index 0-63, row count) for every bit set in `valid`.
	pub row_counts: Vec<(u8, u32)>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VTableFixup {
	pub rva: u32,
	pub count: u16,
	pub kind: u16,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ClrHeader {
	pub cb: u32,
	pub major_runtime_version: u16,
	pub minor_runtime_version: u16,
	pub metadata: DataDirectory,
	pub flags: u32,
	/// Metadata token, or an RVA when COMIMAGE_FLAGS_NATIVE_ENTRYPOINT is set.
	pub entry_point: u32,
	pub resources: DataDirectory,
	pub strong_name_signature: DataDirectory,
	pub code_manager_table: DataDirectory,
	pub vtable_fixups: DataDirectory,
	pub export_address_table_jumps: DataDirectory,
	pub managed_native_header: DataDirectory,
	/// Metadata root ("BSJB") fields, when readable.
	pub metadata_version: Option<String>,
	pub metadata_major: u16,
	pub metadata_minor: u16,
	pub streams: Vec<MetadataStream>,
	pub tables: Option<TablesHeader>,
	pub fixups: Vec<VTableFixup>,
}

fn dd(b: &[u8], o: usize) -> DataDirectory {
	DataDirectory { virtual_address: u32_at(b, o).unwrap_or(0), size: u32_at(b, o + 4).unwrap_or(0) }
}

pub fn parse_clr(img: &PeImage<'_>) -> Option<ClrHeader> {
	let dir = img.directory(DIR_CLR)?;
	let b = img.bytes_rva(dir.virtual_address, 72)?;
	let mut h = ClrHeader {
		cb: u32_at(&b, 0)?,
		major_runtime_version: u16_at(&b, 4)?,
		minor_runtime_version: u16_at(&b, 6)?,
		metadata: dd(&b, 8),
		flags: u32_at(&b, 16)?,
		entry_point: u32_at(&b, 20)?,
		resources: dd(&b, 24),
		strong_name_signature: dd(&b, 32),
		code_manager_table: dd(&b, 40),
		vtable_fixups: dd(&b, 48),
		export_address_table_jumps: dd(&b, 56),
		managed_native_header: dd(&b, 64),
		..Default::default()
	};
	parse_metadata_root(img, &mut h);
	if h.vtable_fixups.virtual_address != 0 {
		for i in 0..(h.vtable_fixups.size / 8).min(4096) {
			let at = h.vtable_fixups.virtual_address.wrapping_add(i * 8);
			let (Some(rva), Some(count), Some(kind)) = (img.read_u32(at), img.read_u16(at.wrapping_add(4)), img.read_u16(at.wrapping_add(6))) else { break };
			h.fixups.push(VTableFixup { rva, count, kind });
		}
	}
	Some(h)
}

fn parse_metadata_root(img: &PeImage<'_>, h: &mut ClrHeader) {
	if h.metadata.virtual_address == 0 || h.metadata.size < 16 {
		return;
	}
	let len = h.metadata.size.min(64 << 20) as usize;
	let Some(m) = img.bytes_rva(h.metadata.virtual_address, len).or_else(|| img.bytes_rva(h.metadata.virtual_address, 4096.min(len))) else { return };
	if u32_at(&m, 0) != Some(0x424a_5342) {
		return;
	}
	h.metadata_major = u16_at(&m, 4).unwrap_or(0);
	h.metadata_minor = u16_at(&m, 6).unwrap_or(0);
	let vlen = u32_at(&m, 12).unwrap_or(0) as usize;
	if vlen > 255 {
		return;
	}
	h.metadata_version = Some(latin1(cstr(&m, 16, vlen).unwrap_or(&[])));
	let mut p = 16 + vlen;
	let Some(nstreams) = u16_at(&m, p + 2) else { return };
	p += 4;
	for _ in 0..nstreams.min(64) {
		let (Some(offset), Some(size)) = (u32_at(&m, p), u32_at(&m, p + 4)) else { return };
		let Some(name) = cstr(&m, p + 8, 32) else { return };
		h.streams.push(MetadataStream { name: latin1(name), offset, size });
		p += 8 + ((name.len() + 1 + 3) & !3);
	}
	let tables = h.streams.iter().find(|s| s.name == "#~" || s.name == "#-").map(|s| s.offset as usize);
	if let Some(t) = tables {
		let (Some(maj), Some(min), Some(hs), Some(valid), Some(sorted)) =
			(u8_at(&m, t + 4), u8_at(&m, t + 5), u8_at(&m, t + 6), u64_at(&m, t + 8), u64_at(&m, t + 16))
		else {
			return;
		};
		let mut th = TablesHeader { major_version: maj, minor_version: min, heap_sizes: hs, valid, sorted, row_counts: Vec::new() };
		let mut q = t + 24;
		for bit in 0..64u8 {
			if valid & (1u64 << bit) != 0 {
				let Some(rows) = u32_at(&m, q) else { break };
				th.row_counts.push((bit, rows));
				q += 4;
			}
		}
		h.tables = Some(th);
	}
}
