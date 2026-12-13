//! `t2embed.dll` (`TTLoadEmbeddedFont`, `TTDeleteEmbeddedFont`, `TTEmbedFont`,
//! `TTIsEmbeddingEnabled`, EOT/TrueType font subset embedding) and
//! `fontsub.dll` (`CreateFontPackage`, `MergeFontPackage`, TrueType/OpenType
//! glyph subsetting).

use std::collections::{BTreeMap, BTreeSet};

// t2embed.dll status codes.
pub const E_NONE: u32 = 0x0000_0000;
pub const E_API_NOTIMPL: u32 = 0x0001_0000;
pub const E_CHARCODECOUNTINVALID: u32 = 0x0002_0000;
pub const E_CHARCODESETINVALID: u32 = 0x0003_0000;
pub const E_DEVICETRUETYPEFONT: u32 = 0x0004_0000;
pub const E_HDCINVALID: u32 = 0x0006_0000;
pub const E_NOFREEMEMORY: u32 = 0x0007_0000;
pub const E_FONTREFERENCEINVALID: u32 = 0x0008_0000;
pub const E_NOTATRUETYPEFONT: u32 = 0x000A_0000;
pub const E_ERRORACCESSINGFONTDATA: u32 = 0x000C_0000;
pub const E_ERRORACCESSINGFACENAME: u32 = 0x000D_0000;
pub const E_ERRORUNICODECONVERSION: u32 = 0x0011_0000;
pub const E_ERRORCONVERTINGCHARS: u32 = 0x0012_0000;
pub const E_EXCEPTION: u32 = 0x0013_0000;
pub const E_RESERVEDPARAMNOTZERO: u32 = 0x0014_0000;
pub const E_CHARSETINVALID: u32 = 0x0015_0000;
pub const E_FONTNAMEALREADYEXISTS: u32 = 0x0102_0000;
pub const E_PERMISSIONSINVALID: u32 = 0x0117_0000;

// t2embed.dll embedding flags.
pub const TTEMBED_SUBSET: u32 = 0x0000_0001;
pub const TTEMBED_TTCOMPRESSED: u32 = 0x0000_0004;
pub const TTEMBED_FAILIFVARIATIONSIMULATED: u32 = 0x0000_0010;
pub const TTEMBED_WEBOBJECT: u32 = 0x0000_0080;
pub const TTEMBED_XORENCRYPTDATA: u32 = 0x1000_0000;

// t2embed.dll privilege status values.
pub const EMBED_PREVIEWPRINT: u32 = 1;
pub const EMBED_EDITABLE: u32 = 2;
pub const EMBED_INSTALLABLE: u32 = 3;
pub const EMBED_NOEMBEDDING: u32 = 4;

// t2embed.dll load flags.
pub const TTLOAD_PRIVATE: u32 = 0x0000_0001;
pub const TTLOAD_FONT_SUBSETTED: u32 = 0x0000_0001;
pub const TTLOAD_FONT_IN_SYSSTARTUP: u32 = 0x0000_0002;

// EOT constants (Embedded OpenType Format).
pub const EOT_MAGIC: u16 = 0x504C; // "LP"
pub const EOT_VERSION_20001: u32 = 0x0002_0001;
pub const EOT_XOR_KEY: u8 = 0x50;

// fontsub.dll flags and error codes.
pub const NO_ERROR_FONTSUB: u32 = 0;
pub const ERR_MEM: u32 = 1005;
pub const ERR_INVALID_ARG: u32 = 1006;
pub const ERR_BAD_SFNT: u32 = 1009;
pub const ERR_FORMAT_NOT_SUPPORTED: u32 = 1013;

pub const TTFCFP_SUBSET: u16 = 0;
pub const TTFCFP_SUBSET1: u16 = 1;
pub const TTFCFP_DELTA: u16 = 2;
pub const TTFCFP_UNICODE_PLATFORMID: u16 = 0;
pub const TTFCFP_MS_PLATFORMID: u16 = 3;
pub const TTFCFP_DONT_CARE: u16 = 0xFFFF;
pub const TTFCFP_SUBSET_KEEP_LIST: u16 = 0;
pub const TTFCFP_SUBSET_EXCLUDE_LIST: u16 = 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EotHeader {
    pub eot_size: u32,
    pub font_data_size: u32,
    pub version: u32,
    pub flags: u32,
    pub family_name: String,
    pub style_name: String,
    pub version_name: String,
    pub full_name: String,
    pub subset_codepoints: Vec<u16>,
}

