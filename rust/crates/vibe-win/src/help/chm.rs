//! Windows HTML Help (`.CHM` / ITSF v2 & v3) archive parser, MS-LZX reader,
//! `#SYSTEM`/`#STRINGS` metadata parser, `.hhc`/`.hhk` sitemap parser, and synthetic builder.

use std::collections::BTreeMap;

use super::{HelpError, HelpIndexEntry, HelpTocNode, decode_basic_html_entities};

/// ITSF file header magic (`"ITSF"`).
pub const ITSF_MAGIC: &[u8; 4] = b"ITSF";
/// ITSP directory header magic (`"ITSP"`).
pub const ITSP_MAGIC: &[u8; 4] = b"ITSP";
/// PMGL directory listing chunk magic (`"PMGL"`).
pub const PMGL_MAGIC: &[u8; 4] = b"PMGL";
/// PMGI directory index chunk magic (`"PMGI"`).
pub const PMGI_MAGIC: &[u8; 4] = b"PMGI";
/// MS-LZX control data signature (`"LZXC"`).
pub const LZXC_MAGIC: &[u8; 4] = b"LZXC";

/// Standard ITSF directory GUID `{7C01FD10-7BAA-11D0-9E0C-00A0C922E6EC}`.
pub const ITSF_DIR_GUID: [u8; 16] = [
    0x10, 0xFD, 0x01, 0x7C, 0xAA, 0x7B, 0xD0, 0x11, 0x9E, 0x0C, 0x00, 0xA0, 0xC9, 0x22, 0xE6, 0xEC,
];

/// Standard ITSF stream GUID `{7C01FD11-7BAA-11D0-9E0C-00A0C922E6EC}`.
pub const ITSF_STREAM_GUID: [u8; 16] = [
    0x11, 0xFD, 0x01, 0x7C, 0xAA, 0x7B, 0xD0, 0x11, 0x9E, 0x0C, 0x00, 0xA0, 0xC9, 0x22, 0xE6, 0xEC,
];

/// Internal CHM path for LZX ControlData.
pub const PATH_LZX_CONTROL_DATA: &str = "::DataSpace/Storage/MSCompressed/ControlData";
/// Internal CHM path for LZX ResetTable.
pub const PATH_LZX_RESET_TABLE: &str =
    "::DataSpace/Storage/MSCompressed/Transform/{7FC28940-9D31-11D0-9B27-00A0C91E9C7C}/InstanceData/ResetTable";
/// Internal CHM path for LZX compressed Content stream.
pub const PATH_LZX_CONTENT: &str = "::DataSpace/Storage/MSCompressed/Content";

const LZX_FRAME_SIZE: usize = 0x8000;
const LZX_PRETREE_NUM_ELEMENTS: usize = 20;
const LZX_ALIGNED_NUM_ELEMENTS: usize = 8;
const LZX_NUM_PRIMARY_LENGTHS: usize = 7;
const LZX_NUM_SECONDARY_LENGTHS: usize = 249;
const LZX_NUM_CHARS: usize = 256;

/// Position base table for MS-LZX position slots (51 slots).
const LZX_POSITION_BASE: [u32; 51] = [
    0, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024, 1536,
    2048, 3072, 4096, 6144, 8192, 12288, 16384, 24576, 32768, 49152, 65536, 98304, 131072, 196608,
    262144, 393216, 524288, 655360, 786432, 917504, 1048576, 1179648, 1310720, 1441792, 1572864,
    1703936, 1835008, 1966080, 2097152,
];

/// Extra footer bits for each MS-LZX position slot.
const LZX_EXTRA_BITS: [u8; 51] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13, 14, 14, 15, 15, 16, 16, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17,
];

/// Encode a `u64` in CHM ENCINT format (big-endian 7-bit groups, MSB=1 on continuation bytes).
pub fn encode_encint(mut value: u64, out: &mut Vec<u8>) {
    let mut buf = [0u8; 10];
    let mut idx = buf.len() - 1;
    buf[idx] = (value & 0x7F) as u8;
    value >>= 7;
    while value > 0 {
        idx -= 1;
        buf[idx] = ((value & 0x7F) as u8) | 0x80;
        value >>= 7;
    }
    out.extend_from_slice(&buf[idx..]);
}

/// Decode a CHM ENCINT starting at `*pos`, advancing `*pos` past the integer.
pub fn decode_encint(data: &[u8], pos: &mut usize) -> Result<u64, HelpError> {
    let mut result: u64 = 0;
    let mut count = 0usize;
    loop {
        if *pos >= data.len() {
            return Err(HelpError::UnexpectedEof("ENCINT"));
        }
        let byte = data[*pos];
        *pos += 1;
        count += 1;
        if count > 10 {
            return Err(HelpError::InvalidFormat("ENCINT exceeds 10 bytes".into()));
        }
        result = (result << 7) | u64::from(byte & 0x7F);
        if (byte & 0x80) == 0 {
            return Ok(result);
        }
    }
}

fn read_u16_le(data: &[u8], offset: usize, ctx: &'static str) -> Result<u16, HelpError> {
    let bytes: [u8; 2] = data
        .get(offset..offset + 2)
        .ok_or(HelpError::UnexpectedEof(ctx))?
        .try_into()
        .map_err(|_| HelpError::UnexpectedEof(ctx))?;
    Ok(u16::from_le_bytes(bytes))
}

fn read_u32_le(data: &[u8], offset: usize, ctx: &'static str) -> Result<u32, HelpError> {
    let bytes: [u8; 4] = data
        .get(offset..offset + 4)
        .ok_or(HelpError::UnexpectedEof(ctx))?
        .try_into()
        .map_err(|_| HelpError::UnexpectedEof(ctx))?;
    Ok(u32::from_le_bytes(bytes))
}

fn read_i32_le(data: &[u8], offset: usize, ctx: &'static str) -> Result<i32, HelpError> {
    Ok(read_u32_le(data, offset, ctx)? as i32)
}

fn read_u64_le(data: &[u8], offset: usize, ctx: &'static str) -> Result<u64, HelpError> {
    let bytes: [u8; 8] = data
        .get(offset..offset + 8)
        .ok_or(HelpError::UnexpectedEof(ctx))?
        .try_into()
        .map_err(|_| HelpError::UnexpectedEof(ctx))?;
    Ok(u64::from_le_bytes(bytes))
}

/// Parsed ITSF v2/v3 file header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ItsfHeader {
    pub version: u32,
    pub header_len: u32,
    pub timestamp: u32,
    pub lang_id: u32,
    pub dir_guid: [u8; 16],
    pub stream_guid: [u8; 16],
    pub sec0_offset: u64,
    pub sec0_len: u64,
    pub dir_offset: u64,
    pub dir_len: u64,
    pub data_offset: u64,
}

impl ItsfHeader {
    pub fn parse(data: &[u8]) -> Result<Self, HelpError> {
        if data.len() < 88 {
            return Err(HelpError::UnexpectedEof("ITSF header"));
        }
        if &data[0..4] != ITSF_MAGIC {
            return Err(HelpError::InvalidSignature("ITSF header"));
        }
        let version = read_u32_le(data, 0x04, "ITSF version")?;
        if version != 2 && version != 3 {
            return Err(HelpError::Unsupported(format!(
                "ITSF version {version} (expected 2 or 3)"
            )));
        }
        let header_len = read_u32_le(data, 0x08, "ITSF header_len")?;
        let timestamp = read_u32_le(data, 0x10, "ITSF timestamp")?;
        let lang_id = read_u32_le(data, 0x14, "ITSF lang_id")?;
        let mut dir_guid = [0u8; 16];
        dir_guid.copy_from_slice(&data[0x18..0x28]);
        let mut stream_guid = [0u8; 16];
        stream_guid.copy_from_slice(&data[0x28..0x38]);

        let sec0_offset = read_u64_le(data, 0x38, "ITSF sec0_offset")?;
        let sec0_len = read_u64_le(data, 0x40, "ITSF sec0_len")?;
        let dir_offset = read_u64_le(data, 0x48, "ITSF dir_offset")?;
        let dir_len = read_u64_le(data, 0x50, "ITSF dir_len")?;

        let data_offset = if version >= 3 {
            if data.len() < 96 {
                return Err(HelpError::UnexpectedEof("ITSF v3 data_offset"));
            }
            read_u64_le(data, 0x58, "ITSF v3 data_offset")?
        } else {
            dir_offset
                .checked_add(dir_len)
                .ok_or_else(|| HelpError::InvalidFormat("ITSF v2 data_offset overflow".into()))?
        };

        Ok(Self {
            version,
            header_len,
            timestamp,
            lang_id,
            dir_guid,
            stream_guid,
            sec0_offset,
            sec0_len,
            dir_offset,
            dir_len,
            data_offset,
        })
    }
}

/// Parsed ITSP directory header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ItspHeader {
    pub version: u32,
    pub header_len: u32,
    pub chunk_size: u32,
    pub quickref_density: u32,
    pub index_depth: u32,
    pub index_root: i32,
    pub first_pmgl: i32,
    pub last_pmgl: i32,
    pub num_chunks: u32,
    pub lang_id: u32,
}

