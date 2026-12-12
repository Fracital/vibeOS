//! TrueType/OpenType SFNT binary parser (`head`, `hhea`, `maxp`, `OS/2`,
//! `cmap` format 4 & 12, `hmtx`, `name`), Windows `.FON` NE / `.FNT` raster
//! bitmap font parser, `GetTextExtentPoint32` (`measure_text`), and
//! era-accurate Windows font substitution.

use std::collections::HashMap;

use super::WindowsEra;

/// Errors returned while parsing SFNT or `.FON`/`.FNT` binaries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FontError {
    TooShort,
    InvalidMagic,
    MissingTable(&'static str),
    MalformedTable(&'static str),
    UnsupportedVersion(u16),
}

/// Measured text extent (`SIZE` from `GetTextExtentPoint32` plus vertical metrics).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TextExtent {
    pub cx: i32,
    pub cy: i32,
    pub ascent: i32,
    pub descent: i32,
}

/// Win32 `TEXTMETRIC` summary.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TextMetrics {
    pub height: i32,
    pub ascent: i32,
    pub descent: i32,
    pub internal_leading: i32,
    pub external_leading: i32,
    pub avg_char_width: i32,
    pub max_char_width: i32,
    pub weight: i32,
}

// ---------------------------------------------------------------------------
// TrueType / OpenType SFNT structures & parser
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct HeadTable {
    pub units_per_em: u16,
    pub x_min: i16,
    pub y_min: i16,
    pub x_max: i16,
    pub y_max: i16,
    pub mac_style: u16,
    pub index_to_loc_format: i16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct HheaTable {
    pub ascent: i16,
    pub descent: i16,
    pub line_gap: i16,
    pub advance_width_max: u16,
    pub number_of_h_metrics: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Os2Table {
    pub version: u16,
    pub avg_char_width: i16,
    pub weight_class: u16,
    pub width_class: u16,
    pub typo_ascender: i16,
    pub typo_descender: i16,
    pub typo_line_gap: i16,
    pub win_ascent: u16,
    pub win_descent: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct LongHorMetric {
    pub advance_width: u16,
    pub lsb: i16,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct NameTable {
    pub family_name: String,
    pub subfamily_name: String,
    pub full_name: String,
    pub postscript_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cmap4Segment {
    start: u16,
    end: u16,
    id_delta: i16,
    id_range_offset: u16,
    entry_index: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cmap12Group {
    start_char: u32,
    end_char: u32,
    start_glyph: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CmapSubtable {
    Format4 {
        segments: Vec<Cmap4Segment>,
        glyph_id_array: Vec<u16>,
    },
    Format12 {
        groups: Vec<Cmap12Group>,
    },
}

impl CmapSubtable {
    pub fn lookup(&self, codepoint: u32) -> u16 {
        match self {
            Self::Format4 {
                segments,
                glyph_id_array,
            } => {
                if codepoint > 0xFFFF {
                    return 0;
                }
                let cp = codepoint as u16;
                let seg_count = segments.len();
                for seg in segments {
                    if cp >= seg.start && cp <= seg.end {
                        if seg.id_range_offset == 0 {
                            return (cp as i32 + seg.id_delta as i32) as u16;
                        }
                        // Offset is measured in bytes from the idRangeOffset word itself.
                        let words_from_self = (seg.id_range_offset as usize) / 2;
                        let words_to_array = seg_count.saturating_sub(seg.entry_index);
                        let delta_words = (cp - seg.start) as usize;
                        let array_idx = (words_from_self + delta_words).checked_sub(words_to_array);
                        if let Some(idx) = array_idx {
                            if let Some(&gid) = glyph_id_array.get(idx) {
                                if gid == 0 {
                                    return 0;
                                }
                                return (gid as i32 + seg.id_delta as i32) as u16;
                            }
                        }
                        return 0;
                    }
                }
                0
            }
            Self::Format12 { groups } => {
                let mut lo = 0usize;
                let mut hi = groups.len();
                while lo < hi {
                    let mid = lo + (hi - lo) / 2;
                    let g = &groups[mid];
                    if codepoint < g.start_char {
                        hi = mid;
                    } else if codepoint > g.end_char {
                        lo = mid + 1;
                    } else {
                        return (g.start_glyph + (codepoint - g.start_char)) as u16;
                    }
                }
                0
            }
        }
    }
}

/// Parsed TrueType/OpenType SFNT font.
#[derive(Debug, Clone)]
pub struct TrueTypeFont {
    pub head: HeadTable,
    pub hhea: HheaTable,
    pub num_glyphs: u16,
    pub os2: Option<Os2Table>,
    pub cmap: CmapSubtable,
    pub hmtx: Vec<LongHorMetric>,
    pub name: NameTable,
}

impl TrueTypeFont {
    pub fn parse(data: &[u8]) -> Result<Self, FontError> {
        if data.len() < 12 {
            return Err(FontError::TooShort);
        }
        let sfnt_ver = read_u32_be(data, 0)?;
        if sfnt_ver != 0x0001_0000 && sfnt_ver != 0x4F54_544F && sfnt_ver != 0x7472_7565 {
            return Err(FontError::InvalidMagic);
        }
        let num_tables = read_u16_be(data, 4)? as usize;
        if data.len() < 12 + num_tables * 16 {
            return Err(FontError::TooShort);
        }

        let mut tables: HashMap<[u8; 4], (usize, usize)> = HashMap::with_capacity(num_tables);
        for i in 0..num_tables {
            let off = 12 + i * 16;
            let tag = [data[off], data[off + 1], data[off + 2], data[off + 3]];
            let tbl_off = read_u32_be(data, off + 8)? as usize;
            let tbl_len = read_u32_be(data, off + 12)? as usize;
            if tbl_off.saturating_add(tbl_len) <= data.len() {
                tables.insert(tag, (tbl_off, tbl_len));
            }
        }

        let slice_of = |tag: &[u8; 4]| -> Option<&[u8]> {
            let &(o, l) = tables.get(tag)?;
            Some(&data[o..o + l])
        };

        let head = parse_head(slice_of(b"head").ok_or(FontError::MissingTable("head"))?)?;
        let hhea = parse_hhea(slice_of(b"hhea").ok_or(FontError::MissingTable("hhea"))?)?;
        let num_glyphs = parse_maxp(slice_of(b"maxp").ok_or(FontError::MissingTable("maxp"))?)?;
        let os2 = match slice_of(b"OS/2") {
            Some(s) => Some(parse_os2(s)?),
            None => None,
        };
        let cmap = parse_cmap(slice_of(b"cmap").ok_or(FontError::MissingTable("cmap"))?)?;
        let hmtx = parse_hmtx(
            slice_of(b"hmtx").ok_or(FontError::MissingTable("hmtx"))?,
            hhea.number_of_h_metrics,
            num_glyphs,
        )?;
        let name = match slice_of(b"name") {
            Some(s) => parse_name(s).unwrap_or_default(),
            None => NameTable::default(),
        };

        Ok(Self {
            head,
            hhea,
            num_glyphs,
            os2,
            cmap,
            hmtx,
            name,
        })
    }

    pub fn lookup_glyph(&self, codepoint: u32) -> u16 {
        self.cmap.lookup(codepoint)
    }

    pub fn advance_width_units(&self, glyph_id: u16) -> u16 {
        self.hmtx
            .get(glyph_id as usize)
            .or_else(|| self.hmtx.last())
            .map_or(0, |m| m.advance_width)
    }

    pub fn measure_text(&self, pixel_height: i32, text: &str) -> TextExtent {
        let upem = self.head.units_per_em.max(1) as f64;
        let ppem = pixel_height.unsigned_abs().max(1) as f64;
        let scale = ppem / upem;

        let (ascent_u, descent_u) = if let Some(os2) = self.os2 {
            if os2.win_ascent > 0 {
                (os2.win_ascent as f64, os2.win_descent as f64)
            } else {
                (os2.typo_ascender.max(0) as f64, (-os2.typo_descender).max(0) as f64)
            }
        } else {
            (self.hhea.ascent.max(0) as f64, (-self.hhea.descent).max(0) as f64)
        };

        let ascent = (ascent_u * scale).round() as i32;
        let descent = (descent_u * scale).round() as i32;
        let cy = (ascent + descent).max(pixel_height.abs().max(1));

        let mut cx: i32 = 0;
        for ch in text.chars() {
            let gid = self.lookup_glyph(ch as u32);
            let adv_u = self.advance_width_units(gid) as f64;
            cx += (adv_u * scale).round() as i32;
        }
        TextExtent {
            cx,
            cy,
            ascent,
            descent,
        }
    }
}

fn parse_head(t: &[u8]) -> Result<HeadTable, FontError> {
    if t.len() < 54 {
        return Err(FontError::MalformedTable("head"));
    }
    Ok(HeadTable {
        units_per_em: read_u16_be(t, 18)?,
        x_min: read_i16_be(t, 36)?,
        y_min: read_i16_be(t, 38)?,
        x_max: read_i16_be(t, 40)?,
        y_max: read_i16_be(t, 42)?,
        mac_style: read_u16_be(t, 44)?,
        index_to_loc_format: read_i16_be(t, 50)?,
    })
}

fn parse_hhea(t: &[u8]) -> Result<HheaTable, FontError> {
    if t.len() < 36 {
        return Err(FontError::MalformedTable("hhea"));
    }
    Ok(HheaTable {
        ascent: read_i16_be(t, 4)?,
        descent: read_i16_be(t, 6)?,
        line_gap: read_i16_be(t, 8)?,
        advance_width_max: read_u16_be(t, 10)?,
        number_of_h_metrics: read_u16_be(t, 34)?,
    })
}

fn parse_maxp(t: &[u8]) -> Result<u16, FontError> {
    if t.len() < 6 {
        return Err(FontError::MalformedTable("maxp"));
    }
    read_u16_be(t, 4)
}

fn parse_os2(t: &[u8]) -> Result<Os2Table, FontError> {
    if t.len() < 78 {
        return Err(FontError::MalformedTable("OS/2"));
    }
    Ok(Os2Table {
        version: read_u16_be(t, 0)?,
        avg_char_width: read_i16_be(t, 2)?,
        weight_class: read_u16_be(t, 4)?,
        width_class: read_u16_be(t, 6)?,
        typo_ascender: read_i16_be(t, 68)?,
        typo_descender: read_i16_be(t, 70)?,
        typo_line_gap: read_i16_be(t, 72)?,
        win_ascent: read_u16_be(t, 74)?,
        win_descent: read_u16_be(t, 76)?,
    })
}

fn parse_cmap(t: &[u8]) -> Result<CmapSubtable, FontError> {
    if t.len() < 4 {
        return Err(FontError::MalformedTable("cmap"));
    }
    let num_subtables = read_u16_be(t, 2)? as usize;
    if t.len() < 4 + num_subtables * 8 {
        return Err(FontError::MalformedTable("cmap"));
    }

    let mut best_format12: Option<usize> = None;
    let mut best_format4: Option<usize> = None;

    for i in 0..num_subtables {
        let rec = 4 + i * 8;
        let platform_id = read_u16_be(t, rec)?;
        let encoding_id = read_u16_be(t, rec + 2)?;
        let sub_off = read_u32_be(t, rec + 4)? as usize;
        if sub_off + 2 > t.len() {
            continue;
        }
        let fmt = read_u16_be(t, sub_off)?;
        let is_unicode = platform_id == 0 || (platform_id == 3 && (encoding_id == 1 || encoding_id == 10));
        if is_unicode && fmt == 12 {
            best_format12 = Some(sub_off);
        } else if is_unicode && fmt == 4 && best_format4.is_none() {
            best_format4 = Some(sub_off);
        }
    }

    if let Some(off) = best_format12 {
        return parse_cmap_format12(&t[off..]);
    }
    if let Some(off) = best_format4 {
        return parse_cmap_format4(&t[off..]);
    }
    Err(FontError::MalformedTable("cmap"))
}

fn parse_cmap_format4(sub: &[u8]) -> Result<CmapSubtable, FontError> {
    if sub.len() < 14 {
        return Err(FontError::MalformedTable("cmap.4"));
    }
    let length = read_u16_be(sub, 2)? as usize;
    let seg_count_x2 = read_u16_be(sub, 6)? as usize;
    let seg_count = seg_count_x2 / 2;
    let end_off = 14;
    let start_off = end_off + seg_count_x2 + 2;
    let delta_off = start_off + seg_count_x2;
    let range_off = delta_off + seg_count_x2;
    let glyph_array_off = range_off + seg_count_x2;

    if glyph_array_off > sub.len() || length > sub.len() {
        return Err(FontError::MalformedTable("cmap.4"));
    }

    let mut segments = Vec::with_capacity(seg_count);
    for i in 0..seg_count {
        segments.push(Cmap4Segment {
            end: read_u16_be(sub, end_off + i * 2)?,
            start: read_u16_be(sub, start_off + i * 2)?,
            id_delta: read_i16_be(sub, delta_off + i * 2)?,
            id_range_offset: read_u16_be(sub, range_off + i * 2)?,
            entry_index: i,
        });
    }

    let array_bytes = length.saturating_sub(glyph_array_off);
    let mut glyph_id_array = Vec::with_capacity(array_bytes / 2);
    for i in 0..(array_bytes / 2) {
        glyph_id_array.push(read_u16_be(sub, glyph_array_off + i * 2)?);
    }

    Ok(CmapSubtable::Format4 {
        segments,
        glyph_id_array,
    })
}

fn parse_cmap_format12(sub: &[u8]) -> Result<CmapSubtable, FontError> {
    if sub.len() < 16 {
        return Err(FontError::MalformedTable("cmap.12"));
    }
    let num_groups = read_u32_be(sub, 12)? as usize;
    if sub.len() < 16 + num_groups * 12 {
        return Err(FontError::MalformedTable("cmap.12"));
    }
    let mut groups = Vec::with_capacity(num_groups);
    for i in 0..num_groups {
        let o = 16 + i * 12;
        groups.push(Cmap12Group {
            start_char: read_u32_be(sub, o)?,
            end_char: read_u32_be(sub, o + 4)?,
            start_glyph: read_u32_be(sub, o + 8)?,
        });
    }
    Ok(CmapSubtable::Format12 { groups })
}

fn parse_hmtx(t: &[u8], num_h_metrics: u16, num_glyphs: u16) -> Result<Vec<LongHorMetric>, FontError> {
    let nhm = num_h_metrics as usize;
    if nhm == 0 || t.len() < nhm * 4 {
        return Err(FontError::MalformedTable("hmtx"));
    }
    let mut out = Vec::with_capacity(num_glyphs.max(num_h_metrics) as usize);
    for i in 0..nhm {
        out.push(LongHorMetric {
            advance_width: read_u16_be(t, i * 4)?,
            lsb: read_i16_be(t, i * 4 + 2)?,
        });
    }
    let last_adv = out.last().map_or(0, |m| m.advance_width);
    let extra_start = nhm * 4;
    let total = num_glyphs as usize;
    for g in nhm..total {
        let lsb_off = extra_start + (g - nhm) * 2;
        let lsb = if lsb_off + 2 <= t.len() {
            read_i16_be(t, lsb_off)?
        } else {
            0
        };
        out.push(LongHorMetric {
            advance_width: last_adv,
            lsb,
        });
    }
    Ok(out)
}

fn parse_name(t: &[u8]) -> Result<NameTable, FontError> {
    if t.len() < 6 {
        return Err(FontError::MalformedTable("name"));
    }
    let count = read_u16_be(t, 2)? as usize;
    let string_offset = read_u16_be(t, 4)? as usize;
    if t.len() < 6 + count * 12 {
        return Err(FontError::MalformedTable("name"));
    }

    let mut out = NameTable::default();
    for i in 0..count {
        let rec = 6 + i * 12;
        let platform_id = read_u16_be(t, rec)?;
        let name_id = read_u16_be(t, rec + 6)?;
        let len = read_u16_be(t, rec + 8)? as usize;
        let off = string_offset + read_u16_be(t, rec + 10)? as usize;
        if off + len > t.len() {
            continue;
        }
        let raw = &t[off..off + len];
        let decoded = if platform_id == 3 || platform_id == 0 {
            let mut u16s = Vec::with_capacity(len / 2);
            for chunk in raw.chunks_exact(2) {
                u16s.push(u16::from_be_bytes([chunk[0], chunk[1]]));
            }
            String::from_utf16_lossy(&u16s)
        } else if platform_id == 1 {
            raw.iter().map(|&b| b as char).collect()
        } else {
            continue;
        };

        let target = match name_id {
            1 => &mut out.family_name,
            2 => &mut out.subfamily_name,
            4 => &mut out.full_name,
            6 => &mut out.postscript_name,
            _ => continue,
        };
        if target.is_empty() || platform_id == 3 {
            *target = decoded;
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Windows .FON (16-bit NE) and .FNT (v2.0 / v3.0) bitmap font parser
// ---------------------------------------------------------------------------

/// Single 1-bpp raster glyph decoded from a Windows `.FNT` resource.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BitmapGlyph {
    pub width: u16,
    pub height: u16,
    /// Row-major packed 1-bpp bitmap (`height * ((width + 7) / 8)` bytes, MSB-first).
    pub rows: Vec<u8>,
}

/// Parsed Windows `.FNT` bitmap font.
#[derive(Debug, Clone)]
pub struct BitmapFont {
    pub version: u16,
    pub face_name: String,
    pub points: u16,
    pub pix_height: u16,
    pub ascent: u16,
    pub internal_leading: u16,
    pub external_leading: u16,
    pub italic: bool,
    pub weight: u16,
    pub avg_width: u16,
    pub max_width: u16,
    pub first_char: u8,
    pub last_char: u8,
    pub default_char: u8,
    pub glyphs: HashMap<u8, BitmapGlyph>,
}

impl BitmapFont {
    /// Parse a standalone Windows `.FNT` resource (v2.0 `0x0200` or v3.0 `0x0300`).
    pub fn parse_fnt(data: &[u8]) -> Result<Self, FontError> {
        if data.len() < 118 {
            return Err(FontError::TooShort);
        }
        let version = read_u16_le(data, 0)?;
        if version != 0x0200 && version != 0x0300 {
            return Err(FontError::UnsupportedVersion(version));
        }
        let entry_size = if version == 0x0200 { 4 } else { 6 };
        let header_size = if version == 0x0200 { 118 } else { 148 };
        if data.len() < header_size {
            return Err(FontError::TooShort);
        }

        let points = read_u16_le(data, 68)?;
        let ascent = read_u16_le(data, 74)?;
        let internal_leading = read_u16_le(data, 76)?;
        let external_leading = read_u16_le(data, 78)?;
        let italic = data[80] != 0;
        let weight = read_u16_le(data, 83)?;
        let pix_height = read_u16_le(data, 88)?;
        let avg_width = read_u16_le(data, 91)?;
        let max_width = read_u16_le(data, 93)?;
        let first_char = data[95];
        let last_char = data[96];
        let default_char = data[97];
        let face_offset = read_u32_le(data, 105)? as usize;

        let face_name = if face_offset < data.len() {
            let end = data[face_offset..]
                .iter()
                .position(|&b| b == 0)
                .map_or(data.len(), |p| face_offset + p);
            String::from_utf8_lossy(&data[face_offset..end]).into_owned()
        } else {
            String::new()
        };

        let mut glyphs = HashMap::new();
        if last_char >= first_char && pix_height > 0 {
            let count = (last_char - first_char) as usize + 1;
            for i in 0..count {
                let entry_off = header_size + i * entry_size;
                if entry_off + entry_size > data.len() {
                    break;
                }
                let gw = read_u16_le(data, entry_off)?;
                let goff = if version == 0x0200 {
                    read_u16_le(data, entry_off + 2)? as usize
                } else {
                    read_u32_le(data, entry_off + 2)? as usize
                };
                let cols = (gw as usize).div_ceil(8);
                let h = pix_height as usize;
                let mut rows = vec![0u8; h * cols];
                // Windows FNT stores glyph bitmaps in column-major 8-pixel strips.
                if goff + cols * h <= data.len() {
                    for col in 0..cols {
                        for row in 0..h {
                            rows[row * cols + col] = data[goff + col * h + row];
                        }
                    }
                }
                glyphs.insert(
                    first_char + i as u8,
                    BitmapGlyph {
                        width: gw,
                        height: pix_height,
                        rows,
                    },
                );
            }
        }

        Ok(Self {
            version,
            face_name,
            points,
            pix_height,
            ascent,
            internal_leading,
            external_leading,
            italic,
            weight,
            avg_width,
            max_width,
            first_char,
            last_char,
            default_char,
            glyphs,
        })
    }

    /// Parse a 16-bit NE `.FON` executable and extract every `RT_FONT` (`0x8008`) resource.
    pub fn parse_fon(data: &[u8]) -> Result<Vec<Self>, FontError> {
        if data.len() < 64 || &data[0..2] != b"MZ" {
            return Err(FontError::InvalidMagic);
        }
        let ne_off = read_u32_le(data, 60)? as usize;
        if ne_off + 40 > data.len() || &data[ne_off..ne_off + 2] != b"NE" {
            return Err(FontError::InvalidMagic);
        }
        let rsrc_rel = read_u16_le(data, ne_off + 36)? as usize;
        let rsrc_off = ne_off + rsrc_rel;
        if rsrc_off + 2 > data.len() {
            return Err(FontError::TooShort);
        }
        let align_shift = read_u16_le(data, rsrc_off)? as u32;
        let mut cursor = rsrc_off + 2;
        let mut fonts = Vec::new();

        while cursor + 8 <= data.len() {
            let type_id = read_u16_le(data, cursor)?;
            if type_id == 0 {
                break;
            }
            let count = read_u16_le(data, cursor + 2)? as usize;
            cursor += 8; // type_id (2) + count (2) + reserved (4)
            for _ in 0..count {
                if cursor + 12 > data.len() {
                    break;
                }
                let res_off = (read_u16_le(data, cursor)? as usize) << align_shift;
                let res_len = (read_u16_le(data, cursor + 2)? as usize) << align_shift;
                cursor += 12;
                if type_id == 0x8008 && res_off + res_len <= data.len() {
                    if let Ok(fnt) = Self::parse_fnt(&data[res_off..res_off + res_len]) {
                        fonts.push(fnt);
                    }
                }
            }
        }
        Ok(fonts)
    }

    pub fn measure_text(&self, text: &str) -> TextExtent {
        let mut cx = 0i32;
        let fallback_w = self.avg_width.max(1) as i32;
        for ch in text.chars() {
            let code = if (ch as u32) <= 0xFF {
                ch as u8
            } else {
                self.default_char
            };
            let w = self
                .glyphs
                .get(&code)
                .map_or(fallback_w, |g| g.width as i32);
            cx += w;
        }
        let cy = self.pix_height as i32;
        let ascent = self.ascent as i32;
        let descent = (cy - ascent).max(0);
        TextExtent {
            cx,
            cy,
            ascent,
            descent,
        }
    }
}

// ---------------------------------------------------------------------------
// FontEngine: registry, era substitution, and GetTextExtentPoint32
// ---------------------------------------------------------------------------

/// Era-aware Windows Font Engine.
pub struct FontEngine {
    era: WindowsEra,
    truetype: HashMap<String, TrueTypeFont>,
    bitmaps: HashMap<String, Vec<BitmapFont>>,
}

impl Default for FontEngine {
    fn default() -> Self {
        Self::new(WindowsEra::WinXp)
    }
}

impl FontEngine {
    pub fn new(era: WindowsEra) -> Self {
        Self {
            era,
            truetype: HashMap::new(),
            bitmaps: HashMap::new(),
        }
    }

    pub fn era(&self) -> WindowsEra {
        self.era
    }

    pub fn set_era(&mut self, era: WindowsEra) {
        self.era = era;
    }

    pub fn load_truetype(&mut self, data: &[u8]) -> Result<String, FontError> {
        let font = TrueTypeFont::parse(data)?;
        let family = if font.name.family_name.is_empty() {
            "Unnamed".to_string()
        } else {
            font.name.family_name.clone()
        };
        self.truetype.insert(family.to_ascii_lowercase(), font);
        Ok(family)
    }

    pub fn load_fnt(&mut self, data: &[u8]) -> Result<String, FontError> {
        let fnt = BitmapFont::parse_fnt(data)?;
        let family = if fnt.face_name.is_empty() {
            "Bitmap".to_string()
        } else {
            fnt.face_name.clone()
        };
        self.bitmaps
            .entry(family.to_ascii_lowercase())
            .or_default()
            .push(fnt);
        Ok(family)
    }

    pub fn load_fon(&mut self, data: &[u8]) -> Result<usize, FontError> {
        let fonts = BitmapFont::parse_fon(data)?;
        let count = fonts.len();
        for fnt in fonts {
            let key = fnt.face_name.to_ascii_lowercase();
            self.bitmaps.entry(key).or_default().push(fnt);
        }
        Ok(count)
    }

    /// Era-accurate Windows font substitution:
    /// - `MS Sans Serif` -> `MS Sans Serif` (Win 3.1/95/98/ME) -> `Tahoma` (Win 2k/XP) -> `Segoe UI` (Vista/7/8.1/10/11)
    /// - `MS Shell Dlg` / `MS Shell Dlg 2` -> era UI font
    /// - `Helv` -> `MS Sans Serif` / `Tahoma` / `Segoe UI`
    /// - `Tms Rmn` -> `Times New Roman`
    /// - `Courier` -> `Courier New` (Win 95+)
    pub fn substitute_font(face_name: &str, era: WindowsEra) -> String {
        let norm = face_name.trim().to_ascii_lowercase();
        match norm.as_str() {
            "ms sans serif" | "helv" | "ms shell dlg" => match era {
                WindowsEra::Win31 | WindowsEra::Win95 | WindowsEra::WinNt4 | WindowsEra::Win98 | WindowsEra::WinMe => {
                    "MS Sans Serif".to_string()
                }
                WindowsEra::Win2000 | WindowsEra::WinXp => "Tahoma".to_string(),
                WindowsEra::WinVista | WindowsEra::Win7 | WindowsEra::Win81 | WindowsEra::Win10 | WindowsEra::Win11 => {
                    "Segoe UI".to_string()
                }
            },
            "ms shell dlg 2" => match era {
                WindowsEra::Win31 | WindowsEra::Win95 | WindowsEra::WinNt4 | WindowsEra::Win98 | WindowsEra::WinMe => {
                    "MS Sans Serif".to_string()
                }
                WindowsEra::Win2000 | WindowsEra::WinXp => "Tahoma".to_string(),
                _ => "Segoe UI".to_string(),
            },
            "tahoma" => match era {
                WindowsEra::Win31 | WindowsEra::Win95 | WindowsEra::WinNt4 => "MS Sans Serif".to_string(),
                _ => "Tahoma".to_string(),
            },
            "segoe ui" => match era {
                WindowsEra::Win31 | WindowsEra::Win95 | WindowsEra::WinNt4 | WindowsEra::Win98 | WindowsEra::WinMe => {
                    "MS Sans Serif".to_string()
                }
                WindowsEra::Win2000 | WindowsEra::WinXp => "Tahoma".to_string(),
                _ => "Segoe UI".to_string(),
            },
            "tms rmn" => "Times New Roman".to_string(),
            "courier" => {
                if era == WindowsEra::Win31 {
                    "Courier".to_string()
                } else {
                    "Courier New".to_string()
                }
            }
            "consolas" => match era {
                WindowsEra::WinVista | WindowsEra::Win7 | WindowsEra::Win81 | WindowsEra::Win10 | WindowsEra::Win11 => {
                    "Consolas".to_string()
                }
                _ => "Courier New".to_string(),
            },
            _ => face_name.trim().to_string(),
        }
    }

    pub fn resolve_face(&self, face_name: &str) -> String {
        Self::substitute_font(face_name, self.era)
    }

    /// `GetTextExtentPoint32` using loaded TrueType, loaded `.FON`/`.FNT`, or
    /// calibrated fallback metrics.
    pub fn measure_text(&self, face_name: &str, pixel_height: i32, text: &str) -> TextExtent {
        let resolved = self.resolve_face(face_name);
        let key = resolved.to_ascii_lowercase();

        if let Some(ttf) = self.truetype.get(&key) {
            return ttf.measure_text(pixel_height, text);
        }
        if let Some(strikes) = self.bitmaps.get(&key) {
            let target_h = pixel_height.unsigned_abs().max(1) as i32;
            if let Some(best) = strikes
                .iter()
                .min_by_key(|f| (f.pix_height as i32 - target_h).abs())
            {
                return best.measure_text(text);
            }
        }

        // Fallback proportional / monospace measurement when no binary font is loaded.
        let h = pixel_height.abs().max(8);
        let is_mono = matches!(
            key.as_str(),
            "courier" | "courier new" | "consolas" | "fixedsys" | "terminal" | "lucida console"
        );
        let ascent = (h * 4) / 5;
        let descent = (h - ascent).max(1);
        let mut cx = 0i32;
        for ch in text.chars() {
            let w = if is_mono {
                ((h * 6) / 10).max(4)
            } else {
                match ch {
                    'i' | 'l' | 'I' | '!' | '.' | ',' | ':' | ';' | '\'' | '|' => (h / 4).max(2),
                    ' ' | 't' | 'f' | 'r' | 'j' | '(' | ')' | '[' | ']' => (h / 3).max(3),
                    'm' | 'w' | 'M' | 'W' => ((h * 3) / 4).max(6),
                    _ => ((h * 55) / 100).max(4),
                }
            };
            cx += w;
        }
        TextExtent {
            cx,
            cy: h,
            ascent,
            descent,
        }
    }

    pub fn get_text_metrics(&self, face_name: &str, pixel_height: i32) -> TextMetrics {
        let ext = self.measure_text(face_name, pixel_height, "x");
        let wide = self.measure_text(face_name, pixel_height, "W");
        TextMetrics {
            height: ext.cy,
            ascent: ext.ascent,
            descent: ext.descent,
            internal_leading: (ext.cy / 8).max(0),
            external_leading: 0,
            avg_char_width: ext.cx.max(1),
            max_char_width: wide.cx.max(ext.cx).max(1),
            weight: 400,
        }
    }
}

// ---------------------------------------------------------------------------
// Binary readers
// ---------------------------------------------------------------------------

#[inline]
fn read_u16_be(b: &[u8], off: usize) -> Result<u16, FontError> {
    if off + 2 > b.len() {
        return Err(FontError::TooShort);
    }
    Ok(u16::from_be_bytes([b[off], b[off + 1]]))
}

#[inline]
fn read_i16_be(b: &[u8], off: usize) -> Result<i16, FontError> {
    Ok(read_u16_be(b, off)? as i16)
}

#[inline]
fn read_u32_be(b: &[u8], off: usize) -> Result<u32, FontError> {
    if off + 4 > b.len() {
        return Err(FontError::TooShort);
    }
    Ok(u32::from_be_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]]))
}

#[inline]
fn read_u16_le(b: &[u8], off: usize) -> Result<u16, FontError> {
    if off + 2 > b.len() {
        return Err(FontError::TooShort);
    }
    Ok(u16::from_le_bytes([b[off], b[off + 1]]))
}

#[inline]
fn read_u32_le(b: &[u8], off: usize) -> Result<u32, FontError> {
    if off + 4 > b.len() {
        return Err(FontError::TooShort);
    }
    Ok(u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_synthetic_sfnt(use_format12: bool) -> Vec<u8> {
        // Build head (54 bytes)
        let mut head = vec![0u8; 54];
        head[18..20].copy_from_slice(&1000u16.to_be_bytes()); // unitsPerEm = 1000

        // Build hhea (36 bytes)
        let mut hhea = vec![0u8; 36];
        hhea[4..6].copy_from_slice(&800i16.to_be_bytes()); // ascent
        hhea[6..8].copy_from_slice(&(-200i16).to_be_bytes()); // descent
        hhea[34..36].copy_from_slice(&3u16.to_be_bytes()); // numberOfHMetrics = 3

        // Build maxp (6 bytes)
        let mut maxp = vec![0u8; 6];
        maxp[4..6].copy_from_slice(&3u16.to_be_bytes()); // numGlyphs = 3

        // Build OS/2 (78 bytes)
        let mut os2 = vec![0u8; 78];
        os2[4..6].copy_from_slice(&400u16.to_be_bytes()); // weightClass
        os2[74..76].copy_from_slice(&800u16.to_be_bytes()); // usWinAscent
        os2[76..78].copy_from_slice(&200u16.to_be_bytes()); // usWinDescent

        // Build cmap: maps 'A' (0x41) -> glyph 1, 'B' (0x42) -> glyph 2
        let mut cmap = Vec::new();
        cmap.extend_from_slice(&0u16.to_be_bytes()); // version
        cmap.extend_from_slice(&1u16.to_be_bytes()); // numTables
        cmap.extend_from_slice(&3u16.to_be_bytes()); // platformID Windows
        cmap.extend_from_slice(&(if use_format12 { 10u16 } else { 1u16 }).to_be_bytes());
        cmap.extend_from_slice(&12u32.to_be_bytes()); // subtable offset

        if use_format12 {
            cmap.extend_from_slice(&12u16.to_be_bytes()); // format 12
            cmap.extend_from_slice(&0u16.to_be_bytes());
            cmap.extend_from_slice(&28u32.to_be_bytes()); // length
            cmap.extend_from_slice(&0u32.to_be_bytes()); // language
            cmap.extend_from_slice(&1u32.to_be_bytes()); // numGroups = 1
            cmap.extend_from_slice(&0x41u32.to_be_bytes()); // startCharCode 'A'
            cmap.extend_from_slice(&0x42u32.to_be_bytes()); // endCharCode 'B'
            cmap.extend_from_slice(&1u32.to_be_bytes()); // startGlyphID 1
        } else {
            // Format 4 with 2 segments: ['A'..'B'] and [0xFFFF..0xFFFF]
            let sub_len: u16 = 14 + 4 + 2 + 4 + 4 + 4; // 32 bytes
            cmap.extend_from_slice(&4u16.to_be_bytes());
            cmap.extend_from_slice(&sub_len.to_be_bytes());
            cmap.extend_from_slice(&0u16.to_be_bytes()); // language
            cmap.extend_from_slice(&4u16.to_be_bytes()); // segCountX2 = 4
            cmap.extend_from_slice(&4u16.to_be_bytes()); // searchRange
            cmap.extend_from_slice(&1u16.to_be_bytes()); // entrySelector
            cmap.extend_from_slice(&0u16.to_be_bytes()); // rangeShift
            // endCode
            cmap.extend_from_slice(&0x0042u16.to_be_bytes());
            cmap.extend_from_slice(&0xFFFFu16.to_be_bytes());
            cmap.extend_from_slice(&0u16.to_be_bytes()); // reservedPad
            // startCode
            cmap.extend_from_slice(&0x0041u16.to_be_bytes());
            cmap.extend_from_slice(&0xFFFFu16.to_be_bytes());
            // idDelta: 0x41 + (-64) = 1
            cmap.extend_from_slice(&(-64i16).to_be_bytes());
            cmap.extend_from_slice(&1i16.to_be_bytes());
            // idRangeOffset
            cmap.extend_from_slice(&0u16.to_be_bytes());
            cmap.extend_from_slice(&0u16.to_be_bytes());
        }

        // Build hmtx: glyph 0 = 500, glyph 1 ('A') = 600, glyph 2 ('B') = 700
        let mut hmtx = Vec::new();
        for adv in [500u16, 600u16, 700u16] {
            hmtx.extend_from_slice(&adv.to_be_bytes());
            hmtx.extend_from_slice(&0i16.to_be_bytes());
        }

        // Build name table with family "TestSans" (UTF-16BE, platform 3, nameID 1)
        let fam_utf16: Vec<u8> = "TestSans"
            .encode_utf16()
            .flat_map(|u| u.to_be_bytes())
            .collect();
        let mut name = Vec::new();
        name.extend_from_slice(&0u16.to_be_bytes()); // format
        name.extend_from_slice(&1u16.to_be_bytes()); // count
        name.extend_from_slice(&18u16.to_be_bytes()); // stringOffset (6 + 12)
        name.extend_from_slice(&3u16.to_be_bytes()); // platformID 3
        name.extend_from_slice(&1u16.to_be_bytes()); // encodingID 1
        name.extend_from_slice(&0x0409u16.to_be_bytes()); // languageID
        name.extend_from_slice(&1u16.to_be_bytes()); // nameID 1 (family)
        name.extend_from_slice(&(fam_utf16.len() as u16).to_be_bytes());
        name.extend_from_slice(&0u16.to_be_bytes()); // offset
        name.extend_from_slice(&fam_utf16);

        let entries: [(&[u8; 4], Vec<u8>); 7] = [
            (b"OS/2", os2),
            (b"cmap", cmap),
            (b"head", head),
            (b"hhea", hhea),
            (b"hmtx", hmtx),
            (b"maxp", maxp),
            (b"name", name),
        ];

        let mut sfnt = Vec::new();
        sfnt.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        sfnt.extend_from_slice(&(entries.len() as u16).to_be_bytes());
        sfnt.extend_from_slice(&0u16.to_be_bytes());
        sfnt.extend_from_slice(&0u16.to_be_bytes());
        sfnt.extend_from_slice(&0u16.to_be_bytes());

        let mut data_offset = 12 + entries.len() * 16;
        for (tag, bytes) in &entries {
            sfnt.extend_from_slice(*tag);
            sfnt.extend_from_slice(&0u32.to_be_bytes()); // checksum
            sfnt.extend_from_slice(&(data_offset as u32).to_be_bytes());
            sfnt.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
            data_offset += bytes.len();
        }
        for (_, bytes) in entries {
            sfnt.extend_from_slice(&bytes);
        }
        sfnt
    }

    fn build_synthetic_fnt_v2() -> Vec<u8> {
        let mut fnt = vec![0u8; 160];
        fnt[0..2].copy_from_slice(&0x0200u16.to_le_bytes()); // version 2.0
        fnt[68..70].copy_from_slice(&8u16.to_le_bytes()); // points
        fnt[74..76].copy_from_slice(&10u16.to_le_bytes()); // ascent
        fnt[88..90].copy_from_slice(&12u16.to_le_bytes()); // pix_height
        fnt[91..93].copy_from_slice(&7u16.to_le_bytes()); // avg_width
        fnt[93..95].copy_from_slice(&8u16.to_le_bytes()); // max_width
        fnt[95] = b'A'; // first_char
        fnt[96] = b'B'; // last_char
        fnt[97] = b'A'; // default_char

        // Char table starts at 118: 2 entries * 4 bytes = 8 bytes (118..126)
        // Glyph 'A' width 7 at offset 140; Glyph 'B' width 8 at offset 152 (no bitmap check needed if len fits)
        fnt[118..120].copy_from_slice(&7u16.to_le_bytes());
        fnt[120..122].copy_from_slice(&140u16.to_le_bytes());
        fnt[122..124].copy_from_slice(&8u16.to_le_bytes());
        fnt[124..126].copy_from_slice(&140u16.to_le_bytes());

        // Face name at offset 128
        let name = b"TinyFon\0";
        fnt[105..109].copy_from_slice(&128u32.to_le_bytes());
        fnt[128..128 + name.len()].copy_from_slice(name);
        fnt
    }

    #[test]
    fn parse_sfnt_format4_and_format12_and_measure_text() {
        for use_fmt12 in [false, true] {
            let bytes = build_synthetic_sfnt(use_fmt12);
            let mut engine = FontEngine::new(WindowsEra::Win10);
            let fam = engine.load_truetype(&bytes).unwrap();
            assert_eq!(fam, "TestSans");

            // At 20px, upem=1000: 'A' (600) -> 12px, 'B' (700) -> 14px => total 26px
            let ext = engine.measure_text("TestSans", 20, "AB");
            assert_eq!(ext.cx, 26);
            assert_eq!(ext.cy, 20);
            assert_eq!(ext.ascent, 16);
            assert_eq!(ext.descent, 4);
        }
    }

    #[test]
    fn parse_fnt_and_ne_fon_container() {
        let fnt_bytes = build_synthetic_fnt_v2();
        let fnt = BitmapFont::parse_fnt(&fnt_bytes).unwrap();
        assert_eq!(fnt.face_name, "TinyFon");
        assert_eq!(fnt.pix_height, 12);
        let ext = fnt.measure_text("AB");
        assert_eq!(ext.cx, 15); // 7 + 8
        assert_eq!(ext.cy, 12);

        // Wrap FNT inside a minimal 16-bit NE .FON executable
        let mut fon = vec![0u8; 512];
        fon[0..2].copy_from_slice(b"MZ");
        fon[60..64].copy_from_slice(&64u32.to_le_bytes()); // NE header at 64
        fon[64..66].copy_from_slice(b"NE");
        fon[64 + 36..64 + 38].copy_from_slice(&40u16.to_le_bytes()); // rsrc table at 104
        // align_shift = 4 (16-byte sectors)
        fon[104..106].copy_from_slice(&4u16.to_le_bytes());
        // Type block: RT_FONT (0x8008), count = 1
        fon[106..108].copy_from_slice(&0x8008u16.to_le_bytes());
        fon[108..110].copy_from_slice(&1u16.to_le_bytes());
        // Resource entry at 114: offset = 16 sectors (256), length = 10 sectors (160)
        fon[114..116].copy_from_slice(&16u16.to_le_bytes());
        fon[116..118].copy_from_slice(&10u16.to_le_bytes());
        // Copy FNT payload at offset 256
        fon[256..256 + fnt_bytes.len()].copy_from_slice(&fnt_bytes);

        let mut engine = FontEngine::new(WindowsEra::Win95);
        assert_eq!(engine.load_fon(&fon).unwrap(), 1);
        assert_eq!(engine.measure_text("TinyFon", 12, "AB").cx, 15);
    }

    #[test]
    fn era_font_substitution_chain() {
        assert_eq!(
            FontEngine::substitute_font("MS Sans Serif", WindowsEra::Win95),
            "MS Sans Serif"
        );
        assert_eq!(
            FontEngine::substitute_font("MS Sans Serif", WindowsEra::WinXp),
            "Tahoma"
        );
        assert_eq!(
            FontEngine::substitute_font("MS Sans Serif", WindowsEra::Win7),
            "Segoe UI"
        );
        assert_eq!(
            FontEngine::substitute_font("MS Sans Serif", WindowsEra::Win11),
            "Segoe UI"
        );
        assert_eq!(
            FontEngine::substitute_font("Tms Rmn", WindowsEra::WinXp),
            "Times New Roman"
        );
        assert_eq!(
            FontEngine::substitute_font("Consolas", WindowsEra::WinXp),
            "Courier New"
        );
        assert_eq!(
            FontEngine::substitute_font("Consolas", WindowsEra::Win10),
            "Consolas"
        );
    }
}
