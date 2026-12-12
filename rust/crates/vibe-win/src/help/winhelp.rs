//! WinHelp 3.1 / 4.0 (`.HLP`, magic `0x00035F3F`) binary format parser,
//! internal B+tree filesystem (`|SYSTEM`, `|TOPIC`, `|TTLBTREE`, `|CTXOMAP`),
//! Zeck LZ77 decompressor/compressor, topic text extractor, and synthetic builder.

use std::collections::BTreeMap;

use super::HelpError;

/// WinHelp file header magic (`0x00035F3F`).
pub const WINHELP_MAGIC: u32 = 0x0003_5F3F;
/// WinHelp internal B+tree header magic (`0x293B`).
pub const BTREE_MAGIC: u16 = 0x293B;
/// WinHelp `|SYSTEM` file magic (`0x036C`).
pub const SYSTEM_MAGIC: u16 = 0x036C;

/// `|SYSTEM` flags: uncompressed `|TOPIC` blocks.
pub const SYSTEM_FLAG_UNCOMPRESSED: u16 = 0x0000;
/// `|SYSTEM` flags: 4 KiB Zeck LZ77 compressed `|TOPIC` blocks (WinHelp 3.1/4.0).
pub const SYSTEM_FLAG_ZECK_4K: u16 = 0x0004;
/// `|SYSTEM` flags: 2 KiB Zeck LZ77 compressed `|TOPIC` blocks.
pub const SYSTEM_FLAG_ZECK_2K: u16 = 0x0008;

/// TopicLink record type: start of a new topic.
pub const TOPIC_RECORD_HEADER: u8 = 0x02;
/// TopicLink record type: text paragraph (WinHelp 3.1/4.0).
pub const TOPIC_RECORD_TEXT: u8 = 0x20;
/// TopicLink record type: table paragraph.
pub const TOPIC_RECORD_TABLE: u8 = 0x23;

fn read_u16_le(data: &[u8], offset: usize, ctx: &'static str) -> Result<u16, HelpError> {
    let bytes: [u8; 2] = data
        .get(offset..offset + 2)
        .ok_or(HelpError::UnexpectedEof(ctx))?
        .try_into()
        .map_err(|_| HelpError::UnexpectedEof(ctx))?;
    Ok(u16::from_le_bytes(bytes))
}

fn read_i16_le(data: &[u8], offset: usize, ctx: &'static str) -> Result<i16, HelpError> {
    Ok(read_u16_le(data, offset, ctx)? as i16)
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

fn read_cstr(data: &[u8], pos: &mut usize, ctx: &'static str) -> Result<String, HelpError> {
    if *pos >= data.len() {
        return Err(HelpError::UnexpectedEof(ctx));
    }
    let start = *pos;
    let rel_end = data[start..]
        .iter()
        .position(|&b| b == 0)
        .ok_or(HelpError::UnexpectedEof(ctx))?;
    *pos = start + rel_end + 1;
    Ok(String::from_utf8_lossy(&data[start..start + rel_end]).into_owned())
}

/// Decompress a WinHelp Zeck LZ77 stream.
///
/// Format: control byte (8 bits, LSB first).
/// - Bit 0: 1 literal byte.
/// - Bit 1: 16-bit little-endian back-reference token:
///   `length = ((token >> 12) & 0x0F) + 3` (3..=18),
///   `distance = (token & 0x0FFF) + 1` (1..=4096).
pub fn zeck_decompress(input: &[u8]) -> Result<Vec<u8>, HelpError> {
    let mut output = Vec::with_capacity(input.len() * 2);
    let mut pos = 0usize;

    while pos < input.len() {
        let flags = input[pos];
        pos += 1;

        for bit in 0..8u8 {
            if pos >= input.len() {
                break;
            }
            if (flags & (1 << bit)) == 0 {
                output.push(input[pos]);
                pos += 1;
            } else {
                if pos + 2 > input.len() {
                    return Err(HelpError::DecompressionFailed(
                        "truncated Zeck LZ77 match token".into(),
                    ));
                }
                let token = u16::from_le_bytes([input[pos], input[pos + 1]]);
                pos += 2;
                let distance = usize::from(token & 0x0FFF) + 1;
                let length = usize::from((token >> 12) & 0x0F) + 3;
                if distance > output.len() {
                    return Err(HelpError::DecompressionFailed(format!(
                        "Zeck LZ77 distance {distance} exceeds output length {}",
                        output.len()
                    )));
                }
                for _ in 0..length {
                    let b = output[output.len() - distance];
                    output.push(b);
                }
            }
        }
    }

    Ok(output)
}

/// Compress bytes into WinHelp Zeck LZ77 format.
pub fn zeck_compress(input: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len());
    let mut pos = 0usize;

    while pos < input.len() {
        let flag_idx = out.len();
        out.push(0u8);
        let mut flags = 0u8;

        for bit in 0..8u8 {
            if pos >= input.len() {
                break;
            }
            // Search up to 4096 bytes back for the longest match (3..=18 bytes).
            let window_start = pos.saturating_sub(4096);
            let max_len = (input.len() - pos).min(18);
            let mut best_len = 0usize;
            let mut best_dist = 0usize;

            if max_len >= 3 {
                for cand in window_start..pos {
                    let mut mlen = 0usize;
                    while mlen < max_len && input[cand + mlen] == input[pos + mlen] {
                        mlen += 1;
                    }
                    if mlen > best_len {
                        best_len = mlen;
                        best_dist = pos - cand;
                        if best_len == 18 {
                            break;
                        }
                    }
                }
            }

            if best_len >= 3 {
                flags |= 1 << bit;
                let token = (((best_len - 3) as u16) << 12) | ((best_dist - 1) as u16);
                out.extend_from_slice(&token.to_le_bytes());
                pos += best_len;
            } else {
                out.push(input[pos]);
                pos += 1;
            }
        }
        out[flag_idx] = flags;
    }

    out
}

