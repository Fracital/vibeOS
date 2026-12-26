//! Windows CE ROM/XIP image header (`ROM_SIGNATURE`, `ROMHDR`, `TOCentry`, `FILESentry`)
//! and Object Store / CEDB / EDB container header parser.

pub const ROM_SIGNATURE_OFFSET: usize = 0x40;
/// `"ECEC"` (`0x43454345` little-endian).
pub const ROM_SIGNATURE: u32 = 0x4345_4345;
pub const ROMHDR_SIZE: usize = 84;
pub const TOC_ENTRY_SIZE: usize = 32;
pub const FILES_ENTRY_SIZE: usize = 28;

/// `"CEDB"` (`0x42444543` LE) and `"EDB\0"` (`0x00424445` LE).
pub const CEDB_MAGIC: u32 = 0x4244_4543;
pub const EDB_MAGIC: u32 = 0x0042_4445;
pub const CEDB_HEADER_SIZE: usize = 24;

#[inline]
pub fn rd_u16(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}
#[inline]
pub fn rd_u32(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RomHdr {
    pub valid: u32,
    pub dll_first: u32,
    pub dll_last: u32,
    pub phys_first: u32,
    pub phys_len: u32,
    pub num_mods: u32,
    pub ul_ram_start: u32,
    pub ul_ram_free: u32,
    pub ul_ram_end: u32,
    pub ul_copy_entries: u32,
    pub ul_copy_offset: u32,
    pub num_files: u32,
    pub ul_kernel_flags: u32,
    pub ul_fs_ram_percent: u32,
    pub ul_cpu_type: u16,
    pub us_misc_flags: u16,
}

/// Parses a `ROMHDR` struct either starting at offset `0` or following the
/// `ROM_SIGNATURE` (`0x43454345`) at offset `ROM_SIGNATURE_OFFSET` (0x40).
pub fn parse_romhdr(data: &[u8]) -> RomHdr {
    let base = if data.len() >= ROM_SIGNATURE_OFFSET + 8
        && rd_u32(data, ROM_SIGNATURE_OFFSET) == ROM_SIGNATURE
    {
        let toc_off = rd_u32(data, ROM_SIGNATURE_OFFSET + 4) as usize;
        if toc_off + ROMHDR_SIZE <= data.len() {
            toc_off
        } else {
            return RomHdr::default();
        }
    } else if data.len() >= ROMHDR_SIZE {
        0
    } else {
        return RomHdr::default();
    };

    if base + ROMHDR_SIZE > data.len() {
        return RomHdr::default();
    }

    RomHdr {
        valid: 1,
        dll_first: rd_u32(data, base),
        dll_last: rd_u32(data, base + 4),
        phys_first: rd_u32(data, base + 8),
        phys_len: rd_u32(data, base + 12),
        num_mods: rd_u32(data, base + 16),
        ul_ram_start: rd_u32(data, base + 20),
        ul_ram_free: rd_u32(data, base + 24),
        ul_ram_end: rd_u32(data, base + 28),
        ul_copy_entries: rd_u32(data, base + 32),
        ul_copy_offset: rd_u32(data, base + 36),
        num_files: rd_u32(data, base + 48),
        ul_kernel_flags: rd_u32(data, base + 52),
        ul_fs_ram_percent: rd_u32(data, base + 56),
        ul_cpu_type: rd_u16(data, base + 76),
        us_misc_flags: rd_u16(data, base + 78),
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TocEntry {
    pub valid: u32,
    pub dw_file_attributes: u32,
    pub n_file_size: u32,
    pub lpsz_file_name_ptr: u32,
    pub ul_e32_offset: u32,
    pub ul_o32_offset: u32,
    pub ul_load_offset: u32,
}

pub fn parse_toc_entry(data: &[u8], off: usize) -> TocEntry {
    if off + TOC_ENTRY_SIZE > data.len() {
        return TocEntry::default();
    }
    TocEntry {
        valid: 1,
        dw_file_attributes: rd_u32(data, off),
        // FILETIME is 8 bytes at off+4..off+12
        n_file_size: rd_u32(data, off + 12),
        lpsz_file_name_ptr: rd_u32(data, off + 16),
        ul_e32_offset: rd_u32(data, off + 20),
        ul_o32_offset: rd_u32(data, off + 24),
        ul_load_offset: rd_u32(data, off + 28),
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CedbHeader {
    pub valid: u32,
    pub is_edb: u32,
    pub version: u32,
    pub db_count: u32,
    pub total_records: u32,
    pub next_oid: u32,
}

pub fn parse_cedb_header(data: &[u8]) -> CedbHeader {
    if data.len() < CEDB_HEADER_SIZE {
        return CedbHeader::default();
    }
    let magic = rd_u32(data, 0);
    let is_edb = if magic == EDB_MAGIC {
        1
    } else if magic == CEDB_MAGIC {
        0
    } else {
        return CedbHeader::default();
    };
    CedbHeader {
        valid: 1,
        is_edb,
        version: rd_u32(data, 4),
        db_count: rd_u32(data, 8),
        total_records: rd_u32(data, 12),
        next_oid: rd_u32(data, 16),
    }
}