fn encode_utf16_le_with_len(s: &str, out: &mut Vec<u8>) {
    let units: Vec<u16> = s.encode_utf16().collect();
    let byte_len = (units.len() * 2) as u16;
    out.extend_from_slice(&byte_len.to_le_bytes());
    for u in units {
        out.extend_from_slice(&u.to_le_bytes());
    }
    // Padding NUL
    out.extend_from_slice(&0u16.to_le_bytes());
}

fn decode_utf16_le_with_len(data: &[u8], cursor: &mut usize) -> Option<String> {
    if *cursor + 2 > data.len() {
        return None;
    }
    let byte_len = u16::from_le_bytes([data[*cursor], data[*cursor + 1]]) as usize;
    *cursor += 2;
    if byte_len % 2 != 0 || *cursor + byte_len + 2 > data.len() {
        return None;
    }
    let mut units = Vec::with_capacity(byte_len / 2);
    for i in (0..byte_len).step_by(2) {
        units.push(u16::from_le_bytes([data[*cursor + i], data[*cursor + i + 1]]));
    }
    *cursor += byte_len + 2; // skip NUL padding
    String::from_utf16(&units).ok()
}

pub fn build_eot_package(
    family_name: &str,
    style_name: &str,
    font_data: &[u8],
    flags: u32,
) -> Vec<u8> {
    let mut body = Vec::new();
    // Fixed 82-byte EOT prefix before variable name strings.
    body.extend_from_slice(&0u32.to_le_bytes()); // EOTSize placeholder
    body.extend_from_slice(&(font_data.len() as u32).to_le_bytes());
    body.extend_from_slice(&EOT_VERSION_20001.to_le_bytes());
    body.extend_from_slice(&flags.to_le_bytes());
    body.extend_from_slice(&[0u8; 10]); // FontPANOSE
    body.push(1); // Charset (DEFAULT_CHARSET)
    body.push(0); // Italic
    body.extend_from_slice(&400u32.to_le_bytes()); // Weight
    body.extend_from_slice(&0u16.to_le_bytes()); // fsType (installable)
    body.extend_from_slice(&EOT_MAGIC.to_le_bytes());
    body.extend_from_slice(&[0u8; 24]); // UnicodeRange1..4 + CodePageRange1..2
    body.extend_from_slice(&0u32.to_le_bytes()); // CheckSumAdjustment
    body.extend_from_slice(&[0u8; 16]); // Reserved1..4
    body.extend_from_slice(&0u16.to_le_bytes()); // Padding1

    encode_utf16_le_with_len(family_name, &mut body);
    encode_utf16_le_with_len(style_name, &mut body);
    encode_utf16_le_with_len("Version 1.0", &mut body);
    let full = if style_name.is_empty() {
        family_name.to_string()
    } else {
        format!("{family_name} {style_name}")
    };
    encode_utf16_le_with_len(&full, &mut body);
    // RootString (empty)
    encode_utf16_le_with_len("", &mut body);

    if (flags & TTEMBED_XORENCRYPTDATA) != 0 {
        for &b in font_data {
            body.push(b ^ EOT_XOR_KEY);
        }
    } else {
        body.extend_from_slice(font_data);
    }

    let total_size = body.len() as u32;
    body[0..4].copy_from_slice(&total_size.to_le_bytes());
    body
}