impl ItspHeader {
    pub fn parse(data: &[u8], offset: usize) -> Result<Self, HelpError> {
        if offset.saturating_add(84) > data.len() {
            return Err(HelpError::UnexpectedEof("ITSP header"));
        }
        let slice = &data[offset..];
        if &slice[0..4] != ITSP_MAGIC {
            return Err(HelpError::InvalidSignature("ITSP header"));
        }
        let version = read_u32_le(slice, 0x04, "ITSP version")?;
        let header_len = read_u32_le(slice, 0x08, "ITSP header_len")?;
        let chunk_size = read_u32_le(slice, 0x10, "ITSP chunk_size")?;
        if chunk_size < 64 {
            return Err(HelpError::InvalidFormat(format!(
                "ITSP chunk_size too small: {chunk_size}"
            )));
        }
        let quickref_density = read_u32_le(slice, 0x14, "ITSP quickref_density")?;
        let index_depth = read_u32_le(slice, 0x18, "ITSP index_depth")?;
        let index_root = read_i32_le(slice, 0x1C, "ITSP index_root")?;
        let first_pmgl = read_i32_le(slice, 0x20, "ITSP first_pmgl")?;
        let last_pmgl = read_i32_le(slice, 0x24, "ITSP last_pmgl")?;
        let num_chunks = read_u32_le(slice, 0x2C, "ITSP num_chunks")?;
        let lang_id = read_u32_le(slice, 0x30, "ITSP lang_id")?;

        Ok(Self {
            version,
            header_len,
            chunk_size,
            quickref_density,
            index_depth,
            index_root,
            first_pmgl,
            last_pmgl,
            num_chunks,
            lang_id,
        })
    }
}

/// A directory entry inside a PMGL chunk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChmDirectoryEntry {
    pub name: String,
    pub section: u64,
    pub offset: u64,
    pub length: u64,
}

/// An index entry inside a PMGI chunk pointing to a child chunk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PmgiIndexEntry {
    pub name: String,
    pub chunk_index: u32,
}

/// Parsed MS-LZX `ControlData` structure.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LzxControlData {
    pub version: u32,
    pub reset_interval: u32,
    pub window_size: u32,
    pub cache_size: u32,
}

impl LzxControlData {
    pub fn parse(data: &[u8]) -> Result<Self, HelpError> {
        if data.len() < 24 {
            return Err(HelpError::UnexpectedEof("LZX ControlData"));
        }
        if &data[4..8] != LZXC_MAGIC {
            return Err(HelpError::InvalidSignature("LZXC ControlData"));
        }
        let version = read_u32_le(data, 8, "LZXC version")?;
        let raw_reset = read_u32_le(data, 12, "LZXC reset_interval")?;
        let raw_window = read_u32_le(data, 16, "LZXC window_size")?;
        let cache_size = read_u32_le(data, 20, "LZXC cache_size")?;

        // In LZXC version 2, reset_interval and window_size are measured in 0x8000-byte frames.
        let (reset_interval, window_size) = if version == 2 {
            (
                raw_reset.saturating_mul(LZX_FRAME_SIZE as u32),
                raw_window.saturating_mul(LZX_FRAME_SIZE as u32),
            )
        } else {
            (raw_reset, raw_window)
        };

        Ok(Self {
            version,
            reset_interval: reset_interval.max(LZX_FRAME_SIZE as u32),
            window_size: window_size.max(LZX_FRAME_SIZE as u32),
            cache_size,
        })
    }

    pub fn window_bits(&self) -> Result<u8, HelpError> {
        let mut size = self.window_size;
        let mut bits = 0u8;
        while size > 1 {
            size >>= 1;
            bits += 1;
        }
        if !(15..=21).contains(&bits) {
            return Err(HelpError::Unsupported(format!(
                "LZX window size {} ({bits} bits) outside 32 KiB..2 MiB",
                self.window_size
            )));
        }
        Ok(bits)
    }
}

/// Parsed MS-LZX `ResetTable` structure.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LzxResetTable {
    pub version: u32,
    pub entry_count: u32,
    pub entry_size: u32,
    pub table_offset: u32,
    pub uncompressed_len: u64,
    pub compressed_len: u64,
    pub block_len: u64,
    pub offsets: Vec<u64>,
}

impl LzxResetTable {
    pub fn parse(data: &[u8]) -> Result<Self, HelpError> {
        if data.len() < 40 {
            return Err(HelpError::UnexpectedEof("LZX ResetTable header"));
        }
        let version = read_u32_le(data, 0x00, "ResetTable version")?;
        let entry_count = read_u32_le(data, 0x04, "ResetTable entry_count")?;
        let entry_size = read_u32_le(data, 0x08, "ResetTable entry_size")?;
        let table_offset = read_u32_le(data, 0x0C, "ResetTable table_offset")?;
        let uncompressed_len = read_u64_le(data, 0x10, "ResetTable uncompressed_len")?;
        let compressed_len = read_u64_le(data, 0x18, "ResetTable compressed_len")?;
        let block_len = read_u64_le(data, 0x20, "ResetTable block_len")?;

        if entry_size != 4 && entry_size != 8 {
            return Err(HelpError::InvalidFormat(format!(
                "unsupported ResetTable entry_size {entry_size}"
            )));
        }
        let mut offsets = Vec::with_capacity(entry_count as usize);
        let mut cursor = table_offset as usize;
        for _ in 0..entry_count {
            let off = if entry_size == 8 {
                let v = read_u64_le(data, cursor, "ResetTable u64 entry")?;
                cursor += 8;
                v
            } else {
                let v = u64::from(read_u32_le(data, cursor, "ResetTable u32 entry")?);
                cursor += 4;
                v
            };
            offsets.push(off);
        }

        Ok(Self {
            version,
            entry_count,
            entry_size,
            table_offset,
            uncompressed_len,
            compressed_len,
            block_len,
            offsets,
        })
    }
}

/// Parsed `#SYSTEM` metadata records from a CHM archive.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ChmSystemMetadata {
    pub version: u32,
    pub contents_file: Option<String>,
    pub index_file: Option<String>,
    pub default_topic: Option<String>,
    pub title: Option<String>,
    pub lcid: Option<u32>,
    pub default_window: Option<String>,
    pub compiled_file: Option<String>,
    pub compiler_version: Option<String>,
    pub timestamp: Option<u32>,
    pub default_font: Option<String>,
}

impl ChmSystemMetadata {
    pub fn parse(data: &[u8]) -> Result<Self, HelpError> {
        if data.len() < 4 {
            return Err(HelpError::UnexpectedEof("#SYSTEM version"));
        }
        let mut meta = Self {
            version: read_u32_le(data, 0, "#SYSTEM version")?,
            ..Self::default()
        };
        let mut pos = 4usize;
        while pos + 4 <= data.len() {
            let code = read_u16_le(data, pos, "#SYSTEM record code")?;
            let len = read_u16_le(data, pos + 2, "#SYSTEM record len")? as usize;
            pos += 4;
            if pos + len > data.len() {
                return Err(HelpError::UnexpectedEof("#SYSTEM record payload"));
            }
            let payload = &data[pos..pos + len];
            pos += len;

            let as_cstr = |b: &[u8]| -> String {
                let end = b.iter().position(|&c| c == 0).unwrap_or(b.len());
                String::from_utf8_lossy(&b[..end]).into_owned()
            };

            match code {
                0 => meta.contents_file = Some(as_cstr(payload)),
                1 => meta.index_file = Some(as_cstr(payload)),
                2 => meta.default_topic = Some(as_cstr(payload)),
                3 => meta.title = Some(as_cstr(payload)),
                4 if payload.len() >= 4 => {
                    meta.lcid = Some(read_u32_le(payload, 0, "#SYSTEM lcid")?);
                }
                5 => meta.default_window = Some(as_cstr(payload)),
                6 => meta.compiled_file = Some(as_cstr(payload)),
                9 => meta.compiler_version = Some(as_cstr(payload)),
                10 if payload.len() >= 4 => {
                    meta.timestamp = Some(read_u32_le(payload, 0, "#SYSTEM timestamp")?);
                }
                16 => meta.default_font = Some(as_cstr(payload)),
                _ => {}
            }
        }
        Ok(meta)
    }
}

/// `#STRINGS` null-terminated string table helper.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChmStringsTable {
    data: Vec<u8>,
}

impl ChmStringsTable {
    pub fn new(data: Vec<u8>) -> Self {
        Self { data }
    }

    pub fn get(&self, offset: usize) -> Option<String> {
        if offset >= self.data.len() {
            return None;
        }
        let slice = &self.data[offset..];
        let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
        Some(String::from_utf8_lossy(&slice[..end]).into_owned())
    }
}

/// A parsed `.CHM` (ITSF) archive with Section 0 and Section 1 (MS-LZX) extraction.
#[derive(Debug, Clone)]
pub struct ChmArchive {
    raw: Vec<u8>,
    pub itsf: ItsfHeader,
    pub itsp: ItspHeader,
    entries: Vec<ChmDirectoryEntry>,
    entry_map: BTreeMap<String, usize>,
    pmgi_chunks: BTreeMap<u32, Vec<PmgiIndexEntry>>,
    pmgl_chunks: BTreeMap<u32, Vec<ChmDirectoryEntry>>,
}

