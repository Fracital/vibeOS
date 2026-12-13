//! Binary parser, virtual image mapper, and base relocation engine for
//! DOS MZ, Win16 NE (New Executable), Win32 PE32, and Win64 PE32+ images.

use std::fmt;

pub const DOS_MAGIC: u16 = 0x5A4D; // "MZ"
pub const NE_MAGIC: u16 = 0x454E; // "NE"
pub const PE_SIGNATURE: u32 = 0x0000_4550; // "PE\0\0"

pub const PE32_MAGIC: u16 = 0x010B;
pub const PE32PLUS_MAGIC: u16 = 0x020B;

pub const IMAGE_FILE_MACHINE_I386: u16 = 0x014C;
pub const IMAGE_FILE_MACHINE_AMD64: u16 = 0x8664;
pub const IMAGE_FILE_MACHINE_ARM64: u16 = 0xAA64;

pub const IMAGE_FILE_EXECUTABLE_IMAGE: u16 = 0x0002;
pub const IMAGE_FILE_DLL: u16 = 0x2000;

pub const IMAGE_DIRECTORY_ENTRY_EXPORT: usize = 0;
pub const IMAGE_DIRECTORY_ENTRY_IMPORT: usize = 1;
pub const IMAGE_DIRECTORY_ENTRY_RESOURCE: usize = 2;
pub const IMAGE_DIRECTORY_ENTRY_EXCEPTION: usize = 3;
pub const IMAGE_DIRECTORY_ENTRY_SECURITY: usize = 4;
pub const IMAGE_DIRECTORY_ENTRY_BASERELOC: usize = 5;
pub const IMAGE_DIRECTORY_ENTRY_DEBUG: usize = 6;
pub const IMAGE_DIRECTORY_ENTRY_ARCHITECTURE: usize = 7;
pub const IMAGE_DIRECTORY_ENTRY_GLOBALPTR: usize = 8;
pub const IMAGE_DIRECTORY_ENTRY_TLS: usize = 9;
pub const IMAGE_DIRECTORY_ENTRY_LOAD_CONFIG: usize = 10;
pub const IMAGE_DIRECTORY_ENTRY_BOUND_IMPORT: usize = 11;
pub const IMAGE_DIRECTORY_ENTRY_IAT: usize = 12;
pub const IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT: usize = 13;
pub const IMAGE_DIRECTORY_ENTRY_COM_DESCRIPTOR: usize = 14;

pub const IMAGE_REL_BASED_ABSOLUTE: u8 = 0;
pub const IMAGE_REL_BASED_HIGH: u8 = 1;
pub const IMAGE_REL_BASED_LOW: u8 = 2;
pub const IMAGE_REL_BASED_HIGHLOW: u8 = 3;
pub const IMAGE_REL_BASED_DIR64: u8 = 10;

pub const RT_MANIFEST: u32 = 24;