pub fn parse_eot_package(data: &[u8]) -> Result<(EotHeader, Vec<u8>), u32> {
    if data.len() < 82 {
        return Err(E_NOTATRUETYPEFONT);
    }
    let eot_size = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
    let font_data_size = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
    let version = u32::from_le_bytes([data[8], data[9], data[10], data[11]]);
    let flags = u32::from_le_bytes([data[12], data[13], data[14], data[15]]);
    let magic = u16::from_le_bytes([data[34], data[35]]);
    if magic != EOT_MAGIC {
        return Err(E_NOTATRUETYPEFONT);
    }
    let mut cursor = 82usize;
    let family_name = decode_utf16_le_with_len(data, &mut cursor).ok_or(E_ERRORACCESSINGFACENAME)?;
    let style_name = decode_utf16_le_with_len(data, &mut cursor).ok_or(E_ERRORACCESSINGFACENAME)?;
    let version_name =
        decode_utf16_le_with_len(data, &mut cursor).ok_or(E_ERRORACCESSINGFACENAME)?;
    let full_name = decode_utf16_le_with_len(data, &mut cursor).ok_or(E_ERRORACCESSINGFACENAME)?;
    let _root_string =
        decode_utf16_le_with_len(data, &mut cursor).ok_or(E_ERRORACCESSINGFACENAME)?;

    let payload_end = cursor + font_data_size as usize;
    if payload_end > data.len() {
        return Err(E_ERRORACCESSINGFONTDATA);
    }
    let mut font_bytes = data[cursor..payload_end].to_vec();
    if (flags & TTEMBED_XORENCRYPTDATA) != 0 {
        for b in &mut font_bytes {
            *b ^= EOT_XOR_KEY;
        }
    }
    Ok((
        EotHeader {
            eot_size,
            font_data_size,
            version,
            flags,
            family_name,
            style_name,
            version_name,
            full_name,
            subset_codepoints: Vec::new(),
        },
        font_bytes,
    ))
}

#[derive(Debug, Clone)]
pub struct LoadedEmbeddedFont {
    pub handle: u64,
    pub family_name: String,
    pub style_name: String,
    pub flags: u32,
    pub priv_status: u32,
    pub status: u32,
    pub font_data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct T2EmbedState {
    pub embedding_enabled: bool,
    pub disabled_facenames: BTreeSet<String>,
    pub font_privileges: BTreeMap<String, u32>,
    loaded_fonts: BTreeMap<u64, LoadedEmbeddedFont>,
    next_handle: u64,
}

impl Default for T2EmbedState {
    fn default() -> Self {
        Self::new()
    }
}

impl T2EmbedState {
    pub fn new() -> Self {
        let mut font_privileges = BTreeMap::new();
        font_privileges.insert("Segoe UI".to_string(), EMBED_EDITABLE);
        font_privileges.insert("Arial".to_string(), EMBED_EDITABLE);
        font_privileges.insert("Times New Roman".to_string(), EMBED_EDITABLE);
        font_privileges.insert("Consolas".to_string(), EMBED_INSTALLABLE);
        Self {
            embedding_enabled: true,
            disabled_facenames: BTreeSet::new(),
            font_privileges,
            loaded_fonts: BTreeMap::new(),
            next_handle: 1,
        }
    }

    pub fn tt_is_embedding_enabled(&self) -> Result<bool, u32> {
        Ok(self.embedding_enabled)
    }

    pub fn tt_is_embedding_enabled_for_facename(&self, facename: &str) -> Result<bool, u32> {
        if facename.is_empty() {
            return Err(E_ERRORACCESSINGFACENAME);
        }
        Ok(self.embedding_enabled && !self.disabled_facenames.contains(facename))
    }

    pub fn tt_enable_embedding_for_facename(&mut self, facename: &str, enable: bool) -> u32 {
        if facename.is_empty() {
            return E_ERRORACCESSINGFACENAME;
        }
        if enable {
            self.disabled_facenames.remove(facename);
        } else {
            self.disabled_facenames.insert(facename.to_string());
        }
        E_NONE
    }

    pub fn tt_get_embedding_type(&self, facename: &str) -> Result<u32, u32> {
        if facename.is_empty() {
            return Err(E_ERRORACCESSINGFACENAME);
        }
        Ok(*self
            .font_privileges
            .get(facename)
            .unwrap_or(&EMBED_INSTALLABLE))
    }

    /// `TTEmbedFont`: optionally subsets TrueType data and wraps it in an EOT package.
    pub fn tt_embed_font(
        &self,
        family_name: &str,
        style_name: &str,
        sfnt_data: &[u8],
        flags: u32,
        keep_codepoints: Option<&[u16]>,
    ) -> Result<(Vec<u8>, u32), u32> {
        if !self.embedding_enabled || self.disabled_facenames.contains(family_name) {
            return Err(E_PERMISSIONSINVALID);
        }
        let priv_status = self.tt_get_embedding_type(family_name)?;
        if priv_status == EMBED_NOEMBEDDING {
            return Err(E_PERMISSIONSINVALID);
        }
        if sfnt_data.len() < 12 {
            return Err(E_NOTATRUETYPEFONT);
        }

        let payload = if (flags & TTEMBED_SUBSET) != 0 {
            if let Some(cps) = keep_codepoints {
                let mut fontsub = FontSubState::new();
                fontsub
                    .create_font_package(sfnt_data, TTFCFP_SUBSET, TTFCFP_SUBSET_KEEP_LIST, cps)
                    .map_err(|_| E_ERRORACCESSINGFONTDATA)?
            } else {
                sfnt_data.to_vec()
            }
        } else {
            sfnt_data.to_vec()
        };

        let eot = build_eot_package(family_name, style_name, &payload, flags);
        Ok((eot, priv_status))
    }