impl ChmArchive {
    /// Parse an ITSF v2 or v3 `.CHM` archive from raw bytes.
    pub fn parse(data: Vec<u8>) -> Result<Self, HelpError> {
        let itsf = ItsfHeader::parse(&data)?;
        let dir_offset = itsf.dir_offset as usize;
        let itsp = ItspHeader::parse(&data, dir_offset)?;

        let chunks_start = dir_offset
            .checked_add(itsp.header_len as usize)
            .ok_or_else(|| HelpError::InvalidFormat("ITSP chunk start overflow".into()))?;
        let chunk_size = itsp.chunk_size as usize;

        let mut entries = Vec::new();
        let mut entry_map = BTreeMap::new();
        let mut pmgi_chunks = BTreeMap::new();
        let mut pmgl_chunks = BTreeMap::new();

        for chunk_idx in 0..itsp.num_chunks {
            let start = chunks_start
                .checked_add((chunk_idx as usize) * chunk_size)
                .ok_or_else(|| HelpError::InvalidFormat("chunk offset overflow".into()))?;
            let end = start
                .checked_add(chunk_size)
                .ok_or_else(|| HelpError::InvalidFormat("chunk end overflow".into()))?;
            if end > data.len() {
                return Err(HelpError::UnexpectedEof("directory chunk"));
            }
            let chunk = &data[start..end];
            if &chunk[0..4] == PMGL_MAGIC {
                let parsed = parse_pmgl_chunk(chunk)?;
                for entry in &parsed {
                    let key = entry.name.to_ascii_lowercase();
                    entry_map.insert(key, entries.len());
                    entries.push(entry.clone());
                }
                pmgl_chunks.insert(chunk_idx, parsed);
            } else if &chunk[0..4] == PMGI_MAGIC {
                let parsed = parse_pmgi_chunk(chunk)?;
                pmgi_chunks.insert(chunk_idx, parsed);
            }
        }

        Ok(Self {
            raw: data,
            itsf,
            itsp,
            entries,
            entry_map,
            pmgi_chunks,
            pmgl_chunks,
        })
    }

    /// Return all directory entries discovered across PMGL chunks.
    pub fn entries(&self) -> &[ChmDirectoryEntry] {
        &self.entries
    }

    /// Return parsed PMGI index chunks keyed by chunk index.
    pub fn pmgi_chunks(&self) -> &BTreeMap<u32, Vec<PmgiIndexEntry>> {
        &self.pmgi_chunks
    }

    /// Look up a directory entry by case-insensitive path.
    pub fn find_entry(&self, path: &str) -> Option<&ChmDirectoryEntry> {
        let lower = path.to_ascii_lowercase();
        if let Some(&idx) = self.entry_map.get(&lower) {
            return self.entries.get(idx);
        }
        if !lower.starts_with('/') {
            let with_slash = format!("/{lower}");
            if let Some(&idx) = self.entry_map.get(&with_slash) {
                return self.entries.get(idx);
            }
        }
        None
    }

    /// Look up a directory entry by walking the PMGI index tree down to the target PMGL chunk.
    pub fn lookup_via_pmgi(&self, path: &str) -> Option<&ChmDirectoryEntry> {
        let target_lower = path.to_ascii_lowercase();
        if self.itsp.index_root >= 0 {
            let mut cur_chunk = self.itsp.index_root as u32;
            for _ in 0..=self.itsp.index_depth {
                if let Some(pmgi) = self.pmgi_chunks.get(&cur_chunk) {
                    let mut chosen: Option<u32> = None;
                    for item in pmgi {
                        if item.name.to_ascii_lowercase() <= target_lower {
                            chosen = Some(item.chunk_index);
                        } else {
                            break;
                        }
                    }
                    cur_chunk = chosen?;
                } else if let Some(pmgl) = self.pmgl_chunks.get(&cur_chunk) {
                    return pmgl
                        .iter()
                        .find(|e| e.name.to_ascii_lowercase() == target_lower);
                } else {
                    return None;
                }
            }
        }
        self.find_entry(path)
    }

    /// Read raw bytes of a file in Section 0 (uncompressed) or Section 1 (MS-LZX compressed).
    pub fn read_file(&self, path: &str) -> Result<Vec<u8>, HelpError> {
        let entry = self
            .find_entry(path)
            .ok_or_else(|| HelpError::NotFound(path.to_string()))?;
        match entry.section {
            0 => self.read_section0_slice(entry.offset, entry.length),
            1 => self.read_section1_slice(entry.offset, entry.length),
            other => Err(HelpError::Unsupported(format!(
                "CHM content section {other}"
            ))),
        }
    }

    fn read_section0_slice(&self, offset: u64, length: u64) -> Result<Vec<u8>, HelpError> {
        let start = self
            .itsf
            .data_offset
            .checked_add(offset)
            .ok_or_else(|| HelpError::InvalidFormat("section 0 offset overflow".into()))?
            as usize;
        let end = start
            .checked_add(length as usize)
            .ok_or_else(|| HelpError::InvalidFormat("section 0 end overflow".into()))?;
        if end > self.raw.len() {
            return Err(HelpError::UnexpectedEof("section 0 data"));
        }
        Ok(self.raw[start..end].to_vec())
    }

    fn read_section1_slice(&self, offset: u64, length: u64) -> Result<Vec<u8>, HelpError> {
        if length == 0 {
            return Ok(Vec::new());
        }
        let ctrl_bytes = self.read_file(PATH_LZX_CONTROL_DATA)?;
        let ctrl = LzxControlData::parse(&ctrl_bytes)?;
        let rt_bytes = self.read_file(PATH_LZX_RESET_TABLE)?;
        let rt = LzxResetTable::parse(&rt_bytes)?;
        let content = self.read_file(PATH_LZX_CONTENT)?;

        let block_len = rt.block_len.max(LZX_FRAME_SIZE as u64);
        let reset_interval = u64::from(ctrl.reset_interval).max(block_len);
        let blocks_per_reset = (reset_interval / block_len).max(1);

        let end_offset = offset
            .checked_add(length)
            .ok_or_else(|| HelpError::InvalidFormat("section 1 range overflow".into()))?;
        if end_offset > rt.uncompressed_len {
            return Err(HelpError::UnexpectedEof("section 1 uncompressed length"));
        }

        let start_reset_idx = ((offset / block_len) / blocks_per_reset) * blocks_per_reset;
        let reset_table_idx = start_reset_idx as usize;
        if reset_table_idx >= rt.offsets.len() {
            return Err(HelpError::InvalidFormat(format!(
                "reset table index {reset_table_idx} out of bounds ({})",
                rt.offsets.len()
            )));
        }

        let comp_start = rt.offsets[reset_table_idx] as usize;
        if comp_start > content.len() {
            return Err(HelpError::UnexpectedEof("LZX content stream"));
        }
        let uncomp_base = start_reset_idx * block_len;
        let needed_len = (end_offset - uncomp_base) as usize;
        let decompressed = lzx_decompress_with_e8(
            &content[comp_start..],
            needed_len,
            ctrl.window_bits()?,
            ctrl.reset_interval as usize,
            reset_table_idx == 0,
        )?;
        let rel_start = (offset - uncomp_base) as usize;
        let rel_end = rel_start + length as usize;
        if rel_end > decompressed.len() {
            return Err(HelpError::DecompressionFailed(
                "LZX output shorter than requested slice".into(),
            ));
        }
        Ok(decompressed[rel_start..rel_end].to_vec())
    }

    /// Parse `#SYSTEM` metadata if present.
    pub fn system_metadata(&self) -> Result<ChmSystemMetadata, HelpError> {
        let bytes = self.read_file("/#SYSTEM")?;
        ChmSystemMetadata::parse(&bytes)
    }

    /// Parse `#STRINGS` table if present.
    pub fn strings_table(&self) -> Result<ChmStringsTable, HelpError> {
        let bytes = self.read_file("/#STRINGS")?;
        Ok(ChmStringsTable::new(bytes))
    }

    /// Parse the TOC (`.hhc`) referenced by `#SYSTEM`, if present.
    pub fn parse_toc(&self) -> Result<Vec<HelpTocNode>, HelpError> {
        let meta = self.system_metadata()?;
        let hhc_name = meta
            .contents_file
            .ok_or_else(|| HelpError::NotFound("contents_file in #SYSTEM".into()))?;
        let bytes = self.read_file(&hhc_name)?;
        let text = String::from_utf8_lossy(&bytes);
        Ok(parse_hhc(&text))
    }

    /// Parse the Index (`.hhk`) referenced by `#SYSTEM`, if present.
    pub fn parse_index(&self) -> Result<Vec<HelpIndexEntry>, HelpError> {
        let meta = self.system_metadata()?;
        let hhk_name = meta
            .index_file
            .ok_or_else(|| HelpError::NotFound("index_file in #SYSTEM".into()))?;
        let bytes = self.read_file(&hhk_name)?;
        let text = String::from_utf8_lossy(&bytes);
        Ok(parse_hhk(&text))
    }
}

fn parse_pmgl_chunk(chunk: &[u8]) -> Result<Vec<ChmDirectoryEntry>, HelpError> {
    if chunk.len() < 20 {
        return Err(HelpError::UnexpectedEof("PMGL chunk header"));
    }
    let free_space = read_u32_le(chunk, 4, "PMGL free_space")? as usize;
    if free_space > chunk.len() || chunk.len() - free_space < 20 {
        return Err(HelpError::InvalidFormat(format!(
            "invalid PMGL free_space {free_space} in chunk of {}",
            chunk.len()
        )));
    }
    let limit = chunk.len() - free_space;
    let mut pos = 20usize;
    let mut out = Vec::new();
    while pos < limit {
        let name_len = decode_encint(chunk, &mut pos)? as usize;
        if pos + name_len > limit {
            return Err(HelpError::UnexpectedEof("PMGL entry name"));
        }
        let name = String::from_utf8_lossy(&chunk[pos..pos + name_len]).into_owned();
        pos += name_len;
        let section = decode_encint(chunk, &mut pos)?;
        let offset = decode_encint(chunk, &mut pos)?;
        let length = decode_encint(chunk, &mut pos)?;
        out.push(ChmDirectoryEntry {
            name,
            section,
            offset,
            length,
        });
    }
    Ok(out)
}