/// WinHelp 16-byte file header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinHelpHeader {
    pub magic: u32,
    pub directory_start: u32,
    pub first_free_block: i32,
    pub entire_file_size: u32,
}

impl WinHelpHeader {
    pub fn parse(data: &[u8]) -> Result<Self, HelpError> {
        if data.len() < 16 {
            return Err(HelpError::UnexpectedEof("WinHelp header"));
        }
        let magic = read_u32_le(data, 0, "WinHelp magic")?;
        if magic != WINHELP_MAGIC {
            return Err(HelpError::InvalidSignature("WinHelp header"));
        }
        Ok(Self {
            magic,
            directory_start: read_u32_le(data, 4, "WinHelp directory_start")?,
            first_free_block: read_i32_le(data, 8, "WinHelp first_free_block")?,
            entire_file_size: read_u32_le(data, 12, "WinHelp entire_file_size")?,
        })
    }
}

/// WinHelp 38-byte internal B+tree header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BTreeHeader {
    pub magic: u16,
    pub flags: u16,
    pub page_size: u16,
    pub structure: String,
    pub page_splits: u16,
    pub root_page: u16,
    pub total_pages: u16,
    pub n_levels: u16,
    pub total_entries: u32,
}

impl BTreeHeader {
    pub fn parse(data: &[u8]) -> Result<Self, HelpError> {
        if data.len() < 38 {
            return Err(HelpError::UnexpectedEof("WinHelp B+tree header"));
        }
        let magic = read_u16_le(data, 0, "B+tree magic")?;
        if magic != BTREE_MAGIC {
            return Err(HelpError::InvalidSignature("WinHelp B+tree header"));
        }
        let flags = read_u16_le(data, 2, "B+tree flags")?;
        let page_size = read_u16_le(data, 4, "B+tree page_size")?;
        if page_size < 16 {
            return Err(HelpError::InvalidFormat(format!(
                "invalid B+tree page_size {page_size}"
            )));
        }
        let struct_end = data[6..22].iter().position(|&b| b == 0).unwrap_or(16);
        let structure = String::from_utf8_lossy(&data[6..6 + struct_end]).into_owned();
        let page_splits = read_u16_le(data, 24, "B+tree page_splits")?;
        let root_page = read_u16_le(data, 26, "B+tree root_page")?;
        let total_pages = read_u16_le(data, 30, "B+tree total_pages")?;
        let n_levels = read_u16_le(data, 32, "B+tree n_levels")?;
        let total_entries = read_u32_le(data, 34, "B+tree total_entries")?;

        Ok(Self {
            magic,
            flags,
            page_size,
            structure,
            page_splits,
            root_page,
            total_pages,
            n_levels,
            total_entries,
        })
    }
}

/// Parsed `|SYSTEM` metadata from a WinHelp file.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WinHelpSystemInfo {
    pub minor: u16,
    pub major: u16,
    pub gen_date: u32,
    pub flags: u16,
    pub title: Option<String>,
    pub copyright: Option<String>,
    pub contents_offset: Option<u32>,
    pub macros: Vec<String>,
    pub citation: Option<String>,
    pub lcid: Option<u32>,
    pub cnt_file: Option<String>,
}

impl WinHelpSystemInfo {
    pub fn parse(data: &[u8]) -> Result<Self, HelpError> {
        if data.len() < 12 {
            return Err(HelpError::UnexpectedEof("|SYSTEM header"));
        }
        let magic = read_u16_le(data, 0, "|SYSTEM magic")?;
        if magic != SYSTEM_MAGIC {
            return Err(HelpError::InvalidSignature("|SYSTEM header"));
        }
        let mut info = Self {
            minor: read_u16_le(data, 2, "|SYSTEM minor")?,
            major: read_u16_le(data, 4, "|SYSTEM major")?,
            gen_date: read_u32_le(data, 6, "|SYSTEM gen_date")?,
            flags: read_u16_le(data, 10, "|SYSTEM flags")?,
            ..Self::default()
        };

        let mut pos = 12usize;
        while pos + 4 <= data.len() {
            let rec_type = read_u16_le(data, pos, "|SYSTEM record type")?;
            let rec_len = read_u16_le(data, pos + 2, "|SYSTEM record len")? as usize;
            pos += 4;
            if pos + rec_len > data.len() {
                return Err(HelpError::UnexpectedEof("|SYSTEM record payload"));
            }
            let payload = &data[pos..pos + rec_len];
            pos += rec_len;

            let as_cstr = |b: &[u8]| -> String {
                let end = b.iter().position(|&c| c == 0).unwrap_or(b.len());
                String::from_utf8_lossy(&b[..end]).into_owned()
            };

            match rec_type {
                1 => info.title = Some(as_cstr(payload)),
                2 => info.copyright = Some(as_cstr(payload)),
                3 if payload.len() >= 4 => {
                    info.contents_offset = Some(read_u32_le(payload, 0, "|SYSTEM contents")?);
                }
                4 => info.macros.push(as_cstr(payload)),
                8 => info.citation = Some(as_cstr(payload)),
                9 if payload.len() >= 4 => {
                    info.lcid = Some(read_u32_le(payload, 0, "|SYSTEM lcid")?);
                }
                10 => info.cnt_file = Some(as_cstr(payload)),
                _ => {}
            }
        }

        Ok(info)
    }