pub const UNW_FLAG_NHANDLER: u8 = 0x0;
pub const UNW_FLAG_EHANDLER: u8 = 0x1;
pub const UNW_FLAG_UHANDLER: u8 = 0x2;
pub const UNW_FLAG_CHAININFO: u8 = 0x4;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParseError {
    TooShort { needed: usize, available: usize },
    InvalidMagic { expected: &'static str, found: u32 },
    InvalidHeaderOffset(usize),
    UnsupportedFormat(u16),
    InvalidSection(String),
    InvalidRva(u32),
    InvalidRelocation { reloc_type: u8, rva: u32 },
    InvalidDirectory(&'static str),
    InvalidNeTable(&'static str),
    Overflow(&'static str),
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooShort { needed, available } => {
                write!(f, "input too short: needed {needed} bytes, have {available}")
            }
            Self::InvalidMagic { expected, found } => {
                write!(f, "invalid magic: expected {expected}, found 0x{found:08X}")
            }
            Self::InvalidHeaderOffset(off) => write!(f, "invalid header offset 0x{off:X}"),
            Self::UnsupportedFormat(m) => write!(f, "unsupported optional header magic 0x{m:04X}"),
            Self::InvalidSection(msg) => write!(f, "invalid section: {msg}"),
            Self::InvalidRva(rva) => write!(f, "unmapped RVA 0x{rva:08X}"),
            Self::InvalidRelocation { reloc_type, rva } => {
                write!(f, "invalid relocation type {reloc_type} at RVA 0x{rva:08X}")
            }
            Self::InvalidDirectory(name) => write!(f, "malformed PE directory: {name}"),
            Self::InvalidNeTable(name) => write!(f, "malformed Win16 NE table: {name}"),
            Self::Overflow(ctx) => write!(f, "arithmetic overflow in {ctx}"),
        }
    }
}

impl std::error::Error for ParseError {}

fn read_u8(data: &[u8], offset: usize) -> Result<u8, ParseError> {
    data.get(offset).copied().ok_or(ParseError::TooShort {
        needed: offset.saturating_add(1),
        available: data.len(),
    })
}

fn read_u16(data: &[u8], offset: usize) -> Result<u16, ParseError> {
    let end = offset
        .checked_add(2)
        .ok_or(ParseError::Overflow("read_u16"))?;
    let slice = data.get(offset..end).ok_or(ParseError::TooShort {
        needed: end,
        available: data.len(),
    })?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32(data: &[u8], offset: usize) -> Result<u32, ParseError> {
    let end = offset
        .checked_add(4)
        .ok_or(ParseError::Overflow("read_u32"))?;
    let slice = data.get(offset..end).ok_or(ParseError::TooShort {
        needed: end,
        available: data.len(),
    })?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_u64(data: &[u8], offset: usize) -> Result<u64, ParseError> {
    let end = offset
        .checked_add(8)
        .ok_or(ParseError::Overflow("read_u64"))?;
    let slice = data.get(offset..end).ok_or(ParseError::TooShort {
        needed: end,
        available: data.len(),
    })?;
    Ok(u64::from_le_bytes([
        slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
    ]))
}

fn read_cstr(data: &[u8], offset: usize) -> Result<String, ParseError> {
    if offset >= data.len() {
        return Err(ParseError::TooShort {
            needed: offset.saturating_add(1),
            available: data.len(),
        });
    }
    let tail = &data[offset..];
    let len = tail.iter().position(|&b| b == 0).unwrap_or(tail.len());
    Ok(String::from_utf8_lossy(&tail[..len]).into_owned())
}

fn read_pascal_str(data: &[u8], offset: usize) -> Result<(String, usize), ParseError> {
    let len = read_u8(data, offset)? as usize;
    let start = offset + 1;
    let end = start
        .checked_add(len)
        .ok_or(ParseError::Overflow("read_pascal_str"))?;
    let slice = data.get(start..end).ok_or(ParseError::TooShort {
        needed: end,
        available: data.len(),
    })?;
    Ok((String::from_utf8_lossy(slice).into_owned(), len + 1))
}

// ---------------------------------------------------------------------------
// DOS MZ Header
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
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
    pub e_lfanew: u32,
}

pub fn parse_dos_header(data: &[u8]) -> Result<DosHeader, ParseError> {
    if data.len() < 64 {
        return Err(ParseError::TooShort {
            needed: 64,
            available: data.len(),
        });
    }
    let e_magic = read_u16(data, 0)?;
    if e_magic != DOS_MAGIC {
        return Err(ParseError::InvalidMagic {
            expected: "MZ (0x5A4D)",
            found: e_magic as u32,
        });
    }
    Ok(DosHeader {
        e_magic,
        e_cblp: read_u16(data, 2)?,
        e_cp: read_u16(data, 4)?,
        e_crlc: read_u16(data, 6)?,
        e_cparhdr: read_u16(data, 8)?,
        e_minalloc: read_u16(data, 10)?,
        e_maxalloc: read_u16(data, 12)?,
        e_ss: read_u16(data, 14)?,
        e_sp: read_u16(data, 16)?,
        e_csum: read_u16(data, 18)?,
        e_ip: read_u16(data, 20)?,
        e_cs: read_u16(data, 22)?,
        e_lfarlc: read_u16(data, 24)?,
        e_ovno: read_u16(data, 26)?,
        e_oemid: read_u16(data, 36)?,
        e_oeminfo: read_u16(data, 38)?,
        e_lfanew: read_u32(data, 60)?,
    })
}

// ---------------------------------------------------------------------------
// Win16 NE (New Executable)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeHeader {
    pub magic: u16,
    pub linker_major: u8,
    pub linker_minor: u8,
    pub entry_table_offset: u16,
    pub entry_table_length: u16,
    pub crc32: u32,
    pub program_flags: u8,
    pub app_flags: u8,
    pub auto_data_seg: u16,
    pub heap_size: u16,
    pub stack_size: u16,
    pub entry_ip: u16,
    pub entry_cs: u16,
    pub init_sp: u16,
    pub init_ss: u16,
    pub segment_count: u16,
    pub module_ref_count: u16,
    pub non_resident_names_size: u16,
    pub segment_table_offset: u16,
    pub resource_table_offset: u16,
    pub resident_names_offset: u16,
    pub module_ref_table_offset: u16,
    pub imported_names_offset: u16,
    pub non_resident_names_offset: u32,
    pub movable_entry_count: u16,
    pub alignment_shift: u16,
    pub resource_count: u16,
    pub target_os: u8,
    pub other_flags: u8,
    pub fast_load_offset: u16,
    pub fast_load_length: u16,
    pub swap_area: u16,
    pub expected_win_version: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeSegment {
    pub index: u16,
    pub sector_offset: u16,
    pub file_offset: usize,
    pub length: u32,
    pub flags: u16,
    pub min_alloc: u32,
}

impl NeSegment {
    pub fn is_data(&self) -> bool {
        (self.flags & 0x0001) != 0
    }

    pub fn is_movable(&self) -> bool {
        (self.flags & 0x0010) != 0
    }

    pub fn has_relocations(&self) -> bool {
        (self.flags & 0x0100) != 0
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeNameEntry {
    pub name: String,
    pub ordinal: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NeEntryKind {
    Unused,
    Fixed,
    Movable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeEntryPoint {
    pub ordinal: u16,
    pub kind: NeEntryKind,
    pub flags: u8,
    pub segment: u8,
    pub offset: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeResourceEntry {
    pub file_offset: usize,
    pub length: usize,
    pub flags: u16,
    pub resource_id: u16,
    pub resource_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeResourceType {
    pub type_id: u16,
    pub type_name: Option<String>,
    pub resources: Vec<NeResourceEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeImage {
    pub dos: DosHeader,
    pub ne_offset: usize,
    pub header: NeHeader,
    pub segments: Vec<NeSegment>,
    pub resident_names: Vec<NeNameEntry>,
    pub non_resident_names: Vec<NeNameEntry>,
    pub module_refs: Vec<String>,
    pub imported_names: Vec<String>,
    pub entries: Vec<NeEntryPoint>,
    pub resources: Vec<NeResourceType>,
}

impl NeImage {
    pub fn module_name(&self) -> Option<&str> {
        self.resident_names
            .iter()
            .find(|n| n.ordinal == 0)
            .map(|n| n.name.as_str())
    }

    pub fn module_description(&self) -> Option<&str> {
        self.non_resident_names
            .iter()
            .find(|n| n.ordinal == 0)
            .map(|n| n.name.as_str())
    }

    pub fn is_dll(&self) -> bool {
        (self.header.app_flags & 0x80) != 0
    }

    pub fn find_export_ordinal(&self, name: &str) -> Option<u16> {
        self.resident_names
            .iter()
            .chain(self.non_resident_names.iter())
            .find(|n| n.ordinal != 0 && n.name.eq_ignore_ascii_case(name))
            .map(|n| n.ordinal)
    }

    pub fn find_entry_by_ordinal(&self, ordinal: u16) -> Option<&NeEntryPoint> {
        self.entries
            .iter()
            .find(|e| e.ordinal == ordinal && e.kind != NeEntryKind::Unused)
    }
}

pub fn parse_ne_image(data: &[u8], dos: DosHeader) -> Result<NeImage, ParseError> {
    let ne_off = dos.e_lfanew as usize;
    if ne_off
        .checked_add(64)
        .is_none_or(|end| end > data.len())
    {
        return Err(ParseError::InvalidHeaderOffset(ne_off));
    }
    let magic = read_u16(data, ne_off)?;
    if magic != NE_MAGIC {
        return Err(ParseError::InvalidMagic {
            expected: "NE (0x454E)",
            found: magic as u32,
        });
    }

    let raw_shift = read_u16(data, ne_off + 50)?;
    let alignment_shift = if raw_shift == 0 { 9 } else { raw_shift };

    let header = NeHeader {
        magic,
        linker_major: read_u8(data, ne_off + 2)?,
        linker_minor: read_u8(data, ne_off + 3)?,
        entry_table_offset: read_u16(data, ne_off + 4)?,
        entry_table_length: read_u16(data, ne_off + 6)?,
        crc32: read_u32(data, ne_off + 8)?,
        program_flags: read_u8(data, ne_off + 12)?,
        app_flags: read_u8(data, ne_off + 13)?,
        auto_data_seg: read_u16(data, ne_off + 14)?,
        heap_size: read_u16(data, ne_off + 16)?,
        stack_size: read_u16(data, ne_off + 18)?,
        entry_ip: read_u16(data, ne_off + 20)?,
        entry_cs: read_u16(data, ne_off + 22)?,
        init_sp: read_u16(data, ne_off + 24)?,
        init_ss: read_u16(data, ne_off + 26)?,
        segment_count: read_u16(data, ne_off + 28)?,
        module_ref_count: read_u16(data, ne_off + 30)?,
        non_resident_names_size: read_u16(data, ne_off + 32)?,
        segment_table_offset: read_u16(data, ne_off + 34)?,
        resource_table_offset: read_u16(data, ne_off + 36)?,
        resident_names_offset: read_u16(data, ne_off + 38)?,
        module_ref_table_offset: read_u16(data, ne_off + 40)?,
        imported_names_offset: read_u16(data, ne_off + 42)?,
        non_resident_names_offset: read_u32(data, ne_off + 44)?,
        movable_entry_count: read_u16(data, ne_off + 48)?,
        alignment_shift,
        resource_count: read_u16(data, ne_off + 52)?,
        target_os: read_u8(data, ne_off + 54)?,
        other_flags: read_u8(data, ne_off + 55)?,
        fast_load_offset: read_u16(data, ne_off + 56)?,
        fast_load_length: read_u16(data, ne_off + 58)?,
        swap_area: read_u16(data, ne_off + 60)?,
        expected_win_version: read_u16(data, ne_off + 62)?,
    };

    // 1. Segment table
    let mut segments = Vec::with_capacity(header.segment_count as usize);
    let seg_base = ne_off
        .checked_add(header.segment_table_offset as usize)
        .ok_or(ParseError::Overflow("ne segment table"))?;
    for i in 0..header.segment_count {
        let off = seg_base + (i as usize) * 8;
        let sector_offset = read_u16(data, off)?;
        let raw_len = read_u16(data, off + 2)?;
        let flags = read_u16(data, off + 4)?;
        let raw_min_alloc = read_u16(data, off + 6)?;
        let file_offset = if sector_offset == 0 {
            0
        } else {
            (sector_offset as usize).checked_shl(header.alignment_shift as u32).unwrap_or(0)
        };
        let length = if sector_offset != 0 && raw_len == 0 {
            65536
        } else {
            raw_len as u32
        };
        let min_alloc = if raw_min_alloc == 0 {
            65536
        } else {
            raw_min_alloc as u32
        };
        segments.push(NeSegment {
            index: i + 1,
            sector_offset,
            file_offset,
            length,
            flags,
            min_alloc,
        });
    }

    // 2. Resident name table
    let resident_names = parse_ne_name_table(
        data,
        ne_off + header.resident_names_offset as usize,
        data.len(),
    )?;

    // 3. Non-resident name table (file-relative offset)
    let non_resident_names = if header.non_resident_names_offset != 0
        && header.non_resident_names_size != 0
    {
        let start = header.non_resident_names_offset as usize;
        let limit = start
            .checked_add(header.non_resident_names_size as usize)
            .ok_or(ParseError::Overflow("ne non-resident names"))?
            .min(data.len());
        parse_ne_name_table(data, start, limit)?
    } else {
        Vec::new()
    };

    // 4. Module reference table & imported names table
    let imp_base = ne_off + header.imported_names_offset as usize;
    let modref_base = ne_off + header.module_ref_table_offset as usize;
    let mut module_refs = Vec::with_capacity(header.module_ref_count as usize);
    for i in 0..header.module_ref_count {
        let name_rel = read_u16(data, modref_base + (i as usize) * 2)? as usize;
        let (name, _) = read_pascal_str(data, imp_base + name_rel)?;
        module_refs.push(name);
    }

    // Parse full imported-names table up to entry table or end of imported names
    let imp_limit = {
        let entry_abs = ne_off + header.entry_table_offset as usize;
        if entry_abs > imp_base {
            entry_abs.min(data.len())
        } else {
            data.len()
        }
    };
    let mut imported_names = Vec::new();
    let mut cur = imp_base;
    // Skip leading 0 byte if present (standard NE convention reserves offset 0 as empty name)
    if cur < imp_limit && data[cur] == 0 {
        cur += 1;
    }
    while cur < imp_limit {
        let len = data[cur] as usize;
        if len == 0 {
            break;
        }
        if cur + 1 + len > imp_limit {
            break;
        }
        let s = String::from_utf8_lossy(&data[cur + 1..cur + 1 + len]).into_owned();
        imported_names.push(s);
        cur += 1 + len;
    }

    // 5. Entry table
    let entries = parse_ne_entry_table(
        data,
        ne_off + header.entry_table_offset as usize,
        header.entry_table_length as usize,
    )?;

    // 6. Resource table
    let res_base = ne_off + header.resource_table_offset as usize;
    let res_end = ne_off + header.resident_names_offset as usize;
    let resources = if header.resource_table_offset < header.resident_names_offset
        && res_base + 2 <= data.len()
    {
        parse_ne_resource_table(data, res_base, res_end.min(data.len()))?
    } else {
        Vec::new()
    };

    Ok(NeImage {
        dos,
        ne_offset: ne_off,
        header,
        segments,
        resident_names,
        non_resident_names,
        module_refs,
        imported_names,
        entries,
        resources,
    })
}

fn parse_ne_name_table(
    data: &[u8],
    start: usize,
    limit: usize,
) -> Result<Vec<NeNameEntry>, ParseError> {
    let mut out = Vec::new();
    let mut cur = start;
    while cur < limit {
        let len = read_u8(data, cur)? as usize;
        if len == 0 {
            break;
        }
        let end = cur
            .checked_add(1 + len + 2)
            .ok_or(ParseError::Overflow("ne name entry"))?;
        if end > limit || end > data.len() {
            return Err(ParseError::InvalidNeTable("name table truncated"));
        }
        let name = String::from_utf8_lossy(&data[cur + 1..cur + 1 + len]).into_owned();
        let ordinal = read_u16(data, cur + 1 + len)?;
        out.push(NeNameEntry { name, ordinal });
        cur = end;
    }
    Ok(out)
}

fn parse_ne_entry_table(
    data: &[u8],
    start: usize,
    length: usize,
) -> Result<Vec<NeEntryPoint>, ParseError> {
    let mut out = Vec::new();
    if length == 0 {
        return Ok(out);
    }
    let limit = start
        .checked_add(length)
        .ok_or(ParseError::Overflow("ne entry table"))?;
    if limit > data.len() {
        return Err(ParseError::InvalidNeTable("entry table exceeds file"));
    }
    let mut cur = start;
    let mut ordinal: u16 = 1;
    while cur < limit {
        let count = read_u8(data, cur)?;
        cur += 1;
        if count == 0 {
            break;
        }
        if cur >= limit {
            return Err(ParseError::InvalidNeTable("missing bundle segment indicator"));
        }
        let seg_indicator = read_u8(data, cur)?;
        cur += 1;
        if seg_indicator == 0x00 {
            // Unused entries
            for _ in 0..count {
                out.push(NeEntryPoint {
                    ordinal,
                    kind: NeEntryKind::Unused,
                    flags: 0,
                    segment: 0,
                    offset: 0,
                });
                ordinal = ordinal.saturating_add(1);
            }
        } else if seg_indicator == 0xFF {
            // Movable segment entries: 6 bytes each (flags: u8, int 3Fh: u16, seg: u8, off: u16)
            for _ in 0..count {
                if cur + 6 > limit {
                    return Err(ParseError::InvalidNeTable("truncated movable entry"));
                }
                let flags = read_u8(data, cur)?;
                let segment = read_u8(data, cur + 3)?;
                let offset = read_u16(data, cur + 4)?;
                out.push(NeEntryPoint {
                    ordinal,
                    kind: NeEntryKind::Movable,
                    flags,
                    segment,
                    offset,
                });
                ordinal = ordinal.saturating_add(1);
                cur += 6;
            }
        } else {
            // Fixed segment entries: 3 bytes each (flags: u8, off: u16)
            for _ in 0..count {
                if cur + 3 > limit {
                    return Err(ParseError::InvalidNeTable("truncated fixed entry"));
                }
                let flags = read_u8(data, cur)?;
                let offset = read_u16(data, cur + 1)?;
                out.push(NeEntryPoint {
                    ordinal,
                    kind: NeEntryKind::Fixed,
                    flags,
                    segment: seg_indicator,
                    offset,
                });
                ordinal = ordinal.saturating_add(1);
                cur += 3;
            }
        }
    }
    Ok(out)
}

fn parse_ne_resource_table(
    data: &[u8],
    res_base: usize,
    res_end: usize,
) -> Result<Vec<NeResourceType>, ParseError> {
    let mut types = Vec::new();
    let shift = read_u16(data, res_base)?;
    let mut cur = res_base + 2;
    while cur + 2 <= res_end {
        let raw_type_id = read_u16(data, cur)?;
        if raw_type_id == 0 {
            break;
        }
        if cur + 8 > res_end {
            return Err(ParseError::InvalidNeTable("truncated resource type header"));
        }
        let count = read_u16(data, cur + 2)?;
        cur += 8; // skip type_id(2), count(2), reserved(4)

        let (type_id, type_name) = if (raw_type_id & 0x8000) != 0 {
            (raw_type_id & 0x7FFF, None)
        } else {
            let (name, _) = read_pascal_str(data, res_base + raw_type_id as usize)?;
            (0, Some(name))
        };

        let mut resources = Vec::with_capacity(count as usize);
        for _ in 0..count {
            if cur + 12 > res_end {
                return Err(ParseError::InvalidNeTable("truncated resource entry"));
            }
            let raw_off = read_u16(data, cur)? as usize;
            let raw_len = read_u16(data, cur + 2)? as usize;
            let flags = read_u16(data, cur + 4)?;
            let raw_id = read_u16(data, cur + 6)?;
            cur += 12;

            let (resource_id, resource_name) = if (raw_id & 0x8000) != 0 {
                (raw_id & 0x7FFF, None)
            } else {
                let (name, _) = read_pascal_str(data, res_base + raw_id as usize)?;
                (0, Some(name))
            };

            resources.push(NeResourceEntry {
                file_offset: raw_off.checked_shl(shift as u32).unwrap_or(0),
                length: raw_len.checked_shl(shift as u32).unwrap_or(0),
                flags,
                resource_id,
                resource_name,
            });
        }
        types.push(NeResourceType {
            type_id,
            type_name,
            resources,
        });
    }
    Ok(types)
}

// ---------------------------------------------------------------------------
// Win32 PE32 / Win64 PE32+
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeFormat {
    Pe32,
    Pe32Plus,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoffHeader {
    pub machine: u16,
    pub number_of_sections: u16,
    pub time_date_stamp: u32,
    pub pointer_to_symbol_table: u32,
    pub number_of_symbols: u32,
    pub size_of_optional_header: u16,
    pub characteristics: u16,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DataDirectory {
    pub virtual_address: u32,
    pub size: u32,
}

impl DataDirectory {
    pub fn is_present(&self) -> bool {
        self.virtual_address != 0 && self.size != 0
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OptionalHeader {
    pub format: PeFormat,
    pub major_linker_version: u8,
    pub minor_linker_version: u8,
    pub size_of_code: u32,
    pub size_of_initialized_data: u32,
    pub size_of_uninitialized_data: u32,
    pub address_of_entry_point: u32,
    pub base_of_code: u32,
    pub base_of_data: Option<u32>,
    pub image_base: u64,
    pub section_alignment: u32,
    pub file_alignment: u32,
    pub major_os_version: u16,
    pub minor_os_version: u16,
    pub major_image_version: u16,
    pub minor_image_version: u16,
    pub major_subsystem_version: u16,
    pub minor_subsystem_version: u16,
    pub size_of_image: u32,
    pub size_of_headers: u32,
    pub checksum: u32,
    pub subsystem: u16,
    pub dll_characteristics: u16,
    pub size_of_stack_reserve: u64,
    pub size_of_stack_commit: u64,
    pub size_of_heap_reserve: u64,
    pub size_of_heap_commit: u64,
    pub number_of_rva_and_sizes: u32,
    pub data_directories: [DataDirectory; 16],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SectionHeader {
    pub name: String,
    pub virtual_size: u32,
    pub virtual_address: u32,
    pub size_of_raw_data: u32,
    pub pointer_to_raw_data: u32,
    pub characteristics: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportSymbol {
    pub ordinal: u16,
    pub name: Option<String>,
    pub rva: u32,
    pub forwarder: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportDirectory {
    pub dll_name: String,
    pub ordinal_base: u32,
    pub exports: Vec<ExportSymbol>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ImportLookup {
    ByName { hint: u16, name: String },
    ByOrdinal(u16),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportEntry {
    pub iat_rva: u32,
    pub lookup: ImportLookup,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportDescriptor {
    pub dll_name: String,
    pub original_first_thunk: u32,
    pub time_date_stamp: u32,
    pub forwarder_chain: u32,
    pub first_thunk: u32,
    pub entries: Vec<ImportEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DelayImportDescriptor {
    pub attributes: u32,
    pub dll_name: String,
    pub module_handle_rva: u32,
    pub iat_rva: u32,
    pub int_rva: u32,
    pub bound_iat_rva: u32,
    pub unload_iat_rva: u32,
    pub time_date_stamp: u32,
    pub entries: Vec<ImportEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RelocationEntry {
    pub reloc_type: u8,
    pub offset: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelocationBlock {
    pub page_rva: u32,
    pub entries: Vec<RelocationEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResourceId {
    Id(u32),
    Name(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResourceEntry {
    pub type_id: ResourceId,
    pub name_id: ResourceId,
    pub lang_id: u32,
    pub data_rva: u32,
    pub size: u32,
    pub code_page: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TlsDirectory {
    pub start_address_of_raw_data: u64,
    pub end_address_of_raw_data: u64,
    pub address_of_index: u64,
    pub address_of_callbacks: u64,
    pub size_of_zero_fill: u32,
    pub characteristics: u32,
    pub callback_vas: Vec<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadConfigDirectory {
    pub size: u32,
    pub time_date_stamp: u32,
    pub security_cookie: u64,
    pub se_handler_table: u64,
    pub se_handler_count: u64,
    pub guard_cf_check_function_pointer: u64,
    pub guard_flags: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RuntimeFunction {
    pub begin_address: u32,
    pub end_address: u32,
    pub unwind_info_address: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnwindCode {
    pub code_offset: u8,
    pub unwind_op: u8,
    pub op_info: u8,
    pub raw_word: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnwindInfo {
    pub version: u8,
    pub flags: u8,
    pub size_of_prolog: u8,
    pub count_of_codes: u8,
    pub frame_register: u8,
    pub frame_offset: u8,
    pub unwind_codes: Vec<UnwindCode>,
    pub exception_handler_rva: Option<u32>,
    pub chained_function: Option<RuntimeFunction>,
}

impl UnwindInfo {
    pub fn has_exception_handler(&self) -> bool {
        (self.flags & UNW_FLAG_EHANDLER) != 0
    }

    pub fn has_termination_handler(&self) -> bool {
        (self.flags & UNW_FLAG_UHANDLER) != 0
    }

    pub fn is_chained(&self) -> bool {
        (self.flags & UNW_FLAG_CHAININFO) != 0
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoundForwarderRef {
    pub time_date_stamp: u32,
    pub module_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoundImportDescriptor {
    pub time_date_stamp: u32,
    pub module_name: String,
    pub forwarder_refs: Vec<BoundForwarderRef>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeImage {
    pub dos: DosHeader,
    pub coff: CoffHeader,
    pub optional: OptionalHeader,
    pub sections: Vec<SectionHeader>,
    pub exports: Option<ExportDirectory>,
    pub imports: Vec<ImportDescriptor>,
    pub delay_imports: Vec<DelayImportDescriptor>,
    pub exception_table: Vec<RuntimeFunction>,
    pub relocations: Vec<RelocationBlock>,
    pub resources: Vec<ResourceEntry>,
    pub tls: Option<TlsDirectory>,
    pub load_config: Option<LoadConfigDirectory>,
    pub bound_imports: Vec<BoundImportDescriptor>,
}

impl PeImage {
    pub fn is_dll(&self) -> bool {
        (self.coff.characteristics & IMAGE_FILE_DLL) != 0
    }

    pub fn rva_to_file_offset(&self, rva: u32) -> Option<usize> {
        if rva < self.optional.size_of_headers {
            return Some(rva as usize);
        }
        for sec in &self.sections {
            let span = sec.virtual_size.max(sec.size_of_raw_data);
            if rva >= sec.virtual_address && rva < sec.virtual_address.saturating_add(span) {
                let delta = rva - sec.virtual_address;
                if delta < sec.size_of_raw_data {
                    return Some((sec.pointer_to_raw_data + delta) as usize);
                }
                return None;
            }
        }
        None
    }

    pub fn extract_manifests(&self, raw_file: &[u8]) -> Vec<String> {
        let mut out = Vec::new();
        for res in &self.resources {
            if res.type_id == ResourceId::Id(RT_MANIFEST) {
                if let Some(off) = self.rva_to_file_offset(res.data_rva) {
                    let end = off.saturating_add(res.size as usize);
                    if end <= raw_file.len() {
                        let bytes = &raw_file[off..end];
                        let trimmed = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
                        out.push(String::from_utf8_lossy(trimmed).into_owned());
                    }
                }
            }
        }
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExecutableImage {
    Mz(DosHeader),
    Ne(NeImage),
    Pe(PeImage),
}

pub fn parse_executable(data: &[u8]) -> Result<ExecutableImage, ParseError> {
    let dos = parse_dos_header(data)?;
    let lfanew = dos.e_lfanew as usize;
    if lfanew == 0 || lfanew + 2 > data.len() {
        return Ok(ExecutableImage::Mz(dos));
    }
    if lfanew + 4 <= data.len() && read_u32(data, lfanew)? == PE_SIGNATURE {
        return Ok(ExecutableImage::Pe(parse_pe_image(data, dos)?));
    }
    if read_u16(data, lfanew)? == NE_MAGIC {
        return Ok(ExecutableImage::Ne(parse_ne_image(data, dos)?));
    }
    Ok(ExecutableImage::Mz(dos))
}

pub fn parse_pe_image(data: &[u8], dos: DosHeader) -> Result<PeImage, ParseError> {
    let pe_off = dos.e_lfanew as usize;
    if pe_off
        .checked_add(24)
        .is_none_or(|end| end > data.len())
    {
        return Err(ParseError::InvalidHeaderOffset(pe_off));
    }
    let sig = read_u32(data, pe_off)?;
    if sig != PE_SIGNATURE {
        return Err(ParseError::InvalidMagic {
            expected: "PE\\0\\0 (0x00004550)",
            found: sig,
        });
    }

    let coff_off = pe_off + 4;
    let coff = CoffHeader {
        machine: read_u16(data, coff_off)?,
        number_of_sections: read_u16(data, coff_off + 2)?,
        time_date_stamp: read_u32(data, coff_off + 4)?,
        pointer_to_symbol_table: read_u32(data, coff_off + 8)?,
        number_of_symbols: read_u32(data, coff_off + 12)?,
        size_of_optional_header: read_u16(data, coff_off + 16)?,
        characteristics: read_u16(data, coff_off + 18)?,
    };

    let opt_off = coff_off + 20;
    let opt_magic = read_u16(data, opt_off)?;
    let optional = parse_optional_header(data, opt_off, opt_magic, coff.size_of_optional_header)?;

    let sec_off = opt_off + coff.size_of_optional_header as usize;
    let mut sections = Vec::with_capacity(coff.number_of_sections as usize);
    for i in 0..coff.number_of_sections as usize {
        let off = sec_off + i * 40;
        if off + 40 > data.len() {
            return Err(ParseError::InvalidSection("section table truncated".to_string()));
        }
        let name_bytes = &data[off..off + 8];
        let name_len = name_bytes.iter().position(|&b| b == 0).unwrap_or(8);
        let name = String::from_utf8_lossy(&name_bytes[..name_len]).into_owned();
        sections.push(SectionHeader {
            name,
            virtual_size: read_u32(data, off + 8)?,
            virtual_address: read_u32(data, off + 12)?,
            size_of_raw_data: read_u32(data, off + 16)?,
            pointer_to_raw_data: read_u32(data, off + 20)?,
            characteristics: read_u32(data, off + 36)?,
        });
    }

    let mut image = PeImage {
        dos,
        coff,
        optional,
        sections,
        exports: None,
        imports: Vec::new(),
        delay_imports: Vec::new(),
        exception_table: Vec::new(),
        relocations: Vec::new(),
        resources: Vec::new(),
        tls: None,
        load_config: None,
        bound_imports: Vec::new(),
    };

    let dirs = image.optional.data_directories;
    if dirs[IMAGE_DIRECTORY_ENTRY_EXPORT].is_present() {
        image.exports = Some(parse_exports(&image, data, dirs[IMAGE_DIRECTORY_ENTRY_EXPORT])?);
    }
    if dirs[IMAGE_DIRECTORY_ENTRY_IMPORT].is_present() {
        image.imports = parse_imports(&image, data, dirs[IMAGE_DIRECTORY_ENTRY_IMPORT])?;
    }
    if dirs[IMAGE_DIRECTORY_ENTRY_EXCEPTION].is_present() {
        image.exception_table =
            parse_exception_directory(&image, data, dirs[IMAGE_DIRECTORY_ENTRY_EXCEPTION])?;
    }
    if dirs[IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT].is_present() {
        image.delay_imports =
            parse_delay_imports(&image, data, dirs[IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT])?;
    }
    if dirs[IMAGE_DIRECTORY_ENTRY_BASERELOC].is_present() {
        image.relocations =
            parse_relocations(&image, data, dirs[IMAGE_DIRECTORY_ENTRY_BASERELOC])?;
    }
    if dirs[IMAGE_DIRECTORY_ENTRY_RESOURCE].is_present() {
        image.resources = parse_resources(&image, data, dirs[IMAGE_DIRECTORY_ENTRY_RESOURCE])?;
    }
    if dirs[IMAGE_DIRECTORY_ENTRY_TLS].is_present() {
        image.tls = Some(parse_tls(&image, data, dirs[IMAGE_DIRECTORY_ENTRY_TLS])?);
    }
    if dirs[IMAGE_DIRECTORY_ENTRY_LOAD_CONFIG].is_present() {
        image.load_config = Some(parse_load_config(
            &image,
            data,
            dirs[IMAGE_DIRECTORY_ENTRY_LOAD_CONFIG],
        )?);
    }
    if dirs[IMAGE_DIRECTORY_ENTRY_BOUND_IMPORT].is_present() {
        image.bound_imports =
            parse_bound_imports(&image, data, dirs[IMAGE_DIRECTORY_ENTRY_BOUND_IMPORT])?;
    }

    Ok(image)
}

fn parse_optional_header(
    data: &[u8],
    off: usize,
    magic: u16,
    opt_size: u16,
) -> Result<OptionalHeader, ParseError> {
    let (format, min_size, dd_off) = match magic {
        PE32_MAGIC => (PeFormat::Pe32, 96usize, off + 96),
        PE32PLUS_MAGIC => (PeFormat::Pe32Plus, 112usize, off + 112),
        other => return Err(ParseError::UnsupportedFormat(other)),
    };
    if (opt_size as usize) < min_size || off + (opt_size as usize) > data.len() {
        return Err(ParseError::TooShort {
            needed: off + min_size,
            available: data.len(),
        });
    }

    let (
        base_of_data,
        image_base,
        size_of_stack_reserve,
        size_of_stack_commit,
        size_of_heap_reserve,
        size_of_heap_commit,
        num_rva_and_sizes,
    ) = match format {
        PeFormat::Pe32 => (
            Some(read_u32(data, off + 24)?),
            read_u32(data, off + 28)? as u64,
            read_u32(data, off + 72)? as u64,
            read_u32(data, off + 76)? as u64,
            read_u32(data, off + 80)? as u64,
            read_u32(data, off + 84)? as u64,
            read_u32(data, off + 92)?,
        ),
        PeFormat::Pe32Plus => (
            None,
            read_u64(data, off + 24)?,
            read_u64(data, off + 72)?,
            read_u64(data, off + 80)?,
            read_u64(data, off + 88)?,
            read_u64(data, off + 96)?,
            read_u32(data, off + 108)?,
        ),
    };

    let mut data_directories = [DataDirectory::default(); 16];
    let avail_dirs = ((opt_size as usize).saturating_sub(min_size)) / 8;
    let count = (num_rva_and_sizes as usize).min(16).min(avail_dirs);
    for (i, slot) in data_directories.iter_mut().enumerate().take(count) {
        let entry_off = dd_off + i * 8;
        *slot = DataDirectory {
            virtual_address: read_u32(data, entry_off)?,
            size: read_u32(data, entry_off + 4)?,
        };
    }

    Ok(OptionalHeader {
        format,
        major_linker_version: read_u8(data, off + 2)?,
        minor_linker_version: read_u8(data, off + 3)?,
        size_of_code: read_u32(data, off + 4)?,
        size_of_initialized_data: read_u32(data, off + 8)?,
        size_of_uninitialized_data: read_u32(data, off + 12)?,
        address_of_entry_point: read_u32(data, off + 16)?,
        base_of_code: read_u32(data, off + 20)?,
        base_of_data,
        image_base,
        section_alignment: read_u32(data, off + 32)?,
        file_alignment: read_u32(data, off + 36)?,
        major_os_version: read_u16(data, off + 40)?,
        minor_os_version: read_u16(data, off + 42)?,
        major_image_version: read_u16(data, off + 44)?,
        minor_image_version: read_u16(data, off + 46)?,
        major_subsystem_version: read_u16(data, off + 48)?,
        minor_subsystem_version: read_u16(data, off + 50)?,
        size_of_image: read_u32(data, off + 56)?,
        size_of_headers: read_u32(data, off + 60)?,
        checksum: read_u32(data, off + 64)?,
        subsystem: read_u16(data, off + 68)?,
        dll_characteristics: read_u16(data, off + 70)?,
        size_of_stack_reserve,
        size_of_stack_commit,
        size_of_heap_reserve,
        size_of_heap_commit,
        number_of_rva_and_sizes: num_rva_and_sizes,
        data_directories,
    })
}

fn parse_exports(
    pe: &PeImage,
    data: &[u8],
    dir: DataDirectory,
) -> Result<ExportDirectory, ParseError> {
    let off = pe
        .rva_to_file_offset(dir.virtual_address)
        .ok_or(ParseError::InvalidRva(dir.virtual_address))?;
    let name_rva = read_u32(data, off + 12)?;
    let ordinal_base = read_u32(data, off + 16)?;
    let num_functions = read_u32(data, off + 20)? as usize;
    let num_names = read_u32(data, off + 24)? as usize;
    let addr_funcs_rva = read_u32(data, off + 28)?;
    let addr_names_rva = read_u32(data, off + 32)?;
    let addr_ords_rva = read_u32(data, off + 36)?;

    let dll_name = if let Some(no) = pe.rva_to_file_offset(name_rva) {
        read_cstr(data, no)?
    } else {
        String::new()
    };

    let funcs_off = pe
        .rva_to_file_offset(addr_funcs_rva)
        .ok_or(ParseError::InvalidRva(addr_funcs_rva))?;

    let mut names_by_index: Vec<Option<String>> = vec![None; num_functions];
    if num_names > 0 {
        let names_off = pe
            .rva_to_file_offset(addr_names_rva)
            .ok_or(ParseError::InvalidRva(addr_names_rva))?;
        let ords_off = pe
            .rva_to_file_offset(addr_ords_rva)
            .ok_or(ParseError::InvalidRva(addr_ords_rva))?;
        for i in 0..num_names {
            let sym_name_rva = read_u32(data, names_off + i * 4)?;
            let func_idx = read_u16(data, ords_off + i * 2)? as usize;
            if func_idx < num_functions {
                if let Some(so) = pe.rva_to_file_offset(sym_name_rva) {
                    names_by_index[func_idx] = Some(read_cstr(data, so)?);
                }
            }
        }
    }

    let dir_start = dir.virtual_address;
    let dir_end = dir.virtual_address.saturating_add(dir.size);
    let mut exports = Vec::with_capacity(num_functions);
    for (idx, sym_name) in names_by_index.into_iter().enumerate() {
        let func_rva = read_u32(data, funcs_off + idx * 4)?;
        if func_rva == 0 && sym_name.is_none() {
            continue;
        }
        let forwarder = if func_rva >= dir_start && func_rva < dir_end {
            pe.rva_to_file_offset(func_rva)
                .and_then(|fo| read_cstr(data, fo).ok())
        } else {
            None
        };
        exports.push(ExportSymbol {
            ordinal: (ordinal_base + idx as u32) as u16,
            name: sym_name,
            rva: func_rva,
            forwarder,
        });
    }

    Ok(ExportDirectory {
        dll_name,
        ordinal_base,
        exports,
    })
}

fn parse_thunk_list(
    pe: &PeImage,
    data: &[u8],
    lookup_rva: u32,
    iat_base_rva: u32,
) -> Result<Vec<ImportEntry>, ParseError> {
    let mut entries = Vec::new();
    let Some(mut lookup_off) = pe.rva_to_file_offset(lookup_rva) else {
        return Ok(entries);
    };
    let step: u32 = match pe.optional.format {
        PeFormat::Pe32 => 4,
        PeFormat::Pe32Plus => 8,
    };
    let mut iat_rva = iat_base_rva;
    loop {
        let (is_ordinal, val) = match pe.optional.format {
            PeFormat::Pe32 => {
                let raw = read_u32(data, lookup_off)?;
                if raw == 0 {
                    break;
                }
                ((raw & 0x8000_0000) != 0, (raw & 0x7FFF_FFFF) as u64)
            }
            PeFormat::Pe32Plus => {
                let raw = read_u64(data, lookup_off)?;
                if raw == 0 {
                    break;
                }
                (
                    (raw & 0x8000_0000_0000_0000) != 0,
                    raw & 0x7FFF_FFFF_FFFF_FFFF,
                )
            }
        };
        let lookup = if is_ordinal {
            ImportLookup::ByOrdinal((val & 0xFFFF) as u16)
        } else {
            let hint_name_off = pe
                .rva_to_file_offset(val as u32)
                .ok_or(ParseError::InvalidRva(val as u32))?;
            let hint = read_u16(data, hint_name_off)?;
            let name = read_cstr(data, hint_name_off + 2)?;
            ImportLookup::ByName { hint, name }
        };
        entries.push(ImportEntry { iat_rva, lookup });
        lookup_off += step as usize;
        iat_rva = iat_rva.saturating_add(step);
    }
    Ok(entries)
}

fn parse_imports(
    pe: &PeImage,
    data: &[u8],
    dir: DataDirectory,
) -> Result<Vec<ImportDescriptor>, ParseError> {
    let mut out = Vec::new();
    let mut off = pe
        .rva_to_file_offset(dir.virtual_address)
        .ok_or(ParseError::InvalidRva(dir.virtual_address))?;

    while off + 20 <= data.len() {
        let original_first_thunk = read_u32(data, off)?;
        let time_date_stamp = read_u32(data, off + 4)?;
        let forwarder_chain = read_u32(data, off + 8)?;
        let name_rva = read_u32(data, off + 12)?;
        let first_thunk = read_u32(data, off + 16)?;
        off += 20;

        if original_first_thunk == 0 && name_rva == 0 && first_thunk == 0 {
            break;
        }
        let name_off = pe
            .rva_to_file_offset(name_rva)
            .ok_or(ParseError::InvalidRva(name_rva))?;
        let dll_name = read_cstr(data, name_off)?;
        let lookup_rva = if original_first_thunk != 0 {
            original_first_thunk
        } else {
            first_thunk
        };
        let entries = parse_thunk_list(pe, data, lookup_rva, first_thunk)?;
        out.push(ImportDescriptor {
            dll_name,
            original_first_thunk,
            time_date_stamp,
            forwarder_chain,
            first_thunk,
            entries,
        });
    }
    Ok(out)
}

fn parse_exception_directory(
    pe: &PeImage,
    data: &[u8],
    dir: DataDirectory,
) -> Result<Vec<RuntimeFunction>, ParseError> {
    let base_off = pe
        .rva_to_file_offset(dir.virtual_address)
        .ok_or(ParseError::InvalidRva(dir.virtual_address))?;
    let limit = base_off
        .checked_add(dir.size as usize)
        .ok_or(ParseError::Overflow("exception directory"))?
        .min(data.len());
    let mut entries = Vec::with_capacity((limit.saturating_sub(base_off)) / 12);
    let mut cur = base_off;
    while cur + 12 <= limit {
        let begin_address = read_u32(data, cur)?;
        let end_address = read_u32(data, cur + 4)?;
        let unwind_info_address = read_u32(data, cur + 8)?;
        cur += 12;
        if begin_address == 0 && end_address == 0 && unwind_info_address == 0 {
            break;
        }
        entries.push(RuntimeFunction {
            begin_address,
            end_address,
            unwind_info_address,
        });
    }
    entries.sort_by_key(|f| f.begin_address);
    Ok(entries)
}

/// Parses an x64 `UNWIND_INFO` structure from a mapped image at `unwind_rva`.
pub fn parse_unwind_info_from_mapped(
    mapped: &MappedImage,
    unwind_rva: u32,
) -> Result<UnwindInfo, ParseError> {
    // Bit 0 of unwind_info_address may be set when chained; mask it off.
    let rva = (unwind_rva & !1) as usize;
    parse_unwind_info_slice(&mapped.memory, rva)
}

/// Parses an x64 `UNWIND_INFO` structure from raw PE file bytes at `unwind_rva`.
pub fn parse_unwind_info(
    pe: &PeImage,
    data: &[u8],
    unwind_rva: u32,
) -> Result<UnwindInfo, ParseError> {
    let clean_rva = unwind_rva & !1;
    let off = pe
        .rva_to_file_offset(clean_rva)
        .ok_or(ParseError::InvalidRva(clean_rva))?;
    parse_unwind_info_slice(data, off)
}

fn parse_unwind_info_slice(data: &[u8], off: usize) -> Result<UnwindInfo, ParseError> {
    let ver_flags = read_u8(data, off)?;
    let version = ver_flags & 0x07;
    let flags = (ver_flags >> 3) & 0x1F;
    let size_of_prolog = read_u8(data, off + 1)?;
    let count_of_codes = read_u8(data, off + 2)?;
    let frame_reg_off = read_u8(data, off + 3)?;
    let frame_register = frame_reg_off & 0x0F;
    let frame_offset = (frame_reg_off >> 4) & 0x0F;

    let mut unwind_codes = Vec::with_capacity(count_of_codes as usize);
    let mut cur = off + 4;
    for _ in 0..count_of_codes {
        let code_offset = read_u8(data, cur)?;
        let op_and_info = read_u8(data, cur + 1)?;
        let raw_word = read_u16(data, cur)?;
        unwind_codes.push(UnwindCode {
            code_offset,
            unwind_op: op_and_info & 0x0F,
            op_info: (op_and_info >> 4) & 0x0F,
            raw_word,
        });
        cur += 2;
    }

    // Per x64 unwind spec, UNWIND_CODE array is padded to an even number of slots (4-byte alignment).
    if (count_of_codes & 1) != 0 {
        cur += 2;
    }

    let mut exception_handler_rva = None;
    let mut chained_function = None;

    if (flags & UNW_FLAG_CHAININFO) != 0 {
        if cur + 12 <= data.len() {
            chained_function = Some(RuntimeFunction {
                begin_address: read_u32(data, cur)?,
                end_address: read_u32(data, cur + 4)?,
                unwind_info_address: read_u32(data, cur + 8)?,
            });
        }
    } else if (flags & (UNW_FLAG_EHANDLER | UNW_FLAG_UHANDLER)) != 0 && cur + 4 <= data.len() {
        exception_handler_rva = Some(read_u32(data, cur)?);
    }

    Ok(UnwindInfo {
        version,
        flags,
        size_of_prolog,
        count_of_codes,
        frame_register,
        frame_offset,
        unwind_codes,
        exception_handler_rva,
        chained_function,
    })
}

fn delay_field_to_rva(pe: &PeImage, attributes: u32, raw: u32) -> u32 {
    if raw == 0 || (attributes & 1) != 0 {
        raw
    } else {
        // Legacy VC6 delay-load descriptors store VAs instead of RVAs when bit 0 is clear.
        (raw as u64).saturating_sub(pe.optional.image_base) as u32
    }
}

fn parse_delay_imports(
    pe: &PeImage,
    data: &[u8],
    dir: DataDirectory,
) -> Result<Vec<DelayImportDescriptor>, ParseError> {
    let mut out = Vec::new();
    let mut off = pe
        .rva_to_file_offset(dir.virtual_address)
        .ok_or(ParseError::InvalidRva(dir.virtual_address))?;

    while off + 32 <= data.len() {
        let attributes = read_u32(data, off)?;
        let raw_name = read_u32(data, off + 4)?;
        let raw_mod_handle = read_u32(data, off + 8)?;
        let raw_iat = read_u32(data, off + 12)?;
        let raw_int = read_u32(data, off + 16)?;
        let raw_bound_iat = read_u32(data, off + 20)?;
        let raw_unload_iat = read_u32(data, off + 24)?;
        let time_date_stamp = read_u32(data, off + 28)?;
        off += 32;

        if raw_name == 0 && raw_iat == 0 && raw_int == 0 {
            break;
        }
        let name_rva = delay_field_to_rva(pe, attributes, raw_name);
        let module_handle_rva = delay_field_to_rva(pe, attributes, raw_mod_handle);
        let iat_rva = delay_field_to_rva(pe, attributes, raw_iat);
        let int_rva = delay_field_to_rva(pe, attributes, raw_int);
        let bound_iat_rva = delay_field_to_rva(pe, attributes, raw_bound_iat);
        let unload_iat_rva = delay_field_to_rva(pe, attributes, raw_unload_iat);

        let name_off = pe
            .rva_to_file_offset(name_rva)
            .ok_or(ParseError::InvalidRva(name_rva))?;
        let dll_name = read_cstr(data, name_off)?;
        let entries = parse_thunk_list(pe, data, int_rva, iat_rva)?;
        out.push(DelayImportDescriptor {
            attributes,
            dll_name,
            module_handle_rva,
            iat_rva,
            int_rva,
            bound_iat_rva,
            unload_iat_rva,
            time_date_stamp,
            entries,
        });
    }
    Ok(out)
}

fn parse_relocations(
    pe: &PeImage,
    data: &[u8],
    dir: DataDirectory,
) -> Result<Vec<RelocationBlock>, ParseError> {
    let mut blocks = Vec::new();
    let base_off = pe
        .rva_to_file_offset(dir.virtual_address)
        .ok_or(ParseError::InvalidRva(dir.virtual_address))?;
    let limit = base_off
        .checked_add(dir.size as usize)
        .ok_or(ParseError::Overflow("reloc directory"))?
        .min(data.len());
    let mut cur = base_off;
    while cur + 8 <= limit {
        let page_rva = read_u32(data, cur)?;
        let block_size = read_u32(data, cur + 4)? as usize;
        if block_size < 8 || cur + block_size > limit {
            break;
        }
        let count = (block_size - 8) / 2;
        let mut entries = Vec::with_capacity(count);
        for i in 0..count {
            let raw = read_u16(data, cur + 8 + i * 2)?;
            let reloc_type = (raw >> 12) as u8;
            let offset = raw & 0x0FFF;
            entries.push(RelocationEntry { reloc_type, offset });
        }
        blocks.push(RelocationBlock { page_rva, entries });
        cur += block_size;
    }
    Ok(blocks)
}

fn read_resource_id(data: &[u8], res_base: usize, raw_id: u32) -> Result<ResourceId, ParseError> {
    if (raw_id & 0x8000_0000) == 0 {
        return Ok(ResourceId::Id(raw_id));
    }
    let str_off = res_base + (raw_id & 0x7FFF_FFFF) as usize;
    let char_count = read_u16(data, str_off)? as usize;
    let mut utf16 = Vec::with_capacity(char_count);
    for i in 0..char_count {
        utf16.push(read_u16(data, str_off + 2 + i * 2)?);
    }
    Ok(ResourceId::Name(String::from_utf16_lossy(&utf16)))
}

fn parse_resources(
    pe: &PeImage,
    data: &[u8],
    dir: DataDirectory,
) -> Result<Vec<ResourceEntry>, ParseError> {
    let res_base = pe
        .rva_to_file_offset(dir.virtual_address)
        .ok_or(ParseError::InvalidRva(dir.virtual_address))?;
    let mut out = Vec::new();
    parse_resource_level(data, res_base, res_base, None, None, &mut out)?;
    Ok(out)
}

fn parse_resource_level(
    data: &[u8],
    res_base: usize,
    dir_off: usize,
    type_id: Option<&ResourceId>,
    name_id: Option<&ResourceId>,
    out: &mut Vec<ResourceEntry>,
) -> Result<(), ParseError> {
    if dir_off + 16 > data.len() {
        return Err(ParseError::InvalidDirectory("resource directory truncated"));
    }
    let num_named = read_u16(data, dir_off + 12)? as usize;
    let num_id = read_u16(data, dir_off + 14)? as usize;
    let total = num_named + num_id;

    for i in 0..total {
        let entry_off = dir_off + 16 + i * 8;
        if entry_off + 8 > data.len() {
            return Err(ParseError::InvalidDirectory("resource entry truncated"));
        }
        let raw_id = read_u32(data, entry_off)?;
        let raw_target = read_u32(data, entry_off + 4)?;
        let is_subdir = (raw_target & 0x8000_0000) != 0;
        let target_off = res_base + (raw_target & 0x7FFF_FFFF) as usize;

        match (type_id, name_id) {
            (None, None) => {
                let tid = read_resource_id(data, res_base, raw_id)?;
                if is_subdir {
                    parse_resource_level(data, res_base, target_off, Some(&tid), None, out)?;
                }
            }
            (Some(tid), None) => {
                let nid = read_resource_id(data, res_base, raw_id)?;
                if is_subdir {
                    parse_resource_level(data, res_base, target_off, Some(tid), Some(&nid), out)?;
                }
            }
            (Some(tid), Some(nid)) => {
                if !is_subdir && target_off + 16 <= data.len() {
                    let data_rva = read_u32(data, target_off)?;
                    let size = read_u32(data, target_off + 4)?;
                    let code_page = read_u32(data, target_off + 8)?;
                    out.push(ResourceEntry {
                        type_id: tid.clone(),
                        name_id: nid.clone(),
                        lang_id: raw_id,
                        data_rva,
                        size,
                        code_page,
                    });
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn parse_tls(pe: &PeImage, data: &[u8], dir: DataDirectory) -> Result<TlsDirectory, ParseError> {
    let off = pe
        .rva_to_file_offset(dir.virtual_address)
        .ok_or(ParseError::InvalidRva(dir.virtual_address))?;
    let (start_raw, end_raw, addr_idx, addr_cb, zero_fill, chars) = match pe.optional.format {
        PeFormat::Pe32 => (
            read_u32(data, off)? as u64,
            read_u32(data, off + 4)? as u64,
            read_u32(data, off + 8)? as u64,
            read_u32(data, off + 12)? as u64,
            read_u32(data, off + 16)?,
            read_u32(data, off + 20)?,
        ),
        PeFormat::Pe32Plus => (
            read_u64(data, off)?,
            read_u64(data, off + 8)?,
            read_u64(data, off + 16)?,
            read_u64(data, off + 24)?,
            read_u32(data, off + 32)?,
            read_u32(data, off + 36)?,
        ),
    };

    let mut callback_vas = Vec::new();
    if addr_cb >= pe.optional.image_base {
        let cb_rva = (addr_cb - pe.optional.image_base) as u32;
        if let Some(mut cb_off) = pe.rva_to_file_offset(cb_rva) {
            for _ in 0..256 {
                let va = match pe.optional.format {
                    PeFormat::Pe32 => {
                        if cb_off + 4 > data.len() {
                            break;
                        }
                        let v = read_u32(data, cb_off)? as u64;
                        cb_off += 4;
                        v
                    }
                    PeFormat::Pe32Plus => {
                        if cb_off + 8 > data.len() {
                            break;
                        }
                        let v = read_u64(data, cb_off)?;
                        cb_off += 8;
                        v
                    }
                };
                if va == 0 {
                    break;
                }
                callback_vas.push(va);
            }
        }
    }

    Ok(TlsDirectory {
        start_address_of_raw_data: start_raw,
        end_address_of_raw_data: end_raw,
        address_of_index: addr_idx,
        address_of_callbacks: addr_cb,
        size_of_zero_fill: zero_fill,
        characteristics: chars,
        callback_vas,
    })
}

fn parse_load_config(
    pe: &PeImage,
    data: &[u8],
    dir: DataDirectory,
) -> Result<LoadConfigDirectory, ParseError> {
    let off = pe
        .rva_to_file_offset(dir.virtual_address)
        .ok_or(ParseError::InvalidRva(dir.virtual_address))?;
    let size = read_u32(data, off)?;
    let time_date_stamp = read_u32(data, off + 4)?;

    match pe.optional.format {
        PeFormat::Pe32 => {
            let security_cookie = if size >= 64 && off + 64 <= data.len() {
                read_u32(data, off + 60)? as u64
            } else {
                0
            };
            let se_handler_table = if size >= 68 && off + 68 <= data.len() {
                read_u32(data, off + 64)? as u64
            } else {
                0
            };
            let se_handler_count = if size >= 72 && off + 72 <= data.len() {
                read_u32(data, off + 68)? as u64
            } else {
                0
            };
            let guard_cf = if size >= 76 && off + 76 <= data.len() {
                read_u32(data, off + 72)? as u64
            } else {
                0
            };
            let guard_flags = if size >= 92 && off + 92 <= data.len() {
                read_u32(data, off + 88)?
            } else {
                0
            };
            Ok(LoadConfigDirectory {
                size,
                time_date_stamp,
                security_cookie,
                se_handler_table,
                se_handler_count,
                guard_cf_check_function_pointer: guard_cf,
                guard_flags,
            })
        }
        PeFormat::Pe32Plus => {
            let security_cookie = if size >= 96 && off + 96 <= data.len() {
                read_u64(data, off + 88)?
            } else {
                0
            };
            let se_handler_table = if size >= 104 && off + 104 <= data.len() {
                read_u64(data, off + 96)?
            } else {
                0
            };
            let se_handler_count = if size >= 112 && off + 112 <= data.len() {
                read_u64(data, off + 104)?
            } else {
                0
            };
            let guard_cf = if size >= 120 && off + 120 <= data.len() {
                read_u64(data, off + 112)?
            } else {
                0
            };
            let guard_flags = if size >= 148 && off + 148 <= data.len() {
                read_u32(data, off + 144)?
            } else {
                0
            };
            Ok(LoadConfigDirectory {
                size,
                time_date_stamp,
                security_cookie,
                se_handler_table,
                se_handler_count,
                guard_cf_check_function_pointer: guard_cf,
                guard_flags,
            })
        }
    }
}

fn parse_bound_imports(
    pe: &PeImage,
    data: &[u8],
    dir: DataDirectory,
) -> Result<Vec<BoundImportDescriptor>, ParseError> {
    let base_off = pe
        .rva_to_file_offset(dir.virtual_address)
        .ok_or(ParseError::InvalidRva(dir.virtual_address))?;
    let mut cur = base_off;
    let mut out = Vec::new();
    while cur + 8 <= data.len() {
        let time_date_stamp = read_u32(data, cur)?;
        let offset_module_name = read_u16(data, cur + 4)?;
        let num_forwarder_refs = read_u16(data, cur + 6)?;
        cur += 8;
        if time_date_stamp == 0 && offset_module_name == 0 && num_forwarder_refs == 0 {
            break;
        }
        let module_name = read_cstr(data, base_off + offset_module_name as usize)?;
        let mut forwarder_refs = Vec::with_capacity(num_forwarder_refs as usize);
        for _ in 0..num_forwarder_refs {
            if cur + 8 > data.len() {
                break;
            }
            let f_stamp = read_u32(data, cur)?;
            let f_name_off = read_u16(data, cur + 4)?;
            cur += 8;
            let f_name = read_cstr(data, base_off + f_name_off as usize)?;
            forwarder_refs.push(BoundForwarderRef {
                time_date_stamp: f_stamp,
                module_name: f_name,
            });
        }
        out.push(BoundImportDescriptor {
            time_date_stamp,
            module_name,
            forwarder_refs,
        });
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Virtual Image Mapper & Base Relocation Engine
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct MappedImage {
    pub base_address: u64,
    pub preferred_base: u64,
    pub format: PeFormat,
    pub memory: Vec<u8>,
    pub entry_point_va: u64,
    pub relocations_applied: usize,
}

impl MappedImage {
    pub fn read_u32_at_rva(&self, rva: u32) -> Result<u32, ParseError> {
        read_u32(&self.memory, rva as usize)
    }

    pub fn read_u64_at_rva(&self, rva: u32) -> Result<u64, ParseError> {
        read_u64(&self.memory, rva as usize)
    }

    pub fn write_u32_at_rva(&mut self, rva: u32, value: u32) -> Result<(), ParseError> {
        let off = rva as usize;
        let end = off
            .checked_add(4)
            .ok_or(ParseError::Overflow("write_u32_at_rva"))?;
        if end > self.memory.len() {
            return Err(ParseError::InvalidRva(rva));
        }
        self.memory[off..end].copy_from_slice(&value.to_le_bytes());
        Ok(())
    }

    pub fn write_u64_at_rva(&mut self, rva: u32, value: u64) -> Result<(), ParseError> {
        let off = rva as usize;
        let end = off
            .checked_add(8)
            .ok_or(ParseError::Overflow("write_u64_at_rva"))?;
        if end > self.memory.len() {
            return Err(ParseError::InvalidRva(rva));
        }
        self.memory[off..end].copy_from_slice(&value.to_le_bytes());
        Ok(())
    }

    pub fn write_pointer_at_rva(&mut self, rva: u32, address: u64) -> Result<(), ParseError> {
        match self.format {
            PeFormat::Pe32 => self.write_u32_at_rva(rva, address as u32),
            PeFormat::Pe32Plus => self.write_u64_at_rva(rva, address),
        }
    }

    pub fn read_pointer_at_rva(&self, rva: u32) -> Result<u64, ParseError> {
        match self.format {
            PeFormat::Pe32 => Ok(self.read_u32_at_rva(rva)? as u64),
            PeFormat::Pe32Plus => self.read_u64_at_rva(rva),
        }
    }
}

pub fn map_image(
    pe: &PeImage,
    raw_file: &[u8],
    load_base: Option<u64>,
) -> Result<MappedImage, ParseError> {
    let image_size = pe.optional.size_of_image as usize;
    if image_size == 0 {
        return Err(ParseError::InvalidSection(
            "size_of_image cannot be zero".to_string(),
        ));
    }
    let mut memory = vec![0u8; image_size];

    let header_copy_len = (pe.optional.size_of_headers as usize)
        .min(raw_file.len())
        .min(image_size);
    memory[..header_copy_len].copy_from_slice(&raw_file[..header_copy_len]);

    for sec in &pe.sections {
        if sec.size_of_raw_data == 0 {
            continue;
        }
        let src_start = sec.pointer_to_raw_data as usize;
        let dst_start = sec.virtual_address as usize;
        let copy_len = (sec.size_of_raw_data as usize)
            .min(raw_file.len().saturating_sub(src_start))
            .min(image_size.saturating_sub(dst_start));
        if copy_len > 0 {
            memory[dst_start..dst_start + copy_len]
                .copy_from_slice(&raw_file[src_start..src_start + copy_len]);
        }
    }

    let base_address = load_base.unwrap_or(pe.optional.image_base);
    let entry_point_va = if pe.optional.address_of_entry_point != 0 {
        base_address.wrapping_add(pe.optional.address_of_entry_point as u64)
    } else {
        0
    };

    Ok(MappedImage {
        base_address,
        preferred_base: pe.optional.image_base,
        format: pe.optional.format,
        memory,
        entry_point_va,
        relocations_applied: 0,
    })
}

pub fn apply_relocations(pe: &PeImage, mapped: &mut MappedImage) -> Result<usize, ParseError> {
    let delta: i128 = (mapped.base_address as i128) - (mapped.preferred_base as i128);
    if delta == 0 {
        return Ok(0);
    }

    let mut applied = 0usize;
    for block in &pe.relocations {
        for entry in &block.entries {
            let rva = block.page_rva.saturating_add(entry.offset as u32);
            match entry.reloc_type {
                IMAGE_REL_BASED_ABSOLUTE => {}
                IMAGE_REL_BASED_HIGH => {
                    let off = rva as usize;
                    let cur = read_u16(&mapped.memory, off)?;
                    let hi = ((delta >> 16) as i64) as u16;
                    let patched = cur.wrapping_add(hi);
                    mapped.memory[off..off + 2].copy_from_slice(&patched.to_le_bytes());
                    applied += 1;
                }
                IMAGE_REL_BASED_LOW => {
                    let off = rva as usize;
                    let cur = read_u16(&mapped.memory, off)?;
                    let lo = (delta as i64) as u16;
                    let patched = cur.wrapping_add(lo);
                    mapped.memory[off..off + 2].copy_from_slice(&patched.to_le_bytes());
                    applied += 1;
                }
                IMAGE_REL_BASED_HIGHLOW => {
                    let cur = mapped.read_u32_at_rva(rva)?;
                    let patched = cur.wrapping_add((delta as i64) as u32);
                    mapped.write_u32_at_rva(rva, patched)?;
                    applied += 1;
                }
                IMAGE_REL_BASED_DIR64 => {
                    let cur = mapped.read_u64_at_rva(rva)?;
                    let patched = cur.wrapping_add((delta as i64) as u64);
                    mapped.write_u64_at_rva(rva, patched)?;
                    applied += 1;
                }
                other => {
                    return Err(ParseError::InvalidRelocation {
                        reloc_type: other,
                        rva,
                    });
                }
            }
        }
    }

    mapped.relocations_applied = applied;
    Ok(applied)
}