fn parse_pmgi_chunk(chunk: &[u8]) -> Result<Vec<PmgiIndexEntry>, HelpError> {
    if chunk.len() < 8 {
        return Err(HelpError::UnexpectedEof("PMGI chunk header"));
    }
    let free_space = read_u32_le(chunk, 4, "PMGI free_space")? as usize;
    if free_space > chunk.len() || chunk.len() - free_space < 8 {
        return Err(HelpError::InvalidFormat(format!(
            "invalid PMGI free_space {free_space} in chunk of {}",
            chunk.len()
        )));
    }
    let limit = chunk.len() - free_space;
    let mut pos = 8usize;
    let mut out = Vec::new();
    while pos < limit {
        let name_len = decode_encint(chunk, &mut pos)? as usize;
        if pos + name_len > limit {
            return Err(HelpError::UnexpectedEof("PMGI entry name"));
        }
        let name = String::from_utf8_lossy(&chunk[pos..pos + name_len]).into_owned();
        pos += name_len;
        let chunk_index = decode_encint(chunk, &mut pos)? as u32;
        out.push(PmgiIndexEntry { name, chunk_index });
    }
    Ok(out)
}

// ============================================================================
// MS-LZX Bitstream, Canonical Huffman, and Decompressor (Types 1, 2, 3)
// ============================================================================

struct LzxBitReader<'a> {
    data: &'a [u8],
    pos: usize,
    bit_buf: u32,
    bits_left: u8,
}

impl<'a> LzxBitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self {
            data,
            pos: 0,
            bit_buf: 0,
            bits_left: 0,
        }
    }

    fn ensure_bits(&mut self, n: u8) -> Result<(), HelpError> {
        while self.bits_left < n {
            let lo = *self.data.get(self.pos).unwrap_or(&0);
            let hi = *self.data.get(self.pos + 1).unwrap_or(&0);
            if self.pos >= self.data.len() && self.bits_left < n {
                return Err(HelpError::UnexpectedEof("LZX bitstream"));
            }
            self.pos += 2;
            let word = u32::from(u16::from_le_bytes([lo, hi]));
            self.bit_buf |= word << (16 - self.bits_left);
            self.bits_left += 16;
        }
        Ok(())
    }

    fn peek_bits(&mut self, n: u8) -> Result<u32, HelpError> {
        if n == 0 {
            return Ok(0);
        }
        self.ensure_bits(n)?;
        Ok(self.bit_buf >> (32 - n))
    }

    fn remove_bits(&mut self, n: u8) {
        if n == 0 {
            return;
        }
        self.bit_buf = self.bit_buf.wrapping_shl(u32::from(n));
        self.bits_left -= n;
    }

    fn read_bits(&mut self, n: u8) -> Result<u32, HelpError> {
        let val = self.peek_bits(n)?;
        self.remove_bits(n);
        Ok(val)
    }

    fn align_to_16(&mut self) {
        if self.bits_left == 0 {
            // Per MS-LZX spec, if already aligned on a 16-bit boundary in an uncompressed
            // block header, an extra 16-bit zero padding word is consumed only when 16 bits
            // were already buffered; when bits_left > 16 we drop the top partial word.
            return;
        }
        if self.bits_left > 16 {
            let rem = self.bits_left - 16;
            self.remove_bits(rem);
            // Put back the remaining full 16-bit word into byte stream position.
            self.pos = self.pos.saturating_sub(2);
            self.bit_buf = 0;
            self.bits_left = 0;
        } else {
            self.bit_buf = 0;
            self.bits_left = 0;
        }
    }

    fn read_u32_le_aligned(&mut self) -> Result<u32, HelpError> {
        let v = read_u32_le(self.data, self.pos, "LZX uncompressed u32")?;
        self.pos += 4;
        Ok(v)
    }

    fn read_bytes_aligned(&mut self, len: usize) -> Result<&'a [u8], HelpError> {
        if self.pos + len > self.data.len() {
            return Err(HelpError::UnexpectedEof("LZX uncompressed bytes"));
        }
        let slice = &self.data[self.pos..self.pos + len];
        self.pos += len;
        Ok(slice)
    }
}

struct CanonicalHuffman {
    max_bits: u8,
    counts: [u32; 17],
    first_code: [u32; 17],
    first_sym: [usize; 17],
    symbols: Vec<u16>,
}

impl CanonicalHuffman {
    fn from_lengths(lengths: &[u8]) -> Result<Self, HelpError> {
        let mut counts = [0u32; 17];
        let mut max_bits = 0u8;
        for &len in lengths {
            if len > 16 {
                return Err(HelpError::DecompressionFailed(format!(
                    "Huffman code length {len} > 16"
                )));
            }
            if len > 0 {
                counts[len as usize] += 1;
                if len > max_bits {
                    max_bits = len;
                }
            }
        }

        let mut first_code = [0u32; 17];
        let mut first_sym = [0usize; 17];
        let mut code = 0u32;
        let mut sym_idx = 0usize;
        for bits in 1..=16usize {
            code <<= 1;
            first_code[bits] = code;
            first_sym[bits] = sym_idx;
            code = code.wrapping_add(counts[bits]);
            sym_idx += counts[bits] as usize;
        }

        let mut symbols = vec![0u16; sym_idx];
        let mut next_slot = first_sym;
        for (sym, &len) in lengths.iter().enumerate() {
            if len > 0 {
                let slot = next_slot[len as usize];
                symbols[slot] = sym as u16;
                next_slot[len as usize] += 1;
            }
        }

        Ok(Self {
            max_bits,
            counts,
            first_code,
            first_sym,
            symbols,
        })
    }

    fn decode(&self, reader: &mut LzxBitReader<'_>) -> Result<u16, HelpError> {
        let mut code = 0u32;
        for bits in 1..=self.max_bits as usize {
            code = (code << 1) | reader.read_bits(1)?;
            let count = self.counts[bits];
            if count > 0 {
                let fc = self.first_code[bits];
                if code >= fc && code - fc < count {
                    let idx = self.first_sym[bits] + (code - fc) as usize;
                    return Ok(self.symbols[idx]);
                }
            }
        }
        Err(HelpError::DecompressionFailed(
            "invalid Huffman symbol in LZX stream".into(),
        ))
    }
}

fn read_lzx_lengths(
    reader: &mut LzxBitReader<'_>,
    lengths: &mut [u8],
    first: usize,
    last: usize,
) -> Result<(), HelpError> {
    let mut pretree_lens = [0u8; LZX_PRETREE_NUM_ELEMENTS];
    for slot in &mut pretree_lens {
        *slot = reader.read_bits(4)? as u8;
    }
    let pretree = CanonicalHuffman::from_lengths(&pretree_lens)?;
    let mut i = first;
    while i < last {
        let sym = pretree.decode(reader)? as usize;
        match sym {
            0..=16 => {
                let prev = i32::from(lengths[i]);
                let mut val = prev - sym as i32;
                if val < 0 {
                    val += 17;
                }
                lengths[i] = val as u8;
                i += 1;
            }
            17 => {
                let run = reader.read_bits(4)? as usize + 4;
                for _ in 0..run {
                    if i < last {
                        lengths[i] = 0;
                        i += 1;
                    }
                }
            }
            18 => {
                let run = reader.read_bits(5)? as usize + 20;
                for _ in 0..run {
                    if i < last {
                        lengths[i] = 0;
                        i += 1;
                    }
                }
            }
            19 => {
                let run = reader.read_bits(1)? as usize + 4;
                let sym2 = pretree.decode(reader)? as i32;
                let mut val = i32::from(lengths[i]) - sym2;
                if val < 0 {
                    val += 17;
                }
                for _ in 0..run {
                    if i < last {
                        lengths[i] = val as u8;
                        i += 1;
                    }
                }
            }
            _ => {
                return Err(HelpError::DecompressionFailed(format!(
                    "invalid pretree symbol {sym}"
                )));
            }
        }
    }
    Ok(())
}

fn lzx_num_position_slots(window_bits: u8) -> usize {
    match window_bits {
        15 => 30,
        16 => 32,
        17 => 34,
        18 => 36,
        19 => 38,
        20 => 42,
        21 => 50,
        _ => 32,
    }
}

/// Decompress an MS-LZX stream into `expected_len` uncompressed bytes.
pub fn lzx_decompress(
    input: &[u8],
    expected_len: usize,
    window_bits: u8,
    reset_interval: usize,
) -> Result<Vec<u8>, HelpError> {
    lzx_decompress_with_e8(input, expected_len, window_bits, reset_interval, true)
}