    pub fn is_zeck_compressed(&self) -> bool {
        (self.flags & (SYSTEM_FLAG_ZECK_4K | SYSTEM_FLAG_ZECK_2K)) != 0
    }

    pub fn topic_block_size(&self) -> usize {
        if (self.flags & SYSTEM_FLAG_ZECK_2K) != 0 {
            2048
        } else {
            4096
        }
    }
}

/// An extracted WinHelp topic with its offset, title, and paragraph text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinHelpTopic {
    pub offset: u32,
    pub title: String,
    pub paragraphs: Vec<String>,
}

/// Parsed WinHelp 3.1 / 4.0 (`.HLP`) archive.
#[derive(Debug, Clone)]
pub struct WinHelpArchive {
    raw: Vec<u8>,
    pub header: WinHelpHeader,
    pub dir_btree: BTreeHeader,
    files: BTreeMap<String, u32>,
}

impl WinHelpArchive {
    /// Parse a `.HLP` file from raw bytes.
    pub fn parse(data: Vec<u8>) -> Result<Self, HelpError> {
        let header = WinHelpHeader::parse(&data)?;
        let dir_payload = read_internal_file_at(&data, header.directory_start as usize)?;
        let (dir_btree, entries) = parse_str_u32_btree(dir_payload)?;

        let mut files = BTreeMap::new();
        for (name, offset) in entries {
            files.insert(name, offset);
        }

        Ok(Self {
            raw: data,
            header,
            dir_btree,
            files,
        })
    }

    /// List all internal files stored in the B+tree directory.
    pub fn file_names(&self) -> Vec<&str> {
        self.files.keys().map(String::as_str).collect()
    }

    /// Read the payload of an internal file (e.g. `"|SYSTEM"`, `"|TOPIC"`, `"|TTLBTREE"`, `"|CTXOMAP"`).
    pub fn read_internal_file(&self, name: &str) -> Result<Vec<u8>, HelpError> {
        let offset = self
            .files
            .get(name)
            .copied()
            .ok_or_else(|| HelpError::NotFound(name.to_string()))?;
        let slice = read_internal_file_at(&self.raw, offset as usize)?;
        Ok(slice.to_vec())
    }

    /// Parse `|SYSTEM` metadata.
    pub fn system_info(&self) -> Result<WinHelpSystemInfo, HelpError> {
        let bytes = self.read_internal_file("|SYSTEM")?;
        WinHelpSystemInfo::parse(&bytes)
    }

    /// Parse `|CTXOMAP` mapping `(context_id -> topic_offset)`.
    pub fn context_map(&self) -> Result<BTreeMap<u32, u32>, HelpError> {
        let bytes = self.read_internal_file("|CTXOMAP")?;
        if bytes.len() < 2 {
            return Err(HelpError::UnexpectedEof("|CTXOMAP count"));
        }
        let count = read_u16_le(&bytes, 0, "|CTXOMAP count")? as usize;
        let mut map = BTreeMap::new();
        let mut pos = 2usize;
        for _ in 0..count {
            let ctx_id = read_u32_le(&bytes, pos, "|CTXOMAP context_id")?;
            let topic_off = read_u32_le(&bytes, pos + 4, "|CTXOMAP topic_offset")?;
            pos += 8;
            map.insert(ctx_id, topic_off);
        }
        Ok(map)
    }

    /// Parse `|TTLBTREE` mapping `(topic_offset -> topic_title)`.
    pub fn topic_titles(&self) -> Result<BTreeMap<u32, String>, HelpError> {
        let bytes = self.read_internal_file("|TTLBTREE")?;
        let (_, entries) = parse_u32_str_btree(&bytes)?;
        Ok(entries.into_iter().collect())
    }