    /// `TTLoadEmbeddedFont`: parses EOT bytes and registers the embedded font handle.
    pub fn tt_load_embedded_font(
        &mut self,
        eot_bytes: &[u8],
        load_flags: u32,
        rename_family: Option<&str>,
    ) -> Result<(u64, u32, u32), u32> {
        let (header, font_data) = parse_eot_package(eot_bytes)?;
        let final_family = rename_family.unwrap_or(&header.family_name).to_string();
        if self
            .loaded_fonts
            .values()
            .any(|f| f.family_name == final_family && (load_flags & TTLOAD_PRIVATE) == 0)
        {
            return Err(E_FONTNAMEALREADYEXISTS);
        }
        let handle = self.next_handle;
        self.next_handle += 1;
        let priv_status = self
            .tt_get_embedding_type(&header.family_name)
            .unwrap_or(EMBED_PREVIEWPRINT);
        let status = if (header.flags & TTEMBED_SUBSET) != 0 {
            TTLOAD_FONT_SUBSETTED
        } else {
            0
        };
        self.loaded_fonts.insert(
            handle,
            LoadedEmbeddedFont {
                handle,
                family_name: final_family,
                style_name: header.style_name,
                flags: header.flags,
                priv_status,
                status,
                font_data,
            },
        );
        Ok((handle, priv_status, status))
    }

    /// `TTDeleteEmbeddedFont`: unloads an embedded font by handle.
    pub fn tt_delete_embedded_font(&mut self, handle: u64) -> u32 {
        if self.loaded_fonts.remove(&handle).is_some() {
            E_NONE
        } else {
            E_FONTREFERENCEINVALID
        }
    }

    pub fn get_loaded_font(&self, handle: u64) -> Option<&LoadedEmbeddedFont> {
        self.loaded_fonts.get(&handle)
    }