fn lzx_decompress_with_e8(
    input: &[u8],
    expected_len: usize,
    window_bits: u8,
    reset_interval: usize,
    has_e8_header: bool,
) -> Result<Vec<u8>, HelpError> {
    let window_size = 1usize << window_bits;
    let num_pos_slots = lzx_num_position_slots(window_bits);
    let main_elements = LZX_NUM_CHARS + num_pos_slots * 8;

    let mut reader = LzxBitReader::new(input);
    let mut output = Vec::with_capacity(expected_len);

    // Optional Intel E8 translation header (present only at offset 0 of the LZX stream).
    let intel_filesize = if has_e8_header {
        let e8_flag = reader.read_bits(1)?;
        if e8_flag == 1 {
            let hi = reader.read_bits(16)?;
            let lo = reader.read_bits(16)?;
            (hi << 16) | lo
        } else {
            0
        }
    } else {
        0
    };

    let mut r0: u32 = 1;
    let mut r1: u32 = 1;
    let mut r2: u32 = 1;
    let mut main_lengths = vec![0u8; main_elements];
    let mut length_lengths = vec![0u8; LZX_NUM_SECONDARY_LENGTHS];
    let mut aligned_lengths = [0u8; LZX_ALIGNED_NUM_ELEMENTS];
    let mut bytes_since_reset = 0usize;

    while output.len() < expected_len {
        if reset_interval > 0 && bytes_since_reset >= reset_interval {
            r0 = 1;
            r1 = 1;
            r2 = 1;
            main_lengths.fill(0);
            length_lengths.fill(0);
            aligned_lengths.fill(0);
            bytes_since_reset = 0;
        }

        let block_type = reader.read_bits(3)?;
        let block_len_hi = reader.read_bits(16)?;
        let block_len_lo = reader.read_bits(8)?;
        let block_len = ((block_len_hi << 8) | block_len_lo) as usize;
        if block_len == 0 {
            return Err(HelpError::DecompressionFailed(
                "zero-length LZX block".into(),
            ));
        }

        match block_type {
            1 | 2 => {
                let aligned_tree = if block_type == 2 {
                    for slot in &mut aligned_lengths {
                        *slot = reader.read_bits(3)? as u8;
                    }
                    Some(CanonicalHuffman::from_lengths(&aligned_lengths)?)
                } else {
                    None
                };

                read_lzx_lengths(&mut reader, &mut main_lengths, 0, LZX_NUM_CHARS)?;
                read_lzx_lengths(&mut reader, &mut main_lengths, LZX_NUM_CHARS, main_elements)?;
                let main_tree = CanonicalHuffman::from_lengths(&main_lengths)?;

                read_lzx_lengths(
                    &mut reader,
                    &mut length_lengths,
                    0,
                    LZX_NUM_SECONDARY_LENGTHS,
                )?;
                let length_tree = CanonicalHuffman::from_lengths(&length_lengths)?;

                let mut remaining = block_len;
                while remaining > 0 && output.len() < expected_len {
                    let sym = main_tree.decode(&mut reader)? as usize;
                    if sym < LZX_NUM_CHARS {
                        output.push(sym as u8);
                        remaining -= 1;
                        bytes_since_reset += 1;
                    } else {
                        let match_header = sym - LZX_NUM_CHARS;
                        let mut match_len = match_header & LZX_NUM_PRIMARY_LENGTHS;
                        if match_len == LZX_NUM_PRIMARY_LENGTHS {
                            match_len += length_tree.decode(&mut reader)? as usize;
                        }
                        match_len += 2;

                        let pos_slot = match_header >> 3;
                        let match_offset: u32 = match pos_slot {
                            0 => r0,
                            1 => {
                                let tmp = r1;
                                r1 = r0;
                                r0 = tmp;
                                tmp
                            }
                            2 => {
                                let tmp = r2;
                                r2 = r0;
                                r0 = tmp;
                                tmp
                            }
                            slot if slot < LZX_POSITION_BASE.len() => {
                                let extra = LZX_EXTRA_BITS[slot];
                                let formatted = if block_type == 2 && extra >= 3 {
                                    let verbatim = reader.read_bits(extra - 3)? << 3;
                                    let aligned = aligned_tree
                                        .as_ref()
                                        .expect("aligned tree")
                                        .decode(&mut reader)?;
                                    verbatim | u32::from(aligned)
                                } else {
                                    reader.read_bits(extra)?
                                };
                                let off = LZX_POSITION_BASE[slot] + formatted - 2;
                                r2 = r1;
                                r1 = r0;
                                r0 = off;
                                off
                            }
                            slot => {
                                return Err(HelpError::DecompressionFailed(format!(
                                    "LZX position slot {slot} out of range"
                                )));
                            }
                        };

                        let dist = match_offset as usize;
                        if dist == 0 || dist > output.len() || dist > window_size {
                            return Err(HelpError::DecompressionFailed(format!(
                                "invalid LZX match distance {dist} at output len {}",
                                output.len()
                            )));
                        }
                        for _ in 0..match_len {
                            if output.len() >= expected_len || remaining == 0 {
                                break;
                            }
                            let byte = output[output.len() - dist];
                            output.push(byte);
                            remaining -= 1;
                            bytes_since_reset += 1;
                        }
                    }
                }
            }
            3 => {
                reader.align_to_16();
                r0 = reader.read_u32_le_aligned()?;
                r1 = reader.read_u32_le_aligned()?;
                r2 = reader.read_u32_le_aligned()?;
                let slice = reader.read_bytes_aligned(block_len)?;
                let take = block_len.min(expected_len - output.len());
                output.extend_from_slice(&slice[..take]);
                bytes_since_reset += take;
                if (block_len & 1) == 1 {
                    let _ = reader.read_bytes_aligned(1)?;
                }
            }
            other => {
                return Err(HelpError::DecompressionFailed(format!(
                    "invalid LZX block type {other}"
                )));
            }
        }
    }

    if intel_filesize != 0 && output.len() > 10 {
        reverse_intel_e8(&mut output, intel_filesize as i32);
    }

    Ok(output)
}

fn reverse_intel_e8(data: &mut [u8], filesize: i32) {
    let limit = data.len().saturating_sub(10);
    let mut i = 0usize;
    while i < limit {
        if data[i] == 0xE8 {
            let abs_val = i32::from_le_bytes([data[i + 1], data[i + 2], data[i + 3], data[i + 4]]);
            let cur_pos = i as i32;
            if abs_val >= -cur_pos && abs_val < filesize {
                let rel = if abs_val >= 0 {
                    abs_val - cur_pos
                } else {
                    abs_val + filesize
                };
                data[i + 1..i + 5].copy_from_slice(&rel.to_le_bytes());
            }
            i += 5;
        } else {
            i += 1;
        }
    }
}

/// Encode bytes into a valid MS-LZX Type 3 (uncompressed) stream with reset table offsets.
pub fn lzx_encode_uncompressed_stream(data: &[u8], block_size: usize) -> (Vec<u8>, Vec<u64>) {
    let block_size = block_size.max(1);
    let mut stream = Vec::new();
    let mut reset_offsets = Vec::new();

    if data.is_empty() {
        reset_offsets.push(0);
        return (stream, reset_offsets);
    }

    for (idx, chunk) in data.chunks(block_size).enumerate() {
        reset_offsets.push(stream.len() as u64);
        let len = chunk.len() as u32;
        if idx == 0 {
            // 1 bit E8=0, 3 bits block_type=3 (0b011), 24 bits block_len -> 28 bits = 2 x 16-bit LE words.
            let top28 = (0b0011u32 << 24) | (len & 0x00FF_FFFF);
            let word0 = ((top28 >> 12) & 0xFFFF) as u16;
            let word1 = ((top28 & 0x0FFF) << 4) as u16;
            stream.extend_from_slice(&word0.to_le_bytes());
            stream.extend_from_slice(&word1.to_le_bytes());
        } else {
            // Subsequent reset frames begin directly with 3 bits block_type=3 + 24 bits block_len = 27 bits.
            let top27 = (0b011u32 << 24) | (len & 0x00FF_FFFF);
            let word0 = ((top27 >> 11) & 0xFFFF) as u16;
            let word1 = ((top27 & 0x07FF) << 5) as u16;
            stream.extend_from_slice(&word0.to_le_bytes());
            stream.extend_from_slice(&word1.to_le_bytes());
        }
        // R0, R1, R2 = 1, 1, 1
        stream.extend_from_slice(&1u32.to_le_bytes());
        stream.extend_from_slice(&1u32.to_le_bytes());
        stream.extend_from_slice(&1u32.to_le_bytes());
        stream.extend_from_slice(chunk);
        if (chunk.len() & 1) == 1 {
            stream.push(0);
        }
    }

    (stream, reset_offsets)
}

// ============================================================================
// .HHC (TOC) & .HHK (Index) HTML Sitemap Parser
// ============================================================================

/// Parse an HTML Help Table of Contents (`.hhc`) document into a nested tree.
pub fn parse_hhc(input: &str) -> Vec<HelpTocNode> {
    let mut stack: Vec<Vec<HelpTocNode>> = vec![Vec::new()];
    let mut pos = 0usize;
    let bytes = input.as_bytes();

    while pos < bytes.len() {
        if bytes[pos] != b'<' {
            pos += 1;
            continue;
        }
        let Some(end_rel) = input[pos..].find('>') else {
            break;
        };
        let tag_body = input[pos + 1..pos + end_rel].trim();
        pos += end_rel + 1;

        let tag_lower = tag_body.to_ascii_lowercase();
        if tag_lower.starts_with("ul") && is_tag_boundary(&tag_lower, 2) {
            stack.push(Vec::new());
        } else if tag_lower.starts_with("/ul") {
            if stack.len() > 1 {
                let children = stack.pop().unwrap_or_default();
                if let Some(parent_list) = stack.last_mut() {
                    if let Some(last_node) = parent_list.last_mut() {
                        last_node.children.extend(children);
                    } else {
                        parent_list.extend(children);
                    }
                }
            }
        } else if tag_lower.starts_with("object") && is_tag_boundary(&tag_lower, 6) {
            let obj_end = find_closing_tag_ci(input, pos, "</object>");
            let inner = match obj_end {
                Some((end_idx, after_idx)) => {
                    let s = &input[pos..end_idx];
                    pos = after_idx;
                    s
                }
                None => &input[pos..],
            };
            let params = parse_sitemap_params(inner);
            if let Some(name) = params.get("name") {
                let node = HelpTocNode {
                    title: name.clone(),
                    local: params.get("local").cloned(),
                    children: Vec::new(),
                };
                if let Some(cur) = stack.last_mut() {
                    cur.push(node);
                }
            }
        }
    }

    while stack.len() > 1 {
        let children = stack.pop().unwrap_or_default();
        if let Some(parent_list) = stack.last_mut() {
            if let Some(last_node) = parent_list.last_mut() {
                last_node.children.extend(children);
            } else {
                parent_list.extend(children);
            }
        }
    }

    stack.pop().unwrap_or_default()
}