    /// Decompress (if Zeck LZ77 flagged) and extract topics and paragraphs from `|TOPIC`.
    pub fn extract_topics(&self) -> Result<Vec<WinHelpTopic>, HelpError> {
        let sys = self.system_info()?;
        let topic_raw = self.read_internal_file("|TOPIC")?;
        let titles = self.topic_titles().unwrap_or_default();

        let block_size = sys.topic_block_size();
        let compressed = sys.is_zeck_compressed();

        // Reassemble decompressed topic stream across all topic blocks.
        let mut stream = Vec::new();
        let mut block_start = 0usize;
        while block_start + 12 <= topic_raw.len() {
            let block_end = (block_start + block_size).min(topic_raw.len());
            let body = &topic_raw[block_start + 12..block_end];
            if compressed {
                let decomp = zeck_decompress(body)?;
                stream.extend_from_slice(&decomp);
            } else {
                stream.extend_from_slice(body);
            }
            block_start += block_size;
        }

        // Walk TopicLink records.
        let mut topics: Vec<WinHelpTopic> = Vec::new();
        let mut pos = 0usize;
        while pos + 21 <= stream.len() {
            let link_size = read_u32_le(&stream, pos, "TopicLink block_size")? as usize;
            if link_size < 21 || pos + link_size > stream.len() {
                break;
            }
            let data_len2 = read_u32_le(&stream, pos + 4, "TopicLink data_len2")? as usize;
            let data_len1 = read_u32_le(&stream, pos + 16, "TopicLink data_len1")? as usize;
            let rec_type = stream[pos + 20];

            let data2_start = pos + data_len1.max(21);
            let data2_end = (data2_start + data_len2).min(pos + link_size);
            let data2 = if data2_start <= data2_end {
                &stream[data2_start..data2_end]
            } else {
                &[]
            };

            match rec_type {
                TOPIC_RECORD_HEADER => {
                    let offset = pos as u32;
                    let title = titles
                        .get(&offset)
                        .cloned()
                        .or_else(|| {
                            let first = extract_null_strings(data2).into_iter().next();
                            first
                        })
                        .unwrap_or_else(|| format!("Topic {offset}"));
                    topics.push(WinHelpTopic {
                        offset,
                        title,
                        paragraphs: Vec::new(),
                    });
                }
                TOPIC_RECORD_TEXT | TOPIC_RECORD_TABLE => {
                    let paras = extract_null_strings(data2);
                    if topics.is_empty() {
                        topics.push(WinHelpTopic {
                            offset: pos as u32,
                            title: titles
                                .get(&(pos as u32))
                                .cloned()
                                .unwrap_or_else(|| "Topic 0".into()),
                            paragraphs: Vec::new(),
                        });
                    }
                    if let Some(cur) = topics.last_mut() {
                        cur.paragraphs.extend(paras);
                    }
                }
                _ => {}
            }

            pos += link_size;
        }

        Ok(topics)
    }
}

fn extract_null_strings(data: &[u8]) -> Vec<String> {
    data.split(|&b| b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| String::from_utf8_lossy(s).into_owned())
        .collect()
}

fn read_internal_file_at(data: &[u8], offset: usize) -> Result<&[u8], HelpError> {
    if offset + 9 > data.len() {
        return Err(HelpError::UnexpectedEof("WinHelp internal file header"));
    }
    let used_space = read_u32_le(data, offset + 4, "internal file used_space")? as usize;
    let payload_start = offset + 9;
    let payload_end = payload_start
        .checked_add(used_space)
        .ok_or_else(|| HelpError::InvalidFormat("internal file length overflow".into()))?;
    if payload_end > data.len() {
        return Err(HelpError::UnexpectedEof("WinHelp internal file payload"));
    }
    Ok(&data[payload_start..payload_end])
}

fn parse_str_u32_btree(data: &[u8]) -> Result<(BTreeHeader, Vec<(String, u32)>), HelpError> {
    let hdr = BTreeHeader::parse(data)?;
    let pages_base = 38usize;
    let page_size = hdr.page_size as usize;
    let leaf_start = find_leftmost_leaf(data, &hdr, pages_base, page_size)?;

    let mut results = Vec::with_capacity(hdr.total_entries as usize);
    let mut cur_page = leaf_start;
    let mut visited = 0u16;
    while cur_page >= 0 && visited <= hdr.total_pages {
        visited += 1;
        let page = get_btree_page(data, pages_base, page_size, cur_page as u16)?;
        let n_entries = read_u16_le(page, 2, "leaf n_entries")?;
        let next_page = read_i16_le(page, 6, "leaf next_page")?;
        let mut pos = 8usize;
        for _ in 0..n_entries {
            let key = read_cstr(page, &mut pos, "dir B+tree key")?;
            let val = read_u32_le(page, pos, "dir B+tree offset")?;
            pos += 4;
            results.push((key, val));
        }
        cur_page = next_page;
    }

    Ok((hdr, results))
}

fn parse_u32_str_btree(data: &[u8]) -> Result<(BTreeHeader, Vec<(u32, String)>), HelpError> {
    let hdr = BTreeHeader::parse(data)?;
    let pages_base = 38usize;
    let page_size = hdr.page_size as usize;
    let leaf_start = find_leftmost_leaf(data, &hdr, pages_base, page_size)?;

    let mut results = Vec::with_capacity(hdr.total_entries as usize);
    let mut cur_page = leaf_start;
    let mut visited = 0u16;
    while cur_page >= 0 && visited <= hdr.total_pages {
        visited += 1;
        let page = get_btree_page(data, pages_base, page_size, cur_page as u16)?;
        let n_entries = read_u16_le(page, 2, "leaf n_entries")?;
        let next_page = read_i16_le(page, 6, "leaf next_page")?;
        let mut pos = 8usize;
        for _ in 0..n_entries {
            let key = read_u32_le(page, pos, "TTLBTREE topic offset")?;
            pos += 4;
            let title = read_cstr(page, &mut pos, "TTLBTREE topic title")?;
            results.push((key, title));
        }
        cur_page = next_page;
    }

    Ok((hdr, results))
}

fn find_leftmost_leaf(
    data: &[u8],
    hdr: &BTreeHeader,
    pages_base: usize,
    page_size: usize,
) -> Result<i16, HelpError> {
    if hdr.total_pages == 0 {
        return Ok(-1);
    }
    let mut page_num = hdr.root_page as i16;
    let mut level = hdr.n_levels;
    while level > 1 {
        let page = get_btree_page(data, pages_base, page_size, page_num as u16)?;
        // Index page header: unused (u16), n_entries (u16), previous_page (i16 = leftmost child).
        let left_child = read_i16_le(page, 4, "index page leftmost child")?;
        page_num = left_child;
        level -= 1;
    }
    Ok(page_num)
}