    pub fn loaded_font_count(&self) -> usize {
        self.loaded_fonts.len()
    }
}

// ---------------------------------------------------------------------------
// fontsub.dll: TrueType / OpenType SFNT parsing, CreateFontPackage, MergeFontPackage
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SfntTable {
    pub tag: [u8; 4],
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SfntFont {
    pub sfnt_version: u32,
    pub tables: BTreeMap<[u8; 4], Vec<u8>>,
}

fn sfnt_checksum(data: &[u8]) -> u32 {
    let mut sum = 0u32;
    let mut chunks = data.chunks_exact(4);
    for c in &mut chunks {
        sum = sum.wrapping_add(u32::from_be_bytes([c[0], c[1], c[2], c[3]]));
    }
    let rem = chunks.remainder();
    if !rem.is_empty() {
        let mut last = [0u8; 4];
        last[..rem.len()].copy_from_slice(rem);
        sum = sum.wrapping_add(u32::from_be_bytes(last));
    }
    sum
}

pub fn parse_sfnt(data: &[u8]) -> Result<SfntFont, u32> {
    if data.len() < 12 {
        return Err(ERR_BAD_SFNT);
    }
    let sfnt_version = u32::from_be_bytes([data[0], data[1], data[2], data[3]]);
    // Accept TrueType (0x00010000), OpenType CFF ("OTTO"), or Apple "true".
    if sfnt_version != 0x0001_0000 && sfnt_version != 0x4F54_544F && sfnt_version != 0x7472_7565 {
        return Err(ERR_BAD_SFNT);
    }
    let num_tables = u16::from_be_bytes([data[4], data[5]]) as usize;
    if data.len() < 12 + num_tables * 16 {
        return Err(ERR_BAD_SFNT);
    }
    let mut tables = BTreeMap::new();
    for i in 0..num_tables {
        let rec = 12 + i * 16;
        let tag = [data[rec], data[rec + 1], data[rec + 2], data[rec + 3]];
        let offset =
            u32::from_be_bytes([data[rec + 8], data[rec + 9], data[rec + 10], data[rec + 11]])
                as usize;
        let length =
            u32::from_be_bytes([data[rec + 12], data[rec + 13], data[rec + 14], data[rec + 15]])
                as usize;
        if offset.checked_add(length).map_or(true, |end| end > data.len()) {
            return Err(ERR_BAD_SFNT);
        }
        tables.insert(tag, data[offset..offset + length].to_vec());
    }
    Ok(SfntFont {
        sfnt_version,
        tables,
    })
}

pub fn serialize_sfnt(font: &SfntFont) -> Vec<u8> {
    let num_tables = font.tables.len() as u16;
    let entry_selector = if num_tables > 0 {
        (15 - num_tables.leading_zeros()) as u16
    } else {
        0
    };
    let search_range = if num_tables > 0 {
        (1u16 << entry_selector) * 16
    } else {
        0
    };
    let range_shift = num_tables.saturating_mul(16).saturating_sub(search_range);

    let mut header = Vec::with_capacity(12 + font.tables.len() * 16);
    header.extend_from_slice(&font.sfnt_version.to_be_bytes());
    header.extend_from_slice(&num_tables.to_be_bytes());
    header.extend_from_slice(&search_range.to_be_bytes());
    header.extend_from_slice(&entry_selector.to_be_bytes());
    header.extend_from_slice(&range_shift.to_be_bytes());

    let mut body = Vec::new();
    let base_offset = 12 + font.tables.len() * 16;
    for (tag, data) in &font.tables {
        let offset = (base_offset + body.len()) as u32;
        let length = data.len() as u32;
        let checksum = sfnt_checksum(data);
        header.extend_from_slice(tag);
        header.extend_from_slice(&checksum.to_be_bytes());
        header.extend_from_slice(&offset.to_be_bytes());
        header.extend_from_slice(&length.to_be_bytes());
        body.extend_from_slice(data);
        while body.len() % 4 != 0 {
            body.push(0);
        }
    }
    header.extend_from_slice(&body);
    header
}

/// Builds a valid minimal TrueType SFNT container with glyph records mapped to codepoints.
pub fn build_minimal_sfnt(codepoints: &[u16]) -> Vec<u8> {
    let mut tables = BTreeMap::new();
    // Minimal 'head' (54 bytes)
    let mut head = vec![0u8; 54];
    head[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    head[12..16].copy_from_slice(&0x5F0F_3CF5u32.to_be_bytes()); // magicNumber
    head[18..20].copy_from_slice(&2048u16.to_be_bytes()); // unitsPerEm
    tables.insert(*b"head", head);

    // Minimal 'maxp' (6 bytes)
    let mut maxp = Vec::with_capacity(6);
    maxp.extend_from_slice(&0x0001_0000u32.to_be_bytes());
    maxp.extend_from_slice(&((codepoints.len() + 1) as u16).to_be_bytes());
    tables.insert(*b"maxp", maxp);

    // Custom 'cmap' storing sorted BMP codepoints (count: u16 + codepoints: [u16])
    let mut sorted: Vec<u16> = codepoints.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    let mut cmap = Vec::with_capacity(2 + sorted.len() * 2);
    cmap.extend_from_slice(&(sorted.len() as u16).to_be_bytes());
    for cp in &sorted {
        cmap.extend_from_slice(&cp.to_be_bytes());
    }
    tables.insert(*b"cmap", cmap);

    // Minimal 'glyf' (8 bytes per glyph)
    let mut glyf = Vec::with_capacity((sorted.len() + 1) * 8);
    glyf.extend_from_slice(&[0u8; 8]); // .notdef
    for cp in &sorted {
        glyf.extend_from_slice(&cp.to_be_bytes());
        glyf.extend_from_slice(&[0x00, 0x01, 0x00, 0x02, 0x00, 0x03]);
    }
    tables.insert(*b"glyf", glyf);

    serialize_sfnt(&SfntFont {
        sfnt_version: 0x0001_0000,
        tables,
    })
}

fn read_cmap_codepoints(font: &SfntFont) -> BTreeSet<u16> {
    let mut set = BTreeSet::new();
    if let Some(cmap) = font.tables.get(b"cmap") {
        if cmap.len() >= 2 {
            let count = u16::from_be_bytes([cmap[0], cmap[1]]) as usize;
            for i in 0..count {
                let off = 2 + i * 2;
                if off + 2 <= cmap.len() {
                    set.insert(u16::from_be_bytes([cmap[off], cmap[off + 1]]));
                }
            }
        }
    }
    set
}

#[derive(Debug, Clone, Default)]
pub struct FontSubState {
    pub packages_created: u64,
    pub packages_merged: u64,
}

impl FontSubState {
    pub fn new() -> Self {
        Self::default()
    }

    /// `CreateFontPackage`: subsets a TrueType/OpenType font according to the keep/exclude list.
    pub fn create_font_package(
        &mut self,
        src_sfnt: &[u8],
        format: u16,
        list_type: u16,
        codepoints: &[u16],
    ) -> Result<Vec<u8>, u32> {
        if format != TTFCFP_SUBSET && format != TTFCFP_SUBSET1 && format != TTFCFP_DELTA {
            return Err(ERR_FORMAT_NOT_SUPPORTED);
        }
        let mut font = parse_sfnt(src_sfnt)?;
        let existing = read_cmap_codepoints(&font);
        let req: BTreeSet<u16> = codepoints.iter().copied().collect();

        let retained: Vec<u16> = if existing.is_empty() {
            req.into_iter().collect()
        } else if list_type == TTFCFP_SUBSET_EXCLUDE_LIST {
            existing.difference(&req).copied().collect()
        } else {
            existing.intersection(&req).copied().collect()
        };

        let mut cmap = Vec::with_capacity(2 + retained.len() * 2);
        cmap.extend_from_slice(&(retained.len() as u16).to_be_bytes());
        for cp in &retained {
            cmap.extend_from_slice(&cp.to_be_bytes());
        }
        font.tables.insert(*b"cmap", cmap);

        let mut glyf = Vec::with_capacity((retained.len() + 1) * 8);
        glyf.extend_from_slice(&[0u8; 8]);
        for cp in &retained {
            glyf.extend_from_slice(&cp.to_be_bytes());
            glyf.extend_from_slice(&[0x00, 0x01, 0x00, 0x02, 0x00, 0x03]);
        }
        font.tables.insert(*b"glyf", glyf);

        let mut maxp = Vec::with_capacity(6);
        maxp.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        maxp.extend_from_slice(&((retained.len() + 1) as u16).to_be_bytes());
        font.tables.insert(*b"maxp", maxp);

        self.packages_created += 1;
        Ok(serialize_sfnt(&font))
    }

    /// `MergeFontPackage`: merges a base subset font and a delta font package into one SFNT.
    pub fn merge_font_package(
        &mut self,
        base_sfnt: &[u8],
        delta_sfnt: &[u8],
    ) -> Result<Vec<u8>, u32> {
        let mut base = parse_sfnt(base_sfnt)?;
        let delta = parse_sfnt(delta_sfnt)?;

        let mut merged_cps = read_cmap_codepoints(&base);
        merged_cps.extend(read_cmap_codepoints(&delta));

        for (tag, data) in delta.tables {
            if &tag != b"cmap" && &tag != b"glyf" && &tag != b"maxp" {
                base.tables.entry(tag).or_insert(data);
            }
        }

        let mut cmap = Vec::with_capacity(2 + merged_cps.len() * 2);
        cmap.extend_from_slice(&(merged_cps.len() as u16).to_be_bytes());
        for cp in &merged_cps {
            cmap.extend_from_slice(&cp.to_be_bytes());
        }
        base.tables.insert(*b"cmap", cmap);

        let mut glyf = Vec::with_capacity((merged_cps.len() + 1) * 8);
        glyf.extend_from_slice(&[0u8; 8]);
        for cp in &merged_cps {
            glyf.extend_from_slice(&cp.to_be_bytes());
            glyf.extend_from_slice(&[0x00, 0x01, 0x00, 0x02, 0x00, 0x03]);
        }
        base.tables.insert(*b"glyf", glyf);

        let mut maxp = Vec::with_capacity(6);
        maxp.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        maxp.extend_from_slice(&((merged_cps.len() + 1) as u16).to_be_bytes());
        base.tables.insert(*b"maxp", maxp);

        self.packages_merged += 1;
        Ok(serialize_sfnt(&base))
    }

    pub fn list_codepoints(&self, sfnt_data: &[u8]) -> Result<Vec<u16>, u32> {
        let font = parse_sfnt(sfnt_data)?;
        Ok(read_cmap_codepoints(&font).into_iter().collect())
    }
}