/// Parse an HTML Help Keyword Index (`.hhk`) document into flat `(keyword, local)` entries.
pub fn parse_hhk(input: &str) -> Vec<HelpIndexEntry> {
    let mut entries = Vec::new();
    let mut pos = 0usize;
    let bytes = input.as_bytes();

    while pos < bytes.len() {
        if bytes[pos] != b'<' {
            pos += 1;
            continue;
        }
        let Some(end_rel) = input[pos..].find('>') else {
            break;
        };
        let tag_body = input[pos + 1..pos + end_rel].trim();
        pos += end_rel + 1;

        let tag_lower = tag_body.to_ascii_lowercase();
        if tag_lower.starts_with("object") && is_tag_boundary(&tag_lower, 6) {
            let obj_end = find_closing_tag_ci(input, pos, "</object>");
            let inner = match obj_end {
                Some((end_idx, after_idx)) => {
                    let s = &input[pos..end_idx];
                    pos = after_idx;
                    s
                }
                None => &input[pos..],
            };
            let params = parse_sitemap_params(inner);
            if let (Some(keyword), Some(local)) = (params.get("name"), params.get("local")) {
                entries.push(HelpIndexEntry {
                    keyword: keyword.clone(),
                    local: local.clone(),
                });
            }
        }
    }

    entries
}

fn is_tag_boundary(tag: &str, len: usize) -> bool {
    tag.len() == len || matches!(tag.as_bytes()[len], b' ' | b'\t' | b'\r' | b'\n' | b'/')
}

fn find_closing_tag_ci(input: &str, start: usize, needle_lower: &str) -> Option<(usize, usize)> {
    let lower = input[start..].to_ascii_lowercase();
    let rel = lower.find(needle_lower)?;
    Some((start + rel, start + rel + needle_lower.len()))
}

fn parse_sitemap_params(inner: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let mut pos = 0usize;
    let bytes = inner.as_bytes();

    while pos < bytes.len() {
        if bytes[pos] != b'<' {
            pos += 1;
            continue;
        }
        let Some(end_rel) = inner[pos..].find('>') else {
            break;
        };
        let tag = inner[pos + 1..pos + end_rel].trim();
        pos += end_rel + 1;

        let tag_lower = tag.to_ascii_lowercase();
        if tag_lower.starts_with("param") && is_tag_boundary(&tag_lower, 5) {
            let attrs = parse_html_attributes(&tag[5..]);
            if let (Some(k), Some(v)) = (attrs.get("name"), attrs.get("value")) {
                map.entry(k.to_ascii_lowercase())
                    .or_insert_with(|| decode_basic_html_entities(v));
            }
        }
    }
    map
}

fn parse_html_attributes(attr_str: &str) -> BTreeMap<String, String> {
    let mut attrs = BTreeMap::new();
    let bytes = attr_str.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let name_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
        {
            i += 1;
        }
        if name_start == i {
            i += 1;
            continue;
        }
        let name = attr_str[name_start..i].to_ascii_lowercase();

        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let value = if bytes[i] == b'"' || bytes[i] == b'\'' {
            let quote = bytes[i];
            i += 1;
            let val_start = i;
            while i < bytes.len() && bytes[i] != quote {
                i += 1;
            }
            let v = &attr_str[val_start..i];
            if i < bytes.len() {
                i += 1;
            }
            v.to_string()
        } else {
            let val_start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            attr_str[val_start..i].to_string()
        };
        attrs.insert(name, value);
    }

    attrs
}

// ============================================================================
// Synthetic ITSF Builder (v2 / v3, PMGL + PMGI, Section 0 + Section 1 MS-LZX)
// ============================================================================

/// Builder for generating valid ITSF v2/v3 `.CHM` archives for round-trip testing.
#[derive(Debug, Clone)]
pub struct ChmBuilder {
    version: u32,
    lang_id: u32,
    chunk_size: u32,
    section0_files: BTreeMap<String, Vec<u8>>,
    section1_files: BTreeMap<String, Vec<u8>>,
    system: Option<ChmSystemMetadata>,
    strings: Vec<String>,
}

impl Default for ChmBuilder {
    fn default() -> Self {
        Self::new()
    }
}

impl ChmBuilder {
    pub fn new() -> Self {
        Self {
            version: 3,
            lang_id: 0x0409,
            chunk_size: 4096,
            section0_files: BTreeMap::new(),
            section1_files: BTreeMap::new(),
            system: None,
            strings: Vec::new(),
        }
    }

    pub fn version(mut self, version: u32) -> Self {
        self.version = if version == 2 { 2 } else { 3 };
        self
    }

    pub fn chunk_size(mut self, chunk_size: u32) -> Self {
        self.chunk_size = chunk_size.max(64);
        self
    }

    pub fn add_section0_file(mut self, path: impl Into<String>, data: Vec<u8>) -> Self {
        self.section0_files.insert(path.into(), data);
        self
    }

    pub fn add_compressed_file(mut self, path: impl Into<String>, data: Vec<u8>) -> Self {
        self.section1_files.insert(path.into(), data);
        self
    }

    pub fn with_system_metadata(mut self, meta: ChmSystemMetadata) -> Self {
        self.system = Some(meta);
        self
    }

    pub fn add_string(mut self, s: impl Into<String>) -> Self {
        self.strings.push(s.into());
        self
    }