fn get_btree_page(
    data: &[u8],
    pages_base: usize,
    page_size: usize,
    page_idx: u16,
) -> Result<&[u8], HelpError> {
    let start = pages_base
        .checked_add((page_idx as usize) * page_size)
        .ok_or_else(|| HelpError::InvalidFormat("B+tree page offset overflow".into()))?;
    let end = start
        .checked_add(page_size)
        .ok_or_else(|| HelpError::InvalidFormat("B+tree page end overflow".into()))?;
    data.get(start..end)
        .ok_or(HelpError::UnexpectedEof("WinHelp B+tree page"))
}

// ============================================================================
// Synthetic WinHelp Builder for Round-Trip Testing
// ============================================================================

#[derive(Debug, Clone)]
struct BuilderTopic {
    context_id: Option<u32>,
    title: String,
    paragraphs: Vec<String>,
}

/// Builder for generating valid WinHelp 3.1/4.0 `.HLP` files.
#[derive(Debug, Clone)]
pub struct WinHelpBuilder {
    title: String,
    copyright: Option<String>,
    lcid: Option<u32>,
    flags: u16,
    btree_page_size: u16,
    topics: Vec<BuilderTopic>,
    extra_files: BTreeMap<String, Vec<u8>>,
}

impl Default for WinHelpBuilder {
    fn default() -> Self {
        Self::new("WinHelp")
    }
}

impl WinHelpBuilder {
    pub fn new(title: impl Into<String>) -> Self {
        Self {
            title: title.into(),
            copyright: None,
            lcid: Some(0x0409),
            flags: SYSTEM_FLAG_ZECK_4K,
            btree_page_size: 1024,
            topics: Vec::new(),
            extra_files: BTreeMap::new(),
        }
    }

    pub fn compression_flags(mut self, flags: u16) -> Self {
        self.flags = flags;
        self
    }

    pub fn btree_page_size(mut self, size: u16) -> Self {
        self.btree_page_size = size.max(64);
        self
    }

    pub fn copyright(mut self, text: impl Into<String>) -> Self {
        self.copyright = Some(text.into());
        self
    }

    pub fn add_topic(
        mut self,
        context_id: Option<u32>,
        title: impl Into<String>,
        paragraphs: Vec<String>,
    ) -> Self {
        self.topics.push(BuilderTopic {
            context_id,
            title: title.into(),
            paragraphs,
        });
        self
    }

    pub fn add_extra_file(mut self, name: impl Into<String>, data: Vec<u8>) -> Self {
        self.extra_files.insert(name.into(), data);
        self
    }