    /// Serialize the archive into a complete ITSF `.CHM` byte vector.
    pub fn build(mut self) -> Vec<u8> {
        if let Some(ref meta) = self.system {
            self.section0_files
                .insert("/#SYSTEM".to_string(), encode_system_metadata(meta));
        }
        if !self.strings.is_empty() {
            let mut buf = vec![0u8]; // Offset 0 is always the empty string
            for s in &self.strings {
                buf.extend_from_slice(s.as_bytes());
                buf.push(0);
            }
            self.section0_files.insert("/#STRINGS".to_string(), buf);
        }

        // Pack Section 1 files into a single uncompressed payload and encode as MS-LZX.
        let mut sec1_entries: Vec<(String, u64, u64)> = Vec::new();
        if !self.section1_files.is_empty() {
            let mut sec1_plain = Vec::new();
            for (name, bytes) in &self.section1_files {
                let off = sec1_plain.len() as u64;
                sec1_plain.extend_from_slice(bytes);
                sec1_entries.push((name.clone(), off, bytes.len() as u64));
            }
            let (lzx_stream, reset_offsets) =
                lzx_encode_uncompressed_stream(&sec1_plain, LZX_FRAME_SIZE);

            // ControlData (28 bytes)
            let mut ctrl = Vec::with_capacity(28);
            ctrl.extend_from_slice(&6u32.to_le_bytes());
            ctrl.extend_from_slice(LZXC_MAGIC);
            ctrl.extend_from_slice(&2u32.to_le_bytes()); // version 2
            ctrl.extend_from_slice(&1u32.to_le_bytes()); // reset_interval = 1 frame (32 KiB)
            ctrl.extend_from_slice(&2u32.to_le_bytes()); // window_size = 2 frames (64 KiB)
            ctrl.extend_from_slice(&1u32.to_le_bytes()); // cache_size
            ctrl.extend_from_slice(&0u32.to_le_bytes());

            // ResetTable
            let mut rt = Vec::with_capacity(40 + reset_offsets.len() * 8);
            rt.extend_from_slice(&2u32.to_le_bytes()); // version
            rt.extend_from_slice(&(reset_offsets.len() as u32).to_le_bytes());
            rt.extend_from_slice(&8u32.to_le_bytes()); // entry_size
            rt.extend_from_slice(&40u32.to_le_bytes()); // table_offset
            rt.extend_from_slice(&(sec1_plain.len() as u64).to_le_bytes());
            rt.extend_from_slice(&(lzx_stream.len() as u64).to_le_bytes());
            rt.extend_from_slice(&(LZX_FRAME_SIZE as u64).to_le_bytes());
            for off in reset_offsets {
                rt.extend_from_slice(&off.to_le_bytes());
            }

            self.section0_files
                .insert(PATH_LZX_CONTROL_DATA.to_string(), ctrl);
            self.section0_files
                .insert(PATH_LZX_RESET_TABLE.to_string(), rt);
            self.section0_files
                .insert(PATH_LZX_CONTENT.to_string(), lzx_stream);
        }

        // Pack Section 0 data and collect all directory entries sorted case-insensitively.
        let mut sec0_blob = Vec::new();
        let mut all_entries = Vec::new();
        for (name, bytes) in &self.section0_files {
            let off = sec0_blob.len() as u64;
            sec0_blob.extend_from_slice(bytes);
            all_entries.push(ChmDirectoryEntry {
                name: name.clone(),
                section: 0,
                offset: off,
                length: bytes.len() as u64,
            });
        }
        for (name, off, len) in sec1_entries {
            all_entries.push(ChmDirectoryEntry {
                name,
                section: 1,
                offset: off,
                length: len,
            });
        }
        all_entries.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));

        // Build PMGL chunks.
        let chunk_size = self.chunk_size as usize;
        let mut pmgl_chunks: Vec<(String, Vec<u8>)> = Vec::new();
        let mut cur_payload = Vec::new();
        let mut cur_first_name: Option<String> = None;

        for entry in &all_entries {
            let mut enc = Vec::new();
            encode_encint(entry.name.len() as u64, &mut enc);
            enc.extend_from_slice(entry.name.as_bytes());
            encode_encint(entry.section, &mut enc);
            encode_encint(entry.offset, &mut enc);
            encode_encint(entry.length, &mut enc);

            // Reserve 20 bytes for PMGL header and 2 bytes for quickref count at end.
            if !cur_payload.is_empty() && 20 + cur_payload.len() + enc.len() + 2 > chunk_size {
                pmgl_chunks.push((
                    cur_first_name.take().unwrap_or_default(),
                    std::mem::take(&mut cur_payload),
                ));
            }
            if cur_first_name.is_none() {
                cur_first_name = Some(entry.name.clone());
            }
            cur_payload.extend_from_slice(&enc);
        }
        if !cur_payload.is_empty() || pmgl_chunks.is_empty() {
            pmgl_chunks.push((cur_first_name.unwrap_or_default(), cur_payload));
        }

        let pmgl_count = pmgl_chunks.len();
        let mut raw_chunks: Vec<Vec<u8>> = Vec::new();
        for (idx, (_, payload)) in pmgl_chunks.iter().enumerate() {
            let mut chunk = vec![0u8; chunk_size];
            chunk[0..4].copy_from_slice(PMGL_MAGIC);
            let free_space = (chunk_size - 20 - payload.len()) as u32;
            chunk[4..8].copy_from_slice(&free_space.to_le_bytes());
            let prev = if idx == 0 { -1i32 } else { (idx - 1) as i32 };
            let next = if idx + 1 == pmgl_count {
                -1i32
            } else {
                (idx + 1) as i32
            };
            chunk[12..16].copy_from_slice(&prev.to_le_bytes());
            chunk[16..20].copy_from_slice(&next.to_le_bytes());
            chunk[20..20 + payload.len()].copy_from_slice(payload);
            raw_chunks.push(chunk);
        }

        // If more than 1 PMGL chunk, generate a PMGI root index chunk.
        let (index_depth, index_root) = if pmgl_count > 1 {
            let mut pmgi_payload = Vec::new();
            for (idx, (first_name, _)) in pmgl_chunks.iter().enumerate() {
                encode_encint(first_name.len() as u64, &mut pmgi_payload);
                pmgi_payload.extend_from_slice(first_name.as_bytes());
                encode_encint(idx as u64, &mut pmgi_payload);
            }
            let mut pmgi = vec![0u8; chunk_size];
            pmgi[0..4].copy_from_slice(PMGI_MAGIC);
            let free_space = (chunk_size - 8 - pmgi_payload.len()) as u32;
            pmgi[4..8].copy_from_slice(&free_space.to_le_bytes());
            pmgi[8..8 + pmgi_payload.len()].copy_from_slice(&pmgi_payload);
            let root_idx = raw_chunks.len() as i32;
            raw_chunks.push(pmgi);
            (2u32, root_idx)
        } else {
            (1u32, -1i32)
        };

        let header_len: u32 = if self.version == 3 { 96 } else { 88 };
        let sec0_offset = u64::from(header_len);
        let sec0_len = 24u64;
        let dir_offset = sec0_offset + sec0_len;
        let itsp_len = 84u64;
        let dir_len = itsp_len + (raw_chunks.len() as u64) * (chunk_size as u64);
        let data_offset = dir_offset + dir_len;
        let total_file_size = data_offset + sec0_blob.len() as u64;

        let mut out = Vec::with_capacity(total_file_size as usize);
        // ITSF header
        out.extend_from_slice(ITSF_MAGIC);
        out.extend_from_slice(&self.version.to_le_bytes());
        out.extend_from_slice(&header_len.to_le_bytes());
        out.extend_from_slice(&1u32.to_le_bytes());
        out.extend_from_slice(&0x5F37_59DFu32.to_le_bytes());
        out.extend_from_slice(&self.lang_id.to_le_bytes());
        out.extend_from_slice(&ITSF_DIR_GUID);
        out.extend_from_slice(&ITSF_STREAM_GUID);
        out.extend_from_slice(&sec0_offset.to_le_bytes());
        out.extend_from_slice(&sec0_len.to_le_bytes());
        out.extend_from_slice(&dir_offset.to_le_bytes());
        out.extend_from_slice(&dir_len.to_le_bytes());
        if self.version == 3 {
            out.extend_from_slice(&data_offset.to_le_bytes());
        }

        // Header Section 0 (24 bytes)
        out.extend_from_slice(&0x01FEu32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&total_file_size.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());

        // ITSP header (84 bytes)
        out.extend_from_slice(ITSP_MAGIC);
        out.extend_from_slice(&1u32.to_le_bytes()); // version
        out.extend_from_slice(&84u32.to_le_bytes()); // header_len
        out.extend_from_slice(&0x0Au32.to_le_bytes());
        out.extend_from_slice(&self.chunk_size.to_le_bytes());
        out.extend_from_slice(&2u32.to_le_bytes()); // quickref_density
        out.extend_from_slice(&index_depth.to_le_bytes());
        out.extend_from_slice(&index_root.to_le_bytes());
        out.extend_from_slice(&0i32.to_le_bytes()); // first_pmgl
        out.extend_from_slice(&((pmgl_count as i32) - 1).to_le_bytes()); // last_pmgl
        out.extend_from_slice(&(-1i32).to_le_bytes());
        out.extend_from_slice(&(raw_chunks.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.lang_id.to_le_bytes());
        out.extend_from_slice(&ITSF_DIR_GUID);
        out.extend_from_slice(&84u32.to_le_bytes());
        out.extend_from_slice(&(-1i32).to_le_bytes());
        out.extend_from_slice(&(-1i32).to_le_bytes());
        out.extend_from_slice(&(-1i32).to_le_bytes());

        for chunk in raw_chunks {
            out.extend_from_slice(&chunk);
        }
        out.extend_from_slice(&sec0_blob);
        out
    }
}