    /// Serialize the WinHelp archive into a valid `.HLP` byte vector.
    pub fn build(self) -> Vec<u8> {
        let mut internal_files: BTreeMap<String, Vec<u8>> = self.extra_files;

        // 1) Build |TOPIC stream, recording each topic's byte offset in the uncompressed stream.
        let mut topic_stream = Vec::new();
        let mut ttl_entries: Vec<(u32, String)> = Vec::new();
        let mut ctx_entries: Vec<(u32, u32)> = Vec::new();

        for topic in &self.topics {
            let topic_off = topic_stream.len() as u32;
            ttl_entries.push((topic_off, topic.title.clone()));
            if let Some(cid) = topic.context_id {
                ctx_entries.push((cid, topic_off));
            }
            // TopicHeader link record (type 0x02)
            let mut hdr_data2 = topic.title.as_bytes().to_vec();
            hdr_data2.push(0);
            append_topic_link(&mut topic_stream, TOPIC_RECORD_HEADER, &hdr_data2);

            // TextParagraph link records (type 0x20)
            for para in &topic.paragraphs {
                let mut pbytes = para.as_bytes().to_vec();
                pbytes.push(0);
                append_topic_link(&mut topic_stream, TOPIC_RECORD_TEXT, &pbytes);
            }
        }

        let block_size = if (self.flags & SYSTEM_FLAG_ZECK_2K) != 0 {
            2048usize
        } else {
            4096usize
        };
        let compressed = (self.flags & (SYSTEM_FLAG_ZECK_4K | SYSTEM_FLAG_ZECK_2K)) != 0;
        let payload_cap = block_size - 12;

        let mut topic_file = Vec::new();
        if topic_stream.is_empty() {
            let mut blk = vec![0u8; block_size];
            blk[0..4].copy_from_slice(&(-1i32).to_le_bytes());
            blk[4..8].copy_from_slice(&(-1i32).to_le_bytes());
            blk[8..12].copy_from_slice(&(-1i32).to_le_bytes());
            topic_file.extend_from_slice(&blk);
        } else {
            // Chunk uncompressed data into topic blocks; if Zeck-compressed, keep each block
            // within payload_cap after compression.
            let chunk_in = if compressed {
                payload_cap / 2
            } else {
                payload_cap
            };
            for chunk in topic_stream.chunks(chunk_in.max(1)) {
                let mut blk = vec![0u8; block_size];
                blk[0..4].copy_from_slice(&(-1i32).to_le_bytes());
                blk[4..8].copy_from_slice(&0i32.to_le_bytes());
                blk[8..12].copy_from_slice(&0i32.to_le_bytes());
                let body = if compressed {
                    zeck_compress(chunk)
                } else {
                    chunk.to_vec()
                };
                let copy_len = body.len().min(payload_cap);
                blk[12..12 + copy_len].copy_from_slice(&body[..copy_len]);
                // For compressed blocks, only include the exact compressed bytes if smaller than block_size
                // when it's the final block, or pad to full block_size for clean block alignment.
                if compressed && copy_len < payload_cap {
                    // Truncate trailing zeros for the last block? Keep exact block_size only if
                    // we don't emit trailing zero literals into Zeck; so slice to 12 + copy_len
                    // for the final block and align intermediate blocks cleanly.
                    topic_file.extend_from_slice(&blk[..12 + copy_len]);
                } else {
                    topic_file.extend_from_slice(&blk);
                }
            }
        }
        internal_files.insert("|TOPIC".to_string(), topic_file);

        // 2) Build |SYSTEM
        let mut sys = Vec::new();
        sys.extend_from_slice(&SYSTEM_MAGIC.to_le_bytes());
        sys.extend_from_slice(&21u16.to_le_bytes()); // WinHelp 3.1
        sys.extend_from_slice(&1u16.to_le_bytes());
        sys.extend_from_slice(&0u32.to_le_bytes());
        sys.extend_from_slice(&self.flags.to_le_bytes());
        append_sys_cstr(&mut sys, 1, &self.title);
        if let Some(ref cp) = self.copyright {
            append_sys_cstr(&mut sys, 2, cp);
        }
        if let Some(lcid) = self.lcid {
            sys.extend_from_slice(&9u16.to_le_bytes());
            sys.extend_from_slice(&4u16.to_le_bytes());
            sys.extend_from_slice(&lcid.to_le_bytes());
        }
        internal_files.insert("|SYSTEM".to_string(), sys);

        // 3) Build |CTXOMAP
        let mut ctx = Vec::new();
        ctx.extend_from_slice(&(ctx_entries.len() as u16).to_le_bytes());
        for (cid, off) in ctx_entries {
            ctx.extend_from_slice(&cid.to_le_bytes());
            ctx.extend_from_slice(&off.to_le_bytes());
        }
        internal_files.insert("|CTXOMAP".to_string(), ctx);

        // 4) Build |TTLBTREE
        let ttl_btree = build_u32_str_btree(&ttl_entries, self.btree_page_size);
        internal_files.insert("|TTLBTREE".to_string(), ttl_btree);

        // 5) Lay out file: 16-byte WinHelp header, then all internal files, then directory B+tree.
        let mut out = vec![0u8; 16];
        let mut dir_entries: Vec<(String, u32)> = Vec::new();
        for (name, payload) in &internal_files {
            let offset = out.len() as u32;
            dir_entries.push((name.clone(), offset));
            let used = payload.len() as u32;
            let reserved = used + 9;
            out.extend_from_slice(&reserved.to_le_bytes());
            out.extend_from_slice(&used.to_le_bytes());
            out.push(4u8);
            out.extend_from_slice(payload);
        }

        let directory_start = out.len() as u32;
        let dir_btree = build_str_u32_btree(&dir_entries, self.btree_page_size);
        let dir_used = dir_btree.len() as u32;
        let dir_reserved = dir_used + 9;
        out.extend_from_slice(&dir_reserved.to_le_bytes());
        out.extend_from_slice(&dir_used.to_le_bytes());
        out.push(4u8);
        out.extend_from_slice(&dir_btree);

        let entire_size = out.len() as u32;
        out[0..4].copy_from_slice(&WINHELP_MAGIC.to_le_bytes());
        out[4..8].copy_from_slice(&directory_start.to_le_bytes());
        out[8..12].copy_from_slice(&(-1i32).to_le_bytes());
        out[12..16].copy_from_slice(&entire_size.to_le_bytes());

        out
    }
}

fn append_topic_link(stream: &mut Vec<u8>, rec_type: u8, data2: &[u8]) {
    let data_len1 = 21u32;
    let data_len2 = data2.len() as u32;
    let block_size = data_len1 + data_len2;
    stream.extend_from_slice(&block_size.to_le_bytes());
    stream.extend_from_slice(&data_len2.to_le_bytes());
    stream.extend_from_slice(&(-1i32).to_le_bytes());
    stream.extend_from_slice(&(-1i32).to_le_bytes());
    stream.extend_from_slice(&data_len1.to_le_bytes());
    stream.push(rec_type);
    stream.extend_from_slice(data2);
}

fn append_sys_cstr(buf: &mut Vec<u8>, rec_type: u16, text: &str) {
    buf.extend_from_slice(&rec_type.to_le_bytes());
    buf.extend_from_slice(&((text.len() + 1) as u16).to_le_bytes());
    buf.extend_from_slice(text.as_bytes());
    buf.push(0);
}

fn build_str_u32_btree(entries: &[(String, u32)], page_size: u16) -> Vec<u8> {
    let ps = page_size as usize;
    let mut sorted = entries.to_vec();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));

    let mut leaves: Vec<(String, Vec<u8>, u16)> = Vec::new();
    let mut cur = Vec::new();
    let mut cur_count = 0u16;
    let mut first_key: Option<String> = None;

    for (k, v) in &sorted {
        let rec_len = k.len() + 1 + 4;
        if cur_count > 0 && 8 + cur.len() + rec_len > ps {
            leaves.push((
                first_key.take().unwrap_or_default(),
                std::mem::take(&mut cur),
                cur_count,
            ));
            cur_count = 0;
        }
        if first_key.is_none() {
            first_key = Some(k.clone());
        }
        cur.extend_from_slice(k.as_bytes());
        cur.push(0);
        cur.extend_from_slice(&v.to_le_bytes());
        cur_count += 1;
    }
    if cur_count > 0 || leaves.is_empty() {
        leaves.push((first_key.unwrap_or_default(), cur, cur_count));
    }

    let leaf_count = leaves.len();
    let mut pages: Vec<Vec<u8>> = Vec::new();
    for (idx, (_, payload, count)) in leaves.iter().enumerate() {
        let mut page = vec![0u8; ps];
        let unused = (ps - 8 - payload.len()) as u16;
        page[0..2].copy_from_slice(&unused.to_le_bytes());
        page[2..4].copy_from_slice(&count.to_le_bytes());
        let prev = if idx == 0 { -1i16 } else { (idx - 1) as i16 };
        let next = if idx + 1 == leaf_count {
            -1i16
        } else {
            (idx + 1) as i16
        };
        page[4..6].copy_from_slice(&prev.to_le_bytes());
        page[6..8].copy_from_slice(&next.to_le_bytes());
        page[8..8 + payload.len()].copy_from_slice(payload);
        pages.push(page);
    }

    let (root_page, n_levels) = if leaf_count > 1 {
        let mut idx_page = vec![0u8; ps];
        let mut idx_body = Vec::new();
        for (i, (key, _, _)) in leaves.iter().enumerate().skip(1) {
            idx_body.extend_from_slice(key.as_bytes());
            idx_body.push(0);
            idx_body.extend_from_slice(&(i as u16).to_le_bytes());
        }
        let unused = (ps.saturating_sub(6 + idx_body.len())) as u16;
        idx_page[0..2].copy_from_slice(&unused.to_le_bytes());
        idx_page[2..4].copy_from_slice(&((leaf_count - 1) as u16).to_le_bytes());
        idx_page[4..6].copy_from_slice(&0i16.to_le_bytes()); // leftmost child = page 0
        let copy_len = idx_body.len().min(ps - 6);
        idx_page[6..6 + copy_len].copy_from_slice(&idx_body[..copy_len]);
        let root = pages.len() as u16;
        pages.push(idx_page);
        (root, 2u16)
    } else {
        (0u16, 1u16)
    };

    encode_btree_bytes(
        "z4",
        page_size,
        root_page,
        n_levels,
        sorted.len() as u32,
        &pages,
    )
}

fn build_u32_str_btree(entries: &[(u32, String)], page_size: u16) -> Vec<u8> {
    let ps = page_size as usize;
    let mut sorted = entries.to_vec();
    sorted.sort_by_key(|(k, _)| *k);

    let mut leaves: Vec<(u32, Vec<u8>, u16)> = Vec::new();
    let mut cur = Vec::new();
    let mut cur_count = 0u16;
    let mut first_key: Option<u32> = None;

    for (k, v) in &sorted {
        let rec_len = 4 + v.len() + 1;
        if cur_count > 0 && 8 + cur.len() + rec_len > ps {
            leaves.push((
                first_key.take().unwrap_or(0),
                std::mem::take(&mut cur),
                cur_count,
            ));
            cur_count = 0;
        }
        if first_key.is_none() {
            first_key = Some(*k);
        }
        cur.extend_from_slice(&k.to_le_bytes());
        cur.extend_from_slice(v.as_bytes());
        cur.push(0);
        cur_count += 1;
    }
    if cur_count > 0 || leaves.is_empty() {
        leaves.push((first_key.unwrap_or(0), cur, cur_count));
    }

    let leaf_count = leaves.len();
    let mut pages: Vec<Vec<u8>> = Vec::new();
    for (idx, (_, payload, count)) in leaves.iter().enumerate() {
        let mut page = vec![0u8; ps];
        let unused = (ps - 8 - payload.len()) as u16;
        page[0..2].copy_from_slice(&unused.to_le_bytes());
        page[2..4].copy_from_slice(&count.to_le_bytes());
        let prev = if idx == 0 { -1i16 } else { (idx - 1) as i16 };
        let next = if idx + 1 == leaf_count {
            -1i16
        } else {
            (idx + 1) as i16
        };
        page[4..6].copy_from_slice(&prev.to_le_bytes());
        page[6..8].copy_from_slice(&next.to_le_bytes());
        page[8..8 + payload.len()].copy_from_slice(payload);
        pages.push(page);
    }

    let (root_page, n_levels) = if leaf_count > 1 {
        let mut idx_page = vec![0u8; ps];
        let mut idx_body = Vec::new();
        for (i, (key, _, _)) in leaves.iter().enumerate().skip(1) {
            idx_body.extend_from_slice(&key.to_le_bytes());
            idx_body.extend_from_slice(&(i as u16).to_le_bytes());
        }
        let unused = (ps.saturating_sub(6 + idx_body.len())) as u16;
        idx_page[0..2].copy_from_slice(&unused.to_le_bytes());
        idx_page[2..4].copy_from_slice(&((leaf_count - 1) as u16).to_le_bytes());
        idx_page[4..6].copy_from_slice(&0i16.to_le_bytes());
        let copy_len = idx_body.len().min(ps - 6);
        idx_page[6..6 + copy_len].copy_from_slice(&idx_body[..copy_len]);
        let root = pages.len() as u16;
        pages.push(idx_page);
        (root, 2u16)
    } else {
        (0u16, 1u16)
    };

    encode_btree_bytes(
        "Lz",
        page_size,
        root_page,
        n_levels,
        sorted.len() as u32,
        &pages,
    )
}