fn encode_system_metadata(meta: &ChmSystemMetadata) -> Vec<u8> {
    let mut out = Vec::new();
    let version = if meta.version == 0 { 3 } else { meta.version };
    out.extend_from_slice(&version.to_le_bytes());

    let push_cstr = |buf: &mut Vec<u8>, code: u16, s: &str| {
        buf.extend_from_slice(&code.to_le_bytes());
        let len = (s.len() + 1) as u16;
        buf.extend_from_slice(&len.to_le_bytes());
        buf.extend_from_slice(s.as_bytes());
        buf.push(0);
    };

    if let Some(ref s) = meta.contents_file {
        push_cstr(&mut out, 0, s);
    }
    if let Some(ref s) = meta.index_file {
        push_cstr(&mut out, 1, s);
    }
    if let Some(ref s) = meta.default_topic {
        push_cstr(&mut out, 2, s);
    }
    if let Some(ref s) = meta.title {
        push_cstr(&mut out, 3, s);
    }
    if let Some(lcid) = meta.lcid {
        out.extend_from_slice(&4u16.to_le_bytes());
        out.extend_from_slice(&4u16.to_le_bytes());
        out.extend_from_slice(&lcid.to_le_bytes());
    }
    if let Some(ref s) = meta.default_window {
        push_cstr(&mut out, 5, s);
    }
    if let Some(ref s) = meta.compiled_file {
        push_cstr(&mut out, 6, s);
    }
    if let Some(ref s) = meta.compiler_version {
        push_cstr(&mut out, 9, s);
    }
    if let Some(ts) = meta.timestamp {
        out.extend_from_slice(&10u16.to_le_bytes());
        out.extend_from_slice(&4u16.to_le_bytes());
        out.extend_from_slice(&ts.to_le_bytes());
    }
    if let Some(ref s) = meta.default_font {
        push_cstr(&mut out, 16, s);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encint_round_trip_edge_values() {
        for value in [0u64, 1, 127, 128, 16383, 16384, 0xFFFF_FFFF, 0x0123_4567_89AB] {
            let mut buf = Vec::new();
            encode_encint(value, &mut buf);
            let mut pos = 0;
            let decoded = decode_encint(&buf, &mut pos).unwrap();
            assert_eq!(decoded, value);
            assert_eq!(pos, buf.len());
        }
    }

    #[test]
    fn chm_v3_round_trip_section0_section1_lzx_system_strings_hhc_hhk() {
        let hhc = r#"<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML//EN">
<HTML><BODY>
<UL>
  <LI><OBJECT type="text/sitemap">
        <param name="Name" value="Calculator &amp; Math">
        <param name="Local" value="overview.htm">
      </OBJECT>
  <UL>
    <LI><OBJECT type="text/sitemap">
          <param name="Name" value="Simple Calculation">
          <param name="Local" value="simple.htm">
        </OBJECT>
  </UL>
</UL>
</BODY></HTML>"#;

        let hhk = r#"<HTML><BODY><UL>
  <LI><OBJECT type="text/sitemap">
        <param name="Name" value="addition">
        <param name="Local" value="simple.htm">
      </OBJECT>
  <LI><OBJECT type="text/sitemap">
        <param name="Name" value="overview">
        <param name="Local" value="overview.htm">
      </OBJECT>
</UL></BODY></HTML>"#;

        let overview_html = b"<h1>Calculator overview</h1><p>Standard &amp; Scientific.</p>";
        let simple_html = b"<h1>Simple</h1><p>1 + 1 = 2</p>";

        let chm_bytes = ChmBuilder::new()
            .version(3)
            .with_system_metadata(ChmSystemMetadata {
                version: 3,
                contents_file: Some("/calc.hhc".into()),
                index_file: Some("/calc.hhk".into()),
                default_topic: Some("/overview.htm".into()),
                title: Some("Calculator Help".into()),
                lcid: Some(0x0409),
                default_window: Some("Main".into()),
                compiled_file: Some("calc.chm".into()),
                compiler_version: Some("HHA Version 4.74.8702".into()),
                timestamp: Some(123456),
                default_font: Some("Tahoma,8,0".into()),
            })
            .add_string("Calculator")
            .add_string("overview.htm")
            .add_section0_file("/calc.hhc", hhc.as_bytes().to_vec())
            .add_section0_file("/calc.hhk", hhk.as_bytes().to_vec())
            .add_compressed_file("/overview.htm", overview_html.to_vec())
            .add_compressed_file("/simple.htm", simple_html.to_vec())
            .build();

        let archive = ChmArchive::parse(chm_bytes).unwrap();
        assert_eq!(archive.itsf.version, 3);

        let sys = archive.system_metadata().unwrap();
        assert_eq!(sys.title.as_deref(), Some("Calculator Help"));
        assert_eq!(sys.default_topic.as_deref(), Some("/overview.htm"));
        assert_eq!(sys.lcid, Some(0x0409));

        let strings = archive.strings_table().unwrap();
        assert_eq!(strings.get(0).as_deref(), Some(""));
        assert_eq!(strings.get(1).as_deref(), Some("Calculator"));
        assert_eq!(strings.get(12).as_deref(), Some("overview.htm"));

        assert_eq!(archive.read_file("/overview.htm").unwrap(), overview_html);
        assert_eq!(archive.read_file("/simple.htm").unwrap(), simple_html);

        let toc = archive.parse_toc().unwrap();
        assert_eq!(toc.len(), 1);
        assert_eq!(toc[0].title, "Calculator & Math");
        assert_eq!(toc[0].local.as_deref(), Some("overview.htm"));
        assert_eq!(toc[0].children.len(), 1);
        assert_eq!(toc[0].children[0].title, "Simple Calculation");

        let index = archive.parse_index().unwrap();
        assert_eq!(index.len(), 2);
        assert_eq!(index[0].keyword, "addition");
        assert_eq!(index[0].local, "simple.htm");
    }

    #[test]
    fn chm_v2_and_pmgi_multi_chunk_index_lookup() {
        let mut builder = ChmBuilder::new().version(2).chunk_size(128);
        for i in 0..16 {
            let name = format!("/topic_{i:02}.htm");
            let body = format!("<h1>Topic {i}</h1>").into_bytes();
            builder = builder.add_section0_file(name, body);
        }
        let chm_bytes = builder.build();
        let archive = ChmArchive::parse(chm_bytes).unwrap();
        assert_eq!(archive.itsf.version, 2);
        assert!(archive.itsp.index_root >= 0);
        assert!(!archive.pmgi_chunks().is_empty());

        let found = archive.lookup_via_pmgi("/topic_11.htm").unwrap();
        assert_eq!(found.name, "/topic_11.htm");
        assert_eq!(
            archive.read_file("/topic_11.htm").unwrap(),
            b"<h1>Topic 11</h1>"
        );
    }

    #[test]
    fn chm_section1_spans_multiple_lzx_reset_blocks() {
        let mut big = Vec::with_capacity(70_000);
        for i in 0..70_000usize {
            big.push(((i * 31 + 7) & 0xFF) as u8);
        }
        let tail = b"after two 32 KiB reset frames";
        let chm_bytes = ChmBuilder::new()
            .add_compressed_file("/large.bin", big.clone())
            .add_compressed_file("/tail.txt", tail.to_vec())
            .build();
        let archive = ChmArchive::parse(chm_bytes).unwrap();
        let extracted = archive.read_file("/large.bin").unwrap();
        assert_eq!(extracted, big);
        assert_eq!(archive.read_file("/tail.txt").unwrap(), tail);
    }

    #[test]
    fn lzx_verbatim_huffman_block_with_match_backref() {
        // Construct a minimal Type 1 (Verbatim) LZX bitstream encoding "ABABABAB"
        // using literals 'A' (65), 'B' (66), and a match of length 6 at offset 2 (slot 4, extra 0 -> 4+0-2=2).
        struct BitWriter {
            words: Vec<u16>,
            cur: u32,
            bits: u8,
        }
        impl BitWriter {
            fn new() -> Self {
                Self {
                    words: Vec::new(),
                    cur: 0,
                    bits: 0,
                }
            }
            fn push(&mut self, val: u32, n: u8) {
                for shift in (0..n).rev() {
                    self.cur = (self.cur << 1) | ((val >> shift) & 1);
                    self.bits += 1;
                    if self.bits == 16 {
                        self.words.push(self.cur as u16);
                        self.cur = 0;
                        self.bits = 0;
                    }
                }
            }
            fn finish(mut self) -> Vec<u8> {
                if self.bits > 0 {
                    self.words.push((self.cur << (16 - self.bits)) as u16);
                }
                let mut out = Vec::with_capacity(self.words.len() * 2);
                for w in self.words {
                    out.extend_from_slice(&w.to_le_bytes());
                }
                out
            }
        }

        // Window 15 bits => 30 pos slots => main_elements = 256 + 240 = 496.
        // We assign code lengths:
        //   sym 65 ('A'): len 2 -> code 00
        //   sym 66 ('B'): len 2 -> code 01
        //   sym 256 + (4<<3) + 4 = 292 (slot 4, len_hdr 4 => match_len = 6): len 1 -> code 1 (wait: canonical assigns shorter codes first: len 1 => 0, len 2 => 10, 11)
        // So sym 292 -> code 0 (1 bit), sym 65 -> code 10 (2 bits), sym 66 -> code 11 (2 bits).
        // Wait: canonical sum of 2^-len = 1/2 + 1/4 + 1/4 = 1.0 (exact complete tree!).
        let mut bw = BitWriter::new();
        bw.push(0, 1); // E8 = 0
        bw.push(1, 3); // block_type = 1 (Verbatim)
        bw.push(8, 24); // block_len = 8 bytes ("ABABABAB")

        // Helper to write a pretree where pretree symbols:
        //   0 -> len 2 (code 00)
        //   15 (delta -15 => +2) -> len 2 (code 01)
        //   16 (delta -16 => +1) -> len 2 (code 10)
        //   18 (run of 20..51 zeros) -> len 2 (code 11)
        // Wait: 4 symbols of length 2 => codes: 0->00, 15->01, 16->10, 18->11.
        let write_pretree = |bw: &mut BitWriter| {
            for s in 0..20 {
                let len = match s {
                    0 | 15 | 16 | 18 => 2,
                    _ => 0,
                };
                bw.push(len, 4);
            }
        };

        // 1) Main tree first 256 elements:
        //    65 zeros (sym 18: 45 => 25, then sym 18: 20 => 0) -> 45 + 20 = 65
        //    sym 65: delta 15 => len 2
        //    sym 66: delta 15 => len 2
        //    remaining 189 zeros: 51 + 51 + 51 + 36 = 189
        write_pretree(&mut bw);
        bw.push(0b11, 2);
        bw.push(25, 5); // 45 zeros
        bw.push(0b11, 2);
        bw.push(0, 5); // 20 zeros (total 65)
        bw.push(0b01, 2); // sym 65 = len 2
        bw.push(0b01, 2); // sym 66 = len 2
        for run in [51u32, 51, 51, 36] {
            bw.push(0b11, 2);
            bw.push(run - 20, 5);
        }

        // 2) Main tree remaining 240 elements (indices 256..496):
        //    index 292 is offset 36 into this range:
        //    36 zeros (sym 18, 16), then sym 292 = len 1 (delta 16 => code 10), then 203 zeros (51+51+51+50)
        write_pretree(&mut bw);
        bw.push(0b11, 2);
        bw.push(16, 5); // 36 zeros
        bw.push(0b10, 2); // sym 292 = len 1
        for run in [51u32, 51, 51, 50] {
            bw.push(0b11, 2);
            bw.push(run - 20, 5);
        }

        // 3) Length tree (249 elements): all zeros (51+51+51+51+45 = 249)
        write_pretree(&mut bw);
        for run in [51u32, 51, 51, 51, 45] {
            bw.push(0b11, 2);
            bw.push(run - 20, 5);
        }

        // Emit compressed payload: 'A' (10), 'B' (11), match sym 292 (0) + 1 extra bit (0 -> offset 2)
        bw.push(0b10, 2);
        bw.push(0b11, 2);
        bw.push(0b0, 1);
        bw.push(0b0, 1); // extra bit for slot 4 => formatted=0 => offset = 4+0-2 = 2

        let stream = bw.finish();
        let decoded = lzx_decompress(&stream, 8, 15, 0x8000).unwrap();
        assert_eq!(decoded, b"ABABABAB");
    }

    #[test]
    fn reject_invalid_itsf_signature() {
        let bad = vec![0u8; 100];
        assert!(matches!(
            ChmArchive::parse(bad),
            Err(HelpError::InvalidSignature("ITSF header"))
        ));
    }
}