fn encode_btree_bytes(
    structure: &str,
    page_size: u16,
    root_page: u16,
    n_levels: u16,
    total_entries: u32,
    pages: &[Vec<u8>],
) -> Vec<u8> {
    let mut out = Vec::with_capacity(38 + pages.len() * (page_size as usize));
    out.extend_from_slice(&BTREE_MAGIC.to_le_bytes());
    out.extend_from_slice(&0x0002u16.to_le_bytes());
    out.extend_from_slice(&page_size.to_le_bytes());
    let mut struct_buf = [0u8; 16];
    let sbytes = structure.as_bytes();
    let slen = sbytes.len().min(16);
    struct_buf[..slen].copy_from_slice(&sbytes[..slen]);
    out.extend_from_slice(&struct_buf);
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&root_page.to_le_bytes());
    out.extend_from_slice(&(-1i16).to_le_bytes());
    out.extend_from_slice(&(pages.len() as u16).to_le_bytes());
    out.extend_from_slice(&n_levels.to_le_bytes());
    out.extend_from_slice(&total_entries.to_le_bytes());
    for p in pages {
        out.extend_from_slice(p);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zeck_lz77_round_trip_including_overlapping_rle() {
        let input = b"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA Windows 3.1 WinHelp Zeck LZ77 compression test! Windows 3.1 WinHelp Zeck LZ77 compression test!";
        let compressed = zeck_compress(input);
        assert!(compressed.len() < input.len());
        let decompressed = zeck_decompress(&compressed).unwrap();
        assert_eq!(decompressed, input);
    }

    #[test]
    fn winhelp_compressed_round_trip_system_ctxomap_ttlbtree_topics() {
        let hlp = WinHelpBuilder::new("Minesweeper Help")
            .copyright("Copyright Microsoft Corp.")
            .compression_flags(SYSTEM_FLAG_ZECK_4K)
            .add_topic(
                Some(100),
                "Minesweeper Overview",
                vec![
                    "Locate all mines without detonating any of them.".into(),
                    "Right-click a square to place a flag.".into(),
                ],
            )
            .add_topic(
                Some(200),
                "Skill Levels",
                vec![
                    "Beginner: 9x9 with 10 mines.".into(),
                    "Intermediate: 16x16 with 40 mines.".into(),
                    "Expert: 16x30 with 99 mines.".into(),
                ],
            )
            .build();

        let archive = WinHelpArchive::parse(hlp).unwrap();
        assert_eq!(archive.header.magic, WINHELP_MAGIC);

        let sys = archive.system_info().unwrap();
        assert_eq!(sys.title.as_deref(), Some("Minesweeper Help"));
        assert_eq!(sys.copyright.as_deref(), Some("Copyright Microsoft Corp."));
        assert!(sys.is_zeck_compressed());

        let ctx = archive.context_map().unwrap();
        assert_eq!(ctx.len(), 2);
        assert!(ctx.contains_key(&100));
        assert!(ctx.contains_key(&200));

        let titles = archive.topic_titles().unwrap();
        assert_eq!(titles.len(), 2);

        let topics = archive.extract_topics().unwrap();
        assert_eq!(topics.len(), 2);
        assert_eq!(topics[0].title, "Minesweeper Overview");
        assert_eq!(topics[0].paragraphs.len(), 2);
        assert_eq!(topics[1].title, "Skill Levels");
        assert_eq!(topics[1].paragraphs.len(), 3);
        assert_eq!(ctx[&200], topics[1].offset);
    }

    #[test]
    fn winhelp_uncompressed_and_multilevel_btree() {
        let mut builder = WinHelpBuilder::new("Solitaire Help")
            .compression_flags(SYSTEM_FLAG_UNCOMPRESSED)
            .btree_page_size(64);
        for i in 0..8u32 {
            builder = builder.add_topic(
                Some(1000 + i),
                format!("Topic Number {i}"),
                vec![format!("Body paragraph for topic {i}.")],
            );
            builder = builder.add_extra_file(format!("|EXTRA_{i}"), vec![i as u8; 4]);
        }
        let hlp = builder.build();
        let archive = WinHelpArchive::parse(hlp).unwrap();
        assert!(archive.dir_btree.n_levels >= 2);
        assert!(archive.dir_btree.total_pages >= 3);

        let topics = archive.extract_topics().unwrap();
        assert_eq!(topics.len(), 8);
        assert_eq!(topics[5].title, "Topic Number 5");
        assert_eq!(topics[5].paragraphs[0], "Body paragraph for topic 5.");
        assert_eq!(archive.read_internal_file("|EXTRA_3").unwrap(), vec![3; 4]);
    }

    #[test]
    fn reject_invalid_winhelp_signature() {
        let bad = vec![0x11u8; 32];
        assert!(matches!(
            WinHelpArchive::parse(bad),
            Err(HelpError::InvalidSignature("WinHelp header"))
        ));
    }
}
